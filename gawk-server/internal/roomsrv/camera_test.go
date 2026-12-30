package roomsrv

// R89 CM2 (docs/93 §9): the home pod's camera state, against fakes: the
// tickets, every command and its reject reasons, the roster and who receives
// it, the room's setting, and every end of a camera. The transport tests run
// the same paths over real sessions and across pods.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// camHooks records what the registry asks of the transport.
type camHooks struct {
	mu         sync.Mutex
	ends       []CameraRef
	revs       []CameraRevocation
	confirms   []CameraRef
	confirmErr error
	// onEnd runs inside OnCameraEnd, before it is recorded.
	onEnd func(CameraRef)
}

func (h *camHooks) install(o *Options) {
	o.CameraConfirm = func(_ context.Context, ref CameraRef) error {
		h.mu.Lock()
		defer h.mu.Unlock()
		h.confirms = append(h.confirms, ref)
		return h.confirmErr
	}
	o.OnCameraEnd = func(ref CameraRef) {
		h.mu.Lock()
		hook := h.onEnd
		h.mu.Unlock()
		if hook != nil {
			hook(ref)
		}
		h.mu.Lock()
		h.ends = append(h.ends, ref)
		h.mu.Unlock()
	}
	o.OnCameraRevoked = func(rev CameraRevocation) {
		h.mu.Lock()
		h.revs = append(h.revs, rev)
		h.mu.Unlock()
	}
}

func (h *camHooks) endedIDs() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for _, e := range h.ends {
		out = append(out, e.BroadcastID)
	}
	return out
}

func (h *camHooks) endCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.ends)
}

func (h *camHooks) revocations() []CameraRevocation {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]CameraRevocation(nil), h.revs...)
}

// camFixture is a registry with cameras on and a static room "faces" that
// has them.
type camFixture struct {
	*fixture
	hooks *camHooks
}

func newCamFixture(t *testing.T, mutate func(*Options)) *camFixture {
	t.Helper()
	h := &camHooks{}
	f := newFixture(t, func(o *Options) {
		o.Cameras = CameraOptions{Enabled: true, MaxPerRoom: 2}
		h.install(o)
		if mutate != nil {
			mutate(o)
		}
	})
	if err := f.reg.UpsertStatic(StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	return &camFixture{fixture: f, hooks: h}
}

func (f *fixture) joinCaps(t *testing.T, code, nick string, caps uint8, g Grants) (*Participant, *fakeConn, wire.RoomState) {
	t.Helper()
	c := newFakeConn()
	p, err := f.reg.Join(code, wire.RoomHello{Protocol: 1, Nickname: nick, WantCaps: caps}, g, nil, c)
	if err != nil {
		t.Fatalf("Join(%s): %v", code, err)
	}
	return p, c, c.nextState(t)
}

func (f *camFixture) joinCam(t *testing.T, nick string) (*Participant, *fakeConn) {
	t.Helper()
	p, c, st := f.joinCaps(t, "faces", nick, wire.RoomCapCamera, Grants{AttachOK: true})
	if st.Caps&wire.RoomCapCamera == 0 {
		t.Fatalf("caps = 0x%02x, want the camera bit", st.Caps)
	}
	nextEv(t, c, wire.RoomEventCameraRosterUpdated)
	return p, c
}

// startCam sends CameraStart and returns the ticket event.
func startCam(t *testing.T, p *Participant, c *fakeConn) wire.RoomEvent {
	t.Helper()
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	e := nextEv(t, c, wire.RoomEventCameraTicket)
	e.CameraNonce = append([]byte(nil), e.CameraNonce...)
	e.CameraTicket = append([]byte(nil), e.CameraTicket...)
	return e
}

// publishCam runs a camera up to the roster: start, consume the nonce as a
// pod's /publish would, attach broadcast id.
func (f *camFixture) publishCam(t *testing.T, p *Participant, c *fakeConn, id string) wire.RoomEvent {
	t.Helper()
	tk := startCam(t, p, c)
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatalf("ConsumeCameraTicket: %v", err)
	}
	f.bc.set(id, BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: id, ResumeToken: f.tokens.MintResume(id), CameraNonce: tk.CameraNonce})
	return nextEv(t, c, wire.RoomEventCameraRosterUpdated)
}

func wantReject(t *testing.T, c *fakeConn, cmd, reason uint8) {
	t.Helper()
	e := nextEv(t, c, wire.RoomEventCommandRejected)
	if e.Command != cmd || e.Reason != reason {
		t.Fatalf("got %+v, want a reject of command 0x%02x with reason %d", e, cmd, reason)
	}
}

