// @vitest-environment jsdom
//
// The call in the room view (R89 CM5, docs/93 §5.5, §5.6): one test per row
// of §5.5's table and per rule under it, the call bar, the face menu and the
// join card, with the room session, every stream's and every face's media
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

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useCameraStore } from './camera/cameraStore';
import { CAMERA_NOTICE } from './camera/cameraCopy';
import { acceptCurrentTerms, hasAcceptedCurrentTerms } from '../terms/acceptance';
import { useVoiceStore } from './voice/voiceStore';
import { VOICE_NOTICE } from './voice/voiceCopy';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_EVENT_ATTACHMENT_ADDED,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_STATE_FLAG_DYNAMIC,
  VOICE_STATE_FLAG_CONNECTED,
  type RoomState,
} from '../../transport/wire';
import { STREAMS, VOICE_ROSTER, callState, cameraRoster, faceKeys, faceOf, stubMatchMedia } from './stage/callTestKit';
import {
  BAR_MARGIN_PX,
  BUBBLE_PX,
  COLUMN_BOTTOM_PX,
  COLUMN_GAP_PX,
  COLUMN_TOP_PX,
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
const layout = (name: 'Grid' | 'Fit' | 'Focus') => fireEvent.click(screen.getByRole('radio', { name }));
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
  mode?: 'grid' | 'fit' | 'focus';
}

async function join({ state, voice = true, cameras = [], mode = 'focus' }: JoinOptions = {}) {
  localStorage.setItem('gawk:nickname', 'Sami');
  localStorage.setItem('gawk:room-mode', mode);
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

// The People panel's join card. Since R91 (docs/95 D6) joining a room with
// cameras joins voice, so the card is reached by leaving voice in the panel;
// the call bar's Join voice no longer opens it. The room's commands so far
// are forgotten, so a test's own VoiceJoin is the one it waits for.
function openJoinCard() {
  fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Leave voice' }));
  roomSessions[0].sent.length = 0;
  return within(screen.getByTestId('join-card'));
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
  vi.useRealTimers();
});

