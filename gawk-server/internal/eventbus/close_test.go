package eventbus

import (
	"testing"
	"time"
)

// Close runs right after the relay's SIGTERM drain, and the drain is what
// publishes a pod's last events (the ended broadcasts, the rooms it hands
// on). They are still in the queue when Close is called, so Close has to
// send them: it used to stop the drain goroutine on whichever of "an event"
// and "done" its select happened to pick, and whatever was left was lost
// without even a counted drop.
func TestCloseSendsWhatIsStillQueued(t *testing.T) {
	url, js := withStream(t)
	m := newCountingMetrics()
	p, err := New(Options{URL: url, Pod: "pod-a", Metrics: m, ViewerInterval: 50 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return p.conn.Load() != nil }, "the publisher to connect")

	const n = 200
	for range n {
		p.Publish(aStartedEvent())
	}
	p.Close()

	if got := m.drops(DropQueueFull); got != 0 {
		t.Fatalf("test setup: %d events did not fit the queue", got)
	}
	collect(t, js, "gawk.broadcast.>", n)
}
