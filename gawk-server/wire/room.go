package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"unicode/utf8"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
)

// Room control protocol (R42, docs/44 §4.6). Four message types travel as
// length-prefixed records on ONE bidirectional stream per room control
// session (CONNECT /room/{code}): each record is
// uint16 length (BE) ‖ Version ‖ Type ‖ payload, the reliable-carrier
// record shape (R19) applied to a bidirectional stream. Media never rides
// this stream — a participant's per-broadcast /subscribe sessions are
// untouched by rooms, which is what keeps the datagram path byte-identical.
//
// Parsers are strict in the house style (exact length, reserved bits zero)
// EXCEPT for the two forward-compatibility seams docs/44 §4.11 reserves on
// purpose: an unknown RoomEvent kind or RoomCommand kind parses to
// ErrUnknownRoomKind so a reader can skip the record (chat 0x40–0x4F, voice
// 0x50–0x5F and cameras 0x60–0x6F are the reserved sub-ranges), and the
// capability bitmaps are the advertise/request mechanism for those later
// features.
//
// Layouts, after the common Version ‖ Type prefix:
//
//	0x13 RoomHello (client → relay, once, first record on the stream):
//	  byte 2   uint8 protocol      RoomProtocolVersion
//	  byte 3   uint8 clientKind    RoomClientKind*
//	  byte 4   uint8 wantCaps      RoomCap* bitmap; bits 4-7 reserved (0)
//	  byte 5   uint8 nickLen       0..MaxRoomNicknameLen
//	  bytes 6+ nickname            valid UTF-8
//
//	0x14 RoomState (relay → client, full snapshot; replace, never merge):
//	  byte 2   uint8 flags         RoomStateFlag* bitmap; bits 3-7 reserved
//	  byte 3   uint8 caps          RoomCap* bitmap advertised by the room
//	  4-7      uint32 seq          event sequence this snapshot is current at
//	  8-9      uint16 yourID       the receiving participant's ID
//	  10       uint8 codeLen       1..MaxRoomCodeLen, then the display code
//	  ...      uint8 nameLen       0..MaxRoomDisplayNameLen, then display name
//	  ...      uint8 tokenLen      0 or RoomCreatorTokenSize, then the creator
//	                               token — non-empty ONLY in the first
//	                               snapshot after /room/new (docs/44 §4.4)
//	  ...      uint8 keyLen        0 or RoomKeySize, then the room's HMAC'd
//	                               key — the /statusz + telemetry handle for
//	                               the room (docs/44 D16, §4.10), never the
//	                               code; the client reports it, it cannot
//	                               compute it
//	  ...      uint8 attachCount   then that many Attachment records
//	  ...      uint16 partCount    then that many Participant records
//
//	  Attachment record:
//	    uint8 idLen + broadcast ID, uint8 labelLen + label,
//	    uint8 flags (RoomAttachmentFlag*), uint32 viewerCount
//	  Participant record:
//	    uint16 id, uint8 kind (RoomClientKind*), uint8 flags
//	    (RoomParticipantFlag*), uint8 nickLen + nickname,
//	    uint8 identityLen + identity (reserved, empty in v1 — docs/44 §4.11)
//
//	0x15 RoomEvent (relay → client, one delta):
//	  2-5      uint32 seq          monotonic within the home pod's generation;
//	                               a CommandRejected is addressed to one
//	                               participant and carries the CURRENT seq
//	                               without advancing it (a gap is seq >
//	                               last+1, never seq <= last+1)
//	  6        uint8 kind          RoomEvent* kind
//	  7+       payload by kind:
//	    ParticipantJoined / ParticipantUpdated: Participant record
//	    ParticipantLeft:                        uint16 id
//	    AttachmentAdded / AttachmentUpdated:    Attachment record
//	    AttachmentRemoved: uint8 idLen + broadcast ID, uint8 reason
//	    RoomEnding:        uint8 reason (RoomEndReason*)
//	    CommandRejected:   uint8 command kind, uint8 reason
//	                       (RoomRejectReason*), uint8 msgLen + message
//	    VoiceTicket (R79): uint16 urlLen + bridge URL (absolute https),
//	                       uint16 ticketLen + ticket (opaque here)
//	    VoiceRosterUpdated (R79): uint8 flags (RoomVoiceRosterFlag*),
//	                       uint16 count, then that many VoiceRosterEntry
//	                       records
//	    VoicePrivacy (R91): uint8 flags (RoomVoicePrivacyFlag*); bits 1-7
//	                       reserved (0)
//	    VoiceListening (R91): uint16 count (0..MaxVoiceRosterEntries), then
//	                       that many uint16 participantIDs, none 0, strictly
//	                       ascending
//	    CameraTicket (R89): uint8 nonceLen (CameraNonceSize) + nonce,
//	                       uint16 ticketLen + publish ticket (opaque here)
//	    CameraRosterUpdated (R89): uint8 cameraCount, then that many
//	                       RoomCamera records, uint8 ownerCount, then that
//	                       many RoomStreamOwner records
//	    CameraViewTicket (R89): uint32 ttlMillis (how long the ticket stays
//	                       valid, counted from when the relay sent it; never
//	                       0), uint16 ticketLen + view ticket (opaque here)
//	    TelemetryHello (R93): uint8 flags (bit 0 enabled; bits 1-7 reserved,
//	                       0), uint16 reportIntervalMs, the
//	                       TelemetrySessionTokenSize-byte token (role
//	                       participant), the RoomKeySize-byte room key,
//	                       uint16 urlLen (0..MaxTelemetryEndpointURLLen) +
//	                       the fleet's advertised ingest URL (0: none)
//
//	  VoiceRosterEntry record:
//	    uint32 session (Mumble session ID), uint8 kind (RoomVoiceKind*),
//	    uint16 participantID (0 for a native Mumble user), uint8 flags
//	    (RoomVoiceUserFlag*), uint8 nameLen + Mumble name
//
//	  The four voice events are OUT OF SEQUENCE, like CommandRejected: they
//	  carry the room's CURRENT seq without advancing it, because the relay
//	  sends them only to participants that asked for RoomCapVoice (a
//	  VoiceTicket only to the one that asked for it). A participant that did
//	  not ask never sees them, so they must not occupy a sequence number it
//	  would read as a gap. Older clients skip them as unknown kinds.
//
//	  RoomCamera record (R89, docs/93 §5.1):
//	    uint16 participantID (whose camera), uint8 idLen + broadcast ID,
//	    uint8 flags (RoomCameraFlag*)
//	  RoomStreamOwner record (R89, docs/93 D4):
//	    uint8 idLen + broadcast ID (an attachment's), uint16 participantID
//	    (who attached it)
//
//	  The three camera events are OUT OF SEQUENCE in the same way and for
//	  the same reason: the roster goes only to participants that asked for
//	  RoomCapCamera, and each ticket only to the one that asked for it.
//	  Older clients skip all three as unknown kinds.
//
//	  TelemetryHello (R93, docs/97 D9) is OUT OF SEQUENCE too: it goes only
//	  to a participant of a room with cameras whose hello asked for
//	  RoomCapCamera, once per join, when the fleet collects telemetry. Older
//	  clients skip it as an unknown kind.
//
//	  Admission (R97, docs/100 §5.4), all OUT OF SEQUENCE: the first three go
//	  only to participants that asked for RoomCapAsk, Pass and Removed to one
//	  participant each.
//	    KnockQueue:    uint8 count (0..MaxRoomKnocks), then that many
//	                   RoomKnockEntry records, knockIDs non-zero and
//	                   strictly ascending
//	    KnockAnswered: uint16 knockID (non-zero), uint8 outcome
//	                   (RoomKnockOutcome*), uint16 by (the participant who
//	                   answered; 0 for cancelled and expired)
//	    AskToJoin:     uint8 flags (RoomAskFlag*); bits 2-7 reserved (0)
//	    Pass:          uint8 passLen (RoomPassSize) + the pass
//	    Removed:       no payload
//
//	  RoomKnockEntry record:
//	    uint16 knockID, uint8 flags (RoomKnockEntryFlag*), uint16 seconds
//	    waited, uint8 nickLen (1..MaxRoomNicknameLen) + nickname
//
//	  The desktop share (R97, docs/100 §5.11), all OUT OF SEQUENCE and to
//	  one participant or companion each:
//	    ShareHandoff:  uint8 ticketLen (1..MaxShareTicketLen) + the share
//	                   ticket (opaque here), the ShareClaimKeySize-byte
//	                   claim key
//	    CompanionKey:  the CompanionKeySize-byte key
//	    ShareEnded:    uint8 reason (RoomShareEnded*)
//
//	0x16 RoomCommand (client → relay):
//	  byte 2   uint8 kind          RoomCommand* kind
//	  3+       payload by kind:
//	    Attach:      uint8 idLen + broadcast ID, uint8 tokenLen
//	                 (ResumeTokenSize) + resume token, uint8 labelLen + label
//	    Detach:      uint8 idLen + broadcast ID
//	    SetNickname: uint8 nickLen + nickname
//	    EndRoom, Resync: no payload
//	    PresentSecret: uint8 secretLen (1..MaxRoomSecretLen) + the static
//	                 room's attach secret, UTF-8
//	    VoiceJoin (R79): no payload
//	    CameraStart, CameraStop, CameraWatch (R89): no payload
//	    CameraAttach (R89): uint8 idLen + broadcast ID, uint8 tokenLen
//	                 (ResumeTokenSize) + resume token, uint8 nonceLen
//	                 (CameraNonceSize) + the publish ticket's nonce
//	    Admit (R97):        uint16 knockID (0: everyone waiting)
//	    Decline (R97):      uint16 knockID (non-zero)
//	    SetAskToJoin (R97): uint8 flags (RoomAskFlagOn only; bits 1-7 0)
//	    Remove (R97):       uint16 participantID (non-zero)
//	    ShareHandoff (R97): no payload
//	    ClaimShare (R97):   the ShareClaimKeySize-byte claim key

// Room control message types (docs/44 D15).
const (
	// TypeRoomHello identifies a RoomHello record: client → relay, the first
	// record on a room control stream.
	TypeRoomHello = 0x13
	// TypeRoomState identifies a RoomState record: relay → client, a full
	// snapshot sent once after RoomHello and again after any adoption or
	// proxy re-establishment. Clients replace, never merge.
	TypeRoomState = 0x14
	// TypeRoomEvent identifies a RoomEvent record: relay → client, one delta.
	TypeRoomEvent = 0x15
	// TypeRoomCommand identifies a RoomCommand record: client → relay.
	TypeRoomCommand = 0x16
)

// CloseCodeRoomEnded (4007) is sent on a room CONTROL session when the room
// ends: empty-grace expiry, an explicit end from a creator-token holder, or
// deletion of the Room CR by the operator (docs/44 §4.4). TERMINAL for the
// room session only — a client must not reconnect to the room — while the
// participant's media sessions have their own lifecycle and are untouched
// (D1: attached broadcasts keep streaming to anyone watching them directly).
// Never sent on a publish or subscribe session. Allocated 2026-09-03 (R42).
const CloseCodeRoomEnded = 4007

// CloseCodeRoomRemoved (4021) closes the room control session of a
// participant a keeper removed (R97, docs/100 D13), after a RoomEventRemoved
// record so a browser that never reads the close code still knows. TERMINAL
// for the room session: the link alone does not bring them back, they must
// ask to join again. Allocated 2026-12-08 (R97).
const CloseCodeRoomRemoved = 4021

