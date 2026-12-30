package roomsrv

import (
	"context"
	"encoding/hex"
	"errors"
	"net/netip"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R97 AJ2–AJ4 (docs/100): Ask to join at the registry. The knock route's
// own gates and the cluster paths are in the transport's and the store's
// tests.

const askCaps = wire.RoomCapVoice | wire.RoomCapCamera | wire.RoomCapAsk

var (
	knockAddrA = netip.MustParseAddr("198.51.100.1")
	knockAddrB = netip.MustParseAddr("198.51.100.2")
)

// askOpts is callOpts with short knock timings.
func askOpts(o *Options) {
	callOpts(o)
	peekOpts(o)
	o.Ask.Coalesce = 20 * time.Millisecond
}

func (f *fixture) mintAskCall(t *testing.T) MintResult {
	t.Helper()
	res, err := f.reg.MintCall(context.Background(), MintCallRequest{Source: callAddrA, Ask: true})
	if err != nil || !res.Ask {
		t.Fatalf("MintCall(ask) = %+v, %v", res, err)
	}
	return res
}

// joinAs runs the join gate and the join, as the transport does.
func (f *fixture) joinAs(t *testing.T, code, nick string, caps uint8, c JoinCreds) (*Participant, *fakeConn, error) {
	t.Helper()
	g, err := f.reg.CheckJoinWith(code, c)
	if err != nil {
		return nil, nil, err
	}
	conn := newFakeConn()
	p, err := f.reg.Join(code, wire.RoomHello{Protocol: 1, Nickname: nick, WantCaps: caps}, g, nil, conn)
	if err != nil {
		return nil, nil, err
	}
	t.Cleanup(p.Leave)
	return p, conn, nil
}

// askState reads what follows a RoomState in a room with cameras: the
// AskToJoin event, and the pass where the room asks.
func askAfterState(t *testing.T, c *fakeConn) (flags uint8, pass []byte) {
	t.Helper()
	e := c.nextEvent(t, wire.RoomEventAskToJoin)
	flags = e.AskFlags
	if flags&wire.RoomAskFlagOn != 0 {
		pass = append([]byte{}, c.nextEvent(t, wire.RoomEventPass).Pass...)
	}
	return flags, pass
}

func (f *fixture) knock(t *testing.T, code, name string, src netip.Addr) (*Knocker, *fakeConn) {
	t.Helper()
	if err := f.reg.CheckKnock(code, name, src); err != nil {
		t.Fatalf("CheckKnock: %v", err)
	}
	c := newFakeConn()
	k, err := f.reg.Knock(code, name, src, c)
	if err != nil {
		t.Fatalf("Knock: %v", err)
	}
	t.Cleanup(k.Leave)
	return k, c
}

// nextKnock waits for the knocker's next record and requires a RoomKnock:
// a knock session carries no other type.
func nextKnock(t *testing.T, c *fakeConn) wire.RoomKnock {
	t.Helper()
	select {
	case rec := <-c.ch:
		k, err := wire.ParseRoomKnock(rec[2:])
		if err != nil {
			t.Fatalf("a knocker was sent something that is not a RoomKnock: %v (%x)", err, rec)
		}
		return k
	case <-time.After(5 * time.Second):
		t.Fatal("no RoomKnock within 5s")
	}
	return wire.RoomKnock{}
}

func knockUntil(t *testing.T, c *fakeConn, state uint8) wire.RoomKnock {
	t.Helper()
	for {
		if k := nextKnock(t, c); k.State == state {
			return k
		}
	}
}

func queueUntil(t *testing.T, c *fakeConn, n int) wire.RoomEvent {
	t.Helper()
	for {
		if e := c.nextEvent(t, wire.RoomEventKnockQueue); len(e.Knocks) == n {
			return e
		}
	}
}

func hexOf(b []byte) string { return hex.EncodeToString(b) }

// --- AJ2: the setting, the pass and the gate ----------------------------

// A call minted with ask=1 asks from its first state: the creator's
// RoomState has the bit, AskToJoin says on and keeper, and a pass follows.
// The code alone is refused before anything is built; the pass and the
// creator token walk in.
func TestAskCallAsksFromItsFirstState(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	_, cc, st := f.creatorJoin(t, res, askCaps)
	if st.Caps&wire.RoomCapAsk == 0 {
		t.Fatalf("caps = 0x%02x: no RoomCapAsk for a hello that asked", st.Caps)
	}
	flags, pass := askAfterState(t, cc)
	if flags != wire.RoomAskFlagOn|wire.RoomAskFlagKeeper || len(pass) != wire.RoomPassSize {
		t.Fatalf("creator: ask flags 0x%02x, pass %d bytes", flags, len(pass))
	}
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a code-only join = %v, want ErrForbidden", err)
	}
	if _, _, err := f.joinAs(t, res.Code, "creator2", askCaps, JoinCreds{CreatorToken: hexOf(res.CreatorToken)}); err != nil {
		t.Fatalf("creator token: %v", err)
	}
	_, gc, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatalf("a valid pass: %v", err)
	}
	if st := gc.nextState(t); st.Caps&wire.RoomCapAsk == 0 {
		t.Fatal("no ask bit for the guest")
	}
	if flags, _ := askAfterState(t, gc); flags != wire.RoomAskFlagOn {
		t.Fatalf("a guest is told 0x%02x, want on and not a keeper", flags)
	}
}

