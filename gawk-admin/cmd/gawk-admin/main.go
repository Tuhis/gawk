// Command gawk-admin is R39's moderation portal and enforcement control plane
// (docs/42).
//
// It is the fourth top-level module and the first internet-exposable admin
// surface in the stack. Two properties of its shape are load-bearing and are
// the reason this file looks the way it does:
//
//   - **The data plane never calls the admin plane at runtime** (D2). This
//     process writes `Ban` custom resources; relay pods watch them. So a
//     gawk-admin outage cannot lift an existing ban, and a relay cold-starting
//     while this process is down still gets its ban set from the API server.
//     Nothing here is on any broadcast's hot path.
//   - **The API is stateless, so replicas are cheap** (D16/D17). Every request
//     carries its own IdP-issued JWT; there is no session table and no cookie.
//     What must NOT run on every replica is the singleton background work —
//     the reconciler/janitor and the webhook dispatcher — so both are started
//     only from the leader-election callback.
//
// The `migrate` subcommand shares this binary and this image on purpose
// (§4.15): the schema a release needs travels with the release, and the
// serving path below never runs DDL — it only refuses to serve a schema older
// than it understands.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/api"
	"github.com/Tuhis/gawk/gawk-admin/internal/auth"
	"github.com/Tuhis/gawk/gawk-admin/internal/config"
	"github.com/Tuhis/gawk/gawk-admin/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-admin/internal/kube"
	"github.com/Tuhis/gawk/gawk-admin/internal/notify"
	"github.com/Tuhis/gawk/gawk-admin/internal/opsmetrics"
	"github.com/Tuhis/gawk/gawk-admin/internal/portal"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-server/oidcauth"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// version is stamped at build time; release-please keeps the chart and image
// tag in step with it.
var version = "dev"

