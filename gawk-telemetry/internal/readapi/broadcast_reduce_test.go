package readapi

import (
	"reflect"
	"testing"
)

// Both reductions keep the worst real point of each run: the highest of a drop
// rate, the lowest of a frame rate, and the first of equals.
func TestSeriesReductionKeepsTheWorstPointOfEachRun(t *testing.T) {
	pts := []LanePoint{{AtMs: 0, Value: 5}, {AtMs: 1, Value: 9}, {AtMs: 2, Value: 1},
		{AtMs: 3, Value: 7}, {AtMs: 4, Value: 7}}

	got, reduced := worstOfEach(pts, 2)
	if want := []LanePoint{{AtMs: 1, Value: 9}, {AtMs: 3, Value: 7}}; !reduced || !reflect.DeepEqual(got, want) {
		t.Errorf("worstOfEach = %+v (reduced %v), want %+v", got, reduced, want)
	}
	got, reduced = lowestOfEach(pts, 2)
	if want := []LanePoint{{AtMs: 2, Value: 1}, {AtMs: 3, Value: 7}}; !reduced || !reflect.DeepEqual(got, want) {
		t.Errorf("lowestOfEach = %+v (reduced %v), want %+v", got, reduced, want)
	}
	if got, reduced := lowestOfEach(pts, len(pts)); reduced || !reflect.DeepEqual(got, pts) {
		t.Errorf("a series within the limit changed: %+v (reduced %v)", got, reduced)
	}
}
