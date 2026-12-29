// @vitest-environment jsdom
//
// BroadcasterScreen start-failure states. createBroadcastSession is mocked so
// each test scripts the session's callback/rejection sequence; the sessions
// contract (workerBroadcastSession/BroadcastPipeline) is that a start()
// rejection fires NO onEnded — the caller owns the error surface — so the
// screen must fully reset the stage itself, including after onSourceStream
// already flipped it to LIVE.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import iconStyles from '../../ui/IconButton.module.css';
import styles from './broadcaster.module.css';
import { HomeIcon } from '../../ui/Icons';
import type { BroadcastCallbacks } from '../../transport/broadcaster';

const { created, scripts, sessionGate } = vi.hoisted(() => {
  interface FakeSession {
    callbacks: BroadcastCallbacks;
    broadcastId?: string;
    grant?: Promise<unknown>;
    start(): Promise<void>;
    stop(opts?: { end?: boolean }): Promise<void>;
    stopped: boolean;
    stopOpts: Array<{ end?: boolean } | undefined>;
    setLadder(): void;
    setEncoderSettings(): void;
    setDelivery(delivery: string): void;
    deliveries: string[];
  }
  const created: FakeSession[] = [];
  // One script per createBroadcastSession call, consumed in order; a script
  // drives the callbacks and resolves/rejects like the real session's start().
  const scripts: Array<(cbs: BroadcastCallbacks) => Promise<void>> = [];
  // When set, createBroadcastSession resolves only once this settles (the
  // worker boot the real one awaits).
  const sessionGate = { value: null as Promise<void> | null };
  return { created, scripts, sessionGate };
});

vi.mock('./workerBroadcastSession', () => ({
  createBroadcastSession: async (
    _config: unknown,
    _url: string,
    _opts: unknown,
    callbacks: BroadcastCallbacks,
    broadcastId?: string,
    grant?: Promise<unknown>,
  ) => {
    if (sessionGate.value) await sessionGate.value;
    const script = scripts.shift();
    if (!script) throw new Error('test bug: no session script queued');
    const session = {
      callbacks,
      broadcastId,
      grant,
      stopped: false,
      stopOpts: [] as Array<{ end?: boolean } | undefined>,
      start: () => script(callbacks),
      stop: async (opts?: { end?: boolean }) => {
        session.stopped = true;
        session.stopOpts.push(opts);
        callbacks.onEnded();
      },
      setLadder: () => {},
      setEncoderSettings: () => {},
      deliveries: [] as string[],
      setDelivery: (d: string) => {
        session.deliveries.push(d);
      },
    };
    created.push(session);
    return session;
  },
}));

import { BroadcasterScreen } from './BroadcasterScreen';
import { TOUCH_QUERY } from '../../lib/touch';
import { SLOW_CONNECT_MS } from '../../lib/slowConnectHint';
import { BroadcastStartError, type BroadcastStats } from '../../transport/broadcaster';
import { acceptCurrentTerms } from '../terms/acceptance';
import { useTransportStore } from '../../state/transportStore';
import { useBroadcastSettingsStore } from '../../state/broadcastSettingsStore';
import { BUNDLED_TERMS_VERSION, SITE_DOWNLOAD_URL } from '../../config';
import {
  AUDIO_NOTE,
  AUDIO_SETTINGS,
  AUDIO_TIP,
  HINT_AUDIO_MISSING_KEY,
  HINT_WINDOW_SHARE_KEY,
  NATIVE_TIP,
  tipText,
  WHOLE_SCREEN_TIP,
  PHONE_TIPS,
  NOTHING_SHARED_BLOCKED,
  NOTHING_SHARED_TEXT,
  NOTHING_SHARED_TITLE,
  PICKER_WAIT_TITLE,
  START_CONNECT_ERROR,
  SYSTEM_BLOCKED_ERROR,
  WINDOW_NOTE,
} from './captureGuidance';

const fakeStream = { getTracks: () => [] } as unknown as MediaStream;

// A display stream whose single video track reports a capture surface, so the
// window-share note can be exercised. Fully shaped for the optional-chained
// read in BroadcasterScreen.
function streamWithSurface(surface?: string): MediaStream {
  const track = { getSettings: () => ({ displaySurface: surface }) } as unknown as MediaStreamTrack;
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
}

// Make audioLaneSupported() report true (jsdom lacks both globals, so the
// default is Firefox-like / unsupported).
function enableChromiumAudio(): void {
  (globalThis as Record<string, unknown>).AudioEncoder = function () {};
  (globalThis as Record<string, unknown>).MediaStreamTrackProcessor = function () {};
}
function disableChromiumAudio(): void {
  delete (globalThis as Record<string, unknown>).AudioEncoder;
  delete (globalThis as Record<string, unknown>).MediaStreamTrackProcessor;
}

// Drive a session straight to a live broadcast with the given capture
// surface + audio state, so the reactive notes can be asserted.
function goLive(surface: string, audioState: BroadcastStats['audioState']) {
  scripts.push(async (cbs) => {
    cbs.onSourceStream(streamWithSurface(surface));
    cbs.onStats({ audioState } as BroadcastStats);
  });
  render(<BroadcasterScreen />);
  startBroadcast();
}

