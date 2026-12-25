// @vitest-environment jsdom
//
// Voice in a call (R91 CL5, docs/95 OD4, D6, D7, D14, §5.4): joining a room
// with cameras and voice joins voice, listening, without a prompt; Unmute
// restarts it with the microphone; the last state is remembered; and the
// app says who can hear only as far as the relay has told it. The room
// session, the voice session, the microphone capture and the audio mixer are
// faked at their seams. A room without cameras must see none of it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clearLobbyIntent, setLobbyIntent, takeLobbyMic } from './lobby/lobbyIntent';

const h = vi.hoisted(() => {
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onReconnecting: (i: unknown) => void;
    onEnded: (r: number | null) => void;
    onError: (e: unknown) => void;
    onVoiceTicket?: (url: string, ticket: Uint8Array) => void;
    onCameraViewTicket?: (ttl: number, ticket: Uint8Array) => void;
  }
  class FakeRoomSession {
    cbs: RoomCbs;
    sent: string[] = [];
    constructor(_opts: unknown, cbs: RoomCbs) {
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
    sendVoiceJoin() {
      this.sent.push('voiceJoin');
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

  class FakeVoiceSession {
    opts: { helloFlags: number };
    cb: {
      onState: (s: { flags: number; session: number; name: string }) => void;
      onClosed: (info: { code: number | null; reason: string }) => void;
    };
    closed = 0;
    controls: number[] = [];
    constructor(opts: { helloFlags: number }, cb: FakeVoiceSession['cb']) {
      this.opts = opts;
      this.cb = cb;
      voiceSessions.push(this);
    }
    async start() {}
    sendFrame() {}
    sendControl(flags: number) {
      this.controls.push(flags);
    }
    close() {
      this.closed++;
    }
  }
  const voiceSessions: FakeVoiceSession[] = [];

  // The microphone. `fail` is what opening it throws (the message of a
  // VoiceError('capture', …)); every construction is counted, because
  // listening must never construct one.
  const capture = { fail: null as string | null, supported: true };
  class FakeCapture {
    stopped = 0;
    constructor() {
      captures.push(this);
    }
    async start() {
      if (capture.fail !== null) throw new Error(capture.fail);
    }
    async setNoise() {}
    stop() {
      this.stopped++;
    }
  }
  const captures: FakeCapture[] = [];

  // The room's one AudioContext, as far as the room view asks about it.
  const audio = { suspended: false, resumes: 0 };
  class FakeMixer {
    setMasterVolume() {}
    setMasterMuted() {}
    setVoiceMuted() {}
    output() {
      return null;
    }
    voiceOutput() {
      return null;
    }
    context() {
      return null;
    }
    get needsGesture() {
      return audio.suspended;
    }
    async resume() {
      audio.resumes++;
    }
    dispose() {}
  }
  return { roomSessions, FakeRoomSession, voiceSessions, FakeVoiceSession, capture, captures, FakeCapture, audio, FakeMixer };
});

vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: h.FakeRoomSession,
}));
vi.mock('../../transport/viewer-session', () => ({
  ViewerSession: class {
    async start() {}
    async stop() {}
  },
  RECONNECT_MAX_ATTEMPTS: 10,
}));
vi.mock('./camera/cameraSupport', () => ({ roomCamerasSupported: () => true, cameraSendSupported: () => true }));
vi.mock('../../media/camera', async (importActual) => ({
  ...(await importActual<typeof import('../../media/camera')>()),
  listCameras: async () => [],
}));
vi.mock('./voice/voiceSession', async (importActual) => ({
  ...(await importActual<typeof import('./voice/voiceSession')>()),
  VoiceSession: h.FakeVoiceSession,
}));
vi.mock('./voice/voiceCapture', async (importActual) => ({
  ...(await importActual<typeof import('./voice/voiceCapture')>()),
  VoiceCapture: class extends h.FakeCapture {
    override async start() {
      if (h.capture.fail === null) return;
      // The real capture's error for a refused or missing microphone.
      const { VoiceError } = await import('./voice/voiceSession');
      throw new VoiceError('capture', h.capture.fail);
    }
  },
  voiceCaptureSupported: () => h.capture.supported,
}));
vi.mock('./roomAudio', () => ({ RoomAudioMixer: h.FakeMixer }));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useCameraStore } from './camera/cameraStore';
import { useVoiceStore } from './voice/voiceStore';
import { PRIVACY_SETTLE_MS, microphoneGranted } from './voice/useCallVoice';
import { LISTENING_LINE, VOICE_NOTICE, VOICE_PRIVATE_NOTICE } from './voice/voiceCopy';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_REJECT_UNAVAILABLE,
  ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
  VOICE_HELLO_FLAG_LISTEN_ONLY,
  VOICE_HELLO_FLAG_SELF_MUTE,
  VOICE_STATE_FLAG_CONNECTED,
  type RoomState,
  CLOSE_CODE_VOICE_REMOVED,
} from '../../transport/wire';
import { VOICE_ROSTER, callState, cameraRoster } from './stage/callTestKit';

