package metrics

import (
	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// AskCollector exports R97's Ask to join series (docs/100 §5.9) from the
// rooms stats source. Registered only with -room-cameras, since only a room
// with cameras can ask, so a relay without cameras exports exactly the
// series it did before. Counts only: no name, address or pass.
type AskCollector struct {
	src        RoomStatsSource
	rooms      *prometheus.Desc
	waiting    *prometheus.Desc
	companions *prometheus.Desc
	knocks     *prometheus.Desc
	removals   *prometheus.Desc
}

// NewAskCollector builds the collector over the rooms stats source.
func NewAskCollector(src RoomStatsSource) *AskCollector {
	return &AskCollector{
		src: src,
		rooms: prometheus.NewDesc("gawk_rooms_asking",
			"Rooms this pod homes that ask before people join (R97).", nil, nil),
		waiting: prometheus.NewDesc("gawk_room_knocks_waiting",
			"People waiting to be let into a room this pod homes (R97).", nil, nil),
		companions: prometheus.NewDesc("gawk_room_companions",
			"Desktop apps sharing as someone in a room this pod homes (R97).", nil, nil),
		knocks: prometheus.NewDesc("gawk_room_knocks_total",
			"Knocks on rooms this pod homes, by how they ended (R97): let_in, declined, cancelled, expired, ended, refused.", []string{"outcome"}, nil),
		removals: prometheus.NewDesc("gawk_room_removals_total",
			"People a keeper removed from a room this pod homes (R97).", nil, nil),
	}
}

// Describe implements prometheus.Collector.
func (c *AskCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.rooms
	ch <- c.waiting
	ch <- c.companions
	ch <- c.knocks
	ch <- c.removals
}

// Collect implements prometheus.Collector.
func (c *AskCollector) Collect(ch chan<- prometheus.Metric) {
	if c.src == nil {
		return
	}
	c.collect(ch, c.src.TotalStats())
}

func (c *AskCollector) collect(ch chan<- prometheus.Metric, t roomsrv.Totals) {
	ch <- prometheus.MustNewConstMetric(c.rooms, prometheus.GaugeValue, float64(t.AskRooms))
	ch <- prometheus.MustNewConstMetric(c.waiting, prometheus.GaugeValue, float64(t.Knocks))
	ch <- prometheus.MustNewConstMetric(c.companions, prometheus.GaugeValue, float64(t.Companions))
	o := t.KnockOutcomes
	for _, kv := range []struct {
		outcome string
		n       uint64
	}{{"let_in", o.LetIn}, {"declined", o.Declined}, {"cancelled", o.Cancelled}, {"expired", o.Expired}, {"ended", o.Ended}, {"refused", o.Refused}} {
		ch <- prometheus.MustNewConstMetric(c.knocks, prometheus.CounterValue, float64(kv.n), kv.outcome)
	}
	ch <- prometheus.MustNewConstMetric(c.removals, prometheus.CounterValue, float64(t.Removals))
}
