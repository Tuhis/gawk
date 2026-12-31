// Package readapi is R28's query surface (docs/33 TM6 + §4.6).
//
// One implementation, two façades: the MCP server (TM7) is a thin wrapper over
// these same handlers, so the two cannot drift.
//
// **Context discipline is an API property, not a habit (D10).** The failure
// this item exists to prevent is reachable by building it carelessly: 80
// fields × 200 samples of JSON is context incineration. So every tool has a
// bounded default response, `diagnose()` returns verdicts and evidence and
// NEVER the underlying series, and a documented 32 KB soft ceiling on any
// default response is asserted against a synthetic 4-hour session.
//
// The read side is never routed publicly (D14/D1): only ingest is. This
// aggregates every broadcast on the fleet and should be no more reachable than
// /statusz is today.
package readapi

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/live"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/relayscrape"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sessions"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sqlengine"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

// ResponseCeilingBytes is the documented soft ceiling on any DEFAULT response
// (D10). Not a hard truncation of arbitrary output — a bound the default
// projections are designed to sit inside, and which a test asserts against a
// synthetic 4-hour session.
const ResponseCeilingBytes = 32 << 10

// DefaultTimelinePoints is how many points get_session returns without an
// explicit window: enough to see a session's shape, few enough to read.
const DefaultTimelinePoints = 40

// DefaultRowLimit bounds the list endpoints.
const DefaultRowLimit = 50

// API serves the read handlers.
type API struct {
	store     *store.Store
	live      *live.Projection
	now       func() time.Time
	dashboard string
	rs        []rules.Rule
	// statsKey keys the code -> broadcast-key lookup (see resolve.go). Empty
	// disables it: without the fleet key the digest cannot be computed at all.
	statsKey []byte
	// retentionDays is the RAW window, mirrored here purely so a read answer can
	// state its own boundary (UD10). The prune loop owns the actual deletion.
	retentionDays int
	// scrapeInterval is the relay's own cadence. TH4 draws each lane at the
	// resolution its source can support, and a lane cannot state its cadence
	// without being told it.
	scrapeInterval time.Duration
	// annotations is TH8's write path. Nil where no store is wired, which makes
	// the endpoints report themselves unavailable rather than 500.
	annotations AnnotationStore
	// sql is TH10's engine. Nil in a build without one (§8 Q1's resolution), and
	// the console says so plainly rather than rendering a broken editor.
	sql SQLEngine
	// sqlOpenErr is why a configured engine is absent, when it failed to open.
	sqlOpenErr error
	// ask is R82's question box (ask.go). Nil when no provider is configured,
	// which is the default.
	ask Asker
	// askProvider is the configured provider kind, so a box that was asked
	// for and cannot work says why instead of vanishing.
	askProvider string
}

// Options configure the API.
type Options struct {
	Store *store.Store
	Live  *live.Projection
	Now   func() time.Time
	// DashboardBase is prefixed to the deep links a verdict carries, so a
	// machine can hand a human something to LOOK at rather than a wall of
	// numbers.
	DashboardBase string
	// StatsKey is the fleet stats key, the SAME value the relay obfuscates
	// /statusz broadcast ids with. Optional and empty by default — it is only
	// needed to let an operator find a stream by the code they already hold,
	// and holding it widens what a compromise of this pod yields (resolve.go).
	StatsKey []byte
	// RetentionDays is the configured RAW window. Optional: zero means "do not
	// claim a boundary", which reads as an unknown rather than as "nothing was
	// pruned" (UD10).
	RetentionDays int
	// ScrapeInterval is the relay scrape cadence, so TH4's relay lane can state
	// the resolution it is entitled to be read at.
	ScrapeInterval time.Duration
	// Annotations is TH8's store. Optional; without one the write path reports
	// itself unavailable.
	Annotations AnnotationStore
	// SQL is TH10's engine. Optional; without one the console says so (§8 Q1).
	SQL SQLEngine
	// SQLOpenErr is why SQL is nil when the engine was configured and failed
	// to open. A failure, not a build property, and the console says which.
	SQLOpenErr error
	// Ask is R82's question box. Optional and off by default.
	Ask Asker
	// AskProvider is the configured -ask-provider ("none" or empty when off).
	AskProvider string
}

// New builds the read API.
func New(opts Options) (*API, error) {
	if opts.Store == nil {
		return nil, errors.New("readapi: Store is required")
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	return &API{
		store: opts.Store, live: opts.Live, now: opts.Now,
		dashboard: opts.DashboardBase, rs: rules.Playbook(),
		statsKey:      opts.StatsKey,
		retentionDays: opts.RetentionDays,
		// Defaulted rather than required: an API built without it (every
		// existing test) should still be able to LABEL the relay lane, and the
		// scraper's own default is the honest guess.
		scrapeInterval: orDuration(opts.ScrapeInterval, 5*time.Second),
		annotations:    opts.Annotations,
		sql:            opts.SQL,
		sqlOpenErr:     opts.SQLOpenErr,
		ask:            opts.Ask,
		askProvider:    opts.AskProvider,
	}, nil
}

func orDuration(d, def time.Duration) time.Duration {
	if d <= 0 {
		return def
	}
	return d
}

// --- list_broadcasts ------------------------------------------------------

// BroadcastSummary is one row of list_broadcasts.
type BroadcastSummary struct {
	BroadcastKey string         `json:"broadcastKey"`
	Sessions     int            `json:"sessions"`
	Viewers      int            `json:"viewers"`
	FirstSeenMs  int64          `json:"firstSeenMs"`
	LastSeenMs   int64          `json:"lastSeenMs"`
	WorstVerdict rules.Severity `json:"worstVerdict"`
	Live         bool           `json:"live"`
}

// ListBroadcasts summarizes broadcasts since a time, worst-first. Built from
// rollup rows, so a session still open is not counted until it finalizes.
func (a *API) ListBroadcasts(since time.Time, limit int) ([]BroadcastSummary, error) {
	rows, err := a.rollups(since)
	if err != nil {
		return nil, err
	}
	byKey := map[string]*BroadcastSummary{}
	for _, r := range rows {
		// R93 (docs/97 §7): a call session's broadcastKey is its ROOM key,
		// not a broadcast; filing it as one is what the participant role
		// exists to avoid.
		if r.Role == "participant" {
			continue
		}
		s, ok := byKey[r.BroadcastKey]
		if !ok {
			s = &BroadcastSummary{BroadcastKey: r.BroadcastKey, WorstVerdict: rules.SeverityOK}
			byKey[r.BroadcastKey] = s
		}
		s.Sessions++
		if r.Role == "viewer" {
			s.Viewers++
		}
		if s.FirstSeenMs == 0 || (r.StartedAt > 0 && r.StartedAt < s.FirstSeenMs) {
			s.FirstSeenMs = r.StartedAt
		}
		if r.EndedAt > s.LastSeenMs {
			s.LastSeenMs = r.EndedAt
		}
		if v := severityOfRow(r); v.Rank() > s.WorstVerdict.Rank() {
			s.WorstVerdict = v
		}
	}
	if a.live != nil {
		for _, b := range a.live.Snapshot().Live {
			if callOnly(b) {
				continue
			}
			s, ok := byKey[b.BroadcastKey]
			if !ok {
				s = &BroadcastSummary{BroadcastKey: b.BroadcastKey, WorstVerdict: rules.SeverityOK}
				byKey[b.BroadcastKey] = s
			}
			s.Live = true
			if v := maxSeverity(b.Severity, b.WorstViewer); v.Rank() > s.WorstVerdict.Rank() {
				s.WorstVerdict = v
			}
		}
	}

	out := make([]BroadcastSummary, 0, len(byKey))
	for _, s := range byKey {
		out = append(out, *s)
	}
	// Live first, then severity: only a live problem can still be acted on.
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Live != out[j].Live {
			return out[i].Live
		}
		if out[i].WorstVerdict.Rank() != out[j].WorstVerdict.Rank() {
			return out[i].WorstVerdict.Rank() > out[j].WorstVerdict.Rank()
		}
		return out[i].LastSeenMs > out[j].LastSeenMs
	})
	return clamp(out, limit, DefaultRowLimit), nil
}

// --- list_sessions --------------------------------------------------------

// SessionSummary is a PROJECTION of a rollup row, not the row itself: a list
// endpoint that returned whole rows would blow the response ceiling on its
// first page (D10).
type SessionSummary struct {
	SessionID     string         `json:"sessionId"`
	BroadcastKey  string         `json:"broadcastKey"`
	Role          string         `json:"role"`
	Browser       string         `json:"browser,omitempty"`
	OS            string         `json:"os,omitempty"`
	StartedAtMs   int64          `json:"startedAtMs,omitempty"`
	DurationMs    int64          `json:"durationMs,omitempty"`
	Severity      rules.Severity `json:"severity"`
	Stalls        int            `json:"stalls"`
	Reconnects    int            `json:"reconnects"`
	RelayCoverage string         `json:"relayCoverage"`
	// Media (R93, docs/97 D12) is "call" or "camera"; absent for a stream,
	// so a stream row is byte-identical to before (UD1).
	Media string `json:"media,omitempty"`
	// Distrust is set when the row's own data quality makes its verdict
	// unreliable — a high anomaly count, a truncated session, dropped batches.
	Distrust string `json:"distrust,omitempty"`
}

// ListSessionsQuery filters list_sessions.
type ListSessionsQuery struct {
	BroadcastKey string
	Role         string
	Verdict      string
	Since        time.Time
	Limit        int
}

