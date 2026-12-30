// @vitest-environment jsdom
//
// Viewer status → overlay mapping. ViewerSession is mocked so the
// test can drive its callbacks and assert the cinematic state each produces.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import iconStyles from '../../ui/IconButton.module.css';

const { sessions, sessionState, FakeViewerSession } = vi.hoisted(() => {
  interface Cbs {
    onConnected: () => void;
    onReconnecting: (i: { attempt: number; reason: string }) => void;
    onConfig: (c: { codec: string; extradata: Uint8Array }) => void;
    onStats: (s: unknown) => void;
    onError: (e: Error) => void;
    onEnded: (reason: 'normal' | 'moderated') => void;
    onStopped: () => void;
    // The audio crossing (optional — a session consumer without audio
    // never sets them).
    onAudioChunk?: (chunk: {
      timestampUs: number;
      sampleRate: number;
      channels: Float32Array[];
      frameCount: number;
    }) => void;
    onAudioReset?: () => void;
    // The session identity (wire 0x0D) the overlay names.
    onTelemetryHello?: (hello: {
      enabled: boolean;
      reportIntervalMs: number;
      token: string;
      broadcastKey: string;
    }) => void;
  }
  // failStartWith: makes the next sessions' start() reject — the
  // never-connected path (fatal by ViewerSession policy, no callbacks fire).
  const sessionState = { failStartWith: null as Error | null };
  class FakeViewerSession {
    cbs: Cbs;
    // The connect options carry the delivery negotiation
    // (`deliveryMode: 'reliable'` ⇔ resilient mode) — recorded so a toggle
    // can be asserted at the seam that actually reaches the relay.
    opts: unknown;
    // The relay address this session was started against — the seam where a
    // server-picker selection has to land.
    url: string;
    constructor(url: string, _id: string, opts: unknown, cbs: Cbs) {
      this.cbs = cbs;
      this.opts = opts;
      this.url = url;
      sessions.push(this);
    }
    async start(): Promise<void> {
      if (sessionState.failStartWith) throw sessionState.failStartWith;
    }
    async stop(): Promise<void> {
      this.cbs.onEnded('normal');
    }
  }
  const sessions: FakeViewerSession[] = [];
  return { sessions, sessionState, FakeViewerSession };
});

vi.mock('../../transport/viewer-session', () => ({
  ViewerSession: FakeViewerSession,
  RECONNECT_MAX_ATTEMPTS: 10,
}));

// The one question asked after a failed first connect: is the relay itself
// there? jsdom has no WebTransport to ask with.
const reach = vi.hoisted(() => ({ value: Promise.resolve(true) as Promise<boolean>, asked: 0 }));
vi.mock('../servers/probe', async (importActual) => ({
  ...(await importActual<typeof import('../servers/probe')>()),
  relayReachable: () => {
    reach.asked++;
    return reach.value;
  },
}));

// isDevEnvironment() is unconditionally true under vitest
// (import.meta.env.DEV), so a real viewer's behaviour — the cert-hash
// field's absence, and the production menu's row ceiling — is only assertable
// through a seam. Everything else in config.ts stays real: playout.ts reads
// getDvrBufferMs() from this same module.
const devEnv = vi.hoisted(() => ({ value: true }));
vi.mock('../../config', async (importActual) => ({
  ...(await importActual<typeof import('../../config')>()),
  isDevEnvironment: () => devEnv.value,
}));

import { ViewerScreen } from './ViewerScreen';
import { LANDSCAPE_PHONE_QUERY, NARROW_QUERY } from '../../lib/useMediaMatch';
import { TOUCH_QUERY } from '../../lib/touch';
import { SLOW_CONNECT_MS } from '../../lib/slowConnectHint';
import { useTransportStore } from '../../state/transportStore';
import { resetSwitchForTest, setSwitchDepsForTest } from '../pop/switch';

// ── Shared surface helpers ───────────────────────────────────────────────────
// The tuning controls live in a pill + a settings panel; these walk the two
// paths to them.

/** The two-tap path an average viewer takes to the playback presets. */
const openPresetMenu = () => fireEvent.click(screen.getByLabelText(/^Playback quality:/));

/** Open the settings panel (via the preset popover's "More settings…"). */
const openSettings = () => {
  openPresetMenu();
  fireEvent.click(screen.getByText('More settings…'));
};

/** Expand the panel's Advanced disclosure — collapsed by default. */
const openAdvanced = () => fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));

const interpolationBox = () =>
  screen.getByRole('checkbox', { name: /Frame interpolation/ });

/** A labelled <select> in the Advanced section. */
const advancedSelect = (name: RegExp) => screen.getByRole('combobox', { name });
import {
  getPlayoutMode,
  getStoredPlayoutMode,
  setPlayoutMode,
  setViewerDeliveryMode,
} from '../../transport/playout';

beforeEach(() => {
  sessions.length = 0;
  sessionState.failStartWith = null;
  window.location.hash = '';
});
afterEach(cleanup);

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3.1 Mobile/15E148 Safari/604.1';

