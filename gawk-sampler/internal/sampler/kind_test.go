package sampler

import (
	"reflect"
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/Tuhis/gawk/gawk-server/screening"
)

// R89 CM7 (docs/93 D23, OD18): a room camera is screened in the SAME mode and
// with the SAME rule as a stream. The engine has one mode and one rule and no
// per-kind option; this pins the behaviour, so a later "cameras get their own
// threshold" is a deliberate change with a failing test, not a drift.
//
// Two broadcasts get the identical score sequence, one a camera. They must
// trip on the same sample, hold and clear on the same samples, and POST flags
// and batch entries that differ in nothing but the broadcast and the kind.
func TestCamerasRunInTheStreamModeAndThresholds(t *testing.T) {
	for _, mode := range []string{screening.ModeObserve, screening.ModeFlag} {
		t.Run(mode, func(t *testing.T) {
			h := newHarness(t, mode, nil)
			h.rel.kinds = map[string]string{"CAM234": screening.KindCamera}
			h.setTargets(target("ABC234", "e1"), target("CAM234", "c1"))
			seq := []float64{0.9, 0.1, 0.9, 0.9, 0.79, 0.9, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1}
			h.rel.script("ABC234", "e1", scores(seq...)...)
			h.rel.script("CAM234", "c1", scores(seq...)...)

			var stream, camera [][]screening.ContentFlag
			for range seq {
				h.sampleOnce("ABC234")
				stream = append(stream, h.adm.takeFlags())
				h.sampleOnce("CAM234")
				camera = append(camera, h.adm.takeFlags())
			}
			tripped := false
			for i := range seq {
				if len(stream[i]) != len(camera[i]) {
					t.Fatalf("sample %d: the stream posted %d flags and the camera %d", i+1, len(stream[i]), len(camera[i]))
				}
				for j := range stream[i] {
					s, c := stream[i][j], camera[i][j]
					if s.Kind != "" || c.Kind != screening.KindCamera {
						t.Fatalf("sample %d: kinds %q and %q, want none and camera", i+1, s.Kind, c.Kind)
					}
					if c.Mode != mode || s.Mode != mode {
						t.Fatalf("sample %d: modes %q and %q, want %q for both", i+1, s.Mode, c.Mode, mode)
					}
					tripped = tripped || c.State == screening.StateTripped
					// Everything that is a decision or a measurement is equal.
					// The window's times come from the clock and the broadcast
					// and session names differ by construction.
					c.Kind, c.BroadcastID, c.PublisherEpoch = s.Kind, s.BroadcastID, s.PublisherEpoch
					c.Window.Start, c.Window.End = s.Window.Start, s.Window.End
					if !reflect.DeepEqual(s, c) {
						t.Fatalf("sample %d: a camera's flag differs from a stream's beyond its kind:\nstream %+v\ncamera %+v", i+1, s, c)
					}
				}
			}
			if !tripped {
				t.Fatal("the sequence never tripped: the test proves nothing")
			}
			// 0.79 is under the 0.8 threshold for a camera as for a stream: the
			// 5th sample is not the 4th hit, the 6th is.
			if len(camera[4]) != 0 || len(camera[5]) != 1 || camera[5][0].State != screening.StateTripped {
				t.Fatalf("the camera posted %d flags at the 5th sample and %d at the 6th, want 0 and the trip", len(camera[4]), len(camera[5]))
			}

			// Both are in the rotation and neither is sampled more often.
			if got := h.rel.fetches["CAM234"]; got != h.rel.fetches["ABC234"] {
				t.Fatalf("fetches: camera %d, stream %d", got, h.rel.fetches["ABC234"])
			}

			h.e.flush(h.ctx)
			if len(h.adm.batches) != 1 || len(h.adm.batches[0].Sessions) != 2 {
				t.Fatalf("batches %+v", h.adm.batches)
			}
			b := h.adm.batches[0]
			if b.Mode != mode || b.Rule == nil || b.Rule.WindowRule() != h.opts.Rule {
				t.Fatalf("one batch, one mode, one rule: %+v", b)
			}
			byID := map[string]screening.SessionSamples{}
			for _, s := range b.Sessions {
				byID[s.BroadcastID] = s
			}
			s, c := byID["ABC234"], byID["CAM234"]
			if s.Kind != "" || c.Kind != screening.KindCamera {
				t.Fatalf("session kinds %q and %q", s.Kind, c.Kind)
			}
			if s.Taken != c.Taken || len(s.Samples) != len(c.Samples) {
				t.Fatalf("the camera's session counts differ: stream %d/%d, camera %d/%d", len(s.Samples), s.Taken, len(c.Samples), c.Taken)
			}

			m := h.opts.Metrics
			for kind, want := range map[string]float64{kindStream: float64(len(seq)), screening.KindCamera: float64(len(seq))} {
				if got := testutil.ToFloat64(m.samplesByKind.WithLabelValues(kind)); got != want {
					t.Errorf("samples_by_kind{%s} = %v, want %v", kind, got, want)
				}
				if got := testutil.ToFloat64(m.trips.WithLabelValues(kind)); got != 1 {
					t.Errorf("window_trips{%s} = %v, want 1", kind, got)
				}
			}
		})
	}
}

// The kind reaches the sampler two ways and either is enough: the target list
// (gawk-admin read it from the relay) or the keyframe response's header. An
// older gawk-admin lists a camera with no kind and must not undo the header.
func TestKindFromTheListOrTheHeader(t *testing.T) {
	h := newHarness(t, screening.ModeObserve, nil)
	listed := target("CAB234", "l1")
	listed.Kind = screening.KindCamera
	h.rel.kinds = map[string]string{"BAC234": screening.KindCamera}
	h.setTargets(listed, target("BAC234", "h1"), target("ABC234", "e1"))
	for _, id := range []string{"CAB234", "BAC234", "ABC234"} {
		h.rel.script(id, map[string]string{"CAB234": "l1", "BAC234": "h1", "ABC234": "e1"}[id], scores(0.9, 0.9, 0.9, 0.9)...)
		for i := 0; i < 4; i++ {
			h.sampleOnce(id)
		}
	}
	// A refresh from a gawk-admin that knows no kinds changes nothing.
	h.setTargets(target("CAB234", "l1"), target("BAC234", "h1"), target("ABC234", "e1"))
	got := map[string]string{}
	for _, f := range h.adm.takeFlags() {
		got[f.BroadcastID] = f.Kind
	}
	want := map[string]string{"CAB234": screening.KindCamera, "BAC234": screening.KindCamera, "ABC234": ""}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("flag kinds %v, want %v", got, want)
	}
	h.e.mu.Lock()
	defer h.e.mu.Unlock()
	for id, k := range want {
		if h.e.bcs[id].kind != k {
			t.Errorf("%s: kind %q after a kindless refresh, want %q", id, h.e.bcs[id].kind, k)
		}
	}
}

func TestKindLabelIsBounded(t *testing.T) {
	for in, want := range map[string]string{"": "stream", screening.KindCamera: "camera", "hologram": "other"} {
		if got := kindLabel(in); got != want {
			t.Errorf("kindLabel(%q) = %q, want %q", in, got, want)
		}
	}
}
