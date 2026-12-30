// Package serve runs a relay: the hub, the WebTransport server, the rooms,
// the cluster and moderation wiring and the ops listener. It is the body
// gawk-server and gawk-relay share (R74 PP2, docs/76 §6.1 item 1): the two
// binaries differ in how they pick a certificate and in their defaults,
// never in the mechanisms below. Certificate selection stays in each
// binary, so gawk-server's "no certificate configured" refusal (docs/41
// §4.2.1) cannot be weakened from here.
package serve

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/ops"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/internal/transport"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// CertFunc is the per-handshake certificate callback.
type CertFunc = func(*tls.ClientHelloInfo) (*tls.Certificate, error)

// Wired is what Options.Extra and Options.PreRun see: every subsystem Run
// built, connected to its peers.
type Wired struct {
	Registry *hub.Registry
	Server   *transport.Server
	Rooms    *roomsrv.Registry    // nil with -rooms off
	Coord    *cluster.Coordinator // nil without -cluster-mode
	Bus      *eventbus.Publisher  // nil without -eventbus-url (a nil publisher is a no-op)
	Prom     *prometheus.Registry
	Bans     *moderation.Set
	Cfg      config.Config
	// Reservations is the R74 PoP reservation set the hub's mint consults
	// (docs/76 item 14); nil with -pops off.
	Reservations popsrv.Reservations
	// Env is where this process runs; never nil.
	Env *Env
	// Reports is R100's report queue (docs/103 D8); nil with -reports off.
	Reports *reports.Queue
}

// Options is what differs between the binaries.
type Options struct {
	// Version is the release version (main.version).
	Version string
	// Identity names this process when POD_NAME and the hostname are both
	// unavailable ("gawk-server", "gawk-relay").
	Identity string
	// Extra goroutines run beside the relay and the ops listener under the
	// same context; the first error cancels everything. Return nil on
	// cancellation.
	Extra []func(ctx context.Context, w Wired) error
	// PreRun hooks run once everything is connected and before the start
	// phase: no session, ban or room event has arrived yet (e.g. making the
	// relay a PoP).
	PreRun []func(w Wired) error
	// Env overrides where cluster mode finds its pod identity and its
	// Kubernetes clients. Nil, as both binaries leave it, reads the pod's
	// own environment; a test supplies fake clients.
	Env *Env
}

// NewLogger builds the process logger from -log-level and -log-format.
func NewLogger(cfg config.Config, w io.Writer) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(w, opts))
	}
	return slog.New(slog.NewTextHandler(w, opts))
}

// LogStartup emits the one line an operator reads to confirm what this pod
// is actually running; a knob nobody can see is a knob nobody notices is
// inert. It logs the same redacted view GET /internal/admin/config serves
// (docs/42 §4.5) rather than a second, hand-kept list: Sanitized is the one
// place that enumerates every field, and its completeness and sentinel tests
// keep a new knob visible here and every secret out of it.
func LogStartup(log *slog.Logger, cfg config.Config, version string, extra ...any) {
	log.Info("starting", append([]any{"version", version, "config", cfg.Sanitized()}, extra...)...)
}

