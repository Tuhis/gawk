// Command gawk-camsim is a room participant that watches a camera and does
// not behave (R89 CM8, docs/93 D22, §5.2 steps 5 and 6). The web app closes
// its camera sessions when it leaves a room and never dials one without a
// view ticket, so it cannot show what the relay does to a client that
// doesn't. This one:
//
//  1. joins the room asking for the camera capability and waits for the
//     roster to name a live camera;
//  2. dials /subscribe/<id> with NO view ticket, -viewers times: every dial
//     must be refused before the upgrade with 403;
//  3. asks for a view ticket (CameraWatch) and opens -viewers sessions with
//     it, which must all open, and holds them for -hold so a harness can
//     read which pods carry them;
//  4. ends its control session and keeps the camera sessions open, ignoring
//     that it is no longer in the room: the relay must close every one of
//     them with 4000, stated in-band first;
//  5. dials again with the old, still unexpired ticket, -viewers times: every
//     dial must be refused with 403.
//
// Behind a load balancer the -viewers flows spread over the pods, so steps
// 2, 4 and 5 are claims about every pod that got one; the harness reads the
// pods' /statusz during the hold to know that an edge pod did.
//
// stdout is one JSON line per step, and nothing else:
//
//	{"step":"joined","camera":"AB2CD3"}
//	{"step":"noTicket","dials":12,"refused":12}
//	{"step":"watching","sessions":12}
//	{"step":"revoked","sessions":12,"closed":12}
//	{"step":"redial","dials":12,"refused":12}
//
// Exit 0 when every step held; 1 with the reason on stderr when one did not;
// 2 on bad flags. A view ticket and a camera's broadcast ID are credentials
// of a kind: the ID is printed (the harness needs none of it, a person
// debugging does), the ticket never is.
package main

import (
	"context"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

type options struct {
	url      string
	insecure bool
	origin   string
	code     string
	nick     string
	viewers  int
	hold     time.Duration
	deadline time.Duration
	rampMs   int
}

func parseArgs(args []string) (options, error) {
	var o options
	fs := flag.NewFlagSet("gawk-camsim", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&o.url, "url", "https://127.0.0.1:4433", "relay base URL")
	fs.BoolVar(&o.insecure, "insecure", false, "skip TLS verification (dev certs)")
	fs.StringVar(&o.origin, "origin", "", "Origin header to send; required if the relay's -allowed-origins is non-empty")
	fs.StringVar(&o.code, "code", "", "the room to join (required): a room with cameras and one camera on")
	fs.StringVar(&o.nick, "nick", "camsim", "nickname in the roster")
	fs.IntVar(&o.viewers, "viewers", 12, "camera sessions to open, and dials to make in each refusal step")
	fs.DurationVar(&o.hold, "hold", 10*time.Second, "how long to hold the camera sessions before leaving the room")
	fs.DurationVar(&o.deadline, "deadline", 30*time.Second, "how long each wait may take: the camera in the roster, the view ticket, the relay closing the sessions")
	fs.IntVar(&o.rampMs, "ramp-ms", 25, "delay between dials (the relay rate-limits connections per address)")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	if o.code == "" {
		return o, errors.New("-code is required")
	}
	if o.viewers < 1 {
		return o, errors.New("-viewers must be at least 1")
	}
	if o.hold < 0 || o.deadline <= 0 {
		return o, errors.New("-hold must not be negative and -deadline must be positive")
	}
	o.url = strings.TrimRight(o.url, "/")
	return o, nil
}

func main() {
	o, err := parseArgs(os.Args[1:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "gawk-camsim: %v\n", err)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, o, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "gawk-camsim: FAIL: %v\n", err)
		os.Exit(1)
	}
}

type stepLine struct {
	Step     string `json:"step"`
	Camera   string `json:"camera,omitempty"`
	Dials    int    `json:"dials,omitempty"`
	Refused  int    `json:"refused,omitempty"`
	Sessions int    `json:"sessions,omitempty"`
	Closed   int    `json:"closed,omitempty"`
}