beforeEach(() => {
  created.length = 0;
  scripts.length = 0;
  sessionGate.value = null;
  // Skip the publish-secret modal (vitest runs with import.meta.env.DEV, and
  // requiresPublishSecret() falls back to isDevEnvironment()).
  window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  // Pre-accept the terms so these behaviour tests exercise the start
  // flow, not the gate. The gate has its own describe below (which clears it).
  localStorage.clear();
  acceptCurrentTerms();
  // jsdom's HTMLMediaElement implements neither srcObject nor play(); the
  // preview effect touches both.
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get: () => null,
    set: () => {},
  });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});

afterEach(() => {
  cleanup();
  delete window.__GAWK_CONFIG__;
  localStorage.clear();
});

// On its own: the room a stream opens by default has its tests in
// BroadcasterScreen.room.test.tsx.
function startBroadcast() {
  const noRoom = screen.queryByRole('button', { name: 'Don’t create the room' });
  if (noRoom) fireEvent.click(noRoom);
  fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
}

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3.1 Mobile/15E148 Safari/604.1';

describe('BroadcasterScreen start nobody answers (iCloud Private Relay)', () => {
  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_SAFARI);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

  it('says so while it waits, and on the error card after it', async () => {
    let fail: (e: Error) => void = () => {};
    scripts.push(() => new Promise((_, reject) => (fail = reject)));
    render(<BroadcasterScreen />);
    startBroadcast();
    await pass(0);
    expect(screen.getByText('Starting…')).toBeTruthy();
    expect(screen.queryByText(/Private Relay/)).toBeNull();
    await pass(SLOW_CONNECT_MS);
    expect(screen.getByText(/Private Relay/)).toBeTruthy();
    await act(async () => fail(new BroadcastStartError('connect', new Error('no answer'))));
    expect(screen.getByText('Couldn’t start')).toBeTruthy();
    expect(screen.getByText(/Private Relay/)).toBeTruthy();
  });

  // "Starting…" also covers the time spent in the screen picker.
  it('says nothing once the relay has answered, however long the picker is open', async () => {
    scripts.push((cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      return new Promise(() => {});
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await pass(0);
    await pass(SLOW_CONNECT_MS * 3);
    expect(screen.getByText('Starting…')).toBeTruthy();
    expect(screen.queryByText(/Private Relay/)).toBeNull();
  });
});

describe('BroadcasterScreen start failure after capture', () => {
  // The dark-screen-claiming-LIVE bug: onSourceStream flips the stage to
  // LIVE, then start() rejects (phase 'capture' — e.g. the worker-side frame
  // pump failed after the share picker). No onEnded follows by contract, so
  // the screen itself must drop the stage and show the error card.
  it('mint path: shows the error card, not a dead LIVE stage', async () => {
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
      throw new BroadcastStartError('capture', new Error('frame pump failed'));
    });

    render(<BroadcasterScreen />);
    startBroadcast();

    await waitFor(() => expect(screen.getByText('Couldn’t start')).toBeTruthy());
    expect(screen.getByText('frame pump failed')).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
    expect(screen.queryByText('LIVE')).toBeNull();
  });

  it('reclaim path: shows the error card, not a dead LIVE stage', async () => {
    // First broadcast succeeds and announces an ID, so the next start
    // reclaims (activeId set) and its failure lands in the reclaim catch.
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });

    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy(),
    );

    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
      throw new BroadcastStartError('capture', new Error('frame pump failed'));
    });
    startBroadcast();

    await waitFor(() => expect(screen.getByText('Couldn’t start')).toBeTruthy());
    expect(screen.queryByText('LIVE')).toBeNull();
  });
});

