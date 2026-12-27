// R17 W3 acceptance tests (docs/22): claim semantics (two claimants ⇒ one
// winner, force-take beats a live holder, CAS conflicts retried), lifecycle
// (create / grace / release / delete), the API renew budget, the janitor's
// stale-only deletions, and the informer callbacks — all against the fake
// clientset, no cluster.
package cluster

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	coordv1 "k8s.io/api/coordination/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/pops"
)

var discardLog = slog.New(slog.NewTextHandler(io.Discard, nil))

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func newFakeClock() *fakeClock { return &fakeClock{t: time.Date(2026, 7, 16, 12, 0, 0, 0, time.UTC)} }

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

// newLeaseClient is a fake clientset with the two rules of the real API
// server that this package depends on and the fake lacks. They are installed
// before any coordinator runs: adding a reactor while a renew loop uses the
// clientset is a data race.
func newLeaseClient() *fake.Clientset {
	cs := fake.NewClientset()
	// The real API server rejects non-RFC-1123 Lease names; the fake
	// clientset validates nothing — exactly how the uppercase lease-name bug
	// escaped this suite and surfaced on the first on-cluster mint (docs/22
	// finding 11). Mirror the rejection so every test creates leases under
	// production naming rules.
	cs.PrependReactor("create", "leases", func(action k8stesting.Action) (bool, runtime.Object, error) {
		lease := action.(k8stesting.CreateAction).GetObject().(*coordv1.Lease)
		if errs := validation.IsDNS1123Subdomain(lease.Name); len(errs) > 0 {
			return true, nil, apierrors.NewInvalid(
				schema.GroupKind{Group: "coordination.k8s.io", Kind: "Lease"}, lease.Name, nil)
		}
		return false, nil, nil
	})
	// An update must carry the stored resourceVersion or it is a Conflict.
	// Without it a renew that read the Lease just before another write puts
	// its old copy back, and a stall stamp is lost. The clientset runs one
	// action at a time, so the check and the write that follows are one step.
	gvr := coordv1.SchemeGroupVersion.WithResource("leases")
	cs.PrependReactor("update", "leases", func(action k8stesting.Action) (bool, runtime.Object, error) {
		lease := action.(k8stesting.UpdateAction).GetObject().(*coordv1.Lease)
		obj, err := cs.Tracker().Get(gvr, action.GetNamespace(), lease.Name)
		if err != nil {
			return true, nil, err
		}
		version := obj.(*coordv1.Lease).ResourceVersion
		if lease.ResourceVersion != version {
			return true, nil, apierrors.NewConflict(gvr.GroupResource(), lease.Name, errors.New("resourceVersion mismatch"))
		}
		n, _ := strconv.Atoi(version)
		lease.ResourceVersion = strconv.Itoa(n + 1)
		return false, nil, nil
	})
	return cs
}

func newTestCoordinator(t *testing.T, cs *fake.Clientset, pod string, clock *fakeClock, mutate func(*Options)) *Coordinator {
	t.Helper()
	opts := Options{
		Client:         cs,
		Namespace:      "gawk",
		PodName:        pod,
		AdvertiseAddr:  pod + ":4433",
		BroadcastGrace: 5 * time.Minute,
		Log:            discardLog,
		LeaseDuration:  15 * time.Second,
		RenewInterval:  20 * time.Millisecond,
		Now:            clock.Now,
	}
	if mutate != nil {
		mutate(&opts)
	}
	c, err := New(opts)
	if err != nil {
		t.Fatalf("cluster.New: %v", err)
	}
	t.Cleanup(func() {
		c.mu.Lock()
		held := make([]*heldLease, 0, len(c.held))
		for _, h := range c.held {
			held = append(held, h)
		}
		c.mu.Unlock()
		for _, h := range held {
			h.cancel()
		}
	})
	return c
}

// The Kubernetes API accepts only lowercase RFC 1123 subdomain names, and
// broadcast IDs are canonically uppercase — the first on-cluster mint failed
// with metadata.name Invalid (field, 2026-07-18; docs/22 finding 11). The
// mapping must be lowercase toward the API and canonical uppercase back out
// (IDs are case-insensitively unique: broadcastid.Normalize upcases).
func TestLeaseNameIsValidDNS1123AndRoundTrips(t *testing.T) {
	name := leaseName("AG54Z4")
	if errs := validation.IsDNS1123Subdomain(name); len(errs) > 0 {
		t.Errorf("leaseName(AG54Z4) = %q is not a valid Lease name: %v", name, errs)
	}
	id, ok := broadcastIDFromLease(name)
	if !ok || id != "AG54Z4" {
		t.Errorf("broadcastIDFromLease(%q) = %q, %v; want AG54Z4, true", name, id, ok)
	}
}

// Deadlines here are 15 s, not the 5 s they once were: these waits sit on an
// informer round-trip (fake watch → reflector → DeltaFIFO → handler), and the
// -race CI job runs every package concurrently — transport's QUIC minute
// included — so multi-second goroutine starvation is real. gawk-admin's kube
// tests settled on 15 s for the same reason. A wait that PASSES still returns
// in milliseconds; the deadline only prices the failure.
//
// Raising the deadline is NOT a fix for a lost event, and it did not fix one
// here: the 5 s → 15 s bump was made for TestInformerCallbacks (run
// 33087092522) on the theory that OnLeaseDeleted was merely late, and the
// same test failed again at 15 s (run 33539613765). It was never late — see
// leaseWatchRegistered for what actually goes missing.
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

func TestClaimCreatesLease(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	gen, err := a.Claim(ctx, "K7XQ2M", false)
	if err != nil {
		t.Fatalf("Claim: %v", err)
	}
	if gen != 1 {
		t.Errorf("first claim generation = %d, want 1", gen)
	}

	lease, err := cs.CoordinationV1().Leases("gawk").Get(ctx, "gawk-bc-k7xq2m", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("lease not created: %v", err)
	}
	if lease.Labels[LeaseLabelKey] != LeaseLabelValue {
		t.Errorf("lease label %q = %q, want %q", LeaseLabelKey, lease.Labels[LeaseLabelKey], LeaseLabelValue)
	}

	origin, err := a.Resolve(ctx, "K7XQ2M")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if origin.Holder != "pod-a" || origin.Addr != "pod-a:4433" || origin.Generation != 1 {
		t.Errorf("Resolve = %+v, want holder pod-a addr pod-a:4433 gen 1", origin)
	}
	if gen, held := a.OriginGeneration("K7XQ2M"); !held || gen != 1 {
		t.Error("coordinator does not believe it holds the lease it claimed")
	}
}

