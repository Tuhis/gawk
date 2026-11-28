package readapi

import (
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
)

// A viewer lane names the playback preset the viewer chose. deliveryMode and
// playoutMode only say what engaged; "datagrams" is both Lowest latency and
// Balanced. The LAST reported preset is the one shown, since a viewer can
// switch mid-session, and a client too old to send it leaves the lane bare.
func TestATimelineLaneNamesThePlaybackPreset(t *testing.T) {
	f := newFixture(t)
	const switched = "0a0a0a0a0a0a0a0a0a0a0a0a"
	const older = "0b0b0b0b0b0b0b0b0b0b0b0b"
	stats := healthyViewerStats(10)
	for i, s := range stats {
		s["playbackPreset"] = "balanced"
		if i >= 5 {
			s["playbackPreset"] = "smoother"
		}
	}
	for sid, samples := range map[string][]map[string]any{switched: stats, older: healthyViewerStats(10)} {
		if err := f.writer.Accept(ingest.Accepted{
			SessionID: sid, BroadcastKey: bkey, Role: "viewer", Final: true,
			App:         ingest.AppInfo{Version: "0.65.0", Surface: "viewer"},
			StartedAtMs: f.now.Add(-time.Minute).UnixMilli(), ReceivedAt: f.now,
			Samples: samplesOf(samples),
		}); err != nil {
			t.Fatal(err)
		}
	}

	d, err := f.api.GetBroadcast(bkey, BroadcastQuery{Since: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	lanes := map[string]Lane{}
	for _, l := range d.Lanes {
		lanes[l.SessionID] = l
	}
	if got := lanes[switched].PlaybackPreset; got != "smoother" {
		t.Errorf("switched viewer's lane preset = %q, want the last chosen, smoother", got)
	}
	if got := lanes[older].PlaybackPreset; got != "" {
		t.Errorf("older client's lane preset = %q, want none", got)
	}
}
