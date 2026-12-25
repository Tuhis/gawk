package schema

// The known-field tables (docs/33 D15). These exist for ONE purpose: to keep a
// wrongly-typed value out of anything that feeds percentile math or a
// diagnose() predicate. A string "30", a null, or a non-finite number in an
// fps series is exactly the failure this table prevents.
//
// It is deliberately NOT a closed list. A field absent here is kept verbatim
// and counted as unknown, so a gawk-app that ships a new field keeps reporting
// against a service that has never heard of it — version skew is permanent,
// not transient, and a closed list would lose telemetry precisely during a
// deploy (D15).
//
// Adding a field here is how it becomes typed and queryable. Removing one is
// never necessary: a field that no client sends any more simply stops
// appearing.
//
// Source of truth for the names: gawk-app/src/transport/viewer.ts
// (ViewerStats), gawk-app/src/transport/broadcaster.ts (BroadcastStats), and
// gawk-server/publisher/stats.go (engine.Stats, which marshals with
// Go's default capitalized names — hence both spellings below for the fields
// the native broadcaster also reports).

// ViewerFields types what a browser viewer reports.
var ViewerFields = map[string]Kind{
	// Reassembler / delivery funnel. ViewerStats EXTENDS ReassemblerStats, so
	// every field of that interface belongs here too — the four counters
	// below were missing until the e2e pass measured a real client and found
	// them arriving as "unknown" on every sample.
	"framesCompleted":         KindNumber,
	"badDatagrams":            KindNumber,
	"duplicateChunks":         KindNumber,
	"duplicateConfigs":        KindNumber,
	"framesAssembled":         KindNumber,
	"framesDroppedIncomplete": KindNumber,
	"framesDroppedLate":       KindNumber,
	"datagramsReceived":       KindNumber,
	"receivedFps":             KindNumber,
	"decodedFrames":           KindNumber,
	"decoderQueueDepth":       KindNumber,
	"decoderFps":              KindNumber,
	"renderedFps":             KindNumber,
	// Was this tab in the background, and cumulatively for how long? A hidden
	// tab stops firing rAF, so renderedFps falls to 0 while decode carries on —
	// a difference visible in no other number. Typed here so it feeds the
	// rollup's presentation filter rather than arriving as an unknown.
	"documentHidden":             KindBool,
	"documentHiddenMs":           KindNumber,
	"configsApplied":             KindNumber,
	"framesDiscardedAwaitingKey": KindNumber,
	"lastDecodeLatencyMs":        KindNumber,
	"isHardwareAccelerated":      KindBool,
	"frameWidth":                 KindNumber,
	"frameHeight":                KindNumber,
	"keyframeStreamsReceived":    KindNumber,
	"reorderGapResyncs":          KindNumber,
	// R29 forward parity (docs/34 §7.3). Typed like every other known field:
	// a string "12" must not enter a counter series, and an unknown field
	// still survives verbatim (D15 — version skew is permanent, not
	// transient).
	"parityChunksReceived":         KindNumber,
	"framesRecoveredByParity":      KindNumber,
	"parityRecoveryFailures":       KindNumber,
	"framesSkippedWithinAllowance": KindNumber,
	"parityLevel":                  KindNumber,
	"parityChunksSent":             KindNumber,
	"parityBytesSent":              KindNumber,
	"reorderKeyframeWaitDrops":     KindNumber,
	"reorderBuffered":              KindNumber,
	"videoBytesReceived":           KindNumber,

	// R30 striped delivery (docs/35 §7). Requested vs active plus the auto
	// detector's own inputs — large-frame chunk loss against small-frame
	// cleanliness is the burst-threshold shape (docs/34 finding 4), and
	// carrying both is what lets diagnose() argue WHY striping did or did
	// not engage from a stored session.
	// docs/35 §12 finding 2: chunks rejected behind the emit watermark —
	// routine leg-skew stragglers while striped, phantom-frame evidence
	// anywhere else.
	"staleChunks": KindNumber,

	"stripeMode":         KindString,
	"stripeCapable":      KindBool,
	"stripeActive":       KindNumber,
	"stripeNeeded":       KindNumber,
	"stripeLargeLossPct": KindNumber,
	"stripeSmallLossPct": KindNumber,
	"stripeLargeChunks":  KindNumber,
	"stripeLegDials":     KindNumber,
	"stripeLegDeaths":    KindNumber,

	// Placement (R10) — the "did the fast path actually engage?" answers.
	"renderer":        KindString,
	"pipelineContext": KindString,
	"transport":       KindString,

	// Stall indicators.
	"timeSinceLastFrameMs":   KindNumber,
	"lastKeyframeAgeMs":      KindNumber,
	"timeSinceLastInboundMs": KindNumber,

	// R5 latency + drift.
	"liveEdgeDriftMs": KindNumber,
	"capToRenderMs":   KindNumber,
	"timeSyncRttMs":   KindNumber,

	// R12 playout + jitter.
	"playoutOffsetMs":       KindNumber,
	"playoutMode":           KindString,
	"presentation":          KindString,
	"interpolation":         KindString,
	"renderCadenceStdDevMs": KindNumber,
	"renderCadenceP95Ms":    KindNumber,
	"arrivalJitterMs":       KindNumber,
	"decodeJitterMs":        KindNumber,

	// R19/R21 delivery.
	"deliveryMode": KindString,
	// The playback preset the viewer CHOSE (lowest | balanced | smoother |
	// stable | custom) — a choice, where deliveryMode is an observation.
	"playbackPreset": KindString,
	"dvrBufferMs":    KindNumber,
	// R87 striped deep-buffer delivery (docs/91 §8 SG3): the stripe width
	// including the primary (1 when a deep-buffer session is unstriped,
	// absent outside deep mode) and each connection's cumulative video
	// bytes, primary first — what tells a per-connection ceiling from a full
	// link on the client side.
	"dvrStripeWidth":          KindNumber,
	"connectionBytesReceived": KindNumbers,
	// The client's own live rate of the video it is meant to receive in deep
	// mode, from frame sizes over media time: what its goodput is judged
	// against, since the relay's ingress count also carries audio and parity.
	"dvrLiveRateBps": KindNumber,
	// Same meter, the last 2 s: what this viewer actually received. 0 during
	// a broadcaster pause.
	"dvrGoodputBps": KindNumber,
	// True when the last window had no video bytes on any connection (the
	// broadcaster paused); false otherwise, starvation included.
	"dvrIdle":               KindBool,
	"carrierStreams":        KindNumber,
	"carrierRecords":        KindNumber,
	"carrierStreamsAborted": KindNumber,

	// R18.
	"viewerCount": KindNumber,

	// R15 audio.
	"audioState":           KindString,
	"audioPacketsReceived": KindNumber,
	"audioPacketsDecoded":  KindNumber,
	"audioBytesReceived":   KindNumber,
	"audioCodec":           KindString,
	"audioSampleRate":      KindNumber,
	"audioChannels":        KindNumber,
	"avSkewMs":             KindNumber,
	"avMaster":             KindString,
	// docs/20 finding 13 (#152): the ratio at which the audio playhead is
	// actually advancing. Typed here because a *stalled* playhead is what made
	// avSkewMs unbelievable — the very metric docs/33 §1.1 cites as R28's
	// motivating open question — so it must be queryable, not an unknown.
	"avPlayheadAdvance":        KindNumber,
	"videoScheduleBaseEpochMs": KindNumber,
	"audioBuffer":              KindObject,

	// R9 connection health (null in every shipping browser today — docs/13 D7).
	"connection": KindObject,

	// R16/R22 presentation.
	"presentationMux":     KindObject,
	"presentationSurface": KindObject,
	"featureGates":        KindAny,

	// R93 (docs/97 §5.4): a face — a viewer with media "camera" — reports
	// its own small shape. receivedFps above is shared; the rest is typed
	// here so a face's samples are not counted as unknowns. firstFrameMs is
	// absent until there is a picture.
	"decodedFps":    KindNumber,
	"framesDecoded": KindNumber,
	"droppedFrames": KindNumber,
	"firstFrameMs":  KindNumber,

	// D16: the worst reading the client saw between two emitted samples. Typed
	// so a wrongly-typed member cannot reach the dip detector — which decides
	// whether a stream is reported as stuttering, so a string "2" arriving
	// there would be a verdict built on a parse accident.
	"intervalMin": KindObject,
}

