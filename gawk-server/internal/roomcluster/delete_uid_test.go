package roomcluster

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// withUID gives cr the UID the API server would have given it.
func withUID(cr *rooms.Room, uid string) *rooms.Room {
	cr.UID = types.UID(uid)
	return cr
}

// A Room CR deleted and created again under the same code is a new room,
// but the informer delivers the first one's delete to the handlers some
// time after the store has dropped it. A pod that has meanwhile taken the
// new CR (straight from the API, as a join's adoption does) must not let
// that delete end the new room: drop its lease, end its participants with
// "room ended", or tell the transport the room is gone.
func TestALateDeleteOfAnEarlierCRLeavesTheNewRoomAlone(t *testing.T) {
	for _, tc := range []struct {
		name    string
		deleted string
		stays   bool
	}{
		{"the earlier CR", "uid-first", true},
		{"this CR", "uid-second", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := newFakeDynamic(t, roomObject(t, withUID(staticCR("tuhisroom", nil), "uid-second")))
			var mu sync.Mutex
			var gone []string
			b := newTestStore(t, client, "pod-b", newFakeClock(), func(o *Options) {
				o.RenewInterval = time.Hour
				o.OnRoomObserved = func(r *rooms.Room, deleted bool) {
					if deleted {
						mu.Lock()
						gone = append(gone, string(r.UID))
						mu.Unlock()
					}
				}
			})
			if err := b.Adopt(context.Background(), "tuhisroom"); err != nil {
				t.Fatalf("Adopt: %v", err)
			}

			b.observeDelete(roomObject(t, withUID(staticCR("tuhisroom", nil), tc.deleted)))

			_, held := b.Holding("tuhisroom")
			_, _, ended := b.reg.snapshot()
			mu.Lock()
			dispatched := len(gone)
			mu.Unlock()
			if tc.stays {
				if !held || len(ended) != 0 || dispatched != 0 {
					t.Fatalf("a late delete of the earlier CR: held=%v ended=%v dispatched=%d, want the new room untouched", held, ended, dispatched)
				}
				return
			}
			if held || len(ended) != 1 || dispatched != 1 {
				t.Fatalf("the delete of this CR: held=%v ended=%v dispatched=%d, want the room ended", held, ended, dispatched)
			}
		})
	}
}

