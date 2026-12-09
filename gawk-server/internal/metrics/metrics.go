// Package metrics owns everything Prometheus (R9, docs/13): the base
// registry (runtime collectors + build info), the hub registry collector, and
// the transport-layer connection counters. The hub itself stays free of
// Prometheus imports — its existing counters are the single source of truth,
// snapshotted here into const metrics so /metrics and /statusz can never
// disagree.
package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	dto "github.com/prometheus/client_model/go"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/mediaprobe"
)

// NewBaseRegistry builds the process-level Prometheus registry: Go runtime +
// process collectors and gawk_build_info carrying the ldflags-stamped version.
func NewBaseRegistry(version string) *prometheus.Registry {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector())
	reg.MustRegister(collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	build := prometheus.NewGaugeVec(prometheus.GaugeOpts{
		Name: "gawk_build_info",
		Help: "Build information; the value is always 1.",
	}, []string{"version"})
	build.WithLabelValues(version).Set(1)
	reg.MustRegister(build)
	return reg
}

// Metric name vocabulary (docs/13): per-broadcast series are
// gawk_broadcast_*{broadcast=<obfuscated id>} and vanish when a broadcast is
// GC'd; registry-lifetime totals (which include folded/expired broadcasts and
// only ever grow) are gawk_relay_* — those are the ones for long-range rate
// queries. The broadcast label is the same per-process HMAC obfuscation as
// /statusz keys; raw IDs are joinable and must never appear here.

// counterSeries is one logical counter: a gawk_broadcast_* family, labelled
// by broadcast, and its gawk_relay_* twin over the registry's lifetime.
//
// The table below is the whole list. A counter used to be a struct field, a
// newDesc call, an entry in the describe list and one line in each half of
// Collect; a twin that was forgotten in one of the five was a series that
// silently did not exist. Now it is one entry here, and its two halves
// cannot drift apart.
type counterSeries struct {
	// name and help are the family's, without the gawk_broadcast_ or
	// gawk_relay_ prefix.
	name, help string
	// label is the family's extra label ("kind", "reason"); "" for none.
	label string
	// only limits the per-broadcast series to the hubs it is true for: an
	// ingress-loss window is published under the family of the leg it
	// measures and no other. The relay twin is always emitted.
	only func(*hub.Stats) bool
	// uplink marks R73's series: described and collected only on a relay
	// with -uplink-carriers on, so turning it off leaves /metrics as before.
	uplink  bool
	samples []sample
}

// sample is one series of a family: the label's value (when the family has
// one) and where its number comes from in each snapshot.
type sample struct {
	value     string
	broadcast func(*hub.Stats) uint64
	relay     func(*hub.TotalStats) uint64
}

// Loss attribution by leg (R17 W6): an edge hub's ingress window is
// origin→edge loss; a PoP leg's the venue's uplink (docs/77 D16); any other
// origin hub's broadcaster→relay loss. Never mixed.
func onEdgeLeg(s *hub.Stats) bool { return s.Role == "edge" }
func onPopLeg(s *hub.Stats) bool {
	return s.Role != "edge" && s.PublisherKind == hub.PublisherKindPopLeg
}
func onBroadcasterLeg(s *hub.Stats) bool { return !onEdgeLeg(s) && !onPopLeg(s) }

