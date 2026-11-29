// Viewer reorder / playout buffer.
//
// Video is split across two transports: keyframes arrive reliably over
// unidirectional streams, deltas arrive fast-but-lossy over datagrams. That
// makes the channels race — a delta N+1 can arrive before its keyframe N
// finishes on the stream. This buffer merges the two by frameId and releases
// frames to the decoder in decode order.
//
// By default this is NOT a de-jitter buffer: the project favors the latest
// frame over smooth-but-late playback, so frames are released as soon as they
// are decodable. The *opt-in* adaptive playout mode (playout.ts) additionally
// holds a decodable frame until
// `now >= timestampMs + arrivalBaseline + offset − decodeLead` — an offset
// from the source clock, anchored by the windowed-min arrival baseline.
// Smoothing adds delay, never patience: every drop/resync policy below fires
// unchanged. The two bounded waits exist only to disambiguate the two-channel
// race:
//
//   - KEYFRAME_WAIT_MS: while waiting for a keyframe (initial sync, or after a
//     declared gap), decodable-pending frames are held at most this long.
//     Keyframes are reliable so one WILL arrive; this is only a safety cap on
//     undecodable buffering.
//   - DELTA_GAP_GRACE_MS: when the next contiguous delta is missing but later
//     frames have arrived, wait this long for the straggler before declaring a
//     gap. A lost delta never retransmits, so this is short — a couple of frame
//     intervals, widened only by measured arrival jitter — after which we skip
//     the frame within the GOP's loss allowance, or freeze and resync at the
//     next keyframe.
//
// Pure and timer-free: the pipeline injects the clock and calls tick()
// periodically (e.g. once per rendered frame). Fully unit-testable in node.

import {
  LIVE_EDGE_BUCKET_MS,
  QUANTILE_BIN_MS,
  WindowedMinTracker,
  WindowedQuantileTracker,
} from './live-edge';
import {
  DECODE_LEAD_MS,
  OFFSET_SLEW_DOWN_MS_PER_S,
  OFFSET_SLEW_UP_MS_PER_S,
  PlayoutController,
  getPlayoutMode,
  getPlayoutOffsetMs,
  getPlayoutProfile,
  type SlewEnvelope,
} from './playout';
import {
  RESILIENT_DELTA_GAP_GRACE_MS,
  RESILIENT_KEYFRAME_WAIT_MS,
  getLossAllowanceFrames,
  RESILIENT_MAX_BUFFERED_FRAMES,
  getResilientMode,
} from './resilient';
import { frameIdAhead, nextFrameId, type DecoderConfigMessage } from './wire';

// Tunables, named in one place. Times are milliseconds.
//
// KEYFRAME_WAIT_MS must cover the real-world latency gap between the two
// channels, not just reordering jitter: a keyframe is store-and-forwarded as
// a single large stream (~236 KB at native ultrawide) and can land > 500 ms
// behind its trailing datagram deltas on a congested peer. A shorter wait
// expires those deltas before their keyframe arrives, so every GOP
// degenerates into keyframe-only playback. 1000 ms covers the measured worst
// case with margin and stays within MAX_BUFFERED_FRAMES (~1.07 s at 60 fps),
// which remains the memory bound.
export const KEYFRAME_WAIT_MS = 1000;
export const DELTA_GAP_GRACE_MS = 60;
// Ceiling for the adaptive grace below: RESILIENT_DELTA_GAP_GRACE_MS, the
// measured patience a deliberately-buffered viewer wants. It stays far under
// KEYFRAME_WAIT_MS (so a widened grace can never age deltas out before their
// keyframe) and under MAX_BUFFERED_FRAMES (~8 frames at 30 fps against a
// 64-frame cap).
export const MAX_DELTA_GAP_GRACE_MS = 250;
// Hard cap on buffered frames; guards against a lingering stale frame (e.g. a
// straggler above the decode position after a broadcaster restart) growing the
// buffer without bound. Oldest-received entries are dropped past this.
export const MAX_BUFFERED_FRAMES = 64;

