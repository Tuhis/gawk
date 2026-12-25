package schema

// The field catalogue (docs/36 UD8, TH5).
//
// `ViewerFields`/`BroadcasterFields` above say what TYPE a field is, which is
// all the ingest path needs. A chart needs more: plotting a cumulative counter
// as a line is near-useless — what an operator wants is its rate — and a bool
// drawn as a line between 0 and 1 is a lie about a state. So each field also
// carries a SEMANTIC, a unit and a sentence.
//
// This table is server-owned on purpose. **D15 exists precisely because a
// second copy of a field list drifts**, and the UI having its own would be
// exactly that copy: a field added to the tables above would then be plottable
// only after someone remembered to add it twice. The catalogue is served, the
// UI renders whatever it is given, and a field added to the tables above
// appears in the picker with no UI change at all — which is a test, not a
// hope.
//
// A field with no entry here is still catalogued: its semantic falls out of
// its Kind and it simply carries no unit or description. Omission degrades the
// tooltip, never the plottability.

import "sort"

// Semantic is how a field behaves over time, which is what decides how it may
// legitimately be drawn.
type Semantic string

const (
	// SemGauge is a value that stands on its own at each sample: a rate, a
	// depth, a latency. Plot it directly.
	SemGauge Semantic = "gauge"
	// SemCounter is cumulative and only ever rises. Its LEVEL says almost
	// nothing; its first difference is the interesting series, so the UI offers
	// it as a rate by default and the cumulative form one click away.
	SemCounter Semantic = "counter"
	// SemBool is a state. It renders as a band, never as a line between 0 and 1.
	SemBool Semantic = "bool"
	// SemText is a word — a codec, a mode, a renderer. It renders as a band of
	// labelled spans; it is never a number.
	SemText Semantic = "text"
	// SemObject is a nested structure. Not directly plottable; the UI shows it
	// as JSON, and any member worth charting gets flattened into its own field
	// by the producer (see the datagramBuffer/audioBuffer flattening in
	// readapi.factsFor).
	SemObject Semantic = "object"
)

// Field is one catalogue entry.
type Field struct {
	Name string `json:"name"`
	// Roles is every role that reports this field. A handful are reported by
	// both, and a picker scoped to one session must know which.
	Roles    []string `json:"roles"`
	Semantic Semantic `json:"semantic"`
	Unit     string   `json:"unit,omitempty"`
	Desc     string   `json:"description,omitempty"`
	// Legacy marks the capitalized spellings the native broadcaster emitted
	// before it carried JSON tags. Still typed, still queryable — sessions on
	// disk are in that spelling for the whole raw window — but grouped away
	// from the names anything new should use.
	Legacy bool `json:"legacy,omitempty"`
}

type meta struct {
	sem  Semantic
	unit string
	desc string
}

func gauge(unit, desc string) meta   { return meta{SemGauge, unit, desc} }
func counter(unit, desc string) meta { return meta{SemCounter, unit, desc} }