// Every way a pass can be wrong is the same 403; a pass in a room that does
// not ask is ignored.
func TestAskPassRefusals(t *testing.T) {
	f := newFixture(t, askOpts)
	a := f.mintAskCall(t)
	b, err := f.reg.MintCall(context.Background(), MintCallRequest{Ask: true})
	if err != nil {
		t.Fatal(err)
	}
	_, ac, _ := f.creatorJoin(t, a, askCaps)
	_, pass := askAfterState(t, ac)
	tampered := append([]byte{}, pass...)
	tampered[15] ^= 1
	for name, p := range map[string]string{
		"tampered":         hexOf(tampered),
		"short":            hexOf(pass[:15]),
		"not hex":          "zz" + hexOf(pass[1:]),
		"from another ID":  hexOf(MintPass(f.tokens.PassKey(), a.Code, 0, 999)[:12]) + hexOf(pass[12:]),
		"from another key": hexOf(MintPass([]byte("other"), a.Code, 0, 1)),
	} {
		if _, err := f.reg.CheckJoinWith(a.Code, JoinCreds{Pass: p}); !errors.Is(err, ErrForbidden) {
			t.Errorf("%s pass: %v", name, err)
		}
	}
	if _, err := f.reg.CheckJoinWith(b.Code, JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Errorf("a pass from another room: %v", err)
	}
	open := f.mintCall(t, callAddrB)
	if _, err := f.reg.CheckJoinWith(open.Code, JoinCreds{Pass: hexOf(tampered)}); err != nil {
		t.Errorf("a pass in a room that does not ask refused: %v", err)
	}
}

// A room without cameras ignores ask=1 (docs/100 D1), at mint and on the
// rooms file.
func TestAskNeedsCameras(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Cameras.Enabled = false })
	f.bc.set("ABCDEF", BroadcastState{Live: true})
	res, err := f.reg.Mint(context.Background(), MintRequest{BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), Ask: true, Cameras: true})
	if err != nil || res.Ask {
		t.Fatalf("Mint(ask, no -room-cameras) = %+v, %v", res, err)
	}
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{}); err != nil {
		t.Fatalf("a room without cameras asks: %v", err)
	}
	g := newFixture(t, askOpts)
	g.reg.ReplaceStatic([]rooms.FileRoom{{Code: "nocams", AskToJoin: true}})
	if _, err := g.reg.CheckJoinWith("nocams", JoinCreds{}); err != nil {
		t.Fatalf("a static room without cameras asks: %v", err)
	}
}

