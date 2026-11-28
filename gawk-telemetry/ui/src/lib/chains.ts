// A lane is one participant, and a participant can be many sessions: every
// reconnect is a new one (docs/33, the read API's chains.go). These helpers
// turn a multi-session lane's segments into what the stack draws — breaks in
// the line where one session ended and the next began, a shaded gap while it
// was reconnecting, and which session the crosshair is over.

import type { Lane, LaneSegment } from '../api/types.ts';

type Pt = [number, number | null];

/**
 * The lane's line with a BREAK at each session boundary: a null where the
 * next session begins, so the chart never draws a line across a reconnect
 * as if the viewer had been watching through it.
 */
export function withSessionBreaks(points: Pt[], segments: LaneSegment[] | undefined): Pt[] {
  if (!segments || segments.length < 2) return points;
  const starts = segments.slice(1).map((s) => s.startedAtMs);
  const out: Pt[] = [];
  let k = 0;
  for (const p of points) {
    while (k < starts.length && p[0] >= starts[k]) {
      out.push([starts[k], null]);
      k++;
    }
    out.push(p);
  }
  return out;
}

/** The spans between one session's end and the next one's start. */
export function sessionGaps(segments: LaneSegment[] | undefined): Array<{ fromMs: number; toMs: number; reason?: string }> {
  const out: Array<{ fromMs: number; toMs: number; reason?: string }> = [];
  if (!segments) return out;
  for (let i = 1; i < segments.length; i++) {
    const prev = segments[i - 1];
    const end = prev.endedAtMs;
    if (end && segments[i].startedAtMs > end) {
      out.push({ fromMs: end, toMs: segments[i].startedAtMs, reason: prev.endReason });
    }
  }
  return out;
}

/** The session the instant `t` falls in, if any. */
export function segmentAt(lane: Lane, t: number): LaneSegment | undefined {
  for (const s of lane.segments ?? []) {
    if (t >= s.startedAtMs && t <= (s.endedAtMs || Infinity)) return s;
  }
  return undefined;
}

/** The delivery modes a lane ran in, consecutive repeats collapsed. */
export function modeSequence(segments: LaneSegment[] | undefined): string[] {
  const out: string[] = [];
  for (const s of segments ?? []) {
    if (s.deliveryMode && out[out.length - 1] !== s.deliveryMode) out.push(s.deliveryMode);
  }
  return out;
}
