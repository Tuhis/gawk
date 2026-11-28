package readapi

import (
	"fmt"
	"testing"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
)

// viewerRow is a finished viewer session from one client class.
func viewerRow(id string, startS, endS float64, reconnects int) rollup.Row {
	return rollup.Row{
		SessionID: id, BroadcastKey: "8bac8416ded2", Role: "viewer",
		Browser: "Chrome 156", OS: "Linux", AppVersion: "0.64.2",
		StartedAt: int64(startS * 1000), EndedAt: int64(endS * 1000), Reconnects: reconnects,
	}
}

func chainIDs(cs []chain) [][]string {
	out := make([][]string, len(cs))
	for i, c := range cs {
		for _, r := range c.rows {
			out[i] = append(out[i], r.SessionID)
		}
	}
	return out
}

// The incident's shape: one client reconnecting about every ten seconds, each
// new session starting ~2.6 s after the last one ended. Without a chain ID the
// sessions are still one participant, and the lane says the link was
// inferred.
func TestInferredChainFoldsAReconnectLoopIntoOneParticipant(t *testing.T) {
	var rows []rollup.Row
	at := 1000.0
	for i := 0; i < 6; i++ {
		rows = append(rows, viewerRow(fmt.Sprintf("s%d", i), at, at+7, 1))
		at += 7 + 2.6
	}
	// A different browser at the same moments is somebody else.
	other := viewerRow("firefox", 1000, 1200, 0)
	other.Browser = "Firefox 162"
	rows = append(rows, other)

	cs := buildChains(rows)
	if len(cs) != 2 {
		t.Fatalf("chains = %v, want the loop and the other viewer", chainIDs(cs))
	}
	var loopChain chain
	for _, c := range cs {
		if c.first().Browser == "Chrome 156" {
			loopChain = c
		}
	}
	if len(loopChain.rows) != 6 || !loopChain.inferred {
		t.Fatalf("loop chain = %v inferred=%v, want 6 sessions, inferred", chainIDs([]chain{loopChain}), loopChain.inferred)
	}
	for i, r := range loopChain.rows {
		if r.SessionID != fmt.Sprintf("s%d", i) {
			t.Errorf("row %d = %s, want start order", i, r.SessionID)
		}
	}
}

// Two identical clients ending and starting around the same instant are
// ambiguous: which one followed which cannot be told, so no link is drawn —
// a guess that merges two people is worse than two lanes.
func TestAmbiguousPairingsAreNotChained(t *testing.T) {
	rows := []rollup.Row{
		viewerRow("a", 0, 10, 1),
		viewerRow("b", 0, 10.5, 1),
		viewerRow("c", 12, 30, 0),
	}
	for _, c := range buildChains(rows) {
		if len(c.rows) > 1 {
			t.Errorf("chained %v; the follower of a and b is ambiguous", chainIDs([]chain{c}))
		}
	}
}

// A gap longer than a reconnect's is a new arrival, not a reconnect.
func TestALongGapIsANewParticipant(t *testing.T) {
	rows := []rollup.Row{viewerRow("a", 0, 10, 0), viewerRow("b", 10+chainInferMaxGapMs/1000+1, 40, 0)}
	if cs := buildChains(rows); len(cs) != 2 {
		t.Errorf("chains = %v, want two participants", chainIDs(cs))
	}
}

// A stated chain ID is exact: sessions sharing one are one participant
// whatever the gaps, and the chain is not marked inferred. A session without
// one is never pulled into a linked chain by the heuristic.
func TestLinkedChainIsExactAndNeverMixedWithInference(t *testing.T) {
	a, b, c := viewerRow("a", 0, 10, 1), viewerRow("b", 100, 110, 1), viewerRow("c", 112, 130, 0)
	a.ChainID, b.ChainID = "9f8e7d6c5b4a", "9f8e7d6c5b4a"
	cs := buildChains([]rollup.Row{c, b, a})
	if len(cs) != 2 {
		t.Fatalf("chains = %v, want [a b] and [c]", chainIDs(cs))
	}
	if got := chainIDs(cs)[0]; len(got) != 2 || got[0] != "a" || got[1] != "b" || cs[0].inferred {
		t.Errorf("linked chain = %v inferred=%v, want [a b], not inferred", got, cs[0].inferred)
	}
}

// The same chain ID under two roles is two participants: a screen has one
// role, so the broadcaster is never folded into a viewer's lane.
func TestChainIDIsScopedToItsRole(t *testing.T) {
	v, br := viewerRow("v", 0, 10, 0), viewerRow("b", 12, 20, 0)
	br.Role = "broadcaster"
	v.ChainID, br.ChainID = "9f8e7d6c5b4a", "9f8e7d6c5b4a"
	cs := buildChains([]rollup.Row{v, br})
	if len(cs) != 2 || cs[0].first().Role != "broadcaster" {
		t.Errorf("chains = %v, want the broadcaster first and apart", chainIDs(cs))
	}
}

