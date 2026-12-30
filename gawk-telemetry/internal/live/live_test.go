package live

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/relayscrape"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time      { return c.t }
func (c *clock) add(d time.Duration) { c.t = c.t.Add(d) }

func newProj() (*Projection, *clock) {
	c := &clock{t: time.Date(2026, 7, 26, 12, 0, 0, 0, time.UTC)}
	return New(c.now), c
}

// noteEnded files a ready-made view under the ended group, the way
// endBroadcastLocked files a rendered one.
func noteEnded(p *Projection, v BroadcastView) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.appendEndedLocked(v, p.now())
}

func batch(sessionID, role string, stats map[string]any) ingest.Accepted {
	return ingest.Accepted{
		SessionID: sessionID, BroadcastKey: "1a2b3c4d5e6f", Role: role,
		App:     ingest.AppInfo{Version: "0.33.2", Surface: role, Browser: "Chrome 152", OS: "Windows"},
		Samples: []ingest.Sample{{TMs: 0, Stats: stats}},
	}
}

// dippingSamples is a viewer holding 30 fps that collapses to the 500 ms GOP
// cadence for three samples in the middle — the D16 signature, and deliberately
// NOT in the last sample, so a fold that only reads the batch's tail sees a
// perfectly healthy stream.
func dippingSamples() []ingest.Sample {
	out := make([]ingest.Sample, 0, 12)
	resyncs, keyframes := 0.0, 0.0
	for i := range 12 {
		fps := 30.0
		keyframes += 4
		if i >= 4 && i < 7 {
			fps = 2.0
			resyncs += 4
		}
		out = append(out, ingest.Sample{TMs: float64(i) * 2000, Stats: map[string]any{
			"receivedFps": fps, "decoderFps": fps, "timeSinceLastFrameMs": 500.0,
			"deliveryMode":            "datagrams",
			"keyframeStreamsReceived": keyframes, "reorderGapResyncs": resyncs,
		}})
	}
	return out
}

func healthyViewer() map[string]any {
	return map[string]any{
		"receivedFps": 60.0, "decoderFps": 60.0, "timeSinceLastFrameMs": 16.0,
		"deliveryMode": "datagrams", "keyframeStreamsReceived": 10.0, "reorderGapResyncs": 0.0,
	}
}

// round wraps observations as one COMPLETE scrape pass — every configured pod
// answered. That is the shape the lifecycle rules are allowed to draw
// conclusions from, so it is the default in tests; a partial round is spelled
// out explicitly where it is the point.
func round(obs []relayscrape.Observation) relayscrape.Round {
	return relayscrape.Round{Observations: obs, Complete: true, Pods: 1, PodsAnswered: 1}
}

func relayRound(subs ...relayscrape.Subscriber) relayscrape.Round {
	return round(relayObs(subs...))
}

// publisherObs is a scrape pass carrying the PUBLISHER's session id, which is
// what the relay actually sends (`publisherSessionId`) and what relayObs below
// deliberately omits. Kept separate so the omission stays visible: every
// pre-existing test builds a broadcast observation with no session id at all.
func publisherObs(sessionID string) []relayscrape.Observation {
	bc := relayscrape.Broadcast{
		PublisherActive: true, Role: "origin", FramesRelayed: 10000,
		PublisherSessionID: sessionID,
	}
	return []relayscrape.Observation{{
		Kind: "broadcast", Pod: "pod-a", Role: "origin",
		BroadcastKey: "1a2b3c4d5e6f", SessionID: sessionID, Broadcast: &bc,
	}}
}

func relayObs(subs ...relayscrape.Subscriber) []relayscrape.Observation {
	bc := relayscrape.Broadcast{
		PublisherActive: true, Role: "origin", Subscribers: len(subs),
		FramesRelayed: 10000, SubscriberDetails: subs,
		IngressFramesExpected: 10000, IngressChunksExpected: 90000,
	}
	out := []relayscrape.Observation{{
		Kind: "broadcast", Pod: "pod-a", Role: "origin",
		BroadcastKey: "1a2b3c4d5e6f", Broadcast: &bc,
	}}
	for i := range subs {
		s := subs[i]
		out = append(out, relayscrape.Observation{
			Kind: "subscriber", Pod: "pod-a", Role: "origin",
			BroadcastKey: "1a2b3c4d5e6f", SessionID: s.SessionID, Subscriber: &s,
		})
	}
	return out
}

func findSession(snap Snapshot, id string) *SessionView {
	for _, b := range snap.Live {
		for i := range b.Sessions {
			if b.Sessions[i].SessionID == id {
				return &b.Sessions[i]
			}
		}
	}
	return nil
}

// The headline honesty rule: a session that NEVER reported reads unknown, and
// one that has gone quiet reads stale. Neither is ever ok. Painting an absence
// of evidence as green is the one thing an ops dashboard must not do.
func TestAbsenceOfEvidenceIsNeverGreen(t *testing.T) {
	p, c := newProj()

	// A viewer the relay sees but which never sent telemetry (an old client,
	// a blocked endpoint).
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "aaaaaaaaaaaaaaaaaaaaaaaa"}))
	snap := p.Snapshot()
	silent := findSession(snap, "aaaaaaaaaaaaaaaaaaaaaaaa")
	if silent == nil {
		t.Fatal("a relay-visible subscriber that never reported is missing from the view entirely")
	}
	if silent.ClientState != "unknown" {
		t.Errorf("clientState = %q, want unknown", silent.ClientState)
	}
	if silent.Severity == rules.SeverityOK {
		t.Error("a viewer that never reported rendered as ok")
	}
	if silent.Severity != rules.SeverityUnknown {
		t.Errorf("severity = %q, want unknown", silent.Severity)
	}

	// A viewer that reported healthily and then went quiet.
	p.ObserveClient(batch("bbbbbbbbbbbbbbbbbbbbbbbb", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "bbbbbbbbbbbbbbbbbbbbbbbb"}))
	if v := findSession(p.Snapshot(), "bbbbbbbbbbbbbbbbbbbbbbbb"); v.ClientState != "reporting" {
		t.Fatalf("clientState = %q while reporting", v.ClientState)
	}

	c.add(ClientStaleAfter + time.Second)
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "bbbbbbbbbbbbbbbbbbbbbbbb"}))
	stale := findSession(p.Snapshot(), "bbbbbbbbbbbbbbbbbbbbbbbb")
	if stale.ClientState != "stale" {
		t.Errorf("clientState = %q after going quiet, want stale", stale.ClientState)
	}
	if stale.Severity == rules.SeverityOK {
		t.Error("a viewer whose telemetry stopped rendered as ok")
	}
}

