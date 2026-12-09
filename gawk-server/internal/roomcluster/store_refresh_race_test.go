package roomcluster

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// parkedSecrets wraps the store's client so one Secret read can be held
// mid-flight. It parks OUTSIDE the fake client, which runs its reactors under
// one lock: a reactor that waits would hold up every other call too.
type parkedSecrets struct {
	dynamic.Interface
	calls   atomic.Int32
	nth     atomic.Int32 // which read parks, counted from arm(); 0 = none
	arrived chan struct{}
	gate    chan struct{}
}

func (p *parkedSecrets) Resource(gvr schema.GroupVersionResource) dynamic.NamespaceableResourceInterface {
	inner := p.Interface.Resource(gvr)
	if gvr != secretGVR {
		return inner
	}
	return parkedResource{NamespaceableResourceInterface: inner, p: p}
}

type parkedResource struct {
	dynamic.NamespaceableResourceInterface
	p *parkedSecrets
}

func (r parkedResource) Namespace(ns string) dynamic.ResourceInterface {
	return parkedNamespace{ResourceInterface: r.NamespaceableResourceInterface.Namespace(ns), p: r.p}
}

type parkedNamespace struct {
	dynamic.ResourceInterface
	p *parkedSecrets
}

func (n parkedNamespace) Get(ctx context.Context, name string, o metav1.GetOptions, sub ...string) (*unstructured.Unstructured, error) {
	if nth := n.p.nth.Load(); nth != 0 && n.p.calls.Add(1) == nth {
		close(n.p.arrived)
		<-n.p.gate
	}
	return n.ResourceInterface.Get(ctx, name, o, sub...)
}

// arm parks the next Secret read until release; `parked` closes when it has
// arrived.
func (p *parkedSecrets) arm() (parked <-chan struct{}, release func()) {
	p.arrived, p.gate = make(chan struct{}), make(chan struct{})
	p.nth.Store(1)
	return p.arrived, func() { close(p.gate) }
}

// heldStaticWithSecret adopts a static room whose spec refresh reads a
// Secret, so a test can hold that refresh mid-flight.
func heldStaticWithSecret(t *testing.T) (*testStore, *parkedSecrets, *rooms.Room) {
	t.Helper()
	ref := &rooms.SecretKeyRef{Name: "room-tuhisroom", Key: "attachSecret"}
	client := newFakeDynamic(t, roomObject(t, staticCR("tuhisroom", ref)),
		secretObject("room-tuhisroom", map[string]string{"attachSecret": "s3cret"}))
	secrets := &parkedSecrets{Interface: client}
	a := newTestStore(t, client, "pod-a", newFakeClock(), func(o *Options) {
		o.RenewInterval = time.Hour
		o.Client = secrets
	})
	if err := a.Adopt(context.Background(), "tuhisroom"); err != nil {
		t.Fatalf("Adopt: %v", err)
	}
	return a, secrets, getRoom(t, client, "tuhisroom")
}

func renamed(r *rooms.Room, name string) *rooms.Room {
	out := r.DeepCopy()
	out.Spec.DisplayName = name
	return out
}

// A held static room's spec refresh checked "held" on the informer's
// goroutine and upserted from another one, a Secret read later. A lease lost
// in between ended the room here (OnLeaseLost), and the late upsert then
// CREATED it again: a second copy of a room that lives on another pod, with
// no lease behind it and nothing left to end it.
func TestALateSpecRefreshDoesNotRecreateARoomWhoseLeaseWasLost(t *testing.T) {
	a, secrets, cur := heldStaticWithSecret(t)
	gen, _ := a.Holding("tuhisroom")
	parked, release := secrets.arm()

	edited := renamed(cur, "Renamed")
	a.observe(roomObject(t, cur), roomObject(t, edited))
	<-parked

	taken := edited.DeepCopy()
	taken.Status.Lease = &rooms.Lease{Holder: "pod-b", Generation: gen + 1}
	a.observe(roomObject(t, edited), roomObject(t, taken))
	select {
	case <-a.lost:
	case <-time.After(15 * time.Second):
		t.Fatal("the take was not reported as a lost lease")
	}

	release()
	time.Sleep(200 * time.Millisecond) // the refresh has nothing left to wait for
	if ups, _, _ := a.reg.snapshot(); len(ups) != 1 {
		t.Fatalf("upserts = %d, want only the adoption's: the refresh upserted a room this pod no longer holds", len(ups))
	}
}

// The same late upsert after the CR was deleted: the room ended fleet-wide
// and came back on this pod alone.
func TestALateSpecRefreshDoesNotRecreateADeletedRoom(t *testing.T) {
	a, secrets, cur := heldStaticWithSecret(t)
	parked, release := secrets.arm()

	edited := renamed(cur, "Renamed")
	a.observe(roomObject(t, cur), roomObject(t, edited))
	<-parked
	a.observeDelete(roomObject(t, edited))

	release()
	time.Sleep(200 * time.Millisecond)
	if ups, _, _ := a.reg.snapshot(); len(ups) != 1 {
		t.Fatalf("upserts = %d, want only the adoption's: the refresh recreated a deleted room", len(ups))
	}
}

// Each refresh ran on its own goroutine, so two edits in a row raced: when
// the first one's Secret read was the slow one it upserted last, and the
// room kept the OLDER spec until the next edit.
func TestSpecRefreshesApplyInTheOrderTheyWereObserved(t *testing.T) {
	a, secrets, cur := heldStaticWithSecret(t)
	parked, release := secrets.arm()

	first := renamed(cur, "First")
	a.observe(roomObject(t, cur), roomObject(t, first))
	<-parked
	second := renamed(first, "Second")
	a.observe(roomObject(t, first), roomObject(t, second))
	waitFor(t, 15*time.Second, func() bool {
		ups, _, _ := a.reg.snapshot()
		return len(ups) >= 2
	}, "the second refresh")

	release()
	time.Sleep(200 * time.Millisecond)
	ups, _, _ := a.reg.snapshot()
	if last := ups[len(ups)-1]; last.DisplayName != "Second" {
		t.Fatalf("the room was left with %q after %d upserts, want the newer spec (Second)", last.DisplayName, len(ups))
	}
}

// What is left of the window (the lease lost between the store's check and
// the registry's lock) is closed in the registry: a refresh never creates.
func TestASpecRefreshIsMarkedRefreshOnly(t *testing.T) {
	a, _, cur := heldStaticWithSecret(t)
	a.observe(roomObject(t, cur), roomObject(t, renamed(cur, "Renamed")))
	waitFor(t, 15*time.Second, func() bool {
		ups, _, _ := a.reg.snapshot()
		return len(ups) == 2
	}, "the refresh")
	ups, _, _ := a.reg.snapshot()
	if ups[0].RefreshOnly {
		t.Error("the adoption's upsert is refresh-only: it could never create the room")
	}
	if !ups[1].RefreshOnly {
		t.Error("the spec refresh may create the room")
	}
}