// ListSessions returns projected rollup rows: finished sessions only. A live
// session has no row until it finalizes; LiveSnapshot is where it is.
func (a *API) ListSessions(q ListSessionsQuery) ([]SessionSummary, error) {
	rows, err := a.rollups(q.Since)
	if err != nil {
		return nil, err
	}
	out := make([]SessionSummary, 0, len(rows))
	for _, r := range rows {
		if q.BroadcastKey != "" && r.BroadcastKey != q.BroadcastKey {
			continue
		}
		if q.Role != "" && r.Role != q.Role {
			continue
		}
		sev := severityOfRow(r)
		if q.Verdict != "" && string(sev) != q.Verdict {
			continue
		}
		out = append(out, SessionSummary{
			SessionID: r.SessionID, BroadcastKey: r.BroadcastKey, Role: r.Role,
			Browser: r.Browser, OS: r.OS, StartedAtMs: r.StartedAt, DurationMs: r.DurationMs,
			Severity: sev, Stalls: r.Stalls, Reconnects: r.Reconnects,
			RelayCoverage: r.RelayCoverage, Media: r.Media, Distrust: distrustReason(r),
		})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].StartedAtMs > out[j].StartedAtMs })
	return clamp(out, q.Limit, DefaultRowLimit), nil
}

// --- get_session ----------------------------------------------------------

// Timeline is get_session's bounded default response: a DOWNSAMPLED
// projection over a curated field set, plus every event. Events are never
// downsampled — they are the story, and there are few of them.
type Timeline struct {
	SessionID   string               `json:"sessionId"`
	Role        string               `json:"role"`
	Fields      []string             `json:"fields"`
	Points      []map[string]float64 `json:"points"`
	Events      []sessions.Record    `json:"events,omitempty"`
	Downsampled bool                 `json:"downsampled"`
	TotalSample int                  `json:"totalSamples"`
	Config      map[string]string    `json:"config,omitempty"`
	Note        string               `json:"note,omitempty"`

	// --- R31 (docs/36 TH2), all opt-in ------------------------------------
	//
	// Every field below is `omitempty` AND is only ever populated when the
	// caller asked for detail. That is UD1 as a mechanism rather than an
	// intention: `get_session`'s default response — the one the 32 KB ceiling
	// is asserted against, and the one a model pays for — is byte-identical to
	// what it was before R31 existed.

	// BroadcastKey and StartedAtMs turn a bare timeline into something
	// placeable. `tMs` on every point is RELATIVE to session start (the client
	// measures it with performance.now()), so absolute time — UD5's primary
	// axis for anything historical — is startedAtMs + tMs and cannot be
	// recovered without this.
	BroadcastKey string `json:"broadcastKey,omitempty"`
	// RoomKey (R42, RM8) is the HMAC'd room this session reported, if any.
	// Detail-only like BroadcastKey, so the MCP default stays byte-identical.
	RoomKey     string `json:"roomKey,omitempty"`
	StartedAtMs int64  `json:"startedAtMs,omitempty"`
	EndedAtMs   int64  `json:"endedAtMs,omitempty"`
	// ClockOffsetMs is the median of (service receive clock − client clock)
	// across this session's stored lines. A client with a skewed clock is
	// perfectly normal, and TH4 puts several of them on ONE axis — so the
	// offset is measured and published rather than assumed to be zero. Applying
	// it is the caller's call; publishing it is what makes the choice informed.
	ClockOffsetMs float64 `json:"clockOffsetMs,omitempty"`
	// Step is the downsampling bucket size actually used. 1 means full
	// resolution.
	Step int `json:"step,omitempty"`
	// FromMs/ToMs echo the requested window, in ABSOLUTE ms. Absent means the
	// whole session.
	FromMs int64 `json:"fromMs,omitempty"`
	ToMs   int64 `json:"toMs,omitempty"`
	// Available is every field name this session actually reported, including
	// ones no build of this service has a type for. D15 keeps unknown fields
	// verbatim on disk; this is what lets the explorer offer them instead of
	// silently pretending a session only carries what the catalogue knows.
	Available []string `json:"available,omitempty"`
	// Truncated is set when the window held more samples than the response
	// bound allows, so a chart can say it is not showing everything rather
	// than quietly drawing a shorter session.
	Truncated bool `json:"truncated,omitempty"`
	// Live is whether the projection still holds this session open.
	//
	// It cannot be inferred from EndedAtMs, and the difference matters: when a
	// session supplies no end of its own, `ParseTimeline` falls back to the last
	// `receivedAtMs`, so EVERY session — open or finished — comes back with one.
	// A detail page testing for its absence would never refresh a live session,
	// which is precisely TH2's "updates as batches land". The projection is the
	// only thing that actually knows, so it is what is asked.
	Live bool `json:"live,omitempty"`
}

// curatedViewer / curatedBroadcaster are the default field sets. The full
// firehose requires naming fields AND a window explicitly (D10).
var curatedViewer = []string{
	"tMs", "receivedFps", "decoderFps", "renderedFps",
	"timeSinceLastFrameMs", "capToRenderMs", "playoutOffsetMs", "reorderGapResyncs",
}

var curatedBroadcaster = []string{
	"tMs", "captureFps", "encoderFps", "sentFps", "encoderQueueDepth", "viewerCount",
}

// GetSession returns a bounded timeline. `fields` and `window` opt into more.
//
// Kept at exactly its old signature and behaviour: it is what the MCP surface
// calls, and UD1's rule is that the machine-facing default does not move
// because a browser wanted more. Everything R31 added lives on SessionQuery.
func (a *API) GetSession(sessionID string, fields []string, points int) (*Timeline, error) {
	return a.GetSessionDetail(sessionID, SessionQuery{Fields: fields, Points: points})
}

// GetSessionDetail is get_session with TH2's window, full-resolution opt-in and
// placement envelope. A zero SessionQuery reproduces GetSession byte for byte.
func (a *API) GetSessionDetail(sessionID string, q SessionQuery) (*Timeline, error) {
	ref, err := a.store.FindSession(sessionID)
	if err != nil {
		return nil, err
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		return nil, err
	}
	in := sessions.ParseTimeline(sessions.Live{Ref: ref}, lines)

	fields, points := q.Fields, q.Points
	if len(fields) == 0 {
		fields = curatedViewer
		if in.Role == "broadcaster" {
			fields = curatedBroadcaster
		}
	}
	if points <= 0 {
		points = DefaultTimelinePoints
	}
	if q.Full {
		// Full resolution still declares a bound (UD1): a 4-hour session at the
		// 2 s cadence is ~7 200 samples, and an unbounded projection is how a
		// browser request becomes a memory incident on a service that is also
		// carrying ingest.
		points = MaxTimelinePoints
	}

	tl := &Timeline{SessionID: sessionID, Role: in.Role, Fields: fields}
	// The window is expressed in ABSOLUTE ms because that is the only vocabulary
	// shared with a relay log, a release timestamp, or another session (UD5).
	// Samples carry client-relative tMs, so the conversion happens here, once.
	if q.FromMs > 0 || q.ToMs > 0 {
		in.Samples = windowSamples(in.Samples, in.StartedAtMs, q.FromMs, q.ToMs)
		tl.FromMs, tl.ToMs = q.FromMs, q.ToMs
	}
	tl.TotalSample = len(in.Samples)
	// Downsampling is ENVELOPE-PRESERVING, not decimation (D16).
	//
	// Taking every Nth sample is the wrong reduction for troubleshooting: it
	// drops transients silently, and transients are the whole question. A
	// 4-second dip in a 30-minute session had roughly an 8 % chance of
	// surviving into the default view — so the timeline agreed with the
	// median that nothing was wrong, for the same reason and just as wrongly.
	//
	// Each bucket instead yields the sample with the LOWEST value of the
	// role's primary rate, so a dip can never be downsampled away. The sample
	// is a real one, never a synthetic per-field aggregate: an interpolated
	// point is a reading nothing ever observed, which is a bad thing to hand
	// someone who is trying to understand what happened.
	primary, _ := rollup.PrimarySeries(in.Role)
	step := 1
	if len(in.Samples) > points {
		step = (len(in.Samples) + points - 1) / points
		tl.Downsampled = true
		tl.Note = fmt.Sprintf(
			"worst of every %d of %d samples by %s, so dips survive; name fields and a window for more",
			step, len(in.Samples), primary)
	}
	for i := 0; i < len(in.Samples); i += step {
		end := min(i+step, len(in.Samples))
		s := in.Samples[worstIn(in.Samples[i:end], primary)+i]
		pt := map[string]float64{"tMs": s.TMs}
		for _, f := range fields {
			if f == "tMs" {
				continue
			}
			if v, ok := schema.Number(s.Stats, f); ok {
				pt[f] = v
			} else if b, ok := schema.Bool(s.Stats, f); ok {
				// Points are numeric; a bool rides as 0/1, which the
				// explorer draws as a step line.
				pt[f] = boolF(b)
			}
		}
		tl.Points = append(tl.Points, pt)
	}
	for _, ln := range lines {
		var rec sessions.Record
		if err := json.Unmarshal(ln, &rec); err != nil || rec.Kind != "event" {
			continue
		}
		rec.Stats = nil
		// The room key rides on every stored line (R42, RM8) but is published
		// ONCE, on the detail envelope — never per event, where it would
		// reach the MCP default that UD1 keeps byte-identical.
		rec.RoomKey = ""
		if tl.FromMs > 0 || tl.ToMs > 0 {
			at := in.StartedAtMs + int64(rec.TMs)
			if (tl.FromMs > 0 && at < tl.FromMs) || (tl.ToMs > 0 && at > tl.ToMs) {
				continue
			}
		}
		tl.Events = append(tl.Events, rec)
	}
	if q.Detail {
		tl.Step = step
		tl.BroadcastKey = in.BroadcastKey
		tl.RoomKey = in.RoomKey
		tl.StartedAtMs = in.StartedAtMs
		tl.EndedAtMs = in.EndedAtMs
		tl.ClockOffsetMs = clockOffset(lines, in.StartedAtMs)
		tl.Available = observedFields(in.Samples)
		tl.Live = a.liveSessionIDs()[sessionID]
		// Full resolution that hit its bound is announced. The alternative — a
		// chart quietly drawing a downsampled line while its caller believes it
		// asked for every sample — is exactly UD9's failure in a new place.
		tl.Truncated = q.Full && step > 1
		if tl.Truncated {
			tl.Note = fmt.Sprintf(
				"full resolution was capped at %d points: showing worst of every %d of %d samples by %s; narrow the window for raw",
				MaxTimelinePoints, step, tl.TotalSample, primary)
		}
	}
	return tl, nil
}

