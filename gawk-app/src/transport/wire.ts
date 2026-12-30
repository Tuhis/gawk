// TypeScript mirror of the relay's wire format (gawk-server/wire).
// The Go package is the source of truth; the golden hex vectors in
// wire.test.ts are copied verbatim from wire_test.go and guarantee the two
// implementations stay byte-compatible. If a vector fails, the wire format
// changed — fix the drift, don't regenerate the vector.
//
// Every datagram starts with a 2-byte prefix: byte 0 protocol version, byte
// 1 message type. All multi-byte integers are big-endian (DataView default).
//
//   0x01 VideoChunk (20-byte header, then payload):
//     byte 2       uint8   flags        bit0 = keyframe
//     byte 3       uint8   reserved (0)
//     bytes 4-7    uint32  frameID
//     bytes 8-9    uint16  chunkIndex   0-based
//     bytes 10-11  uint16  chunkCount   total chunks in the frame (>= 1)
//     bytes 12-19  uint64  timestampUs
//
//   0x02 DecoderConfig:
//     byte 2       uint8   reserved (0)
//     byte 3       uint8   codecLen
//     bytes 4..    codecLen bytes of ASCII codec string, then extradata
//
//   0x05 TimeSync (exactly 18 bytes):
//     bytes 2-9    uint64  clientTimeUs   sender's clock at send; echoed back
//     bytes 10-17  uint64  serverTimeUs   relay monotonic clock; 0 in requests
//
//   0x06 ClockMapping (exactly 10 bytes):
//     bytes 2-9    int64   offsetUs       relayClockUs = timestampUs + offsetUs
//
// Parse functions never copy: returned payload/extradata are subarray views
// of the input. Callers that retain them past the datagram buffer's
// lifetime must copy.

export const WIRE_VERSION = 0x01;

export const TYPE_VIDEO_CHUNK = 0x01;
export const TYPE_DECODER_CONFIG = 0x02;
export const TYPE_BROADCAST_ANNOUNCE = 0x03;
// StreamFrame: never a datagram — the payload of one unidirectional stream
// carrying exactly one keyframe. See encode/parseStreamFrame below.
export const TYPE_STREAM_FRAME = 0x04;
// TimeSync: client↔relay clock-sync ping/pong datagram. The client sends it
// with serverTimeUs = 0; the relay echoes clientTimeUs and fills its monotonic
// clock, giving the client an NTP-style offset + RTT sample.
export const TYPE_TIME_SYNC = 0x05;
// ClockMapping: broadcaster→viewers, relayed + cached by the relay like the
// keyframe prime. Maps frame timestamps onto the relay clock so a viewer (with
// its own TimeSync offset) can compute absolute capture→render.
export const TYPE_CLOCK_MAPPING = 0x06;
// AudioFrame: broadcaster→viewers, one complete Opus packet per datagram — no
// chunking, no reassembly, no keyframes. seq is audio's own uint32 sequence
// space (same serial arithmetic as frameIds); timestampUs is on the
// broadcaster's performance.now() µs clock, the same clock video capture
// stamps, so A/V skew is a subtraction.
export const TYPE_AUDIO_FRAME = 0x07;
// AudioConfig: broadcaster→viewers, relayed + cached by the hub like
// ClockMapping (join-primed, invalidated with the other caches). Re-sent at
// 1 Hz by the broadcaster — audio has no keyframe to anchor config re-emits
// to; idempotent on the viewer.
export const TYPE_AUDIO_CONFIG = 0x08;
// ResumeToken: server→publisher on its own uni stream right after the session
// upgrade. The broadcaster presents it (hex, as the `resume` query param) to
// claim /publish/{id} on any pod — auto-resume, manual reclaim, and relay
// restarts all ride it.
export const TYPE_RESUME_TOKEN = 0x09;
// ReliableCarrier: the stream-kind discriminator of a relay→subscriber uni
// stream carrying delta datagrams reliably to an opted-in resilient
// subscriber. Never a datagram. The stream opens with the two-byte prologue
// version‖type (a keyframe stream starts version‖0x04, so a bare length prefix
// would be ambiguous), then records of uint16 length (BE) ‖ verbatim datagram
// bytes — each record a complete datagram the relay would otherwise have sent
// unreliably.
export const TYPE_RELIABLE_CARRIER = 0x0a;
// ViewerCount: relay-originated only — the live "N watching" number pushed to
// viewers and the broadcaster (and, in cluster mode, an edge's local count
// reported up to its origin — a leg browsers never see). Clients parse it and
// never send it.
export const TYPE_VIEWER_COUNT = 0x0b;
// DeliveryAck: relay→viewer, once at join. Says what this subscriber is
// ACTUALLY being served — delivery is negotiated by query param, and a
// DVR-replayed GOP is byte-identical on the wire to a live one, so without
// this the viewer cannot tell an honoured request from a downgrade or from a
// relay too old to know the parameter.
export const TYPE_DELIVERY_ACK = 0x0c;
// TelemetryHello: relay→client, once per session on its own reliable uni
// stream. Carries this session's telemetry token, the OBFUSCATED broadcast
// key (so a client never reports a joinable ID), and whether the fleet
// collects telemetry at all. Clients parse it and never send it; a relay that
// sends none is treated exactly like enabled: false.
export const TYPE_TELEMETRY_HELLO = 0x0d;
// ParityChunk: broadcaster→relay→viewers, one RAID-6 P/Q parity symbol over a
// delta frame's data chunks, so a live-edge viewer repairs chunk loss without
// the reliable carrier's latency. Deltas only — keyframes ride reliable uni
// streams already. The relay computes nothing: it forwards a per-subscriber
// PREFIX of the symbols the producer emitted. Encoding lives in parity.ts.
export const TYPE_PARITY_CHUNK = 0x0e;
// RelayCapabilities: relay→client, once per session on both routes, naming
// the optional features this fleet supports and at what level. Its own
// message rather than extra BroadcastAnnounce fields because the parsers are
// strict and the WebTransport API exposes no response headers — so a producer
// that never sees it emits no parity, and a new broadcaster stays compatible
// with an older relay.
export const TYPE_RELAY_CAPABILITIES = 0x0f;
// StripeState: client→relay, the one message a striping viewer sends on its
// primary subscribe session to suppress (or restore) delta datagrams there
// while stripe legs carry them. Level state, re-sent at 1 Hz while striped;
// the relay expires stale suppression so a lost message converges to
// duplicates, never holes. Encoding lives beside the other fixed-size messages
// below.
export const TYPE_STRIPE_STATE = 0x10;
// RelayIdentity: relay→client on a uni stream at /echo session start —
// version + operator display name for the server picker's probe. Trailing
// bytes past the declared fields are TOLERATED (the managed-mode extension
// space, a documented deviation from house strictness); the flags byte stays
// strict. Clients parse it and never send it.
export const TYPE_RELAY_IDENTITY = 0x11;
// TelemetryEndpoint: relay→client on its own uni stream on the media routes —
// the fleet's advertised telemetry ingest URL, which wins over the
// deployment's configured one. Same trailing-bytes tolerance and strict flags
// as RelayIdentity; never sent by clients.
export const TYPE_TELEMETRY_ENDPOINT = 0x12;
// Room control protocol: four message types that travel as length-prefixed
// records on ONE bidirectional stream per room control session (CONNECT
// /room/{code}). Never datagrams; media never rides this stream.
// Encoders/parsers live in the room section at the bottom.
// RoomHello: client → relay, once, the first record on the stream.
export const TYPE_ROOM_HELLO = 0x13;
// RoomState: relay → client, a full snapshot — sent once after RoomHello and
// again after any adoption or proxy re-establishment. Replace, never merge.
export const TYPE_ROOM_STATE = 0x14;
// RoomEvent: relay → client, one delta.
export const TYPE_ROOM_EVENT = 0x15;
// RoomCommand: client → relay.
export const TYPE_ROOM_COMMAND = 0x16;

export const CLOSE_CODE_BROADCAST_ENDED = 4000;
// The relay evicted this subscriber because its keyframe stream opens failed
// persistently (typically a zombie session with exhausted stream credit).
// Non-terminal by design: the viewer's normal reconnect applies (a fresh
// session restores stream credit), so no special handling — mirrored from Go
// wire.CloseCodeSubscriberUnresponsive for namespace parity.
export const CLOSE_CODE_SUBSCRIBER_UNRESPONSIVE = 4001;
// The relay pod is shutting down for a planned rollout: sent while the pod is
// still Ready, so it reliably reaches the peer. Non-terminal and explicitly
// fast — the client reconnects immediately (0 ms first retry); a ready
// replacement pod is behind the same Service.
export const CLOSE_CODE_SERVER_DRAINING = 4002;
// Internal edge sessions only: the origin lost its Lease and is demoting.
// Browsers never receive it — mirrored for namespace parity.
export const CLOSE_CODE_ORIGIN_MOVED = 4003;
// The relay deposed this publisher session because a newer session claimed its
// broadcast ID with a verified resume token. Newest publisher wins: the relay
// can't tell a silently-dead publisher from a live one inside the QUIC idle
// window, and refusing the reclaim would orphan every viewer. In practice it
// lands on the broadcaster's own zombie session; a live session receiving it
// has been replaced and must not resume back. Mirrored from Go
// wire.CloseCodePublisherSuperseded.
export const CLOSE_CODE_PUBLISHER_SUPERSEDED = 4004;
// The relay reaped this stripe leg as orphaned: the primary session sharing
// its ?owner= token ended, or the leg's liveness lease expired. NOT terminal —
// the leg-death fallback applies (unstripe, then re-engage through a fresh
// session set), exactly as for any other leg death. Never sent to a primary.
// Mirrored from Go wire.CloseCodeStripeLegOrphaned.
export const CLOSE_CODE_STRIPE_LEG_ORPHANED = 4005;
// The relay closed this deep-buffer stripe leg because it finished draining:
// the viewer sent it StripeState Striped=false on its own session, and every
// GOP the leg owed has been delivered (R87, docs/91 D11). The expected end of
// a drain, never a leg death. Never sent to a primary. Mirrored from Go
// wire.CloseCodeStripeLegDrained.
export const CLOSE_CODE_STRIPE_LEG_DRAINED = 4020;
// The operator terminated this broadcast — sent to the publisher being killed
// and to every viewer of it. TERMINAL in both roles: a viewer must not
// reconnect and a publisher must not auto-resume, because the ID is banned for
// at least the kill cooldown and a reclaim would only collect a 451. Distinct
// from 4000 precisely so the viewer can be told a moderator ended the stream.
// Mirrored from Go wire.CloseCodeTerminatedByOperator.
export const CLOSE_CODE_TERMINATED_BY_OPERATOR = 4006;
// Sent on a room CONTROL session when the room ends: empty-grace expiry, an
// explicit end from a creator-token holder, or the operator deleting the Room
// CR. TERMINAL for the room session only — a client must not reconnect to the
// room — while the participant's media sessions have their own lifecycle and
// are untouched (attached broadcasts keep streaming to anyone watching them
// directly). Never sent on a publish or subscribe session. Mirrored from Go
// wire.CloseCodeRoomEnded.
export const CLOSE_CODE_ROOM_ENDED = 4007;
// 4008–4011 are left unallocated for R43 (docs/45 D3).
// A home pod closes an outside viewer with this when the broadcast lives on an
// R74 PoP relay whose uplink budget is spent (docs/76 item 28), after the
// in-band SessionClosing. NOT terminal: the viewer shows "This stream is at a
// LAN party with limited internet. Outside viewing is full right now; we'll
// keep trying." and retries every 20 s. Mirrored from Go
// wire.CloseCodePopUplinkFull.
export const CLOSE_CODE_POP_UPLINK_FULL = 4012;
// Home → a PoP's uplink leg only (Go to Go): the linger after the last outside
// viewer expired. Browsers never receive it — mirrored for namespace parity.
// Mirrored from Go wire.CloseCodePopNoDemand.
export const CLOSE_CODE_POP_NO_DEMAND = 4013;
// R78 (docs/79 D1): the broadcaster stopped on purpose, in both directions.
// A publisher closes its own session with it on Stop. The relay then ends the
// broadcast now and closes its viewers with it, after the in-band
// SessionClosing. NOT terminal for a viewer: it shows "Broadcast ended" and
// keeps dialling the code, so a restart on the same code resumes by itself.
// Mirrored from Go wire.CloseCodeBroadcasterStopped.
export const CLOSE_CODE_BROADCASTER_STOPPED = 4014;
// R79 (docs/80 D17): the bridge closes a browser's VOICE session with this
// because the person was removed from voice — a gawk kill or ban, the room
// ending or removing them, a Mumble kick or ban, or a newer voice session of
// the same participant (newest wins, D5). TERMINAL for voice: the browser does
// not rejoin voice by itself. It never touches the room control session. Sent
// in-band first (SessionClosing). Mirrored from Go wire.CloseCodeVoiceRemoved.
export const CLOSE_CODE_VOICE_REMOVED = 4015;
// R79 (docs/80 D18): the bridge could not connect the person to Mumble —
// murmur down, the bridge autobanned, murmur full, a channel the bridged user
// may not enter, or a voice cap. NOT terminal: the browser says voice is
// unavailable, with the close's reason, and offers to try again. Sent in-band
// first. Mirrored from Go wire.CloseCodeVoiceUnavailable.
export const CLOSE_CODE_VOICE_UNAVAILABLE = 4016;
// R33 (docs/83 D3): closes a mint-only publish session (`/publish?mint=1`).
// The relay announced a fresh broadcast ID and its resume token and created
// no broadcast; the ID and token are the result, and the first reclaim with
// them creates the broadcast. Terminal: never redial or resume on it. Sent
// in-band first. Mirrored from Go wire.CloseCodePublishMinted.
export const CLOSE_CODE_PUBLISH_MINTED = 4017;
// The relay refused this viewer for capacity, on an upgraded /subscribe
// session it closes at once, because a refused CONNECT's 429 is invisible
// here and read as "Streamer offline" (BUGS.md fix 2026-11-06). 4018: the
// broadcast is at its viewer limit. 4019: the relay is (its total, or a PoP's
// downlink to home). NOT terminal: the viewer says the stream (or server) is
// full and retries every 20 s outside its budget, the 4012 pattern. Sent
// in-band first. Mirrored from Go wire.CloseCodeBroadcastFull /
// wire.CloseCodeRelayFull.
export const CLOSE_CODE_BROADCAST_FULL = 4018;
export const CLOSE_CODE_RELAY_FULL = 4019;
// R97 (docs/100 D13): closes the room control session of a participant a
// keeper removed, after a RoomEvent Removed record so a browser that never
// reads the close code still knows. TERMINAL for the room session: the link
// alone does not bring them back, they must ask to join again. Mirrored from
// Go wire.CloseCodeRoomRemoved.
export const CLOSE_CODE_ROOM_REMOVED = 4021;
// R97 (docs/100 D20, D21): closes a desktop companion session whose share
// ended for a reason it was told in a RoomEvent ShareEnded record. TERMINAL:
// the companion must not reconnect, and ends its broadcast. Room control
// sessions only. Mirrored from Go wire.CloseCodeRoomShareEnded.
export const CLOSE_CODE_ROOM_SHARE_ENDED = 4022;

// SessionClosing: relay→client on its own server-opened uni
// stream, a settle interval BEFORE the relay closes the session with this
// code. It exists because Chrome never reads a webtransport-go close code —
// the relay's close packet carries STOP_SENDING on the CONNECT stream ahead
// of the close capsule, and Chrome fails the session on it ("Connection
// lost.", no closeCode; quic-go/webtransport-go#242). A client uses it when
// `closed` settles without a code, and keeps a code it did read. Sent for
// the terminal codes (4000, 4004, 4006, 4017), R74's non-terminal 4012,
// R78's non-terminal 4014 and the capacity refusals 4018/4019 on
// publish/subscribe sessions, and by the R79 bridge for 4002, 4015 and 4016
// on voice sessions;
// room control sessions have RoomEnding instead. Layout: version, type 0x17,
// uint32 BE code in [4000, 4999] — exactly 6 bytes. Mirrored from Go
// wire.TypeSessionClosing.
export const TYPE_SESSION_CLOSING = 0x17;
export const SESSION_CLOSING_SIZE = 6;
const MIN_GAWK_CLOSE_CODE = 4000;
const MAX_GAWK_CLOSE_CODE = 4999;

export function encodeSessionClosing(code: number): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(code) || code < MIN_GAWK_CLOSE_CODE || code > MAX_GAWK_CLOSE_CODE) {
    throw new WireError(`invalid session closing: code ${code} outside ${MIN_GAWK_CLOSE_CODE}-${MAX_GAWK_CLOSE_CODE}`);
  }
  const msg = new Uint8Array(SESSION_CLOSING_SIZE);
  msg[0] = WIRE_VERSION;
  msg[1] = TYPE_SESSION_CLOSING;
  new DataView(msg.buffer).setUint32(2, code, false);
  return msg;
}