// docs/100 D14: the peek's flag only for a peek that asked, and no names in
// a room that asks, for any peek.
func TestAskPeek(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	f.creatorJoin(t, res, askCaps)
	old := newFakeConn()
	p1, err := f.reg.Peek(res.Code, old)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p1.Leave)
	if pk := nextPeek(t, old); pk.Asks || pk.Count != 1 || len(pk.Names) != 0 {
		t.Fatalf("an old peek = %+v, want no flag, count 1, no names", pk)
	}
	knew := newFakeConn()
	p2, err := f.reg.PeekWith(res.Code, true, knew)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p2.Leave)
	if pk := nextPeek(t, knew); !pk.Asks || pk.Count != 1 || len(pk.Names) != 0 {
		t.Fatalf("a peek that asked = %+v, want the flag, count 1, no names", pk)
	}
}

// docs/100 D12, OD3: only the creator switches it. On gives everyone a
// pass; off admits everyone waiting.
func TestSetAskToJoin(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintCall(t, callAddrA)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	if flags, _ := askAfterState(t, cc); flags != wire.RoomAskFlagKeeper {
		t.Fatalf("an open call tells its creator 0x%02x", flags)
	}
	guest, gc, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{})
	if err != nil {
		t.Fatal(err)
	}
	gc.nextState(t)
	guest.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin, AskFlags: wire.RoomAskFlagOn})
	if e := gc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectForbidden {
		t.Fatalf("a guest's SetAskToJoin = %+v", e)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin, AskFlags: wire.RoomAskFlagOn})
	pass := gc.nextEvent(t, wire.RoomEventPass).Pass
	if e := gc.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags != wire.RoomAskFlagOn {
		t.Fatalf("after on, the guest is told 0x%02x", e.AskFlags)
	}
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatal("turned on, a code-only join still walks in")
	}
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{Pass: hexOf(pass)}); err != nil {
		t.Fatalf("the pass given when it turned on: %v", err)
	}
	_, k1 := f.knock(t, res.Code, "Mikko", knockAddrA)
	_, k2 := f.knock(t, res.Code, "Sanna", knockAddrB)
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin})
	for _, c := range []*fakeConn{k1, k2} {
		if k := knockUntil(t, c, wire.RoomKnockAdmitted); len(k.Pass) != wire.RoomPassSize {
			t.Fatalf("admitted without a pass: %+v", k)
		}
	}
}

// A static room with cameras asks when its rooms-file entry says so; the
// attach secret walks in and is a keeper; nobody else is.
func TestAskStaticRoomKeepers(t *testing.T) {
	f := newFixture(t, askOpts)
	f.reg.ReplaceStatic([]rooms.FileRoom{
		{Code: "family", Cameras: true, AskToJoin: true, AttachSecret: "s3cret"},
		{Code: "open-house", Cameras: true, AskToJoin: true},
	})
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("code only: %v", err)
	}
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatalf("the attach secret: %v", err)
	}
	kc.nextState(t)
	flags, pass := askAfterState(t, kc)
	if flags != wire.RoomAskFlagOn|wire.RoomAskFlagKeeper {
		t.Fatalf("an attach-secret holder is told 0x%02x", flags)
	}
	_, gc, err := f.joinAs(t, "family", "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatal(err)
	}
	gc.nextState(t)
	if flags, _ := askAfterState(t, gc); flags != wire.RoomAskFlagOn {
		t.Fatalf("a pass holder is told 0x%02x", flags)
	}
	keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin})
	if e := gc.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags != 0 {
		t.Fatalf("after a keeper's off: 0x%02x", e.AskFlags)
	}
	// A static room without an attach secret has no keepers at all.
	_, oc, err := f.joinAs(t, "open-house", "visitor", askCaps, JoinCreds{AttachSecret: "", HaveAttach: false})
	if err == nil {
		t.Fatal("a code-only join of an asking room without a secret walked in")
	}
	_ = oc
}