describe('ViewerScreen states', () => {
  it('points a Safari viewer nobody answers at iCloud Private Relay', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE_SAFARI);
    vi.useFakeTimers();
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await act(async () => vi.advanceTimersByTime(SLOW_CONNECT_MS - 1));
      expect(screen.queryByText(/Private Relay/)).toBeNull();
      await act(async () => vi.advanceTimersByTime(1));
      expect(screen.getByText(/Private Relay/)).toBeTruthy();
      act(() => sessions[0].cbs.onConnected());
      expect(screen.queryByText(/Private Relay/)).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('shows a connecting card until connected, then live', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(screen.getByText(/Connecting to AB2CD3/)).toBeTruthy();

    act(() => sessions[0].cbs.onConnected());
    expect(screen.queryByText(/Connecting to AB2CD3/)).toBeNull();
    expect(screen.getByText('LIVE')).toBeTruthy();
  });

  it('shows the ended card when the broadcast ends after connecting', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onEnded('normal'));
    expect(screen.getByText('Stream ended')).toBeTruthy();
    expect(screen.getByText('The stream is over.')).toBeTruthy();
  });

  // A moderator kill (close code 4006) must NOT read
  // as an ordinary ending — telling viewers what happened is the entire reason
  // 4006 was allocated instead of reusing 4000.
  it('shows a distinct end card when a moderator ended the broadcast', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onEnded('moderated'));
    expect(screen.getByText('A moderator ended this stream.')).toBeTruthy();
    expect(screen.queryByText('The stream is over.')).toBeNull();
  });

  // docs/79 D7/D8: the broadcaster pressed Stop (4014). The ended card says
  // the stream comes back, the stopped stream's last frame leaves the stage,
  // and the session's own redial brings the viewer back to live.
  it('shows the stopped card, then returns to watching when the broadcast restarts', async () => {
    const { container } = render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    const canvas = container.querySelector('canvas')!;
    expect(canvas.style.visibility).toBe('');

    act(() => sessions[0].cbs.onStopped());
    expect(screen.getByText('Stream ended')).toBeTruthy();
    expect(
      screen.getByText(
        'The streamer stopped. Keep this page open and the stream comes back if they start again on this code.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
    expect(screen.queryByText(/Reconnecting/)).toBeNull();
    expect(canvas.style.visibility).toBe('hidden');

    act(() => sessions[0].cbs.onConnected());
    expect(screen.queryByText('Stream ended')).toBeNull();
    expect(screen.getByText('LIVE')).toBeTruthy();
    // The old frame stays hidden until the restarted stream has drawn its own.
    expect(canvas.style.visibility).toBe('hidden');
    act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 0 }));
    expect(canvas.style.visibility).toBe('hidden');
    act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 2 }));
    expect(canvas.style.visibility).toBe('');
  });

  // Error-card copy is keyed on the structured kind, never the raw transport
  // message — that goes to the console only ("handshake failed" and friends
  // mean nothing to a viewer).

  it('shows the streamer-offline card when the first connect fails', async () => {
    sessionState.failStartWith = new Error('WebTransportError: Opening handshake failed.');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(screen.getByText('Streamer offline')).toBeTruthy());
    expect(screen.getByText(/No one is streaming at “AB2CD3”/)).toBeTruthy();
    expect(screen.queryByText(/handshake/i)).toBeNull();
    expect(screen.getByText('Retry')).toBeTruthy();
  });

  // UX review 2026-12-29: with the relay down, the card blamed the streamer
  // and the code.
  it('says the server can’t be reached when it is the server, not the streamer', async () => {
    reach.value = Promise.resolve(false);
    try {
      sessionState.failStartWith = new Error('WebTransportError: Opening handshake failed.');
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(screen.getByText('Can’t reach the server')).toBeTruthy());
      expect(screen.queryByText('Streamer offline')).toBeNull();
      expect(screen.getByText('Retry')).toBeTruthy();
    } finally {
      reach.value = Promise.resolve(true);
    }
  });

  it('keeps connecting until it knows which, and asks once', async () => {
    let answer: (up: boolean) => void = () => {};
    reach.value = new Promise((r) => (answer = r));
    reach.asked = 0;
    try {
      sessionState.failStartWith = new Error('WebTransportError: Opening handshake failed.');
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(reach.asked).toBe(1));
      expect(screen.getByText('Connecting to AB2CD3…')).toBeTruthy();
      expect(screen.queryByText('Streamer offline')).toBeNull();
      await act(async () => answer(true));
      expect(screen.getByText('Streamer offline')).toBeTruthy();
      expect(reach.asked).toBe(1);
    } finally {
      reach.value = Promise.resolve(true);
    }
  });

  it('shows the lost-stream card when reconnects are exhausted', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onError(new Error('reconnect failed after 10 attempts: boom')));
    expect(screen.getByText('Lost the stream')).toBeTruthy();
    expect(screen.getByText(/couldn’t reconnect/)).toBeTruthy();
    expect(screen.queryByText(/boom/)).toBeNull();
    expect(screen.getByText('Retry')).toBeTruthy();
  });

  // The live audience badge beside the status. The
  // wire carries the honest total, so a lone viewer reads "1 watching".
  // docs/76 item 28: a broadcast at a LAN party whose internet is full. The
  // copy says so, holds across the 20 s retries (a retry connects before the
  // relay refuses it again, and must not flash "live"), and clears only when
  // frames arrive.
  it('shows the 4012 party-full copy until frames arrive', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    const copy = /Outside viewing is full right now; we’ll keep trying\./;
    act(() =>
      (sessions[0].cbs.onReconnecting as (i: unknown) => void)({
        attempt: 1,
        reason: 'uplink full',
        closeCode: 4012,
        delayMs: 20_000,
      }),
    );
    expect(screen.getByText(copy)).toBeTruthy();
    act(() => sessions[0].cbs.onConnected());
    expect(screen.getByText(copy)).toBeTruthy();
    act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 0 }));
    expect(screen.getByText(copy)).toBeTruthy();
    act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 3 }));
    expect(screen.queryByText(copy)).toBeNull();
  });

  // BUGS.md fix 2026-11-06: a viewer refused for capacity used to read
  // "Streamer offline" about a live stream. The relay now says why (4018:
  // this broadcast is full; 4019: the stream server is), and the card says
  // so, holds across the 20 s retries (each retry connects before the relay
  // refuses it again, and must not flash "live"), and clears with frames.
  for (const [code, title, body] of [
    [4018, 'This stream is full', /has all the viewers it can take/],
    [4019, 'The stream server is full', /can’t take any more viewers/],
  ] as const) {
    it(`shows the ${code} full card, not "Streamer offline", until frames arrive`, async () => {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      act(() =>
        (sessions[0].cbs.onReconnecting as (i: unknown) => void)({
          attempt: 1,
          reason: 'full',
          closeCode: code,
          delayMs: 20_000,
        }),
      );
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(body)).toBeTruthy();
      expect(screen.getByText(/keep trying/)).toBeTruthy();
      expect(screen.queryByText('Streamer offline')).toBeNull();
      expect(screen.queryByText(/Reconnecting — attempt/)).toBeNull();
      // It retries by itself, so no Retry button; Home leaves.
      expect(screen.queryByText('Retry')).toBeNull();
      expect(screen.getByText('Home')).toBeTruthy();
      act(() => sessions[0].cbs.onConnected());
      expect(screen.getByText(title)).toBeTruthy();
      act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 0 }));
      expect(screen.getByText(title)).toBeTruthy();
      act(() => sessions[0].cbs.onStats({ viewerCount: 1, framesCompleted: 3 }));
      expect(screen.queryByText(title)).toBeNull();
    });
  }

  it('renders the watching badge from the pushed viewer count', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    expect(screen.queryByText(/watching/)).toBeNull();

    act(() => sessions[0].cbs.onStats({ viewerCount: 1 }));
    expect(screen.getByText(/1 watching/)).toBeTruthy();

    act(() => sessions[0].cbs.onStats({ viewerCount: 5 }));
    expect(screen.getByText(/5 watching/)).toBeTruthy();
  });

  // Top says what it is, bottom is what you do — the room's and the
  // broadcaster's split: Live and the count at the top, the actions alone in
  // the bottom bar, in the shared order (… stats · ⋮ · fullscreen · exit).
  it('puts the live state and count at the top and only actions at the bottom', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onStats({ viewerCount: 2 }));
    const header = within(screen.getByTestId('viewer-header'));
    expect(header.getByText(/2 watching/)).toBeTruthy();
    expect(header.getByText('LIVE')).toBeTruthy();
    // P3: the viewer shows the code too, in the shared chip.
    expect(header.getByTitle('Stream code').textContent).toBe('AB2CD3');
    expect(header.getByTestId('live-badge')).toBeTruthy();
    expect(header.getByTestId('audience')).toBeTruthy();
    const bar = screen.getByTestId('viewer-controls');
    expect(bar.textContent).not.toMatch(/watching|live/);
    const labels = within(bar)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(labels.slice(-4)).toEqual(['Show stats', 'More options', 'Fullscreen', 'Leave']);
    // P2: the exit is red, the same way on every stage view.
    expect(within(bar).getByRole('button', { name: 'Leave' }).classList.contains(iconStyles.danger)).toBe(true);
    expect(within(bar).getByRole('button', { name: 'Fullscreen' }).classList.contains(iconStyles.danger)).toBe(false);
  });

  it('shows the unplayable card (with codec, without Retry) on a fatal error', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onConfig({ codec: 'avc1.42E02A', extradata: new Uint8Array() }));
    act(() => sessions[0].cbs.onError(Object.assign(new Error('decoder exploded'), { fatal: true })));
    expect(screen.getByText('Can’t play this stream')).toBeTruthy();
    expect(screen.getByText(/can’t decode this stream’s video format \(codec avc1\.42E02A\)/)).toBeTruthy();
    expect(screen.queryByText(/decoder exploded/)).toBeNull();
    // Retry is pointless for an unplayable codec.
    expect(screen.queryByText('Retry')).toBeNull();
  });
});

