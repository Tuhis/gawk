package roomsrv

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/netip"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R91 CL9 (docs/95 §5.9): looking at a room without joining it.

// peekOpts makes the coalescing window short enough to wait out in a test.
func peekOpts(o *Options) { o.Peeks.Coalesce = 20 * time.Millisecond }

func (f *fixture) peek(t *testing.T, code string) (*Peeker, *fakeConn) {
	t.Helper()
	c := newFakeConn()
	p, err := f.reg.Peek(code, c)
	if err != nil {
		t.Fatalf("Peek(%s): %v", code, err)
	}
	t.Cleanup(p.Leave)
	return p, c
}

// nextPeek waits for the peeker's next record and requires it to be a
// RoomPeek: a peek session carries no other type.
func nextPeek(t *testing.T, c *fakeConn) wire.RoomPeek {
	t.Helper()
	select {
	case rec := <-c.ch:
		n, err := wire.ParseRoomRecordLength(rec)
		if err != nil || n != len(rec)-2 {
			t.Fatalf("bad record framing: %v", err)
		}
		p, err := wire.ParseRoomPeek(rec[2:])
		if err != nil {
			t.Fatalf("a peeker was sent something that is not a RoomPeek: %v (%x)", err, rec)
		}
		return p
	case <-time.After(5 * time.Second):
		t.Fatal("no RoomPeek within 5s")
	}
	return wire.RoomPeek{}
}

// peekUntil reads RoomPeeks until one satisfies ok.
func peekUntil(t *testing.T, c *fakeConn, ok func(wire.RoomPeek) bool) wire.RoomPeek {
	t.Helper()
	for {
		if p := nextPeek(t, c); ok(p) {
			return p
		}
	}
}

func noPeek(t *testing.T, c *fakeConn, d time.Duration) {
	t.Helper()
	select {
	case rec := <-c.ch:
		t.Fatalf("an unexpected record reached the peeker: %x", rec)
	case <-time.After(d):
	}
}

func waitClosed(t *testing.T, c *fakeConn) uint32 {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if code, closed := c.closeCode(); closed {
			return code
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("the peek was not closed within 5s")
	return 0
}

// A peeker is told what kind of room it is and who is in it, and is told
// again as people come, rename themselves and go.
func TestPeekShowsTheRoomAndFollowsIt(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); voiceOpts(o); peekOpts(o) })
	res := f.mintCall(t, callAddrA)
	f.creatorJoin(t, res, wire.RoomCapCamera|wire.RoomCapVoice)

	_, pc := f.peek(t, res.Display)
	if got := nextPeek(t, pc); got.Ended || got.Caps != wire.RoomCapVoice|wire.RoomCapCamera || got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"creator"}) {
		t.Fatalf("first RoomPeek = %+v", got)
	}

	aino, _ := f.join(t, res.Code, "Aino", Grants{AttachOK: true}, nil)
	if got := nextPeek(t, pc); got.Count != 2 || !reflect.DeepEqual(got.Names, []string{"creator", "Aino"}) {
		t.Fatalf("after a join: %+v", got)
	}
	aino.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetNickname, Nickname: "Aino K"})
	if got := nextPeek(t, pc); got.Count != 2 || !reflect.DeepEqual(got.Names, []string{"creator", "Aino K"}) {
		t.Fatalf("after a rename: %+v", got)
	}
	aino.Leave()
	if got := nextPeek(t, pc); got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"creator"}) {
		t.Fatalf("after a leave: %+v", got)
	}
	// Nothing changed, nothing is sent: a detached stream is not a peeker's
	// business, and an unchanged record is not repeated.
	noPeek(t, pc, 100*time.Millisecond)
}

