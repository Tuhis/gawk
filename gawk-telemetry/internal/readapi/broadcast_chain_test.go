package readapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/live"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

const stallReason = "attempt 1: no keyframe for 8007ms while frames are still arriving (stream path stalled); reconnecting"

// seedAt writes one finished session spanning [start, end], ended by the
// given events. The writer stamps the end from the last batch's arrival, so
// ReceivedAt is the session's end.
func (f *fixture) seedAt(t *testing.T, sid, role, browser, chainID string, start, end time.Time, stats []map[string]any, events []ingest.Event) {
	t.Helper()
	surface := role
	if err := f.writer.Accept(ingest.Accepted{
		SessionID: sid, BroadcastKey: bkey, Role: role, ChainID: chainID, Final: true,
		App:         ingest.AppInfo{Version: "0.64.2", Surface: surface, Browser: browser, OS: "Linux"},
		StartedAtMs: start.UnixMilli(), ReceivedAt: end,
		Samples: samplesOf(stats), Events: events,
	}); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) relayLines(t *testing.T, pod string, lines ...map[string]any) {
	t.Helper()
	var raw [][]byte
	for _, v := range lines {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		raw = append(raw, b)
	}
	if err := f.store.AppendRelay(f.now.UTC().Format(store.DateLayout), pod, raw); err != nil {
		t.Fatal(err)
	}
}

// seedLoop writes the incident's shape: a viewer screen whose sessions each
// die ~7 s in to the stream-path watchdog, five times, before one holds. The
// relay (an edge) records the GOPs it shed for each of them.
func (f *fixture) seedLoop(t *testing.T, chainID string) (ids []string) {
	t.Helper()
	base := f.now.Add(-10 * time.Minute)
	f.seedAt(t, "b00000000000000000000001", "broadcaster", "gawk-broadcast-windows", "", base, f.now,
		healthyBroadcasterStats(30), nil)
	at := base.Add(time.Minute)
	for i := 0; i < 6; i++ {
		sid := fmt.Sprintf("c0000000000000000000000%d", i)
		ids = append(ids, sid)
		dur, events := 7*time.Second, []ingest.Event{{TMs: 7000, Kind: "reconnect", Detail: stallReason}}
		if i == 5 {
			dur, events = 90*time.Second, nil // the one that held
		}
		f.seedAt(t, sid, "viewer", "Chrome 156", chainID, at, at.Add(dur), healthyViewerStats(3), events)
		// Two scrapes per session on the edge: the drain fell behind and the
		// relay gave up whole GOPs.
		for k, d := range []uint64{0, 400} {
			f.relayLines(t, "pod-e", map[string]any{
				"kind": "broadcast", "atMs": at.Add(time.Duration(k*5) * time.Second).UnixMilli(), "pod": "pod-e", "role": "edge",
				"broadcastKey": bkey, "broadcast": map[string]any{
					"publisherActive": true, "framesRelayed": 100 + k*300,
					"subscriberDetails": []map[string]any{{
						"key": "k" + sid, "sessionId": sid, "reliable": true, "queueDepth": 900 * k,
						"dropped": d / 200, "carrierRecordsDropped": d, "carrierQueueOverflow": d / 200, "keyframesDropped": d / 100,
					}},
				},
			})
		}
		at = at.Add(dur + 2600*time.Millisecond)
	}
	return ids
}

