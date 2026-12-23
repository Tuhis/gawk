package roomsrv

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R97 AJ10 (docs/100 §5.11, D18–D24): the desktop share as a companion of
// the participant who clicked.

// evt reads records until an event of kind, skipping states.
func evt(t *testing.T, c *fakeConn, kind uint8) wire.RoomEvent {
	t.Helper()
	for {
		if e, ok := c.next(t).(wire.RoomEvent); ok && e.Kind == kind {
			return e
		}
	}
}

// state reads records until a RoomState, skipping events.
func state(t *testing.T, c *fakeConn) wire.RoomState {
	t.Helper()
	for {
		if s, ok := c.next(t).(wire.RoomState); ok {
			return s
		}
	}
}

// handoff asks for a share ticket as p and returns it with the claim key.
func handoffFor(t *testing.T, p *Participant, c *fakeConn) (ticket, claim []byte) {
	t.Helper()
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandShareHandoff})
	e := evt(t, c, wire.RoomEventShareHandoff)
	return append([]byte{}, e.ShareTicket...), append([]byte{}, e.ShareClaimKey...)
}

// companion joins with a ticket or a key, as the transport does.
func (f *fixture) companion(t *testing.T, code string, creds JoinCreds) (*Participant, *fakeConn, error) {
	t.Helper()
	g, err := f.reg.CheckJoinWith(code, creds)
	if err != nil {
		return nil, nil, err
	}
	c := newFakeConn()
	p, err := f.reg.JoinCompanion(code, g, c)
	if err != nil {
		return nil, nil, err
	}
	t.Cleanup(p.Leave)
	return p, c, nil
}

type shareFixture struct {
	*fixture
	res           MintResult
	owner         *Participant
	oc            *fakeConn
	other         *Participant
	xc            *fakeConn
	ticket, claim []byte
}

func newShareFixture(t *testing.T, mutate func(*Options)) *shareFixture {
	t.Helper()
	f := newFixture(t, func(o *Options) {
		askOpts(o)
		if mutate != nil {
			mutate(o)
		}
	})
	res := f.mintCall(t, callAddrA)
	owner, oc, _ := f.creatorJoin(t, res, askCaps)
	other, xc, err := f.joinAs(t, res.Code, "Kimmo", askCaps, JoinCreds{})
	if err != nil {
		t.Fatal(err)
	}
	state(t, xc)
	owner.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetNickname, Nickname: "Aino"})
	ticket, claim := handoffFor(t, owner, oc)
	return &shareFixture{fixture: f, res: res, owner: owner, oc: oc, other: other, xc: xc, ticket: ticket, claim: claim}
}

func (s *shareFixture) attachAs(t *testing.T, p *Participant, id, label string) {
	t.Helper()
	s.bc.set(id, BroadcastState{Live: true})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: id, ResumeToken: s.tokens.MintResume(id), Label: label})
}

// The companion is no participant: nobody is told it came, its state names
// its owner, its key comes first, and its attachment is the owner's under
// the owner's name, whatever the desktop app called it.
func TestCompanionSharesAsItsOwner(t *testing.T) {
	s := newShareFixture(t, nil)
	if len(s.ticket) == 0 || len(s.claim) != wire.ShareClaimKeySize {
		t.Fatalf("handoff: ticket %d bytes, claim %d", len(s.ticket), len(s.claim))
	}
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatalf("companion: %v", err)
	}
	st := state(t, cc)
	if st.YourID != s.owner.ID() || st.Caps&(wire.RoomCapAsk|wire.RoomCapCamera|wire.RoomCapVoice) != 0 {
		t.Fatalf("companion state: yourID %d (owner %d), caps 0x%02x", st.YourID, s.owner.ID(), st.Caps)
	}
	if e := evt(t, cc, wire.RoomEventCompanionKey); len(e.CompanionKey) != wire.CompanionKeySize {
		t.Fatalf("companion key = %x", e.CompanionKey)
	}
	if info, _ := s.reg.Lookup(s.res.Code); info.Participants != 2 {
		t.Fatalf("participants = %d: the companion counts", info.Participants)
	}
	s.attachAs(t, comp, "DESKTP", "My PC")
	e := evt(t, s.xc, wire.RoomEventAttachmentAdded)
	if e.Attachment.Label != "Aino" {
		t.Fatalf("label = %q, want the owner's nickname", e.Attachment.Label)
	}
	roster := evt(t, s.xc, wire.RoomEventCameraRosterUpdated)
	if len(roster.StreamOwners) != 1 || roster.StreamOwners[0].ParticipantID != s.owner.ID() {
		t.Fatalf("stream owners = %+v", roster.StreamOwners)
	}
	if e := evt(t, s.xc, wire.RoomEventParticipantUpdated); e.Participant.ID != s.owner.ID() || e.Participant.Flags&wire.RoomParticipantFlagStreaming == 0 {
		t.Fatalf("the owner is not shown streaming: %+v", e.Participant)
	}
	// It does nothing a participant does.
	comp.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandVoiceJoin})
	if r := evt(t, cc, wire.RoomEventCommandRejected); r.Reason != wire.RoomRejectForbidden {
		t.Fatalf("a companion's VoiceJoin = %+v", r)
	}
}