// A room without cameras or voice says so: the app keys the lobby on the
// camera bit, and it is absent here.
func TestPeekOfARoomWithoutCamerasHasNoCameraBit(t *testing.T) {
	f := newFixture(t, peekOpts)
	res := f.mint(t, "ABCDEF")
	_, pc := f.peek(t, res.Code)
	if got := nextPeek(t, pc); got.Caps != 0 || got.Count != 0 || len(got.Names) != 0 {
		t.Fatalf("RoomPeek = %+v", got)
	}
}

// A peeker is not a participant: nobody in the room sees it arrive or go,
// no count includes it, the participant limit ignores it, and the bus hears
// nothing.
func TestPeekerIsNotAParticipant(t *testing.T) {
	bus := &busRecorder{}
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		peekOpts(o)
		o.MaxParticipants = 2
		o.OnEvent = bus.hook
	})
	res := f.mintCall(t, callAddrA)
	creator, cc, st := f.creatorJoin(t, res, wire.RoomCapCamera)
	if len(st.Participants) != 1 {
		t.Fatalf("state = %+v", st)
	}
	before := bus.types()
	// What the join itself queued for the creator has been written by now.
	time.Sleep(50 * time.Millisecond)
	written := func() int {
		cc.mu.Lock()
		defer cc.mu.Unlock()
		return len(cc.records)
	}
	sent := written()

	p1, pc1 := f.peek(t, res.Code)
	_, pc2 := f.peek(t, res.Code)
	nextPeek(t, pc1)
	nextPeek(t, pc2)
	p1.Leave()
	time.Sleep(50 * time.Millisecond)
	if got := written(); got != sent {
		t.Fatalf("the creator was sent %d records because somebody peeked", got-sent)
	}

	// And a fresh snapshot lists one person.
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	var again wire.RoomState
	for {
		if st, ok := cc.next(t).(wire.RoomState); ok {
			again = st
			break
		}
	}
	if len(again.Participants) != 1 || again.Participants[0].ID != creator.ID() {
		t.Fatalf("participants with a peeker in the room: %+v", again.Participants)
	}
	row := f.reg.Stats()[res.Code]
	if row.Participants != 1 || row.Peeks != 1 {
		t.Errorf("/statusz row = %+v, want 1 participant and 1 peek", row)
	}
	if info, _ := f.reg.Lookup(res.Code); info.Participants != 1 {
		t.Errorf("Lookup participants = %d", info.Participants)
	}
	if tot := f.reg.TotalStats(); tot.Participants != 1 {
		t.Errorf("total participants = %d", tot.Participants)
	}
	if admin := f.reg.AdminRooms(); len(admin) != 1 || len(admin[0].Participants) != 1 {
		t.Errorf("admin rooms = %+v", admin)
	}
	if after := bus.types(); !reflect.DeepEqual(after, before) {
		t.Errorf("a peek published bus events: %v, before %v", after, before)
	}
	// The room holds two people; a peeker is neither of them.
	if _, err := f.reg.CheckJoin(res.Code, "", "", false); err != nil {
		t.Fatalf("CheckJoin with one participant and a peeker: %v", err)
	}
	f.join(t, res.Code, "second", Grants{AttachOK: true}, nil)
	if _, err := f.reg.CheckJoin(res.Code, "", "", false); !errors.Is(err, ErrFull) {
		t.Fatalf("CheckJoin of a full room: %v", err)
	}
	// And a full room can still be looked at.
	if err := f.reg.CheckPeek(res.Code); err != nil {
		t.Fatalf("CheckPeek of a full room: %v", err)
	}
}