// The production viewer has ONE pacing control — paced playback (the adaptive
// mode) — persisted as one mode and applied to the (main-thread, in these
// tests) pipeline context. Pacing is purely a property of the chosen preset,
// and a fresh browser defaults to adaptive + interpolation.
describe('ViewerScreen playout modes', () => {
  function cleanupPlayout() {
    setPlayoutMode('off');
    devEnv.value = true;
    // All five preset keys, not just the playout ones: the preset is derived
    // from every one of them, so a delivery value left behind by an earlier
    // test changes what this one renders.
    localStorage.removeItem('gawk:playout-mode');
    localStorage.removeItem('gawk:smoothed-playout');
    localStorage.removeItem('gawk:interpolation');
    localStorage.removeItem('gawk:viewer-delivery');
    localStorage.removeItem('gawk:resilient-mode');
    localStorage.removeItem('gawk:parity-level');
    localStorage.removeItem('gawk:stripe-mode');
    setViewerDeliveryMode('live');
  }

  const openMenu = () =>
    fireEvent.contextMenu(screen.getByText('CONNECTING').closest('div')!.parentElement!);

  // P3 (F9): Playback settings is the same panel shell as every other: an X
  // in its head, and Esc closes it.
  it('Playback settings closes with an X or Esc, never a Done button', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    openMenu();
    fireEvent.click(screen.getByText('Settings…'));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
    openMenu();
    fireEvent.click(screen.getByText('Settings…'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  });

  // Pacing is a property of the preset, reached from the control-bar pill.
  // `openPresets` is the two-tap path an average viewer takes;
  // `checkedPreset` reads the state off ARIA rather than off a '✓' glued into
  // the label.
  const openPresets = () => fireEvent.click(screen.getByLabelText(/^Playback quality:/));
  const pickPreset = (label: string) =>
    fireEvent.click(screen.getByRole('menuitemradio', { name: label }));
  // The label alone, not the whole row: the sub-label rides an
  // aria-describedby span inside the same button.
  const checkedPreset = () => {
    const row = screen
      .getAllByRole('menuitemradio')
      .find((el) => el.getAttribute('aria-checked') === 'true');
    if (!row) return null;
    const labelId = row.getAttribute('aria-labelledby');
    return labelId ? (document.getElementById(labelId)?.textContent ?? null) : row.textContent;
  };

  it('defaults to adaptive paced playback when nothing is stored', async () => {
    cleanupPlayout();
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(getPlayoutMode()).toBe('adaptive');
    // The default state IS a preset: "Balanced" is the shipping configuration.
    expect(screen.getByLabelText('Playback quality: Balanced')).toBeTruthy();
    openPresets();
    expect(checkedPreset()).toBe('Balanced');
    cleanupPlayout();
  });

  // There is no build in which a pacing row exists in the menu at all: pacing
  // is a property of the preset and nothing else.
  it('offers no fixed-playout entry in any build', async () => {
    cleanupPlayout();
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    openMenu();
    expect(screen.queryByText(/Smooth playback/)).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    // The pacing binary is the step between the two live-edge presets.
    openPresets();
    pickPreset('Lowest latency');
    expect(getPlayoutMode()).toBe('off');
    expect(localStorage.getItem('gawk:playout-mode')).toBe('off');
    openPresets();
    pickPreset('Balanced');
    expect(getPlayoutMode()).toBe('adaptive');
    cleanupPlayout();
  });

  // A viewer carrying a stored 'fixed' (a removed mode) lands on adaptive, the
  // mode fixed was a worse approximation of — in every build, since none can
  // honour the stored value.
  it('migrates a stored fixed mode to adaptive in every build', async () => {
    cleanupPlayout();
    localStorage.setItem('gawk:playout-mode', 'fixed');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(getPlayoutMode()).toBe('adaptive');
    expect(screen.getByLabelText('Playback quality: Balanced')).toBeTruthy();
    cleanup();

    // Same in a dev build — the value has nowhere left to be honoured.
    cleanupPlayout();
    devEnv.value = true;
    localStorage.setItem('gawk:playout-mode', 'fixed');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(getPlayoutMode()).toBe('adaptive');
    cleanupPlayout();
  });

  it('applies a persisted mode on mount — an explicit off is respected', async () => {
    cleanupPlayout();
    localStorage.setItem('gawk:playout-mode', 'off');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(getPlayoutMode()).toBe('off');
    cleanupPlayout();
  });

  // A viewer who opted into the legacy "Smooth playback" was asking for
  // smoothing, and adaptive is the mode that delivers it.
  it('migrates the legacy smoothed-playout preference: on → adaptive, explicit off → off', async () => {
    cleanupPlayout();
    localStorage.setItem('gawk:smoothed-playout', '1');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(getPlayoutMode()).toBe('adaptive');
    cleanup();

    // A viewer who explicitly turned the old smoothing off chose live-edge;
    // the adaptive default must not overrule them.
    cleanupPlayout();
    localStorage.setItem('gawk:smoothed-playout', '0');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(getPlayoutMode()).toBe('off');
    cleanupPlayout();
  });

  // Interpolation defaults ON and the surface is the disable path. It is
  // present from the first paint, disabled with a reason, rather than
  // materialising a row a second into the session when the first stats
  // sample lands.
  it('interpolation defaults on and toggles off through the settings panel', async () => {
    cleanupPlayout();
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    openSettings();
    openAdvanced();
    const before = interpolationBox();
    // Present from first paint — but honest about not knowing yet, which is
    // not the same claim as "this browser can't".
    expect(before.getAttribute('disabled')).not.toBeNull();
    expect(screen.getByText('Available once the stream is running.')).toBeTruthy();

    act(() => sessions[0].cbs.onStats({ interpolation: 'on' }));
    const live = interpolationBox();
    expect(live.getAttribute('disabled')).toBeNull();
    expect((live as HTMLInputElement).checked).toBe(true);

    fireEvent.click(live);
    expect(localStorage.getItem('gawk:interpolation')).toBe('0');
    expect((interpolationBox() as HTMLInputElement).checked).toBe(false);
    cleanupPlayout();
  });

  // The other end of the three states: the pipeline has reported and the
  // answer is no. Distinct copy, because "not yet" and "never" are different
  // facts about the viewer's browser.
  it('says interpolation is unavailable once the pipeline has reported it is', async () => {
    cleanupPlayout();
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onStats({ interpolation: null }));

    openSettings();
    openAdvanced();
    expect(interpolationBox().getAttribute('disabled')).not.toBeNull();
    expect(screen.getByText(/this viewer pipeline can’t interpolate/)).toBeTruthy();
    cleanupPlayout();
  });

  // Resilient mode overrides the *effective* playout mode to adaptive, so a
  // resilient viewer whose stored playout is 'off' has interpolation running
  // and must still be able to turn it off; gating the control on the *stored*
  // mode would hide it.
  it('offers interpolation under resilient mode even when the stored mode is not adaptive', async () => {
    cleanupPlayout();
    localStorage.removeItem('gawk:resilient-mode');
    localStorage.setItem('gawk:playout-mode', 'off');
    localStorage.setItem('gawk:resilient-mode', '1');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    // Stored 'off', effective 'adaptive' — the pipeline reports interpolation
    // as live, which is precisely why the control has to be reachable.
    expect(getStoredPlayoutMode()).toBe('off');
    expect(getPlayoutMode()).toBe('adaptive');

    act(() => sessions[0].cbs.onStats({ interpolation: 'on' }));
    openSettings();
    openAdvanced();
    const box = interpolationBox();
    expect(box.getAttribute('disabled')).toBeNull();
    expect((box as HTMLInputElement).checked).toBe(true);

    // …and it actually turns it off, leaving the stored playout mode alone.
    fireEvent.click(box);
    expect(localStorage.getItem('gawk:interpolation')).toBe('0');
    expect(localStorage.getItem('gawk:playout-mode')).toBe('off');

    localStorage.removeItem('gawk:resilient-mode');
    setViewerDeliveryMode('live');
    cleanupPlayout();
  });

  // The other half of "effective mode": with a carrier delivery mode off and
  // the stored mode not adaptive, nothing is interpolating. The control stays
  // *present* and says why, instead of being removed — a row that vanishes
  // teaches nothing.
  it('disables interpolation with a reason when the effective mode is not adaptive', async () => {
    cleanupPlayout();
    localStorage.setItem('gawk:playout-mode', 'off');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    act(() => sessions[0].cbs.onStats({ interpolation: 'on' }));
    openSettings();
    openAdvanced();
    expect(interpolationBox().getAttribute('disabled')).not.toBeNull();
    expect(screen.getByText(/Needs paced playback/)).toBeTruthy();
    cleanupPlayout();
  });
});