var counterTable = []counterSeries{
	{
		name:  "frames_relayed_total",
		help:  "Frames relayed; rate() approximates relay-side fps.",
		label: "kind",
		samples: []sample{
			{value: "delta", broadcast: func(s *hub.Stats) uint64 { return s.FramesRelayed - s.KeyframeStreamsIn }, relay: func(t *hub.TotalStats) uint64 { return t.FramesRelayed - t.KeyframeStreamsIn }},
			{value: "keyframe", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeStreamsIn }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeStreamsIn }},
		},
	},
	{
		name: "datagrams_relayed_total",
		help: "Delta datagrams fanned out (before per-subscriber drops).",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.DatagramsRelayed }, relay: func(t *hub.TotalStats) uint64 { return t.DatagramsRelayed }},
		},
	},
	{
		name:  "datagrams_dropped_total",
		help:  "Per-subscriber datagram drops: queue_full = slow viewer, carrier_queue_full = R19 resilient viewer whose carrier drain fell behind (holes a reliable stream, viewer freezes to keyframe), bandwidth = configured egress cap.",
		label: "reason",
		samples: []sample{
			{value: "queue_full", broadcast: func(s *hub.Stats) uint64 {
				return queueFull(s.DatagramsDropped, s.BandwidthDroppedDatagrams, s.CarrierQueueOverflow)
			}, relay: func(t *hub.TotalStats) uint64 {
				return queueFull(t.DatagramsDropped, t.BandwidthDroppedDatagrams, t.CarrierQueueOverflow)
			}},
			{value: "carrier_queue_full", broadcast: func(s *hub.Stats) uint64 { return s.CarrierQueueOverflow }, relay: func(t *hub.TotalStats) uint64 { return t.CarrierQueueOverflow }},
			{value: "bandwidth", broadcast: func(s *hub.Stats) uint64 { return s.BandwidthDroppedDatagrams }, relay: func(t *hub.TotalStats) uint64 { return t.BandwidthDroppedDatagrams }},
		},
	},
	{
		name: "bad_datagrams_total",
		help: "Malformed publisher datagrams dropped.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.BadDatagrams }, relay: func(t *hub.TotalStats) uint64 { return t.BadDatagrams }},
		},
	},
	{
		name: "send_errors_total",
		help: "Datagram write failures to subscribers.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.SendErrors }, relay: func(t *hub.TotalStats) uint64 { return t.SendErrors }},
		},
	},
	{
		name: "ingress_frames_lost_total",
		help: "Frames the publisher sent that never reached the relay (broadcaster-to-relay loss; origin hubs only).",
		only: onBroadcasterLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesLost }, relay: func(t *hub.TotalStats) uint64 { return t.IngressFramesLost }},
		},
	},
	{
		name: "ingress_chunks_lost_total",
		help: "Missing chunks of frames that arrived incomplete (partial broadcaster-to-relay loss; origin hubs only).",
		only: onBroadcasterLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksLost }, relay: func(t *hub.TotalStats) uint64 { return t.IngressChunksLost }},
		},
	},
	{
		name: "ingress_frames_damaged_total",
		help: "Frames that reached the relay with at least one chunk missing; with frames_lost, the frames no viewer can decode (docs/75 RU0; origin hubs only).",
		only: onBroadcasterLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesDamaged }, relay: func(t *hub.TotalStats) uint64 { return t.IngressFramesDamaged }},
		},
	},
	{
		name: "ingress_frames_expected_total",
		help: "Frames the ingress window has accounted for (its frameID span): the denominator of the leg-A frame-loss ratio (origin hubs only).",
		only: onBroadcasterLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesExpected }, relay: func(t *hub.TotalStats) uint64 { return t.IngressFramesExpected }},
		},
	},
	{
		name: "ingress_chunks_expected_total",
		help: "Chunks of the frames that reached the relay: the denominator of the leg-A chunk-loss ratio (origin hubs only).",
		only: onBroadcasterLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksExpected }, relay: func(t *hub.TotalStats) uint64 { return t.IngressChunksExpected }},
		},
	},
	{
		name: "edge_ingress_frames_lost_total",
		help: "Frames lost on the origin-to-edge leg (R17; edge hubs only — a separate family from the broadcaster-leg window, never mixed).",
		only: onEdgeLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesLost }, relay: func(t *hub.TotalStats) uint64 { return t.EdgeIngressFramesLost }},
		},
	},
	{
		name: "edge_ingress_chunks_lost_total",
		help: "Chunks lost on the origin-to-edge leg (R17; edge hubs only).",
		only: onEdgeLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksLost }, relay: func(t *hub.TotalStats) uint64 { return t.EdgeIngressChunksLost }},
		},
	},
	{
		name: "edge_ingress_frames_damaged_total",
		help: "Frames that reached the edge with at least one chunk missing (edge hubs only).",
		only: onEdgeLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesDamaged }, relay: func(t *hub.TotalStats) uint64 { return t.EdgeIngressFramesDamaged }},
		},
	},
	{
		name: "edge_ingress_frames_expected_total",
		help: "Frames the edge's ingress window has accounted for (edge hubs only).",
		only: onEdgeLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesExpected }, relay: func(t *hub.TotalStats) uint64 { return t.EdgeIngressFramesExpected }},
		},
	},
	{
		name: "edge_ingress_chunks_expected_total",
		help: "Chunks of the frames that reached the edge (edge hubs only).",
		only: onEdgeLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksExpected }, relay: func(t *hub.TotalStats) uint64 { return t.EdgeIngressChunksExpected }},
		},
	},
	{
		name: "pop_leg_ingress_frames_lost_total",
		help: "Frames lost on a PoP's uplink leg, the venue's internet line to home (docs/77 D16; hubs whose publisher is a PoP leg only — never in the broadcaster-leg family).",
		only: onPopLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesLost }, relay: func(t *hub.TotalStats) uint64 { return t.PopLegIngressFramesLost }},
		},
	},
	{
		name: "pop_leg_ingress_chunks_lost_total",
		help: "Chunks lost on a PoP's uplink leg (docs/77 D16).",
		only: onPopLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksLost }, relay: func(t *hub.TotalStats) uint64 { return t.PopLegIngressChunksLost }},
		},
	},
	{
		name: "pop_leg_ingress_frames_damaged_total",
		help: "Frames that reached home over a PoP's uplink leg with at least one chunk missing (docs/77 D16).",
		only: onPopLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesDamaged }, relay: func(t *hub.TotalStats) uint64 { return t.PopLegIngressFramesDamaged }},
		},
	},
	{
		name: "pop_leg_ingress_frames_expected_total",
		help: "Frames a PoP leg's ingress window has accounted for (docs/77 D16).",
		only: onPopLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressFramesExpected }, relay: func(t *hub.TotalStats) uint64 { return t.PopLegIngressFramesExpected }},
		},
	},
	{
		name: "pop_leg_ingress_chunks_expected_total",
		help: "Chunks of the frames that reached home over a PoP's uplink leg (docs/77 D16).",
		only: onPopLeg,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.IngressChunksExpected }, relay: func(t *hub.TotalStats) uint64 { return t.PopLegIngressChunksExpected }},
		},
	},
	{
		name:  "ingress_bytes_total",
		help:  "Bytes received from the publisher.",
		label: "kind",
		samples: []sample{
			{value: "delta", broadcast: func(s *hub.Stats) uint64 { return s.IngressDatagramBytes }, relay: func(t *hub.TotalStats) uint64 { return t.IngressDatagramBytes }},
			{value: "keyframe", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeBytesIn }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeBytesIn }},
		},
	},
	{
		name:  "egress_bytes_total",
		help:  "Bytes actually delivered to subscribers.",
		label: "kind",
		samples: []sample{
			{value: "delta", broadcast: func(s *hub.Stats) uint64 { return s.EgressDatagramBytes }, relay: func(t *hub.TotalStats) uint64 { return t.EgressDatagramBytes }},
			{value: "keyframe", broadcast: func(s *hub.Stats) uint64 { return s.EgressKeyframeBytes }, relay: func(t *hub.TotalStats) uint64 { return t.EgressKeyframeBytes }},
			{value: "carrier", broadcast: func(s *hub.Stats) uint64 { return s.EgressCarrierBytes }, relay: func(t *hub.TotalStats) uint64 { return t.EgressCarrierBytes }},
		},
	},
	{
		name: "bandwidth_dropped_bytes_total",
		help: "Bytes dropped by the configured egress bandwidth cap (datagrams and keyframes).",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.BandwidthDroppedBytes }, relay: func(t *hub.TotalStats) uint64 { return t.BandwidthDroppedBytes }},
		},
	},
	{
		name: "keyframe_streams_in_total",
		help: "Keyframe streams ingested from the publisher; rate() is the GOP cadence.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.KeyframeStreamsIn }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeStreamsIn }},
		},
	},
	{
		name: "keyframe_streams_sent_total",
		help: "Keyframe streams fully delivered to subscribers.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.KeyframeStreamsSent }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeStreamsSent }},
		},
	},
	{
		name:  "keyframe_streams_dropped_total",
		help:  "Keyframe streams dropped per subscriber; superseded is benign, slow is a stalling viewer.",
		label: "reason",
		samples: []sample{
			{value: "superseded", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeDrops.Superseded }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeDrops.Superseded }},
			{value: "slow", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeDrops.Slow }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeDrops.Slow }},
			{value: "bandwidth", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeDrops.Bandwidth }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeDrops.Bandwidth }},
			{value: "open_failed", broadcast: func(s *hub.Stats) uint64 { return s.KeyframeDrops.OpenFailed }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeDrops.OpenFailed }},
		},
	},
	{
		name: "keyframe_streams_oversize_total",
		help: "Publisher keyframe streams rejected over max-keyframe-bytes.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.KeyframeStreamsOversize }, relay: func(t *hub.TotalStats) uint64 { return t.KeyframeStreamsOversize }},
		},
	},
	{
		name: "carrier_streams_total",
		help: "R19 reliable carrier streams opened to resilient subscribers (~2/GOP each).",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.CarrierStreams }, relay: func(t *hub.TotalStats) uint64 { return t.CarrierStreams }},
		},
	},
	{
		name: "carrier_records_total",
		help: "Delta datagrams delivered as reliable carrier records (R19).",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.CarrierRecords }, relay: func(t *hub.TotalStats) uint64 { return t.CarrierRecords }},
		},
	},
	{
		name: "carrier_records_dropped_total",
		help: "Carrier records dropped: dead carrier after a stall/cancel, or stream-open failure (R19). Bandwidth-cap drops count as datagram bandwidth drops instead.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.CarrierRecordsDropped }, relay: func(t *hub.TotalStats) uint64 { return t.CarrierRecordsDropped }},
		},
	},
	{
		name: "dvr_resyncs_total",
		help: "R21 DVR subscribers resynced after their cursor fell off the ring's tail — the mode's only frame loss. Rising means stalls are outliving -dvr-window.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.DVRResyncs }, relay: func(t *hub.TotalStats) uint64 { return t.DVRResyncs }},
		},
	},
	{
		name: "parity_datagrams_total",
		help: "R29 forward-parity symbols forwarded to subscribers. The relay computes none of these — it forwards a per-subscriber prefix of what the producer emitted.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.ParityDatagramsForwarded }, relay: func(t *hub.TotalStats) uint64 { return t.ParityDatagramsForwarded }},
		},
	},
	{
		name: "parity_suppressed_total",
		help: "R29 parity symbols NOT forwarded because the subscriber's level was lower. Rising against parity_datagrams_total is the per-subscriber filter working, not a fault.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.ParitySuppressed }, relay: func(t *hub.TotalStats) uint64 { return t.ParitySuppressed }},
		},
	},
	{
		name: "egress_parity_bytes_total",
		help: "Bytes of R29 parity actually written to subscribers. A SLICE of egress_bytes_total{kind=\"delta\"} and, for reliable and DVR viewers (R73 D11), of {kind=\"carrier\"} — not a sibling: adding them double-counts. This is what makes the fleet cost of -parity-default measurable rather than modelled.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.EgressParityBytes }, relay: func(t *hub.TotalStats) uint64 { return t.EgressParityBytes }},
		},
	},
	{
		name: "stripe_suppressed_datagrams_total",
		help: "R30 delta datagrams withheld from striped primaries because their legs carry them (docs/35 §7). A leg's non-matching share is routing, not suppression, and is not counted.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.StripeSuppressedDatagrams }, relay: func(t *hub.TotalStats) uint64 { return t.StripeSuppressedDatagrams }},
		},
	},
	{
		name: "stripe_transitions_total",
		help: "R30 stripe suppression level flips observed (engage or release; the 1 Hz refresh does not count). Churning against a flat stripe_legs gauge is the flapping signature.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.StripeTransitions }, relay: func(t *hub.TotalStats) uint64 { return t.StripeTransitions }},
		},
	},
	{
		name: "stripe_legs_reaped_total",
		help: "R30 stripe-leg sessions the relay ended as orphaned (docs/35 \u00a714): owner-reaped when their primary session closed, or lease-reaped after inbound silence. Zero on a healthy fleet \u2014 rising means viewers are losing primaries without tearing their legs down.",
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.StripeLegsReaped }, relay: func(t *hub.TotalStats) uint64 { return t.StripeLegsReaped }},
		},
	},
	{
		name:   "uplink_carriers_total",
		help:   "R73 reliable carrier streams accepted from the publisher (docs/75 D2): one per GOP while the broadcaster's Reliable delivery is engaged, 0 for a datagram broadcaster.",
		uplink: true,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.UplinkCarriers }, relay: func(t *hub.TotalStats) uint64 { return t.UplinkCarriers }},
		},
	},
	{
		name:   "uplink_records_total",
		help:   "Records ingested from R73 uplink carriers, each byte for byte the delta or parity datagram it replaces and counted in the datagram series too.",
		uplink: true,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.UplinkRecords }, relay: func(t *hub.TotalStats) uint64 { return t.UplinkRecords }},
		},
	},
	{
		name:   "uplink_records_stale_total",
		help:   "R73 uplink carrier records dropped because a newer keyframe had already been ingested: viewers jump to that keyframe and would discard them anyway.",
		uplink: true,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.UplinkRecordsStale }, relay: func(t *hub.TotalStats) uint64 { return t.UplinkRecordsStale }},
		},
	},
	{
		name:   "uplink_carriers_rejected_total",
		help:   "R73 uplink carriers refused over the per-publisher limit of two open. Zero from a well-behaved broadcaster.",
		uplink: true,
		samples: []sample{
			{broadcast: func(s *hub.Stats) uint64 { return s.UplinkCarriersRejected }, relay: func(t *hub.TotalStats) uint64 { return t.UplinkCarriersRejected }},
		},
	},
}

