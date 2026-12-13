// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BroadcastView, SessionView, Sparks } from '../api/types.ts';
import { useLiveStore } from '../state/liveStore.ts';
import { useUiStore } from '../state/uiStore.ts';
import { BroadcastCard, EndedRow } from './BroadcastCard.tsx';

// A live broadcast's card (R36 TU1/TU5/TU7) and its compact ended row: what
// they say about a broadcast, when they open by themselves, the watch star,
// and the phone layout (UD17) that replaces the table below 720 px.

function session(id: string, over: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: id,
    broadcastKey: 'k1',
    role: 'viewer',
    severity: 'ok',
    clientAgeMs: 1000,
    relayAgeMs: 1000,
    clientState: 'reporting',
    relayState: 'observed',
    ...over,
  };
}

function broadcast(over: Partial<BroadcastView> = {}): BroadcastView {
  return {
    broadcastKey: 'k1aaaaaaaaaaaaaaaa',
    lifecycle: 'live',
    severity: 'ok',
    worstViewer: 'ok',
    viewers: 3,
    uptimeMs: 125_000,
    pod: 'relay-0',
    role: 'origin',
    metrics: { ingressLossRatio: 0.0123, datagramsDropped: 7 },
    ...over,
  };
}

const sparks: Sparks = {
  atMs: 1,
  stepMs: 2000,
  windowMs: 120_000,
  sessions: { v1: { field: 'receivedFps', values: [30, 29, 30] } },
};

let sparkCalls: string[] = [];

