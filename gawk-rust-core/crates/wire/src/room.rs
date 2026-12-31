//! Room control protocol (R42, docs/44 §4.6), mirroring
//! gawk-server/wire/room.go function for function. The layout comment at the
//! top of that file is the spec; this is a restatement, never an import.
//!
//! Four message types travel as length-prefixed records on ONE bidirectional
//! stream per room control session (CONNECT /room/{code}): each record is
//! uint16 length (BE) ‖ Version ‖ Type ‖ payload — the reliable-carrier record
//! shape (R19) applied to a bidirectional stream. Media never rides this
//! stream; a participant's per-broadcast /subscribe sessions are untouched.
//!
//! Parsers are strict in the house style (exact length, reserved bits zero)
//! EXCEPT for the two forward-compatibility seams docs/44 §4.11 reserves on
//! purpose: an unknown RoomEvent kind or RoomCommand kind parses to
//! [`WireError::UnknownRoomKind`] with the header fields filled in so a reader
//! can skip the record (chat 0x40–0x4F is reserved; voice is 0x50–0x5F, of
//! which R79 allocates 0x50 and 0x51 and R91 0x52 and 0x53; cameras are 0x60–0x6F, of which R89
//! allocates 0x60 to 0x63; telemetry is 0x70–0x7F, of which R93 allocates
//! 0x70; admission is 0x80–0x8F, of which R97 allocates 0x80 to 0x84; the
//! desktop share is 0x90–0x9F, of which R97 allocates 0x90 to 0x92), and the
//! capability bitmaps are the
//! advertise/request mechanism for those later features.
//!
//! Borrowing: nicknames, labels, codes, messages and tokens borrow the input
//! like every other parser in this crate. Broadcast IDs are the one owned
//! field — Go's parsers return them NORMALIZED (upper-cased, validated against
//! the broadcast ID alphabet), which a borrowed `&str` cannot express — so
//! they are a `String` of exactly [`BROADCAST_ID_LENGTH`] bytes.
//!
//! Layouts, after the common Version ‖ Type prefix:
//!
//! ```text
//! 0x13 RoomHello (client → relay, once, first record on the stream):
//!   byte 2   uint8 protocol      ROOM_PROTOCOL_VERSION
//!   byte 3   uint8 clientKind    ROOM_CLIENT_*
//!   byte 4   uint8 wantCaps      ROOM_CAP_* bitmap; bits 4-7 reserved (0)
//!   byte 5   uint8 nickLen       0..MAX_ROOM_NICKNAME_LEN
//!   bytes 6+ nickname            valid UTF-8
//!
//! 0x14 RoomState (relay → client, full snapshot; replace, never merge):
//!   byte 2   uint8 flags         ROOM_STATE_FLAG_* bitmap; bits 3-7 reserved
//!   byte 3   uint8 caps          ROOM_CAP_* bitmap advertised by the room
//!   4-7      uint32 seq          event sequence this snapshot is current at
//!   8-9      uint16 yourID       the receiving participant's ID
//!   10       uint8 codeLen       1..MAX_ROOM_CODE_LEN, then the display code
//!   ...      uint8 nameLen       0..MAX_ROOM_DISPLAY_NAME_LEN, then display name
//!   ...      uint8 tokenLen      0 or ROOM_CREATOR_TOKEN_SIZE, then the creator
//!                                token — non-empty ONLY in the first
//!                                snapshot after /room/new (docs/44 §4.4)
//!   ...      uint8 attachCount   then that many Attachment records
//!   ...      uint16 partCount    then that many Participant records
//!
//!   Attachment record:
//!     uint8 idLen + broadcast ID, uint8 labelLen + label,
//!     uint8 flags (ROOM_ATTACHMENT_FLAG_*), uint32 viewerCount
//!   Participant record:
//!     uint16 id, uint8 kind (ROOM_CLIENT_*), uint8 flags
//!     (ROOM_PARTICIPANT_FLAG_*), uint8 nickLen + nickname,
//!     uint8 identityLen + identity (reserved, empty in v1 — docs/44 §4.11)
//!
//! 0x15 RoomEvent (relay → client, one delta):
//!   2-5      uint32 seq          monotonic within the home pod's generation
//!   6        uint8 kind          ROOM_EVENT_* kind
//!   7+       payload by kind:
//!     ParticipantJoined / ParticipantUpdated: Participant record
//!     ParticipantLeft:                        uint16 id
//!     AttachmentAdded / AttachmentUpdated:    Attachment record
//!     AttachmentRemoved: uint8 idLen + broadcast ID, uint8 reason
//!     RoomEnding:        uint8 reason (ROOM_END_REASON_*)
//!     CommandRejected:   uint8 command kind, uint8 reason
//!                        (ROOM_REJECT_*), uint8 msgLen + message
//!     VoiceTicket (R79): uint16 urlLen + bridge URL (absolute https),
//!                        uint16 ticketLen + ticket (opaque here)
//!     VoiceRosterUpdated (R79): uint8 flags (ROOM_VOICE_ROSTER_FLAG_*),
//!                        uint16 count, then that many VoiceRosterEntry
//!                        records
//!     VoicePrivacy (R91): uint8 flags (ROOM_VOICE_PRIVACY_FLAG_*); bits 1-7
//!                        reserved (0)
//!     VoiceListening (R91): uint16 count (0..MAX_VOICE_ROSTER_ENTRIES), then
//!                        that many uint16 participantIDs, none 0, strictly
//!                        ascending
//!     CameraTicket (R89): uint8 nonceLen (CAMERA_NONCE_SIZE) + nonce,
//!                        uint16 ticketLen + publish ticket (opaque here)
//!     CameraRosterUpdated (R89): uint8 cameraCount, then that many
//!                        RoomCamera records, uint8 ownerCount, then that
//!                        many RoomStreamOwner records
//!     CameraViewTicket (R89): uint32 ttlMillis (how long the ticket stays
//!                        valid, counted from when the relay sent it; never
//!                        0), uint16 ticketLen + view ticket (opaque here)
//!     TelemetryHello (R93): uint8 flags (bit 0 enabled; bits 1-7 reserved,
//!                        0), uint16 reportIntervalMs, the
//!                        TELEMETRY_SESSION_TOKEN_SIZE-byte token (role
//!                        participant), the ROOM_KEY_SIZE-byte room key,
//!                        uint16 urlLen (0..MAX_TELEMETRY_ENDPOINT_URL_LEN) +
//!                        the fleet's advertised ingest URL (0: none)
//!
//!   VoiceRosterEntry record:
//!     uint32 session (Mumble session ID), uint8 kind (ROOM_VOICE_KIND_*),
//!     uint16 participantID (0 for a native Mumble user), uint8 flags
//!     (ROOM_VOICE_USER_*), uint8 nameLen + Mumble name
//!
//!   The four voice events are OUT OF SEQUENCE, like CommandRejected: they
//!   carry the room's CURRENT seq without advancing it, because the relay
//!   sends them only to participants that asked for ROOM_CAP_VOICE (a
//!   VoiceTicket only to the one that asked for it). A participant that did
//!   not ask never sees them, so they must not occupy a sequence number it
//!   would read as a gap. Older clients skip them as unknown kinds.
//!
//!   RoomCamera record (R89, docs/93 §5.1):
//!     uint16 participantID (whose camera), uint8 idLen + broadcast ID,
//!     uint8 flags (ROOM_CAMERA_FLAG_*)
//!   RoomStreamOwner record (R89, docs/93 D4):
//!     uint8 idLen + broadcast ID (an attachment's), uint16 participantID
//!     (who attached it)
//!
//!   The three camera events are OUT OF SEQUENCE in the same way and for
//!   the same reason: the roster goes only to participants that asked for
//!   ROOM_CAP_CAMERA, and each ticket only to the one that asked for it.
//!   Older clients skip all three as unknown kinds.
//!
//!   TelemetryHello (R93, docs/97 D9) is OUT OF SEQUENCE too: it goes only
//!   to a participant of a room with cameras whose hello asked for
//!   ROOM_CAP_CAMERA, once per join, when the fleet collects telemetry. Older
//!   clients skip it as an unknown kind; the native apps report no call
//!   telemetry (docs/97 OD5) and skip it knowingly.
//!
//!   Admission (R97, docs/100 §5.4), all OUT OF SEQUENCE: the first three go
//!   only to participants that asked for ROOM_CAP_ASK, Pass and Removed to
//!   one participant each.
//!     KnockQueue:    uint8 count (0..MAX_ROOM_KNOCKS), then that many
//!                    RoomKnockEntry records, knockIDs non-zero and
//!                    strictly ascending
//!     KnockAnswered: uint16 knockID (non-zero), uint8 outcome
//!                    (ROOM_KNOCK_OUTCOME_*), uint16 by (the participant who
//!                    answered; 0 for cancelled and expired)
//!     AskToJoin:     uint8 flags (ROOM_ASK_FLAG_*); bits 2-7 reserved (0)
//!     Pass:          uint8 passLen (ROOM_PASS_SIZE) + the pass
//!     Removed:       no payload
//!
//!   RoomKnockEntry record:
//!     uint16 knockID, uint8 flags (ROOM_KNOCK_ENTRY_FLAG_*), uint16 seconds
//!     waited, uint8 nickLen (1..MAX_ROOM_NICKNAME_LEN) + nickname
//!
//!   The desktop share (R97, docs/100 §5.11), all OUT OF SEQUENCE and to
//!   one participant or companion each:
//!     ShareHandoff:  uint8 ticketLen (1..MAX_SHARE_TICKET_LEN) + the share
//!                    ticket (opaque here), the SHARE_CLAIM_KEY_SIZE-byte
//!                    claim key
//!     CompanionKey:  the COMPANION_KEY_SIZE-byte key
//!     ShareEnded:    uint8 reason (ROOM_SHARE_ENDED_*)
//!
//! 0x16 RoomCommand (client → relay):
//!   byte 2   uint8 kind          ROOM_COMMAND_* kind
//!   3+       payload by kind:
//!     Attach:      uint8 idLen + broadcast ID, uint8 tokenLen
//!                  (RESUME_TOKEN_SIZE) + resume token, uint8 labelLen + label
//!     Detach:      uint8 idLen + broadcast ID
//!     SetNickname: uint8 nickLen + nickname
//!     EndRoom, Resync: no payload
//!     PresentSecret: uint8 secretLen (1..MAX_ROOM_SECRET_LEN) + the static
//!                  room's attach secret, UTF-8
//!     VoiceJoin (R79): no payload
//!     CameraStart, CameraStop, CameraWatch (R89): no payload
//!     CameraAttach (R89): uint8 idLen + broadcast ID, uint8 tokenLen
//!                  (RESUME_TOKEN_SIZE) + resume token, uint8 nonceLen
//!                  (CAMERA_NONCE_SIZE) + the publish ticket's nonce
//!     Admit (R97):        uint16 knockID (0: everyone waiting)
//!     Decline (R97):      uint16 knockID (non-zero)
//!     SetAskToJoin (R97): uint8 flags (ROOM_ASK_FLAG_ON only; bits 1-7 0)
//!     Remove (R97):       uint16 participantID (non-zero)
//!     ShareHandoff (R97): no payload
//!     ClaimShare (R97):   the SHARE_CLAIM_KEY_SIZE-byte claim key
//! ```

use crate::error::WireError;
use crate::messages::TelemetryHello;
use crate::report::{
    MAX_REPORT_NOTE_BYTES, REPORT_CATEGORY_MAX, REPORT_TARGET_PERSON, REPORT_TARGET_STREAM,
    REPORT_TARGET_VOICE_USER, Report, parse_report_note, valid_report_body,
};
use crate::{
    BROADCAST_ID_ALPHABET, FLAG_TELEMETRY_ENABLED, MAX_TELEMETRY_ENDPOINT_URL_LEN,
    MAX_VOICE_NAME_LEN, MAX_VOICE_ROSTER_ENTRIES, MAX_VOICE_TICKET_LEN, MAX_VOICE_URL_LEN,
    TELEMETRY_SESSION_TOKEN_SIZE, TYPE_ROOM_COMMAND, TYPE_ROOM_EVENT, TYPE_ROOM_HELLO,
    TYPE_ROOM_KNOCK, TYPE_ROOM_PEEK, TYPE_ROOM_STATE, VERSION,
};

// --- constants ---------------------------------------------------------------