// A right-click is an affordance touch devices do not have, so the control
// bar carries a visible overflow button that opens the same menu.
describe('ViewerScreen menu button (touch reachability)', () => {
  function clearPrefs() {
    // Every key the preset derives from — see cleanupPlayout above.
    localStorage.removeItem('gawk:resilient-mode');
    localStorage.removeItem('gawk:playout-mode');
    localStorage.removeItem('gawk:interpolation');
    localStorage.removeItem('gawk:viewer-delivery');
    localStorage.removeItem('gawk:parity-level');
    localStorage.removeItem('gawk:stripe-mode');
    setViewerDeliveryMode('live');
  }
  beforeEach(clearPrefs);
  afterEach(clearPrefs);

  // A tap: pointerdown (which also dismisses an open menu) then click.
  const tap = (el: Element) => {
    fireEvent.pointerDown(el);
    fireEvent.click(el);
  };

  // The viewer goes fullscreen on its own root, and only that subtree is
  // drawn then: a menu outside it would be invisible in fullscreen.
  it('opens its menu inside its own root, the element that goes fullscreen', async () => {
    const { container } = render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    tap(screen.getByLabelText('More options'));
    expect(screen.getByRole('menu').parentElement).toBe(container.firstElementChild);
  });

  it('opens the same menu from a visible control-bar button', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    expect(screen.queryByRole('menu')).toBeNull();
    tap(screen.getByLabelText('More options'));

    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByText('Copy link')).toBeTruthy();
    expect(screen.getByText('Settings…')).toBeTruthy();
  });

  // UX audit F16: on a phone the quality preset is in ⋮, as in a room, and
  // the footer keeps no pill. Quality… opens the same preset menu.
  it('a phone picks the quality from ⋮, not a footer pill', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      expect(screen.queryByLabelText(/^Playback quality:/)).toBeNull();
      tap(screen.getByLabelText('More options'));
      tap(screen.getByRole('menuitem', { name: /^Quality…/ }));
      expect(screen.getByRole('menuitemradio', { name: /^Balanced/ }).getAttribute('aria-checked')).toBe('true');
      expect(screen.getByRole('menuitem', { name: 'More settings…' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F4: a phone on its side is 844 px wide, which used to get
  // the desktop footer (the quality pill and an inline volume slider). It
  // takes the phone's controls, as in portrait.
  it('a phone in landscape takes the phone controls', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === LANDSCAPE_PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      expect(screen.queryByLabelText(/^Playback quality:/)).toBeNull();
      tap(screen.getByLabelText('More options'));
      expect(screen.getByRole('menuitem', { name: /^Quality…/ })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F7: on a touch screen ⋮ opens as a bottom sheet and leaves
  // out what the footer right under it already has (stats, fullscreen,
  // leave). A mouse's right-click menu keeps every entry.
  it('on a touch screen ⋮ is a sheet without the footer’s own buttons', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY || query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      tap(screen.getByLabelText('More options'));
      const menu = screen.getByRole('menu');
      expect(menu.getAttribute('data-sheet')).toBe('true');
      const names = within(menu).getAllByRole('menuitem').map((m) => m.textContent);
      expect(names.some((n) => /^(Stats|Fullscreen|Leave)$/.test(n ?? ''))).toBe(false);
      expect(names).toContain('Copy link');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F2: a double tap on the picture toggles fullscreen, as in
  // YouTube's player.
  it('a double tap on the stage toggles fullscreen', async () => {
    const request = vi.fn(() => Promise.resolve());
    const proto = HTMLElement.prototype as unknown as { requestFullscreen?: unknown };
    const docEl = document.documentElement as unknown as { requestFullscreen?: unknown };
    const savedProto = proto.requestFullscreen;
    const savedDoc = docEl.requestFullscreen;
    proto.requestFullscreen = request;
    docEl.requestFullscreen = request;
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      const stage = screen.getByTestId('viewer-stage');
      for (let i = 0; i < 2; i++) {
        fireEvent.pointerDown(stage, { pointerType: 'touch', clientX: 100, clientY: 100, isPrimary: true });
        fireEvent.pointerUp(stage, { pointerType: 'touch', clientX: 100, clientY: 100, isPrimary: true });
      }
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      proto.requestFullscreen = savedProto;
      docEl.requestFullscreen = savedDoc;
    }
  });

  // Mobile review F9: on a phone the code chip opens the system share sheet;
  // Copy link stays in ⋮.
  it('on a touch screen the code chip shares the link', async () => {
    const share = vi.fn(() => Promise.resolve());
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    try {
      render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      fireEvent.click(screen.getByTestId('stream-code'));
      expect(share).toHaveBeenCalledTimes(1);
      const arg = (share.mock.calls[0] as unknown as [ShareData])[0];
      expect(arg.url).toContain('AB2CD3');
      expect(screen.getByTestId('stream-code').getAttribute('aria-label')).toBe('Share link: AB2CD3');
    } finally {
      delete (navigator as unknown as { share?: unknown }).share;
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F8: Leave from the footer lands on the landing page with a
  // way back.
  it('Leave leaves a rejoin note for the landing page', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    fireEvent.click(screen.getByLabelText('Leave'));
    expect(JSON.parse(sessionStorage.getItem('gawk:left') ?? 'null')).toMatchObject({ kind: 'stream', code: 'AB2CD3' });
    sessionStorage.clear();
  });

  // The menu is actions-only. This is the assertion that stops a new tuning
  // knob from quietly being appended here.
  it('carries no tuning rows and stays short', async () => {
    // A production build: the ceiling that matters is a real viewer's.
    devEnv.value = false;
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    tap(screen.getByLabelText('More options'));

    const rows = screen.getByRole('menu').querySelectorAll('button');
    for (const pattern of [
      /Live edge/,
      /Resilient mode/,
      /Deep buffer/,
      /Loss protection/,
      /Striping/,
      /Paced playback/,
      /Frame interpolation/,
      /Smooth playback/,
    ]) {
      expect(screen.queryByText(pattern)).toBeNull();
    }
    // Stats, Fullscreen, Playback settings…, Copy link, Terms of use, Leave —
    // plus Mute on a stream that carries audio, and R100's Block stream…
    // (Report stream… only on a relay that takes reports; this one sent no
    // identity).
    expect(rows.length).toBeLessThanOrEqual(8);
    devEnv.value = true;
  });

  it('tapping the button again dismisses the menu', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    const button = screen.getByLabelText('More options');
    tap(button);
    expect(screen.getByRole('menu')).toBeTruthy();
    tap(button);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // A phone viewer on a lossy link can reach the mode in two taps from the
  // pill, and reaching it negotiates reliable delivery.
  it('picks a delivery mode from the preset pill and reconnects with reliable delivery', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    expect(sessions[0].opts).not.toMatchObject({ deliveryMode: 'reliable' });

    tap(screen.getByLabelText(/^Playback quality:/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Smoother' }));

    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(sessions[1].opts).toMatchObject({ deliveryMode: 'reliable' });
    expect(localStorage.getItem('gawk:viewer-delivery')).toBe('resilient');

    // One axis, four points — a radio group, so
    // the active one is checked and the others are reachable.
    tap(screen.getByLabelText(/^Playback quality:/));
    expect(
      screen.getByRole('menuitemradio', { name: 'Smoother' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByRole('menuitemradio', { name: 'Balanced' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Most stable' }));
    await waitFor(() => expect(sessions).toHaveLength(3));
    // Deep buffer is still reliable delivery; what differs is the buffer the
    // viewer asks the relay to back.
    expect(sessions[2].opts).toMatchObject({ deliveryMode: 'reliable' });
    expect(localStorage.getItem('gawk:viewer-delivery')).toBe('deep');
  });

  // The pacing-only step must not re-dial. Delivery and parity are
  // in useViewerConnection's session-effect deps; pacing is not, and the
  // "· switching reconnects" annotation would be a lie if this changed.
  it('does not reconnect when a preset changes only pacing', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    tap(screen.getByLabelText(/^Playback quality:/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Lowest latency' }));

    expect(localStorage.getItem('gawk:playout-mode')).toBe('off');
    expect(localStorage.getItem('gawk:viewer-delivery')).toBe('live');
    expect(sessions).toHaveLength(1);
  });

  it('migrates an R19 resilient viewer to resilient, never to deep', async () => {
    // Never deep: that would be a 10x latency change nobody asked for.
    localStorage.removeItem('gawk:viewer-delivery');
    localStorage.setItem('gawk:resilient-mode', '1');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    tap(screen.getByLabelText(/^Playback quality:/));
    expect(
      screen.getByRole('menuitemradio', { name: 'Smoother' }).getAttribute('aria-checked'),
    ).toBe('true');
  });

  // Striping: live-edge only, persisted, and — unlike delivery/parity —
  // applied LIVE, with no session teardown. It lives in the panel's Advanced
  // section and stays *present and disabled* off live-edge.
  it('picks a stripe mode from the panel without reconnecting, live-edge only', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    openSettings();
    openAdvanced();
    const striping = advancedSelect(/Striping/) as HTMLSelectElement;
    expect(striping.value).toBe('auto');
    expect(striping.disabled).toBe(false);

    fireEvent.change(striping, { target: { value: 'on' } });
    expect(localStorage.getItem('gawk:stripe-mode')).toBe('on');
    // A live flip: the session is untouched.
    expect(sessions).toHaveLength(1);

    expect((advancedSelect(/Striping/) as HTMLSelectElement).value).toBe('on');
    fireEvent.change(advancedSelect(/Striping/), { target: { value: 'auto' } });
    expect(localStorage.getItem('gawk:stripe-mode')).toBeNull();
    expect(sessions).toHaveLength(1);
  });

  // Off live-edge, striping stays on screen, disabled, with its reason:
  // removed, a viewer who had seen it once could not find it again. Parity
  // is served to the carrier modes too (docs/75 D11), so it stays enabled.
  it('keeps parity and grays striping with a reason under a carrier delivery mode', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    tap(screen.getByLabelText(/^Playback quality:/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Smoother' }));
    await waitFor(() => expect(sessions).toHaveLength(2));

    openSettings();
    openAdvanced();
    expect((advancedSelect(/Loss protection/) as HTMLSelectElement).disabled).toBe(false);
    expect((advancedSelect(/Striping/) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.queryByText(/already recovers lost packets/)).toBeNull();
    expect(screen.getByText(/already handles bursts/)).toBeTruthy();
  });

  // R87 (docs/91 §7): on Most stable, striping is enabled exactly when the
  // relay says it can stripe a ring, with its own hint.
  it('enables striping on Most stable when the relay advertises striped DVR', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    tap(screen.getByLabelText(/^Playback quality:/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Most stable' }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    act(() => sessions[1].cbs.onConnected());

    act(() => sessions[1].cbs.onStats({ viewerCount: 1, framesCompleted: 0, stripeDvrCapable: false }));
    openSettings();
    openAdvanced();
    expect((advancedSelect(/Striping/) as HTMLSelectElement).disabled).toBe(true);
    expect(screen.getByText(/already handles bursts/)).toBeTruthy();

    act(() => sessions[1].cbs.onStats({ viewerCount: 1, framesCompleted: 0, stripeDvrCapable: true }));
    expect((advancedSelect(/Striping/) as HTMLSelectElement).disabled).toBe(false);
    expect(screen.getByText(/several connections when one can.t carry it/)).toBeTruthy();
    expect(screen.queryByText(/already handles bursts/)).toBeNull();
  });

  // Custom appears only once something advanced is off its default, applying
  // a preset is a complete configuration, and Reset advanced undoes the
  // deviation without touching the preset.
  it('shows Custom only after an advanced change, and resets back', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    // A clean install is never Custom.
    expect(screen.getByLabelText('Playback quality: Balanced')).toBeTruthy();

    openSettings();
    openAdvanced();
    fireEvent.change(advancedSelect(/Striping/), { target: { value: 'off' } });
    expect(screen.getByLabelText('Playback quality: Custom')).toBeTruthy();
    expect(screen.getByText('· 1 changed')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reset advanced' }));
    expect(localStorage.getItem('gawk:stripe-mode')).toBeNull();
    expect(screen.getByLabelText('Playback quality: Balanced')).toBeTruthy();
  });

  // Parity is negotiated in every delivery mode (docs/75 D11): a carrier
  // viewer's opt-down travels on the dial, and resetting it re-dials.
  it('negotiates and reconnects for parity under a carrier delivery mode', async () => {
    localStorage.setItem('gawk:viewer-delivery', 'resilient');
    localStorage.setItem('gawk:parity-level', '0');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0].opts).toMatchObject({ deliveryMode: 'reliable', parityLevel: 0 });
    act(() => sessions[0].cbs.onConnected());
    openSettings();
    openAdvanced();
    fireEvent.click(screen.getByRole('button', { name: 'Reset advanced' }));
    expect(localStorage.getItem('gawk:parity-level')).toBeNull();
    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(sessions[1].opts).not.toHaveProperty('parityLevel');
    localStorage.removeItem('gawk:viewer-delivery');
  });

  // A preset resets parity, so off live edge too a changed parity marks
  // every preset as reconnecting.
  it('marks a preset as reconnecting for a parity reset under a carrier delivery mode', async () => {
    localStorage.setItem('gawk:viewer-delivery', 'resilient');
    localStorage.setItem('gawk:parity-level', '1');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    tap(screen.getByLabelText(/^Playback quality:/));
    expect(screen.getByRole('menuitemradio', { name: 'Smoother' }).textContent).toContain('reconnects');
    localStorage.removeItem('gawk:parity-level');
    localStorage.removeItem('gawk:viewer-delivery');
  });

  // Applying a live preset resets a live viewer's parity, which re-dials, so
  // the row must say so like the delivery-changing rows do.
  it('marks a preset that will reconnect because it resets parity', async () => {
    localStorage.setItem('gawk:parity-level', '1');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    tap(screen.getByLabelText(/^Playback quality:/));
    expect(screen.getByRole('menuitemradio', { name: 'Balanced' }).textContent).toContain('reconnects');
    localStorage.removeItem('gawk:parity-level');
  });

  // A preset is a *complete* configuration, so picking one puts the advanced
  // knobs back. The pill would otherwise read "Balanced" over a forced-off
  // striping setting.
  it('picking a preset resets the advanced knobs to their defaults', async () => {
    localStorage.setItem('gawk:stripe-mode', 'off');
    localStorage.setItem('gawk:parity-level', '0');
    localStorage.setItem('gawk:interpolation', '0');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    expect(screen.getByLabelText('Playback quality: Custom')).toBeTruthy();

    tap(screen.getByLabelText(/^Playback quality:/));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Balanced' }));

    expect(localStorage.getItem('gawk:stripe-mode')).toBeNull();
    expect(localStorage.getItem('gawk:parity-level')).toBeNull();
    expect(localStorage.getItem('gawk:interpolation')).toBe('1');
    expect(screen.getByLabelText('Playback quality: Balanced')).toBeTruthy();

    localStorage.removeItem('gawk:stripe-mode');
    localStorage.removeItem('gawk:parity-level');
    localStorage.removeItem('gawk:interpolation');
  });
});

// The device gate, the hidden presentation video, and the Feature Gates
// overlay section. jsdom has no Element Fullscreen API, so a bare render is a
// *gated* device on the main-thread pipeline (worker unavailable in jsdom ⇒
// tier 3 only, probe verdict false); the non-gated cases install
// document.documentElement.requestFullscreen first.
describe('ViewerScreen presentation surface (R16 gate + R22 MSE)', () => {
  const installElementFullscreen = () => {
    (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen = vi.fn();
  };
  afterEach(() => {
    delete (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen;
  });

  const openStats = () => {
    fireEvent.contextMenu(screen.getByText('CONNECTING').closest('div')!.parentElement!);
    fireEvent.click(screen.getByText('Stats'));
  };

  it('non-gated: no video element in the DOM, gate row reads element fullscreen available', async () => {
    installElementFullscreen();
    const { container } = render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    expect(container.querySelector('video')).toBeNull();

    openStats();
    expect(screen.getByText('Feature Gates')).toBeTruthy();
    const value = screen.getByText('NativeVideoFullscreen').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe('element fullscreen available');
  });

  it('gated without worker support: no video element, gate row reads the failed verdict', async () => {
    const { container } = render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    expect(container.querySelector('video')).toBeNull();

    openStats();
    const value = screen.getByText('NativeVideoFullscreen').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe('main-thread pipeline → pseudo');
  });

  it('gated: the fullscreen button falls back to pseudo-fullscreen (never a dead tap)', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    fireEvent.click(screen.getByLabelText('Fullscreen'));
    expect(screen.getByLabelText('Exit fullscreen')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Exit fullscreen'));
    expect(screen.getByLabelText('Fullscreen')).toBeTruthy();
  });

  it('Copy diagnostics includes featureGates and presentationSurface', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onStats({ interpolation: null }));

    openStats();
    fireEvent.click(screen.getByText('Copy diagnostics'));
    expect(writeText).toHaveBeenCalledTimes(1);
    const blob = JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]);
    expect(blob.samples).toHaveLength(1);
    expect(blob.samples[0].stats.featureGates).toEqual([
      { name: 'NativeVideoFullscreen', active: false, detail: 'main-thread pipeline → pseudo' },
      // This sample carries no datagramBuffer, and the gate says
      // so rather than guessing — the distinction Copy diagnostics has to
      // preserve for a remote read to mean anything.
      { name: 'DatagramReceiveBuffer', active: false, detail: 'unknown' },
    ]);
    expect(blob.samples[0].stats.presentationSurface).toEqual({
      tier: null,
      armed: false,
      muxInitSegments: 0,
      muxMediaSegments: 0,
      muxErrors: 0,
      segmentsAppended: 0,
      appendErrors: 0,
      // No presenter on this path, so nothing was received,
      // queued or dropped, and there is no MediaSource to report a `streaming`
      // state for.
      segmentsReceived: 0,
      segmentsQueued: 0,
      segmentsDroppedNoInit: 0,
      segmentsDroppedOverflow: 0,
      discontinuitiesHealed: 0,
      mmsStreaming: null,
      // Null until an append actually fails.
      lastAppendError: null,
      bufferedMs: null,
      bufferedAheadMs: null,
      // No MediaSource on this path, so no live-duration verdict; and with
      // no audio in the fixture stream there is nothing to mux or probe.
      liveDuration: null,
      audioMode: 'none',
      audioTranscode: null,
      audioSegmentsAppended: 0,
      audioTrackActive: false,
      elementAudioTracks: null,
      muxAudioSegments: 0,
      muxAudioHoles: 0,
      bufferedRanges: null,
      bufferedBytes: 0,
      prunedBytes: 0,
      // Element-side fields are null while no presentation <video> exists
      // (main-thread fallback ⇒ never armed ⇒ no element).
      elementReadyState: null,
      elementPaused: null,
      elementWidth: null,
      elementHeight: null,
      elementFrames: null,
      // The tier-2 stall watchdog never ran (no native fullscreen): a healthy
      // zero, not null — the field is a session counter.
      stallRecoveries: 0,
      stallRecoverySeeks: 0,
      stallRecoveryPlayErrors: 0,
      lastStallCause: null,
    });
  });

  // The gate has to distinguish three states, because
  // the failure it exists for is a SILENT one — a browser that accepts the
  // assignment and ignores it looks identical to success from the call site,
  // and that is exactly how a fleet-wide no-op would ship unnoticed.
  it('DatagramReceiveBuffer gate reports applied, ignored and unsupported apart', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    // Nothing reported yet: not green. An absence of evidence is never "ok".
    openStats();
    let value = screen.getByText('DatagramReceiveBuffer').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe('unknown');

    act(() =>
      sessions[0].cbs.onStats({
        datagramBuffer: {
          property: 'incomingMaxBufferedDatagrams',
          requested: 256,
          defaultDepth: 8,
          effective: 256,
          applied: true,
          governsDrops: true,
        },
      }),
    );
    value = screen.getByText('DatagramReceiveBuffer').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✓');
    expect(value.getAttribute('title')).toBe('256 datagrams (was 8)');

    // The write landed on the LEGACY attribute, which is not the drop
    // threshold. This must NOT read green: that would be a confident gate over
    // a fix that changes nothing.
    act(() =>
      sessions[0].cbs.onStats({
        datagramBuffer: {
          property: 'incomingHighWaterMark',
          requested: 256,
          defaultDepth: 1,
          effective: 256,
          applied: true,
          governsDrops: false,
        },
      }),
    );
    value = screen.getByText('DatagramReceiveBuffer').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe(
      'set 256 on incomingHighWaterMark (was 1), which does not govern drops',
    );

    // Set and ignored — the case the whole gate exists to make visible.
    act(() =>
      sessions[0].cbs.onStats({
        datagramBuffer: {
          property: 'incomingMaxBufferedDatagrams',
          requested: 256,
          defaultDepth: 4,
          effective: 4,
          applied: false,
          governsDrops: true,
        },
      }),
    );
    value = screen.getByText('DatagramReceiveBuffer').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe('requested 256, browser kept 4');

    // No attribute at all: the browser buffers whatever it buffers.
    act(() =>
      sessions[0].cbs.onStats({
        datagramBuffer: {
          property: null,
          requested: 256,
          defaultDepth: null,
          effective: null,
          applied: false,
          governsDrops: false,
        },
      }),
    );
    value = screen.getByText('DatagramReceiveBuffer').nextSibling as HTMLElement;
    expect(value.textContent).toBe('✗');
    expect(value.getAttribute('title')).toBe('unsupported → browser default');
  });
});

// Audio controls exist only when the stream actually carries audio.
//
// jsdom has no Web Audio, so these stub the minimum the sink touches. That is
// deliberate: the UI must appear only where audio can actually *play*, so the
// tests exercise the real ensureSink path rather than bypassing it.
function stubWebAudio() {
  class FakeAudioWorkletNode {
    port = { postMessage: vi.fn(), onmessage: null as unknown };
    connect = vi.fn();
    disconnect = vi.fn();
  }
  class FakeAudioContext {
    state = 'running';
    destination = {};
    audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
    createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }));
    resume = vi.fn(() => Promise.resolve());
    close = vi.fn(() => Promise.resolve());
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:stub'),
    revokeObjectURL: vi.fn(),
  });
}

// The operator's end of a phone call — "open stats and
// read me the session id" has to work end to end, from wire 0x0D to a row on
// screen. The token below is the shared golden one; its middle 12 bytes are
// the sessionId both the relay and the ingest name this session by.
describe('ViewerScreen telemetry session id (R28)', () => {
  const HELLO = {
    enabled: true,
    reportIntervalMs: 2000,
    token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
    broadcastKey: '1a2b3c4d5e6f',
  };
  const SESSION_ID = '000102030405060708090a0b';

  const openStats = () => {
    fireEvent.contextMenu(screen.getByText('CONNECTING').closest('div')!.parentElement!);
    fireEvent.click(screen.getByText('Stats'));
  };

  it('shows the id the relay handed this session', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    openStats();
    // Nothing has arrived yet: the overlay says so rather than guessing.
    expect((screen.getByText('Session id').nextSibling as HTMLElement).textContent).toBe('—');

    act(() => sessions[0].cbs.onTelemetryHello!(HELLO));
    const value = screen.getByText('Session id').nextSibling as HTMLElement;
    expect(value.textContent).toBe('00010203…');
    expect(value.getAttribute('title')).toBe(SESSION_ID);
  });

  it('names no session when the fleet collects nothing', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    act(() => sessions[0].cbs.onTelemetryHello!({ ...HELLO, enabled: false }));
    openStats();
    expect((screen.getByText('Session id').nextSibling as HTMLElement).textContent).toBe('—');
  });

  it('carries the whole id in Copy diagnostics, and never the token', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onTelemetryHello!(HELLO));
    act(() => sessions[0].cbs.onStats({ interpolation: null }));

    openStats();
    fireEvent.click(screen.getByText('Copy diagnostics'));
    const body = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(JSON.parse(body).telemetrySessionId).toBe(SESSION_ID);
    // The blob gets pasted into chats; the bearer half of the token must not
    // ride along.
    expect(body).not.toContain(HELLO.token);
    expect(body).not.toContain('a1a2a3a4a5a6a7a8');
  });
});

describe('ViewerScreen audio UI (R15)', () => {
  beforeEach(() => {
    localStorage.clear();
    stubWebAudio();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('renders no audio UI for a video-only stream', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());

    expect(screen.queryByLabelText('Volume')).toBeNull();
    expect(screen.queryByLabelText('Mute')).toBeNull();
    expect(screen.queryByLabelText('Unmute')).toBeNull();
    expect(screen.queryByText(/Tap for sound/)).toBeNull();

    // …and the right-click menu carries no audio entry either.
    fireEvent.contextMenu(document.body.querySelector('div')!);
    expect(screen.queryByText('Mute')).toBeNull();
  });

  it('reveals mute/volume reactively once audio is received mid-view', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    expect(screen.queryByLabelText('Volume')).toBeNull();

    // The pipeline decodes its first audio chunk (jsdom has no AudioContext,
    // so the sink can't build — but `present` is driven by receipt, and the
    // controls must appear the moment audio exists in the stream).
    act(() => {
      sessions[0].cbs.onAudioChunk?.({
        timestampUs: 0,
        sampleRate: 48000,
        channels: [new Float32Array(960), new Float32Array(960)],
        frameCount: 960,
      });
    });

    await waitFor(() => expect(screen.queryByLabelText('Volume')).not.toBeNull());
    expect(screen.getByLabelText('Mute')).toBeTruthy();
  });

  it('mute persists and flips the control label', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onConnected());
    act(() => {
      sessions[0].cbs.onAudioChunk?.({
        timestampUs: 0,
        sampleRate: 48000,
        channels: [new Float32Array(960)],
        frameCount: 960,
      });
    });
    await waitFor(() => expect(screen.queryByLabelText('Mute')).not.toBeNull());

    fireEvent.click(screen.getByLabelText('Mute'));
    await waitFor(() => expect(screen.queryByLabelText('Unmute')).not.toBeNull());
    expect(localStorage.getItem('gawk:muted')).toBe('1');

    fireEvent.click(screen.getByLabelText('Unmute'));
    await waitFor(() => expect(screen.queryByLabelText('Mute')).not.toBeNull());
    expect(localStorage.getItem('gawk:muted')).toBe('0');
  });
});