// How far the keyframe wait must outlast the playout offset. One GOP at
// the broadcaster default, so a delta held for its keyframe always survives at
// least until the following keyframe is due.
export const KEYFRAME_WAIT_PLAYOUT_HEADROOM_MS = 500;

// Striped deep buffer (docs/91 D9): how far behind the decode position a
// keyframe may sit and still be read as a GOP that lost the race to a later
// one, rather than as a broadcaster restart. A relay resyncs a connection that
// falls behind its buffer (D3), so a straggling GOP trails by at most about the
// playout offset; past this headroom on top of it, and past this many frames,
// a backwards keyframe is a new timeline. Both must hold, because a restart
// numbers frames from 0 on a fresh clock and a short-lived old session could
// satisfy either bound alone.
export const STRIPED_LATE_GOP_HEADROOM_MS = 5000;
export const STRIPED_LATE_GOP_MAX_FRAMES = 2048;
// How many released frameIds are remembered to tell a duplicate from a late
// frame. A copy trails its original by at most a width transition, a drain
// grace or a StripeState TTL: well under 30 s, which is 1800 frames at 60 fps.
export const RECENTLY_RELEASED_FRAMES = STRIPED_LATE_GOP_MAX_FRAMES;

// The three bounds widen while resilient mode is on — read live per use.
function keyframeWaitMs(resilient: boolean, playoutOffsetMs: number): number {
  const base = resilient ? RESILIENT_KEYFRAME_WAIT_MS : KEYFRAME_WAIT_MS;
  // The wait must outlast the delay the playout offset deliberately imposes.
  // While waiting for a keyframe, a held delta is dropped once it is older
  // than this — but its keyframe does not become *due* until the offset has
  // elapsed, so a wait shorter than the offset ages out every delta before
  // its keyframe can release, leaving keyframe-only playback: 2 fps at a
  // 500 ms GOP. Deriving from the live offset keeps the two in step whatever
  // the profile is tuned to. No effect below the base: live-edge (offset 0)
  // and resilient (~0.5 s) keep their base values.
  return Math.max(base, playoutOffsetMs + KEYFRAME_WAIT_PLAYOUT_HEADROOM_MS);
}
// The adaptive live-edge grace.
//
// DELTA_GAP_GRACE_MS is sized per CONNECTION — "a couple of frame intervals",
// correct while a frame's datagrams arrive back-to-back on one QUIC
// connection, where a chunk outstanding past the grace really is lost.
// Striping spreads each frame over N legs whose mutual skew becomes per-frame
// completion jitter, measured at ~100 ms median / ~270 ms p95, so a fixed
// 60 ms grace freezes on frames that are merely LATE.
//
// The lever is the jitter the buffer already measures for the playout offset,
// and what makes it the right signal is that it separates the two failure
// modes with no extra input: a late frame ARRIVES, so it inflates p95 and buys
// itself patience; a lost frame never arrives, contributes nothing, and leaves
// the grace at its floor to freeze fast. A larger constant could not do that —
// it would buy the striped path patience by making a genuinely lossy path
// slower to resync.
//
// Seed and floor are both DELTA_GAP_GRACE_MS, so a viewer that has not yet
// measured anything — and any link whose jitter fits inside it — gets exactly
// the constant.
export const GRACE_ENVELOPE: SlewEnvelope = {
  seedMs: DELTA_GAP_GRACE_MS,
  minMs: DELTA_GAP_GRACE_MS,
  maxMs: MAX_DELTA_GAP_GRACE_MS,
  slewUpMsPerS: OFFSET_SLEW_UP_MS_PER_S,
  slewDownMsPerS: OFFSET_SLEW_DOWN_MS_PER_S,
  // Unlike the playout offset, grace is patience rather than delay: raising it
  // changes nothing about when an on-time frame is presented, only how long a
  // hole is tolerated before freezing. A step up is therefore invisible where
  // a stepped offset would be a skip, and under-patience costs a visible
  // freeze NOW — so a large rise is taken at once. Small wobble still slews,
  // which keeps freeze behaviour stable and reproducible, and DOWN is never
  // stepped.
  stepUpAboveMs: 50,
};