// docs/79 D9: the Stop button ends the broadcast for its viewers (4014);
// leaving the page keeps the relay's grace.
describe('BroadcasterScreen Stop ends the broadcast (R78)', () => {
  it('the Stop button requests an end stop', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(created[0].stopped).toBe(true));
    expect(created[0].stopOpts).toEqual([{ end: true }]);
  });

  // Review on #920: the live stage's root is the node that goes fullscreen,
  // and the screen after Stop reuses it, so fullscreen outlived the stage
  // onto a card with no way out but the browser's Esc.
  it('Stop from fullscreen leaves fullscreen', async () => {
    let fsEl: Element | null = null;
    const exit = vi.fn(async () => {
      fsEl = null;
    });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    const req = vi.fn(async () => {});
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: req });
    try {
      scripts.push(async (cbs) => {
        cbs.onBroadcastId?.('AB2CD3');
        cbs.onSourceStream(fakeStream);
      });
      render(<BroadcasterScreen />);
      startBroadcast();
      await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
      fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
      expect(req).toHaveBeenCalledOnce();
      // The element it was called on is now the fullscreen one.
      fsEl = req.mock.contexts[0] as Element;
      fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
      await waitFor(() => expect(created[0].stopped).toBe(true));
      await waitFor(() => expect(screen.queryByText('LIVE')).toBeNull());
      expect(exit).toHaveBeenCalled();
    } finally {
      delete (document as unknown as Record<string, unknown>).fullscreenElement;
      delete (document as unknown as Record<string, unknown>).exitFullscreen;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).requestFullscreen;
    }
  });

  // Top says what it is, bottom is what you do — the viewer's and the
  // room's split: LIVE, the code and the count stay in the top bar with
  // the Room toggle; stats, settings and Stop sit in a bottom-right bar.
  it('keeps identity in the top bar and the actions in a bottom bar', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    const top = within(screen.getByTestId('broadcaster-topbar'));
    expect(top.getByTitle('Stream code').textContent).toBe('AB2CD3');
    expect(top.getByTestId('live-badge')).toBeTruthy();
    // The room is in Settings, not a button of its own.
    expect(screen.queryByRole('button', { name: 'Room' })).toBeNull();
    const bar = within(screen.getByTestId('broadcaster-actions'));
    const labels = bar.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    // F3/F5: the shared order — stats · settings · ⋮ · fullscreen · exit.
    expect(labels).toEqual(['Show stats', 'Settings', 'More options', 'Fullscreen', 'Stop streaming']);
    expect(top.queryByRole('button', { name: 'Stop streaming' })).toBeNull();
    // F6: Stop is the destructive action and must render red.
    expect(bar.getByRole('button', { name: 'Stop streaming' }).classList.contains(iconStyles.danger)).toBe(true);
  });

  // UX audit F5: the same ⋮ skeleton as the viewer's and the room's.
  // The live stage is what goes fullscreen, and only its subtree is drawn
  // then: a menu outside it would be invisible in fullscreen.
  it('opens ⋮ inside the live stage, the element that goes fullscreen', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    const bar = screen.getByTestId('broadcaster-actions');
    fireEvent.click(within(bar).getByRole('button', { name: 'More options' }));
    const host = screen.getByRole('menu').parentElement!;
    expect(host).not.toBe(document.body);
    expect(host.contains(bar)).toBe(true);
    expect(host.querySelector('video')).toBeTruthy();
  });

  it('⋮ carries Stats, Fullscreen, Settings, Copy link, Terms of use and Stop', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    const bar = within(screen.getByTestId('broadcaster-actions'));
    fireEvent.click(bar.getByRole('button', { name: 'More options' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual([
      'Stats',
      'Fullscreen',
      'Settings…',
      'Copy link',
      'Terms of use',
      'Stop streaming',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(bar.getByRole('button', { name: 'Hide stats' })).toBeTruthy();
    fireEvent.click(bar.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings…' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
  });

  it('unmounting stops plainly', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    const { unmount } = render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    unmount();
    expect(created[0].stopped).toBe(true);
    expect(created[0].stopOpts.every((o) => !o?.end)).toBe(true);
  });
});

// UX audit F13: the plain live stage's bars fade after the viewer's idle
// period, as the viewer's and the room's do; a move brings them back.
describe('BroadcasterScreen live bars fade when idle (F13)', () => {
  const bars = () => [screen.getByTestId('broadcaster-topbar'), screen.getByTestId('broadcaster-actions')];
  const hidden = () => bars().map((b) => b.classList.contains(styles.chromeHidden));

  async function live(stats: Partial<BroadcastStats> = {}) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
      cbs.onStats({ audioState: 'off', ...stats } as BroadcastStats);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    await act(async () => {});
  }
  afterEach(() => vi.useRealTimers());

  it('fades both bars after 3 s without a move, and a move brings them back', async () => {
    await live();
    expect(hidden()).toEqual([false, false]);
    act(() => vi.advanceTimersByTime(3100));
    expect(hidden()).toEqual([true, true]);
    fireEvent.pointerMove(window);
    expect(hidden()).toEqual([false, false]);
  });

  it('stays while ⋮ is open', async () => {
    await live();
    fireEvent.click(within(screen.getByTestId('broadcaster-actions')).getByRole('button', { name: 'More options' }));
    act(() => vi.advanceTimersByTime(5000));
    expect(hidden()).toEqual([false, false]);
  });

  it('stays while a warning is up: the streamer has to see it', async () => {
    await live({ uplinkWarning: true });
    act(() => vi.advanceTimersByTime(5000));
    expect(hidden()).toEqual([false, false]);
  });
});

// BUGS.md "Broadcaster screen shows LIVE indefinitely if the broadcast worker
// dies silently": WorkerBroadcastSession's liveness check reports a dead
// worker as onError, then onEnded. The screen must land on the
// stopped-while-live card, not back on a bare Start card or a frozen LIVE.
describe('BroadcasterScreen worker lost mid-broadcast', () => {
  it('onError then onEnded after LIVE shows "Your broadcast stopped" with the message', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());

    const { WORKER_SILENCE_MESSAGE } = await vi.importActual<typeof import('./workerBroadcastSession')>(
      './workerBroadcastSession',
    );
    act(() => {
      created[0].callbacks.onError(new Error(WORKER_SILENCE_MESSAGE));
      created[0].callbacks.onEnded();
    });

    expect(screen.getByRole('heading', { name: 'Your broadcast stopped' })).toBeTruthy();
    expect(screen.getByText(WORKER_SILENCE_MESSAGE)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
    expect(screen.queryByText('LIVE')).toBeNull();
  });
});

describe('BroadcasterScreen left while the session is being created', () => {
  // Nothing owns a session created after unmount: started, it would publish
  // under a fresh ID that no page will ever stop.
  it('stops the session instead of starting it', async () => {
    let boot!: () => void;
    sessionGate.value = new Promise((r) => (boot = r));
    let started = 0;
    scripts.push(async () => {
      started++;
    });
    const { unmount } = render(<BroadcasterScreen />);
    startBroadcast();
    unmount();
    boot();
    await waitFor(() => expect(created).toHaveLength(1));
    await act(async () => {});
    expect(started).toBe(0);
    expect(created[0].stopped).toBe(true);
  });
});

