package roomsrv

import (
	"reflect"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 (docs/103 D18, review finding on #1114): in a room without cameras
// every participant is still told who attached each stream, so a person's
// block reaches their stream.
func TestStreamOwnersReachEveryoneInARoomWithoutCameras(t *testing.T) {
	f := newFixture(t, nil)
	res := f.mint(t, "ABCDEF")
	streamer, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	_, vc := f.join(t, res.Code, "watcher", Grants{}, nil)
	vc.nextState(t)

	f.attachOwn(t, streamer, vc, "GHJKMN")
	want := []wire.RoomStreamOwner{{BroadcastID: "GHJKMN", ParticipantID: streamer.ID()}}
	if e := vc.nextEvent(t, wire.RoomEventStreamOwners); !reflect.DeepEqual(e.StreamOwners, want) {
		t.Fatalf("pushed owners = %+v", e.StreamOwners)
	}

	// A later joiner gets the list right behind its RoomState, and so does
	// a resync.
	late, lc := f.join(t, res.Code, "late", Grants{}, nil)
	lc.nextState(t)
	if e := lc.nextEvent(t, wire.RoomEventStreamOwners); !reflect.DeepEqual(e.StreamOwners, want) {
		t.Fatalf("joiner's owners = %+v", e.StreamOwners)
	}
	late.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	lc.nextState(t)
	if e := lc.nextEvent(t, wire.RoomEventStreamOwners); !reflect.DeepEqual(e.StreamOwners, want) {
		t.Fatalf("resync's owners = %+v", e.StreamOwners)
	}

	// The owner leaving empties it, and everyone is told.
	streamer.Leave()
	if e := vc.nextEvent(t, wire.RoomEventStreamOwners); len(e.StreamOwners) != 0 {
		t.Fatalf("after the owner left = %+v", e.StreamOwners)
	}
}
