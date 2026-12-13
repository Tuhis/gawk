// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthSession } from '@gawk/oidc-session';

import type { Me } from '../api/types.ts';
import { useAuthStore } from '../auth/auth.ts';
import { navigate } from '../router/router.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useMetaStore } from '../state/metaStore.ts';
import { useThemeStore } from '../state/theme.ts';
import { useUiStore } from '../state/uiStore.ts';

// The page furniture beyond the nav (Chrome.test.tsx): the feed's state, the
// clock strip, pause, theme, who is signed in, and the banners.

const fetchMe = vi.fn<(signal?: AbortSignal) => Promise<Me>>();
vi.mock('../api/client.ts', () => ({ fetchMe: (s?: AbortSignal) => fetchMe(s) }));

const { DesktopOnly, Header, IdpBanner, Nav } = await import('./Chrome.tsx');

const liveDefaults = useLiveStore.getState();

beforeEach(() => {
  window.location.hash = '';
  fetchMe.mockReset().mockResolvedValue({ subject: 'sub-1', email: 'ops@example.test' });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useLiveStore.setState({
    mode: 'connecting',
    error: null,
    lastOkAt: null,
    gapMs: null,
    paused: false,
    pausedAtMs: null,
    snapshot: null,
    held: null,
    setPaused: liveDefaults.setPaused,
  });
  useMetaStore.setState({ clockSkewMs: 0, meta: null });
  useAuthStore.setState({ mode: 'pending', session: null, idpUnavailable: null });
  useUiStore.setState({ paletteOpen: false });
  useThemeStore.setState({ pref: 'dark', theme: 'dark' });
});

describe('Header: the feed state', () => {
  it('says it is connecting before the first update', () => {
    render(<Header />);
    expect(screen.getByText('connecting').getAttribute('title')).toBe('Connecting…');
  });

  it('names the healthy feed’s transport', () => {
    useLiveStore.setState({ mode: 'stream', lastOkAt: Date.now() });
    const { unmount } = render(<Header />);
    expect(screen.getByText('live · stream').getAttribute('title')).toMatch(/Live over SSE/);
    unmount();
    useLiveStore.setState({ mode: 'poll', lastOkAt: Date.now() });
    render(<Header />);
    expect(screen.getByText('live · poll').getAttribute('title')).toMatch(/2 s poll/);
  });

  it('says the feed is down, with the reason in its title', () => {
    useLiveStore.setState({ mode: 'poll', error: 'HTTP 502' });
    render(<Header />);
    expect(screen.getByText('feed down').getAttribute('title')).toBe('The live feed is unavailable: HTTP 502');
  });

  it('turns stale when nothing has arrived for three poll cycles — but not while paused', () => {
    useLiveStore.setState({ mode: 'poll', lastOkAt: Date.now() - 60_000 });
    const { unmount } = render(<Header />);
    expect(screen.getByText('feed stale')).toBeTruthy();
    unmount();
    useLiveStore.setState({ paused: true, pausedAtMs: Date.now() });
    render(<Header />);
    expect(screen.queryByText('feed stale')).toBeNull();
  });

  it('re-asks the staleness question as time passes with nothing arriving', () => {
    vi.useFakeTimers();
    useLiveStore.setState({ mode: 'poll', lastOkAt: Date.now() });
    render(<Header />);
    expect(screen.getByText('live · poll')).toBeTruthy();
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.getByText('feed stale')).toBeTruthy();
  });

  it('marks a background gap it never observed', () => {
    useLiveStore.setState({ mode: 'stream', lastOkAt: Date.now(), gapMs: 4 * 60_000 });
    render(<Header />);
    const chip = screen.getByText('unobserved 4m 00s');
    expect(chip.getAttribute('aria-label')).toBe(
      'This tab was in the background for 4m 00s. That gap was never observed and is not drawn.',
    );
  });
});

