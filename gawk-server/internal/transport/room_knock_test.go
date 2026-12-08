package transport

import (
	"bytes"
	"context"
	"encoding/hex"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R97 AJ2/AJ3 (docs/100 §5.3, §5.5): Ask to join over real QUIC.

const askWantCaps = wire.RoomCapCamera | wire.RoomCapAsk

type knockClient struct {
	sess   *webtransport.Session
	stream *webtransport.ReceiveStream
	raw    bytes.Buffer
}

func openKnock(t *testing.T, ctx context.Context, relay *callRelay, code, name string) *knockClient {
	t.Helper()
	sess := dial(t, ctx, relay.url("/room/"+code+"/knock?name="+url.QueryEscape(name)), relay.tls)
	actx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	stream, err := sess.AcceptUniStream(actx)
	if err != nil {
		t.Fatalf("the relay opened no knock stream: %v", err)
	}
	return &knockClient{sess: sess, stream: stream}
}

// next reads one record and requires a RoomKnock: nothing else may ride a
// knock stream. Every byte read is kept for the byte walk.
func (c *knockClient) next(t *testing.T) wire.RoomKnock {
	t.Helper()
	c.stream.SetReadDeadline(time.Now().Add(5 * time.Second))
	var hdr [2]byte
	if _, err := io.ReadFull(c.stream, hdr[:]); err != nil {
		t.Fatalf("read knock record header: %v", err)
	}
	n, err := wire.ParseRoomRecordLength(hdr[:])
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(c.stream, buf); err != nil {
		t.Fatalf("read knock record body: %v", err)
	}
	c.raw.Write(hdr[:])
	c.raw.Write(buf)
	k, err := wire.ParseRoomKnock(buf)
	if err != nil {
		t.Fatalf("a knock stream carried something that is not a RoomKnock: %v (%x)", err, buf)
	}
	return k
}

func (c *knockClient) until(t *testing.T, state uint8) wire.RoomKnock {
	t.Helper()
	for {
		if k := c.next(t); k.State == state {
			return k
		}
	}
}

// startAskCall mints a call that asks and returns its creator, after the
// creator's state and the setting.
func startAskCall(t *testing.T, ctx context.Context, relay *callRelay) (*roomClient, string, wire.RoomState) {
	t.Helper()
	sess, status := dialStatus(t, ctx, relay.url("/room/new?call=1&ask=1"), relay.tls, "")
	if sess == nil {
		t.Fatalf("call mint refused: %d", status)
	}
	c := helloCaps(t, ctx, sess, "Aino", askWantCaps)
	st := c.nextState(t)
	if e := c.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags != wire.RoomAskFlagOn|wire.RoomAskFlagKeeper {
		t.Fatalf("the creator is told 0x%02x", e.AskFlags)
	}
	return c, strings.ToLower(st.Code), st
}

func askRelay(t *testing.T, ctx context.Context, opts func(*roomsrv.Options)) *callRelay {
	t.Helper()
	return startCallRelay(t, ctx, nil, func(o *roomsrv.Options) {
		o.Ask.Coalesce = 20 * time.Millisecond
		if opts != nil {
			opts(o)
		}
	})
}

// The whole knock over QUIC: a code-only join is refused before the
// upgrade, the knocker waits, the creator lets them in, and the pass joins.
// Nothing the knocker reads names the room's key, an ID or a token.
func TestKnockOverQUIC(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := askRelay(t, ctx, nil)
	creator, code, cst := startAskCall(t, ctx, relay)

	if sess, status := dialStatus(t, ctx, relay.url("/room/"+code), relay.tls, ""); sess != nil || status != 403 {
		t.Fatalf("a code-only join: session %v, status %d; want 403 before the upgrade", sess != nil, status)
	}
	k := openKnock(t, ctx, relay, code, "Mikko")
	if r := k.next(t); r.State != wire.RoomKnockWaiting || !r.Answerable {
		t.Fatalf("first knock record = %+v", r)
	}
	var q wire.RoomEvent
	for {
		q = creator.nextEvent(t, wire.RoomEventKnockQueue)
		if len(q.Knocks) == 1 {
			break
		}
	}
	if q.Knocks[0].Nickname != "Mikko" {
		t.Fatalf("queue = %+v", q.Knocks)
	}
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandAdmit, KnockID: q.Knocks[0].KnockID})
	adm := k.until(t, wire.RoomKnockAdmitted)
	if len(adm.Pass) != wire.RoomPassSize {
		t.Fatalf("admitted = %+v", adm)
	}
	// The byte walk: no room key, code, creator token or attachment ID.
	for name, secret := range map[string][]byte{
		"room key": cst.Key, "creator token": cst.CreatorToken,
		"code": []byte(code), "upper code": []byte(strings.ToUpper(code)),
	} {
		if len(secret) > 0 && bytes.Contains(k.raw.Bytes(), secret) {
			t.Errorf("the knocker was sent the %s", name)
		}
	}
	guest := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/"+code+"?pass="+hex.EncodeToString(adm.Pass)), relay.tls), "Mikko", askWantCaps)
	if st := guest.nextState(t); len(st.Participants) != 2 {
		t.Fatalf("the guest's roster = %+v", st.Participants)
	}
	if logs := relay.logs.String(); strings.Contains(logs, "Mikko") || strings.Contains(logs, hex.EncodeToString(adm.Pass)) {
		t.Fatal("a knock's name or a pass reached the log")
	}
}