// Run builds and runs the relay until ctx ends or a component fails.
func Run(ctx context.Context, cfg config.Config, getCert CertFunc, log *slog.Logger, o Options) error {
	if o.Identity == "" {
		o.Identity = "gawk-server"
	}
	// docs/83 D12, on the resolved config: gawk-server's ParseFlags refuses
	// it already, and gawk-relay's state directory has filled the resume key
	// by now, so this fires only for a Config handed to Run unvalidated.
	if err := config.ValidatePublishProxy(cfg); err != nil {
		return err
	}
	env, err := resolveEnv(o.Env, cfg.ClusterMode)
	if err != nil {
		return err
	}
	// Startup has three phases, and the order between them is the point.
	//
	// Build constructs every subsystem; none of them acts yet. The hub, the
	// transport, the coordinator and the rooms all refer to each other, so
	// each is built before anything is connected.
	//
	// Connect hands each subsystem its peers. The coordinator, the ban and
	// room sources and the listeners do not run yet, so none of them can
	// observe a half-connected relay and no peer needs a "not built yet"
	// branch.
	//
	// Some goroutines do start before the start phase. The event bus's and the
	// connection limiter's reach no peer. The Pop source and the PoP manager
	// that follows it do, so wirePops comes last, over peers that are already
	// connected.
	//
	// Start sets the relay going: the coordinator, the ban and room sources,
	// the rooms' own loops, then the listeners.

	// Build.
	promReg := metrics.NewBaseRegistry(o.Version)
	sm := metrics.NewServerMetrics(promReg)
	// The ban set is always constructed and always scraped — with
	// -moderation-source=off nothing feeds it and gawk_moderation_bans_active
	// reads zero, which is how an operator tells "no bans" from "no
	// moderation".
	bans := moderation.NewSet()
	bus, err := eventbus.New(eventbus.Options{
		URL:            cfg.EventBusURL,
		CredsFile:      cfg.EventBusCredsFile,
		TLSCertFile:    cfg.EventBusTLSCert,
		TLSKeyFile:     cfg.EventBusTLSKey,
		CAFile:         cfg.EventBusCAFile,
		SubjectPrefix:  cfg.EventBusSubjectPrefix,
		Pod:            env.identity(o.Identity),
		ViewerInterval: cfg.EventBusViewerInterval,
		Insecure:       cfg.EventBusInsecure,
		Logger:         log,
		Metrics:        eventBusMetrics(cfg, promReg),
	})
	if err != nil {
		return fmt.Errorf("event bus: %w", err)
	}
	// Closed last: with -eventbus-url unset it is a nil publisher, a no-op.
	defer bus.Close()
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	r := hub.NewRegistry(log, registryOptions(cfg))
	srv := transport.New(cfg, r, getCert, log, sm)
	// R100 (docs/103 D8): the report queue, with -reports only. The
	// counters are registered either way, so "off" and "on and quiet" read
	// apart on /metrics.
	var reportQ *reports.Queue
	reportMetrics := metrics.NewReportMetrics(promReg)
	if cfg.Reports {
		qo := reportsOptions(cfg)
		qo.Metrics = reportMetrics
		reportQ = reports.New(qo)
		srv.SetReports(reportQ)
	}
	var coord *cluster.Coordinator // nil without -cluster-mode
	if cfg.ClusterMode {
		coord, err = buildCoordinator(env, cfg, coordinatorHooks{
			OnLeaseDeleted:  srv.HandleLeaseDeleted,
			OnLeaseLost:     srv.HandleLeaseLost,
			OnOriginClaimed: srv.HandleOriginClaimed,
		}, log)
		if err != nil {
			return err
		}
	}
	popRes := popReservationsFor(cfg, coord)
	var roomReg *roomsrv.Registry // nil with -rooms off
	if cfg.Rooms {
		ro := roomOptions(cfg)
		// The registry's view of a broadcast is the transport's: the local
		// hub first and, in cluster mode, the origin lease.
		ro.Broadcasts = srv.RoomBroadcasts()
		ro.Obfuscate = r.ObfuscateID
		ro.OnEvent = bus.Publish
		ro.Log = log
		ro.Reports = reportQ
		if cfg.VoiceConfigured() {
			ro.OnVoiceChanged = srv.VoiceChanged
		}
		if cfg.RoomCameras {
			wireRoomCameraSeams(&ro, srv)
		}
		roomReg = roomsrv.NewRegistry(ro)
	}
	var roomStore *roomcluster.Store // nil unless -cluster-mode and -rooms
	if cfg.ClusterMode && cfg.Rooms {
		var onVoice func(string)
		if cfg.VoiceConfigured() {
			onVoice = srv.StaticVoiceRoomSeen
		}
		// R89: only with cameras on; the transport is the only reader.
		var onRoom func(*rooms.Room, bool)
		if cfg.RoomCameras {
			onRoom = srv.HandleRoomObserved
		}
		roomStore, err = buildRoomStore(env, cfg, roomReg, r.ObfuscateID, srv.HandleRoomLeaseLost, onVoice, onRoom, log)
		if err != nil {
			return err
		}
	}

	// Connect.
	r.Bind(hubHooks(hubPeers{
		coord: coord, rooms: roomReg, roomStore: roomStore, pops: popRes, bus: bus, metrics: sm,
	}, log))
	srv.SetModeration(bans)
	if coord != nil {
		srv.SetCluster(coord, env.PodName)
	}
	if roomStore != nil {
		// After SetCluster: its drain hook chains onto the lease release.
		srv.SetRoomCluster(roomStore, env.PodName)
		roomReg.SetStore(roomStore)
	}
	// After the cluster (SetRooms hands the registry the transport's token
	// key). installRooms pins the stats-source read after the install
	// (docs/gotchas.md).
	roomStats := installRooms(srv, roomReg)
	registerCollectors(promReg, cfg, r, bans, roomStats)
	w := Wired{
		Registry: r,
		Server:   srv,
		Rooms:    roomReg,
		Coord:    coord,
		Bus:      bus,
		Prom:     promReg,
		Bans:     bans,
		Cfg:      cfg,

		Reservations: popRes,
		Env:          env,
		Reports:      reportQ,
	}
	// R74 (docs/76): the home side of PoP relays, over the peers above.
	popMgr, err := wirePops(runCtx, w, log)
	if err != nil {
		return err
	}
	for _, pre := range o.PreRun {
		if err := pre(w); err != nil {
			return err
		}
	}

	// Start.
	if coord != nil {
		go coord.Run(runCtx)
	}
	if err := startSources(runCtx, cfg, srv.HandleBanAdded, bans, roomStore, log); err != nil {
		return err
	}
	if roomReg != nil {
		if err := startRooms(runCtx, cfg, srv, roomReg, coord, log); err != nil {
			return err
		}
	}
	// The viewer-count pump: one registry-wide goroutine, never started
	// inside NewRegistry, so tests drive PumpViewerCounts ticks directly.
	go r.RunViewerCountPump(runCtx)

	opsHandler := opsHandler(runCtx, w, o.Version, roomStats, popMgr, log)
	// The WebTransport (UDP) server and the ops (TCP) listener run together;
	// either one failing tears the other down.
	n := 2 + len(o.Extra)
	errCh := make(chan error, n)
	go func() { errCh <- srv.Run(runCtx) }()
	go func() { errCh <- ops.Run(runCtx, cfg.MetricsAddr, opsHandler, log) }()
	for _, extra := range o.Extra {
		go func() { errCh <- extra(runCtx, w) }()
	}

	var firstErr error
	for range n {
		if err := <-errCh; err != nil && firstErr == nil {
			firstErr = err
			cancel()
		}
	}
	if firstErr != nil {
		return firstErr
	}

	log.Info("shutting down")
	return nil
}

