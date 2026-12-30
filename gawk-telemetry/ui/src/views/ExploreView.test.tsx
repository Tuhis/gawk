// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FieldDoc, Timeline } from '../api/types.ts';
import { useMetaStore } from '../state/metaStore.ts';

// ECharts needs a canvas, which jsdom does not have. The chart's frame (its
// legend, empty state and note) still renders; the plotted values are read
// back through the CSV export, which is built from the same series.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const { ExploreView } = await import('./ExploreView.tsx');

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const START = Date.UTC(2026, 10, 3, 12, 0, 0);

const catalogue: FieldDoc[] = [
  { name: 'renderedFps', roles: ['viewer'], semantic: 'gauge', unit: 'fps' },
  { name: 'framesDropped', roles: ['viewer'], semantic: 'counter', unit: 'frames' },
  { name: 'documentHidden', roles: ['viewer'], semantic: 'bool' },
  { name: 'sentFps', roles: ['broadcaster'], semantic: 'gauge', unit: 'fps' },
];

function tl(id: string, over: Partial<Timeline> = {}): Timeline {
  return {
    sessionId: id,
    role: 'viewer',
    fields: ['tMs', 'renderedFps', 'framesDropped'],
    points: [
      { tMs: 0, renderedFps: 60, framesDropped: 0 },
      { tMs: 1000, renderedFps: 58, framesDropped: 10 },
      { tMs: 2000, renderedFps: 30, framesDropped: 40 },
    ],
    available: ['tMs', 'renderedFps', 'framesDropped', 'documentHidden', 'zzNewField'],
    downsampled: false,
    totalSamples: 3,
    startedAtMs: START,
    ...over,
  };
}

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });

function stub(byId: Record<string, Timeline | number> = { [A]: tl(A) }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const id = /^v1\/sessions\/([0-9a-f]{24})/.exec(url)?.[1];
    const body = id ? byId[id] : undefined;
    if (body === undefined) return new Response('', { status: 404 });
    if (typeof body === 'number') return new Response('', { status: body });
    return json(body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const urls = (m: ReturnType<typeof stub>) => m.mock.calls.map((c) => String((c as unknown[])[0]));

/** Capture what `export csv` hands the browser. */
function captureDownloads() {
  const files: Array<{ name: string; blob: Blob }> = [];
  let pending: Blob | null = null;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (b: Blob) => ((pending = b), 'blob:x'),
      revokeObjectURL: () => {},
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    files.push({ name: this.download, blob: pending! });
  });
  return files;
}

async function csvRows(files: Array<{ blob: Blob }>): Promise<string[][]> {
  const text = await files[0].blob.text();
  return text
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(','));
}

