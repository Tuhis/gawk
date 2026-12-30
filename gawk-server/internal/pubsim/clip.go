package pubsim

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/mpegts"
	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/opus"
	"github.com/Tuhis/gawk/gawk-server/publisher"
)

// Clip is a demuxed clip somebody else encoded (gawk-pubsim -file). Every
// TimestampUs is the offset from the clip's first frame.
type Clip struct {
	AUs []publisher.AccessUnit
	// Packets is the clip's Opus audio; empty for a silent clip.
	Packets []publisher.AudioPacket
	// Fps is the frame rate rounded to an integer, for stats. Playback
	// follows the timestamps.
	Fps int
	// Period is the length of one loop: the picture's.
	Period time.Duration
}

// LoadClip demuxes and checks a clip. Unlike the committed fixtures its
// encoder settings are unknown, so what would play wrong is refused here
// instead of showing up as a broken picture or silence in every viewer.
func LoadClip(ts []byte) (*Clip, error) {
	var packets []mpegts.AudioPacket
	aus, pts, err := demux(ts, func(p mpegts.AudioPacket) {
		p.Data = bytes.Clone(p.Data)
		packets = append(packets, p)
	})
	if err != nil {
		return nil, err
	}
	if len(pts) != len(aus) {
		return nil, fmt.Errorf("clip: %d of %d frames carry no timestamp", len(aus)-len(pts), len(aus))
	}
	offsets, fps, period, err := clipOffsets(pts)
	if err != nil {
		return nil, err
	}
	c := &Clip{AUs: aus, Fps: fps, Period: period}
	for i := range c.AUs {
		c.AUs[i].TimestampUs = offsets[i]
	}
	for i, p := range packets {
		// The one shape the wire announces (publisher.DefaultAudioFormat).
		toc, ok := opus.ParseTOC(p.Data)
		if !ok || !toc.Stereo || toc.DurationUs != publisher.AudioFrameMs*1000 {
			return nil, fmt.Errorf("clip: audio packet %d is not 20 ms of stereo Opus (ffmpeg -c:a libopus -ac 2 -frame_duration 20)", i)
		}
		if !p.HasPTS {
			return nil, fmt.Errorf("clip: audio packet %d carries no timestamp", i)
		}
		// Sound before the first frame or past the last has no place in the
		// loop. "Before" is a huge forward step in 33-bit arithmetic, so one
		// comparison drops both.
		off := ptsToUs((p.PTS - pts[0]) & ptsMask)
		if off < uint64(period.Microseconds()) {
			c.Packets = append(c.Packets, publisher.AudioPacket{Data: p.Data, TimestampUs: off})
		}
	}
	return c, nil
}

// ptsMask is the 33-bit range of a PES timestamp, which counts at 90 kHz.
const ptsMask = 1<<33 - 1

func ptsToUs(pts uint64) uint64 { return pts * 100 / 9 }

// clipOffsets turns the frames' timestamps, in decode order, into offsets from
// the first one, and derives the frame rate and the length of one loop.
// Timestamps that do not rise mean B-frames: the protocol assumes decode order
// is presentation order.
func clipOffsets(pts []uint64) (offsets []uint64, fps int, period time.Duration, err error) {
	if len(pts) < 2 {
		return nil, 0, 0, errors.New("clip: needs at least two frames")
	}
	offsets = make([]uint64, len(pts))
	var total uint64
	for i := 1; i < len(pts); i++ {
		// A step back is a huge forward step in 33-bit arithmetic.
		step := (pts[i] - pts[i-1]) & ptsMask
		if step == 0 || step > ptsMask/2 {
			return nil, 0, 0, fmt.Errorf("clip: frame %d is not shown after the one before it; encode without B-frames (ffmpeg -bf 0)", i)
		}
		total += step
		offsets[i] = ptsToUs(total)
	}
	steps := uint64(len(pts) - 1)
	fps = int((steps*90_000 + total/2) / total)
	if fps < 1 {
		return nil, 0, 0, errors.New("clip: slower than one frame a second")
	}
	// The last frame is shown for an average frame time.
	return offsets, fps, time.Duration(ptsToUs(total+total/steps)) * time.Microsecond, nil
}

