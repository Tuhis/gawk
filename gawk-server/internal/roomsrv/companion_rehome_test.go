package roomsrv

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A room that moved did not end, for its desktop companions either (docs/100
// AJ10: a companion key reconnects after 4002 and after a re-homing). 4007
// is terminal: the desktop engine stops sharing and never redials, so the
// new home's wait for the owner's claim would never be used.
func TestRehomeClosesACompanionSoItReconnects(t *testing.T) {
	s := newShareFixture(t, nil)
	_, cc, err := s.companion(t, s.res.Code, JoinCreds{ShareTicket: hexOf(s.ticket)})
	if err != nil {
		t.Fatal(err)
	}
	state(t, cc)

	s.reg.Rehome(s.owner.room.code)

	if code := waitClosed(t, cc); code != wire.CloseCodeServerDraining {
		t.Fatalf("companion closed with %d, want the non-terminal %d", code, wire.CloseCodeServerDraining)
	}
	if code := waitClosed(t, s.oc); code != wire.CloseCodeServerDraining {
		t.Fatalf("owner closed with %d, want %d", code, wire.CloseCodeServerDraining)
	}
}
