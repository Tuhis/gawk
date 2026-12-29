// @vitest-environment jsdom
//
// R97 AJ7 and AJ11 (docs/100 §5.4, §5.11, D16, D18-D24) in the call: the
// people inside a call that asks (the prompt, its fold, the chime, the
// hidden tab's title, the badge, the Waiting section, who answered, the
// keepers' switch and Remove), and the desktop share as the person who
// clicked. The same seams as RoomScreen.call.test.tsx: the room session,
// every media session, the camera, the publisher and voice are faked, and
// so is the chime's sound.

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
import { PEOPLE, STREAMS, VOICE_ROSTER, callState, cameraRoster, faceKeys, faceOf, stubMatchMedia } from './stage/callTestKit';
import { NARROW_QUERY } from '../../lib/useMediaMatch';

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
  ROOM_ASK_FLAG_KEEPER,
  ROOM_ASK_FLAG_ON,
  ROOM_CAP_ASK,
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE,
  ROOM_KNOCK_OUTCOME_DECLINED,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_REJECT_GONE,
  ROOM_REJECT_UNSUPPORTED,
  ROOM_SHARE_ENDED_TO_DESKTOP,
  type RoomKnockEntry,
} from '../../transport/wire';
import { SHARE_HANDOFF_TIMEOUT_MS } from './screen/useDesktopShare';

const ASK_CAPS = ROOM_CAP_CAMERA | ROOM_CAP_VOICE | ROOM_CAP_ASK;
const MIKKO: RoomKnockEntry = { knockId: 7, flags: 0, waited: 5, nickname: 'Mikko' };
const LIISA: RoomKnockEntry = { knockId: 8, flags: 0, waited: 0, nickname: 'Liisa' };
const PEKKA: RoomKnockEntry = { knockId: 9, flags: ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE, waited: 70, nickname: 'Pekka' };
type Room = Awaited<ReturnType<typeof join>>;

const askEvent = (room: Room, flags: number) =>
  act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: flags }));
const queue = (room: Room, knocks: RoomKnockEntry[]) =>
  act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_KNOCK_QUEUE, knocks }));
const prompt = () => screen.queryByTestId('knock-prompt');
const openPeople = () => fireEvent.click(screen.getByRole('button', { name: /^People and chat/ }));

async function askingCall(flags = ROOM_ASK_FLAG_ON, state: Partial<RoomState> = {}) {
  const room = await join({ state: { caps: ASK_CAPS, ...state } });
  hears([]);
  askEvent(room, flags);
  return room;
}

