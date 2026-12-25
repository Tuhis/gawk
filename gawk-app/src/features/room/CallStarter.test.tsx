// @vitest-environment jsdom
//
// Starting a call (R91 CL4, docs/95 D2, D4, D5, §5.4), from the route: App
// at #/call, the room session faked at its seam. What is pinned here: the
// mint target, the publish-secret gate where the server needs one, the URL
// swap without a remount, the creator grant, the invite card and the
// refusals.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLobbyIntent, takeLobbyCamera, takeLobbyMic } from './lobby/lobbyIntent';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => {
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onEnded: (r: number | null) => void;
    onError: (e: unknown) => void;
    onCameraViewTicket?: (ttl: number, ticket: Uint8Array) => void;
  }
  const start = { fail: null as null | (() => Error) };
  class FakeRoomSession {
    opts: { target: unknown; nickname: string; grant: unknown };
    cbs: RoomCbs;
    stopped = false;
    sent: string[] = [];
    constructor(opts: FakeRoomSession['opts'], cbs: RoomCbs) {
      this.opts = opts;
      this.cbs = cbs;
      roomSessions.push(this);
    }
    async start() {
      if (start.fail) throw start.fail();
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
  return { roomSessions, FakeRoomSession, start };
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

import App from '../../App';
import { RoomScreen } from './RoomScreen';
import { RoomConnectError, type RoomFailureKind } from '../../transport/room-session';
import { useRoomStore } from '../../state/roomStore';
import { DEFAULT_SERVER_ID, useTransportStore } from '../../state/transportStore';
import { useCameraStore } from './camera/cameraStore';
import { useVoiceStore } from './voice/voiceStore';
import { buildRoomLink } from '../../lib/shareLink';
import { QR_QUIET_MODULES, encodeQr, qrPath } from '../../lib/qr';
import { NARROW_QUERY } from '../../lib/useMediaMatch';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../../transport/wire';
import { cameraRoster } from './stage/callTestKit';
import { noteLocalRelay, resetSwitchForTest, setSwitchDepsForTest } from '../pop/switch';

const { roomSessions } = h;
const TOKEN = new Uint8Array(16).map((_, i) => 0xa0 + i);
const TOKEN_HEX = 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf';
const sami = { id: 1, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'Sami', identity: '' };
const aino = { id: 2, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'Aino', identity: '' };

// What the relay answers a call mint with: a dynamic room with cameras and
// voice, this session its creator and only participant.
function minted(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK,
    caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE,
    seq: 1,
    yourId: 1,
    code: '5UP4XW',
    displayName: '',
    creatorToken: TOKEN,
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [],
    participants: [sami],
    ...over,
  };
}

const flush = () => act(async () => {});

// R93 (docs/97 OD3): #/call opens on the start card; Start call goes on.
function pressStart() {
  fireEvent.click(within(screen.getByTestId('call-start')).getByRole('button', { name: 'Start call' }));
}

async function startCall(hash = '#/call') {
  localStorage.setItem('gawk:nickname', 'Sami');
  window.history.replaceState(null, '', `/${hash}`);
  render(<App />);
  pressStart();
  await waitFor(() => expect(roomSessions).toHaveLength(1));
  return roomSessions[0];
}

async function answered(room: (typeof roomSessions)[number], state = minted()) {
  act(() => room.cbs.onState(state));
  act(() => room.cbs.onEvent(cameraRoster([], [])));
  await act(async () => room.cbs.onCameraViewTicket!(60_000, new Uint8Array([1])));
  await flush();
}

let hashChanges: number;
const onHashChange = () => {
  hashChanges++;
};

beforeEach(() => {
  (globalThis as { WebTransport?: unknown }).WebTransport = class {};
  roomSessions.length = 0;
  h.start.fail = null;
  localStorage.clear();
  sessionStorage.clear();
  window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  const t = useTransportStore.getState();
  t.reloadFromStorage();
  t.selectServer(DEFAULT_SERVER_ID);
  t.setSessionOverride(null);
  t.setPublishSecret('');
  useRoomStore.getState().reset();
  useVoiceStore.getState().reset();
  useCameraStore.getState().reset();
  window.history.replaceState(null, '', '/');
  hashChanges = 0;
  window.addEventListener('hashchange', onHashChange);
});
afterEach(() => {
  clearLobbyIntent();
  window.removeEventListener('hashchange', onHashChange);
  cleanup();
  vi.unstubAllGlobals();
  delete window.__GAWK_CONFIG__;
  delete (globalThis as { WebTransport?: unknown }).WebTransport;
});

describe('#/call mints a call (D2, D5)', () => {
  it('mounts the room view with a call target and the nickname, with no broadcast behind it', async () => {
    const room = await startCall();
    expect(room.opts.target).toEqual({ kind: 'call' });
    expect(room.opts.nickname).toBe('Sami');
    expect(room.opts.grant).toBeNull();
    expect(screen.getByText('Starting the call…')).toBeTruthy();
    // Nothing of a room is offered before it exists.
    expect(screen.queryByTestId('room-header')).toBeNull();
  });

  it('asks for the name on the start card, and mints only once Start call is pressed', async () => {
    window.history.replaceState(null, '', '/#/call');
    render(<App />);
    const card = within(screen.getByTestId('call-start'));
    expect(card.getByRole('heading', { name: 'Start a call' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(roomSessions).toHaveLength(0);
    fireEvent.change(card.getByRole('textbox', { name: 'What should we call you?' }), { target: { value: 'Sami' } });
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call' });
    expect(roomSessions[0].opts.nickname).toBe('Sami');
    // Remembered, as the lobby remembers it, and not asked again in the room.
    expect(localStorage.getItem('gawk:nickname')).toBe('Sami');
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
  });

  it('after the first state the address is the room’s, by replaceState: one session, never stopped, no hashchange', async () => {
    const room = await startCall();
    await answered(room);
    expect(window.location.hash).toBe('#/room/5UP4XW');
    expect(hashChanges).toBe(0);
    expect(roomSessions).toHaveLength(1);
    expect(room.stopped).toBe(false);
    // The room view is the one that minted: joined, with the room's chrome.
    expect(screen.getByTestId('room-header').textContent).toContain('5UP4XW');
    expect(useRoomStore.getState().status).toBe('joined');

    // Later states (a resync) change nothing about the address or the session.
    act(() => room.cbs.onState(minted({ seq: 2 })));
    await flush();
    expect(window.location.hash).toBe('#/room/5UP4XW');
    expect(roomSessions).toHaveLength(1);
    expect(room.stopped).toBe(false);
  });

  it('stashes the creator token as the room’s grant, so a reload of the tab is still the creator', async () => {
    const room = await startCall();
    expect(sessionStorage.getItem('gawk:room-grant:5up4xw')).toBeNull();
    await answered(room);
    expect(JSON.parse(sessionStorage.getItem('gawk:room-grant:5up4xw') ?? 'null')).toEqual({
      kind: 'creator',
      tokenHex: TOKEN_HEX,
    });
    expect(screen.getByText('Creator')).toBeTruthy();

    // The reload: the address is now a room link, and the room screen dials
    // it with the stashed token.
    cleanup();
    roomSessions.length = 0;
    render(<App />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: '5UP4XW' });
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'creator', tokenHex: TOKEN_HEX });
  });

  it('keeps a link-named server in the swapped address', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    window.history.replaceState(null, '', '/#/call?relay=https://relay.example.com:4433');
    render(<App />);
    expect(useTransportStore.getState().serverUrl).toBe('https://relay.example.com:4433');
    pressStart();
    // A server this browser holds no secret for is asked about, as the
    // broadcaster asks; it has none, so the field is left empty.
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Publish secret' })).getByRole('button', { name: 'Start a call' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    expect(room.opts.target).toEqual({ kind: 'call' });
    await answered(room);
    expect(window.location.hash).toBe('#/room/5UP4XW?relay=https%3A%2F%2Frelay.example.com%3A4433');
    expect(roomSessions).toHaveLength(1);
    expect(room.stopped).toBe(false);
  });

  // R91 CL9 (docs/95 §5.10): the person who started the call gets the
  // after-call screen too. Rejoin joins the room by its code with the
  // creator grant this tab kept, so they are still the creator; the start
  // page is a real navigation away.
  it('Leave shows the after-call screen; Rejoin is the creator again, and Back goes to the start page', async () => {
    const room = await startCall();
    await answered(room);
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(room.stopped).toBe(true));
    expect(hashChanges).toBe(0);
    expect(window.location.hash).toBe('#/room/5UP4XW');
    const left = within(screen.getByTestId('call-left'));
    expect(left.getByRole('heading', { name: 'You left the call' })).toBeTruthy();
    expect(left.getByRole('link', { name: 'Back to the start page' }).getAttribute('href')).toBe('#/');

    fireEvent.click(left.getByRole('button', { name: 'Rejoin' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(screen.queryByTestId('call-lobby')).toBeNull();
    expect(roomSessions[1].opts.target).toEqual({ kind: 'join', code: '5UP4XW' });
    expect(roomSessions[1].opts.grant).toEqual({ kind: 'creator', tokenHex: TOKEN_HEX });
  });

  // Found in CL4, fixed in CL7: the room's creator was offered no "start
  // streaming" of any kind (a rule for a native app's "Open room view" tab),
  // so the person who started a call could not share a screen in it.
  it('the person who started the call has Share screen in the call bar, and Leave last', async () => {
    const room = await startCall();
    await answered(room);
    const bar = within(screen.getByTestId('call-bar'));
    expect(bar.getByRole('button', { name: 'Share screen' })).toBeTruthy();
    const names = bar.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
    expect(names[names.length - 1]).toBe('Leave');
  });
});

// R93 (docs/97 OD3, D2): the start card, before anything is minted.
describe('the start card (R93)', () => {
  const open = () => {
    window.history.replaceState(null, '', '/#/call');
    render(<App />);
    return within(screen.getByTestId('call-start'));
  };
  const box = (card: ReturnType<typeof open>) =>
    card.getByRole('checkbox', { name: /Send anonymous diagnostics/ }) as HTMLInputElement;

  it('says what starting does, with the name, the box ticked, Start call and the notices', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    const card = open();
    expect(card.getByRole('heading', { name: 'Start a call' })).toBeTruthy();
    expect(card.getByText('You get a link to share.')).toBeTruthy();
    expect((card.getByRole('textbox', { name: 'What should we call you?' }) as HTMLInputElement).value).toBe('Sami');
    expect(card.getByRole('textbox', { name: 'What should we call you?' }).getAttribute('placeholder')).toBe('Guest');
    expect(box(card).checked).toBe(true);
    fireEvent.click(card.getByRole('button', { name: 'What is sent' }));
    expect(card.getByRole('link', { name: 'Full terms of use' }).getAttribute('href')).toBe('#/terms');
    expect(card.getByRole('link', { name: 'Terms of use' }).getAttribute('href')).toBe('#/terms');
    await new Promise((r) => setTimeout(r, 20));
    expect(roomSessions).toHaveLength(0);
  });

  it('Start call saves the answer, ticked or not, and the next card is prefilled with it', async () => {
    let card = open();
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(localStorage.getItem('gawk:call-diagnostics')).toBe('on');

    cleanup();
    roomSessions.length = 0;
    useRoomStore.getState().reset();
    card = open();
    expect(box(card).checked).toBe(true);
    fireEvent.click(box(card));
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(localStorage.getItem('gawk:call-diagnostics')).toBe('off');

    cleanup();
    roomSessions.length = 0;
    card = open();
    expect(box(card).checked).toBe(false);
  });

  it('with the field empty starts as a guest, and the room view does not ask for a name', async () => {
    const card = open();
    expect((card.getByRole('textbox', { name: 'What should we call you?' }) as HTMLInputElement).value).toBe('');
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('');
    expect(localStorage.getItem('gawk:nickname')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
  });
});

describe('the start card’s microphone and camera (R98, docs/101)', () => {
  it('turned on there, they are let go at Start call and left to the call', async () => {
    for (const name of ['AudioEncoder', 'AudioWorkletNode', 'AudioData', 'VideoEncoder', 'VideoDecoder']) {
      vi.stubGlobal(name, class {});
    }
    const stopped: string[] = [];
    const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => {
      const kind = c.audio ? 'audio' : 'video';
      const track = { kind, stop: () => stopped.push(kind), getSettings: () => ({}), addEventListener() {} };
      return { getTracks: () => [track], getAudioTracks: () => (c.audio ? [track] : []), getVideoTracks: () => (c.audio ? [] : [track]) };
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: async () => [] },
    });
    window.history.replaceState(null, '', '/#/call');
    render(<App />);
    const card = within(screen.getByTestId('call-start'));
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(card.getByRole('button', { name: 'Turn microphone on' })));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    pressStart();
    expect(stopped).toEqual(['audio']);
    expect(localStorage.getItem('gawk:call-mic')).toBe('on');
    expect(localStorage.getItem('gawk:camera-on')).toBe('0');
    expect(takeLobbyMic('AB2CD3')).toBe(true);
    expect(takeLobbyCamera('AB2CD3')).toBe(false);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
  });
});

