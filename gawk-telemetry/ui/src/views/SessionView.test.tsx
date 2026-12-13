// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Comparison, DipReport, FieldDoc, Meta, Report, Timeline } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useMetaStore } from '../state/metaStore.ts';

// ECharts needs a canvas, which jsdom does not have; the charts' option-building
// is covered by stackOption's own tests. What this file pins is the page around
// them: what is asked for, what is said, and what the buttons do.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const { SessionView } = await import('./SessionView.tsx');

const ID = '0123456789abcdef01234567';
const START = Date.UTC(2026, 10, 3, 12, 0, 0);

const fields: FieldDoc[] = [
  { name: 'renderedFps', roles: ['viewer'], semantic: 'gauge', unit: 'fps' },
  { name: 'decodeMs', roles: ['viewer'], semantic: 'gauge', unit: 'ms' },
  { name: 'droppedFrames', roles: ['viewer'], semantic: 'counter', unit: 'frames' },
  { name: 'lossPct', roles: ['viewer'], semantic: 'gauge', unit: '%' },
  { name: 'width', roles: ['viewer'], semantic: 'gauge', unit: 'px' },
  { name: 'documentHidden', roles: ['viewer'], semantic: 'bool' },
];

const meta: Meta = {
  retentionDays: 14,
  rawFromMs: START + 86_400_000,
  scrapeIntervalMs: 5000,
  annotations: false,
  sql: false,
  resolve: false,
  streamIntervalMs: 1000,
  serverNowMs: Date.now(),
};

function timeline(over: Partial<Timeline> = {}): Timeline {
  return {
    sessionId: ID,
    role: 'viewer',
    fields: ['tMs', 'renderedFps', 'decodeMs', 'droppedFrames', 'lossPct', 'width', 'documentHidden', 'neverSet'],
    points: [
      { tMs: 0, renderedFps: 60, decodeMs: 4, droppedFrames: 0, lossPct: 0, width: 1920, documentHidden: 0 },
      { tMs: 2000, renderedFps: 58, decodeMs: 5, droppedFrames: 1, lossPct: 0.5, width: 1920, documentHidden: 1 },
      { tMs: 4000, renderedFps: 12, decodeMs: 6, droppedFrames: 3, lossPct: 2, width: 1920, documentHidden: 0 },
    ],
    events: [{ kind: 'event', tMs: 2000, event: 'visibility' }],
    downsampled: false,
    totalSamples: 3,
    config: { codec: 'avc1.640028', deliveryMode: 'datagrams', empty: '' },
    startedAtMs: START,
    endedAtMs: START + 4000,
    broadcastKey: 'aaaaaaaaaaaa',
    roomKey: 'bbbbbbbbbbbb',
    live: false,
    ...over,
  };
}

const report: Report = {
  subject: ID,
  scope: 'session',
  healthy: false,
  findings: [{ id: 'render-collapse', verdict: 'rendered fps collapsed', severity: 'bad' }],
  passed: [],
};

const compare: Comparison = {
  sessionId: ID,
  class: 'viewer · chrome',
  deltas: { renderedFps: { session: 43.3, fleet: 59.9 } },
  note: 'against 812 sessions',
};

interface Routes {
  session?: () => Response;
  diagnose?: () => Response;
  compare?: () => Response;
  dips?: () => Response;
}

