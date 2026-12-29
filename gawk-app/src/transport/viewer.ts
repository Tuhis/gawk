// Viewer pipeline: /subscribe datagrams → reassemble → decode → callback.
// The decode half mirrors media/loopback.ts (ordered decoder chain); the
// encode half is replaced by the network.

import { log } from '../lib/logger';
import { normalizeAvccExtradata } from './avcc';
import { Decoder, type DecodedFrame } from '../media/decoder';
import {
  AudioDecodeLane,
  audioDecodeSupported,
  type DecodedAudioChunk,
} from './audio-decode';
import type { ConnectOptions, KeyframeStreamFrame } from './connection';
import type { LocalRelayEvent } from './local-relay';
import type { RelayIdentityMessage } from './wire';
import type { DatagramBufferStats } from './datagram-buffer';
import type { TransportConnectionStats } from './net-stats';
import {
  LocalViewerTransport,
  mintStripeOwnerToken,
  type TransportClosedInfo,
  type ViewerTransport,
  type ViewerTransportFactory,
  type ViewerTransportKind,
} from './viewer-transport';
import { getInterpolationEnabled } from './interpolation';
import {
  audioClockAvailable,
  getAvSkewMs,
  getPlayheadAdvanceRatio,
  observeVideoPresented,
  resetAvSync,
} from './av-sync';
import { LiveEdgeTracker } from './live-edge';
import { getDeepBuffer } from './resilient';
import { StripeController, getStripeMode, type StripeMode } from './stripe';
import { CAP_STRIPED_DELIVERY, CAP_STRIPED_DVR } from './parity';
import {
  DvrGoodputMeter,
  DvrStripePolicy,
  dvrStripeAllowed,
  DVR_STRIPE_DIAL_TIMEOUT_MS,
  DVR_STRIPE_REENGAGE_BACKOFF_MS,
  type DvrStripePhase,
} from './dvr-stripe';
import {
  setDvrGranted,
  getPlayoutMode,
  getPlayoutOffsetMs,
  resetPlayoutController,
  updatePlayoutController,
  type PlayoutMode,
} from './playout';
import { Reassembler, type ReassemblerStats } from './reassembler';
import { timeOriginMs } from './time-sync';
import type { FeatureGate, PresentationSurfaceStats } from '../lib/featureGates';
import type { AudioTapEvent, Fmp4MuxerStats } from './fmp4-muxer';
import {
  ReorderBuffer,
  deltaGapGraceMs,
  resetGraceController,
  updateGraceController,
  type ReleasedFrame,
  type ReorderStats,
} from './reorder-buffer';
import type { RenderSink, RenderSinkKind } from './render-sink';
import {
  TYPE_AUDIO_CONFIG,
  TYPE_AUDIO_FRAME,
  TYPE_DELIVERY_ACK,
  TYPE_VIDEO_UNDELIVERABLE,
  TYPE_VIDEO_CHUNK,
  TYPE_PARITY_CHUNK,
  frameIdAhead,
  parseDeliveryAck,
  parseVideoUndeliverable,
  type AudioConfigMessage,
  type DecoderConfigMessage,
  type DeliveryServedMode,
  type TelemetryHelloMessage,
} from './wire';
import { getDvrBufferMs, getMaxDecoderQueueSize } from '../config';
import { appendClientIdentity } from './client-identity';

// How often the reorder buffer is advanced (its bounded waits and the
// decoder-backpressure resync are time-based). ~1 frame at 60 fps.
const REORDER_TICK_MS = 16;

// How long after a stripe request the transport's sampled target may still
// show the previous one: the worker path pushes its sample every 500 ms.
const DVR_RECONCILE_SAMPLE_LAG_MS = 1000;

// Keyframe-stall watchdog. A viewer's stream path can wedge (seen on Safari)
// while datagrams keep flowing — QUIC datagrams are not flow-controlled,
// streams are — so keyframes stop dead while deltas arrive at full rate. The
// reorder buffer then parks in waiting-for-keyframe and ages out every delta,
// and playback freezes for good: no close code, no error, nothing to reconnect
// on. The relay evicts such a subscriber itself
// (hub.KeyframeSlowEvictThreshold, ~5 s), so this is the backstop for the case
// the relay cannot see — deliberately longer than the relay's remedy, so a
// healthy fleet fixes it server-side first and this never fires.
const KEYFRAME_STALL_MS = 8000;

// The keyframe watchdog fires only while frames are *still arriving*: that is
// what distinguishes a wedged stream path from a broadcaster who merely
// stepped away (which sends no media and must keep its viewers connected).
// The same guard blinds it to total silence — see SESSION_STALL_MS.
const FRAMES_FLOWING_WINDOW_MS = 1000;

// ...and only once this many deltas arrived since the last keyframe. Capture
// is damage-driven and the native broadcasters count their GOP in frames, so a
// keyframe's age alone proves nothing: after a static spell the first frames
// are deltas and the last keyframe is as old as the spell, and a screen that
// changes twice a second takes 15 s over a 30-frame GOP. Twice the longest GOP
// a gawk broadcaster sends (60 frames, at 120 fps).
const KEYFRAME_STALL_MIN_DELTAS = 120;

// Dead-session watchdog. The keyframe watchdog above cannot fire when
// *nothing* is arriving, which is the worst failure: WebKit can leave a
// session the relay already dropped without any signal at all — `wt.closed`
// never resolves and no read loop rejects — so the viewer sits on a dead
// session showing stale stats, with no error and no reconnect. Those two
// signals are the pipeline's only session-end events, so when the browser
// withholds both there is nothing left but to notice the silence.
//
// Total inbound silence is a sound test because a live session is never
// silent: the relay's ViewerCount keepalive reaches every subscriber at least
// every hub.ViewerCountKeepalive (5 s) — including while the broadcaster is
// away, which is what keeps this from firing on an idle broadcast. Three
// missed keepalives is unambiguous and still well inside the ~30 s QUIC idle
// timeout.
export const SESSION_STALL_MS = 15000;

// Upper bound on a published capToRenderMs / liveEdgeDriftMs reading. The
// deepest delay a playout mode is built for is the Deep buffer at its 30 s
// maximum (MAX_DVR_BUFFER_MS in config.ts; the relay's -dvr-window has no
// upper limit), where every reading is a little over 30 s. Two minutes clears
// that with room and is no latency this platform produces: above it is a
// clock/timestamp fault, as #376's timestamp-0 frames were (they read as the
// broadcaster tab's age, up to 48 min, and poisoned telemetry's permanent
// rollups). Such a reading publishes as null (unmeasured), never clamped: a
// clamped value would still be a fabricated number. gawk-telemetry's rollups
// apply the same bound (rollup.MaxPlausibleLatencyMs).
export const MAX_PLAUSIBLE_LATENCY_MS = 120_000;

function plausibleLatencyMs(ms: number | null): number | null {
  return ms !== null && ms > MAX_PLAUSIBLE_LATENCY_MS ? null : ms;
}

// Media-stall watchdog. The two watchdogs above leave one gap between them,
// and it is exactly where the resilient and Deep-buffer modes live: in those
// modes ALL video rides the stream path (carriers + keyframe streams, and in
// Deep buffer audio rides a carrier too), so a wedged stream path stops
// frames dead — which disqualifies checkKeyframeStall — while the relay's
// control sideband keeps arriving on datagrams, which holds checkSessionStall
// off.
//
// Two signals gate it, and both are needed.
//
// 1. The broadcaster's own ClockMapping is published every
//    CLOCK_MAPPING_INTERVAL_MS (5 s) *only while that broadcaster is capturing*,
//    and it rides datagrams, so it survives a stream wedge. Requiring
//    MAPPINGS_PROVING_LIVE of them *since the last media* is what makes this
//    safe against the away transition rather than merely tuned: a publisher that
//    stopped sends at most one more (the periodic one that can land just after
//    its last frame), while one still running sends another every 5 s forever.
//    The relay replays its cached mapping to joiners, so one means nothing.
//
// 2. Media here is video OR audio, and the audio half is load-bearing:
//    **screen capture is damage-driven and stops entirely on a static screen**,
//    so "no video" is a normal state on a paused game and can never on its
//    own justify tearing a session down. Audio is not damage-driven — it flows
//    at ~50 packets/s for as long as it is shared — so silence on both media at
//    once cannot be produced by a static screen. It takes a transport failure.
//
// Consequence, deliberately accepted: a broadcast with no audio at all is not
// covered here (audioEverActive gates the whole check) — nothing client-side
// can distinguish its wedge from its static screen, and firing anyway would
// reconnect-loop on a paused game. The relay's VideoUndeliverable notice
// covers it (UNDELIVERABLE_CONFIRM_MS); this watchdog stays for relays that
// predate the notice.
const MEDIA_STALL_MS = 6000;

// The relay's undeliverable-video notice (docs/24 finding 19). A relay whose keyframe
// hand-offs to this viewer have moved zero bytes for 3 s says so on a datagram,
// at most once a second, naming the newest keyframe it could not deliver. It is
// precise where the watchdogs above are heuristic: the relay knows it holds
// video, so a static screen (no keyframes) can never produce it, with or
// without audio.
//
// Two guards make acting on it safe against stale notices — ones that queued
// behind an outage that has since cleared and arrive in a burst just before
// the video does:
//   1. A notice naming a keyframe this viewer already holds (serial order) is
//      ignored — if that keyframe arrived within the stall the notice reports.
//      One that arrived earlier cannot have ended this stall: it is from before
//      it, typically from a broadcaster run the relay has since replaced, whose
//      frame IDs compare as "later" than the new run's (a viewer wedged across
//      a restart never receives a new-run keyframe to compare against).
//   2. One notice is not a verdict: the viewer acts on a second one of the
//      same stall at least UNDELIVERABLE_CONFIRM_MS after the first, and any
//      keyframe at or after the first one's arriving in between stands it
//      down. A recovered relay sends no second notice; a stale burst is
//      milliseconds wide. "The same stall" is its start, now − stalledMs,
//      within UNDELIVERABLE_EPISODE_SLACK_MS: a notice from a later stall
//      re-arms instead of confirming an arm left over from an earlier one.
const UNDELIVERABLE_CONFIRM_MS = 500;
// Two notices of one stall estimate its start within transit jitter of each
// other; two stalls' starts are at least the relay's 3 s threshold apart.
const UNDELIVERABLE_EPISODE_SLACK_MS = 1000;
const MAPPINGS_PROVING_LIVE = 2;

