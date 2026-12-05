package main

import (
	"os"
	"path/filepath"
	"testing"
)

// The committed web icons match the SVG (the repository's own check covers
// them through Check; this names the failure).
func TestTheCommittedWebIconsMatchTheSource(t *testing.T) {
	dir := iconDir(t)
	if _, ok := webDir(dir); !ok {
		t.Fatal("no gawk-app/public beside assets/icon")
	}
	if err := checkWeb(dir); err != nil {
		t.Fatal(err)
	}
}

// apple-touch-icon must be opaque: iOS fills transparency with black.
func TestTheAppleTouchIconIsOpaque(t *testing.T) {
	images, err := renderWeb(iconDir(t))
	if err != nil {
		t.Fatal(err)
	}
	img := images["apple-touch-icon.png"]
	b := img.Bounds()
	for _, p := range [][2]int{{b.Min.X, b.Min.Y}, {b.Max.X - 1, b.Max.Y - 1}} {
		if a := img.NRGBAAt(p[0], p[1]).A; a != 255 {
			t.Fatalf("corner (%d,%d) alpha %d, want 255", p[0], p[1], a)
		}
	}
}

// A scratch copy of the assets with no gawk-app beside it skips the web
// icons instead of writing outside the scratch directory.
func TestWebIconsSkipWithoutAnApp(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "assets", "icon")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, ok := webDir(dir); ok {
		t.Fatal("webDir found an app in a scratch directory")
	}
}