// A pod that does not hold the room learns of it from its informer. When
// the earlier CR's delete reaches the handlers after the new CR is in the
// cache, it is not news about this room: the transport would otherwise
// close the new room's camera sessions on this pod by code.
func TestALateDeleteIsNotDispatchedOnceTheNewCRIsCached(t *testing.T) {
	withListWatchReflector(t)
	client := newFakeDynamic(t, roomObject(t, withUID(staticCR("tuhisroom", nil), "uid-second")))
	var mu sync.Mutex
	var gone []string
	c := newTestStore(t, client, "pod-c", newFakeClock(), func(o *Options) {
		o.OnRoomObserved = func(r *rooms.Room, deleted bool) {
			if deleted {
				mu.Lock()
				gone = append(gone, string(r.UID))
				mu.Unlock()
			}
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runSynced(t, ctx, client, c.Store)

	c.observeDelete(roomObject(t, withUID(staticCR("tuhisroom", nil), "uid-first")))

	mu.Lock()
	defer mu.Unlock()
	if len(gone) != 0 {
		t.Fatalf("dispatched the earlier CR's delete %v while the new CR is cached", gone)
	}
	if _, _, ended := c.reg.snapshot(); len(ended) != 0 {
		t.Fatalf("ended %v", ended)
	}
}

// A renew that finds the CR gone ends this pod's copy of the room itself.
// It used to forget the lease and leave the room to the informer's delete
// handler, which skips a delete that is not about the CR it holds: with
// the lease already forgotten and the code recreated (and cached), the old
// room would run on, and an adoption here would carry its participants
// into the new one (review of #1192).
func TestARenewThatFindsTheCRGoneEndsTheRoom(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, withUID(staticCR("tuhisroom", nil), "uid-first")))
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if err := a.Adopt(ctx, "tuhisroom"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	if err := a.rooms().Delete(ctx, "tuhisroom", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := a.renewOnce(ctx, "tuhisroom", a.heldLease("tuhisroom")); !errors.Is(err, errLost) {
		t.Fatalf("renewOnce = %v, want errLost", err)
	}
	if _, held := a.Holding("tuhisroom"); held {
		t.Error("still held after the CR went")
	}
	if _, _, ended := a.reg.snapshot(); len(ended) != 1 || ended[0] != "tuhisroom/"+strconv.Itoa(int(wire.RoomEndReasonOperator)) {
		t.Fatalf("ended = %v, want the room ended as the operator's delete", ended)
	}
}

// When a room ends after its CR was deleted, the store deletes "its" CR by
// name; a CR recreated under that code by then is another room, and a
// dynamic one with no lease yet looked like this pod's to delete.
func TestAnEndedRoomDoesNotDeleteTheCRThatReplacedIt(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-first")))
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if err := a.Adopt(ctx, "k7xq2m"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	if err := a.rooms().Delete(ctx, "k7xq2m", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.rooms().Create(ctx, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-second")), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	// The registry ends the room on the first CR's delete and tells the
	// store, as the real one does from EndRoom.
	a.reg.onEnd = func(code string) { a.RoomEnded(code) }
	a.observeDelete(roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-first")))

	if _, _, ended := a.reg.snapshot(); len(ended) != 1 {
		t.Fatalf("ended = %v, want the first room ended", ended)
	}
	if got := getRoom(t, client, "k7xq2m"); got.UID != "uid-second" {
		t.Fatalf("the CR now is %q", got.UID)
	}
}

// The renew's NotFound and the informer's delete can end the same room at
// once. The one that finishes first must not unfence the other's delete of
// "its" CR, or a recreated dynamic CR with no lease yet is deleted after
// all (review of #1192, round 1).
func TestOverlappingEndsKeepTheFenceOnTheRecreatedCR(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-first")))
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if err := a.Adopt(ctx, "k7xq2m"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	if err := a.rooms().Delete(ctx, "k7xq2m", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	h := a.heldLease("k7xq2m")
	if _, err := a.rooms().Create(ctx, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-second")), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	// The renew's end reaches the registry; meanwhile the first CR's delete
	// is handled in full (its EndRoom finds the room already going, as the
	// real registry's second EndRoom does, and tells the store nothing);
	// then the first end tells the store the room ended.
	nested := false // the hook runs again inside, for the delete's EndRoom
	a.reg.onEnd = func(code string) {
		if nested {
			return
		}
		nested = true
		a.observeDelete(roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-first")))
		a.RoomEnded(code)
	}
	a.endGone("k7xq2m", h)

	if got := getRoom(t, client, "k7xq2m"); got.UID != "uid-second" {
		t.Fatalf("the CR now is %q", got.UID)
	}
}

// An adoption can claim the recreated CR while the first CR's room is still
// being ended here. The end's RoomEnded is about the first CR: it must not
// delete the new one (review of #1192, round 1). It still stops the lease
// this pod holds: EndRoom works by code, so the room it ended may be the
// new CR's, and a lease renewing with no room behind it answers every join
// with 404 until it is taken (round 2). Stopped, the next join on this pod
// adopts the room again at once, at a new generation; other pods' joins
// wait for the lease to go stale.
func TestARoomEndDuringAnAdoptionOfTheNewCRKeepsTheCR(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-second")))
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	if err := a.Adopt(context.Background(), "k7xq2m"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	// The first CR's room is departing (its delete is being handled).
	a.mu.Lock()
	departed := a.departLocked("k7xq2m", "uid-first")
	a.mu.Unlock()
	a.RoomEnded("k7xq2m")
	departed()

	if got := getRoom(t, client, "k7xq2m"); got.UID != "uid-second" {
		t.Fatalf("the CR now is %q", got.UID)
	}
	_, held := a.Holding("k7xq2m")
	if held {
		t.Fatal("the lease is still renewing for a room EndRoom may have ended")
	}

	// The next join here adopts the kept CR again, without waiting for
	// the stopped lease to go stale (review of #1192, round 3).
	before := getRoom(t, client, "k7xq2m").Status.Lease.Generation
	if err := a.Adopt(context.Background(), "k7xq2m"); err != nil {
		t.Fatalf("re-Adopt: %v", err)
	}
	if gen, held := a.Holding("k7xq2m"); !held || gen <= before {
		t.Fatalf("after re-adoption: held=%v generation=%d, want held above %d", held, gen, before)
	}
}

// Unreserve gives back the CR Reserve just created: its own held lease's,
// whatever room of that code is departing meanwhile (review of #1192,
// round 2). Fenced on a departing UID instead, the reservation was neither
// deleted nor released and counted against -max-rooms.
func TestUnreserveGivesBackItsOwnCRDuringADeparture(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, withUID(dynamicCR("k7xq2m", nil, nil), "uid-second")))
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if err := a.Adopt(ctx, "k7xq2m"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	a.mu.Lock()
	departed := a.departLocked("k7xq2m", "uid-first")
	a.mu.Unlock()
	a.Unreserve(ctx, "k7xq2m")
	departed()

	if _, err := a.rooms().Get(ctx, "k7xq2m", metav1.GetOptions{}); err == nil {
		t.Fatal("the reservation's CR is still there")
	}
}
