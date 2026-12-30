// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { navigate } from './router/router.ts';
import { useLiveStore } from './state/liveStore.ts';
import { useMetaStore } from './state/metaStore.ts';

// The shell: which view a route lands on (TH1 — `#/session/<id>` is stored in
// permanent rollups and has to resolve), the feed and capabilities started
// once, and the background gap marked rather than backfilled (TH11).
//
// The views are stand-ins that say what they were given; each has its own tests.

vi.mock('./views/LiveView.tsx', () => ({ LiveView: () => <p>view:live</p> }));
vi.mock('./views/SessionView.tsx', () => ({ SessionView: ({ sessionId }: { sessionId: string }) => <p>view:session:{sessionId}</p> }));
vi.mock('./views/BroadcastView.tsx', () => ({
  BroadcastView: ({ broadcastKey }: { broadcastKey: string }) => <p>view:broadcast:{broadcastKey}</p>,
}));
vi.mock('./views/RoomView.tsx', () => ({ RoomView: ({ roomKey }: { roomKey: string }) => <p>view:room:{roomKey}</p> }));
vi.mock('./views/HistoryView.tsx', () => ({ HistoryView: () => <p>view:history</p> }));
vi.mock('./views/CallsView.tsx', () => ({ CallsView: () => <p>view:calls</p> }));
vi.mock('./views/ExploreView.tsx', () => ({ ExploreView: () => <p>view:explore</p> }));
vi.mock('./views/FleetView.tsx', () => ({ FleetView: () => <p>view:fleet</p> }));
vi.mock('./views/RulesView.tsx', () => ({ RulesView: () => <p>view:rules</p> }));
vi.mock('./views/SqlView.tsx', () => ({ SqlView: () => <p>view:sql</p> }));

const { App } = await import('./App.tsx');

const live = useLiveStore.getState();
const metaLoad = useMetaStore.getState().load;
let stop: ReturnType<typeof vi.fn>;
let start: ReturnType<typeof vi.fn>;
let load: ReturnType<typeof vi.fn>;

let hidden = false;
beforeEach(() => {
  stop = vi.fn();
  start = vi.fn(() => stop);
  load = vi.fn(async () => undefined);
  useLiveStore.setState({ start: start as unknown as () => () => void, gapMs: null });
  useMetaStore.setState({ load: load as unknown as () => Promise<void> });
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  navigate('#/');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useLiveStore.setState({ start: live.start, gapMs: null });
  useMetaStore.setState({ load: metaLoad });
});

const SID = '0123456789abcdef01234567';

describe('App', () => {
  it('starts the feed and loads capabilities once, and stops the feed on unmount', () => {
    const { unmount } = render(<App />);
    expect(start).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    unmount();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['#/', 'view:live'],
    [`#/session/${SID}`, `view:session:${SID}`],
    ['#/broadcast/aaaaaaaaaaaa', 'view:broadcast:aaaaaaaaaaaa'],
    ['#/room/bbbbbbbbbbbb', 'view:room:bbbbbbbbbbbb'],
    ['#/history', 'view:history'],
    ['#/calls', 'view:calls'],
    ['#/explore?fields=rttMs', 'view:explore'],
    ['#/fleet', 'view:fleet'],
    ['#/rules', 'view:rules'],
    ['#/sql', 'view:sql'],
  ])('routes %s to its view', (hash, text) => {
    navigate(hash);
    render(<App />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('hands a malformed session id to the session view rather than falling back to the fleet', () => {
    navigate('#/session/xyz');
    render(<App />);
    expect(screen.getByText('view:session:xyz')).toBeTruthy();
  });

  it('says an unknown path names nothing, and links back', () => {
    navigate('#/nowhere/at/all');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'No such view' })).toBeTruthy();
    expect(screen.getByText('/nowhere/at/all')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Live fleet' }).getAttribute('href')).toBe('#/');
  });

  it('follows navigation without remounting the shell', () => {
    render(<App />);
    act(() => navigate('#/fleet'));
    expect(screen.getByText('view:fleet')).toBeTruthy();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('marks a background gap longer than 30 s, and ignores a short one', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    render(<App />);
    const flip = (h: boolean) => {
      hidden = h;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    };

    flip(true);
    vi.setSystemTime(1_000_000 + 10_000);
    flip(false);
    expect(useLiveStore.getState().gapMs).toBeNull();

    flip(true);
    vi.setSystemTime(1_010_000 + 4 * 60_000);
    flip(false);
    expect(useLiveStore.getState().gapMs).toBe(4 * 60_000);
    // The header says so.
    expect(screen.getByText('unobserved 4m 00s')).toBeTruthy();
  });
});