// Module state, like the playout mode and the loss allowance: the buffer
// reads it live per advance, and it is driven from the pipeline's stats tick
// (viewer.ts) because taking a windowed quantile is far too expensive to do
// per arrival.
const graceController = new PlayoutController(GRACE_ENVELOPE);

// Driven by the pipeline's stats tick with the same arrival-jitter estimate
// that feeds the playout offset and the overlay.
export function updateGraceController(jitterMs: number | null, nowMs: number): void {
  graceController.update(jitterMs, nowMs);
}

// Broadcaster restart: frame timestamps move to a new timeline, so the
// arrival-jitter window resets — and so must anything reading it.
export function resetGraceController(): void {
  graceController.reset();
}

export function deltaGapGraceMs(resilient: boolean = getResilientMode()): number {
  // Resilient/DVR delivery keeps its deliberate constant: those deltas ride
  // reliable carriers, so a hole means something other than skew and the
  // envelope was chosen for the buffer depth, not for the link.
  return resilient ? RESILIENT_DELTA_GAP_GRACE_MS : graceController.offsetMs();
}
function maxBufferedFrames(resilient: boolean): number {
  return resilient ? RESILIENT_MAX_BUFFERED_FRAMES : MAX_BUFFERED_FRAMES;
}

// The arrival-jitter histogram's geometry belongs to the playout profile that
// consumes it — a controller clamped to 2000 ms off a histogram that saturates
// at 500 ms can never buffer more than ~534 ms. Unlike the bounds above,
// geometry can't be read per use (the histogram is a fixed-shape structure), so
// the tracker is rebuilt when the profile changes.
function newQuantileTracker(): WindowedQuantileTracker {
  const p = getPlayoutProfile();
  return new WindowedQuantileTracker(
    p.jitterWindowMs,
    LIVE_EDGE_BUCKET_MS,
    QUANTILE_BIN_MS,
    p.quantileRangeMs,
  );
}

export interface ReorderKeyframe {
  frameId: number;
  timestampUs: bigint;
  // Embedded decoder config (present on stream keyframes); null if none.
  config: DecoderConfigMessage | null;
  data: Uint8Array; // encoded keyframe payload
}

export interface ReorderDelta {
  frameId: number;
  timestampUs: bigint;
  data: Uint8Array; // reassembled encoded delta payload
}

export interface ReleasedFrame {
  frameId: number;
  keyframe: boolean;
  timestampUs: bigint;
  data: Uint8Array;
  // Non-null only for keyframes carrying a config; the pipeline dedups + applies.
  config: DecoderConfigMessage | null;
}

export interface ReorderStats {
  released: number;
  keyframesReleased: number;
  // Deltas dropped as stale (frameId <= decode position) or evicted by the cap.
  deltasDropped: number;
  // Times a missing delta was declared a gap and we froze to await a keyframe.
  gapResyncs: number;
  // Unrecovered frames skipped within the GOP's loss allowance instead of
  // forfeiting the rest of the GOP. Deliberately NOT folded into gapResyncs,
  // which reads as "delta loss is eating GOPs"; a skip is the opposite
  // outcome: the GOP survived.
  framesSkippedWithinAllowance: number;
  // Frames dropped while waiting for a keyframe (undecodable, aged out).
  keyframeWaitDrops: number;
  // Held (buffered, not yet released) frames right now.
  buffered: number;
  // Missing frames abandoned for a newer buffered keyframe: the client-side
  // view of a GOP that never came — in deep-buffer mode, a relay resync or a
  // GOP nobody served (docs/91 D10, D11). A subset of gapResyncs.
  holeSkips: number;
  // Frames of a GOP that arrived after its deadline had passed and the buffer
  // had moved past it (gopsOutOfOrder only, docs/91 D9).
  lateFramesDropped: number;
  // Frames that arrived again while a copy was still held — a GOP served by
  // two connections (docs/91 D7, D11). Dropped by frameId.
  duplicateFrames: number;
}