export function parseSessionClosing(msg: Uint8Array): number {
  if (msg.length < SESSION_CLOSING_SIZE) {
    throw new WireError(`message too short: ${msg.length} bytes, need ${SESSION_CLOSING_SIZE} for session closing`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== TYPE_SESSION_CLOSING) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want session closing`);
  }
  if (msg.length !== SESSION_CLOSING_SIZE) {
    throw new WireError(`invalid session closing: ${msg.length} bytes, want ${SESSION_CLOSING_SIZE}`);
  }
  const code = new DataView(msg.buffer, msg.byteOffset, msg.byteLength).getUint32(2, false);
  if (code < MIN_GAWK_CLOSE_CODE || code > MAX_GAWK_CLOSE_CODE) {
    throw new WireError(`invalid session closing: code ${code} outside ${MIN_GAWK_CLOSE_CODE}-${MAX_GAWK_CLOSE_CODE}`);
  }
  return code;
}

// Wire frameIds are uint32 and wrap; consumers must compare them with serial
// arithmetic (RFC 1982 flavored), not `<`/`>`. `a` is ahead of `b` when the
// forward distance b→a (mod 2^32) is under half the space — so ids just past
// a rollover count as ahead of ids just before it, while a genuine backwards
// jump (broadcaster restart resetting to 0) still reads as "behind" and is
// handled by keyframe-driven resync instead (reassembler watermark reset +
// reorder-buffer keyframe jump).
export function frameIdAhead(a: number, b: number): boolean {
  return a !== b && ((a - b) >>> 0) < 0x8000_0000;
}

// The wrap-aware successor of a uint32 frameId.
export function nextFrameId(id: number): number {
  return (id + 1) >>> 0;
}

export const MAX_DATAGRAM_SIZE = 1200;
export const VIDEO_CHUNK_HEADER_SIZE = 20;
export const MAX_CHUNK_PAYLOAD = MAX_DATAGRAM_SIZE - VIDEO_CHUNK_HEADER_SIZE;
// Mirrors wire.MaxChunkCount: the relay drops any chunk whose count exceeds
// this (memory-inflation defense), so a frame that needs more chunks can
// never reach viewers — the encoder must fail loudly instead.
export const MAX_CHUNK_COUNT = 3000;

// StreamFrame constants.
export const STREAM_FRAME_HEADER_SIZE = 24;
// Absolute ceiling on one StreamFrame message (header + config + payload); the
// stream analogue of MAX_CHUNK_COUNT. A reader must never allocate beyond it
// from an untrusted length field.
export const MAX_KEYFRAME_BYTES = 8 * 1024 * 1024;

const FLAG_KEYFRAME = 0x01;

export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireError';
  }
}

export interface VideoChunkHeader {
  keyframe: boolean;
  frameId: number; // uint32, monotonic per publisher session
  chunkIndex: number; // uint16, 0-based
  chunkCount: number; // uint16, >= 1 and > chunkIndex
  timestampUs: bigint; // uint64, EncodedVideoChunk.timestamp
}

export interface DecoderConfigMessage {
  codec: string; // WebCodecs codec string, 1-255 ASCII bytes on the wire
  extradata: Uint8Array; // AVCC bytes for H.264; empty for VP8/VP9
}

export function peekType(dgram: Uint8Array): { version: number; msgType: number } {
  if (dgram.length < 2) {
    throw new WireError(`datagram too short: ${dgram.length} bytes, need at least 2`);
  }
  return { version: dgram[0], msgType: dgram[1] };
}

export function encodeVideoChunk(header: VideoChunkHeader, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  if (payload.length > MAX_CHUNK_PAYLOAD) {
    throw new WireError(`payload ${payload.length} bytes exceeds MAX_CHUNK_PAYLOAD ${MAX_CHUNK_PAYLOAD}`);
  }
  if (header.chunkCount === 0 || header.chunkIndex >= header.chunkCount) {
    throw new WireError(`invalid chunk index ${header.chunkIndex} / count ${header.chunkCount}`);
  }
  if (header.chunkCount > MAX_CHUNK_COUNT) {
    throw new WireError(`chunk count ${header.chunkCount} exceeds MAX_CHUNK_COUNT ${MAX_CHUNK_COUNT}`);
  }
  const dgram = new Uint8Array(VIDEO_CHUNK_HEADER_SIZE + payload.length);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_VIDEO_CHUNK;
  dgram[2] = header.keyframe ? FLAG_KEYFRAME : 0;
  dgram[3] = 0;
  view.setUint32(4, header.frameId);
  view.setUint16(8, header.chunkIndex);
  view.setUint16(10, header.chunkCount);
  view.setBigUint64(12, header.timestampUs);
  dgram.set(payload, VIDEO_CHUNK_HEADER_SIZE);
  return dgram;
}

export function parseVideoChunk(dgram: Uint8Array): { header: VideoChunkHeader; payload: Uint8Array } {
  if (dgram.length < VIDEO_CHUNK_HEADER_SIZE) {
    throw new WireError(
      `datagram too short: ${dgram.length} bytes, need at least ${VIDEO_CHUNK_HEADER_SIZE} for video chunk`,
    );
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_VIDEO_CHUNK) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want video chunk`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  const header: VideoChunkHeader = {
    keyframe: (dgram[2] & FLAG_KEYFRAME) !== 0,
    frameId: view.getUint32(4),
    chunkIndex: view.getUint16(8),
    chunkCount: view.getUint16(10),
    timestampUs: view.getBigUint64(12),
  };
  if (header.chunkCount === 0 || header.chunkIndex >= header.chunkCount) {
    throw new WireError(`invalid chunk index ${header.chunkIndex} / count ${header.chunkCount}`);
  }
  if (header.chunkCount > MAX_CHUNK_COUNT) {
    throw new WireError(`chunk count ${header.chunkCount} exceeds MAX_CHUNK_COUNT ${MAX_CHUNK_COUNT}`);
  }
  return { header, payload: dgram.subarray(VIDEO_CHUNK_HEADER_SIZE) };
}

export function encodeDecoderConfig(config: DecoderConfigMessage): Uint8Array<ArrayBuffer> {
  const codecBytes = new TextEncoder().encode(config.codec);
  if (codecBytes.length === 0 || codecBytes.length > 255) {
    throw new WireError(`invalid codec string: ${codecBytes.length} bytes, want 1-255`);
  }
  const total = 4 + codecBytes.length + config.extradata.length;
  if (total > MAX_DATAGRAM_SIZE) {
    throw new WireError(`datagram ${total} bytes exceeds MAX_DATAGRAM_SIZE ${MAX_DATAGRAM_SIZE}`);
  }
  const dgram = new Uint8Array(total);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_DECODER_CONFIG;
  dgram[2] = 0;
  dgram[3] = codecBytes.length;
  dgram.set(codecBytes, 4);
  dgram.set(config.extradata, 4 + codecBytes.length);
  return dgram;
}

export function parseDecoderConfig(dgram: Uint8Array): DecoderConfigMessage {
  if (dgram.length < 4) {
    throw new WireError(`datagram too short: ${dgram.length} bytes, need at least 4 for decoder config`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_DECODER_CONFIG) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want decoder config`);
  }
  const codecLen = dgram[3];
  if (codecLen === 0) {
    throw new WireError('invalid codec string: empty');
  }
  if (4 + codecLen > dgram.length) {
    throw new WireError(`codecLen ${codecLen} overruns ${dgram.length}-byte datagram`);
  }
  return {
    codec: new TextDecoder().decode(dgram.subarray(4, 4 + codecLen)),
    extradata: dgram.subarray(4 + codecLen),
  };
}

export interface StreamFrameHeader {
  keyframe: boolean;
  frameId: number; // uint32, shared numbering with datagram VideoChunks
  timestampUs: bigint; // uint64
  configLen: number; // uint32, byte length of the embedded DecoderConfig datagram (0 = none)
  payloadLen: number; // uint32, byte length of the encoded keyframe
}

// Encodes the 24-byte StreamFrame header. Rejects a declared total
// exceeding MAX_KEYFRAME_BYTES.
export function encodeStreamFrameHeader(header: StreamFrameHeader): Uint8Array<ArrayBuffer> {
  if (STREAM_FRAME_HEADER_SIZE + header.configLen + header.payloadLen > MAX_KEYFRAME_BYTES) {
    throw new WireError(
      `stream frame ${header.configLen + header.payloadLen} body bytes exceeds MAX_KEYFRAME_BYTES ${MAX_KEYFRAME_BYTES}`,
    );
  }
  const buf = new Uint8Array(STREAM_FRAME_HEADER_SIZE);
  const view = new DataView(buf.buffer);
  buf[0] = WIRE_VERSION;
  buf[1] = TYPE_STREAM_FRAME;
  buf[2] = header.keyframe ? FLAG_KEYFRAME : 0;
  buf[3] = 0;
  view.setUint32(4, header.frameId);
  view.setBigUint64(8, header.timestampUs);
  view.setUint32(16, header.configLen);
  view.setUint32(20, header.payloadLen);
  return buf;
}

// Builds a complete StreamFrame message: header + optional config block + the
// encoded keyframe payload. config is a full DecoderConfig datagram (its
// 0x01/0x02 prefix included) or empty.
export function encodeStreamFrame(
  meta: { keyframe: boolean; frameId: number; timestampUs: bigint },
  config: Uint8Array,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const header = encodeStreamFrameHeader({
    ...meta,
    configLen: config.length,
    payloadLen: payload.length,
  });
  const out = new Uint8Array(header.length + config.length + payload.length);
  out.set(header, 0);
  out.set(config, header.length);
  out.set(payload, header.length + config.length);
  return out;
}

// Parses the 24-byte StreamFrame header at the start of buf. Does not require
// buf to hold the whole message (the reader consumes configLen + payloadLen
// further bytes from the stream). Rejects a declared total exceeding
// MAX_KEYFRAME_BYTES.
export function parseStreamFrameHeader(buf: Uint8Array): StreamFrameHeader {
  if (buf.length < STREAM_FRAME_HEADER_SIZE) {
    throw new WireError(
      `stream frame header too short: ${buf.length} bytes, need at least ${STREAM_FRAME_HEADER_SIZE}`,
    );
  }
  if (buf[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${buf[0].toString(16)}`);
  }
  if (buf[1] !== TYPE_STREAM_FRAME) {
    throw new WireError(`unexpected message type 0x${buf[1].toString(16)}, want stream frame`);
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const header: StreamFrameHeader = {
    keyframe: (buf[2] & FLAG_KEYFRAME) !== 0,
    frameId: view.getUint32(4),
    timestampUs: view.getBigUint64(8),
    configLen: view.getUint32(16),
    payloadLen: view.getUint32(20),
  };
  if (STREAM_FRAME_HEADER_SIZE + header.configLen + header.payloadLen > MAX_KEYFRAME_BYTES) {
    throw new WireError(
      `stream frame ${header.configLen + header.payloadLen} body bytes exceeds MAX_KEYFRAME_BYTES ${MAX_KEYFRAME_BYTES}`,
    );
  }
  return header;
}

// TimeSync + ClockMapping. Both are tiny fixed-size datagrams, parsed
// strictly (exact length) — a malformed datagram is dropped, never trusted
// partially.

export const TIME_SYNC_SIZE = 18;
export const CLOCK_MAPPING_SIZE = 10;

export interface TimeSyncMessage {
  clientTimeUs: bigint; // uint64, sender clock at send; the relay echoes it
  serverTimeUs: bigint; // uint64, relay monotonic clock at reply; 0 in requests
}

export function encodeTimeSync(msg: TimeSyncMessage): Uint8Array<ArrayBuffer> {
  const dgram = new Uint8Array(TIME_SYNC_SIZE);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_TIME_SYNC;
  view.setBigUint64(2, msg.clientTimeUs);
  view.setBigUint64(10, msg.serverTimeUs);
  return dgram;
}

export function parseTimeSync(dgram: Uint8Array): TimeSyncMessage {
  if (dgram.length !== TIME_SYNC_SIZE) {
    throw new WireError(`time sync must be exactly ${TIME_SYNC_SIZE} bytes, got ${dgram.length}`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_TIME_SYNC) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want time sync`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return {
    clientTimeUs: view.getBigUint64(2),
    serverTimeUs: view.getBigUint64(10),
  };
}

// offsetUs is signed: relayClockUs = frame.timestampUs + offsetUs (two's
// complement, uint64 wraparound intended on both sides).
export function encodeClockMapping(offsetUs: bigint): Uint8Array<ArrayBuffer> {
  const dgram = new Uint8Array(CLOCK_MAPPING_SIZE);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_CLOCK_MAPPING;
  view.setBigInt64(2, offsetUs);
  return dgram;
}

export function parseClockMapping(dgram: Uint8Array): bigint {
  if (dgram.length !== CLOCK_MAPPING_SIZE) {
    throw new WireError(
      `clock mapping must be exactly ${CLOCK_MAPPING_SIZE} bytes, got ${dgram.length}`,
    );
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_CLOCK_MAPPING) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want clock mapping`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return view.getBigInt64(2);
}

// DeliveryAck: exactly 5 bytes — version, type 0x0c, a mode
// byte, then the accepted buffer in ms (uint16). The encoder exists for tests
// and golden vectors; browsers only ever parse it. An unknown mode throws
// rather than defaulting: a viewer that cannot name what it got is the gap
// this message closes.

export const DELIVERY_ACK_SIZE = 5;

export type DeliveryServedMode = 'datagrams' | 'reliable' | 'dvr';

const DELIVERY_MODES: Record<number, DeliveryServedMode> = {
  0: 'datagrams',
  1: 'reliable',
  2: 'dvr',
};

export interface DeliveryAckMessage {
  mode: DeliveryServedMode;
  bufferMs: number;
}

export function encodeDeliveryAck(mode: DeliveryServedMode, bufferMs: number): Uint8Array<ArrayBuffer> {
  const code = Number(Object.keys(DELIVERY_MODES).find((k) => DELIVERY_MODES[Number(k)] === mode));
  const dgram = new Uint8Array(DELIVERY_ACK_SIZE);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_DELIVERY_ACK;
  dgram[2] = code;
  view.setUint16(3, bufferMs);
  return dgram;
}

export function parseDeliveryAck(dgram: Uint8Array): DeliveryAckMessage {
  if (dgram.length !== DELIVERY_ACK_SIZE) {
    throw new WireError(`delivery ack must be exactly ${DELIVERY_ACK_SIZE} bytes, got ${dgram.length}`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_DELIVERY_ACK) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want delivery ack`);
  }
  const mode = DELIVERY_MODES[dgram[2]];
  if (mode === undefined) {
    throw new WireError(`unknown delivery mode ${dgram[2]}`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return { mode, bufferMs: view.getUint16(3) };
}

// VideoUndeliverable: relay→viewer on datagrams, "I hold video for you and
// cannot get it onto your session" (docs/24 finding 19). Sent at most once a second
// while the relay's keyframe hand-offs to this viewer keep moving zero bytes —
// a static screen produces no keyframes, so it never produces this. Exactly 10
// bytes: version, type 0x1e, uint32 keyframeId (the newest keyframe the relay
// could not deliver), uint32 stalledMs (how long, from the oldest undelivered
// hand-off: the viewer dates the stall with it, docs/24 D7). Strict fixed-length
// parse; clients parse it and never send it. The encoder exists for tests and
// golden vectors.

export const TYPE_VIDEO_UNDELIVERABLE = 0x1e;
export const VIDEO_UNDELIVERABLE_SIZE = 10;

// KeyframeCarrier: broadcaster→relay, the stream-kind discriminator of a GOP
// stream (R84, docs/88 D2). Its prologue is version‖0x1f, then one StreamFrame
// message exactly as a keyframe stream carries it (header, embedded config,
// payload; keyframe flag set), then carrier records (uint16 length ‖ VideoChunk
// or ParityChunk datagram) to the FIN. QUIC delivers a stream in order, so the
// keyframe lands ahead of its GOP's deltas without a stream priority the page
// cannot set. Opened only after the relay advertised CAP_KEYFRAME_CARRIERS.
// Never a datagram; a relay never sends one.
export const TYPE_KEYFRAME_CARRIER = 0x1f;

export interface VideoUndeliverableMessage {
  keyframeId: number;
  stalledMs: number;
}

export function encodeVideoUndeliverable(msg: VideoUndeliverableMessage): Uint8Array<ArrayBuffer> {
  const dgram = new Uint8Array(VIDEO_UNDELIVERABLE_SIZE);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_VIDEO_UNDELIVERABLE;
  view.setUint32(2, msg.keyframeId);
  view.setUint32(6, msg.stalledMs);
  return dgram;
}

export function parseVideoUndeliverable(dgram: Uint8Array): VideoUndeliverableMessage {
  if (dgram.length !== VIDEO_UNDELIVERABLE_SIZE) {
    throw new WireError(
      `video undeliverable must be exactly ${VIDEO_UNDELIVERABLE_SIZE} bytes, got ${dgram.length}`,
    );
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_VIDEO_UNDELIVERABLE) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want video undeliverable`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return { keyframeId: view.getUint32(2), stalledMs: view.getUint32(6) };
}

// ViewerCount: exactly 6 bytes — version, type 0x0b, then a
// uint32 count. Strict fixed-length parse like TimeSync/ClockMapping. The
// encoder exists for tests and golden vectors; browsers only ever parse it.

export const VIEWER_COUNT_SIZE = 6;

export function encodeViewerCount(count: number): Uint8Array<ArrayBuffer> {
  const dgram = new Uint8Array(VIEWER_COUNT_SIZE);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_VIEWER_COUNT;
  view.setUint32(2, count);
  return dgram;
}

export function parseViewerCount(dgram: Uint8Array): number {
  if (dgram.length !== VIEWER_COUNT_SIZE) {
    throw new WireError(`viewer count must be exactly ${VIEWER_COUNT_SIZE} bytes, got ${dgram.length}`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_VIEWER_COUNT) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want viewer count`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return view.getUint32(2);
}

// ResumeToken: version, type 0x09, uint8 tokenLen, token bytes.
// The token is opaque on the wire (the server mints truncated HMACs).

export function encodeResumeToken(token: Uint8Array): Uint8Array<ArrayBuffer> {
  if (token.length === 0 || token.length > 255) {
    throw new WireError(`invalid resume token: ${token.length} bytes, want 1-255`);
  }
  const msg = new Uint8Array(3 + token.length);
  msg[0] = WIRE_VERSION;
  msg[1] = TYPE_RESUME_TOKEN;
  msg[2] = token.length;
  msg.set(token, 3);
  return msg;
}

export function parseResumeToken(msg: Uint8Array): Uint8Array {
  if (msg.length < 3) {
    throw new WireError(`message too short: ${msg.length} bytes, need at least 3 for resume token`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== TYPE_RESUME_TOKEN) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want resume token`);
  }
  const tokenLen = msg[2];
  if (tokenLen === 0 || 3 + tokenLen !== msg.length) {
    throw new WireError(`invalid resume token: declared ${tokenLen} bytes in ${msg.length}-byte message`);
  }
  return msg.subarray(3);
}

// TelemetryHello: exactly 35 bytes — version, type 0x0d,
// a flags byte (bit 0 = enabled), uint16 reportIntervalMs, a 24-byte session
// token, and the 6-byte obfuscated broadcast key. Strict fixed-length parse
// like TimeSync/ClockMapping/ViewerCount, including reserved flag bits, which
// must be clear: a set bit means a field this build would misread. The
// encoder exists for tests and golden vectors; browsers only ever parse it.

export const TELEMETRY_HELLO_SIZE = 35;
export const TELEMETRY_SESSION_TOKEN_SIZE = 24;
export const TELEMETRY_BROADCAST_KEY_SIZE = 6;
const TELEMETRY_FLAG_ENABLED = 0x01;

export interface TelemetryHelloMessage {
  enabled: boolean;
  reportIntervalMs: number;
  // Hex, ready for the ingest envelope. The token is a bearer credential:
  // it is held in memory by the collector, sent only to the ingest endpoint,
  // and deliberately never placed in ViewerStats or a Copy-diagnostics blob.
  token: string;
  broadcastKey: string;
}

export function encodeTelemetryHello(msg: TelemetryHelloMessage): Uint8Array<ArrayBuffer> {
  const token = hexToBytes(msg.token, TELEMETRY_SESSION_TOKEN_SIZE, 'telemetry token');
  const key = hexToBytes(msg.broadcastKey, TELEMETRY_BROADCAST_KEY_SIZE, 'telemetry broadcast key');
  const out = new Uint8Array(TELEMETRY_HELLO_SIZE);
  const view = new DataView(out.buffer);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_TELEMETRY_HELLO;
  out[2] = msg.enabled ? TELEMETRY_FLAG_ENABLED : 0;
  view.setUint16(3, msg.reportIntervalMs);
  out.set(token, 5);
  out.set(key, 5 + TELEMETRY_SESSION_TOKEN_SIZE);
  return out;
}

export function parseTelemetryHello(msg: Uint8Array): TelemetryHelloMessage {
  if (msg.length !== TELEMETRY_HELLO_SIZE) {
    throw new WireError(`telemetry hello must be exactly ${TELEMETRY_HELLO_SIZE} bytes, got ${msg.length}`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== TYPE_TELEMETRY_HELLO) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want telemetry hello`);
  }
  if ((msg[2] & ~TELEMETRY_FLAG_ENABLED) !== 0) {
    throw new WireError(`telemetry hello sets reserved flag bits (0x${msg[2].toString(16)})`);
  }
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  return {
    enabled: (msg[2] & TELEMETRY_FLAG_ENABLED) !== 0,
    reportIntervalMs: view.getUint16(3),
    token: bytesToHex(msg.subarray(5, 5 + TELEMETRY_SESSION_TOKEN_SIZE)),
    broadcastKey: bytesToHex(msg.subarray(5 + TELEMETRY_SESSION_TOKEN_SIZE)),
  };
}

// The sessionId a token names: hex of the 12-byte nonce sitting between the
// 4-byte expiry hour and the 8-byte tag. Mirrors Go's
// `wire.TelemetrySessionID` — the token's layout is a wire fact, so it gets
// exactly one definition per language.
//
// This is the only part of a token that is ever stored, shown or logged. It
// NAMES a session on both sides of the join (the relay records the same value
// as `/statusz subscriberDetails[].sessionId`, the ingest re-derives it from
// the verified token); it does not authorize writing to one — that is the tag,
// which stays behind. Which is exactly why a sessionId can be put on screen
// while the token it came from cannot.
export const TELEMETRY_NONCE_SIZE = 12;
export const TELEMETRY_SESSION_ID_LEN = TELEMETRY_NONCE_SIZE * 2;

export function telemetrySessionId(tokenHex: string): string {
  if (tokenHex.length !== TELEMETRY_SESSION_TOKEN_SIZE * 2 || !/^[0-9a-fA-F]*$/.test(tokenHex)) {
    throw new WireError(
      `invalid telemetry token: want ${TELEMETRY_SESSION_TOKEN_SIZE * 2} hex chars, got ${JSON.stringify(tokenHex)}`,
    );
  }
  return tokenHex.slice(8, 8 + TELEMETRY_SESSION_ID_LEN);
}

function bytesToHex(b: Uint8Array): string {
  let s = '';
  for (const byte of b) s += byte.toString(16).padStart(2, '0');
  return s;
}

function hexToBytes(hex: string, want: number, what: string): Uint8Array {
  if (hex.length !== want * 2 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new WireError(`invalid ${what}: want ${want * 2} hex chars, got ${JSON.stringify(hex)}`);
  }
  const out = new Uint8Array(want);
  for (let i = 0; i < want; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// --- StripeState ------------------------------------------------------------
// Mirrors gawk-server/wire/stripe.go byte for byte.

export const STRIPE_STATE_SIZE = 5;
// Evidence-bound cap on stripe width (coexistence is measured up to 4
// connections; 4 legs × target 6 covers every observed delta frame).
// A constant, not a knob — mirrors wire.MaxStripeLegs.
export const MAX_STRIPE_LEGS = 4;

const STRIPE_FLAG_STRIPED = 0x01;

export interface StripeState {
  // Delta datagrams should be suppressed on the session this rides.
  striped: boolean;
  // Current stripe width, informational (relay /statusz + metrics only).
  // In [1, MAX_STRIPE_LEGS] when striped, 0 otherwise.
  stripeN: number;
}

function validateStripeState(s: StripeState): void {
  if (s.striped) {
    if (s.stripeN < 1 || s.stripeN > MAX_STRIPE_LEGS) {
      throw new WireError(`bad stripeN ${s.stripeN}, want [1, ${MAX_STRIPE_LEGS}] while striped`);
    }
    return;
  }
  if (s.stripeN !== 0) {
    throw new WireError(`bad stripeN ${s.stripeN}, want 0 while not striped`);
  }
}

export function encodeStripeState(s: StripeState): Uint8Array<ArrayBuffer> {
  validateStripeState(s);
  const out = new Uint8Array(STRIPE_STATE_SIZE);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_STRIPE_STATE;
  out[2] = s.striped ? STRIPE_FLAG_STRIPED : 0;
  out[3] = s.stripeN;
  out[4] = 0;
  return out;
}

// Strict, matching the Go parser: unknown flag bits reject — a future
// revision of this message gates on a new RelayCapabilities bit, never on
// old relays guessing.
export function parseStripeState(b: Uint8Array): StripeState {
  if (b.length !== STRIPE_STATE_SIZE) {
    throw new WireError(`stripe state must be exactly ${STRIPE_STATE_SIZE} bytes, got ${b.length}`);
  }
  if (b[0] !== WIRE_VERSION) throw new WireError(`bad wire version 0x${b[0].toString(16)}`);
  if (b[1] !== TYPE_STRIPE_STATE) {
    throw new WireError(`bad type 0x${b[1].toString(16)}, want stripe state 0x10`);
  }
  if ((b[2] & ~STRIPE_FLAG_STRIPED) !== 0) {
    throw new WireError(`unknown stripe flags 0x${b[2].toString(16)}`);
  }
  const s: StripeState = { striped: (b[2] & STRIPE_FLAG_STRIPED) !== 0, stripeN: b[3] };
  validateStripeState(s);
  return s;
}

// The stripe ordinal of a delta datagram: data chunk i has ordinal i, parity
// symbol r over an n-chunk frame has ordinal n+r — so parity keeps its
// measured tail-of-burst position on every leg. Leg j of stripe N carries
// the datagrams with stripeOrdinal(...) % N === j.
export function stripeOrdinal(chunkIndex: number, chunkCount: number, parityIndex: number | null): number {
  return parityIndex != null ? chunkCount + parityIndex : chunkIndex;
}

// AudioFrame + AudioConfig. Mirrors gawk-server/wire; the
// golden vectors in wire.test.ts pin byte compatibility.

export const AUDIO_FRAME_HEADER_SIZE = 16;
// One Opus packet per datagram; 20 ms at 128 kbps is ~320 bytes, so a
// conforming encoder never comes near this ceiling.
export const MAX_AUDIO_PAYLOAD = MAX_DATAGRAM_SIZE - AUDIO_FRAME_HEADER_SIZE;

export interface AudioFrameHeader {
  seq: number; // uint32, audio's own sequence space, monotonic per session
  timestampUs: bigint; // uint64, broadcaster performance.now() µs clock
}

export interface AudioConfigMessage {
  codec: string; // WebCodecs codec string ("opus"), 1-255 ASCII bytes
  sampleRate: number; // uint32, Hz (48000 for opus)
  channels: number; // uint8, >= 1 (2 for the stereo default)
  description: Uint8Array; // codec-specific config; empty for opus
}

export function encodeAudioFrame(header: AudioFrameHeader, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  if (payload.length === 0 || payload.length > MAX_AUDIO_PAYLOAD) {
    throw new WireError(`invalid audio payload: ${payload.length} bytes, want 1-${MAX_AUDIO_PAYLOAD}`);
  }
  const dgram = new Uint8Array(AUDIO_FRAME_HEADER_SIZE + payload.length);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_AUDIO_FRAME;
  dgram[2] = 0;
  dgram[3] = 0;
  view.setUint32(4, header.seq);
  view.setBigUint64(8, header.timestampUs);
  dgram.set(payload, AUDIO_FRAME_HEADER_SIZE);
  return dgram;
}

export function parseAudioFrame(dgram: Uint8Array): { header: AudioFrameHeader; payload: Uint8Array } {
  if (dgram.length < AUDIO_FRAME_HEADER_SIZE) {
    throw new WireError(
      `datagram too short: ${dgram.length} bytes, need at least ${AUDIO_FRAME_HEADER_SIZE} for audio frame`,
    );
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_AUDIO_FRAME) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want audio frame`);
  }
  if (dgram.length === AUDIO_FRAME_HEADER_SIZE) {
    throw new WireError('invalid audio payload: empty');
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  return {
    header: { seq: view.getUint32(4), timestampUs: view.getBigUint64(8) },
    payload: dgram.subarray(AUDIO_FRAME_HEADER_SIZE),
  };
}

export function encodeAudioConfig(config: AudioConfigMessage): Uint8Array<ArrayBuffer> {
  const codecBytes = new TextEncoder().encode(config.codec);
  if (codecBytes.length === 0 || codecBytes.length > 255) {
    throw new WireError(`invalid codec string: ${codecBytes.length} bytes, want 1-255`);
  }
  if (config.sampleRate === 0 || config.channels === 0) {
    throw new WireError(`invalid audio config: sampleRate ${config.sampleRate}, channels ${config.channels}`);
  }
  const total = 4 + codecBytes.length + 5 + config.description.length;
  if (total > MAX_DATAGRAM_SIZE) {
    throw new WireError(`datagram ${total} bytes exceeds MAX_DATAGRAM_SIZE ${MAX_DATAGRAM_SIZE}`);
  }
  const dgram = new Uint8Array(total);
  const view = new DataView(dgram.buffer);
  dgram[0] = WIRE_VERSION;
  dgram[1] = TYPE_AUDIO_CONFIG;
  dgram[2] = 0;
  dgram[3] = codecBytes.length;
  dgram.set(codecBytes, 4);
  view.setUint32(4 + codecBytes.length, config.sampleRate);
  dgram[4 + codecBytes.length + 4] = config.channels;
  dgram.set(config.description, 4 + codecBytes.length + 5);
  return dgram;
}

export function parseAudioConfig(dgram: Uint8Array): AudioConfigMessage {
  if (dgram.length < 4) {
    throw new WireError(`datagram too short: ${dgram.length} bytes, need at least 4 for audio config`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_AUDIO_CONFIG) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want audio config`);
  }
  const codecLen = dgram[3];
  if (codecLen === 0) {
    throw new WireError('invalid codec string: empty');
  }
  if (4 + codecLen + 5 > dgram.length) {
    throw new WireError(`codecLen ${codecLen} overruns ${dgram.length}-byte datagram`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  const config: AudioConfigMessage = {
    codec: new TextDecoder().decode(dgram.subarray(4, 4 + codecLen)),
    sampleRate: view.getUint32(4 + codecLen),
    channels: dgram[4 + codecLen + 4],
    description: dgram.subarray(4 + codecLen + 5),
  };
  if (config.sampleRate === 0 || config.channels === 0) {
    throw new WireError(`invalid audio config: sampleRate ${config.sampleRate}, channels ${config.channels}`);
  }
  return config;
}

// Reliable-carrier framing. The viewer only ever parses carriers (the relay
// writes them); the broadcaster writes keyframe carriers (R84) with these
// encoders and the record encoder.

export const CARRIER_PROLOGUE_SIZE = 2;
export const CARRIER_RECORD_HEADER_SIZE = 2;

export function encodeCarrierPrologue(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([WIRE_VERSION, TYPE_RELIABLE_CARRIER]);
}

export function encodeKeyframeCarrierPrologue(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([WIRE_VERSION, TYPE_KEYFRAME_CARRIER]);
}

export function encodeCarrierRecord(dgram: Uint8Array): Uint8Array<ArrayBuffer> {
  if (dgram.length === 0 || dgram.length > MAX_DATAGRAM_SIZE) {
    throw new WireError(`invalid carrier record: ${dgram.length} bytes, want 1-${MAX_DATAGRAM_SIZE}`);
  }
  const out = new Uint8Array(CARRIER_RECORD_HEADER_SIZE + dgram.length);
  new DataView(out.buffer).setUint16(0, dgram.length);
  out.set(dgram, CARRIER_RECORD_HEADER_SIZE);
  return out;
}

export function parseCarrierPrologue(buf: Uint8Array): void {
  if (buf.length < CARRIER_PROLOGUE_SIZE) {
    throw new WireError(`carrier prologue too short: ${buf.length} bytes, need ${CARRIER_PROLOGUE_SIZE}`);
  }
  if (buf[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${buf[0].toString(16)}`);
  }
  if (buf[1] !== TYPE_RELIABLE_CARRIER) {
    throw new WireError(`unexpected message type 0x${buf[1].toString(16)}, want reliable carrier`);
  }
}

export function parseKeyframeCarrierPrologue(buf: Uint8Array): void {
  if (buf.length < CARRIER_PROLOGUE_SIZE) {
    throw new WireError(`keyframe carrier prologue too short: ${buf.length} bytes, need ${CARRIER_PROLOGUE_SIZE}`);
  }
  if (buf[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${buf[0].toString(16)}`);
  }
  if (buf[1] !== TYPE_KEYFRAME_CARRIER) {
    throw new WireError(`unexpected message type 0x${buf[1].toString(16)}, want keyframe carrier`);
  }
}

// Incremental record framing for a carrier stream: push() arbitrary read
// chunks (records span chunk boundaries), get back complete records. Each
// returned record is a fresh copy owning its buffer — safe to retain in the
// reassembler and to transfer across a worker boundary. Throws WireError on a
// zero or oversize declared length (framing corruption — the caller must
// abandon the stream; there is no way to resynchronize a length-prefixed
// stream after a bad length).
export class CarrierRecordParser {
  private pending: Uint8Array = new Uint8Array(0);

  // True while a partial record is buffered — clean EOF with hasPartial()
  // means the stream was truncated mid-record.
  hasPartial(): boolean {
    return this.pending.length > 0;
  }

  push(chunk: Uint8Array): Uint8Array<ArrayBuffer>[] {
    let buf: Uint8Array;
    if (this.pending.length === 0) {
      buf = chunk;
    } else {
      buf = new Uint8Array(this.pending.length + chunk.length);
      buf.set(this.pending, 0);
      buf.set(chunk, this.pending.length);
    }

    const records: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0;
    while (buf.length - offset >= CARRIER_RECORD_HEADER_SIZE) {
      const len = (buf[offset] << 8) | buf[offset + 1];
      if (len === 0 || len > MAX_DATAGRAM_SIZE) {
        throw new WireError(`invalid carrier record: declared ${len} bytes, want 1-${MAX_DATAGRAM_SIZE}`);
      }
      if (buf.length - offset < CARRIER_RECORD_HEADER_SIZE + len) break;
      records.push(new Uint8Array(buf.subarray(offset + CARRIER_RECORD_HEADER_SIZE, offset + CARRIER_RECORD_HEADER_SIZE + len)));
      offset += CARRIER_RECORD_HEADER_SIZE + len;
    }
    // Copy the remainder: `chunk` may be reused by the caller's reader.
    this.pending = new Uint8Array(buf.subarray(offset));
    return records;
  }
}

// The 31 allowed broadcast-ID symbols (no 0/O, 1/I/L) — mirrors
// gawk-server/internal/broadcastid.
export const BROADCAST_ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function parseBroadcastAnnounce(dgram: Uint8Array): string {
  if (dgram.length < 3) {
    throw new WireError(`message too short: ${dgram.length} bytes, need at least 3 for broadcast announce`);
  }
  if (dgram[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${dgram[0].toString(16)}`);
  }
  if (dgram[1] !== TYPE_BROADCAST_ANNOUNCE) {
    throw new WireError(`unexpected message type 0x${dgram[1].toString(16)}, want broadcast announce`);
  }
  const idLen = dgram[2];
  if (3 + idLen !== dgram.length) {
    throw new WireError(`expected ${3 + idLen} bytes for ID length ${idLen}, got ${dgram.length}`);
  }
  const id = new TextDecoder().decode(dgram.subarray(3));
  for (let i = 0; i < id.length; i++) {
    if (BROADCAST_ID_ALPHABET.indexOf(id[i]) === -1) {
      throw new WireError(`invalid character "${id[i]}" in broadcast ID`);
    }
  }
  return id;
}

// RelayIdentity: version, type 0x11, strict-zero flags,
// uint8 versionLen (1–32) + printable-ASCII release version, uint8 nameLen
// (0–64) + valid-UTF-8 operator name, then the appended uint8 notices
// (docs/71 §9.3) when present, then IGNORED trailing extension bytes — the one
// message family whose parser deliberately tolerates a longer buffer
// (appended fields are the extension mechanism, flags are not).
// The encoder exists for tests and golden vectors; browsers only ever parse.

export const RELAY_IDENTITY_MAX_VERSION_LEN = 32;
export const RELAY_IDENTITY_MAX_NAME_LEN = 64;
// Notices bit 0: this relay automatically screens streams for explicit
// content (R40, docs/71 D13). The other bits are reserved and ignored —
// notices is an appended field, so an unknown bit from a newer relay must
// still parse.
export const RELAY_NOTICE_SCREENING = 0x01;
// Notices bit 1: this relay takes reports (R100, docs/103 D2, -reports).
// Report is offered only where it is set (D19).
export const RELAY_NOTICE_REPORTS = 0x02;
// The appended terms URL's bound (docs/103 D1).
export const MAX_TERMS_URL_LEN = 200;

/**
 * Whether u is a terms URL the wire carries (docs/103 D21): "https://", then
 * a host that does not start with '/', '?' or '#', all printable ASCII
 * without spaces, at most MAX_TERMS_URL_LEN bytes. Byte-wise, as in Go and
 * Rust, so the three copies agree.
 */
export function validTermsUrl(u: string): boolean {
  const scheme = 'https://';
  if (u.length <= scheme.length || u.length > MAX_TERMS_URL_LEN || !u.startsWith(scheme)) return false;
  const first = u[scheme.length];
  if (first === '/' || first === '?' || first === '#') return false;
  for (let i = 0; i < u.length; i++) {
    const c = u.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

export interface RelayIdentityMessage {
  serverVersion: string;
  // Attacker-influenced trust UI: render sanitized, never in place of the
  // host.
  name: string;
  // The appended notices byte; 0 when the relay sent none. The encoder
  // writes it when non-zero or when termsUrl follows it, so an identity
  // with neither stays byte-identical to the pre-R40 vectors.
  notices?: number;
  // The operator's terms (R100, docs/103 D2), "" or absent for none. A
  // malformed one is dropped by the parser, keeping the rest (D21).
  // Attacker-influenced like name.
  termsUrl?: string;
}

export function encodeRelayIdentity(msg: RelayIdentityMessage): Uint8Array<ArrayBuffer> {
  const version = new TextEncoder().encode(msg.serverVersion);
  const name = new TextEncoder().encode(msg.name);
  if (version.length === 0 || version.length > RELAY_IDENTITY_MAX_VERSION_LEN) {
    throw new WireError(`relay identity version must be 1-${RELAY_IDENTITY_MAX_VERSION_LEN} bytes`);
  }
  if (name.length > RELAY_IDENTITY_MAX_NAME_LEN) {
    throw new WireError(`relay identity name exceeds ${RELAY_IDENTITY_MAX_NAME_LEN} bytes`);
  }
  const notices = msg.notices ?? 0;
  if (!Number.isInteger(notices) || notices < 0 || notices > 0xff) {
    throw new WireError(`relay identity notices ${notices} is not a byte`);
  }
  const terms = msg.termsUrl ?? '';
  if (terms !== '' && !validTermsUrl(terms)) {
    throw new WireError('relay identity terms URL is not a valid https URL');
  }
  const withNotices = notices !== 0 || terms !== '';
  const tail = (withNotices ? 1 : 0) + (terms !== '' ? 1 + terms.length : 0);
  const out = new Uint8Array(4 + version.length + 1 + name.length + tail);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_RELAY_IDENTITY;
  out[2] = 0;
  out[3] = version.length;
  out.set(version, 4);
  out[4 + version.length] = name.length;
  out.set(name, 4 + version.length + 1);
  let off = 4 + version.length + 1 + name.length;
  if (withNotices) out[off++] = notices;
  if (terms !== '') {
    out[off++] = terms.length;
    for (let i = 0; i < terms.length; i++) out[off++] = terms.charCodeAt(i);
  }
  return out;
}

/** Whether a parsed identity says the relay takes reports (docs/103 D19). */
export function relayTakesReports(identity: RelayIdentityMessage | null | undefined): boolean {
  return ((identity?.notices ?? 0) & RELAY_NOTICE_REPORTS) !== 0;
}

/** Whether a parsed identity carries the screening notice (docs/71 D13). */
export function relayScreens(identity: RelayIdentityMessage | null | undefined): boolean {
  return ((identity?.notices ?? 0) & RELAY_NOTICE_SCREENING) !== 0;
}

export function parseRelayIdentity(msg: Uint8Array): RelayIdentityMessage {
  if (msg.length < 5) {
    throw new WireError(`relay identity needs at least 5 bytes, got ${msg.length}`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== TYPE_RELAY_IDENTITY) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want relay identity`);
  }
  if (msg[2] !== 0) {
    throw new WireError(`relay identity sets reserved flag bits (0x${msg[2].toString(16)})`);
  }
  const versionLen = msg[3];
  if (versionLen === 0 || versionLen > RELAY_IDENTITY_MAX_VERSION_LEN) {
    throw new WireError(`relay identity versionLen ${versionLen} out of range`);
  }
  if (4 + versionLen + 1 > msg.length) {
    throw new WireError('relay identity versionLen overruns the message');
  }
  const versionBytes = msg.subarray(4, 4 + versionLen);
  for (const b of versionBytes) {
    if (b < 0x20 || b > 0x7e) throw new WireError('relay identity version is not printable ASCII');
  }
  const nameLen = msg[4 + versionLen];
  if (nameLen > RELAY_IDENTITY_MAX_NAME_LEN) {
    throw new WireError(`relay identity nameLen ${nameLen} out of range`);
  }
  const nameStart = 4 + versionLen + 1;
  if (nameStart + nameLen > msg.length) {
    throw new WireError('relay identity nameLen overruns the message');
  }
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(msg.subarray(nameStart, nameStart + nameLen));
  } catch {
    throw new WireError('relay identity name is not valid UTF-8');
  }
  // The first byte past the name is the notices byte (docs/71 §9.3), absent
  // = 0; then R100's terms URL (docs/103 D2), dropped when malformed; every
  // byte after that is the reserved extension space — ignored.
  let off = nameStart + nameLen;
  const notices = off < msg.length ? msg[off++] : 0;
  let termsUrl = '';
  if (off < msg.length) {
    const n = msg[off];
    if (off + 1 + n <= msg.length) {
      let u = '';
      for (const b of msg.subarray(off + 1, off + 1 + n)) u += String.fromCharCode(b);
      if (validTermsUrl(u)) termsUrl = u;
    }
  }
  const id: RelayIdentityMessage = { serverVersion: new TextDecoder().decode(versionBytes), name, notices };
  if (termsUrl !== '') id.termsUrl = termsUrl;
  return id;
}

// TelemetryEndpoint: version, type 0x12, strict-zero flags, uint16 urlLen
// (1–512, big-endian) + an absolute https URL, then ignored trailing extension
// bytes. A message failing any rule here degrades caller-side to "no
// advertised URL" — never to a failed session.

export const TELEMETRY_ENDPOINT_MAX_URL_LEN = 512;

export function encodeTelemetryEndpoint(url: string): Uint8Array<ArrayBuffer> {
  validateTelemetryEndpointUrl(url);
  const bytes = new TextEncoder().encode(url);
  const out = new Uint8Array(5 + bytes.length);
  const view = new DataView(out.buffer);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_TELEMETRY_ENDPOINT;
  out[2] = 0;
  view.setUint16(3, bytes.length);
  out.set(bytes, 5);
  return out;
}

export function parseTelemetryEndpoint(msg: Uint8Array): string {
  if (msg.length < 6) {
    throw new WireError(`telemetry endpoint needs at least 6 bytes, got ${msg.length}`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== TYPE_TELEMETRY_ENDPOINT) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want telemetry endpoint`);
  }
  if (msg[2] !== 0) {
    throw new WireError(`telemetry endpoint sets reserved flag bits (0x${msg[2].toString(16)})`);
  }
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength);
  const urlLen = view.getUint16(3);
  if (urlLen === 0 || urlLen > TELEMETRY_ENDPOINT_MAX_URL_LEN) {
    throw new WireError(`telemetry endpoint urlLen ${urlLen} out of range`);
  }
  if (5 + urlLen > msg.length) {
    throw new WireError('telemetry endpoint urlLen overruns the message');
  }
  const url = new TextDecoder().decode(msg.subarray(5, 5 + urlLen));
  validateTelemetryEndpointUrl(url);
  // Bytes past the URL are the reserved extension space — ignored.
  return url;
}

function validateTelemetryEndpointUrl(url: string): void {
  if (url.length === 0 || url.length > TELEMETRY_ENDPOINT_MAX_URL_LEN) {
    throw new WireError(`telemetry endpoint URL must be 1-${TELEMETRY_ENDPOINT_MAX_URL_LEN} bytes`);
  }
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || c > 0x7e) throw new WireError('telemetry endpoint URL contains a non-URL byte');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WireError('telemetry endpoint URL does not parse');
  }
  if (parsed.protocol !== 'https:' || parsed.host === '') {
    throw new WireError('telemetry endpoint URL is not absolute https');
  }
}