type sim struct {
	o   options
	d   *webtransport.Transport
	hdr http.Header
}

func run(ctx context.Context, o options, out io.Writer) error {
	s := &sim{o: o, d: &webtransport.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: o.insecure},
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
			MaxIdleTimeout:                   30 * time.Second,
			KeepAlivePeriod:                  10 * time.Second,
		},
	}}
	defer s.d.Close()
	if o.origin != "" {
		s.hdr = http.Header{"Origin": {o.origin}}
	}
	enc := json.NewEncoder(out)

	// 1. The room, with the camera capability, and a live camera in it.
	room, err := s.join(ctx)
	if err != nil {
		return err
	}
	defer room.close()
	camera, err := room.liveCamera(o.deadline)
	if err != nil {
		return err
	}
	_ = enc.Encode(stepLine{Step: "joined", Camera: camera})
	subscribe := o.url + "/subscribe/" + url.PathEscape(camera)

	// 2. No view ticket: refused on every pod a dial reaches.
	if err := s.refused(ctx, subscribe, "with no view ticket"); err != nil {
		return err
	}
	_ = enc.Encode(stepLine{Step: "noTicket", Dials: o.viewers, Refused: o.viewers})

	// 3. With the room's view ticket: every session opens.
	ticket, ttl, err := room.viewTicket(o.deadline)
	if err != nil {
		return err
	}
	ticketed := subscribe + "?camera=" + hex.EncodeToString(ticket)
	expires := time.Now().Add(ttl)
	watches := make([]*closeWatch, 0, o.viewers)
	for i := 0; i < o.viewers; i++ {
		sess, status, err := s.dial(ctx, ticketed)
		if err != nil {
			return fmt.Errorf("camera session %d with a view ticket did not open (HTTP status %d): %w", i+1, status, err)
		}
		defer sess.CloseWithError(0, "camsim done")
		watches = append(watches, watchClose(sess))
		if err := sleep(ctx, time.Duration(o.rampMs)*time.Millisecond); err != nil {
			return err
		}
	}
	_ = enc.Encode(stepLine{Step: "watching", Sessions: o.viewers})
	if err := sleep(ctx, o.hold); err != nil {
		return err
	}
	for i, w := range watches {
		if w.ended() {
			return fmt.Errorf("camera session %d ended (close code %d) while its viewer was still in the room", i+1, w.code)
		}
	}

	// 4. Leave the room and keep watching. The relay closes the sessions.
	room.close()
	for i, w := range watches {
		select {
		case <-w.done:
		case <-time.After(o.deadline):
			return fmt.Errorf("camera session %d is still open %s after its viewer left the room: the relay must close it", i+1, o.deadline)
		case <-ctx.Done():
			return ctx.Err()
		}
		if w.code != int(wire.CloseCodeBroadcastEnded) {
			return fmt.Errorf("camera session %d was closed with %d, want %d", i+1, w.code, wire.CloseCodeBroadcastEnded)
		}
		if w.notice != wire.CloseCodeBroadcastEnded {
			return fmt.Errorf("camera session %d was closed with %d but the in-band notice said %d: a browser reads only the notice", i+1, w.code, w.notice)
		}
	}
	_ = enc.Encode(stepLine{Step: "revoked", Sessions: o.viewers, Closed: o.viewers})

	// 5. The old ticket, still inside its life, is refused.
	if err := s.refused(ctx, ticketed, "with the view ticket of a participant who left"); err != nil {
		return err
	}
	if !time.Now().Before(expires) {
		return fmt.Errorf("the view ticket (%s) expired before the last redial: the refusals prove nothing about the revocation; lower -hold or -viewers", ttl)
	}
	_ = enc.Encode(stepLine{Step: "redial", Dials: o.viewers, Refused: o.viewers})
	return nil
}

