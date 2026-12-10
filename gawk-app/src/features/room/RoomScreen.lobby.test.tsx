// @vitest-environment jsdom
//
// The lobby and the after-call screen (R91 CL9, docs/95 §5.10), from the
// room route, with the peek and the room session faked at their seams. What
// is pinned: a room link looks before it joins; a call gets the lobby and
// joins only on Join call; everything else, and a relay with no peek, goes
// the way it always did; nothing asks the browser for a device; the lobby
// never claims the call is private.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => {
  interface PeekCbs {
    onPeek: (p: unknown) => void;
    onEnded: () => void;
    onUnavailable: () => void;
  }
  class FakePeek {
    opts: { serverUrl: string; code: string };
    cbs: PeekCbs;
    started = false;
    stopped = false;
    constructor(opts: FakePeek['opts'], cbs: PeekCbs) {
      this.opts = opts;
      this.cbs = cbs;
      peeks.push(this);
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
  }
  const peeks: FakePeek[] = [];
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
  }
  class FakeRoomSession {
    opts: { target: unknown; nickname: string; grant: unknown };
    cbs: RoomCbs;
    stopped = false;
    constructor(opts: FakeRoomSession['opts'], cbs: RoomCbs) {
      this.opts = opts;
      this.cbs = cbs;
      rooms.push(this);
    }
    async start() {
      this.cbs.onConnected();
    }
    stop() {
      this.stopped = true;
    }
    attach() {}
    detach() {}
    setNickname() {}
    endRoom() {}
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
  const rooms: FakeRoomSession[] = [];
  return { peeks, FakePeek, rooms, FakeRoomSession, playback: { supported: true } };
});

vi.mock('../../transport/room-peek', () => ({ RoomPeekSession: h.FakePeek }));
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
vi.mock('./voice/voicePlayback', async (importActual) => ({
  ...(await importActual<typeof import('./voice/voicePlayback')>()),
  voicePlaybackSupported: () => h.playback.supported,
}));

import { RoomScreen } from './RoomScreen';
import { CallEnded } from './lobby/CallEnded';
import { stashGrant } from './grantHandoff';
import { useRoomStore } from '../../state/roomStore';
import { DEFAULT_SERVER_ID, useTransportStore } from '../../state/transportStore';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, type RoomPeek } from '../../transport/wire';
import { clearLobbyIntent, takeLobbyCamera, takeLobbyMic } from './lobby/lobbyIntent';

const { peeks, rooms } = h;

const CALL: RoomPeek = { ended: false, caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE, count: 3, names: ['Aino', 'Kimmo', 'Jussi'] };

// The peek and the room session both dial a macrotask after mount.
const tick = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function open(props: { code?: string; linkNickname?: string | null } = {}) {
  render(<RoomScreen code={props.code ?? 'K7M2QX'} linkNickname={props.linkNickname} />);
  await tick();
  return peeks[peeks.length - 1];
}

const getUserMedia = vi.fn();
const enumerateDevices = vi.fn();
const permissionsQuery = vi.fn();

beforeEach(() => {
  (globalThis as { WebTransport?: unknown }).WebTransport = class {};
  peeks.length = 0;
  rooms.length = 0;
  h.playback.supported = true;
  localStorage.clear();
  sessionStorage.clear();
  const t = useTransportStore.getState();
  t.reloadFromStorage();
  t.selectServer(DEFAULT_SERVER_ID);
  t.setSessionOverride(null);
  useRoomStore.getState().reset();
  window.history.replaceState(null, '', '/#/room/K7M2QX');
  getUserMedia.mockReset();
  enumerateDevices.mockReset();
  permissionsQuery.mockReset().mockResolvedValue({ state: 'prompt' });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, enumerateDevices } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: permissionsQuery } });
});
afterEach(() => {
  cleanup();
  delete (globalThis as { WebTransport?: unknown }).WebTransport;
  vi.unstubAllGlobals();
  clearLobbyIntent();
});

