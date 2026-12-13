// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Annotation, BroadcastDetail, Lane, Meta, Report } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useMetaStore } from '../state/metaStore.ts';

// The broadcast page against the real API client and a stubbed fetch: the
// request it makes, its failure states, the live refresh and the tags a lane
// carries. (BroadcastView.test.tsx pins the page-switch and reconnect-loop
// behaviour against a mocked client.)

// ECharts needs a canvas, which jsdom does not have.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const { BroadcastView } = await import('./BroadcastView.tsx');

const KEY = 'aaaaaaaaaaaa';
const FROM = Date.UTC(2026, 10, 3, 12, 0, 0);

function detail(over: Partial<BroadcastDetail> = {}): BroadcastDetail {
  return {
    broadcastKey: KEY,
    fromMs: FROM,
    toMs: FROM + 600_000,
    live: false,
    lanes: [
      {
        kind: 'broadcaster',
        sessionId: '111111111111111111111111',
        severity: 'ok',
        startedAtMs: FROM,
        cadenceMs: 2000,
        primary: 'sentFps',
        unit: 'fps',
        browser: 'Chrome',
        os: 'Windows',
        appVersion: '2.4.0',
        points: [{ atMs: FROM + 1000, value: 60 }],
      },
      { kind: 'relay', severity: 'ok', startedAtMs: FROM, cadenceMs: 5000 },
    ],
    coverage: { rawFromMs: 0 },
    ...over,
  };
}

const META: Meta = {
  retentionDays: 14,
  rawFromMs: 0,
  scrapeIntervalMs: 5000,
  annotations: false,
  sql: false,
  resolve: false,
  streamIntervalMs: 1000,
  serverNowMs: Date.now(),
};

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });

let notes: Annotation[] = [];

function stub(body: () => Response = () => json(detail()), diagnose: () => Response = () => new Response('', { status: 404 })) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('v1/annotations')) return json(notes);
    if (url.startsWith(`v1/broadcasts/${KEY}/diagnose`)) return diagnose();
    if (url.startsWith(`v1/broadcasts/${KEY}`)) return body();
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const broadcastReads = (m: ReturnType<typeof stub>) =>
  m.mock.calls.map((c) => String((c as unknown[])[0])).filter((u) => /^v1\/broadcasts\/[0-9a-f]{12}\?/.test(u));