// dial opens one session. A dial the relay refused before the upgrade
// returns its HTTP status; 0 means nothing answered.
func (s *sim) dial(ctx context.Context, target string) (*webtransport.Session, int, error) {
	dctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	rsp, sess, err := s.d.Dial(dctx, target, s.hdr)
	if err != nil {
		status := 0
		if rsp != nil {
			status = rsp.StatusCode
		}
		return nil, status, err
	}
	return sess, 0, nil
}

// refused dials target -viewers times and wants every dial refused with 403
// before the upgrade (docs/93 §5.2 step 5).
func (s *sim) refused(ctx context.Context, target, what string) error {
	for i := 0; i < s.o.viewers; i++ {
		sess, status, err := s.dial(ctx, target)
		if err == nil {
			_ = sess.CloseWithError(0, "camsim: this should not have opened")
			return fmt.Errorf("dial %d %s opened a session: the relay must refuse it", i+1, what)
		}
		if status != http.StatusForbidden {
			return fmt.Errorf("dial %d %s: HTTP status %d, want 403 (%v)", i+1, what, status, err)
		}
		if err := sleep(ctx, time.Duration(s.o.rampMs)*time.Millisecond); err != nil {
			return err
		}
	}
	return nil
}

func sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

// --- the room control session --------------------------------------------

type roomSession struct {
	sess   *webtransport.Session
	stream *webtransport.Stream
	events chan wire.RoomEvent
	failed chan error
	once   sync.Once
}

func (s *sim) join(ctx context.Context) (*roomSession, error) {
	target := s.o.url + "/room/" + url.PathEscape(s.o.code) + "?" + url.Values{"name": {s.o.nick}}.Encode()
	sess, status, err := s.dial(ctx, target)
	if err != nil {
		return nil, fmt.Errorf("join room %s (HTTP status %d): %w", s.o.code, status, err)
	}
	r := &roomSession{sess: sess, events: make(chan wire.RoomEvent, 64), failed: make(chan error, 1)}
	stream, err := sess.OpenStreamSync(ctx)
	if err != nil {
		r.close()
		return nil, fmt.Errorf("open the control stream: %w", err)
	}
	r.stream = stream
	hello, err := wire.AppendRoomHello(nil, wire.RoomHello{
		Protocol: wire.RoomProtocolVersion, ClientKind: wire.RoomClientWebViewer, WantCaps: wire.RoomCapCamera, Nickname: s.o.nick,
	})
	if err == nil {
		err = r.write(hello)
	}
	if err != nil {
		r.close()
		return nil, fmt.Errorf("send the hello: %w", err)
	}
	st, err := readRecord(stream)
	if err != nil {
		r.close()
		return nil, fmt.Errorf("read the first RoomState: %w", err)
	}
	state, err := wire.ParseRoomState(st)
	if err != nil {
		r.close()
		return nil, fmt.Errorf("the first record is not a RoomState: %w", err)
	}
	if state.Caps&wire.RoomCapCamera == 0 {
		r.close()
		return nil, fmt.Errorf("room %s has no cameras for this participant (caps 0x%02x)", s.o.code, state.Caps)
	}
	go r.pump()
	return r, nil
}

func (r *roomSession) write(msg []byte) error {
	rec, err := wire.AppendRoomRecord(nil, msg)
	if err != nil {
		return err
	}
	_, err = r.stream.Write(rec)
	return err
}

func (r *roomSession) command(kind uint8) error {
	msg, err := wire.AppendRoomCommand(nil, wire.RoomCommand{Kind: kind})
	if err != nil {
		return err
	}
	return r.write(msg)
}

// close ends the control session: to the relay, this participant has left.
func (r *roomSession) close() {
	r.once.Do(func() { _ = r.sess.CloseWithError(0, "camsim left the room") })
}

