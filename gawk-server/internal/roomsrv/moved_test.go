package roomsrv

import (
	"errors"
	"net/netip"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// For MovedHold after a Rehome, a late arrival at the room is told it moved,
// by every way in, and after that (or for a room that simply ended, or one
// that never was) it is told the room is not there.
func TestALateArrivalAtAMovedRoomIsToldItMoved(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	f := newFixture(t, func(o *Options) {
		askOpts(o)
		o.Now = func() time.Time { return now }
	})
	for _, code := range []string{"moved-room", "ended-room"} {
		if err := f.reg.UpsertStatic(StaticRoom{Code: code}); err != nil {
			t.Fatal(err)
		}
	}
	f.reg.Rehome("moved-room")
	f.reg.EndRoom("ended-room", wire.RoomEndReasonOperator)

	arrive := func(code string) map[string]error {
		_, join := f.reg.Join(code, wire.RoomHello{Protocol: 1, Nickname: "late"}, Grants{}, nil, newFakeConn())
		_, peek := f.reg.PeekWith(code, false, newFakeConn())
		_, knock := f.reg.Knock(code, "late", netip.MustParseAddr("203.0.113.9"), newFakeConn())
		_, comp := f.reg.JoinCompanion(code, Grants{Companion: &companionBind{}}, newFakeConn())
		return map[string]error{"Join": join, "PeekWith": peek, "Knock": knock, "JoinCompanion": comp}
	}
	for way, err := range arrive("moved-room") {
		if !errors.Is(err, ErrMoved) || !errors.Is(err, ErrNotFound) {
			t.Errorf("%s at a room that just moved = %v, want ErrMoved (an ErrNotFound)", way, err)
		}
	}
	for _, code := range []string{"ended-room", "never-was"} {
		for way, err := range arrive(code) {
			if errors.Is(err, ErrMoved) || !errors.Is(err, ErrNotFound) {
				t.Errorf("%s at %s = %v, want a plain ErrNotFound", way, code, err)
			}
		}
	}

	now = now.Add(MovedHold)
	for way, err := range arrive("moved-room") {
		if errors.Is(err, ErrMoved) || !errors.Is(err, ErrNotFound) {
			t.Errorf("%s after the hold = %v, want a plain ErrNotFound", way, err)
		}
	}
	f.reg.mu.Lock()
	left := len(f.reg.moved)
	f.reg.mu.Unlock()
	if left != 0 {
		t.Errorf("%d moved entries kept past their hold", left)
	}
}

// "Moved" means moved from here and not back. A room this pod re-homed away
// and then got again is here, so if it then really ends, a late arrival is
// told it is gone, not sent to look for it on another pod.
func TestARoomThatCameBackIsNoLongerMoved(t *testing.T) {
	f := newFixture(t, nil)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "came-back"}); err != nil {
		t.Fatal(err)
	}
	f.reg.Rehome("came-back")
	if err := f.reg.UpsertStatic(StaticRoom{Code: "came-back"}); err != nil {
		t.Fatal(err)
	}
	f.reg.EndRoom("came-back", wire.RoomEndReasonOperator)

	_, err := f.reg.Join("came-back", wire.RoomHello{Protocol: 1, Nickname: "late"}, Grants{}, nil, newFakeConn())
	if errors.Is(err, ErrMoved) || !errors.Is(err, ErrNotFound) {
		t.Fatalf("Join at a room that came back and then ended = %v, want a plain ErrNotFound", err)
	}
}
