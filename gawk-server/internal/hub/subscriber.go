package hub

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Subscriber is one viewer's handle.
type Subscriber struct {
	hub    *broadcastHub
	sender Conn
	queue  chan []byte
	done   chan struct{}
	// folded closes when the first Close has folded the final counters; a
	// concurrent second Close waits on it, so no Close returns with this
	// subscriber's traffic missing from the counts.
	folded chan struct{}
	// The audio lane, so a parked video write can't freeze audio. Nil unless
	// the subscriber gets an audio carrier (see subscribeOpts).
	audioQueue chan []byte
	audioDone  chan struct{}
	// audioCar is that lane's carrier (carrier.go): written by
	// drainAudioSideband alone, cancelled by Close.
	audioCar audioCarrier

	// statsKey names this subscriber in /statusz subscriberDetails: random
	// per-session, never anything identifying or joinable.
	statsKey string
	// sessionID is the telemetry session handle (docs/33): the nonce of the
	// token this session was handed in its TelemetryHello. Empty when
	// telemetry is off or this is an edge session. Deliberately NOT derived
	// from statsKey (or vice versa): that would leak part of a bearer
	// credential into a public-ish JSON endpoint. Guarded by the registry lock.
	sessionID string
	// internal marks a downstream edge session: exempt from viewer
	// caps and counted as an edge, not an audience member.
	internal bool
	// reliable marks a resilient subscriber: drain writes records on per-GOP
	// carrier streams and never calls SendDatagram. Fixed at subscribe time.
	reliable bool
	// parityK is how many parity symbols this subscriber is SERVED, in every
	// delivery mode (docs/75 D11): 0 when it opted out or the fleet is off.
	// parityRequested is what the viewer ASKED for, for /statusz. Both stay 0
	// on an INTERNAL subscriber, which fanOutLocked exempts from the prefix.
	parityK         int
	parityRequested int

	// Striped delivery (docs/35 §5.1). stripeLeg marks one leg of a viewer's
	// stripe: it receives only the delta datagrams whose ordinal matches
	// stripeMember mod stripeN. Fixed at subscribe time. A leg counts against
	// the subscriber caps (the bound against a counterfeit leg flood) but
	// never in the viewer count.
	stripeLeg    bool
	stripeN      uint8
	stripeMember uint8
	// stripeUntil is the primary-suppression deadline (UnixNano; 0 = not
	// suppressed). Written by ApplyStripeState off the registry lock, read by
	// the fan-out under it — hence atomic. The deadline IS the TTL fail-open:
	// without a refresh, deltas resume by comparison alone. stripeNInfo is for
	// /statusz only.
	stripeUntil       atomic.Int64
	stripeNInfo       atomic.Uint32
	stripeTransitions atomic.Uint64
	// dvrStripe is a DVR primary's striped state (docs/91 D7), nil when
	// unstriped. One immutable value behind one pointer, because the drain
	// must never pair a width with another period's start or deadline
	// (dvrServesGop); stripeUntil and stripeNInfo above stay the live path's
	// and /statusz's.
	dvrStripe atomic.Pointer[dvrStripeState]
	// owner is the viewer-minted session-group token, empty on unowned
	// sessions. Read-only after subscribe — no lock.
	owner string
	// ownerKey is owner's /statusz stripeOwner (stripeOwnerKey), computed
	// once at subscribe so a stats poll adds no MAC under the registry
	// lock. Empty when owner is, and on a relay with striping off. Read-only.
	ownerKey string
	// legLastInbound is a stripe leg's liveness-lease stamp (UnixNano),
	// renewed by NoteLegAlive and read by legLeaseWatch — hence atomic.
	legLastInbound atomic.Int64

	// downstreamViewers is the local viewer count this INTERNAL (edge)
	// subscriber last reported up. Written lock-free by the read loop, summed
	// by the count pump under the registry lock — hence atomic.
	downstreamViewers atomic.Uint64

	// closed is set (atomically) by Close before it cancels the in-flight
	// keyframe stream; sendKeyframe reads it without the registry lock to avoid
	// opening a doomed stream.
	closed atomic.Bool

	dropped             atomic.Uint64
	sendErrors          atomic.Uint64
	egressDatagramBytes atomic.Uint64
	// Parity's share of egressDatagramBytes above, or of egressCarrierBytes on
	// carrier delivery — a slice of those totals, never a sibling of them.
	egressParityBytes   atomic.Uint64
	egressKeyframeBytes atomic.Uint64

	// Keyframe stream fan-out. kfMu guards kfCurrent + kfLastSeq; at most
	// one keyframe stream is ever in flight to a subscriber, and a stale send
	// (lower seq) is skipped so a late prime can't supersede a live keyframe.
	kfMu          sync.Mutex
	kfCurrent     KeyframeStream
	kfLastSeq     uint64
	kfWriters     sync.WaitGroup
	keyframesSent atomic.Uint64
	// Consecutive OpenKeyframeStream failures (guarded by kfMu); reset on any
	// successful open. Crossing KeyframeOpenFailEvictThreshold evicts the
	// subscriber; evicting latches so it fires exactly once.
	kfConsecOpenFailed int
	// Consecutive keyframes whose stream opened but whose write stalled out
	// (guarded by kfMu); reset on any delivered keyframe, untouched by a
	// superseded one. Crossing KeyframeSlowEvictThreshold evicts the
	// subscriber.
	kfConsecSlow int
	// Consecutive OpenCarrierStream failures (guarded by kfMu); reset on any
	// successful carrier open, deliberately NOT by a keyframe open (see
	// CarrierOpenFailEvictThreshold). Grows at GOP cadence, not record cadence.
	carConsecOpenFailed int
	evicting            bool
	// Undeliverable-video tracking (docs/24 finding 19), guarded by kfMu.
	// undelivered counts consecutive keyframe hand-offs that put zero bytes
	// on the wire and undeliveredSince is the oldest one's hand-off time; a
	// hand-off that moved any byte zeroes both. kfNewestID is the newest
	// handed-off keyframe, the one a notice names; undeliverableNoticeAt is
	// the last notice, for UndeliverableNoticeInterval, and episodeNotices
	// counts this episode's against UndeliverableMaxNotices.
	undelivered           int
	undeliveredSince      time.Time
	kfNewestID            uint32
	undeliverableNoticeAt time.Time
	episodeNotices        int
	undeliverableNotices  atomic.Uint64
	// Keyframe drops by cause; keyframeDrops() snapshots them.
	kfDroppedSuperseded atomic.Uint64
	kfDroppedSlow       atomic.Uint64
	kfDroppedBandwidth  atomic.Uint64
	kfDroppedOpenFailed atomic.Uint64

	// Reliable carrier fan-out. carRotations is bumped per fanned-out
	// keyframe; the drain rotates its carrier when it sees a new value. carMu
	// guards carCurrent, otherwise owned by the drain; Close cancels it under
	// carMu to unblock a stalled write (CancelWrite is safe alongside Write).
	carRotations atomic.Uint64
	carMu        sync.Mutex
	carCurrent   KeyframeStream

	// PoP leg (docs/76 item 18, leg.go). leg is set on every SubscribeLeg
	// subscriber; legCarrier selects the leg writer. Read-only after
	// subscribe. Under carMu: legFinishing is the superseded carrier still
	// finishing and legFinishStop its reset timer; legWriting says the drain
	// is inside a carrier Write, which a rotation abandons. legKfID is the
	// newest fanned-out keyframe's frameID (legKfValid set), read lock-free
	// by the drain's stale check.
	leg           bool
	legCarrier    bool
	legOpts       LegOptions
	legFinishing  KeyframeStream
	legFinishStop func() bool
	legWriting    bool
	legKfID       atomic.Uint64
	// The rotation whose GOP a queue overflow declared dead, stored as
	// generation+1 so zero means "none". Used under registry.mu; a rotation
	// moves past it, so it needs no reset.
	carDeadRotation atomic.Uint64

	// DVR state (docs/26). dvr non-nil selects the cursor drain over the
	// queue drain; dvrCursor is owned by that goroutine alone after subscribe.
	dvr           *DVRRing
	dvrCursor     DVRCursor
	dvrBufferMs   int
	dvrStop       chan struct{}
	dvrResyncs    atomic.Uint64
	dvrLagMs      atomic.Int64
	dvrProgressAt atomic.Int64
	dvrCursorAtMs atomic.Int64
	dvrPace       *dvrPacer
	dvrAudio      *DVRAudioRing
	dvrAudioCur   DVRAudioCursor
	dvrAudioCar   audioCarrier
	dvrGopSeq     atomic.Int64
	// dvrFailing is set by a failed stream open or write and cleared by the
	// next progress. Owned by the video drain. While set, skipping another
	// connection's GOP is not counted as idleness (dvrSkipGop).
	dvrFailing bool
	// dvrDrain is a draining DVR leg's drain point, nil while not draining.
	// Set once by drainDVRLeg, whose winning CompareAndSwap alone closes
	// dvrDrainSig to wake a parked drain loop.
	dvrDrain    atomic.Pointer[dvrDrainPoint]
	dvrDrainSig chan struct{}

	carrierStreams        atomic.Uint64
	carrierRecords        atomic.Uint64
	carrierRecordsDropped atomic.Uint64
	carrierQueueOverflow  atomic.Uint64
	egressCarrierBytes    atomic.Uint64
}