// ClipFactory is Factory for a Clip: a source with an audio lane when the clip
// has sound, and the video-only type when it has none.
func ClipFactory(clip *Clip) publisher.MediaSourceFactory {
	return func(_ publisher.MediaConfig, clock publisher.Clock, _ *slog.Logger) (publisher.MediaSource, error) {
		s := &clipSource{
			clip:   clip,
			clock:  clock,
			frames: make(chan publisher.AccessUnit, 4),
			audio:  make(chan publisher.AudioPacket, 8),
			stop:   make(chan struct{}),
			done:   make(chan struct{}),
		}
		if len(clip.Packets) == 0 {
			return s, nil
		}
		return &clipAudioSource{s}, nil
	}
}

// maxClipLag is how late the clip may run before it carries on from now
// instead of catching up.
const maxClipLag = 500 * time.Millisecond

// clipSource loops a Clip. One goroutine plays both lanes from one schedule:
// two loops, each on its own ticker, would drift apart over a demo that runs
// for weeks, by the difference in the lanes' lengths every time round.
type clipSource struct {
	clip   *Clip
	clock  publisher.Clock
	frames chan publisher.AccessUnit
	audio  chan publisher.AudioPacket

	mu      sync.Mutex
	started bool
	stop    chan struct{}
	done    chan struct{}
}

// clipEvent is one thing to send: AUs[index], or Packets[index].
type clipEvent struct {
	offsetUs uint64
	index    int
	audio    bool
}

func (s *clipSource) Start(ctx context.Context) (<-chan publisher.AccessUnit, error) {
	s.mu.Lock()
	s.started = true
	s.mu.Unlock()

	events := make([]clipEvent, 0, len(s.clip.AUs)+len(s.clip.Packets))
	for i, au := range s.clip.AUs {
		events = append(events, clipEvent{offsetUs: au.TimestampUs, index: i})
	}
	for i, p := range s.clip.Packets {
		events = append(events, clipEvent{offsetUs: p.TimestampUs, index: i, audio: true})
	}
	slices.SortStableFunc(events, func(a, b clipEvent) int { return cmp.Compare(a.offsetUs, b.offsetUs) })

	go func() {
		defer close(s.done)
		defer close(s.frames)
		defer close(s.audio)
		timer := time.NewTimer(0)
		defer timer.Stop()
		// loopUs is when the current loop began, on the engine's clock.
		for loopUs := s.clock.NowUs(); ; loopUs += uint64(s.clip.Period.Microseconds()) {
			for _, ev := range events {
				at := loopUs + ev.offsetUs
				now := s.clock.NowUs()
				if now > at+uint64(maxClipLag.Microseconds()) {
					loopUs += now - at
					at = now
				}
				if at > now {
					timer.Reset(time.Duration(at-now) * time.Microsecond)
					select {
					case <-timer.C:
					case <-s.stop:
						return
					case <-ctx.Done():
						return
					}
				}
				if ev.audio {
					p := s.clip.Packets[ev.index]
					p.TimestampUs = at
					select {
					case s.audio <- p:
					default: // a stuck audio lane must not hold up the picture
					}
					continue
				}
				au := s.clip.AUs[ev.index]
				au.TimestampUs = at
				select {
				case s.frames <- au:
				case <-s.stop:
					return
				case <-ctx.Done():
					return
				}
			}
		}
	}()
	return s.frames, nil
}

func (s *clipSource) Stop() error {
	s.mu.Lock()
	started := s.started
	select {
	case <-s.stop:
	default:
		close(s.stop)
	}
	s.mu.Unlock()
	if started {
		<-s.done
	}
	return nil
}

func (s *clipSource) Encoder() string     { return "clip" }
func (s *clipSource) CapturePath() string { return "clip" }
func (s *clipSource) Err() error          { return nil }

// clipAudioSource is a clipSource whose clip has sound.
type clipAudioSource struct{ *clipSource }

func (s *clipAudioSource) Audio() <-chan publisher.AudioPacket { return s.audio }

func (s *clipAudioSource) AudioFormat() (publisher.AudioFormat, bool) {
	return publisher.DefaultAudioFormat("clip"), true
}
