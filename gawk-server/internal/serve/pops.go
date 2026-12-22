package serve

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrc"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
)

// wirePops builds the home side of R74 PoP relays (docs/76) when -pops is
// on, over the Pop source (the CRs in cluster mode, else -pops-file) and its
// status writer, and installs it on the server. Run calls it after
// wireSubsystems, so the cluster and the ban source it reads are wired. It
// returns the manager (nil with -pops off) for the admin and telemetry
// routes.
func wirePops(ctx context.Context, w Wired, log *slog.Logger) (*popsrv.Manager, error) {
	cfg := w.Cfg
	if !cfg.Pops {
		return nil, nil
	}
	src, status, err := popSource(ctx, w.Env, cfg, log)
	if err != nil {
		return nil, err
	}
	pod, podAddr := popPodIdentity(w.Env, cfg)
	o := popsrv.Options{
		Pod:             pod,
		PodAddr:         podAddr,
		Source:          src,
		Status:          status,
		Coord:           w.Coord,
		Registry:        w.Registry,
		HomeOrigin:      HomeOrigin(cfg),
		HomeRooms:       cfg.Rooms,
		ScreeningNotice: cfg.ScreeningNotice,
		Reservations:    w.Reservations,
		Bans:            w.Bans,
		DemandTimeout:   cfg.PopDemandTimeout,
		OfferDefer:      cfg.PopOfferDefer,
		Telemetry: popsrv.TelemetryOptions{
			Key:              cfg.TelemetryKey,
			ReportIntervalMs: w.Server.TelemetryReportIntervalMs(),
			AdvertiseURL:     cfg.TelemetryAdvertiseURL,
			ServesDownlink:   w.Server.PopServesDownlink,
		},
		Log: log,
	}
	if w.Rooms != nil {
		o.Wall = w.Server
	}
	if w.Prom != nil { // a nil *Registry in the interface would not be nil
		o.Prom = w.Prom
	}
	m := popsrv.New(ctx, o)
	w.Server.SetPopHome(m)
	log.Info("pop relays enabled", "source", popSourceName(cfg), "pod", pod, "home_origin", HomeOrigin(cfg))
	return m, nil
}

// popOfFor is hub.Options.PopOf on a -pops home: the PoP a broadcast is
// reserved for (and so published through), for the broadcast events'
// additive pop field. res is late-bound like popIDReserved's — cluster
// mode builds the set after the hub — and nil names none. Owner is
// non-blocking, as PopOf runs under the hub's lock.
func popOfFor(res func() popsrv.Reservations) func(string) string {
	return func(id string) string {
		r := res()
		if r == nil {
			return ""
		}
		pop, _ := r.Owner(id)
		return pop
	}
}

// popSource builds the Pop source and the matching status writer. An
// explicit -pops-file wins (a single-pod home: no shared status, so the
// lease and link live in memory); otherwise cluster mode reads the CRs.
func popSource(ctx context.Context, env *Env, cfg config.Config, log *slog.Logger) (popsrc.Source, popsrc.StatusWriter, error) {
	if cfg.PopsFile != "" {
		if cfg.ClusterMode {
			log.Warn("-pops-file set in cluster mode: PoP links are per pod and the lease is not shared; use the Pop CRs on a fleet")
		}
		src, err := popsrc.StartFile(ctx, cfg.PopsFile, log)
		if err != nil {
			return nil, nil, err
		}
		return src, popsrc.NewMemStatus(src), nil
	}
	if !cfg.ClusterMode {
		return nil, nil, fmt.Errorf("-pops requires -cluster-mode or -pops-file")
	}
	src, err := popsrc.StartK8s(ctx, env.Dynamic, env.Namespace, log)
	if err != nil {
		return nil, nil, err
	}
	return src, popsrc.NewK8sStatus(env.Dynamic, env.Namespace), nil
}

func popSourceName(cfg config.Config) string {
	if cfg.PopsFile != "" {
		return "file"
	}
	return "kubernetes"
}

// popPodIdentity names this pod in status.lease: the downward API's
// POD_NAME and POD_IP with the relay's port, else the hostname and -addr.
func popPodIdentity(env *Env, cfg config.Config) (pod, addr string) {
	addr = cfg.Addr
	if env.PodIP != "" {
		if a, err := env.advertise(cfg.Addr); err == nil {
			addr = a
		}
	}
	return env.identity(""), addr
}

// HomeOrigin is the home app origin a linked PoP is told (docs/76 item
// 11: its guests' "open at home" links): the first https:// entry of
// -allowed-origins, which on a deployment is the web app's origin. Empty
// when there is none (a dev home); the PoP then sends no origin in 0x18.
func HomeOrigin(cfg config.Config) string {
	for _, o := range cfg.AllowedOrigins {
		if strings.HasPrefix(o, "https://") {
			return o
		}
	}
	return ""
}