// keyframeDrops snapshots the per-cause drop atomics.
func (s *Subscriber) keyframeDrops() KeyframeDrops {
	return KeyframeDrops{
		Superseded: s.kfDroppedSuperseded.Load(),
		Slow:       s.kfDroppedSlow.Load(),
		Bandwidth:  s.kfDroppedBandwidth.Load(),
		OpenFailed: s.kfDroppedOpenFailed.Load(),
	}
}

func (s *Subscriber) enqueueLocked(dgram []byte) {
	// Audio takes its own lane on a reliable subscriber: sharing the video
	// queue would freeze every audio packet behind a parked carrier write.
	// A DVR subscriber reads its video and parity from the ring at its own
	// cursor, so the queue — which it drains as sideband datagrams — would
	// only duplicate them. Everything else still rides the queue.
	if s.dvr != nil && isCarrierMediaDatagram(dgram) {
		return
	}
	if s.dvrAudio != nil && isAudioDatagram(dgram) {
		return
	}
	if s.audioQueue != nil && isAudioDatagram(dgram) {
		select {
		case s.audioQueue <- dgram:
		default:
			// Drop-newest, exactly like the datagram drain's queue: this lane
			// ends in SendDatagram, which never parks, so a full queue means a
			// wedged session rather than a slow write.
			s.dropped.Add(1)
		}
		return
	}
	// A holed GOP is beyond saving, so shed its tail at the door until the
	// next rotation (bumped by the fan-out, so this clears even while the
	// drain is parked). Media only — the deltas and their parity: control
	// traffic must still get through.
	if s.reliable && isCarrierMediaDatagram(dgram) {
		if s.carDeadRotation.Load() == s.carRotations.Load()+1 {
			s.carrierRecordsDropped.Add(1)
			return
		}
	}
	select {
	case s.queue <- dgram:
		return
	default:
	}
	// The queue is full; which datagram to shed depends on the sink.
	if !s.reliable {
		// Datagram viewer: drop-newest; it is loss-tolerant.
		s.dropped.Add(1)
		return
	}
	// Reliable carrier: this overflow already costs the viewer a freeze to
	// the next keyframe, so mark the GOP dead and drop the newcomer. Not
	// drop-oldest (docs/24): the GOP-level mark leaves the drain idle for the
	// next keyframe instead of writing records nobody will decode.
	s.carDeadRotation.Store(s.carRotations.Load() + 1)
	s.carrierRecordsDropped.Add(uint64(s.purgeQueuedDeltasLocked()))
	// One overflow event per dead GOP, not one per shed packet. It gets its
	// own reason bucket because it holes a stream the viewer is told is
	// reliable, a different failure from a slow datagram viewer's. It still
	// counts in `dropped` (a slice of that budget, so queue_full stays
	// derivable by subtraction); the shed tail counts only in
	// carrierRecordsDropped, which keeps that subtraction honest.
	s.dropped.Add(1)
	s.carrierQueueOverflow.Add(1)
}