// Two claimants, one winner: a live (renewing, non-stale) holder beats any
// non-force claim.
func TestSecondClaimantLosesToLiveHolder(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("A claim: %v", err)
	}
	if _, err := b.Claim(ctx, "K7XQ2M", false); !errors.Is(err, ErrHeldElsewhere) {
		t.Fatalf("B claim err = %v, want ErrHeldElsewhere", err)
	}
}

// A force-take (verified resume token in hand) beats a live holder, and the
// loser's renew loop notices and reports the loss.
func TestForceTakeBeatsLiveHolderAndLoserNotices(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	var lostID atomic.Value
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) {
		o.OnLeaseLost = func(id string, newOrigin Origin) {
			lostID.Store(id + "→" + newOrigin.Holder)
		}
	})
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("A claim: %v", err)
	}
	gen, err := b.Claim(ctx, "K7XQ2M", true)
	if err != nil {
		t.Fatalf("B force-take: %v", err)
	}
	if gen != 2 {
		t.Errorf("force-take generation = %d, want 2", gen)
	}

	// A's renew loop (20 ms interval) discovers the loss.
	waitFor(t, 15*time.Second, func() bool { return lostID.Load() != nil }, "OnLeaseLost")
	if got := lostID.Load().(string); got != "K7XQ2M→pod-b" {
		t.Errorf("OnLeaseLost = %q, want K7XQ2M→pod-b", got)
	}
	if gen, held := a.OriginGeneration("K7XQ2M"); held && gen == 1 {
		t.Error("loser still believes it holds the lease")
	}
	if gen, held := b.OriginGeneration("K7XQ2M"); !held || gen != 2 {
		t.Error("winner does not believe it holds the lease")
	}
}

// A same-pod takeover (zombie publisher superseded by a token-bearing reclaim
// on this pod) re-Claims with force: the generation bumps and startRenew
// cancels the old renew loop without waiting for it. If that loop's in-flight
// Get reads the post-update lease, it sees holder == this pod at a newer
// generation — that is not a loss, and firing OnLeaseLost there sent 4003 to
// every downstream edge and self-demoted a healthy origin (SRV-8). The renew
// is driven by hand so the race is deterministic.
func TestSupersededRenewLoopDoesNotReportLeaseLost(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	var lost atomic.Int32
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) {
		o.RenewInterval = time.Hour // no background renews; renewOnce is driven directly
		o.OnLeaseLost = func(string, Origin) { lost.Add(1) }
	})
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("first claim: %v", err)
	}
	a.mu.Lock()
	old := a.held["K7XQ2M"]
	a.mu.Unlock()

	gen, err := a.Claim(ctx, "K7XQ2M", true)
	if err != nil {
		t.Fatalf("same-pod force reclaim: %v", err)
	}
	if gen != 2 {
		t.Fatalf("reclaim generation = %d, want 2", gen)
	}

	// The superseded loop's renew, landing after the reclaim's Update.
	if err := a.renewOnce(ctx, "K7XQ2M", old); !errors.Is(err, errLost) {
		t.Errorf("superseded renewOnce err = %v, want errLost (the old loop must stop)", err)
	}
	if n := lost.Load(); n != 0 {
		t.Errorf("OnLeaseLost fired %d time(s) from a superseded renew loop; want 0", n)
	}
	if gen, held := a.OriginGeneration("K7XQ2M"); !held || gen != 2 {
		t.Error("superseded renew loop dropped the current held lease")
	}
}

// A CAS conflict (another claimant updated between Get and Update) is
// retried with a fresh Get instead of failing or blind-writing.
func TestClaimRetriesThroughCASConflict(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()

	// Seed a stale-holder lease so the claim goes down the update path.
	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("seed claim: %v", err)
	}
	a.stopRenew("K7XQ2M")
	clock.Advance(time.Minute) // holder now stale

	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	conflicts := 1
	cs.PrependReactor("update", "leases", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if conflicts > 0 {
			conflicts--
			return true, nil, apierrors.NewConflict(
				schema.GroupResource{Group: "coordination.k8s.io", Resource: "leases"},
				"gawk-bc-k7xq2m", errors.New("simulated CAS loss"))
		}
		return false, nil, nil
	})

	gen, err := b.Claim(ctx, "K7XQ2M", false)
	if err != nil {
		t.Fatalf("Claim through conflict: %v", err)
	}
	if gen != 2 {
		t.Errorf("generation after conflict-retry = %d, want 2", gen)
	}
	if conflicts != 0 {
		t.Error("conflict reactor never fired")
	}
}

// Cluster-wide MaxBroadcasts binds at Lease-create (docs/22 Decision 13).
func TestClaimEnforcesClusterMaxBroadcasts(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) { o.MaxBroadcasts = 1 })
	ctx := context.Background()

	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatalf("first create: %v", err)
	}
	if _, err := a.Claim(ctx, "BBB234", false); !errors.Is(err, ErrMaxBroadcasts) {
		t.Fatalf("second create err = %v, want ErrMaxBroadcasts", err)
	}
	// Re-claiming an EXISTING broadcast is not a create and stays allowed.
	if _, err := a.Claim(ctx, "AAA234", true); err != nil {
		t.Fatalf("re-claim of existing broadcast: %v", err)
	}
}