const { roomSessions, voiceSessions, captures } = h;

const flush = () => act(async () => {});
const callBar = () => screen.getByTestId('call-bar');
const barButtons = () =>
  within(callBar())
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
const above = () => screen.queryByTestId('call-bar-above')?.textContent ?? '';
const voiceJoins = (room: (typeof roomSessions)[number]) => room.sent.filter((c) => c === 'voiceJoin').length;
const privacy = (isPrivate: boolean) => ({
  seq: 3,
  kind: ROOM_EVENT_VOICE_PRIVACY,
  voicePrivacyFlags: isPrivate ? ROOM_VOICE_PRIVACY_FLAG_PRIVATE : 0,
});

// What navigator.permissions.query answers for the microphone: a state, a
// rejection ('throws', as Firefox does for this name), or no API at all.
function stubMicrophonePermission(answer: PermissionState | 'throws' | 'missing') {
  const query = vi.fn(async (d: { name: string }) => {
    if (answer === 'throws' || d.name !== 'microphone') throw new TypeError('not a valid permission name');
    return { state: answer };
  });
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: answer === 'missing' ? undefined : { query },
  });
  return query;
}

// Open a room link with a saved nickname: the room's first state arrives.
async function join(state: Partial<RoomState> = {}) {
  localStorage.setItem('gawk:nickname', 'Sami');
  render(<RoomScreen code="AB2CD3" />);
  await waitFor(() => expect(roomSessions).toHaveLength(1));
  const room = roomSessions[0];
  const first = callState({ attachments: [], ...state });
  act(() => room.cbs.onState(first));
  if ((first.caps & ROOM_CAP_VOICE) !== 0) act(() => room.cbs.onEvent(VOICE_ROSTER));
  if ((first.caps & ROOM_CAP_CAMERA) !== 0) {
    act(() => room.cbs.onEvent(cameraRoster([], [])));
    await act(async () => room.cbs.onCameraViewTicket!(60_000, new Uint8Array([1])));
  }
  await flush();
  return room;
}

// The relay answers the latest VoiceJoin, and Mumble has the session.
async function voiceUp(room: (typeof roomSessions)[number], nth = 1) {
  await waitFor(() => expect(voiceJoins(room)).toBe(nth));
  await act(async () => room.cbs.onVoiceTicket!('https://bridge.test/voice', new Uint8Array([1])));
  await waitFor(() => expect(voiceSessions).toHaveLength(nth));
  await act(async () =>
    voiceSessions[nth - 1].cb.onState({ flags: VOICE_STATE_FLAG_CONNECTED, session: 14, name: 'Sami [web]' }),
  );
  return voiceSessions[nth - 1];
}

async function unmute() {
  await act(async () => fireEvent.click(within(callBar()).getByRole('button', { name: 'Unmute' })));
}

