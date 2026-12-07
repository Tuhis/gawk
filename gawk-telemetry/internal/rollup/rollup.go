// Package rollup computes R28's permanent per-session summary (docs/33 D4 +
// §4.5).
//
// Raw samples are disposable — 14 days and gone, and their shape may drift
// with every milestone. **The rollup row is permanent**, so it is the only
// place where getting the schema wrong is expensive. Three rules follow:
//
//  1. **Additive forever.** Fields are appended, never renamed or repurposed.
//     A reader must tolerate rows from older releases missing newer fields,
//     which sparse JSON gives for free and which the query layer must not
//     undermine by assuming presence.
//  2. **Percentiles, not means, for anything experiential.** A mean fps over a
//     session with one 4-second freeze looks fine. Median + p95 (+ p05 where
//     the bad tail is low, e.g. fps) is the shape.
//  3. **Typed by construction.** The row is computed from already-validated
//     inputs, so a value that could not be computed is **absent** — never a
//     coerced guess, a null, or a zero standing in for "unknown". Every
//     numeric field is a pointer for exactly that reason.
package rollup

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
)

// Stat is the percentile summary of one measured series. Absent (a nil *Stat)
// when the series had no usable values at all — which, after schema
// sanitizing, is the only way it can fail to be numbers.
type Stat struct {
	N      int     `json:"n"`
	Min    float64 `json:"min"`
	P05    float64 `json:"p05"`
	Median float64 `json:"median"`
	P95    float64 `json:"p95"`
	Max    float64 `json:"max"`
}

