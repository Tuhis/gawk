// @vitest-environment jsdom
//
// R97 AJ6 (docs/100 §5.2, §5.3, D17): the lobby of a call that asks, the
// knock and its every ending, from the room route, with the peek, the knock
// and the room session faked at their seams. What is pinned: the lobby peeks
// with ask=1 and in a call that asks shows the count only, needs a name and
// asks instead of joining; asking constructs no room session; a Let in
// stashes the pass and mounts the room view once, with no device asked for;
// each ending has its card; a reload of a let-in tab joins with the pass and
// does not look first; a removed person asks again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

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
    // RoomCbs plus R97's removal, called by the tests below.
    get removed() {
      return (this.cbs as unknown as { onRemoved?: () => void }).onRemoved;
    }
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
  interface KnockCbs {
    onWaiting: (answerable: boolean) => void;
    onFinal: (k: unknown) => void;
    onUnavailable: () => void;
    onLost: () => void;
  }
  class FakeKnock {
    opts: { serverUrl: string; code: string; nickname: string };
    cbs: KnockCbs;
    started = false;
    stopped = false;
    constructor(opts: FakeKnock['opts'], cbs: KnockCbs) {
      this.opts = opts;
      this.cbs = cbs;
      knocks.push(this);
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
  }
  const knocks: FakeKnock[] = [];
  return { peeks, FakePeek, rooms, FakeRoomSession, knocks, FakeKnock, playback: { supported: true } };
});

vi.mock('../../transport/room-peek', () => ({ RoomPeekSession: h.FakePeek }));
vi.mock('../../transport/room-knock', () => ({ RoomKnockSession: h.FakeKnock }));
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
import { RoomConnectError, REFUSED_MESSAGE } from '../../transport/room-session';
import { useRoomStore } from '../../state/roomStore';
import { DEFAULT_SERVER_ID, useTransportStore } from '../../state/transportStore';
import { ROOM_CAP_CAMERA, ROOM_CAP_VOICE, type RoomPeek } from '../../transport/wire';

const { peeks, rooms, knocks } = h;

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
  knocks.length = 0;
  document.title = 'gawk';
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
});


import {
  ROOM_KNOCK_ADMITTED,
  ROOM_KNOCK_DECLINED,
  ROOM_KNOCK_ENDED,
  ROOM_KNOCK_EXPIRED,
  ROOM_KNOCK_REFUSED,
  ROOM_STATE_FLAG_DYNAMIC,
} from '../../transport/wire';
import { readGrant } from './grantHandoff';

const ASKS: RoomPeek = { ended: false, asks: true, caps: ROOM_CAP_CAMERA | ROOM_CAP_VOICE, count: 3, names: [] };
const PASS = Uint8Array.from({ length: 16 }, (_, i) => 0x10 + i);
const PASS_HEX = '101112131415161718191a1b1c1d1e1f';

async function lobbyThatAsks(name = 'Mikko') {
  const peek = await open();
  act(() => peek.cbs.onPeek(ASKS));
  fireEvent.change(screen.getByLabelText('What should we call you?'), { target: { value: name } });
  return peek;
}

async function asking(name = 'Mikko') {
  const peek = await lobbyThatAsks(name);
  fireEvent.click(screen.getByRole('button', { name: 'Ask to join' }));
  await tick();
  return { peek, knock: knocks[knocks.length - 1] };
}