// Everything a busy room sends its participants (a RoomState with a
// broadcast ID and the room key, attachment events, voice and camera
// tickets and rosters) stays with them: the peeker's stream is RoomPeek
// records only, and none of the room's secrets is in their bytes.
func TestPeekerIsSentNothingButRoomPeeks(t *testing.T) {
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		voiceOpts(o)
		peekOpts(o)
		o.Obfuscate = func(string) string { return "a1b2c3d4e5f6" }
	})
	res := f.mintCall(t, callAddrA)
	creator, cc, _ := f.creatorJoin(t, res, wire.RoomCapCamera|wire.RoomCapVoice)
	_, pc := f.peek(t, res.Code)
	// The first record is read here, so the walk below sees it and the
	// ended one whatever the scheduler does in between.
	first := <-pc.ch

	f.bc.set("ABCDEF", BroadcastState{Live: true, Viewers: 3})
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), Label: "screen"})
	nextEv(t, cc, wire.RoomEventAttachmentAdded)
	tk := startCam(t, creator, cc)
	f.bc.set("CAMAAA", BroadcastState{Live: true})
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "CAMAAA", ResumeToken: f.tokens.MintResume("CAMAAA"), CameraNonce: tk.CameraNonce})
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	nextEv(t, cc, wire.RoomEventCameraViewTicket)
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandVoiceJoin})
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandDetach, BroadcastID: "ABCDEF"})
	nextEv(t, cc, wire.RoomEventAttachmentRemoved)
	f.join(t, res.Code, "Aino", Grants{AttachOK: true}, nil)
	f.reg.EndRoom(res.Code, wire.RoomEndReasonCreator)
	if code := waitClosed(t, pc); code != wire.CloseCodeRoomEnded {
		t.Fatalf("close code = %d", code)
	}

	pc.mu.Lock()
	records := append([][]byte{}, pc.records...)
	pc.mu.Unlock()
	if len(records) < 2 || !bytes.Equal(records[0], first) {
		t.Fatalf("the peeker got %d records: %x", len(records), records)
	}
	secrets := [][]byte{
		[]byte("ABCDEF"), []byte("CAMAAA"), []byte("screen"),
		[]byte(res.Code), []byte(res.Display), []byte(strings.ToUpper(res.Code)),
		res.CreatorToken, {0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6},
		tk.CameraNonce, tk.CameraTicket, []byte(testVoiceURL),
	}
	for _, rec := range records {
		if _, err := wire.ParseRoomPeek(rec[2:]); err != nil {
			t.Fatalf("not a RoomPeek on a peek stream: %v (%x)", err, rec)
		}
		for _, s := range secrets {
			if len(s) > 0 && bytes.Contains(rec, s) {
				t.Fatalf("a RoomPeek carries %q: %x", s, rec)
			}
		}
	}
}

// A peeker does not keep a room alive. The empty grace is armed with one
// looking on, it fires, and the peeker is told the room ended.
func TestPeekDoesNotKeepARoomAlive(t *testing.T) {
	var (
		mu    sync.Mutex
		fns   []func()
		empty []bool
	)
	f := newFixture(t, func(o *Options) {
		callOpts(o)
		peekOpts(o)
		o.AfterFunc = func(_ time.Duration, fn func()) *time.Timer {
			mu.Lock()
			fns = append(fns, fn)
			mu.Unlock()
			return time.NewTimer(time.Hour)
		}
		storeHooks(o).roomEmpty = func(_ string, e bool) {
			mu.Lock()
			empty = append(empty, e)
			mu.Unlock()
		}
	})
	res := f.mintCall(t, callAddrA)
	armed := func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(fns)
	}
	if armed() != 1 {
		t.Fatalf("grace arms after the mint = %d", armed())
	}
	// A peek of the empty room disarms nothing and reports nobody.
	_, pc := f.peek(t, res.Code)
	if got := nextPeek(t, pc); got.Count != 0 {
		t.Fatalf("RoomPeek of an empty call = %+v", got)
	}
	if row := f.reg.Stats()[res.Code]; row.EmptySince == "" {
		t.Fatalf("a peek cleared emptySince: %+v", row)
	}
	// Someone joins and leaves while the peeker stays: the grace is armed
	// again, and the store is told the room is empty.
	p, _, _ := f.creatorJoin(t, res, wire.RoomCapCamera)
	p.Leave()
	if armed() != 2 {
		t.Fatalf("grace arms after the last participant left with a peeker looking = %d, want 2", armed())
	}
	mu.Lock()
	gotEmpty := append([]bool{}, empty...)
	fire := fns[1]
	mu.Unlock()
	if !reflect.DeepEqual(gotEmpty, []bool{false, true}) {
		t.Fatalf("RoomEmpty calls = %v, want [false true]", gotEmpty)
	}
	fire()
	if f.reg.Has(res.Code) {
		t.Fatal("a peeker kept an empty call alive past its grace")
	}
	if got := peekUntil(t, pc, func(p wire.RoomPeek) bool { return p.Ended }); got.Count != 0 {
		t.Fatalf("ended RoomPeek = %+v", got)
	}
	if code := waitClosed(t, pc); code != wire.CloseCodeRoomEnded {
		t.Fatalf("close code = %d, want 4007", code)
	}
	if err := f.reg.CheckPeek(res.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("CheckPeek of an ended room: %v", err)
	}
}

