// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HistoryPage, HistoryRow } from '../api/types.ts';
import { useUiStore } from '../state/uiStore.ts';
import { HistoryView } from './HistoryView.tsx';

// TH3 (UD4): every filter, sort and page is server-side, so what these pin is
// the REQUEST each control produces and what the page says about the answer.

const NOW = Date.now();

function row(i: number, over: Partial<HistoryRow> = {}): HistoryRow {
  return {
    sessionId: `${String(i).padStart(2, '0')}23456789abcdef0123456`.slice(0, 24),
    broadcastKey: 'aaaaaaaaaaaa',
    role: 'viewer',
    browser: 'Chrome',
    os: 'Windows',
    startedAtMs: NOW - i * 60_000,
    durationMs: 30_000,
    severity: 'ok',
    stalls: 0,
    reconnects: 0,
    relayCoverage: 'observed',
    findings: 0,
    ...over,
  };
}

const page = (over: Partial<HistoryPage> = {}): HistoryPage => ({
  rows: [row(1, { severity: 'bad', verdict: 'stalled 4 times' }), row(2), row(3, { severity: 'warn' })],
  total: 3,
  coverage: { rawFromMs: 0 },
  ...over,
});

type Handler = (url: string, init?: RequestInit) => Response;

function stub(sessions: Handler = () => json(page())) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === 'v1/resolve') return new Response('', { status: 404 });
    if (url.startsWith('v1/history/sessions')) return sessions(url, init);
    return new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });

/** The query of every history request, in order. */
const queries = (m: ReturnType<typeof stub>) =>
  m.mock.calls
    .map((c) => String((c as unknown[])[0]))
    .filter((u) => u.startsWith('v1/history/sessions'))
    .map((u) => new URLSearchParams(u.split('?')[1]));

// The virtualizer draws only what fits its viewport, and jsdom lays nothing
// out; give elements a size so rows render.
const sized = ['clientHeight', 'clientWidth'] as const;
beforeAll(() => {
  for (const k of sized) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => 800 });
});
afterAll(() => {
  for (const k of sized) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
});

beforeEach(() => {
  window.location.hash = '#/history';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUiStore.setState({ foundKey: null });
  window.location.hash = '';
});