describe('a knock, as the people inside see it (AJ7)', () => {
  it('shows the prompt on the queue’s own event, and chimes once per knock', async () => {
    const room = await askingCall();
    expect(prompt()).toBeNull();
    queue(room, [MIKKO]);
    const p = within(prompt()!);
    expect(p.getByText('Mikko wants to join')).toBeTruthy();
    expect(p.getByText('Anyone here can let them in')).toBeTruthy();
    expect(p.getByRole('button', { name: 'Decline' })).toBeTruthy();
    expect(p.getByRole('button', { name: 'Let in' })).toBeTruthy();
    expect(chimes.played).toBe(1);
    // The same knock again (a RoomState, then the queue again): no chime.
    act(() => room.cbs.onState(callState({ caps: ASK_CAPS, seq: 4 })));
    queue(room, [MIKKO]);
    expect(chimes.played).toBe(1);
    queue(room, [MIKKO, LIISA]);
    expect(chimes.played).toBe(2);
  });

  it('does not chime while Deafened', async () => {
    const room = await askingCall();
    act(() => useVoiceStore.getState().set({ selfDeafened: true }));
    queue(room, [MIKKO]);
    expect(prompt()).toBeTruthy();
    expect(chimes.played).toBe(0);
  });

  it('two and more fold into one prompt whose button opens People', async () => {
    const room = await askingCall();
    queue(room, [MIKKO, LIISA, PEKKA]);
    const p = within(prompt()!);
    expect(p.getByText('3 people want to join')).toBeTruthy();
    expect(p.queryByRole('button', { name: 'Let in' })).toBeNull();
    fireEvent.click(p.getByRole('button', { name: 'See who' }));
    expect(screen.getByTestId('room-panel')).toBeTruthy();
    expect(prompt()).toBeNull();
    expect(within(screen.getByTestId('waiting-section')).getByText('Waiting · 3')).toBeTruthy();
  });

  it('is not drawn with People open, and does not fade with the chrome', async () => {
    const room = await askingCall();
    queue(room, [MIKKO]);
    vi.useFakeTimers();
    fireEvent.pointerMove(window);
    act(() => vi.advanceTimersByTime(3100));
    expect(band().className).toMatch(/barHidden/);
    expect(prompt()).toBeTruthy();
    expect(prompt()!.className).not.toMatch(/hidden/i);
    expect(prompt()!.closest('[class*="headerHidden"]')).toBeNull();
    vi.useRealTimers();
    openPeople();
    expect(prompt()).toBeNull();
  });

  it('Let in and Decline send their commands with the knock ID; the prompt goes at once', async () => {
    const room = await askingCall();
    queue(room, [MIKKO]);
    fireEvent.click(within(prompt()!).getByRole('button', { name: 'Let in' }));
    expect(room.sent).toContain('admit:7');
    expect(prompt()).toBeNull();
    queue(room, [LIISA]);
    fireEvent.click(within(prompt()!).getByRole('button', { name: 'Decline' }));
    expect(room.sent).toContain('decline:8');
    expect(prompt()).toBeNull();
  });

  it('Gone (someone else answered first) is quiet', async () => {
    const room = await askingCall();
    queue(room, [MIKKO]);
    fireEvent.click(within(prompt()!).getByRole('button', { name: 'Let in' }));
    act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_ADMIT, reason: ROOM_REJECT_GONE, message: '' }));
    await flush();
    expect(prompt()).toBeNull();
    expect(screen.queryByText(/Couldn’t let them in/)).toBeNull();
  });

  it('another refusal puts the knock back and says so', async () => {
    const room = await askingCall();
    queue(room, [MIKKO]);
    fireEvent.click(within(prompt()!).getByRole('button', { name: 'Let in' }));
    act(() =>
      room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_ADMIT, reason: ROOM_REJECT_UNAVAILABLE, message: '' }),
    );
    await flush();
    expect(prompt()).toBeTruthy();
    expect(screen.getByText(/Couldn’t let them in/)).toBeTruthy();
  });

  it('the hidden tab’s title says who waits, and comes back when the tab does', async () => {
    let hidden = false;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
    const room = await askingCall();
    queue(room, [MIKKO]);
    expect(document.title).toBe('gawk');
    hidden = true;
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(document.title).toBe('(1) Mikko wants to join');
    queue(room, [MIKKO, LIISA]);
    expect(document.title).toBe('(2) 2 people want to join');
    hidden = false;
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(document.title).toBe('gawk');
  });

  it('badges People with the count, in the header and on a phone’s bar', async () => {
    const room = await askingCall();
    expect(screen.queryByTestId('people-badge')).toBeNull();
    queue(room, [MIKKO, LIISA]);
    expect(screen.getByTestId('people-badge').textContent).toBe('2');
    expect(screen.getByRole('button', { name: 'People and chat, 2 waiting' })).toBeTruthy();
    cleanup();
    roomSessions.length = 0;
    vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
    const phone = await askingCall();
    expect(within(callBar()).queryByTestId('bar-people')).toBeNull();
    queue(phone, [MIKKO]);
    const btn = within(callBar()).getByRole('button', { name: 'People, 1 waiting' });
    fireEvent.click(btn);
    expect(screen.getByTestId('room-panel')).toBeTruthy();
  });

  it('a phone’s prompt is the knocker, Decline and Let in', async () => {
    vi.stubGlobal('matchMedia', stubMatchMedia([NARROW_QUERY]));
    const room = await askingCall();
    queue(room, [MIKKO]);
    const p = within(prompt()!);
    expect(prompt()!.dataset.phone).toBe('true');
    expect(p.getByRole('button', { name: 'Decline Mikko' })).toBeTruthy();
    fireEvent.click(p.getByRole('button', { name: 'Let in' }));
    expect(room.sent).toContain('admit:7');
  });
});

