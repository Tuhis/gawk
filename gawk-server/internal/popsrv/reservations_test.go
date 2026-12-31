package popsrv

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	coordv1 "k8s.io/api/coordination/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
)

// R74 PP8 (docs/76 item 14): the Reservations a link-home pod drives, over
// the cluster Lease registry and, single-pod, in memory. Both honour one
// contract; it runs against each.

func waitFor(t *testing.T, timeout time.Duration, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// leaseWatchRegistered: the fake tracker replays nothing to a late watch,
// so the cache tests wait for the informer's watch before writing.
func leaseWatchRegistered(cs *fake.Clientset) <-chan struct{} {
	registered := make(chan struct{})
	var once sync.Once
	gvr := coordv1.SchemeGroupVersion.WithResource("leases")
	cs.PrependWatchReactor("leases", func(action k8stesting.Action) (bool, watch.Interface, error) {
		w, err := cs.Tracker().Watch(gvr, action.GetNamespace())
		if err != nil {
			return false, nil, err
		}
		once.Do(func() { close(registered) })
		return true, w, nil
	})
	return registered
}

type reservationsFixture struct {
	res Reservations
	// cs is the cluster's control plane; nil for the in-memory set.
	cs *fake.Clientset
	// settle waits until the non-blocking reads reflect the writes so far.
	settle func(t *testing.T, cond func() bool, what string)
}

func newClusterFixture(t *testing.T) reservationsFixture {
	t.Helper()
	cs := fake.NewClientset()
	watching := leaseWatchRegistered(cs)
	coord, err := cluster.New(cluster.Options{
		Client:         cs,
		Namespace:      "gawk",
		PodName:        "pod-a",
		AdvertiseAddr:  "pod-a:4433",
		BroadcastGrace: 5 * time.Minute,
		Log:            slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("cluster.New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go coord.Run(ctx)
	<-watching
	if !coord.WaitLeaseSync(ctx) {
		t.Fatal("WaitLeaseSync")
	}
	return reservationsFixture{
		res: NewClusterReservations(coord),
		cs:  cs,
		settle: func(t *testing.T, cond func() bool, what string) {
			t.Helper()
			waitFor(t, 15*time.Second, cond, what)
		},
	}
}

func newMemFixture(*testing.T) reservationsFixture {
	return reservationsFixture{
		res: NewMemReservations(),
		settle: func(t *testing.T, cond func() bool, what string) {
			t.Helper()
			if !cond() {
				t.Fatalf("in-memory reservations: %s", what)
			}
		},
	}
}

func eachReservations(t *testing.T, fn func(t *testing.T, f reservationsFixture)) {
	t.Run("cluster", func(t *testing.T) { fn(t, newClusterFixture(t)) })
	t.Run("memory", func(t *testing.T) { fn(t, newMemFixture(t)) })
}

func reserve(t *testing.T, r Reservations, id, pop string, limit int, want string) {
	t.Helper()
	got, err := r.Reserve(context.Background(), id, pop, limit)
	if err != nil {
		t.Fatalf("Reserve(%s, %s): %v", id, pop, err)
	}
	if got != want {
		t.Fatalf("Reserve(%s, %s, limit %d) = %q, want %q", id, pop, limit, got, want)
	}
}

func TestReservationsReserveConflictAndLimit(t *testing.T) {
	eachReservations(t, func(t *testing.T, f reservationsFixture) {
		reserve(t, f.res, "K7XQ2M", "lan-party", 2, poplink.ReservedOK)
		// The same ID again is ok for this PoP (a relink re-reserves what
		// it holds, at its limit too) and a collision for another.
		reserve(t, f.res, "K7XQ2M", "lan-party", 2, poplink.ReservedOK)
		reserve(t, f.res, "K7XQ2M", "attic", 2, poplink.ReservedConflict)
		reserve(t, f.res, "ABC234", "lan-party", 2, poplink.ReservedOK)
		reserve(t, f.res, "K7XQ2M", "lan-party", 2, poplink.ReservedOK)
		// The PoP's own limit binds on its count, not on anyone else's.
		reserve(t, f.res, "DEF567", "lan-party", 2, poplink.ReservedLimit)
		reserve(t, f.res, "DEF567", "attic", 2, poplink.ReservedOK)
		// 0 is unlimited.
		reserve(t, f.res, "GHJ789", "lan-party", 0, poplink.ReservedOK)

		f.settle(t, func() bool {
			return slices.Equal(f.res.List("lan-party"), []string{"ABC234", "GHJ789", "K7XQ2M"})
		}, "List(lan-party) sorted")
		f.settle(t, func() bool { pop, ok := f.res.Owner("DEF567"); return ok && pop == "attic" }, "Owner(DEF567)")
		if _, ok := f.res.Owner("MNP234"); ok {
			t.Error("Owner of an unreserved ID")
		}
	})
}

func TestReservationsReleaseAndReleaseAll(t *testing.T) {
	eachReservations(t, func(t *testing.T, f reservationsFixture) {
		ctx := context.Background()
		for _, id := range []string{"K7XQ2M", "ABC234", "GHJ789"} {
			reserve(t, f.res, id, "lan-party", 0, poplink.ReservedOK)
		}
		reserve(t, f.res, "DEF567", "attic", 0, poplink.ReservedOK)

		// Another PoP cannot release it; a missing one is a no-op.
		if err := f.res.Release(ctx, "DEF567", "lan-party"); !errors.Is(err, cluster.ErrReserved) {
			t.Errorf("cross-PoP Release = %v, want cluster.ErrReserved", err)
		}
		if err := f.res.Release(ctx, "MNP234", "lan-party"); err != nil {
			t.Errorf("Release of a missing reservation = %v, want nil", err)
		}
		if err := f.res.Release(ctx, "K7XQ2M", "lan-party"); err != nil {
			t.Fatalf("Release: %v", err)
		}
		f.settle(t, func() bool { _, ok := f.res.Owner("K7XQ2M"); return !ok }, "released ID unowned")

		// Revoke: every reservation of the PoP goes, the other PoP's stays.
		if err := f.res.ReleaseAll(ctx, "lan-party"); err != nil {
			t.Fatalf("ReleaseAll: %v", err)
		}
		f.settle(t, func() bool { return len(f.res.List("lan-party")) == 0 }, "lan-party emptied")
		f.settle(t, func() bool { pop, ok := f.res.Owner("DEF567"); return ok && pop == "attic" }, "attic's reservation kept")
		// The freed IDs are reservable again.
		reserve(t, f.res, "ABC234", "attic", 0, poplink.ReservedOK)
	})
}

// RenewAll is what keeps a dormant reservation off the janitor (cluster
// side: TestJanitorKeepsRenewedReservations); here, that it reaches the
// Lease and leaves other PoPs' alone.
func TestClusterReservationsRenewAll(t *testing.T) {
	f := newClusterFixture(t)
	ctx := context.Background()
	reserve(t, f.res, "K7XQ2M", "lan-party", 0, poplink.ReservedOK)
	reserve(t, f.res, "DEF567", "attic", 0, poplink.ReservedOK)
	renewTime := func(id string) time.Time {
		l, err := f.cs.CoordinationV1().Leases("gawk").Get(ctx, "gawk-bc-"+strings.ToLower(id), metav1.GetOptions{})
		if err != nil {
			t.Fatalf("get %s: %v", id, err)
		}
		return l.Spec.RenewTime.Time
	}
	before, other := renewTime("K7XQ2M"), renewTime("DEF567")
	time.Sleep(10 * time.Millisecond)
	if err := f.res.RenewAll(ctx, "lan-party"); err != nil {
		t.Fatalf("RenewAll: %v", err)
	}
	if !renewTime("K7XQ2M").After(before) {
		t.Error("RenewAll did not bump the PoP's reservation")
	}
	if !renewTime("DEF567").Equal(other) {
		t.Error("RenewAll touched another PoP's reservation")
	}
	if err := NewMemReservations().RenewAll(ctx, "lan-party"); err != nil {
		t.Errorf("in-memory RenewAll = %v, want nil", err)
	}
}

// unsyncedClusterReservations is the cluster set on a coordinator whose
// lease informer has not synced (a pod that just started), so Owner misses
// for everything.
func unsyncedClusterReservations(t *testing.T, cs *fake.Clientset) Reservations {
	t.Helper()
	coord, err := cluster.New(cluster.Options{
		Client: cs, Namespace: "gawk", PodName: "pod-b", AdvertiseAddr: "pod-b:4433",
		BroadcastGrace: 5 * time.Minute, Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatalf("cluster.New: %v", err)
	}
	return NewClusterReservations(coord)
}

// A PoP relinking onto a pod whose lease cache has not synced re-reserves
// what it holds: that is still ok, at its limit too, never a conflict that
// would strand the reservation.
func TestClusterReReserveOfAPoPsOwnIDIsOKWithoutTheCache(t *testing.T) {
	cs := fake.NewClientset()
	res := unsyncedClusterReservations(t, cs)
	ctx := context.Background()
	for _, id := range []string{"K7XQ2M", "M3PQ7R"} {
		if got, err := res.Reserve(ctx, id, "lan-party", 2); err != nil || got != poplink.ReservedOK {
			t.Fatalf("Reserve(%s) = %q, %v", id, got, err)
		}
	}
	if _, ok := res.Owner("K7XQ2M"); ok {
		t.Fatal("the fixture's cache is synced; the test needs a miss")
	}
	if got, err := res.Reserve(ctx, "K7XQ2M", "lan-party", 2); err != nil || got != poplink.ReservedOK {
		t.Fatalf("re-Reserve of its own ID at the limit = %q, %v; want ok", got, err)
	}
	if got, err := res.Reserve(ctx, "K7XQ2M", "other-pop", 2); err != nil || got != poplink.ReservedConflict {
		t.Fatalf("another PoP's Reserve of it = %q, %v; want conflict", got, err)
	}
}

// spec.limits.maxBroadcasts holds under concurrent reserve records (each
// is its own goroutine on the link-home pod): the count and the create
// are one step.
func TestClusterReserveHoldsTheLimitUnderConcurrentMints(t *testing.T) {
	cs := fake.NewClientset()
	// Widen the window between the count and the create.
	cs.PrependReactor("list", "leases", func(k8stesting.Action) (bool, runtime.Object, error) {
		time.Sleep(20 * time.Millisecond)
		return false, nil, nil
	})
	res := unsyncedClusterReservations(t, cs)
	ids := []string{"AAAA22", "BBBB33", "CCCC44", "DDDD55", "EEEE66", "FFFF77"}
	var wg sync.WaitGroup
	var mu sync.Mutex
	ok := 0
	for _, id := range ids {
		wg.Go(func() {
			got, err := res.Reserve(context.Background(), id, "lan-party", 3)
			if err != nil {
				t.Errorf("Reserve(%s): %v", id, err)
			}
			if got == poplink.ReservedOK {
				mu.Lock()
				ok++
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	if ok != 3 {
		t.Fatalf("%d reservations answered ok, want the limit of 3", ok)
	}
}
