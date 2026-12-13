package schema

// The tolerant-payload rules of docs/33 D15, exercised through SanitizeStats
// the way ingest calls it: on a stats object decoded with UseNumber.

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func decodeStats(t *testing.T, s string) map[string]any {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("decode %s: %v", s, err)
	}
	return m
}

var testKnown = map[string]Kind{
	"fps":     KindNumber,
	"hidden":  KindBool,
	"codec":   KindString,
	"buffer":  KindObject,
	"perConn": KindNumbers,
	"gates":   KindAny,
}

func TestKnownFieldsAreTypedAndWrongTypesDroppedNotFatal(t *testing.T) {
	in := decodeStats(t, `{
		"fps": "30",
		"hidden": "true",
		"codec": 7,
		"buffer": [1,2],
		"perConn": {"a":1}
	}`)
	out, an := SanitizeStats(in, testKnown)
	if len(out) != 0 {
		t.Errorf("wrongly-typed known fields survived: %v", out)
	}
	if an != (Anomalies{Dropped: 5}) {
		t.Errorf("anomalies = %+v, want 5 dropped", an)
	}
	// A string "30" must never become a data point.
	if _, ok := Number(out, "fps"); ok {
		t.Error(`fps "30" reads as a number after sanitizing`)
	}
}

func TestWellTypedKnownFieldsSurvive(t *testing.T) {
	in := decodeStats(t, `{
		"fps": 29.97,
		"hidden": false,
		"codec": "avc1.64002a",
		"buffer": {"targetMs": 120, "extra": "kept"},
		"perConn": [1, 2.5, 0],
		"gates": {"x": [true, null, "s"]}
	}`)
	out, an := SanitizeStats(in, testKnown)
	if an != (Anomalies{}) {
		t.Errorf("anomalies on a clean object = %+v", an)
	}
	if f, ok := Number(out, "fps"); !ok || f != 29.97 {
		t.Errorf("fps = %v,%v", f, ok)
	}
	if b, ok := Bool(out, "hidden"); !ok || b {
		t.Errorf("hidden = %v,%v, want false,true", b, ok)
	}
	if s, ok := String(out, "codec"); !ok || s != "avc1.64002a" {
		t.Errorf("codec = %q,%v", s, ok)
	}
	buf := Nested(out, "buffer")
	if buf == nil || buf["targetMs"] != 120.0 || buf["extra"] != "kept" {
		t.Errorf("buffer = %#v", buf)
	}
	if ns, ok := Numbers(out, "perConn"); !ok || !reflect.DeepEqual(ns, []float64{1, 2.5, 0}) {
		t.Errorf("perConn = %v,%v", ns, ok)
	}
	want := map[string]any{"x": []any{true, nil, "s"}}
	if !reflect.DeepEqual(out["gates"], want) {
		t.Errorf("gates = %#v, want %#v", out["gates"], want)
	}
}

// Null is absence for every kind and for unknown names: omitted, never counted.
func TestNullIsAbsenceNotAnAnomaly(t *testing.T) {
	in := decodeStats(t, `{"fps":null,"hidden":null,"codec":null,"buffer":null,"perConn":null,"gates":null,"brandNew":null}`)
	out, an := SanitizeStats(in, testKnown)
	if len(out) != 0 {
		t.Errorf("nulls were stored: %v", out)
	}
	if an.Total() != 0 {
		t.Errorf("nulls were counted as anomalies: %+v", an)
	}
}

// Non-finite numbers never enter a series. A json.Number that overflows
// float64 is the realistic way one arrives.
func TestNonFiniteNumbersAreDropped(t *testing.T) {
	in := decodeStats(t, `{"fps": 1e999, "perConn": [1, 1e999], "gates": [1, 1e999, "x"], "brandNew": -1e999}`)
	out, an := SanitizeStats(in, testKnown)
	if _, ok := out["fps"]; ok {
		t.Error("an overflowing fps survived")
	}
	// One bad element drops a per-connection list whole: positions mean
	// connections.
	if _, ok := out["perConn"]; ok {
		t.Error("perConn with one bad element survived")
	}
	// Under KindAny only the bad element goes.
	if !reflect.DeepEqual(out["gates"], []any{1.0, "x"}) {
		t.Errorf("gates = %#v, want [1 x]", out["gates"])
	}
	if _, ok := out["brandNew"]; ok {
		t.Error("an overflowing unknown number survived")
	}
	// fps, perConn, the element inside gates, and brandNew.
	if an.Dropped != 4 {
		t.Errorf("dropped = %d, want 4 (%+v)", an.Dropped, an)
	}
	// Direct float64 NaN/Inf (a decoder without UseNumber) is refused too.
	if _, ok := Number(map[string]any{"x": jsonInf()}, "x"); ok {
		t.Error("Number accepted +Inf")
	}
}