describe('People’s Waiting section (AJ7)', () => {
  it('lists who waits, oldest first, with the wait and asked before; each row answers, and Let everyone in admits all', async () => {
    const room = await askingCall();
    queue(room, [MIKKO, LIISA, PEKKA]);
    openPeople();
    const section = within(screen.getByTestId('waiting-section'));
    const rows = section.getAllByTestId('waiting-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Mikko'),
      expect.stringContaining('Liisa'),
      expect.stringContaining('Pekka'),
    ]);
    expect(within(rows[0]).getByText('just now')).toBeTruthy();
    expect(within(rows[2]).getByText('1 min · asked before')).toBeTruthy();
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Let Liisa in' }));
    expect(room.sent).toContain('admit:8');
    fireEvent.click(within(screen.getAllByTestId('waiting-row')[0]).getByRole('button', { name: 'Decline Mikko' }));
    expect(room.sent).toContain('decline:7');
    fireEvent.click(section.getByRole('button', { name: 'Let everyone in' }));
    expect(room.sent).toContain('admit:0');
    expect(screen.queryAllByTestId('waiting-row')).toHaveLength(0);
  });

  it('says who answered, for a few seconds', async () => {
    const room = await askingCall();
    queue(room, [MIKKO, LIISA]);
    openPeople();
    queue(room, [LIISA]);
    act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 7, knockOutcome: ROOM_KNOCK_OUTCOME_LET_IN, knockBy: 1 }));
    expect(screen.getByTestId('knock-answer-line').textContent).toBe('Aino let Mikko in.');
    act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 8, knockOutcome: ROOM_KNOCK_OUTCOME_DECLINED, knockBy: 4 }));
    expect(screen.getByTestId('knock-answer-line').textContent).toBe('You declined Liisa.');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5100));
    });
    expect(screen.queryByTestId('knock-answer-line')).toBeNull();
  }, 15_000);
});

