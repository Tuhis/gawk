import { describe, expect, it } from 'vitest';

import {
  MAX_CHUNK_COUNT,
  MAX_CHUNK_PAYLOAD,
  MAX_DATAGRAM_SIZE,
  MAX_KEYFRAME_BYTES,
  STREAM_FRAME_HEADER_SIZE,
  TYPE_DECODER_CONFIG,
  TYPE_STREAM_FRAME,
  TYPE_VIDEO_CHUNK,
  TYPE_BROADCAST_ANNOUNCE,
  TYPE_TIME_SYNC,
  TYPE_CLOCK_MAPPING,
  TYPE_RESUME_TOKEN,
  TYPE_RELIABLE_CARRIER,
  TYPE_DELIVERY_ACK,
  DELIVERY_ACK_SIZE,
  encodeDeliveryAck,
  parseDeliveryAck,
  encodeTelemetryHello,
  parseTelemetryHello,
  telemetrySessionId,
  TELEMETRY_HELLO_SIZE,
  encodeRelayIdentity,
  parseRelayIdentity,
  RELAY_NOTICE_SCREENING,
  relayScreens,
  encodeTelemetryEndpoint,
  parseTelemetryEndpoint,
  TELEMETRY_SESSION_ID_LEN,
  TYPE_STRIPE_STATE,
  STRIPE_STATE_SIZE,
  MAX_STRIPE_LEGS,
  encodeStripeState,
  parseStripeState,
  stripeOrdinal,
  TYPE_VIEWER_COUNT,
  TIME_SYNC_SIZE,
  CLOCK_MAPPING_SIZE,
  VIEWER_COUNT_SIZE,
  CARRIER_PROLOGUE_SIZE,
  CARRIER_RECORD_HEADER_SIZE,
  CLOSE_CODE_BROADCAST_ENDED,
  CLOSE_CODE_SERVER_DRAINING,
  CLOSE_CODE_ORIGIN_MOVED,
  CLOSE_CODE_PUBLISHER_SUPERSEDED,
  CLOSE_CODE_STRIPE_LEG_ORPHANED,
  CLOSE_CODE_STRIPE_LEG_DRAINED,
  CLOSE_CODE_TERMINATED_BY_OPERATOR,
  CLOSE_CODE_ROOM_ENDED,
  TYPE_SESSION_CLOSING,
  SESSION_CLOSING_SIZE,
  encodeSessionClosing,
  parseSessionClosing,
  TYPE_ROOM_HELLO,
  TYPE_ROOM_STATE,
  TYPE_ROOM_EVENT,
  TYPE_ROOM_COMMAND,
  ROOM_PROTOCOL_VERSION,
  ROOM_RECORD_HEADER_SIZE,
  MAX_ROOM_RECORD_SIZE,
  MAX_ROOM_NICKNAME_LEN,
  MAX_ROOM_CODE_LEN,
  MAX_ROOM_DISPLAY_NAME_LEN,
  MAX_ROOM_LABEL_LEN,
  MAX_ROOM_IDENTITY_LEN,
  MAX_ROOM_REJECT_MESSAGE_LEN,
  ROOM_CREATOR_TOKEN_SIZE,
  ROOM_KEY_SIZE,
  RESUME_TOKEN_SIZE,
  ROOM_CLIENT_WEB_VIEWER,
  ROOM_CLIENT_WEB_BROADCASTER,
  ROOM_CLIENT_NATIVE,
  ROOM_STATE_FLAG_DYNAMIC,
  ROOM_STATE_FLAG_CREATOR,
  ROOM_STATE_FLAG_ATTACH_OK,
  ROOM_PARTICIPANT_FLAG_STREAMING,
  ROOM_EVENT_PARTICIPANT_JOINED,
  ROOM_EVENT_PARTICIPANT_LEFT,
  ROOM_EVENT_ATTACHMENT_UPDATED,
  ROOM_EVENT_ATTACHMENT_REMOVED,
  ROOM_EVENT_ROOM_ENDING,
  ROOM_EVENT_COMMAND_REJECTED,
  ROOM_COMMAND_ATTACH,
  ROOM_COMMAND_DETACH,
  ROOM_COMMAND_SET_NICKNAME,
  ROOM_COMMAND_END_ROOM,
  ROOM_COMMAND_RESYNC,
  ROOM_COMMAND_PRESENT_SECRET,
  MAX_ROOM_SECRET_LEN,
  ROOM_END_REASON_CREATOR,
  ROOM_DETACH_REASON_EXPIRED,
  ROOM_REJECT_LIMIT,
  RoomUnknownKindError,
  RoomRecordReader,
  encodeRoomRecord,
  parseRoomRecordLength,
  encodeRoomHello,
  parseRoomHello,
  encodeRoomState,
  parseRoomState,
  encodeRoomEvent,
  parseRoomEvent,
  encodeRoomCommand,
  parseRoomCommand,
  normalizeBroadcastId,
  type RoomHello,
  type RoomState,
  type RoomEvent,
  type RoomCommand,
  VIDEO_CHUNK_HEADER_SIZE,
  WIRE_VERSION,
  WireError,
  CarrierRecordParser,
  encodeCarrierPrologue,
  encodeCarrierRecord,
  parseCarrierPrologue,
  encodeClockMapping,
  encodeResumeToken,
  parseResumeToken,
  encodeDecoderConfig,
  encodeStreamFrame,
  encodeStreamFrameHeader,
  encodeTimeSync,
  encodeVideoChunk,
  parseClockMapping,
  encodeViewerCount,
  parseViewerCount,
  parseDecoderConfig,
  parseStreamFrameHeader,
  parseTimeSync,
  parseVideoChunk,
  peekType,
  parseBroadcastAnnounce,
  TYPE_AUDIO_FRAME,
  TYPE_AUDIO_CONFIG,
  AUDIO_FRAME_HEADER_SIZE,
  MAX_AUDIO_PAYLOAD,
  encodeAudioFrame,
  parseAudioFrame,
  encodeAudioConfig,
  parseAudioConfig,
  type AudioConfigMessage,
  type AudioFrameHeader,
  type DecoderConfigMessage,
  type StreamFrameHeader,
  type TimeSyncMessage,
  type VideoChunkHeader,
  TYPE_LOCAL_RELAY_INFO,
  TYPE_LOCAL_RELAY_OFFER,
  CLOSE_CODE_POP_UPLINK_FULL,
  CLOSE_CODE_POP_NO_DEMAND,
  CLOSE_CODE_BROADCASTER_STOPPED,
  LOCAL_RELAY_LINKED,
  LOCAL_RELAY_ON_WALL,
  LOCAL_RELAY_INFO_MIN_SIZE,
  MAX_LOCAL_RELAY_ORIGIN_LEN,
  MAX_LOCAL_RELAY_HANDLE_LEN,
  MAX_LOCAL_RELAY_URL_LEN,
  MAX_LOCAL_RELAY_CANDIDATES,
  MAX_LOCAL_RELAY_HASHES,
  encodeLocalRelayInfo,
  parseLocalRelayInfo,
  encodeLocalRelayOffer,
  parseLocalRelayOffer,
  type LocalRelayInfoMessage,
  type LocalRelayOfferMessage,
  CLOSE_CODE_VOICE_REMOVED,
  ROOM_CAP_VOICE,
  CLOSE_CODE_VOICE_UNAVAILABLE,
  CLOSE_CODE_PUBLISH_MINTED,
  CLOSE_CODE_BROADCAST_FULL,
  CLOSE_CODE_RELAY_FULL,
  MAX_VOICE_NAME_LEN,
  MAX_VOICE_PAYLOAD,
  MAX_VOICE_ROSTER_ENTRIES,
  MAX_VOICE_TARGET,
  MAX_VOICE_TICKET_LEN,
  MAX_VOICE_URL_LEN,
  ROOM_COMMAND_VOICE_JOIN,
  ROOM_EVENT_VOICE_LISTENING,
  MAX_ROOM_PEEK_NAMES,
  ROOM_PEEK_FLAG_ENDED,
  ROOM_PEEK_FLAG_ASKS,
  TYPE_ROOM_PEEK,
  encodeRoomPeek,
  parseRoomPeek,
  type RoomPeek,
  ROOM_EVENT_VOICE_PRIVACY,
  ROOM_EVENT_VOICE_ROSTER_UPDATED,
  ROOM_EVENT_VOICE_TICKET,
  ROOM_VOICE_KIND_GAWK,
  ROOM_VOICE_KIND_MUMBLE,
  ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
  ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
  ROOM_VOICE_USER_DEAF,
  ROOM_VOICE_USER_MUTE,
  ROOM_VOICE_USER_SELF_DEAF,
  ROOM_VOICE_USER_SELF_MUTE,
  ROOM_VOICE_USER_SUPPRESSED,
  TYPE_VOICE_CONTROL,
  TYPE_VOICE_FRAME,
  TYPE_VOICE_HELLO,
  TYPE_VOICE_STATE,
  VOICE_CONTROL_FLAG_SELF_DEAF,
  VOICE_CONTROL_FLAG_SELF_MUTE,
  VOICE_FRAME_FLAG_END,
  VOICE_FRAME_HEADER_SIZE,
  VOICE_HELLO_FLAG_LISTEN_ONLY,
  VOICE_HELLO_FLAG_SELF_DEAF,
  VOICE_HELLO_FLAG_SELF_MUTE,
  VOICE_PROTOCOL_VERSION,
  VOICE_STATE_FLAG_CONNECTED,
  VOICE_STATE_FLAG_SELF_DEAF,
  VOICE_STATE_FLAG_SELF_MUTE,
  VOICE_STATE_FLAG_SERVER_DEAF,
  VOICE_STATE_FLAG_SERVER_MUTE,
  VOICE_STATE_FLAG_SUPPRESSED,
  encodeVoiceControl,
  encodeVoiceFrame,
  encodeVoiceHello,
  encodeVoiceState,
  parseVoiceControl,
  parseVoiceFrame,
  parseVoiceHello,
  parseVoiceState,
  truncateVoiceName,
  CAMERA_NONCE_SIZE,
  MAX_CAMERA_TICKET_LEN,
  MAX_ROOM_CAMERAS,
  MAX_ROOM_STREAM_OWNERS,
  ROOM_CAMERA_FLAG_LIVE,
  ROOM_CAP_CAMERA,
  ROOM_CAP_CHAT,
  ROOM_COMMAND_CAMERA_ATTACH,
  ROOM_COMMAND_CAMERA_START,
  ROOM_COMMAND_CAMERA_STOP,
  ROOM_COMMAND_CAMERA_WATCH,
  ROOM_EVENT_CAMERA_ROSTER_UPDATED,
  ROOM_EVENT_CAMERA_TICKET,
  ROOM_EVENT_CAMERA_VIEW_TICKET,
  type RoomCamera,
  type RoomStreamOwner,
  type VoiceFrameHeader,
  type VoiceRosterEntry,
  TYPE_VIDEO_UNDELIVERABLE,
  VIDEO_UNDELIVERABLE_SIZE,
  TYPE_KEYFRAME_CARRIER,
  encodeKeyframeCarrierPrologue,
  parseKeyframeCarrierPrologue,
  encodeVideoUndeliverable,
  parseVideoUndeliverable,
  CLOSE_CODE_ROOM_REMOVED,
  CLOSE_CODE_ROOM_SHARE_ENDED,
  COMPANION_KEY_SIZE,
  MAX_ROOM_KNOCK_SIZE,
  MAX_ROOM_KNOCKS,
  MAX_SHARE_TICKET_LEN,
  ROOM_ASK_FLAG_KEEPER,
  ROOM_ASK_FLAG_ON,
  ROOM_CAP_ASK,
  ROOM_COMMAND_ADMIT,
  ROOM_COMMAND_CLAIM_SHARE,
  ROOM_COMMAND_DECLINE,
  ROOM_COMMAND_REMOVE,
  ROOM_COMMAND_SET_ASK_TO_JOIN,
  ROOM_COMMAND_SHARE_HANDOFF,
  ROOM_DETACH_REASON_REMOVED,
  ROOM_EVENT_ASK_TO_JOIN,
  ROOM_EVENT_COMPANION_KEY,
  ROOM_EVENT_KNOCK_ANSWERED,
  ROOM_EVENT_KNOCK_QUEUE,
  ROOM_EVENT_PASS,
  ROOM_EVENT_REMOVED,
  ROOM_EVENT_SHARE_ENDED,
  ROOM_EVENT_SHARE_HANDOFF,
  ROOM_KNOCK_ADMITTED,
  ROOM_KNOCK_DECLINED,
  ROOM_KNOCK_ENDED,
  ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE,
  ROOM_KNOCK_EXPIRED,
  ROOM_KNOCK_FLAG_ANSWERABLE,
  ROOM_KNOCK_OUTCOME_CANCELLED,
  ROOM_KNOCK_OUTCOME_DECLINED,
  ROOM_KNOCK_OUTCOME_EXPIRED,
  ROOM_KNOCK_OUTCOME_LET_IN,
  ROOM_KNOCK_REFUSED,
  ROOM_KNOCK_WAITING,
  ROOM_PASS_SIZE,
  ROOM_REJECT_GONE,
  ROOM_SHARE_ENDED_BROWSER,
  ROOM_SHARE_ENDED_TO_DESKTOP,
  SHARE_CLAIM_KEY_SIZE,
  TYPE_ROOM_KNOCK,
  encodeRoomKnock,
  parseRoomKnock,
  type RoomKnock,
} from './wire';

// Golden vectors copied verbatim from gawk-server/wire/wire_test.go
// — the cross-language portability guarantee. Do not regenerate them from
// code; if they change, the wire format changed.
const GOLDEN_VIDEO_CHUNK_HEX = '0101010001020304000500820000005d21dba5f0616263';
const GOLDEN_DECODER_CONFIG_AVC_HEX = '0102000b617663312e3432453032410142e02affe1';
const GOLDEN_DECODER_CONFIG_VP8_HEX = '01020003767038';
const GOLDEN_BROADCAST_ANNOUNCE_HEX = '0103064b375851324d';
const GOLDEN_STREAM_FRAME_HEADER_HEX = '01040100010203040000005d21dba5f00000000600000003';
const GOLDEN_TIME_SYNC_HEX = '01050102030405060708090a0b0c0d0e0f10';
const GOLDEN_TIME_SYNC_REQUEST_HEX = '010500000000000f42400000000000000000';
const GOLDEN_CLOCK_MAPPING_HEX = '0106000000000016e360';
const GOLDEN_CLOCK_MAPPING_NEGATIVE_HEX = '0106fffffffffff0bdc0';
// Reliable-carrier framing.
const GOLDEN_CARRIER_PROLOGUE_HEX = '010a';
const GOLDEN_CARRIER_RECORD_HEX = '0017' + GOLDEN_VIDEO_CHUNK_HEX;
// The length prefix of a record at the inclusive upper boundary: a full delta
// chunk is exactly MAX_DATAGRAM_SIZE (1200 = 0x04b0).
const GOLDEN_CARRIER_MAX_RECORD_PREFIX_HEX = '04b0';
// Viewer count.
const GOLDEN_VIEWER_COUNT_HEX = '010b00000003';
const GOLDEN_VIEWER_COUNT_LARGE_HEX = '010b01020304';

const GOLDEN_AUDIO_FRAME_HEX = '01070000010203040000005d21dba5f0616263';
const GOLDEN_AUDIO_CONFIG_HEX = '010800046f7075730000bb8002';
const GOLDEN_AUDIO_CONFIG_DESC_HEX = '010800046f7075730000bb8002010203';

const goldenStreamFrameHeader: StreamFrameHeader = {
  keyframe: true,
  frameId: 0x01020304,
  timestampUs: 0x0000005d21dba5f0n,
  configLen: 6,
  payloadLen: 3,
};

const goldenVideoChunkHeader: VideoChunkHeader = {
  keyframe: true,
  frameId: 0x01020304,
  chunkIndex: 5,
  chunkCount: 130,
  timestampUs: 0x0000005d21dba5f0n,
};
const goldenVideoChunkPayload = new TextEncoder().encode('abc');

const goldenDecoderConfigAvc: DecoderConfigMessage = {
  codec: 'avc1.42E02A',
  extradata: new Uint8Array([0x01, 0x42, 0xe0, 0x2a, 0xff, 0xe1]),
};
const goldenDecoderConfigVp8: DecoderConfigMessage = {
  codec: 'vp8',
  extradata: new Uint8Array(0),
};

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const goldenTimeSync: TimeSyncMessage = {
  clientTimeUs: 0x0102030405060708n,
  serverTimeUs: 0x090a0b0c0d0e0f10n,
};
const goldenTimeSyncRequest: TimeSyncMessage = {
  clientTimeUs: 1_000_000n,
  serverTimeUs: 0n,
};
const GOLDEN_CLOCK_MAPPING_OFFSET_US = 1_500_000n;
const GOLDEN_CLOCK_MAPPING_NEGATIVE_OFFSET_US = -1_000_000n;

const goldenAudioFrameHeader: AudioFrameHeader = {
  seq: 0x01020304,
  timestampUs: 0x0000005d21dba5f0n,
};
const goldenAudioFramePayload = new TextEncoder().encode('abc');

const goldenAudioConfig: AudioConfigMessage = {
  codec: 'opus',
  sampleRate: 48000,
  channels: 2,
  description: new Uint8Array(0),
};
const goldenAudioConfigDesc: AudioConfigMessage = {
  codec: 'opus',
  sampleRate: 48000,
  channels: 2,
  description: new Uint8Array([0x01, 0x02, 0x03]),
};

describe('constants', () => {
  it('match the Go package', () => {
    expect(MAX_DATAGRAM_SIZE).toBe(1200);
    expect(VIDEO_CHUNK_HEADER_SIZE).toBe(20);
    expect(MAX_CHUNK_PAYLOAD).toBe(1180);
    expect(MAX_CHUNK_COUNT).toBe(3000);
    expect(TYPE_BROADCAST_ANNOUNCE).toBe(0x03);
    expect(TYPE_STREAM_FRAME).toBe(0x04);
    expect(STREAM_FRAME_HEADER_SIZE).toBe(24);
    expect(MAX_KEYFRAME_BYTES).toBe(8 * 1024 * 1024);
    expect(CLOSE_CODE_BROADCAST_ENDED).toBe(4000);
    expect(CLOSE_CODE_PUBLISHER_SUPERSEDED).toBe(4004);
    expect(TYPE_TIME_SYNC).toBe(0x05);
    expect(TYPE_CLOCK_MAPPING).toBe(0x06);
    expect(TYPE_RESUME_TOKEN).toBe(0x09);
    expect(TIME_SYNC_SIZE).toBe(18);
    expect(CLOCK_MAPPING_SIZE).toBe(10);
    expect(CLOSE_CODE_SERVER_DRAINING).toBe(4002);
    expect(CLOSE_CODE_ORIGIN_MOVED).toBe(4003);
    expect(CLOSE_CODE_STRIPE_LEG_ORPHANED).toBe(4005);
    expect(CLOSE_CODE_STRIPE_LEG_DRAINED).toBe(4020);
    expect(CLOSE_CODE_TERMINATED_BY_OPERATOR).toBe(4006);
    expect(CLOSE_CODE_ROOM_ENDED).toBe(4007);
    expect(TYPE_ROOM_HELLO).toBe(0x13);
    expect(TYPE_ROOM_STATE).toBe(0x14);
    expect(TYPE_ROOM_EVENT).toBe(0x15);
    expect(TYPE_ROOM_COMMAND).toBe(0x16);
    expect(TYPE_RELIABLE_CARRIER).toBe(0x0a);
    expect(TYPE_DELIVERY_ACK).toBe(0x0c);
    expect(DELIVERY_ACK_SIZE).toBe(5);
    expect(CARRIER_PROLOGUE_SIZE).toBe(2);
    expect(CARRIER_RECORD_HEADER_SIZE).toBe(2);
    expect(TYPE_VIEWER_COUNT).toBe(0x0b);
    expect(VIEWER_COUNT_SIZE).toBe(6);
    expect(TYPE_AUDIO_FRAME).toBe(0x07);
    expect(TYPE_AUDIO_CONFIG).toBe(0x08);
    expect(AUDIO_FRAME_HEADER_SIZE).toBe(16);
    expect(MAX_AUDIO_PAYLOAD).toBe(1184);
  });
});