describe('the publish secret (D3 b)', () => {
  it('where the server requires one, the broadcaster’s modal precedes the mint', async () => {
    window.__GAWK_CONFIG__ = { requirePublishSecret: true };
    localStorage.setItem('gawk:nickname', 'Sami');
    window.history.replaceState(null, '', '/#/call');
    render(<App />);
    // The start card first: nothing is asked of the server before it.
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
    pressStart();
    const modal = screen.getByRole('dialog', { name: 'Publish secret' });
    expect(modal.textContent).toContain('This server requires a secret to start a call.');
    await new Promise((r) => setTimeout(r, 20));
    expect(roomSessions).toHaveLength(0);

    fireEvent.change(modal.querySelector('input')!, { target: { value: ' s3cret ' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Start a call' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call', publishSecret: 's3cret' });
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
    // The per-server stored secret, as the broadcaster keeps it.
    expect(useTransportStore.getState().publishSecret).toBe('s3cret');
  });

  it('the modal opens with the stored secret, and Cancel goes back to the start page without minting', async () => {
    window.__GAWK_CONFIG__ = { requirePublishSecret: true };
    useTransportStore.getState().setPublishSecret('kept');
    localStorage.setItem('gawk:nickname', 'Sami');
    window.history.replaceState(null, '', '/#/call');
    render(<App />);
    pressStart();
    const modal = screen.getByRole('dialog', { name: 'Publish secret' });
    expect((modal.querySelector('input') as HTMLInputElement).value).toBe('kept');
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect(roomSessions).toHaveLength(0);
    // The start card's word is for the call it would have started: gone with
    // it, so no other room acts on it (review of #990).
    await waitFor(() => expect(takeLobbyMic('AB2CD3')).toBeNull());
    expect(takeLobbyCamera('AB2CD3')).toBeNull();
  });

  it('where the server requires none, there is no modal', async () => {
    const room = await startCall();
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
    expect(room.opts.target).toEqual({ kind: 'call' });
  });

  it('a saved server’s stored secret rides the mint without asking', async () => {
    const t = useTransportStore.getState();
    const id = t.addServer({ label: 'mine', url: 'https://mine.example:4433', publishSecret: 'stored', certHashes: [] });
    t.selectServer(id!);
    const room = await startCall();
    expect(screen.queryByRole('dialog', { name: 'Publish secret' })).toBeNull();
    expect(room.opts.target).toEqual({ kind: 'call', publishSecret: 'stored' });
  });
});

describe('the invite card (§5.4)', () => {
  afterEach(() => {
    delete (navigator as { clipboard?: unknown }).clipboard;
    delete (navigator as { share?: unknown }).share;
  });

  it('alone in the call: the room link, Copy link copying it, the sentence, and the same link as a QR code', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const room = await startCall();
    await answered(room);
    const card = screen.getByTestId('invite-card');
    expect(within(card).getByRole('heading', { name: 'Invite people' })).toBeTruthy();
    const link = buildRoomLink('5UP4XW');
    expect(link).toMatch(/#\/room\/5UP4XW$/);
    expect(within(card).getByTestId('invite-link').textContent).toBe(link);
    expect(card.textContent).toContain('Anyone with the link can join. The call stays open while someone is in it.');
    // CL12: the QR code, with the canvas's two lines beside it.
    const qr = within(card).getByRole('img', { name: 'QR code for the call link' });
    expect(within(card).getByText('Or scan with a phone')).toBeTruthy();
    expect(card.textContent).toContain('It opens in the phone’s browser. The code also works on the start page.');
    // It stands in for the empty-room card.
    expect(screen.queryByText('Nobody is streaming yet')).toBeNull();

    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Copy link' })));
    expect(writeText).toHaveBeenCalledWith(link);
    // The code holds exactly what Copy link copied.
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(qr.querySelector('path')!.getAttribute('d')).toBe(qrPath(encodeQr(copied)!, QR_QUIET_MODULES));
    // The room's own toast for a copied link.
    expect(screen.getByText('Room link copied')).toBeTruthy();
    // No share sheet in this browser: no Share link.
    expect(within(card).queryByRole('button', { name: 'Share link' })).toBeNull();
  });

  it('on a relay that is not the default, the QR code holds the link with its ?relay=', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const t = useTransportStore.getState();
    t.selectServer(t.addServer({ label: 'mine', url: 'https://mine.example:4433', publishSecret: 'stored', certHashes: [] })!);
    const room = await startCall();
    await answered(room);
    const card = screen.getByTestId('invite-card');
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Copy link' })));
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(copied).toContain('?relay=https%3A%2F%2Fmine.example%3A4433');
    const qr = within(card).getByRole('img', { name: 'QR code for the call link' });
    expect(qr.querySelector('path')!.getAttribute('d')).toBe(qrPath(encodeQr(copied)!, QR_QUIET_MODULES));
  });

  it('on a phone the card has no QR code: the phone already holds the link', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      const room = await startCall();
      await answered(room);
      const card = screen.getByTestId('invite-card');
      expect(within(card).getByTestId('invite-link').textContent).toBe(buildRoomLink('5UP4XW'));
      expect(within(card).queryByRole('img')).toBeNull();
      expect(within(card).queryByText('Or scan with a phone')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers Share link where the browser has a share sheet', async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    const room = await startCall();
    await answered(room);
    fireEvent.click(within(screen.getByTestId('invite-card')).getByRole('button', { name: 'Share link' }));
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: buildRoomLink('5UP4XW') }));
  });

  it('goes when a second person is in the room, and comes back when they leave', async () => {
    const room = await startCall();
    await answered(room);
    expect(screen.getByTestId('invite-card')).toBeTruthy();
    act(() => room.cbs.onEvent({ seq: 2, kind: ROOM_EVENT_PARTICIPANT_JOINED, participant: aino }));
    expect(screen.queryByTestId('invite-card')).toBeNull();
    act(() => room.cbs.onEvent({ seq: 3, kind: ROOM_EVENT_PARTICIPANT_LEFT, participant: { id: 2 } }));
    expect(screen.getByTestId('invite-card')).toBeTruthy();
  });

  it('a call joined by its link, alone, shows it too; with someone there it does not', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<RoomScreen code="5UP4XW" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    await answered(roomSessions[0], minted({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK, creatorToken: new Uint8Array(0) }));
    expect(screen.getByTestId('invite-card')).toBeTruthy();
    cleanup();
    roomSessions.length = 0;
    render(<RoomScreen code="5UP4XW" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    await answered(roomSessions[0], minted({ participants: [sami, aino] }));
    expect(screen.queryByTestId('invite-card')).toBeNull();
  });

  it('a room without cameras keeps its empty-room card, alone or not', async () => {
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<RoomScreen code="5UP4XW" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(minted({ caps: ROOM_CAP_VOICE })));
    await flush();
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
    expect(screen.queryByTestId('invite-card')).toBeNull();
    expect(screen.queryByText('Invite people')).toBeNull();
  });
});

