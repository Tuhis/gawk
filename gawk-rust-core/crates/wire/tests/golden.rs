//! The golden vectors from gawk-server/wire/wire_test.go (plus parity_test.go
//! and stripe_test.go), restated here rather than imported or generated: an
//! exported fixture the mirrors shared could be edited once and stay green
//! everywhere, which would defeat the purpose. These are the bytes the relay
//! and wire.ts already agree on.
//!
//! Do not regenerate them from code; if they change, the wire format changed.

use gawk_wire::*;

const GOLDEN_VIDEO_CHUNK: &str = "0101010001020304000500820000005d21dba5f0616263";
const GOLDEN_DECODER_CONFIG_AVC: &str = "0102000b617663312e3432453032410142e02affe1";
const GOLDEN_DECODER_CONFIG_VP8: &str = "01020003767038";
const GOLDEN_STREAM_FRAME_HEADER: &str = "01040100010203040000005d21dba5f00000000600000003";
const GOLDEN_TIME_SYNC_REPLY: &str = "01050102030405060708090a0b0c0d0e0f10";
const GOLDEN_TIME_SYNC_REQUEST: &str = "010500000000000f42400000000000000000";
const GOLDEN_CLOCK_MAPPING: &str = "0106000000000016e360";
const GOLDEN_CLOCK_MAPPING_NEGATIVE: &str = "0106fffffffffff0bdc0";
const GOLDEN_BROADCAST_ANNOUNCE: &str = "0103064b375851324d"; // "K7XQ2M"
const GOLDEN_RESUME_TOKEN: &str = "010910000102030405060708090a0b0c0d0e0f";
// R57 (docs/59 CN1): SessionClosing, code 4004. Byte-identical to
// gawk-server/wire closing_test.go goldenSessionClosingHex.
const GOLDEN_SESSION_CLOSING: &str = "011700000fa4";
const GOLDEN_CARRIER_PROLOGUE: &str = "010a";
const GOLDEN_CARRIER_MAX_RECORD_PREFIX: &str = "04b0"; // 1200
const GOLDEN_VIEWER_COUNT: &str = "010b00000003";
const GOLDEN_VIEWER_COUNT_LARGE: &str = "010b01020304"; // endianness pin
const GOLDEN_DELIVERY_ACK_DVR: &str = "010c020bb8";
const GOLDEN_DELIVERY_ACK_DATAGRAMS: &str = "010c000000";
const GOLDEN_AUDIO_FRAME: &str = "01070000010203040000005d21dba5f0616263";
const GOLDEN_AUDIO_CONFIG: &str = "010800046f7075730000bb8002";
const GOLDEN_AUDIO_CONFIG_WITH_DESC: &str = "010800046f7075730000bb8002010203";
const GOLDEN_TELEMETRY_HELLO: &str =
    "010d0107d000012345000102030405060708090a0ba1a2a3a4a5a6a7a81a2b3c4d5e6f";
const GOLDEN_TELEMETRY_HELLO_DISABLED: &str =
    "010d000000000000000000000000000000000000000000000000000000000000000000";
const GOLDEN_PARITY_CHUNK: &str = "010e01020304010009000021c0deadbeef";
const GOLDEN_RELAY_CAPABILITIES: &str = "010f000102";
const GOLDEN_CAPABILITIES_BOTH_BITS: &str = "010f000302";
const GOLDEN_CAPABILITIES_UPLINK_CARRIERS: &str = "010f000702";
const GOLDEN_CAPABILITIES_STRIPED_DVR: &str = "010f001302";
const GOLDEN_STRIPE_STATE_STRIPED: &str = "0110010300";
const GOLDEN_STRIPE_STATE_UNSTRIPED: &str = "0110000000";
// R37 (docs/40 SP4): ServerVersion "1.42.0", Name "gawk home".
const GOLDEN_RELAY_IDENTITY: &str = "01110006312e34322e30096761776b20686f6d65";
// An unset operator name is nameLen 0, not an absent field.
const GOLDEN_RELAY_IDENTITY_NO_NAME: &str = "01110006312e34322e3000";
// R40 (docs/71 §9.3): the same identity with the screening notice appended.
const GOLDEN_RELAY_IDENTITY_SCREENING: &str = "01110006312e34322e30096761776b20686f6d6501";
// URL "https://gawk.example.com/api/telemetry/v1/ingest" (48 bytes, u16 BE).
const GOLDEN_TELEMETRY_ENDPOINT: &str = "011200003068747470733a2f2f6761776b2e6578616d706c652e636f6d2f6170692f74656c656d657472792f76312f696e67657374";

// R42 room control protocol (docs/44 §4.6), from gawk-server/wire/room_test.go.
// Field-by-field breakdowns live in that file's comments; the pieces below are
// the same literal pieces, concatenated by the compiler — never computed.
//
// RoomHello: protocol 1, clientKind 1 (web-broadcaster), wantCaps 0, "tuhis".
const GOLDEN_ROOM_HELLO: &str = "0113010100057475686973";
// One room record framing the golden RoomHello (11 bytes).
const GOLDEN_ROOM_RECORD: &str = concat!("000b", "0113010100057475686973");
// RoomState, dynamic room right after /room/new: flags dynamic|creator, seq 7,
// yourID 1, code "5UP4XW", no display name, creator token 00..0f, one
// attachment (ABCDEF, "tuhis", live, 3 viewers), one participant (id 1,
// web-broadcaster, streaming, "tuhis", no identity).
const GOLDEN_ROOM_STATE_DYNAMIC: &str = concat!(
    "0114",
    "03",
    "00",
    "00000007",
    "0001",
    "06355550345857",
    "00",
    "10000102030405060708090a0b0c0d0e0f",
    "061a2b3c4d5e6f",
    "01",
    "06414243444546",
    "057475686973",
    "01",
    "00000003",
    "0001",
    "0001",
    "01",
    "02",
    "057475686973",
    "00"
);
// RoomState, static room, empty: flags attachOK, seq 0, yourID 2, code
// "TuhisRoom", display name "Tuhis' room", no token, no attachments, one
// participant (id 2, web-viewer, no flags, "viewer").
const GOLDEN_ROOM_STATE_STATIC: &str = concat!(
    "0114",
    "04",
    "00",
    "00000000",
    "0002",
    "095475686973526f6f6d",
    "0b54756869732720726f6f6d",
    "00",
    "00",
    "00",
    "0001",
    "0002",
    "00",
    "00",
    "06766965776572",
    "00"
);
// RoomEvent ParticipantJoined, seq 8: id 3, native, streaming, "pc".
const GOLDEN_ROOM_EVENT_JOINED: &str =
    concat!("011500000008", "01", "0003", "02", "02", "027063", "00");
// RoomEvent ParticipantLeft, seq 9, id 3.
const GOLDEN_ROOM_EVENT_LEFT: &str = concat!("011500000009", "02", "0003");
// RoomEvent AttachmentUpdated, seq 13: ABCDEF, "tuhis", AWAY, 12 viewers.
const GOLDEN_ROOM_EVENT_ATTACHMENT_UPDATED: &str = concat!(
    "01150000000d",
    "12",
    "06414243444546",
    "057475686973",
    "00",
    "0000000c"
);
// RoomEvent AttachmentRemoved, seq 10: ABCDEF, reason expired (2).
const GOLDEN_ROOM_EVENT_ATTACHMENT_REMOVED: &str =
    concat!("01150000000a", "11", "06414243444546", "02");
// RoomEvent RoomEnding, seq 11, reason creator (2).
const GOLDEN_ROOM_EVENT_ENDING: &str = concat!("01150000000b", "20", "02");
// RoomEvent CommandRejected, seq 12: command attach (1), reason limit (1),
// message "room full".
const GOLDEN_ROOM_EVENT_REJECTED: &str =
    concat!("01150000000c", "30", "01", "01", "09726f6f6d2066756c6c");
// RoomCommand Attach: ABCDEF, resume token a0..af, label "tuhis".
const GOLDEN_ROOM_COMMAND_ATTACH: &str = concat!(
    "0116",
    "01",
    "06414243444546",
    "10a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
    "057475686973"
);
// RoomCommand Detach ABCDEF.
const GOLDEN_ROOM_COMMAND_DETACH: &str = concat!("0116", "02", "06414243444546");
// RoomCommand SetNickname "tuhis".
const GOLDEN_ROOM_COMMAND_NICK: &str = concat!("0116", "03", "057475686973");
// RoomCommand EndRoom / Resync: no payload.
const GOLDEN_ROOM_COMMAND_END: &str = "011604";
const GOLDEN_ROOM_COMMAND_RESYNC: &str = "011605";
// RoomCommand PresentSecret "s3cret".
const GOLDEN_ROOM_COMMAND_SECRET: &str = concat!("0116", "06", "06733363726574");

// Cross-implementation parity-symbol vectors, generated 2026-07-30 by running
// gawk-server/wire's ComputeParity (Go) over the inputs below — pinning that
// this GF(2^8) port and the Go original compute identical P and Q bytes:
//   chunks = [000102030405060708090a0b0c0d0e0f,
//             ffeeddccbbaa99887766554433221100,
//             deadbeefcafebabe], k = 2
const GOLDEN_PARITY_P: &str = "21426120755125317f6f5f4f3f2f1f0f";
const GOLDEN_PARITY_Q: &str = "bc4e671d6093fbc8e6c5a0836a492c0f";

fn from_hex(s: &str) -> Vec<u8> {
    assert!(s.len().is_multiple_of(2), "bad golden hex {s}");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).expect("bad golden hex"))
        .collect()
}

fn to_hex(b: &[u8]) -> String {
    b.iter().map(|v| format!("{v:02x}")).collect()
}

#[test]
fn golden_video_chunk() {
    let mut got = Vec::new();
    append_video_chunk(
        &mut got,
        &VideoChunkHeader {
            keyframe: true,
            frame_id: 0x01020304,
            chunk_index: 5,
            chunk_count: 130,
            timestamp_us: 0x0000005d21dba5f0,
        },
        b"abc",
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_VIDEO_CHUNK);

    let (h, payload) = parse_video_chunk(&got).unwrap();
    assert!(h.keyframe);
    assert_eq!(
        (h.frame_id, h.chunk_index, h.chunk_count),
        (0x01020304, 5, 130)
    );
    assert_eq!(h.timestamp_us, 0x0000005d21dba5f0);
    assert_eq!(payload, b"abc");
}

#[test]
fn golden_decoder_config() {
    let mut got = Vec::new();
    append_decoder_config(
        &mut got,
        "avc1.42E02A",
        &[0x01, 0x42, 0xe0, 0x2a, 0xff, 0xe1],
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_DECODER_CONFIG_AVC);

    let mut vp8 = Vec::new();
    append_decoder_config(&mut vp8, "vp8", b"").unwrap();
    assert_eq!(to_hex(&vp8), GOLDEN_DECODER_CONFIG_VP8);

    let cfg = parse_decoder_config(&vp8).unwrap();
    assert_eq!(cfg.codec, "vp8");
    assert!(cfg.extradata.is_empty());
}

// The empty-extradata DecoderConfig is this broadcaster's whole interop story
// (docs/38 D10): it emits raw Annex-B, never an avcC record, and the viewer's
// isAnnexB sniff routes around its extradata correction. Pinned from this side.
#[test]
fn empty_extradata_is_accepted() {
    let mut d = Vec::new();
    append_decoder_config(&mut d, "avc1.42E02A", b"").unwrap();
    let cfg = parse_decoder_config(&d).unwrap();
    assert_eq!(cfg.codec, "avc1.42E02A");
    assert!(cfg.extradata.is_empty());
}

#[test]
fn golden_stream_frame_header() {
    let mut got = Vec::new();
    append_stream_frame_header(
        &mut got,
        &StreamFrameHeader {
            keyframe: true,
            frame_id: 0x01020304,
            timestamp_us: 0x0000005d21dba5f0,
            config_len: 6,
            payload_len: 3,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_STREAM_FRAME_HEADER);
    let h = parse_stream_frame_header(&got).unwrap();
    assert_eq!((h.config_len, h.payload_len), (6, 3));
}

#[test]
fn golden_time_sync() {
    let mut req = Vec::new();
    append_time_sync(&mut req, 1_000_000, 0);
    assert_eq!(to_hex(&req), GOLDEN_TIME_SYNC_REQUEST);

    let mut reply = Vec::new();
    append_time_sync(&mut reply, 0x0102030405060708, 0x090a0b0c0d0e0f10);
    assert_eq!(to_hex(&reply), GOLDEN_TIME_SYNC_REPLY);
    let (c, s) = parse_time_sync(&reply).unwrap();
    assert_eq!((c, s), (0x0102030405060708, 0x090a0b0c0d0e0f10));
}

#[test]
fn golden_clock_mapping_including_negative_offsets() {
    let mut pos = Vec::new();
    append_clock_mapping(&mut pos, 1_500_000);
    assert_eq!(to_hex(&pos), GOLDEN_CLOCK_MAPPING);

    let mut neg = Vec::new();
    append_clock_mapping(&mut neg, -1_000_000);
    assert_eq!(to_hex(&neg), GOLDEN_CLOCK_MAPPING_NEGATIVE);
    assert_eq!(parse_clock_mapping(&neg).unwrap(), -1_000_000);
}

#[test]
fn golden_broadcast_announce() {
    let mut got = Vec::new();
    append_broadcast_announce(&mut got, "K7XQ2M").unwrap();
    assert_eq!(to_hex(&got), GOLDEN_BROADCAST_ANNOUNCE);
    assert_eq!(parse_broadcast_announce(&got).unwrap(), "K7XQ2M");
}

#[test]
fn golden_resume_token() {
    let token: Vec<u8> = (0..16).collect();
    let mut got = Vec::new();
    append_resume_token(&mut got, &token).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_RESUME_TOKEN);
    assert_eq!(parse_resume_token(&got).unwrap(), token.as_slice());
}

#[test]
fn golden_session_closing() {
    let mut got = Vec::new();
    append_session_closing(&mut got, CLOSE_CODE_PUBLISHER_SUPERSEDED).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_SESSION_CLOSING);
    assert_eq!(
        parse_session_closing(&from_hex(GOLDEN_SESSION_CLOSING)).unwrap(),
        CLOSE_CODE_PUBLISHER_SUPERSEDED
    );
    assert!(parse_session_closing(&from_hex("011700000f")).is_err());
    assert!(parse_session_closing(&from_hex("011700000fa400")).is_err());
    assert!(parse_session_closing(&from_hex("011700000f9f")).is_err());
    assert!(append_session_closing(&mut Vec::new(), 5000).is_err());
}

#[test]
fn golden_carrier_prologue_and_record() {
    let mut prologue = Vec::new();
    append_carrier_prologue(&mut prologue);
    assert_eq!(to_hex(&prologue), GOLDEN_CARRIER_PROLOGUE);
    parse_carrier_prologue(&prologue).unwrap();

    let dgram = from_hex(GOLDEN_VIDEO_CHUNK);
    let mut record = Vec::new();
    append_carrier_record(&mut record, &dgram).unwrap();
    assert_eq!(to_hex(&record), format!("0017{GOLDEN_VIDEO_CHUNK}"));
}

// The inclusive upper boundary of the record length prefix: a full delta
// chunk — which this producer puts on the wire — is exactly MaxDatagramSize.
#[test]
fn carrier_record_at_max_datagram_size() {
    let h = VideoChunkHeader {
        keyframe: false,
        frame_id: 43,
        chunk_index: 1,
        chunk_count: 2,
        timestamp_us: 7654321,
    };
    let mut dgram = Vec::new();
    append_video_chunk(&mut dgram, &h, &vec![0xAB; MAX_CHUNK_PAYLOAD]).unwrap();
    assert_eq!(dgram.len(), MAX_DATAGRAM_SIZE);

    let mut record = Vec::new();
    append_carrier_record(&mut record, &dgram).unwrap();
    assert_eq!(record.len(), CARRIER_RECORD_HEADER_SIZE + MAX_DATAGRAM_SIZE);
    assert_eq!(
        to_hex(&record[..CARRIER_RECORD_HEADER_SIZE]),
        GOLDEN_CARRIER_MAX_RECORD_PREFIX
    );

    let (got, rest) = parse_carrier_record(&record).unwrap();
    assert_eq!(got, dgram.as_slice());
    assert!(rest.is_empty());
}

#[test]
fn golden_viewer_count() {
    let mut got = Vec::new();
    append_viewer_count(&mut got, 3);
    assert_eq!(to_hex(&got), GOLDEN_VIEWER_COUNT);
    assert_eq!(parse_viewer_count(&got).unwrap(), 3);

    // Every byte distinct — the endianness pin.
    let mut large = Vec::new();
    append_viewer_count(&mut large, 0x01020304);
    assert_eq!(to_hex(&large), GOLDEN_VIEWER_COUNT_LARGE);
}

#[test]
fn golden_delivery_ack() {
    let mut dvr = Vec::new();
    append_delivery_ack(&mut dvr, DeliveryMode::Dvr, 3000);
    assert_eq!(to_hex(&dvr), GOLDEN_DELIVERY_ACK_DVR);

    // What a viewer that asked for reliable and was refused must be told.
    let mut plain = Vec::new();
    append_delivery_ack(&mut plain, DeliveryMode::Datagrams, 0);
    assert_eq!(to_hex(&plain), GOLDEN_DELIVERY_ACK_DATAGRAMS);
}

#[test]
fn golden_audio_frame_and_config() {
    let mut frame = Vec::new();
    append_audio_frame(
        &mut frame,
        &AudioFrameHeader {
            seq: 0x01020304,
            timestamp_us: 0x0000005d21dba5f0,
        },
        b"abc",
    )
    .unwrap();
    assert_eq!(to_hex(&frame), GOLDEN_AUDIO_FRAME);

    let mut config = Vec::new();
    append_audio_config(
        &mut config,
        &AudioConfig {
            codec: "opus",
            sample_rate: 48000,
            channels: 2,
            description: b"",
        },
    )
    .unwrap();
    assert_eq!(to_hex(&config), GOLDEN_AUDIO_CONFIG);

    let mut with_desc = Vec::new();
    append_audio_config(
        &mut with_desc,
        &AudioConfig {
            codec: "opus",
            sample_rate: 48000,
            channels: 2,
            description: &[1, 2, 3],
        },
    )
    .unwrap();
    assert_eq!(to_hex(&with_desc), GOLDEN_AUDIO_CONFIG_WITH_DESC);
}