/// The room control protocol version a RoomHello carries. Independent of the
/// datagram [`VERSION`] byte so the control protocol can evolve (chat, voice)
/// without touching the media wire.
pub const ROOM_PROTOCOL_VERSION: u8 = 1;
/// The uint16 length prefix in front of every record on a room control
/// stream — the carrier record shape.
pub const ROOM_RECORD_HEADER_SIZE: usize = 2;
/// Bounds one record's framed bytes (Version ‖ Type ‖ payload, what the
/// length prefix counts): a reader must never allocate more than this from
/// an untrusted length.
pub const MAX_ROOM_RECORD_SIZE: usize = 16384;
/// Bounds the attach secret in a PresentSecret command. A longer one still
/// works on a join.
pub const MAX_ROOM_SECRET_LEN: usize = 255;
/// Bounds a participant nickname in bytes (UTF-8).
pub const MAX_ROOM_NICKNAME_LEN: usize = 32;
/// Bounds a room's display code: a static slug is 3–32 characters (docs/44
/// §4.1); a dynamic code is [`BROADCAST_ID_LENGTH`].
pub const MAX_ROOM_CODE_LEN: usize = 32;
/// Bounds a static room's optional display name.
pub const MAX_ROOM_DISPLAY_NAME_LEN: usize = 64;
/// Bounds a broadcaster-chosen attachment label.
pub const MAX_ROOM_LABEL_LEN: usize = 32;
/// Bounds the reserved participant identity field (docs/44 §4.11: a key
/// fingerprint later; empty in v1).
pub const MAX_ROOM_IDENTITY_LEN: usize = 64;
/// Bounds a CommandRejected message.
pub const MAX_ROOM_REJECT_MESSAGE_LEN: usize = 128;
/// The byte length of a dynamic room's creator token: the same
/// truncated-HMAC construction as the resume token (docs/44 D8), with its own
/// domain-separation prefix.
pub const ROOM_CREATOR_TOKEN_SIZE: usize = 16;
/// The room's HMAC'd key as carried in RoomState: the same 6-byte digest a
/// TelemetryHello carries for a broadcast.
pub const ROOM_KEY_SIZE: usize = 6;
/// The byte length of a broadcast resume token (R17 W2) as it appears inside
/// a RoomCommand.Attach — the attach proof (docs/44 D9). 128 bits of
/// HMAC-SHA256.
pub const RESUME_TOKEN_SIZE: usize = 16;
/// The byte length of a camera publish ticket's nonce (R89, docs/93 D7) as a
/// CameraTicket event carries it beside the ticket and a CameraAttach command
/// returns it: what ties the broadcast to the CameraStart that allowed it.
pub const CAMERA_NONCE_SIZE: usize = 16;
/// Bounds the opaque ticket in a CameraTicket and a CameraViewTicket event,
/// as `MAX_VOICE_TICKET_LEN` bounds a voice ticket.
pub const MAX_CAMERA_TICKET_LEN: usize = 512;
/// Bounds the cameras in one CameraRosterUpdated event: what its uint8 count
/// can say.
pub const MAX_ROOM_CAMERAS: usize = 255;
/// Bounds the stream owners in one CameraRosterUpdated event: the uint8
/// attachment count of RoomState.
pub const MAX_ROOM_STREAM_OWNERS: usize = 255;
/// The byte length of an Ask to join pass (R97, docs/100 D4): a uint32 pass
/// ID and a 12-byte truncated HMAC.
pub const ROOM_PASS_SIZE: usize = 16;
/// Bounds the entries in one KnockQueue event (R97), and so
/// -room-max-knocks.
pub const MAX_ROOM_KNOCKS: usize = 32;
/// Bounds a desktop share ticket (R97, docs/100 D19): what a uint8 length
/// can say.
pub const MAX_SHARE_TICKET_LEN: usize = 255;
/// The byte length of the claim key a ShareHandoff event carries and a
/// ClaimShare command returns (R97, docs/100 D23).
pub const SHARE_CLAIM_KEY_SIZE: usize = 16;
/// The byte length of a companion's reconnect key (R97, docs/100 D20).
pub const COMPANION_KEY_SIZE: usize = 16;
/// The length of a broadcast ID (gawk-server/internal/broadcastid.Length):
/// what the room parsers normalize against, together with
/// [`BROADCAST_ID_ALPHABET`].
pub const BROADCAST_ID_LENGTH: usize = 6;

// Client kinds (RoomHello clientKind, Participant.kind).
pub const ROOM_CLIENT_WEB_VIEWER: u8 = 0;
pub const ROOM_CLIENT_WEB_BROADCASTER: u8 = 1;
pub const ROOM_CLIENT_NATIVE: u8 = 2;
const ROOM_CLIENT_KIND_MAX: u8 = ROOM_CLIENT_NATIVE;

// Room capability bits (RoomHello wantCaps, RoomState caps), docs/44
// §4.11's integration hooks. Chat is still reserved. Voice is R79 (docs/80):
// a room advertises ROOM_CAP_VOICE while it is voice-live on a relay with a
// bridge configured, and a client that sets it in wantCaps receives the
// voice events (VoiceRosterUpdated) and may send VoiceJoin. The native
// clients do not implement voice (docs/80 OD11) and never ask for it.
//
// Cameras are R89 (docs/93 D3). Unlike voice's bit, ROOM_CAP_CAMERA was NOT
// reserved in the mask before it shipped: every parser released before R89
// (Go, TS, and this crate, so the desktop and iOS apps) rejects 0x04 in
// wantCaps and in caps. Two rules carry the compatibility, and neither lives
// in this crate:
//   (a) a relay sets ROOM_CAP_CAMERA in a participant's RoomState caps only
//       if the room has cameras AND that participant set it in wantCaps, so a
//       client that cannot parse the bit never receives it;
//   (b) a relay older than R89 closes the control session on a hello that
//       carries the bit, so a client retries the hello once without it.
// The desktop broadcasters never ask for it; since R94 the iOS room player
// does, and applies (b) in the engine's room session (docs/98 D9).
//
// ROOM_CAP_ASK (R97, docs/100 D11) follows the camera bit's two rules: no
// parser before R97 accepts 0x08. It means "this client understands Ask to
// join": its participant receives the admission events and may answer a
// knock. Whether the room asks is the AskToJoin event, not this bit.
pub const ROOM_CAP_CHAT: u8 = 0x01;
pub const ROOM_CAP_VOICE: u8 = 0x02;
pub const ROOM_CAP_CAMERA: u8 = 0x04;
pub const ROOM_CAP_ASK: u8 = 0x08;
const ROOM_CAP_MASK: u8 = ROOM_CAP_CHAT | ROOM_CAP_VOICE | ROOM_CAP_CAMERA | ROOM_CAP_ASK;

// RoomState flags.
/// Set for a dynamic room (clear: static).
pub const ROOM_STATE_FLAG_DYNAMIC: u8 = 0x01;
/// Set when the receiving participant presented a valid creator token (may
/// detach anyone, may end the room).
pub const ROOM_STATE_FLAG_CREATOR: u8 = 0x02;
/// Set when the receiving participant is allowed to attach (a dynamic room,
/// or a static room whose attach secret was presented or is unset).
pub const ROOM_STATE_FLAG_ATTACH_OK: u8 = 0x04;
const ROOM_STATE_FLAG_MASK: u8 =
    ROOM_STATE_FLAG_DYNAMIC | ROOM_STATE_FLAG_CREATOR | ROOM_STATE_FLAG_ATTACH_OK;

// Attachment flags.
/// Set while the broadcast's publisher session is up; clear means
/// "broadcaster away" (within the broadcast grace).
pub const ROOM_ATTACHMENT_FLAG_LIVE: u8 = 0x01;
const ROOM_ATTACHMENT_FLAG_MASK: u8 = ROOM_ATTACHMENT_FLAG_LIVE;

// Participant flags.
/// Reserved for the voice integration (docs/44 §4.11), carried from day one
/// so the roster's speaking indicator needs no wire change later.
pub const ROOM_PARTICIPANT_FLAG_SPEAKING: u8 = 0x01;
/// Set while the participant has at least one attached broadcast.
pub const ROOM_PARTICIPANT_FLAG_STREAMING: u8 = 0x02;
const ROOM_PARTICIPANT_FLAG_MASK: u8 =
    ROOM_PARTICIPANT_FLAG_SPEAKING | ROOM_PARTICIPANT_FLAG_STREAMING;

// RoomEvent kinds. 0x40–0x4F (chat) is reserved, 0x50–0x5F is voice (R79
// allocates 0x50 and 0x51, R91 0x52 and 0x53), 0x60–0x6F is cameras (R89
// allocates 0x60 to 0x62) and 0x70–0x7F is telemetry (R93 allocates 0x70);
// the parser returns UnknownRoomKind for any kind it does not know.
pub const ROOM_EVENT_PARTICIPANT_JOINED: u8 = 0x01;
pub const ROOM_EVENT_PARTICIPANT_LEFT: u8 = 0x02;
pub const ROOM_EVENT_PARTICIPANT_UPDATED: u8 = 0x03;
pub const ROOM_EVENT_ATTACHMENT_ADDED: u8 = 0x10;
pub const ROOM_EVENT_ATTACHMENT_REMOVED: u8 = 0x11;
pub const ROOM_EVENT_ATTACHMENT_UPDATED: u8 = 0x12;
pub const ROOM_EVENT_ROOM_ENDING: u8 = 0x20;
pub const ROOM_EVENT_COMMAND_REJECTED: u8 = 0x30;
/// Answers one participant's VoiceJoin (R79, docs/80 D5): where the bridge is
/// and the ticket that opens a voice session there. Out of sequence (see the
/// module layout comment).
pub const ROOM_EVENT_VOICE_TICKET: u8 = 0x50;
/// The room's whole voice roster (R79, docs/80 D15): who is in the Mumble
/// channel, native and bridged. A snapshot, replace never merge. Sent after
/// every RoomState and on every change, to participants that asked for
/// ROOM_CAP_VOICE. Out of sequence.
pub const ROOM_EVENT_VOICE_ROSTER_UPDATED: u8 = 0x51;
/// Whether the room's Mumble channel is verified private (R91, docs/95 D13):
/// locked to the bridge's users, and read back by every joined voice session.
/// A snapshot of one bit. Sent after every RoomState and on every change, to
/// participants that asked for ROOM_CAP_VOICE, and only in rooms that asked
/// the bridge for a private channel. Out of sequence.
pub const ROOM_EVENT_VOICE_PRIVACY: u8 = 0x52;
/// The participants whose voice session is listen-only (R91, docs/95 OD15):
/// in the channel and hearing it, with no microphone in that session. A
/// snapshot of the whole set, replace never merge. Sent after a RoomState
/// while the set is not empty (a RoomState clears what a client holds) and on
/// every change, to participants that asked for ROOM_CAP_VOICE. Out of
/// sequence. A new kind and not a ROOM_VOICE_USER_* bit, because every
/// shipped parser rejects an unknown bit there and skips an unknown kind.
pub const ROOM_EVENT_VOICE_LISTENING: u8 = 0x53;
/// Answers one participant's CameraStart (R89, docs/93 D7): the ticket that
/// opens `CONNECT /publish?camera=<ticket>`, and its nonce, which the
/// participant returns in CameraAttach. Out of sequence (see the module
/// layout comment).
pub const ROOM_EVENT_CAMERA_TICKET: u8 = 0x60;
/// The room's camera roster and its stream owners (R89, docs/93 D3, D4). A
/// snapshot, replace never merge. Sent after every RoomState and on every
/// change to either list, to participants that asked for ROOM_CAP_CAMERA.
/// Out of sequence.
pub const ROOM_EVENT_CAMERA_ROSTER_UPDATED: u8 = 0x61;
/// Answers one participant's CameraWatch (R89, docs/93 D22): the ticket that
/// opens `/subscribe/<id>?camera=<ticket>` for the room's cameras, and how
/// long it stays valid. Out of sequence.
pub const ROOM_EVENT_CAMERA_VIEW_TICKET: u8 = 0x62;
/// Gives one participant of a call its own telemetry identity (R93, docs/97
/// D8, D9): a TelemetryHello whose token's role is participant and whose key
/// is the room key, plus the fleet's advertised ingest URL, because a room
/// session gets no TelemetryEndpoint record. Out of sequence (see the module
/// layout comment).
pub const ROOM_EVENT_TELEMETRY_HELLO: u8 = 0x70;
/// The room's whole waiting list (R97, docs/100 D10): a snapshot, replace
/// never merge. To participants that asked for ROOM_CAP_ASK. Out of
/// sequence.
pub const ROOM_EVENT_KNOCK_QUEUE: u8 = 0x80;
/// One knock's outcome and who answered it (R97, docs/100 D5). To
/// participants that asked for ROOM_CAP_ASK. Out of sequence.
pub const ROOM_EVENT_KNOCK_ANSWERED: u8 = 0x81;
/// The room's Ask to join setting and whether the recipient is a keeper
/// (R97, docs/100 D10, D26). Out of sequence.
pub const ROOM_EVENT_ASK_TO_JOIN: u8 = 0x82;
/// One participant's pass for the room, for a reload (R97, docs/100 §5.5).
/// Out of sequence.
pub const ROOM_EVENT_PASS: u8 = 0x83;
/// The last record a removed participant's session carries before 4021
/// (R97, docs/100 D13). Out of sequence.
pub const ROOM_EVENT_REMOVED: u8 = 0x84;
/// Answers one participant's ShareHandoff (R97, docs/100 D18): the share
/// ticket for the desktop app's link and the claim key the browser keeps.
/// Out of sequence.
pub const ROOM_EVENT_SHARE_HANDOFF: u8 = 0x90;
/// A companion session's reconnect key, its first record after the
/// RoomState (R97, docs/100 D20). Out of sequence.
pub const ROOM_EVENT_COMPANION_KEY: u8 = 0x91;
/// Tells a companion, or the owner whose browser share moved to the desktop
/// app, why the share ended (R97, docs/100 D21). Out of sequence.
pub const ROOM_EVENT_SHARE_ENDED: u8 = 0x92;
/// 0xA0–0xAF is moderation (R100, docs/103 D4): the answer to a
/// [`ROOM_COMMAND_REPORT`], out of sequence, to the reporter only.
pub const ROOM_EVENT_REPORT_ACK: u8 = 0xA0;
/// Who attached each of the room's streams (R100, docs/103 D18), to every
/// participant of every room: after a RoomState (when not empty) and on
/// every change. A snapshot, replace never merge; out of sequence. The
/// camera roster carries the same list in rooms with cameras.
pub const ROOM_EVENT_STREAM_OWNERS: u8 = 0xA1;

