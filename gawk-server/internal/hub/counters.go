package hub

// hubCounters is every monotonic counter one broadcast keeps: what its
// publisher sent in, what its subscribers were sent, and what was dropped on
// the way. A broadcastHub embeds one (its own traffic plus what its closed
// subscribers folded in), and the Registry holds one more, `folded`, for
// everything whose owner is gone: an expired hub, or a subscriber that
// closed after its hub did.
//
// It exists because the same list used to be written out in eleven places
// (two stats structs, the registry's and the hub's fields, four spots in
// the snapshot and three folds), and a fold that missed a counter made a
// fleet total go backwards (docs/35 finding 3). A counter is now declared
// here, added in add, and published in addTo and setOn; counters_test.go
// fails if any of those three misses a field.
//
// Only counters, and structs of counters, belong here: gauges (subscriber
// counts, ring sizes) are computed per snapshot, and the ingress-loss tally
// is folded per leg (foldIngressLocked).
type hubCounters struct {
	framesRelayed             uint64
	datagramsRelayed          uint64
	datagramsDropped          uint64
	badDatagrams              uint64
	bandwidthDroppedDatagrams uint64
	bandwidthDroppedBytes     uint64
	keyframeStreamsIn         uint64
	keyframeBytesIn           uint64
	keyframeStreamsOversize   uint64
	ingressDatagramBytes      uint64
	keyframeStreamsSent       uint64
	keyframeDrops             KeyframeDrops
	sendErrors                uint64
	egressDatagramBytes       uint64
	egressKeyframeBytes       uint64
	// Carrier delivery (docs/24).
	carrierStreams        uint64
	carrierRecords        uint64
	carrierRecordsDropped uint64
	carrierQueueOverflow  uint64
	egressCarrierBytes    uint64
	// DVR subscribers' resyncs (docs/26).
	dvrResyncs uint64
	// Parity symbols actually forwarded, their bytes (a slice of the egress
	// counters, not a third kind), and symbols dropped because the
	// subscriber's k was lower (docs/34).
	parityDatagramsForwarded uint64
	egressParityBytes        uint64
	paritySuppressed         uint64
	// Delta datagrams withheld from striped primaries. A leg's non-matching
	// share is routing, not suppression, and is deliberately not counted.
	stripeSuppressedDatagrams uint64
	stripeTransitions         uint64
	// Leg sessions the relay reaped as orphaned.
	stripeLegsReaped uint64
	// Uplink carriers (R73): accepted, records ingested, records dropped as
	// stale, carriers refused over MaxUplinkCarriers.
	uplinkCarriers         uint64
	uplinkRecords          uint64
	uplinkRecordsStale     uint64
	uplinkCarriersRejected uint64
}

// add folds o into c.
func (c *hubCounters) add(o *hubCounters) {
	c.framesRelayed += o.framesRelayed
	c.datagramsRelayed += o.datagramsRelayed
	c.datagramsDropped += o.datagramsDropped
	c.badDatagrams += o.badDatagrams
	c.bandwidthDroppedDatagrams += o.bandwidthDroppedDatagrams
	c.bandwidthDroppedBytes += o.bandwidthDroppedBytes
	c.keyframeStreamsIn += o.keyframeStreamsIn
	c.keyframeBytesIn += o.keyframeBytesIn
	c.keyframeStreamsOversize += o.keyframeStreamsOversize
	c.ingressDatagramBytes += o.ingressDatagramBytes
	c.keyframeStreamsSent += o.keyframeStreamsSent
	c.keyframeDrops.add(o.keyframeDrops)
	c.sendErrors += o.sendErrors
	c.egressDatagramBytes += o.egressDatagramBytes
	c.egressKeyframeBytes += o.egressKeyframeBytes
	c.carrierStreams += o.carrierStreams
	c.carrierRecords += o.carrierRecords
	c.carrierRecordsDropped += o.carrierRecordsDropped
	c.carrierQueueOverflow += o.carrierQueueOverflow
	c.egressCarrierBytes += o.egressCarrierBytes
	c.dvrResyncs += o.dvrResyncs
	c.parityDatagramsForwarded += o.parityDatagramsForwarded
	c.egressParityBytes += o.egressParityBytes
	c.paritySuppressed += o.paritySuppressed
	c.stripeSuppressedDatagrams += o.stripeSuppressedDatagrams
	c.stripeTransitions += o.stripeTransitions
	c.stripeLegsReaped += o.stripeLegsReaped
	c.uplinkCarriers += o.uplinkCarriers
	c.uplinkRecords += o.uplinkRecords
	c.uplinkRecordsStale += o.uplinkRecordsStale
	c.uplinkCarriersRejected += o.uplinkCarriersRejected
}

