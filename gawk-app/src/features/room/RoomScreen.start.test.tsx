// @vitest-environment jsdom
//
// "Start streaming here" (docs/44 §4.8, revision 2026-12-30): the start is a
// dialog over the room, the room session goes on through it, and a room that
// wants a secret gets it checked before anything is captured or published.
// The room session, the picker, the broadcast and the relay's answer to the
// secret are faked at their seams.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const h = vi.hoisted(() => {
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onEnded: (r: number | null) => void;
    onError: (e: unknown) => void;
    onSecretAccepted: (secret: string) => void;
  }
  class FakeRoomSession {
    opts: { grant: unknown };
    cbs: RoomCbs;
    stopped = false;
    attached: string[][] = [];
    detached: string[] = [];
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
    attach(...a: string[]) {
      this.attached.push(a);
    }
    detach(id: string) {
      this.detached.push(id);
    }
    setNickname() {}
    sendCameraWatch() {
      return true;
    }
    sendVoiceJoin() {
      return true;
    }
    presentSecret(secret: string) {
      if (state.oldRelay) return Promise.resolve('dial');
      return new Promise((answer) => presented.push({ secret, answer }));
    }
  }
  const rooms: FakeRoomSession[] = [];
  interface ShareCbs {
    onSourceStream: (s: unknown) => void;
    onBroadcastId: (id: string) => void;
    onResumeToken: (t: string) => void;
    onResumed: () => void;
    onStats: (s: unknown) => void;
    onEnded: () => void;
  }
  class FakeBroadcast {
    stops: unknown[] = [];
    cbs: ShareCbs;
    constructor(cbs: ShareCbs) {
      this.cbs = cbs;
    }
    async start() {
      if (state.startError) throw state.startError;
    }
    async stop(o?: unknown) {
      this.stops.push(o ?? {});
    }
    setLadder() {}
    setEncoderSettings() {}
    setDelivery() {}
  }
  const broadcasts: FakeBroadcast[] = [];
  const presented: { secret: string; answer: (a: unknown) => void }[] = [];
  const checks: { secret: string; signal: AbortSignal; answer: (a: 'ok' | 'refused' | 'unreachable') => void }[] = [];
  const state = { pickers: 0, pick: (() => {}) as (grant: unknown) => void, startError: null as unknown, support: 'desktop', oldRelay: false, lateClick: false };
  return { rooms, FakeRoomSession, broadcasts, FakeBroadcast, presented, checks, state };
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
vi.mock('../../transport/room-attach-check', () => ({
  checkAttachSecret: (o: { secret: string }, signal: AbortSignal) =>
    new Promise((answer) => h.checks.push({ secret: o.secret, signal, answer })),
}));
vi.mock('../broadcaster/workerBroadcastSession', () => ({
  createBroadcastSession: async (_c: unknown, _u: unknown, _o: unknown, cbs: ConstructorParameters<typeof h.FakeBroadcast>[0]) => {
    const b = new h.FakeBroadcast(cbs);
    h.broadcasts.push(b);
    return b;
  },
}));
vi.mock('../../media/capture', async (importActual) => ({
  ...(await importActual<typeof import('../../media/capture')>()),
  acquireDisplayStream: () => {
    h.state.pickers++;
    return new Promise((pick) => (h.state.pick = pick));
  },
}));
vi.mock('../broadcaster/phoneCapture', async (importActual) => ({
  ...(await importActual<typeof import('../broadcaster/phoneCapture')>()),
  screenShareSupport: () => h.state.support,
  // Whether the click that sent the secret still opens the picker.
  pickerOpensAfterAnAnswer: () => h.state.lateClick,
}));

import { RoomScreen } from './RoomScreen';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { INITIAL_POP_STATE, usePopStore } from '../pop/popStore';
import { BroadcastStartError } from '../../transport/broadcaster';
import { acceptCurrentTerms } from '../terms/acceptance';
import {
  ROOM_CAP_CAMERA,
  ROOM_COMMAND_ATTACH,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_REJECT_LIMIT,
  ROOM_REJECT_NOT_FOUND,
  ROOM_STATE_FLAG_ATTACH_OK,
  type RoomState,
} from '../../transport/wire';