interface Entry {
  frameId: number;
  keyframe: boolean;
  timestampUs: bigint;
  data: Uint8Array;
  config: DecoderConfigMessage | null;
  receivedAtMs: number;
}

export interface ReorderBufferOptions {
  // Invoked when a keyframe arrives serially behind the decode position — the
  // broadcaster-restart signal. Frame timestamps move to a new timeline across
  // a restart, so live-edge baselines built against the old one must reset. The
  // rare other cause (two keyframe streams read out of order) costs one
  // harmless baseline rebuild.
  onRestart?: () => void;
  // Playout offset in ms, read on every advance so a live toggle re-paces.
  // 0 = live-edge (the default, via playout.ts); injectable for tests.
  playoutOffsetMs?: () => number;
  // How much earlier than the presentation target a frame releases to the
  // decoder. Non-zero only in adaptive mode — the sink holds the decoded
  // frame for its display slot, so releasing at target − lead keeps the
  // decoder frame pool bounded while the paint stays on time. Injectable.
  decodeLeadMs?: () => number;
  // Whether a frame is known to be a delta (the reassembler saw a datagram of
  // it). The loss allowance only skips known deltas: a missing frame with no
  // datagram evidence may be a keyframe still arriving on its stream.
  // Absent: every missing frame counts as a delta.
  isDeltaFrame?: (frameId: number) => boolean;
  // Read live: true while whole GOPs may arrive out of frameId order — a
  // striped deep-buffer session, where each connection carries its own GOPs
  // (docs/91 D9). A missing frame is then waited for until the playout
  // deadline of the frame after it, not the delta-gap grace; a keyframe behind
  // the decode position is a straggling GOP, dropped, not a restart; and the
  // keyframe to resync on is chosen by frameId, not by arrival. Absent: false.
  gopsOutOfOrder?: () => boolean;
  // Whether the Resilient bounds apply (a longer wait for a keyframe and for
  // a missing delta, a deeper buffer, no loss allowance). Read live; the
  // default is the page's Resilient setting (resilient.ts). A room camera's
  // face passes `() => false`: it plays at the live edge whatever the room's
  // playback preset is (docs/93 D11).
  resilient?: () => boolean;
}

export class ReorderBuffer {
  private onFrame: (frame: ReleasedFrame) => void;
  private now: () => number;
  private onRestart: (() => void) | undefined;
  private isDeltaFrame: (frameId: number) => boolean;
  private playoutOffsetMs: () => number;
  private decodeLeadMs: () => number;
  private gopsOutOfOrder: () => boolean;
  private resilient: () => boolean;
  // Timestamp of the last released frame, the late-GOP test's reference.
  private lastReleasedTimestampUs: bigint | null = null;
  // Recently held frameIds, released or dropped from the buffer (insertion
  // ordered, bounded), so a frame arriving behind the decode position can be
  // told apart as a copy of one that was here (a duplicate) or one that never
  // was (late: skipped as a hole).
  private recentlyReleased = new Set<number>();
  // Windowed min of (arrivalMs − timestampMs): the pacing anchor.
  // Reset with the restart signal — new session, new timestamp timeline.
  // Its window is profile-independent on purpose: `releasableAt` anchors the
  // release schedule on this min, so the offset (≈ p95 − this min) and the
  // anchor have to be measured against the same baseline.
  private arrivalBaseline = new WindowedMinTracker();
  // Windowed quantile of the same delta: p95 − min is the arrival jitter, and
  // the same estimator feeds the adaptive playout offset. Geometry comes from
  // the active playout profile.
  private arrivalQuantile = newQuantileTracker();
  private quantileProfile = getPlayoutProfile();

  private buffer = new Map<number, Entry>();
  // frameId of the last frame released to the decoder; null before the first.
  private decodePosition: number | null = null;
  // True when we need a keyframe to (re)sync: before the first frame, after a
  // declared delta gap, or on an explicit resync request (decoder backpressure).
  private waitingForKeyframe = true;

