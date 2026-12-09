package hub

import (
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// docs/26 Decision 11: the ring is allocated lazily and FREED WITH THE LAST
// DVR SUBSCRIBER. Before this test the ring was cleared only when the hub was
// removed, so one viewer who tried ?buffer= for ten seconds left every later
// datagram of the broadcast copied into a ring nobody read, under the
// registry lock.
func TestDVRRingIsFreedWithTheLastDVRSubscriber(t *testing.T) {
	r := NewRegistry(discardLog, Options{
		DVR:      DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
		DVRAudio: true,
	})
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	first, err := r.SubscribeDVR(id, &fakeSender{}, 3000, 0, "")
	if err != nil {
		t.Fatalf("SubscribeDVR: %v", err)
	}
	second, err := r.SubscribeDVR(id, &fakeSender{}, 3000, 0, "")
	if err != nil {
		t.Fatalf("SubscribeDVR: %v", err)
	}
	// A live-edge viewer keeps the hub populated and must not keep the ring.
	if _, err := r.Subscribe(id, &fakeSender{}); err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	ingestKeyframe(t, p, keyframeMsg(t, 1, "vp8", "KEY"))
	p.HandleDatagram(chunkDgram(t, false, 2, 0, 1, "delta"))

	rings := func() (video, audio bool) {
		r.mu.Lock()
		defer r.mu.Unlock()
		b := r.hubs[id]
		return b.dvr != nil, b.dvrAudio != nil
	}

	first.Close()
	if video, audio := rings(); !video || !audio {
		t.Fatalf("rings freed while a DVR subscriber remains: video=%v audio=%v", video, audio)
	}

	second.Close()
	if video, audio := rings(); video || audio {
		t.Fatalf("rings survived the last DVR subscriber: video=%v audio=%v", video, audio)
	}
	if got := r.Stats().Broadcasts[r.ObfuscateID(id)].DVRRingBytes; got != 0 {
		t.Errorf("dvrRingBytes = %d after the last DVR subscriber left, want 0", got)
	}

	// The broadcast goes on; a later DVR joiner gets a fresh ring, seeded
	// from the cached keyframe like the first one was.
	p.HandleDatagram(chunkDgram(t, false, 3, 0, 1, "delta2"))
	f := &fakeSender{}
	if _, err := r.SubscribeDVR(id, f, 3000, 0, ""); err != nil {
		t.Fatalf("SubscribeDVR after the free: %v", err)
	}
	waitFor(t, 10*time.Second, func() bool { return len(f.receivedKeyframes()) >= 1 },
		"a DVR joiner after the free to be primed from the cached keyframe")
}

// The moderation kill's purge (removeBroadcast) must empty the rings, not
// just drop the hub's pointers to them: every DVR subscriber holds the ring
// itself and keeps draining it until its own turn in the close loop, so a
// ring that still has content replays the killed broadcast to a session
// that is not closed yet.
func TestTerminateBroadcastEmptiesTheRingsCursorsHold(t *testing.T) {
	lb := newLiveBroadcast(t, Options{DVRAudio: true, BroadcastGrace: time.Hour})
	if _, err := lb.r.SubscribeDVR(lb.id, &fakeSender{}, 1000, 0, ""); err != nil {
		t.Fatalf("SubscribeDVR: %v", err)
	}
	ingestKeyframe(t, lb.pub, keyframeMsg(t, 1, "avc1.42E01F", "keyframe-payload"))
	lb.pub.HandleDatagram(chunkDgram(t, false, 2, 0, 1, "delta"))
	lb.pub.HandleDatagram(audioDgram(t, 1, "opus"))

	b := lb.hubFor(t)
	lb.r.mu.Lock()
	ring, audio := b.dvr, b.dvrAudio
	lb.r.mu.Unlock()
	if ring == nil || audio == nil || ring.Gops() == 0 || audio.Bytes() == 0 {
		t.Fatal("test setup did not fill the rings")
	}

	if !lb.r.TerminateBroadcast(lb.id, terminateCode, "terminated by operator") {
		t.Fatal("TerminateBroadcast = false")
	}
	if ring.Gops() != 0 || ring.Bytes() != 0 {
		t.Errorf("the video ring still holds %d GOPs (%d bytes) after the kill", ring.Gops(), ring.Bytes())
	}
	if audio.Bytes() != 0 {
		t.Errorf("the audio ring still holds %d bytes after the kill", audio.Bytes())
	}
	if _, ok := ring.Keyframe(ring.NewCursor()); ok {
		t.Error("a cursor can still read a keyframe from the killed broadcast's ring")
	}
}

// CODE-REVIEW "counters survive their owner": Close folds a subscriber's
// counters only after its drains have finished. A DVR subscriber's control
// sideband was started with a bare `go` and joined by nothing, so Close
// returned (and folded) while that goroutine was still sending, and whatever
// it counted afterwards was lost.
func TestDVRCloseWaitsForTheControlSideband(t *testing.T) {
	r := NewRegistry(discardLog, Options{
		DVR: DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
	})
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	block := make(chan struct{})
	f := &fakeSender{block: block} // the control datagram's send parks
	sub, err := r.SubscribeDVR(id, f, 3000, 0, "")
	if err != nil {
		t.Fatalf("SubscribeDVR: %v", err)
	}
	mapping := wire.AppendClockMapping(nil, 1234)
	p.HandleDatagram(mapping)
	// The sideband has taken the datagram off the queue and is in the send.
	waitFor(t, 10*time.Second, func() bool { return len(sub.queue) == 0 },
		"the control sideband to pick the datagram up")

	closed := make(chan struct{})
	go func() {
		sub.Close()
		close(closed)
	}()
	select {
	case <-closed:
		t.Fatal("Close returned while the control sideband was still sending")
	case <-time.After(200 * time.Millisecond):
	}

	close(block)
	select {
	case <-closed:
	case <-time.After(10 * time.Second):
		t.Fatal("Close never returned")
	}
	var want uint64
	for _, d := range f.received() {
		want += uint64(len(d))
	}
	if got := r.Stats().Broadcasts[r.ObfuscateID(id)].EgressDatagramBytes; want == 0 || got != want {
		t.Errorf("egressDatagramBytes = %d, want %d: the sideband's last send was folded away", got, want)
	}
}

// Close waits for the DVR audio drain (so its counters are folded), which
// means it must also be able to end that drain's write: an audio record
// parked on a congested stream held Close until the write deadline, and a
// broadcast's subscribers are closed one after another.
func TestDVRCloseCancelsABlockedAudioWrite(t *testing.T) {
	r := NewRegistry(discardLog, Options{
		DVR:      DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
		DVRAudio: true,
	})
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	f := &fakeSender{}
	block := make(chan struct{})
	defer close(block)
	sub, err := r.SubscribeDVR(id, f, 3000, 0, "")
	if err != nil {
		t.Fatalf("SubscribeDVR: %v", err)
	}
	ingestKeyframe(t, p, keyframeMsg(t, 1, "vp8", "KEY"))
	p.HandleDatagram(chunkDgram(t, false, 2, 0, 1, "d"))
	waitFor(t, 10*time.Second, func() bool { return len(f.carrierRecords(t)) >= 1 }, "the video cursor to be placed")

	// From here every carrier write parks; the next audio packet's does.
	f.setCarBlock(block)
	// Each run measures from a write that has only just parked, so nearly
	// the whole write deadline is still ahead of it.
	p.HandleDatagram(audioDgram(t, 1, "opus"))
	time.Sleep(50 * time.Millisecond)

	start := time.Now()
	sub.Close()
	if took := time.Since(start); took > CarrierWriteTimeout/2 {
		t.Fatalf("Close took %v with an audio write parked: it waited out the write deadline (%v) instead of cancelling the stream",
			took, CarrierWriteTimeout)
	}
}
