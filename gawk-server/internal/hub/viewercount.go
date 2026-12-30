package hub

import (
	"context"
	"math"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// ViewerCountInterval paces the viewer-count pump (docs/23): one
// recompute-and-emit pass per tick, so a reconnect storm can never emit more
// than 1/s/broadcast. ViewerCountKeepalive bounds how long an *unchanged*
// count goes unrepeated: datagrams are lossy, and the re-emit repairs a
// dropped update (new joiners are covered by the join-prime cache). Exported
// because the transport's edge pump reports upstream on the same discipline.
const (
	ViewerCountInterval  = time.Second
	ViewerCountKeepalive = 5 * time.Second
)

// edgeGlobalViewersLocked is an edge hub's view of G: the cached ViewerCount
// datagram its origin last sent. Until one arrives the local human count
// stands in: an undercount that heals within a pump tick, never a 0 while
// someone here is watching. Caller holds r.mu.
func (b *broadcastHub) edgeGlobalViewersLocked() int {
	if b.cachedViewerCount != nil {
		if g, err := wire.ParseViewerCount(b.cachedViewerCount); err == nil {
			return int(g)
		}
	}
	return b.externalHumansLocked()
}

// externalHumansLocked counts the watching humans on this hub: external
// subscribers minus stripe legs. Caller holds r.mu.
func (b *broadcastHub) externalHumansLocked() int {
	n := 0
	for s := range b.subs {
		if !s.internal && !s.stripeLeg {
			n++
		}
	}
	return n
}

// externalSubsLocked counts local viewers (internal edge sessions excluded).
// Caller holds r.mu.
func (b *broadcastHub) externalSubsLocked() int {
	n := 0
	for s := range b.subs {
		if !s.internal {
			n++
		}
	}
	return n
}

// globalViewersLocked computes an origin hub's global viewer count G
// (docs/23): local real viewers plus each attached edge's last-reported
// downstream count (0 until it reports — a brief undercount). Edge sessions
// and stripe legs are never counted themselves. Caller holds r.mu.
func (b *broadcastHub) globalViewersLocked() uint32 {
	g := uint64(0)
	for s := range b.subs {
		if s.internal {
			g += s.downstreamViewers.Load()
		} else if !s.stripeLeg {
			g++
		}
	}
	if g > math.MaxUint32 {
		g = math.MaxUint32
	}
	return uint32(g)
}

// PumpViewerCounts runs one tick of the count pump (docs/23): for every
// ORIGIN hub it computes the global viewer count G and — when G changed
// since the last emit or the keepalive elapsed — builds the ViewerCount
// datagram once, caches it, fans it to every subscriber (local viewers and
// edge sessions alike) and pushes it to the publisher. Edge hubs only
// report to the bus: they receive G from upstream and forward it. Exported
// as the test seam; RunViewerCountPump drives it on the production cadence.
func (r *Registry) PumpViewerCounts(now time.Time) {
	type push struct {
		send  func([]byte)
		dgram []byte
	}
	var pushes []push
	r.mu.Lock()
	for _, b := range r.hubs {
		// An *away* publisher is deliberately NOT skipped: its viewers stay
		// attached through the grace period, and this count is then the only
		// app-layer traffic they get — without it a client cannot tell "my
		// session died silently" from "the broadcaster stepped away".
		// The bus hears from BOTH roles, unlike the datagram fan-out: only an
		// edge knows its local viewers, only the origin the fleet-wide number.
		// The bus publisher coalesces both, so this is cheap on every tick.
		local := b.externalHumansLocked()
		if b.edge {
			r.busViewers(b.id, cameraKind(b), local, 0, true)
			continue
		}
		g := b.globalViewersLocked()
		b.peakViewers = max(b.peakViewers, g)
		r.busViewers(b.id, cameraKind(b), local, int(g), false)
		if b.viewerCountEverEmitted && g == b.lastViewerCount &&
			now.Sub(b.lastViewerCountEmitAt) < ViewerCountKeepalive {
			continue
		}
		b.lastViewerCount = g
		b.lastViewerCountEmitAt = now
		b.viewerCountEverEmitted = true
		dgram := wire.AppendViewerCount(nil, g)
		b.cacheAndFanViewerCountLocked(dgram)
		if p := b.publisher; p != nil && p.send != nil {
			pushes = append(pushes, push{send: p.send, dgram: dgram})
		}
	}
	r.mu.Unlock()

	// The publisher pushes are network I/O, so off the registry lock.
	for _, p := range pushes {
		p.send(p.dgram)
	}
}

// RunViewerCountPump ticks PumpViewerCounts every ViewerCountInterval until
// ctx ends. Started explicitly from main, never from NewRegistry, so tests
// stay goroutine-free and drive ticks directly.
func (r *Registry) RunViewerCountPump(ctx context.Context) {
	t := time.NewTicker(ViewerCountInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			r.PumpViewerCounts(now)
			r.SweepStalledPublishers(now)
		}
	}
}

// totalExternalSubsLocked counts local viewers across all hubs. Caller holds r.mu.
func (r *Registry) totalExternalSubsLocked() int {
	n := 0
	for _, b := range r.hubs {
		n += b.externalSubsLocked()
	}
	return n
}

// cacheAndFanViewerCountLocked caches a copy of one ViewerCount datagram and
// fans it out to local viewers AND edge sessions (which forward it down).
// Caller holds r.mu.
func (b *broadcastHub) cacheAndFanViewerCountLocked(dgram []byte) {
	msg := make([]byte, len(dgram))
	copy(msg, dgram)
	b.cachedViewerCount = msg
	b.fanOutLocked(msg)
}