// --- Room control protocol --------------------------------------------------
// Mirrors gawk-server/wire/room.go byte for byte; the layout comment there is
// the spec. Four message types ride ONE bidirectional stream per room control
// session as records of uint16 length (BE) ‖ Version ‖ Type ‖ payload — the
// reliable-carrier record shape applied to a bidi stream. Media never rides
// it: a participant's per-broadcast /subscribe sessions are untouched.
//
// Parsers are strict in the house style (exact length, reserved bits zero)
// EXCEPT for two deliberate forward-compatibility seams: an unknown
// RoomEvent / RoomCommand kind throws RoomUnknownKindError (with the header
// fields filled in) so a reader can skip the record — chat 0x40–0x4F, voice
// 0x50–0x5F and cameras 0x60–0x6F are the reserved sub-ranges — and the
// capability bitmaps are the advertise/request mechanism for those later
// features.
//
// Layouts, after the common Version ‖ Type prefix:
//
//   0x13 RoomHello (client → relay, once, first record on the stream):
//     byte 2   uint8 protocol      ROOM_PROTOCOL_VERSION
//     byte 3   uint8 clientKind    ROOM_CLIENT_*
//     byte 4   uint8 wantCaps      ROOM_CAP_* bitmap; bits 4-7 reserved (0)
//     byte 5   uint8 nickLen       0..MAX_ROOM_NICKNAME_LEN
//     bytes 6+ nickname            valid UTF-8
//
//   0x14 RoomState (relay → client, full snapshot; replace, never merge):
//     byte 2   uint8 flags         ROOM_STATE_FLAG_* bitmap; bits 3-7 reserved
//     byte 3   uint8 caps          ROOM_CAP_* bitmap advertised by the room
//     4-7      uint32 seq          event sequence this snapshot is current at
//     8-9      uint16 yourId       the receiving participant's ID
//     10       uint8 codeLen       1..MAX_ROOM_CODE_LEN, then the display code
//     ...      uint8 nameLen       0..MAX_ROOM_DISPLAY_NAME_LEN, then the name
//     ...      uint8 tokenLen      0 or ROOM_CREATOR_TOKEN_SIZE, then the
//                                  creator token — non-empty ONLY in the first
//                                  snapshot after /room/new
//     ...      uint8 keyLen        0 or ROOM_KEY_SIZE, then the room's HMAC'd
//                                  key — the /statusz + telemetry handle for
//                                  the room, never the code
//     ...      uint8 attachCount   then that many Attachment records
//     ...      uint16 partCount    then that many Participant records
//
//     Attachment record:
//       uint8 idLen + broadcast ID, uint8 labelLen + label,
//       uint8 flags (ROOM_ATTACHMENT_FLAG_*), uint32 viewerCount
//     Participant record:
//       uint16 id, uint8 kind (ROOM_CLIENT_*), uint8 flags
//       (ROOM_PARTICIPANT_FLAG_*), uint8 nickLen + nickname,
//       uint8 identityLen + identity (reserved, empty in v1)
//
//   0x15 RoomEvent (relay → client, one delta):
//     2-5      uint32 seq          monotonic within the home pod's generation
//     6        uint8 kind          ROOM_EVENT_* kind
//     7+       payload by kind:
//       ParticipantJoined / ParticipantUpdated: Participant record
//       ParticipantLeft:                        uint16 id
//       AttachmentAdded / AttachmentUpdated:    Attachment record
//       AttachmentRemoved: uint8 idLen + broadcast ID, uint8 reason
//       RoomEnding:        uint8 reason (ROOM_END_REASON_*)
//       CommandRejected:   uint8 command kind, uint8 reason
//                          (ROOM_REJECT_*), uint8 msgLen + message
//       VoiceTicket (R79): uint16 urlLen + bridge URL (absolute https),
//                          uint16 ticketLen + ticket (opaque here)
//       VoiceRosterUpdated (R79): uint8 flags (ROOM_VOICE_ROSTER_FLAG_*),
//                          uint16 count, then that many VoiceRosterEntry records
//       VoicePrivacy (R91): uint8 flags (ROOM_VOICE_PRIVACY_FLAG_*); bits
//                          1-7 reserved (0)
//       VoiceListening (R91): uint16 count (0..MAX_VOICE_ROSTER_ENTRIES),
//                          then that many uint16 participantIds, none 0,
//                          strictly ascending
//       CameraTicket (R89): uint8 nonceLen (CAMERA_NONCE_SIZE) + nonce,
//                          uint16 ticketLen + publish ticket (opaque here)
//       CameraRosterUpdated (R89): uint8 cameraCount, then that many
//                          RoomCamera records, uint8 ownerCount, then that
//                          many RoomStreamOwner records
//       CameraViewTicket (R89): uint32 ttlMillis (how long the ticket stays
//                          valid, counted from when the relay sent it; never
//                          0), uint16 ticketLen + view ticket (opaque here)
//
//     VoiceRosterEntry record:
//       uint32 session (Mumble session ID), uint8 kind (ROOM_VOICE_KIND_*),
//       uint16 participantId (0 for a native Mumble user), uint8 flags
//       (ROOM_VOICE_USER_*), uint8 nameLen + Mumble name
//
//     The four voice events are OUT OF SEQUENCE, like CommandRejected: they
//     carry the room's CURRENT seq without advancing it, because the relay
//     sends them only to participants that asked for ROOM_CAP_VOICE (a
//     VoiceTicket only to the one that asked for it). Older clients skip them
//     as unknown kinds.
//
//     RoomCamera record (R89, docs/93 §5.1):
//       uint16 participantId (whose camera), uint8 idLen + broadcast ID,
//       uint8 flags (ROOM_CAMERA_FLAG_*)
//     RoomStreamOwner record (R89, docs/93 D4):
//       uint8 idLen + broadcast ID (an attachment's), uint16 participantId
//       (who attached it)
//
//     The three camera events are OUT OF SEQUENCE in the same way and for
//     the same reason: the roster goes only to participants that asked for
//     ROOM_CAP_CAMERA, and each ticket only to the one that asked for it.
//     Older clients skip all three as unknown kinds.
//
//     Admission (R97, docs/100 §5.4), all OUT OF SEQUENCE: the first three
//     go only to participants that asked for ROOM_CAP_ASK, Pass and Removed
//     to one participant each.
//       KnockQueue:    uint8 count (0..MAX_ROOM_KNOCKS), then that many
//                      RoomKnockEntry records, knockIds non-zero and
//                      strictly ascending
//       KnockAnswered: uint16 knockId (non-zero), uint8 outcome
//                      (ROOM_KNOCK_OUTCOME_*), uint16 by (the participant
//                      who answered; 0 for cancelled and expired)
//       AskToJoin:     uint8 flags (ROOM_ASK_FLAG_*); bits 2-7 reserved (0)
//       Pass:          uint8 passLen (ROOM_PASS_SIZE) + the pass
//       Removed:       no payload
//
//     RoomKnockEntry record:
//       uint16 knockId, uint8 flags (ROOM_KNOCK_ENTRY_FLAG_*), uint16
//       seconds waited, uint8 nickLen (1..MAX_ROOM_NICKNAME_LEN) + nickname
//
//     The desktop share (R97, docs/100 §5.11), all OUT OF SEQUENCE and to
//     one participant or companion each:
//       ShareHandoff:  uint8 ticketLen (1..MAX_SHARE_TICKET_LEN) + the share
//                      ticket (opaque here), the SHARE_CLAIM_KEY_SIZE-byte
//                      claim key
//       CompanionKey:  the COMPANION_KEY_SIZE-byte key
//       ShareEnded:    uint8 reason (ROOM_SHARE_ENDED_*)
//
//   0x16 RoomCommand (client → relay):
//     byte 2   uint8 kind          ROOM_COMMAND_* kind
//     3+       payload by kind:
//       Attach:      uint8 idLen + broadcast ID, uint8 tokenLen
//                    (RESUME_TOKEN_SIZE) + resume token, uint8 labelLen + label
//       Detach:      uint8 idLen + broadcast ID
//       SetNickname: uint8 nickLen + nickname
//       EndRoom, Resync: no payload
//       PresentSecret: uint8 secretLen (1..MAX_ROOM_SECRET_LEN) + the static
//                    room's attach secret, UTF-8
//       VoiceJoin (R79): no payload
//       CameraStart, CameraStop, CameraWatch (R89): no payload
//       CameraAttach (R89): uint8 idLen + broadcast ID, uint8 tokenLen
//                    (RESUME_TOKEN_SIZE) + resume token, uint8 nonceLen
//                    (CAMERA_NONCE_SIZE) + the publish ticket's nonce
//       Admit (R97):        uint16 knockId (0: everyone waiting)
//       Decline (R97):      uint16 knockId (non-zero)
//       SetAskToJoin (R97): uint8 flags (ROOM_ASK_FLAG_ON only; bits 1-7 0)
//       Remove (R97):       uint16 participantId (non-zero)
//       ShareHandoff (R97): no payload
//       ClaimShare (R97):   the SHARE_CLAIM_KEY_SIZE-byte claim key
//
// Parsers never copy: a returned creatorToken / resumeToken is a subarray
// view of the input record.

