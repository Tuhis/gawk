package reports

import (
	"net/netip"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type counts struct {
	mu      sync.Mutex
	queued  int
	dropped map[string]int
}

func (c *counts) ReportQueued() { c.mu.Lock(); c.queued++; c.mu.Unlock() }
func (c *counts) ReportDropped(r string) {
	c.mu.Lock()
	if c.dropped == nil {
		c.dropped = map[string]int{}
	}
	c.dropped[r]++
	c.mu.Unlock()
}

func newQueue(t *testing.T, o Options) (*Queue, *clock, *counts) {
	t.Helper()
	c := &clock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	m := &counts{}
	o.Now, o.Metrics = c.now, m
	return New(o), c, m
}

var addr = netip.MustParseAddr("192.0.2.7")

func rec(note string) adminapi.ReportRecord {
	return adminapi.ReportRecord{Category: "spam", Note: note, TargetKind: adminapi.ReportTargetStream, BroadcastIDs: []string{"ABCDEF"}}
}

func TestQueueStampsAndPages(t *testing.T) {
	q, c, m := newQueue(t, Options{})
	s := q.NewSession()
	for i, key := range []string{"a", "b", "c"} {
		if !s.Submit(addr, key, rec(key)) {
			t.Fatalf("report %d dropped", i)
		}
		c.add(time.Second)
	}
	got, more := q.After("", 0, 2)
	if len(got) != 2 || !more || got[0].Seq != 1 || got[1].Seq != 2 {
		t.Fatalf("first page = %+v more %v", got, more)
	}
	if got[0].ReporterAddr != "192.0.2.7" || got[0].ReceivedAt.IsZero() {
		t.Errorf("record = %+v", got[0])
	}
	// The right boot continues from the cursor; any other boot restarts.
	if got, _ := q.After(q.Boot(), 2, 0); len(got) != 1 || got[0].Seq != 3 {
		t.Errorf("after 2 = %+v", got)
	}
	if got, _ := q.After("stale-boot", 2, 0); len(got) != 3 {
		t.Errorf("a stale boot lists %d records, want all 3", len(got))
	}
	if m.queued != 3 {
		t.Errorf("queued = %d", m.queued)
	}
	// A copy: the caller cannot reach into the queue.
	got[0].BroadcastIDs[0] = "ZZZZZZ"
	if again, _ := q.After("", 0, 1); again[0].BroadcastIDs[0] != "ABCDEF" {
		t.Error("After handed out the queue's own slice")
	}
}

func TestOnePerTargetPerSession(t *testing.T) {
	q, _, m := newQueue(t, Options{})
	s := q.NewSession()
	if !s.Submit(addr, "person:3", rec("")) || s.Submit(addr, "person:3", rec("")) {
		t.Fatal("a second report about the same target was queued")
	}
	// Another session may report the same target.
	if !q.NewSession().Submit(netip.MustParseAddr("192.0.2.8"), "person:3", rec("")) {
		t.Fatal("another session's report dropped")
	}
	if m.dropped[DropDuplicate] != 1 {
		t.Errorf("dropped = %v", m.dropped)
	}
}

// Reports sent at once on one session (each standalone report stream runs
// in its own goroutine) are still one per target: the check and the
// record are one step (review of #1114, round 1).
func TestOnePerTargetHoldsUnderConcurrentSubmits(t *testing.T) {
	for range 50 {
		q, _, _ := newQueue(t, Options{PerSessionPerMinute: 100})
		s := q.NewSession()
		start := make(chan struct{})
		var wg sync.WaitGroup
		for range 8 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				s.Submit(netip.Addr{}, "person:3", rec(""))
			}()
		}
		close(start)
		wg.Wait()
		if got, _ := q.After("", 0, 100); len(got) != 1 {
			t.Fatalf("one target queued %d times", len(got))
		}
	}
}

func TestSessionRateLimit(t *testing.T) {
	q, c, m := newQueue(t, Options{PerSessionPerMinute: 2, PerIPPerHour: 100})
	s := q.NewSession()
	ok := 0
	for i := range 4 {
		if s.Submit(addr, string(rune('a'+i)), rec("")) {
			ok++
		}
	}
	if ok != 2 || m.dropped[DropSessionRate] != 2 {
		t.Fatalf("queued %d, dropped %v", ok, m.dropped)
	}
	c.add(61 * time.Second)
	if !s.Submit(addr, "z", rec("")) {
		t.Error("the window did not slide")
	}
}

func TestIPRateLimitAcrossSessions(t *testing.T) {
	q, c, m := newQueue(t, Options{PerSessionPerMinute: 100, PerIPPerHour: 3})
	ok := 0
	for range 5 {
		// A fresh session each time: reconnecting does not reset it.
		if q.NewSession().Submit(addr, "t", rec("")) {
			ok++
		}
	}
	if ok != 3 || m.dropped[DropIPRate] != 2 {
		t.Fatalf("queued %d, dropped %v", ok, m.dropped)
	}
	// An IPv4-mapped IPv6 address is the same reporter.
	if q.NewSession().Submit(netip.MustParseAddr("::ffff:192.0.2.7"), "t", rec("")) {
		t.Error("a mapped address escaped the limit")
	}
	c.add(time.Hour + time.Second)
	if !q.NewSession().Submit(addr, "t", rec("")) {
		t.Error("the hour did not slide")
	}
	// No address (a PoP guest): no per-address limit, no address recorded.
	q2, _, _ := newQueue(t, Options{PerIPPerHour: 1})
	for range 3 {
		if !q2.NewSession().Submit(netip.Addr{}, "t", rec("")) {
			t.Fatal("an addressless report was dropped by the address limit")
		}
	}
	if got, _ := q2.After("", 0, 0); got[0].ReporterAddr != "" {
		t.Errorf("addressless record carries %q", got[0].ReporterAddr)
	}
}

func TestQueueBoundDropsOldest(t *testing.T) {
	q, _, m := newQueue(t, Options{MaxRecords: 3, PerSessionPerMinute: 100, PerIPPerHour: 100})
	s := q.NewSession()
	for i := range 5 {
		s.Submit(addr, string(rune('a'+i)), rec(string(rune('a'+i))))
	}
	got, _ := q.After("", 0, 0)
	if len(got) != 3 || got[0].Note != "c" || got[2].Seq != 5 {
		t.Fatalf("held = %+v", got)
	}
	if m.dropped[DropQueueFull] != 2 {
		t.Errorf("dropped = %v", m.dropped)
	}
}

func TestQueueExpiresAfterMaxAge(t *testing.T) {
	q, c, m := newQueue(t, Options{})
	q.NewSession().Submit(addr, "a", rec("old"))
	c.add(23 * time.Hour)
	q.NewSession().Submit(netip.MustParseAddr("192.0.2.9"), "a", rec("new"))
	c.add(2 * time.Hour)
	got, _ := q.After("", 0, 0)
	if len(got) != 1 || got[0].Note != "new" {
		t.Fatalf("held after 25 h = %+v", got)
	}
	if m.dropped[DropExpired] != 1 || q.Len() != 1 {
		t.Errorf("dropped = %v, len %d", m.dropped, q.Len())
	}
}

func TestBootIDsDiffer(t *testing.T) {
	a, b := New(Options{}), New(Options{})
	if a.Boot() == b.Boot() {
		t.Fatal("two queues share a boot ID")
	}
}
