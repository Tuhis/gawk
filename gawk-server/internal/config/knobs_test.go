package config

import (
	"strings"
	"testing"
)

// The knob table quotes a refused value in its error, which goes to the
// startup log. A key must not: a mistyped one is still most of a secret.
func TestARefusedKeyIsNotQuoted(t *testing.T) {
	const almost = "deadbeefdeadbeef"
	for _, name := range []string{"stateless-reset-key", "resume-token-key", "stats-key", "telemetry-key"} {
		_, err := ParseFlags(nil, envMap(map[string]string{envName(name): almost}))
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("-%s: err = %v, want one naming the flag", name, err)
			continue
		}
		if strings.Contains(err.Error(), almost) {
			t.Errorf("-%s: the error quotes the key: %v", name, err)
		}
	}
}

// Only the value that won is judged, so a flag can override an env value
// that would not parse.
func TestAFlagOverridesAnEnvValueThatWouldNotParse(t *testing.T) {
	cfg, err := ParseFlags([]string{"-max-rooms", "7"}, envMap(map[string]string{"GAWK_MAX_ROOMS": "lots"}))
	if err != nil {
		t.Fatalf("ParseFlags: %v", err)
	}
	if cfg.MaxRooms != 7 {
		t.Errorf("MaxRooms = %d, want 7", cfg.MaxRooms)
	}
}
