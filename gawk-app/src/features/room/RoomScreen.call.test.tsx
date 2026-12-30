// @vitest-environment jsdom
//
// The call in the room view (R89 CM5, docs/93 §5.5, §5.6): one test per row
// of §5.5's table and per rule under it, the call bar and the face menu, as
// R91 (docs/95 CL6 to CL8) left them: you are the corner circle and never in
// the column, no face is larger for speaking, the stage picks its own
// layout, and the bar has Leave and fades with the chrome. The room session, every stream's and every face's media
// session, the camera, the publisher and the voice session faked at their
// seams. A room without the camera capability must show none of it.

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
    async start() {
      if (h.pickers.refuse !== null) {
        // The worker hands a refusal back as text, without its name.
        const { BroadcastStartError } = await import('../../transport/broadcaster');
        throw new BroadcastStartError('capture', new Error(h.pickers.refuse));
      }
    }
    async stop(opts?: unknown) {
      this.stops.push(opts ?? {});
    }
    setLadder() {}
    setEncoderSettings() {}
    setDelivery() {}
  }
  const broadcasts: FakeBroadcast[] = [];
  const pickers = { opened: 0, refuse: null as string | null };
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
    return h.pickers.refuse === null ? new Promise(() => {}) : Promise.reject(new DOMException(h.pickers.refuse, 'NotAllowedError'));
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
const { launches } = vi.hoisted(() => ({ launches: [] as string[] }));
vi.mock('../../lib/desktopLink', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/desktopLink')>()),
  launchDesktopLink: (href: string) => launches.push(href),
}));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useCameraStore } from './camera/cameraStore';
import { CAMERA_NOTICE } from './camera/cameraCopy';
import { ALL_SCREENS_LABEL, ONE_BIG_LABEL } from './roomCopy';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../terms/acceptance';
import { useVoiceStore } from './voice/voiceStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_EVENT_ATTACHMENT_ADDED,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_VOICE_LISTENING,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../../transport/wire';
import { STREAMS, VOICE_ROSTER, callState, cameraRoster, faceKeys, faceOf, stubMatchMedia } from './stage/callTestKit';
import {
  BAR_MARGIN_PX,
  BUBBLE_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
  LIFTED_CHROME_BOTTOM,
  NARROWEST_PHONE_PX,
  PHONE_BAR_MAX_CONTROLS,
  PHONE_TILE_HEIGHT_PX,
  PHONE_VISIBLE_FACES,
  phoneBarWidthPx,
  tileFaceCss,
} from './stage/stagePeople';
import { NARROW_QUERY } from '../../lib/useMediaMatch';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { roomSessions, viewerSessions, faceSessions, voiceSessions, cams, broadcasts, pickers } = h;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

const liveStreams = () => viewerSessions.filter((s) => !s.stopped).map((s) => s.id).sort();
const liveFaces = () => faceSessions.filter((s) => !s.stopped).map((s) => s.id).sort();
const flush = () => act(async () => {});
const tiles = () => screen.queryAllByTestId('room-tile');
const tileOf = (index: number) => tiles().find((t) => t.dataset.broadcastIndex === String(index))!;
const people = () => screen.getByTestId('stage-people');
const columnKeys = () => faceKeys(screen.queryByTestId('stage-people') ?? document.createElement('div'));
const callBar = () => screen.getByTestId('call-bar');
const band = () => screen.getByTestId('call-bar-band');
// The call's one layout choice (docs/95 D8), offered with two or more
// screens on the stage: all of them (Fit) or one big (Focus).
const screens = (name: typeof ALL_SCREENS_LABEL | typeof ONE_BIG_LABEL) => fireEvent.click(screen.getByRole('radio', { name }));
// The stage's own faces: everyone drawn on it but your corner circle.
const self = () => screen.getByTestId('self-face');
const selfMaybe = () => screen.queryByTestId('self-face');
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

// Right-click a face and return its menu.
function menuOf(key: string) {
  fireEvent.contextMenu(faceOf(key)!, { clientX: 40, clientY: 40 });
  return screen.getByTestId('face-menu');
}

beforeEach(() => {
  roomSessions.length = 0;
  viewerSessions.length = 0;
  faceSessions.length = 0;
  voiceSessions.length = 0;
  cams.length = 0;
  broadcasts.length = 0;
  pickers.opened = 0;
  pickers.refuse = null;
  launches.length = 0;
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

describe('§5.5 row 1: no stream', () => {
  const NO_STREAMS = { attachments: [] };

  it('people fill the stage as tiles: everyone in voice and everyone with a camera on, nobody else', async () => {
    await join({ state: NO_STREAMS, cameras: [[1, 2, 5], []] });
    expect(people().dataset.shape).toBe('tiles');
    // docs/95 D9: everyone but you. You are the corner circle.
    expect(columnKeys()).toEqual(['p1', 'p2', 'p3', 'p5', 'm20']);
    expect(within(people()).getAllByTestId('face').every((f) => f.dataset.kind === 'tile')).toBe(true);
    expect(faceKeys(self())).toEqual(['p4']);
    // Otso is only watching: the People panel has him, the stage does not.
    expect(faceOf('p6')).toBeNull();
    expect(tiles()).toHaveLength(0);
  });

  it('a face is live video with a camera and an initial without; you and a native Mumble user are marked', async () => {
    await join({ state: NO_STREAMS, cameras: [[1, 2, 5], []] });
    expect(faceOf('p1')!.dataset.video).toBe('true');
    expect(within(faceOf('p1')!).getByTestId('face-video')).toBeTruthy();
    expect(faceOf('p3')!.dataset.video).toBe('false');
    expect(faceOf('p3')!.textContent).toContain('J');
    expect(faceOf('p4')!.textContent).toContain('You');
    expect(faceOf('m20')!.dataset.video).toBe('false');
    expect(faceOf('m20')!.textContent).toContain('Mumble');
    expect(liveFaces()).toEqual(['CAM001', 'CAM002', 'CAM005']);
  });

  // docs/95 OD8: was "the layout segment is dimmed". A room with cameras has
  // no layout segment at all.
  it('there is no layout segment, and the empty-room card is not over the people', async () => {
    await join({ state: NO_STREAMS, cameras: [[1], []] });
    expect(screen.queryByRole('radiogroup', { name: 'Layout' })).toBeNull();
    expect(screen.queryByTestId('call-screens')).toBeNull();
    expect(screen.queryByText('Nobody is streaming yet')).toBeNull();
  });

  it('with nobody on the stage either, a card points at the call bar', async () => {
    await join({ state: NO_STREAMS, voice: false, cameras: [[], []] });
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(screen.getByText('Nobody is sharing yet')).toBeTruthy();
  });
});

describe('§5.5 row 2: streams, Focus', () => {
  // docs/95 OD19: was "its owner with a screen icon" in the column. The big
  // screen carries its sharer's face, in the top right of its picture.
  it('the left column floats over the focused stream: everyone not streaming; the big screen carries its sharer’s face', async () => {
    await join();
    expect(people().dataset.shape).toBe('bubbles');
    expect(columnKeys()).toEqual(['p1', 'm20']);
    expect(within(people()).getAllByTestId('face').filter((f) => f.dataset.kind === 'bubble')).toHaveLength(2);
    expect(screen.queryByLabelText('Streaming')).toBeNull();
    expect(faceKeys(tileOf(1))).toEqual(['p2']);
    const big = faceOf('p2')!.parentElement!;
    expect([big.dataset.x, big.dataset.y, big.dataset.movable]).toEqual(['1', '0', 'true']);
    expect(big.style.getPropertyValue('--face')).toBe(tileFaceCss());
    // Beside the thumbnails, which hold the stage's top right corner.
    expect(tileOf(1).closest('[data-thumbs]')!.getAttribute('data-thumbs')).toBe('right');
    // The focused stream keeps the whole window: no gutter in Focus.
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    expect(tileOf(1).dataset.variant).toBe('focus');
  });

  // The face on a thumbnail has a menu too, and a keyboard user reaches it
  // the way they reach a face on a Grid tile: a button of its own, which
  // neither a press nor Enter passes on to the thumbnail's focus.
  it('a face on a thumbnail is a menu button of its own, reachable by keyboard, that does not focus the stream', async () => {
    await join();
    const face = within(tileOf(3)).getByRole('button', { name: 'Elli' });
    expect(face.getAttribute('aria-haspopup')).toBe('menu');
    face.focus();
    expect(document.activeElement).toBe(face);
    fireEvent.keyDown(face, { key: 'Enter' });
    expect(tileOf(3).dataset.variant).toBe('small');
    fireEvent.click(face);
    expect(screen.getByTestId('face-menu')).toBeTruthy();
    expect(tileOf(3).dataset.variant).toBe('small');
  });

  it('the other streams are thumbnails, each a button that focuses it, with its streamer’s face on it', async () => {
    await join();
    const thumbs = tiles().filter((t) => t.dataset.variant === 'small');
    expect(thumbs.map((t) => t.getAttribute('aria-label'))).toEqual(['Focus Joonas', 'Focus Elli']);
    expect(thumbs.every((t) => t.getAttribute('role') === 'button')).toBe(true);
    // Elli has a camera: her face rides her thumbnail. Joonas has none.
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(faceOf('p5')!.dataset.kind).toBe('corner');
    expect(faceKeys(tileOf(2))).toEqual([]);
    fireEvent.click(tileOf(3));
    expect(tileOf(3).dataset.variant).toBe('focus');
    // Elli's stream is the big one now: her face rides it, at a tile face's
    // size, and Mika's rides his thumbnail.
    expect(columnKeys()).toEqual(['p1', 'm20']);
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(faceOf('p5')!.parentElement!.style.getPropertyValue('--face')).toBe(tileFaceCss());
    expect(faceKeys(tileOf(1))).toEqual(['p2']);
    expect(faceOf('p2')!.parentElement!.dataset.movable).toBeUndefined();
  });

  it('the sizes are the ones the design names: 84 px bubbles, 216×122 thumbnails', async () => {
    await join();
    expect(people().style.getPropertyValue('--bubble')).toBe('84px');
    // docs/95 D9: there is no speaker's size any more.
    expect(people().style.getPropertyValue('--speaker-bubble')).toBe('');
    const root = people().parentElement!;
    expect(root.style.getPropertyValue('--strip-w')).toBe('216px');
    expect(root.style.getPropertyValue('--strip-h')).toBe('122px');
  });

  // docs/95 OD6, D9 (revising docs/93 D16, D27): was "the speaker's bubble
  // is enlarged, and only the speaker's".
  it('nobody is drawn larger for speaking: the speaker gets the outline, and no face changes size or place', async () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 800);
    await join();
    hears([]);
    const boxes = () => ['p1', 'p2', 'm20'].map((k) => faceOf(k)!.parentElement!.style.cssText);
    const quiet = boxes();
    // Every place of the column is one size.
    expect(new Set(['p1', 'm20'].map((k) => faceOf(k)!.parentElement!.style.height))).toEqual(new Set(['84px']));
    hears([11]);
    expect(faceOf('p1')!.dataset.speaking).toBe('true');
    expect(faceOf('p2')!.dataset.speaking).toBe('false');
    expect(boxes()).toEqual(quiet);
    expect(screen.getAllByTestId('face').some((f) => f.dataset.large !== undefined)).toBe(false);
    // Your own speaking is the local "talking": the outline on your circle.
    hears([], true);
    expect(faceOf('p4', self())!.dataset.speaking).toBe('true');
    expect(faceOf('p1')!.dataset.speaking).toBe('false');
    expect(boxes()).toEqual(quiet);
    expect(self().style.getPropertyValue('--bubble')).toBe('84px');
  });
});

// R91 CL13 as revised 2026-12-06 (docs/95 OD17, D8, §5.5): with several
// screens all shown, Fit has the whole stage and the people who are not
// sharing are circles where the screens leave room.
describe('several screens: Fit over the whole stage, the faces as circles beside them (CL13)', () => {
  const px = (v: string) => parseFloat(v);
  const boxOf = (el: HTMLElement) => ({ x: px(el.style.left), y: px(el.style.top), w: px(el.style.width), h: px(el.style.height) });
  const screensBoxes = () => tiles().map(boxOf);
  const circles = () => within(people()).getAllByTestId('face-drag');
  const hit = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const at1280 = () => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
  };

  const TWO = { attachments: STREAMS.slice(0, 2) };

  it('1280×800: the screens are what Fit makes of the whole stage, and the circles stand in the band beside them', async () => {
    at1280();
    await join({ mode: 'fit', state: TWO });
    const boxes = screensBoxes();
    expect(boxes).toHaveLength(2);
    // The whole height: nothing is reserved under or beside the screens.
    expect(Math.min(...boxes.map((b) => b.y))).toBeCloseTo(0, 3);
    expect(Math.max(...boxes.map((b) => b.y + b.h))).toBeCloseTo(800, 3);
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    // Aino, Elli (her screen is not in this room) and Vera: circles, as
    // beside one big screen.
    expect(people().dataset.shape).toBe('bubbles');
    expect(people().dataset.free).toBe('true');
    expect(columnKeys()).toEqual(['p1', 'p5', 'm20']);
    expect(within(people()).getAllByTestId('face').every((f) => f.dataset.kind === 'bubble')).toBe(true);
    const left = Math.min(...boxes.map((b) => b.x));
    expect(left).toBeGreaterThan(BUBBLE_PX + 24);
    for (const c of circles().map(boxOf)) {
      expect(c.w).toBe(BUBBLE_PX);
      expect(c.x).toBeCloseTo((left - BUBBLE_PX) / 2, 3);
      expect(boxes.some((b) => hit(b, c))).toBe(false);
    }
  });

  it('your circle stays in the corner and is not among them', async () => {
    at1280();
    await join({ mode: 'fit' });
    expect(faceKeys(self())).toEqual(['p4']);
    expect(columnKeys()).not.toContain('p4');
  });

  it('nothing moves when someone speaks or when the controls fade', async () => {
    at1280();
    await join({ mode: 'fit' });
    const all = () => JSON.stringify([screensBoxes(), circles().map(boxOf), self().style.cssText]);
    const before = all();
    hears([11, 13]);
    expect(faceOf('p1')!.dataset.speaking).toBe('true');
    expect(all()).toBe(before);
    vi.useFakeTimers();
    fireEvent.pointerMove(window);
    act(() => vi.advanceTimersByTime(3100));
    expect(screen.getByTestId('room-footer').className).toMatch(/footerHidden/);
    expect(all()).toBe(before);
    // The faces do not fade with them.
    expect(people().dataset.chrome).toBeUndefined();
  });

  it('a circle is dragged and remembered as beside one big screen, and "Back to the column" returns it', async () => {
    at1280();
    await join({ mode: 'fit' });
    const home = boxOf(faceOf('p1')!.parentElement!);
    fireEvent.pointerDown(faceOf('p1')!.parentElement!, { button: 0, pointerId: 1, clientX: home.x + 10, clientY: home.y + 10 });
    fireEvent.pointerMove(faceOf('p1')!.parentElement!, { pointerId: 1, clientX: 700, clientY: 400 });
    fireEvent.pointerUp(faceOf('p1')!.parentElement!, { pointerId: 1, clientX: 700, clientY: 400 });
    expect(localStorage.getItem('gawk:room-face-spots')).not.toBeNull();
    expect(boxOf(faceOf('p1')!.parentElement!).x).not.toBeCloseTo(home.x, 0);
    fireEvent.click(within(menuOf('p1')).getByRole('menuitem', { name: 'Back to the column' }));
    expect(localStorage.getItem('gawk:room-face-spots')).toBeNull();
  });

  it('everyone on the stage is sharing: the screens edge to edge, each with its sharer’s face, and no other circle', async () => {
    at1280();
    // Nobody in voice; only the sharers have cameras.
    await join({ mode: 'fit', state: TWO, voice: false, cameras: [[2]] });
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(faceKeys(tileOf(1))).toEqual(['p2']);
    const boxes = screensBoxes();
    expect(Math.min(...boxes.map((b) => b.y))).toBeCloseTo(0, 3);
    expect(Math.max(...boxes.map((b) => b.y + b.h))).toBeCloseTo(800, 3);
    expect(faceKeys(self())).toEqual(['p4']);
  });

  it('the circles stay circles when one screen is made big, and when all are shown again', async () => {
    await join({ mode: 'fit' });
    fireEvent.click(tileOf(2));
    expect(people().dataset.shape).toBe('bubbles');
    expect(faceOf('p1')!.dataset.kind).toBe('bubble');
    expect(tileOf(2).style.top).toBe('');
    screens(ALL_SCREENS_LABEL);
    expect(people().dataset.shape).toBe('bubbles');
    expect(faceOf('p1')!.dataset.kind).toBe('bubble');
    expect(tileOf(2).style.top).not.toBe('');
  });
});