// CloseCodeRoomShareEnded (4022) closes a desktop companion session (R97,
// docs/100 D20, D21) whose share ended for a reason it was told in a
// RoomEventShareEnded record: its owner shared from the browser, stopped it
// from the call, left, was removed, or replaced it. TERMINAL: the companion
// must not reconnect, and ends its broadcast. Allocated 2026-12-08 (R97).
const CloseCodeRoomShareEnded = 4022

// Room protocol constants.
const (
	// RoomProtocolVersion is the room control protocol version a RoomHello
	// carries. Independent of the datagram Version byte so the control
	// protocol can evolve (chat, voice) without touching the media wire.
	RoomProtocolVersion = 1
	// RoomRecordHeaderSize is the uint16 length prefix in front of every
	// record on a room control stream — the carrier record shape.
	RoomRecordHeaderSize = 2
	// MaxRoomRecordSize bounds one record's framed bytes (Version ‖ Type ‖
	// payload, what the length prefix counts): a reader must never allocate
	// more than this from an untrusted length. A RoomState for a full room
	// (-max-room-participants default 50, four attachments) is under 4 KiB.
	MaxRoomRecordSize = 16384
	// MaxRoomNicknameLen bounds a participant nickname in bytes (UTF-8).
	MaxRoomNicknameLen = 32
	// MaxRoomCodeLen bounds a room's display code: a static slug is 3–32
	// characters (docs/44 §4.1); a dynamic code is broadcastid.Length.
	MaxRoomCodeLen = 32
	// MaxRoomDisplayNameLen bounds a static room's optional display name.
	MaxRoomDisplayNameLen = 64
	// MaxRoomLabelLen bounds a broadcaster-chosen attachment label.
	MaxRoomLabelLen = 32
	// MaxRoomIdentityLen bounds the reserved participant identity field
	// (docs/44 §4.11: a key fingerprint later; empty in v1).
	MaxRoomIdentityLen = 64
	// MaxRoomRejectMessageLen bounds a CommandRejected message.
	MaxRoomRejectMessageLen = 128
	// MaxRoomSecretLen bounds the attach secret in a PresentSecret command:
	// what its uint8 length can say. A longer one still works on a join.
	MaxRoomSecretLen = 255
	// RoomCreatorTokenSize is the byte length of a dynamic room's creator
	// token: the same truncated-HMAC construction as the resume token
	// (docs/44 D8), with its own domain-separation prefix.
	RoomCreatorTokenSize = 16
	// RoomKeySize is the byte length of a room's HMAC'd key as carried in
	// RoomState — the same 6-byte digest TelemetryHello carries for a
	// broadcast (TelemetryBroadcastKeySize), so telemetry keys both kinds
	// of object the same way.
	RoomKeySize = 6
	// ResumeTokenSize is the byte length of a broadcast resume token
	// (R17 W2) as it appears inside a RoomCommand.Attach — the attach proof
	// (docs/44 D9). 128 bits of HMAC-SHA256.
	ResumeTokenSize = 16
	// CameraNonceSize is the byte length of a camera publish ticket's nonce
	// (R89, docs/93 D7) as a CameraTicket event carries it beside the ticket
	// and a CameraAttach command returns it: what ties the broadcast to the
	// CameraStart that allowed it. The size of a voice ticket's nonce.
	CameraNonceSize = 16
	// MaxCameraTicketLen bounds the opaque ticket in a CameraTicket and a
	// CameraViewTicket event, as MaxVoiceTicketLen bounds a voice ticket.
	MaxCameraTicketLen = 512
	// MaxRoomCameras bounds the cameras in one CameraRosterUpdated event:
	// what its uint8 count can say. -max-room-cameras (docs/93 D8) cannot
	// usefully exceed it.
	MaxRoomCameras = 255
	// MaxRoomStreamOwners bounds the stream owners in one
	// CameraRosterUpdated event: the uint8 attachment count of RoomState.
	MaxRoomStreamOwners = 255
	// RoomPassSize is the byte length of an Ask to join pass (R97, docs/100
	// D4): a uint32 pass ID and a 12-byte truncated HMAC.
	RoomPassSize = 16
	// MaxRoomKnocks bounds the entries in one KnockQueue event, and so
	// -room-max-knocks.
	MaxRoomKnocks = 32
	// MaxShareTicketLen bounds a desktop share ticket (docs/100 D19): what
	// a uint8 length can say. The relay's tickets are about 100 bytes.
	MaxShareTicketLen = 255
	// ShareClaimKeySize is the byte length of the claim key a ShareHandoff
	// event carries and a ClaimShare command returns (docs/100 D23).
	ShareClaimKeySize = 16
	// CompanionKeySize is the byte length of a companion's reconnect key
	// (docs/100 D20).
	CompanionKeySize = 16
)

// RoomClientKind names what kind of client a participant is (RoomHello
// clientKind, Participant.kind).
const (
	RoomClientWebViewer      = 0
	RoomClientWebBroadcaster = 1
	RoomClientNative         = 2
	roomClientKindMax        = RoomClientNative
)

// Room capability bits (RoomHello wantCaps, RoomState caps), docs/44
// §4.11's integration hooks. Chat is still reserved. Voice is R79 (docs/80):
// a room advertises RoomCapVoice while it is voice-live on a relay with a
// bridge configured, and a client that sets it in wantCaps receives the
// voice events (VoiceRosterUpdated) and may send VoiceJoin.
//
// Cameras are R89 (docs/93 D3). Unlike voice's bit, RoomCapCamera was NOT
// reserved in the mask before it shipped: every parser released before R89
// (Go, TS, Rust and so iOS) rejects 0x04 in wantCaps and in caps. Two rules
// carry the compatibility, and neither lives in this package:
//
//	(a) a relay sets RoomCapCamera in a participant's RoomState.caps only if
//	    the room has cameras AND that participant set it in wantCaps, so a
//	    client that cannot parse the bit never receives it;
//	(b) a relay older than R89 closes the control session on a hello that
//	    carries the bit, so a client retries the hello once without it.
//
// RoomCapAsk (R97, docs/100 D11) follows the camera bit's two rules: no
// parser before R97 accepts 0x08. It means "this client understands Ask to
// join": its participant receives the admission events and may answer a
// knock. Whether the room asks is the AskToJoin event, not this bit.
const (
	RoomCapChat   = 0x01
	RoomCapVoice  = 0x02
	RoomCapCamera = 0x04
	RoomCapAsk    = 0x08
	roomCapMask   = RoomCapChat | RoomCapVoice | RoomCapCamera | RoomCapAsk
)

// RoomState flags.
const (
	// RoomStateFlagDynamic is set for a dynamic room (clear: static).
	RoomStateFlagDynamic = 0x01
	// RoomStateFlagCreator is set when the receiving participant presented
	// a valid creator token (may detach anyone, may end the room).
	RoomStateFlagCreator = 0x02
	// RoomStateFlagAttachOK is set when the receiving participant is allowed
	// to attach (a dynamic room, or a static room whose attach secret was
	// presented or is unset).
	RoomStateFlagAttachOK = 0x04
	roomStateFlagMask     = RoomStateFlagDynamic | RoomStateFlagCreator | RoomStateFlagAttachOK
)

// Attachment flags.
const (
	// RoomAttachmentFlagLive is set while the broadcast's publisher session
	// is up; clear means "broadcaster away" (within the broadcast grace).
	RoomAttachmentFlagLive = 0x01
	roomAttachmentFlagMask = RoomAttachmentFlagLive
)

// Participant flags.
const (
	// RoomParticipantFlagSpeaking is reserved for the voice integration
	// (docs/44 §4.11) and carried from day one so the roster's speaking
	// indicator does not need a wire change later.
	RoomParticipantFlagSpeaking = 0x01
	// RoomParticipantFlagStreaming is set while the participant has at least
	// one attached broadcast.
	RoomParticipantFlagStreaming = 0x02
	roomParticipantFlagMask      = RoomParticipantFlagSpeaking | RoomParticipantFlagStreaming
)

// RoomEvent kinds. 0x40–0x4F (chat) is reserved, 0x50–0x5F is voice (R79
// allocates 0x50 and 0x51, R91 0x52 and 0x53), 0x60–0x6F is cameras (R89
// allocates 0x60 to 0x62), 0x70–0x7F is telemetry (R93 allocates 0x70),
// 0x80–0x8F is admission (R97 allocates 0x80 to 0x84), 0x90–0x9F is the
// desktop share (R97 allocates 0x90 to 0x92) and 0xA0–0xAF is moderation
// (R100 allocates 0xA0 to 0xA1, report.go); a parser returns
// ErrUnknownRoomKind for any kind it does not know.
const (
	RoomEventParticipantJoined  = 0x01
	RoomEventParticipantLeft    = 0x02
	RoomEventParticipantUpdated = 0x03
	RoomEventAttachmentAdded    = 0x10
	RoomEventAttachmentRemoved  = 0x11
	RoomEventAttachmentUpdated  = 0x12
	RoomEventRoomEnding         = 0x20
	RoomEventCommandRejected    = 0x30
	// RoomEventVoiceTicket answers one participant's VoiceJoin (docs/80
	// D5): where the bridge is and the ticket that opens a voice session
	// there. Out of sequence (see the layout comment).
	RoomEventVoiceTicket = 0x50
	// RoomEventVoiceRosterUpdated is the room's whole voice roster (docs/80
	// D15): who is in the Mumble channel, native and bridged. A snapshot,
	// replace never merge. Sent after every RoomState and on every change,
	// to participants that asked for RoomCapVoice. Out of sequence.
	RoomEventVoiceRosterUpdated = 0x51
	// RoomEventVoicePrivacy says whether the room's Mumble channel is
	// verified private (docs/95 D13): locked to the bridge's users, and read
	// back by every joined voice session. A snapshot of one bit. Sent after
	// every RoomState and on every change, to participants that asked for
	// RoomCapVoice, and only in rooms that asked the bridge for a private
	// channel; a room that never sends it is not private. Out of sequence.
	RoomEventVoicePrivacy = 0x52
	// RoomEventVoiceListening names the participants whose voice session is
	// listen-only (docs/95 OD15): in the channel and hearing it, with no
	// microphone in that session. A snapshot of the whole set, replace never
	// merge; a participant not in it is not listening. Sent after a
	// RoomState while the set is not empty (a RoomState clears what a
	// client holds) and on every change, to participants that asked for
	// RoomCapVoice. Out of sequence. A new kind and not a RoomVoiceUser*
	// bit, because every shipped parser rejects an unknown bit there and
	// skips an unknown kind.
	RoomEventVoiceListening = 0x53
	// RoomEventCameraTicket answers one participant's CameraStart (docs/93
	// D7): the ticket that opens CONNECT /publish?camera=<ticket>, and its
	// nonce, which the participant returns in CameraAttach. Out of sequence
	// (see the layout comment).
	RoomEventCameraTicket = 0x60
	// RoomEventCameraRosterUpdated is the room's camera roster and its
	// stream owners (docs/93 D3, D4). A snapshot, replace never merge. Sent
	// after every RoomState and on every change to either list, to
	// participants that asked for RoomCapCamera. Out of sequence.
	RoomEventCameraRosterUpdated = 0x61
	// RoomEventCameraViewTicket answers one participant's CameraWatch
	// (docs/93 D22): the ticket that opens /subscribe/<id>?camera=<ticket>
	// for the room's cameras, and how long it stays valid. Out of sequence.
	RoomEventCameraViewTicket = 0x62
	// RoomEventTelemetryHello gives one participant of a call its own
	// telemetry identity (docs/97 D8, D9): a TelemetryHello whose token's
	// role is TelemetryRoleParticipant and whose key is the room key, plus
	// the fleet's advertised ingest URL, because a room session gets no
	// TelemetryEndpoint record. Out of sequence (see the layout comment).
	RoomEventTelemetryHello = 0x70
	// RoomEventKnockQueue is the room's whole waiting list (docs/100 D10):
	// a snapshot, replace never merge. Sent after every RoomState while not
	// empty and on every change, to participants that asked for RoomCapAsk.
	// Out of sequence.
	RoomEventKnockQueue = 0x80
	// RoomEventKnockAnswered is one knock's outcome and who answered it
	// (docs/100 D5). To participants that asked for RoomCapAsk. Out of
	// sequence.
	RoomEventKnockAnswered = 0x81
	// RoomEventAskToJoin is the room's setting and whether the recipient is
	// a keeper (docs/100 D10, D26). Sent after every RoomState in a room
	// with cameras and on a change, to participants that asked for
	// RoomCapAsk. Out of sequence.
	RoomEventAskToJoin = 0x82
	// RoomEventPass gives one participant its pass for the room (docs/100
	// §5.5), for a reload. Out of sequence.
	RoomEventPass = 0x83
	// RoomEventRemoved is the last record a removed participant's session
	// carries before 4021 (docs/100 D13). Out of sequence.
	RoomEventRemoved = 0x84
	// RoomEventShareHandoff answers one participant's ShareHandoff
	// (docs/100 D18): the share ticket for the desktop app's link and the
	// claim key the browser keeps. Out of sequence.
	RoomEventShareHandoff = 0x90
	// RoomEventCompanionKey is a companion session's reconnect key, its
	// first record after the RoomState (docs/100 D20). Out of sequence.
	RoomEventCompanionKey = 0x91
	// RoomEventShareEnded tells a companion, or the owner whose browser
	// share moved to the desktop app, why the share ended (docs/100 D21).
	// Out of sequence.
	RoomEventShareEnded = 0x92
)

