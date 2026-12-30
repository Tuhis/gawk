package roomcluster

import (
	"context"
	"sync"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// R89 (docs/93 D22): the deny-list lives in the Room CR's status, written
// only by the home at its generation. An entry is dropped once its time has
// passed or when it belongs to an earlier generation, and a participant's
// newer denial replaces their older one.
func TestDenyCameraViewerWritesAndPrunes(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	b := newTestStore(t, client, "pod-b", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	// Not the home: nothing is written.
	a.DenyCameraViewer("faces", 1, 4, clock.Now().Add(time.Minute))
	if st := getRoom(t, client, "faces").Status; len(st.CameraDenied) != 0 {
		t.Fatalf("a pod that is not the home wrote %+v", st.CameraDenied)
	}
	if _, err := a.Claim(ctx, "faces", false); err != nil {
		t.Fatal(err)
	}
	now := clock.Now()
	a.DenyCameraViewer("faces", 1, 4, now.Add(30*time.Second))
	a.DenyCameraViewer("faces", 1, 5, now.Add(60*time.Second))
	a.DenyCameraViewer("faces", 1, 4, now.Add(45*time.Second)) // replaces 4's entry
	st := getRoom(t, client, "faces").Status
	if len(st.CameraDenied) != 2 {
		t.Fatalf("deny-list = %+v", st.CameraDenied)
	}
	if !st.Denies(1, 4, now.Add(40*time.Second)) || !st.Denies(1, 5, now) || st.Denies(1, 6, now) {
		t.Fatalf("deny-list = %+v", st.CameraDenied)
	}
	// The same participant ID from another generation is someone else.
	if st.Denies(2, 4, now) {
		t.Fatal("an entry of generation 1 denies participant 4 of generation 2")
	}
	if st.Denies(1, 4, now.Add(45*time.Second)) {
		t.Fatal("an entry denies past its time")
	}
	// The lease is still the home's: the write went through its fence.
	if st.Lease == nil || st.Lease.Holder != "pod-a" || st.Lease.Generation != 1 {
		t.Fatalf("lease after the writes = %+v", st.Lease)
	}

	// Expired entries go with the next write.
	clock.Advance(50 * time.Second)
	a.DenyCameraViewer("faces", 1, 7, clock.Now().Add(time.Minute))
	st = getRoom(t, client, "faces").Status
	if len(st.CameraDenied) != 2 || st.Denies(1, 4, clock.Now()) || !st.Denies(1, 5, clock.Now()) || !st.Denies(1, 7, clock.Now()) {
		t.Fatalf("after pruning = %+v", st.CameraDenied)
	}

	// A new home drops the old generation's entries with its first write.
	if _, err := b.Claim(ctx, "faces", true); err != nil {
		t.Fatal(err)
	}
	a.DenyCameraViewer("faces", 1, 9, clock.Now().Add(time.Minute)) // the old home writes nothing
	b.DenyCameraViewer("faces", 2, 1, clock.Now().Add(time.Minute))
	st = getRoom(t, client, "faces").Status
	if len(st.CameraDenied) != 1 || st.CameraDenied[0].Generation != 2 || st.CameraDenied[0].Participant != 1 {
		t.Fatalf("after the home moved = %+v", st.CameraDenied)
	}
}

// Every pod is told of every Room CR its informer delivers, and of a
// deletion: that is how a pod that is not the home learns a room's camera
// setting, its home generation and its deny-list. A static room's setting
// reaches the registry on adoption and again when the spec changes.
func TestInformerDispatchesRoomsAndCarriesTheCameraSetting(t *testing.T) {
	withListWatchReflector(t)
	cr := heldBefore(staticCR("faces", nil), 0)
	cr.Spec.Cameras = true
	client := newFakeDynamic(t, roomObject(t, cr))
	clock := newFakeClock()
	var (
		mu       sync.Mutex
		observed []rooms.Room
		deleted  []string
	)
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) {
		o.RenewInterval = time.Hour
		o.OnRoomObserved = func(r *rooms.Room, gone bool) {
			mu.Lock()
			defer mu.Unlock()
			if gone {
				deleted = append(deleted, r.Name)
				return
			}
			observed = append(observed, *r.DeepCopy())
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runSynced(t, ctx, client, a.Store)
	last := func() (rooms.Room, bool) {
		mu.Lock()
		defer mu.Unlock()
		if len(observed) == 0 {
			return rooms.Room{}, false
		}
		return observed[len(observed)-1], true
	}
	waitFor(t, 5*time.Second, func() bool { r, ok := last(); return ok && r.Spec.Cameras }, "the first dispatch")
	if a.Addr() != "pod-a:4433" {
		t.Fatalf("Addr = %q", a.Addr())
	}

	if err := a.Adopt(ctx, "faces"); err != nil {
		t.Fatal(err)
	}
	if ups, _, _ := a.reg.snapshot(); len(ups) != 1 || !ups[0].Cameras {
		t.Fatalf("adopted definition = %+v, want cameras on", ups)
	}
	a.DenyCameraViewer("faces", 1, 3, clock.Now().Add(time.Minute))
	waitFor(t, 5*time.Second, func() bool {
		r, _ := last()
		return r.Status.Denies(1, 3, clock.Now())
	}, "the denial to be dispatched")

	// The operator turns cameras off: the held room is refreshed without
	// them, and the dispatch says so.
	ri := client.Resource(rooms.GroupVersionResource).Namespace(testNamespace)
	cur, _ := ri.Get(ctx, "faces", metav1.GetOptions{})
	_ = unstructured.SetNestedField(cur.Object, false, "spec", "cameras")
	if _, err := ri.Update(ctx, cur, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 5*time.Second, func() bool { r, _ := last(); return !r.Spec.Cameras }, "the cameras-off dispatch")
	waitFor(t, 5*time.Second, func() bool {
		ups, _, _ := a.reg.snapshot()
		return len(ups) == 2 && !ups[1].Cameras
	}, "the held room to be refreshed without cameras")

	if err := ri.Delete(ctx, "faces", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 5*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(deleted) == 1 && deleted[0] == "faces"
	}, "the deletion dispatch")
}

// The CR carries Until at whole seconds (metav1.Time). The entry is written
// rounded up, so a denial never lapses before the last ticket it covers.
func TestDenyCameraViewerRoundsUntilUp(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	if _, err := a.Claim(context.Background(), "faces", false); err != nil {
		t.Fatal(err)
	}
	until := clock.Now().Add(30*time.Second + 600*time.Millisecond)
	a.DenyCameraViewer("faces", 1, 4, until)
	st := getRoom(t, client, "faces").Status
	if !st.Denies(1, 4, until.Add(-time.Millisecond)) {
		t.Fatalf("the denial lapsed before its time: %+v", st.CameraDenied)
	}
	if st.Denies(1, 4, until.Add(time.Second)) {
		t.Fatalf("the denial outlived its time by a second or more: %+v", st.CameraDenied)
	}
	// A participant's later denial is never shortened by an earlier one.
	a.DenyCameraViewer("faces", 1, 4, clock.Now().Add(5*time.Second))
	if st := getRoom(t, client, "faces").Status; !st.Denies(1, 4, until.Add(-time.Millisecond)) {
		t.Fatalf("a shorter denial cut a longer one: %+v", st.CameraDenied)
	}
}

// At the cap, the entry that lapses soonest goes, not the oldest written: a
// short-lived entry written last must not push out a long-lived one.
func TestDenyCameraViewerCapEvictsTheSoonestToLapse(t *testing.T) {
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	if _, err := a.Claim(context.Background(), "faces", false); err != nil {
		t.Fatal(err)
	}
	now := clock.Now()
	// Participant 1 is written first and lives longest.
	a.DenyCameraViewer("faces", 1, 1, now.Add(10*time.Minute))
	for p := 2; p <= maxCameraDenials; p++ {
		a.DenyCameraViewer("faces", 1, uint16(p), now.Add(time.Minute+time.Duration(p)*time.Second))
	}
	// Participant 2 lapses soonest; one more entry pushes it out.
	a.DenyCameraViewer("faces", 1, 999, now.Add(5*time.Minute))
	st := getRoom(t, client, "faces").Status
	if len(st.CameraDenied) != maxCameraDenials {
		t.Fatalf("deny-list has %d entries, want %d", len(st.CameraDenied), maxCameraDenials)
	}
	if !st.Denies(1, 1, now) || !st.Denies(1, 999, now) || !st.Denies(1, 3, now) {
		t.Fatal("the cap evicted a long-lived or the newest entry")
	}
	if st.Denies(1, 2, now) {
		t.Fatal("the cap kept the entry that lapses soonest")
	}
}

// A denial is the only thing that closes a revoked participant's camera
// viewer sessions on the other pods, and those sessions are never
// re-checked. So a write the API server refuses for a moment is tried again
// rather than dropped (review of #875).
func TestDenyCameraViewerRetriesATransientFailure(t *testing.T) {
	old := cameraDenyBackoff
	cameraDenyBackoff = time.Millisecond
	t.Cleanup(func() { cameraDenyBackoff = old })
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	if _, err := a.Claim(context.Background(), "faces", false); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	failures := 2
	client.PrependReactor("update", "rooms", func(k8stesting.Action) (bool, runtime.Object, error) {
		mu.Lock()
		defer mu.Unlock()
		if failures > 0 {
			failures--
			return true, nil, apierrors.NewServiceUnavailable("etcd is away")
		}
		return false, nil, nil
	})
	a.DenyCameraViewer("faces", 1, 4, clock.Now().Add(time.Minute))
	if st := getRoom(t, client, "faces").Status; !st.Denies(1, 4, clock.Now()) {
		t.Fatalf("the denial was dropped on a transient failure: %+v", st.CameraDenied)
	}

	// A denial whose time has passed is not worth another try.
	mu.Lock()
	failures = 1 << 30
	mu.Unlock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.DenyCameraViewer("faces", 1, 5, clock.Now().Add(time.Second))
	}()
	time.Sleep(20 * time.Millisecond)
	clock.Advance(2 * time.Second)
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("a denial past its time is still being retried")
	}
}

