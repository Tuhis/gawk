package readapi

import (
	"slices"
	"testing"
)

func TestSplitCSV(t *testing.T) {
	for in, want := range map[string][]string{
		"":                   nil,
		",,":                 nil,
		"fps,rttMs":          {"fps", "rttMs"},
		",fps,,rttMs,":       {"fps", "rttMs"},
		"viive,häviö,遅延,fps": {"viive", "häviö", "遅延", "fps"},
	} {
		if got := SplitCSV(in); !slices.Equal(got, want) {
			t.Errorf("SplitCSV(%q) = %q, want %q", in, got, want)
		}
	}
}
