package metrics

import (
	"strings"
	"testing"

	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

type fakeAskRooms struct{}

func (fakeAskRooms) Stats() map[string]roomsrv.RoomStats { return nil }
func (fakeAskRooms) TotalStats() roomsrv.Totals {
	return roomsrv.Totals{AskRooms: 2, Knocks: 3, Companions: 1, Removals: 4,
		KnockOutcomes: roomsrv.KnockOutcomes{LetIn: 5, Declined: 6, Cancelled: 7, Expired: 8, Ended: 9, Refused: 1}}
}

// R97 (docs/100 §5.9): the gauges and the two counters, labelled by
// outcome only.
func TestAskCollector(t *testing.T) {
	c := NewRoomsCollector(fakeAskRooms{}, RoomSeries{Cameras: true})
	if _, err := testutil.CollectAndLint(c); err != nil {
		t.Fatal(err)
	}
	want := `
# HELP gawk_room_companions Desktop apps sharing as someone in a room this pod homes (R97).
# TYPE gawk_room_companions gauge
gawk_room_companions 1
# HELP gawk_room_knocks_total Knocks on rooms this pod homes, by how they ended (R97): let_in, declined, cancelled, expired, ended, refused.
# TYPE gawk_room_knocks_total counter
gawk_room_knocks_total{outcome="cancelled"} 7
gawk_room_knocks_total{outcome="declined"} 6
gawk_room_knocks_total{outcome="ended"} 9
gawk_room_knocks_total{outcome="expired"} 8
gawk_room_knocks_total{outcome="let_in"} 5
gawk_room_knocks_total{outcome="refused"} 1
# HELP gawk_room_knocks_waiting People waiting to be let into a room this pod homes (R97).
# TYPE gawk_room_knocks_waiting gauge
gawk_room_knocks_waiting 3
# HELP gawk_room_removals_total People a keeper removed from a room this pod homes (R97).
# TYPE gawk_room_removals_total counter
gawk_room_removals_total 4
# HELP gawk_rooms_asking Rooms this pod homes that ask before people join (R97).
# TYPE gawk_rooms_asking gauge
gawk_rooms_asking 2
`
	if err := testutil.CollectAndCompare(c, strings.NewReader(want), "gawk_room_companions", "gawk_room_knocks_total",
		"gawk_room_knocks_waiting", "gawk_room_removals_total", "gawk_rooms_asking"); err != nil {
		t.Fatal(err)
	}
}
