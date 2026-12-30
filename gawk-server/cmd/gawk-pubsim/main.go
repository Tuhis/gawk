// Command gawk-pubsim publishes the committed H.264 test fixture to a gawk
// relay in a loop — a deterministic synthetic broadcaster (R20, docs/25
// Decision 3). It drives the real engine (announce, resume token, reliable
// keyframe streams, delta datagrams, TimeSync, ClockMapping) with canned
// frames instead of a GPU, so the CI E2E gates and the manual scale drill
// (pubsim + gawk-loadgen) need no gaming PC.
//
// It imports the engine and wire only — no Gio, no cgo, no GStreamer — so it
// builds anywhere the relay does.
//
// With -file it loops a clip of your own instead, which is how a public demo
// stream runs without a capturing machine (README.md, "Demo streams").
//
// The minted broadcast code is printed to stdout as a single machine-readable
// line for harnesses:
//
//	GAWK_PUBSIM_ID=AB2CD3
//
// Everything human-facing goes to stderr — and so does the other
// machine-readable line, emitted whenever a publish or reclaim dial is
// refused with an HTTP status:
//
//	GAWK_PUBSIM_DIAL_STATUS=451
//
// R42 (docs/44, RM6): -room-new mints a room from the broadcast once its ID
// and resume token are known and prints exactly one more stdout line —
//
//	ROOM AB2CD3 <creatorTokenHex>
//
// (the code upper-case, the creator token as 32 hex characters) — while
// -room <CODE> attaches to an existing room and prints nothing extra on
// stdout. Either way the room session is held for the process lifetime and
// re-attaches on every resume; the browser E2E drives both.
//
// That line (and exit code 3) is what makes docs/42 D15 testable end to end.
// The point of answering a banned publisher 451 rather than reusing 403 is
// that a NATIVE broadcaster can read the status where a browser cannot — so a
// harness that only observes "the publish failed" proves the rejection but
// never the property the status code exists for.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim"
	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
	"github.com/Tuhis/gawk/gawk-server/publisher"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// exitDialRejected is the exit code for "the relay refused the dial with an
// HTTP status" — 451 banned, 401 bad secret, 404 unknown ID, 409 taken, 429 at
// capacity. Distinct from the catch-all 1 so a harness can tell a policy
// refusal from a crash without parsing prose, and 3 rather than 2 because
// flag.Parse already owns 2 for a bad flag.
const exitDialRejected = 3

// stopLinger is how long a stopped demo stream's process stays up so its stop
// reaches the relay: as long as the publisher engine keeps the closed
// session's connection open.
const stopLinger = 2 * time.Second

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gawk-pubsim:", err)
		if reportDialStatus(err) {
			os.Exit(exitDialRejected)
		}
		os.Exit(1)
	}
}

// reportDialStatus prints the machine-readable status line and the engine's
// own sentence for a dial the relay answered with an HTTP status, and reports
// whether there was one.
//
// The status is taken from publisher.StartError rather than re-derived: the
// engine already carries it (webtransport-go's Dial returns the *http.Response
// even on rejection) and already renders each status as a sentence a human can
// act on, including R39's 451. Two places deciding what 451 means is exactly
// the drift docs/42 D13 exists to avoid.
func reportDialStatus(err error) bool {
	se, ok := publisher.AsStartError(err)
	if !ok || se.Status == 0 {
		return false
	}
	fmt.Fprintf(os.Stderr, "GAWK_PUBSIM_DIAL_STATUS=%d\n", se.Status)
	fmt.Fprintln(os.Stderr, "gawk-pubsim:", se.Message())
	return true
}