// RoomCommand kinds. Same reserved sub-ranges as events.
const (
	RoomCommandAttach      = 0x01
	RoomCommandDetach      = 0x02
	RoomCommandSetNickname = 0x03
	RoomCommandEndRoom     = 0x04
	RoomCommandResync      = 0x05
	// RoomCommandPresentSecret presents a static room's attach secret from
	// inside the room (docs/44 §4.8): a join's `attach=` without the
	// rejoin. The right one is answered by a RoomState with
	// RoomStateFlagAttachOK set; anything else by a CommandRejected:
	// BadProof for a wrong secret, Limit after too many of them in one
	// session (a join's own rate limit then applies), Unavailable when the
	// secret can't be read. The session goes on either way. Allocated
	// 2026-12-30; an older relay answers Unsupported.
	RoomCommandPresentSecret = 0x06
	// RoomCommandVoiceJoin asks for a voice ticket (docs/80 D5). Answered
	// by a VoiceTicket event, or a CommandRejected: Unsupported when the
	// room has no voice, Limit at -voice-max-users-per-room, Unavailable
	// while the room's Mumble channel is not reachable.
	RoomCommandVoiceJoin = 0x50
	// RoomCommandCameraStart asks for a camera publish ticket (docs/93 D7).
	// Answered by a CameraTicket event, or a CommandRejected: Unsupported
	// when the room has no cameras, Forbidden without the attach grant,
	// Limit at -max-room-cameras, Unavailable.
	RoomCommandCameraStart = 0x60
	// RoomCommandCameraAttach puts the caller's camera broadcast on the
	// roster: the minted broadcast ID, its resume token as proof, and the
	// nonce of the publish ticket it was published with.
	RoomCommandCameraAttach = 0x61
	// RoomCommandCameraStop removes the caller's camera from the roster.
	RoomCommandCameraStop = 0x62
	// RoomCommandCameraWatch asks for a view ticket (docs/93 D22). Answered
	// by a CameraViewTicket event, or a CommandRejected.
	RoomCommandCameraWatch = 0x63
	// RoomCommandAdmit lets a knock in (docs/100 D12): a knock ID, or 0 for
	// everyone waiting. Any participant that asked for RoomCapAsk; a knock
	// already answered is Gone.
	RoomCommandAdmit = 0x80
	// RoomCommandDecline declines one knock.
	RoomCommandDecline = 0x81
	// RoomCommandSetAskToJoin turns the room's setting on or off. A keeper
	// only (docs/100 D26); Forbidden otherwise.
	RoomCommandSetAskToJoin = 0x82
	// RoomCommandRemove removes a participant from an Ask to join room. A
	// keeper only; Unsupported in a room that does not ask.
	RoomCommandRemove = 0x83
	// RoomCommandShareHandoff asks for a desktop share ticket (docs/100
	// D18). Answered by a ShareHandoff event; Unsupported without cameras.
	RoomCommandShareHandoff = 0x90
	// RoomCommandClaimShare rebinds a companion to the caller after a
	// reload (docs/100 D23), with the claim key its ShareHandoff carried.
	RoomCommandClaimShare = 0x91
)

// AskToJoin flags (RoomEventAskToJoin; SetAskToJoin carries the first only).
const (
	// RoomAskFlagOn: the room asks.
	RoomAskFlagOn = 0x01
	// RoomAskFlagKeeper: the recipient may switch the setting and remove
	// people (docs/100 D26). Never set in SetAskToJoin.
	RoomAskFlagKeeper = 0x02
	roomAskFlagMask   = RoomAskFlagOn | RoomAskFlagKeeper
)

// RoomKnockEntry flags.
const (
	// RoomKnockEntryFlagAskedBefore: this knock's address was declined
	// before in this room (docs/100 D9). The address itself is never sent.
	RoomKnockEntryFlagAskedBefore = 0x01
	roomKnockEntryFlagMask        = RoomKnockEntryFlagAskedBefore
)

// RoomKnockOutcome values (RoomEventKnockAnswered).
const (
	RoomKnockOutcomeLetIn     = 1
	RoomKnockOutcomeDeclined  = 2
	RoomKnockOutcomeCancelled = 3
	RoomKnockOutcomeExpired   = 4
	roomKnockOutcomeMax       = RoomKnockOutcomeExpired
)

// RoomShareEnded reasons (RoomEventShareEnded, docs/100 §5.11).
const (
	RoomShareEndedBrowser   = 1 // shared from the browser
	RoomShareEndedStopped   = 2 // stopped from the call
	RoomShareEndedLeft      = 3 // you left the call
	RoomShareEndedRemoved   = 4
	RoomShareEndedReplaced  = 5
	RoomShareEndedToDesktop = 6 // moved to the desktop app (to the owner)
	roomShareEndedMax       = RoomShareEndedToDesktop
)

// RoomCamera flags.
const (
	// RoomCameraFlagLive is set while the camera's publisher session is up;
	// clear means the camera is in its publisher grace.
	RoomCameraFlagLive = 0x01
	roomCameraFlagMask = RoomCameraFlagLive
)

// VoiceRosterUpdated flags.
const (
	// RoomVoiceRosterFlagAvailable is set while the bridge watches the
	// room's Mumble channel (the observer is connected and in it). Clear
	// means voice is unavailable right now; the roster is then empty.
	RoomVoiceRosterFlagAvailable = 0x01
	roomVoiceRosterFlagMask      = RoomVoiceRosterFlagAvailable
)

// VoicePrivacy flags.
const (
	// RoomVoicePrivacyFlagPrivate is set while the room's voice channel is
	// verified private: at least one voice session is joined and every
	// joined session read the channel's lock back (docs/95 D13).
	RoomVoicePrivacyFlagPrivate = 0x01
	roomVoicePrivacyFlagMask    = RoomVoicePrivacyFlagPrivate
)

// Voice roster entry kinds.
const (
	// RoomVoiceKindMumble is a native Mumble user (not a participant).
	RoomVoiceKindMumble = 0
	// RoomVoiceKindGawk is a bridged gawk participant; ParticipantID says
	// which, and the roster shows its gawk nickname.
	RoomVoiceKindGawk = 1
	roomVoiceKindMax  = RoomVoiceKindGawk
)

// Voice roster entry flags.
const (
	RoomVoiceUserSelfMute   = 0x01
	RoomVoiceUserSelfDeaf   = 0x02
	RoomVoiceUserMute       = 0x04 // server mute
	RoomVoiceUserDeaf       = 0x08 // server deafen
	RoomVoiceUserSuppressed = 0x10
	roomVoiceUserFlagMask   = 0x1f
)

// RoomEndReason values (RoomEvent.RoomEnding).
const (
	RoomEndReasonEmpty    = 1
	RoomEndReasonCreator  = 2
	RoomEndReasonOperator = 3
)

// RoomDetachReason values (RoomEvent.AttachmentRemoved).
const (
	RoomDetachReasonPublisher = 0
	RoomDetachReasonCreator   = 1
	RoomDetachReasonExpired   = 2
	RoomDetachReasonRoomEnd   = 3
	// RoomDetachReasonRemoved: the attachment's owner was removed from the
	// room (R97, docs/100 §5.6).
	RoomDetachReasonRemoved = 4
)

// RoomRejectReason values (RoomEvent.CommandRejected). Every distinct
// failure a command can hit crosses the wire as its own reason, never a
// catch-all (CODE-REVIEW.md "error mapping at boundaries").
const (
	// RoomRejectLimit: -max-room-broadcasts (or the CR's override) reached.
	RoomRejectLimit = 1
	// RoomRejectBadProof: the attach resume token does not verify, or the
	// secret presented is not the room's.
	RoomRejectBadProof = 2
	// RoomRejectNotFound: the broadcast is unknown to the fleet, or the
	// attachment to detach does not exist.
	RoomRejectNotFound = 3
	// RoomRejectForbidden: the participant lacks the grant (attach without
	// the attach secret, detach-other / end without the creator token).
	RoomRejectForbidden = 4
	// RoomRejectAlreadyAttached: the broadcast is attached to another room
	// (D1: at most one room per broadcast).
	RoomRejectAlreadyAttached = 5
	// RoomRejectUnsupported: the relay does not implement the command kind
	// (a reserved chat/voice/camera command on a relay without it).
	RoomRejectUnsupported = 6
	// RoomRejectUnavailable: the command needs the API server and it is
	// unreachable (docs/44 §6, fail closed).
	RoomRejectUnavailable = 7
	// RoomRejectGone: the knock was already answered, cancelled or expired,
	// or the participant to remove has left (R97, docs/100 D5).
	RoomRejectGone = 8
)

// Sentinel errors for the room protocol.
var (
	// ErrBadRoomRecord indicates a room record whose length prefix is zero
	// or exceeds MaxRoomRecordSize.
	ErrBadRoomRecord = errors.New("wire: invalid room record")
	// ErrBadRoomHello indicates a RoomHello that fails validation.
	ErrBadRoomHello = errors.New("wire: invalid room hello")
	// ErrBadRoomState indicates a RoomState that fails validation.
	ErrBadRoomState = errors.New("wire: invalid room state")
	// ErrBadRoomEvent indicates a RoomEvent that fails validation.
	ErrBadRoomEvent = errors.New("wire: invalid room event")
	// ErrBadRoomCommand indicates a RoomCommand that fails validation.
	ErrBadRoomCommand = errors.New("wire: invalid room command")
	// ErrUnknownRoomKind indicates a RoomEvent or RoomCommand of a kind this
	// implementation does not know — the docs/44 §4.11 reserved ranges. A
	// reader skips the record; a relay answers RoomRejectUnsupported.
	ErrUnknownRoomKind = errors.New("wire: unknown room event/command kind")
)

// RoomHello is the parsed contents of a RoomHello record.
type RoomHello struct {
	// Protocol is the room protocol version; RoomProtocolVersion today.
	Protocol uint8
	// ClientKind is one of the RoomClient* constants.
	ClientKind uint8
	// WantCaps is the requested RoomCap* bitmap (0 in v1 clients).
	WantCaps uint8
	// Nickname is the requested display name; may be empty (the relay then
	// assigns one).
	Nickname string
}