// The operator's edit wins over a keeper's override, and reaches everyone.
func TestAskOperatorEditClearsOverride(t *testing.T) {
	f := newFixture(t, askOpts)
	def := rooms.FileRoom{Code: "family", Cameras: true, AskToJoin: true, AttachSecret: "s3cret"}
	f.reg.ReplaceStatic([]rooms.FileRoom{def})
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	askAfterState(t, kc)
	keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin})
	if e := kc.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags != wire.RoomAskFlagKeeper {
		t.Fatalf("override off: 0x%02x", e.AskFlags)
	}
	def.AskToJoin = false
	f.reg.ReplaceStatic([]rooms.FileRoom{def})
	def.AskToJoin = true
	f.reg.ReplaceStatic([]rooms.FileRoom{def})
	for {
		e := kc.nextEvent(t, wire.RoomEventAskToJoin)
		if e.AskFlags&wire.RoomAskFlagOn != 0 {
			break
		}
	}
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatal("the operator's on did not win over the keeper's off")
	}
}

// --- AJ2: the open period (D26) -------------------------------------------

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) add(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

// fakeAskStore is a shared store whose admission writes can fail, recording them.
type fakeAskStore struct {
	LocalStore
	mu        sync.Mutex
	fail      bool
	epoch     uint32
	revoked   []uint32
	override  *rooms.AskToJoinOverride
	advances  int
	calls     int
	occupied  int
	lastOccup *time.Time
}

func (s *fakeAskStore) Shared() bool { return true }

func (s *fakeAskStore) setFail(v bool) {
	s.mu.Lock()
	s.fail = v
	s.mu.Unlock()
}

func (s *fakeAskStore) SetOverride(_ context.Context, _ string, o *rooms.AskToJoinOverride) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return ErrUnavailable
	}
	s.override = o
	return nil
}

func (s *fakeAskStore) Revoke(_ context.Context, _ string, epoch, id uint32) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return ErrUnavailable
	}
	s.revoked = append(s.revoked, id)
	return nil
}

func (s *fakeAskStore) Advance(_ context.Context, _ string, from uint32, due func(*time.Time) bool) (uint32, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls++
	if s.fail {
		return from, false, ErrUnavailable
	}
	if s.epoch != from {
		return s.epoch, false, nil
	}
	if !due(s.lastOccup) {
		return s.epoch, false, nil
	}
	s.epoch++
	s.revoked, s.override = nil, nil
	s.advances++
	return s.epoch, true, nil
}

func (s *fakeAskStore) Occupied(string) {
	s.mu.Lock()
	s.occupied++
	s.mu.Unlock()
}

func staticAskFixture(t *testing.T, store Store, mutate ...func(*Options)) (*fixture, *fakeClock) {
	t.Helper()
	clk := &fakeClock{now: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	f := newFixture(t, func(o *Options) {
		askOpts(o)
		o.Now = clk.Now
		o.EmptyGrace = time.Minute
		if store != nil {
			o.Store = store
		}
		for _, m := range mutate {
			m(o)
		}
	})
	if store == nil {
		f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "family", Cameras: true, AskToJoin: true, AttachSecret: "s3cret"}})
	} else {
		if err := f.reg.UpsertStatic(StaticRoom{Code: "family", Cameras: true, AttachSecret: "s3cret", Ask: AskState{AskToJoin: true}}); err != nil {
			t.Fatal(err)
		}
	}
	return f, clk
}

// A pass lasts the room's open period: a reload inside the grace keeps it,
// and after the room was empty for the grace plus the lease it is refused,
// while the attach secret still walks in.
func TestAskPassEndsWithTheOpenPeriod(t *testing.T) {
	f, clk := staticAskFixture(t, nil)
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	_, pass := askAfterState(t, kc)
	keeper.Leave()
	clk.add(30 * time.Second)
	g, gc, err := f.joinAs(t, "family", "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatalf("a reload inside the grace: %v", err)
	}
	gc.nextState(t)
	g.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("an old period's pass = %v, want ErrForbidden", err)
	}
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatalf("the attach secret after the period: %v", err)
	}
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Fatal("the old pass works again once someone is back")
	}
}

