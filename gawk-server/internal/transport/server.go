// Package transport owns the HTTP/3 + WebTransport endpoint: routes,
// session acceptance and server lifecycle. It contains no media logic —
// datagrams are handed to the hub as opaque bytes.
package transport

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/internal/clientinfo"
	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/ops"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// drainWindow bounds the SIGTERM drain (docs/22): every open session gets
// wire.CloseCodeServerDraining, staggered across this window so the reconnect
// herd doesn't spike. It runs while the pod is still Ready, so conntrack still
// routes the close frames to the peers. Must stay well inside
// terminationGracePeriodSeconds.
const drainWindow = time.Second

// drainFlushDelay lets the last 4002 close frames reach their peers before Run
// tears the QUIC connections down; a CONNECTION_CLOSE racing the close capsule
// would turn the clean drain signal into an anonymous drop.
const drainFlushDelay = 250 * time.Millisecond

// How many times, and how far apart, a subscriber is told what delivery it
// was served: the announcement is one unreliable datagram, so a small repeat
// removes a single point of failure. The burst is tight on purpose — it only
// covers the startup race before the viewer's reader drains, and a datagram is
// ack-eliciting, so repeats spread over seconds act as a keepalive and hold
// the connection past -max-idle-timeout
// (TestIdleSubscriberTimesOutWithoutKeepalive).
const (
	deliveryAckAnnouncements   = 4
	deliveryAckReannounceEvery = 150 * time.Millisecond
)

// drainSession is the slice of a webtransport.Session the drain needs;
// narrowed to an interface so the drain logic is unit-testable with fakes.
type drainSession interface {
	CloseWithError(code webtransport.SessionErrorCode, reason string) error
}

// ClusterCoordinator is the transport's slice of *cluster.Coordinator
// (docs/22). Nil means single-pod mode: no claims, no releases, no edge pulls.
type ClusterCoordinator interface {
	// Claim acquires the broadcast's origin Lease for this pod. force is set
	// when the claimant presented a valid resume token (every /publish/{id});
	// mint-path claims are create-only (never steal a live holder).
	Claim(ctx context.Context, broadcastID string, force bool) (int64, error)
	// ClaimCamera is the mint-path claim for a room camera (R89): the Lease
	// carries the room from its first write.
	ClaimCamera(ctx context.Context, broadcastID, room string) (int64, error)
	// ClaimForPop is Claim for a PoP's uplink leg (docs/76 item 17): only a
	// Lease reserved for that PoP is takeable, and every other claimant gets
	// cluster.ErrReserved.
	ClaimForPop(ctx context.Context, broadcastID, pop string, force bool) (int64, error)
	// ReleaseGeneration hands back one claim (the uplink linger, docs/76
	// item 20), and nothing if a newer one holds the Lease.
	ReleaseGeneration(ctx context.Context, broadcastID string, generation int64) (released bool, err error)
	// Delete ends a broadcast's Lease if this pod holds it (CAS-fenced, so a
	// racing claim wins).
	Delete(ctx context.Context, broadcastID string) error
	// ReleaseAll clears this pod's lease holderships (the SIGTERM drain) so
	// the broadcaster's instant reconnect can claim on another pod.
	ReleaseAll(ctx context.Context)
	// Resolve returns the broadcast's current origin (edge pull).
	Resolve(ctx context.Context, broadcastID string) (cluster.Origin, error)
	// OriginGeneration reports whether this pod holds the broadcast's lease
	// and at which generation — the internal route's 404/409 fence.
	OriginGeneration(broadcastID string) (int64, bool)
	// Lookup is Resolve's cached, non-blocking twin: the lease as the
	// informer last saw it (ok false before sync or with no lease; inGrace
	// once the origin is away; stalled while its publisher is silent).
	Lookup(broadcastID string) (origin cluster.Origin, inGrace, stalled, ok bool)
}

// Server wraps a webtransport.Server with the gawk routes.
type Server struct {
	cfg      config.Config
	registry *hub.Registry
	log      *slog.Logger
	wt       *webtransport.Server
	limiter  *ipRateLimiter
	// resume mints/verifies the /publish/{id} resume tokens.
	resume *resumeTokens
	// wiring holds everything SetCluster installs; nil when -cluster-mode is
	// off. Read it through clusterCoord/edgeManager, never directly.
	wiring atomic.Pointer[clusterWiring]
	// metrics carries the connection-outcome counters; nil is safe (all
	// methods are nil-receiver no-ops) so tests can run the server unwired.
	metrics *metrics.ServerMetrics

	// bans is the moderation ban set (nil = -moderation-source=off; every
	// check is then a cheap miss). Settable once, atomic like `wiring`; read
	// it through banSet.
	bans atomic.Pointer[moderation.Set]
	// rooms is the room registry (docs/44); nil with -rooms off. Settable
	// once, atomic like bans; read it through roomRegistry.
	rooms atomic.Pointer[roomsrv.Registry]
	// roomCluster is the cluster wiring for rooms (roomcluster.go);
	// nil without -cluster-mode. Same discipline as `wiring`.
	roomCluster atomic.Pointer[roomClusterWiring]
	// now is the clock ban expiry is evaluated against; injectable so tests
	// can step past an expiry without sleeping.
	now func() time.Time

	// Open-session tracking for the SIGTERM drain: every upgraded
	// session registers here and unregisters when its handler returns.
	sessMu   sync.Mutex
	sessions map[drainSession]struct{}
	// proxiedRooms counts the sessions this pod forwards to other homes
	// (/statusz "proxy" rows), under sessMu.
	proxiedRooms map[string]*proxiedRoom
	// Live publisher sessions by broadcast ID: the demote path closes the
	// stale one when the broadcast's Lease is force-taken.
	publishers map[string]*publisherSession
	draining   atomic.Bool
	// onDrain runs after the 4002s have been sent, before Run returns — the
	// seam that releases this pod's broadcast Leases. Nil-safe.
	onDrain func()
	// drainSleep staggers the per-session closes; injectable so the drain
	// unit test asserts exact timing without wall-clock sleeps.
	drainSleep func(time.Duration)

	// testHookPostUpgradeSubscribe runs between the session upgrade and the
	// authoritative Subscribe (a viewer's, or a PoP downlink leg's), widening the CheckSubscribe→Subscribe race
	// window for tests. Atomic because tests install it while handlers are
	// serving, and in-process UDP loopback gives no happens-before edge.
	testHookPostUpgradeSubscribe atomic.Pointer[func(id string)]

	// testHookPostUpgradePublish runs between the publish upgrade and
	// trackPublisher (see postUpgradePublishHook). Atomic, as above.
	testHookPostUpgradePublish atomic.Pointer[func(id string)]

	// testHookTelemetryHelloSent runs right after a session's telemetry
	// hello has been written to the client, on the home and PoP paths alike,
	// so a test can observe what /statusz shows the moment a client could
	// act on the hello. Atomic, as above.
	testHookTelemetryHelloSent atomic.Pointer[func(id string, role wire.TelemetryRole)]

	// testHookPublishDatagramLoop runs at the top of every iteration of the
	// publisher's datagram loop, so a test can hold the loop still while a
	// burst arrives (docs/75 D7: quic-go's per-session queue must absorb it).
	// Atomic, as above.
	testHookPublishDatagramLoop atomic.Pointer[func()]

	// testHookStatuszFresh makes the public /statusz build a snapshot per
	// request, as the ops listener does, so a test can read the state right
	// after changing it. Production leaves it false: the route is cached
	// for ops.PublicStatuszMaxAge. Atomic, as above.
	testHookStatuszFresh atomic.Bool

	// testHookRateLimitLoopback disables the limiter's loopback bypass so
	// tests (dialing from 127.0.0.1) can hit the 429 path. Atomic, as above.
	testHookRateLimitLoopback atomic.Bool

	// testHookOriginCheckLoopback disables the origin allowlist's loopback
	// bypass so in-process cluster tests run the production config shape;
	// with the bypass, an internal-route origin rejection is invisible to
	// every test. Atomic, as above.
	testHookOriginCheckLoopback atomic.Bool

	// R74 PoP seams (docs/76). mintGate is consulted on the mint path
	// (mint_gate.go); publishObservers are told of every accepted publisher
	// (publish_observer.go), copy-on-write under publishObserversMu.
	mintGate           atomic.Pointer[mintGateBox]
	publishObserversMu sync.Mutex
	publishObservers   atomic.Pointer[[]PublishObserver]
	// localRelay (a PoP) and offerer (a home) feed the per-session R74
	// notices (session_notices.go).
	localRelay atomic.Pointer[localRelayBox]
	offerer    atomic.Pointer[offererBox]
	// popHome serves the /pop/* routes on a home with -pops (pop_routes.go).
	popHome atomic.Pointer[popHomeBox]
	// uplink is the R74 uplink's state: the demand hooks and loops on a
	// home, the legs' linger watchers (pop_demand.go, pop_publish.go).
	uplink popUplinkState
	// popDown is a PoP relay's downlink (pop_downlink.go), built on the
	// first local miss once a link source exists; popDownSrc an explicit
	// source (SetPopDownlink). popDownMu serialises the build.
	popDown    atomic.Pointer[popDownlink]
	popDownSrc atomic.Pointer[popDownlinkBox]
	popDownMu  sync.Mutex
	// popSlots is the downlink leg cap's count on a PoP's link-home pod
	// (pop_legcap.go), per PoP, under popSlotsMu.
	popSlotsMu sync.Mutex
	popSlots   map[string]*popLegCount
	// testHookPopLegTransport adjusts the downlink's leg dialer before each
	// dial (a test's packet tap and tracer). Atomic, as above.
	testHookPopLegTransport atomic.Pointer[func(*webtransport.Transport)]
	// popMod is the R74 moderation reach (pop_moderation.go, telemetry.go).
	popMod popModeration
	// roomForwarder sends a linked PoP's room joins home (room_link.go).
	roomForwarder atomic.Pointer[roomForwarderBox]
	// voice is R79's observer-link manager (voice_observer.go); nil until
	// StartVoice, which runs only with voice configured.
	voice atomic.Pointer[voiceManagerBox]
	// testHookVoiceManager adjusts the voice manager before it starts (a
	// test's dialer and backoff). Atomic, as above.
	testHookVoiceManager atomic.Pointer[func(*voiceManager)]
	// cams is R89's camera bookkeeping (camera.go): the camera broadcasts
	// and camera viewer sessions this pod holds.
	cams cameraState
}

// rejectedDraining rejects a new CONNECT with 503 once the drain has begun,
// rather than accept a session only to 4002 it and burn a client reconnect.
func (s *Server) rejectedDraining(w http.ResponseWriter, route string) bool {
	if !s.draining.Load() {
		return false
	}
	s.metrics.Connection(route, metrics.OutcomeDraining)
	w.WriteHeader(http.StatusServiceUnavailable)
	return true
}

// rateLimited reports whether a connection attempt should be rejected with
// 429. Loopback bypasses it (k8s exec probes hit /echo every cycle) unless
// the test hook forces it; trusted CIDRs bypass it too (behind MetalLB L2 +
// etp=Cluster the relay sees SNAT'd node IPs, and a rollout's reconnect herd
// must not burn viewers' fatal-on-first-connect budget).
func (s *Server) rateLimited(r *http.Request) bool {
	if s.limiter == nil {
		return false
	}
	if isLoopbackAddr(r.RemoteAddr) && !s.testHookRateLimitLoopback.Load() {
		return false
	}
	if isTrustedAddr(r.RemoteAddr, s.cfg.TrustedCIDRs) {
		return false
	}
	if s.limiter.Allow(r.RemoteAddr) {
		return false
	}
	s.metrics.RateLimited()
	s.log.Warn("connection rate limited",
		"remote", r.RemoteAddr, "origin", r.Header.Get("Origin"), "path", r.URL.Path)
	return true
}

// SetModeration installs the ban set (docs/42 §4.3). Call once from main,
// before Run; without one nothing is enforced (-moderation-source=off). Stored
// atomically because a violated "before Run" would otherwise be a silent data
// race on the publish hot path.
func (s *Server) SetModeration(bans *moderation.Set) { s.bans.Store(bans) }

// banSet returns the ban set, or nil with -moderation-source=off. Every
// moderation.Set method is nil-receiver-safe, so callers need no guard.
func (s *Server) banSet() *moderation.Set { return s.bans.Load() }

// remoteIP extracts the peer address from an http.Request's RemoteAddr,
// canonicalized (zone stripped, v4-mapped-v6 collapsed) so a ban written as
// 203.0.113.7/32 catches a peer the stack reports as ::ffff:203.0.113.7.
// Returns an invalid Addr when RemoteAddr is not an address, which every
// caller must treat as "no IP to match" rather than "matches nothing".
func remoteIP(remoteAddr string) netip.Addr {
	host := remoteAddr
	if h, _, err := net.SplitHostPort(remoteAddr); err == nil {
		host = h
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}
	}
	return moderation.CanonicalAddr(addr)
}

