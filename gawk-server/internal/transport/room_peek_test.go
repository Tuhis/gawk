package transport

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R91 CL9 (docs/95 §5.9): CONNECT /room/{code}/peek over real QUIC, and its
// gates at the handler.

// peekClient is one peek session as a test client sees it.
type peekClient struct {
	sess   *webtransport.Session
	stream *webtransport.ReceiveStream
}

// openPeek dials the peek route and accepts the relay's one stream.
func openPeek(t *testing.T, ctx context.Context, url string, clientTLS *tls.Config) *peekClient {
	t.Helper()
	sess := dial(t, ctx, url, clientTLS)
	return acceptPeek(t, ctx, sess)
}

func acceptPeek(t *testing.T, ctx context.Context, sess *webtransport.Session) *peekClient {
	t.Helper()
	actx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	stream, err := sess.AcceptUniStream(actx)
	if err != nil {
		t.Fatalf("the relay opened no peek stream: %v", err)
	}
	return &peekClient{sess: sess, stream: stream}
}

// next reads one record and requires a RoomPeek: nothing else may ride a
// peek stream.
func (c *peekClient) next(t *testing.T) wire.RoomPeek {
	t.Helper()
	c.stream.SetReadDeadline(time.Now().Add(5 * time.Second))
	var hdr [2]byte
	if _, err := io.ReadFull(c.stream, hdr[:]); err != nil {
		t.Fatalf("read peek record header: %v", err)
	}
	n, err := wire.ParseRoomRecordLength(hdr[:])
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(c.stream, buf); err != nil {
		t.Fatalf("read peek record body: %v", err)
	}
	p, err := wire.ParseRoomPeek(buf)
	if err != nil {
		t.Fatalf("a peek stream carried something that is not a RoomPeek: %v (%x)", err, buf)
	}
	return p
}

func (c *peekClient) until(t *testing.T, ok func(wire.RoomPeek) bool) wire.RoomPeek {
	t.Helper()
	for {
		if p := c.next(t); ok(p) {
			return p
		}
	}
}

// startCall mints a call on relay and returns its creator and code.
func startCall(t *testing.T, ctx context.Context, relay *callRelay, nick string) (*roomClient, string) {
	t.Helper()
	sess, status := dialStatus(t, ctx, relay.url("/room/new?call=1"), relay.tls, "")
	if sess == nil {
		t.Fatalf("call mint refused: %d", status)
	}
	c := helloCaps(t, ctx, sess, nick, wire.RoomCapCamera)
	return c, strings.ToLower(c.nextState(t).Code)
}

func peekRelay(t *testing.T, ctx context.Context, cfg func(*config.Config), opts func(*roomsrv.Options)) *callRelay {
	t.Helper()
	return startCallRelay(t, ctx, cfg, func(o *roomsrv.Options) {
		o.Peeks.Coalesce = 20 * time.Millisecond
		if opts != nil {
			opts(o)
		}
	})
}

