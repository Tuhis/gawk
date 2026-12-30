package hub

// ingressLeg is the leg a hub's ingress window measures right now: the
// origin→edge pull on an edge hub, a PoP's venue→home uplink on a hub whose
// publisher is that leg (docs/77 D16), the broadcaster→relay uplink otherwise.
type ingressLeg int

const (
	legBroadcaster ingressLeg = iota
	legEdge
	legPop
)

func (b *broadcastHub) ingressLeg() ingressLeg {
	switch {
	case b.edge:
		return legEdge
	case b.publisherKind == PublisherKindPopLeg:
		return legPop
	default:
		return legBroadcaster
	}
}

// foldIngressLocked folds a hub's ingress-loss tally into the registry total
// of the leg it CURRENTLY measures. Caller holds r.mu.
func (r *Registry) foldIngressLocked(b *broadcastHub) {
	switch b.ingressLeg() {
	case legEdge:
		r.totalEdgeIngress.add(b.ingressLoss)
	case legPop:
		r.totalPopLegIngress.add(b.ingressLoss)
	default:
		r.totalIngress.add(b.ingressLoss)
	}
}

// setPublisherKindLocked changes what the hub's publisher is, folding the
// ingress tally into the leg it was measured on first — as setRoleLocked
// does for the edge leg. Caller holds r.mu.
func (r *Registry) setPublisherKindLocked(b *broadcastHub, kind string) {
	if b.publisherKind == kind {
		return
	}
	r.foldIngressLocked(b)
	b.ingressLoss = ingressTally{}
	b.publisherKind = kind
	if kind == PublisherKindPopLeg {
		b.popFed = true // a leg that took over an older one, too
	}
}

// addIngress adds one leg's ingress tally to the totals: an edge hub's window
// measures origin→edge loss, a PoP leg's the venue's uplink, any other origin
// hub's broadcaster→relay loss. Never mixed.
func (t *TotalStats) addIngress(leg ingressLeg, x ingressTally) {
	switch leg {
	case legEdge:
		t.EdgeIngressFramesLost += x.framesLost
		t.EdgeIngressChunksLost += x.chunksLost
		t.EdgeIngressFramesDamaged += x.framesDamaged
		t.EdgeIngressFramesExpected += x.framesExpected
		t.EdgeIngressChunksExpected += x.chunksExpected
		return
	case legPop:
		t.PopLegIngressFramesLost += x.framesLost
		t.PopLegIngressChunksLost += x.chunksLost
		t.PopLegIngressFramesDamaged += x.framesDamaged
		t.PopLegIngressFramesExpected += x.framesExpected
		t.PopLegIngressChunksExpected += x.chunksExpected
		return
	}
	t.IngressFramesLost += x.framesLost
	t.IngressChunksLost += x.chunksLost
	t.IngressFramesDamaged += x.framesDamaged
	t.IngressFramesExpected += x.framesExpected
	t.IngressChunksExpected += x.chunksExpected
}

// setRoleLocked flips the hub's federation role. Per-hub ingress-loss
// counters are attributed to the hub's CURRENT role at scrape time, so counts
// accumulated under the old role are folded into that leg's totals before
// the flip. Caller holds r.mu.
func (r *Registry) setRoleLocked(b *broadcastHub, edge bool) {
	if b.edge == edge {
		return
	}
	r.foldIngressLocked(b)
	b.ingressLoss = ingressTally{}
	b.edge = edge
}
