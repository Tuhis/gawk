// Package wire implements the frozen datagram wire format shared by the
// relay server, the broadcasters, and the viewers.
//
// This package is deliberately public (R14 Decision 1, docs/19): another
// top-level module (gawk-telemetry) imports it, because a second hand-written
// implementation of the format is exactly what the golden vectors below exist
// to prevent. Go's internal/ rule forbids that import from another module, so
// wire sits outside internal/.
// It may still import internal/broadcastid — the rule restricts importers by
// path prefix, and gawk-server/wire qualifies.
//
// This file is the allocation map and source of truth. Two hand-written
// mirrors restate its golden vectors byte-identically and must be updated
// with every wire change: the TS frontend (gawk-app/src/transport/wire.ts)
// and the Rust crate every native app builds on
// (gawk-rust-core/crates/wire, R34 — docs/38 D4, moved there in R95,
// docs/99 D1). rust-core.yml triggers on gawk-server/wire/** too, so the
// mirror's gates run in the same PR as a change here.
//
// Every datagram starts with a common 2-byte prefix: byte 0 is the protocol
// version (Version) and byte 1 is the message type (TypeVideoChunk or
// TypeDecoderConfig). All multi-byte integers are big-endian, which maps
// directly onto a TypeScript DataView in the frontend mirror of this package.
//
// Message layouts:
//
//	0x01 VideoChunk (VideoChunkHeaderSize = 20 bytes of header, then payload):
//	  byte 2       uint8   flags        bit0 = keyframe, bits 1-7 reserved (0)
//	  byte 3       uint8   reserved (0)
//	  bytes 4-7    uint32  frameID
//	  bytes 8-9    uint16  chunkIndex   0-based
//	  bytes 10-11  uint16  chunkCount   total chunks in the frame (>= 1)
//	  bytes 12-19  uint64  timestampUs
//	  bytes 20+    payload, at most MaxChunkPayload bytes
//
//	0x02 DecoderConfig:
//	  byte 2       uint8   reserved (0)
//	  byte 3       uint8   codecLen
//	  bytes 4..    codecLen bytes of ASCII codec string
//	  rest         extradata (may be empty)
//
// Parse functions never copy: returned payload/extradata slices alias the
// input datagram. Callers that retain parsed data past the lifetime of the
// datagram buffer must copy it themselves.
package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
)

// Version is the only wire protocol version currently defined. It occupies
// byte 0 of every datagram.
const Version = 0x01

// Message types, occupying byte 1 of every datagram (or, for TypeStreamFrame,
// byte 1 of a unidirectional-stream payload).
const (
	// TypeVideoChunk identifies a VideoChunk datagram.
	TypeVideoChunk = 0x01
	// TypeDecoderConfig identifies a DecoderConfig datagram.
	TypeDecoderConfig = 0x02
	// TypeBroadcastAnnounce identifies a BroadcastAnnounce message.
	TypeBroadcastAnnounce = 0x03
	// TypeStreamFrame identifies a StreamFrame message. Unlike the others it
	// never travels as a datagram — it is the payload of a reliable
	// unidirectional stream carrying exactly one keyframe (R8, docs/12).
	TypeStreamFrame = 0x04
	// TypeTimeSync identifies a TimeSync datagram (R5 Q2, docs/15): a
	// client↔relay clock-sync ping/pong. The client sends it with
	// serverTimeUs = 0; the relay echoes clientTimeUs and fills serverTimeUs
	// from its monotonic clock, giving the client an NTP-style offset + RTT
	// sample against the relay clock.
	TypeTimeSync = 0x05
	// TypeClockMapping identifies a ClockMapping datagram (R5 Q2, docs/15):
	// broadcaster→viewers, relayed and cached by the hub like the keyframe
	// prime. It maps frame timestamps onto the relay clock
	// (relayClockUs = timestampUs + offsetUs) so a viewer holding its own
	// TimeSync offset can compute absolute capture→render latency.
	TypeClockMapping = 0x06

	// TypeAudioFrame identifies an AudioFrame datagram (R15, docs/20
	// Decision 2): broadcaster→viewers, one complete Opus packet per
	// datagram — audio has no keyframes, no chunking, and no reassembly.
	// seq is audio's own uint32 sequence space (independent of video
	// frameIDs, same serial arithmetic); timestampUs is on the broadcaster's
	// performance.now() µs clock, the same clock video capture stamps, so
	// A/V skew is a subtraction.
	TypeAudioFrame = 0x07
	// TypeAudioConfig identifies an AudioConfig datagram (R15, docs/20):
	// broadcaster→viewers, relayed and cached by the hub like ClockMapping
	// (join-primed, invalidated on a new publisher session and on edge
	// upstream loss). Audio has no keyframe to anchor config re-emits to, so
	// the broadcaster re-sends it at 1 Hz; both paths are idempotent on the
	// viewer.
	TypeAudioConfig = 0x08

	// TypeResumeToken identifies a ResumeToken message (R17 W2, docs/22
	// Decision 7): server→publisher on its own unidirectional stream right
	// after the session upgrade (the browser WebTransport API exposes no
	// response headers, so delivery must be in-band). The token is what a
	// publisher presents (as the `resume` query param) to claim /publish/{id}
	// — reclaim of a graced hub AND claim of an ID unknown to the receiving
	// pod, which then creates the hub. Stateless HMAC: any pod can mint and
	// verify. Never sent by clients as a wire message.
	TypeResumeToken = 0x09

	// TypeReliableCarrier identifies a reliable carrier stream (R19, docs/24
	// Decision 3): the stream-kind discriminator byte of a relay→subscriber
	// unidirectional stream that conveys delta datagrams reliably to an
	// opted-in resilient subscriber. Never a datagram. The stream opens with
	// the two-byte prologue Version‖TypeReliableCarrier (a keyframe stream's
	// first two bytes are Version‖TypeStreamFrame, so a bare length prefix
	// would be ambiguous), followed by records of
	// uint16 length (BE) ‖ verbatim datagram bytes — each record a complete,
	// already-golden-vectored datagram the relay would otherwise have sent
	// via SendDatagram. The relay stays a byte forwarder: it never
	// reassembles frames for this path.
	TypeReliableCarrier = 0x0A

	// TypeViewerCount identifies a ViewerCount datagram (R18, docs/23
	// Decision 2): only ever produced by a relay, reused in both directions
	// and disambiguated by which read loop receives it, exactly like
	// TimeSync's ping/pong. Downstream (relay→viewers and relay→publisher)
	// count is the broadcast's global viewer total G; upstream (edge→origin
	// over the internal subscribe session) count is that edge's local
	// external-subscriber count. Clients parse it and never send it — a
	// ViewerCount arriving where a client is the sender is dropped.
	TypeViewerCount = 0x0B

	// TypeDeliveryAck identifies a DeliveryAck datagram (R21, docs/26
	// Decision 7a): relay→viewer, sent once at join, telling the subscriber
	// what it was ACTUALLY served. Delivery is negotiated by query param, and
	// R21's replayed GOPs are byte-identical on the wire to live ones — so
	// without this a viewer cannot tell an honoured request from a downgraded
	// one, or from a relay too old to know the parameter. That gap is the one
	// the 2026-07-22 investigation was lost in (BUGS.md); the R19 truthful
	// "reliable requested / datagrams served" row exists for the same reason
	// and extends naturally from this. Clients parse it and never send it.
	TypeDeliveryAck = 0x0C

	// TypeTelemetryHello identifies a TelemetryHello message (R28, docs/33
	// D2): relay→client, sent once per session on its own reliable
	// unidirectional stream right after the upgrade — the ResumeToken (0x09)
	// precedent, chosen over DeliveryAck's datagram because a lost hello is a
	// session that silently never reports, and DeliveryAck's own re-announce
	// loop exists precisely because one-shot join-time datagrams get lost.
	//
	// It carries the three things a client cannot otherwise know: its
	// telemetry session token (the ingest credential AND the join key that
	// makes the relay's view of a viewer and the viewer's view of itself one
	// dataset), the OBFUSCATED broadcast key (so a client never reports a
	// joinable raw ID — R9 D3), and whether the fleet collects telemetry at
	// all and at what cadence. Never sent on /internal/subscribe: an edge is
	// plumbing, not a client. Clients parse it and never send it — a
	// TelemetryHello arriving where a client is the sender is dropped,
	// matching TypeViewerCount's rule.
	TypeTelemetryHello = 0x0D

	// TypeParityChunk identifies a ParityChunk datagram (R29, docs/34):
	// broadcaster→relay→viewers, carrying one RAID-6 P/Q parity symbol over
	// a delta frame's data chunks so a live-edge viewer can repair chunk
	// loss without the latency of R19's reliable carriers.
	//
	// Deltas only. Keyframes already ride reliable uni streams (R8), so they
	// are not exposed to datagram loss and carry no parity.
	//
	// The relay computes nothing: it forwards a per-subscriber PREFIX of the
	// symbols the producer emitted (parityIndex < subscriber's k), which is
	// what keeps it a byte forwarder and what makes the origin/edge cascade
	// work unchanged (docs/34 §5).
	TypeParityChunk = 0x0E

	// TypeRelayCapabilities identifies a RelayCapabilities message (R29,
	// docs/34 §4.4): relay→client, sent once per session at session start on
	// both routes, telling a producer which optional features this fleet
	// supports and at what level.
	//
	// It exists as its own message rather than as extra fields on
	// BroadcastAnnounce because the parsers are strict (appending bytes to an
	// existing message breaks old readers) and because the browser
	// WebTransport API exposes no HTTP response headers, so a capability
	// cannot ride the connect response. A producer that never sees it emits
	// no parity, which is what makes a new broadcaster against an old relay
	// byte-identical to pre-R29. Clients parse it and never send it.
	TypeRelayCapabilities = 0x0F

	// TypeStripeState identifies a StripeState datagram (R30, docs/35 §5.3):
	// client→relay, the ONE message a striping viewer sends on its primary
	// subscribe session to suppress (or restore) delta datagrams there while
	// stripe legs carry them. Level state re-sent at 1 Hz while striped; the
	// relay expires a stale suppression (StripeStateTTL) so a lost message
	// converges to duplicates, never holes. Accepted only on an external
	// datagram-delivery subscribe session that is not itself a leg —
	// anywhere else it is silently discarded like any unknown datagram.
	TypeStripeState = 0x10

	// TypeRelayIdentity identifies a RelayIdentity message (R37, docs/40
	// §4.4): relay→client on a server-opened unidirectional stream at
	// /echo session start, carrying the relay's release version and an
	// operator-set display name so a server picker can label a probed
	// relay. Since R40 (docs/71 D13, §9.3) it also carries a notices byte,
	// and a relay with -screening-notice on sends it on PUBLISH sessions
	// too, so every broadcaster learns it is screened from the one session
	// it always opens. With the knob off, publish sessions stay
	// byte-identical; subscribe and /internal/subscribe never receive it.
	// The browser WebTransport API exposes no response headers (the
	// ResumeToken/TelemetryHello precedent), so identity is in-band.
	//
	// Deliberate deviation from house parser strictness (docs/40 §4.4,
	// stated there so it survives review): TRAILING BYTES ARE TOLERATED —
	// this message is the managed-mode extension point, and appended
	// fields are its extension mechanism. The flags byte stays strict
	// (reserved-must-be-zero): flags gate interpretation of what a parser
	// already reads, so an unknown flag genuinely is unparseable, unlike
	// appended fields. Clients parse it and never send it — a
	// RelayIdentity arriving where a client is the sender is dropped (the
	// ViewerCount rule).
	TypeRelayIdentity = 0x11

	// TypeTelemetryEndpoint identifies a TelemetryEndpoint message (R37,
	// docs/40 §4.10 D14): relay→client on its own unidirectional stream on
	// publish/subscribe sessions, advertising the fleet's telemetry ingest
	// URL. It composes with the frozen 0x0D TelemetryHello (whose strict
	// exact-length parser cannot be extended without breaking every
	// existing reader — the RelayCapabilities append-trap); sent only when
	// the relay both collects telemetry and has an advertised URL
	// configured, and never on /internal/subscribe (an edge is plumbing,
	// not a client). A relay-advertised URL always wins over the client's
	// configured telemetry URL (docs/40 D15). Same trailing-bytes
	// tolerance and strict flags byte as RelayIdentity, same
	// never-sent-by-clients rule.
	TypeTelemetryEndpoint = 0x12

	// 0x13–0x1D are allocated beside their messages: room.go (0x13–0x16),
	// closing.go (0x17), localrelay.go (0x18–0x19) and voice.go (0x1A–0x1D).
	// roompeek.go holds 0x20, roomknock.go 0x21 and report.go 0x22–0x23 the
	// same way.

	// TypeVideoUndeliverable identifies a VideoUndeliverable datagram
	// (docs/24 finding 19): relay→viewer, "I hold video for you and cannot get it
	// onto your session". Sent while the relay's keyframe hand-offs to this
	// subscriber keep moving zero bytes (hub: UndeliverableVideoAfter), at most
	// once per UndeliverableNoticeInterval, and only on datagrams — the one
	// path a stream-path wedge leaves working (QUIC datagrams are not flow
	// controlled). A static screen produces no keyframes, so it never produces
	// this message, which is what lets a viewer act on it where its own
	// heuristics cannot (a broadcast with no audio). Never sent on
	// /internal/subscribe or to a stripe/PoP leg. A viewer that predates it
	// counts it as a bad datagram and drops it; clients parse it and never
	// send it.
	TypeVideoUndeliverable = 0x1E

	// TypeKeyframeCarrier identifies a keyframe carrier (R84, docs/88 D2): a
	// publisher→relay unidirectional stream carrying one GOP, keyframe first.
	// Its prologue is Version‖TypeKeyframeCarrier, followed by one StreamFrame
	// message exactly as a keyframe stream carries it (header, embedded
	// DecoderConfig, payload; its keyframe flag set), then R73 carrier records
	// (uint16 length ‖ VideoChunk or ParityChunk datagram) to the FIN. QUIC
	// delivers a stream in order, so the keyframe lands before its GOP's
	// deltas without a stream priority the browser cannot set. The relay hands
	// the StreamFrame on as soon as its declared length is read and ingests the
	// rest as a carrier. A publisher opens one only after seeing
	// CapKeyframeCarriers; a relay without it rejects the stream as bad input.
	// Never a datagram, never sent by a relay.
	TypeKeyframeCarrier = 0x1F
)

