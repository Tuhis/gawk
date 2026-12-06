package transport

import (
	"context"
	"crypto/tls"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R91 CL1 (docs/95 §5.1, §9): CONNECT /room/new?call=1. The gates and
// their order are walked through the handler with a recorder (which cannot
// upgrade, so a mint that passes every gate reads 403 with the
// upgrade_failed outcome); the session, the cap across live rooms and the
// refused origin run over real QUIC.

// callsOn is -room-calls -room-cameras as roomOptions maps them.
func callsOn(o *roomsrv.Options) {
	o.Cameras = roomsrv.CameraOptions{Enabled: true, MaxPerRoom: 8}
	o.Calls = roomsrv.CallOptions{Enabled: true, MaxPerIP: 2}
}

func callVoiceOn(o *roomsrv.Options) {
	o.Voice = roomsrv.VoiceOptions{Enabled: true, PublicURL: "https://voice.example/voice", TicketSecret: []byte("0123456789abcdef0123"), MaxRooms: 4, MaxUsersPerRoom: 8}
}

// callReq is a call mint from addr (host only).
func callReq(addr, query string) *http.Request {
	req := roomNewReq("call=1" + query)
	req.RemoteAddr = addr + ":40000"
	return req
}

// callOutcome runs one call mint through the handler and returns its
// status and which room outcome it counted.
func callOutcome(t *testing.T, srv *Server, sm *metrics.ServerMetrics, req *http.Request) (int, string) {
	t.Helper()
	outcomes := []string{metrics.OutcomeUpgradeFailed, metrics.OutcomeUnauthorized, metrics.OutcomeNotFound,
		metrics.OutcomeLimitRejected, metrics.OutcomeError, metrics.OutcomeConflict, metrics.OutcomeBanned, metrics.OutcomeDraining}
	before := map[string]float64{}
	for _, o := range outcomes {
		before[o] = sm.ConnectionCount("room", o)
	}
	w := httptest.NewRecorder()
	srv.handleRoomNew(w, req)
	got := ""
	for _, o := range outcomes {
		if sm.ConnectionCount("room", o) != before[o] {
			if got != "" {
				t.Fatalf("one request counted two outcomes: %s and %s", got, o)
			}
			got = o
		}
	}
	return w.Code, got
}

// passed is what a call mint that cleared every gate looks like through a
// recorder: the room was minted and only the upgrade failed.
func wantPassed(t *testing.T, what string, status int, outcome string) {
	t.Helper()
	if status != http.StatusForbidden || outcome != metrics.OutcomeUpgradeFailed {
		t.Fatalf("%s: status %d outcome %q, want every gate passed (403 upgrade_failed)", what, status, outcome)
	}
}

func wantRefused(t *testing.T, what string, status int, outcome string, wantStatus int, wantOutcome string) {
	t.Helper()
	if status != wantStatus || outcome != wantOutcome {
		t.Fatalf("%s: status %d outcome %q, want %d %q", what, status, outcome, wantStatus, wantOutcome)
	}
}

const (
	callerA = "203.0.113.20"
	callerB = "203.0.113.21"
)

// 404 unless the relay runs with -room-calls AND -room-cameras, whatever
// else the request carries.
func TestCallMintIs404WithoutCallsOrCameras(t *testing.T) {
	for name, mutate := range map[string]func(*roomsrv.Options){
		"calls off":   func(o *roomsrv.Options) { callsOn(o); o.Calls.Enabled = false },
		"cameras off": func(o *roomsrv.Options) { callsOn(o); o.Cameras.Enabled = false },
		"neither":     nil,
	} {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{PublishSecret: "pub"}, true, func(o *roomsrv.Options) {
			if mutate != nil {
				mutate(o)
			}
			o.CreateSecret = "invite"
		})
		for _, q := range []string{"", "&create=invite&secret=pub", "&create=wrong&secret=wrong"} {
			status, outcome := callOutcome(t, srv, sm, callReq(callerA, q))
			wantRefused(t, name+" "+q, status, outcome, http.StatusNotFound, metrics.OutcomeNotFound)
		}
		if rows := reg.Stats(); len(rows) != 0 || sm.RoomsMintedCount() != 0 {
			t.Fatalf("%s: a refused call left %d rooms, %v minted", name, len(rows), sm.RoomsMintedCount())
		}
	}
	// -rooms on with no registry installed: 404, as the route always was.
	srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{}, false, nil)
	status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
	wantRefused(t, "no registry", status, outcome, http.StatusNotFound, metrics.OutcomeNotFound)
}