beforeEach(() => {
  roomSessions.length = 0;
  voiceSessions.length = 0;
  captures.length = 0;
  h.capture.fail = null;
  h.capture.supported = true;
  h.audio.suspended = false;
  h.audio.resumes = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  useRoomStore.getState().reset();
  useVoiceStore.getState().reset();
  useCameraStore.getState().reset();
  stubMicrophonePermission('missing');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearLobbyIntent();
});

describe('joining a call joins voice, listening (D6)', () => {
  it('asks for voice listen-only exactly once after the first state, and constructs no capture', async () => {
    const room = await join();
    expect(voiceJoins(room)).toBe(1);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: true });
    const session = await voiceUp(room);
    expect(session.opts.helloFlags & VOICE_HELLO_FLAG_LISTEN_ONLY).toBe(VOICE_HELLO_FLAG_LISTEN_ONLY);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
    // No microphone was touched: nothing can have prompted.
    expect(captures).toHaveLength(0);

    // Later states of the same session (a resync, a roster change) join nothing.
    act(() => room.cbs.onState(callState({ attachments: [], seq: 4 })));
    act(() => room.cbs.onState(callState({ attachments: [], seq: 5 })));
    await flush();
    expect(voiceJoins(room)).toBe(1);
    expect(voiceSessions).toHaveLength(1);
  });

  // A call's creator: the relay answers the mint before the bridge is in the
  // new room's channel, and refuses a VoiceJoin until it is (measured on a
  // real relay and bridge, 2026-12-06).
  it('waits for the relay to say voice can be joined, then joins once', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(callState({ attachments: [] })));
    await flush();
    expect(voiceJoins(room)).toBe(0);
    expect(useVoiceStore.getState().phase).toBe('idle');
    // The observer is not in the channel yet: a roster without Available.
    act(() => room.cbs.onEvent({ ...VOICE_ROSTER, voiceFlags: 0, voiceRoster: [] }));
    expect(voiceJoins(room)).toBe(0);
    expect(within(callBar()).getByRole('button', { name: 'Join voice' })).toBeTruthy();
    act(() => room.cbs.onEvent(VOICE_ROSTER));
    expect(voiceJoins(room)).toBe(1);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: true });
    act(() => room.cbs.onEvent(VOICE_ROSTER));
    act(() => room.cbs.onEvent({ ...VOICE_ROSTER, voiceFlags: 0, voiceRoster: [] }));
    act(() => room.cbs.onEvent(VOICE_ROSTER));
    expect(voiceJoins(room)).toBe(1);
  });

  // R91 CL8 (docs/95 OD9, D15): these two left voice with the People
  // panel's Leave voice, which a room with cameras no longer has. Voice
  // ends there only when it is taken away, so that is what they do now.
  it('someone who joined voice themselves while it waited is not joined a second time', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(callState({ attachments: [] })));
    await flush();
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Join voice' }));
    expect(voiceJoins(room)).toBe(1);
    act(() => room.cbs.onEvent(VOICE_ROSTER));
    await flush();
    expect(voiceJoins(room)).toBe(1);
  });

  it('does not join again when the person was removed from voice and another state arrives', async () => {
    const room = await join();
    const session = await voiceUp(room);
    act(() => session.cb.onClosed({ code: CLOSE_CODE_VOICE_REMOVED, reason: '' }));
    expect(useVoiceStore.getState().phase).toBe('removed');
    act(() => room.cbs.onState(callState({ attachments: [], seq: 4 })));
    await flush();
    expect(voiceJoins(room)).toBe(1);
    expect(useVoiceStore.getState().phase).toBe('removed');
    // The bar offers the way back.
    expect(within(callBar()).getByRole('button', { name: 'Join voice' })).toBeTruthy();
  });

  it('never in a room without cameras', async () => {
    const room = await join({ caps: ROOM_CAP_VOICE });
    await flush();
    expect(voiceJoins(room)).toBe(0);
    expect(useVoiceStore.getState().phase).toBe('idle');
    expect(captures).toHaveLength(0);
    // Its voice is where it was: the invite chip, not a call bar.
    expect(screen.queryByTestId('call-bar')).toBeNull();
  });

  it('never in a room with cameras and no voice', async () => {
    const room = await join({ caps: ROOM_CAP_CAMERA });
    expect(voiceJoins(room)).toBe(0);
    expect(within(callBar()).queryByRole('button', { name: 'Unmute' })).toBeNull();
    expect(within(callBar()).queryByRole('button', { name: 'Join voice' })).toBeNull();
  });

  it('a room that gains cameras after its first state is not joined for the person: the bar offers Join voice', async () => {
    const room = await join({ caps: ROOM_CAP_VOICE });
    act(() => room.cbs.onState(callState({ attachments: [], seq: 4 })));
    act(() => room.cbs.onEvent(cameraRoster([], [])));
    await flush();
    expect(voiceJoins(room)).toBe(0);
    expect(within(callBar()).getByRole('button', { name: 'Join voice' })).toBeTruthy();
  });

  it('the bar reads Voice… while joining, then Unmute and Deafen while listening', async () => {
    const room = await join();
    expect(callBar().textContent).toContain('Voice…');
    expect(within(callBar()).queryByRole('button', { name: 'Unmute' })).toBeNull();
    await voiceUp(room);
    expect(barButtons()).toEqual(['Unmute', 'Turn camera on', 'Camera settings', 'Share screen', 'More ways to share', 'Deafen', 'Leave']);
    expect(within(callBar()).queryByRole('button', { name: 'Microphone settings' })).toBeNull();
  });

  it('voice unavailable: Join voice joins listening directly, without the panel or a capture', async () => {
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
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Join voice' }));
    expect(voiceJoins(room)).toBe(2);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: true });
    expect(screen.queryByTestId('room-panel-wrap')).toBeNull();
    expect(captures).toHaveLength(0);
  });

  it('a browser that cannot capture listens and is offered no Unmute', async () => {
    h.capture.supported = false;
    const room = await join();
    await voiceUp(room);
    expect(barButtons()).toEqual(['Turn camera on', 'Camera settings', 'Share screen', 'More ways to share', 'Deafen', 'Leave']);
  });

  // R91 CL8 (docs/95 OD9, D15): was "the People panel's Voice section shows
  // its in-voice state". A room with cameras has no Voice section.
  it('with voice joined, the People panel has no Voice section and no Leave voice: voice is the bar’s', async () => {
    const room = await join();
    await voiceUp(room);
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.getByTestId('room-panel')).toBeTruthy();
    expect(screen.queryByTestId('voice-panel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave voice' })).toBeNull();
  });
});

