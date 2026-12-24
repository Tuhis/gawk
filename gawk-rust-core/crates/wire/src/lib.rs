//! The gawk wire format — fourth mirror (docs/38 D4).
//!
//! The source of truth is `gawk-server/wire/wire.go` (plus `parity.go`,
//! `stripe.go`, `room.go`, `closing.go`, `localrelay.go` and `voice.go`); the other
//! mirror is the TypeScript `wire.ts`.
//! This crate is a hand-written
//! reimplementation with the golden vectors deliberately RESTATED in its
//! tests, never shared or imported: an exported fixture the sides shared
//! could be edited once and stay green everywhere, defeating the purpose.
//!
//! Semantics mirror the Go package exactly:
//! - Every message starts with byte 0 = [`VERSION`], byte 1 = message type.
//! - All multi-byte integers are big-endian.
//! - Parsers are strict and never copy: fixed-size messages reject any other
//!   length, reserved bits are rejected rather than masked, and returned
//!   payload slices borrow the input.
//!
//! One documented divergence: codec strings are returned as `&str`, so a
//! non-UTF-8 codec string is a parse error here where Go would carry the raw
//! bytes. Every codec string gawk produces is ASCII. (The room parsers own
//! their broadcast IDs, because Go returns those normalized — see `room.rs`.)

#![forbid(unsafe_code)]

mod chunking;
mod error;
mod localrelay;
mod messages;
mod parity;
mod report;
mod room;
mod stripe;
mod voice;

pub use chunking::{ChunkBudget, split_frame};
pub use error::WireError;
pub use localrelay::*;
pub use messages::*;
pub use parity::{
    CAP_KEYFRAME_CARRIERS, CAP_PARITY_CHUNKS, CAP_STRIPED_DELIVERY, CAP_STRIPED_DVR,
    CAP_UPLINK_CARRIERS, MAX_PARITY_DATA_CHUNKS, MAX_PARITY_SYMBOLS, PARITY_CHUNK_HEADER_SIZE,
    ParityChunkHeader, RELAY_CAPABILITIES_SIZE, RelayCapabilities, append_parity_chunk,
    append_relay_capabilities, compute_parity, parse_parity_chunk, parse_relay_capabilities,
    recover_chunks,
};
pub use report::*;
pub use room::*;
pub use stripe::{
    MAX_STRIPE_LEGS, STRIPE_STATE_SIZE, StripeState, append_stripe_state, parse_stripe_state,
    stripe_ordinal,
};
pub use voice::*;

/// The only wire protocol version currently defined; byte 0 of every message.
pub const VERSION: u8 = 0x01;