// The create secret and the publish secret are each required when set: 403
// on a wrong or missing one, before any room exists.
func TestCallMintSecrets(t *testing.T) {
	for _, tc := range []struct {
		name            string
		create, publish string // configured
		query           string
		pass            bool
	}{
		{"no secrets configured", "", "", "", true},
		{"no secrets configured, some presented", "", "", "&create=x&secret=y", true},
		{"create secret missing", "invite", "", "", false},
		{"create secret wrong", "invite", "", "&create=nope", false},
		{"create secret as the publish parameter", "invite", "", "&secret=invite", false},
		{"create secret right", "invite", "", "&create=invite", true},
		{"publish secret missing", "", "pub", "", false},
		{"publish secret wrong", "", "pub", "&secret=nope", false},
		{"publish secret as the create parameter", "", "pub", "&create=pub", false},
		{"publish secret right", "", "pub", "&secret=pub", true},
		{"both set, both right", "invite", "pub", "&create=invite&secret=pub", true},
		{"both set, create wrong", "invite", "pub", "&create=nope&secret=pub", false},
		{"both set, publish wrong", "invite", "pub", "&create=invite&secret=nope", false},
		{"both set, publish missing", "invite", "pub", "&create=invite", false},
		{"both set, create missing", "invite", "pub", "&secret=pub", false},
	} {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{PublishSecret: tc.publish}, true, func(o *roomsrv.Options) {
			callsOn(o)
			o.CreateSecret = tc.create
		})
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, tc.query))
		if tc.pass {
			wantPassed(t, tc.name, status, outcome)
			continue
		}
		wantRefused(t, tc.name, status, outcome, http.StatusForbidden, metrics.OutcomeUnauthorized)
		if sm.RoomsMintedCount() != 0 || len(reg.Stats()) != 0 {
			t.Fatalf("%s: a room was minted behind a refused secret", tc.name)
		}
	}
}

// 429 at -max-calls-per-ip for the address that holds the rooms while
// another address still mints; the count drops when a room ends; the
// secrets are answered before the cap.
func TestCallMintPerAddressCap(t *testing.T) {
	srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{PublishSecret: "pub"}, true, func(o *roomsrv.Options) {
		callsOn(o)
		o.MaxRooms = 50
	})
	a := netip.MustParseAddr(callerA)
	var held []string
	for range 2 {
		res, err := reg.MintCall(context.Background(), roomsrv.MintCallRequest{Source: a})
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, res.Code)
	}
	status, outcome := callOutcome(t, srv, sm, callReq(callerA, "&secret=pub"))
	wantRefused(t, "third call from one address", status, outcome, http.StatusTooManyRequests, metrics.OutcomeLimitRejected)
	// The same address as an IPv4-mapped IPv6 one is the same address.
	status, outcome = callOutcome(t, srv, sm, callReq("[::ffff:"+callerA+"]", "&secret=pub"))
	wantRefused(t, "the v4-mapped spelling", status, outcome, http.StatusTooManyRequests, metrics.OutcomeLimitRejected)
	// The publish secret is asked first: the cap tells a stranger nothing.
	status, outcome = callOutcome(t, srv, sm, callReq(callerA, "&secret=nope"))
	wantRefused(t, "wrong secret at the cap", status, outcome, http.StatusForbidden, metrics.OutcomeUnauthorized)
	if n := sm.RoomsMintedCount(); n != 0 {
		t.Fatalf("a capped mint was counted as minted: %v", n)
	}

	status, outcome = callOutcome(t, srv, sm, callReq(callerB, "&secret=pub"))
	wantPassed(t, "another address", status, outcome)

	reg.EndRoom(held[0], wire.RoomEndReasonCreator)
	status, outcome = callOutcome(t, srv, sm, callReq(callerA, "&secret=pub"))
	wantPassed(t, "after one of the address's rooms ended", status, outcome)
}

