package readapi

// TH4's broadcast timeline (docs/36 §4 Wave 2) — the isolating surface.
//
// One broadcast, one absolute time axis, one lane per participant plus a relay
// lane. It is the only thing in the design that can answer Q4: *did they all
// dip at the same second, or just that one viewer?*
//
// # The honesty that makes a shared axis legitimate
//
// The sources have different clocks AND different cadences: a client batches
// every ~10 s and samples inside it every ~2 s, the relay is scraped every ~5 s,
// the live projection refreshes every 2 s. Drawing them at one resolution would
// imply a precision none of them has. So **each lane carries its own cadence**
// and the UI is required to state it.
//
// The clock problem is separate and is solved by measurement, not assumption.
// Every stored record carries both `tMs` (the client's own monotonic clock,
// relative to session start) and `receivedAtMs` (this service's wall clock).
// The median of their difference is the lane's offset, and it is published so
// the alignment is a stated correction rather than a hidden one.

import (
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/relayscrape"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sessions"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

// LanePoints bounds one lane's series. Five lanes at this size is TH11's
// stated budget (5 × 2 000 points), and the bound is per lane so a broadcast
// with twenty viewers costs twenty bounded lanes rather than one unbounded one.
const LanePoints = 2000

// MaxLanes bounds how many participants one response describes. Above UD12's
// scale target the answer is a list, not a timeline — twenty lanes on one axis
// is already unreadable, and pretending otherwise would produce a response
// nobody can use and a page nobody can render.
const MaxLanes = 24

// BroadcastDetail is one broadcast on one axis.
type BroadcastDetail struct {
	BroadcastKey string `json:"broadcastKey"`
	// FromMs/ToMs are the axis: the union of every lane's span.
	FromMs int64  `json:"fromMs"`
	ToMs   int64  `json:"toMs"`
	Live   bool   `json:"live"`
	Lanes  []Lane `json:"lanes"`
	// Rehomes are relay pod/role changes mid-broadcast. R17 makes them routine
	// and no view before this could show one.
	Rehomes []Rehome `json:"rehomes,omitempty"`
	// LanesOmitted is how many participants did not fit under MaxLanes. Stated,
	// never silent: a timeline that quietly drops the viewer you were looking
	// for is worse than one that refuses.
	LanesOmitted int `json:"lanesOmitted,omitempty"`
	Coverage     `json:"coverage"`
}

// Lane is one participant's row on the shared axis.
type Lane struct {
	// Kind is broadcaster | viewer | relay. The relay lane has no session.
	Kind         string `json:"kind"`
	SessionID    string `json:"sessionId,omitempty"`
	Browser      string `json:"browser,omitempty"`
	OS           string `json:"os,omitempty"`
	AppVersion   string `json:"appVersion,omitempty"`
	DeliveryMode string `json:"deliveryMode,omitempty"`
	// PlaybackPreset is the preset the viewer chose (lowest | balanced |
	// smoother | stable | custom); absent for older clients and non-viewers.
	PlaybackPreset string `json:"playbackPreset,omitempty"`
	// Issuer and Pop say a PoP served this session (R36 TU6): the PoP's
	// issuer key and the display name home's operator gave it (docs/78). The
	// timeline reads the home fleet's relay records only (D8), so such a
	// session has no relay-side figures here — these say why.
	Issuer   string         `json:"issuer,omitempty"`
	Pop      string         `json:"pop,omitempty"`
	Severity rules.Severity `json:"severity"`
	Verdict  string         `json:"verdict,omitempty"`
	// StartedAtMs/EndedAtMs are the SPAN — join to leave. A lane draws its span
	// as a bounded band, so a viewer who joined late reads as "was not here",
	// never as a gap in a line (TH4's criterion).
	StartedAtMs int64 `json:"startedAtMs"`
	EndedAtMs   int64 `json:"endedAtMs,omitempty"`
	// CadenceMs is this source's own reporting interval. UD9's rule as a wire
	// field: no lane may be drawn at a resolution its source cannot support.
	CadenceMs int64 `json:"cadenceMs"`
	// ClockOffsetMs is the measured correction between the service's clock and
	// this client's, already APPLIED to the points below. Published so the
	// alignment can be checked rather than believed.
	ClockOffsetMs float64 `json:"clockOffsetMs,omitempty"`
	// Primary names the field the lane's line is; Unit labels its axis.
	Primary string `json:"primary,omitempty"`
	Unit    string `json:"unit,omitempty"`
	// Points carry ABSOLUTE time (UD5) — atMs, not tMs. The relative form is a
	// session-local convenience and has no meaning on a shared axis.
	Points []LanePoint `json:"points,omitempty"`
	// Dips are this lane's episodes as absolute spans, which is what makes
	// "did they all dip together?" a visual answer rather than an arithmetic one.
	Dips   []DipSpan   `json:"dips,omitempty"`
	Events []LaneEvent `json:"events,omitempty"`
	// Hidden are the spans where the tab was in the background. Shaded, so a
	// collapsed rendered rate is explained rather than left as a cliff.
	Hidden []Interval `json:"hidden,omitempty"`
	// RollupOnly marks a lane whose raw window is gone: it has a span, a
	// severity and a verdict, and no line (UD10 — never an empty chart).
	RollupOnly  bool   `json:"rollupOnly,omitempty"`
	Note        string `json:"note,omitempty"`
	Downsampled bool   `json:"downsampled,omitempty"`
	// Legs are a viewer's R30 stripe leg sessions (R36 TU5), joined to it by
	// the relay's stripeOwner key, each with the pod it landed on. They
	// belong to this lane and never take one of their own, so a striped
	// viewer costs one lane against MaxLanes, not 1 + N.
	Legs []LegLane `json:"legs,omitempty"`
	// LegsOmitted is how many leg sessions did not fit under MaxLegsPerLane
	// (the oldest go first). Stated, never silent, like LanesOmitted.
	LegsOmitted int `json:"legsOmitted,omitempty"`

	// --- a participant, not a session (chains.go) ---------------------------
	//
	// A lane is one PARTICIPANT: every session one client screen opened. A
	// single-session lane carries none of these and reads as before. When
	// there are several, SessionID and the identity fields are the latest
	// session's, the span and series run across all of them, and Segments
	// says which session drew which stretch.

	// Chain is "linked" when the client's chain ID joined the sessions and
	// "inferred" when an unambiguous end-to-start gap did.
	Chain    string        `json:"chain,omitempty"`
	Sessions int           `json:"sessions,omitempty"`
	Segments []LaneSegment `json:"segments,omitempty"`
	// Loop is the lane's longest reconnect loop, when it has one.
	Loop *LaneLoop `json:"loop,omitempty"`
	// Relay is what the relay dropped for this viewer, from its own
	// per-subscriber counters — the other half of a stall the client saw.
	Relay *SubscriberLane `json:"relay,omitempty"`
}

// MaxLegsPerLane bounds the leg sessions one viewer lane carries. A viewer
// holds at most four legs at once (wire.MaxStripeLegs), but every re-dial
// (a re-home, a stripe width change) is a new leg session, so a long session
// can accumulate many.
const MaxLegsPerLane = 16

// LegPoints bounds one leg's series. Legs ride under a lane, so their budget
// is a fraction of the lane's own: 300 points is 25 minutes at a 5 s scrape
// before the series is reduced, worst-of, like a lane's.
const LegPoints = 300

// LegUnit names a leg series' value: the datagrams the relay dropped for that
// leg per second over each scrape interval, from its cumulative per-
// subscriber `dropped` (queue overflows plus bandwidth-cap drops). The relay
// reports no per-subscriber sent counter, so a drop rate is the most a stored
// leg can honestly say about its delivery; a flat zero line is a leg that was
// observed delivering without loss.
const LegUnit = "dropped datagrams/s"

// LegLane is one stripe leg session placed under its viewer's lane.
type LegLane struct {
	Member int    `json:"member"`
	N      int    `json:"n"`
	Pod    string `json:"pod"`
	Role   string `json:"role,omitempty"`
	// Points are LegUnit at each scrape after the leg's first, at absolute
	// time. A counter that went backwards is a break, not negative traffic.
	Points []LanePoint `json:"points,omitempty"`
	Unit   string      `json:"unit,omitempty"`
	// DatagramsDropped is the leg's cumulative `dropped` at its last stored
	// observation: what the relay dropped for that leg session over its life
	// as last scraped (a close-time remainder is missed, as for every
	// relay-side total, docs/33 D5).
	DatagramsDropped float64 `json:"datagramsDropped"`
	// Downsampled marks a series reduced to LegPoints, keeping the worst
	// (highest) rate of each run of points so a burst cannot be reduced away.
	Downsampled bool `json:"downsampled,omitempty"`
}

// LanePoint is one sample on the shared axis.
type LanePoint struct {
	AtMs  int64   `json:"atMs"`
	Value float64 `json:"value"`
}

// DipSpan is one dip episode placed absolutely.
type DipSpan struct {
	FromMs     int64              `json:"fromMs"`
	ToMs       int64              `json:"toMs"`
	WorstValue float64            `json:"worstValue"`
	Baseline   float64            `json:"baseline"`
	Deltas     map[string]float64 `json:"deltas,omitempty"`
	Before     map[string]float64 `json:"before,omitempty"`
	After      map[string]float64 `json:"after,omitempty"`
}

// Interval is a plain absolute span, for shading.
type Interval struct {
	FromMs int64 `json:"fromMs"`
	ToMs   int64 `json:"toMs"`
}

// LaneEvent is one stored event placed absolutely.
type LaneEvent struct {
	AtMs   int64  `json:"atMs"`
	Kind   string `json:"kind"`
	Detail string `json:"detail,omitempty"`
}

// Rehome is a relay pod or role change during a broadcast.
type Rehome struct {
	AtMs     int64  `json:"atMs"`
	FromPod  string `json:"fromPod,omitempty"`
	ToPod    string `json:"toPod"`
	FromRole string `json:"fromRole,omitempty"`
	ToRole   string `json:"toRole,omitempty"`
}

// BroadcastQuery bounds a broadcast timeline request.
type BroadcastQuery struct {
	FromMs, ToMs int64
	// Since bounds the rollup scan. Defaults to 24 h back like every other list
	// endpoint, so an unqualified request does not walk the whole retention
	// window.
	Since time.Time
}

// GetBroadcast assembles TH4's multi-lane timeline.
func (a *API) GetBroadcast(key string, q BroadcastQuery) (*BroadcastDetail, error) {
	if err := (store.SessionRef{Date: "2000-01-01", BroadcastKey: key, SessionID: "000000000000000000000000"}).Validate(); err != nil {
		return nil, err
	}
	rows, err := a.rollups(q.Since)
	if err != nil {
		return nil, err
	}
	cov, err := a.coverage(HistoryQuery{From: q.Since})
	if err != nil {
		return nil, err
	}
	out := &BroadcastDetail{BroadcastKey: key, Coverage: cov}

	var mine []rollup.Row
	for _, r := range rows {
		if r.BroadcastKey == key {
			mine = append(mine, r)
		}
	}
	// Live sessions have no rollup row yet — they have not ended — and a
	// timeline that only showed finished participants would be blind during the
	// exact incident it exists for. The projection supplies their identity; the
	// SAMPLES still come from disk (§1.1), so a live lane is drawn at full
	// resolution like any other.
	liveRows := a.liveRowsFor(key)
	for _, lr := range liveRows {
		found := false
		for _, r := range mine {
			if r.SessionID == lr.SessionID {
				found = true
				break
			}
		}
		if !found {
			mine = append(mine, lr)
			out.Live = true
		}
	}

	// One lane per PARTICIPANT, not per session: a viewer's reconnects are
	// one lane (chains.go). Broadcaster first, then by join time: the top
	// lane is the one every other lane depends on, so it reads top-down as
	// causality.
	live := map[string]bool{}
	for _, lr := range liveRows {
		live[lr.SessionID] = true
	}
	chains, omitted := pickChains(buildChains(mine), live)
	out.LanesOmitted = omitted

	for _, c := range chains {
		segs := make([]Lane, len(c.rows))
		for i, r := range c.rows {
			segs[i] = a.sessionLane(r, q, cov.RawFromMs)
		}
		lane := chainLane(c, segs)
		out.Lanes = append(out.Lanes, lane)
		if lane.StartedAtMs > 0 && (out.FromMs == 0 || lane.StartedAtMs < out.FromMs) {
			out.FromMs = lane.StartedAtMs
		}
		if lane.EndedAtMs > out.ToMs {
			out.ToMs = lane.EndedAtMs
		}
	}

	obs, popNames := a.broadcastRelay(key, out.FromMs, out.ToMs)
	// A PoP session's row names its PoP when the PoP's records were joined to
	// it; one that never was still gets the name the same PoP's records carry.
	for i := range out.Lanes {
		if l := &out.Lanes[i]; l.Issuer != "" && l.Pop == "" {
			l.Pop = popNames[l.Issuer]
		}
	}
	attachLegs(out.Lanes, obs, q.FromMs, q.ToMs)
	attachSubscriberLanes(out.Lanes, obs, q.FromMs, q.ToMs)
	relay, rehomes := a.relayLane(obs, out.FromMs, out.ToMs)
	if relay != nil {
		out.Lanes = append(out.Lanes, *relay)
	}
	out.Rehomes = rehomes
	return out, nil
}

// broadcastRelay reads one broadcast's stored broadcast records across the
// span, oldest first: the home fleet's only (docs/78 D8), every pod and role.
// From a PoP's records it takes nothing but the PoP's display name, by issuer.
//
// `ReadRelay` is whole-date only, so a broadcast spanning midnight needs both
// partitions. Walking the dates the SPAN touches — rather than the whole
// retention window — is what keeps this a click-priced read. One pass feeds
// both the relay lane and the stripe legs.
func (a *API) broadcastRelay(key string, fromMs, toMs int64) ([]relayObservation, map[string]string) {
	popNames := map[string]string{}
	if fromMs == 0 && toMs == 0 {
		return nil, popNames
	}
	var obs []relayObservation
	for _, date := range datesBetween(fromMs, toMs) {
		lines, err := a.store.ReadRelay(date)
		if err != nil {
			continue
		}
		for _, ln := range lines {
			var head struct {
				Pod     string `json:"pod"`
				PopName string `json:"popName"`
			}
			if json.Unmarshal(ln, &head) != nil {
				continue
			}
			if issuer := (relayscrape.Observation{Pod: head.Pod}).Issuer(); issuer != "" {
				if head.PopName != "" {
					popNames[issuer] = head.PopName
				}
				continue
			}
			var o relayObservation
			if err := json.Unmarshal(ln, &o); err != nil || o.BroadcastKey != key || o.Broadcast == nil {
				continue
			}
			obs = append(obs, o)
		}
	}
	sort.SliceStable(obs, func(i, j int) bool { return obs[i].AtMs < obs[j].AtMs })
	return obs, popNames
}

// attachLegs puts each stored stripe leg under the viewer lane it belongs to
// (R36 TU5). The join is the relay's stripeOwner key, read from the same
// broadcast records: a primary's subscriberDetails entry carries its
// sessionId and owner, a leg's carries the owner alone. The owner token is
// minted per connection attempt, so a key names one primary for its whole
// life — a session that reconnected owns each attempt's key, and each
// attempt's legs attach to it — and a primary entry scraped before its
// telemetry hello landed (no sessionId yet) names nobody. A leg whose owner no
// primary carried — a relay predating the key or striping disabled, a PoP's
// (whose records carry no key), or a primary never scraped — is attached to
// nobody: an invented attribution would be worse than none. Lanes and the
// relay lane are untouched, and no count reads a leg.
func attachLegs(lanes []Lane, obs []relayObservation, fromMs, toMs int64) {
	type ownerSeen struct {
		sessionID string
		atMs      int64
	}
	type legPoint struct {
		atMs    int64
		dropped uint64
	}
	type legSeries struct {
		key, pod, role, owner string
		member, n             int
		pts                   []legPoint
	}
	owners := map[string]ownerSeen{}
	legs := map[string]*legSeries{}
	for _, o := range obs {
		inWindow := (fromMs <= 0 || o.AtMs >= fromMs) && (toMs <= 0 || o.AtMs <= toMs)
		for _, d := range o.Broadcast.SubscriberDetails {
			if d.StripeOwner == "" {
				continue
			}
			if d.StripeLeg {
				if !inWindow {
					continue
				}
				id := o.Pod + "\x00" + d.Key
				l, ok := legs[id]
				if !ok {
					l = &legSeries{key: d.Key, pod: o.Pod, owner: d.StripeOwner}
					legs[id] = l
				}
				l.role, l.member, l.n = o.Role, d.StripeMember, d.StripeN
				l.pts = append(l.pts, legPoint{atMs: o.AtMs, dropped: d.Dropped})
				continue
			}
			if relayscrape.IsAudience(d.Internal, d.StripeLeg) && d.SessionID != "" {
				// One primary per key; should two sessions ever carry one,
				// the later-observed takes its legs.
				if cur, ok := owners[d.StripeOwner]; !ok || o.AtMs >= cur.atMs {
					owners[d.StripeOwner] = ownerSeen{sessionID: d.SessionID, atMs: o.AtMs}
				}
			}
		}
	}
	if len(legs) == 0 {
		return
	}

	bySession := map[string][]*legSeries{}
	for _, l := range legs {
		if s, ok := owners[l.owner]; ok {
			bySession[s.sessionID] = append(bySession[s.sessionID], l)
		}
	}
	for i := range lanes {
		lane := &lanes[i]
		if lane.Kind != "viewer" || lane.SessionID == "" {
			continue
		}
		// Every session of the participant owns its legs.
		var mine []*legSeries
		for id := range laneSessionIDs(*lane) {
			mine = append(mine, bySession[id]...)
		}
		if len(mine) == 0 {
			continue
		}
		// The newest leg sessions are the ones worth keeping under the cap.
		sort.Slice(mine, func(i, j int) bool {
			a, b := mine[i].pts[len(mine[i].pts)-1].atMs, mine[j].pts[len(mine[j].pts)-1].atMs
			if a != b {
				return a > b
			}
			return mine[i].pod+mine[i].key < mine[j].pod+mine[j].key
		})
		if len(mine) > MaxLegsPerLane {
			lane.LegsOmitted = len(mine) - MaxLegsPerLane
			mine = mine[:MaxLegsPerLane]
		}
		// Shown in the order they were dialled, then by member.
		sort.Slice(mine, func(i, j int) bool {
			a, b := mine[i], mine[j]
			if a.pts[0].atMs != b.pts[0].atMs {
				return a.pts[0].atMs < b.pts[0].atMs
			}
			if a.member != b.member {
				return a.member < b.member
			}
			return a.pod+a.key < b.pod+b.key
		})
		for _, l := range mine {
			ll := LegLane{
				Member: l.member, N: l.n, Pod: l.pod, Role: l.role, Unit: LegUnit,
				DatagramsDropped: float64(l.pts[len(l.pts)-1].dropped),
			}
			for k := 1; k < len(l.pts); k++ {
				prev, cur := l.pts[k-1], l.pts[k]
				secs := float64(cur.atMs-prev.atMs) / 1000
				if secs <= 0 || cur.dropped < prev.dropped {
					continue
				}
				ll.Points = append(ll.Points, LanePoint{AtMs: cur.atMs, Value: float64(cur.dropped-prev.dropped) / secs})
			}
			ll.Points, ll.Downsampled = worstOfEach(ll.Points, LegPoints)
			lane.Legs = append(lane.Legs, ll)
		}
	}
}

// worstOfEach reduces a series to at most limit points, keeping the highest
// value of each run — for a drop rate, the worst moment of it.
func worstOfEach(pts []LanePoint, limit int) ([]LanePoint, bool) {
	return keepWorst(pts, limit, func(a, b float64) bool { return a > b })
}

// keepWorst reduces a series to at most limit points, keeping the first point
// of each run that no other is worse than.
func keepWorst(pts []LanePoint, limit int, worse func(a, b float64) bool) ([]LanePoint, bool) {
	if len(pts) <= limit {
		return pts, false
	}
	step := (len(pts) + limit - 1) / limit
	out := make([]LanePoint, 0, limit)
	for i := 0; i < len(pts); i += step {
		end := min(i+step, len(pts))
		worst := pts[i]
		for _, p := range pts[i+1 : end] {
			if worse(p.Value, worst.Value) {
				worst = p
			}
		}
		out = append(out, worst)
	}
	return out, true
}

// sessionLane projects one session onto the shared axis.
func (a *API) sessionLane(r rollup.Row, q BroadcastQuery, rawFromMs int64) Lane {
	primary, counters := rollup.PrimarySeries(r.Role)
	lane := Lane{
		Kind: r.Role, SessionID: r.SessionID,
		Browser: r.Browser, OS: r.OS, AppVersion: r.AppVersion,
		DeliveryMode:   r.Config["deliveryMode"],
		PlaybackPreset: r.Config["playbackPreset"],
		Issuer:         r.Issuer, Pop: r.Config["pop"],
		Severity:    severityOfRow(r),
		StartedAtMs: r.StartedAt, EndedAtMs: r.EndedAt,
		Primary: primary, Unit: "fps",
		// A client emits a sample every ~2 s and flushes a batch every ~10 s.
		// The SAMPLE cadence is what the line may be read at; the batch cadence
		// only decides how late it arrives.
		CadenceMs: 2000,
	}
	if rep := storedReport(r); len(rep.Findings) > 0 {
		lane.Verdict = rep.Findings[0].Verdict
	}

	ref, err := a.store.FindSession(r.SessionID)
	if err != nil {
		// No raw file: the session is either pruned or was never written. Both
		// give a lane with a span, a severity and a verdict and no line — which
		// is UD10's "absence is never blank" rather than an error.
		lane.RollupOnly = true
		lane.Note = "raw samples are no longer stored for this session — span and verdict only"
		if r.StartedAt > 0 && rawFromMs > 0 && r.StartedAt >= rawFromMs {
			lane.Note = "no stored samples for this session"
		}
		return lane
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		lane.RollupOnly = true
		lane.Note = "stored samples could not be read"
		return lane
	}
	in := sessions.ParseTimeline(sessions.Live{Ref: ref}, lines)
	if in.StartedAtMs > 0 {
		lane.StartedAtMs = in.StartedAtMs
	}
	if in.EndedAtMs > 0 && in.EndedAtMs > lane.EndedAtMs {
		lane.EndedAtMs = in.EndedAtMs
	}
	// The offset is MEASURED and then applied, so lanes from clients whose
	// clocks disagree still land on one axis.
	lane.ClockOffsetMs = clockOffset(lines, in.StartedAtMs)
	at := func(tMs float64) int64 {
		return in.StartedAtMs + int64(tMs) + int64(lane.ClockOffsetMs)
	}

	samples := in.Samples
	if q.FromMs > 0 || q.ToMs > 0 {
		samples = windowSamples(samples, in.StartedAtMs+int64(lane.ClockOffsetMs), q.FromMs, q.ToMs)
	}
	step := 1
	if len(samples) > LanePoints {
		step = (len(samples) + LanePoints - 1) / LanePoints
		lane.Downsampled = true
		lane.Note = "worst of every " + strconv.Itoa(step) + " samples, so a dip cannot be downsampled away"
	}
	for i := 0; i < len(samples); i += step {
		end := min(i+step, len(samples))
		s := samples[worstIn(samples[i:end], primary)+i]
		v, ok := schema.Number(s.Stats, primary)
		if !ok {
			// A sample that did not report the rate is a BREAK, not a zero
			// (UD9). Omitting the point is what draws it as one.
			continue
		}
		lane.Points = append(lane.Points, LanePoint{AtMs: at(s.TMs), Value: v})
	}

	// Dips from the SAME detector the verdict used, so a dip on screen and a dip
	// in a verdict can never be different dips.
	if _, spans := rollup.DetectEpisodeSpans(in.Samples, primary, counters); len(spans) > 0 {
		for _, sp := range spans {
			lane.Dips = append(lane.Dips, DipSpan{
				FromMs: at(sp.StartMs), ToMs: at(sp.EndMs),
				WorstValue: sp.WorstValue, Baseline: sp.Baseline,
				Deltas: sp.Deltas, Before: sp.Before, After: sp.After,
			})
		}
	}
	for _, e := range in.Events {
		lane.Events = append(lane.Events, LaneEvent{AtMs: at(e.TMs), Kind: e.Kind, Detail: e.Detail})
	}
	lane.Hidden = hiddenIntervals(in.Samples, at)
	return lane
}

// hiddenIntervals folds documentHidden into contiguous absolute spans.
func hiddenIntervals(samples []rollup.Sample, at func(float64) int64) []Interval {
	var out []Interval
	start := -1.0
	for _, s := range samples {
		on, ok := schema.Bool(s.Stats, "documentHidden")
		if ok && on && start < 0 {
			start = s.TMs
		}
		if (!ok || !on) && start >= 0 {
			out = append(out, Interval{FromMs: at(start), ToMs: at(s.TMs)})
			start = -1
		}
	}
	if start >= 0 && len(samples) > 0 {
		out = append(out, Interval{FromMs: at(start), ToMs: at(samples[len(samples)-1].TMs)})
	}
	return out
}

// relayLane builds the relay's own row plus every re-home inside the window,
// from the broadcast records broadcastRelay read.
func (a *API) relayLane(all []relayObservation, fromMs, toMs int64) (*Lane, []Rehome) {
	if fromMs == 0 && toMs == 0 {
		return nil, nil
	}
	lane := Lane{
		Kind: "relay", Primary: "framesRelayedPerSec", Unit: "fps",
		StartedAtMs: fromMs, EndedAtMs: toMs,
		CadenceMs: a.scrapeInterval.Milliseconds(),
		Severity:  rules.SeverityUnknown,
	}
	obs := make([]relayObservation, 0, len(all))
	for _, o := range all {
		// The ORIGIN only. An edge pod counts a different leg, and mixing
		// the two into one rate would compare unrelated counters — the same
		// trap factsFor already avoids for framesRelayedPerSec.
		if o.Role == "edge" {
			continue
		}
		obs = append(obs, o)
	}
	if len(obs) == 0 {
		lane.Note = "no relay observation of this broadcast — every verdict on the lanes above rests on client testimony alone (D5/D7)"
		return &lane, nil
	}
	sort.Slice(obs, func(i, j int) bool { return obs[i].AtMs < obs[j].AtMs })

	var rehomes []Rehome
	prev := obs[0]
	for i, o := range obs {
		if i > 0 && (o.Pod != prev.Pod || o.Role != prev.Role) {
			rehomes = append(rehomes, Rehome{
				AtMs: o.AtMs, FromPod: prev.Pod, ToPod: o.Pod,
				FromRole: prev.Role, ToRole: o.Role,
			})
		}
		if i > 0 {
			secs := float64(o.AtMs-prev.AtMs) / 1000
			// A counter that went backwards is a restart or a re-home, not
			// negative traffic. A rate computed across one would be a fiction,
			// so the interval is skipped and the line breaks there — which is
			// exactly what happened to the delivery it describes.
			if secs > 0 && o.Broadcast.FramesRelayed >= prev.Broadcast.FramesRelayed && o.Pod == prev.Pod {
				lane.Points = append(lane.Points, LanePoint{
					AtMs:  o.AtMs,
					Value: float64(o.Broadcast.FramesRelayed-prev.Broadcast.FramesRelayed) / secs,
				})
			}
		}
		prev = o
	}
	last := obs[len(obs)-1]
	lane.Severity = rules.SeverityOK
	if total := last.Broadcast.IngressFramesLost + last.Broadcast.FramesRelayed; total > 0 {
		if float64(last.Broadcast.IngressFramesLost)/float64(total) > 0.01 {
			lane.Severity = rules.SeverityWarn
			lane.Verdict = "the relay lost ingress frames on this broadcast"
		}
	}
	return &lane, rehomes
}

// liveRowsFor synthesizes rollup-shaped rows for the sessions the projection
// currently holds open. They have no permanent row yet — that is written when
// they end — and a timeline blind to them would be blind during the incident.
func (a *API) liveRowsFor(key string) []rollup.Row {
	if a.live == nil {
		return nil
	}
	var out []rollup.Row
	for _, b := range a.live.Snapshot().Live {
		if b.BroadcastKey != key {
			continue
		}
		for _, s := range b.Sessions {
			cfg := s.Config
			if s.Pop != "" {
				// The stored row's convention (JoinRelay), on a copy.
				cfg = make(map[string]string, len(s.Config)+1)
				for k, v := range s.Config {
					cfg[k] = v
				}
				cfg["pop"] = s.Pop
			}
			out = append(out, rollup.Row{
				SessionID: s.SessionID, BroadcastKey: key, Role: s.Role, ChainID: s.ChainID, RoomKey: s.RoomKey,
				Browser: s.Browser, OS: s.OS, AppVersion: s.AppVersion,
				StartedAt: s.StartedAtMs, Config: cfg, Issuer: s.Issuer,
			})
		}
	}
	return out
}

// datesBetween lists the UTC date partitions an absolute range touches.
func datesBetween(fromMs, toMs int64) []string {
	if fromMs <= 0 {
		fromMs = toMs
	}
	if toMs < fromMs {
		toMs = fromMs
	}
	start := time.UnixMilli(fromMs).UTC().Truncate(24 * time.Hour)
	end := time.UnixMilli(toMs).UTC()
	var out []string
	for d := start; !d.After(end); d = d.AddDate(0, 0, 1) {
		out = append(out, d.Format(store.DateLayout))
		if len(out) > 40 {
			// A span longer than this is not a broadcast; refusing to walk it is
			// cheaper than discovering why later.
			break
		}
	}
	return out
}

// DiagnoseBroadcast runs the playbook at BROADCAST scope over stored data.
//
// `Report.Scope` has documented "broadcast" since R28, but only the live path
// ever computed one — so the question "was this broadcast bad, or was that one
// viewer bad?" was answerable in real time and never afterwards. This closes
// that, using the same rule set, so a live broadcast verdict and a stored one
// come out of one engine (docs/33 §8's standing risk, and its mitigation).
func (a *API) DiagnoseBroadcast(key string, since time.Time) (*rules.Report, error) {
	f, err := a.broadcastFacts(key, since)
	if err != nil {
		return nil, err
	}
	rep := rules.Evaluate(f, a.rs)
	rep.Subject = key
	if a.dashboard != "" {
		rep.DashboardURL = a.dashboard + "#/broadcast/" + key
	}
	return &rep, nil
}

// broadcastFacts assembles DiagnoseBroadcast's facts: the broadcaster's
// session, the worst viewer, the relay's broadcast-level anchors and the
// longest reconnect loop among the viewers.
func (a *API) broadcastFacts(key string, since time.Time) (*rules.Facts, error) {
	rows, err := a.rollups(since)
	if err != nil {
		return nil, err
	}
	f := rules.NewFacts(key, "broadcast", "")
	var mine []rollup.Row
	var viewers, dropping int
	var worstFps float64 = -1
	var relayLines [][]byte
	seenDate := map[string]bool{}
	for _, r := range rows {
		if r.BroadcastKey != key {
			continue
		}
		mine = append(mine, r)
		if r.StartedAt > 0 {
			date := time.UnixMilli(r.StartedAt).UTC().Format(store.DateLayout)
			if !seenDate[date] {
				seenDate[date] = true
				if lines, err := a.store.ReadRelay(date); err == nil {
					// Broadcast scope is the home fleet's view (docs/78 D8).
					relayLines = append(relayLines, relayscrape.FilterIssuer(lines, "")...)
				}
			}
		}
		if r.Role == "viewer" {
			viewers++
			if st := r.Series["receivedFps"]; st != nil {
				if worstFps < 0 || st.Median < worstFps {
					worstFps = st.Median
				}
			}
			if severityOfRow(r).Rank() >= rules.SeverityWarn.Rank() {
				dropping++
			}
		}
		if r.Role == "broadcaster" {
			for _, name := range []string{"captureFps", "encoderFps", "sentFps", "encoderQueueDepth"} {
				if st := r.Series[name]; st != nil {
					f.SetClient(name, st.Median)
				}
			}
			for name, v := range r.Config {
				f.SetText(name, v)
			}
			setUplinkLoss(f, r.Counters)
		}
	}
	if viewers == 0 {
		return nil, store.ErrNotFound
	}
	f.SetClient("viewerCount", float64(viewers))
	if worstFps >= 0 {
		f.SetClient("receivedFps", worstFps)
	}
	setBroadcastRelayFacts(f, relayLines, key)
	a.setReconnectLoopFacts(f, mine, relayLines, key)
	if dropping > 0 && viewers > 1 {
		f.Caveats = append(f.Caveats,
			fmt.Sprintf("%d of %d viewer sessions on this broadcast were degraded or worse", dropping, viewers))
	}
	return f, nil
}

// setReconnectLoopFacts publishes the longest reconnect loop among the
// broadcast's viewers (rules.viewerReconnectLoop). The loop's two numbers are
// always set — zero when nobody looped — so "no loop" is a passed check, not
// an unavailable one. The reason and the relay's side are set when there is
// a loop to describe and something recorded them.
func (a *API) setReconnectLoopFacts(f *rules.Facts, rows []rollup.Row, relayLines [][]byte, key string) {
	var viewers []rollup.Row
	stored := map[string]bool{}
	for _, r := range rows {
		if r.Role == "viewer" {
			viewers = append(viewers, r)
			stored[r.SessionID] = true
		}
	}
	// The live sessions too: a loop's landing session is usually still
	// playing, and without it the stored chain ends on its last looping
	// session — two looping sessions and a live landing would read "passed"
	// while the timeline, which has the live rows, draws the loop.
	for _, r := range a.liveRowsFor(key) {
		if r.Role == "viewer" && !stored[r.SessionID] {
			viewers = append(viewers, r)
		}
	}
	var best []rollup.Row
	var bestLoop loop
	looping := 0
	for _, c := range buildChains(viewers) {
		l, ok := longestLoop(c.rows)
		if !ok {
			continue
		}
		looping++
		run := c.rows[l.from : l.to+1]
		// The longest loop is cited; among equals the latest, nearest now.
		if len(run) > len(best) || (len(run) == len(best) && run[0].StartedAt > best[0].StartedAt) {
			best = run
			bestLoop = loop{from: 0, to: len(run) - 1, landed: l.landed}
		}
	}
	if len(best) == 0 {
		f.SetClient("reconnectLoopSessions", 0)
		f.SetClient("reconnectLoopSpanMs", 0)
		return
	}
	// The landing session is counted (it is the loop's outcome) but its own
	// lifetime, which may be an hour of healthy playback, is not the loop's
	// span, and its relay drops are its own.
	f.SetClient("reconnectLoopSessions", float64(len(best)))
	f.SetClient("reconnectLoopSpanMs", float64(bestLoop.endMs(best)-best[0].StartedAt))
	f.SetClient("reconnectLoopViewers", float64(looping))
	loopingRows := best[:bestLoop.lastLooping()+1]

	var reasons []string
	for _, r := range loopingRows {
		reasons = append(reasons, a.lastStoredReconnectReason(r.SessionID))
	}
	if reason, n := dominantReason(reasons); reason != "" {
		f.SetText("reconnectLoopReason", reason)
		f.SetClient("reconnectLoopReasonCount", float64(n))
	}

	// Every pod and role: the loop may well be on an edge, which the
	// broadcast-level anchors above deliberately skip.
	var obs []relayObservation
	for _, ln := range relayLines {
		var o relayObservation
		if json.Unmarshal(ln, &o) == nil && o.BroadcastKey == key && o.Broadcast != nil {
			obs = append(obs, o)
		}
	}
	sort.SliceStable(obs, func(i, j int) bool { return obs[i].AtMs < obs[j].AtMs })
	// The looping sessions only: the landing session's drops are its own.
	ids := map[string]int64{}
	for _, r := range loopingRows {
		ids[r.SessionID] = r.StartedAt
	}
	if sum := summarizeSubscribers(obs, ids, 0, 0); sum.seen {
		f.SetRelay("reconnectLoopGopsShed", sum.lane.GopsShed)
		f.SetRelay("reconnectLoopKeyframesDropped", sum.lane.KeyframesDropped)
		f.SetText("reconnectLoopPods", podsText(sum.lane.Pods))
	}
}

// lastStoredReconnectReason is the cause of the last reconnect a stored
// session logged, or "" when its raw file is gone or it logged none.
func (a *API) lastStoredReconnectReason(sessionID string) string {
	ref, err := a.store.FindSession(sessionID)
	if err != nil {
		return ""
	}
	lines, err := a.store.ReadSession(ref)
	if err != nil {
		return ""
	}
	evs := sessions.ParseTimeline(sessions.Live{Ref: ref}, lines).Events
	for i := len(evs) - 1; i >= 0; i-- {
		if evs[i].Kind == "reconnect" {
			return reconnectReason(evs[i].Detail)
		}
	}
	return ""
}

// ingressWindowMs is the trailing window a stored broadcast verdict reads leg
// A over: long enough to span several scrapes, short enough that "is leg A
// losing now" is not diluted by the broadcast's history.
const ingressWindowMs = 60_000

// setBroadcastRelayFacts publishes the broadcast-scope relay anchors from the
// stored observations — the same names the live path derives, so a rule that
// fires live also fires here.
func setBroadcastRelayFacts(f *rules.Facts, lines [][]byte, key string) {
	var last *relayObservation
	for _, ln := range lines {
		var o relayObservation
		if err := json.Unmarshal(ln, &o); err != nil || o.BroadcastKey != key || o.Broadcast == nil || o.Role == "edge" {
			continue
		}
		if last == nil || o.AtMs > last.AtMs {
			cur := o
			last = &cur
		}
	}
	if last == nil {
		f.Caveats = append(f.Caveats,
			"no relay-side observation of this broadcast — every verdict below rests on client testimony alone (docs/33 D5/D7)")
		return
	}
	// Leg A over the trailing window, like the live path: the earliest
	// observation on the same pod within ingressWindowMs of the last.
	var base *relayObservation
	for _, ln := range lines {
		var o relayObservation
		if err := json.Unmarshal(ln, &o); err != nil || o.BroadcastKey != key || o.Broadcast == nil ||
			o.Role == "edge" || o.Pod != last.Pod || o.AtMs >= last.AtMs || o.AtMs < last.AtMs-ingressWindowMs {
			continue
		}
		if base == nil || o.AtMs < base.AtMs {
			b := o
			base = &b
		}
	}
	setIngressRatios(f, base, last)
	bc := last.Broadcast
	f.SetRelay("publisherActive", boolF(bc.PublisherActive))
	// docs/77 D16: home's publisher is a PoP's uplink leg.
	f.SetRelay("publisherPopLeg", boolF(bc.PublisherKind == relayscrape.PublisherKindPopLeg))
	f.SetRelay("framesRelayed", float64(bc.FramesRelayed))
	f.SetRelay("ingressFramesLost", float64(bc.IngressFramesLost))
	f.SetRelay("viewersGlobal", float64(bc.ViewersGlobal))
	f.SetRelay("datagramsDropped", float64(bc.DatagramsDropped))
	f.SetRelay("bandwidthDroppedDatagrams", float64(bc.BandwidthDroppedDatagrams))
	f.SetRelay("keyframeStreamsIn", float64(bc.KeyframeStreamsIn))
	setAudienceFacts(f, bc)
}