const { rooms, broadcasts, presented, checks } = h;
const SCREEN = { id: 'screen', getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] };
const flush = () => act(async () => {});

function roomState(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: ROOM_STATE_FLAG_ATTACH_OK,
    caps: 0,
    seq: 3,
    yourId: 7,
    code: 'devroom',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3]),
    attachments: [],
    participants: [{ id: 7, kind: 0, flags: 0, nickname: 'tuhis', identity: '' }],
    ...over,
  };
}
const GATED = { flags: 0 };

async function join(over: Partial<RoomState> = {}) {
  localStorage.setItem('gawk:nickname', 'tuhis');
  render(<RoomScreen code="devroom" />);
  await waitFor(() => expect(rooms).toHaveLength(1));
  act(() => rooms[0].cbs.onState(roomState(over)));
  return rooms[0];
}
const clickStartHere = () => fireEvent.click(screen.getByRole('button', { name: 'Start streaming here' }));
const startDialog = () => screen.getByTestId('start-stream-dialog');
const secretDialog = () => screen.queryByRole('dialog', { name: 'This room needs a secret' });
const clickChoose = () => fireEvent.click(within(startDialog()).getByRole('button', { name: 'Choose what to share' }));
async function typeSecret(secret: string) {
  fireEvent.change(screen.getByLabelText('Room secret'), { target: { value: secret } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  // An older relay's answer to the command, before the check.
  if (h.state.oldRelay) await flush();
}
const answer = (a: 'ok' | 'refused' | 'unreachable') => act(async () => checks[checks.length - 1].answer(a));
const saidWhy = () => within(secretDialog()!).queryByRole('alert')?.textContent;
// In the room as before, nothing captured and nothing published.
function expectNothingStarted() {
  expect(h.state.pickers).toBe(0);
  expect(broadcasts).toHaveLength(0);
  expect(screen.queryByTestId('start-stream-dialog')).toBeNull();
  expect(secretDialog()).toBeNull();
  expect(window.location.hash).toBe('');
}
async function goLive() {
  await flush();
  const b = broadcasts[broadcasts.length - 1];
  act(() => {
    b.cbs.onSourceStream(SCREEN);
    b.cbs.onBroadcastId('SCRN01');
    b.cbs.onResumeToken('beef');
  });
  await flush();
  return b;
}

beforeEach(() => {
  rooms.length = 0;
  broadcasts.length = 0;
  checks.length = 0;
  presented.length = 0;
  h.state.pickers = 0;
  h.state.startError = null;
  h.state.support = 'desktop';
  h.state.oldRelay = false;
  h.state.lateClick = false;
  localStorage.clear();
  sessionStorage.clear();
  acceptCurrentTerms();
  window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  window.location.hash = '';
  useTransportStore.getState().setPublishSecret('');
  useRoomStore.getState().reset();
  usePopStore.setState({ ...INITIAL_POP_STATE });
});
afterEach(() => {
  cleanup();
  delete window.__GAWK_CONFIG__;
});

describe('Start streaming here opens over the room', () => {
  it('the click opens the picker, with nothing in between and the room session untouched', async () => {
    const room = await join();
    clickStartHere();
    expect(h.state.pickers).toBe(1);
    expect(screen.queryByTestId('start-stream-dialog')).toBeNull();
    // The browser asks first; then the stream connects.
    expect(screen.getByRole('dialog', { name: 'Choose what to share' })).toBeTruthy();
    expect(screen.queryByText('Starting…')).toBeNull();
    await act(async () => h.state.pick({ stream: SCREEN }));
    expect(screen.queryByRole('dialog', { name: 'Choose what to share' })).toBeNull();
    expect(screen.getByText('Starting…')).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(sessionStorage.getItem('gawk:room-return')).toBeNull();
    await goLive();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'tuhis']]);
    expect(screen.queryByText('Starting…')).toBeNull();
    expect(rooms).toHaveLength(1);
    expect(room.stopped).toBe(false);
  });

  it('Cancel while the stream connects gives the room back, with nothing running', async () => {
    const room = await join();
    clickStartHere();
    await flush();
    await act(async () => h.state.pick({ stream: SCREEN }));
    const wait = within(screen.getByRole('dialog', { name: 'Starting…' }));
    fireEvent.click(wait.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Starting…')).toBeNull();
    expect(broadcasts[0].stops).toEqual([{ end: true }]);
    act(() => broadcasts[0].cbs.onBroadcastId('SCRN01'));
    expect(room.attached).toEqual([]);
    expect(room.stopped).toBe(false);
  });

  it('a browser that can’t share a screen says so, before any secret, with a way on', async () => {
    h.state.support = 'none';
    await join(GATED);
    clickStartHere();
    expect(within(startDialog()).getByRole('button', { name: 'Send this page to a computer' })).toBeTruthy();
    expect(secretDialog()).toBeNull();
    fireEvent.click(within(startDialog()).getByRole('button', { name: 'Cancel' }));
    expectNothingStarted();
  });

  it('live: the footer has the stream’s stats, settings and Stop, and Stop leaves you in the room', async () => {
    const room = await join();
    clickStartHere();
    const b = await goLive();
    act(() =>
      room.cbs.onState(roomState({ seq: 4, attachments: [{ broadcastId: 'SCRN01', label: 'tuhis', live: true, viewerCount: 0 }] })),
    );
    const footer = within(screen.getByTestId('room-footer'));
    expect(footer.getByRole('button', { name: 'Show stats' })).toBeTruthy();
    fireEvent.click(footer.getByRole('button', { name: 'Settings' }));
    const settings = within(screen.getByRole('dialog', { name: 'Settings' }));
    expect(settings.queryByRole('button', { name: /Change server/ })).toBeNull();
    fireEvent.click(settings.getByRole('button', { name: 'Close' }));
    fireEvent.click(footer.getByRole('button', { name: 'Stop streaming' }));
    expect(room.detached).toEqual(['SCRN01']);
    expect(b.stops).toEqual([{ end: true }]);
    act(() => b.cbs.onEnded());
    expect(footer.queryByRole('button', { name: 'Stop streaming' })).toBeNull();
    expect(room.stopped).toBe(false);
    expect(window.location.hash).toBe('');
  });

  it('a stream the room refuses to carry is ended, not left running', async () => {
    const room = await join();
    clickStartHere();
    const b = await goLive();
    act(() =>
      room.cbs.onEvent({ seq: 0, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_ATTACH, reason: ROOM_REJECT_LIMIT, message: '' }),
    );
    expect(b.stops).toEqual([{ end: true }]);
    expect(screen.getByText(/the room is at its limit/)).toBeTruthy();
  });

  // A restarted relay: the room session is back before the stream's own, so
  // the relay doesn't know the broadcast yet. The resume attaches it again.
  it('a relay that doesn’t know the stream yet ends nothing, and the resumed stream is attached again', async () => {
    const room = await join();
    clickStartHere();
    const b = await goLive();
    act(() => {
      room.cbs.onState(roomState({ seq: 1, attachments: [] }));
      room.cbs.onEvent({ seq: 0, kind: ROOM_EVENT_COMMAND_REJECTED, command: ROOM_COMMAND_ATTACH, reason: ROOM_REJECT_NOT_FOUND, message: '' });
    });
    expect(b.stops).toEqual([]);
    const before = room.attached.length;
    act(() => b.cbs.onResumed());
    await flush();
    expect(room.attached.slice(before)).toEqual([['SCRN01', 'beef', 'tuhis']]);
    expect(b.stops).toEqual([]);
  });
});