#[test]
fn golden_telemetry_hello() {
    let token = [
        0x00, 0x01, 0x23, 0x45, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a,
        0x0b, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8,
    ];
    let key = [0x1a, 0x2b, 0x3c, 0x4d, 0x5e, 0x6f];
    let mut got = Vec::new();
    append_telemetry_hello(
        &mut got,
        &TelemetryHello {
            enabled: true,
            report_interval_ms: 2000,
            token: &token,
            broadcast_key: &key,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_TELEMETRY_HELLO);

    let h = parse_telemetry_hello(&got).unwrap();
    assert!(h.enabled);
    assert_eq!(h.report_interval_ms, 2000);
    assert_eq!(to_hex(h.broadcast_key), "1a2b3c4d5e6f");

    // Disabled: same 35 bytes, zero token/key — identical to a pre-R28 relay
    // sending nothing, and the client collects nothing.
    let disabled = from_hex(GOLDEN_TELEMETRY_HELLO_DISABLED);
    let h = parse_telemetry_hello(&disabled).unwrap();
    assert!(!h.enabled);
}

#[test]
fn golden_parity_chunk() {
    let mut got = Vec::new();
    append_parity_chunk(
        &mut got,
        &ParityChunkHeader {
            frame_id: 0x01020304,
            parity_index: 1,
            chunk_count: 9,
            frame_bytes: 8640,
        },
        &[0xde, 0xad, 0xbe, 0xef],
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_PARITY_CHUNK);
}

// Pins the sizing rule this producer depends on: a full delta chunk's parity
// symbol is MaxChunkPayload bytes and the resulting datagram must still fit
// MaxDatagramSize — the reason the parity header is 13 bytes, not 20.
#[test]
fn parity_full_payload_fits_datagram() {
    let mut got = Vec::new();
    append_parity_chunk(
        &mut got,
        &ParityChunkHeader {
            frame_id: 1,
            parity_index: 0,
            chunk_count: 9,
            frame_bytes: (9 * MAX_CHUNK_PAYLOAD) as u32,
        },
        &vec![0x5a; MAX_CHUNK_PAYLOAD],
    )
    .unwrap();
    assert!(got.len() <= MAX_DATAGRAM_SIZE);
    assert_eq!(got.len(), PARITY_CHUNK_HEADER_SIZE + MAX_CHUNK_PAYLOAD);
}

#[test]
fn golden_parity_symbols_match_the_go_implementation() {
    let c0 = from_hex("000102030405060708090a0b0c0d0e0f");
    let c1 = from_hex("ffeeddccbbaa99887766554433221100");
    let c2 = from_hex("deadbeefcafebabe");
    let symbols = compute_parity(&[c0.as_slice(), c1.as_slice(), c2.as_slice()], 2).unwrap();
    assert_eq!(symbols.len(), 2);
    assert_eq!(to_hex(&symbols[0]), GOLDEN_PARITY_P);
    assert_eq!(to_hex(&symbols[1]), GOLDEN_PARITY_Q);

    // min(k, n): a single-chunk frame yields one symbol (P duplicates the
    // chunk; a second symbol would duplicate it again — wire waste).
    let single = compute_parity(&[c0.as_slice()], 2).unwrap();
    assert_eq!(single.len(), 1);
    assert_eq!(single[0], c0);
}

#[test]
fn golden_relay_capabilities() {
    let mut got = Vec::new();
    append_relay_capabilities(
        &mut got,
        &RelayCapabilities {
            flags: CAP_PARITY_CHUNKS,
            parity_level: 2,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_RELAY_CAPABILITIES);
    let back = parse_relay_capabilities(&got).unwrap();
    assert_eq!(back.parity_level, 2);
    assert_ne!(back.flags & CAP_PARITY_CHUNKS, 0);
}

// This producer's stake in R30: the one message it parses gains a flag bit
// and must stay 5 bytes ("new bits, never new bytes"), or the strict parse in
// every deployed producer breaks mid-skew.
#[test]
fn capabilities_survive_the_striped_bit() {
    let mut got = Vec::new();
    append_relay_capabilities(
        &mut got,
        &RelayCapabilities {
            flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY,
            parity_level: 2,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_CAPABILITIES_BOTH_BITS);
    let back = parse_relay_capabilities(&got).unwrap();
    assert_ne!(back.flags & CAP_PARITY_CHUNKS, 0);
}

// R73 (docs/75 G7): the bit this producer will gate its uplink carriers on,
// in the same 5 bytes.
#[test]
fn capabilities_carry_the_uplink_carriers_bit() {
    let mut got = Vec::new();
    append_relay_capabilities(
        &mut got,
        &RelayCapabilities {
            flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY | CAP_UPLINK_CARRIERS,
            parity_level: 2,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_CAPABILITIES_UPLINK_CARRIERS);
    let back = parse_relay_capabilities(&got).unwrap();
    assert_ne!(back.flags & CAP_UPLINK_CARRIERS, 0);
}

// R87 (docs/91 D8): a viewer-side bit this producer never reads, in the same
// 5 bytes. It only has to keep parsing when the bit is set.
#[test]
fn capabilities_carry_the_striped_dvr_bit() {
    assert_eq!(CAP_STRIPED_DVR, 1 << 4);
    let mut got = Vec::new();
    append_relay_capabilities(
        &mut got,
        &RelayCapabilities {
            flags: CAP_PARITY_CHUNKS | CAP_STRIPED_DELIVERY | CAP_STRIPED_DVR,
            parity_level: 2,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_CAPABILITIES_STRIPED_DVR);
    let back = parse_relay_capabilities(&got).unwrap();
    assert_ne!(back.flags & CAP_STRIPED_DVR, 0);
}

#[test]
fn golden_stripe_state() {
    let mut striped = Vec::new();
    append_stripe_state(
        &mut striped,
        &StripeState {
            striped: true,
            stripe_n: 3,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&striped), GOLDEN_STRIPE_STATE_STRIPED);

    let mut unstriped = Vec::new();
    append_stripe_state(&mut unstriped, &StripeState::default()).unwrap();
    assert_eq!(to_hex(&unstriped), GOLDEN_STRIPE_STATE_UNSTRIPED);
}

#[test]
fn golden_relay_identity() {
    let mut got = Vec::new();
    append_relay_identity(
        &mut got,
        &RelayIdentity {
            server_version: "1.42.0",
            name: "gawk home",
            notices: 0,
            terms_url: "",
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_RELAY_IDENTITY);
    let id = parse_relay_identity(&got).unwrap();
    assert_eq!(id.server_version, "1.42.0");
    assert_eq!(id.name, "gawk home");
    assert_eq!(id.notices, 0);
    assert!(!id.screens());

    let mut no_name = Vec::new();
    append_relay_identity(
        &mut no_name,
        &RelayIdentity {
            server_version: "1.42.0",
            name: "",
            notices: 0,
            terms_url: "",
        },
    )
    .unwrap();
    assert_eq!(to_hex(&no_name), GOLDEN_RELAY_IDENTITY_NO_NAME);
    let id = parse_relay_identity(&no_name).unwrap();
    assert_eq!(id.server_version, "1.42.0");
    assert!(id.name.is_empty());
    assert_eq!(id.notices, 0);
}

// R40 (docs/71 §9.3): the notices byte is appended only when non-zero, so
// the vector above is also the notice-off shape; this one carries the bit.
#[test]
fn golden_relay_identity_screening() {
    let mut got = Vec::new();
    append_relay_identity(
        &mut got,
        &RelayIdentity {
            server_version: "1.42.0",
            name: "gawk home",
            notices: RELAY_NOTICE_SCREENING,
            terms_url: "",
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_RELAY_IDENTITY_SCREENING);
    let id = parse_relay_identity(&got).unwrap();
    assert_eq!(id.server_version, "1.42.0");
    assert_eq!(id.name, "gawk home");
    assert_eq!(id.notices, RELAY_NOTICE_SCREENING);
    assert!(id.screens());
}

// The deliberate deviation from house strictness (docs/40 §4.4): trailing
// bytes are this message's extension space — appended fields arrive through
// it without a wire break. Since R40 the first is the notices byte (any bits,
// unknown ones ignored); everything after it is still ignored.
#[test]
fn relay_identity_tolerates_trailing_extension_bytes() {
    let mut msg = from_hex(GOLDEN_RELAY_IDENTITY);
    msg.extend_from_slice(&[0xa1, 0xb2, 0xc3]);
    let id = parse_relay_identity(&msg).unwrap();
    assert_eq!(id.server_version, "1.42.0");
    assert_eq!(id.name, "gawk home");
    assert_eq!(id.notices, 0xa1);
    assert!(id.screens());

    let mut other_bits = from_hex(GOLDEN_RELAY_IDENTITY);
    other_bits.push(0xa2);
    let id = parse_relay_identity(&other_bits).unwrap();
    assert_eq!(id.notices, 0xa2);
    assert!(!id.screens(), "only bit 0 is the screening notice");
}

#[test]
fn golden_telemetry_endpoint() {
    const URL: &str = "https://gawk.example.com/api/telemetry/v1/ingest";
    let mut got = Vec::new();
    append_telemetry_endpoint(&mut got, URL).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_TELEMETRY_ENDPOINT);
    assert_eq!(parse_telemetry_endpoint(&got).unwrap(), URL);

    // Trailing extension bytes tolerated, same contract as RelayIdentity.
    let mut trailing = from_hex(GOLDEN_TELEMETRY_ENDPOINT);
    trailing.push(0x7f);
    assert_eq!(parse_telemetry_endpoint(&trailing).unwrap(), URL);
}

// --- R42 room control protocol ----------------------------------------------

const GOLDEN_CREATOR_TOKEN: [u8; 16] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const GOLDEN_RESUME_TOKEN_BYTES: [u8; 16] = [
    0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf,
];

fn golden_room_hello_value() -> RoomHello<'static> {
    RoomHello {
        protocol: 1,
        client_kind: ROOM_CLIENT_WEB_BROADCASTER,
        want_caps: 0,
        nickname: "tuhis",
    }
}

fn golden_room_state_dynamic_value() -> RoomState<'static> {
    RoomState {
        flags: ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR,
        caps: 0,
        seq: 7,
        your_id: 1,
        code: "5UP4XW",
        display_name: "",
        creator_token: &GOLDEN_CREATOR_TOKEN,
        key: &[0x1a, 0x2b, 0x3c, 0x4d, 0x5e, 0x6f],
        attachments: vec![RoomAttachment {
            broadcast_id: "ABCDEF".to_string(),
            label: "tuhis",
            live: true,
            viewer_count: 3,
        }],
        participants: vec![RoomParticipant {
            id: 1,
            kind: ROOM_CLIENT_WEB_BROADCASTER,
            flags: ROOM_PARTICIPANT_FLAG_STREAMING,
            nickname: "tuhis",
            identity: "",
        }],
    }
}

fn golden_room_state_static_value() -> RoomState<'static> {
    RoomState {
        flags: ROOM_STATE_FLAG_ATTACH_OK,
        your_id: 2,
        code: "TuhisRoom",
        display_name: "Tuhis' room",
        participants: vec![RoomParticipant {
            id: 2,
            kind: ROOM_CLIENT_WEB_VIEWER,
            nickname: "viewer",
            ..RoomParticipant::default()
        }],
        ..RoomState::default()
    }
}

#[test]
fn golden_room_hello() {
    let mut got = Vec::new();
    append_room_hello(&mut got, &golden_room_hello_value()).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_HELLO);
    let bytes = from_hex(GOLDEN_ROOM_HELLO);
    let h = parse_room_hello(&bytes).unwrap();
    assert_eq!(h, golden_room_hello_value());
}

#[test]
fn golden_room_record() {
    let hello = from_hex(GOLDEN_ROOM_HELLO);
    let mut got = Vec::new();
    append_room_record(&mut got, &hello).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_RECORD);
    assert_eq!(parse_room_record_length(&got).unwrap(), 11);

    assert_eq!(
        parse_room_record_length(&[0, 0]),
        Err(WireError::BadRoomRecord)
    );
    assert_eq!(
        parse_room_record_length(&[0xff, 0xff]),
        Err(WireError::BadRoomRecord)
    );
    assert!(matches!(
        parse_room_record_length(&[0x00]),
        Err(WireError::ShortDatagram { len: 1, need: 2 })
    ));
    assert_eq!(
        append_room_record(&mut Vec::new(), &vec![0; MAX_ROOM_RECORD_SIZE + 1]),
        Err(WireError::BadRoomRecord)
    );
}

#[test]
fn golden_room_state() {
    for (hex, want) in [
        (GOLDEN_ROOM_STATE_DYNAMIC, golden_room_state_dynamic_value()),
        (GOLDEN_ROOM_STATE_STATIC, golden_room_state_static_value()),
    ] {
        let mut got = Vec::new();
        append_room_state(&mut got, &want).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        let s = parse_room_state(&bytes).unwrap();
        assert_eq!(s, want);
    }
}

#[test]
fn golden_room_events() {
    let cases: [(&str, RoomEvent<'_>); 6] = [
        (
            GOLDEN_ROOM_EVENT_JOINED,
            RoomEvent {
                seq: 8,
                kind: ROOM_EVENT_PARTICIPANT_JOINED,
                participant: RoomParticipant {
                    id: 3,
                    kind: ROOM_CLIENT_NATIVE,
                    flags: ROOM_PARTICIPANT_FLAG_STREAMING,
                    nickname: "pc",
                    identity: "",
                },
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_LEFT,
            RoomEvent {
                seq: 9,
                kind: ROOM_EVENT_PARTICIPANT_LEFT,
                participant: RoomParticipant {
                    id: 3,
                    ..RoomParticipant::default()
                },
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_ATTACHMENT_UPDATED,
            RoomEvent {
                seq: 13,
                kind: ROOM_EVENT_ATTACHMENT_UPDATED,
                attachment: RoomAttachment {
                    broadcast_id: "ABCDEF".to_string(),
                    label: "tuhis",
                    live: false,
                    viewer_count: 12,
                },
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_ATTACHMENT_REMOVED,
            RoomEvent {
                seq: 10,
                kind: ROOM_EVENT_ATTACHMENT_REMOVED,
                attachment: RoomAttachment {
                    broadcast_id: "ABCDEF".to_string(),
                    ..RoomAttachment::default()
                },
                reason: ROOM_DETACH_REASON_EXPIRED,
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_ENDING,
            RoomEvent {
                seq: 11,
                kind: ROOM_EVENT_ROOM_ENDING,
                reason: ROOM_END_REASON_CREATOR,
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_REJECTED,
            RoomEvent {
                seq: 12,
                kind: ROOM_EVENT_COMMAND_REJECTED,
                command: ROOM_COMMAND_ATTACH,
                reason: ROOM_REJECT_LIMIT,
                message: "room full",
                ..RoomEvent::default()
            },
        ),
    ];
    for (hex, want) in cases {
        let mut got = Vec::new();
        append_room_event(&mut got, &want).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        let e = parse_room_event(&bytes).unwrap();
        assert_eq!(e, want);
    }
}

#[test]
fn golden_room_commands() {
    let cases: [(&str, RoomCommand<'_>); 6] = [
        (
            GOLDEN_ROOM_COMMAND_ATTACH,
            RoomCommand {
                kind: ROOM_COMMAND_ATTACH,
                broadcast_id: "ABCDEF".to_string(),
                resume_token: &GOLDEN_RESUME_TOKEN_BYTES,
                label: "tuhis",
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_COMMAND_DETACH,
            RoomCommand {
                kind: ROOM_COMMAND_DETACH,
                broadcast_id: "ABCDEF".to_string(),
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_COMMAND_NICK,
            RoomCommand {
                kind: ROOM_COMMAND_SET_NICKNAME,
                nickname: "tuhis",
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_COMMAND_SECRET,
            RoomCommand {
                kind: ROOM_COMMAND_PRESENT_SECRET,
                secret: "s3cret",
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_COMMAND_END,
            RoomCommand {
                kind: ROOM_COMMAND_END_ROOM,
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_COMMAND_RESYNC,
            RoomCommand {
                kind: ROOM_COMMAND_RESYNC,
                ..RoomCommand::default()
            },
        ),
    ];
    for (hex, want) in cases {
        let mut got = Vec::new();
        append_room_command(&mut got, &want).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        let c = parse_room_command(&bytes).unwrap();
        assert_eq!(c, want);
    }
}

#[test]
fn present_secret_encodes_1_to_255_bytes() {
    let encode = |secret: &str| {
        append_room_command(
            &mut Vec::new(),
            &RoomCommand {
                kind: ROOM_COMMAND_PRESENT_SECRET,
                secret,
                ..RoomCommand::default()
            },
        )
    };
    assert_eq!(encode(""), Err(WireError::BadRoomCommand));
    assert_eq!(
        encode(&"a".repeat(MAX_ROOM_SECRET_LEN + 1)),
        Err(WireError::BadRoomCommand)
    );
    assert_eq!(encode(&"a".repeat(MAX_ROOM_SECRET_LEN)), Ok(()));
}

// The docs/44 §4.11 reserved ranges: an unknown kind is reported as such
// with the header fields filled in, so a reader can skip the record and a
// relay can answer ROOM_REJECT_UNSUPPORTED.
#[test]
fn room_reserved_kinds_are_distinguishable() {
    assert_eq!(
        parse_room_event(&from_hex("0115000000014041")),
        Err(WireError::UnknownRoomKind { seq: 1, kind: 0x40 })
    );
    // 0x50 is VoiceJoin since R79; 0x5e is still reserved.
    assert_eq!(
        parse_room_command(&from_hex("01165e00")),
        Err(WireError::UnknownRoomKind { seq: 0, kind: 0x5e })
    );
    assert_eq!(
        append_room_event(
            &mut Vec::new(),
            &RoomEvent {
                kind: 0x4f,
                ..RoomEvent::default()
            }
        ),
        Err(WireError::UnknownRoomKind { seq: 0, kind: 0x4f })
    );
    assert_eq!(
        append_room_command(
            &mut Vec::new(),
            &RoomCommand {
                kind: 0x5f,
                ..RoomCommand::default()
            }
        ),
        Err(WireError::UnknownRoomKind { seq: 0, kind: 0x5f })
    );
}

#[test]
fn room_parsers_reject() {
    let hello = from_hex(GOLDEN_ROOM_HELLO);
    // Trailing bytes are a framing error on strict messages.
    let mut trailing = hello.clone();
    trailing.push(0x00);
    assert_eq!(parse_room_hello(&trailing), Err(WireError::BadRoomHello));
    for (idx, val) in [
        (2, 2u8),  // protocol
        (3, 3),    // client kind
        (4, 0x10), // reserved cap bit (0x04 camera since R89, 0x08 ask since R97)
        (5, 0x20), // nick overrun
        (6, 0xff), // invalid UTF-8
    ] {
        let mut bad = hello.clone();
        bad[idx] = val;
        assert_eq!(
            parse_room_hello(&bad),
            Err(WireError::BadRoomHello),
            "hello byte {idx} = {val:#04x}"
        );
    }
    let long_nick = "a".repeat(MAX_ROOM_NICKNAME_LEN + 1);
    assert_eq!(
        append_room_hello(
            &mut Vec::new(),
            &RoomHello {
                protocol: 1,
                nickname: &long_nick,
                ..RoomHello::default()
            }
        ),
        Err(WireError::BadRoomHello)
    );

    let state = from_hex(GOLDEN_ROOM_STATE_DYNAMIC);
    for (idx, val) in [
        (2, 0x08u8), // reserved state flag
        (3, 0x10),   // reserved cap (0x04 camera since R89, 0x08 ask since R97)
        (17, 0x05),  // mis-frames the token length (neither 0 nor 16)
    ] {
        let mut bad = state.clone();
        bad[idx] = val;
        assert_eq!(
            parse_room_state(&bad),
            Err(WireError::BadRoomState),
            "state byte {idx} = {val:#04x}"
        );
    }
    assert_eq!(
        parse_room_state(&state[..state.len() - 1]),
        Err(WireError::BadRoomState)
    );
    assert_eq!(
        append_room_state(
            &mut Vec::new(),
            &RoomState {
                code: "x",
                creator_token: &[1],
                ..RoomState::default()
            }
        ),
        Err(WireError::BadRoomState)
    );
    assert_eq!(
        append_room_state(&mut Vec::new(), &RoomState::default()),
        Err(WireError::BadRoomState)
    );
    assert_eq!(
        append_room_state(
            &mut Vec::new(),
            &RoomState {
                code: "x",
                attachments: vec![RoomAttachment {
                    broadcast_id: "0OIL11".to_string(),
                    ..RoomAttachment::default()
                }],
                ..RoomState::default()
            }
        ),
        Err(WireError::BadRoomState)
    );
    assert_eq!(
        append_room_state(
            &mut Vec::new(),
            &RoomState {
                code: "x",
                participants: vec![RoomParticipant {
                    flags: 0x80,
                    ..RoomParticipant::default()
                }],
                ..RoomState::default()
            }
        ),
        Err(WireError::BadRoomState)
    );

    let ev = from_hex(GOLDEN_ROOM_EVENT_JOINED);
    let mut trailing = ev.clone();
    trailing.push(0);
    assert_eq!(parse_room_event(&trailing), Err(WireError::BadRoomEvent));
    assert!(matches!(
        parse_room_event(&ev[..6]),
        Err(WireError::ShortDatagram { len: 6, need: 7 })
    ));

    let cmd = from_hex(GOLDEN_ROOM_COMMAND_ATTACH);
    let mut bad = cmd.clone();
    bad[10] = 0x0f; // token length 15
    assert_eq!(parse_room_command(&bad), Err(WireError::BadRoomCommand));
    assert_eq!(
        append_room_command(
            &mut Vec::new(),
            &RoomCommand {
                kind: ROOM_COMMAND_ATTACH,
                broadcast_id: "ABCDEF".to_string(),
                resume_token: &[1],
                ..RoomCommand::default()
            }
        ),
        Err(WireError::BadRoomCommand)
    );
    // Broadcast IDs normalize on parse: a lower-case ID on the wire is
    // accepted and returned upper-case, so the relay never compares raw.
    let lower_bytes = from_hex(concat!("0116", "02", "06616263646566"));
    let lower = parse_room_command(&lower_bytes).unwrap();
    assert_eq!(lower.broadcast_id, "ABCDEF");
    assert_eq!(
        parse_room_command(&from_hex(concat!("0116", "02", "06304f494c3131"))),
        Err(WireError::BadRoomCommand)
    );
    assert_eq!(
        parse_room_command(&from_hex("011604ff")),
        Err(WireError::BadRoomCommand)
    );
}

// The constants the engine's chunking, buffering and refusal limits are built
// on. A change to any of these is a protocol change, not a tuning knob —
// update the relay, both native broadcasters and the viewer together.
#[test]
fn wire_constants_are_pinned() {
    assert_eq!(VERSION, 0x01);
    assert_eq!(TYPE_VIDEO_CHUNK, 0x01);
    assert_eq!(TYPE_DECODER_CONFIG, 0x02);
    assert_eq!(TYPE_BROADCAST_ANNOUNCE, 0x03);
    assert_eq!(TYPE_STREAM_FRAME, 0x04);
    assert_eq!(TYPE_TIME_SYNC, 0x05);
    assert_eq!(TYPE_CLOCK_MAPPING, 0x06);
    assert_eq!(TYPE_AUDIO_FRAME, 0x07);
    assert_eq!(TYPE_AUDIO_CONFIG, 0x08);
    assert_eq!(TYPE_RESUME_TOKEN, 0x09);
    assert_eq!(TYPE_RELIABLE_CARRIER, 0x0A);
    assert_eq!(TYPE_VIEWER_COUNT, 0x0B);
    assert_eq!(TYPE_DELIVERY_ACK, 0x0C);
    assert_eq!(TYPE_TELEMETRY_HELLO, 0x0D);
    assert_eq!(TYPE_PARITY_CHUNK, 0x0E);
    assert_eq!(TYPE_RELAY_CAPABILITIES, 0x0F);
    assert_eq!(TYPE_STRIPE_STATE, 0x10);
    assert_eq!(TYPE_RELAY_IDENTITY, 0x11);
    assert_eq!(TYPE_TELEMETRY_ENDPOINT, 0x12);
    assert_eq!(TYPE_ROOM_HELLO, 0x13);
    assert_eq!(TYPE_ROOM_STATE, 0x14);
    assert_eq!(TYPE_ROOM_EVENT, 0x15);
    assert_eq!(TYPE_ROOM_COMMAND, 0x16);
    assert_eq!(TYPE_SESSION_CLOSING, 0x17);
    assert_eq!(SESSION_CLOSING_SIZE, 6);

    assert_eq!(MAX_DATAGRAM_SIZE, 1200);
    assert_eq!(VIDEO_CHUNK_HEADER_SIZE, 20);
    assert_eq!(MAX_CHUNK_PAYLOAD, 1180);
    assert_eq!(MAX_CHUNK_COUNT, 3000);
    assert_eq!(STREAM_FRAME_HEADER_SIZE, 24);
    assert_eq!(MAX_KEYFRAME_BYTES, 8 << 20);
    assert_eq!(TIME_SYNC_SIZE, 18);
    assert_eq!(CLOCK_MAPPING_SIZE, 10);
    assert_eq!(VIEWER_COUNT_SIZE, 6);
    assert_eq!(CARRIER_PROLOGUE_SIZE, 2);
    assert_eq!(CARRIER_RECORD_HEADER_SIZE, 2);
    assert_eq!(AUDIO_FRAME_HEADER_SIZE, 16);
    assert_eq!(MAX_AUDIO_PAYLOAD, 1184);
    assert_eq!(TELEMETRY_HELLO_SIZE, 35);
    assert_eq!(TELEMETRY_SESSION_TOKEN_SIZE, 24);
    assert_eq!(TELEMETRY_BROADCAST_KEY_SIZE, 6);
    assert_eq!(DELIVERY_ACK_SIZE, 5);
    assert_eq!(PARITY_CHUNK_HEADER_SIZE, 13);
    assert_eq!(MAX_PARITY_SYMBOLS, 2);
    assert_eq!(MAX_PARITY_DATA_CHUNKS, 255);
    assert_eq!(RELAY_CAPABILITIES_SIZE, 5);
    assert_eq!(STRIPE_STATE_SIZE, 5);
    assert_eq!(MAX_RELAY_IDENTITY_VERSION_LEN, 32);
    assert_eq!(MAX_RELAY_IDENTITY_NAME_LEN, 64);
    assert_eq!(MAX_TELEMETRY_ENDPOINT_URL_LEN, 512);
    assert_eq!(MAX_STRIPE_LEGS, 4);
    assert_eq!(CAP_PARITY_CHUNKS, 1 << 0);
    assert_eq!(CAP_STRIPED_DELIVERY, 1 << 1);
    assert_eq!(CAP_UPLINK_CARRIERS, 1 << 2);
    assert_eq!(ROOM_PROTOCOL_VERSION, 1);
    assert_eq!(ROOM_RECORD_HEADER_SIZE, 2);
    assert_eq!(MAX_ROOM_RECORD_SIZE, 16384);
    assert_eq!(MAX_ROOM_NICKNAME_LEN, 32);
    assert_eq!(MAX_ROOM_CODE_LEN, 32);
    assert_eq!(MAX_ROOM_DISPLAY_NAME_LEN, 64);
    assert_eq!(MAX_ROOM_LABEL_LEN, 32);
    assert_eq!(MAX_ROOM_IDENTITY_LEN, 64);
    assert_eq!(MAX_ROOM_REJECT_MESSAGE_LEN, 128);
    assert_eq!(ROOM_CREATOR_TOKEN_SIZE, 16);
    assert_eq!(ROOM_KEY_SIZE, 6);
    assert_eq!(RESUME_TOKEN_SIZE, 16);
    assert_eq!(BROADCAST_ID_LENGTH, 6);

    assert_eq!(CLOSE_CODE_BROADCAST_ENDED, 4000);
    assert_eq!(CLOSE_CODE_SUBSCRIBER_UNRESPONSIVE, 4001);
    assert_eq!(CLOSE_CODE_SERVER_DRAINING, 4002);
    assert_eq!(CLOSE_CODE_ORIGIN_MOVED, 4003);
    assert_eq!(CLOSE_CODE_PUBLISHER_SUPERSEDED, 4004);
    assert_eq!(CLOSE_CODE_STRIPE_LEG_ORPHANED, 4005);
    assert_eq!(CLOSE_CODE_TERMINATED_BY_OPERATOR, 4006);
    assert_eq!(CLOSE_CODE_ROOM_ENDED, 4007);

    assert_eq!(BROADCAST_ID_ALPHABET, "23456789ABCDEFGHJKMNPQRSTUVWXYZ");
    assert_eq!(BROADCAST_ID_ALPHABET.len(), 31);
}

// --- R74 PoP relays (docs/76 §9) ---------------------------------------------
// LocalRelayInfo (0x18) and LocalRelayOffer (0x19), byte-identical to
// gawk-server/wire/localrelay_test.go — restated, never imported.

// A: a linked PoP whose broadcaster is on the party wall.
const GOLDEN_LOCAL_RELAY_INFO_LINKED: &str = concat!(
    "01180003",
    "0d417373656d626c792032303236",
    "1468747470733a2f2f6761776b2e696f696f2e6669",
    "0d617373656d626c792d32303236"
);
// B: a standalone PoP (state 0, no origin, no wall).
const GOLDEN_LOCAL_RELAY_INFO_STANDALONE: &str = "011800000d417373656d626c7920323032360000";
// The offer: handle 6f1c2d3e-…, "Assembly 2026", 3600 s, two candidates.
const GOLDEN_LOCAL_RELAY_OFFER: &str = concat!(
    "011900",
    "2436663163326433652d346135622d346336642d386537662d303132333435363738396162",
    "0d417373656d626c792032303236",
    "00000e10",
    "02",
    "002668747470733a2f2f702d376b326d39782e706f702e6761776b2e696f696f2e66693a34343333",
    "00",
    "001968747470733a2f2f3139322e3136382e312e32303a34343333",
    "02",
    "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f"
);
// R74: SessionClosing for 4012 PopUplinkFull (closing_test.go
// goldenSessionClosingPopUplinkFullHex).
const GOLDEN_SESSION_CLOSING_POP_UPLINK_FULL: &str = "011700000fac";
// R78 (docs/79 §5): SessionClosing for 4014 BroadcasterStopped
// (closing_test.go goldenSessionClosingBroadcasterStoppedHex).
const GOLDEN_SESSION_CLOSING_BROADCASTER_STOPPED: &str = "011700000fae";
// R33 (docs/83 D3): SessionClosing for 4017 PublishMinted (closing_test.go
// goldenSessionClosingPublishMintedHex).
const GOLDEN_SESSION_CLOSING_PUBLISH_MINTED: &str = "011700000fb1";
// SessionClosing for 4018 BroadcastFull / 4019 RelayFull, the relay's
// capacity refusals of a viewer (closing_test.go
// goldenSessionClosingBroadcastFullHex / goldenSessionClosingRelayFullHex).
const GOLDEN_SESSION_CLOSING_BROADCAST_FULL: &str = "011700000fb2";
const GOLDEN_SESSION_CLOSING_RELAY_FULL: &str = "011700000fb3";

const LOCAL_RELAY_H1: [u8; 32] = {
    let mut h = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        h[i] = i as u8;
        i += 1;
    }
    h
};
const LOCAL_RELAY_H2: [u8; 32] = {
    let mut h = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        h[i] = 0x20 + i as u8;
        i += 1;
    }
    h
};

fn golden_local_relay_info_linked() -> LocalRelayInfo<'static> {
    LocalRelayInfo {
        linked: true,
        on_wall: true,
        name: "Assembly 2026",
        home_origin: "https://gawk.ioio.fi",
        wall_code: "assembly-2026",
    }
}

fn golden_offer() -> LocalRelayOffer<'static> {
    LocalRelayOffer {
        handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab",
        name: "Assembly 2026",
        validity: 3600,
        candidates: vec![
            LocalRelayCandidate {
                url: "https://p-7k2m9x.pop.gawk.ioio.fi:4433",
                hashes: vec![],
            },
            LocalRelayCandidate {
                url: "https://192.168.1.20:4433",
                hashes: vec![&LOCAL_RELAY_H1, &LOCAL_RELAY_H2],
            },
        ],
    }
}

#[test]
fn golden_local_relay_info() {
    let standalone = LocalRelayInfo {
        name: "Assembly 2026",
        ..Default::default()
    };
    for (hex, msg) in [
        (
            GOLDEN_LOCAL_RELAY_INFO_LINKED,
            golden_local_relay_info_linked(),
        ),
        (GOLDEN_LOCAL_RELAY_INFO_STANDALONE, standalone),
    ] {
        let mut got = Vec::new();
        msg.encode(&mut got).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(LocalRelayInfo::parse(&bytes).unwrap(), msg);
        // The free-function spelling is the same code.
        assert_eq!(parse_local_relay_info(&bytes).unwrap(), msg);
    }
}

#[test]
fn local_relay_info_tolerates_trailing_bytes_and_unknown_state() {
    let bytes = from_hex(&format!("{GOLDEN_LOCAL_RELAY_INFO_LINKED}a1b2c3"));
    assert_eq!(
        LocalRelayInfo::parse(&bytes).unwrap(),
        golden_local_relay_info_linked()
    );
    let mut b = from_hex(GOLDEN_LOCAL_RELAY_INFO_STANDALONE);
    b[3] = 0xfd;
    let info = LocalRelayInfo::parse(&b).unwrap();
    assert!(info.linked && !info.on_wall);
}

#[test]
fn local_relay_info_origin_rule() {
    let ok = [
        "",
        "https://gawk.ioio.fi",
        "https://gawk.ioio.fi:8443",
        "https://192.168.1.20:4433",
        "https://[fd00::1]:4433",
        "https://a",
        "https://a:65535",
        "http://localhost",
        "http://localhost:5173",
        "http://127.0.0.1",
        "http://127.0.0.1:4480",
    ];
    for o in ok {
        let msg = LocalRelayInfo {
            linked: !o.is_empty(),
            name: "x",
            home_origin: o,
            ..Default::default()
        };
        let mut b = Vec::new();
        msg.encode(&mut b).unwrap_or_else(|e| panic!("{o:?}: {e}"));
        assert_eq!(LocalRelayInfo::parse(&b).unwrap().home_origin, o);
    }
    let long = format!("https://{}", "a".repeat(MAX_LOCAL_RELAY_ORIGIN_LEN));
    let bad = [
        "https://gawk.ioio.fi/",
        "https://gawk.ioio.fi/app",
        "https://gawk.ioio.fi?x=1",
        "https://gawk.ioio.fi#f",
        "https://user@gawk.ioio.fi",
        "https://",
        "http://gawk.ioio.fi",
        "http://localhost.evil.example",
        "http://192.168.1.20",
        "ws://gawk.ioio.fi",
        "gawk.ioio.fi",
        "https://gawk.ioio.fi:notaport",
        "https://gawk ioio.fi",
        "https://gawk.ioio.fi\x7f",
        "https://a:0",
        "https://a:65536",
        "https://a:",
        "https://a:123456",
        "https://a::1",
        "https://[]",
        "https://[::1",
        "https://[::1]x",
        "https://[[::1]",
        "https://a]",
        "HTTPS://gawk.ioio.fi",
        long.as_str(),
    ];
    for o in bad {
        let msg = LocalRelayInfo {
            linked: true,
            name: "x",
            home_origin: o,
            ..Default::default()
        };
        assert_eq!(
            msg.encode(&mut Vec::new()),
            Err(WireError::BadLocalRelayInfo),
            "{o:?}"
        );
        if o.len() > 255 {
            continue;
        }
        let mut b = vec![0x01, 0x18, 0, 0, 0, o.len() as u8];
        b.extend_from_slice(o.as_bytes());
        b.push(0);
        assert_eq!(
            LocalRelayInfo::parse(&b),
            Err(WireError::BadLocalRelayInfo),
            "{o:?}"
        );
    }
}

#[test]
fn local_relay_info_rejects() {
    let long_name = "a".repeat(MAX_RELAY_IDENTITY_NAME_LEN + 1);
    let long_wall = "a".repeat(MAX_ROOM_CODE_LEN + 1);
    for msg in [
        LocalRelayInfo {
            name: &long_name,
            ..Default::default()
        },
        LocalRelayInfo {
            wall_code: &long_wall,
            ..Default::default()
        },
    ] {
        assert_eq!(
            msg.encode(&mut Vec::new()),
            Err(WireError::BadLocalRelayInfo)
        );
    }

    let golden = from_hex(GOLDEN_LOCAL_RELAY_INFO_STANDALONE);
    let n = golden.len();
    let with = |at: usize, v: u8| {
        let mut b = golden.clone();
        b[at] = v;
        b
    };
    let cat = |a: &[u8], b: &[u8]| [a, b].concat();
    let mut name65 = vec![1, 0x18, 0, 0, 65];
    name65.extend(std::iter::repeat_n(b'a', 65));
    name65.extend([0, 0]);
    let mut wall33 = vec![33u8];
    wall33.extend(std::iter::repeat_n(b'a', 33));
    let cases: Vec<(Vec<u8>, WireError)> = vec![
        (vec![], WireError::ShortDatagram { len: 0, need: 7 }),
        (
            golden[..6].to_vec(),
            WireError::ShortDatagram { len: 6, need: 7 },
        ),
        (with(0, 2), WireError::BadVersion(2)),
        (
            with(1, TYPE_RELAY_IDENTITY),
            WireError::BadType {
                got: TYPE_RELAY_IDENTITY,
                want: TYPE_LOCAL_RELAY_INFO,
            },
        ),
        (with(2, 0x01), WireError::BadLocalRelayInfo),
        (with(4, 0x30), WireError::BadLocalRelayInfo),
        (name65, WireError::BadLocalRelayInfo),
        (
            vec![1, 0x18, 0, 0, 1, 0xff, 0, 0],
            WireError::BadLocalRelayInfo,
        ),
        (golden[..n - 2].to_vec(), WireError::BadLocalRelayInfo),
        (golden[..n - 1].to_vec(), WireError::BadLocalRelayInfo),
        (with(n - 1, 5), WireError::BadLocalRelayInfo),
        (cat(&golden[..n - 1], &wall33), WireError::BadLocalRelayInfo),
        (
            cat(&golden[..n - 1], &[1, 0xc3]),
            WireError::BadLocalRelayInfo,
        ),
    ];
    for (b, want) in cases {
        assert_eq!(LocalRelayInfo::parse(&b), Err(want), "{}", to_hex(&b));
    }
}

#[test]
fn golden_local_relay_offer() {
    let mut got = Vec::new();
    golden_offer().encode(&mut got).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_LOCAL_RELAY_OFFER);
    let bytes = from_hex(GOLDEN_LOCAL_RELAY_OFFER);
    assert_eq!(LocalRelayOffer::parse(&bytes).unwrap(), golden_offer());
    assert_eq!(parse_local_relay_offer(&bytes).unwrap(), golden_offer());
    let trailing = from_hex(&format!("{GOLDEN_LOCAL_RELAY_OFFER}a1b2c3"));
    assert_eq!(LocalRelayOffer::parse(&trailing).unwrap(), golden_offer());
}

#[test]
fn local_relay_url_rule() {
    let ok = [
        "https://a",
        "https://p-7k2m9x.pop.gawk.ioio.fi:4433",
        "https://192.168.1.20:4433",
        "https://[fd00::1]:4433",
        "https://a.example/some/path",
        "https://a.example/",
    ];
    let long = format!("https://a.example/{}", "a".repeat(MAX_LOCAL_RELAY_URL_LEN));
    let bad = [
        "",
        "https://",
        "https:///path",
        "http://a.example",
        "HTTPS://a.example",
        "//a.example",
        "https://a.example?q",
        "https://a.example/p?q=1",
        "https://a.example/#f",
        "https://u@a.example",
        "https://a.example:0",
        "https://a.example:65536",
        "https://a.example:/p",
        "https://a.example:44x3",
        "https://[fd00::1",
        "https://[fd00::1]:",
        "https://a b",
        "https://a\x00",
        "https://\u{e9}.example",
        long.as_str(),
    ];
    let offer_with = |url| LocalRelayOffer {
        candidates: vec![LocalRelayCandidate {
            url,
            hashes: vec![],
        }],
        ..golden_offer()
    };
    for u in ok {
        let mut b = Vec::new();
        offer_with(u)
            .encode(&mut b)
            .unwrap_or_else(|e| panic!("{u:?}: {e}"));
        assert_eq!(LocalRelayOffer::parse(&b).unwrap().candidates[0].url, u);
    }
    for u in bad {
        assert_eq!(
            offer_with(u).encode(&mut Vec::new()),
            Err(WireError::BadLocalRelayOffer),
            "{u:?}"
        );
    }
}

#[test]
fn local_relay_offer_rejects_on_encode() {
    let g = golden_offer;
    let h = [0u8; 32];
    let long_handle = "a".repeat(MAX_LOCAL_RELAY_HANDLE_LEN + 1);
    let long_name = "a".repeat(MAX_RELAY_IDENTITY_NAME_LEN + 1);
    let bad = [
        LocalRelayOffer { handle: "", ..g() },
        LocalRelayOffer {
            handle: &long_handle,
            ..g()
        },
        LocalRelayOffer {
            handle: "a\x01b",
            ..g()
        },
        LocalRelayOffer {
            name: &long_name,
            ..g()
        },
        LocalRelayOffer { validity: 0, ..g() },
        LocalRelayOffer {
            candidates: vec![],
            ..g()
        },
        LocalRelayOffer {
            candidates: (0..5)
                .map(|_| LocalRelayCandidate {
                    url: "https://a.example",
                    hashes: vec![],
                })
                .collect(),
            ..g()
        },
        LocalRelayOffer {
            candidates: vec![LocalRelayCandidate {
                url: "https://a.example",
                hashes: vec![&h, &h, &h],
            }],
            ..g()
        },
    ];
    for o in bad {
        assert_eq!(
            o.encode(&mut Vec::new()),
            Err(WireError::BadLocalRelayOffer),
            "{o:?}"
        );
    }
}

#[test]
fn local_relay_offer_rejects_on_parse() {
    let golden = from_hex(GOLDEN_LOCAL_RELAY_OFFER);
    let handle_len_at = 3;
    let name_len_at = handle_len_at + 1 + 36;
    let validity_at = name_len_at + 1 + 13;
    let cand_count_at = validity_at + 4;
    let url1_len_at = cand_count_at + 1;
    let hash1_at = url1_len_at + 2 + 38;
    let url2_len_at = hash1_at + 1;
    let hash2_at = url2_len_at + 2 + 25;
    let set = |at: usize, v: &[u8]| {
        let mut b = golden.clone();
        b[at..at + v.len()].copy_from_slice(v);
        b
    };
    let replace_url1 = |u: &str| {
        let mut b = golden[..url1_len_at].to_vec();
        b.extend((u.len() as u16).to_be_bytes());
        b.extend_from_slice(u.as_bytes());
        b.extend_from_slice(&golden[hash1_at..]);
        b
    };
    let bad = WireError::BadLocalRelayOffer;
    let mut handle65 = vec![1, 0x19, 0, 65];
    handle65.extend(std::iter::repeat_n(b'a', 65));
    handle65.extend_from_slice(&golden[name_len_at..]);
    let mut hash3 = set(hash2_at, &[3]);
    hash3.extend([0u8; 32]);
    let cases: Vec<(Vec<u8>, WireError)> = vec![
        (vec![], WireError::ShortDatagram { len: 0, need: 11 }),
        (
            golden[..3].to_vec(),
            WireError::ShortDatagram { len: 3, need: 11 },
        ),
        (set(0, &[2]), WireError::BadVersion(2)),
        (
            set(1, &[TYPE_LOCAL_RELAY_INFO]),
            WireError::BadType {
                got: TYPE_LOCAL_RELAY_INFO,
                want: TYPE_LOCAL_RELAY_OFFER,
            },
        ),
        (set(2, &[0x80]), bad.clone()),
        (
            [&[1, 0x19, 0, 0][..], &golden[name_len_at..]].concat(),
            bad.clone(),
        ),
        (handle65, bad.clone()),
        (set(handle_len_at + 1, &[0x01]), bad.clone()),
        (set(name_len_at + 1, &[0xff]), bad.clone()),
        (set(validity_at, &[0, 0, 0, 0]), bad.clone()),
        (
            set(cand_count_at, &[0])[..cand_count_at + 1].to_vec(),
            bad.clone(),
        ),
        (set(cand_count_at, &[5]), bad.clone()),
        (set(cand_count_at, &[3]), bad.clone()),
        (set(url1_len_at, &[0, 0]), bad.clone()),
        (set(url1_len_at, &[1, 1]), bad.clone()),
        (golden[..url1_len_at + 10].to_vec(), bad.clone()),
        (
            replace_url1("http://p-7k2m9x.pop.gawk.ioio.fi:4433"),
            bad.clone(),
        ),
        (
            replace_url1("https://p-7k2m9x.pop.gawk.ioio.fi:4433?q"),
            bad.clone(),
        ),
        (
            replace_url1("https://u@p-7k2m9x.pop.gawk.ioio.fi:4433"),
            bad.clone(),
        ),
        (hash3, bad.clone()),
        (golden[..golden.len() - 1].to_vec(), bad.clone()),
        (golden[..hash2_at].to_vec(), bad.clone()),
        (golden[..validity_at + 2].to_vec(), bad.clone()),
    ];
    for (b, want) in cases {
        assert_eq!(LocalRelayOffer::parse(&b), Err(want), "{}", to_hex(&b));
    }
}

#[test]
fn local_relay_offer_maximal_round_trips() {
    let h = [7u8; 32];
    let handle = "h".repeat(MAX_LOCAL_RELAY_HANDLE_LEN);
    let name = "n".repeat(MAX_RELAY_IDENTITY_NAME_LEN);
    let prefix = "https://a.example/";
    let url = format!(
        "{prefix}{}",
        "p".repeat(MAX_LOCAL_RELAY_URL_LEN - prefix.len())
    );
    let o = LocalRelayOffer {
        handle: &handle,
        name: &name,
        validity: u32::MAX,
        candidates: (0..MAX_LOCAL_RELAY_CANDIDATES)
            .map(|_| LocalRelayCandidate {
                url: &url,
                hashes: vec![&h, &h],
            })
            .collect(),
    };
    let mut b = Vec::new();
    o.encode(&mut b).unwrap();
    assert_eq!(LocalRelayOffer::parse(&b).unwrap(), o);
}

#[test]
fn local_relay_parsers_never_panic() {
    for seed in [
        GOLDEN_LOCAL_RELAY_INFO_LINKED,
        GOLDEN_LOCAL_RELAY_INFO_STANDALONE,
        GOLDEN_LOCAL_RELAY_OFFER,
    ] {
        let seed = from_hex(seed);
        for n in 0..=seed.len() {
            let _ = LocalRelayInfo::parse(&seed[..n]);
            let _ = LocalRelayOffer::parse(&seed[..n]);
        }
        for i in 0..seed.len() {
            for v in [0x00, 0x01, 0x7f, 0x80, 0xff] {
                let mut b = seed.clone();
                b[i] = v;
                let _ = LocalRelayInfo::parse(&b);
                let _ = LocalRelayOffer::parse(&b);
            }
        }
    }
}

#[test]
fn golden_session_closing_pop_uplink_full() {
    let mut got = Vec::new();
    append_session_closing(&mut got, CLOSE_CODE_POP_UPLINK_FULL).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_SESSION_CLOSING_POP_UPLINK_FULL);
    assert_eq!(
        parse_session_closing(&from_hex(GOLDEN_SESSION_CLOSING_POP_UPLINK_FULL)).unwrap(),
        4012
    );
}

// R78 (docs/79 D5): the relay tells a viewer the broadcaster stopped in-band
// before the 4014 close, which Chrome rarely surfaces (docs/59).
#[test]
fn golden_session_closing_broadcaster_stopped() {
    let mut got = Vec::new();
    append_session_closing(&mut got, CLOSE_CODE_BROADCASTER_STOPPED).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_SESSION_CLOSING_BROADCASTER_STOPPED);
    assert_eq!(
        parse_session_closing(&from_hex(GOLDEN_SESSION_CLOSING_BROADCASTER_STOPPED)).unwrap(),
        4014
    );
}

// R78 (docs/79 §5): 4014 is pinned by value, and it is NOT terminal for a
// viewer: it shows the ended state and keeps dialling the code (D7).
#[test]
fn r76_broadcaster_stopped_is_pinned_and_not_terminal() {
    assert_eq!(CLOSE_CODE_BROADCASTER_STOPPED, 4014);
    assert!(!terminal_for_viewer(CLOSE_CODE_BROADCASTER_STOPPED));
}

#[test]
fn r74_constants_are_pinned() {
    assert_eq!(TYPE_LOCAL_RELAY_INFO, 0x18);
    assert_eq!(TYPE_LOCAL_RELAY_OFFER, 0x19);
    assert_eq!(LOCAL_RELAY_LINKED, 0x01);
    assert_eq!(LOCAL_RELAY_ON_WALL, 0x02);
    assert_eq!(LOCAL_RELAY_INFO_MIN_SIZE, 7);
    assert_eq!(MAX_LOCAL_RELAY_ORIGIN_LEN, 128);
    assert_eq!(MAX_LOCAL_RELAY_HANDLE_LEN, 64);
    assert_eq!(MAX_LOCAL_RELAY_URL_LEN, 256);
    assert_eq!(MAX_LOCAL_RELAY_CANDIDATES, 4);
    assert_eq!(MAX_LOCAL_RELAY_HASHES, 2);
    assert_eq!(CLOSE_CODE_POP_UPLINK_FULL, 4012);
    assert_eq!(CLOSE_CODE_POP_NO_DEMAND, 4013);
    // 4012 is NOT terminal for a viewer: it retries every 20 s.
    assert!(!terminal_for_viewer(CLOSE_CODE_POP_UPLINK_FULL));
    assert!(!terminal_for_viewer(CLOSE_CODE_POP_NO_DEMAND));
}

// --- R79 room voice (docs/80 D20) --------------------------------------------
// VoiceHello 0x1A, VoiceFrame 0x1B, VoiceState 0x1C, VoiceControl 0x1D and the
// voice room kinds, byte-identical to gawk-server/wire/voice_test.go — the
// same literal pieces, restated, never imported or computed.

// VoiceHello: protocol 1, flags listen-only, ticket 01..05.
const GOLDEN_VOICE_HELLO: &str = concat!("011a", "01", "04", "0005", "0102030405");
// VoiceFrame: not the end, target 0, speaker 7, seq 0x12, payload fcfffe.
const GOLDEN_VOICE_FRAME: &str = concat!("011b", "00", "00", "00000007", "00000012", "fcfffe");
// VoiceFrame terminator: end of transmission, target 2 (direct whisper),
// speaker 0x01020304, seq 0xffffffff, no payload.
const GOLDEN_VOICE_FRAME_END: &str = concat!("011b", "01", "02", "01020304", "ffffffff");
// VoiceState: connected|self-mute, session 42, name "tuhis [web]".
const GOLDEN_VOICE_STATE: &str = concat!("011c", "28", "0000002a", "0b", "7475686973205b7765625d");
// VoiceControl: self-mute|self-deaf.
const GOLDEN_VOICE_CONTROL: &str = "011d03";
// RoomCommand VoiceJoin: no payload.
const GOLDEN_ROOM_COMMAND_VOICE_JOIN: &str = "011650";
// RoomEvent VoiceTicket at seq 7: url "https://v.example/voice" (23 bytes),
// ticket aabb.
const GOLDEN_ROOM_EVENT_VOICE_TICKET: &str = concat!(
    "0115",
    "00000007",
    "50",
    "0017",
    "68747470733a2f2f762e6578616d706c652f766f696365",
    "0002",
    "aabb"
);
// RoomEvent VoiceRosterUpdated at seq 7: available, two entries — session 3,
// native Mumble, self-muted, "bob"; session 9, gawk participant 2, no flags,
// "tuhis [web]".
const GOLDEN_ROOM_EVENT_VOICE_ROSTER: &str = concat!(
    "0115",
    "00000007",
    "51",
    "01",
    "0002",
    "00000003",
    "00",
    "0000",
    "01",
    "03626f62",
    "00000009",
    "01",
    "0002",
    "00",
    "0b7475686973205b7765625d"
);
// RoomEvent VoiceRosterUpdated at seq 7: unavailable, empty.
const GOLDEN_ROOM_EVENT_VOICE_ROSTER_EMPTY: &str = concat!("0115", "00000007", "51", "00", "0000");

// R91 (docs/95 §5.3): RoomEvent VoicePrivacy at seq 7, private and not.
// Byte-identical to gawk-server/wire voice_test.go and wire.test.ts.
const GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE: &str = concat!("0115", "00000007", "52", "01");
const GOLDEN_ROOM_EVENT_VOICE_PRIVACY_OPEN: &str = concat!("0115", "00000007", "52", "00");

// RoomEvent VoiceListening at seq 7 (R91, docs/95 OD15): participants 3 and
// 9 are in voice listen-only, and nobody is.
const GOLDEN_ROOM_EVENT_VOICE_LISTENING: &str =
    concat!("0115", "00000007", "53", "0002", "0003", "0009");
const GOLDEN_ROOM_EVENT_VOICE_LISTENING_EMPTY: &str = concat!("0115", "00000007", "53", "0000");

fn golden_voice_roster() -> Vec<VoiceRosterEntry<'static>> {
    vec![
        VoiceRosterEntry {
            session: 3,
            kind: ROOM_VOICE_KIND_MUMBLE,
            flags: ROOM_VOICE_USER_SELF_MUTE,
            name: "bob",
            ..VoiceRosterEntry::default()
        },
        VoiceRosterEntry {
            session: 9,
            kind: ROOM_VOICE_KIND_GAWK,
            participant_id: 2,
            name: "tuhis [web]",
            ..VoiceRosterEntry::default()
        },
    ]
}

/// A copy of `b` with `b[i] = v` (Go's `patch`).
fn patch(b: &[u8], i: usize, v: u8) -> Vec<u8> {
    let mut out = b.to_vec();
    out[i] = v;
    out
}

fn with_trailing(b: &[u8]) -> Vec<u8> {
    let mut out = b.to_vec();
    out.push(0);
    out
}

#[test]
fn r79_voice_allocations_are_pinned() {
    // The allocation map (docs/80 D20): after LocalRelayOffer, in order.
    assert_eq!(TYPE_VOICE_HELLO, TYPE_LOCAL_RELAY_OFFER + 1);
    assert_eq!(TYPE_VOICE_HELLO, 0x1A);
    assert_eq!(TYPE_VOICE_FRAME, 0x1B);
    assert_eq!(TYPE_VOICE_STATE, 0x1C);
    assert_eq!(TYPE_VOICE_CONTROL, 0x1D);
    assert_eq!(CLOSE_CODE_VOICE_REMOVED, 4015);
    assert_eq!(CLOSE_CODE_VOICE_UNAVAILABLE, 4016);
    assert_eq!(CLOSE_CODE_VOICE_REMOVED, CLOSE_CODE_BROADCASTER_STOPPED + 1);
    assert_eq!(ROOM_COMMAND_VOICE_JOIN, 0x50);
    assert_eq!(ROOM_EVENT_VOICE_TICKET, 0x50);
    assert_eq!(ROOM_EVENT_VOICE_ROSTER_UPDATED, 0x51);
    assert_eq!(ROOM_CAP_VOICE, 0x02);
    assert_eq!(VOICE_PROTOCOL_VERSION, 1);
    assert_eq!(VOICE_FRAME_HEADER_SIZE, 12);
    assert_eq!(
        MAX_VOICE_PAYLOAD,
        MAX_DATAGRAM_SIZE - VOICE_FRAME_HEADER_SIZE
    );
    assert_eq!(MAX_VOICE_PAYLOAD, 1188);
    assert_eq!(MAX_VOICE_TARGET, 31);
    assert_eq!(MAX_VOICE_TICKET_LEN, 512);
    assert_eq!(MAX_VOICE_NAME_LEN, 64);
    assert_eq!(MAX_VOICE_URL_LEN, 512);
    assert_eq!(MAX_VOICE_ROSTER_ENTRIES, 200);
    assert_eq!(VOICE_HELLO_FLAG_SELF_MUTE, 0x01);
    assert_eq!(VOICE_HELLO_FLAG_SELF_DEAF, 0x02);
    assert_eq!(VOICE_HELLO_FLAG_LISTEN_ONLY, 0x04);
    assert_eq!(VOICE_FRAME_FLAG_END, 0x01);
    assert_eq!(VOICE_STATE_FLAG_SERVER_MUTE, 0x01);
    assert_eq!(VOICE_STATE_FLAG_SERVER_DEAF, 0x02);
    assert_eq!(VOICE_STATE_FLAG_SUPPRESSED, 0x04);
    assert_eq!(VOICE_STATE_FLAG_SELF_MUTE, 0x08);
    assert_eq!(VOICE_STATE_FLAG_SELF_DEAF, 0x10);
    assert_eq!(VOICE_STATE_FLAG_CONNECTED, 0x20);
    assert_eq!(VOICE_CONTROL_FLAG_SELF_MUTE, 0x01);
    assert_eq!(VOICE_CONTROL_FLAG_SELF_DEAF, 0x02);
    assert_eq!(ROOM_VOICE_ROSTER_FLAG_AVAILABLE, 0x01);
    assert_eq!(ROOM_VOICE_KIND_MUMBLE, 0);
    assert_eq!(ROOM_VOICE_KIND_GAWK, 1);
    assert_eq!(ROOM_VOICE_USER_SELF_MUTE, 0x01);
    assert_eq!(ROOM_VOICE_USER_SELF_DEAF, 0x02);
    assert_eq!(ROOM_VOICE_USER_MUTE, 0x04);
    assert_eq!(ROOM_VOICE_USER_DEAF, 0x08);
    assert_eq!(ROOM_VOICE_USER_SUPPRESSED, 0x10);
    // Voice closes never reach a viewer session; neither is viewer-terminal.
    assert!(!terminal_for_viewer(CLOSE_CODE_VOICE_REMOVED));
    assert!(!terminal_for_viewer(CLOSE_CODE_VOICE_UNAVAILABLE));
    // The largest roster must fit one room record.
    let name = "x".repeat(MAX_VOICE_NAME_LEN);
    let big: Vec<VoiceRosterEntry<'_>> = (0..MAX_VOICE_ROSTER_ENTRIES)
        .map(|i| VoiceRosterEntry {
            session: i as u32,
            name: &name,
            ..VoiceRosterEntry::default()
        })
        .collect();
    let mut got = Vec::new();
    append_room_event(
        &mut got,
        &RoomEvent {
            kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
            voice_roster: big,
            ..RoomEvent::default()
        },
    )
    .expect("a full roster fits a record");
    assert!(got.len() <= MAX_ROOM_RECORD_SIZE);
}

#[test]
fn golden_voice_hello() {
    let h = VoiceHello {
        protocol: VOICE_PROTOCOL_VERSION,
        flags: VOICE_HELLO_FLAG_LISTEN_ONLY,
        ticket: &[1, 2, 3, 4, 5],
    };
    let mut got = Vec::new();
    append_voice_hello(&mut got, &h).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_VOICE_HELLO);
    let bytes = from_hex(GOLDEN_VOICE_HELLO);
    assert_eq!(parse_voice_hello(&bytes).unwrap(), h);
}

#[test]
fn voice_hello_strict() {
    let good = from_hex(GOLDEN_VOICE_HELLO);
    assert!(matches!(
        parse_voice_hello(&good[..5]),
        Err(WireError::ShortDatagram { len: 5, need: 6 })
    ));
    for (name, msg) in [
        ("bad protocol", patch(&good, 2, 2)),
        ("reserved flag", patch(&good, 3, 0x08)),
        ("zero ticket", from_hex("011a01000000")),
        ("trailing", with_trailing(&good)),
        ("overrun", good[..good.len() - 1].to_vec()),
    ] {
        assert_eq!(
            parse_voice_hello(&msg),
            Err(WireError::BadVoiceHello),
            "{name}"
        );
    }
    let big = vec![0u8; MAX_VOICE_TICKET_LEN + 1];
    for (name, h) in [
        (
            "oversize ticket",
            VoiceHello {
                protocol: 1,
                ticket: &big,
                ..VoiceHello::default()
            },
        ),
        (
            "empty ticket",
            VoiceHello {
                protocol: 1,
                ..VoiceHello::default()
            },
        ),
        (
            "reserved flag",
            VoiceHello {
                protocol: 1,
                flags: 0x80,
                ticket: &[1],
            },
        ),
        (
            "bad protocol",
            VoiceHello {
                protocol: 9,
                ticket: &[1],
                ..VoiceHello::default()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_voice_hello(&mut dst, &h),
            Err(WireError::BadVoiceHello),
            "{name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
}

#[test]
fn golden_voice_frame() {
    for (hex, h, payload) in [
        (
            GOLDEN_VOICE_FRAME,
            VoiceFrameHeader {
                speaker: 7,
                seq: 0x12,
                ..VoiceFrameHeader::default()
            },
            &[0xfc, 0xff, 0xfe][..],
        ),
        (
            GOLDEN_VOICE_FRAME_END,
            VoiceFrameHeader {
                end: true,
                target: 2,
                speaker: 0x0102_0304,
                seq: 0xffff_ffff,
            },
            &[][..],
        ),
    ] {
        let mut got = Vec::new();
        append_voice_frame(&mut got, &h, payload).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        let (ph, pp) = parse_voice_frame(&bytes).unwrap();
        assert_eq!(ph, h);
        assert_eq!(pp, payload);
    }
}

#[test]
fn voice_frame_strict() {
    let good = from_hex(GOLDEN_VOICE_FRAME);
    assert!(matches!(
        parse_voice_frame(&good[..11]),
        Err(WireError::ShortDatagram { len: 11, need: 12 })
    ));
    assert!(matches!(
        parse_voice_frame(&patch(&good, 1, TYPE_AUDIO_FRAME)),
        Err(WireError::BadType { .. })
    ));
    for (name, msg) in [
        ("reserved flag", patch(&good, 2, 0x02)),
        ("target", patch(&good, 3, 32)),
        ("empty, not end", good[..VOICE_FRAME_HEADER_SIZE].to_vec()),
    ] {
        assert_eq!(
            parse_voice_frame(&msg),
            Err(WireError::BadVoiceFrame),
            "{name}"
        );
    }
    let zero = VoiceFrameHeader::default();
    assert_eq!(
        append_voice_frame(&mut Vec::new(), &zero, &[]),
        Err(WireError::BadVoiceFrame),
        "empty, not end"
    );
    assert_eq!(
        append_voice_frame(&mut Vec::new(), &zero, &vec![0; MAX_VOICE_PAYLOAD + 1]),
        Err(WireError::BadVoiceFrame),
        "oversize"
    );
    assert_eq!(
        append_voice_frame(
            &mut Vec::new(),
            &VoiceFrameHeader { target: 32, ..zero },
            &[1]
        ),
        Err(WireError::BadVoiceFrame),
        "target"
    );
    let mut full = Vec::new();
    append_voice_frame(&mut full, &zero, &vec![0; MAX_VOICE_PAYLOAD]).unwrap();
    assert_eq!(
        full.len(),
        MAX_DATAGRAM_SIZE,
        "a full frame is one datagram"
    );
}

#[test]
fn golden_voice_state() {
    let s = VoiceState {
        flags: VOICE_STATE_FLAG_CONNECTED | VOICE_STATE_FLAG_SELF_MUTE,
        session: 42,
        name: "tuhis [web]",
    };
    let mut got = Vec::new();
    append_voice_state(&mut got, &s).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_VOICE_STATE);
    let want = from_hex(GOLDEN_VOICE_STATE);
    assert_eq!(parse_voice_state(&want).unwrap(), s);
    let mut bad_utf8 = from_hex("011c000000000201");
    bad_utf8.push(0xff);
    for (name, msg) in [
        ("reserved flag", patch(&want, 2, 0x40)),
        ("trailing", with_trailing(&want)),
        ("truncated", want[..want.len() - 1].to_vec()),
        ("bad utf8", bad_utf8),
    ] {
        assert_eq!(
            parse_voice_state(&msg),
            Err(WireError::BadVoiceState),
            "{name}"
        );
    }
    assert_eq!(
        append_voice_state(
            &mut Vec::new(),
            &VoiceState {
                flags: 0x80,
                ..VoiceState::default()
            }
        ),
        Err(WireError::BadVoiceState),
        "reserved flag"
    );
    let long = "x".repeat(MAX_VOICE_NAME_LEN + 1);
    let mut dst = Vec::new();
    assert_eq!(
        append_voice_state(
            &mut dst,
            &VoiceState {
                name: &long,
                ..VoiceState::default()
            }
        ),
        Err(WireError::BadVoiceState),
        "long name"
    );
    assert!(dst.is_empty(), "a failed append leaves dst untouched");
}

#[test]
fn golden_voice_control() {
    let mut got = Vec::new();
    append_voice_control(
        &mut got,
        VOICE_CONTROL_FLAG_SELF_MUTE | VOICE_CONTROL_FLAG_SELF_DEAF,
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_VOICE_CONTROL);
    assert_eq!(
        parse_voice_control(&from_hex(GOLDEN_VOICE_CONTROL)).unwrap(),
        3
    );
    for (name, hex) in [("reserved", "011d04"), ("trailing", "011d0100")] {
        assert_eq!(
            parse_voice_control(&from_hex(hex)),
            Err(WireError::BadVoiceControl),
            "{name}"
        );
    }
    assert!(matches!(
        parse_voice_control(&from_hex("011d")),
        Err(WireError::ShortDatagram { len: 2, need: 3 })
    ));
    assert_eq!(
        append_voice_control(&mut Vec::new(), 0x04),
        Err(WireError::BadVoiceControl)
    );
}

#[test]
fn golden_room_command_voice_join() {
    let want = RoomCommand {
        kind: ROOM_COMMAND_VOICE_JOIN,
        ..RoomCommand::default()
    };
    let mut got = Vec::new();
    append_room_command(&mut got, &want).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_COMMAND_VOICE_JOIN);
    assert_eq!(
        parse_room_command(&from_hex(GOLDEN_ROOM_COMMAND_VOICE_JOIN)).unwrap(),
        want
    );
    assert_eq!(
        parse_room_command(&from_hex("01165000")),
        Err(WireError::BadRoomCommand),
        "trailing byte"
    );
    // The rest of the voice range is still unknown, so a relay answers it
    // Unsupported.
    assert_eq!(
        parse_room_command(&from_hex("011651")),
        Err(WireError::UnknownRoomKind { seq: 0, kind: 0x51 })
    );
}

#[test]
fn golden_room_event_voice_ticket() {
    let ev = RoomEvent {
        seq: 7,
        kind: ROOM_EVENT_VOICE_TICKET,
        voice_url: "https://v.example/voice",
        voice_ticket: &[0xaa, 0xbb],
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &ev).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_EVENT_VOICE_TICKET);
    let want = from_hex(GOLDEN_ROOM_EVENT_VOICE_TICKET);
    assert_eq!(parse_room_event(&want).unwrap(), ev);
    for (name, msg) in [
        (
            "empty url",
            from_hex(concat!("011500000007500000", "0002aabb")),
        ),
        (
            "empty ticket",
            from_hex(concat!("01150000000750", "000168", "0000")),
        ),
        // Rust carries the URL as &str, so invalid UTF-8 is refused (as Go).
        (
            "bad utf8 url",
            from_hex(concat!("01150000000750", "0001ff", "0002aabb")),
        ),
        ("overrun", want[..want.len() - 1].to_vec()),
        ("trailing", with_trailing(&want)),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    let big = vec![1u8; MAX_VOICE_TICKET_LEN + 1];
    let long_url = "h".repeat(MAX_VOICE_URL_LEN + 1);
    for (name, e) in [
        (
            "append empty url",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_TICKET,
                voice_ticket: &[1],
                ..RoomEvent::default()
            },
        ),
        (
            "append empty ticket",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_TICKET,
                voice_url: "https://x",
                ..RoomEvent::default()
            },
        ),
        (
            "append oversize ticket",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_TICKET,
                voice_url: "https://x",
                voice_ticket: &big,
                ..RoomEvent::default()
            },
        ),
        (
            "append long url",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_TICKET,
                voice_url: &long_url,
                voice_ticket: &[1],
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
}

#[test]
fn golden_room_event_voice_roster() {
    for (hex, ev) in [
        (
            GOLDEN_ROOM_EVENT_VOICE_ROSTER,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_flags: ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
                voice_roster: golden_voice_roster(),
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_VOICE_ROSTER_EMPTY,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_event(&bytes).unwrap(), ev);
    }
    let good = from_hex(GOLDEN_ROOM_EVENT_VOICE_ROSTER);
    for (name, msg) in [
        ("reserved roster flag", patch(&good, 7, 0x02)),
        ("bad kind", patch(&good, 14, 2)),
        ("reserved user flag", patch(&good, 17, 0x20)),
        ("overrun", good[..good.len() - 1].to_vec()),
        ("trailing", with_trailing(&good)),
        ("too many", from_hex("0115000000075101ffff")),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    let long = "x".repeat(MAX_VOICE_NAME_LEN + 1);
    for (name, e) in [
        (
            "reserved roster flag",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_flags: 0x02,
                ..RoomEvent::default()
            },
        ),
        (
            "bad kind",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_roster: vec![VoiceRosterEntry {
                    kind: 2,
                    ..VoiceRosterEntry::default()
                }],
                ..RoomEvent::default()
            },
        ),
        (
            "reserved user flag",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_roster: vec![VoiceRosterEntry {
                    flags: 0x20,
                    ..VoiceRosterEntry::default()
                }],
                ..RoomEvent::default()
            },
        ),
        (
            "long name",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_roster: vec![VoiceRosterEntry {
                    name: &long,
                    ..VoiceRosterEntry::default()
                }],
                ..RoomEvent::default()
            },
        ),
        (
            "too many",
            RoomEvent {
                kind: ROOM_EVENT_VOICE_ROSTER_UPDATED,
                voice_roster: vec![VoiceRosterEntry::default(); MAX_VOICE_ROSTER_ENTRIES + 1],
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // The rest of the voice range stays unknown and skippable.
    assert_eq!(
        parse_room_event(&from_hex(concat!("011500000009", "5f"))),
        Err(WireError::UnknownRoomKind { seq: 9, kind: 0x5f })
    );
}

#[test]
fn golden_room_event_voice_privacy() {
    assert_eq!(ROOM_EVENT_VOICE_PRIVACY, 0x52);
    assert_eq!(ROOM_VOICE_PRIVACY_FLAG_PRIVATE, 0x01);
    for (hex, ev) in [
        (
            GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_PRIVACY,
                voice_privacy_flags: ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_VOICE_PRIVACY_OPEN,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_PRIVACY,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_event(&bytes).unwrap(), ev);
    }
    let good = from_hex(GOLDEN_ROOM_EVENT_VOICE_PRIVACY_PRIVATE);
    // Each reserved bit on its own, and with the private bit.
    for bit in 1..8 {
        for flags in [1u8 << bit, 1u8 << bit | ROOM_VOICE_PRIVACY_FLAG_PRIVATE] {
            assert_eq!(
                parse_room_event(&patch(&good, 7, flags)),
                Err(WireError::BadRoomEvent),
                "parse flags {flags:#04x}"
            );
            let mut dst = vec![0xaa];
            assert_eq!(
                append_room_event(
                    &mut dst,
                    &RoomEvent {
                        kind: ROOM_EVENT_VOICE_PRIVACY,
                        voice_privacy_flags: flags,
                        ..RoomEvent::default()
                    }
                ),
                Err(WireError::BadRoomEvent),
                "append flags {flags:#04x}"
            );
            assert_eq!(dst, vec![0xaa], "flags {flags:#04x}: dst untouched");
        }
    }
    for (name, msg) in [
        ("no flags byte", good[..good.len() - 1].to_vec()),
        ("trailing", with_trailing(&good)),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    // A parser without the kind skips it: the default branch, shown on the
    // next unallocated kind with the same payload.
    assert_eq!(
        parse_room_event(&from_hex(concat!("0115", "00000007", "54", "01"))),
        Err(WireError::UnknownRoomKind { seq: 7, kind: 0x54 })
    );
}

#[test]
fn golden_room_event_voice_listening() {
    assert_eq!(ROOM_EVENT_VOICE_LISTENING, 0x53);
    for (hex, ev) in [
        (
            GOLDEN_ROOM_EVENT_VOICE_LISTENING,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_LISTENING,
                voice_listening: vec![3, 9],
                ..RoomEvent::default()
            },
        ),
        (
            GOLDEN_ROOM_EVENT_VOICE_LISTENING_EMPTY,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_VOICE_LISTENING,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_event(&bytes).unwrap(), ev);
    }
    let over = format!("011500000007{}{}", "5300c9", "0001".repeat(201));
    for (name, hex) in [
        ("no count", "01150000000753"),
        ("half a count", "0115000000075300"),
        ("short of its ids", "0115000000075300020003"),
        ("half an id", "01150000000753000100"),
        ("trailing", "0115000000075300020003000900"),
        ("zero id", "0115000000075300010000"),
        ("repeated id", "01150000000753000200030003"),
        ("descending ids", "01150000000753000200090003"),
        ("over the cap", over.as_str()),
    ] {
        assert_eq!(
            parse_room_event(&from_hex(hex)),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    for (name, ids) in [
        ("zero id", vec![0u16]),
        ("repeated id", vec![3, 3]),
        ("descending", vec![9, 3]),
        ("over the cap", (1..=201).collect()),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(
                &mut dst,
                &RoomEvent {
                    kind: ROOM_EVENT_VOICE_LISTENING,
                    voice_listening: ids,
                    ..RoomEvent::default()
                }
            ),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // The largest set is accepted both ways.
    let full = RoomEvent {
        kind: ROOM_EVENT_VOICE_LISTENING,
        voice_listening: (1..=200).collect(),
        ..RoomEvent::default()
    };
    let mut rec = Vec::new();
    append_room_event(&mut rec, &full).unwrap();
    assert_eq!(parse_room_event(&rec).unwrap(), full);
    // A parser without the kind skips it: the default branch, shown on the
    // next unallocated kind with this payload.
    assert_eq!(
        parse_room_event(&from_hex(concat!(
            "0115", "00000007", "54", "0002", "0003", "0009"
        ))),
        Err(WireError::UnknownRoomKind { seq: 7, kind: 0x54 })
    );
}

// A RoomState advertising ROOM_CAP_VOICE parses (RoomState is unchanged by
// R79, docs/80 §11.1 C2), and a RoomHello may ask for it.
#[test]
fn room_state_with_voice_cap_parses() {
    let s = RoomState {
        caps: ROOM_CAP_VOICE,
        ..golden_room_state_static_value()
    };
    let mut got = Vec::new();
    append_room_state(&mut got, &s).unwrap();
    assert_eq!(parse_room_state(&got).unwrap(), s);
    let h = RoomHello {
        want_caps: ROOM_CAP_VOICE,
        ..golden_room_hello_value()
    };
    let mut got = Vec::new();
    append_room_hello(&mut got, &h).unwrap();
    assert_eq!(parse_room_hello(&got).unwrap(), h);
}

#[test]
fn truncate_voice_name_cuts_on_a_char_boundary() {
    let long = "ä".repeat(40); // 80 bytes
    let got = truncate_voice_name(&long);
    assert_eq!(got.len(), 64);
    assert_eq!(got, "ä".repeat(32));
    assert_eq!(truncate_voice_name("bob"), "bob");
    // A 3-byte char straddling byte 64 is dropped whole.
    let odd = format!("{}€", "x".repeat(62));
    assert_eq!(truncate_voice_name(&odd), "x".repeat(62));
}

// R33 (docs/83 D3): a mint-only publish session is told 4017 in-band before
// it closes. Pinned by value, and terminal for a viewer as for anyone.
#[test]
fn golden_session_closing_publish_minted() {
    assert_eq!(CLOSE_CODE_PUBLISH_MINTED, 4017);
    assert_eq!(CLOSE_CODE_PUBLISH_MINTED, CLOSE_CODE_VOICE_UNAVAILABLE + 1);
    let mut got = Vec::new();
    append_session_closing(&mut got, CLOSE_CODE_PUBLISH_MINTED).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_SESSION_CLOSING_PUBLISH_MINTED);
    assert_eq!(
        parse_session_closing(&from_hex(GOLDEN_SESSION_CLOSING_PUBLISH_MINTED)).unwrap(),
        4017
    );
}

// A viewer refused for capacity is told 4018 (the broadcast is full) or 4019
// (the relay is) in-band before the close (BUGS.md fix 2026-11-06). Pinned by
// value, and NOT terminal for a viewer: it retries every 20 s.
#[test]
fn golden_session_closing_capacity_refusals() {
    assert_eq!(CLOSE_CODE_BROADCAST_FULL, 4018);
    assert_eq!(CLOSE_CODE_BROADCAST_FULL, CLOSE_CODE_PUBLISH_MINTED + 1);
    assert_eq!(CLOSE_CODE_RELAY_FULL, 4019);
    assert_eq!(CLOSE_CODE_STRIPE_LEG_DRAINED, 4020);
    assert!(!terminal_for_viewer(CLOSE_CODE_STRIPE_LEG_DRAINED));
    for (code, golden) in [
        (
            CLOSE_CODE_BROADCAST_FULL,
            GOLDEN_SESSION_CLOSING_BROADCAST_FULL,
        ),
        (CLOSE_CODE_RELAY_FULL, GOLDEN_SESSION_CLOSING_RELAY_FULL),
    ] {
        let mut got = Vec::new();
        append_session_closing(&mut got, code).unwrap();
        assert_eq!(to_hex(&got), golden);
        assert_eq!(parse_session_closing(&from_hex(golden)).unwrap(), code);
        assert!(!terminal_for_viewer(code));
    }
}

// The relay's "video I cannot deliver" notice (docs/24 finding 19). Byte-identical to
// gawk-server/wire wire_test.go goldenVideoUndeliverableHex.
const GOLDEN_VIDEO_UNDELIVERABLE: &str = "011e0102030400000bb8";

#[test]
fn golden_video_undeliverable() {
    assert_eq!(TYPE_VIDEO_UNDELIVERABLE, 0x1E);
    assert_eq!(VIDEO_UNDELIVERABLE_SIZE, 10);
    let mut out = Vec::new();
    append_video_undeliverable(
        &mut out,
        VideoUndeliverable {
            keyframe_id: 0x01020304,
            stalled_ms: 3000,
        },
    );
    assert_eq!(to_hex(&out), GOLDEN_VIDEO_UNDELIVERABLE);
    assert_eq!(
        parse_video_undeliverable(&out).unwrap(),
        VideoUndeliverable {
            keyframe_id: 0x01020304,
            stalled_ms: 3000,
        }
    );
    // Strict: exact length, right version and type.
    assert!(parse_video_undeliverable(&out[..VIDEO_UNDELIVERABLE_SIZE - 1]).is_err());
    let mut trailing = out.clone();
    trailing.push(0);
    assert!(parse_video_undeliverable(&trailing).is_err());
    let mut version = out.clone();
    version[0] = 0x02;
    assert!(parse_video_undeliverable(&version).is_err());
    let mut kind = out.clone();
    kind[1] = TYPE_VIEWER_COUNT;
    assert!(parse_video_undeliverable(&kind).is_err());
}

// R84 keyframe carrier (docs/88 D2): a publisher's GOP stream, the keyframe's
// StreamFrame at its head and carrier records after it. Byte-identical to
// gawk-server/wire keyframe_carrier_test.go and wire.test.ts. The native
// engine does not open one (docs/88 §10: it has stream priority); every mirror
// carries every message.
const GOLDEN_KEYFRAME_CARRIER_PROLOGUE: &str = "011f";
const GOLDEN_KEYFRAME_CARRIER_HEAD: &str = concat!(
    "011f",
    "01040100010203040000005d21dba5f00000000600000003",
    "a1a2a3a4a5a6",
    "b1b2b3",
    "0017",
    "0101010001020304000500820000005d21dba5f0616263"
);
const GOLDEN_CAPABILITIES_KEYFRAME_CARRIERS: &str = "010f000f02";

#[test]
fn golden_keyframe_carrier() {
    assert_eq!(TYPE_KEYFRAME_CARRIER, 0x1F);
    assert_eq!(CAP_KEYFRAME_CARRIERS, 1 << 3);

    let mut prologue = Vec::new();
    append_keyframe_carrier_prologue(&mut prologue);
    assert_eq!(to_hex(&prologue), GOLDEN_KEYFRAME_CARRIER_PROLOGUE);
    parse_keyframe_carrier_prologue(&prologue).unwrap();
    // The two prologues are told apart by their type byte alone.
    assert!(parse_carrier_prologue(&prologue).is_err());
    let mut carrier = Vec::new();
    append_carrier_prologue(&mut carrier);
    assert!(parse_keyframe_carrier_prologue(&carrier).is_err());
    assert!(parse_keyframe_carrier_prologue(&from_hex("01")).is_err());
    assert!(parse_keyframe_carrier_prologue(&from_hex("021f")).is_err());
    assert!(parse_keyframe_carrier_prologue(&from_hex("0104")).is_err());

    let mut head = prologue;
    append_stream_frame_header(
        &mut head,
        &StreamFrameHeader {
            keyframe: true,
            frame_id: 0x0102_0304,
            timestamp_us: 0x0000_005D_21DB_A5F0,
            config_len: 6,
            payload_len: 3,
        },
    )
    .unwrap();
    head.extend_from_slice(&from_hex("a1a2a3a4a5a6b1b2b3"));
    append_carrier_record(&mut head, &from_hex(GOLDEN_VIDEO_CHUNK)).unwrap();
    assert_eq!(to_hex(&head), GOLDEN_KEYFRAME_CARRIER_HEAD);

    let mut caps = Vec::new();
    append_relay_capabilities(
        &mut caps,
        &RelayCapabilities {
            flags: CAP_PARITY_CHUNKS
                | CAP_STRIPED_DELIVERY
                | CAP_UPLINK_CARRIERS
                | CAP_KEYFRAME_CARRIERS,
            parity_level: 2,
        },
    )
    .unwrap();
    assert_eq!(to_hex(&caps), GOLDEN_CAPABILITIES_KEYFRAME_CARRIERS);
    let back = parse_relay_capabilities(&caps).unwrap();
    assert_ne!(back.flags & CAP_KEYFRAME_CARRIERS, 0);
}

// --- R89 room cameras (docs/93 §5.1, chunk CM1) ------------------------------
//
// Golden vectors restated by hand, byte-identical to
// gawk-server/wire/camera_test.go and gawk-app/src/transport/wire.test.ts; the
// field-by-field breakdowns live in the Go file's comments. Never generated
// from code: if they change, the wire format changed. The native clients
// implement no cameras (docs/93 §7): this crate carries the vectors and the
// parsing, and nothing uses them at run time.

// RoomCommand CameraStart / CameraStop / CameraWatch: no payload.
const GOLDEN_ROOM_COMMAND_CAMERA_START: &str = "011660";
const GOLDEN_ROOM_COMMAND_CAMERA_STOP: &str = "011662";
const GOLDEN_ROOM_COMMAND_CAMERA_WATCH: &str = "011663";
// RoomCommand CameraAttach: ABCDEF, resume token a0..af, nonce c0..cf.
const GOLDEN_ROOM_COMMAND_CAMERA_ATTACH: &str = concat!(
    "0116",
    "61",
    "06414243444546",
    "10a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
    "10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf"
);
// RoomEvent CameraTicket at seq 7: nonce c0..cf, ticket aabb.
const GOLDEN_ROOM_EVENT_CAMERA_TICKET: &str = concat!(
    "0115",
    "00000007",
    "60",
    "10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf",
    "0002",
    "aabb"
);
// RoomEvent CameraRosterUpdated at seq 7: two cameras (participant 2, ABCDEF,
// live; participant 5, K7XQ2M, in its grace) and one stream owner (attachment
// GHJKMN belongs to participant 2).
const GOLDEN_ROOM_EVENT_CAMERA_ROSTER: &str = concat!(
    "0115",
    "00000007",
    "61",
    "02",
    "0002",
    "06414243444546",
    "01",
    "0005",
    "064b375851324d",
    "00",
    "01",
    "064748",
    "4a4b4d4e",
    "0002"
);
// RoomEvent CameraRosterUpdated at seq 7: no cameras, no stream owners.
const GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY: &str = concat!("0115", "00000007", "61", "00", "00");
// RoomEvent CameraViewTicket at seq 7: valid for 60000 ms, ticket ccdd.
const GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET: &str =
    concat!("0115", "00000007", "62", "0000ea60", "0002", "ccdd");
// RoomHello asking for voice and cameras: the golden RoomHello, wantCaps 0x06.
const GOLDEN_ROOM_HELLO_CAMERA: &str = "0113010106057475686973";

// The capability mask of every parser released before R89: Go, TS and this
// crate (and so the desktop and iOS apps) all rejected any bit outside it, in
// wantCaps and in caps. ROOM_CAP_CAMERA is outside it, which is the whole
// reason for docs/93 D3's two rules.
const ROOM_CAP_MASK_BEFORE_R89: u8 = ROOM_CAP_CHAT | ROOM_CAP_VOICE;

const GOLDEN_CAMERA_NONCE: [u8; 16] = [
    0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf,
];

fn golden_camera_roster() -> RoomEvent<'static> {
    RoomEvent {
        seq: 7,
        kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
        cameras: vec![
            RoomCamera {
                participant_id: 2,
                broadcast_id: "ABCDEF".into(),
                live: true,
            },
            RoomCamera {
                participant_id: 5,
                broadcast_id: "K7XQ2M".into(),
                live: false,
            },
        ],
        stream_owners: vec![RoomStreamOwner {
            broadcast_id: "GHJKMN".into(),
            participant_id: 2,
        }],
        ..RoomEvent::default()
    }
}

fn golden_camera_attach() -> RoomCommand<'static> {
    RoomCommand {
        kind: ROOM_COMMAND_CAMERA_ATTACH,
        broadcast_id: "ABCDEF".into(),
        resume_token: &GOLDEN_RESUME_TOKEN_BYTES,
        camera_nonce: &GOLDEN_CAMERA_NONCE,
        ..RoomCommand::default()
    }
}

#[test]
fn r89_camera_allocations_are_pinned() {
    assert_eq!(ROOM_CAP_CAMERA, 0x04);
    assert_eq!(ROOM_COMMAND_CAMERA_START, 0x60);
    assert_eq!(ROOM_COMMAND_CAMERA_ATTACH, 0x61);
    assert_eq!(ROOM_COMMAND_CAMERA_STOP, 0x62);
    assert_eq!(ROOM_COMMAND_CAMERA_WATCH, 0x63);
    assert_eq!(ROOM_EVENT_CAMERA_TICKET, 0x60);
    assert_eq!(ROOM_EVENT_CAMERA_ROSTER_UPDATED, 0x61);
    assert_eq!(ROOM_EVENT_CAMERA_VIEW_TICKET, 0x62);
    assert_eq!(CAMERA_NONCE_SIZE, 16);
    assert_eq!(MAX_CAMERA_TICKET_LEN, 512);
    assert_eq!(MAX_ROOM_CAMERAS, 255);
    assert_eq!(MAX_ROOM_STREAM_OWNERS, 255);
    assert_eq!(ROOM_CAMERA_FLAG_LIVE, 0x01);
    // The largest roster the wire can say fits one record and round-trips.
    let full = RoomEvent {
        kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
        cameras: (0..MAX_ROOM_CAMERAS)
            .map(|i| RoomCamera {
                participant_id: i as u16,
                broadcast_id: "ABCDEF".into(),
                live: true,
            })
            .collect(),
        stream_owners: (0..MAX_ROOM_STREAM_OWNERS)
            .map(|i| RoomStreamOwner {
                broadcast_id: "ABCDEF".into(),
                participant_id: i as u16,
            })
            .collect(),
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &full).unwrap();
    assert!(got.len() <= MAX_ROOM_RECORD_SIZE);
    assert_eq!(parse_room_event(&got).unwrap(), full);
}

// docs/93 D3: 0x04 is new to every shipped parser. The parsers released
// before R89 cannot be run from here, so their mask is restated as
// ROOM_CAP_MASK_BEFORE_R89 and this test pins both sides of the change: the
// old mask refuses the bit in wantCaps and in caps (which is why a relay must
// never send it to a client that did not ask, such as the released desktop
// and iOS apps), and the widened parsers accept it and still refuse the next
// unknown bit.
#[test]
fn room_cap_camera_is_new_to_every_parser_before_r89() {
    assert_eq!(ROOM_CAP_CAMERA & ROOM_CAP_MASK_BEFORE_R89, 0);
    let pre_r89_accepts = |caps: u8| caps & !ROOM_CAP_MASK_BEFORE_R89 == 0;
    let hello = from_hex(GOLDEN_ROOM_HELLO);
    let state = from_hex(GOLDEN_ROOM_STATE_STATIC);
    for caps in [
        ROOM_CAP_CAMERA,
        ROOM_CAP_VOICE | ROOM_CAP_CAMERA,
        ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA,
    ] {
        assert!(!pre_r89_accepts(caps), "pre-R89 mask accepts {caps:#04x}");
        let bytes = patch(&hello, 4, caps);
        assert_eq!(parse_room_hello(&bytes).unwrap().want_caps, caps);
        let bytes = patch(&state, 3, caps);
        assert_eq!(parse_room_state(&bytes).unwrap().caps, caps);
    }
    // Everything the old mask accepted is still accepted.
    for caps in 0..=ROOM_CAP_MASK_BEFORE_R89 {
        assert!(pre_r89_accepts(caps));
        let bytes = patch(&hello, 4, caps);
        assert_eq!(parse_room_hello(&bytes).unwrap().want_caps, caps);
    }
    // The widening is one bit: 0x10 and above stay reserved in both (R97
    // claims 0x08, see room_cap_ask_is_new_to_every_parser_before_r97).
    for caps in [0x10, ROOM_CAP_CAMERA | 0x10, 0x80] {
        assert_eq!(
            parse_room_hello(&patch(&hello, 4, caps)),
            Err(WireError::BadRoomHello),
            "hello wantCaps {caps:#04x}"
        );
        assert_eq!(
            append_room_hello(
                &mut Vec::new(),
                &RoomHello {
                    want_caps: caps,
                    ..golden_room_hello_value()
                }
            ),
            Err(WireError::BadRoomHello)
        );
        assert_eq!(
            parse_room_state(&patch(&state, 3, caps)),
            Err(WireError::BadRoomState),
            "state caps {caps:#04x}"
        );
        assert_eq!(
            append_room_state(
                &mut Vec::new(),
                &RoomState {
                    caps,
                    ..golden_room_state_static_value()
                }
            ),
            Err(WireError::BadRoomState)
        );
    }
}

// RoomState and RoomAttachment are byte-identical after R89: the only change
// a camera room makes to a snapshot is the caps byte.
#[test]
fn golden_room_hello_and_state_with_camera_cap() {
    let h = RoomHello {
        want_caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA,
        ..golden_room_hello_value()
    };
    let mut got = Vec::new();
    append_room_hello(&mut got, &h).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_HELLO_CAMERA);
    let bytes = from_hex(GOLDEN_ROOM_HELLO_CAMERA);
    assert_eq!(parse_room_hello(&bytes).unwrap(), h);

    let s = RoomState {
        caps: ROOM_CAP_CAMERA,
        ..golden_room_state_static_value()
    };
    let want = patch(&from_hex(GOLDEN_ROOM_STATE_STATIC), 3, 0x04);
    let mut got = Vec::new();
    append_room_state(&mut got, &s).unwrap();
    assert_eq!(got, want);
    assert_eq!(parse_room_state(&want).unwrap(), s);
}

#[test]
fn golden_room_commands_camera() {
    let simple = |kind| RoomCommand {
        kind,
        ..RoomCommand::default()
    };
    for (hex, want) in [
        (
            GOLDEN_ROOM_COMMAND_CAMERA_START,
            simple(ROOM_COMMAND_CAMERA_START),
        ),
        (GOLDEN_ROOM_COMMAND_CAMERA_ATTACH, golden_camera_attach()),
        (
            GOLDEN_ROOM_COMMAND_CAMERA_STOP,
            simple(ROOM_COMMAND_CAMERA_STOP),
        ),
        (
            GOLDEN_ROOM_COMMAND_CAMERA_WATCH,
            simple(ROOM_COMMAND_CAMERA_WATCH),
        ),
    ] {
        let mut got = Vec::new();
        append_room_command(&mut got, &want).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_command(&bytes).unwrap(), want);
        // Strict: no trailing byte on any of them.
        assert_eq!(
            parse_room_command(&with_trailing(&bytes)),
            Err(WireError::BadRoomCommand),
            "{hex}"
        );
    }
    let good = from_hex(GOLDEN_ROOM_COMMAND_CAMERA_ATTACH);
    for (name, msg) in [
        ("token length 15", patch(&good, 10, 0x0f)),
        ("token length 17", patch(&good, 10, 0x11)),
        ("nonce length 15", patch(&good, 27, 0x0f)),
        ("nonce length 17", patch(&good, 27, 0x11)),
        ("bad broadcast id", patch(&good, 4, b'0')),
        ("overrun", good[..good.len() - 1].to_vec()),
        ("no nonce", good[..27].to_vec()),
    ] {
        assert_eq!(
            parse_room_command(&msg),
            Err(WireError::BadRoomCommand),
            "{name}"
        );
    }
    for (name, c) in [
        (
            "short token",
            RoomCommand {
                resume_token: &[1],
                ..golden_camera_attach()
            },
        ),
        (
            "short nonce",
            RoomCommand {
                camera_nonce: &[1],
                ..golden_camera_attach()
            },
        ),
        (
            "no nonce",
            RoomCommand {
                camera_nonce: &[],
                ..golden_camera_attach()
            },
        ),
        (
            "bad broadcast id",
            RoomCommand {
                broadcast_id: "0OIL11".into(),
                ..golden_camera_attach()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_command(&mut dst, &c),
            Err(WireError::BadRoomCommand),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // A lower-case ID normalizes, as in Attach.
    let mut lower = good.clone();
    lower[4..10].copy_from_slice(b"abcdef");
    assert_eq!(parse_room_command(&lower).unwrap(), golden_camera_attach());
}

#[test]
fn golden_room_event_camera_ticket() {
    let ev = RoomEvent {
        seq: 7,
        kind: ROOM_EVENT_CAMERA_TICKET,
        camera_nonce: &GOLDEN_CAMERA_NONCE,
        camera_ticket: &[0xaa, 0xbb],
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &ev).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_EVENT_CAMERA_TICKET);
    let want = from_hex(GOLDEN_ROOM_EVENT_CAMERA_TICKET);
    assert_eq!(parse_room_event(&want).unwrap(), ev);
    let mut empty_ticket = want[..24].to_vec();
    empty_ticket.extend_from_slice(&[0, 0]);
    for (name, msg) in [
        ("nonce length 15", patch(&want, 7, 0x0f)),
        ("nonce length 17", patch(&want, 7, 0x11)),
        ("empty ticket", empty_ticket),
        // ticketLen 0x0202 > MAX_CAMERA_TICKET_LEN
        ("oversize ticket", patch(&want, 24, 0x02)),
        ("overrun", want[..want.len() - 1].to_vec()),
        ("trailing", with_trailing(&want)),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    let big = vec![1u8; MAX_CAMERA_TICKET_LEN + 1];
    for (name, e) in [
        (
            "no nonce",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_TICKET,
                camera_ticket: &[1],
                ..RoomEvent::default()
            },
        ),
        (
            "short nonce",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_TICKET,
                camera_nonce: &[1],
                camera_ticket: &[1],
                ..RoomEvent::default()
            },
        ),
        (
            "empty ticket",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_TICKET,
                camera_nonce: &GOLDEN_CAMERA_NONCE,
                ..RoomEvent::default()
            },
        ),
        (
            "oversize ticket",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_TICKET,
                camera_nonce: &GOLDEN_CAMERA_NONCE,
                camera_ticket: &big,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // The largest ticket fits.
    let max = RoomEvent {
        kind: ROOM_EVENT_CAMERA_TICKET,
        camera_nonce: &GOLDEN_CAMERA_NONCE,
        camera_ticket: &big[..MAX_CAMERA_TICKET_LEN],
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &max).unwrap();
    assert_eq!(parse_room_event(&got).unwrap(), max);
}

#[test]
fn golden_room_event_camera_roster() {
    for (hex, ev) in [
        (GOLDEN_ROOM_EVENT_CAMERA_ROSTER, golden_camera_roster()),
        (
            GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY,
            RoomEvent {
                seq: 7,
                kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_event(&bytes).unwrap(), ev);
    }
    let good = from_hex(GOLDEN_ROOM_EVENT_CAMERA_ROSTER);
    for (name, msg) in [
        ("reserved camera flag", patch(&good, 17, 0x02)),
        ("bad camera id", patch(&good, 11, b'0')),
        ("camera id length 5", patch(&good, 10, 0x05)),
        ("bad owner id", patch(&good, 30, b'0')),
        ("camera count too large", patch(&good, 7, 0x03)),
        ("owner count too large", patch(&good, 28, 0x02)),
        ("overrun", good[..good.len() - 1].to_vec()),
        ("no owner count", good[..28].to_vec()),
        ("trailing", with_trailing(&good)),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    let roster = |cameras, stream_owners| RoomEvent {
        kind: ROOM_EVENT_CAMERA_ROSTER_UPDATED,
        cameras,
        stream_owners,
        ..RoomEvent::default()
    };
    let camera = |id: &str| RoomCamera {
        broadcast_id: id.into(),
        ..RoomCamera::default()
    };
    let owner = |id: &str| RoomStreamOwner {
        broadcast_id: id.into(),
        ..RoomStreamOwner::default()
    };
    for (name, e) in [
        ("bad camera id", roster(vec![camera("0OIL11")], vec![])),
        ("empty camera id", roster(vec![camera("")], vec![])),
        ("bad owner id", roster(vec![], vec![owner("0OIL11")])),
        (
            "too many cameras",
            roster(vec![camera("ABCDEF"); MAX_ROOM_CAMERAS + 1], vec![]),
        ),
        (
            "too many owners",
            roster(vec![], vec![owner("ABCDEF"); MAX_ROOM_STREAM_OWNERS + 1]),
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // IDs normalize on parse, as everywhere else in the room protocol.
    let mut lower = good.clone();
    lower[11..17].copy_from_slice(b"abcdef");
    assert_eq!(
        parse_room_event(&lower).unwrap().cameras[0].broadcast_id,
        "ABCDEF"
    );
}

#[test]
fn golden_room_event_camera_view_ticket() {
    let ev = RoomEvent {
        seq: 7,
        kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
        camera_view_ttl_millis: 60000,
        camera_view_ticket: &[0xcc, 0xdd],
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &ev).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET);
    let want = from_hex(GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET);
    assert_eq!(parse_room_event(&want).unwrap(), ev);
    for (name, msg) in [
        (
            "zero ttl",
            from_hex(concat!(
                "0115", "00000007", "62", "00000000", "0002", "ccdd"
            )),
        ),
        (
            "empty ticket",
            from_hex(concat!("0115", "00000007", "62", "0000ea60", "0000")),
        ),
        // ticketLen 0x0202 > MAX_CAMERA_TICKET_LEN
        ("oversize ticket", patch(&want, 11, 0x02)),
        ("overrun", want[..want.len() - 1].to_vec()),
        ("trailing", with_trailing(&want)),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "{name}"
        );
    }
    let big = vec![1u8; MAX_CAMERA_TICKET_LEN + 1];
    for (name, e) in [
        (
            "zero ttl",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
                camera_view_ticket: &[1],
                ..RoomEvent::default()
            },
        ),
        (
            "empty ticket",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
                camera_view_ttl_millis: 1,
                ..RoomEvent::default()
            },
        ),
        (
            "oversize ticket",
            RoomEvent {
                kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
                camera_view_ttl_millis: 1,
                camera_view_ticket: &big,
                ..RoomEvent::default()
            },
        ),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // The TTL is a full uint32.
    let max = RoomEvent {
        kind: ROOM_EVENT_CAMERA_VIEW_TICKET,
        camera_view_ttl_millis: u32::MAX,
        camera_view_ticket: &[1],
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &max).unwrap();
    assert_eq!(parse_room_event(&got).unwrap(), max);
}

// A parser without the camera kinds skips them. That is what every client
// released before R89 does with these exact records (its catch-all arm), and
// what this parser still does with the rest of the 0x60–0x6F range: the
// header fields come back filled in, so the reader keeps its place in the
// sequence and a relay can answer ROOM_REJECT_UNSUPPORTED.
#[test]
fn camera_range_unknown_kinds_stay_skippable() {
    for kind in [0x63u8, 0x64, 0x6f] {
        for payload in ["", "0102030405"] {
            let mut msg = from_hex(concat!("0115", "00000009"));
            msg.push(kind);
            msg.extend_from_slice(&from_hex(payload));
            assert_eq!(
                parse_room_event(&msg),
                Err(WireError::UnknownRoomKind { seq: 9, kind }),
                "event {kind:#04x} payload {payload:?}"
            );
        }
        assert_eq!(
            append_room_event(
                &mut Vec::new(),
                &RoomEvent {
                    kind,
                    ..RoomEvent::default()
                }
            ),
            Err(WireError::UnknownRoomKind { seq: 0, kind })
        );
    }
    for kind in [0x64u8, 0x65, 0x6f] {
        for payload in ["", "0102030405"] {
            let mut msg = from_hex("0116");
            msg.push(kind);
            msg.extend_from_slice(&from_hex(payload));
            assert_eq!(
                parse_room_command(&msg),
                Err(WireError::UnknownRoomKind { seq: 0, kind }),
                "command {kind:#04x} payload {payload:?}"
            );
        }
        assert_eq!(
            append_room_command(
                &mut Vec::new(),
                &RoomCommand {
                    kind,
                    ..RoomCommand::default()
                }
            ),
            Err(WireError::UnknownRoomKind { seq: 0, kind })
        );
    }
}

// Every truncation and every single-byte corruption of every camera vector:
// no panic, and whatever a parser accepts re-encodes and parses back to the
// same value. (Bytes are not compared: a broadcast ID normalizes to upper
// case.)
#[test]
fn camera_room_parsers_never_panic_and_round_trip_what_they_accept() {
    fn check(data: &[u8]) {
        if let Ok(h) = parse_room_hello(data) {
            let mut enc = Vec::new();
            append_room_hello(&mut enc, &h).unwrap();
            assert_eq!(parse_room_hello(&enc).unwrap(), h);
        }
        if let Ok(s) = parse_room_state(data) {
            let mut enc = Vec::new();
            append_room_state(&mut enc, &s).unwrap();
            assert_eq!(parse_room_state(&enc).unwrap(), s);
        }
        if let Ok(e) = parse_room_event(data) {
            let mut enc = Vec::new();
            append_room_event(&mut enc, &e).unwrap();
            assert_eq!(parse_room_event(&enc).unwrap(), e);
        }
        if let Ok(c) = parse_room_command(data) {
            let mut enc = Vec::new();
            append_room_command(&mut enc, &c).unwrap();
            assert_eq!(parse_room_command(&enc).unwrap(), c);
        }
    }
    for hex in [
        GOLDEN_ROOM_HELLO_CAMERA,
        GOLDEN_ROOM_COMMAND_CAMERA_START,
        GOLDEN_ROOM_COMMAND_CAMERA_ATTACH,
        GOLDEN_ROOM_COMMAND_CAMERA_STOP,
        GOLDEN_ROOM_COMMAND_CAMERA_WATCH,
        GOLDEN_ROOM_EVENT_CAMERA_TICKET,
        GOLDEN_ROOM_EVENT_CAMERA_ROSTER,
        GOLDEN_ROOM_EVENT_CAMERA_ROSTER_EMPTY,
        GOLDEN_ROOM_EVENT_CAMERA_VIEW_TICKET,
    ] {
        let seed = from_hex(hex);
        for n in 0..=seed.len() {
            check(&seed[..n]);
        }
        for i in 0..seed.len() {
            for v in [
                0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x0f, 0x10, 0x11, 0x7f, 0x80, 0xff,
            ] {
                check(&patch(&seed, i, v));
            }
        }
        // Every kind byte over an otherwise valid event and command.
        let at = match seed[1] {
            TYPE_ROOM_EVENT => 6,
            TYPE_ROOM_COMMAND => 2,
            _ => continue,
        };
        for v in 0..=255u8 {
            check(&patch(&seed, at, v));
        }
    }
}

// RoomEvent TelemetryHello (R93, docs/97 D9, §5.2). The same bytes are in
// gawk-server/wire/telemetry_room_test.go and gawk-app's
// wire.telemetryRoom.test.ts. Seq 7, enabled, every 2000 ms, token
// 01..18, room key a1..a6, with the URL "https://t.example/v1/ingest" and
// without one.
const GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL: &str = concat!(
    "0115",
    "00000007",
    "70",
    "01",
    "07d0",
    "0102030405060708090a0b0c0d0e0f101112131415161718",
    "a1a2a3a4a5a6",
    "001b",
    "68747470733a2f2f742e6578616d706c652f76312f696e67657374"
);
const GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE: &str = concat!(
    "0115",
    "00000007",
    "70",
    "01",
    "07d0",
    "0102030405060708090a0b0c0d0e0f101112131415161718",
    "a1a2a3a4a5a6",
    "0000"
);
const GOLDEN_TELEMETRY_ROOM_TOKEN: [u8; 24] = [
    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10,
    0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18,
];
const GOLDEN_TELEMETRY_ROOM_KEY: [u8; 6] = [0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6];

fn golden_telemetry_room_hello() -> TelemetryHello<'static> {
    TelemetryHello {
        enabled: true,
        report_interval_ms: 2000,
        token: &GOLDEN_TELEMETRY_ROOM_TOKEN,
        broadcast_key: &GOLDEN_TELEMETRY_ROOM_KEY,
    }
}

#[test]
fn golden_room_event_telemetry_hello() {
    assert_eq!(ROOM_EVENT_TELEMETRY_HELLO, 0x70);
    for (name, hex, url) in [
        (
            "url",
            GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL,
            "https://t.example/v1/ingest",
        ),
        ("bare", GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE, ""),
    ] {
        let ev = RoomEvent {
            seq: 7,
            kind: ROOM_EVENT_TELEMETRY_HELLO,
            telemetry_hello: golden_telemetry_room_hello(),
            telemetry_url: url,
            ..RoomEvent::default()
        };
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex, "{name}");
        let want = from_hex(hex);
        assert_eq!(parse_room_event(&want).unwrap(), ev, "{name}");
    }
}

#[test]
fn room_event_telemetry_hello_rejects() {
    let good = from_hex(GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL);
    let bare = from_hex(GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE);
    for bit in 1..8 {
        assert_eq!(
            parse_room_event(&patch(&good, 7, (1u8 << bit) | 1)),
            Err(WireError::BadRoomEvent),
            "reserved flag bit {bit}"
        );
    }
    let mut long = bare[..bare.len() - 2].to_vec();
    long.extend_from_slice(&[0x02, 0x01]);
    long.extend_from_slice(&[b'a'; 513]);
    let mut bad_utf8 = bare[..bare.len() - 2].to_vec();
    bad_utf8.extend_from_slice(&[0x00, 0x01, 0xff]);
    for (name, msg) in [
        ("short token", good[..7 + 3 + 10].to_vec()),
        ("no url length", bare[..bare.len() - 1].to_vec()),
        ("url overruns", good[..good.len() - 1].to_vec()),
        ("trailing", with_trailing(&good)),
        ("url too long", long),
        ("url not utf-8", bad_utf8),
    ] {
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::BadRoomEvent),
            "parse {name}"
        );
    }
    let h = golden_telemetry_room_hello();
    let long_url = format!("https://{}", "a".repeat(512));
    for (name, telemetry_hello, telemetry_url) in [
        (
            "short token",
            TelemetryHello {
                token: &GOLDEN_TELEMETRY_ROOM_TOKEN[..23],
                ..h
            },
            "",
        ),
        (
            "short key",
            TelemetryHello {
                broadcast_key: &GOLDEN_TELEMETRY_ROOM_KEY[..5],
                ..h
            },
            "",
        ),
        ("long url", h, long_url.as_str()),
    ] {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(
                &mut dst,
                &RoomEvent {
                    kind: ROOM_EVENT_TELEMETRY_HELLO,
                    telemetry_hello,
                    telemetry_url,
                    ..RoomEvent::default()
                }
            ),
            Err(WireError::BadRoomEvent),
            "append {name}"
        );
        assert_eq!(dst, vec![0xaa], "{name}: dst untouched");
    }
    // A URL of exactly the bound is fine.
    let max_url = "a".repeat(MAX_TELEMETRY_ENDPOINT_URL_LEN);
    let max = RoomEvent {
        kind: ROOM_EVENT_TELEMETRY_HELLO,
        telemetry_hello: h,
        telemetry_url: &max_url,
        ..RoomEvent::default()
    };
    let mut got = Vec::new();
    append_room_event(&mut got, &max).unwrap();
    assert_eq!(parse_room_event(&got).unwrap(), max);
    // The rest of the range stays unknown and skippable, with its header
    // filled in: what a client released before R93 does with 0x70.
    for kind in [0x71u8, 0x7f] {
        let mut msg = from_hex(concat!("0115", "00000007"));
        msg.extend_from_slice(&[kind, 0x01]);
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::UnknownRoomKind { seq: 7, kind }),
            "event {kind:#04x}"
        );
    }
}

