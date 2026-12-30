package rules

import (
	"reflect"
	"strings"
	"testing"
)

// The engine itself, over synthetic rules, so every outcome a trace can name is
// produced on purpose rather than by whichever playbook row happens to fit.

func syntheticRules() []Rule {
	return []Rule{
		{
			ID: "z-fires-relay", Scope: "viewer",
			Requires: []string{"relay.drops", "client.budget", "text.mode"},
			Verdict:  "default verdict", Action: "default action",
			Eval: func(f *Facts) *Finding {
				d, _ := f.Relay("drops")
				budget, _ := f.Client("budget")
				if d <= budget {
					return nil
				}
				return &Finding{Severity: SeverityWarn, Confidence: 0.9,
					Evidence: []Evidence{{Signal: "relay.drops", Value: d, From: FromRelay}}}
			},
		},
		{
			ID: "a-fires-client", Scope: "any", Requires: []string{"client.fps"},
			Eval: func(f *Facts) *Finding {
				return &Finding{Severity: SeverityBad, Verdict: "own verdict", Action: "own action",
					Confidence: 5, Evidence: []Evidence{{Signal: "client.fps", From: FromClient}}}
			},
		},
		{
			ID: "m-passes", Scope: "", Requires: []string{"client.fps"},
			Eval: func(*Facts) *Finding { return nil },
		},
		{
			ID: "b-unavailable", Scope: "viewer",
			// One present, one missing, one malformed, one on an unknown side.
			Requires: []string{"client.fps", "relay.absent", "noside", "bogus.x"},
			Eval:     func(*Facts) *Finding { panic("ran without its signals") },
		},
		{ID: "c-broadcast-only", Scope: "broadcast", Eval: func(*Facts) *Finding { panic("out of scope") }},
		{ID: "d-wrong-role", Scope: "broadcaster", Eval: func(*Facts) *Finding { panic("out of scope") }},
		{ID: "e-camera-only", Scope: "viewer", Media: "camera", Eval: func(*Facts) *Finding { panic("out of scope") }},
	}
}

func syntheticFacts() *Facts {
	f := NewFacts("sess", "session", "viewer")
	f.SetClient("fps", 12)
	f.SetRelay("drops", 40)
	f.SetClient("budget", 3)
	f.SetText("mode", "datagram")
	f.Caveats = []string{"partial relay coverage"}
	return f
}

func TestEvaluateTraceAccountsForEveryRuleAndAgreesWithEvaluate(t *testing.T) {
	rs := syntheticRules()
	rep, traces := EvaluateTrace(syntheticFacts(), rs)
	if plain := Evaluate(syntheticFacts(), rs); !reflect.DeepEqual(plain, rep) {
		t.Fatalf("Evaluate and EvaluateTrace disagree:\n%+v\n%+v", plain, rep)
	}

	// One trace per rule, sorted by id, each with its outcome.
	got := map[string]string{}
	var ids []string
	for _, tr := range traces {
		got[tr.ID] = tr.Outcome
		ids = append(ids, tr.ID)
	}
	want := map[string]string{
		"z-fires-relay": "fired", "a-fires-client": "fired", "m-passes": "passed",
		"b-unavailable": "unavailable", "c-broadcast-only": "out-of-scope",
		"d-wrong-role": "out-of-scope", "e-camera-only": "out-of-scope",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("outcomes = %v, want %v", got, want)
	}
	if want := []string{"a-fires-client", "b-unavailable", "c-broadcast-only", "d-wrong-role", "e-camera-only", "m-passes", "z-fires-relay"}; !reflect.DeepEqual(ids, want) {
		t.Errorf("trace order = %v", ids)
	}

	for _, tr := range traces {
		switch tr.ID {
		case "z-fires-relay":
			// The trace reads every required signal, numbers and words apart.
			if !reflect.DeepEqual(tr.Read, map[string]float64{"relay.drops": 40, "client.budget": 3}) ||
				!reflect.DeepEqual(tr.ReadText, map[string]string{"text.mode": "datagram"}) || tr.Severity != SeverityWarn {
				t.Errorf("fired trace = %+v", tr)
			}
		case "b-unavailable":
			if !reflect.DeepEqual(tr.Missing, []string{"relay.absent", "noside", "bogus.x"}) {
				t.Errorf("missing = %v", tr.Missing)
			}
			// What WAS present is still reported, so the gap is visible.
			if !reflect.DeepEqual(tr.Read, map[string]float64{"client.fps": 12}) {
				t.Errorf("unavailable trace read = %v", tr.Read)
			}
		case "c-broadcast-only":
			if tr.Read != nil || tr.Outcome != "out-of-scope" {
				t.Errorf("an out-of-scope rule read signals: %+v", tr)
			}
		}
	}

	// The report: worst first, defaults filled, confidence capped.
	if len(rep.Findings) != 2 || rep.Healthy {
		t.Fatalf("findings = %+v", rep.Findings)
	}
	bad, warn := rep.Findings[0], rep.Findings[1]
	if bad.ID != "a-fires-client" || bad.Verdict != "own verdict" || bad.Action != "own action" {
		t.Errorf("first finding = %+v", bad)
	}
	// Client-only evidence never exceeds the cap, whatever the rule claimed.
	if bad.Confidence != clientOnlyConfidenceCap {
		t.Errorf("client-only confidence = %v, want %v", bad.Confidence, clientOnlyConfidenceCap)
	}
	if warn.ID != "z-fires-relay" || warn.Verdict != "default verdict" || warn.Action != "default action" || warn.Confidence != 0.9 {
		t.Errorf("relay-anchored finding = %+v", warn)
	}
	if !reflect.DeepEqual(rep.Passed, []string{"m-passes"}) || len(rep.Unavailable) != 1 {
		t.Errorf("passed %v unavailable %v", rep.Passed, rep.Unavailable)
	}
	if rep.Severity() != SeverityBad || !strings.HasPrefix(rep.Summary(), "bad: own verdict") {
		t.Errorf("severity %s summary %q", rep.Severity(), rep.Summary())
	}
	if !reflect.DeepEqual(rep.Caveats, []string{"partial relay coverage"}) || rep.Subject != "sess" || rep.Scope != "session" {
		t.Errorf("report envelope = %+v", rep)
	}
}