describe('Unmute (D7)', () => {
  it('leaves the listening session and joins with capture, selfMuted false', async () => {
    const room = await join();
    const listening = await voiceUp(room);
    expect(captures).toHaveLength(0);
    await unmute();
    expect(listening.closed).toBe(1);
    expect(captures).toHaveLength(1);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'joining', listenOnly: false, selfMuted: false });
    expect(callBar().textContent).toContain('Voice…');
    const talking = await voiceUp(room, 2);
    expect(talking.opts.helloFlags & (VOICE_HELLO_FLAG_LISTEN_ONLY | VOICE_HELLO_FLAG_SELF_MUTE)).toBe(0);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: false, selfMuted: false });
    // Talking: today's microphone toggle and its settings, unchanged.
    expect(barButtons()).toEqual([
      'Mute microphone',
      'Microphone settings',
      'Turn camera on',
      'Camera settings',
      'Share screen',
      'More ways to share',
      'Deafen',
      'Leave',
    ]);
  });

  it('a refused microphone leaves the listening session up and shows the microphone’s own failure line above the bar', async () => {
    const room = await join();
    await voiceUp(room);
    h.capture.fail = 'Microphone access was refused.';
    await unmute();
    await flush();
    expect(captures).toHaveLength(1);
    expect(captures[0].stopped).toBe(1);
    // The session that was listening is the one still there: no rejoin.
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
    expect(voiceJoins(room)).toBe(1);
    expect(voiceSessions).toHaveLength(1);
    const note = within(screen.getByTestId('call-bar-above')).getByTestId('mic-note');
    expect(note.textContent).toBe('Couldn’t use the microphone. Microphone access was refused.');
    expect(note.getAttribute('role')).toBe('status');
    // Still listening, and Unmute is still there to try again.
    expect(within(callBar()).getByRole('button', { name: 'Unmute' })).toBeTruthy();
    // The refusal is not remembered as a microphone left on.
    expect(localStorage.getItem('gawk:call-mic')).toBeNull();
    expect(localStorage.getItem('gawk:call-unmuted-once')).toBeNull();

    // Allowed the second time: the line goes.
    h.capture.fail = null;
    await unmute();
    await voiceUp(room, 2);
    expect(screen.queryByTestId('mic-note')).toBeNull();
    expect(useVoiceStore.getState().listenOnly).toBe(false);
  });

  it('no microphone at all says so in the same place', async () => {
    const room = await join();
    await voiceUp(room);
    h.capture.fail = 'No microphone was found.';
    await unmute();
    await flush();
    expect(screen.getByTestId('mic-note').textContent).toBe('Couldn’t use the microphone. No microphone was found.');
  });
});