// purgeQueuedDeltasLocked empties the already-queued video deltas (and their
// parity) of a GOP that has just been declared dead, returning how many it discarded, so the drain
// doesn't work through a full queue of records the viewer will discard.
// Control datagrams are put back in order: above all the ViewerCount
// keepalive must survive, since a viewer's dead-session watchdog reads it as
// proof its session is alive.
//
// Caller holds registry.mu: enqueueLocked is the sole sender and the drain
// only removes, so re-enqueuing always fits. Sends stay non-blocking anyway —
// fan-out must never block under the lock.
func (s *Subscriber) purgeQueuedDeltasLocked() int {
	queued := len(s.queue)
	if queued == 0 {
		return 0
	}
	purged := 0
	keep := make([][]byte, 0, queued)
drain:
	for range queued {
		select {
		case d := <-s.queue:
			if isCarrierMediaDatagram(d) {
				purged++
				continue
			}
			keep = append(keep, d)
		default:
			break drain
		}
	}
	for _, d := range keep {
		select {
		case s.queue <- d:
		default:
		}
	}
	return purged
}

func (s *Subscriber) drain() {
	defer close(s.done)
	if s.dvr != nil {
		// The queue still carries this subscriber's control traffic; a
		// separate goroutine drains it so neither can stall the other. A DVR
		// leg's queue stays empty: control rides the primary (docs/91 D5).
		// Both are joined before s.done closes: Close folds this subscriber's
		// counters once the drains have finished, and these count too.
		var side sync.WaitGroup
		if !s.stripeLeg {
			side.Go(s.drainControlSideband)
		}
		if s.dvrAudio != nil {
			side.Go(s.drainDVRAudio)
		}
		s.drainDVR()
		side.Wait()
		return
	}
	if s.legCarrier {
		s.drainLeg()
		return
	}
	if s.reliable {
		s.drainReliable()
		return
	}
	for dgram := range s.queue {
		if !s.chargeEgress(len(dgram)) {
			continue
		}
		if err := s.sender.SendDatagram(dgram); err != nil {
			s.sendErrors.Add(1)
			continue
		}
		s.egressDatagramBytes.Add(uint64(len(dgram)))
		// Parity's share, counted where the bytes actually left. A SLICE of
		// egressDatagramBytes: exposing it as another egress_bytes_total{kind}
		// would look like a partition and double-count on sum.
		if isParityDatagram(dgram) {
			s.egressParityBytes.Add(uint64(len(dgram)))
		}
	}
}