// rejectBanned answers a banned publish attempt with HTTP 451 pre-upgrade
// (403 means "token / secret rejected", so native broadcasters can say
// "banned"; a browser just sees a dial failure). Warn withholds the ban
// reason (operator-private) and the raw ID (a join capability); it names the
// broadcast by its HMAC'd key, and Debug carries both.
func (s *Server) rejectBanned(w http.ResponseWriter, r *http.Request, src requestSource, rec moderation.Record, broadcastID string) {
	s.metrics.Connection("publish", metrics.OutcomeBanned)
	attrs := []any{
		"remote", src.remote, "origin", r.Header.Get("Origin"),
		"target_type", string(rec.Target.Type),
	}
	if broadcastID != "" {
		// Only the claim path has one; the mint path is rejected before an ID
		// exists at all.
		attrs = append(attrs, "broadcast_key", s.broadcastKey(broadcastID))
	}
	s.log.Warn("publish rejected: banned", attrs...)
	s.log.Debug("publish ban detail",
		"id", broadcastID, "remote", src.remote, "target_type", string(rec.Target.Type),
		"target", rec.Target.Value, "ban_reason", rec.Reason, "created_by", rec.CreatedBy)
	w.WriteHeader(http.StatusUnavailableForLegalReasons)
}

// bannedPublisher reports whether either handle of a live publisher — its
// broadcast ID or its source address — is banned right now.
func (s *Server) bannedPublisher(broadcastID string, peer netip.Addr) (moderation.Record, bool) {
	now := s.clock()
	if rec, banned := s.banSet().BannedIP(peer, now); banned {
		return rec, true
	}
	return s.banSet().BannedID(broadcastID, now)
}

// broadcastKey is the HMAC'd handle a broadcast may be named by at Info+ (raw
// IDs are joinable and only ~31^6 strong) — the same key /statusz and the
// metrics labels use. Empty without a registry (unit fixtures).
func (s *Server) broadcastKey(broadcastID string) string {
	if s.registry == nil || broadcastID == "" {
		return ""
	}
	return s.registry.ObfuscateID(broadcastID)
}

// postUpgradePublishHook runs as the ban TOCTOU window opens: the pre-upgrade
// ban gate is behind us and trackPublisher has not yet made the session
// findable. Tests land a ban here; production never sets one.
func (s *Server) postUpgradePublishHook(id string) {
	if hook := s.testHookPostUpgradePublish.Load(); hook != nil {
		(*hook)(id)
	}
}

// clock returns the time ban expiry is evaluated against.
func (s *Server) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// New builds the server. getCert supplies the TLS certificate per handshake
// (a tlsutil.Reloader in production, a fixed dev cert locally). m carries the
// connection-outcome counters and may be nil (tests).
func New(cfg config.Config, r *hub.Registry, getCert func(*tls.ClientHelloInfo) (*tls.Certificate, error), log *slog.Logger, m *metrics.ServerMetrics) *Server {
	var limiter *ipRateLimiter
	if cfg.ConnRateLimit > 0 {
		limiter = newIPRateLimiter(cfg.ConnRateLimit, cfg.ConnBurstLimit)
	}
	s := &Server{
		cfg:        cfg,
		registry:   r,
		log:        log,
		limiter:    limiter,
		metrics:    m,
		resume:     newResumeTokens(cfg),
		sessions:   make(map[drainSession]struct{}),
		publishers: make(map[string]*publisherSession),
		drainSleep: time.Sleep,
	}
	s.wt = newWebTransportServer(cfg, getCert, s.routes(r))
	s.wt.CheckOrigin = s.originCheck()
	return s
}

// routes builds the relay's public mux. Optional features register their
// routes only when on, so a relay without one answers 404 from the mux, not
// from a handler of ours.
func (s *Server) routes(r *hub.Registry) *http.ServeMux {
	cfg, log := s.cfg, s.log
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})
	// The ops listener's document, but this route is public and
	// unauthenticated, so it serves a stored snapshot (see
	// ops.PublicStatuszMaxAge).
	statuszFresh := ops.StatuszHandler(r, roomStatsSource{s}, log)
	statuszCached := ops.CachedStatuszHandler(r, roomStatsSource{s}, log, ops.PublicStatuszMaxAge)
	mux.HandleFunc("GET /statusz", func(w http.ResponseWriter, req *http.Request) {
		if s.testHookStatuszFresh.Load() {
			statuszFresh(w, req)
			return
		}
		statuszCached(w, req)
	})
	mux.HandleFunc("CONNECT /echo", s.handleEcho)
	mux.HandleFunc("CONNECT /publish", s.handlePublish)
	mux.HandleFunc("CONNECT /publish/{id}", s.handlePublish)
	mux.HandleFunc("CONNECT /subscribe/{id}", s.handleSubscribe)
	// Pod-to-pod edge pull; 404s outright unless -cluster-mode is on.
	mux.HandleFunc("CONNECT /internal/subscribe/{id}", s.handleInternalSubscribe)
	// Rooms: the routes exist only with -rooms on — otherwise not even a 404
	// handler of ours answers here. "new" is the literal mint route; the mux
	// prefers it over the {code} pattern.
	if cfg.Rooms {
		mux.HandleFunc("CONNECT /room/new", s.handleRoomNew)
		mux.HandleFunc("CONNECT /room/{code}", s.handleRoom)
		// Pod-to-pod room proxying; 404s outright unless -cluster-mode
		// installed the room store.
		mux.HandleFunc("CONNECT /internal/room/{code}", s.handleInternalRoom)
		// R91 CL9 (docs/95 §5.9): looking at a room without joining it. A
		// path of its own, so a relay without it answers 404 instead of
		// joining the person (room_peek.go).
		mux.HandleFunc("CONNECT /room/{code}"+roomPeekSuffix, s.handleRoomPeek)
		mux.HandleFunc("CONNECT /internal/room/{code}"+roomPeekSuffix, s.handleInternalRoomPeek)
		mux.HandleFunc("CONNECT /room/{code}"+roomKnockSuffix, s.handleRoomKnock)
		mux.HandleFunc("CONNECT /internal/room/{code}"+roomKnockSuffix, s.handleInternalRoomKnock)
		// R79 (docs/80 §11.3): the bridge's session links; registered only
		// with voice configured, so a relay without a bridge has no such
		// route at all.
		if cfg.VoiceConfigured() {
			mux.HandleFunc("CONNECT "+voice.SessionPath+"{code}", s.handleInternalVoice)
		}
		// R89 (docs/93 §5.2): the pod-to-pod camera calls, registered only
		// with -room-cameras; both 404 or 401 outright without cluster
		// wiring and the PSK.
		if cfg.RoomCameras {
			mux.HandleFunc("POST /internal/roomcamera/{code}", s.handleInternalRoomCamera)
			mux.HandleFunc("POST /internal/camera", s.handleInternalCamera)
		}
	}
	// R74 PoP relays (docs/76): the /pop/* routes exist only with -pops on.
	if cfg.Pops {
		s.registerPopRoutes(mux)
	}
	return mux
}

// newWebTransportServer builds the HTTP/3 + WebTransport server serving
// handler, without its CheckOrigin.
func newWebTransportServer(cfg config.Config, getCert func(*tls.ClientHelloInfo) (*tls.Certificate, error), handler http.Handler) *webtransport.Server {
	streamWindow, connWindow := uplinkReceiveWindows(cfg.UplinkMaxBitrateBytes)
	wt := &webtransport.Server{
		// WebTransport flow-control SETTINGS: the three WT_INITIAL_MAX_* are
		// mandatory whenever WT_MAX_SESSIONS > 1 (always, in webtransport-go),
		// and Safari refuses the session without them, leaving no relay-side
		// trace (docs/gotchas.md). The values are maximal and never bind; the
		// QUIC limits stay the effective caps. Server.Config is the only door
		// (H3.AdditionalSettings is wiped by Server.init). With a peer that
		// also advertises them, OpenUniStream returns StreamLimitReachedError
		// instead of blocking, which the keyframe path treats as a drop.
		Config: &webtransport.Config{
			MaxIncomingStreams:    1 << 60,
			MaxIncomingUniStreams: 1 << 60,
			MaxIncomingData:       1 << 60,
		},
		H3: &http3.Server{
			Addr: cfg.Addr,
			// ConfigureTLSConfig adds the h3 ALPN; webtransport-go passes
			// this config to quic.ListenEarly as-is, so it must be set here.
			TLSConfig:       http3.ConfigureTLSConfig(&tls.Config{GetCertificate: getCert}),
			Handler:         handler,
			EnableDatagrams: true,
			// Keep the QUIC connection's context reachable from every
			// handler, so a session that ends can say why (endreason.go).
			ConnContext: withConnContext,
			QUICConfig: &quic.Config{
				EnableDatagrams: true,
				MaxIdleTimeout:  cfg.MaxIdleTimeout,
				// The keepalive keeps idle subscribers alive while the broadcaster is
				// away: the effective idle timeout is the min of both endpoints'
				// (browsers advertise ~30s), and PINGs reset both timers.
				KeepAlivePeriod: cfg.KeepAlivePeriod,
				// Required by webtransport-go v0.11+.
				EnableStreamResetPartialDelivery: true,
				// Sized so a GOP at -uplink-max-bitrate fits one carrier
				// without waiting for auto-tuning (docs/75 D10). 0 leaves
				// quic-go's defaults; the maxima always stay quic-go's.
				InitialStreamReceiveWindow:     streamWindow,
				InitialConnectionReceiveWindow: connWindow,
			},
		},
	}
	// Adds the WebTransport SETTINGS to the h3 server; without this the
	// browser (and Dialer) reject with "server didn't enable WebTransport".
	webtransport.ConfigureHTTP3Server(wt.H3)
	return wt
}

// originCheck is the WebTransport upgrade's Origin check: with
// -allowed-origins, the allowlist plus its fixed exemptions; without, any
// origin.
func (s *Server) originCheck() func(*http.Request) bool {
	if len(s.cfg.AllowedOrigins) == 0 {
		// Dev default: accept any origin (webtransport-go's default requires
		// Origin == Host, breaking e.g. a Vite app on :5173 → :4433).
		return func(*http.Request) bool { return true }
	}
	allowed := s.cfg.AllowedOrigins
	return func(r *http.Request) bool {
		// k8s probes exec gawk-echo against 127.0.0.1 with no Origin header;
		// without this bypass every deployment with AllowedOrigins fails its
		// own probes. Loopback can't be spoofed over QUIC (full handshake).
		if isLoopbackAddr(r.RemoteAddr) && !s.testHookOriginCheckLoopback.Load() {
			return true
		}
		// R33 (docs/83 D4): the trusted publish proxy is a server, not a
		// page; its token, on a publish route only, stands in for an
		// allow-listed Origin.
		if isPublishPath(r.URL.Path) && s.validProxyToken(r) {
			return true
		}
		origin := r.Header.Get("Origin")
		// Edge pulls announce a fixed origin, honored only on the PSK-gated
		// internal route; the allowlist still governs client-facing paths.
		if origin == internalEdgeOrigin && strings.HasPrefix(r.URL.Path, "/internal/") {
			return true
		}
		// R74 PoP relays (docs/76) announce a fixed origin too, honored
		// only on the credential-gated /pop/* routes.
		if origin == popOrigin && strings.HasPrefix(r.URL.Path, "/pop/") {
			return true
		}
		if slices.Contains(allowed, origin) {
			return true
		}
		// webtransport-go otherwise rejects silently; log the origin and
		// remote so blocked dials are visible to operators.
		s.metrics.OriginRejected()
		s.log.Warn("origin rejected", "origin", origin, "remote", r.RemoteAddr, "path", r.URL.Path)
		return false
	}
}

