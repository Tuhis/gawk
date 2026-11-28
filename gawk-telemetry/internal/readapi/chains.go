package readapi

// Reconnect chains: one participant, however many sessions.
//
// A reconnect is a NEW relay session with a NEW telemetry token, so every
// reconnect starts a new stored session. That is right for the session store
// (two transport sessions' samples must never merge into one row) and wrong
// for the broadcast timeline, where one viewer stuck in a reconnect loop drew
// as a crowd of short-lived viewers — 18 lanes for one person on
// 8bac8416ded2, enough to push the end of the loop past MaxLanes.
//
// A chain is the run of sessions one client screen opened, in order. Two ways
// to know:
//
//   - linked: the client says so. Since the collector mints a random chain ID
//     per screen and stamps it on every session it reports, sessions sharing
//     one (within a role) are one chain, exactly, even when a middle session's
//     telemetry was lost.
//   - inferred: older clients and the native ones send no chain ID. Their
//     sessions are chained when the next one starts within a reconnect's
//     usual gap of the previous one ending, from the same client class, and
//     the pairing is unambiguous on BOTH sides. The lane says "inferred", so
//     a guess is never drawn as a fact.

import (
	"regexp"
	"sort"
	"strings"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

// chainInferMaxGapMs is the widest end-to-start gap an inferred link accepts.
// A web viewer's reconnect measured 2.5–2.9 s end to start (the last batch
// lands, the backoff runs, the new session's first batch carries its start);
// 10 s leaves room for a slow redial without reaching the next human's join.
const chainInferMaxGapMs = 10_000

// chainInferMaxOverlapMs tolerates a new session starting slightly BEFORE the
// old one's end: the end is the last batch the service received, and the
// final flush can land after the new session's start was stamped.
const chainInferMaxOverlapMs = 2_000

// chain is one participant: its sessions in start order.
type chain struct {
	rows []rollup.Row
	// inferred is true when at least one link was guessed rather than stated.
	inferred bool
}

func (c chain) first() rollup.Row { return c.rows[0] }
func (c chain) last() rollup.Row  { return c.rows[len(c.rows)-1] }

// buildChains partitions one broadcast's sessions into chains, each in start
// order, the chains themselves ordered broadcaster first and then by start.
func buildChains(rows []rollup.Row) []chain {
	byChain := map[string][]rollup.Row{}
	var unchained []rollup.Row
	for _, r := range rows {
		if r.ChainID == "" {
			unchained = append(unchained, r)
			continue
		}
		// Role is part of the key: a chain is one screen, and a screen has
		// one role. Two roles sharing an ID can only be a collision or a
		// forgery, and neither should merge a broadcaster into a viewer.
		k := r.Role + "\x00" + r.ChainID
		byChain[k] = append(byChain[k], r)
	}

	var out []chain
	for _, rs := range byChain {
		sortByStart(rs)
		out = append(out, chain{rows: rs})
	}
	out = append(out, inferChains(unchained)...)

	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i].first(), out[j].first()
		if (a.Role == "broadcaster") != (b.Role == "broadcaster") {
			return a.Role == "broadcaster"
		}
		if a.StartedAt != b.StartedAt {
			return a.StartedAt < b.StartedAt
		}
		return a.SessionID < b.SessionID
	})
	return out
}

// inferChains links unchained sessions whose pairing is unambiguous. A link
// A→B needs B to start within the reconnect gap of A's end, the same client
// class, and no rival on either side: if two sessions could have followed A,
// or B could have followed two sessions, neither link is drawn.
func inferChains(rows []rollup.Row) []chain {
	sortByStart(rows)
	succ := make([][]int, len(rows))
	pred := make([][]int, len(rows))
	for i, a := range rows {
		if a.EndedAt <= 0 {
			continue // still live: nothing can have followed it yet
		}
		if a.Role == "viewer" && a.Reconnects == 0 {
			// Every web viewer reconnect logs a reconnect event on the session
			// it ends (and the native iOS viewer sends no viewer telemetry),
			// so a viewer that ended without one left: the next same-class
			// arrival is somebody else. Broadcasters resume without that
			// event, so they keep the gap rule alone.
			continue
		}
		for j, b := range rows {
			if i == j || !sameClient(a, b) || b.StartedAt <= a.StartedAt {
				continue
			}
			gap := b.StartedAt - a.EndedAt
			if gap < -chainInferMaxOverlapMs || gap > chainInferMaxGapMs {
				continue
			}
			succ[i] = append(succ[i], j)
			pred[j] = append(pred[j], i)
		}
	}
	next := make([]int, len(rows))
	hasPrev := make([]bool, len(rows))
	for i := range next {
		next[i] = -1
	}
	for i := range rows {
		if len(succ[i]) == 1 && len(pred[succ[i][0]]) == 1 {
			next[i] = succ[i][0]
			hasPrev[succ[i][0]] = true
		}
	}
	var out []chain
	for i := range rows {
		if hasPrev[i] {
			continue
		}
		c := chain{}
		for k := i; k >= 0; k = next[k] {
			c.rows = append(c.rows, rows[k])
		}
		c.inferred = len(c.rows) > 1
		out = append(out, c)
	}
	return out
}

