package metrics

import (
	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// VoiceCollector exposes R79's room voice gauges (docs/80):
// gawk_rooms_voice_live (voice-live rooms this pod homes) and
// gawk_room_voice_sessions{room} (registered voice sessions per voice-live
// room, keyed by the /statusz HMAC, never the code). Registered only with
// voice configured, so a relay without a bridge exports no voice series.
type VoiceCollector struct {
	live     *prometheus.Desc
	sessions *prometheus.Desc
}

// NewVoiceCollector builds the collector.
func NewVoiceCollector() *VoiceCollector {
	return &VoiceCollector{
		live: prometheus.NewDesc("gawk_rooms_voice_live",
			"Voice-live rooms this pod homes (R79).", nil, nil),
		sessions: prometheus.NewDesc("gawk_room_voice_sessions",
			"Voice sessions registered in a voice-live room this pod homes (R79).", []string{"room"}, nil),
	}
}

// Describe sends the family's descriptors.
func (c *VoiceCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.live
	ch <- c.sessions
}

func (c *VoiceCollector) collect(ch chan<- prometheus.Metric, stats map[string]roomsrv.RoomStats, tot roomsrv.Totals) {
	ch <- prometheus.MustNewConstMetric(c.live, prometheus.GaugeValue, float64(tot.VoiceLive))
	for key, row := range stats {
		if row.Role != "home" || !row.VoiceLive {
			continue
		}
		ch <- prometheus.MustNewConstMetric(c.sessions, prometheus.GaugeValue, float64(row.VoiceSessions), key)
	}
}