func TestCameraTicketVerifies(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	now := time.Unix(1_800_000_000, 0)
	want := CameraTicket{Kind: CameraTicketPublish, Code: "faces", Participant: 7, Nonce: [16]byte{1, 2, 3}, Epoch: 42, Expiry: now.Add(30 * time.Second)}
	raw, err := MintCameraTicket(key, want)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) > wire.MaxCameraTicketLen {
		t.Fatalf("ticket is %d bytes, the wire carries %d", len(raw), wire.MaxCameraTicketLen)
	}
	got, err := VerifyCameraTicket(key, raw, CameraTicketPublish, now)
	if err != nil || got != want {
		t.Fatalf("VerifyCameraTicket = %+v, %v; want %+v", got, err, want)
	}
	// A publish ticket never passes as a view ticket, nor the reverse.
	if _, err := VerifyCameraTicket(key, raw, CameraTicketView, now); !errors.Is(err, ErrCameraBadTicket) {
		t.Fatalf("publish ticket as a view ticket: %v", err)
	}
	if _, err := VerifyCameraTicket(key, raw, CameraTicketPublish, want.Expiry); !errors.Is(err, ErrCameraTicketExpired) {
		t.Fatalf("at its expiry: %v", err)
	}
	if _, err := VerifyCameraTicket([]byte("another-key-entirely-0123456789"), raw, CameraTicketPublish, now); !errors.Is(err, ErrCameraBadTicket) {
		t.Fatalf("under another key: %v", err)
	}
	for i := range raw {
		bad := append([]byte(nil), raw...)
		bad[i] ^= 1
		if _, err := VerifyCameraTicket(key, bad, CameraTicketPublish, now); err == nil {
			t.Fatalf("a ticket with byte %d flipped verified", i)
		}
	}
	for _, short := range [][]byte{nil, raw[:10], raw[:len(raw)-1]} {
		if _, err := VerifyCameraTicket(key, short, CameraTicketPublish, now); !errors.Is(err, ErrCameraBadTicket) {
			t.Fatalf("a %d-byte ticket: %v", len(short), err)
		}
	}
	if _, err := MintCameraTicket(nil, want); err == nil {
		t.Fatal("minted without a key")
	}
	if _, err := MintCameraTicket(key, CameraTicket{Kind: CameraTicketView, Code: "Faces"}); err == nil {
		t.Fatal("minted for a code that is not normalized")
	}
}

// record replays one script against a registry and returns every record its
// conn was sent.
func cameraOffScript(t *testing.T, f *fixture, code string, caps uint8) [][]byte {
	t.Helper()
	p, c, _ := f.joinCaps(t, code, "a", caps, Grants{AttachOK: true})
	for _, kind := range []uint8{wire.RoomCommandCameraStart, wire.RoomCommandCameraStop, wire.RoomCommandCameraWatch} {
		p.HandleCommand(wire.RoomCommand{Kind: kind})
		wantReject(t, c, kind, wire.RoomRejectUnsupported)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), CameraNonce: make([]byte, wire.CameraNonceSize)})
	wantReject(t, c, wire.RoomCommandCameraAttach, wire.RoomRejectUnsupported)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	c.nextState(t)
	f.bc.set("QWERTY", BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "QWERTY", ResumeToken: f.tokens.MintResume("QWERTY")})
	nextEv(t, c, wire.RoomEventParticipantUpdated)
	p.Leave()
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([][]byte(nil), c.records...)
}

// The off-path (docs/93 §1): a relay without -room-cameras sends a client
// that asks for cameras exactly the records it sends one that does not, in a
// room whose definition asks for them. The camera commands are the
// Unsupported a relay before R89 answered, no hook fires, and ?cameras=1 is
// ignored: the room is minted, without cameras, and its CR says nothing.
func TestCamerasOffPathChangesNothing(t *testing.T) {
	run := func(caps uint8, cameras bool) [][]byte {
		h := &camHooks{}
		f := newFixture(t, h.install)
		if err := f.reg.UpsertStatic(StaticRoom{Code: "friends", Cameras: cameras}); err != nil {
			t.Fatal(err)
		}
		recs := cameraOffScript(t, f, "friends", caps)
		if h.endCount() != 0 || len(h.revocations()) != 0 {
			t.Fatalf("camera hooks ran with cameras off: %+v %+v", h.ends, h.revs)
		}
		if row := f.reg.Stats()["friends"]; row.CamerasOn || row.Cameras != 0 {
			t.Fatalf("stats row = %+v", row)
		}
		return recs
	}
	base := run(0, false)
	asked := run(wire.RoomCapCamera, true)
	if len(base) != len(asked) {
		t.Fatalf("%d records without the bit, %d with it", len(base), len(asked))
	}
	for i := range base {
		if !bytes.Equal(base[i], asked[i]) {
			t.Fatalf("record %d differs:\n  %x\n  %x", i, base[i], asked[i])
		}
	}
	if st, err := wire.ParseRoomState(base[0][2:]); err != nil || st.Caps != 0 {
		t.Fatalf("first record = %+v, %v", st, err)
	}

	var reserved *rooms.Room
	f := newFixture(t, func(o *Options) {
		storeHooks(o).reserve = func(_ context.Context, r *rooms.Room) error { reserved = r.DeepCopy(); return nil }
	})
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	res, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), Cameras: true})
	if err != nil || res.Cameras {
		t.Fatalf("mint ?cameras=1 with cameras off = %+v, %v; want a room without cameras", res, err)
	}
	if reserved == nil || reserved.Spec.Cameras {
		t.Fatalf("reserved CR = %+v", reserved)
	}
	if _, _, st := f.joinCaps(t, res.Code, "a", wire.RoomCapCamera, Grants{AttachOK: true}); st.Caps != 0 {
		t.Fatalf("caps = 0x%02x", st.Caps)
	}
}