// The viewer needs the server picker reachable in-session because a viewer is usually opened
// straight from a share link (an iPhone joining a code against a laptop's
// relay never passes through #/broadcast). Selecting a server is a deliberate
// teardown + reconnect: useViewerConnection depends on the store's resolved
// serverUrl.
describe('viewer server picker', () => {
  const openMenu = () =>
    fireEvent.contextMenu(screen.getByText('CONNECTING').closest('div')!.parentElement!);

  beforeEach(() => {
    devEnv.value = true;
    delete window.__GAWK_CONFIG__;
    localStorage.removeItem('gawk.servers');
    localStorage.removeItem('gawk.selectedServer');
    const s = useTransportStore.getState();
    s.setSessionOverride(null);
    s.reloadFromStorage();
    s.selectServer('default');
  });

  afterEach(() => {
    delete window.__GAWK_CONFIG__;
  });

  // The deployment-level gate removes the whole surface.
  it('is not offered when the deployment disallows custom relays', async () => {
    window.__GAWK_CONFIG__ = { allowCustomRelays: false };
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    openMenu();
    expect(screen.queryByText('Server…')).toBeNull();
  });

  // The picker is a production surface — offered outside dev builds too;
  // only the cert-hash field stays dev-gated.
  it('is offered outside a dev build, without the cert-hash field', async () => {
    devEnv.value = false;
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    openMenu();
    fireEvent.click(screen.getByText('Server…'));
    expect(screen.getByRole('dialog', { name: 'Server picker' })).toBeTruthy();
    fireEvent.click(screen.getByText('Add a server'));
    expect(screen.getByLabelText('Server URL')).toBeTruthy();
    // Expand Advanced first — otherwise the field is merely collapsed, and
    // this assertion would pass in a dev build too.
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    expect(screen.getByLabelText(/Publish secret/)).toBeTruthy();
    expect(screen.queryByLabelText(/Dev cert hash/)).toBeNull();
  });

  it('reconnects to a newly added, selected server, and persists it', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0].url).toBe('https://localhost:4433');

    openMenu();
    fireEvent.click(screen.getByText('Server…'));
    fireEvent.click(screen.getByText('Add a server'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Test relay' } });
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'https://api.gawk.example:4433' },
    });
    // The credential fields sit behind the form's Advanced disclosure.
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    fireEvent.change(screen.getByLabelText(/Dev cert hash/), {
      target: { value: 'abc123' },
    });
    fireEvent.click(screen.getByText('Save'));

    // Adding never selects — the select is its own
    // click, and THAT is the deliberate teardown + reconnect.
    expect(sessions).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: /Test relay/ }));

    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(sessions[1].url).toBe('https://api.gawk.example:4433');
    expect((sessions[1].opts as { certHashHex: string }).certHashHex).toBe('abc123');
    // Persisted through the same store the broadcaster reads, as a saved
    // entry + selection.
    const stored = JSON.parse(localStorage.getItem('gawk.servers')!) as Array<{
      id: string;
      url: string;
      certHashHex: string;
    }>;
    const added = stored.find((e) => e.url === 'https://api.gawk.example:4433');
    expect(added).toBeTruthy();
    expect(added!.certHashHex).toBe('abc123');
    expect(localStorage.getItem('gawk.selectedServer')).toBe(added!.id);
  });

  // The situation the picker must cover: a viewer aimed at a relay that will
  // not answer. It must be reachable *while the error card is up* — a panel
  // sharing the card's layer would be covered by it exactly here. jsdom
  // cannot see stacking; this pins the requirement behaviourally,
  // and the layering itself is verified in a real browser.
  it('is reachable while the connection-failed card is showing', async () => {
    sessionState.failStartWith = new Error('WebTransportError: Opening handshake failed.');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(screen.getByText('Streamer offline')).toBeTruthy());

    fireEvent.contextMenu(screen.getByText('ERROR').closest('div')!.parentElement!);
    fireEvent.click(screen.getByText('Server…'));

    expect(screen.getByRole('dialog', { name: 'Server picker' })).toBeTruthy();
    // The error card is still mounted underneath — the panel is layered over
    // it, not swapped for it.
    expect(screen.getByText('Streamer offline')).toBeTruthy();
  });

  it('closes without reconnecting when dismissed', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));

    openMenu();
    fireEvent.click(screen.getByText('Server…'));
    fireEvent.click(screen.getByText('Done'));

    // Dismissal plays an exit animation before it unmounts.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Server picker' })).toBeNull(),
    );
    expect(sessions).toHaveLength(1);
    expect(useTransportStore.getState().serverUrl).toBe('https://localhost:4433');
  });

  // The in-session indicator renders on this screen for a non-default
  // resolution — and not at all on the default server.
  it('shows the in-session indicator only on a non-default server', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(screen.queryByTestId('server-indicator')).toBeNull();

    act(() => {
      useTransportStore.getState().setSessionOverride('https://link.example:4433');
    });
    expect(screen.getByTestId('server-indicator').textContent).toContain('link.example:4433');
  });
});

