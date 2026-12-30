// @vitest-environment jsdom
//
// R99 (docs/102 §5, OB3, OB4): Share from OBS in the room view. A call (the
// call bar) and a room that isn't one (the empty card, the pill, People's
// foot). The same seams as RoomScreen.askCall.test.tsx: the room session,
// every media session, the camera, the publisher and voice are faked; the
// gateway's status endpoint is a stubbed fetch, as in ObsPage.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => {
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onReconnecting: (i: unknown) => void;
    onEnded: (r: number | null) => void;
    onError: (e: unknown) => void;
    onVoiceTicket?: (url: string, ticket: Uint8Array) => void;
    onCameraTicket?: (nonce: Uint8Array, ticket: Uint8Array) => void;
    onCameraViewTicket?: (ttl: number, ticket: Uint8Array) => void;
    onPass?: (pass: Uint8Array) => void;
    onShareHandoff?: (ticket: Uint8Array, claimKey: Uint8Array) => void;
    onRemoved?: () => void;
  }
  class FakeRoomSession {
    opts: unknown;
    cbs: RoomCbs;
    sent: string[] = [];
    constructor(opts: unknown, cbs: RoomCbs) {
      this.opts = opts;
      this.cbs = cbs;
      roomSessions.push(this);
    }
    get code() {
      return 'AB2CD3';
    }
    async start() {
      this.cbs.onConnected();
    }
    stopped = false;
    attached: [string, string, string][] = [];
    detached: string[] = [];
    stop() {
      this.stopped = true;
    }
    attach(id: string, token: string, label: string) {
      this.attached.push([id, token, label]);
    }
    detach(id: string) {
      this.detached.push(id);
    }
    setNickname() {}
    endRoom() {}
    resync() {}
    sendVoiceJoin() {
      this.sent.push('voiceJoin');
      return true;
    }
    sendCameraStart() {
      this.sent.push('cameraStart');
      return true;
    }
    sendCameraAttach() {
      this.sent.push('cameraAttach');
      return true;
    }
    sendCameraStop() {
      this.sent.push('cameraStop');
      return true;
    }
    sendCameraWatch() {
      this.sent.push('cameraWatch');
      return true;
    }
    // R97.
    sendAdmit(id: number) {
      this.sent.push(`admit:${id}`);
      return true;
    }
    sendDecline(id: number) {
      this.sent.push(`decline:${id}`);
      return true;
    }
    sendSetAskToJoin(on: boolean) {
      this.sent.push(`setAsk:${on}`);
      return true;
    }
    sendRemove(id: number) {
      this.sent.push(`remove:${id}`);
      return true;
    }
    sendShareHandoff() {
      this.sent.push('shareHandoff');
      return true;
    }
    sendClaimShare(key: Uint8Array) {
      this.sent.push(`claim:${Array.from(key, (b) => b.toString(16).padStart(2, '0')).join('')}`);
      return true;
    }
  }
  const roomSessions: FakeRoomSession[] = [];

  class FakeViewerSession {
    id: string;
    stopped = false;
    constructor(_url: string, id: string) {
      this.id = id;
      viewerSessions.push(this);
    }
    async start() {}
    async stop() {
      this.stopped = true;
    }
  }
  const viewerSessions: FakeViewerSession[] = [];

  // One face's /subscribe session.
  class FakeFace {
    id: string;
    stopped = false;
    cb: { onEnded: (e: { closeCode: number | null; fatal: boolean }) => void };
    constructor(id: string, cb: FakeFace['cb']) {
      this.id = id;
      this.cb = cb;
      faceSessions.push(this);
    }
    async start() {}
    async stop() {
      this.stopped = true;
      this.cb.onEnded({ closeCode: null, fatal: false });
    }
  }
  const faceSessions: FakeFace[] = [];

  class FakeVoiceSession {
    cb: { onState: (s: { flags: number; session: number; name: string }) => void };
    constructor(_opts: unknown, cb: FakeVoiceSession['cb']) {
      this.cb = cb;
      voiceSessions.push(this);
    }
    async start() {}
    sendFrame() {}
    sendControl() {}
    close() {}
  }
  const voiceSessions: FakeVoiceSession[] = [];

  class FakeCapture {
    async start() {}
    stop() {}
  }

  interface Cam {
    choice: unknown;
    stopped: number;
  }
  const cams: Cam[] = [];
  const camera = { fail: null as null | string, facing: null as null | string, listed: 0 };
  class FakePublisher {
    constructor() {}
    async start() {}
    pushFrame() {}
    close() {}
  }
  // A screen shared from the room: the broadcaster page's session, faked at
  // createBroadcastSession, and the picker at acquireDisplayStream.
  interface ShareCbs {
    onSourceStream: (s: unknown) => void;
    onBroadcastId?: (id: string) => void;
    onResumeToken?: (t: string) => void;
    onEnded: () => void;
  }
  class FakeBroadcast {
    cbs: ShareCbs;
    opts: unknown = null;
    stops: unknown[] = [];
    constructor(cbs: ShareCbs) {
      this.cbs = cbs;
    }
    async start() {}
    async stop(opts?: unknown) {
      this.stops.push(opts ?? {});
    }
    setLadder() {}
    setEncoderSettings() {}
    setDelivery() {}
  }
  const broadcasts: FakeBroadcast[] = [];
  const pickers = { opened: 0 };
  return { broadcasts, FakeBroadcast, pickers, roomSessions, FakeRoomSession, viewerSessions, FakeViewerSession, faceSessions, FakeFace, voiceSessions, FakeVoiceSession, FakeCapture, cams, camera, FakePublisher };
});

vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: h.FakeRoomSession,
}));
vi.mock('../../transport/viewer-session', () => ({ ViewerSession: h.FakeViewerSession, RECONNECT_MAX_ATTEMPTS: 10 }));
vi.mock('./camera/facePipeline', async (importActual) => ({
  ...(await importActual<typeof import('./camera/facePipeline')>()),
  facePipelineFactory: () => (id: string, _ticket: string, cb: ConstructorParameters<typeof h.FakeFace>[1]) => new h.FakeFace(id, cb),
}));
vi.mock('./camera/cameraSupport', () => ({ roomCamerasSupported: () => true, cameraSendSupported: () => true }));
vi.mock('../../media/camera', async (importActual) => {
  const actual = await importActual<typeof import('../../media/camera')>();
  return {
    ...actual,
    listCameras: async () => {
      h.camera.listed++;
      return [
        { deviceId: 'cam-a', label: 'Laptop camera' },
        { deviceId: 'cam-b', label: '' },
      ];
    },
    openCamera: async (choice: unknown) => {
      if (h.camera.fail) throw new actual.CameraCaptureError(h.camera.fail as 'denied', 'no');
      const cam = { choice, stopped: 0 };
      h.cams.push(cam);
      return {
        stream: { id: `s${h.cams.length}` },
        deviceId: 'cam-a',
        facing: h.camera.facing,
        startFrames: async () => {},
        onEnded: () => {},
        stop: () => {
          cam.stopped++;
        },
      };
    },
  };
});
vi.mock('../broadcaster/workerBroadcastSession', () => ({
  createBroadcastSession: async (_c: unknown, _u: unknown, o: unknown, cbs: ConstructorParameters<typeof h.FakeBroadcast>[0]) => {
    const b = new h.FakeBroadcast(cbs);
    b.opts = o;
    h.broadcasts.push(b);
    return b;
  },
}));
vi.mock('../../media/capture', async (importActual) => ({
  ...(await importActual<typeof import('../../media/capture')>()),
  acquireDisplayStream: () => {
    h.pickers.opened++;
    return new Promise(() => {});
  },
}));
vi.mock('../../transport/camera-publisher', () => ({ CameraPublisher: h.FakePublisher }));
vi.mock('./voice/voiceSession', async (importActual) => ({
  ...(await importActual<typeof import('./voice/voiceSession')>()),
  VoiceSession: h.FakeVoiceSession,
}));
vi.mock('./voice/voiceCapture', async (importActual) => ({
  ...(await importActual<typeof import('./voice/voiceCapture')>()),
  VoiceCapture: h.FakeCapture,
  voiceCaptureSupported: () => true,
}));
// The desktop handoff's launch is a spy, as in RoomScreen.test.tsx.
const { launches, chimes } = vi.hoisted(() => ({ launches: [] as string[], chimes: { played: 0 } }));
vi.mock('./ask/knockChime', async (importActual) => ({
  ...(await importActual<typeof import('./ask/knockChime')>()),
  playKnockChime: () => {
    chimes.played++;
  },
}));
vi.mock('../../lib/desktopLink', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/desktopLink')>()),
  launchDesktopLink: (href: string) => launches.push(href),
}));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useCameraStore } from './camera/cameraStore';
import { acceptCurrentTerms } from '../terms/acceptance';
import { useVoiceStore } from './voice/voiceStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_STATE_FLAG_ATTACH_OK,
  type RoomState,
} from '../../transport/wire';
import { VOICE_ROSTER, callState, cameraRoster, faceOf } from './stage/callTestKit';

