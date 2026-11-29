package metrics

import (
	"log/slog"
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

type fakeCameraRooms struct{}

func (fakeCameraRooms) Stats() map[string]roomsrv.RoomStats {
	return map[string]roomsrv.RoomStats{
		"aaaaaaaaaaaa": {Role: "home", CamerasOn: true, Cameras: 3, CamerasStarting: 1},
		"bbbbbbbbbbbb": {Role: "home"},
		"cccccccccccc": {Role: "proxy", CamerasOn: true, Cameras: 9},
	}
}

func (fakeCameraRooms) TotalStats() roomsrv.Totals { return roomsrv.Totals{CameraRooms: 1, Cameras: 3} }

// Rooms are keyed by the HMAC'd code; a room without cameras and a proxied
// one export nothing.
func TestCameraCollector(t *testing.T) {
	c := NewCameraCollector(fakeCameraRooms{})
	if _, err := testutil.CollectAndLint(c); err != nil {
		t.Fatal(err)
	}
	want := `
# HELP gawk_room_cameras Cameras in a room this pod homes (R89), by state: on (on the roster) or starting (a publish ticket outstanding).
# TYPE gawk_room_cameras gauge
gawk_room_cameras{room="aaaaaaaaaaaa",state="on"} 3
gawk_room_cameras{room="aaaaaaaaaaaa",state="starting"} 1
# HELP gawk_rooms_with_cameras Rooms this pod homes that have cameras (R89).
# TYPE gawk_rooms_with_cameras gauge
gawk_rooms_with_cameras 1
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want)); err != nil {
		t.Fatal(err)
	}
	if n := testutil.CollectAndCount(NewCameraCollector(nil)); n != 1 {
		t.Fatalf("a nil source yields %d series", n)
	}
}

// A camera's broadcast is labelled in the per-broadcast series, by its
// HMAC'd key; a stream has no kind series at all, so a relay without
// cameras exports nothing new.
func TestBroadcastKindLabelsOnlyCameras(t *testing.T) {
	r := hub.NewRegistry(slog.New(slog.DiscardHandler), hub.Options{})
	camID, camPub, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	defer camPub.Close()
	_, streamPub, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	defer streamPub.Close()
	promReg := prometheus.NewPedanticRegistry()
	promReg.MustRegister(NewRegistryCollector(r))
	mfs, err := promReg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	for _, mf := range mfs {
		if mf.GetName() != "gawk_broadcast_kind" {
			continue
		}
		for _, m := range mf.GetMetric() {
			found++
			labels := map[string]string{}
			for _, l := range m.GetLabel() {
				labels[l.GetName()] = l.GetValue()
			}
			if labels["kind"] != "camera" || labels["broadcast"] != r.ObfuscateID(camID) || strings.Contains(labels["broadcast"], camID) {
				t.Fatalf("kind series = %v", labels)
			}
		}
	}
	if found != 1 {
		t.Fatalf("%d kind series, want one, for the camera", found)
	}
}