// Message types, occupying byte 1 of every datagram (or byte 1 of a
// unidirectional-stream payload). The allocation map lives in
// gawk-server/wire/wire.go — new types are allocated THERE first.
pub const TYPE_VIDEO_CHUNK: u8 = 0x01;
pub const TYPE_DECODER_CONFIG: u8 = 0x02;
pub const TYPE_BROADCAST_ANNOUNCE: u8 = 0x03;
pub const TYPE_STREAM_FRAME: u8 = 0x04;
pub const TYPE_TIME_SYNC: u8 = 0x05;
pub const TYPE_CLOCK_MAPPING: u8 = 0x06;
pub const TYPE_AUDIO_FRAME: u8 = 0x07;
pub const TYPE_AUDIO_CONFIG: u8 = 0x08;
pub const TYPE_RESUME_TOKEN: u8 = 0x09;
pub const TYPE_RELIABLE_CARRIER: u8 = 0x0A;
pub const TYPE_VIEWER_COUNT: u8 = 0x0B;
pub const TYPE_DELIVERY_ACK: u8 = 0x0C;
pub const TYPE_TELEMETRY_HELLO: u8 = 0x0D;
pub const TYPE_PARITY_CHUNK: u8 = 0x0E;
pub const TYPE_RELAY_CAPABILITIES: u8 = 0x0F;
pub const TYPE_STRIPE_STATE: u8 = 0x10;
pub const TYPE_RELAY_IDENTITY: u8 = 0x11;
pub const TYPE_TELEMETRY_ENDPOINT: u8 = 0x12;
// Room control (R42, docs/44 D15): length-prefixed records on the room
// control stream, never datagrams. Layouts and constants live in room.rs.
pub const TYPE_ROOM_HELLO: u8 = 0x13;
pub const TYPE_ROOM_STATE: u8 = 0x14;
pub const TYPE_ROOM_EVENT: u8 = 0x15;
pub const TYPE_ROOM_COMMAND: u8 = 0x16;
// SessionClosing (R57, docs/59): relay→client on its own uni stream, the close
// code the relay is about to close the session with — in-band because Chrome
// never reads a webtransport-go close code. This broadcaster reads the close
// code itself (wtransport does) and ignores the stream by type; the constant
// and vector are here because every mirror carries every message.
pub const TYPE_SESSION_CLOSING: u8 = 0x17;
pub const SESSION_CLOSING_SIZE: usize = 6;
// R74 PoP relays (docs/76 §9): relay→client on their own uni stream, the
// local relay's name/link/wall state (PoP → client) and the home's offer of
// a PoP on the client's network. Layouts and constants live in localrelay.rs.
pub const TYPE_LOCAL_RELAY_INFO: u8 = 0x18;
pub const TYPE_LOCAL_RELAY_OFFER: u8 = 0x19;
// R79 room voice (docs/80 D20): a browser's voice session with the Mumble
// bridge, never a relay session. VoiceHello, VoiceState and VoiceControl are
// room-framed records, VoiceFrame a datagram. Layouts live in voice.rs; the
// native clients do not implement voice (docs/80 OD11).
pub const TYPE_VOICE_HELLO: u8 = 0x1A;
pub const TYPE_VOICE_FRAME: u8 = 0x1B;
pub const TYPE_VOICE_STATE: u8 = 0x1C;
pub const TYPE_VOICE_CONTROL: u8 = 0x1D;
// VideoUndeliverable (docs/24 finding 19): relay→viewer datagram, "I hold video for
// you and cannot deliver it". The broadcasters never receive it; the iOS native
// viewer acts on it (gawk-ios viewer crate). Layout lives in messages.rs.
pub const TYPE_VIDEO_UNDELIVERABLE: u8 = 0x1E;
pub const VIDEO_UNDELIVERABLE_SIZE: usize = 10;
// KeyframeCarrier (R84, docs/88 D2): the browser broadcaster's GOP stream,
// prologue `0x01 0x1F`, the keyframe's StreamFrame at its head, then carrier
// records. The native engine keeps its keyframe stream at priority 1 and does
// not open one (docs/88 §10); the constant and vectors are here because every
// mirror carries every message.
pub const TYPE_KEYFRAME_CARRIER: u8 = 0x1F;
// RoomPeek (R91 CL9, docs/95 §5.9): relay→peeker, what a web page looking at a
// room without joining it is told. No native app peeks (the lobby is the web
// app's); the type, its parser and its vectors are here because every mirror
// carries every message. Layout lives in room.rs.
pub const TYPE_ROOM_PEEK: u8 = 0x20;
// RoomKnock (R97 AJ1, docs/100 §5.3): relay→knocker, what someone asking to
// join a room that asks is told. No native app knocks yet; the type, its
// parser and its vectors are here because every mirror carries every
// message. Layout lives in room.rs.
pub const TYPE_ROOM_KNOCK: u8 = 0x21;