  // Unrecovered frames skipped in the CURRENT GOP. Reset at every
  // released keyframe, which is what makes the budget per-GOP rather than
  // per-session.
  private gopSkips = 0;

  private stats: ReorderStats = {
    released: 0,
    keyframesReleased: 0,
    deltasDropped: 0,
    gapResyncs: 0,
    framesSkippedWithinAllowance: 0,
    keyframeWaitDrops: 0,
    buffered: 0,
    holeSkips: 0,
    lateFramesDropped: 0,
    duplicateFrames: 0,
  };

  constructor(
    onFrame: (frame: ReleasedFrame) => void,
    now: () => number = () => performance.now(),
    opts: ReorderBufferOptions = {},
  ) {
    this.onFrame = onFrame;
    this.now = now;
    this.onRestart = opts.onRestart;
    this.isDeltaFrame = opts.isDeltaFrame ?? (() => true);
    this.playoutOffsetMs = opts.playoutOffsetMs ?? getPlayoutOffsetMs;
    this.decodeLeadMs =
      opts.decodeLeadMs ?? (() => (getPlayoutMode() === 'adaptive' ? DECODE_LEAD_MS : 0));
    this.gopsOutOfOrder = opts.gopsOutOfOrder ?? (() => false);
    this.resilient = opts.resilient ?? getResilientMode;
  }

  pushKeyframe(kf: ReorderKeyframe): void {
    // A keyframe is self-contained. If it's not newer than what we've already
    // decoded within this session it's a stale duplicate — but a frameId reset
    // (broadcaster restart) also looks "older", so only drop an exact duplicate
    // of the current position; anything else is buffered and the resync logic
    // sorts out ordering (jumping backwards on restart is intentional).
    if (this.decodePosition !== null && kf.frameId === this.decodePosition) {
      if (this.gopsOutOfOrder()) this.stats.duplicateFrames++;
      return; // exact duplicate of the just-decoded frame
    }
    // A keyframe BEHIND the decode position (serially) is the restart signal:
    // frameIds reset while we were mid-session. Resync to it immediately —
    // waiting out the delta-gap grace would stale-drop the new session's first
    // deltas against the old position, costing an extra GOP of freeze after
    // every restart. The rare other cause (two keyframe streams read out of
    // order) costs one brief jump back and self-heals at the next keyframe.
    const backwards =
      this.decodePosition !== null && !frameIdAhead(kf.frameId, this.decodePosition);
    if (backwards && this.gopsOutOfOrder() && this.isStragglingGop(kf)) {
      this.countBehind(kf.frameId);
      return;
    }
    if (backwards) {
      // Everything buffered belongs to the old session, whose frameIds can sit
      // serially ahead of the new ones and would pass for the new session's
      // oldest waiting frames.
      for (const e of this.buffer.values()) if (!e.keyframe) this.stats.deltasDropped++;
      this.buffer.clear();
      // A new frameId space: the old session's releases are not the new one's.
      this.recentlyReleased.clear();
      this.arrivalBaseline.reset();
      this.arrivalQuantile.reset();
      this.onRestart?.();
    }
    if (backwards && !this.waitingForKeyframe) {
      this.stats.gapResyncs++;
      this.waitingForKeyframe = true;
    }
    this.insert({
      frameId: kf.frameId,
      keyframe: true,
      timestampUs: kf.timestampUs,
      data: kf.data,
      config: kf.config,
      receivedAtMs: this.now(),
    });
    this.advance();
  }

  pushDelta(d: ReorderDelta): void {
    // A delta at or behind the decode position is stale (already superseded).
    // Serial comparison: a delta just past the uint32 rollover is ahead.
    if (this.decodePosition !== null && !frameIdAhead(d.frameId, this.decodePosition)) {
      // Striped, a copy of a frame already here is a duplicate, not a drop.
      if (this.gopsOutOfOrder() && this.recentlyReleased.has(d.frameId)) {
        this.stats.duplicateFrames++;
        return;
      }
      this.stats.deltasDropped++;
      if (this.gopsOutOfOrder()) this.countBehind(d.frameId);
      return;
    }
    this.insert({
      frameId: d.frameId,
      keyframe: false,
      timestampUs: d.timestampUs,
      data: d.data,
      config: null,
      receivedAtMs: this.now(),
    });
    this.advance();
  }