// Row is one permanent rollup line. Every optional numeric is a pointer:
// absent means "could not be computed", which a zero would silently misreport
// as a real measurement of zero (D15's typed-by-construction rule).
type Row struct {
	// --- Identity ---
	SessionID    string `json:"sessionId"`
	BroadcastKey string `json:"broadcastKey"`
	// RoomKey (R42, RM8) is the HMAC'd room the session reported itself in.
	// Additive per rule 1: absent on every pre-R42 row and on every session
	// outside a room, and a reader must treat both the same.
	RoomKey string `json:"roomKey,omitempty"`
	// ChainID is the client's reconnect-chain handle: every session one
	// viewer or broadcaster screen opened carries the same one, so the
	// broadcast timeline draws a reconnect loop as one participant. A hint
	// the client stated, not an identity; absent on every older row and on
	// every unchained client, and a reader must treat both the same.
	ChainID string `json:"chainId,omitempty"`
	// Issuer (R77, docs/78 D3) is the hex issuer key of the PoP that served
	// the session, authenticated by its token; absent for a session the home
	// fleet served. The PoP's name comes from home's PoP observations
	// (docs/78 D7), never from the client.
	Issuer string `json:"issuer,omitempty"`
	// Media (R93, docs/97 D5) is what the session carried: "call" for a call
	// session, "camera" for a camera publisher or a face. Absent on every
	// stream session and on every older row, and a reader must treat both the
	// same: as a stream.
	Media      string `json:"media,omitempty"`
	Role       string `json:"role"`
	AppVersion string `json:"appVersion,omitempty"`
	Browser    string `json:"browser,omitempty"`
	OS         string `json:"os,omitempty"`
	StartedAt  int64  `json:"startedAt,omitempty"`
	EndedAt    int64  `json:"endedAt,omitempty"`
	DurationMs int64  `json:"durationMs,omitempty"`
	// EndedCleanly distinguishes a session that said goodbye from one that
	// simply stopped being heard from. Both are normal; only the second can
	// also mean "the client died", which changes how much its last samples
	// are worth.
	EndedCleanly bool `json:"endedCleanly"`
	// RelayPod/RelayRole/RelayVersion and RelayCoverage are filled by the TM4
	// join. RelayCoverage is "none" | "partial" | "full" and is what stops a
	// verdict silently resting on a relay view that does not exist (D5).
	RelayPod      string `json:"relayPod,omitempty"`
	RelayRole     string `json:"relayRole,omitempty"`
	RelayCoverage string `json:"relayCoverage"`

	// --- Data quality (D15) ---
	// A verdict computed over a session with a high anomaly count is a verdict
	// to distrust, and this is what makes that visible.
	SchemaAnomalies schema.Anomalies `json:"schemaAnomalies"`
	Samples         int              `json:"samples"`
	Events          int              `json:"events"`
	SeqGaps         int              `json:"seqGaps"`
	Truncated       bool             `json:"truncated,omitempty"`

	// --- Configuration: what this session WAS ---
	Config map[string]string `json:"config,omitempty"`

	// --- Funnel, health, latency, audio ---
	// Keyed by field name so the row grows additively without a schema
	// migration: a new measured series appears as a new key, and an old reader
	// simply does not look for it.
	Series map[string]*Stat `json:"series,omitempty"`
	// Counters are end-of-session totals of cumulative fields (the last value
	// observed), which is what "how many stalls did this session have" means.
	Counters map[string]float64 `json:"counters,omitempty"`
	// Episodes are the dips a percentile describes but no verdict could see
	// (D16), keyed by series name so the row grows additively. Deliberately
	// separate from Series: a median answers "did this stage keep up for most
	// of the session", an episode answers "did it fall apart, how often, and
	// what did the counters do while it did" — two questions, two mechanisms,
	// and no ratio ever mixes them.
	Episodes map[string]*Episodes `json:"episodes,omitempty"`
	// Stalls is derived rather than reported: the client has no "stall count"
	// field, but timeSinceLastFrameMs crossing a threshold is one.
	//
	// A dip is NOT a stall and must never be folded in here: at 2 fps frames
	// arrive every ~500 ms, which is media flowing badly, not media absent.
	Stalls         int      `json:"stalls"`
	LongestStallMs float64  `json:"longestStallMs"`
	TotalStallMs   float64  `json:"totalStallMs"`
	CloseCodes     []string `json:"closeCodes,omitempty"`
	Reconnects     int      `json:"reconnects"`

	// --- Relay side (joined, TM4) ---
	Relay map[string]float64 `json:"relay,omitempty"`

	// --- Memory (R76, docs/77 D10) ---
	// The native broadcaster's footprint over the session, from its minute
	// `memory` events or its samples. Absent for viewers and for every
	// session that reported no memory.
	Memory *Memory `json:"memory,omitempty"`

	// --- Voice (R93, docs/97 §5.3) ---
	// A call session's voice over the whole session: its per-sample deltas
	// summed. Absent for every other role and for a call session that
	// reported no voice field at all.
	Voice *Voice `json:"voice,omitempty"`

	// --- Verdict (TM6) ---
	// diagnose()'s ranked output at session end. Storing it is what makes
	// "has this got better since the R15 fix?" a single query over rollups
	// instead of a re-analysis of raw windows that no longer exist.
	Verdict json.RawMessage `json:"verdict,omitempty"`

	// --- Provenance ---
	// Repairs names each one-time history rewrite that changed this row after
	// it was written (internal/repair, docs/33 §4.17), by a stable id. Absent
	// on every row written whole, which is every row since the repair shipped:
	// a reader that sees an id knows which fields were removed and why.
	Repairs []string `json:"repairs,omitempty"`
}

// StallThresholdMs is when a gap in frames becomes a stall. Two GOPs at the
// 500 ms cadence: one missed keyframe is recovery, two is a freeze a viewer
// notices.
const StallThresholdMs = 1000

// MaxPlausibleLatencyMs bounds capToRenderMs and liveEdgeDriftMs in every
// DERIVED view: a sample above it is left out of the row's Stat (and out of
// the live projection), never clamped. The deepest delay a playout mode is
// built for is gawk-app's Deep buffer at its 30 s maximum
// (MAX_DVR_BUFFER_MS in gawk-app/src/config.ts; the relay's -dvr-window
// defaults to 3 s and has no upper limit, but the viewer clamps its buffer
// to 30 s, so a larger relay window only stores more), so a viewer there
// reports a little over 30 s on every sample. Two minutes clears that with
// room and is still no latency this platform can produce; above it is a
// clock fault. #376 was exactly that fault: viewers published the
// broadcaster tab's age, up to 48 minutes, as both series. gawk-app's
// source guard (#668, #670) uses the same bound. The raw stored line keeps
// the value (D15).
const MaxPlausibleLatencyMs = 120_000

// latencySeries are the series MaxPlausibleLatencyMs applies to.
var latencySeries = map[string]bool{
	"capToRenderMs":   true,
	"liveEdgeDriftMs": true,
}

// LatencySeries reports whether a series is bounded by MaxPlausibleLatencyMs.
func LatencySeries(name string) bool { return latencySeries[name] }

