package hub

import (
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// BroadcastEnd is one origin broadcast's lifetime, reported through
// Hooks.OnOriginEnded when its hub is removed. Duration runs from the hub's
// creation to its publisher's last disconnect, so the grace period is not
// counted; PeakViewers is the largest global viewer count the origin
// computed (stripe legs excluded).
type BroadcastEnd struct {
	Duration    time.Duration
	PeakViewers uint32
}

// handleGraceExpiry deletes the hub, shuts down viewers and records metrics.
func (r *Registry) handleGraceExpiry(id string, gen uint64) {
	r.expireBroadcast(id, func(b *broadcastHub) bool { return b.generation == gen })
}

// EndBroadcast force-expires a broadcast whose cluster Lease disappeared:
// local viewers get the terminal 4000 as if the local grace expired. A no-op
// when this pod has an ACTIVE publisher for the ID (a racing janitor must not
// kill a live broadcast) or doesn't know the ID.
func (r *Registry) EndBroadcast(id string) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	r.expireBroadcast(normID, func(*broadcastHub) bool { return true })
}

// EndBroadcastWithCode is EndBroadcast closing subscribers with code
// instead of 4000: an edge passing on its origin's 4014 (docs/79 D6), so its
// viewers wait for the code to come back rather than give up. 4006 has
// TerminateBroadcast, which also deposes a live publisher; this keeps
// EndBroadcast's guard.
func (r *Registry) EndBroadcastWithCode(id string, code uint32) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	reason := "broadcast ended"
	if code == uint32(wire.CloseCodeBroadcasterStopped) {
		reason = "broadcaster stopped"
	}
	r.removeBroadcast(normID, func(*broadcastHub) bool { return true }, false, code, reason)
}

// ExpireEdgeIfViewerless deletes an EDGE hub that has no local viewers — the
// linger-out path. An R74 PoP downlink leg (an internal subscriber, the only
// kind an edge hub ever has) counts as a viewer here: it is demand. Left in grace, the hub would keep satisfying
// CheckSubscribe, so a joiner would attach with no upstream pull behind it
// (EnsureEdge runs only on ErrNotFound) and later get a wrong terminal 4000.
// Atomic with Subscribe: returns true when the hub is gone, false when a
// viewer or publisher raced the linger window. Origin hubs are never expired
// here.
func (r *Registry) ExpireEdgeIfViewerless(id string) bool {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return true
	}
	if r.expireBroadcast(normID, func(b *broadcastHub) bool {
		return b.edge && len(b.subs) == 0
	}) {
		return true
	}
	r.mu.Lock()
	_, exists := r.hubs[normID]
	r.mu.Unlock()
	return !exists
}

// TerminateBroadcast force-expires a broadcast the operator has banned
// (docs/42 §4.3) — the ONLY entry point that may kill a LIVE broadcast, and
// the only one that closes subscribers with something other than 4000.
//
// It differs from every other expiry path only in ignoring the
// publisherActive guard (which stops a racing janitor killing a live
// broadcast); the rest is the shared expiry body, deliberately not
// duplicated. It closes, with code, the publisher and every subscriber. The
// transport closes its own publisher session too, on purpose: an EDGE hub's
// publisher is an upstream pull the transport's session map doesn't know.
//
// Idempotent: on a pod without the broadcast it returns false, so it is safe
// to run on every pod from one informer event.
func (r *Registry) TerminateBroadcast(id string, code uint32, reason string) bool {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return false
	}
	return r.removeBroadcast(normID, func(*broadcastHub) bool { return true },
		true, code, reason)
}

// expireBroadcast removes the hub when it exists, has no active publisher and
// passes ok, closing subscribers with the terminal 4000. Returns whether the
// hub was removed.
func (r *Registry) expireBroadcast(id string, ok func(*broadcastHub) bool) bool {
	return r.removeBroadcast(id, ok, false, uint32(wire.CloseCodeBroadcastEnded), "broadcast ended")
}