// API budget (docs/22 Decision 8): at most one renew per lease per interval,
// and none at all during grace.
func TestRenewCadenceAndGraceStopsRenewals(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	countRenews := func() int {
		n := 0
		for _, action := range cs.Actions() {
			if action.Matches("update", "leases") {
				n++
			}
		}
		return n
	}

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	start := time.Now()
	waitFor(t, 15*time.Second, func() bool { return countRenews() >= 3 }, "three renewals")
	elapsed := time.Since(start)
	// ≤ 1 renew per RenewInterval (20 ms), with slack for scheduling.
	if maxAllowed := int(elapsed/(20*time.Millisecond)) + 2; countRenews() > maxAllowed {
		t.Errorf("renews = %d in %v, want ≤ %d (1 per interval)", countRenews(), elapsed, maxAllowed)
	}

	// Grace: renewals stop and the deadline is stamped.
	if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("EnterGrace: %v", err)
	}
	lease, err := cs.CoordinationV1().Leases("gawk").Get(ctx, "gawk-bc-k7xq2m", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if lease.Annotations[annotationGraceDeadline] == "" {
		t.Error("EnterGrace did not stamp the grace deadline")
	}
	after := countRenews()
	time.Sleep(100 * time.Millisecond) // five would-be intervals
	if got := countRenews(); got != after {
		t.Errorf("renews continued during grace: %d → %d", after, got)
	}
}

// Release (the drain) clears holdership without deleting the lease, so the
// broadcaster's instant reconnect claims it on another pod with no force.
func TestReleaseClearsHolderForNextClaim(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("A claim: %v", err)
	}
	a.ReleaseAll(ctx)

	origin, err := a.Resolve(ctx, "K7XQ2M")
	if err != nil {
		t.Fatalf("Resolve after release: %v", err)
	}
	if origin.Holder != "" {
		t.Errorf("holder after release = %q, want empty", origin.Holder)
	}

	// No force needed: empty holder is takeable.
	gen, err := b.Claim(ctx, "K7XQ2M", false)
	if err != nil {
		t.Fatalf("B claim after release: %v", err)
	}
	if gen != 2 {
		t.Errorf("generation after re-home = %d, want 2", gen)
	}
}

func TestDeleteRemovesLease(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	if err := a.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := a.Resolve(ctx, "K7XQ2M"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Resolve after delete err = %v, want ErrNotFound", err)
	}
	// Idempotent.
	if err := a.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("second Delete: %v", err)
	}
}

// The janitor deletes only leases stale past the grace period: an expired
// grace deadline, or (crash case) a renewTime stale past grace+duration.
func TestJanitorDeletesOnlyStalePastGrace(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()
	now := clock.Now()

	mk := func(name string, renew time.Time, graceDeadline string) {
		holder := "some-pod"
		secs := int32(15)
		rt := metav1.NewMicroTime(renew)
		lease := &coordv1.Lease{
			ObjectMeta: metav1.ObjectMeta{
				Name:        name,
				Labels:      map[string]string{LeaseLabelKey: LeaseLabelValue},
				Annotations: map[string]string{annotationGeneration: "1"},
			},
			Spec: coordv1.LeaseSpec{HolderIdentity: &holder, LeaseDurationSeconds: &secs, RenewTime: &rt},
		}
		if graceDeadline != "" {
			lease.Annotations[annotationGraceDeadline] = graceDeadline
		}
		if _, err := cs.CoordinationV1().Leases("gawk").Create(ctx, lease, metav1.CreateOptions{}); err != nil {
			t.Fatal(err)
		}
	}

	mk("gawk-bc-deadaa", now.Add(-6*time.Minute), now.Add(-time.Minute).UTC().Format(time.RFC3339)) // grace expired
	mk("gawk-bc-gracea", now.Add(-time.Minute), now.Add(4*time.Minute).UTC().Format(time.RFC3339))  // graced, not yet
	mk("gawk-bc-liveaa", now.Add(-2*time.Second), "")                                               // renewing fine
	mk("gawk-bc-crasha", now.Add(-10*time.Minute), "")                                              // crashed origin

	a.JanitorSweep(ctx)

	list, err := cs.CoordinationV1().Leases("gawk").List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, l := range list.Items {
		got[l.Name] = true
	}
	if got["gawk-bc-deadaa"] || got["gawk-bc-crasha"] {
		t.Errorf("janitor kept stale leases: %v", got)
	}
	if !got["gawk-bc-gracea"] || !got["gawk-bc-liveaa"] {
		t.Errorf("janitor deleted healthy leases: %v", got)
	}
}

// leaseWatchRegistered returns a channel closed once a Lease watch has been
// registered with the fake clientset's object tracker — i.e. from that point
// on, every lease mutation is delivered to the informer. It must be installed
// before the coordinator's informer starts.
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

// The informer surfaces lease deletions (cluster-wide "broadcast ended") and
// force-takes (holdership loss) as callbacks.
func TestInformerCallbacks(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	var deleted atomic.Value
	var lost atomic.Value
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) {
		o.OnLeaseDeleted = func(id string) { deleted.Store(id) }
		o.OnLeaseLost = func(id string, newOrigin Origin) { lost.Store(id + "→" + newOrigin.Holder) }
	})
	watching := leaseWatchRegistered(cs)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go a.Run(ctx)

	// Claim only once the informer's watch is registered with the fake
	// tracker. The fake clientset has no resourceVersion continuity, so a
	// watch that starts late simply never learns of the objects that
	// changed before it: the reflector's initial List would come back empty,
	// the lease's Add/Modify events would be dropped on the floor, and
	// DeltaFIFO discards a Deleted delta for a key the store never knew —
	// so OnLeaseDeleted would never fire, however long the test waits. That
	// is the flake behind CI run 33539613765 (and the earlier 33087092522
	// that was misdiagnosed as slowness and "fixed" by raising the deadline
	// from 5 s to 15 s): OnLeaseLost still passed there because pod-a's own
	// renew loop reports the loss independently of the informer.
	<-watching

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}

	// Simulate a force-take by another pod writing the lease directly.
	waitFor(t, 15*time.Second, func() bool {
		lease, err := cs.CoordinationV1().Leases("gawk").Get(ctx, "gawk-bc-k7xq2m", metav1.GetOptions{})
		if err != nil {
			return false
		}
		other := "pod-b"
		updated := lease.DeepCopy()
		updated.Spec.HolderIdentity = &other
		updated.Annotations[annotationGeneration] = "2"
		_, err = cs.CoordinationV1().Leases("gawk").Update(ctx, updated, metav1.UpdateOptions{})
		return err == nil
	}, "force-take write")
	waitFor(t, 15*time.Second, func() bool { return lost.Load() != nil }, "OnLeaseLost")
	if got := lost.Load().(string); got != "K7XQ2M→pod-b" {
		t.Errorf("OnLeaseLost = %q, want K7XQ2M→pod-b", got)
	}

	// Deletion → cluster-wide broadcast end.
	if err := cs.CoordinationV1().Leases("gawk").Delete(ctx, "gawk-bc-k7xq2m", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 15*time.Second, func() bool { return deleted.Load() != nil }, "OnLeaseDeleted")
	if got := deleted.Load().(string); got != "K7XQ2M" {
		t.Errorf("OnLeaseDeleted = %q, want K7XQ2M", got)
	}
}

