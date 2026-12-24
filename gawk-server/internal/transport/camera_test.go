package transport

// R89 CM2 (docs/93 §9), over real sessions on one relay: the two ticket
// gates, what each refusal looks like to a client, the camera's lifecycle
// and the off-path. camera_cluster_test.go runs the same things across
// pods; internal/roomsrv's tests cover every command and reject reason
// against fakes.

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// camRelay is one single-pod relay with rooms and, unless a test turns them
// off, cameras.
type camRelay struct {
	port int
	tls  *tls.Config
	hub  *hub.Registry
	srv  *Server
	reg  *roomsrv.Registry
}

func (c *camRelay) url(path string) string {
	return fmt.Sprintf("https://127.0.0.1:%d%s", c.port, path)
}

// wireCameraHooks is serve.wireRoomCameraSeams for a test registry.
func wireCameraHooks(o *roomsrv.Options, srv *Server) {
	o.CameraConfirm = srv.CameraConfirm
	o.OnCameraEnd = srv.CameraEnd
	o.OnCameraRevoked = srv.CameraRevoked
}

func startCamRelay(t *testing.T, ctx context.Context, cfgMutate func(*config.Config), optMutate func(*roomsrv.Options)) *camRelay {
	t.Helper()
	cfg := config.Config{MaxSubscribers: 5, MaxIdleTimeout: 30 * time.Second, KeepAlivePeriod: 10 * time.Second,
		BroadcastGrace: 5 * time.Minute, Rooms: true, RoomCameras: true, MaxRoomCameras: 8}
	if cfgMutate != nil {
		cfgMutate(&cfg)
	}
	cert, err := tlsutil.GenerateDevCert([]string{"localhost", "127.0.0.1"}, time.Hour)
	if err != nil {
		t.Fatalf("GenerateDevCert: %v", err)
	}
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := pc.LocalAddr().(*net.UDPAddr).Port
	pc.Close()
	cfg.Addr = fmt.Sprintf("127.0.0.1:%d", port)
	// The hub's lifecycle hooks reach the room registry, as serve's
	// hubHooks do: a camera's 4014 and its publisher's drop are told to
	// the roster by them.
	var reg *roomsrv.Registry
	r := hub.NewRegistry(discardLog, hub.Options{
		MaxSubscribers: cfg.MaxSubscribers, BroadcastGrace: cfg.BroadcastGrace, MaxBroadcasts: cfg.MaxBroadcasts,
		Hooks: hub.Hooks{
			OnPublisherClosed:  func(id string) { reg.PublisherClosed(id) },
			OnBroadcastExpired: func(id string) { reg.BroadcastExpired(id) },
		},
	})
	srv := New(cfg, r, func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return &cert, nil }, discardLog,
		metrics.NewServerMetrics(prometheus.NewRegistry()))
	opts := roomsrv.Options{Broadcasts: srv.RoomBroadcasts(), Obfuscate: r.ObfuscateID, Log: discardLog, EmptyGrace: time.Hour,
		Cameras: roomsrv.CameraOptions{Enabled: cfg.RoomCameras, MaxPerRoom: cfg.MaxRoomCameras}}
	wireCameraHooks(&opts, srv)
	if optMutate != nil {
		optMutate(&opts)
	}
	reg = roomsrv.NewRegistry(opts)
	srv.SetRooms(reg)
	go func() { _ = srv.Run(ctx) }()
	pool := x509.NewCertPool()
	pool.AddCert(cert.Leaf)
	tlsCfg := &tls.Config{RootCAs: pool, ServerName: "localhost", NextProtos: []string{"h3"}}
	return &camRelay{port: port, tls: tlsCfg, hub: r, srv: srv, reg: reg}
}

// helloCaps opens the control stream with the given wantCaps.
func helloCaps(t *testing.T, ctx context.Context, sess *webtransport.Session, nick string, caps uint8) *roomClient {
	t.Helper()
	stream, err := sess.OpenStreamSync(ctx)
	if err != nil {
		t.Fatalf("OpenStreamSync: %v", err)
	}
	c := &roomClient{sess: sess, stream: stream}
	msg, err := wire.AppendRoomHello(nil, wire.RoomHello{Protocol: wire.RoomProtocolVersion, ClientKind: wire.RoomClientWebViewer, Nickname: nick, WantCaps: caps})
	if err != nil {
		t.Fatal(err)
	}
	c.send(t, msg)
	return c
}

