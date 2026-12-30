// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Cohort, FleetTimeline, Trend } from '../api/types.ts';

// ECharts needs a canvas, which jsdom does not have. The chart's frame (its
// empty text and overlay) is still rendered by TimeChart; only the canvas is
// stubbed.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const { FleetView } = await import('./FleetView.tsx');

// TH7: the fleet page is two server reads (timeline + trends) and an optional
// third (cohorts). These pin what is asked for and what each answer looks like.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const HOUR = 3600_000;
const now = Date.now();

function timeline(over: Partial<FleetTimeline> = {}): FleetTimeline {
  return {
    fromMs: now - 7 * 24 * HOUR,
    toMs: now,
    rows: [
      {
        broadcastKey: 'aaaaaaaaaaaaaaaa',
        fromMs: now - 3 * HOUR,
        toMs: 0,
        severity: 'bad',
        sessions: 3,
        viewers: 2,
        live: true,
        bands: [
          { fromMs: now - 2 * HOUR, toMs: now - HOUR, severity: 'bad' },
          { fromMs: now - HOUR, toMs: now - HOUR / 2, severity: 'ok' },
        ],
      },
      {
        broadcastKey: 'bbbbbbbbbbbbbbbb',
        fromMs: now - 6 * 24 * HOUR,
        toMs: now - 5 * 24 * HOUR,
        severity: 'ok',
        sessions: 1,
        viewers: 1,
        rollupOnly: true,
      },
    ],
    coverage: { rawFromMs: 0 },
    ...over,
  };
}

function trend(over: Partial<Trend> = {}): Trend {
  return {
    metric: 'receivedFps',
    groupBy: 'appVersion',
    stat: 'median',
    bucketMs: 86_400_000,
    series: [
      { group: '1.2.0', sessions: 40, points: [{ atMs: now - 2 * 24 * HOUR, value: 58, sessions: 20 }] },
      { group: '1.3.0', sessions: 30, points: [{ atMs: now - 24 * HOUR, value: 60, sessions: 30 }] },
    ],
    coverage: { rawFromMs: 0 },
    ...over,
  };
}

interface Bodies {
  timeline?: FleetTimeline | number;
  trend?: Trend | number;
  cohort?: Cohort | number;
}