describe('§5.5 row 3: streams, Grid and Fit', () => {
  // docs/95 D8: a room with cameras has one "all screens" layout, drawn as
  // Fit. Grid is not reachable there.
  {
    // R91 CL13 (docs/95 OD17): was "everyone else is in a gutter that
    // covers no stream".
    it('all screens: each streamer’s face sits on their own tile, and everyone else is a circle beside the screens', async () => {
      await join({ mode: 'fit' });
      expect(people().dataset.shape).toBe('bubbles');
      expect(within(people()).getAllByTestId('face').every((f) => f.dataset.kind === 'bubble')).toBe(true);
      expect(screen.getByTestId('room-footer').parentElement!.dataset.mode).toBe('fit');
      expect(columnKeys()).toEqual(['p1', 'm20']);
      expect(faceKeys(tileOf(1))).toEqual(['p2']);
      expect(faceKeys(tileOf(3))).toEqual(['p5']);
      expect(faceOf('p2')!.dataset.kind).toBe('corner');
      // D27: it grows with the tile, from 72 px to at most 144 px, and starts
      // in the top right (docs/95 OD19; it was the bottom left).
      const spot = faceOf('p2')!.parentElement!;
      expect(spot.style.getPropertyValue('--face')).toBe(tileFaceCss());
      expect(tileFaceCss()).toBe('clamp(72px, 20cqmin, 144px)');
      expect([spot.dataset.x, spot.dataset.y, spot.dataset.home]).toEqual(['1', '0', 'true']);
      // The stage keeps the whole window: no gutter is taken off it.
      expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    });
  }

  it('there are no circles beside the screens when nobody on the stage is not streaming', async () => {
    // Nobody in voice; only the streamers have cameras. Otso is watching.
    await join({ mode: 'grid', voice: false, cameras: [[2, 5]] });
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    expect(screen.queryByTestId('stage-people')).toBeNull();
    // The streamers on their tiles, and your own circle.
    expect(faceKeys()).toEqual(['p2', 'p5', 'p4']);
    expect(faceKeys(self())).toEqual(['p4']);
  });

  it('nobody grows when they speak, and a speaking streamer’s tile is outlined', async () => {
    await join({ mode: 'grid' });
    hears([11, 13]);
    expect(faceOf('p1')!.dataset.speaking).toBe('true');
    expect(screen.getAllByTestId('face').some((f) => f.dataset.large === 'true')).toBe(false);
    // Joonas streams with no camera: his tile carries the outline.
    expect(tileOf(2).dataset.speaking).toBe('true');
    expect(tileOf(1).dataset.speaking).toBeUndefined();
  });

  it('docked (OD4): one switch moves every streamer’s face to the others’ circles with a screen icon, remembered per device', async () => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 800);
    await join({ mode: 'grid' });
    fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Move faces to the side' }));
    expect(screen.queryAllByTestId('tile-face')).toHaveLength(0);
    expect(columnKeys()).toEqual(['p1', 'p2', 'p5', 'm20']);
    expect(within(faceOf('p2')!).getByLabelText('Streaming')).toBeTruthy();
    expect(within(faceOf('p5')!).getByLabelText('Streaming')).toBeTruthy();
    expect(localStorage.getItem('gawk:room-faces-docked')).toBe('1');
    // Once docked, the same place offers the way back.
    fireEvent.click(within(menuOf('p5')).getByRole('menuitem', { name: 'Put faces on streams' }));
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(localStorage.getItem('gawk:room-faces-docked')).toBeNull();
  });

  it('docking is not offered in Focus, and does not touch it', async () => {
    localStorage.setItem('gawk:room-faces-docked', '1');
    await join();
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    const menu = menuOf('p1');
    expect(within(menu).queryByRole('menuitem', { name: /faces/ })).toBeNull();
  });
});

describe('§5.5 rules', () => {
  it('All screens ⇄ One big moves only streams: the left column stays, and nothing re-dials', async () => {
    await join({ mode: 'grid' });
    const aino = faceOf('p1')!;
    const list = aino.parentElement!;
    const streams = [...viewerSessions];
    const ainoSession = faceSessions.find((s) => s.id === 'CAM001')!;
    screens(ONE_BIG_LABEL);
    expect(faceOf('p1')).toBe(aino);
    expect(aino.parentElement).toBe(list);
    expect(people().dataset.shape).toBe('bubbles');
    screens(ALL_SCREENS_LABEL);
    expect(faceOf('p1')).toBe(aino);
    await flush();
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
    expect(ainoSession.stopped).toBe(false);
  });

  it('a streamer’s face travels with their stream', async () => {
    await join({ mode: 'grid' });
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    screens(ONE_BIG_LABEL);
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(tileOf(3).dataset.variant).toBe('small');
  });

  describe('tiles become bubbles when the first stream arrives, and back when the last leaves', () => {
    const added = { seq: 4, kind: ROOM_EVENT_ATTACHMENT_ADDED, attachment: STREAMS[0] };
    const removed = { seq: 5, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: STREAMS[0], reason: ROOM_DETACH_REASON_PUBLISHER };

    it('the same people, moved: it is the one animated moment', async () => {
      const animate = vi.fn();
      vi.stubGlobal('matchMedia', stubMatchMedia([]));
      Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
      try {
        const room = await join({ state: { attachments: [] }, cameras: [[1], []] });
        const aino = faceOf('p1')!;
        const session = faceSessions.find((s) => s.id === 'CAM001')!;
        expect(animate).not.toHaveBeenCalled();
        act(() => room.cbs.onEvent(added));
        expect(people().dataset.shape).toBe('bubbles');
        expect(faceOf('p1')).toBe(aino);
        expect(aino.dataset.kind).toBe('bubble');
        expect(animate).toHaveBeenCalled();
        // Nothing else animates: not a speaker (and with one screen the
        // stage has no layout to switch, docs/95 D8).
        animate.mockClear();
        hears([11]);
        expect(animate).not.toHaveBeenCalled();
        act(() => room.cbs.onEvent(removed));
        expect(people().dataset.shape).toBe('tiles');
        expect(faceOf('p1')).toBe(aino);
        expect(animate).toHaveBeenCalled();
        // The face kept its media session through both changes.
        expect(session.stopped).toBe(false);
        expect(faceSessions.filter((s) => s.id === 'CAM001')).toHaveLength(1);
      } finally {
        delete (Element.prototype as { animate?: unknown }).animate;
      }
    });

    it('under prefers-reduced-motion it is instant', async () => {
      const animate = vi.fn();
      vi.stubGlobal('matchMedia', stubMatchMedia([REDUCED_MOTION]));
      Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate });
      try {
        const room = await join({ state: { attachments: [] }, cameras: [[1], []] });
        act(() => room.cbs.onEvent(added));
        expect(people().dataset.shape).toBe('bubbles');
        act(() => room.cbs.onEvent(removed));
        expect(people().dataset.shape).toBe('tiles');
        expect(animate).not.toHaveBeenCalled();
      } finally {
        delete (Element.prototype as { animate?: unknown }).animate;
      }
    });
  });

  describe('overflow', () => {
    // R91 CL13 (docs/95 OD17): three stacked screens leave a band on either
    // side, and the column in it has the height between the header and the
    // lifted bar: room for two circles here, one person and "+N".
    const slim = () => {
      vi.stubGlobal('innerWidth', 500);
      vi.stubGlobal('innerHeight', COLUMN_TOP_PX + LIFTED_CHROME_BOTTOM.rem * 16 + LIFTED_CHROME_BOTTOM.px + 2 * BUBBLE_PX + COLUMN_GAP_PX + 12);
    };
    // Otso joins voice too, so three people are beside the screens: Aino, Otso
    // and Vera. You are not one of them, and "+N" never counts you (docs/95
    // D9).
    const withOtso = (room: Awaited<ReturnType<typeof join>>) =>
      act(() =>
        room.cbs.onEvent({
          ...VOICE_ROSTER,
          seq: 4,
          voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 16, kind: VOICE_ROSTER.voiceRoster[0].kind, participantId: 6, flags: 0, name: 'Otso [web]' }],
        }),
      );

    it('the column shows who fits its band; the rest collapse into "+N", which opens the People panel', async () => {
      slim();
      withOtso(await join({ mode: 'grid' }));
      expect(columnKeys()).toEqual(['p1']);
      const more = screen.getByTestId('face-more');
      expect(more.textContent).toBe('+2');
      expect(more.getAttribute('aria-label')).toBe('2 more people: open People');
      expect(more.dataset.kind).toBe('bubble');
      expect(screen.queryByTestId('room-panel-wrap')).toBeNull();
      fireEvent.click(more);
      expect(screen.getByTestId('room-panel-wrap')).toBeTruthy();
    });

    it('a speaker is promoted into the visible set', async () => {
      slim();
      withOtso(await join({ mode: 'grid' }));
      hears([20]);
      expect(columnKeys()).toEqual(['m20']);
      expect(screen.getByTestId('face-more').textContent).toBe('+2');
      // A face that left the screen closed its session (D20).
      await flush();
      expect(liveFaces()).not.toContain('CAM001');
    });

    it('everyone shows when the stage is tall enough', async () => {
      vi.stubGlobal('innerHeight', 2000);
      withOtso(await join({ mode: 'grid' }));
      expect(columnKeys()).toEqual(['p1', 'p6', 'm20']);
      expect(screen.queryByTestId('face-more')).toBeNull();
    });
  });

  describe('idle', () => {
    const idle = () => act(() => vi.advanceTimersByTime(3100));

    // D30: faces never fade. The thumbnails do, with the rest of the chrome.
    it('faces stay when the chrome fades: the column, a dragged face and a face on a tile; thumbnails fade', async () => {
      await join();
      hears([11]);
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      expect(screen.getByTestId('room-footer').className).toMatch(/footerHidden/);
      expect(people().dataset.chrome).toBeUndefined();
      expect(screen.getAllByTestId('face').every((f) => f.dataset.keep === undefined)).toBe(true);
      // The thumbnails' fade is keyed on the stage.
      expect(tileOf(2).parentElement!.dataset.chrome).toBe('hidden');
      fireEvent.pointerMove(window);
      expect(tileOf(2).parentElement!.dataset.chrome).toBeUndefined();
    });

    it('beside the screens a face on its tile stays when the tile’s label and controls fade', async () => {
      await join({ mode: 'grid' });
      // Talking, not listening: the listening line holds the chrome (below).
      hears([]);
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      const area = screen.getAllByTestId('tile-face')[0];
      expect(area.className).not.toMatch(/chromeHidden/);
      // …while the tile's own label does.
      expect(tileOf(1).querySelector('[class*="tileHead"]')!.className).toMatch(/chromeHidden/);
    });

    // docs/93 §5.5: the idle rule is about what floats over a stream. The
    // circles beside several screens stay too.
    it('beside several screens the faces stay when the chrome fades', async () => {
      await join({ mode: 'grid' });
      hears([11]);
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      expect(screen.getByTestId('room-footer').className).toMatch(/footerHidden/);
      expect(people().dataset.chrome).toBeUndefined();
      // Nobody is the enlarged speaker there, so nobody needs keeping either.
      expect(screen.getAllByTestId('face').some((f) => f.dataset.keep === 'true')).toBe(false);
    });

    // docs/95 OD7, D10 (revising docs/93 D17): was "the call bar does not
    // fade".
    it('the call bar fades with the chrome, and your own circle stays with its microphone mark', async () => {
      await join();
      hears([]);
      act(() => useVoiceStore.getState().set({ selfMuted: true }));
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      expect(band().className).not.toMatch(/barHidden/);
      idle();
      expect(screen.getByTestId('room-footer').className).toMatch(/footerHidden/);
      expect(band().className).toMatch(/barHidden/);
      // What says the microphone is off now: your circle, which did not fade.
      expect(self().className).not.toMatch(/Hidden/);
      expect(within(self()).getByLabelText('Muted')).toBeTruthy();
      fireEvent.pointerMove(window);
      expect(band().className).not.toMatch(/barHidden/);
      // A key reveals it too: keyboard focus never lands in a hidden bar.
      idle();
      expect(band().className).toMatch(/barHidden/);
      fireEvent.keyDown(window, { key: 'Tab' });
      expect(band().className).not.toMatch(/barHidden/);
    });

    it('with no screen on the stage the bar never fades', async () => {
      await join({ state: { attachments: [] }, cameras: [[1], []] });
      hears([]);
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      idle();
      expect(band().className).not.toMatch(/barHidden/);
      expect(screen.getByTestId('room-footer').className).not.toMatch(/footerHidden/);
    });

    it('what is open from the bar keeps the chrome up: a popover, and a note above it', async () => {
      await join();
      hears([]);
      fireEvent.click(within(callBar()).getByRole('button', { name: 'Microphone settings' }));
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      expect(band().className).not.toMatch(/barHidden/);
      expect(screen.getByTestId('room-footer').className).not.toMatch(/footerHidden/);
      // Closed, the chrome goes; a camera failure's line above the bar holds
      // it again for as long as it shows.
      fireEvent.keyDown(document, { key: 'Escape' });
      idle();
      expect(band().className).toMatch(/barHidden/);
      act(() => useCameraStore.getState().set({ state: 'failed', reason: 'limit' }));
      expect(band().className).not.toMatch(/barHidden/);
      idle();
      expect(band().className).not.toMatch(/barHidden/);
    });

    it('the listening line above the bar keeps the chrome up until it goes', async () => {
      await join();
      act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: true, ownSession: 14 }));
      expect(within(screen.getByTestId('call-bar-above')).getByText(/You’re listening/)).toBeTruthy();
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      expect(band().className).not.toMatch(/barHidden/);
      hears([]);
      idle();
      expect(band().className).toMatch(/barHidden/);
    });
  });

  describe('dragging', () => {
    const root = () => people().parentElement!;

    // CM10 (D28). jsdom has no layout: the stage measures as the window
    // (1400×800 here, wide enough for the bar to stay in the footer beside
    // the screens switch), a face's own box as 0×0 at the origin, so a drag that
    // ends at (x, y) lets the face's centre go at (x, y). Focus's bubble at
    // 800 px is the design's 84 px, and since docs/95 D9 a placed face's box
    // is that bubble (it was the speaker's 136 px) and its name chip, 96 px
    // tall; the area is the stage less 24 px at the sides, 72 px above and
    // 96 px below.
    const dragTo = (el: HTMLElement, x: number, y: number) => {
      fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(el, { pointerId: 1, clientX: x / 2, clientY: y / 2 });
      fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: y });
      fireEvent.pointerUp(el, { pointerId: 1, clientX: x, clientY: y });
    };
    const boxOf = (key: string) => {
      const w = faceOf(key)!.parentElement!;
      return { x: parseFloat(w.style.left), y: parseFloat(w.style.top), w: parseFloat(w.style.width), h: parseFloat(w.style.height) };
    };
    const storedSpots = () => JSON.parse(localStorage.getItem('gawk:room-face-spots') ?? '[]');
    const focusStage = async () => {
      vi.stubGlobal('innerWidth', 1400);
      vi.stubGlobal('innerHeight', 800);
      await join();
    };

    it('in Focus any face can be dragged anywhere on the stage, out of the column, remembered per room on this device', async () => {
      await focusStage();
      const column = boxOf('p1');
      expect(column.x).toBe(24);
      dragTo(faceOf('p1')!.parentElement!, 700, 400);
      // Its box's top left is (700 − 42, 400 − 42), inside the area.
      expect(boxOf('p1')).toEqual({ x: 658, y: 358, w: 84, h: 84 });
      expect(storedSpots()).toEqual([{ code: 'ab2cd3', spots: [{ name: 'Aino', x: 0.5, y: 286 / 536 }] }]);
      // The column closes up without it.
      expect(boxOf('m20').x).toBe(24);
      // It is still a face with a menu, now with the way back.
      expect(within(menuOf('p1')).getByRole('menuitem', { name: 'Back to the column' })).toBeTruthy();
    });

    it('a face let go near an edge snaps onto it, and never onto the thumbnails', async () => {
      await focusStage();
      // Let go just short of the top-right corner: snapped there…
      dragTo(faceOf('p1')!.parentElement!, 1370, 90);
      expect(storedSpots()[0].spots[0]).toMatchObject({ x: 1, y: 0 });
      // …but the thumbnails hold that corner (216 px wide from 1400 − 16), and
      // the big screen's own sharer's face stands beside them (docs/95 OD19):
      // the face takes the nearest place free of both.
      const box = boxOf('p1');
      const thumbsLeft = 1400 - 16 - 216;
      expect(box.x + box.w <= thumbsLeft - 8 || box.y >= 72 + 2 * 122 + 8 + 8).toBe(true);
      // Mika's face: 144 px (a fifth of the stage's shorter side, capped),
      // 12 px left of the thumbnails, 10 px under the header's band.
      const sharer = { x: thumbsLeft - 12 - 144, y: 82, w: 144, h: 144 };
      const apart = box.x + box.w + 8 <= sharer.x || sharer.x + sharer.w + 8 <= box.x || box.y + box.h + 12 + 8 <= sharer.y || sharer.y + sharer.h + 8 <= box.y;
      expect(apart).toBe(true);
    });

    // docs/95 D9: your own circle holds the bottom-right corner, and no
    // dragged face is placed on it.
    it('a face let go in the bottom-right corner never lands on your own circle', async () => {
      await focusStage();
      dragTo(faceOf('p1')!.parentElement!, 1390, 790);
      expect(storedSpots()[0].spots[0]).toMatchObject({ x: 1, y: 1 });
      const a = boxOf('p1');
      // Your circle: 84 px, 16 px off the right edge, its box 96 + 12 px off
      // the bottom, its chip 12 px below it.
      const you = { x: 1400 - 16 - 84, y: 800 - 108 - 84, w: 84, h: 96 };
      const apart = a.x >= you.x + you.w + 8 || you.x >= a.x + a.w + 8 || a.y >= you.y + you.h + 8 || you.y >= a.y + a.h + 12 + 8;
      expect(apart).toBe(true);
      // It is not draggable itself.
      expect(self().querySelector('[data-testid="face-drag"]')).toBeNull();
    });

    it('faces never pile up: a face let go on another takes the nearest free place', async () => {
      await focusStage();
      dragTo(faceOf('p1')!.parentElement!, 700, 400);
      dragTo(faceOf('m20')!.parentElement!, 710, 410);
      const a = boxOf('p1');
      const b = boxOf('m20');
      // The first stays where it was put; the chip hangs 12 px below each.
      expect(a).toMatchObject({ x: 658, y: 358 });
      const apart = b.x >= a.x + a.w + 8 || a.x >= b.x + b.w + 8 || b.y >= a.y + a.h + 12 + 8 || a.y >= b.y + b.h + 12 + 8;
      expect(apart).toBe(true);
    });

    // Gawk nicknames are unique, but a native Mumble user can take one: a
    // web user is "Aino [web]" in Mumble. The stored spot is by name.
    it('a native Mumble user named like a dragged face takes no place of it: both stay on the stage', async () => {
      vi.stubGlobal('innerWidth', 1400);
      vi.stubGlobal('innerHeight', 800);
      const room = await join();
      dragTo(faceOf('p1')!.parentElement!, 700, 400);
      act(() =>
        room.cbs.onEvent({
          ...VOICE_ROSTER,
          seq: 4,
          voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 21, kind: VOICE_ROSTER.voiceRoster[3].kind, participantId: 0, flags: 0, name: 'Aino' }],
        }),
      );
      expect(boxOf('p1')).toEqual({ x: 658, y: 358, w: 84, h: 84 });
      expect(faceOf('m21')).not.toBeNull();
      expect(boxOf('m21').x).toBe(24);
    });

    it('Back to the column puts a dragged face back and forgets its place', async () => {
      await focusStage();
      dragTo(faceOf('p1')!.parentElement!, 700, 400);
      fireEvent.click(within(menuOf('p1')).getByRole('menuitem', { name: 'Back to the column' }));
      expect(boxOf('p1').x).toBe(24);
      expect(localStorage.getItem('gawk:room-face-spots')).toBeNull();
      expect(within(menuOf('p1')).queryByRole('menuitem', { name: 'Back to the column' })).toBeNull();
    });

    it('a dragged face keeps its element: its camera is not restarted', async () => {
      await focusStage();
      const before = faceOf('p1');
      const sessions = faceSessions.length;
      dragTo(faceOf('p1')!.parentElement!, 700, 400);
      expect(faceOf('p1')).toBe(before);
      expect(faceSessions).toHaveLength(sessions);
    });

    it('the thumbnails can be dragged to the left, which puts the faces on the right; the drag focuses nothing', async () => {
      vi.stubGlobal('innerWidth', 1200);
      await join();
      const thumb = tileOf(2);
      const stage = thumb.parentElement!;
      fireEvent.pointerDown(thumb, { button: 0, pointerId: 1, clientX: 1100 });
      fireEvent.pointerMove(stage, { pointerId: 1, clientX: 600 });
      expect(stage.style.getPropertyValue('--thumbs-dx')).toBe('-500px');
      fireEvent.pointerMove(stage, { pointerId: 1, clientX: 150 });
      fireEvent.pointerUp(stage, { pointerId: 1, clientX: 150 });
      fireEvent.click(thumb);
      expect(stage.style.getPropertyValue('--thumbs-dx')).toBe('');
      expect(root().dataset.facesSide).toBe('right');
      expect(tileOf(2).dataset.variant).toBe('small');
      // A plain click still focuses.
      fireEvent.pointerDown(thumb, { button: 0, pointerId: 2, clientX: 100 });
      fireEvent.pointerUp(thumb, { pointerId: 2, clientX: 100 });
      fireEvent.click(thumb);
      expect(tileOf(2).dataset.variant).toBe('focus');
    });

    it('a tap that does not move is a tap: the face’s menu opens', async () => {
      await join();
      const picture = within(faceOf('p1')!).getByRole('button', { name: 'Aino' });
      fireEvent.pointerDown(picture, { button: 0, pointerId: 1, pointerType: 'touch', clientX: 80 });
      fireEvent.pointerUp(picture, { pointerId: 1, pointerType: 'touch', clientX: 80 });
      fireEvent.click(picture, { detail: 1 });
      expect(screen.getByTestId('face-menu')).toBeTruthy();
      expect(people().dataset.side).toBe('left');
    });

    describe('a streamer’s face on their own tile (D29)', () => {
      // The tile's face area and the face's box, as a browser would measure
      // them: a 400×300 area at (100, 50), the face 72 px in its bottom left.
      const measure = () => {
        const spot = faceOf('p2')!.parentElement!;
        const area = spot.parentElement!;
        const rect = (left: number, top: number, width: number, height: number) =>
          ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
        vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(rect(100, 50, 400, 300));
        vi.spyOn(spot, 'getBoundingClientRect').mockReturnValue(rect(100, 278, 72, 72));
        return spot;
      };
      const storedTile = () => JSON.parse(localStorage.getItem('gawk:room-tile-face-spots') ?? '[]');

      {
        it('all screens: can be dragged anywhere on that tile, and is remembered', async () => {
          await join({ mode: 'fit' });
          const spot = measure();
          dragTo(spot, 150, -100);
          // (250, 178) in a 328×228 travel from (100, 50).
          expect(storedTile()).toEqual([{ code: 'ab2cd3', spots: [{ name: 'Mika', x: 150 / 328, y: 128 / 228 }] }]);
          expect([faceOf('p2')!.parentElement!.dataset.x, faceOf('p2')!.parentElement!.dataset.y]).toEqual([String(150 / 328), String(128 / 228)]);
        });
      }

      it('never leaves its tile: let go past an edge, it lands on that edge, and near one it snaps to it', async () => {
        await join({ mode: 'grid' });
        dragTo(measure(), 2000, -2000);
        expect(storedTile()[0].spots[0]).toMatchObject({ x: 1, y: 0 });
        dragTo(measure(), 20, -100);
        expect(storedTile()[0].spots[0]).toMatchObject({ x: 0 });
      });

      it('Back to the corner returns it to the top right', async () => {
        await join({ mode: 'grid' });
        dragTo(measure(), 150, -100);
        fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Back to the corner' }));
        expect([faceOf('p2')!.parentElement!.dataset.x, faceOf('p2')!.parentElement!.dataset.y]).toEqual(['1', '0']);
        expect(localStorage.getItem('gawk:room-tile-face-spots')).toBeNull();
      });

      it('a thumbnail’s face stays in its corner: it does not move', async () => {
        vi.stubGlobal('innerWidth', 1200);
        await join();
        const face = faceOf('p5')!;
        expect(face.parentElement!.dataset.movable).toBeUndefined();
        expect([face.parentElement!.dataset.x, face.parentElement!.dataset.y]).toEqual(['1', '0']);
      });
    });
  });

  describe('What to show', () => {
    const openWhatToShow = () => fireEvent.click(screen.getByRole('button', { name: /^What to show:/ }));

    it('is unchanged and still lists streams only', async () => {
      await join();
      openWhatToShow();
      fireEvent.click(screen.getByRole('radio', { name: /Choose/ }));
      const boxes = screen.getAllByRole('checkbox');
      expect(boxes).toHaveLength(3);
      expect(boxes.map((b) => b.closest('label')?.textContent ?? '').join(' ')).not.toMatch(/Aino|Vera|camera/i);
    });

    it('under None, faces fall back to initials and no camera downloads', async () => {
      vi.stubGlobal('innerHeight', 2000);
      await join();
      expect(liveFaces()).toEqual(['CAM001', 'CAM002', 'CAM005']);
      openWhatToShow();
      fireEvent.click(screen.getByRole('radio', { name: /None/ }));
      await flush();
      expect(liveFaces()).toEqual([]);
      expect(liveStreams()).toEqual([]);
      // Everyone on the stage is still there, as an initial.
      expect(columnKeys()).toEqual(['p1', 'p2', 'p3', 'p5', 'm20']);
      expect(screen.getAllByTestId('face').every((f) => f.dataset.video === 'false')).toBe(true);
      expect(screen.queryAllByTestId('face-video')).toHaveLength(0);
    });

    it('a streamer whose stream is hidden stands in the column like anyone else', async () => {
      await join({ mode: 'grid' });
      fireEvent.keyDown(window, { key: '!', code: 'Digit1', shiftKey: true });
      await waitFor(() => expect(tiles()).toHaveLength(2));
      expect(columnKeys()).toEqual(['p1', 'p2', 'm20']);
      expect(within(faceOf('p2')!).queryByLabelText('Streaming')).toBeNull();
    });
  });

  it('a streamer with no camera has no bubble on their stream: their name chip is enough', async () => {
    await join();
    expect(faceOf('p3')).toBeNull();
    expect(tileOf(2).textContent).toContain('Joonas');
    screens(ALL_SCREENS_LABEL);
    expect(faceOf('p3')).toBeNull();
    fireEvent.click(tileOf(2));
    expect(tileOf(2).dataset.variant).toBe('focus');
    expect(faceOf('p3')).toBeNull();
  });
});

