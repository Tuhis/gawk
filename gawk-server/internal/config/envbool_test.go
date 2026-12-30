package config

import (
	"strings"
	"testing"
)

// A boolean env var is either a value the relay understands or an error. It
// used to be whatever the default was: GAWK_DVR_AUDIO=off left DVR audio on,
// and GAWK_CLUSTER_MODE=True (three flags compared against "true" and "1"
// only) ran a pod single-pod inside a fleet, both without a word.
func TestBooleanEnvValuesAreUnderstoodOrRefused(t *testing.T) {
	for _, v := range []string{"off", "disabled", "on", "enabled", "tru", "2"} {
		for _, key := range []string{"GAWK_DVR_AUDIO", "GAWK_STRIPED_DELIVERY", "GAWK_CLUSTER_MODE", "GAWK_DEV_CERT", "GAWK_QUIET_PROBE_LOGS"} {
			_, err := ParseFlags([]string{"-dev-cert"}, envMap(map[string]string{key: v}))
			if err == nil || !strings.Contains(err.Error(), key) {
				t.Errorf("%s=%q: err = %v, want an error naming the variable", key, v, err)
			}
		}
	}

	// One vocabulary for every boolean, whatever its default.
	for _, v := range []string{"true", "True", "TRUE", "1", "yes", " true "} {
		cfg, err := ParseFlags(nil, envMap(map[string]string{"GAWK_DEV_CERT": v, "GAWK_QUIET_PROBE_LOGS": v}))
		if err != nil {
			t.Fatalf("GAWK_DEV_CERT=%q: %v", v, err)
		}
		if !cfg.DevCert || !cfg.QuietProbeLogs {
			t.Errorf("%q did not turn the flags on: devCert=%v quietProbeLogs=%v", v, cfg.DevCert, cfg.QuietProbeLogs)
		}
	}
	for _, v := range []string{"false", "False", "0", "no", ""} {
		cfg, err := ParseFlags([]string{"-dev-cert"}, envMap(map[string]string{"GAWK_DVR_AUDIO": v, "GAWK_CLUSTER_MODE": v}))
		if err != nil {
			t.Fatalf("GAWK_DVR_AUDIO=%q: %v", v, err)
		}
		if v != "" && cfg.DVRAudio {
			t.Errorf("GAWK_DVR_AUDIO=%q left DVR audio on", v)
		}
		if cfg.ClusterMode {
			t.Errorf("GAWK_CLUSTER_MODE=%q turned cluster mode on", v)
		}
	}
}
