package popsrv

import (
	"context"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
)

// A reservation a PoP no longer holds must not outlive the PoP's next
// (re)link. The release record is the only thing that gave one back, and it
// is lost whenever the link is down as the broadcast ends, or the relay
// restarts; home renews every reservation of the PoP by label, so a lost
// one counted against spec.limits.maxBroadcasts until the Pop was revoked.
// The held record is the PoP saying what it has; home drops the rest.
func TestHeldRecordReleasesWhatThePoPNoLongerHas(t *testing.T) {
	r := hub.NewRegistry(harnessLog(t), hub.Options{})
	h := newUnitHome(t, func(o *Options) { o.Registry = r })
	res := NewMemReservations()
	h.m.StartUplink(UplinkOptions{Reservations: res})
	_, c, _ := h.up(t, poplink.Hello{})

	mustWrite(t, c, poplink.Reserve{IDs: []string{"K7XQ2M", "ABC234", "DEF567"}})
	for range 3 {
		next(t, c)
	}
	// Another PoP's reservation is not this one's to give back.
	if _, err := res.Reserve(context.Background(), "XYZ789", "other", 0); err != nil {
		t.Fatal(err)
	}

	mustWrite(t, c, poplink.Held{IDs: []string{"ABC234"}})
	WaitFor(t, "the reservations the PoP no longer holds to be released", func() bool {
		return slices.Equal(res.List("lan"), []string{"ABC234"})
	})
	if owner, ok := res.Owner("XYZ789"); !ok || owner != "other" {
		t.Fatalf("another PoP's reservation: owner %q, %v", owner, ok)
	}

	// A PoP that restarted holds nothing.
	mustWrite(t, c, poplink.Held{})
	WaitFor(t, "an empty held record to release everything", func() bool {
		return len(res.List("lan")) == 0
	})
}

// slowReservations makes the first Reserve slow, which is all it takes for
// a release handled on its own goroutine to overtake it.
type slowReservations struct {
	Reservations
	once    sync.Once
	entered chan struct{}
	release chan struct{}
}

func (s *slowReservations) Reserve(ctx context.Context, id, pop string, limit int) (string, error) {
	s.once.Do(func() {
		close(s.entered)
		<-s.release
	})
	return s.Reservations.Reserve(ctx, id, pop, limit)
}

// One PoP's reserve and release records are handled in the order they
// arrived. Each used to run on a goroutine of its own, so a release could
// overtake the reserve before it (the PoP gives up on a slow reserve after
// two seconds and the broadcast may end): the reservation was then made
// after its release, and held for good.
func TestReserveAndReleaseAreHandledInOrder(t *testing.T) {
	r := hub.NewRegistry(harnessLog(t), hub.Options{})
	h := newUnitHome(t, func(o *Options) { o.Registry = r })
	mem := NewMemReservations()
	slow := &slowReservations{Reservations: mem, entered: make(chan struct{}), release: make(chan struct{})}
	h.m.StartUplink(UplinkOptions{Reservations: slow})
	_, c, _ := h.up(t, poplink.Hello{})

	mustWrite(t, c, poplink.Reserve{IDs: []string{"K7XQ2M"}})
	<-slow.entered
	mustWrite(t, c, poplink.Release{IDs: []string{"K7XQ2M"}})
	// Long enough for the release to run first, if it can.
	time.Sleep(100 * time.Millisecond)
	close(slow.release)
	next(t, c) // the reserved answer

	WaitFor(t, "the release that followed the reserve to take effect", func() bool {
		_, held := mem.Owner("K7XQ2M")
		return !held
	})
}
