package roomcluster

// One adoption at a time per code. After a drain every reconnecting client
// lands on some pod at once, and each of them asked for the room to be
// adopted: a claim accepts a live lease this pod already holds, so every one
// of them bumped the generation, ran out of retries (a 503), or had the
// informer report this pod's own newer lease as a take, which closed everyone
// who had just joined.

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// parkingRegistry holds every dynamic adoption at the registry insert until
// released, so a test can look at the store while one is in flight.
type parkingRegistry struct {
	recordingRegistry
	arrived chan struct{}
	gate    chan struct{}
}

func newParkingRegistry() *parkingRegistry {
	return &parkingRegistry{arrived: make(chan struct{}, 16), gate: make(chan struct{})}
}

func (r *parkingRegistry) AdoptDynamic(cr *rooms.Room) bool {
	r.arrived <- struct{}{}
	<-r.gate
	return r.recordingRegistry.AdoptDynamic(cr)
}

func arrivedWithin(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(15 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func adoptErr(t *testing.T, ch <-chan error, what string) error {
	t.Helper()
	select {
	case err := <-ch:
		return err
	case <-time.After(15 * time.Second):
		t.Fatalf("%s never returned", what)
		return nil
	}
}

func TestConcurrentJoinsAdoptARoomOnce(t *testing.T) {
	withListWatchReflector(t)
	clock := newFakeClock()
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", &rooms.Lease{Generation: 1, RenewedAt: ptrTime(clock.Now())}, nil)))
	// An API server is not instant; this is what lets the joins overlap.
	client.PrependReactor("*", "rooms", func(k8stesting.Action) (bool, runtime.Object, error) {
		time.Sleep(2 * time.Millisecond)
		return false, nil, nil
	})
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runSynced(t, ctx, client, a.Store)

	var wg sync.WaitGroup
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := a.Adopt(ctx, "k7xq2m"); err != nil {
				t.Errorf("Adopt: %v", err)
			}
		}()
	}
	wg.Wait()

	if gen := getRoom(t, client, "k7xq2m").Status.Lease.Generation; gen != 2 {
		t.Errorf("generation = %d after six joins, want one claim (2)", gen)
	}
	if _, adopted, _ := a.reg.snapshot(); len(adopted) != 1 {
		t.Errorf("the registry adopted the room %d times, want once", len(adopted))
	}
	// Long enough for the informer to deliver this pod's own write.
	waitFor(t, 15*time.Second, func() bool {
		r, ok := a.Lookup("k7xq2m")
		return ok && r.Status.Lease.Generation == 2
	}, "the claim to reach the cache")
	select {
	case code := <-a.lost:
		t.Errorf("OnLeaseLost(%q): the pod lost the room to itself", code)
	default:
	}
}

// The informer can deliver this pod's own claim before the store has
// recorded it. A lease naming this pod is never a take by another one;
// renewOnce, which reads the CR itself, settles a true mismatch.
func TestAnOwnNewerGenerationIsNotATake(t *testing.T) {
	a := heldRoom(t)
	gen, _ := a.Holding("k7xq2m")
	a.observe(nil, roomObject(t, dynamicCR("k7xq2m", &rooms.Lease{Holder: "pod-a", Addr: "pod-a:4433", Generation: gen + 1}, nil)))
	if _, held := a.Holding("k7xq2m"); !held {
		t.Error("the pod dropped a room it holds, on a view of its own write")
	}
	select {
	case code := <-a.lost:
		t.Errorf("OnLeaseLost fired for %q", code)
	default:
	}
}

// A pod restarted under the same name finds its predecessor's lease still
// live and naming it. It holds nothing, so it claims, at a new generation:
// the predecessor's tickets and passes are not this process's.
func TestARestartedPodClaimsItsPredecessorsLease(t *testing.T) {
	clock := newFakeClock()
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m",
		&rooms.Lease{Holder: "pod-a", Addr: "pod-a:4433", Generation: 4, RenewedAt: ptrTime(clock.Now())}, nil)))
	a := newTestStore(t, client, "pod-a", clock, nil)
	if err := a.Adopt(context.Background(), "k7xq2m"); err != nil {
		t.Fatal(err)
	}
	if gen, held := a.Holding("k7xq2m"); !held || gen != 5 {
		t.Errorf("Holding = %d,%v, want 5,true", gen, held)
	}
}