// RoomAttachment is one attached broadcast as carried in RoomState and the
// attachment events.
type RoomAttachment struct {
	BroadcastID string
	Label       string
	Live        bool
	ViewerCount uint32
}

// RoomParticipant is one participant as carried in RoomState and the
// participant events.
type RoomParticipant struct {
	ID       uint16
	Kind     uint8
	Flags    uint8
	Nickname string
	// Identity is reserved (docs/44 §4.11); empty in v1.
	Identity string
}

// RoomState is the parsed contents of a RoomState record.
type RoomState struct {
	Flags        uint8
	Caps         uint8
	Seq          uint32
	YourID       uint16
	Code         string
	DisplayName  string
	CreatorToken []byte
	// Key is the room's HMAC'd handle (RoomKeySize bytes) or empty when
	// the relay has none to give.
	Key          []byte
	Attachments  []RoomAttachment
	Participants []RoomParticipant
}

// RoomEvent is the parsed contents of a RoomEvent record. Which fields are
// meaningful depends on Kind (see the layout comment at the top of the
// file).
type RoomEvent struct {
	Seq  uint32
	Kind uint8
	// Participant is set for ParticipantJoined / ParticipantUpdated; only
	// its ID for ParticipantLeft.
	Participant RoomParticipant
	// Attachment is set for AttachmentAdded / AttachmentUpdated; only its
	// BroadcastID for AttachmentRemoved.
	Attachment RoomAttachment
	// Reason is the RoomEndReason* (RoomEnding), RoomDetachReason*
	// (AttachmentRemoved) or RoomRejectReason* (CommandRejected).
	Reason uint8
	// Command is the rejected command's kind (CommandRejected).
	Command uint8
	// Message is the human-readable rejection detail (CommandRejected).
	Message string
	// VoiceURL and VoiceTicket are a VoiceTicket event's bridge URL and
	// ticket; the ticket aliases the input record on parse.
	VoiceURL    string
	VoiceTicket []byte
	// VoiceFlags and VoiceRoster are a VoiceRosterUpdated event's
	// RoomVoiceRosterFlag* bitmap and entries.
	VoiceFlags  uint8
	VoiceRoster []VoiceRosterEntry
	// VoicePrivacyFlags is a VoicePrivacy event's RoomVoicePrivacyFlag*
	// bitmap.
	VoicePrivacyFlags uint8
	// VoiceListening is a VoiceListening event's participant IDs, strictly
	// ascending.
	VoiceListening []uint16
	// CameraNonce and CameraTicket are a CameraTicket event's publish
	// ticket nonce (exactly CameraNonceSize bytes) and ticket. Both alias
	// the input record on parse.
	CameraNonce  []byte
	CameraTicket []byte
	// Cameras and StreamOwners are a CameraRosterUpdated event's two lists;
	// StreamOwners alone is a StreamOwners event's (R100).
	Cameras      []RoomCamera
	StreamOwners []RoomStreamOwner
	// CameraViewTicket and CameraViewTTLMillis are a CameraViewTicket
	// event's ticket and the time it stays valid, in milliseconds from when
	// the relay sent it (never 0). The ticket aliases the input record on
	// parse.
	CameraViewTicket    []byte
	CameraViewTTLMillis uint32
	// TelemetryHello and TelemetryURL are a TelemetryHello event's hello
	// (BroadcastKey holds the room key, RoomKeySize bytes) and advertised
	// ingest URL ("" for none). Token and BroadcastKey alias the input
	// record on parse.
	TelemetryHello TelemetryHello
	TelemetryURL   string
	// Knocks is a KnockQueue event's waiting list, oldest knock first is
	// the relay's order; the wire requires ascending knock IDs.
	Knocks []RoomKnockEntry
	// KnockID, KnockOutcome and KnockBy are a KnockAnswered event's.
	KnockID      uint16
	KnockOutcome uint8
	KnockBy      uint16
	// AskFlags is an AskToJoin event's RoomAskFlag* bitmap.
	AskFlags uint8
	// Pass is a Pass event's pass (RoomPassSize bytes); aliases the input
	// record on parse.
	Pass []byte
	// ShareTicket and ShareClaimKey are a ShareHandoff event's; both alias
	// the input record on parse.
	ShareTicket   []byte
	ShareClaimKey []byte
	// CompanionKey is a CompanionKey event's key; aliases the input.
	CompanionKey []byte
	// ReportID is a ReportAck event's: the reporter's own number (R100).
	ReportID uint16
}

// RoomKnockEntry is one person waiting to be let in (docs/100 §5.4).
type RoomKnockEntry struct {
	KnockID uint16
	Flags   uint8
	// Waited is how long they have waited, in whole seconds.
	Waited   uint16
	Nickname string
}

// RoomCamera is one camera on a room's camera roster.
type RoomCamera struct {
	ParticipantID uint16
	BroadcastID   string
	Live          bool
}

// RoomStreamOwner says which participant attached one of the room's
// attachments (docs/93 D4).
type RoomStreamOwner struct {
	BroadcastID   string
	ParticipantID uint16
}

// VoiceRosterEntry is one person in a room's Mumble channel.
type VoiceRosterEntry struct {
	Session       uint32
	Kind          uint8
	ParticipantID uint16
	Flags         uint8
	Name          string
}

// RoomCommand is the parsed contents of a RoomCommand record.
type RoomCommand struct {
	Kind uint8
	// BroadcastID is set for Attach / Detach / CameraAttach.
	BroadcastID string
	// ResumeToken is the attach proof (Attach and CameraAttach), exactly
	// ResumeTokenSize bytes. Aliases the input record on parse.
	ResumeToken []byte
	// CameraNonce is the publish ticket's nonce (CameraAttach only), exactly
	// CameraNonceSize bytes. Aliases the input record on parse.
	CameraNonce []byte
	// Label is the attachment label (Attach only).
	Label string
	// Nickname is the new nickname (SetNickname only).
	Nickname string
	// Secret is the attach secret (PresentSecret only). A credential:
	// never logged.
	Secret string
	// KnockID is the knock answered (Admit, Decline).
	KnockID uint16
	// AskFlags is SetAskToJoin's flags (RoomAskFlagOn only).
	AskFlags uint8
	// ParticipantID is the participant to remove (Remove).
	ParticipantID uint16
	// ClaimKey is ClaimShare's key, exactly ShareClaimKeySize bytes.
	// Aliases the input record on parse.
	ClaimKey []byte
	// ReportID, Report and ReportTarget are a Report's (R100, report.go).
	ReportID     uint16
	Report       Report
	ReportTarget ReportTarget
}

// --- record framing ---------------------------------------------------------

// AppendRoomRecord frames one already-encoded room message (Version ‖ Type ‖
// payload, as produced by the AppendRoom* functions) as a length-prefixed
// record for a room control stream.
func AppendRoomRecord(dst, msg []byte) ([]byte, error) {
	if len(msg) < 2 || len(msg) > MaxRoomRecordSize {
		return nil, fmt.Errorf("%w: %d bytes, want 2-%d", ErrBadRoomRecord, len(msg), MaxRoomRecordSize)
	}
	dst = binary.BigEndian.AppendUint16(dst, uint16(len(msg)))
	return append(dst, msg...), nil
}

// ParseRoomRecordLength validates a room record's length prefix and returns
// the framed message length. It exists so a stream reader never allocates
// from an unvalidated length.
func ParseRoomRecordLength(hdr []byte) (int, error) {
	if len(hdr) < RoomRecordHeaderSize {
		return 0, fmt.Errorf("%w: %d bytes, need %d for record header", ErrShortDatagram, len(hdr), RoomRecordHeaderSize)
	}
	n := int(binary.BigEndian.Uint16(hdr[:2]))
	if n < 2 || n > MaxRoomRecordSize {
		return 0, fmt.Errorf("%w: length %d, want 2-%d", ErrBadRoomRecord, n, MaxRoomRecordSize)
	}
	return n, nil
}

// ReadRoomRecord reads one framed record from a room control stream and
// returns its message (Version ‖ Type ‖ payload). The length is validated
// before any allocation.
func ReadRoomRecord(r io.Reader) ([]byte, error) {
	var hdr [RoomRecordHeaderSize]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n, err := ParseRoomRecordLength(hdr[:])
	if err != nil {
		return nil, err
	}
	msg := make([]byte, n)
	if _, err := io.ReadFull(r, msg); err != nil {
		return nil, err
	}
	return msg, nil
}

// --- shared field helpers -------------------------------------------------

// roomReader is a bounds-checked cursor over one record. Every read reports
// an overrun through the record's sentinel error rather than panicking.
type roomReader struct {
	buf []byte
	off int
	err error
}

func (r *roomReader) fail(err error, format string, args ...any) {
	if r.err == nil {
		r.err = fmt.Errorf("%w: "+format, append([]any{err}, args...)...)
	}
}

func (r *roomReader) u8(sentinel error) uint8 {
	if r.err != nil {
		return 0
	}
	if r.off+1 > len(r.buf) {
		r.fail(sentinel, "truncated at byte %d", r.off)
		return 0
	}
	v := r.buf[r.off]
	r.off++
	return v
}

func (r *roomReader) u16(sentinel error) uint16 {
	if r.err != nil {
		return 0
	}
	if r.off+2 > len(r.buf) {
		r.fail(sentinel, "truncated at byte %d", r.off)
		return 0
	}
	v := binary.BigEndian.Uint16(r.buf[r.off:])
	r.off += 2
	return v
}

func (r *roomReader) u32(sentinel error) uint32 {
	if r.err != nil {
		return 0
	}
	if r.off+4 > len(r.buf) {
		r.fail(sentinel, "truncated at byte %d", r.off)
		return 0
	}
	v := binary.BigEndian.Uint32(r.buf[r.off:])
	r.off += 4
	return v
}

// bytes8 reads a uint8-length-prefixed byte field, bounded by max.
func (r *roomReader) bytes8(sentinel error, what string, max int) []byte {
	n := int(r.u8(sentinel))
	if r.err != nil {
		return nil
	}
	if n > max {
		r.fail(sentinel, "%s %d bytes, max %d", what, n, max)
		return nil
	}
	if r.off+n > len(r.buf) {
		r.fail(sentinel, "%s overruns record", what)
		return nil
	}
	v := r.buf[r.off : r.off+n]
	r.off += n
	return v
}

// fixed reads an n-byte field with no length prefix.
func (r *roomReader) fixed(sentinel error, what string, n int) []byte {
	if r.err != nil {
		return nil
	}
	if r.off+n > len(r.buf) {
		r.fail(sentinel, "%s overruns record", what)
		return nil
	}
	v := r.buf[r.off : r.off+n]
	r.off += n
	return v
}

// bytes16 reads a uint16-length-prefixed byte field, bounded by max.
func (r *roomReader) bytes16(sentinel error, what string, max int) []byte {
	n := int(r.u16(sentinel))
	if r.err != nil {
		return nil
	}
	if n > max {
		r.fail(sentinel, "%s %d bytes, max %d", what, n, max)
		return nil
	}
	if r.off+n > len(r.buf) {
		r.fail(sentinel, "%s overruns record", what)
		return nil
	}
	v := r.buf[r.off : r.off+n]
	r.off += n
	return v
}

// str8 reads a uint8-length-prefixed UTF-8 string field, bounded by max.
func (r *roomReader) str8(sentinel error, what string, max int) string {
	b := r.bytes8(sentinel, what, max)
	if r.err != nil {
		return ""
	}
	if !utf8.Valid(b) {
		r.fail(sentinel, "%s is not valid UTF-8", what)
		return ""
	}
	return string(b)
}