// A retried denial belongs to the generation it was made under. One that
// wakes after this pod lost the room and took it again must not be written:
// its patch keeps only its own generation's entries, so it would wipe the
// deny-list of the generation that is live now (review round 2 of #875).
func TestDenyCameraViewerRetryStopsAtANewGeneration(t *testing.T) {
	old := cameraDenyBackoff
	cameraDenyBackoff = 300 * time.Millisecond
	t.Cleanup(func() { cameraDenyBackoff = old })
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	gen1, err := a.Claim(ctx, "faces", false)
	if err != nil {
		t.Fatal(err)
	}
	failed := make(chan struct{})
	var once sync.Once
	client.PrependReactor("update", "rooms", func(k8stesting.Action) (bool, runtime.Object, error) {
		fail := false
		once.Do(func() { fail = true })
		if fail {
			close(failed)
			return true, nil, apierrors.NewServiceUnavailable("etcd is away")
		}
		return false, nil, nil
	})
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.DenyCameraViewer("faces", gen1, 4, clock.Now().Add(time.Minute))
	}()
	<-failed
	// During the backoff the room leaves this pod and comes back.
	if err := a.Release(ctx, "faces"); err != nil {
		t.Fatal(err)
	}
	gen2, err := a.Claim(ctx, "faces", false)
	if err != nil {
		t.Fatal(err)
	}
	if gen2 == gen1 {
		t.Fatalf("the re-claim kept generation %d", gen1)
	}
	a.DenyCameraViewer("faces", gen2, 7, clock.Now().Add(time.Minute))
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the old generation's denial is still being retried")
	}
	st := getRoom(t, client, "faces").Status
	if !st.Denies(gen2, 7, clock.Now()) {
		t.Fatalf("the old generation's retry wiped the live deny-list: %+v", st.CameraDenied)
	}
	if st.Denies(gen1, 4, clock.Now()) {
		t.Fatalf("a denial of a past generation was written: %+v", st.CameraDenied)
	}
}