// A peeker sees who is in a call and follows them coming and going. Nobody
// in the call sees the peeker: not as a participant event, not in a joiner's
// roster, not in a count.
func TestRoomPeekFollowsTheRoomAndIsNotInIt(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, nil)
	creator, code := startCall(t, ctx, relay, "Aino")

	// By the code as typed in upper case too: the route normalizes it.
	peek := openPeek(t, ctx, relay.url("/room/"+strings.ToUpper(code)+"/peek"), relay.tls)
	if got := peek.next(t); got.Ended || got.Caps != wire.RoomCapCamera || got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"Aino"}) {
		t.Fatalf("first RoomPeek = %+v", got)
	}

	viewer := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/"+code), relay.tls), "Kimmo", wire.RoomCapCamera)
	vst := viewer.nextState(t)
	if len(vst.Participants) != 2 {
		t.Fatalf("a joiner's roster with a peeker looking: %+v", vst.Participants)
	}
	if got := peek.next(t); got.Count != 2 || !reflect.DeepEqual(got.Names, []string{"Aino", "Kimmo"}) {
		t.Fatalf("after a join: %+v", got)
	}
	// The first participant event the creator ever gets is Kimmo joining:
	// the peeker's arrival was none.
	rec := creator.next(t)
	for {
		e, err := wire.ParseRoomEvent(rec)
		if err != nil {
			t.Fatal(err)
		}
		if e.Kind == wire.RoomEventParticipantJoined || e.Kind == wire.RoomEventParticipantLeft {
			if e.Kind != wire.RoomEventParticipantJoined || e.Participant.Nickname != "Kimmo" {
				t.Fatalf("the creator's first participant event = %+v", e)
			}
			break
		}
		rec = creator.next(t)
	}
	if info, _ := relay.reg.Lookup(code); info.Participants != 2 {
		t.Fatalf("participants = %d, want 2", info.Participants)
	}
	var doc struct {
		Rooms map[string]roomsrv.RoomStats `json:"rooms"`
	}
	relay.srv.testHookStatuszFresh.Store(true)
	_, body := h3Get(t, ctx, relay.tls, relay.url("/statusz"))
	if err := json.Unmarshal(body, &doc); err != nil {
		t.Fatal(err)
	}
	if len(doc.Rooms) != 1 {
		t.Fatalf("statusz rooms = %s", body)
	}
	for _, row := range doc.Rooms {
		if row.Participants != 2 || row.Peeks != 1 {
			t.Fatalf("statusz row = %+v, want 2 participants and 1 peek", row)
		}
	}
	// /statusz says how many are looking and nothing about them.
	if strings.Contains(string(body), "127.0.0.1") {
		t.Fatalf("statusz names a peeker's address: %s", body)
	}

	viewer.sess.CloseWithError(0, "")
	if got := peek.next(t); got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"Aino"}) {
		t.Fatalf("after a leave: %+v", got)
	}

	// The peeker goes: the call does not notice, and the count drops.
	peek.sess.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool { return relay.reg.Stats()[relay.srv.broadcastKey(code)].Peeks == 0 }, "the peek to be forgotten")
	if info, _ := relay.reg.Lookup(code); info.Participants != 1 {
		t.Fatalf("participants after the peeker left = %d", info.Participants)
	}
}

// An unknown code is the join route's 404, and a room without cameras can
// be peeked too (the app needs to learn that it is not a call).
func TestRoomPeekStatusVocabulary(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, func(o *roomsrv.Options) { o.Peeks.MaxPerRoom = 1 })
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom", AttachSecret: "key"}); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/room/zzzzzz", "/room/zzzzzz/peek", "/room/new/peek", "/room/no%20such%20room/peek"} {
		expectStatus(t, ctx, relay.url(path), relay.tls, http.StatusNotFound)
	}
	// No credential is asked for, and none is looked at.
	peek := openPeek(t, ctx, relay.url("/room/TUHISROOM/peek?attach=wrong&creator=00"), relay.tls)
	if got := peek.next(t); got.Caps != 0 || got.Count != 0 {
		t.Fatalf("RoomPeek of a static room without cameras = %+v", got)
	}
	// -room-max-peeks, before the upgrade.
	expectStatus(t, ctx, relay.url("/room/tuhisroom/peek"), relay.tls, http.StatusTooManyRequests)
	peek.sess.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool { return relay.reg.CheckPeek("tuhisroom") == nil }, "the slot to come back")
	openPeek(t, ctx, relay.url("/room/tuhisroom/peek"), relay.tls).next(t)
}

// With -rooms off there is no peek route, as there is no room route.
func TestRoomPeekWithRoomsOffIs404(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	port, clientTLS, _, _ := startTestServer(t, ctx, 5)
	for _, path := range []string{"/room/abcdef/peek", "/internal/room/abcdef/peek?psk=x&gen=1"} {
		expectStatus(t, ctx, fmt.Sprintf("https://127.0.0.1:%d%s", port, path), clientTLS, http.StatusNotFound)
	}
}

