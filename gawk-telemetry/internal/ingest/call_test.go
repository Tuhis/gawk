package ingest

import (
	"net/http"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
)

// R93 (docs/97 D10): a call session reports as role `participant`, keyed by
// the room key, and its token binds that role like any other.
func TestIngestAcceptsAParticipantSession(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	a, status, err := h.Validate(body(t, map[string]any{
		"token": mintToken(t, testKey, wire.TelemetryRoleParticipant),
		"role":  "participant",
		"media": "call",
		"app":   map[string]any{"version": "0.90.0", "surface": "participant", "browser": "Chrome 158", "os": "Windows"},
		"samples": []any{map[string]any{"tMs": 0, "stats": map[string]any{
			"voice": "listening", "heardMs": 1980, "concealedMs": 12, "facesShown": 2,
		}}},
	}))
	if err != nil {
		t.Fatalf("Validate: %v (status %d)", err, status)
	}
	if a.Role != "participant" || a.Media != MediaCall {
		t.Errorf("role/media = %q/%q", a.Role, a.Media)
	}
	if a.Anomalies.Unknown != 0 || a.Anomalies.Dropped != 0 {
		t.Errorf("anomalies = %+v; the §5.3 fields must be typed", a.Anomalies)
	}
	if v, ok := schema.Number(a.Samples[0].Stats, "heardMs"); !ok || v != 1980 {
		t.Errorf("heardMs = %v/%v", v, ok)
	}
}

// The surface must still equal the role, for a participant as for the others.
func TestIngestRejectsAParticipantWhoseSurfaceDisagrees(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	_, status, err := h.Validate(body(t, map[string]any{
		"token": mintToken(t, testKey, wire.TelemetryRoleParticipant),
		"role":  "participant",
		"app":   map[string]any{"version": "0.90.0", "surface": "viewer"},
	}))
	if err == nil || status != http.StatusBadRequest {
		t.Errorf("status = %d, err = %v; want 400", status, err)
	}
}

// The role is bound into the token's tag: a viewer token cannot submit a
// participant batch, nor the reverse.
func TestIngestRejectsAParticipantBatchOnAViewerToken(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	_, status, err := h.Validate(body(t, map[string]any{
		"role":  "participant",
		"media": "call",
		"app":   map[string]any{"version": "0.90.0", "surface": "participant"},
	}))
	if err == nil || status != http.StatusUnauthorized {
		t.Errorf("status = %d, err = %v; want 401", status, err)
	}
}

// docs/97 D5: `media` is optional envelope with two values. Absent and empty
// both mean a stream; anything else is a 400 and nothing is written.
func TestIngestValidatesMedia(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	for name, override := range map[string]any{"absent": nil, "empty": ""} {
		a, status, err := h.Validate(body(t, map[string]any{"media": override}))
		if err != nil {
			t.Fatalf("%s: Validate: %v (status %d)", name, err, status)
		}
		if a.Media != "" {
			t.Errorf("%s: media = %q, want empty", name, a.Media)
		}
	}
	for _, m := range []string{"camera"} {
		a, status, err := h.Validate(body(t, map[string]any{"media": m}))
		if err != nil {
			t.Fatalf("%s: Validate: %v (status %d)", m, err, status)
		}
		if a.Media != m {
			t.Errorf("media = %q, want %q", a.Media, m)
		}
	}
	for _, bad := range []any{"screen", "Camera", 1, true} {
		_, status, err := h.Validate(body(t, map[string]any{"media": bad}))
		if err == nil || status != http.StatusBadRequest {
			t.Errorf("media %v: status = %d, err = %v; want 400", bad, status, err)
		}
	}
}

// docs/97 §5.4: the camera's and a face's fields are typed, not unknown.
func TestIngestTypesCameraAndFaceFields(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	cam, _, err := h.Validate(body(t, map[string]any{
		"token": mintToken(t, testKey, wire.TelemetryRoleBroadcaster),
		"role":  "broadcaster", "media": "camera",
		"app": map[string]any{"version": "0.90.0", "surface": "broadcaster"},
		"samples": []any{map[string]any{"tMs": 0, "stats": map[string]any{
			"codec": "vp8", "encodeLatencyMs": 16, "held": 0, "encodedFps": 29.9, "sentFps": 29.9,
			"width": 640, "height": 360, "keyframes": 3, "swaps": 2,
		}}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if cam.Anomalies.Unknown != 0 {
		t.Errorf("camera anomalies = %+v", cam.Anomalies)
	}
	face, _, err := h.Validate(body(t, map[string]any{
		"media": "camera",
		"samples": []any{map[string]any{"tMs": 0, "stats": map[string]any{
			"receivedFps": 29.6, "decodedFps": 29.4, "framesDecoded": 1780, "droppedFrames": 2, "firstFrameMs": 412,
		}}},
	}))
	if err != nil {
		t.Fatal(err)
	}
	if face.Anomalies.Unknown != 0 {
		t.Errorf("face anomalies = %+v", face.Anomalies)
	}
}

// Round 1 finding on #942: the token does not cover media, so the envelope
// ties it to the role. A call session is participant with media "call", and
// participant is always one; viewer and broadcaster are a stream or a camera.
// Any other pair would be filed under the wrong rules, so it is a 400.
func TestIngestTiesMediaToRole(t *testing.T) {
	h := newHandler(t, &recordingSink{})
	batch := func(role wire.TelemetryRole, media any) map[string]any {
		return map[string]any{
			"token": mintToken(t, testKey, role),
			"role":  string(role),
			"media": media,
			"app":   map[string]any{"version": "0.90.0", "surface": string(role)},
		}
	}
	for _, tc := range []struct {
		role  wire.TelemetryRole
		media any
		ok    bool
	}{
		{wire.TelemetryRoleParticipant, "call", true},
		{wire.TelemetryRoleParticipant, nil, false},
		{wire.TelemetryRoleParticipant, "", false},
		{wire.TelemetryRoleParticipant, "camera", false},
		{wire.TelemetryRoleViewer, "call", false},
		{wire.TelemetryRoleBroadcaster, "call", false},
		{wire.TelemetryRoleViewer, "camera", true},
		{wire.TelemetryRoleBroadcaster, nil, true},
	} {
		_, status, err := h.Validate(body(t, batch(tc.role, tc.media)))
		if tc.ok && err != nil {
			t.Errorf("%s/%v: rejected (%d %v), want accepted", tc.role, tc.media, status, err)
		}
		if !tc.ok && (err == nil || status != http.StatusBadRequest) {
			t.Errorf("%s/%v: status %d err %v, want 400", tc.role, tc.media, status, err)
		}
	}
}
