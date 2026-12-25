package transport

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// docs/103 §6 (the docs/80 D24 shape): the report code and routes put no
// address — a reporter's, or the participant address D15 reads — and no
// reporter hash or nickname into a log call, a logger's attributes or a
// metric label. The address reaches the queue record and the two ops
// responses, and nothing else.
func TestReportCodeLogsNoAddress(t *testing.T) {
	files := []string{
		"reports.go",
		"../reports/queue.go",
		"../roomsrv/report.go",
		"../ops/reports.go",
		"../metrics/reports.go",
	}
	logCalls := map[string]bool{"Debug": true, "Info": true, "Warn": true, "Error": true, "Log": true, "With": true,
		"WithLabelValues": true}
	forbidden := []string{"addr", "remote", "reporter", "nick", "hash", "peer"}
	isIP := regexp.MustCompile(`^(?i:ip)$|[a-z]IP$|Ip$|(?i:_ip)$`)
	for _, f := range files {
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, filepath.Clean(f), nil, 0)
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || !logCalls[sel.Sel.Name] {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "http" {
				return true // http.Error answers the caller; it is no log line
			}
			for _, arg := range call.Args {
				ast.Inspect(arg, func(m ast.Node) bool {
					var name string
					switch v := m.(type) {
					case *ast.Ident:
						name = v.Name
					case *ast.BasicLit:
						name = strings.Trim(v.Value, `"`)
					default:
						return true
					}
					low := strings.ToLower(name)
					if isIP.MatchString(name) {
						t.Errorf("%s: %s(...) names %q: no address in a log line or label",
							fset.Position(call.Pos()), sel.Sel.Name, name)
					}
					for _, bad := range forbidden {
						if strings.Contains(low, bad) {
							t.Errorf("%s: %s(...) names %q: no address, reporter or nickname in a log line or label",
								fset.Position(call.Pos()), sel.Sel.Name, name)
						}
					}
					return true
				})
			}
			return true
		})
	}
}
