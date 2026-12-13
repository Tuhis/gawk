package rollup

import (
	"reflect"
	"testing"
)

// R93 (docs/97 D13): the call facts the three call rules read, folded the way
// the live projection does (batch by batch) and the read API does (once).

func TestCallFactsParticipantSumsVoiceDeltas(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(
		map[string]any{"heardMs": 900.0, "concealedMs": 100.0, "latePackets": 2.0},
		map[string]any{"heardMs": 1000.0, "stallMs": 40.0},
	), nil)
	// A second batch adds to the first.
	c.Fold(samplesOf(
		// A negative delta is a client fault and must not cancel real
		// concealment.
		map[string]any{"heardMs": 500.0, "concealedMs": -50.0},
	), nil)
	got := c.Facts("participant", "")
	want := map[string]float64{
		"voiceHeardMs": 2400, "voiceConcealedMs": 100, "voiceLatePackets": 2, "voiceStallMs": 40,
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("participant facts = %v, want %v", got, want)
	}
}

// A participant that never reported voice has no voice facts: absent, never
// zeros, so a rule cannot read silence as a perfect call.
func TestCallFactsAreAbsentWhenNothingWasMeasured(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(map[string]any{"receivedFps": 30.0}), nil)
	if got := c.Facts("participant", ""); got != nil {
		t.Errorf("participant without voice fields = %v, want nil", got)
	}
	var empty CallFacts
	for _, tc := range []struct{ role, media string }{
		{"broadcaster", "camera"}, {"viewer", "camera"}, {"participant", ""},
	} {
		if got := empty.Facts(tc.role, tc.media); got != nil {
			t.Errorf("unfed %s/%s facts = %v, want nil", tc.role, tc.media, got)
		}
	}
}

// Stream sessions carry no call facts whatever they reported.
func TestStreamSessionsHaveNoCallFacts(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(map[string]any{"heardMs": 10.0, "receivedFps": 30.0, "decodedFps": 30.0}),
		[]Event{{Kind: CameraCodecSwapEvent, Detail: "avc1->vp09"}})
	for _, role := range []string{"viewer", "broadcaster"} {
		for _, media := range []string{"", "screen"} {
			if got := c.Facts(role, media); got != nil {
				t.Errorf("%s/%q facts = %v, want nil", role, media, got)
			}
		}
	}
}

func TestCallFactsCameraPublisherCountsSwaps(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(map[string]any{"encodedFps": 30.0}), nil)
	// Present once the session reported anything, zero when it never swapped.
	if got := c.Facts("broadcaster", "camera"); !reflect.DeepEqual(got, map[string]float64{"cameraCodecSwaps": 0}) {
		t.Errorf("before any swap = %v", got)
	}
	c.Fold(nil, []Event{
		{Kind: CameraCodecSwapEvent, Detail: "avc1->vp09"},
		{Kind: "reconnect"},
		{Kind: CameraCodecSwapEvent},
	})
	if got := c.Facts("broadcaster", "camera"); !reflect.DeepEqual(got, map[string]float64{"cameraCodecSwaps": 2}) {
		t.Errorf("after two swaps across batches = %v", got)
	}
}

// The face's decoded rate is read only over LIVE samples (receivedFps > 0 with
// a decodedFps), and its median is nearest-rank.
func TestCallFactsFaceMedianOverLiveSamplesOnly(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(
		map[string]any{"receivedFps": 30.0, "decodedFps": 10.0},
		map[string]any{"receivedFps": 0.0, "decodedFps": 0.0}, // not live
		map[string]any{"decodedFps": 1.0},                     // no receive rate
		map[string]any{"receivedFps": 30.0},                   // no decoded rate
		map[string]any{"receivedFps": 30.0, "decodedFps": 30.0},
		map[string]any{"receivedFps": 30.0, "decodedFps": 20.0},
	), nil)
	got := c.Facts("viewer", "camera")
	want := map[string]float64{"faceLiveSamples": 3, "faceDecodedFpsMedian": 20}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("face facts = %v, want %v", got, want)
	}
	// A face that reported but was never live has a count and no median.
	var idle CallFacts
	idle.Fold(samplesOf(map[string]any{"receivedFps": 0.0}), nil)
	if got := idle.Facts("viewer", "camera"); !reflect.DeepEqual(got, map[string]float64{"faceLiveSamples": 0}) {
		t.Errorf("idle face facts = %v", got)
	}
}

// The live projection bounds the window to the newest MaxLive samples, so it
// does not grow with session length; a stored read (MaxLive 0) keeps all.
func TestCallFactsMaxLiveKeepsTheNewestSamples(t *testing.T) {
	live := CallFacts{MaxLive: 3}
	var stored CallFacts
	for batch := 0; batch < 3; batch++ {
		var stats []map[string]any
		for i := 0; i < 2; i++ {
			stats = append(stats, map[string]any{"receivedFps": 30.0, "decodedFps": float64(batch*2 + i + 1)})
		}
		live.Fold(samplesOf(stats...), nil)
		stored.Fold(samplesOf(stats...), nil)
	}
	// decoded rates 1..6; the newest three are 4, 5, 6.
	if got := live.Facts("viewer", "camera"); got["faceLiveSamples"] != 3 || got["faceDecodedFpsMedian"] != 5 {
		t.Errorf("bounded facts = %v, want 3 samples, median 5", got)
	}
	if got := stored.Facts("viewer", "camera"); got["faceLiveSamples"] != 6 || got["faceDecodedFpsMedian"] != 3 {
		t.Errorf("unbounded facts = %v, want 6 samples, median 3", got)
	}
}