// The route's gates answer before the upgrade, in order.
func TestKnockRouteGates(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := askRelay(t, ctx, func(o *roomsrv.Options) { o.Ask.MaxPerRoom = 1 })
	_, code, _ := startAskCall(t, ctx, relay)
	_, open := startCall(t, ctx, relay, "Kimmo")
	for name, tc := range map[string]struct {
		path string
		want int
	}{
		"unknown code":        {"/room/zzzzzz/knock?name=a", 404},
		"a room that is open": {"/room/" + open + "/knock?name=a", 409},
		"no name":             {"/room/" + code + "/knock", 400},
		"a blank name":        {"/room/" + code + "/knock?name=%20%20", 400},
	} {
		if sess, status := dialStatus(t, ctx, relay.url(tc.path), relay.tls, ""); sess != nil || status != tc.want {
			t.Errorf("%s: session %v, status %d; want %d", name, sess != nil, status, tc.want)
		}
	}
	openKnock(t, ctx, relay, code, "first")
	if sess, status := dialStatus(t, ctx, relay.url("/room/"+code+"/knock?name=second"), relay.tls, ""); sess != nil || status != 429 {
		t.Errorf("over -room-max-knocks: session %v, status %d", sess != nil, status)
	}
	if sess, status := dialStatus(t, ctx, relay.url("/room/"+code+"/knock?name=x"), relay.tls, "https://evil.example"); sess != nil || status != 403 && status != 429 {
		t.Errorf("a foreign origin: session %v, status %d", sess != nil, status)
	}
}

// The peek route forwards ?ask=1 to the record's flag.
func TestPeekAsksOverQUIC(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := askRelay(t, ctx, nil)
	_, code, _ := startAskCall(t, ctx, relay)
	if p := openPeek(t, ctx, relay.url("/room/"+code+"/peek"), relay.tls).next(t); p.Asks || len(p.Names) != 0 || p.Count != 1 {
		t.Fatalf("an old peek = %+v", p)
	}
	if p := openPeek(t, ctx, relay.url("/room/"+code+"/peek?ask=1"), relay.tls).next(t); !p.Asks || len(p.Names) != 0 || p.Count != 1 {
		t.Fatalf("a peek that asked = %+v", p)
	}
}