// joinCamera joins a room asking for cameras and returns the client after
// its first RoomState and roster.
func joinCamera(t *testing.T, ctx context.Context, url string, clientTLS *tls.Config, nick string) (*roomClient, wire.RoomState) {
	t.Helper()
	c := helloCaps(t, ctx, dial(t, ctx, url, clientTLS), nick, wire.RoomCapCamera)
	st := c.nextState(t)
	if st.Caps&wire.RoomCapCamera == 0 {
		t.Fatalf("%s: caps = 0x%02x, want the camera bit", nick, st.Caps)
	}
	c.nextEvent(t, wire.RoomEventCameraRosterUpdated)
	return c, st
}

// cameraTicket asks for a publish ticket.
func cameraTicket(t *testing.T, c *roomClient) (ticketHex string, nonce []byte) {
	t.Helper()
	c.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	e := c.nextEvent(t, wire.RoomEventCameraTicket)
	return hex.EncodeToString(e.CameraTicket), append([]byte(nil), e.CameraNonce...)
}

// viewTicket asks for a view ticket.
func viewTicket(t *testing.T, c *roomClient) string {
	t.Helper()
	c.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraWatch})
	return hex.EncodeToString(c.nextEvent(t, wire.RoomEventCameraViewTicket).CameraViewTicket)
}

// rosterWith reads roster events until one lists exactly the wanted camera
// IDs (in participant order), and returns it.
func rosterWith(t *testing.T, c *roomClient, ids ...string) wire.RoomEvent {
	t.Helper()
	for {
		e := c.nextEvent(t, wire.RoomEventCameraRosterUpdated)
		if len(e.Cameras) != len(ids) {
			continue
		}
		match := true
		for i, id := range ids {
			if e.Cameras[i].BroadcastID != id {
				match = false
			}
		}
		if match {
			return e
		}
	}
}

// startCamera runs the app's publish flow on publishURL (which may be
// another pod's): ticket, CONNECT /publish?camera=, attach.
func startCamera(t *testing.T, ctx context.Context, c *roomClient, publishBase string, clientTLS *tls.Config) (pub *webtransport.Session, id, tokenHex string) {
	t.Helper()
	ticket, nonce := cameraTicket(t, c)
	pub = dial(t, ctx, publishBase+"/publish?camera="+ticket, clientTLS)
	id, tokenHex = readPublisherHandshake(t, ctx, pub)
	token, _ := hex.DecodeString(tokenHex)
	c.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: id, ResumeToken: token, CameraNonce: nonce})
	rosterWith(t, c, id)
	return pub, id, tokenHex
}

// camCloseCode drains a session until the relay closes it and returns the
// close code. The code must also have been stated in-band first: a browser
// reads only that (docs/59).
func camCloseCode(t *testing.T, ctx context.Context, sess *webtransport.Session) int {
	t.Helper()
	notice, _, code, _ := drainUntilClosed(t, ctx, sess)
	if notice == 0 {
		t.Errorf("closed with %d and no in-band notice: a browser would read no code", code)
	}
	return int(code)
}

// closeWatch reads a session from now until the relay closes it, as a
// browser does: a session that is closed while nobody reads it loses the
// in-band notice with its streams. Start it before the thing that closes.
type closeWatch struct {
	done   chan struct{}
	notice uint32
	code   int
}

func watchClose(ctx context.Context, sess *webtransport.Session) *closeWatch {
	w := &closeWatch{done: make(chan struct{}), code: -1}
	go func() {
		defer close(w.done)
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		for {
			str, err := sess.AcceptUniStream(ctx)
			if err != nil {
				var se *webtransport.SessionError
				if errors.As(err, &se) {
					w.code = int(se.ErrorCode)
				}
				return
			}
			_ = str.SetReadDeadline(time.Now().Add(2 * time.Second))
			msg, _ := io.ReadAll(io.LimitReader(str, 1<<20))
			if len(msg) >= 2 && msg[1] == wire.TypeSessionClosing {
				if code, err := wire.ParseSessionClosing(msg); err == nil && w.notice == 0 {
					w.notice = code
				}
			}
		}
	}()
	return w
}

