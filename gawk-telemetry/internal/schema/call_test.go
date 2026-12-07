package schema

import "testing"

// R93 (docs/97 §5.3): a call session's fields are typed, so a wrongly-typed
// voice delta is dropped rather than summed, and an unknown field still
// survives verbatim (D15).
func TestParticipantFieldsAreTyped(t *testing.T) {
	known := FieldsForRole("participant")
	if known == nil {
		t.Fatal("participant has no field table")
	}
	clean, an := SanitizeStats(map[string]any{
		"voice": "listening", "deafened": false, "speakers": 2.0, "heardMs": 1980.0,
		"concealedMs": "12", "cameraOn": true, "fromTheFuture": 1.0,
	}, known)
	if an.Dropped != 1 || an.Unknown != 1 {
		t.Errorf("anomalies = %+v, want 1 dropped (the string delta) and 1 unknown", an)
	}
	if _, ok := clean["concealedMs"]; ok {
		t.Error("a string concealedMs survived; it would enter a sum")
	}
	if _, ok := clean["fromTheFuture"]; !ok {
		t.Error("an unknown field was not kept verbatim")
	}
}

// Every role's table is catalogued with that role.
func TestCatalogueNamesTheParticipantRole(t *testing.T) {
	for _, f := range Catalogue() {
		if f.Name != "heardMs" {
			continue
		}
		if len(f.Roles) != 1 || f.Roles[0] != "participant" || f.Unit != "ms" {
			t.Errorf("heardMs = %+v", f)
		}
		return
	}
	t.Error("heardMs is not catalogued")
}
