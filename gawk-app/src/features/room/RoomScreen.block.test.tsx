// @vitest-environment jsdom
//
// R100 (docs/103 §5.4, §5.6, D18, D19): Report and Block in a call. The
// harness is RoomScreen.call.test.tsx's (the room session, every stream's
// and face's media session and the voice session faked at their seams); the
// room session also takes reports here.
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
    onRelayIdentity?: (identity: unknown) => void;
    onReportAck?: (reportId: number) => void;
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
    reports: { reportId: number; category: number; target: unknown; note: string }[] = [];
    sendReport(reportId: number, category: number, target: unknown, note: string) {
      this.reports.push({ reportId, category, target, note });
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
const { launches } = vi.hoisted(() => ({ launches: [] as string[] }));
vi.mock('../../lib/desktopLink', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/desktopLink')>()),
  launchDesktopLink: (href: string) => launches.push(href),
}));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useCameraStore } from './camera/cameraStore';
import { acceptCurrentTerms } from '../terms/acceptance';
import { useVoiceStore } from './voice/voiceStore';
import { type RoomState } from '../../transport/wire';
import { PEOPLE, VOICE_ROSTER, callState, cameraRoster, faceOf } from './stage/callTestKit';

const { roomSessions, viewerSessions, faceSessions, voiceSessions, cams, broadcasts, pickers } = h;

const liveStreams = () => viewerSessions.filter((s) => !s.stopped).map((s) => s.id).sort();
const liveFaces = () => faceSessions.filter((s) => !s.stopped).map((s) => s.id).sort();
const flush = () => act(async () => {});
const tiles = () => screen.queryAllByTestId('room-tile');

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

// ---- R100 -------------------------------------------------------------------

import { serverKey, useBlockStore } from '../report/blockStore';
import { useTransportStore } from '../../state/transportStore';
import { VoiceController } from './voice/voiceController';
import { ROOM_EVENT_PARTICIPANT_UPDATED, ROOM_EVENT_STREAM_OWNERS, RELAY_NOTICE_REPORTS, RELAY_NOTICE_SCREENING, REPORT_CATEGORY_HARASSMENT, REPORT_TARGET_PERSON, REPORT_TARGET_VOICE_USER } from '../../transport/wire';