// The relay names the publisher's session in `publisherSessionId`, exactly as
// it names each subscriber's in `subscriberDetails[].sessionId`. Both are the
// join D2 exists to make, so a broadcaster the relay is actively reporting must
// read `observed` — not `unknown`, which is what an absent relay half means.
//
// It matters beyond a label: D7 caps a verdict resting only on client testimony,
// so a broadcaster whose relay half never attaches is permanently confidence-
// capped, and every relay-side broadcaster signal (ingress loss, keyframe
// drops) is barred from anchoring a live verdict. Seen in production
// 2026-07-27: the relay published publisherSessionId throughout while the
// dashboard held relayState `unknown` / relayAgeMs -1.
//
// The helpers deliberately left `SessionID` off the broadcast observation until
// now, which is why the whole suite stayed green through this.
func TestABroadcasterTheRelayReportsIsObservedNotUnknown(t *testing.T) {
	p, c := newProj()
	const id = "dddddddddddddddddddddddd"

	p.ObserveClient(batch(id, "broadcaster", map[string]any{
		"captureFps": 60.0, "encoderFps": 60.0, "sentFps": 60.0,
	}), "Chrome 152", "Windows", "0.33.2")
	p.ObserveRelay(round(publisherObs(id)))

	v := findSession(p.Snapshot(), id)
	if v == nil {
		t.Fatal("the broadcaster session is missing from the view")
	}
	if v.RelayState != "observed" {
		t.Errorf("relayState = %q, want observed — the relay is publishing this session's id", v.RelayState)
	}
	if v.RelayAgeMs < 0 {
		t.Errorf("relayAgeMs = %d, want >= 0; a negative age means never seen", v.RelayAgeMs)
	}

	// And it ages like any other half: stop reporting it and it goes stale,
	// never silently back to unknown.
	c.add(RelayStaleAfter + time.Second)
	p.ObserveClient(batch(id, "broadcaster", map[string]any{
		"captureFps": 60.0, "encoderFps": 60.0, "sentFps": 60.0,
	}), "Chrome 152", "Windows", "0.33.2")
	if v := findSession(p.Snapshot(), id); v.RelayState != "stale" {
		t.Errorf("relayState = %q after the relay stopped reporting it, want stale", v.RelayState)
	}
}

// A publisher the relay names but which never sent telemetry must still appear,
// for the same reason its subscriber counterpart does: that is a real state
// (an old client, a blocked ingest) and dropping it on the floor hides a
// broadcast that is demonstrably live.
func TestARelayOnlyPublisherStillAppears(t *testing.T) {
	p, _ := newProj()
	const id = "eeeeeeeeeeeeeeeeeeeeeeee"

	p.ObserveRelay(round(publisherObs(id)))

	v := findSession(p.Snapshot(), id)
	if v == nil {
		t.Fatal("a relay-visible publisher that never reported is missing from the view entirely")
	}
	if v.Role != "broadcaster" {
		t.Errorf("role = %q, want broadcaster", v.Role)
	}
	if v.ClientState != "unknown" {
		t.Errorf("clientState = %q, want unknown", v.ClientState)
	}
	if v.Severity == rules.SeverityOK {
		t.Error("a publisher that never reported rendered as ok")
	}
}

// Who a session IS comes from the client — the relay has no idea what browser
// is on the other end. But the relay usually gets there FIRST: it is scraped
// every 5 s while a client flushes every 10 s, so for most viewers the session
// already exists by the time its first batch lands. Identity therefore has to
// be backfilled onto an existing row, not only set when the row is created.
//
// Seen in production 2026-07-27: every viewer's client column was blank while
// the broadcaster's was populated — the broadcaster only looked fine because
// nothing on the relay path created its session, which stopped being true the
// moment publisher sessions started being attached.
func TestClientIdentityBackfillsOntoARelayCreatedSession(t *testing.T) {
	for _, tc := range []struct {
		name string
		id   string
		role string
		obs  []relayscrape.Observation
	}{
		{"viewer", "aaaa1111aaaa1111aaaa1111", "viewer",
			relayObs(relayscrape.Subscriber{SessionID: "aaaa1111aaaa1111aaaa1111"})},
		{"broadcaster", "bbbb2222bbbb2222bbbb2222", "broadcaster",
			publisherObs("bbbb2222bbbb2222bbbb2222")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, _ := newProj()

			// The relay sees it first and creates the row.
			p.ObserveRelay(round(tc.obs))
			// Then the client's first batch arrives.
			stats := healthyViewer()
			if tc.role == "broadcaster" {
				stats = map[string]any{"captureFps": 60.0, "encoderFps": 60.0, "sentFps": 60.0}
			}
			b := batch(tc.id, tc.role, stats)
			b.StartedAtMs = 1785171265157
			p.ObserveClient(b, "Firefox 141", "Linux", "0.35.0")

			v := findSession(p.Snapshot(), tc.id)
			if v == nil {
				t.Fatal("session missing from the view")
			}
			if v.Browser != "Firefox 141" {
				t.Errorf("browser = %q, want %q", v.Browser, "Firefox 141")
			}
			if v.OS != "Linux" {
				t.Errorf("os = %q, want %q", v.OS, "Linux")
			}
			if v.AppVersion != "0.35.0" {
				t.Errorf("appVersion = %q, want %q", v.AppVersion, "0.35.0")
			}
			if v.StartedAtMs != 1785171265157 {
				t.Errorf("startedAtMs = %d, want it backfilled from the batch", v.StartedAtMs)
			}
			if v.Role != tc.role {
				t.Errorf("role = %q, want %q", v.Role, tc.role)
			}
		})
	}
}

// The two halves of a row have different freshness and the view says so
// separately, rather than painting them as one instant.
func TestPerSideFreshnessIsReportedSeparately(t *testing.T) {
	p, c := newProj()
	p.ObserveClient(batch("cccccccccccccccccccccccc", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "cccccccccccccccccccccccc"}))

	c.add(25 * time.Second) // past the relay's stale bound, inside the client's
	p.ObserveClient(batch("cccccccccccccccccccccccc", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")

	v := findSession(p.Snapshot(), "cccccccccccccccccccccccc")
	if v.ClientState != "reporting" {
		t.Errorf("clientState = %q, want reporting", v.ClientState)
	}
	if v.RelayState != "stale" {
		t.Errorf("relayState = %q, want stale — the two sides age independently", v.RelayState)
	}
	if v.ClientAgeMs < 0 || v.RelayAgeMs < v.ClientAgeMs {
		t.Errorf("ages = client %d / relay %d; the relay side is older", v.ClientAgeMs, v.RelayAgeMs)
	}
}

// Severity, not recency, orders the live group: problems float to the top and
// a healthy fleet is a short quiet list.
func TestSeverityOrdersTheLiveGroup(t *testing.T) {
	c := &clock{t: time.Date(2026, 7, 26, 12, 0, 0, 0, time.UTC)}
	p := New(c.now)

	// Three broadcasts: healthy, warn, bad. Each round is ONE scrape pass over
	// the whole fleet, which is the production shape — a pass lists every
	// broadcast, and a broadcast missing from a complete pass has ended.
	// Two rounds, because relay counters are read as a WINDOW: the bad
	// broadcast is bad because its viewer is overflowing NOW, not because it
	// once did.
	feed := func(gen uint64, overflow uint64) {
		var obs []relayscrape.Observation
		mk := func(key, session string, stats map[string]any, sub relayscrape.Subscriber) {
			a := batch(session, "viewer", stats)
			a.BroadcastKey = key
			p.ObserveClient(a, "Chrome 152", "Windows", "0.33.2")
			bc := relayscrape.Broadcast{
				PublisherActive: true, Role: "origin", Subscribers: 1,
				// Frames keep flowing, or row 10 would (correctly) call every
				// one of these broadcasts dead.
				FramesRelayed: 10000 * gen, SubscriberDetails: []relayscrape.Subscriber{sub},
			}
			obs = append(obs,
				relayscrape.Observation{Kind: "broadcast", Pod: "pod-a", BroadcastKey: key, Broadcast: &bc},
				relayscrape.Observation{Kind: "subscriber", Pod: "pod-a", BroadcastKey: key, SessionID: session, Subscriber: &sub},
			)
		}
		mk("111111111111", "111111111111111111111111", healthyViewer(), relayscrape.Subscriber{SessionID: "111111111111111111111111"})
		warn := healthyViewer()
		warn["decoderFps"] = 5.0
		mk("222222222222", "222222222222222222222222", warn, relayscrape.Subscriber{SessionID: "222222222222222222222222"})
		mk("333333333333", "333333333333333333333333", healthyViewer(),
			relayscrape.Subscriber{SessionID: "333333333333333333333333", CarrierQueueOverflow: overflow})
		p.ObserveRelay(round(obs))
	}
	feed(1, 0)
	c.add(5 * time.Second)
	feed(2, 20)

	// Hysteresis: escalation takes two consecutive evaluations, so a single
	// blip cannot light the page up.
	p.Snapshot()
	snap := p.Snapshot()

	if len(snap.Live) != 3 {
		t.Fatalf("live broadcasts = %d, want 3", len(snap.Live))
	}
	prev := 9
	for i, b := range snap.Live {
		r := maxRank(b.Severity, b.WorstViewer)
		if r > prev {
			t.Errorf("broadcast %d (%s) is worse than the one above it", i, b.BroadcastKey)
		}
		prev = r
	}
	if snap.Live[0].BroadcastKey != "333333333333" {
		t.Errorf("first broadcast = %s, want the bad one", snap.Live[0].BroadcastKey)
	}
}

// A live `warn` outranks an ended `bad`: the GROUPING is the precedence,
// because only the live one can still be acted on. The two never interleave.
func TestLiveAndEndedNeverInterleave(t *testing.T) {
	p, _ := newProj()

	warn := healthyViewer()
	warn["decoderFps"] = 4.0
	p.ObserveClient(batch("dddddddddddddddddddddddd", "viewer", warn), "Chrome 152", "Windows", "0.33.2")
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "dddddddddddddddddddddddd"}))

	noteEnded(p, BroadcastView{
		BroadcastKey: "999999999999", Severity: rules.SeverityBad,
		WorstViewer: rules.SeverityBad, EndedAgoMs: 60000, Viewers: 2,
	})

	p.Snapshot()
	snap := p.Snapshot()

	if len(snap.Live) == 0 {
		t.Fatal("the live broadcast vanished")
	}
	if len(snap.Ended) != 1 {
		t.Fatalf("ended = %d, want 1", len(snap.Ended))
	}
	// Separate arrays: no ordering comparison can put the ended `bad` above the
	// live `warn`, because they are not in the same list at all.
	for _, b := range snap.Live {
		if b.Lifecycle == "ended" {
			t.Error("an ended broadcast appeared in the live group")
		}
	}
	if snap.Ended[0].Lifecycle != "ended" {
		t.Errorf("ended row lifecycle = %q", snap.Ended[0].Lifecycle)
	}
	// The ended row KEEPS its severity — an ended `bad` still shows red; it is
	// recession, not hue suppression, that stops it out-shouting the live row.
	if snap.Ended[0].Severity != rules.SeverityBad {
		t.Errorf("ended severity = %q, want bad preserved", snap.Ended[0].Severity)
	}
}

