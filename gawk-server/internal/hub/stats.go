package hub

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/clientinfo"
)

// PathStats is one subscriber connection's transport counters as the QUIC
// stack reports them (R87 SG0, docs/91 §4). Connection-wide: a stripe leg or
// a DVR primary each have their own.
type PathStats struct {
	SmoothedRTT time.Duration
	MinRTT      time.Duration
	BytesSent   uint64 // including retransmissions
	PacketsSent uint64
	PacketsLost uint64
}

// PathStatser is implemented by a Conn whose transport can report PathStats.
// Optional, so fakes and edge plumbing need nothing.
type PathStatser interface {
	PathStats() (PathStats, bool)
}

// KeyframeDrops breaks keyframe-stream drops down by cause. The split is what
// makes the counter diagnostic: "superseded" is benign (a newer keyframe
// replaced an in-flight one), "slow" is a stalling subscriber, "bandwidth" is
// the configured egress cap, "open_failed" is a session-level open failure.
type KeyframeDrops struct {
	Superseded uint64 `json:"superseded"`
	Slow       uint64 `json:"slow"`
	Bandwidth  uint64 `json:"bandwidth"`
	OpenFailed uint64 `json:"openFailed"`
}

// Total is the sum across all causes.
func (k KeyframeDrops) Total() uint64 {
	return k.Superseded + k.Slow + k.Bandwidth + k.OpenFailed
}

func (k *KeyframeDrops) add(o KeyframeDrops) {
	k.Superseded += o.Superseded
	k.Slow += o.Slow
	k.Bandwidth += o.Bandwidth
	k.OpenFailed += o.OpenFailed
}

// SubscriberStats is the per-subscriber breakdown inside a broadcast's Stats,
// keyed by a random per-session key (never anything joinable or identifying).
// Deliberately JSON-only: per-subscriber Prometheus labels are series churn.
type SubscriberStats struct {
	Key string `json:"key"` // random per-session key, stable across /statusz polls
	// SessionID is the telemetry join key (docs/33): the same handle this
	// viewer's own reports carry. Omitted when telemetry is disabled.
	SessionID        string `json:"sessionId,omitempty"`
	QueueDepth       int    `json:"queueDepth"` // current datagram queue occupancy
	Dropped          uint64 `json:"dropped"`
	SendErrors       uint64 `json:"sendErrors"`
	KeyframesSent    uint64 `json:"keyframesSent"`
	KeyframesDropped uint64 `json:"keyframesDropped"`
	// Internal marks a downstream edge session — plumbing, not a
	// viewer; excluded from the Subscribers counts.
	Internal bool `json:"internal,omitempty"`
	// Reliable marks a resilient subscriber (docs/24); the carrier counters
	// below are zero (and omitted) for datagram subscribers.
	Reliable bool `json:"reliable,omitempty"`
	// Parity served vs. asked for (docs/34): two numbers so a fleet ceiling
	// or delivery-mode suppression is distinguishable from an opt-down.
	ParityK         int `json:"parityK,omitempty"`
	ParityRequested int `json:"parityRequested,omitempty"`
	// Striped delivery (docs/35). StripeLeg marks a leg session, with its
	// (member, n) filter; Striped marks a primary whose deltas its legs
	// currently carry, with the width the viewer last reported. StripeOwner
	// (R36) joins one viewer's sessions: every session dialed with the same
	// ?owner= token, its primary and each of its legs, carries the same value
	// on every pod of the fleet. A keyed MAC of the token
	// (Registry.stripeOwnerKey), never the token; omitted on unowned sessions
	// and on a relay with striping off.
	StripeLeg    bool   `json:"stripeLeg,omitempty"`
	StripeN      int    `json:"stripeN,omitempty"`
	StripeMember int    `json:"stripeMember,omitempty"`
	Striped      bool   `json:"striped,omitempty"`
	StripeOwner  string `json:"stripeOwner,omitempty"`
	// StripeDraining marks a superseded DVR leg delivering what it still
	// owes before the relay closes it (docs/91 D11).
	StripeDraining        bool   `json:"stripeDraining,omitempty"`
	CarrierStreams        uint64 `json:"carrierStreams,omitempty"`
	CarrierRecords        uint64 `json:"carrierRecords,omitempty"`
	CarrierRecordsDropped uint64 `json:"carrierRecordsDropped,omitempty"`
	CarrierQueueOverflow  uint64 `json:"carrierQueueOverflow,omitempty"`

	// DVR (docs/26). Lag is NOT a health signal in this mode: a large
	// DVRLagMs with DVRResyncs flat and DVRGopSeq climbing is a viewer riding
	// out a bad link as designed. Resyncs are the mode's only frame loss.
	DVR         bool   `json:"dvr,omitempty"`
	DVRBufferMs int    `json:"dvrBufferMs,omitempty"`
	DVRLagMs    int64  `json:"dvrLagMs,omitempty"`
	DVRGopSeq   int64  `json:"dvrGopSeq,omitempty"`
	DVRResyncs  uint64 `json:"dvrResyncs,omitempty"`

	// UndeliverableNotices counts the VideoUndeliverable datagrams sent
	// to this viewer (docs/24 finding 19): non-zero means the relay has watched its
	// keyframe hand-offs move no bytes for UndeliverableVideoAfter and said
	// so. The live half of the BUGS.md Safari wedge confirmation procedure.
	UndeliverableNotices uint64 `json:"undeliverableNotices,omitempty"`

	// The connection's own transport counters (R87 SG0, docs/91 §4): the
	// relay's congestion controller is the sender on every viewer leg, so
	// its RTT and loss are what bound one connection's throughput. Omitted
	// when the transport can't report them.
	PathSRTTMs      float64 `json:"pathSrttMs,omitempty"`
	PathMinRTTMs    float64 `json:"pathMinRttMs,omitempty"`
	PathBytesSent   uint64  `json:"pathBytesSent,omitempty"`
	PathPacketsSent uint64  `json:"pathPacketsSent,omitempty"`
	PathPacketsLost uint64  `json:"pathPacketsLost,omitempty"`
}

