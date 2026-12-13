package hub

import (
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
)

// CheckSubscribe is the read-only pre-upgrade check: ErrNotFound / ErrFull / nil.
func (r *Registry) CheckSubscribe(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return ErrNotFound
	}
	b, exists := r.hubs[normID]
	if !exists {
		return ErrNotFound
	}
	if b.externalSubsLocked() >= r.opts.MaxSubscribers {
		return ErrFull
	}
	if r.opts.MaxTotalSubscribers > 0 && r.totalExternalSubsLocked() >= r.opts.MaxTotalSubscribers {
		return ErrTotalSubscribers
	}
	return nil
}

// Subscribe registers a subscriber, re-checking under lock, and primes it
// with the cached keyframe so it can show a first picture immediately.
func (r *Registry) Subscribe(id string, conn Conn) (*Subscriber, error) {
	return r.subscribe(id, conn, false, false)
}

// SubscribeReliable registers a resilient subscriber (docs/24): its deltas
// are delivered as length-prefixed records on per-GOP reliable carrier
// streams instead of datagrams. parityK is the already-negotiated SERVED
// parity level (see NegotiateParity): its symbols ride the carrier as records
// beside the deltas they protect (docs/75 D11). Everything else is identical
// to Subscribe.
func (r *Registry) SubscribeReliable(id string, conn Conn, parityK int) (*Subscriber, error) {
	return r.subscribeOpts(id, conn, subscribeOpts{reliable: true, parityK: parityK, parityRequested: parityK})
}

// SubscribeInternal registers a downstream EDGE session (docs/22): exempt
// from the subscriber caps (they protect viewers) and excluded from the
// viewer counts. Never reliable: the in-cluster leg keeps datagrams.
func (r *Registry) SubscribeInternal(id string, conn Conn) (*Subscriber, error) {
	return r.subscribe(id, conn, true, false)
}

// SubscribeDVR registers a DVR subscriber (docs/26): reliable carrier
// delivery served from the broadcast's ring at this subscriber's own cursor,
// so a stalled link loses nothing until the stall outlives the ring.
// bufferMs is the viewer's *guaranteed minimum* playout offset (its profile
// floor) and bounds how far behind the cursor may fall. parityK is the
// already-negotiated SERVED parity level: the ring holds every symbol the
// producer emitted, and this cursor replays its prefix (docs/75 D11). owner
// is the viewer's validated ?owner= token, or empty: a DVR primary needs one
// to stripe (docs/91 D7), and it reaps the primary's DVR legs with it.
func (r *Registry) SubscribeDVR(id string, conn Conn, bufferMs, parityK int, owner string) (*Subscriber, error) {
	return r.subscribeOpts(id, conn, subscribeOpts{
		reliable: true, dvr: true, bufferMs: bufferMs, parityK: parityK, parityRequested: parityK, owner: owner,
	})
}

type subscribeOpts struct {
	internal bool
	reliable bool
	dvr      bool
	bufferMs int
	// Parity symbols served / asked for. Resolved by NegotiateParity at
	// the transport layer, so the hub never re-derives policy.
	parityK         int
	parityRequested int
	// This session is stripe leg stripeMember of width stripeN (docs/35).
	// Validated by NegotiateStripe at the transport layer.
	stripeLeg    bool
	stripeN      uint8
	stripeMember uint8
	// owner is the viewer-minted ?owner= token tying one viewer's sessions
	// together: required on legs, optional on primaries (empty bars
	// striping). Validated at the transport layer.
	owner string
	// A PoP leg (docs/76 item 18, SubscribeLeg). legCarrier selects the
	// leg writer, with legOpts its clock and reset delay.
	leg        bool
	legCarrier bool
	legOpts    LegOptions
}

// SubscribeParity subscribes a datagram-delivery viewer served parityK
// forward-parity symbols per delta frame (docs/34). parityK is the
// already-negotiated SERVED level (see NegotiateParity). owner is the
// viewer's validated ?owner= token, or empty: only the datagram path takes
// one, because only a datagram viewer can become a striping primary.
func (r *Registry) SubscribeParity(id string, conn Conn, parityK int, owner string) (*Subscriber, error) {
	return r.subscribeOpts(id, conn, subscribeOpts{parityK: parityK, parityRequested: parityK, owner: owner})
}

func (r *Registry) subscribe(id string, conn Conn, internal, reliable bool) (*Subscriber, error) {
	return r.subscribeOpts(id, conn, subscribeOpts{internal: internal, reliable: reliable})
}

