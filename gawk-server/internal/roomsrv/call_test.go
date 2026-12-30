package roomsrv

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R91 CL1 (docs/95 §5.1, §9): minting a call. A call is a dynamic room with
// cameras, and voice where the relay has a bridge, minted with no broadcast.

var (
	callAddrA = netip.MustParseAddr("203.0.113.7")
	callAddrB = netip.MustParseAddr("2001:db8::42")
)

// callOpts turns calls and cameras on, as -room-calls -room-cameras do.
func callOpts(o *Options) {
	o.Cameras = CameraOptions{Enabled: true, MaxPerRoom: 2}
	o.Calls = CallOptions{Enabled: true, MaxPerIP: 2}
}

func (f *fixture) mintCall(t *testing.T, src netip.Addr) MintResult {
	t.Helper()
	res, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: src})
	if err != nil {
		t.Fatalf("MintCall: %v", err)
	}
	return res
}

// creatorJoin joins as the minting session does: the creator grants and the
// creator token for the first RoomState.
func (f *fixture) creatorJoin(t *testing.T, res MintResult, caps uint8) (*Participant, *fakeConn, wire.RoomState) {
	t.Helper()
	c := newFakeConn()
	p, err := f.reg.Join(res.Code, wire.RoomHello{Protocol: 1, Nickname: "creator", WantCaps: caps}, Grants{Creator: true, AttachOK: true}, res.CreatorToken, c)
	if err != nil {
		t.Fatalf("Join(%s): %v", res.Code, err)
	}
	return p, c, c.nextState(t)
}

// A call mints with no broadcast anywhere: the room is dynamic, has cameras
// and voice, nothing is attached, and the minting session's first RoomState
// carries the creator flag, the creator token and both capabilities. A
// camera starts in it, with no attachment to stand behind.
func TestMintCallCreatesARoomWithCamerasVoiceAndNoBroadcast(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o) })
	res := f.mintCall(t, callAddrA)
	if !rooms.IsDynamicShape(res.Code) || len(res.CreatorToken) != wire.RoomCreatorTokenSize || res.Repeated || !res.Cameras || !res.Voice {
		t.Fatalf("MintCall = %+v", res)
	}
	if got := f.reg.Attachments(res.Code); len(got) != 0 {
		t.Fatalf("a call has attachments: %+v", got)
	}
	p, c, st := f.creatorJoin(t, res, wire.RoomCapCamera|wire.RoomCapVoice)
	if st.Flags != wire.RoomStateFlagDynamic|wire.RoomStateFlagCreator|wire.RoomStateFlagAttachOK {
		t.Errorf("flags = 0x%02x", st.Flags)
	}
	if !bytes.Equal(st.CreatorToken, res.CreatorToken) || !f.tokens.VerifyCreator(res.Code, st.CreatorToken) {
		t.Error("the first RoomState does not carry the room's creator token")
	}
	if st.Caps != wire.RoomCapCamera|wire.RoomCapVoice {
		t.Errorf("caps = 0x%02x, want camera and voice", st.Caps)
	}
	if st.Code != res.Display || len(st.Attachments) != 0 || len(st.Participants) != 1 {
		t.Errorf("state = %+v", st)
	}
	// docs/93 D3 rule a still holds in a call: a hello that did not ask for
	// the camera capability does not see it.
	if _, _, plain := f.joinCaps(t, res.Code, "old", 0, Grants{AttachOK: true}); plain.Caps&wire.RoomCapCamera != 0 {
		t.Errorf("a hello without the camera capability got caps 0x%02x", plain.Caps)
	}
	// CameraStart is granted: the ticket arrives, and it is the room's.
	tk := startCam(t, p, c)
	if len(tk.CameraTicket) == 0 || len(tk.CameraNonce) == 0 {
		t.Fatalf("camera ticket = %+v", tk)
	}
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatalf("the call's camera ticket was refused: %v", err)
	}
	f.bc.set("CAMAAA", BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "CAMAAA", ResumeToken: f.tokens.MintResume("CAMAAA"), CameraNonce: tk.CameraNonce})
	for {
		if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); len(e.Cameras) == 1 && e.Cameras[0].BroadcastID == "CAMAAA" {
			break
		}
	}
	if got := f.reg.Attachments(res.Code); len(got) != 0 {
		t.Fatalf("a camera became an attachment: %+v", got)
	}
}

