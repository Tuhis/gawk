package roomsrv

import (
	"sync"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// A vouched re-attach that only renames a tile changes the list a re-homed
// room is rebuilt from, so the cluster seam has to be told like any other
// attachment change; it was not, and the old label came back with the move.
func TestVouchedRelabelReachesTheClusterSeam(t *testing.T) {
	var (
		mu   sync.Mutex
		last []rooms.Attachment
	)
	f := newFixture(t, func(o *Options) {
		o.OnAttachmentsChanged = func(_ string, list []rooms.Attachment) {
			mu.Lock()
			last = list
			mu.Unlock()
		}
	})
	if err := f.reg.UpsertStatic(StaticRoom{Code: "assembly-2026", Pop: wallPop, MaxBroadcasts: 40, MaxParticipants: 500}); err != nil {
		t.Fatal(err)
	}
	if err := f.reg.AttachVouched("assembly-2026", wallPop, partyID(1), "tuhis"); err != nil {
		t.Fatal(err)
	}
	if err := f.reg.AttachVouched("assembly-2026", wallPop, partyID(1), "renamed"); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(last) != 1 || last[0].Label != "renamed" {
		t.Fatalf("the seam's last list = %+v, want one attachment labelled \"renamed\"", last)
	}
}
