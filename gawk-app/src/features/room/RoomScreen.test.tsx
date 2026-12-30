// @vitest-environment jsdom
//
// The room view per mode and per relay state. The room
// control session and every tile's media session are faked at the transport
// seam (the ViewerScreen test's FakeViewerSession pattern), so each test
// drives RoomState / RoomEvent through the control session's callbacks and
// asserts the tiles, the roster and the copy that result — and, for None
// (the old hide videos) and every stream hidden under Choose, that NO
// /subscribe session exists for what is not shown.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import iconStyles from '../../ui/IconButton.module.css';

const { roomSessions, roomState, FakeRoomSession, viewerSessions, FakeViewerSession, viewerState } = vi.hoisted(() => {
  interface RoomCbs {
    onConnected: () => void;
    onState: (s: unknown) => void;
    onEvent: (e: unknown) => void;
    onReconnecting: (i: { attempt: number; delayMs: number; reason: string; closeCode: number | null }) => void;
    onEnded: (reason: number | null) => void;
    onError: (e: { kind: string; message: string }) => void;
    onSecretAccepted: (secret: string) => void;
  }
  type SecretAnswer = 'ok' | 'wrong' | 'unavailable' | 'dial';
  const roomState = {
    failStartWith: null as null | { kind: string; message: string },
    answerSecret: async (): Promise<SecretAnswer> => 'dial',
  };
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
      const t = this.opts.target as { kind: string; code?: string };
      return t.kind === 'join' ? t.code : null;
    }
    async start() {
      if (roomState.failStartWith) throw roomState.failStartWith;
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
    setNickname(nickname: string) {
      this.sent.push({ kind: 'nick', nickname });
    }
    endRoom() {
      this.sent.push({ kind: 'end' });
    }
    resync() {}
    // 'dial' is a relay from before PresentSecret: the secret joins again.
    presentSecret(secret: string) {
      this.sent.push({ kind: 'secret', secret });
      return roomState.answerSecret();
    }
  }
  const roomSessions: FakeRoomSession[] = [];

  interface ViewerCbs {
    onConnected: () => void;
    onReconnecting: (i: { attempt: number; delayMs: number; reason: string; closeCode?: number | null }) => void;
    onStats: (s: unknown) => void;
    onEnded: (reason: 'normal' | 'moderated') => void;
    onError: (e: Error & { fatal?: boolean }) => void;
  }
  // Broadcast IDs whose next dials the relay refuses (start() rejects).
  const viewerState = { refuse: new Set<string>() };
  class FakeViewerSession {
    id: string;
    cbs: ViewerCbs;
    stopped = false;
    constructor(_url: string, id: string, _opts: unknown, cbs: ViewerCbs) {
      this.id = id;
      this.cbs = cbs;
      viewerSessions.push(this);
    }
    async start() {
      if (viewerState.refuse.has(this.id)) throw new Error('refused');
    }
    async stop() {
      this.stopped = true;
      this.cbs.onEnded('normal');
    }
  }
  const viewerSessions: FakeViewerSession[] = [];
  return { roomSessions, roomState, FakeRoomSession, viewerSessions, FakeViewerSession, viewerState };
});

vi.mock('../../transport/room-session', async (importActual) => ({
  ...(await importActual<typeof import('../../transport/room-session')>()),
  RoomSession: FakeRoomSession,
}));
vi.mock('../../transport/viewer-session', () => ({
  ViewerSession: FakeViewerSession,
  RECONNECT_MAX_ATTEMPTS: 10,
}));
// R67: the desktop handoff's launch is a spy (docs/69; HO4 checks the real one).
const { launches } = vi.hoisted(() => ({ launches: [] as string[] }));
vi.mock('../../lib/desktopLink', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/desktopLink')>()),
  launchDesktopLink: (href: string) => launches.push(href),
}));

import { LEAVE_DETACH_TIMEOUT_MS, RoomScreen, RoomView } from './RoomScreen';
import { stashRoomRejoin } from './roomReturn';
import { TILE_AUTO_RETRIES, TILE_RETRY_DELAYS_MS } from './tileRetry';
import { LANDSCAPE_PHONE_QUERY, NARROW_QUERY, PORTRAIT_PHONE_QUERY } from '../../lib/useMediaMatch';
import { TOUCH_QUERY } from '../../lib/touch';
import { useRoomStore } from '../../state/roomStore';
import { useTransportStore } from '../../state/transportStore';
import { optOut, resetSwitchForTest, setSwitchDepsForTest } from '../pop/switch';
import { usePopStore } from '../pop/popStore';
import {
  ROOM_CAP_CAMERA,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_COMMAND_ATTACH,
  ROOM_DETACH_REASON_CREATOR,
  ROOM_DETACH_REASON_PUBLISHER,
  ROOM_END_REASON_CREATOR,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_REJECT_LIMIT,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_DYNAMIC,
  type RoomState,
} from '../../transport/wire';

function state(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_ATTACH_OK,
    caps: 0,
    seq: 3,
    yourId: 7,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array([1, 2, 3, 4, 5, 6]),
    attachments: [
      { broadcastId: 'AAAAAA', label: 'alpha', live: true, viewerCount: 2 },
      { broadcastId: 'BBBBBB', label: 'bravo', live: false, viewerCount: 0 },
      { broadcastId: 'CCCCCC', label: 'charlie', live: true, viewerCount: 1 },
    ],
    participants: [
      { id: 7, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' },
      { id: 8, kind: ROOM_CLIENT_WEB_VIEWER, flags: 2, nickname: 'alpha-streamer', identity: '' },
    ],
    ...over,
  };
}

const activeViewerIds = () => viewerSessions.filter((s) => !s.stopped).map((s) => s.id).sort();
// R86: the footer's What to show pill, whatever it reads.
const openWhatToShow = () => fireEvent.click(screen.getByRole('button', { name: /^What to show:/ }));

async function joinAs(nickname = 'tuhis', over: Partial<RoomState> = {}) {
  localStorage.setItem('gawk:nickname', nickname);
  render(<RoomScreen code="AB2CD3" />);
  await waitFor(() => expect(roomSessions).toHaveLength(1));
  act(() => roomSessions[0].cbs.onState(state(over)));
  return roomSessions[0];
}

beforeEach(() => {
  roomSessions.length = 0;
  viewerSessions.length = 0;
  viewerState.refuse.clear();
  roomState.failStartWith = null;
  roomState.answerSecret = async () => 'dial';
  localStorage.clear();
  sessionStorage.clear();
  window.location.hash = '';
  useRoomStore.getState().reset();
});
afterEach(cleanup);

describe('RoomScreen nickname prompt (D10)', () => {
  it('asks before dialing on the first join, remembers the answer, and dials with it', async () => {
    render(<RoomScreen code="AB2CD3" />);
    expect(screen.getByRole('dialog', { name: 'Your name' })).toBeTruthy();
    expect(roomSessions).toHaveLength(0);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: '  tuhis ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('tuhis');
    expect(roomSessions[0].opts.target).toEqual({ kind: 'join', code: 'AB2CD3' });
    expect(localStorage.getItem('gawk:nickname')).toBe('tuhis');
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
  });

  it('"join as a guest" dials with an empty nickname and remembers nothing', async () => {
    render(<RoomScreen code="AB2CD3" />);
    fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('');
    expect(localStorage.getItem('gawk:nickname')).toBeNull();
  });

  it('a remembered nickname skips the prompt and a stashed grant rides the dial', async () => {
    sessionStorage.setItem('gawk:room-grant:ab2cd3', JSON.stringify({ kind: 'creator', tokenHex: 'a'.repeat(32) }));
    await joinAs();
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(roomSessions[0].opts.grant).toEqual({ kind: 'creator', tokenHex: 'a'.repeat(32) });
  });

  // A `?nick=` link (a chat bot's room card): a remembered name wins and
  // joins without asking; with none, the link's name only prefills the
  // prompt — it never joins by itself, as a forwarded link would carry
  // someone else's name.
  it('a remembered nickname wins over a link nickname and asks nothing', async () => {
    localStorage.setItem('gawk:nickname', 'old');
    render(<RoomScreen code="AB2CD3" linkNickname="mumble-name" />);
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('old');
    expect(localStorage.getItem('gawk:nickname')).toBe('old');
  });

  it('with nothing remembered, a link nickname prefills the prompt and is remembered once confirmed', async () => {
    render(<RoomScreen code="AB2CD3" linkNickname="mumble-name" />);
    expect(screen.getByRole('dialog', { name: 'Your name' })).toBeTruthy();
    expect(roomSessions).toHaveLength(0);
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('mumble-name');
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('mumble-name');
    expect(localStorage.getItem('gawk:nickname')).toBe('mumble-name');
  });

  it('a prefilled link nickname can still be edited, or declined for a guest join that remembers nothing', async () => {
    const { unmount } = render(<RoomScreen code="AB2CD3" linkNickname="mumble-name" />);
    fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('');
    expect(localStorage.getItem('gawk:nickname')).toBeNull();
    unmount();
    useRoomStore.getState().reset();

    render(<RoomScreen code="AB2CD3" linkNickname="mumble-name" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.nickname).toBe('edited');
    expect(localStorage.getItem('gawk:nickname')).toBe('edited');
  });

  it('a handed-in nickname (the hop from a room) wins over a link nickname and asks nothing', async () => {
    render(<RoomView target={{ kind: 'join', code: 'AB2CD3' }} presetNickname="handed" linkNickname="mumble-name" />);
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('handed');
  });
});