describe('Header: clock, pause, theme, search', () => {
  it('states the zone, and names a skewed browser clock', () => {
    const { unmount } = render(<Header />);
    expect(screen.getByText(/^times in /)).toBeTruthy();
    unmount();
    useMetaStore.setState({ clockSkewMs: 5 * 60_000 });
    const second = render(<Header />);
    const ahead = screen.getByText('clock 5m 00s ahead');
    expect(ahead.getAttribute('aria-label')).toMatch(/5m 00s ahead of the service’s/);
    second.unmount();
    useMetaStore.setState({ clockSkewMs: -90_000 });
    render(<Header />);
    expect(screen.getByText('clock 1m 30s behind').getAttribute('aria-label')).toMatch(/1m 30s behind the service’s/);
  });

  it('pauses and resumes from the button, stating the frozen instant', () => {
    useLiveStore.setState({ snapshot: { atMs: Date.UTC(2026, 10, 4, 20, 23, 58), live: [], ended: [] } });
    render(<Header />);
    const btn = screen.getByRole('button', { name: /pause/ });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(useLiveStore.getState().paused).toBe(true);
    const frozen = screen.getByRole('button', { name: /^frozen at / });
    expect(frozen.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(frozen);
    expect(useLiveStore.getState().paused).toBe(false);
  });

  it('pauses on space or P, but never steals a keystroke from a field or a modified key', () => {
    render(
      <>
        <Header />
        <input aria-label="field" />
        <textarea aria-label="area" />
      </>,
    );
    fireEvent.keyDown(window, { key: ' ' });
    expect(useLiveStore.getState().paused).toBe(true);
    fireEvent.keyDown(window, { key: 'P' });
    expect(useLiveStore.getState().paused).toBe(false);

    fireEvent.keyDown(screen.getByLabelText('field'), { key: ' ' });
    fireEvent.keyDown(screen.getByLabelText('area'), { key: 'p' });
    fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'x' });
    expect(useLiveStore.getState().paused).toBe(false);
  });

  it('cycles the theme dark → light → system → dark', () => {
    render(<Header />);
    fireEvent.click(screen.getByRole('button', { name: 'Theme: dark. Switch to light.' }));
    expect(useThemeStore.getState().pref).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Theme: light. Switch to the system’s.' }));
    expect(useThemeStore.getState().pref).toBe('system');
    fireEvent.click(screen.getByRole('button', { name: 'Theme: follows the system. Switch to dark.' }));
    expect(useThemeStore.getState().pref).toBe('dark');
  });

  it('opens the command palette from the search button, labelled with the platform’s shortcut', () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'MacIntel' });
    render(<Header />);
    const search = screen.getByRole('button', { name: 'Open the command palette' });
    expect(search.textContent).toContain('⌘K');
    fireEvent.click(search);
    expect(useUiStore.getState().paletteOpen).toBe(true);
  });
});

describe('Header: who is signed in', () => {
  it('renders nothing outside OIDC mode', () => {
    useAuthStore.setState({ mode: 'none', session: null });
    render(<Header />);
    expect(screen.queryByRole('button', { name: 'sign out' })).toBeNull();
    expect(fetchMe).not.toHaveBeenCalled();
  });

  it('names the signed-in operator and signs out', async () => {
    const logout = vi.fn(async () => undefined);
    useAuthStore.setState({ mode: 'oidc', session: { logout } as unknown as AuthSession });
    render(<Header />);
    expect(await screen.findByText('ops@example.test')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'sign out' }));
    expect(logout).toHaveBeenCalled();
  });

  it('falls back to the subject, and still offers sign-out when /v1/me fails', async () => {
    fetchMe.mockResolvedValueOnce({ subject: 'sub-42' });
    useAuthStore.setState({ mode: 'oidc', session: { logout: vi.fn() } as unknown as AuthSession });
    const { unmount } = render(<Header />);
    expect(await screen.findByText('sub-42')).toBeTruthy();
    unmount();

    fetchMe.mockRejectedValueOnce(new Error('HTTP 500'));
    render(<Header />);
    await waitFor(() => expect(fetchMe).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'sign out' })).toBeTruthy();
    expect(screen.queryByText('sub-42')).toBeNull();
  });
});

describe('Nav: the active section', () => {
  it('lights History for the pages reached from it', () => {
    navigate('#/session/0123456789abcdef01234567');
    render(<Nav />);
    expect(screen.getByRole('link', { name: 'History' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Live' }).getAttribute('aria-current')).toBeNull();
  });

  it('lights the section it is on', () => {
    navigate('#/fleet');
    render(<Nav />);
    expect(screen.getByRole('link', { name: 'Fleet' }).getAttribute('aria-current')).toBe('page');
  });
});

describe('IdpBanner', () => {
  it('says the server cannot reach its identity provider, and nothing otherwise', () => {
    const { container, rerender } = render(<IdpBanner />);
    expect(container.textContent).toBe('');
    act(() => useAuthStore.setState({ idpUnavailable: 'discovery failed' }));
    rerender(<IdpBanner />);
    expect(screen.getByRole('alert').textContent).toMatch(/cannot reach its identity provider.*\(discovery failed\)/s);
  });
});

describe('DesktopOnly', () => {
  function stubMatchMedia(matches: boolean) {
    const listeners = new Set<() => void>();
    const mq = {
      matches,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    };
    vi.stubGlobal('matchMedia', () => mq);
    return {
      set(m: boolean) {
        mq.matches = m;
        for (const l of listeners) l();
      },
    };
  }

  it('says a dense view is desktop-only on a narrow screen, and follows a resize', () => {
    const mq = stubMatchMedia(false);
    render(<DesktopOnly what="The broadcast timeline" />);
    expect(screen.queryByRole('note')).toBeNull();
    act(() => mq.set(true));
    expect(screen.getByRole('note').textContent).toMatch(/^The broadcast timeline is desktop-only/);
    act(() => mq.set(false));
    expect(screen.queryByRole('note')).toBeNull();
  });
});