// RoomCommand kinds. Same reserved sub-ranges as events.
pub const ROOM_COMMAND_ATTACH: u8 = 0x01;
pub const ROOM_COMMAND_DETACH: u8 = 0x02;
pub const ROOM_COMMAND_SET_NICKNAME: u8 = 0x03;
pub const ROOM_COMMAND_END_ROOM: u8 = 0x04;
pub const ROOM_COMMAND_RESYNC: u8 = 0x05;
/// Presents a static room's attach secret from inside the room (docs/44
/// §4.8). The right one is answered by a RoomState with
/// ROOM_STATE_FLAG_ATTACH_OK; else a CommandRejected: BadProof for a wrong
/// secret, Limit after too many in one session, Unavailable when it can't be
/// read, Unsupported from an older relay.
pub const ROOM_COMMAND_PRESENT_SECRET: u8 = 0x06;
/// Asks for a voice ticket (R79, docs/80 D5). Answered by a VoiceTicket
/// event, or a CommandRejected: Unsupported when the room has no voice,
/// Limit at -voice-max-users-per-room, Unavailable while the room's Mumble
/// channel is not reachable.
pub const ROOM_COMMAND_VOICE_JOIN: u8 = 0x50;
/// Asks for a camera publish ticket (R89, docs/93 D7). Answered by a
/// CameraTicket event, or a CommandRejected: Unsupported when the room has no
/// cameras, Forbidden without the attach grant, Limit at -max-room-cameras,
/// Unavailable.
pub const ROOM_COMMAND_CAMERA_START: u8 = 0x60;
/// Puts the caller's camera broadcast on the roster (R89): the minted
/// broadcast ID, its resume token as proof, and the nonce of the publish
/// ticket it was published with.
pub const ROOM_COMMAND_CAMERA_ATTACH: u8 = 0x61;
/// Removes the caller's camera from the roster (R89).
pub const ROOM_COMMAND_CAMERA_STOP: u8 = 0x62;
/// Asks for a view ticket (R89, docs/93 D22). Answered by a CameraViewTicket
/// event, or a CommandRejected.
pub const ROOM_COMMAND_CAMERA_WATCH: u8 = 0x63;
/// Lets a knock in (R97, docs/100 D12): a knock ID, or 0 for everyone
/// waiting. A knock already answered is ROOM_REJECT_GONE.
pub const ROOM_COMMAND_ADMIT: u8 = 0x80;
/// Declines one knock (R97).
pub const ROOM_COMMAND_DECLINE: u8 = 0x81;
/// Turns the room's Ask to join setting on or off (R97). A keeper only
/// (docs/100 D26); Forbidden otherwise.
pub const ROOM_COMMAND_SET_ASK_TO_JOIN: u8 = 0x82;
/// Removes a participant from an Ask to join room (R97). A keeper only;
/// Unsupported in a room that does not ask.
pub const ROOM_COMMAND_REMOVE: u8 = 0x83;
/// Asks for a desktop share ticket (R97, docs/100 D18). Answered by a
/// ShareHandoff event; Unsupported without cameras.
pub const ROOM_COMMAND_SHARE_HANDOFF: u8 = 0x90;
/// Rebinds a companion to the caller after a reload (R97, docs/100 D23),
/// with the claim key its ShareHandoff carried.
pub const ROOM_COMMAND_CLAIM_SHARE: u8 = 0x91;
/// A participant's report about a stream, a person or a native Mumble user
/// (R100, docs/103 D4). Payload: uint16 reportID, uint8 category, uint8
/// targetKind, the target (stream: broadcast ID; person: uint16 participant
/// ID, never 0; voice user: uint32 session + str8 name, never empty), then
/// uint16 noteLen + note.
pub const ROOM_COMMAND_REPORT: u8 = 0xA0;

// AskToJoin flags (ROOM_EVENT_ASK_TO_JOIN; SetAskToJoin carries the first
// only).
/// The room asks.
pub const ROOM_ASK_FLAG_ON: u8 = 0x01;
/// The recipient may switch the setting and remove people (docs/100 D26).
/// Never set in SetAskToJoin.
pub const ROOM_ASK_FLAG_KEEPER: u8 = 0x02;
const ROOM_ASK_FLAG_MASK: u8 = ROOM_ASK_FLAG_ON | ROOM_ASK_FLAG_KEEPER;

// RoomKnockEntry flags.
/// This knock's address was declined before in this room (docs/100 D9). The
/// address itself is never sent.
pub const ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE: u8 = 0x01;
const ROOM_KNOCK_ENTRY_FLAG_MASK: u8 = ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE;

// RoomKnockOutcome values (ROOM_EVENT_KNOCK_ANSWERED).
pub const ROOM_KNOCK_OUTCOME_LET_IN: u8 = 1;
pub const ROOM_KNOCK_OUTCOME_DECLINED: u8 = 2;
pub const ROOM_KNOCK_OUTCOME_CANCELLED: u8 = 3;
pub const ROOM_KNOCK_OUTCOME_EXPIRED: u8 = 4;
const ROOM_KNOCK_OUTCOME_MAX: u8 = ROOM_KNOCK_OUTCOME_EXPIRED;

// RoomShareEnded reasons (ROOM_EVENT_SHARE_ENDED, docs/100 §5.11).
/// Shared from the browser.
pub const ROOM_SHARE_ENDED_BROWSER: u8 = 1;
/// Stopped from the call.
pub const ROOM_SHARE_ENDED_STOPPED: u8 = 2;
/// You left the call.
pub const ROOM_SHARE_ENDED_LEFT: u8 = 3;
pub const ROOM_SHARE_ENDED_REMOVED: u8 = 4;
pub const ROOM_SHARE_ENDED_REPLACED: u8 = 5;
/// Moved to the desktop app (to the owner).
pub const ROOM_SHARE_ENDED_TO_DESKTOP: u8 = 6;
const ROOM_SHARE_ENDED_MAX: u8 = ROOM_SHARE_ENDED_TO_DESKTOP;

// RoomCamera flags (R89).
/// Set while the camera's publisher session is up; clear means the camera is
/// in its publisher grace.
pub const ROOM_CAMERA_FLAG_LIVE: u8 = 0x01;
const ROOM_CAMERA_FLAG_MASK: u8 = ROOM_CAMERA_FLAG_LIVE;

// VoiceRosterUpdated flags (R79).
/// Set while the bridge watches the room's Mumble channel (the observer is
/// connected and in it). Clear means voice is unavailable right now; the
/// roster is then empty.
pub const ROOM_VOICE_ROSTER_FLAG_AVAILABLE: u8 = 0x01;
const ROOM_VOICE_ROSTER_FLAG_MASK: u8 = ROOM_VOICE_ROSTER_FLAG_AVAILABLE;

// VoicePrivacy flags (R91).
/// Set while the room's voice channel is verified private: at least one
/// voice session is joined and every joined session read the channel's lock
/// back (docs/95 D13).
pub const ROOM_VOICE_PRIVACY_FLAG_PRIVATE: u8 = 0x01;
const ROOM_VOICE_PRIVACY_FLAG_MASK: u8 = ROOM_VOICE_PRIVACY_FLAG_PRIVATE;

// Voice roster entry kinds (R79).
/// A native Mumble user (not a participant).
pub const ROOM_VOICE_KIND_MUMBLE: u8 = 0;
/// A bridged gawk participant; `participant_id` says which, and the roster
/// shows its gawk nickname.
pub const ROOM_VOICE_KIND_GAWK: u8 = 1;
const ROOM_VOICE_KIND_MAX: u8 = ROOM_VOICE_KIND_GAWK;

// Voice roster entry flags (R79).
pub const ROOM_VOICE_USER_SELF_MUTE: u8 = 0x01;
pub const ROOM_VOICE_USER_SELF_DEAF: u8 = 0x02;
/// Server mute.
pub const ROOM_VOICE_USER_MUTE: u8 = 0x04;
/// Server deafen.
pub const ROOM_VOICE_USER_DEAF: u8 = 0x08;
pub const ROOM_VOICE_USER_SUPPRESSED: u8 = 0x10;
const ROOM_VOICE_USER_FLAG_MASK: u8 = 0x1f;

// RoomEndReason values (RoomEvent.RoomEnding).
pub const ROOM_END_REASON_EMPTY: u8 = 1;
pub const ROOM_END_REASON_CREATOR: u8 = 2;
pub const ROOM_END_REASON_OPERATOR: u8 = 3;

// RoomDetachReason values (RoomEvent.AttachmentRemoved).
pub const ROOM_DETACH_REASON_PUBLISHER: u8 = 0;
pub const ROOM_DETACH_REASON_CREATOR: u8 = 1;
pub const ROOM_DETACH_REASON_EXPIRED: u8 = 2;
pub const ROOM_DETACH_REASON_ROOM_END: u8 = 3;
/// The attachment's owner was removed from the room (R97, docs/100 §5.6).
pub const ROOM_DETACH_REASON_REMOVED: u8 = 4;

// RoomRejectReason values (RoomEvent.CommandRejected). Every distinct
// failure a command can hit crosses the wire as its own reason, never a
// catch-all.
/// -max-room-broadcasts (or the CR's override) reached.
pub const ROOM_REJECT_LIMIT: u8 = 1;
/// The attach resume token does not verify.
pub const ROOM_REJECT_BAD_PROOF: u8 = 2;
/// The broadcast is unknown to the fleet, or the attachment to detach does
/// not exist.
pub const ROOM_REJECT_NOT_FOUND: u8 = 3;
/// The participant lacks the grant (attach without the attach secret,
/// detach-other / end without the creator token).
pub const ROOM_REJECT_FORBIDDEN: u8 = 4;
/// The broadcast is attached to another room (D1: at most one room per
/// broadcast).
pub const ROOM_REJECT_ALREADY_ATTACHED: u8 = 5;
/// The relay does not implement the command kind (a reserved
/// chat/voice/camera command on a relay without it).
pub const ROOM_REJECT_UNSUPPORTED: u8 = 6;
/// The command needs the API server and it is unreachable (docs/44 §6, fail
/// closed).
pub const ROOM_REJECT_UNAVAILABLE: u8 = 7;
/// The knock was already answered, cancelled or expired, or the participant
/// to remove has left (R97, docs/100 D5).
pub const ROOM_REJECT_GONE: u8 = 8;

// --- structs -----------------------------------------------------------------

/// The parsed contents of a RoomHello record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RoomHello<'a> {
    /// The room protocol version; [`ROOM_PROTOCOL_VERSION`] today.
    pub protocol: u8,
    /// One of the `ROOM_CLIENT_*` constants.
    pub client_kind: u8,
    /// The requested `ROOM_CAP_*` bitmap (0 in v1 clients).
    pub want_caps: u8,
    /// The requested display name; may be empty (the relay then assigns one).
    pub nickname: &'a str,
}

/// One attached broadcast as carried in RoomState and the attachment events.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomAttachment<'a> {
    /// Normalized (upper-case) broadcast ID, exactly [`BROADCAST_ID_LENGTH`]
    /// bytes once parsed; append normalizes and validates it too.
    pub broadcast_id: String,
    pub label: &'a str,
    pub live: bool,
    pub viewer_count: u32,
}

/// One participant as carried in RoomState and the participant events.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RoomParticipant<'a> {
    pub id: u16,
    /// One of the `ROOM_CLIENT_*` constants.
    pub kind: u8,
    /// `ROOM_PARTICIPANT_FLAG_*` bitmap.
    pub flags: u8,
    pub nickname: &'a str,
    /// Reserved (docs/44 §4.11); empty in v1.
    pub identity: &'a str,
}

/// The parsed contents of a RoomState record.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomState<'a> {
    /// `ROOM_STATE_FLAG_*` bitmap.
    pub flags: u8,
    /// `ROOM_CAP_*` bitmap advertised by the room.
    pub caps: u8,
    pub seq: u32,
    pub your_id: u16,
    pub code: &'a str,
    pub display_name: &'a str,
    /// Empty, or exactly [`ROOM_CREATOR_TOKEN_SIZE`] bytes. Borrows the input
    /// on parse.
    pub creator_token: &'a [u8],
    /// Empty, or exactly [`ROOM_KEY_SIZE`] bytes: the room's HMAC'd key, the
    /// /statusz and telemetry handle, never the code. Borrows the input.
    pub key: &'a [u8],
    pub attachments: Vec<RoomAttachment<'a>>,
    pub participants: Vec<RoomParticipant<'a>>,
}