describe('golden vectors', () => {
  it('encodes the golden video chunk byte-for-byte', () => {
    const dgram = encodeVideoChunk(goldenVideoChunkHeader, goldenVideoChunkPayload);
    expect(toHex(dgram)).toBe(GOLDEN_VIDEO_CHUNK_HEX);
  });

  it('parses the golden video chunk', () => {
    const { header, payload } = parseVideoChunk(fromHex(GOLDEN_VIDEO_CHUNK_HEX));
    expect(header).toEqual(goldenVideoChunkHeader);
    expect(new TextDecoder().decode(payload)).toBe('abc');
  });

  it('encodes the golden decoder configs byte-for-byte', () => {
    expect(toHex(encodeDecoderConfig(goldenDecoderConfigAvc))).toBe(GOLDEN_DECODER_CONFIG_AVC_HEX);
    expect(toHex(encodeDecoderConfig(goldenDecoderConfigVp8))).toBe(GOLDEN_DECODER_CONFIG_VP8_HEX);
  });

  it('parses the golden decoder configs', () => {
    const avc = parseDecoderConfig(fromHex(GOLDEN_DECODER_CONFIG_AVC_HEX));
    expect(avc.codec).toBe('avc1.42E02A');
    expect(toHex(avc.extradata)).toBe('0142e02affe1');

    const vp8 = parseDecoderConfig(fromHex(GOLDEN_DECODER_CONFIG_VP8_HEX));
    expect(vp8.codec).toBe('vp8');
    expect(vp8.extradata.length).toBe(0);
  });

  it('encodes and parses the golden time syncs byte-for-byte (R5 Q2)', () => {
    expect(toHex(encodeTimeSync(goldenTimeSync))).toBe(GOLDEN_TIME_SYNC_HEX);
    expect(toHex(encodeTimeSync(goldenTimeSyncRequest))).toBe(GOLDEN_TIME_SYNC_REQUEST_HEX);
    expect(parseTimeSync(fromHex(GOLDEN_TIME_SYNC_HEX))).toEqual(goldenTimeSync);
    expect(parseTimeSync(fromHex(GOLDEN_TIME_SYNC_REQUEST_HEX))).toEqual(goldenTimeSyncRequest);
  });

  it('encodes and parses the golden clock mappings byte-for-byte (R5 Q2)', () => {
    expect(toHex(encodeClockMapping(GOLDEN_CLOCK_MAPPING_OFFSET_US))).toBe(GOLDEN_CLOCK_MAPPING_HEX);
    expect(toHex(encodeClockMapping(GOLDEN_CLOCK_MAPPING_NEGATIVE_OFFSET_US))).toBe(
      GOLDEN_CLOCK_MAPPING_NEGATIVE_HEX,
    );
    expect(parseClockMapping(fromHex(GOLDEN_CLOCK_MAPPING_HEX))).toBe(GOLDEN_CLOCK_MAPPING_OFFSET_US);
    expect(parseClockMapping(fromHex(GOLDEN_CLOCK_MAPPING_NEGATIVE_HEX))).toBe(
      GOLDEN_CLOCK_MAPPING_NEGATIVE_OFFSET_US,
    );
  });

  it('rejects malformed time syncs and clock mappings (strict length)', () => {
    // Truncated, oversize, wrong version, wrong type — all drop, never trust.
    expect(() => parseTimeSync(fromHex(GOLDEN_TIME_SYNC_HEX.slice(0, -2)))).toThrow(WireError);
    expect(() => parseTimeSync(fromHex(GOLDEN_TIME_SYNC_HEX + '00'))).toThrow(WireError);
    expect(() => parseTimeSync(fromHex('02' + GOLDEN_TIME_SYNC_HEX.slice(2)))).toThrow(WireError);
    expect(() => parseTimeSync(fromHex(GOLDEN_CLOCK_MAPPING_HEX))).toThrow(WireError);
    expect(() => parseClockMapping(fromHex(GOLDEN_CLOCK_MAPPING_HEX.slice(0, -2)))).toThrow(WireError);
    expect(() => parseClockMapping(fromHex(GOLDEN_CLOCK_MAPPING_HEX + '00'))).toThrow(WireError);
    expect(() => parseClockMapping(fromHex('02' + GOLDEN_CLOCK_MAPPING_HEX.slice(2)))).toThrow(WireError);
    expect(() => parseClockMapping(fromHex(GOLDEN_TIME_SYNC_HEX))).toThrow(WireError);
  });

  it('encodes and parses the golden viewer counts byte-for-byte (R18)', () => {
    expect(toHex(encodeViewerCount(3))).toBe(GOLDEN_VIEWER_COUNT_HEX);
    expect(toHex(encodeViewerCount(0x01020304))).toBe(GOLDEN_VIEWER_COUNT_LARGE_HEX);
    expect(parseViewerCount(fromHex(GOLDEN_VIEWER_COUNT_HEX))).toBe(3);
    expect(parseViewerCount(fromHex(GOLDEN_VIEWER_COUNT_LARGE_HEX))).toBe(0x01020304);
  });

  it('round-trips viewer counts including zero', () => {
    for (const count of [0, 1, 15, 500, 0xffffffff]) {
      expect(parseViewerCount(encodeViewerCount(count))).toBe(count);
    }
  });

  it('rejects malformed viewer counts strictly', () => {
    expect(() => parseViewerCount(fromHex(GOLDEN_VIEWER_COUNT_HEX.slice(0, -2)))).toThrow(WireError);
    expect(() => parseViewerCount(fromHex(GOLDEN_VIEWER_COUNT_HEX + '00'))).toThrow(WireError);
    expect(() => parseViewerCount(fromHex('02' + GOLDEN_VIEWER_COUNT_HEX.slice(2)))).toThrow(WireError);
    // Right length, wrong type (a clock mapping truncated to 6 bytes).
    expect(() => parseViewerCount(fromHex(GOLDEN_CLOCK_MAPPING_HEX.slice(0, VIEWER_COUNT_SIZE * 2)))).toThrow(
      WireError,
    );
  });

  it('encodes the golden audio frame byte-for-byte (R15)', () => {
    const dgram = encodeAudioFrame(goldenAudioFrameHeader, goldenAudioFramePayload);
    expect(toHex(dgram)).toBe(GOLDEN_AUDIO_FRAME_HEX);
  });

  it('parses the golden audio frame', () => {
    const { header, payload } = parseAudioFrame(fromHex(GOLDEN_AUDIO_FRAME_HEX));
    expect(header).toEqual(goldenAudioFrameHeader);
    expect(new TextDecoder().decode(payload)).toBe('abc');
  });

  it('encodes the golden audio configs byte-for-byte (R15)', () => {
    expect(toHex(encodeAudioConfig(goldenAudioConfig))).toBe(GOLDEN_AUDIO_CONFIG_HEX);
    expect(toHex(encodeAudioConfig(goldenAudioConfigDesc))).toBe(GOLDEN_AUDIO_CONFIG_DESC_HEX);
  });

  it('parses the golden audio configs', () => {
    const cfg = parseAudioConfig(fromHex(GOLDEN_AUDIO_CONFIG_HEX));
    expect(cfg.codec).toBe('opus');
    expect(cfg.sampleRate).toBe(48000);
    expect(cfg.channels).toBe(2);
    expect(cfg.description.length).toBe(0);

    const withDesc = parseAudioConfig(fromHex(GOLDEN_AUDIO_CONFIG_DESC_HEX));
    expect(toHex(withDesc.description)).toBe('010203');
  });

  it('rejects malformed audio frames strictly', () => {
    // Truncated header, empty payload, wrong version, wrong type.
    expect(() => parseAudioFrame(fromHex(GOLDEN_AUDIO_FRAME_HEX.slice(0, (AUDIO_FRAME_HEADER_SIZE - 1) * 2)))).toThrow(
      WireError,
    );
    expect(() => parseAudioFrame(fromHex(GOLDEN_AUDIO_FRAME_HEX.slice(0, AUDIO_FRAME_HEADER_SIZE * 2)))).toThrow(
      WireError,
    );
    expect(() => parseAudioFrame(fromHex('02' + GOLDEN_AUDIO_FRAME_HEX.slice(2)))).toThrow(WireError);
    expect(() => parseAudioFrame(fromHex(GOLDEN_VIDEO_CHUNK_HEX))).toThrow(WireError);
    // Encoder refuses empty and oversize payloads.
    expect(() => encodeAudioFrame(goldenAudioFrameHeader, new Uint8Array(0))).toThrow(WireError);
    expect(() => encodeAudioFrame(goldenAudioFrameHeader, new Uint8Array(MAX_AUDIO_PAYLOAD + 1))).toThrow(
      WireError,
    );
  });

  it('rejects malformed audio configs strictly', () => {
    // Truncated tail, wrong version, wrong type, empty codec, overrunning
    // codecLen, zero sampleRate, zero channels.
    expect(() => parseAudioConfig(fromHex(GOLDEN_AUDIO_CONFIG_HEX.slice(0, -2)))).toThrow(WireError);
    expect(() => parseAudioConfig(fromHex('02' + GOLDEN_AUDIO_CONFIG_HEX.slice(2)))).toThrow(WireError);
    expect(() => parseAudioConfig(fromHex(GOLDEN_DECODER_CONFIG_VP8_HEX))).toThrow(WireError);
    expect(() => parseAudioConfig(fromHex('010800' + '00' + GOLDEN_AUDIO_CONFIG_HEX.slice(8)))).toThrow(
      WireError,
    );
    expect(() => parseAudioConfig(fromHex('0108' + '00ff' + GOLDEN_AUDIO_CONFIG_HEX.slice(8)))).toThrow(
      WireError,
    );
    expect(() => parseAudioConfig(fromHex('010800046f707573' + '00000000' + '02'))).toThrow(WireError);
    expect(() => parseAudioConfig(fromHex('010800046f707573' + '0000bb80' + '00'))).toThrow(WireError);
    expect(() => encodeAudioConfig({ ...goldenAudioConfig, sampleRate: 0 })).toThrow(WireError);
    expect(() => encodeAudioConfig({ ...goldenAudioConfig, channels: 0 })).toThrow(WireError);
    expect(() => encodeAudioConfig({ ...goldenAudioConfig, codec: '' })).toThrow(WireError);
  });

  it('round-trips a max-payload audio frame at exactly MAX_DATAGRAM_SIZE', () => {
    const payload = new Uint8Array(MAX_AUDIO_PAYLOAD).fill(0x5a);
    const dgram = encodeAudioFrame({ seq: 0xffffffff, timestampUs: 1n }, payload);
    expect(dgram.length).toBe(MAX_DATAGRAM_SIZE);
    const parsed = parseAudioFrame(dgram);
    expect(parsed.header.seq).toBe(0xffffffff);
    expect(parsed.payload.length).toBe(MAX_AUDIO_PAYLOAD);
  });

  it('parses the golden broadcast announce', () => {
    const id = parseBroadcastAnnounce(fromHex(GOLDEN_BROADCAST_ANNOUNCE_HEX));
    expect(id).toBe('K7XQ2M');
  });

  it('encodes the golden stream frame header byte-for-byte', () => {
    expect(toHex(encodeStreamFrameHeader(goldenStreamFrameHeader))).toBe(GOLDEN_STREAM_FRAME_HEADER_HEX);
  });

  it('parses the golden stream frame header', () => {
    expect(parseStreamFrameHeader(fromHex(GOLDEN_STREAM_FRAME_HEADER_HEX))).toEqual(goldenStreamFrameHeader);
  });

  it('encodes and parses the golden carrier prologue + record byte-for-byte (R19)', () => {
    expect(toHex(encodeCarrierPrologue())).toBe(GOLDEN_CARRIER_PROLOGUE_HEX);
    expect(() => parseCarrierPrologue(fromHex(GOLDEN_CARRIER_PROLOGUE_HEX))).not.toThrow();

    const dgram = fromHex(GOLDEN_VIDEO_CHUNK_HEX);
    expect(toHex(encodeCarrierRecord(dgram))).toBe(GOLDEN_CARRIER_RECORD_HEX);

    const parser = new CarrierRecordParser();
    const records = parser.push(fromHex(GOLDEN_CARRIER_RECORD_HEX));
    expect(records.length).toBe(1);
    expect(toHex(records[0])).toBe(GOLDEN_VIDEO_CHUNK_HEX);
    expect(parser.hasPartial()).toBe(false);
  });
});

describe('carrier record parser (R19)', () => {
  it('reassembles records split across arbitrary chunk boundaries', () => {
    const a = encodeCarrierRecord(fromHex(GOLDEN_VIDEO_CHUNK_HEX));
    const b = encodeCarrierRecord(fromHex(GOLDEN_DECODER_CONFIG_AVC_HEX));
    const stream = new Uint8Array(a.length + b.length);
    stream.set(a, 0);
    stream.set(b, a.length);

    // Every possible split point yields the same two records.
    for (let split = 0; split <= stream.length; split++) {
      const parser = new CarrierRecordParser();
      const records = [
        ...parser.push(stream.subarray(0, split)),
        ...parser.push(stream.subarray(split)),
      ];
      expect(records.map(toHex)).toEqual([GOLDEN_VIDEO_CHUNK_HEX, GOLDEN_DECODER_CONFIG_AVC_HEX]);
      expect(parser.hasPartial()).toBe(false);
    }
  });

  it('returns copies that own their buffers (transfer-safe)', () => {
    const parser = new CarrierRecordParser();
    const [record] = parser.push(encodeCarrierRecord(new Uint8Array([1, 2, 3])));
    expect(record.byteOffset).toBe(0);
    expect(record.buffer.byteLength).toBe(3);
  });

  it('reports a partial record buffered at a truncation point', () => {
    const parser = new CarrierRecordParser();
    const record = encodeCarrierRecord(fromHex(GOLDEN_VIDEO_CHUNK_HEX));
    expect(parser.push(record.subarray(0, 5))).toEqual([]);
    expect(parser.hasPartial()).toBe(true);
  });

  it('throws on a zero or oversize declared length', () => {
    expect(() => new CarrierRecordParser().push(new Uint8Array([0x00, 0x00, 0x42]))).toThrow(WireError);
    const oversize = new Uint8Array(2);
    new DataView(oversize.buffer).setUint16(0, MAX_DATAGRAM_SIZE + 1);
    expect(() => new CarrierRecordParser().push(oversize)).toThrow(WireError);
  });

  // The inclusive upper boundary of the uint16 length prefix. A full delta
  // chunk is exactly MAX_DATAGRAM_SIZE, so this is the *common* record on a
  // carrier — not an exotic edge — and it must survive both the framing and a
  // read split landing on the boundary itself.
  it('round-trips a record whose datagram is exactly MAX_DATAGRAM_SIZE', () => {
    const dgram = encodeVideoChunk(
      { keyframe: false, frameId: 43, chunkIndex: 1, chunkCount: 2, timestampUs: 7654321n },
      new Uint8Array(MAX_CHUNK_PAYLOAD).fill(0xab),
    );
    expect(dgram.length).toBe(MAX_DATAGRAM_SIZE);

    const record = encodeCarrierRecord(dgram);
    expect(record.length).toBe(CARRIER_RECORD_HEADER_SIZE + MAX_DATAGRAM_SIZE);
    expect(toHex(record.subarray(0, CARRIER_RECORD_HEADER_SIZE))).toBe(
      GOLDEN_CARRIER_MAX_RECORD_PREFIX_HEX,
    );

    // A second record behind it: the boundary must not swallow or truncate
    // what follows on the same carrier stream.
    const trailer = encodeCarrierRecord(fromHex(GOLDEN_VIDEO_CHUNK_HEX));
    const stream = new Uint8Array(record.length + trailer.length);
    stream.set(record, 0);
    stream.set(trailer, record.length);

    for (const split of [record.length - 1, record.length, record.length + 1]) {
      const parser = new CarrierRecordParser();
      const records = [
        ...parser.push(stream.subarray(0, split)),
        ...parser.push(stream.subarray(split)),
      ];
      expect(records.map(toHex)).toEqual([toHex(dgram), GOLDEN_VIDEO_CHUNK_HEX]);
      expect(parser.hasPartial()).toBe(false);
    }
  });

  it('rejects oversize and empty datagrams at encode', () => {
    expect(() => encodeCarrierRecord(new Uint8Array(0))).toThrow(WireError);
    expect(() => encodeCarrierRecord(new Uint8Array(MAX_DATAGRAM_SIZE + 1))).toThrow(WireError);
  });

  it('rejects a bad prologue', () => {
    expect(() => parseCarrierPrologue(new Uint8Array([0x01]))).toThrow(WireError);
    expect(() => parseCarrierPrologue(new Uint8Array([0x02, 0x0a]))).toThrow(WireError);
    expect(() => parseCarrierPrologue(new Uint8Array([0x01, 0x04]))).toThrow(WireError);
  });
});

describe('stream frame round trip', () => {
  it('encodes header + config + payload and parses the header back', () => {
    const config = new Uint8Array([0x01, 0x02, 0x00, 0x03, 0x76, 0x70, 0x38]); // a vp8 DecoderConfig datagram
    const payload = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00]);
    const msg = encodeStreamFrame({ keyframe: true, frameId: 7, timestampUs: 99n }, config, payload);

    expect(peekType(msg).msgType).toBe(TYPE_STREAM_FRAME);
    const header = parseStreamFrameHeader(msg);
    expect(header).toEqual({
      keyframe: true,
      frameId: 7,
      timestampUs: 99n,
      configLen: config.length,
      payloadLen: payload.length,
    });
    // Body slices land where the lengths say.
    const cfg = msg.subarray(STREAM_FRAME_HEADER_SIZE, STREAM_FRAME_HEADER_SIZE + header.configLen);
    const pay = msg.subarray(STREAM_FRAME_HEADER_SIZE + header.configLen);
    expect(toHex(cfg)).toBe(toHex(config));
    expect(toHex(pay)).toBe(toHex(payload));
  });

  it('supports a keyframe with no embedded config', () => {
    const payload = new Uint8Array([1, 2, 3]);
    const msg = encodeStreamFrame({ keyframe: true, frameId: 0, timestampUs: 0n }, new Uint8Array(0), payload);
    const header = parseStreamFrameHeader(msg);
    expect(header.configLen).toBe(0);
    expect(header.payloadLen).toBe(3);
  });

  it('rejects headers that are too short or mistyped', () => {
    expect(() => parseStreamFrameHeader(new Uint8Array(23))).toThrow(/too short/);
    const badType = encodeStreamFrameHeader(goldenStreamFrameHeader);
    badType[1] = 0x01;
    expect(() => parseStreamFrameHeader(badType)).toThrow(/stream frame/);
  });

  it('rejects a declared body exceeding MAX_KEYFRAME_BYTES', () => {
    expect(() =>
      encodeStreamFrameHeader({ keyframe: true, frameId: 0, timestampUs: 0n, configLen: 0, payloadLen: MAX_KEYFRAME_BYTES }),
    ).toThrow(WireError);
    // Parse must also reject an untrusted oversize declaration.
    const buf = encodeStreamFrameHeader({ keyframe: true, frameId: 0, timestampUs: 0n, configLen: 0, payloadLen: 1 });
    new DataView(buf.buffer).setUint32(20, MAX_KEYFRAME_BYTES);
    expect(() => parseStreamFrameHeader(buf)).toThrow(WireError);
  });
});

describe('peekType', () => {
  it('reports version and type without validating them', () => {
    expect(peekType(fromHex(GOLDEN_VIDEO_CHUNK_HEX))).toEqual({
      version: WIRE_VERSION,
      msgType: TYPE_VIDEO_CHUNK,
    });
    expect(peekType(new Uint8Array([0xff, 0xee]))).toEqual({ version: 0xff, msgType: 0xee });
  });

  it('throws on datagrams shorter than the prefix', () => {
    expect(() => peekType(new Uint8Array(0))).toThrow(WireError);
    expect(() => peekType(new Uint8Array([0x01]))).toThrow(WireError);
  });
});

describe('video chunk round trip', () => {
  it.each([
    ['keyframe', { keyframe: true, frameId: 42, chunkIndex: 0, chunkCount: 3, timestampUs: 1234567n }, new TextEncoder().encode('hello')],
    ['delta frame', { keyframe: false, frameId: 43, chunkIndex: 2, chunkCount: 3, timestampUs: 7654321n }, new Uint8Array([0xde, 0xad, 0xbe, 0xef])],
    ['empty payload', { keyframe: false, frameId: 0, chunkIndex: 0, chunkCount: 1, timestampUs: 0n }, new Uint8Array(0)],
    ['max payload', { keyframe: true, frameId: 0xffffffff, chunkIndex: MAX_CHUNK_COUNT - 1, chunkCount: MAX_CHUNK_COUNT, timestampUs: 0xffffffffffffffffn }, new Uint8Array(MAX_CHUNK_PAYLOAD).fill(0xab)],
  ] satisfies [string, VideoChunkHeader, Uint8Array][])('%s', (_name, header, payload) => {
    const dgram = encodeVideoChunk(header, payload);
    expect(dgram.length).toBeLessThanOrEqual(MAX_DATAGRAM_SIZE);
    const parsed = parseVideoChunk(dgram);
    expect(parsed.header).toEqual(header);
    expect(toHex(parsed.payload)).toBe(toHex(payload));
  });

  it('parses payloads from subarray views with a non-zero byteOffset', () => {
    const dgram = encodeVideoChunk(goldenVideoChunkHeader, goldenVideoChunkPayload);
    const padded = new Uint8Array(dgram.length + 7);
    padded.set(dgram, 7);
    const { header, payload } = parseVideoChunk(padded.subarray(7));
    expect(header).toEqual(goldenVideoChunkHeader);
    expect(new TextDecoder().decode(payload)).toBe('abc');
  });
});

describe('decoder config round trip', () => {
  it.each([
    ['h264 with extradata', { codec: 'avc1.640028', extradata: new Uint8Array([0x01, 0x64, 0x00, 0x28]) }],
    ['vp9 empty extradata', { codec: 'vp09.00.40.08', extradata: new Uint8Array(0) }],
    ['single char codec', { codec: 'x', extradata: new Uint8Array([0x00]) }],
  ] satisfies [string, DecoderConfigMessage][])('%s', (_name, config) => {
    const dgram = encodeDecoderConfig(config);
    expect(peekType(dgram).msgType).toBe(TYPE_DECODER_CONFIG);
    const parsed = parseDecoderConfig(dgram);
    expect(parsed.codec).toBe(config.codec);
    expect(toHex(parsed.extradata)).toBe(toHex(config.extradata));
  });
});

describe('error cases', () => {
  const validChunk = fromHex(GOLDEN_VIDEO_CHUNK_HEX);

  it('rejects malformed video chunks', () => {
    expect(() => parseVideoChunk(new Uint8Array(0))).toThrow(/too short/);
    expect(() => parseVideoChunk(validChunk.subarray(0, 19))).toThrow(/too short/);
    const badVersion = validChunk.slice();
    badVersion[0] = 0x02;
    expect(() => parseVideoChunk(badVersion)).toThrow(/version/);
    const badType = validChunk.slice();
    badType[1] = TYPE_DECODER_CONFIG;
    expect(() => parseVideoChunk(badType)).toThrow(/type/);
    const zeroCount = validChunk.slice();
    zeroCount[10] = 0;
    zeroCount[11] = 0;
    expect(() => parseVideoChunk(zeroCount)).toThrow(/index/);
    const indexBeyondCount = validChunk.slice();
    indexBeyondCount[8] = 0;
    indexBeyondCount[9] = 130; // chunkIndex == chunkCount
    expect(() => parseVideoChunk(indexBeyondCount)).toThrow(/index/);
    // The relay caps keyframe reassembly at MAX_CHUNK_COUNT chunks and
    // counts anything above it as a bad datagram; the TS side must agree.
    const overMaxCount = validChunk.slice();
    const view = new DataView(overMaxCount.buffer);
    view.setUint16(10, MAX_CHUNK_COUNT + 1);
    expect(() => parseVideoChunk(overMaxCount)).toThrow(/count/);
  });

  it('accepts an exactly header-sized chunk with empty payload', () => {
    const { payload } = parseVideoChunk(validChunk.subarray(0, VIDEO_CHUNK_HEADER_SIZE));
    expect(payload.length).toBe(0);
  });

  it('rejects invalid video chunk encode inputs', () => {
    const header = { keyframe: false, frameId: 0, chunkIndex: 0, chunkCount: 1, timestampUs: 0n };
    expect(() => encodeVideoChunk(header, new Uint8Array(MAX_CHUNK_PAYLOAD + 1))).toThrow(/payload/);
    expect(() => encodeVideoChunk({ ...header, chunkCount: 0 }, new Uint8Array(0))).toThrow(/index/);
    expect(() => encodeVideoChunk({ ...header, chunkIndex: 3, chunkCount: 3 }, new Uint8Array(0))).toThrow(/index/);
    // The broadcaster is the side that *produces* chunk counts: encoding a
    // frame the relay would drop as bad must fail loudly here, not silently
    // black-hole the keyframe server-side.
    expect(() => encodeVideoChunk({ ...header, chunkIndex: 0, chunkCount: MAX_CHUNK_COUNT + 1 }, new Uint8Array(0))).toThrow(/count/);
  });

  it('rejects malformed decoder configs', () => {
    expect(() => parseDecoderConfig(new Uint8Array([0x01, 0x02, 0x00]))).toThrow(/too short/);
    expect(() => parseDecoderConfig(new Uint8Array([0x02, 0x02, 0x00, 0x01, 0x78]))).toThrow(/version/);
    expect(() => parseDecoderConfig(new Uint8Array([0x01, 0x01, 0x00, 0x01, 0x78]))).toThrow(/type/);
    expect(() => parseDecoderConfig(new Uint8Array([0x01, 0x02, 0x00, 0x05, 0x76, 0x70, 0x38]))).toThrow(/overruns/);
    expect(() => parseDecoderConfig(new Uint8Array([0x01, 0x02, 0x00, 0x00]))).toThrow(/codec/);
  });

  it('rejects invalid decoder config encode inputs', () => {
    expect(() => encodeDecoderConfig({ codec: '', extradata: new Uint8Array(0) })).toThrow(/codec/);
    expect(() => encodeDecoderConfig({ codec: 'a'.repeat(256), extradata: new Uint8Array(0) })).toThrow(/codec/);
    expect(() =>
      encodeDecoderConfig({ codec: 'vp8', extradata: new Uint8Array(MAX_DATAGRAM_SIZE) }),
    ).toThrow(/exceeds/);
    // Exactly at the limit is fine: 4 + 3 + 1193 = 1200.
    const atLimit = encodeDecoderConfig({
      codec: 'vp8',
      extradata: new Uint8Array(MAX_DATAGRAM_SIZE - 4 - 3),
    });
    expect(atLimit.length).toBe(MAX_DATAGRAM_SIZE);
  });

  it('rejects malformed broadcast announces', () => {
    expect(() => parseBroadcastAnnounce(new Uint8Array(0))).toThrow(/too short/);
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x03]))).toThrow(/too short/);
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x02, 0x03, 0x01, 0x4b]))).toThrow(/version/);
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x02, 0x01, 0x4b]))).toThrow(/type/);
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x03, 0x02, 0x4b]))).toThrow(/length/);
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x03, 0x01, 0x6b]))).toThrow(/invalid character/); // lowercase 'k'
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x03, 0x01, 0x30]))).toThrow(/invalid character/); // '0'
    expect(() => parseBroadcastAnnounce(new Uint8Array([0x01, 0x03, 0x01, 0x4f]))).toThrow(/invalid character/); // 'O'
  });
});