// A Room CR deleted and created again starts its generations at 1 again,
// and so do its participant IDs. A retry left over from the old room must
// not write its denial into the new one: the generation number matches, the
// lease it was made under does not (review round 3 of #875).
func TestDenyCameraViewerRetryStopsAtARecreatedRoom(t *testing.T) {
	old := cameraDenyBackoff
	cameraDenyBackoff = 300 * time.Millisecond
	t.Cleanup(func() { cameraDenyBackoff = old })
	client := newFakeDynamic(t, roomObject(t, heldBefore(staticCR("faces", nil), 0)))
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	gen, err := a.Claim(ctx, "faces", false)
	if err != nil {
		t.Fatal(err)
	}
	failed := make(chan struct{})
	var once sync.Once
	client.PrependReactor("update", "rooms", func(k8stesting.Action) (bool, runtime.Object, error) {
		fail := false
		once.Do(func() { fail = true })
		if fail {
			close(failed)
			return true, nil, apierrors.NewServiceUnavailable("etcd is away")
		}
		return false, nil, nil
	})
	done := make(chan struct{})
	go func() {
		defer close(done)
		a.DenyCameraViewer("faces", gen, 4, clock.Now().Add(time.Minute))
	}()
	<-failed
	// During the backoff the room is deleted, created again and taken by
	// the same pod, at the same generation number.
	ri := client.Resource(rooms.GroupVersionResource).Namespace(testNamespace)
	gone := roomObject(t, getRoom(t, client, "faces"))
	if err := ri.Delete(ctx, "faces", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	a.observeDelete(gone)
	if _, err := ri.Create(ctx, roomObject(t, heldBefore(staticCR("faces", nil), 0)), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	again, err := a.Claim(ctx, "faces", false)
	if err != nil {
		t.Fatal(err)
	}
	if again != gen {
		t.Fatalf("the new room's generation is %d, want %d again: this test would not reach the fence", again, gen)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the old room's denial is still being retried")
	}
	if st := getRoom(t, client, "faces").Status; st.Denies(gen, 4, clock.Now()) {
		t.Fatalf("the old room's denial was written into the new room: %+v", st.CameraDenied)
	}
}
