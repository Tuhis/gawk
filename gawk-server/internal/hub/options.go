package hub

import (
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/eventbus"
)

// Options configures a Registry.
type Options struct {
	// MaxSubscribers caps concurrent subscribers per broadcast; Subscribe returns ErrFull
	// beyond it. Defaults to 15.
	MaxSubscribers int
	// QueueDepth is the per-subscriber datagram queue capacity. Defaults to
	// 1024.
	QueueDepth int

	// DVR bounds the per-broadcast DVR ring (docs/26). Only allocated for
	// broadcasts that actually have a DVR subscriber.
	DVR DVROptions

	// DVRAudio puts audio in the ring too. Off leaves audio on the live-edge
	// sideband.
	DVRAudio bool

	// LiveEdgeAudioOnReliableStream gives plain live-edge viewers the audio carrier that
	// reliable and DVR ones always get. Off by default on purpose: a
	// resilient viewer buffers 150–2000 ms, so a retransmit is free, while a
	// live-edge viewer holds only ~90–150 ms of audio (docs/20) and a
	// retransmit costs a stall once the RTT exceeds it, where the same loss is
	// otherwise a concealed 20 ms gap. Video deltas stay datagrams either way.
	LiveEdgeAudioOnReliableStream bool
	// ParityDefault is the fleet's forward-parity level (docs/34 §5.3): how
	// many parity symbols producers are asked to emit per delta frame, and the
	// ceiling on what any subscriber can be served. 0 disables the feature
	// fleet-wide: no capability is advertised, so producers emit nothing.
	ParityDefault int

	// StripedDelivery enables stripe legs (docs/35). The transport owns the
	// dial gate and capability bit; the hub reads it only to publish
	// stripeOwner on /statusz (R36), which it omits with striping off.
	StripedDelivery bool
	// StripedDVR extends striping to DVR delivery (R87, docs/91). Effective
	// only beside StripedDelivery. The transport owns the dial gate and the
	// capability bit; the hub reads it so a DVR primary honours StripeState
	// and a DVR leg is admitted only on a relay that advertised the bit.
	StripedDVR bool

	// UplinkCarriers accepts reliable carrier streams from publishers (R73,
	// docs/75 D2). The transport owns the capability bit and the stream
	// routing; the hub reads it only to keep the uplink series off /metrics
	// when it is off (G6), and the mirror keeps registryOptions complete.
	UplinkCarriers bool
	// UplinkMaxBitrateBytes is -uplink-max-bitrate in bytes/s, from which the
	// transport derives its initial QUIC receive windows (docs/75 D10). A
	// transport knob; mirrored here for the carry-all-limits test.
	UplinkMaxBitrateBytes int64

	// StripeLegLease is how long a stripe leg may go without any inbound
	// datagram before it is reaped as orphaned. Defaults to
	// DefaultStripeLegLease; for tests only, deliberately no flag.
	StripeLegLease time.Duration
	// StripeDrainLinger overrides how long a drained DVR leg lingers before
	// the relay closes it (stripeDrainLinger). For tests only, deliberately
	// no flag (the StripeLegLease precedent).
	StripeDrainLinger time.Duration

	// UndeliverableAfter overrides UndeliverableVideoAfter. For tests only,
	// deliberately no flag (the StripeLegLease precedent).
	UndeliverableAfter time.Duration

	// DVRMaxCatchup caps how much faster than live a recovering DVR subscriber
	// may send, as a multiple of the broadcast's own bitrate. Negative
	// disables the ceiling.
	DVRMaxCatchup float64

	// DVRProgressTimeout is how long a DVR subscriber may make no progress at
	// all before it is evicted (see DefaultDVRProgressTimeout).
	DVRProgressTimeout time.Duration
	// BroadcastGrace is the amount of time a broadcast ID survives after its
	// publisher disconnects, allowing it to be reclaimed. Defaults to 5 minutes.
	BroadcastGrace time.Duration

	// PublisherStallTimeout is how long a connected publisher may send NO
	// datagram at all before the broadcast is reported STALLED (not live in
	// BroadcastState, publisherStalled in /statusz). Any datagram counts:
	// every broadcaster pings TimeSync every 2 s while its page runs, while a
	// frozen page — whose QUIC keepalives the browser still answers — sends
	// nothing. Chrome wakes a tab hidden > 5 min once a minute, so a value
	// under ~90 s makes such a tab flap. 0 disables.
	PublisherStallTimeout time.Duration
	// PublisherStallEnds ends a broadcast stalled for BroadcastGrace with
	// the terminal 4000 (everyone, the publisher included) and frees its
	// slot. Off by default: the default relay only reports a stall; ending is
	// the operator's opt-in.
	PublisherStallEnds bool

	MaxBroadcasts       int
	MaxTotalSubscribers int
	MaxBandwidthBytes   int64

	// MaxKeyframeBytes caps a single keyframe stream message (header + config +
	// payload); a publisher stream exceeding it is cancelled and not cached.
	// Defaults to wire.MaxKeyframeBytes.
	MaxKeyframeBytes int
	// KeyframeWriteTimeout bounds how long a single keyframe write to one
	// subscriber may block on flow control before the stream is cancelled and
	// the subscriber recovers at the next keyframe. Defaults to 1s.
	KeyframeWriteTimeout time.Duration

	// Hooks is what the registry calls out to. A relay binds them after
	// construction (Registry.Bind), once the subsystems behind them exist.
	Hooks Hooks

	// StatsKey keys ObfuscateID (docs/22): 32 bytes, shared across the fleet
	// so one broadcast keeps ONE obfuscated identity in every pod's /statusz
	// and gawk_broadcast_* series. Empty falls back to a fresh per-process key.
	StatsKey []byte
}

