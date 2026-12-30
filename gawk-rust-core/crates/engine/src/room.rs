//! The room control session (R42, docs/44 §4.6 / §4.8 RM6): the native
//! broadcaster's side of the room protocol. One bidirectional stream carries
//! length-prefixed records; this module dials it, says RoomHello, keeps a
//! small owned summary of the room, and — the whole point for a broadcaster
//! — attaches the running broadcast with its resume token as the proof.
//!
//! Attach timing is the subtle part and mirrors the shell's identity latch:
//! the relay's announce and resume-token streams arrive in NO fixed order
//! (docs/22 finding 9), and the room's first snapshot can arrive before
//! either. The attach is sent only once BOTH the room is joined and the
//! publish identity is complete, and it is re-sent whenever the publish
//! session resumes (the relay's attach ownership is per control session, so
//! a reconnected broadcaster must re-attach before it may detach) and after
//! every room reconnect. A mint attaches implicitly, but the attachment it
//! creates has no owner participant on the relay; one idempotent Attach
//! after the first snapshot claims it, so the minter is flagged streaming
//! and can detach as the publisher — the same as the Linux engine.
//!
//! Like the publish session this speaks a seam — [`RoomConn`] +
//! [`RoomDialer`] — so tests script closes, rejections and record order
//! without a relay; the integration suite runs the same code against the
//! real one.

use crate::relay::{BoxFuture, ServerStream, SessionClose, StartError};
use crate::resume::{RESUME_WINDOW, ResumeBackoff};
use crate::session::EngineEvent;
use gawk_wire as wire;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, watch};

/// Everything a room control session needs. Built by the session from its
/// [`crate::session::SessionConfig`] plus the shell's runtime choice (join
/// this code / mint a new room).
#[derive(Clone, Default)]
pub struct RoomConfig {
    pub relay_url: String,
    pub origin: String,
    pub insecure: bool,
    /// The code (or static slug) to join. Empty ⇒ mint a dynamic room from
    /// the running broadcast through `/room/new` once its identity is known.
    pub code: String,
    /// A static room's attach key; presented as `?attach=` on join.
    pub attach_secret: String,
    /// The relay's `-room-create-secret`, presented on a mint.
    pub create_secret: String,
    /// A creator token (hex) from an earlier mint of `code`, presented as
    /// `?creator=`; the session fills this in itself after a mint so its
    /// reconnects keep the creator grant.
    pub creator_token_hex: String,
    /// The RoomHello nickname (the relay assigns one when empty). It is
    /// also the tile label the attachment (and a mint) carries: one name
    /// feeds both, as on the web broadcaster page. Truncated separately to
    /// each wire bound.
    pub nickname: String,
    /// R74 (docs/76 item 43): this participant follows a home relay's
    /// local-relay offer, so every join CONNECT (the first and each redial)
    /// carries `lr=1`, and the session's server-opened uni streams are read
    /// for the offer (`0x19`) and a PoP's info (`0x18`), reported as
    /// [`EngineEvent::LocalRelayOffer`] and [`EngineEvent::LocalRelay`].
    /// Off (the broadcaster's room session), neither happens.
    pub follow_offers: bool,
    /// R94 (docs/98 D9): the room capabilities this participant asks for in
    /// its RoomHello (`ROOM_CAP_VOICE`, `ROOM_CAP_CAMERA`). The desktop
    /// broadcasters ask for none (0, the default) and skip every voice and
    /// camera event, as before; the iOS room player asks for both. A
    /// relay older than R89 refuses the camera bit (docs/93 D3 b): the
    /// session then drops it for its lifetime.
    pub want_caps: u8,
    /// R94 (docs/98 D15): a mint asks for a room with voice (`voice=1`)
    /// and with cameras (`cameras=1`); a relay without them ignores both.
    pub mint_voice: bool,
    pub mint_cameras: bool,
    /// R94 (docs/98, after docs/95 D2): with `code` empty, mint a call —
    /// `/room/new?call=1`, a room with cameras (and voice where the relay
    /// has a bridge) and no broadcast — at once, without waiting for a
    /// publish identity.
    pub mint_call: bool,
    /// R97 (docs/100 D1): a call mint asks for Ask to join (`ask=1`). A
    /// relay before R97 ignores it, so the client trusts the setting only
    /// once the AskToJoin event says it is on (D15).
    pub mint_ask: bool,
    /// The relay's `-publish-secret`, presented as `secret=` on a call
    /// mint (docs/95 D3 b: a call's participants publish cameras).
    pub publish_secret: String,
    /// R97 (docs/100 D18–D20, AJ12): "Share from the desktop app". Set, the
    /// session joins `code` as a **companion** of the person whose browser
    /// asked for this ticket (`?share=`), not as a participant of its own:
    /// it is in no roster, its RoomState names its owner as `your_id`, and
    /// what it attaches is its owner's. The ticket is single use: once the
    /// relay's companion key arrives the session reconnects with that
    /// instead, and the ticket is never presented again. Never logged.
    pub share_ticket: Option<crate::link::ShareTicket>,
    /// R97 (docs/100 D20): the companion key the relay sent right after the
    /// RoomState (RoomEventCompanionKey), hex. The session fills it in
    /// itself and presents it as `?companion=` on every redial (a 4002
    /// drain, a re-homing, a blip). Memory only: never saved or logged.
    pub companion_key_hex: String,
    /// R97 (docs/100 D4, §5.5): an Ask to join pass (hex), presented as
    /// `?pass=` on every join. The session fills it in from RoomEventPass,
    /// so its own redials pass the join gate; the shell may seed it from a
    /// knock's admitted record or a stored grant. Never logged.
    pub pass_hex: String,
}

impl RoomConfig {
    /// R97 (docs/100 D20): this session joins as a desktop companion.
    pub fn is_companion(&self) -> bool {
        self.share_ticket.is_some() || !self.companion_key_hex.is_empty()
    }
}

/// Every credential is redacted: a config is safe to print, and nothing
/// prints one (the source-walk test in this module pins the share ticket
/// and the companion key).
impl std::fmt::Debug for RoomConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let set = |s: &str| if s.is_empty() { "" } else { "<set>" };
        f.debug_struct("RoomConfig")
            .field("relay_url", &self.relay_url)
            .field("origin", &self.origin)
            .field("insecure", &self.insecure)
            .field("code_len", &self.code.len())
            .field("attach_secret", &set(&self.attach_secret))
            .field("create_secret", &set(&self.create_secret))
            .field("creator_token", &set(&self.creator_token_hex))
            .field("nickname", &self.nickname)
            .field("follow_offers", &self.follow_offers)
            .field("want_caps", &self.want_caps)
            .field("mint_voice", &self.mint_voice)
            .field("mint_cameras", &self.mint_cameras)
            .field("mint_call", &self.mint_call)
            .field("mint_ask", &self.mint_ask)
            .field("publish_secret", &set(&self.publish_secret))
            .field("share_ticket", &self.share_ticket.is_some())
            .field("companion_key", &set(&self.companion_key_hex))
            .field("pass", &set(&self.pass_hex))
            .finish()
    }
}

/// The publish identity the attach proof is built from. `generation`
/// changes on every publish resume so the room re-attaches (the relay's
/// attach ownership is per control session and the broadcast's hub state
/// was rebuilt).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub broadcast_id: String,
    /// The raw 16-byte resume token — inside RoomCommand.Attach it travels
    /// as bytes, not hex.
    pub resume_token: Vec<u8>,
    pub generation: u64,
}

/// One attached broadcast, owned, as the shell sees it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomAttachmentInfo {
    pub broadcast_id: String,
    pub label: String,
    /// Clear while the broadcaster is away (within the broadcast grace).
    pub live: bool,
    pub viewer_count: u32,
}

/// One participant, owned, as the shell's roster shows it (docs/60 D9).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomPerson {
    pub id: u16,
    pub nickname: String,
    /// One of the wire's `ROOM_CLIENT_*` kinds.
    pub kind: u8,
    /// The participant owns an attached broadcast.
    pub streaming: bool,
    /// Reserved for voice (docs/44 §4.11); shown when the relay sets it.
    pub speaking: bool,
}

fn person(p: &wire::RoomParticipant<'_>) -> RoomPerson {
    RoomPerson {
        id: p.id,
        nickname: p.nickname.to_owned(),
        kind: p.kind,
        streaming: p.flags & wire::ROOM_PARTICIPANT_FLAG_STREAMING != 0,
        speaking: p.flags & wire::ROOM_PARTICIPANT_FLAG_SPEAKING != 0,
    }
}

/// One person in the room's Mumble channel (R79's VoiceRosterUpdated),
/// owned (R94, docs/98 D9).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct VoiceUser {
    /// The Mumble session ID: the speaker field of every VoiceFrame.
    pub session: u32,
    /// `ROOM_VOICE_KIND_MUMBLE` (a native user) or `ROOM_VOICE_KIND_GAWK`.
    pub kind: u8,
    /// The bridged participant's ID; 0 for a native Mumble user.
    pub participant_id: u16,
    /// The `ROOM_VOICE_USER_*` bitmap.
    pub flags: u8,
    pub name: String,
}

/// The small owned summary of the room the engine keeps for its shell:
/// replaced from every RoomState and patched from every RoomEvent.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomSummary {
    /// The display code (a dynamic code or a static slug).
    pub code: String,
    pub display_name: String,
    pub your_id: u16,
    pub dynamic: bool,
    /// This participant holds the creator grant.
    pub creator: bool,
    /// This participant may attach.
    pub attach_ok: bool,
    /// The room's HMAC'd key, hex — the /statusz and telemetry handle, the
    /// only form a log line may carry.
    pub key_hex: String,
    pub attachments: Vec<RoomAttachmentInfo>,
    /// `people.len()`, kept for the status line.
    pub participants: u32,
    /// Who is in the room, in the relay's order.
    pub people: Vec<RoomPerson>,
    /// R94 (docs/98 D9): the capabilities the relay granted this
    /// participant (RoomState `caps`): `ROOM_CAP_VOICE` while the room's
    /// voice is live, `ROOM_CAP_CAMERA` in a room with cameras. Only bits
    /// the session asked for are ever set.
    pub caps: u8,
    /// The last VoiceRosterUpdated: whether voice is available, and who is
    /// in it. Kept across snapshots (the relay sends a fresh roster right
    /// after every RoomState), cleared when the voice capability goes.
    pub voice_available: bool,
    pub voice: Vec<VoiceUser>,
    /// The last CameraRosterUpdated (docs/93 D4): every camera in the room
    /// and who attached each of the room's streams. Kept like the voice.
    /// The owners also come from R100's StreamOwners event, in every room
    /// (docs/103 D18).
    pub cameras: Vec<wire::RoomCamera>,
    pub stream_owners: Vec<wire::RoomStreamOwner>,
    /// R91's VoicePrivacy (docs/95 D13): the room's Mumble channel is
    /// verified private. Reset by every snapshot: the relay sends it again
    /// right after each RoomState.
    pub voice_private: bool,
    /// R91's VoiceListening (docs/95 D16): the participants whose voice
    /// session joined listen-only. Reset by every snapshot, as the relay
    /// sends a non-empty set again after each RoomState.
    pub voice_listening: Vec<u16>,
    /// R97 (docs/100 D20): this session is a desktop companion, confirmed
    /// by the relay's companion key: `your_id` is its owner's, and it is in
    /// no roster. False against a relay before R97, which ignores `share=`
    /// and joins the app as its own participant, as before.
    pub companion: bool,
    /// R97's AskToJoin (docs/100 D10, D26): the room asks before people
    /// join, and this participant is a keeper (may switch it and remove
    /// people). Kept across snapshots while `ROOM_CAP_ASK` stays (the relay
    /// sends it again after every RoomState).
    pub ask_to_join: bool,
    pub keeper: bool,
    /// R97's KnockQueue (docs/100 §5.4): who is waiting to be let in,
    /// oldest first. Cleared by every snapshot: the relay sends a non-empty
    /// queue again right after each RoomState.
    pub knocks: Vec<RoomKnocker>,
    /// R100: which RoomState this summary came from, unique in the process
    /// (never 0 for one that did). Events patch a summary and keep it; a new
    /// RoomState, even a resync, gets a new one. What tells a rename in the
    /// same snapshot (the same person) from a new snapshot, where a
    /// participant ID may now be someone else's (docs/103 D17).
    pub snapshot_id: u64,
}

/// The next [`RoomSummary::snapshot_id`].
fn next_snapshot_id() -> u64 {
    static LAST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    LAST.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
}

/// One person waiting to be let in (R97 KnockQueue entry, docs/100 §5.4).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomKnocker {
    /// What Admit and Decline name.
    pub knock_id: u16,
    pub nickname: String,
    /// How long they have waited, in seconds, when the queue was sent.
    pub waited_secs: u16,
    /// This address was declined before in this room (D9).
    pub asked_before: bool,
}

impl RoomSummary {
    fn from_state(s: &wire::RoomState<'_>) -> Self {
        RoomSummary {
            code: s.code.to_owned(),
            display_name: s.display_name.to_owned(),
            your_id: s.your_id,
            dynamic: s.flags & wire::ROOM_STATE_FLAG_DYNAMIC != 0,
            creator: s.flags & wire::ROOM_STATE_FLAG_CREATOR != 0,
            attach_ok: s.flags & wire::ROOM_STATE_FLAG_ATTACH_OK != 0,
            key_hex: hex_encode(s.key),
            attachments: s.attachments.iter().map(attachment_info).collect(),
            participants: s.participants.len() as u32,
            people: s.participants.iter().map(person).collect(),
            caps: s.caps,
            snapshot_id: next_snapshot_id(),
            ..RoomSummary::default()
        }
    }

    /// The call rosters the previous summary held, kept by a new snapshot
    /// while their capability stays (docs/98 D9).
    fn keep_call(&mut self, prev: &RoomSummary) {
        if self.caps & wire::ROOM_CAP_VOICE != 0 {
            self.voice_available = prev.voice_available;
            self.voice = prev.voice.clone();
        }
        if self.caps & wire::ROOM_CAP_CAMERA != 0 {
            self.cameras = prev.cameras.clone();
            self.stream_owners = prev.stream_owners.clone();
        }
        if self.caps & wire::ROOM_CAP_ASK != 0 {
            self.ask_to_join = prev.ask_to_join;
            self.keeper = prev.keeper;
        }
    }

    fn upsert_person(&mut self, p: RoomPerson) {
        match self.people.iter_mut().find(|x| x.id == p.id) {
            Some(x) => *x = p,
            None => self.people.push(p),
        }
        self.participants = self.people.len() as u32;
    }

    fn remove_person(&mut self, id: u16) {
        self.people.retain(|x| x.id != id);
        self.participants = self.people.len() as u32;
    }

    fn upsert(&mut self, a: RoomAttachmentInfo) {
        match self
            .attachments
            .iter_mut()
            .find(|x| x.broadcast_id == a.broadcast_id)
        {
            Some(x) => *x = a,
            None => self.attachments.push(a),
        }
    }

    fn remove(&mut self, broadcast_id: &str) {
        self.attachments.retain(|x| x.broadcast_id != broadcast_id);
    }

    /// Whether `broadcast_id` is attached (live or away).
    pub fn has(&self, broadcast_id: &str) -> bool {
        self.attachments
            .iter()
            .any(|x| x.broadcast_id == broadcast_id)
    }
}

fn attachment_info(a: &wire::RoomAttachment<'_>) -> RoomAttachmentInfo {
    RoomAttachmentInfo {
        broadcast_id: a.broadcast_id.clone(),
        label: a.label.to_owned(),
        live: a.live,
        viewer_count: a.viewer_count,
    }
}

// --- seam ----------------------------------------------------------------

/// One room control stream plus the session it rides on. `read` is exact
/// (a record reader must never see a short read as a boundary), `write`
/// takes a complete framed record, and `closed` yields the session's close
/// cause once it is dead — the same shape the publish seam uses.
pub trait RoomConn: Send + Sync + 'static {
    fn write(&self, record: &[u8]) -> BoxFuture<'_, Result<(), String>>;
    fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>>;
    fn closed(&self) -> BoxFuture<'_, SessionClose>;
    /// The session's next server-opened uni stream (R74: `0x18`, `0x19`).
    /// A connection that offers none never yields one.
    fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>> {
        Box::pin(std::future::pending())
    }
}

/// Dials one room control session. The engine's transport implements it
/// with wtransport; tests script it.
pub trait RoomDialer: Send + Sync + 'static {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn RoomConn>, StartError>>;
}

/// The shell's runtime requests to a running room session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RoomRequest {
    /// Detach this broadcast (when attached) and leave the room.
    Detach,
    /// Rename this participant while live: SetNickname on the wire, an
    /// idempotent Attach with the new label when our broadcast is listed,
    /// and every later hello (reconnect, mint) carries the new name.
    SetNickname(String),
    /// Remove another broadcast from the room (creator only): Detach with
    /// its ID. The session stays up.
    Remove(String),
    /// End the room for everyone (creator only).
    EndRoom,
    /// R94 (docs/98 D9, docs/80 D5): ask the relay for a voice ticket
    /// (VoiceJoin); answered with [`RoomCallEvent::VoiceTicket`] or
    /// [`RoomCallEvent::Rejected`].
    VoiceJoin,
    /// R94 (docs/93 D7): ask for a camera publish ticket (CameraStart);
    /// answered with [`RoomCallEvent::CameraTicket`] or a rejection.
    CameraStart,
    /// Attach the camera broadcast minted with the ticket whose nonce this
    /// is (CameraAttach, docs/93 D7).
    CameraAttach {
        broadcast_id: String,
        resume_token: Vec<u8>,
        nonce: Vec<u8>,
    },
    /// Turn this participant's camera off (CameraStop).
    CameraStop,
    /// Ask for a view ticket for the room's cameras (CameraWatch, docs/93
    /// D22); answered with [`RoomCallEvent::CameraViewTicket`].
    CameraWatch,
    /// R97 (docs/100 D5, D12): let a knocker in (Admit with its knock ID;
    /// 0 lets in everyone waiting). Everyone with `ROOM_CAP_ASK` may; a
    /// knock already answered is refused with `ROOM_REJECT_GONE`
    /// ([`RoomCallEvent::Rejected`]).
    Admit(u16),
    /// R97: turn a knocker away (Decline with its knock ID, never 0).
    Decline(u16),
    /// R97 (D12, D26): switch Ask to join on or off. Keepers only.
    SetAskToJoin(bool),
    /// R97 (D13, OD4): remove a participant from an Ask to join room (Remove
    /// with its participant ID). Keepers only.
    RemoveParticipant(u16),
    /// R100 (docs/103 D4): report a stream, a person or a native Mumble user
    /// to the server's operator (RoomCommandReport). Answered with
    /// [`RoomCallEvent::ReportAck`] carrying the same `report_id`, or, on a
    /// relay without `-reports`, a [`RoomCallEvent::Rejected`] for
    /// `ROOM_COMMAND_REPORT`. Any participant may.
    Report {
        report_id: u16,
        /// One of the wire's `REPORT_CATEGORY_*`.
        category: u8,
        target: ReportTarget,
        /// At most `wire::MAX_REPORT_NOTE_CHARS` characters.
        note: String,
    },
}

/// Who or what a room report is about (R100, docs/103 D4), owned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReportTarget {
    /// One of the room's streams (or a camera), by broadcast ID.
    Stream(String),
    /// A participant, by participant ID.
    Person(u16),
    /// A native Mumble user in the voice roster.
    VoiceUser { session: u32, name: String },
}

/// R94 (docs/98 D9): the room session's answers to the call requests. The
/// three tickets are this participant's alone and carry no sequence of
/// their own; a ticket is a credential and is never logged.
#[derive(Clone, PartialEq, Eq)]
pub enum RoomCallEvent {
    VoiceTicket {
        url: String,
        ticket: Vec<u8>,
    },
    CameraTicket {
        nonce: Vec<u8>,
        ticket: Vec<u8>,
    },
    CameraViewTicket {
        ttl_ms: u32,
        ticket: Vec<u8>,
    },
    /// The relay refused one of the call commands (`command` is its
    /// `ROOM_COMMAND_*`, `reason` the `ROOM_REJECT_*`). R100: a relay
    /// without `-reports` refuses `ROOM_COMMAND_REPORT` with
    /// `ROOM_REJECT_UNSUPPORTED`; the refusal names no report ID.
    Rejected {
        command: u8,
        reason: u8,
        message: String,
    },
    /// R100 (docs/103 D4, D5): the relay received the report with this ID.
    /// It says nothing else, on purpose.
    ReportAck {
        report_id: u16,
    },
    /// R100 (docs/103 D3): the relay's RelayIdentity on this room session,
    /// sent once at its start when the relay takes reports or advertises
    /// terms. `takes_reports` is D19's gate for Report; `terms_url` is
    /// empty for none (already checked https by the wire parser). Any room
    /// session may get it; a relay with neither knob sends none.
    RelayIdentity {
        takes_reports: bool,
        terms_url: String,
    },
}