// A comparison value is an input like any other: without it the rule cannot
// run, and says so rather than comparing against zero.
func TestAComparedSignalIsRequiredNotAssumed(t *testing.T) {
	f := NewFacts("sess", "session", "viewer")
	f.SetRelay("drops", 40)
	f.SetText("mode", "datagram")
	rep := Evaluate(f, syntheticRules()[:1])
	if len(rep.Findings) != 0 || len(rep.Unavailable) != 1 || !reflect.DeepEqual(rep.Unavailable[0].Signals, []string{"client.budget"}) {
		t.Fatalf("without the compared signal: %+v", rep)
	}
	// Nothing fired, but nothing was evaluated either: unknown, never ok.
	if rep.Severity() != SeverityUnknown {
		t.Errorf("nothing evaluated: severity %s, want unknown", rep.Severity())
	}
	f.SetClient("budget", 50)
	if v, ok := f.Client("budget"); !ok || v != 50 {
		t.Errorf("Client = %v, %v", v, ok)
	}
	if _, ok := f.Client("other"); ok {
		t.Error("an unset signal reads as present")
	}
	rep = Evaluate(f, syntheticRules()[:1])
	if len(rep.Findings) != 0 || !reflect.DeepEqual(rep.Passed, []string{"z-fires-relay"}) {
		t.Errorf("drops under the budget fired: %+v", rep)
	}
	if rep.Severity() != SeverityOK || !strings.HasPrefix(rep.Summary(), "no issues found (1 checks passed, 0 unavailable)") {
		t.Errorf("severity %s summary %q", rep.Severity(), rep.Summary())
	}
}

func TestFactNamesAreQualifiedAndSorted(t *testing.T) {
	got := syntheticFacts().Names()
	want := []string{"client.budget", "client.fps", "relay.drops", "text.mode"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Names = %v, want %v", got, want)
	}
	if n := NewFacts("s", "session", "viewer").Names(); len(n) != 0 {
		t.Errorf("empty facts name %v", n)
	}
}

// A confidence of zero (unset) defaults to a coin flip; anything over one is
// clamped before the client-only cap applies.
func TestCapConfidenceBounds(t *testing.T) {
	relay := []Evidence{{From: FromRelay}}
	client := []Evidence{{From: FromClient}, {From: FromDerived}}
	for _, tc := range []struct {
		in   float64
		ev   []Evidence
		want float64
	}{
		{0, relay, 0.5},
		{-1, client, 0.5},
		{3, relay, 1},
		{3, client, clientOnlyConfidenceCap},
		{0.4, client, 0.4},
		{0.95, nil, clientOnlyConfidenceCap},
	} {
		if got := capConfidence(tc.in, tc.ev); got != tc.want {
			t.Errorf("capConfidence(%v, %v) = %v, want %v", tc.in, tc.ev, got, tc.want)
		}
	}
}

// Equal severities rank by confidence, so the better-evidenced of two warnings
// is read first.
func TestEqualSeveritiesRankByConfidence(t *testing.T) {
	mk := func(id string, c float64) Rule {
		return Rule{ID: id, Eval: func(*Facts) *Finding {
			return &Finding{Severity: SeverityWarn, Confidence: c, Evidence: []Evidence{{From: FromRelay}}}
		}}
	}
	rep := Evaluate(NewFacts("s", "session", "viewer"), []Rule{mk("low", 0.3), mk("high", 0.8), mk("mid", 0.5)})
	var ids []string
	for _, f := range rep.Findings {
		ids = append(ids, f.ID)
	}
	if want := []string{"high", "mid", "low"}; !reflect.DeepEqual(ids, want) {
		t.Errorf("order = %v, want %v", ids, want)
	}
}