// Until the registry has the room, this pod does not report it held: a join
// that believed it would find no room and answer 404. It adopts instead, and
// so waits for the adoption under way.
func TestARoomIsNotHeldUntilTheRegistryHasIt(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", nil, nil)))
	reg := newParkingRegistry()
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.Registry = reg })
	first := make(chan error, 1)
	go func() { first <- a.Adopt(context.Background(), "k7xq2m") }()
	arrivedWithin(t, reg.arrived, "the registry insert")

	if _, held := a.Holding("k7xq2m"); held {
		t.Error("held before the registry has the room")
	}
	// The registry itself needs the generation while it inserts the room.
	if epoch, ok := a.Epoch("K7XQ2M"); !ok || epoch != 1 {
		t.Errorf("Epoch during the insert = %d,%v, want 1,true", epoch, ok)
	}
	second := make(chan error, 1)
	go func() { second <- a.Adopt(context.Background(), "k7xq2m") }()
	select {
	case err := <-second:
		t.Errorf("a second join did not wait for the adoption under way (err=%v)", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(reg.gate)
	for _, ch := range []chan error{first, second} {
		if err := adoptErr(t, ch, "Adopt"); err != nil {
			t.Errorf("Adopt: %v", err)
		}
	}
	if _, held := a.Holding("k7xq2m"); !held {
		t.Error("not held after the adoption")
	}
}

// The adoption runs under the first join's request. When that client goes
// away, the ones waiting must not be refused for it: one of them adopts.
func TestAWaitingJoinSurvivesTheFirstOnesDeparture(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", nil, nil)))
	var gets atomic.Int32
	arrived, gate := make(chan struct{}, 1), make(chan struct{})
	a := newTestStore(t, client, "pod-a", newFakeClock(), nil)
	a.opts.Client = &ctxRooms{Interface: client, before: func(ctx context.Context) error {
		if gets.Add(1) > 1 {
			return nil
		}
		arrived <- struct{}{}
		<-gate
		return ctx.Err()
	}}
	leaderCtx, leave := context.WithCancel(context.Background())
	first := make(chan error, 1)
	go func() { first <- a.Adopt(leaderCtx, "k7xq2m") }()
	arrivedWithin(t, arrived, "the first join's read")
	second := make(chan error, 1)
	go func() { second <- a.Adopt(context.Background(), "k7xq2m") }()
	time.Sleep(50 * time.Millisecond) // let it start waiting
	leave()
	close(gate)
	if err := adoptErr(t, first, "the first join"); err == nil {
		t.Error("a cancelled join adopted the room")
	}
	if err := adoptErr(t, second, "the second join"); err != nil {
		t.Errorf("the second join was refused for the first one's departure: %v", err)
	}

	// A waiter that leaves stops waiting.
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	a.mu.Lock()
	a.adopting["other1"] = &adoption{done: make(chan struct{})}
	a.mu.Unlock()
	if err := a.Adopt(gone, "other1"); !errors.Is(err, context.Canceled) {
		t.Errorf("a cancelled waiter returned %v", err)
	}
}

// The voice keeper and a join meet on one room: one adoption, and the room
// is homed for whoever claimed it first.
func TestAJoinAndTheVoiceKeeperShareOneAdoption(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, staticCR("tuhisroom", nil)))
	a := newTestStore(t, client, "pod-a", newFakeClock(), nil)
	var wg sync.WaitGroup
	for _, adopt := range []func(context.Context, string) error{a.Adopt, a.AdoptVoice, a.Adopt, a.AdoptVoice} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := adopt(context.Background(), "tuhisroom"); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if ups, _, _ := a.reg.snapshot(); len(ups) != 1 {
		t.Errorf("%d upserts, want one", len(ups))
	}
	if gen, _ := a.Holding("tuhisroom"); gen != 1 {
		t.Errorf("generation = %d, want 1", gen)
	}
}