// The terms acknowledgment gate sits ahead of connect: nothing touches the
// transport until the broadcaster has agreed (once per terms version).
// Viewers are never gated (covered elsewhere); this is the broadcaster gate.
describe('BroadcasterScreen terms acknowledgment gate', () => {
  beforeEach(() => {
    // Undo the outer pre-accept so these tests see the gate.
    localStorage.clear();
  });

  it('first start shows the terms modal and connects nothing', () => {
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.getByText('Before you broadcast')).toBeTruthy();
    // The strong guarantee: no session was created (no connect happened).
    expect(created.length).toBe(0);
  });

  it('Agree persists acceptance and proceeds to start', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    fireEvent.click(screen.getByRole('button', { name: /agree/i }));
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(created.length).toBe(1);
    expect(localStorage.getItem('gawk:terms-accepted')).toBe(BUNDLED_TERMS_VERSION);
  });

  it('Cancel connects nothing and stays idle', () => {
    render(<BroadcasterScreen />);
    startBroadcast();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(screen.queryByText('Before you broadcast')).toBeNull();
    expect(created.length).toBe(0);
    expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy();
  });

  it('does not re-prompt once the current version is accepted', async () => {
    acceptCurrentTerms();
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText('Before you broadcast')).toBeNull();
  });

  // R100 (docs/103 §5.8, docs/29 D7): the bundled terms moved with the
  // zero-tolerance clause, so a broadcaster who agreed to the R89 terms
  // (2026-11-29) is asked again before the next broadcast.
  it('re-prompts a broadcaster who agreed to the terms before R100', () => {
    localStorage.setItem('gawk:terms-accepted', '2026-11-29');
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.getByText('Before you broadcast')).toBeTruthy();
    expect(created.length).toBe(0);
  });

  it('re-prompts when the terms version has been bumped', () => {
    acceptCurrentTerms(); // accepts the bundled version
    window.__GAWK_CONFIG__ = { requirePublishSecret: false, termsVersion: '2099-01-01' };
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.getByText('Before you broadcast')).toBeTruthy();
    expect(created.length).toBe(0);
  });
});