// fieldMeta is the semantic layer over the type tables. Only the semantic is
// load-bearing — a wrong one makes a chart mislead — so the counter/gauge split
// here is pinned against the rollup's own counter lists by a test.
var fieldMeta = map[string]meta{
	// --- viewer: delivery funnel ------------------------------------------
	"receivedFps":       gauge("fps", "Frames fully reassembled from datagrams per second — the top of the viewer funnel."),
	"decoderFps":        gauge("fps", "Frames the decoder emitted per second."),
	"renderedFps":       gauge("fps", "Frames actually painted per second. Collapses to 0 in a hidden tab; read it beside documentHidden."),
	"decoderQueueDepth": gauge("frames", "Frames waiting in the decoder. A rising depth is the decoder falling behind."),
	"decodedFrames":     counter("frames", "Cumulative frames decoded."),
	"framesCompleted":   counter("frames", "Cumulative frames the reassembler completed."),
	"framesAssembled":   counter("frames", "Cumulative frames assembled from their chunks."),
	"framesDroppedIncomplete": counter("frames",
		"Frames abandoned because chunks never arrived — the direct cost of datagram loss."),
	"framesDroppedLate":          counter("frames", "Frames that arrived too late to be worth showing."),
	"framesDiscardedAwaitingKey": counter("frames", "Frames discarded while waiting for a keyframe to decode against."),
	"datagramsReceived":          counter("datagrams", "Cumulative datagrams received."),
	"badDatagrams":               counter("datagrams", "Datagrams that failed to parse. Non-zero is a wire-format or corruption problem."),
	"duplicateChunks":            counter("chunks", "Chunks received more than once."),
	"duplicateConfigs":           counter("configs", "Decoder configs received more than once."),
	"configsApplied":             counter("configs", "Decoder configurations applied. Each one is a decoder reset."),
	"videoBytesReceived":         counter("bytes", "Cumulative video bytes received."),
	"keyframeStreamsReceived":    counter("streams", "Keyframes delivered over reliable unidirectional streams."),
	"reorderGapResyncs":          counter("resyncs", "Times the reorder buffer gave up on a gap and resynchronised."),
	"reorderKeyframeWaitDrops":   counter("frames", "Frames dropped while the reorder buffer waited for a keyframe."),
	"reorderBuffered":            gauge("frames", "Frames currently held in the reorder buffer."),
	"staleChunks": counter("chunks",
		"Chunks rejected behind the emit watermark. Routine leg-skew stragglers while striped; phantom-frame evidence anywhere else."),

	// --- viewer: stalls, latency, drift ------------------------------------
	"timeSinceLastFrameMs":   gauge("ms", "How long since the last frame. Past 1000 ms this is a stall a viewer notices."),
	"lastKeyframeAgeMs":      gauge("ms", "Age of the most recent keyframe."),
	"timeSinceLastInboundMs": gauge("ms", "How long since anything at all arrived on the transport."),
	"lastDecodeLatencyMs":    gauge("ms", "Wall time the last frame spent inside the decoder."),
	"capToRenderMs":          gauge("ms", "Glass-to-glass latency: capture timestamp to paint. The number this project exists to keep small."),
	"liveEdgeDriftMs":        gauge("ms", "How far behind the live edge this viewer is running."),
	"timeSyncRttMs":          gauge("ms", "Round-trip of the clock-sync exchange; it bounds how much any cross-clock number can be trusted."),

	// --- viewer: playout + jitter ------------------------------------------
	"playoutOffsetMs":       gauge("ms", "The adaptive playout buffer's current depth. Pinned at its clamp means the controller ran out of room."),
	"renderCadenceStdDevMs": gauge("ms", "Spread of the interval between paints. Judder, measured."),
	"renderCadenceP95Ms":    gauge("ms", "95th-percentile paint interval. Invalid while the tab is hidden."),
	"arrivalJitterMs":       gauge("ms", "Spread of frame arrival intervals — the network's contribution to judder."),
	"decodeJitterMs":        gauge("ms", "Spread of decode completion intervals."),

	// --- viewer: parity + striping -----------------------------------------
	"parityChunksReceived":         counter("chunks", "Forward-parity chunks received (R29)."),
	"framesRecoveredByParity":      counter("frames", "Frames rebuilt from parity that would otherwise have been dropped."),
	"parityRecoveryFailures":       counter("frames", "Frames where parity was attempted and still failed."),
	"parityInsufficient":           counter("frames", "Frames lost holding parity too small for their erasures — the difference between 'parity failed' and 'parity was never enough'."),
	"framesSkippedWithinAllowance": counter("frames", "Frames skipped inside the configured allowance rather than being reported as loss."),
	"parityLevel":                  gauge("chunks", "Parity chunks generated per frame."),
	"parityChunksSent":             counter("chunks", "Parity chunks sent."),
	"parityBytesSent":              counter("bytes", "Bytes spent on parity."),
	"stripeActive":                 gauge("connections", "Connections currently carrying this viewer's datagrams (R30)."),
	"stripeNeeded":                 gauge("connections", "Connections the detector believes are needed. Diverging from stripeActive is caps pressure."),
	"stripeLargeLossPct":           gauge("%", "Chunk loss on large frames — the burst-threshold signature."),
	"stripeSmallLossPct":           gauge("%", "Chunk loss on small frames. Clean here while large is lossy is the shape striping exists for."),
	"stripeLargeChunks":            gauge("chunks", "Chunks in the largest recent frame."),
	"stripeLegDials":               counter("legs", "Additional connections dialled."),
	"stripeLegDeaths":              counter("legs", "Striped connections that died."),

	// --- viewer: delivery + audio ------------------------------------------
	"dvrBufferMs":    gauge("ms", "Depth of the relay-side DVR ring this viewer is reading from."),
	"dvrStripeWidth": gauge("connections", "Connections carrying this deep-buffer viewer's GOPs, the primary included (R87). 1 is unstriped; absent outside deep mode."),
	"dvrGoodputBps":  gauge("bps", "Video this deep-buffer viewer received over the last 2 s, on the same meter as dvrLiveRateBps (complete frames, deduplicated, no parity or audio). 0 while the broadcaster is paused."),
	"dvrLiveRateBps": gauge("bps", "The stream's live video rate as this deep-buffer viewer measures it (frame sizes over media time): what it should be receiving. Goodput under it is undersupply."),
	"connectionBytesReceived": {SemObject, "bytes",
		"Cumulative video bytes per connection in deep mode, primary first (R87). Goodput per connection is its rate; diagnose() derives it."},
	"carrierStreams":        counter("streams", "Carrier streams opened (resilient delivery)."),
	"carrierRecords":        counter("records", "Records delivered over carrier streams."),
	"carrierStreamsAborted": counter("streams", "Carrier streams aborted."),
	"audioPacketsReceived":  counter("packets", "Audio packets received."),
	"audioPacketsDecoded":   counter("packets", "Audio packets decoded."),
	"audioBytesReceived":    counter("bytes", "Audio bytes received."),
	"audioSampleRate":       gauge("Hz", "Audio sample rate."),
	"audioChannels":         gauge("channels", "Audio channel count."),
	"avSkewMs":              gauge("ms", "Audio/video skew. Only believable while avPlayheadAdvance is near 1."),
	"avPlayheadAdvance":     gauge("ratio", "Rate the audio playhead is advancing at. A stalled playhead makes avSkewMs meaningless."),
	"videoScheduleBaseEpochMs": gauge("ms",
		"Epoch the video schedule is anchored to."),

	// --- viewer: frame geometry + tab state --------------------------------
	"frameWidth":       gauge("px", "Width of the frames actually arriving."),
	"frameHeight":      gauge("px", "Height of the frames actually arriving."),
	"documentHiddenMs": counter("ms", "Cumulative time this tab spent in the background."),
	"viewerCount":      gauge("viewers", "Viewers the relay reports on this broadcast."),

	// --- broadcaster: send funnel ------------------------------------------
	"captureFps":          gauge("fps", "Frames arriving from the capture source per second."),
	"encoderFps":          gauge("fps", "Frames the encoder emitted per second."),
	"sentFps":             gauge("fps", "Frames put on the wire per second — the bottom of the send funnel."),
	"encodedFrames":       counter("frames", "Cumulative frames encoded."),
	"sentFrames":          counter("frames", "Cumulative frames sent."),
	"keyframes":           counter("frames", "Cumulative keyframes produced."),
	"droppedFrames":       counter("frames", "Frames dropped: a broadcaster's before the encoder, a face's by its reorder (docs/97 §5.4)."),
	"fpsGateDropped":      counter("frames", "Frames dropped by the frame-rate gate — intentional, not a fault."),
	"framesDroppedAtSend": counter("frames", "Frames dropped at the send stage."),
	"staleFramesDropped": counter("frames",
		"Frames the browser's send queue dropped as stale: more than a GOP old when their turn came, or of a GOP whose keyframe waited behind a late one. An upload that cannot keep up, not a fault."),
	"staleAudioDropped": counter("packets",
		"Audio packets the browser's send queue dropped as more than a GOP old when their turn came."),
	"datagramsSent":         counter("datagrams", "Cumulative datagrams sent."),
	"bytesSent":             counter("bytes", "Cumulative bytes sent."),
	"configsSent":           counter("configs", "Decoder configurations sent."),
	"keyframeStreamsSent":   counter("streams", "Keyframes sent over reliable streams."),
	"keyframeStreamsFailed": counter("streams", "Keyframe streams that failed to complete."),
	"keyframeStreamsSuperseded": counter("streams",
		"Keyframe streams abandoned because a newer keyframe replaced them. Routine."),
	"keyframeBytesSent": counter("bytes", "Bytes sent as keyframe streams."),
	"keyframeStreamsSlow": counter("streams",
		"Keyframe streams the native broadcaster saw drain at under 1.2 times the stream's recent rate on the wire, two round trips allowed (R75). Every keyframe in a second slow is a full uplink: the upload-bandwidth warning's input."),
	"uplinkPacketsSent": counter("packets", "QUIC packets the native broadcaster sent to the relay, summed across resumes."),
	"uplinkPacketsLost": counter("packets",
		"QUIC packets the native broadcaster's stack declared lost on the way to the relay. The only local view of leg-A loss: Wi-Fi drops (AWDL on a Mac) move no other counter."),
	"uplinkDatagramsDropped": counter("datagrams",
		"Datagrams the native broadcaster handed to QUIC that never left in a packet: dropped from quinn's own send buffer when it was full. Includes, for a moment, datagrams still queued at the instant of the sample."),
	"uplinkMinRttMs": gauge("ms",
		"The native broadcaster's connection's minimum round trip as QUIC measured it. Over 50 ms (a third of the carrier deadline) the upload-bandwidth warning stops reading carrier expiries, which a loss there causes whatever the capacity (R75)."),
	"uplinkCarriersOpened": counter("streams",
		"Uplink carriers the broadcaster opened, one per GOP in Reliable delivery: the native apps' (R73) and, since R84, the browser's GOP streams, which carry the keyframe at their head."),
	"uplinkCarriersExpired": counter("streams",
		"Uplink carriers reset before the relay acknowledged all of them. Native apps (R73): past the 150 ms retire deadline, or abandoned when a newer keyframe superseded a blocked write. Browser (R84): a GOP stream still unacknowledged 2 s after it opened when a newer keyframe came, its keyframe counted failed too (a retired one superseded by a newer keyframe's stream is counted as superseded, not here). Video viewers lost."),
	"uplinkRecordsShed": counter("records",
		"Delta records that never reached a carrier: shed with a superseded GOP or abandoned mid-write (R73), or, from a browser (R84), still queued when the next keyframe retired their GOP's stream, or shed because their GOP's keyframe had to wait and the GOP got no stream. In Reliable delivery this, not lost packets, is what leg A cost viewers."),
	"encoderQueueDepth":   gauge("frames", "Frames waiting inside the encoder. A rising depth is the encoder losing the race."),
	"lastEncodeLatencyMs": gauge("ms", "Wall time the last frame spent inside the encoder."),
	"keyframeIntervalMs":  gauge("ms", "Interval between keyframes."),

	// --- broadcaster: the WHIP gateway's OBS → gateway leg (docs/83 WG11) ----
	"whipPacketsExpected": counter("packets", "Video RTP packets the WHIP gateway expected from the sender (first sequence number to newest)."),
	"whipPacketsLost": counter("packets",
		"Video RTP packets the WHIP gateway gave up on: never received, or received only after the reorder window closed. Loss on the OBS → gateway leg after retransmits."),
	"whipBytesReceived": counter("bytes", "Video RTP payload bytes the WHIP gateway received from the sender."),
	"whipNacksSent":     counter("packets", "Video packets the WHIP gateway NACKed (each NACKed once)."),
	"whipRetransmitsRecovered": counter("packets",
		"NACKed packets whose retransmit arrived while the reorder window was still open: loss the gateway repaired."),
	"whipRetransmitsLate": counter("packets",
		"NACKed packets whose retransmit arrived after the reorder window had dropped their frame. Rising while recovered stays flat means the window is shorter than the path's retransmit time."),
	"whipRetransmitMaxMs": gauge("ms",
		"Slowest NACK → retransmit the WHIP gateway saw since the previous sample (0: none). Compare with whipWindowMs: above it, that retransmit was too late."),
	"whipRttMs":    gauge("ms", "The WHIP gateway's smoothed OBS → gateway RTT, from NACK → retransmit (D6). The configured initial RTT until whipRttAvailable."),
	"whipWindowMs": gauge("ms", "The reorder window the WHIP gateway applies: how long a frame with a missing packet waits for its retransmit before it is dropped (D6)."),
	"whipFramesWindowDropped": counter("frames",
		"Frames the WHIP gateway dropped because the reorder window closed on a missing packet. Each one also drops the deltas after it until the next IDR."),
	"whipFramesIdrWaitDropped": counter("frames",
		"Delta frames the WHIP gateway dropped after a loss while waiting for the next IDR. This is the freeze viewers see, and only a keyframe ends it (OBS ignores PLI)."),
	"whipFramesBackpressureDropped": counter("frames", "Frames the WHIP gateway dropped because its publisher engine fell behind."),
	"whipGopMs":                     gauge("ms", "The sender's keyframe interval as the WHIP gateway measures it (median, D7): the longest a loss can freeze viewers."),

	// --- broadcaster: memory (R76, docs/77) ----------------------------------
	"memFootprintBytes": gauge("bytes",
		"Memory the native broadcaster's process holds, in the figure the OS's own task manager shows: Windows' private working set, Apple's phys_footprint, Linux's anonymous + shared resident pages. The budget is 100 MiB while live."),
	"memFootprintPeakBytes": gauge("bytes", "Highest footprint of the process: the kernel's own peak on Apple, the highest sampled elsewhere."),
	"memResidentBytes":      gauge("bytes", "Every resident page of the process, shared libraries and file-backed pages included (working set / RSS)."),
	"memCommitBytes": gauge("bytes",
		"Windows only: committed private memory, resident or paged out (Task Manager's Commit size). A leak that pages out leaves the footprint and stays here."),
	"memLimitRemainingBytes": gauge("bytes", "iOS only: memory left before the system ends the app for using too much."),
	"memHeapBytes": gauge("bytes",
		"The broadcaster's own Rust heap. Footprint minus this is memory held through libraries: the GPU driver, the media frameworks, the UI renderer."),
	"memHeapPeakBytes": gauge("bytes", "Highest Rust heap of the process."),
	"memGpuBytes": gauge("bytes",
		"Video memory charged to the process: DXGI's per-process usage over every adapter on Windows (dedicated and shared), the kernel's graphics ledger on Apple."),
	"memCaptureBytes": gauge("bytes",
		"Captured frames held between capture and the encoder (frame pool, conversion targets) at pixel size. Mostly GPU memory, so it explains memGpuBytes more than the footprint."),
	"memEncodeBytes":    gauge("bytes", "Encoded frames waiting between the encoder and the sender."),
	"memSendBytes":      gauge("bytes", "Encoded video the sender holds: carrier records queued for the uplink and the keyframe waiting for its stream. QUIC's own buffers are not in it."),
	"memPreviewBytes":   gauge("bytes", "The live thumbnail and the Ready page's source preview, as pixels."),
	"memTelemetryBytes": gauge("bytes", "Telemetry batches waiting to be posted."),

	// --- broadcaster: ladder + targets -------------------------------------
	"autoStepDowns":    counter("steps", "Times the auto ladder stepped down."),
	"autoStepUps":      counter("steps", "Times the auto ladder stepped up."),
	"autoFps":          gauge("fps", "Frame rate the auto ladder is currently asking for."),
	"targetWidth":      gauge("px", "Width the broadcast was asked to produce."),
	"targetHeight":     gauge("px", "Height the broadcast was asked to produce."),
	"targetFps":        gauge("fps", "Frame rate the broadcast was asked to produce. Without it a shortfall is not computable."),
	"targetBitrateBps": gauge("bps", "Bitrate the broadcast was asked to produce."),
	"timeSyncOffsetUs": gauge("µs", "Clock offset the time-sync exchange settled on."),
	"resumes":          counter("resumes", "Times the native broadcaster resumed a broadcast."),
	"captureRestarts":  counter("rebuilds", "Times the native broadcaster rebuilt a capture pipeline that died mid-broadcast. Each one is a freeze the viewer saw."),

	// --- broadcaster: audio lane -------------------------------------------
	"audioEncodeLagMs":     gauge("ms", "How far behind real time the audio encoder is running."),
	"audioAnchorReanchors": counter("re-anchors", "Times the audio anchor was re-established. Each one is a discontinuity."),
	"audioEncodedPackets":  counter("packets", "Audio packets encoded."),
	"audioPacketsSent":     counter("packets", "Audio packets sent."),
	"audioPacketsDropped":  counter("packets", "Audio packets dropped before sending."),
	"audioBytesSent":       counter("bytes", "Audio bytes sent."),
	"audioConfigsSent":     counter("configs", "Audio decoder configurations sent."),
	"audioEncodedPerSec":   gauge("packets/s", "Audio packets encoded per second."),
	"audioSentPerSec":      gauge("packets/s", "Audio packets sent per second."),
	"audioBitrateBps":      gauge("bps", "Audio bitrate."),

	// --- calls (R93, docs/97 §5.3–§5.4) -------------------------------------
	"decodedFps":      gauge("fps", "A face's decoded frames per second (a viewer with media camera). face-low-fps reads its median over live samples."),
	"framesDecoded":   counter("frames", "A face's frames decoded since the session started."),
	"firstFrameMs":    gauge("ms", "A face's time from dial to its first picture; absent until there is one."),
	"encodeLatencyMs": gauge("ms", "A call camera's median encode latency over its last 10 frames (the docs/93 D31 window)."),
	"held":            gauge("frames", "Frames a call camera's encoder holds now."),
	"encodedFps":      gauge("fps", "Frames a call camera encoded per second."),
	"width":           gauge("px", "A call camera's encoded width."),
	"height":          gauge("px", "A call camera's encoded height."),
	"swaps":           counter("swaps", "Codec swaps a call camera made since the session started; each is also a camera-codec-swap event."),
	"speakers":        gauge("speakers", "Voices a call participant was hearing at the sample."),
	"heardMs":         gauge("ms", "Voice decoded since the previous sample, summed over speakers. A delta, so its sum over a session is the voice heard."),
	"concealedMs":     gauge("ms", "Voice concealed since the previous sample (lost plus expanded), summed over speakers. voice-concealment reads its share."),
	"stallMs":         gauge("ms", "Silence inside a transmission after concealment ran out, since the previous sample, summed over speakers."),
	"latePackets":     gauge("packets", "Voice packets that arrived after their place had been concealed, since the previous sample, summed over speakers."),
	"bufferedMsMax":   gauge("ms", "The deepest voice buffer over speakers now: the delay voice is played at."),
	"targetMsMax":     gauge("ms", "The largest delay the speakers' lateness asks for now."),
	"facesShown":      gauge("faces", "Faces a call participant had on screen."),
	"facesLive":       gauge("faces", "Faces on screen that were showing a picture."),
	"streamsShown":    gauge("streams", "Stream tiles a call participant had on screen."),
	"voice":           {SemText, "", "A call participant's voice state: off, listening or mic."},
	"deafened":        {SemBool, "", "Whether the call participant had deafened themselves."},
	"cameraOn":        {SemBool, "", "Whether the call participant's own camera was on."},

	// --- text/config fields worth a sentence -------------------------------
	"deliveryMode":     {SemText, "", "How this viewer is being fed: datagrams, or a resilient carrier-stream mode."},
	"playoutMode":      {SemText, "", "Adaptive or fixed playout scheduling."},
	"playbackPreset":   {SemText, "", "The playback preset the viewer chose: lowest, balanced, smoother, stable, or custom when the settings match none. What was asked for — deliveryMode and playoutMode say what engaged."},
	"interpolation":    {SemText, "", "Whether live-edge interpolation is engaged."},
	"presentation":     {SemText, "", "The presentation path in use."},
	"renderer":         {SemText, "", "The render path that actually engaged — the answer to 'did the fast path take?'"},
	"pipelineContext":  {SemText, "", "Which context the pipeline is running in (main thread or worker)."},
	"transport":        {SemText, "", "The transport in use."},
	"audioState":       {SemText, "", "State of the audio lane."},
	"avMaster":         {SemText, "", "Which clock A/V sync is slaved to."},
	"audioCodec":       {SemText, "", "Negotiated audio codec."},
	"stripeMode":       {SemText, "", "Requested striping mode (R30): off, auto, or a fixed leg count."},
	"autoRung":         {SemText, "", "Rung of the quality ladder currently selected."},
	"autoCeiling":      {SemText, "", "Ceiling the ladder is not allowed to exceed."},
	"encoder":          {SemText, "", "Encoder element in use (native broadcaster)."},
	"capturePath":      {SemText, "", "Capture path in use (native broadcaster)."},
	"audioSource":      {SemText, "", "Audio source in use (native broadcaster)."},
	"whipSender":       {SemText, "", "The WHIP client sending to the gateway, as a class: \"OBS 32.0\", \"FFmpeg\", \"GStreamer\", \"WHIP client\"."},
	"shareMode":        {SemText, "", "What the desktop's picker returned: screen or window (native broadcaster, R35)."},
	"audioApp":         {SemText, "", "Application whose audio is captured, by process binary (native broadcaster, R35)."},
	"memAvailable":     {SemBool, "", "Whether the OS reported the process's memory (R76)."},
	"memHeapAvailable": {SemBool, "", "Whether the Rust heap is counted: the shell runs the counting allocator (R76)."},
	"memGpuAvailable":  {SemBool, "", "Whether the process's video memory is measured: Windows and Apple, not Linux (R76)."},
	"uplinkMode":       {SemText, "", "How the broadcaster's deltas leave: datagram or carrier (R73; the browser's since R84, carrier only on Chromium with Reliable asked)."},
	"uplinkModeRequested": {SemText, "",
		"The Delivery setting asked for: reliable or lowest-latency (R73, and the browser's since R84). Differs from uplinkMode on a relay without carriers, and on a browser other than Chromium."},
	"pipelineFallbackReason": {SemText, "",
		"Why a browser broadcaster runs its pipeline on the main thread instead of the worker, e.g. \"MediaStreamTrackProcessor unavailable in worker scope\" (Chrome); absent on the worker path. Pairs with pipelineContext."},
	"uplinkCongestion": {SemText, "", "The QUIC congestion controller of the publish connection: cubic or bbr (R73)."},
	"codec":            {SemText, "", "Negotiated video codec."},
	"acceleration":     {SemText, "", "Hardware-acceleration preference the encoder was configured with."},

	// --- bools --------------------------------------------------------------
	"dvrIdle":                   {SemBool, "", "Whether this deep-buffer viewer's last window carried no video bytes on any connection — a broadcaster pause, not starvation (R87)."},
	"documentHidden":            {SemBool, "", "Whether the tab was in the background at this sample. renderedFps means nothing without it."},
	"isHardwareAccelerated":     {SemBool, "", "Whether the decoder reported itself hardware-accelerated."},
	"stripeCapable":             {SemBool, "", "Whether this client can stripe at all."},
	"autoAtFloor":               {SemBool, "", "Whether the ladder has hit its floor and has nowhere left to step down."},
	"encoderPressure":           {SemBool, "", "Whether the encoder is signalling pressure."},
	"uplinkWarning":             {SemBool, "", "Whether the browser broadcaster was being told its upload can't keep up (five bad seconds raise it, fifteen good ones clear it)."},
	"areaUsed":                  {SemBool, "", "Whether the browser broadcaster is sharing part of a screen (R102). Never where: its size shows only as the encoded size."},
	"captureFpsAvailable":       {SemBool, "", "Whether the capture source reports a frame rate at all."},
	"keyframeIntervalAvailable": {SemBool, "", "Whether the encoder reports its keyframe interval."},
	"timeSyncAvailable":         {SemBool, "", "Whether clock sync is available on this path."},
	"viewerCountAvailable":      {SemBool, "", "Whether a viewer count is available on this path."},
	"resuming":                  {SemBool, "", "Whether the native broadcaster is mid-resume."},
	"uplinkPacketsAvailable":    {SemBool, "", "Whether the native broadcaster's transport reports QUIC packet counters."},
	"whipRttAvailable":          {SemBool, "", "Whether the WHIP gateway has measured the OBS → gateway RTT yet (whipRttMs is the configured initial RTT until then)."},

	// --- objects ------------------------------------------------------------
	"audioBuffer":         {SemObject, "", "Audio jitter-buffer detail. Its members are flattened into facts for the rules."},
	"connection":          {SemObject, "", "Network Information API readings. Null in every shipping browser today (docs/13 D7)."},
	"presentationMux":     {SemObject, "", "iOS fMP4 muxer state."},
	"presentationSurface": {SemObject, "", "Presentation surface state."},
	"featureGates":        {SemObject, "", "Which feature gates this client had on."},
	"intervalMin":         {SemObject, "", "The worst reading the client saw BETWEEN two emitted samples — what makes a sub-sample dip visible at all (D16)."},
}

