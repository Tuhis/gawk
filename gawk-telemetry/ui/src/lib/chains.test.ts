import { describe, expect, it } from 'vitest';

import type { Lane, LaneSegment } from '../api/types.ts';
import { modeSequence, segmentAt, sessionGaps, withSessionBreaks } from './chains.ts';

const seg = (id: string, from: number, to: number, extra: Partial<LaneSegment> = {}): LaneSegment => ({
  sessionId: id,
  startedAtMs: from,
  endedAtMs: to,
  severity: 'bad',
  ...extra,
});

const loop = [
  seg('a', 0, 7000, { endReason: 'no keyframe', deliveryMode: 'reliable' }),
  seg('b', 9600, 16600, { endReason: 'no keyframe', deliveryMode: 'reliable' }),
  seg('c', 19200, 0, { deliveryMode: 'dvr' }),
];

describe('multi-session lanes', () => {
  it('breaks the line at every session boundary, never across a reconnect', () => {
    const pts: Array<[number, number | null]> = [
      [2000, 60],
      [6000, 2],
      [11000, 60],
      [21000, 60],
    ];
    expect(withSessionBreaks(pts, loop)).toEqual([
      [2000, 60],
      [6000, 2],
      [9600, null],
      [11000, 60],
      [19200, null],
      [21000, 60],
    ]);
  });

  it('leaves a single-session lane untouched', () => {
    const pts: Array<[number, number | null]> = [[1, 2]];
    expect(withSessionBreaks(pts, undefined)).toBe(pts);
    expect(withSessionBreaks(pts, [loop[0]])).toBe(pts);
  });

  it('names each gap by the reconnect that opened it', () => {
    expect(sessionGaps(loop)).toEqual([
      { fromMs: 7000, toMs: 9600, reason: 'no keyframe' },
      { fromMs: 16600, toMs: 19200, reason: 'no keyframe' },
    ]);
  });

  it('finds the session under the crosshair, including a live tail', () => {
    const lane = { kind: 'viewer', severity: 'bad', startedAtMs: 0, cadenceMs: 2000, segments: loop } as Lane;
    expect(segmentAt(lane, 12000)?.sessionId).toBe('b');
    expect(segmentAt(lane, 8000)).toBeUndefined();
    expect(segmentAt(lane, 99_999)?.sessionId).toBe('c');
  });

  it('collapses repeated delivery modes', () => {
    expect(modeSequence(loop)).toEqual(['reliable', 'dvr']);
  });
});
