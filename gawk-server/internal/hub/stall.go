package hub

import (
	"fmt"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// silentForLocked is how long the current publisher has sent no datagram
// (zero without an active publisher). Caller holds r.mu.
func (b *broadcastHub) silentForLocked(now time.Time) time.Duration {
	if !b.publisherActive || b.publisher == nil {
		return 0
	}
	return now.Sub(b.publisher.lastSeenTime())
}

// stalledLocked reports whether the publisher is connected but has sent no
// datagram for Options.PublisherStallTimeout (0 = never stalled). Caller
// holds r.mu. Edge hubs never stall: their "publisher" is an upstream pull
// whose liveness is the Lease.
func (b *broadcastHub) stalledLocked(now time.Time) bool {
	t := b.registry.opts.PublisherStallTimeout
	return t > 0 && !b.edge && b.silentForLocked(now) > t
}

// SweepStalledPublishers is the stall lifecycle, ticked with the viewer-count
// pump: logs a stall's onset once, reports each transition through
// OnPublisherStalled, and — only with Options.PublisherStallEnds — ends a
// broadcast stalled for BroadcastGrace with the terminal 4000, so the
// broadcaster does not resume-loop against a session that would stall again.
func (r *Registry) SweepStalledPublishers(now time.Time) {
	type kick struct {
		id     string
		silent time.Duration
	}
	type transition struct {
		id, kind string
		stalled  bool
	}
	// Asked again under the lock that removes the hub: the hooks below do
	// Kubernetes I/O, long enough for the broadcaster to come back.
	overdue := func(b *broadcastHub) bool {
		return r.opts.PublisherStallEnds && b.stalledLocked(now) && b.silentForLocked(now) >= r.opts.BroadcastGrace
	}
	var kicks []kick
	var transitions []transition
	r.mu.Lock()
	for id, b := range r.hubs {
		stalled := b.stalledLocked(now)
		if stalled != b.stalledReported && !b.edge {
			b.stalledReported = stalled
			transitions = append(transitions, transition{id: id, kind: cameraKind(b), stalled: stalled})
		}
		if !stalled {
			b.stalledSince = time.Time{}
			continue
		}
		silent := b.silentForLocked(now).Truncate(time.Second)
		if b.stalledSince.IsZero() {
			b.stalledSince = now
			if r.opts.PublisherStallEnds {
				b.log.Warn("publisher stalled: connected, no datagrams", "silent", silent, "ends_after", r.opts.BroadcastGrace)
			} else {
				b.log.Warn("publisher stalled: connected, no datagrams", "silent", silent)
			}
		}
		if overdue(b) {
			kicks = append(kicks, kick{id: id, silent: silent})
		}
	}
	r.mu.Unlock()
	if hook := r.opts.Hooks.OnPublisherStalled; hook != nil {
		for _, tr := range transitions {
			hook(tr.id, tr.stalled)
		}
	}
	// The same transitions onto the bus, so away/back cannot flap on the bus
	// without flapping in the fleet.
	for _, tr := range transitions {
		r.busStalled(tr.id, tr.kind, tr.stalled)
	}
	for _, k := range kicks {
		reason := fmt.Sprintf("no datagrams from the publisher for %s", k.silent)
		if r.removeBroadcast(k.id, overdue, true, uint32(wire.CloseCodeBroadcastEnded), reason) {
			r.log.Warn("stalled broadcast ended", "broadcast_id", k.id, "silent", k.silent)
		}
	}
}
