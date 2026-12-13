// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CallsPage } from '../api/types.ts';
import { CallsView } from './CallsView.tsx';

// R93 (docs/97 D12, board 5): the list of calls is one server query
// (`/v1/history/calls`), laid out. These pin the request and each column.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const page: CallsPage = {
  rows: [
    {
      roomKey: 'a07d55e91c3b',
      startedAtMs: Date.now() - 12 * 60_000,
      live: true,
      participants: 2,
      cameras: 2,
      sessions: 6,
      voiceConcealedPct: 0.2,
      severity: 'ok',
      findings: [],
    },
    {
      roomKey: '3f9a1c0b7e22',
      startedAtMs: Date.now() - 3 * 3600_000,
      endedAtMs: Date.now() - 3 * 3600_000 + 42 * 60_000,
      participants: 3,
      cameras: 2,
      sessions: 9,
      voiceConcealedPct: 6.2,
      severity: 'warn',
      findings: ['voice-concealment', 'camera-codec-swap'],
    },
    {
      roomKey: '5cc0e3172b66',
      startedAtMs: Date.now() - 4 * 86_400_000,
      endedAtMs: Date.now() - 4 * 86_400_000 + 8 * 60_000,
      participants: 1,
      cameras: 0,
      sessions: 1,
      severity: 'unknown',
      findings: [],
    },
  ],
  total: 3,
  coverage: { rawFromMs: 0, note: 'raw samples older than 14 days are pruned', reason: 'raw-pruned' },
};

function stub(body: CallsPage = page) {
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('CallsView', () => {
  it('asks /v1/history/calls for the range and renders one row per call', async () => {
    const fetchMock = stub();
    render(<CallsView />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = String((fetchMock.mock.calls[0] as unknown[])[0]);
    expect(url).toMatch(/^v1\/history\/calls\?/);
    expect(url).toContain('since=');
    expect(url).toContain('limit=200');

    const table = await screen.findByRole('table', { name: 'calls' });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual([
      'Health',
      'Call',
      'Started',
      'Length',
      'Reporting',
      'Cameras',
      'Voice concealed (worst)',
      'Findings',
    ]);
    const body = within(table).getAllByRole('row').slice(1);
    expect(body).toHaveLength(3);

    // Live first, as the server sends; the call links to its room page.
    expect(within(body[0]).getByText('live')).toBeTruthy();
    expect(within(body[0]).getByRole('link', { name: 'a07d55e91c3b' }).getAttribute('href')).toBe('#/room/a07d55e91c3b');
    expect(within(body[0]).getByText('2 participants')).toBeTruthy();
    expect(within(body[0]).getByText('0.2 %')).toBeTruthy();

    expect(within(body[1]).getByText('42m 00s')).toBeTruthy();
    expect(within(body[1]).getByText('6.2 %')).toBeTruthy();
    expect(within(body[1]).getByText('voice-concealment, camera-codec-swap')).toBeTruthy();
    expect(within(body[1]).queryByText('live')).toBeNull();

    // No voice heard is said, not drawn as zero.
    expect(within(body[2]).getByText('no voice')).toBeTruthy();
    expect(within(body[2]).getByText('1 participant')).toBeTruthy();
    expect(within(body[2]).getByText('—')).toBeTruthy();

    expect(screen.getByText(/rooms with cameras · last 7 days · 3 calls/)).toBeTruthy();
    expect(screen.getByText(/“Reporting” counts\s+people who sent diagnostics, never the room’s size/)).toBeTruthy();
    // Coverage is said the way the other history views say it.
    expect(screen.getByText(/raw samples older than 14 days are pruned/)).toBeTruthy();
  });

  it('re-queries a wider range from the range control', async () => {
    const fetchMock = stub();
    render(<CallsView />);
    await screen.findByRole('table', { name: 'calls' });
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['24h', '7d', '14d']));
    screen.getByRole('button', { name: '14d' }).click();
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    const since = (u: unknown) => new URLSearchParams(String(u).split('?')[1]).get('since')!;
    const first = Date.parse(since((fetchMock.mock.calls[0] as unknown[])[0]));
    const last = Date.parse(since((fetchMock.mock.calls.at(-1) as unknown[])[0]));
    expect(first - last).toBeGreaterThan(6 * 86_400_000);
  });

  it('lists calls as tappable rows at phone width (UD17)', async () => {
    stub();
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: true,
      media: q,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<CallsView />);
    const list = await screen.findByRole('list', { name: 'calls' });
    expect(screen.queryByRole('table')).toBeNull();
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.getAttribute('href'))).toEqual([
      '#/room/a07d55e91c3b',
      '#/room/3f9a1c0b7e22',
      '#/room/5cc0e3172b66',
    ]);
    expect(within(items[1]).getByText(/3 participants · 2 cameras · voice 6.2 %/)).toBeTruthy();
    expect(within(items[1]).getByText('voice-concealment, camera-codec-swap')).toBeTruthy();
  });

  it('says an empty range is empty, not unkept', async () => {
    stub({ rows: [], total: 0, coverage: { rawFromMs: 0 } });
    render(<CallsView />);
    expect(await screen.findByText(/No calls in this range/)).toBeTruthy();
  });

  it('pages on with Load more, appending the next page and carrying the cursor', async () => {
    const [first, second, third] = page.rows;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const cursor = new URLSearchParams(String(input).split('?')[1]).get('cursor');
      const body: CallsPage = cursor
        ? { rows: [third], total: 3, coverage: { rawFromMs: 0 } }
        : { rows: [first, second], total: 3, nextCursor: 'c2', coverage: { rawFromMs: 0 } };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<CallsView />);
    expect(await screen.findByText('2 of 3')).toBeTruthy();
    screen.getByRole('button', { name: 'Load more' }).click();
    expect(await screen.findByText('3 of 3 · the whole range is shown')).toBeTruthy();
    const nextUrl = String((fetchMock.mock.calls[1] as unknown[])[0]);
    expect(new URLSearchParams(nextUrl.split('?')[1]).get('cursor')).toBe('c2');
    const table = screen.getByRole('table', { name: 'calls' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('keeps the rows it has and shows the error when a page fails', async () => {
    let n = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        n++ === 0
          ? new Response(JSON.stringify({ ...page, nextCursor: 'c2', total: 9 }), { headers: { 'Content-Type': 'application/json' } })
          : new Response('', { status: 500 }),
      ),
    );
    render(<CallsView />);
    (await screen.findByRole('button', { name: 'Load more' })).click();
    expect(await screen.findByText('HTTP 500')).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'calls' })).getAllByRole('row').slice(1)).toHaveLength(3);
  });

  it('shows the error when the first read fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    render(<CallsView />);
    expect(await screen.findByText('HTTP 503')).toBeTruthy();
  });

  it('tells an unanswerable range from one before the service existed', async () => {
    stub({ rows: [], total: 0, coverage: { rawFromMs: 0, reason: 'none' } });
    render(<CallsView />);
    expect(await screen.findByText(/nothing stored at all yet — the range is unanswerable/)).toBeTruthy();
    cleanup();

    stub({ rows: [], total: 0, coverage: { rawFromMs: 0, reason: 'before-data', rollupsFromMs: Date.now() - 86_400_000 } });
    render(<CallsView />);
    expect(await screen.findByText(/Nothing is missing: the service has only been collecting since/)).toBeTruthy();
    expect(screen.getByText(/^data since /)).toBeTruthy();
  });
});
