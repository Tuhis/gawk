package hub

import (
	"encoding/json"
	"reflect"
	"testing"
)

// fillCounters sets every counter under v to a distinct non-zero value.
func fillCounters(t *testing.T, v reflect.Value, next *uint64) {
	t.Helper()
	switch v.Kind() {
	case reflect.Uint64:
		*next++
		v.SetUint(*next)
	case reflect.Struct:
		for i := range v.NumField() {
			fillCounters(t, v.Field(i), next)
		}
	default:
		t.Fatalf("Counters holds a %s; it is counters (uint64) and structs of them only", v.Kind())
	}
}

func filledCounters(t *testing.T) Counters {
	t.Helper()
	var c Counters
	var n uint64
	fillCounters(t, reflect.ValueOf(&c).Elem(), &n)
	return c
}

// add is the one list left to keep by hand: a counter added to Counters and
// forgotten in it fails here.
func TestCountersAddCarriesEveryField(t *testing.T) {
	c := filledCounters(t)
	var sum Counters
	sum.add(&c)
	sum.add(&c)
	want := filledCounters(t)
	wv, sv := reflect.ValueOf(want), reflect.ValueOf(sum)
	var check func(path string, w, s reflect.Value)
	check = func(path string, w, s reflect.Value) {
		if w.Kind() == reflect.Struct {
			for i := range w.NumField() {
				check(path+"."+w.Type().Field(i).Name, w.Field(i), s.Field(i))
			}
			return
		}
		if s.Uint() != 2*w.Uint() {
			t.Errorf("Counters%s: add carried %d of %d", path, s.Uint(), 2*w.Uint())
		}
	}
	check("", wv, sv)
}

// Both /statusz views embed Counters, so every counter is a key of each under
// its own tag, at the top level. A field of Stats or TotalStats with the same
// name or tag would shadow it silently.
func TestCountersReachBothStatsViews(t *testing.T) {
	c := filledCounters(t)
	want := marshalled(t, c)
	if n := reflect.TypeOf(c).NumField(); len(want) != n {
		t.Fatalf("Counters marshals to %d keys for its %d fields", len(want), n)
	}
	for name, view := range map[string]any{"Stats": Stats{Counters: c}, "TotalStats": TotalStats{Counters: c}} {
		got := marshalled(t, view)
		for key, v := range want {
			if !reflect.DeepEqual(got[key], v) {
				t.Errorf("%s has %s = %v, want %v", name, key, got[key], v)
			}
		}
	}
}

func marshalled(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	m := map[string]any{}
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	return m
}