describe('a face appears once (D15)', () => {
  const once = () => {
    const keys = faceKeys();
    expect(new Set(keys).size).toBe(keys.length);
    return keys;
  };

  it('over every layout, with one streamer who has a camera', async () => {
    // Mika streams AAAAAA with his camera on and is in voice too; Aino is in
    // voice with hers.
    const room = await join({
      state: { attachments: [STREAMS[0], STREAMS[1]] },
      cameras: [[1, 2], [['AAAAAA', 2], ['BBBBBB', 3]]],
    });
    act(() =>
      room.cbs.onEvent({
        ...VOICE_ROSTER,
        voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 12, kind: VOICE_ROSTER.voiceRoster[0].kind, participantId: 2, flags: 0, name: 'Mika [web]' }],
      }),
    );
    // One big on his stream; on the other; all screens; docked; None. Your
    // own circle is the one face of yours in each.
    expect(once()).toContain('p2');
    fireEvent.click(tileOf(2));
    expect(once()).toContain('p2');
    expect(faceOf('p2')!.dataset.kind).toBe('corner');
    screens(ALL_SCREENS_LABEL);
    expect(once()).toContain('p2');
    expect(once().filter((k) => k === 'p4')).toEqual(['p4']);
    fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Move faces to the side' }));
    expect(once()).toContain('p2');
    expect(faceOf('p2')!.dataset.kind).toBe('bubble');
    screens(ONE_BIG_LABEL);
    expect(once()).toContain('p2');
    fireEvent.click(screen.getByRole('button', { name: /^What to show:/ }));
    fireEvent.click(screen.getByRole('radio', { name: /None/ }));
    expect(once()).toContain('p2');
    // …and with no stream at all.
    act(() => room.cbs.onState(callState({ attachments: [], seq: 9 })));
    expect(once()).toContain('p2');
    expect(faceOf('p2')!.dataset.kind).toBe('tile');
  });
});

describe('the camera capability (D3, D17, D25, OD16)', () => {
  const noCall = () => {
    expect(screen.queryByTestId('call-bar')).toBeNull();
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(screen.queryAllByTestId('face')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /camera/i })).toBeNull();
    expect(screen.getByTestId('room-footer').parentElement!.dataset.call).toBeUndefined();
  };

  it('a room without it shows no camera UI at all: today’s room, today’s voice dock', async () => {
    // A room created without cameras on a relay that has them looks the
    // same from here: the bit is not in its caps.
    const room = await join({ state: { caps: ROOM_CAP_VOICE } });
    noCall();
    expect(screen.getByTestId('voice-invite')).toBeTruthy();
    // The thumbnails keep their size, the layout segment its look.
    const root = screen.getByTestId('room-footer').parentElement!;
    expect(root.style.getPropertyValue('--strip-w')).toBe('');
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    // Joining voice is the plain join row, and the dock follows.
    fireEvent.click(screen.getByRole('button', { name: /^Voice/ }));
    expect(screen.queryByTestId('join-card')).toBeNull();
    expect(screen.queryByText(CAMERA_NOTICE)).toBeNull();
    fireEvent.click(within(screen.getByTestId('voice-panel')).getByRole('button', { name: 'Join voice' }));
    await waitFor(() => expect(room.sent).toContain('voiceJoin'));
    await act(async () => room.cbs.onVoiceTicket!('https://bridge.test/voice', new Uint8Array([1])));
    await waitFor(() => expect(voiceSessions).toHaveLength(1));
    expect(screen.getByTestId('voice-dock')).toBeTruthy();
    noCall();
  });

  // A room without cameras builds no camera machinery: no command, no device
  // listing, no devicechange listener, nothing that touches the cameras.
  it('a room without it sends no camera command and never touches the cameras', async () => {
    const touched: string[] = [];
    const real = Object.getOwnPropertyDescriptor(window.navigator, 'mediaDevices');
    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true,
      get() {
        touched.push('mediaDevices');
        return {
          addEventListener: () => touched.push('addEventListener'),
          removeEventListener: () => {},
          enumerateDevices: async () => (touched.push('enumerateDevices'), []),
        };
      },
    });
    try {
      const room = await join({ state: { caps: ROOM_CAP_VOICE } });
      await flush();
      expect(room.sent.filter((c) => c.startsWith('camera'))).toEqual([]);
      expect(h.camera.listed).toBe(0);
      expect(touched).toEqual([]);
      cleanup();
      expect(touched).toEqual([]);
    } finally {
      if (real) Object.defineProperty(window.navigator, 'mediaDevices', real);
      else delete (window.navigator as { mediaDevices?: unknown }).mediaDevices;
    }
  });

  it('a room that gains the capability mid-session lists the cameras then', async () => {
    const room = await join({ state: { caps: ROOM_CAP_VOICE } });
    expect(h.camera.listed).toBe(0);
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA, seq: 50 })));
    await waitFor(() => expect(h.camera.listed).toBeGreaterThan(0));
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await waitFor(() => expect(room.sent).toContain('cameraStart'));
  });

  it('with no stream and no capability the layout segment is not dimmed', async () => {
    await join({ state: { caps: ROOM_CAP_VOICE, attachments: [] } });
    expect(screen.getByRole('radiogroup', { name: 'Layout' }).dataset.dim).toBeUndefined();
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
  });

  it('the camera UI appears when a RoomState adds the capability mid-session, and goes when one drops it', async () => {
    const room = await join({ state: { caps: ROOM_CAP_VOICE } });
    noCall();
    const streams = [...viewerSessions];
    act(() => room.cbs.onState(callState({ seq: 4 })));
    act(() => room.cbs.onEvent(cameraRoster()));
    expect(callBar()).toBeTruthy();
    expect(within(callBar()).getByRole('button', { name: 'Turn camera on' })).toBeTruthy();
    expect(columnKeys()).toEqual(['p1', 'm20']);
    expect(faceKeys(self())).toEqual(['p4']);
    expect(screen.queryByTestId('voice-invite')).toBeNull();
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE, seq: 5 })));
    noCall();
    expect(screen.getByTestId('voice-invite')).toBeTruthy();
    // No stream was re-dialled by either change.
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
  });
});