// A browser that can capture and encode both (voiceCaptureSupported,
// cameraSendSupported).
function stubCapture() {
  for (const name of ['AudioEncoder', 'AudioWorkletNode', 'AudioData', 'VideoEncoder', 'VideoDecoder']) {
    vi.stubGlobal(name, class {});
  }
}

interface Track {
  kind: string;
  stopped: boolean;
}

// getUserMedia hands out one fake track per call; enumerateDevices lists two
// microphones and a camera.
function fakeDevices(): { tracks: Track[] } {
  const tracks: Track[] = [];
  getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
    const kind = c.audio ? 'audio' : 'video';
    const track = {
      kind,
      stopped: false,
      stop() {
        this.stopped = true;
      },
      getSettings: () => ({ deviceId: kind === 'audio' ? 'mic-a' : 'cam-a' }),
      addEventListener() {},
    };
    tracks.push(track);
    return {
      getTracks: () => [track],
      getAudioTracks: () => (kind === 'audio' ? [track] : []),
      getVideoTracks: () => (kind === 'video' ? [track] : []),
    };
  });
  enumerateDevices.mockResolvedValue([
    { kind: 'audioinput', deviceId: 'mic-a', label: 'Built-in mic' },
    { kind: 'audioinput', deviceId: 'mic-b', label: 'USB mic' },
    { kind: 'videoinput', deviceId: 'cam-a', label: 'Webcam' },
  ]);
  return { tracks };
}

describe('a room link looks before it joins', () => {
  it('peeks at the room by its code and joins nothing meanwhile', async () => {
    const peek = await open();
    expect(peeks).toHaveLength(1);
    expect(peek.opts.code).toBe('K7M2QX');
    expect(peek.started).toBe(true);
    expect(rooms).toHaveLength(0);
    expect(screen.getByTestId('call-gate').textContent).toContain('Opening the room…');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a call gets the lobby: who is there, the name, one Join call button', async () => {
    localStorage.setItem('gawk:nickname', 'Leena');
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    const lobby = within(screen.getByTestId('call-lobby'));
    expect(lobby.getByRole('heading', { name: 'Ready to join?' })).toBeTruthy();
    expect(lobby.getByTestId('people-line').textContent).toContain('Aino, Kimmo and Jussi are here');
    expect((lobby.getByLabelText('What should we call you?') as HTMLInputElement).value).toBe('Leena');
    expect(lobby.getAllByRole('button', { name: 'Join call' })).toHaveLength(1);
    // The room's code, with its link to copy.
    expect(lobby.getAllByTestId('room-code')[0].textContent).toContain('K7M2QX');
    // R98: minimal words. No hints under the name or the preview, and no
    // line about the microphone: the toggles say it.
    expect(lobby.getByText('What should we call you?').tagName).toBe('LABEL');
    expect(screen.getByTestId('call-lobby').textContent).not.toMatch(/straight away|turn them on|seen only by/);
    // Still looking, still not in the room.
    expect(peek.stopped).toBe(false);
    expect(rooms).toHaveLength(0);
  });

  it('never claims the call is private, and never asks the browser for a device', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await tick();
    const text = screen.getByTestId('call-lobby').textContent ?? '';
    expect(text).not.toMatch(/only people in this call/i);
    expect(text).not.toMatch(/private/i);
    expect(screen.queryByRole('button', { name: /unmute|microphone|camera/i })).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(enumerateDevices).not.toHaveBeenCalled();
  });

  it('follows the call while the lobby is up', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    act(() => peek.cbs.onPeek({ ...CALL, count: 1, names: ['Aino'] }));
    expect(screen.getByTestId('people-line').textContent).toContain('Aino is here');
    act(() => peek.cbs.onPeek({ ...CALL, count: 0, names: [] }));
    expect(screen.getByTestId('people-line').textContent).toContain('Nobody is here yet.');
    act(() => peek.cbs.onPeek({ ...CALL, count: 30, names: ['Aino', 'Kimmo', 'Jussi', 'Leena'] }));
    expect(screen.getByTestId('people-line').textContent).toContain('Aino, Kimmo and 28 others are here');
  });

  it('opens the microphone by itself for someone who left it on and whose browser allows it (R98, docs/101 D2)', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    permissionsQuery.mockResolvedValue({ state: 'granted' });
    stubCapture();
    const { tracks } = fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await tick();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0][0]).toMatchObject({ video: false });
    expect(tracks).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Turn microphone off' }).getAttribute('aria-pressed')).toBe('true');
    // The camera was not left on: it waits for a tap.
    expect(screen.getByRole('button', { name: 'Turn camera on' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('left on but not yet allowed: the toggle stays off and nothing is asked (D2)', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    localStorage.setItem('gawk:camera-on', '1');
    stubCapture();
    fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await tick();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(enumerateDevices).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Turn microphone on' })).toBeTruthy();
  });
});

