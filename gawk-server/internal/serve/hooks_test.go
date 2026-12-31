package serve

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"reflect"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// noBroadcasts is a room registry's view of a relay with none.
type noBroadcasts struct{}

func (noBroadcasts) BroadcastState(string) (roomsrv.BroadcastState, bool) {
	return roomsrv.BroadcastState{}, false
}

// A hook nobody binds is a feature that is silently off in production, the
// registryOptions failure one step over: a relay with everything on binds
// every hook the hub has.
func TestHubHooksBindEveryHook(t *testing.T) {
	coord, err := cluster.New(cluster.Options{Client: fake.NewClientset(), Namespace: "gawk", PodName: "pod-a", AdvertiseAddr: "pod-a:4433"})
	if err != nil {
		t.Fatal(err)
	}
	h := reflect.ValueOf(hubHooks(hubPeers{coord: coord}, slog.New(slog.DiscardHandler)))
	for i := range h.NumField() {
		if h.Field(i).IsNil() {
			t.Errorf("hub.Hooks.%s is not bound", h.Type().Field(i).Name)
		}
	}
}

// A failed stall stamp says which way it was going: a failed clear is the one
// that leaves a live tile showing as away on the other pods.
func TestAFailedStallStampSaysWhichWay(t *testing.T) {
	kube := fake.NewClientset()
	kube.PrependReactor("*", "leases", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("api down")
	})
	coord, err := cluster.New(cluster.Options{Client: kube, Namespace: "gawk", PodName: "pod-a", AdvertiseAddr: "pod-a:4433"})
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	h := hubHooks(hubPeers{coord: coord}, slog.New(slog.NewTextHandler(&buf, nil)))
	h.OnPublisherStalled("K7XQ2M", false)
	if got := buf.String(); !strings.Contains(got, "lease stall stamp failed") || !strings.Contains(got, "stalled=false") {
		t.Errorf("log = %q, want the failure and stalled=false", got)
	}
}

// A home mint never draws a room's code nor an ID a PoP has reserved
// (docs/44 §4.2, docs/76 item 14), and a broadcast's events name the PoP it
// is reserved for.
func TestHubHooksReserveRoomCodesAndPoPIDs(t *testing.T) {
	res := popsrv.NewMemReservations()
	if got, err := res.Reserve(context.Background(), "K7XQ2M", "lan-party", 0); err != nil || got != poplink.ReservedOK {
		t.Fatalf("Reserve = %q, %v", got, err)
	}
	reg := roomsrv.NewRegistry(roomsrv.Options{Broadcasts: noBroadcasts{}, Obfuscate: func(s string) string { return s }, Log: slog.New(slog.DiscardHandler)})
	if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "roomaa", DisplayCode: "ROOMAA"}); err != nil {
		t.Fatal(err)
	}

	both := hubHooks(hubPeers{rooms: reg, pops: res}, slog.New(slog.DiscardHandler))
	for id, want := range map[string]bool{"K7XQ2M": true, "ROOMAA": true, "ABC234": false} {
		if got := both.IDReserved(id); got != want {
			t.Errorf("IDReserved(%s) = %v, want %v", id, got, want)
		}
	}
	if got := both.PopOf("K7XQ2M"); got != "lan-party" {
		t.Errorf("PopOf(reserved) = %q, want lan-party", got)
	}
	if got := both.PopOf("ABC234"); got != "" {
		t.Errorf("PopOf(home broadcast) = %q, want none", got)
	}

	// With rooms and PoPs off nothing is reserved, and every hook a
	// single-pod relay's hub calls is safe.
	off := hubHooks(hubPeers{}, slog.New(slog.DiscardHandler))
	if off.IDReserved("K7XQ2M") || off.PopOf("K7XQ2M") != "" {
		t.Error("a relay with no rooms and no PoPs reserves an ID")
	}
	off.OnPublisherClosed("K7XQ2M")
	off.OnBroadcastExpired("K7XQ2M")
	off.OnOriginEnded(hub.BroadcastEnd{})
}

// The hub's mint consults the bound hook: with every draw reserved it gives
// up rather than handing out a PoP's ID.
func TestHubMintSkipsReservedIDs(t *testing.T) {
	log := slog.New(slog.DiscardHandler)
	r := hub.NewRegistry(log, hub.Options{})
	r.Bind(hubHooks(hubPeers{pops: reserveAll{}}, log))
	if id, _, err := r.StartPublish(); err == nil {
		t.Fatalf("minted %s with every ID reserved", id)
	}
}

// reserveAll owns every ID.
type reserveAll struct{ popsrv.Reservations }

func (reserveAll) Owner(string) (string, bool) { return "lan-party", true }

// A publisher that leaves flips its room's tile to away, and an expired
// broadcast leaves the room: the hub's two lifecycle hooks reach the
// registry with rooms on.
func TestHubHooksReachTheRoomRegistry(t *testing.T) {
	log := slog.New(slog.DiscardHandler)
	r := hub.NewRegistry(log, hub.Options{})
	reg := roomsrv.NewRegistry(roomsrv.Options{Broadcasts: noBroadcasts{}, Obfuscate: r.ObfuscateID, Log: log})
	r.Bind(hubHooks(hubPeers{rooms: reg}, log))
	id, pub, err := r.StartPublish()
	if err != nil {
		t.Fatal(err)
	}
	cr := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic}}
	cr.Name = "5up4xw"
	cr.Status.Attachments = []rooms.Attachment{{BroadcastID: id, Label: "pc"}}
	if !reg.AdoptDynamic(cr) {
		t.Fatal("adopt refused")
	}
	attached := func() int {
		for _, row := range reg.Stats() {
			return row.Attachments
		}
		return -1
	}
	if n := attached(); n != 1 {
		t.Fatalf("the adopted room has %d attachments, want 1", n)
	}
	pub.Close()
	r.EndBroadcast(id)
	if n := attached(); n != 0 {
		t.Errorf("the room still has %d attachments after its broadcast ended", n)
	}
}
