package serve

import (
	"context"
	"log/slog"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/moderationsrc"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrc"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/transport"
	"github.com/Tuhis/gawk/gawk-server/moderation"
)

// startSources starts the sources that act on a connected relay: the bans
// and, in cluster mode, the Room CRs.
//
// They belong to the start phase and nowhere earlier. A pod cold-starting in
// a namespace that already holds Ban CRs gets Add events within
// milliseconds; they reach srv.HandleBanAdded -> terminate(), which reads the
// edge manager and, through the hub's hooks, the coordinator. Started before
// those were connected, that was a data race, and a kill in the window tore
// the broadcast down locally but never deleted its origin Lease: the rest of
// the fleet kept routing viewers to a dead origin. The room informer's first
// events call into the transport and the registry the same way.
func startSources(ctx context.Context, cfg config.Config, onBan func(moderation.Record), bans *moderation.Set, roomStore *roomcluster.Store, log *slog.Logger) error {
	if err := moderationsrc.Start(ctx, moderationsrc.Options{
		Source: cfg.ModerationSource,
		Set:    bans,
		Log:    log,
		// Wired for EVERY source and independently of -cluster-mode: each
		// pod acts on its own event.
		OnBanAdded: onBan,
	}); err != nil {
		return err
	}
	if roomStore != nil {
		go roomStore.Run(ctx)
	}
	return nil
}

// startRooms starts the registry's own loops and the static-room file.
func startRooms(ctx context.Context, cfg config.Config, srv *transport.Server, reg *roomsrv.Registry, coord *cluster.Coordinator, log *slog.Logger) error {
	// R79 (docs/80): the observer links, only with voice configured —
	// without a bridge the relay dials nothing and exports no voice metric.
	if cfg.VoiceConfigured() {
		vb, err := voiceBridgeOptions(cfg)
		if err != nil {
			return err
		}
		srv.StartVoice(ctx, vb)
	}
	// The refresh poll turns "no lease" into an expiry in cluster mode
	// (roomsrv.Store.Shared), so it must not run against a lease cache that
	// has not synced yet — an empty cache is not "no leases", and would
	// remove an adopted room's attachments.
	go func() {
		if coord != nil && !coord.WaitLeaseSync(ctx) {
			return
		}
		reg.RunRefresh(ctx)
	}()
	if cfg.RoomsFile == "" {
		return nil
	}
	return roomsrc.StartFile(ctx, cfg.RoomsFile, roomsrc.Options{Registry: reg, Log: log})
}