describe('the lobby’s microphone and camera (R98, docs/101)', () => {
  it('offers both toggles on the preview and asks the browser nothing until one is tapped', async () => {
    stubCapture();
    fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await tick();
    const lobby = within(screen.getByTestId('call-lobby'));
    expect(lobby.getByRole('button', { name: 'Turn microphone on' })).toBeTruthy();
    expect(lobby.getByRole('button', { name: 'Turn camera on' })).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(enumerateDevices).not.toHaveBeenCalled();
  });

  it('the camera tap shows your picture; the microphone tap shows its level', async () => {
    stubCapture();
    fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' })));
    await tick();
    expect(screen.getByTestId('lobby-self-view')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn microphone on' })));
    await tick();
    expect(screen.getByRole('meter', { name: 'Microphone level' })).toBeTruthy();
  });

  it('a refused camera says so under the preview and stays off', async () => {
    stubCapture();
    fakeDevices();
    getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' })));
    await tick();
    expect(screen.getByText(/Allow camera access for this site/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toBeTruthy();
  });

  it('picks a microphone from the list once one is open, and remembers it', async () => {
    stubCapture();
    fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn microphone on' })));
    await tick();
    fireEvent.click(screen.getByRole('button', { name: 'Microphone settings' }));
    await act(async () => fireEvent.click(within(screen.getByTestId('lobby-mic-popover')).getByRole('radio', { name: 'USB mic' })));
    await tick();
    expect(localStorage.getItem('gawk:mic-device')).toBe('mic-b');
    expect(getUserMedia.mock.calls[1][0].audio.deviceId).toEqual({ ideal: 'mic-b' });
  });

  it('Join lets go of both, remembers them, and leaves the call its word', async () => {
    stubCapture();
    const { tracks } = fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn microphone on' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' })));
    await tick();
    expect(tracks).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    expect(tracks.every((t) => t.stopped)).toBe(true);
    expect(localStorage.getItem('gawk:call-mic')).toBe('on');
    expect(localStorage.getItem('gawk:camera-on')).toBe('1');
    expect({ mic: takeLobbyMic('K7M2QX'), camera: takeLobbyCamera('K7M2QX') }).toEqual({ mic: true, camera: true });
    await tick();
    expect(rooms).toHaveLength(1);
  });

  it('Join with both off remembers them off', async () => {
    localStorage.setItem('gawk:call-mic', 'on');
    localStorage.setItem('gawk:camera-on', '1');
    stubCapture();
    fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await tick();
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    expect(localStorage.getItem('gawk:call-mic')).toBe('off');
    expect(localStorage.getItem('gawk:camera-on')).toBe('0');
    expect({ mic: takeLobbyMic('K7M2QX'), camera: takeLobbyCamera('K7M2QX') }).toEqual({ mic: false, camera: false });
  });

  it('leaving the lobby another way stops what it opened', async () => {
    stubCapture();
    const { tracks } = fakeDevices();
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' })));
    await tick();
    cleanup();
    expect(tracks[0].stopped).toBe(true);
  });
});