const { roomSessions, viewerSessions, faceSessions, voiceSessions, cams, broadcasts, pickers } = h;
void [viewerSessions, faceSessions, voiceSessions, cams, faceOf];

const flush = () => act(async () => {});
const tiles = () => screen.queryAllByTestId('room-tile');
const tileOf = (index: number) => tiles().find((t) => t.dataset.broadcastIndex === String(index))!;
const callBar = () => screen.getByTestId('call-bar');
const band = () => screen.getByTestId('call-bar-band');
// "Connected to voice", as the local detection sees it: who is speaking is
// the voice store's, worked out from the frames this browser receives. With
// the microphone (R91: joining the room joined voice listening, so the
// store says listen-only until Unmute; these tests are about a person who
// can talk).
const hears = (speaking: number[], talking = false) =>
  act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: false, ownSession: 14, speaking, talking }));

interface JoinOptions {
  state?: Partial<RoomState>;
  voice?: boolean;
  cameras?: Parameters<typeof cameraRoster>;
  // null stores no layout at all: a device that never chose.
  mode?: 'grid' | 'fit' | 'focus' | null;
}

// `mode` is the layout the test wants. A room without cameras takes it from
// gawk:room-mode; a room with cameras (docs/95 D8) has only all screens
// (drawn as Fit) or one big (Focus), from gawk:call-screens, so 'grid' and
// 'fit' both mean "all screens" there.
async function join({ state, voice = true, cameras = [], mode = 'focus' }: JoinOptions = {}) {
  localStorage.setItem('gawk:nickname', 'Sami');
  if (mode !== null) {
    localStorage.setItem('gawk:room-mode', mode);
    localStorage.setItem('gawk:call-screens', mode === 'focus' ? 'one' : 'all');
  }
  render(<RoomScreen code="AB2CD3" />);
  await waitFor(() => expect(roomSessions).toHaveLength(1));
  const room = roomSessions[0];
  act(() => room.cbs.onState(callState(state)));
  if (voice) act(() => room.cbs.onEvent(VOICE_ROSTER));
  act(() => room.cbs.onEvent(cameraRoster(...cameras)));
  // The faces asked for the room's view ticket; the relay answers.
  await act(async () => room.cbs.onCameraViewTicket!(60_000, new Uint8Array([1])));
  await flush();
  return room;
}


