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
	return f.seedLoopShape(t, chainID, 6, true)
}

// seedLoopShape writes n viewer sessions; when held, the last one is the
// 90 s session the loop landed in, otherwise every one is a looping session.
func (f *fixture) seedLoopShape(t *testing.T, chainID string, n int, held bool) (ids []string) {
	t.Helper()
	base := f.now.Add(-10 * time.Minute)
	f.seedAt(t, "b00000000000000000000001", "broadcaster", "gawk-broadcast-windows", "", base, f.now,
		healthyBroadcasterStats(30), nil)
	at := base.Add(time.Minute)
	for i := 0; i < n; i++ {
		sid := fmt.Sprintf("c0000000000000000000000%d", i)
		ids = append(ids, sid)
		dur, events := 7*time.Second, []ingest.Event{{TMs: 7000, Kind: "reconnect", Detail: stallReason}}
		if held && i == n-1 {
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
	// The loop ends where its last reconnect landed, not where the session
	// that finally held ended: that one is healthy for its whole 90 s.
	if l.Loop.FromMs != l.Segments[0].StartedAtMs || l.Loop.ToMs != l.Segments[5].StartedAtMs {
		t.Errorf("loop band %d..%d, want %d..%d (first start to the landing session's start)",
			l.Loop.FromMs, l.Loop.ToMs, l.Segments[0].StartedAtMs, l.Segments[5].StartedAtMs)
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
		// Five looping sessions shed 2 GOPs each; the landing session's own
		// drops are its own, not the loop's.
		if ev["reconnectLoopSessions"] != 6 || ev["reconnectLoopGopsShed"] != 10 {
			t.Errorf("evidence = %+v, want 6 sessions and 10 GOPs shed", fd.Evidence)
		}
		// Five sessions of 7 s plus five 2.6 s gaps: the span stops at the
		// landing session's start, not after its healthy 90 s.
		if want := float64(5*7000 + 5*2600); ev["reconnectLoopSpanMs"] != want {
			t.Errorf("span = %v ms, want %v", ev["reconnectLoopSpanMs"], want)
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

// The relay's counters are per relay session and start at zero, so the drops
// before a session's first scrape — where the initial backlog is shed — are a
// rate from the session's start, not lost because no earlier scrape exists.
func TestTheRelaySubLaneDrawsDropsBeforeTheFirstScrape(t *testing.T) {
	const sid = "c00000000000000000000009"
	obs := []relayObservation{{
		AtMs: 15_000, Pod: "pod-e", Role: "edge", BroadcastKey: bkey,
		Broadcast: &relayBroadcast{SubscriberDetails: []relaySubscriber{{SessionID: sid, CarrierRecordsDropped: 500}}},
	}}
	sum := summarizeSubscribers(obs, map[string]int64{sid: 10_000}, 0, 0)
	if len(sum.lane.Points) != 1 || sum.lane.Points[0].AtMs != 15_000 || sum.lane.Points[0].Value != 100 {
		t.Fatalf("points = %+v, want one point at 15 s: 500 drops over 5 s = 100/s", sum.lane.Points)
	}
}

// Over the cap the order is broadcaster, then live, then looping, then worst,
// then newest: a live viewer is what someone watching now needs, and a loop is
// the incident the cap must not hide behind healthy history. Each tier is
// pinned by filling the cap with it and checking the next tier is the one cut.
func TestTheLaneCapPrefersLiveThenLoopsThenWorst(t *testing.T) {
	type tier func(id string, i int) chain
	one := func(r rollup.Row) chain { return chain{rows: []rollup.Row{r}} }
	tiers := []struct {
		name string
		mk   tier
	}{
		{"live", func(id string, i int) chain { return one(viewerRow(id, float64(i), 0, 0)) }},
		{"loop", func(id string, i int) chain {
			var rs []rollup.Row
			for k := 0; k < 3; k++ {
				rs = append(rs, viewerRow(fmt.Sprintf("%s-%d", id, k), float64(1+i*100+k*10), float64(1+i*100+k*10+7), 1))
			}
			return chain{rows: rs}
		}},
		{"worst", func(id string, i int) chain {
			r := viewerRow(id, float64(i), float64(i+5), 0)
			r.Stalls, r.Samples = 3, 10
			return one(r)
		}},
		{"newest", func(id string, i int) chain {
			r := viewerRow(id, 5000+float64(i), 5100+float64(i), 0)
			r.Samples = 10
			return one(r)
		}},
		{"older", func(id string, i int) chain {
			r := viewerRow(id, float64(i), float64(i+5), 0)
			r.Samples = 10
			return one(r)
		}},
	}
	bc := viewerRow("bc", 0, 0, 0)
	bc.Role = "broadcaster"
	for ti := 0; ti+1 < len(tiers); ti++ {
		hi, lo := tiers[ti], tiers[ti+1]
		cs := []chain{one(bc)}
		live := map[string]bool{}
		for i := 0; i < MaxLanes-1; i++ {
			c := hi.mk(fmt.Sprintf("%s%02d", hi.name, i), i)
			cs = append(cs, c)
			if hi.name == "live" {
				live[c.first().SessionID] = true
			}
		}
		victim := lo.mk(lo.name+"-victim", 50)
		cs = append(cs, victim)
		kept, omitted := pickChains(cs, live)
		if omitted != 1 {
			t.Fatalf("%s over %s: omitted %d, want 1", hi.name, lo.name, omitted)
		}
		for _, c := range kept {
			if c.first().SessionID == victim.first().SessionID {
				t.Errorf("%s over %s: the %s chain survived a cap full of %s ones", hi.name, lo.name, lo.name, hi.name)
			}
		}
		if kept[0].first().SessionID != "bc" {
			t.Errorf("%s over %s: the broadcaster was not kept first", hi.name, lo.name)
		}
	}
}

// loopEvidence runs the stored broadcast verdict and returns the loop
// finding's evidence, or nil when the rule did not fire.
func loopEvidence(t *testing.T, api *API, since time.Time) map[string]float64 {
	t.Helper()
	rep, err := api.DiagnoseBroadcast(bkey, since)
	if err != nil {
		t.Fatal(err)
	}
	for _, fd := range rep.Findings {
		if fd.ID == "viewer-reconnect-loop" {
			ev := map[string]float64{}
			for _, e := range fd.Evidence {
				ev[e.Signal] = e.Value
			}
			return ev
		}
	}
	return nil
}

// A loop with no session after it — the viewer gave up mid-redial, or the
// session that held is still live and so not yet stored — ends where its last
// looping session ended, and that session's drops are the loop's own.
func TestALoopWithNoLandingEndsWithItsLastLoopingSession(t *testing.T) {
	f := newFixture(t)
	f.seedLoopShape(t, "9f8e7d6c5b4a", 5, false)

	d, err := f.api.GetBroadcast(bkey, BroadcastQuery{Since: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	var l *Lane
	for i := range d.Lanes {
		if d.Lanes[i].Kind == "viewer" {
			l = &d.Lanes[i]
		}
	}
	if l == nil || l.Loop == nil || l.Loop.Sessions != 5 {
		t.Fatalf("lane = %+v, want a 5-session loop", l)
	}
	if l.Loop.ToMs != l.Segments[4].EndedAtMs {
		t.Errorf("loop ends %d, want the last looping session's end %d", l.Loop.ToMs, l.Segments[4].EndedAtMs)
	}
	if l.Loop.ReasonCount != 5 {
		t.Errorf("reason count = %d, want all 5 reconnects", l.Loop.ReasonCount)
	}

	ev := loopEvidence(t, f.api, f.now.Add(-time.Hour))
	if ev == nil {
		t.Fatal("no viewer-reconnect-loop finding")
	}
	if want := float64(5*7000 + 4*2600); ev["reconnectLoopSpanMs"] != want {
		t.Errorf("span = %v, want %v (to the last looping session's end)", ev["reconnectLoopSpanMs"], want)
	}
	if ev["reconnectLoopGopsShed"] != 10 || ev["reconnectLoopReason"] != 5 {
		t.Errorf("evidence = %+v, want all five sessions' 10 GOPs and 5 reasons", ev)
	}
}

// The stored verdict sees the live session a loop landed in: two stored
// looping sessions and a live landing are the same three-session loop the
// timeline draws, not a pass.
func TestTheStoredVerdictCountsALiveLandingSession(t *testing.T) {
	f := newFixture(t)
	f.seedLoopShape(t, "", 2, false)
	// The second looping session ended at base+1m+7s+2.6s+7s; the live one
	// starts 2.6 s later.
	start := f.now.Add(-10*time.Minute + time.Minute + 2*7*time.Second + 2*2600*time.Millisecond)
	proj := live.New(func() time.Time { return f.now })
	proj.ObserveClient(ingest.Accepted{
		SessionID: "c0000000000000000000000l", BroadcastKey: bkey, Role: "viewer",
		App:         ingest.AppInfo{Version: "0.64.2", Surface: "viewer", Browser: "Chrome 156", OS: "Linux"},
		StartedAtMs: start.UnixMilli(), ReceivedAt: f.now,
		Samples: samplesOf(healthyViewerStats(3)),
	}, "Chrome 156", "Linux", "0.64.2")
	api, err := New(Options{Store: f.store, Live: proj, Now: func() time.Time { return f.now }})
	if err != nil {
		t.Fatal(err)
	}
	ev := loopEvidence(t, api, f.now.Add(-time.Hour))
	if ev == nil || ev["reconnectLoopSessions"] != 3 {
		t.Fatalf("evidence = %+v, want a 3-session loop landing in the live session", ev)
	}
}

// The seed interval mixes the client's start clock with the service's scrape
// clock, so a start just before the first scrape is skew, not a rate: no seed
// under seedMinIntervalMs, or 500 drops would read as 5000/s.
func TestTheRelaySeedIgnoresAStartJustBeforeTheFirstScrape(t *testing.T) {
	const sid = "c00000000000000000000009"
	mk := func(at int64, dropped uint64) relayObservation {
		return relayObservation{AtMs: at, Pod: "pod-e", Role: "edge", BroadcastKey: bkey,
			Broadcast: &relayBroadcast{SubscriberDetails: []relaySubscriber{{SessionID: sid, CarrierRecordsDropped: dropped}}}}
	}
	sum := summarizeSubscribers([]relayObservation{mk(15_000, 500)}, map[string]int64{sid: 15_000 - 100}, 0, 0)
	if len(sum.lane.Points) != 0 {
		t.Errorf("points = %+v, want no seeded rate over 100 ms", sum.lane.Points)
	}
}

// A session seen on a second pod reached it later than its start, and that
// pod's counters began then: only the first pod's series is seeded.
func TestTheRelaySeedIsOnlyTheFirstPods(t *testing.T) {
	const sid = "c00000000000000000000009"
	mk := func(pod string, at int64, dropped uint64) relayObservation {
		return relayObservation{AtMs: at, Pod: pod, Role: "edge", BroadcastKey: bkey,
			Broadcast: &relayBroadcast{SubscriberDetails: []relaySubscriber{{SessionID: sid, CarrierRecordsDropped: dropped}}}}
	}
	obs := []relayObservation{mk("pod-a", 15_000, 500), mk("pod-b", 40_000, 100)}
	sum := summarizeSubscribers(obs, map[string]int64{sid: 10_000}, 0, 0)
	if len(sum.lane.Points) != 1 || sum.lane.Points[0].AtMs != 15_000 {
		t.Errorf("points = %+v, want only pod-a's seeded rate", sum.lane.Points)
	}
}