/// The parsed contents of a RoomEvent record. Which fields are meaningful
/// depends on `kind` (see the module layout comment).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomEvent<'a> {
    pub seq: u32,
    /// One of the `ROOM_EVENT_*` constants.
    pub kind: u8,
    /// Set for ParticipantJoined / ParticipantUpdated; only its `id` for
    /// ParticipantLeft.
    pub participant: RoomParticipant<'a>,
    /// Set for AttachmentAdded / AttachmentUpdated; only its `broadcast_id`
    /// for AttachmentRemoved.
    pub attachment: RoomAttachment<'a>,
    /// The `ROOM_END_REASON_*` (RoomEnding), `ROOM_DETACH_REASON_*`
    /// (AttachmentRemoved) or `ROOM_REJECT_*` (CommandRejected).
    pub reason: u8,
    /// The rejected command's kind (CommandRejected).
    pub command: u8,
    /// The human-readable rejection detail (CommandRejected).
    pub message: &'a str,
    /// A VoiceTicket event's bridge URL (R79).
    pub voice_url: &'a str,
    /// A VoiceTicket event's ticket (R79); borrows the input on parse.
    pub voice_ticket: &'a [u8],
    /// A VoiceRosterUpdated event's `ROOM_VOICE_ROSTER_FLAG_*` bitmap (R79).
    pub voice_flags: u8,
    /// A VoiceRosterUpdated event's entries (R79).
    pub voice_roster: Vec<VoiceRosterEntry<'a>>,
    /// A VoicePrivacy event's `ROOM_VOICE_PRIVACY_FLAG_*` bitmap (R91).
    pub voice_privacy_flags: u8,
    /// A VoiceListening event's participant IDs, strictly ascending (R91).
    pub voice_listening: Vec<u16>,
    /// A CameraTicket event's publish ticket nonce (R89), exactly
    /// [`CAMERA_NONCE_SIZE`] bytes; borrows the input on parse.
    pub camera_nonce: &'a [u8],
    /// A CameraTicket event's publish ticket (R89); borrows the input.
    pub camera_ticket: &'a [u8],
    /// A CameraRosterUpdated event's cameras (R89).
    pub cameras: Vec<RoomCamera>,
    /// A CameraRosterUpdated event's stream owners (R89, docs/93 D4).
    pub stream_owners: Vec<RoomStreamOwner>,
    /// A CameraViewTicket event's ticket (R89); borrows the input on parse.
    pub camera_view_ticket: &'a [u8],
    /// How long a CameraViewTicket event's ticket stays valid, in
    /// milliseconds from when the relay sent it (R89). Never 0.
    pub camera_view_ttl_millis: u32,
    /// A TelemetryHello event's hello (R93): `broadcast_key` holds the room
    /// key, [`ROOM_KEY_SIZE`] bytes. Token and key borrow the input on parse.
    pub telemetry_hello: TelemetryHello<'a>,
    /// A TelemetryHello event's advertised ingest URL (R93); empty for none.
    pub telemetry_url: &'a str,
    /// A KnockQueue event's waiting list (R97); the wire requires ascending
    /// knock IDs.
    pub knocks: Vec<RoomKnockEntry<'a>>,
    /// A KnockAnswered event's knock (R97).
    pub knock_id: u16,
    /// A KnockAnswered event's `ROOM_KNOCK_OUTCOME_*` (R97).
    pub knock_outcome: u8,
    /// Who answered a KnockAnswered event's knock; 0 for cancelled and
    /// expired (R97).
    pub knock_by: u16,
    /// An AskToJoin event's `ROOM_ASK_FLAG_*` bitmap (R97).
    pub ask_flags: u8,
    /// A Pass event's pass, exactly [`ROOM_PASS_SIZE`] bytes (R97); borrows
    /// the input on parse.
    pub pass: &'a [u8],
    /// A ShareHandoff event's share ticket (R97); borrows the input.
    pub share_ticket: &'a [u8],
    /// A ShareHandoff event's claim key, exactly [`SHARE_CLAIM_KEY_SIZE`]
    /// bytes (R97); borrows the input.
    pub share_claim_key: &'a [u8],
    /// A CompanionKey event's key, exactly [`COMPANION_KEY_SIZE`] bytes
    /// (R97); borrows the input.
    pub companion_key: &'a [u8],
    /// A ReportAck event's report ID: the reporter's own number (R100).
    pub report_id: u16,
}

/// One person waiting to be let in (R97, docs/100 §5.4, KnockQueue).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RoomKnockEntry<'a> {
    pub knock_id: u16,
    /// `ROOM_KNOCK_ENTRY_FLAG_*` bitmap.
    pub flags: u8,
    /// How long they have waited, in whole seconds.
    pub waited: u16,
    /// Never empty.
    pub nickname: &'a str,
}

/// One camera on a room's camera roster (R89, CameraRosterUpdated).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomCamera {
    /// Whose camera.
    pub participant_id: u16,
    /// Normalized (upper-case) broadcast ID, see [`RoomAttachment`].
    pub broadcast_id: String,
    pub live: bool,
}

/// Which participant attached one of the room's attachments (R89, docs/93
/// D4).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomStreamOwner {
    /// The attachment's broadcast ID, normalized.
    pub broadcast_id: String,
    pub participant_id: u16,
}

/// One person in a room's Mumble channel (R79, VoiceRosterUpdated).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VoiceRosterEntry<'a> {
    /// The Mumble session ID.
    pub session: u32,
    /// One of the `ROOM_VOICE_KIND_*` constants.
    pub kind: u8,
    /// The bridged participant's ID; 0 for a native Mumble user.
    pub participant_id: u16,
    /// `ROOM_VOICE_USER_*` bitmap.
    pub flags: u8,
    pub name: &'a str,
}

/// The parsed contents of a RoomCommand record.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomCommand<'a> {
    /// One of the `ROOM_COMMAND_*` constants.
    pub kind: u8,
    /// Set for Attach / Detach / CameraAttach (normalized, see
    /// [`RoomAttachment`]).
    pub broadcast_id: String,
    /// The attach proof (Attach and CameraAttach), exactly
    /// [`RESUME_TOKEN_SIZE`] bytes. Borrows the input on parse.
    pub resume_token: &'a [u8],
    /// The publish ticket's nonce (CameraAttach only, R89), exactly
    /// [`CAMERA_NONCE_SIZE`] bytes. Borrows the input on parse.
    pub camera_nonce: &'a [u8],
    /// The attachment label (Attach only).
    pub label: &'a str,
    /// The new nickname (SetNickname only).
    pub nickname: &'a str,
    /// The attach secret (PresentSecret only). A credential: never logged.
    pub secret: &'a str,
    /// The knock answered (Admit, Decline; R97). 0 in Admit is everyone.
    pub knock_id: u16,
    /// SetAskToJoin's flags: [`ROOM_ASK_FLAG_ON`] only (R97).
    pub ask_flags: u8,
    /// The participant to remove (Remove, R97).
    pub participant_id: u16,
    /// ClaimShare's key, exactly [`SHARE_CLAIM_KEY_SIZE`] bytes (R97).
    /// Borrows the input on parse.
    pub claim_key: &'a [u8],
    /// A Report's own number, echoed in its ack (R100).
    pub report_id: u16,
    /// A Report's category and note (R100); the note borrows the input.
    pub report: Report<'a>,
    /// A Report's target (R100).
    pub report_target: ReportTarget<'a>,
}

/// Who or what a room report is about (R100). Which fields are set depends
/// on `kind` (`REPORT_TARGET_*`).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReportTarget<'a> {
    pub kind: u8,
    /// A stream target's broadcast (normalized).
    pub broadcast_id: String,
    /// A person target's participant ID.
    pub participant_id: u16,
    /// A native Mumble user's roster session.
    pub voice_session: u32,
    /// A native Mumble user's name; borrows the input on parse.
    pub voice_name: &'a str,
}

// --- record framing ----------------------------------------------------------

/// Frames one already-encoded room message (Version ‖ Type ‖ payload, as
/// produced by the `append_room_*` functions) as a length-prefixed record
/// for a room control stream.
pub fn append_room_record(dst: &mut Vec<u8>, msg: &[u8]) -> Result<(), WireError> {
    if msg.len() < 2 || msg.len() > MAX_ROOM_RECORD_SIZE {
        return Err(WireError::BadRoomRecord);
    }
    dst.extend_from_slice(&(msg.len() as u16).to_be_bytes());
    dst.extend_from_slice(msg);
    Ok(())
}

/// Validates a room record's length prefix and returns the framed message
/// length. Exists so a stream reader never allocates from an unvalidated
/// length. A header shorter than [`ROOM_RECORD_HEADER_SIZE`] is
/// `ShortDatagram` ("read more"); a length outside 2..=MAX_ROOM_RECORD_SIZE
/// is `BadRoomRecord` (framing corruption; abandon the stream).
pub fn parse_room_record_length(hdr: &[u8]) -> Result<usize, WireError> {
    if hdr.len() < ROOM_RECORD_HEADER_SIZE {
        return Err(WireError::ShortDatagram {
            len: hdr.len(),
            need: ROOM_RECORD_HEADER_SIZE,
        });
    }
    let n = u16::from_be_bytes([hdr[0], hdr[1]]) as usize;
    if !(2..=MAX_ROOM_RECORD_SIZE).contains(&n) {
        return Err(WireError::BadRoomRecord);
    }
    Ok(n)
}

// --- shared field helpers ----------------------------------------------------

pub(crate) fn check_prefix(msg: &[u8], msg_type: u8, min_len: usize) -> Result<(), WireError> {
    if msg.len() < min_len {
        return Err(WireError::ShortDatagram {
            len: msg.len(),
            need: min_len,
        });
    }
    if msg[0] != VERSION {
        return Err(WireError::BadVersion(msg[0]));
    }
    if msg[1] != msg_type {
        return Err(WireError::BadType {
            got: msg[1],
            want: msg_type,
        });
    }
    Ok(())
}

/// Mirrors broadcastid.Normalize: upper-case, exactly BROADCAST_ID_LENGTH
/// bytes, every byte in the alphabet. Reuses the crate's alphabet; the only
/// place the room parsers allocate. Public as a helper, not a wire type: the
/// engine's `gawk://watch/<ID>` parser validates with it (docs/68 D2).
pub fn normalize_broadcast_id(raw: &[u8]) -> Option<String> {
    if raw.len() != BROADCAST_ID_LENGTH {
        return None;
    }
    let upper: Vec<u8> = raw.iter().map(u8::to_ascii_uppercase).collect();
    if !upper
        .iter()
        .all(|b| BROADCAST_ID_ALPHABET.as_bytes().contains(b))
    {
        return None;
    }
    // Alphabet bytes are ASCII, so this cannot fail after the check above.
    String::from_utf8(upper).ok()
}

/// A bounds-checked cursor over one record. Every read reports an overrun
/// through the record's sentinel error rather than panicking.
pub(crate) struct Reader<'a> {
    buf: &'a [u8],
    off: usize,
    sentinel: WireError,
}

impl<'a> Reader<'a> {
    pub(crate) fn new(buf: &'a [u8], sentinel: WireError) -> Self {
        Reader {
            buf,
            off: 2,
            sentinel,
        }
    }

    pub(crate) fn fail<T>(&self) -> Result<T, WireError> {
        Err(self.sentinel.clone())
    }

