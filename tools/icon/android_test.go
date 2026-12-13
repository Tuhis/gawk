package main

import (
	"image"
	"path/filepath"
	"testing"
)

// The adaptive icon's layers (R96, docs/99): Android masks a 108 dp layer
// to a shape of about 72 dp, so the background is the tile, full bleed and
// opaque, and the foreground is the mark alone, scaled so the 256-unit tile
// spans the 72 dp the mask shows.
func TestAndroidLayersAreTheTileAndTheMarkInItsSafeZone(t *testing.T) {
	doc := loadIconDoc(t)
	bg, fg, err := AndroidLayers(doc)
	if err != nil {
		t.Fatal(err)
	}
	const size = 432 // xxxhdpi
	b, err := Render(bg, size)
	if err != nil {
		t.Fatal(err)
	}
	tile := doc.Shapes[0].Fill
	want := nrgba(tile.R, tile.G, tile.B, tile.A)
	for _, p := range []image.Point{{0, 0}, {size - 1, 0}, {size / 2, size / 2}, {size - 1, size - 1}} {
		if c := b.NRGBAAt(p.X, p.Y); c != want {
			t.Fatalf("background %v is %v, want the tile's %v everywhere", p, c, want)
		}
	}
	f, err := Render(fg, size)
	if err != nil {
		t.Fatal(err)
	}
	// Nothing of the tile in the foreground: its corners and its edge band
	// are transparent, and the mark's pixels all lie inside the 66 dp safe
	// zone (a circle of radius 33/108 of the layer).
	opaque := 0
	r := float64(size) * 33 / 108
	c := float64(size) / 2
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			if f.NRGBAAt(x, y).A == 0 {
				continue
			}
			opaque++
			dx, dy := float64(x)+0.5-c, float64(y)+0.5-c
			if dx*dx+dy*dy > r*r {
				t.Fatalf("foreground pixel (%d,%d) is outside the safe zone", x, y)
			}
		}
	}
	if opaque == 0 {
		t.Fatal("the foreground is empty")
	}
}

func TestAndroidResourcesCoverEveryDensity(t *testing.T) {
	files := androidPNGs()
	if len(files) != 2*len(androidDensities) {
		t.Fatalf("%d files for %d densities", len(files), len(androidDensities))
	}
	for _, d := range androidDensities {
		if d.Size != 108*d.Scale/4 {
			t.Fatalf("%s: %d px, want 108 dp at %d/4", d.Name, d.Size, d.Scale)
		}
	}
	xml := androidXML()
	if len(xml) != 1 || filepath.Base(xml[0].Path) != "ic_launcher.xml" {
		t.Fatalf("%v", xml)
	}
}
