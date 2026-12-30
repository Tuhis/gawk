package hub

// R9 observability tests (docs/13 M2+M3): ingress-loss window semantics,
// keyframe drop reasons, sendErrors/egress-bytes exposure, and the
// per-subscriber /statusz detail.

import (
	"errors"
	"testing"
	"time"
)

// singleBroadcastStats returns the Stats of the only broadcast in the registry.
func singleBroadcastStats(t *testing.T, r *Registry) Stats {
	t.Helper()
	rs := r.Stats()
	if len(rs.Broadcasts) != 1 {
		t.Fatalf("broadcasts = %d, want 1", len(rs.Broadcasts))
	}
	for _, s := range rs.Broadcasts {
		return s
	}
	panic("unreachable")
}

func TestIngressWindowSequentialNoLoss(t *testing.T) {
	var w ingressWindow
	var fl, cl uint64
	for id := uint32(1); id <= 3000; id++ {
		got := w.observeChunk(id, 0, 1)
		fl += got.framesLost
		cl += got.chunksLost
	}
	if fl != 0 || cl != 0 {
		t.Errorf("losses = %d frames / %d chunks, want 0/0", fl, cl)
	}
}

func TestIngressWindowReorderWithinWindowNotLost(t *testing.T) {
	var w ingressWindow
	var fl, cl uint64
	observe := func(id uint32) {
		got := w.observeChunk(id, 0, 1)
		fl += got.framesLost
		cl += got.chunksLost
	}
	// Frame 4 arrives late (after 5..8) but well inside the window.
	for _, id := range []uint32{1, 2, 3, 5, 6, 7, 8, 4} {
		observe(id)
	}
	// Slide the whole window past frame 4: nothing may count as lost.
	for id := uint32(9); id <= 8+2*ingressWindowFrames; id++ {
		observe(id)
	}
	if fl != 0 || cl != 0 {
		t.Errorf("losses = %d frames / %d chunks, want 0/0 (reorder is not loss)", fl, cl)
	}
}

func TestIngressWindowGapAgesOutAsLost(t *testing.T) {
	var w ingressWindow
	var fl uint64
	observe := func(id uint32) {
		fl += w.observeChunk(id, 0, 1).framesLost
	}
	observe(1)
	observe(2)
	observe(3)
	// Skip 4 forever.
	for id := uint32(5); id < 4+ingressWindowFrames; id++ {
		observe(id)
	}
	if fl != 0 {
		t.Fatalf("frame 4 counted lost before leaving the window (framesLost=%d)", fl)
	}
	observe(4 + ingressWindowFrames) // evicts slot 4
	if fl != 1 {
		t.Errorf("framesLost = %d, want 1 after the gap aged out", fl)
	}
}

func TestIngressWindowMissingAndDuplicateChunks(t *testing.T) {
	var w ingressWindow
	var fl, cl uint64
	observe := func(id uint32, idx, count int) {
		got := w.observeChunk(id, idx, count)
		fl += got.framesLost
		cl += got.chunksLost
	}
	// Frame 1: chunks 0 and 2 of 3, chunk 0 duplicated (dupes must not
	// masquerade as coverage). Frame 2 complete.
	observe(1, 0, 3)
	observe(1, 0, 3)
	observe(1, 2, 3)
	observe(2, 0, 1)
	for id := uint32(3); id <= 2+ingressWindowFrames; id++ {
		observe(id, 0, 1)
	}
	if fl != 0 {
		t.Errorf("framesLost = %d, want 0 (frame 1 arrived, just incomplete)", fl)
	}
	if cl != 1 {
		t.Errorf("chunksLost = %d, want 1 (chunk 1 of frame 1)", cl)
	}
}

