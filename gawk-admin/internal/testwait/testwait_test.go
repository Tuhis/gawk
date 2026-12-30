package testwait

import (
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"
)

// recordingTB stands in for the test a helper is failing, so the failure path
// can be asserted without failing this test.
type recordingTB struct {
	testing.TB
	failed string
}

func (r *recordingTB) Helper() {}

func (r *recordingTB) Fatalf(format string, args ...any) {
	r.failed = fmt.Sprintf(format, args...)
}

func TestUntilReturnsOnceTheConditionHolds(t *testing.T) {
	var n atomic.Int64
	go func() {
		for range 3 {
			n.Add(1)
		}
	}()
	Until(t, "three increments", func() bool { return n.Load() == 3 })
}

func TestUntilReturnsImmediatelyOnAHeldCondition(t *testing.T) {
	calls := 0
	Until(t, "a held condition", func() bool { calls++; return true })
	if calls != 1 {
		t.Fatalf("cond evaluated %d times, want 1", calls)
	}
}

func TestWithinFailsWithWhatItWasWaitingFor(t *testing.T) {
	rec := &recordingTB{TB: t}
	Within(rec, 20*time.Millisecond, "the impossible", func() bool { return false })
	if want := "timed out after 20ms waiting for the impossible"; rec.failed != want {
		t.Fatalf("failure = %q, want %q", rec.failed, want)
	}
}

func TestWithinErrReportsTheLastReason(t *testing.T) {
	rec := &recordingTB{TB: t}
	WithinErr(rec, 20*time.Millisecond, "the impossible", func() error { return errors.New("still no") })
	if want := "timed out after 20ms waiting for the impossible: still no"; rec.failed != want {
		t.Fatalf("failure = %q, want %q", rec.failed, want)
	}
}

func TestUntilErrReturnsOnNil(t *testing.T) {
	var n atomic.Int64
	UntilErr(t, "a second look", func() error {
		if n.Add(1) < 2 {
			return errors.New("first look")
		}
		return nil
	})
}