// Every truncation and every single-byte corruption of both vectors: no
// panic, and whatever the parser accepts re-encodes byte for byte.
#[test]
fn room_event_telemetry_hello_never_panics_and_round_trips() {
    for hex in [
        GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_URL,
        GOLDEN_ROOM_EVENT_TELEMETRY_HELLO_BARE,
    ] {
        let seed = from_hex(hex);
        let mut inputs: Vec<Vec<u8>> = (0..=seed.len()).map(|n| seed[..n].to_vec()).collect();
        for i in 0..seed.len() {
            for v in [0x00, 0x01, 0x02, 0x7f, 0x80, 0xff] {
                inputs.push(patch(&seed, i, v));
            }
        }
        for data in inputs {
            if let Ok(e) = parse_room_event(&data) {
                let mut enc = Vec::new();
                append_room_event(&mut enc, &e).unwrap();
                assert_eq!(enc, data);
            }
        }
    }
}

// RoomPeek (R91 CL9, docs/95 §5.9). The same bytes are in
// gawk-server/wire/roompeek_test.go and gawk-app's wire.test.ts.
// A call with voice and cameras; Aino, Kimmo and Jussi are in it.
const GOLDEN_ROOM_PEEK_CALL: &str = concat!(
    "0120",
    "00",
    "06",
    "0003",
    "03",
    "04",
    "41696e6f",
    "05",
    "4b696d6d6f",
    "05",
    "4a75737369"
);
// A room with neither, and nobody in it.
const GOLDEN_ROOM_PEEK_EMPTY: &str = concat!("0120", "00", "00", "0000", "00");
// 258 people, cameras only, one name sent: "Ä".
const GOLDEN_ROOM_PEEK_TRUNCATED: &str = concat!("0120", "00", "04", "0102", "01", "02", "c384");
// The room ended.
const GOLDEN_ROOM_PEEK_ENDED: &str = concat!("0120", "01", "00", "0000", "00");
// R97 (docs/100 D14): a call that asks, three people in it, no names.
const GOLDEN_ROOM_PEEK_ASKS: &str = concat!("0120", "02", "06", "0003", "00");