// A call whose upgrade fails is ended at once, so it holds neither a
// -max-rooms slot nor its address's -max-calls-per-ip slot for the empty
// grace; it was still a minted room, and is counted as one.
func TestCallMintUpgradeFailureEndsTheRoomAndFreesTheSlot(t *testing.T) {
	srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{}, true, func(o *roomsrv.Options) {
		callsOn(o)
		o.Calls.MaxPerIP = 1
		o.MaxRooms = 1
	})
	for i := range 3 {
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
		wantPassed(t, fmt.Sprintf("attempt %d", i), status, outcome)
		if rows := reg.Stats(); len(rows) != 0 {
			t.Fatalf("attempt %d: the room outlived its failed upgrade: %+v", i, rows)
		}
	}
	if got := sm.RoomsMintedCount(); got != 3 {
		t.Errorf("rooms minted = %v, want 3 (counted as every mint is)", got)
	}
}

// 429 at -max-rooms (call rooms count with the others) and 503 when the
// store cannot reserve the code.
func TestCallMintMaxRoomsAndStore(t *testing.T) {
	srv, sm, r, reg := newRoomOutcomeServer(t, config.Config{}, true, func(o *roomsrv.Options) {
		callsOn(o)
		o.MaxRooms = 2
	})
	id, tok := liveBroadcast(t, srv, r)
	raw := srv.resume.mint(id)
	_ = tok
	if _, err := reg.Mint(context.Background(), roomsrv.MintRequest{BroadcastID: id, ResumeToken: raw}); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.MintCall(context.Background(), roomsrv.MintCallRequest{Source: netip.MustParseAddr(callerB)}); err != nil {
		t.Fatal(err)
	}
	status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
	wantRefused(t, "at -max-rooms", status, outcome, http.StatusTooManyRequests, metrics.OutcomeLimitRejected)

	for err, want := range map[error]int{roomsrv.ErrUnavailable: http.StatusServiceUnavailable, roomsrv.ErrMaxRooms: http.StatusTooManyRequests} {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{}, true, func(o *roomsrv.Options) {
			callsOn(o)
			o.Reserve = func(context.Context, *rooms.Room) error { return err }
		})
		status, _ := callOutcome(t, srv, sm, callReq(callerA, ""))
		if status != want {
			t.Fatalf("reserve %v: status %d, want %d", err, status, want)
		}
		if len(reg.Stats()) != 0 || sm.RoomsMintedCount() != 0 {
			t.Fatalf("reserve %v left a room behind", err)
		}
	}
}

// The gates every route has run first, in the design's order: draining,
// the rate limiter, the IP ban, and only then "calls are off".
func TestCallMintRunsTheRouteGatesFirst(t *testing.T) {
	// Calls off, so anything that gets past the three gates is a 404.
	off := func(o *roomsrv.Options) {}
	t.Run("draining", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{ConnRateLimit: 0.001, ConnBurstLimit: 1}, true, off)
		srv.SetModeration(banSet(t, ipBan("203.0.113.0/24", "abusive host")))
		srv.draining.Store(true)
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
		wantRefused(t, "draining", status, outcome, http.StatusServiceUnavailable, metrics.OutcomeDraining)
	})
	t.Run("rate limit before the ban", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{ConnRateLimit: 0.001, ConnBurstLimit: 1}, true, off)
		srv.SetModeration(banSet(t, ipBan("203.0.113.0/24", "abusive host")))
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
		wantRefused(t, "first attempt", status, outcome, http.StatusUnavailableForLegalReasons, metrics.OutcomeBanned)
		w := httptest.NewRecorder()
		srv.handleRoomNew(w, callReq(callerA, ""))
		if w.Code != http.StatusTooManyRequests {
			t.Fatalf("second attempt: status %d, want 429 from the limiter", w.Code)
		}
	})
	t.Run("ban before calls-off", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{}, true, off)
		srv.SetModeration(banSet(t, ipBan("203.0.113.0/24", "abusive host")))
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
		wantRefused(t, "banned", status, outcome, http.StatusUnavailableForLegalReasons, metrics.OutcomeBanned)
		srv.SetModeration(banSet(t, ipBan("198.51.100.0/24", "someone else")))
		status, outcome = callOutcome(t, srv, sm, callReq(callerA, ""))
		wantRefused(t, "not banned", status, outcome, http.StatusNotFound, metrics.OutcomeNotFound)
	})
	t.Run("a banned address mints no call", func(t *testing.T) {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{}, true, callsOn)
		srv.SetModeration(banSet(t, ipBan("203.0.113.0/24", "abusive host")))
		status, outcome := callOutcome(t, srv, sm, callReq(callerA, ""))
		wantRefused(t, "banned", status, outcome, http.StatusUnavailableForLegalReasons, metrics.OutcomeBanned)
		if len(reg.Stats()) != 0 || sm.RoomsMintedCount() != 0 {
			t.Fatal("a banned address minted a call")
		}
	})
}