  // Called periodically by the pipeline so the time-bounded waits elapse even
  // without new arrivals.
  tick(): void {
    this.advance();
  }

  // Forces a resync at the next keyframe — used when the decoder queue is deep
  // (drop-to-keyframe) so the viewer catches up to live.
  requestResync(): void {
    if (!this.waitingForKeyframe) this.stats.gapResyncs++;
    this.waitingForKeyframe = true;
    this.advance();
  }

  getStats(): ReorderStats {
    return { ...this.stats, buffered: this.buffer.size };
  }

  // How much later than the session-best delta the slow tail arrives
  // (windowed p95 − windowed min, ms). Null before any frame.
  arrivalJitterMs(): number | null {
    const nowMs = this.now();
    const p95 = this.arrivalQuantile.quantile(0.95, nowMs);
    const min = this.arrivalBaseline.min(nowMs);
    if (p95 === null || min === null) return null;
    return Math.max(0, p95 - min);
  }

  private insert(e: Entry): void {
    // A resilient-mode flip is a deliberate reconnect, so in production this
    // rebuilds nothing; it keeps the estimator honest if a context ever does
    // flip mid-session (jitter reads null until it refills, which the
    // controller treats as "no data" and holds its offset).
    const profile = getPlayoutProfile();
    if (profile !== this.quantileProfile) {
      this.quantileProfile = profile;
      this.arrivalQuantile = newQuantileTracker();
    }
    const arrivalDelta = e.receivedAtMs - Number(e.timestampUs) / 1000;
    this.arrivalBaseline.observe(arrivalDelta, e.receivedAtMs);
    this.arrivalQuantile.observe(arrivalDelta, e.receivedAtMs);
    const existing = this.buffer.get(e.frameId);
    // Keep a keyframe over a duplicate delta for the same id; otherwise ignore
    // a duplicate.
    if (existing && !(e.keyframe && !existing.keyframe)) {
      this.stats.duplicateFrames++;
      return;
    }
    this.buffer.set(e.frameId, e);
    this.evictIfOverCap();
  }

  private evictIfOverCap(): void {
    while (this.buffer.size > maxBufferedFrames(this.resilient())) {
      // Drop the oldest-received entry (Map preserves insertion order, which is
      // arrival order).
      const oldest = this.buffer.keys().next();
      if (oldest.done) return;
      this.buffer.delete(oldest.value);
      this.remember(oldest.value);
      this.stats.deltasDropped++;
    }
  }

  private advance(): void {
    // Repeat until no further progress can be made.
    for (;;) {
      if (this.decodePosition === null || this.waitingForKeyframe) {
        if (this.jumpToKeyframe()) continue;
        // No keyframe available yet: drop undecodable held frames that have
        // aged past the wait cap, then stop.
        this.dropStaleWhileWaiting();
        return;
      }

      const next = nextFrameId(this.decodePosition);
      const entry = this.buffer.get(next);
      if (entry) {
        if (this.now() < this.releasableAt(entry)) return; // paced: tick re-drives
        this.release(entry);
        continue;
      }

      // The contiguous next frame is missing.
      // If a keyframe is already buffered ahead, it is a definitive, reliable
      // resync point — jump to it now (latest-first) rather than waiting on
      // deltas that clearly lost the race to it.
      //
      // Unless GOPs arrive out of order: then the keyframe above may be the
      // GOP after one still on its way over another connection, and the hole
      // is waited for until it can no longer play on time (docs/91 D9).
      const outOfOrder = this.gopsOutOfOrder();
      if (this.hasBufferedKeyframeAbove(this.decodePosition)) {
        if (outOfOrder && !this.holeDeadlinePassed()) return;
        this.stats.gapResyncs++;
        this.stats.holeSkips++;
        this.waitingForKeyframe = true;
        continue;
      }
      // No keyframe yet: wait briefly for a straggler delta; past the grace,
      // either spend one of the GOP's loss allowance and carry on,
      // or declare a gap and freeze until the next (reliable) keyframe.
      if (outOfOrder ? this.holeDeadlinePassed() : this.shouldDeclareGap()) {
        // The allowance is live-edge only: resilient/DVR deltas ride reliable
        // carriers, so a hole there means something else went wrong and
        // freezing is still the correct response.
        const allowance = this.resilient() ? 0 : getLossAllowanceFrames();
        if (this.gopSkips < allowance && this.isDeltaFrame(next)) {
          this.gopSkips++;
          this.stats.framesSkippedWithinAllowance++;
          // Step over the hole and keep decoding. Frames after it reference
          // data that never arrived, so they carry artifacts until the next
          // keyframe — the reason the budget is bounded and operator-set
          // rather than unlimited.
          this.decodePosition = next;
          continue;
        }
        this.stats.gapResyncs++;
        this.waitingForKeyframe = true;
        continue;
      }
      return;
    }
  }

