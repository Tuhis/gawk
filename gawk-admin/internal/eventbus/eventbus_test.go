package eventbus

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"math/big"
	"net"
	"strconv"
	"sync"
	"testing"
	"time"

	natstest "github.com/nats-io/nats-server/v2/test"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/Tuhis/gawk/gawk-admin/internal/testwait"
	"github.com/Tuhis/gawk/gawk-server/events"
)

func runNATS(t *testing.T) string {
	t.Helper()
	opts := natstest.DefaultTestOptions
	opts.Port = -1
	opts.JetStream = true
	opts.StoreDir = t.TempDir()
	srv := natstest.RunServer(&opts)
	t.Cleanup(srv.Shutdown)
	if !srv.ReadyForConnections(5 * time.Second) {
		t.Fatal("embedded nats-server did not start")
	}
	return srv.ClientURL()
}

// fakeIngest records what was ingested and can fail on demand, which is how
// the "do not ack what was not written" path is tested.
type fakeIngest struct {
	mu   sync.Mutex
	seen []Event
	err  error
}

func (f *fakeIngest) Ingest(_ context.Context, ev Event) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.err != nil {
		return false, f.err
	}
	f.seen = append(f.seen, ev)
	return true, nil
}

func (f *fakeIngest) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.seen)
}

func (f *fakeIngest) types() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.seen))
	for i, ev := range f.seen {
		out[i] = ev.Type
	}
	return out
}

// leading is newConsumer plus what the leader does first: create the stream.
// Publishing before it exists is a counted drop by design (docs/51 §6), which
// is realistic but not what these tests are about.
func leading(t *testing.T, url string, ing Ingester) *Consumer {
	t.Helper()
	c := newConsumer(t, url, ing)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := c.ensureStream(ctx); err != nil {
		t.Fatalf("create the stream: %v", err)
	}
	return c
}

// outcomeLog collects the consumer's R59 OnOutcome reports.
type outcomeLog struct {
	mu   sync.Mutex
	seen map[string]int
}

func (o *outcomeLog) count(outcome string) int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.seen[outcome]
}

// recordOutcomes hooks a log into a consumer that has not started running.
func recordOutcomes(c *Consumer) *outcomeLog {
	o := &outcomeLog{seen: map[string]int{}}
	c.opts.OnOutcome = func(outcome string) {
		o.mu.Lock()
		defer o.mu.Unlock()
		o.seen[outcome]++
	}
	return o
}