func jsonInf() float64 {
	var z float64
	return 1 / z
}

func TestAPerConnectionListOverTheBoundIsDropped(t *testing.T) {
	arr := make([]any, MaxFieldsPerObject+1)
	for i := range arr {
		arr[i] = json.Number("1")
	}
	out, an := SanitizeStats(map[string]any{"perConn": arr}, testKnown)
	if _, ok := out["perConn"]; ok || an.Dropped != 1 {
		t.Errorf("perConn of %d survived=%v, dropped=%d", len(arr), ok, an.Dropped)
	}
	// Exactly at the bound is fine.
	out, an = SanitizeStats(map[string]any{"perConn": arr[:MaxFieldsPerObject]}, testKnown)
	if ns, ok := Numbers(out, "perConn"); !ok || len(ns) != MaxFieldsPerObject || an.Total() != 0 {
		t.Errorf("perConn at the bound: len %d ok %v anomalies %+v", len(ns), ok, an)
	}
}

// Unknown fields survive verbatim and are counted once, at the top level only:
// one new nested field must not look like ten.
func TestUnknownFieldsSurviveAndAreCountedOnceAtTheTop(t *testing.T) {
	in := decodeStats(t, `{"fps": 30, "newThing": {"a": 1, "b": {"c": "d"}}, "newList": [1, "two", false], "newFlag": true}`)
	out, an := SanitizeStats(in, testKnown)
	want := map[string]any{
		"fps":      30.0,
		"newThing": map[string]any{"a": 1.0, "b": map[string]any{"c": "d"}},
		"newList":  []any{1.0, "two", false},
		"newFlag":  true,
	}
	if !reflect.DeepEqual(out, want) {
		t.Errorf("out = %#v\nwant %#v", out, want)
	}
	if an != (Anomalies{Unknown: 3}) {
		t.Errorf("anomalies = %+v, want 3 unknown", an)
	}
	// A nil table knows nothing, and keeps everything.
	out, an = SanitizeStats(in, nil)
	if len(out) != 4 || an.Unknown != 4 {
		t.Errorf("with no known table: %d kept, %+v", len(out), an)
	}
}

func TestLongStringsAreTruncatedAndCountedAsCoerced(t *testing.T) {
	long := strings.Repeat("e", MaxStringLen+10)
	out, an := SanitizeStats(map[string]any{
		"codec":    long,
		"newError": long,
		"gates":    []any{long},
	}, testKnown)
	for _, k := range []string{"codec", "newError"} {
		if s, _ := out[k].(string); len(s) != MaxStringLen {
			t.Errorf("%s length = %d, want %d", k, len(s), MaxStringLen)
		}
	}
	if g, _ := out["gates"].([]any); len(g) != 1 || len(g[0].(string)) != MaxStringLen {
		t.Errorf("gates = %v", out["gates"])
	}
	if an.Coerced != 3 || an.Dropped != 0 {
		t.Errorf("anomalies = %+v, want 3 coerced", an)
	}
}

// nest wraps leaf in n single-key objects.
func nest(n int, leaf any) any {
	v := leaf
	for i := 0; i < n; i++ {
		v = map[string]any{"a": v}
	}
	return v
}

// depthOf counts how many nested objects survived.
func depthOf(v any) int {
	n := 0
	for {
		m, ok := v.(map[string]any)
		if !ok {
			return n
		}
		n++
		v = m["a"]
	}
}

// The depth bound protects the parser and the disk whatever the field's type.
func TestNestingPastMaxDepthIsCutAndCountedOnce(t *testing.T) {
	// The stats object itself is level 1, so MaxDepth-1 nested objects fit.
	fits := nest(MaxDepth-1, "leaf")
	out, an := SanitizeStats(map[string]any{"blob": fits, "buffer": fits, "gates": fits}, testKnown)
	if an.Dropped != 0 {
		t.Fatalf("an object exactly MaxDepth deep lost something: %+v", an)
	}
	for _, k := range []string{"blob", "buffer", "gates"} {
		if d := depthOf(out[k]); d != MaxDepth-1 {
			t.Errorf("%s kept %d levels, want %d", k, d, MaxDepth-1)
		}
	}

	tooDeep := nest(MaxDepth, "leaf")
	for _, k := range []string{"blob", "buffer", "gates"} {
		out, an := SanitizeStats(map[string]any{k: tooDeep}, testKnown)
		if an.Dropped != 1 {
			t.Errorf("%s: dropped = %d, want the over-deep subtree counted once", k, an.Dropped)
		}
		// Everything above the cut survives; the cut level is empty.
		if d := depthOf(out[k]); d != MaxDepth-1 {
			t.Errorf("%s: kept %d levels, want %d", k, d, MaxDepth-1)
		}
	}

	// Arrays count as a level too.
	deepList := any([]any{"leaf"})
	for i := 0; i < MaxDepth; i++ {
		deepList = []any{deepList}
	}
	_, an = SanitizeStats(map[string]any{"list": deepList}, testKnown)
	if an.Dropped != 1 {
		t.Errorf("over-deep array: dropped = %d, want 1", an.Dropped)
	}
}