// ResumeToken. Golden vector copied verbatim from
// wire_test.go goldenResumeTokenHex.
const GOLDEN_RESUME_TOKEN_HEX = '010910000102030405060708090a0b0c0d0e0f';

describe('resume token (R17 W2)', () => {
  const goldenToken = fromHex('000102030405060708090a0b0c0d0e0f');

  it('encodes the golden resume token byte-for-byte', () => {
    expect(toHex(encodeResumeToken(goldenToken))).toBe(GOLDEN_RESUME_TOKEN_HEX);
  });

  it('parses the golden resume token', () => {
    expect(Array.from(parseResumeToken(fromHex(GOLDEN_RESUME_TOKEN_HEX)))).toEqual(
      Array.from(goldenToken),
    );
  });

  it('round-trips arbitrary tokens', () => {
    for (const token of [new Uint8Array([0x42]), new Uint8Array(255).fill(0xab)]) {
      expect(Array.from(parseResumeToken(encodeResumeToken(token)))).toEqual(Array.from(token));
    }
  });

  it('rejects malformed resume tokens', () => {
    expect(() => parseResumeToken(new Uint8Array(0))).toThrow(/too short/);
    expect(() => parseResumeToken(new Uint8Array([0x01, 0x09]))).toThrow(/too short/);
    expect(() => parseResumeToken(new Uint8Array([0x02, 0x09, 0x01, 0x42]))).toThrow(/version/);
    expect(() => parseResumeToken(new Uint8Array([0x01, 0x03, 0x01, 0x42]))).toThrow(/type/);
    expect(() => parseResumeToken(new Uint8Array([0x01, 0x09, 0x00]))).toThrow(/resume token/);
    expect(() => parseResumeToken(new Uint8Array([0x01, 0x09, 0x05, 0x42]))).toThrow(/resume token/);
    expect(() => parseResumeToken(new Uint8Array([0x01, 0x09, 0x01, 0x42, 0x43]))).toThrow(/resume token/);
    expect(() => encodeResumeToken(new Uint8Array(0))).toThrow(WireError);
    expect(() => encodeResumeToken(new Uint8Array(256))).toThrow(WireError);
  });
});

// The in-band close notice. Byte-identical to gawk-server/wire
// closing_test.go goldenSessionClosingHex.
describe('SessionClosing (R57)', () => {
  const GOLDEN_SESSION_CLOSING_HEX = '011700000fa4';

  it('encodes the golden notice byte-for-byte and parses it back', () => {
    expect(TYPE_SESSION_CLOSING).toBe(0x17);
    expect(SESSION_CLOSING_SIZE).toBe(6);
    expect(toHex(encodeSessionClosing(CLOSE_CODE_PUBLISHER_SUPERSEDED))).toBe(GOLDEN_SESSION_CLOSING_HEX);
    expect(parseSessionClosing(fromHex(GOLDEN_SESSION_CLOSING_HEX))).toBe(CLOSE_CODE_PUBLISHER_SUPERSEDED);
  });

  it('round-trips every noticed code', () => {
    for (const c of [
      CLOSE_CODE_BROADCAST_ENDED,
      CLOSE_CODE_PUBLISHER_SUPERSEDED,
      CLOSE_CODE_TERMINATED_BY_OPERATOR,
      CLOSE_CODE_POP_UPLINK_FULL,
    ]) {
      expect(parseSessionClosing(encodeSessionClosing(c))).toBe(c);
    }
  });

  // R74: 4012 PopUplinkFull is noticed too. closing_test.go
  // goldenSessionClosingPopUplinkFullHex.
  it('encodes the golden 4012 notice byte-for-byte', () => {
    expect(toHex(encodeSessionClosing(CLOSE_CODE_POP_UPLINK_FULL))).toBe('011700000fac');
    expect(parseSessionClosing(fromHex('011700000fac'))).toBe(4012);
  });

  // R78: 4014 BroadcasterStopped is noticed to viewers (docs/79 D5).
  // closing_test.go goldenSessionClosingBroadcasterStoppedHex.
  it('encodes the golden 4014 notice byte-for-byte', () => {
    expect(CLOSE_CODE_BROADCASTER_STOPPED).toBe(4014);
    expect(toHex(encodeSessionClosing(CLOSE_CODE_BROADCASTER_STOPPED))).toBe('011700000fae');
    expect(parseSessionClosing(fromHex('011700000fae'))).toBe(4014);
  });

  // R33: 4017 PublishMinted is noticed before a mint-only publish closes
  // (docs/83 D3). closing_test.go goldenSessionClosingPublishMintedHex.
  it('encodes the golden 4017 notice byte-for-byte', () => {
    expect(CLOSE_CODE_PUBLISH_MINTED).toBe(4017);
    expect(CLOSE_CODE_PUBLISH_MINTED).toBe(CLOSE_CODE_VOICE_UNAVAILABLE + 1);
    expect(toHex(encodeSessionClosing(CLOSE_CODE_PUBLISH_MINTED))).toBe('011700000fb1');
    expect(parseSessionClosing(fromHex('011700000fb1'))).toBe(4017);
  });

  // 4018 BroadcastFull / 4019 RelayFull are noticed before the relay closes
  // a viewer it refused for capacity (BUGS.md fix 2026-11-06).
  // closing_test.go goldenSessionClosingBroadcastFullHex / RelayFullHex.
  it('encodes the golden 4018 and 4019 notices byte-for-byte', () => {
    expect(CLOSE_CODE_BROADCAST_FULL).toBe(4018);
    expect(CLOSE_CODE_BROADCAST_FULL).toBe(CLOSE_CODE_PUBLISH_MINTED + 1);
    expect(CLOSE_CODE_RELAY_FULL).toBe(4019);
    expect(toHex(encodeSessionClosing(CLOSE_CODE_BROADCAST_FULL))).toBe('011700000fb2');
    expect(parseSessionClosing(fromHex('011700000fb2'))).toBe(4018);
    expect(toHex(encodeSessionClosing(CLOSE_CODE_RELAY_FULL))).toBe('011700000fb3');
    expect(parseSessionClosing(fromHex('011700000fb3'))).toBe(4019);
  });

  it('is strict: exact size, version, type, and the gawk code range', () => {
    expect(() => parseSessionClosing(fromHex('011700000f'))).toThrow(WireError);
    expect(() => parseSessionClosing(fromHex('011700000fa400'))).toThrow(WireError);
    expect(() => parseSessionClosing(fromHex('021700000fa4'))).toThrow(WireError);
    expect(() => parseSessionClosing(fromHex('010900000fa4'))).toThrow(WireError);
    expect(() => parseSessionClosing(fromHex('011700000f9f'))).toThrow(WireError);
    expect(() => parseSessionClosing(fromHex('0117000013 88'.replace(' ', '')))).toThrow(WireError);
    expect(() => encodeSessionClosing(0)).toThrow(WireError);
    expect(() => encodeSessionClosing(5000)).toThrow(WireError);
  });
});

// The join-time delivery ack. Golden vectors are
// byte-identical to gawk-server/wire's — this is the mirror that keeps them so.
describe('DeliveryAck (R21)', () => {
  const GOLDEN_DVR_HEX = '010c020bb8';
  const GOLDEN_DATAGRAMS_HEX = '010c000000';

  it('matches the Go golden vectors', () => {
    expect(toHex(encodeDeliveryAck('dvr', 3000))).toBe(GOLDEN_DVR_HEX);
    expect(toHex(encodeDeliveryAck('datagrams', 0))).toBe(GOLDEN_DATAGRAMS_HEX);
  });

  it('round-trips every mode', () => {
    for (const mode of ['datagrams', 'reliable', 'dvr'] as const) {
      for (const bufferMs of [0, 1, 1000, 3000, 65535]) {
        expect(parseDeliveryAck(encodeDeliveryAck(mode, bufferMs))).toEqual({ mode, bufferMs });
      }
    }
  });

  it('rejects malformed acks strictly', () => {
    const good = encodeDeliveryAck('dvr', 3000);
    expect(() => parseDeliveryAck(good.subarray(0, 4))).toThrow();
    expect(() => parseDeliveryAck(fromHex('010c020bb800'))).toThrow();
    expect(() => parseDeliveryAck(fromHex('020c020bb8'))).toThrow(); // version
    expect(() => parseDeliveryAck(fromHex('010b020bb8'))).toThrow(); // type
    // An unknown mode must throw, not silently read as datagrams.
    expect(() => parseDeliveryAck(fromHex('010c090bb8'))).toThrow();
  });
});

// The telemetry hello. Golden vectors are byte-identical to gawk-server/wire's
// — this is one of the mirrors that keeps them so.
describe('TelemetryHello (R28)', () => {
  const GOLDEN_HEX =
    '010d0107d000012345000102030405060708090a0ba1a2a3a4a5a6a7a81a2b3c4d5e6f';
  const GOLDEN_DISABLED_HEX =
    '010d000000' + '000000000000000000000000000000000000000000000000000000000000';
  const GOLDEN_TOKEN = '00012345000102030405060708090a0ba1a2a3a4a5a6a7a8';
  const GOLDEN_KEY = '1a2b3c4d5e6f';

  it('matches the Go golden vectors', () => {
    expect(
      toHex(
        encodeTelemetryHello({
          enabled: true,
          reportIntervalMs: 2000,
          token: GOLDEN_TOKEN,
          broadcastKey: GOLDEN_KEY,
        }),
      ),
    ).toBe(GOLDEN_HEX);
    expect(
      toHex(
        encodeTelemetryHello({
          enabled: false,
          reportIntervalMs: 0,
          token: '0'.repeat(48),
          broadcastKey: '0'.repeat(12),
        }),
      ),
    ).toBe(GOLDEN_DISABLED_HEX);
  });

  it('parses the Go golden vectors', () => {
    expect(parseTelemetryHello(fromHex(GOLDEN_HEX))).toEqual({
      enabled: true,
      reportIntervalMs: 2000,
      token: GOLDEN_TOKEN,
      broadcastKey: GOLDEN_KEY,
    });
    const off = parseTelemetryHello(fromHex(GOLDEN_DISABLED_HEX));
    expect(off.enabled).toBe(false);
  });

  it('round-trips', () => {
    for (const enabled of [true, false]) {
      for (const reportIntervalMs of [0, 1, 500, 2000, 65535]) {
        const msg = { enabled, reportIntervalMs, token: GOLDEN_TOKEN, broadcastKey: GOLDEN_KEY };
        expect(parseTelemetryHello(encodeTelemetryHello(msg))).toEqual(msg);
      }
    }
  });

  it('rejects malformed hellos strictly', () => {
    const good = encodeTelemetryHello({
      enabled: true,
      reportIntervalMs: 2000,
      token: GOLDEN_TOKEN,
      broadcastKey: GOLDEN_KEY,
    });
    expect(() => parseTelemetryHello(good.subarray(0, TELEMETRY_HELLO_SIZE - 1))).toThrow(WireError);
    expect(() => parseTelemetryHello(fromHex(GOLDEN_HEX + '00'))).toThrow(WireError);
    expect(() => parseTelemetryHello(fromHex('02' + GOLDEN_HEX.slice(2)))).toThrow(/version/);
    expect(() => parseTelemetryHello(fromHex('010c' + GOLDEN_HEX.slice(4)))).toThrow(/type/);
    // A reserved flag bit means a future field this build would misread.
    expect(() => parseTelemetryHello(fromHex('010d02' + GOLDEN_HEX.slice(6)))).toThrow(/reserved/);
  });

  it('rejects fixed-width fields of the wrong size on encode', () => {
    const base = { enabled: true, reportIntervalMs: 2000, token: GOLDEN_TOKEN, broadcastKey: GOLDEN_KEY };
    expect(() => encodeTelemetryHello({ ...base, token: GOLDEN_TOKEN.slice(2) })).toThrow(WireError);
    expect(() => encodeTelemetryHello({ ...base, broadcastKey: 'zzzzzzzzzzzz' })).toThrow(WireError);
  });

  // The sessionId projection. The nonce below is the same one Go's
  // TestGoldenTelemetrySessionToken mints against, so both languages pin the
  // same 24 characters — this is the value the relay records, the ingest
  // re-derives, the dashboard prints and the viewer overlay shows.
  it('derives the sessionId a token names, from the nonce alone', () => {
    expect(telemetrySessionId(GOLDEN_TOKEN)).toBe('000102030405060708090a0b');
    expect(telemetrySessionId(GOLDEN_TOKEN)).toHaveLength(TELEMETRY_SESSION_ID_LEN);
    // Neither the expiry hour nor the tag leaks into it: change them and the
    // id is unmoved — the same session under a re-mint would be a different
    // session, and the tag is the half that must never be displayed.
    expect(telemetrySessionId('ffffffff' + GOLDEN_TOKEN.slice(8, 32) + '0'.repeat(16))).toBe(
      telemetrySessionId(GOLDEN_TOKEN),
    );
    expect(() => telemetrySessionId(GOLDEN_TOKEN.slice(2))).toThrow(WireError);
    expect(() => telemetrySessionId('z'.repeat(48))).toThrow(WireError);
  });
});

// The stripe suppression signal. Golden vectors are
// byte-identical to gawk-server/wire's.
describe('StripeState (R30)', () => {
  const GOLDEN_STRIPED_HEX = '0110010300';
  const GOLDEN_UNSTRIPED_HEX = '0110000000';

  it('exposes the mirrored constants', () => {
    expect(TYPE_STRIPE_STATE).toBe(0x10);
    expect(STRIPE_STATE_SIZE).toBe(5);
    expect(MAX_STRIPE_LEGS).toBe(4);
  });

  it('matches the Go golden vectors', () => {
    expect(toHex(encodeStripeState({ striped: true, stripeN: 3 }))).toBe(GOLDEN_STRIPED_HEX);
    expect(toHex(encodeStripeState({ striped: false, stripeN: 0 }))).toBe(GOLDEN_UNSTRIPED_HEX);
  });

  it('round-trips every legal shape', () => {
    for (let n = 1; n <= MAX_STRIPE_LEGS; n++) {
      expect(parseStripeState(encodeStripeState({ striped: true, stripeN: n }))).toEqual({
        striped: true,
        stripeN: n,
      });
    }
    expect(parseStripeState(encodeStripeState({ striped: false, stripeN: 0 }))).toEqual({
      striped: false,
      stripeN: 0,
    });
  });

  it('rejects malformed messages strictly', () => {
    const good = encodeStripeState({ striped: true, stripeN: 2 });
    expect(() => parseStripeState(good.subarray(0, STRIPE_STATE_SIZE - 1))).toThrow(WireError);
    expect(() => parseStripeState(fromHex('011001030000'))).toThrow(WireError); // long
    expect(() => parseStripeState(fromHex('0210010300'))).toThrow(WireError); // version
    expect(() => parseStripeState(fromHex('0101010300'))).toThrow(WireError); // type
    expect(() => parseStripeState(fromHex('0110030300'))).toThrow(WireError); // unknown flag bit
    expect(() => parseStripeState(fromHex('0110010000'))).toThrow(WireError); // striped, zero n
    expect(() => parseStripeState(fromHex('0110010500'))).toThrow(WireError); // striped, n > max
    expect(() => parseStripeState(fromHex('0110000100'))).toThrow(WireError); // unstriped, nonzero n
  });

  it('refuses bad shapes at encode too', () => {
    expect(() => encodeStripeState({ striped: true, stripeN: 0 })).toThrow(WireError);
    expect(() => encodeStripeState({ striped: true, stripeN: MAX_STRIPE_LEGS + 1 })).toThrow(WireError);
    expect(() => encodeStripeState({ striped: false, stripeN: 1 })).toThrow(WireError);
  });

  it('assigns stripe ordinals with parity at the tail', () => {
    // Data chunks keep their index; parity follows the data, preserving the
    // measured tail-of-burst position per leg.
    expect(stripeOrdinal(7, 20, null)).toBe(7);
    expect(stripeOrdinal(0, 20, 0)).toBe(20);
    expect(stripeOrdinal(0, 20, 1)).toBe(21);
    // A 20-chunk k=2 frame at N=3: parity lands on legs 2 and 0, and on each
    // leg its ordinal is the highest that leg carries.
    const legOf = (d: number) => d % 3;
    expect(legOf(stripeOrdinal(0, 20, 0))).toBe(2);
    expect(legOf(stripeOrdinal(0, 20, 1))).toBe(0);
  });
});

// --- RelayIdentity (0x11) + TelemetryEndpoint (0x12) ---
// Golden vectors restated byte-identically from gawk-server/wire/wire_test.go.

const GOLDEN_RELAY_IDENTITY_HEX = '01110006312e34322e30096761776b20686f6d65';
const GOLDEN_RELAY_IDENTITY_NO_NAME_HEX = '01110006312e34322e3000';
// R40 (docs/71 §9.3): the same identity with the screening notice appended.
const GOLDEN_RELAY_IDENTITY_SCREENING_HEX = '01110006312e34322e30096761776b20686f6d6501';
const GOLDEN_TELEMETRY_ENDPOINT_HEX =
  '011200003068747470733a2f2f6761776b2e6578616d706c652e636f6d2f6170692f74656c656d657472792f76312f696e67657374';
const GOLDEN_TELEMETRY_ENDPOINT_URL = 'https://gawk.example.com/api/telemetry/v1/ingest';

describe('relay identity (0x11)', () => {
  it('encodes the golden vectors byte-identically', () => {
    expect(toHex(encodeRelayIdentity({ serverVersion: '1.42.0', name: 'gawk home' }))).toBe(
      GOLDEN_RELAY_IDENTITY_HEX,
    );
    expect(toHex(encodeRelayIdentity({ serverVersion: '1.42.0', name: '' }))).toBe(
      GOLDEN_RELAY_IDENTITY_NO_NAME_HEX,
    );
    // Notices 0 writes no byte: a relay with the notice off stays identical
    // to the pre-R40 shape.
    expect(toHex(encodeRelayIdentity({ serverVersion: '1.42.0', name: 'gawk home', notices: 0 }))).toBe(
      GOLDEN_RELAY_IDENTITY_HEX,
    );
    expect(
      toHex(
        encodeRelayIdentity({ serverVersion: '1.42.0', name: 'gawk home', notices: RELAY_NOTICE_SCREENING }),
      ),
    ).toBe(GOLDEN_RELAY_IDENTITY_SCREENING_HEX);
  });

  it('parses the golden vectors', () => {
    expect(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_HEX))).toEqual({
      serverVersion: '1.42.0',
      name: 'gawk home',
      notices: 0,
    });
    expect(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_NO_NAME_HEX))).toEqual({
      serverVersion: '1.42.0',
      name: '',
      notices: 0,
    });
    const screening = parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_SCREENING_HEX));
    expect(screening).toEqual({ serverVersion: '1.42.0', name: 'gawk home', notices: RELAY_NOTICE_SCREENING });
    expect(relayScreens(screening)).toBe(true);
    expect(relayScreens(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_HEX)))).toBe(false);
  });

  // The extension-point contract: trailing bytes still parse. Since R40 the
  // first of them is the notices byte; everything after it is ignored, and
  // unknown notice bits are not an error.
  it('tolerates trailing extension bytes', () => {
    expect(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_HEX + 'a1b2c3'))).toEqual({
      serverVersion: '1.42.0',
      name: 'gawk home',
      notices: 0xa1,
    });
    // 0xa1 has bit 0 set; 0xa2 does not, and its other bits mean nothing yet.
    expect(relayScreens(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_HEX + 'a1b2c3')))).toBe(true);
    expect(relayScreens(parseRelayIdentity(fromHex(GOLDEN_RELAY_IDENTITY_HEX + 'a2')))).toBe(false);
  });

  it('rejects nonzero flags and length overruns', () => {
    const flagged = fromHex(GOLDEN_RELAY_IDENTITY_HEX);
    flagged[2] = 0x01;
    expect(() => parseRelayIdentity(flagged)).toThrow(/reserved flag/);

    const overrun = fromHex(GOLDEN_RELAY_IDENTITY_HEX);
    overrun[3] = 0xff;
    expect(() => parseRelayIdentity(overrun)).toThrow(/out of range|overruns/);

    const nameOverrun = fromHex(GOLDEN_RELAY_IDENTITY_HEX);
    nameOverrun[10] = 0x40;
    expect(() => parseRelayIdentity(nameOverrun)).toThrow(/overruns/);

    const badUtf8 = fromHex(GOLDEN_RELAY_IDENTITY_HEX);
    badUtf8[11] = 0xff;
    expect(() => parseRelayIdentity(badUtf8)).toThrow(/UTF-8/);
  });
});

describe('telemetry endpoint (0x12)', () => {
  it('round-trips the golden vector byte-identically', () => {
    expect(toHex(encodeTelemetryEndpoint(GOLDEN_TELEMETRY_ENDPOINT_URL))).toBe(
      GOLDEN_TELEMETRY_ENDPOINT_HEX,
    );
    expect(parseTelemetryEndpoint(fromHex(GOLDEN_TELEMETRY_ENDPOINT_HEX))).toBe(
      GOLDEN_TELEMETRY_ENDPOINT_URL,
    );
  });

  it('tolerates trailing extension bytes', () => {
    expect(parseTelemetryEndpoint(fromHex(GOLDEN_TELEMETRY_ENDPOINT_HEX + '7f'))).toBe(
      GOLDEN_TELEMETRY_ENDPOINT_URL,
    );
  });

  it('rejects nonzero flags, overruns, and non-https URLs', () => {
    const flagged = fromHex(GOLDEN_TELEMETRY_ENDPOINT_HEX);
    flagged[2] = 0x80;
    expect(() => parseTelemetryEndpoint(flagged)).toThrow(/reserved flag/);

    const overrun = fromHex(GOLDEN_TELEMETRY_ENDPOINT_HEX);
    overrun[3] = 0x01;
    overrun[4] = 0x00;
    expect(() => parseTelemetryEndpoint(overrun)).toThrow(/overruns/);

    expect(() => encodeTelemetryEndpoint('http://insecure.example/x')).toThrow(/https/);
    expect(() => encodeTelemetryEndpoint('not a url')).toThrow(/non-URL byte|parse/);
  });
});

// --- Room control protocol (0x13–0x16) --------------------------------------
// Golden vectors restated byte-identically from gawk-server/wire/room_test.go
// (the same concatenation pieces, so a diff against Go lines up). Do not
// regenerate them from code; if they change, the wire format changed.