    pub(crate) fn take(&mut self, n: usize) -> Result<&'a [u8], WireError> {
        if self.off + n > self.buf.len() {
            return self.fail();
        }
        let v = &self.buf[self.off..self.off + n];
        self.off += n;
        Ok(v)
    }

    pub(crate) fn u8(&mut self) -> Result<u8, WireError> {
        Ok(self.take(1)?[0])
    }

    pub(crate) fn u16(&mut self) -> Result<u16, WireError> {
        let b = self.take(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    pub(crate) fn u32(&mut self) -> Result<u32, WireError> {
        let b = self.take(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    /// Reads a uint8-length-prefixed byte field, bounded by `max`.
    fn bytes8(&mut self, max: usize) -> Result<&'a [u8], WireError> {
        let n = self.u8()? as usize;
        if n > max {
            return self.fail();
        }
        self.take(n)
    }

    /// Reads a uint16-length-prefixed byte field, bounded by `max` (R79's
    /// VoiceTicket event: the bridge URL and the ticket).
    fn bytes16(&mut self, max: usize) -> Result<&'a [u8], WireError> {
        let n = self.u16()? as usize;
        if n > max {
            return self.fail();
        }
        self.take(n)
    }

    /// Reads one voice roster entry (R79, docs/80 D15).
    fn voice_roster_entry(&mut self) -> Result<VoiceRosterEntry<'a>, WireError> {
        let session = self.u32()?;
        let kind = self.u8()?;
        if kind > ROOM_VOICE_KIND_MAX {
            return self.fail();
        }
        let participant_id = self.u16()?;
        let flags = self.u8()?;
        if flags & !ROOM_VOICE_USER_FLAG_MASK != 0 {
            return self.fail();
        }
        let name = self.str8(MAX_VOICE_NAME_LEN)?;
        Ok(VoiceRosterEntry {
            session,
            kind,
            participant_id,
            flags,
            name,
        })
    }

    /// Reads one camera roster entry (R89, docs/93 §5.1).
    fn camera(&mut self) -> Result<RoomCamera, WireError> {
        let participant_id = self.u16()?;
        let broadcast_id = self.broadcast_id()?;
        let flags = self.u8()?;
        if flags & !ROOM_CAMERA_FLAG_MASK != 0 {
            return self.fail();
        }
        Ok(RoomCamera {
            participant_id,
            broadcast_id,
            live: flags & ROOM_CAMERA_FLAG_LIVE != 0,
        })
    }

    /// Reads one knock entry (R97, docs/100 §5.4); `prev` is the previous
    /// entry's knock ID (0 before the first), which this one must exceed.
    fn knock_entry(&mut self, prev: u16) -> Result<RoomKnockEntry<'a>, WireError> {
        let knock_id = self.u16()?;
        if knock_id <= prev {
            return self.fail();
        }
        let flags = self.u8()?;
        if flags & !ROOM_KNOCK_ENTRY_FLAG_MASK != 0 {
            return self.fail();
        }
        let waited = self.u16()?;
        let nickname = self.str8(MAX_ROOM_NICKNAME_LEN)?;
        if nickname.is_empty() {
            return self.fail();
        }
        Ok(RoomKnockEntry {
            knock_id,
            flags,
            waited,
            nickname,
        })
    }

    /// Reads one stream owner entry (R89, docs/93 D4).
    fn stream_owner(&mut self) -> Result<RoomStreamOwner, WireError> {
        let broadcast_id = self.broadcast_id()?;
        let participant_id = self.u16()?;
        Ok(RoomStreamOwner {
            broadcast_id,
            participant_id,
        })
    }

    /// Reads a uint8-length-prefixed UTF-8 string field, bounded by `max`.
    pub(crate) fn str8(&mut self, max: usize) -> Result<&'a str, WireError> {
        let b = self.bytes8(max)?;
        match std::str::from_utf8(b) {
            Ok(s) => Ok(s),
            Err(_) => self.fail(),
        }
    }

    /// Reads a uint8-length-prefixed broadcast ID and normalizes it.
    fn broadcast_id(&mut self) -> Result<String, WireError> {
        let raw = self.bytes8(BROADCAST_ID_LENGTH)?;
        match normalize_broadcast_id(raw) {
            Some(id) => Ok(id),
            None => self.fail(),
        }
    }

    fn attachment(&mut self) -> Result<RoomAttachment<'a>, WireError> {
        let broadcast_id = self.broadcast_id()?;
        let label = self.str8(MAX_ROOM_LABEL_LEN)?;
        let flags = self.u8()?;
        if flags & !ROOM_ATTACHMENT_FLAG_MASK != 0 {
            return self.fail();
        }
        let viewer_count = self.u32()?;
        Ok(RoomAttachment {
            broadcast_id,
            label,
            live: flags & ROOM_ATTACHMENT_FLAG_LIVE != 0,
            viewer_count,
        })
    }

    fn participant(&mut self) -> Result<RoomParticipant<'a>, WireError> {
        let id = self.u16()?;
        let kind = self.u8()?;
        if kind > ROOM_CLIENT_KIND_MAX {
            return self.fail();
        }
        let flags = self.u8()?;
        if flags & !ROOM_PARTICIPANT_FLAG_MASK != 0 {
            return self.fail();
        }
        let nickname = self.str8(MAX_ROOM_NICKNAME_LEN)?;
        let identity = self.str8(MAX_ROOM_IDENTITY_LEN)?;
        Ok(RoomParticipant {
            id,
            kind,
            flags,
            nickname,
            identity,
        })
    }

    /// Asserts the record was consumed exactly (house strictness).
    pub(crate) fn done(&self) -> Result<(), WireError> {
        if self.off != self.buf.len() {
            return self.fail();
        }
        Ok(())
    }
}

pub(crate) fn append_str8(
    dst: &mut Vec<u8>,
    s: &str,
    max: usize,
    sentinel: WireError,
) -> Result<(), WireError> {
    // A &str is UTF-8 by construction; only the length can be wrong here
    // (the Go original also rejects invalid UTF-8 on append).
    if s.len() > max {
        return Err(sentinel);
    }
    dst.push(s.len() as u8);
    dst.extend_from_slice(s.as_bytes());
    Ok(())
}

fn append_broadcast_id(dst: &mut Vec<u8>, id: &str, sentinel: WireError) -> Result<(), WireError> {
    let norm = normalize_broadcast_id(id.as_bytes()).ok_or(sentinel)?;
    dst.push(norm.len() as u8);
    dst.extend_from_slice(norm.as_bytes());
    Ok(())
}

fn append_room_attachment(
    dst: &mut Vec<u8>,
    a: &RoomAttachment<'_>,
    sentinel: WireError,
) -> Result<(), WireError> {
    append_broadcast_id(dst, &a.broadcast_id, sentinel.clone())?;
    append_str8(dst, a.label, MAX_ROOM_LABEL_LEN, sentinel)?;
    let flags = if a.live { ROOM_ATTACHMENT_FLAG_LIVE } else { 0 };
    dst.push(flags);
    dst.extend_from_slice(&a.viewer_count.to_be_bytes());
    Ok(())
}

fn append_room_participant(
    dst: &mut Vec<u8>,
    p: &RoomParticipant<'_>,
    sentinel: WireError,
) -> Result<(), WireError> {
    if p.kind > ROOM_CLIENT_KIND_MAX || p.flags & !ROOM_PARTICIPANT_FLAG_MASK != 0 {
        return Err(sentinel);
    }
    dst.extend_from_slice(&p.id.to_be_bytes());
    dst.extend_from_slice(&[p.kind, p.flags]);
    append_str8(dst, p.nickname, MAX_ROOM_NICKNAME_LEN, sentinel.clone())?;
    append_str8(dst, p.identity, MAX_ROOM_IDENTITY_LEN, sentinel)
}

// --- RoomHello (0x13) --------------------------------------------------------

/// Appends a RoomHello message.
pub fn append_room_hello(dst: &mut Vec<u8>, h: &RoomHello<'_>) -> Result<(), WireError> {
    if h.protocol != ROOM_PROTOCOL_VERSION
        || h.client_kind > ROOM_CLIENT_KIND_MAX
        || h.want_caps & !ROOM_CAP_MASK != 0
    {
        return Err(WireError::BadRoomHello);
    }
    dst.extend_from_slice(&[
        VERSION,
        TYPE_ROOM_HELLO,
        h.protocol,
        h.client_kind,
        h.want_caps,
    ]);
    append_str8(
        dst,
        h.nickname,
        MAX_ROOM_NICKNAME_LEN,
        WireError::BadRoomHello,
    )
}

/// Parses a RoomHello message. Strict: exact length, known protocol version
/// and client kind, reserved capability bits zero.
pub fn parse_room_hello(msg: &[u8]) -> Result<RoomHello<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_HELLO, 6)?;
    let mut r = Reader::new(msg, WireError::BadRoomHello);
    let protocol = r.u8()?;
    if protocol != ROOM_PROTOCOL_VERSION {
        return r.fail();
    }
    let client_kind = r.u8()?;
    if client_kind > ROOM_CLIENT_KIND_MAX {
        return r.fail();
    }
    let want_caps = r.u8()?;
    if want_caps & !ROOM_CAP_MASK != 0 {
        return r.fail();
    }
    let nickname = r.str8(MAX_ROOM_NICKNAME_LEN)?;
    r.done()?;
    Ok(RoomHello {
        protocol,
        client_kind,
        want_caps,
        nickname,
    })
}

// --- RoomState (0x14) --------------------------------------------------------

/// Appends a RoomState message (relay-originated; mirrored by rule like every
/// other message).
pub fn append_room_state(dst: &mut Vec<u8>, s: &RoomState<'_>) -> Result<(), WireError> {
    if s.flags & !ROOM_STATE_FLAG_MASK != 0
        || s.caps & !ROOM_CAP_MASK != 0
        || s.code.is_empty()
        || (!s.creator_token.is_empty() && s.creator_token.len() != ROOM_CREATOR_TOKEN_SIZE)
        || (!s.key.is_empty() && s.key.len() != ROOM_KEY_SIZE)
        || s.attachments.len() > 255
        || s.participants.len() > 65535
    {
        return Err(WireError::BadRoomState);
    }
    let start = dst.len();
    dst.extend_from_slice(&[VERSION, TYPE_ROOM_STATE, s.flags, s.caps]);
    dst.extend_from_slice(&s.seq.to_be_bytes());
    dst.extend_from_slice(&s.your_id.to_be_bytes());
    append_str8(dst, s.code, MAX_ROOM_CODE_LEN, WireError::BadRoomState)?;
    append_str8(
        dst,
        s.display_name,
        MAX_ROOM_DISPLAY_NAME_LEN,
        WireError::BadRoomState,
    )?;
    dst.push(s.creator_token.len() as u8);
    dst.extend_from_slice(s.creator_token);
    dst.push(s.key.len() as u8);
    dst.extend_from_slice(s.key);
    dst.push(s.attachments.len() as u8);
    for a in &s.attachments {
        append_room_attachment(dst, a, WireError::BadRoomState)?;
    }
    dst.extend_from_slice(&(s.participants.len() as u16).to_be_bytes());
    for p in &s.participants {
        append_room_participant(dst, p, WireError::BadRoomState)?;
    }
    if dst.len() - start > MAX_ROOM_RECORD_SIZE {
        return Err(WireError::BadRoomState);
    }
    Ok(())
}

/// Parses a RoomState message. The returned `creator_token` and strings
/// borrow `msg`. Strict: exact length, reserved bits zero.
pub fn parse_room_state(msg: &[u8]) -> Result<RoomState<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_STATE, 16)?;
    let mut r = Reader::new(msg, WireError::BadRoomState);
    let flags = r.u8()?;
    if flags & !ROOM_STATE_FLAG_MASK != 0 {
        return r.fail();
    }
    let caps = r.u8()?;
    if caps & !ROOM_CAP_MASK != 0 {
        return r.fail();
    }
    let seq = r.u32()?;
    let your_id = r.u16()?;
    let code = r.str8(MAX_ROOM_CODE_LEN)?;
    if code.is_empty() {
        return r.fail();
    }
    let display_name = r.str8(MAX_ROOM_DISPLAY_NAME_LEN)?;
    let creator_token = r.bytes8(ROOM_CREATOR_TOKEN_SIZE)?;
    if !creator_token.is_empty() && creator_token.len() != ROOM_CREATOR_TOKEN_SIZE {
        return r.fail();
    }
    let key = r.bytes8(ROOM_KEY_SIZE)?;
    if !key.is_empty() && key.len() != ROOM_KEY_SIZE {
        return r.fail();
    }
    let n = r.u8()? as usize;
    let mut attachments = Vec::with_capacity(n);
    for _ in 0..n {
        attachments.push(r.attachment()?);
    }
    let m = r.u16()? as usize;
    // Each participant record is at least 6 bytes; never pre-size past what
    // the record can actually hold from an untrusted count.
    let mut participants = Vec::with_capacity(m.min(msg.len() / 6));
    for _ in 0..m {
        participants.push(r.participant()?);
    }
    r.done()?;
    Ok(RoomState {
        flags,
        caps,
        seq,
        your_id,
        code,
        display_name,
        creator_token,
        key,
        attachments,
        participants,
    })
}

// --- RoomEvent (0x15) --------------------------------------------------------