// A call without a bridge, or over -voice-max-rooms, is still created:
// cameras and no voice capability.
func TestMintCallWithoutVoiceIsStillACall(t *testing.T) {
	f := newFixture(t, callOpts)
	res := f.mintCall(t, callAddrA)
	if res.Voice || !res.Cameras {
		t.Fatalf("no bridge: %+v", res)
	}
	if _, _, st := f.creatorJoin(t, res, wire.RoomCapCamera|wire.RoomCapVoice); st.Caps != wire.RoomCapCamera {
		t.Fatalf("no bridge: caps 0x%02x", st.Caps)
	}

	// voiceOpts caps voice rooms at 2.
	g := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o); o.Calls.MaxPerIP = 0 })
	for i := range 2 {
		if r := g.mintCall(t, callAddrA); !r.Voice {
			t.Fatalf("call %d under the voice cap has no voice", i)
		}
	}
	over := g.mintCall(t, callAddrA)
	if over.Voice || !over.Cameras {
		t.Fatalf("over -voice-max-rooms: %+v, want a call without voice", over)
	}
	if n := len(g.reg.VoiceRooms()); n != 2 {
		t.Fatalf("voice rooms = %d, want 2", n)
	}
	// The fleet count, where the cluster supplies it, is the one that binds.
	h := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o); storeHooks(o).voiceRooms = func() int { return 2 } })
	if r := h.mintCall(t, callAddrA); r.Voice {
		t.Fatal("the fleet-wide voice cap did not bind a call")
	}
}

// Without -room-calls, or without -room-cameras, there are no calls.
func TestMintCallNeedsCallsAndCameras(t *testing.T) {
	for name, mutate := range map[string]func(*Options){
		"calls off":   func(o *Options) { callOpts(o); o.Calls.Enabled = false },
		"cameras off": func(o *Options) { callOpts(o); o.Cameras.Enabled = false },
		"both off":    nil,
	} {
		f := newFixture(t, mutate)
		if f.reg.CallsEnabled() {
			t.Errorf("%s: CallsEnabled", name)
		}
		if _, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA}); !errors.Is(err, ErrCallsDisabled) {
			t.Errorf("%s: MintCall = %v, want ErrCallsDisabled", name, err)
		}
		if tot := f.reg.TotalStats(); tot.Dynamic != 0 {
			t.Errorf("%s: a refused call left a room: %+v", name, tot)
		}
	}
	if f := newFixture(t, callOpts); !f.reg.CallsEnabled() {
		t.Error("CallsEnabled is false with both switches on")
	}
}

// -room-create-secret gates a call as it gates every mint, and is asked
// before the caps.
func TestMintCallCreateSecret(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.CreateSecret = "invite"; o.MaxRooms = 1 })
	for _, presented := range []string{"", "wrong", "invite2"} {
		if _, err := f.reg.MintCall(context.Background(), MintCallRequest{CreateSecret: presented, Source: callAddrA}); !errors.Is(err, ErrForbidden) {
			t.Errorf("create secret %q: %v, want ErrForbidden", presented, err)
		}
	}
	if _, err := f.reg.MintCall(context.Background(), MintCallRequest{CreateSecret: "invite", Source: callAddrA}); err != nil {
		t.Fatalf("the right create secret: %v", err)
	}
	// At -max-rooms a wrong secret is still the secret's refusal.
	if _, err := f.reg.MintCall(context.Background(), MintCallRequest{CreateSecret: "wrong", Source: callAddrA}); !errors.Is(err, ErrForbidden) {
		t.Errorf("wrong secret at the room limit: %v, want ErrForbidden", err)
	}
}