describe('Join call', () => {
  it('joins the room under the name in the field, remembers it, and asks nothing more', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: '  Leena  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(peek.stopped).toBe(true);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.target).toEqual({ kind: 'join', code: 'K7M2QX' });
    expect(rooms[0].opts.nickname).toBe('Leena');
    expect(rooms[0].opts.grant).toBeNull();
    expect(localStorage.getItem('gawk:nickname')).toBe('Leena');
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('a returning visitor still gets the lobby, with their name in it: one tap to join', async () => {
    localStorage.setItem('gawk:nickname', 'Leena');
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    expect(rooms).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.nickname).toBe('Leena');
  });

  it('with the field empty joins as a guest, without the name prompt', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    expect((screen.getByLabelText('What should we call you?') as HTMLInputElement).value).toBe('');
    fireEvent.submit(screen.getByRole('button', { name: 'Join call' }).closest('form')!);
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.nickname).toBe('');
    expect(localStorage.getItem('gawk:nickname')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
  });

  it('a link’s name prefills the field only when none is remembered', async () => {
    const peek = await open({ linkNickname: 'mumble-name' });
    act(() => peek.cbs.onPeek(CALL));
    expect((screen.getByLabelText('What should we call you?') as HTMLInputElement).value).toBe('mumble-name');
    // Nobody joins under a forwarded link's name unasked: it is a field.
    expect(rooms).toHaveLength(0);
    cleanup();
    localStorage.setItem('gawk:nickname', 'Leena');
    const again = await open({ linkNickname: 'mumble-name' });
    act(() => again.cbs.onPeek(CALL));
    expect((screen.getByLabelText('What should we call you?') as HTMLInputElement).value).toBe('Leena');
  });
});

// R93 (docs/97 D2, OD1, §5.1): the diagnostics box, one quiet line under
// Join call, ticked by default.
describe('the diagnostics box', () => {
  const box = () => within(screen.getByTestId('call-lobby')).getByRole('checkbox', { name: /Send anonymous diagnostics/ }) as HTMLInputElement;

  it('is ticked the first time and sits under the button', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    expect(box().checked).toBe(true);
    // After the button: the name, then Join call, then the box.
    const form = screen.getByRole('button', { name: 'Join call' }).closest('form')!;
    const order = Array.from(form.querySelectorAll('input, button')).map((el) => (el as HTMLInputElement).type);
    expect(order).toEqual(['text', 'submit', 'checkbox', 'button']);
  });

  // D15: "What is sent" opens two sentences in place and changes nothing.
  it('What is sent opens in place, links to the full terms, and closes on a second press, Escape or outside', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    const lobby = within(screen.getByTestId('call-lobby'));
    const button = lobby.getByRole('button', { name: 'What is sent' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(lobby.queryByRole('dialog')).toBeNull();

    fireEvent.click(button);
    const panel = lobby.getByRole('dialog', { name: 'What is sent' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.textContent).toContain('How the call is running for you');
    expect(panel.textContent).toContain('Never what you say or show, your name or your IP address.');
    expect(within(panel).getByRole('link', { name: 'Full terms of use' }).getAttribute('href')).toBe('#/terms');
    // Nothing else changed: still in the lobby, the box as it was, nothing saved.
    expect(screen.getByTestId('call-lobby')).toBeTruthy();
    expect(box().checked).toBe(true);
    expect(localStorage.getItem('gawk:call-diagnostics')).toBeNull();

    fireEvent.click(button);
    expect(lobby.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(lobby.queryByRole('dialog')).toBeNull();
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(lobby.queryByRole('dialog')).toBeNull();
  });

  it('Join saves the answer left ticked as on', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(localStorage.getItem('gawk:call-diagnostics')).toBe('on');
  });

  it('Join saves an untick as off, and the next lobby is prefilled with it', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    fireEvent.click(box());
    expect(box().checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(localStorage.getItem('gawk:call-diagnostics')).toBe('off');

    cleanup();
    const again = await open();
    act(() => again.cbs.onPeek(CALL));
    expect(box().checked).toBe(false);
    // Ticking it again is saved the same way.
    fireEvent.click(box());
    fireEvent.click(screen.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(localStorage.getItem('gawk:call-diagnostics')).toBe('on');
  });

  it('a room without cameras shows no box and saves nothing', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek({ ended: false, caps: ROOM_CAP_VOICE, count: 1, names: ['Aino'] }));
    await tick();
    expect(screen.queryByTestId('diagnostics-box')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /diagnostics/ })).toBeNull();
    expect(localStorage.getItem('gawk:call-diagnostics')).toBeNull();
  });
});

