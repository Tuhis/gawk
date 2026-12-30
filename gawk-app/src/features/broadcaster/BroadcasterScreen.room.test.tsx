// @vitest-environment jsdom
//
// The broadcaster's room: its part of Settings and the start card's chip. The publish session and the room control
// session are both faked at their transport seams; the test walks the real
// page from "Start a stream" through "New room" to the in-page room view, and
// asserts the mint carries the running broadcast's ID and resume token, that
// the own tile appears under the broadcaster's own topbar (no duplicated
// controls, "preview only" mode), that a publish resume re-sends Attach, and that Leave takes the stream out of the
// room and lands back on the live page with the broadcast still running. A room chosen BEFORE the stream is live
// (a room's "start streaming here", a code or link joined from the pre-start
// card, or a new room asked for there) is pending until the broadcast can
// prove itself, then joins or mints by itself — no panel to re-open, no code
// to re-type, no nickname asked twice.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BroadcastCallbacks } from '../../transport/broadcaster';

const { created, scripts, roomSessions, FakeRoomSession } = vi.hoisted(() => {
  interface FakeSession {
    callbacks: BroadcastCallbacks;
    // The ID a start reclaims, if any.
    reclaimed?: string;
    start(): Promise<void>;
    stop(): Promise<void>;
    setLadder(): void;
    setEncoderSettings(): void;
    setDelivery(): void;
  }
  const created: FakeSession[] = [];
  const scripts: Array<(cbs: BroadcastCallbacks) => Promise<void>> = [];

  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onReconnecting: (i: unknown) => void;
    onEnded: (reason: number | null) => void;
    onError: (e: unknown) => void;
  }
  class FakeRoomSession {
    opts: { target: unknown; nickname: string; clientKind: number; grant: unknown };
    cbs: RoomCbs;
    sent: unknown[] = [];
    stopped = false;
    constructor(opts: FakeRoomSession['opts'], cbs: RoomCbs) {
      this.opts = opts;
      this.cbs = cbs;
      roomSessions.push(this);
    }
    get code() {
      return null;
    }
    async start() {
      this.cbs.onConnected();
    }
    stop() {
      this.stopped = true;
    }
    attach(broadcastId: string, resumeTokenHex: string, label: string) {
      this.sent.push({ kind: 'attach', broadcastId, resumeTokenHex, label });
    }
    detach(broadcastId: string) {
      this.sent.push({ kind: 'detach', broadcastId });
    }
    setNickname() {}
    endRoom() {}
    resync() {}
  }
  const roomSessions: FakeRoomSession[] = [];
  return { created, scripts, roomSessions, FakeRoomSession };
});

vi.mock('./workerBroadcastSession', () => ({
  createBroadcastSession: async (_config: unknown, _url: string, _opts: unknown, callbacks: BroadcastCallbacks, reclaimed?: string) => {
    const script = scripts.shift();
    if (!script) throw new Error('test bug: no session script queued');
    const session = {
      callbacks,
      reclaimed,
      start: () => script(callbacks),
      stop: async () => callbacks.onEnded(),
      setLadder: () => {},
      setEncoderSettings: () => {},
      setDelivery: () => {},
    };
    created.push(session);
    return session;
  },
}));
vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: FakeRoomSession,
}));

import { BroadcasterScreen } from './BroadcasterScreen';
import { ROOM_CODE_NEEDED, ROOM_NOT_OPENED } from './useBroadcastRoom';
import { VoiceController } from '../room/voice/voiceController';
import { RoomConnectError } from '../../transport/room-session';
import { BroadcastStartError } from '../../transport/broadcaster';
import { acceptCurrentTerms } from '../terms/acceptance';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import {
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../../transport/wire';

const TOKEN = 'c'.repeat(32);
const fakeStream = { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream;

// `nickname` is the relay's echo of the name the session dialed with.
function mintedState(nickname = 'tuhis'): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK,
    caps: 0,
    seq: 1,
    yourId: 1,
    code: 'RM2CD3',
    displayName: '',
    creatorToken: new Uint8Array(16),
    key: new Uint8Array(6),
    attachments: [{ broadcastId: 'AB2CD3', label: 'my desk', live: true, viewerCount: 0 }],
    participants: [{ id: 1, kind: ROOM_CLIENT_WEB_BROADCASTER, flags: 2, nickname, identity: '' }],
  };
}

async function goLive() {
  scripts.push(async (cbs) => {
    cbs.onBroadcastId?.('AB2CD3');
    cbs.onResumeToken?.(TOKEN);
    cbs.onSourceStream(fakeStream);
  });
  render(<BroadcasterScreen />);
  // On its own: no room.
  fireEvent.click(screen.getByRole('button', { name: 'Don’t create the room' }));
  fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
  await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
}