// desc pairs a per-broadcast and a totals Desc for one logical counter.
type desc struct {
	broadcast *prometheus.Desc
	relay     *prometheus.Desc
}

func newDesc(name, help string, extraLabels ...string) desc {
	return desc{
		broadcast: prometheus.NewDesc("gawk_broadcast_"+name, help+" (per broadcast)",
			append([]string{"broadcast"}, extraLabels...), nil),
		relay: prometheus.NewDesc("gawk_relay_"+name, help+" (registry lifetime, incl. expired broadcasts)",
			extraLabels, nil),
	}
}

// RegistryCollector exposes hub.Registry stats as Prometheus metrics via a
// point-in-time snapshot per scrape (prometheus.Collector).
type RegistryCollector struct {
	registry *hub.Registry

	broadcastsActive    *prometheus.Desc
	subscribersActive   *prometheus.Desc
	publisherActive     *prometheus.Desc
	graceRemaining      *prometheus.Desc
	subscribers         *prometheus.Desc
	reliableSubscribers *prometheus.Desc
	dvrSubscribers      *prometheus.Desc
	stripeLegs          *prometheus.Desc
	stripedPrimaries    *prometheus.Desc
	dvrRingBytes        *prometheus.Desc
	edgeSessions        *prometheus.Desc
	viewersGlobal       *prometheus.Desc
	role                *prometheus.Desc
	kind                *prometheus.Desc
	cachedKeyframe      *prometheus.Desc
	info                *prometheus.Desc

	// counters is counterTable's descs, index for index.
	counters []desc
}