describe('the lobby of a call that asks (AJ6)', () => {
  it('peeks with ask=1', async () => {
    const peek = await open();
    expect((peek.opts as { ask?: boolean }).ask).toBe(true);
  });

  it('draws no name, says who lets you in, and offers Ask to join', async () => {
    localStorage.setItem('gawk:nickname', '');
    const peek = await open();
    act(() => peek.cbs.onPeek(ASKS));
    const lobby = within(screen.getByTestId('call-lobby'));
    expect(lobby.getByTestId('people-line').textContent).toBe('3 people are here');
    expect(screen.getByTestId('people-line').querySelectorAll('[data-hue]')).toHaveLength(0);
    expect(lobby.getByText('Someone in the call lets you in. They see the name you give.')).toBeTruthy();
    expect(lobby.getByText(/A name is needed to ask\.$/)).toBeTruthy();
    expect(lobby.queryByRole('button', { name: 'Join call' })).toBeNull();
    expect(lobby.getByText("Once you're in, you hear the call straight away. The others see you as listening until you unmute.")).toBeTruthy();
  });

  it('Ask to join is disabled while the name is empty', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(ASKS));
    const field = screen.getByLabelText('What should we call you?');
    fireEvent.change(field, { target: { value: '   ' } });
    const button = screen.getByRole('button', { name: 'Ask to join' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.submit(button.closest('form')!);
    await tick();
    expect(knocks).toHaveLength(0);
    fireEvent.change(field, { target: { value: 'Mikko' } });
    expect(button.disabled).toBe(false);
  });

  it('a lobby whose call stops asking goes back to Join call', async () => {
    const peek = await open();
    act(() => peek.cbs.onPeek(ASKS));
    expect(screen.getByRole('button', { name: 'Ask to join' })).toBeTruthy();
    act(() => peek.cbs.onPeek({ ...CALL }));
    expect(screen.getByRole('button', { name: 'Join call' })).toBeTruthy();
  });
});