describe('the remembered state (gawk:call-mic)', () => {
  it('is on after a successful Unmute, off after Mute, on again after unmuting', async () => {
    const room = await join();
    await voiceUp(room);
    expect(localStorage.getItem('gawk:call-mic')).toBeNull();
    await unmute();
    expect(localStorage.getItem('gawk:call-mic')).toBe('on');
    await voiceUp(room, 2);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Mute microphone' }));
    expect(localStorage.getItem('gawk:call-mic')).toBe('off');
    expect(useVoiceStore.getState().selfMuted).toBe(true);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Unmute microphone' }));
    expect(localStorage.getItem('gawk:call-mic')).toBe('on');
  });

  it('the first successful Unmute answers the talk-mode question, so no room asks it later', async () => {
    const room = await join();
    await voiceUp(room);
    expect(localStorage.getItem('gawk:voice-talk-chosen')).toBeNull();
    await unmute();
    await voiceUp(room, 2);
    expect(localStorage.getItem('gawk:voice-talk-chosen')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.queryByTestId('voice-first-join')).toBeNull();
  });

  it('a mute in a room without cameras does not touch it', async () => {
    const room = await join({ caps: ROOM_CAP_VOICE });
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    await act(async () => fireEvent.click(within(screen.getByTestId('voice-panel')).getByRole('button', { name: /Join voice/ })));
    await voiceUp(room);
    fireEvent.click(within(screen.getByTestId('voice-panel')).getByRole('button', { name: 'Mute microphone' }));
    expect(useVoiceStore.getState().selfMuted).toBe(true);
    expect(localStorage.getItem('gawk:call-mic')).toBeNull();
  });

  it('on with the permission granted joins with capture at once, unmuted', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    const query = stubMicrophonePermission('granted');
    const room = await join();
    await waitFor(() => expect(captures).toHaveLength(1));
    expect(query).toHaveBeenCalledWith({ name: 'microphone' });
    const session = await voiceUp(room);
    expect(session.opts.helloFlags & (VOICE_HELLO_FLAG_LISTEN_ONLY | VOICE_HELLO_FLAG_SELF_MUTE)).toBe(0);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: false, selfMuted: false });
    expect(voiceJoins(room)).toBe(1);
    expect(within(callBar()).getByRole('button', { name: 'Mute microphone' })).toBeTruthy();
  });

  for (const answer of ['prompt', 'denied', 'throws', 'missing'] as const) {
    it(`on with the permission ${answer} joins listening: no capture, so no prompt`, async () => {
      localStorage.setItem('gawk:call-mic', 'on');
      stubMicrophonePermission(answer);
      const room = await join();
      const session = await voiceUp(room);
      expect(captures).toHaveLength(0);
      expect(session.opts.helloFlags & VOICE_HELLO_FLAG_LISTEN_ONLY).toBe(VOICE_HELLO_FLAG_LISTEN_ONLY);
      expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
      expect(voiceJoins(room)).toBe(1);
    });
  }

  it('off, or never set, joins listening without asking the browser anything', async () => {
    localStorage.setItem('gawk:call-mic', 'off');
    const query = stubMicrophonePermission('granted');
    const room = await join();
    await voiceUp(room);
    expect(query).not.toHaveBeenCalled();
    expect(captures).toHaveLength(0);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
  });

  it('on and granted, but the microphone will not open: listening, with the failure line', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    stubMicrophonePermission('granted');
    h.capture.fail = 'No microphone was found.';
    const room = await join();
    await voiceUp(room);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
    expect(screen.getByTestId('mic-note').textContent).toContain('No microphone was found.');
  });

  // R98 (docs/101 D3): the lobby's word beats the remembered state, once.
  for (const answer of ['prompt', 'missing'] as const) {
    it(`the lobby's microphone on joins with capture at once, unmuted, with the permission ${answer}`, async () => {
      localStorage.setItem('gawk:call-mic', 'off');
      const query = stubMicrophonePermission(answer);
      setLobbyIntent({ mic: true, camera: false });
      const room = await join();
      await waitFor(() => expect(captures).toHaveLength(1));
      expect(query).not.toHaveBeenCalled();
      const session = await voiceUp(room);
      expect(session.opts.helloFlags & (VOICE_HELLO_FLAG_LISTEN_ONLY | VOICE_HELLO_FLAG_SELF_MUTE)).toBe(0);
      expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: false, selfMuted: false });
      expect(voiceJoins(room)).toBe(1);
      expect(localStorage.getItem('gawk:call-mic')).toBe('on');
    });
  }

  it("the lobby's microphone off joins listening, even where it was left on and is allowed", async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    const query = stubMicrophonePermission('granted');
    setLobbyIntent({ mic: false, camera: false });
    const room = await join();
    await voiceUp(room);
    expect(query).not.toHaveBeenCalled();
    expect(captures).toHaveLength(0);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
  });

  it("the lobby's word is taken once: the next session goes by the remembered state", async () => {
    setLobbyIntent({ mic: true, camera: false });
    expect(takeLobbyMic('AB2CD3')).toBe(true);
    const room = await join();
    await voiceUp(room);
    expect(captures).toHaveLength(0);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
  });

  // Review of #990: a word left untaken would outlive its call and decide a
  // later Rejoin, which goes back to the room without a lobby. It is taken
  // with the first joined state, whatever that state then decides.
  it("the lobby's word is taken with the first joined state, even when no join follows", async () => {
    setLobbyIntent({ mic: true, camera: false });
    await join({ caps: ROOM_CAP_VOICE });
    expect(takeLobbyMic('AB2CD3')).toBeNull();
  });

  it("another room's lobby microphone is not this room's (review of #990)", async () => {
    localStorage.setItem('gawk:call-mic', 'off');
    setLobbyIntent({ mic: true, camera: false }, 'ZZ9ZZ9');
    const room = await join();
    await voiceUp(room);
    expect(captures).toHaveLength(0);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
  });

  it("the lobby's microphone on that will not open now: listening, with the failure line", async () => {
    setLobbyIntent({ mic: true, camera: false });
    h.capture.fail = 'No microphone was found.';
    const room = await join();
    await voiceUp(room);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
    expect(screen.getByTestId('mic-note').textContent).toContain('No microphone was found.');
  });

  it('microphoneGranted is true only for a granted answer', async () => {
    stubMicrophonePermission('granted');
    expect(await microphoneGranted()).toBe(true);
    for (const answer of ['prompt', 'denied', 'throws', 'missing'] as const) {
      stubMicrophonePermission(answer);
      expect(await microphoneGranted()).toBe(false);
    }
  });
});