// DeliveryMode names what a subscriber is actually being served, as carried
// by DeliveryAck. Values are wire-visible: append, never renumber.
type DeliveryMode uint8

const (
	// DeliveryDatagrams is the default live-edge path: unreliable datagrams.
	// Also what a viewer is told when it asked for more and was refused.
	DeliveryDatagrams DeliveryMode = 0
	// DeliveryReliable is R19 carrier delivery without a DVR ring.
	DeliveryReliable DeliveryMode = 1
	// DeliveryDVR is R21: carrier delivery served from the broadcast's ring
	// at this subscriber's own cursor.
	DeliveryDVR DeliveryMode = 2
)

// DeliveryAckSize is the exact size of a DeliveryAck datagram: version, type,
// mode, then the accepted buffer in ms (big-endian uint16).
const DeliveryAckSize = 5

// CloseCodeBroadcastEnded is the WebTransport application close code sent
// to subscribers when their broadcast is garbage-collected.
//
// On an R89 room camera's viewer session (docs/93 §5.2) it means only that
// the viewer's own access was revoked: its participant left the room or
// was removed, or its address was banned. Terminal: nothing the viewer
// holds opens the camera again. The camera's own end, however it comes
// (stopped, expired, the room ended or moved, cameras turned off), is
// CloseCodeBroadcasterStopped there instead. A camera's publisher gets 4000
// whenever the relay ends it: a camera never reconnects.
const CloseCodeBroadcastEnded = 4000

// CloseCodeSubscriberUnresponsive is sent when the relay evicts a subscriber
// whose keyframe stream opens fail persistently (R10, docs/14 — typically a
// session whose client stopped reading uni streams and exhausted its stream
// credit). Unlike CloseCodeBroadcastEnded it is NOT terminal for a live
// client: the viewer's reconnect policy retries, and a fresh session
// restores the stream credit.
const CloseCodeSubscriberUnresponsive = 4001

// CloseCodeServerDraining is sent to every open session when the relay
// drains on SIGTERM (R17 W1, docs/22 Decision 2): the pod is shutting down
// for a planned rollout while still Ready, so its conntrack entries still
// point at it and the close frame actually reaches the peer. Non-terminal
// and explicitly fast: clients reconnect immediately (0 ms first retry) —
// a ready replacement pod is behind the same Service by construction.
const CloseCodeServerDraining = 4002

// CloseCodeOriginMoved is sent on INTERNAL edge sessions only (R17 W5,
// docs/22 Decision 11): the origin lost its Lease (force-take — the
// broadcaster re-homed) and is demoting itself. The Go edge client
// re-resolves the lease on any close; 4003 exists for log clarity, never
// for browsers.
const CloseCodeOriginMoved = 4003

// CloseCodePublisherSuperseded is sent to a publisher session when a newer
// session claims its broadcast ID with a verified resume token (docs/06
// revision 2026-07-18). The relay cannot tell a silently-dead publisher from
// a live one inside the QUIC idle window, so a token-bearing claim that
// completes its upgrade deposes the incumbent — newest publisher wins, the
// same-pod counterpart of R17 W3's force-take of the origin Lease. In
// practice this lands on the broadcaster's own zombie session; a live client
// receiving it has been replaced and must NOT auto-resume back (terminal for
// resume, like CloseCodeBroadcastEnded is for viewers).
const CloseCodePublisherSuperseded = 4004

// CloseCodeStripeLegOrphaned is sent to an R30 stripe-leg session the relay
// reaps because its owner is gone (docs/35 §14): the primary session sharing
// its ?owner= token ended (eviction, clean close, or abrupt death), or the
// leg's liveness lease expired with no inbound datagram. NOT terminal — the
// leg-death fallback applies (the viewer unstripes and re-engages through a
// fresh session set), exactly as for any other leg death. Never sent to a
// primary or any non-leg session.
const CloseCodeStripeLegOrphaned = 4005

// CloseCodeTerminatedByOperator (4006) is sent when the operator (or, later,
// the R40 auto-tier) terminates a broadcast: to the publisher session being
// killed, to every viewer of that broadcast, and to internal edge sessions
// so downstream pods tear down too. TERMINAL in every role: a viewer must
// not reconnect, a publisher must not auto-resume — the ID is banned for at
// least the kill cooldown, so a resume attempt would only burn the 451
// rejection budget. Allocated 2026-08-20 (R39, docs/42).
const CloseCodeTerminatedByOperator = 4006

// 4007 is CloseCodeRoomEnded (room.go). 4008–4011 are left unallocated for
// R43 (docs/45 D3); docs/76's numbering depends on that gap.

// CloseCodePopUplinkFull (4012) is sent by a home pod to an outside viewer
// waiting on a broadcast that lives on an R74 PoP relay whose uplink budget
// is spent (docs/76 item 28): the PoP refused the viewer's `want`. Sent
// in-band first as a SessionClosing (it is in the relay's noticed set, or
// Chrome would never read it). NOT terminal: the viewer says the stream is
// at a LAN party with limited internet and retries every 20 s. Allocated
// 2026-10-22 (R74).
const CloseCodePopUplinkFull = 4012

// CloseCodePopNoDemand (4013) is sent by a home pod to a PoP's uplink leg
// (/pop/publish/{id}) when the linger after the last outside viewer expires
// (docs/76 §6.5). Not terminal: the PoP keeps the broadcast local and waits
// for the next `want`. Its only reader is the Go PoP, which reads the code
// directly, so it gets no in-band notice and no browser mirror acts on it.
// Allocated 2026-10-22 (R74).
const CloseCodePopNoDemand = 4013