// Stats is a point-in-time snapshot of hub state, for logging and the
// GET /statusz endpoint (the json tags are its response shape).
type Stats struct {
	PublisherActive bool `json:"publisherActive"`
	// PublisherSessionID is the telemetry session handle of the CURRENT
	// publisher session (docs/33), cleared when it goes away. Omitted when
	// telemetry is disabled.
	PublisherSessionID string `json:"publisherSessionId,omitempty"`
	// PublisherKind is what holds the publisher slot when it is not a
	// broadcaster: PublisherKindPopLeg for a PoP's uplink leg (docs/76),
	// whose ingress window measures the venue's internet line rather than a
	// broadcaster's uplink (docs/77 D16). Omitted for a broadcaster. Never
	// names the PoP: /statusz is public.
	PublisherKind string `json:"publisherKind,omitempty"`
	// Kind is KindCamera for a room camera (R89, docs/93 D12) and omitted
	// for a stream, so a relay without cameras serves the rows it always
	// did. Never the room: /statusz is public.
	Kind string `json:"kind,omitempty"`
	// IngestCapDroppedBytes counts publisher bytes a camera's ingest cap
	// refused (-camera-max-bandwidth). Omitted while zero.
	IngestCapDroppedBytes uint64 `json:"ingestCapDroppedBytes,omitempty"`
	// Role of this hub in the federation: "origin" (hosts the real publisher;
	// the only role in single-pod mode) or "edge" (derived state fed by an
	// upstream pull, docs/22).
	Role string `json:"role"`
	// Subscribers counts local viewers only; internal edge sessions are
	// accounted separately (EdgeSessions).
	Subscribers int `json:"subscribers"`
	// EdgeSessions counts downstream edge pods attached via the internal
	// subscribe route.
	EdgeSessions int `json:"edgeSessions"`
	// ViewersGlobal is the global viewer count this pod computes as origin
	// (local viewers + Σ edge downstream reports); always 0 on edge hubs,
	// which receive the number from upstream instead (docs/23).
	ViewersGlobal             uint32 `json:"viewersGlobal"`
	FramesRelayed             uint64 `json:"framesRelayed"`    // deltas (datagram, chunk 0) + keyframes (stream)
	DatagramsRelayed          uint64 `json:"datagramsRelayed"` // delta datagrams fanned out (before per-sub drops)
	DatagramsDropped          uint64 `json:"datagramsDropped"` // per-subscriber datagram drops: queue overflows + bandwidth-limit drops
	BadDatagrams              uint64 `json:"badDatagrams"`     // unparseable/unknown datagrams dropped
	BandwidthDroppedDatagrams uint64 `json:"bandwidthDroppedDatagrams"`
	BandwidthDroppedBytes     uint64 `json:"bandwidthDroppedBytes"`
	HasConfig                 bool   `json:"hasConfig"`        // cached keyframe embeds a decoder config
	CachedKeyframeID          uint32 `json:"cachedKeyframeId"` // frameID of the cached keyframe (stream)
	CachedKeyframeBytes       int    `json:"cachedKeyframeBytes"`
	KeyframeStreamsIn         uint64 `json:"keyframeStreamsIn"`       // keyframes ingested from the publisher
	KeyframeBytesIn           uint64 `json:"keyframeBytesIn"`         // total bytes of ingested keyframes
	KeyframeStreamsSent       uint64 `json:"keyframeStreamsSent"`     // keyframe streams fully delivered to subscribers
	KeyframeStreamsDropped    uint64 `json:"keyframeStreamsDropped"`  // sum of KeyframeDrops causes
	KeyframeStreamsOversize   uint64 `json:"keyframeStreamsOversize"` // publisher streams rejected over MaxKeyframeBytes
	GraceRemainingSeconds     int    `json:"graceRemainingSeconds"`   // 0 while publisher is active
	// PublisherStalled: connected, but no datagram for PublisherStallTimeout;
	// StalledSeconds is how long it has been silent (0 unless stalled).
	PublisherStalled bool `json:"publisherStalled"`
	StalledSeconds   int  `json:"stalledSeconds"`

	// Ingress = publisher→relay, egress = relay→subscribers (docs/13); the
	// lost counters come from the ingress window (ingress.go).
	KeyframeDrops        KeyframeDrops `json:"keyframeDrops"`
	SendErrors           uint64        `json:"sendErrors"`           // datagram write failures to subscribers
	IngressDatagramBytes uint64        `json:"ingressDatagramBytes"` // valid delta/config datagram bytes from the publisher
	EgressDatagramBytes  uint64        `json:"egressDatagramBytes"`  // datagram bytes actually written to subscribers
	EgressKeyframeBytes  uint64        `json:"egressKeyframeBytes"`  // keyframe stream bytes fully delivered
	IngressFramesLost    uint64        `json:"ingressFramesLost"`    // frames the publisher sent that never arrived
	IngressChunksLost    uint64        `json:"ingressChunksLost"`    // missing chunks of frames that did arrive
	// Leg-A loss in frames (docs/75 RU0): a frame that arrived with a chunk
	// missing is as lost to a viewer as one that never came. Expected counts
	// are the populations the losses are a share of, counted when the same
	// frames leave the window: ingressFrameLossRatio = (FramesLost +
	// FramesDamaged) / FramesExpected, ingressChunkLossRatio = ChunksLost /
	// ChunksExpected. One unit per ratio, never summed across them.
	IngressFramesDamaged  uint64            `json:"ingressFramesDamaged"`  // frames that arrived with >= 1 chunk missing
	IngressFramesExpected uint64            `json:"ingressFramesExpected"` // the window's frameID span, as finalized
	IngressChunksExpected uint64            `json:"ingressChunksExpected"` // chunks of the frames that arrived
	SubscriberDetails     []SubscriberStats `json:"subscriberDetails"`

	// Forward parity (docs/34): symbols forwarded vs. suppressed for this
	// broadcast. Omitted when zero.
	ParityDatagramsForwarded uint64 `json:"parityDatagramsForwarded,omitempty"`
	ParitySuppressed         uint64 `json:"paritySuppressed,omitempty"`
	// EgressParityBytes is parity's share of EgressDatagramBytes and, for
	// carrier delivery (docs/75 D11), of EgressCarrierBytes — a SLICE of those
	// totals, not a sibling; summing them would double-count.
	EgressParityBytes uint64 `json:"egressParityBytes,omitempty"`

	// Striped delivery. StripeLegs (also counted in Subscribers) are live leg
	// sessions; StripedPrimaries are viewers whose primary is currently
	// suppressed. Omitted when zero.
	StripeLegs                int    `json:"stripeLegs,omitempty"`
	StripedPrimaries          int    `json:"stripedPrimaries,omitempty"`
	StripeSuppressedDatagrams uint64 `json:"stripeSuppressedDatagrams,omitempty"`
	StripeTransitions         uint64 `json:"stripeTransitions,omitempty"`
	// StripeLegsReaped counts leg sessions the relay ended as orphaned (owner
	// closed, or lease expired). Non-zero says viewers are losing primaries
	// without tearing their legs down.
	StripeLegsReaped uint64 `json:"stripeLegsReaped,omitempty"`

	// Uplink carriers (R73, docs/75 D2/D8): publisher→relay reliable
	// carriers. UplinkCarriers counts carriers accepted, UplinkRecords the
	// records ingested from them, UplinkRecordsStale records dropped because
	// a newer keyframe had already been ingested, UplinkCarriersRejected
	// carriers refused over the per-publisher limit. Omitted when zero, so a
	// relay with -uplink-carriers=false renders /statusz as before.
	UplinkCarriers         uint64 `json:"uplinkCarriers,omitempty"`
	UplinkRecords          uint64 `json:"uplinkRecords,omitempty"`
	UplinkRecordsStale     uint64 `json:"uplinkRecordsStale,omitempty"`
	UplinkCarriersRejected uint64 `json:"uplinkCarriersRejected,omitempty"`

	// Reliable delivery (docs/24).
	ReliableSubscribers   int    `json:"reliableSubscribers"`   // live local subscribers in reliable mode
	CarrierStreams        uint64 `json:"carrierStreams"`        // carrier streams opened
	CarrierRecords        uint64 `json:"carrierRecords"`        // records fully written to carriers
	CarrierRecordsDropped uint64 `json:"carrierRecordsDropped"` // records dropped: dead carrier, open/write failure
	// CarrierQueueOverflow counts deltas dropped at the queue because a
	// reliable subscriber's drain fell behind — a slice of DatagramsDropped,
	// not a separate budget.
	CarrierQueueOverflow uint64 `json:"carrierQueueOverflow"`
	EgressCarrierBytes   uint64 `json:"egressCarrierBytes"` // carrier bytes written (prologues + records)

	// DVR. DVRRingBytes/DVRRingGops is what the window costs right now — the
	// number to watch against -dvr-max-bytes. DVRResyncs counts viewers whose
	// stall outlived the ring.
	DVRSubscribers int    `json:"dvrSubscribers,omitempty"`
	DVRRingBytes   int    `json:"dvrRingBytes,omitempty"`
	DVRRingGops    int    `json:"dvrRingGops,omitempty"`
	DVRResyncs     uint64 `json:"dvrResyncs,omitempty"`

	// Usage labels (docs/61), metrics-only: never on /statusz.
	// Client is the publisher's self-description; Codec is the codec family
	// and CodedHeight the coded height read from its media (0 = not probed).
	Client      clientinfo.Info `json:"-"`
	Codec       string          `json:"-"`
	CodedHeight int             `json:"-"`
}