// broadcastID reads a uint8-length-prefixed broadcast ID and normalizes it.
func (r *roomReader) broadcastID(sentinel error) string {
	b := r.bytes8(sentinel, "broadcast id", broadcastid.Length)
	if r.err != nil {
		return ""
	}
	id, err := broadcastid.Normalize(string(b))
	if err != nil {
		r.fail(sentinel, "broadcast id %q", string(b))
		return ""
	}
	return id
}

// done asserts the record was consumed exactly (house strictness).
func (r *roomReader) done(sentinel error) error {
	if r.err != nil {
		return r.err
	}
	if r.off != len(r.buf) {
		return fmt.Errorf("%w: %d trailing bytes", sentinel, len(r.buf)-r.off)
	}
	return nil
}

func checkPrefix(msg []byte, msgType uint8, minLen int, what string) error {
	if len(msg) < minLen {
		return fmt.Errorf("%w: %d bytes, need at least %d for %s", ErrShortDatagram, len(msg), minLen, what)
	}
	if msg[0] != Version {
		return fmt.Errorf("%w: 0x%02x", ErrBadVersion, msg[0])
	}
	if msg[1] != msgType {
		return fmt.Errorf("%w: got 0x%02x, want %s 0x%02x", ErrBadType, msg[1], what, msgType)
	}
	return nil
}

func appendStr8(dst []byte, s string, max int, sentinel error, what string) ([]byte, error) {
	if len(s) > max {
		return nil, fmt.Errorf("%w: %s %d bytes, max %d", sentinel, what, len(s), max)
	}
	if !utf8.ValidString(s) {
		return nil, fmt.Errorf("%w: %s is not valid UTF-8", sentinel, what)
	}
	dst = append(dst, uint8(len(s)))
	return append(dst, s...), nil
}

func appendBroadcastID(dst []byte, id string, sentinel error) ([]byte, error) {
	norm, err := broadcastid.Normalize(id)
	if err != nil {
		return nil, fmt.Errorf("%w: broadcast id %q", sentinel, id)
	}
	dst = append(dst, uint8(len(norm)))
	return append(dst, norm...), nil
}

func appendRoomAttachment(dst []byte, a RoomAttachment, sentinel error) ([]byte, error) {
	var err error
	if dst, err = appendBroadcastID(dst, a.BroadcastID, sentinel); err != nil {
		return nil, err
	}
	if dst, err = appendStr8(dst, a.Label, MaxRoomLabelLen, sentinel, "label"); err != nil {
		return nil, err
	}
	var flags uint8
	if a.Live {
		flags |= RoomAttachmentFlagLive
	}
	dst = append(dst, flags)
	return binary.BigEndian.AppendUint32(dst, a.ViewerCount), nil
}

func (r *roomReader) attachment(sentinel error) RoomAttachment {
	var a RoomAttachment
	a.BroadcastID = r.broadcastID(sentinel)
	a.Label = r.str8(sentinel, "label", MaxRoomLabelLen)
	flags := r.u8(sentinel)
	if r.err == nil && flags&^roomAttachmentFlagMask != 0 {
		r.fail(sentinel, "reserved attachment flag bits set (0x%02x)", flags)
	}
	a.Live = flags&RoomAttachmentFlagLive != 0
	a.ViewerCount = r.u32(sentinel)
	return a
}

func appendRoomParticipant(dst []byte, p RoomParticipant, sentinel error) ([]byte, error) {
	if p.Kind > roomClientKindMax {
		return nil, fmt.Errorf("%w: participant kind %d", sentinel, p.Kind)
	}
	if p.Flags&^roomParticipantFlagMask != 0 {
		return nil, fmt.Errorf("%w: reserved participant flag bits set (0x%02x)", sentinel, p.Flags)
	}
	dst = binary.BigEndian.AppendUint16(dst, p.ID)
	dst = append(dst, p.Kind, p.Flags)
	var err error
	if dst, err = appendStr8(dst, p.Nickname, MaxRoomNicknameLen, sentinel, "nickname"); err != nil {
		return nil, err
	}
	return appendStr8(dst, p.Identity, MaxRoomIdentityLen, sentinel, "identity")
}

func (r *roomReader) participant(sentinel error) RoomParticipant {
	var p RoomParticipant
	p.ID = r.u16(sentinel)
	p.Kind = r.u8(sentinel)
	if r.err == nil && p.Kind > roomClientKindMax {
		r.fail(sentinel, "participant kind %d", p.Kind)
	}
	p.Flags = r.u8(sentinel)
	if r.err == nil && p.Flags&^roomParticipantFlagMask != 0 {
		r.fail(sentinel, "reserved participant flag bits set (0x%02x)", p.Flags)
	}
	p.Nickname = r.str8(sentinel, "nickname", MaxRoomNicknameLen)
	p.Identity = r.str8(sentinel, "identity", MaxRoomIdentityLen)
	return p
}

// --- RoomHello (0x13) -------------------------------------------------------

// AppendRoomHello appends a RoomHello message encoding h to dst.
func AppendRoomHello(dst []byte, h RoomHello) ([]byte, error) {
	if h.Protocol != RoomProtocolVersion {
		return nil, fmt.Errorf("%w: protocol %d, want %d", ErrBadRoomHello, h.Protocol, RoomProtocolVersion)
	}
	if h.ClientKind > roomClientKindMax {
		return nil, fmt.Errorf("%w: client kind %d", ErrBadRoomHello, h.ClientKind)
	}
	if h.WantCaps&^roomCapMask != 0 {
		return nil, fmt.Errorf("%w: reserved capability bits set (0x%02x)", ErrBadRoomHello, h.WantCaps)
	}
	dst = append(dst, Version, TypeRoomHello, h.Protocol, h.ClientKind, h.WantCaps)
	return appendStr8(dst, h.Nickname, MaxRoomNicknameLen, ErrBadRoomHello, "nickname")
}