// CloseCodeBroadcasterStopped (4014) means the broadcaster stopped on
// purpose (R78, docs/79 D1). It is used in both directions. A publisher
// closes its own session with it when its user presses Stop or End. The
// relay then ends the broadcast at once instead of holding it through the
// grace, and closes every subscriber with 4014. Only a publish session's
// 4014 means anything; the relay ignores it from any other session (D4).
// Viewers are told in-band first (SessionClosing). It is NOT terminal for a
// viewer: the viewer shows "Broadcast ended" and keeps dialling the same
// code every few seconds, so a broadcast that restarts on that code resumes
// by itself (D7). The relay never sends it to a publisher. Allocated
// 2026-10-24 (R78).
//
// An R89 room camera's viewers get it whenever the camera is gone (docs/93
// §5.2), including a dial with a good view ticket that finds the camera
// already ended: never 4000, which on a camera viewer session means a
// revoked access.
const CloseCodeBroadcasterStopped = 4014

// 4015 and 4016 are R79's voice codes (voice.go).

// CloseCodePublishMinted (4017) closes a mint-only publish session
// (`CONNECT /publish?mint=1`, R33, docs/83 D3): the relay minted a broadcast
// ID, announced it and its resume token as on any mint, and created no
// broadcast, so there is nothing to publish. The session's purpose is done,
// so the code is terminal: a client never redials or resumes on it. The ID
// and token are the result; the first reclaim with them
// (`/publish/{id}?resume=`) creates the broadcast. The relay notices it
// in-band first (SessionClosing), because Chrome rarely surfaces a close
// capsule's code. Only the relay sends it, and only on a mint-only session.
// Allocated 2026-11-02 (R33).
const CloseCodePublishMinted = 4017

// CloseCodeBroadcastFull (4018) refuses a viewer because the broadcast is at
// its subscriber limit (-max-subscribers). CloseCodeRelayFull (4019) refuses
// a viewer because the relay is at its own limit: -max-total-subscribers, or
// on an R74 PoP relay the downlink to home that the broadcast would ride.
//
// Both are sent on an upgraded /subscribe session that the relay then closes
// at once, because a refused CONNECT's HTTP status never reaches a browser:
// a pre-upgrade 429 read exactly like "no such broadcast", and the viewer
// said "Streamer offline" about a live stream (BUGS.md, fixed 2026-11-06).
// Noticed in-band first (SessionClosing). Never sent to a stripe leg, which
// keeps its pre-upgrade 429, nor on any other route. "No such broadcast"
// stays a pre-upgrade 404, and the connection rate limit stays a
// pre-upgrade 429, so it still bounds what a refused upgrade costs.
//
// NOT terminal: a slot frees when a viewer leaves, so the viewer says the
// stream (or the server) is full and tries again every 20 s, the R74 4012
// pattern, outside its reconnect budget. They are not R43's planned 4008
// AtCapacity (docs/45), which is left to the publish path.
// Allocated 2026-11-06.
const (
	CloseCodeBroadcastFull = 4018
	CloseCodeRelayFull     = 4019
)

// CloseCodeStripeLegDrained (4020) ends an R87 DVR stripe leg whose drain is
// complete (docs/91 D11): the viewer superseded the leg (a width change or
// an unstripe) and sent it an unstriped StripeState, and the leg has
// delivered every GOP it owed up to its drain point. Nothing went wrong, so
// it is not 4005 (an orphan reap), and a viewer expects it on a leg it is
// draining. NOT terminal, and leg-only: never sent to a primary or any
// non-leg session, and never noticed in-band (a leg reads no notices).
// Allocated 2026-11-20 (R87).
const CloseCodeStripeLegDrained = 4020

// 4021 (CloseCodeRoomRemoved) and 4022 (CloseCodeRoomShareEnded) are R97's
// room codes (room.go): a removed participant's room session, and a desktop
// companion whose share ended. Both terminal, room control sessions only.

// Size constants for the wire format.
const (
	// MaxDatagramSize is the largest datagram we ever produce. It is chosen
	// conservatively below typical QUIC datagram MTU limits.
	MaxDatagramSize = 1200
	// VideoChunkHeaderSize is the fixed size of a VideoChunk header,
	// including the common 2-byte version/type prefix.
	VideoChunkHeaderSize = 20
	// MaxChunkPayload is the largest payload a single VideoChunk may carry.
	MaxChunkPayload = MaxDatagramSize - VideoChunkHeaderSize
	// MaxChunkCount is the maximum number of chunks permitted in a keyframe
	// to prevent memory inflation attacks.
	MaxChunkCount = 3000
	// StreamFrameHeaderSize is the fixed size of a StreamFrame header (R8).
	StreamFrameHeaderSize = 24
	// MaxKeyframeBytes is the absolute ceiling on a single StreamFrame message
	// (header + config + payload). It is the stream analogue of MaxChunkCount:
	// a reader must never allocate a keyframe buffer larger than this from an
	// untrusted length field. The hub's configurable cap defaults to it.
	MaxKeyframeBytes = 8 << 20 // 8 MiB
	// TimeSyncSize is the exact size of a TimeSync datagram (R5 Q2).
	TimeSyncSize = 18
	// ClockMappingSize is the exact size of a ClockMapping datagram (R5 Q2).
	ClockMappingSize = 10
	// ViewerCountSize is the exact size of a ViewerCount datagram (R18).
	ViewerCountSize = 6
	// CarrierPrologueSize is the size of the reliable-carrier stream prologue
	// (Version + TypeReliableCarrier), written once when the stream opens; the
	// keyframe carrier's (Version + TypeKeyframeCarrier) is the same size.
	CarrierPrologueSize = 2
	// CarrierRecordHeaderSize is the size of the uint16 length prefix in front
	// of every carrier record.
	CarrierRecordHeaderSize = 2
	// AudioFrameHeaderSize is the fixed size of an AudioFrame header (R15),
	// including the common 2-byte version/type prefix.
	AudioFrameHeaderSize = 16
	// TelemetryHelloSize is the exact size of a TelemetryHello message (R28).
	TelemetryHelloSize = 35
	// TelemetryBroadcastKeySize is the byte length of the obfuscated broadcast
	// key a TelemetryHello carries — the raw digest behind Registry.ObfuscateID,
	// which the client hex-encodes for the ingest envelope.
	TelemetryBroadcastKeySize = 6
	// MaxRelayIdentityVersionLen / MaxRelayIdentityNameLen bound the two
	// variable fields of a RelayIdentity (R37): a release version is a short
	// ASCII string, and the display name cap is enforced AFTER UTF-8
	// validation with rune-boundary truncation on the producing side
	// (docs/40 §4.4 F6).
	MaxRelayIdentityVersionLen = 32
	MaxRelayIdentityNameLen    = 64
	// MaxTelemetryEndpointURLLen bounds a TelemetryEndpoint's advertised
	// ingest URL (R37, docs/40 §4.10) — generous for any real ingress path,
	// small enough that a hostile relay cannot stuff kilobytes into it.
	MaxTelemetryEndpointURLLen = 512
	// MaxAudioPayload is the largest payload a single AudioFrame may carry —
	// one Opus packet. 20 ms at 128 kbps is ~320 bytes; anything up to
	// ~470 kbps fits, so a conforming encoder never comes near this.
	MaxAudioPayload = MaxDatagramSize - AudioFrameHeaderSize
)

// flagKeyframe is bit 0 of the VideoChunk flags byte.
const flagKeyframe = 0x01

// Sentinel errors returned (possibly wrapped) by the parse and append
// functions. Check with errors.Is.
var (
	// ErrShortDatagram indicates the datagram is too small to contain the
	// expected header.
	ErrShortDatagram = errors.New("wire: datagram too short")
	// ErrBadVersion indicates byte 0 is not Version.
	ErrBadVersion = errors.New("wire: unsupported version")
	// ErrBadType indicates byte 1 is not the expected message type.
	ErrBadType = errors.New("wire: unexpected message type")
	// ErrBadChunkCount indicates chunkCount == 0 or chunkIndex >= chunkCount.
	ErrBadChunkCount = errors.New("wire: invalid chunk index/count")
	// ErrPayloadTooLarge indicates a VideoChunk payload exceeds MaxChunkPayload.
	ErrPayloadTooLarge = errors.New("wire: payload exceeds MaxChunkPayload")
	// ErrBadCodec indicates a DecoderConfig codec string that is empty,
	// longer than 255 bytes, or (on parse) overruns the datagram.
	ErrBadCodec = errors.New("wire: invalid codec string")
	// ErrDatagramTooLarge indicates an encoded datagram would exceed
	// MaxDatagramSize.
	ErrDatagramTooLarge = errors.New("wire: datagram exceeds MaxDatagramSize")
	// ErrBadBroadcastID indicates a BroadcastAnnounce message with an invalid ID.
	ErrBadBroadcastID = errors.New("wire: invalid broadcast ID")
	// ErrKeyframeTooLarge indicates a StreamFrame whose declared or actual
	// size exceeds MaxKeyframeBytes.
	ErrKeyframeTooLarge = errors.New("wire: keyframe exceeds MaxKeyframeBytes")
	// ErrBadLength indicates a fixed-size message (TimeSync, ClockMapping)
	// whose length is not exactly the expected size.
	ErrBadLength = errors.New("wire: unexpected message length")
	// ErrBadResumeToken indicates a ResumeToken message with an invalid
	// (empty, oversized, or length-mismatched) token.
	ErrBadResumeToken = errors.New("wire: invalid resume token")
	// ErrBadCarrierRecord indicates a carrier record whose declared length is
	// zero or exceeds MaxDatagramSize (R19) — records carry verbatim
	// datagrams, so any other length is a framing corruption.
	ErrBadCarrierRecord = errors.New("wire: invalid carrier record")
	// ErrBadAudioPayload indicates an AudioFrame payload that is empty or
	// exceeds MaxAudioPayload (R15) — a datagram carries exactly one Opus
	// packet, and there is no such thing as a zero-byte one (DTX is off).
	ErrBadAudioPayload = errors.New("wire: invalid audio payload")
	// ErrBadAudioConfig indicates an AudioConfig with a zero sample rate or
	// zero channels (R15).
	ErrBadAudioConfig = errors.New("wire: invalid audio config")
	// ErrBadTelemetryHello indicates a TelemetryHello whose token or broadcast
	// key is the wrong length, or which sets a reserved flag bit (R28).
	ErrBadTelemetryHello = errors.New("wire: invalid telemetry hello")
	// ErrBadRelayIdentity indicates a RelayIdentity with a set reserved flag
	// bit, an out-of-range version/name length, a non-printable version, or
	// a name that is not valid UTF-8 (R37).
	ErrBadRelayIdentity = errors.New("wire: invalid relay identity")
	// ErrBadTelemetryEndpoint indicates a TelemetryEndpoint with a set
	// reserved flag bit, an out-of-range URL length, or a URL that is not an
	// absolute https URL (R37).
	ErrBadTelemetryEndpoint = errors.New("wire: invalid telemetry endpoint")
)

