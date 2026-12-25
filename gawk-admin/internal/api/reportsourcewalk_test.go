package api_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// docs/103 §6 and RB4's acceptance, in the docs/80 D24 shape: across every
// non-test Go file of gawk-admin, no reporter's address, reporter hash,
// reporter nickname or participant address (D15) is an argument to a log
// call, an error or format string, or a metric label. Those values live in a
// fixed set of struct fields everywhere, and in a fixed set of locals in the
// report code; a new name for one must be added here, which is the point of
// the list.

// reportFields hold an address, a reporter hash or a reporter nickname, in
// any package.
var reportFields = map[string]bool{
	"ReporterAddr": true, "ReporterHash": true, "ReporterNickname": true, "RemoteIP": true,
}

// reportLocals hold one of them in the report code (report*.go).
var reportLocals = map[string]bool{
	"hashed": true, "participant": true, "participantAddr": true, "banPrefix": true, "banRecord": true,
	"reporterHash": true, "reporterAddr": true, "reporterNickname": true,
}

func reportSink(call *ast.CallExpr) (string, bool) {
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
	case "Debug", "Info", "Warn", "Error", "Log", "LogAttrs", "With", "DebugContext", "InfoContext", "WarnContext",
		"ErrorContext", "Printf", "Println", "Print", "WithLabelValues", "GetMetricWithLabelValues":
		return "logger-or-metric." + name, true
	}
	return "", false
}

// reportValued reports whether expr is, or is built from, a forbidden value:
// it looks through conversions, concatenations and nested calls, so
// `string(x.ReporterHash)` and `"h=" + hashed` are caught too.
func reportValued(expr ast.Expr, inReport bool) (string, bool) {
	var hit string
	ast.Inspect(expr, func(n ast.Node) bool {
		if hit != "" {
			return false
		}
		switch x := n.(type) {
		case *ast.SelectorExpr:
			if reportFields[x.Sel.Name] {
				hit = x.Sel.Name
				return false
			}
			// A field of a forbidden local (`hashed.X`) is the local.
		case *ast.Ident:
			if inReport && reportLocals[x.Name] {
				hit = x.Name
				return false
			}
		case *ast.FuncLit:
			return false
		}
		return true
	})
	return hit, hit != ""
}

func walkReportSinks(t *testing.T, file *ast.File, fset *token.FileSet, inReport bool, report func(pos token.Position, name, sink string)) {
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sink, ok := reportSink(call)
		if !ok {
			return true
		}
		for _, arg := range call.Args {
			if name, ok := reportValued(arg, inReport); ok {
				report(fset.Position(arg.Pos()), name, sink)
			}
		}
		return true
	})
}

func TestReportCodeLogsNoReporter(t *testing.T) {
	root := filepath.Join("..", "..")
	fset := token.NewFileSet()
	checked, reportFiles := 0, 0
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && path != root && (d.Name() == "testdata" || d.Name() == "ui" || d.Name() == "deploy" ||
			d.Name() == "node_modules" || strings.HasPrefix(d.Name(), ".")) {
			return filepath.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		checked++
		inReport := strings.HasPrefix(filepath.Base(path), "report")
		if inReport {
			reportFiles++
		}
		walkReportSinks(t, file, fset, inReport, func(pos token.Position, name, sink string) {
			t.Errorf("%s: %s is passed to %s — no address, reporter hash or reporter nickname in a log line, an error or a metric label (docs/103 §6)", pos, name, sink)
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if checked < 50 || reportFiles < 4 {
		t.Fatalf("checked %d files, %d of them report code: the walk is not seeing the module", checked, reportFiles)
	}
}

// The walk must catch what it claims to: each planted violation fails it.
func TestReportSourceWalkCatchesAViolation(t *testing.T) {
	src := `package x
import ("fmt"; "log/slog")
func f(log *slog.Logger, rec struct{ ReporterAddr, ReporterHash, ReporterNickname, Category string }, hashed string, m interface{ WithLabelValues(...string) any }, participant struct{ RemoteIP string }) {
	log.Info("a", "addr", rec.ReporterAddr)
	log.Warn("b", "hash", "h="+hashed)
	_ = fmt.Errorf("c %s", rec.ReporterNickname)
	m.WithLabelValues(string(rec.ReporterHash))
	log.Debug("d", "ip", participant.RemoteIP)
	log.Info("fine", "category", rec.Category)
}`
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "report_planted.go", src, 0)
	if err != nil {
		t.Fatal(err)
	}
	var hits []string
	walkReportSinks(t, file, fset, true, func(_ token.Position, name, _ string) { hits = append(hits, name) })
	want := []string{"ReporterAddr", "hashed", "ReporterNickname", "ReporterHash", "RemoteIP"}
	if strings.Join(hits, ",") != strings.Join(want, ",") {
		t.Fatalf("planted violations found: %v, want %v", hits, want)
	}
}
