package serve

import (
	"context"
	"log/slog"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
)

// leaseOpTimeout bounds one Lease write made from a hub hook.
const leaseOpTimeout = 5 * time.Second

// hubPeers are the subsystems the hub's hooks reach. A nil one is a feature
// that is off.
type hubPeers struct {
	coord     *cluster.Coordinator
	rooms     *roomsrv.Registry
	roomStore *roomcluster.Store
	pops      popsrv.Reservations
	bus       *eventbus.Publisher
	metrics   *metrics.ServerMetrics
}

// hubHooks connects the hub to its peers. It runs once every peer exists, so
// no hook has to ask whether its peer has been built yet.
func hubHooks(p hubPeers, log *slog.Logger) hub.Hooks {
	h := hub.Hooks{
		// A nil publisher's Publish and a nil *ServerMetrics are no-ops.
		OnEvent:       p.bus.Publish,
		OnOriginEnded: p.metrics.BroadcastEnded,
	}
	leaseOp := func(what, id string, op func(context.Context) error, attrs ...any) {
		ctx, cancel := context.WithTimeout(context.Background(), leaseOpTimeout)
		defer cancel()
		if err := op(ctx); err != nil {
			log.Warn(what+" failed", append([]any{"broadcast_id", id, "err", err}, attrs...)...)
		}
	}
	h.OnPublisherClosed = func(id string) {
		if p.coord != nil {
			leaseOp("lease grace stamp", id, func(ctx context.Context) error { return p.coord.EnterGrace(ctx, id) })
		}
		// The room's tile flips to "away".
		if p.rooms != nil {
			p.rooms.PublisherClosed(id)
		}
	}
	h.OnBroadcastExpired = func(id string) {
		if p.coord != nil {
			leaseOp("lease delete", id, func(ctx context.Context) error { return p.coord.Delete(ctx, id) })
		}
		if p.rooms != nil {
			p.rooms.BroadcastExpired(id)
		}
	}
	if p.coord != nil {
		// The origin stamps its Lease at stall onset and clears it on
		// recovery, so a room homed on another pod reads the tile away from
		// Lookup.
		h.OnPublisherStalled = func(id string, stalled bool) {
			leaseOp("lease stall stamp", id, func(ctx context.Context) error { return p.coord.SetStalled(ctx, id, stalled) }, "stalled", stalled)
		}
	}
	// A mint never draws a room's code, homed here or (in cluster mode) on
	// another pod, nor an ID reserved for a PoP (docs/76 item 14; the claim's
	// ErrReserved redraw is the backstop for a reservation the cache has not
	// seen). None of the three blocks: this runs under the hub's lock.
	h.IDReserved = func(id string) bool {
		if p.rooms != nil && p.rooms.Has(id) || p.roomStore != nil && p.roomStore.Known(id) {
			return true
		}
		return p.popOf(id) != ""
	}
	h.PopOf = p.popOf
	return h
}

// popOf is the PoP a broadcast is reserved for, and so published through; ""
// for none.
func (p hubPeers) popOf(id string) string {
	if p.pops == nil {
		return ""
	}
	pop, _ := p.pops.Owner(id)
	return pop
}