// RoomHello: protocol 1, clientKind 1 (web-broadcaster), wantCaps 0,
// nickname "tuhis".
const GOLDEN_ROOM_HELLO_HEX = '0113010100057475686973';
// One room record framing the golden RoomHello (11 bytes).
const GOLDEN_ROOM_RECORD_HEX = '000b' + GOLDEN_ROOM_HELLO_HEX;
// RoomState, dynamic room right after /room/new: flags dynamic|creator
// (0x03), caps none, seq 7, yourID 1, code "5UP4XW", no display name,
// creator token 00..0f, key 1a2b3c4d5e6f, one attachment (ABCDEF, label
// "tuhis", live, 3 viewers), one participant (id 1, web-broadcaster,
// streaming, "tuhis", no identity).
const GOLDEN_ROOM_STATE_DYNAMIC_HEX =
  '0114' + '03' + '00' + '00000007' + '0001' +
  '06355550345857' + '00' +
  '10000102030405060708090a0b0c0d0e0f' +
  '061a2b3c4d5e6f' +
  '01' + '06414243444546' + '057475686973' + '01' + '00000003' +
  '0001' + '0001' + '01' + '02' + '057475686973' + '00';
// RoomState, static room, empty: flags attachOK (0x04), caps none, seq 0,
// yourID 2, code "TuhisRoom", display name "Tuhis' room", no token, no key,
// no attachments, one participant (id 2, web-viewer, no flags, "viewer").
const GOLDEN_ROOM_STATE_STATIC_HEX =
  '0114' + '04' + '00' + '00000000' + '0002' +
  '095475686973526f6f6d' + '0b54756869732720726f6f6d' + '00' + '00' + '00' +
  '0001' + '0002' + '00' + '00' + '06766965776572' + '00';
// RoomEvent ParticipantJoined, seq 8: id 3, native, streaming, "pc".
const GOLDEN_ROOM_EVENT_JOINED_HEX = '011500000008' + '01' + '0003' + '02' + '02' + '027063' + '00';
// RoomEvent ParticipantLeft, seq 9, id 3.
const GOLDEN_ROOM_EVENT_LEFT_HEX = '011500000009' + '02' + '0003';
// RoomEvent AttachmentUpdated, seq 13: ABCDEF, "tuhis", AWAY, 12 viewers.
const GOLDEN_ROOM_EVENT_ATTACHMENT_UPDATED_HEX =
  '01150000000d' + '12' + '06414243444546' + '057475686973' + '00' + '0000000c';
// RoomEvent AttachmentRemoved, seq 10: ABCDEF, reason expired (2).
const GOLDEN_ROOM_EVENT_ATTACHMENT_REMOVED_HEX = '01150000000a' + '11' + '06414243444546' + '02';
// RoomEvent RoomEnding, seq 11, reason creator (2).
const GOLDEN_ROOM_EVENT_ENDING_HEX = '01150000000b' + '20' + '02';
// RoomEvent CommandRejected, seq 12: command attach (1), reason limit (1),
// message "room full".
const GOLDEN_ROOM_EVENT_REJECTED_HEX = '01150000000c' + '30' + '01' + '01' + '09726f6f6d2066756c6c';
// RoomCommand Attach: ABCDEF, resume token a0..af, label "tuhis".
const GOLDEN_ROOM_COMMAND_ATTACH_HEX =
  '0116' + '01' + '06414243444546' + '10a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' + '057475686973';
// RoomCommand Detach ABCDEF.
const GOLDEN_ROOM_COMMAND_DETACH_HEX = '0116' + '02' + '06414243444546';
// RoomCommand SetNickname "tuhis".
const GOLDEN_ROOM_COMMAND_NICK_HEX = '0116' + '03' + '057475686973';
// RoomCommand EndRoom / Resync: no payload.
const GOLDEN_ROOM_COMMAND_END_HEX = '011604';
const GOLDEN_ROOM_COMMAND_RESYNC_HEX = '011605';
// RoomCommand PresentSecret "s3cret".
const GOLDEN_ROOM_COMMAND_SECRET_HEX = '0116' + '06' + '06733363726574';

const goldenRoomHello: RoomHello = {
  protocol: 1,
  clientKind: ROOM_CLIENT_WEB_BROADCASTER,
  wantCaps: 0,
  nickname: 'tuhis',
};
const goldenCreatorToken = fromHex('000102030405060708090a0b0c0d0e0f');
const goldenResumeToken = fromHex('a0a1a2a3a4a5a6a7a8a9aaabacadaeaf');

const goldenRoomStateDynamic: RoomState = {
  flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR,
  caps: 0,
  seq: 7,
  yourId: 1,
  code: '5UP4XW',
  displayName: '',
  creatorToken: goldenCreatorToken,
  key: new Uint8Array([0x1a, 0x2b, 0x3c, 0x4d, 0x5e, 0x6f]),
  attachments: [{ broadcastId: 'ABCDEF', label: 'tuhis', live: true, viewerCount: 3 }],
  participants: [
    { id: 1, kind: ROOM_CLIENT_WEB_BROADCASTER, flags: ROOM_PARTICIPANT_FLAG_STREAMING, nickname: 'tuhis', identity: '' },
  ],
};
const goldenRoomStateStatic: RoomState = {
  flags: ROOM_STATE_FLAG_ATTACH_OK,
  caps: 0,
  seq: 0,
  yourId: 2,
  code: 'TuhisRoom',
  displayName: "Tuhis' room",
  creatorToken: new Uint8Array(0),
  key: new Uint8Array(0),
  attachments: [],
  participants: [{ id: 2, kind: ROOM_CLIENT_WEB_VIEWER, flags: 0, nickname: 'viewer', identity: '' }],
};

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

describe('room control protocol (R42)', () => {
  it('exposes the mirrored constants', () => {
    expect(ROOM_PROTOCOL_VERSION).toBe(1);
    expect(ROOM_RECORD_HEADER_SIZE).toBe(2);
    expect(MAX_ROOM_RECORD_SIZE).toBe(16384);
    expect(MAX_ROOM_NICKNAME_LEN).toBe(32);
    expect(MAX_ROOM_CODE_LEN).toBe(32);
    expect(MAX_ROOM_DISPLAY_NAME_LEN).toBe(64);
    expect(MAX_ROOM_LABEL_LEN).toBe(32);
    expect(MAX_ROOM_IDENTITY_LEN).toBe(64);
    expect(MAX_ROOM_REJECT_MESSAGE_LEN).toBe(128);
    expect(ROOM_CREATOR_TOKEN_SIZE).toBe(16);
    expect(ROOM_KEY_SIZE).toBe(6);
    expect(RESUME_TOKEN_SIZE).toBe(16);
  });

  it('encodes and parses the golden RoomHello byte-identically', () => {
    expect(toHex(encodeRoomHello(goldenRoomHello))).toBe(GOLDEN_ROOM_HELLO_HEX);
    expect(parseRoomHello(fromHex(GOLDEN_ROOM_HELLO_HEX))).toEqual(goldenRoomHello);
  });

  it('frames and unframes the golden room record', () => {
    const want = fromHex(GOLDEN_ROOM_RECORD_HEX);
    expect(toHex(encodeRoomRecord(fromHex(GOLDEN_ROOM_HELLO_HEX)))).toBe(GOLDEN_ROOM_RECORD_HEX);
    expect(parseRoomRecordLength(want)).toBe(11);
    expect(() => parseRoomRecordLength(new Uint8Array([0x00]))).toThrow(WireError);
    expect(() => parseRoomRecordLength(new Uint8Array([0x00, 0x00]))).toThrow(WireError);
    expect(() => parseRoomRecordLength(new Uint8Array([0x00, 0x01]))).toThrow(WireError);
    expect(() => parseRoomRecordLength(new Uint8Array([0xff, 0xff]))).toThrow(WireError);
    expect(() => encodeRoomRecord(new Uint8Array(1))).toThrow(WireError);
    expect(() => encodeRoomRecord(new Uint8Array(MAX_ROOM_RECORD_SIZE + 1))).toThrow(WireError);
    // The inclusive upper boundary frames.
    expect(encodeRoomRecord(new Uint8Array(MAX_ROOM_RECORD_SIZE)).length).toBe(
      ROOM_RECORD_HEADER_SIZE + MAX_ROOM_RECORD_SIZE,
    );
  });

  it.each([
    ['dynamic', GOLDEN_ROOM_STATE_DYNAMIC_HEX, goldenRoomStateDynamic],
    ['static', GOLDEN_ROOM_STATE_STATIC_HEX, goldenRoomStateStatic],
  ] satisfies [string, string, RoomState][])('encodes and parses the golden %s RoomState', (_name, hex, want) => {
    expect(toHex(encodeRoomState(want))).toBe(hex);
    const got = parseRoomState(fromHex(hex));
    expect(got).toEqual(want);
    expect(toHex(got.creatorToken)).toBe(toHex(want.creatorToken));
  });

  it.each([
    [
      'joined',
      GOLDEN_ROOM_EVENT_JOINED_HEX,
      {
        seq: 8,
        kind: ROOM_EVENT_PARTICIPANT_JOINED,
        participant: { id: 3, kind: ROOM_CLIENT_NATIVE, flags: ROOM_PARTICIPANT_FLAG_STREAMING, nickname: 'pc', identity: '' },
      },
    ],
    ['left', GOLDEN_ROOM_EVENT_LEFT_HEX, { seq: 9, kind: ROOM_EVENT_PARTICIPANT_LEFT, participant: { id: 3 } }],
    [
      'attachment updated',
      GOLDEN_ROOM_EVENT_ATTACHMENT_UPDATED_HEX,
      {
        seq: 13,
        kind: ROOM_EVENT_ATTACHMENT_UPDATED,
        attachment: { broadcastId: 'ABCDEF', label: 'tuhis', live: false, viewerCount: 12 },
      },
    ],
    [
      'attachment removed',
      GOLDEN_ROOM_EVENT_ATTACHMENT_REMOVED_HEX,
      {
        seq: 10,
        kind: ROOM_EVENT_ATTACHMENT_REMOVED,
        attachment: { broadcastId: 'ABCDEF' },
        reason: ROOM_DETACH_REASON_EXPIRED,
      },
    ],
    ['ending', GOLDEN_ROOM_EVENT_ENDING_HEX, { seq: 11, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR }],
    [
      'rejected',
      GOLDEN_ROOM_EVENT_REJECTED_HEX,
      {
        seq: 12,
        kind: ROOM_EVENT_COMMAND_REJECTED,
        command: ROOM_COMMAND_ATTACH,
        reason: ROOM_REJECT_LIMIT,
        message: 'room full',
      },
    ],
  ] satisfies [string, string, RoomEvent][])('encodes and parses the golden %s RoomEvent', (_name, hex, want) => {
    expect(toHex(encodeRoomEvent(want))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(want);
  });

  it.each([
    [
      'attach',
      GOLDEN_ROOM_COMMAND_ATTACH_HEX,
      { kind: ROOM_COMMAND_ATTACH, broadcastId: 'ABCDEF', resumeToken: goldenResumeToken, label: 'tuhis' },
    ],
    ['detach', GOLDEN_ROOM_COMMAND_DETACH_HEX, { kind: ROOM_COMMAND_DETACH, broadcastId: 'ABCDEF' }],
    ['nick', GOLDEN_ROOM_COMMAND_NICK_HEX, { kind: ROOM_COMMAND_SET_NICKNAME, nickname: 'tuhis' }],
    ['end', GOLDEN_ROOM_COMMAND_END_HEX, { kind: ROOM_COMMAND_END_ROOM }],
    ['resync', GOLDEN_ROOM_COMMAND_RESYNC_HEX, { kind: ROOM_COMMAND_RESYNC }],
    ['secret', GOLDEN_ROOM_COMMAND_SECRET_HEX, { kind: ROOM_COMMAND_PRESENT_SECRET, secret: 's3cret' }],
  ] satisfies [string, string, RoomCommand][])('encodes and parses the golden %s RoomCommand', (_name, hex, want) => {
    expect(toHex(encodeRoomCommand(want))).toBe(hex);
    expect(parseRoomCommand(fromHex(hex))).toEqual(want);
  });

  // The reserved chat/voice ranges: an unknown kind is reported as such
  // with the header fields filled in, so a reader can skip the record and a
  // relay can answer ROOM_REJECT_UNSUPPORTED.
  it('reports reserved kinds with the header fields filled in', () => {
    const ev = catchError(() => parseRoomEvent(fromHex('0115000000014041')));
    expect(ev).toBeInstanceOf(RoomUnknownKindError);
    expect(ev).toBeInstanceOf(WireError);
    expect((ev as RoomUnknownKindError).seq).toBe(1);
    expect((ev as RoomUnknownKindError).kind).toBe(0x40);

    // 0x50 is VoiceJoin since R79; 0x5e is still reserved.
    const cmd = catchError(() => parseRoomCommand(fromHex('01165e00')));
    expect(cmd).toBeInstanceOf(RoomUnknownKindError);
    expect((cmd as RoomUnknownKindError).kind).toBe(0x5e);
    expect((cmd as RoomUnknownKindError).seq).toBeUndefined();

    expect(() => encodeRoomEvent({ seq: 0, kind: 0x4f } as unknown as RoomEvent)).toThrow(RoomUnknownKindError);
    expect(() => encodeRoomCommand({ kind: 0x5f } as unknown as RoomCommand)).toThrow(RoomUnknownKindError);
  });

  it('rejects malformed hellos strictly', () => {
    const hello = fromHex(GOLDEN_ROOM_HELLO_HEX);
    // Trailing bytes are a framing error on strict messages.
    expect(() => parseRoomHello(fromHex(GOLDEN_ROOM_HELLO_HEX + '00'))).toThrow(/trailing/);
    const mutate = (i: number, v: number): Uint8Array => {
      const bad = hello.slice();
      bad[i] = v;
      return bad;
    };
    expect(() => parseRoomHello(mutate(2, 2))).toThrow(/protocol/);
    expect(() => parseRoomHello(mutate(3, 3))).toThrow(/client kind/);
    expect(() => parseRoomHello(mutate(4, 0x10))).toThrow(/reserved capability/); // 0x04 is ROOM_CAP_CAMERA since R89, 0x08 ROOM_CAP_ASK since R97
    expect(() => parseRoomHello(mutate(5, 0x20))).toThrow(/overruns/);
    expect(() => parseRoomHello(mutate(6, 0xff))).toThrow(/UTF-8/);
    expect(() => parseRoomHello(hello.subarray(0, 5))).toThrow(/too short/);
    expect(() => parseRoomHello(fromHex('02' + GOLDEN_ROOM_HELLO_HEX.slice(2)))).toThrow(/version/);
    expect(() => parseRoomHello(fromHex(GOLDEN_ROOM_STATE_STATIC_HEX))).toThrow(/type/);
    expect(() => encodeRoomHello({ ...goldenRoomHello, nickname: 'x'.repeat(MAX_ROOM_NICKNAME_LEN + 1) })).toThrow(
      WireError,
    );
    expect(() => encodeRoomHello({ ...goldenRoomHello, nickname: '\ud800' })).toThrow(/UTF-8/);
    expect(() => encodeRoomHello({ ...goldenRoomHello, protocol: 2 })).toThrow(WireError);
    expect(() => encodeRoomHello({ ...goldenRoomHello, clientKind: 3 })).toThrow(WireError);
    expect(() => encodeRoomHello({ ...goldenRoomHello, wantCaps: 0x10 })).toThrow(WireError);
    // A multi-byte nickname is measured in UTF-8 bytes, like Go's len().
    expect(parseRoomHello(encodeRoomHello({ ...goldenRoomHello, nickname: 'ääää' })).nickname).toBe('ääää');
  });

  it('rejects malformed states strictly', () => {
    const state = fromHex(GOLDEN_ROOM_STATE_DYNAMIC_HEX);
    const mutate = (i: number, v: number): Uint8Array => {
      const bad = state.slice();
      bad[i] = v;
      return bad;
    };
    expect(() => parseRoomState(mutate(2, 0x08))).toThrow(/reserved flag/);
    expect(() => parseRoomState(mutate(3, 0x10))).toThrow(/reserved capability/); // 0x04 is ROOM_CAP_CAMERA since R89, 0x08 ROOM_CAP_ASK since R97
    expect(() => parseRoomState(state.subarray(0, state.length - 1))).toThrow(/truncated/);
    expect(() => parseRoomState(fromHex(GOLDEN_ROOM_STATE_DYNAMIC_HEX + '00'))).toThrow(/trailing/);
    expect(() => parseRoomState(mutate(17, 0x05))).toThrow(/creator token/); // token length neither 0 nor 16
    expect(() => parseRoomState(mutate(10, 0x00))).toThrow(WireError); // empty code (then misaligned)
    expect(() => parseRoomState(state.subarray(0, 14))).toThrow(/too short/);
    expect(() => encodeRoomState({ ...goldenRoomStateDynamic, creatorToken: new Uint8Array([1]) })).toThrow(
      /creator token/,
    );
    expect(() => encodeRoomState({ ...goldenRoomStateDynamic, code: '' })).toThrow(/empty code/);
    expect(() => encodeRoomState({ ...goldenRoomStateDynamic, flags: 0x08 })).toThrow(/reserved flag/);
    expect(() => encodeRoomState({ ...goldenRoomStateDynamic, caps: 0x10 })).toThrow(/reserved capability/);
    expect(() =>
      encodeRoomState({
        ...goldenRoomStateDynamic,
        attachments: [{ broadcastId: '0OIL11', label: '', live: false, viewerCount: 0 }],
      }),
    ).toThrow(/broadcast id/);
    expect(() =>
      encodeRoomState({
        ...goldenRoomStateDynamic,
        participants: [{ id: 1, kind: 0, flags: 0x80, nickname: '', identity: '' }],
      }),
    ).toThrow(/reserved participant flag/);
    expect(() =>
      encodeRoomState({
        ...goldenRoomStateDynamic,
        participants: [{ id: 1, kind: 3, flags: 0, nickname: '', identity: '' }],
      }),
    ).toThrow(/participant kind/);
    // Reserved attachment flag bits and participant kinds reject on parse too
    // (attachment flags at byte 56, participant kind at byte 65).
    expect(() => parseRoomState(mutate(56, 0x03))).toThrow(/reserved attachment flag/);
    expect(() => parseRoomState(mutate(65, 0x03))).toThrow(/participant kind/);
  });

  it('rejects malformed events strictly', () => {
    const ev = fromHex(GOLDEN_ROOM_EVENT_JOINED_HEX);
    expect(() => parseRoomEvent(fromHex(GOLDEN_ROOM_EVENT_JOINED_HEX + '00'))).toThrow(/trailing/);
    expect(() => parseRoomEvent(ev.subarray(0, 6))).toThrow(/too short/);
    expect(() => parseRoomEvent(ev.subarray(0, ev.length - 1))).toThrow(/truncated|overruns/);
    expect(() => parseRoomEvent(fromHex(GOLDEN_ROOM_COMMAND_ATTACH_HEX))).toThrow(/type/);
    // A reserved kind with the wrong header length is still a short-message
    // error, never an unknown-kind one.
    expect(() => parseRoomEvent(fromHex('011500000001'))).toThrow(/too short/);
  });

  it('rejects malformed commands strictly and normalizes broadcast IDs', () => {
    const cmd = fromHex(GOLDEN_ROOM_COMMAND_ATTACH_HEX);
    const bad = cmd.slice();
    bad[10] = 0x0f; // token length 15
    expect(() => parseRoomCommand(bad)).toThrow(/resume token/);
    expect(() =>
      encodeRoomCommand({ kind: ROOM_COMMAND_ATTACH, broadcastId: 'ABCDEF', resumeToken: new Uint8Array([1]), label: '' }),
    ).toThrow(/resume token/);
    // Broadcast IDs normalize on parse: a lower-case ID on the wire is
    // accepted and returned upper-case, so the relay never compares raw.
    const lower = parseRoomCommand(fromHex('0116' + '02' + '06616263646566'));
    expect(lower).toEqual({ kind: ROOM_COMMAND_DETACH, broadcastId: 'ABCDEF' });
    expect(() => parseRoomCommand(fromHex('0116' + '02' + '06304f494c3131'))).toThrow(/broadcast id/);
    expect(() => parseRoomCommand(fromHex('011604ff'))).toThrow(/trailing/);
    expect(() => parseRoomCommand(fromHex('0116'))).toThrow(/too short/);
    // ...and on encode.
    expect(toHex(encodeRoomCommand({ kind: ROOM_COMMAND_DETACH, broadcastId: 'abcdef' }))).toBe(
      GOLDEN_ROOM_COMMAND_DETACH_HEX,
    );
    expect(() => encodeRoomCommand({ kind: ROOM_COMMAND_DETACH, broadcastId: '0OIL11' })).toThrow(/broadcast id/);
    expect(() => encodeRoomCommand({ kind: ROOM_COMMAND_DETACH, broadcastId: 'ABCDE' })).toThrow(/broadcast id/);
  });

  it('normalizes broadcast IDs like the relay', () => {
    expect(normalizeBroadcastId('23456a')).toBe('23456A');
    expect(normalizeBroadcastId('234567')).toBe('234567');
    for (const bad of ['2345', '2345678', '23456O', '234560', '23456I', '234561', '23456L', '23456l', 'ßßß']) {
      expect(() => normalizeBroadcastId(bad)).toThrow(WireError);
    }
  });

  it('returns creator and resume tokens as views of the input record', () => {
    const state = fromHex(GOLDEN_ROOM_STATE_DYNAMIC_HEX);
    const tok = parseRoomState(state).creatorToken;
    expect(tok.buffer).toBe(state.buffer);
    expect(toHex(tok)).toBe('000102030405060708090a0b0c0d0e0f');
    const cmd = fromHex(GOLDEN_ROOM_COMMAND_ATTACH_HEX);
    const parsed = parseRoomCommand(cmd);
    expect(parsed.kind).toBe(ROOM_COMMAND_ATTACH);
    if (parsed.kind === ROOM_COMMAND_ATTACH) expect(parsed.resumeToken.buffer).toBe(cmd.buffer);
  });
});

describe('room record reader (R42)', () => {
  it('reassembles records split across arbitrary chunk boundaries', () => {
    const a = encodeRoomRecord(fromHex(GOLDEN_ROOM_HELLO_HEX));
    const b = encodeRoomRecord(fromHex(GOLDEN_ROOM_STATE_DYNAMIC_HEX));
    const c = encodeRoomRecord(fromHex(GOLDEN_ROOM_COMMAND_END_HEX));
    const stream = new Uint8Array(a.length + b.length + c.length);
    stream.set(a, 0);
    stream.set(b, a.length);
    stream.set(c, a.length + b.length);

    // Every possible split point yields the same three records.
    for (let split = 0; split <= stream.length; split++) {
      const reader = new RoomRecordReader();
      const records = [...reader.push(stream.subarray(0, split)), ...reader.push(stream.subarray(split))];
      expect(records.map(toHex)).toEqual([
        GOLDEN_ROOM_HELLO_HEX,
        GOLDEN_ROOM_STATE_DYNAMIC_HEX,
        GOLDEN_ROOM_COMMAND_END_HEX,
      ]);
      expect(reader.hasPartial()).toBe(false);
    }
  });

  it('returns copies that own their buffers and reports a partial record', () => {
    const reader = new RoomRecordReader();
    const record = encodeRoomRecord(fromHex(GOLDEN_ROOM_HELLO_HEX));
    expect(reader.push(record.subarray(0, 5))).toEqual([]);
    expect(reader.hasPartial()).toBe(true);
    const [got] = reader.push(record.subarray(5));
    expect(got.byteOffset).toBe(0);
    expect(got.buffer.byteLength).toBe(11);
    expect(toHex(got)).toBe(GOLDEN_ROOM_HELLO_HEX);
    expect(reader.hasPartial()).toBe(false);
  });

  it('throws on a zero, one-byte, or oversize declared length', () => {
    expect(() => new RoomRecordReader().push(new Uint8Array([0x00, 0x00, 0x01]))).toThrow(WireError);
    expect(() => new RoomRecordReader().push(new Uint8Array([0x00, 0x01, 0x01]))).toThrow(WireError);
    const oversize = new Uint8Array(2);
    new DataView(oversize.buffer).setUint16(0, MAX_ROOM_RECORD_SIZE + 1);
    expect(() => new RoomRecordReader().push(oversize)).toThrow(WireError);
    // A one-byte push is not a decision yet: the length is unknown.
    const reader = new RoomRecordReader();
    expect(reader.push(new Uint8Array([0x00]))).toEqual([]);
    expect(reader.hasPartial()).toBe(true);
  });

  it('feeds parsed messages straight to the typed parsers', () => {
    const reader = new RoomRecordReader();
    const [hello, ev] = reader.push(
      new Uint8Array([
        ...encodeRoomRecord(encodeRoomHello(goldenRoomHello)),
        ...encodeRoomRecord(fromHex(GOLDEN_ROOM_EVENT_ENDING_HEX)),
      ]),
    );
    expect(parseRoomHello(hello)).toEqual(goldenRoomHello);
    expect(parseRoomEvent(ev)).toEqual({ seq: 11, kind: ROOM_EVENT_ROOM_ENDING, reason: ROOM_END_REASON_CREATOR });
  });
});

// R74 PoP relays (docs/76 §9). Golden vectors byte-identical to
// gawk-server/wire/localrelay_test.go — restated here, never imported.
const GOLDEN_LOCAL_RELAY_INFO_LINKED_HEX =
  '01180003' +
  '0d417373656d626c792032303236' +
  '1468747470733a2f2f6761776b2e696f696f2e6669' +
  '0d617373656d626c792d32303236';
const GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX = '011800000d417373656d626c7920323032360000';
const GOLDEN_LOCAL_RELAY_OFFER_HEX =
  '011900' +
  '2436663163326433652d346135622d346336642d386537662d303132333435363738396162' +
  '0d417373656d626c792032303236' +
  '00000e10' +
  '02' +
  '002668747470733a2f2f702d376b326d39782e706f702e6761776b2e696f696f2e66693a34343333' +
  '00' +
  '001968747470733a2f2f3139322e3136382e312e32303a34343333' +
  '02' +
  '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f' +
  '202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f';

const goldenLocalRelayInfoLinked: LocalRelayInfoMessage = {
  linked: true,
  onWall: true,
  name: 'Assembly 2026',
  homeOrigin: 'https://gawk.ioio.fi',
  wallCode: 'assembly-2026',
};
const goldenLocalRelayInfoStandalone: LocalRelayInfoMessage = {
  linked: false,
  onWall: false,
  name: 'Assembly 2026',
  homeOrigin: '',
  wallCode: '',
};

function goldenLocalRelayOffer(): LocalRelayOfferMessage {
  const h1 = new Uint8Array(32);
  const h2 = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    h1[i] = i;
    h2[i] = 0x20 + i;
  }
  return {
    handle: '6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab',
    name: 'Assembly 2026',
    validity: 3600,
    candidates: [
      { url: 'https://p-7k2m9x.pop.gawk.ioio.fi:4433', hashes: [] },
      { url: 'https://192.168.1.20:4433', hashes: [h1, h2] },
    ],
  };
}