// A take by another pod is dispatched (OnLeaseLost drops the local copy)
// before this pod may adopt the room again: an adoption that overtook the
// dispatch would find the old copy present, keep it, and lose it to the
// dispatch a moment later, holding a lease on a room it does not have.
func TestAnAdoptionWaitsForTheLossBeforeIt(t *testing.T) {
	clock := newFakeClock()
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", nil, nil)))
	dropping, gate := make(chan struct{}, 1), make(chan struct{})
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) {
		o.RenewInterval = time.Hour
		o.OnLeaseLost = func(string) { dropping <- struct{}{}; <-gate }
	})
	ctx := context.Background()
	if err := a.Adopt(ctx, "k7xq2m"); err != nil {
		t.Fatal(err)
	}
	b := newTestStore(t, client, "pod-b", clock, nil)
	if _, err := b.Claim(ctx, "k7xq2m", true); err != nil {
		t.Fatal(err)
	}
	if err := b.Release(ctx, "k7xq2m"); err != nil {
		t.Fatal(err)
	}
	h := a.heldLease("k7xq2m")
	renewed := make(chan error, 1)
	go func() { renewed <- a.renewOnce(ctx, "k7xq2m", h) }()
	arrivedWithin(t, dropping, "OnLeaseLost")

	again := make(chan error, 1)
	go func() { again <- a.Adopt(ctx, "k7xq2m") }()
	time.Sleep(50 * time.Millisecond)
	if _, adopted, _ := a.reg.snapshot(); len(adopted) != 1 {
		t.Error("adopted again while the old copy was still being dropped")
	}
	close(gate)
	if err := adoptErr(t, renewed, "renewOnce"); !errors.Is(err, errLost) {
		t.Errorf("renewOnce = %v, want errLost", err)
	}
	if err := adoptErr(t, again, "Adopt"); err != nil {
		t.Fatal(err)
	}
	if gen, held := a.Holding("k7xq2m"); !held || gen != 3 {
		t.Errorf("Holding = %d,%v, want 3,true", gen, held)
	}
}

// The drain releases every lease, including one an adoption is still
// taking, and nothing is adopted after it: a room homed on a pod that is
// going away would have to wait out the lease's staleness.
func TestTheDrainReleasesAnAdoptionInFlight(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", nil, nil)), roomObject(t, staticCR("tuhisroom", nil)))
	reg := newParkingRegistry()
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) { o.Registry = reg })
	adopted := make(chan error, 1)
	go func() { adopted <- a.Adopt(context.Background(), "k7xq2m") }()
	arrivedWithin(t, reg.arrived, "the registry insert")
	drained := make(chan struct{})
	go func() { a.ReleaseAll(context.Background()); close(drained) }()
	time.Sleep(50 * time.Millisecond)
	close(reg.gate)
	if err := adoptErr(t, adopted, "Adopt"); err != nil {
		t.Fatal(err)
	}
	arrivedWithin(t, drained, "the drain")
	if l := getRoom(t, client, "k7xq2m").Status.Lease; l.Holder != "" {
		t.Errorf("lease after the drain = %+v, want it released", l)
	}
	if err := a.Adopt(context.Background(), "tuhisroom"); !errors.Is(err, roomsrv.ErrUnavailable) {
		t.Errorf("Adopt on a drained pod = %v, want ErrUnavailable", err)
	}
	if l := getRoom(t, client, "tuhisroom").Status.Lease; l != nil {
		t.Errorf("a drained pod claimed a room: %+v", l)
	}
}

// Losing the lease is not the room ending. Pod-a is cut off, pod-b takes the
// room over and then drains, which leaves the lease with no holder: when
// pod-a notices, dropping its own copy must not delete the CR the
// participants are about to reconnect through.
func TestDroppingALostRoomKeepsItsCR(t *testing.T) {
	ctx := context.Background()
	clock := newFakeClock()
	client := newFakeDynamic(t, roomObject(t, dynamicCR("k7xq2m", nil, nil)))
	var st *Store
	reg := roomsrv.NewRegistry(roomsrv.Options{Broadcasts: noBroadcasts{}, EmptyGrace: time.Hour, Log: discardLog,
		OnRoomEnded: func(code string, reason uint8) { st.RoomEnded(code, reason) }})
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) {
		o.Registry = reg
		o.OnLeaseLost = reg.Rehome
		o.RenewInterval = time.Hour
	})
	st = a.Store
	if err := a.Adopt(ctx, "k7xq2m"); err != nil {
		t.Fatal(err)
	}
	b := newTestStore(t, client, "pod-b", clock, nil)
	if _, err := b.Claim(ctx, "k7xq2m", true); err != nil {
		t.Fatal(err)
	}
	if err := b.Release(ctx, "k7xq2m"); err != nil {
		t.Fatal(err)
	}
	if err := a.renewOnce(ctx, "k7xq2m", a.heldLease("k7xq2m")); !errors.Is(err, errLost) {
		t.Fatalf("renewOnce = %v, want errLost", err)
	}
	if reg.Has("k7xq2m") {
		t.Error("pod-a kept its copy of a room it lost")
	}
	if _, err := client.Resource(rooms.GroupVersionResource).Namespace(testNamespace).Get(ctx, "k7xq2m", metav1.GetOptions{}); err != nil {
		t.Fatalf("the room's CR after pod-a noticed: %v", err)
	}
}