describe('the keepers’ switch and Remove (AJ7, D26)', () => {
  const switchOf = () => screen.queryByRole('switch', { name: 'Ask to join' }) as HTMLInputElement | null;
  const rowOf = (name: string) => screen.getAllByTestId('person-row').find((r) => r.textContent?.includes(name))!;

  it('the creator of a call: the switch at the top of People, its line, and it sends SetAskToJoin', async () => {
    const room = await askingCall(ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER);
    openPeople();
    expect(switchOf()!.checked).toBe(true);
    expect(
      screen.getByText(
        'New people ask first, and anyone in the call can let them in. Only you can change this. Turning it off lets in everyone waiting.',
      ),
    ).toBeTruthy();
    fireEvent.click(switchOf()!);
    expect(room.sent).toContain('setAsk:false');
    askEvent(room, ROOM_ASK_FLAG_KEEPER);
    expect(switchOf()!.checked).toBe(false);
    fireEvent.click(switchOf()!);
    expect(room.sent).toContain('setAsk:true');
  });

  it('anyone else sees no switch and no Remove', async () => {
    await askingCall(ROOM_ASK_FLAG_ON);
    openPeople();
    expect(switchOf()).toBeNull();
    // R100: a person's row menu exists for everyone (Block), but holds no
    // Remove for a non-keeper.
    fireEvent.click(within(rowOf('Otso')).getByRole('button', { name: 'More for Otso' }));
    expect(screen.queryByRole('menuitem', { name: /Remove from call/ })).toBeNull();
  });

  it('a static room’s secret holder gets the switch with the secret’s line; without the keeper bit nobody does', async () => {
    const STATIC = { flags: ROOM_STATE_FLAG_ATTACH_OK };
    const room = await askingCall(ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER, STATIC);
    openPeople();
    expect(switchOf()).toBeTruthy();
    expect(screen.getByText(/Only people with the room's secret can change this\.$/)).toBeTruthy();
    expect(screen.queryByText(/Only you can change this/)).toBeNull();
    askEvent(room, ROOM_ASK_FLAG_ON);
    expect(switchOf()).toBeNull();
  });

  it('Remove from call is in a person’s row menu, asks first, then sends Remove', async () => {
    const room = await askingCall(ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER);
    openPeople();
    // Never on yourself; on someone in voice too (Aino), as on someone who
    // only watches (Otso).
    expect(screen.queryByRole('button', { name: 'More for Sami' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More for Aino' })).toBeTruthy();
    fireEvent.click(within(rowOf('Otso')).getByRole('button', { name: 'More for Otso' }));
    const item = screen.getByRole('menuitem', { name: /Remove from call/ });
    expect(item.textContent).toContain("They leave, and the link alone doesn't bring them back: they have to ask again.");
    fireEvent.click(item);
    expect(room.sent.some((x) => x.startsWith('remove:'))).toBe(false);
    const confirm = within(screen.getByTestId('remove-confirm'));
    expect(confirm.getByText('Remove Otso from the call?')).toBeTruthy();
    fireEvent.click(confirm.getByRole('button', { name: 'Remove' }));
    expect(room.sent).toContain('remove:6');
  });

  // The panel's glass (backdrop-filter) makes it the containing block of a
  // position: fixed descendant, so a row menu rendered inside it was placed
  // off the panel's left edge instead of the window's and clipped out of
  // sight: on a desktop, Remove from call could not be seen or reached.
  it('a person’s row menu is placed in the window, not inside the panel', async () => {
    await askingCall(ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER);
    openPeople();
    fireEvent.click(within(rowOf('Otso')).getByRole('button', { name: 'More for Otso' }));
    const menu = screen.getByRole('menu');
    expect(screen.getByTestId('room-panel').contains(menu)).toBe(false);
    // In the room's root, which is what goes fullscreen (ContextMenu's
    // portal host), and out of the panel's glass.
    expect(menu.parentElement?.hasAttribute('data-status')).toBe(true);
  });

  // A person who leaves (a reload rejoins under a new ID) takes their row
  // menu with them: left open, its Remove would name someone gone.
  it('a person’s row menu closes when they leave, and stays closed when they rejoin', async () => {
    const room = await askingCall(ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER);
    openPeople();
    fireEvent.click(within(rowOf('Otso')).getByRole('button', { name: 'More for Otso' }));
    expect(screen.getByRole('menuitem', { name: /Remove from call/ })).toBeTruthy();
    const others = PEOPLE.filter((p) => p.id !== 6);
    act(() => room.cbs.onState(callState({ caps: ASK_CAPS, seq: 4, participants: others })));
    expect(screen.queryByRole('menu')).toBeNull();
    const otso = PEOPLE.find((p) => p.id === 6)!;
    act(() => room.cbs.onState(callState({ caps: ASK_CAPS, seq: 5, participants: [...others, { ...otso, id: 9 }] })));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Remove is only in a room that asks', async () => {
    await askingCall(ROOM_ASK_FLAG_KEEPER);
    openPeople();
    expect(switchOf()).toBeTruthy();
    fireEvent.click(within(rowOf('Otso')).getByRole('button', { name: 'More for Otso' }));
    expect(screen.queryByRole('menuitem', { name: /Remove from call/ })).toBeNull();
  });

  it('the removed person sees their card', async () => {
    const room = await askingCall();
    act(() => room.cbs.onRemoved!());
    await flush();
    const card = within(screen.getByTestId('call-removed'));
    expect(card.getByText('You were removed from the call')).toBeTruthy();
    expect(card.getByRole('button', { name: 'Ask to join' })).toBeTruthy();
  });

  it('a room the relay sends no AskToJoin for has none of it', async () => {
    const room = await join();
    hears([]);
    openPeople();
    expect(switchOf()).toBeNull();
    expect(screen.queryByTestId('waiting-section')).toBeNull();
    expect(room.sent.filter((x) => /admit|decline|setAsk|remove/.test(x))).toEqual([]);
  });
});

describe('Share from the desktop app, as you (AJ11)', () => {
  const WINDOWS_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
  const TICKET = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
  const CLAIM = new Uint8Array(16).fill(0x42);
  const CLAIM_HEX = '42'.repeat(16);
  const DESK = { broadcastId: 'DESK01', label: 'Sami', live: true, viewerCount: 0 };
  const SCREEN = { id: 'screen', getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] };
  beforeEach(() => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
    window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  });
  afterEach(() => {
    delete window.__GAWK_CONFIG__;
  });
  const fromDesktop = () => {
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share from the desktop app' }));
  };
  const allStored = () =>
    [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage })].join('\n').toLowerCase();

  it('asks for a ticket first, then opens the link with share=, and keeps only the claim key', async () => {
    const room = await join({ state: { caps: ASK_CAPS } });
    hears([]);
    fromDesktop();
    expect(room.sent).toContain('shareHandoff');
    expect(launches).toHaveLength(0);
    act(() => room.cbs.onShareHandoff!(TICKET, CLAIM));
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatch(/^gawk:\/\/broadcast\?room=AB2CD3&nick=Sami&share=deadbeef$/);
    expect(sessionStorage.getItem('gawk:share-claim:ab2cd3')).toBe(CLAIM_HEX);
    expect(allStored()).not.toContain('deadbeef');
  });

  it('with no answer in 2 s it opens the app without a ticket (an older relay)', async () => {
    const room = await join({ state: { caps: ASK_CAPS } });
    hears([]);
    vi.useFakeTimers();
    fromDesktop();
    expect(room.sent).toContain('shareHandoff');
    act(() => vi.advanceTimersByTime(SHARE_HANDOFF_TIMEOUT_MS - 1));
    expect(launches).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(launches).toHaveLength(1);
    expect(launches[0]).not.toContain('share=');
    // A late answer opens nothing more.
    act(() => room.cbs.onShareHandoff!(TICKET, CLAIM));
    expect(launches).toHaveLength(1);
  });

  it('a refused handoff opens the app without a ticket, quietly', async () => {
    const room = await join({ state: { caps: ASK_CAPS } });
    hears([]);
    fromDesktop();
    act(() =>
      room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_SHARE_HANDOFF, reason: ROOM_REJECT_UNSUPPORTED, message: '' }),
    );
    await flush();
    expect(launches).toHaveLength(1);
    expect(launches[0]).not.toContain('share=');
    expect(screen.queryByText(/Couldn’t share/)).toBeNull();
  });

  it('a relay that did not grant the ask bit is not asked: the link opens at once, as before', async () => {
    const room = await join();
    hears([]);
    fromDesktop();
    expect(room.sent).not.toContain('shareHandoff');
    expect(launches).toHaveLength(1);
    expect(launches[0]).not.toContain('share=');
  });

  it('while the desktop app shares as you: Stop sharing, named for it, sends Detach for its broadcast', async () => {
    const room = await join({ state: { caps: ASK_CAPS, attachments: [...STREAMS, DESK] }, cameras: [[1, 2, 5], [['AAAAAA', 2], ['BBBBBB', 3], ['CCCCCC', 5], ['DESK01', 4]]] });
    hears([]);
    const stop = within(callBar()).getByTestId('share-button');
    expect(stop.textContent).toContain('Stop sharing');
    expect(stop.getAttribute('aria-label')).toBe('Sharing from the desktop app');
    expect(stop.getAttribute('title')).toBe('Sharing from the desktop app');
    sessionStorage.setItem('gawk:share-claim:ab2cd3', CLAIM_HEX);
    fireEvent.click(stop);
    expect(room.detached).toEqual(['DESK01']);
    // The share is over: its claim key goes too, so no later reconnect
    // claims it again (review of #965, minor).
    expect(sessionStorage.getItem('gawk:share-claim:ab2cd3')).toBeNull();
    // Its removal is ours: no toast.
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: DESK, reason: ROOM_DETACH_REASON_PUBLISHER }),
    );
    await flush();
    expect(screen.queryByText('Your desktop app stopped sharing.')).toBeNull();
    expect(within(callBar()).getByRole('button', { name: 'Share screen' })).toBeTruthy();
  });

  it('the screen keeps your face', async () => {
    await join({
      mode: 'fit',
      state: { caps: ASK_CAPS, attachments: [DESK, ...STREAMS.slice(1)] },
      cameras: [[1, 4, 5], [['DESK01', 4], ['BBBBBB', 3], ['CCCCCC', 5]]],
    });
    expect(faceKeys(tileOf(1))).toEqual(['p4']);
  });

  it('Share from this browser while the desktop app shares: the relay ends it, and the page says so', async () => {
    sessionStorage.setItem('gawk:share-claim:ab2cd3', CLAIM_HEX);
    const room = await join({ state: { caps: ASK_CAPS, attachments: [...STREAMS, DESK] }, cameras: [[1, 2, 5], [['AAAAAA', 2], ['BBBBBB', 3], ['CCCCCC', 5], ['DESK01', 4]]] });
    hears([]);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'More ways to share' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share from this browser' }));
    await flush();
    const b = broadcasts[0];
    act(() => {
      b.cbs.onSourceStream(SCREEN);
      b.cbs.onBroadcastId!('SCRN01');
      b.cbs.onResumeToken!('beef');
    });
    await flush();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'Sami']]);
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ATTACHMENT_REMOVED, attachment: DESK, reason: ROOM_DETACH_REASON_PUBLISHER }),
    );
    await flush();
    expect(screen.getByText('Your desktop app stopped sharing.')).toBeTruthy();
    expect(sessionStorage.getItem('gawk:share-claim:ab2cd3')).toBeNull();
  });

  it('"moved to the desktop app" ends the browser’s capture', async () => {
    const room = await join({ state: { caps: ASK_CAPS } });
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
    act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_SHARE_ENDED, reason: ROOM_SHARE_ENDED_TO_DESKTOP }));
    await flush();
    expect(b.stops).toEqual([{ end: true }]);
    expect(screen.getByText('Your screen moved to the desktop app.')).toBeTruthy();
    // It is not detached a second time: the relay already did.
    expect(room.detached).toEqual([]);
  });

  it('a reload claims the share back with the kept claim key', async () => {
    sessionStorage.setItem('gawk:share-claim:ab2cd3', CLAIM_HEX);
    const room = await join({ state: { caps: ASK_CAPS } });
    expect(room.sent).toContain(`claim:${CLAIM_HEX}`);
    expect(room.sent.filter((x) => x.startsWith('claim:'))).toHaveLength(1);
  });

  it('no claim is sent without a kept key', async () => {
    const room = await join({ state: { caps: ASK_CAPS } });
    expect(room.sent.some((x) => x.startsWith('claim:'))).toBe(false);
  });
});
