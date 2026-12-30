package pubsim

import (
	"os"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
	"github.com/Tuhis/gawk/gawk-server/publisher"
)

// A clip file carries its own frame rate, so -file needs no matching -fps.
func TestLoadClipReadsFramesAndRate(t *testing.T) {
	c, err := LoadClip(fixture.TS)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.AUs) != 60 || !c.AUs[0].Keyframe {
		t.Errorf("got %d AUs, first keyframe %v; want 60 starting on a keyframe", len(c.AUs), c.AUs[0].Keyframe)
	}
	if c.Fps != 30 || c.Period != 2*time.Second {
		t.Errorf("fps = %d, period = %v; want 30, 2s", c.Fps, c.Period)
	}
	if len(c.Packets) != 0 {
		t.Errorf("a silent clip has %d audio packets", len(c.Packets))
	}
}

// Real mpegtsmux output with H.264 and Opus in one program: the packets come
// out on the picture's timeline.
func TestLoadClipReadsAudio(t *testing.T) {
	ts, err := os.ReadFile("mpegts/testdata/opus-h264-na1.ts")
	if err != nil {
		t.Fatal(err)
	}
	c, err := LoadClip(ts)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Packets) == 0 {
		t.Fatal("no audio packets")
	}
	for i, p := range c.Packets {
		if p.TimestampUs >= uint64(c.Period.Microseconds()) {
			t.Errorf("packet %d at %d us is outside the %v loop", i, p.TimestampUs, c.Period)
		}
		if i > 0 && p.TimestampUs-c.Packets[i-1].TimestampUs != 20_000 {
			t.Errorf("packet %d is %d us after the one before it, want 20000", i, p.TimestampUs-c.Packets[i-1].TimestampUs)
		}
	}
}

// B-frames make the decode order differ from the presentation order, which the
// protocol does not carry: such a clip would play its frames shuffled.
func TestClipOffsetsRejectWhatWouldPlayWrong(t *testing.T) {
	const f = 3000 // one frame at 30 fps, 90 kHz
	for name, pts := range map[string][]uint64{
		"b-frames":              {0, 3 * f, f, 2 * f},
		"repeated pts":          {0, f, f},
		"one frame":             {0},
		"no frames":             nil,
		"over a second a frame": {0, 200_000, 400_000},
	} {
		if _, fps, _, err := clipOffsets(pts); err == nil {
			t.Errorf("%s: accepted at %d fps", name, fps)
		}
	}
	// 59.94 fps: real recordings are rarely an exact integer rate. The loop
	// keeps the real length even though the reported rate is rounded.
	pts := make([]uint64, 600)
	for i := range pts {
		pts[i] = uint64(i) * 90_000 * 1001 / 60_000
	}
	_, fps, period, err := clipOffsets(pts)
	if err != nil || fps != 60 {
		t.Errorf("59.94 fps clip = %d, %v; want 60", fps, err)
	}
	if want := 10_010 * time.Millisecond; period < want-time.Millisecond || period > want+time.Millisecond {
		t.Errorf("59.94 fps clip lasts %v, want %v", period, want)
	}
	// The 33-bit PTS clock may wrap inside a clip.
	const wrap = uint64(1) << 33
	if _, fps, _, err := clipOffsets([]uint64{wrap - 2*f, wrap - f, 0, f}); err != nil || fps != 30 {
		t.Errorf("wrapping clip = %d, %v; want 30", fps, err)
	}
}

func TestLoadClipRejectsNonTransportStream(t *testing.T) {
	if _, err := LoadClip([]byte("this is an mp4, honest")); err == nil {
		t.Fatal("accepted bytes that are not MPEG-TS")
	}
}

// wallClock reads the bubble's fake time, as the engine's clock reads real time.
type wallClock struct{ start time.Time }

func (c wallClock) NowUs() uint64 { return uint64(time.Since(c.start).Microseconds()) }

// testClip is 100 ms of 30 fps video (3 frames) with 20 ms audio packets.
// 100 ms is no multiple of the frame time, which is where two lanes looping on
// their own would part ways.
func testClip() *Clip {
	c := &Clip{Fps: 30, Period: 100 * time.Millisecond}
	for i := range 3 {
		c.AUs = append(c.AUs, publisher.AccessUnit{Data: []byte{byte(i)}, Keyframe: i == 0, TimestampUs: uint64(i) * 33_333})
	}
	for i := range 5 {
		c.Packets = append(c.Packets, publisher.AudioPacket{Data: []byte{byte(i)}, TimestampUs: uint64(i) * 20_000})
	}
	return c
}

// The point of the clip source: a demo runs for weeks, so sound and picture
// must be exactly as far apart in the last loop as in the first.
func TestClipLanesStayInStepAcrossLoops(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		src, err := ClipFactory(testClip())(publisher.MediaConfig{}, wallClock{time.Now()}, nil)
		if err != nil {
			t.Fatal(err)
		}
		frames, err := src.Start(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		audio := src.(publisher.AudioSource)
		const loops = 10_000
		done := make(chan struct{})
		go func() {
			defer close(done)
			for i := range loops * 5 {
				p := <-audio.Audio()
				if want := uint64(i) * 20_000; p.TimestampUs != want || p.Data[0] != byte(i%5) {
					t.Errorf("packet %d: stamp %d data %d, want %d, %d", i, p.TimestampUs, p.Data[0], want, i%5)
					return
				}
			}
		}()
		for i := range loops * 3 {
			au := <-frames
			if want := uint64(i/3)*100_000 + uint64(i%3)*33_333; au.TimestampUs != want || au.Data[0] != byte(i%3) {
				t.Errorf("frame %d: stamp %d data %d, want %d, %d", i, au.TimestampUs, au.Data[0], want, i%3)
				break
			}
		}
		<-done
		// Stop must return with nobody reading either lane.
		if err := src.Stop(); err != nil {
			t.Fatal(err)
		}
	})
}

// After the process was held up (a suspended host, a starved node) the clip
// carries on from there. Catching up would send the backlog as one burst.
func TestClipDoesNotCatchUpAfterAStall(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		clip := testClip()
		clip.Packets = nil
		src, err := ClipFactory(clip)(publisher.MediaConfig{}, wallClock{time.Now()}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := src.(publisher.AudioSource); ok {
			t.Error("a clip without sound offers an audio lane")
		}
		frames, err := src.Start(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		<-frames
		time.Sleep(time.Minute) // nobody reads: the source blocks
		start := time.Now()
		for range 30 {
			<-frames
		}
		if got := time.Since(start); got < 700*time.Millisecond {
			t.Errorf("30 frames (1 s of clip) came in %v after the stall", got)
		}
		if err := src.Stop(); err != nil {
			t.Fatal(err)
		}
	})
}