// What the design rests on: a relay built before the peek route registered
// only `CONNECT /room/{code}`, and that pattern does not match
// /room/{code}/peek. Such a relay answers 404 and joins nobody.
func TestRoomPeekPathIsA404OnTheRoutesOfAnOlderRelay(t *testing.T) {
	joined := false
	mux := http.NewServeMux()
	mux.HandleFunc("CONNECT /room/new", func(http.ResponseWriter, *http.Request) { joined = true })
	mux.HandleFunc("CONNECT /room/{code}", func(http.ResponseWriter, *http.Request) { joined = true })
	mux.HandleFunc("CONNECT /internal/room/{code}", func(http.ResponseWriter, *http.Request) { joined = true })
	for _, target := range []string{"https://relay/room/abcdef/peek", "https://relay/room/new/peek", "https://relay/internal/room/abcdef/peek?psk=x&gen=1"} {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodConnect, target, nil))
		if w.Code != http.StatusNotFound || joined {
			t.Fatalf("%s on the older routes: status %d, join handler ran: %v", target, w.Code, joined)
		}
	}
}

func roomPeekReq(code string) *http.Request {
	return connectReq("https://relay/room/"+code+"/peek", map[string]string{"code": code})
}

// The gates in front of the registry, at the handler: the drain, the ban
// and the connection rate limiter answer a peek as they answer a join, and
// the limiter's bucket is the same one, so peeking is not a second budget
// for guessing codes.
func TestRoomPeekGates(t *testing.T) {
	t.Run("draining", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{}, true, nil)
		srv.draining.Store(true)
		for route, call := range map[string]func(http.ResponseWriter){
			"room-peek":          func(w http.ResponseWriter) { srv.handleRoomPeek(w, roomPeekReq("abcdef")) },
			"internal-room-peek": func(w http.ResponseWriter) { srv.handleInternalRoomPeek(w, roomPeekReq("abcdef")) },
		} {
			w := httptest.NewRecorder()
			call(w)
			if w.Code != http.StatusServiceUnavailable || sm.ConnectionCount(route, metrics.OutcomeDraining) != 1 {
				t.Fatalf("%s while draining: status %d", route, w.Code)
			}
		}
	})
	t.Run("banned address", func(t *testing.T) {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{}, true, nil)
		if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
			t.Fatal(err)
		}
		srv.SetModeration(banSet(t, ipBan("203.0.113.0/24", "abusive host")))
		for _, code := range []string{"tuhisroom", "zzzzzz"} {
			w := httptest.NewRecorder()
			srv.handleRoomPeek(w, roomPeekReq(code))
			if w.Code != http.StatusUnavailableForLegalReasons {
				t.Fatalf("banned peek of %s: status %d, want 451", code, w.Code)
			}
		}
		if got := sm.ConnectionCount("room-peek", metrics.OutcomeBanned); got != 2 {
			t.Errorf("room-peek/banned = %v", got)
		}
		if row := reg.Stats()[srv.broadcastKey("tuhisroom")]; row.Peeks != 0 {
			t.Fatalf("a banned address is peeking: %+v", row)
		}
	})
	t.Run("rate limit shared with the join route", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{ConnRateLimit: 0.001, ConnBurstLimit: 2}, true, nil)
		w := httptest.NewRecorder()
		srv.handleRoom(w, roomJoinReq("zzzzzz", ""))
		join := w.Code
		w = httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq("zzzzzz"))
		if join != http.StatusNotFound || w.Code != http.StatusNotFound {
			t.Fatalf("unknown code: join %d, peek %d, want 404 and 404", join, w.Code)
		}
		for name, call := range map[string]func(http.ResponseWriter){
			"peek": func(w http.ResponseWriter) { srv.handleRoomPeek(w, roomPeekReq("zzzzzz")) },
			"join": func(w http.ResponseWriter) { srv.handleRoom(w, roomJoinReq("zzzzzz", "")) },
		} {
			w := httptest.NewRecorder()
			call(w)
			if w.Code != http.StatusTooManyRequests {
				t.Fatalf("%s after a join and a peek spent the burst: status %d, want 429", name, w.Code)
			}
		}
		if got := sm.ConnectionCount("room-peek", metrics.OutcomeNotFound); got != 1 {
			t.Errorf("room-peek/not_found = %v, want 1", got)
		}
	})
	t.Run("no registry", func(t *testing.T) {
		srv, sm, _, _ := newRoomOutcomeServer(t, config.Config{}, false, nil)
		w := httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq("abcdef"))
		if w.Code != http.StatusNotFound || sm.ConnectionCount("room-peek", metrics.OutcomeNotFound) != 1 {
			t.Fatalf("status %d", w.Code)
		}
		w = httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq(""))
		if w.Code != http.StatusNotFound {
			t.Fatalf("empty code: status %d", w.Code)
		}
	})
	t.Run("upgrade failure", func(t *testing.T) {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{}, true, nil)
		if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq("TUHISROOM"))
		if w.Code != http.StatusForbidden || sm.ConnectionCount("room-peek", metrics.OutcomeUpgradeFailed) != 1 {
			t.Fatalf("status %d, want 403 under upgrade_failed", w.Code)
		}
		if row := reg.Stats()[srv.broadcastKey("tuhisroom")]; row.Peeks != 0 {
			t.Fatalf("a failed upgrade left a peek: %+v", row)
		}
	})
	t.Run("per-address cap", func(t *testing.T) {
		srv, sm, _, reg := newRoomOutcomeServer(t, config.Config{TrustedCIDRs: mustCIDRs(t, "198.51.100.0/24")}, true,
			func(o *roomsrv.Options) { o.Peeks.MaxPerIP = 1 })
		if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
			t.Fatal(err)
		}
		// The handler's own request releases its slot when it returns (the
		// upgrade fails here), so hold the address's one slot by hand.
		release, err := reg.AcquirePeekAddr(srv.peekSource(roomPeekReq("tuhisroom")))
		if err != nil {
			t.Fatal(err)
		}
		for _, code := range []string{"tuhisroom", "zzzzzz"} {
			w := httptest.NewRecorder()
			srv.handleRoomPeek(w, roomPeekReq(code))
			if w.Code != http.StatusTooManyRequests {
				t.Fatalf("peek of %s from an address at its cap: status %d, want 429 whatever the code", code, w.Code)
			}
		}
		if got := sm.ConnectionCount("room-peek", metrics.OutcomeLimitRejected); got != 2 {
			t.Errorf("room-peek/limit_rejected = %v", got)
		}
		// A trusted source is exempt, as it is from the rate limiter.
		trusted := roomPeekReq("tuhisroom")
		trusted.RemoteAddr = "198.51.100.9:40000"
		w := httptest.NewRecorder()
		srv.handleRoomPeek(w, trusted)
		if w.Code != http.StatusForbidden {
			t.Fatalf("a trusted source: status %d, want to reach the upgrade (403 here)", w.Code)
		}
		release()
		w = httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq("tuhisroom"))
		if w.Code != http.StatusForbidden {
			t.Fatalf("after the release: status %d, want to reach the upgrade (403 here)", w.Code)
		}
		// The handler gave its own slot back when it returned.
		if release, err := reg.AcquirePeekAddr(srv.peekSource(roomPeekReq("tuhisroom"))); err != nil {
			t.Fatalf("a refused peek kept its address slot: %v", err)
		} else {
			release()
		}
	})
}

