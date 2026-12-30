package roomcluster

import (
	"context"
	"sync"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/types"

	"github.com/Tuhis/gawk/gawk-server/rooms"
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