// Without call=1 the route is what it was, with calls on: a room needs a
// live broadcast and its resume token. Only the exact value 1 asks for a
// call.
func TestRoomMintWithoutCallStillNeedsABroadcast(t *testing.T) {
	srv, sm, r, reg := newRoomOutcomeServer(t, config.Config{}, true, callsOn)
	id, tok := liveBroadcast(t, srv, r)
	for _, tc := range []struct {
		query string
		want  int
	}{
		{"", http.StatusNotFound},
		{"cameras=1&voice=1", http.StatusNotFound},
		{"call=0", http.StatusNotFound},
		{"call=true", http.StatusNotFound},
		{"call=", http.StatusNotFound},
		{"broadcast=ZZZZZZ&resume=" + tok, http.StatusNotFound},
		{"broadcast=" + id, http.StatusForbidden},
		{"broadcast=" + id + "&resume=00", http.StatusForbidden},
	} {
		w := httptest.NewRecorder()
		srv.handleRoomNew(w, roomNewReq(tc.query))
		if w.Code != tc.want {
			t.Fatalf("/room/new?%s: status %d, want %d", tc.query, w.Code, tc.want)
		}
		if n := sm.ConnectionCount("room", metrics.OutcomeUpgradeFailed); n != 0 {
			t.Fatalf("/room/new?%s minted a room with no proof", tc.query)
		}
	}
	if len(reg.Stats()) != 0 || sm.RoomsMintedCount() != 0 {
		t.Fatal("a mint without its broadcast proof left a room")
	}
	// And with the proof it still mints the broadcast's room.
	status, outcome := callOutcome(t, srv, sm, roomNewReq("broadcast="+id+"&resume="+tok))
	wantPassed(t, "the broadcast's own mint", status, outcome)
}

// The address the cap counts: the canonical remote address, and nothing
// for the sources the connection rate limiter exempts (loopback, and
// -trusted-cidrs).
func TestCallSourceFollowsTheRateLimitersExemptions(t *testing.T) {
	srv, _, _ := newOutcomeServer(t, config.Config{TrustedCIDRs: mustCIDRs(t, "10.42.0.0/16")}, hub.Options{})
	src := func(remote string) netip.Addr {
		req := callReq("x", "")
		req.RemoteAddr = remote
		return srv.callSource(req)
	}
	for remote, want := range map[string]netip.Addr{
		"203.0.113.20:40000":          netip.MustParseAddr("203.0.113.20"),
		"[::ffff:203.0.113.20]:40000": netip.MustParseAddr("203.0.113.20"),
		"[2001:db8::1]:40000":         netip.MustParseAddr("2001:db8::1"),
		"127.0.0.1:40000":             {},
		"[::1]:40000":                 {},
		"10.42.3.9:40000":             {},
		"10.43.0.1:40000":             netip.MustParseAddr("10.43.0.1"),
		// Never from QUIC; counted in one bucket rather than not at all.
		"not-an-address": netip.IPv6Unspecified(),
	} {
		if got := src(remote); got != want {
			t.Errorf("callSource(%q) = %v, want %v", remote, got, want)
		}
	}
	srv.testHookRateLimitLoopback.Store(true)
	if got := src("127.0.0.1:40000"); got != netip.MustParseAddr("127.0.0.1") {
		t.Errorf("with the loopback bypass off: %v", got)
	}

	// Through the handler: a trusted source is not capped.
	capped, sm, _, reg := newRoomOutcomeServer(t, config.Config{TrustedCIDRs: mustCIDRs(t, "203.0.113.0/24")}, true, func(o *roomsrv.Options) {
		callsOn(o)
		o.Calls.MaxPerIP = 1
	})
	if _, err := reg.MintCall(context.Background(), roomsrv.MintCallRequest{Source: netip.MustParseAddr(callerA)}); err != nil {
		t.Fatal(err)
	}
	status, outcome := callOutcome(t, capped, sm, callReq(callerA, ""))
	wantPassed(t, "a trusted source at what would be its cap", status, outcome)
}