beforeEach(() => {
  created.length = 0;
  scripts.length = 0;
  roomSessions.length = 0;
  window.__GAWK_CONFIG__ = { requirePublishSecret: false };
  localStorage.clear();
  sessionStorage.clear();
  acceptCurrentTerms();
  localStorage.setItem('gawk:nickname', 'tuhis');
  useRoomStore.getState().reset();
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    configurable: true,
    get: () => null,
    set: () => {},
  });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});

afterEach(() => {
  cleanup();
  delete window.__GAWK_CONFIG__;
  localStorage.clear();
});

describe('BroadcasterScreen room settings (RM5)', () => {
  // R79 (docs/80 D14, §11.1 C3): the creator asks for voice on the mint.
  it('a new room has voice unless it is unticked', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const voice = screen.getByRole('switch', { name: 'Voice chat' }) as HTMLInputElement;
    expect(voice.checked).toBe(true);
    fireEvent.click(voice);
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint' });
    expect(roomSessions[0].opts.target).not.toHaveProperty('voice');
  });

  // docs/95 D18 (2026-12-07): a room with cameras is a call, and a call
  // starts from "Start a call", so the stream room's sheet offers voice only
  // and its mint never asks for cameras.
  it('Settings offers no cameras checkbox, and a mint asks for no cameras', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('switch', { name: 'Voice chat' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /camera/i })).toBeNull();
    expect(screen.queryByText(/camera/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint' });
    expect(roomSessions[0].opts.target).not.toHaveProperty('cameras');
  });

  it('New room mints from the running broadcast and lands in the room view with the own tile', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const panel = screen.getByRole('dialog', { name: 'Settings' });
    expect(panel).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement).value).toBe('tuhis');
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'my desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));

    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    expect(room.opts.target).toEqual({ kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'my desk', voice: true });
    expect(room.opts.clientKind).toBe(ROOM_CLIENT_WEB_BROADCASTER);
    // The one name field names the tile AND the participant.
    expect(room.opts.nickname).toBe('my desk');
    expect(screen.getByText('Creating the room…')).toBeTruthy();

    act(() => room.cbs.onState(mintedState('my desk')));
    // The broadcaster's own topbar over the room's stage — LIVE, the broadcast code, Stop /
    // Settings / Stats where the live view has them — plus the room pill.
    // The room's own header is not rendered; its code chip is the room
    // pill's, the same CodeChip a guest sees.
    expect(screen.queryByTestId('room-header')).toBeNull();
    expect(screen.getAllByTitle('Room code')).toHaveLength(1);
    expect(screen.getByText('LIVE')).toBeTruthy();
    expect(screen.getByTestId('room-pill').textContent).toContain('RM2CD3');
    expect(screen.getByTestId('room-pill').textContent).toContain('1 streaming');
    // The room pill copies like the stream's own code chip beside it.
    expect(within(screen.getByTestId('room-pill')).getByRole('button', { name: 'Copy link: Room RM2CD3' })).toBeTruthy();
    // …and its name says which: the stream chip beside it copies another link.
    expect(screen.getByRole('button', { name: /^Copy link: Stream [A-Z0-9]{6}$/ })).toBeTruthy();
    // The broadcaster minted the room, so the topbar says whose it is.
    expect(screen.getByRole('button', { name: 'Creator' })).toBeTruthy();
    // Top says what it is, bottom is what you do: the people toggle stays
    // with the room's identity at the top, and the actions join the room's
    // footer — fullscreen and both exits beside each other at its right.
    const footer = within(screen.getByTestId('room-footer'));
    for (const name of ['Stop streaming', 'Settings', 'Show stats', 'Fullscreen', 'Leave']) {
      expect(footer.getByRole('button', { name })).toBeTruthy();
    }
    expect(footer.queryByRole('button', { name: 'People and chat' })).toBeNull();
    expect(screen.getByRole('button', { name: 'People and chat' })).toBeTruthy();
    const footerButtons = footer.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(footerButtons.slice(-3)).toEqual(['Fullscreen', 'Stop streaming', 'Leave']);
    const ownTile = screen.getByTestId('room-tile');
    expect(ownTile.getAttribute('data-own')).toBe('true');
    expect(screen.getByTestId('own-preview')).toBeTruthy();
    // Nothing is duplicated on the own tile. Detach lives in the panel.
    expect(screen.queryByRole('button', { name: 'Detach from room' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.getByRole('button', { name: 'Detach my desk' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide people and chat' }));
    // The attach is (re)sent on join — idempotent on the relay.
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'my desk' });

    // The room's layout modes and What to show are the broadcaster's too;
    // None reads "Preview only" and shows the own screen alone, no
    // /subscribe to anyone (R86, docs/90 D2).
    fireEvent.click(screen.getByRole('button', { name: /^What to show:/ }));
    expect(screen.queryByRole('radio', { name: 'None' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Preview only' }));
    expect(screen.getByRole('button', { name: 'What to show: Preview only' })).toBeTruthy();
    expect(screen.getByTestId('own-preview')).toBeTruthy();
    expect(screen.getByTestId('room-tile').getAttribute('data-variant')).toBe('focus');
    expect(screen.queryByText(/still in the room/i)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /grid/i }));

    // A publish auto-resume re-sends it.
    const sentBefore = room.sent.length;
    act(() => created[0].callbacks.onReconnecting?.({ attempt: 1, delayMs: 1, reason: 'x', closeCode: null }));
    act(() => created[0].callbacks.onResumed?.());
    expect(room.sent.length).toBe(sentBefore + 1);

    // Leave: the stream comes out of the room, then back on the live page,
    // broadcast untouched, room session stopped.
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'AB2CD3' });
    act(() =>
      room.cbs.onEvent({
        seq: 2,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'AB2CD3' },
        reason: ROOM_DETACH_REASON_PUBLISHER,
      }),
    );
    expect(screen.queryByTestId('room-pill')).toBeNull();
    expect(screen.getByText('LIVE')).toBeTruthy();
    expect(room.stopped).toBe(true);
    expect(created).toHaveLength(1);
    // The file's first test pays its warm-up (the whole broadcaster page and
    // room view rendered cold), which can exceed the default 5 s on a busy
    // CI runner.
  }, 15_000);

  // A broadcast that dies under the room (an operator kill, a newer session
  // taking the code over, the resume budget spent) must not leave the room
  // view up with the error card hidden behind it. The broadcaster page's room
  // only exists for a live broadcast, so the failure takes the page out of
  // the room and says the broadcast STOPPED, not that it "couldn't start".
  it('a broadcast that fails while in a room leaves the room and says it stopped', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(mintedState()));
    expect(screen.getByTestId('room-tile')).toBeTruthy();

    act(() => {
      created[0].callbacks.onError(new Error('This broadcast was terminated by the server operator.'));
      created[0].callbacks.onEnded();
    });
    await waitFor(() => expect(screen.queryByTestId('room-tile')).toBeNull());
    expect(room.stopped).toBe(true);
    expect(screen.getByRole('heading', { name: 'Your broadcast stopped' })).toBeTruthy();
    expect(screen.getByText('This broadcast was terminated by the server operator.')).toBeTruthy();
    expect(screen.queryByText('Couldn’t start')).toBeNull();
  });

  // A broadcast that ENDS normally under the room (the topbar's Stop, the
  // browser's "Stop sharing", the hidden-tab watchdog) leaves the room view
  // the way a failure does, but the room is kept as the pending room: the
  // pre-start card shows it, and Start rejoins it (as the desktop's stop plus
  // resume does, docs/64 D9). It used to leave the room view up reading LIVE,
  // with no Start and the own tile watching its own ended broadcast.
  it('Stop inside the room leaves the room view, keeps the room pending, and Start rejoins it', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState({ ...mintedState(), creatorToken: new Uint8Array(16).fill(0xab) }));
    expect(screen.getByTestId('room-tile')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    expect(screen.queryByText('LIVE')).toBeNull();
    expect(screen.queryByTestId('room-tile')).toBeNull();
    expect(screen.queryByTestId('room-pill')).toBeNull();
    expect(room.stopped).toBe(true);
    expect(screen.getByTestId('pending-room').textContent).toContain('RM2CD3');

    // Start rejoins the room it minted, still as its creator.
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.target).toEqual({ kind: 'join', code: 'RM2CD3' });
    expect(roomSessions[1].opts.grant).toEqual({ kind: 'creator', tokenHex: 'ab'.repeat(16) });
    expect(roomSessions[1].opts.clientKind).toBe(ROOM_CLIENT_WEB_BROADCASTER);
    expect(screen.queryByTestId('pending-room')).toBeNull();
  });

  it('the browser ending the capture inside a joined room does the same, and leaves the room’s voice', async () => {
    const dispose = vi.spyOn(VoiceController.prototype, 'dispose');
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), {
      target: { value: 'TuhisRoom' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState({ ...mintedState(), code: 'TuhisRoom', flags: ROOM_STATE_FLAG_ATTACH_OK }));
    expect(screen.getByTestId('room-pill')).toBeTruthy();
    dispose.mockClear();

    // "Stop sharing": the pipeline ends on its own, no Stop pressed.
    act(() => created[0].callbacks.onEnded());
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    expect(screen.queryByText('LIVE')).toBeNull();
    expect(screen.queryByTestId('room-pill')).toBeNull();
    expect(room.stopped).toBe(true);
    // The room view's voice goes with it (the mic is released), as on Leave.
    expect(dispose).toHaveBeenCalled();
    expect(screen.getByTestId('pending-room').textContent).toContain('TuhisRoom');
    dispose.mockRestore();
  });

  // The topbar's LIVE reads the broadcast's status: while a Stop is in
  // flight (the preview still up), it is not live any more.
  it('the topbar drops LIVE while the stop is in flight', async () => {
    await goLive();
    created[0].stop = () => new Promise<void>(() => {});
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.queryByText('LIVE')).toBeNull());
    expect(screen.getByRole('button', { name: /stop streaming/i })).toBeTruthy();
  });

  it('one field takes a bare code; there is no attach-secret field (the room view asks for it)', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.queryByLabelText('Attach secret')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'TuhisRoom' });
    expect(roomSessions[0].opts.grant).toBeNull();
  });

  it('a bare code still picks up a grant a native launch stashed for it', async () => {
    sessionStorage.setItem('gawk:room-grant:tuhisroom', JSON.stringify({ kind: 'attach', secret: 'hunter2' }));
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'attach', secret: 'hunter2' });
  });

  it('the same field takes a link, says what it read, and uses its ?rt= grant', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), {
      target: { value: `https://gawk.example/#/room/devroom?rt=a:hunter2` },
    });
    expect(screen.getByTestId('room-link-read').textContent).toBe('Room devroom · key included');
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'devroom' });
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'attach', secret: 'hunter2' });
  });

  it('live, something that is neither a code nor a link is refused in place', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'no way!' } });
    expect(screen.queryByTestId('room-link-read')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    expect(screen.getByText('That isn’t a room code or link.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(roomSessions).toHaveLength(0);
  });

  it('a name typed in Settings goes with the join and is remembered, with nothing to save', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'desk' } });
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    // A live stream joins when told to, not as the code is typed.
    expect(roomSessions).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('desk');
    expect(localStorage.getItem('gawk:nickname')).toBe('desk');
  });

  it('a name typed in Settings beats the one a room’s "start streaming here" brought', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'AB2CD3', nickname: 'roomie' }));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'desk' } });
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('desk');
  });

  it('a room’s "start streaming here" waits quietly, then joins by itself once the stream is live — no panel, no prompt', async () => {
    // What the room stashes (roomReturn.ts): the code and the nickname the
    // participant already answered there; a grant the link carried applies.
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'AB2CD3', nickname: 'roomie' }));
    sessionStorage.setItem('gawk:room-grant:ab2cd3', JSON.stringify({ kind: 'creator', tokenHex: 'a'.repeat(32) }));
    localStorage.removeItem('gawk:nickname');
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    // One hop, one use; nothing opens, the card just says what will happen.
    expect(sessionStorage.getItem('gawk:room-return')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
    expect(screen.getByTestId('pending-room').textContent).toContain('AB2CD3');
    expect(roomSessions).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    expect(room.opts.target).toEqual({ kind: 'join', code: 'AB2CD3' });
    expect(room.opts.grant).toEqual({ kind: 'creator', tokenHex: 'a'.repeat(32) });
    expect(room.opts.clientKind).toBe(ROOM_CLIENT_WEB_BROADCASTER);
    // The nickname rode along: no prompt, dialed with it, and the tile label
    // defaults to it.
    expect(room.opts.nickname).toBe('roomie');
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(screen.getByText('Joining the room…')).toBeTruthy();
    act(() =>
      room.cbs.onState({ ...mintedState('roomie'), attachments: [{ broadcastId: 'AB2CD3', label: 'roomie', live: true, viewerCount: 0 }] }),
    );
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'roomie' });
  });

  it('a #/broadcast?room= link waits as a pending room and joins with the remembered name', async () => {
    // What applyRouteRoom stashes: the code, no nickname answered yet.
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'vip-k3q7xzmw2p' }));
    localStorage.setItem('gawk:nickname', 'tuhis');
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    expect(screen.getByTestId('pending-room').textContent).toContain('vip-k3q7xzmw2p');
    expect(roomSessions).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'vip-k3q7xzmw2p' });
    // Not a guest: the name the page already remembers is used, as for any join.
    expect(roomSessions[0].opts.nickname).toBe('tuhis');
  });

  it('a #/broadcast?room=&nick= link joins with the remembered name over the link’s, asking nothing', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'vip-k3q7xzmw2p' }));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(roomSessions[0].opts.nickname).toBe('tuhis');
    expect(localStorage.getItem('gawk:nickname')).toBe('tuhis');
  });

  it('with nothing remembered, a #/broadcast?room=&nick= link prefills the room view’s prompt with the link’s name', async () => {
    localStorage.removeItem('gawk:nickname');
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'vip-k3q7xzmw2p' }));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    // The room view opens, but asks before dialing: the name came from a link.
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Your name' })).toBeTruthy());
    expect(roomSessions).toHaveLength(0);
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('mumble-name');
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('mumble-name');
    expect(localStorage.getItem('gawk:nickname')).toBe('mumble-name');
  });

  it('Settings’ name is the remembered one over a #/broadcast?nick= link’s', async () => {
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect((screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement).value).toBe('tuhis');
  });

  it('with nothing remembered, a #/broadcast?nick= link prefills Settings’ name', async () => {
    localStorage.removeItem('gawk:nickname');
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect((screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement).value).toBe('mumble-name');
  });

  // The relay keeps an attachment across a session end on purpose (a reload
  // must not detach — docs/44 §4.4), so leaving by closing the control
  // session alone left the stream playing to everyone in the room, with
  // nothing on the live page saying it was still there.
  it('leaving a room you started streaming in takes your stream out of it, and the broadcast keeps running', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'RM2CD3', nickname: 'roomie' }));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    // Joined as an ordinary participant: no creator token.
    act(() =>
      room.cbs.onState({
        ...mintedState('roomie'),
        flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK,
        creatorToken: new Uint8Array(0),
        attachments: [{ broadcastId: 'AB2CD3', label: 'roomie', live: true, viewerCount: 2 }],
      }),
    );
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'roomie' });

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'AB2CD3' });
    // The relay confirms the removal; only then does the session close.
    act(() =>
      room.cbs.onEvent({
        seq: 2,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'AB2CD3' },
        reason: ROOM_DETACH_REASON_PUBLISHER,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('room-pill')).toBeNull());
    expect(room.stopped).toBe(true);
    expect(screen.getByText('LIVE')).toBeTruthy();
    expect(created).toHaveLength(1);
  });

  it('a guest who starts streaming from a room stays a guest — no nickname prompt either', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'devroom', nickname: null }));
    localStorage.removeItem('gawk:nickname');
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'devroom' });
    expect(roomSessions[0].opts.nickname).toBe('');
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
  });

  it('a join before the stream starts is deferred, shown on the card, and fires when live', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Join a friend’s room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    // The code is the choice: nothing to press, and nothing dialed yet.
    expect(screen.queryByRole('button', { name: /^join( now)?$/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
    expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy();
    expect(screen.getByTestId('pending-room').textContent).toContain('TuhisRoom');
    expect(roomSessions).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'TuhisRoom' });
    // The remembered nickname still applies on this path.
    expect(roomSessions[0].opts.nickname).toBe('tuhis');
  });

  it('after Stop → Start, a pending room waits for the NEW resume token before joining (review, PR #302)', async () => {
    // Go live once (token delivered), then stop: the old latch must not
    // vouch for the next session.
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    // A join chosen while stopped is pending.
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Join a friend’s room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    expect(screen.getByTestId('pending-room').textContent).toContain('TuhisRoom');
    // Start reclaims the old ID first; the relay refuses (connect phase),
    // so the page falls back to a mint — which resets the ID and the token
    // it held. The minted session then reports its ID and goes live BEFORE
    // its resume token arrives (the two ride separate uni streams; order
    // unspecified). The pending room must wait for that token, or the
    // broadcaster dials the room as a viewer with nothing to attach.
    scripts.push(async () => {
      throw new BroadcastStartError('connect', new Error('opening handshake failed'));
    });
    let deliverToken: (() => void) | null = null;
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('EF4GH5');
      cbs.onSourceStream(fakeStream);
      deliverToken = () => cbs.onResumeToken?.('d'.repeat(32));
    });
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    // Nothing to attach yet: no room session at all — in particular not a
    // viewer-shaped one that the next stats tick would quietly upgrade.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(roomSessions).toHaveLength(0);
    act(() => deliverToken?.());
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.clientKind).toBe(ROOM_CLIENT_WEB_BROADCASTER);
    act(() => roomSessions[0].cbs.onState({ ...mintedState(), code: 'TuhisRoom', attachments: [] }));
    expect(roomSessions[0].sent).toContainEqual(expect.objectContaining({ kind: 'attach', broadcastId: 'EF4GH5', resumeTokenHex: 'd'.repeat(32) }));
  });

  it('a pending room can be dismissed before the stream starts', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'AB2CD3', nickname: 'roomie' }));
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t join the room' }));
    expect(screen.queryByTestId('pending-room')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(roomSessions).toHaveLength(0);
  });
});