describe('the call bar (D17, D18; docs/95 D10)', () => {
  // R91 (docs/95 D6): joining the room joined voice, so "not in voice" is
  // now a voice that could not be joined (or was left), and Join voice joins
  // listening directly instead of opening the panel's join card.
  // docs/95 OD11, D10: Leave is the bar's last button, in every state.
  it('not in voice: Join voice, Camera with its settings, Share screen, Leave — and no dock or invite chip', async () => {
    const room = await join();
    act(() =>
      room.cbs.onEvent({
        seq: 3,
        kind: ROOM_EVENT_COMMAND_REJECTED,
        command: ROOM_COMMAND_VOICE_JOIN,
        reason: ROOM_REJECT_UNAVAILABLE,
        message: '',
      }),
    );
    expect(useVoiceStore.getState().phase).toBe('unavailable');
    const bar = within(callBar());
    expect(bar.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual([
      'Join voice',
      'Turn camera on',
      'Camera settings',
      'Share screen',
      'Leave',
    ]);
    expect(screen.queryByTestId('voice-dock')).toBeNull();
    expect(screen.queryByTestId('voice-invite')).toBeNull();
    room.sent.length = 0;
    fireEvent.click(bar.getByRole('button', { name: 'Join voice' }));
    expect(room.sent).toEqual(['voiceJoin']);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: true });
    expect(screen.queryByTestId('room-panel-wrap')).toBeNull();
    expect(screen.queryByTestId('join-card')).toBeNull();
  });

  it('talking: Microphone and Camera with their settings, Share screen, Deafen, Leave', async () => {
    await join();
    hears([]);
    const bar = within(callBar());
    expect(bar.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual([
      'Mute microphone',
      'Microphone settings',
      'Turn camera on',
      'Camera settings',
      'Share screen',
      'Deafen',
      'Leave',
    ]);
    expect(bar.queryByRole('button', { name: 'Join voice' })).toBeNull();
    fireEvent.click(bar.getByRole('button', { name: 'Microphone settings' }));
    expect(screen.getByRole('dialog', { name: 'Microphone' })).toBeTruthy();
  });

  it('a room with cameras and no voice has no voice controls in it', async () => {
    await join({ state: { caps: ROOM_CAP_CAMERA }, voice: false });
    const bar = within(callBar());
    expect(bar.queryByRole('button', { name: 'Join voice' })).toBeNull();
    expect(bar.getByRole('button', { name: 'Turn camera on' })).toBeTruthy();
  });

  it('Camera turns the camera on and off; on is a filled button', async () => {
    const room = await join();
    const button = () => screen.getByTestId('camera-button');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(button().dataset.on).toBe('false');
    await act(async () => fireEvent.click(button()));
    await waitFor(() => expect(room.sent).toContain('cameraStart'));
    expect(cams).toHaveLength(1);
    expect(button().getAttribute('aria-label')).toBe('Turn camera off');
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(button().dataset.on).toBe('true');
    expect(localStorage.getItem('gawk:camera-on')).toBe('1');
    await act(async () => fireEvent.click(button()));
    expect(button().getAttribute('aria-label')).toBe('Turn camera on');
    expect(cams[0].stopped).toBe(1);
    expect(localStorage.getItem('gawk:camera-on')).toBe('0');
  });

  // docs/93 D26: a camera is a broadcast, screened like one, so its first
  // start is gated on the current terms exactly as a stream's is.
  it('the first Camera press asks for the terms; Cancel leaves it off, with no prompt and no ticket', async () => {
    localStorage.clear();
    localStorage.setItem('gawk:nickname', 'Sami');
    const room = await join();
    const button = () => screen.getByTestId('camera-button');
    await act(async () => fireEvent.click(button()));
    expect(screen.getByRole('dialog', { name: 'Terms of use' })).toBeTruthy();
    expect(screen.getByText('Before you broadcast')).toBeTruthy();
    expect(cams).toHaveLength(0); // no getUserMedia before acceptance
    expect(room.sent).not.toContain('cameraStart');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })));
    expect(screen.queryByText('Before you broadcast')).toBeNull();
    await flush();
    expect(cams).toHaveLength(0);
    expect(room.sent).not.toContain('cameraStart');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('gawk:camera-on')).not.toBe('1');
    expect(hasAcceptedCurrentTerms()).toBe(false);

    // Agree & continue starts it, and the terms are not asked for again.
    await act(async () => fireEvent.click(button()));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Agree & continue' })));
    await waitFor(() => expect(room.sent).toContain('cameraStart'));
    expect(cams).toHaveLength(1);
    expect(hasAcceptedCurrentTerms()).toBe(true);
    await act(async () => fireEvent.click(button()));
    await act(async () => fireEvent.click(button()));
    expect(screen.queryByText('Before you broadcast')).toBeNull();
    await waitFor(() => expect(cams).toHaveLength(2));
  });

  for (const [kind, line] of [
    ['denied', 'Couldn’t use the camera. Allow camera access for this site in your browser, then try again.'],
    ['no-device', 'No camera found. Connect one, then try again.'],
  ] as const) {
    it(`${kind}: the button stays, and pressing it shows one line saying why`, async () => {
      h.camera.fail = kind;
      await join();
      expect(screen.queryByTestId('camera-note')).toBeNull();
      await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
      await waitFor(() => expect(screen.getByTestId('camera-note').textContent).toBe(line));
      expect(screen.getByTestId('camera-button').getAttribute('aria-pressed')).toBe('false');
      // Pressing it again tries again.
      h.camera.fail = null;
      await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
      await waitFor(() => expect(cams).toHaveLength(1));
      expect(screen.queryByTestId('camera-note')).toBeNull();
    });
  }

  it('no Camera button for a participant without the attach grant (D24)', async () => {
    await join({ state: { flags: ROOM_STATE_FLAG_DYNAMIC } });
    const bar = within(callBar());
    expect(bar.queryByTestId('camera-button')).toBeNull();
    expect(bar.queryByRole('button', { name: 'Camera settings' })).toBeNull();
    // They are still in the call: they see faces and are in its voice
    // (R91: joined with the room, listening).
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: true });
    expect(columnKeys()).toContain('p1');
  });

  it('Camera settings: the camera to use and "Mirror my view"', async () => {
    await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Camera settings' }));
    const pop = within(screen.getByTestId('camera-popover'));
    expect(pop.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Laptop camera', 'Camera 2']);
    fireEvent.click(pop.getByRole('radio', { name: 'Camera 2' }));
    expect(localStorage.getItem('gawk:camera-device')).toBe('cam-b');
    const mirror = pop.getByRole('switch', { name: 'Mirror my view' }) as HTMLInputElement;
    expect(mirror.checked).toBe(true);
    fireEvent.click(mirror);
    expect(localStorage.getItem('gawk:camera-mirror')).toBe('0');
    expect(useCameraStore.getState().mirror).toBe(false);
    // A desktop webcam does not say which way it faces: nothing to switch.
    expect(pop.queryByRole('button', { name: 'Switch camera' })).toBeNull();
    // Who sees the camera: the sentence the join card carried (docs/93 D19),
    // here since the panel's Voice section went (docs/95 D15).
    expect(screen.getByTestId('camera-notice').textContent).toBe(CAMERA_NOTICE);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('camera-popover')).toBeNull();
  });

});

// Share screen used to hop to #/broadcast (the old D18), which unmounted the
// room view and with it voice and the camera: the person was out of the
// call, on the broadcaster's start card. It now shares from the room.
describe('Share screen keeps you in the call (D18, 2026-12-05)', () => {
  const SCREEN = { id: 'screen', getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] };
  const shareBtn = () => within(callBar()).getByTestId('share-button');
  beforeEach(() => {
    window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  });
  afterEach(() => {
    delete window.__GAWK_CONFIG__;
  });

  // In voice, Share screen pressed, the screen live as SCRN01.
  async function sharing() {
    const room = await join();
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    await flush();
    const b = broadcasts[0];
    act(() => {
      b.cbs.onSourceStream(SCREEN);
      b.cbs.onBroadcastId!('SCRN01');
      b.cbs.onResumeToken!('beef');
    });
    await flush();
    return { room, b };
  }
  const listed = (room: Awaited<ReturnType<typeof join>>) =>
    act(() => room.cbs.onState(callState({ seq: 4, attachments: [...STREAMS, { broadcastId: 'SCRN01', label: 'Sami', live: true, viewerCount: 0 }] })));

  it('opens the picker in the click and stays in the room: same room session, voice still connected, no hop', async () => {
    const room = await join();
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    expect(pickers.opened).toBe(1);
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem('gawk:room-return')).toBeNull();
    await flush();
    expect(shareBtn().textContent).toContain('Starting…');
    expect((shareBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(roomSessions).toHaveLength(1);
    expect(room.stopped).toBe(false);
    expect(useVoiceStore.getState().phase).toBe('connected');
  });

  it('the live screen is attached through the room session under your name, and the button is Stop sharing', async () => {
    const { room } = await sharing();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'Sami']]);
    // The browser's own Stop sharing must end the broadcast too, not leave
    // it away through the relay's grace (review #926).
    expect(broadcasts[0].opts).toMatchObject({ endOnSourceEnded: true });
    expect(shareBtn().textContent).toContain('Stop sharing');
    expect(shareBtn().dataset.on).toBe('true');
    expect(useVoiceStore.getState().phase).toBe('connected');
  });

  it('Stop sharing detaches and ends the broadcast; the call goes on and Share screen is back', async () => {
    const { room, b } = await sharing();
    listed(room);
    fireEvent.click(shareBtn());
    expect(room.detached).toEqual(['SCRN01']);
    expect(b.stops).toEqual([{ end: true }]);
    // The relay confirms: no second stop, and no toast about our own stream.
    act(() =>
      room.cbs.onEvent({ seq: 5, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: { broadcastId: 'SCRN01', label: 'Sami', live: true, viewerCount: 0 }, reason: ROOM_DETACH_REASON_PUBLISHER }),
    );
    expect(b.stops).toEqual([{ end: true }]);
    expect(screen.queryByText(/left the room/)).toBeNull();
    act(() => b.cbs.onEnded());
    await flush();
    // The share's end must not replay that removal as a toast (review #926).
    expect(screen.queryByText(/left the room/)).toBeNull();
    expect(room.detached).toEqual(['SCRN01']);
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
    expect(room.stopped).toBe(false);
    expect(window.location.hash).toBe('');
    expect(useVoiceStore.getState().phase).toBe('connected');
  });

  it('the browser’s own Stop sharing takes the screen out of the room', async () => {
    const { room, b } = await sharing();
    listed(room);
    act(() => b.cbs.onEnded());
    await flush();
    expect(room.detached).toEqual(['SCRN01']);
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
    // The relay confirms after the share is gone: still ours, no toast.
    act(() =>
      room.cbs.onEvent({ seq: 5, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: { broadcastId: 'SCRN01', label: 'Sami', live: true, viewerCount: 0 }, reason: ROOM_DETACH_REASON_PUBLISHER }),
    );
    expect(screen.queryByText(/left the room/)).toBeNull();
  });

  // UX review 2026-12-29: the wait read "Starting…" and a closed picker said
  // nothing, or "Permission denied" where capture runs in the worker.
  it('while the browser asks, a dialog says to choose there; Cancel gives the call back', async () => {
    const room = await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    await flush();
    const dialog = screen.getByRole('dialog', { name: 'Choose what to share' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await flush();
    expect(screen.queryByRole('dialog', { name: 'Choose what to share' })).toBeNull();
    expect(broadcasts[0].stops).toHaveLength(1);
    expect(room.stopped).toBe(false);
    // A late callback of the cancelled share touches nothing.
    act(() => broadcasts[0].cbs.onBroadcastId!('SCRN01'));
    expect(room.attached).toEqual([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    expect(pickers.opened).toBe(2);
  });

  // The relay names the broadcast while the picker is still open. Attached
  // then, everyone had a tile that never connected, and closing the picker
  // told you "Your desktop app stopped sharing."
  it('nothing is attached to the room until a screen is chosen', async () => {
    const room = await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    await flush();
    const b = broadcasts[0];
    act(() => {
      b.cbs.onBroadcastId!('SCRN01');
      b.cbs.onResumeToken!('beef');
    });
    await flush();
    expect(room.attached).toEqual([]);
    act(() => b.cbs.onSourceStream(SCREEN));
    await flush();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'Sami']]);
  });

  it.each([
    ['Permission denied', /Nothing was shared/],
    ['Permission denied by system', /system blocked screen sharing/],
  ])('a refused picker (%s) says why nothing is shared', async (message, said) => {
    pickers.refuse = message;
    await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    await flush();
    expect(await screen.findByText(said)).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Choose what to share' })).toBeNull();
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
  });

  it('a first share asks for the terms before the picker', async () => {
    localStorage.clear();
    expect(hasAcceptedCurrentTerms()).toBe(false);
    await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    expect(screen.getByText('Before you broadcast')).toBeTruthy();
    expect(pickers.opened).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /Agree/ }));
    expect(pickers.opened).toBe(1);
    expect(screen.queryByText('Before you broadcast')).toBeNull();
  });

  it('a relay that wants a publish secret asks for it, then opens the picker', async () => {
    window.__GAWK_CONFIG__ = { requirePublishSecret: true };
    await join();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    expect(pickers.opened).toBe(0);
    const dialog = screen.getByRole('dialog', { name: /secret/i });
    fireEvent.change(dialog.querySelector('input')!, { target: { value: 'hunter2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Share screen' }));
    expect(pickers.opened).toBe(1);
    expect(window.location.hash).toBe('');
  });

  it('leaving the room ends the share', async () => {
    const { b } = await sharing();
    cleanup();
    expect(b.stops).toEqual([{ end: true }]);
  });

  // ---- R91 CL7 (docs/95 OD10, OD11, D10, D11) ----

  const WINDOWS_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
  const barNames = () =>
    within(callBar())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());

  it('sharing: Stop sharing takes Share screen’s place, with no arrow, and Leave stays last', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
    await sharing();
    expect(barNames()).toEqual([
      'Mute microphone',
      'Microphone settings',
      'Turn camera on',
      'Camera settings',
      'Stop sharing',
      'Deafen',
      'Leave',
    ]);
  });

  it('listening: Unmute, Camera with its settings, Share screen, Deafen, Leave', async () => {
    await join();
    act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: true, ownSession: 14 }));
    expect(barNames()).toEqual(['Unmute', 'Turn camera on', 'Camera settings', 'Share screen', 'Deafen', 'Leave']);
  });

  // R91 CL9 (docs/95 §5.10): out of a call, Leave lands on the after-call
  // screen instead of the start page. The rest is as the footer's Leave was.
  it('Leave leaves at once with nothing of ours in the room, to the after-call screen', async () => {
    const room = await join();
    hears([]);
    const leave = within(callBar()).getByRole('button', { name: 'Leave' });
    expect(leave.className).toMatch(/danger/);
    fireEvent.click(leave);
    expect(room.detached).toEqual([]);
    expect(window.location.hash).toBe('');
    expect(room.stopped).toBe(true);
    const left = within(screen.getByTestId('call-left'));
    expect(left.getByRole('heading', { name: 'You left the call' })).toBeTruthy();
    expect(left.getByRole('link', { name: 'Back to the start page' }).getAttribute('href')).toBe('#/');
    // No peek in this environment: the screen stands without the line.
    expect(left.queryByTestId('people-line')).toBeNull();
    // No note for the start page's toast: this screen is the way back.
    expect(sessionStorage.getItem('gawk:left')).toBeNull();
  });

  it('Rejoin from the after-call screen joins again directly, under the same name', async () => {
    const room = await join();
    hears([]);
    const before = h.roomSessions.length;
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Leave' }));
    fireEvent.click(within(screen.getByTestId('call-left')).getByRole('button', { name: 'Rejoin' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId('call-left')).toBeNull();
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(h.roomSessions).toHaveLength(before + 1);
    expect((h.roomSessions[h.roomSessions.length - 1].opts as { nickname: string }).nickname).toBe((room.opts as { nickname: string }).nickname);
  });

  it('Leave while sharing takes the screen out of the room first, and goes once the relay confirms', async () => {
    const { room } = await sharing();
    listed(room);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Leave' }));
    expect(room.detached).toEqual(['SCRN01']);
    expect(screen.queryByTestId('call-left')).toBeNull();
    act(() => room.cbs.onState(callState({ seq: 5 })));
    expect(screen.getByTestId('call-left')).toBeTruthy();
    expect(window.location.hash).toBe('');
  });

  it('the footer has no Leave in a room with cameras, and ⋮ keeps its own', async () => {
    await join();
    expect(within(screen.getByTestId('room-footer')).queryByRole('button', { name: 'Leave' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Leave' }));
    expect(screen.getByTestId('call-left')).toBeTruthy();
  });

  it('a room without cameras keeps Leave in its footer', async () => {
    await join({ state: { caps: ROOM_CAP_VOICE } });
    fireEvent.click(within(screen.getByTestId('room-footer')).getByRole('button', { name: 'Leave' }));
    expect(window.location.hash).toBe('#/');
  });

  describe('the Share arrow (OD10, D11)', () => {
    beforeEach(() => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
    });
    const openMenu = () => {
      fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
      return within(screen.getByRole('menu'));
    };

    it('sits beside Share screen and opens a menu of the two ways to share', async () => {
      await join();
      hears([]);
      expect(barNames()).toEqual([
        'Mute microphone',
        'Microphone settings',
        'Turn camera on',
        'Camera settings',
        'Share screen',
        'More ways to share',
        'Deafen',
        'Leave',
      ]);
      const arrow = within(callBar()).getByRole('button', { name: 'More ways to share' });
      expect(arrow.getAttribute('aria-expanded')).toBe('false');
      const menu = openMenu();
      expect(arrow.getAttribute('aria-expanded')).toBe('true');
      expect(menu.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Share from this browser', 'Share from the desktop app']);
      // The arrow closes what it opened.
      fireEvent.click(arrow);
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('Share from this browser is the main button’s action: the picker, in the room', async () => {
      await join();
      hears([]);
      fireEvent.click(openMenu().getByRole('menuitem', { name: 'Share from this browser' }));
      expect(pickers.opened).toBe(1);
      expect(launches).toEqual([]);
      expect(screen.queryByRole('menu')).toBeNull();
    });

    it('Share from the desktop app opens the desktop link and stays in the call', async () => {
      const room = await join();
      hears([]);
      fireEvent.click(openMenu().getByRole('menuitem', { name: 'Share from the desktop app' }));
      expect(launches).toHaveLength(1);
      expect(launches[0]).toMatch(/^gawk:\/\//);
      expect(launches[0]).toContain('AB2CD3');
      // No hop to the broadcaster page, and nothing stashed for one.
      expect(window.location.hash).toBe('');
      expect(sessionStorage.getItem('gawk:room-return')).toBeNull();
      expect(pickers.opened).toBe(0);
      expect(roomSessions).toHaveLength(1);
      expect(room.stopped).toBe(false);
      expect(useVoiceStore.getState().phase).toBe('connected');
      expect(callBar()).toBeTruthy();
    });

    it('the open menu keeps the chrome up', async () => {
      await join();
      hears([]);
      openMenu();
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      act(() => vi.advanceTimersByTime(3100));
      expect(band().className).not.toMatch(/barHidden/);
      expect(screen.getByRole('menu')).toBeTruthy();
    });

    it('is not drawn where the desktop app is not offered: there is no other way to offer', async () => {
      window.__GAWK_CONFIG__ = { requirePublishSecret: false, desktopHandoff: false };
      await join();
      hears([]);
      expect(within(callBar()).queryByRole('button', { name: 'More ways to share' })).toBeNull();
      expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
    });

    it('is not on a phone’s bar', async () => {
      vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
      await join();
      hears([]);
      expect(within(callBar()).queryByRole('button', { name: 'More ways to share' })).toBeNull();
      expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
    });
  });

  // Found in CL4: the person who started a call had no Share screen. The
  // creator was left out of every "start streaming" for the sake of a
  // native app's "Open room view" tab (RoomScreen.test.tsx keeps that rule
  // for rooms without cameras); a call's creator is whoever started it.
  it('the creator of a room with cameras shares a screen as anyone else does', async () => {
    const room = await join({
      state: {
        flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK | ROOM_STATE_FLAG_CREATOR,
        creatorToken: new Uint8Array(16).fill(7),
        attachments: [],
      },
      cameras: [[], []],
    });
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Share screen' }));
    expect(pickers.opened).toBe(1);
    await flush();
    const b = broadcasts[0];
    act(() => {
      b.cbs.onSourceStream(SCREEN);
      b.cbs.onBroadcastId!('SCRN01');
      b.cbs.onResumeToken!('beef');
    });
    await flush();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'Sami']]);
    expect(shareBtn().textContent).toContain('Stop sharing');
  });
});

describe('what sits around the call bar (CM8)', () => {
  // Found in a real browser (docs/93 CM8): a toast was drawn at one fixed
  // height, which is the height the bar has when the footer has no room for
  // it, so the two overlapped. A toast now stacks above the bar.
  it('a toast is drawn in the slot above the call bar, with the camera’s note', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await join();
    fireEvent.click(screen.getByRole('button', { name: /^Copy link: Room / }));
    const toast = await waitFor(() => screen.getByText(/Room link copied/));
    const above = screen.getByTestId('call-bar-above');
    expect(above.contains(toast)).toBe(true);
    expect(callBar().contains(above)).toBe(true);
    // The camera's failure line is in the same stack, under the toast.
    act(() => useCameraStore.getState().set({ state: 'failed', reason: 'limit' }));
    const note = screen.getByTestId('camera-note');
    expect(above.contains(note)).toBe(true);
    expect(toast.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a room without cameras keeps its toast where it was', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await join({ state: { caps: 0 }, voice: false });
    fireEvent.click(screen.getByRole('button', { name: /^Copy link: Room / }));
    await waitFor(() => screen.getByText(/Room link copied/));
    expect(screen.queryByTestId('call-bar-above')).toBeNull();
  });

  // The bar leaves the footer for the band above it when the stage is too
  // narrow to hold it centred. The room view measures that once and says so
  // to both the bar and the stage: a streamer's face and a tile's own
  // controls on the bottom row must clear the bar where it is (they were
  // drawn under it).
  it('the bar is lifted, and the room says so, when the stage is narrower than the footer needs', async () => {
    vi.stubGlobal('innerWidth', 900);
    await join({ mode: 'grid' });
    expect(callBar().parentElement!.dataset.lifted).toBe('true');
    const root = screen.getByTestId('room-footer').parentElement!;
    expect(root.dataset.bar).toBe('lifted');
    // The bottom chrome band reaches the bar's top: 4.75rem off the bottom,
    // 56px of bar, and a little air.
    expect(root.style.getPropertyValue('--chrome-bottom')).toBe('calc(5rem + 56px)');
  });

  // R91 (docs/95 D8, D10): with several screens the footer also holds the
  // two-way switch, beside a bar that Leave made wider, so the bar needs a
  // wider footer there (1400 px) than with one screen or none (1140 px).
  it('the bar is in the footer, and the room says nothing, when the stage has the room', async () => {
    vi.stubGlobal('innerWidth', 1400);
    await join({ mode: 'focus' });
    expect(screen.getByTestId('call-screens')).toBeTruthy();
    expect(callBar().parentElement!.dataset.lifted).toBeUndefined();
    const root = screen.getByTestId('room-footer').parentElement!;
    expect(root.dataset.bar).toBeUndefined();
    expect(root.style.getPropertyValue('--chrome-bottom')).toBe('');
  });

  it('with the screens switch in the footer the bar lifts below 1400 px, and without it only below 1140 px', async () => {
    vi.stubGlobal('innerWidth', 1280);
    const room = await join({ mode: 'focus' });
    expect(screen.getByTestId('call-screens')).toBeTruthy();
    expect(callBar().parentElement!.dataset.lifted).toBe('true');
    // One screen: no switch, and the same window has the room.
    act(() => room.cbs.onState(callState({ seq: 4, attachments: [STREAMS[0]] })));
    expect(screen.queryByTestId('call-screens')).toBeNull();
    expect(callBar().parentElement!.dataset.lifted).toBeUndefined();
  });
});

describe('a face’s menu (§5.6)', () => {
  it('offers the person’s volume, as the voice roster row does, once this browser is in voice', async () => {
    await join();
    // Not in voice: nothing to turn down.
    expect(within(menuOf('p1')).queryByRole('slider')).toBeNull();
    fireEvent.keyDown(screen.getByTestId('face-menu'), { key: 'Escape' });
    expect(screen.queryByTestId('face-menu')).toBeNull();
    hears([]);
    const menu = within(menuOf('p1'));
    expect(menu.getByRole('slider', { name: 'Volume of Aino' })).toBeTruthy();
    expect(menu.getByRole('button', { name: 'Aino at 100%: back to 100%' })).toBeTruthy();
    // A native Mumble user has a volume and no camera to hide.
    const vera = within(menuOf('m20'));
    expect(vera.getByRole('slider', { name: 'Volume of Vera' })).toBeTruthy();
    expect(vera.queryByRole('menuitemcheckbox')).toBeNull();
  });

  it('"Hide camera for you" closes that face’s session and is remembered per room', async () => {
    await join();
    expect(liveFaces()).toContain('CAM001');
    const item = within(menuOf('p1')).getByRole('menuitemcheckbox', { name: 'Hide camera for you' });
    expect(item.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(item);
    await flush();
    expect(screen.queryByTestId('face-menu')).toBeNull();
    expect(faceOf('p1')!.dataset.video).toBe('false');
    expect(liveFaces()).not.toContain('CAM001');
    expect(JSON.parse(localStorage.getItem('gawk:room-hidden-cameras')!)).toEqual([{ code: 'ab2cd3', names: ['Aino'] }]);
    // The same item shows it again.
    const again = within(menuOf('p1')).getByRole('menuitemcheckbox', { name: 'Hide camera for you' });
    expect(again.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(again);
    await flush();
    expect(faceOf('p1')!.dataset.video).toBe('true');
    expect(localStorage.getItem('gawk:room-hidden-cameras')).toBeNull();
  });

  it('a camera hidden in this room stays hidden on the next visit', async () => {
    localStorage.setItem('gawk:room-hidden-cameras', JSON.stringify([{ code: 'ab2cd3', names: ['Elli'] }]));
    await join();
    expect(faceOf('p5')!.dataset.video).toBe('false');
    expect(liveFaces()).toEqual(['CAM001', 'CAM002']);
  });

  it('your own face has no menu of its own in Focus: nothing in it would apply', async () => {
    await join();
    expect(within(faceOf('p4')!).queryByRole('button')).toBeNull();
  });

  // Owner report 2026-12-06: in a call the other person's tile fills the
  // stage, so a left click anywhere opened their volume. The menu is a
  // context menu (§5.6): a mouse's left button never opens it.
  const mouseClick = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 80, clientY: 80 });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 80, clientY: 80 });
    fireEvent.click(el, { button: 0, detail: 1, clientX: 80, clientY: 80 });
  };
  const tap = (el: HTMLElement) => {
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, pointerType: 'touch', clientX: 80, clientY: 80 });
    fireEvent.pointerUp(el, { button: 0, pointerId: 1, pointerType: 'touch', clientX: 80, clientY: 80 });
    fireEvent.click(el, { button: 0, detail: 1, clientX: 80, clientY: 80 });
  };

  it('a left click on an edge-to-edge tile does not open the menu; a right click and the keyboard do', async () => {
    await join({ state: { attachments: [] }, cameras: [[1], []] });
    const picture = within(faceOf('p1')!).getByRole('button', { name: 'Aino' });
    mouseClick(picture);
    expect(screen.queryByTestId('face-menu')).toBeNull();
    // A tap on a tile is a tap on the stage, too.
    tap(picture);
    expect(screen.queryByTestId('face-menu')).toBeNull();
    // Enter or Space: a click with no pointer and detail 0.
    fireEvent.click(picture, { detail: 0 });
    expect(screen.getByTestId('face-menu')).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId('face-menu'), { key: 'Escape' });
    expect(within(menuOf('p1')).getByRole('menuitemcheckbox', { name: 'Hide camera for you' })).toBeTruthy();
  });

  // PR #933 review: a right click (and a long press, and a drag) is a
  // pointerdown with no click after it; the next Enter still opens the menu.
  it('after a right click, Enter on the face still opens the menu', async () => {
    await join({ state: { attachments: [] }, cameras: [[1], []] });
    const picture = within(faceOf('p1')!).getByRole('button', { name: 'Aino' });
    fireEvent.pointerDown(picture, { button: 2, pointerId: 1, pointerType: 'mouse', clientX: 80, clientY: 80 });
    fireEvent.contextMenu(picture, { button: 2, clientX: 80, clientY: 80 });
    fireEvent.keyDown(screen.getByTestId('face-menu'), { key: 'Escape' });
    expect(screen.queryByTestId('face-menu')).toBeNull();
    fireEvent.click(picture, { detail: 0 });
    expect(screen.getByTestId('face-menu')).toBeTruthy();
  });

  it('a left click on a circle does not open the menu either; a tap does, where there is no right click', async () => {
    await join();
    expect(people().dataset.shape).toBe('bubbles');
    const picture = within(faceOf('p1')!).getByRole('button', { name: 'Aino' });
    mouseClick(picture);
    expect(screen.queryByTestId('face-menu')).toBeNull();
    tap(picture);
    expect(screen.getByTestId('face-menu')).toBeTruthy();
  });
});