// The ended group is served from stored verdicts, not recomputed — it shows
// the FINAL verdict, which is what "how did last night go?" means.
func TestEndedGroupIsBoundedAndNewestFirst(t *testing.T) {
	p, _ := newProj()
	for i := range MaxRecentEnded + 5 {
		noteEnded(p, BroadcastView{
			BroadcastKey: string(rune('a'+i)) + "00000000000",
			Severity:     rules.SeverityOK, EndedAgoMs: int64(i) * 1000,
		})
	}
	snap := p.Snapshot()
	if len(snap.Ended) != MaxRecentEnded {
		t.Errorf("ended = %d, want the %d cap", len(snap.Ended), MaxRecentEnded)
	}
}

// Hysteresis follows the project's dwell instinct (R4, R27). Deliberately
// asymmetric for an ops view: problems appear promptly and must not vanish
// before the human finishes looking at them.
func TestHysteresis(t *testing.T) {
	t.Run("a single-sample blip does not escalate", func(t *testing.T) {
		p, _ := newProj()
		p.ObserveClient(batch("eeeeeeeeeeeeeeeeeeeeeeee", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
		p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "eeeeeeeeeeeeeeeeeeeeeeee"}))
		p.Snapshot()

		blip := healthyViewer()
		blip["decoderFps"] = 2.0
		p.ObserveClient(batch("eeeeeeeeeeeeeeeeeeeeeeee", "viewer", blip), "Chrome 152", "Windows", "0.33.2")
		v := findSession(p.Snapshot(), "eeeeeeeeeeeeeeeeeeeeeeee")
		if v.Severity == rules.SeverityWarn {
			t.Error("one bad sample escalated immediately")
		}

		// Held a second time ⇒ it escalates.
		p.ObserveClient(batch("eeeeeeeeeeeeeeeeeeeeeeee", "viewer", blip), "Chrome 152", "Windows", "0.33.2")
		v = findSession(p.Snapshot(), "eeeeeeeeeeeeeeeeeeeeeeee")
		if v.Severity != rules.SeverityWarn {
			t.Errorf("severity = %q after two bad evaluations, want warn", v.Severity)
		}
	})

	t.Run("a cleared fault persists through the dwell", func(t *testing.T) {
		p, c := newProj()
		bad := healthyViewer()
		bad["decoderFps"] = 2.0
		for range 3 {
			p.ObserveClient(batch("ffffffffffffffffffffffff", "viewer", bad), "Chrome 152", "Windows", "0.33.2")
			p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "ffffffffffffffffffffffff"}))
			p.Snapshot()
		}
		if v := findSession(p.Snapshot(), "ffffffffffffffffffffffff"); v.Severity != rules.SeverityWarn {
			t.Fatalf("severity = %q, want warn before the clear", v.Severity)
		}

		// Recovered, but only just: the state must hold so the operator can
		// still see what they came to look at.
		p.ObserveClient(batch("ffffffffffffffffffffffff", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
		if v := findSession(p.Snapshot(), "ffffffffffffffffffffffff"); v.Severity != rules.SeverityWarn {
			t.Errorf("severity = %q immediately after recovery, want the fault held", v.Severity)
		}

		c.add(ClearDwell + time.Second)
		p.ObserveClient(batch("ffffffffffffffffffffffff", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
		p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "ffffffffffffffffffffffff"}))
		if v := findSession(p.Snapshot(), "ffffffffffffffffffffffff"); v.Severity == rules.SeverityWarn {
			t.Error("the fault never cleared after the dwell")
		}
	})
}