  // Jumps to the freshest buffered keyframe that is actually DUE (most
  // recently arrived among those the playout schedule allows — the newest
  // within a session and, across a broadcaster restart, the new one). Drops
  // buffered frames below it by frameId (undecodable / superseded). Returns
  // true if it released a keyframe.
  //
  // "Due" is part of the selection, not a check applied afterwards. Picking
  // the freshest keyframe overall and then rejecting it as not-yet-due
  // livelocks whenever the playout offset exceeds the GOP interval: at a 3 s
  // offset with a 500 ms GOP, a newer keyframe always arrives before the
  // current pick comes due, so the pick keeps moving forward and NOTHING is
  // ever released — the buffer fills, decode never starts, and the screen
  // stays black. At offset 0 (live-edge) everything buffered is due.
  private jumpToKeyframe(): boolean {
    const now = this.now();
    // Out of order, arrival order says nothing about recency: the freshest
    // due keyframe is the one furthest along in frameId, which is what
    // arrival order means when GOPs arrive in sequence.
    const byFrameId = this.gopsOutOfOrder();
    let best: Entry | null = null;
    for (const e of this.buffer.values()) {
      if (!e.keyframe) continue;
      if (now < this.releasableAt(e)) continue; // paced: not due yet
      const fresher =
        best === null ||
        (byFrameId ? frameIdAhead(e.frameId, best.frameId) : e.receivedAtMs > best.receivedAtMs);
      if (fresher) best = e;
    }
    if (!best) return false;

    for (const [id, e] of this.buffer) {
      const behindBest = id !== best.frameId && !frameIdAhead(id, best.frameId);
      if (behindBest || (id === best.frameId && !e.keyframe)) {
        this.buffer.delete(id);
        this.remember(id);
        if (!e.keyframe) this.stats.deltasDropped++;
      }
    }
    this.waitingForKeyframe = false;
    this.release(best);
    return true;
  }

  // When a frame becomes releasable. Live-edge (offset 0, the default) means
  // "now"; the smoothed schedule is timestampMs + arrivalBaseline + offset,
  // i.e. an offset from the source clock anchored at the best-observed
  // arrival delta. In adaptive mode release happens DECODE_LEAD_MS early: the
  // presentation sink holds the decoded frame for its actual display slot.
  private releasableAt(e: Entry): number {
    const offset = this.playoutOffsetMs();
    if (offset <= 0) return 0;
    const base = this.arrivalBaseline.min(this.now());
    if (base === null) return 0;
    return Number(e.timestampUs) / 1000 + base + offset - this.decodeLeadMs();
  }

  // The pacing anchor (windowed min of arrival − timestamp), exposed so the
  // pipeline computes each decoded frame's display target from the same
  // baseline the release gate uses. Null before any frame.
  arrivalBaselineMs(): number | null {
    return this.arrivalBaseline.min(this.now());
  }

