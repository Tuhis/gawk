import { describe, expect, it } from 'vitest';

import type { HistoryRow } from '../api/types.ts';
import {
  callSessionKind,
  callSpan,
  cameraCell,
  facesCell,
  groupByParticipant,
  isCallRoom,
  mediaTag,
  median,
  screensCell,
  sessionLabel,
  topVerdict,
  voiceCell,
} from './calls.ts';

// R93 (docs/97 D12, D14): a call's sessions grouped by the person (chain)
// that opened them, numbered in join order. Pure; the view renders these.

function row(over: Partial<HistoryRow> & Pick<HistoryRow, 'sessionId' | 'role'>): HistoryRow {
  return {
    broadcastKey: 'aaaaaaaaaaaa',
    severity: 'ok',
    stalls: 0,
    reconnects: 0,
    relayCoverage: 'none',
    findings: 0,
    roomKey: '0a1b2c3d4e5f',
    startedAtMs: 1000,
    durationMs: 60_000,
    ...over,
  };
}

describe('callSessionKind / mediaTag', () => {
  it('tells a call session, a camera, a face and a screen apart', () => {
    expect(callSessionKind(row({ sessionId: 'a', role: 'participant', media: 'call' }))).toBe('call');
    expect(callSessionKind(row({ sessionId: 'a', role: 'broadcaster', media: 'camera' }))).toBe('camera');
    expect(callSessionKind(row({ sessionId: 'a', role: 'viewer', media: 'camera' }))).toBe('face');
    expect(callSessionKind(row({ sessionId: 'a', role: 'viewer' }))).toBe('screen');
    expect(callSessionKind(row({ sessionId: 'a', role: 'broadcaster' }))).toBe('other');
    expect(mediaTag('viewer', 'camera')).toBe('face');
    expect(mediaTag('broadcaster', 'camera')).toBe('camera');
    expect(mediaTag('participant', 'call')).toBe('call');
    expect(mediaTag('viewer', undefined)).toBeUndefined();
  });
});

describe('isCallRoom', () => {
  it('is true only when a session is a call, a camera or a face', () => {
    expect(isCallRoom([row({ sessionId: 'a', role: 'viewer' }), row({ sessionId: 'b', role: 'broadcaster' })])).toBe(false);
    expect(isCallRoom([row({ sessionId: 'a', role: 'viewer', media: 'camera' })])).toBe(true);
    expect(isCallRoom([row({ sessionId: 'a', role: 'participant', media: 'call' })])).toBe(true);
    expect(isCallRoom([])).toBe(false);
  });
});

describe('groupByParticipant', () => {
  const rows = [
    // Server order is newest first; join order is what numbers people.
    row({ sessionId: 's-late-call', role: 'participant', media: 'call', chainId: 'cccccccccccc', startedAtMs: 5000 }),
    row({ sessionId: 's-unchained', role: 'viewer', startedAtMs: 4000 }),
    row({ sessionId: 's-first-face', role: 'viewer', media: 'camera', chainId: 'aaaaaaaaaaaa', startedAtMs: 3000, severity: 'warn' }),
    row({ sessionId: 's-first-call', role: 'participant', media: 'call', chainId: 'aaaaaaaaaaaa', startedAtMs: 1000 }),
    row({ sessionId: 's-unchained-2', role: 'viewer', media: 'camera', startedAtMs: 4500 }),
  ];

  it('numbers participants in join order and keeps a chain together', () => {
    const ps = groupByParticipant(rows);
    expect(ps.map((p) => [p.n, p.key])).toEqual([
      [1, 'aaaaaaaaaaaa'],
      [2, 's-unchained'],
      [3, 's-unchained-2'],
      [4, 'cccccccccccc'],
    ]);
    expect(ps[0].rows.map((r) => r.sessionId)).toEqual(['s-first-call', 's-first-face']);
    expect(ps[0].severity).toBe('warn');
    expect(ps[0].firstStartMs).toBe(1000);
  });

  it('makes each unchained session its own participant', () => {
    const ps = groupByParticipant(rows);
    expect(ps.filter((p) => p.rows.length === 1 && !p.rows[0].chainId)).toHaveLength(2);
  });

  it('spans first start to last end, open while live', () => {
    const ps = groupByParticipant([
      row({ sessionId: 'a', role: 'participant', media: 'call', chainId: 'x', startedAtMs: 1000, endedAtMs: 9000 }),
      row({ sessionId: 'b', role: 'viewer', media: 'camera', chainId: 'x', startedAtMs: 2000, endedAtMs: 7000 }),
      row({ sessionId: 'c', role: 'viewer', media: 'camera', chainId: 'y', startedAtMs: 3000, live: true }),
    ]);
    expect(ps[0].lastEndMs).toBe(9000);
    expect(ps[1].live).toBe(true);
    expect(ps[1].lastEndMs).toBeUndefined();
    expect(callSpan(ps.flatMap((p) => p.rows))).toMatchObject({ fromMs: 1000, live: true });
  });

  it('is empty for no rows', () => {
    expect(groupByParticipant([])).toEqual([]);
  });
});

