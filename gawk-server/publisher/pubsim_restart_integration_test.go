package publisher_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A demo stream (gawk-pubsim -file) that restarts takes its old tile's place.
// It used to leave the old broadcast in the relay's grace, still holding the
// name, so every rollout turned "Demo 1" into "Demo 1 (2)" (2026-12-30). The
// real process, because the choice of how to stop is the command's.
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

	for run := 1; run <= 2; run++ {
		cmd := exec.CommandContext(ctx, bin, "-url", relayURL, "-insecure", "-file", clip, "-room", "demo", "-nick", "Demo 1")
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		added := probe.waitEvent(t, "the demo stream's tile", func(ev wire.RoomEvent) bool {
			return ev.Kind == wire.RoomEventAttachmentAdded
		})
		if added.Attachment.Label != "Demo 1" {
			t.Errorf("run %d: the tile is named %q, want %q", run, added.Attachment.Label, "Demo 1")
		}
		// What Kubernetes sends a pod it replaces.
		if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
			t.Fatal(err)
		}
		if err := cmd.Wait(); err != nil {
			t.Errorf("run %d: gawk-pubsim exited with %v after SIGTERM", run, err)
		}
	}
}