describe('HistoryView', () => {
  it('asks for the last 24h, newest first, a page at a time', async () => {
    const fetchMock = stub();
    render(<HistoryView />);
    await screen.findByText(/3 sessions/);
    const q = queries(fetchMock).at(-1)!;
    expect(q.get('sort')).toBe('start');
    expect(q.get('limit')).toBe('200');
    const since = Date.parse(q.get('since')!);
    expect(Math.abs(Date.now() - since - 24 * 3600_000)).toBeLessThan(60_000);
    expect(q.has('role')).toBe(false);
    expect(document.title).toBe('history — gawk telemetry');
  });

  it('counts the sessions by severity and lists each as a link to its page', async () => {
    stub();
    render(<HistoryView />);
    expect(await screen.findByText('3 sessions · 1 bad · 1 warn · 1 ok')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'sessions' });
    const links = within(list).getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links[0].getAttribute('href')).toBe(`#/session/${row(1).sessionId}`);
    expect(within(list).getByText('stalled 4 times')).toBeTruthy();
    expect(screen.getByText('3 of 3 · the whole range is shown')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Calls →' }).getAttribute('href')).toBe('#/calls');
  });

  it('puts every filter in the URL and sends it to the server', async () => {
    const fetchMock = stub();
    render(<HistoryView />);
    await screen.findByText(/3 sessions/);

    fireEvent.change(screen.getByLabelText('role'), { target: { value: 'broadcaster' } });
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('role')).toBe('broadcaster'));

    fireEvent.change(screen.getByLabelText('verdict'), { target: { value: 'bad' } });
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('verdict')).toBe('bad'));

    fireEvent.change(screen.getByLabelText('app version'), { target: { value: '1.2.3' } });
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('appVersion')).toBe('1.2.3'));

    fireEvent.click(screen.getByRole('button', { name: 'has findings' }));
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('hasFindings')).toBe('1'));

    fireEvent.click(screen.getByRole('button', { name: 'distrusted' }));
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('distrusted')).toBe('1'));

    fireEvent.change(screen.getByRole('combobox', { name: /sort/ }), { target: { value: 'severity' } });
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('sort')).toBe('severity'));

    const hash = new URLSearchParams(window.location.hash.split('?')[1]);
    expect(Object.fromEntries(hash)).toEqual({
      role: 'broadcaster',
      verdict: 'bad',
      appVersion: '1.2.3',
      hasFindings: '1',
      distrusted: '1',
      sort: 'severity',
    });
    expect(screen.getByRole('button', { name: 'has findings' }).getAttribute('aria-pressed')).toBe('true');

    // Toggling off removes the filter rather than sending `0`.
    fireEvent.click(screen.getByRole('button', { name: 'has findings' }));
    await waitFor(() => expect(queries(fetchMock).at(-1)!.has('hasFindings')).toBe(false));
  });

  it('widens the window from the range control', async () => {
    const fetchMock = stub();
    render(<HistoryView />);
    await screen.findByText(/3 sessions/);
    fireEvent.click(within(screen.getByRole('group', { name: 'Range' })).getByRole('button', { name: '7d' }));
    expect(screen.getByRole('button', { name: '7d' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => {
      const since = Date.parse(queries(fetchMock).at(-1)!.get('since')!);
      expect(Date.now() - since).toBeGreaterThan(6 * 86_400_000);
    });
  });

  it('scopes to a broadcast from the URL or the Find box, and clears both', async () => {
    window.location.hash = '#/history?broadcast=cccccccccccc';
    const fetchMock = stub();
    render(<HistoryView />);
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('broadcast')).toBe('cccccccccccc'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear the broadcast filter' }));
    await waitFor(() => expect(queries(fetchMock).at(-1)!.has('broadcast')).toBe(false));
    expect(window.location.hash).toBe('#/history');

    // A code found in the Find box scopes the browser too.
    useUiStore.setState({ foundKey: 'dddddddddddd' });
    await waitFor(() => expect(queries(fetchMock).at(-1)!.get('broadcast')).toBe('dddddddddddd'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear the broadcast filter' }));
    expect(useUiStore.getState().foundKey).toBeNull();
  });

  it('pages with the cursor when the list reaches its end, appending rows', async () => {
    const fetchMock = stub((url) =>
      url.includes('cursor=')
        ? json(page({ rows: [row(4), row(5)], total: 5 }))
        : json(page({ total: 5, nextCursor: 'c1' })),
    );
    render(<HistoryView />);
    await waitFor(() => expect(queries(fetchMock).some((q) => q.get('cursor') === 'c1')).toBe(true));
    expect(await screen.findByText('5 of 5 · the whole range is shown')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'sessions' })).getAllByRole('link')).toHaveLength(5);
  });

  it('says how much of a larger total is loaded', async () => {
    stub(() => json(page({ total: 900 })));
    render(<HistoryView />);
    expect(await screen.findByText('900 sessions · 1 bad · 1 warn · 1 ok (first 3 loaded)')).toBeTruthy();
    expect(screen.getByText('3 of 900 · scroll for more')).toBeTruthy();
  });

  it('tells an empty range from an unkept one', async () => {
    stub(() => json(page({ rows: [], total: 0, coverage: { rawFromMs: 0 } })));
    render(<HistoryView />);
    expect(await screen.findByText(/really is nothing rather than nothing kept/)).toBeTruthy();
    cleanup();

    stub(() => json(page({ rows: [], total: 0, coverage: { rawFromMs: 0, reason: 'none', note: 'nothing stored' } })));
    render(<HistoryView />);
    expect(await screen.findByText(/has nothing stored at all yet — the range is unanswerable/)).toBeTruthy();
    cleanup();

    stub(() => json(page({ rows: [], total: 0, coverage: { rawFromMs: 0, reason: 'before-data' } })));
    render(<HistoryView />);
    expect(await screen.findByText(/only been collecting since the date beside the range/)).toBeTruthy();
    expect(screen.getByText('0 sessions')).toBeTruthy();
  });

  it('shows a failed load as an error', async () => {
    stub(() => new Response('', { status: 500 }));
    render(<HistoryView />);
    expect(await screen.findByText('HTTP 500')).toBeTruthy();
  });
});