impl std::fmt::Debug for RoomCallEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RoomCallEvent::VoiceTicket { url, ticket } => f
                .debug_struct("VoiceTicket")
                .field("url", url)
                .field("ticket_len", &ticket.len())
                .finish(),
            RoomCallEvent::CameraTicket { ticket, .. } => f
                .debug_struct("CameraTicket")
                .field("ticket_len", &ticket.len())
                .finish(),
            RoomCallEvent::CameraViewTicket { ttl_ms, ticket } => f
                .debug_struct("CameraViewTicket")
                .field("ttl_ms", ttl_ms)
                .field("ticket_len", &ticket.len())
                .finish(),
            RoomCallEvent::Rejected {
                command,
                reason,
                message,
            } => f
                .debug_struct("Rejected")
                .field("command", command)
                .field("reason", reason)
                .field("message", message)
                .finish(),
            RoomCallEvent::ReportAck { report_id } => f
                .debug_struct("ReportAck")
                .field("report_id", report_id)
                .finish(),
            RoomCallEvent::RelayIdentity {
                takes_reports,
                terms_url,
            } => f
                .debug_struct("RelayIdentity")
                .field("takes_reports", takes_reports)
                .field("terms_url", terms_url)
                .finish(),
        }
    }
}

/// R97 (docs/100 §5.4–§5.6): the one-participant Ask to join events the
/// shell acts on. The waiting list and the setting are state, in
/// [`RoomSummary::knocks`], [`RoomSummary::ask_to_join`] and
/// [`RoomSummary::keeper`]. Sent only to a session that asked for
/// `ROOM_CAP_ASK`, except [`RoomAskEvent::Removed`], which any session gets.
#[derive(Clone, PartialEq, Eq)]
pub enum RoomAskEvent {
    /// KnockAnswered (0x81): a knock was answered, cancelled or expired.
    /// `by` is the participant who answered; 0 for cancelled and expired.
    Answered {
        knock_id: u16,
        outcome: KnockAnswer,
        by: u16,
    },
    /// Pass (0x83): this participant's pass for the room's open period,
    /// 16 bytes, to keep as the room grant a reload joins with (D4). A
    /// credential: never logged. The session already presents it on its
    /// own redials.
    Pass(Vec<u8>),
    /// Removed (0x84): a keeper removed this participant (D13). The session
    /// ends ([`EngineEvent::RoomEnded`] follows) and does not reconnect; to
    /// come back they ask to join again.
    Removed,
}

impl std::fmt::Debug for RoomAskEvent {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RoomAskEvent::Answered {
                knock_id,
                outcome,
                by,
            } => f
                .debug_struct("Answered")
                .field("knock_id", knock_id)
                .field("outcome", outcome)
                .field("by", by)
                .finish(),
            RoomAskEvent::Pass(p) => f.debug_struct("Pass").field("len", &p.len()).finish(),
            RoomAskEvent::Removed => f.write_str("Removed"),
        }
    }
}

/// How a knock ended (KnockAnswered's outcome, docs/100 §5.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnockAnswer {
    LetIn,
    Declined,
    Cancelled,
    Expired,
}

impl KnockAnswer {
    /// `None` for anything the wire does not define (the parser already
    /// refuses those).
    pub fn from_wire(outcome: u8) -> Option<KnockAnswer> {
        match outcome {
            wire::ROOM_KNOCK_OUTCOME_LET_IN => Some(KnockAnswer::LetIn),
            wire::ROOM_KNOCK_OUTCOME_DECLINED => Some(KnockAnswer::Declined),
            wire::ROOM_KNOCK_OUTCOME_CANCELLED => Some(KnockAnswer::Cancelled),
            wire::ROOM_KNOCK_OUTCOME_EXPIRED => Some(KnockAnswer::Expired),
            _ => None,
        }
    }
}

/// Why a desktop companion's share ended (RoomEventShareEnded, docs/100
/// §5.11). The shells show [`ShareEndReason::message`] in the window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShareEndReason {
    /// They pressed Share screen → Share from this browser (D21).
    SharedFromBrowser,
    /// They pressed Stop sharing in the call (D22).
    StoppedFromCall,
    /// They left the call and no reload claimed the share (D23).
    OwnerLeft,
    /// A keeper removed them from the call (D24).
    Removed,
    /// A newer "Share from the desktop app" replaced this one (D24).
    Replaced,
    /// The browser's share moved to the desktop app (sent to the browser;
    /// listed for completeness).
    MovedToDesktop,
    /// Closed with 4022 without a ShareEnded record first.
    Unknown,
    /// The room session dropped before the relay's companion key arrived,
    /// and the redial on the (already spent, single-use) ticket was
    /// refused: the share can't rejoin the call (review of #965).
    Lost,
}

impl ShareEndReason {
    pub fn from_wire(reason: u8) -> ShareEndReason {
        match reason {
            wire::ROOM_SHARE_ENDED_BROWSER => ShareEndReason::SharedFromBrowser,
            wire::ROOM_SHARE_ENDED_STOPPED => ShareEndReason::StoppedFromCall,
            wire::ROOM_SHARE_ENDED_LEFT => ShareEndReason::OwnerLeft,
            wire::ROOM_SHARE_ENDED_REMOVED => ShareEndReason::Removed,
            wire::ROOM_SHARE_ENDED_REPLACED => ShareEndReason::Replaced,
            wire::ROOM_SHARE_ENDED_TO_DESKTOP => ShareEndReason::MovedToDesktop,
            _ => ShareEndReason::Unknown,
        }
    }

    /// The sentence the window shows.
    pub fn message(self) -> &'static str {
        match self {
            ShareEndReason::SharedFromBrowser => "Sharing moved to your browser.",
            ShareEndReason::StoppedFromCall => "You stopped sharing from the call.",
            ShareEndReason::OwnerLeft => "You left the call, so sharing stopped.",
            ShareEndReason::Removed => "You were removed from the call.",
            ShareEndReason::Replaced => "You started sharing from the desktop app again.",
            ShareEndReason::MovedToDesktop => "Sharing moved to the desktop app.",
            ShareEndReason::Unknown => "The call ended this share.",
            ShareEndReason::Lost => {
                "The connection to the call dropped as sharing started. Share from the call again."
            }
        }
    }
}

/// Whether `command` is one of the call commands whose refusal is a
/// [`RoomCallEvent::Rejected`] rather than a [`EngineEvent::RoomRejected`].
fn is_call_command(command: u8) -> bool {
    matches!(
        command,
        wire::ROOM_COMMAND_VOICE_JOIN
            | wire::ROOM_COMMAND_CAMERA_START
            | wire::ROOM_COMMAND_CAMERA_ATTACH
            | wire::ROOM_COMMAND_CAMERA_STOP
            | wire::ROOM_COMMAND_CAMERA_WATCH
            | wire::ROOM_COMMAND_ADMIT
            | wire::ROOM_COMMAND_DECLINE
            | wire::ROOM_COMMAND_SET_ASK_TO_JOIN
            | wire::ROOM_COMMAND_REMOVE
            | wire::ROOM_COMMAND_REPORT
    )
}

// --- URLs ----------------------------------------------------------------

/// Builds the join URL: `/room/{code}` with the optional `creator` (hex
/// token) and `attach` (static-room key) query parameters — the relay only
/// reads query params, for the same reason `publish_url` does. https is
/// enforced like every other relay URL.
pub fn room_url(
    relay_url: &str,
    code: &str,
    attach_secret: &str,
    creator_token_hex: &str,
) -> Result<String, String> {
    room_url_with_pass(relay_url, code, attach_secret, creator_token_hex, "")
}

/// [`room_url`] with an Ask to join pass (R97, docs/100 §5.5) as `pass=`
/// after the other grants; empty adds nothing, so the URL is
/// [`room_url`]'s byte for byte.
pub fn room_url_with_pass(
    relay_url: &str,
    code: &str,
    attach_secret: &str,
    creator_token_hex: &str,
    pass_hex: &str,
) -> Result<String, String> {
    if code.is_empty() {
        return Err("room code is empty".into());
    }
    let mut url = parse_https(relay_url)?;
    url.set_path(&format!("/room/{code}"));
    {
        let mut q = url.query_pairs_mut();
        if !creator_token_hex.is_empty() {
            q.append_pair("creator", creator_token_hex);
        }
        if !attach_secret.is_empty() {
            q.append_pair("attach", attach_secret);
        }
        if !pass_hex.is_empty() {
            q.append_pair("pass", pass_hex);
        }
    }
    if url.query() == Some("") {
        url.set_query(None);
    }
    Ok(url.into())
}

/// The desktop companion's join URL (R97, docs/100 D20): `/room/{code}`
/// with the companion key (`companion=`) once the relay sent one, else the
/// single-use share ticket (`share=`). No other grant rides along: the
/// ticket or key is the companion's whole proof, and it is presented only
/// to this relay (docs/68 D5a).
pub fn companion_room_url(
    relay_url: &str,
    code: &str,
    share_ticket_hex: &str,
    companion_key_hex: &str,
) -> Result<String, String> {
    if code.is_empty() {
        return Err("room code is empty".into());
    }
    let mut url = parse_https(relay_url)?;
    url.set_path(&format!("/room/{code}"));
    if !companion_key_hex.is_empty() {
        url.query_pairs_mut()
            .append_pair("companion", companion_key_hex);
    } else if !share_ticket_hex.is_empty() {
        url.query_pairs_mut().append_pair("share", share_ticket_hex);
    } else {
        return Err("a companion join needs a share ticket or a companion key".into());
    }
    Ok(url.into())
}

/// The join URL a session dials, first and on every redial: [`room_url`],
/// with `lr=1` when the participant follows offers (docs/76 item 43.7).
fn join_url(cfg: &RoomConfig) -> Result<String, String> {
    let url = if cfg.is_companion() {
        companion_room_url(
            &cfg.relay_url,
            &cfg.code,
            cfg.share_ticket
                .as_ref()
                .map_or("", crate::link::ShareTicket::expose),
            &cfg.companion_key_hex,
        )?
    } else {
        room_url_with_pass(
            &cfg.relay_url,
            &cfg.code,
            &cfg.attach_secret,
            &cfg.creator_token_hex,
            &cfg.pass_hex,
        )?
    };
    Ok(if cfg.follow_offers {
        crate::localrelay::with_follow_offers(&url)
    } else {
        url
    })
}

/// Reads a room session's server-opened uni streams. R74: a participant
/// that follows offers (docs/76 items 42, 45) gets a `0x19` reported as
/// [`EngineEvent::LocalRelayOffer`] and a `0x18` as
/// [`EngineEvent::LocalRelay`]; one that doesn't skips both. R100 (docs/103
/// D3): every session reports a RelayIdentity (`0x11`) as
/// [`RoomCallEvent::RelayIdentity`]. Any other type, or a stream that fails
/// to read or parse, is skipped and never ends the session. Each stream is
/// read detached, bounded and deadlined, as on a publish session; the reads
/// end with the task.
async fn read_server_streams(
    conn: Arc<dyn RoomConn>,
    events: mpsc::UnboundedSender<EngineEvent>,
    follow_offers: bool,
) {
    use crate::dispatch::{
        SERVER_STREAM_READ_LIMIT, SERVER_STREAM_READ_TIMEOUT_MS, ServerMessage,
        dispatch_server_message,
    };
    let mut reads = tokio::task::JoinSet::new();
    while let Ok(mut stream) = conn.accept_uni().await {
        let events = events.clone();
        reads.spawn(async move {
            let read = tokio::time::timeout(
                Duration::from_millis(SERVER_STREAM_READ_TIMEOUT_MS),
                stream.read_to_end(SERVER_STREAM_READ_LIMIT),
            )
            .await;
            let Ok(Ok(msg)) = read else { return };
            if matches!(wire::peek_type(&msg), Ok((_, wire::TYPE_RELAY_IDENTITY))) {
                if let Ok(id) = wire::parse_relay_identity(&msg) {
                    let _ = events.send(EngineEvent::RoomCall(RoomCallEvent::RelayIdentity {
                        takes_reports: id.takes_reports(),
                        terms_url: id.terms_url.to_owned(),
                    }));
                }
                return;
            }
            match dispatch_server_message(&msg) {
                Ok(ServerMessage::LocalRelayOffer(o)) if follow_offers => {
                    let _ = events.send(EngineEvent::LocalRelayOffer(o));
                }
                Ok(ServerMessage::LocalRelayInfo(i)) if follow_offers => {
                    let _ = events.send(EngineEvent::LocalRelay(i));
                }
                _ => {}
            }
        });
        // Reap the finished reads so a long session does not pile them up.
        while reads.try_join_next().is_some() {}
    }
}

/// Builds the mint URL: `/room/new?broadcast=…&resume=…[&label=…][&create=…]`
/// — a dynamic room minted from a LIVE broadcast whose resume token the
/// caller holds (docs/44 §4.4). Both the ID and the hex token are required.
pub fn room_new_url(
    relay_url: &str,
    broadcast_id: &str,
    resume_token_hex: &str,
    label: &str,
    create_secret: &str,
) -> Result<String, String> {
    room_new_url_with(
        relay_url,
        broadcast_id,
        resume_token_hex,
        label,
        create_secret,
        false,
        false,
    )
}

/// [`room_new_url`] asking for a room with voice (`voice=1`, docs/80 C3)
/// and with cameras (`cameras=1`, docs/93 D25), R94 (docs/98 D15).
pub fn room_new_url_with(
    relay_url: &str,
    broadcast_id: &str,
    resume_token_hex: &str,
    label: &str,
    create_secret: &str,
    voice: bool,
    cameras: bool,
) -> Result<String, String> {
    if broadcast_id.is_empty() || resume_token_hex.is_empty() {
        return Err("a room can only be minted from a broadcast whose identity is known".into());
    }
    let mut url = parse_https(relay_url)?;
    url.set_path("/room/new");
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("broadcast", broadcast_id);
        q.append_pair("resume", resume_token_hex);
        if !label.is_empty() {
            q.append_pair("label", label);
        }
        if !create_secret.is_empty() {
            q.append_pair("create", create_secret);
        }
        if voice {
            q.append_pair("voice", "1");
        }
        if cameras {
            q.append_pair("cameras", "1");
        }
    }
    Ok(url.into())
}

/// Builds the call mint URL (R91, docs/95 D2): `/room/new?call=1`, with
/// the relay's `-room-create-secret` as `create=` and its
/// `-publish-secret` as `secret=` when set. A call needs no broadcast.
pub fn room_new_call_url(
    relay_url: &str,
    create_secret: &str,
    publish_secret: &str,
) -> Result<String, String> {
    room_new_call_url_with(relay_url, create_secret, publish_secret, false)
}

/// [`room_new_call_url`] that, with `ask`, mints a call that asks before
/// people join (`ask=1`, R97 docs/100 D1).
pub fn room_new_call_url_with(
    relay_url: &str,
    create_secret: &str,
    publish_secret: &str,
    ask: bool,
) -> Result<String, String> {
    let mut url = parse_https(relay_url)?;
    url.set_path("/room/new");
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("call", "1");
        if !create_secret.is_empty() {
            q.append_pair("create", create_secret);
        }
        if !publish_secret.is_empty() {
            q.append_pair("secret", publish_secret);
        }
        if ask {
            q.append_pair("ask", "1");
        }
    }
    Ok(url.into())
}

/// The sentence for a refused call mint (docs/95 §5.4): the relay answers
/// 404 without `-room-calls`, 429 at its call caps; the rest are a room
/// dial's.
pub fn call_dial_message(e: &StartError) -> String {
    match e.status {
        404 => "This server doesn't offer calls.".into(),
        429 => "This server has as many calls open as it allows. Try again in a moment.".into(),
        _ => room_dial_message(e),
    }
}

fn parse_https(relay_url: &str) -> Result<url::Url, String> {
    let url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    Ok(url)
}

/// The user-facing sentence for a refused room dial. The statuses are the
/// relay's (gawk-server/internal/transport/room.go); keep in step.
pub fn room_dial_message(e: &StartError) -> String {
    match e.status {
        403 => {
            "the relay refused the room: wrong attach key, creator token or create secret".into()
        }
        404 => "the relay knows no such room (or the broadcast to mint it from)".into(),
        409 => "this broadcast is already in another room".into(),
        429 => "the room is full, or the relay has no free room slot".into(),
        451 => "the relay operator has banned this address from rooms".into(),
        503 => "the relay's room store is unavailable — try again shortly".into(),
        _ => e.message.clone(),
    }
}

/// Whether a room dial's HTTP status means retrying can only fail again.
/// 429 (full / no slot) and 503 (store down) are transient; 0 is a bare
/// transport failure.
pub fn room_dial_terminal(status: u16) -> bool {
    matches!(status, 403 | 404 | 409 | 451)
}

/// The sentence for a participant a keeper removed (R97, docs/100 D13).
pub const ROOM_REMOVED_MESSAGE: &str = "You were removed from the call.";

/// The sentence for a room ending (RoomEvent.RoomEnding reason).
pub fn room_end_message(reason: Option<u8>) -> String {
    match reason {
        Some(wire::ROOM_END_REASON_EMPTY) => "the room ended: it stayed empty".into(),
        Some(wire::ROOM_END_REASON_CREATOR) => "the room's creator ended it".into(),
        Some(wire::ROOM_END_REASON_OPERATOR) => "the relay operator ended the room".into(),
        _ => "the room ended".into(),
    }
}

/// The sentence for an attachment removal (RoomEvent.AttachmentRemoved
/// reason).
pub fn detach_message(reason: u8) -> String {
    match reason {
        wire::ROOM_DETACH_REASON_PUBLISHER => "you detached this broadcast".into(),
        wire::ROOM_DETACH_REASON_CREATOR => "the room's creator detached this broadcast".into(),
        wire::ROOM_DETACH_REASON_EXPIRED => "the broadcast expired".into(),
        wire::ROOM_DETACH_REASON_ROOM_END => "the room ended".into(),
        wire::ROOM_DETACH_REASON_REMOVED => "removed from the call".into(),
        other => format!("detached (reason {other})"),
    }
}

/// The sentence for a CommandRejected reason.
pub fn reject_message(reason: u8) -> String {
    match reason {
        wire::ROOM_REJECT_LIMIT => "the room has no free broadcast slot".into(),
        wire::ROOM_REJECT_BAD_PROOF => "the resume token did not verify".into(),
        wire::ROOM_REJECT_NOT_FOUND => "the broadcast is unknown to the relay".into(),
        wire::ROOM_REJECT_FORBIDDEN => "not allowed (missing attach key or creator grant)".into(),
        wire::ROOM_REJECT_ALREADY_ATTACHED => "this broadcast is already in another room".into(),
        wire::ROOM_REJECT_UNSUPPORTED => "the relay does not support this command".into(),
        wire::ROOM_REJECT_UNAVAILABLE => "the relay's room store is unavailable".into(),
        wire::ROOM_REJECT_GONE => "already answered, or they have left".into(),
        other => format!("rejected (reason {other})"),
    }
}

// --- hex + bounds --------------------------------------------------------

pub fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Decodes a hex string (either case); `None` for odd length or non-hex.
pub fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.is_ascii() {
        return None;
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok())
        .collect()
}