// Size constants. A change to any of these is a protocol change, not a
// tuning knob — the constants test pins every one.
pub const MAX_DATAGRAM_SIZE: usize = 1200;
pub const VIDEO_CHUNK_HEADER_SIZE: usize = 20;
pub const MAX_CHUNK_PAYLOAD: usize = MAX_DATAGRAM_SIZE - VIDEO_CHUNK_HEADER_SIZE;
pub const MAX_CHUNK_COUNT: u16 = 3000;
pub const STREAM_FRAME_HEADER_SIZE: usize = 24;
pub const MAX_KEYFRAME_BYTES: usize = 8 << 20;
pub const TIME_SYNC_SIZE: usize = 18;
pub const CLOCK_MAPPING_SIZE: usize = 10;
pub const VIEWER_COUNT_SIZE: usize = 6;
pub const CARRIER_PROLOGUE_SIZE: usize = 2;
pub const CARRIER_RECORD_HEADER_SIZE: usize = 2;
pub const AUDIO_FRAME_HEADER_SIZE: usize = 16;
pub const MAX_AUDIO_PAYLOAD: usize = MAX_DATAGRAM_SIZE - AUDIO_FRAME_HEADER_SIZE;
pub const TELEMETRY_HELLO_SIZE: usize = 35;
pub const TELEMETRY_SESSION_TOKEN_SIZE: usize = 24;
pub const TELEMETRY_BROADCAST_KEY_SIZE: usize = 6;
pub const DELIVERY_ACK_SIZE: usize = 5;
/// RelayIdentity (0x11, R37): a release version is a short string ("1.42.0").
pub const MAX_RELAY_IDENTITY_VERSION_LEN: usize = 32;
/// RelayIdentity (0x11, R37): a display name is one label, not a paragraph.
pub const MAX_RELAY_IDENTITY_NAME_LEN: usize = 64;
/// RelayIdentity notices bit 0 (R40, docs/71 §9.3): this relay automatically
/// screens streams for explicit content. The other bits are reserved and
/// ignored — notices is an appended field, not the strict flags byte.
pub const RELAY_NOTICE_SCREENING: u8 = 0x01;
/// TelemetryEndpoint (0x12, R37): real ingest URLs are well under this.
pub const MAX_TELEMETRY_ENDPOINT_URL_LEN: usize = 512;