// NewRegistryCollector builds the collector over a hub registry.
func NewRegistryCollector(r *hub.Registry) *RegistryCollector {
	c := &RegistryCollector{
		registry: r,

		broadcastsActive: prometheus.NewDesc("gawk_broadcasts_active",
			"Broadcasts currently registered (incl. publisher-away grace).", nil, nil),
		subscribersActive: prometheus.NewDesc("gawk_subscribers_active",
			"Subscribers currently connected across all broadcasts.", nil, nil),
		publisherActive: prometheus.NewDesc("gawk_broadcast_publisher_active",
			"1 while the broadcast's publisher session is connected, 0 during grace.",
			[]string{"broadcast"}, nil),
		graceRemaining: prometheus.NewDesc("gawk_broadcast_grace_remaining_seconds",
			"Seconds until an abandoned broadcast is garbage-collected; 0 while the publisher is active.",
			[]string{"broadcast"}, nil),
		subscribers: prometheus.NewDesc("gawk_broadcast_subscribers",
			"Local viewers currently connected to the broadcast (edge sessions excluded).", []string{"broadcast"}, nil),
		reliableSubscribers: prometheus.NewDesc("gawk_broadcast_reliable_subscribers",
			"Local viewers in R19 reliable (resilient) delivery mode.", []string{"broadcast"}, nil),
		dvrSubscribers: prometheus.NewDesc("gawk_broadcast_dvr_subscribers",
			"Local viewers served from the R21 DVR ring at their own cursor.", []string{"broadcast"}, nil),
		stripeLegs: prometheus.NewDesc("gawk_broadcast_stripe_legs",
			"R30 stripe-leg sessions currently attached (docs/35). Legs also count in gawk_broadcast_subscribers — they are real external sessions — but never in viewers_global.", []string{"broadcast"}, nil),
		stripedPrimaries: prometheus.NewDesc("gawk_broadcast_striped_primaries",
			"Viewers whose primary session currently has delta datagrams suppressed because their stripe legs carry them (R30).", []string{"broadcast"}, nil),
		dvrRingBytes: prometheus.NewDesc("gawk_broadcast_dvr_ring_bytes",
			"Bytes this broadcast's DVR ring currently retains — the number to watch against -dvr-max-bytes.", []string{"broadcast"}, nil),
		edgeSessions: prometheus.NewDesc("gawk_broadcast_edge_sessions",
			"Downstream edge pods attached via the internal subscribe route (R17).", []string{"broadcast"}, nil),
		viewersGlobal: prometheus.NewDesc("gawk_broadcast_viewers_global",
			"Global viewer count the origin pushes to clients (R18: local viewers + edge downstream reports); origin hubs only. The Prometheus-side truth stays sum(gawk_broadcast_subscribers) by (broadcast) — this gauge exists to debug the pushed value.",
			[]string{"broadcast"}, nil),
		role: prometheus.NewDesc("gawk_broadcast_role",
			"This pod's role for the broadcast (R17): origin hosts the publisher, edge re-fans an upstream pull. Value is always 1; join on(broadcast) group_left(role).",
			[]string{"broadcast", "role"}, nil),
		kind: prometheus.NewDesc("gawk_broadcast_kind",
			"What the broadcast is when it is not a stream (R89): kind=\"camera\" for a room camera. Value is always 1, and a stream has no series; join on(broadcast) group_left(kind) to tell faces from games.",
			[]string{"broadcast", "kind"}, nil),
		cachedKeyframe: prometheus.NewDesc("gawk_broadcast_cached_keyframe_bytes",
			"Size of the cached keyframe used to prime late joiners.", []string{"broadcast"}, nil),
		info: prometheus.NewDesc("gawk_broadcast_info",
			"The broadcast's client and media, always 1, origin hubs only (R59, docs/61 D6): codec and resolution are read from the media; app, os and browser are the publisher's self-description, from a closed vocabulary.",
			[]string{"broadcast", "codec", "resolution", "app", "os", "browser"}, nil),
	}
	c.counters = make([]desc, len(counterTable))
	for i, cs := range counterTable {
		if cs.label != "" {
			c.counters[i] = newDesc(cs.name, cs.help, cs.label)
		} else {
			c.counters[i] = newDesc(cs.name, cs.help)
		}
	}
	return c
}