// With cameras on, a room is what it was created as (D25): one minted
// without ?cameras=1 passes the same off-path script, one minted with it
// advertises the bit, to the participants that asked for it and no others,
// and writes the setting to its CR.
func TestCamerasAreAPerRoomChoiceAtMint(t *testing.T) {
	var reserved []*rooms.Room
	h := &camHooks{}
	f := newFixture(t, func(o *Options) {
		o.Cameras = CameraOptions{Enabled: true}
		h.install(o)
		storeHooks(o).reserve = func(_ context.Context, r *rooms.Room) error { reserved = append(reserved, r.DeepCopy()); return nil }
	})
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	plain, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF")})
	if err != nil || plain.Cameras {
		t.Fatalf("plain mint = %+v, %v", plain, err)
	}
	cameraOffScript(t, f, plain.Code, wire.RoomCapCamera)
	if h.endCount() != 0 || len(h.revocations()) != 0 {
		t.Fatalf("camera hooks ran in a room without cameras")
	}

	f.bc.set("GHJKMN", BroadcastState{Live: true})
	withCams, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "GHJKMN", ResumeToken: f.tokens.MintResume("GHJKMN"), Cameras: true})
	if err != nil || !withCams.Cameras {
		t.Fatalf("mint ?cameras=1 = %+v, %v", withCams, err)
	}
	if len(reserved) != 2 || reserved[0].Spec.Cameras || !reserved[1].Spec.Cameras {
		t.Fatalf("reserved CRs: %+v", reserved)
	}
	_, askedConn, st := f.joinCaps(t, withCams.Code, "asked", wire.RoomCapCamera, Grants{AttachOK: true})
	if st.Caps != wire.RoomCapCamera {
		t.Fatalf("caps = 0x%02x, want the camera bit", st.Caps)
	}
	if e := nextEv(t, askedConn, wire.RoomEventCameraRosterUpdated); e.Seq != st.Seq || len(e.Cameras) != 0 {
		t.Fatalf("roster after state = %+v", e)
	}
	if _, _, st := f.joinCaps(t, withCams.Code, "plain", 0, Grants{AttachOK: true}); st.Caps != 0 {
		t.Fatalf("a client that did not ask got caps 0x%02x", st.Caps)
	}
	if row := f.reg.Stats()[withCams.Code]; !row.CamerasOn {
		t.Fatalf("stats row = %+v", row)
	}
	// A repeat of the mint answers with the same room and says it has
	// cameras.
	again, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "GHJKMN", ResumeToken: f.tokens.MintResume("GHJKMN")})
	if err != nil || !again.Repeated || !again.Cameras {
		t.Fatalf("repeat = %+v, %v", again, err)
	}
}

// A participant that did not ask for the capability sees the room exactly as
// before while another participant has a camera: no bit, no camera record.
func TestACapabilityLessSessionSeesNoCameraRecords(t *testing.T) {
	f := newCamFixture(t, nil)
	_, old, st := f.joinCaps(t, "faces", "desktop", 0, Grants{AttachOK: true})
	if st.Caps != 0 {
		t.Fatalf("caps = 0x%02x", st.Caps)
	}
	p, c := f.joinCam(t, "alice")
	f.publishCam(t, p, c, "ABCDEF")
	p.Leave()
	old.mu.Lock()
	defer old.mu.Unlock()
	for _, rec := range old.records[1:] {
		e, err := wire.ParseRoomEvent(rec[2:])
		if err != nil {
			t.Fatalf("a shipped parser would fail on %x: %v", rec, err)
		}
		switch e.Kind {
		case wire.RoomEventParticipantJoined, wire.RoomEventParticipantLeft:
		default:
			t.Fatalf("a capability-less session got event kind 0x%02x", e.Kind)
		}
	}
}

func TestCameraStartAttachAndRoster(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	f := newCamFixture(t, func(o *Options) { o.Now = func() time.Time { return now } })
	alice, ac := f.joinCam(t, "alice")
	_, bc := f.joinCam(t, "bob")
	nextEv(t, ac, wire.RoomEventParticipantJoined)

	tk := startCam(t, alice, ac)
	epoch, _ := f.reg.Epoch("faces")
	got, err := VerifyCameraTicket(f.tokens.CameraKey(), tk.CameraTicket, CameraTicketPublish, now)
	if err != nil || got.Code != "faces" || got.Participant != alice.ID() || got.Epoch != epoch ||
		!bytes.Equal(got.Nonce[:], tk.CameraNonce) || !got.Expiry.Equal(now.Add(DefaultCameraPublishTTL)) {
		t.Fatalf("ticket = %+v, %v", got, err)
	}
	// An attach before any pod consumed the nonce is refused: no broadcast
	// was published with it.
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	attach := wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), CameraNonce: tk.CameraNonce}
	alice.HandleCommand(attach)
	wantReject(t, ac, wire.RoomCommandCameraAttach, wire.RoomRejectForbidden)

	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatal(err)
	}
	// A wrong resume token is BadProof; a holder that does not know the
	// broadcast is NotFound; one that cannot be asked is Unavailable.
	bad := attach
	bad.ResumeToken = f.tokens.MintResume("ZZZZZZ")
	alice.HandleCommand(bad)
	wantReject(t, ac, wire.RoomCommandCameraAttach, wire.RoomRejectBadProof)
	f.hooks.confirmErr = ErrNotFound
	alice.HandleCommand(attach)
	wantReject(t, ac, wire.RoomCommandCameraAttach, wire.RoomRejectNotFound)
	f.hooks.confirmErr = ErrUnavailable
	alice.HandleCommand(attach)
	wantReject(t, ac, wire.RoomCommandCameraAttach, wire.RoomRejectUnavailable)
	f.hooks.confirmErr = nil

	alice.HandleCommand(attach)
	for _, c := range []*fakeConn{ac, bc} {
		e := nextEv(t, c, wire.RoomEventCameraRosterUpdated)
		if len(e.Cameras) != 1 || e.Cameras[0] != (wire.RoomCamera{ParticipantID: alice.ID(), BroadcastID: "ABCDEF", Live: true}) {
			t.Fatalf("roster = %+v", e.Cameras)
		}
	}
	last := f.hooks.confirms[len(f.hooks.confirms)-1]
	if last.BroadcastID != "ABCDEF" || last.Addr != "pod-x" || last.Code != "faces" || !bytes.Equal(last.Nonce[:], tk.CameraNonce) {
		t.Fatalf("confirm asked %+v", last)
	}
	if row := f.reg.Stats()["faces"]; row.Cameras != 1 || row.CamerasStarting != 0 {
		t.Fatalf("stats row = %+v", row)
	}
	if tot := f.reg.TotalStats(); tot.CameraRooms != 1 || tot.Cameras != 1 {
		t.Fatalf("totals = %+v", tot)
	}
	// The nonce is spent for attach too.
	alice.HandleCommand(attach)
	wantReject(t, ac, wire.RoomCommandCameraAttach, wire.RoomRejectForbidden)

	// CameraStop takes it off the roster and ends the broadcast.
	alice.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStop})
	if e := nextEv(t, bc, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after stop = %+v", e.Cameras)
	}
	if ids := f.hooks.endedIDs(); len(ids) != 1 || ids[0] != "ABCDEF" {
		t.Fatalf("ended %v", ids)
	}
}

