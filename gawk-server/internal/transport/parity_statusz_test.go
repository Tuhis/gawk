package transport

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// /statusz shows what a viewer asked for beside what it is served (docs/34),
// so a refusal by the fleet's ceiling does not read as the viewer's choice.
// Both numbers were the served one, in every delivery mode.
func TestStatuszParityRequestedIsWhatTheViewerAskedFor(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cfg := stripedTestConfig(15)
	cfg.ParityDefault = 1
	port, clientTLS, r, _ := startTestServerCfg(t, ctx, cfg)
	pub, id := dialPublisherAndGetID(t, ctx, port, clientTLS)
	defer pub.CloseWithError(0, "")

	queries := []string{
		"?parity=2",
		"?parity=2&delivery=reliable",
		"?parity=2&delivery=reliable&buffer=2000",
		"?parity=2&stripe=2&leg=1&owner=aabbccdd00112233",
	}
	for _, q := range queries {
		sess := dial(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/subscribe/%s%s", port, id, q), clientTLS)
		defer sess.CloseWithError(0, "")
	}
	waitFor(t, 5*time.Second, func() bool {
		return r.Stats().Totals.Subscribers == len(queries)
	}, "every session registered")
	time.Sleep(50 * time.Millisecond) // requested is recorded just after the row appears
	for _, d := range r.Stats().Broadcasts[r.ObfuscateID(id)].SubscriberDetails {
		if d.ParityRequested != 2 || d.ParityK != 1 {
			t.Errorf("row reliable=%v dvr=%v leg=%v: requested %d, served %d, want 2 and 1",
				d.Reliable, d.DVR, d.StripeLeg, d.ParityRequested, d.ParityK)
		}
	}
}