describe('the listening line (§5.4)', () => {
  it('shows above the bar while listening, with the Mumble notice until the relay says the call is private', async () => {
    const room = await join();
    await voiceUp(room);
    expect(above()).toContain(LISTENING_LINE);
    // Before the first word in a shared channel, the person can read this.
    expect(above()).toContain(VOICE_NOTICE);
    expect(above()).not.toContain(VOICE_PRIVATE_NOTICE);
    act(() => room.cbs.onEvent(privacy(true)));
    expect(above()).toContain(LISTENING_LINE);
    expect(above()).toContain(VOICE_PRIVATE_NOTICE);
    expect(above()).not.toContain(VOICE_NOTICE);
    // The claim goes the moment the relay takes it back.
    act(() => room.cbs.onEvent(privacy(false)));
    expect(above()).toContain(VOICE_NOTICE);
    expect(above()).not.toContain(VOICE_PRIVATE_NOTICE);
  });

  it('goes with the first successful Unmute, and is not shown on this device again', async () => {
    const room = await join();
    await voiceUp(room);
    expect(above()).toContain(LISTENING_LINE);
    await unmute();
    await voiceUp(room, 2);
    expect(above()).not.toContain(LISTENING_LINE);
    expect(localStorage.getItem('gawk:call-unmuted-once')).toBe('1');

    // The next call on this device, listening again (the microphone was
    // left off): no line.
    cleanup();
    roomSessions.length = 0;
    voiceSessions.length = 0;
    localStorage.setItem('gawk:call-mic', 'off');
    const next = await join();
    await voiceUp(next);
    expect(useVoiceStore.getState().listenOnly).toBe(true);
    expect(above()).not.toContain(LISTENING_LINE);
  });

  it('a refused Unmute keeps it for later: the failure line stands in its place meanwhile', async () => {
    const room = await join();
    await voiceUp(room);
    h.capture.fail = 'Microphone access was refused.';
    await unmute();
    await flush();
    expect(above()).toContain('Couldn’t use the microphone.');
    expect(above()).not.toContain(LISTENING_LINE);
    expect(localStorage.getItem('gawk:call-unmuted-once')).toBeNull();
  });

  it('is not shown in a room without cameras, listening or not', async () => {
    const room = await join({ caps: ROOM_CAP_VOICE });
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    await act(async () => fireEvent.click(within(screen.getByTestId('voice-panel')).getByRole('button', { name: 'Listen only' })));
    await voiceUp(room);
    expect(useVoiceStore.getState()).toMatchObject({ phase: 'connected', listenOnly: true });
    expect(document.body.textContent).not.toContain(LISTENING_LINE);
  });
});