func run() error {
	url := flag.String("url", "https://127.0.0.1:4433", "relay base URL")
	secret := flag.String("secret", "", "publish secret, if the relay requires one (env GAWK_SECRET)")
	insecure := flag.Bool("insecure", false, "skip TLS verification (dev certs)")
	duration := flag.Duration("duration", 0, "how long to publish; 0 = until interrupted")
	fps := flag.Int("fps", 30, "playback rate; the fixture's keyframe cadence is every 15 frames (500 ms at 30)")
	statsEvery := flag.Duration("stats", 5*time.Second, "how often to print a stats line to stderr (0 disables)")
	verbose := flag.Bool("v", false, "verbose engine logging")
	// Default off, deliberately (docs/28 Decision 12): docs/25's tier-1 asserts
	// the no-audio path stays intact, and that assertion must keep running. The
	// audio pass is a *second* run with this flag seeded, following the
	// docs/25 finding 16 precedent.
	audio := flag.Bool("audio", false, "also publish the committed Opus fixture (R25 audio lane)")
	// R30 (docs/35 §12): the default clip's ~2–4-chunk deltas sit under one
	// stripe share, so a striped viewer against it correctly engages nothing.
	// The large clip's deltas are all past the ~8-chunk burst threshold,
	// which is what the striped e2e pass needs. The rooms pass's second
	// publisher uses it too, as the only 16:9 shape for R83's Fit step
	// (docs/87 §5); every other tier-1 step keeps the small clip so its cost
	// and flake profile stay untouched.
	// R40 (docs/71 CF8): `magenta` is the screening fixture — 45 s of solid
	// magenta then 45 s of solid grey at the default 30 fps, looped, so one
	// publisher session trips a screening window (the test model scores
	// magenta as the flagged label) and then clears it. The dev stack and the
	// screening assertions rely on those phase lengths.
	fixtureName := flag.String("fixture", "default",
		"committed clip to publish: default (320x240), large (720p noise, >8-chunk deltas — the R30 striping fixture) "+
			"or magenta (R40 screening: 45 s solid magenta then 45 s solid grey at 30 fps, looped; 1350 frames per phase at other rates)")
	file := flag.String("file", "",
		"publish this H.264 MPEG-TS clip instead of a committed one, looped at its own frame rate; "+
			"its Opus audio is published too (README.md has the ffmpeg recipe)")
	// R42 rooms.
	roomNew := flag.Bool("room-new", false, "mint a room from this broadcast and print `ROOM <CODE> <creatorTokenHex>` on stdout")
	room := flag.String("room", "", "attach this broadcast to an existing room (code or slug)")
	roomAttach := flag.String("room-attach-secret", "", "a static room's attach secret, for -room (env GAWK_ROOM_ATTACH_SECRET)")
	roomVoice := flag.Bool("room-voice", false, "with -room-new: mint a voice room (R79, ?voice=1)")
	roomCreate := flag.String("room-create-secret", "", "the relay's room-create secret, for -room-new (env GAWK_ROOM_CREATE_SECRET)")
	nick := flag.String("nick", "pubsim", "the simulated broadcaster's name in the room: roster entry and tile label")
	// R87 SG0 (docs/91 §4): the committed clips are far below a real 1080p60
	// stream, and a throughput measurement needs the real one's bitrate and
	// keyframe share. Padding with an H.264 filler NAL keeps every AU valid
	// Annex-B, so nothing downstream can tell it from encoder output.
	padKeyframe := flag.Int("pad-keyframe-bytes", 0, "pad every keyframe AU to at least this many bytes with an H.264 filler NAL (0 = as committed)")
	padDelta := flag.Int("pad-delta-bytes", 0, "pad every delta AU to at least this many bytes with an H.264 filler NAL (0 = as committed)")
	flag.Parse()
	set := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { set[f.Name] = true })
	if *file != "" {
		// The clip brings its own picture, rate and sound: refuse what would otherwise be ignored.
		for _, name := range []string{"fixture", "fps", "audio"} {
			if set[name] {
				return fmt.Errorf("-file cannot be combined with -%s", name)
			}
		}
	}
	if *roomAttach == "" {
		*roomAttach = os.Getenv("GAWK_ROOM_ATTACH_SECRET")
	}
	if *roomCreate == "" {
		*roomCreate = os.Getenv("GAWK_ROOM_CREATE_SECRET")
	}

	if *secret == "" {
		*secret = os.Getenv("GAWK_SECRET")
	}

	var (
		aus     []publisher.AccessUnit
		packets [][]byte
		clip    *pubsim.Clip
		err     error
	)
	if *file != "" {
		if clip, err = loadClip(*file); err != nil {
			return err
		}
		clip.AUs = padAUs(clip.AUs, *padKeyframe, *padDelta)
		aus, *fps = clip.AUs, clip.Fps
	} else {
		if aus, err = fixtureAUs(*fixtureName); err != nil {
			return err
		}
		aus = padAUs(aus, *padKeyframe, *padDelta)
	}
	if *audio {
		if packets, err = fixture.SplitAudio(fixture.Audio); err != nil {
			return err
		}
	}
	factory := pubsim.Factory(aus, *fps, packets)
	if clip != nil {
		factory = pubsim.ClipFactory(clip)
	}

	level := slog.LevelWarn
	if *verbose {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *duration > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, *duration)
		defer cancel()
	}

	media := publisher.DefaultMediaConfig()
	// The fixture's real properties, not the shipped 1080p60 rung: stats and
	// the announced dimensions should describe what is actually sent.
	media.Width, media.Height = 320, 240
	media.Fps = *fps
	media.BitrateBps = 0

	ended := make(chan struct{})
	endOnce := make(chan struct{}, 1)
	sess := publisher.New(
		publisher.Config{
			RelayURL:         *url,
			PublishSecret:    *secret,
			Insecure:         *insecure,
			Media:            media,
			Room:             *room,
			RoomNew:          *roomNew,
			RoomAttachSecret: *roomAttach,
			RoomCreateSecret: *roomCreate,
			RoomVoice:        *roomVoice,
			Nickname:         *nick,
		},
		publisher.Callbacks{
			OnBroadcastID: func(id string) {
				// The one machine-readable line; harnesses scrape it.
				fmt.Printf("GAWK_PUBSIM_ID=%s\n", id)
			},
			OnRoomCreated: func(code, creatorToken string) {
				// The room's machine-readable line: the E2E reads the code
				// and the grant off it.
				fmt.Print(roomLine(code, creatorToken))
			},
			OnRoomState: func(st wire.RoomState) {
				fmt.Fprintf(os.Stderr, "in room %s: %d broadcast(s), %d participant(s)\n", st.Code, len(st.Attachments), len(st.Participants))
			},
			OnRoomEvent: func(ev wire.RoomEvent) {
				if ev.Kind == wire.RoomEventAttachmentAdded || ev.Kind == wire.RoomEventAttachmentUpdated {
					fmt.Fprintf(os.Stderr, "room attachment %s live=%v\n", ev.Attachment.Label, ev.Attachment.Live)
				}
			},
			OnRoomEnded: func(reason uint8) {
				fmt.Fprintf(os.Stderr, "room ended (reason %d); the broadcast continues\n", reason)
			},
			OnRoomError: func(err error) {
				fmt.Fprintln(os.Stderr, "gawk-pubsim: room:", err)
			},
			OnError: func(err error) {
				fmt.Fprintln(os.Stderr, "gawk-pubsim:", err)
				// A reclaim refused mid-session (the R39 kill path: the
				// broadcast is killed, its ID banned, and every auto-resume
				// answers 451) never reaches run()'s return value — it
				// arrives here, and would otherwise be prose only.
				reportDialStatus(err)
			},
			OnEnded: func() {
				select {
				case endOnce <- struct{}{}:
					close(ended)
				default:
				}
			},
		},
		publisher.Options{
			Log:          log,
			MediaFactory: factory,
		},
	)

	if err := sess.Start(ctx); err != nil {
		return err
	}
	stopSession := sess.Stop
	if clip != nil {
		// A stopped demo is over: it comes back as a new broadcast. Plain Stop
		// leaves this one in the relay's grace, and its tile keeps the name,
		// so the restarted stream would show up as "Demo 1 (2)". The fixtures
		// keep Stop: the harnesses use them as a broadcaster who went away.
		stopSession = sess.StopBroadcast
	}
	defer stopSession()
	fmt.Fprintf(os.Stderr, "publishing the %d-frame clip at %d fps to %s\n", len(aus), *fps, *url)
	if clip != nil {
		fmt.Fprintf(os.Stderr, "…with %d Opus packets of the clip's own audio\n", len(clip.Packets))
	}
	if *audio {
		fmt.Fprintf(os.Stderr, "…with %d Opus packets on the audio lane (%d ms, looping)\n",
			len(packets), len(packets)*publisher.AudioFrameMs)
	}

	if *statsEvery > 0 {
		go statsLoop(ctx, sess, *statsEvery)
	}

	select {
	case <-ctx.Done():
		// Signal or -duration elapsed: both are a clean end.
		err := stopSession()
		if clip != nil {
			// The engine only queues the stop. Exiting now could take it
			// along, unsent or lost with nobody left to resend it, and
			// nothing reports its arrival.
			time.Sleep(stopLinger)
		}
		return err
	case <-ended:
		// The relay closed us or the loop broke — either way this synthetic
		// publisher should have run until told to stop.
		return errors.New("session ended unexpectedly")
	}
}

