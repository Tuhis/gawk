package cluster

import (
	"context"
	"errors"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

// R89 (docs/93 §5.2 step 5): a camera's origin Lease names its room from the
// write that creates it, so the read by which an edge finds the origin also
// tells it the broadcast needs a view ticket. A stream's Lease says nothing.
func TestClaimCameraMarksTheLeaseAtCreation(t *testing.T) {
	cs := fake.NewClientset()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()

	gen, err := a.ClaimCamera(ctx, "K7XQ2M", "faces")
	if err != nil || gen != 1 {
		t.Fatalf("ClaimCamera = %d, %v", gen, err)
	}
	lease, err := cs.CoordinationV1().Leases("gawk").Get(ctx, "gawk-bc-k7xq2m", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if lease.Annotations[annotationCameraRoom] != "faces" || lease.Labels[LeaseLabelKey] != LeaseLabelValue {
		t.Fatalf("lease = %+v %+v", lease.Annotations, lease.Labels)
	}
	origin, err := b.Resolve(ctx, "K7XQ2M")
	if err != nil || origin.CameraRoom != "faces" || origin.Holder != "pod-a" {
		t.Fatalf("another pod resolves %+v, %v", origin, err)
	}
	// The mark survives the origin's own lease writes.
	if err := a.EnterGrace(ctx, "K7XQ2M"); err != nil {
		t.Fatal(err)
	}
	if origin, _ := b.Resolve(ctx, "K7XQ2M"); origin.CameraRoom != "faces" {
		t.Fatalf("after a grace stamp: %+v", origin)
	}

	// A stream.
	if _, err := a.Claim(ctx, "ABCDEF", false); err != nil {
		t.Fatal(err)
	}
	if origin, _ := b.Resolve(ctx, "ABCDEF"); origin.CameraRoom != "" {
		t.Fatalf("a stream's lease names a camera room: %+v", origin)
	}

	// A camera claim never takes a Lease that exists, and needs a room.
	if _, err := b.ClaimCamera(ctx, "ABCDEF", "faces"); !errors.Is(err, ErrHeldElsewhere) {
		t.Fatalf("camera claim over an existing lease: %v", err)
	}
	if origin, _ := b.Resolve(ctx, "ABCDEF"); origin.CameraRoom != "" || origin.Holder != "pod-a" {
		t.Fatalf("the refused claim changed the lease: %+v", origin)
	}
	if _, err := a.ClaimCamera(ctx, "QWERTY", ""); err == nil {
		t.Fatal("a camera claim without a room succeeded")
	}
}

// A camera counts toward the fleet-wide -max-broadcasts like any broadcast.
func TestCameraCountsTowardClusterMaxBroadcasts(t *testing.T) {
	cs := fake.NewClientset()
	a := newTestCoordinator(t, cs, "pod-a", newFakeClock(), func(o *Options) { o.MaxBroadcasts = 1 })
	ctx := context.Background()
	if _, err := a.ClaimCamera(ctx, "K7XQ2M", "faces"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Claim(ctx, "ABCDEF", false); !errors.Is(err, ErrMaxBroadcasts) {
		t.Fatalf("a stream past the cap: %v", err)
	}
	if _, err := a.ClaimCamera(ctx, "QWERTY", "faces"); !errors.Is(err, ErrMaxBroadcasts) {
		t.Fatalf("a camera past the cap: %v", err)
	}
}

// A camera never reconnects on its resume token (docs/93 D6). The claim
// refuses a plain reclaim of a camera's Lease from the Lease it just read,
// so the refusal does not depend on the caller's informer cache having seen
// the camera mark: forced or not, live holder or stale, on any pod.
func TestClaimRefusesAPlainReclaimOfACameraLease(t *testing.T) {
	cs := fake.NewClientset()
	clock := newFakeClock()
	a := newTestCoordinator(t, cs, "pod-a", clock, nil)
	b := newTestCoordinator(t, cs, "pod-b", clock, nil)
	ctx := context.Background()
	if _, err := a.ClaimCamera(ctx, "K7XQ2M", "faces"); err != nil {
		t.Fatal(err)
	}
	for _, c := range []*Coordinator{a, b} {
		for _, force := range []bool{false, true} {
			if _, err := c.Claim(ctx, "K7XQ2M", force); !errors.Is(err, ErrCamera) {
				t.Fatalf("%s Claim(force=%v) of a camera's lease = %v, want ErrCamera", c.opts.PodName, force, err)
			}
		}
	}
	origin, err := b.Resolve(ctx, "K7XQ2M")
	if err != nil || origin.Holder != "pod-a" || origin.Generation != 1 || origin.CameraRoom != "faces" {
		t.Fatalf("a refused reclaim changed the lease: %+v, %v", origin, err)
	}
}