/// Appends a RoomEvent message (relay-originated; mirrored by rule). An
/// unknown kind is refused with `UnknownRoomKind`: an emitter only produces
/// what it implements.
pub fn append_room_event(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    let start = dst.len();
    dst.extend_from_slice(&[VERSION, TYPE_ROOM_EVENT]);
    dst.extend_from_slice(&e.seq.to_be_bytes());
    dst.push(e.kind);
    let res = match e.kind {
        ROOM_EVENT_PARTICIPANT_JOINED | ROOM_EVENT_PARTICIPANT_UPDATED => {
            append_room_participant(dst, &e.participant, WireError::BadRoomEvent)
        }
        ROOM_EVENT_PARTICIPANT_LEFT => {
            dst.extend_from_slice(&e.participant.id.to_be_bytes());
            Ok(())
        }
        ROOM_EVENT_ATTACHMENT_ADDED | ROOM_EVENT_ATTACHMENT_UPDATED => {
            append_room_attachment(dst, &e.attachment, WireError::BadRoomEvent)
        }
        ROOM_EVENT_ATTACHMENT_REMOVED => {
            append_broadcast_id(dst, &e.attachment.broadcast_id, WireError::BadRoomEvent).map(
                |()| {
                    dst.push(e.reason);
                },
            )
        }
        ROOM_EVENT_ROOM_ENDING => {
            dst.push(e.reason);
            Ok(())
        }
        ROOM_EVENT_COMMAND_REJECTED => {
            dst.extend_from_slice(&[e.command, e.reason]);
            append_str8(
                dst,
                e.message,
                MAX_ROOM_REJECT_MESSAGE_LEN,
                WireError::BadRoomEvent,
            )
        }
        ROOM_EVENT_VOICE_TICKET => append_voice_ticket(dst, e),
        ROOM_EVENT_VOICE_ROSTER_UPDATED => append_voice_roster(dst, e),
        ROOM_EVENT_VOICE_PRIVACY => {
            if e.voice_privacy_flags & !ROOM_VOICE_PRIVACY_FLAG_MASK != 0 {
                Err(WireError::BadRoomEvent)
            } else {
                dst.push(e.voice_privacy_flags);
                Ok(())
            }
        }
        ROOM_EVENT_VOICE_LISTENING => append_voice_listening(dst, e),
        ROOM_EVENT_CAMERA_TICKET => append_camera_ticket(dst, e),
        ROOM_EVENT_CAMERA_ROSTER_UPDATED => append_camera_roster(dst, e),
        ROOM_EVENT_CAMERA_VIEW_TICKET => append_camera_view_ticket(dst, e),
        ROOM_EVENT_TELEMETRY_HELLO => append_room_telemetry_hello(dst, e),
        ROOM_EVENT_KNOCK_QUEUE => append_knock_queue(dst, e),
        ROOM_EVENT_KNOCK_ANSWERED => {
            if e.knock_id == 0 || e.knock_outcome == 0 || e.knock_outcome > ROOM_KNOCK_OUTCOME_MAX {
                Err(WireError::BadRoomEvent)
            } else {
                dst.extend_from_slice(&e.knock_id.to_be_bytes());
                dst.push(e.knock_outcome);
                dst.extend_from_slice(&e.knock_by.to_be_bytes());
                Ok(())
            }
        }
        ROOM_EVENT_ASK_TO_JOIN => {
            if e.ask_flags & !ROOM_ASK_FLAG_MASK != 0 {
                Err(WireError::BadRoomEvent)
            } else {
                dst.push(e.ask_flags);
                Ok(())
            }
        }
        ROOM_EVENT_PASS => {
            if e.pass.len() != ROOM_PASS_SIZE {
                Err(WireError::BadRoomEvent)
            } else {
                dst.push(e.pass.len() as u8);
                dst.extend_from_slice(e.pass);
                Ok(())
            }
        }
        ROOM_EVENT_REMOVED => Ok(()),
        ROOM_EVENT_SHARE_HANDOFF => {
            if e.share_ticket.is_empty()
                || e.share_ticket.len() > MAX_SHARE_TICKET_LEN
                || e.share_claim_key.len() != SHARE_CLAIM_KEY_SIZE
            {
                Err(WireError::BadRoomEvent)
            } else {
                dst.push(e.share_ticket.len() as u8);
                dst.extend_from_slice(e.share_ticket);
                dst.extend_from_slice(e.share_claim_key);
                Ok(())
            }
        }
        ROOM_EVENT_COMPANION_KEY => {
            if e.companion_key.len() != COMPANION_KEY_SIZE {
                Err(WireError::BadRoomEvent)
            } else {
                dst.extend_from_slice(e.companion_key);
                Ok(())
            }
        }
        ROOM_EVENT_SHARE_ENDED => {
            if e.reason == 0 || e.reason > ROOM_SHARE_ENDED_MAX {
                Err(WireError::BadRoomEvent)
            } else {
                dst.push(e.reason);
                Ok(())
            }
        }
        ROOM_EVENT_REPORT_ACK => {
            dst.extend_from_slice(&e.report_id.to_be_bytes());
            Ok(())
        }
        ROOM_EVENT_STREAM_OWNERS => {
            if e.stream_owners.len() > MAX_ROOM_STREAM_OWNERS {
                return Err(WireError::BadRoomEvent);
            }
            dst.push(e.stream_owners.len() as u8);
            for o in &e.stream_owners {
                append_broadcast_id(dst, &o.broadcast_id, WireError::BadRoomEvent)?;
                dst.extend_from_slice(&o.participant_id.to_be_bytes());
            }
            Ok(())
        }
        kind => Err(WireError::UnknownRoomKind { seq: e.seq, kind }),
    };
    // Every kind is bounded by one record (R79 added the check on the Go
    // side with the roster, the first event that could reach it).
    let res = res.and_then(|()| {
        if dst.len() - start > MAX_ROOM_RECORD_SIZE {
            Err(WireError::BadRoomEvent)
        } else {
            Ok(())
        }
    });
    if res.is_err() {
        dst.truncate(start);
    }
    res
}

fn append_voice_ticket(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.voice_url.is_empty()
        || e.voice_url.len() > MAX_VOICE_URL_LEN
        || e.voice_ticket.is_empty()
        || e.voice_ticket.len() > MAX_VOICE_TICKET_LEN
    {
        return Err(WireError::BadRoomEvent);
    }
    dst.extend_from_slice(&(e.voice_url.len() as u16).to_be_bytes());
    dst.extend_from_slice(e.voice_url.as_bytes());
    dst.extend_from_slice(&(e.voice_ticket.len() as u16).to_be_bytes());
    dst.extend_from_slice(e.voice_ticket);
    Ok(())
}

fn append_voice_roster(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.voice_flags & !ROOM_VOICE_ROSTER_FLAG_MASK != 0
        || e.voice_roster.len() > MAX_VOICE_ROSTER_ENTRIES
    {
        return Err(WireError::BadRoomEvent);
    }
    dst.push(e.voice_flags);
    dst.extend_from_slice(&(e.voice_roster.len() as u16).to_be_bytes());
    for v in &e.voice_roster {
        if v.kind > ROOM_VOICE_KIND_MAX || v.flags & !ROOM_VOICE_USER_FLAG_MASK != 0 {
            return Err(WireError::BadRoomEvent);
        }
        dst.extend_from_slice(&v.session.to_be_bytes());
        dst.push(v.kind);
        dst.extend_from_slice(&v.participant_id.to_be_bytes());
        dst.push(v.flags);
        append_str8(dst, v.name, MAX_VOICE_NAME_LEN, WireError::BadRoomEvent)?;
    }
    Ok(())
}

fn append_voice_listening(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.voice_listening.len() > MAX_VOICE_ROSTER_ENTRIES {
        return Err(WireError::BadRoomEvent);
    }
    dst.extend_from_slice(&(e.voice_listening.len() as u16).to_be_bytes());
    let mut prev = 0u16;
    for &id in &e.voice_listening {
        // None 0 and strictly ascending: each ID is above the one before.
        if id <= prev {
            return Err(WireError::BadRoomEvent);
        }
        prev = id;
        dst.extend_from_slice(&id.to_be_bytes());
    }
    Ok(())
}

fn append_knock_queue(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.knocks.len() > MAX_ROOM_KNOCKS {
        return Err(WireError::BadRoomEvent);
    }
    dst.push(e.knocks.len() as u8);
    let mut prev = 0u16;
    for k in &e.knocks {
        if k.knock_id <= prev || k.flags & !ROOM_KNOCK_ENTRY_FLAG_MASK != 0 || k.nickname.is_empty()
        {
            return Err(WireError::BadRoomEvent);
        }
        prev = k.knock_id;
        dst.extend_from_slice(&k.knock_id.to_be_bytes());
        dst.push(k.flags);
        dst.extend_from_slice(&k.waited.to_be_bytes());
        append_str8(
            dst,
            k.nickname,
            MAX_ROOM_NICKNAME_LEN,
            WireError::BadRoomEvent,
        )?;
    }
    Ok(())
}

fn append_camera_ticket(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.camera_nonce.len() != CAMERA_NONCE_SIZE
        || e.camera_ticket.is_empty()
        || e.camera_ticket.len() > MAX_CAMERA_TICKET_LEN
    {
        return Err(WireError::BadRoomEvent);
    }
    dst.push(e.camera_nonce.len() as u8);
    dst.extend_from_slice(e.camera_nonce);
    dst.extend_from_slice(&(e.camera_ticket.len() as u16).to_be_bytes());
    dst.extend_from_slice(e.camera_ticket);
    Ok(())
}

fn append_camera_roster(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.cameras.len() > MAX_ROOM_CAMERAS || e.stream_owners.len() > MAX_ROOM_STREAM_OWNERS {
        return Err(WireError::BadRoomEvent);
    }
    dst.push(e.cameras.len() as u8);
    for c in &e.cameras {
        dst.extend_from_slice(&c.participant_id.to_be_bytes());
        append_broadcast_id(dst, &c.broadcast_id, WireError::BadRoomEvent)?;
        dst.push(if c.live { ROOM_CAMERA_FLAG_LIVE } else { 0 });
    }
    dst.push(e.stream_owners.len() as u8);
    for o in &e.stream_owners {
        append_broadcast_id(dst, &o.broadcast_id, WireError::BadRoomEvent)?;
        dst.extend_from_slice(&o.participant_id.to_be_bytes());
    }
    Ok(())
}

/// A TelemetryHello event's payload (R93, docs/97 §5.2).
fn append_room_telemetry_hello(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    let h = &e.telemetry_hello;
    if h.token.len() != TELEMETRY_SESSION_TOKEN_SIZE
        || h.broadcast_key.len() != ROOM_KEY_SIZE
        || e.telemetry_url.len() > MAX_TELEMETRY_ENDPOINT_URL_LEN
    {
        return Err(WireError::BadRoomEvent);
    }
    dst.push(if h.enabled { FLAG_TELEMETRY_ENABLED } else { 0 });
    dst.extend_from_slice(&h.report_interval_ms.to_be_bytes());
    dst.extend_from_slice(h.token);
    dst.extend_from_slice(h.broadcast_key);
    dst.extend_from_slice(&(e.telemetry_url.len() as u16).to_be_bytes());
    dst.extend_from_slice(e.telemetry_url.as_bytes());
    Ok(())
}

fn append_camera_view_ticket(dst: &mut Vec<u8>, e: &RoomEvent<'_>) -> Result<(), WireError> {
    if e.camera_view_ttl_millis == 0
        || e.camera_view_ticket.is_empty()
        || e.camera_view_ticket.len() > MAX_CAMERA_TICKET_LEN
    {
        return Err(WireError::BadRoomEvent);
    }
    dst.extend_from_slice(&e.camera_view_ttl_millis.to_be_bytes());
    dst.extend_from_slice(&(e.camera_view_ticket.len() as u16).to_be_bytes());
    dst.extend_from_slice(e.camera_view_ticket);
    Ok(())
}

