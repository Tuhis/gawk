package roomsrv

import (
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// The cluster seam persists a room's attachment list (the Room CR's
// status.attachments, which a re-homed room is rebuilt from). Each change
// snapshots the list and hands it over; two changes on two goroutines must
// reach the seam in the order they were snapshotted, or the older list is
// what stays written until the next change.
func TestAttachmentWritesLandInOrder(t *testing.T) {
	var (
		mu      sync.Mutex
		written [][]rooms.Attachment
		armed   bool
	)
	entered := make(chan struct{})
	release := make(chan struct{})
	f := newFixture(t, func(o *Options) {
		o.OnAttachmentsChanged = func(_ string, list []rooms.Attachment) {
			mu.Lock()
			block := armed
			armed = false
			mu.Unlock()
			if block {
				close(entered)
				<-release // a slow API server
			}
			mu.Lock()
			written = append(written, list)
			mu.Unlock()
		}
	})
	res := f.mint(t, "ABCDEF")
	a, _ := f.join(t, res.Code, "a", Grants{AttachOK: true}, nil)
	b, _ := f.join(t, res.Code, "b", Grants{AttachOK: true}, nil)
	f.bc.set("PQRSTU", BroadcastState{Live: true})
	f.bc.set("GHJKMN", BroadcastState{Live: true})

	mu.Lock()
	armed = true
	mu.Unlock()
	var wg sync.WaitGroup
	wg.Go(func() {
		a.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "PQRSTU", ResumeToken: f.tokens.MintResume("PQRSTU")})
	})
	<-entered
	wg.Go(func() {
		b.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: "GHJKMN", ResumeToken: f.tokens.MintResume("GHJKMN")})
	})
	// Long enough for the second change to overtake the first, if it can.
	time.Sleep(200 * time.Millisecond)
	close(release)
	wg.Wait()

	want := len(f.reg.Attachments(res.Code))
	mu.Lock()
	defer mu.Unlock()
	if want != 3 {
		t.Fatalf("test setup: %d attachments, want 3", want)
	}
	if last := written[len(written)-1]; len(last) != want {
		t.Fatalf("the last list written has %d attachments, the room has %d: an older snapshot overwrote a newer one", len(last), want)
	}
}