beforeEach(() => {
  roomSessions.length = 0;
  viewerSessions.length = 0;
  faceSessions.length = 0;
  voiceSessions.length = 0;
  cams.length = 0;
  broadcasts.length = 0;
  pickers.opened = 0;
  launches.length = 0;
  chimes.played = 0;
  document.title = 'gawk';
  h.camera.fail = null;
  h.camera.facing = null;
  h.camera.listed = 0;
  localStorage.clear();
  sessionStorage.clear();
  // A camera is a broadcast: its first start asks for the terms (docs/93
  // D26). Accepted here; the gate has its own test.
  acceptCurrentTerms();
  window.location.hash = '';
  useRoomStore.getState().reset();
  useVoiceStore.getState().reset();
  useCameraStore.getState().reset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

import {
  ROOM_COMMAND_ATTACH,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_EVENT_ATTACHMENT_ADDED,
  ROOM_REJECT_NOT_FOUND,
} from '../../transport/wire';
import { parseObsKey, saveObsKey } from '../obs/key';
import { POLL_INTERVAL_MS } from '../obs/useWhipStatus';
import { OBS_ATTACH_RETRY_MS } from './screen/useObsShare';
import { LEAVE_DETACH_TIMEOUT_MS } from './RoomScreen';
import { useTransportStore } from '../../state/transportStore';

void [ROOM_CAP_CAMERA, ROOM_CAP_VOICE, ROOM_STATE_FLAG_ATTACH_OK, ROOM_REJECT_UNAVAILABLE, broadcasts, pickers, tileOf, band, launches, chimes];

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const WHIP = 'https://whip.example';
const TOKEN = '0123456789abcdef0123456789abcdef';
const KEY = parseObsKey(`gawk1_K7Q2XM_${TOKEN}`)!;
const OBS_ATT = { broadcastId: 'K7Q2XM', label: 'Sami', live: true, viewerCount: 0 };
const ARMED = 'gawk:obs-room:ab2cd3';

let statusGets = 0;
let statusBody: () => { status: number; body?: unknown } = () => ({ status: 200, body: { state: 'idle', warnings: [] } });
const opened: string[] = [];

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}
const reads = (state: 'idle' | 'live' | 'ended', extra: Record<string, unknown> = {}) => {
  statusBody = () => ({ status: 200, body: { state, warnings: [], ...extra } });
};
// One poll interval: the next read lands.
const nextPoll = () => act(async () => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
const shareButton = () => within(callBar()).getByTestId('share-button');
const fromObs = () => {
  fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Share from OBS' }));
};
const removed = (room: Room, reason: number) =>
  act(() => room.cbs.onEvent({ seq: 5, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: OBS_ATT, reason }));
const added = (room: Room) => act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ATTACHMENT_ADDED, attachment: OBS_ATT }));
type Room = Awaited<ReturnType<typeof join>>;

beforeEach(() => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
  window.__GAWK_CONFIG__ = { whipGatewayUrl: WHIP, requirePublishSecret: false };
  useTransportStore.getState().setSessionOverride(null);
  statusGets = 0;
  reads('idle');
  opened.length = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).includes('/whip/status')) statusGets++;
    const { status, body } = statusBody();
    return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
  });
  vi.spyOn(window, 'open').mockImplementation((u?: string | URL) => {
    opened.push(String(u));
    return null;
  });
  setVisibility('visible');
});
afterEach(() => {
  delete window.__GAWK_CONFIG__;
});