// TotalStats aggregates stats across all active and past broadcasts.
type TotalStats struct {
	Broadcasts                int    `json:"broadcasts"`
	Subscribers               int    `json:"subscribers"`
	FramesRelayed             uint64 `json:"framesRelayed"`
	DatagramsRelayed          uint64 `json:"datagramsRelayed"`
	DatagramsDropped          uint64 `json:"datagramsDropped"`
	BadDatagrams              uint64 `json:"badDatagrams"`
	BandwidthDroppedDatagrams uint64 `json:"bandwidthDroppedDatagrams"`
	BandwidthDroppedBytes     uint64 `json:"bandwidthDroppedBytes"`
	KeyframeStreamsIn         uint64 `json:"keyframeStreamsIn"`
	KeyframeBytesIn           uint64 `json:"keyframeBytesIn"`
	KeyframeStreamsSent       uint64 `json:"keyframeStreamsSent"`
	KeyframeStreamsDropped    uint64 `json:"keyframeStreamsDropped"`
	KeyframeStreamsOversize   uint64 `json:"keyframeStreamsOversize"`

	// See the Stats field comments.
	KeyframeDrops         KeyframeDrops `json:"keyframeDrops"`
	SendErrors            uint64        `json:"sendErrors"`
	IngressDatagramBytes  uint64        `json:"ingressDatagramBytes"`
	EgressDatagramBytes   uint64        `json:"egressDatagramBytes"`
	EgressKeyframeBytes   uint64        `json:"egressKeyframeBytes"`
	IngressFramesLost     uint64        `json:"ingressFramesLost"`
	IngressChunksLost     uint64        `json:"ingressChunksLost"`
	IngressFramesDamaged  uint64        `json:"ingressFramesDamaged"`
	IngressFramesExpected uint64        `json:"ingressFramesExpected"`
	IngressChunksExpected uint64        `json:"ingressChunksExpected"`

	// The edge-leg (origin→edge) loss windows, from EDGE hubs only — never
	// mixed with the broadcaster-leg numbers above: the two legs have
	// different owners and different fixes.
	EdgeIngressFramesLost     uint64 `json:"edgeIngressFramesLost"`
	EdgeIngressChunksLost     uint64 `json:"edgeIngressChunksLost"`
	EdgeIngressFramesDamaged  uint64 `json:"edgeIngressFramesDamaged"`
	EdgeIngressFramesExpected uint64 `json:"edgeIngressFramesExpected"`
	EdgeIngressChunksExpected uint64 `json:"edgeIngressChunksExpected"`

	// The PoP-uplink-leg (venue→home) loss windows, from hubs whose publisher
	// is a PoP's leg (docs/76, docs/77 D16) — a third leg with a third owner,
	// never mixed with the broadcaster's numbers above.
	PopLegIngressFramesLost     uint64 `json:"popLegIngressFramesLost"`
	PopLegIngressChunksLost     uint64 `json:"popLegIngressChunksLost"`
	PopLegIngressFramesDamaged  uint64 `json:"popLegIngressFramesDamaged"`
	PopLegIngressFramesExpected uint64 `json:"popLegIngressFramesExpected"`
	PopLegIngressChunksExpected uint64 `json:"popLegIngressChunksExpected"`

	// Reliable delivery — see the Stats field comments.
	ReliableSubscribers   int    `json:"reliableSubscribers"`
	CarrierStreams        uint64 `json:"carrierStreams"`
	CarrierRecords        uint64 `json:"carrierRecords"`
	CarrierRecordsDropped uint64 `json:"carrierRecordsDropped"`
	CarrierQueueOverflow  uint64 `json:"carrierQueueOverflow"`
	EgressCarrierBytes    uint64 `json:"egressCarrierBytes"`
	// Fleet-wide parity forwarding, omitted when zero. EgressParityBytes is a
	// SLICE of EgressDatagramBytes + EgressCarrierBytes (see Stats).
	ParityDatagramsForwarded uint64 `json:"parityDatagramsForwarded,omitempty"`
	ParitySuppressed         uint64 `json:"paritySuppressed,omitempty"`
	EgressParityBytes        uint64 `json:"egressParityBytes,omitempty"`
	// Fleet-wide stripe accounting. Omitted when zero.
	StripeLegs                int    `json:"stripeLegs,omitempty"`
	StripedPrimaries          int    `json:"stripedPrimaries,omitempty"`
	StripeSuppressedDatagrams uint64 `json:"stripeSuppressedDatagrams,omitempty"`
	StripeTransitions         uint64 `json:"stripeTransitions,omitempty"`
	StripeLegsReaped          uint64 `json:"stripeLegsReaped,omitempty"`
	// Uplink carriers — see the Stats field comments. Omitted when zero.
	UplinkCarriers         uint64 `json:"uplinkCarriers,omitempty"`
	UplinkRecords          uint64 `json:"uplinkRecords,omitempty"`
	UplinkRecordsStale     uint64 `json:"uplinkRecordsStale,omitempty"`
	UplinkCarriersRejected uint64 `json:"uplinkCarriersRejected,omitempty"`
	// DVR — see the Stats field comment. Omitted when zero.
	DVRResyncs uint64 `json:"dvrResyncs,omitempty"`
}