// Hooks is the registry's view of the subsystems around it: the cluster
// coordinator, the rooms, the PoP reservations, the event bus and the usage
// metrics. Every field may be nil, which is that subsystem's off switch.
type Hooks struct {
	// The lifecycle hooks (docs/22) are invoked OUTSIDE the registry lock
	// (in cluster mode they do Kubernetes API I/O):
	// OnPublisherClosed when the grace timer starts (the Lease stops renewing);
	// OnBroadcastExpired when grace-GC deletes the hub (the Lease is deleted).
	OnPublisherClosed  func(broadcastID string)
	OnBroadcastExpired func(broadcastID string)
	// OnPublisherStalled reports a stall transition, fired by
	// SweepStalledPublishers outside the lock, once per transition, ORIGIN
	// hubs only, so a room homed on another pod can show the tile away
	// (docs/44 §4.9). Nil in single-pod mode.
	OnPublisherStalled func(broadcastID string, stalled bool)
	// OnOriginEnded reports an ORIGIN hub's removal (grace expiry, end, or
	// termination) with its lifetime and peak audience, for the usage
	// histograms (docs/61). Invoked outside the lock; nil disables it. A hub
	// that never had a publisher reports nothing.
	OnOriginEnded func(BroadcastEnd)
	// OnEvent receives one bus event per broadcast lifecycle transition
	// (docs/51): started, ended with its reason, the away/back pair and
	// the coalesced viewer counts. It MUST NOT block — most call sites hold
	// the registry lock, and the publisher's contract is a non-blocking send.
	// Nil is the off switch.
	OnEvent func(eventbus.Event)

	// IDReserved reports whether a freshly minted broadcast ID names a live
	// room (docs/44 §4.2): /publish never mints an ID that a room owns, which
	// is the hub's half of keeping the two code namespaces disjoint. Nil (the
	// -rooms-off shape) reserves nothing.
	IDReserved func(id string) bool

	// PopOf names the R74 PoP relay a broadcast is published through
	// (docs/76), for the event bus. Nil, or "", means none. It MUST NOT
	// block: like OnEvent it is read under the registry lock.
	PopOf func(id string) string
}

// carrierWriteTimeout is the deadline budget for placing ONE record on a
// carrier (the open's prologue and the record write share it):
// CarrierWriteTimeout, or KeyframeWriteTimeout when that is tighter.
func (o Options) carrierWriteTimeout() time.Duration {
	if o.KeyframeWriteTimeout > 0 && o.KeyframeWriteTimeout < CarrierWriteTimeout {
		return o.KeyframeWriteTimeout
	}
	return CarrierWriteTimeout
}