describe('RoomScreen modes', () => {
  it('grid: one tile and one /subscribe session per attachment, numbered, away marked', async () => {
    await joinAs();
    const tiles = screen.getAllByTestId('room-tile');
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);
    expect(tiles.map((t) => t.getAttribute('data-broadcast-index'))).toEqual(['1', '2', '3']);
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    expect(screen.getByText('· away')).toBeTruthy();
    expect(screen.getByText('3 streaming')).toBeTruthy();
    // The header carries the room's totals — watching = the participants
    // who are not streaming (one of the two is) — and no tile carries a
    // per-POV viewer count (that figure lives in the panel only).
    expect(screen.getByText('1 watching')).toBeTruthy();
    for (const t of tiles) expect(t.textContent).not.toMatch(/watching/);
    // The room key (never the code) is what tile telemetry is grouped by.
    expect(screen.getByTitle('Room code').querySelector('code')!.textContent).toBe('AB2CD3');
  });

  // Top says what it is, bottom is what you do (the viewer's and the
  // broadcaster's bars follow the same split): the header holds the room's
  // identity and its people toggle; fullscreen sits in the footer just left
  // of Leave, where the viewer has it.
  it('keeps identity in the header and the actions, fullscreen included, in the footer', async () => {
    await joinAs();
    const header = within(screen.getByTestId('room-header'));
    const footer = within(screen.getByTestId('room-footer'));
    expect(header.getByTitle('Room code')).toBeTruthy();
    expect(header.getByTestId('room-count')).toBeTruthy();
    expect(header.getByRole('button', { name: 'People and chat' })).toBeTruthy();
    expect(header.queryByRole('button', { name: 'Fullscreen' })).toBeNull();
    const labels = footer.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    // F5: stats before ⋮, as on the viewer and the broadcaster.
    expect(labels.slice(-4)).toEqual(['Show stats', 'More options', 'Fullscreen', 'Leave']);
    expect(footer.getByRole('button', { name: 'Leave' }).classList.contains(iconStyles.danger)).toBe(true);
  });

  // docs/76 item 35: a wall tile past the PoP's budget is refused with 4012
  // and draws "Party-only right now" with its label, retrying every 20 s
  // (ViewerSession), and joins when frames arrive.
  it('a tile refused with 4012 reads "Party-only right now" with its label until frames arrive', async () => {
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const alpha = viewerSessions.find((v) => v.id === 'AAAAAA')!;
    act(() => alpha.cbs.onReconnecting({ attempt: 1, delayMs: 20_000, reason: 'full', closeCode: 4012 }));
    const tile = screen.getAllByTestId('room-tile')[0];
    expect(within(tile).getByText('Party-only right now')).toBeTruthy();
    expect(tile.textContent).toContain('alpha');
    act(() => alpha.cbs.onStats({ viewerCount: 2, framesCompleted: 4 }));
    expect(within(tile).queryByText('Party-only right now')).toBeNull();
  });

  // BUGS.md fix 2026-11-06: a tile refused for capacity (4018: the
  // broadcast is full; 4019: the relay is) says so instead of
  // "Reconnecting…", retrying every 20 s, and joins when frames arrive.
  for (const code of [4018, 4019]) {
    it(`a tile refused with ${code} reads "Full right now" until frames arrive`, async () => {
      await joinAs();
      await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
      const alpha = viewerSessions.find((v) => v.id === 'AAAAAA')!;
      act(() => alpha.cbs.onReconnecting({ attempt: 1, delayMs: 20_000, reason: 'full', closeCode: code }));
      const tile = screen.getAllByTestId('room-tile')[0];
      expect(within(tile).getByText('Full right now')).toBeTruthy();
      expect(within(tile).queryByText('Reconnecting…')).toBeNull();
      act(() => alpha.cbs.onConnected());
      expect(within(tile).getByText('Full right now')).toBeTruthy();
      act(() => alpha.cbs.onStats({ viewerCount: 2, framesCompleted: 4 }));
      expect(within(tile).queryByText('Full right now')).toBeNull();
    });
  }

  it('a number key focuses that POV; 0 returns to grid; neither fires while typing', async () => {
    await joinAs();
    fireEvent.keyDown(window, { key: '2' });
    let tiles = screen.getAllByTestId('room-tile');
    expect(tiles.map((t) => t.getAttribute('data-variant'))).toEqual(['small', 'focus', 'small']);
    expect(localStorage.getItem('gawk:room-mode')).toBe('focus');
    // Focus keeps every session — a switch is a gain change, not a re-dial.
    expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);

    // Clicking a small tile focuses it.
    fireEvent.click(screen.getByRole('button', { name: 'Focus charlie' }));
    tiles = screen.getAllByTestId('room-tile');
    expect(tiles.map((t) => t.getAttribute('data-variant'))).toEqual(['small', 'small', 'focus']);

    fireEvent.keyDown(window, { key: '0' });
    tiles = screen.getAllByTestId('room-tile');
    expect(tiles.map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);

    // While a text field has focus the keys are typing, not commands.
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit name' }));
    const input = screen.getByRole('textbox', { name: 'New name' });
    fireEvent.keyDown(input, { key: '2' });
    expect(screen.getAllByTestId('room-tile').map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);
  });

  it('switching focus never re-dials, whatever the chosen preset', async () => {
    localStorage.setItem('gawk:room-preset', 'smoother');
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    const created = viewerSessions.length;
    fireEvent.keyDown(window, { key: '2' });
    fireEvent.keyDown(window, { key: '3' });
    fireEvent.keyDown(window, { key: '0' });
    await act(async () => {});
    expect(viewerSessions).toHaveLength(created);
  });

  it('None: no tiles, every /subscribe session closed, the control session kept, the card shown', async () => {
    const room = await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    openWhatToShow();
    fireEvent.click(screen.getByRole('radio', { name: 'None' }));
    expect(screen.queryAllByTestId('room-tile')).toHaveLength(0);
    await waitFor(() => expect(activeViewerIds()).toEqual([]));
    expect(room.stopped).toBe(false);
    expect(screen.getByText('You’re still in the room')).toBeTruthy();
    expect(screen.getByText(/Nothing is downloading/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'What to show: None' })).toBeTruthy();
    expect(localStorage.getItem('gawk:room-videos')).toBe('off');
    // The layout is kept, set aside (docs/90 D8).
    expect(screen.getByRole('radiogroup', { name: 'Layout' }).getAttribute('data-dim')).toBe('true');
    expect(screen.getByRole('radio', { name: 'Grid' }).getAttribute('aria-checked')).toBe('true');

    // Picking a layout leaves None and re-dials, as clicking Grid left
    // Hide videos.
    fireEvent.click(screen.getByRole('radio', { name: 'Grid' }));
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    expect(localStorage.getItem('gawk:room-videos')).toBeNull();
  });

  it('a remembered None opens no media session at all, nor does a hidden mode stored before R86', async () => {
    localStorage.setItem('gawk:room-videos', 'off');
    await joinAs();
    await new Promise((r) => setTimeout(r, 20));
    expect(viewerSessions).toHaveLength(0);
    cleanup();
    roomSessions.length = 0;
    localStorage.clear();
    localStorage.setItem('gawk:room-mode', 'hidden');
    await joinAs();
    await new Promise((r) => setTimeout(r, 20));
    expect(viewerSessions).toHaveLength(0);
    expect(screen.getByText('You’re still in the room')).toBeTruthy();
  });
});

// R86 (docs/90): the What to show pill — All streams · Choose · None — and
// the keys. A hidden stream is an unmounted tile, so it has no media session.
describe('RoomScreen What to show', () => {
  const tileNumbers = () => screen.queryAllByTestId('room-tile').map((t) => t.getAttribute('data-broadcast-index'));
  const variants = () => screen.queryAllByTestId('room-tile').map((t) => t.getAttribute('data-variant'));
  const shift = (digit: string) =>
    fireEvent.keyDown(window, { key: { '1': '!', '2': '@', '3': '#', '4': '$' }[digit], code: `Digit${digit}`, shiftKey: true });
  const choose = () => {
    openWhatToShow();
    fireEvent.click(screen.getByRole('radio', { name: 'Choose' }));
  };

  it('offers All streams, Choose and None, and under Choose a checkbox per stream, all ticked', async () => {
    await joinAs();
    expect(screen.getByRole('button', { name: 'What to show: All streams' }).getAttribute('aria-expanded')).toBe('false');
    openWhatToShow();
    const pop = screen.getByRole('dialog', { name: 'What to show' });
    const group = within(pop).getByRole('radiogroup', { name: 'What to show' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(within(group).getByRole('radio', { name: 'All streams' })).toBe(radios[0]);
    expect(within(group).getByRole('radio', { name: 'Choose' })).toBe(radios[1]);
    expect(within(group).getByRole('radio', { name: 'None' })).toBe(radios[2]);
    expect(within(pop).queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'Choose' }));
    // The checkboxes are their own group, not members of the radiogroup.
    expect(within(group).queryAllByRole('checkbox')).toHaveLength(0);
    const streams = within(pop).getByRole('group', { name: 'Streams · 3 of 3 shown' });
    expect(within(streams).getAllByRole('checkbox')).toHaveLength(3);
    for (const name of ['alpha', 'bravo', 'charlie']) {
      expect((within(pop).getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(true);
    }
    expect(screen.getByRole('button', { name: 'What to show: 3 of 3' })).toBeTruthy();
    expect(within(pop).getByText('away')).toBeTruthy();
    expect(within(pop).getByText('Shift+1–4 hides or shows a stream')).toBeTruthy();
  });

  // Mobile review F11: a phone has no Shift key, so the popover leaves the
  // hint out on a touch screen.
  it('leaves the keyboard hint out on a touch screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await joinAs();
      openWhatToShow();
      const pop = screen.getByRole('dialog', { name: 'What to show' });
      expect(within(pop).queryByText('Shift+1–4 hides or shows a stream')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('unticking a stream closes its media session only; numbers stay the room’s', async () => {
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const created = viewerSessions.length;
    choose();
    fireEvent.click(screen.getByRole('checkbox', { name: 'bravo' }));
    expect(tileNumbers()).toEqual(['1', '3']);
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'CCCCCC']));
    // The others kept their sessions: nothing re-dialed.
    expect(viewerSessions).toHaveLength(created);
    expect(screen.getByRole('button', { name: 'What to show: 2 of 3' }).getAttribute('data-vis')).toBe('some');
    expect((screen.getByRole('checkbox', { name: 'bravo' }) as HTMLInputElement).checked).toBe(false);

    // Ticking it again dials it again.
    fireEvent.click(screen.getByRole('checkbox', { name: 'bravo' }));
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
  });

  it('Shift+number hides and shows; the plain number shows a hidden stream and focuses it (D7)', async () => {
    await joinAs();
    shift('2');
    expect(tileNumbers()).toEqual(['1', '3']);
    expect(screen.getByRole('button', { name: 'What to show: 2 of 3' })).toBeTruthy();
    // A peek and its undo leave the room as it was: All streams.
    shift('2');
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    expect(screen.getByRole('button', { name: 'What to show: All streams' })).toBeTruthy();
    shift('2');
    fireEvent.keyDown(window, { key: '2' });
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    expect(variants()).toEqual(['small', 'focus', 'small']);

    // Under None, a number brings that stream back and the rest as they were.
    shift('3');
    openWhatToShow();
    fireEvent.click(screen.getByRole('radio', { name: 'None' }));
    expect(tileNumbers()).toEqual([]);
    fireEvent.keyDown(window, { key: '1' });
    expect(tileNumbers()).toEqual(['1', '2']);
    expect(variants()).toEqual(['focus', 'small']);
  });

  it('Shift+number from All streams hides just that stream, not a set kept from before', async () => {
    await joinAs();
    choose();
    fireEvent.click(screen.getByRole('checkbox', { name: 'alpha' }));
    fireEvent.click(screen.getByRole('radio', { name: 'All streams' }));
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    shift('3');
    expect(tileNumbers()).toEqual(['1', '2']);
  });

  it('All streams keeps the set, and Choose brings it back', async () => {
    await joinAs();
    choose();
    fireEvent.click(screen.getByRole('checkbox', { name: 'bravo' }));
    fireEvent.click(screen.getByRole('radio', { name: 'All streams' }));
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    expect(screen.getByRole('button', { name: 'What to show: All streams' }).getAttribute('data-vis')).toBe('all');
    fireEvent.click(screen.getByRole('radio', { name: 'Choose' }));
    expect(tileNumbers()).toEqual(['1', '3']);
    // So does leaving None.
    fireEvent.click(screen.getByRole('radio', { name: 'None' }));
    fireEvent.keyDown(window, { key: '0' });
    expect(tileNumbers()).toEqual(['1', '3']);
  });

  it('a stream that joins later arrives shown', async () => {
    const room = await joinAs();
    shift('2');
    const base = state();
    act(() =>
      room.cbs.onState(
        state({ seq: 4, attachments: [...base.attachments, { broadcastId: 'DDDDDD', label: 'delta', live: true, viewerCount: 0 }] }),
      ),
    );
    expect(tileNumbers()).toEqual(['1', '3', '4']);
  });

  it('is remembered for the room: a rejoin opens no session for the hidden stream', async () => {
    await joinAs();
    shift('2');
    cleanup();
    roomSessions.length = 0;
    viewerSessions.length = 0;
    await joinAs();
    expect(tileNumbers()).toEqual(['1', '3']);
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'CCCCCC']));
    expect(viewerSessions.some((v) => v.id === 'BBBBBB')).toBe(false);

    // Another room starts on All streams.
    cleanup();
    roomSessions.length = 0;
    render(<RoomScreen code="ZZ9ZZ9" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ code: 'ZZ9ZZ9' })));
    expect(tileNumbers()).toEqual(['1', '2', '3']);
  });

  it('every stream unticked is a card that offers them back, never a black stage (D10)', async () => {
    await joinAs();
    choose();
    for (const name of ['alpha', 'bravo', 'charlie']) fireEvent.click(screen.getByRole('checkbox', { name }));
    expect(tileNumbers()).toEqual([]);
    await waitFor(() => expect(activeViewerIds()).toEqual([]));
    expect(screen.getByText('No streams chosen')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'What to show' })).toBeNull();
    // Choose… opens the popover on the checklist, and Escape from the card's
    // button, where the click left focus, closes it again.
    const chooseBtn = screen.getByRole('button', { name: 'Choose…' });
    fireEvent.click(chooseBtn);
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    fireEvent.keyDown(chooseBtn, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'What to show' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All streams' }));
    expect(tileNumbers()).toEqual(['1', '2', '3']);
  });

  it('Choose from None dials nothing until a stream is ticked', async () => {
    localStorage.setItem('gawk:room-videos', 'off');
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    expect(screen.getByText('No streams chosen')).toBeTruthy();
    for (const box of screen.getAllByRole('checkbox')) expect((box as HTMLInputElement).checked).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(viewerSessions).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox', { name: 'charlie' }));
    expect(tileNumbers()).toEqual(['3']);
    await waitFor(() => expect(activeViewerIds()).toEqual(['CCCCCC']));
    expect(viewerSessions).toHaveLength(1);
  });

  it('focus skips hidden streams, and showing one again does not take focus back (D9)', async () => {
    await joinAs();
    fireEvent.keyDown(window, { key: '1' });
    expect(variants()).toEqual(['focus', 'small', 'small']);
    shift('1');
    expect(tileNumbers()).toEqual(['2', '3']);
    expect(variants()).toEqual(['focus', 'small']);
    shift('1');
    expect(tileNumbers()).toEqual(['1', '2', '3']);
    expect(variants()).toEqual(['small', 'focus', 'small']);
  });

  it('moves focus nobody chose for good too, and a stream that left keeps its claim (D9)', async () => {
    localStorage.setItem('gawk:room-mode', 'focus');
    const room = await joinAs();
    expect(variants()).toEqual(['focus', 'small', 'small']);
    shift('1');
    expect(variants()).toEqual(['focus', 'small']);
    shift('1');
    expect(variants()).toEqual(['small', 'focus', 'small']);

    // Bravo, focused, drops out of a snapshot and comes back: focus returns.
    const full = state().attachments;
    act(() => room.cbs.onState(state({ seq: 4, attachments: [full[0], full[2]] })));
    expect(variants()).toEqual(['focus', 'small']);
    act(() => room.cbs.onState(state({ seq: 5 })));
    expect(variants()).toEqual(['small', 'focus', 'small']);
  });

  it('reads the room’s picks whatever the case of the code in the link', async () => {
    localStorage.setItem('gawk:room-picks', JSON.stringify([{ code: 'ab2cd3', choose: true, hidden: ['BBBBBB'] }]));
    await joinAs();
    expect(tileNumbers()).toEqual(['1', '3']);
  });

  it('leaves an Escape pressed in another layer to that layer', async () => {
    await joinAs();
    openWhatToShow();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit name' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'New name' }), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'What to show' })).toBeTruthy();
  });

  it('keeps the keys working while a checkbox in the popover has focus', async () => {
    await joinAs();
    choose();
    const bravo = screen.getByRole('checkbox', { name: 'bravo' });
    bravo.focus();
    fireEvent.keyDown(bravo, { key: '#', code: 'Digit3', shiftKey: true });
    expect(tileNumbers()).toEqual(['1', '2']);
  });

  it('a choice made before a mint’s first state is the new room’s', async () => {
    render(
      <RoomView
        target={{ kind: 'mint', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'mine' }}
        presetNickname="me"
        onLeave={() => {}}
      />,
    );
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    openWhatToShow();
    fireEvent.click(screen.getByRole('radio', { name: 'Choose' }));
    act(() => roomSessions[0].cbs.onState(state()));
    expect(screen.getByRole('button', { name: 'What to show: 3 of 3' })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('gawk:room-picks')!)).toEqual([{ code: 'ab2cd3', choose: true, hidden: [] }]);
  });

  it('closes on Escape back onto the pill, and on a press outside', async () => {
    await joinAs();
    openWhatToShow();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'What to show' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'What to show: All streams' }));
    openWhatToShow();
    fireEvent.pointerDown(screen.getByTestId('room-header'));
    expect(screen.queryByRole('dialog', { name: 'What to show' })).toBeNull();
  });
});