// Whether a datagram belongs to the audio lane. Used only to keep audio bytes
// out of the *video* byte counter; a too-short datagram is left to the
// reassembler's strict parsing.
// What the deep-buffer stripe decision measured this tick.
interface DvrRates {
  goodputBps: number | null;
  liveRateBps: number | null;
  idle: boolean;
}

function isAudioDatagram(dgram: Uint8Array): boolean {
  return dgram.length >= 2 && (dgram[1] === TYPE_AUDIO_FRAME || dgram[1] === TYPE_AUDIO_CONFIG);
}

// Video media proper — chunks and their parity, whether or not they ever
// complete a frame. Control datagrams (counts, clock mappings) keep flowing
// while a broadcaster is paused, so they must not read as video arriving.
function isVideoMediaDatagram(dgram: Uint8Array): boolean {
  return dgram.length >= 2 && (dgram[1] === TYPE_VIDEO_CHUNK || dgram[1] === TYPE_PARITY_CHUNK);
}

// The worker muxer's counters as merged into stats by the worker shell.
export type PresentationMuxStats = Fmp4MuxerStats & {
  armed: boolean;
  // The AAC transcoder's state (iOS path), null when this presentation isn't on
  // the AAC path at all. `detail` carries the runtime's own words when it
  // refuses ('unsupported') or dies ('error') — which is how an iPhone tells us
  // whether AAC encode is available there.
  audioTranscode?: 'idle' | 'active' | 'unsupported' | 'error' | null;
  audioTranscodeDetail?: string | null;
};

export interface ViewerStats extends ReassemblerStats {
  decodedFrames: number;
  decoderQueueDepth: number;
  decoderFps: number;
  configsApplied: number;
  framesDiscardedAwaitingKey: number;
  lastDecodeLatencyMs: number;
  isHardwareAccelerated: boolean | null;
  // Dimensions of the newest decoded frame — the stream as actually decoded
  // (trust the VideoFrame in hand, not metadata). Mid-stream ladder changes
  // update on the next decoded frame. Null before the first.
  frameWidth: number | null;
  frameHeight: number | null;
  // Keyframe-stream + reorder observability.
  keyframeStreamsReceived: number;
  reorderGapResyncs: number;
  // Frames skipped within the GOP's loss budget rather than forfeiting the rest
  // of the GOP. Its ratio against reorderGapResyncs is the allowance's whole
  // story — skips are GOPs saved, resyncs are GOPs lost.
  framesSkippedWithinAllowance: number;
  // The live delta-gap grace, which tracks measured arrival jitter. Reported
  // because it is the only way to tell a resync that was a real loss from one
  // the grace was simply too tight to absorb.
  deltaGapGraceMs: number;
  reorderKeyframeWaitDrops: number;
  reorderBuffered: number;
  // Funnel + stall indicators: received → decoded → rendered.
  // receivedFps counts complete frames arriving (reassembled datagram frames
  // + keyframe streams); renderedFps comes from the RenderSink and is null on
  // the main-thread path (the screen draws there, not the pipeline).
  receivedFps: number;
  renderedFps: number | null;
  // Which sink paints: 'webgl' | '2d' on the worker path, null on the
  // main-thread path. Note renderedFps is rAF-coalesced — ≈min(decoded fps,
  // display Hz); below decoded fps under load is healthy.
  renderer: RenderSinkKind | null;
  // Where things actually run — ground truth, not intent, so a
  // silently-degraded fallback is visible in the overlay / diagnostics.
  // pipelineContext: is this pipeline in the viewer worker or the main-thread
  // fallback? transport: are the read loops in the nested transport worker or
  // in-process next to decode?
  pipelineContext: 'worker' | 'main-thread';
  transport: ViewerTransportKind | null;
  // Time since the last complete frame arrived (stall detector) and since
  // the last keyframe (recovery bound: should hover at or under the GOP).
  timeSinceLastFrameMs: number | null;
  lastKeyframeAgeMs: number | null;
  // Time since ANY inbound datagram/stream byte — media, audio, or the count
  // keepalive. This is the one that separates "the broadcaster stepped away"
  // (climbs to ~5 s, resets) from "the session is dead" (climbs without
  // bound).
  timeSinceLastInboundMs: number | null;
  // How far the newest decoded frame lags behind this session's best
  // capture→decode delta (windowed min — clock offset cancels). ~0 = at live
  // edge; growth = decoder backlog / reorder holds / queue growth. Null before
  // the first decoded frame, or when implausible (> MAX_PLAUSIBLE_LATENCY_MS).
  // Relative only — absolute capture→render latency is capToRenderMs.
  liveEdgeDriftMs: number | null;
  // Absolute capture→render latency via the relay clock as the common reference
  // (broadcaster ClockMapping + this leg's TimeSync offset). Error ≈ sum of
  // both legs' best-sample rtt/2 asymmetries; a negative raw value (asymmetry
  // pathology) is clamped to 0. Null until both clock legs have synced, and
  // when implausible (> MAX_PLAUSIBLE_LATENCY_MS, a timestamp fault). The
  // render paint follows the measurement point by at most one display interval.
  capToRenderMs: number | null;
  // Self-owned relay↔viewer RTT from the TimeSync exchange — works where
  // WebTransport.getStats() doesn't (no browser ships it).
  timeSyncRttMs: number | null;
  // The active playout offset — 0 = live-edge (default), >0 = adaptive
  // pacing. Ground truth from the context the pipeline runs in, so a toggle
  // that failed to cross the worker boundary is visible.
  playoutOffsetMs: number;
  // The effective playout mode ('off' | 'adaptive') and where presentation
  // happens — paced on rAF, paced on the timer fallback, or immediate
  // (live-edge). Null presentation = main-thread path (the screen draws
  // there, not the pipeline).
  playoutMode: PlayoutMode;
  presentation: 'paced-raf' | 'paced-timer' | 'immediate' | null;
  // Experimental frame interpolation — 'on'/'off' when available
  // (WebGL2 sink + adaptive mode), null when this pipeline can't offer it
  // (main-thread path, non-WebGL2 sink, or playout not adaptive). The menu
  // shows the toggle only when non-null.
  interpolation: 'on' | 'off' | null;
  // Jitter, per stats window. Render cadence = how much the paint intervals
  // deviate from the frames' capture intervals (σ + p95 of |err|; ≡0 for
  // perfect pacing at any fps) — worker path only, null on the main-thread path
  // like renderedFps. Arrival jitter = windowed p95 − min of the reorder
  // buffer's arrival delta. Decode jitter = σ of per-frame decode time. These
  // are the numbers adaptive pacing must move.
  renderCadenceStdDevMs: number | null;
  renderCadenceP95Ms: number | null;
  arrivalJitterMs: number | null;
  decodeJitterMs: number | null;
  // Connection health for this leg (relay→viewer); null when the browser
  // doesn't implement WebTransport.getStats().
  connection: TransportConnectionStats | null;
  // Cumulative video bytes this pipeline received itself — datagram payloads
  // plus whole keyframe StreamFrame messages, mirroring the broadcaster's
  // bytesSent. The overlay's "Video bitrate (recv)" is derived from this
  // counter because WebTransport.getStats() ships in no browser.
  // Undercounts wire truth: no QUIC/UDP overhead, lost datagrams invisible.
  videoBytesReceived: number;
  // How deltas actually arrive. 'datagrams' is the default mode; 'reliable'
  // means carrier streams are observed; 'reliable-requested' means reliable
  // was requested but no carrier has appeared (old relay, or none rotated in
  // yet), so buffering is resilient while delivery stays datagrams; 'dvr'
  // means the relay confirmed it is serving from a ring.
  deliveryMode: 'datagrams' | 'reliable' | 'reliable-requested' | 'dvr';
  // The buffer the relay accepted, from the join-time ack. 0 when it is not
  // serving from a ring, or against a relay too old to say.
  dvrBufferMs: number;
  // The live "N watching" number the relay fans out (~1 s cadence; the
  // fleet-global total in cluster mode). Null until the first push — usually
  // the join-prime — lands.
  viewerCount: number | null;
  // Carrier tallies from the transport (null before connect / where the
  // transport can't report them).
  carrierStreams: number | null;
  carrierRecords: number | null;
  // Carriers ending in a reset — the relay shedding a stalled/superseded GOP
  // tail; each costs at most one resync at the next keyframe.
  carrierStreamsAborted: number | null;
  // How deep this browser's incoming datagram queue is, and whether it took
  // the depth we asked for. Forwarded verbatim from the transport, because a
  // shallow queue evicting the head of each frame's burst is the difference
  // between parity repairing a loss and parity being structurally unable to.
  // Null where the transport does not report one (fakes, and anything not
  // holding a real session).
  datagramBuffer: DatagramBufferStats | null;
  // Striped delivery — requested vs active. stripeActive is the leg count
  // actually carrying deltas (0 = unstriped); stripeNeeded is the
  // controller's current ceil(p99/6), so active < needed is the caps-pressure
  // / dial-failure signature. The detector fields are the burst-shape
  // detector's inputs: large-frame chunk loss against small-frame
  // cleanliness.
  stripeMode: StripeMode;
  stripeCapable: boolean;
  stripeActive: number;
  stripeNeeded: number;
  stripeLargeLossPct: number | null;
  stripeSmallLossPct: number | null;
  stripeLargeChunks: number;
  // The small-frame half of that evidence, and the size the two halves were
  // split at: without them "the small bucket is empty" and "the small bucket
  // is clean" read identically. splitAtChunks above STRIPE_LARGE_FRAME_CHUNKS
  // means the fixed line could not fill the bucket and the stream's own
  // median was used.
  stripeSmallChunks: number;
  stripeSplitAtChunks: number;
  // Striping is always on in live-edge mode, so the question is "is it
  // earning its connection cost". This is the burst signature as an
  // observation, not a gate.
  stripeShapeDetected: boolean;
  stripeLegDials: number;
  stripeLegDeaths: number;
  // R87 (docs/91): striped deep-buffer delivery. stripeDvrCapable is the
  // relay's CAP_STRIPED_DVR, which is what enables the Striping setting for
  // Most stable. The rest is set only on a deep-buffer session and absent
  // everywhere else:
  //   dvrStripeWidth           connections actually carrying GOPs, the
  //                            primary included (1 = unstriped)
  //   connectionBytesReceived  cumulative video bytes per connection: the
  //                            primary first, then legs 1 … width−1 by index.
  //                            An index is a slot, not a session: a leg that
  //                            replaces another at the same index in a width
  //                            transition keeps adding to the same count, and
  //                            slots beyond the current width are left out
  //                            (kept, and resumed if the width grows back)
  //   dvrStripePhase           the Auto policy's state (docs/91 D10): held
  //                            means a step did not help and was undone, and
  //                            the policy is cooling down before it retries
  //                            the next width (stepping again)
  //   dvrDuplicateFrames       frames served twice (StripeState expiry, a
  //                            width transition), dropped by frameId
  //   dvrLateFramesDropped     frames of a GOP that arrived after its
  //                            deadline had been skipped
  stripeDvrCapable?: boolean;
  dvrStripeWidth?: number;
  connectionBytesReceived?: number[];
  dvrStripePhase?: DvrStripePhase;
  dvrDuplicateFrames?: number;
  dvrLateFramesDropped?: number;
  //   dvrLiveRateBps           the stream's own video rate, bits/s: complete
  //                            frames' bytes over media time, keyframe to
  //                            keyframe (no audio, no parity); absent until
  //                            measurable
  //   dvrGoodputBps            complete-frame video goodput over the last 2 s,
  //                            bits/s, every connection, duplicates once;
  //                            absent before the first frame
  dvrLiveRateBps?: number;
  dvrGoodputBps?: number;
  //   dvrIdle                  the policy's last window held no video bytes
  //                            on any connection: a broadcaster pause. False
  //                            whenever bytes arrived, including starvation
  //                            (bytes but no complete frame, dvrGoodputBps 0)
  dvrIdle?: boolean;
  // The audio lane, as observed by this pipeline. It leaves 'absent' on the
  // first AudioConfig/packet, which is what gates every piece of viewer audio
  // UI. 'unsupported' means audio arrived but this scope has no AudioDecoder;
  // 'error' means the lane died (video plays on).
  audioState: 'absent' | 'active' | 'unsupported' | 'error';
  audioPacketsReceived: number;
  audioPacketsDecoded: number;
  audioBytesReceived: number;
  audioCodec: string | null;
  audioSampleRate: number | null;
  audioChannels: number | null;
  // A/V skew at the last presented frame — positive = video ahead of audio (the
  // forgiving direction, and the expected sign in live-edge mode). Null when
  // there is no audio clock. Target: median |skew| ≤ 60 ms, p95 ≤ 120 ms.
  avSkewMs: number | null;
  // How fast the audio timeline advanced against the wall clock over the last
  // ~1 s: 1 = playing normally, 0 = frozen, null until measurable. A skew read
  // while this is below 1 is starvation debt still being accrued (it grows at
  // (1 − ratio) per second and collapses when audio recovers), not a stable
  // lip-sync offset. Read the two together, or neither means much.
  avPlayheadAdvance: number | null;
  // Which clock is in charge. Video always is: 'video' means audio is aligned
  // to the video presentation schedule as intended, 'free' means audio is
  // playing without one (no video baseline yet, or it rebuilt depth after an
  // underrun) and is holding sync on the drift trim alone. Ground truth, so a
  // degraded alignment is visible rather than inferred.
  avMaster: 'video' | 'free' | null;
  // The video presentation schedule as an epoch base — a frame with
  // broadcaster timestamp T is presented at T/1000 + (base − timeOrigin) in
  // the reader's context. The audio sink aligns playback start to it; null
  // until the arrival baseline exists.
  videoScheduleBaseEpochMs: number | null;
  // The pipeline itself never sets these three: presentationMux is merged in by
  // the viewer *worker shell* when the mux fork was requested (gated devices
  // only); featureGates and presentationSurface are attached on the main thread
  // by the viewer screen before stats reach the overlay / Copy diagnostics.
  presentationMux?: PresentationMuxStats;
  featureGates?: FeatureGate[];
  presentationSurface?: PresentationSurfaceStats;
  // Was the tab in the background, and for how long?
  //
  // A hidden tab stops firing rAF, so renderedFps falls to 0 while decode
  // carries on perfectly — a difference that is not visible in any other
  // number. `documentHiddenMs` is CUMULATIVE so a reader can take a delta
  // between two samples and get the hidden share of the interval that produced
  // a rate; "hidden right now" alone cannot answer that, because a sample is an
  // instant and every rate here is measured over a window.
  //
  // Attached on the main thread (the pipeline runs in a worker, where
  // `document` does not exist), like featureGates and presentationSurface.
  documentHidden?: boolean;
  documentHiddenMs?: number;