// addTo adds c to the fleet totals /statusz and the collector publish.
func (c *hubCounters) addTo(t *TotalStats) {
	t.FramesRelayed += c.framesRelayed
	t.DatagramsRelayed += c.datagramsRelayed
	t.DatagramsDropped += c.datagramsDropped
	t.BadDatagrams += c.badDatagrams
	t.BandwidthDroppedDatagrams += c.bandwidthDroppedDatagrams
	t.BandwidthDroppedBytes += c.bandwidthDroppedBytes
	t.KeyframeStreamsIn += c.keyframeStreamsIn
	t.KeyframeBytesIn += c.keyframeBytesIn
	t.KeyframeStreamsOversize += c.keyframeStreamsOversize
	t.IngressDatagramBytes += c.ingressDatagramBytes
	t.KeyframeStreamsSent += c.keyframeStreamsSent
	t.KeyframeDrops.add(c.keyframeDrops)
	t.SendErrors += c.sendErrors
	t.EgressDatagramBytes += c.egressDatagramBytes
	t.EgressKeyframeBytes += c.egressKeyframeBytes
	t.CarrierStreams += c.carrierStreams
	t.CarrierRecords += c.carrierRecords
	t.CarrierRecordsDropped += c.carrierRecordsDropped
	t.CarrierQueueOverflow += c.carrierQueueOverflow
	t.EgressCarrierBytes += c.egressCarrierBytes
	t.DVRResyncs += c.dvrResyncs
	t.ParityDatagramsForwarded += c.parityDatagramsForwarded
	t.EgressParityBytes += c.egressParityBytes
	t.ParitySuppressed += c.paritySuppressed
	t.StripeSuppressedDatagrams += c.stripeSuppressedDatagrams
	t.StripeTransitions += c.stripeTransitions
	t.StripeLegsReaped += c.stripeLegsReaped
	t.UplinkCarriers += c.uplinkCarriers
	t.UplinkRecords += c.uplinkRecords
	t.UplinkRecordsStale += c.uplinkRecordsStale
	t.UplinkCarriersRejected += c.uplinkCarriersRejected
}

// setOn writes c as one broadcast's counters.
func (c *hubCounters) setOn(st *Stats) {
	st.FramesRelayed = c.framesRelayed
	st.DatagramsRelayed = c.datagramsRelayed
	st.DatagramsDropped = c.datagramsDropped
	st.BadDatagrams = c.badDatagrams
	st.BandwidthDroppedDatagrams = c.bandwidthDroppedDatagrams
	st.BandwidthDroppedBytes = c.bandwidthDroppedBytes
	st.KeyframeStreamsIn = c.keyframeStreamsIn
	st.KeyframeBytesIn = c.keyframeBytesIn
	st.KeyframeStreamsOversize = c.keyframeStreamsOversize
	st.IngressDatagramBytes = c.ingressDatagramBytes
	st.KeyframeStreamsSent = c.keyframeStreamsSent
	st.KeyframeDrops = c.keyframeDrops
	st.KeyframeStreamsDropped = c.keyframeDrops.Total()
	st.SendErrors = c.sendErrors
	st.EgressDatagramBytes = c.egressDatagramBytes
	st.EgressKeyframeBytes = c.egressKeyframeBytes
	st.CarrierStreams = c.carrierStreams
	st.CarrierRecords = c.carrierRecords
	st.CarrierRecordsDropped = c.carrierRecordsDropped
	st.CarrierQueueOverflow = c.carrierQueueOverflow
	st.EgressCarrierBytes = c.egressCarrierBytes
	st.DVRResyncs = c.dvrResyncs
	st.ParityDatagramsForwarded = c.parityDatagramsForwarded
	st.EgressParityBytes = c.egressParityBytes
	st.ParitySuppressed = c.paritySuppressed
	st.StripeSuppressedDatagrams = c.stripeSuppressedDatagrams
	st.StripeTransitions = c.stripeTransitions
	st.StripeLegsReaped = c.stripeLegsReaped
	st.UplinkCarriers = c.uplinkCarriers
	st.UplinkRecords = c.uplinkRecords
	st.UplinkRecordsStale = c.uplinkRecordsStale
	st.UplinkCarriersRejected = c.uplinkCarriersRejected
}

// counters is what this subscriber has counted so far, as the hub counters
// it folds into. Its own fields are atomics because its drains count off
// the registry lock; a live subscriber is summed per snapshot, and a closed
// one is folded once its drains have finished (Subscriber.Close).
func (s *Subscriber) counters() hubCounters {
	return hubCounters{
		datagramsDropped:      s.dropped.Load(),
		keyframeStreamsSent:   s.keyframesSent.Load(),
		keyframeDrops:         s.keyframeDrops(),
		sendErrors:            s.sendErrors.Load(),
		egressDatagramBytes:   s.egressDatagramBytes.Load(),
		egressParityBytes:     s.egressParityBytes.Load(),
		egressKeyframeBytes:   s.egressKeyframeBytes.Load(),
		carrierStreams:        s.carrierStreams.Load(),
		carrierRecords:        s.carrierRecords.Load(),
		carrierRecordsDropped: s.carrierRecordsDropped.Load(),
		carrierQueueOverflow:  s.carrierQueueOverflow.Load(),
		egressCarrierBytes:    s.egressCarrierBytes.Load(),
		dvrResyncs:            s.dvrResyncs.Load(),
		stripeTransitions:     s.stripeTransitions.Load(),
	}
}

// sinkLocked is where a count for this hub goes now: the hub's own counters
// while it is registered, the registry's folded totals once it has been
// removed. Goroutines outlive their broadcast (a drain working through its
// backlog, a publisher session whose read loop has not noticed the kill),
// and a count left on the removed hub's struct is read by nothing again.
// Caller holds Registry.mu.
func (b *broadcastHub) sinkLocked() *hubCounters {
	if r := b.registry; r.hubs[b.id] != b {
		return &r.folded
	}
	return &b.hubCounters
}