func (r *Registry) subscribeOpts(id string, conn Conn, so subscribeOpts) (*Subscriber, error) {
	internal, reliable := so.internal, so.reliable
	// Off the lock: statsKey and opts are fixed at construction. With
	// striping off no leg can exist to join, and /statusz stays as it was
	// before R30 (docs/35 ST3), so the key is not published.
	var ownerKey string
	if so.owner != "" && r.opts.StripedDelivery {
		ownerKey = r.stripeOwnerKey(so.owner)
	}
	r.mu.Lock()

	b, err := r.admitLocked(id, internal)
	if err != nil {
		r.mu.Unlock()
		return nil, err
	}

	s := &Subscriber{
		hub:      b,
		sender:   conn,
		internal: internal,
		reliable: reliable,

		parityK:         so.parityK,
		parityRequested: so.parityRequested,
		stripeLeg:       so.stripeLeg,
		stripeN:         so.stripeN,
		stripeMember:    so.stripeMember,
		owner:           so.owner,
		ownerKey:        ownerKey,
		leg:             so.leg,
		legCarrier:      so.legCarrier,
		legOpts:         so.legOpts,
		queue:           make(chan []byte, r.opts.QueueDepth),
		done:            make(chan struct{}),
		folded:          make(chan struct{}),
		statsKey:        newSubscriberStatsKey(),
	}
	// The audio lane: always for reliable delivery, for live-edge viewers
	// only when opted in. Never for an edge session (the second hop makes its
	// own delivery choice), a stripe leg (audio rides the primary) or a PoP
	// leg, whose audio stays a datagram (docs/76 item 18).
	// A DVR stripe leg is reliable, and still gets none (docs/91 D5).
	if (reliable && !so.legCarrier && !so.stripeLeg) || (r.opts.LiveEdgeAudioOnReliableStream && !internal && !so.stripeLeg) {
		s.audioQueue = make(chan []byte, AudioSidebandQueueDepth)
		s.audioDone = make(chan struct{})
	}
	if so.dvr {
		r.attachDVRLocked(b, s, so)
	}
	b.subs[s] = struct{}{}
	go s.drain()
	if s.audioQueue != nil {
		go s.drainAudioSideband()
	}
	if s.stripeLeg {
		// Arm the liveness lease now: every admitted leg has promised the
		// 1 Hz heartbeat, so a leg that never sends anything IS an orphan.
		s.legLastInbound.Store(time.Now().UnixNano())
		go s.legLeaseWatch(r.opts.StripeLegLease)
	}

	// A stripe leg gets no join primes at all: they belong to the viewer's
	// PRIMARY session, which was primed when it subscribed.
	if !so.stripeLeg {
		s.enqueueJoinPrimesLocked()
	}

	// Snapshot the cached keyframe under the lock; prime over a stream outside
	// it (stream I/O must never hold the registry lock). A live keyframe that
	// arrives meanwhile carries a higher keyframeSeq and supersedes this prime.
	primeMsg := b.cachedKeyframe
	primeSeq := b.keyframeSeq
	r.mu.Unlock()

	// A DVR subscriber is primed by the ring instead (seeded from this same
	// keyframe), so priming again would duplicate the first GOP.
	if primeMsg != nil && s.dvr == nil && !s.stripeLeg {
		s.sendKeyframe(primeMsg, primeSeq)
	}

	return s, nil
}

// admitLocked resolves id to its hub and applies the per-broadcast and
// fleet-wide viewer caps (internal edge sessions are exempt from both).
// Caller holds r.mu and releases it on error.
func (r *Registry) admitLocked(id string, internal bool) (*broadcastHub, error) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return nil, ErrNotFound
	}
	b, exists := r.hubs[normID]
	if !exists {
		return nil, ErrNotFound
	}
	if !internal {
		if b.externalSubsLocked() >= r.opts.MaxSubscribers {
			return nil, ErrFull
		}
		if r.opts.MaxTotalSubscribers > 0 && r.totalExternalSubsLocked() >= r.opts.MaxTotalSubscribers {
			return nil, ErrTotalSubscribers
		}
	}
	return b, nil
}

// attachDVRLocked gives a new DVR subscriber its cursor on the hub's ring,
// allocating the ring on first use. Runs before s is registered on the hub
// or any of its goroutines start. Caller holds r.mu.
func (r *Registry) attachDVRLocked(b *broadcastHub, s *Subscriber, so subscribeOpts) {
	// Lazy allocation: a fleet with no DVR viewers pays nothing, and one
	// ring serves every later joiner.
	if b.dvr == nil {
		b.dvr = NewDVRRing(r.opts.DVR)
		if r.opts.DVRAudio {
			b.dvrAudio = NewDVRAudioRing(r.opts.DVR)
		}
		// Seed from the cached keyframe so a joiner has a decodable entry
		// point immediately.
		if b.cachedKeyframe != nil {
			b.dvr.AppendKeyframe(b.cachedKeyframe, time.Now())
		}
	}
	s.dvr = b.dvr
	s.dvrBufferMs = so.bufferMs
	s.dvrCursor = b.dvr.NewCursor()
	s.dvrStop = make(chan struct{})
	s.dvrDrainSig = make(chan struct{})
	s.dvrPace = newDVRPacer(r.opts.DVRMaxCatchup, time.Now)
	if b.dvrAudio != nil && !so.stripeLeg {
		s.dvrAudio = b.dvrAudio
		s.dvrAudioCur = b.dvrAudio.Newest()
	}
}

// enqueueJoinPrimesLocked queues the hub's cached datagram primes (clock
// mapping, viewer count, audio config) for a joiner. They ride the normal
// datagram queue, so the joiner need not wait for the next re-send of each;
// enqueueLocked never blocks. The keyframe prime goes over a stream, outside
// the lock, in subscribeOpts. Caller holds r.mu.
func (s *Subscriber) enqueueJoinPrimesLocked() {
	b := s.hub
	if b.cachedClockMapping != nil {
		s.enqueueLocked(b.cachedClockMapping)
	}
	if b.cachedViewerCount != nil {
		s.enqueueLocked(b.cachedViewerCount)
	}
	if b.cachedAudioConfig != nil {
		s.enqueueLocked(b.cachedAudioConfig)
	}
}
