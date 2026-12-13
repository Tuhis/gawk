package dashboard

import "testing"

// The bundle's module scripts and stylesheets only load with their real MIME
// types (browsers refuse a module script served as octet-stream), so each
// extension the build emits must map to its own type, and anything unknown
// must fall to the inert octet-stream rather than to something executable.
func TestContentTypeMapsEveryShippedExtension(t *testing.T) {
	for name, want := range map[string]string{
		"index.html":             "text/html; charset=utf-8",
		"assets/index.js":        "text/javascript; charset=utf-8",
		"assets/index.css":       "text/css; charset=utf-8",
		"favicon.svg":            "image/svg+xml",
		"manifest.json":          "application/json",
		"fonts/inter.woff2":      "font/woff2",
		"assets/index.js.map":    "application/octet-stream",
		"README.md":              "application/octet-stream",
		"no-extension":           "application/octet-stream",
		"trick.html.exe":         "application/octet-stream",
		"assets/chunk.mjs":       "application/octet-stream",
		"assets/a.b.c.d.min.css": "text/css; charset=utf-8",
	} {
		if got := contentType(name); got != want {
			t.Errorf("contentType(%q) = %q, want %q", name, got, want)
		}
	}
}