// A room that is only moving to another home closes its peeks with the
// non-terminal 4002 and no ended record: the room is not over.
func TestPeekOfARehomedRoomIsToldToLookAgain(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); peekOpts(o) })
	res := f.mintCall(t, callAddrA)
	_, pc := f.peek(t, res.Code)
	nextPeek(t, pc)
	f.reg.ReleaseHome(res.Code)
	f.reg.EndRoom(res.Code, wire.RoomEndReasonOperator)
	if code := waitClosed(t, pc); code != wire.CloseCodeServerDraining {
		t.Fatalf("close code = %d, want 4002", code)
	}
	noPeek(t, pc, 50*time.Millisecond)
}

// An unknown code is ErrNotFound, exactly as the join gate answers it, and
// so is a code that cannot be a room's.
func TestPeekOfAnUnknownRoom(t *testing.T) {
	f := newFixture(t, nil)
	for _, code := range []string{"ZZZZZZ", "", "no such room!", strings.Repeat("a", 80)} {
		if err := f.reg.CheckPeek(code); !errors.Is(err, ErrNotFound) {
			t.Errorf("CheckPeek(%q) = %v", code, err)
		}
		if _, err := f.reg.CheckJoin(code, "", "", false); !errors.Is(err, ErrNotFound) {
			t.Errorf("CheckJoin(%q) = %v", code, err)
		}
		if _, err := f.reg.Peek(code, newFakeConn()); !errors.Is(err, ErrNotFound) {
			t.Errorf("Peek(%q) = %v", code, err)
		}
	}
}

// -room-max-peeks bounds one room's peeks, before and after the upgrade,
// and a peek that ends gives its slot back. Another room is unaffected.
func TestPeekPerRoomCap(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.Peeks.MaxPerRoom = 2 })
	res := f.mintCall(t, callAddrA)
	other := f.mintCall(t, callAddrB)
	first, _ := f.peek(t, res.Code)
	f.peek(t, res.Code)
	if err := f.reg.CheckPeek(res.Code); !errors.Is(err, ErrPeekLimit) {
		t.Fatalf("CheckPeek at the cap: %v", err)
	}
	if _, err := f.reg.Peek(res.Code, newFakeConn()); !errors.Is(err, ErrPeekLimit) {
		t.Fatalf("Peek at the cap: %v", err)
	}
	if err := f.reg.CheckPeek(other.Code); err != nil {
		t.Fatalf("another room's peek: %v", err)
	}
	first.Leave()
	first.Leave() // idempotent
	if err := f.reg.CheckPeek(res.Code); err != nil {
		t.Fatalf("CheckPeek after a peek ended: %v", err)
	}
	if row := f.reg.Stats()[res.Code]; row.Peeks != 1 {
		t.Fatalf("peeks = %d", row.Peeks)
	}
}