// opsHandler builds the ops listener's routes (docs/13): metrics, health, the
// uncached /statusz, and the credential-gated ones.
func opsHandler(ctx context.Context, w Wired, version string, roomStats metrics.RoomStatsSource, popMgr *popsrv.Manager, log *slog.Logger) http.Handler {
	cfg := w.Cfg
	admin := &ops.AdminOptions{
		Registry:        w.Registry,
		Config:          cfg,
		Pod:             w.Env.PodName,
		Version:         version,
		PublisherRemote: w.Server.PublisherRemote,
		// The credential-gated admin API (docs/42 §4.5). NewAdminAuth never
		// blocks or fails on an unreachable IdP — discovery is retried in the
		// background — so the relay starts whether or not the IdP is up. With
		// neither credential configured, no admin route exists (404).
		Auth: ops.NewAdminAuth(ctx, ops.AdminAuthOptions{
			Token:      cfg.AdminAPIToken,
			Issuer:     cfg.AdminOIDCIssuer,
			Audience:   cfg.AdminOIDCAudience,
			RolesClaim: cfg.AdminOIDCRolesClaim,
			Role:       cfg.AdminOIDCRole,
			Log:        log,
		}),
		Log: log,
	}
	if w.Rooms != nil {
		admin.Rooms = w.Rooms.AdminRooms
		admin.RoomParticipant = adminRoomParticipant(w.Rooms)
		admin.RoomRemove = adminRoomRemove(w.Rooms)
	}
	if w.Reports != nil {
		admin.Reports = w.Reports
	}
	var extra []ops.Route
	if popMgr != nil {
		admin.Pops = popMgr.AdminPops
		if t := popMgr.Telemetry(); t != nil {
			// docs/78 D7: the PoPs' relay-side views, ops listener only —
			// /statusz is also public.
			extra = append(extra, ops.Route{Pattern: "GET /internal/telemetry/pops", Handler: t.Handler()})
		}
	}
	// R40's keyframe route (docs/71 D1), under its own token and nothing
	// else; an empty -screening-token leaves it unregistered (404).
	screening := screeningOptions(cfg, w.Registry, log)
	return ops.Handler(w.Registry, roomStats, w.Prom, log, w.Server.Ready, admin, screening, extra...)
}