describe('Share from OBS in a call (OB3)', () => {
  it('is the Share arrow’s third way, naming the key; not offered where the server takes no OBS', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    await join();
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    const item = screen.getByRole('menuitem', { name: 'Share from OBS' });
    expect(item.textContent).toContain('Your OBS key on this server, K7Q2XM');
    cleanup();
    useRoomStore.getState().reset();
    roomSessions.length = 0;
    window.__GAWK_CONFIG__ = { requirePublishSecret: false };
    await join();
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    expect(screen.queryByRole('menuitem', { name: 'Share from OBS' })).toBeNull();
    expect(statusGets).toBe(0);
  });

  it('arms: the button waits for OBS, its popover says what to do, and nothing is attached', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    fromObs();
    await flush();
    expect(sessionStorage.getItem(ARMED)).toBe('1');
    expect(opened).toEqual([]);
    expect(shareButton().textContent).toContain('Waiting for OBS');
    fireEvent.click(shareButton());
    const pop = screen.getByTestId('obs-popover');
    expect(pop.textContent).toContain('Waiting for OBS…');
    expect(pop.textContent).toContain('Your stream becomes your screen in the call');
    expect(within(pop).getByRole('link', { name: /OBS page/ }).getAttribute('href')).toBe('#/broadcast/obs?for=AB2CD3');
    expect(room.attached).toEqual([]);
    expect(statusGets).toBeGreaterThan(0);
  });

  it('attaches the key’s broadcast as you when OBS goes live; Stop sharing is named for OBS', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    await flush();
    reads('live');
    await nextPoll();
    expect(room.attached).toEqual([['K7Q2XM', TOKEN, 'Sami']]);
    added(room);
    await flush();
    const stop = shareButton();
    expect(stop.textContent).toContain('Stop sharing');
    expect(stop.getAttribute('aria-label')).toBe('Sharing from OBS');
  });

  it('retries an Attach the relay refused NotFound (the gateway was a moment ahead), quietly', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    expect(room.attached).toHaveLength(1);
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_ATTACH, reason: ROOM_REJECT_NOT_FOUND, message: '' }),
    );
    await flush();
    expect(screen.queryByText(/Couldn’t add the stream/)).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(OBS_ATTACH_RETRY_MS));
    expect(room.attached).toHaveLength(2);
  });

  it('OBS’s Stop Streaming takes it out and says so; the view stays armed and attaches it on the next go-live', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    reads('ended');
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await flush();
    expect(screen.getByText('OBS stopped streaming. You’re back on screen when it starts again.')).toBeTruthy();
    await nextPoll();
    expect(shareButton().textContent).toContain('Waiting for OBS');
    expect(sessionStorage.getItem(ARMED)).toBe('1');
    reads('live');
    await nextPoll();
    expect(room.attached).toHaveLength(2);
  });

  it('a stop and a start between two polls still puts it back', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await act(async () => vi.advanceTimersByTimeAsync(OBS_ATTACH_RETRY_MS));
    expect(room.attached).toHaveLength(2);
  });

  it('Stop sharing detaches, disarms and says OBS still streams; its removal is quiet', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    await flush();
    fireEvent.click(shareButton());
    expect(room.detached).toEqual(['K7Q2XM']);
    expect(sessionStorage.getItem(ARMED)).toBeNull();
    expect(screen.getByText('Your OBS stream left the call.')).toBeTruthy();
    expect(screen.getByText('OBS is still streaming on K7Q2XM. Stop Streaming in OBS ends it.')).toBeTruthy();
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await flush();
    expect(screen.queryByText(/OBS stopped streaming/)).toBeNull();
    const gets = statusGets;
    await nextPoll();
    expect(statusGets).toBe(gets);
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
  });

  it('without a key: opens the OBS page for this room, and picks the key up when another tab saves it', async () => {
    const room = await join();
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    const item = screen.getByRole('menuitem', { name: 'Share from OBS' });
    expect(item.textContent).toContain('Get a stream key first');
    fireEvent.click(item);
    await flush();
    expect(opened).toEqual(['#/broadcast/obs?for=AB2CD3']);
    fireEvent.click(shareButton());
    expect(screen.getByTestId('obs-popover').textContent).toContain('Get a stream key');
    expect(statusGets).toBe(0);
    reads('live');
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    act(() => window.dispatchEvent(new StorageEvent('storage')));
    await waitFor(() => expect(room.attached).toEqual([['K7Q2XM', TOKEN, 'Sami']]));
  });

  it('a gateway refusal turns the button amber with the OBS page’s own line', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    reads('ended', { lastError: { reason: 'gop_too_long', gopMs: 4000 }, retryAfterMs: 30000 });
    await join();
    hears([]);
    fromObs();
    await waitFor(() => expect(shareButton().textContent).toContain('OBS: check settings'));
    fireEvent.click(shareButton());
    expect(screen.getByTestId('obs-popover').textContent).toContain('OBS sent a keyframe only every 4.0 s.');
  });

  it('Cancel disarms and stops polling', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    await join();
    hears([]);
    fromObs();
    await flush();
    fireEvent.click(shareButton());
    fireEvent.click(within(screen.getByTestId('obs-popover')).getByRole('button', { name: 'Cancel' }));
    expect(sessionStorage.getItem(ARMED)).toBeNull();
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
  });

  it('a reload of an armed tab comes back armed and attaches when OBS is live', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    sessionStorage.setItem(ARMED, '1');
    reads('live');
    const room = await join();
    hears([]);
    await waitFor(() => expect(room.attached).toEqual([['K7Q2XM', TOKEN, 'Sami']]));
  });

  it('keeps polling in a hidden tab: OBS or a game is in front', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    await flush();
    setVisibility('hidden');
    reads('live');
    await nextPoll();
    expect(room.attached).toHaveLength(1);
  });

  it('a removal by a keeper disarms; the room’s own toast says so', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    removed(room, ROOM_DETACH_REASON_CREATOR);
    await flush();
    expect(sessionStorage.getItem(ARMED)).toBeNull();
    expect(screen.getByText('Sami’s stream was removed by the room’s creator')).toBeTruthy();
    await nextPoll();
    expect(room.attached).toHaveLength(1);
  });

  it('Share from this browser ends the OBS share first: one screen per person', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    await flush();
    // Live from OBS, the button is Stop sharing; Cancel from the waiting
    // state is the other way out. Arm again and pick the browser instead.
    fireEvent.click(shareButton());
    expect(room.detached).toEqual(['K7Q2XM']);
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await flush();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share from this browser' }));
    expect(pickers.opened).toBe(1);
    expect(sessionStorage.getItem(ARMED)).toBeNull();
  });

  it('Leave takes the OBS stream out and disarms', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    await flush();
    fireEvent.click(within(callBar()).getByTestId('leave-button'));
    expect(room.detached).toEqual(['K7Q2XM']);
    // The session stays up until the relay confirms the Detach: closing it
    // straight away could drop the command unsent, and OBS would go on
    // playing to the room (review of #991).
    await flush();
    expect(room.stopped).toBe(false);
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await flush();
    expect(room.stopped).toBe(true);
    expect(screen.queryByText(/OBS stopped streaming/)).toBeNull();
    expect(sessionStorage.getItem(ARMED)).toBeNull();
  });

  it('Leave does not wait forever on a relay that never confirms the OBS Detach', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join();
    hears([]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fromObs();
    reads('live');
    await nextPoll();
    added(room);
    await flush();
    fireEvent.click(within(callBar()).getByTestId('leave-button'));
    await act(async () => vi.advanceTimersByTimeAsync(LEAVE_DETACH_TIMEOUT_MS - 100));
    expect(room.stopped).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(room.stopped).toBe(true);
    expect(sessionStorage.getItem(ARMED)).toBeNull();
  });
});