function withByte(hex: string, at: number, v: number): Uint8Array {
  const b = fromHex(hex);
  b[at] = v;
  return b;
}

function concatBytes(...parts: (Uint8Array | number[])[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

describe('R74 constants', () => {
  it('match the Go package', () => {
    expect(TYPE_LOCAL_RELAY_INFO).toBe(0x18);
    expect(TYPE_LOCAL_RELAY_OFFER).toBe(0x19);
    expect(CLOSE_CODE_POP_UPLINK_FULL).toBe(4012);
    expect(CLOSE_CODE_POP_NO_DEMAND).toBe(4013);
    expect(LOCAL_RELAY_LINKED).toBe(0x01);
    expect(LOCAL_RELAY_ON_WALL).toBe(0x02);
    expect(LOCAL_RELAY_INFO_MIN_SIZE).toBe(7);
    expect(MAX_LOCAL_RELAY_ORIGIN_LEN).toBe(128);
    expect(MAX_LOCAL_RELAY_HANDLE_LEN).toBe(64);
    expect(MAX_LOCAL_RELAY_URL_LEN).toBe(256);
    expect(MAX_LOCAL_RELAY_CANDIDATES).toBe(4);
    expect(MAX_LOCAL_RELAY_HASHES).toBe(2);
  });
});

describe('local relay info (0x18)', () => {
  it('encodes and parses the golden vectors', () => {
    expect(toHex(encodeLocalRelayInfo(goldenLocalRelayInfoLinked))).toBe(GOLDEN_LOCAL_RELAY_INFO_LINKED_HEX);
    expect(parseLocalRelayInfo(fromHex(GOLDEN_LOCAL_RELAY_INFO_LINKED_HEX))).toEqual(goldenLocalRelayInfoLinked);
    expect(toHex(encodeLocalRelayInfo(goldenLocalRelayInfoStandalone))).toBe(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX);
    expect(parseLocalRelayInfo(fromHex(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX))).toEqual(
      goldenLocalRelayInfoStandalone,
    );
  });

  it('tolerates trailing bytes and unknown state bits', () => {
    expect(parseLocalRelayInfo(fromHex(GOLDEN_LOCAL_RELAY_INFO_LINKED_HEX + 'a1b2c3'))).toEqual(
      goldenLocalRelayInfoLinked,
    );
    const info = parseLocalRelayInfo(withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, 3, 0xfd));
    expect(info.linked).toBe(true);
    expect(info.onWall).toBe(false);
  });

  it('applies the home-origin rule on both sides', () => {
    const ok = [
      '',
      'https://gawk.ioio.fi',
      'https://gawk.ioio.fi:8443',
      'https://192.168.1.20:4433',
      'https://[fd00::1]:4433',
      'https://a',
      'https://a:65535',
      'http://localhost',
      'http://localhost:5173',
      'http://127.0.0.1',
      'http://127.0.0.1:4480',
    ];
    for (const o of ok) {
      const msg = encodeLocalRelayInfo({ linked: o !== '', onWall: false, name: 'x', homeOrigin: o, wallCode: '' });
      expect(parseLocalRelayInfo(msg).homeOrigin).toBe(o);
    }
    const bad = [
      'https://gawk.ioio.fi/',
      'https://gawk.ioio.fi/app',
      'https://gawk.ioio.fi?x=1',
      'https://gawk.ioio.fi#f',
      'https://user@gawk.ioio.fi',
      'https://',
      'http://gawk.ioio.fi',
      'http://localhost.evil.example',
      'http://192.168.1.20',
      'ws://gawk.ioio.fi',
      'gawk.ioio.fi',
      'https://gawk.ioio.fi:notaport',
      'https://gawk ioio.fi',
      'https://gawk.ioio.fi\x7f',
      'https://a:0',
      'https://a:65536',
      'https://a:',
      'https://a:123456',
      'https://a::1',
      'https://[]',
      'https://[::1',
      'https://[::1]x',
      'https://[[::1]',
      'https://a]',
      'HTTPS://gawk.ioio.fi',
      'https://' + 'a'.repeat(MAX_LOCAL_RELAY_ORIGIN_LEN),
    ];
    for (const o of bad) {
      expect(
        () => encodeLocalRelayInfo({ linked: true, onWall: false, name: 'x', homeOrigin: o, wallCode: '' }),
        o,
      ).toThrow(WireError);
      const ob = new TextEncoder().encode(o);
      if (ob.length > 255) continue;
      const msg = concatBytes([0x01, 0x18, 0, 0, 0, ob.length], ob, [0]);
      expect(() => parseLocalRelayInfo(msg), o).toThrow(WireError);
    }
  });

  it('rejects bad messages', () => {
    const golden = fromHex(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX);
    const base: LocalRelayInfoMessage = { linked: false, onWall: false, name: '', homeOrigin: '', wallCode: '' };
    expect(() => encodeLocalRelayInfo({ ...base, name: 'a'.repeat(65) })).toThrow(WireError);
    expect(() => encodeLocalRelayInfo({ ...base, name: '\ud800' })).toThrow(WireError);
    expect(() => encodeLocalRelayInfo({ ...base, wallCode: 'a'.repeat(33) })).toThrow(WireError);
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      golden.subarray(0, 6),
      withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, 0, 2),
      withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, 1, 0x11),
      withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, 2, 0x01),
      withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, 4, 0x30),
      concatBytes([1, 0x18, 0, 0, 65], new Uint8Array(65).fill(0x61), [0, 0]),
      new Uint8Array([1, 0x18, 0, 0, 1, 0xff, 0, 0]),
      golden.subarray(0, golden.length - 2),
      golden.subarray(0, golden.length - 1),
      withByte(GOLDEN_LOCAL_RELAY_INFO_STANDALONE_HEX, golden.length - 1, 5),
      concatBytes(golden.subarray(0, golden.length - 1), [33], new Uint8Array(33).fill(0x61)),
      concatBytes(golden.subarray(0, golden.length - 1), [1, 0xc3]),
    ];
    for (const c of cases) {
      expect(() => parseLocalRelayInfo(c), toHex(c)).toThrow(WireError);
    }
  });
});

describe('local relay offer (0x19)', () => {
  // Offsets into the golden vector.
  const handleLenAt = 3;
  const nameLenAt = handleLenAt + 1 + 36;
  const validityAt = nameLenAt + 1 + 13;
  const candCountAt = validityAt + 4;
  const url1LenAt = candCountAt + 1;
  const hash1At = url1LenAt + 2 + 38;
  const url2LenAt = hash1At + 1;
  const hash2At = url2LenAt + 2 + 25;

  it('encodes and parses the golden vector, tolerating trailing bytes', () => {
    expect(toHex(encodeLocalRelayOffer(goldenLocalRelayOffer()))).toBe(GOLDEN_LOCAL_RELAY_OFFER_HEX);
    expect(parseLocalRelayOffer(fromHex(GOLDEN_LOCAL_RELAY_OFFER_HEX))).toEqual(goldenLocalRelayOffer());
    expect(parseLocalRelayOffer(fromHex(GOLDEN_LOCAL_RELAY_OFFER_HEX + 'a1b2c3'))).toEqual(goldenLocalRelayOffer());
  });

  it('applies the candidate-URL rule', () => {
    const ok = [
      'https://a',
      'https://p-7k2m9x.pop.gawk.ioio.fi:4433',
      'https://192.168.1.20:4433',
      'https://[fd00::1]:4433',
      'https://a.example/some/path',
      'https://a.example/',
    ];
    const bad = [
      '',
      'https://',
      'https:///path',
      'http://a.example',
      'HTTPS://a.example',
      '//a.example',
      'https://a.example?q',
      'https://a.example/p?q=1',
      'https://a.example/#f',
      'https://u@a.example',
      'https://a.example:0',
      'https://a.example:65536',
      'https://a.example:/p',
      'https://a.example:44x3',
      'https://[fd00::1',
      'https://[fd00::1]:',
      'https://a b',
      'https://a\x00',
      'https://é.example',
      'https://a.example/' + 'a'.repeat(MAX_LOCAL_RELAY_URL_LEN),
    ];
    const offerWith = (url: string): LocalRelayOfferMessage => ({
      ...goldenLocalRelayOffer(),
      candidates: [{ url, hashes: [] }],
    });
    for (const u of ok) {
      expect(parseLocalRelayOffer(encodeLocalRelayOffer(offerWith(u))).candidates[0].url).toBe(u);
    }
    for (const u of bad) {
      expect(() => encodeLocalRelayOffer(offerWith(u)), u).toThrow(WireError);
    }
  });

  it('rejects bad offers on encode', () => {
    const g = goldenLocalRelayOffer;
    const h = new Uint8Array(32);
    const bad: LocalRelayOfferMessage[] = [
      { ...g(), handle: '' },
      { ...g(), handle: 'a'.repeat(65) },
      { ...g(), handle: 'a\x01b' },
      { ...g(), name: 'a'.repeat(65) },
      { ...g(), validity: 0 },
      { ...g(), validity: 2 ** 32 },
      { ...g(), candidates: [] },
      { ...g(), candidates: Array.from({ length: 5 }, () => ({ url: 'https://a.example', hashes: [] })) },
      { ...g(), candidates: [{ url: 'https://a.example', hashes: [h, h, h] }] },
      { ...g(), candidates: [{ url: 'https://a.example', hashes: [new Uint8Array(31)] }] },
    ];
    for (const o of bad) {
      expect(() => encodeLocalRelayOffer(o)).toThrow(WireError);
    }
  });

  it('rejects bad offers on parse', () => {
    const golden = fromHex(GOLDEN_LOCAL_RELAY_OFFER_HEX);
    const edit = (f: (b: Uint8Array) => Uint8Array): Uint8Array => f(fromHex(GOLDEN_LOCAL_RELAY_OFFER_HEX));
    const set = (at: number, ...v: number[]) => (b: Uint8Array): Uint8Array => {
      b.set(v, at);
      return b;
    };
    const replaceUrl1 = (u: string): Uint8Array => {
      const ub = new TextEncoder().encode(u);
      return concatBytes(golden.subarray(0, url1LenAt), [ub.length >> 8, ub.length & 0xff], ub, golden.subarray(hash1At));
    };
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      golden.subarray(0, 3),
      edit(set(0, 2)),
      edit(set(1, TYPE_LOCAL_RELAY_INFO)),
      edit(set(2, 0x80)),
      concatBytes([1, 0x19, 0, 0], golden.subarray(nameLenAt)),
      concatBytes([1, 0x19, 0, 65], new Uint8Array(65).fill(0x61), golden.subarray(nameLenAt)),
      edit(set(handleLenAt + 1, 0x01)),
      edit(set(nameLenAt + 1, 0xff)),
      edit(set(validityAt, 0, 0, 0, 0)),
      edit(set(candCountAt, 0)).subarray(0, candCountAt + 1),
      edit(set(candCountAt, 5)),
      edit(set(candCountAt, 3)),
      edit(set(url1LenAt, 0, 0)),
      edit(set(url1LenAt, 1, 1)),
      golden.subarray(0, url1LenAt + 10),
      replaceUrl1('http://p-7k2m9x.pop.gawk.ioio.fi:4433'),
      replaceUrl1('https://p-7k2m9x.pop.gawk.ioio.fi:4433?q'),
      replaceUrl1('https://u@p-7k2m9x.pop.gawk.ioio.fi:4433'),
      concatBytes(edit(set(hash2At, 3)), new Uint8Array(32)),
      golden.subarray(0, golden.length - 1),
      golden.subarray(0, hash2At),
      golden.subarray(0, validityAt + 2),
    ];
    for (const c of cases) {
      expect(() => parseLocalRelayOffer(c), toHex(c)).toThrow(WireError);
    }
  });

  it('round-trips the largest offer', () => {
    const h = new Uint8Array(32).fill(7);
    const prefix = 'https://a.example/';
    const o: LocalRelayOfferMessage = {
      handle: 'h'.repeat(MAX_LOCAL_RELAY_HANDLE_LEN),
      name: 'n'.repeat(64),
      validity: 0xffffffff,
      candidates: Array.from({ length: MAX_LOCAL_RELAY_CANDIDATES }, () => ({
        url: prefix + 'p'.repeat(MAX_LOCAL_RELAY_URL_LEN - prefix.length),
        hashes: [h, h],
      })),
    };
    expect(parseLocalRelayOffer(encodeLocalRelayOffer(o))).toEqual(o);
  });
});

// --- R79 room voice (docs/80 D20) -------------------------------------------
// Golden vectors restated BY HAND, byte-identical to
// gawk-server/wire/voice_test.go (and crates/wire/tests/golden.rs). Never
// generated from code: if they change, the wire format changed.
const GOLDEN_VOICE_HELLO_HEX = '011a' + '01' + '04' + '0005' + '0102030405';
const GOLDEN_VOICE_FRAME_HEX = '011b' + '00' + '00' + '00000007' + '00000012' + 'fcfffe';
const GOLDEN_VOICE_FRAME_END_HEX = '011b' + '01' + '02' + '01020304' + 'ffffffff';
const GOLDEN_VOICE_STATE_HEX = '011c' + '28' + '0000002a' + '0b' + '7475686973205b7765625d';
const GOLDEN_VOICE_CONTROL_HEX = '011d03';
const GOLDEN_ROOM_COMMAND_VOICE_JOIN_HEX = '011650';
const GOLDEN_ROOM_EVENT_VOICE_TICKET_HEX =
  '0115' + '00000007' + '50' + '0017' + '68747470733a2f2f762e6578616d706c652f766f696365' + '0002' + 'aabb';
const GOLDEN_ROOM_EVENT_VOICE_ROSTER_HEX =
  '0115' +
  '00000007' +
  '51' +
  '01' +
  '0002' +
  '00000003' +
  '00' +
  '0000' +
  '01' +
  '03626f62' +
  '00000009' +
  '01' +
  '0002' +
  '00' +
  '0b7475686973205b7765625d';
const GOLDEN_ROOM_EVENT_VOICE_ROSTER_EMPTY_HEX = '0115' + '00000007' + '51' + '00' + '0000';
// R91 (docs/95 §5.3): VoicePrivacy at seq 7, private and not.
const GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE_HEX = '0115' + '00000007' + '52' + '01';
const GOLDEN_ROOM_EVENT_VOICE_PRIVACY_OPEN_HEX = '0115' + '00000007' + '52' + '00';
// RoomEvent VoiceListening at seq 7 (R91, docs/95 OD15): participants 3 and 9
// are in voice listen-only, and nobody is.
const GOLDEN_ROOM_EVENT_VOICE_LISTENING_HEX = '0115' + '00000007' + '53' + '0002' + '0003' + '0009';
const GOLDEN_ROOM_EVENT_VOICE_LISTENING_EMPTY_HEX = '0115' + '00000007' + '53' + '0000';

const goldenVoiceRoster: VoiceRosterEntry[] = [
  { session: 3, kind: ROOM_VOICE_KIND_MUMBLE, participantId: 0, flags: ROOM_VOICE_USER_SELF_MUTE, name: 'bob' },
  { session: 9, kind: ROOM_VOICE_KIND_GAWK, participantId: 2, flags: 0, name: 'tuhis [web]' },
];

function patched(hex: string, i: number, v: number): Uint8Array {
  const b = fromHex(hex);
  b[i] = v;
  return b;
}