// VideoChunkHeader is the parsed header of a VideoChunk datagram.
type VideoChunkHeader struct {
	// Keyframe is true if this chunk belongs to a keyframe.
	Keyframe bool
	// FrameID identifies the encoded frame this chunk belongs to. It is
	// monotonic per publisher session, starting at 0.
	FrameID uint32
	// ChunkIndex is the 0-based index of this chunk within the frame.
	ChunkIndex uint16
	// ChunkCount is the total number of chunks in the frame. Always >= 1
	// and > ChunkIndex.
	ChunkCount uint16
	// TimestampUs is the frame timestamp in microseconds
	// (EncodedVideoChunk.timestamp).
	TimestampUs uint64
}

// DecoderConfig is the parsed contents of a DecoderConfig datagram.
type DecoderConfig struct {
	// Codec is the WebCodecs codec string, e.g. "avc1.42E02A". Always 1-255
	// bytes on the wire.
	Codec string
	// Extradata is codec-specific configuration (e.g. AVCC bytes for H.264).
	// May be empty (VP8/VP9). When produced by ParseDecoderConfig it aliases
	// the input datagram.
	Extradata []byte
}

// PeekType reports the version and message type bytes of a datagram without
// validating them; parsers perform validation. It returns an error only if
// the datagram is shorter than the 2-byte common prefix.
func PeekType(dgram []byte) (version, msgType uint8, err error) {
	if len(dgram) < 2 {
		return 0, 0, fmt.Errorf("%w: %d bytes, need at least 2", ErrShortDatagram, len(dgram))
	}
	return dgram[0], dgram[1], nil
}

// AppendVideoChunk appends a VideoChunk datagram encoding h and payload to
// dst and returns the extended slice. It returns an error if payload exceeds
// MaxChunkPayload, h.ChunkCount is 0, or h.ChunkIndex >= h.ChunkCount.
// Reserved header bits are written as 0.
func AppendVideoChunk(dst []byte, h VideoChunkHeader, payload []byte) ([]byte, error) {
	if len(payload) > MaxChunkPayload {
		return nil, fmt.Errorf("%w: %d bytes, max %d", ErrPayloadTooLarge, len(payload), MaxChunkPayload)
	}
	if h.ChunkCount == 0 || h.ChunkIndex >= h.ChunkCount {
		return nil, fmt.Errorf("%w: index %d, count %d", ErrBadChunkCount, h.ChunkIndex, h.ChunkCount)
	}
	var flags uint8
	if h.Keyframe {
		flags |= flagKeyframe
	}
	dst = append(dst, Version, TypeVideoChunk, flags, 0)
	dst = binary.BigEndian.AppendUint32(dst, h.FrameID)
	dst = binary.BigEndian.AppendUint16(dst, h.ChunkIndex)
	dst = binary.BigEndian.AppendUint16(dst, h.ChunkCount)
	dst = binary.BigEndian.AppendUint64(dst, h.TimestampUs)
	dst = append(dst, payload...)
	return dst, nil
}