// The roster carries who owns each attached stream (D4), and follows the
// attachments.
func TestCameraRosterNamesStreamOwners(t *testing.T) {
	f := newCamFixture(t, nil)
	alice, ac := f.joinCam(t, "alice")
	f.bc.set("QWERTY", BroadcastState{Live: true})
	alice.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "QWERTY", ResumeToken: f.tokens.MintResume("QWERTY")})
	e := nextEv(t, ac, wire.RoomEventCameraRosterUpdated)
	if len(e.StreamOwners) != 1 || e.StreamOwners[0] != (wire.RoomStreamOwner{BroadcastID: "QWERTY", ParticipantID: alice.ID()}) {
		t.Fatalf("owners = %+v", e.StreamOwners)
	}
	_, bc := f.joinCam(t, "bob")
	alice.Leave()
	// The stream stays attached (a reload must not detach it); its owner is
	// gone, so the list no longer names one.
	if e := nextEv(t, bc, wire.RoomEventCameraRosterUpdated); len(e.StreamOwners) != 0 {
		t.Fatalf("owners after the owner left = %+v", e.StreamOwners)
	}
}

func TestCameraStartRejectReasons(t *testing.T) {
	f := newCamFixture(t, nil)
	// No attach grant in a secret-gated room: Forbidden (D24).
	if err := f.reg.UpsertStatic(StaticRoom{Code: "gated", AttachSecret: "s3cret", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	g, err := f.reg.CheckJoin("gated", "", "", false)
	if err != nil || g.AttachOK {
		t.Fatalf("CheckJoin without the secret = %+v, %v", g, err)
	}
	p, c, st := f.joinCaps(t, "gated", "watcher", wire.RoomCapCamera, g)
	if st.Caps&wire.RoomCapCamera == 0 {
		t.Fatalf("caps = 0x%02x: a watcher may still see cameras", st.Caps)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectForbidden)
	// The same participant may watch.
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, c, wire.RoomEventCameraViewTicket)

	// A party wall grants nobody attach: Forbidden.
	if err := f.reg.UpsertStatic(StaticRoom{Code: "thewall", Pop: "venue", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	g, err = f.reg.CheckJoin("thewall", "", "", false)
	if err != nil {
		t.Fatal(err)
	}
	p, c, _ = f.joinCaps(t, "thewall", "guest", wire.RoomCapCamera, g)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectForbidden)

	// A session that did not ask for cameras: Unsupported.
	p, c, _ = f.joinCaps(t, "faces", "old", 0, Grants{AttachOK: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectUnsupported)

	// A session that came over a PoP's link never has cameras.
	_, _, st = f.joinCaps(t, "faces", "pop-guest", wire.RoomCapCamera, Grants{AttachOK: true, VouchedBy: func(string) bool { return false }})
	if st.Caps != 0 {
		t.Fatalf("a PoP guest got caps 0x%02x", st.Caps)
	}
}

// -max-room-cameras counts cameras on and cameras starting. A participant
// holds one slot: starting again supersedes their own ticket and works in a
// room at the cap, and a late attach with the superseded nonce is refused.
func TestCameraCapCountsOutstandingTickets(t *testing.T) {
	f := newCamFixture(t, nil) // MaxPerRoom 2
	a, ac := f.joinCam(t, "a")
	b, bc := f.joinCam(t, "b")
	c3, cc := f.joinCam(t, "c")

	f.publishCam(t, a, ac, "AAAAAA")
	first := startCam(t, b, bc) // outstanding: the room is at the cap
	if row := f.reg.Stats()["faces"]; row.Cameras != 1 || row.CamerasStarting != 1 {
		t.Fatalf("stats row = %+v", row)
	}
	c3.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, cc, wire.RoomCommandCameraStart, wire.RoomRejectLimit)

	// b's publish failed after its nonce was consumed; b starts over, in the
	// room at the cap. The broadcast behind the first ticket is ended.
	if _, err := f.reg.ConsumeCameraTicket(first.CameraTicket, "pod-y"); err != nil {
		t.Fatal(err)
	}
	second := startCam(t, b, bc)
	if bytes.Equal(first.CameraNonce, second.CameraNonce) {
		t.Fatal("two tickets with one nonce")
	}
	if f.hooks.endCount() != 1 || f.hooks.ends[0].BroadcastID != "" || f.hooks.ends[0].Addr != "pod-y" ||
		!bytes.Equal(f.hooks.ends[0].Nonce[:], first.CameraNonce) {
		t.Fatalf("superseding ended %+v, want the first ticket's unattached broadcast", f.hooks.ends)
	}
	// The superseded ticket no longer publishes, and its nonce no longer
	// attaches.
	if _, err := f.reg.ConsumeCameraTicket(first.CameraTicket, "pod-y"); !errors.Is(err, ErrCameraReplay) {
		t.Fatalf("superseded ticket: %v", err)
	}
	f.bc.set("BBBBBB", BroadcastState{Live: true})
	b.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "BBBBBB", ResumeToken: f.tokens.MintResume("BBBBBB"), CameraNonce: first.CameraNonce})
	wantReject(t, bc, wire.RoomCommandCameraAttach, wire.RoomRejectForbidden)

	// a, whose camera the relay still holds as live, starts over its own
	// entry: allowed at the cap, and the attach replaces the entry.
	tk := startCam(t, a, ac)
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatal(err)
	}
	f.bc.set("AAAAA2", BroadcastState{Live: true})
	var rosterAtEnd []wire.RoomCamera
	f.hooks.mu.Lock()
	f.hooks.onEnd = func(CameraRef) {
		// The roster naming the new broadcast is queued before the old one
		// is ended: it reaches the conn while this hook is still running. A
		// registry that ended first would leave the hook waiting in vain.
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) && len(rosterAtEnd) == 0 {
			ac.mu.Lock()
			for i := len(ac.records) - 1; i >= 0; i-- {
				if e, err := wire.ParseRoomEvent(ac.records[i][2:]); err == nil && e.Kind == wire.RoomEventCameraRosterUpdated {
					if len(e.Cameras) == 1 && e.Cameras[0].BroadcastID == "AAAAA2" {
						rosterAtEnd = e.Cameras
					}
					break
				}
			}
			ac.mu.Unlock()
			time.Sleep(5 * time.Millisecond)
		}
	}
	f.hooks.mu.Unlock()
	a.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "AAAAA2", ResumeToken: f.tokens.MintResume("AAAAA2"), CameraNonce: tk.CameraNonce})
	e := nextEv(t, ac, wire.RoomEventCameraRosterUpdated)
	if len(e.Cameras) != 1 || e.Cameras[0].BroadcastID != "AAAAA2" {
		t.Fatalf("roster after the replacing attach = %+v", e.Cameras)
	}
	if ids := f.hooks.endedIDs(); len(ids) != 2 || ids[1] != "AAAAAA" {
		t.Fatalf("ended %v, want the replaced broadcast last", ids)
	}
	if len(rosterAtEnd) != 1 || rosterAtEnd[0].BroadcastID != "AAAAA2" {
		t.Fatalf("roster when the old broadcast was ended = %+v", rosterAtEnd)
	}
}

