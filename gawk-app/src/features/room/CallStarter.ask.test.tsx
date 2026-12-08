// @vitest-environment jsdom
//
// R97 AJ5 (docs/100 §5.1, OD1, D15): the start card's "Ask before people
// join", from the route (App at #/call, the room session faked at its seam):
// absent unless the deployment offers it, unticked by default and remembered
// on the device, `ask` on the mint when ticked, and the invite card trusting
// the setting only once the relay confirms it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { useRoomStore } from '../../state/roomStore';
import { DEFAULT_SERVER_ID, useTransportStore } from '../../state/transportStore';
import { useCameraStore } from './camera/cameraStore';
import { useVoiceStore } from './voice/voiceStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_CAP_VOICE,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../../transport/wire';
import { cameraRoster } from './stage/callTestKit';

const { roomSessions } = h;
const TOKEN = new Uint8Array(16).map((_, i) => 0xa0 + i);
const sami = { id: 1, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'Sami', identity: '' };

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
  window.removeEventListener('hashchange', onHashChange);
  cleanup();
  vi.unstubAllGlobals();
  delete window.__GAWK_CONFIG__;
  delete (globalThis as { WebTransport?: unknown }).WebTransport;
});


import { ROOM_CAP_ASK, ROOM_EVENT_ASK_TO_JOIN, ROOM_ASK_FLAG_KEEPER, ROOM_ASK_FLAG_ON } from '../../transport/wire';

function askBox() {
  return within(screen.getByTestId('call-start')).queryByRole('checkbox', { name: /Ask before people join/ });
}

function offerAsk() {
  window.__GAWK_CONFIG__ = { requirePublishSecret: false, askToJoin: true };
}

async function openStart() {
  localStorage.setItem('gawk:nickname', 'Sami');
  window.history.replaceState(null, '', '/#/call');
  render(<App />);
  await flush();
}

describe('the start card’s box (AJ5)', () => {
  it('is absent without askToJoin in config.js, and the mint never asks', async () => {
    await openStart();
    expect(askBox()).toBeNull();
    expect(screen.queryByText('Ask before people join')).toBeNull();
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call' });
  });

  it('is unticked by default, with its line, and unticked it mints an open call', async () => {
    offerAsk();
    await openStart();
    const box = askBox() as HTMLInputElement;
    expect(box).toBeTruthy();
    expect(box.checked).toBe(false);
    expect(
      screen.getByText('Someone already in the call lets each new person in. Without it, anyone with the link walks straight in.'),
    ).toBeTruthy();
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call' });
    expect(localStorage.getItem('gawk:call-ask')).toBe('off');
  });

  it('ticked, the mint carries ask, and the answer is remembered on the device', async () => {
    offerAsk();
    await openStart();
    fireEvent.click(askBox()!);
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call', ask: true });
    expect(localStorage.getItem('gawk:call-ask')).toBe('on');
    cleanup();
    roomSessions.length = 0;
    await openStart();
    expect((askBox() as HTMLInputElement).checked).toBe(true);
  });

  it('a remembered tick does nothing where the deployment no longer offers it', async () => {
    localStorage.setItem('gawk:call-ask', 'on');
    await openStart();
    expect(askBox()).toBeNull();
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'call' });
  });
});

describe('the invite card trusts the setting only once the relay confirms it (D15)', () => {
  async function askedCall() {
    offerAsk();
    await openStart();
    fireEvent.click(askBox()!);
    pressStart();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    return roomSessions[0];
  }
  const inviteAsk = () => within(screen.getByTestId('invite-card')).queryByTestId('invite-ask');

  it('a first RoomState without RoomCapAsk (an older relay) says the call is open', async () => {
    const room = await askedCall();
    await answered(room);
    expect(inviteAsk()?.textContent).toBe("This server doesn't support Ask to join. Anyone with the link can join.");
  });

  it('RoomCapAsk with AskToJoin off says the call is open', async () => {
    const room = await askedCall();
    await answered(room, minted({ caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE | ROOM_CAP_ASK }));
    act(() => room.cbs.onEvent({ seq: 1, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_KEEPER }));
    expect(inviteAsk()?.textContent).toBe("This server doesn't support Ask to join. Anyone with the link can join.");
  });

  it('with both, the card says people ask to join', async () => {
    const room = await askedCall();
    await answered(room, minted({ caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE | ROOM_CAP_ASK }));
    // Not yet confirmed: no line either way, today's sentence stands.
    expect(inviteAsk()).toBeNull();
    act(() =>
      room.cbs.onEvent({ seq: 1, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER }),
    );
    expect(inviteAsk()?.textContent).toBe('People with the link ask to join. Anyone in the call can let them in.');
    expect(screen.queryByText(/doesn't support Ask to join/)).toBeNull();
  });

  // Review of #965 round 1: D15 is the answer at mint. The creator turning
  // it off later is the setting, not an older relay.
  it('turned off by its creator after the relay confirmed it, the card does not blame the server', async () => {
    const room = await askedCall();
    await answered(room, minted({ caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE | ROOM_CAP_ASK }));
    act(() =>
      room.cbs.onEvent({ seq: 1, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER }),
    );
    act(() => room.cbs.onEvent({ seq: 2, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_KEEPER }));
    expect(screen.queryByText(/doesn't support Ask to join/)).toBeNull();
  });

  it('an open call that never asked shows today’s card', async () => {
    const room = await startCall();
    await answered(room);
    expect(inviteAsk()).toBeNull();
    expect(within(screen.getByTestId('invite-card')).getByText(/Anyone with the link can join\. The call stays open/)).toBeTruthy();
  });
});