// The relay takes the secret inside the room (PresentSecret).
describe('a room that needs a secret', () => {
  const judge = (a: 'ok' | 'wrong' | 'unavailable') =>
    act(async () => {
      if (a === 'ok') {
        rooms[0].cbs.onState(roomState());
        rooms[0].cbs.onSecretAccepted(presented[presented.length - 1].secret);
      }
      presented[presented.length - 1].answer(a);
    });
  const expectSameSession = () => {
    expect(rooms).toHaveLength(1);
    expect(rooms[0].stopped).toBe(false);
    expect(checks).toHaveLength(0);
  };

  it('the right secret opens the picker at once, in the session we were in', async () => {
    h.state.lateClick = true;
    await join(GATED);
    clickStartHere();
    await typeSecret(' right ');
    expect(presented[0].secret).toBe('right');
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
    expect(h.state.pickers).toBe(0);
    await judge('ok');
    expect(h.state.pickers).toBe(1);
    expect(screen.queryByTestId('start-stream-dialog')).toBeNull();
    await goLive();
    expect(rooms[0].attached).toEqual([['SCRN01', 'beef', 'tuhis']]);
    expectSameSession();
    // A reload of the tab joins with it.
    expect(JSON.parse(sessionStorage.getItem('gawk:room-grant:devroom') ?? 'null')).toEqual({ kind: 'attach', secret: 'right' });
  });

  it('where the picker needs a click of its own (Safari), that click is next', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    await judge('ok');
    expect(h.state.pickers).toBe(0);
    clickChoose();
    expect(h.state.pickers).toBe(1);
    expectSameSession();
  });

  it('a wrong one, or no answer, is said in the dialog, which stays for another try', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('wrong');
    await judge('wrong');
    expect(saidWhy()).toMatch(/That secret didn’t work/);
    await typeSecret('right');
    expect(saidWhy()).toBeUndefined();
    await judge('unavailable');
    expect(saidWhy()).toMatch(/couldn’t be checked/);
    expect(h.state.pickers).toBe(0);
    expect(broadcasts).toHaveLength(0);
    expect(sessionStorage.getItem('gawk:room-grant:devroom')).toBeNull();
    expectSameSession();
  });

  // The relay answers after the dialog stopped waiting for that try.
  const lateYes = (secret: string) =>
    act(async () => {
      rooms[0].cbs.onState(roomState());
      rooms[0].cbs.onSecretAccepted(secret);
    });

  it('a yes after the wait was given up ends the asking, and starts nothing by itself', async () => {
    h.state.lateClick = true;
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    await judge('unavailable');
    expect(saidWhy()).toMatch(/couldn’t be checked/);
    await lateYes('right');
    expect(secretDialog()).toBeNull();
    expect(h.state.pickers).toBe(0);
    clickChoose();
    expect(h.state.pickers).toBe(1);
  });

  it('a wrong one, when an earlier one has let us in, does not ask again', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    clickStartHere();
    await typeSecret('wrong');
    await lateYes('right');
    await judge('wrong');
    expect(secretDialog()).toBeNull();
    clickChoose();
    expect(h.state.pickers).toBe(1);
  });

  it('cancelled while checking: a late yes starts nothing', async () => {
    h.state.lateClick = true;
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    await judge('ok');
    expectNothingStarted();
    expectSameSession();
  });
});