func TestIngressWindowWraparound(t *testing.T) {
	var w ingressWindow
	var fl uint64
	observe := func(id uint32) {
		fl += w.observeChunk(id, 0, 1).framesLost
	}
	var start uint32 = ^uint32(0) - 99 // 100 frames before the uint32 wrap
	id := start
	for i := 0; i < 50; i++ {
		observe(id)
		id++
	}
	skipped := id // one frame skipped across the wrap region
	id++
	for i := 0; i < 2*ingressWindowFrames; i++ {
		observe(id)
		id++
	}
	if fl != 1 {
		t.Errorf("framesLost = %d, want exactly the one frame (%d) skipped across the wrap", fl, skipped)
	}
}

func TestIngressWindowJumpBeyondWindowDoesNotInventLosses(t *testing.T) {
	var w ingressWindow
	var fl uint64
	observe := func(id uint32) {
		fl += w.observeChunk(id, 0, 1).framesLost
	}
	observe(1)
	observe(2)
	// A jump far beyond the window (corrupt header or a huge stall): the
	// untracked span must not be scored as millions of lost frames.
	observe(1_000_000)
	if fl != 0 {
		t.Errorf("framesLost = %d, want 0 after a beyond-window jump", fl)
	}
	// And tracking resumes normally at the new position.
	for id := uint32(1_000_001); id <= 1_000_000+ingressWindowFrames+10; id++ {
		observe(id)
	}
	if fl != 0 {
		t.Errorf("framesLost = %d, want 0 for the contiguous run after the jump", fl)
	}
}

func TestIngressLossViaPublisherAndRestartReset(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}

	// Frames 1..3 as delta datagrams, frame 4 as a keyframe stream (both
	// ingest paths feed the window), frame 5 skipped, then slide past it.
	for fid := uint32(1); fid <= 3; fid++ {
		pub.HandleDatagram(chunkDgram(t, false, fid, 0, 1, "d"))
	}
	ingestKeyframe(t, pub, keyframeMsg(t, 4, "vp8", "kf"))
	for fid := uint32(6); fid <= 5+ingressWindowFrames; fid++ {
		pub.HandleDatagram(chunkDgram(t, false, fid, 0, 1, "d"))
	}

	st := singleBroadcastStats(t, r)
	if st.IngressFramesLost != 1 {
		t.Errorf("IngressFramesLost = %d, want 1 (frame 5)", st.IngressFramesLost)
	}
	if st.IngressChunksLost != 0 {
		t.Errorf("IngressChunksLost = %d, want 0", st.IngressChunksLost)
	}
	if st.IngressDatagramBytes == 0 {
		t.Errorf("IngressDatagramBytes = 0, want > 0")
	}

	// Publisher restart: frameIDs reset to 1. The window must reset with it
	// (no phantom losses from the old sequence) while the cumulative counter
	// survives.
	pub.Close()
	if _, pub, err = r.StartPublish(id); err != nil {
		t.Fatalf("StartPublish reclaim: %v", err)
	}
	for fid := uint32(1); fid <= 2*ingressWindowFrames; fid++ {
		pub.HandleDatagram(chunkDgram(t, false, fid, 0, 1, "d"))
	}
	st = singleBroadcastStats(t, r)
	if st.IngressFramesLost != 1 {
		t.Errorf("IngressFramesLost after restart = %d, want still 1", st.IngressFramesLost)
	}
}

