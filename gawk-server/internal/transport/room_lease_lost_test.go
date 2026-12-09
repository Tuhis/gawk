package transport

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// leavingConn is a control session whose handler returns the moment it is
// closed, which is the order a loopback close can produce: the handler's
// deferred Leave runs at once.
type leavingConn struct {
	mu      sync.Mutex
	p       *roomsrv.Participant
	records [][]byte
	code    uint32
	closed  chan struct{}
}

func (c *leavingConn) Write(_ context.Context, rec []byte) error {
	c.mu.Lock()
	c.records = append(c.records, append([]byte(nil), rec...))
	c.mu.Unlock()
	return nil
}

func (c *leavingConn) Close(code uint32, _ string) {
	c.mu.Lock()
	first := c.code == 0
	if first {
		c.code = code
	}
	p := c.p
	c.mu.Unlock()
	if first {
		p.Leave()
		close(c.closed)
	}
}

// A room that moved did not end (docs/51 D9). Losing the home lease closes
// every session of the room with the non-terminal 4002, tells the bus
// participant_left{reason: home_moved} for each, and tells no participant
// the room is ending: RoomEnding is what a client shows as "the room ended",
// and all Chrome acts on.
func TestRoomLeaseLostMovesTheRoomWithoutEndingIt(t *testing.T) {
	var (
		mu      sync.Mutex
		reasons []string
		closed  bool
	)
	srv, _, _, reg := newRoomOutcomeServer(t, config.Config{}, true, func(o *roomsrv.Options) {
		o.OnEvent = func(ev eventbus.Event) {
			mu.Lock()
			defer mu.Unlock()
			switch d := ev.Data.(type) {
			case events.RoomParticipantLeftData:
				reasons = append(reasons, d.Reason)
			case events.RoomClosedData:
				closed = true
			}
		}
	})
	if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
		t.Fatal(err)
	}
	conn := &leavingConn{closed: make(chan struct{})}
	p, err := reg.Join("tuhisroom", wire.RoomHello{Protocol: 1, Nickname: "tuhis"}, roomsrv.Grants{}, nil, conn)
	if err != nil {
		t.Fatal(err)
	}
	conn.mu.Lock()
	conn.p = p
	conn.mu.Unlock()

	srv.HandleRoomLeaseLost("tuhisroom")

	select {
	case <-conn.closed:
	case <-time.After(10 * time.Second):
		t.Fatal("the lease loss did not close the room's session")
	}
	if reg.Has("tuhisroom") {
		t.Error("the lease loss did not drop the local copy")
	}
	conn.mu.Lock()
	defer conn.mu.Unlock()
	if conn.code != wire.CloseCodeServerDraining {
		t.Errorf("session closed with %d, want the non-terminal %d", conn.code, wire.CloseCodeServerDraining)
	}
	for _, rec := range conn.records {
		if e, err := wire.ParseRoomEvent(rec[wire.RoomRecordHeaderSize:]); err == nil && e.Kind == wire.RoomEventRoomEnding {
			t.Error("a participant of a room that only moved was told the room is ending")
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(reasons) != 1 || reasons[0] != events.ParticipantLeftHomeMoved {
		t.Errorf("participant_left reasons = %q, want one %q", reasons, events.ParticipantLeftHomeMoved)
	}
	if closed {
		t.Error("the bus was told the room closed")
	}
}