func TestCameraTicketIsSingleUseAndExpires(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	var mu sync.Mutex
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	f := newCamFixture(t, func(o *Options) { o.Now = clock })
	p, c := f.joinCam(t, "alice")
	tk := startCam(t, p, c)
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatal(err)
	}
	// A replay, on this pod or any other: the home has spent the nonce.
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-z"); !errors.Is(err, ErrCameraReplay) {
		t.Fatalf("replay: %v", err)
	}
	// Another room's ticket key, a forged ticket, a view ticket.
	if _, err := f.reg.ConsumeCameraTicket([]byte("not a ticket"), ""); !errors.Is(err, ErrCameraBadTicket) {
		t.Fatalf("garbage: %v", err)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	view := nextEv(t, c, wire.RoomEventCameraViewTicket)
	if _, err := f.reg.ConsumeCameraTicket(view.CameraViewTicket, ""); !errors.Is(err, ErrCameraBadTicket) {
		t.Fatalf("a view ticket published: %v", err)
	}
	// A ticket from another home epoch.
	stale, err := MintCameraTicket(f.tokens.CameraKey(), CameraTicket{Kind: CameraTicketPublish, Code: "faces", Participant: p.ID(), Epoch: 1, Expiry: clock().Add(time.Minute)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.reg.ConsumeCameraTicket(stale, ""); !errors.Is(err, ErrCameraEpoch) {
		t.Fatalf("another epoch: %v", err)
	}
	// An expired ticket.
	fresh := startCam(t, p, c)
	mu.Lock()
	now = now.Add(DefaultCameraPublishTTL)
	mu.Unlock()
	if _, err := f.reg.ConsumeCameraTicket(fresh.CameraTicket, ""); !errors.Is(err, ErrCameraTicketExpired) {
		t.Fatalf("expired: %v", err)
	}
}

// An unattached ticket gives its slot back at its expiry, and the broadcast
// published with it is ended.
func TestCameraTicketNeverAttachedIsReleased(t *testing.T) {
	f := newCamFixture(t, func(o *Options) { o.Cameras.PublishTicketTTL = 60 * time.Millisecond })
	p, c := f.joinCam(t, "alice")
	tk := startCam(t, p, c)
	if _, err := f.reg.ConsumeCameraTicket(tk.CameraTicket, "pod-x"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return f.hooks.endCount() == 1 }, "the unattached broadcast to be ended")
	if e := f.hooks.ends[0]; e.BroadcastID != "" || !bytes.Equal(e.Nonce[:], tk.CameraNonce) || e.Addr != "pod-x" {
		t.Fatalf("ended %+v", e)
	}
	if row := f.reg.Stats()["faces"]; row.CamerasStarting != 0 {
		t.Fatalf("stats row = %+v: the slot was not released", row)
	}
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), CameraNonce: tk.CameraNonce})
	wantReject(t, c, wire.RoomCommandCameraAttach, wire.RoomRejectForbidden)
}