#[test]
fn golden_room_peek() {
    assert_eq!(TYPE_ROOM_PEEK, 0x20);
    assert_eq!(ROOM_PEEK_FLAG_ENDED, 0x01);
    assert_eq!(ROOM_PEEK_FLAG_ASKS, 0x02);
    assert_eq!(MAX_ROOM_PEEK_NAMES, 24);
    for (hex, peek) in [
        (
            GOLDEN_ROOM_PEEK_CALL,
            RoomPeek {
                caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA,
                count: 3,
                names: vec!["Aino", "Kimmo", "Jussi"],
                ..RoomPeek::default()
            },
        ),
        (GOLDEN_ROOM_PEEK_EMPTY, RoomPeek::default()),
        (
            GOLDEN_ROOM_PEEK_TRUNCATED,
            RoomPeek {
                caps: ROOM_CAP_CAMERA,
                count: 258,
                names: vec!["Ä"],
                ..RoomPeek::default()
            },
        ),
        (
            GOLDEN_ROOM_PEEK_ENDED,
            RoomPeek {
                ended: true,
                ..RoomPeek::default()
            },
        ),
        (
            GOLDEN_ROOM_PEEK_ASKS,
            RoomPeek {
                asks: true,
                caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA,
                count: 3,
                ..RoomPeek::default()
            },
        ),
    ] {
        let mut got = Vec::new();
        append_room_peek(&mut got, &peek).unwrap();
        assert_eq!(to_hex(&got), hex);
        let bytes = from_hex(hex);
        assert_eq!(parse_room_peek(&bytes).unwrap(), peek);
    }
}

