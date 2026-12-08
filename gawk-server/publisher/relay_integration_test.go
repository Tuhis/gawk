package publisher_test

// An end-to-end test against the *real* relay binary.
//
// Why not an in-process transport.Server, as docs/19 V1 specifies: Decision 1
// moved the broadcaster into its own module, and Go's internal/ rule puts
// gawk-server/internal/transport permanently out of reach from here. That is a
// real consequence of the module split the design doc did not price in.
//
// The alternative — a hand-written fake relay — would test the engine against
// our *belief* about the relay, which is exactly the belief most worth
// doubting in a second implementation. So this builds and runs the actual
// gawk-server, publishes the committed H.264 fixture through the actual engine,
// and reads the actual /statusz to see what arrived. It is skipped when the
// relay source isn't present or `go` isn't available (`-short` skips it too).

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/pubsim"
	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/fixture"
	"github.com/Tuhis/gawk/gawk-server/internal/pubsim/mpegts"
	"github.com/Tuhis/gawk/gawk-server/publisher"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// fixtureSource replays the committed MPEG-TS fixture as access units — the
// same bytes the demuxer tests use, standing in for a GPU we do not have here.
type fixtureSource struct {
	aus    []publisher.AccessUnit
	clock  publisher.Clock
	frames chan publisher.AccessUnit
	stop   chan struct{}
	done   chan struct{}
}

func newFixtureSource(t *testing.T, clock publisher.Clock) *fixtureSource {
	t.Helper()
	ts := fixture.TS
	var aus []publisher.AccessUnit
	d := mpegts.NewDemuxer(wire.MaxKeyframeBytes, func(au mpegts.AU) error {
		aus = append(aus, publisher.AccessUnit{
			Data:     bytes.Clone(au.Data),
			Keyframe: publisher.HasIDR(au.Data),
		})
		return nil
	})
	if _, err := d.Write(ts); err != nil {
		t.Fatal(err)
	}
	if err := d.Close(); err != nil {
		t.Fatal(err)
	}
	return &fixtureSource{
		aus:    aus,
		clock:  clock,
		frames: make(chan publisher.AccessUnit, 4),
		stop:   make(chan struct{}),
		done:   make(chan struct{}),
	}
}

func (s *fixtureSource) factory() publisher.MediaSourceFactory {
	return func(cfg publisher.MediaConfig, clock publisher.Clock, log *slog.Logger) (publisher.MediaSource, error) {
		s.clock = clock
		return s, nil
	}
}