describe('everything else joins as before', () => {
  it('a room without cameras: the name prompt, then the join', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek({ ended: false, caps: ROOM_CAP_VOICE, count: 2, names: ['Aino', 'Kimmo'] }));
    await tick();
    expect(peek.stopped).toBe(true);
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    expect(rooms).toHaveLength(0);
    const prompt = within(screen.getByRole('dialog', { name: 'Your name' }));
    fireEvent.change(prompt.getByLabelText('Name'), { target: { value: 'Leena' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Join' }));
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.nickname).toBe('Leena');
  });

  it('a room without cameras and a remembered name: straight in', async () => {
    localStorage.setItem('gawk:nickname', 'Leena');
    const peek = await open();
    act(() => peek.cbs.onPeek({ ended: false, caps: 0, count: 0, names: [] }));
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.nickname).toBe('Leena');
  });

  it('no peek to be had (an older relay answers 404): exactly the old flow', async () => {
    const peek = await open();
    act(() => peek.cbs.onUnavailable());
    await tick();
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    expect(screen.queryByTestId('call-gate')).toBeNull();
    expect(rooms).toHaveLength(0);
    const prompt = within(screen.getByRole('dialog', { name: 'Your name' }));
    fireEvent.click(prompt.getByRole('button', { name: 'Join as a guest' }));
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.target).toEqual({ kind: 'join', code: 'K7M2QX' });
    expect(rooms[0].opts.nickname).toBe('');
  });

  it('a browser without WebTransport does not try to look', () => {
    delete (globalThis as { WebTransport?: unknown }).WebTransport;
    render(<RoomScreen code="K7M2QX" />);
    // Synchronously: the prompt is there on the first render.
    expect(screen.getByRole('dialog', { name: 'Your name' })).toBeTruthy();
    expect(peeks).toHaveLength(0);
  });

  it('a tab holding a grant for the room skips the look: the person who started the call, reloading', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    stashGrant('K7M2QX', { kind: 'creator', tokenHex: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' });
    render(<RoomScreen code="K7M2QX" />);
    await tick();
    expect(peeks).toHaveLength(0);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.grant).toEqual({ kind: 'creator', tokenHex: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' });
  });
});