// Run serves until ctx is cancelled, then drains and closes the server. It
// returns a non-nil listen error, or nil after a graceful shutdown.
//
// The QUIC transport is built explicitly (not via wt.ListenAndServe) so the
// fleet-shared StatelessResetKey can be set: any pod then answers packets for
// an unknown connection ID with a stateless reset, detecting abrupt pod death
// in ~1 RTT instead of the ~30 s idle timeout.
func (s *Server) Run(ctx context.Context) error {
	udpAddr, err := net.ResolveUDPAddr("udp", s.cfg.Addr)
	if err != nil {
		return err
	}
	udpConn, err := net.ListenUDP("udp", udpAddr)
	if err != nil {
		return err
	}
	tr := &quic.Transport{Conn: udpConn}
	if len(s.cfg.StatelessResetKey) == 32 {
		key := quic.StatelessResetKey(s.cfg.StatelessResetKey)
		tr.StatelessResetKey = &key
	}
	// Mirror webtransport-go's serve(): clone the H3 QUIC config and force
	// the three capabilities it would force itself (ServeQUICConn refuses a
	// connection without any of them; stream credit release since v0.14).
	quicConf := s.wt.H3.QUICConfig.Clone()
	quicConf.EnableDatagrams = true
	quicConf.EnableStreamResetPartialDelivery = true
	quicConf.RequireStreamCreditRelease = true
	ln, err := tr.ListenEarly(s.wt.H3.TLSConfig, quicConf)
	if err != nil {
		tr.Close()
		udpConn.Close()
		return err
	}

	errCh := make(chan error, 1)
	go func() { errCh <- s.acceptLoop(ln) }()

	s.log.Info("listening", "addr", s.cfg.Addr,
		"stateless_reset_key_set", tr.StatelessResetKey != nil)
	closeAll := func() {
		s.wt.Close()
		ln.Close()
		tr.Close()
		udpConn.Close()
	}
	defer func() {
		if s.limiter != nil {
			s.limiter.Close()
		}
	}()
	select {
	case <-ctx.Done():
		s.drain()
		s.stopPopDownlink()
		closeAll()
		<-errCh // wait for the accept loop to return
		return nil
	case err := <-errCh:
		closeAll()
		return err
	}
}

// acceptLoop hands every accepted QUIC connection to the WebTransport server.
// It returns when the listener is closed.
func (s *Server) acceptLoop(ln *quic.EarlyListener) error {
	for {
		qconn, err := ln.Accept(context.Background())
		if err != nil {
			return err
		}
		go func() {
			if err := s.wt.ServeQUICConn(qconn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				s.log.Debug("QUIC connection ended", "err", err)
			}
		}()
	}
}

// trackSession registers an upgraded session for the SIGTERM drain; the
// returned func unregisters it (deferred by every session handler).
func (s *Server) trackSession(sess drainSession) func() {
	s.sessMu.Lock()
	s.sessions[sess] = struct{}{}
	s.sessMu.Unlock()
	return func() {
		s.sessMu.Lock()
		delete(s.sessions, sess)
		s.sessMu.Unlock()
	}
}

// publisherSession is what the pod remembers about a live publisher.
type publisherSession struct {
	sess drainSession
	// remote is the publisher's source address, recorded at track time so an
	// IP ban can find the live session long after the CONNECT request is
	// gone. Invalid when unparseable.
	remote netip.Addr
}

// trackPublisher additionally indexes a publisher session by broadcast ID
// so the demote path can close the stale one on lease loss, and so an IP ban
// can find it.
func (s *Server) trackPublisher(id string, sess drainSession, remote netip.Addr) func() {
	entry := &publisherSession{sess: sess, remote: remote}
	s.sessMu.Lock()
	s.publishers[id] = entry
	s.sessMu.Unlock()
	return func() {
		s.sessMu.Lock()
		if s.publishers[id] == entry {
			delete(s.publishers, id)
		}
		s.sessMu.Unlock()
	}
}

// PublisherRemote returns the recorded source address of a broadcast's live
// publisher: what the IP-ban kill walks, and publisherRemoteIp on GET
// /internal/admin/broadcasts. Exported so the ops package need not re-derive
// session bookkeeping.
func (s *Server) PublisherRemote(id string) (netip.Addr, bool) {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	entry, ok := s.publishers[id]
	if !ok {
		return netip.Addr{}, false
	}
	return entry.remote, entry.remote.IsValid()
}

// HandleLeaseLost is the demote path (docs/22): this pod's Lease was
// force-taken — the broadcaster re-homed (NAT rebind / rollout reconnect)
// while our publisher session still looks half-alive. Close that stale
// session, close downstream edge sessions with 4003 so they re-resolve, and
// become an edge ourselves for any local viewers (nobody chases viewers
// across pods; depth stays ≤ 2 because the new origin serves us directly).
func (s *Server) HandleLeaseLost(broadcastID string, _ cluster.Origin) {
	s.sessMu.Lock()
	stale := s.publishers[broadcastID]
	delete(s.publishers, broadcastID)
	s.sessMu.Unlock()
	if stale != nil {
		s.log.Info("origin lease lost: closing stale publisher session", "broadcast_id", broadcastID)
		_ = stale.sess.CloseWithError(0, "origin moved")
	}

	s.registry.CloseInternalSubscribers(broadcastID, uint32(wire.CloseCodeOriginMoved), "origin moved")

	if edges := s.edgeManager(); edges != nil && s.registry.ExternalSubscribers(broadcastID) > 0 {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), edgeAttachTimeout)
			defer cancel()
			if err := edges.EnsureEdge(ctx, broadcastID); err != nil {
				s.log.Warn("self-demote to edge failed", "broadcast_id", broadcastID, "err", err)
			} else {
				s.log.Info("demoted to edge after lease loss", "broadcast_id", broadcastID)
			}
		}()
	}
}

// drain implements the close-first-while-Ready shutdown (docs/22): flip
// readiness, send 4002 to every open session staggered over drainWindow, then
// run onDrain. New CONNECTs get 503 once draining.
func (s *Server) drain() {
	s.draining.Store(true)
	s.sessMu.Lock()
	sessions := make([]drainSession, 0, len(s.sessions))
	for sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.sessMu.Unlock()

	if len(sessions) > 0 {
		s.log.Info("draining: closing open sessions", "sessions", len(sessions), "window", drainWindow)
		interval := drainWindow / time.Duration(len(sessions))
		for i, sess := range sessions {
			if i > 0 {
				s.drainSleep(interval)
			}
			_ = sess.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeServerDraining), "server draining")
		}
		s.drainSleep(drainFlushDelay)
	}
	if s.onDrain != nil {
		s.onDrain()
	}
}

// Ready reports whether the server is accepting new work (/readyz). It is
// scale-down hygiene; rollout correctness comes from the active drain.
func (s *Server) Ready() bool {
	return !s.draining.Load()
}

// SetCluster wires the origin-Lease coordinator: /publish claims acquire the
// Lease, the drain releases this pod's holderships right after the 4002s (so
// the broadcaster's reconnect claims on a ready pod with no TTL wait), and
// viewers for broadcasts we don't host trigger an edge pull. podName is this
// pod's identity (the self-dial guard). Call once, before Run.
//
// Published as one atomic pointer: the ban informer reaches the edge manager
// from its own goroutine (HandleBanAdded -> terminate()), and a plain field
// would turn any startup overlap into a silent data race.
func (s *Server) SetCluster(c ClusterCoordinator, podName string) {
	em := newEdgeManager(s.registry, c,
		newEdgeDialer(s.cfg.InternalServerName, s.cfg.InternalPSK, nil, s.log),
		podName, s.log)
	// Every pod that held a killed broadcast counts its own kill, and an
	// edge's usually arrives as its origin's 4006 rather than a Ban event.
	em.terminated = s.metrics.Termination
	// A no-op until SetPopDemand installs the uplink. Set here, before the
	// manager is published, so installing it while serving writes nothing a
	// subscribe miss reads.
	em.onReserved = s.onReservedMiss
	s.wiring.Store(&clusterWiring{coord: c, edges: em})
	s.onDrain = func() {
		em.Stop()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		c.ReleaseAll(ctx)
	}
}

// clusterWiring is everything SetCluster installs that another goroutine can
// read. Grouped into one value so the coordinator and the edge manager are
// published together — a reader that sees one has seen the other.
type clusterWiring struct {
	coord ClusterCoordinator
	edges *EdgeManager
}

// clusterCoord returns the origin-Lease coordinator, or nil with
// -cluster-mode off.
func (s *Server) clusterCoord() ClusterCoordinator {
	if w := s.wiring.Load(); w != nil {
		return w.coord
	}
	return nil
}

// edgeManager returns this pod's upstream-pull manager, or nil with
// -cluster-mode off.
func (s *Server) edgeManager() *EdgeManager {
	if w := s.wiring.Load(); w != nil {
		return w.edges
	}
	return nil
}

// HandleLeaseDeleted is the cluster informer's lease-deletion dispatch
// (cluster-wide "broadcast ended"): stop any edge pull for the broadcast,
// then expire the local hub so viewers get the terminal 4000.
func (s *Server) HandleLeaseDeleted(broadcastID string) {
	// On an edge pod the origin's kill (which deletes the Lease) can arrive
	// before this pod's own Ban event; ending the hub normally would tell
	// viewers 4000 instead of 4006. This ban-set check is only the fallback
	// (it misses IP bans and unseen ID bans) — the primary path is the edge
	// pull passing the origin's code on. It runs before the edge teardown
	// because terminate() stops the pull itself.
	if rec, banned := s.banSet().BannedID(broadcastID, s.clock()); banned {
		s.log.Debug("lease deletion for a banned broadcast: terminating instead of ending",
			"id", broadcastID, "target_type", string(rec.Target.Type))
		s.terminate(broadcastID, "lease-deleted:banned")
		return
	}
	if edges := s.edgeManager(); edges != nil {
		edges.OnLeaseDeleted(broadcastID)
	}
	s.registry.EndBroadcast(broadcastID)
}

// publishRequest is what handlePublish's pre-upgrade gates established about
// a publish attempt.
type publishRequest struct {
	src requestSource
	// claimID is the path ID as given: empty on the mint path.
	claimID  string
	mintOnly bool
	isCamera bool
}

// publishSlot is a publisher slot held by an upgraded session. From the
// moment one exists, servePublisher owns releasing it.
type publishSlot struct {
	id   string
	pub  *hub.Publisher
	sess *webtransport.Session
}

// handlePublish claims a publisher slot, upgrades the session and feeds its
// datagrams to the publisher. With a path "id" it reclaims that slot; without
// one it upgrades first, mints an ID and announces it on a uni stream.
//
// The phases run in this order. A phase that refuses has answered the
// request (a status before the upgrade, a close after it) and released what
// it acquired; the handler then just returns.
//
//	authorisePublish  drain, source, rate limit, ?mint, secret, IP ban
//	gateCameraPublish a room camera's ticket (camera mints only)
//	claimPublish      /publish/{id}: claim gates, slot, upgrade, takeover
//	mintPublish       /publish: capacity, upgrade, mint, lease, mint gate
//	servePublisher    ban re-check, bind, announce, run until the session ends
func (s *Server) handlePublish(w http.ResponseWriter, r *http.Request) {
	req, ok := s.authorisePublish(w, r)
	if !ok {
		return
	}
	if req.mintOnly {
		s.handleMintOnly(w, r, req.src)
		return
	}
	var camera *roomsrv.CameraTicket
	if req.isCamera {
		if camera, ok = s.gateCameraPublish(w, r, req.src); !ok {
			return
		}
	}
	var slot publishSlot
	if req.claimID != "" {
		slot, ok = s.claimPublish(w, r, req.src, req.claimID)
	} else {
		slot, ok = s.mintPublish(w, r, req.src, camera)
	}
	if !ok {
		return
	}
	s.servePublisher(r, req, camera, slot)
}

// authorisePublish runs the gates every publish passes before anything is
// claimed, in this order: the drain, the request's source, the per-IP rate
// limit, the ?mint parameter, the publish secret (camera mints are gated by
// their ticket instead) and the IP ban. ok false means it answered.
func (s *Server) authorisePublish(w http.ResponseWriter, r *http.Request) (publishRequest, bool) {
	if s.rejectedDraining(w, "publish") {
		return publishRequest{}, false
	}
	// Who the request is from, resolved BEFORE the rate limit (docs/83 D4):
	// with the publish-proxy token, every per-IP decision below — the
	// limiter and its exemptions, the IP ban, the publisher-IP bookkeeping,
	// the logs — keys on Gawk-Publisher-Ip, never on the gateway peer.
	src, ok := s.publishSource(r)
	if !ok {
		s.metrics.Connection("publish", metrics.OutcomeBadRequest)
		s.log.Warn("publish proxy request rejected: missing or unparsable "+PublisherIPHeader,
			"proxy", r.RemoteAddr)
		w.WriteHeader(http.StatusBadRequest)
		return publishRequest{}, false
	}
	if s.rateLimitedSource(r, src) {
		w.WriteHeader(http.StatusTooManyRequests)
		return publishRequest{}, false
	}
	if src.strayBearer && s.cfg.PublishProxyToken != "" {
		// Most likely a gateway whose token does not match this relay's: it
		// now publishes as itself, so every OBS user shares its bucket.
		s.log.Warn("publish presented a bearer that is not the publish-proxy token; treating it as an unproxied publisher",
			"remote", src.remote)
	}
	// R33 (docs/83 D3): ?mint=1 mints a key and creates no broadcast; it
	// means nothing on a claim, so a claim carrying it (or any other value)
	// is malformed rather than silently a publish.
	q := r.URL.Query()
	claimID := r.PathValue("id")
	mintOnly := q.Has("mint")
	if mintOnly && (q.Get("mint") != "1" || claimID != "") {
		s.metrics.Connection("publish", metrics.OutcomeBadRequest)
		s.log.Warn("publish rejected: mint=1 is only valid on CONNECT /publish",
			"remote", src.remote, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusBadRequest)
		return publishRequest{}, false
	}

	// R89 (docs/93 D7): a camera publish is authorised by a ticket from its
	// room's home, not by the publish secret, which a participant who is
	// only in a room does not hold. Mint path only: a reclaim of any ID, a
	// camera's included, keeps the secret gate (D6). With -room-cameras off
	// the parameter means nothing and this is an ordinary publish.
	isCamera := s.camerasOn() && q.Has(cameraQueryParam) && claimID == "" && !mintOnly
	if !isCamera && s.cfg.PublishSecret != "" &&
		subtle.ConstantTimeCompare([]byte(q.Get("secret")), []byte(s.cfg.PublishSecret)) != 1 {
		s.metrics.Connection("publish", metrics.OutcomeUnauthorized)
		s.log.Warn("publish unauthorized: invalid or missing secret",
			"remote", src.remote, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusUnauthorized)
		return publishRequest{}, false
	}

	// The IP ban gates both mint and claim — an IP is the only handle that
	// spans a re-mint loop. Pre-upgrade, before any hub state is touched.
	if rec, banned := s.banSet().BannedIP(src.addr, s.clock()); banned {
		s.rejectBanned(w, r, src, rec, "")
		return publishRequest{}, false
	}
	return publishRequest{src: src, claimID: claimID, mintOnly: mintOnly, isCamera: isCamera}, true
}