// WebTransport application close codes. Doc comments with the full semantics
// live on the Go constants; the one-line summaries here are what the resume
// supervisor's terminal/resumable split is built on (docs/38 D5).
/// Terminal for viewers: the broadcast was garbage-collected.
pub const CLOSE_CODE_BROADCAST_ENDED: u32 = 4000;
/// Non-terminal: the relay evicted an unresponsive subscriber; reconnect.
pub const CLOSE_CODE_SUBSCRIBER_UNRESPONSIVE: u32 = 4001;
/// Non-terminal and explicitly fast: planned drain, reconnect immediately.
pub const CLOSE_CODE_SERVER_DRAINING: u32 = 4002;
/// Internal edge sessions only; never sent to clients like this one.
pub const CLOSE_CODE_ORIGIN_MOVED: u32 = 4003;
/// Terminal for resume: a newer publisher session claimed this broadcast ID
/// with a verified token. The deposed client must NOT auto-resume back.
pub const CLOSE_CODE_PUBLISHER_SUPERSEDED: u32 = 4004;
/// Viewer stripe legs only (docs/35 §14); never sent to a publisher like
/// this one. Non-terminal: the relay reaped an orphaned R30 stripe leg.
pub const CLOSE_CODE_STRIPE_LEG_ORPHANED: u32 = 4005;
/// Terminal in every role (R39, docs/42 §4.4): the operator terminated this
/// broadcast. A publisher like this one must NOT auto-resume — the ID is
/// banned for at least the kill cooldown, so a reclaim only collects a 451.
pub const CLOSE_CODE_TERMINATED_BY_OPERATOR: u32 = 4006;
/// Room CONTROL sessions only (R42, docs/44 §4.4): the room ended — empty-
/// grace expiry, an explicit end from a creator-token holder, or the operator
/// deleting the Room CR. TERMINAL for the room session only: a client must
/// not reconnect to the room, while its media sessions have their own
/// lifecycle and are untouched (attached broadcasts keep streaming to anyone
/// watching them directly). Never sent on a publish or subscribe session.
pub const CLOSE_CODE_ROOM_ENDED: u32 = 4007;
// 4008–4011 are left unallocated for R43 (docs/45 D3).
/// Non-terminal (R74, docs/76 item 28): a home pod refused an outside viewer
/// of a broadcast on a PoP relay whose uplink budget is spent; the viewer
/// says so and retries every 20 s. Sent in-band first as SessionClosing.
pub const CLOSE_CODE_POP_UPLINK_FULL: u32 = 4012;
/// Home → a PoP's uplink leg only (R74): no outside demand is left. Never
/// sent to clients like this one.
pub const CLOSE_CODE_POP_NO_DEMAND: u32 = 4013;
/// Both directions (R78, docs/79 D1): the broadcaster stopped on purpose. A
/// publisher closes its own session with it on End/Stop, and the relay ends
/// the broadcast now and closes its viewers with it (in-band SessionClosing
/// first). NOT terminal for a viewer: it shows the ended state and keeps
/// dialling the code, so a restart on the same code resumes by itself. The
/// relay never sends it to a publisher.
pub const CLOSE_CODE_BROADCASTER_STOPPED: u32 = 4014;
/// Bridge voice sessions only (R79, docs/80 D17): the person was removed from
/// voice (a kill or ban, the room ending or removing them, a Mumble kick or
/// ban, or a newer voice session of the same participant). TERMINAL for
/// voice; the room control session is untouched. Sent in-band first. Never
/// reaches the native clients, which open no voice session.
pub const CLOSE_CODE_VOICE_REMOVED: u32 = 4015;
/// Bridge voice sessions only (R79, docs/80 D18): the bridge could not
/// connect the person to Mumble. NOT terminal: the browser offers to try
/// again. Sent in-band first. Never reaches the native clients.
pub const CLOSE_CODE_VOICE_UNAVAILABLE: u32 = 4016;
/// Relay → a mint-only publish session (R33, docs/83 D3): the relay minted
/// and announced an ID and its resume token, and created no broadcast. The
/// web app's OBS page is its one client; mirrored for namespace parity. Sent
/// in-band first, and terminal: nothing redials on it.
pub const CLOSE_CODE_PUBLISH_MINTED: u32 = 4017;
/// Relay → a viewer it refused for capacity, on an upgraded `/subscribe`
/// session it closes at once (a browser cannot read a refused CONNECT's 429):
/// the broadcast is at its viewer limit. NOT terminal: the viewer says the
/// stream is full and retries every 20 s, the 4012 pattern. Sent in-band
/// first. Never sent to a publisher.
pub const CLOSE_CODE_BROADCAST_FULL: u32 = 4018;
/// As [`CLOSE_CODE_BROADCAST_FULL`], but the relay itself is at its limit
/// (its total, or a PoP's downlink to home). NOT terminal.
pub const CLOSE_CODE_RELAY_FULL: u32 = 4019;
/// Relay → an R87 DVR stripe leg whose drain is complete (docs/91 D11): the
/// viewer superseded it and it has delivered every GOP it owed. NOT
/// terminal, leg-only, never noticed in-band. Viewer-side; mirrored for
/// namespace parity.
pub const CLOSE_CODE_STRIPE_LEG_DRAINED: u32 = 4020;
/// Room CONTROL sessions only (R97, docs/100 D13): a keeper removed this
/// participant, after a RoomEvent Removed record so a client that never
/// reads the close code still knows. TERMINAL for the room session, as
/// [`CLOSE_CODE_ROOM_ENDED`] is: the link alone does not bring them back,
/// they must ask to join again.
pub const CLOSE_CODE_ROOM_REMOVED: u32 = 4021;
/// Room CONTROL sessions only (R97, docs/100 D20, D21): closes a desktop
/// companion session whose share ended for a reason a RoomEvent ShareEnded
/// told it. TERMINAL: the companion must not reconnect, and ends its
/// broadcast.
pub const CLOSE_CODE_ROOM_SHARE_ENDED: u32 = 4022;

