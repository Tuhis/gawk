// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BroadcastView, FieldDoc, Meta } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useMetaStore } from '../state/metaStore.ts';
import { useUiStore } from '../state/uiStore.ts';

// TH11's palette: one keyboard path to every view and addressable object.
// The join code goes through POST /v1/resolve, never the URL.

const resolveCode = vi.fn<(code: string) => Promise<string | null>>();
vi.mock('../api/client.ts', () => ({ resolveCode: (code: string) => resolveCode(code) }));

const { CommandPalette } = await import('./CommandPalette.tsx');

const SESSION = '0123456789abcdef01234567';
const KEY = 'a1b2c3d4e5f6';

function meta(over: Partial<Meta> = {}): Meta {
  return {
    retentionDays: 30,
    rawFromMs: 0,
    scrapeIntervalMs: 5000,
    annotations: true,
    sql: true,
    resolve: true,
    streamIntervalMs: 1000,
    serverNowMs: 0,
    ...over,
  };
}

const field = (name: string, semantic: FieldDoc['semantic'] = 'gauge'): FieldDoc => ({ name, roles: ['viewer'], semantic });

const live = (broadcastKey: string, viewers: number): BroadcastView => ({
  broadcastKey,
  lifecycle: 'live',
  severity: 'ok',
  worstViewer: 'ok',
  viewers,
  uptimeMs: 1000,
});

beforeEach(() => {
  window.location.hash = '';
  useMetaStore.setState({ meta: meta(), fields: [field('decodeFps'), field('decodeErrors', 'counter'), field('rttMs')] });
  useLiveStore.setState({ snapshot: { atMs: 1, live: [live('fa11fa11fa11', 3), live('0b0b0b0b0b0b', 1)], ended: null } });
  useUiStore.setState({ paletteOpen: false });
});

afterEach(() => {
  cleanup();
  resolveCode.mockReset();
  useMetaStore.setState({ meta: null, fields: [] });
  useLiveStore.setState({ snapshot: null });
  useUiStore.setState({ paletteOpen: false });
});

function openWithKeyboard() {
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
}

function labels(): string[] {
  return within(screen.getByRole('dialog', { name: 'Command palette' }))
    .queryAllByRole('button')
    .map((b) => b.firstChild?.textContent ?? '');
}

function type(text: string) {
  fireEvent.change(screen.getByPlaceholderText(/session id, broadcast key/), { target: { value: text } });
}

describe('CommandPalette', () => {
  it('opens and closes on Ctrl/⌘K, closes on Escape, and focuses its input', () => {
    render(<CommandPalette />);
    expect(screen.queryByRole('dialog')).toBeNull();

    openWithKeyboard();
    const input = screen.getByPlaceholderText(/session id, broadcast key/);
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();

    openWithKeyboard();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useUiStore.getState().paletteOpen).toBe(false);
  });

  it('closes when the backdrop is clicked, not when the panel is', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(screen.getByPlaceholderText(/session id/));
    expect(screen.queryByRole('dialog')).not.toBeNull();
    fireEvent.click(dialog);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists every section and the live broadcasts when empty', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    expect(labels()).toEqual([
      'live',
      'history',
      'calls',
      'fleet',
      'explore',
      'rules',
      'sql',
      'live fa11fa11fa11',
      'live 0b0b0b0b0b0b',
    ]);
    expect(screen.getByText('3 viewer(s)')).toBeTruthy();
  });

  it('narrows sections and live broadcasts by prefix, and offers matching fields from two characters', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    type('f');
    // One character: sections and live keys only — fields need two.
    expect(labels()).toEqual(['fleet', 'live fa11fa11fa11']);

    type('dec');
    expect(labels()).toEqual(['decodeFps', 'decodeErrors']);
    expect(screen.getByText('plot this counter')).toBeTruthy();
  });

  it('says so when nothing matches', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    type('zzzz-nothing');
    expect(screen.getByText('Nothing matches.')).toBeTruthy();
  });

  it('navigates to a field’s explore plot on click and closes', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    type('rtt');
    fireEvent.click(screen.getByRole('button', { name: /rttMs/ }));
    expect(window.location.hash).toBe('#/explore?fields=rttMs');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a session id on Enter', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    type(SESSION);
    expect(labels()[0]).toBe(`Session ${SESSION}`);
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    expect(window.location.hash).toBe(`#/session/${SESSION}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a broadcast key on Enter without offering it as a join code', () => {
    render(<CommandPalette />);
    openWithKeyboard();
    type(KEY);
    expect(labels()).toEqual([`Broadcast ${KEY}`]);
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    expect(window.location.hash).toBe(`#/broadcast/${KEY}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('resolves a join code through the API (upper-cased) and opens its broadcast', async () => {
    resolveCode.mockResolvedValue(KEY);
    render(<CommandPalette />);
    openWithKeyboard();
    type('abc123');
    expect(labels()[0]).toBe('Find stream “ABC123”');
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    // The palette stays open while the code resolves, so a failure can be said.
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await waitFor(() => expect(window.location.hash).toBe(`#/broadcast/${KEY}`));
    expect(resolveCode).toHaveBeenCalledWith('ABC123');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says when no broadcast matches a code, and keeps the palette open', async () => {
    resolveCode.mockRejectedValue(new Error('HTTP 404'));
    render(<CommandPalette />);
    openWithKeyboard();
    type('ZZZZZZ');
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    expect(await screen.findByText('no broadcast matches that code')).toBeTruthy();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('says when the deployment cannot resolve codes', async () => {
    resolveCode.mockResolvedValue(null);
    render(<CommandPalette />);
    openWithKeyboard();
    type('ZZZZZZ');
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    expect(await screen.findByText('this deployment cannot resolve codes')).toBeTruthy();
  });

  it('clears a previous error when reopened', async () => {
    resolveCode.mockResolvedValue(null);
    render(<CommandPalette />);
    openWithKeyboard();
    type('ZZZZZZ');
    fireEvent.keyDown(screen.getByPlaceholderText(/session id/), { key: 'Enter' });
    await screen.findByText('this deployment cannot resolve codes');
    act(() => useUiStore.getState().setPaletteOpen(false));
    openWithKeyboard();
    expect(screen.queryByText('this deployment cannot resolve codes')).toBeNull();
  });

  it('does not offer the join-code action where resolve is off', () => {
    useMetaStore.setState({ meta: meta({ resolve: false }) });
    render(<CommandPalette />);
    openWithKeyboard();
    type('ABC123');
    expect(labels()).toEqual([]);
    expect(screen.getByText('Nothing matches.')).toBeTruthy();
  });

  it('opens from the shared store flag (the header button) as well as the keyboard', () => {
    render(<CommandPalette />);
    act(() => useUiStore.getState().setPaletteOpen(true));
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeTruthy();
  });
});