// The room control protocol version a RoomHello carries. Independent of the
// datagram WIRE_VERSION byte so the control protocol can evolve (chat, voice)
// without touching the media wire.
export const ROOM_PROTOCOL_VERSION = 1;
// The uint16 length prefix in front of every record on a room control stream.
export const ROOM_RECORD_HEADER_SIZE = 2;
// Bounds one record's framed bytes (Version ‖ Type ‖ payload — what the length
// prefix counts): a reader must never allocate more than this from an
// untrusted length. A RoomState for a full room is under 4 KiB.
export const MAX_ROOM_RECORD_SIZE = 16384;
// Participant nickname bound, in UTF-8 bytes.
export const MAX_ROOM_NICKNAME_LEN = 32;
// Room display code bound: a static slug is 3–32 characters; a dynamic code is
// a broadcast-ID-length code.
export const MAX_ROOM_CODE_LEN = 32;
// A static room's optional display name bound.
export const MAX_ROOM_DISPLAY_NAME_LEN = 64;
// A broadcaster-chosen attachment label bound.
export const MAX_ROOM_LABEL_LEN = 32;
// The reserved participant identity field bound (a key fingerprint later;
// empty in v1).
export const MAX_ROOM_IDENTITY_LEN = 64;
// A CommandRejected message bound.
export const MAX_ROOM_REJECT_MESSAGE_LEN = 128;
// Bounds the attach secret in a PresentSecret command. A longer one still
// works on a join.
export const MAX_ROOM_SECRET_LEN = 255;
// Byte length of a dynamic room's creator token: the same truncated-HMAC
// construction as the resume token, own domain-separation prefix.
export const ROOM_CREATOR_TOKEN_SIZE = 16;
// The room's HMAC'd key as carried in RoomState: the same 6-byte digest
// TelemetryHello carries for a broadcast, so telemetry keys both the same way.
export const ROOM_KEY_SIZE = 6;
// Byte length of a broadcast resume token as it appears inside a RoomCommand
// Attach — the attach proof. 128 bits of HMAC-SHA256.
export const RESUME_TOKEN_SIZE = 16;
// R89 (docs/93 D7): the byte length of a camera publish ticket's nonce, as a
// CameraTicket event carries it beside the ticket and a CameraAttach command
// returns it — what ties the broadcast to the CameraStart that allowed it.
export const CAMERA_NONCE_SIZE = 16;
// Bounds the opaque ticket in a CameraTicket and a CameraViewTicket event, as
// MAX_VOICE_TICKET_LEN bounds a voice ticket.
export const MAX_CAMERA_TICKET_LEN = 512;
// Bounds the cameras in one CameraRosterUpdated event: what its uint8 count
// can say.
export const MAX_ROOM_CAMERAS = 255;
// Bounds the stream owners in one CameraRosterUpdated event: the uint8
// attachment count of RoomState.
export const MAX_ROOM_STREAM_OWNERS = 255;
// R97 (docs/100 D4): the byte length of an Ask to join pass — a uint32 pass
// ID and a 12-byte truncated HMAC.
export const ROOM_PASS_SIZE = 16;
// Bounds the entries in one KnockQueue event, and so -room-max-knocks.
export const MAX_ROOM_KNOCKS = 32;
// Bounds a desktop share ticket (docs/100 D19): what a uint8 length can say.
export const MAX_SHARE_TICKET_LEN = 255;
// The byte length of the claim key a ShareHandoff event carries and a
// ClaimShare command returns (docs/100 D23).
export const SHARE_CLAIM_KEY_SIZE = 16;
// The byte length of a companion's reconnect key (docs/100 D20).
export const COMPANION_KEY_SIZE = 16;

// Client kinds (RoomHello clientKind, Participant kind).
export const ROOM_CLIENT_WEB_VIEWER = 0;
export const ROOM_CLIENT_WEB_BROADCASTER = 1;
export const ROOM_CLIENT_NATIVE = 2;
const ROOM_CLIENT_KIND_MAX = ROOM_CLIENT_NATIVE;

// Capability bits (RoomHello wantCaps, RoomState caps), docs/44 §4.11's
// integration hooks. Chat is still reserved. Voice is R79 (docs/80): a room
// advertises ROOM_CAP_VOICE while it is voice-live on a relay with a bridge
// configured, and a client that sets it in wantCaps receives the voice events
// (VoiceRosterUpdated) and may send VoiceJoin.
//
// Cameras are R89 (docs/93 D3). Unlike voice's bit, ROOM_CAP_CAMERA was NOT
// reserved in the mask before it shipped: every parser released before R89
// (Go, TS, Rust and so iOS) rejects 0x04 in wantCaps and in caps. Two rules
// carry the compatibility, and neither lives in this file:
//   (a) a relay sets ROOM_CAP_CAMERA in a participant's RoomState caps only
//       if the room has cameras AND that participant set it in wantCaps, so a
//       client that cannot parse the bit never receives it;
//   (b) a relay older than R89 closes the control session on a hello that
//       carries the bit, so a client retries the hello once without it.
//
// ROOM_CAP_ASK (R97, docs/100 D11) follows the camera bit's two rules: no
// parser before R97 accepts 0x08. It means "this client understands Ask to
// join": its participant receives the admission events and may answer a
// knock. Whether the room asks is the AskToJoin event, not this bit.
export const ROOM_CAP_CHAT = 0x01;
export const ROOM_CAP_VOICE = 0x02;
export const ROOM_CAP_CAMERA = 0x04;
export const ROOM_CAP_ASK = 0x08;
const ROOM_CAP_MASK = ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA | ROOM_CAP_ASK;

// RoomState flags.
// Set for a dynamic room (clear: static).
export const ROOM_STATE_FLAG_DYNAMIC = 0x01;
// Set when the receiving participant presented a valid creator token (may
// detach anyone, may end the room).
export const ROOM_STATE_FLAG_CREATOR = 0x02;
// Set when the receiving participant is allowed to attach (a dynamic room, or
// a static room whose attach secret was presented or is unset).
export const ROOM_STATE_FLAG_ATTACH_OK = 0x04;
const ROOM_STATE_FLAG_MASK = ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK;

// Attachment flags. Live is set while the broadcast's publisher session is
// up; clear means "broadcaster away" (within the broadcast grace).
export const ROOM_ATTACHMENT_FLAG_LIVE = 0x01;
const ROOM_ATTACHMENT_FLAG_MASK = ROOM_ATTACHMENT_FLAG_LIVE;

// Participant flags.
// Reserved for the voice integration, carried from day one so the roster's
// speaking indicator does not need a wire change later.
export const ROOM_PARTICIPANT_FLAG_SPEAKING = 0x01;
// Set while the participant has at least one attached broadcast.
export const ROOM_PARTICIPANT_FLAG_STREAMING = 0x02;
const ROOM_PARTICIPANT_FLAG_MASK = ROOM_PARTICIPANT_FLAG_SPEAKING | ROOM_PARTICIPANT_FLAG_STREAMING;

// RoomEvent kinds. 0x40–0x4F (chat) is reserved, 0x50–0x5F is voice (R79
// allocates 0x50 and 0x51, R91 0x52 and 0x53), 0x60–0x6F is cameras (R89
// allocates 0x60 to 0x62), 0x70–0x7F is telemetry (R93 allocates 0x70),
// 0x80–0x8F is admission (R97 allocates 0x80 to 0x84) and 0x90–0x9F is the
// desktop share (R97 allocates 0x90 to 0x92); the parser throws
// RoomUnknownKindError for any kind it does not know.
export const ROOM_EVENT_PARTICIPANT_JOINED = 0x01;
export const ROOM_EVENT_PARTICIPANT_LEFT = 0x02;
export const ROOM_EVENT_PARTICIPANT_UPDATED = 0x03;
export const ROOM_EVENT_ATTACHMENT_ADDED = 0x10;
export const ROOM_EVENT_ATTACHMENT_REMOVED = 0x11;
export const ROOM_EVENT_ATTACHMENT_UPDATED = 0x12;
export const ROOM_EVENT_ROOM_ENDING = 0x20;
export const ROOM_EVENT_COMMAND_REJECTED = 0x30;
// R79 (docs/80 D5): answers one participant's VoiceJoin — the bridge's URL
// and the ticket that opens a voice session there. OUT OF SEQUENCE: carries
// the room's current seq without advancing it, like CommandRejected.
export const ROOM_EVENT_VOICE_TICKET = 0x50;
// R79 (docs/80 D15, §11.1 C2): the room's whole voice roster — who is in the
// Mumble channel, native and bridged. A snapshot, replace never merge. Sent
// after every RoomState and on every change, only to participants that asked
// for ROOM_CAP_VOICE. Out of sequence, like VoiceTicket.
export const ROOM_EVENT_VOICE_ROSTER_UPDATED = 0x51;
// R91 (docs/95 D13): whether the room's Mumble channel is verified private —
// locked to the bridge's users and read back by every joined voice session.
// A snapshot of one bit. Sent after every RoomState and on every change, only
// to participants that asked for ROOM_CAP_VOICE and only in rooms that asked
// the bridge for a private channel; a room that never sends it is not
// private. Out of sequence, like VoiceTicket.
export const ROOM_EVENT_VOICE_PRIVACY = 0x52;
// R91 CL11 (docs/95 OD15): the participants whose voice session is
// listen-only — in the channel and hearing it, with no microphone in that
// session. A snapshot of the whole set, replace never merge. Sent after a
// RoomState while the set is not empty (a RoomState clears what a client
// holds) and on every change, only to participants that asked for
// ROOM_CAP_VOICE. Out of sequence, like VoiceTicket. A new kind and not a
// ROOM_VOICE_USER_* bit, because every shipped parser rejects an unknown bit
// there and skips an unknown kind.
export const ROOM_EVENT_VOICE_LISTENING = 0x53;
// R89 (docs/93 D7): answers one participant's CameraStart — the ticket that
// opens CONNECT /publish?camera=<ticket>, and its nonce, which the participant
// returns in CameraAttach. Out of sequence, like VoiceTicket.
export const ROOM_EVENT_CAMERA_TICKET = 0x60;
// R89 (docs/93 D3, D4): the room's camera roster and its stream owners. A
// snapshot, replace never merge. Sent after every RoomState and on every
// change to either list, only to participants that asked for
// ROOM_CAP_CAMERA. Out of sequence.
export const ROOM_EVENT_CAMERA_ROSTER_UPDATED = 0x61;
// R89 (docs/93 D22): answers one participant's CameraWatch — the ticket that
// opens /subscribe/<id>?camera=<ticket> for the room's cameras, and how long
// it stays valid. Out of sequence.
export const ROOM_EVENT_CAMERA_VIEW_TICKET = 0x62;
// R93 (docs/97 D8, D9): one participant of a call's own telemetry identity —
// a TelemetryHello whose token's role is "participant" and whose key is the
// room key — and the fleet's advertised ingest URL ("" for none). 0x70–0x7F
// is the telemetry range. Out of sequence.
export const ROOM_EVENT_TELEMETRY_HELLO = 0x70;
// R97 (docs/100 D10): the room's whole waiting list. A snapshot, replace
// never merge. Sent after every RoomState while not empty and on every
// change, to participants that asked for ROOM_CAP_ASK. Out of sequence.
export const ROOM_EVENT_KNOCK_QUEUE = 0x80;
// R97 (docs/100 D5): one knock's outcome and who answered it. To
// participants that asked for ROOM_CAP_ASK. Out of sequence.
export const ROOM_EVENT_KNOCK_ANSWERED = 0x81;
// R97 (docs/100 D10, D26): the room's setting and whether the recipient is a
// keeper. Sent after every RoomState in a room with cameras and on a change,
// to participants that asked for ROOM_CAP_ASK. Out of sequence.
export const ROOM_EVENT_ASK_TO_JOIN = 0x82;
// R97 (docs/100 §5.5): one participant's pass for the room, for a reload.
// Out of sequence.
export const ROOM_EVENT_PASS = 0x83;
// R97 (docs/100 D13): the last record a removed participant's session
// carries before 4021. Out of sequence.
export const ROOM_EVENT_REMOVED = 0x84;
// R97 (docs/100 D18): answers one participant's ShareHandoff — the share
// ticket for the desktop app's link and the claim key the browser keeps. Out
// of sequence.
export const ROOM_EVENT_SHARE_HANDOFF = 0x90;
// R97 (docs/100 D20): a companion session's reconnect key, its first record
// after the RoomState. Out of sequence.
export const ROOM_EVENT_COMPANION_KEY = 0x91;
// R97 (docs/100 D21): tells a companion, or the owner whose browser share
// moved to the desktop app, why the share ended. Out of sequence.
export const ROOM_EVENT_SHARE_ENDED = 0x92;
// 0xA0–0xAF is moderation (R100, docs/103 D4). ReportAck answers a Report,
// out of sequence, to the reporter only.
export const ROOM_EVENT_REPORT_ACK = 0xa0;
// StreamOwners (R100, docs/103 D18): who attached each of the room's
// streams, to every participant of every room, after a RoomState (when not
// empty) and on every change. A snapshot, replace never merge; out of
// sequence. The camera roster carries the same list in rooms with cameras.
export const ROOM_EVENT_STREAM_OWNERS = 0xa1;

// RoomCommand kinds. Same reserved sub-ranges as events.
export const ROOM_COMMAND_ATTACH = 0x01;
export const ROOM_COMMAND_DETACH = 0x02;
export const ROOM_COMMAND_SET_NICKNAME = 0x03;
export const ROOM_COMMAND_END_ROOM = 0x04;
export const ROOM_COMMAND_RESYNC = 0x05;
// Presents a static room's attach secret from inside the room (docs/44 §4.8).
// The right one is answered by a RoomState with ROOM_STATE_FLAG_ATTACH_OK; else
// a CommandRejected: BadProof for a wrong secret, Limit after too many in one
// session, Unavailable when it can't be read, Unsupported from an older relay.
export const ROOM_COMMAND_PRESENT_SECRET = 0x06;
// R79 (docs/80 D5): asks for a voice ticket. Answered by a VoiceTicket event,
// or a CommandRejected: Unsupported when the room has no voice, Limit at the
// room's voice-user cap, Unavailable while its Mumble channel is unreachable.
export const ROOM_COMMAND_VOICE_JOIN = 0x50;
// R89 (docs/93 D7): asks for a camera publish ticket. Answered by a
// CameraTicket event, or a CommandRejected: Unsupported when the room has no
// cameras, Forbidden without the attach grant, Limit at the room's camera
// cap, Unavailable.
export const ROOM_COMMAND_CAMERA_START = 0x60;
// R89: puts the caller's camera broadcast on the roster — the minted
// broadcast ID, its resume token as proof, and the nonce of the publish
// ticket it was published with.
export const ROOM_COMMAND_CAMERA_ATTACH = 0x61;
// R89: removes the caller's camera from the roster.
export const ROOM_COMMAND_CAMERA_STOP = 0x62;
// R89 (docs/93 D22): asks for a view ticket. Answered by a CameraViewTicket
// event, or a CommandRejected.
export const ROOM_COMMAND_CAMERA_WATCH = 0x63;
// R97 (docs/100 D12): lets a knock in — a knock ID, or 0 for everyone
// waiting. Any participant that asked for ROOM_CAP_ASK; a knock already
// answered is Gone.
export const ROOM_COMMAND_ADMIT = 0x80;
// R97: declines one knock.
export const ROOM_COMMAND_DECLINE = 0x81;
// R97 (docs/100 D26): turns the room's setting on or off. A keeper only;
// Forbidden otherwise.
export const ROOM_COMMAND_SET_ASK_TO_JOIN = 0x82;
// R97: removes a participant from an Ask to join room. A keeper only;
// Unsupported in a room that does not ask.
export const ROOM_COMMAND_REMOVE = 0x83;
// R97 (docs/100 D18): asks for a desktop share ticket. Answered by a
// ShareHandoff event; Unsupported without cameras.
export const ROOM_COMMAND_SHARE_HANDOFF = 0x90;
// R97 (docs/100 D23): rebinds a companion to the caller after a reload, with
// the claim key its ShareHandoff carried.
export const ROOM_COMMAND_CLAIM_SHARE = 0x91;
// A participant's report about a stream, a person or a native Mumble user
// (R100, docs/103 D4). Answered by ROOM_EVENT_REPORT_ACK, or by a
// CommandRejected Unsupported on a relay without -reports.
export const ROOM_COMMAND_REPORT = 0xa0;

// Report categories (docs/103 §5.3). Any other value is malformed.
export const REPORT_CATEGORY_SEXUAL = 1;
export const REPORT_CATEGORY_VIOLENCE = 2;
export const REPORT_CATEGORY_HARASSMENT = 3;
export const REPORT_CATEGORY_SPAM = 4;
export const REPORT_CATEGORY_ILLEGAL = 5;
export const REPORT_CATEGORY_OTHER = 6;
const REPORT_CATEGORY_MAX = REPORT_CATEGORY_OTHER;

// Room report target kinds.
export const REPORT_TARGET_STREAM = 1;
export const REPORT_TARGET_PERSON = 2;
export const REPORT_TARGET_VOICE_USER = 3;

// A note's bounds: 280 characters (code points), 1 120 bytes of UTF-8.
export const MAX_REPORT_NOTE_CHARS = 280;
export const MAX_REPORT_NOTE_BYTES = 4 * MAX_REPORT_NOTE_CHARS;

export type ReportTarget =
  | { kind: typeof REPORT_TARGET_STREAM; broadcastId: string }
  | { kind: typeof REPORT_TARGET_PERSON; participantId: number } // non-zero
  | { kind: typeof REPORT_TARGET_VOICE_USER; session: number; name: string }; // name non-empty

// AskToJoin flags (ROOM_EVENT_ASK_TO_JOIN; SetAskToJoin carries the first
// only).
// The room asks.
export const ROOM_ASK_FLAG_ON = 0x01;
// The recipient may switch the setting and remove people (docs/100 D26).
// Never set in SetAskToJoin.
export const ROOM_ASK_FLAG_KEEPER = 0x02;
const ROOM_ASK_FLAG_MASK = ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER;

// RoomKnockEntry flags. AskedBefore: this knock's address was declined before
// in this room (docs/100 D9). The address itself is never sent.
export const ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE = 0x01;
const ROOM_KNOCK_ENTRY_FLAG_MASK = ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE;

// RoomKnockOutcome values (ROOM_EVENT_KNOCK_ANSWERED).
export const ROOM_KNOCK_OUTCOME_LET_IN = 1;
export const ROOM_KNOCK_OUTCOME_DECLINED = 2;
export const ROOM_KNOCK_OUTCOME_CANCELLED = 3;
export const ROOM_KNOCK_OUTCOME_EXPIRED = 4;
const ROOM_KNOCK_OUTCOME_MAX = ROOM_KNOCK_OUTCOME_EXPIRED;

// RoomShareEnded reasons (ROOM_EVENT_SHARE_ENDED, docs/100 §5.11).
export const ROOM_SHARE_ENDED_BROWSER = 1; // shared from the browser
export const ROOM_SHARE_ENDED_STOPPED = 2; // stopped from the call
export const ROOM_SHARE_ENDED_LEFT = 3; // you left the call
export const ROOM_SHARE_ENDED_REMOVED = 4;
export const ROOM_SHARE_ENDED_REPLACED = 5;
export const ROOM_SHARE_ENDED_TO_DESKTOP = 6; // moved to the desktop app (to the owner)
const ROOM_SHARE_ENDED_MAX = ROOM_SHARE_ENDED_TO_DESKTOP;

// RoomCamera flags (R89). Live is set while the camera's publisher session is
// up; clear means the camera is in its publisher grace.
export const ROOM_CAMERA_FLAG_LIVE = 0x01;
const ROOM_CAMERA_FLAG_MASK = ROOM_CAMERA_FLAG_LIVE;

// VoiceRosterUpdated flags. Available is set while the bridge watches the
// room's Mumble channel; clear means voice is unavailable right now (the
// roster is then empty).
export const ROOM_VOICE_ROSTER_FLAG_AVAILABLE = 0x01;
const ROOM_VOICE_ROSTER_FLAG_MASK = ROOM_VOICE_ROSTER_FLAG_AVAILABLE;

// VoicePrivacy flags. Private is set while the room's voice channel is
// verified private: at least one voice session is joined and every joined
// session read the channel's lock back (docs/95 D13).
export const ROOM_VOICE_PRIVACY_FLAG_PRIVATE = 0x01;
const ROOM_VOICE_PRIVACY_FLAG_MASK = ROOM_VOICE_PRIVACY_FLAG_PRIVATE;

// Voice roster entry kinds: a native Mumble user (not a participant), or a
// bridged gawk participant (participantId says which).
export const ROOM_VOICE_KIND_MUMBLE = 0;
export const ROOM_VOICE_KIND_GAWK = 1;
const ROOM_VOICE_KIND_MAX = ROOM_VOICE_KIND_GAWK;

// Voice roster entry flags.
export const ROOM_VOICE_USER_SELF_MUTE = 0x01;
export const ROOM_VOICE_USER_SELF_DEAF = 0x02;
export const ROOM_VOICE_USER_MUTE = 0x04; // server mute
export const ROOM_VOICE_USER_DEAF = 0x08; // server deafen
export const ROOM_VOICE_USER_SUPPRESSED = 0x10;
const ROOM_VOICE_USER_FLAG_MASK = 0x1f;

// RoomEndReason values (RoomEvent RoomEnding).
export const ROOM_END_REASON_EMPTY = 1;
export const ROOM_END_REASON_CREATOR = 2;
export const ROOM_END_REASON_OPERATOR = 3;

// RoomDetachReason values (RoomEvent AttachmentRemoved).
export const ROOM_DETACH_REASON_PUBLISHER = 0;
export const ROOM_DETACH_REASON_CREATOR = 1;
export const ROOM_DETACH_REASON_EXPIRED = 2;
export const ROOM_DETACH_REASON_ROOM_END = 3;
// R97 (docs/100 §5.6): the attachment's owner was removed from the room.
export const ROOM_DETACH_REASON_REMOVED = 4;

// RoomRejectReason values (RoomEvent CommandRejected). Every distinct failure
// a command can hit crosses the wire as its own reason, never a catch-all.
// -max-room-broadcasts (or the CR's override) reached.
export const ROOM_REJECT_LIMIT = 1;
// The attach resume token does not verify, or the secret presented is not the
// room's.
export const ROOM_REJECT_BAD_PROOF = 2;
// The broadcast is unknown to the fleet, or the attachment to detach does not
// exist.
export const ROOM_REJECT_NOT_FOUND = 3;
// The participant lacks the grant (attach without the attach secret,
// detach-other / end without the creator token).
export const ROOM_REJECT_FORBIDDEN = 4;
// The broadcast is attached to another room (at most one room per
// broadcast).
export const ROOM_REJECT_ALREADY_ATTACHED = 5;
// The relay does not implement the command kind (a reserved chat/voice
// command on a v1 relay).
export const ROOM_REJECT_UNSUPPORTED = 6;
// The command needs the API server and it is unreachable (fail closed).
export const ROOM_REJECT_UNAVAILABLE = 7;
// R97 (docs/100 D5): the knock was already answered, cancelled or expired, or
// the participant to remove has left.
export const ROOM_REJECT_GONE = 8;

// Thrown by parseRoomEvent / parseRoomCommand (and refused by their encoders)
// for a kind this implementation does not know — the reserved chat/voice
// ranges. Mirrors Go's ErrUnknownRoomKind: the header fields are filled in so
// a reader can skip the record without losing its place in the sequence, and a
// relay can answer ROOM_REJECT_UNSUPPORTED. `seq` is set for events only.
export class RoomUnknownKindError extends WireError {
  readonly kind: number;
  readonly seq: number | undefined;

  constructor(what: 'event' | 'command', kind: number, seq?: number) {
    super(`unknown room ${what} kind 0x${kind.toString(16).padStart(2, '0')}`);
    this.name = 'RoomUnknownKindError';
    this.kind = kind;
    this.seq = seq;
  }
}

export interface RoomHello {
  protocol: number; // ROOM_PROTOCOL_VERSION today
  clientKind: number; // ROOM_CLIENT_*
  wantCaps: number; // ROOM_CAP_* bitmap; 0 in v1 clients
  nickname: string; // may be empty (the relay then assigns one)
}

// One attached broadcast as carried in RoomState and the attachment events.
export interface RoomAttachment {
  broadcastId: string;
  label: string;
  live: boolean;
  viewerCount: number; // uint32
}

// One participant as carried in RoomState and the participant events.
export interface RoomParticipant {
  id: number; // uint16
  kind: number; // ROOM_CLIENT_*
  flags: number; // ROOM_PARTICIPANT_FLAG_* bitmap
  nickname: string;
  identity: string; // reserved; empty in v1
}

export interface RoomState {
  flags: number; // ROOM_STATE_FLAG_* bitmap
  caps: number; // ROOM_CAP_* bitmap
  seq: number; // uint32
  yourId: number; // uint16
  code: string;
  displayName: string;
  // Empty except in the first snapshot after /room/new, where it is exactly
  // ROOM_CREATOR_TOKEN_SIZE bytes. A view of the input record on parse.
  creatorToken: Uint8Array;
  // The room's HMAC'd key (ROOM_KEY_SIZE bytes) or empty — the /statusz and
  // telemetry handle for the room, never the code. A view of the input.
  key: Uint8Array;
  attachments: RoomAttachment[];
  participants: RoomParticipant[];
}