const openPeople = () => fireEvent.click(screen.getByRole('button', { name: /^People and chat/ }));
const panel = () => within(screen.getByTestId('room-panel'));
function personMenu(name: string): string[] {
  fireEvent.click(panel().getByRole('button', { name: `More for ${name}` }));
  const items = screen.getAllByRole('menuitem').map((m) => m.textContent ?? '');
  return items;
}
function identity(room: (typeof roomSessions)[number], notices: number) {
  act(() => room.cbs.onRelayIdentity?.({ serverVersion: '1.0.0', name: '', notices }));
}
// Blocks someone from their People row: ⋮, Block…, then the confirmation.
function blockFromPeople(name: string) {
  fireEvent.click(panel().getByRole('button', { name: `More for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Block…' }));
  fireEvent.click(within(screen.getByTestId('block-sheet')).getByRole('button', { name: 'Block' }));
}

beforeEach(() => {
  useBlockStore.getState().reload();
});

describe('Report is offered only where the relay takes reports (D19)', () => {
  it('no identity: Block but no Report in a person’s menu, a stream’s menu and a tile’s menu', async () => {
    await join({ mode: 'grid' });
    openPeople();
    expect(personMenu('Otso')).toEqual(['Block…']);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.contextMenu(tiles()[0]);
    const items = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(items).toContain('Block stream…');
    expect(items).not.toContain('Report stream…');
  });

  it('an identity without the bit: still no Report', async () => {
    const room = await join({ mode: 'grid' });
    identity(room, RELAY_NOTICE_SCREENING);
    openPeople();
    expect(personMenu('Otso')).toEqual(['Block…']);
  });

  it('with the bit: Report person sends the room command and thanks on the ack', async () => {
    const room = await join({ mode: 'grid' });
    identity(room, RELAY_NOTICE_REPORTS);
    openPeople();
    expect(personMenu('Otso')).toEqual(['Report…', 'Block…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report…' }));
    expect(screen.getByRole('heading', { name: 'Report Otso' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Harassment or hate'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(room.reports).toHaveLength(1);
    expect(room.reports[0]).toMatchObject({
      category: REPORT_CATEGORY_HARASSMENT,
      target: { kind: REPORT_TARGET_PERSON, participantId: 6 },
      note: '',
    });
    await act(async () => room.cbs.onReportAck!(room.reports[0].reportId));
    expect(screen.getByText(/^Thanks\. The operator of .* will review this\.$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Block Otso' })).toBeTruthy();
  });

  // #1158: a person report carries only the participant ID, which a new
  // RoomState (the room on another pod) may have given to someone else.
  it('a person report opened before a new RoomState is not sent after it', async () => {
    const room = await join({ mode: 'grid' });
    identity(room, RELAY_NOTICE_REPORTS);
    openPeople();
    fireEvent.click(panel().getByRole('button', { name: 'More for Otso' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report…' }));
    fireEvent.click(screen.getByLabelText('Harassment or hate'));
    act(() => room.cbs.onState(callState({ seq: 9, participants: PEOPLE })));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await flush();
    expect(room.reports).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toMatch(/^This report couldn't be sent\./);
  });

  it('a rename while the Report sheet is open still sends', async () => {
    const room = await join({ mode: 'grid' });
    identity(room, RELAY_NOTICE_REPORTS);
    openPeople();
    fireEvent.click(panel().getByRole('button', { name: 'More for Otso' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report…' }));
    fireEvent.click(screen.getByLabelText('Harassment or hate'));
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_PARTICIPANT_UPDATED, participant: { ...PEOPLE[5], nickname: 'Otto' } }),
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(room.reports).toHaveLength(1);
    expect(room.reports[0].target).toMatchObject({ kind: REPORT_TARGET_PERSON, participantId: 6 });
  });

  it('a native Mumble user is reported by name, and never yourself', async () => {
    const room = await join({ mode: 'grid' });
    identity(room, RELAY_NOTICE_REPORTS);
    openPeople();
    expect(panel().queryByRole('button', { name: 'More for Sami' })).toBeNull();
    fireEvent.click(panel().getByRole('button', { name: 'More for Vera' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report…' }));
    expect(screen.getByText('Vera is on the voice server, not in gawk. The operator handles this in Mumble.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Spam or scam'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(room.reports[0].target).toEqual({ kind: REPORT_TARGET_VOICE_USER, session: 20, name: 'Vera' });
  });
});

describe('Block hides everything of theirs (D18)', () => {
  it('a blocked person’s stream is not subscribed, their camera is never dialled, and their name is gone', async () => {
    await join({ mode: 'grid', cameras: [[1, 2, 5]] });
    expect(liveStreams()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
    expect(liveFaces()).toContain('CAM002');
    openPeople();
    // Mika streams AAAAAA (labelled "Mika") and has a camera.
    blockFromPeople('Mika');
    await flush();
    expect(liveStreams()).toEqual(['BBBBBB', 'CCCCCC']);
    expect(liveFaces()).not.toContain('CAM002');
    expect(tiles().map((t) => t.dataset.broadcastId ?? t.textContent)).not.toContain('AAAAAA');
    // People: one collapsed row; nowhere a "Mika".
    expect(screen.getAllByTestId('blocked-person-row')).toHaveLength(1);
    expect(screen.queryByText('Mika')).toBeNull();
    expect(faceOf('p2')?.textContent ?? '').not.toContain('Mika');
    // Unblock brings them back.
    fireEvent.click(within(screen.getByTestId('blocked-person-row')).getByRole('button', { name: 'Unblock' }));
    await flush();
    expect(liveStreams()).toContain('AAAAAA');
  });

  it('a blocked person’s voice is muted at playout on this device, and unmuted on Unblock', async () => {
    const gain = vi.spyOn(VoiceController.prototype, 'setSpeakerVolume');
    await join({ mode: 'grid' });
    openPeople();
    // Aino talks (session 11).
    blockFromPeople('Aino');
    expect(gain).toHaveBeenCalledWith(11, 0);
    gain.mockClear();
    fireEvent.click(within(screen.getByTestId('blocked-person-row')).getByRole('button', { name: 'Unblock' }));
    expect(gain).toHaveBeenCalledWith(11, 1);
  });

  it('a blocked native Mumble user is muted and collapsed', async () => {
    const gain = vi.spyOn(VoiceController.prototype, 'setSpeakerVolume');
    await join({ mode: 'grid' });
    openPeople();
    blockFromPeople('Vera');
    expect(gain).toHaveBeenCalledWith(20, 0);
    expect(screen.getAllByTestId('blocked-person-row')).toHaveLength(1);
    expect(panel().queryByText('Vera')).toBeNull();
  });

  it('Block stream from a tile’s menu unsubscribes it', async () => {
    await join({ mode: 'grid' });
    fireEvent.contextMenu(tiles()[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block stream…' }));
    fireEvent.click(within(screen.getByTestId('block-sheet')).getByRole('button', { name: 'Block' }));
    await flush();
    expect(liveStreams()).toEqual(['AAAAAA', 'CCCCCC']);
  });

  // Review of #1114, round 1: the row's buttons are named from what it
  // shows, so a screen reader doesn't read the blocked label out either.
  it('a blocked stream’s label is in no name in the Streaming list', async () => {
    await join({ mode: 'grid' });
    fireEvent.contextMenu(tiles()[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block stream…' }));
    fireEvent.click(within(screen.getByTestId('block-sheet')).getByRole('button', { name: 'Block' }));
    await flush();
    openPeople();
    const rows = panel().getAllByTestId('stream-row');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.textContent).not.toContain('Joonas');
      for (const el of row.querySelectorAll('[aria-label], [title]')) {
        expect(`${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`).not.toContain('Joonas');
      }
    }
  });

  it('a face’s menu offers Report (with the bit) and Block; yours offers neither', async () => {
    const room = await join({ cameras: [[1, 2, 5]] });
    identity(room, RELAY_NOTICE_REPORTS);
    const items = within(menuOf('p1')).getAllByRole('menuitem').map((m) => m.textContent);
    expect(items).toEqual(expect.arrayContaining(['Report…', 'Block…']));
    fireEvent.click(within(screen.getByTestId('face-menu')).getByRole('menuitem', { name: 'Block…' }));
    expect(screen.getByRole('heading', { name: 'Block Aino?' })).toBeTruthy();
  });

  // Review finding on #1114: in a room without cameras the camera roster
  // never comes, so the owners reach the page through the stream owner
  // event every room sends.
  it('in a room without cameras, a blocked person’s stream is unsubscribed', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    localStorage.setItem('gawk:room-mode', 'grid');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(callState({ caps: 0 })));
    act(() =>
      room.cbs.onEvent({
        seq: 3,
        kind: ROOM_EVENT_STREAM_OWNERS,
        streamOwners: [
          { broadcastId: 'AAAAAA', participantId: 2 },
          { broadcastId: 'BBBBBB', participantId: 3 },
        ],
      }),
    );
    await flush();
    expect(liveStreams()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
    openPeople();
    blockFromPeople('Mika');
    await flush();
    expect(liveStreams()).toEqual(['BBBBBB', 'CCCCCC']);
    const [e] = useBlockStore.getState().entries;
    expect(e?.broadcastIds).toEqual(['AAAAAA']);
  });

  // Participant IDs restart when the room starts on another pod, so an old
  // block of ID 2 must not hide whoever holds ID 2 now.
  it('a person block made under another nickname hides no one', async () => {
    const server = serverKey(useTransportStore.getState().serverUrl);
    useBlockStore.getState().block({ server, kind: 'person', broadcastIds: [], room: 'ab2cd3', participantId: 2, nickname: 'Otso' });
    useBlockStore.getState().block({ server, kind: 'person', broadcastIds: [], room: 'ab2cd3', voiceSession: 20, nickname: 'Someone' });
    await join({ mode: 'grid', cameras: [[1, 2, 5]] });
    expect(liveStreams()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
    expect(liveFaces()).toContain('CAM002');
    openPeople();
    expect(screen.queryAllByTestId('blocked-person-row')).toHaveLength(0);
    expect(panel().getAllByText('Mika').length).toBeGreaterThan(0);
    expect(panel().getAllByText('Vera').length).toBeGreaterThan(0);
  });

  // Review of #1114, round 1: matching reads the nickname from the snapshot,
  // so a rename with no voice roster change re-applies the playout gain.
  it('a speaker who renames to a blocked nickname is muted at once', async () => {
    const server = serverKey(useTransportStore.getState().serverUrl);
    useBlockStore.getState().block({ server, kind: 'person', broadcastIds: [], room: 'ab2cd3', participantId: 1, nickname: 'Ainikki' });
    const gain = vi.spyOn(VoiceController.prototype, 'setSpeakerVolume');
    const room = await join({ mode: 'grid' });
    expect(gain).not.toHaveBeenCalledWith(11, 0);
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_PARTICIPANT_UPDATED, participant: { ...PEOPLE[0], nickname: 'Ainikki' } }),
    );
    expect(gain).toHaveBeenCalledWith(11, 0);
  });

  // OD15, as on iOS and Android (review of #1114, round 1): a broadcaster
  // who comes back under a new participant ID still owns the stream the
  // block saw, so the whole person stays blocked: name, voice and Unblock.
  it('a person who owns a blocked broadcast stays blocked under a new ID', async () => {
    const server = serverKey(useTransportStore.getState().serverUrl);
    useBlockStore.getState().block({ server, kind: 'person', broadcastIds: ['BBBBBB'], room: 'ab2cd3', participantId: 9, nickname: 'Joonas' });
    const gain = vi.spyOn(VoiceController.prototype, 'setSpeakerVolume');
    const room = await join({ mode: 'grid' });
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_STREAM_OWNERS, streamOwners: [{ broadcastId: 'BBBBBB', participantId: 3 }] }),
    );
    await flush();
    expect(liveStreams()).toEqual(['AAAAAA', 'CCCCCC']);
    expect(gain).toHaveBeenCalledWith(13, 0);
    openPeople();
    expect(screen.getAllByTestId('blocked-person-row')).toHaveLength(1);
    expect(panel().queryByText('Joonas')).toBeNull();
    gain.mockClear();
    fireEvent.click(within(screen.getByTestId('blocked-person-row')).getByRole('button', { name: 'Unblock' }));
    await flush();
    expect(useBlockStore.getState().entries).toHaveLength(0);
    expect(gain).toHaveBeenCalledWith(13, 1);
    expect(liveStreams()).toContain('BBBBBB');
  });

  // Review of #1114, round 1: a rename within the same snapshot is the same
  // person, so the block follows it; a new RoomState may reuse the ID for
  // someone else, so a rename across one is not followed. Otso owns no
  // stream or camera, so only the name matches him.
  it('a blocked person who renames stays blocked under the new name', async () => {
    const room = await join({ mode: 'grid' });
    openPeople();
    blockFromPeople('Otso');
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_PARTICIPANT_UPDATED, participant: { ...PEOPLE[5], nickname: 'Otto' } }),
    );
    await flush();
    expect(useBlockStore.getState().entries.map((e) => e.nickname)).toEqual(['Otto']);
    expect(screen.getAllByTestId('blocked-person-row')).toHaveLength(1);
    expect(panel().queryByText('Otto')).toBeNull();
  });

  // Review of #1114, round 2: a rename while the sheet is open is followed
  // there too, or the block saves the old name and misses them.
  it('a rename while the Block sheet is open blocks the person by the new name', async () => {
    const room = await join({ mode: 'grid' });
    openPeople();
    fireEvent.click(panel().getByRole('button', { name: 'More for Otso' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block…' }));
    const sheet = screen.getByTestId('block-sheet');
    act(() =>
      room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_PARTICIPANT_UPDATED, participant: { ...PEOPLE[5], nickname: 'Otto' } }),
    );
    await flush();
    expect(screen.getByTestId('block-sheet')).toBe(sheet);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Block' }));
    await flush();
    expect(useBlockStore.getState().entries.map((e) => e.nickname)).toEqual(['Otto']);
    expect(screen.getAllByTestId('blocked-person-row')).toHaveLength(1);
  });

  it('a rename across a new RoomState is not followed', async () => {
    const room = await join({ mode: 'grid' });
    openPeople();
    blockFromPeople('Otso');
    const people = PEOPLE.map((p) => (p.id === 6 ? { ...p, nickname: 'Otto' } : p));
    act(() => room.cbs.onState(callState({ seq: 9, participants: people })));
    await flush();
    expect(useBlockStore.getState().entries.map((e) => e.nickname)).toEqual(['Otso']);
    expect(screen.queryAllByTestId('blocked-person-row')).toHaveLength(0);
    expect(panel().getAllByText('Otto').length).toBeGreaterThan(0);
  });

  it('a block survives a reload of the store', async () => {
    await join({ mode: 'grid', cameras: [[1, 2, 5]] });
    openPeople();
    blockFromPeople('Mika');
    await flush();
    cleanup();
    roomSessions.length = 0;
    viewerSessions.length = 0;
    faceSessions.length = 0;
    useRoomStore.getState().reset();
    // A new page: the store reads the list back from localStorage.
    useBlockStore.setState({ entries: [] });
    useBlockStore.getState().reload();
    await join({ mode: 'grid', cameras: [[1, 2, 5]] });
    expect(liveStreams()).toEqual(['BBBBBB', 'CCCCCC']);
    expect(liveFaces()).not.toContain('CAM002');
  });
});