describe('a call that does not start (D4)', () => {
  const refusedWith = async (kind: RoomFailureKind, hash = '#/call') => {
    h.start.fail = () => new RoomConnectError(kind, 'x');
    await startCall(hash);
    await waitFor(() => expect(useRoomStore.getState().status).toBe('error'));
  };

  // What a browser gives the app today for the relay's 404 and 429 alike:
  // the CONNECT is refused before the upgrade and the status is hidden.
  it('a refused mint says both things it can be, and stays on #/call', async () => {
    await refusedWith('refused');
    expect(
      screen.getByText('Couldn’t start a call on this server. It may not offer calls, or it has as many open as it allows.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Room not found or refused/)).toBeNull();
    expect(window.location.hash).toBe('#/call');
    expect(sessionStorage.length).toBe(0);
    expect(screen.queryByTestId('room-header')).toBeNull();
    // The way out is the start page.
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(window.location.hash).toBe('#/');
  });

  it('a 404 the app can read renders its line', async () => {
    await refusedWith('notFound');
    expect(screen.getByText('This server doesn’t offer calls.')).toBeTruthy();
  });

  it('a 429 the app can read renders its line', async () => {
    await refusedWith('full');
    expect(screen.getByText('This server has as many calls open as it allows. Try again in a moment.')).toBeTruthy();
  });

  it('with a secret sent, a refusal names the secret as well', async () => {
    const t = useTransportStore.getState();
    t.selectServer(t.addServer({ label: 'mine', url: 'https://mine.example:4433', publishSecret: 'stored', certHashes: [] })!);
    await refusedWith('refused');
    expect(screen.getByText(/It may not offer calls, or it has as many open as it allows\. The secret may also be wrong\./)).toBeTruthy();
  });

  it('a server that never answers keeps the room’s own card', async () => {
    await refusedWith('unreachable');
    expect(screen.getByText('Couldn’t reach the server')).toBeTruthy();
  });

  it('a room link that is refused keeps the room’s words', async () => {
    h.start.fail = () => new RoomConnectError('refused', 'x');
    localStorage.setItem('gawk:nickname', 'Sami');
    render(<RoomScreen code="5UP4XW" />);
    await waitFor(() => expect(useRoomStore.getState().status).toBe('error'));
    expect(screen.getByText('Room not found or refused')).toBeTruthy();
    expect(screen.queryByText(/start a call/i)).toBeNull();
  });
});

// R74 (docs/76 item 43, §8 "a party machine is not part of the fleet"): a
// followed LocalRelayOffer moves the tab to a party PoP, and the room view
// re-dials there. The re-dial must not carry the home server's publish
// secret: a PoP is run by the party's host, and home's -publish-secret is a
// fleet-wide credential.
describe('a call that follows a party PoP (docs/76 item 43)', () => {
  const POP = 'https://192.168.1.20:4433';
  const POP_HASH = 'ab'.repeat(32);

  async function startThenFollowPop() {
    useTransportStore.getState().setPublishSecret('home-secret');
    const room = await startCall();
    expect(room.opts.target).toEqual({ kind: 'call', publishSecret: 'home-secret' });
    await answered(room);
    act(() => useTransportStore.getState().setOfferOverride(POP, [POP_HASH], 'pop-uid-1', 'Assembly 2026'));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(room.stopped).toBe(true);
    const redial = roomSessions[1];
    expect((redial.opts as unknown as { serverUrl: string }).serverUrl).toBe(POP);
    return redial;
  }

  afterEach(() => useTransportStore.getState().clearOfferOverride());

  it('never sends the home publish secret to the PoP', async () => {
    const redial = await startThenFollowPop();
    expect(JSON.stringify(redial.opts)).not.toContain('home-secret');
  });

  it('rejoins the call it minted, as its creator, rather than minting a second one there', async () => {
    const redial = await startThenFollowPop();
    expect(redial.opts.target).toEqual({ kind: 'join', code: '5UP4XW' });
    expect(redial.opts.grant).toEqual({ kind: 'creator', tokenHex: TOKEN_HEX });
    // A later state without the token, then the way home: still the creator.
    act(() => redial.cbs.onState(minted({ seq: 2, creatorToken: new Uint8Array() })));
    act(() => useTransportStore.getState().clearOfferOverride());
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    expect(roomSessions[2].opts.target).toEqual({ kind: 'join', code: '5UP4XW' });
    expect(roomSessions[2].opts.grant).toEqual({ kind: 'creator', tokenHex: TOKEN_HEX });
  });

  it('a server change before the call exists dials without the first server’s secret', async () => {
    useTransportStore.getState().setPublishSecret('home-secret');
    await startCall();
    act(() => useTransportStore.getState().setOfferOverride(POP, [POP_HASH], 'pop-uid-1', 'Assembly 2026'));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.target).toEqual({ kind: 'call' });
  });

  it('acts on an offer only once the call exists', async () => {
    const probe = vi.fn(async () => ({ state: 'ok' as const, rttMs: 1, identity: null }));
    setSwitchDepsForTest({ probe, queryPermission: async () => 'granted' });
    try {
      const room = await startCall();
      noteLocalRelay(
        { kind: 'offer', offer: { handle: 'pop-uid-1', name: 'Assembly 2026', validity: 3600, candidates: [{ url: POP, hashes: [] }] } },
        'room',
      );
      await flush();
      expect(probe).not.toHaveBeenCalled();
      expect(roomSessions).toHaveLength(1);
      await answered(room);
      await waitFor(() => expect(roomSessions).toHaveLength(2));
      expect(roomSessions[1].opts.target).toEqual({ kind: 'join', code: '5UP4XW' });
    } finally {
      resetSwitchForTest();
    }
  });
});