// BroadcasterFields types what a browser broadcaster reports.
var BroadcasterFields = map[string]Kind{
	// Send funnel (R9 D5): capture → post-gate → encoded → sent.
	"captureFps":     KindNumber,
	"encoderFps":     KindNumber,
	"sentFps":        KindNumber,
	"encodedFrames":  KindNumber,
	"keyframes":      KindNumber,
	"droppedFrames":  KindNumber,
	"fpsGateDropped": KindNumber,
	"datagramsSent":  KindNumber,
	"bytesSent":      KindNumber,
	"configsSent":    KindNumber,

	"keyframeStreamsSent":   KindNumber,
	"keyframeStreamsFailed": KindNumber,
	"keyframeBytesSent":     KindNumber,
	"encoderQueueDepth":     KindNumber,
	"lastEncodeLatencyMs":   KindNumber,

	// docs/75 RU9: the browser's send queue drops a frame or an audio packet
	// more than a GOP old instead of queueing a slow uplink without bound.
	// Counted apart from droppedFrames (encoder rejections and send failures)
	// so a too-slow uplink and a dead session stay apart; the browser now
	// also reports keyframeStreamsSuperseded (typed below, with the native
	// fields), and the upload notice it derives from them.
	"staleFramesDropped": KindNumber,
	"staleAudioDropped":  KindNumber,
	"uplinkWarning":      KindBool,
	// R102 (docs/105 D11): the browser shares part of a screen.
	"areaUsed": KindBool,

	"connection":    KindObject,
	"timeSyncRttMs": KindNumber,

	// R4 ladder / R13 ceilings.
	"autoRung":        KindString,
	"autoAtFloor":     KindBool,
	"autoStepDowns":   KindNumber,
	"autoStepUps":     KindNumber,
	"encoderPressure": KindBool,
	"autoCeiling":     KindString,
	"autoFps":         KindNumber,

	"pipelineContext": KindString,
	"viewerCount":     KindNumber,
	// #722 (docs/16): why a browser broadcaster runs on the main thread,
	// e.g. "MediaStreamTrackProcessor unavailable in worker scope"; null on
	// the worker path.
	"pipelineFallbackReason": KindString,

	// R15 audio lane.
	"audioState": KindString,
	// docs/20 finding 13 (#152): send-side encode lag and anchor re-anchors.
	"audioEncodeLagMs":     KindNumber,
	"audioAnchorReanchors": KindNumber,
	"audioEncodedPackets":  KindNumber,
	"audioPacketsSent":     KindNumber,
	"audioBytesSent":       KindNumber,
	"audioConfigsSent":     KindNumber,
	"audioEncodedPerSec":   KindNumber,
	"audioSentPerSec":      KindNumber,
	"audioSampleRate":      KindNumber,
	"audioChannels":        KindNumber,
	"audioCodec":           KindString,
	"audioBitrateBps":      KindNumber,

	// Native broadcaster (R14) fields with no browser counterpart. The engine
	// now tags engine.Stats in this same lowerCamelCase, so these are ordinary
	// typed fields rather than a second dialect.
	"encoder":                   KindString,
	"capturePath":               KindString,
	"captureFpsAvailable":       KindBool,
	"keyframeIntervalAvailable": KindBool,
	"keyframeIntervalMs":        KindNumber,
	"sentFrames":                KindNumber,
	"keyframeStreamsSuperseded": KindNumber,
	// R75 (docs/85 D4): keyframes the native broadcaster saw drain at
	// under 1.2 times the stream's own rate — the upload warning's
	// full-uplink input.
	"keyframeStreamsSlow": KindNumber,
	"uplinkMinRttMs":      KindNumber,
	"framesDroppedAtSend": KindNumber,
	// R55 (docs/57 D5): the desktop broadcaster's QUIC packet counters —
	// the first local view of leg-A loss. Loss in the air after a
	// successful send moves no other broadcaster counter.
	"uplinkPacketsAvailable": KindBool,
	"uplinkPacketsSent":      KindNumber,
	"uplinkPacketsLost":      KindNumber,
	// docs/75 D8: datagrams offered to quinn minus the DATAGRAM frames it
	// wrote — drops inside the broadcaster's own send buffer.
	"uplinkDatagramsDropped": KindNumber,
	// R73 (docs/75 D8): which uplink ran — the Delivery setting asked for,
	// the mode in use (datagram | carrier; they differ on a relay without
	// carriers), the congestion controller — and what the carrier lane
	// could not deliver. In Reliable delivery those counters, not lost
	// packets, are leg-A loss.
	"uplinkMode":            KindString,
	"uplinkModeRequested":   KindString,
	"uplinkCongestion":      KindString,
	"uplinkCarriersOpened":  KindNumber,
	"uplinkCarriersExpired": KindNumber,
	"uplinkRecordsShed":     KindNumber,
	"timeSyncAvailable":     KindBool,
	"timeSyncOffsetUs":      KindNumber,
	"viewerCountAvailable":  KindBool,
	"resumes":               KindNumber,
	"resuming":              KindBool,
	// The capture-side counterpart of resumes: the native broadcaster rebuilt
	// a capture pipeline that died mid-session instead of ending the
	// broadcast. Typed because the recovery is silent by design — a stream
	// that freezes for a second every few minutes shows up here and nowhere
	// else.
	"captureRestarts":     KindNumber,
	"audioSource":         KindString,
	"audioPacketsDropped": KindNumber,
	// R35 single-app sharing: what the picker returned ("screen"/"window")
	// and, in app mode, whose audio was captured. Typed rather than left to
	// arrive as unknowns, because "the wrong app's sound went out" is exactly
	// the complaint these two answer, and an unknown is not queryable.
	"shareMode": KindString,
	"audioApp":  KindString,
	// The native engine's parity (R29, docs/34): typed in ViewerFields since
	// R29 but never here, so every broadcaster sample counted all three as
	// unknown (docs/77 D14).
	"parityLevel":      KindNumber,
	"parityChunksSent": KindNumber,
	"parityBytesSent":  KindNumber,
	// R76 (docs/77): what the native broadcaster's process holds. The
	// footprint is the OS task manager's figure (Windows' private working
	// set, Apple's phys_footprint, Linux's anonymous + shared resident);
	// heap is the Rust heap, GPU the video memory charged to the process,
	// and the five components what each subsystem says it holds. Each
	// …Available pairs with its numbers; commit (Windows), the iOS jetsam
	// headroom and the components are absent where unmeasured.
	"memAvailable":           KindBool,
	"memFootprintBytes":      KindNumber,
	"memFootprintPeakBytes":  KindNumber,
	"memResidentBytes":       KindNumber,
	"memCommitBytes":         KindNumber,
	"memLimitRemainingBytes": KindNumber,
	"memHeapAvailable":       KindBool,
	"memHeapBytes":           KindNumber,
	"memHeapPeakBytes":       KindNumber,
	"memGpuAvailable":        KindBool,
	"memGpuBytes":            KindNumber,
	"memCaptureBytes":        KindNumber,
	"memEncodeBytes":         KindNumber,
	"memSendBytes":           KindNumber,
	"memPreviewBytes":        KindNumber,
	"memTelemetryBytes":      KindNumber,

	// LEGACY: the same fields under Go's default capitalized names, which the
	// native broadcaster emitted before it carried JSON tags. Kept because
	// version skew is permanent, not transient (D15) — sessions already on
	// disk are in this spelling for the whole 14-day raw window, and a binary
	// in the field goes on sending it until someone updates it. New readers
	// should match the lowerCamelCase names above; nothing new belongs here.
	"Encoder":                   KindString,
	"Codec":                     KindString,
	"Width":                     KindNumber,
	"Height":                    KindNumber,
	"Fps":                       KindNumber,
	"BitrateBps":                KindNumber,
	"CaptureFpsAvailable":       KindBool,
	"CapturePath":               KindString,
	"EncodedFrames":             KindNumber,
	"Keyframes":                 KindNumber,
	"KeyframeIntervalAvailable": KindBool,
	"KeyframeIntervalMs":        KindNumber,
	"SentFrames":                KindNumber,
	"EncoderFps":                KindNumber,
	"SentFps":                   KindNumber,
	"DatagramsSent":             KindNumber,
	"BytesSent":                 KindNumber,
	"ConfigsSent":               KindNumber,
	"KeyframeStreamsSent":       KindNumber,
	"KeyframeStreamsFailed":     KindNumber,
	"KeyframeStreamsSuperseded": KindNumber,
	"KeyframeBytesSent":         KindNumber,
	"FramesDroppedAtSend":       KindNumber,
	"TimeSyncRttMs":             KindNumber,
	"TimeSyncOffsetUs":          KindNumber,
	"ViewerCount":               KindNumber,

	// D16, same reasoning as the viewer table: the broadcaster's dip detector
	// judges sentFps, and its input must be typed.
	"intervalMin": KindObject,

	// docs/83 WG11: what the WHIP gateway alone sees of an OBS broadcast —
	// the OBS → gateway leg. The engine's own fields above cover the
	// gateway → relay leg like any native broadcaster's; these say what
	// reached the engine, and what did not and why. `whip`-prefixed so none
	// can be mistaken for a browser or native field.
	"whipSender":                    KindString,
	"whipPacketsExpected":           KindNumber,
	"whipPacketsLost":               KindNumber,
	"whipBytesReceived":             KindNumber,
	"whipNacksSent":                 KindNumber,
	"whipRetransmitsRecovered":      KindNumber,
	"whipRetransmitsLate":           KindNumber,
	"whipRetransmitMaxMs":           KindNumber,
	"whipRttAvailable":              KindBool,
	"whipRttMs":                     KindNumber,
	"whipWindowMs":                  KindNumber,
	"whipFramesWindowDropped":       KindNumber,
	"whipFramesIdrWaitDropped":      KindNumber,
	"whipFramesBackpressureDropped": KindNumber,
	"whipGopMs":                     KindNumber,

	// D17: what the broadcast was ASKED to be. Every other field here is an
	// outcome; without these no consumer can compute the difference, and
	// "30 fps" reads identically whether 30 or 60 was requested. Typed
	// because a shortfall verdict is computed from them.
	"targetWidth":      KindNumber,
	"targetHeight":     KindNumber,
	"targetFps":        KindNumber,
	"targetBitrateBps": KindNumber,
	"codec":            KindString,
	"acceleration":     KindString,

	// R93 (docs/97 §5.4): a call's camera — a broadcaster with media
	// "camera" — once a second. codec, sentFps and keyframes above are
	// shared with a stream; encodeLatencyMs is the median over the last 10
	// frames, held is the encoder's queue now, swaps counts codec swaps
	// since the session started (each is also a camera-codec-swap event).
	"encodeLatencyMs": KindNumber,
	"held":            KindNumber,
	"encodedFps":      KindNumber,
	"width":           KindNumber,
	"height":          KindNumber,
	"swaps":           KindNumber,
}