describe('R79 voice wire', () => {
  it('allocates the voice types, close codes and room kinds as Go does', () => {
    expect(TYPE_VOICE_HELLO).toBe(TYPE_LOCAL_RELAY_OFFER + 1);
    expect([TYPE_VOICE_HELLO, TYPE_VOICE_FRAME, TYPE_VOICE_STATE, TYPE_VOICE_CONTROL]).toEqual([0x1a, 0x1b, 0x1c, 0x1d]);
    expect(CLOSE_CODE_VOICE_REMOVED).toBe(4015);
    expect(CLOSE_CODE_VOICE_UNAVAILABLE).toBe(4016);
    expect(CLOSE_CODE_VOICE_REMOVED).toBe(CLOSE_CODE_BROADCASTER_STOPPED + 1);
    expect(ROOM_COMMAND_VOICE_JOIN).toBe(0x50);
    expect(ROOM_EVENT_VOICE_TICKET).toBe(0x50);
    expect(ROOM_EVENT_VOICE_ROSTER_UPDATED).toBe(0x51);
    expect(ROOM_CAP_VOICE).toBe(0x02);
    expect(VOICE_PROTOCOL_VERSION).toBe(1);
    expect(VOICE_FRAME_HEADER_SIZE).toBe(12);
    expect(MAX_VOICE_PAYLOAD).toBe(MAX_DATAGRAM_SIZE - VOICE_FRAME_HEADER_SIZE);
    expect(MAX_VOICE_TARGET).toBe(31);
    expect(MAX_VOICE_TICKET_LEN).toBe(512);
    expect(MAX_VOICE_NAME_LEN).toBe(64);
    expect(MAX_VOICE_URL_LEN).toBe(512);
    expect(MAX_VOICE_ROSTER_ENTRIES).toBe(200);
    expect([VOICE_HELLO_FLAG_SELF_MUTE, VOICE_HELLO_FLAG_SELF_DEAF, VOICE_HELLO_FLAG_LISTEN_ONLY]).toEqual([1, 2, 4]);
    expect(VOICE_FRAME_FLAG_END).toBe(1);
    expect([
      VOICE_STATE_FLAG_SERVER_MUTE,
      VOICE_STATE_FLAG_SERVER_DEAF,
      VOICE_STATE_FLAG_SUPPRESSED,
      VOICE_STATE_FLAG_SELF_MUTE,
      VOICE_STATE_FLAG_SELF_DEAF,
      VOICE_STATE_FLAG_CONNECTED,
    ]).toEqual([1, 2, 4, 8, 0x10, 0x20]);
    expect([VOICE_CONTROL_FLAG_SELF_MUTE, VOICE_CONTROL_FLAG_SELF_DEAF]).toEqual([1, 2]);
    expect(ROOM_VOICE_ROSTER_FLAG_AVAILABLE).toBe(1);
    expect([ROOM_VOICE_KIND_MUMBLE, ROOM_VOICE_KIND_GAWK]).toEqual([0, 1]);
    expect([
      ROOM_VOICE_USER_SELF_MUTE,
      ROOM_VOICE_USER_SELF_DEAF,
      ROOM_VOICE_USER_MUTE,
      ROOM_VOICE_USER_DEAF,
      ROOM_VOICE_USER_SUPPRESSED,
    ]).toEqual([1, 2, 4, 8, 0x10]);
    // The largest roster fits one room record.
    const big: VoiceRosterEntry[] = Array.from({ length: MAX_VOICE_ROSTER_ENTRIES }, (_, i) => ({
      session: i,
      kind: ROOM_VOICE_KIND_MUMBLE,
      participantId: 0,
      flags: 0,
      name: 'x'.repeat(MAX_VOICE_NAME_LEN),
    }));
    expect(() =>
      encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_VOICE_ROSTER_UPDATED, voiceFlags: 0, voiceRoster: big }),
    ).not.toThrow();
  });

  it('encodes and parses the golden VoiceHello', () => {
    const h = { protocol: VOICE_PROTOCOL_VERSION, flags: VOICE_HELLO_FLAG_LISTEN_ONLY, ticket: new Uint8Array([1, 2, 3, 4, 5]) };
    expect(toHex(encodeVoiceHello(h))).toBe(GOLDEN_VOICE_HELLO_HEX);
    expect(parseVoiceHello(fromHex(GOLDEN_VOICE_HELLO_HEX))).toEqual(h);
  });

  it('parses VoiceHello strictly', () => {
    const good = fromHex(GOLDEN_VOICE_HELLO_HEX);
    expect(() => parseVoiceHello(good.subarray(0, 5))).toThrow(WireError); // short
    expect(() => parseVoiceHello(patched(GOLDEN_VOICE_HELLO_HEX, 2, 2))).toThrow(/protocol/);
    expect(() => parseVoiceHello(patched(GOLDEN_VOICE_HELLO_HEX, 3, 0x08))).toThrow(/reserved/);
    expect(() => parseVoiceHello(fromHex('011a01000000'))).toThrow(/ticket/); // zero ticket
    expect(() => parseVoiceHello(fromHex(GOLDEN_VOICE_HELLO_HEX + '00'))).toThrow(WireError); // trailing
    expect(() => parseVoiceHello(good.subarray(0, good.length - 1))).toThrow(WireError); // overrun
    const t = (n: number) => new Uint8Array(n).fill(1);
    expect(() => encodeVoiceHello({ protocol: 1, flags: 0, ticket: t(MAX_VOICE_TICKET_LEN + 1) })).toThrow(WireError);
    expect(() => encodeVoiceHello({ protocol: 1, flags: 0, ticket: t(0) })).toThrow(WireError);
    expect(() => encodeVoiceHello({ protocol: 1, flags: 0x80, ticket: t(1) })).toThrow(WireError);
    expect(() => encodeVoiceHello({ protocol: 9, flags: 0, ticket: t(1) })).toThrow(WireError);
  });

  it.each([
    ['frame', GOLDEN_VOICE_FRAME_HEX, { end: false, target: 0, speaker: 7, seq: 0x12 }, new Uint8Array([0xfc, 0xff, 0xfe])],
    ['end', GOLDEN_VOICE_FRAME_END_HEX, { end: true, target: 2, speaker: 0x01020304, seq: 0xffffffff }, new Uint8Array(0)],
  ] satisfies [string, string, VoiceFrameHeader, Uint8Array][])(
    'encodes and parses the golden VoiceFrame (%s)',
    (_name, hex, header, payload) => {
      expect(toHex(encodeVoiceFrame(header, payload))).toBe(hex);
      const back = parseVoiceFrame(fromHex(hex));
      expect(back.header).toEqual(header);
      expect(Array.from(back.payload)).toEqual(Array.from(payload));
    },
  );

  it('parses VoiceFrame strictly', () => {
    const good = fromHex(GOLDEN_VOICE_FRAME_HEX);
    expect(() => parseVoiceFrame(good.subarray(0, 11))).toThrow(WireError); // short
    expect(() => parseVoiceFrame(patched(GOLDEN_VOICE_FRAME_HEX, 1, TYPE_AUDIO_FRAME))).toThrow(WireError);
    expect(() => parseVoiceFrame(patched(GOLDEN_VOICE_FRAME_HEX, 2, 0x02))).toThrow(/reserved/);
    expect(() => parseVoiceFrame(patched(GOLDEN_VOICE_FRAME_HEX, 3, 32))).toThrow(/target/);
    expect(() => parseVoiceFrame(good.subarray(0, VOICE_FRAME_HEADER_SIZE))).toThrow(/empty payload/);
    const h = { end: false, target: 0, speaker: 0, seq: 0 };
    expect(() => encodeVoiceFrame(h, new Uint8Array(0))).toThrow(WireError);
    expect(() => encodeVoiceFrame(h, new Uint8Array(MAX_VOICE_PAYLOAD + 1))).toThrow(WireError);
    expect(() => encodeVoiceFrame({ ...h, target: 32 }, new Uint8Array(1))).toThrow(WireError);
    expect(encodeVoiceFrame(h, new Uint8Array(MAX_VOICE_PAYLOAD)).length).toBe(MAX_DATAGRAM_SIZE);
  });

  it('encodes and parses the golden VoiceState, strictly', () => {
    const st = { flags: VOICE_STATE_FLAG_CONNECTED | VOICE_STATE_FLAG_SELF_MUTE, session: 42, name: 'tuhis [web]' };
    expect(toHex(encodeVoiceState(st))).toBe(GOLDEN_VOICE_STATE_HEX);
    expect(parseVoiceState(fromHex(GOLDEN_VOICE_STATE_HEX))).toEqual(st);
    expect(() => parseVoiceState(patched(GOLDEN_VOICE_STATE_HEX, 2, 0x40))).toThrow(/reserved/);
    expect(() => parseVoiceState(fromHex(GOLDEN_VOICE_STATE_HEX + '00'))).toThrow(/trailing/);
    expect(() => parseVoiceState(fromHex(GOLDEN_VOICE_STATE_HEX.slice(0, -2)))).toThrow(/overruns/);
    expect(() => parseVoiceState(fromHex('011c000000000201ff'))).toThrow(/UTF-8/);
    expect(() => encodeVoiceState({ flags: 0x80, session: 0, name: '' })).toThrow(WireError);
    expect(() => encodeVoiceState({ flags: 0, session: 0, name: 'x'.repeat(MAX_VOICE_NAME_LEN + 1) })).toThrow(WireError);
  });

  it('encodes and parses the golden VoiceControl, strictly', () => {
    expect(toHex(encodeVoiceControl(VOICE_CONTROL_FLAG_SELF_MUTE | VOICE_CONTROL_FLAG_SELF_DEAF))).toBe(
      GOLDEN_VOICE_CONTROL_HEX,
    );
    expect(parseVoiceControl(fromHex(GOLDEN_VOICE_CONTROL_HEX))).toBe(3);
    expect(() => parseVoiceControl(fromHex('011d04'))).toThrow(/reserved/);
    expect(() => parseVoiceControl(fromHex('011d0100'))).toThrow(WireError);
    expect(() => parseVoiceControl(fromHex('011d'))).toThrow(WireError);
    expect(() => encodeVoiceControl(0x04)).toThrow(WireError);
  });

  it('encodes and parses the golden VoiceJoin command', () => {
    expect(toHex(encodeRoomCommand({ kind: ROOM_COMMAND_VOICE_JOIN }))).toBe(GOLDEN_ROOM_COMMAND_VOICE_JOIN_HEX);
    expect(parseRoomCommand(fromHex(GOLDEN_ROOM_COMMAND_VOICE_JOIN_HEX))).toEqual({ kind: ROOM_COMMAND_VOICE_JOIN });
    expect(() => parseRoomCommand(fromHex('01165000'))).toThrow(/trailing/);
    // The rest of the voice range is still unknown.
    expect(catchError(() => parseRoomCommand(fromHex('011651')))).toBeInstanceOf(RoomUnknownKindError);
  });

  it('encodes and parses the golden VoiceTicket event, strictly', () => {
    const ev: RoomEvent = {
      seq: 7,
      kind: ROOM_EVENT_VOICE_TICKET,
      voiceUrl: 'https://v.example/voice',
      voiceTicket: new Uint8Array([0xaa, 0xbb]),
    };
    expect(toHex(encodeRoomEvent(ev))).toBe(GOLDEN_ROOM_EVENT_VOICE_TICKET_HEX);
    expect(parseRoomEvent(fromHex(GOLDEN_ROOM_EVENT_VOICE_TICKET_HEX))).toEqual(ev);
    expect(() => parseRoomEvent(fromHex('011500000007500000' + '0002aabb'))).toThrow(/empty voice url/);
    expect(() => parseRoomEvent(fromHex('01150000000750' + '000168' + '0000'))).toThrow(/empty voice ticket/);
    expect(() => parseRoomEvent(fromHex(GOLDEN_ROOM_EVENT_VOICE_TICKET_HEX.slice(0, -2)))).toThrow(/overruns/);
    expect(() => parseRoomEvent(fromHex(GOLDEN_ROOM_EVENT_VOICE_TICKET_HEX + '00'))).toThrow(/trailing/);
    expect(() =>
      encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_VOICE_TICKET, voiceUrl: '', voiceTicket: new Uint8Array([1]) }),
    ).toThrow(WireError);
    expect(() =>
      encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_VOICE_TICKET, voiceUrl: 'https://x', voiceTicket: new Uint8Array(0) }),
    ).toThrow(WireError);
  });

  it.each([
    [
      'two',
      GOLDEN_ROOM_EVENT_VOICE_ROSTER_HEX,
      { seq: 7, kind: ROOM_EVENT_VOICE_ROSTER_UPDATED, voiceFlags: ROOM_VOICE_ROSTER_FLAG_AVAILABLE, voiceRoster: goldenVoiceRoster },
    ],
    ['empty', GOLDEN_ROOM_EVENT_VOICE_ROSTER_EMPTY_HEX, { seq: 7, kind: ROOM_EVENT_VOICE_ROSTER_UPDATED, voiceFlags: 0, voiceRoster: [] }],
  ] satisfies [string, string, RoomEvent][])('encodes and parses the golden VoiceRosterUpdated (%s)', (_n, hex, ev) => {
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it('parses VoiceRosterUpdated strictly and refuses bad rosters on encode', () => {
    const hex = GOLDEN_ROOM_EVENT_VOICE_ROSTER_HEX;
    expect(() => parseRoomEvent(patched(hex, 7, 0x02))).toThrow(/reserved voice roster flag/);
    expect(() => parseRoomEvent(patched(hex, 14, 2))).toThrow(/voice roster kind/);
    expect(() => parseRoomEvent(patched(hex, 17, 0x20))).toThrow(/reserved voice user flag/);
    expect(() => parseRoomEvent(fromHex(hex.slice(0, -2)))).toThrow(WireError);
    expect(() => parseRoomEvent(fromHex(hex + '00'))).toThrow(/trailing/);
    expect(() => parseRoomEvent(fromHex('0115000000075101ffff'))).toThrow(/voice roster entries/);
    const entry = (over: Partial<VoiceRosterEntry>): VoiceRosterEntry => ({
      session: 0,
      kind: 0,
      participantId: 0,
      flags: 0,
      name: '',
      ...over,
    });
    const roster = (voiceRoster: VoiceRosterEntry[], voiceFlags = 0): RoomEvent => ({
      seq: 0,
      kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
      voiceFlags,
      voiceRoster,
    });
    expect(() => encodeRoomEvent(roster([], 0x02))).toThrow(WireError);
    expect(() => encodeRoomEvent(roster([entry({ kind: 2 })]))).toThrow(WireError);
    expect(() => encodeRoomEvent(roster([entry({ flags: 0x20 })]))).toThrow(WireError);
    expect(() => encodeRoomEvent(roster([entry({ name: 'x'.repeat(MAX_VOICE_NAME_LEN + 1) })]))).toThrow(WireError);
    expect(() =>
      encodeRoomEvent(roster(Array.from({ length: MAX_VOICE_ROSTER_ENTRIES + 1 }, () => entry({})))),
    ).toThrow(WireError);
    // The rest of the voice range stays unknown and skippable.
    const unknown = catchError(() => parseRoomEvent(fromHex('011500000009' + '5f')));
    expect(unknown).toBeInstanceOf(RoomUnknownKindError);
    expect((unknown as RoomUnknownKindError).seq).toBe(9);
  });

  it.each([
    [
      'private',
      GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE_HEX,
      { seq: 7, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags: ROOM_VOICE_PRIVACY_FLAG_PRIVATE },
    ],
    ['open', GOLDEN_ROOM_EVENT_VOICE_PRIVACY_OPEN_HEX, { seq: 7, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags: 0 }],
  ] satisfies [string, string, RoomEvent][])('encodes and parses the golden VoicePrivacy (%s)', (_n, hex, ev) => {
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it('parses VoicePrivacy strictly: reserved bits, a missing flags byte, a trailing byte', () => {
    expect(ROOM_EVENT_VOICE_PRIVACY).toBe(0x52);
    expect(ROOM_VOICE_PRIVACY_FLAG_PRIVATE).toBe(0x01);
    const hex = GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE_HEX;
    for (let bit = 1; bit < 8; bit++) {
      for (const flags of [1 << bit, (1 << bit) | ROOM_VOICE_PRIVACY_FLAG_PRIVATE]) {
        expect(() => parseRoomEvent(patched(hex, 7, flags))).toThrow(/reserved voice privacy flag/);
        expect(() => encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_VOICE_PRIVACY, voicePrivacyFlags: flags })).toThrow(WireError);
      }
    }
    expect(() => parseRoomEvent(fromHex(hex.slice(0, -2)))).toThrow(WireError);
    expect(() => parseRoomEvent(fromHex(hex + '00'))).toThrow(/trailing/);
    // A parser without the kind skips it: the default branch, shown on the
    // next unallocated kind with the same payload.
    const unknown = catchError(() => parseRoomEvent(fromHex('0115' + '00000007' + '54' + '01')));
    expect(unknown).toBeInstanceOf(RoomUnknownKindError);
    expect((unknown as RoomUnknownKindError).seq).toBe(7);
  });

  it.each([
    ['two', GOLDEN_ROOM_EVENT_VOICE_LISTENING_HEX, { seq: 7, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: [3, 9] }],
    ['nobody', GOLDEN_ROOM_EVENT_VOICE_LISTENING_EMPTY_HEX, { seq: 7, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: [] }],
  ] satisfies [string, string, RoomEvent][])('encodes and parses the golden VoiceListening (%s)', (_n, hex, ev) => {
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it('parses VoiceListening strictly: the count, the order, zero, the cap, a trailing byte', () => {
    expect(ROOM_EVENT_VOICE_LISTENING).toBe(0x53);
    const head = '0115' + '00000007' + '53';
    for (const [name, hex] of [
      ['no count', head],
      ['half a count', head + '00'],
      ['short of its ids', head + '0002' + '0003'],
      ['half an id', head + '0001' + '00'],
      ['trailing', head + '0002' + '0003' + '0009' + '00'],
      ['zero id', head + '0001' + '0000'],
      ['repeated id', head + '0002' + '0003' + '0003'],
      ['descending ids', head + '0002' + '0009' + '0003'],
      ['over the cap', head + '00c9' + '0001'.repeat(201)],
    ]) {
      expect(() => parseRoomEvent(fromHex(hex)), name).toThrow(WireError);
      expect(catchError(() => parseRoomEvent(fromHex(hex))), name).not.toBeInstanceOf(RoomUnknownKindError);
    }
    const encode = (voiceListening: number[]) => encodeRoomEvent({ seq: 0, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening });
    for (const ids of [[0], [3, 3], [9, 3], Array.from({ length: 201 }, (_, i) => i + 1)]) {
      expect(() => encode(ids)).toThrow(WireError);
    }
    // The largest set is accepted both ways.
    const full = Array.from({ length: 200 }, (_, i) => i + 1);
    expect(parseRoomEvent(encode(full))).toEqual({ seq: 0, kind: ROOM_EVENT_VOICE_LISTENING, voiceListening: full });
    // A parser without the kind skips it: the default branch, shown on the
    // next unallocated kind with this payload.
    const unknown = catchError(() => parseRoomEvent(fromHex('0115' + '00000007' + '54' + '0002' + '0003' + '0009')));
    expect(unknown).toBeInstanceOf(RoomUnknownKindError);
    expect((unknown as RoomUnknownKindError).seq).toBe(7);
  });

  it('truncates a voice name on a character boundary', () => {
    const long = 'ä'.repeat(40); // 80 bytes
    expect(truncateVoiceName(long)).toBe('ä'.repeat(32));
    expect(truncateVoiceName('a\ud800b')).toBe('a�b');
    expect(truncateVoiceName('bob')).toBe('bob');
  });
});

// --- R89 room cameras (docs/93 §5.1, chunk CM1) -----------------------------
// Golden vectors restated BY HAND, byte-identical to
// gawk-server/wire/camera_test.go (and crates/wire/tests/golden.rs); the
// field-by-field breakdowns live in the Go file's comments. Never generated
// from code: if they change, the wire format changed.
const GOLDEN_ROOM_COMMAND_CAMERA_START_HEX = '011660';
const GOLDEN_ROOM_COMMAND_CAMERA_STOP_HEX = '011662';
const GOLDEN_ROOM_COMMAND_CAMERA_WATCH_HEX = '011663';
// CameraAttach: ABCDEF, resume token a0..af, nonce c0..cf.
const GOLDEN_ROOM_COMMAND_CAMERA_ATTACH_HEX =
  '0116' + '61' + '06414243444546' + '10a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' + '10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf';
// CameraTicket at seq 7: nonce c0..cf, ticket aabb.
const GOLDEN_ROOM_EVENT_CAMERA_TICKET_HEX =
  '0115' + '00000007' + '60' + '10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf' + '0002' + 'aabb';
// CameraRosterUpdated at seq 7: two cameras (participant 2, ABCDEF, live;
// participant 5, K7XQ2M, in its grace) and one stream owner (attachment
// GHJKMN belongs to participant 2).
const GOLDEN_ROOM_EVENT_CAMERA_ROSTER_HEX =
  '0115' +
  '00000007' +
  '61' +
  '02' +
  '0002' +
  '06414243444546' +
  '01' +
  '0005' +
  '064b375851324d' +
  '00' +
  '01' +
  '064748' +
  '4a4b4d4e' +
  '0002';
// CameraRosterUpdated at seq 7: no cameras, no stream owners.
const GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY_HEX = '0115' + '00000007' + '61' + '00' + '00';
// CameraViewTicket at seq 7: valid for 60000 ms, ticket ccdd.
const GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET_HEX = '0115' + '00000007' + '62' + '0000ea60' + '0002' + 'ccdd';
// RoomHello asking for voice and cameras: the golden RoomHello, wantCaps 0x06.
const GOLDEN_ROOM_HELLO_CAMERA_HEX = '0113010106057475686973';

// The capability mask of every parser released before R89: Go, TS and Rust
// (and so the desktop and iOS apps) all rejected any bit outside it, in
// wantCaps and in caps. ROOM_CAP_CAMERA is outside it, which is the whole
// reason for docs/93 D3's two rules.
const ROOM_CAP_MASK_BEFORE_R89 = ROOM_CAP_CHAT | ROOM_CAP_VOICE;

const goldenCameraNonce = fromHex('c0c1c2c3c4c5c6c7c8c9cacbcccdcecf');
const goldenCameras: RoomCamera[] = [
  { participantId: 2, broadcastId: 'ABCDEF', live: true },
  { participantId: 5, broadcastId: 'K7XQ2M', live: false },
];
const goldenStreamOwners: RoomStreamOwner[] = [{ broadcastId: 'GHJKMN', participantId: 2 }];

describe('R89 camera wire', () => {
  it('allocates the camera capability, kinds and sizes as Go does', () => {
    expect(ROOM_CAP_CAMERA).toBe(0x04);
    expect([
      ROOM_COMMAND_CAMERA_START,
      ROOM_COMMAND_CAMERA_ATTACH,
      ROOM_COMMAND_CAMERA_STOP,
      ROOM_COMMAND_CAMERA_WATCH,
    ]).toEqual([0x60, 0x61, 0x62, 0x63]);
    expect([ROOM_EVENT_CAMERA_TICKET, ROOM_EVENT_CAMERA_ROSTER_UPDATED, ROOM_EVENT_CAMERA_VIEW_TICKET]).toEqual([
      0x60, 0x61, 0x62,
    ]);
    expect(CAMERA_NONCE_SIZE).toBe(16);
    expect(MAX_CAMERA_TICKET_LEN).toBe(512);
    expect(MAX_ROOM_CAMERAS).toBe(255);
    expect(MAX_ROOM_STREAM_OWNERS).toBe(255);
    expect(ROOM_CAMERA_FLAG_LIVE).toBe(0x01);
    // The largest roster the wire can say fits one record and round-trips.
    const full: RoomEvent = {
      seq: 0,
      kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
      cameras: Array.from({ length: MAX_ROOM_CAMERAS }, (_, i) => ({ participantId: i, broadcastId: 'ABCDEF', live: true })),
      streamOwners: Array.from({ length: MAX_ROOM_STREAM_OWNERS }, (_, i) => ({ broadcastId: 'ABCDEF', participantId: i })),
    };
    const enc = encodeRoomEvent(full);
    expect(enc.length).toBeLessThanOrEqual(MAX_ROOM_RECORD_SIZE);
    expect(parseRoomEvent(enc)).toEqual(full);
  });

  // docs/93 D3: 0x04 is new to every shipped parser. The parsers released
  // before R89 cannot be run from here, so their mask is restated as
  // ROOM_CAP_MASK_BEFORE_R89 and this test pins both sides of the change: the
  // old mask refuses the bit in wantCaps and in caps, and the widened parsers
  // accept it and still refuse the next unknown bit.
  it('accepts ROOM_CAP_CAMERA, which every parser before R89 rejected, and nothing wider', () => {
    expect(ROOM_CAP_CAMERA & ROOM_CAP_MASK_BEFORE_R89).toBe(0);
    const preR89Accepts = (caps: number): boolean => (caps & ~ROOM_CAP_MASK_BEFORE_R89) === 0;
    for (const caps of [ROOM_CAP_CAMERA, ROOM_CAP_VOICE | ROOM_CAP_CAMERA, ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA]) {
      expect(preR89Accepts(caps)).toBe(false);
      expect(parseRoomHello(patched(GOLDEN_ROOM_HELLO_HEX, 4, caps)).wantCaps).toBe(caps);
      expect(parseRoomState(patched(GOLDEN_ROOM_STATE_STATIC_HEX, 3, caps)).caps).toBe(caps);
    }
    // Everything the old mask accepted is still accepted.
    for (let caps = 0; caps <= ROOM_CAP_MASK_BEFORE_R89; caps++) {
      expect(preR89Accepts(caps)).toBe(true);
      expect(parseRoomHello(patched(GOLDEN_ROOM_HELLO_HEX, 4, caps)).wantCaps).toBe(caps);
    }
    // The widening is one bit: 0x10 and above stay reserved in both (R97
    // claims 0x08, the R97 describe below).
    for (const caps of [0x10, ROOM_CAP_CAMERA | 0x10, 0x80]) {
      expect(() => parseRoomHello(patched(GOLDEN_ROOM_HELLO_HEX, 4, caps))).toThrow(/reserved capability/);
      expect(() => encodeRoomHello({ ...goldenRoomHello, wantCaps: caps })).toThrow(/reserved capability/);
      expect(() => parseRoomState(patched(GOLDEN_ROOM_STATE_STATIC_HEX, 3, caps))).toThrow(/reserved capability/);
      expect(() => encodeRoomState({ ...goldenRoomStateStatic, caps })).toThrow(/reserved capability/);
    }
  });

  // RoomState and RoomAttachment are byte-identical after R89: the only
  // change a camera room makes to a snapshot is the caps byte.
  it('carries the camera capability in the golden hello and state', () => {
    const hello = { ...goldenRoomHello, wantCaps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA };
    expect(toHex(encodeRoomHello(hello))).toBe(GOLDEN_ROOM_HELLO_CAMERA_HEX);
    expect(parseRoomHello(fromHex(GOLDEN_ROOM_HELLO_CAMERA_HEX))).toEqual(hello);
    const state = { ...goldenRoomStateStatic, caps: ROOM_CAP_CAMERA };
    const want = patched(GOLDEN_ROOM_STATE_STATIC_HEX, 3, 0x04);
    expect(toHex(encodeRoomState(state))).toBe(toHex(want));
    expect(parseRoomState(want).caps).toBe(ROOM_CAP_CAMERA);
  });

  it.each<[string, string, RoomCommand]>([
    ['start', GOLDEN_ROOM_COMMAND_CAMERA_START_HEX, { kind: ROOM_COMMAND_CAMERA_START }],
    [
      'attach',
      GOLDEN_ROOM_COMMAND_CAMERA_ATTACH_HEX,
      { kind: ROOM_COMMAND_CAMERA_ATTACH, broadcastId: 'ABCDEF', resumeToken: goldenResumeToken, cameraNonce: goldenCameraNonce },
    ],
    ['stop', GOLDEN_ROOM_COMMAND_CAMERA_STOP_HEX, { kind: ROOM_COMMAND_CAMERA_STOP }],
    ['watch', GOLDEN_ROOM_COMMAND_CAMERA_WATCH_HEX, { kind: ROOM_COMMAND_CAMERA_WATCH }],
  ])('encodes and parses the golden camera %s command', (_name, hex, want) => {
    expect(toHex(encodeRoomCommand(want))).toBe(hex);
    expect(parseRoomCommand(fromHex(hex))).toEqual(want);
    expect(() => parseRoomCommand(fromHex(hex + '00'))).toThrow(/trailing/);
  });

  it('rejects a malformed CameraAttach strictly', () => {
    const hex = GOLDEN_ROOM_COMMAND_CAMERA_ATTACH_HEX;
    const good = fromHex(hex);
    expect(() => parseRoomCommand(patched(hex, 10, 0x0f))).toThrow(WireError); // token length 15
    expect(() => parseRoomCommand(patched(hex, 10, 0x11))).toThrow(/resume token/); // token length 17
    expect(() => parseRoomCommand(patched(hex, 27, 0x0f))).toThrow(/camera nonce/); // nonce length 15
    expect(() => parseRoomCommand(patched(hex, 27, 0x11))).toThrow(/camera nonce/); // nonce length 17
    expect(() => parseRoomCommand(patched(hex, 4, 0x30))).toThrow(/broadcast id/);
    expect(() => parseRoomCommand(good.subarray(0, good.length - 1))).toThrow(WireError);
    expect(() => parseRoomCommand(good.subarray(0, 27))).toThrow(WireError); // no nonce
    const attach = (over: Partial<{ broadcastId: string; resumeToken: Uint8Array; cameraNonce: Uint8Array }>): RoomCommand => ({
      kind: ROOM_COMMAND_CAMERA_ATTACH,
      broadcastId: 'ABCDEF',
      resumeToken: goldenResumeToken,
      cameraNonce: goldenCameraNonce,
      ...over,
    });
    expect(() => encodeRoomCommand(attach({ resumeToken: new Uint8Array([1]) }))).toThrow(/resume token/);
    expect(() => encodeRoomCommand(attach({ cameraNonce: new Uint8Array([1]) }))).toThrow(/camera nonce/);
    expect(() => encodeRoomCommand(attach({ cameraNonce: new Uint8Array(0) }))).toThrow(/camera nonce/);
    expect(() => encodeRoomCommand(attach({ broadcastId: '0OIL11' }))).toThrow(/broadcast id/);
    // A lower-case ID normalizes, as in Attach.
    const lower = good.slice();
    lower.set(new TextEncoder().encode('abcdef'), 4);
    expect(parseRoomCommand(lower)).toEqual(attach({}));
  });

  it('encodes and parses the golden CameraTicket event, strictly', () => {
    const hex = GOLDEN_ROOM_EVENT_CAMERA_TICKET_HEX;
    const ev: RoomEvent = {
      seq: 7,
      kind: ROOM_EVENT_CAMERA_TICKET,
      cameraNonce: goldenCameraNonce,
      cameraTicket: new Uint8Array([0xaa, 0xbb]),
    };
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
    expect(() => parseRoomEvent(patched(hex, 7, 0x0f))).toThrow(WireError); // nonce length 15
    expect(() => parseRoomEvent(patched(hex, 7, 0x11))).toThrow(/camera nonce/); // nonce length 17
    expect(() => parseRoomEvent(fromHex(hex.slice(0, 48) + '0000'))).toThrow(/empty camera ticket/);
    expect(() => parseRoomEvent(patched(hex, 24, 0x02))).toThrow(/camera ticket/); // ticketLen 0x0202
    expect(() => parseRoomEvent(fromHex(hex.slice(0, -2)))).toThrow(WireError);
    expect(() => parseRoomEvent(fromHex(hex + '00'))).toThrow(/trailing/);
    const ticket = (cameraNonce: Uint8Array, cameraTicket: Uint8Array): RoomEvent => ({
      seq: 0,
      kind: ROOM_EVENT_CAMERA_TICKET,
      cameraNonce,
      cameraTicket,
    });
    expect(() => encodeRoomEvent(ticket(new Uint8Array(0), new Uint8Array([1])))).toThrow(/camera nonce/);
    expect(() => encodeRoomEvent(ticket(new Uint8Array([1]), new Uint8Array([1])))).toThrow(/camera nonce/);
    expect(() => encodeRoomEvent(ticket(goldenCameraNonce, new Uint8Array(0)))).toThrow(/camera ticket/);
    expect(() => encodeRoomEvent(ticket(goldenCameraNonce, new Uint8Array(MAX_CAMERA_TICKET_LEN + 1)))).toThrow(
      /camera ticket/,
    );
    const max = ticket(goldenCameraNonce, new Uint8Array(MAX_CAMERA_TICKET_LEN));
    expect(parseRoomEvent(encodeRoomEvent(max))).toEqual(max);
  });

  it.each<[string, string, RoomEvent]>([
    [
      'two cameras and one owner',
      GOLDEN_ROOM_EVENT_CAMERA_ROSTER_HEX,
      { seq: 7, kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED, cameras: goldenCameras, streamOwners: goldenStreamOwners },
    ],
    [
      'empty',
      GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY_HEX,
      { seq: 7, kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED, cameras: [], streamOwners: [] },
    ],
  ])('encodes and parses the golden CameraRosterUpdated event (%s)', (_name, hex, ev) => {
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it('rejects a malformed CameraRosterUpdated strictly', () => {
    const hex = GOLDEN_ROOM_EVENT_CAMERA_ROSTER_HEX;
    expect(() => parseRoomEvent(patched(hex, 17, 0x02))).toThrow(/reserved camera flag/);
    expect(() => parseRoomEvent(patched(hex, 11, 0x30))).toThrow(/broadcast id/); // camera id
    expect(() => parseRoomEvent(patched(hex, 10, 0x05))).toThrow(WireError); // camera id length 5
    expect(() => parseRoomEvent(patched(hex, 30, 0x30))).toThrow(/broadcast id/); // owner id
    expect(() => parseRoomEvent(patched(hex, 7, 0x03))).toThrow(WireError); // camera count too large
    expect(() => parseRoomEvent(patched(hex, 28, 0x02))).toThrow(WireError); // owner count too large
    expect(() => parseRoomEvent(fromHex(hex.slice(0, -2)))).toThrow(WireError);
    expect(() => parseRoomEvent(fromHex(hex.slice(0, 56)))).toThrow(WireError); // no owner count
    expect(() => parseRoomEvent(fromHex(hex + '00'))).toThrow(/trailing/);
    const roster = (cameras: RoomCamera[], streamOwners: RoomStreamOwner[] = []): RoomEvent => ({
      seq: 0,
      kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
      cameras,
      streamOwners,
    });
    const camera: RoomCamera = { participantId: 1, broadcastId: 'ABCDEF', live: false };
    const owner: RoomStreamOwner = { broadcastId: 'ABCDEF', participantId: 1 };
    expect(() => encodeRoomEvent(roster([{ ...camera, broadcastId: '0OIL11' }]))).toThrow(/broadcast id/);
    expect(() => encodeRoomEvent(roster([{ ...camera, broadcastId: '' }]))).toThrow(/broadcast id/);
    expect(() => encodeRoomEvent(roster([], [{ ...owner, broadcastId: '0OIL11' }]))).toThrow(/broadcast id/);
    expect(() => encodeRoomEvent(roster(Array.from({ length: MAX_ROOM_CAMERAS + 1 }, () => camera)))).toThrow(/cameras/);
    expect(() =>
      encodeRoomEvent(
        roster(
          [],
          Array.from({ length: MAX_ROOM_STREAM_OWNERS + 1 }, () => owner),
        ),
      ),
    ).toThrow(/stream owners/);
    // IDs normalize on parse, as everywhere else in the room protocol.
    const lower = fromHex(hex);
    lower.set(new TextEncoder().encode('abcdef'), 11);
    const got = parseRoomEvent(lower);
    expect(got.kind === ROOM_EVENT_CAMERA_ROSTER_UPDATED && got.cameras[0].broadcastId).toBe('ABCDEF');
  });

  it('encodes and parses the golden CameraViewTicket event, strictly', () => {
    const hex = GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET_HEX;
    const ev: RoomEvent = {
      seq: 7,
      kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
      cameraViewTicket: new Uint8Array([0xcc, 0xdd]),
      cameraViewTtlMillis: 60000,
    };
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
    expect(() => parseRoomEvent(fromHex('0115' + '00000007' + '62' + '00000000' + '0002' + 'ccdd'))).toThrow(/ttl 0/);
    expect(() => parseRoomEvent(fromHex('0115' + '00000007' + '62' + '0000ea60' + '0000'))).toThrow(
      /empty camera view ticket/,
    );
    expect(() => parseRoomEvent(patched(hex, 11, 0x02))).toThrow(/camera view ticket/); // ticketLen 0x0202
    expect(() => parseRoomEvent(fromHex(hex.slice(0, -2)))).toThrow(WireError);
    expect(() => parseRoomEvent(fromHex(hex + '00'))).toThrow(/trailing/);
    const view = (cameraViewTtlMillis: number, cameraViewTicket: Uint8Array): RoomEvent => ({
      seq: 0,
      kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
      cameraViewTicket,
      cameraViewTtlMillis,
    });
    expect(() => encodeRoomEvent(view(0, new Uint8Array([1])))).toThrow(/ttl 0/);
    expect(() => encodeRoomEvent(view(1, new Uint8Array(0)))).toThrow(/camera view ticket/);
    expect(() => encodeRoomEvent(view(1, new Uint8Array(MAX_CAMERA_TICKET_LEN + 1)))).toThrow(/camera view ticket/);
    // The TTL is a full uint32.
    const max = view(0xffffffff, new Uint8Array([1]));
    expect(parseRoomEvent(encodeRoomEvent(max))).toEqual(max);
  });

  // A parser without the camera kinds skips them. That is what every client
  // released before R89 does with these exact records (its default branch),
  // and what this parser still does with the rest of the 0x60–0x6F range:
  // the header fields come back filled in, so the reader keeps its place.
  it('keeps the rest of the camera range unknown and skippable', () => {
    for (const kind of [0x63, 0x64, 0x6f]) {
      for (const payload of ['', '0102030405']) {
        const e = catchError(() => parseRoomEvent(fromHex('0115' + '00000009' + kind.toString(16) + payload)));
        expect(e).toBeInstanceOf(RoomUnknownKindError);
        expect((e as RoomUnknownKindError).seq).toBe(9);
        expect((e as RoomUnknownKindError).kind).toBe(kind);
      }
      expect(() => encodeRoomEvent({ seq: 0, kind } as unknown as RoomEvent)).toThrow(RoomUnknownKindError);
    }
    for (const kind of [0x64, 0x65, 0x6f]) {
      for (const payload of ['', '0102030405']) {
        const c = catchError(() => parseRoomCommand(fromHex('0116' + kind.toString(16) + payload)));
        expect(c).toBeInstanceOf(RoomUnknownKindError);
        expect((c as RoomUnknownKindError).kind).toBe(kind);
      }
      expect(() => encodeRoomCommand({ kind } as unknown as RoomCommand)).toThrow(RoomUnknownKindError);
    }
  });

  // Every truncation and every single-byte corruption of every camera
  // vector: the parsers throw a WireError or return a value the encoders
  // agree with, and never anything else.
  it('never throws anything but a WireError on a corrupted camera record', () => {
    const check = (data: Uint8Array): void => {
      for (const [parse, encode] of [
        [parseRoomEvent, encodeRoomEvent],
        [parseRoomCommand, encodeRoomCommand],
        [parseRoomHello, encodeRoomHello],
        [parseRoomState, encodeRoomState],
      ] as [(m: Uint8Array) => unknown, (v: never) => Uint8Array][]) {
        let value: unknown;
        try {
          value = parse(data);
        } catch (e) {
          expect(e).toBeInstanceOf(WireError);
          continue;
        }
        expect(parse(encode(value as never))).toEqual(value);
      }
    };
    for (const hex of [
      GOLDEN_ROOM_HELLO_CAMERA_HEX,
      GOLDEN_ROOM_COMMAND_CAMERA_START_HEX,
      GOLDEN_ROOM_COMMAND_CAMERA_ATTACH_HEX,
      GOLDEN_ROOM_COMMAND_CAMERA_STOP_HEX,
      GOLDEN_ROOM_COMMAND_CAMERA_WATCH_HEX,
      GOLDEN_ROOM_EVENT_CAMERA_TICKET_HEX,
      GOLDEN_ROOM_EVENT_CAMERA_ROSTER_HEX,
      GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY_HEX,
      GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET_HEX,
    ]) {
      const seed = fromHex(hex);
      for (let n = 0; n <= seed.length; n++) check(seed.subarray(0, n));
      for (let i = 0; i < seed.length; i++) {
        for (const v of [0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x0f, 0x10, 0x11, 0x7f, 0x80, 0xff]) {
          check(patched(hex, i, v));
        }
      }
    }
  });
});

// The relay's "video I cannot deliver" notice (docs/24 finding 19). Golden vectors are
// byte-identical to gawk-server/wire's — this is one of the mirrors that keeps
// them so.
describe('VideoUndeliverable (0x1E)', () => {
  const GOLDEN_HEX = '011e0102030400000bb8';

  it('matches the Go golden vector', () => {
    expect(TYPE_VIDEO_UNDELIVERABLE).toBe(0x1e);
    expect(VIDEO_UNDELIVERABLE_SIZE).toBe(10);
    expect(toHex(encodeVideoUndeliverable({ keyframeId: 0x01020304, stalledMs: 3000 }))).toBe(
      GOLDEN_HEX,
    );
    expect(parseVideoUndeliverable(fromHex(GOLDEN_HEX))).toEqual({
      keyframeId: 0x01020304,
      stalledMs: 3000,
    });
  });

  it('round-trips the uint32 extremes', () => {
    for (const keyframeId of [0, 1, 0xffffffff]) {
      for (const stalledMs of [0, 3000, 0xffffffff]) {
        expect(parseVideoUndeliverable(encodeVideoUndeliverable({ keyframeId, stalledMs }))).toEqual({
          keyframeId,
          stalledMs,
        });
      }
    }
  });

  it('rejects malformed notices strictly', () => {
    expect(() => parseVideoUndeliverable(fromHex('011e0102030400000b'))).toThrow(); // short
    expect(() => parseVideoUndeliverable(fromHex('011e0102030400000bb800'))).toThrow(); // trailing
    expect(() => parseVideoUndeliverable(fromHex('021e0102030400000bb8'))).toThrow(); // version
    expect(() => parseVideoUndeliverable(fromHex('010b0102030400000bb8'))).toThrow(); // type
  });
});

// The keyframe carrier (R84, docs/88 D2): a broadcaster's GOP stream whose
// prologue is version‖0x1f, the keyframe's StreamFrame at its head and carrier
// records after it. Golden vectors byte-identical to gawk-server/wire's
// keyframe_carrier_test.go and crates/wire's golden.rs.
describe('KeyframeCarrier (0x1F)', () => {
  const GOLDEN_PROLOGUE_HEX = '011f';
  const GOLDEN_HEAD_HEX =
    GOLDEN_PROLOGUE_HEX + GOLDEN_STREAM_FRAME_HEADER_HEX + 'a1a2a3a4a5a6' + 'b1b2b3' + GOLDEN_CARRIER_RECORD_HEX;

  it('matches the Go golden prologue', () => {
    expect(TYPE_KEYFRAME_CARRIER).toBe(0x1f);
    expect(toHex(encodeKeyframeCarrierPrologue())).toBe(GOLDEN_PROLOGUE_HEX);
    expect(() => parseKeyframeCarrierPrologue(fromHex(GOLDEN_PROLOGUE_HEX))).not.toThrow();
  });

  it('is told apart from the R19 carrier by its type byte', () => {
    expect(() => parseCarrierPrologue(encodeKeyframeCarrierPrologue())).toThrow(WireError);
    expect(() => parseKeyframeCarrierPrologue(encodeCarrierPrologue())).toThrow(WireError);
    expect(() => parseKeyframeCarrierPrologue(new Uint8Array([0x01]))).toThrow(WireError);
    expect(() => parseKeyframeCarrierPrologue(new Uint8Array([0x02, 0x1f]))).toThrow(WireError);
    expect(() => parseKeyframeCarrierPrologue(new Uint8Array([0x01, 0x04]))).toThrow(WireError);
  });

  it('puts the keyframe first, then records (Go golden head)', () => {
    const head = new Uint8Array([
      ...encodeKeyframeCarrierPrologue(),
      ...encodeStreamFrameHeader(goldenStreamFrameHeader),
      0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xb1, 0xb2, 0xb3,
      ...encodeCarrierRecord(fromHex(GOLDEN_VIDEO_CHUNK_HEX)),
    ]);
    expect(toHex(head)).toBe(GOLDEN_HEAD_HEX);
  });
});

// RoomPeek (R91 CL9, docs/95 §5.9). The same bytes are in
// gawk-server/wire/roompeek_test.go and crates/wire's golden.rs.
describe('RoomPeek (0x20)', () => {
  // A call with voice and cameras; Aino, Kimmo and Jussi are in it.
  const GOLDEN_CALL_HEX =
    '0120' + '00' + '06' + '0003' + '03' + '04' + '41696e6f' + '05' + '4b696d6d6f' + '05' + '4a75737369';
  // A room with neither, and nobody in it.
  const GOLDEN_EMPTY_HEX = '0120' + '00' + '00' + '0000' + '00';
  // 258 people, cameras only, one name sent: "Ä".
  const GOLDEN_TRUNCATED_HEX = '0120' + '00' + '04' + '0102' + '01' + '02' + 'c384';
  // The room ended.
  const GOLDEN_ENDED_HEX = '0120' + '01' + '00' + '0000' + '00';
  // R97 (docs/100 D14): a call that asks, three people in it, no names.
  const GOLDEN_ASKS_HEX = '0120' + '02' + '06' + '0003' + '00';

  it('pins the type and the constants', () => {
    expect(TYPE_ROOM_PEEK).toBe(0x20);
    expect(ROOM_PEEK_FLAG_ENDED).toBe(0x01);
    expect(ROOM_PEEK_FLAG_ASKS).toBe(0x02);
    expect(MAX_ROOM_PEEK_NAMES).toBe(24);
  });

  it.each([
    ['call', GOLDEN_CALL_HEX, { ended: false, caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA, count: 3, names: ['Aino', 'Kimmo', 'Jussi'] }],
    ['empty', GOLDEN_EMPTY_HEX, { ended: false, caps: 0, count: 0, names: [] }],
    ['truncated', GOLDEN_TRUNCATED_HEX, { ended: false, caps: ROOM_CAP_CAMERA, count: 258, names: ['Ä'] }],
    ['ended', GOLDEN_ENDED_HEX, { ended: true, caps: 0, count: 0, names: [] }],
    ['asks', GOLDEN_ASKS_HEX, { ended: false, asks: true, caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA, count: 3, names: [] }],
  ] satisfies [string, string, RoomPeek][])('encodes and parses the golden RoomPeek (%s)', (_n, hex, peek) => {
    expect(toHex(encodeRoomPeek(peek))).toBe(hex);
    expect(parseRoomPeek(fromHex(hex))).toEqual(peek);
  });

  it.each([
    ['a reserved flag bit', '0120' + '04' + '00' + '0000' + '00'],
    ['asks with a name', '0120' + '02' + '06' + '0001' + '01' + '01' + '41'],
    ['ended and asks', '0120' + '03' + '00' + '0000' + '00'],
    ['the chat capability bit', '0120' + '00' + '01' + '0000' + '00'],
    ['an unknown capability bit', '0120' + '00' + '08' + '0000' + '00'],
    ['more names than people', '0120' + '00' + '00' + '0000' + '01' + '01' + '41'],
    ['too many names', '0120' + '00' + '00' + '0019' + '19' + '0141'.repeat(25)],
    ['a nickname too long', '0120' + '00' + '00' + '0001' + '01' + '21' + '41'.repeat(33)],
    ['a nickname that is not UTF-8', '0120' + '00' + '00' + '0001' + '01' + '01' + 'ff'],
    ['a nickname that overruns', '0120' + '00' + '00' + '0001' + '01' + '05' + '41'],
    ['a missing name', '0120' + '00' + '00' + '0002' + '02' + '01' + '41'],
    ['a trailing byte', '0120' + '00' + '00' + '0000' + '00' + '00'],
    ['ended with participants', '0120' + '01' + '00' + '0001' + '00'],
    ['ended with caps', '0120' + '01' + '04' + '0000' + '00'],
    ['a short record', '0120' + '00' + '00' + '0000'],
    ['another type', '0114' + '00' + '00' + '0000' + '00'],
    ['another version', '0220' + '00' + '00' + '0000' + '00'],
  ])('refuses %s', (_n, hex) => {
    expect(() => parseRoomPeek(fromHex(hex))).toThrow(WireError);
  });

  it('refuses to encode what the parser would refuse', () => {
    const base: RoomPeek = { ended: false, caps: 0, count: 1, names: [] };
    expect(() => encodeRoomPeek({ ...base, caps: 0x01 })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ...base, count: 100, names: Array<string>(MAX_ROOM_PEEK_NAMES + 1).fill('a') })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ...base, names: ['a', 'b'] })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ...base, names: ['a'.repeat(33)] })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ...base, count: 0x10000 })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ended: true, caps: 0, count: 1, names: [] })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ended: true, caps: ROOM_CAP_CAMERA, count: 0, names: [] })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ended: false, asks: true, caps: 0, count: 1, names: ['a'] })).toThrow(WireError);
    expect(() => encodeRoomPeek({ ended: true, asks: true, caps: 0, count: 0, names: [] })).toThrow(WireError);
  });

  it('parses a room that does not ask without an asks field', () => {
    expect(parseRoomPeek(fromHex(GOLDEN_CALL_HEX))).not.toHaveProperty('asks');
    expect(toHex(encodeRoomPeek({ ended: false, asks: false, caps: 0, count: 0, names: [] }))).toBe(GOLDEN_EMPTY_HEX);
  });
});