// A camera whose publisher drops stays on the roster, not live, for the
// grace. Inside it the owner re-tickets and re-attaches, in a room at the
// cap, and the old broadcast is ended; without that, the entry is removed
// and the broadcast ended when the grace expires.
func TestCameraPublisherGrace(t *testing.T) {
	f := newCamFixture(t, func(o *Options) {
		o.Cameras.MaxPerRoom = 1
		o.Cameras.PublisherGrace = 150 * time.Millisecond
	})
	p, c := f.joinCam(t, "alice")
	f.publishCam(t, p, c, "ABCDEF")

	f.reg.PublisherClosed("ABCDEF")
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 1 || e.Cameras[0].Live {
		t.Fatalf("roster after the drop = %+v, want the entry not live", e.Cameras)
	}
	e := f.publishCam(t, p, c, "GHJKMN")
	if len(e.Cameras) != 1 || e.Cameras[0].BroadcastID != "GHJKMN" || !e.Cameras[0].Live {
		t.Fatalf("roster after the re-attach = %+v", e.Cameras)
	}
	if ids := f.hooks.endedIDs(); len(ids) != 1 || ids[0] != "ABCDEF" {
		t.Fatalf("ended %v", ids)
	}
	// The replaced entry's grace must not fire on the new one.
	time.Sleep(300 * time.Millisecond)
	if row := f.reg.Stats()["faces"]; row.Cameras != 1 {
		t.Fatalf("the old grace removed the new camera: %+v", row)
	}

	// No re-attach this time: removed after the grace.
	f.reg.PublisherClosed("GHJKMN")
	nextEv(t, c, wire.RoomEventCameraRosterUpdated)
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after the grace = %+v", e.Cameras)
	}
	// The hook runs once the registry's lock is free, just after the roster.
	deadline := time.Now().Add(5 * time.Second)
	for len(f.hooks.endedIDs()) < 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if ids := f.hooks.endedIDs(); len(ids) != 2 || ids[1] != "GHJKMN" {
		t.Fatalf("ended %v", ids)
	}
}

// Refresh follows a camera held by another pod: not live starts the grace,
// live again cancels it, and a camera the fleet no longer knows is gone.
func TestCameraRefreshFollowsTheBroadcastSource(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	var mu sync.Mutex
	f := newCamFixture(t, func(o *Options) {
		o.Now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
		storeHooks(o).shared = true
		o.Cameras.PublisherGrace = time.Hour
	})
	p, c := f.joinCam(t, "alice")
	f.publishCam(t, p, c, "ABCDEF")
	f.bc.set("ABCDEF", BroadcastState{Live: false})
	f.reg.Refresh()
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); e.Cameras[0].Live {
		t.Fatalf("roster = %+v", e.Cameras)
	}
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	f.reg.Refresh()
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); !e.Cameras[0].Live {
		t.Fatalf("roster = %+v", e.Cameras)
	}
	// Unknown right after the attach is the Lease cache trailing, not an end.
	f.bc.del("ABCDEF")
	f.reg.Refresh()
	if row := f.reg.Stats()["faces"]; row.Cameras != 1 {
		t.Fatalf("a fresh camera was taken for gone: %+v", row)
	}
	mu.Lock()
	now = now.Add(cameraUnknownSettle)
	mu.Unlock()
	f.reg.Refresh()
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster = %+v", e.Cameras)
	}
}

// Every end of a camera (D6): its owner's control session ending for any
// reason, 4014 (the hub's expiry hook), an operator's kill, the room ending.
func TestCameraEnds(t *testing.T) {
	f := newCamFixture(t, nil)
	watcher, wc := f.joinCam(t, "watcher")
	_ = watcher

	// The owner's control session ends: the camera dies at once and its
	// view tickets are revoked.
	p, c := f.joinCam(t, "leaver")
	nextEv(t, wc, wire.RoomEventParticipantJoined)
	f.publishCam(t, p, c, "AAAAAA")
	nextEv(t, wc, wire.RoomEventCameraRosterUpdated)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, c, wire.RoomEventCameraViewTicket)
	pid := p.ID()
	p.Leave()
	if ids := f.hooks.endedIDs(); len(ids) != 1 || ids[0] != "AAAAAA" {
		t.Fatalf("leave ended %v", ids)
	}
	if e := nextEv(t, wc, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after the leave = %+v", e.Cameras)
	}
	epoch, _ := f.reg.Epoch("faces")
	if revs := f.hooks.revocations(); len(revs) != 1 || revs[0].Participant != pid || revs[0].Epoch != epoch || revs[0].Code != "faces" {
		t.Fatalf("revocations = %+v", revs)
	}

	// 4014: the hub removed the broadcast. Gone at once, no grace.
	p, c = f.joinCam(t, "stopper")
	f.publishCam(t, p, c, "BBBBBB")
	nextEv(t, wc, wire.RoomEventCameraRosterUpdated)
	f.reg.BroadcastExpired("BBBBBB")
	if e := nextEv(t, wc, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after 4014 = %+v", e.Cameras)
	}
	// Nothing bars a new camera after a stop.
	f.publishCam(t, p, c, "BBBBB2")
	nextEv(t, wc, wire.RoomEventCameraRosterUpdated)

	// An operator's kill: gone at once, and no new camera for this session.
	if !f.reg.CameraTerminated("BBBBB2") {
		t.Fatal("CameraTerminated found no camera")
	}
	if e := nextEv(t, wc, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after the kill = %+v", e.Cameras)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectForbidden)
	if f.reg.CameraTerminated("ZZZZZZ") {
		t.Fatal("an unrelated broadcast was a camera")
	}
	// A new room session of the same person is a new participant.
	p.Leave()
	p, c = f.joinCam(t, "stopper")
	startCam(t, p, c)

	// The room ends: every camera, every consumed ticket, everyone's view
	// tickets.
	f.publishCam(t, watcher, wc, "CCCCCC")
	watcher.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, wc, wire.RoomEventCameraViewTicket)
	before := f.hooks.endCount()
	f.reg.EndRoom("faces", wire.RoomEndReasonOperator)
	ids := f.hooks.endedIDs()[before:]
	if len(ids) != 1 || ids[0] != "CCCCCC" {
		t.Fatalf("room end ended %v", ids)
	}
	revs := f.hooks.revocations()
	if last := revs[len(revs)-1]; last.Participant != 0 || last.Code != "faces" {
		t.Fatalf("room end revoked %+v, want the whole room", last)
	}
}

