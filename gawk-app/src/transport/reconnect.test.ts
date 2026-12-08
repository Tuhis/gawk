import { describe, expect, it } from 'vitest';
import { isTerminalRoomClose } from './reconnect';
import {
  CLOSE_CODE_ROOM_ENDED,
  CLOSE_CODE_ROOM_REMOVED,
  CLOSE_CODE_ROOM_SHARE_ENDED,
  CLOSE_CODE_SERVER_DRAINING,
} from './wire';

describe('room control close codes', () => {
  it('4007 RoomEnded stays terminal', () => {
    expect(isTerminalRoomClose(CLOSE_CODE_ROOM_ENDED)).toBe(true);
  });

  // R97 (docs/100 D13, D21): removed from the call, and a desktop share's
  // companion ended. Neither comes back on its own.
  it('4021 RoomRemoved and 4022 RoomShareEnded are terminal', () => {
    expect(CLOSE_CODE_ROOM_REMOVED).toBe(4021);
    expect(CLOSE_CODE_ROOM_SHARE_ENDED).toBe(4022);
    expect(isTerminalRoomClose(CLOSE_CODE_ROOM_REMOVED)).toBe(true);
    expect(isTerminalRoomClose(CLOSE_CODE_ROOM_SHARE_ENDED)).toBe(true);
  });

  it('a drain and an abrupt drop are not', () => {
    expect(isTerminalRoomClose(CLOSE_CODE_SERVER_DRAINING)).toBe(false);
    expect(isTerminalRoomClose(null)).toBe(false);
    expect(isTerminalRoomClose(undefined)).toBe(false);
  });
});