function stub(bodies: Bodies = {}) {
  const answer = (b: unknown) =>
    typeof b === 'number'
      ? new Response('nope', { status: b })
      : new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('v1/fleet/timeline')) return answer(bodies.timeline ?? timeline());
    if (url.startsWith('v1/trends')) return answer(bodies.trend ?? trend());
    if (url.startsWith('v1/cohorts')) return answer(bodies.cohort ?? 404);
    return answer(404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const urls = (f: ReturnType<typeof stub>, prefix: string) =>
  f.mock.calls.map((c) => String((c as unknown[])[0])).filter((u) => u.startsWith(prefix));
const params = (u: string) => new URLSearchParams(u.split('?')[1] ?? '');

describe('FleetView', () => {
  it('asks for the timeline and the default trend, and draws one stripe per broadcast', async () => {
    const f = stub();
    render(<FleetView />);

    expect(await screen.findByText(/^2 broadcasts · 3 viewers · /)).toBeTruthy();
    const [tl] = urls(f, 'v1/fleet/timeline');
    expect(params(tl).get('since')).toBeTruthy();
    const [tr] = urls(f, 'v1/trends');
    expect(Object.fromEntries(params(tr))).toMatchObject({ metric: 'receivedFps', groupBy: 'appVersion', stat: 'median' });
    expect(document.title).toBe('fleet — gawk telemetry');

    // Each broadcast is a key and a track, both linking to its page.
    const track = screen.getByRole('link', { name: 'broadcast aaaaaaaaaaaaaaaa' });
    expect(track.getAttribute('href')).toBe('#/broadcast/aaaaaaaaaaaaaaaa');
    expect(screen.getByRole('link', { name: /^aaaaaaaaaaaa$/ }).getAttribute('href')).toBe('#/broadcast/aaaaaaaaaaaaaaaa');
    expect(screen.getByTitle('still live')).toBeTruthy();
    expect(screen.getByText('rollup').getAttribute('title')).toBe('Raw samples pruned — rollup only');
    expect(screen.getByText('2 viewers')).toBeTruthy();
    expect(screen.getByText('1 viewer')).toBeTruthy();

    // A degraded sub-span is painted inside its bar; an ok one is not.
    const bands = Array.from(track.querySelectorAll('[title]')).map((e) => e.getAttribute('title'));
    expect(bands).toHaveLength(1);
    expect(bands[0]).toMatch(/^bad /);

    // A daily bucket is said in words; the trend chart is labelled for its metric.
    expect(screen.getByText('one point per day')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'fleet trend of received fps' })).toBeTruthy();
  });

  it('hatches the range before the service existed and says what is not drawn', async () => {
    const tl = timeline({ rowsOmitted: 12, coverage: { rawFromMs: 0, rollupsFromMs: now - 3 * 24 * HOUR } });
    stub({ timeline: tl, trend: trend({ bucketMs: HOUR }) });
    render(<FleetView />);
    expect(await screen.findByText(/^data since /)).toBeTruthy();
    expect(screen.getByText(/12 further broadcast\(s\) are not drawn/)).toBeTruthy();
    expect(screen.getByText('one point per 1h 00m')).toBeTruthy();
  });

  it('says an empty store is unanswerable and an empty range is empty', async () => {
    stub({ timeline: timeline({ rows: [], coverage: { rawFromMs: 0, reason: 'none' } }), trend: trend({ series: [] }) });
    render(<FleetView />);
    expect(await screen.findByText(/nothing stored yet — the range is unanswerable/)).toBeTruthy();
    expect(screen.getByText('No rollups in this range.')).toBeTruthy();
    expect(screen.getByText('0 broadcasts · 0 viewers', { exact: false })).toBeTruthy();
    cleanup();

    stub({ timeline: timeline({ rows: [] }) });
    render(<FleetView />);
    expect(await screen.findByText('No broadcasts in this range.')).toBeTruthy();
  });

  it('shows a loading state, then the error a failed read gives', async () => {
    stub({ timeline: 503 });
    render(<FleetView />);
    // Both halves say they are loading rather than drawing an empty frame.
    expect(screen.getAllByText('Loading…')).toHaveLength(2);
    expect(await screen.findByText('HTTP 503')).toBeTruthy();
  });

  it('draws a range of only thin buckets as a claim of nothing, and suggests a wider query', async () => {
    const thin = trend({
      series: [{ group: '', sessions: 3, points: [{ atMs: now - HOUR, value: 12, sessions: 3, thin: true }] }],
    });
    stub({ trend: thin });
    render(<FleetView />);
    expect(await screen.findByText(/Every bucket in this range holds fewer than 5 sessions/)).toBeTruthy();
    const overlay = screen.getByText(/Every bucket in this range/);
    expect(overlay.textContent).toMatch(/Try all together or a longer range\.$/);
    cleanup();

    // Ungrouped and already at the widest range: nothing left to suggest.
    window.location.hash = '#/fleet?range=90d&groupBy=';
    stub({ trend: thin });
    render(<FleetView />);
    const o2 = await screen.findByText(/Every bucket in this range/);
    expect(o2.textContent).not.toMatch(/Try/);
    cleanup();

    // Ungrouped at a shorter range: only the range is worth widening.
    window.location.hash = '#/fleet?groupBy=';
    stub({ trend: thin });
    render(<FleetView />);
    const o3 = await screen.findByText(/Every bucket in this range/);
    expect(o3.textContent).toMatch(/ Try a longer range\.$/);
  });

  it('re-queries the trend when the metric, grouping, statistic or range changes', async () => {
    window.location.hash = '#/fleet';
    const f = stub();
    render(<FleetView />);
    await screen.findByText(/^2 broadcasts/);

    fireEvent.change(screen.getByLabelText('metric'), { target: { value: 'stalls' } });
    await waitFor(() => expect(params(urls(f, 'v1/trends').at(-1)!).get('metric')).toBe('stalls'));
    expect(window.location.hash).toContain('metric=stalls');
    expect(screen.getByRole('img', { name: 'fleet trend of stalls' })).toBeTruthy();

    fireEvent.click(within(screen.getByRole('group', { name: 'Statistic' })).getByRole('button', { name: 'p95' }));
    await waitFor(() => expect(params(urls(f, 'v1/trends').at(-1)!).get('stat')).toBe('p95'));
    expect(screen.getByRole('button', { name: 'p95' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.change(screen.getByLabelText('grouped by'), { target: { value: 'browser' } });
    await waitFor(() => expect(params(urls(f, 'v1/trends').at(-1)!).get('groupBy')).toBe('browser'));

    const before = urls(f, 'v1/fleet/timeline').length;
    fireEvent.click(screen.getByRole('button', { name: '90d' }));
    await waitFor(() => expect(urls(f, 'v1/fleet/timeline').length).toBeGreaterThan(before));
    const since = Date.parse(params(urls(f, 'v1/fleet/timeline').at(-1)!).get('since')!);
    expect(Date.now() - since).toBeGreaterThan(89 * 24 * HOUR);
  });

  it('compares two cohorts once both are picked, stating the sample sizes', async () => {
    window.location.hash = '#/fleet';
    const cohort: Cohort = {
      metric: 'receivedFps',
      stat: 'median',
      a: { label: '1.2.0', value: 58.04, sessions: 1, thin: true },
      b: { label: '1.3.0', value: 60.5, sessions: 30 },
      delta: 2.46,
      ratio: 1.042,
      note: 'cohort A is thin',
      coverage: { rawFromMs: 0 },
    };
    const f = stub({ cohort });
    render(<FleetView />);

    const a = await screen.findByLabelText('Cohort A');
    expect(within(a).getAllByRole('option').map((o) => o.textContent)).toEqual(['—', '1.2.0', '1.3.0']);
    fireEvent.change(a, { target: { value: '1.2.0' } });
    // Only one arm picked: nothing is asked.
    expect(urls(f, 'v1/cohorts')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Cohort B'), { target: { value: '1.3.0' } });
    await waitFor(() => expect(urls(f, 'v1/cohorts')).toHaveLength(1));
    expect(Object.fromEntries(params(urls(f, 'v1/cohorts')[0]))).toMatchObject({
      a: '1.2.0',
      b: '1.3.0',
      groupBy: 'appVersion',
      metric: 'receivedFps',
      stat: 'median',
    });

    expect(await screen.findByText('+2.5')).toBeTruthy();
    expect(screen.getByText('4%')).toBeTruthy();
    expect(screen.getByText('58.0')).toBeTruthy();
    expect(screen.getByText('60.5')).toBeTruthy();
    expect(screen.getByText('1 session · thin')).toBeTruthy();
    expect(screen.getByText('30 sessions')).toBeTruthy();
    expect(screen.getByText('cohort A is thin')).toBeTruthy();
  });

  it('drops the comparison when the cohort read fails', async () => {
    window.location.hash = '#/fleet?a=1.2.0&b=1.3.0';
    const f = stub({ cohort: 500 });
    render(<FleetView />);
    await waitFor(() => expect(urls(f, 'v1/cohorts')).toHaveLength(1));
    await screen.findByLabelText('Cohort A');
    expect(screen.queryByText(/· median received fps/)).toBeNull();
  });
});