// callRelay is a relay with rooms, cameras and calls over real QUIC, its
// logs captured.
type callRelay struct {
	port int
	tls  *tls.Config
	srv  *Server
	reg  *roomsrv.Registry
	logs *syncBuffer
}

func (c *callRelay) url(path string) string {
	return fmt.Sprintf("https://127.0.0.1:%d%s", c.port, path)
}

func startCallRelay(t *testing.T, ctx context.Context, cfgMutate func(*config.Config), optMutate func(*roomsrv.Options)) *callRelay {
	t.Helper()
	logs := &syncBuffer{}
	log := slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	cfg := config.Config{MaxSubscribers: 5, MaxIdleTimeout: 30 * time.Second, KeepAlivePeriod: 10 * time.Second,
		BroadcastGrace: 5 * time.Minute, Rooms: true, RoomCameras: true, MaxRoomCameras: 8}
	if cfgMutate != nil {
		cfgMutate(&cfg)
	}
	port, tlsCfg, r, _, srv := startTestServerCfgLogSrv(t, ctx, cfg, log)
	opts := roomsrv.Options{Broadcasts: srv.RoomBroadcasts(), Obfuscate: r.ObfuscateID, Log: log, EmptyGrace: time.Hour}
	callsOn(&opts)
	wireCameraHooks(&opts, srv)
	if optMutate != nil {
		optMutate(&opts)
	}
	reg := roomsrv.NewRegistry(opts)
	srv.SetRooms(reg)
	return &callRelay{port: port, tls: tlsCfg, srv: srv, reg: reg, logs: logs}
}

