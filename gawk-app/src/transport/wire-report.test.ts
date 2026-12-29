import { describe, expect, it } from 'vitest';

import {
  encodeRelayIdentity,
  encodeReport,
  encodeReportAck,
  encodeRoomCommand,
  encodeRoomEvent,
  parseRelayIdentity,
  parseReport,
  parseReportAck,
  parseRoomCommand,
  parseRoomEvent,
  RELAY_NOTICE_REPORTS,
  RELAY_NOTICE_SCREENING,
  relayTakesReports,
  REPORT_TARGET_PERSON,
  REPORT_TARGET_STREAM,
  REPORT_TARGET_VOICE_USER,
  ROOM_COMMAND_REPORT,
  ROOM_EVENT_REPORT_ACK,
  ROOM_EVENT_STREAM_OWNERS,
  RoomUnknownKindError,
  TYPE_REPORT,
  TYPE_REPORT_ACK,
  TYPE_ROOM_KNOCK,
  TYPE_ROOM_PEEK,
  validTermsUrl,
  type RoomCommand,
  type RoomEvent,
} from './wire';

// R100 golden vectors (docs/103 D2, D4), byte-identical to
// gawk-server/wire/report_test.go and gawk-rust-core's tests/golden.rs.
const GOLDEN_RELAY_IDENTITY_HEX = '01110006312e34322e30096761776b20686f6d65';
const GOLDEN_REPORT_HEX = '0122' + '00' + '03' + '0004' + '72756465';
const GOLDEN_REPORT_ACK_HEX = '0123' + '00';
const GOLDEN_ROOM_REPORT_STREAM_HEX = '0116' + 'a0' + '0007' + '01' + '01' + '06414243444546' + '0000';
const GOLDEN_ROOM_REPORT_PERSON_HEX = '0116' + 'a0' + '0008' + '03' + '02' + '0005' + '0004' + '72756465';
const GOLDEN_ROOM_REPORT_VOICE_HEX =
  '0116' + 'a0' + '0009' + '04' + '03' + '0000002a' + '03' + '426f62' + '0004' + '7370616d';
const GOLDEN_ROOM_REPORT_ACK_HEX = '0115' + '0000000c' + 'a0' + '0007';
const GOLDEN_ROOM_STREAM_OWNERS_HEX =
  '0115' + '0000000c' + 'a1' + '02' + '06414243444546' + '0005' + '0647484a4b4d4e' + '0009';
const GOLDEN_ROOM_STREAM_OWNERS_EMPTY_HEX = '0115' + '0000000c' + 'a1' + '00';
const GOLDEN_TERMS_URL = 'https://gawk.ioio.fi/#/terms';
const GOLDEN_TERMS_URL_HEX = '1c' + '68747470733a2f2f6761776b2e696f696f2e66692f232f7465726d73';
const GOLDEN_RELAY_IDENTITY_REPORTS_HEX = GOLDEN_RELAY_IDENTITY_HEX + '02';
const GOLDEN_RELAY_IDENTITY_TERMS_HEX = GOLDEN_RELAY_IDENTITY_HEX + '00' + GOLDEN_TERMS_URL_HEX;
const GOLDEN_RELAY_IDENTITY_BOTH_HEX = GOLDEN_RELAY_IDENTITY_HEX + '03' + GOLDEN_TERMS_URL_HEX;

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