/// Truncates to at most `max` bytes on a char boundary — the wire bounds
/// nicknames and labels in BYTES, and a user typing past the bound must get
/// a shorter name, not a rejected hello.
pub fn truncate_utf8(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

// --- framing ---------------------------------------------------------------

/// Frames one message as a record; the message is built by the caller
/// through the wire crate's `append_room_*`.
fn frame(msg: &[u8]) -> Result<Vec<u8>, String> {
    let mut rec = Vec::with_capacity(msg.len() + wire::ROOM_RECORD_HEADER_SIZE);
    wire::append_room_record(&mut rec, msg).map_err(|e| e.to_string())?;
    Ok(rec)
}

pub(crate) fn hello_record(nickname: &str) -> Result<Vec<u8>, String> {
    hello_record_with(nickname, 0)
}

pub(crate) fn hello_record_with(nickname: &str, want_caps: u8) -> Result<Vec<u8>, String> {
    let mut msg = Vec::new();
    wire::append_room_hello(
        &mut msg,
        &wire::RoomHello {
            protocol: wire::ROOM_PROTOCOL_VERSION,
            client_kind: wire::ROOM_CLIENT_NATIVE,
            want_caps,
            nickname: truncate_utf8(nickname, wire::MAX_ROOM_NICKNAME_LEN),
        },
    )
    .map_err(|e| e.to_string())?;
    frame(&msg)
}

pub(crate) fn command_record(c: &wire::RoomCommand<'_>) -> Result<Vec<u8>, String> {
    let mut msg = Vec::new();
    wire::append_room_command(&mut msg, c).map_err(|e| e.to_string())?;
    frame(&msg)
}

/// Reads one framed message (Version ‖ Type ‖ payload) from the stream. The
/// length prefix is validated before anything is allocated.
pub(crate) async fn read_record(conn: &dyn RoomConn) -> Result<Vec<u8>, String> {
    let hdr = conn.read(wire::ROOM_RECORD_HEADER_SIZE).await?;
    let n = wire::parse_room_record_length(&hdr).map_err(|e| e.to_string())?;
    conn.read(n).await
}

// --- the session -----------------------------------------------------------

pub(crate) struct RoomCtx {
    pub cfg: RoomConfig,
    pub dialer: Arc<dyn RoomDialer>,
    pub identity: watch::Receiver<Option<Identity>>,
    pub events: mpsc::UnboundedSender<EngineEvent>,
    pub stop: watch::Receiver<bool>,
    pub requests: mpsc::UnboundedReceiver<RoomRequest>,
    /// Hellos with a refusable capability bit (camera, R97's ask) that
    /// died, with no close code, before a RoomState (docs/93 D3 b: the
    /// second one drops the newest bit).
    pub cap_refusals: u8,
    /// R97 (docs/100 D21): where a desktop companion's terminal share end
    /// goes, so the publish session ends the broadcast too. `None` for a
    /// session with no broadcast of its own to end.
    pub share_ended: Option<mpsc::UnboundedSender<ShareEndReason>>,
}

enum Serve {
    /// The shell stopped the session; nothing to say.
    Stopped,
    /// We detached and left, or the room ended: already reported.
    Done,
    /// The control session died for a reason worth reconnecting.
    Lost,
    /// R94 (docs/93 D3 b): the relay refused the hello's camera bit before
    /// any RoomState; the bit is dropped and the room dialed again at once.
    /// R97 (docs/100 D11): the same for the ask bit.
    Refused,
    /// R97 (docs/100 D21): a desktop companion's share ended for good
    /// (RoomEventShareEnded, close 4022). Never reconnected.
    ShareEnded(ShareEndReason),
}

/// Runs one room session to completion: the first dial (a mint waits for
/// the publish identity), then serve / reconnect until the room ends, the
/// shell detaches, or the session is stopped.
pub(crate) async fn run_room(mut ctx: RoomCtx) {
    let minted = ctx.cfg.code.is_empty();
    let call = minted && ctx.cfg.mint_call;
    let url = if call {
        room_new_call_url_with(
            &ctx.cfg.relay_url,
            &ctx.cfg.create_secret,
            &ctx.cfg.publish_secret,
            ctx.cfg.mint_ask,
        )
    } else if minted {
        let Some(id) = wait_identity(&mut ctx).await else {
            return;
        };
        room_new_url_with(
            &ctx.cfg.relay_url,
            &id.broadcast_id,
            &hex_encode(&id.resume_token),
            truncate_utf8(&ctx.cfg.nickname, wire::MAX_ROOM_LABEL_LEN),
            &ctx.cfg.create_secret,
            ctx.cfg.mint_voice,
            ctx.cfg.mint_cameras,
        )
    } else {
        join_url(&ctx.cfg)
    };
    let url = match url {
        Ok(u) => u,
        Err(e) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded { reason: e });
            return;
        }
    };
    let mut conn = match ctx.dialer.dial(&url).await {
        Ok(c) => c,
        Err(e) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded {
                reason: if call {
                    call_dial_message(&e)
                } else {
                    room_dial_message(&e)
                },
            });
            return;
        }
    };
    loop {
        match serve_room(&mut ctx, conn.clone()).await {
            Serve::Stopped | Serve::Done => return,
            Serve::ShareEnded(reason) => {
                let _ = ctx.events.send(EngineEvent::RoomShareEnded { reason });
                if let Some(tx) = &ctx.share_ended {
                    let _ = tx.send(reason);
                }
                return;
            }
            Serve::Lost => {}
            Serve::Refused => {
                // docs/93 D3 b: a relay older than R89 refused the camera
                // bit (or, R97, one older than R97 the ask bit). Dial again
                // at once without it (a mint's room exists now, so the
                // redial is a join).
                // A failed redial falls through to the reconnect ladder.
                if let Ok(next) = ctx
                    .dialer
                    .dial(&join_url(&ctx.cfg).unwrap_or_default())
                    .await
                {
                    conn = next;
                    continue;
                }
            }
        }
        match reconnect(&mut ctx).await {
            Ok(next) => conn = next,
            Err(None) => return,
            // Review of #965 (finding 5): still holding the ticket means
            // the companion key never arrived, and the relay spent the
            // ticket at its pre-upgrade gate, so no redial can rejoin. The
            // share is over: end it like ShareEnded, so the publish session
            // ends the broadcast instead of leaving it outside the call.
            Err(Some(_)) if ctx.cfg.share_ticket.is_some() => {
                let reason = ShareEndReason::Lost;
                let _ = ctx.events.send(EngineEvent::RoomShareEnded { reason });
                if let Some(tx) = &ctx.share_ended {
                    let _ = tx.send(reason);
                }
                return;
            }
            Err(Some(reason)) => {
                let _ = ctx.events.send(EngineEvent::RoomEnded { reason });
                return;
            }
        }
    }
}

/// A room session for a viewer that never broadcasts (R65, the iOS room
/// view, docs/67 D21): it joins `cfg.code`, reports the roster as
/// [`EngineEvent::RoomState`] (and the other room events) on `events`,
/// reconnects like a broadcaster's room session, and never attaches,
/// because no publish identity ever arrives. Runs until `stop` turns true,
/// the room ends, or a reconnect gives up.
pub async fn watch_room(
    cfg: RoomConfig,
    dialer: Arc<dyn RoomDialer>,
    events: mpsc::UnboundedSender<EngineEvent>,
    stop: watch::Receiver<bool>,
) {
    // Held for the whole session: a closed request channel reads as
    // "stopped".
    let (_requests_tx, requests) = mpsc::unbounded_channel();
    watch_room_with_requests(cfg, dialer, events, stop, requests).await;
}

/// [`watch_room`] taking the shell's requests (R68, docs/70 D20): a viewer
/// renames itself with [`RoomRequest::SetNickname`], which needs no
/// publish identity. The caller keeps the requests' sender for the whole
/// session, because a closed request channel reads as "stopped". A viewer
/// owns no attachment, so the other requests do nothing useful here.
pub async fn watch_room_with_requests(
    cfg: RoomConfig,
    dialer: Arc<dyn RoomDialer>,
    events: mpsc::UnboundedSender<EngineEvent>,
    stop: watch::Receiver<bool>,
    requests: mpsc::UnboundedReceiver<RoomRequest>,
) {
    // Held for the whole session: a closed identity channel reads as
    // "stopped".
    let (_identity_tx, identity) = watch::channel(None);
    watch_room_with_identity(cfg, dialer, events, stop, requests, identity).await;
}

/// [`watch_room_with_requests`] with a publish identity the caller feeds
/// (R94, docs/98; the web's in-call Share screen, docs/93 D18): while it
/// holds one, the session attaches that broadcast (labelled with the
/// nickname, again on each new generation, and after every reconnect);
/// when it turns back to `None`, the session detaches it and stays in the
/// room. The caller keeps the identity's sender for the whole session, as
/// a closed channel reads as "stopped".
pub async fn watch_room_with_identity(
    cfg: RoomConfig,
    dialer: Arc<dyn RoomDialer>,
    events: mpsc::UnboundedSender<EngineEvent>,
    stop: watch::Receiver<bool>,
    requests: mpsc::UnboundedReceiver<RoomRequest>,
    identity: watch::Receiver<Option<Identity>>,
) {
    run_room(RoomCtx {
        cfg,
        dialer,
        identity,
        events,
        stop,
        requests,
        cap_refusals: 0,
        share_ended: None,
    })
    .await;
}

/// Waits for the publish identity (announce + token). `None` = stopped.
async fn wait_identity(ctx: &mut RoomCtx) -> Option<Identity> {
    loop {
        if let Some(id) = ctx.identity.borrow().clone() {
            return Some(id);
        }
        tokio::select! {
            changed = ctx.identity.changed() => {
                if changed.is_err() {
                    return None;
                }
            }
            changed = ctx.stop.changed() => {
                if changed.is_err() || *ctx.stop.borrow() {
                    return None;
                }
            }
        }
    }
}

/// Per-connection state. Reset on every (re)connect: the relay's view of
/// who attached is per control session.
struct Local {
    summary: RoomSummary,
    joined: bool,
    last_seq: Option<u32>,
    /// The identity generation the attach was sent for on THIS connection.
    attached_gen: Option<u64>,
    /// The broadcast that attach named: what a withdrawn identity detaches
    /// (R94, a screen shared from the call and stopped).
    attached_id: Option<String>,
    /// Whether the room currently lists our broadcast.
    ours_listed: bool,
    leaving: bool,
    ending_reason: Option<u8>,
    /// The name this connection's hello carried. A rename served before
    /// the first snapshot is owed to the relay once joined.
    hello_nickname: String,
    /// R97 (docs/100 D13): a keeper removed this participant; whatever the
    /// session's close says, it does not reconnect.
    removed: bool,
}

async fn serve_room(ctx: &mut RoomCtx, conn: Arc<dyn RoomConn>) -> Serve {
    let hello = match hello_record_with(&ctx.cfg.nickname, ctx.cfg.want_caps) {
        Ok(h) => h,
        Err(e) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded { reason: e });
            return Serve::Done;
        }
    };
    if conn.write(&hello).await.is_err() {
        return Serve::Lost;
    }

    // A detached reader: `read` is exact and a select! that dropped a
    // half-done read would lose bytes, so records arrive through a channel.
    let (rec_tx, mut rec_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let reader = {
        let conn = conn.clone();
        tokio::spawn(async move {
            while let Ok(rec) = read_record(conn.as_ref()).await {
                if rec_tx.send(rec).is_err() {
                    return;
                }
            }
        })
    };
    // R74: only a participant that follows offers takes them; R100: every
    // session reads the relay's identity (docs/103 D3).
    let server_streams = tokio::spawn(read_server_streams(
        conn.clone(),
        ctx.events.clone(),
        ctx.cfg.follow_offers,
    ));

    let mut local = Local {
        summary: RoomSummary::default(),
        joined: false,
        last_seq: None,
        attached_gen: None,
        attached_id: None,
        ours_listed: false,
        leaving: false,
        ending_reason: None,
        hello_nickname: ctx.cfg.nickname.clone(),
        removed: false,
    };
    let leave_timer = tokio::time::sleep(Duration::from_secs(3600));
    tokio::pin!(leave_timer);

    let end = loop {
        tokio::select! {
            rec = rec_rx.recv() => {
                let Some(rec) = rec else {
                    break Serve::Lost;
                };
                match handle_record(ctx, conn.as_ref(), &mut local, &rec).await {
                    Ok(Some(done)) => break done,
                    Ok(None) => {}
                    Err(()) => break Serve::Lost,
                }
            }
            changed = ctx.stop.changed() => {
                if changed.is_err() || *ctx.stop.borrow() {
                    break Serve::Stopped;
                }
            }
            changed = ctx.identity.changed() => {
                if changed.is_err() {
                    break Serve::Stopped;
                }
                if maybe_attach(ctx, conn.as_ref(), &mut local).await.is_err() {
                    break Serve::Lost;
                }
                if maybe_withdraw(ctx, conn.as_ref(), &mut local).await.is_err() {
                    break Serve::Lost;
                }
            }
            req = ctx.requests.recv() => {
                match req {
                    Some(RoomRequest::Detach) => {
                        if local.leaving {
                            continue;
                        }
                        local.leaving = true;
                        let ours = ctx.identity.borrow().clone();
                        match ours {
                            Some(id) if local.ours_listed => {
                                let rec = command_record(&wire::RoomCommand {
                                    kind: wire::ROOM_COMMAND_DETACH,
                                    broadcast_id: id.broadcast_id,
                                    ..wire::RoomCommand::default()
                                });
                                let written = match rec {
                                    Ok(rec) => conn.write(&rec).await.is_ok(),
                                    Err(_) => false,
                                };
                                if !written {
                                    break Serve::Lost;
                                }
                                // Wait (bounded) for the relay's
                                // AttachmentRemoved so the detach is on the
                                // wire before we hang up.
                                leave_timer
                                    .as_mut()
                                    .reset(tokio::time::Instant::now() + Duration::from_secs(3));
                            }
                            _ => {
                                let _ = ctx.events.send(EngineEvent::RoomDetached {
                                    reason: "you left the room".into(),
                                    by_creator: false,
                                });
                                break Serve::Done;
                            }
                        }
                    }
                    Some(RoomRequest::SetNickname(nick)) => {
                        if set_nickname(ctx, conn.as_ref(), &mut local, nick).await.is_err() {
                            break Serve::Lost;
                        }
                    }
                    Some(RoomRequest::Remove(broadcast_id)) => {
                        let rec = command_record(&wire::RoomCommand {
                            kind: wire::ROOM_COMMAND_DETACH,
                            broadcast_id,
                            ..wire::RoomCommand::default()
                        });
                        let written = match rec {
                            Ok(rec) => conn.write(&rec).await.is_ok(),
                            Err(_) => false,
                        };
                        if !written {
                            break Serve::Lost;
                        }
                    }
                    Some(RoomRequest::EndRoom) => {
                        let rec = command_record(&wire::RoomCommand {
                            kind: wire::ROOM_COMMAND_END_ROOM,
                            ..wire::RoomCommand::default()
                        });
                        let written = match rec {
                            Ok(rec) => conn.write(&rec).await.is_ok(),
                            Err(_) => false,
                        };
                        if !written {
                            break Serve::Lost;
                        }
                    }
                    Some(call) => {
                        if write_call_request(conn.as_ref(), call).await.is_err() {
                            break Serve::Lost;
                        }
                    }
                    None => break Serve::Stopped,
                }
            }
            _ = &mut leave_timer, if local.leaving => {
                let _ = ctx.events.send(EngineEvent::RoomDetached {
                    reason: "you left the room".into(),
                    by_creator: false,
                });
                break Serve::Done;
            }
        }
    };
    reader.abort();
    server_streams.abort();

    let Serve::Lost = end else { return end };
    if local.removed {
        // R97 (docs/100 D13): the Removed record came first; however the
        // session then died, the link alone does not bring them back.
        let _ = ctx.events.send(EngineEvent::RoomEnded {
            reason: ROOM_REMOVED_MESSAGE.into(),
        });
        return Serve::Done;
    }
    let close = conn.closed().await;
    let refusable = ctx.cfg.want_caps & (wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK);
    if refusable != 0 && !local.joined {
        // A relay older than R89 refuses the camera bit before any
        // RoomState, and one older than R97 the ask bit: with a 400, or by
        // dropping the session. Every other code (4007, the post-upgrade
        // 404) means what it always means. The newest bit goes first, so a
        // relay that knows cameras but not Ask to join keeps its cameras.
        let newest = if refusable & wire::ROOM_CAP_ASK != 0 {
            wire::ROOM_CAP_ASK
        } else {
            wire::ROOM_CAP_CAMERA
        };
        match close {
            SessionClose::Code(400) => {
                ctx.cfg.want_caps &= !newest;
                ctx.cap_refusals = 0;
                return Serve::Refused;
            }
            SessionClose::Code(_) => {}
            _ => {
                ctx.cap_refusals += 1;
                if ctx.cap_refusals >= 2 {
                    ctx.cfg.want_caps &= !newest;
                    ctx.cap_refusals = 0;
                    return Serve::Refused;
                }
                return Serve::Lost;
            }
        }
    }
    match close {
        // R97 (docs/100 D13): removed by a keeper; terminal.
        SessionClose::Code(wire::CLOSE_CODE_ROOM_REMOVED) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded {
                reason: ROOM_REMOVED_MESSAGE.into(),
            });
            Serve::Done
        }
        // R97 (docs/100 D21): a companion's share ended without the record
        // reaching us first; terminal.
        SessionClose::Code(wire::CLOSE_CODE_ROOM_SHARE_ENDED) => {
            Serve::ShareEnded(ShareEndReason::Unknown)
        }
        SessionClose::Code(wire::CLOSE_CODE_ROOM_ENDED) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded {
                reason: room_end_message(local.ending_reason),
            });
            Serve::Done
        }
        // Post-upgrade refusals (400 malformed, 404 ended meanwhile):
        // a redial would only collect the same answer.
        SessionClose::Code(code @ (400 | 404)) => {
            let _ = ctx.events.send(EngineEvent::RoomEnded {
                reason: format!("the relay closed the room session (code {code})"),
            });
            Serve::Done
        }
        _ => Serve::Lost,
    }
}

/// Writes one of the call requests (R94, docs/98 D9). `Err` = the write
/// failed (the connection is gone). The relay answers each on the stream.
async fn write_call_request(conn: &dyn RoomConn, req: RoomRequest) -> Result<(), ()> {
    let rec = match &req {
        RoomRequest::VoiceJoin => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_VOICE_JOIN,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::CameraStart => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_CAMERA_START,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::CameraStop => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_CAMERA_STOP,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::CameraWatch => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_CAMERA_WATCH,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::CameraAttach {
            broadcast_id,
            resume_token,
            nonce,
        } => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_CAMERA_ATTACH,
            broadcast_id: broadcast_id.clone(),
            resume_token,
            camera_nonce: nonce,
            ..wire::RoomCommand::default()
        }),
        // R97 (docs/100 D12).
        RoomRequest::Admit(knock_id) => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_ADMIT,
            knock_id: *knock_id,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::Decline(knock_id) => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_DECLINE,
            knock_id: *knock_id,
            ..wire::RoomCommand::default()
        }),
        RoomRequest::SetAskToJoin(on) => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_SET_ASK_TO_JOIN,
            ask_flags: if *on { wire::ROOM_ASK_FLAG_ON } else { 0 },
            ..wire::RoomCommand::default()
        }),
        RoomRequest::RemoveParticipant(id) => command_record(&wire::RoomCommand {
            kind: wire::ROOM_COMMAND_REMOVE,
            participant_id: *id,
            ..wire::RoomCommand::default()
        }),
        // R100 (docs/103 D4).
        RoomRequest::Report {
            report_id,
            category,
            target,
            note,
        } => {
            let mut t = wire::ReportTarget::default();
            match target {
                ReportTarget::Stream(id) => {
                    t.kind = wire::REPORT_TARGET_STREAM;
                    t.broadcast_id = id.clone();
                }
                ReportTarget::Person(id) => {
                    t.kind = wire::REPORT_TARGET_PERSON;
                    t.participant_id = *id;
                }
                ReportTarget::VoiceUser { session, name } => {
                    t.kind = wire::REPORT_TARGET_VOICE_USER;
                    t.voice_session = *session;
                    t.voice_name = name;
                }
            }
            command_record(&wire::RoomCommand {
                kind: wire::ROOM_COMMAND_REPORT,
                report_id: *report_id,
                report: wire::Report {
                    category: *category,
                    note,
                },
                report_target: t,
                ..wire::RoomCommand::default()
            })
        }
        _ => return Ok(()),
    };
    // A command the wire refuses to build (a malformed attach) is dropped,
    // not a lost connection.
    let Ok(rec) = rec else { return Ok(()) };
    conn.write(&rec).await.map_err(|_| ())
}

/// Sends Attach once the room is joined and the identity is complete, and
/// again whenever the identity generation moves (a publish resume). `Err`
/// = the write failed (the connection is gone).
async fn maybe_attach(ctx: &RoomCtx, conn: &dyn RoomConn, local: &mut Local) -> Result<(), ()> {
    if !local.joined {
        return Ok(());
    }
    let Some(id) = ctx.identity.borrow().clone() else {
        return Ok(());
    };
    if local.attached_gen == Some(id.generation) {
        return Ok(());
    }
    let rec = command_record(&wire::RoomCommand {
        kind: wire::ROOM_COMMAND_ATTACH,
        broadcast_id: id.broadcast_id.clone(),
        resume_token: &id.resume_token,
        label: truncate_utf8(&ctx.cfg.nickname, wire::MAX_ROOM_LABEL_LEN),
        ..wire::RoomCommand::default()
    })
    .map_err(|_| ())?;
    conn.write(&rec).await.map_err(|_| ())?;
    local.attached_gen = Some(id.generation);
    local.attached_id = Some(id.broadcast_id);
    Ok(())
}