// PlausibleLatency reports whether v may enter a derived view of the latency
// series name. Every other series is always plausible.
func PlausibleLatency(name string, v float64) bool {
	return !latencySeries[name] || v <= MaxPlausibleLatencyMs
}

// The series a rollup summarizes, per role. Additive: appending here makes a
// new series appear on future rows, and old rows simply lack the key.
var viewerSeries = []string{
	"receivedFps", "decoderFps", "renderedFps",
	"capToRenderMs", "liveEdgeDriftMs", "timeSyncRttMs",
	"playoutOffsetMs", "arrivalJitterMs", "renderCadenceP95Ms", "decodeJitterMs",
	"decoderQueueDepth", "avSkewMs",
	// R30 (docs/35 §7): the stripe state over the session — active vs needed
	// diverging is the caps-pressure signature, and the detector percentages
	// are what the burst-threshold-loss rule reads.
	"stripeActive", "stripeNeeded", "stripeLargeLossPct", "stripeSmallLossPct",
	"stripeLargeChunks",
	// R87 (docs/91 SG3): the deep-buffer stripe width over the session.
	"dvrStripeWidth", "dvrLiveRateBps", "dvrGoodputBps",
	// R93 (docs/97 §5.4): a face's decoded rate and its time to first
	// picture. Only a face reports either, so a stream row never has them.
	"decodedFps", "firstFrameMs",
}

var broadcasterSeries = []string{
	"captureFps", "encoderFps", "sentFps", "encoderQueueDepth",
	"lastEncodeLatencyMs", "timeSyncRttMs", "viewerCount",
	// The native broadcaster's capitalized spellings (R14 marshals
	// engine.Stats with Go's default names).
	"EncoderFps", "SentFps", "TimeSyncRttMs", "ViewerCount", "KeyframeIntervalMs",
	// The native engine's lowerCamelCase names for the last two above
	// (docs/77 D14): until R76 only the legacy spellings were listed, so
	// today's binaries' keyframe cadence and parity level never reached a
	// row.
	"keyframeIntervalMs", "parityLevel",
	// R76 (docs/77 D10): what the native broadcaster's process held, and
	// where. Over the samples' span only — the whole-session view is Memory.
	"memFootprintBytes", "memFootprintPeakBytes", "memResidentBytes", "memCommitBytes",
	"memHeapBytes", "memGpuBytes",
	"memCaptureBytes", "memEncodeBytes", "memSendBytes", "memPreviewBytes", "memTelemetryBytes",
	// docs/83 WG11: the WHIP gateway's reorder window and what it needed.
	"whipRttMs", "whipWindowMs", "whipRetransmitMaxMs", "whipGopMs",
	// R93 (docs/97 §5.4): a call camera's encode side.
	"encodedFps", "encodeLatencyMs", "held",
}

// participantSeries are a call session's gauges (R93, docs/97 §5.3). Its
// per-sample voice deltas are not here: a percentile of a delta says nothing,
// and their sums are the row's Voice.
var participantSeries = []string{
	"speakers", "bufferedMsMax", "targetMsMax", "facesShown", "facesLive", "streamsShown",
}

// participantConfig is what a call session WAS: its voice state at the end.
var participantConfig = []string{"voice"}

var viewerCounters = []string{
	"framesAssembled", "framesDroppedIncomplete", "framesDroppedLate",
	"reorderGapResyncs", "reorderKeyframeWaitDrops", "framesDiscardedAwaitingKey",
	// R93 (docs/97 §5.4): a face's decoded and dropped frames.
	"framesDecoded", "droppedFrames",
	// R29 (docs/34 §7.3): what parity bought this viewer, and what the
	// allowance absorbed.
	"parityChunksReceived", "framesRecoveredByParity", "parityRecoveryFailures",
	"framesSkippedWithinAllowance",
	// R30 (docs/35 §7): stripe transition costs.
	"stripeLegDials", "stripeLegDeaths",
	"keyframeStreamsReceived", "configsApplied", "decodedFrames",
	"videoBytesReceived", "carrierStreams", "carrierStreamsAborted",
	"audioPacketsReceived", "audioPacketsDecoded",
	// Cumulative time this tab spent in the background. A counter, so a delta
	// between any two samples gives the hidden share of that interval.
	"documentHiddenMs",
}