// Browser-aware capture & audio guidance. The two hard UX constraints are the
// load-bearing assertions here — it must not add a step to Start, and it must
// not fire on a healthy broadcast.
describe('BroadcasterScreen capture & audio guidance (R24)', () => {
  afterEach(disableChromiumAudio);

  // The tips render as <p> lines whose linked copy spans several nodes, so
  // assert on the assembled text, not a single text node.
  const tipLines = () =>
    Array.from(document.querySelectorAll('#sharing-tips p')).map((p) => p.textContent);
  const downloadLinks = () =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>('#sharing-tips a')).filter(
      (a) => a.getAttribute('href') === SITE_DOWNLOAD_URL,
    );

  // P3 (F9): one panel shell. Settings closes with an X in the
  // head or with Esc, like every other panel; no "Done".
  it('folds the encoder controls away, and opens them when one is changed', () => {
    const advanced = () => screen.getByRole('dialog', { name: 'Settings' }).querySelector('details')!;
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(advanced().open).toBe(false);
    expect(advanced().contains(screen.getByLabelText('Codec'))).toBe(true);
    cleanup();
    useBroadcastSettingsStore.getState().setHwPreference('software');
    try {
      render(<BroadcasterScreen />);
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      expect(advanced().open).toBe(true);
    } finally {
      useBroadcastSettingsStore.getState().setHwPreference('auto');
    }
  });

  it('Settings starts with what going live does about a room, in words', () => {
    render(<BroadcasterScreen />);
    expect(screen.queryByRole('button', { name: 'Room' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('One link for everyone: friends watch and can add their own streams.')).toBeTruthy();
    const titles = within(screen.getByRole('dialog', { name: 'Settings' })).getAllByRole('heading').map((h) => h.textContent);
    expect(titles.slice(0, 2)).toEqual(['When you go live', 'Stream quality']);
  });

  it('Settings closes with an X or Esc, never a Done button', () => {
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('Stream quality')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Stream quality')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  });

  // P2: the power glyph means "leave"; Home gets a house.
  it('marks Home on the start card with the house icon, not the exit glyph', () => {
    render(<BroadcasterScreen />);
    const home = screen.getByRole('button', { name: /home/i }).querySelector('svg')!.outerHTML;
    const { container } = render(<HomeIcon />);
    expect(home).toBe(container.querySelector('svg')!.outerHTML);
  });

  // ── Mobile review F1: phones ──
  // Android browsers and Safari before iOS 27 have no getDisplayMedia. The
  // page says so up front instead of failing with "getDisplayMedia is not a
  // function" after a tap.
  it('a browser without screen sharing says so and offers no Start', () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
    try {
      render(<BroadcasterScreen />);
      expect(screen.getByRole('heading', { name: 'This browser can’t share its screen' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /start a stream/i })).toBeNull();
      expect(screen.getByRole('button', { name: 'Send this page to a computer' })).toBeTruthy();
    } finally {
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    }
  });

  // Safari on iOS 27 shares the screen: the page speaks to a phone there,
  // with no alt-tab or Windows/macOS/Linux lines.
  it('a touch screen that can share gets phone copy and phone tips', () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: () => {} } });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      enableChromiumAudio();
      render(<BroadcasterScreen />);
      expect(screen.getByText('Share your screen; you’ll get a code to hand out.')).toBeTruthy();
      expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy();
      expect(screen.queryByText(WHOLE_SCREEN_TIP)).toBeNull();
      expect(screen.getByText(PHONE_TIPS[0])).toBeTruthy();
    } finally {
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      vi.unstubAllGlobals();
    }
  });

  // Safari's getDisplayMedia never returns an audio track, so a phone that
  // can't run the audio lane is told before the tap, not promised sound.
  it('a touch screen that can share but not capture sound says so up front', () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: () => {} } });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(<BroadcasterScreen />);
      expect(screen.getByText('Share your screen, without sound; you’ll get a code to hand out.')).toBeTruthy();
      expect(tipLines()).toContain(
        'This browser can share the picture but not the sound. To include sound, start the stream on a computer.',
      );
      fireEvent.click(screen.getByRole('button', { name: /settings/i }));
      expect(
        screen.getByText('Not supported in this browser — video only. Start the stream on a computer for sound.'),
      ).toBeTruthy();
      expect(screen.queryByText(/sharing sheet shares sound/)).toBeNull();
    } finally {
      delete (navigator as { mediaDevices?: unknown }).mediaDevices;
      vi.unstubAllGlobals();
    }
  });

  // ── Pre-start "Sharing tips" ──
  it('CG2.1: the tips disclosure is present and collapsed by default', () => {
    render(<BroadcasterScreen />);
    const toggle = screen.getByRole('button', { name: /sharing tips/i });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('CG2.2: shows the whole-screen tip and the Chromium audio tip on Chromium', () => {
    enableChromiumAudio();
    render(<BroadcasterScreen />);
    expect(screen.getByText(WHOLE_SCREEN_TIP)).toBeTruthy();
    expect(tipLines()).toContain(tipText(AUDIO_TIP.chromium));
    expect(tipLines()).not.toContain(tipText(AUDIO_TIP.unsupported));
  });

  it('CG2.2: shows the unsupported audio tip on Firefox (no audio globals)', () => {
    render(<BroadcasterScreen />);
    expect(tipLines()).toContain(tipText(AUDIO_TIP.unsupported));
    expect(tipLines()).not.toContain(tipText(AUDIO_TIP.chromium));
  });

  // The native pointer is browser-independent: per-app audio is out of reach
  // for every browser picker, so it shows either way — and wherever the copy
  // names the native apps it links to the download page.
  it('CG2.2: shows the native per-app audio tip, linked, in either browser', () => {
    const { unmount } = render(<BroadcasterScreen />);
    expect(tipLines()).toContain(tipText(NATIVE_TIP));
    // Firefox: the audio tip names them too, so both lines carry the link.
    expect(downloadLinks()).toHaveLength(2);
    unmount();
    enableChromiumAudio();
    render(<BroadcasterScreen />);
    expect(tipLines()).toContain(tipText(NATIVE_TIP));
    expect(downloadLinks()).toHaveLength(1);
  });

  it('CG2.3: toggling the tips fires no session (the Start path is untouched)', () => {
    render(<BroadcasterScreen />);
    const toggle = screen.getByRole('button', { name: /sharing tips/i });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(created.length).toBe(0);
    // The Start button is still the one, unchanged entry point.
    expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy();
  });

  // ── Reactive live notes ──
  it('CG3.1: renders and dismisses the audio note on Chromium no-track', async () => {
    enableChromiumAudio();
    goLive('monitor', 'no-track');
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());

    expect(screen.getByText(AUDIO_NOTE.noTrack)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Dismiss audio note'));
    expect(screen.queryByText(AUDIO_NOTE.noTrack)).toBeNull();
    expect(localStorage.getItem(HINT_AUDIO_MISSING_KEY)).toBe('1');
  });

  it('CG3.2: never renders an audio note on Firefox (no audio capability)', async () => {
    // No audio globals → audioLaneSupported() false → no nag, any state.
    goLive('monitor', 'no-track');
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText(AUDIO_NOTE.noTrack)).toBeNull();
  });

  it('CG3.3: the window note tracks the capture surface', async () => {
    enableChromiumAudio();
    goLive('window', 'active'); // active audio isolates the window note
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.getByText(WINDOW_NOTE)).toBeTruthy();

    cleanup();
    scripts.length = 0;
    created.length = 0;
    goLive('monitor', 'active');
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText(WINDOW_NOTE)).toBeNull();
  });

  it('CG3.4: a previously-dismissed note does not re-render', async () => {
    enableChromiumAudio();
    localStorage.setItem(HINT_AUDIO_MISSING_KEY, '1');
    goLive('monitor', 'no-track');
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText(AUDIO_NOTE.noTrack)).toBeNull();
  });

  it('CG3.5: the happy path renders ZERO notes (active audio, whole screen)', async () => {
    enableChromiumAudio();
    goLive('monitor', 'active');
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText(AUDIO_NOTE.noTrack)).toBeNull();
    expect(screen.queryByText(AUDIO_NOTE.unavailable)).toBeNull();
    expect(screen.queryByText(WINDOW_NOTE)).toBeNull();
  });

  it('CG3.6: the two notes dismiss independently', async () => {
    enableChromiumAudio();
    goLive('window', 'no-track'); // both notes present
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.getByText(AUDIO_NOTE.noTrack)).toBeTruthy();
    expect(screen.getByText(WINDOW_NOTE)).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Dismiss audio note'));
    expect(screen.queryByText(AUDIO_NOTE.noTrack)).toBeNull();
    // The window note survives — and its own key was not written.
    expect(screen.getByText(WINDOW_NOTE)).toBeTruthy();
    expect(localStorage.getItem(HINT_WINDOW_SHARE_KEY)).toBeNull();
  });

  // ── Settings echo ──
  it('CG4.1: the settings panel shows the browser-correct audio line', () => {
    enableChromiumAudio();
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: /settings/i }));
    expect(screen.getByText(AUDIO_SETTINGS.chromium)).toBeTruthy();
    expect(screen.queryByText(AUDIO_SETTINGS.unsupported)).toBeNull();
  });
});