// sameClient is the identity an inferred link must agree on: everything the
// client stated about itself that a reconnect cannot change.
func sameClient(a, b rollup.Row) bool {
	return a.Role == b.Role && a.Browser == b.Browser && a.OS == b.OS &&
		a.AppVersion == b.AppVersion && a.RoomKey == b.RoomKey && a.Issuer == b.Issuer
}

func sortByStart(rs []rollup.Row) {
	sort.SliceStable(rs, func(i, j int) bool {
		if rs[i].StartedAt != rs[j].StartedAt {
			return rs[i].StartedAt < rs[j].StartedAt
		}
		return rs[i].SessionID < rs[j].SessionID
	})
}

// --- reconnect loops ---------------------------------------------------------

// A reconnect loop is the shape a reconnect that cannot help leaves behind:
// short sessions, each ended by the client's own reconnect, back to back.
// One reconnect is the mechanism working; a run of them means each attempt
// re-joined straight into the failure that ended the last.

// The bounds are the rule's own constants (rules.ReconnectLoopMinSessions,
// rules.ReconnectLoopMaxSessionMs), so the catalogue shows what a verdict
// was computed with.

// loop is the longest reconnect loop in one chain, as indices into its rows.
type loop struct {
	from, to int // inclusive
	// landed is true when rows[to] is the session the last reconnect landed
	// in rather than a looping session itself: the chain ran on past the
	// loop. A loop at the chain's end (the viewer gave up mid-redial, or the
	// session that held is not stored yet) has no landing.
	landed bool
}

func (l loop) sessions() int { return l.to - l.from + 1 }

// lastLooping is the index of the loop's last session that ended by
// reconnecting.
func (l loop) lastLooping() int {
	if l.landed {
		return l.to - 1
	}
	return l.to
}

// endMs is where the loop ends: where its last reconnect landed, or, with no
// landing, where its last looping session ended. Never the landing session's
// own end, which may be an hour of healthy playback later.
//
// The two cases read different clocks on purpose: a start is the client's
// stamp, an end is when the service received the last batch. With no
// landing the span therefore carries the client's skew, as a lane's span
// already does; on loop-length spans that is noise, not a bug to align.
func (l loop) endMs(rows []rollup.Row) int64 {
	if l.landed {
		return rows[l.to].StartedAt
	}
	return rows[l.to].EndedAt
}

// longestLoop finds the longest run of short sessions each ended by a
// reconnect, plus the session that followed the run's last reconnect (that
// session is the loop's outcome, short or not). ok is false when the chain
// has no run long enough.
func longestLoop(rows []rollup.Row) (loop, bool) {
	best, found := loop{}, false
	i := 0
	for i < len(rows) {
		if !loopsOn(rows[i]) {
			i++
			continue
		}
		j := i
		for j+1 < len(rows) && loopsOn(rows[j+1]) {
			j++
		}
		// rows[i..j] each ended by reconnecting; the one after j (when there
		// is one) is where the last reconnect landed.
		cand := loop{from: i, to: j}
		if j+1 < len(rows) {
			cand.to, cand.landed = j+1, true
		}
		if cand.sessions() >= rules.ReconnectLoopMinSessions && (!found || cand.sessions() > best.sessions()) {
			best, found = cand, true
		}
		i = j + 1
	}
	return best, found
}

// loopsOn is one link of a loop: a short session that ended by reconnecting.
func loopsOn(r rollup.Row) bool {
	if r.Reconnects == 0 || r.StartedAt <= 0 || r.EndedAt <= 0 {
		return false
	}
	return r.EndedAt-r.StartedAt <= rules.ReconnectLoopMaxSessionMs
}

// reasonNumbers and reasonAttempt normalize a reconnect detail so the same
// watchdog firing at 8007 ms and 8012 ms counts as one reason. The web viewer
// writes "attempt N: reason", or "attempt N close C: reason" when the
// transport closed with a code; the attempt goes, the close code stays.
var (
	reasonAttempt = regexp.MustCompile(`^attempt \d+(?: close (\d+))?:\s*`)
	reasonNumbers = regexp.MustCompile(`\d+`)
)

// reconnectReason reduces a stored reconnect event's detail to its cause.
func reconnectReason(detail string) string {
	d := strings.TrimSpace(detail)
	code := ""
	if m := reasonAttempt.FindStringSubmatch(d); m != nil {
		code = m[1]
		d = d[len(m[0]):]
	}
	d = strings.TrimSuffix(strings.TrimSpace(d), "; reconnecting")
	d = reasonNumbers.ReplaceAllString(d, "N")
	if code != "" {
		// Collapsed AFTER the digits: a 4002 drain and a 4003 refusal differ.
		d = "close " + code + ": " + d
	}
	return d
}

// dominantReason is the most common reason, ties broken by first seen.
func dominantReason(reasons []string) (string, int) {
	counts := map[string]int{}
	var order []string
	for _, r := range reasons {
		if r == "" {
			continue
		}
		if counts[r] == 0 {
			order = append(order, r)
		}
		counts[r]++
	}
	best, n := "", 0
	for _, r := range order {
		if counts[r] > n {
			best, n = r, counts[r]
		}
	}
	return best, n
}