// gateCameraPublish is the camera gate (camera.go): the ticket, then its
// nonce on the room's home. The capacity check runs first so a full relay
// does not spend the nonce. It runs after the IP ban gate, which applies as
// on any publish. ok false means it answered.
func (s *Server) gateCameraPublish(w http.ResponseWriter, r *http.Request, src requestSource) (*roomsrv.CameraTicket, bool) {
	if err := s.registry.CheckPublishNew(); err != nil {
		s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
		s.log.Warn("camera publish rejected", "remote", src.remote, "origin", r.Header.Get("Origin"), "err", err)
		w.WriteHeader(http.StatusTooManyRequests)
		return nil, false
	}
	t, status, err := s.admitCameraPublish(r.Context(), r.URL.Query())
	if status != 0 {
		outcome := metrics.OutcomeUnauthorized
		if status == http.StatusServiceUnavailable {
			outcome = metrics.OutcomeError
		}
		s.metrics.Connection("publish", outcome)
		// The ticket is never logged; the room only by its key.
		s.log.Warn("camera publish rejected", "remote", src.remote, "origin", r.Header.Get("Origin"),
			"room_key", s.broadcastKey(t.Code), "status", status, "err", err)
		w.WriteHeader(status)
		return nil, false
	}
	return &t, true
}

// claimPublish is the claim path, CONNECT /publish/{id}: the claim's own
// gates, the publisher slot, the upgrade and, when another session held the
// slot, the takeover that deposes it. ok false means it answered and holds
// nothing.
func (s *Server) claimPublish(w http.ResponseWriter, r *http.Request, src requestSource, claimID string) (publishSlot, bool) {
	normID, ok := s.authoriseClaim(w, r, src, claimID)
	if !ok {
		return publishSlot{}, false
	}
	id, pub, ok := s.reserveClaim(w, r, src, normID)
	if !ok {
		return publishSlot{}, false
	}

	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		if pub != nil {
			pub.Close() // Release on upgrade failure
		}
		s.metrics.Connection("publish", metrics.OutcomeUpgradeFailed)
		s.log.Warn("publish upgrade failed", "err", err)
		// Upgrade writes no status on failure — without an explicit one
		// the client would see an implicit 200 and believe it connected.
		w.WriteHeader(http.StatusForbidden)
		return publishSlot{}, false
	}
	s.postUpgradePublishHook(normID)

	if pub == nil {
		// Another session holds the slot: depose it now that this session
		// is real, and once the origin Lease is its own.
		if id, pub, ok = s.takeOverClaim(r, src, sess, normID); !ok {
			return publishSlot{}, false
		}
	}
	return publishSlot{id: id, pub: pub, sess: sess}, true
}

// authoriseClaim runs the claim path's gates, in this order: the ID's shape,
// the ID ban, the R17 resume token, and the refusals of IDs no token may
// resume (a camera's, a PoP's reservation). It returns the normalized ID;
// ok false means it answered.
//
// Every /publish/{id} — a graced hub or an ID this pod has never seen —
// requires the resume token minted at first publish. The token prevents
// graced-ID hijack; reserveClaim's unknown-ID create makes broadcasts
// survive relay restarts.
func (s *Server) authoriseClaim(w http.ResponseWriter, r *http.Request, src requestSource, claimID string) (string, bool) {
	normID, err := broadcastid.Normalize(claimID)
	if err != nil {
		s.metrics.Connection("publish", metrics.OutcomeNotFound)
		s.log.Warn("publish claim rejected: invalid broadcast ID",
			"remote", src.remote, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusNotFound)
		return "", false
	}
	// The ID ban check must precede resume.verify: the token is
	// HMAC(key, broadcastID), so a killed broadcaster still holds a valid
	// one and could otherwise resurrect the broadcast on any pod.
	if rec, banned := s.banSet().BannedID(normID, s.clock()); banned {
		s.rejectBanned(w, r, src, rec, normID)
		return "", false
	}
	if !s.resume.verify(normID, r.URL.Query().Get("resume")) {
		// The token value itself is never logged.
		s.metrics.Connection("publish", metrics.OutcomeUnauthorized)
		s.log.Warn("publish claim rejected: invalid or missing resume token",
			"id", normID, "remote", src.remote, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusForbidden)
		return "", false
	}
	// R89 (docs/93 D6): a camera never reconnects on its resume token.
	// Its owner starts a new one through the room; anyone else holding
	// the token has no business with it.
	if s.isCameraBroadcast(normID) {
		s.metrics.Connection("publish", metrics.OutcomeUnauthorized)
		s.log.Warn("publish claim rejected: a camera is not resumable",
			"broadcast_key", s.broadcastKey(normID), "remote", src.remote, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusForbidden)
		return "", false
	}
	// R74 (docs/76 item 14): a PoP's broadcast is claimable only by that
	// PoP's uplink leg, never by a resume token. Refused here, from the
	// lease cache, before reserveClaim's come-home can stop an edge pull
	// that serves the PoP broadcast's viewers; the claims refuse the same
	// way when the cache has not seen the reservation yet.
	if reservedInCache(s.clusterCoord(), normID) {
		s.rejectReservedResume(w, r, normID)
		return "", false
	}
	return normID, true
}

// reserveClaim takes an authorised claim's publisher slot and, in cluster
// mode, its origin Lease. pub nil with ok true means another session holds
// the slot: the caller takes it over once its own upgrade has succeeded.
// ok false means it answered and holds nothing.
func (s *Server) reserveClaim(w http.ResponseWriter, r *http.Request, src requestSource, normID string) (string, *hub.Publisher, bool) {
	// Come-home: if this pod is edge for the ID, its upstream pull holds
	// the hub's publisher slot — stop it (and wait) so the claim below
	// succeeds. The hub and its viewers survive.
	if edges := s.edgeManager(); edges != nil {
		edges.StopEdge(normID)
	}

	// ErrPublisherActive is not a rejection: the holder may be this
	// broadcaster's silently-dead previous session, indistinguishable from
	// a live one until the idle timeout, and rejecting would push the
	// client into a mint fallback that orphans every viewer. The verified
	// token proves ownership, so newest publisher wins — but only after a
	// successful upgrade, so a malformed request can't depose a healthy one.
	id, pub, err := s.registry.ResumePublish(normID)
	if err != nil && !errors.Is(err, hub.ErrPublisherActive) {
		s.log.Warn("publish claim rejected",
			"id", normID, "remote", src.remote, "origin", r.Header.Get("Origin"), "err", err)
		if errors.Is(err, hub.ErrMaxBroadcasts) {
			s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
			// The edge hub this claim would have made an origin keeps its
			// viewers, so give it back the pull stopped above.
			s.resumePull(normID)
			w.WriteHeader(http.StatusTooManyRequests)
			return "", nil, false
		}
		s.metrics.Connection("publish", metrics.OutcomeError)
		w.WriteHeader(http.StatusBadRequest)
		return "", nil, false
	}

	// Cluster mode: the verified token force-takes the origin Lease, even
	// from a live holder (re-home; the old origin demotes). The hub claim
	// is released on failure so no zombie slot survives a lost race. On
	// the takeover path (pub == nil) this is deferred to takeOverClaim,
	// after the upgrade and before the incumbent is deposed.
	if coord := s.clusterCoord(); pub != nil && coord != nil {
		if _, err := coord.Claim(r.Context(), id, true); err != nil {
			pub.Close()
			if isReserved(err) {
				// Not ours to resume: drop the hub the attempt made (a
				// no-op when one has viewers, e.g. an edge hub).
				s.registry.EndBroadcast(id)
				s.rejectReservedResume(w, r, id)
				return "", nil, false
			}
			if errors.Is(err, cluster.ErrCamera) {
				// The same refusal as authoriseClaim's from the cache,
				// decided on the Lease when the cache had not seen the
				// mark (D6).
				s.registry.EndBroadcast(id)
				s.metrics.Connection("publish", metrics.OutcomeUnauthorized)
				s.log.Warn("publish claim rejected: a camera is not resumable",
					"broadcast_key", s.broadcastKey(id), "remote", src.remote, "origin", r.Header.Get("Origin"))
				w.WriteHeader(http.StatusForbidden)
				return "", nil, false
			}
			s.metrics.Connection("publish", metrics.OutcomeError)
			s.log.Warn("origin lease claim failed", "id", id, "err", err)
			w.WriteHeader(http.StatusServiceUnavailable)
			return "", nil, false
		}
	}
	return id, pub, true
}

// takeOverClaim deposes the session holding normID's slot, for an upgraded
// claim whose token reserveClaim verified. In cluster mode the origin Lease
// is force-taken first: a refused claim closes sess and leaves the incumbent
// publishing, never a broadcast whose publisher was deposed for nothing. ok
// false means sess was closed and nothing is held.
func (s *Server) takeOverClaim(r *http.Request, src requestSource, sess *webtransport.Session, normID string) (string, *hub.Publisher, bool) {
	coord := s.clusterCoord()
	if coord != nil && !s.claimTakeoverLease(r, src, sess, coord, normID) {
		return "", nil, false
	}
	id, pub, err := s.registry.TakeOverPublish(normID)
	if err != nil {
		if coord != nil {
			// The Lease just claimed is for a hub that is gone, and a
			// Lease's lifetime follows its hub's: end it here, or nothing
			// will.
			s.deleteTakeoverLease(r, coord, normID)
		}
		// "Not found" is usually a GC since the claim attempt, but a ban in
		// this window also removes the hub, and must not be reported as an
		// ended broadcast. This only picks the truthful report; the re-check
		// in attachPublisher is what closes the window.
		if rec, banned := s.bannedPublisher(normID, src.addr); banned {
			s.metrics.Connection("publish", metrics.OutcomeBanned)
			s.log.Warn("publish closed: banned during the upgrade",
				"broadcast_key", s.broadcastKey(normID), "remote", src.remote,
				"target_type", string(rec.Target.Type))
			closeWithNotice(sess, wire.CloseCodeTerminatedByOperator, terminationReason)
			return "", nil, false
		}
		// The broadcast was GC'd between the claim attempt and the
		// takeover.
		s.metrics.Connection("publish", metrics.OutcomeNotFound)
		s.log.Warn("publish takeover failed", "id", normID, "err", err)
		closeWithNotice(sess, wire.CloseCodeBroadcastEnded, "broadcast ended")
		return "", nil, false
	}
	return id, pub, true
}

// claimTakeoverLease force-takes normID's origin Lease for a takeover,
// before the incumbent is deposed. False means sess was closed: 409 for a
// PoP's reservation, 403 for a camera, 503 for any other failure.
func (s *Server) claimTakeoverLease(r *http.Request, src requestSource, sess *webtransport.Session, coord ClusterCoordinator, normID string) bool {
	_, cerr := coord.Claim(r.Context(), normID, true)
	if cerr == nil {
		return true
	}
	if isReserved(cerr) {
		s.metrics.Connection("publish", metrics.OutcomeConflict)
		s.log.Warn("publish takeover refused: broadcast is reserved for a PoP",
			"broadcast_key", s.broadcastKey(normID), "remote", src.remote)
		sess.CloseWithError(webtransport.SessionErrorCode(http.StatusConflict), "broadcast is reserved for a PoP relay")
		return false
	}
	if errors.Is(cerr, cluster.ErrCamera) {
		s.metrics.Connection("publish", metrics.OutcomeUnauthorized)
		s.log.Warn("publish takeover refused: a camera is not resumable",
			"broadcast_key", s.broadcastKey(normID), "remote", src.remote)
		sess.CloseWithError(webtransport.SessionErrorCode(http.StatusForbidden), "a camera is not resumable")
		return false
	}
	s.metrics.Connection("publish", metrics.OutcomeError)
	s.log.Warn("origin lease claim failed", "id", normID, "err", cerr)
	sess.CloseWithError(webtransport.SessionErrorCode(http.StatusServiceUnavailable), "failed to claim origin lease")
	return false
}

