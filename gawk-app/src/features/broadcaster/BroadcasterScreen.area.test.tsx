// @vitest-environment jsdom
// R102 (docs/105 PA2): Share part of a screen on the broadcaster page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { BroadcastCallbacks, BroadcastStats } from '../../transport/broadcaster';
import type { AreaCommand } from '../../media/area';
import type { CaptureConfig } from '../../media/types';

const h = vi.hoisted(() => ({
  sessions: [] as Array<{ config: any; cbs: any; area: any[]; stops: any[] }>,
  pickers: [] as any[],
}));
vi.mock('./workerBroadcastSession', () => ({
  createBroadcastSession: async (config: CaptureConfig, _u: string, _o: unknown, cbs: BroadcastCallbacks) => {
    const s = { config, cbs, area: [] as AreaCommand[], stops: [] as unknown[] };
    h.sessions.push(s);
    return {
      start: async () => {},
      stop: async (o?: unknown) => {
        s.stops.push(o);
        cbs.onEnded();
      },
      setLadder: () => {},
      setEncoderSettings: () => {},
      setDelivery: () => {},
      setArea: (c: AreaCommand) => s.area.push(c),
    };
  },
}));
vi.mock('../../media/capture', async (orig) => ({
  ...(await orig<typeof import('../../media/capture')>()),
  acquireDisplayStream: (config: CaptureConfig) => {
    h.pickers.push(config);
    return new Promise(() => {});
  },
}));

import { BroadcasterScreen } from './BroadcasterScreen';
import { acceptCurrentTerms } from '../terms/acceptance';

const stream = { getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream;
const tick = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.useFakeTimers();
  h.sessions.length = 0;
  h.pickers.length = 0;
  window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  localStorage.clear();
  acceptCurrentTerms();
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 5120 });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 1440 });
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { configurable: true, get: () => null, set: () => {} });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete window.__GAWK_CONFIG__;
});

async function pick() {
  render(<BroadcasterScreen />);
  click('Share part of a screen');
  await tick();
  const s = h.sessions[0];
  act(() => {
    s.cbs.onBroadcastId('K7XQ2M');
    s.cbs.onSourceStream(stream);
  });
  return s;
}
async function goLive() {
  const s = await pick();
  click('16:9 area');
  click('Go live');
  await tick(1000);
  return s;
}

describe('Share part of a screen', () => {
  it('opens the picker in the click, asking for an area, and is not live yet', async () => {
    render(<BroadcasterScreen />);
    click('Share part of a screen');
    expect(h.pickers).toHaveLength(1);
    expect(h.pickers[0].area).toBe(true);
    cleanup();
    h.sessions.length = 0;
    const s = await pick();
    expect(s.config.area).toBe(true);
    expect(screen.getByTestId('area-editor')).toBeTruthy();
    expect(screen.queryByText('LIVE')).toBeNull();
    expect(s.area).toEqual([]);
  });

  it('copies the area, unless the test switch is on', async () => {
    expect((await pick()).config.areaCrop).toBe('copy');
    cleanup();
    h.sessions.length = 0;
    localStorage.setItem('gawk:area-crop', 'direct');
    expect((await pick()).config.areaCrop).toBe('direct');
    localStorage.removeItem('gawk:area-crop');
  });

  it('goes live on Go live, telling the broadcast only once the editor has gone from the page', async () => {
    const s = await pick();
    click('16:9 area');
    click('Go live');
    expect(screen.queryByTestId('area-editor')).toBeNull();
    expect(s.area).toEqual([]);
    await tick(1000);
    expect(s.area).toEqual([
      { op: 'apply', target: { rect: { left: 0.25, top: 0, width: 0.5, height: 1 }, source: { width: 5120, height: 1440 } } },
    ]);
    expect(screen.getByText('LIVE')).toBeTruthy();
    // What viewers see: the area, not the screen.
    expect(screen.getByTestId('broadcast-preview-crop').style.aspectRatio).toBe('2560 / 1440');
  });

  it('a transport resume while choosing does not make it live', async () => {
    const s = await pick();
    act(() => {
      s.cbs.onReconnecting({ attempt: 1 });
      s.cbs.onResumed();
    });
    expect(screen.queryByText('LIVE')).toBeNull();
    expect(screen.getByTestId('area-editor')).toBeTruthy();
  });

  it('Cancel before going live ends the unused broadcast', async () => {
    const s = await pick();
    click('Cancel');
    await tick();
    expect(s.stops).toEqual([{ end: true }]);
    expect(s.area).toEqual([]);
    expect(screen.getByRole('button', { name: 'Start a stream' })).toBeTruthy();
  });

  it('Change area holds first; Cancel goes back, and only after the editor has gone', async () => {
    const s = await goLive();
    s.area.length = 0;
    click('Change area');
    expect(s.area).toEqual([{ op: 'hold' }]);
    click('Cancel');
    expect(s.area).toEqual([{ op: 'hold' }]);
    await tick(1000);
    expect(s.area).toEqual([{ op: 'hold' }, { op: 'cancel' }]);
    expect(s.stops).toEqual([]);
  });

  it('an order still waiting for a paint is dropped when the editor opens again', async () => {
    const s = await goLive();
    s.area.length = 0;
    click('Change area');
    click('Share this area');
    click('Change area');
    await tick(1000);
    expect(s.area).toEqual([{ op: 'hold' }, { op: 'hold' }]);
  });

  it('asks again when the screen changed, and the whole screen is a choice', async () => {
    const s = await goLive();
    s.area.length = 0;
    act(() => s.cbs.onAreaNeeded());
    expect(screen.getByTestId('area-editor').getAttribute('data-mode')).toBe('needed');
    click('Share the whole screen');
    await tick(1000);
    expect(s.area).toEqual([{ op: 'apply', target: 'whole' }]);
    expect(screen.getByTestId('broadcast-preview-crop').style.aspectRatio).toBe('5120 / 1440');
  });

  it('diagnostics say an area was used, and nothing about where or how big', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const s = await goLive();
    act(() => s.cbs.onStats({ areaUsed: true, targetWidth: 1920, targetHeight: 1080 } as BroadcastStats));
    click('Show stats');
    click(/copy diagnostics/i);
    const report = writeText.mock.calls[0][0];
    expect(report).toContain('"areaUsed":true'.replace(':', report.includes('": ') ? ': ' : ':'));
    expect(report).not.toMatch(/"(rect|left|top|source|area)"/);
    expect(report).not.toMatch(/2560|5120|1440/);
  });

  it('an ordinary start has none of it', async () => {
    render(<BroadcasterScreen />);
    click('Start a stream');
    await tick();
    const s = h.sessions[0];
    expect(s.config.area).toBeUndefined();
    act(() => s.cbs.onSourceStream(stream));
    expect(screen.queryByTestId('area-editor')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change area' })).toBeNull();
    expect(screen.queryByTestId('broadcast-preview')).toBeNull();
    expect(screen.getByText('LIVE')).toBeTruthy();
  });
});