// Describe implements prometheus.Collector.
func (c *RegistryCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.broadcastsActive
	ch <- c.subscribersActive
	ch <- c.publisherActive
	ch <- c.graceRemaining
	ch <- c.subscribers
	ch <- c.reliableSubscribers
	ch <- c.dvrSubscribers
	ch <- c.dvrRingBytes
	ch <- c.stripeLegs
	ch <- c.stripedPrimaries
	ch <- c.edgeSessions
	ch <- c.viewersGlobal
	ch <- c.role
	ch <- c.kind
	ch <- c.cachedKeyframe
	ch <- c.info
	uplink := c.registry.UplinkCarriersEnabled()
	for i, cs := range counterTable {
		if cs.uplink && !uplink {
			continue
		}
		ch <- c.counters[i].broadcast
		ch <- c.counters[i].relay
	}
}

// queueFull derives the generic slow-viewer drop bucket the way R9 fixed it:
// total per-subscriber drops minus every reason that has a bucket of its own
// (the egress cap, and since R19 a resilient subscriber's carrier-queue
// overflow). Floored at zero — the terms come from atomics read at slightly
// different instants during a snapshot, and a Prometheus counter must never
// wrap into a nonsense value because one raced ahead by a drop.
func queueFull(total, bandwidth, carrierOverflow uint64) uint64 {
	accounted := bandwidth + carrierOverflow
	if total < accounted {
		return 0
	}
	return total - accounted
}