/// Whether a close code ends a *viewer* for good (R65, docs/67 D13): the
/// broadcast was garbage-collected (4000) or the operator killed it (4006).
/// Everything else a subscribe session can see reconnects. The SPA's
/// `reconnect.ts` holds the same pair; the iOS viewer reads it from here so
/// it never restates the set. 4004 is a publisher's code and never reaches a
/// viewer.
pub fn terminal_for_viewer(code: u32) -> bool {
    matches!(
        code,
        CLOSE_CODE_BROADCAST_ENDED | CLOSE_CODE_TERMINATED_BY_OPERATOR
    )
}

/// Serial-number order for frame IDs and audio sequence numbers, which wrap
/// at 2^32 (RFC 1982 shape, the SPA's `frameIdAhead`): `a` is ahead of `b`
/// when it is a different ID less than half the space forward.
pub fn frame_id_ahead(a: u32, b: u32) -> bool {
    a != b && a.wrapping_sub(b) < 0x8000_0000
}

/// The broadcast ID alphabet (gawk-server/internal/broadcastid): 31 symbols,
/// no `0 O 1 I L`. IDs are 6 chars; announce parsing validates against this.
pub const BROADCAST_ID_ALPHABET: &str = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

pub(crate) const FLAG_KEYFRAME: u8 = 0x01;
pub(crate) const FLAG_TELEMETRY_ENABLED: u8 = 0x01;

/// Reports the version and message type bytes of a datagram without
/// validating them; parsers perform validation. Errors only if the datagram
/// is shorter than the 2-byte common prefix.
pub fn peek_type(dgram: &[u8]) -> Result<(u8, u8), WireError> {
    if dgram.len() < 2 {
        return Err(WireError::ShortDatagram {
            len: dgram.len(),
            need: 2,
        });
    }
    Ok((dgram[0], dgram[1]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_4000_and_4006_end_a_viewer() {
        for code in 4000..=4007 {
            let want =
                code == CLOSE_CODE_BROADCAST_ENDED || code == CLOSE_CODE_TERMINATED_BY_OPERATOR;
            assert_eq!(terminal_for_viewer(code), want, "code {code}");
        }
        // No code (an abrupt drop) and transport-level zero reconnect.
        assert!(!terminal_for_viewer(0));
    }

    #[test]
    fn frame_ids_order_serially_across_the_wrap() {
        assert!(frame_id_ahead(1, 0));
        assert!(!frame_id_ahead(0, 1));
        assert!(!frame_id_ahead(7, 7), "an ID is not ahead of itself");
        // Across the wrap: 0 follows u32::MAX.
        assert!(frame_id_ahead(0, u32::MAX));
        assert!(frame_id_ahead(5, u32::MAX - 5));
        assert!(!frame_id_ahead(u32::MAX, 0));
        // The half-space boundary: exactly 2^31 forward is not "ahead".
        assert!(frame_id_ahead(0x7fff_ffff, 0));
        assert!(!frame_id_ahead(0x8000_0000, 0));
    }

    #[test]
    fn peek_type_reads_prefix_without_validating() {
        assert_eq!(peek_type(&[0x01, 0x0e, 0xff]).unwrap(), (0x01, 0x0e));
        // Garbage version/type still peeks — validation is the parsers' job.
        assert_eq!(peek_type(&[0x7f, 0x99]).unwrap(), (0x7f, 0x99));
        assert!(matches!(
            peek_type(&[0x01]),
            Err(WireError::ShortDatagram { len: 1, need: 2 })
        ));
    }
}