// want waits for the close and checks that the code is one of codes and
// that it was stated in-band first.
func (w *closeWatch) want(t *testing.T, who string, codes ...int) {
	t.Helper()
	select {
	case <-w.done:
	case <-time.After(25 * time.Second):
		t.Fatalf("%s: the session was not closed", who)
	}
	if w.notice == 0 {
		t.Errorf("%s: closed with %d and no in-band notice: a browser would read no code", who, w.code)
	}
	for _, c := range codes {
		if w.code == c {
			return
		}
	}
	t.Fatalf("%s: closed with %d (notice %d), want one of %v", who, w.code, w.notice, codes)
}

func hubHas(r *hub.Registry, id string) bool {
	_, _, known := r.BroadcastState(id)
	return known
}

// The whole path on a relay with -publish-secret: a camera is published
// with a ticket and no secret, labelled, and watched only with a view ticket
// of its room. Every refusal of the subscribe is a 403 before the upgrade,
// and a stream's subscribe is what it always was.
func TestCameraPublishAndWatchOverTheWire(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, func(c *config.Config) { c.PublishSecret = "s3cret" },
		func(o *roomsrv.Options) { o.Cameras.ViewTicketTTL = 700 * time.Millisecond })
	for _, code := range []string{"faces", "others"} {
		if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: code, Cameras: true}); err != nil {
			t.Fatal(err)
		}
	}
	// Without the secret, an ordinary publish is refused as ever; with a
	// garbage camera ticket it is a 403, not a way around the secret.
	expectStatus(t, ctx, relay.url("/publish"), relay.tls, http.StatusUnauthorized)
	expectStatus(t, ctx, relay.url("/publish?camera=00ff"), relay.tls, http.StatusForbidden)
	expectStatus(t, ctx, relay.url("/publish?camera="), relay.tls, http.StatusForbidden)

	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	ticket, nonce := cameraTicket(t, alice)
	pub := dial(t, ctx, relay.url("/publish?camera="+ticket), relay.tls)
	defer pub.CloseWithError(0, "")
	id, tokenHex := readPublisherHandshake(t, ctx, pub)
	// The ticket is single use: a replay is refused at /publish.
	expectStatus(t, ctx, relay.url("/publish?camera="+ticket), relay.tls, http.StatusForbidden)
	// A view ticket never publishes.
	expectStatus(t, ctx, relay.url("/publish?camera="+viewTicket(t, alice)), relay.tls, http.StatusForbidden)

	token, _ := hex.DecodeString(tokenHex)
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: id, ResumeToken: token, CameraNonce: nonce})
	if e := rosterWith(t, alice, id); !e.Cameras[0].Live {
		t.Fatalf("roster = %+v", e.Cameras)
	}

	// Labelled as a camera wherever broadcasts are listed (D12), keyed by
	// the HMAC in /statusz, with the room only on the admin row.
	if row := relay.hub.Stats().Broadcasts[relay.hub.ObfuscateID(id)]; row.Kind != hub.KindCamera {
		t.Fatalf("/statusz row = %+v, want kind camera", row)
	}
	admin := relay.hub.AdminStats()
	if len(admin) != 1 || admin[0].Kind != hub.KindCamera || admin[0].CameraRoom != "faces" {
		t.Fatalf("admin rows = %+v", admin)
	}

	// Watching: every way of not holding a valid view ticket of this room.
	sub := relay.url("/subscribe/" + id)
	expectStatus(t, ctx, sub, relay.tls, http.StatusForbidden)                   // no ticket
	expectStatus(t, ctx, sub+"?camera=zz", relay.tls, http.StatusForbidden)      // not hex
	expectStatus(t, ctx, sub+"?camera="+ticket, relay.tls, http.StatusForbidden) // a publish ticket
	expectStatus(t, ctx, sub+"?camera="+strings.Repeat("ab", 90), relay.tls, http.StatusForbidden)
	other, _ := joinCamera(t, ctx, relay.url("/room/others"), relay.tls, "outsider")
	expectStatus(t, ctx, sub+"?camera="+viewTicket(t, other), relay.tls, http.StatusForbidden) // another room's

	view := viewTicket(t, alice)
	viewer := dial(t, ctx, sub+"?camera="+view, relay.tls)
	defer viewer.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool { return localViewers(relay.hub, id) == 1 }, "the camera viewer to be subscribed")
	// The ticket is reusable inside its lifetime, and refused after it.
	second := dial(t, ctx, sub+"?camera="+view, relay.tls)
	second.CloseWithError(0, "")
	time.Sleep(800 * time.Millisecond)
	expectStatus(t, ctx, sub+"?camera="+view, relay.tls, http.StatusForbidden)
	// The session opened with it stays: a ticket is checked when a session
	// opens.
	if localViewers(relay.hub, id) != 1 {
		t.Fatal("the open viewer session was closed when its ticket expired")
	}

	// A stream's /subscribe is unchanged: no ticket, and a stray camera
	// parameter means nothing.
	stream := dial(t, ctx, relay.url("/publish?secret=s3cret"), relay.tls)
	defer stream.CloseWithError(0, "")
	streamID, _ := readPublisherHandshake(t, ctx, stream)
	if row := relay.hub.Stats().Broadcasts[relay.hub.ObfuscateID(streamID)]; row.Kind != "" {
		t.Fatalf("a stream's row has kind %q", row.Kind)
	}
	dial(t, ctx, relay.url("/subscribe/"+streamID), relay.tls).CloseWithError(0, "")
	dial(t, ctx, relay.url("/subscribe/"+streamID+"?camera=00"), relay.tls).CloseWithError(0, "")
}

