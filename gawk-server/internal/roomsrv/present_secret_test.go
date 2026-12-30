package roomsrv

import (
	"errors"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// PresentSecret (docs/44 §4.8): a join's attach secret, from inside the room.

func present(p *Participant, secret string) {
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandPresentSecret, Secret: secret})
}

func wantRejected(t *testing.T, c *fakeConn, reason uint8) {
	t.Helper()
	e := c.nextEvent(t, wire.RoomEventCommandRejected)
	if e.Command != wire.RoomCommandPresentSecret || e.Reason != reason {
		t.Fatalf("rejected: %+v, want reason %d", e, reason)
	}
}

func gatedRoom(t *testing.T, mutate func(*Options)) *fixture {
	t.Helper()
	f := newFixture(t, mutate)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "TuhisRoom", AttachSecret: "key"}); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestPresentSecretGrantsAttachWithoutARejoin(t *testing.T) {
	f := gatedRoom(t, nil)
	p, c, st := f.joinCaps(t, "TuhisRoom", "tuhis", 0, Grants{})
	if st.Flags&wire.RoomStateFlagAttachOK != 0 {
		t.Fatal("the room should withhold the attach grant")
	}
	watcher, wc, _ := f.joinCaps(t, "TuhisRoom", "other", 0, Grants{})
	c.nextEvent(t, wire.RoomEventParticipantJoined)

	f.bc.set("ABCDEF", BroadcastState{Live: true})
	attach := wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "ABCDEF", ResumeToken: f.tokens.MintResume("ABCDEF"), Label: "tuhis"}

	// A wrong one changes nothing and keeps the session.
	present(p, "nope")
	wantRejected(t, c, wire.RoomRejectBadProof)
	p.HandleCommand(attach)
	if e := c.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectForbidden {
		t.Fatalf("attach after a wrong secret: %+v", e)
	}

	present(p, "key")
	st = c.nextState(t)
	if st.Flags&wire.RoomStateFlagAttachOK == 0 || st.YourID != p.ID() || len(st.Participants) != 2 {
		t.Fatalf("state after the right secret: %+v", st)
	}
	if !p.grants.Keeper {
		t.Error("the secret makes a keeper, as on a join")
	}
	p.HandleCommand(attach)
	c.nextEvent(t, wire.RoomEventAttachmentAdded)
	// Nobody else's grants moved, and they were told nothing of it.
	if e := wc.nextEvent(t, wire.RoomEventAttachmentAdded); e.Attachment.BroadcastID != "ABCDEF" {
		t.Fatalf("watcher: %+v", e)
	}
	if watcher.grants.AttachOK {
		t.Error("another participant was granted attach")
	}
}

func TestPresentSecretLimitsGuesses(t *testing.T) {
	f := gatedRoom(t, nil)
	p, c, _ := f.joinCaps(t, "TuhisRoom", "tuhis", 0, Grants{})
	for range maxSecretTries {
		present(p, "nope")
		wantRejected(t, c, wire.RoomRejectBadProof)
	}
	// Not even the right one: the limit must not be an oracle.
	present(p, "key")
	wantRejected(t, c, wire.RoomRejectLimit)
	if p.grants.AttachOK {
		t.Fatal("granted past the limit")
	}
	if _, closed := c.closeCode(); closed {
		t.Fatal("the limit ended the session")
	}
}

func TestPresentSecretResolvesPerTryAndFailsClosed(t *testing.T) {
	secret, fail := "v1", true
	f := gatedRoom(t, func(o *Options) {
		storeHooks(o).attachSecret = func(string) (string, bool, error) {
			if fail {
				return "", true, errors.New("secret get: connection refused")
			}
			return secret, true, nil
		}
	})
	p, c, _ := f.joinCaps(t, "TuhisRoom", "tuhis", 0, Grants{})
	// Unreadable is not wrong: it costs no try.
	for range maxSecretTries + 1 {
		present(p, "v1")
		wantRejected(t, c, wire.RoomRejectUnavailable)
	}
	fail, secret = false, "v2"
	present(p, "v1")
	wantRejected(t, c, wire.RoomRejectBadProof)
	present(p, "key") // the inline one, which the resolved one replaces
	wantRejected(t, c, wire.RoomRejectBadProof)
	present(p, "v2")
	if st := c.nextState(t); st.Flags&wire.RoomStateFlagAttachOK == 0 {
		t.Fatalf("rotated secret: %+v", st)
	}
}

func TestPresentSecretWhereNoneIsNeeded(t *testing.T) {
	f := newFixture(t, nil)
	res := f.mint(t, "ABCDEF")
	p, c, _ := f.joinCaps(t, res.Code, "tuhis", 0, Grants{AttachOK: true})
	present(p, "anything")
	if st := c.nextState(t); st.Flags&wire.RoomStateFlagAttachOK == 0 {
		t.Fatalf("a dynamic room: %+v", st)
	}
	if p.grants.Creator || p.grants.Keeper {
		t.Error("a secret a dynamic room has not made someone its keeper")
	}

	// The operator took the secret away while we were here.
	if err := f.reg.UpsertStatic(StaticRoom{Code: "open"}); err != nil {
		t.Fatal(err)
	}
	q, qc, _ := f.joinCaps(t, "open", "tuhis", 0, Grants{})
	present(q, "old")
	if st := qc.nextState(t); st.Flags&wire.RoomStateFlagAttachOK == 0 {
		t.Fatalf("a static room without a secret: %+v", st)
	}
	if q.grants.Keeper {
		t.Error("a room without a secret has no keepers")
	}
}

// In a room that asks, the secret is what a keeper has (docs/100 D26).
func TestPresentSecretMakesAKeeper(t *testing.T) {
	f := newFixture(t, askOpts)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "family", Cameras: true, AttachSecret: "s3cret"}); err != nil {
		t.Fatal(err)
	}
	p, c, _ := f.joinCaps(t, "family", "tuhis", askCaps, Grants{})
	if e := c.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags&wire.RoomAskFlagKeeper != 0 {
		t.Fatalf("before: %+v", e)
	}
	present(p, "s3cret")
	c.nextState(t)
	if e := c.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags&wire.RoomAskFlagKeeper == 0 {
		t.Fatalf("after: %+v", e)
	}
}

// The desktop app sharing as this person may attach once they may.
func TestPresentSecretReachesTheDesktopCompanion(t *testing.T) {
	f := newFixture(t, askOpts)
	if err := f.reg.UpsertStatic(StaticRoom{Code: "family", Cameras: true, AttachSecret: "s3cret"}); err != nil {
		t.Fatal(err)
	}
	p, c, _ := f.joinCaps(t, "family", "tuhis", askCaps, Grants{})
	ticket, _ := handoffFor(t, p, c)
	comp, cc, err := f.companion(t, "family", JoinCreds{ShareTicket: hexOf(ticket)})
	if err != nil {
		t.Fatal(err)
	}
	if st := state(t, cc); st.Flags&wire.RoomStateFlagAttachOK != 0 {
		t.Fatalf("companion before: %+v", st)
	}
	present(comp, "s3cret")
	wantRejected(t, cc, wire.RoomRejectForbidden) // the owner's to present
	present(p, "s3cret")
	if st := state(t, cc); st.Flags&wire.RoomStateFlagAttachOK == 0 {
		t.Fatalf("companion after: %+v", st)
	}
}