// The viewer paints a canvas, so the browser holds no
// display power-save blocker and the OS dims/sleeps the screen mid-stream
// (fullscreen included). The hook's own rules are pinned in
// lib/useWakeLock.test.ts; what this covers is the wiring — that the lock
// tracks the *watching* status and is given back when the stream is not on
// screen.
describe('ViewerScreen screen wake lock', () => {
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

  it('holds the display awake while watching and releases when the broadcast ends', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    // Still connecting — nothing to keep awake for yet.
    expect(locks).toHaveLength(0);

    await act(async () => sessions[0].cbs.onConnected());
    await waitFor(() => expect(locks).toHaveLength(1));
    expect(locks[0].released).toBe(false);

    await act(async () => sessions[0].cbs.onEnded('normal'));
    await waitFor(() => expect(locks[0].released).toBe(true));
  });

  it('releases the lock while the broadcaster is stopped and takes it again on resume', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    await act(async () => sessions[0].cbs.onConnected());
    await waitFor(() => expect(locks).toHaveLength(1));

    await act(async () => sessions[0].cbs.onStopped());
    await waitFor(() => expect(locks[0].released).toBe(true));

    await act(async () => sessions[0].cbs.onConnected());
    await waitFor(() => expect(locks).toHaveLength(2));
    expect(locks[1].released).toBe(false);
  });

  it('keeps the lock across a reconnect — a blip is still someone watching', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    await act(async () => sessions[0].cbs.onConnected());
    await waitFor(() => expect(locks).toHaveLength(1));

    await act(async () => sessions[0].cbs.onReconnecting({ attempt: 1, reason: 'blip' }));
    await act(async () => {});
    expect(locks[0].released).toBe(false);
    expect(locks).toHaveLength(1);
  });

  it('releases the lock on unmount', async () => {
    const { unmount } = render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    await act(async () => sessions[0].cbs.onConnected());
    await waitFor(() => expect(locks).toHaveLength(1));

    unmount();
    await act(async () => {});
    expect(locks[0].released).toBe(true);
  });
});