describe('§5.5 row 1: no stream', () => {
  const NO_STREAMS = { attachments: [] };

  it('people fill the stage as tiles: everyone in voice and everyone with a camera on, nobody else', async () => {
    await join({ state: NO_STREAMS, cameras: [[1, 2, 5], []] });
    expect(people().dataset.shape).toBe('tiles');
    expect(columnKeys()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'm20']);
    expect(screen.getAllByTestId('face').every((f) => f.dataset.kind === 'tile')).toBe(true);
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

  it('the layout segment is dimmed, and the empty-room card is not over the people', async () => {
    await join({ state: NO_STREAMS, cameras: [[1], []] });
    expect(screen.getByRole('radiogroup', { name: 'Layout' }).dataset.dim).toBe('true');
    expect(screen.queryByText('Nobody is streaming yet')).toBeNull();
  });

  it('with nobody on the stage either, the room is the empty room it was', async () => {
    await join({ state: NO_STREAMS, voice: false, cameras: [[], []] });
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
  });
});

describe('§5.5 row 2: streams, Focus', () => {
  it('the left column floats over the focused stream: its owner with a screen icon, and everyone not streaming', async () => {
    await join();
    expect(people().dataset.shape).toBe('bubbles');
    expect(columnKeys()).toEqual(['p1', 'p2', 'p4', 'm20']);
    expect(screen.getAllByTestId('face').filter((f) => f.dataset.kind === 'bubble')).toHaveLength(4);
    expect(within(faceOf('p2')!).getByLabelText('Streaming')).toBeTruthy();
    expect(within(faceOf('p1')!).queryByLabelText('Streaming')).toBeNull();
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
    // Elli's stream is the focused one now: she stands in the column with a
    // screen icon, and Mika's face rides his thumbnail.
    expect(columnKeys()).toEqual(['p1', 'p4', 'p5', 'm20']);
    expect(within(faceOf('p5')!).getByLabelText('Streaming')).toBeTruthy();
    expect(faceKeys(tileOf(1))).toEqual(['p2']);
  });

  it('the sizes are the ones the design names: 136 and 84 px bubbles, 216×122 thumbnails', async () => {
    await join();
    expect(people().style.getPropertyValue('--bubble')).toBe('84px');
    expect(people().style.getPropertyValue('--speaker-bubble')).toBe('136px');
    const root = people().parentElement!;
    expect(root.style.getPropertyValue('--strip-w')).toBe('216px');
    expect(root.style.getPropertyValue('--strip-h')).toBe('122px');
  });

  it('the speaker’s bubble is enlarged, and only the speaker’s (D16, OD19)', async () => {
    await join();
    hears([]);
    expect(screen.getAllByTestId('face').some((f) => f.dataset.large === 'true')).toBe(false);
    hears([11]);
    expect(faceOf('p1')!.dataset.large).toBe('true');
    expect(faceOf('p1')!.dataset.speaking).toBe('true');
    expect(faceOf('p4')!.dataset.large).toBeUndefined();
    expect(faceOf('p4')!.dataset.speaking).toBe('false');
    // Your own speaking is the local "talking".
    hears([], true);
    expect(faceOf('p4')!.dataset.large).toBe('true');
    expect(faceOf('p1')!.dataset.large).toBeUndefined();
  });
});

describe('§5.5 row 3: streams, Grid and Fit', () => {
  for (const mode of ['grid', 'fit'] as const) {
    it(`${mode}: each streamer’s face sits on their own tile, and everyone else is in a gutter that covers no stream`, async () => {
      await join({ mode });
      expect(columnKeys()).toEqual(['p1', 'p4', 'm20']);
      expect(faceKeys(tileOf(1))).toEqual(['p2']);
      expect(faceKeys(tileOf(3))).toEqual(['p5']);
      expect(faceOf('p2')!.dataset.kind).toBe('corner');
      // D27: it grows with the tile, from 72 px to at most 144 px, and starts
      // in the bottom left.
      const spot = faceOf('p2')!.parentElement!;
      expect(spot.style.getPropertyValue('--face')).toBe(tileFaceCss());
      expect(tileFaceCss()).toBe('clamp(72px, 20cqmin, 144px)');
      expect([spot.dataset.x, spot.dataset.y]).toEqual(['0', '1']);
      // The stage gives up the gutter: 170 px.
      const stage = tileOf(1).parentElement!;
      expect(stage.dataset.gutter).toBe('true');
      expect(stage.parentElement!.style.getPropertyValue('--gutter-w')).toBe('170px');
    });
  }

  it('the gutter is not reserved when nobody on the stage is not streaming', async () => {
    // Nobody in voice; only the streamers have cameras. Otso is watching.
    await join({ mode: 'grid', voice: false, cameras: [[2, 5]] });
    expect(tileOf(1).parentElement!.dataset.gutter).toBeUndefined();
    expect(screen.queryByTestId('stage-people')).toBeNull();
    expect(faceKeys()).toEqual(['p2', 'p5']);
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

  it('docked (OD4): one switch moves every streamer’s face to the gutter with a screen icon, remembered per device', async () => {
    await join({ mode: 'grid' });
    fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Move faces to the side' }));
    expect(screen.queryAllByTestId('tile-face')).toHaveLength(0);
    expect(columnKeys()).toEqual(['p1', 'p2', 'p4', 'p5', 'm20']);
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
  it('Grid ⇄ Focus moves only streams: the left column stays, and nothing re-dials', async () => {
    await join({ mode: 'grid' });
    const aino = faceOf('p1')!;
    const list = aino.parentElement!;
    const streams = [...viewerSessions];
    const ainoSession = faceSessions.find((s) => s.id === 'CAM001')!;
    layout('Focus');
    expect(faceOf('p1')).toBe(aino);
    expect(aino.parentElement).toBe(list);
    expect(people().dataset.shape).toBe('bubbles');
    layout('Grid');
    expect(faceOf('p1')).toBe(aino);
    await flush();
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
    expect(ainoSession.stopped).toBe(false);
  });

  it('a streamer’s face travels with their stream', async () => {
    await join({ mode: 'grid' });
    expect(faceKeys(tileOf(3))).toEqual(['p5']);
    layout('Focus');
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
        // Nothing else animates: a speaker, a layout switch.
        animate.mockClear();
        hears([11]);
        layout('Grid');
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
    // Room for two bubbles in Grid: one person and "+N".
    const short = COLUMN_TOP_PX + COLUMN_BOTTOM_PX + 2 * BUBBLE_PX + COLUMN_GAP_PX;

    it('a column shows what fits the stage height; the rest collapse into "+N", which opens the People panel', async () => {
      vi.stubGlobal('innerHeight', short);
      await join({ mode: 'grid' });
      expect(columnKeys()).toEqual(['p1']);
      const more = screen.getByTestId('face-more');
      expect(more.textContent).toBe('+2');
      expect(more.getAttribute('aria-label')).toBe('2 more people: open People');
      expect(screen.queryByTestId('room-panel-wrap')).toBeNull();
      fireEvent.click(more);
      expect(screen.getByTestId('room-panel-wrap')).toBeTruthy();
    });

    it('a speaker is promoted into the visible set', async () => {
      vi.stubGlobal('innerHeight', short);
      await join({ mode: 'grid' });
      hears([20]);
      expect(columnKeys()).toEqual(['m20']);
      expect(screen.getByTestId('face-more').textContent).toBe('+2');
      // A face that left the screen closed its session (D20).
      await flush();
      expect(liveFaces()).not.toContain('CAM001');
    });

    it('everyone shows when the stage is tall enough', async () => {
      vi.stubGlobal('innerHeight', 2000);
      await join({ mode: 'grid' });
      expect(columnKeys()).toEqual(['p1', 'p4', 'm20']);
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

    it('in Grid a face on its tile stays when the tile’s label and controls fade', async () => {
      await join({ mode: 'grid' });
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      const area = screen.getAllByTestId('tile-face')[0];
      expect(area.className).not.toMatch(/chromeHidden/);
      // …while the tile's own label does.
      expect(tileOf(1).querySelector('[class*="tileHead"]')!.className).toMatch(/chromeHidden/);
    });

    // docs/93 §5.5: the idle rule is about what floats over a stream. The
    // Grid and Fit gutter is reserved so that no face covers one.
    it('in Grid the faces in the gutter stay: they cover no stream', async () => {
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

    it('the call bar does not fade', async () => {
      await join();
      vi.useFakeTimers();
      fireEvent.pointerMove(window);
      idle();
      expect(callBar()).toBeTruthy();
      expect(callBar().closest('[class*="footerHidden"]')).toBeNull();
    });
  });

  describe('dragging', () => {
    const root = () => people().parentElement!;

    // CM10 (D28). jsdom has no layout: the stage measures as the window
    // (1200×800 here), a face's own box as 0×0 at the origin, so a drag that
    // ends at (x, y) lets the face's centre go at (x, y). Focus's sizes at
    // 800 px are the design's: 84 and 136 px bubbles. A placed face's box is
    // the speaker's, 136 px, and its name chip, 148 px tall; the area is the
    // stage less 24 px at the sides, 72 px above and 96 px below.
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
      vi.stubGlobal('innerWidth', 1200);
      vi.stubGlobal('innerHeight', 800);
      await join();
    };

    it('in Focus any face can be dragged anywhere on the stage, out of the column, remembered per room on this device', async () => {
      await focusStage();
      const column = boxOf('p1');
      expect(column.x).toBe(24);
      dragTo(faceOf('p1')!.parentElement!, 600, 400);
      // Its box's top left is (600 − 68, 400 − 68), inside the area.
      expect(boxOf('p1')).toEqual({ x: 532, y: 332, w: 136, h: 136 });
      expect(storedSpots()).toEqual([{ code: 'ab2cd3', spots: [{ name: 'Aino', x: 0.5, y: 260 / 484 }] }]);
      // The column closes up without it.
      expect(boxOf('p4').x).toBe(24);
      // It is still a face with a menu, now with the way back.
      expect(within(menuOf('p1')).getByRole('menuitem', { name: 'Back to the column' })).toBeTruthy();
    });

    it('a face let go near an edge snaps onto it, and never onto the thumbnails', async () => {
      await focusStage();
      // Let go just short of the top-right corner: snapped there…
      dragTo(faceOf('p1')!.parentElement!, 1170, 90);
      expect(storedSpots()[0].spots[0]).toMatchObject({ x: 1, y: 0 });
      // …but the thumbnails hold that corner (216 px wide from 1200 − 16), so
      // the face takes the nearest free place, beside them.
      expect(boxOf('p1')).toEqual({ x: 1200 - 16 - 216 - 8 - 136, y: 72, w: 136, h: 136 });
    });

    it('faces never pile up: a face let go on another takes the nearest free place', async () => {
      await focusStage();
      dragTo(faceOf('p1')!.parentElement!, 600, 400);
      dragTo(faceOf('p4')!.parentElement!, 610, 410);
      const a = boxOf('p1');
      const b = boxOf('p4');
      // The first stays where it was put; the chip hangs 12 px below each.
      expect(a).toMatchObject({ x: 532, y: 332 });
      const apart = b.x >= a.x + a.w + 8 || a.x >= b.x + b.w + 8 || b.y >= a.y + a.h + 12 + 8 || a.y >= b.y + b.h + 12 + 8;
      expect(apart).toBe(true);
    });

    // Gawk nicknames are unique, but a native Mumble user can take one: a
    // web user is "Aino [web]" in Mumble. The stored spot is by name.
    it('a native Mumble user named like a dragged face takes no place of it: both stay on the stage', async () => {
      vi.stubGlobal('innerWidth', 1200);
      vi.stubGlobal('innerHeight', 800);
      const room = await join();
      dragTo(faceOf('p1')!.parentElement!, 600, 400);
      act(() =>
        room.cbs.onEvent({
          ...VOICE_ROSTER,
          seq: 4,
          voiceRoster: [...VOICE_ROSTER.voiceRoster, { session: 21, kind: VOICE_ROSTER.voiceRoster[3].kind, participantId: 0, flags: 0, name: 'Aino' }],
        }),
      );
      expect(boxOf('p1')).toEqual({ x: 532, y: 332, w: 136, h: 136 });
      expect(faceOf('m21')).not.toBeNull();
      expect(boxOf('m21').x).toBe(24);
    });

    it('Back to the column puts a dragged face back and forgets its place', async () => {
      await focusStage();
      dragTo(faceOf('p1')!.parentElement!, 600, 400);
      fireEvent.click(within(menuOf('p1')).getByRole('menuitem', { name: 'Back to the column' }));
      expect(boxOf('p1').x).toBe(24);
      expect(localStorage.getItem('gawk:room-face-spots')).toBeNull();
      expect(within(menuOf('p1')).queryByRole('menuitem', { name: 'Back to the column' })).toBeNull();
    });

    it('a dragged face keeps its element: its camera is not restarted', async () => {
      await focusStage();
      const before = faceOf('p1');
      const sessions = faceSessions.length;
      dragTo(faceOf('p1')!.parentElement!, 600, 400);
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

    it('a press that does not move is a click: the face’s menu opens', async () => {
      await join();
      const picture = within(faceOf('p1')!).getByRole('button', { name: 'Aino' });
      fireEvent.pointerDown(picture, { button: 0, pointerId: 1, clientX: 80 });
      fireEvent.pointerUp(picture, { pointerId: 1, clientX: 80 });
      fireEvent.click(picture);
      expect(screen.getByTestId('face-menu')).toBeTruthy();
      expect(people().dataset.side).toBe('left');
    });

    it('the gutter’s faces stay put in Grid: it is the gutter', async () => {
      await join({ mode: 'grid' });
      const wrapper = faceOf('p1')!.parentElement!;
      dragTo(wrapper, 600, 400);
      expect(wrapper.dataset.free).toBeUndefined();
      expect(localStorage.getItem('gawk:room-face-spots')).toBeNull();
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

      for (const mode of ['grid', 'fit'] as const) {
        it(`${mode}: can be dragged anywhere on that tile, and is remembered`, async () => {
          await join({ mode });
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

      it('Back to the corner returns it to the bottom left', async () => {
        await join({ mode: 'grid' });
        dragTo(measure(), 150, -100);
        fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Back to the corner' }));
        expect([faceOf('p2')!.parentElement!.dataset.x, faceOf('p2')!.parentElement!.dataset.y]).toEqual(['0', '1']);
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
      expect(columnKeys()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'm20']);
      expect(screen.getAllByTestId('face').every((f) => f.dataset.video === 'false')).toBe(true);
      expect(screen.queryAllByTestId('face-video')).toHaveLength(0);
    });

    it('a streamer whose stream is hidden stands in the column like anyone else', async () => {
      await join({ mode: 'grid' });
      fireEvent.keyDown(window, { key: '!', code: 'Digit1', shiftKey: true });
      await waitFor(() => expect(tiles()).toHaveLength(2));
      expect(columnKeys()).toEqual(['p1', 'p2', 'p4', 'm20']);
      expect(within(faceOf('p2')!).queryByLabelText('Streaming')).toBeNull();
    });
  });

  it('a streamer with no camera has no bubble on their stream: their name chip is enough', async () => {
    await join();
    expect(faceOf('p3')).toBeNull();
    expect(tileOf(2).textContent).toContain('Joonas');
    layout('Grid');
    expect(faceOf('p3')).toBeNull();
    fireEvent.click(tileOf(2));
    layout('Focus');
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
    // Focus on his stream; Focus on the other; Grid; Fit; docked; None.
    expect(once()).toContain('p2');
    fireEvent.click(tileOf(2));
    expect(once()).toContain('p2');
    expect(faceOf('p2')!.dataset.kind).toBe('corner');
    layout('Grid');
    expect(once()).toContain('p2');
    layout('Fit');
    expect(once()).toContain('p2');
    fireEvent.click(within(menuOf('p2')).getByRole('menuitem', { name: 'Move faces to the side' }));
    expect(once()).toContain('p2');
    expect(faceOf('p2')!.dataset.kind).toBe('bubble');
    layout('Focus');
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
    expect(columnKeys()).toEqual(['p1', 'p2', 'p4', 'm20']);
    expect(screen.queryByTestId('voice-invite')).toBeNull();
    act(() => room.cbs.onState(callState({ caps: ROOM_CAP_VOICE, seq: 5 })));
    noCall();
    expect(screen.getByTestId('voice-invite')).toBeTruthy();
    // No stream was re-dialled by either change.
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
  });
});

describe('the call bar (D17, D18)', () => {
  // R91 (docs/95 D6): joining the room joined voice, so "not in voice" is
  // now a voice that could not be joined (or was left), and Join voice joins
  // listening directly instead of opening the panel's join card.
  it('not in voice: Join voice, Camera with its settings, Share screen — and no dock or invite chip', async () => {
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

  it('in voice: Microphone and Camera with their settings, Share screen, Deafen', async () => {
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
    // The join card (reached by leaving voice, since R91) offers them no
    // camera either.
    expect(openJoinCard().queryByRole('button', { name: /camera/i })).toBeNull();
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

  it('the bar is in the footer, and the room says nothing, when the stage has the room', async () => {
    vi.stubGlobal('innerWidth', 1280);
    await join({ mode: 'grid' });
    expect(callBar().parentElement!.dataset.lifted).toBeUndefined();
    const root = screen.getByTestId('room-footer').parentElement!;
    expect(root.dataset.bar).toBeUndefined();
    expect(root.style.getPropertyValue('--chrome-bottom')).toBe('');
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
});

describe('the join card (D19, OD15)', () => {
  const openCard = openJoinCard;
  const connect = async (room: (typeof roomSessions)[number]) => {
    await waitFor(() => expect(room.sent).toContain('voiceJoin'));
    await act(async () => room.cbs.onVoiceTicket!('https://bridge.test/voice', new Uint8Array([1])));
    await waitFor(() => expect(voiceSessions).toHaveLength(1));
    await act(async () => voiceSessions[0].cb.onState({ flags: VOICE_STATE_FLAG_CONNECTED, session: 14, name: 'Sami [web]' }));
  };

  it('has the preview with microphone and camera toggles above the talk-mode choice, and says who sees the camera', async () => {
    await join();
    const card = openCard();
    const el = screen.getByTestId('join-card');
    const mic = card.getByRole('button', { name: 'Mute microphone' });
    const cam = card.getByRole('button', { name: 'Turn camera on' });
    const talk = card.getByRole('radiogroup', { name: 'Talk mode' });
    expect(card.getByText('How do you want to talk?')).toBeTruthy();
    expect(mic.compareDocumentPosition(talk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cam.compareDocumentPosition(talk) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(el.textContent).toContain(VOICE_NOTICE);
    expect(el.textContent).toContain('Your camera is seen only by people in this gawk room.');
    expect(card.getByRole('button', { name: 'Join voice' })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Listen only' })).toBeTruthy();
  });

  it('the camera toggle is off the first time: no camera is opened, and joining starts none', async () => {
    const room = await join();
    const card = openCard();
    expect(card.getByRole('button', { name: 'Turn camera on' }).getAttribute('aria-pressed')).toBe('false');
    expect(cams).toHaveLength(0);
    expect(screen.queryByTestId('join-preview')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Join voice' }));
    await connect(room);
    expect(room.sent).not.toContain('cameraStart');
    expect(cams).toHaveLength(0);
    expect(localStorage.getItem('gawk:camera-on')).toBe('0');
  });

  it('with the toggle on, the preview is the local camera, and the camera starts after the voice session connects', async () => {
    const room = await join();
    const card = openCard();
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Turn camera on' })));
    await waitFor(() => expect(screen.getByTestId('join-preview')).toBeTruthy());
    expect(cams).toHaveLength(1);
    // A preview publishes nothing and asks the room for nothing.
    expect(room.sent).not.toContain('cameraStart');
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Join voice' })));
    expect(localStorage.getItem('gawk:camera-on')).toBe('1');
    // The preview's camera is released; nothing is sent before voice is up.
    await waitFor(() => expect(cams[0].stopped).toBe(1));
    expect(room.sent).not.toContain('cameraStart');
    await connect(room);
    await waitFor(() => expect(room.sent).toContain('cameraStart'));
    expect(cams).toHaveLength(2);
    expect(screen.getByTestId('camera-button').getAttribute('aria-pressed')).toBe('true');
  });

  it('afterwards the toggle starts as it was at the last join on this device', async () => {
    localStorage.setItem('gawk:camera-on', '1');
    await join();
    const card = openCard();
    expect(card.getByRole('button', { name: 'Turn camera off' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(cams).toHaveLength(1));
    // Closing the card releases the preview's camera.
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    await waitFor(() => expect(cams[0].stopped).toBe(1));
  });

  it('a join that never connects starts no camera', async () => {
    localStorage.setItem('gawk:camera-on', '1');
    const room = await join();
    const card = openCard();
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Listen only' })));
    await waitFor(() => expect(room.sent).toContain('voiceJoin'));
    act(() => useVoiceStore.getState().set({ phase: 'failed' }));
    act(() => useVoiceStore.getState().set({ phase: 'connected' }));
    await flush();
    expect(room.sent).not.toContain('cameraStart');
  });

  it('the talk mode chosen on the card is not asked for again after the join', async () => {
    const room = await join();
    const card = openCard();
    fireEvent.click(card.getByRole('radio', { name: 'Push to talk' }));
    fireEvent.click(card.getByRole('button', { name: 'Join voice' }));
    await connect(room);
    expect(useVoiceStore.getState().talkMode).toBe('ptt');
    expect(screen.queryByTestId('voice-first-join')).toBeNull();
    expect(localStorage.getItem('gawk:voice-talk-chosen')).toBe('1');
  });

  it('a camera that will not open says why on the card', async () => {
    h.camera.fail = 'denied';
    localStorage.setItem('gawk:camera-on', '1');
    await join();
    openCard();
    await waitFor(() =>
      expect(screen.getByTestId('join-card').textContent).toContain(
        'Couldn’t use the camera. Allow camera access for this site in your browser, then try again.',
      ),
    );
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

  // Mobile review F10: with your camera on and no one talking, the bubble is
  // your own picture, as FaceTime and Meet keep a self-view; a speaker takes
  // the bubble while they talk.
  it('the stream page shows your own camera in the bubble while no one speaks', async () => {
    await join({ cameras: [[4]] });
    const bubble = screen.getByTestId('phone-speaker');
    expect(faceKeys(bubble)).toEqual(['p4']);
    expect(bubble.dataset.self).toBe('true');
    hears([11]);
    expect(faceKeys(screen.getByTestId('phone-speaker'))).toEqual(['p1']);
    expect(screen.getByTestId('phone-speaker').dataset.self).toBe('false');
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
    // Everyone on the stage is a tile, streamers included, under a screen icon.
    expect(faceKeys(page)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'm20']);
    expect(screen.getAllByTestId('face').every((f) => f.dataset.kind === 'tile')).toBe(true);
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
    // The stream page: only the thumbnail's face.
    expect(liveFaces()).toEqual(['CAM005']);
    const streams = [...viewerSessions];
    fireEvent.click(tab('People'));
    await flush();
    expect(liveFaces()).toEqual(['CAM001', 'CAM002', 'CAM005']);
    fireEvent.click(tab('Stream'));
    await flush();
    expect(liveFaces()).toEqual(['CAM005']);
    expect(viewerSessions).toEqual(streams);
    expect(streams.every((s) => !s.stopped)).toBe(true);
  });

  it('with nobody streaming there is one page, the people, and nothing to swipe to', async () => {
    await join({ state: { attachments: [] }, cameras: [[1], []] });
    expect(root().dataset.phonePage).toBe('people');
    expect(screen.queryByRole('tablist', { name: 'Pages' })).toBeNull();
    expect(faceKeys(screen.getByTestId('phone-people'))).toEqual(['p1', 'p3', 'p4', 'm20']);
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
      expect(faceKeys(page)).toEqual(['p1', 'p2', 'p3', 'p4', 'm20']);
      const more = screen.getByTestId('face-more');
      expect(more.textContent).toBe('EO+2');
      expect(more.getAttribute('aria-label')).toBe('2 more people: open People');
      expect(liveFaces()).toHaveLength(3); // p4 is you: the local track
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

    it('every control is a 44 px target, and the fullest bar fits the narrowest phone', async () => {
      h.camera.facing = 'user';
      await join();
      hears([]);
      await act(async () => fireEvent.click(screen.getByTestId('camera-button')));
      await waitFor(() => expect(screen.getByTestId('switch-camera')).toBeTruthy());
      const controls = within(callBar()).getAllByRole('button');
      expect(controls.map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual([
        'Mute microphone',
        'Turn camera off',
        'Camera settings',
        'Switch camera',
        'Share screen',
        'Deafen',
      ]);
      expect(controls.length).toBeLessThanOrEqual(PHONE_BAR_MAX_CONTROLS);
      expect(callBar().style.getPropertyValue('--touch-target')).toBe('44px');
      expect(screen.getByTestId('page-dots').style.getPropertyValue('--touch-target')).toBe('44px');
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
