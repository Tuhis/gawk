package roomsrv

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// One screen per person, the newest wins, both ways (docs/100 D21): the
// share a swap replaces frees the slot the new one takes, so a room at its
// broadcast limit does not refuse it.
func TestASwapInAFullRoomIsNotRefused(t *testing.T) {
	full := func(o *Options) { o.MaxBroadcasts = 1 }
	attached := func(t *testing.T, s *shareFixture, want string) {
		t.Helper()
		got := s.reg.Attachments(s.res.Code)
		if len(got) != 1 || got[0].BroadcastID != want {
			t.Fatalf("attachments = %+v, want only %s", got, want)
		}
	}

	s := newShareFixture(t, full)
	s.attachAs(t, s.owner, "BRWSER", "x")
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.attachAs(t, comp, "DESKTP", "pc")
	attached(t, s, "DESKTP")
	if e := evt(t, s.oc, wire.RoomEventShareEnded); e.Reason != wire.RoomShareEndedToDesktop {
		t.Errorf("the browser was told reason %d", e.Reason)
	}
	// And back: the browser's new share ends the desktop app's.
	s.attachAs(t, s.owner, "BRWSE2", "x")
	attached(t, s, "BRWSE2")
	if code := waitClosed(t, cc); code != wire.CloseCodeRoomShareEnded {
		t.Errorf("the desktop app closed with %d", code)
	}
}

// Someone else's share frees nothing: the limit still holds, and a refused
// attach leaves the shares as they were.
func TestAFullRoomStillRefusesASecondPerson(t *testing.T) {
	s := newShareFixture(t, func(o *Options) { o.MaxBroadcasts = 1 })
	s.attachAs(t, s.other, "KMMKM2", "k")
	comp, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	s.attachAs(t, comp, "DESKTP", "pc")
	if e := evt(t, cc, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectLimit {
		t.Fatalf("reject reason = %d, want the limit", e.Reason)
	}
	if got := s.reg.Attachments(s.res.Code); len(got) != 1 || got[0].BroadcastID != "KMMKM2" {
		t.Fatalf("attachments = %+v", got)
	}
}