// -max-calls-per-ip: one address holds at most that many call rooms on the
// pod while another address still mints, and a room stops counting when it
// ends, by EndRoom or by its empty grace.
func TestMintCallPerAddressCap(t *testing.T) {
	var (
		mu     sync.Mutex
		graces = map[int]func(){}
		arms   int
	)
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		o.MaxRooms = 50
		o.AfterFunc = func(_ time.Duration, fn func()) *time.Timer {
			mu.Lock()
			graces[arms] = fn
			arms++
			mu.Unlock()
			return time.NewTimer(time.Hour) // never fires on its own
		}
	})
	tryA := func() error {
		_, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA})
		return err
	}
	first := f.mintCall(t, callAddrA)  // arm 0
	second := f.mintCall(t, callAddrA) // arm 1
	if err := tryA(); !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("third call from one address = %v, want ErrMaxCalls", err)
	}
	// Another address is not affected, v6 or v4.
	f.mintCall(t, callAddrB)
	f.mintCall(t, netip.MustParseAddr("203.0.113.8"))
	if err := tryA(); !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("still at the cap: %v", err)
	}

	// EndRoom, by whoever calls it, gives the slot back.
	f.reg.EndRoom(first.Code, wire.RoomEndReasonCreator)
	third := f.mintCall(t, callAddrA)
	if err := tryA(); !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("back at the cap: %v", err)
	}
	// So does the empty grace of a call nobody joined.
	mu.Lock()
	grace := graces[1]
	mu.Unlock()
	grace()
	if f.reg.Has(second.Code) {
		t.Fatal("the empty grace did not end the call")
	}
	if err := tryA(); err != nil {
		t.Fatalf("after the empty grace ended a call: %v", err)
	}
	// And a room whose participants all left, once its grace runs out.
	p, c, _ := f.creatorJoin(t, third, 0)
	_ = c
	if err := tryA(); !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("a call somebody is in still counts: %v", err)
	}
	p.Leave()
	mu.Lock()
	last := graces[arms-1]
	mu.Unlock()
	last()
	if f.reg.Has(third.Code) {
		t.Fatal("the grace after the last leave did not end the call")
	}
	if err := tryA(); err != nil {
		t.Fatalf("after the left call ended: %v", err)
	}
}

// What the cap does not count: a room minted from a broadcast, an adopted
// room, a mint from an exempt source (the zero address), and anything at
// all with the cap at 0.
func TestMintCallCapCountsOnlyCallsFromTheAddress(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.Calls.MaxPerIP = 1; o.MaxRooms = 50 })
	f.mint(t, "ABCDEF")
	f.mint(t, "ABCDEG")
	cr := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic, Cameras: true}}
	cr.Name = "k7xq2m"
	if !f.reg.AdoptDynamic(cr) {
		t.Fatal("not adopted")
	}
	for range 3 {
		f.mintCall(t, netip.Addr{})
	}
	f.mintCall(t, callAddrA)
	if _, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA}); !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("second call at a cap of 1 = %v, want ErrMaxCalls", err)
	}

	g := newFixture(t, func(o *Options) { callOpts(o); o.Calls.MaxPerIP = 0; o.MaxRooms = 50 })
	for i := range 5 {
		if _, err := g.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA}); err != nil {
			t.Fatalf("cap 0, call %d: %v", i, err)
		}
	}
}

// -max-rooms counts call rooms with the others, both ways.
func TestMintCallCountsTowardMaxRooms(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.MaxRooms = 2; o.Calls.MaxPerIP = 0 })
	f.mint(t, "ABCDEF")
	call := f.mintCall(t, callAddrA)
	if _, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrB}); !errors.Is(err, ErrMaxRooms) {
		t.Fatalf("call at -max-rooms = %v, want ErrMaxRooms", err)
	}
	f.bc.set("ABCDEG", BroadcastState{Live: true})
	if _, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "ABCDEG", ResumeToken: f.tokens.MintResume("ABCDEG")}); !errors.Is(err, ErrMaxRooms) {
		t.Fatalf("a call does not count toward -max-rooms for a stream room: %v", err)
	}
	f.reg.EndRoom(call.Code, wire.RoomEndReasonCreator)
	f.mintCall(t, callAddrB)
}