// ParticipantFields types what a call session reports (R93, docs/97 §5.3):
// role `participant`, one per room connection of a call. heardMs,
// concealedMs, stallMs and latePackets are the change since the previous
// sample summed over speakers — deltas, not cumulative counters;
// bufferedMsMax and targetMsMax are the largest over speakers now. No name,
// no participant id and no audio ever rides here (D14).
var ParticipantFields = map[string]Kind{
	"voice":         KindString,
	"deafened":      KindBool,
	"speakers":      KindNumber,
	"heardMs":       KindNumber,
	"concealedMs":   KindNumber,
	"stallMs":       KindNumber,
	"latePackets":   KindNumber,
	"bufferedMsMax": KindNumber,
	"targetMsMax":   KindNumber,
	"facesShown":    KindNumber,
	"facesLive":     KindNumber,
	"cameraOn":      KindBool,
	"streamsShown":  KindNumber,
	// The tab-visibility pair every collector adds.
	"documentHidden":   KindBool,
	"documentHiddenMs": KindNumber,
}

// FieldTables is every role's table, for the readers that span all roles'
// samples (the `sessions` view, the SQL shadow catalogue). One list, so a
// role added here reaches all of them.
func FieldTables() []map[string]Kind {
	return []map[string]Kind{ViewerFields, BroadcasterFields, ParticipantFields}
}

// FieldsForRole returns the table for a role. An unrecognized role yields nil,
// which SanitizeStats treats as "nothing is known" — everything is kept
// verbatim under the structural bounds, which is the right degradation for a
// producer this build has not learned.
func FieldsForRole(role string) map[string]Kind {
	switch role {
	case "viewer":
		return ViewerFields
	case "broadcaster":
		return BroadcasterFields
	case "participant":
		return ParticipantFields
	default:
		return nil
	}
}