describe('the privacy notice (D14)', () => {
  const openPopover = async (room: (typeof roomSessions)[number]) => {
    await voiceUp(room);
    await unmute();
    await voiceUp(room, 2);
    fireEvent.click(within(callBar()).getByRole('button', { name: 'Microphone settings' }));
    return screen.getByTestId('voice-mic-popover');
  };

  it('the Microphone popover ends with the Mumble notice until a privacy event with the bit set, and has no Voice panel link', async () => {
    const room = await join();
    const popover = await openPopover(room);
    const note = within(popover).getByTestId('voice-privacy-note');
    expect(note.textContent).toBe(VOICE_NOTICE);
    expect(popover.lastElementChild).toBe(note);
    expect(within(popover).queryByRole('button', { name: 'Voice panel' })).toBeNull();

    act(() => room.cbs.onEvent(privacy(false)));
    expect(note.textContent).toBe(VOICE_NOTICE);
    act(() => room.cbs.onEvent(privacy(true)));
    expect(note.textContent).toBe(VOICE_PRIVATE_NOTICE);
    act(() => room.cbs.onEvent(privacy(false)));
    expect(note.textContent).toBe(VOICE_NOTICE);
  });

  it('a new room state withdraws the claim until the relay repeats it', async () => {
    const room = await join();
    const popover = await openPopover(room);
    act(() => room.cbs.onEvent(privacy(true)));
    expect(within(popover).getByTestId('voice-privacy-note').textContent).toBe(VOICE_PRIVATE_NOTICE);
    act(() => room.cbs.onState(callState({ attachments: [], seq: 4 })));
    expect(screen.getByTestId('voice-privacy-note').textContent).toBe(VOICE_NOTICE);
  });

  it('joined straight to the microphone in a call that is not private: the Mumble notice is a toast, once', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    stubMicrophonePermission('granted');
    const room = await join();
    await waitFor(() => expect(captures).toHaveLength(1));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await voiceUp(room);
    expect(above()).not.toContain(VOICE_NOTICE);
    await act(async () => vi.advanceTimersByTime(PRIVACY_SETTLE_MS));
    expect(above()).toContain(VOICE_NOTICE);
    // Once: a later Mumble reconnect does not say it again.
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(above()).not.toContain(VOICE_NOTICE);
    await act(async () =>
      voiceSessions[0].cb.onState({ flags: VOICE_STATE_FLAG_CONNECTED, session: 14, name: 'Sami [web]' }),
    );
    await act(async () => vi.advanceTimersByTime(PRIVACY_SETTLE_MS));
    expect(above()).not.toContain(VOICE_NOTICE);
  });

  it('joined straight to the microphone in a call the relay says is private: no toast', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    stubMicrophonePermission('granted');
    const room = await join();
    await waitFor(() => expect(captures).toHaveLength(1));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await voiceUp(room);
    act(() => room.cbs.onEvent(privacy(true)));
    await act(async () => vi.advanceTimersByTime(PRIVACY_SETTLE_MS + 100));
    expect(above()).not.toContain(VOICE_NOTICE);
  });

  it('joined listening: no toast, the listening line carries the notice instead', async () => {
    const room = await join();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await voiceUp(room);
    await act(async () => vi.advanceTimersByTime(PRIVACY_SETTLE_MS + 100));
    expect(screen.getAllByRole('status').filter((el) => el.textContent === VOICE_NOTICE)).toHaveLength(0);
    expect(above()).toContain(LISTENING_LINE);
  });
});

