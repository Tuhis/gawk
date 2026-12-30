package transport

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R74 (docs/76): a relay behaves as before until a HomeLink makes it a PoP.
// These tests pin what the publish path asks of an installed one.

// noHomeLink is an unlinked HomeLink that admits every mint; fakes embed it
// and answer what their test is about.
type noHomeLink struct{}

func (noHomeLink) ReserveMint(context.Context, string) (bool, error) { return false, nil }
func (noHomeLink) PublisherLive(*http.Request, string)               {}
func (noHomeLink) LocalRelayInfo(string) wire.LocalRelayInfo         { return wire.LocalRelayInfo{} }
func (noHomeLink) WatchLocalRelayInfo(string, func()) func()         { return func() {} }
func (noHomeLink) ScreeningNotice() bool                             { return false }
func (noHomeLink) TelemetryHello(context.Context, string, wire.TelemetryRole) (wire.TelemetryHello, string, bool) {
	return wire.TelemetryHello{}, "", false
}
func (noHomeLink) PopDownlink() (PopDownlinkTarget, bool) { return PopDownlinkTarget{}, false }
func (noHomeLink) ForwardRoom(string, bool) bool          { return false }
func (noHomeLink) OpenRoom(context.Context, string, string) (io.ReadWriteCloser, error) {
	return nil, errors.New("no link in this test")
}
func (noHomeLink) WallCommand(string, wire.RoomCommand) bool { return false }

// recordingHomeLink records the mints it is asked about and the publishers
// it is told of.
type recordingHomeLink struct {
	noHomeLink
	recordingObserver
	recordingMintGate
}

func (l *recordingHomeLink) ReserveMint(ctx context.Context, id string) (bool, error) {
	return l.recordingMintGate.ReserveMint(ctx, id)
}

func (l *recordingHomeLink) PublisherLive(r *http.Request, id string) {
	l.recordingObserver.PublisherLive(r, id)
}

type recordingMintGate struct {
	mu        sync.Mutex
	ids       []string
	localOnly bool
	err       error
}

func (g *recordingMintGate) ReserveMint(_ context.Context, id string) (bool, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.ids = append(g.ids, id)
	return g.localOnly, g.err
}

func (g *recordingMintGate) seen() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.ids...)
}

type recordingObserver struct {
	mu  sync.Mutex
	ids []string
}

func (o *recordingObserver) PublisherLive(r *http.Request, id string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if r == nil {
		id = "<nil request>"
	}
	o.ids = append(o.ids, id)
}

func (o *recordingObserver) seen() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.ids...)
}

func seamTestConfig() config.Config {
	return config.Config{
		MaxSubscribers:  4,
		MaxBroadcasts:   4,
		MaxIdleTimeout:  30 * time.Second,
		KeepAlivePeriod: 10 * time.Second,
		BroadcastGrace:  5 * time.Minute,
	}
}

// The home link clears every minted ID before the announce, is not asked on a
// reclaim, and is told of both the mint and the reclaim.
func TestTheHomeLinkSeesEveryPublisher(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	port, clientTLS, _, _, srv := startTestServerCfgLogSrv(t, ctx, seamTestConfig(), discardLog)

	link := &recordingHomeLink{recordingMintGate: recordingMintGate{localOnly: true}}
	srv.SetHomeLink(link)
	gate, obs := &link.recordingMintGate, &link.recordingObserver

	pub, id, token := dialPublisherHandshake(t, ctx, port, clientTLS)
	if got := gate.seen(); len(got) != 1 || got[0] != id {
		t.Fatalf("gate saw %v, want [%s]", got, id)
	}
	pub.CloseWithError(0, "")

	again := dialPublisherReclaim(t, ctx, port, id, token, clientTLS)
	defer again.CloseWithError(0, "")
	if got := gate.seen(); len(got) != 1 {
		t.Errorf("gate consulted on a reclaim: %v", got)
	}
	waitFor(t, 5*time.Second, func() bool { return len(obs.seen()) == 2 }, "the home link told twice")
	if got := obs.seen(); got[0] != id || got[1] != id {
		t.Errorf("told of %v, want [%s %s]", got, id, id)
	}
}