describe('summary cells', () => {
  it('voice: concealment, delay, stalls and state from the call session', () => {
    const c = voiceCell([
      row({
        sessionId: 'a',
        role: 'participant',
        media: 'call',
        // As the backend builds a call row: stalls is a video counter and
        // reads 0; voice stalls come as a total in milliseconds.
        stalls: 0,
        metrics: { voiceConcealedPct: 6.2, voiceDelayMs: 148, voiceHeardMs: 500_000, voiceStallMs: 1240 },
        labels: { voice: 'listening' },
      }),
    ]);
    expect(c).toEqual({ value: '6.2 % concealed', sub: 'delay p50 148 ms · 1.2 s stalled · listening only', tone: 'warn' });
  });

  it('voice: stall time under a second in ms, and none said plainly', () => {
    const at = (voiceStallMs: number) =>
      voiceCell([
        row({ sessionId: 'a', role: 'participant', media: 'call', metrics: { voiceConcealedPct: 0.1, voiceStallMs } }),
      ]).sub;
    expect(at(320)).toBe('320 ms stalled');
    expect(at(0)).toBe('no stalls');
  });

  it('voice: a dash with no call session, off when the voice was off', () => {
    expect(voiceCell([row({ sessionId: 'a', role: 'viewer' })])).toMatchObject({ value: '—', none: true });
    expect(voiceCell([row({ sessionId: 'a', role: 'participant', media: 'call', labels: { voice: 'off' } })])).toMatchObject({
      value: 'off',
      none: true,
    });
  });

  it('camera: codec, rate, encode, resolution, swaps — or off', () => {
    expect(cameraCell([])).toMatchObject({ value: 'off', sub: '—', none: true });
    expect(
      cameraCell([
        row({
          sessionId: 'a',
          role: 'broadcaster',
          media: 'camera',
          metrics: { sentFps: 29.8, encodeLatencyMs: 9 },
          labels: { codec: 'avc1', resolution: '640x360' },
        }),
      ]),
    ).toEqual({ value: 'avc1 · 30 fps', sub: 'encode p50 9 ms · 640×360 · no codec swap', tone: undefined });
    expect(
      cameraCell([
        row({
          sessionId: 'a',
          role: 'broadcaster',
          media: 'camera',
          metrics: { sentFps: 24, swaps: 2 },
          labels: { codec: 'vp8', codecSwaps: 'avc1->vp09, vp09->vp8' },
        }),
      ]),
    ).toEqual({ value: 'vp8 · 24 fps', sub: 'swapped avc1 → vp09, vp09 → vp8', tone: 'warn' });
  });

  it('faces: count, median, worst and reconnects — or none', () => {
    expect(facesCell([])).toMatchObject({ value: 'none', none: true });
    const c = facesCell([
      row({ sessionId: 'a', role: 'viewer', media: 'camera', reconnects: 1, metrics: { decodedFps: 29.1 } }),
      row({ sessionId: 'b', role: 'viewer', media: 'camera', metrics: { decodedFps: 12 } }),
    ]);
    expect(c).toEqual({ value: '2 · 21 fps', sub: 'worst 12 fps · 1 reconnect', tone: 'warn' });
  });

  it('screens: count, rendered rate, glass p50 and stalls — or none', () => {
    expect(screensCell([row({ sessionId: 'a', role: 'participant', media: 'call' })])).toMatchObject({ value: 'none' });
    const c = screensCell([
      row({ sessionId: 'a', role: 'viewer', stalls: 0, metrics: { renderedFps: 59.6, receivedFps: 60, capToRenderMs: 71 } }),
    ]);
    expect(c).toEqual({ value: '1 · 60 fps', sub: 'glass p50 71 ms · 0 stalls' });
  });

  it('top verdict is the worst session with a finding', () => {
    expect(topVerdict([row({ sessionId: 'a', role: 'viewer', verdict: 'fine' })])).toBeUndefined();
    expect(
      topVerdict([
        row({ sessionId: 'a', role: 'viewer', severity: 'warn', findings: 1, verdict: 'slow face' }),
        row({ sessionId: 'b', role: 'participant', media: 'call', severity: 'bad', findings: 1, verdict: 'voice concealed' }),
      ]),
    ).toEqual({ severity: 'bad', verdict: 'voice concealed' });
    expect(
      topVerdict([
        row({ sessionId: 'b', role: 'participant', media: 'call', severity: 'warn', findings: 1,
          verdict: 'voice concealed', topFinding: 'voice-concealment' }),
      ])?.rule,
    ).toBe('voice-concealment');
  });

  it('labels a session link by kind and four hex', () => {
    expect(sessionLabel(row({ sessionId: '8c1e00000000000000000000', role: 'participant', media: 'call' }))).toBe('call 8c1e…');
    expect(sessionLabel(row({ sessionId: '2c1100000000000000000000', role: 'viewer' }))).toBe('screen 2c11…');
  });

  it('median', () => {
    expect(median([])).toBeUndefined();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
});
