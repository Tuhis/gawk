package sessions

import (
	"encoding/json"
	"testing"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

// R93 (docs/97 D5): media rides the session's meta line, reaches the rollup
// row, and is recovered from the stored lines by the read path's parse.
func TestMediaIsStoredOnTheMetaLineAndOnTheRollup(t *testing.T) {
	h := newHarness(t)
	b := batch(0, false, fpsSamples(0, 30), nil)
	b.Media = "camera"
	if err := h.writer.Accept(b); err != nil {
		t.Fatal(err)
	}
	// A later batch without it does not turn the session into a stream.
	if err := h.writer.Accept(batch(1, true, fpsSamples(2000, 30), nil)); err != nil {
		t.Fatal(err)
	}
	ref := store.SessionRef{Date: "2026-07-26", BroadcastKey: testBroadcast, SessionID: testSession}
	lines, err := h.store.ReadSession(ref)
	if err != nil {
		t.Fatal(err)
	}
	for i, ln := range lines {
		var rec Record
		if err := json.Unmarshal(ln, &rec); err != nil {
			t.Fatal(err)
		}
		if want := map[bool]string{true: "camera", false: ""}[rec.Kind == "meta"]; rec.Media != want {
			t.Errorf("line %d (%s) media = %q, want %q", i, rec.Kind, rec.Media, want)
		}
	}
	if len(h.rows) != 1 || h.rows[0].Media != "camera" {
		t.Fatalf("rollup rows = %+v, want one camera row", h.rows)
	}
	if in := ParseTimeline(Live{Ref: ref}, lines); in.Media != "camera" {
		t.Errorf("ParseTimeline from disk: media = %q", in.Media)
	}
}

// A stream session's lines and row carry no media key at all, so they are
// byte-identical to before.
func TestAStreamSessionStoresNoMedia(t *testing.T) {
	h := newHarness(t)
	if err := h.writer.Accept(batch(0, true, fpsSamples(0, 30), nil)); err != nil {
		t.Fatal(err)
	}
	ref := store.SessionRef{Date: "2026-07-26", BroadcastKey: testBroadcast, SessionID: testSession}
	lines, err := h.store.ReadSession(ref)
	if err != nil {
		t.Fatal(err)
	}
	for _, ln := range lines {
		var m map[string]any
		_ = json.Unmarshal(ln, &m)
		if _, ok := m["media"]; ok {
			t.Errorf("a stream line carries media: %s", ln)
		}
	}
	row, _ := json.Marshal(h.rows[0])
	var m map[string]any
	_ = json.Unmarshal(row, &m)
	if _, ok := m["media"]; ok {
		t.Errorf("a stream row carries media: %s", row)
	}
}
