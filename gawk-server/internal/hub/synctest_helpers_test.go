package hub

import (
	"testing"
	"testing/synctest"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Tests that wait on the hub's clock run inside a testing/synctest bubble
// (synctest.Test): time.Now, timers and time.Sleep are virtual there, so a
// sleep moves the clock by exactly its argument, instantly, once every
// goroutine in the bubble is blocked, and synctest.Wait() stands in for
// "give the drain a beat" — it returns once every drain is idle. The hub
// starts no goroutine of its own (RunViewerCountPump is main's), so a bubble
// holds only the test's goroutines and its subscribers' drains.
//
// A bubble must end with every goroutine it started gone. endAllAtCleanup
// tears down every broadcast r still holds when the test returns, which
// closes their subscribers and waits for their drains.
func endAllAtCleanup(t *testing.T, r *Registry) {
	t.Helper()
	t.Cleanup(func() {
		r.mu.Lock()
		ids := make([]string, 0, len(r.hubs))
		for id := range r.hubs {
			ids = append(ids, id)
		}
		r.mu.Unlock()
		for _, id := range ids {
			r.TerminateBroadcast(id, uint32(wire.CloseCodeBroadcastEnded), "test over")
		}
	})
}

// inBubble is f run in a bubble, for t.Run.
func inBubble(f func(*testing.T)) func(*testing.T) {
	return func(t *testing.T) { synctest.Test(t, f) }
}