/// R94 (docs/98): the identity was withdrawn — a viewer stopped sharing its
/// screen into the room — so the broadcast this connection attached is
/// detached, and the session stays in the room. A broadcaster's identity
/// is never withdrawn, so this never runs for one. `Err` = a write failed.
async fn maybe_withdraw(ctx: &RoomCtx, conn: &dyn RoomConn, local: &mut Local) -> Result<(), ()> {
    if ctx.identity.borrow().is_some() {
        return Ok(());
    }
    local.attached_gen = None;
    local.ours_listed = false;
    let Some(id) = local.attached_id.take() else {
        return Ok(());
    };
    let rec = command_record(&wire::RoomCommand {
        kind: wire::ROOM_COMMAND_DETACH,
        broadcast_id: id,
        ..wire::RoomCommand::default()
    })
    .map_err(|_| ())?;
    conn.write(&rec).await.map_err(|_| ())
}

/// Applies a live rename: the config (every later hello and mint), the
/// SetNickname command, and — when our broadcast is listed and identified —
/// an idempotent Attach so the relay refreshes the tile label. `Err` = a
/// write failed.
async fn set_nickname(
    ctx: &mut RoomCtx,
    conn: &dyn RoomConn,
    local: &mut Local,
    nickname: String,
) -> Result<(), ()> {
    ctx.cfg.nickname = nickname;
    // R97 (docs/100 D20): a companion's name and label are its owner's;
    // the relay refuses SetNickname from one.
    if !local.joined || ctx.cfg.is_companion() {
        // Sent on the join (handle_record), and by every later hello.
        return Ok(());
    }
    write_set_nickname(ctx, conn).await?;
    if local.ours_listed {
        local.attached_gen = None;
        maybe_attach(ctx, conn, local).await?;
    }
    Ok(())
}

/// Writes SetNickname with the configured name. `Err` = the write failed.
async fn write_set_nickname(ctx: &RoomCtx, conn: &dyn RoomConn) -> Result<(), ()> {
    let rec = command_record(&wire::RoomCommand {
        kind: wire::ROOM_COMMAND_SET_NICKNAME,
        nickname: truncate_utf8(&ctx.cfg.nickname, wire::MAX_ROOM_NICKNAME_LEN),
        ..wire::RoomCommand::default()
    })
    .map_err(|_| ())?;
    conn.write(&rec).await.map_err(|_| ())
}

/// Dispatches one record. `Ok(Some(_))` ends the connection's serve loop;
/// `Err` = a write failed.
async fn handle_record(
    ctx: &mut RoomCtx,
    conn: &dyn RoomConn,
    local: &mut Local,
    rec: &[u8],
) -> Result<Option<Serve>, ()> {
    let Ok((_, t)) = wire::peek_type(rec) else {
        return Ok(None);
    };
    match t {
        wire::TYPE_ROOM_STATE => {
            let Ok(s) = wire::parse_room_state(rec) else {
                return Ok(None);
            };
            if !s.creator_token.is_empty() {
                // The first snapshot after a mint: the grant that lets this
                // session rejoin as creator, and the code viewers join by.
                ctx.cfg.creator_token_hex = hex_encode(s.creator_token);
                let _ = ctx.events.send(EngineEvent::RoomCreated {
                    code: s.code.to_owned(),
                    creator_token_hex: ctx.cfg.creator_token_hex.clone(),
                });
            }
            ctx.cfg.code = s.code.to_owned();
            let prev = std::mem::take(&mut local.summary);
            local.summary = RoomSummary::from_state(&s);
            local.summary.keep_call(&prev);
            // R97: a companion the relay confirmed (it sent a key) stays one
            // across snapshots and reconnects.
            local.summary.companion = !ctx.cfg.companion_key_hex.is_empty();
            // The relay answered a hello with the camera bit: it knows it.
            ctx.cap_refusals = 0;
            local.last_seq = Some(s.seq);
            let joining = !local.joined;
            local.joined = true;
            if joining && ctx.cfg.nickname != local.hello_nickname && !ctx.cfg.is_companion() {
                // Renamed between the hello and this snapshot: the hello
                // said the old name.
                write_set_nickname(ctx, conn).await?;
            }
            let id = ctx.identity.borrow().clone();
            local.ours_listed = id
                .as_ref()
                .is_some_and(|i| local.summary.has(&i.broadcast_id));
            // Every snapshot re-proves the attach — a resync or reconnect
            // replaced state, and a mint's first snapshot lists us without
            // an owner participant (the relay attaches on the minter's
            // behalf; the idempotent Attach that follows claims ownership,
            // which is what flags us streaming and lets us detach as the
            // publisher).
            local.attached_gen = None;
            let _ = ctx
                .events
                .send(EngineEvent::RoomState(local.summary.clone()));
            maybe_attach(ctx, conn, local).await?;
            Ok(None)
        }
        wire::TYPE_ROOM_EVENT => {
            let (seq, ev) = match wire::parse_room_event(rec) {
                Ok(e) => (e.seq, Some(e)),
                // A reserved (chat/voice) kind: skipped, but it still
                // occupies a sequence number.
                Err(wire::WireError::UnknownRoomKind { seq, .. }) => (seq, None),
                Err(_) => return Ok(None),
            };
            // Gap detection (docs/44 §4.6): CommandRejected and the voice
            // events (R79's VoiceTicket and VoiceRosterUpdated, R91's
            // VoicePrivacy and VoiceListening) carry the current seq without
            // advancing it, so they never read as a gap.
            if let Some(last) = local.last_seq
                && seq > last.wrapping_add(1)
            {
                let rec = command_record(&wire::RoomCommand {
                    kind: wire::ROOM_COMMAND_RESYNC,
                    ..wire::RoomCommand::default()
                })
                .map_err(|_| ())?;
                conn.write(&rec).await.map_err(|_| ())?;
            }
            local.last_seq = Some(local.last_seq.map_or(seq, |l| l.max(seq)));
            let Some(ev) = ev else {
                return Ok(None);
            };
            handle_event(ctx, local, &ev)
        }
        _ => Ok(None),
    }
}

fn handle_event(
    ctx: &mut RoomCtx,
    local: &mut Local,
    ev: &wire::RoomEvent<'_>,
) -> Result<Option<Serve>, ()> {
    let our_id = ctx
        .identity
        .borrow()
        .as_ref()
        .map(|i| i.broadcast_id.clone());
    let is_ours = |id: &str| our_id.as_deref() == Some(id);
    match ev.kind {
        wire::ROOM_EVENT_PARTICIPANT_JOINED | wire::ROOM_EVENT_PARTICIPANT_UPDATED => {
            local.summary.upsert_person(person(&ev.participant));
        }
        wire::ROOM_EVENT_PARTICIPANT_LEFT => {
            local.summary.remove_person(ev.participant.id);
        }
        wire::ROOM_EVENT_ATTACHMENT_ADDED | wire::ROOM_EVENT_ATTACHMENT_UPDATED => {
            let ours = is_ours(&ev.attachment.broadcast_id);
            local.summary.upsert(attachment_info(&ev.attachment));
            if ours && !local.ours_listed {
                local.ours_listed = true;
                let _ = ctx.events.send(EngineEvent::RoomAttached);
            }
        }
        wire::ROOM_EVENT_ATTACHMENT_REMOVED => {
            let ours = is_ours(&ev.attachment.broadcast_id);
            local.summary.remove(&ev.attachment.broadcast_id);
            if ours {
                local.ours_listed = false;
                local.attached_gen = None;
                let _ = ctx.events.send(EngineEvent::RoomDetached {
                    reason: detach_message(ev.reason),
                    by_creator: ev.reason == wire::ROOM_DETACH_REASON_CREATOR,
                });
                if local.leaving {
                    return Ok(Some(Serve::Done));
                }
            }
        }
        wire::ROOM_EVENT_ROOM_ENDING => {
            local.ending_reason = Some(ev.reason);
            return Ok(None);
        }
        // R100 (docs/103 D4): out of sequence, to the reporter only.
        wire::ROOM_EVENT_REPORT_ACK => {
            let _ = ctx
                .events
                .send(EngineEvent::RoomCall(RoomCallEvent::ReportAck {
                    report_id: ev.report_id,
                }));
            return Ok(None);
        }
        wire::ROOM_EVENT_COMMAND_REJECTED if is_call_command(ev.command) => {
            let _ = ctx
                .events
                .send(EngineEvent::RoomCall(RoomCallEvent::Rejected {
                    command: ev.command,
                    reason: ev.reason,
                    message: ev.message.to_owned(),
                }));
            return Ok(None);
        }
        wire::ROOM_EVENT_COMMAND_REJECTED => {
            let _ = ctx.events.send(EngineEvent::RoomRejected {
                reason: reject_message(ev.reason),
                message: ev.message.to_owned(),
            });
            if local.leaving && ev.command == wire::ROOM_COMMAND_DETACH {
                return Ok(Some(Serve::Done));
            }
            return Ok(None);
        }
        // R79 voice (docs/80 OD11): a session that did not ask for
        // ROOM_CAP_VOICE (the desktop broadcasters) is sent neither event;
        // should one arrive, it is skipped and changes nothing. R94
        // (docs/98 D9): one that asked keeps the roster and hands the
        // ticket to its shell.
        wire::ROOM_EVENT_VOICE_TICKET | wire::ROOM_EVENT_VOICE_ROSTER_UPDATED
            if ctx.cfg.want_caps & wire::ROOM_CAP_VOICE == 0 =>
        {
            return Ok(None);
        }
        wire::ROOM_EVENT_VOICE_ROSTER_UPDATED => {
            local.summary.voice_available =
                ev.voice_flags & wire::ROOM_VOICE_ROSTER_FLAG_AVAILABLE != 0;
            local.summary.voice = ev
                .voice_roster
                .iter()
                .map(|e| VoiceUser {
                    session: e.session,
                    kind: e.kind,
                    participant_id: e.participant_id,
                    flags: e.flags,
                    name: e.name.to_owned(),
                })
                .collect();
        }
        wire::ROOM_EVENT_VOICE_TICKET => {
            let _ = ctx
                .events
                .send(EngineEvent::RoomCall(RoomCallEvent::VoiceTicket {
                    url: ev.voice_url.to_owned(),
                    ticket: ev.voice_ticket.to_vec(),
                }));
            return Ok(None);
        }
        // R91 (docs/95 D13, D16): sent only to participants that asked for
        // voice; a session that did not (the desktop broadcasters) skips
        // them, as it skips the roster.
        wire::ROOM_EVENT_VOICE_PRIVACY | wire::ROOM_EVENT_VOICE_LISTENING
            if ctx.cfg.want_caps & wire::ROOM_CAP_VOICE == 0 =>
        {
            return Ok(None);
        }
        wire::ROOM_EVENT_VOICE_PRIVACY => {
            local.summary.voice_private =
                ev.voice_privacy_flags & wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE != 0;
        }
        wire::ROOM_EVENT_VOICE_LISTENING => {
            local.summary.voice_listening = ev.voice_listening.clone();
        }
        // R89 cameras (docs/93 §7): the same. A session that never set
        // ROOM_CAP_CAMERA is sent none of the three events.
        wire::ROOM_EVENT_CAMERA_TICKET
        | wire::ROOM_EVENT_CAMERA_ROSTER_UPDATED
        | wire::ROOM_EVENT_CAMERA_VIEW_TICKET
            if ctx.cfg.want_caps & wire::ROOM_CAP_CAMERA == 0 =>
        {
            return Ok(None);
        }
        wire::ROOM_EVENT_CAMERA_ROSTER_UPDATED => {
            local.summary.cameras = ev.cameras.clone();
            local.summary.stream_owners = ev.stream_owners.clone();
        }
        // R100 (docs/103 D18): the same owner list, from every room, to
        // every session; what a person's block hides their streams by.
        wire::ROOM_EVENT_STREAM_OWNERS => {
            local.summary.stream_owners = ev.stream_owners.clone();
        }
        wire::ROOM_EVENT_CAMERA_TICKET => {
            let _ = ctx
                .events
                .send(EngineEvent::RoomCall(RoomCallEvent::CameraTicket {
                    nonce: ev.camera_nonce.to_vec(),
                    ticket: ev.camera_ticket.to_vec(),
                }));
            return Ok(None);
        }
        wire::ROOM_EVENT_CAMERA_VIEW_TICKET => {
            let _ = ctx
                .events
                .send(EngineEvent::RoomCall(RoomCallEvent::CameraViewTicket {
                    ttl_ms: ev.camera_view_ttl_millis,
                    ticket: ev.camera_view_ticket.to_vec(),
                }));
            return Ok(None);
        }
        // R97 (docs/100 D20): the desktop companion's key, right after its
        // RoomState. Kept in memory for the redials; the single-use ticket
        // is spent and never presented again. Only a companion keeps one.
        wire::ROOM_EVENT_COMPANION_KEY if ctx.cfg.is_companion() => {
            ctx.cfg.companion_key_hex = hex_encode(ev.companion_key);
            ctx.cfg.share_ticket = None;
            if local.summary.companion {
                return Ok(None);
            }
            local.summary.companion = true;
        }
        // R97 (docs/100 D21): the companion's share is over; 4022 follows.
        // Terminal from here, however the session then ends.
        wire::ROOM_EVENT_SHARE_ENDED if ctx.cfg.is_companion() => {
            return Ok(Some(Serve::ShareEnded(ShareEndReason::from_wire(
                ev.reason,
            ))));
        }
        // R97 (docs/100 D13): removed by a keeper; 4021 follows. Any session
        // can be removed, whatever it asked for.
        wire::ROOM_EVENT_REMOVED => {
            local.removed = true;
            let _ = ctx.events.send(EngineEvent::RoomAsk(RoomAskEvent::Removed));
            return Ok(None);
        }
        // R97 (docs/100 §5.5): a pass, kept for this session's own redials
        // whatever it asked for, and handed to a shell that asked for
        // ROOM_CAP_ASK to keep as the room grant.
        wire::ROOM_EVENT_PASS => {
            ctx.cfg.pass_hex = hex_encode(ev.pass);
            if ctx.cfg.want_caps & wire::ROOM_CAP_ASK != 0 {
                let _ = ctx
                    .events
                    .send(EngineEvent::RoomAsk(RoomAskEvent::Pass(ev.pass.to_vec())));
            }
            return Ok(None);
        }
        // R97 (docs/100 D10): the rest of Ask to join goes only to sessions
        // that asked for ROOM_CAP_ASK; any other skips it, as before.
        wire::ROOM_EVENT_KNOCK_QUEUE
        | wire::ROOM_EVENT_KNOCK_ANSWERED
        | wire::ROOM_EVENT_ASK_TO_JOIN
            if ctx.cfg.want_caps & wire::ROOM_CAP_ASK == 0 =>
        {
            return Ok(None);
        }
        wire::ROOM_EVENT_KNOCK_QUEUE => {
            local.summary.knocks = ev
                .knocks
                .iter()
                .map(|k| RoomKnocker {
                    knock_id: k.knock_id,
                    nickname: k.nickname.to_owned(),
                    waited_secs: k.waited,
                    asked_before: k.flags & wire::ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE != 0,
                })
                .collect();
        }
        wire::ROOM_EVENT_KNOCK_ANSWERED => {
            // The queue that follows drops the entry; until it does, the
            // answered knock is not drawn as waiting.
            local.summary.knocks.retain(|k| k.knock_id != ev.knock_id);
            if let Some(outcome) = KnockAnswer::from_wire(ev.knock_outcome) {
                let _ = ctx
                    .events
                    .send(EngineEvent::RoomAsk(RoomAskEvent::Answered {
                        knock_id: ev.knock_id,
                        outcome,
                        by: ev.knock_by,
                    }));
            }
        }
        wire::ROOM_EVENT_ASK_TO_JOIN => {
            local.summary.ask_to_join = ev.ask_flags & wire::ROOM_ASK_FLAG_ON != 0;
            local.summary.keeper = ev.ask_flags & wire::ROOM_ASK_FLAG_KEEPER != 0;
        }
        _ => return Ok(None),
    }
    let _ = ctx
        .events
        .send(EngineEvent::RoomState(local.summary.clone()));
    Ok(None)
}