// deleteTakeoverLease ends the Lease claimTakeoverLease took for a hub that
// has since gone, as the hub's own expiry would have (OnBroadcastExpired).
// Detached from the request: a client that hangs up must not leak it.
func (s *Server) deleteTakeoverLease(r *http.Request, coord ClusterCoordinator, normID string) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	if err := coord.Delete(ctx, normID); err != nil {
		s.log.Warn("lease delete failed after a failed takeover",
			"broadcast_key", s.broadcastKey(normID), "err", err)
	}
}

// mintPublish is the mint path, CONNECT /publish: it upgrades first, then
// mints an ID (a camera's, with a ticket), creates its origin Lease in
// cluster mode and runs the mint gate. ok false means it answered (a status
// before the upgrade, a close after it) and holds nothing.
func (s *Server) mintPublish(w http.ResponseWriter, r *http.Request, src requestSource, camera *roomsrv.CameraTicket) (publishSlot, bool) {
	// Reject at-capacity pre-upgrade so the browser sees a clean 429;
	// StartPublish re-checks authoritatively after the upgrade.
	if err := s.registry.CheckPublishNew(); err != nil {
		s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
		s.log.Warn("publish mint rejected",
			"remote", src.remote, "origin", r.Header.Get("Origin"), "err", err)
		w.WriteHeader(http.StatusTooManyRequests)
		return publishSlot{}, false
	}

	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection("publish", metrics.OutcomeUpgradeFailed)
		s.log.Warn("publish upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden) // never an implicit 200
		return publishSlot{}, false
	}
	// No ID exists yet on this path — which is precisely the shape the
	// hook is here to reproduce.
	s.postUpgradePublishHook("")

	cameraRoom := ""
	if camera != nil {
		cameraRoom = camera.Code
	}
	id, pub, err := s.startMint(cameraRoom)
	if err != nil {
		s.log.Warn("failed to start publish session after upgrade", "err", err)
		if errors.Is(err, hub.ErrMaxBroadcasts) {
			s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
			sess.CloseWithError(429, "max concurrent broadcasts reached")
		} else {
			s.metrics.Connection("publish", metrics.OutcomeError)
			sess.CloseWithError(500, "failed to start publish session")
		}
		return publishSlot{}, false
	}

	// Cluster mode: create the fresh ID's origin Lease — where the
	// cluster-wide MaxBroadcasts binds (the registry limit is per-pod). On
	// rejection the hub goes into grace and is GC'd; nobody knows the ID.
	var ok bool
	if id, pub, ok = s.claimMint(r.Context(), sess, id, pub, cameraRoom, s.log); !ok {
		return publishSlot{}, false
	}
	if !s.gateMint(r.Context(), sess, id, pub, s.log) {
		return publishSlot{}, false
	}
	return publishSlot{id: id, pub: pub, sess: sess}, true
}

// servePublisher owns an upgraded session holding a publisher slot until
// the session ends: whichever phase ends it, the deferred calls release the
// slot, untrack the session and the publisher and settle a camera.
func (s *Server) servePublisher(r *http.Request, req publishRequest, camera *roomsrv.CameraTicket, slot publishSlot) {
	id, pub, sess := slot.id, slot.pub, slot.sess
	defer pub.Close()
	defer s.trackSession(sess)()
	defer s.trackPublisher(id, sess, req.src.addr)()
	if camera != nil {
		// From here the home can confirm or end this camera, and the pod
		// ends it by itself if it is never attached (camera.go).
		defer s.cameraPublisherReturned(s.trackCameraPublish(*camera, id, pub, sess))
	}
	if !s.attachPublisher(r, req.src, slot) {
		return
	}
	log, carriers := s.startPublisherSession(r, req, camera != nil, slot)
	s.runPublisher(r, sess, pub, carriers, log)
}

// attachPublisher makes a tracked publisher session the slot's live one:
// the ban re-check, the observers, the bind, and the announce and resume
// token. False means sess was closed; servePublisher's defers release the
// rest.
func (s *Server) attachPublisher(r *http.Request, src requestSource, slot publishSlot) bool {
	id, pub, sess := slot.id, slot.pub, slot.sess
	// Close the ban TOCTOU window: until trackPublisher this session was
	// invisible to HandleBanAdded, so a ban landing since the pre-upgrade
	// gate killed nothing (and the file source never re-fires). A source
	// closes the gate before actuating (moderationsrc.Sink.apply) and this
	// read follows trackPublisher, so either that kill saw this session or
	// this check sees that ban.
	if rec, banned := s.bannedPublisher(id, src.addr); banned {
		s.metrics.Connection("publish", metrics.OutcomeBanned)
		s.log.Warn("publish closed: banned during the upgrade",
			"broadcast_key", s.broadcastKey(id), "remote", src.remote,
			"target_type", string(rec.Target.Type))
		s.log.Debug("publish ban detail", "id", id, "remote", src.remote,
			"target_type", string(rec.Target.Type), "target", rec.Target.Value,
			"ban_reason", rec.Reason, "created_by", rec.CreatedBy)
		closeWithNotice(sess, wire.CloseCodeTerminatedByOperator, terminationReason)
		return false
	}
	s.publisherLive(r, id, pub)

	// Bind the session so a later token-bearing claim can depose it. False
	// means a takeover already won since the pre-upgrade claim.
	if !pub.BindConn(&webtransportSessionAdapter{Session: sess, closeNotice: true}) {
		s.metrics.Connection("publish", metrics.OutcomeConflict)
		s.log.Info("publisher superseded during setup", "broadcast_id", id)
		closeWithNotice(sess, wire.CloseCodePublisherSuperseded, "superseded by a new publisher session")
		return false
	}

	// Bind the relay→publisher push channel for the live viewer count.
	// SendDatagram is goroutine-safe; a failed push is repaired by the
	// keepalive.
	pub.BindSend(func(b []byte) { _ = sess.SendDatagram(b) })

	return s.sendPublishCredentials(sess, id)
}

// sendPublishCredentials tells the publisher its broadcast ID and resume
// token. False means sess was closed with 500.
//
// BroadcastAnnounce and ResumeToken ride separate uni streams so a client
// that parses one stream strictly as the announce still works. Arrival
// order is not guaranteed (docs/gotchas.md), so clients dispatch server uni
// streams by wire type.
func (s *Server) sendPublishCredentials(sess *webtransport.Session, id string) bool {
	announceBytes, err := wire.AppendBroadcastAnnounce(nil, id)
	if err != nil {
		s.metrics.Connection("publish", metrics.OutcomeError)
		s.log.Warn("failed to build broadcast announce bytes", "err", err)
		sess.CloseWithError(500, "failed to build announce")
		return false
	}
	if err := sendUniMessage(sess, announceBytes); err != nil {
		s.metrics.Connection("publish", metrics.OutcomeError)
		s.log.Warn("failed to send broadcast announce", "err", err)
		sess.CloseWithError(500, "failed to send announce")
		return false
	}
	// The token is what lets this publisher claim the ID again on any pod
	// (auto-resume, relay restarts). Deterministic per ID, so re-minting on
	// reclaim hands back the same token. Never logged.
	tokenBytes, err := wire.AppendResumeToken(nil, s.resume.mint(id))
	if err != nil {
		s.metrics.Connection("publish", metrics.OutcomeError)
		s.log.Warn("failed to build resume token message", "err", err)
		sess.CloseWithError(500, "failed to build resume token")
		return false
	}
	if err := sendUniMessage(sess, tokenBytes); err != nil {
		s.metrics.Connection("publish", metrics.OutcomeError)
		s.log.Warn("failed to send resume token", "err", err)
		sess.CloseWithError(500, "failed to send resume token")
		return false
	}
	return true
}

// startPublisherSession counts an attached publisher as accepted and sends
// it the best-effort setup: capabilities, session notices, telemetry and
// the screening notice. None of these can fail the session. It returns the
// session's logger and whether the publisher may open uplink carriers.
func (s *Server) startPublisherSession(r *http.Request, req publishRequest, isCamera bool, slot publishSlot) (*slog.Logger, bool) {
	id, pub, sess := slot.id, slot.pub, slot.sess
	s.metrics.Connection("publish", metrics.OutcomeAccepted)
	// The mint path starts a broadcast; every claim of an existing ID
	// continues one.
	startKind := metrics.BroadcastResumed
	if req.claimID == "" {
		startKind = metrics.BroadcastNew
	}
	client := clientinfo.FromQuery(r.URL.Query())
	s.metrics.BroadcastStarted(startKind, client)
	pub.SetClient(client)
	log := s.log.With("remote", req.src.remote, "route", "publish", "broadcast_id", id)
	if req.src.proxied {
		log = log.With("proxy", sess.RemoteAddr())
	}

	// Tell the producer whether to emit parity and at what level, and
	// whether it may open uplink carriers. Best-effort: without it the
	// producer emits no parity and sends its deltas as datagrams.
	// A camera sends datagrams and keyframe streams only (docs/93 §5.3):
	// carriers are neither advertised to it nor read from it.
	carriers := s.cfg.UplinkCarriers && !isCamera
	s.sendCapabilities(sess, log, true, carriers)
	s.sendPublishSessionNotices(sess, r, req.src, id)

	// Telemetry identity, also recorded on the hub so /statusz's
	// publisherSessionId joins the broadcaster's reports. Sent last: a
	// telemetry failure must never abort setup.
	// On a PoP the identity comes from home (docs/78 D5), late if need be.
	// The endpoint record — where the telemetry goes — composes with the
	// hello and is never sent on /internal/subscribe.
	s.sendSessionTelemetry(sess.Context(), sess, id, wire.TelemetryRoleBroadcaster, pub.SetTelemetrySession, log)
	// R40's screening notice (docs/71 D13): the broadcaster is told on the
	// session it always opens. Off its own goroutine like the /echo send —
	// the datagram loop below must not wait on a client's uni credit.
	if s.cfg.ScreeningNotice {
		go s.sendRelayIdentity(sess, log)
	}

	log.Info("publisher session started")
	return log, carriers
}

// runPublisher feeds a started publisher's keyframe streams and datagrams
// to the hub until the session ends.
func (s *Server) runPublisher(r *http.Request, sess *webtransport.Session, pub *hub.Publisher, carriers bool, log *slog.Logger) {
	// Keyframes arrive on publisher-initiated uni streams, concurrently with
	// the datagram loop; the goroutine shares the request context and exits
	// with the session.
	go s.acceptKeyframeStreams(r.Context(), sess, pub, carriers, log)

	tsLimiter := newTimeSyncLimiter()
	for {
		if hook := s.testHookPublishDatagramLoop.Load(); hook != nil {
			(*hook)()
		}
		dgram, err := sess.ReceiveDatagram(r.Context())
		if err != nil {
			if publisherStopped(sess) {
				// The broadcaster pressed Stop (docs/79 D2): end the
				// broadcast now rather than hold it through the grace.
				log.Info("publisher session ended", "reason", "broadcaster stopped",
					"broadcast_ended", pub.Stop())
				return
			}
			log.Info("publisher session ended", "reason", sessionEndReason(r.Context(), err))
			return
		}
		// Any datagram at all is the page's loop running — the stall clock
		// is stamped here, before the TimeSync answer, because those pings
		// never reach the hub.
		pub.NoteSeen()
		// TimeSync is a transport-level concern (the reply needs this session
		// and the relay clock); everything else is the hub's.
		if maybeAnswerTimeSync(sess, dgram, tsLimiter) {
			continue
		}
		pub.HandleDatagram(dgram)
	}
}

// sendRelayCapabilities tells a client which optional features this fleet
// supports (docs/34 §4.4). Best-effort: without it a client emits and
// requests no parity. Nothing is sent when there is nothing to advertise.
// Growth is new bits in the flags word, never new bytes: both producer
// mirrors parse it strictly by size. CapUplinkCarriers is a publisher's
// business only (docs/75 D2), so a subscriber's message is unchanged by it;
// CapKeyframeCarriers rides beside it and nowhere else (docs/88 D2).
func (s *Server) sendRelayCapabilities(sess *webtransport.Session, log *slog.Logger, publish bool) {
	s.sendCapabilities(sess, log, publish, publish && s.cfg.UplinkCarriers)
}