// R83 (docs/87): Fit, the layout that sizes each tile from its stream's
// decoded shape. jsdom has no ResizeObserver and no layout, so the stage's
// size is the window's (1024×768) through useElementSize's fallback.
describe('RoomScreen Fit layout', () => {
  afterEach(() => vi.unstubAllGlobals());

  const tiles = () => screen.getAllByTestId('room-tile');
  const tileOf = (label: string) => tiles().find((t) => t.textContent?.includes(label))!;
  const box = (t: HTMLElement) => ({
    x: parseFloat(t.style.left),
    y: parseFloat(t.style.top),
    w: parseFloat(t.style.width),
    h: parseFloat(t.style.height),
  });
  const frames = (id: string, width: number, height: number) => {
    const s = viewerSessions.filter((v) => v.id === id && !v.stopped).at(-1)!;
    act(() => s.cbs.onStats({ viewerCount: 1, framesCompleted: 5, frameWidth: width, frameHeight: height }));
  };

  // UX audit F10: a tile's own controls sit in its name row, not in the
  // stage corner just above the footer's master volume.
  it("a tile's pop-out sits in its name row, top-left", async () => {
    await joinAs();
    const a = tileOf('alpha');
    const link = within(a).getByRole('link', { name: 'Open alpha full-screen' });
    const name = within(a).getByText('alpha');
    expect(name.parentElement!.contains(link)).toBe(true);
  });

  // Mobile review F5: in Grid a tile's name sits on its picture, not in the
  // letterbox around it. The tile carries the frame's shape (--ar = h / w)
  // for the CSS that offsets the name by the letterbox.
  it('a tile carries its frame’s shape for the name’s placement', async () => {
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    frames('AAAAAA', 1920, 1080);
    expect(tileOf('alpha').style.getPropertyValue('--ar')).toBe(String(1080 / 1920));
  });

  it('the layout segment offers Grid, Fit and Focus, in that order', async () => {
    await joinAs();
    const seg = screen.getByRole('radiogroup', { name: 'Layout' });
    expect(within(seg).getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['Grid', 'Fit', 'Focus']);
  });

  it('Fit places every tile at its stream shape, persisted, without re-dialing', async () => {
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const created = viewerSessions.length;
    const before = tiles();
    fireEvent.click(screen.getByRole('radio', { name: 'Fit' }));
    expect(localStorage.getItem('gawk:room-mode')).toBe('fit');
    expect(localStorage.getItem('gawk:room-grid')).toBe('fit');
    // The same elements, moved: no tile remounted, no session re-dialed.
    expect(tiles()).toEqual(before);
    expect(tiles().map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);
    // Before any frame every tile counts as 16:9.
    for (const t of tiles()) expect(box(t).w / box(t).h).toBeCloseTo(16 / 9, 2);

    frames('AAAAAA', 3840, 1080);
    const a = tileOf('alpha');
    expect(a.getAttribute('data-frame-w')).toBe('3840');
    expect(a.getAttribute('data-frame-h')).toBe('1080');
    expect(box(a).w / box(a).h).toBeCloseTo(32 / 9, 2);
    for (const t of tiles()) {
      const b = box(t);
      expect(b.x).toBeGreaterThanOrEqual(-0.01);
      expect(b.y).toBeGreaterThanOrEqual(-0.01);
      expect(b.x + b.w).toBeLessThanOrEqual(1024.01);
      expect(b.y + b.h).toBeLessThanOrEqual(768.01);
    }

    fireEvent.click(screen.getByRole('radio', { name: 'Focus' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Grid' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Fit' }));
    expect(tiles()).toEqual(before);
    await act(async () => {});
    expect(viewerSessions).toHaveLength(created);
    // Grid's tiles carry no Fit box.
    fireEvent.click(screen.getByRole('radio', { name: 'Grid' }));
    expect(tiles()[0].style.left).toBe('');
  });

  it('ignores a shape change under 2 % and follows a larger one', async () => {
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    frames('AAAAAA', 1920, 1080);
    const first = box(tileOf('alpha'));
    frames('AAAAAA', 1940, 1080); // +1 %
    expect(box(tileOf('alpha'))).toEqual(first);
    frames('AAAAAA', 2560, 1080);
    expect(box(tileOf('alpha')).w / box(tileOf('alpha')).h).toBeCloseTo(2560 / 1080, 2);
  });

  it('keeps a stream shape across the tile retry that remounts its session', async () => {
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    frames('AAAAAA', 3840, 1080);
    const s = viewerSessions.find((v) => v.id === 'AAAAAA')!;
    act(() => s.cbs.onError(new Error('gone')));
    fireEvent.click(within(tileOf('alpha')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(viewerSessions.filter((v) => v.id === 'AAAAAA')).toHaveLength(2));
    // The new session has no frames yet; the room still knows the shape.
    expect(tileOf('alpha').getAttribute('data-frame-w')).toBeNull();
    expect(box(tileOf('alpha')).w / box(tileOf('alpha')).h).toBeCloseTo(32 / 9, 2);
  });

  it('steps the chrome of a tile inside a band clear of it, by how far it reaches in', async () => {
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    // Three 32:9 streams on 1024×768 stack in one column and fill its width.
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    for (const id of ['AAAAAA', 'BBBBBB', 'CCCCCC']) frames(id, 3840, 1080);
    const [t1, t2, t3] = tiles();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    expect(t1.getAttribute('data-edge-top')).toBe('true');
    expect(parseFloat(t1.style.getPropertyValue('--edge-top'))).toBeCloseTo(Math.max(0.6 * rem, 4.5 * rem - box(t1).y), 3);
    expect(t2.getAttribute('data-edge-top')).toBeNull();
    expect(t2.getAttribute('data-edge-bottom')).toBeNull();
    expect(t3.getAttribute('data-edge-bottom')).toBe('true');
    const below = 768 - (box(t3).y + box(t3).h);
    expect(parseFloat(t3.style.getPropertyValue('--edge-bottom'))).toBeCloseTo(Math.max(0.6 * rem, 4 * rem - below), 3);
  });

  it('re-lays out on a resize without remounting a tile', async () => {
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    const before = tiles();
    const wide = box(before[0]);
    const { innerWidth, innerHeight } = window;
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1000 });
      act(() => void window.dispatchEvent(new Event('resize')));
      expect(tiles()).toEqual(before);
      expect(box(tiles()[0])).not.toEqual(wide);
      for (const t of tiles()) expect(box(t).x + box(t).w).toBeLessThanOrEqual(600.01);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: innerHeight });
    }
  });

  it('measures the stage with a ResizeObserver where there is one', async () => {
    const observers: { cb: ResizeObserverCallback; el?: Element }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) {
          this.cb = cb;
          observers.push({ cb });
        }
        observe(el: Element) {
          observers[observers.length - 1].el = el;
        }
        disconnect() {}
      },
    );
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    await waitFor(() => expect(observers.length).toBeGreaterThan(0));
    const o = observers.at(-1)!;
    act(() => o.cb([{ contentRect: { width: 1920, height: 1080 } } as ResizeObserverEntry], {} as ResizeObserver));
    // Three 16:9 tiles on 1920×1080: the best layout reaches past 1024.
    expect(Math.max(...tiles().map((t) => box(t).x + box(t).w))).toBeGreaterThan(1024);
  });

  it('0 returns to the last all-POV mode, also after a reload made in focus', async () => {
    await joinAs();
    fireEvent.click(screen.getByRole('radio', { name: 'Fit' }));
    fireEvent.keyDown(window, { key: '2' });
    expect(localStorage.getItem('gawk:room-mode')).toBe('focus');
    fireEvent.keyDown(window, { key: '0' });
    expect(screen.getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');

    cleanup();
    roomSessions.length = 0;
    localStorage.setItem('gawk:room-mode', 'focus');
    await joinAs();
    fireEvent.keyDown(window, { key: '0' });
    expect(screen.getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
  });

  it('a hidden mode stored before R86 comes back from None on the last all-POV mode', async () => {
    localStorage.setItem('gawk:room-grid', 'fit');
    localStorage.setItem('gawk:room-mode', 'hidden');
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'All streams' }));
    expect(screen.getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
    expect(tiles()).toHaveLength(3);
  });

  it("the broadcaster's own preview tile takes the shape of its local video", async () => {
    localStorage.setItem('gawk:room-mode', 'fit');
    const preview = { getTracks: () => [] } as unknown as MediaStream;
    render(
      <RoomView
        target={{ kind: 'mint', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'mine' }}
        presetNickname="me"
        own={{ broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), attachEpoch: 0, preview, onDetach: () => {} }}
        onLeave={() => {}}
      />,
    );
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK })));
    const video = screen.getByTestId('own-preview') as HTMLVideoElement;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 5120 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1440 });
    act(() => void video.dispatchEvent(new Event('resize')));
    const own = tiles().find((t) => t.getAttribute('data-own') === 'true')!;
    expect(own.getAttribute('data-frame-w')).toBe('5120');
    expect(box(own).w / box(own).h).toBeCloseTo(32 / 9, 2);
  });

  // A phone lays out Grid and Fit as a desktop does. They used to fall back
  // to Focus below 720 px, a v1 allowance (docs/44) no one had measured; a
  // portrait phone stacks the streams instead (gridShape). Only a room with
  // cameras keeps its Focus phone call (docs/93 CM6, RoomScreen.call.test).
  it('a phone lays out Fit and Grid too, with the layout switch', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    localStorage.setItem('gawk:room-mode', 'fit');
    await joinAs();
    expect(tiles().map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);
    const seg = screen.getByRole('radiogroup', { name: 'Layout' });
    fireEvent.click(within(seg).getByRole('radio', { name: 'Grid' }));
    expect(tiles().map((t) => t.getAttribute('data-variant'))).toEqual(['grid', 'grid', 'grid']);
    fireEvent.click(within(seg).getByRole('radio', { name: 'Focus' }));
    expect(tiles().map((t) => t.getAttribute('data-variant'))).toEqual(['focus', 'small', 'small']);
  });

  // Mobile review F8: a guest's Leave lands on the landing page with a way
  // back into the room.
  it('a guest’s Leave leaves a rejoin note', async () => {
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(JSON.parse(sessionStorage.getItem('gawk:left') ?? 'null')).toMatchObject({ kind: 'room', code: 'AB2CD3', href: '#/room/AB2CD3' });
  });

  // Mobile review F5: Grid on a portrait phone left names floating in the
  // letterbox; with nothing saved a portrait phone starts in Fit.
  it('a portrait phone starts in Fit when no layout is saved', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY || query === PORTRAIT_PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await joinAs();
      const seg = screen.getByRole('radiogroup', { name: 'Layout' });
      expect(within(seg).getByRole('radio', { name: 'Fit' }).getAttribute('aria-checked')).toBe('true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F4: a phone on its side takes the phone's controls.
  it('a phone in landscape picks the quality from ⋮ too', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === LANDSCAPE_PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await joinAs();
      expect(screen.queryByRole('button', { name: /^Playback quality/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      expect(screen.getByRole('menuitem', { name: /^Quality…/ })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // Mobile review F7 and F9: on a touch phone ⋮ is a sheet without Leave
  // (the footer's own), and the room's code chip shares its link.
  it('on a touch phone ⋮ is a sheet and the code chip shares', async () => {
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY || query === TOUCH_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await joinAs();
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      const menu = screen.getByRole('menu');
      expect(menu.getAttribute('data-sheet')).toBe('true');
      expect(within(menu).queryByRole('menuitem', { name: 'Leave' })).toBeNull();
      fireEvent.keyDown(menu, { key: 'Escape' });
      fireEvent.click(screen.getByTestId('room-code'));
      expect(share).toHaveBeenCalledTimes(1);
      expect((share.mock.calls[0] as unknown as [ShareData])[0].url).toContain('AB2CD3');
    } finally {
      delete (navigator as unknown as { share?: unknown }).share;
      vi.unstubAllGlobals();
    }
  });

  // UX audit F16: a phone's footer has no width for the quality pill (it
  // showed "B…"), so the preset is in ⋮ there, as on the viewer.
  it('a phone picks the quality from ⋮, not a footer pill', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await joinAs();
    expect(screen.queryByRole('button', { name: /^Playback quality/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Quality…/ }));
    const presets = screen.getAllByRole('menuitemradio').map((m) => m.textContent);
    expect(presets.length).toBeGreaterThan(1);
    expect(screen.getByRole('menuitemradio', { name: /^Balanced/ }).getAttribute('aria-checked')).toBe('true');
  });
});

// BUGS.md "Room tile stays offline after its viewer session gives up": a
// ViewerSession never re-dials once it has given up, so the tile re-creates
// it — with a new canvas, since a canvas transfers to the worker only once —
// when its attachment comes back live, or on a tap of Retry. A relay that
// keeps refusing, or an attachment that flaps, is retried on a bounded,
// growing schedule, never in a tight loop.
describe('RoomScreen tile retry after the session gives up', () => {
  afterEach(() => vi.useRealTimers());

  const tileOf = (label: string) => screen.getAllByTestId('room-tile').find((t) => t.textContent?.includes(label))!;
  const sessionsFor = (id: string) => viewerSessions.filter((v) => v.id === id);
  const live = (id: string, isLive: boolean) =>
    state({
      seq: 4,
      attachments: state().attachments.map((a) => (a.broadcastId === id ? { ...a, live: isLive } : a)),
    });

  it('an attachment that comes back live after the session gave up gets a new session on a new canvas', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const room = await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    act(() => room.cbs.onState(live('AAAAAA', false)));
    const first = sessionsFor('AAAAAA')[0];
    const canvas = tileOf('alpha').querySelector('canvas');
    expect(canvas).toBeTruthy();
    // The reconnect budget runs out while the broadcaster is away.
    act(() => first.cbs.onError(new Error('reconnect budget spent')));
    // Away: nothing re-dials, however long.
    await act(async () => void vi.advanceTimersByTime(10 * 60_000));
    expect(sessionsFor('AAAAAA')).toHaveLength(1);

    act(() => room.cbs.onState(live('AAAAAA', true)));
    expect(within(tileOf('alpha')).getByText('This stream is offline right now.')).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(TILE_RETRY_DELAYS_MS[0]));
    await waitFor(() => expect(sessionsFor('AAAAAA')).toHaveLength(2));
    expect(first.stopped).toBe(true);
    expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']);
    const fresh = tileOf('alpha').querySelector('canvas');
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(canvas);
    expect(within(tileOf('alpha')).queryByText('This stream is offline right now.')).toBeNull();
  });

  it('Retry on an offline tile re-dials at once', async () => {
    viewerState.refuse.add('AAAAAA');
    await joinAs();
    const tile = () => tileOf('alpha');
    await waitFor(() => expect(within(tile()).getByText('This stream is offline right now.')).toBeTruthy());
    const canvas = tile().querySelector('canvas');
    viewerState.refuse.clear();
    fireEvent.click(within(tile()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(sessionsFor('AAAAAA')).toHaveLength(2));
    expect(tile().querySelector('canvas')).not.toBe(canvas);
    await waitFor(() => expect(within(tile()).queryByText('This stream is offline right now.')).toBeNull());
    expect(within(tile()).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a relay that keeps refusing a live attachment is retried a bounded number of times, then waits for a tap', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    viewerState.refuse.add('AAAAAA');
    await joinAs();
    await waitFor(() => expect(within(tileOf('alpha')).getByText('This stream is offline right now.')).toBeTruthy());
    // The first retry waits its delay — never an immediate re-dial.
    expect(sessionsFor('AAAAAA')).toHaveLength(1);
    for (let i = 0; i < 60; i++) await act(async () => void vi.advanceTimersByTime(10_000));
    expect(sessionsFor('AAAAAA')).toHaveLength(1 + TILE_AUTO_RETRIES);
    // The tap is still there.
    fireEvent.click(within(tileOf('alpha')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(sessionsFor('AAAAAA')).toHaveLength(2 + TILE_AUTO_RETRIES));
  });

  it('a flapping attachment against a refusing relay re-dials on a growing schedule, not on every flip', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    viewerState.refuse.add('AAAAAA');
    const room = await joinAs();
    await waitFor(() => expect(within(tileOf('alpha')).getByText('This stream is offline right now.')).toBeTruthy());
    // A minute of away/live flips, live long enough each time for the
    // shortest delay to elapse.
    for (let i = 0; i < 20; i++) {
      act(() => room.cbs.onState(live('AAAAAA', false)));
      await act(async () => void vi.advanceTimersByTime(500));
      act(() => room.cbs.onState(live('AAAAAA', true)));
      await act(async () => void vi.advanceTimersByTime(2_500));
    }
    // 20 flips; far fewer dials.
    expect(sessionsFor('AAAAAA').length).toBeLessThanOrEqual(3);
  }, 20_000);
});

// Below the narrow breakpoint the footer used to hide the master slider
// outright (display: none), leaving only Mute all.
describe('RoomScreen master volume on a narrow window', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the master volume adjustable from the footer', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await joinAs();
    const btn = screen.getByRole('button', { name: 'Master volume: 100%' });
    fireEvent.click(btn);
    const slider = screen.getByRole('slider', { name: 'Master volume' });
    fireEvent.change(slider, { target: { value: '0.4' } });
    expect(btn.getAttribute('aria-label')).toBe('Master volume: 40%');
    fireEvent.click(screen.getByRole('button', { name: 'Mute all' }));
    expect(btn.getAttribute('aria-label')).toBe('Master volume: muted');
  });

  it('remembers the master volume across page loads', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'Master volume: 100%' }));
    fireEvent.change(screen.getByRole('slider', { name: 'Master volume' }), { target: { value: '0.4' } });
    expect(localStorage.getItem('gawk:room-master-volume')).toBe('0.4');
    cleanup();
    roomSessions.length = 0;
    await joinAs();
    expect(screen.getByRole('button', { name: 'Master volume: 40%' })).toBeTruthy();
  });

  it('remembers Mute all across page loads', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === NARROW_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'Master volume: 100%' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mute all' }));
    expect(localStorage.getItem('gawk:room-master-muted')).toBe('1');
    cleanup();
    roomSessions.length = 0;
    await joinAs();
    expect(screen.getByRole('button', { name: 'Master volume: muted' })).toBeTruthy();
  });
});