describe('…or from OBS in a room that isn’t a call (OB4)', () => {
  const plain = { caps: 0, attachments: [] };

  it('the empty card offers it; armed, a pill says what to do and the card offers nothing more', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    const room = await join({ state: plain, voice: false });
    const link = screen.getByTestId('obs-start');
    expect(link.textContent).toContain('…or from OBS');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(link);
    await flush();
    const pill = screen.getByTestId('obs-pill');
    expect(pill.textContent).toContain('Waiting for OBS…');
    expect(pill.textContent).toContain('Your stream joins the room the moment it’s live');
    expect(screen.queryByRole('button', { name: 'Start streaming here' })).toBeNull();
    reads('live');
    await nextPoll();
    expect(room.attached).toEqual([['K7Q2XM', TOKEN, 'Sami']]);
    added(room);
    await flush();
    expect(screen.queryByTestId('obs-pill')).toBeNull();
  });

  it('OBS stopping says the stream comes back to the room', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    sessionStorage.setItem(ARMED, '1');
    reads('live');
    const room = await join({ state: plain, voice: false });
    await waitFor(() => expect(room.attached).toHaveLength(1));
    added(room);
    removed(room, ROOM_DETACH_REASON_PUBLISHER);
    await flush();
    expect(screen.getByText('OBS stopped streaming. Your stream is back in the room when it starts again.')).toBeTruthy();
  });

  // Review round 1 on #991: hopping to the broadcaster page or the desktop
  // app from People would leave this room armed for the next visit.
  it('while armed, People’s foot offers no other way to share, only OBS’s pill', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    sessionStorage.setItem(ARMED, '1');
    await join({ state: plain, voice: false });
    fireEvent.click(screen.getByRole('button', { name: /^People and chat/ }));
    expect(screen.queryByRole('button', { name: 'Start streaming here' })).toBeNull();
    expect(screen.queryByText('…or in the desktop app')).toBeNull();
    expect(screen.queryByTestId('panel-obs-start')).toBeNull();
    expect(screen.getByTestId('obs-pill')).toBeTruthy();
  });

  it('not armed, People’s foot offers all three', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    await join({ state: plain, voice: false });
    fireEvent.click(screen.getByRole('button', { name: /^People and chat/ }));
    const panel = screen.getByTestId('panel-obs-start').parentElement!;
    expect(within(panel).getByRole('button', { name: 'Start streaming here' })).toBeTruthy();
    expect(within(panel).getByText('…or in the desktop app')).toBeTruthy();
  });

  it('the pill’s Cancel disarms', async () => {
    saveObsKey(useTransportStore.getState().serverUrl, KEY);
    sessionStorage.setItem(ARMED, '1');
    await join({ state: plain, voice: false });
    fireEvent.click(within(screen.getByTestId('obs-pill')).getByRole('button', { name: 'Cancel' }));
    expect(sessionStorage.getItem(ARMED)).toBeNull();
    expect(screen.queryByTestId('obs-pill')).toBeNull();
  });
});