// The advance fails closed: while its write fails no pass is accepted, the
// keeper still joins, and the background retry lands it.
func TestAskAdvanceFailsClosed(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st, func(o *Options) { o.Ask.AdvanceBackoff = 10 * time.Millisecond })
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	_, pass := askAfterState(t, kc)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	st.setFail(true)
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a pass while the advance fails = %v", err)
	}
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatalf("the keeper while the advance fails: %v", err)
	}
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Fatal("a pass accepted with the advance still failing")
	}
	st.setFail(false)
	deadline := time.Now().Add(5 * time.Second)
	for {
		st.mu.Lock()
		n := st.advances
		st.mu.Unlock()
		if n == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the background retry never landed the advance")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)}); !errors.Is(err, ErrForbidden) {
		t.Fatal("the old pass works after the advance landed")
	}
}

// The heartbeat seam: only an occupied static room with no due advance.
func TestAskOccupiedSeam(t *testing.T) {
	st := &fakeAskStore{}
	f, _ := staticAskFixture(t, st)
	if f.reg.Occupied("family") {
		t.Fatal("an empty room is occupied")
	}
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatal(err)
	}
	if !f.reg.Occupied("family") {
		t.Fatal("a room with someone in it is not occupied")
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		st.mu.Lock()
		n := st.occupied
		st.mu.Unlock()
		if n == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the join that filled the room did not stamp lastOccupied")
		}
		time.Sleep(5 * time.Millisecond)
	}
	res := f.mintAskCall(t)
	f.creatorJoin(t, res, askCaps)
	if f.reg.Occupied(res.Code) {
		t.Fatal("a call has a heartbeat: it never advances")
	}
}

// --- AJ3: knocks ------------------------------------------------------------

// A knocker is in no roster or count; the queue reaches those who asked
// for the cap and nobody else; Admit gives a pass and a second answer is
// Gone.
func TestKnockQueueAndAdmit(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	_, pass := askAfterState(t, cc)
	_, oc, err := f.joinAs(t, res.Code, "old-app", wire.RoomCapCamera, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatal(err)
	}
	oc.nextState(t)
	_, kc := f.knock(t, res.Code, "  Mikko  ", knockAddrA)
	if k := nextKnock(t, kc); k.State != wire.RoomKnockWaiting || !k.Answerable {
		t.Fatalf("first record = %+v", k)
	}
	q := queueUntil(t, cc, 1)
	if q.Knocks[0].Nickname != "Mikko" || q.Knocks[0].KnockID == 0 {
		t.Fatalf("queue = %+v", q.Knocks)
	}
	if info, _ := f.reg.Lookup(res.Code); info.Participants != 2 {
		t.Fatalf("a knocker counts as a participant: %d", info.Participants)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAdmit, KnockID: q.Knocks[0].KnockID})
	k := knockUntil(t, kc, wire.RoomKnockAdmitted)
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{Pass: hexOf(k.Pass)}); err != nil {
		t.Fatalf("the knock's pass: %v", err)
	}
	if e := cc.nextEvent(t, wire.RoomEventKnockAnswered); e.KnockOutcome != wire.RoomKnockOutcomeLetIn || e.KnockBy != creator.ID() {
		t.Fatalf("answered = %+v", e)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAdmit, KnockID: q.Knocks[0].KnockID})
	if e := cc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectGone {
		t.Fatalf("a second answer = %+v, want Gone", e)
	}
	// The participant without the cap was sent none of it.
	oc.mu.Lock()
	defer oc.mu.Unlock()
	for _, rec := range oc.records {
		if e, err := wire.ParseRoomEvent(rec[2:]); err == nil && e.Kind >= wire.RoomEventKnockQueue && e.Kind <= wire.RoomEventRemoved {
			t.Fatalf("a client without RoomCapAsk was sent event 0x%02x", e.Kind)
		}
	}
}

// Admit 0 lets everyone in, oldest first.
func TestKnockAdmitEveryone(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	_, a := f.knock(t, res.Code, "A", knockAddrA)
	_, b := f.knock(t, res.Code, "B", knockAddrB)
	queueUntil(t, cc, 2)
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAdmit})
	knockUntil(t, a, wire.RoomKnockAdmitted)
	knockUntil(t, b, wire.RoomKnockAdmitted)
}