// ParseRoomHello parses a RoomHello message. Strict: exact length, known
// protocol version and client kind, reserved capability bits zero.
func ParseRoomHello(msg []byte) (RoomHello, error) {
	if err := checkPrefix(msg, TypeRoomHello, 6, "room hello"); err != nil {
		return RoomHello{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var h RoomHello
	h.Protocol = r.u8(ErrBadRoomHello)
	if r.err == nil && h.Protocol != RoomProtocolVersion {
		r.fail(ErrBadRoomHello, "protocol %d, want %d", h.Protocol, RoomProtocolVersion)
	}
	h.ClientKind = r.u8(ErrBadRoomHello)
	if r.err == nil && h.ClientKind > roomClientKindMax {
		r.fail(ErrBadRoomHello, "client kind %d", h.ClientKind)
	}
	h.WantCaps = r.u8(ErrBadRoomHello)
	if r.err == nil && h.WantCaps&^roomCapMask != 0 {
		r.fail(ErrBadRoomHello, "reserved capability bits set (0x%02x)", h.WantCaps)
	}
	h.Nickname = r.str8(ErrBadRoomHello, "nickname", MaxRoomNicknameLen)
	if err := r.done(ErrBadRoomHello); err != nil {
		return RoomHello{}, err
	}
	return h, nil
}

// --- RoomState (0x14) -------------------------------------------------------

// AppendRoomState appends a RoomState message encoding s to dst.
func AppendRoomState(dst []byte, s RoomState) ([]byte, error) {
	if s.Flags&^roomStateFlagMask != 0 {
		return nil, fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadRoomState, s.Flags)
	}
	if s.Caps&^roomCapMask != 0 {
		return nil, fmt.Errorf("%w: reserved capability bits set (0x%02x)", ErrBadRoomState, s.Caps)
	}
	if len(s.Code) == 0 {
		return nil, fmt.Errorf("%w: empty code", ErrBadRoomState)
	}
	if len(s.CreatorToken) != 0 && len(s.CreatorToken) != RoomCreatorTokenSize {
		return nil, fmt.Errorf("%w: creator token %d bytes, want 0 or %d", ErrBadRoomState, len(s.CreatorToken), RoomCreatorTokenSize)
	}
	if len(s.Key) != 0 && len(s.Key) != RoomKeySize {
		return nil, fmt.Errorf("%w: key %d bytes, want 0 or %d", ErrBadRoomState, len(s.Key), RoomKeySize)
	}
	if len(s.Attachments) > 255 {
		return nil, fmt.Errorf("%w: %d attachments, max 255", ErrBadRoomState, len(s.Attachments))
	}
	if len(s.Participants) > 65535 {
		return nil, fmt.Errorf("%w: %d participants, max 65535", ErrBadRoomState, len(s.Participants))
	}
	dst = append(dst, Version, TypeRoomState, s.Flags, s.Caps)
	dst = binary.BigEndian.AppendUint32(dst, s.Seq)
	dst = binary.BigEndian.AppendUint16(dst, s.YourID)
	var err error
	if dst, err = appendStr8(dst, s.Code, MaxRoomCodeLen, ErrBadRoomState, "code"); err != nil {
		return nil, err
	}
	if dst, err = appendStr8(dst, s.DisplayName, MaxRoomDisplayNameLen, ErrBadRoomState, "display name"); err != nil {
		return nil, err
	}
	dst = append(dst, uint8(len(s.CreatorToken)))
	dst = append(dst, s.CreatorToken...)
	dst = append(dst, uint8(len(s.Key)))
	dst = append(dst, s.Key...)
	dst = append(dst, uint8(len(s.Attachments)))
	for _, a := range s.Attachments {
		if dst, err = appendRoomAttachment(dst, a, ErrBadRoomState); err != nil {
			return nil, err
		}
	}
	dst = binary.BigEndian.AppendUint16(dst, uint16(len(s.Participants)))
	for _, p := range s.Participants {
		if dst, err = appendRoomParticipant(dst, p, ErrBadRoomState); err != nil {
			return nil, err
		}
	}
	if len(dst) > MaxRoomRecordSize {
		return nil, fmt.Errorf("%w: %d bytes exceeds MaxRoomRecordSize", ErrBadRoomState, len(dst))
	}
	return dst, nil
}

// ParseRoomState parses a RoomState message. The returned CreatorToken and
// Key alias msg (no copy, like every other parser here): a caller that
// keeps the state past the record buffer's lifetime must copy them. Strict:
// exact length, reserved bits zero.
func ParseRoomState(msg []byte) (RoomState, error) {
	if err := checkPrefix(msg, TypeRoomState, 16, "room state"); err != nil {
		return RoomState{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var s RoomState
	s.Flags = r.u8(ErrBadRoomState)
	if r.err == nil && s.Flags&^roomStateFlagMask != 0 {
		r.fail(ErrBadRoomState, "reserved flag bits set (0x%02x)", s.Flags)
	}
	s.Caps = r.u8(ErrBadRoomState)
	if r.err == nil && s.Caps&^roomCapMask != 0 {
		r.fail(ErrBadRoomState, "reserved capability bits set (0x%02x)", s.Caps)
	}
	s.Seq = r.u32(ErrBadRoomState)
	s.YourID = r.u16(ErrBadRoomState)
	s.Code = r.str8(ErrBadRoomState, "code", MaxRoomCodeLen)
	if r.err == nil && s.Code == "" {
		r.fail(ErrBadRoomState, "empty code")
	}
	s.DisplayName = r.str8(ErrBadRoomState, "display name", MaxRoomDisplayNameLen)
	tok := r.bytes8(ErrBadRoomState, "creator token", RoomCreatorTokenSize)
	if r.err == nil && len(tok) != 0 && len(tok) != RoomCreatorTokenSize {
		r.fail(ErrBadRoomState, "creator token %d bytes, want 0 or %d", len(tok), RoomCreatorTokenSize)
	}
	if len(tok) > 0 {
		s.CreatorToken = tok
	}
	key := r.bytes8(ErrBadRoomState, "key", RoomKeySize)
	if r.err == nil && len(key) != 0 && len(key) != RoomKeySize {
		r.fail(ErrBadRoomState, "key %d bytes, want 0 or %d", len(key), RoomKeySize)
	}
	if len(key) > 0 {
		s.Key = key
	}
	n := int(r.u8(ErrBadRoomState))
	for i := 0; i < n && r.err == nil; i++ {
		s.Attachments = append(s.Attachments, r.attachment(ErrBadRoomState))
	}
	m := int(r.u16(ErrBadRoomState))
	for i := 0; i < m && r.err == nil; i++ {
		s.Participants = append(s.Participants, r.participant(ErrBadRoomState))
	}
	if err := r.done(ErrBadRoomState); err != nil {
		return RoomState{}, err
	}
	return s, nil
}

// --- RoomEvent (0x15) -------------------------------------------------------

// AppendRoomEvent appends a RoomEvent message encoding e to dst. Unknown
// kinds are refused with ErrUnknownRoomKind: a relay only emits what it
// implements.
func AppendRoomEvent(dst []byte, e RoomEvent) ([]byte, error) {
	dst = append(dst, Version, TypeRoomEvent)
	dst = binary.BigEndian.AppendUint32(dst, e.Seq)
	dst = append(dst, e.Kind)
	var err error
	switch e.Kind {
	case RoomEventParticipantJoined, RoomEventParticipantUpdated:
		dst, err = appendRoomParticipant(dst, e.Participant, ErrBadRoomEvent)
	case RoomEventParticipantLeft:
		dst = binary.BigEndian.AppendUint16(dst, e.Participant.ID)
	case RoomEventAttachmentAdded, RoomEventAttachmentUpdated:
		dst, err = appendRoomAttachment(dst, e.Attachment, ErrBadRoomEvent)
	case RoomEventAttachmentRemoved:
		if dst, err = appendBroadcastID(dst, e.Attachment.BroadcastID, ErrBadRoomEvent); err == nil {
			dst = append(dst, e.Reason)
		}
	case RoomEventRoomEnding:
		dst = append(dst, e.Reason)
	case RoomEventCommandRejected:
		dst = append(dst, e.Command, e.Reason)
		dst, err = appendStr8(dst, e.Message, MaxRoomRejectMessageLen, ErrBadRoomEvent, "message")
	case RoomEventVoiceTicket:
		if len(e.VoiceURL) == 0 || len(e.VoiceURL) > MaxVoiceURLLen {
			return nil, fmt.Errorf("%w: voice url %d bytes, want 1-%d", ErrBadRoomEvent, len(e.VoiceURL), MaxVoiceURLLen)
		}
		if len(e.VoiceTicket) == 0 || len(e.VoiceTicket) > MaxVoiceTicketLen {
			return nil, fmt.Errorf("%w: voice ticket %d bytes, want 1-%d", ErrBadRoomEvent, len(e.VoiceTicket), MaxVoiceTicketLen)
		}
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.VoiceURL)))
		dst = append(dst, e.VoiceURL...)
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.VoiceTicket)))
		dst = append(dst, e.VoiceTicket...)
	case RoomEventVoiceRosterUpdated:
		if e.VoiceFlags&^roomVoiceRosterFlagMask != 0 {
			return nil, fmt.Errorf("%w: reserved voice roster flag bits set (0x%02x)", ErrBadRoomEvent, e.VoiceFlags)
		}
		if len(e.VoiceRoster) > MaxVoiceRosterEntries {
			return nil, fmt.Errorf("%w: %d voice roster entries, max %d", ErrBadRoomEvent, len(e.VoiceRoster), MaxVoiceRosterEntries)
		}
		dst = append(dst, e.VoiceFlags)
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.VoiceRoster)))
		for _, v := range e.VoiceRoster {
			if v.Kind > roomVoiceKindMax {
				return nil, fmt.Errorf("%w: voice roster kind %d", ErrBadRoomEvent, v.Kind)
			}
			if v.Flags&^roomVoiceUserFlagMask != 0 {
				return nil, fmt.Errorf("%w: reserved voice user flag bits set (0x%02x)", ErrBadRoomEvent, v.Flags)
			}
			dst = binary.BigEndian.AppendUint32(dst, v.Session)
			dst = append(dst, v.Kind)
			dst = binary.BigEndian.AppendUint16(dst, v.ParticipantID)
			dst = append(dst, v.Flags)
			if dst, err = appendStr8(dst, v.Name, MaxVoiceNameLen, ErrBadRoomEvent, "voice name"); err != nil {
				return nil, err
			}
		}
	case RoomEventCameraTicket:
		if len(e.CameraNonce) != CameraNonceSize {
			return nil, fmt.Errorf("%w: camera nonce %d bytes, want %d", ErrBadRoomEvent, len(e.CameraNonce), CameraNonceSize)
		}
		if len(e.CameraTicket) == 0 || len(e.CameraTicket) > MaxCameraTicketLen {
			return nil, fmt.Errorf("%w: camera ticket %d bytes, want 1-%d", ErrBadRoomEvent, len(e.CameraTicket), MaxCameraTicketLen)
		}
		dst = append(dst, uint8(len(e.CameraNonce)))
		dst = append(dst, e.CameraNonce...)
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.CameraTicket)))
		dst = append(dst, e.CameraTicket...)
	case RoomEventVoicePrivacy:
		if e.VoicePrivacyFlags&^roomVoicePrivacyFlagMask != 0 {
			return nil, fmt.Errorf("%w: reserved voice privacy flag bits set (0x%02x)", ErrBadRoomEvent, e.VoicePrivacyFlags)
		}
		dst = append(dst, e.VoicePrivacyFlags)
	case RoomEventVoiceListening:
		if len(e.VoiceListening) > MaxVoiceRosterEntries {
			return nil, fmt.Errorf("%w: %d listening participants, max %d", ErrBadRoomEvent, len(e.VoiceListening), MaxVoiceRosterEntries)
		}
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.VoiceListening)))
		for i, id := range e.VoiceListening {
			if id == 0 || (i > 0 && id <= e.VoiceListening[i-1]) {
				return nil, fmt.Errorf("%w: listening participant %d out of order or zero", ErrBadRoomEvent, id)
			}
			dst = binary.BigEndian.AppendUint16(dst, id)
		}
	case RoomEventCameraRosterUpdated:
		if len(e.Cameras) > MaxRoomCameras {
			return nil, fmt.Errorf("%w: %d cameras, max %d", ErrBadRoomEvent, len(e.Cameras), MaxRoomCameras)
		}
		if len(e.StreamOwners) > MaxRoomStreamOwners {
			return nil, fmt.Errorf("%w: %d stream owners, max %d", ErrBadRoomEvent, len(e.StreamOwners), MaxRoomStreamOwners)
		}
		dst = append(dst, uint8(len(e.Cameras)))
		for _, c := range e.Cameras {
			dst = binary.BigEndian.AppendUint16(dst, c.ParticipantID)
			if dst, err = appendBroadcastID(dst, c.BroadcastID, ErrBadRoomEvent); err != nil {
				return nil, err
			}
			var flags uint8
			if c.Live {
				flags |= RoomCameraFlagLive
			}
			dst = append(dst, flags)
		}
		dst = append(dst, uint8(len(e.StreamOwners)))
		for _, o := range e.StreamOwners {
			if dst, err = appendBroadcastID(dst, o.BroadcastID, ErrBadRoomEvent); err != nil {
				return nil, err
			}
			dst = binary.BigEndian.AppendUint16(dst, o.ParticipantID)
		}
	case RoomEventCameraViewTicket:
		if e.CameraViewTTLMillis == 0 {
			return nil, fmt.Errorf("%w: camera view ticket ttl 0", ErrBadRoomEvent)
		}
		if len(e.CameraViewTicket) == 0 || len(e.CameraViewTicket) > MaxCameraTicketLen {
			return nil, fmt.Errorf("%w: camera view ticket %d bytes, want 1-%d", ErrBadRoomEvent, len(e.CameraViewTicket), MaxCameraTicketLen)
		}
		dst = binary.BigEndian.AppendUint32(dst, e.CameraViewTTLMillis)
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.CameraViewTicket)))
		dst = append(dst, e.CameraViewTicket...)
	case RoomEventTelemetryHello:
		h := e.TelemetryHello
		if len(h.Token) != TelemetrySessionTokenSize {
			return nil, fmt.Errorf("%w: telemetry token %d bytes, want %d", ErrBadRoomEvent, len(h.Token), TelemetrySessionTokenSize)
		}
		if len(h.BroadcastKey) != RoomKeySize {
			return nil, fmt.Errorf("%w: telemetry room key %d bytes, want %d", ErrBadRoomEvent, len(h.BroadcastKey), RoomKeySize)
		}
		if len(e.TelemetryURL) > MaxTelemetryEndpointURLLen || !utf8.ValidString(e.TelemetryURL) {
			return nil, fmt.Errorf("%w: telemetry url %d bytes, want 0-%d of UTF-8", ErrBadRoomEvent, len(e.TelemetryURL), MaxTelemetryEndpointURLLen)
		}
		var flags uint8
		if h.Enabled {
			flags |= flagTelemetryEnabled
		}
		dst = append(dst, flags)
		dst = binary.BigEndian.AppendUint16(dst, h.ReportIntervalMs)
		dst = append(dst, h.Token...)
		dst = append(dst, h.BroadcastKey...)
		dst = binary.BigEndian.AppendUint16(dst, uint16(len(e.TelemetryURL)))
		dst = append(dst, e.TelemetryURL...)
	case RoomEventKnockQueue:
		if len(e.Knocks) > MaxRoomKnocks {
			return nil, fmt.Errorf("%w: %d knocks, max %d", ErrBadRoomEvent, len(e.Knocks), MaxRoomKnocks)
		}
		dst = append(dst, uint8(len(e.Knocks)))
		for i, k := range e.Knocks {
			if k.KnockID == 0 || (i > 0 && k.KnockID <= e.Knocks[i-1].KnockID) {
				return nil, fmt.Errorf("%w: knock %d out of order or zero", ErrBadRoomEvent, k.KnockID)
			}
			if k.Flags&^roomKnockEntryFlagMask != 0 {
				return nil, fmt.Errorf("%w: reserved knock flag bits set (0x%02x)", ErrBadRoomEvent, k.Flags)
			}
			if k.Nickname == "" {
				return nil, fmt.Errorf("%w: knock %d has no name", ErrBadRoomEvent, k.KnockID)
			}
			dst = binary.BigEndian.AppendUint16(dst, k.KnockID)
			dst = append(dst, k.Flags)
			dst = binary.BigEndian.AppendUint16(dst, k.Waited)
			if dst, err = appendStr8(dst, k.Nickname, MaxRoomNicknameLen, ErrBadRoomEvent, "knock name"); err != nil {
				return nil, err
			}
		}
	case RoomEventKnockAnswered:
		if e.KnockID == 0 {
			return nil, fmt.Errorf("%w: knock id 0", ErrBadRoomEvent)
		}
		if e.KnockOutcome == 0 || e.KnockOutcome > roomKnockOutcomeMax {
			return nil, fmt.Errorf("%w: knock outcome %d", ErrBadRoomEvent, e.KnockOutcome)
		}
		dst = binary.BigEndian.AppendUint16(dst, e.KnockID)
		dst = append(dst, e.KnockOutcome)
		dst = binary.BigEndian.AppendUint16(dst, e.KnockBy)
	case RoomEventAskToJoin:
		if e.AskFlags&^roomAskFlagMask != 0 {
			return nil, fmt.Errorf("%w: reserved ask flag bits set (0x%02x)", ErrBadRoomEvent, e.AskFlags)
		}
		dst = append(dst, e.AskFlags)
	case RoomEventPass:
		if len(e.Pass) != RoomPassSize {
			return nil, fmt.Errorf("%w: pass %d bytes, want %d", ErrBadRoomEvent, len(e.Pass), RoomPassSize)
		}
		dst = append(dst, uint8(len(e.Pass)))
		dst = append(dst, e.Pass...)
	case RoomEventRemoved:
		// no payload
	case RoomEventShareHandoff:
		if len(e.ShareTicket) == 0 || len(e.ShareTicket) > MaxShareTicketLen {
			return nil, fmt.Errorf("%w: share ticket %d bytes, want 1-%d", ErrBadRoomEvent, len(e.ShareTicket), MaxShareTicketLen)
		}
		if len(e.ShareClaimKey) != ShareClaimKeySize {
			return nil, fmt.Errorf("%w: claim key %d bytes, want %d", ErrBadRoomEvent, len(e.ShareClaimKey), ShareClaimKeySize)
		}
		dst = append(dst, uint8(len(e.ShareTicket)))
		dst = append(dst, e.ShareTicket...)
		dst = append(dst, e.ShareClaimKey...)
	case RoomEventCompanionKey:
		if len(e.CompanionKey) != CompanionKeySize {
			return nil, fmt.Errorf("%w: companion key %d bytes, want %d", ErrBadRoomEvent, len(e.CompanionKey), CompanionKeySize)
		}
		dst = append(dst, e.CompanionKey...)
	case RoomEventShareEnded:
		if e.Reason == 0 || e.Reason > roomShareEndedMax {
			return nil, fmt.Errorf("%w: share ended reason %d", ErrBadRoomEvent, e.Reason)
		}
		dst = append(dst, e.Reason)
	case RoomEventReportAck:
		dst = binary.BigEndian.AppendUint16(dst, e.ReportID)
	case RoomEventStreamOwners:
		if len(e.StreamOwners) > MaxRoomStreamOwners {
			return nil, fmt.Errorf("%w: %d stream owners, max %d", ErrBadRoomEvent, len(e.StreamOwners), MaxRoomStreamOwners)
		}
		dst = append(dst, uint8(len(e.StreamOwners)))
		for _, o := range e.StreamOwners {
			if dst, err = appendBroadcastID(dst, o.BroadcastID, ErrBadRoomEvent); err != nil {
				return nil, err
			}
			dst = binary.BigEndian.AppendUint16(dst, o.ParticipantID)
		}
	default:
		return nil, fmt.Errorf("%w: event 0x%02x", ErrUnknownRoomKind, e.Kind)
	}
	if err != nil {
		return nil, err
	}
	if len(dst) > MaxRoomRecordSize {
		return nil, fmt.Errorf("%w: %d bytes exceeds MaxRoomRecordSize", ErrBadRoomEvent, len(dst))
	}
	return dst, nil
}

