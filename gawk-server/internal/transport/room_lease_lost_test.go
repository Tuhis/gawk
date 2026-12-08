package transport

import (
	"context"
	"sync"
	"testing"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

type nopRoomConn struct{}

func (nopRoomConn) Write(context.Context, []byte) error { return nil }
func (nopRoomConn) Close(uint32, string)                {}

// leavingSession is a control session whose handler returns the moment it is
// closed, which is the order a loopback close can produce: the handler's
// deferred Leave runs before the lease-loss dispatch gets any further.
type leavingSession struct{ p *roomsrv.Participant }

func (l leavingSession) CloseWithError(webtransport.SessionErrorCode, string) error {
	l.p.Leave()
	return nil
}

// docs/51 D9: a room that moved tells the bus so on every departure
// (participant_left{reason: home_moved}); nobody left. The move has to be
// recorded before the sessions are closed, or a session whose handler wins
// the race reports an ordinary departure, to the bus and to the room.
func TestRoomLeaseLostAnnouncesTheMoveBeforeClosingSessions(t *testing.T) {
	var (
		mu      sync.Mutex
		reasons []string
	)
	srv, _, _, reg := newRoomOutcomeServer(t, config.Config{}, true, func(o *roomsrv.Options) {
		o.OnEvent = func(ev eventbus.Event) {
			if d, ok := ev.Data.(events.RoomParticipantLeftData); ok {
				mu.Lock()
				reasons = append(reasons, d.Reason)
				mu.Unlock()
			}
		}
	})
	if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
		t.Fatal(err)
	}
	p, err := reg.Join("tuhisroom", wire.RoomHello{Protocol: 1, Nickname: "tuhis"}, roomsrv.Grants{}, nil, nopRoomConn{})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.trackRoomSession("tuhisroom", leavingSession{p})()

	srv.HandleRoomLeaseLost("tuhisroom")

	mu.Lock()
	defer mu.Unlock()
	if len(reasons) != 1 || reasons[0] != events.ParticipantLeftHomeMoved {
		t.Fatalf("participant_left reasons = %q, want one %q", reasons, events.ParticipantLeftHomeMoved)
	}
}
