package serve

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/internal/popsrv/popsrvtest"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/pops"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Run itself, in cluster mode with rooms and PoPs on, against fake clients:
// the production wiring, not a copy of it. Before Options.Env every cluster
// builder read rest.InClusterConfig and the downward API directly, so this
// path could only be reached inside a pod, and the tests that needed a fleet
// built one by hand.
func TestRunWiresClusterModeFromTheInjectedEnv(t *testing.T) {
	noKube(t)
	// The fake trackers speak plain LIST+WATCH.
	popsrvtest.DisableWatchListClient(t)

	kube := fake.NewClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{
			rooms.GroupVersionResource: rooms.ListKind,
			pops.GroupVersionResource:  pops.ListKind,
		})
	var (
		mu      sync.Mutex
		watched []string
	)
	note := func(action k8stesting.Action) {
		mu.Lock()
		watched = append(watched, action.GetNamespace()+"/"+action.GetResource().Resource)
		mu.Unlock()
	}
	kube.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) { note(a); return false, nil, nil })
	dyn.PrependReactor("list", "*", func(a k8stesting.Action) (bool, runtime.Object, error) { note(a); return false, nil, nil })
	saw := func(what string) bool {
		mu.Lock()
		defer mu.Unlock()
		return slices.Contains(watched, what)
	}

	cfg := parseCfg(t, "-addr", "127.0.0.1:0", "-metrics-addr", "off",
		"-cluster-mode", "-internal-psk", "psk", "-internal-server-name", "relay.example",
		"-rooms", "-room-cameras", "-room-calls", "-resume-token-key", strings.Repeat("ab", 32), "-pops")
	env := &Env{PodName: "relay-0", PodIP: "10.0.0.7", Namespace: "gawk", Kube: kube, Dynamic: dyn}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var (
		wired   Wired
		callErr error
		reached = map[string]bool{}
	)
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, cfg, devCertFunc(t), slog.New(slog.DiscardHandler), Options{
			Env: env,
			Extra: []func(context.Context, Wired) error{func(ctx context.Context, w Wired) error {
				wired = w
				// Every informer the wiring starts reads the injected
				// clients, in the injected namespace.
				deadline := time.Now().Add(10 * time.Second)
				for !(saw("gawk/leases") && saw("gawk/rooms") && saw("gawk/pops")) {
					if time.Now().After(deadline) {
						break
					}
					time.Sleep(10 * time.Millisecond)
				}
				// The registry writes through the cluster's store: a room minted
				// here is a Room CR that this pod leases, not a room of its own.
				var res roomsrv.MintResult
				if res, callErr = w.Rooms.MintCall(ctx, roomsrv.MintCallRequest{}); callErr == nil {
					cr, err := dyn.Resource(rooms.GroupVersionResource).Namespace("gawk").Get(ctx, res.Code, metav1.GetOptions{})
					reached["Reserve writes the CR"] = err == nil
					var gen int64
					if err == nil {
						gen, _, _ = unstructured.NestedInt64(cr.Object, "status", "lease", "generation")
					}
					epoch, ok := w.Rooms.Epoch(res.Code)
					reached["the epoch is the lease generation"] = ok && gen > 0 && epoch == uint64(gen)
					w.Rooms.EndRoom(res.Code, wire.RoomEndReasonOperator)
					_, err = dyn.Resource(rooms.GroupVersionResource).Namespace("gawk").Get(ctx, res.Code, metav1.GetOptions{})
					reached["ending the room deletes the CR"] = apierrors.IsNotFound(err)
				}
				cancel()
				<-ctx.Done()
				return nil
			}},
		})
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run = %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("Run did not return")
	}

	if wired.Coord == nil || wired.Rooms == nil || wired.Reservations == nil {
		t.Fatalf("cluster wiring incomplete: coord=%v rooms=%v reservations=%v",
			wired.Coord != nil, wired.Rooms != nil, wired.Reservations != nil)
	}
	if callErr != nil {
		t.Errorf("minting a call through the wired registry: %v", callErr)
	}
	for what, ok := range reached {
		if !ok {
			t.Errorf("the room registry does not use the cluster store: not true that %s", what)
		}
	}
	for _, what := range []string{"gawk/leases", "gawk/rooms", "gawk/pops"} {
		if !saw(what) {
			mu.Lock()
			t.Errorf("nothing listed %s through the injected clients (saw %v)", what, watched)
			mu.Unlock()
		}
	}
}
