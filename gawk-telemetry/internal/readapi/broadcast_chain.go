package readapi

// The broadcast timeline's chain half: a participant's sessions drawn as one
// lane, the relay's drops for that viewer under it, and which participants
// survive MaxLanes. See chains.go for how sessions become participants.

import (
	"sort"
	"strconv"
	"strings"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/relayscrape"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

// LaneSegment is one session of a chained lane, in the order it ran.
type LaneSegment struct {
	SessionID    string         `json:"sessionId"`
	StartedAtMs  int64          `json:"startedAtMs"`
	EndedAtMs    int64          `json:"endedAtMs,omitempty"`
	DeliveryMode string         `json:"deliveryMode,omitempty"`
	Severity     rules.Severity `json:"severity"`
	Verdict      string         `json:"verdict,omitempty"`
	// RelayPod/RelayRole are where the relay served this session: a loop that
	// keeps landing on one pod reads differently from one that moves.
	RelayPod  string `json:"relayPod,omitempty"`
	RelayRole string `json:"relayRole,omitempty"`
	// EndReason is the reconnect that ended this session, its numbers reduced
	// so a watchdog firing at 8007 ms and 8012 ms reads as one reason. Empty
	// when the session ended any other way, or is the chain's live tail.
	EndReason string `json:"endReason,omitempty"`
}

// LaneLoop is the longest reconnect loop in a lane (rules.viewerReconnectLoop).
type LaneLoop struct {
	FromMs   int64 `json:"fromMs"`
	ToMs     int64 `json:"toMs"`
	Sessions int   `json:"sessions"`
	// Reason is the commonest EndReason inside the loop, and ReasonCount how
	// many of its reconnects gave it.
	Reason      string `json:"reason,omitempty"`
	ReasonCount int    `json:"reasonCount,omitempty"`
}

// SubscriberUnit names a viewer's relay sub-lane value: what the relay
// dropped for that viewer per second over each scrape interval — datagrams
// shed from its queue plus, on the reliable path, the records of the GOPs it
// gave up on (`dropped + carrierRecordsDropped`, the two being disjoint by
// construction, docs/24 finding 17).
const SubscriberUnit = "relay drops/s"

// SubscriberPoints bounds a relay sub-lane, at a leg's budget.
const SubscriberPoints = LegPoints

// SubscriberLane is the relay's side of one viewer lane: every relay session
// the relay served it on, joined by session ID across pods and roles.
type SubscriberLane struct {
	Points      []LanePoint `json:"points,omitempty"`
	Unit        string      `json:"unit"`
	Downsampled bool        `json:"downsampled,omitempty"`
	// Pods are where the relay served it, first-seen order, "pod (role)".
	Pods []string `json:"pods,omitempty"`
	// The totals over the lane, each the sum of every relay session's last
	// scraped value (a close-time remainder is missed, docs/33 D5).
	Dropped          float64 `json:"dropped"`
	KeyframesDropped float64 `json:"keyframesDropped"`
	// GopsShed is carrierQueueOverflow: one per GOP the relay abandoned for a
	// reliable viewer whose drain could not keep up.
	GopsShed       float64 `json:"gopsShed"`
	PeakQueueDepth int     `json:"peakQueueDepth"`
}

// subscriberSummary is the relay's record of a set of sessions.
type subscriberSummary struct {
	lane SubscriberLane
	// podOf is the pod (and role) each session was last seen on.
	podOf, roleOf map[string]string
	seen          bool
}

// seedMinIntervalMs is the shortest session-start-to-first-scrape gap the
// relay sub-lane seeds a rate over (see summarizeSubscribers).
const seedMinIntervalMs = 1_000

// summarizeSubscribers folds the relay's subscriberDetails for the given
// sessions. obs must be oldest first, as broadcastRelay returns them.
func summarizeSubscribers(obs []relayObservation, ids map[string]int64, fromMs, toMs int64) subscriberSummary {
	type pt struct {
		atMs    int64
		dropped uint64
	}
	type series struct {
		pts                         []pt
		dropped, kf, overflow, peak uint64
	}
	out := subscriberSummary{podOf: map[string]string{}, roleOf: map[string]string{}}
	byKey := map[string]*series{}
	seeded := map[string]bool{}
	var order []string
	podSeen := map[string]bool{}
	for _, o := range obs {
		inWindow := (fromMs <= 0 || o.AtMs >= fromMs) && (toMs <= 0 || o.AtMs <= toMs)
		for _, d := range o.Broadcast.SubscriberDetails {
			start, mine := ids[d.SessionID]
			if d.SessionID == "" || !mine || !relayscrape.IsAudience(d.Internal, d.StripeLeg) {
				continue
			}
			out.seen = true
			out.podOf[d.SessionID], out.roleOf[d.SessionID] = o.Pod, o.Role
			label := o.Pod
			if o.Role != "" {
				label += " (" + o.Role + ")"
			}
			if !podSeen[label] {
				podSeen[label] = true
				out.lane.Pods = append(out.lane.Pods, label)
			}
			// One relay session is one (pod, session) pair: its counters are
			// cumulative there and restart anywhere else.
			k := o.Pod + "\x00" + d.SessionID
			s, ok := byKey[k]
			if !ok {
				s = &series{}
				byKey[k] = s
				order = append(order, k)
				// The relay session's counters start at zero with it, so the
				// first scrape's drops are a rate from the session's start:
				// without this seed the initial backlog shed, which is the
				// whole story of a ten-second session, never draws.
				// The start is the client's clock and the scrape the
				// service's, so a gap shorter than seedMinIntervalMs is
				// skew, not a rate; it would read as a spike. Only a
				// session's first pod is seeded: a later pod's counters began
				// when the session reached it, not at its start.
				if !seeded[d.SessionID] && start > 0 && o.AtMs-start >= seedMinIntervalMs && (fromMs <= 0 || start >= fromMs) {
					s.pts = append(s.pts, pt{atMs: start})
				}
				seeded[d.SessionID] = true
			}
			total := d.Dropped + d.CarrierRecordsDropped
			s.dropped, s.kf, s.overflow = total, d.KeyframesDropped, d.CarrierQueueOverflow
			if q := uint64(max(d.QueueDepth, 0)); q > s.peak {
				s.peak = q
			}
			if inWindow {
				s.pts = append(s.pts, pt{atMs: o.AtMs, dropped: total})
			}
		}
	}
	out.lane.Unit = SubscriberUnit
	for _, k := range order {
		s := byKey[k]
		out.lane.Dropped += float64(s.dropped)
		out.lane.KeyframesDropped += float64(s.kf)
		out.lane.GopsShed += float64(s.overflow)
		if int(s.peak) > out.lane.PeakQueueDepth {
			out.lane.PeakQueueDepth = int(s.peak)
		}
		for i := 1; i < len(s.pts); i++ {
			prev, cur := s.pts[i-1], s.pts[i]
			secs := float64(cur.atMs-prev.atMs) / 1000
			if secs <= 0 || cur.dropped < prev.dropped {
				continue // a counter that went backwards is a break
			}
			out.lane.Points = append(out.lane.Points, LanePoint{AtMs: cur.atMs, Value: float64(cur.dropped-prev.dropped) / secs})
		}
	}
	sort.SliceStable(out.lane.Points, func(i, j int) bool { return out.lane.Points[i].AtMs < out.lane.Points[j].AtMs })
	out.lane.Points, out.lane.Downsampled = worstOfEach(out.lane.Points, SubscriberPoints)
	return out
}

// chainLane folds a chain's per-session lanes into the participant's one.
// segs[i] is the lane of c.rows[i].
func chainLane(c chain, segs []Lane) Lane {
	last := segs[len(segs)-1]
	if len(segs) == 1 {
		return last
	}
	out := last // identity, cadence, clock and PoP of the latest session
	out.Points, out.Dips, out.Events, out.Hidden, out.Legs = nil, nil, nil, nil, nil
	out.StartedAtMs = segs[0].StartedAtMs
	// Seeded from the first segment, not unknown: unknown ranks above ok, so a
	// chain of healthy sessions would never leave it.
	out.Severity, out.Verdict = segs[0].Severity, segs[0].Verdict
	out.Chain = "linked"
	if c.inferred {
		out.Chain = "inferred"
	}
	out.Sessions = len(segs)
	allRollupOnly, anyRollupOnly := true, false
	for i, s := range segs {
		r := c.rows[i]
		seg := LaneSegment{
			SessionID: s.SessionID, StartedAtMs: s.StartedAtMs, EndedAtMs: s.EndedAtMs,
			DeliveryMode: s.DeliveryMode, Severity: s.Severity, Verdict: s.Verdict,
			RelayPod: r.RelayPod, RelayRole: r.RelayRole,
		}
		if i < len(segs)-1 || s.EndedAtMs > 0 {
			seg.EndReason = lastReconnectReason(s.Events)
		}
		out.Segments = append(out.Segments, seg)
		// The worst session's verdict speaks for the lane; among equals the
		// latest, which is the one nearest whatever happens next.
		switch prev := out.Severity.Rank(); {
		case s.Severity.Rank() > prev:
			out.Severity, out.Verdict = s.Severity, s.Verdict
		case s.Severity.Rank() == prev && s.Verdict != "":
			out.Verdict = s.Verdict
		}
		out.Points = append(out.Points, s.Points...)
		out.Dips = append(out.Dips, s.Dips...)
		out.Events = append(out.Events, s.Events...)
		out.Hidden = append(out.Hidden, s.Hidden...)
		out.Downsampled = out.Downsampled || s.Downsampled
		allRollupOnly = allRollupOnly && s.RollupOnly
		anyRollupOnly = anyRollupOnly || s.RollupOnly
	}
	out.RollupOnly = allRollupOnly
	switch {
	case allRollupOnly:
		out.Note = "raw samples are no longer stored for these sessions — spans and verdicts only"
	case anyRollupOnly:
		out.Note = "some of these sessions' raw samples are no longer stored"
	default:
		out.Note = ""
	}
	var lowered bool
	out.Points, lowered = lowestOfEach(out.Points, LanePoints)
	if lowered {
		out.Downsampled = true
		out.Note = "worst of every few samples, so a dip cannot be downsampled away"
	}
	if l, ok := longestLoop(c.rows); ok {
		ll := &LaneLoop{FromMs: segs[l.from].StartedAtMs, ToMs: l.endMs(c.rows), Sessions: l.sessions()}
		var reasons []string
		for i := l.from; i <= l.lastLooping(); i++ {
			reasons = append(reasons, out.Segments[i].EndReason)
		}
		ll.Reason, ll.ReasonCount = dominantReason(reasons)
		out.Loop = ll
		if out.Severity.Rank() < rules.SeverityBad.Rank() {
			out.Severity = rules.SeverityBad
		}
		out.Verdict = "reconnect loop: " + strconv.Itoa(ll.Sessions) + " sessions"
		if ll.Reason != "" {
			out.Verdict += " — " + ll.Reason
		}
	}
	return out
}

// lastReconnectReason is the cause of the last reconnect a session logged.
func lastReconnectReason(events []LaneEvent) string {
	for i := len(events) - 1; i >= 0; i-- {
		if events[i].Kind == "reconnect" {
			return reconnectReason(events[i].Detail)
		}
	}
	return ""
}

// lowestOfEach reduces a rate series to at most limit points, keeping the
// LOWEST value of each run — for a frame rate, its worst moment, the same
// rule sessionLane's own downsampling follows.
func lowestOfEach(pts []LanePoint, limit int) ([]LanePoint, bool) {
	if len(pts) <= limit {
		return pts, false
	}
	step := (len(pts) + limit - 1) / limit
	out := make([]LanePoint, 0, limit)
	for i := 0; i < len(pts); i += step {
		end := min(i+step, len(pts))
		worst := pts[i]
		for _, p := range pts[i+1 : end] {
			if p.Value < worst.Value {
				worst = p
			}
		}
		out = append(out, worst)
	}
	return out, true
}

// pickChains chooses which participants get a lane when there are more than
// MaxLanes. Every broadcaster first — every other lane depends on it — then
// the viewers most worth seeing: live ones, then looping ones, then the
// worst, then the most recent. The old rule kept the first MaxLanes by join
// time, which drops exactly the participants still unfolding at the end of a
// broadcast. Kept chains stay in their timeline order.
func pickChains(cs []chain, live map[string]bool) (kept []chain, omitted int) {
	if len(cs) <= MaxLanes {
		return cs, 0
	}
	type cand struct {
		i              int
		bc, live, loop bool
		sev            int
		end            int64
	}
	cands := make([]cand, len(cs))
	for i, c := range cs {
		k := cand{i: i, bc: c.first().Role == "broadcaster"}
		for _, r := range c.rows {
			if live[r.SessionID] {
				k.live = true
			}
			if s := severityOfRow(r).Rank(); s > k.sev {
				k.sev = s
			}
			e := r.EndedAt
			if e == 0 {
				e = r.StartedAt
			}
			k.end = max(k.end, e)
		}
		_, k.loop = longestLoop(c.rows)
		cands[i] = k
	}
	sort.SliceStable(cands, func(a, b int) bool {
		x, y := cands[a], cands[b]
		switch {
		case x.bc != y.bc:
			return x.bc
		case x.live != y.live:
			return x.live
		case x.loop != y.loop:
			return x.loop
		case x.sev != y.sev:
			return x.sev > y.sev
		}
		return x.end > y.end
	})
	keep := map[int]bool{}
	for _, k := range cands[:MaxLanes] {
		keep[k.i] = true
	}
	for i, c := range cs {
		if keep[i] {
			kept = append(kept, c)
		}
	}
	return kept, len(cs) - len(kept)
}

// laneSessionIDs is every session a lane draws, with its start (ms).
func laneSessionIDs(l Lane) map[string]int64 {
	ids := map[string]int64{}
	if l.SessionID != "" {
		ids[l.SessionID] = l.StartedAtMs
	}
	for _, s := range l.Segments {
		ids[s.SessionID] = s.StartedAtMs
	}
	return ids
}

// attachSubscriberLanes hangs the relay's drops for each viewer under its
// lane, and fills in a segment's pod from the relay records when the rollup
// join did not (a live session has no joined row yet).
func attachSubscriberLanes(lanes []Lane, obs []relayObservation, fromMs, toMs int64) {
	for i := range lanes {
		l := &lanes[i]
		if l.Kind != "viewer" || l.Pop != "" {
			// A PoP's viewers are on the PoP's records, not home's (D8).
			continue
		}
		sum := summarizeSubscribers(obs, laneSessionIDs(*l), fromMs, toMs)
		if !sum.seen {
			continue
		}
		lane := sum.lane
		l.Relay = &lane
		for j := range l.Segments {
			sg := &l.Segments[j]
			if sg.RelayPod == "" {
				sg.RelayPod, sg.RelayRole = sum.podOf[sg.SessionID], sum.roleOf[sg.SessionID]
			}
		}
	}
}

// podsText joins a subscriber lane's pods for a verdict's evidence.
func podsText(pods []string) string { return strings.Join(pods, ", ") }