// SessionQuery is TH2's opt-in surface over get_session. Its zero value is the
// old behaviour exactly, which is what makes UD1 checkable rather than
// asserted.
type SessionQuery struct {
	// Fields and Points are get_session's existing knobs.
	Fields []string
	Points int
	// FromMs/ToMs bound the window in ABSOLUTE ms. Zero means unbounded on that
	// side. This is what lets a live detail page fetch what has arrived since
	// its last tick instead of re-parsing the whole file every 2 s — GetSession
	// parses every line of a session file per call, which is fine for a click
	// and unacceptable on a poll.
	FromMs, ToMs int64
	// Full asks for every sample in the window rather than DefaultTimelinePoints
	// buckets, still bounded by MaxTimelinePoints.
	Full bool
	// Detail adds the placement envelope: broadcast key, session span, clock
	// offset, step and the observed field list. Off for MCP, on for the UI.
	Detail bool
}

// MaxTimelinePoints bounds a full-resolution request. A 4-hour session at the
// 2 s report cadence is ~7 200 samples; this leaves room for a much longer one
// and still refuses to project an unbounded array into memory on a service
// that is simultaneously carrying ingest (UD1: a UI-shaped endpoint declares
// its own bounds rather than borrowing the machine surface's).
const MaxTimelinePoints = 20000

// windowSamples clips a session's samples to an absolute-time window. Samples
// carry client-relative tMs, so the session's own start is the origin.
func windowSamples(samples []rollup.Sample, startedAtMs, fromMs, toMs int64) []rollup.Sample {
	out := samples[:0:0]
	for _, s := range samples {
		at := startedAtMs + int64(s.TMs)
		if fromMs > 0 && at < fromMs {
			continue
		}
		if toMs > 0 && at > toMs {
			continue
		}
		out = append(out, s)
	}
	return out
}

// clockOffset is the median of (service receive clock − client clock) over a
// session's stored lines.
//
// The median rather than the mean, and over every line rather than the first:
// a single retried batch lands with a receive time minutes after its samples
// were taken, and one such outlier would drag a mean far enough to misplace a
// whole lane on TH4's shared axis. Zero when nothing can be compared, which is
// the honest answer and also the one that changes nothing.
func clockOffset(lines [][]byte, startedAtMs int64) float64 {
	if startedAtMs <= 0 {
		return 0
	}
	var deltas []float64
	for _, ln := range lines {
		var rec sessions.Record
		if err := json.Unmarshal(ln, &rec); err != nil || rec.ReceivedAtMs <= 0 || rec.Kind != "sample" {
			continue
		}
		deltas = append(deltas, float64(rec.ReceivedAtMs)-(float64(startedAtMs)+rec.TMs))
	}
	return median(deltas)
}