func TestKeyframeDropReasons(t *testing.T) {
	t.Run("bandwidth", func(t *testing.T) {
		// A 1-byte/s budget rejects any keyframe; the drop must land under the
		// keyframe bandwidth reason, NOT the datagram bandwidth counter.
		r := NewRegistry(discardLog, Options{MaxBandwidthBytes: 1})
		id, pub, _ := r.StartPublish("")
		f := &fakeSender{}
		sub, err := r.Subscribe(id, f, SubscribeSpec{})
		if err != nil {
			t.Fatalf("Subscribe: %v", err)
		}
		defer sub.Close()
		ingestKeyframe(t, pub, keyframeMsg(t, 1, "vp8", "kf-payload"))

		st := singleBroadcastStats(t, r)
		if st.KeyframeDrops.Bandwidth != 1 {
			t.Errorf("KeyframeDrops.Bandwidth = %d, want 1", st.KeyframeDrops.Bandwidth)
		}
		if st.BandwidthDroppedDatagrams != 0 {
			t.Errorf("BandwidthDroppedDatagrams = %d, want 0 (keyframe drops are not datagram drops)", st.BandwidthDroppedDatagrams)
		}
		if st.BandwidthDroppedBytes == 0 {
			t.Errorf("BandwidthDroppedBytes = 0, want the dropped keyframe's bytes")
		}
	})

	t.Run("open_failed", func(t *testing.T) {
		r := NewRegistry(discardLog, Options{})
		id, pub, _ := r.StartPublish("")
		f := &fakeSender{kfOpenErr: errors.New("stream limit reached")}
		sub, err := r.Subscribe(id, f, SubscribeSpec{})
		if err != nil {
			t.Fatalf("Subscribe: %v", err)
		}
		defer sub.Close()
		ingestKeyframe(t, pub, keyframeMsg(t, 1, "vp8", "kf"))

		st := singleBroadcastStats(t, r)
		if st.KeyframeDrops.OpenFailed != 1 {
			t.Errorf("KeyframeDrops.OpenFailed = %d, want 1", st.KeyframeDrops.OpenFailed)
		}
	})

	t.Run("slow", func(t *testing.T) {
		// An uncancelled write failure (deadline exceeded / peer error) is the
		// subscriber's fault: reason "slow".
		r := NewRegistry(discardLog, Options{KeyframeWriteTimeout: 50 * time.Millisecond})
		id, pub, _ := r.StartPublish("")
		f := &fakeSender{kfWriteErr: errors.New("deadline exceeded")}
		sub, err := r.Subscribe(id, f, SubscribeSpec{})
		if err != nil {
			t.Fatalf("Subscribe: %v", err)
		}
		ingestKeyframe(t, pub, keyframeMsg(t, 1, "vp8", "kf"))
		waitFor(t, 5*time.Second, func() bool {
			return singleBroadcastStats(t, r).KeyframeDrops.Slow == 1
		}, "slow keyframe drop to be counted")
		sub.Close()
	})

	t.Run("superseded", func(t *testing.T) {
		r := NewRegistry(discardLog, Options{})
		id, pub, _ := r.StartPublish("")
		f := &fakeSender{kfBlock: make(chan struct{})}
		sub, err := r.Subscribe(id, f, SubscribeSpec{})
		if err != nil {
			t.Fatalf("Subscribe: %v", err)
		}
		// Keyframe 1 blocks in flight; keyframe 2 supersedes it.
		ingestKeyframe(t, pub, keyframeMsg(t, 1, "vp8", "kf1"))
		ingestKeyframe(t, pub, keyframeMsg(t, 2, "vp8", "kf2"))
		close(f.kfBlock)
		waitKeyframes(t, f, 1)

		waitFor(t, 5*time.Second, func() bool {
			st := singleBroadcastStats(t, r)
			return st.KeyframeDrops.Superseded == 1 && st.KeyframeStreamsSent == 1
		}, "superseded drop + delivered keyframe to be counted")
		st := singleBroadcastStats(t, r)
		if st.KeyframeStreamsDropped != st.KeyframeDrops.Total() {
			t.Errorf("aggregate KeyframeStreamsDropped = %d, want sum of reasons %d",
				st.KeyframeStreamsDropped, st.KeyframeDrops.Total())
		}
		sub.Close()
	})
}