// drainReliable is the reliable-delivery drain (docs/24): every dequeued
// datagram is written as a length-prefixed record onto the current carrier.
// The keyframe fan-out rotates the carrier per GOP; a carrier whose write
// fails or times out is cancelled and its GOP's remaining records dropped —
// drops-over-stalls at GOP granularity.
func (s *Subscriber) drainReliable() {
	defer s.retireCarrier()
	var carSeen uint64
	carDead := false
	var scratch []byte
	for dgram := range s.queue {
		// Audio never rides the VIDEO carrier; enqueueLocked diverts it to
		// its own lane, so this branch is an unreachable safety net. It must
		// stay a *datagram* one: the audio carrier belongs to
		// drainAudioSideband's goroutine, and writing it here would race.
		if isAudioDatagram(dgram) {
			s.sendSidebandDatagram(dgram)
			continue
		}
		if rot := s.carRotations.Load(); rot != carSeen {
			// A keyframe fanned out since the last record: this GOP's carrier
			// is done. Retire it and start the next one lazily below.
			s.retireCarrier()
			carSeen = rot
			carDead = false
		}
		if carDead || s.closed.Load() {
			s.carrierRecordsDropped.Add(1)
			continue
		}
		// Charge the egress cap for exactly the bytes about to go out (plus
		// the prologue on a lazy open), after the drop decisions above.
		needsOpen := s.currentCarrier() == nil
		framed, n, ok := frameCarrierRecord(dgram, &scratch, needsOpen)
		if !ok {
			// Unreachable for queue datagrams; count rather than crash the
			// drain if the invariant ever breaks.
			s.carrierRecordsDropped.Add(1)
			continue
		}
		if !s.chargeEgress(n) {
			continue
		}
		// One deadline shared by the lazy open's prologue and the record.
		deadline := time.Now().Add(s.hub.registry.opts.carrierWriteTimeout())
		if needsOpen && !s.openCarrier(deadline) {
			carDead = true
			s.carrierRecordsDropped.Add(1)
			continue
		}
		if !s.writeCarrier(framed, deadline) {
			carDead = true
			s.carrierRecordsDropped.Add(1)
			continue
		}
		s.noteCarrierRecord(dgram, framed)
	}
}