beforeEach(() => {
  useMetaStore.setState({ fields: catalogue });
  window.matchMedia = ((q: string) =>
    ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useMetaStore.setState({ fields: [] });
  window.location.hash = '';
});

describe('ExploreView', () => {
  it('asks for session ids before drawing anything', () => {
    window.location.hash = '#/explore';
    const fetchMock = stub();
    render(<ExploreView />);
    expect(screen.getByText(/Paste one or more session ids/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'export csv' })).toHaveProperty('disabled', true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.title).toBe('explore — gawk telemetry');
  });

  it('loads typed ids from the form into the URL and reads each at full resolution', async () => {
    window.location.hash = '#/explore';
    const fetchMock = stub({ [A]: tl(A), [B]: tl(B) });
    render(<ExploreView />);
    fireEvent.change(screen.getByPlaceholderText(/session ids, comma-separated/), {
      target: { value: `${A}, not-an-id, ${B}` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'load' }));
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('sessions')).toBe(`${A}, not-an-id, ${B}`);
    await waitFor(() => expect(urls(fetchMock)).toHaveLength(2));
    // A malformed id is dropped, never requested.
    expect(urls(fetchMock)).toEqual([`v1/sessions/${A}?detail=1&full=1`, `v1/sessions/${B}?detail=1&full=1`]);
    expect(await screen.findByText('Pick a field.')).toBeTruthy();
  });

  it('offers the catalogue’s fields for the loaded role, and observed untyped fields apart', async () => {
    window.location.hash = `#/explore?sessions=${A}`;
    stub();
    render(<ExploreView />);
    expect(await screen.findByText('zzNewField')).toBeTruthy();
    expect(screen.getByText('Unknown type')).toBeTruthy();
    expect(screen.getByText('untyped here')).toBeTruthy();
    expect(screen.getByText('renderedFps')).toBeTruthy();
    expect(screen.getByText('counter · frames')).toBeTruthy();
    // A broadcaster-only field is not offered for a viewer session.
    expect(screen.queryByText('sentFps')).toBeNull();
  });

  it('picks a field through the URL and plots it, asking the server for just that field', async () => {
    window.location.hash = `#/explore?sessions=${A}`;
    const fetchMock = stub();
    render(<ExploreView />);
    const box = (await screen.findByText('renderedFps')).closest('label')!.querySelector('input')!;
    fireEvent.click(box);
    expect(window.location.hash).toContain('fields=renderedFps');
    await waitFor(() => expect(urls(fetchMock)).toContain(`v1/sessions/${A}?detail=1&fields=renderedFps&full=1`));
    expect(await screen.findByRole('img', { name: 'metric explorer' })).toBeTruthy();
    expect(screen.queryByText('Pick a field.')).toBeNull();

    // Unticking removes it again.
    fireEvent.click(screen.getByText('renderedFps').closest('label')!.querySelector('input')!);
    expect(window.location.hash).not.toContain('fields=');
  });

  it('plots a counter as a per-second rate by default and cumulative on request', async () => {
    window.location.hash = `#/explore?sessions=${A}&fields=framesDropped`;
    stub();
    const files = captureDownloads();
    render(<ExploreView />);
    expect(await screen.findByText(/framesDropped shown as a per-second rate; a counter reset draws a break/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'export csv' }));
    expect(files[0].name).toBe('explore.csv');
    const rate = await csvRows(files);
    expect(rate[0]).toEqual(['atIso', 'framesDropped']);
    expect(rate.slice(1).map((r) => r[1])).toEqual(['', '10', '30']);

    fireEvent.click(screen.getByRole('button', { name: 'cumulative counters' }));
    expect(window.location.hash).toContain('cumulative=1');
    await waitFor(() => expect(screen.queryByText(/per-second rate/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'export csv' }));
    const level = await csvRows(files.slice(1));
    expect(level.slice(1).map((r) => r[1])).toEqual(['0', '10', '40']);
  });

  it('labels the same field from several sessions by session, on one export', async () => {
    window.location.hash = `#/explore?sessions=${A},${B}&fields=renderedFps`;
    stub({ [A]: tl(A), [B]: tl(B, { points: [{ tMs: 500, renderedFps: 24 }] }) });
    const files = captureDownloads();
    render(<ExploreView />);
    expect(await screen.findByText('aaaaaa renderedFps')).toBeTruthy();
    expect(screen.getByText('bbbbbb renderedFps')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'export csv' }));
    const rows = await csvRows(files);
    expect(rows[0]).toEqual(['atIso', 'aaaaaa renderedFps', 'bbbbbb renderedFps']);
    // Times are merged and sorted; a session with no point at a time leaves it blank.
    expect(rows.slice(1)).toEqual([
      [new Date(START).toISOString(), '60', ''],
      [new Date(START + 500).toISOString(), '', '24'],
      [new Date(START + 1000).toISOString(), '58', ''],
      [new Date(START + 2000).toISOString(), '30', ''],
    ]);
  });

  it('says when the chosen fields have no values, and discloses a downsampled read', async () => {
    window.location.hash = `#/explore?sessions=${A}&fields=documentHidden`;
    stub({ [A]: tl(A, { truncated: true, note: 'worst-of-4 per point' }) });
    render(<ExploreView />);
    expect(await screen.findByText('No values for these fields in these sessions.')).toBeTruthy();
    expect(screen.getByText('worst-of-4 per point')).toBeTruthy();
  });

  it('says none of the sessions could be read when every read fails', async () => {
    window.location.hash = `#/explore?sessions=${A}`;
    stub({ [A]: 500 });
    render(<ExploreView />);
    expect(await screen.findByText('none of those sessions could be read')).toBeTruthy();
  });

  it('marks itself desktop-only at phone width', () => {
    window.matchMedia = ((q: string) =>
      ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    window.location.hash = '#/explore';
    stub();
    render(<ExploreView />);
    expect(screen.getByRole('note').textContent).toMatch(/The metric explorer is desktop-only/);
  });
});