// A camera never reconnects on its resume token (D6). On a relay with
// -publish-secret a reclaim of its ID without the secret is refused while it
// is live, after 4014, after its owner was removed and after the publisher
// grace; with the secret, a live camera's ID is still not resumable.
func TestCameraReclaimNeedsThePublishSecret(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, func(c *config.Config) { c.PublishSecret = "s3cret" },
		func(o *roomsrv.Options) { o.Cameras.PublisherGrace = 200 * time.Millisecond })
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	reclaim := func(id, tokenHex, secret string) string {
		u := relay.url("/publish/" + id + "?resume=" + tokenHex)
		if secret != "" {
			u += "&secret=" + secret
		}
		return u
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")

	// Live.
	pub, id, tok := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	expectStatus(t, ctx, reclaim(id, tok, ""), relay.tls, http.StatusUnauthorized)
	expectStatus(t, ctx, reclaim(id, tok, "s3cret"), relay.tls, http.StatusForbidden)
	if !hubHas(relay.hub, id) {
		t.Fatal("a refused reclaim ended the camera")
	}
	// After 4014.
	pub.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeBroadcasterStopped), "camera off")
	rosterWith(t, alice)
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "4014 to end the camera")
	expectStatus(t, ctx, reclaim(id, tok, ""), relay.tls, http.StatusUnauthorized)

	// After the publisher grace.
	pub, id, tok = startCamera(t, ctx, alice, relay.url(""), relay.tls)
	pub.CloseWithError(0, "dropped")
	if e := rosterWith(t, alice, id); e.Cameras[0].Live {
		// The first roster naming it may be the attach's; the next is the drop.
		if e = rosterWith(t, alice, id); e.Cameras[0].Live {
			t.Fatalf("roster after the drop = %+v", e.Cameras)
		}
	}
	rosterWith(t, alice)
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the grace to end the camera")
	expectStatus(t, ctx, reclaim(id, tok, ""), relay.tls, http.StatusUnauthorized)

	// After its owner was removed (their control session closed).
	pub, id, tok = startCamera(t, ctx, alice, relay.url(""), relay.tls)
	alice.sess.CloseWithError(0, "")
	if code := camCloseCode(t, ctx, pub); code != wire.CloseCodeBroadcastEnded {
		t.Fatalf("the removed owner's publisher closed with %d, want the terminal 4000", code)
	}
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the removal to end the camera")
	expectStatus(t, ctx, reclaim(id, tok, ""), relay.tls, http.StatusUnauthorized)
}

// hubCloseRecorder is a publisher connection as the hub sees it.
type hubCloseRecorder struct{ codes chan uint32 }

func (c hubCloseRecorder) CloseWithError(code uint32, _ string) error {
	c.codes <- code
	return nil
}