// Collect implements prometheus.Collector: one Registry.Stats() snapshot per
// scrape (the same cost as a /statusz poll).
func (c *RegistryCollector) Collect(ch chan<- prometheus.Metric) {
	snap := c.registry.Stats()

	gauge := func(d *prometheus.Desc, v float64, labels ...string) {
		ch <- prometheus.MustNewConstMetric(d, prometheus.GaugeValue, v, labels...)
	}
	counter := func(d *prometheus.Desc, v uint64, labels ...string) {
		ch <- prometheus.MustNewConstMetric(d, prometheus.CounterValue, float64(v), labels...)
	}

	uplink := c.registry.UplinkCarriersEnabled()

	gauge(c.broadcastsActive, float64(snap.Totals.Broadcasts))
	gauge(c.subscribersActive, float64(snap.Totals.Subscribers))

	for id, s := range snap.Broadcasts {
		active := 0.0
		if s.PublisherActive {
			active = 1
		}
		gauge(c.publisherActive, active, id)
		gauge(c.graceRemaining, float64(s.GraceRemainingSeconds), id)
		gauge(c.subscribers, float64(s.Subscribers), id)
		gauge(c.reliableSubscribers, float64(s.ReliableSubscribers), id)
		gauge(c.edgeSessions, float64(s.EdgeSessions), id)
		// Origin hubs only (docs/23 Decision 9): an edge doesn't compute G,
		// and a zero here would read as "no viewers" rather than "not mine".
		if s.Role == "origin" {
			gauge(c.viewersGlobal, float64(s.ViewersGlobal), id)
			codec := s.Codec
			if codec == "" {
				codec = mediaprobe.CodecUnknown
			}
			gauge(c.info, 1, id, codec, mediaprobe.ResolutionTier(s.CodedHeight),
				orUnknown(s.Client.App), orUnknown(s.Client.OS), orUnknown(s.Client.Browser))
		}
		gauge(c.role, 1, id, s.Role)
		if s.Kind != "" {
			gauge(c.kind, 1, id, s.Kind)
		}
		gauge(c.cachedKeyframe, float64(s.CachedKeyframeBytes), id)
		gauge(c.stripeLegs, float64(s.StripeLegs), id)
		gauge(c.stripedPrimaries, float64(s.StripedPrimaries), id)
		// The ring's live cost, against which -dvr-max-bytes is set. A gauge,
		// not a counter: what matters is what it holds now.
		gauge(c.dvrSubscribers, float64(s.DVRSubscribers), id)
		gauge(c.dvrRingBytes, float64(s.DVRRingBytes), id)

		for i, cs := range counterTable {
			if cs.uplink && !uplink || cs.only != nil && !cs.only(&s) {
				continue
			}
			for _, sm := range cs.samples {
				if cs.label != "" {
					counter(c.counters[i].broadcast, sm.broadcast(&s), id, sm.value)
				} else {
					counter(c.counters[i].broadcast, sm.broadcast(&s), id)
				}
			}
		}
	}

	t := snap.Totals
	for i, cs := range counterTable {
		if cs.uplink && !uplink {
			continue
		}
		for _, sm := range cs.samples {
			if cs.label != "" {
				counter(c.counters[i].relay, sm.relay(&t), sm.value)
			} else {
				counter(c.counters[i].relay, sm.relay(&t))
			}
		}
	}
}