// The broadcaster and its viewers are ONE table with the broadcaster pinned
// first: it is the same kind of row, but the one whose problems explain
// everyone else's.
func TestBroadcasterIsPinnedFirst(t *testing.T) {
	p, _ := newProj()
	p.ObserveClient(batch("111111111111111111111111", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	p.ObserveClient(batch("222222222222222222222222", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	p.ObserveClient(batch("333333333333333333333333", "broadcaster", map[string]any{
		"captureFps": 60.0, "encoderFps": 60.0, "sentFps": 60.0,
	}), "Chrome 152", "Windows", "0.33.2")

	snap := p.Snapshot()
	if len(snap.Live) != 1 {
		t.Fatalf("broadcasts = %d, want 1", len(snap.Live))
	}
	sessions := snap.Live[0].Sessions
	if len(sessions) != 3 {
		t.Fatalf("sessions = %d, want 3 in ONE table", len(sessions))
	}
	if sessions[0].Role != "broadcaster" {
		t.Errorf("first row role = %q, want broadcaster pinned first", sessions[0].Role)
	}
	// Viewers counted as viewers; the broadcaster is not one.
	if snap.Live[0].Viewers != 2 {
		t.Errorf("viewers = %d, want 2 (the broadcaster is not an audience member)", snap.Live[0].Viewers)
	}
}

// The live view and diagnose() use the SAME rules (§4.8.3). Two disagreeing
// truths about one stream would be worse than no dashboard.
func TestLiveSeverityMatchesTheRuleEngine(t *testing.T) {
	p, _ := newProj()
	bad := healthyViewer()
	bad["decoderFps"] = 3.0
	bad["isHardwareAccelerated"] = false
	for range 3 {
		p.ObserveClient(batch("abcabcabcabcabcabcabcabc", "viewer", bad), "Chrome 152", "Windows", "0.33.2")
		p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "abcabcabcabcabcabcabcabc"}))
		p.Snapshot()
	}
	v := findSession(p.Snapshot(), "abcabcabcabcabcabcabcabc")

	// The same facts through the rule engine directly.
	f := rules.NewFacts(v.SessionID, "session", "viewer")
	for k, val := range v.Metrics {
		f.SetClient(k, val)
	}
	for k, val := range v.Config {
		f.SetText(k, val)
	}
	f.SetRelay("carrierQueueOverflow", 0)
	f.SetRelay("dvrResyncs", 0)
	direct := rules.Evaluate(f, rules.Playbook())

	if v.Severity != direct.Severity() {
		t.Errorf("dashboard severity %q != diagnose severity %q — one stream, two truths",
			v.Severity, direct.Severity())
	}
}

// The snapshot must always serialize: it is what /live returns.
func TestSnapshotSerializes(t *testing.T) {
	p, _ := newProj()
	p.ObserveClient(batch("aaaabbbbccccddddeeeeffff", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	b, err := json.Marshal(p.Snapshot())
	if err != nil {
		t.Fatalf("snapshot does not serialize: %v", err)
	}
	if len(b) == 0 {
		t.Error("empty snapshot")
	}
}

func TestEndSessionRemovesItFromTheView(t *testing.T) {
	p, _ := newProj()
	p.ObserveClient(batch("1a1a1a1a1a1a1a1a1a1a1a1a", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	if findSession(p.Snapshot(), "1a1a1a1a1a1a1a1a1a1a1a1a") == nil {
		t.Fatal("session missing before end")
	}
	p.EndSession("1a2b3c4d5e6f", "1a1a1a1a1a1a1a1a1a1a1a1a")
	if findSession(p.Snapshot(), "1a1a1a1a1a1a1a1a1a1a1a1a") != nil {
		t.Error("session still live after EndSession")
	}
}

// --- lifecycle (review finding 1) -----------------------------------------
//
// Before this, the end methods had no production caller at all: the
// Ended group could never appear, and nothing ever left `bcasts`/`sessions`.
// The tests below drive the lifecycle the way production does — through scrape
// rounds and the clock — rather than by calling the end methods directly,
// which is precisely why the defect survived the original suite.

func TestABroadcastEndsWhenCompleteRoundsStopListingIt(t *testing.T) {
	p, c := newProj()
	p.ObserveClient(batch("1b1b1b1b1b1b1b1b1b1b1b1b", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "1b1b1b1b1b1b1b1b1b1b1b1b"}))
	if len(p.Snapshot().Live) != 1 {
		t.Fatal("broadcast missing while it is being scraped")
	}

	// The hub is gone from /statusz — the relay's own statement that the
	// broadcast is over. One omission is tolerated; the second is the verdict.
	c.add(5 * time.Second)
	p.ObserveRelay(round(nil))
	if len(p.Snapshot().Live) != 1 {
		t.Fatal("a single missed round ended the broadcast; it must take EndedAfterMissedRounds")
	}
	c.add(5 * time.Second)
	p.ObserveRelay(round(nil))

	c.add(2 * time.Second)
	snap := p.Snapshot()
	if len(snap.Live) != 0 {
		t.Errorf("live broadcasts = %d, want 0 after the relay stopped listing it", len(snap.Live))
	}
	if len(snap.Ended) != 1 {
		t.Fatalf("ended broadcasts = %d, want 1 — the recessed group can never appear otherwise", len(snap.Ended))
	}
	if snap.Ended[0].Lifecycle != "ended" {
		t.Errorf("ended lifecycle = %q", snap.Ended[0].Lifecycle)
	}
	// The age is measured from the end INSTANT, so it grows with the clock
	// rather than being frozen at whatever the ending render happened to see.
	if snap.Ended[0].EndedAgoMs != 2000 {
		t.Errorf("EndedAgoMs = %d, want 2000; an ended row that cannot say when it ended cannot be aged out either",
			snap.Ended[0].EndedAgoMs)
	}
	// The leak half of the finding: the projection must actually shrink.
	if len(p.bcasts) != 0 {
		t.Errorf("bcasts still holds %d entries after the broadcast ended", len(p.bcasts))
	}
}

func TestAPartialRoundNeverEndsABroadcast(t *testing.T) {
	p, c := newProj()
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "2b2b2b2b2b2b2b2b2b2b2b2b"}))

	// A pod timing out mid-rollout: the fleet's answer is incomplete, so an
	// absence proves nothing. Ten of these must change nothing at all.
	for range 10 {
		c.add(5 * time.Second)
		p.ObserveRelay(relayscrape.Round{Complete: false, Pods: 2, PodsAnswered: 1})
	}
	if len(p.Snapshot().Live) != 1 {
		t.Error("an incomplete scrape round ended a broadcast; one dead pod would sweep the whole dashboard")
	}
}

func TestAClientOnlyBroadcastSurvivesRoundsAndEndsOnQuiet(t *testing.T) {
	p, c := newProj()
	// No relay configured (or a session shorter than a scrape interval): the
	// relay never observed this broadcast, so its absence from a round is not
	// evidence of anything.
	p.ObserveClient(batch("3b3b3b3b3b3b3b3b3b3b3b3b", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	for range 5 {
		c.add(5 * time.Second)
		p.ObserveRelay(round(nil))
		p.ObserveClient(batch("3b3b3b3b3b3b3b3b3b3b3b3b", "viewer", healthyViewer()), "Chrome 152", "Windows", "0.33.2")
	}
	if len(p.Snapshot().Live) != 1 {
		t.Fatal("a reporting client-only broadcast was ended by rounds that never covered it")
	}

	// It goes quiet on both sides: the backstop, not the mechanism.
	c.add(EndedAfterQuiet + time.Second)
	snap := p.Snapshot()
	if len(snap.Live) != 0 || len(snap.Ended) != 1 {
		t.Errorf("live = %d, ended = %d; a broadcast nothing has said anything about must not live forever",
			len(snap.Live), len(snap.Ended))
	}
}

func TestAQuietSessionIsEvictedFromItsBroadcast(t *testing.T) {
	p, c := newProj()
	// A viewer the relay saw but which never reported: it must render as
	// `unknown` while it is there, and it must not be there forever.
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "4b4b4b4b4b4b4b4b4b4b4b4b"}))
	if findSession(p.Snapshot(), "4b4b4b4b4b4b4b4b4b4b4b4b") == nil {
		t.Fatal("session missing while the relay still saw it")
	}
	// The relay stops listing that subscriber, but the broadcast lives on.
	for range 40 {
		c.add(5 * time.Second)
		p.ObserveRelay(relayRound())
	}
	if len(p.Snapshot().Live) != 1 {
		t.Fatal("the broadcast itself was ended; only the session should have been")
	}
	if findSession(p.Snapshot(), "4b4b4b4b4b4b4b4b4b4b4b4b") != nil {
		t.Error("a session neither side has mentioned for minutes is still a row")
	}
}