// -room-max-peeks-per-ip bounds one address's peeks on this pod; the zero
// address (an exempt source) is never counted, and 0 is unlimited.
func TestPeekPerAddressCap(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Peeks.MaxPerIP = 2 })
	rel1, err := f.reg.AcquirePeekAddr(callAddrA)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.reg.AcquirePeekAddr(callAddrA); err != nil {
		t.Fatal(err)
	}
	if _, err := f.reg.AcquirePeekAddr(callAddrA); !errors.Is(err, ErrPeekLimit) {
		t.Fatalf("third peek from one address: %v", err)
	}
	if _, err := f.reg.AcquirePeekAddr(callAddrB); err != nil {
		t.Fatalf("another address: %v", err)
	}
	for i := 0; i < 10; i++ {
		if _, err := f.reg.AcquirePeekAddr(netip.Addr{}); err != nil {
			t.Fatalf("an exempt source was counted: %v", err)
		}
	}
	rel1()
	rel1() // idempotent: one release frees one slot
	if _, err := f.reg.AcquirePeekAddr(callAddrA); err != nil {
		t.Fatalf("after a release: %v", err)
	}
	if _, err := f.reg.AcquirePeekAddr(callAddrA); !errors.Is(err, ErrPeekLimit) {
		t.Fatalf("a double release freed two slots: %v", err)
	}
	unlimited := newFixture(t, nil)
	for i := 0; i < 100; i++ {
		if _, err := unlimited.reg.AcquirePeekAddr(callAddrA); err != nil {
			t.Fatalf("MaxPerIP 0 refused peek %d: %v", i, err)
		}
	}
}

// A burst of joins is one record, and a large room is told by count with a
// bounded list of names in participant ID order.
func TestPeekCoalescesAndBoundsTheNames(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.Peeks.Coalesce = 300 * time.Millisecond })
	res := f.mintCall(t, callAddrA)
	_, pc := f.peek(t, res.Code)
	if got := nextPeek(t, pc); got.Count != 0 {
		t.Fatalf("first RoomPeek = %+v", got)
	}
	var want []string
	for i := 0; i < 30; i++ {
		nick := fmt.Sprintf("p%02d", i)
		f.join(t, res.Code, nick, Grants{AttachOK: true}, nil)
		if i < wire.MaxRoomPeekNames {
			want = append(want, nick)
		}
	}
	got := nextPeek(t, pc)
	if got.Count != 30 || !reflect.DeepEqual(got.Names, want) {
		t.Fatalf("after 30 joins in one window: %+v", got)
	}
	noPeek(t, pc, 400*time.Millisecond)
}

// A peek ends at its age, with a close that is not the room's end.
func TestPeekExpires(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); o.Peeks.MaxAge = 30 * time.Millisecond })
	res := f.mintCall(t, callAddrA)
	p, pc := f.peek(t, res.Code)
	nextPeek(t, pc)
	if code := waitClosed(t, pc); code != PeekCloseExpired {
		t.Fatalf("close code = %d, want %d", code, PeekCloseExpired)
	}
	select {
	case <-p.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("an expired peek is not done")
	}
	if row := f.reg.Stats()[res.Code]; row.Peeks != 0 || !f.reg.Has(res.Code) {
		t.Fatalf("after expiry: %+v", row)
	}
}

// A peeker that cannot be written to is dropped, and the room goes on.
func TestPeekWriteFailureEndsThePeek(t *testing.T) {
	f := newFixture(t, func(o *Options) { callOpts(o); peekOpts(o) })
	res := f.mintCall(t, callAddrA)
	c := &failingConn{fakeConn: newFakeConn()}
	p, err := f.reg.Peek(res.Code, c)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-p.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("a peek whose write failed is still open")
	}
	if row := f.reg.Stats()[res.Code]; row.Peeks != 0 {
		t.Fatalf("peeks = %d", row.Peeks)
	}
}

type failingConn struct{ *fakeConn }

func (failingConn) Write(context.Context, []byte) error { return errors.New("gone") }