  // The playback preset the viewer chose ('lowest' | 'balanced' | 'smoother'
  // | 'stable'), or 'custom' when the settings match none. A choice, not an
  // observation — `deliveryMode` and `playoutMode` above say what actually
  // engaged. Attached on the main thread by the viewer connection, which is
  // where the settings live.
  playbackPreset?: string;

  // The audio jitter-buffer's own counters. Like
  // featureGates/presentationSurface the pipeline never sets these — the
  // AudioSink lives on the main thread, so the viewer connection merges them in
  // from AudioSink.getStats() before stats reach the overlay / Copy diagnostics
  // (which the worker-assembled stats otherwise omit). Absent when there is no
  // sink: a video-only stream, or before audio starts.
  audioBuffer?: {
    bufferedMs: number;
    targetMs: number;
    alignmentHoldMs: number | null;
    underruns: number;
    gapsConcealed: number;
    // Holes skipped inside the lead budget rather than filled with silence.
    // Concealments climbing while these stay flat is normal loss; overflow
    // drops climbing *with* concealments means shedding and concealment are
    // undoing each other.
    gapsSkipped: number;
    lateDrops: number;
    overflowDrops: number;
    // Re-anchors: timeline restarts + stall recoveries. A climbing count with
    // audio present means the sink keeps stalling.
    resets: number;
    // What the output device adds between a sample being written and heard.
    // Read it whenever audio "feels late" and avSkewMs reads clean: the
    // alignment and the skew metric both correct for it, so a large value is
    // normal — but it is also the size of the error if either correction
    // ever regresses.
    outputLatencyMs: number | null;
    // The rate the AudioContext actually runs at — not necessarily the one
    // requested. The worklet resamples to it; a value differing from the
    // stream's rate is normal on macOS, and is the first thing to check if
    // audio sounds slow.
    contextSampleRate: number | null;
  } | null;
}

export interface ViewerCallbacks {
  onDecodedFrame: (decoded: DecodedFrame) => void;
  onConfig: (config: DecoderConfigMessage) => void;
  onStats: (stats: ViewerStats) => void;
  onError: (err: Error) => void;
  onEnded: () => void;
  // Decoded planar PCM, headed for the main-thread AudioWorklet sink. On the
  // worker path the host transfers it across; on the main-thread path it goes
  // straight to the sink. Absent callback = the consumer doesn't do audio, and
  // the lane is never built.
  onAudioChunk?: (chunk: DecodedAudioChunk) => void;
  // Broadcaster restart / resync: the sink must flush and re-anchor, or every
  // packet on the new timeline is late forever.
  onAudioReset?: () => void;
  // The encoded-frame fork, fired for every frame the reorder buffer releases —
  // the same in-order, freeze-on-gap-applied stream the decoder eats, upstream
  // of decode. The worker shell muxes it to fMP4 for iPhone native fullscreen.
  // Absent = zero per-frame work.
  onReleasedFrame?: (frame: ReleasedFrame) => void;
  // This session's telemetry identity, straight off wire 0x0D. Absent
  // callback = this consumer does not do telemetry.
  onTelemetryHello?: (hello: TelemetryHelloMessage) => void;
  onTelemetryEndpoint?: (url: string) => void;
  // R74: 0x18 / 0x19, passed straight through to the main thread.
  onLocalRelay?: (ev: LocalRelayEvent) => void;
  // R100 (docs/103 D3): the relay's identity, passed straight through.
  onRelayIdentity?: (identity: RelayIdentityMessage) => void;
  // The encoded-AUDIO fork for the same muxer. Forked at the demux point, not
  // at a playout gate — the muxed timeline is built from broadcaster
  // timestamps, so arrival order is all this needs, and audio landing ahead of
  // the paced video release is the audio SourceBuffer's cushion rather than a
  // skew. Absent = zero per-packet work.
  onAudioMux?: (ev: AudioTapEvent) => void;
}

export class ViewerPipeline {
  private serverUrl: string;
  private connectOpts: ConnectOptions;
  private cb: ViewerCallbacks;
  // When set (worker/OffscreenCanvas path), decoded frames are drawn
  // straight to the sink and closed there — never handed to onDecodedFrame,
  // so a VideoFrame never crosses the worker boundary. Null on the main-thread
  // path, where onDecodedFrame draws and the caller closes the frame.
  private renderSink: RenderSink | null;
  // True once the render sink is sampling A/V skew at presentation for us.
  // While false — the main-thread fallback, or a sink without the hook —
  // handleDecoded samples at decode, where present ≈ decode because there is no
  // paced hold.
  private presentationSampled = false;

  // Connection + read loops live behind the transport seam: local
  // (in-process) by default, or proxied to a dedicated transport worker.
  private transport: ViewerTransport | null = null;
  private transportFactory: ViewerTransportFactory;
  private decoder: Decoder | null = null;
  private reassembler: Reassembler | null = null;
  // Merges reliable stream keyframes with lossy datagram deltas by frameId and
  // owns the freeze-on-gap / drop-to-keyframe ordering policy.
  private reorder: ReorderBuffer | null = null;
  private reorderTimer: number | null = null;
  private stopping = false;

  // Decoder ops chain so configure completes before any decode and decodes
  // stay in arrival order — same discipline as the loopback pipeline.
  private decoderChain: Promise<void> = Promise.resolve();
  // Bumped when the decoder is replaced, so failures from the old one and its
  // abandoned op chain are ignored.
  private decoderGeneration = 0;
  // WebCodecs requires the first chunk after configure() to be a keyframe;
  // set on every (re)configure, cleared by the first keyframe. This is the
  // decoder-level guard; cross-frame ordering lives in the reorder buffer.
  private waitingForKeyframe = true;
  // Dedup key of the last applied config: the broadcaster embeds the config in
  // every keyframe stream, so we reconfigure only when it actually changes.
  private lastConfigKey: string | null = null;
  private keyframeStreamsReceived = 0;