describe('asking (AJ6)', () => {
  it('opens the knock under the name, constructs no room session, and waits', async () => {
    const { knock } = await asking();
    expect(knocks).toHaveLength(1);
    expect(knock.opts.code).toBe('K7M2QX');
    expect(knock.opts.nickname).toBe('Mikko');
    expect(knock.started).toBe(true);
    expect(rooms).toHaveLength(0);
    const page = within(screen.getByTestId('knock-waiting'));
    expect(page.getByRole('heading', { name: 'Asking to be let in…' })).toBeTruthy();
    expect(page.getByText('3 people are here. You join as soon as one of them lets you in.')).toBeTruthy();
    expect(screen.getByTestId('knock-waiting').textContent).toContain('They see you as Mikko.');
    expect(page.getByText('Keep this page open. The request ends after 10 minutes without an answer.')).toBeTruthy();
    expect(document.title).toBe('Waiting · gawk');
    expect(localStorage.getItem('gawk:nickname')).toBe('Mikko');
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('Cancel closes the knock and goes back to the lobby', async () => {
    const { knock } = await asking();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(knock.stopped).toBe(true);
    expect(screen.getByTestId('call-lobby')).toBeTruthy();
    expect(document.title).toBe('gawk');
    expect(rooms).toHaveLength(0);
  });

  it('let in: the pass is stashed and the room view mounts once, with it, asking for no device', async () => {
    const { knock, peek } = await asking();
    act(() => knock.cbs.onFinal({ state: ROOM_KNOCK_ADMITTED, answerable: true, pass: PASS }));
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.target).toEqual({ kind: 'join', code: 'K7M2QX' });
    expect(rooms[0].opts.grant).toEqual({ kind: 'pass', passHex: PASS_HEX });
    expect(rooms[0].opts.nickname).toBe('Mikko');
    expect(readGrant('K7M2QX')).toEqual({ kind: 'pass', passHex: PASS_HEX });
    expect(peek.stopped).toBe(true);
    expect(screen.queryByTestId('knock-waiting')).toBeNull();
    // No name prompt, no reload, no device.
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    await tick();
    expect(rooms).toHaveLength(1);
  });

  it('nobody inside can answer: its own card, still waiting, with Cancel', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onWaiting(false));
    const card = within(screen.getByTestId('knock-nobody'));
    expect(card.getByText('Nobody is in the call yet')).toBeTruthy();
    expect(card.getByText("Your request stays open. You're let in when someone arrives who can answer it.")).toBeTruthy();
    expect(knock.stopped).toBe(false);
    act(() => knock.cbs.onWaiting(true));
    expect(screen.getByTestId('knock-waiting')).toBeTruthy();
    act(() => knock.cbs.onWaiting(false));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(knock.stopped).toBe(true);
  });

  it('declined: the card, and Ask again counted down, then a new knock', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { knock } = await asking();
      act(() => knock.cbs.onFinal({ state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 30 }));
      const card = within(screen.getByTestId('knock-declined'));
      expect(card.getByText("You weren't let in")).toBeTruthy();
      expect(card.getByText('Someone in the call said no. You can ask once more in a moment.')).toBeTruthy();
      const again = () => card.getByRole('button', { name: /^Ask again/ }) as HTMLButtonElement;
      expect(again().disabled).toBe(true);
      expect(again().textContent).toMatch(/^Ask again · 0:(30|29)$/);
      expect(document.title).toBe('gawk');
      act(() => vi.advanceTimersByTime(31_000));
      expect(again().disabled).toBe(false);
      expect(again().textContent).toBe('Ask again');
      fireEvent.click(again());
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(knocks).toHaveLength(2);
      expect(screen.getByTestId('knock-waiting')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('no answer: Nobody answered, and Ask again knocks again', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onFinal({ state: ROOM_KNOCK_EXPIRED, answerable: false }));
    const card = within(screen.getByTestId('knock-expired'));
    expect(card.getByText('Nobody answered')).toBeTruthy();
    expect(card.getByText('Your request ended after 10 minutes. The people in the call may have stepped away.')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Ask again' }));
    await tick();
    expect(knocks).toHaveLength(2);
  });

  it('the call ending while asking: today’s card', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onFinal({ state: ROOM_KNOCK_ENDED, answerable: false }));
    expect(within(screen.getByTestId('call-over')).getByText('This call has ended')).toBeTruthy();
  });

  it.each([
    ['refused', { state: ROOM_KNOCK_REFUSED, answerable: false }],
    ['declined for good', { state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 0 }],
  ])('%s: the call is not taking requests, and Ask again is gone', async (_n, rec) => {
    const { knock } = await asking();
    act(() => knock.cbs.onFinal(rec));
    const card = within(screen.getByTestId('knock-refused'));
    expect(card.getByText("This call isn't taking requests from you")).toBeTruthy();
    expect(card.queryByRole('button', { name: /Ask again/ })).toBeNull();
    expect(card.getByText('Back to the start page')).toBeTruthy();
  });

  it('no card names who declined', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onFinal({ state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 30 }));
    expect(screen.getByTestId('knock-declined').textContent).not.toMatch(/Aino|Kimmo|Jussi/);
  });

  it('lost twice with no answer: the lost card, and Ask again', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onLost());
    fireEvent.click(within(screen.getByTestId('knock-lost')).getByRole('button', { name: 'Ask again' }));
    await tick();
    expect(knocks).toHaveLength(2);
  });

  it('a 4002 re-knock is the knock session’s own: the page does not change', async () => {
    const { knock } = await asking();
    // The session re-knocks silently and only reports waiting again.
    act(() => knock.cbs.onWaiting(true));
    act(() => knock.cbs.onWaiting(true));
    expect(screen.getByTestId('knock-waiting')).toBeTruthy();
    expect(knocks).toHaveLength(1);
  });

  it('a knock refused before it began joins as before (the call no longer asks)', async () => {
    const { knock } = await asking();
    act(() => knock.cbs.onUnavailable());
    await tick();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.grant).toBeNull();
    expect(rooms[0].opts.nickname).toBe('Mikko');
  });
});