// The empty grace is armed at mint: a call whose session never arrives ends
// on its own, and one somebody joined does not.
func TestMintCallArmsTheEmptyGrace(t *testing.T) {
	var (
		mu    sync.Mutex
		fns   []func()
		delay time.Duration
	)
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		o.EmptyGrace = 42 * time.Second
		o.AfterFunc = func(d time.Duration, fn func()) *time.Timer {
			mu.Lock()
			fns, delay = append(fns, fn), d
			mu.Unlock()
			return time.NewTimer(time.Hour)
		}
	})
	joined := f.mintCall(t, callAddrA)
	lonely := f.mintCall(t, callAddrA)
	mu.Lock()
	if len(fns) != 2 || delay != 42*time.Second {
		t.Fatalf("grace arms = %d after %v, want 2 after 42s", len(fns), delay)
	}
	fire := append([]func(){}, fns...)
	mu.Unlock()
	if row := f.reg.Stats()[lonely.Code]; row.EmptySince == "" {
		t.Errorf("an unjoined call has no emptySince: %+v", row)
	}
	_, c, _ := f.creatorJoin(t, joined, wire.RoomCapCamera)
	for _, fn := range fire {
		fn()
	}
	if f.reg.Has(lonely.Code) {
		t.Fatal("the call nobody joined outlived its empty grace")
	}
	if !f.reg.Has(joined.Code) {
		t.Fatal("the grace ended a call somebody is in")
	}
	if _, closed := c.closeCode(); closed {
		t.Fatal("the creator's session was closed")
	}
}

// Cluster mode: the code is reserved through the store with a CR that
// says cameras and voice, the reservation's failures pass through and leave
// nothing behind, and a pod that adopts that CR has a room with cameras and
// voice (a re-homed call is still a call).
func TestMintCallReserveSeamAndAdoption(t *testing.T) {
	var (
		mu      sync.Mutex
		seen    []*rooms.Room
		answers []error
	)
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		voiceOpts(o)
		storeHooks(o).reserve = func(_ context.Context, cr *rooms.Room) error {
			mu.Lock()
			defer mu.Unlock()
			seen = append(seen, cr.DeepCopy())
			err := answers[0]
			answers = answers[1:]
			return err
		}
	})
	answers = []error{errors.New("already exists"), nil}
	res := f.mintCall(t, callAddrA)
	if len(seen) != 2 || seen[0].Name == seen[1].Name {
		t.Fatalf("reserve calls = %d, want 2 with distinct codes", len(seen))
	}
	cr := seen[1]
	if cr.Name != res.Code || cr.Spec.Kind != rooms.KindDynamic || !cr.Spec.Cameras ||
		cr.Spec.Integrations.Mumble == nil || !cr.Spec.Integrations.Mumble.Temporary ||
		cr.Status.CreatorTokenFingerprint != rooms.Fingerprint(res.CreatorToken) || cr.Status.CreatedAt == nil {
		t.Fatalf("reserved CR = %+v", cr)
	}
	if len(cr.Status.Attachments) != 0 {
		t.Fatalf("the CR of a call lists attachments: %+v", cr.Status.Attachments)
	}
	// The creating address is nowhere in what goes to the API server.
	raw, err := json.Marshal(cr)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), callAddrA.String()) {
		t.Fatalf("the Room CR carries the creator's address: %s", raw)
	}

	for _, want := range []error{ErrUnavailable, ErrMaxRooms} {
		answers = []error{want}
		if _, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrB}); !errors.Is(err, want) {
			t.Fatalf("reserve %v: MintCall returned %v", want, err)
		}
	}
	if tot := f.reg.TotalStats(); tot.Dynamic != 1 {
		t.Fatalf("a failed reservation left a room behind: %+v", tot)
	}

	// Another pod adopts the CR: cameras and voice are restored from it.
	other := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o) })
	if !other.reg.AdoptDynamic(cr) {
		t.Fatal("the call's CR was not adopted")
	}
	_, _, st := other.joinCaps(t, cr.Name, "back", wire.RoomCapCamera|wire.RoomCapVoice, Grants{AttachOK: true})
	if st.Caps != wire.RoomCapCamera|wire.RoomCapVoice || st.Flags&wire.RoomStateFlagDynamic == 0 {
		t.Fatalf("re-homed call: caps 0x%02x flags 0x%02x, want cameras and voice", st.Caps, st.Flags)
	}
	if vr := other.reg.VoiceRooms(); len(vr) != 1 || !vr[0].Temporary || vr[0].Code != cr.Name {
		t.Fatalf("re-homed call: VoiceRooms = %+v", vr)
	}
	// The creator's token still opens it there: the fingerprint travelled.
	if g, err := other.reg.CheckJoin(cr.Name, fmt.Sprintf("%x", res.CreatorToken), "", false); err != nil || !g.Creator {
		t.Fatalf("creator rejoin on the new home: %+v, %v", g, err)
	}
}