func (s *fixtureSource) Start(ctx context.Context) (<-chan publisher.AccessUnit, error) {
	go func() {
		defer close(s.done)
		defer close(s.frames)
		tick := time.NewTicker(10 * time.Millisecond) // ~100fps: finish quickly
		defer tick.Stop()
		for _, au := range s.aus {
			select {
			case <-s.stop:
				return
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			au.TimestampUs = s.clock.NowUs()
			select {
			case s.frames <- au:
			case <-s.stop:
				return
			}
		}
		<-s.stop // hold the stream open so the relay keeps the broadcast
	}()
	return s.frames, nil
}

func (s *fixtureSource) Stop() error {
	select {
	case <-s.stop:
	default:
		close(s.stop)
	}
	<-s.done
	return nil
}

func (s *fixtureSource) Encoder() string     { return "fixture" }
func (s *fixtureSource) CapturePath() string { return "fixture" }
func (s *fixtureSource) Err() error          { return nil }

// statusz mirrors the fields this test reads (names from hub.BroadcastStats —
// they are the relay's, not ours to invent).
type statusz struct {
	Totals struct {
		Broadcasts int `json:"broadcasts"`
	} `json:"totals"`
	Broadcasts map[string]struct {
		PublisherActive     bool   `json:"publisherActive"`
		FramesRelayed       uint64 `json:"framesRelayed"`
		DatagramsRelayed    uint64 `json:"datagramsRelayed"`
		BadDatagrams        uint64 `json:"badDatagrams"`
		HasConfig           bool   `json:"hasConfig"`
		CachedKeyframeBytes int    `json:"cachedKeyframeBytes"`
		KeyframeStreamsIn   uint64 `json:"keyframeStreamsIn"`
		IngressFramesLost   uint64 `json:"ingressFramesLost"`
		IngressChunksLost   uint64 `json:"ingressChunksLost"`
	} `json:"broadcasts"`
}

func freePort(t *testing.T) int {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	return pc.LocalAddr().(*net.UDPAddr).Port
}

// The relay and devcert binaries are built once per test binary, not once per
// test: the *AgainstRealRelay tests run in parallel, and eight concurrent
// `go build`s of the same two commands turned each ~5s test into a ~45s one
// under -race (2026-11-01). The binaries are read-only after the build, so
// sharing them shares no test state; each test still gets its own relay
// process, ports and certificate.
var builtRelay struct {
	once       sync.Once
	dir        string
	relay, dev string
	err        error
}

// relayBinaries builds gawk-server and gawk-devcert from serverDir the first
// time it is called and returns their paths; err (a reason to skip) is
// sticky, so every caller sees the same outcome.
func relayBinaries(serverDir string) (relay, devcert string, err error) {
	builtRelay.once.Do(func() {
		dir, err := os.MkdirTemp("", "gawk-engine-relay-")
		if err != nil {
			builtRelay.err = err
			return
		}
		builtRelay.dir = dir
		for _, b := range []struct{ out, pkg string }{
			{filepath.Join(dir, "gawk-server"), "./cmd/gawk-server"},
			{filepath.Join(dir, "gawk-devcert"), "./cmd/gawk-devcert"},
		} {
			build := exec.Command("go", "build", "-o", b.out, b.pkg)
			build.Dir = serverDir
			if out, err := build.CombinedOutput(); err != nil {
				builtRelay.err = fmt.Errorf("cannot build %s: %v\n%s", b.pkg, err, out)
				return
			}
		}
		builtRelay.relay = filepath.Join(dir, "gawk-server")
		builtRelay.dev = filepath.Join(dir, "gawk-devcert")
	})
	return builtRelay.relay, builtRelay.dev, builtRelay.err
}

// TestMain removes the shared relay build (relayBinaries) after the run.
func TestMain(m *testing.M) {
	code := m.Run()
	if builtRelay.dir != "" {
		_ = os.RemoveAll(builtRelay.dir)
	}
	os.Exit(code)
}

// startRelay builds and runs the real gawk-server, returning its URL and ops
// address.
func startRelay(t *testing.T, extraArgs ...string) (relayURL string, opsAddr string) {
	t.Helper()
	return startRelayWith(t, freePort, extraArgs...)
}

func startRelayWith(t *testing.T, pickUDP func(*testing.T) int, extraArgs ...string) (relayURL string, opsAddr string) {
	t.Helper()
	if testing.Short() {
		t.Skip("skipping the relay integration test in -short mode")
	}
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("go toolchain unavailable")
	}
	serverDir, err := filepath.Abs("..")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(serverDir, "go.mod")); err != nil {
		t.Skipf("gawk-server source not present: %v", err)
	}

	bin, dcBin, err := relayBinaries(serverDir)
	if err != nil {
		t.Skip(err)
	}
	certDir := filepath.Join(t.TempDir(), "cert")
	if out, err := exec.Command(dcBin, "-out", certDir).CombinedOutput(); err != nil {
		t.Fatalf("gawk-devcert: %v\n%s", err, out)
	}

	// The ops listener binds port 0 and the relay's own log names the port
	// it got, so nothing else can hold it and /healthz can only reach this
	// process. The QUIC port can't work that way (the relay logs the address
	// it was given, not the one it bound), so it is picked here, and a relay
	// that loses it to another process before binding exits and is started
	// again on a fresh one.
	const attempts = 5
	for attempt := 1; ; attempt++ {
		port := pickUDP(t)
		relayURL, opsAddr, out, err := launchRelay(t, bin, port, append([]string{
			"-cert-file", filepath.Join(certDir, "cert.pem"),
			"-key-file", filepath.Join(certDir, "key.pem"),
		}, extraArgs...))
		if err == nil {
			return relayURL, opsAddr
		}
		if !strings.Contains(out, "address already in use") || attempt == attempts {
			t.Fatalf("relay did not start (attempt %d): %v\n%s", attempt, err, out)
		}
		t.Logf("relay lost port %d before binding it; retrying (attempt %d)", port, attempt)
	}
}