// Two callers can end one camera at once (its ticket expiring and the home's
// end). The first takes the session to close it; the second finds it taken
// and goes on to the hub's removal, which must not find the publisher still
// attached: closing it there skips the in-band notice.
func TestCameraEndedTwiceLeavesThePublisherToTheFirst(t *testing.T) {
	r := hub.NewRegistry(discardLog, hub.Options{BroadcastGrace: time.Minute})
	s := &Server{registry: r, log: discardLog}
	id, pub, err := r.StartCameraPublish("faces", 0)
	if err != nil {
		t.Fatal(err)
	}
	conn := hubCloseRecorder{codes: make(chan uint32, 1)}
	if !pub.BindConn(conn) {
		t.Fatal("BindConn")
	}
	cp := s.trackCameraPublish(roomsrv.CameraTicket{Code: "faces", Expiry: time.Now().Add(time.Hour)}, id, pub, &fakeDrainSession{})

	// The first caller, stopped between taking the session and detaching.
	s.cams.mu.Lock()
	cp.sess = nil
	s.cams.mu.Unlock()

	s.endCameraPublish(cp)
	if hubHas(r, id) {
		t.Fatal("the camera survived its end")
	}
	select {
	case code := <-conn.codes:
		t.Fatalf("the hub closed the publisher itself, with %d", code)
	default:
	}
}

// A camera publish that is never attached is ended by the pod holding it at
// the ticket's expiry (D7).
func TestCameraNeverAttachedIsEnded(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, func(o *roomsrv.Options) { o.Cameras.PublishTicketTTL = 500 * time.Millisecond })
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	ticket, _ := cameraTicket(t, alice)
	pub := dial(t, ctx, relay.url("/publish?camera="+ticket), relay.tls)
	id, _ := readPublisherHandshake(t, ctx, pub)
	if code := camCloseCode(t, ctx, pub); code != wire.CloseCodeBroadcastEnded {
		t.Fatalf("the unattached publisher closed with %d, want 4000", code)
	}
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the unattached camera to be ended")
	if row := relay.reg.Stats()[relay.hub.ObfuscateID("faces")]; row.Cameras != 0 || row.CamerasStarting != 0 {
		t.Fatalf("room row = %+v", row)
	}

	// The ticket itself is past its expiry too: it publishes nothing more.
	expectStatus(t, ctx, relay.url("/publish?camera="+ticket), relay.tls, http.StatusForbidden)

	// A second CameraStart supersedes a ticket whose broadcast was never
	// attached: the home has the pod end that broadcast at once, by nonce,
	// well before the ticket would expire.
	ticket, _ = cameraTicket(t, alice)
	pub = dial(t, ctx, relay.url("/publish?camera="+ticket), relay.tls)
	id, _ = readPublisherHandshake(t, ctx, pub)
	superseded := watchClose(ctx, pub)
	began := time.Now()
	cameraTicket(t, alice)
	superseded.want(t, "the superseded ticket's publisher", wire.CloseCodeBroadcastEnded)
	if took := time.Since(began); took > 450*time.Millisecond {
		t.Fatalf("the superseded broadcast was ended after %s: by the ticket's expiry, not by the new CameraStart", took)
	}
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the superseded camera to be ended")

	// The same for a publisher that goes away before attaching: nothing is
	// left in the hub's grace.
	ticket, _ = cameraTicket(t, alice)
	pub = dial(t, ctx, relay.url("/publish?camera="+ticket), relay.tls)
	id, _ = readPublisherHandshake(t, ctx, pub)
	pub.CloseWithError(0, "gone")
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the abandoned camera to be ended")
}