// Decline: the cooldown, the third decline refuses the address for the
// open period, and another address still knocks.
func TestKnockDecline(t *testing.T) {
	clk := &fakeClock{now: time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)}
	f := newFixture(t, func(o *Options) { askOpts(o); o.Now = clk.Now })
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	for i := 1; i <= MaxDeclines; i++ {
		_, kc := f.knock(t, res.Code, "Pekka", knockAddrA)
		q := queueUntil(t, cc, 1)
		if before := q.Knocks[0].Flags&wire.RoomKnockEntryFlagAskedBefore != 0; before != (i > 1) {
			t.Fatalf("knock %d: asked-before = %v", i, before)
		}
		creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandDecline, KnockID: q.Knocks[0].KnockID})
		k := knockUntil(t, kc, wire.RoomKnockDeclined)
		want := uint16(DeclineCooldown / time.Second)
		if i == MaxDeclines {
			want = 0
		}
		if k.RetryAfter != want {
			t.Fatalf("decline %d: retry after %d, want %d", i, k.RetryAfter, want)
		}
		queueUntil(t, cc, 0)
		if err := f.reg.CheckKnock(res.Code, "Pekka", knockAddrA); !errors.Is(err, ErrKnockRefused) {
			t.Fatalf("inside the cooldown: %v", err)
		}
		clk.add(DeclineCooldown + time.Second)
	}
	if err := f.reg.CheckKnock(res.Code, "Pekka", knockAddrA); !errors.Is(err, ErrKnockRefused) {
		t.Fatalf("after the third decline: %v", err)
	}
	if err := f.reg.CheckKnock(res.Code, "Sanna", knockAddrB); err != nil {
		t.Fatalf("another address: %v", err)
	}
}

// The registry's gates, in order.
func TestKnockGates(t *testing.T) {
	f := newFixture(t, func(o *Options) { askOpts(o); o.Ask.MaxPerRoom = 1 })
	if err := f.reg.CheckKnock("zzzzzz", "a", knockAddrA); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown code: %v", err)
	}
	open := f.mintCall(t, callAddrA)
	if err := f.reg.CheckKnock(open.Code, "a", knockAddrA); !errors.Is(err, ErrNotAsking) {
		t.Errorf("a room that does not ask: %v", err)
	}
	res := f.mintAskCall(t)
	for _, name := range []string{"", "   ", "\xff"} {
		if err := f.reg.CheckKnock(res.Code, name, knockAddrA); !errors.Is(err, ErrKnockName) {
			t.Errorf("name %q: %v", name, err)
		}
	}
	f.knock(t, res.Code, "first", knockAddrA)
	if err := f.reg.CheckKnock(res.Code, "second", knockAddrB); !errors.Is(err, ErrKnockLimit) {
		t.Errorf("over -room-max-knocks: %v", err)
	}
}

// docs/100 D6: the flag follows the first and last capable participant.
func TestKnockAnswerableFollowsTheRoom(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	creator, _, _ := f.creatorJoin(t, res, askCaps)
	_, kc := f.knock(t, res.Code, "Mikko", knockAddrA)
	if k := nextKnock(t, kc); !k.Answerable {
		t.Fatal("not answerable with the creator in")
	}
	creator.Leave()
	if k := nextKnock(t, kc); k.Answerable || k.State != wire.RoomKnockWaiting {
		t.Fatalf("after the last capable one left: %+v", k)
	}
	if _, _, err := f.joinAs(t, res.Code, "creator", askCaps, JoinCreds{CreatorToken: hexOf(res.CreatorToken)}); err != nil {
		t.Fatal(err)
	}
	if k := nextKnock(t, kc); !k.Answerable {
		t.Fatal("not answerable after the creator came back")
	}
}

