package hub

// Counters is every monotonic counter one broadcast keeps: what its publisher
// sent in, what its subscribers were sent, and what was dropped on the way. A
// broadcastHub embeds one (its own traffic plus what its closed subscribers
// folded in), and the Registry holds one more, `folded`, for everything whose
// owner is gone: an expired hub, or a subscriber that closed after its hub did.
// Stats and TotalStats embed it too, so what is counted is what /statusz and
// the metrics collector publish: a counter is declared here and added in add,
// and TestCountersAddCarriesEveryField fails if add misses it.
//
// Only counters, and structs of counters, belong here: gauges (subscriber
// counts, ring sizes) are computed per snapshot, and the ingress-loss tally
// is folded per leg (foldIngressLocked).
type Counters struct {
	FramesRelayed             uint64 `json:"framesRelayed"`    // deltas (datagram, chunk 0) + keyframes (stream)
	DatagramsRelayed          uint64 `json:"datagramsRelayed"` // delta datagrams fanned out (before per-sub drops)
	DatagramsDropped          uint64 `json:"datagramsDropped"` // per-subscriber datagram drops: queue overflows + bandwidth-limit drops
	BadDatagrams              uint64 `json:"badDatagrams"`     // unparseable/unknown datagrams dropped
	BandwidthDroppedDatagrams uint64 `json:"bandwidthDroppedDatagrams"`
	BandwidthDroppedBytes     uint64 `json:"bandwidthDroppedBytes"`

	// Ingress = publisher→relay, egress = relay→subscribers (docs/13).
	KeyframeStreamsIn       uint64        `json:"keyframeStreamsIn"`       // keyframes ingested from the publisher
	KeyframeBytesIn         uint64        `json:"keyframeBytesIn"`         // total bytes of ingested keyframes
	KeyframeStreamsOversize uint64        `json:"keyframeStreamsOversize"` // publisher streams rejected over MaxKeyframeBytes
	IngressDatagramBytes    uint64        `json:"ingressDatagramBytes"`    // valid delta/config datagram bytes from the publisher
	KeyframeStreamsSent     uint64        `json:"keyframeStreamsSent"`     // keyframe streams fully delivered to subscribers
	KeyframeDrops           KeyframeDrops `json:"keyframeDrops"`
	SendErrors              uint64        `json:"sendErrors"`          // datagram write failures to subscribers
	EgressDatagramBytes     uint64        `json:"egressDatagramBytes"` // datagram bytes actually written to subscribers
	EgressKeyframeBytes     uint64        `json:"egressKeyframeBytes"` // keyframe stream bytes fully delivered

	// Reliable delivery (docs/24).
	CarrierStreams        uint64 `json:"carrierStreams"`        // carrier streams opened
	CarrierRecords        uint64 `json:"carrierRecords"`        // records fully written to carriers
	CarrierRecordsDropped uint64 `json:"carrierRecordsDropped"` // records dropped: dead carrier, open/write failure
	// CarrierQueueOverflow counts deltas dropped at the queue because a
	// reliable subscriber's drain fell behind — a slice of DatagramsDropped,
	// not a separate budget.
	CarrierQueueOverflow uint64 `json:"carrierQueueOverflow"`
	EgressCarrierBytes   uint64 `json:"egressCarrierBytes"` // carrier bytes written (prologues + records)

	// DVRResyncs counts viewers whose stall outlived the ring (docs/26).
	// From here on every counter is omitted when zero.
	DVRResyncs uint64 `json:"dvrResyncs,omitempty"`

	// Forward parity (docs/34): symbols forwarded, and symbols withheld
	// because the subscriber's k was lower.
	ParityDatagramsForwarded uint64 `json:"parityDatagramsForwarded,omitempty"`
	ParitySuppressed         uint64 `json:"paritySuppressed,omitempty"`
	// EgressParityBytes is parity's share of EgressDatagramBytes and, for
	// carrier delivery (docs/75 D11), of EgressCarrierBytes — a SLICE of those
	// totals, not a sibling; summing them would double-count.
	EgressParityBytes uint64 `json:"egressParityBytes,omitempty"`

	// Delta datagrams withheld from striped primaries. A leg's non-matching
	// share is routing, not suppression, and is deliberately not counted.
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
	// carriers refused over the per-publisher limit.
	UplinkCarriers         uint64 `json:"uplinkCarriers,omitempty"`
	UplinkRecords          uint64 `json:"uplinkRecords,omitempty"`
	UplinkRecordsStale     uint64 `json:"uplinkRecordsStale,omitempty"`
	UplinkCarriersRejected uint64 `json:"uplinkCarriersRejected,omitempty"`
}

