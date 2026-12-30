package roomcluster

import (
	"context"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// A Room CR deleted and created again under the same code is a new room:
// its participant IDs start at 1 again, so its home epoch (the lease
// generation) must not be one the first room had, or a report incident from
// the first room's life names whoever now holds that participant ID
// (docs/103 D15). Static rooms reach this when an operator recreates the CR;
// dynamic codes when one is minted again after the first room ended.
func TestARecreatedRoomCRStartsAtANewEpoch(t *testing.T) {
	for _, tc := range []struct {
		name string
		cr   func() *rooms.Room
		take func(*testing.T, context.Context, *testStore, *rooms.Room)
	}{
		{"static", func() *rooms.Room { return staticCR("tuhisroom", nil) },
			func(t *testing.T, ctx context.Context, s *testStore, cr *rooms.Room) {
				if _, err := s.rooms().Create(ctx, roomObject(t, cr), metav1.CreateOptions{}); err != nil {
					t.Fatalf("create: %v", err)
				}
				if err := s.Adopt(ctx, cr.Name); err != nil {
					t.Fatalf("Adopt: %v", err)
				}
			}},
		{"dynamic", func() *rooms.Room {
			cr := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic}}
			cr.Name = "k7xq2m"
			cr.Status.CreatorTokenFingerprint = "fp"
			return cr
		},
			func(t *testing.T, ctx context.Context, s *testStore, cr *rooms.Room) {
				if err := s.Reserve(ctx, cr); err != nil {
					t.Fatalf("Reserve: %v", err)
				}
			}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			withListWatchReflector(t)
			client := newFakeDynamic(t)
			clock := newFakeClock()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			a := newTestStore(t, client, "pod-a", clock, nil)
			// pod-b takes the recreated CR only once its own handler has
			// seen the first one deleted. observeDelete tells two CRs of
			// one code apart by UID, and the fake API server gives them
			// none, so here a delete handled after the take would end the
			// new room.
			deleted := make(chan string, 4)
			b := newTestStore(t, client, "pod-b", clock, func(o *Options) {
				o.OnRoomObserved = func(r *rooms.Room, gone bool) {
					if gone {
						deleted <- r.Name
					}
				}
			})
			runSynced(t, ctx, client, a.Store)
			runSynced(t, ctx, client, b.Store)

			cr := tc.cr()
			tc.take(t, ctx, a, cr.DeepCopy())
			first, held := a.Epoch(cr.Name)
			if !held {
				t.Fatal("pod-a does not hold the first room")
			}

			if err := a.rooms().Delete(ctx, cr.Name, metav1.DeleteOptions{}); err != nil {
				t.Fatalf("delete: %v", err)
			}
			select {
			case name := <-deleted:
				if name != cr.Name {
					t.Fatalf("pod-b saw %q deleted", name)
				}
			case <-time.After(15 * time.Second):
				t.Fatal("pod-b never handled the delete")
			}
			clock.Advance(time.Second)

			tc.take(t, ctx, b, cr.DeepCopy())
			second, held := b.Epoch(cr.Name)
			if !held {
				t.Fatal("pod-b does not hold the recreated room")
			}
			if second == first {
				t.Fatalf("the recreated room's epoch is %d, the first room's: a report from the first names its participants", second)
			}
			if second < first {
				t.Errorf("the recreated room's epoch %d is below the first room's %d", second, first)
			}
		})
	}
}