// presentationSeries are the viewer measurements taken at the SCREEN rather
// than in the pipeline, and they are the only ones a hidden tab invalidates:
// the browser stops firing rAF, so they fall to zero while decode carries on
// perfectly. Folding that into the permanent row (D4) would record a median
// describing tab state rather than rendering, on the one artifact that is never
// pruned.
//
// Deliberately a SHORT list, and viewer-only. Everything the worker measures —
// received, decoded, arrival jitter, latency — kept running while the tab was
// hidden, and filtering those would be the same error in the other direction.
//
// A BROADCASTER has no equivalent: a hidden broadcaster tab is throttled, so
// its rates really do collapse and every viewer really does see it. That is a
// fault to explain, never one to filter away, and a test pins the difference.
var presentationSeries = map[string]bool{
	"renderedFps":        true,
	"renderCadenceP95Ms": true,
}

var broadcasterCounters = []string{
	"encodedFrames", "keyframes", "droppedFrames", "fpsGateDropped",
	"datagramsSent", "bytesSent", "keyframeStreamsSent", "keyframeStreamsFailed",
	"autoStepDowns", "autoStepUps", "audioPacketsSent",
	// docs/75 RU9: the browser send queue's stale drops, and the keyframe
	// streams it gave up on.
	"staleFramesDropped", "staleAudioDropped", "keyframeStreamsSuperseded",
	"EncodedFrames", "Keyframes", "SentFrames", "DatagramsSent", "BytesSent",
	"KeyframeStreamsSent", "KeyframeStreamsFailed", "FramesDroppedAtSend",
	// docs/75 D8: the native broadcaster's QUIC packet counters, so a stored
	// verdict can tell the uplink's loss from the relay intake's.
	"uplinkPacketsSent", "uplinkPacketsLost",
	// docs/77 D14: the rest of the native engine's send-side counters, in
	// the lowerCamelCase it sends today — the legacy spellings above are
	// what binaries before the tags sent, so these never reached a row: the
	// sent and dropped frames, the carrier lane (docs/75 D8), quinn's
	// datagram drops, parity, resumes and capture rebuilds.
	"sentFrames", "framesDroppedAtSend", "configsSent", "keyframeBytesSent",
	// docs/85 D4: keyframes that drained slowly, the warning's R75 input.
	"keyframeStreamsSlow",
	"uplinkDatagramsDropped", "uplinkCarriersOpened", "uplinkCarriersExpired", "uplinkRecordsShed",
	"parityChunksSent", "parityBytesSent",
	"resumes", "captureRestarts", "audioBytesSent", "audioPacketsDropped",
	// docs/83 WG11: the WHIP gateway's OBS → gateway leg, so a stored OBS
	// session says how much it lost before the relay, and why.
	"whipPacketsExpected", "whipPacketsLost", "whipBytesReceived", "whipNacksSent",
	"whipRetransmitsRecovered", "whipRetransmitsLate",
	"whipFramesWindowDropped", "whipFramesIdrWaitDropped", "whipFramesBackpressureDropped",
	// R93 (docs/97 §5.4): a call camera's codec swaps so far.
	"swaps",
	// Recorded for a broadcaster too, but for the opposite purpose: here it
	// EXPLAINS a real collapse rather than excusing one. A hidden broadcaster
	// tab is throttled by the browser, so it genuinely sends fewer frames and
	// every viewer sees it — see presentationSeries below.
	"documentHiddenMs",
}

// Config fields describe what a session WAS, as opposed to how it went.
var viewerConfig = []string{
	"deliveryMode", "playoutMode", "playbackPreset", "interpolation", "presentation",
	"renderer", "pipelineContext", "transport", "audioState", "avMaster",
}

var broadcasterConfig = []string{
	"autoRung", "autoCeiling", "pipelineContext", "audioState", "audioCodec",
	// #722: why a browser broadcaster stayed on the main thread.
	"pipelineFallbackReason",
	// Native-engine config, in the lowerCamelCase engine.Stats now tags. Its
	// `encoder` (a GStreamer element name) stays its own key rather than being
	// folded into the browser's `acceleration` (a tri-state setting): the two
	// answer the same question with different vocabularies, and one column
	// holding both would group into nonsense.
	"encoder", "capturePath", "audioSource",
	// docs/83 WG11: the WHIP client an OBS broadcast came from.
	"whipSender",
	// LEGACY capitalized spellings, for sessions stored before the engine
	// carried tags and for binaries still sending them. See schema/fields.go.
	"Encoder", "Codec", "CapturePath",
	// D17. `codec` is shared by both producers; `acceleration` is the
	// browser's.
	"codec", "acceleration",
	// docs/77 D14: how the native broadcaster's uplink ran (docs/75 D8) —
	// the Delivery setting, the mode in use, the congestion controller — and
	// what the Linux picker shared. Typed since R73 and R35, but only the raw
	// window had them, so no permanent row said which uplink a session used.
	"uplinkModeRequested", "uplinkMode", "uplinkCongestion", "shareMode",
}