func TestEndedRowsAgeOut(t *testing.T) {
	p, c := newProj()
	noteEnded(p, BroadcastView{BroadcastKey: "5b5b5b5b5b5b"})
	if len(p.Snapshot().Ended) != 1 {
		t.Fatal("ended row missing immediately after it ended")
	}
	c.add(EndedRetention + time.Minute)
	if n := len(p.Snapshot().Ended); n != 0 {
		t.Errorf("ended rows = %d after the retention window; the group must not grow forever", n)
	}
}

// countKey is how many cards in a group carry one broadcast key. The identity
// question the two tests below ask is "how many times does this key appear",
// which no other helper answers.
func countKey(views []BroadcastView, key string) int {
	n := 0
	for _, v := range views {
		if v.BroadcastKey == key {
			n++
		}
	}
	return n
}

// A broadcast key identifies the CODE, not one session of it, and a code comes
// back: a broadcaster resuming after the relay's grace expired, a native
// broadcaster reclaiming its ID after a rollout, an auto-resume that took
// longer than EndedAfterMissedRounds. The tombstone from the previous run then
// sat beside the live card for the whole EndedRetention window — one broadcast
// rendered twice, in two groups that make contradictory claims about it, the
// recessed one saying "nothing here can still be acted on" about a stream that
// is live right now.
func TestABroadcastThatComesBackIsNotAlsoListedAsEnded(t *testing.T) {
	p, c := newProj()
	const key = "1a2b3c4d5e6f"
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "6b6b6b6b6b6b6b6b6b6b6b6b"}))
	for range EndedAfterMissedRounds {
		c.add(5 * time.Second)
		p.ObserveRelay(round(nil))
	}
	if n := countKey(p.Snapshot().Ended, key); n != 1 {
		t.Fatalf("ended rows for the key = %d, want 1 before it comes back", n)
	}

	// The same code is streaming again.
	c.add(5 * time.Second)
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "7b7b7b7b7b7b7b7b7b7b7b7b"}))

	snap := p.Snapshot()
	if n := countKey(snap.Live, key); n != 1 {
		t.Fatalf("live rows for the key = %d, want 1", n)
	}
	if n := countKey(snap.Ended, key); n != 0 {
		t.Errorf("ended rows for the key = %d while it is live; a key must appear in exactly one group", n)
	}
}

// The same defect's other half: nothing removed a key's previous tombstone
// before filing a new one, so a code that ended, came back and ended again
// filed a SECOND ended row under the same key — two cards claiming to be the
// final word on one broadcast, and (since the page keys its list by the
// broadcast key) two React children with the same key.
func TestEndingTheSameBroadcastTwiceLeavesOneEndedRow(t *testing.T) {
	p, c := newProj()
	const key = "1a2b3c4d5e6f"
	end := func(sessionID string) {
		p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: sessionID}))
		for range EndedAfterMissedRounds {
			c.add(5 * time.Second)
			p.ObserveRelay(round(nil))
		}
	}
	end("8b8b8b8b8b8b8b8b8b8b8b8b")
	c.add(time.Minute)
	end("9b9b9b9b9b9b9b9b9b9b9b9b")

	snap := p.Snapshot()
	if n := countKey(snap.Ended, key); n != 1 {
		t.Fatalf("ended rows for the key = %d, want 1 — one broadcast, one final verdict", n)
	}
	// The surviving row is the LATEST run's, not the one it replaced.
	if got := snap.Ended[0].EndedAgoMs; got > time.Minute.Milliseconds() {
		t.Errorf("EndedAgoMs = %d; the row kept is the older run's, not the one that just ended", got)
	}
}

// --- cluster aggregation (review finding 6) --------------------------------

// One broadcast, two pods (R17's origin/edge cascade), reported under the SAME
// obfuscated key because the fleet shares one statsKey. The scraper answers
// pods concurrently and appends in completion order, so if broadcast-level
// facts are last-writer-wins the whole card — role, counts, rule outcomes —
// flaps at scrape cadence depending on which pod was quicker.
// `gen` scales the cumulative counters, so feeding gen 1 then gen 2 makes each
// window's delta exactly the per-gen figure — the shape the live path reads.
func clusterObs(originFirst bool, gen uint64) []relayscrape.Observation {
	originSub := relayscrape.Subscriber{SessionID: "aa11aa11aa11aa11aa11aa11", Dropped: 2 * gen}
	edgeSub1 := relayscrape.Subscriber{SessionID: "bb22bb22bb22bb22bb22bb22"}
	edgeSub2 := relayscrape.Subscriber{SessionID: "cc33cc33cc33cc33cc33cc33"}
	origin := relayscrape.Broadcast{
		PublisherActive: true, Role: "origin", Subscribers: 2, EdgeSessions: 1,
		ViewersGlobal: 3, FramesRelayed: 1200 * gen, IngressFramesLost: 4 * gen,
		DatagramsDropped: 10 * gen,
		SubscriberDetails: []relayscrape.Subscriber{
			originSub, {Key: "edge", Internal: true},
		},
	}
	edge := relayscrape.Broadcast{
		PublisherActive: true, Role: "edge", Subscribers: 2,
		FramesRelayed: 1180 * gen, DatagramsDropped: 5 * gen,
		SubscriberDetails: []relayscrape.Subscriber{edgeSub1, edgeSub2},
	}
	a := []relayscrape.Observation{
		{Kind: "broadcast", Pod: "pod-a", Role: "origin", BroadcastKey: "1a2b3c4d5e6f", Broadcast: &origin},
		{Kind: "subscriber", Pod: "pod-a", Role: "origin", BroadcastKey: "1a2b3c4d5e6f", SessionID: originSub.SessionID, Subscriber: &originSub},
	}
	b := []relayscrape.Observation{
		{Kind: "broadcast", Pod: "pod-b", Role: "edge", BroadcastKey: "1a2b3c4d5e6f", Broadcast: &edge},
		{Kind: "subscriber", Pod: "pod-b", Role: "edge", BroadcastKey: "1a2b3c4d5e6f", SessionID: edgeSub1.SessionID, Subscriber: &edgeSub1},
		{Kind: "subscriber", Pod: "pod-b", Role: "edge", BroadcastKey: "1a2b3c4d5e6f", SessionID: edgeSub2.SessionID, Subscriber: &edgeSub2},
	}
	if originFirst {
		return append(a, b...)
	}
	return append(b, a...)
}

func TestClusterFactsDoNotDependOnPodAnswerOrder(t *testing.T) {
	render := func(originFirst bool) Snapshot {
		p, c := newProj()
		p.ObserveRelay(round(clusterObs(originFirst, 1)))
		c.add(5 * time.Second)
		p.ObserveRelay(round(clusterObs(originFirst, 2)))
		return p.Snapshot()
	}
	a, err := json.Marshal(render(true))
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(render(false))
	if err != nil {
		t.Fatal(err)
	}
	if string(a) != string(b) {
		t.Errorf("the card depends on which pod answered last\norigin first: %s\nedge first:   %s", a, b)
	}
}

