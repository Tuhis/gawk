package popsrv

import (
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/popclient"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrc"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/internal/transport"
	"github.com/Tuhis/gawk/gawk-server/pops"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// singlePodHome is a -pops-file home (no Leases, no edge pulls) with a
// linked PoP relay per file entry.
type singlePodHome struct {
	addr      string
	srv       *transport.Server
	m         *Manager
	prom      *prometheus.Registry
	clientTLS *tls.Config
	pops      map[string]*filePoP
}

// filePoP is one PoP relay of a singlePodHome.
type filePoP struct {
	addr, cred string
	registry   *hub.Registry
	client     *popclient.Client
}

func startSinglePodHome(t *testing.T, mod func(*config.Config), names ...string) *singlePodHome {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	log := harnessLog(t)
	cert, err := tlsutil.GenerateDevCert([]string{"localhost", "127.0.0.1"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	getCert := func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return &cert, nil }

	creds := map[string]string{}
	var file strings.Builder
	for i, name := range names {
		cred, _ := pops.NewCredential()
		creds[name] = cred
		fmt.Fprintf(&file, "- name: %s\n  uid: 6f1c2d3e-4a5b-4c6d-8e7f-%012x\n  displayName: %s\n  credentialSHA256: %s\n",
			name, i+1, name, pops.CredentialSHA256(cred))
	}
	path := filepath.Join(t.TempDir(), "pops.yaml")
	if err := os.WriteFile(path, []byte(file.String()), 0o600); err != nil {
		t.Fatal(err)
	}

	udpConn := listenUDP(t)
	cfg := config.Config{
		Addr: udpConn.LocalAddr().String(), MaxSubscribers: 4, MaxIdleTimeout: 30 * time.Second,
		KeepAlivePeriod: 10 * time.Second, BroadcastGrace: time.Minute, Pops: true, PopsFile: path,
		UplinkCarriers: true, PopUplinkLinger: time.Second, PopDemandTimeout: time.Second,
	}
	if mod != nil {
		mod(&cfg)
	}
	r := hub.NewRegistry(log, hub.Options{MaxSubscribers: 4, BroadcastGrace: time.Minute})
	srv := transport.New(cfg, r, getCert, log, metrics.NewServerMetrics(prometheus.NewRegistry()))
	prom := prometheus.NewRegistry()
	src, err := popsrc.StartFile(ctx, path, log)
	if err != nil {
		t.Fatal(err)
	}
	m := New(ctx, Options{Pod: "home", PodAddr: cfg.Addr, Source: src, Status: popsrc.NewMemStatus(src), Registry: r,
		Reservations: NewMemReservations(), DemandTimeout: cfg.PopDemandTimeout, Prom: prom,
		Telemetry: TelemetryOptions{Key: cfg.TelemetryKey, ServesDownlink: srv.PopServesDownlink},
		Log:       log, LeaseRenew: 100 * time.Millisecond, ByeGrace: 200 * time.Millisecond})
	srv.SetPopHome(m)
	done := make(chan struct{})
	go func() { _ = srv.Serve(ctx, udpConn); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	h := &singlePodHome{addr: cfg.Addr, srv: srv, m: m, prom: prom, pops: map[string]*filePoP{},
		clientTLS: &tls.Config{RootCAs: certPool(cert), ServerName: "localhost", NextProtos: []string{http3.NextProtoH3}}}
	for _, name := range names {
		popConn := listenUDP(t)
		pcfg := config.Config{Addr: popConn.LocalAddr().String(), MaxSubscribers: 4,
			MaxIdleTimeout: 30 * time.Second, KeepAlivePeriod: 10 * time.Second, BroadcastGrace: time.Minute}
		pr := hub.NewRegistry(log, hub.Options{MaxSubscribers: 4, BroadcastGrace: time.Minute})
		psrv := transport.New(pcfg, pr, getCert, log, metrics.NewServerMetrics(prometheus.NewRegistry()))
		c := popclient.New(popclient.Options{
			StateDir: t.TempDir(), Version: "test", Log: log, Dial: popclient.Dialer(certPool(cert)),
			Registry: pr, Server: psrv, Cfg: pcfg,
			RetryMin: 50 * time.Millisecond, RetryMax: 200 * time.Millisecond, TerminalRetry: 200 * time.Millisecond,
		})
		pdone, cdone := make(chan struct{}), make(chan struct{})
		go func() { _ = psrv.Serve(ctx, popConn); close(pdone) }()
		go func() { _ = c.Run(ctx); close(cdone) }()
		t.Cleanup(func() { cancel(); <-pdone; <-cdone })
		if err := c.Pair(ctx, popclient.CredentialPrefix+cfg.Addr+"/"+creds[name]); err != nil {
			t.Fatal(err)
		}
		WaitFor(t, name+" linked", func() bool { return c.State().Header == popclient.HeaderLinked })
		h.pops[name] = &filePoP{addr: pcfg.Addr, cred: creds[name], registry: pr, client: c}
	}
	return h
}

// reserved waits until home holds id for pop.
func (h *singlePodHome) reserved(t *testing.T, id, pop string) {
	t.Helper()
	WaitFor(t, "the reservation at home", func() bool {
		owner, ok := h.m.ReservedFor(id)
		return ok && owner == pop
	})
}

// sendKeyframe publishes kf (frame 1) on pub and waits until the PoP has it.
func (p *filePoP) sendKeyframe(t *testing.T, pub *webtransport.Session, id string, kf []byte) {
	t.Helper()
	st, err := pub.OpenUniStream()
	if err != nil {
		t.Fatal(err)
	}
	_, _ = st.Write(kf)
	_ = st.Close()
	WaitFor(t, "the PoP caches the keyframe", func() bool {
		s, ok := p.registry.Stats().Broadcasts[p.registry.ObfuscateID(id)]
		return ok && s.CachedKeyframeID == 1
	})
}

// legStatus dials /pop/subscribe/{id} at home as p and returns the answer.
func (h *singlePodHome) legStatus(t *testing.T, p *filePoP, id string) int {
	t.Helper()
	d := &webtransport.Transport{TLSClientConfig: h.clientTLS,
		QUICConfig: &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true}}
	t.Cleanup(func() { d.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	rsp, sess, err := d.Dial(ctx, "https://"+h.addr+"/pop/subscribe/"+id+"?proto="+poplink.ProtoQuery(),
		http.Header{"Authorization": {"Bearer " + p.cred}})
	if err == nil {
		sess.CloseWithError(0, "")
		return http.StatusOK
	}
	if rsp == nil {
		t.Fatalf("leg dial: %v", err)
	}
	return rsp.StatusCode
}

// On a single-pod home too, one PoP's party viewer of another PoP's
// broadcast asks for it: the pull waits on the reservation, the want goes
// out, and the leg brings the media (docs/76 items 17 and 23). The PoP that
// owns the broadcast is never served its own.
func TestSinglePodHomeServesOnePoPsBroadcastToAnother(t *testing.T) {
	t.Parallel()
	h := startSinglePodHome(t, nil, "party-a", "party-b")
	a, b := h.pops["party-a"], h.pops["party-b"]
	pub := wtDial(t, h.clientTLS, "https://"+a.addr+"/publish")
	id := announcedID(t, pub)
	h.reserved(t, id, "party-a")
	kf := testKeyframe(t, 1)
	a.sendKeyframe(t, pub, id, kf)

	if got := h.legStatus(t, a, id); got != http.StatusNotFound {
		t.Fatalf("a PoP pulling its own dormant broadcast back: %d, want 404", got)
	}
	viewer := wtDial(t, h.clientTLS, "https://"+b.addr+"/subscribe/"+id)
	if got := firstKeyframe(t, viewer); !bytes.Equal(got, kf) {
		t.Fatal("prime differs")
	}
	if got := h.legStatus(t, a, id); got != http.StatusNotFound {
		t.Fatalf("a PoP pulling its own forwarded broadcast back: %d, want 404", got)
	}
}

// A single-pod home mints a viewer token for a home broadcast its PoP pulls
// down (docs/78 D4): the leg counts there as it does on a fleet's link-home
// pod.
func TestSinglePodHomeMintsForADownlinkViewer(t *testing.T) {
	t.Parallel()
	h := startSinglePodHome(t, func(c *config.Config) { c.TelemetryKey = bytes.Repeat([]byte{7}, wire.TelemetryKeySize) }, "lan-party")
	id := announcedID(t, wtDial(t, h.clientTLS, "https://"+h.addr+"/publish"))
	if h.srv.PopServesDownlink("lan-party", id) {
		t.Fatal("a downlink before anyone watches")
	}
	tel := h.m.telemetry
	tel.mint("lan-party", poplink.TelemetryMint{ID: id, Role: "viewer", N: 1})
	if err := testutil.GatherAndCompare(h.prom, strings.NewReader(`
# HELP gawk_pop_telemetry_refused_total PoP telemetry token requests this pod refused, by reason (R77).
# TYPE gawk_pop_telemetry_refused_total counter
gawk_pop_telemetry_refused_total{reason="error"} 0
gawk_pop_telemetry_refused_total{reason="rate"} 0
gawk_pop_telemetry_refused_total{reason="scope"} 1
`), "gawk_pop_telemetry_refused_total"); err != nil {
		t.Fatal(err)
	}
	viewer := wtDial(t, h.clientTLS, "https://"+h.pops["lan-party"].addr+"/subscribe/"+id)
	WaitFor(t, "the leg in scope for a viewer token", func() bool {
		return tel.inScope("lan-party", id, wire.TelemetryRoleViewer)
	})
	if got := h.srv.PopLegSlots("lan-party"); got != 1 {
		t.Fatalf("legs = %d, want 1", got)
	}
	viewer.CloseWithError(0, "")
}