// The Origin allow-list refuses a peek as it refuses a join.
func TestRoomPeekRefusedOrigin(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const frontend = "https://gawk.example"
	relay := peekRelay(t, ctx, func(c *config.Config) { c.AllowedOrigins = []string{frontend} }, nil)
	relay.srv.testHookOriginCheckLoopback.Store(true)
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "TuhisRoom"}); err != nil {
		t.Fatal(err)
	}
	for _, origin := range []string{"https://evil.example", ""} {
		sess, status := dialStatus(t, ctx, relay.url("/room/tuhisroom/peek"), relay.tls, origin)
		if sess != nil || status != http.StatusForbidden {
			t.Fatalf("origin %q: session %v status %d, want a 403", origin, sess != nil, status)
		}
	}
	if row := relay.reg.Stats()[relay.srv.broadcastKey("tuhisroom")]; row.Peeks != 0 {
		t.Fatalf("a refused origin is peeking: %+v", row)
	}
	sess, status := dialStatus(t, ctx, relay.url("/room/tuhisroom/peek"), relay.tls, frontend)
	if sess == nil {
		t.Fatalf("the allowed origin: status %d", status)
	}
	acceptPeek(t, ctx, sess).next(t)
}

// A peeker has nothing to say. A stream it opens, whatever is on it, is a
// protocol error: the session closes with 400, the hello is never read as a
// join, and the room is as it was.
func TestRoomPeekTakesNoCommands(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, nil)
	_, code := startCall(t, ctx, relay, "Aino")

	hello, err := wire.AppendRoomHello(nil, wire.RoomHello{Protocol: wire.RoomProtocolVersion, ClientKind: wire.RoomClientWebViewer, Nickname: "sneak"})
	if err != nil {
		t.Fatal(err)
	}
	end, err := wire.AppendRoomCommand(nil, wire.RoomCommand{Kind: wire.RoomCommandEndRoom})
	if err != nil {
		t.Fatal(err)
	}
	helloRec, _ := wire.AppendRoomRecord(nil, hello)
	endRec, _ := wire.AppendRoomRecord(nil, end)

	t.Run("a bidirectional stream with a hello and a command", func(t *testing.T) {
		peek := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls)
		peek.next(t)
		stream, err := peek.sess.OpenStreamSync(ctx)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = stream.Write(append(append([]byte{}, helloRec...), endRec...))
		if c := sessionCloseCode(t, peek.sess); c != roomCloseBadRequest {
			t.Fatalf("close = %d, want %d", c, roomCloseBadRequest)
		}
	})
	t.Run("a unidirectional stream", func(t *testing.T) {
		peek := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls)
		peek.next(t)
		stream, err := peek.sess.OpenUniStreamSync(ctx)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = stream.Write(endRec)
		// The relay's own stream is already accepted, so the next accept
		// returns the close.
		if c := sessionCloseCode(t, peek.sess); c != roomCloseBadRequest {
			t.Fatalf("close = %d, want %d", c, roomCloseBadRequest)
		}
	})
	waitFor(t, 5*time.Second, func() bool { return relay.reg.Stats()[relay.srv.broadcastKey(code)].Peeks == 0 }, "the refused peeks to be forgotten")
	if info, ok := relay.reg.Lookup(code); !ok || info.Participants != 1 {
		t.Fatalf("the room after a peeker tried to speak: %+v, %v", info, ok)
	}
}