// ---- R91 CL6 (docs/95 OD3, OD5, OD6, OD8, D8, D9) ---------------------------

describe('your own circle (docs/95 D9)', () => {
  const you = () => faceOf('p4', self())!;

  it('is the one place you are drawn, in every layout: never a tile, never in the column', async () => {
    const room = await join({ state: { attachments: [] }, cameras: [[1, 4], []] });
    // No screen: the others are tiles.
    expect(people().dataset.shape).toBe('tiles');
    expect(columnKeys()).not.toContain('p4');
    expect(faceKeys().filter((k) => k === 'p4')).toEqual(['p4']);
    expect(you().dataset.kind).toBe('bubble');
    const circle = self();
    // One screen: Focus.
    act(() => room.cbs.onState(callState({ seq: 4, attachments: [STREAMS[0]] })));
    expect(columnKeys()).not.toContain('p4');
    expect(self()).toBe(circle);
    // Several, all of them and one big.
    act(() => room.cbs.onState(callState({ seq: 5 })));
    for (const choice of [ALL_SCREENS_LABEL, ONE_BIG_LABEL] as const) {
      screens(choice);
      expect(columnKeys()).not.toContain('p4');
      expect(faceKeys().filter((k) => k === 'p4')).toEqual(['p4']);
      expect(self()).toBe(circle);
    }
    // Always the bubble's size.
    expect(self().style.getPropertyValue('--bubble')).toBe('84px');
  });

  // docs/95 OD18, OD19 (revising D9): was "your own stream's tile carries no
  // face of yours, shown among the screens or big".
  it('your own stream’s tile carries your one preview, among the screens and when it is big', async () => {
    // AAAAAA is yours, and your camera is on.
    await join({ mode: 'fit', cameras: [[1, 4, 5], [['AAAAAA', 4], ['BBBBBB', 3], ['CCCCCC', 5]]] });
    expect(faceKeys(tileOf(1))).toEqual(['p4']);
    expect(selfMaybe()).toBeNull();
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(columnKeys()).toEqual(['p1', 'm20']);
    screens(ONE_BIG_LABEL);
    expect(faceKeys(tileOf(1))).toEqual(['p4']);
    expect(columnKeys()).toEqual(['p1', 'm20']);
    expect(selfMaybe()).toBeNull();
  });

  it('shows your camera when it is on and your initial otherwise, under a chip that reads "You"', async () => {
    const room = await join({ cameras: [[1], []] });
    expect(you().dataset.video).toBe('false');
    expect(you().textContent).toContain('S');
    const chip = you().querySelector('[class*="name"]')!;
    expect(chip.textContent).toBe('You');
    expect(chip.textContent).not.toContain('Sami');
    // Named for a screen reader, since the chip does not say who.
    expect(within(you()).getByRole('img', { name: 'Sami' })).toBeTruthy();
    // Turn the camera on from the bar: the circle shows the local track.
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await waitFor(() => expect(cams).toHaveLength(1));
    act(() => room.cbs.onEvent(cameraRoster([1, 4], [])));
    expect(you().dataset.video).toBe('true');
    await waitFor(() => expect(within(you()).getByTestId('self-view')).toBeTruthy());
    expect(liveFaces()).not.toContain('CAM004');
  });

  it('carries your microphone’s state: off while listening or muted, nothing while it is live, green while you talk', async () => {
    await join();
    const mark = () => within(you()).queryByLabelText('Muted');
    // Joined, listening.
    act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: true, ownSession: 14 }));
    expect(mark()).not.toBeNull();
    // Unmuted: the microphone is live.
    hears([]);
    expect(mark()).toBeNull();
    expect(you().dataset.speaking).toBe('false');
    hears([], true);
    expect(you().dataset.speaking).toBe('true');
    // Muted, and deafened (which mutes too).
    act(() => useVoiceStore.getState().set({ talking: false, selfMuted: true }));
    expect(mark()).not.toBeNull();
    act(() => useVoiceStore.getState().set({ selfMuted: false, selfDeafened: true }));
    expect(mark()).not.toBeNull();
    // Voice gone: not live either.
    act(() => useVoiceStore.getState().set({ selfDeafened: false, phase: 'rejoining' }));
    expect(mark()).not.toBeNull();
  });

  it('is there in a call with no voice and no camera of yours too, with no microphone mark', async () => {
    await join({ state: { caps: ROOM_CAP_CAMERA, attachments: [] }, voice: false, cameras: [[1], []] });
    expect(faceKeys(self())).toEqual(['p4']);
    expect(you().dataset.video).toBe('false');
    expect(within(you()).queryByLabelText('Muted')).toBeNull();
    expect(columnKeys()).toEqual(['p1']);
  });

  it('has no menu and is not a control, and a room without cameras has none', async () => {
    const room = await join();
    hears([]);
    expect(within(self()).queryByRole('button')).toBeNull();
    fireEvent.contextMenu(you(), { clientX: 40, clientY: 40 });
    expect(screen.queryByTestId('face-menu')).toBeNull();
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE, seq: 5 })));
    expect(selfMaybe()).toBeNull();
  });

  it('stands clear of the footer, and of the People panel', async () => {
    vi.stubGlobal('innerWidth', 1400);
    await join();
    // 96 px of footer band and 12 px for its own chip.
    expect(self().style.getPropertyValue('--self-bottom')).toBe('108px');
    expect(self().style.getPropertyValue('--self-side')).toBe('16px');
    expect(self().dataset.panel).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(self().dataset.panel).toBe('true');
    expect(band().dataset.panel).toBe('true');
  });

  // Found in a real browser (R91 CL6): on a phone the listening line above
  // the bar is nearly as wide as the window and covered the circle. The bar
  // measures the stack above it, and the circle steps above the stack where
  // the two would meet.
  describe('and the stack above the call bar', () => {
    const measureStack = (width: number, height: number) => {
      const real = Element.prototype.getBoundingClientRect;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this instanceof HTMLElement && this.dataset.testid === 'call-bar-above') {
          return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) } as DOMRect;
        }
        return real.call(this);
      });
    };
    const listening = () => act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: true, ownSession: 14 }));

    it('on a phone the circle, and the speaker’s bubble over it, step above the stack, and back when it goes', async () => {
      vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
      measureStack(360, 66);
      await join();
      listening();
      expect(screen.getByTestId('call-bar-above')).toBeTruthy();
      expect(self().style.getPropertyValue('--self-lift')).toBe('74px');
      // The line goes with the microphone: nothing to step over.
      hears([11]);
      expect(screen.queryByTestId('call-bar-above')).toBeNull();
      expect(self().style.getPropertyValue('--self-lift')).toBe('0px');
      expect(screen.getByTestId('phone-speaker').style.getPropertyValue('--self-lift')).toBe('0px');
      act(() => useCameraStore.getState().set({ state: 'failed', reason: 'limit' }));
      expect(self().style.getPropertyValue('--self-lift')).toBe('74px');
      expect(screen.getByTestId('phone-speaker').style.getPropertyValue('--self-lift')).toBe('74px');
    });

    it('on a wide stage the stack is nowhere near the corner, and the circle stays', async () => {
      vi.stubGlobal('innerWidth', 1280);
      measureStack(420, 66);
      await join();
      listening();
      expect(screen.getByTestId('call-bar-above')).toBeTruthy();
      expect(self().style.getPropertyValue('--self-lift')).toBe('0px');
    });

    it('on a stage narrow enough for the stack to reach the corner, it steps above it', async () => {
      vi.stubGlobal('innerWidth', 760);
      measureStack(448, 66);
      await join();
      listening();
      // (760 + 448) / 2 + 8 = 612 is not past the circle's left edge, 660.
      expect(self().style.getPropertyValue('--self-lift')).toBe('0px');
      cleanup();
      vi.stubGlobal('innerWidth', 620);
      // jsdom's media query stub says "wide": a 620 px stage beside a panel.
      roomSessions.length = 0;
      await join();
      listening();
      // (620 + 448) / 2 + 8 = 542 is past 620 − 16 − 84 = 520.
      expect(self().style.getPropertyValue('--self-lift')).toBe('74px');
    });
  });

  it('steps up with the bar when the bar is lifted', async () => {
    vi.stubGlobal('innerWidth', 900);
    await join();
    expect(band().dataset.lifted).toBe('true');
    // The lifted bar's top (5rem + 56px) and 12 px for the chip.
    expect(self().style.getPropertyValue('--self-bottom')).toBe(`${5 * 16 + 56 + 12}px`);
  });
});

