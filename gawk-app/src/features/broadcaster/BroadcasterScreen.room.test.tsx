// @vitest-environment jsdom
//
// The broadcaster's Room panel. The publish session and the room control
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
  createBroadcastSession: async (_config: unknown, _url: string, _opts: unknown, callbacks: BroadcastCallbacks) => {
    const script = scripts.shift();
    if (!script) throw new Error('test bug: no session script queued');
    const session = {
      callbacks,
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
import { VoiceController } from '../room/voice/voiceController';
import { BroadcastStartError } from '../../transport/broadcaster';
import { acceptCurrentTerms } from '../terms/acceptance';
import { useRoomStore } from '../../state/roomStore';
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

describe('BroadcasterScreen Room panel (RM5)', () => {
  // R79 (docs/80 D14, §11.1 C3): the creator asks for voice on the mint.
  it('the Voice toggle asks the new room for voice', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /With voice chat/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint', voice: true });
  });

  // R89 (docs/93 D25): the creator chooses cameras, off by default.
  it('the cameras checkbox sits under the voice one, unchecked, and an unticked mint asks for no cameras', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    const boxes = screen.getAllByRole('checkbox');
    const voice = screen.getByRole('checkbox', { name: /With voice chat/ });
    const cameras = screen.getByRole('checkbox', { name: 'With cameras, if the server has them' }) as HTMLInputElement;
    expect(boxes.indexOf(cameras)).toBe(boxes.indexOf(voice) + 1);
    expect(cameras.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint' });
    expect(roomSessions[0].opts.target).not.toHaveProperty('cameras');
  });

  it('ticked, the mint asks the new room for cameras, and the choice is not remembered', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'With cameras, if the server has them' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toMatchObject({ kind: 'mint', cameras: true });
    expect(roomSessions[0].opts.target).not.toHaveProperty('voice');
    // Nothing of the choice was stored: the next page starts unchecked.
    expect(Object.keys(localStorage).filter((k) => /camera/i.test(k))).toEqual([]);
    expect(Object.keys(sessionStorage).filter((k) => /camera/i.test(k))).toEqual([]);
  });

  it('New room mints from the running broadcast and lands in the room view with the own tile', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    const panel = screen.getByRole('dialog', { name: 'Room' });
    expect(panel).toBeTruthy();
    // A remembered name is one line, not a field; Change opens the field.
    expect(panel.textContent).toContain('Joining as tuhis');
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change your name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'my desk' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    expect(panel.textContent).toContain('Joining as my desk');
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));

    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    expect(room.opts.target).toEqual({ kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'my desk' });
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
    expect(screen.getByRole('button', { name: /^Copy link: [A-Z0-9]{6}$/ })).toBeTruthy();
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
    // No own-tile glass bar: nothing is duplicated. Detach lives in the panel.
    expect(screen.queryByTestId('own-bar')).toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), {
      target: { value: 'TuhisRoom' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    expect(screen.queryByLabelText('Attach secret')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'TuhisRoom' });
    expect(roomSessions[0].opts.grant).toBeNull();
  });

  it('a bare code still picks up a grant a native launch stashed for it', async () => {
    sessionStorage.setItem('gawk:room-grant:tuhisroom', JSON.stringify({ kind: 'attach', secret: 'hunter2' }));
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'attach', secret: 'hunter2' });
  });

  it('the same field takes a link, says what it read, and uses its ?rt= grant', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), {
      target: { value: `https://gawk.example/#/room/devroom?rt=a:hunter2` },
    });
    expect(screen.getByTestId('room-link-read').textContent).toBe('Room devroom · key included');
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'devroom' });
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'attach', secret: 'hunter2' });
  });

  it('something that is neither a code nor a link is refused in place', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'no way!' } });
    expect(screen.queryByTestId('room-link-read')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByText('That isn’t a room code or link.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Room' })).toBeTruthy();
    expect(roomSessions).toHaveLength(0);
  });

  it('with no name remembered the field is open; only Save (never focus loss) folds it, and not while empty', async () => {
    localStorage.removeItem('gawk:nickname');
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    expect(screen.queryByRole('button', { name: 'Change your name' })).toBeNull();
    const save = screen.getByRole('button', { name: 'Save name' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const field = screen.getByRole('textbox', { name: 'Your name' });
    fireEvent.change(field, { target: { value: 'desk' } });
    fireEvent.blur(field);
    expect(screen.getByRole('textbox', { name: 'Your name' })).toBeTruthy();
    // Enter submits the field's form (jsdom does not synthesize that from a
    // keydown, so submit it directly).
    fireEvent.submit(field.closest('form')!);
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Room' }).textContent).toContain('Joining as desk');
  });

  it('Escape in the name field puts the old name back', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change your name' }));
    const field = screen.getByRole('textbox', { name: 'Your name' });
    fireEvent.change(field, { target: { value: 'oops' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull();
    // Escape cancels the edit, not the whole sheet.
    expect(screen.getByRole('dialog', { name: 'Room' }).textContent).toContain('Joining as tuhis');
  });

  it('a name typed but not saved still goes with the join', async () => {
    await goLive();
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Change your name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: 'desk' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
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
    expect(screen.queryByRole('dialog', { name: 'Room' })).toBeNull();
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

  it('the Room panel’s name is the remembered one over a #/broadcast?nick= link’s', async () => {
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    expect(screen.getByRole('dialog', { name: 'Room' }).textContent).toContain('Joining as tuhis');
  });

  it('with nothing remembered, a #/broadcast?nick= link prefills the Room panel’s name', async () => {
    localStorage.removeItem('gawk:nickname');
    render(<BroadcasterScreen linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    expect(screen.getByRole('dialog', { name: 'Room' }).textContent).toContain('Joining as mumble-name');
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    // The panel closes; the page is still the pre-start card with the
    // pending chip; no room session was dialed (nothing to attach yet).
    expect(screen.queryByRole('dialog', { name: 'Room' })).toBeNull();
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
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Room code or link' }), { target: { value: 'TuhisRoom' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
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

  it('a new room asked for before the stream starts waits on the card, then mints from the live broadcast', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    const create = screen.getByRole('button', { name: 'Create a new room' }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    expect(screen.getByRole('dialog', { name: 'Room' }).textContent).toContain('Made when you go live.');
    fireEvent.click(create);
    expect(screen.queryByRole('dialog', { name: 'Room' })).toBeNull();
    expect(screen.getByTestId('pending-room').textContent).toContain('Creates a room when live');
    expect(roomSessions).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.target).toEqual({ kind: 'mint', broadcastId: 'AB2CD3', resumeTokenHex: TOKEN, label: 'tuhis' });
    expect(roomSessions[0].opts.clientKind).toBe(ROOM_CLIENT_WEB_BROADCASTER);
    expect(screen.queryByTestId('pending-room')).toBeNull();
  });

  it('a pending new room can be dismissed before the stream starts', async () => {
    scripts.push(async (cbs) => {
      cbs.onBroadcastId?.('AB2CD3');
      cbs.onResumeToken?.(TOKEN);
      cbs.onSourceStream(fakeStream);
    });
    render(<BroadcasterScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create a new room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Don’t create the room' }));
    expect(screen.queryByTestId('pending-room')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /start a stream/i }));
    await waitFor(() => expect(screen.getByText('LIVE')).toBeTruthy());
    expect(roomSessions).toHaveLength(0);
  });
});