func TestFleetSubscriberTotalSumsRealViewersAcrossPods(t *testing.T) {
	p, c := newProj()
	p.ObserveRelay(round(clusterObs(true, 1)))
	c.add(5 * time.Second)
	p.ObserveRelay(round(clusterObs(true, 2)))
	snap := p.Snapshot()
	if len(snap.Live) != 1 {
		t.Fatalf("live broadcasts = %d, want 1 — both pods carry ONE broadcast", len(snap.Live))
	}
	bv := snap.Live[0]
	// One real viewer on the origin plus two on the edge. The origin's own
	// internal edge session is plumbing and must never be counted as audience.
	if got := bv.Metrics["subscribersFleetTotal"]; got != 3 {
		t.Errorf("subscribersFleetTotal = %v, want 3 (one pod's count is not a fleet total)", got)
	}
	// R18 already computes the authoritative audience count at the origin.
	if got := bv.Metrics["viewersGlobal"]; got != 3 {
		t.Errorf("viewersGlobal = %v, want the origin's aggregate 3", got)
	}
	// Ingress is measured on the publisher's leg, which only the origin has.
	if got := bv.Metrics["ingressFramesLost"]; got != 4 {
		t.Errorf("ingressFramesLost = %v, want the origin's 4", got)
	}
	// Egress is per pod, so it adds up.
	if got := bv.Metrics["datagramsDropped"]; got != 15 {
		t.Errorf("datagramsDropped = %v, want 15 (10 + 5 across pods)", got)
	}
	if bv.Role != "origin" || bv.Pod != "pod-a" {
		t.Errorf("card reports role %q on pod %q; the origin is the broadcast's home", bv.Role, bv.Pod)
	}
}

// originOnly is clusterObs after the edge stopped carrying the broadcast: a
// re-home, or an edge that drained. Only the origin's answers remain.
func originOnly(gen uint64) []relayscrape.Observation {
	return clusterObs(true, gen)[:2]
}

// BUGS.md (2026-11-05): a pod that stopped carrying the broadcast kept adding
// its last scrape's subscribers and drop delta until the broadcast ended.
func TestAPodThatStopsCarryingTheBroadcastStopsCounting(t *testing.T) {
	p, c := newProj()
	p.ObserveRelay(round(clusterObs(true, 1)))
	c.add(5 * time.Second)
	p.ObserveRelay(round(clusterObs(true, 2)))
	c.add(5 * time.Second)
	// Every pod answered and only the origin listed the broadcast: the edge
	// does not hold it any more.
	p.ObserveRelay(round(originOnly(3)))
	bv := p.Snapshot().Live[0]
	if got := bv.Metrics["subscribers"]; got != 1 {
		t.Errorf("subscribers = %v, want 1 — the edge's two viewers left with the edge", got)
	}
	if got := bv.Metrics["subscribersFleetTotal"]; got != 1 {
		t.Errorf("subscribersFleetTotal = %v, want 1", got)
	}
	if got := bv.Metrics["datagramsDropped"]; got != 10 {
		t.Errorf("datagramsDropped = %v, want the origin's 10 alone", got)
	}
}

// A partial round proves nothing about the pod that did not answer, so its
// view is kept — but only up to the relay staleness bound.
func TestAnUnansweringPodsViewAgesOutAtTheStalenessBound(t *testing.T) {
	p, c := newProj()
	p.ObserveRelay(round(clusterObs(true, 1)))
	c.add(5 * time.Second)
	p.ObserveRelay(round(clusterObs(true, 2)))
	partial := func(gen uint64) relayscrape.Round {
		return relayscrape.Round{Observations: originOnly(gen), Pods: 2, PodsAnswered: 1}
	}
	c.add(5 * time.Second)
	p.ObserveRelay(partial(3))
	if got := p.Snapshot().Live[0].Metrics["subscribers"]; got != 3 {
		t.Errorf("subscribers = %v after one partial round, want 3 — the edge may just be slow", got)
	}
	gen := uint64(4)
	for elapsed := 5 * time.Second; elapsed <= RelayStaleAfter; elapsed += 5 * time.Second {
		c.add(5 * time.Second)
		p.ObserveRelay(partial(gen))
		gen++
	}
	if got := p.Snapshot().Live[0].Metrics["subscribers"]; got != 1 {
		t.Errorf("subscribers = %v once the edge's view is older than RelayStaleAfter, want 1", got)
	}
}

// projectionSink feeds a real Scraper's rounds into a Projection, so the live
// path is exercised the way the service wires it rather than from rounds a
// test built by hand.
type projectionSink struct{ p *Projection }

func (projectionSink) StoreRelay(string, string, [][]byte) error { return nil }
func (s projectionSink) ObserveRelay(r relayscrape.Round)        { s.p.ObserveRelay(r) }

// Two scrape rounds over an origin whose counters advance between them must
// give the card a window: a non-zero framesRelayed and a rate. A round that
// carries a pod's broadcast record twice rotates its previous counters onto
// themselves, and every windowed relay fact reads zero.
func TestScrapedRoundsYieldWindowedRelayFacts(t *testing.T) {
	var gen atomic.Uint64
	gen.Store(1)
	pod := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		g := gen.Load()
		fmt.Fprintf(w, `{"totals":{},"broadcasts":{"1a2b3c4d5e6f":{
		  "publisherActive":true,"role":"origin","subscribers":1,
		  "framesRelayed":%d,"ingressFramesLost":%d,
		  "subscriberDetails":[{"key":"aa","sessionId":"111111111111111111111111","dropped":%d}]}}}`,
			300*g, 3*g, 2*g)
	}))
	t.Cleanup(pod.Close)

	p, c := newProj()
	s, err := relayscrape.New(relayscrape.Options{
		Resolve: relayscrape.StaticResolver([]string{strings.TrimPrefix(pod.URL, "http://")}),
		Sink:    projectionSink{p},
	})
	if err != nil {
		t.Fatal(err)
	}
	s.ScrapeOnce(t.Context())
	c.add(5 * time.Second)
	gen.Store(2)
	s.ScrapeOnce(t.Context())

	snap := p.Snapshot()
	if len(snap.Live) != 1 {
		t.Fatalf("live broadcasts = %d, want 1", len(snap.Live))
	}
	m := snap.Live[0].Metrics
	if got := m["framesRelayed"]; got != 300 {
		t.Errorf("framesRelayed = %v, want this window's 300", got)
	}
	if got, ok := m["framesRelayedPerSec"]; !ok || got != 60 {
		t.Errorf("framesRelayedPerSec = %v (present %v), want 300 frames / 5 s = 60", got, ok)
	}
	if got := m["ingressFramesLost"]; got != 3 {
		t.Errorf("ingressFramesLost = %v, want this window's 3", got)
	}
	if findSession(snap, "111111111111111111111111") == nil {
		t.Error("the scraped viewer is missing from the card")
	}
}

// --- windowed evaluation (review finding 4) --------------------------------
//
// /statusz counters are cumulative and the playbook's counter rules are
// written for a session rollup, where the total IS the session. Fed lifetime
// totals, the same rules can only ratchet — and hysteresis can never clear a
// number that never comes down.

// twoPodlessRounds feeds `n` rounds for one viewer whose relay counters are
// whatever `at` returns for that round.
func feedRounds(p *Projection, c *clock, n int, at func(i int) relayscrape.Subscriber) {
	for i := range n {
		if i > 0 {
			c.add(5 * time.Second)
		}
		p.ObserveRelay(relayRound(at(i)))
		p.Snapshot()
	}
}

func TestASingleCounterEventDoesNotMarkAViewerBadForever(t *testing.T) {
	p, c := newProj()
	// One carrier overflow burst early on, then a clean stream for minutes.
	feedRounds(p, c, 12, func(i int) relayscrape.Subscriber {
		var overflow uint64
		if i >= 2 {
			overflow = 20 // happened once, at round 2, and never again
		}
		return relayscrape.Subscriber{SessionID: "d0d0d0d0d0d0d0d0d0d0d0d0", CarrierQueueOverflow: overflow}
	})

	v := findSession(p.Snapshot(), "d0d0d0d0d0d0d0d0d0d0d0d0")
	if v == nil {
		t.Fatal("session missing")
	}
	for _, f := range v.Findings {
		if f.ID == "carrier-queue-overflow" {
			t.Errorf("a single overflow event at round 2 is still accusing the viewer %d rounds later", 12)
		}
	}
	if v.Severity == rules.SeverityBad {
		t.Error("severity is still bad long after the event that caused it stopped happening")
	}
}

