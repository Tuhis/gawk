package eventbus

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats-server/v2/server"
	natstest "github.com/nats-io/nats-server/v2/test"

	"github.com/Tuhis/gawk/gawk-admin/internal/testwait"
	"github.com/Tuhis/gawk/gawk-server/events"
)

// gate is a NATS authenticator that refuses every client until it is opened,
// and counts the refusals. The count is what lets a test say "the client kept
// trying through N rejections" instead of "the client was still there after
// a pause long enough, probably, for N rejections".
//
// A refusal here is the same Authorization Violation a wrong token gets: the
// server answers both through one path, so the client sees exactly the error
// nats.go's two-strikes auth abort keys on.
type gate struct {
	open     atomic.Bool
	refusals atomic.Int64
}

func (g *gate) Check(server.ClientAuthentication) bool {
	if g.open.Load() {
		return true
	}
	g.refusals.Add(1)
	return false
}

// runGatedNATS starts an embedded JetStream server that refuses every client
// until its gate opens — the portal's side of the same incident the relay's
// reconnect tests cover: a NATS whose grant for this workload arrives after
// the workload does.
func runGatedNATS(t *testing.T) (url string, g *gate) {
	t.Helper()
	g = &gate{}
	opts := natstest.DefaultTestOptions
	opts.Port = -1
	opts.JetStream = true
	opts.StoreDir = t.TempDir()
	opts.CustomClientAuthentication = g
	srv := natstest.RunServer(&opts)
	t.Cleanup(srv.Shutdown)
	if !srv.ReadyForConnections(5 * time.Second) {
		t.Fatal("embedded nats-server did not start")
	}
	return srv.ClientURL(), g
}