describe('RoomScreen people-and-chat panel', () => {
  // P3 (F9): Esc closes the panel, as it does every panel.
  it('Escape closes the people panel', async () => {
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.getByRole('complementary', { name: 'People and chat' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'People and chat' })).toBeNull();
  });

  it('renders the roster and streams from the RoomState; sharing lives on the header chip, not here', async () => {
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    const panel = screen.getByRole('complementary', { name: 'People and chat' });
    expect(panel).toBeTruthy();
    expect(screen.getAllByTestId('stream-row')).toHaveLength(3);
    expect(screen.getAllByTestId('person-row')).toHaveLength(2);
    // P3: "you" is the one You chip everywhere, not "(you)" text.
    const me = screen.getAllByTestId('person-row').find((r) => r.textContent?.includes('me'))!;
    expect(within(me).getByText('You')).toBeTruthy();
    expect(panel.textContent).not.toContain('(you)');
    expect(screen.getByText('alpha-streamer')).toBeTruthy();
    expect(screen.getByText('streaming')).toBeTruthy();
    // Chat is reserved: absent until the relay advertises the capability.
    expect(screen.queryByText('Chat')).toBeNull();
    // No copy buttons in the panel: the header's code
    // chip copies the link, the More menu keeps both copies.
    expect(within(panel).queryByRole('button', { name: /Copy room/ })).toBeNull();
    // Not the creator: no detach, no end room.
    expect(screen.queryByRole('button', { name: /^Detach/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /End room/ })).toBeNull();
  });

  it('the header code chip is the copy: click it and the room link is copied, the note riding the toast', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await joinAs();
    // One copy control in the header, and it is the chip showing the code
    // (the separate copy-link icon beside the panel toggle is gone).
    const chip = screen.getByRole('button', { name: /^Copy link: Room / });
    expect(chip.textContent).toContain('AB2CD3');
    expect(chip.getAttribute('title')).toBe('Room code');
    fireEvent.click(chip);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]).toEqual([expect.stringMatching(/#\/room\/AB2CD3$/)]);
    // The code-visibility note shows at the moment of sharing.
    await waitFor(() => expect(screen.getByText(/Room link copied/)).toBeTruthy());
    expect(screen.getByText(/can also see the codes of the streams/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('a static room’s chip shows its slug and copies its link too', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<RoomScreen code="devroom" />);
    fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ flags: ROOM_STATE_FLAG_ATTACH_OK, code: 'devroom' })));
    const chip = screen.getByRole('button', { name: /^Copy link: Room / });
    expect(chip.textContent).toContain('devroom');
    fireEvent.click(chip);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/#\/room\/devroom$/)));
  });

  it('the creator sees detach and end room; ending asks first, and only the confirm sends it', async () => {
    const room = await joinAs('tuhis', { flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR });
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Detach bravo' }));
    expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'BBBBBB' });
    fireEvent.click(screen.getByRole('button', { name: 'End room…' }));
    expect(room.sent).not.toContainEqual({ kind: 'end' });
    expect(screen.getByText('End the room for everyone?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('End the room for everyone?')).toBeNull();
    expect(room.sent).not.toContainEqual({ kind: 'end' });
    fireEvent.click(screen.getByRole('button', { name: 'End room…' }));
    fireEvent.click(screen.getByRole('button', { name: 'End room' }));
    expect(room.sent).toContainEqual({ kind: 'end' });
  });

  it('a creator watching from a tab (a native "Open room view") is not offered "start streaming here"', async () => {
    // The creator flag only arrives with the creator token, and a tab that
    // holds it without a broadcast of its own is the native app's room view:
    // that person already streams from the app. Neither the empty-room card
    // nor the panel offers a second, browser stream.
    await joinAs('tuhis', { flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR, attachments: [] });
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.queryByRole('button', { name: 'Start streaming here' })).toBeNull();
    // End room stays: that is what the creator token is for.
    expect(screen.getByRole('button', { name: 'End room…' })).toBeTruthy();
  });

  it('the creator sees a Creator chip whose help says what the role can and cannot do', async () => {
    await joinAs('tuhis', { flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR });
    const chip = screen.getByRole('button', { name: 'Creator' });
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const help = screen.getByRole('dialog', { name: 'Your role in this room' });
    expect(help.textContent).toContain('You created this room');
    expect(help.textContent).toContain('Remove any stream');
    expect(help.textContent).toContain('End the room for everyone');
    // Honest about the limit: streams, not people.
    expect(help.textContent).toContain('can’t remove people');
    // Escape and a second click both close it.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Your role in this room' })).toBeNull();
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect(screen.queryByRole('dialog', { name: 'Your role in this room' })).toBeNull();
  });

  it('a participant without the creator token sees no Creator chip', async () => {
    await joinAs();
    expect(screen.queryByRole('button', { name: 'Creator' })).toBeNull();
  });

  it('End room from the More menu opens the panel on the same confirm instead of ending at once', async () => {
    const room = await joinAs('tuhis', { flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR });
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'End room…' }));
    expect(room.sent).not.toContainEqual({ kind: 'end' });
    expect(screen.getByRole('complementary', { name: 'People and chat' })).toBeTruthy();
    expect(screen.getByText('End the room for everyone?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End room' }));
    expect(room.sent).toContainEqual({ kind: 'end' });
  });

  it('editing the nickname sends SetNickname and remembers it', async () => {
    const room = await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit name' }));
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(room.sent).toContainEqual({ kind: 'nick', nickname: 'renamed' });
    expect(localStorage.getItem('gawk:nickname')).toBe('renamed');
  });

  it('a nickname changed while the first join is connecting reaches the relay', async () => {
    localStorage.setItem('gawk:nickname', 'old');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    fireEvent.contextMenu(document.querySelector('[data-status]')!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change name…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(roomSessions[0].sent).toContainEqual({ kind: 'nick', nickname: 'new' });
  });

  it('presetNickname skips the prompt: a string dials with it, null joins as a guest', async () => {
    const target = { kind: 'join', code: 'AB2CD3' } as const;
    const { unmount } = render(<RoomView target={target} presetNickname="handed" />);
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(roomSessions[0].opts.nickname).toBe('handed');
    unmount();
    useRoomStore.getState().reset();
    render(<RoomView target={target} presetNickname={null} />);
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.nickname).toBe('');
  });

  // A name typed on the broadcaster page is bounded in characters there, but
  // the wire limits are bytes: 20 × 'ä' is 40.
  it('bounds a handed-in name to the wire limits before it reaches the relay', async () => {
    const name = 'ä'.repeat(20);
    const own = {
      broadcastId: 'AAAAAA',
      resumeTokenHex: 'b'.repeat(32),
      label: name,
      attachEpoch: 0,
      preview: null,
      onDetach: () => {},
    };
    render(<RoomView target={{ kind: 'join', code: 'AB2CD3' }} own={own} presetNickname={name} onLeave={() => {}} />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ attachments: [] })));
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    expect(bytes(room.opts.nickname)).toBeLessThanOrEqual(32);
    const attach = room.sent.find((c) => (c as { kind: string }).kind === 'attach') as { label: string };
    expect(bytes(attach.label)).toBeLessThanOrEqual(32);
  });
});