// Every name Facts can return is listed, so a producer refreshing them can
// clear stale ones.
func TestCallFactNamesCoverEveryFact(t *testing.T) {
	var c CallFacts
	c.Fold(samplesOf(
		map[string]any{"heardMs": 1.0, "concealedMs": 1.0, "stallMs": 1.0, "latePackets": 1.0, "receivedFps": 30.0, "decodedFps": 30.0},
	), []Event{{Kind: CameraCodecSwapEvent}})
	listed := map[string]bool{}
	for _, n := range CallFactNames {
		listed[n] = true
	}
	seen := map[string]bool{}
	for _, rm := range [][2]string{{"participant", ""}, {"broadcaster", "camera"}, {"viewer", "camera"}} {
		for name := range c.Facts(rm[0], rm[1]) {
			seen[name] = true
			if !listed[name] {
				t.Errorf("Facts returned %q, which CallFactNames omits", name)
			}
		}
	}
	if len(seen) != len(CallFactNames) {
		t.Errorf("Facts produced %d distinct names, CallFactNames lists %d", len(seen), len(CallFactNames))
	}
}

// Field lists are copies: a caller must not be able to change what the rollup
// summarizes.
func TestFieldListsAreCopiesAndUnknownRolesReadAsViewer(t *testing.T) {
	for _, get := range []func(string) []string{CounterFields, SeriesFields, ConfigFields} {
		for _, role := range []string{"viewer", "broadcaster", "participant"} {
			a := get(role)
			if len(a) == 0 {
				continue
			}
			orig := a[0]
			a[0] = "tampered"
			if b := get(role); b[0] != orig {
				t.Fatalf("mutating a returned list changed the package's list for %s", role)
			}
		}
		if !reflect.DeepEqual(get("something-new"), get("viewer")) {
			t.Error("an unknown role does not read as a viewer")
		}
	}
	if len(CounterFields("participant")) != 0 {
		t.Error("a participant has stream counters")
	}
	if len(SeriesFields("broadcaster")) == 0 || len(ConfigFields("viewer")) == 0 {
		t.Error("an empty field list for a stream role")
	}
}

func TestLatencySeriesNamesTheBoundedSeries(t *testing.T) {
	for _, n := range []string{"capToRenderMs", "liveEdgeDriftMs"} {
		if !LatencySeries(n) {
			t.Errorf("%s is not bounded", n)
		}
	}
	if LatencySeries("receivedFps") {
		t.Error("receivedFps reads as a latency series")
	}
}

// A frame gap past the threshold is a stall; consecutive stalled samples are
// ONE episode measured by its peak, and a session ending mid-stall still had
// one.
func TestStallsCountEpisodesNotSamples(t *testing.T) {
	r := Compute(Input{SessionID: "s", Role: "viewer", Samples: samplesOf(
		map[string]any{"timeSinceLastFrameMs": 30.0},
		map[string]any{"timeSinceLastFrameMs": 1500.0},
		map[string]any{"timeSinceLastFrameMs": 4000.0},
		map[string]any{"receivedFps": 0.0}, // no reading: does not end the stall
		map[string]any{"timeSinceLastFrameMs": 2500.0},
		map[string]any{"timeSinceLastFrameMs": 20.0},
		map[string]any{"timeSinceLastFrameMs": StallThresholdMs},
		map[string]any{"timeSinceLastFrameMs": 1200.0},
	)})
	if r.Stalls != 2 || r.LongestStallMs != 4000 || r.TotalStallMs != 4000+1200 {
		t.Errorf("stalls = %d, longest %v, total %v; want 2, 4000, 5200", r.Stalls, r.LongestStallMs, r.TotalStallMs)
	}
}

func TestCloseCodesAreExtractedOnceEachAndSorted(t *testing.T) {
	r := Compute(Input{SessionID: "s", Role: "viewer", Events: []Event{
		{Kind: "reconnect", Detail: "attempt 1 close 4002: draining"},
		{Kind: "reconnect", Detail: "attempt 2 close 4002: draining"},
		{Kind: "ended", Detail: "close 4000"},
		{Kind: "error", Detail: "close : no code"},
		{Kind: "error", Detail: "socket closed"},
		{Kind: "error", Detail: "close x1"},
	}})
	if want := []string{"4000", "4002"}; !reflect.DeepEqual(r.CloseCodes, want) {
		t.Errorf("close codes = %v, want %v", r.CloseCodes, want)
	}
	if r.Reconnects != 2 {
		t.Errorf("reconnects = %d, want 2", r.Reconnects)
	}
}
