// R93 (docs/97 D9): RoomEventTelemetryHello. The two vectors are restated
// byte for byte from gawk-server/wire/telemetry_room_test.go and in
// gawk-broadcast-desktop/crates/wire/tests/golden.rs.
import { describe, expect, it } from 'vitest';

import {
  ROOM_EVENT_TELEMETRY_HELLO,
  RoomUnknownKindError,
  WireError,
  encodeRoomEvent,
  parseRoomEvent,
  type RoomEvent,
} from './wire';

const HEAD = '0115' + '00000007' + '70';
const BODY = '01' + '07d0' + '0102030405060708090a0b0c0d0e0f101112131415161718' + 'a1a2a3a4a5a6';
const URL_HEX = '68747470733a2f2f742e6578616d706c652f76312f696e67657374';
const GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL_HEX = HEAD + BODY + '001b' + URL_HEX;
const GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE_HEX = HEAD + BODY + '0000';

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const hello = {
  enabled: true,
  reportIntervalMs: 2000,
  token: '0102030405060708090a0b0c0d0e0f101112131415161718',
  broadcastKey: 'a1a2a3a4a5a6',
};

describe('RoomEventTelemetryHello (0x70)', () => {
  it.each([
    ['url', GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL_HEX, 'https://t.example/v1/ingest'],
    ['bare', GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE_HEX, ''],
  ])('encodes and parses the golden vector (%s)', (_n, hex, url) => {
    const ev: RoomEvent = { seq: 7, kind: ROOM_EVENT_TELEMETRY_HELLO, telemetryHello: hello, telemetryUrl: url };
    expect(ROOM_EVENT_TELEMETRY_HELLO).toBe(0x70);
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it('parses strictly: reserved bits, short, overrunning, trailing, long and non-UTF-8 URLs', () => {
    const good = GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL_HEX;
    const bare = GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE_HEX;
    for (let bit = 1; bit < 8; bit++) {
      const flags = ((1 << bit) | 1).toString(16).padStart(2, '0');
      expect(() => parseRoomEvent(fromHex(HEAD + flags + good.slice(HEAD.length + 2)))).toThrow(/reserved telemetry flag/);
    }
    const cases = [
      HEAD + BODY.slice(0, 26), // a short token
      bare.slice(0, -2), // half a URL length
      good.slice(0, -2), // the URL overruns
      good + '00', // trailing
      HEAD + BODY + '0201' + '61'.repeat(513), // over 512 bytes
      HEAD + BODY + '0001' + 'ff', // not UTF-8
    ];
    for (const hex of cases) expect(() => parseRoomEvent(fromHex(hex))).toThrow(WireError);
    expect(() =>
      encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_TELEMETRY_HELLO, telemetryHello: hello, telemetryUrl: 'a'.repeat(513) }),
    ).toThrow(WireError);
    expect(() =>
      encodeRoomEvent({
        seq: 0,
        kind: ROOM_EVENT_TELEMETRY_HELLO,
        telemetryHello: { ...hello, broadcastKey: 'a1a2a3a4a5' },
        telemetryUrl: '',
      }),
    ).toThrow();
    // The next kind in the range is unknown and skippable.
    let caught: unknown;
    try {
      parseRoomEvent(fromHex(HEAD.slice(0, -2) + '71' + '01'));
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RoomUnknownKindError);
    expect((caught as RoomUnknownKindError).seq).toBe(7);
  });
});