describe('edge-to-edge tiles (docs/95 OD3)', () => {
  it('a tile on the bottom row is marked, so its name steps above the footer and the bar', async () => {
    // Five others: three columns, two rows.
    await join({ state: { attachments: [] }, cameras: [[1, 2, 5], []] });
    expect(people().style.getPropertyValue('--cols')).toBe('3');
    const bottom = columnKeys().filter((k) => faceOf(k)!.dataset.edgeBottom === 'true');
    expect(bottom).toEqual(['p5', 'm20']);
  });

  it('one other person is one tile, which is the bottom row too', async () => {
    await join({ state: { attachments: [], participants: callState().participants.slice(0, 4) }, voice: false, cameras: [[1], []] });
    expect(columnKeys()).toEqual(['p1']);
    expect(faceOf('p1')!.dataset.edgeBottom).toBe('true');
    expect(faceOf('p1')!.dataset.kind).toBe('tile');
  });

  it('bubbles carry no edge mark', async () => {
    await join();
    expect(columnKeys().some((k) => faceOf(k)!.dataset.edgeBottom !== undefined)).toBe(false);
  });
});

describe('the stage arranges itself (docs/95 D8)', () => {
  const mode = () => screen.getByTestId('room-footer').parentElement!.dataset.mode;
  const segment = () => screen.queryByTestId('call-screens');
  // A device that never chose a layout, unless the test stores one first.
  const fresh = (state?: Partial<RoomState>) => join({ state, mode: null });

  it('no screen: the others’ faces as tiles, and no switch', async () => {
    await fresh({ attachments: [] });
    expect(people().dataset.shape).toBe('tiles');
    expect(segment()).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Layout' })).toBeNull();
  });

  it('one screen: Focus, faces as circles, whatever was stored, and no switch', async () => {
    localStorage.setItem('gawk:call-screens', 'all');
    localStorage.setItem('gawk:room-mode', 'grid');
    await fresh({ attachments: [STREAMS[0]] });
    expect(mode()).toBe('focus');
    expect(tileOf(1).dataset.variant).toBe('focus');
    expect(people().dataset.shape).toBe('bubbles');
    expect(segment()).toBeNull();
  });

  it('two or more: all screens by default (Fit over the whole stage, faces as circles), with the two-way switch', async () => {
    await fresh();
    expect(localStorage.getItem('gawk:call-screens')).toBeNull();
    expect(mode()).toBe('fit');
    expect(tiles().every((t) => t.dataset.variant === 'grid')).toBe(true);
    expect(people().dataset.shape).toBe('bubbles');
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    const radios = within(segment()!).getAllByRole('radio');
    expect(radios.map((r) => r.textContent?.trim())).toEqual(['All screens', 'One big']);
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(screen.getByRole('radiogroup', { name: 'Screens' })).toBe(segment());
    // In the footer, where the layout segment was; no Grid · Fit · Focus.
    expect(screen.getByTestId('room-footer').contains(segment())).toBe(true);
    expect(screen.queryByRole('radiogroup', { name: 'Layout' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Grid' })).toBeNull();
  });

  it('the choice is remembered under gawk:call-screens, and the layout keys of other rooms are left alone', async () => {
    localStorage.setItem('gawk:room-mode', 'grid');
    await fresh();
    screens(ONE_BIG_LABEL);
    expect(mode()).toBe('focus');
    expect(localStorage.getItem('gawk:call-screens')).toBe('one');
    screens(ALL_SCREENS_LABEL);
    expect(mode()).toBe('fit');
    expect(localStorage.getItem('gawk:call-screens')).toBe('all');
    expect(localStorage.getItem('gawk:room-mode')).toBe('grid');
    expect(localStorage.getItem('gawk:room-grid')).toBeNull();
  });

  it('a stored layout of a room without cameras does not reach a room with them', async () => {
    localStorage.setItem('gawk:room-mode', 'focus');
    await fresh();
    expect(mode()).toBe('fit');
    expect(localStorage.getItem('gawk:room-mode')).toBe('focus');
  });

  it('a stored "one big" is Focus with two or more screens', async () => {
    localStorage.setItem('gawk:call-screens', 'one');
    await fresh();
    expect(mode()).toBe('focus');
    expect(within(segment()!).getByRole('radio', { name: 'One big' }).getAttribute('aria-checked')).toBe('true');
  });

  it('clicking a screen among several makes it the big one, and that is the choice now', async () => {
    await fresh();
    fireEvent.click(tileOf(2));
    expect(mode()).toBe('focus');
    expect(tileOf(2).dataset.variant).toBe('focus');
    expect(localStorage.getItem('gawk:call-screens')).toBe('one');
    // 0 returns to all of them, as it returns to Grid or Fit elsewhere.
    fireEvent.keyDown(window, { key: '0', code: 'Digit0' });
    expect(mode()).toBe('fit');
    expect(localStorage.getItem('gawk:call-screens')).toBe('all');
  });

  it('a click on a tile’s own tools or on the streamer’s face is not a click on the screen', async () => {
    await fresh();
    fireEvent.click(within(tileOf(1)).getByRole('link', { name: /full-screen/ }));
    expect(mode()).toBe('fit');
    fireEvent.click(faceOf('p2')!);
    expect(mode()).toBe('fit');
  });

  it('the switch goes when fewer than two screens are shown, and the one left is big', async () => {
    await fresh();
    expect(segment()).not.toBeNull();
    // Shift+1 and Shift+2 hide the first two streams.
    fireEvent.keyDown(window, { key: '!', code: 'Digit1', shiftKey: true });
    fireEvent.keyDown(window, { key: '"', code: 'Digit2', shiftKey: true });
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(segment()).toBeNull();
    expect(mode()).toBe('focus');
    expect(tileOf(3).dataset.variant).toBe('focus');
  });

  it('a room without cameras keeps Grid · Fit · Focus and its own storage', async () => {
    await fresh({ caps: ROOM_CAP_VOICE });
    expect(segment()).toBeNull();
    const group = within(screen.getByRole('radiogroup', { name: 'Layout' }));
    expect(group.getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['Grid', 'Fit', 'Focus']);
    expect(mode()).toBe('grid');
    fireEvent.click(group.getByRole('radio', { name: 'Fit' }));
    expect(mode()).toBe('fit');
    expect(localStorage.getItem('gawk:room-mode')).toBe('fit');
    expect(localStorage.getItem('gawk:room-grid')).toBe('fit');
    expect(localStorage.getItem('gawk:call-screens')).toBeNull();
    // A click on a tile is not a focus there.
    fireEvent.click(tileOf(2));
    expect(mode()).toBe('fit');
  });
});

// ---- R91 CL8 (docs/95 OD9, D15) ----------------------------------------------

describe('the People panel in a room with cameras (docs/95 D15)', () => {
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    return within(screen.getByTestId('room-panel'));
  };

  it('has no Voice section: no join, no controls, no Leave voice, no talk mode, no audio settings, no notice', async () => {
    await join();
    hears([]);
    const panel = open();
    expect(screen.queryByTestId('voice-panel')).toBeNull();
    expect(panel.queryByRole('heading', { name: 'Voice' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Leave voice' })).toBeNull();
    expect(panel.queryByRole('button', { name: /Mute microphone|Deafen/ })).toBeNull();
    expect(panel.queryByRole('radiogroup', { name: 'Talk mode' })).toBeNull();
    expect(screen.queryByTestId('voice-audio')).toBeNull();
    expect(screen.getByTestId('room-panel').textContent).not.toContain('Mumble channel');
  });

  it('still marks who is in voice and who speaks, on the one list of people', async () => {
    const room = await join();
    act(() =>
      room.cbs.onEvent({
        ...VOICE_ROSTER,
        seq: 4,
        voiceRoster: VOICE_ROSTER.voiceRoster.map((e) => (e.session === 13 ? { ...e, flags: 1 } : e)),
      }),
    );
    hears([11]);
    const panel = open();
    expect(panel.getByRole('heading', { name: 'People · 6 · 4 in voice' })).toBeTruthy();
    const rows = panel.getAllByTestId('voice-row');
    expect(rows).toHaveLength(4);
    expect(rows[0].dataset.speaking).toBe('true');
    expect(rows[0].textContent).toContain('Aino');
    expect(within(rows[1]).getByLabelText('Muted')).toBeTruthy();
    expect(rows[3].textContent).toContain('Mumble');
    // The people not in voice keep their plain rows.
    // (Each starts with the avatar's initial.)
    expect(panel.getAllByTestId('person-row').map((r) => r.textContent)).toEqual(['MMika', 'EElli', 'OOtso']);
    // A click on someone in voice is still their volume.
    fireEvent.click(panel.getByRole('button', { name: 'Aino: volume' }));
    expect(panel.getByRole('slider', { name: 'Volume of Aino' })).toBeTruthy();
  });

  it('has no kind line under a name, and keeps the You chip and Edit name on your row', async () => {
    await join();
    hears([]);
    const panel = open();
    const el = screen.getByTestId('room-panel');
    expect(el.querySelector('[class*="kind"]')).toBeNull();
    for (const word of ['viewer', 'streamer', 'native', 'streaming']) {
      for (const row of [...panel.getAllByTestId('voice-row'), ...panel.getAllByTestId('person-row')]) {
        expect(row.textContent).not.toContain(word);
      }
    }
    const mine = panel.getAllByTestId('voice-row').find((r) => r.textContent?.includes('Sami'))!;
    expect(mine.textContent).toContain('You');
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit name' }));
    expect(panel.getByRole('textbox', { name: 'New name' })).toBeTruthy();
  });

  it('has the Streaming section only while something is attached', async () => {
    const room = await join({ state: { attachments: [] }, cameras: [[1], []] });
    const panel = open();
    expect(panel.queryByRole('heading', { name: /^Streaming/ })).toBeNull();
    expect(panel.queryByText('Nobody is streaming yet.')).toBeNull();
    act(() => room.cbs.onState(callState({ seq: 4 })));
    expect(panel.getByRole('heading', { name: 'Streaming · 3' })).toBeTruthy();
    expect(panel.getAllByTestId('stream-row')).toHaveLength(3);
  });

  it('has no "Start streaming here" and no "…or in the desktop app", where a room without cameras has both', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    );
    const room = await join({ state: { attachments: [] }, cameras: [[1], []] });
    const panel = open();
    expect(panel.queryByRole('button', { name: 'Start streaming here' })).toBeNull();
    expect(panel.queryByRole('link', { name: /desktop app/ })).toBeNull();
    // The same room without the capability: today's panel.
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE, attachments: [], seq: 5 })));
    expect(panel.getByRole('button', { name: 'Start streaming here' })).toBeTruthy();
    expect(panel.getByRole('link', { name: /desktop app/ })).toBeTruthy();
    expect(screen.getByTestId('voice-panel')).toBeTruthy();
    expect(panel.getByRole('heading', { name: 'Streaming · 0' })).toBeTruthy();
    expect(screen.getByTestId('room-panel').querySelector('[class*="kind"]')).not.toBeNull();
  });

  it('keeps End room for the creator, behind its confirm', async () => {
    await join({ state: { flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK | ROOM_STATE_FLAG_CREATOR } });
    const panel = open();
    fireEvent.click(panel.getByRole('button', { name: 'End room…' }));
    expect(panel.getByRole('button', { name: 'End room' })).toBeTruthy();
  });

  it('the header has People and no Voice button, which had the Voice section to open', async () => {
    const room = await join();
    const header = within(screen.getByTestId('room-header'));
    expect(header.queryByRole('button', { name: /^(Voice|In voice)/ })).toBeNull();
    expect(header.getByRole('button', { name: 'People and chat' })).toBeTruthy();
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE, seq: 5 })));
    expect(header.getByRole('button', { name: /^(Voice|In voice)/ })).toBeTruthy();
  });
});

// ---- R91 CL11 (docs/95 OD15) ---------------------------------------------------

describe('the Listening mark that others see (docs/95 OD15)', () => {
  // Joonas (participant 3, Mumble session 13) joined voice listening: the
  // bridge holds him self-muted, and the relay names him in VoiceListening.
  const listeningRoster = {
    ...VOICE_ROSTER,
    seq: 4,
    voiceRoster: VOICE_ROSTER.voiceRoster.map((e) => (e.session === 13 ? { ...e, flags: 1 } : e)),
  };
  const listening = (ids: number[]) => ({ seq: 4, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: ids });
  const NO_STREAMS = { attachments: [] };

  it('a tile says Listening instead of looking muted, and goes back when they unmute', async () => {
    const room = await join({ state: NO_STREAMS, cameras: [[1], []] });
    act(() => room.cbs.onEvent(listeningRoster));
    // A relay before CL11 sends no set: muted is all anyone can say.
    const joonas = () => within(faceOf('p3')!);
    expect(faceOf('p3')!.dataset.kind).toBe('tile');
    expect(joonas().getByLabelText('Muted')).toBeTruthy();
    expect(joonas().queryByTestId('face-listening')).toBeNull();

    act(() => room.cbs.onEvent(listening([3])));
    expect(joonas().getByTestId('face-listening').textContent).toBe('Listening');
    expect(joonas().queryByLabelText('Muted')).toBeNull();
    expect(faceOf('p3')!.dataset.listening).toBe('true');
    // Nobody else is marked.
    expect(screen.getAllByTestId('face-listening')).toHaveLength(1);
    expect(faceOf('p1')!.dataset.listening).toBeUndefined();

    // He unmutes: a new voice session, so the relay takes him out of the
    // set; the roster then says whether he is muted.
    act(() => room.cbs.onEvent(listening([])));
    expect(joonas().queryByTestId('face-listening')).toBeNull();
    expect(joonas().getByLabelText('Muted')).toBeTruthy();
    act(() => room.cbs.onEvent({ ...VOICE_ROSTER, seq: 4 }));
    expect(joonas().queryByLabelText('Muted')).toBeNull();
  });

  it('a circle in the column carries the mark on its name chip', async () => {
    const room = await join({ cameras: [[1], []] });
    act(() => room.cbs.onEvent(listeningRoster));
    act(() => room.cbs.onEvent(listening([1])));
    const aino = faceOf('p1')!;
    expect(aino.dataset.kind).toBe('bubble');
    expect(within(aino).getByLabelText('Listening')).toBeTruthy();
    expect(aino.dataset.listening).toBe('true');
    // The words are a tile's: a circle has no room for them.
    expect(within(aino).queryByTestId('face-listening')).toBeNull();
  });

  it('a RoomState clears the marks until the relay names someone again', async () => {
    const room = await join({ state: NO_STREAMS, cameras: [[1], []] });
    act(() => room.cbs.onEvent(listening([3])));
    expect(screen.getAllByTestId('face-listening')).toHaveLength(1);
    act(() => room.cbs.onState(callState({ ...NO_STREAMS, seq: 5 })));
    expect(screen.queryByTestId('face-listening')).toBeNull();
    act(() => room.cbs.onEvent({ ...listening([3]), seq: 5 }));
    expect(screen.getAllByTestId('face-listening')).toHaveLength(1);
  });

  it('your own circle keeps its own microphone mark, whatever the relay says of you', async () => {
    const room = await join({ state: NO_STREAMS, cameras: [[1], []] });
    hears([]);
    act(() => room.cbs.onEvent(listening([4])));
    const mine = within(screen.getByTestId('self-face'));
    expect(mine.queryByTestId('face-listening')).toBeNull();
    expect(mine.queryByLabelText('Listening')).toBeNull();
    act(() => useVoiceStore.getState().set({ listenOnly: true }));
    expect(mine.getByLabelText('Muted')).toBeTruthy();
  });

  it('the People panel says listening under the name, without the muted icon', async () => {
    const room = await join();
    act(() => room.cbs.onEvent(listeningRoster));
    hears([]);
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    const panel = within(screen.getByTestId('room-panel'));
    const row = () => panel.getAllByTestId('voice-row').find((r) => r.textContent?.includes('Joonas'))!;
    expect(within(row()).getByLabelText('Muted')).toBeTruthy();
    expect(panel.queryByTestId('voice-row-listening')).toBeNull();

    act(() => room.cbs.onEvent(listening([3])));
    expect(within(row()).getByTestId('voice-row-listening').textContent).toBe('listening');
    expect(within(row()).queryByLabelText('Muted')).toBeNull();
    expect(panel.getAllByTestId('voice-row-listening')).toHaveLength(1);
    // Deafened is still said: a listener who deafens hears nobody.
    act(() =>
      room.cbs.onEvent({
        ...listeningRoster,
        voiceRoster: listeningRoster.voiceRoster.map((e) => (e.session === 13 ? { ...e, flags: 3 } : e)),
      }),
    );
    expect(within(row()).getByLabelText('Deafened')).toBeTruthy();
    expect(within(row()).getByTestId('voice-row-listening')).toBeTruthy();

    act(() => room.cbs.onEvent(listening([])));
    expect(panel.queryByTestId('voice-row-listening')).toBeNull();
  });
});