// The publish-secret prompt is decided per resolved server —
// config.requirePublishSecret governs only the pinned default, and a
// non-default server prompts exactly when its entry holds no secret. A
// secret-less connect failure against a non-default relay is offered as
// "may require a secret" + retry, never a dead end.
describe('BroadcasterScreen per-server secret prompt (R37 F3)', () => {
  beforeEach(() => {
    const s = useTransportStore.getState();
    s.setSessionOverride(null);
    s.reloadFromStorage();
    s.selectServer('default');
  });

  // The store is a module singleton — clear the override/selection so later
  // describes start from the default server.
  afterEach(() => {
    act(() => {
      const s = useTransportStore.getState();
      s.setSessionOverride(null);
      s.selectServer('default');
    });
  });

  it('does not prompt on the default server when the deployment does not require one', () => {
    scripts.push(async () => {});
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
  });

  it('prompts on a non-default server with no stored secret', () => {
    act(() => {
      useTransportStore.getState().setSessionOverride('https://foreign.example:4433');
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.getByRole('dialog', { name: 'Publish secret' })).toBeTruthy();
  });

  it('skips the prompt on a non-default server whose entry stores a secret', async () => {
    const store = useTransportStore.getState();
    const id = store.addServer({
      label: 'Secured',
      url: 'https://foreign.example:4433',
      publishSecret: 'stored-secret',
    })!;
    act(() => useTransportStore.getState().selectServer(id));
    scripts.push(async () => {});
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
    await waitFor(() => expect(created).toHaveLength(1));
    // Cleanup: drop the entry so later describes see a clean list.
    act(() => useTransportStore.getState().removeServer(id));
  });

  it('offers secret entry + retry when a secret-less connect to a non-default relay fails', async () => {
    const store = useTransportStore.getState();
    const id = store.addServer({ label: 'Maybe secured', url: 'https://foreign2.example:4433' })!;
    act(() => useTransportStore.getState().selectServer(id));
    // The entry has no secret — the pre-start prompt appears; submit empty to
    // attempt without one (the open-relay hope), which then 401s.
    scripts.push(async () => {
      throw new BroadcastStartError('connect', new Error('opening handshake failed'));
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    // Pre-start prompt (empty secret) — continue without one.
    fireEvent.click(screen.getByRole('button', { name: 'Start streaming' }));
    // The connect failed; instead of a dead-end error card the secret prompt
    // returns with the may-require note.
    await waitFor(() =>
      expect(screen.getByText(/may require a publish secret/)).toBeTruthy(),
    );
    // Entering a secret retries.
    scripts.push(async () => {});
    fireEvent.change(screen.getByPlaceholderText('shared secret'), {
      target: { value: 'now-i-know' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start streaming' }));
    await waitFor(() => expect(created).toHaveLength(2));
    // The prompted secret landed on the resolved entry.
    expect(
      useTransportStore.getState().servers.find((e) => e.id === id)?.publishSecret,
    ).toBe('now-i-know');
    act(() => useTransportStore.getState().removeServer(id));
  });

  // The indicator renders on the broadcaster screen before capture.
  it('shows the in-session indicator pre-start on a non-default server', () => {
    act(() => {
      useTransportStore.getState().setSessionOverride('https://foreign.example:4433');
    });
    render(<BroadcasterScreen />);
    expect(screen.getByTestId('server-indicator').textContent).toContain(
      'foreign.example:4433',
    );
  });
});

// Capturing a screen is not "playing media", so an idle broadcaster's display
// dims and then sleeps — and on macOS a slept display can stop delivering
// getDisplayMedia frames, taking the broadcast down. The hook's rules live in
// lib/useWakeLock.test.ts; this covers the wiring to the live status.
describe('BroadcasterScreen screen wake lock', () => {
  const locks: Array<{ released: boolean }> = [];

  beforeEach(() => {
    locks.length = 0;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: () => {
          const sentinel = {
            released: false,
            release: () => {
              sentinel.released = true;
              return Promise.resolve();
            },
          };
          locks.push(sentinel);
          return Promise.resolve(sentinel);
        },
      },
    });
  });
  afterEach(() => Reflect.deleteProperty(navigator, 'wakeLock'));

  it('takes no lock while idle on the pre-start card', async () => {
    render(<BroadcasterScreen />);
    await act(async () => {});
    expect(locks).toHaveLength(0);
  });

  it('holds the display awake while live and releases it on stop', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();

    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    await waitFor(() => expect(locks).toHaveLength(1));
    expect(locks[0].released).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(locks[0].released).toBe(true));
  });

  it('keeps the lock through an auto-resume reconnect — capture never stopped', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(locks).toHaveLength(1));

    await act(async () =>
      created[0].callbacks.onReconnecting?.({ attempt: 1, delayMs: 250, reason: 'blip' }),
    );
    await act(async () => {});
    expect(locks[0].released).toBe(false);
    expect(locks).toHaveLength(1);
  });
});