// Two mints from one address can both pass the cap while the registry lock
// is free across the reservation. The second look, after it, refuses the
// loser and gives its CR back.
func TestMintCallRechecksTheCapAfterTheReservation(t *testing.T) {
	var (
		mu         sync.Mutex
		unreserved []string
		nested     bool
		inner      MintResult
		innerErr   error
	)
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		o.Calls.MaxPerIP = 1
		storeHooks(o).unreserve = func(_ context.Context, code string) {
			mu.Lock()
			defer mu.Unlock()
			unreserved = append(unreserved, code)
		}
	})
	var outerCode string
	f.reg.store.(*hookStore).reserve = func(ctx context.Context, cr *rooms.Room) error {
		mu.Lock()
		first := !nested
		nested = true
		if first {
			outerCode = cr.Name
		}
		mu.Unlock()
		if first {
			// The racing mint from the same address completes here.
			inner, innerErr = f.reg.MintCall(ctx, MintCallRequest{Source: callAddrA})
		}
		return nil
	}
	_, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA})
	if innerErr != nil {
		t.Fatalf("the racing mint: %v", innerErr)
	}
	if !errors.Is(err, ErrMaxCalls) {
		t.Fatalf("the mint that lost the race = %v, want ErrMaxCalls", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(unreserved) != 1 || unreserved[0] != outerCode || outerCode == inner.Code {
		t.Fatalf("unreserved = %v, want exactly the loser's code %s (winner %s)", unreserved, outerCode, inner.Code)
	}
	if tot := f.reg.TotalStats(); tot.Dynamic != 1 {
		t.Fatalf("rooms after the race: %+v, want the winner only", tot)
	}
}

// A call opens on the bus as any dynamic room does, and the creating
// address is in no event, no log line, and neither ops view of the room
// (docs/95 §6; CLAUDE.md: no event carries a publisher IP).
func TestMintCallPublishesRoomOpenedAndTheAddressGoesNowhere(t *testing.T) {
	rec := &busRecorder{}
	var logs bytes.Buffer
	var logMu sync.Mutex
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		voiceOpts(o)
		o.OnEvent = rec.hook
		o.Obfuscate = func(s string) string { return "key-" + s }
		o.Log = slog.New(slog.NewJSONHandler(lockedWriter{&logMu, &logs}, &slog.HandlerOptions{Level: slog.LevelDebug}))
	})
	res := f.mintCall(t, callAddrA)
	opened := rec.only(events.TypeRoomOpened)
	if len(opened) != 1 {
		t.Fatalf("a call produced %d room.opened events, want 1", len(opened))
	}
	data := opened[0].Data.(events.RoomOpenedData)
	if opened[0].Subject != res.Code || opened[0].Key != "key-"+res.Code || data.Kind != rooms.KindDynamic || data.RoomCode != res.Code || data.DisplayCode != res.Display {
		t.Errorf("room.opened = %+v / %+v", opened[0], data)
	}
	p, c, _ := f.creatorJoin(t, res, wire.RoomCapCamera)
	_ = c
	admin, _ := json.Marshal(f.reg.AdminRooms())
	stats, _ := json.Marshal(f.reg.Stats())
	p.Leave()
	f.reg.EndRoom(res.Code, wire.RoomEndReasonCreator)
	if len(rec.only(events.TypeRoomClosed)) != 1 {
		t.Errorf("events = %v, want one room.closed", rec.types())
	}
	// The cap's own refusal is logged nowhere here either.
	g := f.mintCall(t, callAddrA)
	f.mintCall(t, callAddrA)
	if _, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA}); !errors.Is(err, ErrMaxCalls) || strings.Contains(err.Error(), callAddrA.String()) || strings.Contains(err.Error(), g.Code) {
		t.Fatalf("cap refusal = %v: want ErrMaxCalls naming neither the address nor a room", err)
	}

	addr := callAddrA.String()
	rec.mu.Lock()
	for _, ev := range rec.evs {
		raw, err := json.Marshal(ev)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(raw), addr) {
			t.Errorf("event %s carries the creator's address: %s", ev.Type, raw)
		}
	}
	rec.mu.Unlock()
	logMu.Lock()
	logged := logs.String()
	logMu.Unlock()
	if !strings.Contains(logged, "call minted") {
		t.Errorf("no mint log line:\n%s", logged)
	}
	for name, text := range map[string]string{"the log": logged, "/internal/admin/rooms": string(admin), "/statusz": string(stats)} {
		if strings.Contains(text, addr) {
			t.Errorf("%s carries the creator's address:\n%s", name, text)
		}
	}
}

