package roomcluster

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// R97 AJ2/AJ4 (docs/100 D13, D26): the admission state on the Room CR.

func askStaticCR(name string) *rooms.Room {
	r := staticCR(name, nil)
	r.Spec.Cameras = true
	r.Spec.AskToJoin = true
	return r
}

// The heartbeat rides the renewal only while the registry says the room is
// occupied; a Claim that does not advance the epoch never writes it.
func TestRenewStampsLastOccupiedOnlyWhileOccupied(t *testing.T) {
	clock := newFakeClock()
	cr := askStaticCR("family")
	// Occupied ten seconds ago: inside the grace, so the claim keeps the
	// period and its stamp.
	before := metav1.NewTime(clock.Now().Add(-10 * time.Second))
	cr.Status.LastOccupied = &before
	client := newFakeDynamic(t, roomObject(t, cr))
	var occupied atomic.Bool
	s := newTestStore(t, client, "pod-a", clock, func(o *Options) {
		o.Occupied = func(string) bool { return occupied.Load() }
	})
	if _, err := s.Claim(context.Background(), "family", false); err != nil {
		t.Fatal(err)
	}
	unchanged := func() bool {
		st := getRoom(t, client, "family").Status
		return st.LastOccupied != nil && st.LastOccupied.Time.Equal(before.Time) && st.PassEpoch == 0
	}
	if !unchanged() {
		t.Fatalf("Claim wrote lastOccupied or advanced: %+v", getRoom(t, client, "family").Status)
	}
	time.Sleep(80 * time.Millisecond)
	if !unchanged() {
		t.Fatal("an empty room's renewal stamped lastOccupied")
	}
	occupied.Store(true)
	waitFor(t, 5*time.Second, func() bool {
		st := getRoom(t, client, "family").Status
		return st.LastOccupied != nil && st.LastOccupied.Time.After(before.Time)
	}, "the heartbeat")
}

// The claim advances a static camera room whose open period ended, in its
// own write, reading the pre-claim lease when lastOccupied was never set;
// a recent heartbeat keeps the epoch.
func TestClaimAdvancesADueEpoch(t *testing.T) {
	clock := newFakeClock()
	stale := metav1.NewTime(clock.Now().Add(-10 * time.Minute))
	fresh := metav1.NewTime(clock.Now().Add(-10 * time.Second))

	due := askStaticCR("due")
	due.Status = rooms.RoomStatus{PassEpoch: 4, PassesRevoked: []uint32{9}, AskToJoin: &rooms.AskToJoinOverride{On: false, Spec: true},
		Lease: &rooms.Lease{Holder: "pod-x", Generation: 2, RenewedAt: &stale}}
	recent := askStaticCR("recent")
	recent.Status = rooms.RoomStatus{PassEpoch: 4, LastOccupied: &fresh, PassesRevoked: []uint32{9},
		Lease: &rooms.Lease{Holder: "pod-x", Generation: 2, RenewedAt: &stale}}
	call := dynamicCR("k7xq2p", &rooms.Lease{Holder: "pod-x", Generation: 1, RenewedAt: &stale}, nil)
	call.Spec.Cameras, call.Spec.AskToJoin = true, true

	client := newFakeDynamic(t, roomObject(t, due), roomObject(t, recent), roomObject(t, call))
	s := newTestStore(t, client, "pod-a", clock, nil)
	for _, code := range []string{"due", "recent", "k7xq2p"} {
		if _, err := s.Claim(context.Background(), code, true); err != nil {
			t.Fatalf("Claim(%s): %v", code, err)
		}
	}
	// The advance starts the new period now (review of #965, finding 1).
	if st := getRoom(t, client, "due").Status; st.PassEpoch != 5 || st.PassesRevoked != nil || st.AskToJoin != nil ||
		st.LastOccupied == nil || !st.LastOccupied.Time.Equal(clock.Now().Truncate(time.Second)) {
		t.Fatalf("a due room after the claim: %+v", st)
	}
	if st := getRoom(t, client, "recent").Status; st.PassEpoch != 4 || len(st.PassesRevoked) != 1 {
		t.Fatalf("a recently occupied room advanced: %+v", st)
	}
	if st := getRoom(t, client, "k7xq2p").Status; st.PassEpoch != 0 {
		t.Fatalf("a call advanced: %+v", st)
	}
}

