// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BroadcastView, Snapshot } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useUiStore } from '../state/uiStore.ts';
import { LiveView } from './LiveView.tsx';

// UD13's landing page: live first as its own group, watched broadcasts pinned
// to the top of it, recently ended ones recessed below — never interleaved.

function b(key: string, over: Partial<BroadcastView> = {}): BroadcastView {
  return { broadcastKey: key, lifecycle: 'live', severity: 'ok', worstViewer: 'ok', viewers: 1, uptimeMs: 60_000, ...over };
}

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return { atMs: new Date(2026, 0, 2, 19, 12, 55).getTime(), live: [], ended: [], ...over };
}

beforeEach(() => {
  useUiStore.setState({ cardOverrides: {}, watched: {}, watchSeverity: {}, foundKey: null });
  useLiveStore.setState({ snapshot: null });
  // The find box probes the backend; a deployment without the lookup hides it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 404 })),
  );
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const cardKeys = () =>
  screen.queryAllByRole('region').map((r) => r.getAttribute('aria-label')?.replace('broadcast ', ''));

describe('LiveView', () => {
  it('says it is connecting until the first snapshot', async () => {
    render(<LiveView />);
    expect(screen.getByText('connecting…')).toBeTruthy();
    expect(screen.getByText('Nothing is streaming right now.')).toBeTruthy();
    expect(screen.queryByText('Recently ended')).toBeNull();
    await act(async () => undefined);
  });

  it('counts broadcasts, viewers and what is wrong, and pins watched broadcasts first', async () => {
    useUiStore.setState({ watched: { kc: true }, foundKey: 'kb' });
    useLiveStore.setState({
      snapshot: snap({
        live: [
          b('ka', { severity: 'bad', viewers: 2 }),
          b('kb', { worstViewer: 'warn', viewers: 3 }),
          b('kc', { viewers: 0 }),
          b('kd', { severity: 'warn', worstViewer: 'bad' }),
        ],
      }),
    });
    render(<LiveView />);
    await act(async () => undefined);

    expect(screen.getByText('4 broadcasts · 6 viewers')).toBeTruthy();
    expect(screen.getByText(/^updated \d\d:\d\d:\d\d$/)).toBeTruthy();
    // Two bad (one by its worst viewer) and one warn, in the header.
    const header = screen.getByRole('heading', { level: 1, name: 'Live' }).parentElement!;
    expect(within(header).getByText('2')).toBeTruthy();
    expect(within(header).getByText('1')).toBeTruthy();

    // The watched one first; the rest in the server's order.
    expect(cardKeys()).toEqual(['kc', 'ka', 'kb', 'kd']);
    // The find box's match is highlighted on its card.
    expect(within(screen.getByRole('region', { name: 'broadcast kb' })).getByText('found')).toBeTruthy();
    expect(screen.queryByText('Recently ended')).toBeNull();
  });

  it('keeps ended broadcasts in their own recessed group, linking to History', async () => {
    useLiveStore.setState({
      snapshot: snap({
        live: [b('ka')],
        ended: [b('ke', { lifecycle: 'ended', endedAgoMs: 120_000, viewers: 2 })],
      }),
    });
    render(<LiveView />);
    await act(async () => undefined);
    expect(screen.getByText('1 broadcast · 1 viewer')).toBeTruthy();
    const ended = screen.getByRole('region', { name: 'Recently ended' });
    expect(within(ended).getByText('ended 2m ago')).toBeTruthy();
    expect(within(ended).getByText('2 viewers')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'History' }).getAttribute('href')).toBe('#/history');
    // The ended broadcast is not a live card.
    expect(cardKeys()).toEqual(['ka', 'Recently ended']);
  });

  it('forgets card choices for broadcasts that have left the page', async () => {
    useUiStore.setState({ cardOverrides: { gone: true, ka: true } });
    useLiveStore.setState({ snapshot: snap({ live: [b('ka')], ended: null }) });
    render(<LiveView />);
    await act(async () => undefined);
    expect(useUiStore.getState().cardOverrides).toEqual({ ka: true });
  });
});