func TestSendErrorsAndEgressBytesExposed(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, _ := r.StartPublish("")

	ok := &fakeSender{}
	failing := &fakeSender{err: errors.New("send failed")}
	subOK, err := r.Subscribe(id, ok, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe ok: %v", err)
	}
	subFail, err := r.Subscribe(id, failing, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe failing: %v", err)
	}

	d := chunkDgram(t, false, 1, 0, 1, "delta")
	pub.HandleDatagram(d)
	kf := keyframeMsg(t, 2, "vp8", "kf")
	ingestKeyframe(t, pub, kf)
	waitKeyframes(t, ok, 1)
	waitFor(t, 5*time.Second, func() bool { return len(ok.received()) == 1 }, "delta delivered")
	waitFor(t, 5*time.Second, func() bool {
		return singleBroadcastStats(t, r).SendErrors >= 1
	}, "send error to be counted")

	st := singleBroadcastStats(t, r)
	if st.EgressDatagramBytes != uint64(len(d)) {
		t.Errorf("EgressDatagramBytes = %d, want %d (only the successful send)", st.EgressDatagramBytes, len(d))
	}
	// The failing subscriber also received the keyframe attempt: its fake
	// stream write succeeds (kfWriteErr unset), so both got the keyframe.
	waitKeyframes(t, failing, 1)
	waitFor(t, 5*time.Second, func() bool {
		return singleBroadcastStats(t, r).EgressKeyframeBytes == uint64(2*len(kf))
	}, "keyframe egress bytes to be counted")

	// Folding: closing subscribers must not lose any of it.
	subOK.Close()
	subFail.Close()
	st = singleBroadcastStats(t, r)
	if st.SendErrors != 1 {
		t.Errorf("SendErrors after close = %d, want 1", st.SendErrors)
	}
	if st.EgressDatagramBytes != uint64(len(d)) || st.EgressKeyframeBytes != uint64(2*len(kf)) {
		t.Errorf("egress bytes after close = %d/%d, want %d/%d",
			st.EgressDatagramBytes, st.EgressKeyframeBytes, len(d), 2*len(kf))
	}
	rs := r.Stats()
	if rs.Totals.SendErrors != 1 || rs.Totals.EgressKeyframeBytes != uint64(2*len(kf)) {
		t.Errorf("totals = %+v, want sendErrors 1 and egressKeyframeBytes %d", rs.Totals, 2*len(kf))
	}
	pub.Close()
}

func TestSubscriberDetailsInStats(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, _ := r.StartPublish("")
	defer pub.Close()

	f1, f2 := &fakeSender{}, &fakeSender{}
	s1, err := r.Subscribe(id, f1, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe 1: %v", err)
	}
	defer s1.Close()
	s2, err := r.Subscribe(id, f2, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe 2: %v", err)
	}
	defer s2.Close()

	st := singleBroadcastStats(t, r)
	if len(st.SubscriberDetails) != 2 {
		t.Fatalf("SubscriberDetails = %d entries, want 2", len(st.SubscriberDetails))
	}
	k1, k2 := st.SubscriberDetails[0].Key, st.SubscriberDetails[1].Key
	if k1 == "" || k2 == "" || k1 == k2 {
		t.Errorf("subscriber keys = %q, %q: want non-empty and distinct", k1, k2)
	}

	// Keys are stable across polls (that's what makes a slow viewer
	// watchable across /statusz refreshes).
	again := singleBroadcastStats(t, r)
	got := map[string]bool{}
	for _, d := range again.SubscriberDetails {
		got[d.Key] = true
	}
	if !got[k1] || !got[k2] {
		t.Errorf("keys changed across polls: first %q/%q, then %v", k1, k2, got)
	}
}