// docs/100 §5.9: a knock's name is never logged. No log call in the knock
// code takes the name, the nickname or the source address.
func TestKnockNameNeverLogged(t *testing.T) {
	for _, file := range []string{"room_knock.go", "../roomsrv/knock.go", "../roomsrv/ask.go", "../roomsrv/companion.go"} {
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || !isLogMethod(sel.Sel.Name) {
				return true
			}
			for _, arg := range call.Args[1:] {
				ast.Inspect(arg, func(m ast.Node) bool {
					id, ok := m.(*ast.Ident)
					if ok && forbiddenInKnockLog[id.Name] {
						t.Errorf("%s: a log call takes %q", fset.Position(id.Pos()), id.Name)
					}
					return true
				})
			}
			return true
		})
	}
}

var forbiddenInKnockLog = map[string]bool{"name": true, "nick": true, "src": true, "pass": true, "raw": true, "ticket": true, "claim": true}

func isLogMethod(name string) bool {
	switch name {
	case "Debug", "Info", "Warn", "Error":
		return true
	}
	return false
}

// lateAskStore is serve's askStoreSeam for the fleet tests: the store is
// built after the registry.
type lateAskStore struct{ s **roomcluster.Store }

func (l lateAskStore) SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error {
	return (*l.s).SetOverride(ctx, code, o)
}
func (l lateAskStore) Revoke(ctx context.Context, code string, epoch, id uint32) error {
	return (*l.s).Revoke(ctx, code, epoch, id)
}
func (l lateAskStore) Advance(ctx context.Context, code string, from uint32, due func(*time.Time) bool) (uint32, bool, error) {
	return (*l.s).Advance(ctx, code, from, due)
}
func (l lateAskStore) Occupied(code string) { (*l.s).Occupied(code) }

// docs/100 §5.7, D26: a knock on a pod that is not the home reaches the
// home's queue and its answer comes back; the pass joins through that pod
// on the home's verdict; a removed pass is refused there too.
func TestKnockAndPassAcrossPods(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	f.cameras = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	pub, id, tokenHex := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer pub.CloseWithError(0, "")
	creator := helloCaps(t, ctx, dial(t, ctx, a.url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc&cameras=1&ask=1"), f.clientTLS), "Aino", askWantCaps)
	st := creator.nextState(t)
	code := strings.ToLower(st.Code)
	if e := creator.nextEvent(t, wire.RoomEventAskToJoin); e.AskFlags != wire.RoomAskFlagOn|wire.RoomAskFlagKeeper {
		t.Fatalf("creator told 0x%02x", e.AskFlags)
	}
	if cr := f.roomCR(t, code); !cr.Spec.AskToJoin {
		t.Fatal("the CR does not carry spec.askToJoin")
	}
	waitFor(t, 15*time.Second, func() bool {
		home, ok := b.store.Resolve(code)
		return ok && home.Live && home.Holder == "pod-a"
	}, "pod-b to resolve the home")

	expectStatus(t, ctx, b.url("/room/"+code), f.clientTLS, http.StatusForbidden)
	k := &knockClient{sess: dial(t, ctx, b.url("/room/"+code+"/knock?name=Mikko"), f.clientTLS)}
	actx, acancel := context.WithTimeout(ctx, 5*time.Second)
	stream, err := k.sess.AcceptUniStream(actx)
	acancel()
	if err != nil {
		t.Fatal(err)
	}
	k.stream = stream
	k.next(t)
	var q wire.RoomEvent
	for len(q.Knocks) != 1 {
		q = creator.nextEvent(t, wire.RoomEventKnockQueue)
	}
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandAdmit, KnockID: q.Knocks[0].KnockID})
	adm := k.until(t, wire.RoomKnockAdmitted)
	guest := helloCaps(t, ctx, dial(t, ctx, b.url("/room/"+code+"?pass="+hex.EncodeToString(adm.Pass)), f.clientTLS), "Mikko", askWantCaps)
	gst := guest.nextState(t)
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: gst.YourID})
	guest.nextEvent(t, wire.RoomEventRemoved)
	if c := sessionCloseCode(t, guest.sess); c != wire.CloseCodeRoomRemoved {
		t.Fatalf("removed guest close = %d", c)
	}
	if cr := f.roomCR(t, code); len(cr.Status.PassesRevoked) != 1 {
		t.Fatalf("passesRevoked = %v", cr.Status.PassesRevoked)
	}
	expectStatus(t, ctx, b.url("/room/"+code+"?pass="+hex.EncodeToString(adm.Pass)), f.clientTLS, http.StatusForbidden)
}