/// Parses a RoomEvent message. An unknown kind (including the reserved
/// chat/voice/camera ranges) returns `UnknownRoomKind` carrying the `seq` and
/// `kind`, so a reader can skip it without losing its place in the sequence.
pub fn parse_room_event(msg: &[u8]) -> Result<RoomEvent<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_EVENT, 7)?;
    let mut r = Reader::new(msg, WireError::BadRoomEvent);
    let seq = r.u32()?;
    let kind = r.u8()?;
    let mut e = RoomEvent {
        seq,
        kind,
        ..RoomEvent::default()
    };
    match kind {
        ROOM_EVENT_PARTICIPANT_JOINED | ROOM_EVENT_PARTICIPANT_UPDATED => {
            e.participant = r.participant()?;
        }
        ROOM_EVENT_PARTICIPANT_LEFT => {
            e.participant.id = r.u16()?;
        }
        ROOM_EVENT_ATTACHMENT_ADDED | ROOM_EVENT_ATTACHMENT_UPDATED => {
            e.attachment = r.attachment()?;
        }
        ROOM_EVENT_ATTACHMENT_REMOVED => {
            e.attachment.broadcast_id = r.broadcast_id()?;
            e.reason = r.u8()?;
        }
        ROOM_EVENT_ROOM_ENDING => {
            e.reason = r.u8()?;
        }
        ROOM_EVENT_COMMAND_REJECTED => {
            e.command = r.u8()?;
            e.reason = r.u8()?;
            e.message = r.str8(MAX_ROOM_REJECT_MESSAGE_LEN)?;
        }
        ROOM_EVENT_VOICE_TICKET => {
            let url = r.bytes16(MAX_VOICE_URL_LEN)?;
            if url.is_empty() {
                return r.fail();
            }
            e.voice_url = match std::str::from_utf8(url) {
                Ok(s) => s,
                Err(_) => return r.fail(),
            };
            e.voice_ticket = r.bytes16(MAX_VOICE_TICKET_LEN)?;
            if e.voice_ticket.is_empty() {
                return r.fail();
            }
        }
        ROOM_EVENT_VOICE_ROSTER_UPDATED => {
            e.voice_flags = r.u8()?;
            if e.voice_flags & !ROOM_VOICE_ROSTER_FLAG_MASK != 0 {
                return r.fail();
            }
            let n = r.u16()? as usize;
            if n > MAX_VOICE_ROSTER_ENTRIES {
                return r.fail();
            }
            // Each entry is at least 9 bytes; never pre-size past what the
            // record can hold from an untrusted count.
            e.voice_roster = Vec::with_capacity(n.min(msg.len() / 9));
            for _ in 0..n {
                e.voice_roster.push(r.voice_roster_entry()?);
            }
        }
        ROOM_EVENT_VOICE_PRIVACY => {
            e.voice_privacy_flags = r.u8()?;
            if e.voice_privacy_flags & !ROOM_VOICE_PRIVACY_FLAG_MASK != 0 {
                return r.fail();
            }
        }
        ROOM_EVENT_VOICE_LISTENING => {
            let n = r.u16()? as usize;
            if n > MAX_VOICE_ROSTER_ENTRIES {
                return r.fail();
            }
            let mut prev = 0u16;
            for _ in 0..n {
                let id = r.u16()?;
                if id <= prev {
                    return r.fail();
                }
                prev = id;
                e.voice_listening.push(id);
            }
        }
        ROOM_EVENT_CAMERA_TICKET => {
            e.camera_nonce = r.bytes8(CAMERA_NONCE_SIZE)?;
            if e.camera_nonce.len() != CAMERA_NONCE_SIZE {
                return r.fail();
            }
            e.camera_ticket = r.bytes16(MAX_CAMERA_TICKET_LEN)?;
            if e.camera_ticket.is_empty() {
                return r.fail();
            }
        }
        ROOM_EVENT_CAMERA_ROSTER_UPDATED => {
            // The counts are one byte each, so a pre-sized Vec is bounded.
            let n = r.u8()? as usize;
            e.cameras = Vec::with_capacity(n);
            for _ in 0..n {
                e.cameras.push(r.camera()?);
            }
            let m = r.u8()? as usize;
            e.stream_owners = Vec::with_capacity(m);
            for _ in 0..m {
                e.stream_owners.push(r.stream_owner()?);
            }
        }
        ROOM_EVENT_CAMERA_VIEW_TICKET => {
            e.camera_view_ttl_millis = r.u32()?;
            if e.camera_view_ttl_millis == 0 {
                return r.fail();
            }
            e.camera_view_ticket = r.bytes16(MAX_CAMERA_TICKET_LEN)?;
            if e.camera_view_ticket.is_empty() {
                return r.fail();
            }
        }
        ROOM_EVENT_TELEMETRY_HELLO => {
            let flags = r.u8()?;
            if flags & !FLAG_TELEMETRY_ENABLED != 0 {
                return r.fail();
            }
            e.telemetry_hello = TelemetryHello {
                enabled: flags & FLAG_TELEMETRY_ENABLED != 0,
                report_interval_ms: r.u16()?,
                token: r.take(TELEMETRY_SESSION_TOKEN_SIZE)?,
                broadcast_key: r.take(ROOM_KEY_SIZE)?,
            };
            let url = r.bytes16(MAX_TELEMETRY_ENDPOINT_URL_LEN)?;
            e.telemetry_url = match std::str::from_utf8(url) {
                Ok(s) => s,
                Err(_) => return r.fail(),
            };
        }
        ROOM_EVENT_KNOCK_QUEUE => {
            // The count is bounded by MAX_ROOM_KNOCKS before pre-sizing.
            let n = r.u8()? as usize;
            if n > MAX_ROOM_KNOCKS {
                return r.fail();
            }
            e.knocks = Vec::with_capacity(n);
            let mut prev = 0u16;
            for _ in 0..n {
                let k = r.knock_entry(prev)?;
                prev = k.knock_id;
                e.knocks.push(k);
            }
        }
        ROOM_EVENT_KNOCK_ANSWERED => {
            e.knock_id = r.u16()?;
            if e.knock_id == 0 {
                return r.fail();
            }
            e.knock_outcome = r.u8()?;
            if e.knock_outcome == 0 || e.knock_outcome > ROOM_KNOCK_OUTCOME_MAX {
                return r.fail();
            }
            e.knock_by = r.u16()?;
        }
        ROOM_EVENT_ASK_TO_JOIN => {
            e.ask_flags = r.u8()?;
            if e.ask_flags & !ROOM_ASK_FLAG_MASK != 0 {
                return r.fail();
            }
        }
        ROOM_EVENT_PASS => {
            e.pass = r.bytes8(ROOM_PASS_SIZE)?;
            if e.pass.len() != ROOM_PASS_SIZE {
                return r.fail();
            }
        }
        ROOM_EVENT_REMOVED => {}
        ROOM_EVENT_SHARE_HANDOFF => {
            e.share_ticket = r.bytes8(MAX_SHARE_TICKET_LEN)?;
            if e.share_ticket.is_empty() {
                return r.fail();
            }
            e.share_claim_key = r.take(SHARE_CLAIM_KEY_SIZE)?;
        }
        ROOM_EVENT_COMPANION_KEY => {
            e.companion_key = r.take(COMPANION_KEY_SIZE)?;
        }
        ROOM_EVENT_SHARE_ENDED => {
            e.reason = r.u8()?;
            if e.reason == 0 || e.reason > ROOM_SHARE_ENDED_MAX {
                return r.fail();
            }
        }
        ROOM_EVENT_REPORT_ACK => {
            e.report_id = r.u16()?;
        }
        ROOM_EVENT_STREAM_OWNERS => {
            let m = r.u8()? as usize;
            e.stream_owners = Vec::with_capacity(m);
            for _ in 0..m {
                e.stream_owners.push(r.stream_owner()?);
            }
        }
        kind => return Err(WireError::UnknownRoomKind { seq, kind }),
    }
    r.done()?;
    Ok(e)
}

// --- RoomCommand (0x16) ------------------------------------------------------

/// Appends a RoomCommand message. An unknown kind is refused with
/// `UnknownRoomKind`.
pub fn append_room_command(dst: &mut Vec<u8>, c: &RoomCommand<'_>) -> Result<(), WireError> {
    let start = dst.len();
    dst.extend_from_slice(&[VERSION, TYPE_ROOM_COMMAND, c.kind]);
    let res = match c.kind {
        ROOM_COMMAND_ATTACH => {
            if c.resume_token.len() != RESUME_TOKEN_SIZE {
                Err(WireError::BadRoomCommand)
            } else {
                append_broadcast_id(dst, &c.broadcast_id, WireError::BadRoomCommand).and_then(
                    |()| {
                        dst.push(c.resume_token.len() as u8);
                        dst.extend_from_slice(c.resume_token);
                        append_str8(dst, c.label, MAX_ROOM_LABEL_LEN, WireError::BadRoomCommand)
                    },
                )
            }
        }
        ROOM_COMMAND_DETACH => append_broadcast_id(dst, &c.broadcast_id, WireError::BadRoomCommand),
        ROOM_COMMAND_PRESENT_SECRET => {
            if c.secret.is_empty() {
                Err(WireError::BadRoomCommand)
            } else {
                append_str8(
                    dst,
                    c.secret,
                    MAX_ROOM_SECRET_LEN,
                    WireError::BadRoomCommand,
                )
            }
        }
        ROOM_COMMAND_SET_NICKNAME => append_str8(
            dst,
            c.nickname,
            MAX_ROOM_NICKNAME_LEN,
            WireError::BadRoomCommand,
        ),
        ROOM_COMMAND_CAMERA_ATTACH => {
            if c.resume_token.len() != RESUME_TOKEN_SIZE
                || c.camera_nonce.len() != CAMERA_NONCE_SIZE
            {
                Err(WireError::BadRoomCommand)
            } else {
                append_broadcast_id(dst, &c.broadcast_id, WireError::BadRoomCommand).map(|()| {
                    dst.push(c.resume_token.len() as u8);
                    dst.extend_from_slice(c.resume_token);
                    dst.push(c.camera_nonce.len() as u8);
                    dst.extend_from_slice(c.camera_nonce);
                })
            }
        }
        ROOM_COMMAND_ADMIT => {
            dst.extend_from_slice(&c.knock_id.to_be_bytes());
            Ok(())
        }
        ROOM_COMMAND_DECLINE => {
            if c.knock_id == 0 {
                Err(WireError::BadRoomCommand)
            } else {
                dst.extend_from_slice(&c.knock_id.to_be_bytes());
                Ok(())
            }
        }
        ROOM_COMMAND_SET_ASK_TO_JOIN => {
            if c.ask_flags & !ROOM_ASK_FLAG_ON != 0 {
                Err(WireError::BadRoomCommand)
            } else {
                dst.push(c.ask_flags);
                Ok(())
            }
        }
        ROOM_COMMAND_REMOVE => {
            if c.participant_id == 0 {
                Err(WireError::BadRoomCommand)
            } else {
                dst.extend_from_slice(&c.participant_id.to_be_bytes());
                Ok(())
            }
        }
        ROOM_COMMAND_CLAIM_SHARE => {
            if c.claim_key.len() != SHARE_CLAIM_KEY_SIZE {
                Err(WireError::BadRoomCommand)
            } else {
                dst.extend_from_slice(c.claim_key);
                Ok(())
            }
        }
        ROOM_COMMAND_REPORT => append_room_report(dst, c),
        ROOM_COMMAND_END_ROOM
        | ROOM_COMMAND_RESYNC
        | ROOM_COMMAND_VOICE_JOIN
        | ROOM_COMMAND_CAMERA_START
        | ROOM_COMMAND_CAMERA_STOP
        | ROOM_COMMAND_CAMERA_WATCH
        | ROOM_COMMAND_SHARE_HANDOFF => Ok(()),
        kind => Err(WireError::UnknownRoomKind { seq: 0, kind }),
    };
    if res.is_err() {
        dst.truncate(start);
    }
    res
}

/// RoomCommandReport's payload (R100).
fn append_room_report(dst: &mut Vec<u8>, c: &RoomCommand<'_>) -> Result<(), WireError> {
    if !valid_report_body(c.report.category, c.report.note) {
        return Err(WireError::BadRoomCommand);
    }
    dst.extend_from_slice(&c.report_id.to_be_bytes());
    dst.push(c.report.category);
    dst.push(c.report_target.kind);
    let t = &c.report_target;
    match t.kind {
        REPORT_TARGET_STREAM => {
            append_broadcast_id(dst, &t.broadcast_id, WireError::BadRoomCommand)?
        }
        REPORT_TARGET_PERSON => {
            if t.participant_id == 0 {
                return Err(WireError::BadRoomCommand);
            }
            dst.extend_from_slice(&t.participant_id.to_be_bytes());
        }
        REPORT_TARGET_VOICE_USER => {
            if t.voice_name.is_empty() {
                return Err(WireError::BadRoomCommand);
            }
            dst.extend_from_slice(&t.voice_session.to_be_bytes());
            append_str8(
                dst,
                t.voice_name,
                MAX_VOICE_NAME_LEN,
                WireError::BadRoomCommand,
            )?;
        }
        _ => return Err(WireError::BadRoomCommand),
    }
    dst.extend_from_slice(&(c.report.note.len() as u16).to_be_bytes());
    dst.extend_from_slice(c.report.note.as_bytes());
    Ok(())
}

/// Parses a RoomCommand message. The returned `resume_token` and
/// `camera_nonce` borrow `msg`.
/// An unknown kind returns `UnknownRoomKind` with `kind` filled in (`seq` is
/// 0 — commands carry none), so a relay can answer ROOM_REJECT_UNSUPPORTED.
pub fn parse_room_command(msg: &[u8]) -> Result<RoomCommand<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_COMMAND, 3)?;
    let mut r = Reader::new(msg, WireError::BadRoomCommand);
    let kind = r.u8()?;
    let mut c = RoomCommand {
        kind,
        ..RoomCommand::default()
    };
    match kind {
        ROOM_COMMAND_ATTACH => {
            c.broadcast_id = r.broadcast_id()?;
            let tok = r.bytes8(RESUME_TOKEN_SIZE)?;
            if tok.len() != RESUME_TOKEN_SIZE {
                return r.fail();
            }
            c.resume_token = tok;
            c.label = r.str8(MAX_ROOM_LABEL_LEN)?;
        }
        ROOM_COMMAND_DETACH => {
            c.broadcast_id = r.broadcast_id()?;
        }
        ROOM_COMMAND_PRESENT_SECRET => {
            c.secret = r.str8(MAX_ROOM_SECRET_LEN)?;
            if c.secret.is_empty() {
                return Err(WireError::BadRoomCommand);
            }
        }
        ROOM_COMMAND_SET_NICKNAME => {
            c.nickname = r.str8(MAX_ROOM_NICKNAME_LEN)?;
        }
        ROOM_COMMAND_CAMERA_ATTACH => {
            c.broadcast_id = r.broadcast_id()?;
            let tok = r.bytes8(RESUME_TOKEN_SIZE)?;
            if tok.len() != RESUME_TOKEN_SIZE {
                return r.fail();
            }
            c.resume_token = tok;
            let nonce = r.bytes8(CAMERA_NONCE_SIZE)?;
            if nonce.len() != CAMERA_NONCE_SIZE {
                return r.fail();
            }
            c.camera_nonce = nonce;
        }
        ROOM_COMMAND_ADMIT => {
            c.knock_id = r.u16()?;
        }
        ROOM_COMMAND_DECLINE => {
            c.knock_id = r.u16()?;
            if c.knock_id == 0 {
                return r.fail();
            }
        }
        ROOM_COMMAND_SET_ASK_TO_JOIN => {
            c.ask_flags = r.u8()?;
            if c.ask_flags & !ROOM_ASK_FLAG_ON != 0 {
                return r.fail();
            }
        }
        ROOM_COMMAND_REMOVE => {
            c.participant_id = r.u16()?;
            if c.participant_id == 0 {
                return r.fail();
            }
        }
        ROOM_COMMAND_CLAIM_SHARE => {
            c.claim_key = r.take(SHARE_CLAIM_KEY_SIZE)?;
        }
        ROOM_COMMAND_REPORT => {
            c.report_id = r.u16()?;
            c.report.category = r.u8()?;
            if !(1..=REPORT_CATEGORY_MAX).contains(&c.report.category) {
                return r.fail();
            }
            c.report_target.kind = r.u8()?;
            match c.report_target.kind {
                REPORT_TARGET_STREAM => c.report_target.broadcast_id = r.broadcast_id()?,
                REPORT_TARGET_PERSON => {
                    c.report_target.participant_id = r.u16()?;
                    if c.report_target.participant_id == 0 {
                        return r.fail();
                    }
                }
                REPORT_TARGET_VOICE_USER => {
                    c.report_target.voice_session = r.u32()?;
                    c.report_target.voice_name = r.str8(MAX_VOICE_NAME_LEN)?;
                    if c.report_target.voice_name.is_empty() {
                        return r.fail();
                    }
                }
                _ => return r.fail(),
            }
            let note = r.bytes16(MAX_REPORT_NOTE_BYTES)?;
            c.report.note = match parse_report_note(note) {
                Some(n) => n,
                None => return r.fail(),
            };
        }
        ROOM_COMMAND_END_ROOM
        | ROOM_COMMAND_RESYNC
        | ROOM_COMMAND_VOICE_JOIN
        | ROOM_COMMAND_CAMERA_START
        | ROOM_COMMAND_CAMERA_STOP
        | ROOM_COMMAND_CAMERA_WATCH
        | ROOM_COMMAND_SHARE_HANDOFF => {}
        kind => return Err(WireError::UnknownRoomKind { seq: 0, kind }),
    }
    r.done()?;
    Ok(c)
}