// ParseVideoChunk parses a VideoChunk datagram. The returned payload aliases
// dgram (no copy); it may be empty. It returns an error if the datagram is
// shorter than VideoChunkHeaderSize, has the wrong version or type, has
// chunkCount == 0, or has chunkIndex >= chunkCount.
func ParseVideoChunk(dgram []byte) (h VideoChunkHeader, payload []byte, err error) {
	if len(dgram) < VideoChunkHeaderSize {
		return VideoChunkHeader{}, nil, fmt.Errorf("%w: %d bytes, need at least %d for video chunk",
			ErrShortDatagram, len(dgram), VideoChunkHeaderSize)
	}
	if dgram[0] != Version {
		return VideoChunkHeader{}, nil, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeVideoChunk {
		return VideoChunkHeader{}, nil, fmt.Errorf("%w: got 0x%02x, want video chunk 0x%02x",
			ErrBadType, dgram[1], TypeVideoChunk)
	}
	h = VideoChunkHeader{
		Keyframe:    dgram[2]&flagKeyframe != 0,
		FrameID:     binary.BigEndian.Uint32(dgram[4:8]),
		ChunkIndex:  binary.BigEndian.Uint16(dgram[8:10]),
		ChunkCount:  binary.BigEndian.Uint16(dgram[10:12]),
		TimestampUs: binary.BigEndian.Uint64(dgram[12:20]),
	}
	if h.ChunkCount == 0 || h.ChunkIndex >= h.ChunkCount || h.ChunkCount > MaxChunkCount {
		return VideoChunkHeader{}, nil, fmt.Errorf("%w: index %d, count %d (max %d)", ErrBadChunkCount, h.ChunkIndex, h.ChunkCount, MaxChunkCount)
	}
	return h, dgram[VideoChunkHeaderSize:], nil
}

// AppendDecoderConfig appends a DecoderConfig datagram encoding c to dst and
// returns the extended slice. It returns an error if the codec string is
// empty or longer than 255 bytes, or if the encoded datagram would exceed
// MaxDatagramSize.
func AppendDecoderConfig(dst []byte, c DecoderConfig) ([]byte, error) {
	if len(c.Codec) == 0 {
		return nil, fmt.Errorf("%w: empty", ErrBadCodec)
	}
	if len(c.Codec) > 255 {
		return nil, fmt.Errorf("%w: %d bytes, max 255", ErrBadCodec, len(c.Codec))
	}
	total := 4 + len(c.Codec) + len(c.Extradata)
	if total > MaxDatagramSize {
		return nil, fmt.Errorf("%w: %d bytes, max %d", ErrDatagramTooLarge, total, MaxDatagramSize)
	}
	dst = append(dst, Version, TypeDecoderConfig, 0, uint8(len(c.Codec)))
	dst = append(dst, c.Codec...)
	dst = append(dst, c.Extradata...)
	return dst, nil
}

// ParseDecoderConfig parses a DecoderConfig datagram. The returned Extradata
// aliases dgram (no copy), consistent with ParseVideoChunk. It returns an
// error if the datagram is shorter than 4 bytes, has the wrong version or
// type, or if codecLen overruns the datagram or is zero.
func ParseDecoderConfig(dgram []byte) (DecoderConfig, error) {
	if len(dgram) < 4 {
		return DecoderConfig{}, fmt.Errorf("%w: %d bytes, need at least 4 for decoder config",
			ErrShortDatagram, len(dgram))
	}
	if dgram[0] != Version {
		return DecoderConfig{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeDecoderConfig {
		return DecoderConfig{}, fmt.Errorf("%w: got 0x%02x, want decoder config 0x%02x",
			ErrBadType, dgram[1], TypeDecoderConfig)
	}
	codecLen := int(dgram[3])
	if codecLen == 0 {
		return DecoderConfig{}, fmt.Errorf("%w: empty", ErrBadCodec)
	}
	if 4+codecLen > len(dgram) {
		return DecoderConfig{}, fmt.Errorf("%w: codecLen %d overruns %d-byte datagram",
			ErrBadCodec, codecLen, len(dgram))
	}
	return DecoderConfig{
		Codec:     string(dgram[4 : 4+codecLen]),
		Extradata: dgram[4+codecLen:],
	}, nil
}

// AppendBroadcastAnnounce appends a BroadcastAnnounce message encoding ID to dst
// and returns the extended slice.
func AppendBroadcastAnnounce(dst []byte, id string) ([]byte, error) {
	if len(id) == 0 || len(id) > 255 {
		return nil, fmt.Errorf("%w: invalid length %d", ErrBadBroadcastID, len(id))
	}
	dst = append(dst, Version, TypeBroadcastAnnounce, uint8(len(id)))
	dst = append(dst, id...)
	return dst, nil
}

// ParseBroadcastAnnounce parses a BroadcastAnnounce message.
// It returns an error if the message is shorter than 3 bytes, has the wrong version
// or type, or if the ID length is invalid or characters are outside the alphabet.
func ParseBroadcastAnnounce(dgram []byte) (string, error) {
	if len(dgram) < 3 {
		return "", fmt.Errorf("%w: %d bytes, need at least 3 for broadcast announce",
			ErrShortDatagram, len(dgram))
	}
	if dgram[0] != Version {
		return "", fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeBroadcastAnnounce {
		return "", fmt.Errorf("%w: got 0x%02x, want broadcast announce 0x%02x",
			ErrBadType, dgram[1], TypeBroadcastAnnounce)
	}
	idLen := int(dgram[2])
	if 3+idLen != len(dgram) {
		return "", fmt.Errorf("%w: expected %d bytes for ID length %d, got %d",
			ErrBadBroadcastID, 3+idLen, idLen, len(dgram))
	}
	id := string(dgram[3:])
	for i := 0; i < len(id); i++ {
		if strings.IndexByte(broadcastid.Alphabet, id[i]) == -1 {
			return "", fmt.Errorf("%w: invalid character %q at index %d", ErrBadBroadcastID, id[i], i)
		}
	}
	return id, nil
}

// AppendTimeSync appends a TimeSync datagram to dst and returns the extended
// slice (R5 Q2). clientTimeUs is the requester's clock at send (echoed back by
// the relay); serverTimeUs is the relay's monotonic clock in replies and 0 in
// requests.
func AppendTimeSync(dst []byte, clientTimeUs, serverTimeUs uint64) []byte {
	dst = append(dst, Version, TypeTimeSync)
	dst = binary.BigEndian.AppendUint64(dst, clientTimeUs)
	dst = binary.BigEndian.AppendUint64(dst, serverTimeUs)
	return dst
}

// ParseTimeSync parses a TimeSync datagram. Strict: the datagram must be
// exactly TimeSyncSize bytes with the right version and type.
func ParseTimeSync(dgram []byte) (clientTimeUs, serverTimeUs uint64, err error) {
	if len(dgram) != TimeSyncSize {
		return 0, 0, fmt.Errorf("%w: %d bytes, want exactly %d for time sync",
			ErrBadLength, len(dgram), TimeSyncSize)
	}
	if dgram[0] != Version {
		return 0, 0, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeTimeSync {
		return 0, 0, fmt.Errorf("%w: got 0x%02x, want time sync 0x%02x",
			ErrBadType, dgram[1], TypeTimeSync)
	}
	return binary.BigEndian.Uint64(dgram[2:10]), binary.BigEndian.Uint64(dgram[10:18]), nil
}

// AppendClockMapping appends a ClockMapping datagram to dst and returns the
// extended slice (R5 Q2). offsetUs is signed:
// relayClockUs = frame timestampUs + offsetUs (two's complement wraparound
// intended on both sides).
func AppendClockMapping(dst []byte, offsetUs int64) []byte {
	dst = append(dst, Version, TypeClockMapping)
	dst = binary.BigEndian.AppendUint64(dst, uint64(offsetUs))
	return dst
}

// ParseClockMapping parses a ClockMapping datagram. Strict: the datagram must
// be exactly ClockMappingSize bytes with the right version and type.
func ParseClockMapping(dgram []byte) (offsetUs int64, err error) {
	if len(dgram) != ClockMappingSize {
		return 0, fmt.Errorf("%w: %d bytes, want exactly %d for clock mapping",
			ErrBadLength, len(dgram), ClockMappingSize)
	}
	if dgram[0] != Version {
		return 0, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeClockMapping {
		return 0, fmt.Errorf("%w: got 0x%02x, want clock mapping 0x%02x",
			ErrBadType, dgram[1], TypeClockMapping)
	}
	return int64(binary.BigEndian.Uint64(dgram[2:10])), nil
}

// AppendViewerCount appends a ViewerCount datagram (R18, docs/23) to dst and
// returns the extended slice. count is uint32 by convention with the
// codebase's frameID/counter integers — deliberate overkill for the audience
// sizes involved, zero doubt about overflow.
func AppendViewerCount(dst []byte, count uint32) []byte {
	dst = append(dst, Version, TypeViewerCount)
	dst = binary.BigEndian.AppendUint32(dst, count)
	return dst
}

// ParseViewerCount parses a ViewerCount datagram. Strict: the datagram must
// be exactly ViewerCountSize bytes with the right version and type.
func ParseViewerCount(dgram []byte) (count uint32, err error) {
	if len(dgram) != ViewerCountSize {
		return 0, fmt.Errorf("%w: %d bytes, want exactly %d for viewer count",
			ErrBadLength, len(dgram), ViewerCountSize)
	}
	if dgram[0] != Version {
		return 0, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeViewerCount {
		return 0, fmt.Errorf("%w: got 0x%02x, want viewer count 0x%02x",
			ErrBadType, dgram[1], TypeViewerCount)
	}
	return binary.BigEndian.Uint32(dgram[2:6]), nil
}

// AppendDeliveryAck appends a DeliveryAck datagram (R21) to dst. bufferMs is
// the buffer the relay accepted after clamping — 0 whenever mode is not
// DeliveryDVR, since no other mode has one.
func AppendDeliveryAck(dst []byte, mode DeliveryMode, bufferMs uint16) []byte {
	dst = append(dst, Version, TypeDeliveryAck, byte(mode))
	dst = binary.BigEndian.AppendUint16(dst, bufferMs)
	return dst
}

// ParseDeliveryAck parses a DeliveryAck datagram. Strict, like every other
// parser here: exact length, right version and type, and a mode this build
// knows. An unknown mode is an error rather than a silent fallback — a viewer
// that cannot name what it was served is the gap this message closes.
func ParseDeliveryAck(dgram []byte) (mode DeliveryMode, bufferMs uint16, err error) {
	if len(dgram) != DeliveryAckSize {
		return 0, 0, fmt.Errorf("%w: %d bytes, want exactly %d for delivery ack",
			ErrBadLength, len(dgram), DeliveryAckSize)
	}
	if dgram[0] != Version {
		return 0, 0, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeDeliveryAck {
		return 0, 0, fmt.Errorf("%w: got 0x%02x, want delivery ack 0x%02x",
			ErrBadType, dgram[1], TypeDeliveryAck)
	}
	mode = DeliveryMode(dgram[2])
	switch mode {
	case DeliveryDatagrams, DeliveryReliable, DeliveryDVR:
	default:
		return 0, 0, fmt.Errorf("%w: unknown delivery mode %d", ErrBadType, dgram[2])
	}
	return mode, binary.BigEndian.Uint16(dgram[3:5]), nil
}

// VideoUndeliverableSize is the exact size of a VideoUndeliverable datagram:
// version, type, then the uint32 keyframe ID and the uint32 stall age.
const VideoUndeliverableSize = 10

// VideoUndeliverable is the parsed contents of a VideoUndeliverable datagram
// (docs/24 finding 19). Layout, big-endian, exactly VideoUndeliverableSize bytes:
//
//	byte 0      Version
//	byte 1      TypeVideoUndeliverable
//	bytes 2-5   uint32 KeyframeID
//	bytes 6-9   uint32 StalledMs
type VideoUndeliverable struct {
	// KeyframeID is the frameID of the newest keyframe the relay handed to
	// this subscriber and could not deliver. A viewer that already holds a
	// keyframe at or after it (serial order), received within StalledMs, is
	// reading a stale notice — one queued behind an outage that has since
	// cleared — and ignores it.
	KeyframeID uint32
	// StalledMs is how long the relay has been unable to deliver, measured
	// from the oldest undelivered hand-off of the episode, which a new
	// publisher session does not reset. Not just diagnostics: it is how a
	// viewer dates the stall (docs/24 D7). A held keyframe older than it is
	// from before the stall — after a broadcaster restart, from a run whose
	// frameIDs do not compare with KeyframeID — and two notices dating the
	// same start belong to one episode. Saturates.
	StalledMs uint32
}

// AppendVideoUndeliverable appends a VideoUndeliverable datagram to dst and
// returns the extended slice.
func AppendVideoUndeliverable(dst []byte, m VideoUndeliverable) []byte {
	dst = append(dst, Version, TypeVideoUndeliverable)
	dst = binary.BigEndian.AppendUint32(dst, m.KeyframeID)
	dst = binary.BigEndian.AppendUint32(dst, m.StalledMs)
	return dst
}

// ParseVideoUndeliverable parses a VideoUndeliverable datagram. Strict, like
// every fixed-size message here: exact length, right version and type. There
// is no flags byte to extend; a richer notice is a new type.
func ParseVideoUndeliverable(dgram []byte) (VideoUndeliverable, error) {
	if len(dgram) != VideoUndeliverableSize {
		return VideoUndeliverable{}, fmt.Errorf("%w: %d bytes, want exactly %d for video undeliverable",
			ErrBadLength, len(dgram), VideoUndeliverableSize)
	}
	if dgram[0] != Version {
		return VideoUndeliverable{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeVideoUndeliverable {
		return VideoUndeliverable{}, fmt.Errorf("%w: got 0x%02x, want video undeliverable 0x%02x",
			ErrBadType, dgram[1], TypeVideoUndeliverable)
	}
	return VideoUndeliverable{
		KeyframeID: binary.BigEndian.Uint32(dgram[2:6]),
		StalledMs:  binary.BigEndian.Uint32(dgram[6:10]),
	}, nil
}

// TelemetryHello is the parsed contents of a TelemetryHello message (R28,
// docs/33 §4.1). Layout, big-endian, exactly TelemetryHelloSize bytes:
//
//	byte 0      Version
//	byte 1      TypeTelemetryHello
//	byte 2      flags — bit 0 Enabled; bits 1-7 reserved, must be 0
//	bytes 3-4   uint16 ReportIntervalMs
//	bytes 5-28  session token (TelemetrySessionTokenSize)
//	bytes 29-34 obfuscated broadcast key (TelemetryBroadcastKeySize)
type TelemetryHello struct {
	// Enabled reports whether this fleet collects telemetry at all. False
	// means the client collects nothing and ignores the remaining fields —
	// which is also, deliberately, exactly what a client does when a relay
	// predating R28 sends no hello at all.
	Enabled bool
	// ReportIntervalMs is the sampling cadence the relay asks clients to use.
	// The relay is the authority so a fleet can turn the volume down without
	// shipping a new frontend.
	ReportIntervalMs uint16
	// Token is the stateless-verifiable session credential. Never logged,
	// never stored: the service verifies it and keeps only the sessionId
	// derived from its nonce.
	Token []byte
	// BroadcastKey is the raw obfuscated-ID digest (Registry.ObfuscateID's
	// pre-hex bytes). Aliases the input message when produced by Parse.
	BroadcastKey []byte
}

// flagTelemetryEnabled is bit 0 of the TelemetryHello flags byte.
const flagTelemetryEnabled = 0x01

// AppendTelemetryHello appends a TelemetryHello message encoding h to dst and
// returns the extended slice. It returns ErrBadTelemetryHello if the token or
// broadcast key is not exactly its fixed size — both are fixed-width fields,
// so a wrong length is a bug on the minting side, never a truncation to paper
// over.
func AppendTelemetryHello(dst []byte, h TelemetryHello) ([]byte, error) {
	if len(h.Token) != TelemetrySessionTokenSize {
		return nil, fmt.Errorf("%w: token %d bytes, want %d", ErrBadTelemetryHello, len(h.Token), TelemetrySessionTokenSize)
	}
	if len(h.BroadcastKey) != TelemetryBroadcastKeySize {
		return nil, fmt.Errorf("%w: broadcast key %d bytes, want %d", ErrBadTelemetryHello, len(h.BroadcastKey), TelemetryBroadcastKeySize)
	}
	var flags uint8
	if h.Enabled {
		flags |= flagTelemetryEnabled
	}
	dst = append(dst, Version, TypeTelemetryHello, flags)
	dst = binary.BigEndian.AppendUint16(dst, h.ReportIntervalMs)
	dst = append(dst, h.Token...)
	dst = append(dst, h.BroadcastKey...)
	return dst, nil
}

// ParseTelemetryHello parses a TelemetryHello message. The returned Token and
// BroadcastKey alias msg (no copy), consistent with every other parser here.
// Strict: exact length, right version and type, and reserved flag bits clear —
// a set reserved bit means a future field this build would misread, so it is
// an error rather than a mask-and-hope.
func ParseTelemetryHello(msg []byte) (TelemetryHello, error) {
	if len(msg) != TelemetryHelloSize {
		return TelemetryHello{}, fmt.Errorf("%w: %d bytes, want exactly %d for telemetry hello",
			ErrBadLength, len(msg), TelemetryHelloSize)
	}
	if msg[0] != Version {
		return TelemetryHello{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, msg[0])
	}
	if msg[1] != TypeTelemetryHello {
		return TelemetryHello{}, fmt.Errorf("%w: got 0x%02x, want telemetry hello 0x%02x",
			ErrBadType, msg[1], TypeTelemetryHello)
	}
	if msg[2]&^flagTelemetryEnabled != 0 {
		return TelemetryHello{}, fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadTelemetryHello, msg[2])
	}
	return TelemetryHello{
		Enabled:          msg[2]&flagTelemetryEnabled != 0,
		ReportIntervalMs: binary.BigEndian.Uint16(msg[3:5]),
		Token:            msg[5 : 5+TelemetrySessionTokenSize],
		BroadcastKey:     msg[5+TelemetrySessionTokenSize:],
	}, nil
}

// AudioFrameHeader is the parsed header of an AudioFrame datagram (R15).
type AudioFrameHeader struct {
	// Seq is audio's own uint32 sequence space, monotonic per publisher
	// session and independent of video frameIDs. Consumers compare with the
	// same serial arithmetic as frameIDs (wrap-aware).
	Seq uint32
	// TimestampUs is the packet timestamp in microseconds on the
	// broadcaster's performance.now() clock — the same clock video capture
	// stamps, which is what makes A/V skew a subtraction.
	TimestampUs uint64
}

// AudioConfig is the parsed contents of an AudioConfig datagram (R15).
type AudioConfig struct {
	// Codec is the WebCodecs codec string, e.g. "opus". Always 1-255 bytes
	// on the wire.
	Codec string
	// SampleRate is the capture sample rate in Hz (48000 for opus).
	SampleRate uint32
	// Channels is the channel count (2 for the stereo default).
	Channels uint8
	// Description is codec-specific configuration. Empty for opus. When
	// produced by ParseAudioConfig it aliases the input datagram.
	Description []byte
}

// AppendAudioFrame appends an AudioFrame datagram (R15) to dst and returns
// the extended slice. Layout: version, type 0x07, flags (0), reserved (0),
// uint32 seq, uint64 timestampUs, then the payload — exactly one Opus packet.
// It returns ErrBadAudioPayload if the payload is empty or exceeds
// MaxAudioPayload.
func AppendAudioFrame(dst []byte, h AudioFrameHeader, payload []byte) ([]byte, error) {
	if len(payload) == 0 || len(payload) > MaxAudioPayload {
		return nil, fmt.Errorf("%w: %d bytes, want 1-%d", ErrBadAudioPayload, len(payload), MaxAudioPayload)
	}
	dst = append(dst, Version, TypeAudioFrame, 0, 0)
	dst = binary.BigEndian.AppendUint32(dst, h.Seq)
	dst = binary.BigEndian.AppendUint64(dst, h.TimestampUs)
	dst = append(dst, payload...)
	return dst, nil
}

// ParseAudioFrame parses an AudioFrame datagram. The returned payload aliases
// dgram (no copy). Strict: it returns an error if the datagram is shorter
// than AudioFrameHeaderSize, has the wrong version or type, or carries an
// empty payload (there is no zero-byte Opus packet).
func ParseAudioFrame(dgram []byte) (h AudioFrameHeader, payload []byte, err error) {
	if len(dgram) < AudioFrameHeaderSize {
		return AudioFrameHeader{}, nil, fmt.Errorf("%w: %d bytes, need at least %d for audio frame",
			ErrShortDatagram, len(dgram), AudioFrameHeaderSize)
	}
	if dgram[0] != Version {
		return AudioFrameHeader{}, nil, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeAudioFrame {
		return AudioFrameHeader{}, nil, fmt.Errorf("%w: got 0x%02x, want audio frame 0x%02x",
			ErrBadType, dgram[1], TypeAudioFrame)
	}
	if len(dgram) == AudioFrameHeaderSize {
		return AudioFrameHeader{}, nil, fmt.Errorf("%w: empty", ErrBadAudioPayload)
	}
	h = AudioFrameHeader{
		Seq:         binary.BigEndian.Uint32(dgram[4:8]),
		TimestampUs: binary.BigEndian.Uint64(dgram[8:16]),
	}
	return h, dgram[AudioFrameHeaderSize:], nil
}

// AppendAudioConfig appends an AudioConfig datagram (R15) to dst and returns
// the extended slice. Layout: version, type 0x08, reserved (0), uint8
// codecLen, codec bytes, uint32 sampleRate, uint8 channels, then the
// description (may be empty). It returns ErrBadCodec for an empty or oversize
// codec string, ErrBadAudioConfig for a zero sample rate or zero channels,
// and ErrDatagramTooLarge if the encoded datagram would exceed
// MaxDatagramSize.
func AppendAudioConfig(dst []byte, c AudioConfig) ([]byte, error) {
	if len(c.Codec) == 0 {
		return nil, fmt.Errorf("%w: empty", ErrBadCodec)
	}
	if len(c.Codec) > 255 {
		return nil, fmt.Errorf("%w: %d bytes, max 255", ErrBadCodec, len(c.Codec))
	}
	if c.SampleRate == 0 || c.Channels == 0 {
		return nil, fmt.Errorf("%w: sampleRate %d, channels %d", ErrBadAudioConfig, c.SampleRate, c.Channels)
	}
	total := 4 + len(c.Codec) + 5 + len(c.Description)
	if total > MaxDatagramSize {
		return nil, fmt.Errorf("%w: %d bytes, max %d", ErrDatagramTooLarge, total, MaxDatagramSize)
	}
	dst = append(dst, Version, TypeAudioConfig, 0, uint8(len(c.Codec)))
	dst = append(dst, c.Codec...)
	dst = binary.BigEndian.AppendUint32(dst, c.SampleRate)
	dst = append(dst, c.Channels)
	dst = append(dst, c.Description...)
	return dst, nil
}

// ParseAudioConfig parses an AudioConfig datagram. The returned Description
// aliases dgram (no copy). Strict: it returns an error if the datagram is
// shorter than its declared layout, has the wrong version or type, has an
// empty codec string, or declares a zero sample rate or zero channels.
func ParseAudioConfig(dgram []byte) (AudioConfig, error) {
	if len(dgram) < 4 {
		return AudioConfig{}, fmt.Errorf("%w: %d bytes, need at least 4 for audio config",
			ErrShortDatagram, len(dgram))
	}
	if dgram[0] != Version {
		return AudioConfig{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, dgram[0])
	}
	if dgram[1] != TypeAudioConfig {
		return AudioConfig{}, fmt.Errorf("%w: got 0x%02x, want audio config 0x%02x",
			ErrBadType, dgram[1], TypeAudioConfig)
	}
	codecLen := int(dgram[3])
	if codecLen == 0 {
		return AudioConfig{}, fmt.Errorf("%w: empty", ErrBadCodec)
	}
	if 4+codecLen+5 > len(dgram) {
		return AudioConfig{}, fmt.Errorf("%w: codecLen %d overruns %d-byte datagram",
			ErrBadCodec, codecLen, len(dgram))
	}
	c := AudioConfig{
		Codec:       string(dgram[4 : 4+codecLen]),
		SampleRate:  binary.BigEndian.Uint32(dgram[4+codecLen : 4+codecLen+4]),
		Channels:    dgram[4+codecLen+4],
		Description: dgram[4+codecLen+5:],
	}
	if c.SampleRate == 0 || c.Channels == 0 {
		return AudioConfig{}, fmt.Errorf("%w: sampleRate %d, channels %d", ErrBadAudioConfig, c.SampleRate, c.Channels)
	}
	return c, nil
}

// AppendResumeToken appends a ResumeToken message (R17 W2) to dst and returns
// the extended slice. Layout: version, type 0x09, uint8 tokenLen, then the
// token bytes. The token is opaque on the wire (the server mints truncated
// HMACs, but the format doesn't care).
func AppendResumeToken(dst []byte, token []byte) ([]byte, error) {
	if len(token) == 0 || len(token) > 255 {
		return nil, fmt.Errorf("%w: %d bytes, want 1-255", ErrBadResumeToken, len(token))
	}
	dst = append(dst, Version, TypeResumeToken, uint8(len(token)))
	dst = append(dst, token...)
	return dst, nil
}

// ParseResumeToken parses a ResumeToken message. Strict: the declared token
// length must account for the entire message. The returned slice aliases msg.
func ParseResumeToken(msg []byte) ([]byte, error) {
	if len(msg) < 3 {
		return nil, fmt.Errorf("%w: %d bytes, need at least 3 for resume token", ErrShortDatagram, len(msg))
	}
	if msg[0] != Version {
		return nil, fmt.Errorf("%w: 0x%02x", ErrBadVersion, msg[0])
	}
	if msg[1] != TypeResumeToken {
		return nil, fmt.Errorf("%w: got 0x%02x, want resume token 0x%02x", ErrBadType, msg[1], TypeResumeToken)
	}
	tokenLen := int(msg[2])
	if tokenLen == 0 || 3+tokenLen != len(msg) {
		return nil, fmt.Errorf("%w: declared %d bytes in %d-byte message", ErrBadResumeToken, tokenLen, len(msg))
	}
	return msg[3:], nil
}

// AppendCarrierPrologue appends the two-byte reliable-carrier stream prologue
// (R19): Version, then TypeReliableCarrier. Written exactly once per carrier
// stream, before the first record.
func AppendCarrierPrologue(dst []byte) []byte {
	return append(dst, Version, TypeReliableCarrier)
}

// ParseCarrierPrologue validates the two-byte carrier prologue at the start of
// buf. Like ParseStreamFrameHeader it does not require buf to hold anything
// beyond the prologue — records follow on the stream.
func ParseCarrierPrologue(buf []byte) error {
	if len(buf) < CarrierPrologueSize {
		return fmt.Errorf("%w: %d bytes, need at least %d for carrier prologue",
			ErrShortDatagram, len(buf), CarrierPrologueSize)
	}
	if buf[0] != Version {
		return fmt.Errorf("%w: 0x%02x", ErrBadVersion, buf[0])
	}
	if buf[1] != TypeReliableCarrier {
		return fmt.Errorf("%w: got 0x%02x, want reliable carrier 0x%02x",
			ErrBadType, buf[1], TypeReliableCarrier)
	}
	return nil
}

// AppendKeyframeCarrierPrologue appends the two-byte keyframe carrier stream
// prologue (R84, docs/88 D2): Version, then TypeKeyframeCarrier. The GOP's
// keyframe StreamFrame follows it, then its records.
func AppendKeyframeCarrierPrologue(dst []byte) []byte {
	return append(dst, Version, TypeKeyframeCarrier)
}

// ParseKeyframeCarrierPrologue validates the two-byte keyframe carrier
// prologue at the start of buf. It does not require anything beyond the
// prologue: the StreamFrame and records follow on the stream.
func ParseKeyframeCarrierPrologue(buf []byte) error {
	if len(buf) < CarrierPrologueSize {
		return fmt.Errorf("%w: %d bytes, need at least %d for keyframe carrier prologue",
			ErrShortDatagram, len(buf), CarrierPrologueSize)
	}
	if buf[0] != Version {
		return fmt.Errorf("%w: 0x%02x", ErrBadVersion, buf[0])
	}
	if buf[1] != TypeKeyframeCarrier {
		return fmt.Errorf("%w: got 0x%02x, want keyframe carrier 0x%02x",
			ErrBadType, buf[1], TypeKeyframeCarrier)
	}
	return nil
}

// AppendCarrierRecord appends one carrier record (uint16 big-endian length,
// then the datagram verbatim) to dst and returns the extended slice. It
// returns ErrBadCarrierRecord for an empty datagram or one exceeding
// MaxDatagramSize — the record framing carries exactly what SendDatagram
// would have.
func AppendCarrierRecord(dst []byte, dgram []byte) ([]byte, error) {
	if len(dgram) == 0 || len(dgram) > MaxDatagramSize {
		return nil, fmt.Errorf("%w: %d bytes, want 1-%d", ErrBadCarrierRecord, len(dgram), MaxDatagramSize)
	}
	dst = binary.BigEndian.AppendUint16(dst, uint16(len(dgram)))
	dst = append(dst, dgram...)
	return dst, nil
}

// ParseCarrierRecord parses one carrier record at the start of buf, returning
// the record's datagram bytes (aliasing buf) and the remainder after it. An
// incomplete record returns ErrShortDatagram (the caller reads more from the
// stream); a zero or oversize declared length returns ErrBadCarrierRecord
// (framing corruption — the caller must abandon the stream).
func ParseCarrierRecord(buf []byte) (record, rest []byte, err error) {
	if len(buf) < CarrierRecordHeaderSize {
		return nil, nil, fmt.Errorf("%w: %d bytes, need at least %d for carrier record header",
			ErrShortDatagram, len(buf), CarrierRecordHeaderSize)
	}
	n := int(binary.BigEndian.Uint16(buf))
	if n == 0 || n > MaxDatagramSize {
		return nil, nil, fmt.Errorf("%w: declared %d bytes, want 1-%d", ErrBadCarrierRecord, n, MaxDatagramSize)
	}
	if len(buf) < CarrierRecordHeaderSize+n {
		return nil, nil, fmt.Errorf("%w: %d bytes, need %d for declared record",
			ErrShortDatagram, len(buf), CarrierRecordHeaderSize+n)
	}
	return buf[CarrierRecordHeaderSize : CarrierRecordHeaderSize+n], buf[CarrierRecordHeaderSize+n:], nil
}

// StreamFrameHeader is the parsed 24-byte header of a StreamFrame message
// (R8, docs/12). A StreamFrame is the entire payload of one unidirectional
// stream: this header, then ConfigLen bytes of an embedded DecoderConfig
// datagram (its 0x01/0x02 prefix included, or empty when ConfigLen == 0),
// then PayloadLen bytes of the raw encoded keyframe.
type StreamFrameHeader struct {
	// Keyframe is true if this stream frame is a keyframe (always true for
	// now; the flag is reserved so future non-keyframe stream frames stay
	// distinguishable).
	Keyframe bool
	// FrameID identifies the encoded frame, monotonic per publisher session,
	// shared with the datagram VideoChunk numbering so the viewer can order
	// keyframes (streams) against deltas (datagrams).
	FrameID uint32
	// TimestampUs is the frame timestamp in microseconds.
	TimestampUs uint64
	// ConfigLen is the byte length of the embedded DecoderConfig datagram
	// that follows the header (0 if none).
	ConfigLen uint32
	// PayloadLen is the byte length of the encoded keyframe that follows the
	// config block.
	PayloadLen uint32
}

// AppendStreamFrameHeader appends the 24-byte StreamFrame header encoding h to
// dst and returns the extended slice. Reserved bits are written as 0. It
// returns ErrKeyframeTooLarge if the declared total (header + config +
// payload) exceeds MaxKeyframeBytes.
func AppendStreamFrameHeader(dst []byte, h StreamFrameHeader) ([]byte, error) {
	if StreamFrameHeaderSize+uint64(h.ConfigLen)+uint64(h.PayloadLen) > MaxKeyframeBytes {
		return nil, fmt.Errorf("%w: header+%d+%d bytes", ErrKeyframeTooLarge, h.ConfigLen, h.PayloadLen)
	}
	var flags uint8
	if h.Keyframe {
		flags |= flagKeyframe
	}
	dst = append(dst, Version, TypeStreamFrame, flags, 0)
	dst = binary.BigEndian.AppendUint32(dst, h.FrameID)
	dst = binary.BigEndian.AppendUint64(dst, h.TimestampUs)
	dst = binary.BigEndian.AppendUint32(dst, h.ConfigLen)
	dst = binary.BigEndian.AppendUint32(dst, h.PayloadLen)
	return dst, nil
}

// ParseStreamFrameHeader parses the 24-byte StreamFrame header at the start of
// buf. It validates version and type and rejects a declared total that exceeds
// MaxKeyframeBytes, but does not require buf to contain the whole message —
// the caller reads ConfigLen + PayloadLen further bytes from the stream. It
// returns an error if buf is shorter than StreamFrameHeaderSize, has the wrong
// version or type, or declares more than MaxKeyframeBytes.
func ParseStreamFrameHeader(buf []byte) (StreamFrameHeader, error) {
	if len(buf) < StreamFrameHeaderSize {
		return StreamFrameHeader{}, fmt.Errorf("%w: %d bytes, need at least %d for stream frame header",
			ErrShortDatagram, len(buf), StreamFrameHeaderSize)
	}
	if buf[0] != Version {
		return StreamFrameHeader{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, buf[0])
	}
	if buf[1] != TypeStreamFrame {
		return StreamFrameHeader{}, fmt.Errorf("%w: got 0x%02x, want stream frame 0x%02x",
			ErrBadType, buf[1], TypeStreamFrame)
	}
	h := StreamFrameHeader{
		Keyframe:    buf[2]&flagKeyframe != 0,
		FrameID:     binary.BigEndian.Uint32(buf[4:8]),
		TimestampUs: binary.BigEndian.Uint64(buf[8:16]),
		ConfigLen:   binary.BigEndian.Uint32(buf[16:20]),
		PayloadLen:  binary.BigEndian.Uint32(buf[20:24]),
	}
	if StreamFrameHeaderSize+uint64(h.ConfigLen)+uint64(h.PayloadLen) > MaxKeyframeBytes {
		return StreamFrameHeader{}, fmt.Errorf("%w: header+%d+%d bytes", ErrKeyframeTooLarge, h.ConfigLen, h.PayloadLen)
	}
	return h, nil
}

// RelayIdentity is the parsed contents of a RelayIdentity message (R37,
// docs/40 §4.4). Layout, after the common prefix:
//
//	byte 2    uint8 flags — all bits reserved, must be 0
//	byte 3    uint8 versionLen (1–MaxRelayIdentityVersionLen), then that many
//	          bytes of printable-ASCII release version ("1.42.0")
//	next      uint8 nameLen (0–MaxRelayIdentityNameLen), then that many bytes
//	          of valid UTF-8 operator display name (empty = unset)
//	next      uint8 notices (R40, docs/71 §9.3) — OPTIONAL: written when
//	          non-zero or when a later field is present, absent reads as 0
//	next      uint8 termsUrlLen + an https URL (R100, docs/103 D2) —
//	          OPTIONAL: written only when set; a malformed one is dropped
//	rest      reserved extension bytes — ignored by parsers (see the type
//	          constant's doc comment for why this deviates from house
//	          strictness)
type RelayIdentity struct {
	// ServerVersion is the relay's release version string, e.g. "1.42.0".
	ServerVersion string
	// Name is the operator-set display name (-server-name), possibly empty.
	// Attacker-influenced trust UI: renderers sanitize and never show it in
	// place of the host (docs/40 §4.4 F6).
	Name string
	// Notices is a bit set of things the relay tells every broadcaster
	// (RelayNotice*). An appended field, not the flags byte: bits a parser
	// does not know are IGNORED, so a newer relay's notice never breaks an
	// older reader. Zero is not written, which keeps a relay with no notice
	// byte-identical to an R37 one.
	Notices uint8
	// TermsURL is the operator's terms (R100, docs/103 D2, -terms-url), or
	// "". An appended field after Notices: uint8 termsUrlLen + the URL.
	// Like Name it is attacker-influenced; a parser DROPS a TermsURL that
	// fails ValidTermsURL (or overruns the message) and keeps the rest of
	// the identity (D21).
	TermsURL string
}

// RelayNoticeScreening is the Notices bit a relay sets when its operator
// screens streams for explicit content (docs/71 D13, -screening-notice).
// Broadcaster surfaces show one line for it; it is a notice, never a gate.
const RelayNoticeScreening uint8 = 0x01

// AppendRelayIdentity appends a RelayIdentity message encoding id to dst and
// returns the extended slice. It returns ErrBadRelayIdentity for an empty or
// oversize version, a non-printable-ASCII version, an oversize name, or a
// name that is not valid UTF-8, or a TermsURL that fails ValidTermsURL. The
// notices byte is appended when id.Notices is non-zero or a TermsURL
// follows it, so an identity with neither is byte-identical to an R37 one.
func AppendRelayIdentity(dst []byte, id RelayIdentity) ([]byte, error) {
	if len(id.ServerVersion) == 0 || len(id.ServerVersion) > MaxRelayIdentityVersionLen {
		return nil, fmt.Errorf("%w: version %d bytes, want 1-%d", ErrBadRelayIdentity, len(id.ServerVersion), MaxRelayIdentityVersionLen)
	}
	for i := 0; i < len(id.ServerVersion); i++ {
		if id.ServerVersion[i] < 0x20 || id.ServerVersion[i] > 0x7e {
			return nil, fmt.Errorf("%w: non-printable version byte 0x%02x", ErrBadRelayIdentity, id.ServerVersion[i])
		}
	}
	if len(id.Name) > MaxRelayIdentityNameLen {
		return nil, fmt.Errorf("%w: name %d bytes, max %d", ErrBadRelayIdentity, len(id.Name), MaxRelayIdentityNameLen)
	}
	if !utf8.ValidString(id.Name) {
		return nil, fmt.Errorf("%w: name is not valid UTF-8", ErrBadRelayIdentity)
	}
	dst = append(dst, Version, TypeRelayIdentity, 0, uint8(len(id.ServerVersion)))
	dst = append(dst, id.ServerVersion...)
	dst = append(dst, uint8(len(id.Name)))
	dst = append(dst, id.Name...)
	if id.TermsURL != "" && !ValidTermsURL(id.TermsURL) {
		return nil, fmt.Errorf("%w: terms URL is not a valid https URL of at most %d bytes", ErrBadRelayIdentity, MaxTermsURLLen)
	}
	if id.Notices != 0 || id.TermsURL != "" {
		dst = append(dst, id.Notices)
	}
	if id.TermsURL != "" {
		dst = append(dst, uint8(len(id.TermsURL)))
		dst = append(dst, id.TermsURL...)
	}
	return dst, nil
}

// ParseRelayIdentity parses a RelayIdentity message. The first byte after
// the name, when present, is Notices (R40); bytes beyond it are IGNORED —
// they are the message's reserved extension space (docs/40 §4.9) — but the
// flags byte is strict (reserved bits must be 0) and the declared
// version/name must fit inside msg and pass validation.
func ParseRelayIdentity(msg []byte) (RelayIdentity, error) {
	if len(msg) < 5 {
		return RelayIdentity{}, fmt.Errorf("%w: %d bytes, need at least 5 for relay identity", ErrShortDatagram, len(msg))
	}
	if msg[0] != Version {
		return RelayIdentity{}, fmt.Errorf("%w: 0x%02x", ErrBadVersion, msg[0])
	}
	if msg[1] != TypeRelayIdentity {
		return RelayIdentity{}, fmt.Errorf("%w: got 0x%02x, want relay identity 0x%02x", ErrBadType, msg[1], TypeRelayIdentity)
	}
	if msg[2] != 0 {
		return RelayIdentity{}, fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadRelayIdentity, msg[2])
	}
	versionLen := int(msg[3])
	if versionLen == 0 || versionLen > MaxRelayIdentityVersionLen {
		return RelayIdentity{}, fmt.Errorf("%w: versionLen %d, want 1-%d", ErrBadRelayIdentity, versionLen, MaxRelayIdentityVersionLen)
	}
	if 4+versionLen+1 > len(msg) {
		return RelayIdentity{}, fmt.Errorf("%w: versionLen %d overruns %d-byte message", ErrBadRelayIdentity, versionLen, len(msg))
	}
	serverVersion := string(msg[4 : 4+versionLen])
	for i := 0; i < len(serverVersion); i++ {
		if serverVersion[i] < 0x20 || serverVersion[i] > 0x7e {
			return RelayIdentity{}, fmt.Errorf("%w: non-printable version byte 0x%02x", ErrBadRelayIdentity, serverVersion[i])
		}
	}
	nameLen := int(msg[4+versionLen])
	if nameLen > MaxRelayIdentityNameLen {
		return RelayIdentity{}, fmt.Errorf("%w: nameLen %d, max %d", ErrBadRelayIdentity, nameLen, MaxRelayIdentityNameLen)
	}
	nameStart := 4 + versionLen + 1
	if nameStart+nameLen > len(msg) {
		return RelayIdentity{}, fmt.Errorf("%w: nameLen %d overruns %d-byte message", ErrBadRelayIdentity, nameLen, len(msg))
	}
	name := string(msg[nameStart : nameStart+nameLen])
	if !utf8.ValidString(name) {
		return RelayIdentity{}, fmt.Errorf("%w: name is not valid UTF-8", ErrBadRelayIdentity)
	}
	id := RelayIdentity{ServerVersion: serverVersion, Name: name}
	off := nameStart + nameLen
	if off < len(msg) {
		// All eight bits are kept: a reader tests the bits it knows and
		// ignores the rest.
		id.Notices = msg[off]
		off++
	}
	if off < len(msg) {
		// R100's terms URL. A malformed one is dropped, never an error: it
		// sits in the extension space older parsers ignore (docs/103 D21).
		n := int(msg[off])
		if off+1+n <= len(msg) {
			if u := string(msg[off+1 : off+1+n]); ValidTermsURL(u) {
				id.TermsURL = u
			}
		}
	}
	// Bytes past the known fields are the reserved extension space — ignored.
	return id, nil
}

// AppendTelemetryEndpoint appends a TelemetryEndpoint message (R37, docs/40
// §4.10) to dst and returns the extended slice. Layout after the common
// prefix: uint8 flags (0), uint16 urlLen (big-endian), then urlLen bytes of
// an absolute https URL. It returns ErrBadTelemetryEndpoint for an empty,
// oversize, non-https, or unparseable URL.
func AppendTelemetryEndpoint(dst []byte, ingestURL string) ([]byte, error) {
	if err := validateTelemetryEndpointURL(ingestURL); err != nil {
		return nil, err
	}
	dst = append(dst, Version, TypeTelemetryEndpoint, 0)
	dst = binary.BigEndian.AppendUint16(dst, uint16(len(ingestURL)))
	dst = append(dst, ingestURL...)
	return dst, nil
}

// ParseTelemetryEndpoint parses a TelemetryEndpoint message. Same parser
// stance as RelayIdentity: strict flags, tolerated trailing bytes, and the
// URL must validate (absolute, https, parseable) — a message that fails here
// degrades client-side to "no advertised URL", never to a failed session.
func ParseTelemetryEndpoint(msg []byte) (string, error) {
	if len(msg) < 6 {
		return "", fmt.Errorf("%w: %d bytes, need at least 6 for telemetry endpoint", ErrShortDatagram, len(msg))
	}
	if msg[0] != Version {
		return "", fmt.Errorf("%w: 0x%02x", ErrBadVersion, msg[0])
	}
	if msg[1] != TypeTelemetryEndpoint {
		return "", fmt.Errorf("%w: got 0x%02x, want telemetry endpoint 0x%02x", ErrBadType, msg[1], TypeTelemetryEndpoint)
	}
	if msg[2] != 0 {
		return "", fmt.Errorf("%w: reserved flag bits set (0x%02x)", ErrBadTelemetryEndpoint, msg[2])
	}
	urlLen := int(binary.BigEndian.Uint16(msg[3:5]))
	if urlLen == 0 || urlLen > MaxTelemetryEndpointURLLen {
		return "", fmt.Errorf("%w: urlLen %d, want 1-%d", ErrBadTelemetryEndpoint, urlLen, MaxTelemetryEndpointURLLen)
	}
	if 5+urlLen > len(msg) {
		return "", fmt.Errorf("%w: urlLen %d overruns %d-byte message", ErrBadTelemetryEndpoint, urlLen, len(msg))
	}
	ingestURL := string(msg[5 : 5+urlLen])
	if err := validateTelemetryEndpointURL(ingestURL); err != nil {
		return "", err
	}
	// Bytes past the URL are the reserved extension space — ignored.
	return ingestURL, nil
}

// validateTelemetryEndpointURL is the one rule for advertised ingest URLs,
// applied on append (the relay refuses to advertise junk — SP11 fails fast
// at startup) and on parse (a client never adopts a destination that isn't
// an absolute https URL — docs/40 §5).
func validateTelemetryEndpointURL(ingestURL string) error {
	if len(ingestURL) == 0 || len(ingestURL) > MaxTelemetryEndpointURLLen {
		return fmt.Errorf("%w: %d bytes, want 1-%d", ErrBadTelemetryEndpoint, len(ingestURL), MaxTelemetryEndpointURLLen)
	}
	for i := 0; i < len(ingestURL); i++ {
		if ingestURL[i] <= 0x20 || ingestURL[i] > 0x7e {
			return fmt.Errorf("%w: non-URL byte 0x%02x", ErrBadTelemetryEndpoint, ingestURL[i])
		}
	}
	u, err := url.Parse(ingestURL)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrBadTelemetryEndpoint, err)
	}
	if u.Scheme != "https" || u.Host == "" {
		return fmt.Errorf("%w: not an absolute https URL", ErrBadTelemetryEndpoint)
	}
	return nil
}