describe('the Microphone popover holds what only the Voice section had (docs/95 D15)', () => {
  const openPopover = () => {
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Microphone settings' }));
    return within(screen.getByRole('dialog', { name: 'Microphone' }));
  };

  it('talk mode, threshold, noise suppression, Hear yourself, and Reset to defaults', async () => {
    localStorage.setItem('gawk:voice-noise', 'off');
    await join();
    hears([]);
    act(() => useVoiceStore.getState().set({ hearSelf: true }));
    const pop = openPopover();
    expect(pop.getByRole('radiogroup', { name: 'Talk mode' })).toBeTruthy();
    expect(pop.getByRole('slider')).toBeTruthy();
    expect(pop.getByRole('radio', { name: 'RNNoise' })).toBeTruthy();
    expect(pop.getByRole('checkbox', { name: 'Hear yourself' })).toBeTruthy();
    expect(pop.queryByRole('button', { name: 'Voice panel' })).toBeNull();
    fireEvent.click(pop.getByRole('button', { name: 'Reset to defaults' }));
    expect(useVoiceStore.getState().hearSelf).toBe(false);
  });

  it('in push to talk it has the key to hold, which only the panel had', async () => {
    await join();
    hears([]);
    act(() => useVoiceStore.getState().set({ talkMode: 'ptt' }));
    const pop = openPopover();
    expect(pop.getByRole('button', { name: 'Change the push-to-talk key' })).toBeTruthy();
  });
});

// Milestone criterion: turning a camera on or off, or a participant leaving,
// never interrupts any stream's playback.
describe('nothing the call does re-dials a stream', () => {
  it('a camera on and off, a speaker, a participant leaving, docking, a hidden camera', async () => {
    const room = await join({ mode: 'grid' });
    await waitFor(() => expect(liveStreams()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const streams = [...viewerSessions];
    act(() => room.cbs.onEvent(cameraRoster([1, 2, 3, 5])));
    act(() => room.cbs.onEvent(cameraRoster([2])));
    hears([11, 13]);
    act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_PARTICIPANT_LEFT, participant: callState().participants[0] }));
    expect(faceOf('p1')).toBeNull();
    fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Move faces to the side' }));
    fireEvent.click(within(menuOf('p2')).getByRole('menuitemcheckbox', { name: 'Hide camera for you' }));
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await flush();
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
  });
});

// ---- docs/95 OD18: your own preview goes to your own screen, once ------------

describe('you are on the stage once, on your own screen when it is a tile (OD18)', () => {
  // Sami (you) shares AAAAAA; Joonas and Elli share the other two.
  const MINE: [string, number][] = [
    ['AAAAAA', 4],
    ['BBBBBB', 3],
    ['CCCCCC', 5],
  ];
  const sharing = (opts: JoinOptions = {}) => join({ cameras: [[1, 5], MINE], ...opts });
  const selves = () => [...document.querySelectorAll<HTMLElement>('[data-testid="face"][data-self="true"]')];
  // Exactly one preview of you, and you are no other face either.
  const once = () => {
    expect(selves()).toHaveLength(1);
    expect(faceKeys().filter((k) => k === 'p4')).toEqual(['p4']);
    return selves()[0];
  };
  const onTile = (index: number) => {
    const me = once();
    expect(tileOf(index).contains(me)).toBe(true);
    expect(selfMaybe()).toBeNull();
    return me;
  };
  const inCorner = () => {
    const me = once();
    expect(self().contains(me)).toBe(true);
    expect(tiles().some((t) => t.contains(me))).toBe(false);
    return me;
  };

  it('all screens: your preview rides your screen where a sharer’s face does, with the You chip and your microphone’s state', async () => {
    await sharing({ mode: 'fit' });
    hears([]);
    act(() => useVoiceStore.getState().set({ selfMuted: true }));
    const me = onTile(1);
    const spot = me.parentElement!;
    expect(spot.dataset.testid).toBe('tile-face-spot');
    // Elli's face on her screen: the same place, size and drag.
    const hers = faceOf('p5')!.parentElement!;
    expect([spot.dataset.x, spot.dataset.y, spot.dataset.movable]).toEqual([hers.dataset.x, hers.dataset.y, hers.dataset.movable]);
    expect(spot.style.getPropertyValue('--face')).toBe(hers.style.getPropertyValue('--face'));
    expect(me.textContent).toContain('You');
    expect(within(me).getByLabelText('Muted')).toBeTruthy();
    // It is not a control: no menu of its own.
    expect(within(me).queryByRole('button')).toBeNull();
    // Nobody else's circle is you, and the column does not hold you.
    expect(columnKeys()).not.toContain('p4');
  });

  it('it stays when the controls fade, and nothing moves when someone speaks', async () => {
    await sharing({ mode: 'fit' });
    const boxes = () => JSON.stringify([tiles().map((t) => t.style.cssText), onTile(1).parentElement!.style.cssText]);
    const before = boxes();
    hears([11, 13]);
    expect(boxes()).toBe(before);
    vi.useFakeTimers();
    fireEvent.pointerMove(window);
    act(() => vi.advanceTimersByTime(3100));
    expect(screen.getByTestId('room-footer').className).toMatch(/footerHidden/);
    expect(boxes()).toBe(before);
    expect(onTile(1).closest('[class*="chromeHidden"]')).toBeNull();
  });

  // docs/95 OD19: was "you are the corner circle on it".
  it('one big with your screen big: your preview rides it, in the top right, beside the thumbnails', async () => {
    await sharing({ mode: 'fit' });
    fireEvent.click(tileOf(1));
    expect(tileOf(1).dataset.variant).toBe('focus');
    const spot = onTile(1).parentElement!;
    expect([spot.dataset.x, spot.dataset.y, spot.dataset.movable]).toEqual(['1', '0', 'true']);
    expect(tileOf(1).closest('[data-thumbs]')!.getAttribute('data-thumbs')).toBe('right');
  });

  it('one big with someone else’s screen big: yours is a thumbnail, and you are the corner circle', async () => {
    await sharing({ mode: 'fit' });
    fireEvent.click(tileOf(2));
    expect(tileOf(1).dataset.variant).toBe('small');
    inCorner();
    screens(ALL_SCREENS_LABEL);
    onTile(1);
  });

  it('docked: the sharers’ faces leave their screens, and yours goes back to the corner, not into the column', async () => {
    await sharing({ mode: 'fit' });
    fireEvent.click(within(menuOf('p5')).getByRole('menuitem', { name: 'Move faces to the side' }));
    inCorner();
    expect(columnKeys()).not.toContain('p4');
    fireEvent.click(within(menuOf('p5')).getByRole('menuitem', { name: 'Put faces on streams' }));
    onTile(1);
  });

  it('you are the only sharer: one screen fills the window, and your preview rides it, with no thumbnails to stand beside', async () => {
    await sharing({ mode: 'fit', state: { attachments: [STREAMS[0]] } });
    expect(tileOf(1).dataset.variant).toBe('focus');
    onTile(1);
    expect(tileOf(1).closest('[data-thumbs]')).toBeNull();
  });

  it('your screen is not shown (What to show → None): the corner circle', async () => {
    await sharing({ mode: 'fit' });
    fireEvent.click(screen.getByRole('button', { name: /^What to show:/ }));
    fireEvent.click(screen.getByRole('radio', { name: /None/ }));
    inCorner();
  });

  it('you stop sharing: the corner circle is back; you start: it goes to your screen', async () => {
    const room = await sharing({ mode: 'fit' });
    onTile(1);
    act(() => room.cbs.onEvent(cameraRoster([1, 5], [['BBBBBB', 3], ['CCCCCC', 5]])));
    act(() => room.cbs.onState(callState({ attachments: STREAMS.slice(1), seq: 9 })));
    inCorner();
    act(() => room.cbs.onState(callState({ seq: 10 })));
    act(() => room.cbs.onEvent({ ...cameraRoster([1, 5], MINE), seq: 10 }));
    onTile(1);
  });

  it('not sharing, in every layout: the corner circle', async () => {
    await join({ mode: 'fit' });
    inCorner();
    fireEvent.click(tileOf(2));
    inCorner();
    act(() => roomSessions[0].cbs.onState(callState({ attachments: [], seq: 9 })));
    inCorner();
  });

  it('no circle of someone else is placed where your preview is, and the corner you left is theirs to use', async () => {
    vi.stubGlobal('innerWidth', 1920);
    vi.stubGlobal('innerHeight', 1080);
    // Four screens fill 1920×1080: the circles stand over the left edge.
    const four = [...STREAMS, { broadcastId: 'DDDDDD', label: 'Otso', live: true, viewerCount: 1 }];
    await join({ mode: 'fit', state: { attachments: four }, cameras: [[1, 5], [...MINE, ['DDDDDD', 6]]] });
    const px = (v: string) => parseFloat(v);
    const mine = tileOf(1);
    // Your preview starts in the top right of your screen (docs/95 OD19):
    // the column on the left edge is nowhere near it…
    const right = px(mine.style.left) + px(mine.style.width);
    for (const w of within(people()).getAllByTestId('face-drag')) expect(px(w.style.left) + px(w.style.width)).toBeLessThan(right - 300);
    // …and keeps off the left-hand screens' labels.
    for (const w of within(people()).getAllByTestId('face-drag')) {
      const y = px(w.style.top);
      for (const t of [tileOf(1), tileOf(3)]) {
        const label = Math.max(px(t.style.top) + 10, 72);
        expect(y + px(w.style.height) + 12 <= label - 8 || y >= label + 32 + 8).toBe(true);
      }
    }
  });

  describe('on a phone held upright with several screens', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
      vi.stubGlobal('innerWidth', 390);
      vi.stubGlobal('innerHeight', 844);
    });
    const tabs = () => within(screen.getByTestId('phone-screen-tabs')).getAllByRole('tab');

    it('your screen’s tab: your preview is on the screen; another’s tab: the corner circle; and back', async () => {
      await sharing();
      expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['1']);
      const me = onTile(1);
      expect(me.textContent).toContain('You');
      expect(me.parentElement!.dataset.movable).toBeUndefined();
      // You are not among the tiles below.
      expect(faceKeys(screen.getByTestId('phone-people'))).not.toContain('p4');
      fireEvent.click(tabs()[1]);
      inCorner();
      fireEvent.click(tabs()[0]);
      onTile(1);
    });

    it('one screen, yours: your preview rides it on its page, and is the corner circle on the people page', async () => {
      await sharing({ state: { attachments: [STREAMS[0]] } });
      const me = onTile(1);
      expect(me.parentElement!.style.getPropertyValue('--face')).toBe('60px');
      fireEvent.click(screen.getByRole('tab', { name: 'People' }));
      inCorner();
      fireEvent.click(screen.getByRole('tab', { name: 'Stream' }));
      onTile(1);
    });
  });
});

// ---- CL13 on a phone (docs/95 §5.5; canvas board S3) -------------------------

describe('several screens on a phone held upright (CL13)', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('innerHeight', 844);
  });
  const root = () => screen.getByTestId('room-footer').parentElement!;
  const tabs = () => within(screen.getByTestId('phone-screen-tabs')).getAllByRole('tab');
  const swipe = (target: Element, fromX: number, toX: number) => {
    fireEvent.pointerDown(target, { button: 0, pointerId: 7, clientX: fromX, clientY: 150 });
    fireEvent.pointerUp(target, { pointerId: 7, clientX: toX, clientY: 154 });
  };

  it('one screen at a time under the header at its own shape, a tab per screen, and the faces below it', async () => {
    await join();
    expect(root().dataset.phonePage).toBe('screens');
    // One tile, the first screen's, as a 16:9 box under the header.
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['1']);
    const tile = tileOf(1);
    expect([tile.style.left, tile.style.top, tile.style.width, tile.style.height]).toEqual(['0px', '56px', '390px', '219px']);
    await waitFor(() => expect(liveStreams()).toEqual(['AAAAAA']));
    // The tabs, right under it.
    expect(tabs().map((t) => t.textContent)).toEqual(STREAMS.map((s) => s.label));
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(screen.getByRole('tablist', { name: 'Shared screens' })).toBeTruthy();
    expect(screen.getByTestId('phone-screen-tabs').style.top).toBe('283px');
    expect(screen.getByText('Swipe the screen to switch. Turn the phone to fill it.')).toBeTruthy();
    // Everyone else as tiles below, sharers included; you are the circle.
    const page = screen.getByTestId('phone-people');
    expect(page.dataset.under).toBe('true');
    expect(page.style.getPropertyValue('--faces-top')).toBe('353px');
    // Five others in two rows of two: three of them and "+2".
    expect(faceKeys(page)).toEqual(['p1', 'p2', 'p3']);
    expect(screen.getByTestId('face-more').textContent).toContain('+2');
    expect(within(page).getAllByTestId('face').every((f) => f.dataset.kind === 'tile')).toBe(true);
    expect(faceKeys(self())).toEqual(['p4']);
    // No second page, no dots, no floating speaker, no "Back to" line.
    expect(screen.queryByTestId('page-dots')).toBeNull();
    expect(screen.queryByTestId('phone-speaker')).toBeNull();
    expect(screen.queryByText(/^Back to/)).toBeNull();
  });

  it('a tab shows its screen, and only that one holds a media session', async () => {
    await join();
    fireEvent.click(tabs()[2]);
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['3']);
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
    await waitFor(() => expect(liveStreams()).toEqual(['CCCCCC']));
    // The device's own "one big or all" choice is not touched by a tab.
    expect(localStorage.getItem('gawk:call-screens')).toBe('one');
  });

  it('a sideways swipe on the screen goes to the next one and back, stopping at the ends; a swipe on the faces does nothing', async () => {
    await join();
    swipe(tileOf(1), 300, 80);
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['2']);
    swipe(tileOf(2), 300, 80);
    swipe(tileOf(3), 300, 80);
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['3']);
    swipe(tileOf(3), 80, 300);
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['2']);
    swipe(screen.getByTestId('phone-people'), 300, 80);
    expect(tiles().map((t) => t.dataset.broadcastIndex)).toEqual(['2']);
  });

  it('the faces that do not fit are behind "+N"; nothing moves when someone speaks', async () => {
    const room = await join();
    act(() =>
      room.cbs.onEvent({
        ...VOICE_ROSTER,
        seq: 4,
        voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 16, kind: VOICE_ROSTER.voiceRoster[0].kind, participantId: 6, flags: 0, name: 'Otso [web]' }],
      }),
    );
    const page = screen.getByTestId('phone-people');
    // Six others, four places: three people and "+3".
    expect(within(page).getAllByTestId('face')).toHaveLength(3);
    expect(screen.getByTestId('face-more').textContent).toContain('+3');
    const before = [tileOf(1).style.cssText, page.style.cssText, screen.getByTestId('phone-screen-tabs').style.cssText];
    hears([11]);
    expect(faceOf('p1')!.dataset.speaking).toBe('true');
    expect([tileOf(1).style.cssText, page.style.cssText, screen.getByTestId('phone-screen-tabs').style.cssText]).toEqual(before);
  });

  it('one screen keeps the two pages it had', async () => {
    await join({ state: { attachments: [STREAMS[0]] } });
    expect(root().dataset.phonePage).toBe('stream');
    expect(screen.queryByTestId('phone-screen-tabs')).toBeNull();
    // Its dots are thumb-sized targets (moved here from the bar's test,
    // whose three screens are the screens page now).
    expect(screen.getByTestId('page-dots').style.getPropertyValue('--touch-target')).toBe('44px');
    expect(tileOf(1).style.top).toBe('');
  });

  it('on its side the phone keeps the full-window screen and its two pages', async () => {
    vi.stubGlobal('innerWidth', 700);
    vi.stubGlobal('innerHeight', 390);
    await join();
    expect(root().dataset.phonePage).toBe('stream');
    expect(screen.queryByTestId('phone-screen-tabs')).toBeNull();
    expect(tiles()).toHaveLength(3);
  });
});