// A RoomEvent, discriminated by kind. Field names follow the Go struct; only
// the fields the layout carries for that kind are present.
export type RoomEvent =
  | {
      seq: number;
      kind: typeof ROOM_EVENT_PARTICIPANT_JOINED | typeof ROOM_EVENT_PARTICIPANT_UPDATED;
      participant: RoomParticipant;
    }
  | { seq: number; kind: typeof ROOM_EVENT_PARTICIPANT_LEFT; participant: { id: number } }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_ATTACHMENT_ADDED | typeof ROOM_EVENT_ATTACHMENT_UPDATED;
      attachment: RoomAttachment;
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_ATTACHMENT_REMOVED;
      attachment: { broadcastId: string };
      reason: number; // ROOM_DETACH_REASON_*
    }
  | { seq: number; kind: typeof ROOM_EVENT_ROOM_ENDING; reason: number } // ROOM_END_REASON_*
  | {
      seq: number;
      kind: typeof ROOM_EVENT_COMMAND_REJECTED;
      command: number; // the rejected command's ROOM_COMMAND_* kind
      reason: number; // ROOM_REJECT_*
      message: string; // human-readable detail
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_VOICE_TICKET;
      voiceUrl: string; // the bridge's absolute https URL
      voiceTicket: Uint8Array; // opaque; a view of the input record on parse
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_VOICE_ROSTER_UPDATED;
      voiceFlags: number; // ROOM_VOICE_ROSTER_FLAG_* bitmap
      voiceRoster: VoiceRosterEntry[];
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_VOICE_PRIVACY;
      voicePrivacyFlags: number; // ROOM_VOICE_PRIVACY_FLAG_* bitmap
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_VOICE_LISTENING;
      voiceListening: number[]; // participant IDs, strictly ascending
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_CAMERA_TICKET;
      cameraNonce: Uint8Array; // exactly CAMERA_NONCE_SIZE bytes; a view on parse
      cameraTicket: Uint8Array; // opaque; a view of the input record on parse
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_CAMERA_ROSTER_UPDATED;
      cameras: RoomCamera[];
      streamOwners: RoomStreamOwner[];
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_CAMERA_VIEW_TICKET;
      cameraViewTicket: Uint8Array; // opaque; a view of the input record on parse
      // How long the ticket stays valid, in milliseconds from when the relay
      // sent it. uint32, never 0.
      cameraViewTtlMillis: number;
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_TELEMETRY_HELLO;
      // broadcastKey holds the room key (ROOM_KEY_SIZE bytes, hex). The
      // token is a bearer credential: it goes to the collector, never into a
      // store or a log.
      telemetryHello: TelemetryHelloMessage;
      telemetryUrl: string; // "" when the fleet advertises none
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_KNOCK_QUEUE;
      knocks: RoomKnockEntry[]; // knockIds non-zero, strictly ascending
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_KNOCK_ANSWERED;
      knockId: number; // uint16, non-zero
      knockOutcome: number; // ROOM_KNOCK_OUTCOME_*
      knockBy: number; // uint16: who answered; 0 for cancelled and expired
    }
  | { seq: number; kind: typeof ROOM_EVENT_ASK_TO_JOIN; askFlags: number } // ROOM_ASK_FLAG_* bitmap
  | {
      seq: number;
      kind: typeof ROOM_EVENT_PASS;
      pass: Uint8Array; // exactly ROOM_PASS_SIZE bytes; a view on parse
    }
  | { seq: number; kind: typeof ROOM_EVENT_REMOVED }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_SHARE_HANDOFF;
      shareTicket: Uint8Array; // opaque, 1..MAX_SHARE_TICKET_LEN; a view on parse
      shareClaimKey: Uint8Array; // exactly SHARE_CLAIM_KEY_SIZE bytes; a view on parse
    }
  | {
      seq: number;
      kind: typeof ROOM_EVENT_COMPANION_KEY;
      companionKey: Uint8Array; // exactly COMPANION_KEY_SIZE bytes; a view on parse
    }
  | { seq: number; kind: typeof ROOM_EVENT_SHARE_ENDED; reason: number } // ROOM_SHARE_ENDED_*
  | { seq: number; kind: typeof ROOM_EVENT_REPORT_ACK; reportId: number }
  | { seq: number; kind: typeof ROOM_EVENT_STREAM_OWNERS; streamOwners: RoomStreamOwner[] };

// One person waiting to be let in (KnockQueue, docs/100 §5.4).
export interface RoomKnockEntry {
  knockId: number; // uint16, non-zero
  flags: number; // ROOM_KNOCK_ENTRY_FLAG_* bitmap
  waited: number; // uint16: whole seconds waited
  nickname: string; // 1..MAX_ROOM_NICKNAME_LEN bytes
}

// One camera on a room's camera roster (CameraRosterUpdated).
export interface RoomCamera {
  participantId: number; // uint16: whose camera
  broadcastId: string;
  live: boolean;
}

// Which participant attached one of the room's attachments (docs/93 D4).
export interface RoomStreamOwner {
  broadcastId: string; // an attachment's
  participantId: number; // uint16
}

// One person in a room's Mumble channel (VoiceRosterUpdated).
export interface VoiceRosterEntry {
  session: number; // uint32 Mumble session ID
  kind: number; // ROOM_VOICE_KIND_*
  participantId: number; // uint16; 0 for a native Mumble user
  flags: number; // ROOM_VOICE_USER_* bitmap
  name: string; // the Mumble name, "Alice [web]" for a bridged user
}

// A RoomCommand, discriminated by kind.
export type RoomCommand =
  | {
      kind: typeof ROOM_COMMAND_ATTACH;
      broadcastId: string;
      resumeToken: Uint8Array; // the attach proof, exactly RESUME_TOKEN_SIZE bytes
      label: string;
    }
  | { kind: typeof ROOM_COMMAND_DETACH; broadcastId: string }
  | { kind: typeof ROOM_COMMAND_SET_NICKNAME; nickname: string }
  | { kind: typeof ROOM_COMMAND_END_ROOM }
  | { kind: typeof ROOM_COMMAND_RESYNC }
  | { kind: typeof ROOM_COMMAND_PRESENT_SECRET; secret: string } // a credential: never logged
  | { kind: typeof ROOM_COMMAND_VOICE_JOIN }
  | { kind: typeof ROOM_COMMAND_CAMERA_START }
  | {
      kind: typeof ROOM_COMMAND_CAMERA_ATTACH;
      broadcastId: string;
      resumeToken: Uint8Array; // the attach proof, exactly RESUME_TOKEN_SIZE bytes
      cameraNonce: Uint8Array; // the publish ticket's nonce, exactly CAMERA_NONCE_SIZE bytes
    }
  | { kind: typeof ROOM_COMMAND_CAMERA_STOP }
  | { kind: typeof ROOM_COMMAND_CAMERA_WATCH }
  | { kind: typeof ROOM_COMMAND_ADMIT; knockId: number } // 0: everyone waiting
  | { kind: typeof ROOM_COMMAND_DECLINE; knockId: number } // non-zero
  | { kind: typeof ROOM_COMMAND_SET_ASK_TO_JOIN; askFlags: number } // ROOM_ASK_FLAG_ON only
  | { kind: typeof ROOM_COMMAND_REMOVE; participantId: number } // non-zero
  | { kind: typeof ROOM_COMMAND_SHARE_HANDOFF }
  | {
      kind: typeof ROOM_COMMAND_CLAIM_SHARE;
      claimKey: Uint8Array; // exactly SHARE_CLAIM_KEY_SIZE bytes; a view on parse
    }
  | {
      kind: typeof ROOM_COMMAND_REPORT;
      reportId: number; // the client's own number, echoed in the ack
      category: number; // REPORT_CATEGORY_*
      target: ReportTarget;
      note: string;
    };

// --- record framing ---------------------------------------------------------

// Frames one already-encoded room message (Version ‖ Type ‖ payload, as
// produced by the encodeRoom* functions) as a length-prefixed record for a
// room control stream.
export function encodeRoomRecord(msg: Uint8Array): Uint8Array<ArrayBuffer> {
  if (msg.length < 2 || msg.length > MAX_ROOM_RECORD_SIZE) {
    throw new WireError(`invalid room record: ${msg.length} bytes, want 2-${MAX_ROOM_RECORD_SIZE}`);
  }
  const out = new Uint8Array(ROOM_RECORD_HEADER_SIZE + msg.length);
  new DataView(out.buffer).setUint16(0, msg.length);
  out.set(msg, ROOM_RECORD_HEADER_SIZE);
  return out;
}

// Validates a room record's length prefix and returns the framed message
// length. Exists so a stream reader never allocates from an unvalidated
// length.
export function parseRoomRecordLength(hdr: Uint8Array): number {
  if (hdr.length < ROOM_RECORD_HEADER_SIZE) {
    throw new WireError(`room record header too short: ${hdr.length} bytes, need ${ROOM_RECORD_HEADER_SIZE}`);
  }
  const n = (hdr[0] << 8) | hdr[1];
  if (n < 2 || n > MAX_ROOM_RECORD_SIZE) {
    throw new WireError(`invalid room record: length ${n}, want 2-${MAX_ROOM_RECORD_SIZE}`);
  }
  return n;
}

// Incremental record framing for a room control stream — the bidi-stream
// twin of CarrierRecordParser: push() arbitrary read chunks (records span
// chunk boundaries), get back complete framed messages (Version ‖ Type ‖
// payload, ready for parseRoom*). Each returned record is a fresh copy owning
// its buffer. Throws WireError on a zero/oversize declared length: framing
// corruption, after which the stream cannot be resynchronized — abandon it.
export class RoomRecordReader {
  private pending: Uint8Array = new Uint8Array(0);

  // True while a partial record is buffered — clean EOF with hasPartial()
  // means the stream was truncated mid-record.
  hasPartial(): boolean {
    return this.pending.length > 0;
  }

  push(chunk: Uint8Array): Uint8Array<ArrayBuffer>[] {
    let buf: Uint8Array;
    if (this.pending.length === 0) {
      buf = chunk;
    } else {
      buf = new Uint8Array(this.pending.length + chunk.length);
      buf.set(this.pending, 0);
      buf.set(chunk, this.pending.length);
    }

    const records: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0;
    while (buf.length - offset >= ROOM_RECORD_HEADER_SIZE) {
      const len = parseRoomRecordLength(buf.subarray(offset, offset + ROOM_RECORD_HEADER_SIZE));
      if (buf.length - offset < ROOM_RECORD_HEADER_SIZE + len) break;
      records.push(new Uint8Array(buf.subarray(offset + ROOM_RECORD_HEADER_SIZE, offset + ROOM_RECORD_HEADER_SIZE + len)));
      offset += ROOM_RECORD_HEADER_SIZE + len;
    }
    // Copy the remainder: `chunk` may be reused by the caller's reader.
    this.pending = new Uint8Array(buf.subarray(offset));
    return records;
  }
}

// --- shared field helpers ---------------------------------------------------

export const BROADCAST_ID_LENGTH = 6;

// Mirrors gawk-server/internal/broadcastid.Normalize: ASCII-uppercases, then
// requires exactly BROADCAST_ID_LENGTH symbols from BROADCAST_ID_ALPHABET.
// Only a-z are folded (Go's ToUpper maps runes 1:1; JS toUpperCase would turn
// e.g. "ß" into "SS" and change the length).
export function normalizeBroadcastId(id: string): string {
  let out = '';
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    out += c >= 0x61 && c <= 0x7a ? String.fromCharCode(c - 0x20) : id[i];
  }
  if (out.length !== BROADCAST_ID_LENGTH) {
    throw new WireError(`invalid broadcast id ${JSON.stringify(id)}: want ${BROADCAST_ID_LENGTH} characters`);
  }
  for (let i = 0; i < out.length; i++) {
    if (BROADCAST_ID_ALPHABET.indexOf(out[i]) === -1) {
      throw new WireError(`invalid character "${out[i]}" in broadcast ID ${JSON.stringify(id)}`);
    }
  }
  return out;
}

const utf8Strict = new TextDecoder('utf-8', { fatal: true });

// Bounds-checked cursor over one record. Every overrun throws the record's
// WireError rather than reading past the end.
class RoomReader {
  private off = 2;
  private readonly buf: Uint8Array;
  private readonly what: string;

  constructor(buf: Uint8Array, what: string) {
    this.buf = buf;
    this.what = what;
  }

  private fail(detail: string): never {
    throw new WireError(`invalid ${this.what}: ${detail}`);
  }

  u8(): number {
    if (this.off + 1 > this.buf.length) this.fail(`truncated at byte ${this.off}`);
    return this.buf[this.off++];
  }

  u16(): number {
    if (this.off + 2 > this.buf.length) this.fail(`truncated at byte ${this.off}`);
    const v = (this.buf[this.off] << 8) | this.buf[this.off + 1];
    this.off += 2;
    return v;
  }

  u32(): number {
    if (this.off + 4 > this.buf.length) this.fail(`truncated at byte ${this.off}`);
    const v = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength).getUint32(this.off);
    this.off += 4;
    return v;
  }

  // A uint8-length-prefixed byte field, bounded by max. A view, not a copy.
  bytes8(field: string, max: number): Uint8Array {
    const n = this.u8();
    if (n > max) this.fail(`${field} ${n} bytes, max ${max}`);
    if (this.off + n > this.buf.length) this.fail(`${field} overruns record`);
    const v = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return v;
  }

  // A uint16-length-prefixed byte field, bounded by max. A view, not a copy.
  bytes16(field: string, max: number): Uint8Array {
    const n = this.u16();
    if (n > max) this.fail(`${field} ${n} bytes, max ${max}`);
    if (this.off + n > this.buf.length) this.fail(`${field} overruns record`);
    const v = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return v;
  }

  // A uint8-length-prefixed UTF-8 string field, bounded by max.
  str8(field: string, max: number): string {
    const b = this.bytes8(field, max);
    try {
      return utf8Strict.decode(b);
    } catch {
      return this.fail(`${field} is not valid UTF-8`);
    }
  }

  // A uint8-length-prefixed broadcast ID, normalized.
  broadcastId(): string {
    const b = this.bytes8('broadcast id', BROADCAST_ID_LENGTH);
    let raw = '';
    for (const byte of b) raw += String.fromCharCode(byte);
    try {
      return normalizeBroadcastId(raw);
    } catch {
      return this.fail(`broadcast id ${JSON.stringify(raw)}`);
    }
  }

  attachment(): RoomAttachment {
    const broadcastId = this.broadcastId();
    const label = this.str8('label', MAX_ROOM_LABEL_LEN);
    const flags = this.u8();
    if ((flags & ~ROOM_ATTACHMENT_FLAG_MASK) !== 0) {
      this.fail(`reserved attachment flag bits set (0x${flags.toString(16)})`);
    }
    const viewerCount = this.u32();
    return { broadcastId, label, live: (flags & ROOM_ATTACHMENT_FLAG_LIVE) !== 0, viewerCount };
  }

  participant(): RoomParticipant {
    const id = this.u16();
    const kind = this.u8();
    if (kind > ROOM_CLIENT_KIND_MAX) this.fail(`participant kind ${kind}`);
    const flags = this.u8();
    if ((flags & ~ROOM_PARTICIPANT_FLAG_MASK) !== 0) {
      this.fail(`reserved participant flag bits set (0x${flags.toString(16)})`);
    }
    const nickname = this.str8('nickname', MAX_ROOM_NICKNAME_LEN);
    const identity = this.str8('identity', MAX_ROOM_IDENTITY_LEN);
    return { id, kind, flags, nickname, identity };
  }

  voiceRosterEntry(): VoiceRosterEntry {
    const session = this.u32();
    const kind = this.u8();
    if (kind > ROOM_VOICE_KIND_MAX) this.fail(`voice roster kind ${kind}`);
    const participantId = this.u16();
    const flags = this.u8();
    if ((flags & ~ROOM_VOICE_USER_FLAG_MASK) !== 0) {
      this.fail(`reserved voice user flag bits set (0x${flags.toString(16)})`);
    }
    const name = this.str8('voice name', MAX_VOICE_NAME_LEN);
    return { session, kind, participantId, flags, name };
  }

  // n raw bytes. A view, not a copy.
  raw(n: number, field: string): Uint8Array {
    if (this.off + n > this.buf.length) this.fail(`${field} overruns message`);
    const v = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return v;
  }

  // Asserts the record was consumed exactly (house strictness).
  done(): void {
    if (this.off !== this.buf.length) this.fail(`${this.buf.length - this.off} trailing bytes`);
  }
}

function checkRoomPrefix(msg: Uint8Array, msgType: number, minLen: number, what: string): void {
  if (msg.length < minLen) {
    throw new WireError(`message too short: ${msg.length} bytes, need at least ${minLen} for ${what}`);
  }
  if (msg[0] !== WIRE_VERSION) {
    throw new WireError(`unsupported version 0x${msg[0].toString(16)}`);
  }
  if (msg[1] !== msgType) {
    throw new WireError(`unexpected message type 0x${msg[1].toString(16)}, want ${what}`);
  }
}

// Growable byte sink for the variable-length room encoders.
class RoomWriter {
  private readonly bytes: number[] = [];
  private readonly what: string;

  constructor(what: string) {
    this.what = what;
  }

  fail(detail: string): never {
    throw new WireError(`invalid ${this.what}: ${detail}`);
  }

  u8(...v: number[]): void {
    this.bytes.push(...v);
  }

  u16(v: number): void {
    this.bytes.push((v >>> 8) & 0xff, v & 0xff);
  }

  u32(v: number): void {
    this.bytes.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }

  raw(b: Uint8Array): void {
    for (const byte of b) this.bytes.push(byte);
  }

  str8(s: string, max: number, field: string): void {
    // TextEncoder silently replaces a lone surrogate with U+FFFD; Go refuses
    // the invalid string instead, so catch it before encoding.
    if (/\p{Surrogate}/u.test(s)) this.fail(`${field} is not valid UTF-8`);
    const b = new TextEncoder().encode(s);
    if (b.length > max) this.fail(`${field} ${b.length} bytes, max ${max}`);
    this.u8(b.length);
    this.raw(b);
  }

  broadcastId(id: string): void {
    let norm: string;
    try {
      norm = normalizeBroadcastId(id);
    } catch {
      return this.fail(`broadcast id ${JSON.stringify(id)}`);
    }
    this.u8(norm.length);
    for (let i = 0; i < norm.length; i++) this.bytes.push(norm.charCodeAt(i));
  }

  attachment(a: RoomAttachment): void {
    this.broadcastId(a.broadcastId);
    this.str8(a.label, MAX_ROOM_LABEL_LEN, 'label');
    this.u8(a.live ? ROOM_ATTACHMENT_FLAG_LIVE : 0);
    this.u32(a.viewerCount);
  }

  participant(p: RoomParticipant): void {
    if (p.kind > ROOM_CLIENT_KIND_MAX) this.fail(`participant kind ${p.kind}`);
    if ((p.flags & ~ROOM_PARTICIPANT_FLAG_MASK) !== 0) {
      this.fail(`reserved participant flag bits set (0x${p.flags.toString(16)})`);
    }
    this.u16(p.id);
    this.u8(p.kind, p.flags);
    this.str8(p.nickname, MAX_ROOM_NICKNAME_LEN, 'nickname');
    this.str8(p.identity, MAX_ROOM_IDENTITY_LEN, 'identity');
  }

  voiceRosterEntry(v: VoiceRosterEntry): void {
    if (v.kind > ROOM_VOICE_KIND_MAX) this.fail(`voice roster kind ${v.kind}`);
    if ((v.flags & ~ROOM_VOICE_USER_FLAG_MASK) !== 0) {
      this.fail(`reserved voice user flag bits set (0x${v.flags.toString(16)})`);
    }
    this.u32(v.session);
    this.u8(v.kind);
    this.u16(v.participantId);
    this.u8(v.flags);
    this.str8(v.name, MAX_VOICE_NAME_LEN, 'voice name');
  }

  // The bytes written so far.
  get length(): number {
    return this.bytes.length;
  }

  finish(): Uint8Array<ArrayBuffer> {
    return new Uint8Array(this.bytes);
  }
}

// --- RoomHello (0x13) -------------------------------------------------------

export function encodeRoomHello(h: RoomHello): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room hello');
  if (h.protocol !== ROOM_PROTOCOL_VERSION) w.fail(`protocol ${h.protocol}, want ${ROOM_PROTOCOL_VERSION}`);
  if (h.clientKind > ROOM_CLIENT_KIND_MAX) w.fail(`client kind ${h.clientKind}`);
  if ((h.wantCaps & ~ROOM_CAP_MASK) !== 0) w.fail(`reserved capability bits set (0x${h.wantCaps.toString(16)})`);
  w.u8(WIRE_VERSION, TYPE_ROOM_HELLO, h.protocol, h.clientKind, h.wantCaps);
  w.str8(h.nickname, MAX_ROOM_NICKNAME_LEN, 'nickname');
  return w.finish();
}

// Strict: exact length, known protocol version and client kind, reserved
// capability bits zero.
export function parseRoomHello(msg: Uint8Array): RoomHello {
  checkRoomPrefix(msg, TYPE_ROOM_HELLO, 6, 'room hello');
  const r = new RoomReader(msg, 'room hello');
  const protocol = r.u8();
  if (protocol !== ROOM_PROTOCOL_VERSION) {
    throw new WireError(`invalid room hello: protocol ${protocol}, want ${ROOM_PROTOCOL_VERSION}`);
  }
  const clientKind = r.u8();
  if (clientKind > ROOM_CLIENT_KIND_MAX) throw new WireError(`invalid room hello: client kind ${clientKind}`);
  const wantCaps = r.u8();
  if ((wantCaps & ~ROOM_CAP_MASK) !== 0) {
    throw new WireError(`invalid room hello: reserved capability bits set (0x${wantCaps.toString(16)})`);
  }
  const nickname = r.str8('nickname', MAX_ROOM_NICKNAME_LEN);
  r.done();
  return { protocol, clientKind, wantCaps, nickname };
}

// --- RoomState (0x14) -------------------------------------------------------

export function encodeRoomState(s: RoomState): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room state');
  if ((s.flags & ~ROOM_STATE_FLAG_MASK) !== 0) w.fail(`reserved flag bits set (0x${s.flags.toString(16)})`);
  if ((s.caps & ~ROOM_CAP_MASK) !== 0) w.fail(`reserved capability bits set (0x${s.caps.toString(16)})`);
  if (s.code.length === 0) w.fail('empty code');
  if (s.creatorToken.length !== 0 && s.creatorToken.length !== ROOM_CREATOR_TOKEN_SIZE) {
    w.fail(`creator token ${s.creatorToken.length} bytes, want 0 or ${ROOM_CREATOR_TOKEN_SIZE}`);
  }
  if (s.key.length !== 0 && s.key.length !== ROOM_KEY_SIZE) {
    w.fail(`key ${s.key.length} bytes, want 0 or ${ROOM_KEY_SIZE}`);
  }
  if (s.attachments.length > 255) w.fail(`${s.attachments.length} attachments, max 255`);
  if (s.participants.length > 65535) w.fail(`${s.participants.length} participants, max 65535`);
  w.u8(WIRE_VERSION, TYPE_ROOM_STATE, s.flags, s.caps);
  w.u32(s.seq);
  w.u16(s.yourId);
  w.str8(s.code, MAX_ROOM_CODE_LEN, 'code');
  w.str8(s.displayName, MAX_ROOM_DISPLAY_NAME_LEN, 'display name');
  w.u8(s.creatorToken.length);
  w.raw(s.creatorToken);
  w.u8(s.key.length);
  w.raw(s.key);
  w.u8(s.attachments.length);
  for (const a of s.attachments) w.attachment(a);
  w.u16(s.participants.length);
  for (const p of s.participants) w.participant(p);
  const out = w.finish();
  if (out.length > MAX_ROOM_RECORD_SIZE) w.fail(`${out.length} bytes exceeds MAX_ROOM_RECORD_SIZE`);
  return out;
}

