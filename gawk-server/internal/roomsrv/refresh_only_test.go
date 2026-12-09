package roomsrv

import (
	"errors"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A cluster spec refresh arrives from a goroutine that checked "this pod
// holds the room" some time ago. If the lease was lost since, the room is
// gone from this registry (Rehome) and a refresh that created it again would
// leave a second copy of a room that lives on another pod. RefreshOnly makes
// the check and the write one step under the registry lock.
func TestRefreshOnlyUpdatesAHeldStaticRoomAndNeverCreatesOne(t *testing.T) {
	f := newFixture(t, nil)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", RefreshOnly: true}); err != nil {
		t.Fatalf("refresh of a room this pod does not hold: %v, want a silent no-op", err)
	}
	if f.reg.Has("friends") {
		t.Fatal("a refresh created the room")
	}

	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", MaxParticipants: 5}); err != nil {
		t.Fatal(err)
	}
	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", MaxParticipants: 1, RefreshOnly: true}); err != nil {
		t.Fatal(err)
	}
	f.join(t, "friends", "a", Grants{}, nil)
	if _, err := f.reg.CheckJoin("friends", "", "", false); !errors.Is(err, ErrFull) {
		t.Errorf("CheckJoin after a refresh lowered the cap to 1: %v, want ErrFull", err)
	}

	// The lease is lost: the room leaves this registry, and the refresh that
	// was in flight finds nothing to update.
	f.reg.Rehome("friends")
	if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", RefreshOnly: true}); err != nil {
		t.Fatal(err)
	}
	if f.reg.Has("friends") {
		t.Error("a late refresh recreated a room that moved to another pod")
	}
	if _, err := f.reg.Join("friends", wire.RoomHello{Protocol: 1}, Grants{}, nil, newFakeConn()); !errors.Is(err, ErrMoved) {
		t.Errorf("Join after the move and a late refresh: %v, want ErrMoved", err)
	}
}