describe('RoomScreen relay states', () => {
  it('room ended (4007) shows the reason card and leaves the media alone', async () => {
    const room = await joinAs();
    act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    act(() => room.cbs.onEnded(ROOM_END_REASON_CREATOR));
    expect(screen.getByText('Room ended')).toBeTruthy();
    expect(screen.getByText('The room was ended by its creator.')).toBeTruthy();
  });

  it('reconnecting shows the pill with the relay note', async () => {
    const room = await joinAs();
    act(() => room.cbs.onReconnecting({ attempt: 1, delayMs: 100, reason: 'reset', closeCode: null }));
    expect(screen.getByText('Reconnecting to the room…')).toBeTruthy();
    act(() => room.cbs.onReconnecting({ attempt: 2, delayMs: 100, reason: 'drain', closeCode: 4002 }));
    expect(screen.getByText(/Room server is updating/)).toBeTruthy();
  });

  // The control session and the media sessions are independent: a room
  // reconnect (a relay rollout drains it) must not cut anyone's video.
  it('a control-session reconnect keeps every tile and its media session', async () => {
    const room = await joinAs();
    await waitFor(() => expect(activeViewerIds()).toHaveLength(3));
    const created = viewerSessions.length;
    act(() => room.cbs.onReconnecting({ attempt: 1, delayMs: 0, reason: 'drain', closeCode: 4002 }));
    expect(screen.getAllByTestId('room-tile')).toHaveLength(3);
    act(() => room.cbs.onState(state()));
    expect(viewerSessions).toHaveLength(created);
    expect(activeViewerIds()).toHaveLength(3);
  });

  it('entering another room shows nothing of the previous one', async () => {
    const room = await joinAs();
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'BBBBBB' },
        reason: ROOM_DETACH_REASON_CREATOR,
      }),
    );
    cleanup();
    viewerSessions.length = 0;

    render(<RoomScreen code="XY2ZW3" />);
    expect(viewerSessions).toHaveLength(0);
    expect(screen.queryByTestId('room-tile')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('an attachment removal drops the tile and toasts', async () => {
    const room = await joinAs();
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'BBBBBB' },
        reason: ROOM_DETACH_REASON_CREATOR,
      }),
    );
    expect(screen.getAllByTestId('room-tile')).toHaveLength(2);
    expect(screen.getByRole('status').textContent).toContain('bravo’s stream was removed by the room’s creator');
  });

  it('a rejected command toasts once', async () => {
    const room = await joinAs();
    act(() =>
      room.cbs.onEvent({
        seq: 3,
        kind: ROOM_EVENT_COMMAND_REJECTED,
        command: ROOM_COMMAND_ATTACH,
        reason: ROOM_REJECT_LIMIT,
        message: '',
      }),
    );
    expect(screen.getByRole('status').textContent).toContain('the room is at its limit');
    expect(useRoomStore.getState().lastRejection).toBeNull();
  });

  it('a first-dial refusal reads "not found or refused"; full and wrong key have their own cards', async () => {
    roomState.failStartWith = { kind: 'refused', message: 'Room not found or refused' };
    localStorage.setItem('gawk:nickname', 'tuhis');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(screen.getByText('Room not found or refused')).toBeTruthy());
    cleanup();

    localStorage.setItem('gawk:nickname', 'tuhis');
    roomState.failStartWith = null;
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    act(() => roomSessions[1].cbs.onError({ kind: 'full', message: 'The room is full' }));
    expect(screen.getByText('Room full')).toBeTruthy();
    cleanup();

    render(<RoomScreen code="TuhisRoom" />);
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    act(() => roomSessions[2].cbs.onError({ kind: 'forbidden', message: 'refused' }));
    expect(screen.getByText('Wrong room key')).toBeTruthy();
  });

  it('leave goes home and stops the control session', async () => {
    const room = await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(window.location.hash).toBe('#/');
    // A viewer brought no stream, so there is nothing to detach.
    expect(room.sent).not.toContainEqual(expect.objectContaining({ kind: 'detach' }));
    cleanup();
    expect(room.stopped).toBe(true);
  });
});

