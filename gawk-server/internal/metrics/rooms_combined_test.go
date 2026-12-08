package metrics

import (
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// countingRooms counts the snapshots a scrape takes.
type countingRooms struct {
	stats, totals *int
}

func (c countingRooms) Stats() map[string]roomsrv.RoomStats {
	*c.stats++
	return map[string]roomsrv.RoomStats{
		"key-1": {Role: "home", Participants: 3, Attachments: 1, VoiceLive: true, VoiceSessions: 2, CamerasOn: true, Cameras: 1},
	}
}

func (c countingRooms) TotalStats() roomsrv.Totals {
	*c.totals++
	return roomsrv.Totals{Static: 1, VoiceLive: 1, CameraRooms: 1, AskRooms: 1}
}

// One scrape reads the registry once, whatever is switched on, and exports
// exactly what the four separate collectors exported between them.
func TestRoomsCollectorTakesOneSnapshotPerScrape(t *testing.T) {
	var stats, totals int
	src := countingRooms{&stats, &totals}
	all := NewRoomsCollector(src, RoomSeries{Voice: true, Cameras: true})
	got := testutil.CollectAndCount(all)
	if stats != 1 || totals != 1 {
		t.Errorf("one scrape took %d Stats and %d TotalStats snapshots, want 1 and 1", stats, totals)
	}
	want := testutil.CollectAndCount(NewRoomCollector(src)) + testutil.CollectAndCount(NewVoiceCollector(src)) +
		testutil.CollectAndCount(NewCameraCollector(src)) + testutil.CollectAndCount(NewAskCollector(src))
	if got != want {
		t.Errorf("the combined collector exports %d series, the four separate ones %d", got, want)
	}
	if _, err := testutil.CollectAndLint(all); err != nil {
		t.Errorf("lint: %v", err)
	}

	// A relay without voice and cameras exports the room families only.
	plain := testutil.CollectAndCount(NewRoomsCollector(src, RoomSeries{}))
	if base := testutil.CollectAndCount(NewRoomCollector(src)); plain != base {
		t.Errorf("with nothing switched on: %d series, want the room collector's %d", plain, base)
	}
}