// The room ending reaches a peeker as the ended record and then 4007.
func TestRoomPeekEndsWithTheRoom(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, nil)
	creator, code := startCall(t, ctx, relay, "Aino")
	peek := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls)
	peek.next(t)
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandEndRoom})
	if got := peek.until(t, func(p wire.RoomPeek) bool { return p.Ended }); got.Count != 0 || got.Caps != 0 {
		t.Fatalf("ended RoomPeek = %+v", got)
	}
	if c := sessionCloseCode(t, peek.sess); c != wire.CloseCodeRoomEnded {
		t.Fatalf("close = %d, want 4007", c)
	}
	expectStatus(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls, http.StatusNotFound)
}

// A call "stays open while someone is in it" means participants: with only
// a peeker left, the empty grace runs out and the call ends under it.
func TestRoomPeekDoesNotHoldAnEmptyCallOpen(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, func(o *roomsrv.Options) { o.EmptyGrace = 300 * time.Millisecond })
	creator, code := startCall(t, ctx, relay, "Aino")
	peek := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls)
	peek.next(t)
	creator.sess.CloseWithError(0, "")
	if got := peek.until(t, func(p wire.RoomPeek) bool { return p.Ended || p.Count == 0 }); got.Ended {
		t.Fatal("the call ended before its grace")
	}
	peek.until(t, func(p wire.RoomPeek) bool { return p.Ended })
	if relay.reg.Has(code) {
		t.Fatal("a peeker kept the empty call")
	}
}

// --- cluster mode ---------------------------------------------------------