// sendCapabilities is sendRelayCapabilities with the carrier bits decided by
// the caller: a room camera's publisher is told of none (docs/93 §5.3).
func (s *Server) sendCapabilities(sess *webtransport.Session, log *slog.Logger, publish, carriers bool) {
	caps := wire.RelayCapabilities{}
	if s.cfg.ParityDefault > 0 {
		caps.Flags |= wire.CapParityChunks
		caps.ParityLevel = uint8(s.cfg.ParityDefault)
	}
	if s.cfg.StripedDelivery {
		caps.Flags |= wire.CapStripedDelivery
		// A viewer's business only, like the bit above (docs/91 D8).
		if s.cfg.StripedDVR && !publish {
			caps.Flags |= wire.CapStripedDVR
		}
	}
	if carriers {
		caps.Flags |= wire.CapUplinkCarriers | wire.CapKeyframeCarriers
	}
	if caps.Flags == 0 {
		return
	}
	msg, err := wire.AppendRelayCapabilities(nil, caps)
	if err != nil {
		log.Warn("relay capabilities encode failed", "err", err)
		return
	}
	if err := sendUniMessage(sess, msg); err != nil {
		log.Warn("relay capabilities send failed", "err", err)
	}
}

// sendUniMessage writes one complete wire message on a fresh server-initiated
// unidirectional stream and closes it.
func sendUniMessage(sess *webtransport.Session, msg []byte) error {
	stream, err := sess.OpenUniStream()
	if err != nil {
		return err
	}
	if _, err := stream.Write(msg); err != nil {
		stream.CancelWrite(0)
		return err
	}
	return stream.Close()
}

// TimeSync (docs/15): the relay answers client pings inline with its
// monotonic clock, giving each client an offset + RTT sample. The reply never
// rides the video queue — a delayed reply is a corrupted measurement.

// processStart anchors the relay's monotonic reference clock. Monotonic on
// purpose: an NTP step on the server must not jump every client's offset.
var processStart = time.Now()

func relayNowUs() uint64 {
	return uint64(time.Since(processStart).Microseconds())
}

// Replies are answered at most at this rate per session (clients ping every
// ~2s; more is a bug or abuse). Excess pings are dropped.
const (
	timeSyncReplyRate  = 5.0 // replies per second
	timeSyncReplyBurst = 5.0
)

// timeSyncLimiter is a tiny per-session token bucket (single-goroutine use:
// each session's read loop owns one).
type timeSyncLimiter struct {
	tokens float64
	last   time.Time
}

func newTimeSyncLimiter() *timeSyncLimiter {
	return &timeSyncLimiter{tokens: timeSyncReplyBurst, last: time.Now()}
}

func (l *timeSyncLimiter) allow() bool {
	now := time.Now()
	l.tokens += now.Sub(l.last).Seconds() * timeSyncReplyRate
	l.last = now
	if l.tokens > timeSyncReplyBurst {
		l.tokens = timeSyncReplyBurst
	}
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}

// maybeAnswerTimeSync answers a TimeSync ping inline and reports whether the
// datagram was one (handled or dropped — either way the caller is done with
// it). Malformed pings and reply errors are ignored: the next ping retries.
func maybeAnswerTimeSync(sess *webtransport.Session, dgram []byte, lim *timeSyncLimiter) bool {
	if len(dgram) != wire.TimeSyncSize || dgram[1] != wire.TypeTimeSync {
		return false
	}
	clientUs, _, err := wire.ParseTimeSync(dgram)
	if err != nil || !lim.allow() {
		return true
	}
	_ = sess.SendDatagram(wire.AppendTimeSync(nil, clientUs, relayNowUs()))
	return true
}

// maxConcurrentKeyframeStreams bounds concurrent keyframe ingests. Normal
// operation needs ~1; the cap stops a hostile publisher opening unbounded
// streams.
const maxConcurrentKeyframeStreams = 4

// acceptKeyframeStreams reads the publisher's uni streams and hands each to
// the hub: keyframe streams for ingestion + fan-out and, with
// -uplink-carriers on, R73 uplink carriers and R84 keyframe carriers to the
// carrier readers. It returns
// when the session's context is cancelled (AcceptUniStream errors). Any
// stream whose ingest fails is reset; records a carrier delivered before
// its error were forwarded.
func (s *Server) acceptKeyframeStreams(ctx context.Context, sess *webtransport.Session, pub *hub.Publisher, carriers bool, log *slog.Logger) {
	sem := make(chan struct{}, maxConcurrentKeyframeStreams)
	for {
		stream, err := sess.AcceptUniStream(ctx)
		if err != nil {
			return
		}
		select {
		case sem <- struct{}{}:
		default:
			// Too many concurrent keyframe streams: reset this one rather than
			// blocking the accept loop or growing goroutines without bound.
			stream.CancelRead(0)
			log.Warn("keyframe stream rejected: too many concurrent")
			continue
		}
		go func(st *webtransport.ReceiveStream) {
			reset := func() { st.CancelRead(0) }
			if carriers {
				// The edge pump's classification (edge_streams.go), so a
				// publisher and a PoP's downlink read streams one way: the
				// prologue (docs/75 D2) tells a carrier, which gives its slot
				// back, from a keyframe stream, replayed byte for byte. A
				// publisher may also open R84 keyframe carriers (docs/88 D2).
				classifyUniStream(st, reset, sem, pub, true, log)
				return
			}
			// Carriers off: nothing is peeked, every stream is a keyframe
			// stream (a carrier fails the keyframe reader and is reset).
			defer func() { <-sem }()
			if err := pub.IngestKeyframeStream(st); err != nil {
				reset()
				log.Debug("keyframe stream ingest failed", "err", err)
			}
		}(stream)
	}
}

// subscribeRequest is what negotiateSubscribe read from a subscribe's
// parameters, before anything was looked up.
type subscribeRequest struct {
	id       string
	reliable bool
	mode     wire.DeliveryMode
	bufferMs int
	// ownerParam is ?owner= as given; attachSubscriber uses it only when
	// it is a valid owner token.
	ownerParam  string
	stripeLeg   hub.StripeLeg
	isStripeLeg bool
	// parityRequested and parityServed are the ?parity= negotiation.
	parityRequested, parityServed int
}

// handleSubscribe upgrades the session and registers it with the hub.
// ID-less requests or non-existent broadcast IDs return 404 pre-upgrade.
// A viewer refused for capacity is upgraded and closed with 4018/4019
// (subscribeFullCode); a stripe leg's capacity refusal stays a 429.
//
// The phases run in this order. A phase that refuses has answered the
// request (a status before the upgrade, a close after it); the handler then
// just returns, and its defers release what it acquired.
//
//	negotiateSubscribe       drain, rate limit, ID, delivery, stripe, parity
//	locateSubscribeBroadcast the hub: local, an edge pull, or a PoP's
//	refuseSubscribe          maps a failed lookup to a status or a close
//	gateCameraViewer         a camera's view ticket and the IP ban
//	(upgrade)                then the camera re-check and the test hook
//	attachSubscriber         the hub subscription, by delivery mode
//	refuseAttachedSubscriber maps a failed subscription to a close
//	runStripeLeg/serveViewer until the session ends
func (s *Server) handleSubscribe(w http.ResponseWriter, r *http.Request) {
	req, ok := s.negotiateSubscribe(w, r)
	if !ok {
		return
	}

	// A miss on an R74 PoP reservation asks the PoP for the broadcast only
	// once this session is on the waiting hub (demand.fire, below).
	demandCtx, demand := withDeferredDemand(withDemandRequest(r))
	if err := s.locateSubscribeBroadcast(r, req.id, demandCtx); err != nil {
		s.refuseSubscribe(w, r, req, err)
		return
	}

	cameraView, ok := s.gateCameraViewer(w, r, req.id)
	if !ok {
		return
	}

	sess, ok := s.upgrade(w, r, "subscribe", "subscribe", http.StatusForbidden)
	if !ok {
		return
	}
	defer s.trackSession(sess)()
	if cameraView != nil {
		// Findable before the re-check, so a revocation landing since the
		// gate either sees this session or is seen by the check (the ban
		// gate's TOCTOU rule).
		defer s.trackCameraViewer(cameraView, sess)()
		if !s.recheckCameraViewer(sess, cameraView) {
			return
		}
	}

	if hook := s.testHookPostUpgradeSubscribe.Load(); hook != nil {
		(*hook)(req.id)
	}

	sub, err := s.attachSubscriber(r, req, sess)
	if err != nil {
		s.refuseAttachedSubscriber(sess, req, cameraView != nil, err)
		return
	}
	defer sub.Close()
	demand.fire(s, demandCtx)

	s.metrics.Connection("subscribe", metrics.OutcomeAccepted)
	log := s.subscriberLog(sess, req)
	if req.isStripeLeg {
		s.runStripeLeg(r, sess, sub, req.stripeLeg, log)
		return
	}
	s.serveViewer(r, sess, req, sub, log)
}