describe('a room that needs a secret, on a relay from before PresentSecret', () => {
  beforeEach(() => {
    h.state.oldRelay = true;
  });

  it('asks for it before anything else', async () => {
    await join(GATED);
    clickStartHere();
    expect(secretDialog()).toBeTruthy();
    expect(screen.queryByTestId('start-stream-dialog')).toBeNull();
    expect(h.state.pickers).toBe(0);
  });

  it('says so by the button, in the card and in the panel; a room without one says nothing', async () => {
    const room = await join(GATED);
    const button = screen.getByRole('button', { name: 'Start streaming here' });
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe('Needs the room’s secret');
    fireEvent.click(screen.getByRole('button', { name: /^(People|Room panel|Show panel)/ }));
    expect(screen.getAllByText('Needs the room’s secret')).toHaveLength(2);
    act(() => room.cbs.onState(roomState({ seq: 4 })));
    expect(screen.queryByText('Needs the room’s secret')).toBeNull();
  });

  it('Cancel is back in the room, with nothing started and nothing said', async () => {
    const room = await join(GATED);
    clickStartHere();
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    expectNothingStarted();
    expect(screen.queryByRole('status')).toBeNull();
    expect(room.stopped).toBe(false);
  });

  it('a wrong secret: said in the dialog, which stays for another try; nothing starts and the room session goes on', async () => {
    const room = await join(GATED);
    clickStartHere();
    await typeSecret(' wrong ');
    expect(checks[0].secret).toBe('wrong');
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
    await answer('refused');
    expect(saidWhy()).toMatch(/That secret didn’t work/);
    expect((screen.getByLabelText('Room secret') as HTMLInputElement).value).toBe(' wrong ');
    expect(h.state.pickers).toBe(0);
    expect(broadcasts).toHaveLength(0);
    expect(rooms).toHaveLength(1);
    expect(room.stopped).toBe(false);
    // The next try clears it, and may be right.
    await typeSecret('right');
    expect(saidWhy()).toBeUndefined();
    await answer('ok');
    expect(startDialog()).toBeTruthy();
  });

  it('a wrong secret, then Cancel: back in the room, and the next click starts clean', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('wrong');
    await answer('refused');
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    expectNothingStarted();
    clickStartHere();
    expect(saidWhy()).toBeUndefined();
  });

  it('no answer from the server is not blamed on the secret', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    await answer('unreachable');
    expect(saidWhy()).toMatch(/couldn’t be checked/);
    expect(h.state.pickers).toBe(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('cancelled while checking: a late yes starts nothing', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    expect(checks[0].signal.aborted).toBe(true);
    await answer('ok');
    expectNothingStarted();
    expect(rooms).toHaveLength(1);
  });

  it('the right secret: joins with it, and the picker’s click waits for the room to grant it', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('right');
    await answer('ok');
    const waiting = within(startDialog()).getByRole('button', { name: /Joining/ }) as HTMLButtonElement;
    expect(waiting.disabled).toBe(true);
    await waitFor(() => expect(rooms).toHaveLength(2));
    expect(rooms[1].opts.grant).toEqual({ kind: 'attach', secret: 'right' });
    expect(h.state.pickers).toBe(0);
    act(() => rooms[1].cbs.onState(roomState()));
    clickChoose();
    expect(h.state.pickers).toBe(1);
    await goLive();
    expect(rooms[1].attached).toEqual([['SCRN01', 'beef', 'tuhis']]);
  });

  it('refused on the re-dial after all: the room is joined again without it, and the dialog asks again', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('rotated');
    await answer('ok');
    await waitFor(() => expect(rooms).toHaveLength(2));
    act(() => rooms[1].cbs.onError({ kind: 'refused', message: 'refused' }));
    expect(saidWhy()).toMatch(/That secret didn’t work/);
    await waitFor(() => expect(rooms).toHaveLength(3));
    expect(rooms[2].opts.grant).toBeNull();
    act(() => rooms[2].cbs.onState(roomState(GATED)));
    expect(saidWhy()).toMatch(/That secret didn’t work/);
    fireEvent.click(within(secretDialog()!).getByRole('button', { name: 'Cancel' }));
    expectNothingStarted();
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
  });

  it('cancelled while joining with it: a late refusal opens nothing', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('rotated');
    await answer('ok');
    await waitFor(() => expect(rooms).toHaveLength(2));
    fireEvent.click(within(startDialog()).getByRole('button', { name: 'Cancel' }));
    act(() => rooms[1].cbs.onError({ kind: 'refused', message: 'refused' }));
    await waitFor(() => expect(rooms).toHaveLength(3));
    act(() => rooms[2].cbs.onState(roomState(GATED)));
    expectNothingStarted();
  });

  it('Share screen in a call asks too, instead of going live to nobody', async () => {
    await join({ ...GATED, caps: ROOM_CAP_CAMERA });
    fireEvent.click(within(screen.getByTestId('call-bar')).getByRole('button', { name: 'Share screen' }));
    expect(h.state.pickers).toBe(0);
    expect(secretDialog()).toBeTruthy();
  });
});