// docs/75 RU0 (docs/57 WU0): leg-A loss in frames. One frame that never
// arrived and one that arrived missing two of its chunks are two frames a
// viewer cannot decode — not "1 lost frame + 2 lost chunks" summed into a
// number of no unit. Each ratio's population is counted from the same
// finalized frames as its losses.
func TestIngressWindowCountsDamagedFramesAndTheirPopulation(t *testing.T) {
	var w ingressWindow
	var got ingressTally
	// Frame 1 complete (4 chunks), frame 2 never arrives, frame 3 arrives
	// with chunks 1 and 3 of 4 missing, frame 4 is a one-chunk frame.
	for idx := 0; idx < 4; idx++ {
		got.add(w.observeChunk(1, idx, 4))
	}
	got.add(w.observeChunk(3, 0, 4))
	got.add(w.observeChunk(3, 2, 4))
	got.add(w.observeChunk(4, 0, 1))
	// Slide frames 1..4 out of the window with complete one-chunk frames.
	for id := uint32(5); id <= 4+ingressWindowFrames; id++ {
		got.add(w.observeChunk(id, 0, 1))
	}
	// Frames 1..4 have been finalized; the rest are still in the window.
	want := ingressTally{
		framesLost:     1, // frame 2
		framesDamaged:  1, // frame 3
		framesExpected: 4, // frames 1..4: the frameID span
		chunksLost:     2, // frame 3's chunks 1 and 3
		chunksExpected: 9, // 4 + 4 + 1: chunks of the frames that arrived
	}
	if got != want {
		t.Errorf("tally = %+v, want %+v", got, want)
	}
	if lost := got.framesLost + got.framesDamaged; lost != 2 {
		t.Errorf("frames a viewer lost = %d, want 2 (one missing, one damaged)", lost)
	}
}

func TestIngressDamagedFramesReachBroadcastAndTotalStats(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	_, pub, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	// Frame 1 arrives with chunk 1 of 3 missing; frame 2 never arrives;
	// frame 3 is a keyframe stream (one chunk); then slide them out.
	pub.HandleDatagram(chunkDgram(t, false, 1, 0, 3, "d"))
	pub.HandleDatagram(chunkDgram(t, false, 1, 2, 3, "d"))
	ingestKeyframe(t, pub, keyframeMsg(t, 3, "vp8", "kf"))
	for fid := uint32(4); fid <= 3+ingressWindowFrames; fid++ {
		pub.HandleDatagram(chunkDgram(t, false, fid, 0, 1, "d"))
	}
	st := singleBroadcastStats(t, r)
	if st.IngressFramesLost != 1 || st.IngressFramesDamaged != 1 || st.IngressFramesExpected != 3 {
		t.Errorf("frames lost/damaged/expected = %d/%d/%d, want 1/1/3",
			st.IngressFramesLost, st.IngressFramesDamaged, st.IngressFramesExpected)
	}
	if st.IngressChunksLost != 1 || st.IngressChunksExpected != 4 {
		t.Errorf("chunks lost/expected = %d/%d, want 1/4", st.IngressChunksLost, st.IngressChunksExpected)
	}
	tot := r.Stats().Totals
	if tot.IngressFramesDamaged != 1 || tot.IngressFramesExpected != 3 || tot.IngressChunksExpected != 4 {
		t.Errorf("totals damaged/expected/chunksExpected = %d/%d/%d, want 1/3/4",
			tot.IngressFramesDamaged, tot.IngressFramesExpected, tot.IngressChunksExpected)
	}
	if tot.EdgeIngressFramesDamaged != 0 || tot.EdgeIngressFramesExpected != 0 {
		t.Errorf("an origin hub's loss leaked into the edge leg: %+v", tot)
	}
}