// observedFields lists every field name a session's samples actually carried,
// including ones this build has no type for.
//
// D15 keeps unknown fields verbatim on disk precisely so a client running ahead
// of the service does not lose telemetry; without this the explorer would be
// the place that loses it instead, by offering only what the catalogue knows.
func observedFields(samples []rollup.Sample) []string {
	seen := map[string]bool{}
	for _, s := range samples {
		for k := range s.Stats {
			seen[k] = true
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// --- diagnose -------------------------------------------------------------

// Diagnose runs the playbook over one stored session (docs/33 D6).
//
// It returns verdicts + evidence, never the underlying series. An MCP surface
// that dumps 80-field series is WORSE than today's copy-paste, because it
// spends context to arrive at the same place.
func (a *API) Diagnose(sessionID string) (*rules.Report, error) {
	ref, err := a.store.FindSession(sessionID)
	if err != nil {
		return nil, err
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		return nil, err
	}
	row, in, relayObs := a.joinedRow(ref, lines)

	f := a.factsFor(row, in, relayObs)
	rep := rules.Evaluate(f, a.rs)
	rep.Subject = sessionID
	if a.dashboard != "" {
		rep.DashboardURL = a.dashboard + "#/session/" + sessionID
	}
	return &rep, nil
}

// joinedRow rebuilds a stored session's row the way finalize does: the
// rollup, then TM4's JoinRelay over the relay's observations. Without the
// join, relayCoverage stays at its "none" default, and since factsFor only
// detects coverage itself for a viewer, every watched broadcaster was
// caveated as client-only by diagnose() while its stored verdict (and the
// rollups view) said "full".
func (a *API) joinedRow(ref store.SessionRef, lines [][]byte) (rollup.Row, rollup.Input, [][]byte) {
	in := sessions.ParseTimeline(sessions.Live{Ref: ref}, lines)
	row := rollup.Compute(in)
	relayObs, _ := a.store.ReadRelay(ref.Date)
	JoinRelay(&row, relayObs, a.scrapeInterval)
	return row, in, relayObs
}

// DiagnoseRow builds a report from an already-computed row + timeline. Used at
// finalize so the STORED verdict and a later diagnose() of the same session
// come out of one code path.
func (a *API) DiagnoseRow(row rollup.Row, in rollup.Input, relayObs [][]byte) rules.Report {
	f := a.factsFor(row, in, relayObs)
	rep := rules.Evaluate(f, a.rs)
	rep.Subject = row.SessionID
	if a.dashboard != "" {
		rep.DashboardURL = a.dashboard + "#/session/" + row.SessionID
	}
	return rep
}

// factsFor assembles the fact set: the client's own numbers, the relay's
// observations joined by sessionId, and the caveats that cap how much either
// should be believed.
func (a *API) factsFor(row rollup.Row, in rollup.Input, relayLines [][]byte) *rules.Facts {
	f := rules.NewFacts(row.SessionID, "session", row.Role)
	f.Media = row.Media
	// R93 (docs/97 D13): the call facts, over the whole session.
	setCallFacts(f, row, in)
	// docs/78 D8: a session reads the relay that served it — a PoP's
	// observations for a session that PoP issued, the home fleet's for a
	// home session — never the other's, even for the same broadcast.
	relayLines = relayscrape.FilterIssuer(relayLines, row.Issuer)

	// Client side: the LAST observed value of each live signal, plus the
	// worst-case of the experiential series (a session's verdict is about how
	// bad it got, not how it ended).
	if n := len(in.Samples); n > 0 {
		last := in.Samples[n-1].Stats
		for _, name := range factClientFields {
			if v, ok := schema.Number(last, name); ok {
				f.SetClient(name, v)
			}
		}
		if hidden, ok := schema.Bool(last, "documentHidden"); ok {
			f.SetClient("documentHidden", boolF(hidden))
		}
		if idle, ok := schema.Bool(last, "dvrIdle"); ok {
			f.SetClient("dvrIdle", boolF(idle))
		}
		if hw, ok := schema.Bool(last, "isHardwareAccelerated"); ok {
			f.SetClient("isHardwareAccelerated", boolF(hw))
		}
		// R29 finding 3 (docs/34): the receive-buffer verdict is a nested
		// object, and schema.Number is a flat lookup — so the field shipped
		// invisible to every fleet surface (get_session, diagnose, the
		// dashboard), which is precisely where "did the fix take on this
		// viewer?" has to be answerable. Flattened here, the same shape
		// audioBuffer uses.
		if db := schema.Nested(last, "datagramBuffer"); db != nil {
			if v, ok := schema.Number(db, "defaultDepth"); ok {
				f.SetClient("datagramBufferDefault", v)
			}
			if v, ok := schema.Number(db, "effective"); ok {
				f.SetClient("datagramBufferDepth", v)
			}
			if v, ok := schema.Bool(db, "governsDrops"); ok {
				f.SetClient("datagramBufferGovernsDrops", boolF(v))
			}
		}
		if ab := schema.Nested(last, "audioBuffer"); ab != nil {
			if v, ok := schema.Number(ab, "overflowDrops"); ok {
				f.SetClient("audioOverflowDrops", v)
			}
			if v, ok := schema.Number(ab, "gapsConcealed"); ok {
				f.SetClient("audioGapsConcealed", v)
			}
		}
		for name, v := range row.Config {
			f.SetText(name, v)
		}
	}
	// Session-level overrides, computed over the whole timeline rather than
	// whatever the last sample happened to be.
	//
	// Every funnel rule compares two rates, and both sides MUST be measured
	// the same way. An earlier version took the median of one side and the p05
	// of the other, which made the comparison "typical received vs. worst
	// decoded" — guaranteed to look like a gap on any session with a warmup
	// ramp, and it fired `decoder-choking` on a clean 30 fps loopback stream in
	// the e2e pass. A verdict that is confidently wrong is the risk docs/33 §8
	// names; mixing statistics across a ratio is how you manufacture one.
	//
	// Medians on both sides answer the question a session verdict actually
	// asks: did this stage keep up for MOST of the session? The bad tail is
	// still recorded — it is on the rollup row, and the stall fields name the
	// episodes — it just does not get to masquerade as one side of a ratio.
	for _, name := range []string{
		"receivedFps", "decoderFps", "renderedFps",
		"captureFps", "encoderFps", "sentFps",
	} {
		if st := row.Series[name]; st != nil {
			f.SetClient(name, st.Median)
		}
	}
	// The playout offset is not half of a ratio: its rule asks whether the
	// buffer ever pinned at its clamp, which is a tail question.
	if st := row.Series["playoutOffsetMs"]; st != nil {
		f.SetClient("playoutOffsetMs", st.P95)
	}
	if row.Role == "broadcaster" {
		setUplinkLoss(f, row.Counters)
		setMemory(f, row)
	}
	if row.LongestStallMs > 0 {
		f.SetClient("timeSinceLastFrameMs", row.LongestStallMs)
	}
	// Dip episodes (D16). These are the ONLY facts here derived from the tail
	// rather than the middle, and they are deliberately not part of any ratio:
	// the funnel medians above stay exactly what they were, and these answer a
	// different question beside them.
	setEpisodeFacts(f, row.Episodes, row.Role)
	// R87 (docs/91 SG3): goodput over the session, overall and per
	// connection by stripe width — the same derivation the live window runs.
	if row.Role == "viewer" {
		for name, v := range rollup.DeriveGoodput(in.Samples).Facts() {
			f.SetClient(name, v)
		}
	}

	// Relay side, joined by sessionId (TM4).
	coverage := "none"
	// The relayed RATE is a first/last pair, not a total: playbook row 10 asks
	// whether frames were moving while a publisher was attached, and a total
	// cannot answer that (review finding 5 — nothing produced this signal at
	// all, so the rule was dead on both paths). Only the ORIGIN's observations
	// are used: an edge's counter is a different leg, and a re-home would make
	// the pair a comparison between two unrelated counters.
	var first, last, anyLast *relayObservation
	var path pathFacts
	for _, ln := range relayLines {
		var o relayObservation
		if err := json.Unmarshal(ln, &o); err != nil {
			continue
		}
		if o.Broadcast != nil && o.BroadcastKey == row.BroadcastKey && !relayscrape.IsEdgeRole(o.Role) &&
			o.AtMs >= in.StartedAtMs && (in.EndedAtMs == 0 || o.AtMs <= in.EndedAtMs) {
			cur := o
			if first == nil || cur.AtMs < first.AtMs {
				f := cur
				first = &f
			}
			if last == nil || cur.AtMs > last.AtMs {
				l := cur
				last = &l
			}
		}
		if o.viewerOf(row.SessionID) {
			coverage = "full"
			f.SetRelay("subscriberDropped", float64(o.Subscriber.Dropped))
			f.SetRelay("keyframesDropped", float64(o.Subscriber.KeyframesDropped))
			f.SetRelay("carrierQueueOverflow", float64(o.Subscriber.CarrierQueueOverflow))
			f.SetRelay("carrierRecordsDropped", float64(o.Subscriber.CarrierRecordsDropped))
			f.SetRelay("dvrResyncs", float64(o.Subscriber.DVRResyncs))
			f.SetRelay("dvrLagMs", float64(o.Subscriber.DVRLagMs))
			f.SetRelay("queueDepth", float64(o.Subscriber.QueueDepth))
			if o.Subscriber.DVR && o.Subscriber.DVRBufferMs > 0 {
				f.SetRelay("dvrBufferMs", float64(o.Subscriber.DVRBufferMs))
			}
			path.observe(o.subscriberPath())
		}
		if o.BroadcastKey == row.BroadcastKey && o.Broadcast != nil {
			f.SetRelay("publisherActive", boolF(o.Broadcast.PublisherActive))
			f.SetRelay("publisherPopLeg", boolF(o.Broadcast.PublisherKind == relayscrape.PublisherKindPopLeg))
			if !relayscrape.IsEdgeRole(o.Role) && (anyLast == nil || o.AtMs > anyLast.AtMs) {
				a := o
				anyLast = &a
			}
		}
	}
	// Leg A over THIS session's span, not the broadcast's lifetime. A session
	// with no observation inside its span falls back to the broadcast's
	// latest, lifetime, as before.
	if last != nil {
		setIngressRatios(f, first, last)
	} else {
		setIngressRatios(f, nil, anyLast)
	}

	// The broadcast-level facts the LIVE path has always had and this one
	// silently lacked. Four more rules were dead here for the same reason row
	// 10 was dead everywhere — leg-B-single-viewer, relay-egress-saturation,
	// bandwidth-cap and viewer-count-gap all require signals that were only
	// ever derived for the dashboard, so diagnose() could not fire a third of
	// the playbook. The stored observations carried the numbers all along.
	if last != nil {
		bc := last.Broadcast
		f.SetRelay("framesRelayed", float64(bc.FramesRelayed))
		f.SetRelay("ingressFramesLost", float64(bc.IngressFramesLost))
		f.SetRelay("viewersGlobal", float64(bc.ViewersGlobal))
		f.SetRelay("datagramsDropped", float64(bc.DatagramsDropped))
		f.SetRelay("bandwidthDroppedDatagrams", float64(bc.BandwidthDroppedDatagrams))
		f.SetRelay("keyframeStreamsIn", float64(bc.KeyframeStreamsIn))

		setAudienceFacts(f, bc)
	}
	path.set(f)
	// The stream's bitrate as the origin ingested it over this session's
	// span (docs/91 SG3): the supply a viewer's goodput is judged against.
	if first != nil && last != nil && first.Pod == last.Pod {
		if bps, fps, ok := relayscrape.StreamRates(first.Broadcast.ingress(), last.Broadcast.ingress(),
			first.AtMs, last.AtMs); ok {
			f.SetRelay("streamBitrateBps", bps)
			f.SetRelay("streamFramesPerSec", fps)
		}
	}
	if first != nil && last != nil && last.AtMs > first.AtMs &&
		last.Broadcast.FramesRelayed >= first.Broadcast.FramesRelayed {
		secs := float64(last.AtMs-first.AtMs) / 1000
		f.SetRelay("framesRelayedPerSec",
			float64(last.Broadcast.FramesRelayed-first.Broadcast.FramesRelayed)/secs)
	}
	if row.RelayCoverage != "" && row.RelayCoverage != "none" {
		coverage = row.RelayCoverage
	}

	// Caveats: reasons to distrust this whole report, surfaced rather than
	// silently reducing confidence.
	if coverage == "none" {
		f.Caveats = append(f.Caveats,
			"no relay-side observation of this session — every verdict below rests on client testimony alone (docs/33 D5/D7)")
	}
	if d := distrustReason(row); d != "" {
		f.Caveats = append(f.Caveats, d)
	}
	return f
}

// worstIn returns the index (within the bucket) of the sample with the lowest
// reading of `field`. Falls back to the bucket's first sample when nothing in
// it reported the field — which keeps a timeline of an unrelated field working
// exactly as decimation did, rather than collapsing to nothing.
func worstIn(bucket []rollup.Sample, field string) int {
	best, found := 0, false
	var lowest float64
	for i, s := range bucket {
		v, ok := schema.Number(s.Stats, field)
		if !ok {
			continue
		}
		if !found || v < lowest {
			best, lowest, found = i, v, true
		}
	}
	return best
}

// setEpisodeFacts publishes the dip facts for a row's primary series (D16).
// Keyed off the role's own series so a broadcaster row is judged on what it
// sent and a viewer row on what it received.
func setEpisodeFacts(f *rules.Facts, episodes map[string]*rollup.Episodes, role string) {
	field, _ := rollup.PrimarySeries(role)
	ep := episodes[field]
	if ep == nil {
		return
	}
	for name, v := range ep.Facts() {
		f.SetClient(name, v)
	}
}

// relayBroadcast is the slice of a stored broadcast observation the read
// path reads.
type relayBroadcast struct {
	PublisherActive           bool              `json:"publisherActive"`
	PublisherKind             string            `json:"publisherKind"`
	FramesRelayed             uint64            `json:"framesRelayed"`
	IngressFramesLost         uint64            `json:"ingressFramesLost"`
	IngressChunksLost         uint64            `json:"ingressChunksLost"`
	IngressFramesDamaged      uint64            `json:"ingressFramesDamaged"`
	IngressFramesExpected     uint64            `json:"ingressFramesExpected"`
	IngressChunksExpected     uint64            `json:"ingressChunksExpected"`
	ViewersGlobal             uint32            `json:"viewersGlobal"`
	DatagramsDropped          uint64            `json:"datagramsDropped"`
	BandwidthDroppedDatagrams uint64            `json:"bandwidthDroppedDatagrams"`
	KeyframeStreamsIn         uint64            `json:"keyframeStreamsIn"`
	IngressDatagramBytes      uint64            `json:"ingressDatagramBytes"`
	KeyframeBytesIn           uint64            `json:"keyframeBytesIn"`
	SubscriberDetails         []relaySubscriber `json:"subscriberDetails"`
}

// ingress is the slice relayscrape.StreamRates reads.
func (b *relayBroadcast) ingress() relayscrape.Broadcast {
	return relayscrape.Broadcast{IngressDatagramBytes: b.IngressDatagramBytes, KeyframeBytesIn: b.KeyframeBytesIn,
		FramesRelayed: b.FramesRelayed}
}

// relaySubscriber is the slice of a stored subscriberDetails entry the read
// path reads.
type relaySubscriber struct {
	SessionID string `json:"sessionId"`
	Dropped   uint64 `json:"dropped"`
	Internal  bool   `json:"internal"`
	StripeLeg bool   `json:"stripeLeg"`
	// The leg attribution's inputs (R36 TU5, broadcast.go's attachLegs):
	// the /statusz key that names one leg session across scrapes, its
	// (n, member) and the owner key it shares with its viewer's primary.
	Key          string `json:"key"`
	StripeN      int    `json:"stripeN"`
	StripeMember int    `json:"stripeMember"`
	StripeOwner  string `json:"stripeOwner"`
	// What the relay did for this subscriber, cumulative per relay session:
	// the broadcast timeline's per-viewer relay sub-lane and the stored
	// reconnect-loop finding read them.
	QueueDepth            int    `json:"queueDepth"`
	KeyframesDropped      uint64 `json:"keyframesDropped"`
	CarrierQueueOverflow  uint64 `json:"carrierQueueOverflow"`
	CarrierRecordsDropped uint64 `json:"carrierRecordsDropped"`
	Reliable              bool   `json:"reliable"`
}

// setAudienceFacts publishes the subscriber counts of one stored broadcast
// observation, for the session and the broadcast diagnose alike: the live
// path's names, judged by the live path's relayscrape.IsAudience.
func setAudienceFacts(f *rules.Facts, bc *relayBroadcast) {
	var drops []float64
	dropping := 0
	for _, sub := range bc.SubscriberDetails {
		if !relayscrape.IsAudience(sub.Internal, sub.StripeLeg) {
			continue
		}
		drops = append(drops, float64(sub.Dropped))
		if sub.Dropped > 0 {
			dropping++
		}
	}
	f.SetRelay("subscribers", float64(len(drops)))
	f.SetRelay("subscribersFleetTotal", float64(len(drops)))
	f.SetRelay("subscribersDropping", float64(dropping))
	if len(drops) > 0 {
		sort.Float64s(drops)
		f.SetRelay("peerMedianDropped", drops[len(drops)/2])
	}
}

func (b *relayBroadcast) ingressLoss() relayscrape.IngressLoss {
	return relayscrape.IngressLoss{
		FramesLost: b.IngressFramesLost, FramesDamaged: b.IngressFramesDamaged,
		FramesExpected: b.IngressFramesExpected,
		ChunksLost:     b.IngressChunksLost, ChunksExpected: b.IngressChunksExpected,
	}
}

// setMemory publishes the native broadcaster's memory over the session
// (docs/77 D11): the footprint's median and peak and its growth from the
// whole-session summary (the minute events outlive the samples' byte
// budget), and the heap and video memory as the samples' medians. Absent
// whenever the session reported none — a browser broadcaster never does.
func setMemory(f *rules.Facts, row rollup.Row) {
	if m := row.Memory; m != nil {
		f.SetClient("memFootprintBytes", m.MedianBytes)
		f.SetClient("memFootprintPeakBytes", m.PeakBytes)
		if m.GrowthBytes != nil {
			f.SetClient("memFootprintGrowthBytes", *m.GrowthBytes)
		}
	}
	for _, name := range []string{"memHeapBytes", "memGpuBytes"} {
		if st := row.Series[name]; st != nil {
			f.SetClient(name, st.Median)
		}
	}
}

// setUplinkLoss publishes the native broadcaster's QUIC packet loss over its
// session (docs/75 D8): the rollup keeps the cumulative counters' final
// values, so this is the session's ratio. relay-intake-drops reads it against
// the relay's ingress loss.
func setUplinkLoss(f *rules.Facts, counters map[string]float64) {
	if sent := counters["uplinkPacketsSent"]; sent > 0 {
		f.SetClient("uplinkPacketLossRatio", counters["uplinkPacketsLost"]/sent)
	}
}

// setIngressRatios publishes the leg-A ratios over the window base → last:
// the whole-frame ingressLossRatio and docs/75 RU0's frame and chunk units.
// A lifetime ratio hides an episode that starts late in a long broadcast
// (BUGS.md 2026-09-27), so a base on the same pod is used whenever there is
// one; with none, the last observation's lifetime is the only testimony.
func setIngressRatios(f *rules.Facts, base, last *relayObservation) {
	if last == nil || last.Broadcast == nil {
		return
	}
	cur := last.Broadcast
	var prev relayBroadcast
	windowed := base != nil && base != last && base.Broadcast != nil && base.Pod == last.Pod &&
		base.AtMs < last.AtMs && cur.FramesRelayed >= base.Broadcast.FramesRelayed &&
		cur.IngressFramesLost >= base.Broadcast.IngressFramesLost
	if windowed {
		prev = *base.Broadcast
	}
	lost := float64(cur.IngressFramesLost - prev.IngressFramesLost)
	if total := lost + float64(cur.FramesRelayed-prev.FramesRelayed); total > 0 {
		f.SetRelay("ingressLossRatio", lost/total)
	} else if windowed {
		f.SetRelay("ingressLossRatio", 0)
	}
	frame, frameOK, chunk, chunkOK := cur.ingressLoss().RatiosSince(prev.ingressLoss())
	if frameOK {
		f.SetRelay("ingressFrameLossRatio", frame)
	}
	if chunkOK {
		f.SetRelay("ingressChunkLossRatio", chunk)
	}
}

type relayObservation struct {
	Kind         string          `json:"kind"`
	AtMs         int64           `json:"atMs"`
	Pod          string          `json:"pod"`
	Role         string          `json:"role"`
	BroadcastKey string          `json:"broadcastKey"`
	SessionID    string          `json:"sessionId"`
	PopName      string          `json:"popName"`
	Broadcast    *relayBroadcast `json:"broadcast"`
	Subscriber   *struct {
		Dropped               uint64 `json:"dropped"`
		QueueDepth            int    `json:"queueDepth"`
		KeyframesDropped      uint64 `json:"keyframesDropped"`
		CarrierQueueOverflow  uint64 `json:"carrierQueueOverflow"`
		CarrierRecordsDropped uint64 `json:"carrierRecordsDropped"`
		DVRResyncs            uint64 `json:"dvrResyncs"`
		DVRLagMs              int64  `json:"dvrLagMs"`
		DVR                   bool   `json:"dvr"`
		DVRBufferMs           int    `json:"dvrBufferMs"`
		// The connection's QUIC counters (R87 SG0, docs/91 §4).
		PathSRTTMs      float64 `json:"pathSrttMs"`
		PathMinRTTMs    float64 `json:"pathMinRttMs"`
		PathBytesSent   uint64  `json:"pathBytesSent"`
		PathPacketsSent uint64  `json:"pathPacketsSent"`
		PathPacketsLost uint64  `json:"pathPacketsLost"`
		// Judged by relayscrape.IsAudience: an edge session or a stripe leg
		// is plumbing, never the viewer the row describes.
		Internal  bool `json:"internal"`
		StripeLeg bool `json:"stripeLeg"`
	} `json:"subscriber"`
}

// pathFacts folds one session's path observations into its facts (docs/91
// §9.3): the smoothed RTT as the MEDIAN of the session's scrapes, since a
// single scrape catches one moment of a queue that comes and goes; the
// minimum RTT and the loss ratio from the latest, both cumulative per
// connection (a session is one connection: a reconnect is a new session).
type pathFacts struct {
	srtt []float64
	last relayscrape.Subscriber
	have bool
}

func (p *pathFacts) observe(s relayscrape.Subscriber) {
	if s.PathSRTTMs <= 0 && s.PathPacketsSent == 0 {
		return
	}
	if s.PathSRTTMs > 0 {
		p.srtt = append(p.srtt, s.PathSRTTMs)
	}
	p.last, p.have = s, true
}

func (p *pathFacts) set(f *rules.Facts) {
	if !p.have {
		return
	}
	if len(p.srtt) > 0 {
		f.SetRelay("pathSrttMs", median(p.srtt))
	}
	if p.last.PathMinRTTMs > 0 {
		f.SetRelay("pathMinRttMs", p.last.PathMinRTTMs)
	}
	if loss, ok := p.last.PathLossRatio(relayscrape.Subscriber{}); ok {
		f.SetRelay("pathLossRatio", loss)
	}
}

// subscriberPath is the subscriber record's path counters in the scraper's
// type, whose PathLossRatio is the one definition of the ratio.
func (o *relayObservation) subscriberPath() relayscrape.Subscriber {
	s := o.Subscriber
	return relayscrape.Subscriber{
		PathSRTTMs: s.PathSRTTMs, PathMinRTTMs: s.PathMinRTTMs, PathBytesSent: s.PathBytesSent,
		PathPacketsSent: s.PathPacketsSent, PathPacketsLost: s.PathPacketsLost,
	}
}

// viewerOf reports whether o is the relay's view of the viewer session
// sessionID itself, and never an edge session's or a stripe leg's. A leg
// carries no sessionId of its own (it is never sent the telemetry hello), and
// the scraper writes no subscriber record for one since #657; the predicate
// still judges every record by relayscrape.IsAudience, so a line stored before
// #657, or one the 2026-11 history repair marked as a leg, can never
// put a leg's drops, pod and role on the permanent row or in a verdict.
func (o *relayObservation) viewerOf(sessionID string) bool {
	return o.SessionID == sessionID && o.Subscriber != nil &&
		relayscrape.IsAudience(o.Subscriber.Internal, o.Subscriber.StripeLeg)
}

// --- fleet_summary --------------------------------------------------------

// FleetSummary is the "overall average" a session is compared against.
type FleetSummary struct {
	Since   string                 `json:"since"`
	Groups  map[string]*FleetGroup `json:"groups"`
	Overall *FleetGroup            `json:"overall"`
}

// FleetGroup is one class's percentiles.
type FleetGroup struct {
	Sessions  int     `json:"sessions"`
	MedianFps float64 `json:"medianReceivedFps,omitempty"`
	MedianLat float64 `json:"medianCapToRenderMs,omitempty"`
	StallRate float64 `json:"stallsPerSession"`
	BadShare  float64 `json:"badShare"`
}

// FleetSummary groups rollups by delivery mode, browser class or rung.
func (a *API) FleetSummary(since time.Time, groupBy string) (*FleetSummary, error) {
	rows, err := a.rollups(since)
	if err != nil {
		return nil, err
	}
	out := &FleetSummary{Since: since.UTC().Format(time.RFC3339), Groups: map[string]*FleetGroup{}}
	overall := &FleetGroup{}
	var allFps, allLat []float64
	byGroup := map[string][]rollup.Row{}

	for _, r := range rows {
		// The stream fleet only: a face is a viewer of a call camera (R93),
		// a smaller stream with no playout controller, and folding it in
		// would move the average every stream viewer is judged against.
		if r.Role != "viewer" || r.Media != "" {
			continue
		}
		overall.Sessions++
		overall.StallRate += float64(r.Stalls)
		if severityOfRow(r) == rules.SeverityBad {
			overall.BadShare++
		}
		if st := r.Series["receivedFps"]; st != nil {
			allFps = append(allFps, st.Median)
		}
		if st := r.Series["capToRenderMs"]; st != nil {
			allLat = append(allLat, st.Median)
		}
		byGroup[groupKey(r, groupBy)] = append(byGroup[groupKey(r, groupBy)], r)
	}
	if overall.Sessions > 0 {
		overall.StallRate /= float64(overall.Sessions)
		overall.BadShare /= float64(overall.Sessions)
	}
	overall.MedianFps = median(allFps)
	overall.MedianLat = median(allLat)
	out.Overall = overall

	for key, group := range byGroup {
		g := &FleetGroup{Sessions: len(group)}
		var fps, lat []float64
		for _, r := range group {
			g.StallRate += float64(r.Stalls)
			if severityOfRow(r) == rules.SeverityBad {
				g.BadShare++
			}
			if st := r.Series["receivedFps"]; st != nil {
				fps = append(fps, st.Median)
			}
			if st := r.Series["capToRenderMs"]; st != nil {
				lat = append(lat, st.Median)
			}
		}
		g.StallRate /= float64(len(group))
		g.BadShare /= float64(len(group))
		g.MedianFps = median(fps)
		g.MedianLat = median(lat)
		out.Groups[key] = g
	}
	return out, nil
}

func groupKey(r rollup.Row, by string) string {
	switch by {
	case "browser":
		if r.Browser == "" {
			return "unknown"
		}
		return r.Browser
	case "os":
		if r.OS == "" {
			return "unknown"
		}
		return r.OS
	case "resolution":
		if v, ok := r.Config["resolution"]; ok {
			return v
		}
		return "unknown"
	default: // deliveryMode
		if v, ok := r.Config["deliveryMode"]; ok {
			return v
		}
		return "unknown"
	}
}

// --- compare --------------------------------------------------------------

// Comparison is one session against the fleet median for its own class.
type Comparison struct {
	SessionID string           `json:"sessionId"`
	Class     string           `json:"class"`
	Deltas    map[string]Delta `json:"deltas"`
	Note      string           `json:"note,omitempty"`
}

// Delta is one field's session-vs-fleet reading.
type Delta struct {
	Session float64 `json:"session"`
	Fleet   float64 `json:"fleet"`
	Ratio   float64 `json:"ratio,omitempty"`
}

// Compare places a session against the fleet median for the same class.
func (a *API) Compare(sessionID string, since time.Time) (*Comparison, error) {
	ref, err := a.store.FindSession(sessionID)
	if err != nil {
		return nil, err
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		return nil, err
	}
	row := rollup.Compute(sessions.ParseTimeline(sessions.Live{Ref: ref}, lines))
	class := groupKey(row, "deliveryMode")

	fleet, err := a.FleetSummary(since, "deliveryMode")
	if err != nil {
		return nil, err
	}
	g := fleet.Groups[class]
	if g == nil {
		g = fleet.Overall
	}
	c := &Comparison{SessionID: sessionID, Class: class, Deltas: map[string]Delta{}}
	if st := row.Series["receivedFps"]; st != nil && g.MedianFps > 0 {
		c.Deltas["receivedFps"] = Delta{Session: st.Median, Fleet: g.MedianFps, Ratio: st.Median / g.MedianFps}
	}
	if st := row.Series["capToRenderMs"]; st != nil && g.MedianLat > 0 {
		c.Deltas["capToRenderMs"] = Delta{Session: st.Median, Fleet: g.MedianLat, Ratio: st.Median / g.MedianLat}
	}
	c.Deltas["stalls"] = Delta{Session: float64(row.Stalls), Fleet: g.StallRate}
	if g.Sessions < 5 {
		c.Note = fmt.Sprintf("fleet baseline is only %d sessions; treat the comparison as weak", g.Sessions)
	}
	return c, nil
}

// JoinRelay fills a rollup row's relay-side fields from the scraped
// observations (docs/33 TM4). Without this the row's `relayCoverage` would
// stay at its "none" default forever — which is not merely a missing field but
// an active lie: every verdict would be caveated as client-only even when the
// relay watched the whole session.
//
// `interval` is the scrape interval, which is what decides whether the
// observations amount to full coverage or merely partial (D5): a session
// shorter than two intervals cannot have been sampled enough to claim full,
// even if one scrape happened to catch it.
func JoinRelay(row *rollup.Row, relayLines [][]byte, interval time.Duration) {
	// docs/78 D8: only the relay that served this session.
	relayLines = relayscrape.FilterIssuer(relayLines, row.Issuer)
	var seen bool
	var popName string
	relay := map[string]float64{}
	for _, ln := range relayLines {
		var o relayObservation
		if err := json.Unmarshal(ln, &o); err != nil {
			continue
		}
		if o.viewerOf(row.SessionID) {
			seen = true
			popName = cmp.Or(o.PopName, popName)
			if o.Pod != "" {
				row.RelayPod = o.Pod
			}
			if o.Role != "" {
				row.RelayRole = o.Role
			}
			// Cumulative counters: the LAST observation is the session total
			// the relay saw. Close-time folded totals are missed by
			// construction (D5) — the delta is bounded by the interval.
			relay["dropped"] = float64(o.Subscriber.Dropped)
			relay["keyframesDropped"] = float64(o.Subscriber.KeyframesDropped)
			relay["carrierQueueOverflow"] = float64(o.Subscriber.CarrierQueueOverflow)
			relay["carrierRecordsDropped"] = float64(o.Subscriber.CarrierRecordsDropped)
			relay["dvrResyncs"] = float64(o.Subscriber.DVRResyncs)
			// R87 (docs/91 §4): the connection's own QUIC counters, as they
			// stood at the last scrape — cumulative, like the rest.
			if p := o.subscriberPath(); p.PathPacketsSent > 0 {
				relay["pathBytesSent"] = float64(p.PathBytesSent)
				relay["pathPacketsSent"] = float64(p.PathPacketsSent)
				relay["pathPacketsLost"] = float64(p.PathPacketsLost)
				relay["pathSrttMs"] = p.PathSRTTMs
				relay["pathMinRttMs"] = p.PathMinRTTMs
			}
		}
		if o.BroadcastKey == row.BroadcastKey && o.Broadcast != nil {
			if row.Role == "broadcaster" && o.SessionID == row.SessionID {
				seen = true
				popName = cmp.Or(o.PopName, popName)
				if o.Pod != "" {
					row.RelayPod = o.Pod
				}
				if o.Role != "" {
					row.RelayRole = o.Role
				}
			}
			relay["ingressFramesLost"] = float64(o.Broadcast.IngressFramesLost)
			relay["framesRelayed"] = float64(o.Broadcast.FramesRelayed)
		}
	}
	if len(relay) > 0 {
		row.Relay = relay
	}
	if seen && popName != "" {
		// docs/78 D8: which PoP served it, by the name home's operator gave.
		if row.Config == nil {
			row.Config = map[string]string{}
		}
		row.Config["pop"] = popName
	}
	start := time.UnixMilli(row.StartedAt)
	end := time.UnixMilli(row.EndedAt)
	if row.EndedAt <= row.StartedAt {
		end = start
	}
	row.RelayCoverage = relayscrape.CoverageFor(seen, start, end, interval)
}

// LiveSnapshot is the TM8 projection, or an empty one where no projection is
// wired. Shared by the dashboard's /live endpoint and the MCP `live` tool, so
// the two can never show different fleets.
func (a *API) LiveSnapshot() live.Snapshot {
	if a.live == nil {
		return live.Snapshot{AtMs: a.now().UnixMilli()}
	}
	return a.live.Snapshot()
}

// LiveSparks is one live broadcast's two-minute fps tails (R36 TU7), from
// the projection's per-session rings — no file is read. A key the projection
// does not hold (ended, or never live) is ErrNotFound, and so is every key
// where no projection is wired.
func (a *API) LiveSparks(broadcastKey string) (*live.Sparks, error) {
	if err := (store.SessionRef{Date: "2000-01-01", BroadcastKey: broadcastKey, SessionID: "000000000000000000000000"}).Validate(); err != nil {
		return nil, err
	}
	if a.live == nil {
		return nil, store.ErrNotFound
	}
	s, ok := a.live.Sparks(broadcastKey)
	if !ok {
		return nil, store.ErrNotFound
	}
	return &s, nil
}

// --- shared helpers -------------------------------------------------------

func (a *API) rollups(since time.Time) ([]rollup.Row, error) {
	lines, err := a.store.ReadRollups(since)
	if err != nil {
		return nil, err
	}
	out := make([]rollup.Row, 0, len(lines))
	// Dedup by sessionId, keeping the LAST row written for it (review finding
	// 8). The store is append-only and one session can legitimately produce two
	// rows — a client that resumes after an outage longer than the finalize
	// tombstone, or a crash-recovery sweep rolling up a session a previous
	// process had already finalized. Duplicate rows double every count derived
	// from them, which the writer's own comment calls corrupting the permanent
	// artifact; the last row wins because a later write saw more of the
	// session.
	at := make(map[string]int, len(lines))
	for _, ln := range lines {
		var r rollup.Row
		// An older row simply lacks newer fields — that is the additive-forever
		// rule working, not an error (D4).
		if err := json.Unmarshal(ln, &r); err != nil {
			continue
		}
		if i, seen := at[r.SessionID]; seen && r.SessionID != "" {
			out[i] = r
			continue
		}
		at[r.SessionID] = len(out)
		out = append(out, r)
	}
	return out, nil
}

// severityOfRow reads a row's STORED verdict rather than recomputing it: the
// stored one was computed with the raw window in hand, which by now may be
// gone.
func severityOfRow(r rollup.Row) rules.Severity {
	if len(r.Verdict) > 0 {
		var rep rules.Report
		if err := json.Unmarshal(r.Verdict, &rep); err == nil {
			return rep.Severity()
		}
	}
	// No stored verdict: fall back to the row's own hard facts rather than
	// claiming health, which would paint an absence of analysis as green.
	if r.Stalls > 0 || r.Reconnects > 2 {
		return rules.SeverityWarn
	}
	if r.Samples == 0 {
		return rules.SeverityUnknown
	}
	return rules.SeverityOK
}

// distrustReason states, in one sentence, why a row's own verdict should be
// taken with a pinch of salt (D15's schemaAnomalies made actionable).
func distrustReason(r rollup.Row) string {
	switch {
	case r.Truncated:
		return "session hit its byte budget and reported events only after that point"
	case r.SeqGaps > 0:
		return fmt.Sprintf("%d batch(es) never arrived — the timeline has holes", r.SeqGaps)
	case r.Samples > 0 && r.SchemaAnomalies.Dropped > r.Samples:
		return fmt.Sprintf("%d stats fields were dropped as unusable across %d samples — a client bug is likely",
			r.SchemaAnomalies.Dropped, r.Samples)
	}
	return ""
}

func clamp[T any](rows []T, limit, def int) []T {
	if limit <= 0 {
		limit = def
	}
	if len(rows) > limit {
		return rows[:limit]
	}
	return rows
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	return s[len(s)/2]
}

func maxSeverity(a, b rules.Severity) rules.Severity {
	if a.Rank() >= b.Rank() {
		return a
	}
	return b
}

func boolF(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

var factClientFields = []string{
	"receivedFps", "decoderFps", "renderedFps", "decoderQueueDepth",
	"timeSinceLastFrameMs", "timeSinceLastInboundMs",
	"reorderGapResyncs", "keyframeStreamsReceived", "playoutOffsetMs",
	"captureFps", "encoderFps", "sentFps", "encoderQueueDepth",
	"audioPacketsReceived",
	// R29 (docs/34 §7.3): so a stored session's verdict can say whether
	// parity was helping, not merely that loss happened.
	"parityChunksReceived", "framesRecoveredByParity", "framesDroppedIncomplete",
	// R29 finding 3: frames lost holding parity too small for their erasures —
	// the number that separates "the code worked" from "the code was never
	// even attempted", which parityRecoveryFailures could not.
	"parityInsufficient",
	// R30 (docs/35 §7): the burst-threshold-loss rule's inputs, from the
	// stored session.
	"stripeLargeLossPct", "stripeSmallLossPct", "stripeLargeChunks",
	"stripeActive", "stripeNeeded",
	// D17: what the broadcast was asked to be, so a shortfall is computable.
	"targetFps", "targetBitrateBps",
	// R21: the deep buffer the relay granted, as the client heard it — the
	// deep profile's playout floor (docs/91 §2) — and the stripe width that
	// reads beside it (R87).
	"dvrBufferMs", "dvrStripeWidth",
	// Tab visibility: renderedFps beside it means nothing without it, because
	// a hidden tab stops firing rAF while decode carries on.
	"documentHiddenMs",
}

// --- HTTP -----------------------------------------------------------------

// Handler mounts the read API. Never routed publicly (D14).
func (a *API) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/broadcasts", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.ListBroadcasts(sinceOf(r, a.now()), intOf(r, "limit"))
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/sessions", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.ListSessions(ListSessionsQuery{
			BroadcastKey: r.URL.Query().Get("broadcast"),
			Role:         r.URL.Query().Get("role"),
			Verdict:      r.URL.Query().Get("verdict"),
			Since:        sinceOf(r, a.now()),
			Limit:        intOf(r, "limit"),
		})
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		var fields []string
		if f := r.URL.Query().Get("fields"); f != "" {
			fields = SplitCSV(f)
		}
		out, err := a.GetSessionDetail(r.PathValue("id"), SessionQuery{
			Fields: fields, Points: intOf(r, "points"),
			FromMs: int64Of(r, "from"), ToMs: int64Of(r, "to"),
			Full: boolOf(r, "full"), Detail: boolOf(r, "detail"),
		})
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/sessions/{id}/diagnose", func(w http.ResponseWriter, r *http.Request) {
		// `trace=1` is opt-in for the same reason every other R31 addition is:
		// without it the response is byte-identical to what MCP has always
		// received (UD1).
		if boolOf(r, "trace") {
			out, err := a.DiagnoseTrace(r.PathValue("id"))
			writeJSON(w, out, err)
			return
		}
		out, err := a.Diagnose(r.PathValue("id"))
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/sessions/{id}/compare", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.Compare(r.PathValue("id"), sinceOf(r, a.now()))
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/fleet", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.FleetSummary(sinceOf(r, a.now()), r.URL.Query().Get("groupBy"))
		writeJSON(w, out, err)
	})
	// POST, and only POST: the code is a join credential and must not travel in
	// a query string. An accidental GET therefore 405s rather than resolving.
	mux.HandleFunc("POST /v1/resolve", a.handleResolve)
	mux.HandleFunc("GET /live", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, a.LiveSnapshot(), nil)
	})
	a.mountR31(mux)
	return mux
}