func main() {
	if err := run(os.Args[1:], os.Getenv); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string, getenv func(string) string) error {
	cfg, err := config.ParseFlags(args, getenv)
	if err != nil {
		return err
	}
	log := newLogger(cfg)

	// SIGINT/SIGTERM cancels everything below: the HTTP server drains, the
	// leader releases its Lease immediately rather than making the next leader
	// wait out the TTL, and the auth worker's background refresh stops.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if cfg.Mode == config.ModeMigrate {
		log.Info("gawk-admin migrating", cfg.LogAttrs()...)
		if err := store.Migrate(ctx, cfg.PGDSN); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
		v, dirty, ok, err := store.MigrateVersion(cfg.PGDSN)
		if err != nil {
			return fmt.Errorf("migrate: reading back the version: %w", err)
		}
		log.Info("migrations applied", "version", v, "dirty", dirty, "hasVersion", ok)
		return nil
	}

	log.Info("gawk-admin starting", append([]any{"version", version}, cfg.LogAttrs()...)...)
	if len(cfg.ReportHashKey) == 0 {
		// docs/103 D10: without the key a reporter cannot be hashed, and the
		// address may not be kept instead, so reports are refused.
		log.Warn("-report-hash-key is not set: viewers' reports from relays with -reports will be refused and counted until it is")
	}

	st, err := store.Open(ctx, cfg.PGDSN)
	if err != nil {
		return fmt.Errorf("postgres: %w", err)
	}
	defer st.Close()

	// R59 (docs/61 D9): the portal's own health, on its own listener. A nil
	// *Metrics (the listener is off) records nothing and wraps nothing.
	var om *opsmetrics.Metrics
	if cfg.MetricsAddr != "" {
		om = opsmetrics.New(version)
		om.RegisterPool(st.Pool())
	}

	// Authentication resolves the issuer in the BACKGROUND (§4.8): an
	// unreachable IdP must not crashloop both replicas, so New only refuses a
	// configuration that could never be safe. Until it resolves, authenticated
	// routes answer 401 and /readyz says why.
	authn, err := auth.New(ctx, cfg, auth.Options{Logger: log})
	if err != nil {
		return fmt.Errorf("oidc: %w", err)
	}
	defer authn.Close()

	restCfg, err := restConfig()
	if err != nil {
		return fmt.Errorf("kubernetes: %w", err)
	}
	bans, err := kube.NewCRClient(restCfg, cfg.Namespace)
	if err != nil {
		return err
	}
	clientset, err := kube.NewClientset(restCfg)
	if err != nil {
		return err
	}
	// R42 rooms, only under -rooms (docs/44 D20). The chart derives that flag
	// from the same rooms.enabled that widens the Role to Room CRs and
	// Secrets, so a nil client here is also "no RBAC for it".
	var roomClient *kube.RoomClient
	if cfg.Rooms {
		roomClient, err = kube.NewRoomClient(restCfg, cfg.Namespace)
		if err != nil {
			return err
		}
	}

	// R74 PoPs, only under -pops (docs/76 §7.2), on the same argument: the
	// chart derives it from the pops.enabled that grants the Role its Pop,
	// pops/status, CertificateRequest and DNSEndpoint verbs.
	var popClient *kube.PopClient
	var popReconciler *kube.PopReconciler
	if cfg.Pops {
		popClient, err = kube.NewPopClient(restCfg, cfg.Namespace)
		if err != nil {
			return err
		}
		dc, err := dynamic.NewForConfig(restCfg)
		if err != nil {
			return fmt.Errorf("kube: dynamic client: %w", err)
		}
		popReconciler = kube.NewPopReconciler(kube.PopReconcilerOptions{
			Pops:      popClient,
			Dynamic:   dc,
			Namespace: cfg.Namespace,
			Zone:      cfg.PopDNSZone,
			Issuer:    cfg.PopCertIssuer,
			DNSTTL:    cfg.PopDNSTTL,
			Log:       log,
		})
	}

	// The dispatcher is constructed on every replica because Record runs
	// inline on whichever one served the mutation; only its send LOOP is
	// singleton work, started from the leadership callback below.
	dispatcher, err := notify.New(notify.Options{Store: st, Config: cfg, Log: log, OnOutcome: om.Delivery})
	if err != nil {
		return err
	}

	reconcilerOpts := kube.ReconcilerOptions{
		Records: st,
		Bans:    bans,
		Log:     log,
		Record:  dispatcher.Record,
		// R50 (docs/51 D5): with the bus on, a room's end arrives from the
		// relay that ended it, with its reason, within a second — so the
		// once-a-minute sweep that inferred it from a vanished CR is retired.
		// With the bus off it runs exactly as before.
		SkipRoomSweep: cfg.EventBusURL != "",
	}
	if roomClient != nil {
		// A typed nil in an interface field would be non-nil; only assign
		// when there is a client.
		reconcilerOpts.Rooms = roomClient
	}
	reconciler, err := kube.NewReconciler(reconcilerOpts)
	if err != nil {
		return err
	}

	// R50: the bus consumer. Constructed on every replica (it creates the
	// stream, which is idempotent) but CONSUMED only on the leader, below —
	// leader-only is what keeps per-subject ordering and reuses the election
	// the dispatcher already runs on. A nil consumer is the off switch.
	bus, err := eventbus.New(ctx, eventbus.Options{
		URL:          cfg.EventBusURL,
		CredsFile:    cfg.EventBusCredsFile,
		TLSCertFile:  cfg.EventBusTLSCert,
		TLSKeyFile:   cfg.EventBusTLSKey,
		CAFile:       cfg.EventBusCAFile,
		ManageStream: cfg.EventBusManageStream,
		ConsumerName: cfg.EventBusConsumer,
		Stream:       cfg.EventBusStream,
		MaxBytes:     cfg.EventBusMaxBytes,
		Replicas:     cfg.EventBusReplicas,
		Insecure:     cfg.EventBusInsecure,
		Log:          log,
		OnOutcome:    om.Event,
		Ingest: &eventbus.StoreIngester{
			Store:          st,
			ConfigWebhooks: dispatcher.ConfigWebhooks(),
			Notify:         dispatcher.Kick,
		},
	})
	if err != nil {
		return err
	}
	defer bus.Close()

	scanner, err := relayscan.New(relayscan.Options{
		Resolve: relayscan.DNSResolver(cfg.RelayScanTarget, cfg.RelayOpsPort),
		Token:   cfg.RelayAdminToken,
		Log:     log,
	})
	if err != nil {
		return err
	}

	apiOpts := api.Options{
		Store:       st,
		Projector:   reconciler,
		Reconciler:  reconciler,
		Fleet:       scanner,
		Relay:       scanner,
		OnReport:    om.Report,
		Bus:         busHealth(bus),
		Config:      cfg,
		Version:     version,
		Authn:       authn.Middleware,
		RequireRole: authn.RequireAnyRole,
		Recorder:    dispatcher,
		Tester:      dispatcher,
		// Readiness is the AND of "the schema is one we can serve" and "we can
		// authenticate somebody". A portal that is up but cannot validate a
		// token serves nothing an operator can use, so it should not take
		// traffic while a sibling replica might already be resolved.
		ReadyChecks: []api.ReadyCheck{{
			Name: "oidc",
			Check: func(context.Context) error {
				if authn.Ready() {
					return nil
				}
				if err := authn.ResolveError(); err != nil {
					return err
				}
				return errors.New("issuer not resolved yet")
			},
		}},
		Log: log,
	}
	if roomClient != nil {
		apiOpts.Rooms = roomClient
	}
	if popClient != nil {
		apiOpts.Pops = popClient
	}
	a, err := api.New(apiOpts)
	if err != nil {
		return err
	}
	// R40 (docs/71 D22, §3.1): the screening plane's two gauges, read from
	// Postgres on each scrape so every replica answers for the fleet.
	if cfg.Screening {
		om.RegisterScreening(a.ShardsMissing, st.ScreeningSamplesBytes)
	}

	pages, err := portal.Handler()
	if err != nil {
		return err
	}

	mux := http.NewServeMux()
	mux.Handle("/api/v1/", a.Routes())
	mux.HandleFunc("GET /healthz", a.Healthz)
	mux.HandleFunc("GET /readyz", a.Readyz)
	// Unauthenticated on purpose: it is how the SPA learns which IdP to bounce
	// the browser to, and it carries nothing but that (§4.8). No client secret
	// exists anywhere in this system.
	mux.Handle("GET /auth/config", authn.ConfigHandler())
	if cfg.DevOIDCProxy != "" {
		// The proxy lives in gawk-server/oidcauth with the verifier (R53,
		// docs/55 D2), so every binary on the compose lane mounts the same one.
		proxy, err := oidcauth.NewDevProxy(cfg.DevOIDCProxy)
		if err != nil {
			return fmt.Errorf("dev-oidc-proxy: %w", err)
		}
		mux.Handle(oidcauth.DevProxyPath, proxy)
		// Warn, not Info: this route must never exist outside the docs/41 dev
		// stack, and a deployment that somehow set it should say so on every
		// startup, loudly.
		log.Warn("DEV-ONLY OIDC proxy is serving /idp/ — for the docs/41 compose lane, never for a deployment",
			"target", cfg.DevOIDCProxy)
	}
	mux.Handle("/", pages)

	// The security headers wrap EVERYTHING, including 404s and the SPA itself:
	// the CSP is what stands between an XSS and the in-memory access token,
	// and a response that skips it is the one an attacker looks for.
	root := auth.SecurityHeaders(cfg.OIDCIssuer)(om.Middleware(mux))

	election, err := kube.NewElection(kube.LeaderOptions{
		Client:    clientset,
		Namespace: cfg.Namespace,
		Identity:  podIdentity(getenv),
		Log:       log,
		// The one place singleton work may start. Its context is cancelled the
		// moment leadership is lost, so a demoted replica stops reconciling
		// before the new leader begins.
		OnLeading: func(ctx context.Context) {
			// Both singletons D16 names. The dispatcher's claims use
			// FOR UPDATE SKIP LOCKED, so even a leadership handover that
			// briefly overlaps cannot double-send.
			go dispatcher.Run(ctx)
			// The bus consumer is the third singleton: one durable consumer,
			// on the leader, so ordering per subject is not something two
			// replicas have to agree about.
			go func() {
				if err := bus.Run(ctx); err != nil && ctx.Err() == nil {
					log.Warn("event bus consumer stopped", "err", err)
				}
			}()
			go pruneActivity(ctx, st, cfg.ActivityRetention, log)
			// R40 (docs/71 D9, D15, D17): re-pages, session ends, the
			// deadline kill and calibration-data pruning. A no-op with
			// -screening off.
			go a.RunScreening(ctx)
			// R100 (docs/103 D9, D14): the report pull from every relay
			// pod's queue, and the re-page sweep.
			go a.RunReports(ctx)
			// R74's named tier (docs/76 item 38): CertificateRequests and
			// DNSEndpoints, leader-only, returning when leadership is lost.
			if popReconciler != nil {
				go popReconciler.Run(ctx)
			}
			reconciler.Run(ctx)
		},
		// A clean shutdown hands the Lease over rather than making the next
		// leader wait out the TTL — a rollout should not pause enforcement
		// bookkeeping for 15 seconds per pod.
		ReleaseOnCancel: true,
	})
	if err != nil {
		return err
	}
	go election.Run(ctx)

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           root,
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		log.Info("portal listening", "addr", cfg.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
			return
		}
		errCh <- nil
	}()
	// The metrics listener serves /metrics and nothing else. Its failure is
	// logged, not fatal: a scrape target going dark must not take the portal
	// with it.
	var metricsSrv *http.Server
	if om != nil {
		mmux := http.NewServeMux()
		mmux.Handle("GET /metrics", om.Handler())
		metricsSrv = &http.Server{Addr: cfg.MetricsAddr, Handler: mmux, ReadHeaderTimeout: 10 * time.Second}
		go func() {
			log.Info("metrics listening", "addr", cfg.MetricsAddr)
			if err := metricsSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Error("metrics listener failed", "addr", cfg.MetricsAddr, "err", err)
			}
		}()
	}

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		log.Info("shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if metricsSrv != nil {
			_ = metricsSrv.Shutdown(shutdownCtx)
		}
		_ = srv.Shutdown(shutdownCtx)
		return <-errCh
	}
}