// negotiateSubscribe runs the gates every subscribe passes before a lookup
// — the drain, the per-IP rate limit, the ID — and reads the delivery,
// stripe and parity parameters. ok false means it answered.
func (s *Server) negotiateSubscribe(w http.ResponseWriter, r *http.Request) (subscribeRequest, bool) {
	if s.rejectedDraining(w, "subscribe") {
		return subscribeRequest{}, false
	}
	if s.rateLimited(r) {
		w.WriteHeader(http.StatusTooManyRequests)
		return subscribeRequest{}, false
	}

	id := r.PathValue("id")
	if id == "" {
		s.metrics.Connection("subscribe", metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return subscribeRequest{}, false
	}
	q := r.URL.Query()

	// ?delivery=reliable opts into carrier delivery (a query param: the
	// WebTransport JS API can't set headers); ?buffer=<ms> additionally opts
	// into DVR delivery (docs/26) from the ring at this subscriber's own
	// cursor — the viewer's guaranteed minimum playout offset. A mode change
	// is a reconnect, and no value rejects: unusable ones degrade to a
	// working mode (except on a leg, below).
	reliable := q.Get("delivery") == "reliable"
	mode, bufferMs := hub.NegotiateDelivery(reliable, q.Get("buffer"), s.cfg.DVRWindow)

	// ?stripe=N&leg=j (docs/35 §5.3) marks a stripe leg. Validated strictly
	// pre-upgrade, unlike every other parameter: a mis-striped leg can't
	// degrade to anything useful (a wrong share manufactures holes), so
	// rejection is graceful — the viewer stays unstriped. Plain reliable
	// legs are rejected too, and DVR legs unless this relay stripes DVR
	// (docs/91 D8). ?owner= ties a viewer's sessions together: required on
	// legs (an unowned leg is an unreapable orphan); invalid elsewhere it
	// just means an unowned session.
	ownerParam := q.Get("owner")
	stripeLeg, isStripeLeg, stripeErr := hub.NegotiateStripe(
		q.Get("stripe"), q.Get("leg"), ownerParam,
		s.cfg.StripedDelivery, reliable || q.Get("buffer") != "",
		hub.StripeDVRDial{Enabled: s.cfg.StripedDVR, Mode: mode, BufferMs: bufferMs})
	if stripeErr != nil {
		s.log.Warn("stripe leg rejected pre-upgrade",
			"id", id, "remote", r.RemoteAddr, "err", stripeErr)
		s.metrics.Connection("subscribe", metrics.OutcomeError)
		w.WriteHeader(http.StatusBadRequest)
		return subscribeRequest{}, false
	}

	// ?parity=0|1|2 opts a viewer down from the fleet default, in every
	// delivery mode: carrier retransmission repairs this leg, but a chunk the
	// broadcaster's uplink lost reaches no viewer except through parity
	// (docs/75 D11).
	parityRequested, parityServed := hub.NegotiateParity(q.Get("parity"), s.cfg.ParityDefault)

	return subscribeRequest{
		id: id, reliable: reliable, mode: mode, bufferMs: bufferMs,
		ownerParam: ownerParam, stripeLeg: stripeLeg, isStripeLeg: isStripeLeg,
		parityRequested: parityRequested, parityServed: parityServed,
	}, true
}

// locateSubscribeBroadcast checks the broadcast can be subscribed here: at
// home (locateHomeBroadcast), else over a linked PoP's downlink to it.
// demandCtx defers a PoP's demand to the handler's fire.
func (s *Server) locateSubscribeBroadcast(r *http.Request, id string, demandCtx context.Context) error {
	err := s.locateHomeBroadcast(demandCtx, id)
	if errors.Is(err, hub.ErrNotFound) && s.edgeManager() == nil {
		// A linked R74 PoP relay: a local miss may be a home broadcast,
		// pulled over the downlink (docs/76 item 23). Home's 404 is ours.
		if popErr := s.ensurePopDownlink(r.Context(), id); popErr == nil {
			err = s.registry.CheckSubscribe(id)
		} else if errors.Is(popErr, ErrPopDownlinkFull) {
			err = popErr
		}
	}
	return err
}

// locateHomeBroadcast is the lookup /subscribe and /pop/subscribe share. On a
// local miss it tries the cluster's edge pull, or a single-pod home's PoP
// reservation (docs/76 item 17); one that produced the hub is followed by a
// re-check.
func (s *Server) locateHomeBroadcast(demandCtx context.Context, id string) error {
	err := s.registry.CheckSubscribe(id)
	if !errors.Is(err, hub.ErrNotFound) {
		return err
	}
	if edges := s.edgeManager(); edges != nil {
		// Its origin may be another pod: demand-create the edge pull (it
		// creates the local hub on attach).
		if edges.EnsureEdge(demandCtx, id) != nil {
			return err
		}
	} else if !s.popWaitSinglePod(demandCtx, id) {
		return err
	}
	return s.registry.CheckSubscribe(id)
}

// refuseSubscribe answers a subscribe locateSubscribeBroadcast refused: 404
// for a missing broadcast (in-band 4014 for a camera that just ended), the
// capacity close codes (subscribeFullCode; 429 for a stripe leg), and 400
// for anything else.
func (s *Server) refuseSubscribe(w http.ResponseWriter, r *http.Request, req subscribeRequest, err error) {
	s.log.Warn("subscribe rejected pre-upgrade",
		"id", req.id, "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"), "err", err)
	if errors.Is(err, hub.ErrNotFound) {
		s.metrics.Connection("subscribe", metrics.OutcomeNotFound)
		// R89 (docs/93 §5.2 step 5): a camera dialled with a view ticket
		// this pod would admit has just ended. Say so with 4014, in-band,
		// rather than a 404 a browser cannot read.
		if !req.isStripeLeg && s.cameraGoneForTicket(r.URL.Query()) {
			if sess, uerr := s.wt.Upgrade(w, r); uerr == nil {
				defer s.trackSession(sess)()
				closeWithNotice(sess, cameraViewerEndCode, cameraEndedReason)
			} else {
				w.WriteHeader(http.StatusForbidden)
			}
			return
		}
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if code, reason, full := subscribeFullCode(err); full {
		s.metrics.Connection("subscribe", metrics.OutcomeLimitRejected)
		if req.isStripeLeg {
			// A leg reads no streams, and a refused leg only leaves the
			// viewer unstriped: the cheap refusal is the right one.
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		s.refuseSubscribeUpgraded(w, r, code, reason)
		return
	}
	s.metrics.Connection("subscribe", metrics.OutcomeError)
	w.WriteHeader(http.StatusBadRequest)
}

// gateCameraViewer admits a viewer of a camera broadcast (nil for any other
// broadcast). R89 (docs/93 D22): a camera is watched only with a view
// ticket of its room. The hub says whether this broadcast is one (set when
// the hub was created, on an origin and on an edge), so a stream's
// subscribe never reaches the check. Refused pre-upgrade with 403, every
// case alike: a browser cannot read the status anyway, and a removed
// participant redialling costs no session. ok false means it answered.
func (s *Server) gateCameraViewer(w http.ResponseWriter, r *http.Request, id string) (*cameraViewer, bool) {
	room, isCamera := s.registry.CameraRoom(id)
	if !isCamera {
		return nil, true
	}
	peer := remoteIP(r.RemoteAddr)
	v, err := s.admitCameraViewer(r.URL.Query(), room)
	if _, banned := s.banSet().BannedIP(peer, s.clock()); banned && err == nil {
		// An IP ban revokes camera viewing from the address (D22).
		err = errors.New("the address is banned")
	}
	if err != nil {
		s.metrics.Connection("subscribe", metrics.OutcomeUnauthorized)
		s.log.Warn("camera subscribe rejected", "broadcast_key", s.broadcastKey(id),
			"remote", r.RemoteAddr, "origin", r.Header.Get("Origin"), "err", err)
		w.WriteHeader(http.StatusForbidden)
		return nil, false
	}
	v.remote = peer
	return v, true
}

// recheckCameraViewer repeats a tracked camera viewer's admission after
// the upgrade. False means sess was closed: with 4014 when the whole room's
// cameras went, 4000 when only this viewer's admission did.
func (s *Server) recheckCameraViewer(sess *webtransport.Session, v *cameraViewer) bool {
	ok, roomWide := s.cameraViewerCheck(v)
	if _, banned := s.banSet().BannedIP(v.remote, s.clock()); banned {
		ok, roomWide = false, false
	}
	if ok {
		return true
	}
	s.metrics.Connection("subscribe", metrics.OutcomeUnauthorized)
	if roomWide {
		closeWithNotice(sess, cameraViewerEndCode, cameraEndedReason)
	} else {
		closeWithNotice(sess, wire.CloseCodeBroadcastEnded, cameraRevokedReason)
	}
	return false
}

// attachSubscriber subscribes an upgraded session to the hub in the
// delivery mode negotiateSubscribe settled on.
func (s *Server) attachSubscriber(r *http.Request, req subscribeRequest, sess *webtransport.Session) (*hub.Subscriber, error) {
	// A stripe leg gets no close notice: the viewer reads no streams on a
	// leg (the relay sends legs none), and a leg's death is handled by the
	// primary's fallback whatever its code.
	adapter := &webtransportSessionAdapter{Session: sess, closeNotice: !req.isStripeLeg, stats: pathStatsFrom(r.Context())}
	owner := ""
	if hub.ValidOwnerToken(req.ownerParam) {
		owner = req.ownerParam
	}
	sub, err := s.subscribeSession(req, adapter, owner)
	if err == nil {
		sub.SetParityRequested(req.parityRequested)
	}
	return sub, err
}

// subscribeSession picks the hub's constructor for the negotiated mode.
func (s *Server) subscribeSession(req subscribeRequest, adapter hub.Conn, owner string) (*hub.Subscriber, error) {
	switch {
	case req.isStripeLeg:
		// A datagram leg is a plain datagram subscriber with a per-leg share
		// filter, a DVR leg a DVR subscriber over its GOP residue (docs/91
		// D3); either way its parity prefix matches the primary's
		// negotiation so the parity share composes unchanged.
		return s.registry.SubscribeStripeLeg(req.id, adapter, req.stripeLeg, req.parityServed)
	case req.mode == wire.DeliveryDVR:
		// The owner lets a DVR primary stripe and reaps its legs with it
		// (docs/91 D7).
		return s.registry.SubscribeDVR(req.id, adapter, req.bufferMs, req.parityServed, owner)
	case req.mode == wire.DeliveryReliable:
		return s.registry.SubscribeReliable(req.id, adapter, req.parityServed)
	default:
		return s.registry.SubscribeParity(req.id, adapter, req.parityServed, owner)
	}
}

// refuseAttachedSubscriber closes an upgraded session attachSubscriber
// refused: 4000 (or a camera viewer's 4014) for a broadcast GC'd since the
// pre-upgrade check, the capacity close codes, and 429 for anything else.
func (s *Server) refuseAttachedSubscriber(sess *webtransport.Session, req subscribeRequest, isCameraViewer bool, err error) {
	s.log.Warn("subscribe rejected after upgrade", "id", req.id, "remote", sess.RemoteAddr(), "err", err)
	if errors.Is(err, hub.ErrNotFound) {
		// The broadcast was GC'd between the pre-upgrade check and now:
		// send the terminal code so the viewer shows "broadcast ended"
		// instead of burning its reconnect budget against a 404.
		s.metrics.Connection("subscribe", metrics.OutcomeNotFound)
		if isCameraViewer {
			// A camera viewer reads 4000 only for its own revocation.
			closeWithNotice(sess, cameraViewerEndCode, cameraEndedReason)
			return
		}
		closeWithNotice(sess, wire.CloseCodeBroadcastEnded, "broadcast ended")
		return
	}
	s.metrics.Connection("subscribe", metrics.OutcomeLimitRejected)
	code, reason, full := subscribeFullCode(err)
	if !full {
		// A leg's ErrStripeRejected: no browser reads a leg's code.
		_ = sess.CloseWithError(webtransport.SessionErrorCode(http.StatusTooManyRequests), err.Error())
		return
	}
	if req.isStripeLeg {
		_ = sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
		return
	}
	closeWithNotice(sess, code, reason)
}

// subscriberLog is an accepted subscriber session's logger.
func (s *Server) subscriberLog(sess *webtransport.Session, req subscribeRequest) *slog.Logger {
	log := s.log.With("remote", sess.RemoteAddr(), "route", "subscribe", "broadcast_id", req.id)
	if req.reliable {
		log = log.With("delivery", "reliable")
	}
	if req.parityRequested != req.parityServed || req.parityServed > 0 {
		log = log.With("parity_requested", req.parityRequested, "parity_served", req.parityServed)
	}
	if req.mode == wire.DeliveryDVR {
		log = log.With("delivery", "dvr", "buffer_ms", req.bufferMs)
	}
	return log
}

// runStripeLeg serves an accepted stripe leg until its session ends. A leg
// is not a viewer: no delivery ack, capabilities or telemetry hello (the
// primary carries them). Upgrade success is its acceptance.
func (s *Server) runStripeLeg(r *http.Request, sess *webtransport.Session, sub *hub.Subscriber, leg hub.StripeLeg, log *slog.Logger) {
	log = log.With("stripe_leg", leg.Member, "stripe_n", leg.N)
	log.Info("stripe leg session started")
	legLimiter := newTimeSyncLimiter()
	for {
		dgram, err := sess.ReceiveDatagram(r.Context())
		if err != nil {
			log.Info("stripe leg session ended", "reason", sessionEndReason(r.Context(), err), "dropped", sub.Dropped())
			return
		}
		// Any inbound datagram renews the leg's liveness lease (the viewer's
		// 1 Hz StripeState refresh). An unstriped StripeState drains a DVR
		// leg (docs/91 D11) and is inert on any other; TimeSync is answered.
		sub.NoteLegAlive()
		if len(dgram) == wire.StripeStateSize && dgram[1] == wire.TypeStripeState {
			if st, err := wire.ParseStripeState(dgram); err == nil {
				sub.ApplyStripeState(st)
			}
			continue
		}
		maybeAnswerTimeSync(sess, dgram, legLimiter)
	}
}

// serveViewer serves an accepted viewer's primary session until it ends:
// the join metrics, the best-effort setup (delivery ack, capabilities,
// telemetry, notices) and the datagram loop.
func (s *Server) serveViewer(r *http.Request, sess *webtransport.Session, req subscribeRequest, sub *hub.Subscriber, log *slog.Logger) {
	// A viewer's primary session is a join, and the web app marks its
	// automatic reconnects (docs/61). Legs never get here; edge pulls use
	// their own route.
	joinKind := metrics.JoinFirst
	if r.URL.Query().Get("rejoin") == "1" {
		joinKind = metrics.JoinRejoin
	}
	delivery := deliveryLabel(req.mode)
	s.metrics.ViewerJoined(joinKind, delivery, clientinfo.FromQuery(r.URL.Query()))
	joinedAt := time.Now()
	defer func() { s.metrics.ViewerLeft(delivery, time.Since(joinedAt)) }()

	s.announceDelivery(r.Context(), sess, req.mode, req.bufferMs, log)
	// The viewer is told the fleet level too, so its overlay can show
	// "requested 2 / active 1" rather than leaving a refusal invisible.
	s.sendRelayCapabilities(sess, log, false)

	// The viewer half of the correlation ID; a failed hello means a viewer
	// that never reports, shown as unknown rather than ok.
	// Same endpoint advertisement as the publish route.
	s.sendSessionTelemetry(sess.Context(), sess, req.id, wire.TelemetryRoleViewer, sub.SetTelemetrySession, log)
	s.sendSessionNotices(sess, r, kindSubscribe)

	log.Info("subscriber session started")
	tsLimiter := newTimeSyncLimiter()
	for {
		dgram, err := sess.ReceiveDatagram(r.Context())
		if err != nil {
			log.Info("subscriber session ended", "reason", sessionEndReason(r.Context(), err), "dropped", sub.Dropped())
			return
		}
		// Subscribers send TimeSync pings and StripeState; everything else
		// is discarded.
		if s.cfg.StripedDelivery && len(dgram) == wire.StripeStateSize && dgram[1] == wire.TypeStripeState {
			if st, err := wire.ParseStripeState(dgram); err == nil {
				// ApplyStripeState is inert on reliable and leg sessions, and
				// on DVR ones unless -striped-dvr is on (docs/91 D7); on this
				// route sub is always external. Level state: the 1 Hz
				// refresh re-arms the TTL, a flip is counted once.
				sub.ApplyStripeState(st)
			}
			continue
		}
		maybeAnswerTimeSync(sess, dgram, tsLimiter)
	}
}

// announceDelivery tells the viewer what it was actually served: a
// DVR-replayed GOP is byte-identical to a live one, so otherwise it can't
// tell an honoured request from a downgrade. Best-effort, and repeated
// (see deliveryAckAnnouncements) until ctx ends: there is no back-channel
// to ask again (docs/15).
func (s *Server) announceDelivery(ctx context.Context, sess *webtransport.Session, mode wire.DeliveryMode, bufferMs int, log *slog.Logger) {
	ack := wire.AppendDeliveryAck(nil, mode, uint16(bufferMs))
	if err := sess.SendDatagram(ack); err != nil {
		log.Warn("delivery ack not sent; the viewer cannot report its served mode", "err", err)
	}
	go func() {
		t := time.NewTicker(deliveryAckReannounceEvery)
		defer t.Stop()
		for i := 1; i < deliveryAckAnnouncements; i++ {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if err := sess.SendDatagram(ack); err != nil {
					return
				}
			}
		}
	}()
}

// subscribeFullCode maps a capacity refusal to the close code a viewer is
// told (BUGS.md fix 2026-11-06): 4018 when the broadcast is at its own
// limit, 4019 when the relay is (its total, or an R74 PoP's downlink to
// home). full is false for anything that is not a capacity refusal.
func subscribeFullCode(err error) (code uint32, reason string, full bool) {
	switch {
	case errors.Is(err, hub.ErrFull):
		return wire.CloseCodeBroadcastFull, "broadcast full", true
	case errors.Is(err, hub.ErrTotalSubscribers):
		return wire.CloseCodeRelayFull, "relay full", true
	case errors.Is(err, ErrPopDownlinkFull):
		return wire.CloseCodeRelayFull, "relay full: the downlink to home is full", true
	}
	return 0, "", false
}

// refuseSubscribeUpgraded answers a capacity refusal the only way a browser
// can read: upgrade, notice the code in-band, close. A refused CONNECT's
// status never reaches the WebTransport JS API, so a 429 read as "no such
// broadcast" and the viewer said "Streamer offline" about a live stream.
//
// Cost: the per-IP connection rate limit and the drain gate both run before
// this, so what an upgraded refusal adds over a 429 (an HTTP/3 200, one uni
// stream, and this handler parked for the 250 ms settle) is bounded by the
// same limiter that bounded the 429. The QUIC handshake was paid either
// way. The viewer redials a refusal every 20 s, not on its 1 s ladder.
// The caller has counted the outcome; a failed upgrade is not a second one.
func (s *Server) refuseSubscribeUpgraded(w http.ResponseWriter, r *http.Request, code uint32, reason string) {
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.log.Warn("subscribe refusal upgrade failed", "code", code, "err", err)
		w.WriteHeader(http.StatusTooManyRequests) // the old answer, never an implicit 200
		return
	}
	defer s.trackSession(sess)()
	closeWithNotice(sess, code, reason)
}

