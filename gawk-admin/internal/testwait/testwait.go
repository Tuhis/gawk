// Package testwait is how gawk-admin's tests wait for something to happen
// when nothing they control can signal it: a row a handler writes after the
// request that started it has ended, a Postgres backend parking on a lock, a
// lease a library renews on its own timer.
//
// Use it only for that. When the code under test (or a fake) can say "this
// happened" — a channel, a hook, a counter the test owns — wait on that
// instead. A bare time.Sleep in a test is either this helper written badly or
// an assertion that nothing happens "for a while", which belongs on a counted
// event (N retries, N sweeps) rather than on the wall clock.
//
// It is a library for _test.go files only; nothing in a shipped binary
// imports it.
package testwait

import (
	"errors"
	"testing"
	"time"
)

// DefaultTimeout bounds Until. It is a failure bound, not a pace: a passing
// condition returns on the first poll that sees it, so the number only
// matters on a runner that is very slow or a test that is broken.
const DefaultTimeout = 10 * time.Second

// pollInterval is how often the condition is re-evaluated.
const pollInterval = 5 * time.Millisecond

// Until polls cond until it holds, failing t after DefaultTimeout.
func Until(t testing.TB, what string, cond func() bool) {
	t.Helper()
	Within(t, DefaultTimeout, what, cond)
}

// Within polls cond until it holds, failing t with "what" once timeout has
// passed. cond is evaluated on the calling goroutine, so it may call t.Fatal
// itself to stop early on an outcome that can never turn into success.
func Within(t testing.TB, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	WithinErr(t, timeout, what, func() error {
		if cond() {
			return nil
		}
		return errNotYet
	})
}

// UntilErr is Until for a condition that can say why it does not hold yet:
// cond returns nil once satisfied, and the last error it returned goes into
// the failure message.
func UntilErr(t testing.TB, what string, cond func() error) {
	t.Helper()
	WithinErr(t, DefaultTimeout, what, cond)
}

// WithinErr is Within for a condition that can say why it does not hold yet.
func WithinErr(t testing.TB, timeout time.Duration, what string, cond func() error) {
	t.Helper()
	err := cond()
	if err == nil {
		return
	}
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	tick := time.NewTicker(pollInterval)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			if err = cond(); err == nil {
				return
			}
		case <-deadline.C:
			// One last look: the deadline and the condition may have come
			// due together.
			if err = cond(); err == nil {
				return
			}
			if errors.Is(err, errNotYet) {
				t.Fatalf("timed out after %v waiting for %s", timeout, what)
			} else {
				t.Fatalf("timed out after %v waiting for %s: %v", timeout, what, err)
			}
			return
		}
	}
}

// errNotYet is a plain bool condition's "no", which has nothing to add to the
// failure message.
var errNotYet = errors.New("condition not met")