// ---- CM6: the phone (docs/93 OD9, OD12, OD23; canvas board P3) --------------

describe('at phone width', () => {
  beforeEach(() => vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY])));

  const root = () => screen.getByTestId('room-footer').parentElement!;
  const swipe = (fromX: number, toX: number, dy = 6, target: Element = root()) => {
    fireEvent.pointerDown(target, { button: 0, pointerId: 7, clientX: fromX, clientY: 300 });
    fireEvent.pointerUp(target, { pointerId: 7, clientX: toX, clientY: 300 + dy });
  };
  const tab = (name: 'Stream' | 'People') => screen.getByRole('tab', { name });
  const once = () => {
    const keys = faceKeys();
    expect(new Set(keys).size).toBe(keys.length);
    return keys;
  };

  it('the room is Focus only, as two pages: the stream page first, with a visible indicator', async () => {
    await join({ mode: 'grid' });
    expect(root().dataset.mode).toBe('focus');
    expect(root().dataset.phonePage).toBe('stream');
    const dots = screen.getByRole('tablist', { name: 'Pages' });
    expect(within(dots).getAllByRole('tab').map((t) => t.getAttribute('aria-label'))).toEqual(['Stream', 'People']);
    expect(tab('Stream').getAttribute('aria-selected')).toBe('true');
    expect(tab('People').getAttribute('aria-selected')).toBe('false');
    // No desktop column and no people page: the stream has the screen.
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(screen.queryByTestId('phone-people')).toBeNull();
    // The thumbnails keep their phone size and carry their streamers' faces.
    expect(root().style.getPropertyValue('--strip-w')).toBe('');
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    expect(faceOf('p5')!.parentElement!.style.getPropertyValue('--face')).toBe('34px');
  });

  it('the stream page floats one face over the stream: the current speaker', async () => {
    await join();
    expect(screen.queryByTestId('phone-speaker')).toBeNull();
    hears([11]);
    const speaker = screen.getByTestId('phone-speaker');
    expect(faceKeys(speaker)).toEqual(['p1']);
    expect(speaker.style.getPropertyValue('--bubble')).toBe('60px');
    once();
  });

  // docs/95 D9 (replacing mobile review F10's fallback): was "the stream
  // page shows your own camera in the bubble while no one speaks". Your own
  // circle is what shows you yourself now; the floating bubble is only ever
  // whoever is talking.
  it('the speaker’s bubble never falls back to you: your own circle is there instead, on both pages', async () => {
    await join({ cameras: [[4]] });
    expect(screen.queryByTestId('phone-speaker')).toBeNull();
    expect(faceKeys(self())).toEqual(['p4']);
    expect(self().dataset.phone).toBe('true');
    expect(self().style.getPropertyValue('--bubble')).toBe('60px');
    expect(faceOf('p4', self())!.dataset.video).toBe('true');
    // Talking yourself does not put you in the speaker's bubble either.
    hears([], true);
    expect(screen.queryByTestId('phone-speaker')).toBeNull();
    expect(faceOf('p4', self())!.dataset.speaking).toBe('true');
    hears([11]);
    expect(faceKeys(screen.getByTestId('phone-speaker'))).toEqual(['p1']);
    expect(faceKeys(self())).toEqual(['p4']);
    fireEvent.click(tab('People'));
    expect(faceKeys(self())).toEqual(['p4']);
    expect(faceKeys(screen.getByTestId('phone-people'))).not.toContain('p4');
    // Above the bottom sheet while it is open, as the bar is.
    expect(self().dataset.raised).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(self().dataset.raised).toBe('true');
  });

  // Mobile review F10: the people page's tiles grow into the free height,
  // and the way back names where it goes.
  it('the people page sizes its tiles to the room and names the way back', async () => {
    await join();
    fireEvent.click(tab('People'));
    await flush();
    const page = screen.getByTestId('phone-people');
    expect(Number.parseInt(page.style.getPropertyValue('--phone-tile'), 10)).toBeGreaterThan(PHONE_TILE_HEIGHT_PX);
    const back = within(page).getByRole('button', { name: /^Back to / });
    expect(back.textContent?.trim()).toMatch(/^Back to /);
  });

  it('a swipe to the left shows the people page, one to the right the stream again', async () => {
    await join();
    swipe(320, 60);
    expect(root().dataset.phonePage).toBe('people');
    expect(tab('People').getAttribute('aria-selected')).toBe('true');
    const page = screen.getByTestId('phone-people');
    // Everyone else on the stage is a tile, streamers included, under a
    // screen icon. You are not among them (docs/95 D9).
    expect(faceKeys(page)).toEqual(['p1', 'p2', 'p3', 'p5', 'm20']);
    expect(within(page).getAllByTestId('face').every((f) => f.dataset.kind === 'tile')).toBe(true);
    expect(within(faceOf('p2')!).getByLabelText('Streaming')).toBeTruthy();
    expect(within(faceOf('p1')!).queryByLabelText('Streaming')).toBeNull();
    once();
    swipe(60, 320);
    expect(root().dataset.phonePage).toBe('stream');
    expect(screen.queryByTestId('phone-people')).toBeNull();
  });

  it('a short move, a mostly vertical one, or one that starts on a slider is not a swipe', async () => {
    await join();
    swipe(320, 290);
    expect(root().dataset.phonePage).toBe('stream');
    swipe(320, 200, 400);
    expect(root().dataset.phonePage).toBe('stream');
    fireEvent.click(screen.getByRole('button', { name: /^Master volume/ }));
    swipe(320, 60, 6, screen.getByRole('slider', { name: 'Master volume' }));
    expect(root().dataset.phonePage).toBe('stream');
  });

  it('the indicator can be tapped, and driven from the keyboard', async () => {
    await join();
    fireEvent.click(tab('People'));
    expect(root().dataset.phonePage).toBe('people');
    expect(tab('People').tabIndex).toBe(0);
    expect(tab('Stream').tabIndex).toBe(-1);
    fireEvent.keyDown(tab('People'), { key: 'ArrowLeft' });
    expect(root().dataset.phonePage).toBe('stream');
    expect(document.activeElement).toBe(tab('Stream'));
    fireEvent.keyDown(tab('Stream'), { key: 'ArrowRight' });
    expect(root().dataset.phonePage).toBe('people');
    // The people page's own way back says where it goes (mobile review F10).
    fireEvent.click(screen.getByRole('button', { name: 'Back to Mika' }));
    expect(root().dataset.phonePage).toBe('stream');
  });

  it('a face on the page that is not showing holds no session, and paging re-dials no stream (D20)', async () => {
    await join();
    await flush();
    // The stream page: the big screen's sharer's face and the thumbnail's.
    expect(liveFaces()).toEqual(['CAM002', 'CAM005']);
    const streams = [...viewerSessions];
    fireEvent.click(tab('People'));
    await flush();
    expect(liveFaces()).toEqual(['CAM001', 'CAM002', 'CAM005']);
    fireEvent.click(tab('Stream'));
    await flush();
    expect(liveFaces()).toEqual(['CAM002', 'CAM005']);
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
  });

  it('with nobody streaming there is one page, the people, and nothing to swipe to', async () => {
    await join({ state: { attachments: [] }, cameras: [[1], []] });
    expect(root().dataset.phonePage).toBe('people');
    expect(screen.queryByRole('tablist', { name: 'Pages' })).toBeNull();
    expect(faceKeys(screen.getByTestId('phone-people'))).toEqual(['p1', 'p3', 'm20']);
    expect(screen.queryByRole('button', { name: /^Focus / })).toBeNull();
    swipe(60, 320);
    expect(root().dataset.phonePage).toBe('people');
  });

  it('with nobody on the stage there is one page, the stream', async () => {
    await join({ voice: false, cameras: [[], []] });
    expect(root().dataset.phonePage).toBe('stream');
    expect(screen.queryByRole('tablist', { name: 'Pages' })).toBeNull();
  });

  describe('the visible-face limit (OD12)', () => {
    it('plays at most the limit of cameras, the speaker’s first; the rest are initials behind "+N"', async () => {
      expect(PHONE_VISIBLE_FACES).toBe(4);
      const room = await join({ cameras: [[1, 2, 3, 4, 5, 6]] });
      fireEvent.click(tab('People'));
      await flush();
      const page = screen.getByTestId('phone-people');
      expect(page.querySelectorAll('[data-testid="face"][data-video="true"]')).toHaveLength(4);
      // docs/95 D9: you are not on the page, so the limit's four are other
      // people's cameras and "+N" does not count you.
      expect(faceKeys(page)).toEqual(['p1', 'p2', 'p3', 'p5', 'm20']);
      const more = screen.getByTestId('face-more');
      expect(more.textContent).toBe('O+1');
      expect(more.getAttribute('aria-label')).toBe('1 more person: open People');
      expect(liveFaces()).toHaveLength(4); // your own circle is the local track
      // Otso speaks: his camera comes first, and the last one in makes room.
      act(() =>
        room.cbs.onEvent({
          ...VOICE_ROSTER,
          voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 16, kind: VOICE_ROSTER.voiceRoster[0].kind, participantId: 6, flags: 0, name: 'Otso [web]' }],
        }),
      );
      hears([16]);
      expect(faceKeys(page)).toContain('p6');
      expect(faceOf('p6')!.dataset.video).toBe('true');
      expect(page.querySelectorAll('[data-testid="face"][data-video="true"]')).toHaveLength(4);
      fireEvent.click(screen.getByTestId('face-more'));
      expect(screen.getByTestId('room-panel-wrap')).toBeTruthy();
    });

    it('does not apply above phone width', async () => {
      vi.stubGlobal('matchMedia', stubMatchMedia([]));
      vi.stubGlobal('innerHeight', 2000);
      await join({ state: { attachments: [] }, cameras: [[1, 2, 3, 4, 5, 6], []] });
      expect(document.querySelectorAll('[data-testid="face"][data-video="true"]')).toHaveLength(6);
      expect(screen.queryByTestId('face-more')).toBeNull();
    });
  });

  describe('the call bar and the footer', () => {
    it('are both on screen, the bar on the band above the footer, and above the sheet when it is open', async () => {
      await join();
      const band = callBar().parentElement!;
      expect(band.dataset.narrow).toBe('true');
      expect(band.dataset.raised).toBeUndefined();
      expect(screen.getByTestId('room-footer')).toBeTruthy();
      expect(screen.queryByTestId('voice-dock')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
      expect(band.dataset.raised).toBe('true');
    });

    // docs/95 D10: Leave is in the bar, so the fullest bar every phone holds
    // is the microphone, Camera and its caret, Share screen, Deafen, Leave.
    // Switch camera, which was the sixth, is drawn only where a seventh
    // fits; it is in the Camera popover on every phone.
    it('every control is a 44 px target, and the fullest bar fits the narrowest phone', async () => {
      h.camera.facing = 'user';
      vi.stubGlobal('innerWidth', NARROWEST_PHONE_PX);
      await join();
      hears([]);
      await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
      await waitFor(() => expect(screen.getByTestId('camera-button').getAttribute('aria-pressed')).toBe('true'));
      const controls = within(callBar()).getAllByRole('button');
      expect(controls.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual([
        'Mute microphone',
        'Turn camera off',
        'Camera settings',
        'Share screen',
        'Deafen',
        'Leave',
      ]);
      expect(controls.length).toBeLessThanOrEqual(PHONE_BAR_MAX_CONTROLS);
      // Switch camera is one tap further, in the Camera popover.
      fireEvent.click(within(callBar()).getByRole('button', { name: 'Camera settings' }));
      expect(within(screen.getByTestId('camera-popover')).getByRole('button', { name: 'Switch camera' })).toBeTruthy();
      expect(callBar().style.getPropertyValue('--touch-target')).toBe('44px');
      // Three screens on a phone held upright: the tabs are the page's
      // indicator (CL13); the two pages' dots are checked with one screen.
      expect(screen.getByTestId('phone-screen-tabs').style.getPropertyValue('--touch-target')).toBe('44px');
      expect(phoneBarWidthPx(PHONE_BAR_MAX_CONTROLS)).toBeLessThanOrEqual(NARROWEST_PHONE_PX - 2 * BAR_MARGIN_PX);
      // The stylesheet sizes each from that one token.
      const css = readFileSync(resolve(__dirname, 'stage/stage.module.css'), 'utf8');
      const rule = (selector: string) => {
        const at = css.indexOf(`\n${selector} {`);
        expect(at).toBeGreaterThan(-1);
        return css.slice(at, css.indexOf('}', at));
      };
      expect(rule('.cb.cb')).toContain('height: var(--touch-target, 44px)');
      expect(rule('.cb.cb')).toContain('min-width: var(--touch-target, 44px)');
      expect(rule(".barBand[data-narrow='true'] .caret.caret")).toContain('width: var(--touch-target, 44px)');
      expect(rule('.caret.caret')).toContain('height: var(--touch-target, 44px)');
      expect(rule('.pageTab')).toContain('min-width: var(--touch-target, 44px)');
      expect(rule('.pageTab')).toContain('min-height: var(--touch-target, 44px)');
      expect(rule('.phoneBack')).toContain('min-height: var(--touch-target, 44px)');
    });

    it('a phone wide enough for a seventh control has Switch camera in the bar', async () => {
      h.camera.facing = 'user';
      vi.stubGlobal('innerWidth', 390);
      await join();
      hears([]);
      await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
      await waitFor(() => expect(screen.getByTestId('switch-camera')).toBeTruthy());
      expect(within(callBar()).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual([
        'Mute microphone',
        'Turn camera off',
        'Camera settings',
        'Switch camera',
        'Share screen',
        'Deafen',
        'Leave',
      ]);
      expect(phoneBarWidthPx(PHONE_BAR_MAX_CONTROLS + 1)).toBeLessThanOrEqual(390 - 2 * BAR_MARGIN_PX);
    });

    // docs/95 D15: the panel's Voice section, where a phone's microphone
    // settings were, is gone in a room with cameras; the bar has no room for
    // the caret, so ⋮ opens the same popover.
    it('the microphone’s settings open from ⋮, the bar having no room for their caret', async () => {
      await join();
      hears([]);
      expect(within(callBar()).queryByRole('button', { name: 'Microphone settings' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Microphone settings…' }));
      const pop = screen.getByRole('dialog', { name: 'Microphone' });
      expect(callBar().contains(pop)).toBe(true);
      expect(within(pop).getByRole('radiogroup', { name: 'Talk mode' })).toBeTruthy();
    });

    it('the footer has no Leave and no layout segment; the bar’s Leave is the way out', async () => {
      await join();
      const footer = within(screen.getByTestId('room-footer'));
      expect(footer.queryByRole('button', { name: 'Leave' })).toBeNull();
      expect(footer.queryByRole('radiogroup')).toBeNull();
      fireEvent.click(within(callBar()).getByRole('button', { name: 'Leave' }));
      expect(screen.getByTestId('call-left')).toBeTruthy();
    });

    it('in push to talk the hold button is the microphone', async () => {
      await join();
      act(() => useVoiceStore.getState().set({ phase: 'connected', listenOnly: false, ownSession: 14, talkMode: 'ptt' }));
      const bar = within(callBar());
      expect(bar.getByRole('button', { name: /Hold/ })).toBeTruthy();
      expect(bar.queryByRole('button', { name: 'Mute microphone' })).toBeNull();
      expect(bar.queryByRole('button', { name: 'Microphone settings' })).toBeNull();
    });
  });

  it('Switch camera goes front to back inside the one publisher session', async () => {
    h.camera.facing = 'user';
    const room = await join();
    expect(screen.queryByTestId('switch-camera')).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await waitFor(() => expect(screen.getByTestId('switch-camera')).toBeTruthy());
    expect(cams).toHaveLength(1);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Switch camera' })));
    await waitFor(() => expect(cams).toHaveLength(2));
    expect(cams[0].stopped).toBe(1);
    expect(cams[1].choice).toMatchObject({ facing: 'environment' });
    // No new camera was asked for: the same start, no stop.
    expect(room.sent.filter((c) => c === 'cameraStart')).toHaveLength(1);
    expect(room.sent).not.toContain('cameraStop');
    expect(screen.getByTestId('camera-button').getAttribute('aria-pressed')).toBe('true');
  });

  it('a camera that does not say which way it faces has nothing to switch', async () => {
    await join();
    await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
    await waitFor(() => expect(cams).toHaveLength(1));
    expect(screen.queryByTestId('switch-camera')).toBeNull();
  });

  it('a room without cameras is today’s phone room: the thumb bar, no pages', async () => {
    await join({ state: { caps: ROOM_CAP_VOICE } });
    expect(root().dataset.phonePage).toBeUndefined();
    expect(screen.queryByRole('tablist', { name: 'Pages' })).toBeNull();
    expect(screen.queryByTestId('call-bar')).toBeNull();
    hears([]);
    expect(screen.getByTestId('voice-dock')).toBeTruthy();
    swipe(320, 60);
    expect(screen.queryByTestId('phone-people')).toBeNull();
  });
});