// A knock expires; the room ending ends it with its own record; the empty
// grace runs with a knocker waiting.
func TestKnockEnds(t *testing.T) {
	f := newFixture(t, func(o *Options) { askOpts(o); o.Ask.Timeout = 50 * time.Millisecond })
	res := f.mintAskCall(t)
	_, cc, _ := f.creatorJoin(t, res, askCaps)
	_, kc := f.knock(t, res.Code, "Mikko", knockAddrA)
	knockUntil(t, kc, wire.RoomKnockExpired)
	if e := cc.nextEvent(t, wire.RoomEventKnockAnswered); e.KnockOutcome != wire.RoomKnockOutcomeExpired || e.KnockBy != 0 {
		t.Fatalf("expired = %+v", e)
	}

	g := newFixture(t, func(o *Options) { askOpts(o); o.EmptyGrace = 50 * time.Millisecond })
	res = g.mintAskCall(t)
	_, kc = g.knock(t, res.Code, "Mikko", knockAddrA)
	knockUntil(t, kc, wire.RoomKnockEnded)
	if code := waitClosed(t, kc); code != wire.CloseCodeRoomEnded {
		t.Fatalf("close = %d, want 4007", code)
	}
}

// Cancel: the knocker's own close tells the people inside.
func TestKnockCancel(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	_, cc, _ := f.creatorJoin(t, res, askCaps)
	k, _ := f.knock(t, res.Code, "Mikko", knockAddrA)
	queueUntil(t, cc, 1)
	k.Leave()
	if e := cc.nextEvent(t, wire.RoomEventKnockAnswered); e.KnockOutcome != wire.RoomKnockOutcomeCancelled {
		t.Fatalf("cancelled = %+v", e)
	}
	queueUntil(t, cc, 0)
}

// --- AJ4: Remove ------------------------------------------------------------

// A keeper only, in a room that asks only; the removed person gets the
// event then 4021, their pass is refused afterwards, and they may knock
// again.
func TestRemove(t *testing.T) {
	st := &fakeAskStore{}
	f := newFixture(t, func(o *Options) { askOpts(o); o.Store = st })
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	_, pass := askAfterState(t, cc)
	guest, gc, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatal(err)
	}
	gc.nextState(t)
	_, gpass := askAfterState(t, gc)
	guest.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: creator.ID()})
	if e := gc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectForbidden {
		t.Fatalf("a guest's Remove = %+v", e)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: 999})
	if e := cc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectGone {
		t.Fatalf("removing nobody = %+v", e)
	}
	st.setFail(true)
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: guest.ID()})
	if e := cc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectUnavailable {
		t.Fatalf("a failed write = %+v", e)
	}
	if _, closed := gc.closeCode(); closed {
		t.Fatal("a failed revocation removed the guest")
	}
	st.setFail(false)
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: guest.ID()})
	gc.nextEvent(t, wire.RoomEventRemoved)
	if code := waitClosed(t, gc); code != wire.CloseCodeRoomRemoved {
		t.Fatalf("close = %d, want 4021", code)
	}
	if _, err := f.reg.CheckJoinWith(res.Code, JoinCreds{Pass: hexOf(gpass)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a removed pass = %v", err)
	}
	if len(st.revoked) != 1 {
		t.Fatalf("revocations written: %v", st.revoked)
	}
	if err := f.reg.CheckKnock(res.Code, "guest", knockAddrA); err != nil {
		t.Fatalf("a removed person cannot knock again: %v", err)
	}
}

func TestRemoveOnlyInARoomThatAsks(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintCall(t, callAddrA)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	guest, _, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{})
	if err != nil {
		t.Fatal(err)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: guest.ID()})
	if e := cc.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectUnsupported {
		t.Fatalf("Remove in an open call = %+v", e)
	}
}

// Review of #965 round 1, finding 1: an advance starts a new open period
// now. Without that, an empty room re-latched due right after the advance,
// and the join that triggered it started a retry that advanced a second
// time, refusing passes made in between.
func TestAskAdvanceStartsANewPeriodOnce(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st, func(o *Options) { o.Ask.AdvanceBackoff = 5 * time.Millisecond })
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond) // many backoffs
	st.mu.Lock()
	n := st.advances
	st.mu.Unlock()
	if n != 1 {
		t.Fatalf("advances = %d, want 1", n)
	}
}