// Safari: getDisplayMedia must be called from inside the user-gesture handler.
// WebKit's activation does not survive the worker boot + relay connect, so
// the prompt opens in the click, concurrently with the connect, and the
// session consumes the grant.
describe('BroadcasterScreen screen-share prompt (user gesture)', () => {
  function stubDisplayMedia(impl: () => Promise<MediaStream>) {
    const getDisplayMedia = vi.fn(impl);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia },
    });
    return getDisplayMedia;
  }

  function stoppableStream() {
    const stop = vi.fn();
    const track = { stop, getSettings: () => ({}) } as unknown as MediaStreamTrack;
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    } as unknown as MediaStream;
    return { stream, stop };
  }

  afterEach(() => {
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  it('asks for the screen synchronously inside the click and hands the grant to the session', async () => {
    const getDisplayMedia = stubDisplayMedia(() => new Promise(() => {}));
    scripts.push(() => new Promise(() => {}));
    render(<BroadcasterScreen />);
    startBroadcast();
    // No await between the click and this line: the call happened in the
    // gesture handler itself.
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.grant).toBeInstanceOf(Promise);
  });

  // UX review 2026-12-29: a closed picker showed "Couldn't start" and the
  // browser's "Permission denied". It says what happened and what to do.
  // The worker path loses the error's name on the way back, so the script
  // rejects with the message only, as it does.
  const denied = (message = 'Permission denied') => {
    stubDisplayMedia(() => Promise.reject(new DOMException(message, 'NotAllowedError')));
    scripts.push(async () => {
      throw new BroadcastStartError('capture', new Error(message));
    });
  };

  it('a cancelled picker says nothing was shared, why, and how to go on', async () => {
    denied();
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain(NOTHING_SHARED_TITLE));
    expect(screen.getByRole('alert').textContent).toContain(NOTHING_SHARED_TEXT);
    expect(screen.getByText(NOTHING_SHARED_BLOCKED)).toBeTruthy();
    expect(screen.queryByText('Couldn’t start')).toBeNull();
    expect(screen.queryByText('Permission denied')).toBeNull();
    // Trying again clears it.
    stubDisplayMedia(() => new Promise(() => {}));
    scripts.push(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText(NOTHING_SHARED_TITLE)).toBeNull());
  });

  it('while the browser asks, the card says to choose there; once chosen, it is starting', async () => {
    let choose!: (s: MediaStream) => void;
    stubDisplayMedia(() => new Promise<MediaStream>((r) => (choose = r)));
    scripts.push(() => new Promise(() => {}));
    render(<BroadcasterScreen />);
    startBroadcast();
    expect(await screen.findByText(PICKER_WAIT_TITLE)).toBeTruthy();
    expect(screen.queryByText('Starting…')).toBeNull();
    await act(async () => choose(fakeStream));
    expect(await screen.findByText('Starting…')).toBeTruthy();
    expect(screen.queryByText(PICKER_WAIT_TITLE)).toBeNull();
  });

  it('a cancelled picker on a second start says the same, and keeps the code', async () => {
    stubDisplayMedia(() => new Promise(() => {}));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    denied();
    startBroadcast();
    await waitFor(() => expect(screen.getByText(NOTHING_SHARED_TITLE)).toBeTruthy());
    scripts.push(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(created).toHaveLength(3));
    expect(created[2]!.broadcastId).toBe('AB2CD3');
  });

  // macOS without Screen Recording permission: the same error name, but the
  // person did choose, and only the system settings fix it.
  it('a system block is an error that says where to allow it', async () => {
    denied('Permission denied by system');
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('Couldn’t start')).toBeTruthy());
    expect(screen.getByText(SYSTEM_BLOCKED_ERROR)).toBeTruthy();
  });

  it('a start that never reached the server says so, not the transport’s words', async () => {
    stubDisplayMedia(() => new Promise(() => {}));
    scripts.push(async () => {
      throw new BroadcastStartError('connect', new Error('Opening handshake failed.'));
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('Couldn’t start')).toBeTruthy());
    expect(screen.getByText(START_CONNECT_ERROR)).toBeTruthy();
    expect(screen.queryByText(/handshake/)).toBeNull();
  });

  it('prompts once for a reclaim that falls back to a mint, both sessions sharing the grant', async () => {
    const getDisplayMedia = stubDisplayMedia(() => new Promise(() => {}));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy(),
    );
    getDisplayMedia.mockClear();
    scripts.push(async () => {
      throw new BroadcastStartError('connect', new Error('reclaim refused'));
    });
    scripts.push(() => new Promise(() => {}));
    startBroadcast();
    await waitFor(() => expect(created).toHaveLength(3));
    expect(getDisplayMedia).toHaveBeenCalledTimes(1);
    expect(created[1]!.grant).toBe(created[2]!.grant);
  });

  // Leaving the page while the relay connects (Stop is
  // disabled then, so leaving is the only way out) stops a session that never
  // asked for the grant and whose start() never settles. The screen owns the
  // grant, so its unmount must release it or the share indicator stays on.
  it('stops the granted tracks when the screen unmounts mid-connect', async () => {
    const { stream, stop } = stoppableStream();
    stubDisplayMedia(async () => stream);
    scripts.push(() => new Promise(() => {}));
    const { unmount } = render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(created).toHaveLength(1));
    unmount();
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });

  it('stops the granted tracks when the start fails before a session used them', async () => {
    const { stream, stop } = stoppableStream();
    stubDisplayMedia(async () => stream);
    scripts.push(async () => {
      throw new BroadcastStartError('connect', new Error('relay unreachable'));
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });
});