#[test]
fn room_peek_is_strict() {
    let too_many = format!("01200000001919{}", "0141".repeat(25));
    let long_nick = format!("012000000001{}{}", "0121", "41".repeat(33));
    for (name, hex) in [
        ("a reserved flag bit", "01200400000000"),
        ("asks with a name", "012002060001010141"),
        ("ended and asks", "01200300000000"),
        ("the chat capability bit", "01200001000000"),
        ("an unknown capability bit", "01200008000000"),
        ("more names than people", "012000000000010141"),
        ("too many names", too_many.as_str()),
        ("a nickname too long", long_nick.as_str()),
        ("a nickname that is not UTF-8", "0120000000010101ff"),
        ("a nickname that overruns", "012000000001010541"),
        ("a missing name", "012000000002020141"),
        ("a trailing byte", "0120000000000000"),
        ("ended with participants", "01200100000100"),
        ("ended with caps", "01200104000000"),
    ] {
        assert_eq!(
            parse_room_peek(&from_hex(hex)),
            Err(WireError::BadRoomPeek),
            "{name}"
        );
    }
    assert!(matches!(
        parse_room_peek(&from_hex("012000000000")),
        Err(WireError::ShortDatagram { .. })
    ));
    assert!(matches!(
        parse_room_peek(&from_hex("01140000000000")),
        Err(WireError::BadType { .. })
    ));

    let names = vec!["a"; MAX_ROOM_PEEK_NAMES + 1];
    let long = "a".repeat(MAX_ROOM_NICKNAME_LEN + 1);
    for peek in [
        RoomPeek {
            caps: ROOM_CAP_CHAT,
            ..RoomPeek::default()
        },
        RoomPeek {
            count: 100,
            names,
            ..RoomPeek::default()
        },
        RoomPeek {
            count: 1,
            names: vec!["a", "b"],
            ..RoomPeek::default()
        },
        RoomPeek {
            count: 1,
            names: vec![long.as_str()],
            ..RoomPeek::default()
        },
        RoomPeek {
            ended: true,
            count: 1,
            ..RoomPeek::default()
        },
        RoomPeek {
            ended: true,
            caps: ROOM_CAP_CAMERA,
            ..RoomPeek::default()
        },
        RoomPeek {
            asks: true,
            count: 1,
            names: vec!["a"],
            ..RoomPeek::default()
        },
        RoomPeek {
            asks: true,
            ended: true,
            ..RoomPeek::default()
        },
    ] {
        let mut dst = vec![0xAA];
        assert_eq!(
            append_room_peek(&mut dst, &peek),
            Err(WireError::BadRoomPeek)
        );
        assert_eq!(dst, vec![0xAA], "a refused RoomPeek wrote bytes");
    }
}

