// Package reports is the relay's half of R100's reports (docs/103 D6–D8):
// the rate limits a report passes before anything is stored, and the
// bounded, pulled queue gawk-admin reads from GET /internal/admin/reports.
//
// A record carries the reporter's address, and this package is the only
// place in the relay that holds it after the session: it never logs a
// record, never labels a metric with anything but a fixed reason, and hands
// the address out only through After (the ops route). A source-walk test
// keeps it that way.
package reports

import (
	"crypto/rand"
	"encoding/hex"
	"net/netip"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// Defaults (docs/103 D7, D8).
const (
	DefaultPerSessionPerMinute = 5
	DefaultPerIPPerHour        = 20
	DefaultMaxRecords          = 1000
	DefaultMaxAge              = 24 * time.Hour
)

// Drop reasons: the only label gawk_reports_dropped_total carries.
const (
	DropSessionRate = "session_rate"
	DropIPRate      = "ip_rate"
	DropDuplicate   = "duplicate"
	DropUnknown     = "unknown_target"
	DropSelf        = "self"
	DropQueueFull   = "queue_full"
	DropExpired     = "expired"
)

// DropReasons lists every reason, for pre-registering the metric series.
var DropReasons = []string{DropSessionRate, DropIPRate, DropDuplicate, DropUnknown, DropSelf, DropQueueFull, DropExpired}

// Options configures a Queue.
type Options struct {
	// PerSessionPerMinute bounds one reporter session (-report-rate-session).
	PerSessionPerMinute int
	// PerIPPerHour bounds one reporter address (-report-rate-ip).
	PerIPPerHour int
	// MaxRecords and MaxAge bound the queue; tests shrink them.
	MaxRecords int
	MaxAge     time.Duration
	// Now is the clock; time.Now when nil.
	Now func() time.Time
	// Metrics counts what happens; nil is no counting.
	Metrics Metrics
}

// Metrics is what the queue counts. Labels are fixed reasons only.
type Metrics interface {
	ReportQueued()
	ReportDropped(reason string)
}

// Queue is one pod's report queue. Safe for concurrent use.
type Queue struct {
	opts Options
	boot string

	mu      sync.Mutex
	seq     uint64
	records []adminapi.ReportRecord // oldest first
	byIP    map[netip.Addr][]time.Time
}

// New builds a queue with a fresh boot ID.
func New(opts Options) *Queue {
	if opts.PerSessionPerMinute <= 0 {
		opts.PerSessionPerMinute = DefaultPerSessionPerMinute
	}
	if opts.PerIPPerHour <= 0 {
		opts.PerIPPerHour = DefaultPerIPPerHour
	}
	if opts.MaxRecords <= 0 {
		opts.MaxRecords = DefaultMaxRecords
	}
	if opts.MaxAge <= 0 {
		opts.MaxAge = DefaultMaxAge
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	return &Queue{opts: opts, boot: hex.EncodeToString(b[:]), byIP: make(map[netip.Addr][]time.Time)}
}

// Boot is the queue's boot ID: sequence numbers restart with it.
func (q *Queue) Boot() string { return q.boot }

// Session is one reporter session's limiter: the per-minute bound and the
// one-report-per-target rule (D7). Each room control session and each
// /subscribe session holds its own.
type Session struct {
	q       *Queue
	mu      sync.Mutex
	recent  []time.Time
	targets map[string]bool
}

// NewSession starts a reporter session.
func (q *Queue) NewSession() *Session {
	return &Session{q: q, targets: make(map[string]bool)}
}

// Submit applies the limits and, when they pass, queues rec stamped with
// a sequence number and the time. targetKey names the target for the
// one-per-target rule. It reports whether rec was queued; a caller acks
// either way (D5).
func (s *Session) Submit(addr netip.Addr, targetKey string, rec adminapi.ReportRecord) bool {
	q := s.q
	now := q.opts.Now()

	// s.mu is held to the end, so reports sent at once on one session can't
	// all pass the checks before any is recorded. Lock order: s.mu, then
	// q.mu; the queue never takes a session's.
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.targets[targetKey] {
		q.drop(DropDuplicate)
		return false
	}
	s.recent = keepSince(s.recent, now.Add(-time.Minute))
	if len(s.recent) >= q.opts.PerSessionPerMinute {
		q.drop(DropSessionRate)
		return false
	}

	q.mu.Lock()
	if addr.IsValid() {
		addr = addr.Unmap()
		hits := keepSince(q.byIP[addr], now.Add(-time.Hour))
		if len(hits) >= q.opts.PerIPPerHour {
			q.byIP[addr] = hits
			q.mu.Unlock()
			q.drop(DropIPRate)
			return false
		}
		q.byIP[addr] = append(hits, now)
		rec.ReporterAddr = addr.String()
	} else {
		rec.ReporterAddr = ""
	}
	expired := q.expireLocked(now)
	full := 0
	for len(q.records) >= q.opts.MaxRecords {
		q.records = q.records[1:]
		full++
	}
	q.seq++
	rec.Seq = q.seq
	rec.ReceivedAt = now.UTC()
	q.records = append(q.records, rec)
	q.pruneIPsLocked(now)
	q.mu.Unlock()

	s.recent = append(s.recent, now)
	s.targets[targetKey] = true

	for range expired {
		q.drop(DropExpired)
	}
	for range full {
		q.drop(DropQueueFull)
	}
	if m := q.opts.Metrics; m != nil {
		m.ReportQueued()
	}
	return true
}

// Drop counts a report refused before it reached the limits (an unknown
// target, yourself).
func (q *Queue) Drop(reason string) { q.drop(reason) }

func (q *Queue) drop(reason string) {
	if m := q.opts.Metrics; m != nil {
		m.ReportDropped(reason)
	}
}

// After returns up to limit records after seq, oldest first, and whether
// more follow. A boot that is not this queue's lists from the start.
func (q *Queue) After(boot string, seq uint64, limit int) ([]adminapi.ReportRecord, bool) {
	if limit <= 0 {
		limit = adminapi.MaxReportsPage
	}
	if boot != q.boot {
		seq = 0
	}
	q.mu.Lock()
	expired := q.expireLocked(q.opts.Now())
	var out []adminapi.ReportRecord
	more := false
	for _, r := range q.records {
		if r.Seq <= seq {
			continue
		}
		if len(out) == limit {
			more = true
			break
		}
		cp := r
		cp.BroadcastIDs = append([]string(nil), r.BroadcastIDs...)
		out = append(out, cp)
	}
	q.mu.Unlock()
	for range expired {
		q.drop(DropExpired)
	}
	if out == nil {
		out = []adminapi.ReportRecord{}
	}
	return out, more
}

// Len is the number of records held.
func (q *Queue) Len() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.records)
}

// expireLocked drops records older than MaxAge and returns how many.
func (q *Queue) expireLocked(now time.Time) int {
	cut := now.Add(-q.opts.MaxAge)
	n := 0
	for n < len(q.records) && q.records[n].ReceivedAt.Before(cut) {
		n++
	}
	q.records = q.records[n:]
	return n
}

// pruneIPsLocked forgets addresses with no report in the last hour, so the
// map is bounded by an hour's reporters.
func (q *Queue) pruneIPsLocked(now time.Time) {
	cut := now.Add(-time.Hour)
	for a, hits := range q.byIP {
		if len(hits) == 0 || hits[len(hits)-1].Before(cut) {
			delete(q.byIP, a)
		}
	}
}

func keepSince(ts []time.Time, cut time.Time) []time.Time {
	i := 0
	for i < len(ts) && ts[i].Before(cut) {
		i++
	}
	return ts[i:]
}