  private decodedFrames = 0;
  private decodedSinceStats = 0;
  private configsApplied = 0;
  private framesDiscardedAwaitingKey = 0;
  private lastDecodeLatencyMs = 0;
  private lastFrameWidth: number | null = null;
  private lastFrameHeight: number | null = null;
  private lastStatsAt = 0;
  private statsTimer: number | null = null;
  // Funnel + stall tracking.
  private lastReceivedTotal = 0;
  private lastRenderedTotal = 0;
  private lastFrameReceivedAt: number | null = null;
  private lastKeyframeReceivedAt: number | null = null;
  // Keyframe watchdog state: the deltas since the last keyframe, and when the
  // current unbroken run of them began (a pause longer than
  // FRAMES_FLOWING_WINDOW_MS starts a new run).
  private deltasSinceKeyframe = 0;
  private deltasFlowingSince = 0;
  // Last inbound byte of ANY kind from the relay — media, audio, decoder
  // config, the count keepalive, a carrier record. Null until the first
  // one arrives, so a viewer that joins an away broadcast and waits for its
  // first keepalive is never torn down by the dead-session watchdog.
  private lastInboundAt: number | null = null;
  // Media-stall watchdog state. lastMediaAt is the last video frame OR audio
  // packet — see MEDIA_STALL_MS for why audio has to be in there — and
  // mappingsSinceMedia is the broadcaster's proof that it is still publishing
  // into a path delivering us nothing. audioEverActive gates the whole check:
  // without an audio lane there is no non-damage-driven medium to compare
  // against, and a static screen is indistinguishable from a wedge.
  private lastMediaAt: number | null = null;
  private mappingsSinceMedia = 0;
  private audioEverActive = false;
  // Undeliverable-notice state (UNDELIVERABLE_CONFIRM_MS). lastKeyframeId is
  // the most recently RECEIVED keyframe, not the serial maximum (a broadcaster
  // restart numbers frames from 0 again), and lastKeyframeIdAt when it came.
  // The armed triple is the first unconfirmed notice: when it came, the
  // keyframe it named and the start of the stall it reported.
  private lastKeyframeId: number | null = null;
  private lastKeyframeIdAt = 0;
  private undeliverableArmedAt: number | null = null;
  private undeliverableArmedId = 0;
  private undeliverableArmedStallStart = 0;
  // What the relay says it is serving, from the join-time DeliveryAck.
  // Null until it arrives (or forever, against a relay that predates it).
  private servedDelivery: DeliveryServedMode | null = null;
  private servedBufferMs = 0;
  private videoBytesReceived = 0;
  // The codec of the last applied config — for a clear "can't decode" message.
  private lastCodec: string | null = null;
  private pendingConfig: DecoderConfigMessage | null = null;
  private preferSoftware = false;
  private lastConfigMessage: DecoderConfigMessage | null = null;
  private pendingDecodes = 0;
  // Detected, not configured: `window` exists only on the main thread, so
  // this is ground truth about where the pipeline actually runs.
  private pipelineContext: 'worker' | 'main-thread' =
    typeof window === 'undefined' ? 'worker' : 'main-thread';
  // Drift over the session-best capture→decode delta, observed at
  // decoder output (the paint that follows is ≤ one display interval later —
  // a constant the windowed-min baseline cancels).
  private liveEdge = new LiveEdgeTracker();
  // The broadcaster's timestamp→relay-clock mapping (last one wins;
  // invalidated by a broadcaster restart) and the newest absolute latency.
  private broadcastClockOffsetUs: bigint | null = null;
  private lastCapToRenderMs: number | null = null;
  // The relay's latest "N watching" push (last one wins).
  private viewerCount: number | null = null;
  // The stripe controller and its transport truth. The controller decides a
  // target at the stats cadence; the transport owns every transition. Chunk
  // striping applies to datagram delivery only — reliable/DVR ride
  // retransmitting carriers — so the capability is gated on the requested mode
  // at the one place both are known (onRelayCapabilities). Deep-buffer
  // sessions stripe whole GOPs under the policy below instead.
  private stripe = new StripeController();
  private stripeCapable = false;
  private stripeActive = 0;
  private lastStripeRequested = 0;
  // Striped deep-buffer delivery (docs/91). `deep` is fixed at start: the
  // ring is negotiated at subscribe time. The policy replaces the live
  // controller on such a session; `dvrStriped` latches the first time legs are
  // asked for, from which point GOPs may arrive out of order (D9) — including
  // after an unstripe, while the last legs' GOPs drain.
  private deep = false;
  private capFlags = 0;
  private dvrPolicy = new DvrStripePolicy();
  private dvrMeter = new DvrGoodputMeter();
  private dvrStriped = false;
  private dvrStripeWidth = 1;
  private connectionBytes: number[] = [0];
  // Leg-dial failures already answered with a retry, and when the next retry
  // is due (null: none pending).
  private dvrDialFailuresSeen = 0;
  private dvrRetryAt: number | null = null;
  private dvrRequestedAt = 0;
  private dvrKeyframeBytesSeen = 0;
  // The audio lane. Built lazily on the first audio message —
  // a video-only stream never constructs it, so nothing about this pipeline
  // changes for broadcasts without audio.
  private audioLane: AudioDecodeLane | null = null;
  private audioState: ViewerStats['audioState'] = 'absent';
  // The last audio config the stream declared (wire 0x08), independent of
  // whether a decoder was ever built from it — see the stats assembly.
  private lastAudioConfig: AudioConfigMessage | null = null;
  // The lane's last counters, retained across its death. Without this, an
  // audio error reports "State: Error, decoded 0, format —", which reads as
  // "audio never worked" instead of "audio worked, then died" — the opposite
  // diagnosis.
  private lastAudioStats: ReturnType<AudioDecodeLane['getStats']> | null = null;
  // Per-stats-window decode latencies (σ published as decodeJitterMs).
  private decodeLatencies: number[] = [];

  private broadcastId: string;

  constructor(
    serverUrl: string,
    broadcastId: string,
    connectOpts: ConnectOptions,
    callbacks: ViewerCallbacks,
    renderSink: RenderSink | null = null,
    transportFactory: ViewerTransportFactory = (url, opts) => new LocalViewerTransport(url, opts),
  ) {
    this.serverUrl = serverUrl;
    this.broadcastId = broadcastId;
    this.connectOpts = connectOpts;
    this.cb = callbacks;
    this.renderSink = renderSink;
    this.transportFactory = transportFactory;
  }