describe('after being let in (AJ6, D4)', () => {
  it('a reload of the tab joins with the pass and does not look first', async () => {
    window.sessionStorage.setItem('gawk:room-grant:k7m2qx', JSON.stringify({ kind: 'pass', passHex: PASS_HEX }));
    localStorage.setItem('gawk:nickname', 'Mikko');
    render(<RoomScreen code="K7M2QX" />);
    await tick();
    expect(peeks).toHaveLength(0);
    expect(rooms).toHaveLength(1);
    expect(rooms[0].opts.grant).toEqual({ kind: 'pass', passHex: PASS_HEX });
  });

  // A static room's pass ends with its open period (D26), and a revoked or
  // tampered one is refused before the upgrade: the tab must not stay stuck
  // presenting it. Found by e2e/ask-to-join.mjs pass 5.
  it('a pass the relay refuses before it ever joined: the pass is dropped and the lobby asks again', async () => {
    window.sessionStorage.setItem('gawk:room-grant:k7m2qx', JSON.stringify({ kind: 'pass', passHex: PASS_HEX }));
    localStorage.setItem('gawk:nickname', 'Mikko');
    render(<RoomScreen code="K7M2QX" />);
    await tick();
    const room = rooms[0];
    const onError = (room.cbs as unknown as { onError: (e: unknown) => void }).onError;
    act(() => onError(new RoomConnectError('refused', REFUSED_MESSAGE)));
    await tick();
    // The page looks first: the relay answering proves the refusal was the
    // pass's, not the network's (review of #965, finding 9).
    expect(peeks).toHaveLength(1);
    expect(readGrant('K7M2QX')).not.toBeNull();
    act(() => peeks[0].cbs.onPeek(ASKS));
    await tick();
    expect(readGrant('K7M2QX')).toBeNull();
    const lobby = peeks[peeks.length - 1];
    act(() => lobby.cbs.onPeek(ASKS));
    expect(screen.getByRole('button', { name: 'Ask to join' })).toBeTruthy();
  });

  // Finding 9: a reload during a network blip fails its first dial too; the
  // pass is not thrown away for it.
  it('a first dial that fails while the relay cannot be reached keeps the pass, and Retry joins with it', async () => {
    window.sessionStorage.setItem('gawk:room-grant:k7m2qx', JSON.stringify({ kind: 'pass', passHex: PASS_HEX }));
    localStorage.setItem('gawk:nickname', 'Mikko');
    render(<RoomScreen code="K7M2QX" />);
    await tick();
    const onError = (rooms[0].cbs as unknown as { onError: (e: unknown) => void }).onError;
    act(() => onError(new RoomConnectError('refused', REFUSED_MESSAGE)));
    await tick();
    act(() => peeks[0].cbs.onUnavailable());
    await tick();
    expect(readGrant('K7M2QX')).toEqual({ kind: 'pass', passHex: PASS_HEX });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await tick();
    expect(rooms[rooms.length - 1].opts.grant).toEqual({ kind: 'pass', passHex: PASS_HEX });
  });

  it('removed by a keeper: the card, the pass gone, and Ask to join is the lobby again', async () => {
    window.sessionStorage.setItem('gawk:room-grant:k7m2qx', JSON.stringify({ kind: 'pass', passHex: PASS_HEX }));
    localStorage.setItem('gawk:nickname', 'Mikko');
    render(<RoomScreen code="K7M2QX" />);
    await tick();
    const room = rooms[0];
    act(() =>
      room.cbs.onState({
        flags: ROOM_STATE_FLAG_DYNAMIC,
        caps: ROOM_CAP_CAMERA,
        seq: 1,
        yourId: 4,
        code: 'K7M2QX',
        displayName: '',
        creatorToken: new Uint8Array(0),
        key: new Uint8Array(0),
        attachments: [],
        participants: [],
      }),
    );
    act(() => room.removed!());
    const card = within(screen.getByTestId('call-removed'));
    expect(card.getByText('You were removed from the call')).toBeTruthy();
    expect(card.getByText('The person who started it took you out. To come back, ask to join again.')).toBeTruthy();
    expect(readGrant('K7M2QX')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'Ask to join' }));
    await tick();
    expect(peeks).toHaveLength(1);
    act(() => peeks[0].cbs.onPeek(ASKS));
    expect(screen.getByRole('button', { name: 'Ask to join' })).toBeTruthy();
  });
});
