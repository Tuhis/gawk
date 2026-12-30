package roomsrv

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A companion's reconnect replaces a session that has not noticed it is
// gone. The replaced session must stay a companion until its stream closes:
// stripped of its binding it was an ordinary participant session carrying
// its OWNER's ID, so a command still in flight on the old stream acted as
// the owner (a rename, a voice ticket, a second screen).
func TestSupersededCompanionStaysACompanion(t *testing.T) {
	s := newShareFixture(t, nil)
	old, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	state(t, cc)
	key := evt(t, cc, wire.RoomEventCompanionKey).CompanionKey
	if _, _, err := s.companion(t, s.res.Code, JoinCreds{CompanionKey: hexOf(key)}); err != nil {
		t.Fatalf("reconnect on the key: %v", err)
	}

	old.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetNickname, Nickname: "Mallory"})
	// A marker the room does announce; whatever the others were told before
	// it is what the replaced session managed to do.
	s.owner.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetNickname, Nickname: "Aino again"})

	for {
		switch e := evt(t, s.xc, wire.RoomEventParticipantUpdated); e.Participant.Nickname {
		case "Mallory":
			t.Fatal("the replaced companion session renamed its owner")
		case "Aino again":
			return
		}
	}
}