// A ticket is single use and bound: replayed, from another room, tampered,
// expired or for someone who left is 403 before anything is built.
func TestShareTicketRefusals(t *testing.T) {
	clk := &fakeClock{now: time.Now()}
	s := newShareFixture(t, func(o *Options) { o.Now = clk.Now })
	if _, _, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a replayed ticket = %v", err)
	}
	t2, _ := handoffFor(t, s.owner, s.oc)
	other := s.mintCall(t, callAddrB)
	if _, err := s.reg.CheckJoinWith(other.Code, JoinCreds{ShareTicket: hexOf(t2)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("another room's ticket = %v", err)
	}
	bad := append([]byte{}, t2...)
	bad[len(bad)-1] ^= 1
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{ShareTicket: hexOf(bad)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a tampered ticket = %v", err)
	}
	clk.add(ShareTicketTTL + time.Second)
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{ShareTicket: hexOf(t2)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("an expired ticket = %v", err)
	}
	t3, _ := handoffFor(t, s.other, s.xc)
	s.other.Leave()
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{ShareTicket: hexOf(t3)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("the ticket of someone who left = %v", err)
	}
}

// The companion passes the Ask to join gate on its ticket alone.
func TestCompanionPassesTheAskGate(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	owner, oc, _ := f.creatorJoin(t, res, askCaps)
	ticket, _ := handoffFor(t, owner, oc)
	if _, _, err := f.companion(t, res.Code, JoinCreds{ShareTicket: hexOf(ticket)}); err != nil {
		t.Fatalf("a companion in a call that asks: %v", err)
	}
}

// A room without cameras has no desktop share.
func TestShareHandoffNeedsCameras(t *testing.T) {
	f := newFixture(t, nil)
	res := f.mint(t, "ABCDEF")
	p, c := f.join(t, res.Code, "a", Grants{Creator: true, AttachOK: true}, nil)
	state(t, c)
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandShareHandoff})
	if e := evt(t, c, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectUnsupported {
		t.Fatalf("handoff without cameras = %+v", e)
	}
}

// The companion's key reconnects while the share stands, and is refused
// once it ended.
func TestCompanionKeyReconnects(t *testing.T) {
	s := newShareFixture(t, nil)
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	state(t, cc)
	key := evt(t, cc, wire.RoomEventCompanionKey).CompanionKey
	comp.Leave()
	comp2, cc2, err := s.companion(t, s.res.Code, JoinCreds{CompanionKey: hexOf(key)})
	if err != nil {
		t.Fatalf("reconnect on the key: %v", err)
	}
	if st := state(t, cc2); st.YourID != s.owner.ID() {
		t.Fatalf("reconnected yourID = %d", st.YourID)
	}
	s.attachAs(t, comp2, "DESKTP", "")
	s.attachAs(t, s.owner, "BRWSRA", "")
	evt(t, cc2, wire.RoomEventShareEnded)
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{CompanionKey: hexOf(key)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("an ended share's key = %v", err)
	}
	bad := append([]byte{}, key...)
	bad[15] ^= 1
	if _, err := s.reg.CheckJoinWith(s.res.Code, JoinCreds{CompanionKey: hexOf(bad)}); !errors.Is(err, ErrForbidden) {
		t.Fatalf("a forged key = %v", err)
	}
}

// One screen per person (D21), both ways.
func TestOneScreenPerPerson(t *testing.T) {
	s := newShareFixture(t, nil)
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	// The browser shares first; the desktop app's share replaces it.
	s.attachAs(t, s.owner, "BRWSRA", "")
	s.attachAs(t, comp, "DESKTP", "")
	if e := evt(t, s.oc, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedToDesktop {
		t.Fatalf("the owner is told %+v", e)
	}
	if got := s.reg.Attachments(s.res.Code); len(got) != 1 || got[0].BroadcastID != "DESKTP" {
		t.Fatalf("attachments = %+v", got)
	}
	// Then the browser shares again: the desktop app's share ends.
	s.attachAs(t, s.owner, "BRWSR2", "")
	if e := evt(t, cc, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedBrowser {
		t.Fatalf("the companion is told %+v", e)
	}
	if code := waitClosed(t, cc); code != wire.CloseCodeRoomShareEnded {
		t.Fatalf("companion close = %d, want 4022", code)
	}
	if got := s.reg.Attachments(s.res.Code); len(got) != 1 || got[0].BroadcastID != "BRWSR2" {
		t.Fatalf("attachments = %+v", got)
	}
}

// Stop sharing from the call (D22): the owner's Detach of the companion's
// broadcast ends the companion.
func TestOwnerStopsTheDesktopShare(t *testing.T) {
	s := newShareFixture(t, nil)
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.attachAs(t, comp, "DESKTP", "")
	s.owner.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandDetach, BroadcastID: "DESKTP"})
	if e := evt(t, cc, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedStopped {
		t.Fatalf("the companion is told %+v", e)
	}
}

// D23: a claim inside the grace rebinds; without one the share ends.
func TestCompanionClaim(t *testing.T) {
	s := newShareFixture(t, nil)
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	state(t, cc)
	s.attachAs(t, comp, "DESKTP", "")
	s.owner.Leave()
	back, bc, err := s.joinAs(t, s.res.Code, "Aino", askCaps, JoinCreds{CreatorToken: hexOf(s.res.CreatorToken)})
	if err != nil {
		t.Fatal(err)
	}
	state(t, bc)
	back.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandClaimShare, ClaimKey: s.claim})
	for {
		if st := state(t, cc); st.YourID == back.ID() {
			break
		}
	}
	got := s.reg.Attachments(s.res.Code)
	if len(got) != 1 {
		t.Fatalf("attachments after the claim = %+v", got)
	}
}