// CounterFields and SeriesFields expose what this package treats as cumulative
// and what it summarizes as a gauge, per role.
//
// They exist so the field catalogue's semantic layer (schema/catalogue.go) can
// be PINNED against them by a test rather than being a second, drifting opinion
// about the same fields — which is D15's whole complaint about duplicated field
// lists. The returned slices are copies: a caller must not be able to reach in
// and change what the rollup summarizes.
func CounterFields(role string) []string {
	_, counters, _ := fieldsFor(role)
	return append([]string(nil), counters...)
}

// SeriesFields returns the gauge series a rollup summarizes for a role.
func SeriesFields(role string) []string {
	series, _, _ := fieldsFor(role)
	return append([]string(nil), series...)
}

// fieldsFor is the one place a role picks its lists. Anything that is not a
// broadcaster or a participant reads as a viewer, as it always has.
func fieldsFor(role string) (series, counters, config []string) {
	switch role {
	case "broadcaster":
		return broadcasterSeries, broadcasterCounters, broadcasterConfig
	case "participant":
		return participantSeries, nil, participantConfig
	}
	return viewerSeries, viewerCounters, viewerConfig
}

// ConfigFields returns the fields that describe what a session WAS rather than
// how it went. The history browser filters on these, so it needs the same list
// the rollup projects.
func ConfigFields(role string) []string {
	_, _, config := fieldsFor(role)
	return append([]string(nil), config...)
}

// Input is one session's stored timeline, as the finalizer hands it over.
type Input struct {
	SessionID    string
	BroadcastKey string
	RoomKey      string
	ChainID      string
	Issuer       string
	Media        string
	Role         string
	AppVersion   string
	Browser      string
	OS           string
	StartedAtMs  int64
	EndedAtMs    int64
	EndedCleanly bool
	Anomalies    schema.Anomalies
	SeqGaps      int
	Truncated    bool
	Samples      []Sample
	Events       []Event
}

// Sample is one observation from the stored timeline.
type Sample struct {
	TMs   float64
	Stats map[string]any
}

// Event is one narrative point.
type Event struct {
	TMs    float64
	Kind   string
	Detail string
}

