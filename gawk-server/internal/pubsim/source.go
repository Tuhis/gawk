// Package pubsim is the synthetic fixture publisher behind cmd/gawk-pubsim
// (R20, docs/25 Decision 3): the committed H.264 fixture demuxed into access
// units once, then looped through the real engine at a live pace. It exists
// so CI (and the manual W6 scale drill) has a deterministic broadcaster that
// is not a gaming PC — same engine, same wire bytes, no GPU, no portal.
package pubsim

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/mpegts"
	"github.com/Tuhis/gawk/gawk-server/publisher"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Demux turns a raw MPEG-TS stream into engine access units, exactly as the
// relay integration test's fixtureSource does: bytes cloned per AU, keyframes
// flagged by the IDR sniff.
func Demux(ts []byte) ([]publisher.AccessUnit, error) {
	aus, _, err := demux(ts)
	return aus, err
}

// LoadClip demuxes a clip somebody else encoded (gawk-pubsim -file) and
// returns its access units and frame rate. Unlike the committed fixtures its
// encoder settings are unknown, so what would play wrong is refused here
// instead of showing up as a broken picture in every viewer.
func LoadClip(ts []byte) ([]publisher.AccessUnit, int, error) {
	aus, pts, err := demux(ts)
	if err != nil {
		return nil, 0, err
	}
	if len(pts) != len(aus) {
		return nil, 0, fmt.Errorf("clip: %d of %d frames carry no timestamp", len(aus)-len(pts), len(aus))
	}
	fps, err := clipFps(pts)
	if err != nil {
		return nil, 0, err
	}
	return aus, fps, nil
}

// clipFps derives the frame rate from the frames' timestamps (90 kHz, 33 bits,
// in decode order). Timestamps that do not rise mean B-frames: the protocol
// assumes decode order is presentation order.
func clipFps(pts []uint64) (int, error) {
	const ptsMask = 1<<33 - 1
	if len(pts) < 2 {
		return 0, errors.New("clip: needs at least two frames")
	}
	var total uint64
	for i := 1; i < len(pts); i++ {
		// A step back is a huge forward step in 33-bit arithmetic.
		step := (pts[i] - pts[i-1]) & ptsMask
		if step == 0 || step > ptsMask/2 {
			return 0, fmt.Errorf("clip: frame %d is not shown after the one before it; encode without B-frames (ffmpeg -bf 0)", i)
		}
		total += step
	}
	frames := uint64(len(pts) - 1)
	fps := int((frames*90_000 + total/2) / total)
	if fps < 1 {
		return 0, errors.New("clip: slower than one frame a second")
	}
	return fps, nil
}

// demux returns the access units and the timestamps of those that carry one.
func demux(ts []byte) ([]publisher.AccessUnit, []uint64, error) {
	var aus []publisher.AccessUnit
	var pts []uint64
	d := mpegts.NewDemuxer(wire.MaxKeyframeBytes, func(au mpegts.AU) error {
		data := make([]byte, len(au.Data))
		copy(data, au.Data)
		aus = append(aus, publisher.AccessUnit{
			Data:     data,
			Keyframe: publisher.HasIDR(data),
		})
		if au.HasPTS {
			pts = append(pts, au.PTS)
		}
		return nil
	})
	if _, err := d.Write(ts); err != nil {
		return nil, nil, fmt.Errorf("demux: %w", err)
	}
	if err := d.Close(); err != nil {
		return nil, nil, fmt.Errorf("demux: %w", err)
	}
	if len(aus) == 0 {
		return nil, nil, errors.New("demux: no access units in stream")
	}
	if !aus[0].Keyframe {
		// The loop restarts decoding from AU 0 on every wrap; a non-IDR head
		// would make every wrap a decode gap for late joiners.
		return nil, nil, errors.New("demux: stream does not start with a keyframe")
	}
	return aus, pts, nil
}

// Factory adapts a demuxed AU list into the engine's media-source seam. The
// engine calls it with its own Clock, which is what makes the frame stamps
// and TimeSync read one timeline (docs/19 Decision 6) — pubsim must not
// weaken that invariant just because its frames are canned.
//
// packets non-empty makes the source implement publisher.AudioSource as well
// (R25, docs/28 Decision 12). Empty leaves it video-only, which is not a
// degraded shape but the one R20 tier-1 asserts continuously — hence the
// -audio flag defaulting to off.
func Factory(aus []publisher.AccessUnit, fps int, packets [][]byte) publisher.MediaSourceFactory {
	return func(_ publisher.MediaConfig, clock publisher.Clock, _ *slog.Logger) (publisher.MediaSource, error) {
		s, err := NewSource(aus, fps, clock)
		if err != nil {
			return nil, err
		}
		if len(packets) == 0 {
			// Deliberately the *video-only type*: an audio source that returns
			// nothing would still satisfy the type assertion, and the no-audio
			// path would stop being the thing it claims to test.
			return s, nil
		}
		return &audioSource{Source: s, packets: packets}, nil
	}
}

