// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BroadcastDetail } from '../api/types.ts';

// ECharts needs a canvas, which jsdom does not have; the charts are not what
// this test is about.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const pending: Record<string, (d: BroadcastDetail) => void> = {};
vi.mock('../api/client.ts', () => ({
  fetchBroadcast: (key: string) => new Promise<BroadcastDetail>((resolve) => (pending[key] = resolve)),
  fetchBroadcastDiagnose: () => new Promise(() => {}),
  fetchAnnotations: () => Promise.resolve([]),
}));

// jsdom has no matchMedia; the page asks it whether it is on a phone.
window.matchMedia ??= ((q: string) =>
  ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);

const { BroadcastView } = await import('./BroadcastView.tsx');

afterEach(cleanup);

const detail = (key: string): BroadcastDetail => ({
  broadcastKey: key,
  fromMs: 1_000_000,
  toMs: 2_000_000,
  live: false,
  lanes: [{ kind: 'relay', severity: 'ok', startedAtMs: 1_000_000, cadenceMs: 5000, points: [{ atMs: 1_500_000, value: 30 }] }],
  coverage: { rawFromMs: 0 },
});

// Moving from one broadcast to another reused the page with the OLD
// broadcast's lanes under the new heading until the new fetch landed, and
// its charts at the old zoom (round-3 review). The page now shows that it
// is loading the new one, and the lanes it then draws are a fresh stack.
describe('BroadcastView', () => {
  it('does not show the last broadcast’s lanes while the next one loads', async () => {
    const { rerender } = render(<BroadcastView broadcastKey="aaaaaaaaaaaa" />);
    pending.aaaaaaaaaaaa(detail('aaaaaaaaaaaa'));
    expect(await screen.findByText('aaaaaaaaaaaa')).toBeTruthy();

    rerender(<BroadcastView broadcastKey="bbbbbbbbbbbb" />);
    expect(await screen.findByText(/Assembling the lanes/)).toBeTruthy();
    expect(screen.queryByText('aaaaaaaaaaaa')).toBeNull();
  });

  // A viewer lane names the preset the viewer chose, in the viewer's own
  // words: deliveryMode alone reads "datagrams" for both Lowest latency and
  // Balanced.
  it('tags a viewer lane with its chosen playback preset', async () => {
    render(<BroadcastView broadcastKey="cccccccccccc" />);
    const d = detail('cccccccccccc');
    d.lanes.push(
      { kind: 'viewer', sessionId: 'v1', severity: 'ok', startedAtMs: 1_000_000, cadenceMs: 2000, deliveryMode: 'datagrams', playbackPreset: 'lowest' },
      { kind: 'viewer', sessionId: 'v2', severity: 'ok', startedAtMs: 1_000_000, cadenceMs: 2000, deliveryMode: 'reliable', playbackPreset: 'custom' },
    );
    pending.cccccccccccc(d);
    expect(await screen.findByText('Lowest latency')).toBeTruthy();
    expect(screen.getByText('Custom')).toBeTruthy();
  });

  // One viewer reconnecting over and over is ONE lane: its session count and
  // loop are on the label, the header counts it once, and the relay's drops
  // for it hang underneath (8bac8416ded2 drew it as eighteen viewers).
  it('draws a reconnect loop as one participant with the relay under it', async () => {
    const segs = Array.from({ length: 6 }, (_, i) => ({
      sessionId: `c00000000000000000000${i}00`,
      startedAtMs: 1_100_000 + i * 9_600,
      endedAtMs: 1_107_000 + i * 9_600,
      deliveryMode: 'reliable',
      severity: 'bad' as const,
      endReason: i < 5 ? 'no keyframe for Nms while frames are still arriving (stream path stalled)' : undefined,
    }));
    const d = detail('cccccccccccc');
    d.lanes = [
      {
        kind: 'viewer',
        sessionId: segs[5].sessionId,
        severity: 'bad',
        verdict: 'reconnect loop: 6 sessions',
        startedAtMs: segs[0].startedAtMs,
        endedAtMs: segs[5].endedAtMs,
        cadenceMs: 2000,
        deliveryMode: 'reliable',
        chain: 'linked',
        sessions: 6,
        segments: segs,
        loop: { fromMs: segs[0].startedAtMs, toMs: segs[5].endedAtMs, sessions: 6, reason: segs[0].endReason, reasonCount: 5 },
        relay: { unit: 'relay drops/s', pods: ['pod-e (edge)'], dropped: 2400, keyframesDropped: 24, gopsShed: 12, peakQueueDepth: 900 },
        points: [{ atMs: 1_102_000, value: 2 }],
      },
      ...d.lanes,
    ];
    render(<BroadcastView broadcastKey="cccccccccccc" />);
    pending.cccccccccccc(d);
    expect(await screen.findByText('6 sessions')).toBeTruthy();
    expect(screen.getByText('reconnect loop ×6')).toBeTruthy();
    expect(screen.getByText(/1 viewer \(6 sessions\)/)).toBeTruthy();
    expect(screen.getByText('relay → viewer')).toBeTruthy();
    expect(screen.getByText('pod-e (edge)')).toBeTruthy();
    expect(screen.getByText(/12 GOPs shed/)).toBeTruthy();
  });
});