// Lookup (R42, PR #302 review) is the fleet-wide "is this broadcast known,
// live, in grace" answer a room needs about an attachment homed on another
// pod, served from the lease informer's cache so a 1 Hz refresh over every
// attachment never costs an API Get. Before the informer has synced it
// answers "unknown" (a pre-sync cache is empty, not authoritative); once
// synced: a held, renewing lease is live; a grace stamp (or a renewTime
// gone stale — the crash case, no stamp ever written) is in grace; a
// deleted lease is unknown again.
func TestLookupServesTheLeaseCache(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	if _, _, _, ok := b.Lookup("K7XQ2M"); ok || b.LeasesSynced() {
		t.Fatal("Lookup answered before the informer ran")
	}
	watching := leaseWatchRegistered(cs)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go b.Run(ctx)
	<-watching // see TestInformerCallbacks: the fake tracker replays nothing
	if !b.WaitLeaseSync(ctx) {
		t.Fatal("WaitLeaseSync")
	}
	if _, _, _, ok := b.Lookup("K7XQ2M"); ok {
		t.Fatal("Lookup found a lease nobody claimed")
	}

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, _, ok := b.Lookup("k7xq2m"); return ok }, "pod-b to see the lease")
	if origin, inGrace, _, _ := b.Lookup("k7xq2m"); origin.Holder != "pod-a" || origin.Generation != 1 || inGrace {
		t.Fatalf("live lease = %+v inGrace=%v, want pod-a gen 1, not in grace", origin, inGrace)
	}

	// The publisher goes away: pod-a stamps the grace deadline.
	if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("EnterGrace: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, inGrace, _, ok := b.Lookup("K7XQ2M"); return ok && inGrace }, "pod-b to see the grace stamp")

	// A crashed origin never stamps anything; its renewTime going stale is
	// the same answer.
	if _, err := a.Claim(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("re-claim: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, inGrace, _, ok := b.Lookup("K7XQ2M"); return ok && !inGrace }, "pod-b to see the re-claim")
	clock.Advance(2 * b.opts.LeaseDuration)
	if _, inGrace, _, ok := b.Lookup("K7XQ2M"); !ok || !inGrace {
		t.Fatalf("stale renewTime: ok=%v inGrace=%v, want known and in grace", ok, inGrace)
	}

	if err := a.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, _, ok := b.Lookup("K7XQ2M"); return !ok }, "pod-b to see the deletion")
}

// R17 post-review fix (PR #47, the 5-minute time bomb): a pod whose lease
// was force-taken reaches its local grace expiry later and calls Delete with
// a stale opinion — it must NOT delete the new origin's actively-renewed
// lease (that would end the live broadcast cluster-wide under the new
// holder). Only the holder-of-record — or anyone, once a drain Release
// cleared the holder — may delete.
func TestDeleteOnlyRemovesOwnLease(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("A claim: %v", err)
	}
	if _, err := b.Claim(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("B force-take: %v", err)
	}

	// A's stale grace-expiry Delete: silent no-op, the lease survives at B.
	if err := a.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("stale Delete errored (want silent no-op): %v", err)
	}
	origin, err := a.Resolve(ctx, "K7XQ2M")
	if err != nil {
		t.Fatalf("lease deleted by a non-holder: %v", err)
	}
	if origin.Holder != "pod-b" {
		t.Errorf("holder after stale delete = %q, want pod-b", origin.Holder)
	}

	// The holder-of-record deletes fine.
	if err := b.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("holder Delete: %v", err)
	}
	if _, err := b.Resolve(ctx, "K7XQ2M"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("holder's Delete did not remove the lease: %v", err)
	}

	// A drain-released lease (empty holder) is anyone's to GC.
	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("re-claim: %v", err)
	}
	a.ReleaseAll(ctx)
	if err := b.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Delete of released lease: %v", err)
	}
	if _, err := b.Resolve(ctx, "K7XQ2M"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("released lease not deletable: %v", err)
	}
}

// The stall state travels on the origin Lease the way the grace does (PR
// #302 review, docs/44 §4.9): the origin's hub hook stamps gawk/stalled-since
// at the onset and clears it on recovery, Lookup reads it from the informer
// cache, a fresh claim starts clean, and a pod that is not the holder cannot
// stamp someone else's lease.
func TestLookupCarriesTheStallStamp(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	watching := leaseWatchRegistered(cs)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go b.Run(ctx)
	<-watching
	if !b.WaitLeaseSync(ctx) {
		t.Fatal("WaitLeaseSync")
	}
	if err := a.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled on a lease that does not exist must be a no-op, got %v", err)
	}
	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, _, ok := b.Lookup("k7xq2m"); return ok }, "pod-b to see the lease")
	if _, inGrace, stalled, _ := b.Lookup("k7xq2m"); inGrace || stalled {
		t.Fatalf("fresh lease: inGrace=%v stalled=%v, want neither", inGrace, stalled)
	}

	// Not the holder: no stamp.
	if err := b.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled by a non-holder: %v", err)
	}
	if _, _, stalled, _ := b.Lookup("K7XQ2M"); stalled {
		t.Fatal("a non-holder stamped the origin's lease")
	}

	// Onset on the origin, seen on pod-b; still not in grace (the session
	// is up), so the two states stay distinct.
	if err := a.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled(true): %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, stalled, ok := b.Lookup("K7XQ2M"); return ok && stalled }, "pod-b to see the stall stamp")
	if _, inGrace, _, _ := b.Lookup("K7XQ2M"); inGrace {
		t.Fatal("a stall stamp read as grace")
	}
	// Idempotent: a second onset is not a second write.
	if err := a.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled(true) again: %v", err)
	}

	// Recovery clears it.
	if err := a.SetStalled(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("SetStalled(false): %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, stalled, ok := b.Lookup("K7XQ2M"); return ok && !stalled }, "pod-b to see the stall cleared")

	// A stalled publisher's reclaim (a new session, a new stall clock)
	// starts the lease clean, even if the hub hook has not yet said so.
	if err := a.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled(true): %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, stalled, _ := b.Lookup("K7XQ2M"); return stalled }, "pod-b to see the stall stamp")
	if _, err := a.Claim(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("re-claim: %v", err)
	}
	waitFor(t, 15*time.Second, func() bool { _, _, stalled, _ := b.Lookup("K7XQ2M"); return !stalled }, "pod-b to see the re-claim clear the stamp")
}