// Compute builds the permanent row. It never fails: a session with no usable
// samples still produces a row (identity + data quality), because "this
// session reported nothing usable" is itself the answer to a question someone
// will ask.
func Compute(in Input) Row {
	r := Row{
		SessionID:       in.SessionID,
		BroadcastKey:    in.BroadcastKey,
		RoomKey:         in.RoomKey,
		ChainID:         in.ChainID,
		Issuer:          in.Issuer,
		Media:           in.Media,
		Role:            in.Role,
		AppVersion:      in.AppVersion,
		Browser:         in.Browser,
		OS:              in.OS,
		StartedAt:       in.StartedAtMs,
		EndedAt:         in.EndedAtMs,
		EndedCleanly:    in.EndedCleanly,
		SchemaAnomalies: in.Anomalies,
		Samples:         len(in.Samples),
		Events:          len(in.Events),
		SeqGaps:         in.SeqGaps,
		Truncated:       in.Truncated,
		RelayCoverage:   "none",
	}
	if in.EndedAtMs > in.StartedAtMs {
		r.DurationMs = in.EndedAtMs - in.StartedAtMs
	}

	seriesNames, counterNames, configNames := fieldsFor(in.Role)

	r.Series = map[string]*Stat{}
	for _, name := range seriesNames {
		var values []float64
		if in.Role == "viewer" && presentationSeries[name] {
			values = collectVisible(in.Samples, name)
		} else {
			values = collect(in.Samples, name)
		}
		// summarize returns nil for an empty slice, so a session spent entirely
		// in the background simply has no presentation series — absent, rather
		// than a confident zero. "Not measured" and "measured, and it was zero"
		// are different claims and only the second is evidence.
		if st := summarize(values); st != nil {
			r.Series[name] = st
		}
	}
	if len(r.Series) == 0 {
		r.Series = nil
	}

	r.Counters = map[string]float64{}
	for _, name := range counterNames {
		// The LAST observed value: these are cumulative counters, so the final
		// reading is the session total. Absent when never reported — never a
		// zero standing in for "unknown".
		if v, ok := lastValue(in.Samples, name); ok {
			r.Counters[name] = v
		}
	}
	if len(r.Counters) == 0 {
		r.Counters = nil
	}

	r.Config = map[string]string{}
	for _, name := range configNames {
		if v, ok := lastString(in.Samples, name); ok {
			r.Config[name] = v
		}
	}
	// Resolution is worth having as one field rather than two, and it is the
	// first thing anyone asks about a stuttering stream.
	//
	// The source differs by role and the difference is not cosmetic:
	// `frameWidth`/`frameHeight` are what a VIEWER decoded, while a
	// broadcaster's resolution is what it encoded. Reading the viewer fields
	// for both is why broadcaster rows carried no resolution at all — and why
	// `fleet_summary(groupBy: "resolution")` grouped every broadcaster under
	// "unknown" (D17).
	for _, dims := range [][2]string{
		{"targetWidth", "targetHeight"}, // browser broadcaster (D17)
		{"Width", "Height"},             // native engine's fixed rung
		{"frameWidth", "frameHeight"},   // viewer, decoded
		{"width", "height"},             // a call camera (docs/97 §5.4)
	} {
		w, okW := lastValue(in.Samples, dims[0])
		h, okH := lastValue(in.Samples, dims[1])
		if dims[0] == "width" {
			// A call camera reports 0x0 between encoders (docs/97 §5.4):
			// the resolution is the last one it actually encoded at.
			w, okW = lastPositive(in.Samples, dims[0])
			h, okH = lastPositive(in.Samples, dims[1])
		}
		if okW && okH {
			r.Config["resolution"] = formatDims(w, h)
			break
		}
	}
	// The rest of the target (D17). Formatted into Config rather than left as
	// a series because these describe what the session WAS, and a percentile
	// of a constant is noise — while a target that MOVED mid-session (an R4
	// auto step, an R13 live settings change) is visible as the last value
	// differing from the first, which the raw window still holds.
	for _, t := range []struct{ field, key string }{
		{"targetFps", "targetFps"},
		{"Fps", "targetFps"}, // native spelling, same meaning
	} {
		if v, ok := lastValue(in.Samples, t.field); ok {
			r.Config[t.key] = strconv.Itoa(int(v))
			break
		}
	}
	for _, field := range []string{"targetBitrateBps", "BitrateBps"} {
		if v, ok := lastValue(in.Samples, field); ok {
			r.Config["targetBitrateKbps"] = strconv.Itoa(int(v / 1000))
			break
		}
	}
	// R93 (docs/97 D6): a call camera's swaps, named, so a stored row says
	// which families it went through after the raw window is gone.
	if in.Media == "camera" && in.Role == "broadcaster" {
		if swaps := CodecSwaps(in.Events); len(swaps) > 0 {
			r.Config[CodecSwapsConfig] = strings.Join(swaps, ", ")
		}
	}
	if len(r.Config) == 0 {
		r.Config = nil
	}

	r.Stalls, r.TotalStallMs, r.LongestStallMs = stalls(in.Samples)
	r.Memory = computeMemory(in)
	r.Voice = computeVoice(in)

	// Episodes (D16). Absent rather than zeroed when the window cannot support
	// the judgement — the same rule the Stat pointers follow.
	if field, counters := PrimarySeries(in.Role); field != "" {
		if ep := DetectEpisodes(in.Samples, field, counters); ep != nil {
			r.Episodes = map[string]*Episodes{field: ep}
		}
	}

	seenCode := map[string]bool{}
	for _, e := range in.Events {
		switch e.Kind {
		case "reconnect":
			r.Reconnects++
		}
		if code := closeCodeOf(e.Detail); code != "" && !seenCode[code] {
			seenCode[code] = true
			r.CloseCodes = append(r.CloseCodes, code)
		}
	}
	sort.Strings(r.CloseCodes)

	return r
}