// View tickets (D22): room-scoped, naming the participant, and the home
// answers for them from who is in the room.
func TestCameraViewTicket(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	f := newCamFixture(t, func(o *Options) { o.Now = func() time.Time { return now } })
	p, c := f.joinCam(t, "alice")
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	e := nextEv(t, c, wire.RoomEventCameraViewTicket)
	if e.CameraViewTTLMillis != uint32(DefaultCameraViewTTL/time.Millisecond) {
		t.Fatalf("ttl = %d ms", e.CameraViewTTLMillis)
	}
	tk, err := VerifyCameraTicket(f.tokens.CameraKey(), e.CameraViewTicket, CameraTicketView, now)
	if err != nil || tk.Code != "faces" || tk.Participant != p.ID() || !tk.Expiry.Equal(now.Add(DefaultCameraViewTTL)) {
		t.Fatalf("view ticket = %+v, %v", tk, err)
	}
	if !f.reg.CameraViewer(tk) {
		t.Fatal("the home refused its own fresh view ticket")
	}
	// Another epoch, another participant, someone who never asked.
	other := tk
	other.Epoch++
	if f.reg.CameraViewer(other) {
		t.Fatal("a ticket from another epoch was accepted")
	}
	q, _ := f.joinCam(t, "bob")
	never := tk
	never.Participant = q.ID()
	if f.reg.CameraViewer(never) {
		t.Fatal("a participant that was sent no view ticket was accepted")
	}
	p.Leave()
	if f.reg.CameraViewer(tk) {
		t.Fatal("a ticket was accepted after its participant left")
	}
	// A participant who rejoins is a new participant; whoever now holds the
	// old ID is not the one the ticket named, and was sent no ticket.
	if f.reg.CameraViewer(tk) {
		t.Fatal("the old ticket came back with a new session")
	}
}

// A static room takes the setting from its definition, and a change applies
// at once (D25, §5.2 step 0): off ends every camera, forgets every ticket,
// revokes every view ticket and sends a RoomState without the bit; on sends
// one with it, to the participants that asked for it and no others.
func TestStaticRoomCameraSettingChangesLive(t *testing.T) {
	f := newCamFixture(t, nil)
	f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "faces", Cameras: true}, {Code: "plain"}})
	if _, _, st := f.joinCaps(t, "plain", "x", wire.RoomCapCamera, Grants{AttachOK: true}); st.Caps != 0 {
		t.Fatalf("a rooms-file room without cameras: caps 0x%02x", st.Caps)
	}
	p, c := f.joinCam(t, "alice")
	_, oc, _ := f.joinCaps(t, "faces", "old", 0, Grants{AttachOK: true})
	f.publishCam(t, p, c, "ABCDEF")
	pending := startCam(t, p, c)
	if _, err := f.reg.ConsumeCameraTicket(pending.CameraTicket, "pod-x"); err != nil {
		t.Fatal(err)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, c, wire.RoomEventCameraViewTicket)

	f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "faces"}, {Code: "plain"}})
	for _, conn := range []*fakeConn{c, oc} {
		var st wire.RoomState
		for {
			if s, ok := conn.next(t).(wire.RoomState); ok {
				st = s
				break
			}
		}
		if st.Caps != 0 {
			t.Fatalf("caps after cameras off = 0x%02x", st.Caps)
		}
	}
	ends := f.hooks.endedIDs()
	if len(ends) != 2 {
		t.Fatalf("cameras off ended %v, want the camera and the unattached broadcast", ends)
	}
	if revs := f.hooks.revocations(); len(revs) != 1 || revs[0].Participant != 0 {
		t.Fatalf("revocations = %+v, want the whole room", revs)
	}
	// A ticket minted before the change no longer attaches or publishes.
	f.bc.set("GHJKMN", BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "GHJKMN", ResumeToken: f.tokens.MintResume("GHJKMN"), CameraNonce: pending.CameraNonce})
	wantReject(t, c, wire.RoomCommandCameraAttach, wire.RoomRejectUnsupported)
	if _, err := f.reg.ConsumeCameraTicket(pending.CameraTicket, ""); !errors.Is(err, ErrCameraOff) {
		t.Fatalf("a ticket from before the change: %v", err)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectUnsupported)

	// Back on: the bit, for the one that asked, and nobody's camera starts.
	f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "faces", Cameras: true}, {Code: "plain"}})
	if st := c.nextState(t); st.Caps != wire.RoomCapCamera {
		t.Fatalf("caps after cameras on = 0x%02x", st.Caps)
	}
	if e := nextEv(t, c, wire.RoomEventCameraRosterUpdated); len(e.Cameras) != 0 {
		t.Fatalf("roster after cameras on = %+v", e.Cameras)
	}
	if st := oc.nextState(t); st.Caps != 0 {
		t.Fatalf("a client that did not ask got caps 0x%02x", st.Caps)
	}
}

