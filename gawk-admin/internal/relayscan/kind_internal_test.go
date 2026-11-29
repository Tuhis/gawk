package relayscan

import "testing"

// R89 CM7 (docs/93 D12): a camera's kind and room are whole-broadcast facts,
// so the origin's row wins, as for the publisher's session; an edge's row
// stands in when no origin answered, and a stream has neither.
func TestAggregateCarriesTheCameraKind(t *testing.T) {
	pods := []Pod{
		{Name: "edge", Addr: "10.0.0.2:2112", Reachable: true, Broadcasts: []Broadcast{
			{ID: "CAM234", Key: "aa", Role: "edge", Kind: "camera", CameraRoom: "faces"},
			{ID: "EDG234", Key: "bb", Role: "edge", Kind: "camera", CameraRoom: "lobby"},
			{ID: "ABC234", Key: "cc", Role: "edge"},
		}},
		{Name: "origin", Addr: "10.0.0.1:2112", Reachable: true, Broadcasts: []Broadcast{
			{ID: "CAM234", Key: "aa", Role: "origin", Kind: "camera", CameraRoom: "faces", PublisherActive: true},
			{ID: "ABC234", Key: "cc", Role: "origin", PublisherActive: true},
		}},
	}
	got := map[string]Aggregate{}
	for _, agg := range aggregate(pods) {
		got[agg.ID] = agg
	}
	for id, want := range map[string][2]string{"CAM234": {"camera", "faces"}, "EDG234": {"camera", "lobby"}, "ABC234": {"", ""}} {
		if agg := got[id]; agg.Kind != want[0] || agg.CameraRoom != want[1] {
			t.Errorf("%s: kind %q, room %q, want %q, %q", id, agg.Kind, agg.CameraRoom, want[0], want[1])
		}
	}
}