// R74 (docs/76 item 43.3): a viewer follows home's LocalRelayOffer with the
// R17 reconnect, once: the store change is the one teardown and redial, with
// the same code. lr=1 rides on the CONNECT to home, and a PoP that then fails
// the session sends the viewer back home rather than leaving it stranded.
describe('ViewerScreen and local relays (R74)', () => {
  const LAN = 'https://192.168.1.20:4433';
  const OFFER = {
    handle: 'pop-uid-1',
    name: 'Assembly 2026',
    validity: 3600,
    candidates: [{ url: LAN, hashes: [new Uint8Array(32).fill(0x11)] }],
  };
  type LocalRelayCbs = { onLocalRelay?: (ev: unknown) => void };

  beforeEach(() => {
    resetSwitchForTest();
    setSwitchDepsForTest({
      probe: async () => ({ state: 'ok', rttMs: 1, identity: null }),
      queryPermission: async () => 'granted',
      isMac: () => false,
    });
    useTransportStore.getState().clearOfferOverride();
  });
  afterEach(() => {
    resetSwitchForTest();
    useTransportStore.getState().clearOfferOverride();
  });

  it('says lr=1 to home, follows an offer with one redial to the PoP, and says no lr=1 there', async () => {
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    const home = sessions[0].url;
    expect((sessions[0].opts as { followOffers?: boolean }).followOffers).toBe(true);
    act(() => sessions[0].cbs.onConnected());
    await act(async () => (sessions[0].cbs as LocalRelayCbs).onLocalRelay?.({ kind: 'offer', offer: OFFER }));
    await waitFor(() => expect(sessions).toHaveLength(2));
    expect(sessions[1].url).toBe(LAN);
    expect(sessions[1].url).not.toBe(home);
    expect((sessions[1].opts as { certHashHex?: string }).certHashHex).toBe('11'.repeat(32));
    expect((sessions[1].opts as { followOffers?: boolean }).followOffers).toBeFalsy();
    // The PoP's own chip names it.
    expect(screen.getByText(/Assembly 2026 · local relay/)).toBeTruthy();
  });

  // docs/77 D15: a telemetry session is one relay session. A PoP sends no
  // telemetry hello (docs/76 §8), so unless the switch ends home's session
  // the collector goes on posting the PoP connection's stats under home's
  // token — a home row describing a relay home never saw.
  it('ends the home telemetry session when it follows an offer, and posts nothing from the PoP', async () => {
    // Its own token, and only its own batches counted: the R28 tests above
    // use the shared golden token, and a final of theirs whose real fetch
    // failed in jsdom is retried 2 s and 4 s later on real timers, which on
    // a loaded CI runner lands inside this test's fetch spy (PR #595, and
    // run 40164349128 on main). A second final from THIS session still
    // fails it.
    const TOKEN = '00012345ffeeddccbbaa998877665544a1a2a3a4a5a6a7a8';
    const posted: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, init) => {
        posted.push(String((init as RequestInit | undefined)?.body ?? ''));
        return new Response(null, { status: 204 });
      });
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (_url: string, body: Blob) => {
        void body.text().then((t) => posted.push(t));
        return true;
      },
    });
    let clock = 10_000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      const { unmount } = render(<ViewerScreen broadcastId="AB2CD3" />);
      await waitFor(() => expect(sessions).toHaveLength(1));
      act(() => sessions[0].cbs.onConnected());
      act(() =>
        sessions[0].cbs.onTelemetryHello!({
          enabled: true,
          reportIntervalMs: 2000,
          token: TOKEN,
          broadcastKey: '1a2b3c4d5e6f',
        }),
      );
      act(() => sessions[0].cbs.onStats({ receivedFps: 11 }));

      await act(async () => (sessions[0].cbs as LocalRelayCbs).onLocalRelay?.({ kind: 'offer', offer: OFFER }));
      await waitFor(() => expect(sessions).toHaveLength(2));
      expect(sessions[1].url).toBe(LAN);

      clock += 5000;
      act(() => sessions[1].cbs.onConnected());
      act(() => sessions[1].cbs.onStats({ receivedFps: 77 }));
      clock += 5000;
      unmount();
      await act(async () => {});

      const ours = posted.filter((b) => b.includes(TOKEN));
      const finals = ours.filter((b) => b.includes('"final":true'));
      expect(finals).toHaveLength(1);
      expect(finals[0]).toContain('"receivedFps":11');
      expect(posted.join('\n')).not.toContain('"receivedFps":77');
      expect(ours.length).toBeGreaterThan(0);
    } finally {
      fetchSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });

  it('a PoP whose session is lost sends the viewer back home, and does not loop it back', async () => {
    useTransportStore.getState().setOfferOverride(LAN, [], 'pop-uid-1', 'Assembly 2026');
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0].url).toBe(LAN);
    act(() => sessions[0].cbs.onConnected());
    act(() => sessions[0].cbs.onError(new Error('reconnect failed after 10 attempts: boom')));
    await waitFor(() => expect(sessions.length).toBeGreaterThanOrEqual(2));
    const last = sessions[sessions.length - 1];
    expect(last.url).not.toBe(LAN);
    expect((last.opts as { followOffers?: boolean }).followOffers).toBeFalsy();
  });
});