// PR #302 review: SetStalled's Get + Update races the 5 s renew on the same
// object. The hub reports each transition exactly once, so a CAS loss here
// must be retried in place — otherwise a lost onset shows other pods' rooms
// a live tile for the whole stall, and a lost recovery an away tile until
// the next transition.
func TestSetStalledRetriesThroughAConflict(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	ctx := context.Background()
	if _, err := a.Claim(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	// A plain int: with no renew in the test's lifetime, only SetStalled
	// writes, so the reactor neither races this budget nor has it spent by
	// a renewal.
	conflicts := 2
	cs.PrependReactor("update", "leases", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if conflicts == 0 {
			return false, nil, nil
		}
		conflicts--
		return true, nil, apierrors.NewConflict(
			schema.GroupResource{Group: "coordination.k8s.io", Resource: "leases"},
			"gawk-bc-k7xq2m", errors.New("simulated renew race"))
	})
	if err := a.SetStalled(ctx, "K7XQ2M", true); err != nil {
		t.Fatalf("SetStalled through conflicts: %v", err)
	}
	if conflicts != 0 {
		t.Fatal("conflict reactor never fired")
	}
	lease, err := cs.CoordinationV1().Leases(a.opts.Namespace).Get(ctx, leaseName("K7XQ2M"), metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, has := lease.Annotations[annotationStalledSince]; !has {
		t.Fatal("stall stamp lost to a CAS conflict")
	}
	conflicts = 2
	if err := a.SetStalled(ctx, "K7XQ2M", false); err != nil {
		t.Fatalf("SetStalled(false) through conflicts: %v", err)
	}
	lease, _ = cs.CoordinationV1().Leases(a.opts.Namespace).Get(ctx, leaseName("K7XQ2M"), metav1.GetOptions{})
	if _, has := lease.Annotations[annotationStalledSince]; has {
		t.Fatal("recovery stamp lost to a CAS conflict")
	}
}

// racedLease claims K7XQ2M on a pod whose next lease write loses its CAS to
// other, a write of the same Lease from elsewhere.
func racedLease(t *testing.T, other func(*coordv1.Lease)) (*Coordinator, *fake.Clientset) {
	t.Helper()
	cs := newLeaseClient()
	a := newTestCoordinator(t, cs, "pod-a", newFakeClock(), func(o *Options) { o.RenewInterval = time.Hour })
	if _, err := a.Claim(context.Background(), "K7XQ2M", false); err != nil {
		t.Fatalf("Claim: %v", err)
	}
	gvr := coordv1.SchemeGroupVersion.WithResource("leases")
	var raced atomic.Bool
	cs.PrependReactor("update", "leases", func(k8stesting.Action) (bool, runtime.Object, error) {
		if raced.Swap(true) {
			return false, nil, nil
		}
		obj, err := cs.Tracker().Get(gvr, "gawk", leaseName("K7XQ2M"))
		if err != nil {
			return true, nil, err
		}
		l := obj.(*coordv1.Lease).DeepCopy()
		other(l)
		if err := cs.Tracker().Update(gvr, l, "gawk"); err != nil {
			return true, nil, err
		}
		return true, nil, apierrors.NewConflict(gvr.GroupResource(), l.Name, errors.New("raced"))
	})
	t.Cleanup(func() {
		if !raced.Load() {
			t.Error("no write raced")
		}
	})
	return a, cs
}

// The grace stamp and the drain's release are each written once, by a pod
// that then forgets the Lease: losing the CAS to another write (a stall
// stamp) must not lose them. Without the stamp a dead broadcast lingers until
// its renewTime goes stale; without the release the broadcaster's reconnect
// finds a live-looking holder.
func TestGraceAndReleaseSurviveARacingWrite(t *testing.T) {
	ctx := context.Background()
	stall := func(l *coordv1.Lease) { l.Annotations[annotationStalledSince] = "2026-07-16T12:00:00Z" }
	t.Run("grace", func(t *testing.T) {
		a, cs := racedLease(t, stall)
		if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
			t.Fatalf("EnterGrace: %v", err)
		}
		if l := leaseOf(t, cs, "K7XQ2M"); l.Annotations[annotationGraceDeadline] == "" || l.Annotations[annotationStalledSince] == "" {
			t.Fatalf("annotations %v, want both writes", l.Annotations)
		}
	})
	t.Run("release", func(t *testing.T) {
		a, cs := racedLease(t, stall)
		if err := a.Release(ctx, "K7XQ2M"); err != nil {
			t.Fatalf("Release: %v", err)
		}
		if o := parseOrigin(leaseOf(t, cs, "K7XQ2M")); o.Holder != "" {
			t.Fatalf("still held by %q", o.Holder)
		}
	})
}

// A retry never lands on a newer claim: the broadcaster came back (on this
// pod, so the holder reads the same) while the old session's write was in
// flight, and the live broadcast must not be graced, released or marked
// stalled in its place.
func TestARetriedLeaseWriteLeavesANewerClaimAlone(t *testing.T) {
	ctx := context.Background()
	reclaim := func(l *coordv1.Lease) { l.Annotations[annotationGeneration] = "2" }
	for name, write := range map[string]func(*Coordinator) error{
		"grace":   func(c *Coordinator) error { return c.EnterGrace(ctx, "K7XQ2M") },
		"release": func(c *Coordinator) error { return c.Release(ctx, "K7XQ2M") },
		"stall":   func(c *Coordinator) error { return c.SetStalled(ctx, "K7XQ2M", true) },
	} {
		t.Run(name, func(t *testing.T) {
			a, cs := racedLease(t, reclaim)
			if err := write(a); err != nil {
				t.Fatal(err)
			}
			l := leaseOf(t, cs, "K7XQ2M")
			if o := parseOrigin(l); o.Holder != "pod-a" || o.Generation != 2 ||
				l.Annotations[annotationGraceDeadline] != "" || l.Annotations[annotationStalledSince] != "" {
				t.Fatalf("the newer claim was written over: %+v %v", o, l.Annotations)
			}
		})
	}
}