// mountR31 adds the UI-shaped surface (docs/36 §5).
//
// Kept in its own function, and on its own paths, so the boundary UD1 draws is
// visible in the code rather than only in a comment: everything above is the
// machine surface whose defaults are asserted against a 32 KB ceiling;
// everything here declares its own bounds for a browser.
func (a *API) mountR31(mux *http.ServeMux) {
	// TH5 — the field catalogue. Server-owned so the UI never forks the list.
	mux.HandleFunc("GET /v1/fields", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, schema.Catalogue(), nil)
	})
	// TH6 — the rule catalogue. Read-only by decision (UD20): a stored verdict
	// ran under the thresholds of its day, so an editable threshold would make
	// history and live disagree.
	mux.HandleFunc("GET /v1/rules", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, rules.Catalogue(a.rs), nil)
	})
	// TH9 — the dip explainer.
	mux.HandleFunc("GET /v1/sessions/{id}/dips", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.ExplainDips(r.PathValue("id"), sinceOf(r, a.now()))
		writeJSON(w, out, err)
	})
	// TH3 — the history browser.
	mux.HandleFunc("GET /v1/history/sessions", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.SearchSessions(historyQueryOf(r, a.now()))
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/history/broadcasts", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.SearchBroadcasts(historyQueryOf(r, a.now()))
		writeJSON(w, out, err)
	})
	// R93 (docs/97 D12, §5.5) — the calls: one row per room key with any
	// call or camera session. Same range, limit and cursor as the other
	// history lists, over the same rollup scan.
	mux.HandleFunc("GET /v1/history/calls", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.SearchCalls(historyQueryOf(r, a.now()))
		writeJSON(w, out, err)
	})
	// R42 (RM8) — one room's sessions. This is `/v1/history/sessions?room=`
	// with the key in the path: the same page, filter, sort and coverage
	// note, so a room is addressable by URL (curl, MCP prompts, the chip in
	// the session view) without a second projection to keep in step. The
	// grouping by broadcast is the client's; a key that matches nothing is an
	// empty page, not a 404, exactly like an unknown `broadcast=` filter.
	mux.HandleFunc("GET /v1/history/rooms/{key}", func(w http.ResponseWriter, r *http.Request) {
		q := historyQueryOf(r, a.now())
		q.RoomKey = r.PathValue("key")
		out, err := a.SearchSessions(q)
		writeJSON(w, out, err)
	})
	// TH4 — the broadcast timeline and its broadcast-scope verdict.
	mux.HandleFunc("GET /v1/broadcasts/{key}", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.GetBroadcast(r.PathValue("key"), BroadcastQuery{
			FromMs: int64Of(r, "from"), ToMs: int64Of(r, "to"), Since: sinceOf(r, a.now()),
		})
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/broadcasts/{key}/diagnose", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.DiagnoseBroadcast(r.PathValue("key"), sinceOf(r, a.now()))
		writeJSON(w, out, err)
	})
	// TH7 — the fleet timeline, trends and cohorts.
	mux.HandleFunc("GET /v1/fleet/timeline", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.FleetTimelineOf(historyQueryOf(r, a.now()))
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/trends", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.Trends(TrendQuery{
			From: sinceOf(r, a.now()), To: untilOf(r),
			Metric: r.URL.Query().Get("metric"), Stat: r.URL.Query().Get("stat"),
			GroupBy: r.URL.Query().Get("groupBy"), Role: r.URL.Query().Get("role"),
			BucketMs: int64Of(r, "bucket"),
		})
		writeJSON(w, out, err)
	})
	mux.HandleFunc("GET /v1/cohorts", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		out, err := a.Cohorts(CohortQuery{
			Metric: q.Get("metric"), Stat: q.Get("stat"), Role: q.Get("role"),
			GroupBy: q.Get("groupBy"), AValue: q.Get("a"), BValue: q.Get("b"),
			AFrom: msTime(int64Of(r, "aFrom")), ATo: msTime(int64Of(r, "aTo")),
			BFrom: msTime(int64Of(r, "bFrom")), BTo: msTime(int64Of(r, "bTo")),
		})
		writeJSON(w, out, err)
	})
	// TH8 — annotations, the one write path.
	mux.HandleFunc("GET /v1/annotations", a.handleAnnotationList)
	mux.HandleFunc("POST /v1/annotations", a.handleAnnotationCreate)
	mux.HandleFunc("DELETE /v1/annotations/{id}", a.handleAnnotationDelete)
	// TH10 — the SQL console.
	mux.HandleFunc("GET /v1/query", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, a.QueryStatus(), nil)
	})
	mux.HandleFunc("POST /v1/query", a.handleQuery)
	// R82: a draft from a question, never a result (docs/84 D3).
	mux.HandleFunc("POST /v1/query/ask", a.handleAsk)
	// What this deployment can do, so the UI stops guessing.
	mux.HandleFunc("GET /v1/meta", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, a.Meta(), nil)
	})
	// UD22 — SSE, with the poll as fallback.
	mux.HandleFunc("GET /live/stream", a.handleLiveStream)
	// R36 TU7 — one live broadcast's fps tails, polled only while its card
	// is open. A read of its own rather than a field of /live, so neither the
	// snapshot nor its stream grows by a tail per session per tick (UD1,
	// UD22). Under /live/ like the stream, so the read listener gates it the
	// same way.
	mux.HandleFunc("GET /live/sparks", func(w http.ResponseWriter, r *http.Request) {
		out, err := a.LiveSparks(r.URL.Query().Get("broadcast"))
		writeJSON(w, out, err)
	})
}