// Advance re-runs its check against the CR it read, does nothing for an
// epoch that already moved, and clears the period's state in one write.
func TestAdvance(t *testing.T) {
	clock := newFakeClock()
	cr := askStaticCR("family")
	// Occupied a moment ago: the claim itself does not advance it.
	recent := metav1.NewTime(clock.Now())
	cr.Status = rooms.RoomStatus{PassEpoch: 2, PassesRevoked: []uint32{7}, AskToJoin: &rooms.AskToJoinOverride{On: true}, LastOccupied: &recent}
	client := newFakeDynamic(t, roomObject(t, cr))
	s := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if _, _, err := s.Advance(ctx, "family", 2, func(*time.Time) bool { return true }); !errors.Is(err, errLost) {
		t.Fatalf("not the home: %v", err)
	}
	if _, err := s.Claim(ctx, "family", false); err != nil {
		t.Fatal(err)
	}
	if e, adv, err := s.Advance(ctx, "family", 2, func(*time.Time) bool { return false }); err != nil || adv || e != 2 {
		t.Fatalf("not due: %d %v %v", e, adv, err)
	}
	if e, adv, err := s.Advance(ctx, "family", 2, func(*time.Time) bool { return true }); err != nil || !adv || e != 3 {
		t.Fatalf("due: %d %v %v", e, adv, err)
	}
	if st := getRoom(t, client, "family").Status; st.PassEpoch != 3 || st.PassesRevoked != nil || st.AskToJoin != nil {
		t.Fatalf("after the advance: %+v", st)
	}
	if e, adv, err := s.Advance(ctx, "family", 2, func(*time.Time) bool { return true }); err != nil || adv || e != 3 {
		t.Fatalf("a second advance from the old epoch: %d %v %v", e, adv, err)
	}
}

// Revoke and SetOverride write through the home's fence; a full list
// refuses the removal.
func TestRevokeAndOverride(t *testing.T) {
	clock := newFakeClock()
	cr := askStaticCR("family")
	cr.Status.PassEpoch = 3
	recent := metav1.NewTime(clock.Now())
	cr.Status.LastOccupied = &recent
	client := newFakeDynamic(t, roomObject(t, cr))
	s := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if err := s.Revoke(ctx, "family", 3, 1); !errors.Is(err, errLost) {
		t.Fatalf("not the home: %v", err)
	}
	if _, err := s.Claim(ctx, "family", false); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uint32{5, 6, 5} {
		if err := s.Revoke(ctx, "family", 3, id); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Revoke(ctx, "family", 2, 8); err != nil {
		t.Fatalf("a moot revocation: %v", err)
	}
	if st := getRoom(t, client, "family").Status; len(st.PassesRevoked) != 2 {
		t.Fatalf("revoked = %v", st.PassesRevoked)
	}
	if err := s.SetOverride(ctx, "family", &rooms.AskToJoinOverride{On: false, Spec: true}); err != nil {
		t.Fatal(err)
	}
	r := getRoom(t, client, "family")
	if r.Status.AskToJoin == nil || r.AskToJoinOn() {
		t.Fatalf("override = %+v", r.Status.AskToJoin)
	}
	full := make([]uint32, rooms.MaxPassesRevoked)
	for i := range full {
		full[i] = uint32(100 + i)
	}
	if err := s.patchStatus(ctx, "family", func(st *rooms.RoomStatus) { st.PassesRevoked = full }); err != nil {
		t.Fatal(err)
	}
	if err := s.Revoke(ctx, "family", 3, 1); !errors.Is(err, errRevokedFull) {
		t.Fatalf("a full list: %v", err)
	}
}

// Adoption seeds the registry from the CR as the claim left it.
func TestAdoptSeedsTheAskState(t *testing.T) {
	clock := newFakeClock()
	cr := askStaticCR("family")
	cr.Status.PassEpoch = 6
	cr.Status.PassesRevoked = []uint32{3}
	client := newFakeDynamic(t, roomObject(t, cr))
	s := newTestStore(t, client, "pod-a", clock, nil)
	if err := s.Adopt(context.Background(), "family"); err != nil {
		t.Fatal(err)
	}
	ups, _, _ := s.reg.snapshot()
	if len(ups) != 1 {
		t.Fatalf("upserts = %d", len(ups))
	}
	// Never occupied, no lease before: the claim advanced it.
	if a := ups[0].Ask; !a.AskToJoin || a.PassEpoch != 7 || len(a.PassesRevoked) != 0 {
		t.Fatalf("seeded ask state = %+v", a)
	}
}
