package hub

import (
	"errors"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/wire"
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

// ErrInvalidSubscribe is returned by Subscribe for a SubscribeSpec that
// describes no session the relay serves: a bug in the caller, never something
// a client asked for.
var ErrInvalidSubscribe = errors.New("hub: invalid subscribe spec")

// SubscribeSpec says what a subscriber is and how it is served. The zero
// value is a live-edge viewer without parity.
type SubscribeSpec struct {
	// Mode is the delivery mode NegotiateDelivery settled on:
	//   - datagrams, the live edge;
	//   - reliable (docs/24), deltas as length-prefixed records on per-GOP
	//     carrier streams;
	//   - DVR (docs/26), carrier delivery from the broadcast's ring at this
	//     subscriber's own cursor, so a stalled link loses nothing until the
	//     stall outlives the ring.
	Mode wire.DeliveryMode
	// BufferMs is a DVR viewer's guaranteed minimum playout offset (its
	// profile floor), which bounds how far behind the cursor may fall.
	BufferMs int

	// ParityRequested and ParityServed are the levels NegotiateParity
	// returned: what the viewer asked for, shown on /statusz, and the prefix
	// of the producer's symbols it is served in every mode (docs/34, docs/75
	// D11). Both stay 0 on an internal session, which is served all of them.
	ParityRequested int
	ParityServed    int

	// Owner is the viewer's validated ?owner= token tying its sessions
	// together, or empty, which bars striping. Always empty for reliable
	// delivery, which cannot stripe (docs/91 OD4). It reaps a primary's legs with
	// it (docs/35 §14, docs/91 D7).
	Owner string

	// Stripe makes this session one leg of a viewer's stripe (docs/35 §5.1),
	// never served keyframe streams, audio, control datagrams or join primes:
	// the primary has all of those. The leg carries its own owner and picks
	// its own mode, a datagram leg taking its share of the delta datagrams and
	// one with a buffer its share of the ring's GOPs (docs/91 D3), so Mode,
	// BufferMs and Owner stay unset. A leg counts against the subscriber caps
	// (what bounds a counterfeit leg flood) but never in the viewer count.
	Stripe *StripeLeg

	// Internal marks a downstream edge session (docs/22): exempt from the
	// subscriber caps, which protect viewers, and out of the viewer counts.
	// Always datagrams: the in-cluster leg never needs more.
	Internal bool
	// Leg makes an internal session a PoP leg (docs/76 item 18): a downstream
	// count it reports is honoured, and its keyframe streams never evict it
	// for being slow, since it crosses a WAN.
	Leg *LegOptions
}

// normalized checks the spec and fills in what one field implies about
// another.
func (sp SubscribeSpec) normalized(opts *Options) (SubscribeSpec, error) {
	sp.Internal = sp.Internal || sp.Leg != nil
	switch {
	case sp.Internal && (sp.Stripe != nil || sp.Mode != wire.DeliveryDatagrams || sp.Owner != "" ||
		sp.ParityRequested != 0 || sp.ParityServed != 0),
		sp.Mode == wire.DeliveryReliable && sp.Owner != "",
		sp.Mode != wire.DeliveryDVR && sp.BufferMs != 0:
		return sp, ErrInvalidSubscribe
	}
	if sp.Leg != nil {
		leg := sp.Leg.withDefaults()
		sp.Leg = &leg
	}
	leg := sp.Stripe
	if leg == nil {
		return sp, nil
	}
	if sp.Mode != wire.DeliveryDatagrams || sp.Owner != "" {
		return sp, ErrInvalidSubscribe
	}
	// Defence in depth: NegotiateStripe applies the same rules before the
	// upgrade, and an unowned leg admitted here would be an unreapable orphan.
	if leg.N < 1 || leg.N > wire.MaxStripeLegs || leg.Member < 0 || leg.Member >= leg.N || !ValidOwnerToken(leg.Owner) {
		return sp, ErrStripeRejected
	}
	sp.Owner = leg.Owner
	if leg.BufferMs > 0 {
		if !opts.StripedDVR || leg.Member < 1 {
			return sp, ErrStripeRejected
		}
		sp.Mode, sp.BufferMs = wire.DeliveryDVR, leg.BufferMs
	}
	return sp, nil
}

// Subscribe registers a subscriber, re-checking the caps under the lock, and
// primes it so it can show a first picture immediately.
func (r *Registry) Subscribe(id string, conn Conn, sp SubscribeSpec) (*Subscriber, error) {
	sp, err := sp.normalized(&r.opts)
	if err != nil {
		return nil, err
	}
	stripeLeg, dvr := sp.Stripe != nil, sp.Mode == wire.DeliveryDVR
	legCarrier := sp.Leg != nil && sp.Leg.Carrier
	reliable := sp.Mode != wire.DeliveryDatagrams || legCarrier
	// Off the lock: statsKey and opts are fixed at construction. With
	// striping off no leg can exist to join, and /statusz stays as it was
	// before R30 (docs/35 ST3), so the key is not published.
	var ownerKey string
	if sp.Owner != "" && r.opts.StripedDelivery {
		ownerKey = r.stripeOwnerKey(sp.Owner)
	}
	r.mu.Lock()

	b, err := r.admitLocked(id, sp.Internal)
	if err != nil {
		r.mu.Unlock()
		return nil, err
	}

	s := &Subscriber{
		hub:      b,
		sender:   conn,
		internal: sp.Internal,
		reliable: reliable,

		parityK:         sp.ParityServed,
		parityRequested: sp.ParityRequested,
		stripeLeg:       stripeLeg,
		owner:           sp.Owner,
		ownerKey:        ownerKey,
		leg:             sp.Leg != nil,
		legCarrier:      legCarrier,
		queue:           make(chan []byte, r.opts.QueueDepth),
		done:            make(chan struct{}),
		folded:          make(chan struct{}),
		statsKey:        newSubscriberStatsKey(),
	}
	if stripeLeg {
		s.stripeN, s.stripeMember = uint8(sp.Stripe.N), uint8(sp.Stripe.Member)
	}
	if sp.Leg != nil {
		s.legOpts = *sp.Leg
	}
	// The audio lane: always for reliable delivery, for live-edge viewers
	// only when opted in. Never for an edge session (the second hop makes its
	// own delivery choice), a stripe leg (audio rides the primary) or a PoP
	// leg, whose audio stays a datagram (docs/76 item 18).
	// A DVR stripe leg is reliable, and still gets none (docs/91 D5).
	if (reliable && !legCarrier && !stripeLeg) || (r.opts.LiveEdgeAudioOnReliableStream && !sp.Internal && !stripeLeg) {
		s.audioQueue = make(chan []byte, AudioSidebandQueueDepth)
		s.audioDone = make(chan struct{})
	}
	if dvr {
		r.attachDVRLocked(b, s, sp.BufferMs)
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
	if !stripeLeg {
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
func (r *Registry) attachDVRLocked(b *broadcastHub, s *Subscriber, bufferMs int) {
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
	s.dvrBufferMs = bufferMs
	s.dvrCursor = b.dvr.NewCursor()
	s.dvrStop = make(chan struct{})
	s.dvrDrainSig = make(chan struct{})
	s.dvrPace = newDVRPacer(r.opts.DVRMaxCatchup, time.Now)
	if b.dvrAudio != nil && !s.stripeLeg {
		s.dvrAudio = b.dvrAudio
		s.dvrAudioCur = b.dvrAudio.Newest()
	}
}

// enqueueJoinPrimesLocked queues the hub's cached datagram primes (clock
// mapping, viewer count, audio config) for a joiner. They ride the normal
// datagram queue, so the joiner need not wait for the next re-send of each;
// enqueueLocked never blocks. The keyframe prime goes over a stream, outside
// the lock, in Subscribe. Caller holds r.mu.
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