// --- RoomPeek (0x20) ---------------------------------------------------------
//
// Mirrors gawk-server/wire/roompeek.go byte for byte (R91 CL9, docs/95 §5.9).
// What someone looking at a room without joining it is told: the only record
// a peek session carries (CONNECT /room/{code}/peek), length-prefixed like a
// room record, on one unidirectional stream the relay opens.
//
//   byte 2    uint8 flags       ROOM_PEEK_FLAG_* bitmap; bits 2-7 reserved (0)
//   byte 3    uint8 caps        ROOM_CAP_VOICE and ROOM_CAP_CAMERA only
//   bytes 4-5 uint16 count      participants in the room, all of them
//   byte 6    uint8 nameCount   0..MAX_ROOM_PEEK_NAMES and never above count
//   then nameCount × (uint8 nickLen + nickname), valid UTF-8,
//                               0..MAX_ROOM_NICKNAME_LEN bytes, in
//                               participant ID order
//
// With ROOM_PEEK_FLAG_ENDED the room is over and the record is the last:
// caps, count and nameCount are 0.
//
// ROOM_PEEK_FLAG_ASKS (R97, docs/100 D14) says the room asks before people
// join. A relay sets it only on a peek that asked (?ask=1), because every
// parser before R97 rejects bit 1. A room that asks never sends names, to
// any peek: nameCount is 0 and count is the true count.

/// RoomPeek flag: the room ended; nothing follows.
pub const ROOM_PEEK_FLAG_ENDED: u8 = 0x01;
/// RoomPeek flag: the room asks before people join (R97).
pub const ROOM_PEEK_FLAG_ASKS: u8 = 0x02;
const ROOM_PEEK_FLAG_MASK: u8 = ROOM_PEEK_FLAG_ENDED | ROOM_PEEK_FLAG_ASKS;
const ROOM_PEEK_CAP_MASK: u8 = ROOM_CAP_VOICE | ROOM_CAP_CAMERA;
/// The most nicknames one RoomPeek carries; a larger room is told by count.
pub const MAX_ROOM_PEEK_NAMES: usize = 24;
const ROOM_PEEK_MIN_SIZE: usize = 7;

/// The parsed contents of a RoomPeek record. Names borrow from the record.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RoomPeek<'a> {
    /// The room is over; every other field is zero or empty.
    pub ended: bool,
    /// The room asks before people join (R97); `names` is then empty.
    pub asks: bool,
    /// ROOM_CAP_VOICE and ROOM_CAP_CAMERA as the room has them.
    pub caps: u8,
    /// How many participants the room has.
    pub count: u16,
    /// The first participants' nicknames: at most MAX_ROOM_PEEK_NAMES, never
    /// more than `count`.
    pub names: Vec<&'a str>,
}

/// Appends a RoomPeek message (relay-originated; mirrored by rule like every
/// other message).
pub fn append_room_peek(dst: &mut Vec<u8>, p: &RoomPeek<'_>) -> Result<(), WireError> {
    if p.caps & !ROOM_PEEK_CAP_MASK != 0
        || p.names.len() > MAX_ROOM_PEEK_NAMES
        || p.names.len() > p.count as usize
        || (p.ended && (p.caps != 0 || p.count != 0))
        || (p.asks && (p.ended || !p.names.is_empty()))
    {
        return Err(WireError::BadRoomPeek);
    }
    let mut flags = if p.ended { ROOM_PEEK_FLAG_ENDED } else { 0 };
    if p.asks {
        flags |= ROOM_PEEK_FLAG_ASKS;
    }
    // Encoded aside so a refused nickname leaves dst untouched.
    let mut out = vec![VERSION, TYPE_ROOM_PEEK, flags, p.caps];
    out.extend_from_slice(&p.count.to_be_bytes());
    out.push(p.names.len() as u8);
    for n in &p.names {
        append_str8(&mut out, n, MAX_ROOM_NICKNAME_LEN, WireError::BadRoomPeek)?;
    }
    dst.extend_from_slice(&out);
    Ok(())
}

/// Parses a RoomPeek message. Strict: exact length, reserved bits zero.
pub fn parse_room_peek(msg: &[u8]) -> Result<RoomPeek<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_PEEK, ROOM_PEEK_MIN_SIZE)?;
    let mut r = Reader::new(msg, WireError::BadRoomPeek);
    let flags = r.u8()?;
    if flags & !ROOM_PEEK_FLAG_MASK != 0 {
        return r.fail();
    }
    let ended = flags & ROOM_PEEK_FLAG_ENDED != 0;
    let asks = flags & ROOM_PEEK_FLAG_ASKS != 0;
    let caps = r.u8()?;
    if caps & !ROOM_PEEK_CAP_MASK != 0 {
        return r.fail();
    }
    let count = r.u16()?;
    let n = r.u8()? as usize;
    if n > MAX_ROOM_PEEK_NAMES
        || n > count as usize
        || (ended && (caps != 0 || count != 0 || asks))
        || (asks && n != 0)
    {
        return r.fail();
    }
    let mut names = Vec::with_capacity(n);
    for _ in 0..n {
        names.push(r.str8(MAX_ROOM_NICKNAME_LEN)?);
    }
    r.done()?;
    Ok(RoomPeek {
        ended,
        asks,
        caps,
        count,
        names,
    })
}

// --- RoomKnock (0x21) --------------------------------------------------------
//
// Mirrors gawk-server/wire/roomknock.go byte for byte (R97 AJ1, docs/100
// §5.3). What someone asking to join a room that asks is told: the ONLY
// record a knock session carries (CONNECT /room/{code}/knock?name=…),
// length-prefixed like a room record, one whole snapshot per record, on one
// unidirectional stream the relay opens. The knocker sends nothing; closing
// the session is Cancel. Never a RoomState: a knocker is not a participant.
//
//   byte 2    uint8 state   ROOM_KNOCK_* state; any other value is malformed
//   byte 3    uint8 flags   ROOM_KNOCK_FLAG_* bitmap; bits 1-7 reserved (0)
//   then, admitted only:    uint8 passLen (ROOM_PASS_SIZE) + the pass
//   then, declined only:    uint16 seconds until the address may ask again
//                           (0: not in this room again)
//
// Waiting records go out whenever the flag changes; every other state is
// the session's last record. No native app knocks yet; the record is here
// because every mirror carries every message.

// RoomKnock states.
pub const ROOM_KNOCK_WAITING: u8 = 0;
pub const ROOM_KNOCK_ADMITTED: u8 = 1;
pub const ROOM_KNOCK_DECLINED: u8 = 2;
pub const ROOM_KNOCK_EXPIRED: u8 = 3;
pub const ROOM_KNOCK_ENDED: u8 = 4;
/// This address was declined too often in this room (docs/100 D9).
pub const ROOM_KNOCK_REFUSED: u8 = 5;
const ROOM_KNOCK_STATE_MAX: u8 = ROOM_KNOCK_REFUSED;

/// RoomKnock flag: someone in the room can answer (docs/100 D6).
pub const ROOM_KNOCK_FLAG_ANSWERABLE: u8 = 0x01;
const ROOM_KNOCK_FLAG_MASK: u8 = ROOM_KNOCK_FLAG_ANSWERABLE;
const ROOM_KNOCK_MIN_SIZE: usize = 4;
/// The largest RoomKnock record: an admitted one.
pub const MAX_ROOM_KNOCK_SIZE: usize = ROOM_KNOCK_MIN_SIZE + 1 + ROOM_PASS_SIZE;

/// The parsed contents of a RoomKnock record.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RoomKnock<'a> {
    /// One of the `ROOM_KNOCK_*` states.
    pub state: u8,
    /// Someone in the room can answer.
    pub answerable: bool,
    /// An admitted knock's pass, exactly [`ROOM_PASS_SIZE`] bytes; `None`
    /// in every other state. Borrows the record on parse.
    pub pass: Option<&'a [u8]>,
    /// A declined knock's seconds until the address may ask again; 0 means
    /// not in this room again.
    pub retry_after: u16,
}

/// Appends a RoomKnock message (relay-originated; mirrored by rule).
pub fn append_room_knock(dst: &mut Vec<u8>, k: &RoomKnock<'_>) -> Result<(), WireError> {
    if k.state > ROOM_KNOCK_STATE_MAX
        || (k.state == ROOM_KNOCK_ADMITTED) != k.pass.is_some()
        || k.pass.is_some_and(|p| p.len() != ROOM_PASS_SIZE)
        || (k.state != ROOM_KNOCK_DECLINED && k.retry_after != 0)
    {
        return Err(WireError::BadRoomKnock);
    }
    let flags = if k.answerable {
        ROOM_KNOCK_FLAG_ANSWERABLE
    } else {
        0
    };
    dst.extend_from_slice(&[VERSION, TYPE_ROOM_KNOCK, k.state, flags]);
    if let Some(pass) = k.pass {
        dst.push(pass.len() as u8);
        dst.extend_from_slice(pass);
    }
    if k.state == ROOM_KNOCK_DECLINED {
        dst.extend_from_slice(&k.retry_after.to_be_bytes());
    }
    Ok(())
}

/// Parses a RoomKnock message. Strict: exact length, reserved bits zero.
pub fn parse_room_knock(msg: &[u8]) -> Result<RoomKnock<'_>, WireError> {
    check_prefix(msg, TYPE_ROOM_KNOCK, ROOM_KNOCK_MIN_SIZE)?;
    let mut r = Reader::new(msg, WireError::BadRoomKnock);
    let state = r.u8()?;
    if state > ROOM_KNOCK_STATE_MAX {
        return r.fail();
    }
    let flags = r.u8()?;
    if flags & !ROOM_KNOCK_FLAG_MASK != 0 {
        return r.fail();
    }
    let mut k = RoomKnock {
        state,
        answerable: flags & ROOM_KNOCK_FLAG_ANSWERABLE != 0,
        ..RoomKnock::default()
    };
    match state {
        ROOM_KNOCK_ADMITTED => {
            let pass = r.bytes8(ROOM_PASS_SIZE)?;
            if pass.len() != ROOM_PASS_SIZE {
                return r.fail();
            }
            k.pass = Some(pass);
        }
        ROOM_KNOCK_DECLINED => k.retry_after = r.u16()?,
        _ => {}
    }
    r.done()?;
    Ok(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broadcast_id_normalizes_case_and_rejects_the_excluded_symbols() {
        assert_eq!(normalize_broadcast_id(b"abcdef").as_deref(), Some("ABCDEF"));
        assert_eq!(normalize_broadcast_id(b"K7XQ2M").as_deref(), Some("K7XQ2M"));
        assert!(normalize_broadcast_id(b"0OIL11").is_none());
        assert!(normalize_broadcast_id(b"ABCDE").is_none());
        assert!(normalize_broadcast_id(b"ABCDEFG").is_none());
    }

    #[test]
    fn failed_append_leaves_dst_untouched() {
        let mut dst = vec![0xaa];
        assert_eq!(
            append_room_event(
                &mut dst,
                &RoomEvent {
                    kind: 0x4f,
                    ..RoomEvent::default()
                }
            ),
            Err(WireError::UnknownRoomKind { seq: 0, kind: 0x4f })
        );
        assert_eq!(dst, vec![0xaa]);
        assert_eq!(
            append_room_command(
                &mut dst,
                &RoomCommand {
                    kind: 0x5f,
                    ..RoomCommand::default()
                }
            ),
            Err(WireError::UnknownRoomKind { seq: 0, kind: 0x5f })
        );
        assert_eq!(dst, vec![0xaa]);
    }

    #[test]
    fn room_state_rejects_more_attachments_than_a_byte_counts() {
        let attachments = vec![
            RoomAttachment {
                broadcast_id: "ABCDEF".into(),
                ..RoomAttachment::default()
            };
            256
        ];
        let s = RoomState {
            code: "x",
            attachments,
            ..RoomState::default()
        };
        assert_eq!(
            append_room_state(&mut Vec::new(), &s),
            Err(WireError::BadRoomState)
        );
    }
}
