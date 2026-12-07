// @vitest-environment jsdom
//
// The room view's telemetry gate (R93 CT3, docs/97 D1, D3, D4, OD2): in a
// call whose diagnostics box was not ticked, neither the call session nor a
// stream tile ever begins a collector, so the page sends no telemetry
// request at all. Ticked, both report, and a room without cameras reports as
// it always has. The room session and the tiles' media sessions are faked
// at their seams, as in RoomScreen.test.tsx; fetch is the one network door
// the collectors use, and it is counted.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

const { roomSessions, FakeRoomSession, viewerSessions, FakeViewerSession } = vi.hoisted(() => {
  interface Hello {
    enabled: boolean;
    reportIntervalMs: number;
    token: string;
    broadcastKey: string;
  }
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onEnded: (r: number | null) => void;
    onTelemetryHello?: (hello: Hello, url: string) => void;
  }
  class FakeRoomSession {
    opts: { target: unknown; nickname: string };
    cbs: RoomCbs;
    constructor(opts: FakeRoomSession['opts'], cbs: RoomCbs) {
      this.opts = opts;
      this.cbs = cbs;
      roomSessions.push(this);
    }
    async start() {
      this.cbs.onConnected();
    }
    stop() {}
    attach() {}
    detach() {}
    setNickname() {}
    endRoom() {}
    resync() {}
    sendVoiceJoin() {
      return true;
    }
    sendCameraStart() {
      return true;
    }
    sendCameraAttach() {
      return true;
    }
    sendCameraStop() {
      return true;
    }
    sendCameraWatch() {
      return true;
    }
  }
  const roomSessions: FakeRoomSession[] = [];

  interface ViewerCbs {
    onConnected: () => void;
    onStats: (s: unknown) => void;
    onEnded: (reason: 'normal' | 'moderated') => void;
    onTelemetryHello?: (hello: Hello) => void;
  }
  class FakeViewerSession {
    id: string;
    cbs: ViewerCbs;
    constructor(_url: string, id: string, _opts: unknown, cbs: ViewerCbs) {
      this.id = id;
      this.cbs = cbs;
      viewerSessions.push(this);
    }
    async start() {}
    async stop() {}
  }
  const viewerSessions: FakeViewerSession[] = [];
  return { roomSessions, FakeRoomSession, viewerSessions, FakeViewerSession };
});

vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: FakeRoomSession,
}));
vi.mock('../../transport/viewer-session', () => ({
  ViewerSession: FakeViewerSession,
  RECONNECT_MAX_ATTEMPTS: 10,
}));
vi.mock('./camera/cameraSupport', () => ({ roomCamerasSupported: () => true, cameraSendSupported: () => true }));
vi.mock('../../media/camera', async (importActual) => ({
  ...(await importActual<typeof import('../../media/camera')>()),
  listCameras: async () => [],
}));

import { RoomScreen } from './RoomScreen';
import { TelemetryCollector, type TelemetryBatch } from '../../lib/telemetry';
import { useRoomStore } from '../../state/roomStore';
import { ROOM_CAP_CAMERA, ROOM_CLIENT_WEB_VIEWER, ROOM_STATE_FLAG_ATTACH_OK, ROOM_STATE_FLAG_DYNAMIC, type RoomState } from '../../transport/wire';
import { cameraRoster } from './stage/callTestKit';

const ROOM_KEY = '010203040506';
const ROOM_HELLO = {
  enabled: true,
  reportIntervalMs: 2000,
  token: '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8',
  broadcastKey: ROOM_KEY,
};
const TILE_HELLO = {
  enabled: true,
  reportIntervalMs: 2000,
  token: '00012345ffeeddccbbaa99887766554433221100a1a2a3a4',
  broadcastKey: '1a2b3c4d5e6f',
};

function state(caps: number): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK,
    caps,
    seq: 3,
    yourId: 7,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [{ broadcastId: 'AAAAAA', label: 'alpha', live: true, viewerCount: 1 }],
    participants: [
      { id: 7, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' },
      { id: 8, kind: ROOM_CLIENT_WEB_VIEWER, flags: 2, nickname: 'alpha-streamer', identity: '' },
    ],
  };
}

const posted: string[] = [];
let begin: ReturnType<typeof vi.spyOn>;