describe('R100 report wire (docs/103 D4)', () => {
  it('allocates the numbers next to R97 without colliding', () => {
    expect(TYPE_REPORT).toBe(0x22);
    expect(TYPE_REPORT_ACK).toBe(0x23);
    expect([TYPE_ROOM_PEEK, TYPE_ROOM_KNOCK]).not.toContain(TYPE_REPORT);
    expect(ROOM_COMMAND_REPORT).toBe(0xa0);
    expect(ROOM_EVENT_REPORT_ACK).toBe(0xa0);
    expect(RELAY_NOTICE_REPORTS & RELAY_NOTICE_SCREENING).toBe(0);
  });

  it('encodes and parses the standalone report and ack', () => {
    const msg = encodeReport({ category: 3, note: 'rude' });
    expect(toHex(msg)).toBe(GOLDEN_REPORT_HEX);
    expect(parseReport(msg)).toEqual({ category: 3, note: 'rude' });
    expect(toHex(encodeReportAck())).toBe(GOLDEN_REPORT_ACK_HEX);
    expect(() => parseReportAck(fromHex(GOLDEN_REPORT_ACK_HEX))).not.toThrow();
  });

  it('refuses a bad category, an over-long note and loose bytes', () => {
    expect(() => encodeReport({ category: 0, note: '' })).toThrow();
    expect(() => encodeReport({ category: 7, note: '' })).toThrow();
    expect(() => encodeReport({ category: 1, note: 'a'.repeat(281) })).toThrow();
    // 280 characters, each a 4-byte emoji, is within both bounds.
    expect(() => encodeReport({ category: 1, note: '😀'.repeat(280) })).not.toThrow();
    const base = fromHex(GOLDEN_REPORT_HEX);
    const flags = base.slice();
    flags[2] = 1;
    const cat = base.slice();
    cat[3] = 7;
    for (const bad of [flags, cat, base.subarray(0, base.length - 1), new Uint8Array([...base, 0])]) {
      expect(() => parseReport(bad)).toThrow();
    }
    expect(() => parseReportAck(new Uint8Array([1, TYPE_REPORT_ACK, 1]))).toThrow();
    expect(() => parseReportAck(new Uint8Array([1, TYPE_REPORT_ACK, 0, 0]))).toThrow();
  });

  it('round-trips each room report target', () => {
    const cases: [string, RoomCommand][] = [
      [
        GOLDEN_ROOM_REPORT_STREAM_HEX,
        {
          kind: ROOM_COMMAND_REPORT,
          reportId: 7,
          category: 1,
          target: { kind: REPORT_TARGET_STREAM, broadcastId: 'ABCDEF' },
          note: '',
        },
      ],
      [
        GOLDEN_ROOM_REPORT_PERSON_HEX,
        { kind: ROOM_COMMAND_REPORT, reportId: 8, category: 3, target: { kind: REPORT_TARGET_PERSON, participantId: 5 }, note: 'rude' },
      ],
      [
        GOLDEN_ROOM_REPORT_VOICE_HEX,
        {
          kind: ROOM_COMMAND_REPORT,
          reportId: 9,
          category: 4,
          target: { kind: REPORT_TARGET_VOICE_USER, session: 42, name: 'Bob' },
          note: 'spam',
        },
      ],
    ];
    for (const [hex, cmd] of cases) {
      expect(toHex(encodeRoomCommand(cmd))).toBe(hex);
      expect(parseRoomCommand(fromHex(hex))).toEqual(cmd);
    }
    const ack = encodeRoomEvent({ seq: 12, kind: ROOM_EVENT_REPORT_ACK, reportId: 7 });
    expect(toHex(ack)).toBe(GOLDEN_ROOM_REPORT_ACK_HEX);
    expect(parseRoomEvent(ack)).toEqual({ seq: 12, kind: ROOM_EVENT_REPORT_ACK, reportId: 7 });
  });

  it('refuses malformed room reports as malformed, not unknown', () => {
    const person = fromHex(GOLDEN_ROOM_REPORT_PERSON_HEX);
    const mutate = (i: number, v: number) => {
      const b = person.slice();
      b[i] = v;
      return b;
    };
    for (const bad of [mutate(5, 0), mutate(5, 7), mutate(6, 4), person.subarray(0, person.length - 1), fromHex('0116a0000904030000002a000000')]) {
      let err: unknown;
      try {
        parseRoomCommand(bad);
      } catch (e) {
        err = e;
      }
      expect(err).toBeDefined();
      expect(err).not.toBeInstanceOf(RoomUnknownKindError);
    }
  });
});