  async start(): Promise<void> {
    // A/V skew is sampled where the frame is actually presented, not where it
    // is decoded: the paced sink holds a frame for the playout offset, so a
    // decode-time sample reads the audio buffering depth as skew. The sink
    // calls back at each real presentation with its own clock, which is the
    // instant the audio playhead must be compared to.
    if (this.renderSink?.setPresentationObserver) {
      this.renderSink.setPresentationObserver((timestampUs, atMs) =>
        observeVideoPresented(timestampUs, atMs),
      );
      this.presentationSampled = true;
    }

    // Pipeline stages exist before the transport connects: the relay primes a
    // joining viewer with the cached keyframe immediately, and that must land
    // in the reorder buffer, not race the setup.
    this.decoder = this.newDecoder();

    this.deep = this.connectOpts.deliveryMode === 'reliable' && getDeepBuffer();

    this.reorder = new ReorderBuffer(
      (frame) => this.decodeReleased(frame),
      () => performance.now(),
      {
        // Broadcaster restart: timestamps move to a new timeline, so the
        // drift baseline must rebuild against it.
        onRestart: () => this.handleBroadcasterRestart(),
        isDeltaFrame: (frameId) => this.reassembler?.sawDelta(frameId) ?? false,
        gopsOutOfOrder: () => this.dvrStriped,
      },
    );

    this.reassembler = new Reassembler({
      // A datagram-borne config (legacy path) still applies; keyframes now
      // carry their own config on the stream.
      onConfig: (config) => this.maybeApplyConfig(config),
      // The broadcaster's clock mapping — relayed live and replayed to
      // late joiners by the relay's cache.
      onClockMapping: (offsetUs) => {
        this.broadcastClockOffsetUs = offsetUs;
        this.mappingsSinceMedia++;
      },
      // The relay's live viewer count (join-primed, then ~1 s cadence).
      onSubscriberCount: (count) => {
        this.viewerCount = count;
      },
      // The audio lane's demux points. Both are no-ops without an
      // onAudioChunk consumer, so a viewer that can't play audio never builds
      // a decoder.
      onAudioConfig: (config) => {
        this.lastAudioConfig = config;
        // The mux fork is independent of the decode lane — an iPhone
        // whose WebCodecs can't decode Opus can still hand it to the native
        // player, and a lane that dies must not take the muxed track with it.
        this.cb.onAudioMux?.({
          kind: 'config',
          config: {
            codec: config.codec,
            sampleRate: config.sampleRate,
            channels: config.channels,
          },
        });
        const lane = this.ensureAudioLane();
        lane?.configure(config);
      },
      // Per-frame arrival truth for the stripe detector.
      onFrameAccounting: (expected, arrived) => this.stripe.observeFrame(expected, arrived),
      framesOutOfOrder: () => this.dvrStriped,
      onAudioFrame: (packet) => {
        // The media-stall watchdog's reference medium: audio is continuous
        // where video is damage-driven (see MEDIA_STALL_MS).
        this.audioEverActive = true;
        this.noteMediaArrived();
        this.cb.onAudioMux?.({
          kind: 'packet',
          packet: { timestampUs: packet.timestampUs, data: packet.payload },
        });
        const lane = this.ensureAudioLane();
        lane?.push(packet);
      },
      // Reassembled datagram frames feed the reorder buffer. Keyframes only
      // arrive over streams in practice, but routing a keyframe-flagged
      // datagram here too keeps the viewer robust to any keyframe source.
      onFrame: (frame) => {
        if (!this.reorder) return;
        const now = performance.now();
        if (!frame.keyframe) this.noteDelta(now);
        this.lastFrameReceivedAt = now;
        this.noteMediaArrived();
        if (this.deep) {
          this.dvrMeter.observeFrame(frame.frameId, frame.timestampUs, frame.data.byteLength, frame.keyframe);
        }
        if (frame.keyframe) {
          this.lastKeyframeReceivedAt = now;
          this.deltasSinceKeyframe = 0;
          this.noteKeyframeId(frame.frameId);
          this.reorder.pushKeyframe({
            frameId: frame.frameId,
            timestampUs: frame.timestampUs,
            config: null,
            data: frame.data,
          });
        } else {
          this.reorder.pushDelta({
            frameId: frame.frameId,
            timestampUs: frame.timestampUs,
            data: frame.data,
          });
        }
      },
    });

    const url = new URL(`/subscribe/${this.broadcastId}`, this.serverUrl);
    // Reliable delivery is negotiated at subscribe time via the query param —
    // the WebTransport JS API can't set headers.
    if (this.connectOpts.deliveryMode === 'reliable') {
      url.searchParams.set('delivery', 'reliable');
      // Ask for a ring ONLY on the Deep buffer step. Sending it for plain
      // Resilient mode would have the relay serve that viewer from a cursor
      // with a 3 s staleness bound while it actually holds ~0.5 s — the two
      // ends disagreeing about how far behind the viewer is. A relay that
      // does not know the parameter ignores it and serves plain carriers,
      // which is the degradation we want.
      if (getDeepBuffer()) url.searchParams.set('buffer', String(getDvrBufferMs()));
    }
    // Only an explicit opt-DOWN travels: omitting the parameter is what lets
    // the fleet default apply.
    if (this.connectOpts.parityLevel != null) {
      url.searchParams.set('parity', String(this.connectOpts.parityLevel));
    }
    // The session-group token, minted per attempt and sent on EVERY primary
    // dial — striping engages after connect, so the primary must already be
    // owned when it does, and the relay rejects leg dials without it. Legs
    // inherit it: dialLeg copies this URL, params included. A relay without
    // striping ignores the unknown parameter.
    url.searchParams.set('owner', mintStripeOwnerToken());
    // R59 (docs/61 D1, D4): who this viewer is, for the relay's usage
    // metrics, and whether it is reconnecting rather than arriving. Legs copy
    // the URL; the relay never counts a leg, so the copies are harmless.
    appendClientIdentity(url);
    if (this.connectOpts.rejoin) url.searchParams.set('rejoin', '1');
    // R74: this client follows a PoP offer (docs/76 item 43.7).
    if (this.connectOpts.followOffers) url.searchParams.set('lr', '1');
    const transport = this.transportFactory(url.toString(), this.connectOpts);
    this.transport = transport;
    try {
      await transport.connect({
        onDatagram: (dgram, conn) => {
          if (this.stopping) return;
          // Liveness first, and for every datagram kind: the count keepalive
          // is the only thing an away broadcaster's viewer receives, and it is
          // what makes total silence mean "dead session" (SESSION_STALL_MS).
          this.lastInboundAt = performance.now();
          // The relay's join-time statement of what we are ACTUALLY being
          // served. Consumed here, before the reassembler ever sees it — it is
          // a pipeline fact, not media.
          if (this.handleDeliveryAck(dgram)) return;
          // The relay's "video I cannot deliver" — a pipeline fact, not media.
          if (this.handleVideoUndeliverable(dgram)) return;
          // Audio rides the same datagram path but is not video; keep it out
          // of "Video bitrate (recv)".
          if (!isAudioDatagram(dgram)) {
            this.videoBytesReceived += dgram.byteLength;
            this.addConnectionBytes(conn, dgram.byteLength);
          }
          if (this.deep && isVideoMediaDatagram(dgram)) this.dvrMeter.observeBytes(dgram.byteLength);
          this.reassembler?.push(dgram);
        },
        onKeyframe: (kf, conn) => this.handleKeyframeStream(kf, conn),
        // Pass the session's telemetry identity straight through. The pipeline
        // neither collects nor sends — it is the wrong context for both (it may
        // be inside two nested workers), and keeping the token off ViewerStats
        // keeps it out of Copy diagnostics.
        onTelemetryHello: (hello) => this.cb.onTelemetryHello?.(hello),
        onTelemetryEndpoint: (url) => this.cb.onTelemetryEndpoint?.(url),
        onLocalRelay: (ev) => this.cb.onLocalRelay?.(ev),
        onRelayIdentity: (identity) => this.cb.onRelayIdentity?.(identity),
        // The striping gate. A relay without striping never sends the bit, so
        // a viewer against it never dials a leg — and a reliable viewer never
        // stripes live-edge chunks (nothing to win there). A deep-buffer
        // session stripes GOPs instead, on its own bit (decideDvrStripe).
        onRelayCapabilities: (caps) => {
          this.capFlags = caps.flags;
          this.stripeCapable = (caps.flags & CAP_STRIPED_DELIVERY) !== 0;
          this.stripe.noteCapable(
            this.stripeCapable && this.connectOpts.deliveryMode !== 'reliable',
          );
        },
        onStripeChange: (active) => {
          this.stripeActive = active;
          if (this.deep) {
            this.dvrStripeWidth = active + 1;
            this.dvrPolicy.noteActive(this.dvrStripeWidth);
          } else {
            this.stripe.noteActive(active);
          }
        },
        onClosed: (info) => this.handleClosed(info),
      });
    } catch (e) {
      // Release what start() acquired: a never-connected failure is surfaced
      // to the caller (ViewerSession treats it as fatal), not via onError.
      const decoder = this.decoder;
      this.decoder = null;
      this.reassembler = null;
      this.reorder = null;
      this.transport = null;
      this.audioLane?.stop();
      this.audioLane = null;
      transport.close();
      if (decoder) void decoder.close();
      throw e;
    }
    // The session can end inside connect() (accepted, then closed); stop()
    // has already run and nothing would clear timers armed now.
    if (this.stopping) return;

    this.lastStatsAt = performance.now();
    // Bare setInterval (not window.*) so the pipeline runs unchanged inside a
    // Web Worker, where `window` is undefined.
    this.statsTimer = setInterval(() => this.publishStats(), 500) as unknown as number;
    this.reorderTimer = setInterval(() => this.reorderTick(), REORDER_TICK_MS) as unknown as number;
  }

  // Builds the audio lane on first use. Returns null when this viewer
  // has no audio consumer (main-thread paths that don't render audio) or the
  // scope lacks AudioDecoder — both annotate and keep video untouched.
  private ensureAudioLane(): AudioDecodeLane | null {
    if (this.audioLane) return this.audioLane;
    // A failed lane stays failed: a rebuilt one would never be configured
    // (the unchanged AudioConfig is deduplicated) yet would read as active.
    if (this.stopping || !this.cb.onAudioChunk || this.audioState === 'error') return null;
    if (!audioDecodeSupported()) {
      this.audioState = 'unsupported';
      return null;
    }
    this.audioLane = new AudioDecodeLane({
      onChunk: (chunk) => this.cb.onAudioChunk?.(chunk),
      onError: (err) => {
        log.warn('Audio decode lane failed; the stream plays video-only:', err);
        this.audioState = 'error';
        // Fold the counters before dropping the lane, or the overlay reports
        // a lane that died as one that never ran.
        this.lastAudioStats = this.audioLane?.getStats() ?? this.lastAudioStats;
        this.audioLane = null;
      },
    });
    this.audioState = 'active';
    return this.audioLane;
  }

  // Consumes a DeliveryAck and returns whether the datagram was one. The relay
  // states the served mode once at join; a malformed one is dropped and simply
  // leaves the row unknown, because a diagnostics message must never be able to
  // break playback.
  private handleDeliveryAck(dgram: Uint8Array): boolean {
    if (dgram.length < 2 || dgram[1] !== TYPE_DELIVERY_ACK) return false;
    try {
      const ack = parseDeliveryAck(dgram);
      this.servedDelivery = ack.mode;
      this.servedBufferMs = ack.bufferMs;
      // The deep profile already applies before the ack; a denial walks it
      // back, because against a relay that cannot keep it filled it is pure
      // latency.
      setDvrGranted(ack.mode === 'dvr');
    } catch (e) {
      log.warn('malformed delivery ack; served mode stays unknown:', e);
    }
    return true;
  }

  // Consumes a VideoUndeliverable notice and returns whether the datagram was
  // one. See UNDELIVERABLE_CONFIRM_MS for the two guards. Reconnectable, not
  // terminal: a plain Error with no close code, like the watchdogs.
  private handleVideoUndeliverable(dgram: Uint8Array): boolean {
    if (dgram.length < 2 || dgram[1] !== TYPE_VIDEO_UNDELIVERABLE) return false;
    let notice;
    try {
      notice = parseVideoUndeliverable(dgram);
    } catch (e) {
      log.warn('malformed video-undeliverable notice; ignored:', e);
      return true;
    }
    const now = performance.now();
    // Guard 1: stale only if the held keyframe came within the stall.
    if (this.holdsKeyframe(notice.keyframeId) && now - this.lastKeyframeIdAt < notice.stalledMs) {
      return true;
    }
    const stallStart = now - notice.stalledMs;
    if (
      this.undeliverableArmedAt === null ||
      Math.abs(stallStart - this.undeliverableArmedStallStart) > UNDELIVERABLE_EPISODE_SLACK_MS
    ) {
      this.undeliverableArmedAt = now;
      this.undeliverableArmedId = notice.keyframeId;
      this.undeliverableArmedStallStart = stallStart;
      return true;
    }
    if (now - this.undeliverableArmedAt < UNDELIVERABLE_CONFIRM_MS) return true;
    this.fail(
      new Error(
        `relay reports video it cannot deliver (keyframe ${notice.keyframeId}, ` +
          `stalled ${notice.stalledMs}ms); reconnecting`,
      ),
    );
    return true;
  }

  // Whether the last keyframe received is at or after id (serially).
  private holdsKeyframe(id: number): boolean {
    return this.lastKeyframeId !== null && !frameIdAhead(id, this.lastKeyframeId);
  }

  private noteKeyframeId(id: number): void {
    this.lastKeyframeId = id;
    this.lastKeyframeIdAt = performance.now();
    if (this.undeliverableArmedAt !== null && this.holdsKeyframe(this.undeliverableArmedId)) {
      this.undeliverableArmedAt = null;
    }
  }

  // Per-connection video bytes, deep-buffer sessions only (docs/91 SG3).
  private addConnectionBytes(conn: number | undefined, bytes: number): void {
    if (!this.deep) return;
    const i = conn ?? 0;
    while (this.connectionBytes.length <= i) this.connectionBytes.push(0);
    this.connectionBytes[i] += bytes;
  }

  private handleKeyframeStream(kf: KeyframeStreamFrame, conn?: number): void {
    if (this.stopping || !this.reorder) return;
    // Keyframes bypass the datagram reassembler, so sync its late-delta
    // watermark here — this is what makes a broadcaster restart (frameIds
    // reset to 0) recover instead of dropping every new-session delta as
    // late.
    this.reassembler?.noteStreamKeyframe(kf.frameId);
    this.keyframeStreamsReceived++;
    this.videoBytesReceived += kf.streamBytes;
    this.addConnectionBytes(conn, kf.streamBytes);
    if (this.deep) this.dvrMeter.observeFrame(kf.frameId, kf.timestampUs, kf.data.byteLength, true);
    this.lastFrameReceivedAt = performance.now();
    this.lastKeyframeReceivedAt = this.lastFrameReceivedAt;
    this.deltasSinceKeyframe = 0;
    this.lastInboundAt = this.lastFrameReceivedAt;
    this.noteMediaArrived();
    // The undeliverable notice is the primary's own (docs/91 D5): a leg's
    // keyframe says nothing about whether the primary can still deliver, and
    // across connections keyframes arrive out of order anyway.
    if (!conn) this.noteKeyframeId(kf.frameId);
    this.reorder.pushKeyframe({
      frameId: kf.frameId,
      timestampUs: kf.timestampUs,
      config: kf.config,
      data: kf.data,
    });
  }