// The loop is the run of short sessions each ended by a reconnect, plus the
// session that last reconnect landed in. A long healthy session before it and
// user-driven switches (no reconnect) after it are not part of it.
func TestLongestLoopFindsTheRunOfFutileReconnects(t *testing.T) {
	rows := []rollup.Row{
		viewerRow("healthy", 0, 600, 0),     // ten minutes, ended by a mode switch
		viewerRow("recovered", 603, 666, 1), // 63 s: held past the loop bound
		viewerRow("l0", 669, 676, 1),        //
		viewerRow("l1", 679, 686, 1),        //
		viewerRow("l2", 689, 715, 1),        // 26 s, still short
		viewerRow("l3", 718, 725, 1),        //
		viewerRow("outcome", 728, 747, 0),   // where the last reconnect landed
		viewerRow("switched", 750, 1100, 0), //
	}
	l, ok := longestLoop(rows)
	if !ok {
		t.Fatal("no loop found")
	}
	if rows[l.from].SessionID != "l0" || rows[l.to].SessionID != "outcome" || l.sessions() != 5 {
		t.Errorf("loop = %s..%s (%d), want l0..outcome (5)", rows[l.from].SessionID, rows[l.to].SessionID, l.sessions())
	}
}

// One or two reconnects are the mechanism working, not a loop.
func TestTwoReconnectsAreNotALoop(t *testing.T) {
	rows := []rollup.Row{viewerRow("a", 0, 10, 1), viewerRow("b", 12, 300, 0)}
	if _, ok := longestLoop(rows); ok {
		t.Error("a single reconnect into a healthy session was called a loop")
	}
}

func TestReconnectReasonNormalizesTheWatchdogsNumbers(t *testing.T) {
	a := reconnectReason("attempt 1: no keyframe for 8007ms while frames are still arriving (stream path stalled); reconnecting")
	b := reconnectReason("attempt 3: no keyframe for 8012ms while frames are still arriving (stream path stalled); reconnecting")
	if a != b {
		t.Errorf("%q != %q", a, b)
	}
	if want := "no keyframe for Nms while frames are still arriving (stream path stalled)"; a != want {
		t.Errorf("reason = %q, want %q", a, want)
	}
	r, n := dominantReason([]string{a, "WebTransport session closed: Connection lost.", b})
	if r != a || n != 2 {
		t.Errorf("dominant = %q ×%d, want the watchdog ×2", r, n)
	}
}

// The web viewer writes "attempt N close C: reason" when the transport closed
// with a code. The attempt number goes; the close code stays literal, so a
// 4002 drain and a 4003 refusal are different reasons.
func TestReconnectReasonKeepsTheCloseCode(t *testing.T) {
	a := reconnectReason("attempt 2 close 4002: relay draining; reconnecting")
	if want := "close 4002: relay draining"; a != want {
		t.Errorf("reason = %q, want %q", a, want)
	}
	if b := reconnectReason("attempt 5 close 4003: relay draining"); b == a {
		t.Errorf("4002 and 4003 collapsed to one reason %q", b)
	}
	if c := reconnectReason("attempt 7 close 4002: stalled for 812ms"); c != "close 4002: stalled for Nms" {
		t.Errorf("reason = %q, want the code literal and the other numbers collapsed", c)
	}
}

// A viewer that left without reconnecting is gone: a same-class viewer joining
// a few seconds later is somebody else (a join link pasted in chat), not a
// reconnect. Every web reconnect logs its reconnect event on the ending
// session, so for viewers that event is required.
func TestAViewerWhoLeftIsNotChainedToTheNextArrival(t *testing.T) {
	rows := []rollup.Row{viewerRow("left", 0, 60, 0), viewerRow("arrived", 65, 300, 0)}
	if cs := buildChains(rows); len(cs) != 2 {
		t.Errorf("chains = %v, want two participants", chainIDs(cs))
	}
	// A broadcaster resumes without a viewer's reconnect event; it still chains.
	a, b := viewerRow("b0", 0, 60, 0), viewerRow("b1", 63, 300, 0)
	a.Role, b.Role = "broadcaster", "broadcaster"
	if cs := buildChains([]rollup.Row{a, b}); len(cs) != 1 {
		t.Errorf("broadcaster chains = %v, want one", chainIDs(cs))
	}
}

// A loop that runs to the end of the chain has no landing session; longestLoop
// says so, because where the loop ends depends on it.
func TestALoopAtTheChainsEndHasNoLanding(t *testing.T) {
	rows := []rollup.Row{viewerRow("a", 1, 8, 1), viewerRow("b", 11, 18, 1), viewerRow("c", 21, 28, 1)}
	l, ok := longestLoop(rows)
	if !ok || l.sessions() != 3 || l.landed {
		t.Errorf("loop = %+v ok=%v, want 3 sessions, not landed", l, ok)
	}
	rows = append(rows, viewerRow("d", 31, 300, 0))
	if l, ok = longestLoop(rows); !ok || !l.landed || rows[l.to].SessionID != "d" {
		t.Errorf("loop = %+v ok=%v, want it to land in d", l, ok)
	}
}