  private hasBufferedKeyframeAbove(position: number): boolean {
    for (const e of this.buffer.values()) {
      if (e.keyframe && frameIdAhead(e.frameId, position)) return true;
    }
    return false;
  }

  // A keyframe behind the decode position that belongs to the current
  // timeline: its GOP lost the race to a later one and was skipped at its
  // deadline. See STRIPED_LATE_GOP_HEADROOM_MS for why both bounds hold.
  private isStragglingGop(kf: ReorderKeyframe): boolean {
    if (this.decodePosition === null || this.lastReleasedTimestampUs === null) return false;
    const framesBehind = (this.decodePosition - kf.frameId) >>> 0;
    if (framesBehind > STRIPED_LATE_GOP_MAX_FRAMES) return false;
    const behindUs = this.lastReleasedTimestampUs - kf.timestampUs;
    const windowUs = BigInt(
      Math.round((Math.max(0, this.playoutOffsetMs()) + STRIPED_LATE_GOP_HEADROOM_MS) * 1000),
    );
    return behindUs >= 0n && behindUs <= windowUs;
  }

  // The hole after the decode position can no longer play on time once the
  // first frame held after it is due: by then every frame of the missing run
  // is overdue too. Never sooner than the delta-gap grace, so a viewer at
  // offset 0 (or before a baseline exists) waits exactly as long as it would
  // unstriped.
  private holeDeadlinePassed(): boolean {
    if (!this.shouldDeclareGap()) return false;
    const position = this.decodePosition;
    let first: Entry | null = null;
    for (const e of this.buffer.values()) {
      if (position !== null && !frameIdAhead(e.frameId, position)) continue;
      if (first === null || frameIdAhead(first.frameId, e.frameId)) first = e;
    }
    if (first === null) return false;
    return this.now() >= this.releasableAt(first);
  }

  // Out of order, a frame behind the decode position is a duplicate if it
  // played and late if it was skipped (docs/91 D9).
  private remember(frameId: number): void {
    this.recentlyReleased.add(frameId);
    if (this.recentlyReleased.size > RECENTLY_RELEASED_FRAMES) {
      const oldest = this.recentlyReleased.values().next().value;
      if (oldest !== undefined) this.recentlyReleased.delete(oldest);
    }
  }

  private countBehind(frameId: number): void {
    if (this.recentlyReleased.has(frameId)) this.stats.duplicateFrames++;
    else this.stats.lateFramesDropped++;
  }

  private shouldDeclareGap(): boolean {
    // Declare a gap once the oldest frame waiting above the missing one has sat
    // in the buffer longer than the grace — the straggler isn't coming.
    let oldest = Infinity;
    for (const e of this.buffer.values()) {
      if (e.receivedAtMs < oldest) oldest = e.receivedAtMs;
    }
    if (oldest === Infinity) return false; // nothing buffered; just wait
    return this.now() - oldest >= deltaGapGraceMs(this.resilient());
  }

  private dropStaleWhileWaiting(): void {
    const cutoff = this.now() - keyframeWaitMs(this.resilient(), this.playoutOffsetMs());
    for (const [id, e] of this.buffer) {
      if (e.keyframe) continue; // keyframes are always useful to resync on
      if (e.receivedAtMs < cutoff) {
        this.buffer.delete(id);
        this.remember(id);
        this.stats.keyframeWaitDrops++;
      }
    }
  }

  private release(entry: Entry): void {
    this.buffer.delete(entry.frameId);
    this.decodePosition = entry.frameId;
    this.lastReleasedTimestampUs = entry.timestampUs;
    this.remember(entry.frameId);
    this.stats.released++;
    if (entry.keyframe) {
      this.stats.keyframesReleased++;
      // A keyframe is a clean reference, so the GOP's loss budget
      // starts over. This is what makes the allowance per-GOP — a per-session
      // budget would be spent in the first minute and never help again.
      this.gopSkips = 0;
    }
    this.onFrame({
      frameId: entry.frameId,
      keyframe: entry.keyframe,
      timestampUs: entry.timestampUs,
      data: entry.data,
      config: entry.config,
    });
  }
}