// Meta describes this deployment's capabilities and boundaries.
//
// The UI asks once, at boot. Without it every optional surface would have to be
// discovered by requesting it and reading the failure, which is how an ops page
// ends up showing a broken affordance for a feature nobody enabled.
type Meta struct {
	RetentionDays int `json:"retentionDays"`
	// RawFromMs is the raw-retention boundary as an instant, so the UI does not
	// have to redo the midnight arithmetic and get it subtly different.
	RawFromMs     int64  `json:"rawFromMs"`
	RollupsFromMs int64  `json:"rollupsFromMs,omitempty"`
	ScrapeMs      int64  `json:"scrapeIntervalMs"`
	Annotations   bool   `json:"annotations"`
	SQL           bool   `json:"sql"`
	SQLReason     string `json:"sqlReason,omitempty"`
	// SQLFailed is an engine that was configured and failed to open: the
	// console is shown, saying so, rather than hidden like one nobody enabled.
	SQLFailed      bool  `json:"sqlFailed,omitempty"`
	Resolve        bool  `json:"resolve"`
	StreamInterval int64 `json:"streamIntervalMs"`
	// ServerNowMs lets the page state the timezone AND detect a browser clock
	// that disagrees with the service's — which would otherwise silently shift
	// every absolute timestamp on screen (UD5).
	ServerNowMs int64 `json:"serverNowMs"`
}

