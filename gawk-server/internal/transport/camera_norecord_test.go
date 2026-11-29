package transport

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// docs/93 §6: "No camera video is ever written to disk, logged or recorded
// by gawk", the docs/80 D24 rule for voice extended to faces. Enforced
// statically, in the shape of the bridge's D24 test, over every non-test Go
// file of the packages a camera's media and tickets pass through on the
// relay: the hub, this package and the room registry.
//
//  1. Nothing there writes a file. The media path has no reason to create
//     one, so there is no allow-list: a frame could only reach a disk
//     through one of these calls. (A stream is not recorded either; the DVR
//     ring is memory.)
//  2. No media- or ticket-carrying value is an argument to a logging,
//     formatting or error-building call. Those values live in variables
//     with a fixed set of names (below); a new name for media bytes or a
//     ticket must be added to the list, which is the point of the list.
//
// gawk-sampler reads a camera's cached keyframe over the screening route;
// its own D8 test holds the same rule there.

var cameraMediaPackages = []string{"../hub", ".", "../roomsrv"}

var mediaFileWriters = map[string]bool{
	"os.Create": true, "os.CreateTemp": true, "os.OpenFile": true, "os.WriteFile": true,
	"os.Mkdir": true, "os.MkdirAll": true, "os.MkdirTemp": true, "os.Rename": true,
	"os.Link": true, "os.Symlink": true, "ioutil.WriteFile": true, "ioutil.TempFile": true,
}

// mediaNames hold media bytes or a ticket in those packages.
var mediaNames = map[string]bool{
	"dgram": true, "datagram": true, "payload": true, "keyframe": true, "frame": true, "chunk": true,
	"msg": true, "buf": true, "data": true, "body": true, "framed": true, "header": true,
	"ticket": true, "raw": true, "tag": true, "nonce": true, "token": true, "tokenBytes": true,
	"announceBytes": true, "cfg2": true,
}

// mediaFields are struct fields that hold media or a ticket.
var mediaFields = map[string]bool{
	"CameraTicket": true, "CameraViewTicket": true, "CameraNonce": true, "ResumeToken": true,
	"Ticket": true, "Nonce": true, "Payload": true,
}

func mediaSink(call *ast.CallExpr) (string, bool) {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return "", false
	}
	name := sel.Sel.Name
	if x, ok := sel.X.(*ast.Ident); ok {
		switch x.Name {
		case "fmt":
			return "fmt." + name, true
		case "errors":
			return "errors." + name, name == "New"
		case "slog", "log":
			return x.Name + "." + name, true
		}
	}
	switch name {
	case "Debug", "Info", "Warn", "Error", "Log", "LogAttrs", "With", "DebugContext", "InfoContext", "WarnContext", "ErrorContext", "Printf", "Println", "Print":
		return "logger." + name, true
	}
	return "", false
}

func mediaValued(expr ast.Expr) (string, bool) {
	switch x := expr.(type) {
	case *ast.Ident:
		return x.Name, mediaNames[x.Name]
	case *ast.SelectorExpr:
		return x.Sel.Name, mediaFields[x.Sel.Name]
	case *ast.SliceExpr:
		return mediaValued(x.X)
	case *ast.StarExpr:
		return mediaValued(x.X)
	case *ast.UnaryExpr:
		return mediaValued(x.X)
	}
	return "", false
}

// mediaViolations walks one parsed file.
func mediaViolations(fset *token.FileSet, file *ast.File, report func(pos token.Position, what string)) {
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
			if x, ok := sel.X.(*ast.Ident); ok && mediaFileWriters[x.Name+"."+sel.Sel.Name] {
				report(fset.Position(call.Pos()), x.Name+"."+sel.Sel.Name+" writes a file")
			}
		}
		if sink, ok := mediaSink(call); ok {
			for i, arg := range call.Args {
				// A leveled log call's first argument is its message, a
				// string by type: it cannot hold media bytes, and the hub
				// keeps one in a variable called msg.
				if i == 0 && (sink == "logger.Debug" || sink == "logger.Info" || sink == "logger.Warn" || sink == "logger.Error") {
					continue
				}
				if name, ok := mediaValued(arg); ok {
					report(fset.Position(arg.Pos()), name+" is passed to "+sink)
				}
			}
		}
		return true
	})
}

func TestNoCameraVideoWrittenOrLogged(t *testing.T) {
	fset := token.NewFileSet()
	checked := 0
	for _, dir := range cameraMediaPackages {
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".go") || strings.HasSuffix(e.Name(), "_test.go") {
				continue
			}
			file, err := parser.ParseFile(fset, filepath.Join(dir, e.Name()), nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			checked++
			mediaViolations(fset, file, func(pos token.Position, what string) {
				t.Errorf("%s: %s: media bytes and tickets never reach a file, a log or an error (docs/93 §6)", pos, what)
			})
		}
	}
	if checked < 50 {
		t.Fatalf("only %d files checked: the walk is not seeing the packages", checked)
	}
}

// The walk must catch what it claims to: a planted violation fails it.
func TestCameraSourceWalkCatchesAViolation(t *testing.T) {
	src := `package x
import ("fmt"; "log/slog"; "os")
func f(dgram []byte, e struct{ CameraTicket []byte }, l *slog.Logger) {
	fmt.Printf("%x", dgram)
	l.Info("x", "y", e.CameraTicket)
	os.WriteFile("a", dgram, 0o600)
}`
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "x.go", src, 0)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	mediaViolations(fset, f, func(_ token.Position, what string) { got = append(got, what) })
	if len(got) != 3 {
		t.Fatalf("caught %v, want two sinks and one file write", got)
	}
}