// Strict: exact length, reserved bits zero. creatorToken and key are views
// of msg.
export function parseRoomState(msg: Uint8Array): RoomState {
  checkRoomPrefix(msg, TYPE_ROOM_STATE, 16, 'room state');
  const r = new RoomReader(msg, 'room state');
  const flags = r.u8();
  if ((flags & ~ROOM_STATE_FLAG_MASK) !== 0) {
    throw new WireError(`invalid room state: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const caps = r.u8();
  if ((caps & ~ROOM_CAP_MASK) !== 0) {
    throw new WireError(`invalid room state: reserved capability bits set (0x${caps.toString(16)})`);
  }
  const seq = r.u32();
  const yourId = r.u16();
  const code = r.str8('code', MAX_ROOM_CODE_LEN);
  if (code === '') throw new WireError('invalid room state: empty code');
  const displayName = r.str8('display name', MAX_ROOM_DISPLAY_NAME_LEN);
  const creatorToken = r.bytes8('creator token', ROOM_CREATOR_TOKEN_SIZE);
  if (creatorToken.length !== 0 && creatorToken.length !== ROOM_CREATOR_TOKEN_SIZE) {
    throw new WireError(
      `invalid room state: creator token ${creatorToken.length} bytes, want 0 or ${ROOM_CREATOR_TOKEN_SIZE}`,
    );
  }
  const key = r.bytes8('key', ROOM_KEY_SIZE);
  if (key.length !== 0 && key.length !== ROOM_KEY_SIZE) {
    throw new WireError(`invalid room state: key ${key.length} bytes, want 0 or ${ROOM_KEY_SIZE}`);
  }
  const attachments: RoomAttachment[] = [];
  const n = r.u8();
  for (let i = 0; i < n; i++) attachments.push(r.attachment());
  const participants: RoomParticipant[] = [];
  const m = r.u16();
  for (let i = 0; i < m; i++) participants.push(r.participant());
  r.done();
  return { flags, caps, seq, yourId, code, displayName, creatorToken, key, attachments, participants };
}

// --- RoomEvent (0x15) -------------------------------------------------------

// Unknown kinds are refused with RoomUnknownKindError: a relay only emits
// what it implements.
export function encodeRoomEvent(e: RoomEvent): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room event');
  // Read the header before the switch: in the default branch TS has narrowed
  // `e` to never, but a caller can still hand us an unknown kind at runtime.
  const { seq, kind } = e as { seq: number; kind: number };
  w.u8(WIRE_VERSION, TYPE_ROOM_EVENT);
  w.u32(seq);
  w.u8(kind);
  switch (e.kind) {
    case ROOM_EVENT_PARTICIPANT_JOINED:
    case ROOM_EVENT_PARTICIPANT_UPDATED:
      w.participant(e.participant);
      break;
    case ROOM_EVENT_PARTICIPANT_LEFT:
      w.u16(e.participant.id);
      break;
    case ROOM_EVENT_ATTACHMENT_ADDED:
    case ROOM_EVENT_ATTACHMENT_UPDATED:
      w.attachment(e.attachment);
      break;
    case ROOM_EVENT_ATTACHMENT_REMOVED:
      w.broadcastId(e.attachment.broadcastId);
      w.u8(e.reason);
      break;
    case ROOM_EVENT_ROOM_ENDING:
      w.u8(e.reason);
      break;
    case ROOM_EVENT_COMMAND_REJECTED:
      w.u8(e.command, e.reason);
      w.str8(e.message, MAX_ROOM_REJECT_MESSAGE_LEN, 'message');
      break;
    case ROOM_EVENT_VOICE_TICKET: {
      // Go measures the URL in bytes; so does the bound here.
      if (/\p{Surrogate}/u.test(e.voiceUrl)) w.fail('voice url is not valid UTF-8');
      const url = new TextEncoder().encode(e.voiceUrl);
      if (url.length === 0 || url.length > MAX_VOICE_URL_LEN) {
        w.fail(`voice url ${url.length} bytes, want 1-${MAX_VOICE_URL_LEN}`);
      }
      if (e.voiceTicket.length === 0 || e.voiceTicket.length > MAX_VOICE_TICKET_LEN) {
        w.fail(`voice ticket ${e.voiceTicket.length} bytes, want 1-${MAX_VOICE_TICKET_LEN}`);
      }
      w.u16(url.length);
      w.raw(url);
      w.u16(e.voiceTicket.length);
      w.raw(e.voiceTicket);
      break;
    }
    case ROOM_EVENT_VOICE_ROSTER_UPDATED:
      if ((e.voiceFlags & ~ROOM_VOICE_ROSTER_FLAG_MASK) !== 0) {
        w.fail(`reserved voice roster flag bits set (0x${e.voiceFlags.toString(16)})`);
      }
      if (e.voiceRoster.length > MAX_VOICE_ROSTER_ENTRIES) {
        w.fail(`${e.voiceRoster.length} voice roster entries, max ${MAX_VOICE_ROSTER_ENTRIES}`);
      }
      w.u8(e.voiceFlags);
      w.u16(e.voiceRoster.length);
      for (const v of e.voiceRoster) w.voiceRosterEntry(v);
      break;
    case ROOM_EVENT_VOICE_PRIVACY:
      if ((e.voicePrivacyFlags & ~ROOM_VOICE_PRIVACY_FLAG_MASK) !== 0) {
        w.fail(`reserved voice privacy flag bits set (0x${e.voicePrivacyFlags.toString(16)})`);
      }
      w.u8(e.voicePrivacyFlags);
      break;
    case ROOM_EVENT_VOICE_LISTENING:
      if (e.voiceListening.length > MAX_VOICE_ROSTER_ENTRIES) {
        w.fail(`${e.voiceListening.length} listening participants, max ${MAX_VOICE_ROSTER_ENTRIES}`);
      }
      w.u16(e.voiceListening.length);
      e.voiceListening.forEach((id, i) => {
        if (id === 0 || (i > 0 && id <= e.voiceListening[i - 1])) {
          w.fail(`listening participant ${id} out of order or zero`);
        }
        w.u16(id);
      });
      break;
    case ROOM_EVENT_CAMERA_TICKET:
      if (e.cameraNonce.length !== CAMERA_NONCE_SIZE) {
        w.fail(`camera nonce ${e.cameraNonce.length} bytes, want ${CAMERA_NONCE_SIZE}`);
      }
      if (e.cameraTicket.length === 0 || e.cameraTicket.length > MAX_CAMERA_TICKET_LEN) {
        w.fail(`camera ticket ${e.cameraTicket.length} bytes, want 1-${MAX_CAMERA_TICKET_LEN}`);
      }
      w.u8(e.cameraNonce.length);
      w.raw(e.cameraNonce);
      w.u16(e.cameraTicket.length);
      w.raw(e.cameraTicket);
      break;
    case ROOM_EVENT_CAMERA_ROSTER_UPDATED:
      if (e.cameras.length > MAX_ROOM_CAMERAS) w.fail(`${e.cameras.length} cameras, max ${MAX_ROOM_CAMERAS}`);
      if (e.streamOwners.length > MAX_ROOM_STREAM_OWNERS) {
        w.fail(`${e.streamOwners.length} stream owners, max ${MAX_ROOM_STREAM_OWNERS}`);
      }
      w.u8(e.cameras.length);
      for (const c of e.cameras) {
        w.u16(c.participantId);
        w.broadcastId(c.broadcastId);
        w.u8(c.live ? ROOM_CAMERA_FLAG_LIVE : 0);
      }
      w.u8(e.streamOwners.length);
      for (const o of e.streamOwners) {
        w.broadcastId(o.broadcastId);
        w.u16(o.participantId);
      }
      break;
    case ROOM_EVENT_CAMERA_VIEW_TICKET:
      if (e.cameraViewTtlMillis === 0) w.fail('camera view ticket ttl 0');
      if (e.cameraViewTicket.length === 0 || e.cameraViewTicket.length > MAX_CAMERA_TICKET_LEN) {
        w.fail(`camera view ticket ${e.cameraViewTicket.length} bytes, want 1-${MAX_CAMERA_TICKET_LEN}`);
      }
      w.u32(e.cameraViewTtlMillis);
      w.u16(e.cameraViewTicket.length);
      w.raw(e.cameraViewTicket);
      break;
    case ROOM_EVENT_TELEMETRY_HELLO: {
      const h = e.telemetryHello;
      const token = hexToBytes(h.token, TELEMETRY_SESSION_TOKEN_SIZE, 'telemetry token');
      const key = hexToBytes(h.broadcastKey, ROOM_KEY_SIZE, 'telemetry room key');
      const url = new TextEncoder().encode(e.telemetryUrl);
      if (url.length > TELEMETRY_ENDPOINT_MAX_URL_LEN) {
        w.fail(`telemetry url ${url.length} bytes, want 0-${TELEMETRY_ENDPOINT_MAX_URL_LEN}`);
      }
      w.u8(h.enabled ? TELEMETRY_FLAG_ENABLED : 0);
      w.u16(h.reportIntervalMs);
      w.raw(token);
      w.raw(key);
      w.u16(url.length);
      w.raw(url);
      break;
    }
    case ROOM_EVENT_KNOCK_QUEUE:
      if (e.knocks.length > MAX_ROOM_KNOCKS) w.fail(`${e.knocks.length} knocks, max ${MAX_ROOM_KNOCKS}`);
      w.u8(e.knocks.length);
      e.knocks.forEach((k, i) => {
        if (k.knockId === 0 || (i > 0 && k.knockId <= e.knocks[i - 1].knockId)) {
          w.fail(`knock ${k.knockId} out of order or zero`);
        }
        if ((k.flags & ~ROOM_KNOCK_ENTRY_FLAG_MASK) !== 0) {
          w.fail(`reserved knock flag bits set (0x${k.flags.toString(16)})`);
        }
        if (k.nickname === '') w.fail(`knock ${k.knockId} has no name`);
        w.u16(k.knockId);
        w.u8(k.flags);
        w.u16(k.waited);
        w.str8(k.nickname, MAX_ROOM_NICKNAME_LEN, 'knock name');
      });
      break;
    case ROOM_EVENT_KNOCK_ANSWERED:
      if (e.knockId === 0) w.fail('knock id 0');
      if (e.knockOutcome === 0 || e.knockOutcome > ROOM_KNOCK_OUTCOME_MAX) w.fail(`knock outcome ${e.knockOutcome}`);
      w.u16(e.knockId);
      w.u8(e.knockOutcome);
      w.u16(e.knockBy);
      break;
    case ROOM_EVENT_ASK_TO_JOIN:
      if ((e.askFlags & ~ROOM_ASK_FLAG_MASK) !== 0) {
        w.fail(`reserved ask flag bits set (0x${e.askFlags.toString(16)})`);
      }
      w.u8(e.askFlags);
      break;
    case ROOM_EVENT_PASS:
      if (e.pass.length !== ROOM_PASS_SIZE) w.fail(`pass ${e.pass.length} bytes, want ${ROOM_PASS_SIZE}`);
      w.u8(e.pass.length);
      w.raw(e.pass);
      break;
    case ROOM_EVENT_REMOVED:
      break; // no payload
    case ROOM_EVENT_SHARE_HANDOFF:
      if (e.shareTicket.length === 0 || e.shareTicket.length > MAX_SHARE_TICKET_LEN) {
        w.fail(`share ticket ${e.shareTicket.length} bytes, want 1-${MAX_SHARE_TICKET_LEN}`);
      }
      if (e.shareClaimKey.length !== SHARE_CLAIM_KEY_SIZE) {
        w.fail(`claim key ${e.shareClaimKey.length} bytes, want ${SHARE_CLAIM_KEY_SIZE}`);
      }
      w.u8(e.shareTicket.length);
      w.raw(e.shareTicket);
      w.raw(e.shareClaimKey);
      break;
    case ROOM_EVENT_COMPANION_KEY:
      if (e.companionKey.length !== COMPANION_KEY_SIZE) {
        w.fail(`companion key ${e.companionKey.length} bytes, want ${COMPANION_KEY_SIZE}`);
      }
      w.raw(e.companionKey);
      break;
    case ROOM_EVENT_SHARE_ENDED:
      if (e.reason === 0 || e.reason > ROOM_SHARE_ENDED_MAX) w.fail(`share ended reason ${e.reason}`);
      w.u8(e.reason);
      break;
    case ROOM_EVENT_REPORT_ACK:
      w.u16(e.reportId);
      break;
    case ROOM_EVENT_STREAM_OWNERS:
      if (e.streamOwners.length > MAX_ROOM_STREAM_OWNERS) {
        w.fail(`${e.streamOwners.length} stream owners, max ${MAX_ROOM_STREAM_OWNERS}`);
      }
      w.u8(e.streamOwners.length);
      for (const o of e.streamOwners) {
        w.broadcastId(o.broadcastId);
        w.u16(o.participantId);
      }
      break;
    default:
      throw new RoomUnknownKindError('event', kind, seq);
  }
  // Go bounds every event by the record size (R79 made a roster able to
  // approach it).
  if (w.length > MAX_ROOM_RECORD_SIZE) w.fail(`${w.length} bytes exceeds MAX_ROOM_RECORD_SIZE`);
  return w.finish();
}

// An unknown kind (including the reserved chat/voice/camera ranges) throws
// RoomUnknownKindError with seq and kind filled in, so a reader can skip it
// without losing its place in the sequence.
export function parseRoomEvent(msg: Uint8Array): RoomEvent {
  checkRoomPrefix(msg, TYPE_ROOM_EVENT, 7, 'room event');
  const r = new RoomReader(msg, 'room event');
  const seq = r.u32();
  const kind = r.u8();
  let e: RoomEvent;
  switch (kind) {
    case ROOM_EVENT_PARTICIPANT_JOINED:
    case ROOM_EVENT_PARTICIPANT_UPDATED:
      e = { seq, kind, participant: r.participant() };
      break;
    case ROOM_EVENT_PARTICIPANT_LEFT:
      e = { seq, kind, participant: { id: r.u16() } };
      break;
    case ROOM_EVENT_ATTACHMENT_ADDED:
    case ROOM_EVENT_ATTACHMENT_UPDATED:
      e = { seq, kind, attachment: r.attachment() };
      break;
    case ROOM_EVENT_ATTACHMENT_REMOVED:
      e = { seq, kind, attachment: { broadcastId: r.broadcastId() }, reason: r.u8() };
      break;
    case ROOM_EVENT_ROOM_ENDING:
      e = { seq, kind, reason: r.u8() };
      break;
    case ROOM_EVENT_COMMAND_REJECTED: {
      const command = r.u8();
      const reason = r.u8();
      e = { seq, kind, command, reason, message: r.str8('message', MAX_ROOM_REJECT_MESSAGE_LEN) };
      break;
    }
    case ROOM_EVENT_VOICE_TICKET: {
      const url = r.bytes16('voice url', MAX_VOICE_URL_LEN);
      if (url.length === 0) throw new WireError('invalid room event: empty voice url');
      let voiceUrl: string;
      try {
        voiceUrl = utf8Strict.decode(url);
      } catch {
        throw new WireError('invalid room event: voice url is not valid UTF-8');
      }
      const voiceTicket = r.bytes16('voice ticket', MAX_VOICE_TICKET_LEN);
      if (voiceTicket.length === 0) throw new WireError('invalid room event: empty voice ticket');
      e = { seq, kind, voiceUrl, voiceTicket };
      break;
    }
    case ROOM_EVENT_VOICE_ROSTER_UPDATED: {
      const voiceFlags = r.u8();
      if ((voiceFlags & ~ROOM_VOICE_ROSTER_FLAG_MASK) !== 0) {
        throw new WireError(`invalid room event: reserved voice roster flag bits set (0x${voiceFlags.toString(16)})`);
      }
      const n = r.u16();
      if (n > MAX_VOICE_ROSTER_ENTRIES) {
        throw new WireError(`invalid room event: ${n} voice roster entries, max ${MAX_VOICE_ROSTER_ENTRIES}`);
      }
      const voiceRoster: VoiceRosterEntry[] = [];
      for (let i = 0; i < n; i++) voiceRoster.push(r.voiceRosterEntry());
      e = { seq, kind, voiceFlags, voiceRoster };
      break;
    }
    case ROOM_EVENT_VOICE_PRIVACY: {
      const voicePrivacyFlags = r.u8();
      if ((voicePrivacyFlags & ~ROOM_VOICE_PRIVACY_FLAG_MASK) !== 0) {
        throw new WireError(
          `invalid room event: reserved voice privacy flag bits set (0x${voicePrivacyFlags.toString(16)})`,
        );
      }
      e = { seq, kind, voicePrivacyFlags };
      break;
    }
    case ROOM_EVENT_VOICE_LISTENING: {
      const n = r.u16();
      if (n > MAX_VOICE_ROSTER_ENTRIES) {
        throw new WireError(`invalid room event: ${n} listening participants, max ${MAX_VOICE_ROSTER_ENTRIES}`);
      }
      const voiceListening: number[] = [];
      for (let i = 0; i < n; i++) {
        const id = r.u16();
        if (id === 0 || (i > 0 && id <= voiceListening[i - 1])) {
          throw new WireError(`invalid room event: listening participant ${id} out of order or zero`);
        }
        voiceListening.push(id);
      }
      e = { seq, kind, voiceListening };
      break;
    }
    case ROOM_EVENT_CAMERA_TICKET: {
      const cameraNonce = r.bytes8('camera nonce', CAMERA_NONCE_SIZE);
      if (cameraNonce.length !== CAMERA_NONCE_SIZE) {
        throw new WireError(`invalid room event: camera nonce ${cameraNonce.length} bytes, want ${CAMERA_NONCE_SIZE}`);
      }
      const cameraTicket = r.bytes16('camera ticket', MAX_CAMERA_TICKET_LEN);
      if (cameraTicket.length === 0) throw new WireError('invalid room event: empty camera ticket');
      e = { seq, kind, cameraNonce, cameraTicket };
      break;
    }
    case ROOM_EVENT_CAMERA_ROSTER_UPDATED: {
      const cameras: RoomCamera[] = [];
      const n = r.u8();
      for (let i = 0; i < n; i++) {
        const participantId = r.u16();
        const broadcastId = r.broadcastId();
        const flags = r.u8();
        if ((flags & ~ROOM_CAMERA_FLAG_MASK) !== 0) {
          throw new WireError(`invalid room event: reserved camera flag bits set (0x${flags.toString(16)})`);
        }
        cameras.push({ participantId, broadcastId, live: (flags & ROOM_CAMERA_FLAG_LIVE) !== 0 });
      }
      const streamOwners: RoomStreamOwner[] = [];
      const m = r.u8();
      for (let i = 0; i < m; i++) {
        const broadcastId = r.broadcastId();
        streamOwners.push({ broadcastId, participantId: r.u16() });
      }
      e = { seq, kind, cameras, streamOwners };
      break;
    }
    case ROOM_EVENT_CAMERA_VIEW_TICKET: {
      const cameraViewTtlMillis = r.u32();
      if (cameraViewTtlMillis === 0) throw new WireError('invalid room event: camera view ticket ttl 0');
      const cameraViewTicket = r.bytes16('camera view ticket', MAX_CAMERA_TICKET_LEN);
      if (cameraViewTicket.length === 0) throw new WireError('invalid room event: empty camera view ticket');
      e = { seq, kind, cameraViewTicket, cameraViewTtlMillis };
      break;
    }
    case ROOM_EVENT_TELEMETRY_HELLO: {
      const flags = r.u8();
      if ((flags & ~TELEMETRY_FLAG_ENABLED) !== 0) {
        throw new WireError(`invalid room event: reserved telemetry flag bits set (0x${flags.toString(16)})`);
      }
      const reportIntervalMs = r.u16();
      const token = r.raw(TELEMETRY_SESSION_TOKEN_SIZE, 'telemetry token');
      const key = r.raw(ROOM_KEY_SIZE, 'telemetry room key');
      const url = r.bytes16('telemetry url', TELEMETRY_ENDPOINT_MAX_URL_LEN);
      let telemetryUrl: string;
      try {
        telemetryUrl = utf8Strict.decode(url);
      } catch {
        throw new WireError('invalid room event: telemetry url is not valid UTF-8');
      }
      e = {
        seq,
        kind,
        telemetryHello: {
          enabled: (flags & TELEMETRY_FLAG_ENABLED) !== 0,
          reportIntervalMs,
          token: bytesToHex(token),
          broadcastKey: bytesToHex(key),
        },
        telemetryUrl,
      };
      break;
    }
    case ROOM_EVENT_KNOCK_QUEUE: {
      const n = r.u8();
      if (n > MAX_ROOM_KNOCKS) throw new WireError(`invalid room event: ${n} knocks, max ${MAX_ROOM_KNOCKS}`);
      const knocks: RoomKnockEntry[] = [];
      for (let i = 0; i < n; i++) {
        const knockId = r.u16();
        if (knockId === 0 || (i > 0 && knockId <= knocks[i - 1].knockId)) {
          throw new WireError(`invalid room event: knock ${knockId} out of order or zero`);
        }
        const flags = r.u8();
        if ((flags & ~ROOM_KNOCK_ENTRY_FLAG_MASK) !== 0) {
          throw new WireError(`invalid room event: reserved knock flag bits set (0x${flags.toString(16)})`);
        }
        const waited = r.u16();
        const nickname = r.str8('knock name', MAX_ROOM_NICKNAME_LEN);
        if (nickname === '') throw new WireError(`invalid room event: knock ${knockId} has no name`);
        knocks.push({ knockId, flags, waited, nickname });
      }
      e = { seq, kind, knocks };
      break;
    }
    case ROOM_EVENT_KNOCK_ANSWERED: {
      const knockId = r.u16();
      if (knockId === 0) throw new WireError('invalid room event: knock id 0');
      const knockOutcome = r.u8();
      if (knockOutcome === 0 || knockOutcome > ROOM_KNOCK_OUTCOME_MAX) {
        throw new WireError(`invalid room event: knock outcome ${knockOutcome}`);
      }
      e = { seq, kind, knockId, knockOutcome, knockBy: r.u16() };
      break;
    }
    case ROOM_EVENT_ASK_TO_JOIN: {
      const askFlags = r.u8();
      if ((askFlags & ~ROOM_ASK_FLAG_MASK) !== 0) {
        throw new WireError(`invalid room event: reserved ask flag bits set (0x${askFlags.toString(16)})`);
      }
      e = { seq, kind, askFlags };
      break;
    }
    case ROOM_EVENT_PASS: {
      const pass = r.bytes8('pass', ROOM_PASS_SIZE);
      if (pass.length !== ROOM_PASS_SIZE) {
        throw new WireError(`invalid room event: pass ${pass.length} bytes, want ${ROOM_PASS_SIZE}`);
      }
      e = { seq, kind, pass };
      break;
    }
    case ROOM_EVENT_REMOVED:
      e = { seq, kind };
      break;
    case ROOM_EVENT_SHARE_HANDOFF: {
      const shareTicket = r.bytes8('share ticket', MAX_SHARE_TICKET_LEN);
      if (shareTicket.length === 0) throw new WireError('invalid room event: empty share ticket');
      e = { seq, kind, shareTicket, shareClaimKey: r.raw(SHARE_CLAIM_KEY_SIZE, 'claim key') };
      break;
    }
    case ROOM_EVENT_COMPANION_KEY:
      e = { seq, kind, companionKey: r.raw(COMPANION_KEY_SIZE, 'companion key') };
      break;
    case ROOM_EVENT_SHARE_ENDED: {
      const reason = r.u8();
      if (reason === 0 || reason > ROOM_SHARE_ENDED_MAX) {
        throw new WireError(`invalid room event: share ended reason ${reason}`);
      }
      e = { seq, kind, reason };
      break;
    }
    case ROOM_EVENT_REPORT_ACK:
      e = { seq, kind, reportId: r.u16() };
      break;
    case ROOM_EVENT_STREAM_OWNERS: {
      const streamOwners: RoomStreamOwner[] = [];
      const m = r.u8();
      for (let i = 0; i < m; i++) {
        const broadcastId = r.broadcastId();
        streamOwners.push({ broadcastId, participantId: r.u16() });
      }
      e = { seq, kind, streamOwners };
      break;
    }
    default:
      throw new RoomUnknownKindError('event', kind, seq);
  }
  r.done();
  return e;
}

// --- RoomCommand (0x16) -----------------------------------------------------

export function encodeRoomCommand(c: RoomCommand): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room command');
  const { kind } = c as { kind: number };
  w.u8(WIRE_VERSION, TYPE_ROOM_COMMAND, kind);
  switch (c.kind) {
    case ROOM_COMMAND_ATTACH:
      if (c.resumeToken.length !== RESUME_TOKEN_SIZE) {
        w.fail(`resume token ${c.resumeToken.length} bytes, want ${RESUME_TOKEN_SIZE}`);
      }
      w.broadcastId(c.broadcastId);
      w.u8(c.resumeToken.length);
      w.raw(c.resumeToken);
      w.str8(c.label, MAX_ROOM_LABEL_LEN, 'label');
      break;
    case ROOM_COMMAND_DETACH:
      w.broadcastId(c.broadcastId);
      break;
    case ROOM_COMMAND_SET_NICKNAME:
      w.str8(c.nickname, MAX_ROOM_NICKNAME_LEN, 'nickname');
      break;
    case ROOM_COMMAND_PRESENT_SECRET:
      if (c.secret === '') w.fail('empty secret');
      w.str8(c.secret, MAX_ROOM_SECRET_LEN, 'secret');
      break;
    case ROOM_COMMAND_CAMERA_ATTACH:
      if (c.resumeToken.length !== RESUME_TOKEN_SIZE) {
        w.fail(`resume token ${c.resumeToken.length} bytes, want ${RESUME_TOKEN_SIZE}`);
      }
      if (c.cameraNonce.length !== CAMERA_NONCE_SIZE) {
        w.fail(`camera nonce ${c.cameraNonce.length} bytes, want ${CAMERA_NONCE_SIZE}`);
      }
      w.broadcastId(c.broadcastId);
      w.u8(c.resumeToken.length);
      w.raw(c.resumeToken);
      w.u8(c.cameraNonce.length);
      w.raw(c.cameraNonce);
      break;
    case ROOM_COMMAND_ADMIT:
      w.u16(c.knockId);
      break;
    case ROOM_COMMAND_DECLINE:
      if (c.knockId === 0) w.fail('decline knock id 0');
      w.u16(c.knockId);
      break;
    case ROOM_COMMAND_SET_ASK_TO_JOIN:
      if ((c.askFlags & ~ROOM_ASK_FLAG_ON) !== 0) w.fail(`reserved ask flag bits set (0x${c.askFlags.toString(16)})`);
      w.u8(c.askFlags);
      break;
    case ROOM_COMMAND_REMOVE:
      if (c.participantId === 0) w.fail('remove participant 0');
      w.u16(c.participantId);
      break;
    case ROOM_COMMAND_CLAIM_SHARE:
      if (c.claimKey.length !== SHARE_CLAIM_KEY_SIZE) {
        w.fail(`claim key ${c.claimKey.length} bytes, want ${SHARE_CLAIM_KEY_SIZE}`);
      }
      w.raw(c.claimKey);
      break;
    case ROOM_COMMAND_REPORT: {
      const note = reportNoteBytes(c.category, c.note);
      w.u16(c.reportId);
      w.u8(c.category, c.target.kind);
      switch (c.target.kind) {
        case REPORT_TARGET_STREAM:
          w.broadcastId(c.target.broadcastId);
          break;
        case REPORT_TARGET_PERSON:
          if (c.target.participantId === 0) w.fail('report participant 0');
          w.u16(c.target.participantId);
          break;
        case REPORT_TARGET_VOICE_USER:
          if (c.target.name === '') w.fail('report voice user without a name');
          w.u32(c.target.session);
          w.str8(c.target.name, MAX_VOICE_NAME_LEN, 'voice name');
          break;
        default:
          w.fail(`report target kind ${(c.target as { kind: number }).kind}`);
      }
      w.u16(note.length);
      w.raw(note);
      break;
    }
    case ROOM_COMMAND_END_ROOM:
    case ROOM_COMMAND_RESYNC:
    case ROOM_COMMAND_VOICE_JOIN:
    case ROOM_COMMAND_CAMERA_START:
    case ROOM_COMMAND_CAMERA_STOP:
    case ROOM_COMMAND_CAMERA_WATCH:
    case ROOM_COMMAND_SHARE_HANDOFF:
      break; // no payload
    default:
      throw new RoomUnknownKindError('command', kind);
  }
  return w.finish();
}

// An unknown kind throws RoomUnknownKindError with kind filled in, so the
// relay can answer ROOM_REJECT_UNSUPPORTED. resumeToken and cameraNonce are
// views of msg.
export function parseRoomCommand(msg: Uint8Array): RoomCommand {
  checkRoomPrefix(msg, TYPE_ROOM_COMMAND, 3, 'room command');
  const r = new RoomReader(msg, 'room command');
  const kind = r.u8();
  let c: RoomCommand;
  switch (kind) {
    case ROOM_COMMAND_ATTACH: {
      const broadcastId = r.broadcastId();
      const resumeToken = r.bytes8('resume token', RESUME_TOKEN_SIZE);
      if (resumeToken.length !== RESUME_TOKEN_SIZE) {
        throw new WireError(`invalid room command: resume token ${resumeToken.length} bytes, want ${RESUME_TOKEN_SIZE}`);
      }
      c = { kind, broadcastId, resumeToken, label: r.str8('label', MAX_ROOM_LABEL_LEN) };
      break;
    }
    case ROOM_COMMAND_DETACH:
      c = { kind, broadcastId: r.broadcastId() };
      break;
    case ROOM_COMMAND_SET_NICKNAME:
      c = { kind, nickname: r.str8('nickname', MAX_ROOM_NICKNAME_LEN) };
      break;
    case ROOM_COMMAND_PRESENT_SECRET: {
      const secret = r.str8('secret', MAX_ROOM_SECRET_LEN);
      if (secret === '') throw new WireError('invalid room command: empty secret');
      c = { kind, secret };
      break;
    }
    case ROOM_COMMAND_CAMERA_ATTACH: {
      const broadcastId = r.broadcastId();
      const resumeToken = r.bytes8('resume token', RESUME_TOKEN_SIZE);
      if (resumeToken.length !== RESUME_TOKEN_SIZE) {
        throw new WireError(`invalid room command: resume token ${resumeToken.length} bytes, want ${RESUME_TOKEN_SIZE}`);
      }
      const cameraNonce = r.bytes8('camera nonce', CAMERA_NONCE_SIZE);
      if (cameraNonce.length !== CAMERA_NONCE_SIZE) {
        throw new WireError(`invalid room command: camera nonce ${cameraNonce.length} bytes, want ${CAMERA_NONCE_SIZE}`);
      }
      c = { kind, broadcastId, resumeToken, cameraNonce };
      break;
    }
    case ROOM_COMMAND_ADMIT:
      c = { kind, knockId: r.u16() };
      break;
    case ROOM_COMMAND_DECLINE: {
      const knockId = r.u16();
      if (knockId === 0) throw new WireError('invalid room command: decline knock id 0');
      c = { kind, knockId };
      break;
    }
    case ROOM_COMMAND_SET_ASK_TO_JOIN: {
      const askFlags = r.u8();
      if ((askFlags & ~ROOM_ASK_FLAG_ON) !== 0) {
        throw new WireError(`invalid room command: reserved ask flag bits set (0x${askFlags.toString(16)})`);
      }
      c = { kind, askFlags };
      break;
    }
    case ROOM_COMMAND_REMOVE: {
      const participantId = r.u16();
      if (participantId === 0) throw new WireError('invalid room command: remove participant 0');
      c = { kind, participantId };
      break;
    }
    case ROOM_COMMAND_CLAIM_SHARE:
      c = { kind, claimKey: r.raw(SHARE_CLAIM_KEY_SIZE, 'claim key') };
      break;
    case ROOM_COMMAND_REPORT: {
      const reportId = r.u16();
      const category = r.u8();
      if (category === 0 || category > REPORT_CATEGORY_MAX) {
        throw new WireError(`invalid room command: report category ${category}`);
      }
      const targetKind = r.u8();
      let target: ReportTarget;
      switch (targetKind) {
        case REPORT_TARGET_STREAM:
          target = { kind: targetKind, broadcastId: r.broadcastId() };
          break;
        case REPORT_TARGET_PERSON: {
          const participantId = r.u16();
          if (participantId === 0) throw new WireError('invalid room command: report participant 0');
          target = { kind: targetKind, participantId };
          break;
        }
        case REPORT_TARGET_VOICE_USER: {
          const session = r.u32();
          const name = r.str8('voice name', MAX_VOICE_NAME_LEN);
          if (name === '') throw new WireError('invalid room command: report voice user without a name');
          target = { kind: targetKind, session, name };
          break;
        }
        default:
          throw new WireError(`invalid room command: report target kind ${targetKind}`);
      }
      c = { kind, reportId, category, target, note: decodeReportNote(r.bytes16('report note', MAX_REPORT_NOTE_BYTES)) };
      break;
    }
    case ROOM_COMMAND_END_ROOM:
    case ROOM_COMMAND_RESYNC:
    case ROOM_COMMAND_VOICE_JOIN:
    case ROOM_COMMAND_CAMERA_START:
    case ROOM_COMMAND_CAMERA_STOP:
    case ROOM_COMMAND_CAMERA_WATCH:
    case ROOM_COMMAND_SHARE_HANDOFF:
      c = { kind };
      break;
    default:
      throw new RoomUnknownKindError('command', kind);
  }
  r.done();
  return c;
}

// --- RoomPeek (0x20) --------------------------------------------------------
// Mirrors gawk-server/wire/roompeek.go byte for byte (R91 CL9, docs/95 §5.9).
//
// What someone looking at a room without joining it is told. It is the only
// record a peek session carries (`CONNECT /room/{code}/peek`): the relay
// opens one unidirectional stream and writes length-prefixed RoomPeek
// records on it (the room control stream's framing, RoomRecordReader), one
// whole snapshot per record. The peeker sends nothing.
//
//   byte 2    uint8 flags       ROOM_PEEK_FLAG_* bitmap; bits 2-7 reserved (0)
//   byte 3    uint8 caps        ROOM_CAP_VOICE and ROOM_CAP_CAMERA only
//   bytes 4-5 uint16 count      participants in the room, all of them
//   byte 6    uint8 nameCount   0..MAX_ROOM_PEEK_NAMES and never above count
//   then nameCount × (uint8 nickLen + nickname), valid UTF-8,
//                               0..MAX_ROOM_NICKNAME_LEN bytes, in
//                               participant ID order
//
// ROOM_PEEK_FLAG_ASKS (R97, docs/100 D14) says the room asks before people
// join. A relay sets it only on a peek that asked (?ask=1), because every
// parser before R97 rejects bit 1. A room that asks never sends names, to any
// peek: nameCount is 0 and count is the true count.
//
// With ROOM_PEEK_FLAG_ENDED the room is over and the record is the last:
// caps, count and nameCount are 0. A browser reads this record, never the
// 4007 that follows it (docs/gotchas.md).
export const TYPE_ROOM_PEEK = 0x20;
export const ROOM_PEEK_FLAG_ENDED = 0x01;
export const ROOM_PEEK_FLAG_ASKS = 0x02;
const ROOM_PEEK_FLAG_MASK = ROOM_PEEK_FLAG_ENDED | ROOM_PEEK_FLAG_ASKS;
const ROOM_PEEK_CAP_MASK = ROOM_CAP_VOICE | ROOM_CAP_CAMERA;
export const MAX_ROOM_PEEK_NAMES = 24;
const ROOM_PEEK_MIN_SIZE = 7;

export interface RoomPeek {
  // The room is over; every other field is zero or empty.
  ended: boolean;
  // R97: the room asks before people join; names is then empty. Optional so
  // a pre-R97 literal still type-checks: the parser sets it only when the
  // flag is, so an absent field and false mean the same.
  asks?: boolean;
  caps: number; // ROOM_CAP_VOICE | ROOM_CAP_CAMERA as the room has them
  // How many participants the room has.
  count: number;
  // The first participants' nicknames: at most MAX_ROOM_PEEK_NAMES, never
  // more than count.
  names: string[];
}

export function encodeRoomPeek(p: RoomPeek): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room peek');
  if ((p.caps & ~ROOM_PEEK_CAP_MASK) !== 0) w.fail(`reserved capability bits set (0x${p.caps.toString(16)})`);
  if (!Number.isInteger(p.count) || p.count < 0 || p.count > 0xffff) w.fail(`count ${p.count}`);
  if (p.names.length > MAX_ROOM_PEEK_NAMES) w.fail(`${p.names.length} names, max ${MAX_ROOM_PEEK_NAMES}`);
  if (p.names.length > p.count) w.fail(`${p.names.length} names for ${p.count} participants`);
  if (p.ended && (p.caps !== 0 || p.count !== 0)) w.fail('an ended room says nothing else');
  if (p.asks === true && (p.ended || p.names.length !== 0)) {
    w.fail('a room that asks sends no names and has not ended');
  }
  const flags = (p.ended ? ROOM_PEEK_FLAG_ENDED : 0) | (p.asks === true ? ROOM_PEEK_FLAG_ASKS : 0);
  w.u8(WIRE_VERSION, TYPE_ROOM_PEEK, flags, p.caps);
  w.u16(p.count);
  w.u8(p.names.length);
  for (const n of p.names) w.str8(n, MAX_ROOM_NICKNAME_LEN, 'nickname');
  return w.finish();
}

// Strict: exact length, reserved bits zero.
export function parseRoomPeek(msg: Uint8Array): RoomPeek {
  checkRoomPrefix(msg, TYPE_ROOM_PEEK, ROOM_PEEK_MIN_SIZE, 'room peek');
  const r = new RoomReader(msg, 'room peek');
  const flags = r.u8();
  if ((flags & ~ROOM_PEEK_FLAG_MASK) !== 0) {
    throw new WireError(`invalid room peek: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const ended = (flags & ROOM_PEEK_FLAG_ENDED) !== 0;
  const caps = r.u8();
  if ((caps & ~ROOM_PEEK_CAP_MASK) !== 0) {
    throw new WireError(`invalid room peek: reserved capability bits set (0x${caps.toString(16)})`);
  }
  const count = r.u16();
  const n = r.u8();
  if (n > MAX_ROOM_PEEK_NAMES) throw new WireError(`invalid room peek: ${n} names, max ${MAX_ROOM_PEEK_NAMES}`);
  if (n > count) throw new WireError(`invalid room peek: ${n} names for ${count} participants`);
  const asks = (flags & ROOM_PEEK_FLAG_ASKS) !== 0;
  if (ended && (caps !== 0 || count !== 0 || asks)) {
    throw new WireError('invalid room peek: an ended room says nothing else');
  }
  if (asks && n !== 0) throw new WireError('invalid room peek: a room that asks sends no names');
  const names: string[] = [];
  for (let i = 0; i < n; i++) names.push(r.str8('nickname', MAX_ROOM_NICKNAME_LEN));
  r.done();
  return asks ? { ended, asks, caps, count, names } : { ended, caps, count, names };
}

// --- RoomKnock (0x21) -------------------------------------------------------
// Mirrors gawk-server/wire/roomknock.go byte for byte (R97 AJ1, docs/100
// §5.3).
//
// What someone asking to join a room that asks is told. It is the ONLY record
// a knock session carries (`CONNECT /room/{code}/knock?name=…`): the relay
// opens one unidirectional stream to the knocker and writes length-prefixed
// RoomKnock records on it (the room control stream's framing,
// RoomRecordReader), one whole snapshot per record. The knocker sends
// nothing; closing the session is Cancel. A knocker is not a participant, and
// nothing that names one (IDs, the room key, tickets) has a field here.
//
//   byte 2    uint8 state   ROOM_KNOCK_* state; any other value is malformed
//   byte 3    uint8 flags   ROOM_KNOCK_FLAG_* bitmap; bits 1-7 reserved (0)
//   then, admitted only:    uint8 passLen (ROOM_PASS_SIZE) + the pass
//   then, declined only:    uint16 seconds until the address may ask again
//                           (0: not in this room again)
//
// Waiting records go out whenever the flag changes; every other state is the
// session's last record. Strict: exact length, reserved bits zero.
export const TYPE_ROOM_KNOCK = 0x21;
export const ROOM_KNOCK_WAITING = 0;
export const ROOM_KNOCK_ADMITTED = 1;
export const ROOM_KNOCK_DECLINED = 2;
export const ROOM_KNOCK_EXPIRED = 3;
export const ROOM_KNOCK_ENDED = 4;
// This address was declined too often in this room (docs/100 D9).
export const ROOM_KNOCK_REFUSED = 5;
const ROOM_KNOCK_STATE_MAX = ROOM_KNOCK_REFUSED;
// Someone in the room can answer (docs/100 D6).
export const ROOM_KNOCK_FLAG_ANSWERABLE = 0x01;
const ROOM_KNOCK_FLAG_MASK = ROOM_KNOCK_FLAG_ANSWERABLE;
const ROOM_KNOCK_MIN_SIZE = 4;
// The largest RoomKnock record: an admitted one.
export const MAX_ROOM_KNOCK_SIZE = ROOM_KNOCK_MIN_SIZE + 1 + ROOM_PASS_SIZE;

export interface RoomKnock {
  state: number; // ROOM_KNOCK_*
  // Someone in the room can answer.
  answerable: boolean;
  // An admitted knock's pass (ROOM_PASS_SIZE bytes), present only then; a
  // view of the input record on parse.
  pass?: Uint8Array;
  // A declined knock's seconds until the address may ask again (0: not in
  // this room again), present only then.
  retryAfter?: number;
}

export function encodeRoomKnock(k: RoomKnock): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('room knock');
  if (!Number.isInteger(k.state) || k.state < 0 || k.state > ROOM_KNOCK_STATE_MAX) w.fail(`state ${k.state}`);
  if ((k.state === ROOM_KNOCK_ADMITTED) !== (k.pass !== undefined)) {
    w.fail('a pass goes with an admitted knock and nothing else');
  }
  if (k.pass !== undefined && k.pass.length !== ROOM_PASS_SIZE) {
    w.fail(`pass ${k.pass.length} bytes, want ${ROOM_PASS_SIZE}`);
  }
  if (k.state !== ROOM_KNOCK_DECLINED && k.retryAfter !== undefined && k.retryAfter !== 0) {
    w.fail('a retry time goes with a declined knock only');
  }
  w.u8(WIRE_VERSION, TYPE_ROOM_KNOCK, k.state, k.answerable ? ROOM_KNOCK_FLAG_ANSWERABLE : 0);
  if (k.pass !== undefined) {
    w.u8(k.pass.length);
    w.raw(k.pass);
  }
  if (k.state === ROOM_KNOCK_DECLINED) w.u16(k.retryAfter ?? 0);
  return w.finish();
}

// Strict: exact length, reserved bits zero. pass is a view of msg.
export function parseRoomKnock(msg: Uint8Array): RoomKnock {
  checkRoomPrefix(msg, TYPE_ROOM_KNOCK, ROOM_KNOCK_MIN_SIZE, 'room knock');
  const r = new RoomReader(msg, 'room knock');
  const state = r.u8();
  if (state > ROOM_KNOCK_STATE_MAX) throw new WireError(`invalid room knock: state ${state}`);
  const flags = r.u8();
  if ((flags & ~ROOM_KNOCK_FLAG_MASK) !== 0) {
    throw new WireError(`invalid room knock: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const k: RoomKnock = { state, answerable: (flags & ROOM_KNOCK_FLAG_ANSWERABLE) !== 0 };
  if (state === ROOM_KNOCK_ADMITTED) {
    const pass = r.bytes8('pass', ROOM_PASS_SIZE);
    if (pass.length !== ROOM_PASS_SIZE) {
      throw new WireError(`invalid room knock: pass ${pass.length} bytes, want ${ROOM_PASS_SIZE}`);
    }
    k.pass = pass;
  } else if (state === ROOM_KNOCK_DECLINED) {
    k.retryAfter = r.u16();
  }
  r.done();
  return k;
}

// --- R74 PoP relays: LocalRelayInfo (0x18) and LocalRelayOffer (0x19) --------
// Mirrors gawk-server/wire/localrelay.go byte for byte; the layout comments
// there are the spec. Both are relay→client on their own server-opened uni
// stream right after the upgrade on /echo, /publish, /subscribe and /room.
// Like RelayIdentity, TRAILING BYTES ARE TOLERATED (appended fields are the
// extension mechanism) while the flags byte stays strict. LocalRelayInfo's
// state byte is tolerant: unknown bits are ignored. The URL and origin rules
// are hand checks, identical in all three wire copies, so no copy leans on its
// platform's URL parser. The encoders exist for tests and golden vectors;
// browsers only ever parse.

// LocalRelayInfo: PoP → client — display name, linked / on-wall state, home
// app origin, wall code. Allocated 2026-10-22. Mirrored from Go
// wire.TypeLocalRelayInfo.
export const TYPE_LOCAL_RELAY_INFO = 0x18;
// LocalRelayOffer: home → client — a suggestion to switch to a PoP relay on
// the client's network. Mirrored from Go wire.TypeLocalRelayOffer.
export const TYPE_LOCAL_RELAY_OFFER = 0x19;
// LocalRelayInfo state bits (byte 3).
export const LOCAL_RELAY_LINKED = 0x01;
export const LOCAL_RELAY_ON_WALL = 0x02;
export const LOCAL_RELAY_INFO_MIN_SIZE = 7;
export const MAX_LOCAL_RELAY_ORIGIN_LEN = 128;
export const MAX_LOCAL_RELAY_HANDLE_LEN = 64;
export const MAX_LOCAL_RELAY_URL_LEN = 256;
export const MAX_LOCAL_RELAY_CANDIDATES = 4;
export const MAX_LOCAL_RELAY_HASHES = 2;
const LOCAL_RELAY_HASH_SIZE = 32;
const LOCAL_RELAY_OFFER_MIN_SIZE = 3 + 1 + 1 + 1 + 4 + 1;

export interface LocalRelayInfoMessage {
  linked: boolean;
  // Shown on a publish session whose broadcast is on the party wall.
  onWall: boolean;
  // Attacker-influenced trust UI: render sanitized.
  name: string;
  // The home fleet's app origin; '' when unlinked.
  homeOrigin: string;
  // The party wall's room code; '' when there is none.
  wallCode: string;
}

export interface LocalRelayCandidate {
  url: string;
  // Raw SHA-256 certificate hashes to pin, 32 bytes each, 0–2 of them.
  hashes: Uint8Array[];
}

export interface LocalRelayOfferMessage {
  // Opaque PoP handle (the Pop CR's metadata.uid); opt-outs key on it.
  handle: string;
  name: string;
  // Seconds the offer may be acted on, ≥ 1.
  validity: number;
  // In the sender's preference order.
  candidates: LocalRelayCandidate[];
}

function urlBytesOk(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x20 || c > 0x7e) return false;
  }
  return true;
}

// A host[:port] authority: a non-empty host, either a bracketed IPv6 literal
// or a run with no ':' or brackets; a port, when present, is 1–5 digits valued
// 1–65535. Returns the host, or null. Mirrors Go splitLocalRelayAuthority.
function splitLocalRelayAuthority(auth: string): string | null {
  let host: string;
  let port = '';
  let hasPort = false;
  if (auth.startsWith('[')) {
    const end = auth.indexOf(']');
    if (end < 2) return null;
    host = auth.slice(0, end + 1);
    if (host.slice(1, end).includes('[')) return null;
    const rest = auth.slice(end + 1);
    if (rest !== '') {
      if (rest[0] !== ':') return null;
      port = rest.slice(1);
      hasPort = true;
    }
  } else {
    host = auth;
    const i = auth.indexOf(':');
    if (i >= 0) {
      host = auth.slice(0, i);
      port = auth.slice(i + 1);
      hasPort = true;
    }
    if (host === '' || host.includes('[') || host.includes(']')) return null;
  }
  if (hasPort) {
    if (port.length === 0 || port.length > 5) return null;
    let n = 0;
    for (let i = 0; i < port.length; i++) {
      const c = port.charCodeAt(i);
      if (c < 0x30 || c > 0x39) return null;
      n = n * 10 + (c - 0x30);
    }
    if (n === 0 || n > 65535) return null;
  }
  return host;
}

// The home-origin rule: '' or https://host[:port] with no userinfo, path,
// query or fragment, or http://localhost[:port] / http://127.0.0.1[:port].
function validateLocalRelayOrigin(origin: string): void {
  if (origin === '') return;
  if (origin.length > MAX_LOCAL_RELAY_ORIGIN_LEN) {
    throw new WireError(`local relay info home origin exceeds ${MAX_LOCAL_RELAY_ORIGIN_LEN} bytes`);
  }
  if (!urlBytesOk(origin)) throw new WireError('local relay info home origin has a non-URL byte');
  let auth: string;
  let loopbackOnly = false;
  if (origin.startsWith('https://')) {
    auth = origin.slice('https://'.length);
  } else if (origin.startsWith('http://')) {
    auth = origin.slice('http://'.length);
    loopbackOnly = true;
  } else {
    throw new WireError('local relay info home origin is not https or loopback http');
  }
  if (/[/?#@]/.test(auth)) throw new WireError('local relay info home origin is not a bare origin');
  const host = splitLocalRelayAuthority(auth);
  if (host === null) throw new WireError('local relay info home origin has a bad host or port');
  if (loopbackOnly && host !== 'localhost' && host !== '127.0.0.1') {
    throw new WireError('local relay info home origin: http is allowed only for localhost and 127.0.0.1');
  }
}

// The candidate-URL rule: printable ASCII, "https://", a non-empty
// host[:port] authority with no userinfo, an optional path, no query or
// fragment.
function validateLocalRelayUrl(url: string): void {
  if (url.length === 0 || url.length > MAX_LOCAL_RELAY_URL_LEN) {
    throw new WireError(`local relay offer URL must be 1-${MAX_LOCAL_RELAY_URL_LEN} bytes`);
  }
  if (!urlBytesOk(url)) throw new WireError('local relay offer URL has a non-URL byte');
  if (!url.startsWith('https://')) throw new WireError('local relay offer URL is not absolute https');
  if (url.includes('?') || url.includes('#')) {
    throw new WireError('local relay offer URL carries a query or a fragment');
  }
  let auth = url.slice('https://'.length);
  const slash = auth.indexOf('/');
  if (slash >= 0) auth = auth.slice(0, slash);
  if (auth.includes('@')) throw new WireError('local relay offer URL carries userinfo');
  if (splitLocalRelayAuthority(auth) === null) throw new WireError('local relay offer URL has a bad host or port');
}

function validateLocalRelayHandle(handle: string): void {
  if (handle.length === 0 || handle.length > MAX_LOCAL_RELAY_HANDLE_LEN) {
    throw new WireError(`local relay offer handle must be 1-${MAX_LOCAL_RELAY_HANDLE_LEN} bytes`);
  }
  for (let i = 0; i < handle.length; i++) {
    const c = handle.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) throw new WireError('local relay offer handle is not printable ASCII');
  }
}

function asciiOf(b: Uint8Array): string {
  let s = '';
  for (const byte of b) s += String.fromCharCode(byte);
  return s;
}

export function encodeLocalRelayInfo(msg: LocalRelayInfoMessage): Uint8Array<ArrayBuffer> {
  validateLocalRelayOrigin(msg.homeOrigin);
  const w = new RoomWriter('local relay info');
  w.u8(WIRE_VERSION, TYPE_LOCAL_RELAY_INFO, 0);
  w.u8((msg.linked ? LOCAL_RELAY_LINKED : 0) | (msg.onWall ? LOCAL_RELAY_ON_WALL : 0));
  w.str8(msg.name, RELAY_IDENTITY_MAX_NAME_LEN, 'name');
  w.str8(msg.homeOrigin, MAX_LOCAL_RELAY_ORIGIN_LEN, 'home origin');
  w.str8(msg.wallCode, MAX_ROOM_CODE_LEN, 'wall code');
  return w.finish();
}

export function parseLocalRelayInfo(msg: Uint8Array): LocalRelayInfoMessage {
  checkRoomPrefix(msg, TYPE_LOCAL_RELAY_INFO, LOCAL_RELAY_INFO_MIN_SIZE, 'local relay info');
  const r = new RoomReader(msg, 'local relay info');
  const flags = r.u8();
  if (flags !== 0) throw new WireError(`local relay info sets reserved flag bits (0x${flags.toString(16)})`);
  const state = r.u8();
  const name = r.str8('name', RELAY_IDENTITY_MAX_NAME_LEN);
  const homeOrigin = r.str8('home origin', MAX_LOCAL_RELAY_ORIGIN_LEN);
  const wallCode = r.str8('wall code', MAX_ROOM_CODE_LEN);
  // No r.done(): bytes past the wall code are the extension space.
  validateLocalRelayOrigin(homeOrigin);
  return {
    linked: (state & LOCAL_RELAY_LINKED) !== 0,
    onWall: (state & LOCAL_RELAY_ON_WALL) !== 0,
    name,
    homeOrigin,
    wallCode,
  };
}

export function encodeLocalRelayOffer(msg: LocalRelayOfferMessage): Uint8Array<ArrayBuffer> {
  validateLocalRelayHandle(msg.handle);
  if (!Number.isInteger(msg.validity) || msg.validity < 1 || msg.validity > 0xffffffff) {
    throw new WireError(`local relay offer validity ${msg.validity} out of range`);
  }
  const n = msg.candidates.length;
  if (n === 0 || n > MAX_LOCAL_RELAY_CANDIDATES) {
    throw new WireError(`local relay offer has ${n} candidates, want 1-${MAX_LOCAL_RELAY_CANDIDATES}`);
  }
  for (const c of msg.candidates) {
    validateLocalRelayUrl(c.url);
    if (c.hashes.length > MAX_LOCAL_RELAY_HASHES) {
      throw new WireError(`local relay offer candidate has ${c.hashes.length} hashes, max ${MAX_LOCAL_RELAY_HASHES}`);
    }
    for (const h of c.hashes) {
      if (h.length !== LOCAL_RELAY_HASH_SIZE) {
        throw new WireError(`local relay offer hash is ${h.length} bytes, want ${LOCAL_RELAY_HASH_SIZE}`);
      }
    }
  }
  const w = new RoomWriter('local relay offer');
  w.u8(WIRE_VERSION, TYPE_LOCAL_RELAY_OFFER, 0, msg.handle.length);
  for (let i = 0; i < msg.handle.length; i++) w.u8(msg.handle.charCodeAt(i));
  w.str8(msg.name, RELAY_IDENTITY_MAX_NAME_LEN, 'name');
  w.u32(msg.validity);
  w.u8(n);
  for (const c of msg.candidates) {
    w.u16(c.url.length);
    for (let i = 0; i < c.url.length; i++) w.u8(c.url.charCodeAt(i));
    w.u8(c.hashes.length);
    for (const h of c.hashes) w.raw(h);
  }
  return w.finish();
}

export function parseLocalRelayOffer(msg: Uint8Array): LocalRelayOfferMessage {
  checkRoomPrefix(msg, TYPE_LOCAL_RELAY_OFFER, LOCAL_RELAY_OFFER_MIN_SIZE, 'local relay offer');
  const r = new RoomReader(msg, 'local relay offer');
  const flags = r.u8();
  if (flags !== 0) throw new WireError(`local relay offer sets reserved flag bits (0x${flags.toString(16)})`);
  const handle = asciiOf(r.bytes8('handle', MAX_LOCAL_RELAY_HANDLE_LEN));
  validateLocalRelayHandle(handle);
  const name = r.str8('name', RELAY_IDENTITY_MAX_NAME_LEN);
  const validity = r.u32();
  if (validity === 0) throw new WireError('local relay offer validity 0');
  const count = r.u8();
  if (count === 0 || count > MAX_LOCAL_RELAY_CANDIDATES) {
    throw new WireError(`local relay offer has ${count} candidates, want 1-${MAX_LOCAL_RELAY_CANDIDATES}`);
  }
  const candidates: LocalRelayCandidate[] = [];
  for (let i = 0; i < count; i++) {
    const urlLen = r.u16();
    if (urlLen === 0 || urlLen > MAX_LOCAL_RELAY_URL_LEN) {
      throw new WireError(`local relay offer urlLen ${urlLen}, want 1-${MAX_LOCAL_RELAY_URL_LEN}`);
    }
    const url = asciiOf(r.raw(urlLen, 'URL'));
    validateLocalRelayUrl(url);
    const hashCount = r.u8();
    if (hashCount > MAX_LOCAL_RELAY_HASHES) {
      throw new WireError(`local relay offer candidate has ${hashCount} hashes, max ${MAX_LOCAL_RELAY_HASHES}`);
    }
    const hashes: Uint8Array[] = [];
    for (let j = 0; j < hashCount; j++) hashes.push(r.raw(LOCAL_RELAY_HASH_SIZE, 'hash').slice());
    candidates.push({ url, hashes });
  }
  // No r.done(): bytes past the last candidate are the extension space.
  return { handle, name, validity, candidates };
}

// --- R79 room voice: VoiceHello (0x1A), VoiceFrame (0x1B), VoiceState (0x1C),
// VoiceControl (0x1D) ----------------------------------------------------------
// Mirrors gawk-server/wire/voice.go byte for byte; the layout comments there
// are the spec. They travel on a browser's voice session with
// gawk-mumble-bridge (CONNECT /voice), never on a relay session:
//
//   - VoiceHello, VoiceState and VoiceControl are RECORDS on the one
//     bidirectional stream the browser opens (the room record framing,
//     encodeRoomRecord / RoomRecordReader).
//   - VoiceFrame is a DATAGRAM in both directions: one Opus packet each.
//
// The bridge closes a voice session with 4015 or 4016 and sends the code
// in-band first (SessionClosing); 4002 keeps its relay meaning (drain: rejoin
// at once with a fresh ticket). All four are strict: exact length, reserved
// bits zero.
//
//   0x1A VoiceHello: uint8 protocol (VOICE_PROTOCOL_VERSION), uint8 flags
//        (VOICE_HELLO_FLAG_*), uint16 ticketLen (1..MAX_VOICE_TICKET_LEN),
//        ticket.
//   0x1B VoiceFrame: uint8 flags (VOICE_FRAME_FLAG_END), uint8 target
//        (0..MAX_VOICE_TARGET; a browser sends 0), uint32 speaker (the
//        Mumble session ID; 0 from a browser), uint32 seq (10 ms units: a
//        10 ms frame advances it by 1, a 20 ms frame by 2), then one Opus
//        packet of 1..MAX_VOICE_PAYLOAD bytes — empty ONLY with the end flag.
//   0x1C VoiceState: uint8 flags (VOICE_STATE_FLAG_*), uint32 session (the
//        browser's own Mumble session, 0 until connected), uint8 nameLen +
//        the browser's Mumble name.
//   0x1D VoiceControl: uint8 flags (VOICE_CONTROL_FLAG_*).

export const TYPE_VOICE_HELLO = 0x1a;
export const TYPE_VOICE_FRAME = 0x1b;
export const TYPE_VOICE_STATE = 0x1c;
export const TYPE_VOICE_CONTROL = 0x1d;

// The voice protocol version a VoiceHello carries, independent of WIRE_VERSION.
export const VOICE_PROTOCOL_VERSION = 1;
// The fixed VoiceFrame header, including the common 2-byte prefix.
export const VOICE_FRAME_HEADER_SIZE = 12;
// The largest Opus packet a VoiceFrame carries: the datagram limit.
export const MAX_VOICE_PAYLOAD = MAX_DATAGRAM_SIZE - VOICE_FRAME_HEADER_SIZE;
// The largest Mumble voice target (5 bits).
export const MAX_VOICE_TARGET = 31;
// Bounds the opaque ticket in a VoiceHello and a VoiceTicket event.
export const MAX_VOICE_TICKET_LEN = 512;
// Bounds a Mumble user name on the voice wire (VoiceState, the voice roster).
export const MAX_VOICE_NAME_LEN = 64;
// Bounds the bridge URL in a VoiceTicket event.
export const MAX_VOICE_URL_LEN = 512;
// Bounds one VoiceRosterUpdated event (keeps it under MAX_ROOM_RECORD_SIZE).
export const MAX_VOICE_ROSTER_ENTRIES = 200;

// VoiceHello flags.
export const VOICE_HELLO_FLAG_SELF_MUTE = 0x01;
export const VOICE_HELLO_FLAG_SELF_DEAF = 0x02;
// This browser never sends voice (listen-only never called getUserMedia).
export const VOICE_HELLO_FLAG_LISTEN_ONLY = 0x04;
const VOICE_HELLO_FLAG_MASK = VOICE_HELLO_FLAG_SELF_MUTE | VOICE_HELLO_FLAG_SELF_DEAF | VOICE_HELLO_FLAG_LISTEN_ONLY;

// VoiceFrame flags: the last frame of a talk spurt (Mumble's end of
// transmission).
export const VOICE_FRAME_FLAG_END = 0x01;
const VOICE_FRAME_FLAG_MASK = VOICE_FRAME_FLAG_END;

// VoiceState flags.
export const VOICE_STATE_FLAG_SERVER_MUTE = 0x01;
export const VOICE_STATE_FLAG_SERVER_DEAF = 0x02;
// No Speak permission in the channel.
export const VOICE_STATE_FLAG_SUPPRESSED = 0x04;
export const VOICE_STATE_FLAG_SELF_MUTE = 0x08;
export const VOICE_STATE_FLAG_SELF_DEAF = 0x10;
// The bridged Mumble connection is up and in the room's channel.
export const VOICE_STATE_FLAG_CONNECTED = 0x20;
const VOICE_STATE_FLAG_MASK = 0x3f;

// VoiceControl flags.
export const VOICE_CONTROL_FLAG_SELF_MUTE = 0x01;
export const VOICE_CONTROL_FLAG_SELF_DEAF = 0x02;
const VOICE_CONTROL_FLAG_MASK = VOICE_CONTROL_FLAG_SELF_MUTE | VOICE_CONTROL_FLAG_SELF_DEAF;

export interface VoiceHelloMessage {
  protocol: number;
  flags: number;
  // A view of the input record on parse.
  ticket: Uint8Array;
}

export interface VoiceFrameHeader {
  end: boolean;
  target: number;
  speaker: number; // uint32
  seq: number; // uint32
}

export interface VoiceStateMessage {
  flags: number;
  session: number; // uint32
  name: string;
}

export function encodeVoiceHello(h: VoiceHelloMessage): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('voice hello');
  if (h.protocol !== VOICE_PROTOCOL_VERSION) w.fail(`protocol ${h.protocol}, want ${VOICE_PROTOCOL_VERSION}`);
  if ((h.flags & ~VOICE_HELLO_FLAG_MASK) !== 0) w.fail(`reserved flag bits set (0x${h.flags.toString(16)})`);
  if (h.ticket.length === 0 || h.ticket.length > MAX_VOICE_TICKET_LEN) {
    w.fail(`ticket ${h.ticket.length} bytes, want 1-${MAX_VOICE_TICKET_LEN}`);
  }
  w.u8(WIRE_VERSION, TYPE_VOICE_HELLO, h.protocol, h.flags);
  w.u16(h.ticket.length);
  w.raw(h.ticket);
  return w.finish();
}

export function parseVoiceHello(msg: Uint8Array): VoiceHelloMessage {
  checkRoomPrefix(msg, TYPE_VOICE_HELLO, 6, 'voice hello');
  const r = new RoomReader(msg, 'voice hello');
  const protocol = r.u8();
  if (protocol !== VOICE_PROTOCOL_VERSION) {
    throw new WireError(`invalid voice hello: protocol ${protocol}, want ${VOICE_PROTOCOL_VERSION}`);
  }
  const flags = r.u8();
  if ((flags & ~VOICE_HELLO_FLAG_MASK) !== 0) {
    throw new WireError(`invalid voice hello: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const n = r.u16();
  if (n === 0 || n > MAX_VOICE_TICKET_LEN) {
    throw new WireError(`invalid voice hello: ticket ${n} bytes, want 1-${MAX_VOICE_TICKET_LEN}`);
  }
  if (6 + n !== msg.length) {
    throw new WireError(`invalid voice hello: ticket length ${n} in a ${msg.length}-byte record`);
  }
  return { protocol, flags, ticket: msg.subarray(6) };
}

// The payload may be empty only when header.end is set (a terminator).
export function encodeVoiceFrame(h: VoiceFrameHeader, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  if (payload.length > MAX_VOICE_PAYLOAD || (payload.length === 0 && !h.end)) {
    throw new WireError(
      `invalid voice frame: payload ${payload.length} bytes (end ${h.end}), want 1-${MAX_VOICE_PAYLOAD}`,
    );
  }
  if (!Number.isInteger(h.target) || h.target < 0 || h.target > MAX_VOICE_TARGET) {
    throw new WireError(`invalid voice frame: target ${h.target}, max ${MAX_VOICE_TARGET}`);
  }
  const out = new Uint8Array(VOICE_FRAME_HEADER_SIZE + payload.length);
  const view = new DataView(out.buffer);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_VOICE_FRAME;
  out[2] = h.end ? VOICE_FRAME_FLAG_END : 0;
  out[3] = h.target;
  view.setUint32(4, h.speaker >>> 0);
  view.setUint32(8, h.seq >>> 0);
  out.set(payload, VOICE_FRAME_HEADER_SIZE);
  return out;
}

// The payload is a view of dgram.
export function parseVoiceFrame(dgram: Uint8Array): { header: VoiceFrameHeader; payload: Uint8Array } {
  checkRoomPrefix(dgram, TYPE_VOICE_FRAME, VOICE_FRAME_HEADER_SIZE, 'voice frame');
  const flags = dgram[2];
  if ((flags & ~VOICE_FRAME_FLAG_MASK) !== 0) {
    throw new WireError(`invalid voice frame: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const view = new DataView(dgram.buffer, dgram.byteOffset, dgram.byteLength);
  const header: VoiceFrameHeader = {
    end: (flags & VOICE_FRAME_FLAG_END) !== 0,
    target: dgram[3],
    speaker: view.getUint32(4),
    seq: view.getUint32(8),
  };
  if (header.target > MAX_VOICE_TARGET) {
    throw new WireError(`invalid voice frame: target ${header.target}, max ${MAX_VOICE_TARGET}`);
  }
  const payload = dgram.subarray(VOICE_FRAME_HEADER_SIZE);
  if (payload.length === 0 && !header.end) {
    throw new WireError('invalid voice frame: empty payload without end of transmission');
  }
  return { header, payload };
}

export function encodeVoiceState(s: VoiceStateMessage): Uint8Array<ArrayBuffer> {
  const w = new RoomWriter('voice state');
  if ((s.flags & ~VOICE_STATE_FLAG_MASK) !== 0) w.fail(`reserved flag bits set (0x${s.flags.toString(16)})`);
  w.u8(WIRE_VERSION, TYPE_VOICE_STATE, s.flags);
  w.u32(s.session);
  w.str8(s.name, MAX_VOICE_NAME_LEN, 'name');
  return w.finish();
}

export function parseVoiceState(msg: Uint8Array): VoiceStateMessage {
  checkRoomPrefix(msg, TYPE_VOICE_STATE, 8, 'voice state');
  const r = new RoomReader(msg, 'voice state');
  const flags = r.u8();
  if ((flags & ~VOICE_STATE_FLAG_MASK) !== 0) {
    throw new WireError(`invalid voice state: reserved flag bits set (0x${flags.toString(16)})`);
  }
  const session = r.u32();
  const name = r.str8('name', MAX_VOICE_NAME_LEN);
  r.done();
  return { flags, session, name };
}

export function encodeVoiceControl(flags: number): Uint8Array<ArrayBuffer> {
  if ((flags & ~VOICE_CONTROL_FLAG_MASK) !== 0) {
    throw new WireError(`invalid voice control: reserved flag bits set (0x${flags.toString(16)})`);
  }
  return new Uint8Array([WIRE_VERSION, TYPE_VOICE_CONTROL, flags]);
}

export function parseVoiceControl(msg: Uint8Array): number {
  checkRoomPrefix(msg, TYPE_VOICE_CONTROL, 3, 'voice control');
  if (msg.length !== 3) throw new WireError(`invalid voice control: ${msg.length} bytes, want 3`);
  if ((msg[2] & ~VOICE_CONTROL_FLAG_MASK) !== 0) {
    throw new WireError(`invalid voice control: reserved flag bits set (0x${msg[2].toString(16)})`);
  }
  return msg[2];
}

// Cuts a Mumble name to MAX_VOICE_NAME_LEN UTF-8 bytes on a character
// boundary, replacing lone surrogates (invalid UTF-8) first. Mirrors Go
// wire.TruncateVoiceName.
export function truncateVoiceName(s: string): string {
  const clean = s.replace(/\p{Surrogate}/gu, '�');
  const enc = new TextEncoder();
  const chars = Array.from(clean);
  while (chars.length > 0 && enc.encode(chars.join('')).length > MAX_VOICE_NAME_LEN) chars.pop();
  return chars.join('');
}

// --- Report (0x22) and ReportAck (0x23) -------------------------------------
// Mirrors gawk-server/wire/report.go byte for byte (R100 RB1, docs/103 D4).
//
// A standalone viewer's report about the stream it watches, on a bidirectional
// stream it opens on its /subscribe session: it writes one Report and closes
// its side; the relay answers one ReportAck and closes. No length prefix —
// the stream's end is the message's end. Layouts after Version ‖ Type:
//
//   0x22 Report:    uint8 flags (0), uint8 category, uint16 noteLen + note
//   0x23 ReportAck: uint8 flags (0)
//
// The ack says only "received" (D5). Strict: exact length, flags zero.

export const TYPE_REPORT = 0x22;
export const TYPE_REPORT_ACK = 0x23;
export const REPORT_ACK_SIZE = 3;
export const MAX_REPORT_SIZE = 6 + MAX_REPORT_NOTE_BYTES;

export interface ReportMessage {
  category: number; // REPORT_CATEGORY_*
  note: string;
}

/** Validates a category and note, and returns the note's UTF-8. */
function reportNoteBytes(category: number, note: string): Uint8Array {
  if (!Number.isInteger(category) || category < 1 || category > REPORT_CATEGORY_MAX) {
    throw new WireError(`invalid report: category ${category}`);
  }
  if (/\p{Surrogate}/u.test(note)) throw new WireError('invalid report: note is not valid UTF-8');
  const b = new TextEncoder().encode(note);
  if (b.length > MAX_REPORT_NOTE_BYTES) throw new WireError(`invalid report: note ${b.length} bytes`);
  if ([...note].length > MAX_REPORT_NOTE_CHARS) {
    throw new WireError(`invalid report: note over ${MAX_REPORT_NOTE_CHARS} characters`);
  }
  return b;
}

function decodeReportNote(b: Uint8Array): string {
  let note: string;
  try {
    note = utf8Strict.decode(b);
  } catch {
    throw new WireError('invalid report: note is not valid UTF-8');
  }
  if ([...note].length > MAX_REPORT_NOTE_CHARS) {
    throw new WireError(`invalid report: note over ${MAX_REPORT_NOTE_CHARS} characters`);
  }
  return note;
}

/** The number of characters a note counts against MAX_REPORT_NOTE_CHARS. */
export function reportNoteLength(note: string): number {
  return [...note].length;
}

export function encodeReport(m: ReportMessage): Uint8Array<ArrayBuffer> {
  const note = reportNoteBytes(m.category, m.note);
  const out = new Uint8Array(6 + note.length);
  out[0] = WIRE_VERSION;
  out[1] = TYPE_REPORT;
  out[2] = 0;
  out[3] = m.category;
  out[4] = note.length >>> 8;
  out[5] = note.length & 0xff;
  out.set(note, 6);
  return out;
}

export function parseReport(msg: Uint8Array): ReportMessage {
  checkRoomPrefix(msg, TYPE_REPORT, 6, 'report');
  if (msg[2] !== 0) throw new WireError(`invalid report: reserved flag bits set (0x${msg[2].toString(16)})`);
  const r = new RoomReader(msg, 'report');
  r.u8(); // flags, checked above
  const category = r.u8();
  if (category === 0 || category > REPORT_CATEGORY_MAX) throw new WireError(`invalid report: category ${category}`);
  const note = decodeReportNote(r.bytes16('report note', MAX_REPORT_NOTE_BYTES));
  r.done();
  return { category, note };
}

export function encodeReportAck(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([WIRE_VERSION, TYPE_REPORT_ACK, 0]);
}

export function parseReportAck(msg: Uint8Array): void {
  checkRoomPrefix(msg, TYPE_REPORT_ACK, REPORT_ACK_SIZE, 'report ack');
  if (msg[2] !== 0) throw new WireError(`invalid report ack: reserved flag bits set (0x${msg[2].toString(16)})`);
  if (msg.length !== REPORT_ACK_SIZE) throw new WireError(`invalid report ack: ${msg.length - REPORT_ACK_SIZE} trailing bytes`);
}