// A peek that reaches a pod that is not the room's home is piped to the
// home: the peeker sees the home's records, follows a join made on the
// home, and is told when the room ends. The home counts the peek; the
// proxying pod does not claim the room.
func TestRoomPeekIsProxiedToTheHome(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	pub, id, tokenHex := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer pub.CloseWithError(0, "")
	creator := helloCaps(t, ctx, dial(t, ctx, a.url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc&cameras=1"), f.clientTLS), "Aino", wire.RoomCapCamera)
	st := creator.nextState(t)
	code := strings.ToLower(st.Code)
	waitFor(t, 15*time.Second, func() bool {
		home, ok := b.store.Resolve(code)
		return ok && home.Live && home.Holder == "pod-a"
	}, "pod-b to resolve the home")

	expectStatus(t, ctx, b.url("/room/nosuch/peek"), f.clientTLS, http.StatusNotFound)

	peek := openPeek(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS)
	if got := peek.next(t); got.Caps != wire.RoomCapCamera || got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"Aino"}) {
		t.Fatalf("proxied RoomPeek = %+v", got)
	}
	if _, held := b.store.Holding(code); held {
		t.Fatal("pod-b claimed a room it should proxy")
	}
	key := a.hub.ObfuscateID(code)
	a.srv.testHookStatuszFresh.Store(true)
	b.srv.testHookStatuszFresh.Store(true)
	if row := roomStatszRows(t, ctx, a, f.clientTLS)[key]; row.Role != "home" || row.Participants != 1 || row.Peeks != 1 {
		t.Fatalf("pod-a statusz row = %+v, want 1 participant and 1 peek", row)
	}
	// A proxied peek is no proxied participant.
	if row, ok := roomStatszRows(t, ctx, b, f.clientTLS)[key]; ok {
		t.Fatalf("pod-b reports a row for a room it only pipes a peek of: %+v", row)
	}

	joiner := openControl(t, ctx, b.url("/room/"+code), f.clientTLS, "Kimmo")
	if jst := joiner.nextState(t); len(jst.Participants) != 2 {
		t.Fatalf("a proxied joiner's roster with a proxied peeker looking: %+v", jst.Participants)
	}
	if got := peek.next(t); got.Count != 2 || !reflect.DeepEqual(got.Names, []string{"Aino", "Kimmo"}) {
		t.Fatalf("proxied RoomPeek after a join = %+v", got)
	}

	// A peeker that leaves is gone from the home too, though nothing was
	// flowing either way.
	other := openPeek(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS)
	other.next(t)
	waitFor(t, 5*time.Second, func() bool { return a.reg.Stats()[key].Peeks == 2 }, "the home to count two peeks")
	other.sess.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool { return a.reg.Stats()[key].Peeks == 1 }, "the home to forget the peeker that left")

	// A proxied peeker that opens a stream is closed by the pod it reached.
	rude := openPeek(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS)
	rude.next(t)
	if s, err := rude.sess.OpenStreamSync(ctx); err == nil {
		_, _ = s.Write([]byte{0, 2, 1, 0x16})
	}
	if c := sessionCloseCode(t, rude.sess); c != roomCloseBadRequest {
		t.Fatalf("proxied peeker that opened a stream: close = %d, want %d", c, roomCloseBadRequest)
	}
	waitFor(t, 5*time.Second, func() bool { return a.reg.Stats()[key].Peeks == 1 }, "the home to forget the refused peeker")

	// The room ends on the home: the ended record and the 4007 both ride
	// the pipe.
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandEndRoom})
	peek.until(t, func(p wire.RoomPeek) bool { return p.Ended })
	if c := sessionCloseCode(t, peek.sess); c != wire.CloseCodeRoomEnded {
		t.Fatalf("proxied peek close = %d, want 4007", c)
	}
}