// --- R97 Ask to join and the desktop share (docs/100 §5.3, §5.4, §5.11) -----
//
// Golden vectors restated by hand, byte-identical to
// gawk-server/wire/ask_test.go and gawk-app's wire.test.ts; the
// field-by-field breakdowns live in the Go file's comments. Never generated
// from code: if they change, the wire format changed. No native app asks,
// knocks or shares to a companion yet: this crate carries the vectors and the
// parsing because every mirror carries every message.

// RoomHello asking for voice, cameras and Ask to join: wantCaps 0x0e.
const GOLDEN_ROOM_HELLO_ASK: &str = "011301010e057475686973";
// RoomEvent KnockQueue at seq 7: Mikko (knock 3, 12 s) and Sanna (knock 5,
// declined before, 125 s).
const GOLDEN_KNOCK_QUEUE: &str = concat!(
    "0115",
    "00000007",
    "80",
    "02",
    "0003",
    "00",
    "000c",
    "054d696b6b6f",
    "0005",
    "01",
    "007d",
    "0553616e6e61"
);
const GOLDEN_KNOCK_QUEUE_EMPTY: &str = concat!("0115", "00000007", "80", "00");
// RoomEvent KnockAnswered at seq 7: knock 3 let in by participant 2.
const GOLDEN_KNOCK_ANSWERED: &str = concat!("0115", "00000007", "81", "0003", "01", "0002");
// RoomEvent AskToJoin at seq 7: on, and you are a keeper.
const GOLDEN_ASK_TO_JOIN: &str = concat!("0115", "00000007", "82", "03");
// RoomEvent Pass at seq 7: pass d0..df.
const GOLDEN_PASS_EVENT: &str = concat!(
    "0115",
    "00000007",
    "83",
    "10",
    "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf"
);
// RoomEvent Removed at seq 7.
const GOLDEN_REMOVED: &str = concat!("0115", "00000007", "84");
// RoomEvent ShareHandoff at seq 7: ticket aabbcc, claim key e0..ef.
const GOLDEN_SHARE_HANDOFF: &str = concat!(
    "0115",
    "00000007",
    "90",
    "03",
    "aabbcc",
    "e0e1e2e3e4e5e6e7e8e9eaebecedeeef"
);
// RoomEvent CompanionKey at seq 7: key f0..ff.
const GOLDEN_COMPANION_KEY: &str =
    concat!("0115", "00000007", "91", "f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
// RoomEvent ShareEnded at seq 7: shared from the browser (1).
const GOLDEN_SHARE_ENDED: &str = concat!("0115", "00000007", "92", "01");
// RoomCommands.
const GOLDEN_ADMIT: &str = concat!("0116", "80", "0003");
const GOLDEN_ADMIT_ALL: &str = concat!("0116", "80", "0000");
const GOLDEN_DECLINE: &str = concat!("0116", "81", "0005");
const GOLDEN_SET_ASK_TO_JOIN: &str = concat!("0116", "82", "01");
const GOLDEN_REMOVE: &str = concat!("0116", "83", "0004");
const GOLDEN_SHARE_CMD: &str = concat!("0116", "90");
const GOLDEN_CLAIM_SHARE: &str = concat!("0116", "91", "e0e1e2e3e4e5e6e7e8e9eaebecedeeef");
// RoomKnock records.
const GOLDEN_KNOCK_WAITING: &str = concat!("0121", "00", "01");
const GOLDEN_KNOCK_ADMITTED: &str =
    concat!("0121", "01", "01", "10", "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf");
const GOLDEN_KNOCK_DECLINED: &str = concat!("0121", "02", "01", "001e");
const GOLDEN_KNOCK_BARRED: &str = concat!("0121", "02", "00", "0000");
const GOLDEN_KNOCK_EXPIRED: &str = concat!("0121", "03", "00");
const GOLDEN_KNOCK_ENDED: &str = concat!("0121", "04", "00");
const GOLDEN_KNOCK_REFUSED: &str = concat!("0121", "05", "00");

// The capability mask of every parser released before R97: 0x08 is outside
// it (docs/100 D11), as 0x04 was outside ROOM_CAP_MASK_BEFORE_R89.
const ROOM_CAP_MASK_BEFORE_R97: u8 = ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA;

const GOLDEN_PASS: [u8; 16] = [
    0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf,
];
const GOLDEN_CLAIM_KEY: [u8; 16] = [
    0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef,
];
const GOLDEN_COMPANION: [u8; 16] = [
    0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff,
];

#[test]
fn r97_ask_allocations_are_pinned() {
    assert_eq!(ROOM_CAP_ASK, 0x08);
    assert_eq!(TYPE_ROOM_KNOCK, 0x21);
    assert_eq!(TYPE_ROOM_KNOCK, TYPE_ROOM_PEEK + 1);
    assert_eq!(ROOM_EVENT_KNOCK_QUEUE, 0x80);
    assert_eq!(ROOM_EVENT_KNOCK_ANSWERED, 0x81);
    assert_eq!(ROOM_EVENT_ASK_TO_JOIN, 0x82);
    assert_eq!(ROOM_EVENT_PASS, 0x83);
    assert_eq!(ROOM_EVENT_REMOVED, 0x84);
    assert_eq!(ROOM_COMMAND_ADMIT, 0x80);
    assert_eq!(ROOM_COMMAND_DECLINE, 0x81);
    assert_eq!(ROOM_COMMAND_SET_ASK_TO_JOIN, 0x82);
    assert_eq!(ROOM_COMMAND_REMOVE, 0x83);
    assert_eq!(ROOM_EVENT_SHARE_HANDOFF, 0x90);
    assert_eq!(ROOM_EVENT_COMPANION_KEY, 0x91);
    assert_eq!(ROOM_EVENT_SHARE_ENDED, 0x92);
    assert_eq!(ROOM_COMMAND_SHARE_HANDOFF, 0x90);
    assert_eq!(ROOM_COMMAND_CLAIM_SHARE, 0x91);
    assert_eq!(ROOM_REJECT_GONE, 8);
    assert_eq!(ROOM_DETACH_REASON_REMOVED, 4);
    assert_eq!(CLOSE_CODE_ROOM_REMOVED, 4021);
    assert_eq!(CLOSE_CODE_ROOM_SHARE_ENDED, 4022);
    // Room codes, not viewer codes: a subscribe session never sees them.
    assert!(!terminal_for_viewer(CLOSE_CODE_ROOM_REMOVED));
    assert!(!terminal_for_viewer(CLOSE_CODE_ROOM_SHARE_ENDED));
    assert_eq!(ROOM_PASS_SIZE, 16);
    assert_eq!(MAX_ROOM_KNOCKS, 32);
    assert_eq!(MAX_SHARE_TICKET_LEN, 255);
    assert_eq!(SHARE_CLAIM_KEY_SIZE, 16);
    assert_eq!(COMPANION_KEY_SIZE, 16);
    assert_eq!(MAX_ROOM_KNOCK_SIZE, 21);
    assert_eq!(ROOM_ASK_FLAG_ON, 0x01);
    assert_eq!(ROOM_ASK_FLAG_KEEPER, 0x02);
    assert_eq!(ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE, 0x01);
    assert_eq!(
        [
            ROOM_KNOCK_OUTCOME_LET_IN,
            ROOM_KNOCK_OUTCOME_DECLINED,
            ROOM_KNOCK_OUTCOME_CANCELLED,
            ROOM_KNOCK_OUTCOME_EXPIRED
        ],
        [1, 2, 3, 4]
    );
    assert_eq!(
        [
            ROOM_SHARE_ENDED_BROWSER,
            ROOM_SHARE_ENDED_STOPPED,
            ROOM_SHARE_ENDED_LEFT,
            ROOM_SHARE_ENDED_REMOVED,
            ROOM_SHARE_ENDED_REPLACED,
            ROOM_SHARE_ENDED_TO_DESKTOP
        ],
        [1, 2, 3, 4, 5, 6]
    );
    assert_eq!(
        [
            ROOM_KNOCK_WAITING,
            ROOM_KNOCK_ADMITTED,
            ROOM_KNOCK_DECLINED,
            ROOM_KNOCK_EXPIRED,
            ROOM_KNOCK_ENDED,
            ROOM_KNOCK_REFUSED
        ],
        [0, 1, 2, 3, 4, 5]
    );
    assert_eq!(ROOM_KNOCK_FLAG_ANSWERABLE, 0x01);
}

fn golden_ask_events() -> Vec<(&'static str, &'static str, RoomEvent<'static>)> {
    let ev = |kind| RoomEvent {
        seq: 7,
        kind,
        ..RoomEvent::default()
    };
    vec![
        (
            "queue",
            GOLDEN_KNOCK_QUEUE,
            RoomEvent {
                knocks: vec![
                    RoomKnockEntry {
                        knock_id: 3,
                        flags: 0,
                        waited: 12,
                        nickname: "Mikko",
                    },
                    RoomKnockEntry {
                        knock_id: 5,
                        flags: ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE,
                        waited: 125,
                        nickname: "Sanna",
                    },
                ],
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "queue empty",
            GOLDEN_KNOCK_QUEUE_EMPTY,
            ev(ROOM_EVENT_KNOCK_QUEUE),
        ),
        (
            "answered",
            GOLDEN_KNOCK_ANSWERED,
            RoomEvent {
                knock_id: 3,
                knock_outcome: ROOM_KNOCK_OUTCOME_LET_IN,
                knock_by: 2,
                ..ev(ROOM_EVENT_KNOCK_ANSWERED)
            },
        ),
        (
            "ask to join",
            GOLDEN_ASK_TO_JOIN,
            RoomEvent {
                ask_flags: ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER,
                ..ev(ROOM_EVENT_ASK_TO_JOIN)
            },
        ),
        (
            "pass",
            GOLDEN_PASS_EVENT,
            RoomEvent {
                pass: &GOLDEN_PASS,
                ..ev(ROOM_EVENT_PASS)
            },
        ),
        ("removed", GOLDEN_REMOVED, ev(ROOM_EVENT_REMOVED)),
        (
            "share handoff",
            GOLDEN_SHARE_HANDOFF,
            RoomEvent {
                share_ticket: &[0xaa, 0xbb, 0xcc],
                share_claim_key: &GOLDEN_CLAIM_KEY,
                ..ev(ROOM_EVENT_SHARE_HANDOFF)
            },
        ),
        (
            "companion key",
            GOLDEN_COMPANION_KEY,
            RoomEvent {
                companion_key: &GOLDEN_COMPANION,
                ..ev(ROOM_EVENT_COMPANION_KEY)
            },
        ),
        (
            "share ended",
            GOLDEN_SHARE_ENDED,
            RoomEvent {
                reason: ROOM_SHARE_ENDED_BROWSER,
                ..ev(ROOM_EVENT_SHARE_ENDED)
            },
        ),
    ]
}

fn golden_ask_commands() -> Vec<(&'static str, &'static str, RoomCommand<'static>)> {
    let cmd = |kind| RoomCommand {
        kind,
        ..RoomCommand::default()
    };
    vec![
        (
            "admit",
            GOLDEN_ADMIT,
            RoomCommand {
                knock_id: 3,
                ..cmd(ROOM_COMMAND_ADMIT)
            },
        ),
        ("admit all", GOLDEN_ADMIT_ALL, cmd(ROOM_COMMAND_ADMIT)),
        (
            "decline",
            GOLDEN_DECLINE,
            RoomCommand {
                knock_id: 5,
                ..cmd(ROOM_COMMAND_DECLINE)
            },
        ),
        (
            "set ask",
            GOLDEN_SET_ASK_TO_JOIN,
            RoomCommand {
                ask_flags: ROOM_ASK_FLAG_ON,
                ..cmd(ROOM_COMMAND_SET_ASK_TO_JOIN)
            },
        ),
        (
            "remove",
            GOLDEN_REMOVE,
            RoomCommand {
                participant_id: 4,
                ..cmd(ROOM_COMMAND_REMOVE)
            },
        ),
        (
            "share handoff",
            GOLDEN_SHARE_CMD,
            cmd(ROOM_COMMAND_SHARE_HANDOFF),
        ),
        (
            "claim share",
            GOLDEN_CLAIM_SHARE,
            RoomCommand {
                claim_key: &GOLDEN_CLAIM_KEY,
                ..cmd(ROOM_COMMAND_CLAIM_SHARE)
            },
        ),
    ]
}

fn golden_room_knocks() -> Vec<(&'static str, &'static str, RoomKnock<'static>)> {
    let k = |state| RoomKnock {
        state,
        ..RoomKnock::default()
    };
    vec![
        (
            "waiting",
            GOLDEN_KNOCK_WAITING,
            RoomKnock {
                answerable: true,
                ..k(ROOM_KNOCK_WAITING)
            },
        ),
        (
            "admitted",
            GOLDEN_KNOCK_ADMITTED,
            RoomKnock {
                answerable: true,
                pass: Some(&GOLDEN_PASS),
                ..k(ROOM_KNOCK_ADMITTED)
            },
        ),
        (
            "declined",
            GOLDEN_KNOCK_DECLINED,
            RoomKnock {
                answerable: true,
                retry_after: 30,
                ..k(ROOM_KNOCK_DECLINED)
            },
        ),
        (
            "declined for good",
            GOLDEN_KNOCK_BARRED,
            k(ROOM_KNOCK_DECLINED),
        ),
        ("expired", GOLDEN_KNOCK_EXPIRED, k(ROOM_KNOCK_EXPIRED)),
        ("ended", GOLDEN_KNOCK_ENDED, k(ROOM_KNOCK_ENDED)),
        ("refused", GOLDEN_KNOCK_REFUSED, k(ROOM_KNOCK_REFUSED)),
    ]
}

#[test]
fn golden_ask_events_round_trip() {
    for (name, hex, ev) in golden_ask_events() {
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(to_hex(&got), hex, "{name}");
        let bytes = from_hex(hex);
        assert_eq!(parse_room_event(&bytes).unwrap(), ev, "{name}");
    }
}

#[test]
fn golden_ask_commands_round_trip() {
    for (name, hex, cmd) in golden_ask_commands() {
        let mut got = Vec::new();
        append_room_command(&mut got, &cmd).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(to_hex(&got), hex, "{name}");
        let bytes = from_hex(hex);
        assert_eq!(parse_room_command(&bytes).unwrap(), cmd, "{name}");
    }
}

#[test]
fn golden_room_knock_round_trip() {
    for (name, hex, knock) in golden_room_knocks() {
        let mut got = Vec::new();
        append_room_knock(&mut got, &knock).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(to_hex(&got), hex, "{name}");
        let bytes = from_hex(hex);
        assert_eq!(parse_room_knock(&bytes).unwrap(), knock, "{name}");
    }
    assert_eq!(from_hex(GOLDEN_KNOCK_ADMITTED).len(), MAX_ROOM_KNOCK_SIZE);
    assert!(matches!(
        parse_room_knock(&from_hex("012100")),
        Err(WireError::ShortDatagram { .. })
    ));
    assert!(matches!(
        parse_room_knock(&from_hex(GOLDEN_ROOM_PEEK_EMPTY)),
        Err(WireError::BadType { .. })
    ));
}

#[test]
fn ask_records_reject_malformed() {
    fn entry(id: &str, flags: &str, nick: &str) -> String {
        format!("{id}{flags}0001{nick}")
    }
    let ev = |kind: &str, payload: &str| format!("011500000007{kind}{payload}");
    let events: Vec<(&str, String)> = vec![
        (
            "queue zero id",
            ev("80", &format!("01{}", entry("0000", "00", "0141"))),
        ),
        (
            "queue descending",
            ev(
                "80",
                &format!(
                    "02{}{}",
                    entry("0005", "00", "0141"),
                    entry("0003", "00", "0141")
                ),
            ),
        ),
        (
            "queue duplicate",
            ev(
                "80",
                &format!(
                    "02{}{}",
                    entry("0005", "00", "0141"),
                    entry("0005", "00", "0141")
                ),
            ),
        ),
        (
            "queue reserved flag",
            ev("80", &format!("01{}", entry("0001", "02", "0141"))),
        ),
        (
            "queue empty name",
            ev("80", &format!("01{}", entry("0001", "00", "00"))),
        ),
        (
            "queue too many",
            ev(
                "80",
                &format!("21{}", entry("0001", "00", "0141").repeat(33)),
            ),
        ),
        ("queue trailing", format!("{GOLDEN_KNOCK_QUEUE_EMPTY}00")),
        ("answered zero id", ev("81", "0000010002")),
        ("answered outcome 0", ev("81", "0003000002")),
        ("answered outcome 5", ev("81", "0003050002")),
        ("ask reserved bits", ev("82", "04")),
        ("ask high bit", ev("82", "80")),
        ("ask trailing", format!("{GOLDEN_ASK_TO_JOIN}00")),
        ("pass short", ev("83", &format!("0f{}", "d0".repeat(15)))),
        ("pass long", ev("83", &format!("11{}", "d0".repeat(17)))),
        ("removed trailing", format!("{GOLDEN_REMOVED}00")),
        (
            "handoff empty ticket",
            ev("90", &format!("00{}", "e0".repeat(16))),
        ),
        (
            "handoff short claim",
            ev("90", &format!("01aa{}", "e0".repeat(15))),
        ),
        ("handoff trailing", format!("{GOLDEN_SHARE_HANDOFF}00")),
        ("companion short", ev("91", &"f0".repeat(15))),
        ("companion trailing", format!("{GOLDEN_COMPANION_KEY}00")),
        ("share ended reason 0", ev("92", "00")),
        ("share ended reason 7", ev("92", "07")),
    ];
    for (name, hex) in events {
        assert_eq!(
            parse_room_event(&from_hex(&hex)),
            Err(WireError::BadRoomEvent),
            "event {name}"
        );
    }
    let commands: Vec<(&str, String)> = vec![
        ("secret empty", "01160600".into()),
        ("secret short", "0116060261".into()),
        ("secret trailing", "011606016162".into()),
        ("secret not utf-8", "01160601ff".into()),
        ("admit short", "01168000".into()),
        ("decline zero", "0116810000".into()),
        ("set ask keeper bit", "01168202".into()),
        ("set ask trailing", format!("{GOLDEN_SET_ASK_TO_JOIN}00")),
        ("remove zero", "0116830000".into()),
        ("share trailing", format!("{GOLDEN_SHARE_CMD}00")),
        ("claim short", format!("011691{}", "e0".repeat(15))),
        ("claim trailing", format!("{GOLDEN_CLAIM_SHARE}00")),
    ];
    for (name, hex) in commands {
        assert_eq!(
            parse_room_command(&from_hex(&hex)),
            Err(WireError::BadRoomCommand),
            "command {name}"
        );
    }
    let knocks: Vec<(&str, String)> = vec![
        ("unknown state", "01210600".into()),
        ("reserved flag", "01210002".into()),
        ("admitted no pass", "01210100".into()),
        (
            "admitted short pass",
            format!("012101000f{}", "d0".repeat(15)),
        ),
        ("declined no retry", "01210200".into()),
        ("waiting trailing", format!("{GOLDEN_KNOCK_WAITING}00")),
        ("declined trailing", format!("{GOLDEN_KNOCK_DECLINED}00")),
    ];
    for (name, hex) in knocks {
        assert_eq!(
            parse_room_knock(&from_hex(&hex)),
            Err(WireError::BadRoomKnock),
            "knock {name}"
        );
    }
}

#[test]
fn append_ask_refuses_what_the_parser_would() {
    let ev = |kind| RoomEvent {
        kind,
        ..RoomEvent::default()
    };
    let knock = |knock_id, flags, nickname| RoomKnockEntry {
        knock_id,
        flags,
        waited: 0,
        nickname,
    };
    let too_long = [0u8; MAX_SHARE_TICKET_LEN + 1];
    let events: Vec<(&str, RoomEvent<'_>)> = vec![
        (
            "queue zero id",
            RoomEvent {
                knocks: vec![knock(0, 0, "a")],
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "queue descending",
            RoomEvent {
                knocks: vec![knock(2, 0, "a"), knock(1, 0, "b")],
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "queue no name",
            RoomEvent {
                knocks: vec![knock(1, 0, "")],
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "queue flag",
            RoomEvent {
                knocks: vec![knock(1, 2, "a")],
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "queue too many",
            RoomEvent {
                knocks: (1..=MAX_ROOM_KNOCKS as u16 + 1)
                    .map(|i| knock(i, 0, "a"))
                    .collect(),
                ..ev(ROOM_EVENT_KNOCK_QUEUE)
            },
        ),
        (
            "answered id 0",
            RoomEvent {
                knock_outcome: 1,
                ..ev(ROOM_EVENT_KNOCK_ANSWERED)
            },
        ),
        (
            "answered out 0",
            RoomEvent {
                knock_id: 1,
                ..ev(ROOM_EVENT_KNOCK_ANSWERED)
            },
        ),
        (
            "answered out 5",
            RoomEvent {
                knock_id: 1,
                knock_outcome: 5,
                ..ev(ROOM_EVENT_KNOCK_ANSWERED)
            },
        ),
        (
            "ask bits",
            RoomEvent {
                ask_flags: 0x04,
                ..ev(ROOM_EVENT_ASK_TO_JOIN)
            },
        ),
        (
            "pass short",
            RoomEvent {
                pass: &GOLDEN_PASS[..15],
                ..ev(ROOM_EVENT_PASS)
            },
        ),
        (
            "handoff no ticket",
            RoomEvent {
                share_claim_key: &GOLDEN_CLAIM_KEY,
                ..ev(ROOM_EVENT_SHARE_HANDOFF)
            },
        ),
        (
            "handoff long",
            RoomEvent {
                share_ticket: &too_long,
                share_claim_key: &GOLDEN_CLAIM_KEY,
                ..ev(ROOM_EVENT_SHARE_HANDOFF)
            },
        ),
        (
            "handoff no claim",
            RoomEvent {
                share_ticket: &[1],
                ..ev(ROOM_EVENT_SHARE_HANDOFF)
            },
        ),
        (
            "companion short",
            RoomEvent {
                companion_key: &GOLDEN_COMPANION[..8],
                ..ev(ROOM_EVENT_COMPANION_KEY)
            },
        ),
        ("ended reason 0", ev(ROOM_EVENT_SHARE_ENDED)),
        (
            "ended reason 7",
            RoomEvent {
                reason: 7,
                ..ev(ROOM_EVENT_SHARE_ENDED)
            },
        ),
    ];
    for (name, e) in events {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(&mut dst, &e),
            Err(WireError::BadRoomEvent),
            "event {name}"
        );
        assert_eq!(dst, vec![0xaa], "event {name} wrote bytes");
    }
    let cmd = |kind| RoomCommand {
        kind,
        ..RoomCommand::default()
    };
    let commands: Vec<(&str, RoomCommand<'_>)> = vec![
        ("decline 0", cmd(ROOM_COMMAND_DECLINE)),
        (
            "set keeper",
            RoomCommand {
                ask_flags: ROOM_ASK_FLAG_KEEPER,
                ..cmd(ROOM_COMMAND_SET_ASK_TO_JOIN)
            },
        ),
        ("remove 0", cmd(ROOM_COMMAND_REMOVE)),
        (
            "claim short",
            RoomCommand {
                claim_key: &GOLDEN_CLAIM_KEY[..4],
                ..cmd(ROOM_COMMAND_CLAIM_SHARE)
            },
        ),
    ];
    for (name, c) in commands {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_command(&mut dst, &c),
            Err(WireError::BadRoomCommand),
            "command {name}"
        );
        assert_eq!(dst, vec![0xaa], "command {name} wrote bytes");
    }
    let k = |state| RoomKnock {
        state,
        ..RoomKnock::default()
    };
    let knocks: Vec<(&str, RoomKnock<'_>)> = vec![
        ("state 6", k(6)),
        ("admitted no pass", k(ROOM_KNOCK_ADMITTED)),
        (
            "pass when waiting",
            RoomKnock {
                pass: Some(&GOLDEN_PASS),
                ..k(ROOM_KNOCK_WAITING)
            },
        ),
        (
            "retry when ended",
            RoomKnock {
                retry_after: 3,
                ..k(ROOM_KNOCK_ENDED)
            },
        ),
        (
            "short pass",
            RoomKnock {
                pass: Some(&GOLDEN_PASS[..3]),
                ..k(ROOM_KNOCK_ADMITTED)
            },
        ),
    ];
    for (name, knock) in knocks {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_knock(&mut dst, &knock),
            Err(WireError::BadRoomKnock),
            "knock {name}"
        );
        assert_eq!(dst, vec![0xaa], "knock {name} wrote bytes");
    }
}

// docs/100 D11: 0x08 is new to every shipped parser, as 0x04 was in R89.
// The parsers released before R97 cannot be run from here, so their mask is
// restated as ROOM_CAP_MASK_BEFORE_R97.
#[test]
fn room_cap_ask_is_new_to_every_parser_before_r97() {
    assert_eq!(ROOM_CAP_ASK & ROOM_CAP_MASK_BEFORE_R97, 0);
    assert_eq!(
        ROOM_CAP_MASK_BEFORE_R97,
        ROOM_CAP_MASK_BEFORE_R89 | ROOM_CAP_CAMERA
    );
    let hello = from_hex(GOLDEN_ROOM_HELLO_ASK);
    assert_eq!(
        parse_room_hello(&hello).unwrap(),
        RoomHello {
            want_caps: ROOM_CAP_VOICE | ROOM_CAP_CAMERA | ROOM_CAP_ASK,
            ..golden_room_hello_value()
        }
    );
    let mut got = Vec::new();
    append_room_hello(&mut got, &parse_room_hello(&hello).unwrap()).unwrap();
    assert_eq!(to_hex(&got), GOLDEN_ROOM_HELLO_ASK);
    assert_ne!(
        hello[4] & !ROOM_CAP_MASK_BEFORE_R97,
        0,
        "a pre-R97 parser would accept the ask hello"
    );
    let state = from_hex(GOLDEN_ROOM_STATE_STATIC);
    assert_eq!(
        parse_room_state(&patch(&state, 3, ROOM_CAP_ASK))
            .unwrap()
            .caps,
        ROOM_CAP_ASK
    );
    for caps in [0x10u8, 0x20, 0x40, 0x80] {
        assert_eq!(
            parse_room_hello(&patch(&hello, 4, caps)),
            Err(WireError::BadRoomHello),
            "hello wantCaps {caps:#04x}"
        );
        assert_eq!(
            parse_room_state(&patch(&state, 3, caps)),
            Err(WireError::BadRoomState),
            "state caps {caps:#04x}"
        );
    }
}

// docs/100 D10: a parser without the kinds skips them. The 0x80 and 0x90
// ranges were unknown kinds before R97; the next kinds in each still are.
#[test]
fn ask_unknown_kinds_still_skip() {
    for kind in [0x85u8, 0x8f, 0x93, 0x9f] {
        let mut msg = from_hex("011500000007");
        msg.push(kind);
        assert_eq!(
            parse_room_event(&msg),
            Err(WireError::UnknownRoomKind { seq: 7, kind }),
            "event {kind:#04x}"
        );
        let mut msg = from_hex("0116");
        msg.push(kind);
        assert_eq!(
            parse_room_command(&msg),
            Err(WireError::UnknownRoomKind { seq: 0, kind }),
            "command {kind:#04x}"
        );
    }
}

// The largest KnockQueue fits a record and round-trips.
#[test]
fn knock_queue_largest() {
    let name = "a".repeat(MAX_ROOM_NICKNAME_LEN);
    let e = RoomEvent {
        kind: ROOM_EVENT_KNOCK_QUEUE,
        knocks: (1..=MAX_ROOM_KNOCKS as u16)
            .map(|i| RoomKnockEntry {
                knock_id: i,
                flags: 0,
                waited: 600,
                nickname: &name,
            })
            .collect(),
        ..RoomEvent::default()
    };
    let mut msg = Vec::new();
    append_room_event(&mut msg, &e).unwrap();
    assert!(msg.len() <= 2048, "{} bytes", msg.len());
    assert_eq!(parse_room_event(&msg).unwrap(), e);
}

// Every truncation and every single-byte corruption of every R97 vector: no
// panic, and whatever a parser accepts re-encodes to the same bytes' value.
#[test]
fn ask_parsers_never_panic_and_round_trip_what_they_accept() {
    fn check(data: &[u8]) {
        if let Ok(e) = parse_room_event(data) {
            let mut enc = Vec::new();
            append_room_event(&mut enc, &e).unwrap();
            assert_eq!(enc, data);
        }
        if let Ok(c) = parse_room_command(data) {
            let mut enc = Vec::new();
            append_room_command(&mut enc, &c).unwrap();
            assert_eq!(enc, data);
        }
        if let Ok(k) = parse_room_knock(data) {
            let mut enc = Vec::new();
            append_room_knock(&mut enc, &k).unwrap();
            assert_eq!(enc, data);
        }
        if let Ok(p) = parse_room_peek(data) {
            let mut enc = Vec::new();
            append_room_peek(&mut enc, &p).unwrap();
            assert_eq!(enc, data);
        }
    }
    let seeds = golden_ask_events()
        .into_iter()
        .map(|(_, h, _)| h)
        .chain(golden_ask_commands().into_iter().map(|(_, h, _)| h))
        .chain(golden_room_knocks().into_iter().map(|(_, h, _)| h))
        .chain([GOLDEN_ROOM_PEEK_ASKS]);
    for hex in seeds {
        let seed = from_hex(hex);
        for n in 0..=seed.len() {
            check(&seed[..n]);
        }
        for i in 0..seed.len() {
            for v in [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x7f, 0x80, 0xff] {
                check(&patch(&seed, i, v));
            }
        }
    }
}

// --- R100 reports and the RelayIdentity terms URL (docs/103 D2, D4) --------
// Byte-identical to gawk-server/wire/report_test.go and gawk-app's
// wire-report.test.ts.

const GOLDEN_REPORT: &str = "01220003000472756465";
const GOLDEN_REPORT_ACK: &str = "012300";
const GOLDEN_ROOM_REPORT_STREAM: &str = "0116a000070101064142434445460000";
const GOLDEN_ROOM_REPORT_PERSON: &str = "0116a0000803020005000472756465";
const GOLDEN_ROOM_REPORT_VOICE: &str = "0116a0000904030000002a03426f6200047370616d";
const GOLDEN_ROOM_REPORT_ACK: &str = "01150000000ca00007";
/// RoomEventStreamOwners (R100, docs/103 D18): seq 12, ABCDEF attached by
/// participant 5 and GHJKMN by 9; and with no owners.
const GOLDEN_ROOM_STREAM_OWNERS: &str = concat!(
    "01150000000ca1",
    "02",
    "06414243444546",
    "0005",
    "0647484a4b4d4e",
    "0009"
);
const GOLDEN_ROOM_STREAM_OWNERS_EMPTY: &str = "01150000000ca100";
const GOLDEN_TERMS_URL: &str = "https://gawk.ioio.fi/#/terms";
const GOLDEN_TERMS_URL_FIELD: &str = "1c68747470733a2f2f6761776b2e696f696f2e66692f232f7465726d73";

#[test]
fn golden_report_numbers() {
    assert_eq!(TYPE_REPORT, 0x22);
    assert_eq!(TYPE_REPORT_ACK, 0x23);
    assert_ne!(TYPE_REPORT, TYPE_ROOM_PEEK);
    assert_ne!(TYPE_REPORT, TYPE_ROOM_KNOCK);
    assert_eq!(ROOM_COMMAND_REPORT, 0xA0);
    assert_eq!(ROOM_EVENT_REPORT_ACK, 0xA0);
    assert_eq!(RELAY_NOTICE_REPORTS & RELAY_NOTICE_SCREENING, 0);
    assert_eq!(report_category_name(3), Some("harassment"));
    assert_eq!(report_category_name(7), None);
}

#[test]
fn golden_report() {
    let mut got = Vec::new();
    append_report(
        &mut got,
        &Report {
            category: 3,
            note: "rude",
        },
    )
    .unwrap();
    assert_eq!(to_hex(&got), GOLDEN_REPORT);
    assert_eq!(
        parse_report(&got).unwrap(),
        Report {
            category: 3,
            note: "rude"
        }
    );
    let mut ack = Vec::new();
    append_report_ack(&mut ack);
    assert_eq!(to_hex(&ack), GOLDEN_REPORT_ACK);
    parse_report_ack(&ack).unwrap();
}

#[test]
fn report_refusals() {
    let mut v = Vec::new();
    assert_eq!(
        append_report(
            &mut v,
            &Report {
                category: 0,
                note: ""
            }
        ),
        Err(WireError::BadReport)
    );
    assert_eq!(
        append_report(
            &mut v,
            &Report {
                category: 7,
                note: ""
            }
        ),
        Err(WireError::BadReport)
    );
    let long = "a".repeat(281);
    assert_eq!(
        append_report(
            &mut v,
            &Report {
                category: 1,
                note: &long
            }
        ),
        Err(WireError::BadReport)
    );
    let wide = "😀".repeat(280);
    append_report(
        &mut v,
        &Report {
            category: 1,
            note: &wide,
        },
    )
    .unwrap();
    let base = from_hex(GOLDEN_REPORT);
    let mut flags = base.clone();
    flags[2] = 1;
    let mut cat = base.clone();
    cat[3] = 7;
    let mut trailing = base.clone();
    trailing.push(0);
    for bad in [flags, cat, trailing, base[..base.len() - 1].to_vec()] {
        assert!(parse_report(&bad).is_err());
    }
    assert!(parse_report_ack(&[1, TYPE_REPORT_ACK, 1]).is_err());
    assert!(parse_report_ack(&[1, TYPE_REPORT_ACK, 0, 0]).is_err());
}

#[test]
fn golden_room_report() {
    let cases = [
        (
            GOLDEN_ROOM_REPORT_STREAM,
            RoomCommand {
                kind: ROOM_COMMAND_REPORT,
                report_id: 7,
                report: Report {
                    category: 1,
                    note: "",
                },
                report_target: ReportTarget {
                    kind: REPORT_TARGET_STREAM,
                    broadcast_id: "ABCDEF".into(),
                    ..ReportTarget::default()
                },
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_REPORT_PERSON,
            RoomCommand {
                kind: ROOM_COMMAND_REPORT,
                report_id: 8,
                report: Report {
                    category: 3,
                    note: "rude",
                },
                report_target: ReportTarget {
                    kind: REPORT_TARGET_PERSON,
                    participant_id: 5,
                    ..ReportTarget::default()
                },
                ..RoomCommand::default()
            },
        ),
        (
            GOLDEN_ROOM_REPORT_VOICE,
            RoomCommand {
                kind: ROOM_COMMAND_REPORT,
                report_id: 9,
                report: Report {
                    category: 4,
                    note: "spam",
                },
                report_target: ReportTarget {
                    kind: REPORT_TARGET_VOICE_USER,
                    voice_session: 42,
                    voice_name: "Bob",
                    ..ReportTarget::default()
                },
                ..RoomCommand::default()
            },
        ),
    ];
    for (hex, cmd) in cases {
        let mut got = Vec::new();
        append_room_command(&mut got, &cmd).unwrap();
        assert_eq!(to_hex(&got), hex);
        assert_eq!(parse_room_command(&got).unwrap(), cmd);
    }
    let mut ack = Vec::new();
    append_room_event(
        &mut ack,
        &RoomEvent {
            seq: 12,
            kind: ROOM_EVENT_REPORT_ACK,
            report_id: 7,
            ..RoomEvent::default()
        },
    )
    .unwrap();
    assert_eq!(to_hex(&ack), GOLDEN_ROOM_REPORT_ACK);
    let e = parse_room_event(&ack).unwrap();
    assert_eq!((e.seq, e.kind, e.report_id), (12, ROOM_EVENT_REPORT_ACK, 7));
}

#[test]
fn golden_room_stream_owners() {
    assert_eq!(ROOM_EVENT_STREAM_OWNERS, 0xA1);
    let owner = |id: &str, pid| RoomStreamOwner {
        broadcast_id: id.into(),
        participant_id: pid,
    };
    for (hex, owners) in [
        (
            GOLDEN_ROOM_STREAM_OWNERS,
            vec![owner("ABCDEF", 5), owner("GHJKMN", 9)],
        ),
        (GOLDEN_ROOM_STREAM_OWNERS_EMPTY, vec![]),
    ] {
        let ev = RoomEvent {
            seq: 12,
            kind: ROOM_EVENT_STREAM_OWNERS,
            stream_owners: owners,
            ..RoomEvent::default()
        };
        let mut got = Vec::new();
        append_room_event(&mut got, &ev).unwrap();
        assert_eq!(to_hex(&got), hex);
        assert_eq!(parse_room_event(&got).unwrap(), ev);
    }
    let two = from_hex(GOLDEN_ROOM_STREAM_OWNERS);
    let mut bad_id = two.clone();
    bad_id[9] = b'!';
    let mut trailing = two.clone();
    trailing.push(0);
    for bad in [&two[..two.len() - 1], &bad_id[..], &trailing[..]] {
        let err = parse_room_event(bad).unwrap_err();
        assert!(!matches!(err, WireError::UnknownRoomKind { .. }), "{err:?}");
    }
}

#[test]
fn room_report_refusals() {
    let person = from_hex(GOLDEN_ROOM_REPORT_PERSON);
    let mutate = |i: usize, v: u8| {
        let mut b = person.clone();
        b[i] = v;
        b
    };
    for bad in [
        mutate(5, 0),
        mutate(5, 7),
        mutate(6, 0),
        mutate(6, 4),
        person[..person.len() - 1].to_vec(),
        from_hex("0116a0000904030000002a000000"),
    ] {
        assert_eq!(parse_room_command(&bad), Err(WireError::BadRoomCommand));
    }
}

#[test]
fn golden_relay_identity_terms() {
    let id = |notices, terms_url| RelayIdentity {
        server_version: "1.42.0",
        name: "gawk home",
        notices,
        terms_url,
    };
    let cases = [
        (GOLDEN_RELAY_IDENTITY.to_string(), id(0, "")),
        (
            format!("{GOLDEN_RELAY_IDENTITY}02"),
            id(RELAY_NOTICE_REPORTS, ""),
        ),
        (
            format!("{GOLDEN_RELAY_IDENTITY}00{GOLDEN_TERMS_URL_FIELD}"),
            id(0, GOLDEN_TERMS_URL),
        ),
        (
            format!("{GOLDEN_RELAY_IDENTITY}03{GOLDEN_TERMS_URL_FIELD}"),
            id(3, GOLDEN_TERMS_URL),
        ),
    ];
    for (hex, want) in cases {
        let mut got = Vec::new();
        append_relay_identity(&mut got, &want).unwrap();
        assert_eq!(to_hex(&got), hex);
        assert_eq!(parse_relay_identity(&got).unwrap(), want);
    }
    let both = from_hex(&format!(
        "{GOLDEN_RELAY_IDENTITY}03{GOLDEN_TERMS_URL_FIELD}027879"
    ));
    let parsed = parse_relay_identity(&both).unwrap();
    assert_eq!(parsed.terms_url, GOLDEN_TERMS_URL);
    assert!(parsed.takes_reports());
}

#[test]
fn relay_identity_drops_a_bad_terms_url() {
    for field in [
        format!("13{}", to_hex(b"http://example.com/")),
        format!("09{}", to_hex(b"https:///")),
        format!("0d{}", to_hex(b"https://a b/c")),
        format!("40{}", to_hex(b"https://example.com")),
        "00".to_string(),
    ] {
        let msg = from_hex(&format!("{GOLDEN_RELAY_IDENTITY}02{field}"));
        let id = parse_relay_identity(&msg).unwrap();
        assert_eq!(id.terms_url, "");
        assert_eq!(id.name, "gawk home");
        assert_eq!(id.notices, RELAY_NOTICE_REPORTS);
    }
    assert!(valid_terms_url(&format!("https://{}", "a".repeat(192))));
    for u in ["http://x", "https://", "https:///x", "https://a b"] {
        assert!(!valid_terms_url(u));
        let mut v = Vec::new();
        let bad = RelayIdentity {
            server_version: "1",
            name: "",
            notices: 0,
            terms_url: u,
        };
        assert_eq!(
            append_relay_identity(&mut v, &bad),
            Err(WireError::BadRelayIdentity)
        );
    }
}