// loadClip reads and checks a -file clip.
func loadClip(path string) (*pubsim.Clip, error) {
	ts, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	clip, err := pubsim.LoadClip(ts)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return clip, nil
}

// fixtureAUs demuxes the named committed clip into the access units the
// source loops.
func fixtureAUs(name string) ([]publisher.AccessUnit, error) {
	switch name {
	case "default":
		return pubsim.Demux(fixture.TS)
	case "large":
		return pubsim.Demux(fixture.TSLarge)
	case "magenta":
		aus, err := pubsim.Demux(fixture.TSMagenta)
		if err != nil {
			return nil, err
		}
		return pubsim.PhasedLoop(aus, pubsim.MagentaPhaseFrames)
	}
	return nil, fmt.Errorf("unknown -fixture %q (want default, large or magenta)", name)
}

// padAUs returns aus with each keyframe grown to at least kfBytes and each
// delta to at least deltaBytes by appending one filler-data NAL (type 12):
// 0xFF payload bytes ended by the rbsp stop bit, which a decoder discards.
func padAUs(aus []publisher.AccessUnit, kfBytes, deltaBytes int) []publisher.AccessUnit {
	if kfBytes <= 0 && deltaBytes <= 0 {
		return aus
	}
	out := make([]publisher.AccessUnit, len(aus))
	for i, au := range aus {
		target := deltaBytes
		if au.Keyframe {
			target = kfBytes
		}
		out[i] = au
		const overhead = 4 + 1 + 1 // start code, NAL header, stop bit
		if n := target - len(au.Data) - overhead; n > 0 {
			data := make([]byte, 0, target)
			data = append(data, au.Data...)
			data = append(data, 0, 0, 0, 1, 0x0C)
			for range n {
				data = append(data, 0xFF)
			}
			out[i].Data = append(data, 0x80)
		}
	}
	return out
}

// roomLine is the -room-new stdout contract: `ROOM <CODE> <creatorTokenHex>`
// followed by a newline, the code upper-cased so a harness can compare it
// without normalizing (dynamic codes are case-insensitive, docs/44 §4.2).
func roomLine(code, creatorTokenHex string) string {
	return fmt.Sprintf("ROOM %s %s\n", strings.ToUpper(code), creatorTokenHex)
}

func statsLoop(ctx context.Context, sess *publisher.Session, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s := sess.Stats()
			rtt := "n/a"
			if s.TimeSyncAvailable {
				rtt = fmt.Sprintf("%.1fms", s.TimeSyncRttMs)
			}
			fmt.Fprintf(os.Stderr,
				"sent %.1f fps · %s · %d keyframe streams (%d failed, %d superseded) · %d dropped at send · %.1f MB · rtt %s\n",
				s.SentFps, s.Codec, s.KeyframeStreamsSent, s.KeyframeStreamsFailed,
				s.KeyframeStreamsSuperseded, s.FramesDroppedAtSend, float64(s.BytesSent)/1e6, rtt)
		}
	}
}
