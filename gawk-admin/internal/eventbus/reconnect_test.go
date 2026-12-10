package eventbus

import (
	"context"
	"testing"
	"time"

	natstest "github.com/nats-io/nats-server/v2/test"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// runGatedNATS starts an embedded JetStream server that requires a token and
// returns its URL plus a function that drops the requirement — the portal's
// side of the same incident the relay's reconnect tests cover: a NATS whose
// grant for this workload arrives after the workload does.
func runGatedNATS(t *testing.T) (url string, open func()) {
	t.Helper()
	opts := natstest.DefaultTestOptions
	opts.Port = -1
	opts.JetStream = true
	opts.StoreDir = t.TempDir()
	opts.Authorization = "let-me-in"
	srv := natstest.RunServer(&opts)
	t.Cleanup(srv.Shutdown)
	if !srv.ReadyForConnections(5 * time.Second) {
		t.Fatal("embedded nats-server did not start")
	}
	return srv.ClientURL(), func() {
		t.Helper()
		open := opts
		open.Authorization = ""
		if err := srv.ReloadOptions(&open); err != nil {
			t.Fatal(err)
		}
	}
}

// TestRecoversFromAnAuthFailureAtStartup: the portal that came up before its
// NATS user existed must find its way to the stream on its own. nats.go stops
// reconnecting after two identical auth errors, so without IgnoreAuthErrorAbort
// and a re-dial the consumer retried the stream forever against a connection
// that was already dead — the feed stayed empty until someone restarted the
// pod, and the only symptom was a quiet Events view.
func TestRecoversFromAnAuthFailureAtStartup(t *testing.T) {
	url, open := runGatedNATS(t)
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
	open()
	waitFor(t, "the consumer to reach the stream after the credential was accepted",
		func() bool { return c.Health(ctx) != nil && c.Health(ctx).Error == "" })

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	waitFor(t, "an event to be ingested after the consumer recovered",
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
	waitFor(t, "the first event to be ingested", func() bool { return ing.count() == 1 })

	// Kill it under the consumer. Nothing tells the portal this happened.
	c.conn().Close()

	publish(t, url, "pod-a:2", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	waitFor(t, "the consumer to resume after its connection died",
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
	url, open := runGatedNATS(t)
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

	time.Sleep(500 * time.Millisecond)
	if nc := c.conn(); nc != nil && nc.IsClosed() {
		t.Fatal("the client gave up on a bus that was only refusing it for now; " +
			"nats.IgnoreAuthErrorAbort is what keeps it trying")
	}

	open()
	waitFor(t, "the portal to reach the stream with no supervisor to rescue it",
		func() bool { return c.Health(ctx) != nil && c.Health(ctx).Error == "" })

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "3f9a1c4e7b2d", startedData())
	waitFor(t, "an event to be ingested after the rejection streak ended",
		func() bool { return ing.count() == 1 })
}

// TestCloseStopsTheReDialling: after Close, a Run whose leadership context is
// still live must not build a connection nobody will close.
func TestCloseStopsTheReDialling(t *testing.T) {
	url := runNATS(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	c, err := New(ctx, Options{
		URL: url, Ingest: &fakeIngest{}, ManageStream: true,
		RedialInterval: 20 * time.Millisecond,
	})
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = c.Run(ctx) }()
	waitFor(t, "the consumer to connect", func() bool {
		nc := c.conn()
		return nc != nil && nc.IsConnected()
	})

	before := c.conn()
	c.Close()
	// Several re-dial ticks. Unguarded, a new CONNECTED client shows up inside
	// the first one, which is what makes this a leak rather than a race.
	time.Sleep(300 * time.Millisecond)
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

// TestADialThatLosesTheRaceWithCloseInstallsNothing pins the interleaving
// behind CI's intermittent TestCloseStopsTheReDialling failure: Run's
// ensureConn reads closing=false, Close then sets it and closes the current
// connection, and ensureConn — now seeing a closed connection — dials. The
// closing check in ensureConn cannot see that; dial has to, under the same
// lock that installs the connection. Calling dial after Close is exactly that
// interleaving, without the scheduler deciding whether it happens.
func TestADialThatLosesTheRaceWithCloseInstallsNothing(t *testing.T) {
	url := runNATS(t)
	c, err := New(context.Background(), Options{URL: url, Ingest: &fakeIngest{}})
	if err != nil {
		t.Fatal(err)
	}
	before := c.conn()
	c.Close()

	if err := c.dial(); err == nil {
		t.Error("dial after Close succeeded; it must refuse")
	}
	switch nc := c.conn(); {
	case nc != before:
		t.Error("a dial that lost the race with Close installed a connection nothing will close")
	case nc != nil && !nc.IsClosed():
		t.Error("a closed consumer is holding an open connection")
	}
}