func readRecord(stream io.Reader) ([]byte, error) {
	var hdr [wire.RoomRecordHeaderSize]byte
	if _, err := io.ReadFull(stream, hdr[:]); err != nil {
		return nil, err
	}
	n, err := wire.ParseRoomRecordLength(hdr[:])
	if err != nil {
		return nil, err
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(stream, buf); err != nil {
		return nil, err
	}
	if len(buf) < 2 {
		return nil, wire.ErrBadRoomRecord
	}
	return buf, nil
}

// pump forwards every event the relay sends; a RoomState resync and a kind
// this build does not know are skipped.
func (r *roomSession) pump() {
	for {
		buf, err := readRecord(r.stream)
		if err != nil {
			r.failed <- err
			return
		}
		if buf[1] != wire.TypeRoomEvent {
			continue
		}
		e, err := wire.ParseRoomEvent(buf)
		if errors.Is(err, wire.ErrUnknownRoomKind) {
			continue
		}
		if err != nil {
			r.failed <- err
			return
		}
		r.events <- e
	}
}

// next returns the next event of the wanted kind. A CommandRejected for a
// camera command is an error: nothing here is meant to be refused.
func (r *roomSession) next(kind uint8, deadline time.Time, what string) (wire.RoomEvent, error) {
	for {
		select {
		case e := <-r.events:
			if e.Kind == kind {
				return e, nil
			}
			if e.Kind == wire.RoomEventCommandRejected {
				return e, fmt.Errorf("waiting for %s: the relay rejected command 0x%02x (reason %d): %s", what, e.Command, e.Reason, e.Message)
			}
		case err := <-r.failed:
			return wire.RoomEvent{}, fmt.Errorf("waiting for %s: the control session ended: %w", what, err)
		case <-time.After(time.Until(deadline)):
			return wire.RoomEvent{}, fmt.Errorf("timeout waiting for %s", what)
		}
	}
}

// liveCamera waits for a roster that names a live camera and returns its
// broadcast ID.
func (r *roomSession) liveCamera(within time.Duration) (string, error) {
	deadline := time.Now().Add(within)
	for {
		e, err := r.next(wire.RoomEventCameraRosterUpdated, deadline, "a live camera in the room's roster")
		if err != nil {
			return "", err
		}
		for _, c := range e.Cameras {
			if c.Live {
				return c.BroadcastID, nil
			}
		}
	}
}

func (r *roomSession) viewTicket(within time.Duration) ([]byte, time.Duration, error) {
	if err := r.command(wire.RoomCommandCameraWatch); err != nil {
		return nil, 0, fmt.Errorf("send CameraWatch: %w", err)
	}
	e, err := r.next(wire.RoomEventCameraViewTicket, time.Now().Add(within), "the view ticket")
	if err != nil {
		return nil, 0, err
	}
	return e.CameraViewTicket, time.Duration(e.CameraViewTTLMillis) * time.Millisecond, nil
}

// --- how a camera session ended --------------------------------------------

// closeWatch reads a session, as a browser does, until the relay closes it:
// the in-band SessionClosing notice is lost with its stream if nobody is
// reading when the close lands.
type closeWatch struct {
	done   chan struct{}
	notice uint32
	code   int
}

func watchClose(sess *webtransport.Session) *closeWatch {
	w := &closeWatch{done: make(chan struct{}), code: -1}
	go func() {
		defer close(w.done)
		for {
			str, err := sess.AcceptUniStream(context.Background())
			if err != nil {
				var se *webtransport.SessionError
				if errors.As(err, &se) {
					w.code = int(se.ErrorCode)
				}
				return
			}
			// One at a time: a camera's keyframes arrive about once a
			// second, and the notice is the last stream of the session.
			_ = str.SetReadDeadline(time.Now().Add(5 * time.Second))
			msg, _ := io.ReadAll(io.LimitReader(str, 8<<20))
			if len(msg) >= 2 && msg[1] == wire.TypeSessionClosing && w.notice == 0 {
				if code, err := wire.ParseSessionClosing(msg); err == nil {
					w.notice = code
				}
			}
		}
	}()
	return w
}

func (w *closeWatch) ended() bool {
	select {
	case <-w.done:
		return true
	default:
		return false
	}
}