// deliveryLabel names a negotiated delivery mode for the usage labels.
func deliveryLabel(mode wire.DeliveryMode) string {
	switch mode {
	case wire.DeliveryReliable:
		return "reliable"
	case wire.DeliveryDVR:
		return "dvr"
	}
	return "datagrams"
}

// handleInternalSubscribe serves a downstream edge pod (docs/22). Rejections
// are plain HTTP statuses the Go dialer reads: 401 bad PSK, 404 not-origin
// (or cluster mode off), 409 stale generation, 426 version skew (mid-rollout;
// the edge retries). Generation fencing bounds depth at 2: a pod serves only
// while origin for exactly that originGeneration, so an edge never feeds an
// edge. No per-IP rate limit: the PSK is the gate, and under etp=Cluster
// the limiter would only see node IPs.
func (s *Server) handleInternalSubscribe(w http.ResponseWriter, r *http.Request) {
	normID, ok := s.authoriseInternalSubscribe(w, r)
	if !ok {
		return
	}

	sess, ok := s.upgrade(w, r, "internal", "internal subscribe", http.StatusForbidden)
	if !ok {
		return
	}
	defer s.trackSession(sess)()

	// No close notice: the edge client reads every uni stream here as a
	// keyframe, and it reads close codes itself (it is Go, not Chrome).
	sub, err := s.registry.SubscribeInternal(normID, &webtransportSessionAdapter{Session: sess})
	if err != nil {
		// The hub vanished between the fence and now (GC race): 4000 tells
		// the edge the broadcast is over (its own lease watch will agree).
		s.metrics.Connection("internal", metrics.OutcomeNotFound)
		sess.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeBroadcastEnded), "broadcast ended")
		return
	}
	defer sub.Close()

	s.metrics.Connection("internal", metrics.OutcomeAccepted)
	log := s.log.With("remote", sess.RemoteAddr(), "route", "internal", "broadcast_id", normID)
	log.Info("edge session attached")
	s.serveRelayPeer(r, sess, sub, "edge session ended", log)
}

// authoriseInternalSubscribe runs the internal route's gates, in this
// order: the drain, cluster mode, the PSK, the protocol version, the ID,
// and the origin generation fence. It returns the normalized ID; ok false
// means it answered.
func (s *Server) authoriseInternalSubscribe(w http.ResponseWriter, r *http.Request) (string, bool) {
	if s.rejectedDraining(w, "internal") {
		return "", false
	}
	coord := s.clusterCoord()
	if coord == nil {
		s.metrics.Connection("internal", metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return "", false
	}
	if subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("psk")), []byte(s.cfg.InternalPSK)) != 1 {
		s.metrics.Connection("internal", metrics.OutcomeUnauthorized)
		s.log.Warn("internal subscribe unauthorized: bad PSK", "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusUnauthorized)
		return "", false
	}
	if r.URL.Query().Get("proto") != strconv.Itoa(wire.Version) {
		s.metrics.Connection("internal", metrics.OutcomeError)
		s.log.Warn("internal subscribe protocol skew",
			"remote", r.RemoteAddr, "proto", r.URL.Query().Get("proto"))
		w.WriteHeader(http.StatusUpgradeRequired)
		return "", false
	}
	normID, err := broadcastid.Normalize(r.PathValue("id"))
	if err != nil {
		s.metrics.Connection("internal", metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return "", false
	}
	heldGen, held := coord.OriginGeneration(normID)
	if !held {
		s.metrics.Connection("internal", metrics.OutcomeNotFound)
		s.log.Warn("internal subscribe rejected: not origin", "id", normID, "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusNotFound)
		return "", false
	}
	gen, err := strconv.ParseInt(r.URL.Query().Get("gen"), 10, 64)
	if err != nil || gen != heldGen {
		s.metrics.Connection("internal", metrics.OutcomeConflict)
		s.log.Warn("internal subscribe rejected: stale generation",
			"id", normID, "remote", r.RemoteAddr, "got", r.URL.Query().Get("gen"), "held", heldGen)
		w.WriteHeader(http.StatusConflict)
		return "", false
	}
	return normID, true
}

// serveRelayPeer serves the datagrams of an attached relay (an edge pod, or a
// PoP's downlink leg) until its session ends, logged as ended.
func (s *Server) serveRelayPeer(r *http.Request, sess *webtransport.Session, sub *hub.Subscriber, ended string, log *slog.Logger) {
	tsLimiter := newTimeSyncLimiter()
	for {
		dgram, err := sess.ReceiveDatagram(r.Context())
		if err != nil {
			log.Info(ended, "reason", sessionEndReason(r.Context(), err), "dropped", sub.Dropped())
			return
		}
		// The peer's TimeSync pings (per-hop ClockMapping rewrite) are
		// answered against THIS pod's clock, exactly like a viewer's.
		if maybeAnswerTimeSync(sess, dgram, tsLimiter) {
			continue
		}
		// Only these routes accept a client-sent ViewerCount: the peer is a
		// PSK-authenticated, generation-fenced edge, or a PoP with its
		// credential (docs/76 item 25). The count pump sums it into the
		// origin's global total.
		if len(dgram) == wire.ViewerCountSize && dgram[1] == wire.TypeViewerCount {
			if count, err := wire.ParseViewerCount(dgram); err == nil {
				sub.RecordDownstreamViewers(count)
			}
		}
	}
}

// isLoopbackAddr reports whether addr (an http.Request.RemoteAddr-style
// "host:port" string) resolves to a loopback IP.
func isLoopbackAddr(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// isTrustedAddr reports whether addr falls in any trusted CIDR.
func isTrustedAddr(addr string, cidrs []*net.IPNet) bool {
	if len(cidrs) == 0 {
		return false
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, c := range cidrs {
		if c.Contains(ip) {
			return true
		}
	}
	return false
}

// handleEcho upgrades the CONNECT request and echoes every datagram back.
// Kept permanently as a connectivity diagnostic; it also doubles as the k8s
// exec probe target, so its routine session logs are quietable — see
// QuietProbeLogs.
func (s *Server) handleEcho(w http.ResponseWriter, r *http.Request) {
	if s.rejectedDraining(w, "echo") {
		return
	}
	if s.rateLimited(r) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}

	sess, ok := s.upgrade(w, r, "echo", "echo", http.StatusInternalServerError)
	if !ok {
		return
	}
	defer s.trackSession(sess)()
	s.metrics.Connection("echo", metrics.OutcomeAccepted)
	// k8s probes exec gawk-echo against 127.0.0.1 forever; quiet that
	// traffic while still logging real off-pod echo use.
	quiet := s.cfg.QuietProbeLogs && isLoopbackAddr(r.RemoteAddr)
	log := s.log.With("remote", sess.RemoteAddr(), "route", "echo")
	// Identity for probes (docs/40 §4.4), off the echo loop's critical
	// path — a client that grants no uni credit or never reads must not
	// be able to wedge this handler.
	go s.sendRelayIdentity(sess, log)
	s.sendSessionNotices(sess, r, kindEcho)
	if !quiet {
		log.Info("session started")
	}
	for {
		dgram, err := sess.ReceiveDatagram(r.Context())
		if err != nil {
			if !quiet {
				log.Info("session ended", "reason", sessionEndReason(r.Context(), err))
			}
			return
		}
		if err := sess.SendDatagram(dgram); err != nil {
			log.Warn("echo send failed", "err", err)
			return
		}
	}
}

type webtransportSessionAdapter struct {
	*webtransport.Session
	// closeNotice: browser-facing sessions state a terminal code in-band
	// first (closenotice.go). False on /internal/subscribe, whose edge
	// client reads every uni stream as a keyframe.
	closeNotice bool
	// stats reads the QUIC connection's counters (R87 SG0); nil when the
	// request context carried none.
	stats connStatsFunc
}

// PathStats implements hub.PathStatser.
func (w *webtransportSessionAdapter) PathStats() (hub.PathStats, bool) {
	if w.stats == nil {
		return hub.PathStats{}, false
	}
	cs := w.stats()
	return hub.PathStats{
		SmoothedRTT: cs.SmoothedRTT,
		MinRTT:      cs.MinRTT,
		BytesSent:   cs.BytesSent,
		PacketsSent: cs.PacketsSent,
		PacketsLost: cs.PacketsLost,
	}, true
}

func (w *webtransportSessionAdapter) CloseWithError(code uint32, reason string) error {
	if w.closeNotice {
		// Async: the hub closes every viewer of a broadcast in one pass,
		// and each session's own handler keeps it alive for the settle.
		closeWithNoticeAsync(w.Session, code, reason)
		return nil
	}
	return w.Session.CloseWithError(webtransport.SessionErrorCode(code), reason)
}

// OpenKeyframeStream opens a server-initiated unidirectional stream carrying
// one keyframe to this subscriber. Non-blocking: if the peer's stream
// limit is momentarily reached it returns an error and the hub counts a drop.
func (w *webtransportSessionAdapter) OpenKeyframeStream() (hub.KeyframeStream, error) {
	s, err := w.Session.OpenUniStream()
	if err != nil {
		return nil, err
	}
	return keyframeSendStream{s}, nil
}

// OpenCarrierStream opens a server-initiated unidirectional stream used as a
// reliable delta carrier. Transport-identical to a keyframe stream —
// the viewer tells the two apart by the stream's first two bytes.
func (w *webtransportSessionAdapter) OpenCarrierStream() (hub.KeyframeStream, error) {
	return w.OpenKeyframeStream()
}

// keyframeSendStream adapts a webtransport SendStream to hub.KeyframeStream.
// Write/Close/SetWriteDeadline are promoted from the embedded stream; only
// CancelWrite needs a fixed application error code.
type keyframeSendStream struct {
	*webtransport.SendStream
}

func (k keyframeSendStream) CancelWrite() {
	k.SendStream.CancelWrite(0)
}