// R74 (docs/76): a PoP reservation is a broadcast Lease carrying the gawk/pop
// label, and the Origin view surfaces which PoP holds it so EnsureEdge can
// tell a reservation from a vanished origin. A Lease without the label reads
// Pop "".
func TestResolveSurfacesPopLabel(t *testing.T) {
	cs := newLeaseClient()
	c := newTestCoordinator(t, cs, "pod-a", newFakeClock(), nil)
	ctx := context.Background()
	for _, tc := range []struct {
		id, pop string
	}{{"AAAAAA", "lan-party"}, {"BBBBBB", ""}} {
		labels := map[string]string{LeaseLabelKey: LeaseLabelValue}
		if tc.pop != "" {
			labels[PopLabelKey] = tc.pop
		}
		_, err := cs.CoordinationV1().Leases("gawk").Create(ctx, &coordv1.Lease{
			ObjectMeta: metav1.ObjectMeta{Name: leaseName(tc.id), Namespace: "gawk", Labels: labels},
		}, metav1.CreateOptions{})
		if err != nil {
			t.Fatalf("create %s: %v", tc.id, err)
		}
		o, err := c.Resolve(ctx, tc.id)
		if err != nil {
			t.Fatalf("Resolve %s: %v", tc.id, err)
		}
		if o.Pop != tc.pop || o.Holder != "" {
			t.Errorf("Resolve %s = %+v, want Pop %q and no holder", tc.id, o, tc.pop)
		}
	}
	if PopLabelKey != "gawk/pop" {
		t.Errorf("PopLabelKey = %q, want gawk/pop", PopLabelKey)
	}
	// The Pop CR package names the same label (W1-pops hand-off).
	if PopLabelKey != pops.LabelKey {
		t.Errorf("PopLabelKey = %q, pops.LabelKey = %q: they must be equal", PopLabelKey, pops.LabelKey)
	}
}

// ---- R74 PoP reservations (docs/76 item 14) --------------------------------

func leaseOf(t *testing.T, cs *fake.Clientset, id string) *coordv1.Lease {
	t.Helper()
	l, err := cs.CoordinationV1().Leases("gawk").Get(context.Background(), leaseName(id), metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get lease %s: %v", id, err)
	}
	return l
}

// A reservation is a broadcast Lease with the gawk/pop label, no holder and
// generation 0, so the PoP's first claim is generation 1. A second Reserve
// of the same ID is a conflict, whoever asks.
func TestReserveCreatesAHolderlessPopLease(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	if err := a.Reserve(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatalf("Reserve: %v", err)
	}
	l := leaseOf(t, cs, "K7XQ2M")
	if l.Labels[LeaseLabelKey] != LeaseLabelValue || l.Labels[PopLabelKey] != "lan-party" {
		t.Errorf("labels = %v, want broadcast + gawk/pop=lan-party", l.Labels)
	}
	o := parseOrigin(l)
	if o.Holder != "" || o.Generation != 0 || o.Pop != "lan-party" {
		t.Errorf("origin = %+v, want no holder, generation 0, Pop lan-party", o)
	}
	if l.Spec.RenewTime == nil || !l.Spec.RenewTime.Time.Equal(clock.Now()) {
		t.Errorf("renewTime = %v, want now", l.Spec.RenewTime)
	}
	for _, pop := range []string{"lan-party", "other"} {
		if err := a.Reserve(ctx, "K7XQ2M", pop); !errors.Is(err, ErrConflict) {
			t.Errorf("second Reserve by %s = %v, want ErrConflict", pop, err)
		}
	}
	// A live home broadcast is a conflict too.
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatal(err)
	}
	if err := a.Reserve(ctx, "AAA234", "lan-party"); !errors.Is(err, ErrConflict) {
		t.Errorf("Reserve over a home broadcast = %v, want ErrConflict", err)
	}
}

// 40 dormant reservations do not count against the fleet's -max-broadcasts:
// the cap counts gawk/lease=broadcast,!gawk/pop. Reserve itself applies no
// fleet cap (the PoP's own limit is enforced by the link-home pod).
func TestDormantReservationsDoNotCountAgainstTheFleetCap(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) { o.MaxBroadcasts = 1 })
	ctx := context.Background()

	for i := range 40 {
		if err := a.Reserve(ctx, fmt.Sprintf("R%05d", i), "lan-party"); err != nil {
			t.Fatalf("Reserve %d: %v", i, err)
		}
	}
	if n, err := a.CountReservations(ctx, "lan-party"); err != nil || n != 40 {
		t.Fatalf("CountReservations = %d, %v; want 40", n, err)
	}
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatalf("home mint beside 40 reservations: %v", err)
	}
	if _, err := a.Claim(ctx, "BBB234", false); !errors.Is(err, ErrMaxBroadcasts) {
		t.Fatalf("second home mint = %v, want ErrMaxBroadcasts", err)
	}
	// A forwarded (held) reservation does not count either.
	if _, err := a.ClaimForPop(ctx, "R00000", "lan-party", false); err != nil {
		t.Fatalf("ClaimForPop: %v", err)
	}
	if err := a.Delete(ctx, "AAA234"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Claim(ctx, "CCC234", false); err != nil {
		t.Fatalf("home mint beside a forwarded reservation: %v", err)
	}
}