// collect pulls one field's finite values across the timeline. A sample
// missing the field contributes nothing rather than a zero — the difference
// between "30, 30, 30" and "30, 0, 30" is the whole point.
func collect(samples []Sample, field string) []float64 {
	out := make([]float64, 0, len(samples))
	for _, s := range samples {
		if v, ok := schema.Number(s.Stats, field); ok && PlausibleLatency(field, v) {
			out = append(out, v)
		}
	}
	return out
}

// collectVisible is collect, skipping samples taken while the document was
// hidden. A sample with no visibility field at all is KEPT: every client
// predating this signal reports nothing, and dropping their data would silently
// empty the series for the entire installed base.
func collectVisible(samples []Sample, field string) []float64 {
	out := make([]float64, 0, len(samples))
	for _, s := range samples {
		if hidden, ok := schema.Bool(s.Stats, "documentHidden"); ok && hidden {
			continue
		}
		if v, ok := schema.Number(s.Stats, field); ok {
			out = append(out, v)
		}
	}
	return out
}

func lastValue(samples []Sample, field string) (float64, bool) {
	for i := len(samples) - 1; i >= 0; i-- {
		if v, ok := schema.Number(samples[i].Stats, field); ok {
			return v, true
		}
	}
	return 0, false
}

func lastPositive(samples []Sample, field string) (float64, bool) {
	for i := len(samples) - 1; i >= 0; i-- {
		if v, ok := schema.Number(samples[i].Stats, field); ok && v > 0 {
			return v, true
		}
	}
	return 0, false
}

func lastString(samples []Sample, field string) (string, bool) {
	for i := len(samples) - 1; i >= 0; i-- {
		if v, ok := schema.String(samples[i].Stats, field); ok && v != "" {
			return v, true
		}
	}
	return "", false
}

// summarize computes the percentile shape. Returns nil for an empty series so
// the field is ABSENT on the row rather than a row of zeros claiming a
// measurement that never happened.
func summarize(values []float64) *Stat {
	if len(values) == 0 {
		return nil
	}
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	return &Stat{
		N:      len(sorted),
		Min:    sorted[0],
		P05:    quantile(sorted, 0.05),
		Median: quantile(sorted, 0.50),
		P95:    quantile(sorted, 0.95),
		Max:    sorted[len(sorted)-1],
	}
}

// quantile is nearest-rank on a sorted slice. Deliberately not interpolated:
// every value here is a real measurement, and an interpolated p95 is a number
// nothing ever observed — which is a bad thing to put in a verdict's evidence.
func quantile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

// stalls derives freeze episodes from timeSinceLastFrameMs. The clients have
// no "stall count" field — R28 adds no measurement (docs/33 §1.2) — but a
// frame gap crossing the threshold IS a stall, and counting the episodes
// rather than the samples is what makes "one 4 s freeze" read as one stall of
// 4 s instead of eight samples of nothing much.
func stalls(samples []Sample) (count int, total, longest float64) {
	inStall := false
	var peak float64
	for _, s := range samples {
		v, ok := schema.Number(s.Stats, "timeSinceLastFrameMs")
		if !ok {
			continue
		}
		if v >= StallThresholdMs {
			if !inStall {
				inStall = true
				count++
				peak = 0
			}
			if v > peak {
				peak = v
			}
			continue
		}
		if inStall {
			inStall = false
			total += peak
			if peak > longest {
				longest = peak
			}
		}
	}
	if inStall {
		// A session that ended mid-stall still had one, and it is probably why
		// it ended.
		total += peak
		if peak > longest {
			longest = peak
		}
	}
	return count, total, longest
}

// closeCodeOf extracts the numeric close code a client narrated in an event
// detail ("attempt 1 close 4002: ..."). The codes are the single most useful
// thing an event carries — 4000/4002/4004 each mean something completely
// different about why a session ended.
func closeCodeOf(detail string) string {
	i := strings.Index(detail, "close ")
	if i < 0 {
		return ""
	}
	rest := detail[i+len("close "):]
	end := 0
	for end < len(rest) && rest[end] >= '0' && rest[end] <= '9' {
		end++
	}
	if end == 0 {
		return ""
	}
	return rest[:end]
}

func formatDims(w, h float64) string {
	return strconv.Itoa(int(w)) + "x" + strconv.Itoa(int(h))
}
