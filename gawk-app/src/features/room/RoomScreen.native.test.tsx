// @vitest-environment jsdom
//
// iPhone native fullscreen in a room (docs/27 "Rooms"). jsdom has no Element
// Fullscreen API, so a bare render is the iPhone case; the media connection is
// mocked at the seam the tile consumes, as in ViewerScreen.mse.test.tsx,
// because jsdom never runs the worker path that muxes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { rooms, conns, muxAsked, newConn } = vi.hoisted(() => {
  const newConn = () => ({ arm: vi.fn(), disarm: vi.fn(), setSegmentSink: vi.fn(), setSuppressed: vi.fn(), setFrameTap: vi.fn() });
  return {
    rooms: [] as { cbs: { onConnected(): void; onState(s: unknown): void } }[],
    conns: new Map<string, ReturnType<typeof newConn>>(),
    // The mux argument each tile's connection was given.
    muxAsked: [] as unknown[],
    newConn,
  };
});

vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: class {
    cbs: { onConnected(): void; onState(s: unknown): void };
    code = 'AB2CD3';
    constructor(_opts: unknown, cbs: { onConnected(): void; onState(s: unknown): void }) {
      this.cbs = cbs;
      rooms.push(this);
    }
    async start() {
      this.cbs.onConnected();
    }
    stop() {}
    resync() {}
  },
}));

vi.mock('../viewer/useViewerConnection', () => ({
  useViewerConnection: (id: string, _canvas: unknown, _playout: unknown, _interpolation: unknown, mux: unknown) => {
    muxAsked.push(mux);
    let c = conns.get(id);
    if (!c) {
      c = newConn();
      conns.set(id, c);
    }
    const ok = { supported: true, mime: 'video/mp4', reason: 'ok', codec: 'aac' };
    return {
      status: 'watching',
      stats: null,
      codec: 'avc1.42C00D',
      errorKind: null,
      errorFatal: false,
      endReason: 'normal',
      popFull: false,
      telemetrySessionId: null,
      setFrameTap: c.setFrameTap,
      presentation: { probe: ok, audioProbe: ok, arm: c.arm, disarm: c.disarm, setSegmentSink: c.setSegmentSink },
      audio: {
        present: true,
        muted: false,
        volume: 1,
        needsGesture: false,
        setMuted: () => {},
        setVolume: () => {},
        resume: () => {},
        setSuppressed: c.setSuppressed,
      },
    };
  },
}));