async function join(caps: number) {
  localStorage.setItem('gawk:nickname', 'tuhis');
  const view = render(<RoomScreen code="AB2CD3" />);
  await waitFor(() => expect(roomSessions).toHaveLength(1));
  const room = roomSessions[0];
  act(() => room.cbs.onState(state(caps)));
  if (caps & ROOM_CAP_CAMERA) act(() => room.cbs.onEvent(cameraRoster([], [])));
  await waitFor(() => expect(viewerSessions.length).toBeGreaterThan(0));
  // The relay sends the room session's hello behind the RoomState, in a
  // room with cameras only (D9).
  if (caps & ROOM_CAP_CAMERA) act(() => room.cbs.onTelemetryHello?.(ROOM_HELLO, ''));
  act(() => viewerSessions[0].cbs.onConnected());
  act(() => viewerSessions[0].cbs.onTelemetryHello?.(TILE_HELLO));
  act(() => viewerSessions[0].cbs.onStats({ receivedFps: 30 }));
  return view;
}

async function leave(view: ReturnType<typeof render>) {
  view.unmount();
  await act(async () => {});
}

const batches = () => posted.map((b) => JSON.parse(b) as TelemetryBatch<Record<string, unknown>>);

beforeEach(() => {
  roomSessions.length = 0;
  viewerSessions.length = 0;
  posted.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  useRoomStore.getState().reset();
  begin = vi.spyOn(TelemetryCollector.prototype, 'begin');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the room view telemetry gate (D4)', () => {
  it('a call never answered reports, as the box starts ticked (docs/97 D3)', async () => {
    const view = await join(ROOM_CAP_CAMERA);
    await leave(view);
    expect(begin).toHaveBeenCalledTimes(2);
  });

  // Round 1 finding on #942: a room that turns its cameras on mid-life
  // becomes a call, and a stored untick must stop a tile that already began
  // under the stream rule.
  it('a room that becomes a call closes the gate for a tile already reporting', async () => {
    localStorage.setItem('gawk:call-diagnostics', 'off');
    const view = await join(0);
    expect(begin).toHaveBeenCalledTimes(1);
    act(() => roomSessions[0].cbs.onState(state(ROOM_CAP_CAMERA)));
    act(() => roomSessions[0].cbs.onEvent(cameraRoster([], [])));
    await act(async () => {});
    // The samples taken under the stream rule went out once, as the last batch.
    expect(JSON.parse(posted.at(-1)!).final).toBe(true);
    const sent = posted.length;
    act(() => viewerSessions[0].cbs.onStats({ receivedFps: 30 }));
    await leave(view);
    expect(posted.length).toBe(sent);
  });

  it('a call answered no: the same', async () => {
    localStorage.setItem('gawk:call-diagnostics', 'off');
    const view = await join(ROOM_CAP_CAMERA);
    await leave(view);
    expect(begin).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('a call answered yes: the call session and the tile report, the call session tagged as one', async () => {
    localStorage.setItem('gawk:call-diagnostics', 'on');
    const view = await join(ROOM_CAP_CAMERA);
    await leave(view);
    expect(begin).toHaveBeenCalledTimes(2);
    const call = batches().find((b) => b.token === ROOM_HELLO.token)!;
    expect(call).toMatchObject({ role: 'participant', media: 'call', roomKey: ROOM_KEY, broadcastKey: ROOM_KEY, final: true });
    expect(call.chainId).toMatch(/^[0-9a-f]{12}$/);
    const tile = batches().find((b) => b.token === TILE_HELLO.token)!;
    expect(tile).toMatchObject({ role: 'viewer', roomKey: ROOM_KEY });
    // A stream tile is a stream, in a call or not (D5).
    expect('media' in tile).toBe(false);
    // No names, no participant IDs, no room code (D14).
    const all = posted.join('\n');
    expect(all).not.toContain('tuhis');
    expect(all).not.toContain('alpha-streamer');
    expect(all).not.toContain('AB2CD3');
  });

  it('a room without cameras reports as before, whatever was answered', async () => {
    localStorage.setItem('gawk:call-diagnostics', 'off');
    const view = await join(0);
    await leave(view);
    expect(begin).toHaveBeenCalledTimes(1);
    const tile = batches().find((b) => b.token === TILE_HELLO.token);
    expect(tile).toBeTruthy();
    expect('media' in tile!).toBe(false);
  });
});
