package hub

import (
	"errors"
	"log/slog"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// Each eviction says why. The two causes below logged the keyframe-open
// reason with its ten failures, sending the operator to the wrong counter.
func TestEvictionLogNamesTheCause(t *testing.T) {
	t.Run("carrier opens", inBubble(func(t *testing.T) {
		testEvictionLog(t, &fakeSender{carOpenErr: errors.New("no stream credit")}, false,
			"carrier stream opens failing persistently", "consecutive_open_failures=10")
	}))
	t.Run("dvr progress", inBubble(func(t *testing.T) {
		f := &fakeSender{}
		block := make(chan struct{})
		defer close(block)
		f.setCarBlock(block)
		testEvictionLog(t, f, true, "nothing written to a deep-buffer viewer", "progress_timeout=6s")
	}))
}

func testEvictionLog(t *testing.T, f *fakeSender, dvr bool, want ...string) {
	t.Helper()
	var buf syncBuffer
	r := NewRegistry(slog.New(slog.NewTextHandler(&buf, nil)), Options{})
	endAllAtCleanup(t, r)
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	if dvr {
		_, err = r.SubscribeDVR(id, f, 30000, 0, "")
	} else {
		_, err = r.SubscribeReliable(id, f, 0)
	}
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	for g := range CarrierOpenFailEvictThreshold {
		ingestKeyframe(t, p, keyframeMsg(t, uint32(g*100), "vp8", "KEY"))
		p.HandleDatagram(chunkDgram(t, false, uint32(g*100+1), 0, 1, "d"))
		synctest.Wait()
	}
	time.Sleep(10 * time.Second)
	if _, closed := f.getCloseInfo(); !closed {
		t.Fatal("not evicted")
	}
	var line string
	for l := range strings.Lines(buf.String()) {
		if strings.Contains(l, "evicting unreachable subscriber") {
			line = l
		}
	}
	for _, w := range want {
		if !strings.Contains(line, w) {
			t.Errorf("eviction log %q does not say %q", line, w)
		}
	}
}
