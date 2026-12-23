package hub

// R21 DV5 (docs/26 Decision 8): audio gets its OWN ring, indexed by time, with
// its cursor slaved to the video cursor. Audio and video do not map 1:1 and
// must not be made to — a GOP exists because a delta frame is undecodable
// without its keyframe, and audio has no such structure.

import (
	"bytes"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

func TestDVRAudioRingReplaysInOrder(t *testing.T) {
	r := NewDVRAudioRing(DVROptions{Window: time.Minute, MaxBytes: 1 << 20})
	t0 := time.Now()
	for i := range 5 {
		r.Append([]byte(fmt.Sprintf("a%02d", i)), t0.Add(time.Duration(i)*20*time.Millisecond))
	}
	c := r.Read(DVRAudioCursor{}).oldest
	for i := range 5 {
		v := r.Read(c)
		if v.state != dvrRecordReady {
			t.Fatalf("packet %d missing", i)
		}
		if want := fmt.Sprintf("a%02d", i); !bytes.Equal(v.data, []byte(want)) {
			t.Fatalf("packet %d = %q, want %q", i, v.data, want)
		}
		c = c.Next()
	}
	if v := r.Read(c); v.state != dvrPending {
		t.Error("ring yielded a 6th packet")
	}
}

func TestDVRAudioRingOwnsItsBytesAndEvicts(t *testing.T) {
	r := NewDVRAudioRing(DVROptions{Window: 100 * time.Millisecond, MaxBytes: 1 << 20})
	t0 := time.Now()
	pkt := []byte("LIVE")
	r.Append(pkt, t0)
	for i := range pkt {
		pkt[i] = 'X'
	}
	got := r.Read(r.Read(DVRAudioCursor{}).oldest).data
	if !bytes.Equal(got, []byte("LIVE")) {
		t.Errorf("packet = %q, want LIVE — the ring aliased the caller's buffer", got)
	}
	// Past the window the old packets go.
	for i := range 20 {
		r.Append([]byte("x"), t0.Add(time.Duration(i+1)*50*time.Millisecond))
	}
	if v := r.Read(DVRAudioCursor{}); v.state != dvrEvicted {
		t.Error("a cursor into evicted audio still resolved")
	}
}

// The load-bearing coupling (docs/26 Decision 8b). Audio is ~4% of the
// bitrate, so after a stall it catches up almost instantly while video is
// still draining. The viewer holds audio against the video schedule and its
// jitter buffer overflow-drops anything arriving far ahead — so an unthrottled
// audio cursor would have the relay rescue the audio and the viewer bin it.
func TestDVRAudioCursorIsHeldToTheVideoCursor(t *testing.T) {
	r := NewDVRAudioRing(DVROptions{Window: time.Minute, MaxBytes: 1 << 20})
	t0 := time.Now()
	for i := range 100 {
		r.Append([]byte("pkt"), t0.Add(time.Duration(i)*20*time.Millisecond))
	}
	// The video cursor is a second behind the newest audio.
	videoAt := t0
	c := r.Read(DVRAudioCursor{}).oldest
	sent := 0
	for {
		v := r.Read(c)
		if v.state != dvrRecordReady || !r.DueFor(v.at, videoAt, AudioSkewBudget) {
			break
		}
		sent++
		c = c.Next()
	}
	if sent == 0 {
		t.Fatal("nothing was released; audio must track the video cursor, not stop dead")
	}
	// Everything sent must be within the skew budget of the video cursor.
	maxAhead := time.Duration(sent) * 20 * time.Millisecond
	if maxAhead > AudioSkewBudget+40*time.Millisecond {
		t.Errorf("audio ran %v ahead of video, want <= %v", maxAhead, AudioSkewBudget)
	}
}

// End to end: a DVR subscriber with audio enabled keeps its audio across a
// stall, on its own stream, and never behind the video carrier.
func TestDVRAudioSurvivesAStall(t *testing.T) {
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
	f.setCarBlock(block)
	if _, err := r.subscribeDVR(id, f, 3000, 0, ""); err != nil {
		t.Fatalf("subscribeDVR: %v", err)
	}

	const packets = 30
	for g := range 3 {
		ingestKeyframe(t, p, keyframeMsg(t, uint32(g*100), "vp8", "KEY"))
		p.HandleDatagram(chunkDgram(t, false, uint32(g*100+1), 0, 1, "d"))
		for i := range packets / 3 {
			p.HandleDatagram(audioDgram(t, uint32(g*10+i), fmt.Sprintf("op%d-%d", g, i)))
		}
	}
	close(block)

	waitFor(t, 10*time.Second, func() bool {
		n := 0
		for _, rec := range f.carrierRecords(t) {
			if len(rec) >= 2 && rec[1] == wire.TypeAudioFrame {
				n++
			}
		}
		return n == packets
	}, "every audio packet to survive the stall")
}

func audioRecordCount(t *testing.T, f *fakeSender) int {
	t.Helper()
	n := 0
	for _, rec := range f.carrierRecords(t) {
		if len(rec) >= 2 && rec[1] == wire.TypeAudioFrame {
			n++
		}
	}
	return n
}

// The audio cursor is held to where the video cursor IS, not to the start of
// the GOP it is in: measured from there, everything more than the skew budget
// into a GOP waited for the next keyframe, so on a 2 s GOP (OBS through the
// WHIP gateway) a healthy viewer's audio arrived in one burst per GOP. A video
// lane with nothing left to send holds nothing back either: a static screen
// sends no frames at all.
func TestDVRAudioIsNotHeldBackAtTheLiveEdge(t *testing.T) {
	for name, frames := range map[string]bool{"long GOP": true, "static screen": false} {
		t.Run(name, inBubble(func(t *testing.T) {
			r := NewRegistry(discardLog, Options{
				DVR:      DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
				DVRAudio: true,
			})
			endAllAtCleanup(t, r)
			id, p, err := r.StartPublish("")
			if err != nil {
				t.Fatalf("StartPublish: %v", err)
			}
			f := &fakeSender{}
			if _, err := r.subscribeDVR(id, f, 3000, 0, ""); err != nil {
				t.Fatalf("subscribeDVR: %v", err)
			}
			ingestKeyframe(t, p, keyframeMsg(t, 0, "vp8", "KEY"))
			for i := range 100 { // 2 s into the GOP
				p.HandleDatagram(audioDgram(t, uint32(i), "opus"))
				if frames {
					p.HandleDatagram(chunkDgram(t, false, uint32(i+1), 0, 1, "d"))
				}
				time.Sleep(20 * time.Millisecond)
				// The gate re-checks every dvrRetryFloor, so a packet may
				// take one more round.
				if got := audioRecordCount(t, f); got < i-2 {
					t.Fatalf("%d of %d audio packets delivered %d ms into the GOP", got, i+1, (i+1)*20)
				}
			}
		}))
	}
}

// The hold itself: while a video write is stuck, audio runs at most the skew
// budget past the record the cursor is stuck on (Decision 8b), then catches up.
func TestDVRAudioWaitsForAStuckVideoCursor(t *testing.T) {
	synctest.Test(t, testDVRAudioWaitsForAStuckVideoCursor)
}

func testDVRAudioWaitsForAStuckVideoCursor(t *testing.T) {
	r := NewRegistry(discardLog, Options{
		DVR:      DVROptions{Window: 30 * time.Second, MaxBytes: 1 << 20},
		DVRAudio: true,
	})
	endAllAtCleanup(t, r)
	id, p, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	f := &fakeSender{carBlockVideoOnly: true}
	if _, err := r.subscribeDVR(id, f, 3000, 0, ""); err != nil {
		t.Fatalf("subscribeDVR: %v", err)
	}
	ingestKeyframe(t, p, keyframeMsg(t, 0, "vp8", "KEY"))
	time.Sleep(time.Second) // caught up, and well into the GOP
	block := make(chan struct{})
	f.setCarBlock(block)
	const packets = 100
	for i := range packets {
		p.HandleDatagram(chunkDgram(t, false, uint32(i+1), 0, 1, "d"))
		p.HandleDatagram(audioDgram(t, uint32(i), "opus"))
		time.Sleep(20 * time.Millisecond)
	}
	budget := int(AudioSkewBudget / (20 * time.Millisecond))
	if got := audioRecordCount(t, f); got < budget-1 || got > budget+2 {
		t.Errorf("%d audio packets sent past a stuck video cursor, want about %d", got, budget)
	}
	close(block)
	time.Sleep(time.Second)
	if got := audioRecordCount(t, f); got != packets {
		t.Errorf("%d of %d audio packets once the video caught up", got, packets)
	}
}