describe('the peek ends or is lost', () => {
  it('a call that ends while the lobby is up says so, with the way back', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    act(() => peek.cbs.onEnded());
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    const over = within(screen.getByTestId('call-over'));
    expect(over.getByRole('heading', { name: 'This call has ended' })).toBeTruthy();
    expect(over.queryByRole('button', { name: 'Join call' })).toBeNull();
    fireEvent.click(over.getByRole('button', { name: 'Back to the start page' }));
    expect(window.location.hash).toBe('#/');
    expect(rooms).toHaveLength(0);
  });

  it('a peek lost after the lobby is up leaves the lobby, without the line; Join still joins', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    act(() => peek.cbs.onUnavailable());
    const lobby = within(screen.getByTestId('call-lobby'));
    expect(lobby.queryByTestId('people-line')).toBeNull();
    expect(rooms).toHaveLength(0);
    fireEvent.click(lobby.getByRole('button', { name: 'Join call' }));
    await tick();
    expect(rooms).toHaveLength(1);
  });

  it('a call that turns out not to be one after the lobby is up stays in the lobby', async () => {
    // The decision is taken once; a static room's cameras switched off under
    // a lobby is the room view's to show after Join.
    const peek = await open();
    act(() => peek.cbs.onPeek(CALL));
    act(() => peek.cbs.onPeek({ ...CALL, caps: 0 }));
    expect(screen.getByTestId('call-lobby')).toBeTruthy();
    expect(rooms).toHaveLength(0);
  });
});

describe('after leaving a call', () => {
  async function left() {
    const onRejoin = vi.fn<() => void>();
    render(<CallEnded code="K7M2QX" onRejoin={onRejoin} />);
    await tick();
    return { peek: peeks[peeks.length - 1], onRejoin };
  }

  it('says who is still there, live, and offers Rejoin and the start page', async () => {
    const { peek, onRejoin } = await left();
    const view = within(screen.getByTestId('call-left'));
    expect(view.getByRole('heading', { name: 'You left the call' })).toBeTruthy();
    // Before the peek answers: no line, and Rejoin is already there.
    expect(view.queryByTestId('people-line')).toBeNull();
    expect(view.getByRole('button', { name: 'Rejoin' })).toBeTruthy();
    act(() => peek.cbs.onPeek({ ...CALL, count: 5, names: ['Aino', 'Kimmo', 'Sami', 'Jussi', 'Leena'] }));
    expect(view.getByTestId('people-line').textContent).toContain('5 people are still there');
    act(() => peek.cbs.onPeek({ ...CALL, count: 1, names: ['Aino'] }));
    expect(view.getByTestId('people-line').textContent).toContain('1 person is still there');
    expect(view.getByRole('link', { name: 'Back to the start page' }).getAttribute('href')).toBe('#/');
    fireEvent.click(view.getByRole('button', { name: 'Rejoin' }));
    expect(onRejoin).toHaveBeenCalledTimes(1);
  });

  it('with nobody left says that; Rejoin still works while the call is open', async () => {
    const { peek } = await left();
    act(() => peek.cbs.onPeek({ ...CALL, count: 0, names: [] }));
    const view = within(screen.getByTestId('call-left'));
    expect(view.getByTestId('people-line').textContent).toContain('Nobody is in the call now.');
    expect(view.getByRole('button', { name: 'Rejoin' })).toBeTruthy();
  });

  it('when the call has ended says that, and Rejoin goes', async () => {
    const { peek } = await left();
    act(() => peek.cbs.onPeek(CALL));
    act(() => peek.cbs.onEnded());
    const view = within(screen.getByTestId('call-left'));
    expect(view.getByText('The call has ended.')).toBeTruthy();
    expect(view.queryByTestId('people-line')).toBeNull();
    expect(view.queryByRole('button', { name: 'Rejoin' })).toBeNull();
    expect(view.getByRole('link', { name: 'Back to the start page' })).toBeTruthy();
  });

  it('with no peek to be had stands without the line', async () => {
    const { peek } = await left();
    act(() => peek.cbs.onUnavailable());
    const view = within(screen.getByTestId('call-left'));
    expect(view.queryByTestId('people-line')).toBeNull();
    expect(view.queryByText('The call has ended.')).toBeNull();
    expect(view.getByRole('button', { name: 'Rejoin' })).toBeTruthy();
  });

  it('stops looking when the screen goes', async () => {
    const { peek } = await left();
    cleanup();
    expect(peek.stopped).toBe(true);
    await waitFor(() => expect(peeks).toHaveLength(1));
  });
});