beforeEach(() => {
  window.matchMedia = ((q: string) =>
    ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useLiveStore.setState({ paused: false });
  useMetaStore.setState({ meta: null });
  notes = [];
});

describe('BroadcastView against the read API', () => {
  it('reads the last seven days of the broadcast and heads the page with it', async () => {
    const fetchMock = stub();
    render(<BroadcastView broadcastKey={KEY} />);
    expect(screen.getByText(/Assembling the lanes/)).toBeTruthy();
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(`Broadcast ${KEY}`);
    const since = new URLSearchParams(broadcastReads(fetchMock)[0].split('?')[1]).get('since')!;
    expect(Math.abs(Date.now() - Date.parse(since) - 7 * 86_400_000)).toBeLessThan(60_000);
    expect(document.title).toBe('broadcast aaaaaaaa — gawk telemetry');
    expect(screen.getByRole('link', { name: 'sessions in history →' }).getAttribute('href')).toBe(`#/history?broadcast=${KEY}`);
    expect(screen.getByText(/0 viewers/)).toBeTruthy();
    expect(screen.queryByText('LIVE')).toBeNull();
  });

  it('says a malformed key is not a broadcast key, without a request', () => {
    const fetchMock = stub();
    render(<BroadcastView broadcastKey="zzz" />);
    expect(screen.getByText('“zzz” is not a broadcast key (12 hex characters).')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows a failed read as an error', async () => {
    stub(() => new Response('', { status: 502 }));
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText('HTTP 502')).toBeTruthy();
  });

  it('heads the page with the broadcast verdict when there is one', async () => {
    const report: Report = {
      subject: KEY,
      scope: 'broadcast',
      healthy: false,
      findings: [{ id: 'relay-shed', verdict: 'the relay shed GOPs for two viewers', severity: 'warn' }],
    };
    stub(undefined, () => json(report));
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText('the relay shed GOPs for two viewers')).toBeTruthy();
    expect(screen.getByText('Broadcast verdict')).toBeTruthy();
  });

  it('tags each lane with what it is: client, version, cadence, PoP, legs and clock', async () => {
    const viewer: Lane = {
      kind: 'viewer',
      sessionId: '222222222222222222222222',
      severity: 'warn',
      startedAtMs: FROM + 60_000,
      endedAtMs: FROM + 300_000,
      cadenceMs: 2000,
      clockOffsetMs: 3000,
      pop: 'hel1',
      playbackPreset: 'mystery',
      verdict: 'stalled once',
      legs: [
        { member: 0, n: 2, pod: 'pod-a', role: 'edge', points: [{ atMs: FROM + 70_000, value: 3 }], datagramsDropped: 1200 },
        { member: 1, n: 2, pod: 'pod-b' },
      ],
      legsOmitted: 3,
    };
    stub(() =>
      json(
        detail({
          lanes: [...detail().lanes, viewer],
          lanesOmitted: 1,
          rehomes: [{ atMs: FROM + 120_000, toPod: 'pod-c', toRole: 'origin' }],
        }),
      ),
    );
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText('Chrome / Windows')).toBeTruthy();
    expect(screen.getByText('2.4.0')).toBeTruthy();
    expect(screen.getAllByText('every 2s').length).toBeGreaterThan(0);
    expect(screen.getByText('PoP hel1')).toBeTruthy();
    // An unknown preset id is shown as sent.
    expect(screen.getByText('mystery')).toBeTruthy();
    expect(screen.getByText('striped ×2 · 2 pods')).toBeTruthy();
    expect(screen.getByText('clock −3s')).toBeTruthy();
    expect(screen.getByText(/stalled once/)).toBeTruthy();

    // The legs hang under their viewer, and what is not drawn is said.
    expect(screen.getByText('leg 1 / 2')).toBeTruthy();
    expect(screen.getByText('pod-a · edge')).toBeTruthy();
    expect(screen.getByText(/1,200 in all/)).toBeTruthy();
    expect(screen.getByText('no stored series for this leg')).toBeTruthy();
    expect(screen.getByText('+3 older leg sessions not drawn')).toBeTruthy();
    expect(screen.getByText(/1 further participant is not drawn/)).toBeTruthy();

    // Lanes with nothing to draw say why, in their own terms.
    expect(screen.getByText('No relay observation of this broadcast.')).toBeTruthy();
    expect(screen.getByText('No client samples; its relay figures are on the PoP.')).toBeTruthy();
    expect(within(screen.getByLabelText('Legend')).getByText('stripe leg')).toBeTruthy();
  });

  it('says a never-reporting viewer and a pruned lane plainly', async () => {
    stub(() =>
      json(
        detail({
          lanes: [
            { kind: 'viewer', sessionId: '333333333333333333333333', severity: 'unknown', startedAtMs: FROM, cadenceMs: 2000 },
            { kind: 'viewer', sessionId: '444444444444444444444444', severity: 'unknown', startedAtMs: FROM, cadenceMs: 2000, rollupOnly: true },
          ],
        }),
      ),
    );
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText(/Never reported — the relay carries it/)).toBeTruthy();
    expect(screen.getByText('Raw samples pruned — the rollup and its verdict remain.')).toBeTruthy();
    expect(screen.getByText(/2 viewers/)).toBeTruthy();
  });

  it('keeps re-reading a live broadcast until paused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = stub(() => json(detail({ live: true })));
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText('LIVE')).toBeTruthy();
    expect(screen.getByText(/→ now/)).toBeTruthy();
    const before = broadcastReads(fetchMock).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(broadcastReads(fetchMock).length).toBe(before + 1);
    act(() => useLiveStore.setState({ paused: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(broadcastReads(fetchMock).length).toBe(before + 1);
  });

  it('moves focus to the note box from “add note” and lists the broadcast’s notes', async () => {
    notes = [{ id: 'n1', createdAtMs: FROM, atMs: FROM + 5000, broadcastKey: KEY, text: 'switched to wired' }];
    const fetchMock = stub();
    useMetaStore.setState({ meta: { ...META, annotations: true } });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<BroadcastView broadcastKey={KEY} />);
    expect(await screen.findByText('switched to wired')).toBeTruthy();
    expect(fetchMock.mock.calls.map((c) => String((c as unknown[])[0]))).toContain(`v1/annotations?broadcast=${KEY}`);
    fireEvent.click(screen.getByRole('button', { name: 'add note' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Note text'));
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  });
});