/// Redials the room with the resume backoff until it works, the relay says
/// it never will, or the window closes. `Err(None)` = stopped.
async fn reconnect(ctx: &mut RoomCtx) -> Result<Arc<dyn RoomConn>, Option<String>> {
    let url = join_url(&ctx.cfg).map_err(Some)?;
    let mut backoff = ResumeBackoff::new();
    let deadline = tokio::time::Instant::now() + RESUME_WINDOW;
    let mut attempt: u32 = 0;
    loop {
        attempt += 1;
        if *ctx.stop.borrow() {
            return Err(None);
        }
        let _ = ctx.events.send(EngineEvent::RoomReconnecting { attempt });
        let delay = backoff.next_delay();
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            changed = ctx.stop.changed() => {
                if changed.is_err() || *ctx.stop.borrow() {
                    return Err(None);
                }
            }
        }
        match ctx.dialer.dial(&url).await {
            Ok(conn) => return Ok(conn),
            Err(e) => {
                if room_dial_terminal(e.status) || tokio::time::Instant::now() > deadline {
                    return Err(Some(format!(
                        "lost the room and could not rejoin: {}",
                        room_dial_message(&e)
                    )));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn room_urls_follow_the_relay_query_contract() {
        assert_eq!(
            room_url("https://api.gawk.ioio.fi:4433", "K7XQ2M", "", "").unwrap(),
            "https://api.gawk.ioio.fi:4433/room/K7XQ2M"
        );
        // A static slug with its attach key; a creator token rides too.
        assert_eq!(
            room_url(
                "https://relay.example:4433/",
                "lan-party",
                "k3y",
                "aa".repeat(16).as_str()
            )
            .unwrap(),
            format!(
                "https://relay.example:4433/room/lan-party?creator={}&attach=k3y",
                "aa".repeat(16)
            )
        );
        assert_eq!(
            room_new_url(
                "https://localhost:4433",
                "K7XQ2M",
                "deadbeef",
                "Juho's PC",
                ""
            )
            .unwrap(),
            "https://localhost:4433/room/new?broadcast=K7XQ2M&resume=deadbeef&label=Juho%27s+PC"
        );
        assert_eq!(
            room_new_url("https://localhost:4433", "K7XQ2M", "deadbeef", "", "cr3ate").unwrap(),
            "https://localhost:4433/room/new?broadcast=K7XQ2M&resume=deadbeef&create=cr3ate"
        );
        // https enforced like publish_url; a mint needs both halves of the
        // identity; a join needs a code.
        assert!(room_url("http://localhost:4433", "K7XQ2M", "", "").is_err());
        assert!(room_url("https://localhost:4433", "", "", "").is_err());
        // R94 (docs/98 D15): a room with voice and cameras.
        assert_eq!(
            room_new_url_with(
                "https://localhost:4433",
                "K7XQ2M",
                "deadbeef",
                "Sam",
                "",
                true,
                true
            )
            .unwrap(),
            "https://localhost:4433/room/new?broadcast=K7XQ2M&resume=deadbeef&label=Sam&voice=1&cameras=1"
        );
        assert!(room_new_url("http://localhost:4433", "K7XQ2M", "deadbeef", "", "").is_err());
        assert!(room_new_url("https://localhost:4433", "K7XQ2M", "", "", "").is_err());
        assert!(room_new_url("https://localhost:4433", "", "deadbeef", "", "").is_err());
    }

    #[test]
    fn hex_round_trips_and_rejects_junk() {
        assert_eq!(hex_encode(&[0xde, 0xad, 0x01]), "dead01");
        assert_eq!(hex_decode("DEAD01").unwrap(), vec![0xde, 0xad, 0x01]);
        assert_eq!(hex_decode("").unwrap(), Vec::<u8>::new());
        assert!(hex_decode("abc").is_none());
        assert!(hex_decode("zz").is_none());
        assert!(hex_decode("ää").is_none());
    }

    #[test]
    fn truncation_respects_char_boundaries() {
        assert_eq!(truncate_utf8("short", 32), "short");
        // 'ä' is two bytes: a cut inside it steps back.
        assert_eq!(truncate_utf8("aääa", 2), "a");
        assert_eq!(truncate_utf8("aääa", 3), "aä");
        assert_eq!(
            truncate_utf8(&"x".repeat(40), wire::MAX_ROOM_NICKNAME_LEN).len(),
            32
        );
    }

    // --- the session, against a scripted control stream -------------------

    use std::collections::VecDeque;
    use std::sync::Mutex;
    use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};

    /// One scripted control session: bytes to the client arrive in chunks
    /// (so `read` must assemble records), each client write is one record.
    struct FakeConn {
        inbox: tokio::sync::Mutex<(UnboundedReceiver<Vec<u8>>, Vec<u8>)>,
        outbox: UnboundedSender<Vec<u8>>,
        close: watch::Receiver<Option<SessionClose>>,
        /// Server-opened uni streams, one whole payload each.
        uni: tokio::sync::Mutex<UnboundedReceiver<Vec<u8>>>,
    }

    /// One scripted server uni stream.
    struct FakeStream(Vec<u8>);

    impl ServerStream for FakeStream {
        fn read_to_end(&mut self, limit: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            let r = if self.0.len() > limit {
                Err("too long".into())
            } else {
                Ok(std::mem::take(&mut self.0))
            };
            Box::pin(async move { r })
        }
    }

    impl RoomConn for FakeConn {
        fn write(&self, record: &[u8]) -> BoxFuture<'_, Result<(), String>> {
            let r = self
                .outbox
                .send(record.to_vec())
                .map_err(|_| "closed".to_string());
            Box::pin(async move { r })
        }
        fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            Box::pin(async move {
                let mut g = self.inbox.lock().await;
                while g.1.len() < n {
                    match g.0.recv().await {
                        Some(chunk) => g.1.extend_from_slice(&chunk),
                        None => return Err("closed".into()),
                    }
                }
                Ok(g.1.drain(..n).collect())
            })
        }
        fn closed(&self) -> BoxFuture<'_, SessionClose> {
            let mut rx = self.close.clone();
            Box::pin(async move {
                loop {
                    if let Some(c) = rx.borrow().clone() {
                        return c;
                    }
                    if rx.changed().await.is_err() {
                        return SessionClose::Abrupt("gone".into());
                    }
                }
            })
        }
        fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>> {
            Box::pin(async move {
                match self.uni.lock().await.recv().await {
                    Some(msg) => Ok(Box::new(FakeStream(msg)) as Box<dyn ServerStream>),
                    None => Err("closed".into()),
                }
            })
        }
    }

    /// The relay's end of one scripted session.
    struct RelayEnd {
        to_client: Option<UnboundedSender<Vec<u8>>>,
        from_client: UnboundedReceiver<Vec<u8>>,
        close: watch::Sender<Option<SessionClose>>,
        uni: UnboundedSender<Vec<u8>>,
    }

    impl RelayEnd {
        /// Opens a server uni stream carrying `msg`.
        fn send_uni(&self, msg: &[u8]) {
            self.uni.send(msg.to_vec()).unwrap();
        }
        fn send_msg(&self, msg: &[u8]) {
            let mut rec = Vec::new();
            wire::append_room_record(&mut rec, msg).unwrap();
            // Split across two chunks: the reader must assemble.
            let (a, b) = rec.split_at(rec.len() / 2);
            let tx = self.to_client.as_ref().unwrap();
            tx.send(a.to_vec()).unwrap();
            tx.send(b.to_vec()).unwrap();
        }
        fn send_state(&self, s: &wire::RoomState<'_>) {
            let mut msg = Vec::new();
            wire::append_room_state(&mut msg, s).unwrap();
            self.send_msg(&msg);
        }
        fn send_event(&self, e: &wire::RoomEvent<'_>) {
            let mut msg = Vec::new();
            wire::append_room_event(&mut msg, e).unwrap();
            self.send_msg(&msg);
        }
        /// The next record the client wrote, header stripped.
        async fn next(&mut self) -> Vec<u8> {
            let rec = tokio::time::timeout(Duration::from_secs(5), self.from_client.recv())
                .await
                .expect("client record")
                .expect("client stream open");
            let n = wire::parse_room_record_length(&rec[..2]).unwrap();
            assert_eq!(rec.len(), n + 2);
            rec[2..].to_vec()
        }
        async fn next_command(&mut self) -> wire::RoomCommand<'static> {
            let msg = self.next().await;
            let c = wire::parse_room_command(&msg).unwrap();
            wire::RoomCommand {
                kind: c.kind,
                broadcast_id: c.broadcast_id,
                resume_token: Box::leak(c.resume_token.to_vec().into_boxed_slice()),
                label: Box::leak(c.label.to_owned().into_boxed_str()),
                nickname: Box::leak(c.nickname.to_owned().into_boxed_str()),
                camera_nonce: Box::leak(c.camera_nonce.to_vec().into_boxed_slice()),
                knock_id: c.knock_id,
                ask_flags: c.ask_flags,
                participant_id: c.participant_id,
                claim_key: Box::leak(c.claim_key.to_vec().into_boxed_slice()),
                secret: Box::leak(c.secret.to_owned().into_boxed_str()),
                report_id: c.report_id,
                report: wire::Report {
                    category: c.report.category,
                    note: Box::leak(c.report.note.to_owned().into_boxed_str()),
                },
                report_target: wire::ReportTarget {
                    kind: c.report_target.kind,
                    broadcast_id: c.report_target.broadcast_id,
                    participant_id: c.report_target.participant_id,
                    voice_session: c.report_target.voice_session,
                    voice_name: Box::leak(c.report_target.voice_name.to_owned().into_boxed_str()),
                },
            }
        }
        /// Kills the session with the given cause.
        fn close(&mut self, cause: SessionClose) {
            let _ = self.close.send(Some(cause));
            self.to_client = None;
        }
    }

    fn scripted() -> (Arc<dyn RoomConn>, RelayEnd) {
        let (to_client, inbox) = mpsc::unbounded_channel();
        let (outbox, from_client) = mpsc::unbounded_channel();
        let (close_tx, close_rx) = watch::channel(None);
        let (uni_tx, uni_rx) = mpsc::unbounded_channel();
        let conn = Arc::new(FakeConn {
            inbox: tokio::sync::Mutex::new((inbox, Vec::new())),
            outbox,
            close: close_rx,
            uni: tokio::sync::Mutex::new(uni_rx),
        });
        (
            conn,
            RelayEnd {
                to_client: Some(to_client),
                from_client,
                close: close_tx,
                uni: uni_tx,
            },
        )
    }

    struct FakeDialer {
        conns: Mutex<VecDeque<Result<Arc<dyn RoomConn>, u16>>>,
        urls: Mutex<Vec<String>>,
    }

    impl RoomDialer for FakeDialer {
        fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn RoomConn>, StartError>> {
            self.urls.lock().unwrap().push(url.to_owned());
            let next = self.conns.lock().unwrap().pop_front();
            Box::pin(async move {
                match next {
                    Some(Ok(c)) => Ok(c),
                    Some(Err(status)) => Err(StartError {
                        status,
                        message: format!("status {status}"),
                    }),
                    None => Err(StartError {
                        status: 0,
                        message: "no scripted connection".into(),
                    }),
                }
            })
        }
    }

    struct Harness {
        identity: watch::Sender<Option<Identity>>,
        events: UnboundedReceiver<EngineEvent>,
        stop: watch::Sender<bool>,
        requests: UnboundedSender<RoomRequest>,
        dialer: Arc<FakeDialer>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Harness {
        fn start(cfg: RoomConfig, conns: Vec<Result<Arc<dyn RoomConn>, u16>>) -> Self {
            let (identity, identity_rx) = watch::channel(None);
            let (events_tx, events) = mpsc::unbounded_channel();
            let (stop, stop_rx) = watch::channel(false);
            let (requests, requests_rx) = mpsc::unbounded_channel();
            let dialer = Arc::new(FakeDialer {
                conns: Mutex::new(conns.into_iter().collect()),
                urls: Mutex::new(Vec::new()),
            });
            let task = tokio::spawn(run_room(RoomCtx {
                cfg,
                dialer: dialer.clone(),
                identity: identity_rx,
                events: events_tx,
                stop: stop_rx,
                requests: requests_rx,
                cap_refusals: 0,
                share_ended: None,
            }));
            Harness {
                identity,
                events,
                stop,
                requests,
                dialer,
                task,
            }
        }

        async fn event(&mut self) -> EngineEvent {
            tokio::time::timeout(Duration::from_secs(5), self.events.recv())
                .await
                .expect("an event")
                .expect("events open")
        }

        /// Skips RoomState summaries until something else arrives.
        async fn event_not_state(&mut self) -> EngineEvent {
            loop {
                match self.event().await {
                    EngineEvent::RoomState(_) => continue,
                    other => return other,
                }
            }
        }

        fn set_identity(&self, generation: u64) {
            self.identity
                .send(Some(Identity {
                    broadcast_id: "K7XQ2M".into(),
                    resume_token: vec![0xab; wire::RESUME_TOKEN_SIZE],
                    generation,
                }))
                .unwrap();
        }
    }

    fn join_cfg() -> RoomConfig {
        RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            code: "lan-party".into(),
            attach_secret: "k3y".into(),
            nickname: "Juho's PC".into(),
            ..RoomConfig::default()
        }
    }

    fn snapshot<'a>(seq: u32, attachments: Vec<wire::RoomAttachment<'a>>) -> wire::RoomState<'a> {
        wire::RoomState {
            flags: wire::ROOM_STATE_FLAG_ATTACH_OK,
            seq,
            your_id: 7,
            code: "lan-party",
            attachments,
            ..wire::RoomState::default()
        }
    }

    fn ours(live: bool) -> wire::RoomAttachment<'static> {
        wire::RoomAttachment {
            broadcast_id: "K7XQ2M".into(),
            label: "Juho's PC",
            live,
            viewer_count: 0,
        }
    }

    /// R65 (docs/67 D21): a viewer's room session joins, reports the
    /// roster, and never attaches, however long it runs.
    #[tokio::test]
    async fn watch_room_reports_the_roster_and_never_attaches() {
        let (conn, mut relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let cfg = RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            code: "lan-party".into(),
            ..RoomConfig::default()
        };
        let task = tokio::spawn(watch_room(cfg, dialer.clone(), events_tx, stop_rx));

        let hello = relay.next().await;
        assert!(wire::parse_room_hello(&hello).is_ok());
        assert_eq!(
            dialer.urls.lock().unwrap()[0],
            "https://relay.example:4433/room/lan-party"
        );
        relay.send_state(&snapshot(1, vec![ours(true)]));
        match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
            Ok(Some(EngineEvent::RoomState(s))) => {
                assert_eq!(s.attachments.len(), 1);
                assert_eq!(s.attachments[0].broadcast_id, "K7XQ2M");
            }
            other => panic!("{other:?}"),
        }
        // Nothing more is written: no identity, so no attach.
        assert!(
            tokio::time::timeout(Duration::from_millis(300), relay.from_client.recv())
                .await
                .is_err(),
            "a viewer's room session wrote a command"
        );
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stops")
            .unwrap();
    }

    fn offer_msg() -> Vec<u8> {
        let h = [7u8; 32];
        let mut msg = Vec::new();
        wire::append_local_relay_offer(
            &mut msg,
            &wire::LocalRelayOffer {
                handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab",
                name: "Assembly 2026",
                validity: 3600,
                candidates: vec![wire::LocalRelayCandidate {
                    url: "https://192.168.1.20:4433",
                    hashes: vec![&h],
                }],
            },
        )
        .unwrap();
        msg
    }

    fn info_msg() -> Vec<u8> {
        let mut msg = Vec::new();
        wire::append_local_relay_info(
            &mut msg,
            &wire::LocalRelayInfo {
                linked: true,
                on_wall: false,
                name: "Assembly 2026",
                home_origin: "https://gawk.ioio.fi",
                wall_code: "",
            },
        )
        .unwrap();
        msg
    }

    fn watch_cfg(follow_offers: bool) -> RoomConfig {
        RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            code: "lan-party".into(),
            follow_offers,
            ..RoomConfig::default()
        }
    }

    /// The next event that is not the roster or a reconnect notice.
    async fn local_event(events: &mut UnboundedReceiver<EngineEvent>) -> EngineEvent {
        loop {
            match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Some(EngineEvent::RoomState(_) | EngineEvent::RoomReconnecting { .. })) => {}
                Ok(Some(e)) => return e,
                other => panic!("{other:?}"),
            }
        }
    }

    /// R74 PP14 (docs/76 items 43, 45): a room participant that follows
    /// offers says `lr=1` on every `/room` CONNECT to home, the first and
    /// each redial, and hands the session's `0x19` and `0x18` on. Before
    /// this, the iOS room client sent no `lr=1` and never read them.
    #[tokio::test]
    async fn a_watcher_that_follows_offers_says_lr_and_hands_the_offer_on() {
        let (conn, mut relay) = scripted();
        let (conn2, mut relay2) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn), Ok(conn2)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let task = tokio::spawn(watch_room(
            watch_cfg(true),
            dialer.clone(),
            events_tx,
            stop_rx,
        ));
        relay.next().await;
        assert_eq!(
            dialer.urls.lock().unwrap()[0],
            "https://relay.example:4433/room/lan-party?lr=1"
        );
        relay.send_state(&snapshot(1, vec![]));
        relay.send_uni(&offer_msg());
        match local_event(&mut events).await {
            EngineEvent::LocalRelayOffer(o) => {
                assert_eq!(o.handle, "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab");
                assert_eq!(o.candidates[0].url, "https://192.168.1.20:4433");
                assert_eq!(o.candidates[0].hashes, vec![[7u8; 32]]);
            }
            other => panic!("{other:?}"),
        }
        relay.send_uni(&info_msg());
        match local_event(&mut events).await {
            EngineEvent::LocalRelay(i) => assert!(i.linked),
            other => panic!("{other:?}"),
        }
        // A uni stream of a type the room client does not know is skipped.
        relay.send_uni(&[0x01, 0x7f, 0x00]);
        relay.close(SessionClose::Abrupt("idle".into()));
        relay2.next().await;
        assert_eq!(
            dialer.urls.lock().unwrap()[1],
            "https://relay.example:4433/room/lan-party?lr=1",
            "the redial says it too"
        );
        relay2.send_state(&snapshot(1, vec![]));
        relay2.send_uni(&offer_msg());
        assert!(matches!(
            local_event(&mut events).await,
            EngineEvent::LocalRelayOffer(_)
        ));
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// The broadcaster's room session (and a watcher on the PoP itself)
    /// follows no offer: no `lr=1`, and its uni streams are left unread.
    #[tokio::test]
    async fn a_room_session_that_follows_no_offer_neither_says_lr_nor_reads_it() {
        let (conn, mut relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let task = tokio::spawn(watch_room(
            watch_cfg(false),
            dialer.clone(),
            events_tx,
            stop_rx,
        ));
        relay.next().await;
        assert_eq!(
            dialer.urls.lock().unwrap()[0],
            "https://relay.example:4433/room/lan-party"
        );
        relay.send_state(&snapshot(1, vec![]));
        relay.send_uni(&offer_msg());
        let deadline = tokio::time::Instant::now() + Duration::from_millis(300);
        while let Ok(Some(e)) = tokio::time::timeout_at(deadline, events.recv()).await {
            assert!(matches!(e, EngineEvent::RoomState(_)), "{e:?}");
        }
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// A viewer's room session with its request channel, as the iOS
    /// `RoomWatcher` runs it.
    struct Watcher {
        relay: RelayEnd,
        events: UnboundedReceiver<EngineEvent>,
        requests: UnboundedSender<RoomRequest>,
        stop: watch::Sender<bool>,
        task: tokio::task::JoinHandle<()>,
    }

    fn watcher() -> Watcher {
        let (conn, relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let (requests, requests_rx) = mpsc::unbounded_channel();
        let cfg = RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            code: "lan-party".into(),
            nickname: "Sam".into(),
            ..RoomConfig::default()
        };
        let task = tokio::spawn(watch_room_with_requests(
            cfg,
            dialer,
            events_tx,
            stop_rx,
            requests_rx,
        ));
        Watcher {
            relay,
            events,
            requests,
            stop,
            task,
        }
    }

    impl Watcher {
        /// The next room picture.
        async fn state(&mut self) -> RoomSummary {
            match tokio::time::timeout(Duration::from_secs(5), self.events.recv()).await {
                Ok(Some(EngineEvent::RoomState(s))) => s,
                other => panic!("{other:?}"),
            }
        }
    }

    /// R68 (docs/70 D20): a viewer renames itself in the room. SetNickname
    /// needs no publish identity, and a viewer never attaches, so the
    /// rename is the only command on the wire.
    #[tokio::test]
    async fn a_watcher_renames_itself_without_an_identity() {
        let mut w = watcher();
        let hello = w.relay.next().await;
        assert_eq!(wire::parse_room_hello(&hello).unwrap().nickname, "Sam");
        w.relay.send_state(&snapshot(1, vec![ours(true)]));
        assert_eq!(w.state().await.your_id, 7);

        w.requests
            .send(RoomRequest::SetNickname("Kuusi".into()))
            .unwrap();
        let c = w.relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_SET_NICKNAME);
        assert_eq!(c.nickname, "Kuusi");
        assert!(
            tokio::time::timeout(Duration::from_millis(300), w.relay.from_client.recv())
                .await
                .is_err(),
            "a viewer's rename is a rename only, never an attach"
        );
        w.stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), w.task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// A rename between the hello and the first snapshot (a room
    /// reconnect's window, where queued requests are served first) was kept
    /// for the next hello only, so the relay kept the old name on this
    /// connection. The join now sends it.
    #[tokio::test]
    async fn a_rename_before_the_snapshot_is_sent_once_joined() {
        let mut w = watcher();
        let hello = w.relay.next().await;
        assert_eq!(wire::parse_room_hello(&hello).unwrap().nickname, "Sam");
        w.requests
            .send(RoomRequest::SetNickname("Kuusi".into()))
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(100), w.relay.from_client.recv())
                .await
                .is_err(),
            "nothing is sent before the room is joined"
        );

        w.relay.send_state(&snapshot(1, vec![]));
        let c = w.relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_SET_NICKNAME);
        assert_eq!(c.nickname, "Kuusi");
        w.stop.send(true).unwrap();
        let _ = w.task.await;
    }

    #[tokio::test]
    async fn hello_first_then_attach_only_once_joined_and_identified() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);

        // The first record on the stream is the hello: native, our nickname.
        let hello_msg = relay.next().await;
        let hello = wire::parse_room_hello(&hello_msg).unwrap();
        assert_eq!(hello.client_kind, wire::ROOM_CLIENT_NATIVE);
        assert_eq!(hello.nickname, "Juho's PC");
        assert_eq!(
            h.dialer.urls.lock().unwrap()[0],
            "https://relay.example:4433/room/lan-party?attach=k3y"
        );

        // Joined before the identity is known: a summary, no attach yet.
        relay.send_state(&snapshot(10, vec![]));
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.code, "lan-party");
                assert!(s.attach_ok && !s.creator);
            }
            other => panic!("{other:?}"),
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no attach before the identity"
        );

        // Both halves known: the attach carries id, raw token and label.
        h.set_identity(0);
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_ATTACH);
        assert_eq!(c.broadcast_id, "K7XQ2M");
        assert_eq!(c.resume_token, &[0xab; 16][..]);
        assert_eq!(c.label, "Juho's PC");

        // The relay confirms: RoomAttached, and the summary lists us.
        relay.send_event(&wire::RoomEvent {
            seq: 11,
            kind: wire::ROOM_EVENT_ATTACHMENT_ADDED,
            attachment: ours(true),
            ..wire::RoomEvent::default()
        });
        assert_eq!(h.event().await, EngineEvent::RoomAttached);
        match h.event().await {
            EngineEvent::RoomState(s) => assert!(s.has("K7XQ2M") && s.attachments[0].live),
            other => panic!("{other:?}"),
        }

        // A publish resume moves the generation: re-attach, nothing else.
        h.set_identity(1);
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        h.set_identity(1);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "the same generation attaches once"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[tokio::test]
    async fn a_sequence_gap_resyncs_but_a_rejection_does_not() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await; // hello
        relay.send_state(&snapshot(10, vec![]));
        h.event().await;

        // CommandRejected carries the CURRENT seq (10): not a gap.
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_COMMAND_REJECTED,
            command: wire::ROOM_COMMAND_ATTACH,
            reason: wire::ROOM_REJECT_BAD_PROOF,
            message: "resume token does not match",
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomRejected {
                reason: reject_message(wire::ROOM_REJECT_BAD_PROOF),
                message: "resume token does not match".into(),
            }
        );
        // 11 was missed: 12 is a gap → Resync.
        relay.send_event(&wire::RoomEvent {
            seq: 12,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "x",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_RESYNC);
        // A reserved (chat) kind still occupies a seq: 13 is not a gap.
        let mut chat = vec![wire::VERSION, wire::TYPE_ROOM_EVENT];
        chat.extend_from_slice(&13u32.to_be_bytes());
        chat.push(0x40);
        relay.send_msg(&chat);
        relay.send_event(&wire::RoomEvent {
            seq: 14,
            kind: wire::ROOM_EVENT_PARTICIPANT_LEFT,
            participant: wire::RoomParticipant {
                id: 9,
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        for want in [1, 0] {
            match h.event().await {
                EngineEvent::RoomState(s) => assert_eq!(s.participants, want),
                other => panic!("{other:?}"),
            }
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no second resync"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R79 (docs/80 OD11, §11.1 C2): this client implements no voice and
    /// never asks for it, but a voice room must not break it. A RoomState
    /// advertising ROOM_CAP_VOICE is an ordinary snapshot, and the
    /// out-of-sequence voice events (VoiceRosterUpdated, VoiceTicket), which
    /// carry the CURRENT seq without advancing it, are skipped: no resync, no
    /// roster change. The relay sends them only to clients that ask, so this
    /// guards against a relay bug or a future change.
    #[tokio::test]
    async fn a_voice_room_is_joined_and_its_voice_events_skipped_without_a_resync() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        let hello = wire::parse_room_hello(&relay.next().await)
            .unwrap()
            .want_caps;
        assert_eq!(hello, 0, "a native client never asks for voice");
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_VOICE,
            ..snapshot(10, vec![])
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.code, "lan-party");
                assert!(s.attach_ok);
            }
            other => panic!("{other:?}"),
        }
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_ROSTER_UPDATED,
            voice_flags: wire::ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
            voice_roster: vec![wire::VoiceRosterEntry {
                session: 3,
                kind: wire::ROOM_VOICE_KIND_MUMBLE,
                name: "bob",
                ..wire::VoiceRosterEntry::default()
            }],
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_TICKET,
            voice_url: "https://v.example/voice",
            voice_ticket: &[0xaa, 0xbb],
            ..wire::RoomEvent::default()
        });
        // R91's two (docs/95 D13, D16): skipped the same way.
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_PRIVACY,
            voice_privacy_flags: wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_LISTENING,
            voice_listening: vec![3, 9],
            ..wire::RoomEvent::default()
        });
        // The next delta is 11: in sequence, so neither voice event moved
        // the seq, and the first state we hear is this one (the voice events
        // produced none).
        relay.send_event(&wire::RoomEvent {
            seq: 11,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "Mika",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => assert_eq!(s.participants, 1),
            other => panic!("{other:?}"),
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no resync (and no command at all) for a voice event"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    fn call_cfg() -> RoomConfig {
        RoomConfig {
            want_caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..join_cfg()
        }
    }

    /// The next RoomState summary, skipping nothing else.
    async fn next_summary(h: &mut Harness) -> RoomSummary {
        match h.event().await {
            EngineEvent::RoomState(s) => s,
            other => panic!("{other:?}"),
        }
    }

    /// R94 (docs/98 D9): the iOS room player asks for voice and cameras, and
    /// both rosters reach its summary. They are kept across a snapshot (the
    /// relay re-sends them right after it) while their capability stays,
    /// and dropped when it goes.
    #[tokio::test]
    async fn a_call_client_asks_for_voice_and_cameras_and_keeps_both_rosters() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(call_cfg(), vec![Ok(conn)]);
        let hello = wire::parse_room_hello(&relay.next().await)
            .unwrap()
            .want_caps;
        assert_eq!(hello, wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA);
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..snapshot(10, vec![])
        });
        let s = next_summary(&mut h).await;
        assert_eq!(s.caps, wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA);
        assert!(s.voice.is_empty() && s.cameras.is_empty());

        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_ROSTER_UPDATED,
            voice_flags: wire::ROOM_VOICE_ROSTER_FLAG_AVAILABLE,
            voice_roster: vec![
                wire::VoiceRosterEntry {
                    session: 3,
                    kind: wire::ROOM_VOICE_KIND_MUMBLE,
                    name: "bob",
                    flags: wire::ROOM_VOICE_USER_SELF_MUTE,
                    ..wire::VoiceRosterEntry::default()
                },
                wire::VoiceRosterEntry {
                    session: 4,
                    kind: wire::ROOM_VOICE_KIND_GAWK,
                    participant_id: 7,
                    name: "Juho's PC [web]",
                    ..wire::VoiceRosterEntry::default()
                },
            ],
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert!(s.voice_available);
        assert_eq!(
            s.voice,
            [
                VoiceUser {
                    session: 3,
                    kind: wire::ROOM_VOICE_KIND_MUMBLE,
                    participant_id: 0,
                    flags: wire::ROOM_VOICE_USER_SELF_MUTE,
                    name: "bob".into(),
                },
                VoiceUser {
                    session: 4,
                    kind: wire::ROOM_VOICE_KIND_GAWK,
                    participant_id: 7,
                    flags: 0,
                    name: "Juho's PC [web]".into(),
                },
            ]
        );

        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_ROSTER_UPDATED,
            cameras: vec![wire::RoomCamera {
                participant_id: 9,
                broadcast_id: "K7XQ2M".into(),
                live: true,
            }],
            stream_owners: vec![wire::RoomStreamOwner {
                broadcast_id: "ABCDEF".into(),
                participant_id: 7,
            }],
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert_eq!(s.cameras.len(), 1);
        assert_eq!(s.cameras[0].participant_id, 9);
        assert_eq!(s.stream_owners[0].broadcast_id, "ABCDEF");
        assert_eq!(s.voice.len(), 2, "the camera roster leaves voice alone");

        // A resync's snapshot keeps both until the relay's next rosters.
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..snapshot(12, vec![])
        });
        let s = next_summary(&mut h).await;
        assert_eq!((s.voice.len(), s.cameras.len()), (2, 1));
        assert!(s.voice_available);

        // Voice switched off: the roster goes with the capability.
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_CAMERA,
            ..snapshot(13, vec![])
        });
        let s = next_summary(&mut h).await;
        assert!(s.voice.is_empty() && !s.voice_available);
        assert_eq!(s.cameras.len(), 1);
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R91's VoicePrivacy and VoiceListening (docs/95 D13, D16) reach a
    /// call client's summary, and every snapshot resets both: the relay
    /// sends them again right after each RoomState.
    #[tokio::test]
    async fn a_call_client_keeps_the_privacy_and_listening_marks_until_a_snapshot() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(call_cfg(), vec![Ok(conn)]);
        let _ = relay.next().await;
        let caps = wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA;
        relay.send_state(&wire::RoomState {
            caps,
            ..snapshot(10, vec![])
        });
        let s = next_summary(&mut h).await;
        assert!(!s.voice_private && s.voice_listening.is_empty());

        // R93's TelemetryHello (docs/97 D9) goes to every participant that
        // asked for cameras, which a call client does; the native apps
        // report no call telemetry (docs/97 OD5), so it changes nothing and,
        // carrying the current seq, asks for no resync.
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_TELEMETRY_HELLO,
            telemetry_hello: wire::TelemetryHello {
                enabled: true,
                report_interval_ms: 2000,
                token: &[0x5a; wire::TELEMETRY_SESSION_TOKEN_SIZE],
                broadcast_key: &[0xa1; wire::ROOM_KEY_SIZE],
            },
            telemetry_url: "https://t.example/v1/ingest",
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_PRIVACY,
            voice_privacy_flags: wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
            ..wire::RoomEvent::default()
        });
        assert!(
            next_summary(&mut h).await.voice_private,
            "the telemetry hello sent no summary of its own"
        );
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_LISTENING,
            voice_listening: vec![3, 9],
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert_eq!(s.voice_listening, [3, 9]);
        assert!(s.voice_private, "the listening set leaves privacy alone");

        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_PRIVACY,
            ..wire::RoomEvent::default()
        });
        assert!(!next_summary(&mut h).await.voice_private);

        // A snapshot clears what the events said; the relay re-sends.
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_PRIVACY,
            voice_privacy_flags: wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE,
            ..wire::RoomEvent::default()
        });
        assert!(next_summary(&mut h).await.voice_private);
        relay.send_state(&wire::RoomState {
            caps,
            ..snapshot(11, vec![])
        });
        let s = next_summary(&mut h).await;
        assert!(!s.voice_private && s.voice_listening.is_empty());
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[test]
    fn a_call_mint_url_needs_no_broadcast() {
        assert_eq!(
            room_new_call_url("https://relay.example:4433", "", "").unwrap(),
            "https://relay.example:4433/room/new?call=1"
        );
        assert_eq!(
            room_new_call_url("https://relay.example:4433", "c r", "p&s").unwrap(),
            "https://relay.example:4433/room/new?call=1&create=c+r&secret=p%26s"
        );
        assert!(room_new_call_url("http://relay.example", "", "").is_err());
        let refused = |status| StartError {
            status,
            message: format!("status {status}"),
        };
        assert_eq!(
            call_dial_message(&refused(404)),
            "This server doesn't offer calls."
        );
        assert_eq!(
            call_dial_message(&refused(429)),
            "This server has as many calls open as it allows. Try again in a moment."
        );
        assert_eq!(
            call_dial_message(&refused(403)),
            room_dial_message(&refused(403))
        );
    }

    fn call_mint_cfg() -> RoomConfig {
        RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            nickname: "Sam".into(),
            mint_call: true,
            publish_secret: "pub".into(),
            ..call_cfg_base()
        }
    }

    fn call_cfg_base() -> RoomConfig {
        RoomConfig {
            want_caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..RoomConfig::default()
        }
    }

    /// R94 (docs/98, docs/95 D2): a call mint dials `/room/new?call=1` at
    /// once — no publish identity is waited for — and after the first
    /// snapshot its redials join the minted code as its creator.
    #[tokio::test]
    async fn a_call_is_minted_without_an_identity_and_rejoined_as_creator() {
        let (conn, mut relay) = scripted();
        let (conn2, mut relay2) = scripted();
        let mut h = Harness::start(call_mint_cfg(), vec![Ok(conn), Ok(conn2)]);
        let hello = wire::parse_room_hello(&relay.next().await)
            .unwrap()
            .want_caps;
        assert_eq!(hello, wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA);
        assert_eq!(
            h.dialer.urls.lock().unwrap()[0],
            "https://relay.example:4433/room/new?call=1&secret=pub"
        );
        relay.send_state(&wire::RoomState {
            flags: wire::ROOM_STATE_FLAG_CREATOR | wire::ROOM_STATE_FLAG_DYNAMIC,
            seq: 1,
            your_id: 1,
            code: "K7XQ2M",
            creator_token: &[0xab; 16],
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..wire::RoomState::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCreated {
                code: "K7XQ2M".into(),
                creator_token_hex: "ab".repeat(16),
            }
        );
        let s = next_summary(&mut h).await;
        assert!(s.creator && s.code == "K7XQ2M");
        relay.close(SessionClose::Abrupt("gone".into()));
        let _ = relay2.next().await;
        let urls = h.dialer.urls.lock().unwrap().clone();
        assert_eq!(
            urls[1],
            format!(
                "https://relay.example:4433/room/K7XQ2M?creator={}",
                "ab".repeat(16)
            )
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// A relay without `-room-calls` answers 404: the call ends with the
    /// web's sentence, and is not retried.
    #[tokio::test]
    async fn a_refused_call_mint_says_the_server_offers_no_calls() {
        let mut h = Harness::start(call_mint_cfg(), vec![Err(404)]);
        loop {
            match h.event().await {
                EngineEvent::RoomEnded { reason } => {
                    assert_eq!(reason, "This server doesn't offer calls.");
                    break;
                }
                EngineEvent::RoomReconnecting { .. } => panic!("a refused mint is not retried"),
                _ => {}
            }
        }
        let _ = h.task.await;
        assert_eq!(h.dialer.urls.lock().unwrap().len(), 1);
    }

    /// R94 (docs/98; the web's in-call Share screen, docs/93 D18): a
    /// viewer's room session attaches the broadcast its shell publishes,
    /// detaches it when the identity is withdrawn, and stays in the room
    /// throughout — no RoomDetached, no hang-up.
    #[tokio::test]
    async fn a_shared_screen_attaches_and_detaches_and_the_session_stays() {
        let (conn, mut relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let (_requests, requests_rx) = mpsc::unbounded_channel();
        let (identity, identity_rx) = watch::channel(None);
        let task = tokio::spawn(watch_room_with_identity(
            RoomConfig {
                relay_url: "https://relay.example:4433".into(),
                code: "lan-party".into(),
                nickname: "Sam".into(),
                ..call_cfg_base()
            },
            dialer.clone(),
            events_tx,
            stop_rx,
            requests_rx,
            identity_rx,
        ));
        // The next picture; a RoomAttached on the way is expected, a
        // RoomDetached or an end is not.
        let mut state = async || loop {
            match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Some(EngineEvent::RoomState(s))) => return s,
                Ok(Some(EngineEvent::RoomAttached)) => {}
                other => panic!("{other:?}"),
            }
        };
        let _ = relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        let _ = state().await;

        identity.send_replace(Some(Identity {
            broadcast_id: "K7XQ2M".into(),
            resume_token: vec![7; 16],
            generation: 1,
        }));
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_ATTACH);
        assert_eq!(c.broadcast_id, "K7XQ2M");
        assert_eq!(c.label, "Sam");
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ATTACHMENT_ADDED,
            attachment: ours(true),
            ..wire::RoomEvent::default()
        });
        assert_eq!(state().await.attachments.len(), 1);

        identity.send_replace(None);
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_DETACH);
        assert_eq!(c.broadcast_id, "K7XQ2M");
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_ATTACHMENT_REMOVED,
            attachment: ours(true),
            reason: wire::ROOM_DETACH_REASON_PUBLISHER,
            ..wire::RoomEvent::default()
        });
        // Only the picture changes: no RoomDetached, the session serves on.
        assert!(state().await.attachments.is_empty());
        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "Mika",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        assert_eq!(state().await.participants, 1);

        // Sharing again attaches the new broadcast.
        identity.send_replace(Some(Identity {
            broadcast_id: "ABCDEF".into(),
            resume_token: vec![8; 16],
            generation: 2,
        }));
        let c = relay.next_command().await;
        assert_eq!(
            (c.kind, c.broadcast_id.as_str()),
            (wire::ROOM_COMMAND_ATTACH, "ABCDEF")
        );
        assert_eq!(
            dialer.urls.lock().unwrap().len(),
            1,
            "one connection throughout"
        );
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// R94 (docs/98 D9): each call request writes its command, and each
    /// answer — the three tickets and a refusal of a call command — reaches
    /// the shell as one RoomCall, with no resync (they carry the current
    /// seq). A refusal of any other command stays a RoomRejected.
    #[tokio::test]
    async fn call_requests_write_their_commands_and_their_answers_become_room_calls() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(call_cfg(), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..snapshot(10, vec![])
        });
        next_summary(&mut h).await;

        for (req, kind) in [
            (RoomRequest::VoiceJoin, wire::ROOM_COMMAND_VOICE_JOIN),
            (RoomRequest::CameraStart, wire::ROOM_COMMAND_CAMERA_START),
            (RoomRequest::CameraWatch, wire::ROOM_COMMAND_CAMERA_WATCH),
            (RoomRequest::CameraStop, wire::ROOM_COMMAND_CAMERA_STOP),
        ] {
            h.requests.send(req).unwrap();
            assert_eq!(relay.next_command().await.kind, kind);
        }
        h.requests
            .send(RoomRequest::CameraAttach {
                broadcast_id: "CAM234".into(),
                resume_token: vec![0x11; wire::RESUME_TOKEN_SIZE],
                nonce: vec![0x22; wire::CAMERA_NONCE_SIZE],
            })
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_CAMERA_ATTACH);
        assert_eq!(c.broadcast_id, "CAM234");
        assert_eq!(c.resume_token, &[0x11; wire::RESUME_TOKEN_SIZE]);
        assert_eq!(c.camera_nonce, &[0x22; wire::CAMERA_NONCE_SIZE]);

        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_VOICE_TICKET,
            voice_url: "https://v.example:4443/voice",
            voice_ticket: &[0xaa, 0xbb],
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCall(RoomCallEvent::VoiceTicket {
                url: "https://v.example:4443/voice".into(),
                ticket: vec![0xaa, 0xbb],
            })
        );
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_TICKET,
            camera_nonce: &[0xc0; wire::CAMERA_NONCE_SIZE],
            camera_ticket: &[0x01, 0x02],
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCall(RoomCallEvent::CameraTicket {
                nonce: vec![0xc0; wire::CAMERA_NONCE_SIZE],
                ticket: vec![0x01, 0x02],
            })
        );
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_VIEW_TICKET,
            camera_view_ttl_millis: 60_000,
            camera_view_ticket: &[0xcc],
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCall(RoomCallEvent::CameraViewTicket {
                ttl_ms: 60_000,
                ticket: vec![0xcc],
            })
        );
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_COMMAND_REJECTED,
            command: wire::ROOM_COMMAND_VOICE_JOIN,
            reason: wire::ROOM_REJECT_LIMIT,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCall(RoomCallEvent::Rejected {
                command: wire::ROOM_COMMAND_VOICE_JOIN,
                reason: wire::ROOM_REJECT_LIMIT,
                message: String::new(),
            })
        );
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_COMMAND_REJECTED,
            command: wire::ROOM_COMMAND_ATTACH,
            reason: wire::ROOM_REJECT_FORBIDDEN,
            ..wire::RoomEvent::default()
        });
        assert!(matches!(h.event().await, EngineEvent::RoomRejected { .. }));
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no resync for an out-of-sequence answer"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R94 (docs/93 D3 b): a relay older than R89 closes the session with
    /// 400 on a hello with the camera bit, before any RoomState. The room
    /// is dialed again at once without the bit, and the bit stays off for
    /// the session's later dials too. Voice is still asked for.
    #[tokio::test]
    async fn a_hello_refused_for_its_camera_bit_is_sent_again_without_it() {
        let (first, mut old) = scripted();
        let (second, mut relay) = scripted();
        let mut h = Harness::start(call_cfg(), vec![Ok(first), Ok(second)]);
        let hello = wire::parse_room_hello(&old.next().await).unwrap().want_caps;
        assert_ne!(hello & wire::ROOM_CAP_CAMERA, 0);
        old.close(SessionClose::Code(400));
        let hello = wire::parse_room_hello(&relay.next().await)
            .unwrap()
            .want_caps;
        assert_eq!(hello, wire::ROOM_CAP_VOICE, "the camera bit dropped");
        relay.send_state(&snapshot(1, vec![]));
        let s = next_summary(&mut h).await;
        assert_eq!(s.code, "lan-party");
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R89 (docs/93 D3, §7): this client implements no cameras and never
    /// asks for them, but a camera room must not break it. The relay never
    /// sets ROOM_CAP_CAMERA toward a client that did not ask (the apps
    /// released before R89 reject the bit) and never sends such a client the
    /// camera events; since CM1 this crate's wire knows both, so this guards
    /// against a relay bug or a future change. A RoomState with the bit is an
    /// ordinary snapshot, and the out-of-sequence camera events, which carry
    /// the CURRENT seq without advancing it, are skipped: no resync, no
    /// roster change.
    #[tokio::test]
    async fn a_camera_room_is_joined_and_its_camera_events_skipped_without_a_resync() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        let hello = wire::parse_room_hello(&relay.next().await)
            .unwrap()
            .want_caps;
        assert_eq!(
            hello & wire::ROOM_CAP_CAMERA,
            0,
            "a native client never asks for cameras"
        );
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_CAMERA,
            ..snapshot(10, vec![])
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.code, "lan-party");
                assert!(s.attach_ok);
            }
            other => panic!("{other:?}"),
        }
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_ROSTER_UPDATED,
            cameras: vec![wire::RoomCamera {
                participant_id: 9,
                broadcast_id: "K7XQ2M".into(),
                live: true,
            }],
            stream_owners: vec![wire::RoomStreamOwner {
                broadcast_id: "ABCDEF".into(),
                participant_id: 7,
            }],
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_TICKET,
            camera_nonce: &[0xc0; wire::CAMERA_NONCE_SIZE],
            camera_ticket: &[0xaa, 0xbb],
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 10,
            kind: wire::ROOM_EVENT_CAMERA_VIEW_TICKET,
            camera_view_ttl_millis: 60_000,
            camera_view_ticket: &[0xcc, 0xdd],
            ..wire::RoomEvent::default()
        });
        // The next delta is 11: in sequence, so no camera event moved the
        // seq, and the first state we hear is this one (the camera events
        // produced none).
        relay.send_event(&wire::RoomEvent {
            seq: 11,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "Mika",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => assert_eq!(s.participants, 1),
            other => panic!("{other:?}"),
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no resync (and no command at all) for a camera event"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R79: the same for a viewer's room session, the path the iOS app's
    /// RoomWatcher runs (gawk-ios/rust/crates/core/src/rooms.rs drives
    /// `watch_room_with_requests`). A voice room is watched; its voice
    /// events at the current seq change nothing and cause no resync.
    #[tokio::test]
    async fn a_watched_voice_room_skips_its_voice_events_without_a_resync() {
        let (conn, mut relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop, stop_rx) = watch::channel(false);
        let (_requests, requests_rx) = mpsc::unbounded_channel();
        let cfg = RoomConfig {
            relay_url: "https://relay.example:4433".into(),
            code: "lan-party".into(),
            ..RoomConfig::default()
        };
        let task = tokio::spawn(watch_room_with_requests(
            cfg,
            dialer,
            events_tx,
            stop_rx,
            requests_rx,
        ));
        let hello = relay.next().await;
        let hello = wire::parse_room_hello(&hello).unwrap();
        assert_eq!(hello.want_caps, 0, "a native viewer never asks for voice");
        relay.send_state(&wire::RoomState {
            caps: wire::ROOM_CAP_VOICE,
            ..snapshot(4, vec![ours(true)])
        });
        let mut next =
            async || match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Some(EngineEvent::RoomState(s))) => s,
                other => panic!("{other:?}"),
            };
        assert_eq!(next().await.attachments.len(), 1);
        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_VOICE_ROSTER_UPDATED,
            ..wire::RoomEvent::default()
        });
        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_VOICE_TICKET,
            voice_url: "https://v.example/voice",
            voice_ticket: &[1],
            ..wire::RoomEvent::default()
        });
        // R91 (docs/95 §7): the private mark, both ways, is skipped too.
        for voice_privacy_flags in [wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE, 0] {
            relay.send_event(&wire::RoomEvent {
                seq: 4,
                kind: wire::ROOM_EVENT_VOICE_PRIVACY,
                voice_privacy_flags,
                ..wire::RoomEvent::default()
            });
        }
        // And the listening mark (docs/95 OD15), someone and nobody.
        for voice_listening in [vec![9], vec![]] {
            relay.send_event(&wire::RoomEvent {
                seq: 4,
                kind: wire::ROOM_EVENT_VOICE_LISTENING,
                voice_listening,
                ..wire::RoomEvent::default()
            });
        }
        relay.send_event(&wire::RoomEvent {
            seq: 5,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "Mika",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        assert_eq!(next().await.participants, 1, "only the join changed it");
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no resync for a voice event"
        );
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("stops")
            .unwrap();
    }

    /// PR #947 review: a call client's hello carries the camera bit, and a
    /// room that ends between the upgrade and the first RoomState (4007, or
    /// the post-upgrade 404 "ended meanwhile") ends the session at once.
    /// Only a 400 or a code-less close is read as a camera refusal.
    #[tokio::test]
    async fn a_call_room_ended_before_its_first_state_is_not_redialed() {
        for (code, reason) in [
            (wire::CLOSE_CODE_ROOM_ENDED, room_end_message(None)),
            (
                404,
                "the relay closed the room session (code 404)".to_owned(),
            ),
        ] {
            let (conn, mut relay) = scripted();
            let (spare, _spare_relay) = scripted();
            let mut h = Harness::start(call_cfg(), vec![Ok(conn), Ok(spare)]);
            relay.next().await;
            relay.close(SessionClose::Code(code));
            assert_eq!(
                h.event_not_state().await,
                EngineEvent::RoomEnded { reason },
                "code {code}"
            );
            let _ = h.task.await;
            assert_eq!(
                h.dialer.urls.lock().unwrap().len(),
                1,
                "no redial after {code}"
            );
        }
    }

    #[tokio::test]
    async fn room_ended_4007_is_terminal_for_the_room_only() {
        let (conn, mut relay) = scripted();
        let (spare, _spare_relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn), Ok(spare)]);
        relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        h.event().await;
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ROOM_ENDING,
            reason: wire::ROOM_END_REASON_CREATOR,
            ..wire::RoomEvent::default()
        });
        relay.close(SessionClose::Code(wire::CLOSE_CODE_ROOM_ENDED));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomEnded {
                reason: room_end_message(Some(wire::ROOM_END_REASON_CREATOR)),
            }
        );
        let _ = h.task.await;
        assert_eq!(
            h.dialer.urls.lock().unwrap().len(),
            1,
            "no redial after 4007"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_mint_waits_for_the_identity_and_reconnects_as_creator() {
        let (conn, mut relay) = scripted();
        let (conn2, mut relay2) = scripted();
        let cfg = RoomConfig {
            code: String::new(),
            create_secret: "cr3ate".into(),
            ..join_cfg()
        };
        let mut h = Harness::start(cfg, vec![Ok(conn), Ok(conn2)]);
        tokio::task::yield_now().await;
        assert!(
            h.dialer.urls.lock().unwrap().is_empty(),
            "no dial without an identity"
        );
        h.set_identity(0);
        let hello = relay.next().await;
        assert!(wire::parse_room_hello(&hello).is_ok());
        assert_eq!(
            h.dialer.urls.lock().unwrap()[0],
            format!(
                "https://relay.example:4433/room/new?broadcast=K7XQ2M&resume={}&label=Juho%27s+PC&create=cr3ate",
                "ab".repeat(16)
            )
        );

        // The first snapshot carries the creator token and lists us already.
        let token = [0x5a; wire::ROOM_CREATOR_TOKEN_SIZE];
        relay.send_state(&wire::RoomState {
            flags: wire::ROOM_STATE_FLAG_DYNAMIC
                | wire::ROOM_STATE_FLAG_CREATOR
                | wire::ROOM_STATE_FLAG_ATTACH_OK,
            seq: 1,
            your_id: 1,
            code: "QX7P2K",
            creator_token: &token,
            attachments: vec![ours(true)],
            ..wire::RoomState::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCreated {
                code: "QX7P2K".into(),
                creator_token_hex: "5a".repeat(16),
            }
        );
        match h.event().await {
            EngineEvent::RoomState(s) => assert!(s.creator && s.dynamic && s.has("K7XQ2M")),
            other => panic!("{other:?}"),
        }
        // A mint attaches implicitly, but the minted attachment has no
        // owner participant: exactly one idempotent Attach claims it.
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_ATTACH);
        assert_eq!(c.broadcast_id, "K7XQ2M");
        assert_eq!(c.label, "Juho's PC");
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "one ownership attach after the mint, not two"
        );

        // An abrupt loss: reconnect by code with the creator token, then
        // hello + a fresh attach (ownership is per control session).
        relay.close(SessionClose::Abrupt("idle".into()));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomReconnecting { attempt: 1 }
        );
        assert!(wire::parse_room_hello(&relay2.next().await).is_ok());
        assert_eq!(
            h.dialer.urls.lock().unwrap()[1],
            format!(
                "https://relay.example:4433/room/QX7P2K?creator={}&attach=k3y",
                "5a".repeat(16)
            )
        );
        relay2.send_state(&wire::RoomState {
            flags: wire::ROOM_STATE_FLAG_DYNAMIC
                | wire::ROOM_STATE_FLAG_CREATOR
                | wire::ROOM_STATE_FLAG_ATTACH_OK,
            seq: 5,
            your_id: 2,
            code: "QX7P2K",
            attachments: vec![ours(true)],
            ..wire::RoomState::default()
        });
        assert_eq!(relay2.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_rejoin_gives_up_with_the_relay_s_reason() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn), Err(429), Err(404)]);
        relay.next().await;
        relay.close(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING));
        assert_eq!(
            h.event().await,
            EngineEvent::RoomReconnecting { attempt: 1 }
        );
        // 429 is transient (retried); 404 is terminal.
        assert_eq!(
            h.event().await,
            EngineEvent::RoomReconnecting { attempt: 2 }
        );
        match h.event().await {
            EngineEvent::RoomEnded { reason } => {
                assert!(reason.contains("no such room"), "{reason}")
            }
            other => panic!("{other:?}"),
        }
        let _ = h.task.await;
    }

    #[tokio::test]
    async fn detach_sends_the_command_and_leaves_on_the_relay_s_confirmation() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await;
        h.set_identity(0);
        relay.send_state(&snapshot(1, vec![ours(true)]));
        h.event().await;
        // Listed already, so the snapshot's attach is re-proven once…
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        // …then the shell detaches.
        h.requests.send(RoomRequest::Detach).unwrap();
        let c = relay.next_command().await;
        assert_eq!(
            (c.kind, c.broadcast_id.as_str()),
            (wire::ROOM_COMMAND_DETACH, "K7XQ2M")
        );
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ATTACHMENT_REMOVED,
            attachment: wire::RoomAttachment {
                broadcast_id: "K7XQ2M".into(),
                ..wire::RoomAttachment::default()
            },
            reason: wire::ROOM_DETACH_REASON_PUBLISHER,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomDetached {
                reason: detach_message(wire::ROOM_DETACH_REASON_PUBLISHER),
                by_creator: false,
            }
        );
        let _ = h.task.await;
        assert_eq!(
            h.dialer.urls.lock().unwrap().len(),
            1,
            "leaving is not a loss"
        );
    }

    // The nickname names the tile (the web broadcaster page feeds one name
    // to both), and it can change while live: SetNickname on the wire, then
    // an idempotent Attach carrying the new label when our broadcast is in
    // the room, and every later hello (a reconnect) says the new name.
    #[tokio::test(start_paused = true)]
    async fn set_nickname_renames_relabels_and_sticks_across_a_reconnect() {
        let (conn, mut relay) = scripted();
        let (conn2, mut relay2) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn), Ok(conn2)]);
        relay.next().await; // hello
        h.set_identity(0);
        relay.send_state(&snapshot(1, vec![ours(true)]));
        h.event().await;
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);

        h.requests
            .send(RoomRequest::SetNickname("Kuusi".into()))
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_SET_NICKNAME);
        assert_eq!(c.nickname, "Kuusi");
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_ATTACH);
        assert_eq!(c.broadcast_id, "K7XQ2M");
        assert_eq!(c.label, "Kuusi");

        relay.close(SessionClose::Abrupt("idle".into()));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomReconnecting { attempt: 1 }
        );
        let hello_msg = relay2.next().await;
        let hello = wire::parse_room_hello(&hello_msg).unwrap();
        assert_eq!(hello.nickname, "Kuusi");
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[tokio::test]
    async fn set_nickname_before_the_attach_only_renames() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await; // hello
        relay.send_state(&snapshot(1, vec![]));
        h.event().await;
        h.requests
            .send(RoomRequest::SetNickname("Kuusi".into()))
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_SET_NICKNAME);
        assert_eq!(c.nickname, "Kuusi");
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "no attach without a listed broadcast"
        );
        // The identity arriving later attaches under the new name.
        h.set_identity(0);
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_ATTACH);
        assert_eq!(c.label, "Kuusi");
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    fn participant(id: u16, nickname: &'static str, flags: u8) -> wire::RoomParticipant<'static> {
        wire::RoomParticipant {
            id,
            kind: wire::ROOM_CLIENT_WEB_VIEWER,
            flags,
            nickname,
            identity: "",
        }
    }

    // docs/60 D9: the roster is the snapshot's participants, patched by the
    // participant events (joined, updated, left), with the streaming and
    // speaking flags read out.
    #[tokio::test]
    async fn the_roster_follows_the_snapshot_and_the_participant_events() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await; // hello
        relay.send_state(&wire::RoomState {
            participants: vec![
                participant(7, "Juho's PC", wire::ROOM_PARTICIPANT_FLAG_STREAMING),
                participant(8, "mika", 0),
            ],
            ..snapshot(1, vec![])
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.participants, 2);
                assert_eq!(s.people[0].nickname, "Juho's PC");
                assert!(s.people[0].streaming && !s.people[0].speaking);
                assert!(!s.people[1].streaming);
            }
            other => panic!("{other:?}"),
        }

        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: participant(9, "sanna", 0),
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.participants, 3);
                assert_eq!(s.people[2].nickname, "sanna");
            }
            other => panic!("{other:?}"),
        }

        // An update replaces the record in place: mika starts streaming and
        // speaking, renamed.
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_PARTICIPANT_UPDATED,
            participant: participant(
                8,
                "mika!",
                wire::ROOM_PARTICIPANT_FLAG_STREAMING | wire::ROOM_PARTICIPANT_FLAG_SPEAKING,
            ),
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.participants, 3);
                let mika = &s.people[1];
                assert_eq!(mika.nickname, "mika!");
                assert!(mika.streaming && mika.speaking);
            }
            other => panic!("{other:?}"),
        }

        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_PARTICIPANT_LEFT,
            participant: wire::RoomParticipant {
                id: 8,
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert_eq!(s.participants, 2);
                assert!(s.people.iter().all(|p| p.id != 8));
            }
            other => panic!("{other:?}"),
        }
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    // docs/60 D9: the creator removes another stream with a Detach naming
    // it; the session stays up, and the removal is a summary change, not a
    // RoomDetached (that one is ours only).
    #[tokio::test]
    async fn remove_detaches_another_stream_and_keeps_the_session() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await;
        h.set_identity(0);
        let theirs = wire::RoomAttachment {
            broadcast_id: "ABCDEF".into(),
            label: "mika",
            live: true,
            viewer_count: 3,
        };
        relay.send_state(&wire::RoomState {
            flags: wire::ROOM_STATE_FLAG_ATTACH_OK
                | wire::ROOM_STATE_FLAG_CREATOR
                | wire::ROOM_STATE_FLAG_DYNAMIC,
            ..snapshot(1, vec![ours(true), theirs.clone()])
        });
        h.event().await;
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);

        h.requests
            .send(RoomRequest::Remove("ABCDEF".into()))
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(
            (c.kind, c.broadcast_id.as_str()),
            (wire::ROOM_COMMAND_DETACH, "ABCDEF")
        );
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ATTACHMENT_REMOVED,
            attachment: wire::RoomAttachment {
                broadcast_id: "ABCDEF".into(),
                ..wire::RoomAttachment::default()
            },
            reason: wire::ROOM_DETACH_REASON_CREATOR,
            ..wire::RoomEvent::default()
        });
        match h.event().await {
            EngineEvent::RoomState(s) => {
                assert!(s.has("K7XQ2M") && !s.has("ABCDEF"));
            }
            other => panic!("{other:?}"),
        }
        assert!(
            !h.task.is_finished(),
            "removing someone else is not leaving"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[tokio::test]
    async fn end_room_sends_the_command_and_the_4007_ends_the_session() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        h.event().await;
        h.requests.send(RoomRequest::EndRoom).unwrap();
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_END_ROOM);
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ROOM_ENDING,
            reason: wire::ROOM_END_REASON_CREATOR,
            ..wire::RoomEvent::default()
        });
        relay.close(SessionClose::Code(wire::CLOSE_CODE_ROOM_ENDED));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomEnded {
                reason: room_end_message(Some(wire::ROOM_END_REASON_CREATOR)),
            }
        );
        let _ = h.task.await;
    }

    // docs/60 D10: the creator removing OUR stream is flagged, so the shell
    // can show it as a card.
    #[tokio::test]
    async fn our_removal_by_the_creator_is_flagged() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        relay.next().await;
        h.set_identity(0);
        relay.send_state(&snapshot(1, vec![ours(true)]));
        h.event().await;
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        relay.send_event(&wire::RoomEvent {
            seq: 2,
            kind: wire::ROOM_EVENT_ATTACHMENT_REMOVED,
            attachment: wire::RoomAttachment {
                broadcast_id: "K7XQ2M".into(),
                ..wire::RoomAttachment::default()
            },
            reason: wire::ROOM_DETACH_REASON_CREATOR,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomDetached {
                reason: detach_message(wire::ROOM_DETACH_REASON_CREATOR),
                by_creator: true,
            }
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[test]
    fn dial_statuses_split_terminal_from_transient() {
        for s in [403, 404, 409, 451] {
            assert!(room_dial_terminal(s), "{s}");
        }
        for s in [0, 429, 500, 503] {
            assert!(!room_dial_terminal(s), "{s}");
        }
        let e = StartError {
            status: 409,
            message: "x".into(),
        };
        assert!(room_dial_message(&e).contains("another room"));
    }

    // --- R97 Ask to join and the desktop companion (docs/100) -------------

    const TICKET_HEX: &str = "0a0b0c0d0e0f";
    const KEY: [u8; wire::COMPANION_KEY_SIZE] = [0x4b; wire::COMPANION_KEY_SIZE];

    fn companion_cfg() -> RoomConfig {
        RoomConfig {
            share_ticket: crate::link::ShareTicket::parse(TICKET_HEX),
            ..join_cfg()
        }
    }

    /// The companion's RoomState: `your_id` is its owner's (4).
    fn owner_state(seq: u32) -> wire::RoomState<'static> {
        wire::RoomState {
            your_id: 4,
            caps: wire::ROOM_CAP_CAMERA,
            ..snapshot(seq, vec![])
        }
    }

    fn companion_key_event(seq: u32) -> wire::RoomEvent<'static> {
        wire::RoomEvent {
            seq,
            kind: wire::ROOM_EVENT_COMPANION_KEY,
            companion_key: &KEY,
            ..wire::RoomEvent::default()
        }
    }

    /// AJ12: with `share=` the URL carries the ticket and no other grant,
    /// and after the relay's key a 4002 redials on `?companion=` (the ticket
    /// is single use and never presented again). The summary says the
    /// session is a companion of participant 4, and a rename sends nothing.
    #[tokio::test]
    async fn a_companion_joins_on_its_ticket_and_redials_on_its_key() {
        let (first, mut relay) = scripted();
        let (second, mut relay2) = scripted();
        let mut h = Harness::start(companion_cfg(), vec![Ok(first), Ok(second)]);
        assert!(wire::parse_room_hello(&relay.next().await).is_ok());
        assert_eq!(
            h.dialer.urls.lock().unwrap()[0],
            format!("https://relay.example:4433/room/lan-party?share={TICKET_HEX}")
        );
        relay.send_state(&owner_state(1));
        let s = next_summary(&mut h).await;
        assert_eq!((s.your_id, s.companion), (4, false));
        relay.send_event(&companion_key_event(1));
        let s = next_summary(&mut h).await;
        assert!(s.companion);
        h.set_identity(0);
        assert_eq!(relay.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        h.requests
            .send(RoomRequest::SetNickname("Aino's PC".into()))
            .unwrap();

        relay.close(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING));
        assert!(wire::parse_room_hello(&relay2.next().await).is_ok());
        assert_eq!(
            h.dialer.urls.lock().unwrap()[1],
            format!(
                "https://relay.example:4433/room/lan-party?companion={}",
                hex_encode(&KEY)
            )
        );
        relay2.send_state(&owner_state(5));
        loop {
            match h.event().await {
                EngineEvent::RoomState(s) => {
                    assert!(s.companion, "a confirmed companion stays one");
                    break;
                }
                EngineEvent::RoomReconnecting { .. } => {}
                other => panic!("{other:?}"),
            }
        }
        // The attach again, and no SetNickname at any point.
        assert_eq!(relay2.next_command().await.kind, wire::ROOM_COMMAND_ATTACH);
        assert!(
            tokio::time::timeout(Duration::from_millis(200), relay2.from_client.recv())
                .await
                .is_err()
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// AJ12 (docs/100 D21): ShareEnded is terminal. The shell hears the
    /// reason, the publish session is told to end the broadcast, and the
    /// room is not dialed again.
    #[tokio::test]
    async fn a_share_ended_record_ends_the_companion_without_a_redial() {
        // The harness's ctx has no share_ended: the session is driven by
        // hand, as the publish session drives it.
        let (tx, mut ended) = mpsc::unbounded_channel();
        let (conn, mut relay2) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (_stop, stop_rx) = watch::channel(false);
        let (_req, requests) = mpsc::unbounded_channel();
        let (_id, identity) = watch::channel(None);
        let task = tokio::spawn(run_room(RoomCtx {
            cfg: companion_cfg(),
            dialer: dialer.clone(),
            identity,
            events: events_tx,
            stop: stop_rx,
            requests,
            cap_refusals: 0,
            share_ended: Some(tx),
        }));
        relay2.next().await;
        relay2.send_state(&owner_state(1));
        relay2.send_event(&companion_key_event(1));
        relay2.send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_SHARE_ENDED,
            reason: wire::ROOM_SHARE_ENDED_BROWSER,
            ..wire::RoomEvent::default()
        });
        relay2.close(SessionClose::Code(wire::CLOSE_CODE_ROOM_SHARE_ENDED));
        let got = loop {
            match tokio::time::timeout(Duration::from_secs(5), events.recv()).await {
                Ok(Some(EngineEvent::RoomState(_))) => {}
                Ok(Some(e)) => break e,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(
            got,
            EngineEvent::RoomShareEnded {
                reason: ShareEndReason::SharedFromBrowser
            }
        );
        assert_eq!(ended.recv().await, Some(ShareEndReason::SharedFromBrowser));
        tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("the session ends")
            .unwrap();
        assert_eq!(dialer.urls.lock().unwrap().len(), 1, "no redial");
    }

    /// A 4022 whose record never arrived is terminal too.
    #[tokio::test]
    async fn a_4022_alone_ends_the_companion() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(companion_cfg(), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&owner_state(1));
        next_summary(&mut h).await;
        relay.close(SessionClose::Code(wire::CLOSE_CODE_ROOM_SHARE_ENDED));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomShareEnded {
                reason: ShareEndReason::Unknown
            }
        );
        tokio::time::timeout(Duration::from_secs(5), h.task)
            .await
            .expect("the session ends")
            .unwrap();
        assert_eq!(h.dialer.urls.lock().unwrap().len(), 1);
    }

    /// Review of #965 (finding 5): the relay spends the ticket at its
    /// pre-upgrade gate, so a drop before the companion key arrives leaves
    /// a redial that presents a spent ticket. Its refusal is a share end
    /// (the publish session ends the broadcast), not a room failure that
    /// leaves the broadcast running outside the call.
    #[tokio::test(start_paused = true)]
    async fn a_refused_ticket_redial_before_the_key_ends_the_share() {
        let (tx, mut ended) = mpsc::unbounded_channel();
        let (conn, mut relay) = scripted();
        let dialer = Arc::new(FakeDialer {
            conns: Mutex::new(VecDeque::from([Ok(conn), Err(403)])),
            urls: Mutex::new(Vec::new()),
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (_stop, stop_rx) = watch::channel(false);
        let (_req, requests) = mpsc::unbounded_channel();
        let (_id, identity) = watch::channel(None);
        let task = tokio::spawn(run_room(RoomCtx {
            cfg: companion_cfg(),
            dialer: dialer.clone(),
            identity,
            events: events_tx,
            stop: stop_rx,
            requests,
            cap_refusals: 0,
            share_ended: Some(tx),
        }));
        relay.next().await;
        relay.send_state(&owner_state(1));
        // Drained before the key.
        relay.close(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING));
        let got = loop {
            match tokio::time::timeout(Duration::from_secs(60), events.recv()).await {
                Ok(Some(EngineEvent::RoomState(_) | EngineEvent::RoomReconnecting { .. })) => {}
                Ok(Some(e)) => break e,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(
            got,
            EngineEvent::RoomShareEnded {
                reason: ShareEndReason::Lost
            }
        );
        assert_eq!(ended.recv().await, Some(ShareEndReason::Lost));
        tokio::time::timeout(Duration::from_secs(60), task)
            .await
            .expect("the session ends")
            .unwrap();
        let urls = dialer.urls.lock().unwrap();
        assert_eq!(urls.len(), 2);
        assert!(urls[1].contains("share="), "the redial was the ticket's");
    }

    /// Without `share=` nothing changes: the join URL, and a 4022 or a
    /// ShareEnded record from a confused relay means nothing to a
    /// participant.
    #[tokio::test]
    async fn without_a_ticket_the_session_is_a_participant_as_before() {
        let cfg = join_cfg();
        assert!(!cfg.is_companion());
        assert_eq!(
            join_url(&cfg).unwrap(),
            room_url(&cfg.relay_url, &cfg.code, &cfg.attach_secret, "").unwrap()
        );
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(cfg, vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        let s = next_summary(&mut h).await;
        assert!(!s.companion);
        relay.send_event(&companion_key_event(1));
        relay.send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_SHARE_ENDED,
            reason: wire::ROOM_SHARE_ENDED_STOPPED,
            ..wire::RoomEvent::default()
        });
        assert!(
            tokio::time::timeout(Duration::from_millis(200), h.events.recv())
                .await
                .is_err(),
            "skipped"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    #[test]
    fn an_ask_call_mint_says_ask() {
        assert_eq!(
            room_new_call_url_with("https://r.example", "", "", true).unwrap(),
            "https://r.example/room/new?call=1&ask=1"
        );
        assert_eq!(
            room_new_call_url_with("https://r.example", "c", "p", false).unwrap(),
            room_new_call_url("https://r.example", "c", "p").unwrap()
        );
    }

    #[test]
    fn credentials_never_reach_a_config_debug_string() {
        let cfg = RoomConfig {
            attach_secret: "att-secret".into(),
            create_secret: "cre-secret".into(),
            creator_token_hex: "c0ffee".into(),
            publish_secret: "pub-secret".into(),
            companion_key_hex: hex_encode(&KEY),
            pass_hex: "deadbeefdeadbeef".into(),
            ..companion_cfg()
        };
        let d = format!("{cfg:?}");
        for secret in [
            "att-secret",
            "cre-secret",
            "c0ffee",
            "pub-secret",
            TICKET_HEX,
            &hex_encode(&KEY),
            "deadbeef",
        ] {
            assert!(!d.contains(secret), "{secret} in {d}");
        }
        let ev = RoomAskEvent::Pass(vec![0xde; 16]);
        assert!(!format!("{ev:?}").contains("222"));
        assert!(
            companion_room_url("https://r.example", "abc", "", "").is_err(),
            "a companion URL needs a ticket or a key"
        );
        assert_eq!(
            room_url_with_pass("https://r.example", "abc", "", "", "00ff").unwrap(),
            "https://r.example/room/abc?pass=00ff"
        );
    }

    fn ask_cfg() -> RoomConfig {
        RoomConfig {
            want_caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK,
            ..join_cfg()
        }
    }

    fn ask_state(seq: u32) -> wire::RoomState<'static> {
        wire::RoomState {
            caps: wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK,
            ..snapshot(seq, vec![])
        }
    }

    /// AJ8 (docs/100 §5.4): a client that asks for ROOM_CAP_ASK keeps the
    /// setting (kept across a snapshot), the waiting list (cleared by one),
    /// hears answers, keeps its pass for its own redials, and is told of
    /// its removal, which ends the session without a redial.
    #[tokio::test]
    async fn an_ask_client_keeps_the_queue_the_setting_and_its_pass() {
        let (first, mut relay) = scripted();
        let (second, mut relay2) = scripted();
        let mut h = Harness::start(ask_cfg(), vec![Ok(first), Ok(second)]);
        let hello = relay.next().await;
        let hello = wire::parse_room_hello(&hello).unwrap();
        assert_ne!(hello.want_caps & wire::ROOM_CAP_ASK, 0);
        relay.send_state(&ask_state(3));
        next_summary(&mut h).await;
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_ASK_TO_JOIN,
            ask_flags: wire::ROOM_ASK_FLAG_ON | wire::ROOM_ASK_FLAG_KEEPER,
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert!(s.ask_to_join && s.keeper);
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_KNOCK_QUEUE,
            knocks: vec![
                wire::RoomKnockEntry {
                    knock_id: 2,
                    flags: wire::ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE,
                    waited: 40,
                    nickname: "Mikko",
                },
                wire::RoomKnockEntry {
                    knock_id: 5,
                    flags: 0,
                    waited: 3,
                    nickname: "Sanna",
                },
            ],
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert_eq!(
            s.knocks,
            vec![
                RoomKnocker {
                    knock_id: 2,
                    nickname: "Mikko".into(),
                    waited_secs: 40,
                    asked_before: true,
                },
                RoomKnocker {
                    knock_id: 5,
                    nickname: "Sanna".into(),
                    waited_secs: 3,
                    asked_before: false,
                },
            ]
        );
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_KNOCK_ANSWERED,
            knock_id: 2,
            knock_outcome: wire::ROOM_KNOCK_OUTCOME_LET_IN,
            knock_by: 9,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomAsk(RoomAskEvent::Answered {
                knock_id: 2,
                outcome: KnockAnswer::LetIn,
                by: 9,
            })
        );
        let s = next_summary(&mut h).await;
        assert_eq!(s.knocks.len(), 1, "the answered knock is not drawn");
        relay.send_event(&wire::RoomEvent {
            seq: 3,
            kind: wire::ROOM_EVENT_PASS,
            pass: &[0x77; wire::ROOM_PASS_SIZE],
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomAsk(RoomAskEvent::Pass(vec![0x77; wire::ROOM_PASS_SIZE]))
        );
        // A snapshot clears the queue and keeps the setting.
        relay.send_state(&ask_state(4));
        let s = next_summary(&mut h).await;
        assert!(s.knocks.is_empty() && s.ask_to_join && s.keeper);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), relay.from_client.recv())
                .await
                .is_err(),
            "out-of-sequence events never resync"
        );

        // The redial presents the pass.
        relay.close(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING));
        relay2.next().await;
        assert_eq!(
            h.dialer.urls.lock().unwrap()[1],
            format!(
                "https://relay.example:4433/room/lan-party?attach=k3y&pass={}",
                hex_encode(&[0x77; wire::ROOM_PASS_SIZE])
            )
        );
        relay2.send_state(&ask_state(9));
        relay2.send_event(&wire::RoomEvent {
            seq: 9,
            kind: wire::ROOM_EVENT_REMOVED,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomReconnecting { attempt: 1 }
        );
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomAsk(RoomAskEvent::Removed)
        );
        relay2.close(SessionClose::Code(wire::CLOSE_CODE_ROOM_REMOVED));
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomEnded {
                reason: ROOM_REMOVED_MESSAGE.into()
            }
        );
        tokio::time::timeout(Duration::from_secs(5), h.task)
            .await
            .expect("ends")
            .unwrap();
        assert_eq!(h.dialer.urls.lock().unwrap().len(), 2, "no redial");
    }

    /// AJ8 (docs/100 D12): the four commands, and a late answer's Gone as a
    /// call rejection the iOS layer can drop quietly.
    #[tokio::test]
    async fn ask_requests_write_their_commands() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(ask_cfg(), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&ask_state(1));
        next_summary(&mut h).await;
        h.requests.send(RoomRequest::Admit(0)).unwrap();
        let c = relay.next_command().await;
        assert_eq!((c.kind, c.knock_id), (wire::ROOM_COMMAND_ADMIT, 0));
        h.requests.send(RoomRequest::Decline(7)).unwrap();
        let c = relay.next_command().await;
        assert_eq!((c.kind, c.knock_id), (wire::ROOM_COMMAND_DECLINE, 7));
        h.requests.send(RoomRequest::SetAskToJoin(true)).unwrap();
        let c = relay.next_command().await;
        assert_eq!(
            (c.kind, c.ask_flags),
            (wire::ROOM_COMMAND_SET_ASK_TO_JOIN, wire::ROOM_ASK_FLAG_ON)
        );
        h.requests.send(RoomRequest::SetAskToJoin(false)).unwrap();
        assert_eq!(relay.next_command().await.ask_flags, 0);
        h.requests.send(RoomRequest::RemoveParticipant(3)).unwrap();
        let c = relay.next_command().await;
        assert_eq!((c.kind, c.participant_id), (wire::ROOM_COMMAND_REMOVE, 3));
        // Decline 0 is not a command the wire builds: dropped, the session
        // stays.
        h.requests.send(RoomRequest::Decline(0)).unwrap();
        relay.send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_COMMAND_REJECTED,
            command: wire::ROOM_COMMAND_ADMIT,
            reason: wire::ROOM_REJECT_GONE,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event().await,
            EngineEvent::RoomCall(RoomCallEvent::Rejected {
                command: wire::ROOM_COMMAND_ADMIT,
                reason: wire::ROOM_REJECT_GONE,
                message: String::new(),
            })
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R100 (docs/103 D3): every room session reads the relay's identity,
    /// whether or not it follows offers, and a stream it doesn't know never
    /// ends the session.
    #[tokio::test]
    async fn every_room_session_hands_the_relay_identity_on() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(watch_cfg(false), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        next_summary(&mut h).await;
        relay.send_uni(&[0x01, 0x7f, 0x00]);
        relay.send_uni(&offer_msg());
        let mut msg = Vec::new();
        wire::append_relay_identity(
            &mut msg,
            &wire::RelayIdentity {
                server_version: "1.50.0",
                name: "",
                notices: wire::RELAY_NOTICE_REPORTS,
                terms_url: "https://gawk.example/#/terms",
            },
        )
        .unwrap();
        relay.send_uni(&msg);
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomCall(RoomCallEvent::RelayIdentity {
                takes_reports: true,
                terms_url: "https://gawk.example/#/terms".into(),
            }),
            "the offer is skipped, the identity handed on"
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R100 (docs/103 D18): every room tells every participant who attached
    /// each stream, so a session without cameras learns it too; a
    /// RoomState clears the list until the relay sends it again.
    #[tokio::test]
    async fn stream_owners_reach_a_session_without_cameras() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(watch_cfg(false), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(4, vec![]));
        next_summary(&mut h).await;
        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_STREAM_OWNERS,
            stream_owners: vec![wire::RoomStreamOwner {
                broadcast_id: "ABCDEF".into(),
                participant_id: 7,
            }],
            ..wire::RoomEvent::default()
        });
        let s = next_summary(&mut h).await;
        assert_eq!(s.stream_owners.len(), 1);
        assert_eq!(
            (
                s.stream_owners[0].broadcast_id.as_str(),
                s.stream_owners[0].participant_id
            ),
            ("ABCDEF", 7)
        );
        relay.send_state(&snapshot(6, vec![]));
        assert!(next_summary(&mut h).await.stream_owners.is_empty());
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R100 (docs/103 D17): events keep a summary's snapshot ID, and every
    /// RoomState, a resync included, gets a new one, never 0.
    #[tokio::test]
    async fn every_room_state_gets_a_new_snapshot_id() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(watch_cfg(false), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(4, vec![]));
        let first = next_summary(&mut h).await.snapshot_id;
        assert_ne!(first, 0);
        relay.send_event(&wire::RoomEvent {
            seq: 4,
            kind: wire::ROOM_EVENT_STREAM_OWNERS,
            ..wire::RoomEvent::default()
        });
        assert_eq!(next_summary(&mut h).await.snapshot_id, first);
        relay.send_state(&snapshot(6, vec![]));
        let second = next_summary(&mut h).await.snapshot_id;
        assert!(second != 0 && second != first);
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// R100 (docs/103 D4, D5): a report is written as RoomCommandReport,
    /// its ack handed on by ID, and an older relay's refusal as a call
    /// rejection naming the report command.
    #[tokio::test]
    async fn a_report_is_written_and_its_ack_handed_on() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(watch_cfg(false), vec![Ok(conn)]);
        relay.next().await;
        relay.send_state(&snapshot(1, vec![]));
        next_summary(&mut h).await;
        h.requests
            .send(RoomRequest::Report {
                report_id: 7,
                category: wire::REPORT_CATEGORY_HARASSMENT,
                target: ReportTarget::Person(3),
                note: "said things".into(),
            })
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(c.kind, wire::ROOM_COMMAND_REPORT);
        assert_eq!(c.report_id, 7);
        assert_eq!(c.report.category, wire::REPORT_CATEGORY_HARASSMENT);
        assert_eq!(c.report.note, "said things");
        assert_eq!(
            (c.report_target.kind, c.report_target.participant_id),
            (wire::REPORT_TARGET_PERSON, 3)
        );
        h.requests
            .send(RoomRequest::Report {
                report_id: 8,
                category: wire::REPORT_CATEGORY_OTHER,
                target: ReportTarget::VoiceUser {
                    session: 41,
                    name: "Pekka".into(),
                },
                note: String::new(),
            })
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(
            (c.report_target.voice_session, c.report_target.voice_name),
            (41, "Pekka")
        );
        h.requests
            .send(RoomRequest::Report {
                report_id: 9,
                category: wire::REPORT_CATEGORY_SPAM,
                target: ReportTarget::Stream("K7XQ2M".into()),
                note: String::new(),
            })
            .unwrap();
        let c = relay.next_command().await;
        assert_eq!(c.report_target.broadcast_id, "K7XQ2M");
        relay.send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_REPORT_ACK,
            report_id: 7,
            ..wire::RoomEvent::default()
        });
        assert_eq!(
            h.event_not_state().await,
            EngineEvent::RoomCall(RoomCallEvent::ReportAck { report_id: 7 })
        );
        relay.send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_COMMAND_REJECTED,
            command: wire::ROOM_COMMAND_REPORT,
            reason: wire::ROOM_REJECT_UNSUPPORTED,
            ..wire::RoomEvent::default()
        });
        assert!(matches!(
            h.event_not_state().await,
            EngineEvent::RoomCall(RoomCallEvent::Rejected {
                command: wire::ROOM_COMMAND_REPORT,
                ..
            })
        ));
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// AJ8 (docs/100 D11): a relay older than R97 refuses the ask bit with
    /// 400; it goes first, and the camera bit stays. A relay older than R89
    /// then refuses the camera bit too.
    #[tokio::test]
    async fn a_hello_refused_for_its_ask_bit_drops_it_before_the_camera_bit() {
        let (a, mut r1) = scripted();
        let (b, mut r2) = scripted();
        let (c, mut r3) = scripted();
        let mut h = Harness::start(ask_cfg(), vec![Ok(a), Ok(b), Ok(c)]);
        let caps = |m: Vec<u8>| wire::parse_room_hello(&m).unwrap().want_caps;
        assert_eq!(
            caps(r1.next().await),
            wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK
        );
        r1.close(SessionClose::Code(400));
        assert_eq!(
            caps(r2.next().await),
            wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA
        );
        r2.close(SessionClose::Code(400));
        assert_eq!(caps(r3.next().await), wire::ROOM_CAP_VOICE);
        r3.send_state(&snapshot(1, vec![]));
        next_summary(&mut h).await;
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// A session that did not ask for ROOM_CAP_ASK (the desktop
    /// broadcasters) skips the ask events: no summary change, no resync.
    #[tokio::test]
    async fn a_session_without_the_ask_bit_skips_the_ask_events() {
        let (conn, mut relay) = scripted();
        let mut h = Harness::start(join_cfg(), vec![Ok(conn)]);
        assert_eq!(
            wire::parse_room_hello(&relay.next().await)
                .unwrap()
                .want_caps,
            0
        );
        relay.send_state(&snapshot(1, vec![]));
        next_summary(&mut h).await;
        for ev in [
            wire::RoomEvent {
                seq: 1,
                kind: wire::ROOM_EVENT_ASK_TO_JOIN,
                ask_flags: wire::ROOM_ASK_FLAG_ON,
                ..wire::RoomEvent::default()
            },
            wire::RoomEvent {
                seq: 1,
                kind: wire::ROOM_EVENT_KNOCK_QUEUE,
                knocks: vec![wire::RoomKnockEntry {
                    knock_id: 1,
                    flags: 0,
                    waited: 0,
                    nickname: "x",
                }],
                ..wire::RoomEvent::default()
            },
            wire::RoomEvent {
                seq: 1,
                kind: wire::ROOM_EVENT_KNOCK_ANSWERED,
                knock_id: 1,
                knock_outcome: wire::ROOM_KNOCK_OUTCOME_EXPIRED,
                ..wire::RoomEvent::default()
            },
        ] {
            relay.send_event(&ev);
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(200), h.events.recv())
                .await
                .is_err()
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(50), relay.from_client.recv())
                .await
                .is_err()
        );
        h.stop.send(true).unwrap();
        let _ = h.task.await;
    }

    /// AJ12: no log call, in the engine or the desktop shells, takes the
    /// share ticket, the companion key or a pass (docs/100 §5.11, D19).
    #[test]
    fn no_log_call_takes_a_share_ticket_a_companion_key_or_a_pass() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut dirs = vec![root.join("src")];
        let desktop = root.join("../../../gawk-broadcast-desktop/crates");
        if let Ok(rd) = std::fs::read_dir(&desktop) {
            dirs.extend(rd.flatten().map(|e| e.path().join("src")));
        }
        let mut files = Vec::new();
        while let Some(d) = dirs.pop() {
            let Ok(rd) = std::fs::read_dir(&d) else {
                continue;
            };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    dirs.push(p);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    files.push(p);
                }
            }
        }
        assert!(files.len() > 20, "the walk found the sources");
        let forbidden = [
            "share_ticket",
            "ShareTicket",
            "expose()",
            "companion_key",
            "pass_hex",
            "RoomAskEvent::Pass",
        ];
        let macros = [
            "log::",
            "tracing::",
            "info!(",
            "warn!(",
            "error!(",
            "debug!(",
            "trace!(",
            "println!(",
            "eprintln!(",
            "print!(",
            "eprint!(",
        ];
        for f in files {
            let src = std::fs::read_to_string(&f).unwrap();
            for m in macros {
                for (at, _) in src.match_indices(m) {
                    // The macro's arguments: up to its closing parenthesis.
                    let rest = &src[at..];
                    let Some(open) = rest.find('(') else { continue };
                    let mut depth = 0i32;
                    let mut end = rest.len();
                    for (i, ch) in rest[open..].char_indices() {
                        match ch {
                            '(' => depth += 1,
                            ')' => {
                                depth -= 1;
                                if depth == 0 {
                                    end = open + i;
                                    break;
                                }
                            }
                            _ => {}
                        }
                    }
                    let args = &rest[..end];
                    for word in forbidden {
                        assert!(
                            !args.contains(word),
                            "{}: a log call takes {word}: {args}",
                            f.display()
                        );
                    }
                }
            }
        }
    }
}