// The internal peek route's vocabulary, in gate order, and a peek that
// arrives while no pod holds the room: 404, and nobody adopts. The join
// that follows it adopts as it always did.
func TestRoomPeekInternalRouteAndNoAdoption(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	aCtx, aCancel := context.WithCancel(ctx)
	defer aCancel()
	a := f.startRoomPod(t, aCtx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	port, plainTLS, _, _, _ := startRoomServer(t, ctx, nil)
	expectStatus(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/internal/room/abcdef/peek?psk=fleet-psk&gen=1", port), plainTLS, http.StatusNotFound)

	pub, id, tokenHex := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer pub.CloseWithError(0, "")
	creator := openControl(t, ctx, a.url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc"), f.clientTLS, "Aino")
	code := strings.ToLower(creator.nextState(t).Code)
	waitFor(t, 15*time.Second, func() bool {
		home, ok := b.store.Resolve(code)
		return ok && home.Live && home.Holder == "pod-a"
	}, "pod-b to resolve the home")
	// The CR's first lease: its generation is the time of the mint.
	first, _ := a.store.Holding(code)
	gens, next := strconv.FormatInt(first, 10), strconv.FormatInt(first+1, 10)

	expectStatus(t, ctx, a.url("/internal/room/"+code+"/peek?psk=wrong&gen=1"), f.clientTLS, http.StatusUnauthorized)
	expectStatus(t, ctx, a.url("/internal/room/"+code+"/peek?gen=1"), f.clientTLS, http.StatusUnauthorized)
	expectStatus(t, ctx, a.url("/internal/room/zzzzzz/peek?psk=fleet-psk&gen=1"), f.clientTLS, http.StatusNotFound)
	expectStatus(t, ctx, b.url("/internal/room/"+code+"/peek?psk=fleet-psk&gen="+gens), f.clientTLS, http.StatusNotFound)
	expectStatus(t, ctx, a.url("/internal/room/"+code+"/peek?psk=fleet-psk&gen="+next), f.clientTLS, http.StatusConflict)
	direct := openPeek(t, ctx, a.url("/internal/room/"+code+"/peek?psk=fleet-psk&gen="+gens), f.clientTLS)
	if got := direct.next(t); got.Count != 1 {
		t.Fatalf("internal peek = %+v", got)
	}
	direct.sess.CloseWithError(0, "")

	// A proxied peek rides out the home's drain as a non-terminal close.
	peek := openPeek(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS)
	peek.next(t)
	aCancel()
	select {
	case <-a.done:
	case <-time.After(10 * time.Second):
		t.Fatal("pod-a did not drain")
	}
	if c := sessionCloseCode(t, peek.sess); c == wire.CloseCodeRoomEnded || c < 0 {
		t.Fatalf("proxied peek close on the home's drain = %d, want a non-terminal application close", c)
	}
	waitFor(t, 15*time.Second, func() bool {
		home, ok := b.store.Resolve(code)
		return ok && !home.Live
	}, "pod-b to see the released lease")

	// Nobody holds the room now. A peek does not adopt it.
	expectStatus(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS, http.StatusNotFound)
	if _, held := b.store.Holding(code); held || b.reg.Has(code) {
		t.Fatal("a peek adopted the room")
	}
	// The join does, and then the room can be peeked on its new home.
	rejoin := openControl(t, ctx, b.url("/room/"+code), f.clientTLS, "Aino")
	rejoin.nextState(t)
	if _, held := b.store.Holding(code); !held {
		t.Fatal("the join did not adopt")
	}
	again := openPeek(t, ctx, b.url("/room/"+code+"/peek"), f.clientTLS)
	if got := again.next(t); got.Count != 1 || !reflect.DeepEqual(got.Names, []string{"Aino"}) {
		t.Fatalf("peek on the new home = %+v", got)
	}
}

// The cluster gate's decisions that never reach a session, against the fake
// store: a home that refuses before the upgrade has its status passed on
// (404 from a pod built before the peek route), an unreachable home is 503,
// a room with no live home is 404 with no adoption and no dial, and the
// internal path carries the generation and nothing of the peeker's query.
func TestRoomPeekClusterGateDecisions(t *testing.T) {
	live := roomcluster.Home{Kind: "dynamic", Holder: "pod-b", Addr: "10.0.0.2:4433", Generation: 7, Live: true}
	for _, status := range []int{http.StatusNotFound, http.StatusConflict, http.StatusTooManyRequests} {
		fc := &fakeRoomCluster{}
		fc.setHome("abcdef", live)
		d := &scriptedDialer{status: status, err: fmt.Errorf("status %d", status)}
		srv, _, _ := newFakeClusterServer(t, fc, d)
		w := httptest.NewRecorder()
		req := connectReq("https://relay/room/ABCDEF/peek?name=x&creator=00&gen=99&psk=guess", map[string]string{"code": "ABCDEF"})
		srv.handleRoomPeek(w, req)
		if w.Code != status {
			t.Fatalf("home answered %d, peeker got %d", status, w.Code)
		}
		if len(d.calls) != 1 || d.calls[0].addr != "10.0.0.2:4433" || d.calls[0].path != "/internal/room/abcdef/peek?gen=7" {
			t.Fatalf("dial = %+v", d.calls)
		}
		if len(fc.adopts) != 0 {
			t.Fatalf("a peek adopted: %v", fc.adopts)
		}
	}

	fc := &fakeRoomCluster{}
	fc.setHome("abcdef", live)
	d := &scriptedDialer{err: errors.New("connection refused")}
	srv, sm, _ := newFakeClusterServer(t, fc, d)
	w := httptest.NewRecorder()
	srv.handleRoomPeek(w, roomPeekReq("abcdef"))
	if w.Code != http.StatusServiceUnavailable || sm.ConnectionCount("room-peek-proxy", metrics.OutcomeError) != 1 {
		t.Fatalf("unreachable home: status %d", w.Code)
	}

	for name, home := range map[string]roomcluster.Home{
		"released":           {Kind: "dynamic", Generation: 3},
		"stale":              {Kind: "dynamic", Holder: "pod-b", Addr: "10.0.0.2:4433", Generation: 3},
		"this pod, not held": {Kind: "dynamic", Holder: "pod-a", Addr: "10.0.0.1:4433", Generation: 3, Live: true},
	} {
		fc := &fakeRoomCluster{}
		fc.setHome("abcdef", home)
		d := &scriptedDialer{status: http.StatusTeapot, err: errors.New("must not dial")}
		srv, sm, _ := newFakeClusterServer(t, fc, d)
		w := httptest.NewRecorder()
		srv.handleRoomPeek(w, roomPeekReq("abcdef"))
		if w.Code != http.StatusNotFound || d.count() != 0 || len(fc.adopts) != 0 {
			t.Fatalf("%s: status %d, dials %d, adopts %v; want 404 and neither", name, w.Code, d.count(), fc.adopts)
		}
		if got := sm.ConnectionCount("room-peek", metrics.OutcomeNotFound); got != 1 {
			t.Errorf("%s: room-peek/not_found = %v", name, got)
		}
	}

	// Held here: served locally (the registry has no such room: 404 from
	// CheckPeek, no dial).
	fc = &fakeRoomCluster{held: map[string]int64{"abcdef": 2}}
	d = &scriptedDialer{status: http.StatusTeapot, err: errors.New("must not dial")}
	srv, _, reg := newFakeClusterServer(t, fc, d)
	if err := reg.UpsertStatic(roomsrv.StaticRoom{Code: "abcdef"}); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	srv.handleRoomPeek(w, roomPeekReq("abcdef"))
	if w.Code != http.StatusForbidden || d.count() != 0 {
		t.Fatalf("held room: status %d (want the upgrade's 403), dials %d", w.Code, d.count())
	}
}

// A linked PoP sends joins of rooms it does not hold home over its link,
// which carries no peek: such a room answers 404 to a peek, and nothing is
// opened on the link. A room the PoP holds itself is peeked there.
func TestRoomPeekOnALinkedPop(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	relay := peekRelay(t, ctx, nil, nil)
	opened := 0
	relay.srv.SetHomeLink(popPeekForwarder{open: func() { opened++ }})
	if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "the-wall"}); err != nil {
		t.Fatal(err)
	}
	// "the-wall" is forwarded though it is local (a party wall); any
	// unknown code is forwarded too.
	expectStatus(t, ctx, relay.url("/room/the-wall/peek"), relay.tls, http.StatusNotFound)
	expectStatus(t, ctx, relay.url("/room/home-room/peek"), relay.tls, http.StatusNotFound)
	if opened != 0 {
		t.Fatalf("a peek opened %d room streams on the PoP's link", opened)
	}
	// A call minted on the PoP is the PoP's own room.
	_, code := startCall(t, ctx, relay, "Aino")
	peek := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls)
	if got := peek.next(t); got.Count != 1 {
		t.Fatalf("peek of the PoP's own call = %+v", got)
	}
}

type popPeekForwarder struct {
	noHomeLink
	open func()
}

func (popPeekForwarder) ForwardRoom(code string, local bool) bool {
	return code == "the-wall" || !local
}
func (f popPeekForwarder) OpenRoom(context.Context, string, string) (io.ReadWriteCloser, error) {
	f.open()
	return nil, errors.New("no link in this test")
}