// What the merged picture is made of can't run in jsdom.
const { mergers, merging } = vi.hoisted(() => ({
  mergers: [] as {
    ids: string[];
    active: boolean;
    disposed: boolean;
    fail: () => void;
    frames: string[];
  }[],
  merging: { supported: false },
}));
vi.mock('./native/streamMerger', () => ({
  ACTIVE_FPS: 30,
  IDLE_FPS: 5,
  mergeSupported: () => merging.supported,
  StreamMerger: class {
    ids: string[] = [];
    frames: string[] = [];
    active = false;
    disposed = false;
    fail: () => void;
    constructor(_video: unknown, onFail: () => void) {
      this.fail = onFail;
      mergers.push(this);
    }
    setSources(s: { id: string }[]) {
      this.ids = s.map((x) => x.id);
    }
    setFrame(id: string) {
      this.frames.push(id);
    }
    setActive(a: boolean) {
      this.active = a;
    }
    lagMs() {
      return null;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { NARROW_QUERY } from '../../lib/useMediaMatch';
import { ROOM_CAP_CAMERA, ROOM_CLIENT_WEB_VIEWER, ROOM_STATE_FLAG_ATTACH_OK, ROOM_STATE_FLAG_DYNAMIC } from '../../transport/wire';

function state(ids: string[]) {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK,
    caps: 0,
    seq: 3,
    yourId: 7,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: ids.map((broadcastId) => ({ broadcastId, label: broadcastId, live: true, viewerCount: 1 })),
    participants: [{ id: 7, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' }],
  };
}

async function join(ids: string[]) {
  const { container } = render(<RoomScreen code="AB2CD3" />);
  await waitFor(() => expect(rooms).toHaveLength(1));
  act(() => rooms[0].cbs.onState(state(ids)));
  return container;
}

type WebKitVideo = HTMLVideoElement & { webkitEnterFullscreen: () => void; webkitExitFullscreen: () => void };
// The hidden videos, given what an iPhone's element has.
function nativeVideos(container: HTMLElement): WebKitVideo[] {
  return Array.from(container.querySelectorAll<WebKitVideo>('video')).map((v) => {
    Object.defineProperty(v, 'readyState', { configurable: true, get: () => 1 });
    v.play = vi.fn().mockResolvedValue(undefined) as unknown as typeof v.play;
    v.pause = vi.fn();
    v.webkitEnterFullscreen = vi.fn();
    v.webkitExitFullscreen = vi.fn();
    return v;
  });
}
const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  rooms.length = 0;
  conns.clear();
  muxAsked.length = 0;
  mergers.length = 0;
  merging.supported = false;
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('gawk:nickname', 'me');
  useRoomStore.getState().reset();
});
afterEach(cleanup);

describe('RoomScreen native fullscreen (iPhone)', () => {
  it('presents a lone stream natively, and hands the sound over and back', async () => {
    const container = await join(['AAAAAA']);
    const [video] = nativeVideos(container);
    expect(video.muted).toBe(false);
    tap('Fullscreen');
    expect(video.webkitEnterFullscreen).toHaveBeenCalled();
    expect(conns.get('AAAAAA')!.setSuppressed).toHaveBeenLastCalledWith(true);

    act(() => void video.dispatchEvent(new Event('webkitendfullscreen')));
    expect(conns.get('AAAAAA')!.setSuppressed).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();
  });

  it('several streams keep the page fullscreen where they cannot be merged', async () => {
    const container = await join(['AAAAAA', 'BBBBBB']);
    expect(nativeVideos(container)).toHaveLength(0);
    expect(conns.get('AAAAAA')!.arm).not.toHaveBeenCalled();
    tap('Fullscreen');
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();
  });

  it('focus arms the focused stream only, and moves with it', async () => {
    localStorage.setItem('gawk:room-mode', 'focus');
    const container = await join(['AAAAAA', 'BBBBBB']);
    expect(nativeVideos(container)).toHaveLength(1);
    expect(conns.get('AAAAAA')!.arm).toHaveBeenCalled();
    expect(conns.get('BBBBBB')!.arm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Focus BBBBBB' }));
    expect(conns.get('AAAAAA')!.disarm).toHaveBeenCalled();
    expect(conns.get('BBBBBB')!.arm).toHaveBeenCalled();
    const [video] = nativeVideos(container);
    expect(container.querySelectorAll('video')).toHaveLength(1);
    tap('Fullscreen');
    expect(video.webkitEnterFullscreen).toHaveBeenCalled();
    expect(conns.get('BBBBBB')!.setSuppressed).toHaveBeenLastCalledWith(true);
  });

  it('a second stream joining leaves the native player up; its own stream leaving ends it', async () => {
    const container = await join(['AAAAAA']);
    const [video] = nativeVideos(container);
    tap('Fullscreen');
    act(() => rooms[0].cbs.onState(state(['AAAAAA', 'BBBBBB'])));
    expect(container.querySelector('video')).toBe(video);
    expect(video.webkitExitFullscreen).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();

    act(() => rooms[0].cbs.onState(state(['BBBBBB'])));
    expect(video.webkitExitFullscreen).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();
  });

  it("the room's master mute reaches the native player", async () => {
    localStorage.setItem('gawk:room-master-muted', '1');
    const container = await join(['AAAAAA']);
    expect(nativeVideos(container)[0].muted).toBe(true);
  });
});

describe('RoomScreen merged native fullscreen (iPhone, several streams)', () => {
  beforeEach(() => {
    merging.supported = true;
  });
  const lastTap = (id: string) => conns.get(id)!.setFrameTap.mock.lastCall as [number, ((f: unknown) => void) | null];

  it('presents both streams as one, at full rate only while the player is up', async () => {
    const container = await join(['AAAAAA', 'BBBBBB']);
    const [video] = nativeVideos(container);
    expect(container.querySelectorAll('video')).toHaveLength(1);
    expect(video.muted).toBe(true);
    expect(mergers).toHaveLength(1);
    expect(mergers[0].ids).toEqual(['AAAAAA', 'BBBBBB']);
    expect(lastTap('AAAAAA')[0]).toBe(5);
    lastTap('BBBBBB')[1]!({});
    expect(mergers[0].frames).toEqual(['BBBBBB']);

    tap('Fullscreen');
    expect(video.webkitEnterFullscreen).toHaveBeenCalled();
    expect(mergers[0].active).toBe(true);
    expect(lastTap('AAAAAA')[0]).toBe(30);
    // The mixer keeps playing both streams.
    expect(conns.get('AAAAAA')!.setSuppressed).not.toHaveBeenCalledWith(true);

    act(() => void video.dispatchEvent(new Event('webkitendfullscreen')));
    expect(mergers[0].active).toBe(false);
    expect(lastTap('AAAAAA')[0]).toBe(5);
  });

  it('stays up as streams come and go, down to one, and ends with the last', async () => {
    const container = await join(['AAAAAA', 'BBBBBB']);
    const [video] = nativeVideos(container);
    tap('Fullscreen');
    act(() => rooms[0].cbs.onState(state(['AAAAAA', 'BBBBBB', 'CCCCCC'])));
    expect(mergers[0].ids).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
    act(() => rooms[0].cbs.onState(state(['CCCCCC'])));
    expect(mergers[0].ids).toEqual(['CCCCCC']);
    expect(video.webkitExitFullscreen).not.toHaveBeenCalled();
    expect(conns.get('CCCCCC')!.arm).not.toHaveBeenCalled();
    act(() => rooms[0].cbs.onState(state([])));
    expect(video.webkitExitFullscreen).toHaveBeenCalled();
    expect(mergers[0].disposed).toBe(true);
  });

  // Turned upright a call shows one screen at a time, which ends the others'
  // sessions; the player would keep their last frames.
  it('turning the phone in a call keeps every stream feeding the player until it closes', async () => {
    let narrow = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === NARROW_QUERY && narrow;
      },
      addEventListener: (_t: string, f: () => void) => listeners.add(f),
      removeEventListener: (_t: string, f: () => void) => listeners.delete(f),
    }));
    try {
      const { container } = render(<RoomScreen code="AB2CD3" />);
      await waitFor(() => expect(rooms).toHaveLength(1));
      act(() => rooms[0].cbs.onState({ ...state(['AAAAAA', 'BBBBBB']), caps: ROOM_CAP_CAMERA }));
      const video = container.querySelector<WebKitVideo>('[data-testid="merged-video"]')!;
      Object.defineProperty(video, 'readyState', { get: () => 1 });
      video.play = vi.fn().mockResolvedValue(undefined) as unknown as typeof video.play;
      video.pause = vi.fn();
      video.webkitEnterFullscreen = vi.fn();
      const variants = () => screen.getAllByTestId('room-tile').map((t) => t.dataset.variant);
      expect(variants()).toEqual(['grid', 'grid']);
      tap('Fullscreen');
      narrow = true;
      act(() => listeners.forEach((f) => f()));
      expect(variants()).toEqual(['grid', 'grid']);
      expect(mergers[0].disposed).toBe(false);

      act(() => void video.dispatchEvent(new Event('webkitendfullscreen')));
      expect(variants()).toContain('focus');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('focus uses the one stream itself', async () => {
    localStorage.setItem('gawk:room-mode', 'focus');
    await join(['AAAAAA', 'BBBBBB']);
    expect(mergers).toHaveLength(0);
    expect(conns.get('AAAAAA')!.setFrameTap).not.toHaveBeenCalled();
    expect(conns.get('AAAAAA')!.arm).toHaveBeenCalled();
  });

  it('a merge that fails gives fullscreen back to the page', async () => {
    const container = await join(['AAAAAA', 'BBBBBB']);
    act(() => mergers[0].fail());
    expect(container.querySelector('video')).toBeNull();
    expect(lastTap('AAAAAA')).toEqual([0, null]);
    tap('Fullscreen');
    expect(screen.getByRole('button', { name: 'Exit fullscreen' })).toBeTruthy();
  });
});

// Android, iPad and computers have the Element Fullscreen API: the whole room
// goes fullscreen there, and nothing of the iPhone path may start.
describe('RoomScreen fullscreen where the page itself can go fullscreen', () => {
  const root = document.documentElement as { requestFullscreen?: unknown };
  const proto = HTMLElement.prototype as { requestFullscreen?: unknown };
  afterEach(() => {
    delete proto.requestFullscreen;
  });

  it('puts the room root in fullscreen and never touches the native path', async () => {
    const request = vi.fn(function (this: HTMLElement) {
      return Promise.resolve();
    });
    proto.requestFullscreen = request;
    expect(typeof root.requestFullscreen).toBe('function');

    const container = await join(['AAAAAA']);
    expect(muxAsked.length).toBeGreaterThan(0);
    expect(muxAsked.every((m) => m === false)).toBe(true);
    expect(container.querySelector('video')).toBeNull();
    expect(conns.get('AAAAAA')!.arm).not.toHaveBeenCalled();

    tap('Fullscreen');
    expect(request).toHaveBeenCalledTimes(1);
    const target = request.mock.contexts[0] as HTMLElement;
    expect(target.querySelector('[data-testid="room-tile"]')).not.toBeNull();
    expect(conns.get('AAAAAA')!.setSuppressed).not.toHaveBeenCalledWith(true);
  });

  it('merges nothing for several streams either', async () => {
    merging.supported = true;
    proto.requestFullscreen = vi.fn(() => Promise.resolve());
    const container = await join(['AAAAAA', 'BBBBBB']);
    expect(mergers).toHaveLength(0);
    expect(container.querySelector('video')).toBeNull();
    expect(conns.get('AAAAAA')!.setFrameTap).not.toHaveBeenCalled();
  });
});