  // Called before lastFrameReceivedAt moves to this delta.
  private noteDelta(now: number): void {
    const last = this.lastFrameReceivedAt;
    if (this.deltasSinceKeyframe === 0 || last === null || now - last > FRAMES_FLOWING_WINDOW_MS) {
      this.deltasFlowingSince = now;
    }
    this.deltasSinceKeyframe++;
  }

  // Fails the pipeline when keyframes have stopped but frames keep coming, so
  // ViewerSession reconnects into a fresh session (and, against a relay that
  // already evicted us, this simply never fires). Plain Error, no close code:
  // reconnectable, not terminal.
  private checkKeyframeStall(): void {
    const lastKeyframe = this.lastKeyframeReceivedAt;
    const lastFrame = this.lastFrameReceivedAt;
    if (lastKeyframe === null || lastFrame === null) return;
    const now = performance.now();
    if (now - lastFrame > FRAMES_FLOWING_WINDOW_MS) return; // idle, not starved
    if (this.deltasSinceKeyframe < KEYFRAME_STALL_MIN_DELTAS) return; // may be one GOP
    if (now - this.deltasFlowingSince < KEYFRAME_STALL_MS) return;
    this.fail(
      new Error(
        `no keyframe for ${Math.round(now - lastKeyframe)}ms while frames are still arriving ` +
          '(stream path stalled); reconnecting',
      ),
    );
  }

  // Fails the pipeline when the session has gone completely silent — the case
  // the keyframe watchdog structurally cannot see, because its "frames still
  // arriving" guard is false precisely when everything has stopped. A live
  // session always carries at least the relay's count keepalive, so silence
  // this long means the session is dead however the browser is describing it.
  // Arms on the first inbound byte, never at connect: a viewer joining an away
  // broadcast has legitimately received nothing yet.
  private checkSessionStall(): void {
    const last = this.lastInboundAt;
    if (last === null) return;
    const silentMs = performance.now() - last;
    if (silentMs < SESSION_STALL_MS) return;
    this.fail(
      new Error(
        `no data from the relay for ${Math.round(silentMs)}ms (session appears dead); reconnecting`,
      ),
    );
  }

  // Any media arriving clears the media-stall watchdog: the mapping count only
  // means anything measured from the last thing we actually received.
  private noteMediaArrived(): void {
    this.lastMediaAt = performance.now();
    this.mappingsSinceMedia = 0;
  }

  // Fails the pipeline when both media have stopped while the broadcaster is
  // provably still publishing — the gap between the two watchdogs above, and
  // the whole failure in Deep buffer, where every medium rides the stream path.
  // See MEDIA_STALL_MS for why audio is required and what that leaves uncovered.
  private checkMediaStall(): void {
    if (!this.audioEverActive) return; // no continuous medium to compare against
    const lastMedia = this.lastMediaAt;
    if (lastMedia === null) return; // never armed before the first media
    if (this.mappingsSinceMedia < MAPPINGS_PROVING_LIVE) return;
    const stalledMs = performance.now() - lastMedia;
    if (stalledMs < MEDIA_STALL_MS) return;
    this.fail(
      new Error(
        `no video or audio for ${Math.round(stalledMs)}ms while the broadcaster is still ` +
          'publishing (media path stalled); reconnecting',
      ),
    );
  }

  private reorderTick(): void {
    if (this.stopping || !this.reorder) return;
    this.checkSessionStall();
    if (this.stopping) return; // the watchdog just tore the pipeline down
    this.checkKeyframeStall();
    if (this.stopping) return; // the watchdog just tore the pipeline down
    this.checkMediaStall();
    if (this.stopping) return; // the watchdog just tore the pipeline down
    // Decoder backpressure: if the decode queue is deep, stop feeding it and
    // resync at the next keyframe so the viewer catches up to live.
    const dec = this.decoder;
    if (dec && (dec.queueSize + this.pendingDecodes) > getMaxDecoderQueueSize()) {
      this.reorder.requestResync();
      // The resync jumps ahead; frames held for pacing are already superseded.
      this.renderSink?.flush?.();
    }
    this.reorder.tick();
  }

  // The transport reports the session end exactly once (the wt.closed vs
  // read-loop settle-order race lives inside the transport impl — see
  // LocalViewerTransport). Only the close code carries semantics: 4000 =
  // broadcast ended, which ViewerSession treats as terminal.
  private handleClosed(info: TransportClosedInfo): void {
    if (this.stopping) return;
    const err = new Error(info.message) as Error & { closeCode?: number };
    if (info.closeCode !== undefined) {
      err.closeCode = info.closeCode;
    }
    this.fail(err);
  }

  // Dedups: the broadcaster embeds the config in every keyframe stream, so we
  // reconfigure the decoder only when the codec/extradata actually change.
  private maybeApplyConfig(config: DecoderConfigMessage): void {
    const key = `${config.codec}:${Array.from(config.extradata).join(',')}`;
    if (key === this.lastConfigKey) return;
    this.lastConfigKey = key;
    this.applyConfig(config);
  }

  private applyConfig(config: DecoderConfigMessage): void {
    this.pendingConfig = config;
    this.lastConfigMessage = config;
    this.lastCodec = config.codec;
    this.waitingForKeyframe = true;
    this.cb.onConfig(config);
  }

  // Called by the reorder buffer in decode order. A keyframe may carry a config
  // (stream-embedded); apply it before decoding that keyframe.
  private decodeReleased(frame: ReleasedFrame): void {
    // The mux fork sees exactly what the decoder is about to see.
    this.cb.onReleasedFrame?.(frame);
    if (frame.config) this.maybeApplyConfig(frame.config);
    this.feedDecoder(frame.keyframe, frame.timestampUs, frame.data);
  }

  private feedDecoder(keyframe: boolean, timestampUs: bigint, data: Uint8Array): void {
    const dec = this.decoder;
    if (!dec || this.stopping) return;

    const totalQueueSize = this.pendingDecodes + dec.queueSize;
    if (totalQueueSize > getMaxDecoderQueueSize()) {
      if (this.reorder) this.reorder.requestResync();
      this.renderSink?.flush?.();
      // Deltas are discarded below until the next keyframe, which is what
      // recovers.
      this.waitingForKeyframe = true;
    }

    if (this.pendingConfig) {
      const config = this.pendingConfig;
      this.pendingConfig = null;

      // The config decides the H.264 format, never the frame: an AVCC length
      // prefix for a 256–511-byte NAL reads 00 00 01 xx, exactly like an
      // Annex-B start code. An avcC record starts with version 0x01; Annex-B
      // publishers send empty (or start-code) extradata.
      const isAvcc =
        config.codec.startsWith('avc1') && config.extradata.length > 0 && config.extradata[0] === 0x01;

      let codec = config.codec;
      let extradata = config.extradata;
      
      if (isAvcc && config.extradata.length >= 4) {
        extradata = normalizeAvccExtradata(config.extradata);
        const profile = extradata[1].toString(16).toUpperCase().padStart(2, '0');
        const compat = extradata[2].toString(16).toUpperCase().padStart(2, '0');
        const level = extradata[3].toString(16).toUpperCase().padStart(2, '0');
        const extracted = `avc1.${profile}${compat}${level}`;
        if (extracted.toLowerCase() !== codec.toLowerCase()) {
          log.info(
            `Codec mismatch detected: negotiated ${codec}, actual in extradata ${extracted}. Using actual.`,
          );
          codec = extracted;
        }
      }

      const decoderConfig: VideoDecoderConfig = {
        codec,
        ...(isAvcc ? { description: extradata.slice() } : {}),
        optimizeForLatency: true,
        ...(this.preferSoftware ? { hardwareAcceleration: 'prefer-software' } : {}),
      };

      const extradataHex = Array.from(extradata)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ');
      const frameStartHex = Array.from(data.subarray(0, Math.min(16, data.length)))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(' ');

      log.info(
        'Applying decoder config:',
        codec,
        `(${extradata.length}B extradata, format: ${isAvcc ? 'AVCC' : 'Annex-B/other'}${
          this.preferSoftware ? ', SW fallback' : ''
        })`,
      );
      log.info(`Extradata hex: ${extradataHex}`);
      log.info(`Frame start hex: ${frameStartHex}`);

      this.lastCodec = codec;
      this.configsApplied++;
      this.chainDecoderOp(() => dec.configure(decoderConfig));
    }

    if (this.waitingForKeyframe && !keyframe) {
      this.framesDiscardedAwaitingKey++;
      return;
    }
    if (keyframe) this.waitingForKeyframe = false;
    const chunk = new EncodedVideoChunk({
      type: keyframe ? 'key' : 'delta',
      timestamp: Number(timestampUs),
      data,
    });
    this.pendingDecodes++;
    this.chainDecoderOp(() => {
      this.pendingDecodes--;
      if (!this.stopping) dec.decode(chunk);
    });
  }

  private chainDecoderOp(op: () => void | Promise<void>): void {
    const generation = this.decoderGeneration;
    this.decoderChain = this.decoderChain.then(op);
    this.decoderChain = this.decoderChain.catch((e) => {
      // configure()/decode() rejections land here — a codec/decode failure.
      this.failDecode(e instanceof Error ? e : new Error(String(e)), generation);
    });
  }

  private newDecoder(): Decoder {
    const generation = this.decoderGeneration;
    return new Decoder({
      onDecoded: (decoded) => this.handleDecoded(decoded),
      onError: (e) => this.failDecode(e, generation),
    });
  }