// A camera dies with its owner's control session (D6), with 4014 to its
// viewers. A participant who leaves has the camera sessions they were
// watching closed, and their still-unexpired ticket refused afterwards
// (D22), while the camera itself plays on for everyone else.
func TestCameraEndsWithItsOwnerAndLeavingRevokesTheView(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	bob, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
	carol, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "carol")
	pub, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	sub := relay.url("/subscribe/" + id)

	bobView := viewTicket(t, bob)
	bobSess := dial(t, ctx, sub+"?camera="+bobView, relay.tls)
	carolSess := dial(t, ctx, sub+"?camera="+viewTicket(t, carol), relay.tls)
	waitFor(t, 5*time.Second, func() bool { return localViewers(relay.hub, id) == 2 }, "both viewers")

	// Bob leaves: his session is closed by the relay, terminally, and his
	// ticket opens nothing more. Carol and the camera are untouched.
	bob.sess.CloseWithError(0, "")
	if code := camCloseCode(t, ctx, bobSess); code != wire.CloseCodeBroadcastEnded {
		t.Fatalf("the leaver's camera session closed with %d, want 4000", code)
	}
	expectStatus(t, ctx, sub+"?camera="+bobView, relay.tls, http.StatusForbidden)
	if localViewers(relay.hub, id) != 1 || !hubHas(relay.hub, id) {
		t.Fatalf("a leave disturbed the camera: %d viewers", localViewers(relay.hub, id))
	}

	// Alice's control session drops: the camera ends at once.
	carolClose, pubClose := watchClose(ctx, carolSess), watchClose(ctx, pub)
	alice.sess.CloseWithError(0, "")
	carolClose.want(t, "the camera's viewer", wire.CloseCodeBroadcasterStopped)
	pubClose.want(t, "the camera's publisher", wire.CloseCodeBroadcastEnded)
	rosterWith(t, carol)
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the camera to be gone")
}

// A dropped publisher keeps the entry, not live; the owner re-tickets and
// re-attaches, and the old broadcast is ended with 4014 after the roster
// names the new one.
func TestCameraRepublishInsideTheGrace(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, func(c *config.Config) { c.MaxRoomCameras = 1 }, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	bob, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
	pub, oldID, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	rosterWith(t, bob, oldID)
	viewer := dial(t, ctx, relay.url("/subscribe/"+oldID+"?camera="+viewTicket(t, bob)), relay.tls)

	pub.CloseWithError(0, "network drop")
	for {
		if e := rosterWith(t, bob, oldID); !e.Cameras[0].Live {
			break
		}
	}
	_, newID, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	if newID == oldID {
		t.Fatal("a new camera reused the old broadcast ID")
	}
	rosterWith(t, bob, newID)
	if code := camCloseCode(t, ctx, viewer); code != wire.CloseCodeBroadcasterStopped {
		t.Fatalf("the old camera's viewer closed with %d, want 4014", code)
	}
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, oldID) && hubHas(relay.hub, newID) }, "the old broadcast to be ended")
}

// An operator's kill ends a camera with 4006, takes it off the roster at
// once, and its owner gets no new camera in that room session.
func TestCameraKillBarsItsOwner(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	_, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	viewer := dial(t, ctx, relay.url("/subscribe/"+id+"?camera="+viewTicket(t, alice)), relay.tls)
	waitFor(t, 5*time.Second, func() bool { return localViewers(relay.hub, id) == 1 }, "the viewer")

	relay.srv.HandleBanAdded(idBan(id, "kill"))
	if code := camCloseCode(t, ctx, viewer); code != wire.CloseCodeTerminatedByOperator {
		t.Fatalf("the killed camera's viewer closed with %d, want 4006", code)
	}
	rosterWith(t, alice)
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
	if e := alice.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandCameraStart || e.Reason != wire.RoomRejectForbidden {
		t.Fatalf("CameraStart after a kill = %+v, want Forbidden", e)
	}
}

// Turning a static room's cameras off while it is live (§5.2 step 0): every
// participant gets a RoomState without the bit, every camera ends with 4014,
// every camera viewer session closes, and tickets from before the change
// open nothing.
func TestStaticRoomCamerasOffEndsEverything(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	bob, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
	pub, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	view := viewTicket(t, bob)
	viewer := dial(t, ctx, relay.url("/subscribe/"+id+"?camera="+view), relay.tls)
	pendingTicket, pendingNonce := cameraTicket(t, bob)

	viewerClose, pubClose := watchClose(ctx, viewer), watchClose(ctx, pub)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces"}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []*roomClient{alice, bob} {
		for {
			if st, err := wire.ParseRoomState(c.next(t)); err == nil {
				if st.Caps != 0 {
					t.Fatalf("caps after cameras off = 0x%02x", st.Caps)
				}
				break
			}
		}
	}
	// The camera ending and the room-wide close both say 4014: cameras off
	// revokes nobody's own access, so the viewer never reads 4000 for it.
	viewerClose.want(t, "the viewer", wire.CloseCodeBroadcasterStopped)
	pubClose.want(t, "the publisher", wire.CloseCodeBroadcastEnded)
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "the camera to end")
	expectStatus(t, ctx, relay.url("/publish?camera="+pendingTicket), relay.tls, http.StatusForbidden)
	bob.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: make([]byte, 16), CameraNonce: pendingNonce})
	if e := bob.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandCameraAttach {
		t.Fatalf("a late attach = %+v, want a reject", e)
	}

	// Back on: a fresh camera works, and the old view ticket is from the
	// same epoch and participant, so it is valid again only if the
	// participant is sent one again. It was revoked with the room.
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	if st := alice.nextState(t); st.Caps != wire.RoomCapCamera {
		t.Fatalf("caps after cameras on = 0x%02x", st.Caps)
	}
	_, id2, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	expectStatus(t, ctx, relay.url("/subscribe/"+id2+"?camera="+view), relay.tls, http.StatusForbidden)
}