// TestRecoversFromAnAuthFailureAtStartup: the portal that came up before its
// NATS user existed must find its way to the stream on its own. nats.go stops
// reconnecting after two identical auth errors, so without IgnoreAuthErrorAbort
// and a re-dial the consumer retried the stream forever against a connection
// that was already dead — the feed stayed empty until someone restarted the
// pod, and the only symptom was a quiet Events view.
func TestRecoversFromAnAuthFailureAtStartup(t *testing.T) {
	url, gate := runGatedNATS(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	ing := &fakeIngest{}
	c, err := New(ctx, Options{
		URL: url, Ingest: ing, ManageStream: true,
		RedialInterval: 100 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()

	done := make(chan error, 1)
	go func() { done <- c.Run(ctx) }()

	// The grant lands a moment later, as it did in production.
	gate.open.Store(true)
	testwait.Until(t, "the consumer to reach the stream after the credential was accepted",
		func() bool { return c.Health(ctx) != nil && c.Health(ctx).Error == "" })

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	testwait.Until(t, "an event to be ingested after the consumer recovered",
		func() bool { return ing.count() == 1 })

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Run returned %v; losing leadership is not a failure", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("Run did not return when leadership ended")
	}
}

// TestResumesAfterTheConnectionDies covers the other half: a consumer that was
// working and whose connection then ended. Consume stops delivering and says
// nothing, so without supervision the leader holds the durable and ingests
// nothing — the worst shape this can take, because the portal looks healthy.
func TestResumesAfterTheConnectionDies(t *testing.T) {
	url := runNATS(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	ing := &fakeIngest{}
	c, err := New(ctx, Options{
		URL: url, Ingest: ing, ManageStream: true,
		RedialInterval: 100 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	go func() { _ = c.Run(ctx) }()

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	testwait.Until(t, "the first event to be ingested", func() bool { return ing.count() == 1 })

	// Kill it under the consumer. Nothing tells the portal this happened.
	c.conn().Close()

	publish(t, url, "pod-a:2", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	testwait.Until(t, "the consumer to resume after its connection died",
		func() bool { return ing.count() == 2 })
}

// TestSurvivesARejectionStreakWithoutTheSupervisor is the regression guard for
// nats.IgnoreAuthErrorAbort() alone. The end-to-end recovery test above passes
// without it — the gate opens one ReconnectWait before the client has had the
// second identical auth error its abort needs, and Run's re-dial would rescue
// it anyway. Two nets mean neither is proven by a recovery test.
//
// So: no supervisor (an hour's re-dial interval), a short client retry, and a
// gate that stays shut well past the abort threshold. What is left is a client
// that keeps trying through repeated authorization failures, or nothing.
func TestSurvivesARejectionStreakWithoutTheSupervisor(t *testing.T) {
	url, gate := runGatedNATS(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	ing := &fakeIngest{}
	c, err := New(ctx, Options{
		URL: url, Ingest: ing, ManageStream: true,
		RedialInterval: time.Hour,
		ReconnectWait:  20 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	go func() { _ = c.Run(ctx) }()

	// nats.go aborts after the second identical auth error, so a client that
	// is still dialling at the fifth refusal has outlived the abort. Stop
	// early on a closed client: it will never be refused again.
	const pastTheAbort = 5
	testwait.Until(t, "the client to be refused past the auth-error abort", func() bool {
		nc := c.conn()
		return gate.refusals.Load() >= pastTheAbort || (nc != nil && nc.IsClosed())
	})
	if nc := c.conn(); nc != nil && nc.IsClosed() {
		t.Fatal("the client gave up on a bus that was only refusing it for now; " +
			"nats.IgnoreAuthErrorAbort is what keeps it trying")
	}

	gate.open.Store(true)
	testwait.Until(t, "the portal to reach the stream with no supervisor to rescue it",
		func() bool { return c.Health(ctx) != nil && c.Health(ctx).Error == "" })

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	testwait.Until(t, "an event to be ingested after the rejection streak ended",
		func() bool { return ing.count() == 1 })
}

// TestCloseStopsTheReDialling: after Close, a Run whose leadership context is
// still live must not build a connection nobody will close.
func TestCloseStopsTheReDialling(t *testing.T) {
	url := runNATS(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	refusals := &logCounter{match: "consumer is closed"}
	c, err := New(ctx, Options{
		URL: url, Ingest: &fakeIngest{}, ManageStream: true,
		RedialInterval: 20 * time.Millisecond,
		Log:            slog.New(refusals),
	})
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = c.Run(ctx) }()
	testwait.Until(t, "the consumer to connect", func() bool {
		nc := c.conn()
		return nc != nil && nc.IsConnected()
	})

	before := c.conn()
	c.Close()
	// Several re-dial ticks, counted rather than slept through: each tick
	// after Close reaches ensureConn, which refuses and says so in the log.
	// Unguarded, a new client shows up inside the first tick instead, so stop
	// waiting the moment one does.
	const ticks = 3
	testwait.Until(t, "the closed consumer to refuse several re-dials", func() bool {
		return refusals.count() >= ticks || c.conn() != before
	})
	switch nc := c.conn(); {
	case nc != before:
		t.Error("a closed consumer dialled a new connection that nothing will close")
	case nc != nil && !nc.IsClosed():
		t.Error("a closed consumer is holding an open connection")
	}
}

// startedData is the payload every event in these tests carries; the tests are
// about the connection, not the contract.
func startedData() events.BroadcastStartedData {
	return events.BroadcastStartedData{BroadcastID: "k7m2q9", BroadcastKey: "3f9a1c4e7b2d",
		Role: events.RoleOrigin}
}

// logCounter is a slog.Handler that counts records whose message or error
// attribute contains match. It is how a test observes a retry loop that
// reports each pass only in its log.
type logCounter struct {
	match string
	mu    sync.Mutex
	n     int
}

func (l *logCounter) Enabled(context.Context, slog.Level) bool { return true }

func (l *logCounter) Handle(_ context.Context, r slog.Record) error {
	hit := strings.Contains(r.Message, l.match)
	r.Attrs(func(a slog.Attr) bool {
		if strings.Contains(a.Value.String(), l.match) {
			hit = true
		}
		return !hit
	})
	if hit {
		l.mu.Lock()
		l.n++
		l.mu.Unlock()
	}
	return nil
}

func (l *logCounter) WithAttrs([]slog.Attr) slog.Handler { return l }
func (l *logCounter) WithGroup(string) slog.Handler      { return l }

func (l *logCounter) count() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.n
}