  // A keyframe serially behind the decode position is the broadcaster-restart
  // signal: the new session's frame timestamps live on a fresh
  // clock timeline, invalidating anything derived from the old one — the
  // drift baseline AND the clock mapping (the new session's mapping arrives
  // with its first re-send / relay prime).
  private handleBroadcasterRestart(): void {
    this.reassembler?.noteRestart();
    this.liveEdge.reset();
    this.dvrMeter.reset();
    this.broadcastClockOffsetUs = null;
    this.lastCapToRenderMs = null;
    // Audio timestamps live on the same restarted timeline — the sink must drop
    // its queue and re-anchor, or every new packet reads as older than the
    // playhead and is late-dropped forever. The A/V mapping anchored on the
    // dead timeline goes with it.
    resetAvSync();
    this.cb.onAudioReset?.();
    // Held paced frames are from the old timeline — their targets are junk,
    // and so is any adaptive offset learned against it.
    this.renderSink?.flush?.();
    resetPlayoutController();
    // The grace reads the same estimator, so it re-seeds on the same signal:
    // jitter measured against the dead timeline says nothing about the new one.
    resetGraceController();
  }

  private handleDecoded(decoded: DecodedFrame): void {
    this.decodedFrames++;
    this.decodedSinceStats++;
    this.lastDecodeLatencyMs = decoded.decodeEndMs - decoded.decodeStartMs;
    this.decodeLatencies.push(this.lastDecodeLatencyMs);
    if (decoded.frame.displayWidth) {
      this.lastFrameWidth = decoded.frame.displayWidth;
      this.lastFrameHeight = decoded.frame.displayHeight;
    }
    this.liveEdge.observe(decoded.frame.timestamp);
    this.observeCapToRender(decoded.frame.timestamp);
    // A/V skew is measured in every playout mode. When the render sink
    // samples at presentation we defer to it; otherwise (main-thread
    // fallback, no paced hold) present ≈ decode, so sample here.
    if (!this.presentationSampled) observeVideoPresented(decoded.frame.timestamp);
    // Worker path: draw + close in place so the frame never crosses a boundary.
    // Main-thread path: hand it to the callback, which draws and closes it.
    if (this.renderSink) {
      this.renderSink.draw(decoded.frame, this.displayTargetMs(decoded.frame.timestamp));
    } else {
      this.cb.onDecodedFrame(decoded);
    }
  }

  // In adaptive mode, each decoded frame's display slot — timestamp + arrival
  // baseline + offset, the same schedule the reorder buffer released it
  // (DECODE_LEAD_MS early) against. Undefined everywhere else ⇒ the sink
  // presents ASAP.
  private displayTargetMs(timestampUs: number): number | undefined {
    if (getPlayoutMode() !== 'adaptive') return undefined;
    const offset = getPlayoutOffsetMs();
    if (offset <= 0) return undefined;
    // Video is the master clock: this schedule answers to the arrival baseline
    // and nothing else, and it is the same one the reorder buffer's release
    // gate uses. Audio aligns to it — see videoScheduleBaseEpochMs below.
    const base = this.reorder?.arrivalBaselineMs();
    if (base == null) return undefined;
    return timestampUs / 1000 + base + offset;
  }

  // The video presentation schedule, published for the audio sink: a frame with
  // broadcaster timestamp T is presented at T/1000 + base local ms. Carried as
  // an epoch so the main thread can rebase it off its own timeOrigin (every
  // worker has its own). Null until the baseline exists. In live-edge mode the
  // offset is 0 and frames present on release, so the same number describes
  // both modes.
  private videoScheduleBaseEpochMs(): number | null {
    const base = this.reorder?.arrivalBaselineMs();
    if (base == null) return null;
    return base + getPlayoutOffsetMs() + timeOriginMs();
  }

  // Absolute capture→render, both sides translated to the relay clock:
  //   (viewerNow + viewerOffset) − (frame.timestamp + broadcastOffset)
  // Needs both clock legs; until then it stays null. Negative raw values
  // (asymmetry error exceeding the true latency) clamp to 0.
  private observeCapToRender(timestampUs: number): void {
    const sync = this.transport?.sampleTimeSync();
    if (!sync || this.broadcastClockOffsetUs === null) return;
    // The sample's offset maps the MEASURING context's performance.now() to
    // the relay clock, and that context can be the nested transport worker —
    // whose timeOrigin is its own creation moment, minutes after this
    // worker's once a reconnect has spawned a fresh one mid-view. Rebase this
    // context's now onto the sample's timeline first, or the metric inflates
    // by the age gap between the two workers.
    const nowOnSampleClockMs = timeOriginMs() + performance.now() - sync.timeOriginMs;
    const nowU = BigInt(Math.round(nowOnSampleClockMs * 1000));
    const raw =
      Number(nowU + sync.offsetUs - (BigInt(Math.round(timestampUs)) + this.broadcastClockOffsetUs)) /
      1000;
    this.lastCapToRenderMs = Math.max(0, raw);
  }

  private publishStats(): void {
    const now = performance.now();
    const dt = (now - this.lastStatsAt) / 1000;
    const decoderFps = dt > 0 ? this.decodedSinceStats / dt : 0;
    this.decodedSinceStats = 0;
    this.lastStatsAt = now;
    const reasm = this.reassembler?.getStats();
    const reorder: ReorderStats | undefined = this.reorder?.getStats();

    // Funnel: complete frames arriving per second (datagram-reassembled +
    // stream keyframes), and — on the worker path — frames actually drawn.
    const receivedTotal = (reasm?.framesCompleted ?? 0) + this.keyframeStreamsReceived;
    const receivedFps = dt > 0 ? (receivedTotal - this.lastReceivedTotal) / dt : 0;
    this.lastReceivedTotal = receivedTotal;
    let renderedFps: number | null = null;
    if (this.renderSink) {
      const drawn = this.renderSink.drawnFrames();
      renderedFps = dt > 0 ? (drawn - this.lastRenderedTotal) / dt : 0;
      this.lastRenderedTotal = drawn;
    }
    // This window's jitter numbers.
    const cadence = this.renderSink?.drainCadence?.() ?? null;
    const arrivalJitterMs = this.reorder?.arrivalJitterMs() ?? null;
    // The adaptive offset controller reads the same jitter estimate the
    // overlay shows (no-op outside adaptive mode).
    updatePlayoutController(arrivalJitterMs, now);
    // And so does the adaptive delta-gap grace — the same number, a different
    // consumer. Driven here rather than per-advance because arrivalJitterMs()
    // takes a windowed quantile.
    updateGraceController(arrivalJitterMs, now);
    const lats = this.decodeLatencies;
    this.decodeLatencies = [];
    let decodeJitterMs: number | null = null;
    if (lats.length >= 2) {
      const mean = lats.reduce((a, b) => a + b, 0) / lats.length;
      decodeJitterMs = Math.sqrt(
        lats.reduce((a, b) => a + (b - mean) * (b - mean), 0) / lats.length,
      );
    }
    // Delivery-mode ground truth: requested is what this pipeline asked for;
    // carriers observed is what the relay actually serves.
    const carrier = this.transport?.sampleCarrierStats?.() ?? null;
    // Live lane if it exists, else the folded snapshot from its death.
    const audioStats = this.audioLane?.getStats() ?? this.lastAudioStats;
    // The relay's own statement wins where we have it — it is the only thing
    // that can distinguish ring-backed delivery from plain carriers, since a
    // replayed GOP is byte-identical to a live one. Falls back to inference
    // (carriers observed) against a relay too old to say.
    const deliveryMode: ViewerStats['deliveryMode'] =
      this.servedDelivery === 'dvr'
        ? 'dvr'
        : this.connectOpts.deliveryMode === 'reliable'
          ? carrier && carrier.streamsOpened > 0
            ? 'reliable'
            : 'reliable-requested'
          : 'datagrams';
    // The stripe decision runs at this cadence. Sizing includes the parity
    // symbols riding the same legs; the exact fleet level is not client-visible
    // per frame, so any parity in the session sizes as the full k=2 —
    // conservative by at most one leg at a share boundary.
    this.stripe.noteParityActive((reasm?.parityChunksReceived ?? 0) > 0 ? 2 : 0);
    let dvrRates: DvrRates | null = null;
    if (this.deep) {
      dvrRates = this.decideDvrStripe(reorder);
    } else {
      const stripeTarget = this.stripe.decide();
      if (stripeTarget !== this.lastStripeRequested && this.transport?.setStripe) {
        this.lastStripeRequested = stripeTarget;
        this.transport.setStripe(stripeTarget);
      }
    }
    const stripeDetector = this.stripe.snapshot();
    const stripeTransport = this.transport?.sampleStripe?.() ?? null;
    this.cb.onStats({
      datagramsReceived: reasm?.datagramsReceived ?? 0,
      badDatagrams: reasm?.badDatagrams ?? 0,
      duplicateChunks: reasm?.duplicateChunks ?? 0,
      duplicateConfigs: reasm?.duplicateConfigs ?? 0,
      framesCompleted: reasm?.framesCompleted ?? 0,
      framesDroppedIncomplete: reasm?.framesDroppedIncomplete ?? 0,
      framesDroppedLate: reasm?.framesDroppedLate ?? 0,
      // What parity actually bought this viewer.
      parityChunksReceived: reasm?.parityChunksReceived ?? 0,
      framesRecoveredByParity: reasm?.framesRecoveredByParity ?? 0,
      parityRecoveryFailures: reasm?.parityRecoveryFailures ?? 0,
      parityInsufficient: reasm?.parityInsufficient ?? 0,
      staleChunks: reasm?.staleChunks ?? 0,
      decodedFrames: this.decodedFrames,
      decoderQueueDepth: (this.decoder?.queueSize ?? 0) + this.pendingDecodes,
      decoderFps,
      configsApplied: this.configsApplied,
      framesDiscardedAwaitingKey: this.framesDiscardedAwaitingKey,
      lastDecodeLatencyMs: this.lastDecodeLatencyMs,
      isHardwareAccelerated: this.decoder?.isHardwareAccelerated ?? null,
      frameWidth: this.lastFrameWidth,
      frameHeight: this.lastFrameHeight,
      keyframeStreamsReceived: this.keyframeStreamsReceived,
      reorderGapResyncs: reorder?.gapResyncs ?? 0,
      deltaGapGraceMs: deltaGapGraceMs(),
      framesSkippedWithinAllowance: reorder?.framesSkippedWithinAllowance ?? 0,
      reorderKeyframeWaitDrops: reorder?.keyframeWaitDrops ?? 0,
      reorderBuffered: reorder?.buffered ?? 0,
      receivedFps,
      renderedFps,
      renderer: this.renderSink?.kind ?? null,
      pipelineContext: this.pipelineContext,
      transport: this.transport?.kind ?? null,
      timeSinceLastFrameMs: this.lastFrameReceivedAt === null ? null : now - this.lastFrameReceivedAt,
      timeSinceLastInboundMs: this.lastInboundAt === null ? null : now - this.lastInboundAt,
      lastKeyframeAgeMs: this.lastKeyframeReceivedAt === null ? null : now - this.lastKeyframeReceivedAt,
      // Guarded here, the one point both readings leave the pipeline: the
      // overlay, Copy diagnostics and telemetry all read this object, and
      // nothing else (playout, grace, A/V sync) consumes either value.
      liveEdgeDriftMs: plausibleLatencyMs(this.liveEdge.driftMs()),
      capToRenderMs: plausibleLatencyMs(this.lastCapToRenderMs),
      timeSyncRttMs: this.transport?.sampleTimeSync()?.rttMs ?? null,
      playoutOffsetMs: getPlayoutOffsetMs(),
      playoutMode: getPlayoutMode(),
      presentation: this.renderSink
        ? getPlayoutMode() === 'adaptive'
          ? this.renderSink.scheduleKind === 'timer'
            ? 'paced-timer'
            : 'paced-raf'
          : 'immediate'
        : null,
      interpolation:
        this.renderSink?.supportsInterpolation && getPlayoutMode() === 'adaptive'
          ? getInterpolationEnabled()
            ? 'on'
            : 'off'
          : null,
      renderCadenceStdDevMs: cadence?.stdDevMs ?? null,
      renderCadenceP95Ms: cadence?.p95Ms ?? null,
      arrivalJitterMs,
      decodeJitterMs,
      connection: this.transport?.sampleConnectionStats() ?? null,
      videoBytesReceived: this.videoBytesReceived,
      viewerCount: this.viewerCount,
      deliveryMode,
      dvrBufferMs: this.servedBufferMs,
      carrierStreams: carrier?.streamsOpened ?? null,
      carrierRecords: carrier?.recordsReceived ?? null,
      carrierStreamsAborted: carrier?.streamsAborted ?? null,
      datagramBuffer: this.transport?.sampleDatagramBuffer?.() ?? null,
      audioState: this.audioState,
      audioPacketsReceived: reasm?.audioPacketsReceived ?? 0,
      audioPacketsDecoded: audioStats?.packetsDecoded ?? 0,
      audioBytesReceived: reasm?.audioBytesReceived ?? 0,
      // The STREAM's declared audio format, from the config message — not the
      // decode lane's. They agree whenever decoding works, and where it doesn't
      // (no AudioDecoder in this scope) only the config knows the format at all,
      // which is the case the audio mux path exists for: an iPhone that can't
      // decode Opus itself can still hand it to the native player.
      audioCodec: this.lastAudioConfig?.codec ?? audioStats?.codec ?? null,
      audioSampleRate: this.lastAudioConfig?.sampleRate ?? audioStats?.sampleRate ?? null,
      audioChannels: this.lastAudioConfig?.channels ?? audioStats?.channels ?? null,
      // `now` is this window's tick: a skew last measured before the previous
      // presentation stalled is not a reading.
      avSkewMs: getAvSkewMs(now),
      avPlayheadAdvance: getPlayheadAdvanceRatio(),
      avMaster:
        this.audioState === 'active'
          ? audioClockAvailable() && this.reorder?.arrivalBaselineMs() != null
            ? 'video'
            : 'free'
          : null,
      videoScheduleBaseEpochMs: this.videoScheduleBaseEpochMs(),
      // Requested vs active, plus the detector's own inputs so its verdict is
      // checkable from a diagnostics blob.
      stripeMode: getStripeMode(),
      stripeCapable: this.stripeCapable,
      stripeActive: this.stripeActive,
      stripeNeeded: stripeDetector.neededNow,
      stripeLargeLossPct: stripeDetector.largeLossPct,
      stripeSmallLossPct: stripeDetector.smallLossPct,
      stripeLargeChunks: stripeDetector.largeChunks,
      stripeSmallChunks: stripeDetector.smallChunks,
      stripeSplitAtChunks: stripeDetector.splitAtChunks,
      stripeShapeDetected: stripeDetector.shapeDetected,
      stripeLegDials: stripeTransport?.legDials ?? 0,
      stripeLegDeaths: stripeTransport?.legDeaths ?? 0,
      stripeDvrCapable: (this.capFlags & CAP_STRIPED_DVR) !== 0,
      ...(this.deep
        ? {
            dvrStripeWidth: this.dvrStripeWidth,
            connectionBytesReceived: this.connectionBytes.slice(0, this.dvrStripeWidth),
            dvrStripePhase: this.dvrPolicy.snapshot().phase,
            dvrDuplicateFrames:
              (reorder?.duplicateFrames ?? 0) + (this.reassembler?.duplicateFramesDropped() ?? 0),
            dvrLateFramesDropped: reorder?.lateFramesDropped ?? 0,
            ...(dvrRates?.liveRateBps != null ? { dvrLiveRateBps: dvrRates.liveRateBps } : {}),
            ...(dvrRates?.goodputBps != null ? { dvrGoodputBps: dvrRates.goodputBps } : {}),
            dvrIdle: dvrRates?.idle ?? true,
          }
        : {}),
    });
  }