// `?cameras=1` on /room/new (D25): with -room-cameras the room has cameras,
// without the parameter it does not, and a relay with cameras off ignores
// the parameter and mints the room.
func TestRoomNewCamerasParameter(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	mint := func(relay *camRelay, param string) wire.RoomState {
		_, id, tok := dialPublisherHandshake(t, ctx, relay.port, relay.tls)
		c := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/new?broadcast="+id+"&resume="+tok+param), relay.tls), "creator", wire.RoomCapCamera)
		return c.nextState(t)
	}
	on := startCamRelay(t, ctx, nil, nil)
	if st := mint(on, "&cameras=1"); st.Caps != wire.RoomCapCamera {
		t.Fatalf("cameras=1: caps = 0x%02x", st.Caps)
	}
	if st := mint(on, ""); st.Caps != 0 {
		t.Fatalf("no parameter: caps = 0x%02x", st.Caps)
	}
	off := startCamRelay(t, ctx, func(c *config.Config) { c.RoomCameras = false }, nil)
	if st := mint(off, "&cameras=1"); st.Caps != 0 || st.Code == "" {
		t.Fatalf("cameras off: state = %+v, want a room without cameras", st)
	}
	// With cameras off the camera parameter of /publish means nothing: the
	// publish is an ordinary one.
	plain := dial(t, ctx, off.url("/publish?camera=00"), off.tls)
	id, _ := readPublisherHandshake(t, ctx, plain)
	if row := off.hub.Stats().Broadcasts[off.hub.ObfuscateID(id)]; row.Kind != "" {
		t.Fatalf("cameras off: a publish with ?camera= is labelled %q", row.Kind)
	}
}

// -camera-max-bandwidth reaches the hub of a camera and of nothing else:
// what a camera sends above it is dropped at ingest (D8).
func TestCameraIngestCapIsEnforced(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, func(c *config.Config) { c.CameraMaxBandwidthBytes = 2000 }, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	pub, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	stream, streamID := dialPublisherAndGetID(t, ctx, relay.port, relay.tls)
	payload := make([]byte, 1000)
	for i := 0; i < 20; i++ {
		if err := pub.SendDatagram(payload); err != nil {
			t.Fatal(err)
		}
		if err := stream.SendDatagram(payload); err != nil {
			t.Fatal(err)
		}
	}
	waitFor(t, 5*time.Second, func() bool {
		return relay.hub.Stats().Broadcasts[relay.hub.ObfuscateID(id)].IngestCapDroppedBytes >= 10_000
	}, "the camera's ingest cap to drop")
	if row := relay.hub.Stats().Broadcasts[relay.hub.ObfuscateID(streamID)]; row.IngestCapDroppedBytes != 0 {
		t.Fatalf("a stream was capped: %+v", row)
	}
}

// A camera publish the mint gate refuses (an R74 PoP relay's reservation
// at its home) leaves no hub behind: a camera never sits out the broadcast
// grace (D6), as claimMint already ensures for a refused origin claim.
func TestCameraRefusedByTheMintGateLeavesNoHub(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	relay.srv.SetHomeLink(&recordingHomeLink{recordingMintGate: recordingMintGate{err: errors.New("link down")}})
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	ticket, _ := cameraTicket(t, alice)
	pub := dial(t, ctx, relay.url("/publish?camera="+ticket), relay.tls)
	if code := sessionCloseCode(t, pub); code != http.StatusServiceUnavailable {
		t.Fatalf("the refused camera publish closed with %d, want 503", code)
	}
	waitFor(t, 5*time.Second, func() bool { return len(relay.hub.Stats().Broadcasts) == 0 },
		"the refused camera's hub to be removed, not left to the broadcast grace")
}