// launchRelay runs one relay process on QUIC port port and waits until it
// has bound both listeners and answers /healthz. On failure it returns the
// relay's log so far; the process is reaped either way.
func launchRelay(t *testing.T, bin string, port int, args []string) (relayURL, opsAddr, out string, err error) {
	t.Helper()
	cmd := exec.Command(bin, append([]string{
		"-addr", fmt.Sprintf("127.0.0.1:%d", port),
		"-metrics-addr", "127.0.0.1:0",
		"-log-format", "json",
	}, args...)...)
	// The relay logs to stdout, read here for the two "listening" lines and
	// otherwise kept only for a failure report (the test used to discard
	// it). A fatal error goes to stderr, which still reaches the test's.
	var (
		mu   sync.Mutex
		logs strings.Builder
	)
	cmd.Stderr = io.MultiWriter(os.Stderr, lockedWriter{&mu, &logs})
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}

	opsBound := make(chan string, 1)
	quicBound := make(chan struct{}, 1)
	exited := make(chan struct{})
	go func() {
		defer close(exited)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64*1024), 1<<20)
		for sc.Scan() {
			line := sc.Text()
			mu.Lock()
			logs.WriteString(line + "\n")
			mu.Unlock()
			var rec struct{ Msg, Addr string }
			if json.Unmarshal([]byte(line), &rec) != nil {
				continue
			}
			switch rec.Msg {
			case "ops endpoint listening":
				select {
				case opsBound <- rec.Addr:
				default:
				}
			case "listening":
				select {
				case quicBound <- struct{}{}:
				default:
				}
			}
		}
		_, _ = io.Copy(io.Discard, stdout)
		_ = cmd.Wait() // after the last read, as StdoutPipe requires
	}()
	stop := func() {
		_ = cmd.Process.Kill()
		<-exited
	}
	logSoFar := func() string {
		mu.Lock()
		defer mu.Unlock()
		return logs.String()
	}

	deadline := time.After(15 * time.Second)
	for opsAddr == "" || quicBound != nil {
		select {
		case addr := <-opsBound:
			opsAddr = "http://" + addr
		case <-quicBound:
			quicBound = nil
		case <-exited:
			return "", "", logSoFar(), fmt.Errorf("relay exited during startup")
		case <-deadline:
			stop()
			return "", "", logSoFar(), fmt.Errorf("relay did not bind its listeners")
		}
	}
	t.Cleanup(stop)

	for {
		if resp, err := http.Get(opsAddr + "/healthz"); err == nil {
			resp.Body.Close()
			return fmt.Sprintf("https://127.0.0.1:%d", port), opsAddr, "", nil
		}
		select {
		case <-exited:
			return "", "", logSoFar(), fmt.Errorf("relay exited during startup")
		case <-deadline:
			return "", "", logSoFar(), fmt.Errorf("relay did not become healthy")
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// lockedWriter appends to b under mu: the relay's stderr is copied by
// exec's goroutine while the stdout reader appends its own lines.
type lockedWriter struct {
	mu *sync.Mutex
	b  *strings.Builder
}

func (w lockedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

func fetchStatusz(t *testing.T, opsAddr string) statusz {
	t.Helper()
	resp, err := http.Get(opsAddr + "/statusz")
	if err != nil {
		t.Fatalf("statusz: %v", err)
	}
	defer resp.Body.Close()
	var s statusz
	if err := json.NewDecoder(resp.Body).Decode(&s); err != nil {
		t.Fatalf("statusz decode: %v", err)
	}
	return s
}

// The whole publisher protocol, against the real relay: dial, announce,
// keyframes on reliable streams, deltas on datagrams, TimeSync, ClockMapping.
func TestPublishesToRealRelay(t *testing.T) {
	t.Parallel()
	relayURL, opsAddr := startRelay(t)

	src := newFixtureSource(t, publisher.NewClock())
	gotID := make(chan string, 1)
	errs := make(chan error, 8)

	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{
			OnBroadcastID: func(id string) { gotID <- id },
			OnError:       func(err error) { errs <- err },
		},
		publisher.Options{MediaFactory: src.factory(), StatsInterval: 100 * time.Millisecond},
	)

	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("Start against the real relay: %v", err)
	}
	defer sess.Stop()

	var id string
	select {
	case id = <-gotID:
	case err := <-errs:
		t.Fatalf("engine error: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("the relay never announced a broadcast code")
	}
	if len(id) != 6 {
		t.Errorf("broadcast code %q is not 6 characters", id)
	}

	// Wait for the relay to have ingested frames and a keyframe.
	var st statusz
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		st = fetchStatusz(t, opsAddr)
		if len(st.Broadcasts) == 1 {
			for _, b := range st.Broadcasts {
				if b.FramesRelayed > 10 && b.KeyframeStreamsIn > 0 && b.CachedKeyframeBytes > 0 {
					goto arrived
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
arrived:
	if len(st.Broadcasts) != 1 {
		t.Fatalf("relay shows %d broadcasts, want 1", len(st.Broadcasts))
	}
	for _, b := range st.Broadcasts {
		if !b.PublisherActive {
			t.Error("relay does not consider the publisher active")
		}
		if b.FramesRelayed == 0 {
			t.Error("relay relayed no frames")
		}
		if b.DatagramsRelayed == 0 {
			t.Error("relay relayed no datagrams: the delta path is not working")
		}
		if b.KeyframeStreamsIn == 0 {
			t.Error("relay ingested no keyframe streams: the reliable-keyframe path is not working")
		}
		if b.CachedKeyframeBytes == 0 {
			t.Error("relay cached no keyframe: late joiners would see nothing")
		}
		// The cached keyframe embeds our DecoderConfig. This is the whole
		// empty-extradata Annex-B bet: the relay accepted a config with no
		// avcC record, and a late joiner is primed with it.
		if !b.HasConfig {
			t.Error("the cached keyframe carries no decoder config: a primed late joiner could not decode it")
		}
		// Everything we sent parsed. A ClockMapping or config the relay
		// rejected would land here rather than anywhere more obvious.
		if b.BadDatagrams != 0 {
			t.Errorf("relay rejected %d of our datagrams as unparseable", b.BadDatagrams)
		}
		// On loopback nothing should be lost. Non-zero means our frame IDs are
		// not what the relay's R9 ingress-loss window expects.
		if b.IngressFramesLost != 0 || b.IngressChunksLost != 0 {
			t.Errorf("relay reports %d frames / %d chunks lost on loopback: our frame IDs disagree with its ingress window",
				b.IngressFramesLost, b.IngressChunksLost)
		}
	}

	// The engine's own view should agree with the relay's.
	s := sess.Stats()
	if s.KeyframeStreamsSent == 0 {
		t.Error("engine sent no keyframe streams")
	}
	if s.DatagramsSent == 0 {
		t.Error("engine sent no datagrams")
	}
	if s.FramesDroppedAtSend != 0 {
		t.Errorf("engine dropped %d frames at send on loopback", s.FramesDroppedAtSend)
	}
	if s.Codec != "avc1.42C00D" {
		t.Errorf("codec = %q, want the fixture's avc1.42C00D parsed from its SPS", s.Codec)
	}
	// TimeSync is a real round trip against the relay's monotonic clock.
	if !s.TimeSyncAvailable {
		t.Error("no TimeSync sample: the relay's inline reply path is not reaching us")
	}

	select {
	case err := <-errs:
		t.Errorf("engine reported an error during a healthy session: %v", err)
	default:
	}
}

// What a *viewer* actually receives.
//
// The relay's own accounting can only say "bytes arrived and parsed". This
// attaches a real subscriber to the real relay and inspects what comes out the
// other side, because the interop risks in a second broadcaster all live here:
// whether the keyframe is self-sufficient, whether the codec string is right,
// whether the Annex-B/empty-extradata bet holds, and whether ClockMapping —
// which /statusz does not expose at all — reaches viewers.
func TestSubscriberReceivesAUsableStream(t *testing.T) {
	t.Parallel()
	relayURL, _ := startRelay(t)

	src := newFixtureSource(t, publisher.NewClock())
	gotID := make(chan string, 1)
	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { gotID <- id }},
		publisher.Options{MediaFactory: src.factory()},
	)
	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer sess.Stop()

	var id string
	select {
	case id = <-gotID:
	case <-time.After(10 * time.Second):
		t.Fatal("no broadcast code")
	}

	// Join as a late viewer, exactly as the browser does.
	d := &webtransport.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true, NextProtos: []string{http3.NextProtoH3}},
		QUICConfig:      &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	rsp, viewer, err := d.Dial(ctx, relayURL+"/subscribe/"+id, nil)
	if err != nil {
		t.Fatalf("subscribe dial: %v (status %v)", err, rsp)
	}
	defer viewer.CloseWithError(0, "")

	// 1. The keyframe arrives on a reliable uni stream, and is self-sufficient.
	kfDone := make(chan error, 1)
	go func() {
		// Dispatch by wire type, never by accept order: webtransport-go does
		// not accept in open order (docs/22 finding 9), and the relay sends a
		// viewer other server-initiated streams besides the keyframe —
		// RelayCapabilities (R29), TelemetryHello (R28). Taking the first
		// stream to be the keyframe is the bug this loop exists to avoid, and
		// it is what the production viewer's readServerStreams already does.
		var msg []byte
		var hdr wire.StreamFrameHeader
		for {
			str, err := viewer.AcceptUniStream(ctx)
			if err != nil {
				kfDone <- fmt.Errorf("no keyframe stream: %w", err)
				return
			}
			b, err := io.ReadAll(io.LimitReader(str, wire.MaxKeyframeBytes))
			if err != nil {
				kfDone <- fmt.Errorf("keyframe read: %w", err)
				return
			}
			if len(b) < 2 {
				continue
			}
			if b[1] != wire.TypeStreamFrame {
				continue
			}
			h, err := wire.ParseStreamFrameHeader(b)
			if err != nil {
				kfDone <- fmt.Errorf("keyframe header: %w", err)
				return
			}
			msg, hdr = b, h
			break
		}
		if !hdr.Keyframe {
			kfDone <- fmt.Errorf("stream frame is not marked keyframe")
			return
		}
		if hdr.ConfigLen == 0 {
			kfDone <- fmt.Errorf("primed keyframe carries no config: a late joiner could not decode it")
			return
		}
		cfg, err := wire.ParseDecoderConfig(msg[wire.StreamFrameHeaderSize : wire.StreamFrameHeaderSize+int(hdr.ConfigLen)])
		if err != nil {
			kfDone <- fmt.Errorf("embedded config: %w", err)
			return
		}
		if cfg.Codec != "avc1.42C00D" {
			kfDone <- fmt.Errorf("codec = %q, want the fixture's avc1.42C00D", cfg.Codec)
			return
		}
		// The Annex-B bet: empty extradata, and the payload starts with a
		// start code — which is what routes the viewer's isAnnexB sniff into
		// the branch that ignores extradata entirely.
		if len(cfg.Extradata) != 0 {
			kfDone <- fmt.Errorf("extradata = %x, want empty on the Annex-B path", cfg.Extradata)
			return
		}
		payload := msg[wire.StreamFrameHeaderSize+int(hdr.ConfigLen):]
		if !bytes.HasPrefix(payload, []byte{0, 0, 0, 1}) && !bytes.HasPrefix(payload, []byte{0, 0, 1}) {
			kfDone <- fmt.Errorf("keyframe payload does not start with an Annex-B start code: %x", payload[:min(8, len(payload))])
			return
		}
		if !publisher.HasIDR(payload) {
			kfDone <- fmt.Errorf("the keyframe contains no IDR slice")
			return
		}
		kfDone <- nil
	}()

	// 2. Deltas arrive as datagrams, and so does the ClockMapping.
	var sawDelta, sawMapping bool
	dgDone := make(chan error, 1)
	go func() {
		for !sawDelta || !sawMapping {
			dgram, err := viewer.ReceiveDatagram(ctx)
			if err != nil {
				dgDone <- fmt.Errorf("datagram read: %w", err)
				return
			}
			_, typ, err := wire.PeekType(dgram)
			if err != nil {
				continue
			}
			switch typ {
			case wire.TypeVideoChunk:
				if _, _, err := wire.ParseVideoChunk(dgram); err != nil {
					dgDone <- fmt.Errorf("bad video chunk: %w", err)
					return
				}
				sawDelta = true
			case wire.TypeClockMapping:
				if _, err := wire.ParseClockMapping(dgram); err != nil {
					dgDone <- fmt.Errorf("bad clock mapping: %w", err)
					return
				}
				sawMapping = true
			}
		}
		dgDone <- nil
	}()

	select {
	case err := <-kfDone:
		if err != nil {
			t.Errorf("keyframe path: %v", err)
		}
	case <-ctx.Done():
		t.Error("no keyframe reached the viewer")
	}
	select {
	case err := <-dgDone:
		if err != nil {
			t.Errorf("datagram path: %v", err)
		}
	case <-ctx.Done():
		t.Errorf("viewer saw delta=%v mapping=%v, want both", sawDelta, sawMapping)
	}
}

// What a viewer receives on the *audio* lane (R25, docs/28 NA5).
//
// The same reasoning as the video test above, one lane over: the relay's own
// accounting says only that datagrams arrived, and every interop risk in a
// second audio producer lives at the viewer's end — whether the config leads
// the frames (a frame that arrives first is thrown away, because there is
// nothing to configure the decoder with), whether the sequence space is its
// own, and whether the packets are single, unchunked Opus.
//
// It publishes through the real relay with pubsim's audio source, which is the
// same lane gawk-pubsim -audio drives in CI.
func TestSubscriberReceivesAudio(t *testing.T) {
	t.Parallel()
	relayURL, _ := startRelay(t)

	packets, err := fixture.SplitAudio(fixture.Audio)
	if err != nil {
		t.Fatalf("SplitAudio: %v", err)
	}
	aus, err := pubsim.Demux(fixture.TS)
	if err != nil {
		t.Fatalf("Demux: %v", err)
	}

	gotID := make(chan string, 1)
	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { gotID <- id }},
		publisher.Options{MediaFactory: pubsim.Factory(aus, 30, packets)},
	)
	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer sess.Stop()

	var id string
	select {
	case id = <-gotID:
	case <-time.After(10 * time.Second):
		t.Fatal("no broadcast code")
	}

	d := &webtransport.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true, NextProtos: []string{http3.NextProtoH3}},
		QUICConfig:      &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	rsp, viewer, err := d.Dial(ctx, relayURL+"/subscribe/"+id, nil)
	if err != nil {
		t.Fatalf("subscribe dial: %v (status %v)", err, rsp)
	}
	defer viewer.CloseWithError(0, "")

	var (
		sawConfig bool
		seqs      []uint32
	)
	for len(seqs) < 5 {
		dgram, err := viewer.ReceiveDatagram(ctx)
		if err != nil {
			t.Fatalf("datagram read after %d audio frames (config seen: %v): %v", len(seqs), sawConfig, err)
		}
		_, typ, err := wire.PeekType(dgram)
		if err != nil {
			continue
		}
		switch typ {
		case wire.TypeAudioConfig:
			cfg, err := wire.ParseAudioConfig(dgram)
			if err != nil {
				t.Fatalf("bad audio config: %v", err)
			}
			if cfg.Codec != publisher.AudioCodec || cfg.SampleRate != publisher.AudioSampleRate || cfg.Channels != publisher.AudioChannels {
				t.Errorf("audio config = %+v, want 48 kHz stereo opus", cfg)
			}
			sawConfig = true
		case wire.TypeAudioFrame:
			if !sawConfig {
				t.Fatal("an audio frame arrived before any config: the viewer would have nothing to configure its decoder with")
			}
			h, payload, err := wire.ParseAudioFrame(dgram)
			if err != nil {
				t.Fatalf("bad audio frame: %v", err)
			}
			// One packet per datagram, never chunked — and it starts at the
			// Opus TOC, so the container's control header really was stripped.
			if len(payload) == 0 || len(payload) > wire.MaxAudioPayload {
				t.Errorf("audio payload = %d bytes, want a single Opus packet", len(payload))
			}
			if payload[0]>>3 != 31 || payload[0]&0x04 == 0 {
				t.Errorf("payload does not begin with a stereo fullband TOC: %#02x", payload[0])
			}
			seqs = append(seqs, h.Seq)
		}
	}

	// Audio's own sequence space, monotonic and gapless on a loopback link —
	// anchored on the FIRST seq observed, never on 0.
	//
	// Audio frames are unreliable datagrams with no per-frame join prime (the
	// hub caches the audio *config*, not the packets), so anything the
	// publisher emitted before this subscriber attached was never fanned out
	// to it. Demanding seqs[0] == 0 asserts that the viewer won a startup race
	// the relay never promised; it lost that race on a loaded CI runner
	// (2026-07-28, seqs 1..5) and turned an unrelated PR red. Contiguity of
	// what the viewer *does* receive is the real claim, and it still fails on
	// a genuine drop.
	for i, seq := range seqs {
		if want := seqs[0] + uint32(i); seq != want {
			t.Errorf("audio seq[%d] = %d, want %d (gap in a loopback stream)", i, seq, want)
		}
	}

	if st := sess.Stats(); st.AudioState != publisher.AudioActive {
		t.Errorf("AudioState = %q, want %q while packets are flowing", st.AudioState, publisher.AudioActive)
	}
}