// audioSource is Source plus a looping Opus lane.
type audioSource struct {
	*Source
	packets [][]byte
	audio   chan publisher.AudioPacket
}

// Start begins both lanes. Audio is paced at publisher.AudioFrameMs from the
// **same clock instance** the access units use, so pubsim cannot weaken
// docs/28 Decision 5's one-timeline invariant just because its packets are
// canned — exactly what this package's doc comment already promises about
// video stamps.
func (s *audioSource) Start(ctx context.Context) (<-chan publisher.AccessUnit, error) {
	frames, err := s.Source.Start(ctx)
	if err != nil {
		return nil, err
	}
	s.audio = make(chan publisher.AudioPacket, 8)
	go func() {
		defer close(s.audio)
		tick := time.NewTicker(publisher.AudioFrameMs * time.Millisecond)
		defer tick.Stop()
		for i := 0; ; i = (i + 1) % len(s.packets) {
			select {
			case <-s.stop:
				return
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			p := publisher.AudioPacket{Data: s.packets[i], TimestampUs: s.clock.NowUs()}
			select {
			case s.audio <- p:
			case <-s.stop:
				return
			case <-ctx.Done():
				return
			}
		}
	}()
	return frames, nil
}

func (s *audioSource) Audio() <-chan publisher.AudioPacket { return s.audio }

func (s *audioSource) AudioFormat() (publisher.AudioFormat, bool) {
	return publisher.DefaultAudioFormat("fixture"), true
}

// Source is an publisher.MediaSource that replays a fixed AU sequence in a loop
// at a steady rate, forever, stamping each AU with the live clock at emit
// time. The fixture's own timeline never leaks: live-edge drift and the
// ClockMapping math on the viewer side read TimestampUs, and replayed stamps
// from a 2-second file would wrap those instruments around nonsense.
type Source struct {
	aus      []publisher.AccessUnit
	clock    publisher.Clock
	interval time.Duration

	// tick, when non-nil, replaces the real ticker — the test seam that
	// makes the loop/timestamp logic deterministic.
	tick <-chan time.Time

	frames  chan publisher.AccessUnit
	stop    chan struct{}
	done    chan struct{}
	started bool
	mu      sync.Mutex
}

// NewSource builds a Source pacing aus at fps. The keyframe cadence follows
// the fixture (every 15 AUs → 500 ms at 30 fps; other rates scale it).
func NewSource(aus []publisher.AccessUnit, fps int, clock publisher.Clock) (*Source, error) {
	if len(aus) == 0 {
		return nil, errors.New("pubsim: no access units")
	}
	if fps <= 0 {
		return nil, fmt.Errorf("pubsim: fps must be positive, got %d", fps)
	}
	return &Source{
		aus:      aus,
		clock:    clock,
		interval: time.Second / time.Duration(fps),
		frames:   make(chan publisher.AccessUnit, 4),
		stop:     make(chan struct{}),
		done:     make(chan struct{}),
	}, nil
}

func (s *Source) Start(ctx context.Context) (<-chan publisher.AccessUnit, error) {
	s.mu.Lock()
	s.started = true
	s.mu.Unlock()
	tick := s.tick
	var ticker *time.Ticker
	if tick == nil {
		ticker = time.NewTicker(s.interval)
		tick = ticker.C
	}
	go func() {
		defer close(s.done)
		defer close(s.frames)
		if ticker != nil {
			defer ticker.Stop()
		}
		for i := 0; ; i = (i + 1) % len(s.aus) {
			select {
			case <-s.stop:
				return
			case <-ctx.Done():
				return
			case <-tick:
			}
			au := s.aus[i]
			au.TimestampUs = s.clock.NowUs()
			select {
			case s.frames <- au:
			case <-s.stop:
				return
			case <-ctx.Done():
				return
			}
		}
	}()
	return s.frames, nil
}

func (s *Source) Stop() error {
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

func (s *Source) Encoder() string     { return "fixture" }
func (s *Source) CapturePath() string { return "fixture" }
func (s *Source) Err() error          { return nil }