// Claim refuses a gawk/pop Lease to every claimant, with or without force,
// and leaves it untouched; only ClaimForPop with the matching PoP takes it.
func TestClaimRefusesAReservation(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	if err := a.Reserve(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatal(err)
	}
	before := leaseOf(t, cs, "K7XQ2M").ResourceVersion
	for _, force := range []bool{false, true} {
		if _, err := a.Claim(ctx, "K7XQ2M", force); !errors.Is(err, ErrReserved) {
			t.Errorf("Claim(force=%v) = %v, want ErrReserved", force, err)
		}
	}
	if _, err := a.ClaimForPop(ctx, "K7XQ2M", "other-pop", true); !errors.Is(err, ErrReserved) {
		t.Errorf("ClaimForPop by another PoP = %v, want ErrReserved", err)
	}
	if got := leaseOf(t, cs, "K7XQ2M").ResourceVersion; got != before {
		t.Errorf("a refused claim wrote the lease (rv %s -> %s)", before, got)
	}
	if _, held := a.OriginGeneration("K7XQ2M"); held {
		t.Error("a refused claim started a renew loop")
	}

	gen, err := a.ClaimForPop(ctx, "K7XQ2M", "lan-party", false)
	if err != nil || gen != 1 {
		t.Fatalf("ClaimForPop = %d, %v; want generation 1", gen, err)
	}
	o := parseOrigin(leaseOf(t, cs, "K7XQ2M"))
	if o.Holder != "pod-a" || o.Pop != "lan-party" || o.Addr != "pod-a:4433" {
		t.Errorf("claimed reservation = %+v, want pod-a holding for lan-party", o)
	}
	// Still refused to an ordinary claimant while held.
	if _, err := a.Claim(ctx, "K7XQ2M", true); !errors.Is(err, ErrReserved) {
		t.Errorf("Claim of a held reservation = %v, want ErrReserved", err)
	}

	// ClaimForPop never creates and never takes an ordinary broadcast.
	if _, err := a.ClaimForPop(ctx, "NOPE23", "lan-party", true); !errors.Is(err, ErrNotFound) {
		t.Errorf("ClaimForPop of no lease = %v, want ErrNotFound", err)
	}
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ClaimForPop(ctx, "AAA234", "lan-party", true); !errors.Is(err, ErrReserved) {
		t.Errorf("ClaimForPop of a home broadcast = %v, want ErrReserved", err)
	}
}

// The 4013 path: the leg's origin Releases the Lease and it is a dormant
// reservation again. Delete (the hub's grace expiry) is a no-op on it, and
// Release clears a grace stamp so the janitor does not reap it at the
// deadline. DeleteReservation is the explicit end.
func TestReleaseReturnsALeaseToAReservationThatDeleteKeeps(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	if err := a.Reserve(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ClaimForPop(ctx, "K7XQ2M", "lan-party", false); err != nil {
		t.Fatal(err)
	}
	if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
		t.Fatal(err)
	}
	if _, ok := leaseOf(t, cs, "K7XQ2M").Annotations[annotationGraceDeadline]; !ok {
		t.Fatal("EnterGrace stamped no deadline")
	}
	if err := a.Release(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Release: %v", err)
	}
	l := leaseOf(t, cs, "K7XQ2M")
	if o := parseOrigin(l); o.Holder != "" || o.Pop != "lan-party" || o.Generation != 1 {
		t.Errorf("released = %+v, want a reservation at generation 1", o)
	}
	if d, ok := l.Annotations[annotationGraceDeadline]; ok {
		t.Errorf("Release kept the grace deadline %q", d)
	}

	if err := a.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	leaseOf(t, cs, "K7XQ2M") // still there
	if err := b.Delete(ctx, "K7XQ2M"); err != nil {
		t.Fatalf("Delete from another pod: %v", err)
	}
	leaseOf(t, cs, "K7XQ2M")

	if err := a.DeleteReservation(ctx, "K7XQ2M", "other-pop"); !errors.Is(err, ErrReserved) {
		t.Errorf("DeleteReservation by another PoP = %v, want ErrReserved", err)
	}
	leaseOf(t, cs, "K7XQ2M")
	if err := a.DeleteReservation(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatalf("DeleteReservation: %v", err)
	}
	if _, err := a.Resolve(ctx, "K7XQ2M"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Resolve after DeleteReservation = %v, want ErrNotFound", err)
	}
	if err := a.DeleteReservation(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatalf("DeleteReservation is idempotent: %v", err)
	}
	// It never deletes a home broadcast.
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatal(err)
	}
	if err := a.DeleteReservation(ctx, "AAA234", "lan-party"); !errors.Is(err, ErrReserved) {
		t.Errorf("DeleteReservation of a home broadcast = %v, want ErrReserved", err)
	}
	leaseOf(t, cs, "AAA234")
}

// ReleaseGeneration is the linger's fenced hand-back: it releases only the
// claim it names. A newer claim of the same Lease on this pod (the PoP's
// redial racing the linger) keeps its holdership and its renew loop; a
// graced claim (EnterGrace stopped renewing) is still released.
func TestReleaseGenerationReleasesOnlyThatClaim(t *testing.T) {
	cs := newLeaseClient()
	a := newTestCoordinator(t, cs, "pod-a", newFakeClock(), nil)
	ctx := context.Background()
	if err := a.Reserve(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatal(err)
	}
	g1, err := a.ClaimForPop(ctx, "K7XQ2M", "lan-party", true)
	if err != nil {
		t.Fatal(err)
	}
	g2, err := a.ClaimForPop(ctx, "K7XQ2M", "lan-party", true)
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := a.ReleaseGeneration(ctx, "K7XQ2M", g1); err != nil || ok {
		t.Fatalf("ReleaseGeneration(stale %d) = %v, %v; want not released", g1, ok, err)
	}
	if o := parseOrigin(leaseOf(t, cs, "K7XQ2M")); o.Holder != "pod-a" || o.Generation != g2 {
		t.Fatalf("after a stale release: %+v, want held at %d", o, g2)
	}
	if gen, held := a.OriginGeneration("K7XQ2M"); !held || gen != g2 {
		t.Fatalf("the newer claim's renew loop stopped: %d %v", gen, held)
	}

	if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
		t.Fatal(err)
	}
	if ok, err := a.ReleaseGeneration(ctx, "K7XQ2M", g2); err != nil || !ok {
		t.Fatalf("ReleaseGeneration(graced %d) = %v, %v; want released", g2, ok, err)
	}
	l := leaseOf(t, cs, "K7XQ2M")
	if o := parseOrigin(l); o.Holder != "" || o.Pop != "lan-party" || o.Generation != g2 {
		t.Fatalf("released = %+v, want a dormant reservation at %d", o, g2)
	}
	if _, ok := l.Annotations[annotationGraceDeadline]; ok {
		t.Error("the release kept the grace deadline")
	}
}

