package metrics

import (
	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// CameraCollector exports R89's room camera gauges (docs/93 D12) from the
// rooms stats source. It is registered only with -room-cameras, so a relay
// without cameras exports exactly the series it did before. A camera's
// broadcast is labelled in the main collector (gawk_broadcast_kind); these
// are the rooms' side.
type CameraCollector struct {
	rooms   *prometheus.Desc
	cameras *prometheus.Desc
}

// NewCameraCollector builds the collector.
func NewCameraCollector() *CameraCollector {
	return &CameraCollector{
		rooms: prometheus.NewDesc("gawk_rooms_with_cameras",
			"Rooms this pod homes that have cameras (R89).", nil, nil),
		cameras: prometheus.NewDesc("gawk_room_cameras",
			"Cameras in a room this pod homes (R89), by state: on (on the roster) or starting (a publish ticket outstanding).", []string{"room", "state"}, nil),
	}
}

// Describe sends the family's descriptors.
func (c *CameraCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.rooms
	ch <- c.cameras
}

func (c *CameraCollector) collect(ch chan<- prometheus.Metric, stats map[string]roomsrv.RoomStats, tot roomsrv.Totals) {
	ch <- prometheus.MustNewConstMetric(c.rooms, prometheus.GaugeValue, float64(tot.CameraRooms))
	for key, row := range stats {
		if row.Role != "home" || !row.CamerasOn {
			continue
		}
		ch <- prometheus.MustNewConstMetric(c.cameras, prometheus.GaugeValue, float64(row.Cameras), key, "on")
		ch <- prometheus.MustNewConstMetric(c.cameras, prometheus.GaugeValue, float64(row.CamerasStarting), key, "starting")
	}
}