// add folds o into c.
func (c *Counters) add(o *Counters) {
	c.FramesRelayed += o.FramesRelayed
	c.DatagramsRelayed += o.DatagramsRelayed
	c.DatagramsDropped += o.DatagramsDropped
	c.BadDatagrams += o.BadDatagrams
	c.BandwidthDroppedDatagrams += o.BandwidthDroppedDatagrams
	c.BandwidthDroppedBytes += o.BandwidthDroppedBytes
	c.KeyframeStreamsIn += o.KeyframeStreamsIn
	c.KeyframeBytesIn += o.KeyframeBytesIn
	c.KeyframeStreamsOversize += o.KeyframeStreamsOversize
	c.IngressDatagramBytes += o.IngressDatagramBytes
	c.KeyframeStreamsSent += o.KeyframeStreamsSent
	c.KeyframeDrops.add(o.KeyframeDrops)
	c.SendErrors += o.SendErrors
	c.EgressDatagramBytes += o.EgressDatagramBytes
	c.EgressKeyframeBytes += o.EgressKeyframeBytes
	c.CarrierStreams += o.CarrierStreams
	c.CarrierRecords += o.CarrierRecords
	c.CarrierRecordsDropped += o.CarrierRecordsDropped
	c.CarrierQueueOverflow += o.CarrierQueueOverflow
	c.EgressCarrierBytes += o.EgressCarrierBytes
	c.DVRResyncs += o.DVRResyncs
	c.ParityDatagramsForwarded += o.ParityDatagramsForwarded
	c.EgressParityBytes += o.EgressParityBytes
	c.ParitySuppressed += o.ParitySuppressed
	c.StripeSuppressedDatagrams += o.StripeSuppressedDatagrams
	c.StripeTransitions += o.StripeTransitions
	c.StripeLegsReaped += o.StripeLegsReaped
	c.UplinkCarriers += o.UplinkCarriers
	c.UplinkRecords += o.UplinkRecords
	c.UplinkRecordsStale += o.UplinkRecordsStale
	c.UplinkCarriersRejected += o.UplinkCarriersRejected
}

// counters is what this subscriber has counted so far, as the hub counters
// it folds into. Its own fields are atomics because its drains count off
// the registry lock; a live subscriber is summed per snapshot, and a closed
// one is folded once its drains have finished (Subscriber.Close).
func (s *Subscriber) counters() Counters {
	return Counters{
		DatagramsDropped:      s.dropped.Load(),
		KeyframeStreamsSent:   s.keyframesSent.Load(),
		KeyframeDrops:         s.keyframeDrops(),
		SendErrors:            s.sendErrors.Load(),
		EgressDatagramBytes:   s.egressDatagramBytes.Load(),
		EgressParityBytes:     s.egressParityBytes.Load(),
		EgressKeyframeBytes:   s.egressKeyframeBytes.Load(),
		CarrierStreams:        s.carrierStreams.Load(),
		CarrierRecords:        s.carrierRecords.Load(),
		CarrierRecordsDropped: s.carrierRecordsDropped.Load(),
		CarrierQueueOverflow:  s.carrierQueueOverflow.Load(),
		EgressCarrierBytes:    s.egressCarrierBytes.Load(),
		DVRResyncs:            s.dvrResyncs.Load(),
		StripeTransitions:     s.stripeTransitions.Load(),
	}
}

// sinkLocked is where a count for this hub goes now: the hub's own counters
// while it is registered, the registry's folded totals once it has been
// removed. Goroutines outlive their broadcast (a drain working through its
// backlog, a publisher session whose read loop has not noticed the kill),
// and a count left on the removed hub's struct is read by nothing again.
// Caller holds Registry.mu.
func (b *broadcastHub) sinkLocked() *Counters {
	if r := b.registry; r.hubs[b.id] != b {
		return &r.folded
	}
	return &b.Counters
}