type lockedWriter struct {
	mu *sync.Mutex
	w  *bytes.Buffer
}

func (l lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.w.Write(p)
}

// The other mint is unchanged by calls being on: without call=1 a room
// still needs a live broadcast and its resume token.
func TestMintStillNeedsABroadcastWithCallsOn(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o) })
	ctx := context.Background()
	if _, err := f.reg.Mint(ctx, MintRequest{Cameras: true, Voice: true}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("mint with no broadcast = %v, want ErrNotFound", err)
	}
	if _, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", Cameras: true}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("mint with an unknown broadcast = %v, want ErrNotFound", err)
	}
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	if _, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", Cameras: true}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("mint with no resume token = %v, want ErrForbidden", err)
	}
	if _, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEG"), Cameras: true}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("mint with another broadcast's token = %v, want ErrForbidden", err)
	}
	if tot := f.reg.TotalStats(); tot.Dynamic != 0 {
		t.Fatalf("a refused mint left a room: %+v", tot)
	}
	// With the proof it mints as before: the broadcast attached, cameras
	// and voice only because it asked, and a repeat is still recognised.
	res, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF")})
	if err != nil || res.Cameras || res.Voice || res.Repeated {
		t.Fatalf("plain mint = %+v, %v", res, err)
	}
	if got := f.reg.Attachments(res.Code); len(got) != 1 || got[0].BroadcastID != "ABCDEF" {
		t.Fatalf("attachments = %+v", got)
	}
	again, err := f.reg.Mint(ctx, MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF")})
	if err != nil || !again.Repeated || again.Code != res.Code {
		t.Fatalf("repeat = %+v, %v", again, err)
	}
}

// Without the transport's token key there is no creator token to mint: the
// call is refused as unavailable rather than created ownerless.
func TestMintCallFailsClosedWithoutTokens(t *testing.T) {
	bc := &fakeBroadcasts{}
	opts := Options{Broadcasts: bc, Log: discardLog}
	callOpts(&opts)
	reg := NewRegistry(opts)
	if _, err := reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("MintCall without tokens = %v, want ErrUnavailable", err)
	}
	if tot := reg.TotalStats(); tot.Dynamic != 0 {
		t.Fatalf("rooms = %+v", tot)
	}
}
