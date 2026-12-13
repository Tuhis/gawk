// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { QueryResult, QueryStatus } from '../api/types.ts';
import { navigate } from '../router/router.ts';

// The console with an engine: what Run sends, what a result shows, how a
// server error reads, the examples, the chart picker and the export. (The
// no-engine pages are SqlView.test.tsx; the Ask box is SqlView.ask.test.tsx.)

// ECharts needs a canvas, which jsdom does not have.
vi.mock('../charts/useChart.ts', () => ({ useChart: () => ({ current: null }) }));

const { SqlView } = await import('./SqlView.tsx');

const enabled: QueryStatus = { enabled: true, rowLimit: 10_000, timeoutMs: 30_000 };

const result: QueryResult = {
  columns: ['atIso', 'stalls'],
  rows: [
    ['2026-11-03T12:00:02Z', 4],
    ['2026-11-03T12:00:01Z', 7],
  ],
  rowCount: 2,
  elapsedMs: 12,
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

function stub(query: (sql: string) => Response = () => json(result), status: QueryStatus | number = enabled) {
  const sent: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== 'v1/query') return new Response('', { status: 404 });
    if (init?.method === 'POST') {
      const { sql } = JSON.parse(String(init.body)) as { sql: string };
      sent.push(sql);
      return query(sql);
    }
    return typeof status === 'number' ? new Response('', { status }) : json(status);
  });
  vi.stubGlobal('fetch', fetchMock);
  return sent;
}

beforeEach(() => navigate('#/sql', true));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  navigate('#/', true);
});

describe('SqlView with an engine', () => {
  it('states the read-only limits it runs under', async () => {
    stub();
    render(<SqlView />);
    expect(await screen.findByText('10,000 row cap')).toBeTruthy();
    expect(screen.getByText('30 s timeout')).toBeTruthy();
    expect(screen.getByText('read-only')).toBeTruthy();
    expect(document.title).toBe('sql — gawk telemetry');
  });

  it('runs what is typed, keeps it in the URL and shows the result', async () => {
    const sent = stub();
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT 1' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('q')).toBe('SELECT 1');
    expect(await screen.findByText('2 rows in 12 ms')).toBeTruthy();
    expect(sent).toEqual(['SELECT 1']);
    expect(screen.getByText('2026-11-03T12:00:02Z')).toBeTruthy();
  });

  it('runs from the keyboard with ⌘/Ctrl+Enter and never runs blank SQL', async () => {
    const sent = stub();
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    const editor = screen.getByLabelText('SQL');
    fireEvent.change(editor, { target: { value: '   ' } });
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    fireEvent.change(editor, { target: { value: 'SELECT 2' } });
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(sent).toEqual(['SELECT 2']));
  });

  it('shows the server’s own words for a rejected query', async () => {
    stub(() => new Response('Binder Error: column "nope" not found', { status: 400 }));
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT nope' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    expect(await screen.findByText('Binder Error: column "nope" not found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'export csv' })).toBeNull();
  });

  it('says an empty result is empty, and marks a truncated one', async () => {
    stub((sql) =>
      sql.includes('none')
        ? json({ columns: ['a'], rows: [], rowCount: 0, elapsedMs: 3 })
        : json({ ...result, rowCount: 1, truncated: true }),
    );
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT none' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    expect(await screen.findByText('The query returned no rows.')).toBeTruthy();
    expect(screen.getByText('0 rows in 3 ms')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT many' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    expect(await screen.findByText('1 row in 12 ms · truncated at the row cap')).toBeTruthy();
  });

  it('loads and runs an example in one click', async () => {
    const sent = stub();
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.click(screen.getByRole('button', { name: 'worst sessions, last 7 days' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatch(/^SELECT sessionId, role, browser, stalls, longestStallMs\nFROM rollups/);
    expect((screen.getByLabelText('SQL') as HTMLTextAreaElement).value).toBe(sent[0]);
  });

  it('charts a chosen y column over a chosen x column, keeping both in the URL', async () => {
    stub();
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT 1' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    await screen.findByText('2 rows in 12 ms');
    expect(screen.queryByRole('img', { name: 'query result' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: /chart x/ }), { target: { value: 'atIso' } });
    fireEvent.change(screen.getByRole('combobox', { name: /^y/ }), { target: { value: 'stalls' } });
    const params = new URLSearchParams(window.location.hash.split('?')[1]);
    expect([params.get('x'), params.get('y')]).toEqual(['atIso', 'stalls']);
    expect(await screen.findByRole('img', { name: 'query result' })).toBeTruthy();
    expect(screen.getByText(/the x column is read as a timestamp/)).toBeTruthy();
  });

  it('exports the result set as CSV', async () => {
    stub();
    let blob: Blob | null = null;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => ((blob = b), 'blob:x'), revokeObjectURL: () => {} }));
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    render(<SqlView />);
    await screen.findByText('10,000 row cap');
    fireEvent.change(screen.getByLabelText('SQL'), { target: { value: 'SELECT 1' } });
    fireEvent.click(screen.getByRole('button', { name: /^run/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'export csv' }));
    expect(names).toEqual(['query.csv']);
    const lines = (await blob!.text()).trim().split(/\r?\n/);
    expect(lines).toEqual(['atIso,stalls', '2026-11-03T12:00:02Z,4', '2026-11-03T12:00:01Z,7']);
  });

  it('treats a backend without the query surface as having no engine', async () => {
    stub(undefined, 404);
    render(<SqlView />);
    expect(await screen.findByText(/the query surface is not available on this backend/)).toBeTruthy();
  });

  it('lists what would be queryable, and an Ask box that needs the engine', async () => {
    stub(undefined, {
      enabled: false,
      reason: 'cgo-free build',
      rowLimit: 0,
      timeoutMs: 0,
      views: [{ name: 'rollups', description: 'one row per ended session', available: false }],
      ask: { enabled: false, provider: 'anthropic' },
    });
    render(<SqlView />);
    expect(await screen.findByText('What would be queryable')).toBeTruthy();
    expect(screen.getByText('rollups')).toBeTruthy();
    expect(screen.getByText(/one row per ended session/)).toBeTruthy();
    expect(screen.getByText(/The Ask box is configured \(anthropic\) and needs the engine too/)).toBeTruthy();
  });
});
