package metrics

import (
	"maps"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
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
// exactly the series of the families that are.
func TestRoomsCollectorTakesOneSnapshotPerScrape(t *testing.T) {
	var stats, totals int
	src := countingRooms{&stats, &totals}
	all := NewRoomsCollector(src, RoomSeries{Voice: true, Cameras: true})
	got := seriesByName(t, all)
	if stats != 1 || totals != 1 {
		t.Errorf("one scrape took %d Stats and %d TotalStats snapshots, want 1 and 1", stats, totals)
	}
	base := map[string]int{
		"gawk_rooms_live":            2,
		"gawk_room_participants":     1,
		"gawk_room_attachments":      1,
		"gawk_room_proxied_sessions": 1,
	}
	want := map[string]int{
		"gawk_rooms_voice_live":    1,
		"gawk_room_voice_sessions": 1,
		"gawk_rooms_with_cameras":  1,
		"gawk_room_cameras":        2,
		"gawk_rooms_asking":        1,
		"gawk_room_knocks_waiting": 1,
		"gawk_room_companions":     1,
		"gawk_room_knocks_total":   6,
		"gawk_room_removals_total": 1,
	}
	maps.Copy(want, base)
	if !maps.Equal(got, want) {
		t.Errorf("everything switched on exports %v, want %v", got, want)
	}
	if _, err := testutil.CollectAndLint(all); err != nil {
		t.Errorf("lint: %v", err)
	}

	// A relay without voice and cameras exports the room families only.
	if plain := seriesByName(t, NewRoomsCollector(src, RoomSeries{})); !maps.Equal(plain, base) {
		t.Errorf("with nothing switched on: %v, want %v", plain, base)
	}
}

// seriesByName scrapes c once and counts its series per metric name.
func seriesByName(t *testing.T, c prometheus.Collector) map[string]int {
	t.Helper()
	reg := prometheus.NewPedanticRegistry()
	reg.MustRegister(c)
	mfs, err := reg.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	out := map[string]int{}
	for _, mf := range mfs {
		out[mf.GetName()] = len(mf.GetMetric())
	}
	return out
}
