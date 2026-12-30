package roomcluster

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// interruptedRegistry runs something between an adoption's last look at the
// CR and the room's insert.
type interruptedRegistry struct {
	*roomsrv.Registry
	before func()
}

func (r *interruptedRegistry) AdoptDynamic(cr *rooms.Room) bool {
	r.before()
	return r.Registry.AdoptDynamic(cr)
}

func (r *interruptedRegistry) UpsertStatic(def roomsrv.StaticRoom) error {
	r.before()
	return r.Registry.UpsertStatic(def)
}

// The lease or the CR can go while the room is being inserted. Whoever
// noticed found nothing here to drop, so the adoption must: a copy left
// behind is a second home no other pod knows of, which nothing ever ends.
func TestAnAdoptionThatLostItsLeaseKeepsNoCopy(t *testing.T) {
	ctx := context.Background()
	taken := func(cr *rooms.Room) *rooms.Room {
		cr.Status.Lease = &rooms.Lease{Holder: "pod-b", Addr: "pod-b:4433", Generation: firstGen + 9, RenewedAt: ptrTime(time.Now())}
		return cr
	}
	for _, room := range []*rooms.Room{dynamicCR("k7xq2m", nil, nil), staticCR("tuhisroom", nil)} {
		for what, interrupt := range map[string]func(*Store){
			"another pod took it": func(s *Store) { s.observe(nil, roomObject(t, taken(room.DeepCopy()))) },
			"its CR was deleted":  func(s *Store) { s.observeDelete(roomObject(t, room.DeepCopy())) },
		} {
			t.Run(room.Name+": "+what, func(t *testing.T) {
				client := newFakeDynamic(t, roomObject(t, room.DeepCopy()))
				real := roomsrv.NewRegistry(roomsrv.Options{Broadcasts: noBroadcasts{}, EmptyGrace: time.Hour, Log: discardLog})
				reg := &interruptedRegistry{Registry: real}
				a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) {
					o.Registry = reg
					o.OnLeaseLost = real.Rehome
					o.RenewInterval = time.Hour
				})
				reg.before = func() { interrupt(a.Store) }
				if err := a.Adopt(ctx, room.Name); !errors.Is(err, roomsrv.ErrUnavailable) {
					t.Errorf("Adopt = %v, want ErrUnavailable: the client asks again", err)
				}
				if _, held := a.Holding(room.Name); held {
					t.Error("held after losing the lease")
				}
				if real.Has(room.Name) {
					t.Error("a room with no lease behind it was left on the pod")
				}
			})
		}
	}
}