// docs/100 D20: the desktop app's companion joins on its share ticket over
// QUIC, as no participant, and reconnects on its key; the ticket is single
// use.
func TestCompanionOverQUIC(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	relay := askRelay(t, ctx, nil)
	creator, code, cst := startAskCall(t, ctx, relay)
	creator.command(t, wire.RoomCommand{Kind: wire.RoomCommandShareHandoff})
	h := creator.nextEvent(t, wire.RoomEventShareHandoff)
	ticket := hex.EncodeToString(h.ShareTicket)
	comp := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/"+code+"?share="+ticket), relay.tls), "My PC", 0)
	if st := comp.nextState(t); st.YourID != cst.YourID || len(st.Participants) != 1 {
		t.Fatalf("companion state: yourID %d, roster %+v", st.YourID, st.Participants)
	}
	key := comp.nextEvent(t, wire.RoomEventCompanionKey).CompanionKey
	if sess, status := dialStatus(t, ctx, relay.url("/room/"+code+"?share="+ticket), relay.tls, ""); sess != nil || status != 403 {
		t.Fatalf("a replayed ticket: session %v, status %d", sess != nil, status)
	}
	comp.sess.CloseWithError(0, "")
	again := helloCaps(t, ctx, dial(t, ctx, relay.url("/room/"+code+"?companion="+hex.EncodeToString(key)), relay.tls), "My PC", 0)
	if st := again.nextState(t); st.YourID != cst.YourID {
		t.Fatalf("reconnected companion yourID %d", st.YourID)
	}
	if strings.Contains(relay.logs.String(), ticket) || strings.Contains(relay.logs.String(), hex.EncodeToString(key)) {
		t.Fatal("a share ticket or companion key reached the log")
	}
}

// docs/100 §6: a knocker's address is never in a log line with the room.
// Review of #965 round 1, finding 3: the refusal and session lines carried
// both. No log call (or logger built with With) in the knock route takes the
// remote address together with room_key.
func TestKnockAddressNeverLoggedWithTheRoom(t *testing.T) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "room_knock.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	carries := func(args []ast.Expr) (roomKey, remote bool) {
		for _, arg := range args {
			ast.Inspect(arg, func(m ast.Node) bool {
				switch x := m.(type) {
				case *ast.BasicLit:
					if x.Value == `"room_key"` {
						roomKey = true
					}
				case *ast.Ident:
					if x.Name == "RemoteAddr" {
						remote = true
					}
				}
				return true
			})
		}
		return roomKey, remote
	}
	// Loggers built with With(..., "room_key", ...) carry the room into
	// every later call on them (review of #965 round 2).
	keyed := map[string]bool{}
	ast.Inspect(f, func(n ast.Node) bool {
		as, ok := n.(*ast.AssignStmt)
		if !ok || len(as.Lhs) != 1 || len(as.Rhs) != 1 {
			return true
		}
		call, ok := as.Rhs[0].(*ast.CallExpr)
		if !ok {
			return true
		}
		if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "With" {
			if rk, _ := carries(call.Args); rk {
				if id, ok := as.Lhs[0].(*ast.Ident); ok {
					keyed[id.Name] = true
				}
			}
		}
		return true
	})
	ast.Inspect(f, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || !(isLogMethod(sel.Sel.Name) || sel.Sel.Name == "With") {
			return true
		}
		roomKey, remote := carries(call.Args)
		if recv, ok := sel.X.(*ast.Ident); ok && keyed[recv.Name] {
			roomKey = true
		}
		if roomKey && remote {
			t.Errorf("%s: a knock log line carries the knocker's address and the room", fset.Position(call.Pos()))
		}
		return true
	})
}