// Meta reports what this deployment offers.
func (a *API) Meta() Meta {
	cov, _ := a.coverage(HistoryQuery{})
	m := Meta{
		RetentionDays:  a.retentionDays,
		RawFromMs:      cov.RawFromMs,
		RollupsFromMs:  cov.RollupsFromMs,
		ScrapeMs:       a.scrapeInterval.Milliseconds(),
		Annotations:    a.annotations != nil,
		SQL:            a.sql != nil,
		Resolve:        len(a.statsKey) > 0,
		StreamInterval: StreamInterval.Milliseconds(),
		ServerNowMs:    a.now().UnixMilli(),
	}
	if a.sql == nil {
		m.SQLReason, m.SQLFailed = a.sqlUnavailable()
	}
	return m
}

// sqlUnavailable is why the console has no engine, and whether that is a
// failure rather than a build without one.
func (a *API) sqlUnavailable() (reason string, failed bool) {
	if a.sqlOpenErr != nil {
		return "the query engine failed to open: " + a.sqlOpenErr.Error(), true
	}
	return sqlengine.ErrNoEngine.Error(), false
}

// DiagnoseTrace is diagnose() plus UD20's per-rule account.
type DiagnoseTrace struct {
	Report rules.Report  `json:"report"`
	Trace  []rules.Trace `json:"trace"`
}

