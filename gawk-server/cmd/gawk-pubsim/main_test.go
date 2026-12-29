package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim"
	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
)

// Every -fixture name resolves to a loop that starts on a keyframe, and the
// R40 magenta loop is the two long phases (docs/71 CF8).
func TestFixtureAUs(t *testing.T) {
	for _, name := range []string{"default", "large", "magenta"} {
		aus, err := fixtureAUs(name)
		if err != nil {
			t.Fatalf("fixtureAUs(%q): %v", name, err)
		}
		if len(aus) == 0 || !aus[0].Keyframe {
			t.Fatalf("fixtureAUs(%q) does not start with a keyframe", name)
		}
	}
	if aus, _ := fixtureAUs("magenta"); len(aus) != 2*pubsim.MagentaPhaseFrames {
		t.Fatalf("magenta loop is %d AUs, want %d", len(aus), 2*pubsim.MagentaPhaseFrames)
	}
	if _, err := fixtureAUs("nope"); err == nil {
		t.Fatal("an unknown fixture was accepted")
	}
}

// The -room-new stdout contract the browser E2E scrapes: one line,
// `ROOM <CODE> <creatorTokenHex>`, code upper-case, newline-terminated.
func TestRoomLineFormat(t *testing.T) {
	tok := strings.Repeat("ab", 16)
	got := roomLine("ab2cd3", tok)
	if got != "ROOM AB2CD3 "+tok+"\n" {
		t.Errorf("roomLine = %q", got)
	}
	fields := strings.Fields(got)
	if len(fields) != 3 || fields[0] != "ROOM" || len(fields[2]) != 32 {
		t.Errorf("roomLine fields = %q, want ROOM <CODE> <32 hex>", fields)
	}
}

// -file reads a clip from disk with its own rate, and names the file when it
// is not usable: a demo pod's log is the only place that shows.
func TestClipAUs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "clip.ts")
	if err := os.WriteFile(path, fixture.TSLarge, 0o600); err != nil {
		t.Fatal(err)
	}
	aus, fps, err := clipAUs(path)
	if err != nil || fps != 30 || len(aus) == 0 {
		t.Fatalf("clipAUs = %d AUs, %d fps, %v", len(aus), fps, err)
	}
	if err := os.WriteFile(path, []byte("not a clip"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := clipAUs(path); err == nil || !strings.Contains(err.Error(), path) {
		t.Fatalf("error %v does not name the file", err)
	}
}
