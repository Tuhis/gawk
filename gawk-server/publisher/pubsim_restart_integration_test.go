package publisher_test

import (
	"context"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A demo stream (gawk-pubsim -file) that restarts takes its old tile's place.
// It used to leave the old broadcast in the relay's grace, still holding the
// name, so every rollout turned "Demo 1" into "Demo 1 (2)" (2026-12-30). The
// real process, because the choice of how to stop is the command's, and so is
// exiting only once the relay has the stop: every packet sent in the first
// 200 ms of it is lost here, and a process that is gone resends nothing.
func TestRestartedDemoStreamKeepsItsName(t *testing.T) {
	t.Parallel()
	roomsFile := filepath.Join(t.TempDir(), "rooms.json")
	if err := os.WriteFile(roomsFile, []byte(`[{"code":"demo"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	relayURL, _ := startRelay(t, "-rooms", "-rooms-file", roomsFile)

	bin := filepath.Join(t.TempDir(), "gawk-pubsim")
	if out, err := exec.Command("go", "build", "-o", bin, "../cmd/gawk-pubsim").CombinedOutput(); err != nil {
		t.Fatalf("build gawk-pubsim: %v\n%s", err, out)
	}
	clip := filepath.Join(t.TempDir(), "clip.ts")
	if err := os.WriteFile(clip, fixture.TS, 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	probe := joinRoomProbe(t, ctx, relayURL, "demo", "")
	probe.state(t)
	link := newLossyLink(t, relayURL)

	for run := 1; run <= 2; run++ {
		cmd := exec.CommandContext(ctx, bin, "-url", link.url, "-insecure", "-file", clip, "-room", "demo", "-nick", "Demo 1")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		added := probe.waitEvent(t, "the demo stream's tile", func(ev wire.RoomEvent) bool {
			return ev.Kind == wire.RoomEventAttachmentAdded
		})
		if added.Attachment.Label != "Demo 1" {
			t.Errorf("run %d: the tile is named %q, want %q", run, added.Attachment.Label, "Demo 1")
		}
		link.drop.Store(true)
		time.AfterFunc(200*time.Millisecond, func() { link.drop.Store(false) })
		// What Kubernetes sends a pod it replaces.
		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("run %d: gawk-pubsim exited with %v after SIGTERM", run, err)
		}
	}
}

// lossyLink is a UDP path to the relay that loses everything the client sends
// while drop is set.
type lossyLink struct {
	url  string
	drop atomic.Bool
}

func newLossyLink(t *testing.T, relayURL string) *lossyLink {
	t.Helper()
	u, err := url.Parse(relayURL)
	if err != nil {
		t.Fatal(err)
	}
	relayAddr, err := net.ResolveUDPAddr("udp", u.Host)
	if err != nil {
		t.Fatal(err)
	}
	front, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	u.Host = front.LocalAddr().String()
	l := &lossyLink{url: u.String()}

	var (
		wg    sync.WaitGroup
		backs = map[string]*net.UDPConn{} // by client address; the reader's own until it ends
	)
	wg.Add(1)
	go func() {
		defer wg.Done()
		buf := make([]byte, 65536)
		for {
			n, client, err := front.ReadFromUDP(buf)
			if err != nil {
				for _, back := range backs {
					_ = back.Close()
				}
				return
			}
			if l.drop.Load() {
				continue
			}
			back := backs[client.String()]
			if back == nil {
				if back, err = net.DialUDP("udp", nil, relayAddr); err != nil {
					continue
				}
				backs[client.String()] = back
				wg.Add(1)
				go func() {
					defer wg.Done()
					buf := make([]byte, 65536)
					for {
						n, err := back.Read(buf)
						if err != nil {
							return
						}
						_, _ = front.WriteToUDP(buf[:n], client)
					}
				}()
			}
			_, _ = back.Write(buf[:n])
		}
	}()
	t.Cleanup(func() {
		_ = front.Close()
		wg.Wait()
	})
	return l
}