// docs/75 RU9, §6: while the browser broadcaster is dropping frames its
// upload cannot carry, a pill reads as the native apps' does, and its
// sentence is reachable from it — announced and keyboard-focusable, not a
// hover-only title. The encoder pill is renamed so the two read apart.
describe('BroadcasterScreen upload notice (RU9)', () => {
  const PILL = "Your upload can't keep up";
  const sentence = (quality: string) =>
    `Your upload can't keep up with the stream at ${quality}, so people watching may see frozen video. Choose a lower quality, or free up upload bandwidth.`;

  function goLiveWith(stats: Partial<BroadcastStats>) {
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
      cbs.onStats({ audioState: 'off', ...stats } as BroadcastStats);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
  }

  it('shows a focusable pill described by the sentence, naming the rung being sent', async () => {
    useBroadcastSettingsStore.getState().setResolutionSelection('auto');
    goLiveWith({ uplinkWarning: true, autoRung: 720 });
    const pill = await waitFor(() => screen.getByText(PILL));
    expect(pill.getAttribute('tabindex')).toBe('0');
    const describedBy = pill.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(sentence('720p'));
  });

  it('names the explicit rung outside Auto', async () => {
    useBroadcastSettingsStore.getState().setResolutionSelection(1080);
    goLiveWith({ uplinkWarning: true, autoRung: null });
    const pill = await waitFor(() => screen.getByText(PILL));
    expect(document.getElementById(pill.getAttribute('aria-describedby')!)?.textContent).toBe(
      sentence('1080p'),
    );
  });

  it('shows no pill while the upload keeps up', async () => {
    goLiveWith({ uplinkWarning: false });
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(screen.queryByText(PILL)).toBeNull();
  });

  it('the encoder pill reads "Encoder can\'t keep up at {quality}"', async () => {
    useBroadcastSettingsStore.getState().setResolutionSelection(1080);
    goLiveWith({ encoderPressure: true });
    await waitFor(() => expect(screen.getByText("Encoder can't keep up at 1080p")).toBeTruthy());
  });
});

// docs/88 BR3, §7: the Delivery control sits under Stream quality; the
// pipeline starts with the stored choice and takes a change live.
describe('BroadcasterScreen Delivery setting (R84)', () => {
  it('starts with the stored delivery and passes a change to the live session', async () => {
    useBroadcastSettingsStore.getState().setUplinkDelivery('reliable');
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
      cbs.onStats({ audioState: 'off' } as BroadcastStats);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(created.length).toBe(1));
    expect(created[0].deliveries).toEqual(['reliable']);

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const quality = screen.getByText('Stream quality').closest('section')!;
    const group = within(quality).getByRole('radiogroup', { name: 'Delivery' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Lowest latency' }));
    expect(created[0].deliveries).toEqual(['reliable', 'lowest-latency']);
  });

  it('a blank stored value starts on the default, Reliable', async () => {
    useBroadcastSettingsStore.setState({ uplinkDelivery: null });
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(created.length).toBe(1));
    expect(created[0].deliveries).toEqual(['reliable']);
  });
});

// UX review 2026-12-29: going live promised "a code to hand out" and then
// showed it as a corner chip that faded with the bars. The card says it once,
// in the middle, until someone watches or it is closed.
describe('the invite card on a live stream nobody watches yet', () => {
  const live = async (viewerCount: number | null = 0) => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onSourceStream(fakeStream);
      cbs.onStats({ audioState: 'active', viewerCount } as BroadcastStats);
    });
    render(<BroadcasterScreen />);
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
  };
  const stats = (viewerCount: number) =>
    act(() => created.at(-1)!.callbacks.onStats({ audioState: 'active', viewerCount } as BroadcastStats));
  const card = () => screen.queryByTestId('invite-card');

  it('shows the code, the link and a QR code, and Copy link copies the link', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await live();
    const c = within(card()!);
    expect(c.getByTestId('invite-code').textContent).toBe('AB2CD3');
    const link = c.getByTestId('invite-link').textContent!;
    expect(link).toContain('#/view/AB2CD3');
    expect(c.getByRole('img', { name: /QR code/ })).toBeTruthy();
    fireEvent.click(c.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(link);
  });

  it('goes when someone watches, and stays gone when they leave', async () => {
    await live();
    stats(1);
    expect(card()).toBeNull();
    stats(0);
    expect(card()).toBeNull();
  });

  it('closes with its X and stays closed', async () => {
    await live();
    fireEvent.click(within(card()!).getByRole('button', { name: 'Close' }));
    expect(card()).toBeNull();
    stats(0);
    expect(card()).toBeNull();
  });

  it('is back for the next broadcast', async () => {
    await live();
    fireEvent.click(within(card()!).getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    scripts.push(async (cbs) => {
      cbs.onSourceStream(fakeStream);
    });
    startBroadcast();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(card()).toBeTruthy();
  });
});