// One viewer reconnecting over and over is ONE participant on the timeline:
// a single lane whose segments are its sessions, each ended by the reason it
// gave, the loop named, and the relay's drops for that viewer under it.
func TestALinkedReconnectLoopIsOneLane(t *testing.T) {
	f := newFixture(t)
	ids := f.seedLoop(t, "9f8e7d6c5b4a")

	d, err := f.api.GetBroadcast(bkey, BroadcastQuery{Since: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	var viewers []Lane
	for _, l := range d.Lanes {
		if l.Kind == "viewer" {
			viewers = append(viewers, l)
		}
	}
	if len(viewers) != 1 {
		t.Fatalf("viewer lanes = %d, want the looping viewer as one lane", len(viewers))
	}
	l := viewers[0]
	if l.Chain != "linked" || l.Sessions != 6 || len(l.Segments) != 6 {
		t.Fatalf("lane chain=%q sessions=%d segments=%d, want linked, 6, 6", l.Chain, l.Sessions, len(l.Segments))
	}
	if l.SessionID != ids[5] {
		t.Errorf("lane sessionId = %s, want the latest session %s", l.SessionID, ids[5])
	}
	if l.StartedAtMs != l.Segments[0].StartedAtMs {
		t.Errorf("lane starts %d, want its first session's %d", l.StartedAtMs, l.Segments[0].StartedAtMs)
	}
	want := "no keyframe for Nms while frames are still arriving (stream path stalled)"
	for i, s := range l.Segments[:5] {
		if s.EndReason != want {
			t.Errorf("segment %d endReason %q, want %q", i, s.EndReason, want)
		}
		if s.RelayPod != "pod-e" || s.RelayRole != "edge" {
			t.Errorf("segment %d relay %s/%s, want pod-e/edge from the relay records", i, s.RelayPod, s.RelayRole)
		}
	}
	if l.Segments[5].EndReason != "" {
		t.Errorf("the session that held has endReason %q, want none", l.Segments[5].EndReason)
	}
	if l.Loop == nil || l.Loop.Sessions != 6 || l.Loop.Reason != want || l.Loop.ReasonCount != 5 {
		t.Fatalf("loop = %+v, want 6 sessions, the watchdog ×5", l.Loop)
	}
	if l.Severity != "bad" || !strings.HasPrefix(l.Verdict, "reconnect loop: 6 sessions") {
		t.Errorf("lane %s %q, want bad and the loop as its verdict", l.Severity, l.Verdict)
	}
	if l.Relay == nil {
		t.Fatal("no relay sub-lane")
	}
	if l.Relay.GopsShed != 12 || l.Relay.KeyframesDropped != 24 || l.Relay.PeakQueueDepth != 900 {
		t.Errorf("relay totals = %+v, want 12 GOPs, 24 keyframes, peak 900", l.Relay)
	}
	if len(l.Relay.Pods) != 1 || l.Relay.Pods[0] != "pod-e (edge)" {
		t.Errorf("relay pods = %v, want [pod-e (edge)]", l.Relay.Pods)
	}
	if len(l.Relay.Points) != 6 {
		t.Errorf("relay points = %d, want one rate per session's second scrape", len(l.Relay.Points))
	}
}

// The broadcast verdict names the loop: before this, 8bac8416ded2's stored
// verdict said "healthy" with a caveat that 32 of 34 viewers were degraded.
func TestTheBroadcastVerdictNamesTheReconnectLoop(t *testing.T) {
	f := newFixture(t)
	f.seedLoop(t, "") // no chain ID: the inferred chain must find it too

	rep, err := f.api.DiagnoseBroadcast(bkey, f.now.Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if rep.Healthy {
		t.Fatalf("report healthy with a reconnect loop: %+v", rep)
	}
	var found bool
	for _, fd := range rep.Findings {
		if fd.ID != "viewer-reconnect-loop" {
			continue
		}
		found = true
		ev := map[string]float64{}
		texts := map[string]string{}
		for _, e := range fd.Evidence {
			ev[e.Signal], texts[e.Signal] = e.Value, e.Text
		}
		if ev["reconnectLoopSessions"] != 6 || ev["reconnectLoopGopsShed"] != 12 {
			t.Errorf("evidence = %+v, want 6 sessions and 12 GOPs shed", fd.Evidence)
		}
		if !strings.Contains(texts["reconnectLoopReason"], "stream path stalled") || texts["reconnectLoopPods"] != "pod-e (edge)" {
			t.Errorf("evidence texts = %+v, want the watchdog and the edge pod", texts)
		}
		if !strings.Contains(fd.Action, "Datagrams or DVR") {
			t.Errorf("action = %q, want the change-delivery advice", fd.Action)
		}
	}
	if !found {
		t.Fatalf("findings = %+v, want viewer-reconnect-loop", rep.Findings)
	}
}

// A broadcast with no loop still answers the question — the rule passes
// rather than reading `unavailable`, so "no loop" is a stated finding.
func TestTheLoopRulePassesWhenNobodyLoops(t *testing.T) {
	f := newFixture(t)
	start := f.now.Add(-5 * time.Minute)
	f.seedAt(t, "b00000000000000000000001", "broadcaster", "gawk-broadcast-windows", "", start, f.now, healthyBroadcasterStats(30), nil)
	f.seedAt(t, "c00000000000000000000001", "viewer", "Chrome 156", "", start, f.now, healthyViewerStats(30), nil)
	rep, err := f.api.DiagnoseBroadcast(bkey, f.now.Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range rep.Passed {
		if id == "viewer-reconnect-loop" {
			return
		}
	}
	t.Errorf("passed = %v, unavailable = %+v; want viewer-reconnect-loop passed", rep.Passed, rep.Unavailable)
}

// Over MaxLanes, the participants dropped are the least informative ones —
// not, as before, the newest: the old cut kept the first 24 by join time and
// hid exactly the end of a broadcast, where the loop was.
func TestOverTheLaneCapTheNewestParticipantsAreKept(t *testing.T) {
	f := newFixture(t)
	base := f.now.Add(-2 * time.Hour)
	f.seedAt(t, "b00000000000000000000001", "broadcaster", "gawk-broadcast-windows", "", base, f.now, healthyBroadcasterStats(30), nil)
	// Distinct browsers, so nothing chains: thirty participants.
	for i := 0; i < MaxLanes+6; i++ {
		start := base.Add(time.Duration(i) * 3 * time.Minute)
		f.seedAt(t, fmt.Sprintf("c%023d", i), "viewer", fmt.Sprintf("Chrome %d", 100+i), "",
			start, start.Add(time.Minute), healthyViewerStats(10), nil)
	}
	d, err := f.api.GetBroadcast(bkey, BroadcastQuery{Since: f.now.Add(-3 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if d.LanesOmitted != 7 {
		t.Errorf("omitted = %d, want 31 participants - %d lanes = 7", d.LanesOmitted, MaxLanes)
	}
	seen := map[string]bool{}
	for _, l := range d.Lanes {
		seen[l.SessionID] = true
	}
	if !seen["b00000000000000000000001"] {
		t.Error("the broadcaster's lane was dropped")
	}
	newest := fmt.Sprintf("c%023d", MaxLanes+5)
	if !seen[newest] {
		t.Errorf("the newest viewer %s was dropped; the cap must keep the end of the broadcast", newest)
	}
	if seen[fmt.Sprintf("c%023d", 0)] {
		t.Error("the oldest viewer survived the cap ahead of newer ones")
	}
	// Kept lanes still read in join order.
	for i := 2; i < len(d.Lanes); i++ {
		if d.Lanes[i].Kind == "viewer" && d.Lanes[i-1].Kind == "viewer" && d.Lanes[i].StartedAtMs < d.Lanes[i-1].StartedAtMs {
			t.Fatalf("lanes out of join order at %d", i)
		}
	}
}

// The stored broadcast verdict's half of the two-sided contract in
// rules.ProducibleFacts: a maximal loop (stored events, relay records) emits
// every name tagged as the stored broadcast's, so a rule requiring one can
// never read `unavailable` forever while looking like a working rule.
func TestStoredBroadcastEmitsItsShareOfTheInventory(t *testing.T) {
	f := newFixture(t)
	f.seedLoop(t, "9f8e7d6c5b4a")
	facts, err := f.api.broadcastFacts(bkey, f.now.Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	emitted := map[string]bool{}
	for _, n := range facts.Names() {
		emitted[n] = true
	}
	for n, by := range rules.ProducibleFacts {
		if by != "readapi-broadcast" {
			continue // the per-session producers' share, asserted elsewhere
		}
		if !emitted[n] {
			t.Errorf("rules.ProducibleFacts claims the stored broadcast verdict emits %q, but a maximal loop produced no such fact", n)
		}
	}
}

// A live session's row carries the room it said it was in. sameClient compares
// room keys, so without it an unchained room viewer's live tail could never be
// linked to the stored session it reconnected from until it ended too.
func TestALiveRowCarriesItsRoomKey(t *testing.T) {
	f := newFixture(t)
	proj := live.New(func() time.Time { return f.now })
	const sid = "0c0c0c0c0c0c0c0c0c0c0c0c"
	proj.ObserveClient(ingest.Accepted{
		SessionID: sid, BroadcastKey: bkey, Role: "viewer", RoomKey: "0a1b2c3d4e5f",
		App:         ingest.AppInfo{Version: "0.65.0", Surface: "viewer"},
		StartedAtMs: f.now.Add(-time.Minute).UnixMilli(), ReceivedAt: f.now,
		Samples: samplesOf(healthyViewerStats(3)),
	}, "Chrome 156", "Linux", "0.65.0")
	api, err := New(Options{Store: f.store, Live: proj, Now: func() time.Time { return f.now }})
	if err != nil {
		t.Fatal(err)
	}
	rows := api.liveRowsFor(bkey)
	if len(rows) != 1 || rows[0].RoomKey != "0a1b2c3d4e5f" {
		t.Fatalf("live rows = %+v, want roomKey 0a1b2c3d4e5f", rows)
	}
}

// A viewer that reconnected once (a pod drain, say) with both sessions healthy
// is a healthy participant: the fold must not start from unknown, which ranks
// above ok and so would never be replaced.
func TestAHealthyChainFoldsToOK(t *testing.T) {
	c := chain{rows: []rollup.Row{viewerRow("a", 0, 100, 1), viewerRow("b", 103, 400, 0)}}
	segs := []Lane{
		{Kind: "viewer", SessionID: "a", Severity: rules.SeverityOK, Verdict: "healthy", StartedAtMs: 0, EndedAtMs: 100_000},
		{Kind: "viewer", SessionID: "b", Severity: rules.SeverityOK, Verdict: "healthy", StartedAtMs: 103_000, EndedAtMs: 400_000},
	}
	if l := chainLane(c, segs); l.Severity != rules.SeverityOK || l.Verdict != "healthy" {
		t.Errorf("lane severity %q verdict %q, want ok / healthy", l.Severity, l.Verdict)
	}
}