// The stream owners every room sends (docs/103 D18), byte-identical to Go's
// TestGoldenRoomStreamOwners.
describe('RoomEventStreamOwners', () => {
  it('pins both shapes and refuses a malformed one as malformed', () => {
    expect(ROOM_EVENT_STREAM_OWNERS).toBe(0xa1);
    const two = {
      seq: 12,
      kind: ROOM_EVENT_STREAM_OWNERS,
      streamOwners: [
        { broadcastId: 'ABCDEF', participantId: 5 },
        { broadcastId: 'GHJKMN', participantId: 9 },
      ],
    } as const;
    expect(toHex(encodeRoomEvent({ ...two, streamOwners: [...two.streamOwners] }))).toBe(GOLDEN_ROOM_STREAM_OWNERS_HEX);
    expect(parseRoomEvent(fromHex(GOLDEN_ROOM_STREAM_OWNERS_HEX))).toEqual(two);
    const none: RoomEvent = { seq: 12, kind: ROOM_EVENT_STREAM_OWNERS, streamOwners: [] };
    expect(toHex(encodeRoomEvent(none))).toBe(GOLDEN_ROOM_STREAM_OWNERS_EMPTY_HEX);
    expect(parseRoomEvent(fromHex(GOLDEN_ROOM_STREAM_OWNERS_EMPTY_HEX))).toEqual(none);
    const b = fromHex(GOLDEN_ROOM_STREAM_OWNERS_HEX);
    const badId = b.slice();
    badId[9] = 0x21;
    for (const bad of [b.subarray(0, b.length - 1), badId, new Uint8Array([...b, 0])]) {
      let err: unknown;
      try {
        parseRoomEvent(bad);
      } catch (e) {
        err = e;
      }
      expect(err).toBeDefined();
      expect(err).not.toBeInstanceOf(RoomUnknownKindError);
    }
  });
});

describe('RelayIdentity terms URL (docs/103 D2, D21)', () => {
  it('keeps the R37 shape when neither field is set, and pins each new shape', () => {
    const base = { serverVersion: '1.42.0', name: 'gawk home' };
    expect(toHex(encodeRelayIdentity(base))).toBe(GOLDEN_RELAY_IDENTITY_HEX);
    expect(toHex(encodeRelayIdentity({ ...base, notices: RELAY_NOTICE_REPORTS }))).toBe(GOLDEN_RELAY_IDENTITY_REPORTS_HEX);
    expect(toHex(encodeRelayIdentity({ ...base, termsUrl: GOLDEN_TERMS_URL }))).toBe(GOLDEN_RELAY_IDENTITY_TERMS_HEX);
    expect(toHex(encodeRelayIdentity({ ...base, notices: 3, termsUrl: GOLDEN_TERMS_URL }))).toBe(GOLDEN_RELAY_IDENTITY_BOTH_HEX);
    const both = parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_BOTH_HEX));
    expect(both).toEqual({ ...base, notices: 3, termsUrl: GOLDEN_TERMS_URL });
    expect(relayTakesReports(both)).toBe(true);
    expect(relayTakesReports(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_TERMS_HEX)))).toBe(false);
    expect(relayTakesReports(null)).toBe(false);
    // A later appended field (R101) is ignored.
    expect(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_BOTH_HEX + '027879')).termsUrl).toBe(GOLDEN_TERMS_URL);
  });

  it('drops a malformed terms URL and keeps the rest', () => {
    const enc = (s: string) => toHex(new TextEncoder().encode(s));
    for (const field of [
      '13' + enc('http://example.com/'),
      '09' + enc('https:///'),
      '0d' + enc('https://a b/c'),
      '40' + enc('https://example.com'),
      '00',
    ]) {
      const id = parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_REPORTS_HEX + field));
      expect(id.termsUrl).toBeUndefined();
      expect(id.name).toBe('gawk home');
      expect(id.notices).toBe(RELAY_NOTICE_REPORTS);
    }
    expect(validTermsUrl('https://' + 'a'.repeat(192))).toBe(true);
    for (const u of ['http://x', 'https://', 'https:///x', 'https://a b', 'https://' + 'a'.repeat(193)]) {
      expect(validTermsUrl(u)).toBe(false);
      expect(() => encodeRelayIdentity({ serverVersion: '1', name: '', termsUrl: u })).toThrow();
    }
  });
});
