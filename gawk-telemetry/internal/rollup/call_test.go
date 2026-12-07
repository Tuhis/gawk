package rollup

import (
	"math"
	"testing"
)

func samplesOf(stats ...map[string]any) []Sample {
	out := make([]Sample, len(stats))
	for i, s := range stats {
		out[i] = Sample{TMs: float64(i) * 1000, Stats: s}
	}
	return out
}

// R93 (docs/97 §5.3): a call session's voice deltas are SUMMED into Voice,
// its gauges summarized, and it has no frame-rate series, no episodes and no
// stream counters.
func TestParticipantRowSumsVoice(t *testing.T) {
	var stats []map[string]any
	for range 10 {
		stats = append(stats, map[string]any{
			"voice": "mic", "speakers": 2.0, "heardMs": 980.0, "concealedMs": 20.0,
			"stallMs": 1.0, "latePackets": 2.0, "bufferedMsMax": 64.0, "facesShown": 2.0,
		})
	}
	r := Compute(Input{Role: "participant", Media: "call", StartedAtMs: 1, EndedAtMs: 10_001, Samples: samplesOf(stats...)})
	if r.Media != "call" {
		t.Errorf("media = %q", r.Media)
	}
	v := r.Voice
	if v == nil {
		t.Fatal("no voice summary")
	}
	if v.HeardMs != 9800 || v.ConcealedMs != 200 || v.StallMs != 10 || v.LatePackets != 20 || v.Samples != 10 {
		t.Errorf("voice = %+v", v)
	}
	if v.ConcealedPct == nil || math.Abs(*v.ConcealedPct-2) > 1e-9 {
		t.Errorf("concealedPct = %v, want 2", v.ConcealedPct)
	}
	if r.Series["bufferedMsMax"] == nil || r.Series["speakers"] == nil {
		t.Errorf("series = %v", r.Series)
	}
	if r.Series["heardMs"] != nil {
		t.Error("a voice delta was summarized as a gauge")
	}
	if r.Episodes != nil || r.Counters != nil {
		t.Errorf("episodes/counters = %v/%v; a call session has neither", r.Episodes, r.Counters)
	}
	if r.Config["voice"] != "mic" {
		t.Errorf("config = %v", r.Config)
	}
}

// Absent, never a guess: a participant that reported no voice field has no
// Voice, and one that played no voice at all has no percentage.
func TestParticipantVoiceIsAbsentWhenUnmeasured(t *testing.T) {
	r := Compute(Input{Role: "participant", Samples: samplesOf(map[string]any{"facesShown": 1.0})})
	if r.Voice != nil {
		t.Errorf("voice = %+v, want absent", r.Voice)
	}
	r = Compute(Input{Role: "participant", Samples: samplesOf(map[string]any{"heardMs": 0.0, "concealedMs": 0.0})})
	if r.Voice == nil || r.Voice.ConcealedPct != nil {
		t.Errorf("voice = %+v, want present with no percentage", r.Voice)
	}
	if Compute(Input{Role: "viewer", Samples: samplesOf(map[string]any{"heardMs": 10.0})}).Voice != nil {
		t.Error("a viewer row has a voice summary")
	}
}

// docs/97 §5.4: a call camera's row has its resolution, codec, swap count and
// the swaps named; a face's row has its decoded rate and dropped frames.
func TestCameraAndFaceRows(t *testing.T) {
	cam := Compute(Input{Role: "broadcaster", Media: "camera",
		Samples: samplesOf(
			map[string]any{"codec": "avc1", "sentFps": 30.0, "encodeLatencyMs": 9.0, "width": 640.0, "height": 360.0, "swaps": 0.0},
			map[string]any{"codec": "vp8", "sentFps": 24.0, "encodeLatencyMs": 16.0, "width": 640.0, "height": 360.0, "swaps": 2.0},
			// Between encoders the camera reports 0x0 and no codec.
			map[string]any{"sentFps": 0.0, "width": 0.0, "height": 0.0, "swaps": 2.0},
		),
		Events: []Event{
			{TMs: 100, Kind: CameraCodecSwapEvent, Detail: "avc1->vp09"},
			{TMs: 200, Kind: "reconnect"},
			{TMs: 300, Kind: CameraCodecSwapEvent, Detail: "vp09->vp8"},
		}})
	if cam.Config["resolution"] != "640x360" || cam.Config["codec"] != "vp8" ||
		cam.Config[CodecSwapsConfig] != "avc1->vp09, vp09->vp8" {
		t.Errorf("camera config = %v", cam.Config)
	}
	if cam.Counters["swaps"] != 2 || cam.Series["encodeLatencyMs"] == nil {
		t.Errorf("camera counters/series = %v / %v", cam.Counters, cam.Series)
	}
	// A stream broadcaster's events never name swaps.
	stream := Compute(Input{Role: "broadcaster", Events: []Event{{Kind: CameraCodecSwapEvent, Detail: "x"}}})
	if _, ok := stream.Config[CodecSwapsConfig]; ok {
		t.Error("a stream broadcaster row names codec swaps")
	}

	face := Compute(Input{Role: "viewer", Media: "camera", Samples: samplesOf(
		map[string]any{"receivedFps": 29.0, "decodedFps": 28.0, "framesDecoded": 28.0, "droppedFrames": 1.0, "firstFrameMs": 412.0},
		map[string]any{"receivedFps": 29.0, "decodedFps": 29.0, "framesDecoded": 57.0, "droppedFrames": 2.0, "firstFrameMs": 412.0},
	)})
	if face.Series["decodedFps"] == nil || face.Series["firstFrameMs"] == nil ||
		face.Counters["framesDecoded"] != 57 || face.Counters["droppedFrames"] != 2 {
		t.Errorf("face row = %v / %v", face.Series, face.Counters)
	}
}