// Decision 10's claim path under R17 rules, revised per docs/06 (2026-07-18):
// every /publish/{id} claim carries the relay-minted resume token (a bare
// claim is 403, the designed graced-ID-hijack fix), and a token-bearing claim
// of a live ID now SUPERSEDES the incumbent session — the relay cannot tell a
// zombie publisher from a live one inside the QUIC idle window, and the old
// 409 there forced the mint fallback that orphaned every viewer.
func TestReclaimSupersedesAgainstRealRelay(t *testing.T) {
	t.Parallel()
	relayURL, _ := startRelay(t)

	src := newFixtureSource(t, publisher.NewClock())
	gotID := make(chan string, 1)
	gotToken := make(chan string, 1)
	ended := make(chan struct{}, 1)
	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{
			OnBroadcastID: func(id string) { gotID <- id },
			OnResumeToken: func(token string) { gotToken <- token },
			OnEnded:       func() { ended <- struct{}{} },
		},
		publisher.Options{MediaFactory: src.factory()},
	)
	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}

	var id, token string
	select {
	case id = <-gotID:
	case <-time.After(10 * time.Second):
		t.Fatal("no broadcast code")
	}
	select {
	case token = <-gotToken:
	case <-time.After(10 * time.Second):
		t.Fatal("no resume token — an R17 relay mints one on every publish")
	}

	// A second publisher claiming the same live ID with the token wins the
	// slot (newest publisher wins) and announces the same code.
	src2 := newFixtureSource(t, publisher.NewClock())
	takenOver := make(chan string, 1)
	sess2 := publisher.New(
		publisher.Config{RelayURL: relayURL, BroadcastID: id, ResumeToken: token, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { takenOver <- id }},
		publisher.Options{MediaFactory: src2.factory()},
	)
	if err := sess2.Start(context.Background()); err != nil {
		t.Fatalf("superseding publisher Start = %v, want success", err)
	}
	select {
	case got := <-takenOver:
		if got != id {
			t.Errorf("takeover announced %q, want the original %q", got, id)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("takeover announced no code")
	}

	// The deposed first session ends on its own — the relay closes it with
	// CloseCodePublisherSuperseded — without Stop ever being called on it.
	select {
	case <-ended:
	case <-time.After(10 * time.Second):
		t.Fatal("first session did not end after being superseded")
	}

	// Without the token the same claim never reaches the takeover: 403, the
	// R17 hijack fix working as designed — supersede is owner-only.
	src2b := newFixtureSource(t, publisher.NewClock())
	sess2b := publisher.New(
		publisher.Config{RelayURL: relayURL, BroadcastID: id, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{},
		publisher.Options{MediaFactory: src2b.factory()},
	)
	err := sess2b.Start(context.Background())
	se, ok := publisher.AsStartError(err)
	if !ok {
		t.Fatalf("tokenless claim error = %v, want *StartError", err)
	}
	if se.Status != http.StatusForbidden {
		t.Errorf("tokenless claim status = %d, want 403 (resume token required)", se.Status)
	}
	// src2b is deliberately not Stop()ped: the claim failed at connect, so
	// the engine never Start()ed the source, and fixtureSource.Stop blocks
	// on a done channel only its (never-spawned) feeder goroutine closes.
	src.Stop()

	// A clean stop still leaves the ID reclaimable.
	sess2.Stop()
	src2.Stop()

	src3 := newFixtureSource(t, publisher.NewClock())
	reclaimed := make(chan string, 1)
	sess3 := publisher.New(
		publisher.Config{RelayURL: relayURL, BroadcastID: id, ResumeToken: token, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { reclaimed <- id }},
		publisher.Options{MediaFactory: src3.factory()},
	)
	if err := sess3.Start(context.Background()); err != nil {
		t.Fatalf("reclaim failed: %v", err)
	}
	defer sess3.Stop()
	select {
	case got := <-reclaimed:
		if got != id {
			t.Errorf("reclaimed %q, want the original %q", got, id)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("reclaim announced no code")
	}
}

// Sending a custom-scheme Origin end to end does not break the dial.
//
// This does NOT test origin *rejection*: the relay bypasses CheckOrigin for
// loopback (transport/server.go, for in-pod health probes), and this harness
// runs both ends on 127.0.0.1, so the whitelist is never consulted here. That
// enforcement is the relay's own concern and is verified over a real network
// (the field bug this fixes appeared gaming-PC → homelab, not on loopback); the
// engine's half — that it sends the configured/default Origin at all — is the
// unit test TestDialSendsOrigin. What this adds is the interop assurance that a
// gawk-broadcast://native Origin header is one the QUIC/H3 stack transmits and
// a real relay accepts, rather than choking on the unusual scheme.
func TestCustomOriginDoesNotBreakTheDial(t *testing.T) {
	t.Parallel()
	relayURL, _ := startRelay(t, "-allowed-origins", publisher.DefaultOrigin)

	src := newFixtureSource(t, publisher.NewClock())
	gotID := make(chan string, 1)
	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { gotID <- id }},
		publisher.Options{MediaFactory: src.factory()},
	)
	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("Start while sending %q as Origin: %v", publisher.DefaultOrigin, err)
	}
	defer sess.Stop()
	select {
	case <-gotID:
	case <-time.After(10 * time.Second):
		t.Fatal("no code: sending the native Origin header broke the dial")
	}
}