// legacyBroadcasterSpelling marks the capitalized names the native broadcaster
// emitted before it carried JSON tags. They stay queryable — sessions already
// on disk use them — but a picker should not offer them beside the current
// spelling as though they were different measurements.
func legacyBroadcasterSpelling(name string) bool {
	if name == "" {
		return false
	}
	c := name[0]
	return c >= 'A' && c <= 'Z'
}

// lowerFirst maps a legacy capitalized spelling to its lowerCamelCase twin.
func lowerFirst(name string) string {
	if name == "" {
		return name
	}
	return string(name[0]|0x20) + name[1:]
}

// semanticFor falls back from the type table when a field has no entry above.
// A new field is therefore catalogued and plottable the moment it is typed,
// which is what stops this table from becoming the thing that must be
// remembered.
func semanticFor(k Kind) Semantic {
	switch k {
	case KindBool:
		return SemBool
	case KindString:
		return SemText
	case KindObject, KindAny, KindNumbers:
		return SemObject
	default:
		return SemGauge
	}
}

// Catalogue returns every known field, merged across roles and sorted by name.
//
// Merged rather than served per-role because a handful of fields (timeSyncRttMs,
// viewerCount, audioState…) are reported by both, and two entries for one
// measurement is the drift this endpoint exists to prevent.
func Catalogue() []Field {
	byName := map[string]*Field{}
	add := func(role string, table map[string]Kind) {
		for name, kind := range table {
			f, ok := byName[name]
			if !ok {
				legacy := role == "broadcaster" && legacyBroadcasterSpelling(name)
				m, known := fieldMeta[name]
				// A legacy capitalized spelling is the SAME measurement as its
				// lowerCamelCase twin, so it inherits the twin's semantics
				// rather than needing its own entry. Without this a native
				// broadcaster's `EncodedFrames` would be catalogued as a gauge
				// while `encodedFrames` is a counter — one measurement, two
				// contradictory chart shapes, which is precisely the drift D15
				// names.
				if !known && legacy {
					m, known = fieldMeta[lowerFirst(name)]
				}
				sem := semanticFor(kind)
				if known && m.sem != "" {
					sem = m.sem
				}
				f = &Field{
					Name: name, Semantic: sem, Unit: m.unit, Desc: m.desc, Legacy: legacy,
				}
				byName[name] = f
			}
			f.Roles = append(f.Roles, role)
		}
	}
	add("viewer", ViewerFields)
	add("broadcaster", BroadcasterFields)
	add("participant", ParticipantFields)

	out := make([]Field, 0, len(byName))
	for _, f := range byName {
		sort.Strings(f.Roles)
		out = append(out, *f)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