func TestAnOngoingCounterEventStillFires(t *testing.T) {
	p, c := newProj()
	// The delta must not simply disable the rule: overflow every round.
	feedRounds(p, c, 6, func(i int) relayscrape.Subscriber {
		return relayscrape.Subscriber{
			SessionID: "d1d1d1d1d1d1d1d1d1d1d1d1", CarrierQueueOverflow: uint64(10 * i),
		}
	})

	v := findSession(p.Snapshot(), "d1d1d1d1d1d1d1d1d1d1d1d1")
	found := false
	for _, f := range v.Findings {
		if f.ID == "carrier-queue-overflow" {
			found = true
		}
	}
	if !found {
		t.Error("a viewer overflowing every single window is not being reported")
	}
}

func TestTheFirstObservationReportsNoCounterFacts(t *testing.T) {
	p, _ := newProj()
	// A session already three hours old when telemetry first sees it: its
	// lifetime totals say nothing about now, so they must not be presented as
	// if they did. `unavailable` is the honest state for one scrape interval.
	p.ObserveRelay(relayRound(relayscrape.Subscriber{
		SessionID: "d2d2d2d2d2d2d2d2d2d2d2d2", CarrierQueueOverflow: 9000, Dropped: 100000,
	}))
	v := findSession(p.Snapshot(), "d2d2d2d2d2d2d2d2d2d2d2d2")
	for _, f := range v.Findings {
		if f.ID == "carrier-queue-overflow" {
			t.Error("a lifetime total was read as if it had happened in the last five seconds")
		}
	}
}

func TestACounterGoingBackwardsIsNotNegativeTraffic(t *testing.T) {
	p, c := newProj()
	// A relay restart (or a re-created hub) resets the counters. The window is
	// void; it must not produce a negative delta or a spurious clean bill.
	feedRounds(p, c, 3, func(i int) relayscrape.Subscriber {
		return relayscrape.Subscriber{SessionID: "d3d3d3d3d3d3d3d3d3d3d3d3", Dropped: uint64(1000 * (i + 1))}
	})
	c.add(5 * time.Second)
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "d3d3d3d3d3d3d3d3d3d3d3d3", Dropped: 0}))
	if got, ok := relayFact(p, "d3d3d3d3d3d3d3d3d3d3d3d3", "subscriberDropped"); ok && got < 0 {
		t.Errorf("subscriberDropped = %v after a counter reset", got)
	}

	// And the window after the reset measures from the new baseline.
	c.add(5 * time.Second)
	p.ObserveRelay(relayRound(relayscrape.Subscriber{SessionID: "d3d3d3d3d3d3d3d3d3d3d3d3", Dropped: 7}))
	if got, _ := relayFact(p, "d3d3d3d3d3d3d3d3d3d3d3d3", "subscriberDropped"); got != 7 {
		t.Errorf("subscriberDropped = %v after the reset, want the 7 measured since", got)
	}
}

// relayFact reads a session's relay-side fact directly. Relay facts are inputs
// to the rules rather than row metrics, so there is no rendered surface to
// assert delta arithmetic against.
func relayFact(p *Projection, sessionID, name string) (float64, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, b := range p.bcasts {
		if s, ok := b.sessions[sessionID]; ok {
			v, ok := s.relayFacts[name]
			return v, ok
		}
	}
	return 0, false
}

// --- producer coverage (review finding 5) ----------------------------------

// What this producer emits must be exactly its share of the inventory a rule
// is allowed to require. Both directions matter: a fact emitted but unlisted
// weakens the guard, and a fact listed but never emitted is precisely what
// playbook row 10 was — a rule that reads `unavailable` forever because its
// input does not exist.
func TestLiveEmitsExactlyItsShareOfTheInventory(t *testing.T) {
	p, c := newProj()
	full := relayscrape.Subscriber{
		SessionID: "e0e0e0e0e0e0e0e0e0e0e0e0", QueueDepth: 3, Dropped: 5, SendErrors: 1,
		KeyframesSent: 9, KeyframesDropped: 2, Reliable: true, CarrierStreams: 4,
		CarrierRecords: 100, CarrierRecordsDropped: 3, CarrierQueueOverflow: 1,
		DVR: true, DVRBufferMs: 2000, DVRLagMs: 900, DVRGopSeq: 12, DVRResyncs: 1,
		// R87 (docs/91 §4): the connection's QUIC path.
		PathSRTTMs: 36, PathMinRTTMs: 33, PathBytesSent: 9_000_000, PathPacketsSent: 7600, PathPacketsLost: 84,
	}
	// Bools are listed by hand: liveNumericFields cannot carry them, and the
	// emitter reads each one explicitly.
	stats := map[string]any{"isHardwareAccelerated": true, "documentHidden": true, "dvrIdle": false}
	for _, f := range liveNumericFields {
		stats[f] = 1.0
	}
	for _, f := range liveTextFields {
		stats[f] = "x"
	}
	stats["audioBuffer"] = map[string]any{"overflowDrops": 1.0, "gapsConcealed": 2.0}
	// R29 finding 3: the receive-buffer verdict is nested, like audioBuffer.
	stats["datagramBuffer"] = map[string]any{
		"defaultDepth": 1.0, "effective": 256.0, "governsDrops": false, "property": "incomingHighWaterMark"}

	// Two rounds, so every counter has a window and every delta fact exists.
	for i := range 2 {
		if i > 0 {
			c.add(5 * time.Second)
			full.Dropped += 3
			full.CarrierQueueOverflow++
			full.PathPacketsSent += 5000
			full.PathPacketsLost += 50
		}
		// The native broadcaster's cumulative QUIC counters (docs/75 D8).
		stats["uplinkPacketsSent"] = float64(1000 * (i + 1))
		stats["uplinkPacketsLost"] = float64(i)
		b := batch("e0e0e0e0e0e0e0e0e0e0e0e0", "viewer", stats)
		// The D16 facts need a window with a baseline to dip FROM, which a
		// single all-ones sample cannot provide. This is the maximal-fixture
		// half of the two-sided contract: a fact the inventory claims must be
		// producible from *some* real input, and a dip is that input.
		//
		// The maximal sample stays LAST, because it is the one the
		// instantaneous gauges are read from.
		b.Samples = append(dippingSamples(), ingest.Sample{TMs: 24000, Stats: stats})
		// R87 (docs/91 SG3): a deep-buffer session going from width 1 to 2
		// mid-batch, so every goodput fact has a span to stand on.
		var conns [2]float64
		for j := range 12 {
			width := 1 + j/6
			if j > 0 {
				for k := range width {
					conns[k] += 750_000
				}
			}
			st := b.Samples[j].Stats
			st["dvrStripeWidth"] = float64(width)
			st["dvrLiveRateBps"] = 3_000_000.0
			st["dvrGoodputBps"] = 2_900_000.0
			st["videoBytesReceived"] = conns[0] + conns[1]
			arr := make([]any, width)
			for k := range width {
				arr[k] = conns[k]
			}
			st["connectionBytesReceived"] = arr
		}
		p.ObserveClient(b, "Chrome 152", "Windows", "0.33.2")
		obs := relayObs(full)
		obs[0].Broadcast.IngressDatagramBytes = uint64(4_000_000 * (i + 1))
		obs[0].Broadcast.KeyframeBytesIn = uint64(2_000_000 * (i + 1))
		p.ObserveRelay(round(obs))
	}
	// R93: the call sessions' share — a participant, a call camera, a face.
	observeCallSessions(p)

	emitted := map[string]bool{}
	p.mu.Lock()
	for _, b := range p.bcasts {
		for _, n := range b.factsLocked().Names() {
			emitted[n] = true
		}
		for _, s := range b.sessions {
			for _, n := range s.facts(s.view).Names() {
				emitted[n] = true
			}
		}
	}
	p.mu.Unlock()

	want := rules.ProducedBy("live")
	for n := range emitted {
		if !want[n] {
			t.Errorf("live emits %q, which rules.ProducibleFacts does not list", n)
		}
	}
	for n := range want {
		if !emitted[n] {
			t.Errorf("rules.ProducibleFacts claims live emits %q, but a maximal round produced no such fact", n)
		}
	}
}