// registerCollectors adds the snapshot collectors (docs/13) of the connected
// subsystems.
func registerCollectors(reg *prometheus.Registry, cfg config.Config, r *hub.Registry, bans *moderation.Set, roomStats metrics.RoomStatsSource) {
	reg.MustRegister(
		metrics.NewRegistryCollector(r),
		metrics.NewLimitsCollector(limits(cfg)),
		metrics.NewModerationCollector(bans),
	)
	if roomStats != nil {
		// One collector, one registry snapshot per scrape; the voice series
		// only with voice configured, the camera and Ask to join series
		// only with cameras on (docs/80, docs/93 D12, docs/100 §5.9).
		reg.MustRegister(metrics.NewRoomsCollector(roomStats, metrics.RoomSeries{
			Voice:   cfg.VoiceConfigured(),
			Cameras: cfg.RoomCameras,
		}))
	}
}

// certExpiryWarning is how close to NotAfter a certificate has to be before
// the relay says so at startup. 72 h is comfortably longer than a working day
// and comfortably shorter than the 14-day dev-cert life, so it fires while
// there is still time to act rather than on the morning it breaks.
const certExpiryWarning = 72 * time.Hour

// LogCertIdentity logs what the browser side of a local stack needs (the hex
// DER hash) plus the two values that make an expiry failure legible, and
// warns when the certificate is nearly out of time. remedy names the command
// that replaces it, which differs per lane (docs/41 §4.2.1).
func LogCertIdentity(log *slog.Logger, leaf *x509.Certificate, msg, remedy string, extra ...any) {
	if leaf == nil {
		return
	}
	args := append([]any{
		"not_after", leaf.NotAfter,
		"cert_hash_hex", tlsutil.CertHashHex(leaf),
		"spki_fingerprint", tlsutil.SPKIFingerprint(leaf),
	}, extra...)
	log.Info(msg, args...)

	// Already dead is not "expires soon": a negative `remaining` in a WARN
	// reads like a rounding artefact, not the reason browsers refuse.
	remaining := time.Until(leaf.NotAfter)
	switch {
	case remaining <= 0:
		log.Error("certificate has EXPIRED — browsers will refuse to connect",
			"not_after", leaf.NotAfter,
			"expired_ago", (-remaining).Round(time.Minute),
			"remedy", remedy,
		)
	case remaining < certExpiryWarning:
		log.Warn("certificate expires soon",
			"not_after", leaf.NotAfter,
			"remaining", remaining.Round(time.Minute),
			"remedy", remedy,
		)
	}
}

// eventBusMetrics registers the bus counters, and only when there is a bus: a
// deployment without one exports no gawk_eventbus_* series, since an
// always-zero counter would claim a subsystem that is not there.
func eventBusMetrics(cfg config.Config, reg prometheus.Registerer) *metrics.EventBusMetrics {
	if cfg.EventBusURL == "" {
		return nil
	}
	return metrics.NewEventBusMetrics(reg)
}
