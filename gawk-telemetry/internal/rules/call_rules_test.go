package rules

import (
	"strings"
	"testing"
)

// R93 (docs/97 D13) fixtures: one per kind of call session.
func participantFacts() *Facts {
	f := NewFacts("sess", "session", "participant")
	f.Media = "call"
	return f
}

func cameraFacts() *Facts {
	f := NewFacts("sess", "session", "broadcaster")
	f.Media = "camera"
	return f
}

func faceFacts() *Facts {
	f := NewFacts("sess", "session", "viewer")
	f.Media = "camera"
	return f
}

// §5.5: over 2 % warns, over 8 % is bad, and nothing is judged before a
// minute of voice was heard.
func TestVoiceConcealmentThresholds(t *testing.T) {
	for _, tc := range []struct {
		name             string
		heard, concealed float64
		want             Severity
	}{
		{"clean", 120_000, 1_000, ""},
		{"warn", 120_000, 5_000, SeverityWarn},
		{"bad", 120_000, 15_000, SeverityBad},
		{"too little voice to judge", 30_000, 10_000, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := participantFacts()
			f.SetClient("voiceHeardMs", tc.heard)
			f.SetClient("voiceConcealedMs", tc.concealed)
			fd := findingByID(Evaluate(f, Playbook()), "voice-concealment")
			switch {
			case tc.want == "" && fd != nil:
				t.Errorf("fired: %+v", fd)
			case tc.want != "" && fd == nil:
				t.Errorf("did not fire, want %s", tc.want)
			case tc.want != "" && fd.Severity != tc.want:
				t.Errorf("severity = %s, want %s", fd.Severity, tc.want)
			}
		})
	}
}

// §5.5: the finding names each swap from the events' details.
func TestCameraCodecSwapNamesTheFamilies(t *testing.T) {
	f := cameraFacts()
	f.SetClient("cameraCodecSwaps", 2)
	f.SetText("codecSwaps", "avc1->vp09, vp09->vp8")
	fd := findingByID(Evaluate(f, Playbook()), "camera-codec-swap")
	if fd == nil {
		t.Fatal("did not fire")
	}
	if fd.Severity != SeverityWarn || !strings.Contains(fd.Verdict, "avc1->vp09, vp09->vp8") {
		t.Errorf("finding = %+v", fd)
	}
}

// §5.5: fewer than 30 live samples is not enough to call a face choppy.
func TestFaceLowFpsNeedsHalfAMinuteOfLiveSamples(t *testing.T) {
	f := faceFacts()
	f.SetClient("faceLiveSamples", 29)
	f.SetClient("faceDecodedFpsMedian", 5)
	if fd := findingByID(Evaluate(f, Playbook()), "face-low-fps"); fd != nil {
		t.Errorf("fired on 29 samples: %+v", fd)
	}
}

// The media check is two-sided: a call rule never runs on a stream session
// of the same role, and no stream rule runs on a camera or call session —
// their premises (the stream funnel, the GOP cadence) do not hold there.
func TestCallAndStreamRulesStayOnTheirOwnSessions(t *testing.T) {
	stream := viewerFacts()
	stream.SetClient("faceLiveSamples", 60)
	stream.SetClient("faceDecodedFpsMedian", 5)
	if fd := findingByID(Evaluate(stream, Playbook()), "face-low-fps"); fd != nil {
		t.Errorf("face-low-fps fired on a stream viewer: %+v", fd)
	}

	face := faceFacts()
	// A decoder-choking signature on a face: the stream rule must not judge it.
	face.SetClient("receivedFps", 60)
	face.SetClient("decoderFps", 10)
	rep, traces := EvaluateTrace(face, Playbook())
	if fd := findingByID(rep, "decoder-choking"); fd != nil {
		t.Errorf("a stream rule judged a face: %+v", fd)
	}
	for _, tr := range traces {
		r := callRule(tr.ID)
		if r.Scope == "broadcast" || r.Scope == "any" || r.Scope == "" {
			continue
		}
		applies := tr.Outcome != "out-of-scope"
		if want := r.Scope == "viewer" && r.Media == "camera"; applies != want {
			t.Errorf("rule %s: applies to a face = %v, want %v", tr.ID, applies, want)
		}
	}

	for _, f := range []*Facts{participantFacts(), cameraFacts()} {
		rep := Evaluate(f, Playbook())
		for _, u := range rep.Unavailable {
			r := callRule(u.ID)
			if r.Media != f.Media {
				t.Errorf("%s/%s session lists stream rule %s as unavailable; it is out of scope", f.Role, f.Media, u.ID)
			}
		}
	}
}

// The catalogue says which media a rule runs on.
func TestCatalogueCarriesMedia(t *testing.T) {
	for _, d := range Catalogue(Playbook()) {
		r := callRule(d.ID)
		if d.Media != r.Media {
			t.Errorf("%s: catalogue media %q, rule %q", d.ID, d.Media, r.Media)
		}
	}
}

func callRule(id string) Rule {
	for _, r := range Playbook() {
		if r.ID == id {
			return r
		}
	}
	return Rule{}
}