// A person who opened a link with a saved nickname has not touched the page:
// the browser holds the audio context until they do.
describe('voice playback before the first click', () => {
  it('the room’s "Tap for sound" covers a call’s voice, and the first click anywhere starts it', async () => {
    h.audio.suspended = true;
    const room = await join();
    await voiceUp(room);
    // No stream is on the stage: before R91 nothing asked about the context.
    await waitFor(() => expect(above()).toContain('Tap for sound'));
    expect(h.audio.resumes).toBeLessThanOrEqual(1); // the join's own attempt, which a browser refuses
    const before = h.audio.resumes;
    // The click lands on something else entirely.
    h.audio.suspended = false;
    await act(async () => fireEvent.click(screen.getByTestId('room-header')));
    expect(h.audio.resumes).toBe(before + 1);
    expect(above()).not.toContain('Tap for sound');
  });

  it('the prompt itself resumes it too', async () => {
    h.audio.suspended = true;
    const room = await join();
    await voiceUp(room);
    const prompt = await screen.findByRole('button', { name: /Tap for sound/ });
    const before = h.audio.resumes;
    h.audio.suspended = false;
    await act(async () => fireEvent.click(prompt));
    expect(h.audio.resumes).toBeGreaterThan(before);
    expect(screen.queryByRole('button', { name: /Tap for sound/ })).toBeNull();
  });

  it('a room without cameras is as before: no prompt without a stream on the stage', async () => {
    h.audio.suspended = true;
    const room = await join({ caps: ROOM_CAP_VOICE });
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    await act(async () => fireEvent.click(within(screen.getByTestId('voice-panel')).getByRole('button', { name: 'Listen only' })));
    await voiceUp(room);
    await new Promise((r) => setTimeout(r, 1100));
    expect(screen.queryByRole('button', { name: /Tap for sound/ })).toBeNull();
  });
});