  // The deep-buffer stripe decision (docs/91 D10), at the stats cadence. The
  // policy states a width; the transport takes a leg count.
  //
  // The policy's width can stay the same while the transport has fewer legs
  // than asked for: a transition whose dial failed (a 429 at capacity) leaves
  // the old state in place and asks nobody again. So the request is
  // reconciled against what is actually up, retried once per failure after
  // the same backoff a leg death takes.
  private decideDvrStripe(reorder: ReorderStats | undefined): DvrRates {
    const mode = getStripeMode();
    // Keyframe bytes still arriving count as video arriving: a big keyframe on
    // a starved link is starvation, not a pause.
    const kfBytes = this.transport?.sampleCarrierStats?.()?.keyframeBytesReceived ?? 0;
    if (kfBytes > this.dvrKeyframeBytesSeen) this.dvrMeter.observeBytes(kfBytes - this.dvrKeyframeBytesSeen);
    this.dvrKeyframeBytesSeen = Math.max(this.dvrKeyframeBytesSeen, kfBytes);
    const goodputBps = this.dvrMeter.goodputBps();
    const liveRateBps = this.dvrMeter.liveRateBps();
    const idle = this.dvrMeter.idle();
    const width = this.dvrPolicy.decide({
      allowed: dvrStripeAllowed({
        deep: this.deep,
        dvrGranted: this.servedDelivery === 'dvr',
        capFlags: this.capFlags,
        mode,
      }),
      mode,
      goodputBps,
      liveRateBps,
      resyncs: reorder?.holeSkips ?? 0,
      idle,
    });
    const legs = width - 1;
    const now = performance.now();
    const sample = this.transport?.sampleStripe?.() ?? null;
    const failures = sample?.legDialFailures ?? 0;
    if (failures > this.dvrDialFailuresSeen) {
      this.dvrDialFailuresSeen = failures;
      this.dvrRetryAt = now + DVR_STRIPE_REENGAGE_BACKOFF_MS;
    }
    // Reconcile what is up against what is wanted. A mismatch is re-requested
    // when the transport is not working toward the wanted width (a stale
    // transition committed; checked only once its sample has had time to show
    // the last request), after a failed dial's backoff, or once a transition
    // has been dialing longer than the policy's own dial timeout. A
    // transition still dialing toward the right width is left alone:
    // re-requesting it would restart its dials.
    const changed = legs !== this.lastStripeRequested;
    const mismatch = legs !== this.stripeActive;
    const sinceRequest = now - this.dvrRequestedAt;
    const reconcile =
      !changed &&
      mismatch &&
      ((sample !== null && sample.target !== legs && sinceRequest >= DVR_RECONCILE_SAMPLE_LAG_MS) ||
        (this.dvrRetryAt !== null && now >= this.dvrRetryAt) ||
        (this.dvrRetryAt === null && sinceRequest >= DVR_STRIPE_DIAL_TIMEOUT_MS));
    if (!mismatch) this.dvrRetryAt = null;
    if ((changed || reconcile) && this.transport?.setStripe) {
      if (legs > 0) this.dvrStriped = true;
      this.lastStripeRequested = legs;
      this.dvrRequestedAt = now;
      this.dvrRetryAt = null;
      this.transport.setStripe(legs, 'dvr');
    }
    return { goodputBps, liveRateBps, idle };
  }

  private fail(err: Error): void {
    log.error('Viewer pipeline error:', err);
    this.cb.onError(err);
    void this.stop();
  }

  // A decoder/codec failure. The first one retries with a software decoder;
  // a second is marked `fatal`, because reconnecting would re-feed the same
  // unplayable stream — ViewerSession surfaces it and stops instead of looping.
  private failDecode(err: Error, generation: number): void {
    if (this.stopping || generation !== this.decoderGeneration) return;

    if (!this.preferSoftware) {
      log.warn('Decode error encountered; trying software decoder fallback:', err.message);
      this.preferSoftware = true;

      if (this.decoder) {
        const oldDecoder = this.decoder;
        this.decoder = null;
        void oldDecoder.close();
      }

      this.decoderGeneration++;
      this.decoder = this.newDecoder();
      this.decoderChain = Promise.resolve();
      this.waitingForKeyframe = true;

      // The fresh decoder must be configured again before its first decode.
      if (this.lastConfigMessage) {
        this.pendingConfig = this.lastConfigMessage;
      }
      return;
    }

    log.error('Viewer decode error:', err);
    const codec = this.lastCodec ?? 'unknown';
    const fatal = new Error(
      `Can't play this stream — your browser can't decode its video (codec ${codec}).`,
    ) as Error & { fatal?: boolean };
    fatal.fatal = true;
    this.cb.onError(fatal);
    void this.stop();
  }

  // R100 (docs/103 D4): one encoded Report on this attempt's session; null
  // when it has none.
  sendReport(report: Uint8Array): Promise<Uint8Array | null> {
    return this.transport?.sendReport?.(report) ?? Promise.resolve(null);
  }

  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;

    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.reorderTimer !== null) {
      clearInterval(this.reorderTimer);
      this.reorderTimer = null;
    }
    this.renderSink?.flush?.();
    this.transport?.close();
    // Same fold as the error path: a final stats tick must still report what
    // the lane did, not zeros.
    this.lastAudioStats = this.audioLane?.getStats() ?? this.lastAudioStats;
    this.audioLane?.stop();

    if (this.decoder) await this.decoder.close();

    this.decoder = null;
    this.reassembler = null;
    this.reorder = null;
    this.transport = null;
    this.audioLane = null;

    this.cb.onEnded();
  }
}

