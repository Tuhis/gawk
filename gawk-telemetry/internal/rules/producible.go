package rules

// ProducibleFacts is the inventory of fact names this service's producers can
// actually emit — the live projection (internal/live) and the read API's
// per-session assembly (internal/readapi).
//
// It exists because a rule requiring a name nothing produces fails INVISIBLY:
// the engine reports it `unavailable`, honestly and forever, and the rule looks
// like a rule. Playbook row 10 shipped that way (review finding 5) — it
// required `relay.framesRelayedPerSec`, which no producer set, so one of the
// fifteen advertised rules could never fire and `send-path-gap`'s relay anchor
// never engaged, permanently capping its confidence at 0.7.
//
// The value names WHICH producer emits it, and that is what makes the contract
// two-sided rather than decorative: the rules package asserts every rule's
// `Requires` is listed here, and each producer asserts the set it emits equals
// exactly its share of this map. So a name listed here that nothing actually
// emits fails a test, which is precisely the state row 10 shipped in.
var ProducibleFacts = map[string]string{
	// --- relay, broadcast level (live: aggregated per pod; readapi: joined) --
	"relay.publisherActive":           both,
	"relay.subscribers":               both,
	"relay.subscribersDropping":       both,
	"relay.subscribersFleetTotal":     both,
	"relay.viewersGlobal":             both,
	"relay.framesRelayed":             both,
	"relay.framesRelayedPerSec":       both,
	"relay.datagramsDropped":          both,
	"relay.bandwidthDroppedDatagrams": both,
	"relay.ingressFramesLost":         both,
	"relay.ingressLossRatio":          both,
	// docs/75 RU0: leg A in frames (lost or damaged, per frame expected) and
	// in chunks (per chunk expected), windowed. Absent for relays that
	// predate the expected counters.
	"relay.ingressFrameLossRatio": both,
	"relay.ingressChunkLossRatio": both,
	"relay.keyframeStreamsIn":     both,
	// docs/77 D16: home's publisher for this broadcast is a PoP's uplink
	// leg, so its ingress loss is the venue's internet line, not leg A.
	"relay.publisherPopLeg": both,

	// --- relay, per subscriber ---------------------------------------------
	"relay.subscriberDropped":     both,
	"relay.queueDepth":            both,
	"relay.keyframesDropped":      both,
	"relay.carrierQueueOverflow":  both,
	"relay.carrierRecordsDropped": both,
	"relay.dvrResyncs":            both,
	"relay.dvrLagMs":              both,
	"relay.peerMedianDropped":     both,
	// R87 (docs/91 §2, §9.3): the deep buffer the relay granted, and the
	// viewer connection's own QUIC path — the smoothed RTT (median over the
	// stored session; as scraped, live), its minimum, and packets lost per
	// packet sent (the session's lifetime stored; the scrape window live).
	"relay.dvrBufferMs":   both,
	"relay.pathSrttMs":    both,
	"relay.pathMinRttMs":  both,
	"relay.pathLossRatio": both,
	// The broadcast's ingested bitrate — the stream a viewer's goodput is
	// compared against — over the session's span stored, and over the
	// origin's recent rounds live.
	"relay.streamBitrateBps":   both,
	"relay.streamFramesPerSec": both,

	// --- client, viewer ------------------------------------------------------
	"client.receivedFps": both,
	"client.decoderFps":  both,
	"client.renderedFps": both,
	// Tab visibility. Registered so a future rule reading renderedFps can
	// REQUIRE it and be honest about the difference between "rendering failed"
	// and "nothing was supposed to be rendered". No rule reads renderedFps
	// today, which is why a backgrounded viewer has never produced a false
	// verdict — the exposure this closes is the permanent rollup row, and any
	// rule added later.
	"client.documentHidden":         both,
	"client.documentHiddenMs":       both,
	"client.decoderQueueDepth":      both,
	"client.timeSinceLastFrameMs":   both,
	"client.timeSinceLastInboundMs": both,
	"client.lastKeyframeAgeMs":      live,
	"client.capToRenderMs":          live,
	"client.liveEdgeDriftMs":        live,
	"client.playoutOffsetMs":        both,
	"client.dvrBufferMs":            both,
	"client.dvrStripeWidth":         both,
	"client.dvrLiveRateBps":         both,
	"client.dvrGoodputBps":          both,
	"client.dvrSupplyRatio":         both,
	// Whether the latest window was a broadcaster pause (R87).
	"client.dvrIdle": both,
	// R87 (docs/91 SG3), rollup.DeriveGoodput over the session (stored) or
	// the rolling window (live): video goodput, and in a striped deep-buffer
	// session the aggregate and slowest connection by width.
	"client.videoGoodputBps":          both,
	"client.dvrStripeWidthMax":        both,
	"client.stripeWidth1GoodputBps":   both,
	"client.stripeMaxWidthGoodputBps": both,
	"client.stripeMaxWidthConnMinBps": both,
	"client.arrivalJitterMs":          live,
	"client.reorderGapResyncs":        both,
	"client.keyframeStreamsReceived":  both,
	// R29 forward parity (docs/34 §7.3). Both surfaces: the live dashboard
	// needs them to explain a lossy viewer in the moment, and the stored
	// rollup needs them so a past session's verdict can say whether parity
	// was helping.
	"client.parityChunksReceived":    both,
	"client.framesRecoveredByParity": both,
	"client.framesDroppedIncomplete": both,
	// R29 finding 3 (docs/34). parityInsufficient is the shortfall the old
	// parityRecoveryFailures could not see; the two datagramBuffer facts are
	// what let parity-ineffective blame a shallow BROWSER receive queue rather
	// than send an operator to raise the fleet parity level against a
	// client-side defect.
	"client.parityInsufficient":         both,
	"client.datagramBufferDefault":      both,
	"client.datagramBufferDepth":        both,
	"client.datagramBufferGovernsDrops": both,
	// R30 striped delivery (docs/35 §7). Both surfaces for the same reason
	// as parity: the live dashboard explains a lossy viewer now, the rollup
	// lets a stored verdict argue why striping did or did not engage.
	"client.stripeLargeLossPct":    both,
	"client.stripeSmallLossPct":    both,
	"client.stripeLargeChunks":     both,
	"client.stripeActive":          both,
	"client.stripeNeeded":          both,
	"client.avSkewMs":              live,
	"client.viewerCount":           live,
	"client.audioPacketsReceived":  both,
	"client.audioOverflowDrops":    both,
	"client.audioGapsConcealed":    both,
	"client.isHardwareAccelerated": both,

	// --- client, dip episodes (D16) ------------------------------------------
	// Derived by the same detector over two windows: the session for readapi,
	// a rolling window for live. Both producers emit all six, or the rules
	// would fire on one surface and read `unavailable` on the other.
	"client.fpsDipEpisodes":  both,
	"client.fpsDipShare":     both,
	"client.fpsDipWorstFps":  both,
	"client.fpsDipLongestMs": both,
	"client.fpsDipResyncs":   both,
	"client.fpsDipKeyframes": both,

	// --- client, broadcaster -------------------------------------------------
	"client.captureFps":        both,
	"client.encoderFps":        both,
	"client.sentFps":           both,
	"client.encoderQueueDepth": both,
	// docs/75 D8: the native broadcaster's QUIC lost/sent packets — windowed
	// on the live path, over the session on the stored one — so the relay's
	// ingress loss can be split into the uplink's and the relay intake's.
	"client.uplinkPacketLossRatio": both,
	"client.EncoderFps":            live,
	"client.SentFps":               live,
	// R76 (docs/77 D11): the native broadcaster's memory. Live reads the
	// last sample; the stored session reads the whole-session summary,
	// which alone can say whether it grew.
	"client.memFootprintBytes":       both,
	"client.memFootprintPeakBytes":   both,
	"client.memHeapBytes":            both,
	"client.memGpuBytes":             both,
	"client.memFootprintGrowthBytes": readapi,

	// --- client, the configured target (D17) ---------------------------------
	// What the broadcast was ASKED to be. Every other client fact is an
	// outcome; these are what make the difference computable at all.
	"client.targetFps":        both,
	"client.targetBitrateBps": both,

	// --- text ----------------------------------------------------------------
	"text.deliveryMode":    both,
	"text.playoutMode":     both,
	"text.playbackPreset":  both,
	"text.renderer":        both,
	"text.pipelineContext": both,
	"text.transport":       both,
	"text.audioState":      both,
	"text.autoRung":        both,
	"text.Encoder":         both,
	"text.Codec":           both,
	// D17: the encoder's committed acceleration and codec. On the live surface
	// too, because "is this broadcaster encoding in software right now?" is an
	// operator question, not just a post-mortem one.
	"text.acceleration": both,
	"text.codec":        both,

	// docs/77 D14: the native broadcaster's uplink — the Delivery setting,
	// the mode in use and the congestion controller — so a verdict can say
	// which uplink it is about.
	"text.uplinkModeRequested": both,
	"text.uplinkMode":          both,
	"text.uplinkCongestion":    both,
	"text.shareMode":           readapi,

	// --- text, stored-session only -------------------------------------------
	// Config the ROLLUP derives (resolution, the target trio) or that only a
	// finished row carries. The live projection reads string fields straight
	// off the last sample and never computes these, so claiming `both` would
	// make the live producer fail its own half of the contract.
	"text.resolution":        readapi,
	"text.targetFps":         readapi,
	"text.targetBitrateKbps": readapi,
	"text.autoCeiling":       readapi,
	"text.audioCodec":        readapi,
	"text.CapturePath":       readapi,
	"text.interpolation":     readapi,
	"text.presentation":      readapi,
	"text.avMaster":          readapi,

	// --- calls (R93, docs/97 D13) --------------------------------------------
	// Each is a question about the whole call session — voice summed over
	// it, every swap event, a median over its live samples — derived by one
	// accumulator (rollup.CallFacts): over the stored timeline for readapi,
	// batch by batch for live (a face's median over its newest samples).
	"client.voiceHeardMs":         both,
	"client.voiceConcealedMs":     both,
	"client.voiceLatePackets":     both,
	"client.voiceStallMs":         both,
	"client.cameraCodecSwaps":     both,
	"client.faceLiveSamples":      both,
	"client.faceDecodedFpsMedian": both,
	// The swaps' names and a call session's voice state, from the stored
	// row's config like every stored-only text fact.
	"text.codecSwaps": readapi,
	"text.voice":      readapi,

	// --- broadcast scope, stored only ----------------------------------------
	// The reconnect loop (viewer-reconnect-loop) needs every session of a
	// participant at once, which only the stored broadcast verdict assembles:
	// the live projection holds one session per row and no chain across them.
	"client.reconnectLoopSessions":        storedBroadcast,
	"client.reconnectLoopSpanMs":          storedBroadcast,
	"client.reconnectLoopViewers":         storedBroadcast,
	"client.reconnectLoopReasonCount":     storedBroadcast,
	"text.reconnectLoopReason":            storedBroadcast,
	"text.reconnectLoopPods":              storedBroadcast,
	"relay.reconnectLoopGopsShed":         storedBroadcast,
	"relay.reconnectLoopKeyframesDropped": storedBroadcast,
}

// The three producer tags. `both` is the common case: the same signal is read
// live from a scrape and after the fact from the stored session.
//
// The `live`-only entries are live-row metrics the rollup does carry as series
// but the read path deliberately does not turn into facts — no rule asks for
// them, and a fact nothing consumes is weight, not coverage. If a rule ever
// requires one, this map is where that shows up as a failing test rather than
// as a verdict that silently never fires.
const (
	live = "live"
	both = "live+readapi"
	// readapi is the case this file anticipated and did not yet have: a fact
	// derivable from a stored session but not from a scrape. The rollup DERIVES
	// these (a formatted resolution, the target trio) or they are viewer config
	// the live row does not carry, so the live projection cannot produce them
	// and must not be asserted to.
	readapi = "readapi"
	// storedBroadcast is the read API's broadcast-scope verdict
	// (DiagnoseBroadcast): facts about a whole broadcast's participants that
	// no single session, stored or live, can produce.
	storedBroadcast = "readapi-broadcast"
)

// ProducedBy returns the names one producer is expected to emit.
func ProducedBy(producer string) map[string]bool {
	out := map[string]bool{}
	for name, by := range ProducibleFacts {
		if by == producer || by == both {
			out[name] = true
		}
	}
	return out
}