// main.tsx renders <StrictMode>, which mounts, cleans up and remounts every
// effect in development. A mint that reached the relay twice was refused the
// second time ("broadcast is in another room").
describe('RoomView under StrictMode', () => {
  it('dials the room once', async () => {
    render(
      <StrictMode>
        <RoomView
          target={{ kind: 'mint', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'mine' }}
          presetNickname="tuhis"
          onLeave={() => {}}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(roomSessions.filter((s) => !s.stopped)).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(roomSessions).toHaveLength(1);
  });
});

describe('RoomView with an own broadcast (RM5)', () => {
  it('attaches on join, shows the own tile and no self-subscribe, and detach from the panel sends the command', async () => {
    localStorage.setItem('gawk:nickname', 'tuhis');
    const onDetach = vi.fn();
    const preview = { getTracks: () => [] } as unknown as MediaStream;
    render(
      <RoomView
        target={{ kind: 'mint', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'mine' }}
        own={{
          broadcastId: 'AAAAAA',
          resumeTokenHex: 'b'.repeat(32),
          attachEpoch: 0,
          preview,
          onDetach,
        }}
        onLeave={() => {}}
      />,
    );
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    expect(room.opts.target).toMatchObject({ kind: 'mint', broadcastId: 'AAAAAA' });
    act(() => room.cbs.onState(state({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK })));
    // The stream is labelled with the nickname the relay gave us, nothing else.
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'me' });

    const ownTile = screen.getAllByTestId('room-tile').find((t) => t.getAttribute('data-own') === 'true');
    expect(ownTile).toBeTruthy();
    expect(screen.getByTestId('own-preview')).toBeTruthy();
    // The own broadcast is painted from the local preview: only the OTHER
    // two POVs get a /subscribe session.
    await waitFor(() => expect(activeViewerIds()).toEqual(['BBBBBB', 'CCCCCC']));

    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Detach alpha' }));
    expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'AAAAAA' });
    expect(onDetach).toHaveBeenCalled();
  });

  // The stream's label is the participant's nickname, always (2026-10-03):
  // the relay refreshes an attachment's label on a re-sent Attach.
  it('labels the own stream with the nickname and relabels it on every rename', async () => {
    localStorage.setItem('gawk:nickname', 'tuhis');
    render(
      <RoomView
        target={{ kind: 'join', code: 'AB2CD3' }}
        own={{
          broadcastId: 'AAAAAA',
          resumeTokenHex: 'b'.repeat(32),
          attachEpoch: 0,
          preview: null,
          onDetach: () => {},
        }}
        onLeave={() => {}}
      />,
    );
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    const attachLabels = () =>
      room.sent.filter((c) => (c as { kind: string }).kind === 'attach').map((c) => (c as { label: string }).label);
    const me = (nickname: string) => ({ id: 7, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname, identity: '' });

    // The relay's name for us, which may carry its de-duplicating suffix.
    act(() => room.cbs.onState(state({ attachments: [], participants: [me('tuhis (2)')] })));
    expect(attachLabels()).toEqual(['tuhis (2)']);

    // A rename from the menu re-labels the stream at once...
    fireEvent.contextMenu(document.querySelector('[data-status]')!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change name…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(room.sent).toContainEqual({ kind: 'nick', nickname: 'renamed' });
    // ...and once more when the relay's answer differs from what we asked.
    act(() => room.cbs.onState(state({ attachments: [], participants: [me('renamed (2)')] })));
    expect(attachLabels().at(-1)).toBe('renamed (2)');
  });

  // A broadcaster in a room, joined to someone else's (or its own) room.
  const ownPreview = { getTracks: () => [] } as unknown as MediaStream;
  const ownView = (onLeave: () => void) => (
    <RoomView
      target={{ kind: 'join', code: 'AB2CD3' }}
      own={{
        broadcastId: 'AAAAAA',
        resumeTokenHex: 'b'.repeat(32),
        attachEpoch: 0,
        preview: ownPreview,
        onDetach: () => {},
      }}
      onLeave={onLeave}
    />
  );
  function renderOwn(onLeave: () => void) {
    localStorage.setItem('gawk:nickname', 'tuhis');
    return render(ownView(onLeave));
  }

  // The relay keeps an attachment across a session end (a reload must not
  // detach — docs/44 §4.4), so a leave that only closed the session left the
  // stream playing in the room. Detach is sent first, and the session closes
  // once the relay has taken the stream out: closing it right away would drop
  // the queued command with it.
  it('leaving takes your stream out of the room first, and leaves once the relay confirms', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state()));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'AAAAAA' });
    expect(onLeave).not.toHaveBeenCalled();
    // A second click while waiting sends nothing more.
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(room.sent.filter((c) => (c as { kind: string }).kind === 'detach')).toHaveLength(1);
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'AAAAAA' },
        reason: ROOM_DETACH_REASON_PUBLISHER,
      }),
    );
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('leaving does not wait forever on a relay that never confirms the detach', async () => {
    const onLeave = vi.fn();
    const { rerender } = renderOwn(() => onLeave());
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state()));
    vi.useFakeTimers();
    try {
      // The More menu's Leave room is the same leave.
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Leave' }));
      expect(room.sent).toContainEqual({ kind: 'detach', broadcastId: 'AAAAAA' });
      act(() => vi.advanceTimersByTime(LEAVE_DETACH_TIMEOUT_MS / 2));
      // The broadcaster page re-renders all the time (its stats) with a fresh
      // onLeave each time; that must not restart the wait.
      rerender(ownView(() => onLeave()));
      act(() => vi.advanceTimersByTime(LEAVE_DETACH_TIMEOUT_MS / 2 - 1));
      expect(onLeave).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(onLeave).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a broadcaster whose stream is not in the room leaves at once, with nothing to detach', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ attachments: state().attachments.filter((a) => a.broadcastId !== 'AAAAAA') })));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(room.sent).not.toContainEqual({ kind: 'detach', broadcastId: 'AAAAAA' });
  });

  it('ending the room yourself goes straight back to the broadcast — no card to dismiss', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK })));
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'End room…' }));
    fireEvent.click(screen.getByRole('button', { name: 'End room' }));
    expect(onLeave).not.toHaveBeenCalled();
    act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    act(() => room.cbs.onEnded(ROOM_END_REASON_CREATOR));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  // The broadcaster page hands a fresh onLeave on every render: once the
  // room has ended at our request, a re-render must not leave again
  // (CODE-REVIEW.md: effects that act fire on the event, not on a recreated
  // callback).
  it('ending the room yourself leaves once, however often the page re-renders after', async () => {
    const onLeave = vi.fn();
    const { rerender } = renderOwn(() => onLeave());
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK })));
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'End room…' }));
    fireEvent.click(screen.getByRole('button', { name: 'End room' }));
    act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    act(() => room.cbs.onEnded(ROOM_END_REASON_CREATOR));
    expect(onLeave).toHaveBeenCalledTimes(1);
    rerender(ownView(() => onLeave()));
    rerender(ownView(() => onLeave()));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('a room someone else ended says so, says the stream is still live, and returns on acknowledge', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state()));
    act(() => room.cbs.onEvent({ seq: 4, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }));
    act(() => room.cbs.onEnded(ROOM_END_REASON_CREATOR));
    expect(screen.getByText('Room ended')).toBeTruthy();
    expect(screen.getByText(/ended by its creator/)).toBeTruthy();
    expect(screen.getByText(/Your stream is still live/)).toBeTruthy();
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to my stream' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('the creator removing YOUR stream is a card, not a toast, and acknowledging it leaves the room', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state()));
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'AAAAAA' },
        reason: ROOM_DETACH_REASON_CREATOR,
      }),
    );
    expect(screen.getByText('Your stream was removed from the room')).toBeTruthy();
    expect(screen.getByText(/Your stream is still live/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    expect(onLeave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to my stream' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it('someone else’s stream being removed is still just a toast', async () => {
    const onLeave = vi.fn();
    renderOwn(onLeave);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state()));
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'BBBBBB' },
        reason: ROOM_DETACH_REASON_CREATOR,
      }),
    );
    expect(screen.getByRole('status').textContent).toContain('bravo’s stream was removed by the room’s creator');
    expect(screen.queryByText('Your stream was removed from the room')).toBeNull();
  });
});