// docs/77 D16: a PoP's uplink leg (docs/76) holds the home hub's publisher
// slot, so its ingress window measures the venue's internet line, not a
// broadcaster's uplink. It is its own leg — in /statusz, which says the
// publisher is a PoP leg, and in the totals, which keep it out of the
// broadcaster figures — and the window's past survives the publisher
// leaving under the leg it was measured on.
func TestAPopLegsIngressIsItsOwnLeg(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	pub.SetKind(PublisherKindPopLeg)
	// Frame 2 never arrives; slide it out of the window.
	pub.HandleDatagram(chunkDgram(t, false, 1, 0, 1, "d"))
	for fid := uint32(3); fid <= 2+ingressWindowFrames; fid++ {
		pub.HandleDatagram(chunkDgram(t, false, fid, 0, 1, "d"))
	}
	st := singleBroadcastStats(t, r)
	if st.PublisherKind != PublisherKindPopLeg {
		t.Errorf("PublisherKind = %q, want %q", st.PublisherKind, PublisherKindPopLeg)
	}
	if st.IngressFramesLost != 1 {
		t.Errorf("the broadcast still reports its own window: IngressFramesLost = %d, want 1", st.IngressFramesLost)
	}
	tot := r.Stats().Totals
	if tot.IngressFramesLost != 0 || tot.IngressFramesExpected != 0 {
		t.Errorf("a PoP leg's loss leaked into the broadcaster leg: %+v", tot)
	}
	if tot.PopLegIngressFramesLost != 1 || tot.PopLegIngressFramesExpected == 0 {
		t.Errorf("pop-leg totals lost/expected = %d/%d, want 1/>0",
			tot.PopLegIngressFramesLost, tot.PopLegIngressFramesExpected)
	}

	// The leg leaves; a broadcaster reclaims the slot. What the PoP leg lost
	// stays the PoP leg's, and the broadcaster starts clean.
	pub.Close()
	if s := singleBroadcastStats(t, r); s.PublisherKind != "" {
		t.Errorf("PublisherKind after the leg left = %q, want empty", s.PublisherKind)
	}
	if _, _, err = r.StartPublish(id); err != nil {
		t.Fatalf("StartPublish reclaim: %v", err)
	}
	tot = r.Stats().Totals
	if tot.PopLegIngressFramesLost != 1 || tot.IngressFramesLost != 0 {
		t.Errorf("after the hand-back: pop-leg lost %d, broadcaster lost %d; want 1, 0",
			tot.PopLegIngressFramesLost, tot.IngressFramesLost)
	}
}

// pathStatsSender is a fakeSender whose transport reports PathStats (R87 SG0).
type pathStatsSender struct {
	fakeSender
	ps PathStats
}

func (p *pathStatsSender) PathStats() (PathStats, bool) { return p.ps, true }

// R87 SG0 (docs/91 §4): a connection's own RTT and loss reach /statusz when
// its transport reports them, and are omitted when it doesn't.
func TestSubscriberDetailsCarryPathStats(t *testing.T) {
	r := NewRegistry(discardLog, Options{})
	id, pub, _ := r.StartPublish("")
	defer pub.Close()

	withStats := &pathStatsSender{ps: PathStats{
		SmoothedRTT: 41500 * time.Microsecond, MinRTT: 40 * time.Millisecond,
		BytesSent: 123456, PacketsSent: 1000, PacketsLost: 5,
	}}
	s1, err := r.Subscribe(id, withStats, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe with stats: %v", err)
	}
	defer s1.Close()
	s2, err := r.Subscribe(id, &fakeSender{}, SubscribeSpec{})
	if err != nil {
		t.Fatalf("Subscribe without stats: %v", err)
	}
	defer s2.Close()

	tests := []struct {
		name string
		key  string
		want SubscriberStats
	}{
		{"reporting transport", s1.statsKey, SubscriberStats{
			PathSRTTMs: 41.5, PathMinRTTMs: 40, PathBytesSent: 123456, PathPacketsSent: 1000, PathPacketsLost: 5,
		}},
		{"silent transport", s2.statsKey, SubscriberStats{}},
	}
	st := singleBroadcastStats(t, r)
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			for _, d := range st.SubscriberDetails {
				if d.Key != tc.key {
					continue
				}
				got := [5]any{d.PathSRTTMs, d.PathMinRTTMs, d.PathBytesSent, d.PathPacketsSent, d.PathPacketsLost}
				want := [5]any{tc.want.PathSRTTMs, tc.want.PathMinRTTMs, tc.want.PathBytesSent, tc.want.PathPacketsSent, tc.want.PathPacketsLost}
				if got != want {
					t.Errorf("path stats = %v, want %v", got, want)
				}
				return
			}
			t.Fatalf("no subscriber detail with key %q", tc.key)
		})
	}
}
