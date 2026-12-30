// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// R36 (docs/86 TU1): dark by default, light on request, or the OS's choice —
// resolved here and written to <html data-theme> so the canvas charts can
// re-render on it. The store reads storage when the module loads, so each test
// imports a fresh copy.

const KEY = 'gawk-telemetry.theme';

/** A controllable `prefers-color-scheme: light` query. */
function fakeOs(light: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    matches: light,
    media: '(prefers-color-scheme: light)',
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  };
  vi.stubGlobal('matchMedia', () => mq);
  return {
    listeners,
    set(next: boolean) {
      mq.matches = next;
      for (const cb of listeners) cb();
    },
  };
}

async function load() {
  vi.resetModules();
  return import('./theme.ts');
}

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('theme', () => {
  it('is dark by default, and writes the theme to the page on install', async () => {
    fakeOs(true);
    const { useThemeStore, installTheme } = await load();
    expect(useThemeStore.getState()).toMatchObject({ pref: 'dark', theme: 'dark' });
    installTheme();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('restores a saved preference and ignores a garbage one', async () => {
    fakeOs(false);
    localStorage.setItem(KEY, 'light');
    expect((await load()).useThemeStore.getState().theme).toBe('light');
    localStorage.setItem(KEY, 'purple');
    expect((await load()).useThemeStore.getState().pref).toBe('dark');
  });

  it('saves and applies a new preference', async () => {
    fakeOs(false);
    const { useThemeStore } = await load();
    useThemeStore.getState().setPref('light');
    expect(localStorage.getItem(KEY)).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(useThemeStore.getState()).toMatchObject({ pref: 'light', theme: 'light' });
  });

  it('follows the OS while the preference is "system", and stops when uninstalled', async () => {
    const os = fakeOs(false);
    const { useThemeStore, installTheme } = await load();
    useThemeStore.getState().setPref('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    const uninstall = installTheme();
    os.set(true);
    expect(useThemeStore.getState().theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    uninstall();
    expect(os.listeners.size).toBe(0);
  });

  it('ignores an OS change while an explicit theme is chosen', async () => {
    const os = fakeOs(false);
    const { useThemeStore, installTheme } = await load();
    useThemeStore.getState().setPref('dark');
    installTheme();
    const before = useThemeStore.getState();
    os.set(true);
    expect(useThemeStore.getState()).toBe(before);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('still works with storage and matchMedia unavailable', async () => {
    vi.stubGlobal('matchMedia', () => {
      throw new Error('no matchMedia');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { useThemeStore, installTheme, resolveTheme } = await load();
    expect(useThemeStore.getState().theme).toBe('dark');
    expect(resolveTheme('system')).toBe('dark');
    useThemeStore.getState().setPref('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(() => installTheme()()).not.toThrow();
  });
});