func newConsumer(t *testing.T, url string, ing Ingester) *Consumer {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	// ManageStream on: the self-hosted shape, where this portal owns the
	// stream. TestBindsToAStreamItDoesNotOwn covers the other one.
	c, err := New(ctx, Options{URL: url, Ingest: ing, ManageStream: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

// publish puts one CloudEvent on the bus the way the relay does, id and all.
func publish(t *testing.T, url, id, typ, subject string, data any) {
	t.Helper()
	nc, err := nats.Connect(url)
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	js, err := jetstream.New(nc)
	if err != nil {
		t.Fatal(err)
	}
	body, err := events.Marshal(events.New(typ, id, events.SourceRelay("pod-a"), subject, time.Now(), data))
	if err != nil {
		t.Fatal(err)
	}
	scope := "room"
	if typ == events.TypeBroadcastStarted || typ == events.TypeBroadcastViewers || typ == events.TypeBroadcastEnded {
		scope = "broadcast"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := js.PublishMsg(ctx, &nats.Msg{
		Subject: "gawk." + scope + "." + subject + "." + events.Name(typ),
		Data:    body,
		Header: nats.Header{
			"Content-Type": []string{events.ContentType},
			"Nats-Msg-Id":  []string{id},
		},
	}); err != nil {
		t.Fatal(err)
	}
}

// TestEnsureStreamIsIdempotent: two leaders may overlap across a handover, and
// a restart after a limit change must apply it. Creating the stream is
// therefore an update, never a failure.
//
// The stream is created by the LEADER (awaitStream, from Run), not at
// construction: a portal must start whether or not NATS is up.
func TestEnsureStreamIsIdempotent(t *testing.T) {
	url := runNATS(t)
	c := newConsumer(t, url, nil)
	ctx := context.Background()

	if c.stream != nil {
		t.Error("the stream was created before anything was elected leader")
	}
	if err := c.ensureStream(ctx); err != nil {
		t.Fatal(err)
	}
	info, err := c.stream.Info(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if info.Config.MaxAge != MaxAge || info.Config.Retention != jetstream.LimitsPolicy ||
		info.Config.Discard != jetstream.DiscardOld {
		t.Errorf("stream config = %+v, want the documented limits", info.Config)
	}

	second := newConsumer(t, url, nil)
	if err := second.ensureStream(ctx); err != nil {
		t.Fatalf("a second ensure failed where it should have updated: %v", err)
	}
}

// TestConsumesAndIngestsOnce is the milestone's core claim: what the relay
// publishes reaches the store, in order, exactly once per message.
func TestConsumesAndIngestsOnce(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{}
	c := leading(t, url, ing)
	outcomes := recordOutcomes(c)

	publish(t, url, "pod-a:1", events.TypeRoomOpened, "aa11bb22cc33",
		events.RoomOpenedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", Kind: events.RoomKindDynamic})
	publish(t, url, "pod-a:2", events.TypeRoomParticipantJoined, "aa11bb22cc33",
		events.RoomParticipantJoinedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", ParticipantID: 7})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		if err := c.Run(ctx); err != nil {
			t.Error(err)
		}
	}()

	testwait.Until(t, "two ingested events", func() bool { return ing.count() == 2 })
	// R59: each stored row is one "stored" outcome on /metrics.
	testwait.Until(t, "two stored outcomes", func() bool { return outcomes.count("stored") == 2 })
	want := []string{events.TypeRoomOpened, events.TypeRoomParticipantJoined}
	got := ing.types()
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("ingested %v, want %v", got, want)
		}
	}

	// Per-pod liveness, the half of the bus an operator can see on /relays.
	health := c.Health(ctx)
	if health == nil || len(health.Pods) != 1 || health.Pods[0].Pod != "pod-a" {
		t.Fatalf("health = %+v", health)
	}
	if health.Pods[0].LastSeq != 2 {
		t.Errorf("lastSeq = %d, want 2", health.Pods[0].LastSeq)
	}
}

// TestDeltasAreNotStored: a viewer count is live state, not an audit row
// (docs/51 D5). It must reach the live view and never the Ingester.
func TestDeltasAreNotStored(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{}
	c := leading(t, url, ing)
	outcomes := recordOutcomes(c)

	publish(t, url, "pod-a:1", events.TypeBroadcastViewers, "3f9a1c4e7b2d",
		events.BroadcastViewersData{BroadcastID: "k7m2q9", BroadcastKey: "3f9a1c4e7b2d",
			Role: events.RoleOrigin, ViewersLocal: 42, ViewersGlobal: 317})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = c.Run(ctx) }()

	testwait.Until(t, "the live view to see the delta", func() bool { return len(c.Live()) == 1 })
	testwait.Until(t, "a live outcome", func() bool { return outcomes.count("live") == 1 })
	if n := outcomes.count("stored"); n != 0 {
		t.Errorf("a delta was reported stored %d times", n)
	}
	if ing.count() != 0 {
		t.Errorf("a delta was ingested as a row: %v", ing.types())
	}
	entry := c.Live()[events.TypeBroadcastViewers+"|3f9a1c4e7b2d"]
	if entry.Data["viewersLocal"] != float64(42) {
		t.Errorf("live entry = %+v", entry)
	}
}

// liveEvent is one decoded event, for the live view's own rules.
func liveEvent(typ, subject string, at time.Time, data map[string]any) Event {
	return Event{Type: typ, Subject: subject, Time: at, Data: data}
}

// TestLiveViewForgetsWhatEnded: the live view holds what is live. Before, no
// entry ever left it, so a leader grew by one per broadcast and room it had
// ever heard of until it restarted.
func TestLiveViewForgetsWhatEnded(t *testing.T) {
	now := time.Now()
	c := &Consumer{opts: Options{Now: func() time.Time { return now }}, live: map[string]LiveEntry{}}
	viewers := func(id string) Event {
		return liveEvent(events.TypeBroadcastViewers, id, now, map[string]any{"viewersLocal": float64(1)})
	}
	attachment := func(room, broadcast string) Event {
		return liveEvent(events.TypeRoomAttachmentUpdated, room, now, map[string]any{"broadcastId": broadcast})
	}
	c.remember(viewers("k7m2q9"))
	c.remember(viewers("other1"))
	c.remember(attachment("pf4tzn", "k7m2q9"))
	c.remember(attachment("room22", "other1"))

	c.forgetEnded(liveEvent(events.TypeBroadcastPublisherAway, "k7m2q9", now, nil))
	if n := len(c.Live()); n != 4 {
		t.Fatalf("a broadcaster who is only away changed the live view: %d entries, want 4", n)
	}

	// A reconnecting broadcaster replaces its own session: the relay says the
	// old one ended, and the broadcast and its viewers carry on.
	c.forgetEnded(liveEvent(events.TypeBroadcastEnded, "k7m2q9", now, map[string]any{"reason": events.BroadcastEndedReplaced}))
	if n := len(c.Live()); n != 4 {
		t.Fatalf("a publisher takeover changed the live view: %d entries, want 4", n)
	}

	c.forgetEnded(liveEvent(events.TypeBroadcastEnded, "k7m2q9", now, map[string]any{"reason": events.BroadcastEndedGC}))
	c.forgetEnded(liveEvent(events.TypeRoomClosed, "pf4tzn", now, nil))
	live := c.Live()
	if len(live) != 2 {
		t.Fatalf("live = %v, want the other broadcast and room only", live)
	}

	// The room's entry is about one of its streams; another one leaving is
	// not that stream's news.
	c.forgetEnded(liveEvent(events.TypeRoomDetached, "room22", now, map[string]any{"broadcastId": "k7m2q9"}))
	if n := len(c.Live()); n != 2 {
		t.Fatalf("another stream's detach dropped the entry: %d entries, want 2", n)
	}
	c.forgetEnded(liveEvent(events.TypeRoomDetached, "room22", now, map[string]any{"broadcastId": "other1"}))
	if _, ok := c.Live()[events.TypeRoomAttachmentUpdated+"|room22"]; ok {
		t.Error("the entry outlived the stream it describes")
	}
}

// TestLiveViewDropsStaleEntries: an end can be missed (dropped by the relay,
// expired unread) or be overtaken by a held viewer count or an edge pod's, so
// age bounds what the ends do not.
func TestLiveViewDropsStaleEntries(t *testing.T) {
	now := time.Now()
	c := &Consumer{opts: Options{Now: func() time.Time { return now }}, live: map[string]LiveEntry{}}
	c.remember(liveEvent(events.TypeBroadcastViewers, "lost01", now, nil))
	now = now.Add(MaxAge + time.Minute)
	c.remember(liveEvent(events.TypeBroadcastViewers, "k7m2q9", now, nil))
	live := c.Live()
	if _, ok := live[events.TypeBroadcastViewers+"|k7m2q9"]; !ok || len(live) != 1 {
		t.Errorf("live = %v, want only the fresh entry", live)
	}
}

// TestAnEndReachesTheLiveView: the same over a real bus, where the end is a
// stored event and takes the other path through handle.
func TestAnEndReachesTheLiveView(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{}
	c := leading(t, url, ing)
	outcomes := recordOutcomes(c)
	publish(t, url, "pod-a:1", events.TypeBroadcastViewers, "k7m2q9",
		events.BroadcastViewersData{BroadcastID: "k7m2q9", BroadcastKey: "3f9a1c4e7b2d", Role: events.RoleOrigin})
	publish(t, url, "pod-a:2", events.TypeBroadcastEnded, "k7m2q9",
		events.BroadcastEndedData{BroadcastID: "k7m2q9", BroadcastKey: "3f9a1c4e7b2d", Reason: events.BroadcastEndedGC})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = c.Run(ctx) }()

	testwait.Until(t, "the end to be stored", func() bool { return ing.count() == 1 })
	testwait.Until(t, "the delta to be seen", func() bool { return outcomes.count("live") == 1 })
	testwait.Until(t, "the live view to empty", func() bool { return len(c.Live()) == 0 })
}

// TestGapsAreCountedNotRepaired: a gap in one pod's sequence means events were
// dropped or expired. The consumer says so and moves on — reconciling is the
// consumer's job, not the bus's (docs/51 D9).
func TestGapsAreCounted(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{}
	c := leading(t, url, ing)

	publish(t, url, "pod-a:1", events.TypeRoomOpened, "aa11bb22cc33",
		events.RoomOpenedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", Kind: events.RoomKindDynamic})
	publish(t, url, "pod-a:9", events.TypeRoomDetached, "aa11bb22cc33",
		events.RoomDetachedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", BroadcastID: "k7m2q9"})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = c.Run(ctx) }()

	testwait.Until(t, "both events", func() bool { return ing.count() == 2 })
	h := c.Health(ctx)
	if h.Pods[0].Gaps != 1 {
		t.Errorf("gaps = %d, want 1", h.Pods[0].Gaps)
	}
}

// TestOffIsInert: no URL, no client, no stream, no panic.
func TestOffIsInert(t *testing.T) {
	c, err := New(context.Background(), Options{})
	if err != nil {
		t.Fatal(err)
	}
	if c != nil {
		t.Fatal("an empty URL must yield a nil consumer")
	}
	if err := c.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c.Health(context.Background()) != nil || c.Live() != nil {
		t.Error("a nil consumer reported state")
	}
	c.Close()
}

// TestDecodeRejectsNonCloudEvents: the consumer acks what it cannot parse, but
// it must not silently treat it as an event.
func TestDecodeRejectsNonCloudEvents(t *testing.T) {
	if _, err := decode([]byte(`{"hello":"world"}`)); err == nil {
		t.Error("a body with no id or type decoded as a CloudEvent")
	}
	body, err := json.Marshal(map[string]any{"id": "pod-a:1", "type": events.TypeRoomOpened, "data": 7})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decode(body); err == nil {
		t.Error("a non-object data decoded")
	}
}

// TestAnUnreachableBusDoesNotStopThePortal: the portal's job is moderation,
// and the bus is an optional feed into it. A NATS that is down, still starting
// or refusing the credential must not keep the portal from serving — that
// would take the ban pipe down with the feed, for a subsystem that is off by
// default.
//
// The relay's publisher takes the same view for the same reason, and CI found
// this the hard way: making it fatal put the dev stack's portal in a restart
// loop the moment the bus was switched on.
func TestAnUnreachableBusDoesNotStopThePortal(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := New(ctx, Options{URL: "nats://127.0.0.1:1"})
	if err != nil {
		t.Fatalf("New against a port with no NATS on it: %v", err)
	}
	if c == nil {
		t.Fatal("no consumer")
	}
	defer c.Close()

	// It says so rather than pretending: an operator looking at /relays sees
	// that the stream is not there.
	h := c.Health(ctx)
	if h == nil || h.Error == "" {
		t.Errorf("health = %+v, want an error explaining the silence", h)
	}

	// And Run keeps trying rather than returning: it gives up only when this
	// replica stops being the leader.
	runCtx, stop := context.WithTimeout(ctx, 300*time.Millisecond)
	defer stop()
	done := make(chan error, 1)
	go func() { done <- c.Run(runCtx) }()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Run returned %v; losing leadership is not a failure", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("Run did not return when leadership ended")
	}
}

// TestInsecureNeverRequiresTLS pins what -eventbus-insecure does and, as
// importantly, what it does not: relax verification, never demand a handshake.
// nats.Secure does both, and that is what broke the plain compose lane — and
// would equally break a TLS-requiring server dialled as nats://, which is the
// spelling NATS itself documents. Since nats.go v1.56 a non-nil
// Options.TLSConfig asks for TLS by itself, so on a plain URL the switch must
// leave TLSConfig unset, and where something else already asks for TLS it must
// still relax it.
func TestInsecureNeverRequiresTLS(t *testing.T) {
	plain := nats.GetDefaultOptions()
	plain.Servers = []string{"nats://127.0.0.1:4222"}
	if err := insecureSkipVerify()(&plain); err != nil {
		t.Fatal(err)
	}
	if plain.Secure || plain.TLSConfig != nil {
		t.Errorf("the insecure switch asked for TLS on a plain URL: secure=%v tlsConfig=%+v",
			plain.Secure, plain.TLSConfig)
	}

	for _, servers := range [][]string{
		{"tls://nats.example:4222"},
		{"nats://a:4222", "tls://b:4222"},
		{"wss://nats.example:443"},
	} {
		o := nats.GetDefaultOptions()
		o.Servers = servers
		if err := insecureSkipVerify()(&o); err != nil {
			t.Fatal(err)
		}
		if o.TLSConfig == nil || !o.TLSConfig.InsecureSkipVerify {
			t.Errorf("%v: verification was not relaxed: %+v", servers, o.TLSConfig)
		}
	}

	// A CA or client certificate applied before it has already asked for TLS.
	o := nats.GetDefaultOptions()
	o.Servers = []string{"nats://127.0.0.1:4222"}
	o.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	if err := insecureSkipVerify()(&o); err != nil {
		t.Fatal(err)
	}
	if !o.TLSConfig.InsecureSkipVerify {
		t.Error("verification was not relaxed on an existing TLS config")
	}
	if (Options{}).Insecure {
		t.Error("Insecure defaults to true")
	}
}

// TestInsecureDoesNotForceTLSOnAPlainURL: the same regression as the relay's.
// nats.Secure REQUIRES TLS, so on a plain nats:// server it broke every
// handshake — and because the client retries silently, the portal's only
// symptom was a stream that never appeared and a feed that stayed empty.
func TestInsecureDoesNotForceTLSOnAPlainURL(t *testing.T) {
	url := runNATS(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	c, err := New(ctx, Options{URL: url, Insecure: true, ManageStream: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)

	if err := c.ensureStream(ctx); err != nil {
		t.Fatalf("the leader could not create its stream against a plain server: %v", err)
	}
}

// TestInsecureReachesASelfSignedTLSServer is the switch doing its one job: a
// tls:// bus whose certificate nothing trusts is reachable with it on.
func TestInsecureReachesASelfSignedTLSServer(t *testing.T) {
	opts := natstest.DefaultTestOptions
	opts.Port = -1
	opts.JetStream = true
	opts.StoreDir = t.TempDir()
	opts.TLS = true
	opts.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{selfSigned(t)}}
	srv := natstest.RunServer(&opts)
	t.Cleanup(srv.Shutdown)
	if !srv.ReadyForConnections(5 * time.Second) {
		t.Fatal("embedded nats-server did not start")
	}
	url := "tls://127.0.0.1:" + strconv.Itoa(srv.Addr().(*net.TCPAddr).Port)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := New(ctx, Options{URL: url, Insecure: true, ManageStream: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)

	if err := c.ensureStream(ctx); err != nil {
		t.Fatalf("the leader could not create its stream against a self-signed tls:// server: %v", err)
	}
}

// selfSigned is a certificate for 127.0.0.1 that no trust store holds.
func selfSigned(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "nats-test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

// TestBindsToAStreamItDoesNotOwn is the deployment where JetStream objects are
// declared in git and reconciled by a controller: workloads there are granted
// no JetStream API at all, so a portal that insisted on creating the stream
// would retry against a permission it will never be given. With ManageStream
// off it binds to what is there — and to the durable the operator declared,
// with the operator's delivery rules, rather than asserting its own over them.
func TestBindsToAStreamItDoesNotOwn(t *testing.T) {
	url := runNATS(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// Stand in for the controller: the stream and the durable exist already.
	owner := newConsumer(t, url, nil)
	if err := owner.ensureStream(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.stream.CreateOrUpdateConsumer(ctx, jetstream.ConsumerConfig{
		Durable:   "declared-elsewhere",
		AckPolicy: jetstream.AckExplicitPolicy,
	}); err != nil {
		t.Fatal(err)
	}

	ing := &fakeIngest{}
	c, err := New(ctx, Options{URL: url, Ingest: ing, ConsumerName: "declared-elsewhere"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if c.opts.ManageStream {
		t.Fatal("ManageStream must be opt-in, not the zero value")
	}

	publish(t, url, "pod-a:1", events.TypeRoomOpened, "aa11bb22cc33",
		events.RoomOpenedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", Kind: events.RoomKindDynamic})

	runCtx, stop := context.WithCancel(ctx)
	defer stop()
	go func() {
		if err := c.Run(runCtx); err != nil {
			t.Error(err)
		}
	}()
	testwait.Until(t, "the bound consumer to deliver", func() bool { return ing.count() == 1 })
}