// R2's publish secret, end to end: the query param the browser is forced to
// use, and the 401 the browser cannot see.
func TestPublishSecretAgainstRealRelay(t *testing.T) {
	t.Parallel()
	relayURL, _ := startRelay(t, "-publish-secret", "s3cret")

	// Wrong secret → 401, as a sentence.
	src := newFixtureSource(t, publisher.NewClock())
	sess := publisher.New(
		publisher.Config{RelayURL: relayURL, PublishSecret: "wrong", Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{},
		publisher.Options{MediaFactory: src.factory()},
	)
	se, ok := publisher.AsStartError(sess.Start(context.Background()))
	if !ok {
		t.Fatal("want *StartError for a bad secret")
	}
	if se.Status != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", se.Status)
	}

	// Right secret → published.
	src2 := newFixtureSource(t, publisher.NewClock())
	gotID := make(chan string, 1)
	sess2 := publisher.New(
		publisher.Config{RelayURL: relayURL, PublishSecret: "s3cret", Insecure: true, Media: publisher.DefaultMediaConfig()},
		publisher.Callbacks{OnBroadcastID: func(id string) { gotID <- id }},
		publisher.Options{MediaFactory: src2.factory()},
	)
	if err := sess2.Start(context.Background()); err != nil {
		t.Fatalf("Start with the right secret: %v", err)
	}
	defer sess2.Stop()
	select {
	case <-gotID:
	case <-time.After(10 * time.Second):
		t.Fatal("no code with the correct secret")
	}
}

