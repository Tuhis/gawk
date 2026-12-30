package roomsrv

import (
	"crypto/rand"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A claim that matches no companion yet waits for one (docs/100 D23), keyed
// by whatever 32 bytes the participant sent. A person has one desktop app
// (D21), so they have one claim waiting: without that bound, a participant
// looping ClaimShare with random keys grew the home pod's memory without end.
func TestWaitingClaimsAreBoundedPerParticipant(t *testing.T) {
	s := newShareFixture(t, nil)
	for range 200 {
		key := make([]byte, wire.ShareClaimKeySize)
		if _, err := rand.Read(key); err != nil {
			t.Fatal(err)
		}
		s.owner.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandClaimShare, ClaimKey: key})
	}
	rm := s.owner.room
	s.reg.mu.Lock()
	n := len(rm.claims)
	s.reg.mu.Unlock()
	if n > 1 {
		t.Fatalf("%d claims wait for one participant, want at most 1", n)
	}
}