// --- D16: dip episodes over the rolling window ------------------------------

// The live projection used to fold ONLY the last sample of each batch, which
// at a 2 s report interval and a 10 s flush discarded four of every five
// samples. An intermittent collapse could therefore happen in full view of a
// dashboard watching the stream and never register.
func TestLiveFoldsEverySampleNotOnlyTheLast(t *testing.T) {
	c := &clock{t: time.Date(2026, 7, 27, 9, 0, 0, 0, time.UTC)}
	p := New(c.now)

	b := batch("d1d1d1d1d1d1d1d1d1d1d1d1", "viewer", healthyViewer())
	// The dip is in the middle; the batch's LAST sample is healthy.
	b.Samples = dippingSamples()
	p.ObserveClient(b, "Chrome 152", "Windows", "0.33.2")

	snap := p.Snapshot()
	var view *SessionView
	for i := range snap.Live {
		for j := range snap.Live[i].Sessions {
			if snap.Live[i].Sessions[j].Role == "viewer" {
				view = &snap.Live[i].Sessions[j]
			}
		}
	}
	if view == nil {
		t.Fatal("no viewer session in the snapshot")
	}
	if got := view.Metrics["fpsDipEpisodes"]; got != 1 {
		t.Errorf("fpsDipEpisodes = %v, want 1 — the dip was in the batch but not in its last sample", got)
	}
	if got := view.Metrics["fpsDipWorstFps"]; got != 2 {
		t.Errorf("fpsDipWorstFps = %v, want 2", got)
	}
	var found bool
	for _, f := range view.Findings {
		if f.ID == "intermittent-fps-dips" {
			found = true
		}
	}
	if !found {
		t.Errorf("no intermittent-fps-dips finding on a stuttering viewer; verdict=%q", view.Verdict)
	}
}

// An episode is DURABLE within its window, which is the property that lets it
// survive EscalateSamples. An instantaneous fact could never hold for two
// consecutive evaluations, which is why hysteresis suppressed exactly the
// problems it should have surfaced.
func TestDipSeverityEscalatesThroughHysteresis(t *testing.T) {
	c := &clock{t: time.Date(2026, 7, 27, 9, 0, 0, 0, time.UTC)}
	p := New(c.now)

	b := batch("d2d2d2d2d2d2d2d2d2d2d2d2", "viewer", healthyViewer())
	b.Samples = dippingSamples()
	p.ObserveClient(b, "Chrome 152", "Windows", "0.33.2")

	// Two evaluations, as EscalateSamples requires. The dip stays in the
	// window across both without any new bad sample arriving.
	var sev rules.Severity
	for range 2 {
		c.add(time.Second)
		snap := p.Snapshot()
		for _, bc := range snap.Live {
			for _, s := range bc.Sessions {
				if s.Role == "viewer" {
					sev = s.Severity
				}
			}
		}
	}
	if sev == rules.SeverityOK {
		t.Errorf("severity stayed %q — the episode did not survive hysteresis", sev)
	}
}

// The window is bounded: this is the one place the live projection keeps
// history, and a thousand-viewer fleet must not grow with session length.
func TestDipWindowIsBounded(t *testing.T) {
	c := &clock{t: time.Date(2026, 7, 27, 9, 0, 0, 0, time.UTC)}
	p := New(c.now)

	for range 20 {
		b := batch("d3d3d3d3d3d3d3d3d3d3d3d3", "viewer", healthyViewer())
		b.Samples = dippingSamples()
		p.ObserveClient(b, "Chrome 152", "Windows", "0.33.2")
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, bc := range p.bcasts {
		for _, s := range bc.sessions {
			if n := len(s.dipWindow); n > DipWindowSamples {
				t.Errorf("dip window holds %d samples, cap is %d", n, DipWindowSamples)
			}
		}
	}
}

// R77 (docs/78 D8): in the live view a PoP's observations feed only the
// sessions it served. The broadcast's viewer count and pod come from home;
// a PoP viewer is marked with its issuer, gets its own relay facts and its
// own peers, and none of home's broadcast-level facts.
func TestPopObservationsFeedOnlyTheirSessions(t *testing.T) {
	p, _ := newProj()
	const issuer = "a1b2c3"
	homeSub := relayscrape.Subscriber{SessionID: "000000000000000000000001", Dropped: 50}
	obs := relayObs(homeSub)
	popBC := relayscrape.Broadcast{PublisherActive: true, Role: "origin", Subscribers: 3, FramesRelayed: 20000}
	obs = append(obs, relayscrape.Observation{
		Kind: "broadcast", Pod: "pop:" + issuer, Role: "pop-origin",
		BroadcastKey: "1a2b3c4d5e6f", Broadcast: &popBC,
	})
	popSub := relayscrape.Subscriber{SessionID: "80aaaaaaaaaaaaaaaaaaaaaa", Dropped: 1}
	obs = append(obs, relayscrape.Observation{
		Kind: "subscriber", Pod: "pop:" + issuer, Role: "pop-origin",
		BroadcastKey: "1a2b3c4d5e6f", SessionID: popSub.SessionID, Subscriber: &popSub,
	})
	p.ObserveRelay(round(obs))
	popSub.Dropped = 4
	homeSub.Dropped = 90
	obs2 := relayObs(homeSub)
	obs2 = append(obs2, obs[len(obs)-2], relayscrape.Observation{
		Kind: "subscriber", Pod: "pop:" + issuer, Role: "pop-origin",
		BroadcastKey: "1a2b3c4d5e6f", SessionID: popSub.SessionID, Subscriber: &popSub,
	})
	p.ObserveRelay(round(obs2))

	snap := p.Snapshot()
	if len(snap.Live) != 1 || snap.Live[0].Pod != "pod-a" {
		t.Fatalf("broadcast pod = %+v, want home's pod-a only", snap.Live)
	}
	v := findSession(snap, popSub.SessionID)
	if v == nil || v.Issuer != issuer {
		t.Fatalf("PoP viewer = %+v, want issuer %s", v, issuer)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.bcasts["1a2b3c4d5e6f"].sessions[popSub.SessionID]
	if s.relayFacts["subscriberDropped"] != 3 || s.relayFacts["peerMedianDropped"] != 3 {
		t.Errorf("PoP viewer's relay facts %v, want its own delta 3 and its own peer median", s.relayFacts)
	}
	if _, ok := s.relayFacts["ingressLossRatio"]; ok {
		t.Error("a PoP viewer got home's broadcast-level ingress loss")
	}
	h := p.bcasts["1a2b3c4d5e6f"].sessions[homeSub.SessionID]
	if h.relayFacts["peerMedianDropped"] != 40 {
		t.Errorf("home viewer's peer median %v, want home's own 40", h.relayFacts["peerMedianDropped"])
	}
}