// The pipeline reports what engaged (`deliveryMode: 'datagrams'`, the
// effective playout mode), which reads the same for Lowest latency and
// Balanced. Telemetry needs the CHOICE too, so every sample carries the
// preset the settings resolve to — 'custom' when they match none.
describe('ViewerScreen telemetry playback preset', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  const sampledPreset = async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<ViewerScreen broadcastId="AB2CD3" />);
    await waitFor(() => expect(sessions).toHaveLength(1));
    act(() => sessions[0].cbs.onStats({ interpolation: null }));
    fireEvent.contextMenu(screen.getByText('CONNECTING').closest('div')!.parentElement!);
    fireEvent.click(screen.getByText('Stats'));
    fireEvent.click(screen.getByText('Copy diagnostics'));
    const blob = JSON.parse((writeText.mock.calls[0] as unknown as [string])[0]);
    return blob.samples[0].stats.playbackPreset;
  };

  it('stamps the default preset on a clean install', async () => {
    expect(await sampledPreset()).toBe('balanced');
  });

  it('stamps the stored preset', async () => {
    localStorage.setItem('gawk:playout-mode', 'off');
    expect(await sampledPreset()).toBe('lowest');
  });

  it('says custom when the settings match no preset', async () => {
    localStorage.setItem('gawk:stripe-mode', 'off');
    expect(await sampledPreset()).toBe('custom');
  });
});