// noteCarrierParity counts a parity record written to a carrier into
// egressParityBytes, framed as it went out (docs/75 D11): there it is a share
// of egressCarrierBytes, as on the datagram path it is a share of
// egressDatagramBytes.
func (s *Subscriber) noteCarrierParity(dgram []byte, framed int) {
	if isParityDatagram(dgram) {
		s.egressParityBytes.Add(uint64(framed))
	}
}

// drainAudioSideband is the second drain: audio only, onto an audio carrier
// of its own, so audio never inherits drainReliable's write stalls.
func (s *Subscriber) drainAudioSideband() {
	defer close(s.audioDone)
	defer s.audioCar.retire(s)
	var scratch []byte
	for dgram := range s.audioQueue {
		if s.closed.Load() {
			continue // drain the channel without writing to a dead session
		}
		framed, n, ok := frameCarrierRecord(dgram, &scratch, !s.audioCar.up())
		if !ok {
			s.carrierRecordsDropped.Add(1)
			continue
		}
		if !s.chargeEgress(n) {
			continue
		}
		if !s.audioCar.write(s, framed) {
			s.carrierRecordsDropped.Add(1)
		}
	}
}

// isAudioDatagram reports whether a fanned-out datagram belongs to the audio
// lane (frame or config). A peek failure can't happen for queued datagrams,
// which were validated before relaying.
func isAudioDatagram(dgram []byte) bool {
	_, typ, err := wire.PeekType(dgram)
	return err == nil && (typ == wire.TypeAudioFrame || typ == wire.TypeAudioConfig)
}

// sendSidebandDatagram delivers a datagram over the unreliable datagram path
// directly, bypassing the queue — byte-for-byte the normal drain's
// per-datagram handling (bandwidth charge, send, egress + error counters).
// Its callers: a DVR subscriber's control sideband, the VideoUndeliverable
// notice (any mode), and the unreachable-safety-net for audio that somehow
// reaches the reliable video drain.
func (s *Subscriber) sendSidebandDatagram(dgram []byte) {
	if !s.chargeEgress(len(dgram)) {
		return
	}
	if err := s.sender.SendDatagram(dgram); err != nil {
		s.sendErrors.Add(1)
		return
	}
	s.egressDatagramBytes.Add(uint64(len(dgram)))
}

// evict closes an unreachable subscriber's session and removes it from the
// hub (docs/14). The close code is non-terminal: a live client's
// reconnect gets a fresh session (and fresh stream credit); a zombie simply
// stops costing fan-out work. Fired at most once per subscriber (the
// `evicting` latch) from its own goroutine.
func (s *Subscriber) evict() {
	s.hub.log.Warn("evicting unreachable subscriber: keyframe stream opens failing persistently",
		"subscriber", s.statsKey, "consecutive_open_failures", KeyframeOpenFailEvictThreshold)
	s.closeUnresponsive()
}

// evictStalled is the same eviction for a subscriber whose keyframe streams
// open fine but never drain. Logged
// separately from evict(): the two causes want different first questions of an
// operator — exhausted stream credit vs. a wedged stream/flow-control path on a
// session that is still happily taking datagrams.
func (s *Subscriber) evictStalled() {
	s.hub.log.Warn("evicting unreachable subscriber: keyframe stream writes stalling persistently",
		"subscriber", s.statsKey, "consecutive_slow_keyframes", KeyframeSlowEvictThreshold)
	s.closeUnresponsive()
}

func (s *Subscriber) closeUnresponsive() {
	_ = s.sender.CloseWithError(uint32(wire.CloseCodeSubscriberUnresponsive), "subscriber unresponsive")
	s.Close()
}

// waitAudioDrain blocks until the audio sideband drain has exited. A no-op on
// datagram subscribers, which have no second lane.
func (s *Subscriber) waitAudioDrain() {
	if s.audioDone != nil {
		<-s.audioDone
	}
}