// R97 Ask to join and the desktop share (docs/100 §5.3, §5.4, §5.11, chunks
// AJ1 and AJ10). Golden vectors copied verbatim from
// gawk-server/wire/ask_test.go — do not regenerate them from code; if they
// change, the wire format changed.
const GOLDEN_ROOM_HELLO_ASK_HEX = '011301010e057475686973';
// KnockQueue at seq 7: Mikko (knock 3, 12 s) and Sanna (knock 5, declined
// before, 125 s).
const GOLDEN_KNOCK_QUEUE_HEX =
  '0115' + '00000007' + '80' + '02' + '0003' + '00' + '000c' + '054d696b6b6f' + '0005' + '01' + '007d' + '0553616e6e61';
const GOLDEN_KNOCK_QUEUE_EMPTY_HEX = '0115' + '00000007' + '80' + '00';
const GOLDEN_KNOCK_ANSWERED_HEX = '0115' + '00000007' + '81' + '0003' + '01' + '0002';
const GOLDEN_ASK_TO_JOIN_HEX = '0115' + '00000007' + '82' + '03';
const GOLDEN_PASS_EVENT_HEX = '0115' + '00000007' + '83' + '10' + 'd0d1d2d3d4d5d6d7d8d9dadbdcdddedf';
const GOLDEN_REMOVED_HEX = '0115' + '00000007' + '84';
const GOLDEN_SHARE_HANDOFF_HEX = '0115' + '00000007' + '90' + '03' + 'aabbcc' + 'e0e1e2e3e4e5e6e7e8e9eaebecedeeef';
const GOLDEN_COMPANION_KEY_HEX = '0115' + '00000007' + '91' + 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff';
const GOLDEN_SHARE_ENDED_HEX = '0115' + '00000007' + '92' + '01';
const GOLDEN_ADMIT_HEX = '0116' + '80' + '0003';
const GOLDEN_ADMIT_ALL_HEX = '0116' + '80' + '0000';
const GOLDEN_DECLINE_HEX = '0116' + '81' + '0005';
const GOLDEN_SET_ASK_TO_JOIN_HEX = '0116' + '82' + '01';
const GOLDEN_REMOVE_HEX = '0116' + '83' + '0004';
const GOLDEN_SHARE_CMD_HEX = '0116' + '90';
const GOLDEN_CLAIM_SHARE_HEX = '0116' + '91' + 'e0e1e2e3e4e5e6e7e8e9eaebecedeeef';
const GOLDEN_KNOCK_WAITING_HEX = '0121' + '00' + '01';
const GOLDEN_KNOCK_ADMITTED_HEX = '0121' + '01' + '01' + '10' + 'd0d1d2d3d4d5d6d7d8d9dadbdcdddedf';
const GOLDEN_KNOCK_DECLINED_HEX = '0121' + '02' + '01' + '001e';
const GOLDEN_KNOCK_BARRED_HEX = '0121' + '02' + '00' + '0000';
const GOLDEN_KNOCK_EXPIRED_HEX = '0121' + '03' + '00';
const GOLDEN_KNOCK_ENDED_HEX = '0121' + '04' + '00';
const GOLDEN_KNOCK_REFUSED_HEX = '0121' + '05' + '00';