func TestCompanionEndsWithoutAClaim(t *testing.T) {
	timers := make(chan func(), 4)
	s := newShareFixture(t, func(o *Options) {
		o.AfterFunc = func(d time.Duration, fn func()) *time.Timer {
			if d == ShareClaimGrace {
				timers <- fn
				return time.NewTimer(time.Hour)
			}
			return time.AfterFunc(d, fn)
		}
	})
	_, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.owner.Leave()
	(<-timers)()
	if e := evt(t, cc, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedLeft {
		t.Fatalf("the companion is told %+v", e)
	}
}

// D24: Remove ends the companion; a second handoff replaces the first.
func TestCompanionRemovedAndReplaced(t *testing.T) {
	f := newFixture(t, askOpts)
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	_, pass := askAfterState(t, cc)
	guest, gc, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatal(err)
	}
	t1, _ := handoffFor(t, guest, gc)
	_, c1, err := f.companion(t, res.Code, JoinCreds{ShareTicket: hexOf(t1)})
	if err != nil {
		t.Fatal(err)
	}
	t2, _ := handoffFor(t, guest, gc)
	_, c2, err := f.companion(t, res.Code, JoinCreds{ShareTicket: hexOf(t2)})
	if err != nil {
		t.Fatal(err)
	}
	if e := evt(t, c1, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedReplaced {
		t.Fatalf("the first companion is told %+v", e)
	}
	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: guest.ID()})
	if e := evt(t, c2, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedRemoved {
		t.Fatalf("the second companion is told %+v", e)
	}
	_ = context.Background
}

// attachmentWrites records what AttachmentsChanged was told, as the
// cluster store writes it to the CR's status.attachments.
type attachmentWrites struct {
	mu   sync.Mutex
	last []rooms.Attachment
	n    int
}

func (w *attachmentWrites) hook(o *Options) {
	storeHooks(o).attachments = func(_ string, list []rooms.Attachment) {
		w.mu.Lock()
		w.last, w.n = list, w.n+1
		w.mu.Unlock()
	}
}

func (w *attachmentWrites) waitFor(t *testing.T, ok func([]rooms.Attachment) bool, what string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		w.mu.Lock()
		last, n := w.last, w.n
		w.mu.Unlock()
		if n > 0 && ok(last) {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: the CR's attachments were last told %+v", what, last)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func noAttachment(id string) func([]rooms.Attachment) bool {
	return func(l []rooms.Attachment) bool {
		for _, a := range l {
			if a.BroadcastID == id {
				return false
			}
		}
		return true
	}
}

// Review of #965: a share that ends when its claim grace runs out detaches
// its tile, and the CR must be told, or a re-homed room brings it back.
func TestCompanionGraceEndUpdatesTheCRAttachments(t *testing.T) {
	timers := make(chan func(), 4)
	w := &attachmentWrites{}
	s := newShareFixture(t, func(o *Options) {
		w.hook(o)
		o.AfterFunc = func(d time.Duration, fn func()) *time.Timer {
			if d == ShareClaimGrace {
				timers <- fn
				return time.NewTimer(time.Hour)
			}
			return time.AfterFunc(d, fn)
		}
	})
	comp, _, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.attachAs(t, comp, "DESKTP", "")
	w.waitFor(t, func(l []rooms.Attachment) bool { return !noAttachment("DESKTP")(l) }, "after the attach")
	s.owner.Leave()
	(<-timers)()
	w.waitFor(t, noAttachment("DESKTP"), "after the claim grace")
}

// The same for a second "Share from the desktop app" replacing the first.
func TestCompanionReplaceUpdatesTheCRAttachments(t *testing.T) {
	w := &attachmentWrites{}
	s := newShareFixture(t, w.hook)
	comp, _, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.attachAs(t, comp, "DESKTP", "")
	w.waitFor(t, func(l []rooms.Attachment) bool { return !noAttachment("DESKTP")(l) }, "after the attach")
	t2, _ := handoffFor(t, s.owner, s.oc)
	if _, _, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(t2)}); err != nil {
		t.Fatal(err)
	}
	w.waitFor(t, noAttachment("DESKTP"), "after the replace")
}