// restConfig resolves Kubernetes credentials: in-cluster first, then the
// ordinary kubeconfig loading rules (KUBECONFIG, then ~/.kube/config).
//
// The fallback is what makes the documented local lane real — gawk-admin
// requires Kubernetes by design (docs/42 §4.14), so "run it against kind"
// has to work without pretending to be a pod. It is deliberately NOT a
// configuration knob: the environment variable is the conventional mechanism,
// a flag would have to be plumbed through the chart to satisfy the
// carry-all-limits rule, and in a pod it would never be set.
//
// Failure here IS fatal, unlike an unreachable IdP: without the API server
// there is nowhere to write a Ban CR, and a portal whose kill button records
// a row nothing enforces is worse than one that refuses to start.
func restConfig() (*rest.Config, error) {
	if cfg, err := kube.InClusterConfig(); err == nil {
		return cfg, nil
	}
	rules := clientcmd.NewDefaultClientConfigLoadingRules()
	cfg, err := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{}).ClientConfig()
	if err != nil {
		return nil, fmt.Errorf("no in-cluster config and no usable kubeconfig: %w", err)
	}
	return cfg, nil
}

// podIdentity distinguishes leader-election candidates. POD_NAME is what the
// chart supplies through the downward API; the fallback keeps a laptop run
// from electing itself under an empty identity, which the election library
// rejects outright.
func podIdentity(getenv func(string) string) string {
	if name := getenv("POD_NAME"); name != "" {
		return name
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return "gawk-admin"
}

func newLogger(cfg config.Config) *slog.Logger {
	opts := &slog.HandlerOptions{Level: cfg.LogLevel}
	if cfg.LogFormat == "json" {
		return slog.New(slog.NewJSONHandler(os.Stderr, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stderr, opts))
}

// pruneActivity ages out ingested activity rows on the leader.
//
// Hourly, not on every write: the retention is a floor on what an operator can
// still look at, not a promise about the exact second a row disappears. It
// never touches moderation rows — the audit trail is the one thing in that
// table nobody is allowed to age out.
func pruneActivity(ctx context.Context, st *store.Store, retention time.Duration, log *slog.Logger) {
	if retention <= 0 {
		return
	}
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		n, err := st.PruneActivityEvents(ctx, time.Now().Add(-retention))
		if err != nil && ctx.Err() == nil {
			log.Warn("activity prune failed", "err", err)
		} else if n > 0 {
			log.Info("pruned activity events", "rows", n, "olderThan", retention.String())
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// busHealth avoids handing the API a typed nil: a nil *eventbus.Consumer in an
// interface field is a non-nil interface, and /relays would then render an
// empty bus section on a deployment that has no bus.
func busHealth(bus *eventbus.Consumer) api.BusHealth {
	if bus == nil {
		return nil
	}
	return bus
}