// The capability mask of every parser released before R97: 0x08 is outside
// it (docs/100 D11).
const ROOM_CAP_MASK_BEFORE_R97 = ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA;

const goldenPass = fromHex('d0d1d2d3d4d5d6d7d8d9dadbdcdddedf');
const goldenClaimKey = fromHex('e0e1e2e3e4e5e6e7e8e9eaebecedeeef');
const goldenCompanion = fromHex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');

describe('R97 ask to join wire', () => {
  it('allocates the capability, kinds, codes and sizes as Go does', () => {
    expect(ROOM_CAP_ASK).toBe(0x08);
    expect(TYPE_ROOM_KNOCK).toBe(0x21);
    expect([
      ROOM_EVENT_KNOCK_QUEUE,
      ROOM_EVENT_KNOCK_ANSWERED,
      ROOM_EVENT_ASK_TO_JOIN,
      ROOM_EVENT_PASS,
      ROOM_EVENT_REMOVED,
    ]).toEqual([0x80, 0x81, 0x82, 0x83, 0x84]);
    expect([ROOM_COMMAND_ADMIT, ROOM_COMMAND_DECLINE, ROOM_COMMAND_SET_ASK_TO_JOIN, ROOM_COMMAND_REMOVE]).toEqual([
      0x80, 0x81, 0x82, 0x83,
    ]);
    expect([ROOM_EVENT_SHARE_HANDOFF, ROOM_EVENT_COMPANION_KEY, ROOM_EVENT_SHARE_ENDED]).toEqual([0x90, 0x91, 0x92]);
    expect([ROOM_COMMAND_SHARE_HANDOFF, ROOM_COMMAND_CLAIM_SHARE]).toEqual([0x90, 0x91]);
    expect(ROOM_REJECT_GONE).toBe(8);
    expect(ROOM_DETACH_REASON_REMOVED).toBe(4);
    expect(CLOSE_CODE_ROOM_REMOVED).toBe(4021);
    expect(CLOSE_CODE_ROOM_SHARE_ENDED).toBe(4022);
    expect(ROOM_PASS_SIZE).toBe(16);
    expect(MAX_ROOM_KNOCKS).toBe(32);
    expect(MAX_SHARE_TICKET_LEN).toBe(255);
    expect(SHARE_CLAIM_KEY_SIZE).toBe(16);
    expect(COMPANION_KEY_SIZE).toBe(16);
    expect(MAX_ROOM_KNOCK_SIZE).toBe(21);
    expect([ROOM_ASK_FLAG_ON, ROOM_ASK_FLAG_KEEPER, ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE, ROOM_KNOCK_FLAG_ANSWERABLE]).toEqual(
      [0x01, 0x02, 0x01, 0x01],
    );
    expect([
      ROOM_KNOCK_OUTCOME_LET_IN,
      ROOM_KNOCK_OUTCOME_DECLINED,
      ROOM_KNOCK_OUTCOME_CANCELLED,
      ROOM_KNOCK_OUTCOME_EXPIRED,
    ]).toEqual([1, 2, 3, 4]);
    expect([
      ROOM_KNOCK_WAITING,
      ROOM_KNOCK_ADMITTED,
      ROOM_KNOCK_DECLINED,
      ROOM_KNOCK_EXPIRED,
      ROOM_KNOCK_ENDED,
      ROOM_KNOCK_REFUSED,
    ]).toEqual([0, 1, 2, 3, 4, 5]);
    expect([ROOM_SHARE_ENDED_BROWSER, ROOM_SHARE_ENDED_TO_DESKTOP]).toEqual([1, 6]);
    // The session-closing record carries both codes.
    expect(toHex(encodeSessionClosing(CLOSE_CODE_ROOM_REMOVED))).toBe('011700000fb5');
    expect(toHex(encodeSessionClosing(CLOSE_CODE_ROOM_SHARE_ENDED))).toBe('011700000fb6');
  });

  it.each<[string, string, RoomEvent]>([
    [
      'queue',
      GOLDEN_KNOCK_QUEUE_HEX,
      {
        seq: 7,
        kind: ROOM_EVENT_KNOCK_QUEUE,
        knocks: [
          { knockId: 3, flags: 0, waited: 12, nickname: 'Mikko' },
          { knockId: 5, flags: ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE, waited: 125, nickname: 'Sanna' },
        ],
      },
    ],
    ['queue empty', GOLDEN_KNOCK_QUEUE_EMPTY_HEX, { seq: 7, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [] }],
    [
      'answered',
      GOLDEN_KNOCK_ANSWERED_HEX,
      { seq: 7, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 3, knockOutcome: ROOM_KNOCK_OUTCOME_LET_IN, knockBy: 2 },
    ],
    [
      'ask to join',
      GOLDEN_ASK_TO_JOIN_HEX,
      { seq: 7, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER },
    ],
    ['pass', GOLDEN_PASS_EVENT_HEX, { seq: 7, kind: ROOM_EVENT_PASS, pass: goldenPass }],
    ['removed', GOLDEN_REMOVED_HEX, { seq: 7, kind: ROOM_EVENT_REMOVED }],
    [
      'share handoff',
      GOLDEN_SHARE_HANDOFF_HEX,
      { seq: 7, kind: ROOM_EVENT_SHARE_HANDOFF, shareTicket: fromHex('aabbcc'), shareClaimKey: goldenClaimKey },
    ],
    ['companion key', GOLDEN_COMPANION_KEY_HEX, { seq: 7, kind: ROOM_EVENT_COMPANION_KEY, companionKey: goldenCompanion }],
    ['share ended', GOLDEN_SHARE_ENDED_HEX, { seq: 7, kind: ROOM_EVENT_SHARE_ENDED, reason: ROOM_SHARE_ENDED_BROWSER }],
  ])('encodes and parses the golden %s event', (_n, hex, ev) => {
    expect(toHex(encodeRoomEvent(ev))).toBe(hex);
    expect(parseRoomEvent(fromHex(hex))).toEqual(ev);
  });

  it.each<[string, string, RoomCommand]>([
    ['admit', GOLDEN_ADMIT_HEX, { kind: ROOM_COMMAND_ADMIT, knockId: 3 }],
    ['admit all', GOLDEN_ADMIT_ALL_HEX, { kind: ROOM_COMMAND_ADMIT, knockId: 0 }],
    ['decline', GOLDEN_DECLINE_HEX, { kind: ROOM_COMMAND_DECLINE, knockId: 5 }],
    ['set ask', GOLDEN_SET_ASK_TO_JOIN_HEX, { kind: ROOM_COMMAND_SET_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_ON }],
    ['remove', GOLDEN_REMOVE_HEX, { kind: ROOM_COMMAND_REMOVE, participantId: 4 }],
    ['share handoff', GOLDEN_SHARE_CMD_HEX, { kind: ROOM_COMMAND_SHARE_HANDOFF }],
    ['claim share', GOLDEN_CLAIM_SHARE_HEX, { kind: ROOM_COMMAND_CLAIM_SHARE, claimKey: goldenClaimKey }],
  ])('encodes and parses the golden %s command', (_n, hex, cmd) => {
    expect(toHex(encodeRoomCommand(cmd))).toBe(hex);
    expect(parseRoomCommand(fromHex(hex))).toEqual(cmd);
  });

  it.each<[string, string, RoomKnock]>([
    ['waiting', GOLDEN_KNOCK_WAITING_HEX, { state: ROOM_KNOCK_WAITING, answerable: true }],
    ['admitted', GOLDEN_KNOCK_ADMITTED_HEX, { state: ROOM_KNOCK_ADMITTED, answerable: true, pass: goldenPass }],
    ['declined', GOLDEN_KNOCK_DECLINED_HEX, { state: ROOM_KNOCK_DECLINED, answerable: true, retryAfter: 30 }],
    ['declined for good', GOLDEN_KNOCK_BARRED_HEX, { state: ROOM_KNOCK_DECLINED, answerable: false, retryAfter: 0 }],
    ['expired', GOLDEN_KNOCK_EXPIRED_HEX, { state: ROOM_KNOCK_EXPIRED, answerable: false }],
    ['ended', GOLDEN_KNOCK_ENDED_HEX, { state: ROOM_KNOCK_ENDED, answerable: false }],
    ['refused', GOLDEN_KNOCK_REFUSED_HEX, { state: ROOM_KNOCK_REFUSED, answerable: false }],
  ])('encodes and parses the golden %s RoomKnock', (_n, hex, k) => {
    expect(toHex(encodeRoomKnock(k))).toBe(hex);
    expect(parseRoomKnock(fromHex(hex))).toEqual(k);
  });

  it('sizes the admitted knock at MAX_ROOM_KNOCK_SIZE', () => {
    expect(fromHex(GOLDEN_KNOCK_ADMITTED_HEX).length).toBe(MAX_ROOM_KNOCK_SIZE);
  });

  const entry = (id: string, flags: string, nick: string): string => id + flags + '0001' + nick;

  it.each([
    ['queue zero id', '011500000007' + '80' + '01' + entry('0000', '00', '0141')],
    ['queue descending', '011500000007' + '80' + '02' + entry('0005', '00', '0141') + entry('0003', '00', '0141')],
    ['queue duplicate', '011500000007' + '80' + '02' + entry('0005', '00', '0141') + entry('0005', '00', '0141')],
    ['queue reserved flag', '011500000007' + '80' + '01' + entry('0001', '02', '0141')],
    ['queue empty name', '011500000007' + '80' + '01' + entry('0001', '00', '00')],
    ['queue too many', '011500000007' + '80' + '21' + entry('0001', '00', '0141').repeat(33)],
    ['queue trailing', GOLDEN_KNOCK_QUEUE_EMPTY_HEX + '00'],
    ['answered zero id', '011500000007' + '81' + '0000' + '01' + '0002'],
    ['answered outcome 0', '011500000007' + '81' + '0003' + '00' + '0002'],
    ['answered outcome 5', '011500000007' + '81' + '0003' + '05' + '0002'],
    ['ask reserved bits', '011500000007' + '82' + '04'],
    ['ask high bit', '011500000007' + '82' + '80'],
    ['ask trailing', GOLDEN_ASK_TO_JOIN_HEX + '00'],
    ['pass short', '011500000007' + '83' + '0f' + 'd0'.repeat(15)],
    ['pass long', '011500000007' + '83' + '11' + 'd0'.repeat(17)],
    ['removed trailing', GOLDEN_REMOVED_HEX + '00'],
    ['handoff empty ticket', '011500000007' + '90' + '00' + 'e0'.repeat(16)],
    ['handoff short claim', '011500000007' + '90' + '01' + 'aa' + 'e0'.repeat(15)],
    ['handoff trailing', GOLDEN_SHARE_HANDOFF_HEX + '00'],
    ['companion short', '011500000007' + '91' + 'f0'.repeat(15)],
    ['companion trailing', GOLDEN_COMPANION_KEY_HEX + '00'],
    ['share ended reason 0', '011500000007' + '92' + '00'],
    ['share ended reason 7', '011500000007' + '92' + '07'],
  ])('refuses the event: %s', (_n, hex) => {
    const err = catchError(() => parseRoomEvent(fromHex(hex)));
    expect(err).toBeInstanceOf(WireError);
    expect(err).not.toBeInstanceOf(RoomUnknownKindError);
  });

  it.each([
    ['admit short', '0116' + '80' + '00'],
    ['decline zero', '0116' + '81' + '0000'],
    ['set ask keeper bit', '0116' + '82' + '02'],
    ['set ask trailing', GOLDEN_SET_ASK_TO_JOIN_HEX + '00'],
    ['remove zero', '0116' + '83' + '0000'],
    ['share trailing', GOLDEN_SHARE_CMD_HEX + '00'],
    ['claim short', '0116' + '91' + 'e0'.repeat(15)],
    ['claim trailing', GOLDEN_CLAIM_SHARE_HEX + '00'],
  ])('refuses the command: %s', (_n, hex) => {
    const err = catchError(() => parseRoomCommand(fromHex(hex)));
    expect(err).toBeInstanceOf(WireError);
    expect(err).not.toBeInstanceOf(RoomUnknownKindError);
  });

  it.each([
    ['unknown state', '0121' + '06' + '00'],
    ['reserved flag', '0121' + '00' + '02'],
    ['admitted no pass', '0121' + '01' + '00'],
    ['admitted short pass', '0121' + '01' + '00' + '0f' + 'd0'.repeat(15)],
    ['declined no retry', '0121' + '02' + '00'],
    ['waiting trailing', GOLDEN_KNOCK_WAITING_HEX + '00'],
    ['declined trailing', GOLDEN_KNOCK_DECLINED_HEX + '00'],
    ['a short record', '0121' + '00'],
    ['another type', '0120' + '00' + '00'],
    ['another version', '0221' + '00' + '00'],
  ])('refuses the knock: %s', (_n, hex) => {
    expect(() => parseRoomKnock(fromHex(hex))).toThrow(WireError);
  });

  it('refuses to encode what the parser would refuse', () => {
    const events: [string, RoomEvent][] = [
      ['queue zero id', { seq: 0, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [{ knockId: 0, flags: 0, waited: 0, nickname: 'a' }] }],
      [
        'queue descending',
        {
          seq: 0,
          kind: ROOM_EVENT_KNOCK_QUEUE,
          knocks: [
            { knockId: 2, flags: 0, waited: 0, nickname: 'a' },
            { knockId: 1, flags: 0, waited: 0, nickname: 'b' },
          ],
        },
      ],
      ['queue no name', { seq: 0, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [{ knockId: 1, flags: 0, waited: 0, nickname: '' }] }],
      ['queue flag', { seq: 0, kind: ROOM_EVENT_KNOCK_QUEUE, knocks: [{ knockId: 1, flags: 2, waited: 0, nickname: 'a' }] }],
      [
        'queue too many',
        {
          seq: 0,
          kind: ROOM_EVENT_KNOCK_QUEUE,
          knocks: Array.from({ length: MAX_ROOM_KNOCKS + 1 }, (_, i) => ({ knockId: i + 1, flags: 0, waited: 0, nickname: 'a' })),
        },
      ],
      ['answered id 0', { seq: 0, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 0, knockOutcome: 1, knockBy: 0 }],
      ['answered out 0', { seq: 0, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 1, knockOutcome: 0, knockBy: 0 }],
      ['answered out 5', { seq: 0, kind: ROOM_EVENT_KNOCK_ANSWERED, knockId: 1, knockOutcome: 5, knockBy: 0 }],
      ['ask bits', { seq: 0, kind: ROOM_EVENT_ASK_TO_JOIN, askFlags: 0x04 }],
      ['pass short', { seq: 0, kind: ROOM_EVENT_PASS, pass: goldenPass.subarray(0, 15) }],
      ['handoff no ticket', { seq: 0, kind: ROOM_EVENT_SHARE_HANDOFF, shareTicket: new Uint8Array(0), shareClaimKey: goldenClaimKey }],
      [
        'handoff long',
        {
          seq: 0,
          kind: ROOM_EVENT_SHARE_HANDOFF,
          shareTicket: new Uint8Array(MAX_SHARE_TICKET_LEN + 1),
          shareClaimKey: goldenClaimKey,
        },
      ],
      ['handoff no claim', { seq: 0, kind: ROOM_EVENT_SHARE_HANDOFF, shareTicket: new Uint8Array([1]), shareClaimKey: new Uint8Array(0) }],
      ['companion short', { seq: 0, kind: ROOM_EVENT_COMPANION_KEY, companionKey: goldenCompanion.subarray(0, 8) }],
      ['ended reason 0', { seq: 0, kind: ROOM_EVENT_SHARE_ENDED, reason: 0 }],
      ['ended reason 7', { seq: 0, kind: ROOM_EVENT_SHARE_ENDED, reason: 7 }],
    ];
    for (const [name, ev] of events) {
      const err = catchError(() => encodeRoomEvent(ev));
      expect(err, name).toBeInstanceOf(WireError);
      expect(err, name).not.toBeInstanceOf(RoomUnknownKindError);
    }
    const commands: [string, RoomCommand][] = [
      ['decline 0', { kind: ROOM_COMMAND_DECLINE, knockId: 0 }],
      ['set keeper', { kind: ROOM_COMMAND_SET_ASK_TO_JOIN, askFlags: ROOM_ASK_FLAG_KEEPER }],
      ['remove 0', { kind: ROOM_COMMAND_REMOVE, participantId: 0 }],
      ['claim short', { kind: ROOM_COMMAND_CLAIM_SHARE, claimKey: goldenClaimKey.subarray(0, 4) }],
    ];
    for (const [name, cmd] of commands) {
      const err = catchError(() => encodeRoomCommand(cmd));
      expect(err, name).toBeInstanceOf(WireError);
      expect(err, name).not.toBeInstanceOf(RoomUnknownKindError);
    }
    const knocks: [string, RoomKnock][] = [
      ['state 6', { state: 6, answerable: false }],
      ['admitted no pass', { state: ROOM_KNOCK_ADMITTED, answerable: false }],
      ['pass when waiting', { state: ROOM_KNOCK_WAITING, answerable: false, pass: goldenPass }],
      ['retry when ended', { state: ROOM_KNOCK_ENDED, answerable: false, retryAfter: 3 }],
      ['short pass', { state: ROOM_KNOCK_ADMITTED, answerable: false, pass: goldenPass.subarray(0, 3) }],
    ];
    for (const [name, k] of knocks) {
      expect(() => encodeRoomKnock(k), name).toThrow(WireError);
    }
  });

  // docs/100 D11: 0x08 is new to every shipped parser, as 0x04 was in R89.
  it('accepts ROOM_CAP_ASK, which every parser before R97 rejected, and nothing wider', () => {
    expect(ROOM_CAP_ASK & ROOM_CAP_MASK_BEFORE_R97).toBe(0);
    const hello = { ...goldenRoomHello, wantCaps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA | ROOM_CAP_ASK };
    expect(toHex(encodeRoomHello(hello))).toBe(GOLDEN_ROOM_HELLO_ASK_HEX);
    expect(parseRoomHello(fromHex(GOLDEN_ROOM_HELLO_ASK_HEX))).toEqual(hello);
    expect(fromHex(GOLDEN_ROOM_HELLO_ASK_HEX)[4] & ~ROOM_CAP_MASK_BEFORE_R97).not.toBe(0);
    expect(parseRoomState(patched(GOLDEN_ROOM_STATE_STATIC_HEX, 3, ROOM_CAP_ASK)).caps).toBe(ROOM_CAP_ASK);
    for (const caps of [0x10, 0x20, 0x40, 0x80]) {
      expect(() => parseRoomHello(patched(GOLDEN_ROOM_HELLO_ASK_HEX, 4, caps))).toThrow(/reserved capability/);
      expect(() => encodeRoomHello({ ...goldenRoomHello, wantCaps: caps })).toThrow(/reserved capability/);
      expect(() => parseRoomState(patched(GOLDEN_ROOM_STATE_STATIC_HEX, 3, caps))).toThrow(/reserved capability/);
      expect(() => encodeRoomState({ ...goldenRoomStateStatic, caps })).toThrow(/reserved capability/);
    }
  });

  // docs/100 D10: a parser without the kinds skips them. The 0x80 and 0x90
  // ranges were unknown kinds before R97; the next kinds in each still are.
  it.each([0x85, 0x8f, 0x93, 0x9f])('still skips the unknown kind 0x%s', (k) => {
    const ev = catchError(() => parseRoomEvent(fromHex('011500000007' + k.toString(16))));
    expect(ev).toBeInstanceOf(RoomUnknownKindError);
    expect((ev as RoomUnknownKindError).kind).toBe(k);
    expect((ev as RoomUnknownKindError).seq).toBe(7);
    const cmd = catchError(() => parseRoomCommand(fromHex('0116' + k.toString(16))));
    expect(cmd).toBeInstanceOf(RoomUnknownKindError);
    expect((cmd as RoomUnknownKindError).kind).toBe(k);
  });

  // The largest KnockQueue fits a record and round-trips.
  it('round-trips the largest KnockQueue', () => {
    const ev: RoomEvent = {
      seq: 0,
      kind: ROOM_EVENT_KNOCK_QUEUE,
      knocks: Array.from({ length: MAX_ROOM_KNOCKS }, (_, i) => ({
        knockId: i + 1,
        flags: 0,
        waited: 600,
        nickname: 'a'.repeat(MAX_ROOM_NICKNAME_LEN),
      })),
    };
    const enc = encodeRoomEvent(ev);
    expect(enc.length).toBeLessThanOrEqual(2048);
    expect(parseRoomEvent(enc)).toEqual(ev);
  });
});

describe('RoomCommand PresentSecret bounds', () => {
  it.each([
    ['empty', [1, 0x16, 6, 0]],
    ['short', [1, 0x16, 6, 2, 0x61]],
    ['trailing', [1, 0x16, 6, 1, 0x61, 0x62]],
    ['not utf-8', [1, 0x16, 6, 1, 0xff]],
  ])('refuses a malformed one (%s)', (_name, bytes) => {
    expect(() => parseRoomCommand(new Uint8Array(bytes))).toThrow(WireError);
  });
  it('encodes 1 to 255 bytes only', () => {
    const encode = (secret: string) => encodeRoomCommand({ kind: ROOM_COMMAND_PRESENT_SECRET, secret });
    expect(() => encode('')).toThrow(WireError);
    expect(() => encode('a'.repeat(MAX_ROOM_SECRET_LEN + 1))).toThrow(WireError);
    expect(encode('a'.repeat(MAX_ROOM_SECRET_LEN))).toHaveLength(4 + MAX_ROOM_SECRET_LEN);
  });
});