function narrow(matches: boolean) {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches,
    media: q,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  sparkCalls = [];
  useUiStore.setState({ cardOverrides: {}, watched: {}, watchSeverity: {}, foundKey: null });
  useLiveStore.setState({ paused: false });
  narrow(false);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('live/sparks')) {
        sparkCalls.push(url);
        return new Response(JSON.stringify(sparks), { headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('', { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('BroadcastCard', () => {
  it('states the broadcast’s facts in a strip, in words', () => {
    render(<BroadcastCard broadcast={broadcast({ stripeLegs: 2 })} found={false} />);
    const card = screen.getByRole('region', { name: 'broadcast k1aaaaaaaaaaaaaaaa' });
    expect(within(card).getByRole('link', { name: 'k1aaaaaaaaaaaaaaaa' }).getAttribute('href')).toBe(
      '#/broadcast/k1aaaaaaaaaaaaaaaa',
    );
    expect(within(card).getByText('LIVE')).toBeTruthy();
    expect(within(card).getByText('+2 stripe legs')).toBeTruthy();
    expect(within(card).getByText('2m 05s')).toBeTruthy();
    expect(within(card).getByText('1.23%')).toBeTruthy();
    expect(within(card).getByText('7')).toBeTruthy();
    expect(within(card).getByText('relay-0')).toBeTruthy();
    expect(within(card).getByText('origin')).toBeTruthy();
    expect(within(card).queryByText('found')).toBeNull();
  });

  it('says what is unmeasured as a dash, and spells a non-live lifecycle', () => {
    render(<BroadcastCard broadcast={broadcast({ lifecycle: 'away', metrics: undefined, pod: undefined, stripeLegs: 1 })} found />);
    expect(screen.getByText('AWAY')).toBeTruthy();
    expect(screen.getByText('+1 stripe leg')).toBeTruthy();
    // ingress loss, egress drops and pod are all unknown.
    expect(screen.getAllByText('—')).toHaveLength(3);
    expect(screen.getByText('found')).toBeTruthy();
  });

  it('wears its worst viewer’s severity and lists each finding with its rule', () => {
    render(
      <BroadcastCard
        broadcast={broadcast({
          worstViewer: 'bad',
          findings: [{ id: 'ingress-loss', verdict: 'the uplink is dropping packets', severity: 'warn' }],
        })}
        found={false}
      />,
    );
    expect(screen.getByTitle('bad')).toBeTruthy();
    expect(screen.getByText('the uplink is dropping packets')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'ingress-loss' }).getAttribute('href')).toBe('#/rules?rule=ingress-loss');
  });

  it('opens by itself when something is wrong, and says when nothing has reported', () => {
    render(<BroadcastCard broadcast={broadcast({ severity: 'warn' })} found={false} />);
    expect(screen.getByRole('button', { name: 'Collapse' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('No sessions have reported for this broadcast.')).toBeTruthy();
  });

  it('stays shut when healthy until expanded, then shows the sessions and polls their sparklines', async () => {
    const b = broadcast({ sessions: [session('v1', { roomKey: 'r00m1234abcd' })] });
    render(<BroadcastCard broadcast={b} found={false} />);
    expect(screen.queryByRole('table')).toBeNull();
    expect(sparkCalls).toHaveLength(0);
    // A session in a room links the card to the room.
    expect(screen.getByRole('link', { name: 'room r00m12' }).getAttribute('href')).toBe('#/room/r00m1234abcd');

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(screen.getByRole('table')).toBeTruthy();
    await waitFor(() => expect(sparkCalls).toEqual(['live/sparks?broadcast=k1aaaaaaaaaaaaaaaa']));
    // The choice is remembered as a disagreement with the default.
    expect(useUiStore.getState().cardOverrides).toEqual({ k1aaaaaaaaaaaaaaaa: true });

    fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(useUiStore.getState().cardOverrides).toEqual({});
  });

  it('marks a watched broadcast that got worse since it was starred', () => {
    const { rerender } = render(<BroadcastCard broadcast={broadcast()} found={false} />);
    const star = screen.getByRole('button', { name: 'Watch this broadcast' });
    expect(star.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(star);
    expect(screen.getByRole('button', { name: 'Stop watching this broadcast' }).getAttribute('aria-pressed')).toBe('true');
    expect(useUiStore.getState().watchSeverity).toEqual({ k1aaaaaaaaaaaaaaaa: 'ok' });
    expect(screen.queryByText(/escalated/)).toBeNull();

    rerender(<BroadcastCard broadcast={broadcast({ severity: 'bad' })} found={false} />);
    expect(screen.getByText('escalated from ok since you starred it')).toBeTruthy();

    // Unstarring is the acknowledgement.
    fireEvent.click(screen.getByRole('button', { name: 'Stop watching this broadcast' }));
    expect(screen.queryByText(/escalated/)).toBeNull();
  });
});

describe('PhoneSessions (inside a card at phone width)', () => {
  const sessions = [
    session('v1aaaaaaaaaa', { metrics: { receivedFps: 30, decoderFps: 29.5, capToRenderMs: 82.4 } }),
    session('b1bbbbbbbbbb', {
      role: 'broadcaster',
      severity: 'warn',
      browser: 'Chrome',
      metrics: { captureFps: 60, encoderFps: 8.25, fpsDipEpisodes: 1 },
    }),
    session('v2cccccccccc', {
      severity: 'bad',
      media: 'camera',
      metrics: { receivedFps: 4, fpsDipEpisodes: 3 },
      legs: [
        { member: 0, n: 2, pod: 'a', role: 'edge', queueDepth: 0, relayAgeMs: 1000 },
        { member: 1, n: 2, pod: 'b', role: 'edge', queueDepth: 0, relayAgeMs: 1000 },
      ],
    }),
    session('v3dddddddddd', { severity: 'unknown' }),
  ];

  it('lists the loud sessions worst first and folds the rest into one line', async () => {
    narrow(true);
    render(<BroadcastCard broadcast={broadcast({ severity: 'bad', sessions })} found={false} />);
    expect(screen.queryByRole('table')).toBeNull();

    const rows = () => screen.getAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('#/session/'));
    expect(rows().map((a) => a.getAttribute('href'))).toEqual(['#/session/v2cccccccccc', '#/session/b1bbbbbbbbbb']);

    const bad = rows()[0];
    expect(within(bad).getByText('v2cccccc')).toBeTruthy();
    expect(within(bad).getByText('viewer · face · —')).toBeTruthy();
    expect(within(bad).getByText('4.0 → — fps · 3 dips · striped ×2')).toBeTruthy();
    const warn = rows()[1];
    expect(within(warn).getByText('broadcaster · Chrome')).toBeTruthy();
    expect(within(warn).getByText('60 → 8.3 fps · 1 dip')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '2 more sessions, all ok or unknown' }));
    expect(rows().map((a) => a.getAttribute('href'))).toEqual([
      '#/session/v2cccccccccc',
      '#/session/b1bbbbbbbbbb',
      '#/session/v3dddddddddd',
      '#/session/v1aaaaaaaaaa',
    ]);
    expect(within(rows()[3]).getByText('30 → 30 fps · 82 ms')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /more session/ })).toBeNull();
    await act(async () => undefined);
  });

  it('shows every session when none is loud', async () => {
    narrow(true);
    useUiStore.setState({ cardOverrides: { k1aaaaaaaaaaaaaaaa: true } });
    render(<BroadcastCard broadcast={broadcast({ sessions: [sessions[0]] })} found={false} />);
    expect(screen.getByRole('link', { name: /v1aaaaaa/ }).getAttribute('href')).toBe('#/session/v1aaaaaaaaaa');
    expect(screen.queryByRole('button', { name: /more session/ })).toBeNull();
    await waitFor(() => expect(sparkCalls).toHaveLength(1));
  });
});

describe('EndedRow', () => {
  it('is one recessed line: severity, short key, when it ended, viewers and the first verdict', () => {
    render(
      <EndedRow
        broadcast={broadcast({
          lifecycle: 'ended',
          endedAgoMs: 5 * 60_000,
          viewers: 1,
          worstViewer: 'bad',
          findings: [{ id: 'x', verdict: 'viewers stalled', severity: 'bad' }],
        })}
        found
      />,
    );
    expect(screen.getByTitle('bad')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'k1aaaaaaaaaa' }).getAttribute('href')).toBe('#/broadcast/k1aaaaaaaaaaaaaaaa');
    expect(screen.getByText('ended 5m ago')).toBeTruthy();
    expect(screen.getByText('1 viewer')).toBeTruthy();
    expect(screen.getByText('viewers stalled')).toBeTruthy();
  });

  it('says it has no verdict rather than leaving a blank', () => {
    render(<EndedRow broadcast={broadcast({ lifecycle: 'ended', viewers: 0 })} found={false} />);
    expect(screen.getByText('0 viewers')).toBeTruthy();
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.getByText('ended never')).toBeTruthy();
  });
});