func TestAnUnknownListOverTheBoundKeepsTheFirstEntries(t *testing.T) {
	arr := make([]any, MaxFieldsPerObject+50)
	for i := range arr {
		arr[i] = json.Number(fmt.Sprint(i))
	}
	out, an := SanitizeStats(map[string]any{"list": arr}, testKnown)
	got, _ := out["list"].([]any)
	if len(got) != MaxFieldsPerObject || got[0] != 0.0 || got[MaxFieldsPerObject-1] != float64(MaxFieldsPerObject-1) {
		t.Errorf("list kept %d entries (first %v), want the first %d", len(got), got[0], MaxFieldsPerObject)
	}
	// The cut is one event, not 50.
	if an.Dropped != 1 {
		t.Errorf("dropped = %d, want 1", an.Dropped)
	}
}

// A Go value json.Unmarshal never produces is dropped rather than guessed at.
func TestValuesNoDecoderProducesAreDropped(t *testing.T) {
	out, an := SanitizeStats(map[string]any{"weird": int64(3), "gates": []any{struct{}{}, "ok"}}, testKnown)
	if _, ok := out["weird"]; ok {
		t.Error("an int64 survived")
	}
	if !reflect.DeepEqual(out["gates"], []any{"ok"}) {
		t.Errorf("gates = %#v, want only the decodable element", out["gates"])
	}
	if an.Dropped != 2 || an.Unknown != 0 {
		t.Errorf("anomalies = %+v; want 2 dropped, nothing unknown", an)
	}
}

func TestAnomaliesFold(t *testing.T) {
	a := Anomalies{Dropped: 1, Coerced: 2, Unknown: 3}
	a.Add(Anomalies{Dropped: 10, Coerced: 20, Unknown: 30})
	if a != (Anomalies{Dropped: 11, Coerced: 22, Unknown: 33}) || a.Total() != 66 {
		t.Errorf("folded = %+v (total %d)", a, a.Total())
	}
}

func TestReadersReportAbsenceAndWrongTypes(t *testing.T) {
	stats := map[string]any{"n": 1.0, "s": "x", "b": true, "o": map[string]any{}, "l": []any{1.0, "x"}}
	if _, ok := String(stats, "n"); ok {
		t.Error("String read a number")
	}
	if _, ok := String(stats, "missing"); ok {
		t.Error("String read an absent field")
	}
	if _, ok := Bool(stats, "s"); ok {
		t.Error("Bool read a string")
	}
	if _, ok := Bool(stats, "missing"); ok {
		t.Error("Bool read an absent field")
	}
	if Nested(stats, "s") != nil || Nested(stats, "missing") != nil {
		t.Error("Nested returned a non-object")
	}
	if Nested(stats, "o") == nil {
		t.Error("Nested lost an empty object")
	}
	if _, ok := Numbers(stats, "l"); ok {
		t.Error("Numbers read a list with a string in it")
	}
	if _, ok := Number(stats, "missing"); ok {
		t.Error("Number read an absent field")
	}
}

func TestDescribeKindsNamesEveryField(t *testing.T) {
	got := DescribeKinds(testKnown)
	if !strings.HasPrefix(got, fmt.Sprintf("%d known fields: ", len(testKnown))) {
		t.Errorf("DescribeKinds = %q", got)
	}
	for k := range testKnown {
		if !strings.Contains(got, k) {
			t.Errorf("DescribeKinds omits %q: %q", k, got)
		}
	}
	if got := DescribeKinds(nil); got != "0 known fields: " {
		t.Errorf("DescribeKinds(nil) = %q", got)
	}
}

// A drop is one anomaly, whichever path rejected it. A KindAny field walks
// sanitizeAny, which counts its own rejections (it has to: nested values and
// unknown fields have no other counter), so the typed path must not count the
// same value a second time — the tally feeds distrustReason's "more drops than
// samples" check, where a doubled count reads as a client bug.
func TestADroppedValueIsCountedOnceWhateverItsKind(t *testing.T) {
	for _, tc := range []struct{ name, payload string }{
		{"KindAny", `{"gates": 1e999}`},
		{"KindNumber", `{"fps": 1e999}`},
		{"unknown", `{"other": 1e999}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out, an := SanitizeStats(decodeStats(t, tc.payload), testKnown)
			if an.Dropped != 1 {
				t.Errorf("Dropped = %d, want 1", an.Dropped)
			}
			if len(out) != 0 {
				t.Errorf("out = %#v, want the value dropped", out)
			}
		})
	}
}