// removeBroadcast is the shared body of every hub removal. force skips the
// publisherActive guard (admin kill only — see TerminateBroadcast); code and
// reason are what every subscriber's session is closed with.
func (r *Registry) removeBroadcast(id string, ok func(*broadcastHub) bool, force bool, code uint32, reason string) bool {
	r.mu.Lock()
	b, exists := r.hubs[id]
	if !exists || (!force && b.publisherActive) || !ok(b) {
		r.mu.Unlock()
		return false
	}

	delete(r.hubs, id)

	end := b.endSummaryLocked()

	// Depose a live publisher (force path only), as TakeOverPublish does, so
	// its deferred Close can't arm a grace timer on a deleted hub or stamp a
	// Lease this expiry is about to delete.
	var deposed SessionCloser
	if old := b.publisher; b.publisherActive && old != nil {
		old.closed = true
		deposed = old.conn
	}
	b.publisherActive = false
	b.publisherSessionID = ""
	r.setPublisherKindLocked(b, "")
	b.publisher = nil

	r.folded.add(&b.Counters)
	r.foldIngressLocked(b)

	// A pending grace timer must not fire against the next hub registered
	// under this ID (EndBroadcast can expire ahead of the timer).
	if b.graceTimer != nil {
		b.graceTimer.Stop()
		b.graceTimer = nil
	}
	b.graceStart = time.Time{}

	// Purge everything that could replay this broadcast's media, under the
	// lock and before anyone is closed: a live publisher's ingest goroutine
	// still holds b, and DVR cursors still hold the ring, which would replay
	// banned content to a not-yet-closed subscriber.
	b.purgeReplayLocked()

	var subs []*Subscriber
	for s := range b.subs {
		// Still-live subscribers' counts are NOT folded here: their drains may
		// still be dropping. Subscriber.Close folds them into the registry
		// totals once drain has finished.
		subs = append(subs, s)
	}
	edge := b.edge
	r.mu.Unlock()

	msg := "broadcast expired and garbage collected"
	switch {
	case force:
		msg = "broadcast terminated"
	case code == uint32(wire.CloseCodeBroadcasterStopped):
		msg = "broadcast stopped by its publisher"
	}
	r.log.Info(msg, "broadcast_id", id,
		"subscribers", len(subs), "publisher_closed", deposed != nil, "close_code", code)

	// The publisher first, so no new media arrives mid-teardown. Outside the
	// lock, like every session close in this package. The relay never sends
	// 4014 to a publisher (wire.go): that is the publisher's own word for
	// stopping. One whose broadcast is stopped for it reads 4000.
	if deposed != nil {
		pubCode, pubReason := code, reason
		if code == uint32(wire.CloseCodeBroadcasterStopped) {
			pubCode, pubReason = uint32(wire.CloseCodeBroadcastEnded), "broadcast ended"
		}
		_ = deposed.CloseWithError(pubCode, pubReason)
	}

	// Then EVERY subscriber kind: viewers, internal edge sessions (so
	// downstream pods tear down too) and stripe legs. One loop, one code
	// — a second copy for a second code is how the two drift.
	//
	// R89 (docs/93 §5.2): a camera's subscribers never read 4000 for the
	// camera's own end. On a camera viewer session 4000 means only that the
	// viewer's access was revoked (transport/camera.go), so every expiry
	// that would say 4000 (the grace, a Lease gone, the stall kick) says
	// 4014, camera ended, instead. The publisher above keeps 4000: a camera
	// never reconnects (D6).
	subCode, subReason := code, reason
	if b.cameraRoom != "" && code == uint32(wire.CloseCodeBroadcastEnded) {
		subCode, subReason = uint32(wire.CloseCodeBroadcasterStopped), "camera ended"
	}
	for _, s := range subs {
		_ = s.sender.CloseWithError(subCode, subReason)
		s.Close()
	}

	// ORIGIN hubs only: an edge's expiry deleting the origin's Lease would
	// kill the broadcast fleet-wide.
	if !edge && r.opts.Hooks.OnBroadcastExpired != nil {
		r.opts.Hooks.OnBroadcastExpired(id)
	}
	if end != nil && r.opts.Hooks.OnOriginEnded != nil {
		r.opts.Hooks.OnOriginEnded(*end)
	}
	// Origin only, like the lease delete above. The reason comes from the
	// CLOSE CODE, not from `force`: the stall sweep also removes forcefully,
	// and calling that a kill would report an automatic timeout as
	// enforcement — the one reason a consumer is expected to escalate. 4006
	// is the operator's, and only the operator's.
	if !edge {
		r.busEnded(id, cameraKind(b), busEndedReason(code))
	}
	return true
}

// endSummaryLocked reports an origin broadcast's lifetime for OnOriginEnded,
// or nil for an edge hub or a broadcast that never had a publisher. Its
// active life ends at its publisher's last disconnect, or now if a forced
// removal deposes a live one. Caller holds r.mu.
func (b *broadcastHub) endSummaryLocked() *BroadcastEnd {
	if b.edge || (!b.publisherActive && b.publisherLeftAt.IsZero()) {
		return nil
	}
	endAt := b.publisherLeftAt
	if b.publisherActive {
		endAt = time.Now()
	}
	return &BroadcastEnd{
		Duration:    max(endAt.Sub(b.startedAt), 0),
		PeakViewers: max(b.peakViewers, b.globalViewersLocked()),
	}
}

// endReplaySessionLocked is the publisher session boundary for everything a
// joiner could be served from: the join primes go, and the DVR ring starts no
// joiner on a GOP of the session that ended. Caller holds r.mu.
func (b *broadcastHub) endReplaySessionLocked() {
	b.primes = primes{}
	if b.dvr != nil {
		b.dvr.EndSession()
	}
}

// purgeReplayLocked drops everything that could replay this broadcast's
// media: the join primes and the DVR rings. Removal calls it so a
// not-yet-closed subscriber can't be fed (possibly banned) content from a
// deleted hub. Caller holds r.mu.
func (b *broadcastHub) purgeReplayLocked() {
	b.primes = primes{}
	// Emptied, not only dropped: each DVR subscriber holds the ring itself
	// and drains it until its own turn in removeBroadcast's close loop.
	if b.dvr != nil {
		b.dvr.Purge()
	}
	if b.dvrAudio != nil {
		b.dvrAudio.Purge()
	}
	b.dvr = nil
	b.dvrAudio = nil
}

// busEndedReason maps a removal's close code to the broadcast.ended reason
// (removeBroadcast's call site says why it is the code and not `force`).
func busEndedReason(code uint32) string {
	switch code {
	case uint32(wire.CloseCodeTerminatedByOperator):
		return events.BroadcastEndedKilled
	case uint32(wire.CloseCodeBroadcasterStopped):
		return events.BroadcastEndedStopped
	}
	return events.BroadcastEndedGC
}
