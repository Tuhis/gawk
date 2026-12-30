package hub

import "testing"

// CODE-REVIEW "counters survive their owner": a publisher's ingest goroutine
// still holds the hub after a forced removal, and what it counts then must
// land in the totals. A bad datagram and an oversize keyframe were counted
// on the removed hub's own struct, which nothing reads again.
func TestCountsAfterAForcedRemovalReachTheTotals(t *testing.T) {
	lb := newLiveBroadcast(t, Options{MaxKeyframeBytes: 64})
	before := lb.r.Stats().Totals

	if !lb.r.TerminateBroadcast(lb.id, terminateCode, "terminated by operator") {
		t.Fatal("TerminateBroadcast = false")
	}
	// The session's read loop has not noticed yet.
	lb.pub.HandleDatagram([]byte{0xff, 0xff, 0xff})
	lb.pub.hub.countKeyframeOversize()

	after := lb.r.Stats().Totals
	if got := after.BadDatagrams - before.BadDatagrams; got != 1 {
		t.Errorf("a bad datagram after the removal moved Totals.BadDatagrams by %d, want 1", got)
	}
	if got := after.KeyframeStreamsOversize - before.KeyframeStreamsOversize; got != 1 {
		t.Errorf("an oversize keyframe after the removal moved Totals.KeyframeStreamsOversize by %d, want 1", got)
	}
}