// What a camera viewer reads, by cause (docs/93 §5.2): 4014 whenever the
// camera itself is gone, including a dial that finds it already gone with a
// view ticket that is still good; the usual 404 for a dial without one; and
// 4000 only for its own revocation (the leave test above).
func TestCameraViewerReads4014WhenTheCameraIsGone(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, nil)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	bob, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
	pub, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	view := viewTicket(t, bob)
	// Off as the app turns it off: 4014 on the publish session and
	// CameraStop on the control session. The close code alone is not
	// enough here: this client drops its QUIC connection with the session,
	// and when that overtakes the close capsule the relay reads a plain
	// drop and holds the camera for the publisher grace.
	pub.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeBroadcasterStopped), "camera off")
	alice.command(t, wire.RoomCommand{Kind: wire.RoomCommandCameraStop})
	waitFor(t, 5*time.Second, func() bool { return !hubHas(relay.hub, id) }, "camera off to end the camera")

	sub := relay.url("/subscribe/" + id)
	if code := camCloseCode(t, ctx, dial(t, ctx, sub+"?camera="+view, relay.tls)); code != wire.CloseCodeBroadcasterStopped {
		t.Fatalf("a dial to a camera that just ended closed with %d, want 4014", code)
	}
	// Without a good view ticket nothing is said: the usual 404.
	expectStatus(t, ctx, sub, relay.tls, http.StatusNotFound)
	expectStatus(t, ctx, sub+"?camera=00ff", relay.tls, http.StatusNotFound)
	// A participant who left holds a ticket that is revoked: 404 too.
	bob.sess.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool {
		return relay.reg.Stats()[relay.hub.ObfuscateID("faces")].Participants == 1
	}, "bob to be gone")
	expectStatus(t, ctx, sub+"?camera="+view, relay.tls, http.StatusNotFound)
}

// An IP ban revokes camera viewing from that address (D22's "removed or
// banned"): the camera viewer sessions it holds close with 4000, on the pod
// that holds them, and a dial from it is refused before the upgrade even
// with a fresh view ticket. The camera itself is not the banned party and
// plays on. Its publisher has dropped here (it shares the test's one
// address), so the ban's kill of live publishers does not end the camera.
func TestCameraIPBanRevokesTheViewer(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCamRelay(t, ctx, nil, func(o *roomsrv.Options) { o.Cameras.PublisherGrace = time.Minute })
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
		t.Fatal(err)
	}
	alice, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
	bob, _ := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
	pub, id, _ := startCamera(t, ctx, alice, relay.url(""), relay.tls)
	sub := relay.url("/subscribe/" + id)
	viewer := dial(t, ctx, sub+"?camera="+viewTicket(t, bob), relay.tls)
	waitFor(t, 5*time.Second, func() bool { return localViewers(relay.hub, id) == 1 }, "bob's camera session")
	pub.CloseWithError(0, "network drop")
	for {
		if e := rosterWith(t, alice, id); !e.Cameras[0].Live {
			break
		}
	}

	closed := watchClose(ctx, viewer)
	rec := ipBan("127.0.0.1/32", "test")
	relay.srv.SetModeration(banSet(t, rec))
	relay.srv.HandleBanAdded(rec)
	closed.want(t, "the banned address's camera session", wire.CloseCodeBroadcastEnded)
	expectStatus(t, ctx, sub+"?camera="+viewTicket(t, bob), relay.tls, http.StatusForbidden)
	if !hubHas(relay.hub, id) {
		t.Fatal("the ban ended the camera it did not name")
	}
}

// localViewers is how many watching humans r serves on broadcast id: edge
// sessions and stripe legs are not viewers.
func localViewers(r *hub.Registry, id string) int {
	n := 0
	for _, d := range r.Stats().Broadcasts[r.ObfuscateID(id)].SubscriberDetails {
		if !d.Internal && !d.StripeLeg {
			n++
		}
	}
	return n
}