// RegistryStats is the full response structure of GET /statusz.
type RegistryStats struct {
	Totals     TotalStats       `json:"totals"`
	Broadcasts map[string]Stats `json:"broadcasts"` // keyed by obfuscated broadcast ID
}

// ObfuscateID returns the key under which a broadcast appears in this
// registry's Stats. It is keyed: broadcast IDs are only ~31^6 strong, so any
// unkeyed hash of them can be brute-forced offline from a /statusz scrape.
func (r *Registry) ObfuscateID(id string) string {
	mac := hmac.New(sha256.New, r.statsKey)
	mac.Write([]byte(id))
	return hex.EncodeToString(mac.Sum(nil)[:6])
}

// Stats returns a point-in-time snapshot of registry state.
func (r *Registry) Stats() RegistryStats { return r.statsWith(r.ObfuscateID, true) }

// BroadcastStatsByRawID is Stats().Broadcasts keyed by the RAW broadcast ID
// rather than its HMAC. Only for a PoP's link home (docs/78 D7), which
// already carries raw IDs and where home re-keys them with its own HMAC.
// Never expose it: raw IDs are joinable.
//
// Its subscriber rows carry no stripeOwner. That value is MACed with this
// registry's statsKey, and a PoP's is its own persisted key, never home's
// fleet key, so it would join nothing home keys; home cannot re-key it
// either without the raw token crossing the link.
func (r *Registry) BroadcastStatsByRawID() map[string]Stats {
	return r.statsWith(func(id string) string { return id }, false).Broadcasts
}