// ParseRoomEvent parses a RoomEvent message. An unknown kind (including the
// reserved chat/voice/camera ranges) returns ErrUnknownRoomKind with the Seq and
// Kind filled in, so a reader can skip it without losing its place in the
// sequence.
func ParseRoomEvent(msg []byte) (RoomEvent, error) {
	if err := checkPrefix(msg, TypeRoomEvent, 7, "room event"); err != nil {
		return RoomEvent{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var e RoomEvent
	e.Seq = r.u32(ErrBadRoomEvent)
	e.Kind = r.u8(ErrBadRoomEvent)
	switch e.Kind {
	case RoomEventParticipantJoined, RoomEventParticipantUpdated:
		e.Participant = r.participant(ErrBadRoomEvent)
	case RoomEventParticipantLeft:
		e.Participant.ID = r.u16(ErrBadRoomEvent)
	case RoomEventAttachmentAdded, RoomEventAttachmentUpdated:
		e.Attachment = r.attachment(ErrBadRoomEvent)
	case RoomEventAttachmentRemoved:
		e.Attachment.BroadcastID = r.broadcastID(ErrBadRoomEvent)
		e.Reason = r.u8(ErrBadRoomEvent)
	case RoomEventRoomEnding:
		e.Reason = r.u8(ErrBadRoomEvent)
	case RoomEventCommandRejected:
		e.Command = r.u8(ErrBadRoomEvent)
		e.Reason = r.u8(ErrBadRoomEvent)
		e.Message = r.str8(ErrBadRoomEvent, "message", MaxRoomRejectMessageLen)
	case RoomEventVoiceTicket:
		url := r.bytes16(ErrBadRoomEvent, "voice url", MaxVoiceURLLen)
		if r.err == nil && len(url) == 0 {
			r.fail(ErrBadRoomEvent, "empty voice url")
		}
		if r.err == nil && !utf8.Valid(url) {
			r.fail(ErrBadRoomEvent, "voice url is not valid UTF-8")
		}
		e.VoiceURL = string(url)
		e.VoiceTicket = r.bytes16(ErrBadRoomEvent, "voice ticket", MaxVoiceTicketLen)
		if r.err == nil && len(e.VoiceTicket) == 0 {
			r.fail(ErrBadRoomEvent, "empty voice ticket")
		}
	case RoomEventVoiceRosterUpdated:
		e.VoiceFlags = r.u8(ErrBadRoomEvent)
		if r.err == nil && e.VoiceFlags&^roomVoiceRosterFlagMask != 0 {
			r.fail(ErrBadRoomEvent, "reserved voice roster flag bits set (0x%02x)", e.VoiceFlags)
		}
		n := int(r.u16(ErrBadRoomEvent))
		if r.err == nil && n > MaxVoiceRosterEntries {
			r.fail(ErrBadRoomEvent, "%d voice roster entries, max %d", n, MaxVoiceRosterEntries)
		}
		for i := 0; i < n && r.err == nil; i++ {
			var v VoiceRosterEntry
			v.Session = r.u32(ErrBadRoomEvent)
			v.Kind = r.u8(ErrBadRoomEvent)
			if r.err == nil && v.Kind > roomVoiceKindMax {
				r.fail(ErrBadRoomEvent, "voice roster kind %d", v.Kind)
			}
			v.ParticipantID = r.u16(ErrBadRoomEvent)
			v.Flags = r.u8(ErrBadRoomEvent)
			if r.err == nil && v.Flags&^roomVoiceUserFlagMask != 0 {
				r.fail(ErrBadRoomEvent, "reserved voice user flag bits set (0x%02x)", v.Flags)
			}
			v.Name = r.str8(ErrBadRoomEvent, "voice name", MaxVoiceNameLen)
			e.VoiceRoster = append(e.VoiceRoster, v)
		}
	case RoomEventVoicePrivacy:
		e.VoicePrivacyFlags = r.u8(ErrBadRoomEvent)
		if r.err == nil && e.VoicePrivacyFlags&^roomVoicePrivacyFlagMask != 0 {
			r.fail(ErrBadRoomEvent, "reserved voice privacy flag bits set (0x%02x)", e.VoicePrivacyFlags)
		}
	case RoomEventVoiceListening:
		n := int(r.u16(ErrBadRoomEvent))
		if r.err == nil && n > MaxVoiceRosterEntries {
			r.fail(ErrBadRoomEvent, "%d listening participants, max %d", n, MaxVoiceRosterEntries)
		}
		for i := 0; i < n && r.err == nil; i++ {
			id := r.u16(ErrBadRoomEvent)
			if r.err == nil && (id == 0 || (i > 0 && id <= e.VoiceListening[i-1])) {
				r.fail(ErrBadRoomEvent, "listening participant %d out of order or zero", id)
			}
			e.VoiceListening = append(e.VoiceListening, id)
		}
	case RoomEventCameraTicket:
		e.CameraNonce = r.bytes8(ErrBadRoomEvent, "camera nonce", CameraNonceSize)
		if r.err == nil && len(e.CameraNonce) != CameraNonceSize {
			r.fail(ErrBadRoomEvent, "camera nonce %d bytes, want %d", len(e.CameraNonce), CameraNonceSize)
		}
		e.CameraTicket = r.bytes16(ErrBadRoomEvent, "camera ticket", MaxCameraTicketLen)
		if r.err == nil && len(e.CameraTicket) == 0 {
			r.fail(ErrBadRoomEvent, "empty camera ticket")
		}
	case RoomEventCameraRosterUpdated:
		n := int(r.u8(ErrBadRoomEvent))
		for i := 0; i < n && r.err == nil; i++ {
			var c RoomCamera
			c.ParticipantID = r.u16(ErrBadRoomEvent)
			c.BroadcastID = r.broadcastID(ErrBadRoomEvent)
			flags := r.u8(ErrBadRoomEvent)
			if r.err == nil && flags&^roomCameraFlagMask != 0 {
				r.fail(ErrBadRoomEvent, "reserved camera flag bits set (0x%02x)", flags)
			}
			c.Live = flags&RoomCameraFlagLive != 0
			e.Cameras = append(e.Cameras, c)
		}
		m := int(r.u8(ErrBadRoomEvent))
		for i := 0; i < m && r.err == nil; i++ {
			var o RoomStreamOwner
			o.BroadcastID = r.broadcastID(ErrBadRoomEvent)
			o.ParticipantID = r.u16(ErrBadRoomEvent)
			e.StreamOwners = append(e.StreamOwners, o)
		}
	case RoomEventCameraViewTicket:
		e.CameraViewTTLMillis = r.u32(ErrBadRoomEvent)
		if r.err == nil && e.CameraViewTTLMillis == 0 {
			r.fail(ErrBadRoomEvent, "camera view ticket ttl 0")
		}
		e.CameraViewTicket = r.bytes16(ErrBadRoomEvent, "camera view ticket", MaxCameraTicketLen)
		if r.err == nil && len(e.CameraViewTicket) == 0 {
			r.fail(ErrBadRoomEvent, "empty camera view ticket")
		}
	case RoomEventTelemetryHello:
		flags := r.u8(ErrBadRoomEvent)
		if r.err == nil && flags&^flagTelemetryEnabled != 0 {
			r.fail(ErrBadRoomEvent, "reserved telemetry flag bits set (0x%02x)", flags)
		}
		e.TelemetryHello.Enabled = flags&flagTelemetryEnabled != 0
		e.TelemetryHello.ReportIntervalMs = r.u16(ErrBadRoomEvent)
		e.TelemetryHello.Token = r.fixed(ErrBadRoomEvent, "telemetry token", TelemetrySessionTokenSize)
		e.TelemetryHello.BroadcastKey = r.fixed(ErrBadRoomEvent, "telemetry room key", RoomKeySize)
		url := r.bytes16(ErrBadRoomEvent, "telemetry url", MaxTelemetryEndpointURLLen)
		if r.err == nil && !utf8.Valid(url) {
			r.fail(ErrBadRoomEvent, "telemetry url is not valid UTF-8")
		}
		e.TelemetryURL = string(url)
	case RoomEventKnockQueue:
		n := int(r.u8(ErrBadRoomEvent))
		if r.err == nil && n > MaxRoomKnocks {
			r.fail(ErrBadRoomEvent, "%d knocks, max %d", n, MaxRoomKnocks)
		}
		for i := 0; i < n && r.err == nil; i++ {
			var k RoomKnockEntry
			k.KnockID = r.u16(ErrBadRoomEvent)
			if r.err == nil && (k.KnockID == 0 || (i > 0 && k.KnockID <= e.Knocks[i-1].KnockID)) {
				r.fail(ErrBadRoomEvent, "knock %d out of order or zero", k.KnockID)
			}
			k.Flags = r.u8(ErrBadRoomEvent)
			if r.err == nil && k.Flags&^roomKnockEntryFlagMask != 0 {
				r.fail(ErrBadRoomEvent, "reserved knock flag bits set (0x%02x)", k.Flags)
			}
			k.Waited = r.u16(ErrBadRoomEvent)
			k.Nickname = r.str8(ErrBadRoomEvent, "knock name", MaxRoomNicknameLen)
			if r.err == nil && k.Nickname == "" {
				r.fail(ErrBadRoomEvent, "knock %d has no name", k.KnockID)
			}
			e.Knocks = append(e.Knocks, k)
		}
	case RoomEventKnockAnswered:
		e.KnockID = r.u16(ErrBadRoomEvent)
		if r.err == nil && e.KnockID == 0 {
			r.fail(ErrBadRoomEvent, "knock id 0")
		}
		e.KnockOutcome = r.u8(ErrBadRoomEvent)
		if r.err == nil && (e.KnockOutcome == 0 || e.KnockOutcome > roomKnockOutcomeMax) {
			r.fail(ErrBadRoomEvent, "knock outcome %d", e.KnockOutcome)
		}
		e.KnockBy = r.u16(ErrBadRoomEvent)
	case RoomEventAskToJoin:
		e.AskFlags = r.u8(ErrBadRoomEvent)
		if r.err == nil && e.AskFlags&^roomAskFlagMask != 0 {
			r.fail(ErrBadRoomEvent, "reserved ask flag bits set (0x%02x)", e.AskFlags)
		}
	case RoomEventPass:
		e.Pass = r.bytes8(ErrBadRoomEvent, "pass", RoomPassSize)
		if r.err == nil && len(e.Pass) != RoomPassSize {
			r.fail(ErrBadRoomEvent, "pass %d bytes, want %d", len(e.Pass), RoomPassSize)
		}
	case RoomEventRemoved:
		// no payload
	case RoomEventShareHandoff:
		e.ShareTicket = r.bytes8(ErrBadRoomEvent, "share ticket", MaxShareTicketLen)
		if r.err == nil && len(e.ShareTicket) == 0 {
			r.fail(ErrBadRoomEvent, "empty share ticket")
		}
		e.ShareClaimKey = r.fixed(ErrBadRoomEvent, "claim key", ShareClaimKeySize)
	case RoomEventCompanionKey:
		e.CompanionKey = r.fixed(ErrBadRoomEvent, "companion key", CompanionKeySize)
	case RoomEventShareEnded:
		e.Reason = r.u8(ErrBadRoomEvent)
		if r.err == nil && (e.Reason == 0 || e.Reason > roomShareEndedMax) {
			r.fail(ErrBadRoomEvent, "share ended reason %d", e.Reason)
		}
	case RoomEventReportAck:
		e.ReportID = r.u16(ErrBadRoomEvent)
	case RoomEventStreamOwners:
		n := int(r.u8(ErrBadRoomEvent))
		for i := 0; i < n && r.err == nil; i++ {
			var o RoomStreamOwner
			o.BroadcastID = r.broadcastID(ErrBadRoomEvent)
			o.ParticipantID = r.u16(ErrBadRoomEvent)
			e.StreamOwners = append(e.StreamOwners, o)
		}
	default:
		return e, fmt.Errorf("%w: event 0x%02x", ErrUnknownRoomKind, e.Kind)
	}
	if err := r.done(ErrBadRoomEvent); err != nil {
		return RoomEvent{}, err
	}
	return e, nil
}

// --- RoomCommand (0x16) -----------------------------------------------------

// AppendRoomCommand appends a RoomCommand message encoding c to dst.
func AppendRoomCommand(dst []byte, c RoomCommand) ([]byte, error) {
	dst = append(dst, Version, TypeRoomCommand, c.Kind)
	var err error
	switch c.Kind {
	case RoomCommandAttach:
		if len(c.ResumeToken) != ResumeTokenSize {
			return nil, fmt.Errorf("%w: resume token %d bytes, want %d", ErrBadRoomCommand, len(c.ResumeToken), ResumeTokenSize)
		}
		if dst, err = appendBroadcastID(dst, c.BroadcastID, ErrBadRoomCommand); err != nil {
			return nil, err
		}
		dst = append(dst, uint8(len(c.ResumeToken)))
		dst = append(dst, c.ResumeToken...)
		dst, err = appendStr8(dst, c.Label, MaxRoomLabelLen, ErrBadRoomCommand, "label")
	case RoomCommandDetach:
		dst, err = appendBroadcastID(dst, c.BroadcastID, ErrBadRoomCommand)
	case RoomCommandSetNickname:
		dst, err = appendStr8(dst, c.Nickname, MaxRoomNicknameLen, ErrBadRoomCommand, "nickname")
	case RoomCommandPresentSecret:
		if c.Secret == "" {
			return nil, fmt.Errorf("%w: empty secret", ErrBadRoomCommand)
		}
		dst, err = appendStr8(dst, c.Secret, MaxRoomSecretLen, ErrBadRoomCommand, "secret")
	case RoomCommandCameraAttach:
		if len(c.ResumeToken) != ResumeTokenSize {
			return nil, fmt.Errorf("%w: resume token %d bytes, want %d", ErrBadRoomCommand, len(c.ResumeToken), ResumeTokenSize)
		}
		if len(c.CameraNonce) != CameraNonceSize {
			return nil, fmt.Errorf("%w: camera nonce %d bytes, want %d", ErrBadRoomCommand, len(c.CameraNonce), CameraNonceSize)
		}
		if dst, err = appendBroadcastID(dst, c.BroadcastID, ErrBadRoomCommand); err != nil {
			return nil, err
		}
		dst = append(dst, uint8(len(c.ResumeToken)))
		dst = append(dst, c.ResumeToken...)
		dst = append(dst, uint8(len(c.CameraNonce)))
		dst = append(dst, c.CameraNonce...)
	case RoomCommandAdmit:
		dst = binary.BigEndian.AppendUint16(dst, c.KnockID)
	case RoomCommandDecline:
		if c.KnockID == 0 {
			return nil, fmt.Errorf("%w: decline knock id 0", ErrBadRoomCommand)
		}
		dst = binary.BigEndian.AppendUint16(dst, c.KnockID)
	case RoomCommandSetAskToJoin:
		if c.AskFlags&^RoomAskFlagOn != 0 {
			return nil, fmt.Errorf("%w: reserved ask flag bits set (0x%02x)", ErrBadRoomCommand, c.AskFlags)
		}
		dst = append(dst, c.AskFlags)
	case RoomCommandRemove:
		if c.ParticipantID == 0 {
			return nil, fmt.Errorf("%w: remove participant 0", ErrBadRoomCommand)
		}
		dst = binary.BigEndian.AppendUint16(dst, c.ParticipantID)
	case RoomCommandClaimShare:
		if len(c.ClaimKey) != ShareClaimKeySize {
			return nil, fmt.Errorf("%w: claim key %d bytes, want %d", ErrBadRoomCommand, len(c.ClaimKey), ShareClaimKeySize)
		}
		dst = append(dst, c.ClaimKey...)
	case RoomCommandReport:
		dst, err = appendRoomReport(dst, c)
	case RoomCommandEndRoom, RoomCommandResync, RoomCommandVoiceJoin,
		RoomCommandCameraStart, RoomCommandCameraStop, RoomCommandCameraWatch,
		RoomCommandShareHandoff:
		// no payload
	default:
		return nil, fmt.Errorf("%w: command 0x%02x", ErrUnknownRoomKind, c.Kind)
	}
	if err != nil {
		return nil, err
	}
	return dst, nil
}

// ParseRoomCommand parses a RoomCommand message. The returned ResumeToken
// and CameraNonce alias msg. An unknown kind returns ErrUnknownRoomKind with Kind filled
// in, so the relay can answer RoomRejectUnsupported.
func ParseRoomCommand(msg []byte) (RoomCommand, error) {
	if err := checkPrefix(msg, TypeRoomCommand, 3, "room command"); err != nil {
		return RoomCommand{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var c RoomCommand
	c.Kind = r.u8(ErrBadRoomCommand)
	switch c.Kind {
	case RoomCommandAttach:
		c.BroadcastID = r.broadcastID(ErrBadRoomCommand)
		tok := r.bytes8(ErrBadRoomCommand, "resume token", ResumeTokenSize)
		if r.err == nil && len(tok) != ResumeTokenSize {
			r.fail(ErrBadRoomCommand, "resume token %d bytes, want %d", len(tok), ResumeTokenSize)
		}
		c.ResumeToken = tok
		c.Label = r.str8(ErrBadRoomCommand, "label", MaxRoomLabelLen)
	case RoomCommandDetach:
		c.BroadcastID = r.broadcastID(ErrBadRoomCommand)
	case RoomCommandSetNickname:
		c.Nickname = r.str8(ErrBadRoomCommand, "nickname", MaxRoomNicknameLen)
	case RoomCommandPresentSecret:
		c.Secret = r.str8(ErrBadRoomCommand, "secret", MaxRoomSecretLen)
		if r.err == nil && c.Secret == "" {
			r.fail(ErrBadRoomCommand, "empty secret")
		}
	case RoomCommandCameraAttach:
		c.BroadcastID = r.broadcastID(ErrBadRoomCommand)
		tok := r.bytes8(ErrBadRoomCommand, "resume token", ResumeTokenSize)
		if r.err == nil && len(tok) != ResumeTokenSize {
			r.fail(ErrBadRoomCommand, "resume token %d bytes, want %d", len(tok), ResumeTokenSize)
		}
		c.ResumeToken = tok
		nonce := r.bytes8(ErrBadRoomCommand, "camera nonce", CameraNonceSize)
		if r.err == nil && len(nonce) != CameraNonceSize {
			r.fail(ErrBadRoomCommand, "camera nonce %d bytes, want %d", len(nonce), CameraNonceSize)
		}
		c.CameraNonce = nonce
	case RoomCommandAdmit:
		c.KnockID = r.u16(ErrBadRoomCommand)
	case RoomCommandDecline:
		c.KnockID = r.u16(ErrBadRoomCommand)
		if r.err == nil && c.KnockID == 0 {
			r.fail(ErrBadRoomCommand, "decline knock id 0")
		}
	case RoomCommandSetAskToJoin:
		c.AskFlags = r.u8(ErrBadRoomCommand)
		if r.err == nil && c.AskFlags&^RoomAskFlagOn != 0 {
			r.fail(ErrBadRoomCommand, "reserved ask flag bits set (0x%02x)", c.AskFlags)
		}
	case RoomCommandRemove:
		c.ParticipantID = r.u16(ErrBadRoomCommand)
		if r.err == nil && c.ParticipantID == 0 {
			r.fail(ErrBadRoomCommand, "remove participant 0")
		}
	case RoomCommandClaimShare:
		c.ClaimKey = r.fixed(ErrBadRoomCommand, "claim key", ShareClaimKeySize)
	case RoomCommandReport:
		r.roomReport(&c)
	case RoomCommandEndRoom, RoomCommandResync, RoomCommandVoiceJoin,
		RoomCommandCameraStart, RoomCommandCameraStop, RoomCommandCameraWatch,
		RoomCommandShareHandoff:
	default:
		return c, fmt.Errorf("%w: command 0x%02x", ErrUnknownRoomKind, c.Kind)
	}
	if err := r.done(ErrBadRoomCommand); err != nil {
		return RoomCommand{}, err
	}
	return c, nil
}