// A home link's error refuses the mint: no announce, the session closes with 503
// and the minted hub does not stay live.
func TestAHomeLinkErrorRefusesTheMint(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	port, clientTLS, reg, _, srv := startTestServerCfgLogSrv(t, ctx, seamTestConfig(), discardLog)
	link := &recordingHomeLink{recordingMintGate: recordingMintGate{err: errors.New("link down")}}
	srv.SetHomeLink(link)
	gate, obs := &link.recordingMintGate, &link.recordingObserver

	sess := dial(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/publish", port), clientTLS)
	acceptCtx, acceptCancel := context.WithTimeout(ctx, 5*time.Second)
	defer acceptCancel()
	for {
		st, err := sess.AcceptUniStream(acceptCtx)
		if err != nil {
			var se *webtransport.SessionError
			if !errors.As(err, &se) || se.ErrorCode != http.StatusServiceUnavailable {
				t.Fatalf("session ended with %v, want a 503 session close", err)
			}
			break
		}
		st.CancelRead(0)
	}
	ids := gate.seen()
	if len(ids) != 1 {
		t.Fatalf("gate saw %v, want one ID", ids)
	}
	// The hub may linger in grace, but it has no live publisher.
	waitFor(t, 5*time.Second, func() bool {
		live, _, _ := reg.BroadcastState(ids[0])
		return !live
	}, "refused mint not live")
	if got := obs.seen(); len(got) != 0 {
		t.Errorf("observer told of a refused mint: %v", got)
	}

	// Removing the link restores the plain mint.
	srv.SetHomeLink(nil)
	pub, _, _ := dialPublisherHandshake(t, ctx, port, clientTLS)
	pub.CloseWithError(0, "")
}

// EnsureEdge on a reservation (a gawk/pop lease with no holder) is handed
// to the installed onReserved hook, whose error is the viewer's answer;
// without the hook the waiting hub is made all the same (R74 W2, the
// waiting pull: edge_test.go).
func TestEnsureEdgeHandsReservationsToOnReserved(t *testing.T) {
	h := newEdgeHarness(t)
	h.resolver.set(cluster.Origin{Pop: "lan-party"}, nil)
	if err := h.manager.EnsureEdge(context.Background(), "AAAAAA"); err != nil {
		t.Fatalf("no hook: EnsureEdge = %v, want nil (the waiting hub)", err)
	}

	var got cluster.Origin
	var gotID string
	sentinel := errors.New("hook ran")
	h.manager.onReserved = func(_ context.Context, id string, o cluster.Origin) error {
		gotID, got = id, o
		return sentinel
	}
	if err := h.manager.EnsureEdge(context.Background(), "AAAAAA"); !errors.Is(err, sentinel) {
		t.Fatalf("hook: EnsureEdge = %v, want the hook's error", err)
	}
	if gotID != "AAAAAA" || got.Pop != "lan-party" {
		t.Errorf("hook got (%s, %+v), want (AAAAAA, Pop lan-party)", gotID, got)
	}

	// A held lease (pop label or not) and a plain empty-holder lease never
	// reach the hook.
	called := false
	h.manager.onReserved = func(context.Context, string, cluster.Origin) error { called = true; return nil }
	h.resolver.set(cluster.Origin{}, nil)
	if err := h.manager.EnsureEdge(context.Background(), "AAAAAA"); !errors.Is(err, hub.ErrNotFound) || called {
		t.Errorf("plain empty holder: err=%v called=%v, want hub.ErrNotFound and no hook", err, called)
	}
	h.resolver.set(cluster.Origin{Holder: "pod-self", Pop: "lan-party"}, nil)
	if err := h.manager.EnsureEdge(context.Background(), "AAAAAA"); !errors.Is(err, hub.ErrNotFound) || called {
		t.Errorf("self-held pop lease: err=%v called=%v, want hub.ErrNotFound and no hook", err, called)
	}
}