// Owner, 2026-12-29: starting a stream opens a room with voice, unless the
// start card's chip was dismissed.
describe('Start a stream opens a room by default', () => {
  const chip = () => screen.queryByTestId('new-room');
  const dismiss = () => fireEvent.click(screen.getByRole('button', { name: 'Don’t create the room' }));
  const script = () =>
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
  const start = () => {
    script();
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
  };

  it('the chip says so, and the live stream mints a room with voice', async () => {
    render(<BroadcasterScreen />);
    expect(chip()!.textContent).toBe('Creates a new room');
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'tuhis', voice: true });
  });

  it('dismissed, the stream goes live on its own; the next visit has the chip again', async () => {
    const { unmount } = render(<BroadcasterScreen />);
    dismiss();
    expect(chip()).toBeNull();
    start();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(roomSessions).toHaveLength(0);
    unmount();
    render(<BroadcasterScreen />);
    expect(chip()).toBeTruthy();
  });

  const option = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
  const settings = () => fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

  it('the chip and Settings are one choice', async () => {
    render(<BroadcasterScreen />);
    // The chip's text opens the choice.
    fireEvent.click(screen.getByRole('button', { name: 'Creates a new room' }));
    expect(option('Create a new room').checked).toBe(true);
    dismiss();
    expect(option('No room').checked).toBe(true);
    // A room's fields go with it.
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    fireEvent.click(option('Create a new room'));
    expect(chip()).toBeTruthy();
    expect(roomSessions).toHaveLength(0);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint', voice: true });
  });

  it('a dismissed chip leaves a way back beside Start', () => {
    render(<BroadcasterScreen />);
    dismiss();
    fireEvent.click(screen.getByRole('button', { name: 'Add a room' }));
    expect(chip()).toBeTruthy();
  });

  it('Start with a room to join and no code asks for it instead of starting', async () => {
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus');
    render(<BroadcasterScreen />);
    settings();
    fireEvent.click(option('Join a friend’s room'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('pending-room').textContent).toBe('Joins a room: add its code');
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    expect(created).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toBe(ROOM_CODE_NEEDED);
    const field = screen.getByRole('textbox', { name: 'Room code or link' });
    expect(document.activeElement).toBe(field);
    // The sheet is still sliding in from the right: a focus that scrolls to
    // the field would drag the whole page sideways.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockRestore();
    fireEvent.change(field, { target: { value: 'TuhisRoom' } });
    expect(screen.queryByRole('alert')).toBeNull();
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'TuhisRoom' });
  });

  it('a code left in the field while live is the one Join holds after a Stop', async () => {
    render(<BroadcasterScreen />);
    dismiss();
    start();
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    settings();
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /start a stream/i })).toBeTruthy());
    fireEvent.click(option('Join a friend’s room'));
    expect(screen.getByTestId('pending-room').textContent).toContain('TuhisRoom');
  });

  it('dismissing a room to join means no room, not one of its own', () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t join the room' }));
    expect(screen.queryByTestId('pending-room')).toBeNull();
    expect(chip()).toBeNull();
  });

  // Someone may be choosing a quality when the stream goes live.
  it('the room opening by itself leaves Settings open, without its Room part', async () => {
    render(<BroadcasterScreen />);
    start();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('Stream quality')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Room code or link' })).toBeNull();
  });

  it('someone with no name yet goes in as a guest: no prompt over a live stream', async () => {
    localStorage.removeItem('gawk:nickname');
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('');
  });

  it('shows the room’s invite until someone else is there', async () => {
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(mintedState()));
    expect(screen.getByTestId('invite-code').textContent).toBe('RM2CD3');
    expect(screen.getByTestId('invite-link').textContent).toContain('#/room/RM2CD3');
    const st = mintedState();
    act(() => roomSessions[0].cbs.onState({ ...st, seq: 2, participants: [...st.participants, { id: 2, kind: 1, flags: 0, nickname: 'bob', identity: '' }] }));
    expect(screen.queryByTestId('invite-card')).toBeNull();
  });

  // A room that wants a secret admits the stream's owner without the stream,
  // and asks for the secret where the invite would be.
  it('shows no invite while the stream is not in the room', async () => {
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState({ ...mintedState(), attachments: [] }));
    expect(screen.getByTestId('room-pill')).toBeTruthy();
    expect(screen.queryByTestId('invite-card')).toBeNull();
    act(() => roomSessions[0].cbs.onState({ ...mintedState(), seq: 2 }));
    expect(screen.getByTestId('invite-card')).toBeTruthy();
  });

  it('a server that opens no room leaves the stream live on its own code, and says so', async () => {
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onError(new RoomConnectError('refused', 'no')));
    expect(await screen.findByText(ROOM_NOT_OPENED)).toBeTruthy();
    expect(screen.getByText('LIVE')).toBeTruthy();
    expect(screen.getByTestId('invite-code').textContent).toBe('AB2CD3');
    expect(created).toHaveLength(1);
    // Not tried again on this broadcast.
    expect(roomSessions).toHaveLength(1);
  });

  // The hop back to the plain stage mounts a new preview <video>.
  it('a server that opens no room leaves the preview showing the capture', async () => {
    const shown = new WeakMap<HTMLMediaElement, unknown>();
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      configurable: true,
      get(this: HTMLMediaElement) {
        return shown.get(this) ?? null;
      },
      set(this: HTMLMediaElement, v: unknown) {
        shown.set(this, v);
      },
    });
    const { container } = render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onError(new RoomConnectError('refused', 'no')));
    expect(await screen.findByText(ROOM_NOT_OPENED)).toBeTruthy();
    expect(container.querySelector('video')?.srcObject).toBe(fakeStream);
  });

  it('leaving the room does not open another', async () => {
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(mintedState()));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    act(() =>
      roomSessions[0].cbs.onEvent({
        seq: 2,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'AB2CD3' },
        reason: ROOM_DETACH_REASON_PUBLISHER,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('room-tile')).toBeNull());
    expect(screen.getByText('LIVE')).toBeTruthy();
    expect(roomSessions).toHaveLength(1);
  });

  // The relay closes an empty room after a minute: a Start later than that
  // finds the last room gone.
  it('Stop, then Start after the room is gone, opens a new one', async () => {
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(mintedState()));
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await waitFor(() => expect(screen.getByTestId('pending-room').textContent).toContain('RM2CD3'));
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.target).toEqual({ kind: 'join', code: 'RM2CD3' });
    act(() => roomSessions[1].cbs.onError(new RoomConnectError('notFound', 'gone', 404)));
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    expect(roomSessions[2].opts.target).toMatchObject({ kind: 'mint', voice: true });
  });

  // The relay keeps a failed broadcast in its room for the grace period, and
  // refuses a room minted for a broadcast that is still in another one.
  it('Try again after a failure in a friend’s room rejoins that room', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
    render(<BroadcasterScreen />);
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => {
      created[0].callbacks.onError(new Error('The encoder failed.'));
      created[0].callbacks.onEnded();
    });
    script();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.target).toEqual({ kind: 'join', code: 'ZZ2CD3' });
  });

  // The relay keeps a broadcast that wasn't stopped by hand in its room for
  // the grace period: under the same ID it would be back in that room.
  describe('another choice after the capture ended in a friend’s room', () => {
    async function endInFriendsRoom(stop: () => void) {
      sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
      render(<BroadcasterScreen />);
      start();
      await waitFor(() => expect(roomSessions).toHaveLength(1));
      act(() => roomSessions[0].cbs.onState({ ...mintedState(), code: 'ZZ2CD3' }));
      act(stop);
      await screen.findByRole('button', { name: /start a stream/i });
    }
    const captureEnds = () => created[0].callbacks.onEnded();
    const noRoom = () => fireEvent.click(screen.getByRole('button', { name: /^Don’t (join|create) the room$/ }));
    async function reclaimedByNextStart() {
      start();
      await waitFor(() => expect(created).toHaveLength(2));
      return created[1].reclaimed;
    }

    it('"No room" starts under a new ID, in no room', async () => {
      await endInFriendsRoom(captureEnds);
      noRoom();
      start();
      await waitFor(() => expect(created).toHaveLength(2));
      expect(created[1].reclaimed).toBeUndefined();
      await screen.findByText('LIVE');
      expect(roomSessions).toHaveLength(1);
    });

    it('"Create a new room" starts under a new ID and mints', async () => {
      await endInFriendsRoom(captureEnds);
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Create a new room' }));
      start();
      await waitFor(() => expect(roomSessions).toHaveLength(2));
      expect(created[1].reclaimed).toBeUndefined();
      expect(roomSessions[1].opts.target).toMatchObject({ kind: 'mint' });
    });

    it('the same room keeps the ID', async () => {
      await endInFriendsRoom(captureEnds);
      start();
      await waitFor(() => expect(created).toHaveLength(2));
      expect(created[1].reclaimed).toBe('AB2CD3');
    });

    it('a Stop while reconnecting never reached the relay: a new ID', async () => {
      await endInFriendsRoom(() => {
        created[0].callbacks.onReconnecting?.({ attempt: 1 } as never);
        fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
      });
      noRoom();
      expect(await reclaimedByNextStart()).toBeUndefined();
    });

    it('leaving while the room reconnects leaves the stream in it: a new ID', async () => {
      sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
      render(<BroadcasterScreen />);
      start();
      await waitFor(() => expect(roomSessions).toHaveLength(1));
      act(() => roomSessions[0].cbs.onState({ ...mintedState(), code: 'ZZ2CD3' }));
      act(() => roomSessions[0].cbs.onReconnecting({ attempt: 1 }));
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
      await waitFor(() => expect(screen.queryByTestId('room-tile')).toBeNull());
      expect(roomSessions[0].sent).not.toContainEqual(expect.objectContaining({ kind: 'detach' }));
      act(captureEnds);
      await screen.findByRole('button', { name: /start a stream/i });
      expect(await reclaimedByNextStart()).toBeUndefined();
    });

    it('a stream the relay took out of the room keeps its ID', async () => {
      await endInFriendsRoom(() => {
        roomSessions[0].cbs.onEvent({
          seq: 2,
          kind: ROOM_EVENT_ATTACHMENT_REMOVED,
          attachment: { broadcastId: 'AB2CD3' },
          reason: ROOM_DETACH_REASON_PUBLISHER,
        });
        captureEnds();
      });
      noRoom();
      expect(await reclaimedByNextStart()).toBe('AB2CD3');
    });

    it('a server change drops the ID and the room with it', async () => {
      await endInFriendsRoom(captureEnds);
      noRoom();
      const serverUrl = useTransportStore.getState().serverUrl;
      useTransportStore.setState({ serverUrl: 'https://other.example:4433' });
      try {
        expect(await reclaimedByNextStart()).toBeUndefined();
        await screen.findByText('LIVE');
        act(() => created[1].callbacks.onEnded());
        await screen.findByRole('button', { name: /start a stream/i });
        start();
        await waitFor(() => expect(created).toHaveLength(3));
        expect(created[2].reclaimed).toBe('AB2CD3');
      } finally {
        useTransportStore.setState({ serverUrl });
      }
    });

    it('another room’s roster does not say the stream left the first', async () => {
      sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
      render(<BroadcasterScreen />);
      start();
      await waitFor(() => expect(roomSessions).toHaveLength(1));
      act(() => roomSessions[0].cbs.onState({ ...mintedState(), code: 'ZZ2CD3' }));
      act(() => roomSessions[0].cbs.onReconnecting({ attempt: 1 }));
      fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
      await waitFor(() => expect(screen.queryByTestId('room-tile')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'YY2CD3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Join now' }));
      await waitFor(() => expect(roomSessions).toHaveLength(2));
      act(() => roomSessions[1].cbs.onState({ ...mintedState(), code: 'YY2CD3', attachments: [] }));
      act(captureEnds);
      await screen.findByRole('button', { name: /start a stream/i });
      expect(await reclaimedByNextStart()).toBeUndefined();
    });

    it('a start whose old ID was refused holds no room choice', async () => {
      await endInFriendsRoom(captureEnds);
      scripts.push(async () => {
        throw new BroadcastStartError('connect', new Error('opening handshake failed'));
      });
      let goLiveNow = () => {};
      scripts.push(async (cbs) => {
        await new Promise<void>((resolve) => {
          goLiveNow = resolve;
        });
        cbs.onSourceStream(fakeStream);
      });
      fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
      await waitFor(() => expect(created).toHaveLength(2));
      expect(created[1].reclaimed).toBe('AB2CD3');
      await waitFor(() => expect(created).toHaveLength(3));
      expect(created[2].reclaimed).toBeUndefined();
      expect(await screen.findByRole('button', { name: 'Don’t join the room' })).toBeTruthy();
      await act(async () => goLiveNow());
    });

    it('a start going back to the room holds the room choice until it is live', async () => {
      await endInFriendsRoom(captureEnds);
      let goLiveNow = () => {};
      scripts.push(async (cbs) => {
        await new Promise<void>((resolve) => {
          goLiveNow = resolve;
        });
        cbs.onSourceStream(fakeStream);
      });
      fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
      await waitFor(() => expect(created).toHaveLength(2));
      expect(screen.getByTestId('pending-room').textContent).toContain('ZZ2CD3');
      expect(screen.queryByRole('button', { name: 'Don’t join the room' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      for (const choice of screen.getAllByRole<HTMLInputElement>('radio', { name: /room/i })) expect(choice.disabled).toBe(true);
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Room code or link' }).disabled).toBe(true);
      await act(async () => goLiveNow());
    });

    it('a Stop took the stream out of the room, so its ID stays', async () => {
      await endInFriendsRoom(() => void fireEvent.click(screen.getByRole('button', { name: /stop streaming/i })));
      noRoom();
      start();
      await waitFor(() => expect(created).toHaveLength(2));
      expect(created[1].reclaimed).toBe('AB2CD3');
    });
  });

  it('a start that fails after the capture leaves the room and shows its error', async () => {
    let fail: (e: Error) => void = () => {};
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
      await new Promise<void>((_, reject) => {
        fail = reject;
      });
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(mintedState()));
    act(() => fail(new Error('The frame pump failed.')));
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.queryByTestId('room-tile')).toBeNull();
    expect(roomSessions[0].stopped).toBe(true);
  });

  it('a room made by hand is replaced too, once it is gone', async () => {
    render(<BroadcasterScreen />);
    dismiss();
    start();
    await screen.findByText('LIVE');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a room now' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(mintedState()));
    fireEvent.click(screen.getByRole('button', { name: /stop streaming/i }));
    await screen.findByTestId('pending-room');
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    act(() => roomSessions[1].cbs.onError(new RoomConnectError('notFound', 'gone', 404)));
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    expect(roomSessions[2].opts.target).toMatchObject({ kind: 'mint' });
  });

  it('a room chosen to join wins over the default', async () => {
    sessionStorage.setItem('gawk:room-return', JSON.stringify({ code: 'ZZ2CD3', nickname: 'roomie' }));
    render(<BroadcasterScreen />);
    expect(chip()).toBeNull();
    start();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'ZZ2CD3' });
  });
});