// DiagnoseTrace runs the playbook and reports what every rule read.
func (a *API) DiagnoseTrace(sessionID string) (*DiagnoseTrace, error) {
	ref, err := a.store.FindSession(sessionID)
	if err != nil {
		return nil, err
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		return nil, err
	}
	row, in, relayObs := a.joinedRow(ref, lines)

	f := a.factsFor(row, in, relayObs)
	rep, trace := rules.EvaluateTrace(f, a.rs)
	rep.Subject = sessionID
	if a.dashboard != "" {
		rep.DashboardURL = a.dashboard + "#/session/" + sessionID
	}
	return &DiagnoseTrace{Report: rep, Trace: trace}, nil
}

// historyQueryOf parses TH3's filter set off a query string.
func historyQueryOf(r *http.Request, now time.Time) HistoryQuery {
	q := r.URL.Query()
	return HistoryQuery{
		From: sinceOf(r, now), To: untilOf(r),
		BroadcastKey: q.Get("broadcast"), RoomKey: q.Get("room"),
		Role: q.Get("role"), Media: q.Get("media"), Verdict: q.Get("verdict"),
		Browser: q.Get("browser"), OS: q.Get("os"), AppVersion: q.Get("appVersion"),
		DeliveryMode: q.Get("deliveryMode"),
		HasFindings:  triBoolOf(r, "hasFindings"), Distrusted: triBoolOf(r, "distrusted"),
		Sort: q.Get("sort"), Asc: boolOf(r, "asc"),
		Cursor: q.Get("cursor"), Limit: intOf(r, "limit"),
	}
}

// untilOf is sinceOf's other end. Zero means "up to now", which every caller
// treats as unbounded rather than as an empty range.
func untilOf(r *http.Request) time.Time {
	if v := r.URL.Query().Get("until"); v != "" {
		if t, err := time.Parse(time.RFC3339, v); err == nil {
			return t
		}
	}
	return msTime(int64Of(r, "to"))
}

func msTime(ms int64) time.Time {
	if ms <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(ms)
}

func writeJSON(w http.ResponseWriter, v any, err error) {
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, store.ErrNotFound) {
			status = http.StatusNotFound
		} else if errors.Is(err, store.ErrBadIdentifier) {
			status = http.StatusBadRequest
		}
		http.Error(w, http.StatusText(status), status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func sinceOf(r *http.Request, now time.Time) time.Time {
	if v := r.URL.Query().Get("since"); v != "" {
		if t, err := time.Parse(time.RFC3339, v); err == nil {
			return t
		}
		if d, err := time.ParseDuration(v); err == nil {
			return now.Add(-d)
		}
	}
	return now.Add(-24 * time.Hour)
}

func intOf(r *http.Request, key string) int {
	n, _ := strconv.Atoi(r.URL.Query().Get(key))
	return n
}

// int64Of reads an absolute-millisecond query parameter. Zero means "not
// given", which every caller treats as unbounded on that side — the same
// distinction between absent and zero the whole surface rests on.
func int64Of(r *http.Request, key string) int64 {
	n, _ := strconv.ParseInt(r.URL.Query().Get(key), 10, 64)
	return n
}

func boolOf(r *http.Request, key string) bool {
	switch r.URL.Query().Get(key) {
	case "1", "true", "yes":
		return true
	}
	return false
}

// triBoolOf is a filter that can be absent. "Do not filter on findings" and
// "only rows WITHOUT findings" are different queries, and a plain bool cannot
// express the second (UD10's habit, applied to a query string).
func triBoolOf(r *http.Request, key string) *bool {
	v := r.URL.Query().Get(key)
	if v == "" {
		return nil
	}
	b := v == "1" || v == "true" || v == "yes"
	return &b
}

// SplitCSV splits a comma-separated `fields` argument, dropping empty parts.
// The HTTP API and the MCP tool share it, so both read a list the same way.
func SplitCSV(s string) []string {
	var out []string
	cur := ""
	for i := 0; i < len(s); i++ {
		if s[i] == ',' {
			if cur != "" {
				out = append(out, cur)
			}
			cur = ""
			continue
		}
		cur += string(s[i])
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}
