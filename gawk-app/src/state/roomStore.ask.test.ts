// R97 (docs/100 D10, D13, §5.11): the room store's Ask to join state — the
// setting and the keeper bit, the waiting list (a snapshot cleared by every
// RoomState), who answered with the name the queue showed, a removal, and a
// desktop share's end.

import { beforeEach, describe, expect, it } from 'vitest';
import { roomUnderstandsAsk, useRoomStore } from './roomStore';
import {
  ROOM_ASK_FLAG_KEEPER,
  ROOM_ASK_FLAG_ON,
  ROOM_CAP_ASK,
  ROOM_CAP_CAMERA,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_SHARE_ENDED_TO_DESKTOP,
  type RoomState,
} from '../transport/wire';

function state(over: Partial<RoomState> = {}): RoomState {
  return {
    flags: 0,
    caps: ROOM_CAP_CAMERA | ROOM_CAP_ASK,
    seq: 5,
    yourId: 1,
    code: 'AB2CD3',
    displayName: '',
    creatorToken: new Uint8Array(0),
    key: new Uint8Array(0),
    attachments: [],
    participants: [{ id: 1, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'me', identity: '' }],
    ...over,
  };
}

const MIKKO = { knockId: 3, flags: 0, waited: 2, nickname: 'Mikko' };
const LIISA = { knockId: 4, flags: 0, waited: 0, nickname: 'Liisa' };

beforeEach(() => useRoomStore.getState().reset());

describe('Ask to join in the room store', () => {
  it('keeps the setting and the keeper bit from the last AskToJoin', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    expect(useRoomStore.getState().askToJoin).toBeNull();
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER });
    expect(useRoomStore.getState().askToJoin).toEqual({ on: true, keeper: true });
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: 0 });
    expect(useRoomStore.getState().askToJoin).toEqual({ on: false, keeper: false });
  });

  it('drops the setting with a RoomState that cannot ask this client anything', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON });
    s.replaceState(state({ caps: ROOM_CAP_CAMERA }));
    expect(useRoomStore.getState().askToJoin).toBeNull();
    expect(roomUnderstandsAsk(state({ caps: ROOM_CAP_CAMERA }))).toBe(false);
    expect(roomUnderstandsAsk(state())).toBe(true);
  });

  it('replaces the waiting list whole, and every RoomState clears it', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [MIKKO, LIISA] });
    expect(useRoomStore.getState().knocks.map((k) => k.nickname)).toEqual(['Mikko', 'Liisa']);
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [LIISA] });
    expect(useRoomStore.getState().knocks.map((k) => k.nickname)).toEqual(['Liisa']);
    s.replaceState(state());
    expect(useRoomStore.getState().knocks).toEqual([]);
  });

  it('an answer takes the knock off the list and keeps its name for the line', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [MIKKO, LIISA] });
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [LIISA] });
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 3, knockOutcome: ROOM_KNOCK_OUTCOME_LET_IN, knockBy: 1 });
    const a = useRoomStore.getState().lastKnockAnswer!;
    expect(a).toMatchObject({ knockId: 3, outcome: ROOM_KNOCK_OUTCOME_LET_IN, by: 1, name: 'Mikko' });
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 4, knockOutcome: ROOM_KNOCK_OUTCOME_LET_IN, knockBy: 1 });
    expect(useRoomStore.getState().knocks).toEqual([]);
  });

  it('a removal ends the room for this participant and empties the list', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [MIKKO] });
    s.setRemoved();
    const after = useRoomStore.getState();
    expect(after.status).toBe('ended');
    expect(after.removed).toBe(true);
    expect(after.knocks).toEqual([]);
    s.reset();
    expect(useRoomStore.getState().removed).toBe(false);
  });

  it('keeps the last ShareEnded', () => {
    const s = useRoomStore.getState();
    s.replaceState(state());
    s.applyEvent({ seq: 5, kind: ROOM_EVENT_SHARE_ENDED, reason: ROOM_SHARE_ENDED_TO_DESKTOP });
    expect(useRoomStore.getState().lastShareEnded?.reason).toBe(ROOM_SHARE_ENDED_TO_DESKTOP);
  });
});