// A dynamic room keeps its setting across a home move: the new home reads
// it from the CR (D25). A plain room stays plain.
func TestAdoptDynamicRestoresTheCameraSetting(t *testing.T) {
	f := newCamFixture(t, nil)
	cam := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic, Cameras: true}}
	cam.Name = "abcdef"
	plain := &rooms.Room{Spec: rooms.RoomSpec{Kind: rooms.KindDynamic}}
	plain.Name = "ghjkmn"
	if !f.reg.AdoptDynamic(cam) || !f.reg.AdoptDynamic(plain) {
		t.Fatal("adoption refused")
	}
	if _, _, st := f.joinCaps(t, "abcdef", "a", wire.RoomCapCamera, Grants{AttachOK: true}); st.Caps != wire.RoomCapCamera {
		t.Fatalf("adopted camera room: caps 0x%02x", st.Caps)
	}
	if _, _, st := f.joinCaps(t, "ghjkmn", "a", wire.RoomCapCamera, Grants{AttachOK: true}); st.Caps != 0 {
		t.Fatalf("adopted plain room: caps 0x%02x", st.Caps)
	}
}

func TestCameraOptionDefaults(t *testing.T) {
	o := withCameraDefaults(CameraOptions{})
	if o.MaxPerRoom != DefaultMaxRoomCameras || o.PublishTicketTTL != DefaultCameraPublishTTL ||
		o.ViewTicketTTL != DefaultCameraViewTTL || o.PublisherGrace != DefaultCameraPublisherGrace {
		t.Fatalf("defaults = %+v", o)
	}
	if o := withCameraDefaults(CameraOptions{MaxPerRoom: 1000}); o.MaxPerRoom != wire.MaxRoomCameras {
		t.Fatalf("MaxPerRoom = %d, the roster carries %d", o.MaxPerRoom, wire.MaxRoomCameras)
	}
}

// A revocation written after the participant's last view ticket expired must
// still be live when the other pods read it: they close open sessions only
// while the entry is unexpired, and an open session is not re-checked when
// its ticket lapses. So a viewer who stopped renewing and then left would
// keep watching on every pod but the home.
func TestCameraRevocationOutlivesAnExpiredTicket(t *testing.T) {
	var mu sync.Mutex
	now := time.Unix(1_800_000_000, 0)
	clock := func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	f := newCamFixture(t, func(o *Options) { o.Now = clock })
	p, c := f.joinCam(t, "idle")
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, c, wire.RoomEventCameraViewTicket)
	mu.Lock()
	now = now.Add(10 * time.Minute)
	mu.Unlock()
	p.Leave()
	revs := f.hooks.revocations()
	if len(revs) != 1 {
		t.Fatalf("revocations = %+v", revs)
	}
	if min := clock().Add(cameraRevocationLinger); revs[0].Until.Before(min) {
		t.Fatalf("revocation lapses at %v, before %v: no other pod would act on it", revs[0].Until, min)
	}

	// The room's end is held to the same floor.
	w, wc := f.joinCam(t, "watcher")
	w.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, wc, wire.RoomEventCameraViewTicket)
	mu.Lock()
	now = now.Add(10 * time.Minute)
	mu.Unlock()
	f.reg.EndRoom("faces", wire.RoomEndReasonOperator)
	revs = f.hooks.revocations()
	if last := revs[len(revs)-1]; last.Participant != 0 || last.Until.Before(clock().Add(cameraRevocationLinger)) {
		t.Fatalf("room end revoked %+v", last)
	}
}

// Owner report 2026-12-06: a camera that never reached the relay left no
// trace on it, because neither a ticket nor a refused CameraStart was
// logged. Each now is, with the room's obfuscated key and the participant,
// and a refusal with its reason.
func TestCameraStartIsLogged(t *testing.T) {
	var buf bytes.Buffer
	f := newCamFixture(t, func(o *Options) {
		o.Log = slog.New(slog.NewJSONHandler(&buf, nil))
		o.Obfuscate = func(s string) string { return "key-" + s }
	})
	alice, ac := f.joinCam(t, "alice")
	startCam(t, alice, ac)
	p, c, _ := f.joinCaps(t, "faces", "old", 0, Grants{AttachOK: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	wantReject(t, c, wire.RoomCommandCameraStart, wire.RoomRejectUnsupported)

	var issued, refused map[string]any
	for _, line := range bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal(line, &m); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		switch m["msg"] {
		case "camera ticket issued":
			issued = m
		case "camera start refused":
			refused = m
		}
		if bytes.Contains(line, []byte(`"faces"`)) {
			t.Fatalf("a raw room code was logged: %s", line)
		}
	}
	if issued == nil || issued["room_key"] != "key-faces" || issued["participant"] != float64(alice.ID()) {
		t.Fatalf("issued = %v\nlog:\n%s", issued, buf.String())
	}
	if refused == nil || refused["room_key"] != "key-faces" || refused["participant"] != float64(p.ID()) ||
		refused["reason"] != "unsupported" {
		t.Fatalf("refused = %v\nlog:\n%s", refused, buf.String())
	}
}