// ServerMetrics are the transport-layer connection counters (R9 M4). All
// methods are nil-receiver-safe so the transport works unwired in tests.
type ServerMetrics struct {
	connections    *prometheus.CounterVec
	rateLimited    prometheus.Counter
	originRejected prometheus.Counter
	terminations   prometheus.Counter
	usage          usageMetrics
}

// Connection outcomes (closed enum; see docs/13 D3).
const (
	OutcomeAccepted      = "accepted"
	OutcomeUnauthorized  = "unauthorized"
	OutcomeNotFound      = "not_found"
	OutcomeConflict      = "conflict"
	OutcomeLimitRejected = "limit_rejected"
	OutcomeUpgradeFailed = "upgrade_failed"
	OutcomeError         = "error"
	// OutcomeDraining marks CONNECTs rejected 503 during the SIGTERM drain
	// (R17 W1) — the pod is exiting and must not accept new sessions.
	OutcomeDraining = "draining"
	// OutcomeBanned marks publish attempts rejected 451 by an R39 moderation
	// ban (docs/42 §4.3). Distinct from "unauthorized" on purpose: a banned
	// broadcaster holds a perfectly valid secret and resume token, and
	// conflating the two would hide an enforcement event inside the
	// credential-failure rate every operator already watches.
	OutcomeBanned = "banned"
	// OutcomeMinted marks a mint-only publish (R33, docs/83 D3:
	// CONNECT /publish?mint=1) that announced a fresh ID and its resume
	// token and closed with 4017. Not "accepted": no broadcast started, and
	// the broadcast-started counters stay untouched.
	OutcomeMinted = "minted"
	// OutcomeBadRequest marks a publish CONNECT refused 400 as malformed:
	// ?mint on a claim (docs/83 D3), or a trusted publish proxy's request
	// with a missing or unparsable Gawk-Publisher-Ip (D4).
	OutcomeBadRequest = "bad_request"
)