// Finding 2: a pass verified against epoch E just before an advance landed
// must not join afterwards, nor be re-signed under the new epoch.
func TestAskStalePassCannotSlipBetweenGateAndJoin(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st)
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	_, pass := askAfterState(t, kc)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() - time.Second)
	// A's gate: still inside the period.
	g, err := f.reg.CheckJoinWith("family", JoinCreds{Pass: hexOf(pass)})
	if err != nil || !g.HasPass {
		t.Fatalf("inside the period: %+v %v", g, err)
	}
	// B arrives after the due time: the advance lands, B joins.
	clk.add(2 * time.Second)
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatal(err)
	}
	// A's join, with the grants from before the advance.
	if _, err := f.reg.Join("family", wire.RoomHello{Protocol: 1, Nickname: "a", WantCaps: askCaps}, g, nil, newFakeConn()); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a stale pass joined after the advance: %v", err)
	}
}

// Review of #965 round 2: while an epoch advance is due and its write keeps
// failing, a Let in would sign the pass under the ending epoch and the
// knocker's join would be refused anyway. Admit, and the keeper's switch,
// are refused retryably instead, and the knock stays queued.
func TestAskNoAdmitWhileAnAdvanceIsDue(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st, func(o *Options) { o.Ask.AdvanceBackoff = time.Hour })
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	st.setFail(true)
	keeper, kc, err = f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	_, knc := f.knock(t, "family", "Mikko", knockAddrA)
	q := queueUntil(t, kc, 1)
	keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAdmit, KnockID: q.Knocks[0].KnockID})
	if e := kc.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandAdmit || e.Reason != wire.RoomRejectUnavailable {
		t.Fatalf("Admit while due = %+v", e)
	}
	keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin})
	if e := kc.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandSetAskToJoin || e.Reason != wire.RoomRejectUnavailable {
		t.Fatalf("SetAskToJoin while due = %+v", e)
	}
	if k := nextKnock(t, knc); k.State != wire.RoomKnockWaiting {
		t.Fatalf("the knock was answered: %+v", k)
	}
	if info := f.reg.Stats()["family"]; info.Knocks != 1 {
		t.Fatalf("knocks = %d, want the knock still queued", info.Knocks)
	}
}

// Review of #965 round 3, note A: an operator turning Ask off while an
// advance is due must not let the waiting knocks in with passes of the
// ending epoch. They stay queued and are let in when the advance lands.
func TestAskSpecOffWhileDueAdmitsAfterTheAdvance(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st, func(o *Options) { o.Ask.AdvanceBackoff = 10 * time.Millisecond })
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	st.setFail(true)
	if _, _, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true}); err != nil {
		t.Fatal(err)
	}
	_, knc := f.knock(t, "family", "Mikko", knockAddrA)
	nextKnock(t, knc)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "family", Cameras: true, AttachSecret: "s3cret", Ask: AskState{AskToJoin: false}}); err != nil {
		t.Fatal(err)
	}
	select {
	case rec := <-knc.ch:
		t.Fatalf("a knock was answered while the advance was due: %x", rec)
	case <-time.After(100 * time.Millisecond):
	}
	st.setFail(false)
	k := knockUntil(t, knc, wire.RoomKnockAdmitted)
	st.mu.Lock()
	epoch := st.epoch
	st.mu.Unlock()
	if _, ok := VerifyPass(f.tokens.PassKey(), "family", epoch, k.Pass); !ok {
		t.Fatal("the knock was let in with a pass of the ended epoch")
	}
}

// Note B: when the store says the room was occupied after all, the local
// heartbeat is stamped too, so the next empty-room join does not re-latch
// the advance and ask the store again at once.
func TestAskOccupiedAnswerStampsTheLocalHeartbeat(t *testing.T) {
	st := &fakeAskStore{}
	f, clk := staticAskFixture(t, st)
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	keeper.Leave()
	clk.add(f.reg.EmptyAfter() + time.Second)
	// Another home's heartbeat says it was occupied a moment ago.
	recent := clk.Now()
	st.mu.Lock()
	st.lastOccup = &recent
	st.mu.Unlock()
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("code only: %v", err)
	}
	if _, err := f.reg.CheckJoinWith("family", JoinCreds{}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("code only: %v", err)
	}
	st.mu.Lock()
	calls := st.calls
	st.mu.Unlock()
	if calls != 1 {
		t.Fatalf("the store was asked %d times, want once", calls)
	}
}
