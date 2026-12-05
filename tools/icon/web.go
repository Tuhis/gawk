package main

// The web app's home-screen icons (mobile review F12). The SPA is built
// from gawk-app/ alone (its Dockerfile's context), so it cannot read
// assets/icon; these are written into gawk-app/public/icons/ instead, which
// Vite copies to the site root, and checked against the SVG like every other
// derivative.
//
// Three images, two variants:
//   - apple-touch-icon.png, 180 px, full-bleed and opaque: iOS draws its own
//     rounded corners and fills transparency with black, so it takes the
//     same variant as the iOS app (ios.go);
//   - icon-192.png and icon-512.png, the rounded tile as drawn: the web app
//     manifest's "any" icons;
//   - icon-maskable-512.png, full-bleed: the manifest's "maskable" icon,
//     which Android crops to its launcher's shape.

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
)

type webIcon struct {
	Name      string
	Size      int
	FullBleed bool
}

var webIcons = []webIcon{
	{"apple-touch-icon.png", 180, true},
	{"icon-192.png", 192, false},
	{"icon-512.png", 512, false},
	{"icon-maskable-512.png", 512, true},
}

// webDir is gawk-app/public/icons, beside the assets directory's repository
// root. ok is false when there is no gawk-app/public there (a scratch copy of
// the assets in a test), and the web icons are then skipped.
func webDir(dir string) (string, bool) {
	public := filepath.Join(dir, "..", "..", "gawk-app", "public")
	if st, err := os.Stat(public); err != nil || !st.IsDir() {
		return "", false
	}
	return filepath.Join(public, "icons"), true
}

func renderWeb(dir string) (map[string]*image.NRGBA, error) {
	doc, err := loadSource(dir)
	if err != nil {
		return nil, err
	}
	fb, err := FullBleed(doc)
	if err != nil {
		return nil, err
	}
	out := map[string]*image.NRGBA{}
	for _, w := range webIcons {
		src := doc
		if w.FullBleed {
			src = fb
		}
		img, err := Render(src, w.Size)
		if err != nil {
			return nil, err
		}
		out[w.Name] = img
	}
	return out, nil
}

func generateWeb(dir string) error {
	out, ok := webDir(dir)
	if !ok {
		return nil
	}
	images, err := renderWeb(dir)
	if err != nil {
		return err
	}
	for _, w := range webIcons {
		var buf bytes.Buffer
		if err := png.Encode(&buf, images[w.Name]); err != nil {
			return err
		}
		if err := writeFile(filepath.Join(out, w.Name), buf.Bytes()); err != nil {
			return err
		}
	}
	return nil
}

func checkWeb(dir string) error {
	out, ok := webDir(dir)
	if !ok {
		return nil
	}
	images, err := renderWeb(dir)
	if err != nil {
		return err
	}
	for _, w := range webIcons {
		path := filepath.Join(out, w.Name)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		img, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		if err := compare(toNRGBA(img), images[w.Name]); err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
	}
	return nil
}
