package readapi

import (
	"strings"
	"testing"
	"time"
)

const noRelayCaveat = "no relay-side observation"

// On-demand diagnose() rebuilt the row with rollup.Compute and never ran
// TM4's JoinRelay, so the row's relayCoverage stayed at its "none" default.
// factsFor only finds coverage itself for a VIEWER (viewerOf), so every
// broadcaster session the relay watched was caveated "no relay-side
// observation" by diagnose(), while the verdict stored at finalize (which
// does join) and the rollups view said relayCoverage "full". Found
// 2026-11-30 on the reference deployment, through the MCP tool.
func TestDiagnoseOfAWatchedBroadcasterIsNotCaveatedClientOnly(t *testing.T) {
	f := newFixture(t)
	const sid = "0a0b0c0d0e0f101112131415"
	stats := make([]map[string]any, 30) // 60 s at 2 s per sample
	for i := range stats {
		stats[i] = map[string]any{"encoderFps": 30.0, "sentFps": 30.0}
	}
	f.seed(t, sid, "broadcaster", stats, nil)

	// The relay's broadcast record for this publisher session, scraped
	// across its span, exactly as JoinRelay matches a broadcaster.
	var lines []map[string]any
	for s := int64(0); s <= 55; s += 5 {
		lines = append(lines, map[string]any{
			"kind": "broadcast", "atMs": f.now.Add(time.Duration(s) * time.Second).UnixMilli(),
			"pod": "pod-a", "role": "origin", "broadcastKey": bkey, "sessionId": sid,
			"broadcast": map[string]any{"publisherActive": true, "framesRelayed": 30 * s},
		})
	}
	f.relayLines(t, "pod-a", lines...)

	for name, run := range map[string]func() ([]string, error){
		"Diagnose": func() ([]string, error) {
			r, err := f.api.Diagnose(sid)
			if err != nil {
				return nil, err
			}
			return r.Caveats, nil
		},
		"DiagnoseTrace": func() ([]string, error) {
			r, err := f.api.DiagnoseTrace(sid)
			if err != nil {
				return nil, err
			}
			return r.Report.Caveats, nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			caveats, err := run()
			if err != nil {
				t.Fatal(err)
			}
			for _, c := range caveats {
				if strings.Contains(c, noRelayCaveat) {
					t.Errorf("a broadcaster the relay watched for 60 s was caveated: %q", c)
				}
			}
		})
	}
}

// The other side of the same join: a session the relay never saw must still
// carry the caveat, or the fix has only removed a warning.
func TestDiagnoseOfAnUnwatchedBroadcasterKeepsTheCaveat(t *testing.T) {
	f := newFixture(t)
	const sid = "1a1b1c1d1e1f202122232425"
	stats := make([]map[string]any, 30)
	for i := range stats {
		stats[i] = map[string]any{"encoderFps": 30.0, "sentFps": 30.0}
	}
	f.seed(t, sid, "broadcaster", stats, nil)
	r, err := f.api.Diagnose(sid)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range r.Caveats {
		if strings.Contains(c, noRelayCaveat) {
			return
		}
	}
	t.Errorf("an unwatched broadcaster lost its client-only caveat: %v", r.Caveats)
}