// NewServerMetrics builds and registers the transport counters.
func NewServerMetrics(reg prometheus.Registerer) *ServerMetrics {
	m := &ServerMetrics{
		connections: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gawk_connections_total",
			Help: "Session attempts per route and outcome (rate-limited attempts count only in gawk_rate_limited_total).",
		}, []string{"route", "outcome"}),
		rateLimited: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "gawk_rate_limited_total",
			Help: "Connection attempts rejected by the per-IP rate limiter.",
		}),
		originRejected: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "gawk_origin_rejected_total",
			Help: "Sessions rejected by the Origin allowlist.",
		}),
		// R39 (docs/42 §4.3). Counted per BROADCAST killed on this pod, not
		// per ban and not per closed session: one Ban CR can kill several
		// broadcasts (an IP ban), and every pod that held the broadcast
		// counts its own kill — which is what makes "did the whole fleet
		// act?" a question the metric can answer.
		terminations: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "gawk_moderation_terminations_total",
			Help: "Broadcasts this pod terminated on an operator ban (R39, close code 4006).",
		}),
	}
	reg.MustRegister(m.connections, m.rateLimited, m.originRejected, m.terminations)
	m.usage = newUsageMetrics(reg)
	return m
}

// Connection records one session attempt outcome for a route.
func (m *ServerMetrics) Connection(route, outcome string) {
	if m == nil {
		return
	}
	m.connections.WithLabelValues(route, outcome).Inc()
}

// RateLimited records one rate-limiter rejection.
func (m *ServerMetrics) RateLimited() {
	if m == nil {
		return
	}
	m.rateLimited.Inc()
}

// OriginRejected records one Origin-allowlist rejection.
func (m *ServerMetrics) OriginRejected() {
	if m == nil {
		return
	}
	m.originRejected.Inc()
}

// Termination records one broadcast killed by an operator ban (R39).
func (m *ServerMetrics) Termination() {
	if m == nil {
		return
	}
	m.terminations.Inc()
}

// TerminationCount reads back the termination counter (test support).
func (m *ServerMetrics) TerminationCount() float64 {
	if m == nil {
		return 0
	}
	return counterValue(m.terminations)
}

// ConnectionCount reads back a labeled connection counter (test support).
func (m *ServerMetrics) ConnectionCount(route, outcome string) float64 {
	if m == nil {
		return 0
	}
	return counterValue(m.connections.WithLabelValues(route, outcome))
}

// RateLimitedCount reads back the rate-limited counter (test support).
func (m *ServerMetrics) RateLimitedCount() float64 {
	if m == nil {
		return 0
	}
	return counterValue(m.rateLimited)
}

// OriginRejectedCount reads back the origin-rejected counter (test support).
func (m *ServerMetrics) OriginRejectedCount() float64 {
	if m == nil {
		return 0
	}
	return counterValue(m.originRejected)
}

func counterValue(c prometheus.Counter) float64 {
	var pb dto.Metric
	if err := c.Write(&pb); err != nil {
		return 0
	}
	return pb.GetCounter().GetValue()
}