const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function stub(r: Routes = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/diagnose')) return (r.diagnose ?? (() => ok(report)))();
    if (url.includes('/compare')) return (r.compare ?? (() => ok(compare)))();
    if (url.includes('/dips')) return (r.dips ?? (() => new Response('', { status: 404 })))();
    if (url.startsWith('v1/sessions/')) return (r.session ?? (() => ok(timeline())))();
    if (url.startsWith('v1/annotations')) return ok([]);
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const urls = (m: ReturnType<typeof stub>) => m.mock.calls.map((c) => String((c as unknown[])[0]));

beforeEach(() => {
  useMetaStore.setState({ meta, fields });
  window.location.hash = `#/session/${ID}`;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useMetaStore.setState({ meta: null, fields: [] });
  useLiveStore.setState({ paused: false });
  window.location.hash = '';
});

describe('SessionView', () => {
  it('asks for the detailed timeline, the verdict, the comparison and the dips', async () => {
    const fetchMock = stub();
    render(<SessionView sessionId={ID} />);
    expect(screen.getByText('Reading the session…')).toBeTruthy();
    await screen.findByRole('heading', { level: 1 });
    const u = urls(fetchMock);
    expect(u).toContain(`v1/sessions/${ID}?detail=1&points=600`);
    expect(u).toContain(`v1/sessions/${ID}/diagnose`);
    expect(u).toContain(`v1/sessions/${ID}/compare`);
    expect(u).toContain(`v1/sessions/${ID}/dips`);
    expect(document.title).toBe('session 01234567 — gawk telemetry');
  });

  it('heads the page with the role, the worst finding and links to its broadcast and room', async () => {
    stub();
    render(<SessionView sessionId={ID} />);
    const h1 = await screen.findByRole('heading', { level: 1 });
    expect(h1.textContent).toBe(`Viewer ${ID}`);
    expect(screen.getByRole('link', { name: /broadcast aaaaaaaa/ }).getAttribute('href')).toBe('#/broadcast/aaaaaaaaaaaa');
    expect(screen.getByRole('link', { name: /room bbbbbbbb/ }).getAttribute('href')).toBe('#/room/bbbbbbbbbbbb');
    // An ended session is not drawn as live.
    expect(screen.queryByText('LIVE')).toBeNull();
    expect(await screen.findByText('rendered fps collapsed')).toBeTruthy();
    expect(screen.getByText(/· 4s ·/)).toBeTruthy();
    expect(screen.getByText(/3 samples/)).toBeTruthy();
  });

  it('groups fields into charts by unit, titled by the question they answer, four open', async () => {
    stub();
    render(<SessionView sessionId={ID} />);
    const tl = await screen.findByRole('region', { name: 'Timeline' });
    const titles = within(tl)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent);
    // Fixed unit order first (fps, ms, frames, %), the rest behind a button.
    expect(titles).toEqual([
      'Did frames arrive, decode and render?',
      'How long did each step take?',
      'Were frames dropped or queued?',
      'How much was lost?',
    ]);
    // A field with no value anywhere draws nothing.
    expect(within(tl).queryByText(/neverSet/)).toBeNull();
    // The legend reads each series' last value when no crosshair is placed.
    expect(within(tl).getByText('renderedFps').textContent).toContain('12');

    fireEvent.click(within(tl).getByRole('button', { name: /show 2 more charts \(px, flags\)/ }));
    expect(
      within(tl)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(expect.arrayContaining(['At what resolution?', 'Flags and states']));
    fireEvent.click(within(tl).getByRole('button', { name: 'show the main charts only' }));
    expect(within(tl).getAllByRole('heading', { level: 3 })).toHaveLength(4);

    // A background-tab span is explained, not left as an unexplained collapse.
    expect(within(tl).getByText(/Hatched spans are where this tab was in the background/)).toBeTruthy();
  });

  it('titles a broadcaster’s fps chart as the send side', async () => {
    stub({ session: () => ok(timeline({ role: 'broadcaster', fields: ['tMs', 'renderedFps'] })) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByRole('heading', { name: 'Were frames captured, encoded and sent?' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /more chart/ })).toBeNull();
  });

  it('shows the identity and configuration, with an empty value drawn as a dash', async () => {
    stub();
    render(<SessionView sessionId={ID} />);
    const id = await screen.findByRole('region', { name: 'Identity and configuration' });
    expect(within(id).getByText('avc1.640028')).toBeTruthy();
    expect(within(id).getByText('datagrams')).toBeTruthy();
    const empty = within(id).getByText('empty');
    expect(empty.nextElementSibling?.textContent).toBe('—');
  });

  it('compares the session with its fleet median', async () => {
    stub();
    render(<SessionView sessionId={ID} />);
    const cmp = await screen.findByRole('region', { name: 'Against the fleet median' });
    expect(within(cmp).getByText('viewer · chrome')).toBeTruthy();
    expect(within(cmp).getByText('43.3')).toBeTruthy();
    expect(within(cmp).getByText('vs 59.9')).toBeTruthy();
    expect(within(cmp).getByText('against 812 sessions')).toBeTruthy();
  });

  it('leaves the comparison out when it fails or has nothing to compare', async () => {
    stub({ compare: () => ok({ ...compare, deltas: {} }) });
    render(<SessionView sessionId={ID} />);
    await screen.findByRole('region', { name: 'Identity and configuration' });
    expect(screen.queryByRole('region', { name: 'Against the fleet median' })).toBeNull();
  });

  it('says a mistyped id is not a session id, without asking the server for it', async () => {
    const fetchMock = stub();
    render(<SessionView sessionId="nope" />);
    expect(await screen.findByText('“nope” is not a session id (24 hex characters).')).toBeTruthy();
    expect(urls(fetchMock).some((u) => u.startsWith('v1/sessions/nope?'))).toBe(false);
    expect(screen.getByRole('link', { name: 'Browse history →' }).getAttribute('href')).toBe('#/history');
  });

  it('says an unknown session is unknown, not pruned', async () => {
    stub({ session: () => new Response('', { status: 404 }) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText(/No such session\. It may never have reported/)).toBeTruthy();
  });

  it('maps a 400 to the id message and shows any other failure as it is', async () => {
    stub({ session: () => new Response('', { status: 400 }) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText(/is not a session id/)).toBeTruthy();
    cleanup();
    stub({ session: () => new Response('', { status: 503 }) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText('HTTP 503')).toBeTruthy();
  });

  it('reads a pruned session as rollup-only rather than as empty charts', async () => {
    stub({ session: () => ok(timeline({ totalSamples: 0, points: [], events: [] })) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText(/Raw samples for this session have been pruned — it started before the 14-day boundary/)).toBeTruthy();
    expect(screen.getByText('Raw samples were pruned — rollup only.')).toBeTruthy();
  });

  it('says a session inside retention with no numbers has no numeric samples', async () => {
    stub({ session: () => ok(timeline({ totalSamples: 0, points: [], startedAtMs: meta.rawFromMs + 1000 })) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText('No numeric samples in this session.')).toBeTruthy();
    expect(screen.queryByText(/have been pruned/)).toBeNull();
  });

  it('states the client’s measured clock offset and a truncation note', async () => {
    stub({ session: () => ok(timeline({ clockOffsetMs: 3000, truncated: true, note: 'capped at 600 points' })) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText(/this client’s clock is 3s behind the service’s/)).toBeTruthy();
    expect(screen.getAllByText('capped at 600 points').length).toBeGreaterThanOrEqual(1);
  });

  it('toggles full resolution through the URL and asks for every sample', async () => {
    const fetchMock = stub();
    render(<SessionView sessionId={ID} />);
    const btn = await screen.findByRole('button', { name: 'full resolution' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(window.location.hash).toBe(`#/session/${ID}?full=1`);
    await waitFor(() => expect(urls(fetchMock)).toContain(`v1/sessions/${ID}?detail=1&points=600&full=1`));
    expect(screen.getByRole('button', { name: 'full resolution' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('exports the session as JSON and CSV files named after it', async () => {
    stub();
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: () => {} }));
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<SessionView sessionId={ID} />);
    fireEvent.click(await screen.findByRole('button', { name: 'export csv' }));
    fireEvent.click(screen.getByRole('button', { name: 'export json' }));
    expect(names).toEqual([`session-${ID}.csv`, `session-${ID}.json`]);
    const csv = await blobs[0].text();
    expect(csv.split('\n')[0]).toContain('renderedFps');
    const bundle = JSON.parse(await blobs[1].text()) as Record<string, unknown>;
    expect(JSON.stringify(bundle)).toContain('render-collapse');
  });

  it('keeps refreshing a live session every five seconds until paused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = stub({ session: () => ok(timeline({ live: true })) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByText('LIVE')).toBeTruthy();
    expect(screen.getByText(/still running/)).toBeTruthy();
    const count = () => urls(fetchMock).filter((u) => u.startsWith(`v1/sessions/${ID}?`)).length;
    const before = count();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(count()).toBe(before + 1);

    act(() => useLiveStore.setState({ paused: true }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(count()).toBe(before + 1);
  });

  it('draws the dips table when the session has dips', async () => {
    const dips: DipReport = {
      sessionId: ID,
      broadcastKey: 'aaaaaaaaaaaa',
      role: 'viewer',
      primary: 'renderedFps',
      episodes: [
        {
          fromMs: START + 1000,
          toMs: START + 3000,
          durationMs: 2000,
          worstValue: 12,
          baseline: 60,
          movers: [],
          correlation: { peersReporting: 3, peersDipped: 0, confidence: 0.2, statement: 'no peer dipped with it' },
        },
      ],
    };
    stub({ dips: () => ok(dips) });
    render(<SessionView sessionId={ID} />);
    expect(await screen.findByRole('region', { name: 'Dips' })).toBeTruthy();
  });
});