// A party wall (docs/76 item 33) grants no attach and has no secret: its PoP
// puts the broadcasts published there on it.
describe('a party wall', () => {
  const onItsRelay = () =>
    usePopStore.setState({
      info: {
        relayUrl: useTransportStore.getState().serverUrl,
        info: { linked: true, onWall: false, name: 'Party', homeOrigin: '', wallCode: 'DevRoom' },
      },
    });

  it('on its own relay asks for no secret, and starts from the broadcaster page', async () => {
    onItsRelay();
    await join(GATED);
    expect(screen.queryByText('Needs the room’s secret')).toBeNull();
    clickStartHere();
    expect(secretDialog()).toBeNull();
    expect(h.state.pickers).toBe(0);
    expect(window.location.hash).toBe('#/broadcast');
    expect(JSON.parse(sessionStorage.getItem('gawk:room-return') ?? 'null')).toEqual({ code: 'devroom', nickname: 'tuhis', source: 'room' });
  });

  it('with cameras, on its own relay, shares from the room without a secret', async () => {
    onItsRelay();
    await join({ ...GATED, caps: ROOM_CAP_CAMERA });
    fireEvent.click(within(screen.getByTestId('call-bar')).getByRole('button', { name: 'Share screen' }));
    expect(secretDialog()).toBeNull();
    expect(h.state.pickers).toBe(1);
  });

  it('from another relay, the dialog says no secret will do', async () => {
    await join(GATED);
    clickStartHere();
    await typeSecret('any');
    await act(async () => presented[0].answer('closed'));
    expect(saidWhy()).toMatch(/only takes streams from its own local relay/);
    expect(checks).toHaveLength(0);
    expect(h.state.pickers).toBe(0);
  });
});

