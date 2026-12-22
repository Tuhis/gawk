package roomsrv

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A re-homed room did not end, so the store is not told it did: OnRoomEnded
// deletes the CR the room lives on in.
func TestARehomeIsNotReportedAsTheRoomEnding(t *testing.T) {
	var ended []string
	f := newFixture(t, func(o *Options) {
		o.OnRoomEnded = func(code string, _ uint8) { ended = append(ended, code) }
	})
	for _, code := range []string{"moved-room", "ended-room"} {
		if err := f.reg.UpsertStatic(StaticRoom{Code: code}); err != nil {
			t.Fatal(err)
		}
	}
	f.reg.Rehome("moved-room")
	if len(ended) != 0 {
		t.Fatalf("OnRoomEnded(%v) for a room that only moved", ended)
	}
	f.reg.EndRoom("ended-room", wire.RoomEndReasonOperator)
	if len(ended) != 1 || ended[0] != "ended-room" {
		t.Fatalf("OnRoomEnded = %v, want the room that ended", ended)
	}
}