// Close removes the subscriber and stops its drain loop.
func (s *Subscriber) Close() {
	b := s.hub
	r := b.registry
	r.mu.Lock()
	if s.closed.Load() {
		r.mu.Unlock()
		<-s.folded
		return
	}
	s.closed.Store(true)
	delete(b.subs, s)
	// A closing primary takes its stripe legs with it (docs/35 §14): this is
	// the single funnel every primary end passes
	// through — eviction, clean session end, abrupt death — so collecting
	// here is what makes the reap hold regardless of the cause. Collected
	// under the lock, closed outside it below.
	orphanedLegs := s.orphanedLegsLocked()
	if s.dvr != nil {
		b.freeUnusedDVRLocked()
	}
	close(s.queue)
	if s.audioQueue != nil {
		close(s.audioQueue)
	}
	if s.dvrStop != nil {
		// The DVR drain blocks on the ring rather than on the queue, so
		// closing the queue does not release it — this does.
		close(s.dvrStop)
	}
	r.mu.Unlock()

	s.reapLegs(orphanedLegs)

	// Cancel any in-flight keyframe stream and wait for its writer to finish,
	// outside the registry lock (stream ops must never hold it).
	s.kfMu.Lock()
	if s.kfCurrent != nil {
		s.kfCurrent.CancelWrite()
		s.kfCurrent = nil
	}
	s.kfMu.Unlock()
	s.kfWriters.Wait()

	// Cancel the current carrier so a drain blocked in a record write
	// unblocks now instead of waiting out its write deadline; the backlog it
	// then consumes is dropped (drain checks closed before opening anew).
	s.carMu.Lock()
	if s.carCurrent != nil {
		s.carCurrent.CancelWrite()
		s.carCurrent = nil
	}
	s.legCancelFinishingLocked()
	s.carMu.Unlock()
	// The audio lanes too: Close waits for their drains below.
	s.audioCar.cancel()
	s.dvrAudioCar.cancel()

	<-s.done
	// Both drains must be finished before the fold below: the audio lane keeps
	// its own drop/send-error/egress counters, and folding while it still runs
	// loses whatever it does next.
	s.waitAudioDrain()

	// Fold the final counters only after drain has finished: drain keeps
	// consuming (and bandwidth-dropping) the queued backlog after the queue
	// closes, so folding any earlier loses those drops. The hub may itself
	// have been GC'd by now — credit the registry totals then.
	final := s.counters()
	r.mu.Lock()
	b.sinkLocked().add(&final)
	r.mu.Unlock()
	close(s.folded)
}

// freeUnusedDVRLocked drops the hub's rings once no subscriber reads them
// (docs/26 Decision 11: freed with the last DVR subscriber), so a broadcast
// one viewer briefly buffered stops copying every datagram into a ring. A
// later DVR joiner allocates a fresh one, seeded from the cached keyframe.
// Requires Registry.mu.
func (b *broadcastHub) freeUnusedDVRLocked() {
	if b.dvr == nil {
		return
	}
	for s := range b.subs {
		if s.dvr != nil {
			return
		}
	}
	b.dvr = nil
	b.dvrAudio = nil
}

// RecordDownstreamViewers stores an edge's reported local viewer count,
// from the origin's internal-subscribe read loop — the ONLY place a
// client-sent ViewerCount is trusted, because the peer there is a
// PSK-authenticated, generation-fenced edge (docs/23).
func (s *Subscriber) RecordDownstreamViewers(count uint32) {
	s.downstreamViewers.Store(uint64(count))
}

// SetTelemetrySession records the telemetry session handle this
// subscriber was told in its TelemetryHello (docs/33), so /statusz can
// carry it and the two sides of one viewer become joinable. Called by the
// transport just before the hello is sent; a no-op with an empty id, which is
// the telemetry-disabled path.
func (s *Subscriber) SetTelemetrySession(sessionID string) {
	if sessionID == "" {
		return
	}
	r := s.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	s.sessionID = sessionID
}

// Dropped reports dropped datagrams count.
func (s *Subscriber) Dropped() uint64 { return s.dropped.Load() }

// KeyframesSent reports keyframe streams fully delivered to this subscriber.
func (s *Subscriber) KeyframesSent() uint64 { return s.keyframesSent.Load() }

// KeyframesDropped reports keyframe streams dropped for this subscriber
// (superseded, slow, bandwidth-limited, or open failures).
func (s *Subscriber) KeyframesDropped() uint64 { return s.keyframeDrops().Total() }

// newSubscriberStatsKey mints the random per-session key naming a subscriber
// in /statusz subscriberDetails.
func newSubscriberStatsKey() string {
	var buf [4]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "unknown"
	}
	return hex.EncodeToString(buf[:])
}