describe('a server that needs a publish secret', () => {
  beforeEach(() => {
    window.__GAWK_CONFIG__ = { requirePublishSecret: true };
  });
  const openPrompt = () => {
    clickStartHere();
    return within(screen.getByRole('dialog', { name: 'Publish secret' }));
  };

  it('Cancel: back in the room, nothing started, nothing said', async () => {
    await join();
    fireEvent.click(openPrompt().getByRole('button', { name: 'Cancel' }));
    expectNothingStarted();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a wrong one: asked again with the reason, not live, the room untouched', async () => {
    const room = await join();
    h.state.startError = new BroadcastStartError('connect', new Error('Opening handshake failed.'));
    const prompt = openPrompt();
    fireEvent.change(prompt.getByPlaceholderText('shared secret'), { target: { value: 'nope' } });
    fireEvent.click(prompt.getByRole('button', { name: 'Share screen' }));
    await flush();
    const again = within(screen.getByRole('dialog', { name: 'Publish secret' }));
    expect(again.getByText(/publish secret may be wrong/)).toBeTruthy();
    expect(screen.queryByText('Starting…')).toBeNull();
    expect(room.attached).toEqual([]);
    expect(room.stopped).toBe(false);
    h.state.startError = null;
    fireEvent.change(again.getByPlaceholderText('shared secret'), { target: { value: 'yes' } });
    fireEvent.click(again.getByRole('button', { name: 'Share screen' }));
    expect(h.state.pickers).toBe(2);
    await goLive();
    expect(room.attached).toEqual([['SCRN01', 'beef', 'tuhis']]);
  });
});
