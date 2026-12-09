package transport

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A session that was upgraded while this pod still held the room, and whose
// RoomHello arrives after the lease is lost, is not told the room ended. It
// used to be closed with 4002 by the transport's session tracker, before it
// had joined anything; with the registry closing a moved room's sessions,
// the join that follows has to say "moved" too, or the client gets a
// terminal 404 for a room that is alive on another pod.
func TestRoomLeaseLostBeforeTheHelloIsNotTheRoomEnding(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	port, clientTLS, _, srv, reg := startRoomServer(t, ctx, nil)
	if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
		t.Fatal(err)
	}

	// Upgraded, hello not sent yet.
	sess := dial(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/room/tuhisroom", port), clientTLS)
	srv.HandleRoomLeaseLost("tuhisroom")
	helloOn(t, ctx, sess, "late")

	if c := sessionCloseCode(t, sess); c != wire.CloseCodeServerDraining {
		t.Fatalf("a session whose hello followed the lease loss closed with %d, want the non-terminal %d", c, wire.CloseCodeServerDraining)
	}
}