// The janitor keeps a renewed dormant reservation however old it is, and
// reaps one whose renewals stopped past grace+duration (the orphan sweep:
// a link-home pod that died with nobody taking the link over). Only the
// named PoP's holder-less reservations are renewed.
func TestJanitorKeepsRenewedReservations(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()

	for _, r := range []struct{ id, pop string }{{"AAAAA2", "lan-party"}, {"BBBBB2", "lan-party"}, {"CCCCC2", "other-pop"}} {
		if err := a.Reserve(ctx, r.id, r.pop); err != nil {
			t.Fatal(err)
		}
	}
	// BBBBB2 is forwarded: its origin renews it, RenewReservations must not.
	if _, err := a.ClaimForPop(ctx, "BBBBB2", "lan-party", false); err != nil {
		t.Fatal(err)
	}
	a.stopRenew("BBBBB2")
	heldRenew := leaseOf(t, cs, "BBBBB2").Spec.RenewTime.Time

	for range 4 {
		clock.Advance(2 * time.Minute)
		if err := a.RenewReservations(ctx, "lan-party"); err != nil {
			t.Fatalf("RenewReservations: %v", err)
		}
		a.JanitorSweep(ctx)
	}
	if got := leaseOf(t, cs, "AAAAA2").Spec.RenewTime.Time; !got.Equal(clock.Now()) {
		t.Errorf("renewed reservation renewTime = %v, want %v", got, clock.Now())
	}
	list, err := cs.CoordinationV1().Leases("gawk").List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, l := range list.Items {
		got[l.Name] = true
	}
	if !got[leaseName("AAAAA2")] {
		t.Error("janitor reaped a renewed reservation")
	}
	// 8 minutes without renewal: past grace (5m) + duration. Reaped, the
	// held-but-silent one too (its origin crashed; RenewReservations never
	// renewed it, which is what this checks).
	if got[leaseName("CCCCC2")] || got[leaseName("BBBBB2")] {
		t.Errorf("janitor kept stale leases (RenewReservations renewed a held one?): %v; held renewTime was %v", got, heldRenew)
	}
}

// A dormant reservation is never reaped for a grace stamp it carries from
// an earlier leg: only a stale renewal ends it.
func TestJanitorExemptsHolderlessReservationsFromTheGraceDeadline(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	ctx := context.Background()
	if err := a.Reserve(ctx, "K7XQ2M", "lan-party"); err != nil {
		t.Fatal(err)
	}
	l := leaseOf(t, cs, "K7XQ2M")
	l.Annotations[annotationGraceDeadline] = clock.Now().Add(-time.Minute).UTC().Format(time.RFC3339)
	if _, err := cs.CoordinationV1().Leases("gawk").Update(ctx, l, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	a.JanitorSweep(ctx)
	leaseOf(t, cs, "K7XQ2M")
}

// The informer cache answers ListReservations, and OnOriginClaimed fires on
// every pod when a reservation gains a holder (the PoP's leg landed): not
// for an ordinary broadcast's claim after a drain release, and not for a
// force-take of a reservation that already had a holder.
func TestOnOriginClaimedAndListReservations(t *testing.T) {
	cs := newLeaseClient()
	clock := newFakeClock()
	var mu sync.Mutex
	var claimed []string
	// No renewals: at the tests' 20 ms, on a loaded machine, pod-a's could
	// win the CAS every time pod-c's force-take below tries it.
	a := newTestCoordinator(t, cs, "pod-a", clock, func(o *Options) { o.RenewInterval = time.Hour })
	b := newTestCoordinator(t, cs, "pod-b", clock, func(o *Options) {
		o.OnOriginClaimed = func(id string, o Origin) {
			mu.Lock()
			claimed = append(claimed, id+"@"+o.Holder+"/"+o.Pop)
			mu.Unlock()
		}
	})
	c := newTestCoordinator(t, cs, "pod-c", clock, nil)
	seen := func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), claimed...)
	}
	watching := leaseWatchRegistered(cs)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go b.Run(ctx)
	<-watching
	if !b.WaitLeaseSync(ctx) {
		t.Fatal("WaitLeaseSync")
	}

	// An ordinary broadcast released by a drain and re-claimed: no event.
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatal(err)
	}
	a.ReleaseAll(ctx)
	if _, err := a.Claim(ctx, "AAA234", false); err != nil {
		t.Fatal(err)
	}

	for _, id := range []string{"K7XQ2M", "M2QX7K"} {
		if err := a.Reserve(ctx, id, "lan-party"); err != nil {
			t.Fatal(err)
		}
	}
	waitFor(t, 15*time.Second, func() bool { return len(b.ListReservations("lan-party")) == 2 }, "pod-b to list both reservations")
	if got := b.ListReservations("lan-party"); got[0] != "K7XQ2M" || got[1] != "M2QX7K" {
		t.Errorf("ListReservations = %v, want [K7XQ2M M2QX7K]", got)
	}
	if got := b.ListReservations("other-pop"); len(got) != 0 {
		t.Errorf("ListReservations(other-pop) = %v", got)
	}

	if _, err := a.ClaimForPop(ctx, "K7XQ2M", "lan-party", false); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 15*time.Second, func() bool { return len(seen()) == 1 }, "OnOriginClaimed")
	if got := seen(); got[0] != "K7XQ2M@pod-a/lan-party" {
		t.Errorf("OnOriginClaimed = %v, want K7XQ2M@pod-a/lan-party", got)
	}
	// A force-take of the held reservation by another pod is a re-home, not
	// a claim out of a reservation.
	if _, err := c.ClaimForPop(ctx, "K7XQ2M", "lan-party", true); err != nil {
		t.Fatal(err)
	}
	// Fence: a later, observable event proves the informer got past the
	// force-take.
	if _, err := a.ClaimForPop(ctx, "M2QX7K", "lan-party", false); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 15*time.Second, func() bool { return len(seen()) == 2 }, "second OnOriginClaimed")
	if got := seen(); got[1] != "M2QX7K@pod-a/lan-party" {
		t.Errorf("events = %v, want the second to be M2QX7K's", got)
	}
}