describe('a gated static room that refused the attach grant (D8)', () => {
  // The relay clears ATTACH_OK for a participant who brought no
  // attach secret, the attach effect is guarded on that flag, so no Attach
  // command is sent and no CommandRejected ever comes back. The state has to
  // speak for itself.
  const ownBroadcast = {
    broadcastId: 'AAAAAA',
    resumeTokenHex: 'b'.repeat(32),
    attachEpoch: 0,
    preview: null,
    onDetach: () => {},
  };
  const renderOwn = () =>
    render(
      <RoomView target={{ kind: 'join', code: 'AB2CD3' }} own={ownBroadcast} presetNickname="tuhis" onLeave={() => {}} />,
    );

  const enterSecret = (secret: string) => {
    fireEvent.change(screen.getByLabelText('Attach secret'), { target: { value: secret } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
  };

  it('the secret is presented in the session there is: a wrong one stays in the prompt, the right one attaches', async () => {
    let answer: (a: 'ok' | 'wrong') => void = () => {};
    roomState.answerSecret = () => new Promise((r) => (answer = r));
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ flags: 0, attachments: [] })));
    fireEvent.click(screen.getByRole('button', { name: 'Enter the secret' }));
    enterSecret('typo');
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();
    await act(async () => answer('wrong'));
    expect(screen.getByRole('alert').textContent).toMatch(/That secret didn’t work/);

    enterSecret('hunter2');
    await act(async () => {
      room.cbs.onState(state({ flags: ROOM_STATE_FLAG_ATTACH_OK, attachments: [] }));
      room.cbs.onSecretAccepted('hunter2');
      answer('ok');
    });
    expect(screen.queryByLabelText('Attach secret')).toBeNull();
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'me' });
    expect(roomSessions).toHaveLength(1);
    expect(room.stopped).toBe(false);
    expect(JSON.parse(sessionStorage.getItem('gawk:room-grant:ab2cd3') ?? 'null')).toEqual({ kind: 'attach', secret: 'hunter2' });
  });

  it('a yes after the wait was given up closes the prompt', async () => {
    roomState.answerSecret = async () => 'unavailable';
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ flags: 0, attachments: [] })));
    fireEvent.click(screen.getByRole('button', { name: 'Enter the secret' }));
    enterSecret('hunter2');
    await act(async () => {});
    expect(screen.getByRole('alert').textContent).toMatch(/couldn’t be checked/);
    await act(async () => {
      room.cbs.onState(state({ flags: ROOM_STATE_FLAG_ATTACH_OK, attachments: [] }));
      room.cbs.onSecretAccepted('hunter2');
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(room.sent).toContainEqual({ kind: 'attach', broadcastId: 'AAAAAA', resumeTokenHex: 'b'.repeat(32), label: 'me' });
  });

  it('says so instead of failing silently, and on an older relay the typed secret re-dials with an attach grant', async () => {
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    const room = roomSessions[0];
    act(() => room.cbs.onState(state({ flags: 0, attachments: [] })));

    // The guard stands: sending a command the relay is bound to refuse is
    // pointless — the copy is what was missing.
    expect(room.sent).toEqual([]);
    expect(screen.getByText('Your stream isn’t in this room')).toBeTruthy();
    expect(screen.getByText(/needs an attach secret/)).toBeTruthy();
    // And not the "nobody is streaming" card, which would be the wrong story.
    expect(screen.queryByText('Nobody is streaming yet')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Enter the secret' }));
    fireEvent.change(screen.getByLabelText('Attach secret'), { target: { value: ' hunter2 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));

    // The relay doesn't know the command, so the grant goes on a fresh dial.
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect(roomSessions[1].opts.grant).toEqual({ kind: 'attach', secret: 'hunter2' });
    expect(room.stopped).toBe(true);
    // Nothing is kept until the relay has granted on it: a stashed typo would
    // fail every reload with no field in sight to correct it.
    expect(sessionStorage.getItem('gawk:room-grant:ab2cd3')).toBeNull();

    act(() => roomSessions[1].cbs.onState(state({ flags: ROOM_STATE_FLAG_ATTACH_OK, attachments: [] })));
    // Accepted, so now it rides a reload of this tab (grantHandoff.ts).
    expect(JSON.parse(sessionStorage.getItem('gawk:room-grant:ab2cd3') ?? 'null')).toEqual({
      kind: 'attach',
      secret: 'hunter2',
    });
    expect(roomSessions[1].sent).toContainEqual({
      kind: 'attach',
      broadcastId: 'AAAAAA',
      resumeTokenHex: 'b'.repeat(32),
      label: 'me', // the relay's name for us (state()), not anything the page held
    });
    expect(screen.queryByText('Your stream isn’t in this room')).toBeNull();
  });

  it('a later lost session after an accepted secret does not blame the secret', async () => {
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ flags: 0, attachments: [] })));
    fireEvent.click(screen.getByRole('button', { name: 'Enter the secret' }));
    fireEvent.change(screen.getByLabelText('Attach secret'), { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    act(() => roomSessions[1].cbs.onState(state({ flags: ROOM_STATE_FLAG_ATTACH_OK, attachments: [] })));
    act(() => roomSessions[1].cbs.onError({ kind: 'lost', message: 'lost' }));
    expect(screen.getByText('Lost the room')).toBeTruthy();
    expect(screen.queryByText('That secret didn’t work')).toBeNull();
  });

  it('with other POVs on the stage it is a pill, not a card over the video', async () => {
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ flags: 0 })));
    expect(screen.getAllByTestId('room-tile')).toHaveLength(3);
    const pill = screen.getByTestId('attach-gated-pill');
    expect(pill.textContent).toMatch(/needs an attach secret/);
    fireEvent.click(pill);
    expect(screen.getByLabelText('Attach secret')).toBeTruthy();
  });

  it('a refused secret says so, offers another instead of a reload, and re-dials even for the same one', async () => {
    renderOwn();
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state({ flags: 0, attachments: [] })));
    fireEvent.click(screen.getByRole('button', { name: 'Enter the secret' }));
    fireEvent.change(screen.getByLabelText('Attach secret'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));

    // The relay refuses a wrong secret at join, and the browser cannot see
    // WHICH status it was — 403 and 404 reach JS as one opaque failure, so
    // the honest generic card is "not found or refused". Here we know a
    // secret was just supplied, so the card names it.
    act(() => roomSessions[1].cbs.onError({ kind: 'refused', message: 'Room not found or refused' }));
    expect(screen.getByText('That secret didn’t work')).toBeTruthy();
    expect(screen.queryByText('Room not found or refused')).toBeNull();
    // Reload would kill the live broadcast this page is running.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to my stream' })).toBeTruthy();

    // Same secret again still re-dials (a typo may have been "fixed" back to
    // it, or the room's secret rotated) — the nonce, not the grant, moves.
    fireEvent.click(screen.getByRole('button', { name: 'Try another secret' }));
    fireEvent.change(screen.getByLabelText('Attach secret'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    expect(roomSessions[2].opts.grant).toEqual({ kind: 'attach', secret: 'wrong' });
  });

  it('a viewer with nothing to attach stays silent', async () => {
    await joinAs('tuhis', { flags: 0, attachments: [] });
    expect(screen.getByText('Nobody is streaming yet')).toBeTruthy();
    expect(screen.queryByText('Your stream isn’t in this room')).toBeNull();
    expect(screen.queryByTestId('attach-gated-pill')).toBeNull();
  });
});