// statsWith builds the snapshot with each broadcast keyed by key(id).
// ownerKeys publishes each subscriber's stripeOwner.
func (r *Registry) statsWith(key func(id string) string, ownerKeys bool) RegistryStats {
	r.mu.Lock()
	defer r.mu.Unlock()

	broadcasts := make(map[string]Stats)
	var totals TotalStats
	totals.Broadcasts = len(r.hubs)

	for id, b := range r.hubs {
		totals.Subscribers += b.externalSubsLocked()
		// Loss attribution by leg: an edge hub's ingress window
		// measures origin→edge loss; an origin hub's measures
		// broadcaster→relay loss. Never mixed.
		totals.addIngress(b.ingressLeg(), b.ingressLoss)

		// Per-subscriber counters are folded into the hub only when the
		// subscriber closes; sum the live ones here for a current view.
		sum := b.hubCounters
		reliableSubs := 0
		dvrSubs := 0
		details := make([]SubscriberStats, 0, len(b.subs))
		edgeSessions := 0
		stripeLegs, stripedPrimaries := 0, 0
		statsNow := time.Now().UnixNano()
		for s := range b.subs {
			if s.internal {
				edgeSessions++
			}
			// These count viewers: a DVR stripe leg is not one, as it is not
			// in the viewer count (docs/91). Its resyncs still count, since
			// each is a GOP its viewer lost.
			if s.reliable && !s.internal && !s.stripeLeg {
				reliableSubs++
			}
			if s.dvr != nil && !s.stripeLeg {
				dvrSubs++
			}
			striped := s.stripeSuppressed(statsNow)
			if s.stripeLeg {
				stripeLegs++
			} else if striped {
				stripedPrimaries++
			}
			var stripeOwner string
			if ownerKeys {
				stripeOwner = s.ownerKey
			}
			sc := s.counters()
			sum.add(&sc)
			var ps PathStats
			if pst, ok := s.sender.(PathStatser); ok {
				ps, _ = pst.PathStats()
			}
			details = append(details, SubscriberStats{
				PathSRTTMs:            float64(ps.SmoothedRTT.Microseconds()) / 1000,
				PathMinRTTMs:          float64(ps.MinRTT.Microseconds()) / 1000,
				PathBytesSent:         ps.BytesSent,
				PathPacketsSent:       ps.PacketsSent,
				PathPacketsLost:       ps.PacketsLost,
				Key:                   s.statsKey,
				SessionID:             s.sessionID,
				QueueDepth:            len(s.queue),
				Dropped:               sc.datagramsDropped,
				SendErrors:            sc.sendErrors,
				KeyframesSent:         sc.keyframeStreamsSent,
				KeyframesDropped:      sc.keyframeDrops.Total(),
				Internal:              s.internal,
				Reliable:              s.reliable,
				CarrierStreams:        sc.carrierStreams,
				CarrierRecords:        sc.carrierRecords,
				CarrierRecordsDropped: sc.carrierRecordsDropped,
				CarrierQueueOverflow:  sc.carrierQueueOverflow,
				DVR:                   s.dvr != nil,
				DVRBufferMs:           s.dvrBufferMs,
				DVRLagMs:              s.dvrLagMs.Load(),
				DVRGopSeq:             s.dvrGopSeq.Load(),
				DVRResyncs:            sc.dvrResyncs,
				UndeliverableNotices:  s.undeliverableNotices.Load(),
				ParityK:               s.parityK,
				ParityRequested:       s.parityRequested,
				StripeLeg:             s.stripeLeg,
				StripeN:               stripeStatN(s, striped),
				StripeMember:          int(s.stripeMember),
				Striped:               striped,
				StripeOwner:           stripeOwner,
				StripeDraining:        s.StripeDraining(),
			})
		}
		sum.addTo(&totals)
		totals.ReliableSubscribers += reliableSubs
		totals.StripeLegs += stripeLegs
		totals.StripedPrimaries += stripedPrimaries

		stalled := b.stalledLocked(time.Now())
		stalledFor := 0
		if stalled {
			stalledFor = int(b.silentForLocked(time.Now()).Seconds())
		}
		var graceRemaining int
		if !b.publisherActive && !b.graceStart.IsZero() {
			rem := r.opts.BroadcastGrace - time.Since(b.graceStart)
			if rem > 0 {
				graceRemaining = int(rem.Seconds())
			}
		}

		role := "origin"
		var viewersGlobal uint32
		if b.edge {
			role = "edge"
		} else {
			viewersGlobal = b.globalViewersLocked()
		}
		ringBytes, ringGops := 0, 0
		if b.dvr != nil {
			ringBytes, ringGops = b.dvr.Bytes(), b.dvr.Gops()
		}
		obf := key(id)
		st := Stats{
			PublisherActive:       b.publisherActive,
			PublisherSessionID:    b.publisherSessionID,
			PublisherKind:         b.publisherKind,
			Kind:                  cameraKind(b),
			IngestCapDroppedBytes: b.ingestCapDroppedBytes,
			Role:                  role,
			Subscribers:           b.externalSubsLocked(),
			ViewersGlobal:         viewersGlobal,
			ReliableSubscribers:   reliableSubs,
			StripeLegs:            stripeLegs,
			StripedPrimaries:      stripedPrimaries,
			DVRSubscribers:        dvrSubs,
			DVRRingBytes:          ringBytes,
			DVRRingGops:           ringGops,
			EdgeSessions:          edgeSessions,
			HasConfig:             b.cachedKeyframeHasConfig,
			Client:                b.client,
			Codec:                 b.codec,
			CodedHeight:           b.codedHeight,
			CachedKeyframeID:      b.cachedKeyframeID,
			CachedKeyframeBytes:   len(b.cachedKeyframe),
			GraceRemainingSeconds: graceRemaining,
			PublisherStalled:      stalled,
			StalledSeconds:        stalledFor,
			IngressFramesLost:     b.ingressLoss.framesLost,
			IngressChunksLost:     b.ingressLoss.chunksLost,
			IngressFramesDamaged:  b.ingressLoss.framesDamaged,
			IngressFramesExpected: b.ingressLoss.framesExpected,
			IngressChunksExpected: b.ingressLoss.chunksExpected,
			SubscriberDetails:     details,
		}
		sum.setOn(&st)
		broadcasts[obf] = st
	}

	// Add the counters folded from expired broadcasts / closed subscribers.
	r.folded.addTo(&totals)
	totals.addIngress(legBroadcaster, r.totalIngress)
	totals.addIngress(legEdge, r.totalEdgeIngress)
	totals.addIngress(legPop, r.totalPopLegIngress)
	totals.KeyframeStreamsDropped = totals.KeyframeDrops.Total()

	return RegistryStats{
		Totals:     totals,
		Broadcasts: broadcasts,
	}
}