// dialStatus dials once with an optional Origin and returns the session or
// the refusal's status.
func dialStatus(t *testing.T, ctx context.Context, url string, clientTLS *tls.Config, origin string) (*webtransport.Session, int) {
	t.Helper()
	d := webtransport.Transport{TLSClientConfig: clientTLS,
		QUICConfig: &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true}}
	t.Cleanup(func() { d.Close() })
	var hdr http.Header
	if origin != "" {
		hdr = http.Header{"Origin": []string{origin}}
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		rsp, sess, err := d.Dial(ctx, url, hdr)
		if err == nil {
			return sess, 0
		}
		if rsp != nil {
			return nil, rsp.StatusCode
		}
		if time.Now().After(deadline) {
			t.Fatalf("Dial %s: %v", url, err)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// A call mints over the wire with no broadcast: the first RoomState has the
// creator flag, the creator token, the camera capability for a hello that
// asked and the voice capability where voice is configured; broadcast,
// resume and label are ignored; a camera starts in it with nothing
// attached; and no log line names the room by its code.
func TestCallMintOverTheWire(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCallRelay(t, ctx, func(c *config.Config) { c.PublishSecret = "pub" }, func(o *roomsrv.Options) {
		callVoiceOn(o)
		o.CreateSecret = "invite"
	})
	// No broadcast exists on this relay at all.
	if _, status := dialStatus(t, ctx, relay.url("/room/new?call=1&create=invite"), relay.tls, ""); status != http.StatusForbidden {
		t.Fatalf("call without the publish secret: status %d, want 403", status)
	}
	if _, status := dialStatus(t, ctx, relay.url("/room/new?call=1&secret=pub"), relay.tls, ""); status != http.StatusForbidden {
		t.Fatalf("call without the create secret: status %d, want 403", status)
	}
	sess := dial(t, ctx, relay.url("/room/new?call=1&create=invite&secret=pub&name=Ann&broadcast=ZZZZZZ&resume=00&label=nope"), relay.tls)
	creator := helloCaps(t, ctx, sess, "", wire.RoomCapCamera|wire.RoomCapVoice)
	st := creator.nextState(t)
	if st.Flags != wire.RoomStateFlagDynamic|wire.RoomStateFlagCreator|wire.RoomStateFlagAttachOK {
		t.Errorf("flags = 0x%02x, want dynamic, creator, attach-ok", st.Flags)
	}
	if st.Caps != wire.RoomCapCamera|wire.RoomCapVoice {
		t.Errorf("caps = 0x%02x, want camera and voice", st.Caps)
	}
	code := strings.ToLower(st.Code)
	if !rooms.IsDynamicShape(code) || len(st.CreatorToken) != wire.RoomCreatorTokenSize || !relay.srv.resume.VerifyCreator(code, st.CreatorToken) {
		t.Fatalf("state = %+v: want a dynamic code and its creator token", st)
	}
	if len(st.Attachments) != 0 {
		t.Errorf("a call has attachments: %+v", st.Attachments)
	}
	if len(st.Participants) != 1 || st.Participants[0].Nickname != "Ann" {
		t.Errorf("participants = %+v, want the creator under ?name=", st.Participants)
	}
	creator.nextEvent(t, wire.RoomEventCameraRosterUpdated)

	// The creator token opens the room again as its creator.
	again := helloCaps(t, ctx, dial(t, ctx, relay.url(fmt.Sprintf("/room/%s?creator=%x", st.Code, st.CreatorToken)), relay.tls), "tab2", 0)
	if st2 := again.nextState(t); st2.Flags&wire.RoomStateFlagCreator == 0 || st2.Caps != wire.RoomCapVoice || st2.CreatorToken != nil {
		t.Errorf("creator rejoin = %+v: want the creator flag, voice only (no camera asked), no token", st2)
	}
	// A guest joins by the code alone and may publish a camera too.
	guest, gst := joinCamera(t, ctx, relay.url("/room/"+st.Code), relay.tls, "Bea")
	if gst.Flags&wire.RoomStateFlagCreator != 0 || gst.Caps&wire.RoomCapVoice == 0 {
		t.Errorf("guest state = %+v", gst)
	}

	// A camera starts in a room with no attachment: ticket, publish with
	// the ticket and NO publish secret, attach, roster.
	pub, camID, _ := startCamera(t, ctx, creator, relay.url(""), relay.tls)
	defer pub.CloseWithError(0, "")
	rosterWith(t, guest, camID)
	if got := relay.reg.Attachments(code); len(got) != 0 {
		t.Errorf("the camera became an attachment: %+v", got)
	}

	// The room is never named in a log line: only its HMAC'd key is.
	logged := relay.logs.String()
	if !strings.Contains(logged, "call minted") {
		t.Errorf("no mint log line:\n%s", logged)
	}
	for _, line := range strings.Split(logged, "\n") {
		if strings.Contains(strings.ToLower(line), code) {
			t.Errorf("a log line names the room: %s", line)
		}
	}
}

// Without a bridge a call is still a call: cameras, no voice capability.
func TestCallMintWithoutVoiceOverTheWire(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	relay := startCallRelay(t, ctx, nil, nil)
	c := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/new?call=1"), relay.tls), "a", wire.RoomCapCamera|wire.RoomCapVoice)
	if st := c.nextState(t); st.Caps != wire.RoomCapCamera || st.Flags&wire.RoomStateFlagCreator == 0 || len(st.CreatorToken) == 0 {
		t.Fatalf("state = %+v, want cameras, the creator flag and token, no voice", st)
	}
	// A hello that did not ask for the camera capability does not get it.
	old := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/new?call=1"), relay.tls), "old", 0)
	if st := old.nextState(t); st.Caps != 0 || st.Flags&wire.RoomStateFlagCreator == 0 {
		t.Fatalf("capability-less creator state = %+v", st)
	}
}

// The cap across live sessions: two calls from one address stand, the
// third is a 429, and when a call ends, by its creator's command or by the
// empty grace after its creator left, the address may start another. A
// call nobody ever joined ends with its grace too.
func TestCallMintCapOverTheWire(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := startCallRelay(t, ctx, nil, func(o *roomsrv.Options) { o.EmptyGrace = 300 * time.Millisecond })
	// Every test client is loopback; count it as any address is counted.
	relay.srv.testHookRateLimitLoopback.Store(true)
	mint := func(nick string) *roomClient {
		t.Helper()
		c := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/new?call=1"), relay.tls), nick, wire.RoomCapCamera)
		c.nextState(t)
		return c
	}
	rooms := func() int { return len(relay.reg.Stats()) }
	refused := func(when string) {
		t.Helper()
		if sess, status := dialStatus(t, ctx, relay.url("/room/new?call=1"), relay.tls, ""); status != http.StatusTooManyRequests {
			if sess != nil {
				sess.CloseWithError(0, "")
			}
			t.Fatalf("%s: status %d, want 429", when, status)
		}
	}
	first, second := mint("a"), mint("b")
	refused("third call from one address")
	if rooms() != 2 {
		t.Fatalf("rooms = %d, want 2", rooms())
	}

	// The creator ends the first: its slot is free at once.
	first.command(t, wire.RoomCommand{Kind: wire.RoomCommandEndRoom})
	waitFor(t, 5*time.Second, func() bool { return rooms() == 1 }, "the ended call to go")
	third := mint("c")
	refused("back at the cap")

	// The second's creator just leaves: the empty grace ends the room.
	second.sess.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool { return rooms() == 1 }, "the empty grace to end the left call")
	// A call whose session never says hello was never joined: the grace
	// armed at the mint ends it.
	silent := dial(t, ctx, relay.url("/room/new?call=1"), relay.tls)
	waitFor(t, 5*time.Second, func() bool { return rooms() == 1 }, "the empty grace to end the unjoined call")
	silent.CloseWithError(0, "")
	mint("d")
	refused("at the cap again")
	_ = third
}

// A refused origin ends the room the request minted: nothing is left
// standing, and the address's slot is not held for the empty grace.
func TestCallMintRefusedOriginEndsTheRoom(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const frontend = "https://gawk.example"
	relay := startCallRelay(t, ctx, func(c *config.Config) { c.AllowedOrigins = []string{frontend} },
		func(o *roomsrv.Options) { o.Calls.MaxPerIP = 1 })
	relay.srv.testHookOriginCheckLoopback.Store(true)
	relay.srv.testHookRateLimitLoopback.Store(true)
	for _, origin := range []string{"https://evil.example", ""} {
		sess, status := dialStatus(t, ctx, relay.url("/room/new?call=1"), relay.tls, origin)
		if sess != nil || status != http.StatusForbidden {
			t.Fatalf("origin %q: session %v status %d, want a 403", origin, sess != nil, status)
		}
		if rows := relay.reg.Stats(); len(rows) != 0 {
			t.Fatalf("origin %q: the minted room outlived the refusal: %+v", origin, rows)
		}
	}
	if !strings.Contains(relay.logs.String(), "call mint upgrade failed") {
		t.Errorf("the refusal was not logged:\n%s", relay.logs.String())
	}
	// With a cap of 1 the allowed origin mints right away: the refused
	// attempts hold nothing.
	sess, status := dialStatus(t, ctx, relay.url("/room/new?call=1"), relay.tls, frontend)
	if sess == nil {
		t.Fatalf("the allowed origin after two refusals: status %d", status)
	}
	c := helloCaps(t, ctx, sess, "ok", wire.RoomCapCamera)
	if st := c.nextState(t); st.Flags&wire.RoomStateFlagCreator == 0 {
		t.Fatalf("state = %+v", st)
	}
}
