package hub

import (
	"bytes"
	"strings"
	"testing"
	"testing/synctest"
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
	first, err := r.subscribeDVR(id, &fakeSender{}, 3000, 0, "")
	if err != nil {
		t.Fatalf("subscribeDVR: %v", err)
	}
	second, err := r.subscribeDVR(id, &fakeSender{}, 3000, 0, "")
	if err != nil {
		t.Fatalf("subscribeDVR: %v", err)
	}
	// A live-edge viewer keeps the hub populated and must not keep the ring.
	if _, err := r.Subscribe(id, &fakeSender{}, SubscribeSpec{}); err != nil {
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
	if _, err := r.subscribeDVR(id, f, 3000, 0, ""); err != nil {
		t.Fatalf("subscribeDVR after the free: %v", err)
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
	if _, err := lb.r.subscribeDVR(lb.id, &fakeSender{}, 1000, 0, ""); err != nil {
		t.Fatalf("subscribeDVR: %v", err)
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
	if v := ring.Read(ring.NewCursor()); v.state != dvrPending {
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
	sub, err := r.subscribeDVR(id, f, 3000, 0, "")
	if err != nil {
		t.Fatalf("subscribeDVR: %v", err)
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
	sub, err := r.subscribeDVR(id, f, 3000, 0, "")
	if err != nil {
		t.Fatalf("subscribeDVR: %v", err)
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

// A keyframe the catch-up pacer refuses is a wait for tokens, not for data:
// the drain used to park until the next append, so with the broadcaster gone
// quiet its backlog was never sent, and the append that ended the silence
// found DVRProgressTimeout expired and evicted a viewer whose link was fine.
func TestDVRPacedKeyframeIsRetriedWithoutAnAppend(t *testing.T) {
	synctest.Test(t, testDVRPacedKeyframeIsRetriedWithoutAnAppend)
}

func testDVRPacedKeyframeIsRetriedWithoutAnAppend(t *testing.T) {
	r := NewRegistry(discardLog, Options{
		DVR:           DVROptions{Window: 30 * time.Second, MaxBytes: 8 << 20},
		DVRMaxCatchup: 1,
	})
	endAllAtCleanup(t, r)
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	big := strings.Repeat("K", 20000)
	ingestKeyframe(t, p, keyframeMsg(t, 0, "vp8", big))
	f := &fakeSender{kfBlock: make(chan struct{})}
	if _, err := r.subscribeDVR(id, f, 3000, 0, ""); err != nil {
		t.Fatalf("subscribeDVR: %v", err)
	}
	const gops = 6
	for g := 1; g < gops; g++ {
		time.Sleep(150 * time.Millisecond)
		ingestKeyframe(t, p, keyframeMsg(t, uint32(g*100), "vp8", big))
	}
	close(f.kfBlock) // the link recovers; the broadcaster is now silent

	time.Sleep(10 * time.Second)
	if got := len(f.receivedKeyframes()); got != gops {
		t.Errorf("%d of %d keyframes after 10 s of a healthy link", got, gops)
	}
	ingestKeyframe(t, p, keyframeMsg(t, gops*100, "vp8", "K"))
	time.Sleep(time.Second)
	if code, closed := f.getCloseInfo(); closed {
		t.Errorf("a healthy viewer was closed with %d when the broadcaster came back", code)
	}
}

// A new publisher session starts a new frameID space, so a joiner between the
// claim and the new session's first keyframe is primed with nothing, as on
// every other delivery mode (docs/07). The ring handed it the previous
// session's keyframe. A viewer already on the ring keeps the seconds it has
// not been sent yet.
func TestDVRJoinerAfterAReclaimGetsNoStaleKeyframe(t *testing.T) {
	for name, endSession := range map[string]func(r *Registry, id string, p *Publisher) *Publisher{
		"reclaim": func(r *Registry, id string, p *Publisher) *Publisher {
			p.Close()
			_, next, err := r.ResumePublish(id)
			if err != nil {
				t.Fatalf("ResumePublish: %v", err)
			}
			return next
		},
		"edge upstream lost": func(r *Registry, id string, p *Publisher) *Publisher {
			r.InvalidatePrimes(id)
			return p
		},
	} {
		t.Run(name, inBubble(func(t *testing.T) {
			r := NewRegistry(discardLog, Options{
				DVR: DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
			})
			endAllAtCleanup(t, r)
			id, p, err := r.StartPublish("")
			if err != nil {
				t.Fatalf("StartPublish: %v", err)
			}
			ingestKeyframe(t, p, keyframeMsg(t, 100, "vp8", "OLD"))
			stalled := &fakeSender{}
			block := make(chan struct{})
			stalled.setCarBlock(block)
			if _, err := r.subscribeDVR(id, stalled, 3000, 0, ""); err != nil {
				t.Fatalf("subscribeDVR: %v", err)
			}
			p.HandleDatagram(chunkDgram(t, false, 101, 0, 1, "old tail"))

			p = endSession(r, id, p)
			joiner := &fakeSender{}
			if _, err := r.subscribeDVR(id, joiner, 3000, 0, ""); err != nil {
				t.Fatalf("subscribeDVR: %v", err)
			}
			synctest.Wait()
			if got := len(joiner.receivedKeyframes()); got != 0 {
				t.Errorf("the joiner was sent %d keyframes of a session that is over", got)
			}

			fresh := keyframeMsg(t, 1, "vp8", "NEW")
			ingestKeyframe(t, p, fresh)
			close(block)
			time.Sleep(time.Second)
			if got := joiner.receivedKeyframes(); len(got) != 1 || !bytes.Equal(got[0], fresh) {
				t.Errorf("the joiner has %d keyframes, want the new session's one", len(got))
			}
			if got := len(stalled.carrierRecords(t)); got != 1 {
				t.Errorf("the viewer already on the ring got %d of the 1 record it was owed", got)
			}
			if got := len(stalled.receivedKeyframes()); got != 2 {
				t.Errorf("the viewer already on the ring got %d keyframes, want both sessions'", got)
			}
		}))
	}
}
