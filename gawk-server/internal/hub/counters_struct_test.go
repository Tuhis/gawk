package hub

import (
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
		t.Fatalf("hubCounters holds a %s; it is counters (uint64) and structs of them only", v.Kind())
	}
}

// reflect.Value of an unexported field is not settable through the usual
// route; the counters struct is ours, so address it.
func filledCounters(t *testing.T) hubCounters {
	t.Helper()
	var c hubCounters
	var n uint64
	v := reflect.ValueOf(&c).Elem()
	for i := range v.NumField() {
		f := reflect.NewAt(v.Field(i).Type(), v.Field(i).Addr().UnsafePointer()).Elem()
		fillCounters(t, f, &n)
	}
	return c
}

// One list is left to keep by hand per direction (add, and the two views
// /statusz serves); these pin each of them to the struct, so a counter
// added to hubCounters and forgotten in any of the three fails here.
func TestHubCountersAddCarriesEveryField(t *testing.T) {
	c := filledCounters(t)
	var sum hubCounters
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
			t.Errorf("hubCounters%s: add carried %d of %d", path, s.Uint(), 2*w.Uint())
		}
	}
	check("", wv, sv)
}

func TestHubCountersReachBothStatsViews(t *testing.T) {
	c := filledCounters(t)
	n := reflect.TypeOf(c).NumField()

	nonZero := func(v reflect.Value) int {
		count := 0
		for i := range v.NumField() {
			f := v.Field(i)
			switch f.Kind() {
			case reflect.Uint64:
				if f.Uint() != 0 {
					count++
				}
			case reflect.Struct:
				if !f.IsZero() {
					count++
				}
			}
		}
		return count
	}

	var totals TotalStats
	c.addTo(&totals)
	// KeyframeStreamsDropped is the drops' sum, set once at the end of a
	// snapshot, so it is not one of the mapped fields.
	if got := nonZero(reflect.ValueOf(totals)); got != n {
		t.Errorf("addTo(TotalStats) set %d fields; hubCounters has %d", got, n)
	}

	var st Stats
	c.setOn(&st)
	// Stats also derives KeyframeStreamsDropped, from the same struct.
	if got := nonZero(reflect.ValueOf(st)); got != n+1 {
		t.Errorf("setOn(Stats) set %d fields; hubCounters has %d (+1 derived)", got, n)
	}
}
