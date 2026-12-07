package live

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

const (
	liveParticipant = "f1f1f1f1f1f1f1f1f1f1f1f1"
	liveCamera      = "f2f2f2f2f2f2f2f2f2f2f2f2"
	liveFace        = "f3f3f3f3f3f3f3f3f3f3f3f3"
)

// observeCallSessions feeds one of each kind of call session (R93): a
// participant with broken voice, a camera that swapped codecs, a slow face.
func observeCallSessions(p *Projection) {
	part := batch(liveParticipant, "participant", nil)
	part.Media, part.RoomKey, part.BroadcastKey = "call", "c0ffee000001", "c0ffee000001"
	part.Samples = nil
	for i := range 70 {
		part.Samples = append(part.Samples, ingest.Sample{TMs: float64(i) * 1000, Stats: map[string]any{
			"voice": "listening", "heardMs": 1000.0, "concealedMs": 100.0, "stallMs": 5.0, "latePackets": 2.0,
		}})
	}
	p.ObserveClient(part, "Chrome 158", "Windows", "0.90.0")

	cam := batch(liveCamera, "broadcaster", map[string]any{"codec": "vp8", "sentFps": 29.0})
	cam.Media, cam.RoomKey, cam.BroadcastKey = "camera", "c0ffee000001", "cccccccccc01"
	cam.Events = []ingest.Event{{TMs: 10, Kind: "camera-codec-swap", Detail: "avc1->vp09"}}
	p.ObserveClient(cam, "Firefox 162", "Linux", "0.90.0")

	face := batch(liveFace, "viewer", nil)
	face.Media, face.RoomKey, face.BroadcastKey = "camera", "c0ffee000001", "cccccccccc01"
	face.Samples = nil
	for i := range 40 {
		face.Samples = append(face.Samples, ingest.Sample{TMs: float64(i) * 1000, Stats: map[string]any{
			"receivedFps": 29.0, "decodedFps": 8.0,
		}})
	}
	p.ObserveClient(face, "Chrome 158", "Windows", "0.90.0")
}

// docs/97 D5 + D13 on the live page: each call session carries its media and
// its own rule fires there too, through the accumulator diagnose() uses.
func TestLiveCallSessionsCarryMediaAndTheirRules(t *testing.T) {
	p, _ := newProj()
	observeCallSessions(p)
	views := map[string]SessionView{}
	for _, b := range p.Snapshot().Live {
		for _, s := range b.Sessions {
			views[s.SessionID] = s
		}
	}
	for sid, want := range map[string]struct{ media, rule string }{
		liveParticipant: {"call", "voice-concealment"},
		liveCamera:      {"camera", "camera-codec-swap"},
		liveFace:        {"camera", "face-low-fps"},
	} {
		v, ok := views[sid]
		if !ok {
			t.Fatalf("%s is not on the live page", sid)
		}
		if v.Media != want.media {
			t.Errorf("%s: media = %q, want %q", sid, v.Media, want.media)
		}
		var ids []string
		for _, f := range v.Findings {
			ids = append(ids, f.ID)
		}
		if len(ids) != 1 || ids[0] != want.rule {
			t.Errorf("%s: findings = %v, want only %s", sid, ids, want.rule)
		}
		if v.Severity == rules.SeverityOK {
			t.Errorf("%s: severity ok with a finding", sid)
		}
	}
}

// A face's window is bounded: the live projection must not grow with a long
// call.
func TestLiveFaceWindowIsBounded(t *testing.T) {
	p, _ := newProj()
	for range 10 {
		face := batch(liveFace, "viewer", nil)
		face.Media = "camera"
		face.Samples = nil
		for i := range 50 {
			face.Samples = append(face.Samples, ingest.Sample{TMs: float64(i), Stats: map[string]any{
				"receivedFps": 29.0, "decodedFps": 29.0,
			}})
		}
		p.ObserveClient(face, "Chrome 158", "Windows", "0.90.0")
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, b := range p.bcasts {
		if s := b.sessions[liveFace]; s != nil {
			if got := s.clientFacts["faceLiveSamples"]; got != CallLiveSamples {
				t.Errorf("faceLiveSamples = %v, want the cap %d", got, CallLiveSamples)
			}
			return
		}
	}
	t.Fatal("face not found")
}
