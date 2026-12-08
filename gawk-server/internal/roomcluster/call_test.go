package roomcluster

import (
	"context"
	"encoding/json"
	"net/netip"
	"strings"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// callTokens is the transport's Tokens for a registry under test.
type callTokens struct{}

func (callTokens) MintCreator(code string) []byte {
	return []byte("creator-token-16")[:wire.RoomCreatorTokenSize]
}
func (callTokens) VerifyCreator(string, []byte) bool { return true }
func (callTokens) VerifyResume(string, []byte) bool  { return false }
func (callTokens) CameraKey() []byte                 { return []byte("camera-key") }
func (callTokens) PassKey() []byte                   { return []byte("pass-key-pass-key") }
func (callTokens) ShareKey() []byte                  { return []byte("share-key-share-key") }

type noBroadcasts struct{}

func (noBroadcasts) BroadcastState(string) (roomsrv.BroadcastState, bool) {
	return roomsrv.BroadcastState{}, false
}

type callConn struct{ recs chan []byte }

func (c *callConn) Write(_ context.Context, rec []byte) error {
	c.recs <- append([]byte(nil), rec...)
	return nil
}
func (*callConn) Close(uint32, string) {}

// R91 CL1 (docs/95 §4, §9), cluster mode: a call is reserved through the
// store like any dynamic room, so its Room CR exists with this pod as its
// home; the CR says cameras and a temporary Mumble channel and nothing
// about who created it; and a pod that adopts that CR, as it was read back
// from the API, homes a room with cameras and voice.
func TestCallIsReservedAsACRAndARehomedCallKeepsCamerasAndVoice(t *testing.T) {
	withListWatchReflector(t)
	client := newFakeDynamic(t)
	clock := newFakeClock()
	a := newTestStore(t, client, "pod-a", clock, nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runSynced(t, ctx, client, a.Store)

	registry := func(reserve func(context.Context, *rooms.Room) error) *roomsrv.Registry {
		return roomsrv.NewRegistry(roomsrv.Options{
			Broadcasts: noBroadcasts{}, Tokens: callTokens{}, Log: discardLog,
			Cameras: roomsrv.CameraOptions{Enabled: true},
			Calls:   roomsrv.CallOptions{Enabled: true, MaxPerIP: 2},
			Voice:   roomsrv.VoiceOptions{Enabled: true, PublicURL: "https://voice.example/voice", TicketSecret: []byte("0123456789abcdef")},
			Reserve: reserve,
		})
	}
	const creator = "203.0.113.7"
	home := registry(a.Reserve)
	res, err := home.MintCall(ctx, roomsrv.MintCallRequest{Source: netip.MustParseAddr(creator)})
	if err != nil {
		t.Fatalf("MintCall: %v", err)
	}
	if !res.Cameras || !res.Voice {
		t.Fatalf("MintCall = %+v", res)
	}
	if gen, held := a.Holding(res.Code); !held || gen != 1 {
		t.Fatalf("the store does not hold the call's lease: %d, %v", gen, held)
	}

	cr := getRoom(t, client, res.Code)
	if cr.Spec.Kind != rooms.KindDynamic || !cr.Spec.Cameras || cr.Spec.Integrations.Mumble == nil || !cr.Spec.Integrations.Mumble.Temporary {
		t.Fatalf("the call's CR spec = %+v", cr.Spec)
	}
	if l := cr.Status.Lease; l == nil || l.Holder != "pod-a" || cr.Status.EmptySince == nil ||
		cr.Status.CreatorTokenFingerprint != rooms.Fingerprint(res.CreatorToken) || len(cr.Status.Attachments) != 0 {
		t.Fatalf("the call's CR status = %+v", cr.Status)
	}
	// What the API server holds says nothing about where the call came from.
	u, err := client.Resource(rooms.GroupVersionResource).Namespace(testNamespace).Get(ctx, res.Code, metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(u.Object)
	if strings.Contains(string(raw), creator) {
		t.Fatalf("the Room CR carries the creator's address: %s", raw)
	}

	// Another pod adopts the CR it read from the API.
	next := registry(nil)
	if !next.AdoptDynamic(cr) {
		t.Fatal("the call's CR was not adopted")
	}
	conn := &callConn{recs: make(chan []byte, 16)}
	if _, err := next.Join(res.Code, wire.RoomHello{Protocol: 1, Nickname: "back", WantCaps: wire.RoomCapCamera | wire.RoomCapVoice}, roomsrv.Grants{AttachOK: true}, nil, conn); err != nil {
		t.Fatalf("Join on the new home: %v", err)
	}
	st, err := wire.ParseRoomState((<-conn.recs)[wire.RoomRecordHeaderSize:])
	if err != nil {
		t.Fatal(err)
	}
	if st.Caps != wire.RoomCapCamera|wire.RoomCapVoice || st.Flags&wire.RoomStateFlagDynamic == 0 {
		t.Fatalf("re-homed call: caps 0x%02x flags 0x%02x, want cameras and voice", st.Caps, st.Flags)
	}
	if vr := next.VoiceRooms(); len(vr) != 1 || !vr[0].Temporary {
		t.Fatalf("re-homed call: VoiceRooms = %+v", vr)
	}
}