// StopBroadcast ends the broadcast at once (R78, close 4014), while Stop
// leaves it in the relay's grace period for a reclaim (docs/83 WG1). Both
// against the real relay: only its reading of the close code decides this.
func TestStopBroadcastEndsAndStopLeavesGraceAgainstRealRelay(t *testing.T) {
	t.Parallel()
	relayURL, opsAddr := startRelay(t)

	publish := func(t *testing.T) *publisher.Session {
		t.Helper()
		src := newFixtureSource(t, publisher.NewClock())
		gotID := make(chan string, 1)
		sess := publisher.New(
			publisher.Config{RelayURL: relayURL, Insecure: true, Media: publisher.DefaultMediaConfig()},
			publisher.Callbacks{OnBroadcastID: func(id string) { gotID <- id }},
			publisher.Options{MediaFactory: src.factory()},
		)
		if err := sess.Start(context.Background()); err != nil {
			t.Fatalf("Start: %v", err)
		}
		select {
		case <-gotID:
		case <-time.After(10 * time.Second):
			t.Fatal("no broadcast code announced")
		}
		return sess
	}
	broadcasts := func() (n, active int) {
		st := fetchStatusz(t, opsAddr)
		for _, b := range st.Broadcasts {
			n++
			if b.PublisherActive {
				active++
			}
		}
		return n, active
	}
	waitFor := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if ok() {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		n, a := broadcasts()
		t.Fatalf("%s: relay shows %d broadcasts, %d with an active publisher", what, n, a)
	}

	// Stop: the broadcast stays, publisher away, inside the 5-minute grace.
	dropped := publish(t)
	waitFor("publish", func() bool { _, a := broadcasts(); return a == 1 })
	if err := dropped.Stop(); err != nil {
		t.Fatal(err)
	}
	waitFor("Stop", func() bool { n, a := broadcasts(); return n == 1 && a == 0 })
	time.Sleep(500 * time.Millisecond)
	if n, _ := broadcasts(); n != 1 {
		t.Fatalf("after Stop the relay shows %d broadcasts, want 1 held in grace", n)
	}

	// StopBroadcast: its broadcast is gone at once, the other stays in grace.
	stopped := publish(t)
	waitFor("second publish", func() bool { n, a := broadcasts(); return n == 2 && a == 1 })
	if err := stopped.StopBroadcast(); err != nil {
		t.Fatal(err)
	}
	waitFor("StopBroadcast", func() bool { n, a := broadcasts(); return n == 1 && a == 0 })
}