describe('the desktop handoff from a room (R67, docs/69 D1, D5)', () => {
  const WINDOWS_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
  const desktopLinks = () => screen.queryAllByRole('link', { name: /or in the desktop app/ });

  beforeEach(() => {
    launches.length = 0;
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
  });
  afterEach(() => vi.restoreAllMocks());

  it('offers "…or in the desktop app" beside "Start streaming here", in the card and the panel', async () => {
    await joinAs('Juho K', { attachments: [] });
    fireEvent.click(screen.getByRole('button', { name: /people/i }));
    const links = desktopLinks();
    expect(links.length).toBe(2);
    for (const link of links) expect(link.getAttribute('href')).toBe('gawk://broadcast?room=AB2CD3&nick=Juho%20K');
  });

  it('a guest’s hop hands over a null nickname, and a room link’s relay is kept', async () => {
    useTransportStore.getState().setSessionOverride('https://relay.example:4433');
    try {
      render(<RoomScreen code="AB2CD3" />);
      fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
      await waitFor(() => expect(roomSessions).toHaveLength(1));
      act(() => roomSessions[0].cbs.onState(state({ attachments: [] })));
      fireEvent.click(desktopLinks()[0]);
      expect(JSON.parse(sessionStorage.getItem('gawk:room-return') ?? 'null')).toMatchObject({ code: 'AB2CD3', nickname: null });
      expect(window.location.hash).toBe(`#/broadcast?relay=${encodeURIComponent('https://relay.example:4433')}`);
    } finally {
      useTransportStore.getState().setSessionOverride(null);
    }
  });

  it('launches from the click, then hops to the broadcaster, which shows the Opening modal', async () => {
    await joinAs('tuhis', { attachments: [] });
    fireEvent.click(desktopLinks()[0]);
    expect(launches).toEqual(['gawk://broadcast?room=AB2CD3&nick=tuhis']);
    expect(JSON.parse(sessionStorage.getItem('gawk:room-return') ?? 'null')).toEqual({
      code: 'AB2CD3',
      nickname: 'tuhis',
      source: 'room',
      handoff: 'opening',
    });
    expect(window.location.hash).toBe('#/broadcast');
  });

  it('back from the hop, a guest is not asked for a name again; a reload asks as usual', async () => {
    stashRoomRejoin('AB2CD3', null);
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Join as a guest' })).toBeNull();
    cleanup();
    render(<RoomScreen code="AB2CD3" />);
    expect(screen.getByRole('button', { name: 'Join as a guest' })).toBeTruthy();
  });

  it('with "always" set, "Start streaming here" launches once per room in this tab', async () => {
    localStorage.setItem('gawk:desktop-handoff', 'auto');
    await joinAs('tuhis', { attachments: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Start streaming here' }));
    expect(launches).toEqual(['gawk://broadcast?room=AB2CD3&nick=tuhis']);
    expect(JSON.parse(sessionStorage.getItem('gawk:room-return') ?? 'null')).toMatchObject({ handoff: 'auto' });

    // The second time in this tab it starts here, in the room.
    sessionStorage.removeItem('gawk:room-return');
    window.location.hash = '';
    fireEvent.click(screen.getByRole('button', { name: 'Start streaming here' }));
    expect(sessionStorage.getItem('gawk:room-return')).toBeNull();
    expect(window.location.hash).toBe('');
    expect(launches).toHaveLength(1);
  });

  it('nothing of it without "always", on a phone, or with the switch off', async () => {
    await joinAs('tuhis', { attachments: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Start streaming here' }));
    expect(launches).toEqual([]);
    cleanup();

    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
    );
    roomSessions.length = 0;
    await joinAs('tuhis', { attachments: [] });
    expect(desktopLinks()).toEqual([]);
    cleanup();

    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(WINDOWS_UA);
    window.__GAWK_CONFIG__ = { desktopHandoff: false };
    try {
      roomSessions.length = 0;
      await joinAs('tuhis', { attachments: [] });
      expect(desktopLinks()).toEqual([]);
    } finally {
      window.__GAWK_CONFIG__ = {};
    }
  });
});

// R74 (docs/76 item 43.3): a room participant follows home's offer the way a
// viewer does, through the reconnect path with the same code; lr=1 rides on
// the CONNECT to home; a PoP that then fails the room session sends the tab
// back home.
describe('RoomScreen and local relays (R74)', () => {
  const LAN = 'https://192.168.1.20:4433';
  const OFFER = {
    handle: 'pop-uid-1',
    name: 'Assembly 2026',
    validity: 3600,
    candidates: [{ url: LAN, hashes: [] as Uint8Array[] }],
  };
  type PopOpts = { serverUrl?: string; followOffers?: boolean };
  type PopCbs = { onLocalRelay?: (ev: unknown) => void };

  beforeEach(() => {
    resetSwitchForTest();
    setSwitchDepsForTest({
      probe: async () => ({ state: 'ok', rttMs: 1, identity: null }),
      queryPermission: async () => 'granted',
      isMac: () => false,
    });
    useTransportStore.getState().clearOfferOverride();
  });
  afterEach(() => {
    resetSwitchForTest();
    useTransportStore.getState().clearOfferOverride();
  });

  it('follows an offer with one redial of the same room on the PoP', async () => {
    const first = await joinAs();
    expect((first.opts as PopOpts).followOffers).toBe(true);
    await act(async () => (first.cbs as PopCbs).onLocalRelay?.({ kind: 'offer', offer: OFFER }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect((roomSessions[1].opts as PopOpts).serverUrl).toBe(LAN);
    expect(roomSessions[1].code).toBe('AB2CD3');
    expect((roomSessions[1].opts as PopOpts).followOffers).toBeFalsy();
  });

  // OD18: "Use … instead" holds for this room. Its tiles are part of the
  // room, so their sessions must not end the opt-out on the redial it causes.
  it('"Use … instead" in a room with tiles redials home and stays there', async () => {
    const first = await joinAs();
    await act(async () => (first.cbs as PopCbs).onLocalRelay?.({ kind: 'offer', offer: OFFER }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    act(() => roomSessions[1].cbs.onState(state()));
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    act(() => optOut());
    await waitFor(() => expect(roomSessions).toHaveLength(3));
    const home = roomSessions[2];
    expect((home.opts as PopOpts).serverUrl).not.toBe(LAN);
    expect((home.opts as PopOpts).followOffers).toBe(false);
    act(() => home.cbs.onState(state()));
    await act(async () => (home.cbs as PopCbs).onLocalRelay?.({ kind: 'offer', offer: OFFER }));
    await new Promise((r) => setTimeout(r, 10));
    expect(roomSessions).toHaveLength(3);
    expect(useTransportStore.getState().resolvedSource).not.toBe('pop');
    expect(usePopStore.getState().declined).toEqual({ handle: 'pop-uid-1', name: 'Assembly 2026' });
  });

  it('a room session the PoP cannot serve sends the tab back home', async () => {
    useTransportStore.getState().setOfferOverride(LAN, [], 'pop-uid-1', 'Assembly 2026');
    const first = await joinAs();
    expect((first.opts as PopOpts).serverUrl).toBe(LAN);
    act(() => first.cbs.onError({ kind: 'lost', message: 'reconnect budget spent' }));
    await waitFor(() => expect(roomSessions).toHaveLength(2));
    expect((roomSessions[1].opts as PopOpts).serverUrl).not.toBe(LAN);
    expect(useTransportStore.getState().resolvedSource).not.toBe('pop');
  });
});

// A remote tile's own viewer stats, opened from a right-click on the tile
// (the standalone viewer's menu entry). The panel names the tile it belongs
// to and lives in the room root, not inside the tile that clips its content.
describe('RoomScreen tile stats', () => {
  const statsDialog = () => screen.queryByRole('dialog', { name: /^Stream stats/ });

  it('a right-click on a tile offers Stats, which opens that tile’s stats titled with its name', async () => {
    await joinAs();
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const charlie = viewerSessions.find((v) => v.id === 'CCCCCC')!;
    act(() => charlie.cbs.onStats({ framesCompleted: 4, frameWidth: 1920, frameHeight: 1080, receivedFps: 60 }));
    const tile = screen.getAllByTestId('room-tile')[2];
    fireEvent.contextMenu(tile);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    const dialog = statsDialog()!;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('aria-label')).toBe('Stream stats — charlie');
    expect(within(dialog).getByText('charlie')).toBeTruthy();
    expect(within(dialog).getByText('1920×1080 @ 60')).toBeTruthy();
    expect(tile.contains(dialog)).toBe(false);
    // The room's hotkey is not wired, so the footer must not offer it.
    expect(dialog.textContent).toContain('Right-click the tile to toggle');
  });

  it('the menu toggles the open tile’s stats and switches to another tile’s', async () => {
    await joinAs();
    const tiles = screen.getAllByTestId('room-tile');
    fireEvent.contextMenu(tiles[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(statsDialog()!.getAttribute('aria-label')).toBe('Stream stats — alpha');
    fireEvent.contextMenu(tiles[2]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(screen.getAllByRole('dialog', { name: /^Stream stats/ })).toHaveLength(1);
    expect(statsDialog()!.getAttribute('aria-label')).toBe('Stream stats — charlie');
    fireEvent.contextMenu(tiles[2]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide stats' }));
    expect(statsDialog()).toBeNull();
  });

  it('the close button closes it', async () => {
    await joinAs();
    fireEvent.contextMenu(screen.getAllByTestId('room-tile')[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close stats' }));
    expect(statsDialog()).toBeNull();
  });

  // UX audit F5: stats are reached the same way on every stage view — a
  // button before ⋮ and Stats in ⋮. In a room they open the focused
  // stream's (in grid, the first one's); a tile's right-click still picks
  // any tile.
  it('the footer’s stats button and ⋮ Stats open the focused stream’s stats', async () => {
    await joinAs();
    const footer = within(screen.getByTestId('room-footer'));
    fireEvent.click(footer.getByRole('button', { name: 'Show stats' }));
    expect(statsDialog()!.getAttribute('aria-label')).toBe('Stream stats — alpha');
    fireEvent.click(footer.getByRole('button', { name: 'Hide stats' }));
    expect(statsDialog()).toBeNull();
    fireEvent.click(footer.getByRole('radio', { name: 'Focus' }));
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.click(footer.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(statsDialog()!.getAttribute('aria-label')).toBe('Stream stats — charlie');
    fireEvent.click(footer.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide stats' }));
    expect(statsDialog()).toBeNull();
  });

  // Review on #920: grid never clears the last focus, and in grid every
  // tile looks alike, so the button must not pick a stream focused earlier.
  it('back in grid after focusing a stream, the stats button opens the first stream’s', async () => {
    await joinAs();
    const footer = within(screen.getByTestId('room-footer'));
    fireEvent.click(footer.getByRole('radio', { name: 'Focus' }));
    fireEvent.keyDown(window, { key: '3', code: 'Digit3' });
    fireEvent.keyDown(window, { key: '0', code: 'Digit0' });
    expect((footer.getByRole('radio', { name: 'Grid' }) as HTMLElement).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(footer.getByRole('button', { name: 'Show stats' }));
    expect(statsDialog()!.getAttribute('aria-label')).toBe('Stream stats — alpha');
  });

  it('with no stream on the stage there are no stats to offer', async () => {
    await joinAs('tuhis', { attachments: [] });
    const footer = within(screen.getByTestId('room-footer'));
    expect(footer.queryByRole('button', { name: 'Show stats' })).toBeNull();
    fireEvent.click(footer.getByRole('button', { name: 'More options' }));
    expect(screen.queryByRole('menuitem', { name: 'Stats' })).toBeNull();
  });

  it('closes when its tile is hidden (docs/90 D13)', async () => {
    await joinAs();
    fireEvent.contextMenu(screen.getAllByTestId('room-tile')[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(statsDialog()).toBeTruthy();
    fireEvent.keyDown(window, { key: '@', code: 'Digit2', shiftKey: true });
    expect(statsDialog()).toBeNull();
    fireEvent.keyDown(window, { key: '@', code: 'Digit2', shiftKey: true });
    expect(statsDialog()).toBeNull();
  });

  it('closes when its tile’s attachment is removed', async () => {
    const room = await joinAs();
    fireEvent.contextMenu(screen.getAllByTestId('room-tile')[1]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(statsDialog()).toBeTruthy();
    act(() =>
      room.cbs.onEvent({
        seq: 4,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'BBBBBB' },
        reason: ROOM_DETACH_REASON_CREATOR,
      }),
    );
    expect(statsDialog()).toBeNull();
  });
});

// R89 (docs/93, milestone criterion "turning a camera on or off, or a
// participant leaving, never interrupts any stream's playback"): the camera
// roster is its own record beside RoomState, so nothing a camera does reaches
// a stream tile's session.
describe('RoomScreen cameras beside streams (R89 CM4)', () => {
  const roster = (cameras: { participantId: number; broadcastId: string; live: boolean }[]) => ({
    seq: 3,
    kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
    cameras,
    streamOwners: [{ broadcastId: 'AAAAAA', participantId: 8 }],
  });

  it('a camera change re-dials no stream', async () => {
    const room = await joinAs('tuhis', { caps: ROOM_CAP_CAMERA });
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const before = [...viewerSessions];

    // A camera comes on, is replaced by a new broadcast, and goes off.
    act(() => room.cbs.onEvent(roster([{ participantId: 8, broadcastId: 'CAM001', live: true }])));
    act(() => room.cbs.onEvent(roster([{ participantId: 8, broadcastId: 'CAM001', live: false }])));
    act(() => room.cbs.onEvent(roster([{ participantId: 8, broadcastId: 'CAM002', live: true }])));
    act(() => room.cbs.onEvent(roster([])));

    expect(viewerSessions).toEqual(before); // no stream session was opened
    expect(before.every((s) => !s.stopped)).toBe(true); // and none was closed
    expect(useRoomStore.getState().streamOwners).toEqual([{ broadcastId: 'AAAAAA', participantId: 8 }]);
    // A camera is never a stream tile: it is not an attachment.
    expect(screen.getAllByTestId('room-tile')).toHaveLength(3);
  });

  it('a RoomState that adds or drops the camera capability re-dials no stream either', async () => {
    const room = await joinAs('tuhis');
    await waitFor(() => expect(activeViewerIds()).toEqual(['AAAAAA', 'BBBBBB', 'CCCCCC']));
    const before = [...viewerSessions];
    act(() => room.cbs.onState(state({ caps: ROOM_CAP_CAMERA, seq: 4 })));
    act(() => room.cbs.onEvent(roster([{ participantId: 8, broadcastId: 'CAM001', live: true }])));
    act(() => room.cbs.onState(state({ caps: 0, seq: 5 })));
    expect(viewerSessions).toEqual(before);
    expect(before.every((s) => !s.stopped)).toBe(true);
    expect(useRoomStore.getState().cameraRoster).toBeNull();
  });
});

// P3 (F18): a room that never joined has nothing to control, so its error
// card stands alone, and every card's way out says "Home".
describe('RoomScreen error chrome', () => {
  it('a room that never joined shows only its card, without the room interface', async () => {
    localStorage.setItem('gawk:nickname', 'tuhis');
    render(<RoomScreen code="AB2CD3" />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onError({ kind: 'refused', message: 'Room not found or refused' }));
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
    expect(screen.queryByTestId('room-header')).toBeNull();
    expect(screen.queryByTestId('room-footer')).toBeNull();
  });

  it('a room that joined keeps its interface when it later fails', async () => {
    const s = await joinAs();
    act(() => s.cbs.onError({ kind: 'lost', message: 'lost' }));
    expect(screen.getByTestId('room-header')).toBeTruthy();
    expect(screen.getByTestId('room-footer')).toBeTruthy();
  });

  it('an ended room offers Home', async () => {
    const s = await joinAs();
    act(() => s.cbs.onEnded(null));
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
    // The card's own button says Home (the header's Leave stays).
    expect(screen.queryAllByRole('button', { name: 'Leave' }).filter((b) => b.textContent === 'Leave')).toHaveLength(0);
  });

  // PR #905 review: inside the broadcaster (onLeave set) with no stream of
  // ours in the room, the way out returns to the broadcaster, not home.
  it('an ended room inside the broadcaster, with no stream of ours, offers Leave', async () => {
    localStorage.setItem('gawk:nickname', 'tuhis');
    const onLeave = vi.fn();
    render(<RoomView target={{ kind: 'join', code: 'AB2CD3' }} onLeave={onLeave} />);
    await waitFor(() => expect(roomSessions).toHaveLength(1));
    act(() => roomSessions[0].cbs.onState(state()));
    act(() => roomSessions[0].cbs.onEnded(null));
    expect(screen.queryByRole('button', { name: 'Home' })).toBeNull();
    // The card's Leave (the header has one too, named the same: P5).
    fireEvent.click(screen.getAllByRole('button', { name: 'Leave' }).find((b) => b.textContent === 'Leave')!);
    expect(onLeave).toHaveBeenCalledOnce();
  });
});

// PR #905 review: a prompt over a panel takes the Escape (useEscape).
describe('RoomScreen prompts and Esc', () => {
  it('Esc closes the nickname prompt, not the People panel behind it', async () => {
    await joinAs();
    fireEvent.click(screen.getByRole('button', { name: 'People and chat' }));
    expect(screen.getByTestId('room-panel-wrap')).toBeTruthy();
    fireEvent.contextMenu(document.querySelector('[data-status]')!);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Change name…' }));
    const field = screen.getByRole('textbox', { name: 'Name' });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Your name' })).toBeNull();
    expect(screen.getByTestId('room-panel-wrap')).toBeTruthy();
  });
});
