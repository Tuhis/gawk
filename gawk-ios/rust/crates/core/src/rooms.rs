//! Joining, as Swift sees it (docs/67 D20, D21): `gawk://` links read by
//! the shared parser every native app uses (`engine::link`, docs/68 D1–D2),
//! never re-parsed here, and a room watched for its roster so the room
//! view can subscribe to each attached broadcast. The room field's input,
//! the room link and the watch link are the engine's too (docs/60 D8,
//! docs/70 D16).

use crate::call::{
    self, CameraStatus, RoomCameraInfo, StreamOwner, ViewTickets, VoiceMember, VoiceStatus,
};
use crate::camera::{self, Act, CamMsg, CameraCfg, CameraCtl};
use gawk_engine::link::{self, Link};
use gawk_engine::room::{
    self, Identity, KnockAnswer, RoomAskEvent, RoomCallEvent, RoomConfig, RoomRequest, RoomSummary,
};
use gawk_engine::session::EngineEvent;
use gawk_engine::transport::WtRoomDialer;
use gawk_engine::{RoomGrant as EngineGrant, RoomInput as EngineInput};
use gawk_voice::call::{CallHost, CallStatus, VoiceCall};
use gawk_voice::gate::TalkMode;
use gawk_voice::session::WtVoiceDialer;
use gawk_wire as wire;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tokio::sync::{mpsc, watch};

/// A `gawk://` link (docs/68 D1). `relay` is a server other than the
/// default fleet; `None` means the default fleet (D20: a non-default one
/// shows docs/40's persistent strip).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum GawkLink {
    Watch {
        id: String,
        relay: Option<String>,
    },
    Room {
        code: String,
        nick: Option<String>,
        relay: Option<String>,
    },
    Broadcast {
        room: Option<String>,
        nick: Option<String>,
        relay: Option<String>,
    },
    /// R74 (docs/76 §6.1 item 5): a server to save and select. `relay` is
    /// never the default fleet; `cert_hashes` (lowercase hex, at most two)
    /// is non-empty only for a relay on a private IP literal, and pins it.
    Server {
        relay: String,
        cert_hashes: Vec<String>,
        label: Option<String>,
    },
}

/// A parsed link and the parameters it dropped (by name only: a dropped
/// value may be a secret, docs/68 D1).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ParsedLink {
    pub link: GawkLink,
    pub dropped: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Error, thiserror::Error)]
pub enum LinkError {
    #[error("{message}")]
    Invalid { code: String, message: String },
}

/// Reads a `gawk://` link the way the desktop apps do.
#[uniffi::export]
pub fn parse_gawk_link(raw: String) -> Result<ParsedLink, LinkError> {
    let parsed = link::parse(&raw).map_err(|e| LinkError::Invalid {
        code: e.code().into(),
        message: e.to_string(),
    })?;
    let link = match parsed.link {
        Link::Watch { id, relay } => GawkLink::Watch { id, relay },
        Link::Room { code, nick, relay } => GawkLink::Room { code, nick, relay },
        // R97's `share=` is the desktop app's alone (docs/100 §5.11): the
        // iOS app never joins as a companion, so the ticket goes no further.
        Link::Broadcast {
            room, nick, relay, ..
        } => GawkLink::Broadcast { room, nick, relay },
        Link::Server {
            relay,
            cert_hashes,
            label,
        } => GawkLink::Server {
            relay,
            cert_hashes,
            label,
        },
    };
    Ok(ParsedLink {
        link,
        dropped: parsed.dropped.into_iter().map(|d| d.param).collect(),
    })
}

/// One attached broadcast in a room.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RoomTile {
    pub broadcast_id: String,
    pub label: String,
    /// Clear while its broadcaster is away (within the grace).
    pub live: bool,
    pub viewer_count: u32,
}

/// One person in the room (docs/70 D20's People).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RoomPerson {
    pub id: u16,
    pub nickname: String,
    /// Owns an attached stream; otherwise watching.
    pub streaming: bool,
}

/// R97 (docs/100 §5.4): one person waiting to be let in, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Knocker {
    /// What Let in and Decline name.
    pub knock_id: u16,
    pub nickname: String,
    /// How long they had waited when the queue was sent, in seconds.
    pub waited_secs: u16,
    /// This address was declined before in this call (D9): "asked before".
    pub asked_before: bool,
}

/// How a knock was answered (KnockAnswered's outcome).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum KnockAnswerKind {
    LetIn,
    Declined,
    Cancelled,
    Expired,
}

impl From<KnockAnswer> for KnockAnswerKind {
    fn from(a: KnockAnswer) -> Self {
        match a {
            KnockAnswer::LetIn => KnockAnswerKind::LetIn,
            KnockAnswer::Declined => KnockAnswerKind::Declined,
            KnockAnswer::Cancelled => KnockAnswerKind::Cancelled,
            KnockAnswer::Expired => KnockAnswerKind::Expired,
        }
    }
}

/// R97 (docs/100 D5): a knock was answered, for the line under People's
/// Waiting list ("Kimmo let Sanna in."). The names are the ones the room
/// last showed: the knock's from the queue it was in, the answerer's from
/// the roster. Either may be empty when the room never showed it.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct KnockAnswered {
    pub knock_id: u16,
    pub outcome: KnockAnswerKind,
    /// Who asked.
    pub name: String,
    /// Who answered: their participant ID (0 for cancelled and expired),
    /// their name, and whether it was you.
    pub by_id: u16,
    pub by_name: String,
    pub by_you: bool,
}

/// R97 (docs/100 D12): the Ask to join commands, for a refusal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum AskAction {
    LetIn,
    Decline,
    SetAskToJoin,
    Remove,
}

impl AskAction {
    fn from_command(command: u8) -> Option<AskAction> {
        Some(match command {
            wire::ROOM_COMMAND_ADMIT => AskAction::LetIn,
            wire::ROOM_COMMAND_DECLINE => AskAction::Decline,
            wire::ROOM_COMMAND_SET_ASK_TO_JOIN => AskAction::SetAskToJoin,
            wire::ROOM_COMMAND_REMOVE => AskAction::Remove,
            _ => return None,
        })
    }
}

/// The room's picture, replaced on every change.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RoomView {
    pub code: String,
    pub display_name: String,
    pub participants: u32,
    pub tiles: Vec<RoomTile>,
    /// Everyone in the room, in the relay's order (docs/70 D20).
    pub people: Vec<RoomPerson>,
    /// This participant's `id` in `people` ("Sam (you)").
    pub your_id: u16,
    /// This participant holds the creator grant (docs/70 D18).
    pub creator: bool,
    /// A minted room; a static room is the operator's slug.
    pub dynamic: bool,
    /// This participant may attach a stream.
    pub attach_ok: bool,
    /// R94 (docs/98): the room's voice is live (a watcher started with
    /// `call` only; always false otherwise).
    #[uniffi(default)]
    pub voice_capable: bool,
    /// The room has cameras (a `call` watcher only).
    #[uniffi(default)]
    pub cameras_capable: bool,
    /// Voice can be joined right now (the bridge's observer is in the
    /// channel); false shows "Voice is unavailable right now."
    #[uniffi(default)]
    pub voice_available: bool,
    /// Who is in voice, gawk users and native Mumble users alike.
    #[uniffi(default)]
    pub voice: Vec<VoiceMember>,
    /// Every camera in the room.
    #[uniffi(default)]
    pub cameras: Vec<RoomCameraInfo>,
    /// Who attached each stream.
    #[uniffi(default)]
    pub stream_owners: Vec<StreamOwner>,
    /// R91 (docs/95 D13, D14): the bridge locked the call's Mumble channel
    /// and read the lock back — "Only people in this call can hear you."
    #[uniffi(default)]
    pub voice_private: bool,
    /// The creator grant (hex) this watcher holds — from its own call
    /// mint, or the one it was started with — so leaving and Rejoin keeps
    /// the person who started a call its creator. Empty otherwise.
    #[uniffi(default)]
    pub creator_token_hex: String,
    /// R97 (docs/100 D11, D15): the relay granted `ROOM_CAP_ASK`, so it
    /// understands Ask to join (a `call` watcher only). Clear in a call
    /// the creator asked to ask, the invite card says the server doesn't
    /// support it.
    #[uniffi(default)]
    pub ask_capable: bool,
    /// R97's AskToJoin event (D10, D26): the call asks before people join,
    /// and you are a keeper — the creator of a call, or in a static room
    /// someone who joined with its attach secret — who may switch it and
    /// remove people. Both clear until the event arrives.
    #[uniffi(default)]
    pub ask_to_join: bool,
    #[uniffi(default)]
    pub keeper: bool,
    /// Who is waiting to be let in, oldest first (KnockQueue).
    #[uniffi(default)]
    pub knocks: Vec<Knocker>,
}

/// The engine's room summary as Swift sees it, for the viewer's room and
/// the broadcaster's alike.
pub(crate) fn room_view(s: RoomSummary) -> RoomView {
    let voice = call::voice_members(&s);
    let cameras = call::cameras(&s);
    let stream_owners = call::stream_owners(&s);
    RoomView {
        voice_capable: s.caps & wire::ROOM_CAP_VOICE != 0,
        cameras_capable: s.caps & wire::ROOM_CAP_CAMERA != 0,
        voice_available: s.voice_available,
        voice_private: s.voice_private,
        creator_token_hex: String::new(),
        ask_capable: s.caps & wire::ROOM_CAP_ASK != 0,
        ask_to_join: s.ask_to_join,
        keeper: s.keeper,
        knocks: s
            .knocks
            .iter()
            .map(|k| Knocker {
                knock_id: k.knock_id,
                nickname: k.nickname.clone(),
                waited_secs: k.waited_secs,
                asked_before: k.asked_before,
            })
            .collect(),
        voice,
        cameras,
        stream_owners,
        code: s.code,
        display_name: s.display_name,
        participants: s.participants,
        tiles: s
            .attachments
            .into_iter()
            .map(|a| RoomTile {
                broadcast_id: a.broadcast_id,
                label: a.label,
                live: a.live,
                viewer_count: a.viewer_count,
            })
            .collect(),
        people: s
            .people
            .into_iter()
            .map(|p| RoomPerson {
                id: p.id,
                nickname: p.nickname,
                streaming: p.streaming,
            })
            .collect(),
        your_id: s.your_id,
        creator: s.creator,
        dynamic: s.dynamic,
        attach_ok: s.attach_ok,
    }
}

/// Implemented in Swift; called on the room's thread.
#[uniffi::export(with_foreign)]
pub trait RoomListener: Send + Sync {
    fn on_room(&self, room: RoomView);
    /// Reconnecting the control session (attempt counter).
    fn on_reconnecting(&self, attempt: u32);
    /// Over for good: the room ended, the join was refused, or a reconnect
    /// gave up. The tiles' own viewers are untouched.
    fn on_ended(&self, reason: String);
    /// R74 (docs/76 item 43.3): a fresh local-relay offer home sent on the
    /// room session of a watcher started with `follow_offers`. The app
    /// probes it (`probe_local_relay`) and, when a candidate answers,
    /// watches the same room code there: one reconnect, once.
    fn on_local_relay_offer(&self, offer: crate::localrelay::LocalRelayOffer);
    /// R94 (docs/98): the voice controller's state changed.
    fn on_voice(&self, status: VoiceStatus);
    /// R94 (docs/93 D22): the room's view ticket for its cameras (hex),
    /// what every face's viewer subscribes with. `fresh_session`: the room
    /// session is new, so faces dialed with the old ticket must dial again.
    fn on_camera_view_ticket(&self, ticket_hex: String, fresh_session: bool);
    /// R94 (docs/98 D8): this participant's camera changed state.
    fn on_camera(&self, status: CameraStatus);
    /// R97 (docs/100 D5): a knock was answered, cancelled or expired.
    fn on_knock_answered(&self, answer: KnockAnswered);
    /// R97 (docs/100 §5.5): your pass for the call's open period (hex), to
    /// keep as the room grant a later join presents. The session already
    /// presents it on its own redials. A credential: never log it.
    fn on_pass(&self, pass_hex: String);
    /// R97 (docs/100 D13): a keeper removed you. `on_ended` follows, and
    /// the session does not reconnect; to come back, ask to join again.
    fn on_removed(&self);
    /// R97 (docs/100 D12): the relay refused an Ask to join command.
    /// `gone`: the knock was already answered or the person left (D5) —
    /// someone else was quicker, nothing to say.
    fn on_ask_refused(&self, action: AskAction, gone: bool);
}

/// Hands one room session event to Swift's listener.
fn deliver(listener: &dyn RoomListener, e: EngineEvent) {
    match e {
        EngineEvent::RoomState(s) => listener.on_room(room_view(s)),
        EngineEvent::RoomReconnecting { attempt } => listener.on_reconnecting(attempt),
        EngineEvent::RoomEnded { reason } => listener.on_ended(reason),
        EngineEvent::LocalRelayOffer(o) => listener.on_local_relay_offer((&o).into()),
        // R97 (docs/100 D13): any session can be removed.
        EngineEvent::RoomAsk(RoomAskEvent::Removed) => listener.on_removed(),
        _ => {}
    }
}

/// How many knock names the loop remembers: a KnockAnswered may come after
/// the queue that dropped its knock.
const RECENT_KNOCKS: usize = 64;

/// The call's requests to the watcher's loop (R94).
enum Ctl {
    FacesWanted(bool),
    Camera(bool),
}

/// The voice controller's host: tickets through the room session, status
/// to Swift.
struct VoiceHost {
    requests: mpsc::UnboundedSender<RoomRequest>,
    listener: Arc<dyn RoomListener>,
}

impl CallHost for VoiceHost {
    fn request_ticket(&self) {
        let _ = self.requests.send(RoomRequest::VoiceJoin);
    }
    fn status(&self, status: CallStatus) {
        self.listener.on_voice(status.into());
    }
}

/// A room watched for its roster. Dropping it (or [`RoomWatcher::stop`])
/// leaves the room.
#[derive(uniffi::Object)]
pub struct RoomWatcher {
    stop: Mutex<Option<watch::Sender<bool>>>,
    /// Held for the session: the room reads a closed channel as a stop.
    requests: mpsc::UnboundedSender<RoomRequest>,
    /// R94: the call's controls (`call` watchers only).
    ctl: mpsc::UnboundedSender<Ctl>,
    voice: Arc<Mutex<Option<VoiceCall>>>,
    #[allow(dead_code)]
    pub(crate) camera_slot: camera::Slot,
    /// R94 (docs/98): the screen this participant shares into the room,
    /// which its room session attaches; held for the session (a closed
    /// channel reads as a stop).
    share: watch::Sender<Option<Identity>>,
    /// Bumped on every share attach, so a publish resume re-attaches.
    share_generation: AtomicU64,
}

/// What the watcher's loop keeps between events (R94).
struct CallLoop {
    listener: Arc<dyn RoomListener>,
    requests: mpsc::UnboundedSender<RoomRequest>,
    voice: Option<VoiceCall>,
    faces: ViewTickets,
    camera: CameraCtl,
    last: Option<RoomSummary>,
    /// A reconnect is under way: the next snapshot is a new session.
    reconnecting: bool,
    /// The creator grant this watcher holds (its start parameter, or its
    /// own call mint's), shown on every room view.
    creator_token_hex: String,
    /// R97: the names of knocks seen lately, by knock ID, newest last.
    recent_knocks: Vec<(u16, String)>,
}

impl CallLoop {
    fn acts(&self, acts: Vec<Act>) {
        for a in acts {
            match a {
                Act::Request(r) => {
                    let _ = self.requests.send(r);
                }
                Act::Status(s) => self.listener.on_camera(s),
            }
        }
    }

    fn faces_due(&mut self) {
        if self.faces.due(Instant::now()) {
            let _ = self.requests.send(RoomRequest::CameraWatch);
        }
    }

    fn event(&mut self, e: EngineEvent) {
        let now = Instant::now();
        match e {
            EngineEvent::RoomState(s) => {
                let new_session =
                    self.reconnecting || self.last.as_ref().is_some_and(|l| l.your_id != s.your_id);
                self.reconnecting = false;
                if new_session {
                    if let Some(v) = &self.voice {
                        v.room_reset();
                    }
                    self.faces.reset();
                }
                if let Some(v) = &self.voice
                    && s.caps & wire::ROOM_CAP_VOICE == 0
                {
                    v.leave();
                }
                let acts = self.camera.on_room(&s, new_session, now);
                self.acts(acts);
                for k in &s.knocks {
                    self.recent_knocks.retain(|(id, _)| *id != k.knock_id);
                    self.recent_knocks.push((k.knock_id, k.nickname.clone()));
                }
                let over = self.recent_knocks.len().saturating_sub(RECENT_KNOCKS);
                self.recent_knocks.drain(..over);
                self.last = Some(s.clone());
                self.listener.on_room(RoomView {
                    creator_token_hex: self.creator_token_hex.clone(),
                    ..room_view(s)
                });
                self.faces_due();
            }
            EngineEvent::RoomCreated {
                creator_token_hex, ..
            } => {
                // The first snapshot of a call this watcher minted follows.
                self.creator_token_hex = creator_token_hex;
            }
            EngineEvent::RoomReconnecting { attempt } => {
                self.reconnecting = true;
                self.listener.on_reconnecting(attempt);
            }
            EngineEvent::RoomCall(c) => match c {
                RoomCallEvent::VoiceTicket { url, ticket } => {
                    if let Some(v) = &self.voice {
                        v.ticket(url, ticket);
                    }
                }
                RoomCallEvent::CameraViewTicket { ttl_ms, ticket } => {
                    let fresh = self.faces.usable(now).is_none();
                    self.faces.answered(ticket.clone(), ttl_ms, now);
                    self.listener
                        .on_camera_view_ticket(room::hex_encode(&ticket), fresh);
                }
                RoomCallEvent::CameraTicket { nonce, ticket } => {
                    let acts = self.camera.on_ticket(nonce, ticket, now);
                    self.acts(acts);
                }
                RoomCallEvent::Rejected {
                    command, reason, ..
                } => match command {
                    wire::ROOM_COMMAND_VOICE_JOIN => {
                        if let Some(v) = &self.voice {
                            v.rejected(reason);
                        }
                    }
                    wire::ROOM_COMMAND_CAMERA_START | wire::ROOM_COMMAND_CAMERA_ATTACH => {
                        let acts = self.camera.on_rejected(command, reason, now);
                        self.acts(acts);
                    }
                    other => {
                        if let Some(action) = AskAction::from_command(other) {
                            self.listener
                                .on_ask_refused(action, reason == wire::ROOM_REJECT_GONE);
                        }
                    }
                },
            },
            EngineEvent::RoomAsk(a) => match a {
                RoomAskEvent::Answered {
                    knock_id,
                    outcome,
                    by,
                } => {
                    let name = self
                        .recent_knocks
                        .iter()
                        .rev()
                        .find(|(id, _)| *id == knock_id)
                        .map(|(_, n)| n.clone())
                        .unwrap_or_default();
                    let (by_name, by_you) = match &self.last {
                        Some(l) if by != 0 => (
                            l.people
                                .iter()
                                .find(|p| p.id == by)
                                .map(|p| p.nickname.clone())
                                .unwrap_or_default(),
                            by == l.your_id,
                        ),
                        _ => (String::new(), false),
                    };
                    self.listener.on_knock_answered(KnockAnswered {
                        knock_id,
                        outcome: outcome.into(),
                        name,
                        by_id: by,
                        by_name,
                        by_you,
                    });
                }
                RoomAskEvent::Pass(p) => self.listener.on_pass(room::hex_encode(&p)),
                RoomAskEvent::Removed => self.listener.on_removed(),
            },
            other => deliver(self.listener.as_ref(), other),
        }
    }

    fn ctl(&mut self, c: Ctl) {
        match c {
            Ctl::FacesWanted(on) => {
                self.faces.wanted = on;
                self.faces_due();
            }
            Ctl::Camera(on) => {
                let acts = self.camera.want(on, self.last.as_ref(), Instant::now());
                self.acts(acts);
            }
        }
    }

    fn next_wake(&self) -> tokio::time::Instant {
        let now = Instant::now();
        let mut d = self.faces.next_check(now);
        if let Some(t) = self.camera.next_deadline() {
            d = d.min(t.saturating_duration_since(now));
        }
        tokio::time::Instant::now() + d.max(std::time::Duration::from_millis(20))
    }
}

#[uniffi::export]
impl RoomWatcher {
    /// `cert_hashes`: the server's pins (R74; lowercase hex), empty — the
    /// default — for the system store. `follow_offers` (R74, docs/76 item
    /// 43): this participant is on home and would follow a local-relay
    /// offer, so every `/room` CONNECT says `lr=1` and home's `0x19`
    /// reaches [`RoomListener::on_local_relay_offer`]. Leave it off on the
    /// PoP the room switched to, and for the join probe.
    ///
    /// `call` (R94, docs/98 D9): this watcher is the room player, which
    /// joins the call — it asks the relay for voice and cameras, and the
    /// `voice_*` and `camera_*` methods work. Leave it off for the join
    /// probe.
    ///
    /// `mint_call` (R94, docs/95 D2): start a call — `code` is "" and the
    /// relay mints a room with cameras (and voice where it has a bridge)
    /// and no broadcast, presenting `create_secret` and `publish_secret`
    /// when set. A relay without `-room-calls` ends it at once with "This
    /// server doesn't offer calls." `creator_token_hex`: join `code` with
    /// this creator grant (Rejoin after leaving a call you started).
    ///
    /// R97 (docs/100, AJ8): `attach_secret` is a static room's attach key
    /// (`?attach=`), which walks into a static room that asks and makes
    /// you one of its keepers (D26); `pass_hex` a pass from a knock's Let
    /// in or an earlier join (`?pass=`, D4); `mint_ask` asks a call mint
    /// for Ask to join (`ask=1`, D1), which the app trusts only once the
    /// room's AskToJoin event says it is on (D15). A `call` watcher also
    /// asks the relay for `ROOM_CAP_ASK`; an older relay that refuses it
    /// gets the hello again without it (the engine drops the bit).
    #[uniffi::constructor(default(
        cert_hashes = [],
        follow_offers = false,
        call = false,
        mint_call = false,
        create_secret = "",
        publish_secret = "",
        creator_token_hex = "",
        attach_secret = "",
        pass_hex = "",
        mint_ask = false
    ))]
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        relay_url: String,
        code: String,
        nickname: String,
        insecure: bool,
        listener: Arc<dyn RoomListener>,
        cert_hashes: Vec<String>,
        follow_offers: bool,
        call: bool,
        mint_call: bool,
        create_secret: String,
        publish_secret: String,
        creator_token_hex: String,
        attach_secret: String,
        pass_hex: String,
        mint_ask: bool,
    ) -> Arc<Self> {
        let pins = gawk_engine::transport::cert_hashes_from_hex(&cert_hashes);
        let (stop_tx, stop_rx) = watch::channel(false);
        let (requests, requests_rx) = mpsc::unbounded_channel();
        let (ctl, mut ctl_rx) = mpsc::unbounded_channel();
        let voice: Arc<Mutex<Option<VoiceCall>>> = Arc::default();
        let (cam_tx, mut cam_rx) = mpsc::unbounded_channel::<CamMsg>();
        let (share, share_rx) = watch::channel(None);
        let start_token = creator_token_hex.clone();
        let camera = CameraCtl::new(
            CameraCfg {
                relay_url: relay_url.clone(),
                origin: gawk_engine::defaults::origin().to_owned(),
                insecure,
                cert_hashes: pins.clone(),
            },
            camera::real_connect(),
            cam_tx,
        );
        let camera_slot = camera.slot.clone();
        let (loop_requests, loop_voice) = (requests.clone(), voice.clone());
        let origin = gawk_engine::defaults::origin().to_owned();
        std::thread::Builder::new()
            .name("gawk-room".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("a tokio runtime");
                rt.block_on(async move {
                    let (tx, mut rx) = mpsc::unbounded_channel();
                    let cfg = RoomConfig {
                        relay_url,
                        origin: origin.clone(),
                        insecure,
                        code: if mint_call { String::new() } else { code },
                        nickname,
                        follow_offers,
                        mint_call,
                        create_secret,
                        publish_secret,
                        creator_token_hex,
                        attach_secret,
                        pass_hex,
                        mint_ask: mint_call && mint_ask,
                        want_caps: call_caps(call),
                        ..RoomConfig::default()
                    };
                    let voice_call = call.then(|| {
                        VoiceCall::new(
                            &tokio::runtime::Handle::current(),
                            Arc::new(WtVoiceDialer {
                                origin: origin.clone(),
                                insecure,
                                pins: pins.clone(),
                            }),
                            Arc::new(VoiceHost {
                                requests: loop_requests.clone(),
                                listener: listener.clone(),
                            }),
                        )
                    });
                    *loop_voice.lock().unwrap() = voice_call.clone();
                    let dialer = Arc::new(WtRoomDialer {
                        origin,
                        insecure,
                        pins,
                    });
                    let session = tokio::spawn(room::watch_room_with_identity(
                        cfg,
                        dialer,
                        tx,
                        stop_rx,
                        requests_rx,
                        share_rx,
                    ));
                    let mut lp = CallLoop {
                        listener: listener.clone(),
                        requests: loop_requests,
                        voice: voice_call,
                        faces: ViewTickets::default(),
                        camera,
                        last: None,
                        reconnecting: false,
                        creator_token_hex: start_token,
                        recent_knocks: Vec::new(),
                    };
                    loop {
                        let wake = lp.next_wake();
                        tokio::select! {
                            e = rx.recv() => match e {
                                Some(e) => lp.event(e),
                                None => break,
                            },
                            Some(c) = ctl_rx.recv() => lp.ctl(c),
                            Some(m) = cam_rx.recv() => {
                                let acts = lp.camera.on_msg(m, Instant::now());
                                lp.acts(acts);
                            }
                            _ = tokio::time::sleep_until(wake) => {
                                lp.faces_due();
                                let acts = lp.camera.on_timer(Instant::now());
                                lp.acts(acts);
                            }
                        }
                    }
                    if let Some(v) = &lp.voice {
                        v.leave();
                    }
                    let acts = lp.camera.want(false, None, Instant::now());
                    drop(acts);
                    let _ = session.await;
                });
            })
            .expect("spawn the room thread");
        Arc::new(Self {
            stop: Mutex::new(Some(stop_tx)),
            requests,
            ctl,
            voice,
            camera_slot,
            share,
            share_generation: AtomicU64::new(0),
        })
    }

    // --- R94 (docs/98): the call -----------------------------------------

    /// Join voice (`listen_only`: never opens the microphone), or Try
    /// again after a failure. The app opens the microphone first.
    pub fn voice_join(&self, listen_only: bool) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.join(listen_only);
        }
    }

    pub fn voice_leave(&self) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.leave();
        }
    }

    pub fn voice_set_muted(&self, muted: bool) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.set_muted(muted);
        }
    }

    pub fn voice_set_deafened(&self, deafened: bool) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.set_deafened(deafened);
        }
    }

    /// Voice activity at `threshold_db` (dBFS), or push to talk.
    pub fn voice_set_mode(&self, push_to_talk: bool, threshold_db: f32) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.set_mode(if push_to_talk {
                TalkMode::PushToTalk
            } else {
                TalkMode::VoiceActivity {
                    threshold_db: threshold_db.clamp(
                        gawk_voice::gate::MIN_THRESHOLD_DB,
                        gawk_voice::gate::MAX_THRESHOLD_DB,
                    ),
                }
            });
        }
    }

    /// Push to talk: the button is down.
    pub fn voice_set_talking(&self, held: bool) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.set_talking(held);
        }
    }

    /// A voice member's volume, 0–2 (0–200 %), by Mumble session.
    pub fn voice_set_volume(&self, session: u32, gain: f32) {
        if let Some(v) = self.voice.lock().unwrap().as_ref() {
            v.set_gain(session, gain);
        }
    }

    /// Microphone samples, 48 kHz mono float, any length.
    pub fn voice_push_mic(&self, samples: Vec<f32>) {
        let v = self.voice.lock().unwrap().clone();
        if let Some(v) = v {
            v.push_mic(&samples);
        }
    }

    /// `frames` samples of received voice, 48 kHz mono float.
    pub fn voice_render(&self, frames: u32) -> Vec<f32> {
        let v = self.voice.lock().unwrap().clone();
        match v {
            Some(v) => v.render(frames as usize),
            None => vec![0.0; frames as usize],
        }
    }

    /// The Mumble sessions speaking now (the speaking rings).
    pub fn voice_speaking(&self) -> Vec<u32> {
        let v = self.voice.lock().unwrap().clone();
        v.map(|v| v.speaking()).unwrap_or_default()
    }

    /// Whether you are being sent now (your own ring).
    pub fn voice_sending(&self) -> bool {
        let v = self.voice.lock().unwrap().clone();
        v.is_some_and(|v| v.sending())
    }

    /// Faces are on screen: keep a view ticket (docs/93 D22), delivered
    /// through `on_camera_view_ticket`.
    pub fn camera_set_faces_wanted(&self, wanted: bool) {
        let _ = self.ctl.send(Ctl::FacesWanted(wanted));
    }

    /// The camera button: on (also Try again) or off. The app opens the
    /// camera first and pushes its frames once the status is Starting.
    pub fn camera_set_on(&self, on: bool) {
        let _ = self.ctl.send(Ctl::Camera(on));
    }

    /// Renames you in the room (docs/70 D20): SetNickname on the wire, cut
    /// to the wire's 32 bytes. The relay pushes the renamed participant
    /// back, so a later `on_room` shows it. A rename before the room is
    /// joined goes out with the join.
    pub fn set_nickname(&self, nickname: String) {
        let _ = self.requests.send(RoomRequest::SetNickname(nickname));
    }

    /// R97 (docs/100 D5, D12): let a knocker in (0 lets in everyone
    /// waiting). Anyone in the call may; the first answer wins, and a later
    /// one comes back through `on_ask_refused` with `gone`.
    pub fn knock_admit(&self, knock_id: u16) {
        let _ = self.requests.send(RoomRequest::Admit(knock_id));
    }

    /// R97: turn a knocker away. 0 names nobody and is not sent.
    pub fn knock_decline(&self, knock_id: u16) {
        if knock_id != 0 {
            let _ = self.requests.send(RoomRequest::Decline(knock_id));
        }
    }

    /// R97 (D12, D26): the keepers' switch. Turning it off lets in everyone
    /// waiting. The relay refuses it from anyone who is not a keeper.
    pub fn set_ask_to_join(&self, on: bool) {
        let _ = self.requests.send(RoomRequest::SetAskToJoin(on));
    }

    /// R97 (D13, OD4): a keeper removes someone from a call that asks;
    /// they leave and have to ask again.
    pub fn remove_participant(&self, participant_id: u16) {
        let _ = self
            .requests
            .send(RoomRequest::RemoveParticipant(participant_id));
    }

    /// Ends the room for everyone (docs/95 D15's End room). The relay
    /// accepts it from the creator only; anyone else's is refused and
    /// changes nothing.
    pub fn end_room(&self) {
        let _ = self.requests.send(RoomRequest::EndRoom);
    }

    /// R94 (docs/98; the web's in-call Share screen, docs/93 D18): attach
    /// the broadcast this app publishes (its ID and its resume token, hex)
    /// to the room, as a stream of this participant's, labelled with its
    /// nickname. Call it again after a publish resume, or for a new
    /// broadcast; the room session re-attaches after every reconnect. A
    /// token that is not hex is ignored.
    pub fn share_attach(&self, broadcast_id: String, resume_token_hex: String) {
        let Some(resume_token) = room::hex_decode(&resume_token_hex) else {
            return;
        };
        let generation = self.share_generation.fetch_add(1, Ordering::Relaxed) + 1;
        self.share.send_replace(Some(Identity {
            broadcast_id,
            resume_token,
            generation,
        }));
    }

    /// Stop sharing: detach the shared broadcast and stay in the room.
    pub fn share_detach(&self) {
        self.share.send_replace(None);
    }

    pub fn stop(&self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for RoomWatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The capabilities a watcher asks for: the room player (`call`) asks for
/// voice, cameras and Ask to join (R97, docs/100 D11); the join probe for
/// none.
fn call_caps(call: bool) -> u8 {
    if call {
        wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK
    } else {
        0
    }
}

/// A room link's grant (docs/60 D8): what its `?rt=` carries.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum RoomGrant {
    /// A minted room's creator token, hex: rejoin as its creator.
    Creator { token_hex: String },
    /// A static room's attach key.
    Attach { key: String },
}

impl From<EngineGrant> for RoomGrant {
    fn from(g: EngineGrant) -> Self {
        match g {
            EngineGrant::Creator(token_hex) => RoomGrant::Creator { token_hex },
            EngineGrant::Attach(key) => RoomGrant::Attach { key },
        }
    }
}

impl From<RoomGrant> for EngineGrant {
    fn from(g: RoomGrant) -> Self {
        match g {
            RoomGrant::Creator { token_hex } => EngineGrant::Creator(token_hex),
            RoomGrant::Attach { key } => EngineGrant::Attach(key),
        }
    }
}

/// What the room field held (docs/70 D16): the code, and the grant a
/// pasted room link carried.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RoomInput {
    pub code: String,
    pub grant: Option<RoomGrant>,
}

/// Reads the room field as the desktop does: a code or slug, a room link
/// with its `?rt=` grant, or a `gawk://` room link. `None` when it holds
/// no usable code.
#[uniffi::export]
pub fn parse_room_input(input: String) -> Option<RoomInput> {
    let EngineInput { code, grant } = gawk_engine::parse_room_input(&input)?;
    Some(RoomInput {
        code,
        grant: grant.map(Into::into),
    })
}

/// The room's link on the reference UI, with the grant when there is one
/// (docs/70 D17's Copy room link). `relay` is the room's server: off the
/// default fleet the link names it, since codes are per relay.
#[uniffi::export]
pub fn room_link(code: String, grant: Option<RoomGrant>, relay: String) -> String {
    let grant = grant.map(EngineGrant::from);
    gawk_engine::room_link(
        gawk_engine::defaults::APP_URL,
        &code,
        grant.as_ref(),
        &relay,
    )
}

/// A broadcast's watch link on the reference UI (docs/70 D5a), naming
/// `relay` when it is not the default fleet.
#[uniffi::export]
pub fn watch_link(broadcast_id: String, relay: String) -> String {
    gawk_engine::join_link(gawk_engine::defaults::APP_URL, &broadcast_id, &relay)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gawk_engine::relay::{BoxFuture, SessionClose, StartError, StartPhase};
    use gawk_wire as wire;
    use std::time::Duration;

    #[test]
    fn links_come_from_the_shared_parser() {
        let p = parse_gawk_link("gawk://watch/K7XQ2M".into()).unwrap();
        assert_eq!(
            p.link,
            GawkLink::Watch {
                id: "K7XQ2M".into(),
                relay: None
            }
        );
        let p = parse_gawk_link("gawk://room/lan-party?nick=Ann&secret=x".into()).unwrap();
        assert!(matches!(p.link, GawkLink::Room { ref code, .. } if code == "lan-party"));
        assert_eq!(p.dropped, ["secret"], "a secret never travels in a link");
        let e = parse_gawk_link("https://gawk.ioio.fi".into()).unwrap_err();
        assert!(matches!(e, LinkError::Invalid { ref code, .. } if code == "not-gawk"));
    }

    // R74 PP5: `gawk://server` (tests/link-vectors.json's server/ and
    // certhash/ vectors, restated).
    #[test]
    fn server_links_carry_the_relay_its_pins_and_a_label() {
        let h1 = "a1".repeat(32);
        let h2 = "b2".repeat(32);
        let p = parse_gawk_link(format!(
            "gawk://server?relay=https%3A%2F%2F192.168.1.20%3A4433&certHash={h1},{h2}&label=Assembly%202026"
        ))
        .unwrap();
        assert_eq!(
            p.link,
            GawkLink::Server {
                relay: "https://192.168.1.20:4433".into(),
                cert_hashes: vec![h1.clone(), h2],
                label: Some("Assembly 2026".into()),
            }
        );
        assert!(p.dropped.is_empty());
        // A pin beside a public address is dropped; the server stays.
        let p = parse_gawk_link(format!(
            "gawk://server?relay=https%3A%2F%2F203.0.113.7%3A4433&certHash={h1}"
        ))
        .unwrap();
        assert_eq!(
            p.link,
            GawkLink::Server {
                relay: "https://203.0.113.7:4433".into(),
                cert_hashes: vec![],
                label: None,
            }
        );
        assert_eq!(p.dropped, ["certHash"]);
        let e = parse_gawk_link(format!("gawk://server?certHash={h1}")).unwrap_err();
        assert!(matches!(e, LinkError::Invalid { ref code, .. } if code == "no-relay"));
    }

    /// docs/70 D18, D20: the people, who you are, and what you may do, as
    /// the relay said them.
    #[test]
    fn the_room_view_carries_the_roster_and_your_grants() {
        let s = RoomSummary {
            code: "QX7P2K".into(),
            display_name: "LAN party".into(),
            your_id: 8,
            dynamic: true,
            creator: true,
            attach_ok: true,
            key_hex: "ab".into(),
            attachments: vec![room::RoomAttachmentInfo {
                broadcast_id: "K7XQ2M".into(),
                label: "Mika".into(),
                live: false,
                viewer_count: 3,
            }],
            participants: 2,
            people: vec![
                room::RoomPerson {
                    id: 7,
                    nickname: "Mika".into(),
                    streaming: true,
                    ..Default::default()
                },
                room::RoomPerson {
                    id: 8,
                    nickname: "Sam".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let v = room_view(s);
        assert_eq!(
            (v.code.as_str(), v.display_name.as_str()),
            ("QX7P2K", "LAN party")
        );
        assert_eq!(v.participants, 2);
        assert_eq!(
            v.tiles,
            [RoomTile {
                broadcast_id: "K7XQ2M".into(),
                label: "Mika".into(),
                live: false,
                viewer_count: 3,
            }]
        );
        assert_eq!(
            v.people,
            [
                RoomPerson {
                    id: 7,
                    nickname: "Mika".into(),
                    streaming: true,
                },
                RoomPerson {
                    id: 8,
                    nickname: "Sam".into(),
                    streaming: false,
                },
            ],
            "the relay's order"
        );
        assert_eq!(v.your_id, 8);
        assert!(v.creator && v.dynamic && v.attach_ok);
    }

    /// What a scripted listener heard.
    #[derive(Default)]
    struct Heard(Mutex<Vec<String>>);

    impl RoomListener for Heard {
        fn on_room(&self, room: RoomView) {
            let mut line = format!("room {}", room.code);
            if !room.creator_token_hex.is_empty() {
                line += &format!(" creator {}", room.creator_token_hex);
            }
            self.0.lock().unwrap().push(line);
        }
        fn on_reconnecting(&self, attempt: u32) {
            self.0
                .lock()
                .unwrap()
                .push(format!("reconnecting {attempt}"));
        }
        fn on_ended(&self, reason: String) {
            self.0.lock().unwrap().push(format!("ended {reason}"));
        }
        fn on_local_relay_offer(&self, offer: crate::localrelay::LocalRelayOffer) {
            let c = &offer.candidates[0];
            self.0.lock().unwrap().push(format!(
                "offer {} {} {}",
                offer.handle,
                c.url,
                c.cert_hashes.join(",")
            ));
        }
        fn on_voice(&self, status: VoiceStatus) {
            self.0
                .lock()
                .unwrap()
                .push(format!("voice {:?}", status.phase));
        }
        fn on_camera_view_ticket(&self, ticket_hex: String, fresh_session: bool) {
            self.0
                .lock()
                .unwrap()
                .push(format!("view {ticket_hex} {fresh_session}"));
        }
        fn on_camera(&self, status: CameraStatus) {
            self.0
                .lock()
                .unwrap()
                .push(format!("camera {:?}", status.phase));
        }
        fn on_knock_answered(&self, a: KnockAnswered) {
            self.0.lock().unwrap().push(format!(
                "answered {} {:?} {} by {} {} you={}",
                a.knock_id, a.outcome, a.name, a.by_id, a.by_name, a.by_you
            ));
        }
        fn on_pass(&self, pass_hex: String) {
            self.0.lock().unwrap().push(format!("pass {pass_hex}"));
        }
        fn on_removed(&self) {
            self.0.lock().unwrap().push("removed".into());
        }
        fn on_ask_refused(&self, action: AskAction, gone: bool) {
            self.0
                .lock()
                .unwrap()
                .push(format!("refused {action:?} gone={gone}"));
        }
    }

    fn call_loop(heard: Arc<Heard>) -> (CallLoop, mpsc::UnboundedReceiver<RoomRequest>) {
        let (requests, rx) = mpsc::unbounded_channel();
        let (cam_tx, _cam_rx) = mpsc::unbounded_channel();
        let camera = CameraCtl::new(
            CameraCfg {
                relay_url: "https://relay.example:4433".into(),
                origin: "gawk://ios".into(),
                insecure: false,
                cert_hashes: Vec::new(),
            },
            camera::real_connect(),
            cam_tx,
        );
        (
            CallLoop {
                listener: heard,
                requests,
                voice: None,
                faces: ViewTickets::default(),
                camera,
                last: None,
                reconnecting: false,
                creator_token_hex: String::new(),
                recent_knocks: Vec::new(),
            },
            rx,
        )
    }

    fn camera_room(your_id: u16) -> RoomSummary {
        RoomSummary {
            code: "QX7P2K".into(),
            your_id,
            attach_ok: true,
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..Default::default()
        }
    }

    /// R94 (docs/93 D22, docs/98 D6): faces on screen keep a view ticket;
    /// it reaches Swift, and a new room session drops it, says so, and asks
    /// again.
    #[test]
    fn faces_get_a_view_ticket_and_a_new_room_session_asks_again() {
        let heard = Arc::new(Heard::default());
        let (mut lp, mut rx) = call_loop(heard.clone());
        lp.event(EngineEvent::RoomState(camera_room(7)));
        assert!(rx.try_recv().is_err(), "no faces wanted, no ticket asked");
        lp.ctl(Ctl::FacesWanted(true));
        assert_eq!(rx.try_recv().unwrap(), RoomRequest::CameraWatch);
        lp.event(EngineEvent::RoomCall(RoomCallEvent::CameraViewTicket {
            ttl_ms: 60_000,
            ticket: vec![0xab, 0x01],
        }));
        lp.event(EngineEvent::RoomCall(RoomCallEvent::CameraViewTicket {
            ttl_ms: 60_000,
            ticket: vec![0xab, 0x02],
        }));
        lp.event(EngineEvent::RoomReconnecting { attempt: 1 });
        lp.event(EngineEvent::RoomState(camera_room(9)));
        assert_eq!(
            rx.try_recv().unwrap(),
            RoomRequest::CameraWatch,
            "asked again"
        );
        lp.event(EngineEvent::RoomCall(RoomCallEvent::CameraViewTicket {
            ttl_ms: 60_000,
            ticket: vec![0xcd],
        }));
        let heard = heard.0.lock().unwrap().clone();
        assert_eq!(
            heard,
            [
                "room QX7P2K",
                "view ab01 true",
                "view ab02 false",
                "reconnecting 1",
                "room QX7P2K",
                "view cd true",
            ]
        );
    }

    /// R91's marks on the room view (docs/95 D13, D16): the channel's
    /// privacy, and listening on a gawk member in the listening set —
    /// never on a native Mumble user, whose participant ID is 0.
    #[test]
    fn the_room_view_marks_privacy_and_listening_gawk_members_only() {
        let s = RoomSummary {
            voice_private: true,
            voice_listening: vec![7],
            voice: vec![
                room::VoiceUser {
                    session: 3,
                    kind: wire::ROOM_VOICE_KIND_GAWK,
                    participant_id: 7,
                    name: "Mika [web]".into(),
                    ..Default::default()
                },
                room::VoiceUser {
                    session: 5,
                    kind: wire::ROOM_VOICE_KIND_GAWK,
                    participant_id: 9,
                    name: "Noa [web]".into(),
                    ..Default::default()
                },
                room::VoiceUser {
                    session: 4,
                    kind: wire::ROOM_VOICE_KIND_MUMBLE,
                    name: "bob".into(),
                    ..Default::default()
                },
            ],
            ..camera_room(8)
        };
        let v = room_view(s);
        assert!(v.voice_private);
        let listening: Vec<_> = v
            .voice
            .iter()
            .map(|m| (m.name.as_str(), m.listening))
            .collect();
        assert_eq!(listening, [("Mika", true), ("Noa", false), ("bob", false)]);
        assert!(v.creator_token_hex.is_empty(), "the watcher fills it in");
    }

    /// R94 (docs/98): the creator grant a watcher was started with, or the
    /// one its own call mint got, rides every room view, so Rejoin after
    /// leaving keeps the person who started the call its creator.
    #[test]
    fn the_watcher_shows_its_creator_grant_on_every_view() {
        let heard = Arc::new(Heard::default());
        let (mut lp, _rx) = call_loop(heard.clone());
        lp.event(EngineEvent::RoomState(camera_room(7)));
        lp.event(EngineEvent::RoomCreated {
            code: "QX7P2K".into(),
            creator_token_hex: "ab".repeat(16),
        });
        lp.event(EngineEvent::RoomState(camera_room(7)));
        assert_eq!(
            *heard.0.lock().unwrap(),
            [
                "room QX7P2K".to_owned(),
                format!("room QX7P2K creator {}", "ab".repeat(16))
            ]
        );
    }

    /// R94 (docs/98 D9): a room view carries the call — the capabilities,
    /// the voice roster without the bridge's suffix, the cameras and the
    /// stream owners.
    #[test]
    fn the_room_view_carries_the_call() {
        let s = RoomSummary {
            voice_available: true,
            voice: vec![
                room::VoiceUser {
                    session: 3,
                    kind: wire::ROOM_VOICE_KIND_GAWK,
                    participant_id: 7,
                    flags: wire::ROOM_VOICE_USER_SELF_MUTE | wire::ROOM_VOICE_USER_DEAF,
                    name: "Mika [web]".into(),
                },
                room::VoiceUser {
                    session: 4,
                    kind: wire::ROOM_VOICE_KIND_MUMBLE,
                    name: "bob".into(),
                    ..Default::default()
                },
            ],
            cameras: vec![wire::RoomCamera {
                participant_id: 7,
                broadcast_id: "CAM234".into(),
                live: true,
            }],
            stream_owners: vec![wire::RoomStreamOwner {
                broadcast_id: "K7XQ2M".into(),
                participant_id: 7,
            }],
            ..camera_room(8)
        };
        let v = room_view(s);
        assert!(v.voice_capable && v.cameras_capable && v.voice_available);
        assert_eq!(v.voice[0].name, "Mika");
        assert!(v.voice[0].self_mute && v.voice[0].server_deaf && !v.voice[0].native);
        assert!(v.voice[1].native);
        assert_eq!(v.cameras[0].broadcast_id, "CAM234");
        assert_eq!(v.stream_owners[0].participant_id, 7);
    }

    /// R74 PP14 (docs/76 item 43): home's offer on the room session
    /// reaches Swift with its pins, so the room can switch like the player.
    /// A PoP's 0x18 is not the room's to act on.
    #[test]
    fn the_room_session_hands_swift_the_offer() {
        use gawk_engine::localrelay as lr;
        let heard = Heard::default();
        let offer = lr::Offer {
            handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab".into(),
            name: "Assembly 2026".into(),
            validity: std::time::Duration::from_secs(3600),
            candidates: vec![lr::Candidate {
                url: "https://192.168.1.20:4433".into(),
                hashes: vec![[7u8; 32]],
            }],
        };
        deliver(&heard, EngineEvent::RoomReconnecting { attempt: 2 });
        deliver(&heard, EngineEvent::LocalRelayOffer(offer));
        deliver(&heard, EngineEvent::LocalRelay(lr::LocalRelay::default()));
        deliver(
            &heard,
            EngineEvent::RoomEnded {
                reason: "gone".into(),
            },
        );
        assert_eq!(
            *heard.0.lock().unwrap(),
            [
                "reconnecting 2".to_owned(),
                format!(
                    "offer 6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab https://192.168.1.20:4433 {}",
                    "07".repeat(32)
                ),
                "ended gone".to_owned(),
            ]
        );
    }

    /// One scripted room control session: the relay's records in, the
    /// client's records out.
    struct Pipe {
        inbox: tokio::sync::Mutex<(mpsc::UnboundedReceiver<Vec<u8>>, Vec<u8>)>,
        outbox: mpsc::UnboundedSender<Vec<u8>>,
    }

    impl room::RoomConn for Pipe {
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
            Box::pin(std::future::pending())
        }
    }

    /// Hands out the one scripted session.
    struct OneRoom(Mutex<Option<Arc<dyn room::RoomConn>>>);

    impl room::RoomDialer for OneRoom {
        fn dial(&self, _url: &str) -> BoxFuture<'_, Result<Arc<dyn room::RoomConn>, StartError>> {
            let conn = self.0.lock().unwrap().take();
            Box::pin(async move {
                conn.ok_or(StartError {
                    phase: StartPhase::Connect,
                    status: 0,
                    message: "no scripted room".into(),
                })
            })
        }
    }

    fn record(msg: &[u8]) -> Vec<u8> {
        let mut rec = Vec::new();
        wire::append_room_record(&mut rec, msg).unwrap();
        rec
    }

    /// R91 (docs/95 D13, §7): the iOS app shows no private mark and never
    /// asks for voice, so a relay sends its room watcher no VoicePrivacy.
    /// The shared wire crate parses the kind since CL3, so this guards
    /// against a relay bug or a later change: in a call (voice and cameras
    /// advertised) the event, both ways, at the room's CURRENT seq, reaches
    /// Swift as nothing at all and is not read as a gap. R93's call
    /// TelemetryHello (docs/97 D9) is held to the same: the iOS app reports
    /// no call telemetry (docs/97 OD5). This plain watcher asks for no
    /// cameras, so a relay sends it none, and one that arrives anyway is
    /// skipped; the call watcher (R94) is sent one and skips it too
    /// (the engine's `a_call_client_keeps_the_privacy_and_listening_marks…`).
    #[tokio::test]
    async fn a_calls_voice_privacy_is_skipped_by_the_room_watcher() {
        let (to_client, inbox) = mpsc::unbounded_channel();
        let (outbox, mut from_client) = mpsc::unbounded_channel();
        let conn: Arc<dyn room::RoomConn> = Arc::new(Pipe {
            inbox: tokio::sync::Mutex::new((inbox, Vec::new())),
            outbox,
        });
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop_tx, stop_rx) = watch::channel(false);
        let (_requests_tx, requests_rx) = mpsc::unbounded_channel();
        let session = tokio::spawn(room::watch_room_with_requests(
            RoomConfig {
                relay_url: "https://relay.test:4433".into(),
                code: "QX7P2K".into(),
                nickname: "Sam".into(),
                ..RoomConfig::default()
            },
            Arc::new(OneRoom(Mutex::new(Some(conn)))),
            events_tx,
            stop_rx,
            requests_rx,
        ));
        let hello = tokio::time::timeout(Duration::from_secs(5), from_client.recv())
            .await
            .expect("a client record")
            .expect("the stream is open");
        let hello = wire::parse_room_hello(&hello[wire::ROOM_RECORD_HEADER_SIZE..]).unwrap();
        assert_eq!(
            hello.want_caps & wire::ROOM_CAP_VOICE,
            0,
            "the iOS room watcher never asks for voice"
        );

        let send_event = |e: &wire::RoomEvent<'_>| {
            let mut msg = Vec::new();
            wire::append_room_event(&mut msg, e).unwrap();
            to_client.send(record(&msg)).unwrap();
        };
        let mut state = Vec::new();
        wire::append_room_state(
            &mut state,
            &wire::RoomState {
                flags: wire::ROOM_STATE_FLAG_DYNAMIC,
                caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
                seq: 4,
                your_id: 7,
                code: "QX7P2K",
                participants: vec![wire::RoomParticipant {
                    id: 7,
                    nickname: "Sam",
                    ..wire::RoomParticipant::default()
                }],
                ..wire::RoomState::default()
            },
        )
        .unwrap();
        to_client.send(record(&state)).unwrap();
        for voice_privacy_flags in [0, wire::ROOM_VOICE_PRIVACY_FLAG_PRIVATE, 0] {
            send_event(&wire::RoomEvent {
                seq: 4,
                kind: wire::ROOM_EVENT_VOICE_PRIVACY,
                voice_privacy_flags,
                ..wire::RoomEvent::default()
            });
        }
        // R91 CL11 (docs/95 OD15): the listening mark is the same kind of
        // event, for the same participants, and is skipped the same way.
        for voice_listening in [vec![7], vec![]] {
            send_event(&wire::RoomEvent {
                seq: 4,
                kind: wire::ROOM_EVENT_VOICE_LISTENING,
                voice_listening,
                ..wire::RoomEvent::default()
            });
        }
        // R93 (docs/97 D9, OD5): the call session's identity, out of
        // sequence like the voice events. The shared wire crate parses it;
        // the watcher must still ignore it.
        send_event(&wire::RoomEvent {
            seq: 4,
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
        // Seq 5 is the next delta, in sequence.
        send_event(&wire::RoomEvent {
            seq: 5,
            kind: wire::ROOM_EVENT_PARTICIPANT_JOINED,
            participant: wire::RoomParticipant {
                id: 9,
                nickname: "Mika",
                ..wire::RoomParticipant::default()
            },
            ..wire::RoomEvent::default()
        });

        /// What Swift's listener was handed: the room's head count.
        #[derive(Default)]
        struct Counts(Mutex<Vec<u32>>);
        impl RoomListener for Counts {
            fn on_room(&self, room: RoomView) {
                self.0.lock().unwrap().push(room.participants);
            }
            fn on_reconnecting(&self, _attempt: u32) {}
            fn on_ended(&self, _reason: String) {}
            fn on_local_relay_offer(&self, _offer: crate::localrelay::LocalRelayOffer) {}
            fn on_voice(&self, _status: VoiceStatus) {}
            fn on_camera_view_ticket(&self, _ticket_hex: String, _fresh_session: bool) {}
            fn on_camera(&self, _status: CameraStatus) {}
            fn on_knock_answered(&self, _answer: KnockAnswered) {}
            fn on_pass(&self, _pass_hex: String) {}
            fn on_removed(&self) {}
            fn on_ask_refused(&self, _action: AskAction, _gone: bool) {}
        }
        let heard = Counts::default();
        while heard.0.lock().unwrap().len() < 2 {
            let e = tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("a room event")
                .expect("the session is running");
            deliver(&heard, e);
        }
        assert_eq!(
            *heard.0.lock().unwrap(),
            [1, 2],
            "the snapshot, then the join: the privacy and telemetry events changed nothing"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(100), from_client.recv())
                .await
                .is_err(),
            "a voice privacy event read as a gap: the watcher wrote a command"
        );
        stop_tx.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), session)
            .await
            .expect("stops")
            .unwrap();
    }

    // --- R97 AJ8: Ask to join at the FFI (docs/100 §5.4–§5.6; AJ6, AJ7) --

    fn ask_room(your_id: u16) -> RoomSummary {
        RoomSummary {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK,
            people: vec![
                room::RoomPerson {
                    id: 7,
                    nickname: "Aino".into(),
                    ..Default::default()
                },
                room::RoomPerson {
                    id: 9,
                    nickname: "Kimmo".into(),
                    ..Default::default()
                },
            ],
            participants: 2,
            ..camera_room(your_id)
        }
    }

    /// AJ7: the setting, the keeper bit and the waiting list reach Swift
    /// as the relay said them; a room whose relay granted no ROOM_CAP_ASK
    /// says so (D15).
    #[test]
    fn the_room_view_carries_the_setting_the_keeper_bit_and_the_queue() {
        let s = RoomSummary {
            ask_to_join: true,
            keeper: true,
            knocks: vec![
                room::RoomKnocker {
                    knock_id: 3,
                    nickname: "Mikko".into(),
                    waited_secs: 12,
                    asked_before: false,
                },
                room::RoomKnocker {
                    knock_id: 5,
                    nickname: "Sanna".into(),
                    waited_secs: 4,
                    asked_before: true,
                },
            ],
            ..ask_room(7)
        };
        let v = room_view(s);
        assert!(v.ask_capable && v.ask_to_join && v.keeper);
        assert_eq!(
            v.knocks,
            [
                Knocker {
                    knock_id: 3,
                    nickname: "Mikko".into(),
                    waited_secs: 12,
                    asked_before: false,
                },
                Knocker {
                    knock_id: 5,
                    nickname: "Sanna".into(),
                    waited_secs: 4,
                    asked_before: true,
                },
            ],
            "oldest first, as the relay sent them"
        );
        // Not a keeper: the switch and Remove are not drawn (D26).
        let v = room_view(RoomSummary {
            ask_to_join: true,
            ..ask_room(9)
        });
        assert!(v.ask_to_join && !v.keeper);
        // An older relay: no ROOM_CAP_ASK, nothing about asking.
        let v = room_view(camera_room(7));
        assert!(!v.ask_capable && !v.ask_to_join && !v.keeper && v.knocks.is_empty());
    }

    /// AJ7: the answer line names who asked (from the queue it was in,
    /// even after a newer queue dropped it) and who answered; you are
    /// "you", and cancelled and expired name nobody.
    #[test]
    fn an_answered_knock_names_who_asked_and_who_answered() {
        let heard = Arc::new(Heard::default());
        let (mut lp, _rx) = call_loop(heard.clone());
        lp.event(EngineEvent::RoomState(RoomSummary {
            knocks: vec![
                room::RoomKnocker {
                    knock_id: 3,
                    nickname: "Mikko".into(),
                    ..Default::default()
                },
                room::RoomKnocker {
                    knock_id: 4,
                    nickname: "Pekka".into(),
                    ..Default::default()
                },
                room::RoomKnocker {
                    knock_id: 6,
                    nickname: "Sanna".into(),
                    ..Default::default()
                },
            ],
            ..ask_room(7)
        }));
        // The queue that drops them arrives first.
        lp.event(EngineEvent::RoomState(ask_room(7)));
        for (knock_id, outcome, by) in [
            (3, KnockAnswer::LetIn, 9),
            (4, KnockAnswer::Declined, 7),
            (6, KnockAnswer::Expired, 0),
        ] {
            lp.event(EngineEvent::RoomAsk(RoomAskEvent::Answered {
                knock_id,
                outcome,
                by,
            }));
        }
        let heard = heard.0.lock().unwrap().clone();
        assert_eq!(
            heard[2..],
            [
                "answered 3 LetIn Mikko by 9 Kimmo you=false",
                "answered 4 Declined Pekka by 7 Aino you=true",
                "answered 6 Expired Sanna by 0  you=false",
            ]
        );
    }

    /// AJ6/AJ7 (§5.5, D13): the pass reaches Swift as hex to keep as the
    /// room grant; Removed is said before the session ends.
    #[test]
    fn the_pass_and_a_removal_reach_swift() {
        let heard = Arc::new(Heard::default());
        let (mut lp, _rx) = call_loop(heard.clone());
        lp.event(EngineEvent::RoomAsk(RoomAskEvent::Pass(vec![
            0x5a;
            wire::ROOM_PASS_SIZE
        ])));
        lp.event(EngineEvent::RoomAsk(RoomAskEvent::Removed));
        lp.event(EngineEvent::RoomEnded {
            reason: room::ROOM_REMOVED_MESSAGE.into(),
        });
        assert_eq!(
            *heard.0.lock().unwrap(),
            [
                format!("pass {}", "5a".repeat(16)),
                "removed".to_owned(),
                format!("ended {}", room::ROOM_REMOVED_MESSAGE),
            ]
        );
        // The join probe (no call) is told it was removed too.
        let probe = Heard::default();
        deliver(&probe, EngineEvent::RoomAsk(RoomAskEvent::Removed));
        assert_eq!(*probe.0.lock().unwrap(), ["removed"]);
    }

    /// AJ7: a Let in someone else answered first is Gone (quiet); a
    /// switch from someone who is not a keeper is Forbidden (said).
    #[test]
    fn ask_refusals_reach_swift_with_gone_marked() {
        let heard = Arc::new(Heard::default());
        let (mut lp, _rx) = call_loop(heard.clone());
        for (command, reason) in [
            (wire::ROOM_COMMAND_ADMIT, wire::ROOM_REJECT_GONE),
            (wire::ROOM_COMMAND_DECLINE, wire::ROOM_REJECT_GONE),
            (
                wire::ROOM_COMMAND_SET_ASK_TO_JOIN,
                wire::ROOM_REJECT_FORBIDDEN,
            ),
            (wire::ROOM_COMMAND_REMOVE, wire::ROOM_REJECT_UNAVAILABLE),
            // Not an Ask to join command: not this listener's.
            (wire::ROOM_COMMAND_CAMERA_WATCH, wire::ROOM_REJECT_FORBIDDEN),
        ] {
            lp.event(EngineEvent::RoomCall(RoomCallEvent::Rejected {
                command,
                reason,
                message: String::new(),
            }));
        }
        assert_eq!(
            *heard.0.lock().unwrap(),
            [
                "refused LetIn gone=true",
                "refused Decline gone=true",
                "refused SetAskToJoin gone=false",
                "refused Remove gone=false",
            ]
        );
    }

    /// AJ6–AJ8 through the shared engine's real room session: the room
    /// player asks for ROOM_CAP_ASK and joins with its pass; the AskToJoin
    /// event's keeper bit and the queue reach the view, and a later event
    /// without the bit takes it away; Let in, Let everyone in, Decline, the
    /// switch and Remove each write their command.
    #[tokio::test]
    async fn the_room_player_asks_answers_and_keeps_the_door() {
        let (to_client, inbox) = mpsc::unbounded_channel();
        let (outbox, mut from_client) = mpsc::unbounded_channel();
        let conn: Arc<dyn room::RoomConn> = Arc::new(Pipe {
            inbox: tokio::sync::Mutex::new((inbox, Vec::new())),
            outbox,
        });
        let urls: Arc<Mutex<Vec<String>>> = Arc::default();
        struct Seen(
            Mutex<Option<Arc<dyn room::RoomConn>>>,
            Arc<Mutex<Vec<String>>>,
        );
        impl room::RoomDialer for Seen {
            fn dial(
                &self,
                url: &str,
            ) -> BoxFuture<'_, Result<Arc<dyn room::RoomConn>, StartError>> {
                self.1.lock().unwrap().push(url.to_owned());
                let conn = self.0.lock().unwrap().take();
                Box::pin(async move {
                    conn.ok_or(StartError {
                        phase: StartPhase::Connect,
                        status: 0,
                        message: "no scripted room".into(),
                    })
                })
            }
        }
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let (stop_tx, stop_rx) = watch::channel(false);
        let (requests_tx, requests_rx) = mpsc::unbounded_channel();
        let pass = "5a".repeat(16);
        let session = tokio::spawn(room::watch_room_with_requests(
            RoomConfig {
                relay_url: "https://relay.test:4433".into(),
                code: "K7XQ2P".into(),
                nickname: "Aino".into(),
                want_caps: call_caps(true),
                pass_hex: pass.clone(),
                ..RoomConfig::default()
            },
            Arc::new(Seen(Mutex::new(Some(conn)), urls.clone())),
            events_tx,
            stop_rx,
            requests_rx,
        ));
        let next_record = async |rx: &mut mpsc::UnboundedReceiver<Vec<u8>>| {
            tokio::time::timeout(Duration::from_secs(5), rx.recv())
                .await
                .expect("a client record")
                .expect("the stream is open")
        };
        let hello = next_record(&mut from_client).await;
        let hello = wire::parse_room_hello(&hello[wire::ROOM_RECORD_HEADER_SIZE..]).unwrap();
        assert_ne!(
            hello.want_caps & wire::ROOM_CAP_ASK,
            0,
            "the room player asks for it"
        );
        assert_eq!(
            *urls.lock().unwrap(),
            [format!("https://relay.test:4433/room/K7XQ2P?pass={pass}")],
            "the pass walks in"
        );

        let send_event = |e: &wire::RoomEvent<'_>| {
            let mut msg = Vec::new();
            wire::append_room_event(&mut msg, e).unwrap();
            to_client.send(record(&msg)).unwrap();
        };
        let mut state = Vec::new();
        wire::append_room_state(
            &mut state,
            &wire::RoomState {
                flags: wire::ROOM_STATE_FLAG_DYNAMIC | wire::ROOM_STATE_FLAG_CREATOR,
                caps: wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK,
                seq: 1,
                your_id: 7,
                code: "K7XQ2P",
                participants: vec![wire::RoomParticipant {
                    id: 7,
                    nickname: "Aino",
                    ..wire::RoomParticipant::default()
                }],
                ..wire::RoomState::default()
            },
        )
        .unwrap();
        to_client.send(record(&state)).unwrap();
        send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_ASK_TO_JOIN,
            ask_flags: wire::ROOM_ASK_FLAG_ON | wire::ROOM_ASK_FLAG_KEEPER,
            ..wire::RoomEvent::default()
        });
        send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_KNOCK_QUEUE,
            knocks: vec![
                wire::RoomKnockEntry {
                    knock_id: 3,
                    flags: 0,
                    waited: 2,
                    nickname: "Mikko",
                },
                wire::RoomKnockEntry {
                    knock_id: 5,
                    flags: wire::ROOM_KNOCK_ENTRY_FLAG_ASKED_BEFORE,
                    waited: 1,
                    nickname: "Sanna",
                },
            ],
            ..wire::RoomEvent::default()
        });

        let heard = Arc::new(Heard::default());
        let (mut lp, _rx) = call_loop(heard.clone());
        let mut views = Vec::new();
        while views.len() < 3 {
            let e = tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .expect("a room event")
                .expect("the session is running");
            if let EngineEvent::RoomState(s) = &e {
                views.push(room_view(s.clone()));
            }
            lp.event(e);
        }
        let last = views.last().unwrap();
        assert!(last.ask_capable && last.ask_to_join && last.keeper);
        assert_eq!(
            last.knocks
                .iter()
                .map(|k| (k.knock_id, k.asked_before))
                .collect::<Vec<_>>(),
            [(3, false), (5, true)]
        );

        // The bit goes with the next AskToJoin that lacks it (D26).
        send_event(&wire::RoomEvent {
            seq: 1,
            kind: wire::ROOM_EVENT_ASK_TO_JOIN,
            ask_flags: wire::ROOM_ASK_FLAG_ON,
            ..wire::RoomEvent::default()
        });
        loop {
            let e = tokio::time::timeout(Duration::from_secs(5), events.recv())
                .await
                .unwrap()
                .unwrap();
            if let EngineEvent::RoomState(s) = e {
                assert!(s.ask_to_join && !s.keeper && !room_view(s).keeper);
                break;
            }
        }

        // Each answer writes its command, with the knock ID.
        for r in [
            RoomRequest::Admit(3),
            RoomRequest::Admit(0),
            RoomRequest::Decline(5),
            RoomRequest::SetAskToJoin(false),
            RoomRequest::RemoveParticipant(9),
        ] {
            requests_tx.send(r).unwrap();
        }
        let mut sent = Vec::new();
        while sent.len() < 5 {
            let rec = next_record(&mut from_client).await;
            let c = wire::parse_room_command(&rec[wire::ROOM_RECORD_HEADER_SIZE..]).unwrap();
            sent.push((c.kind, c.knock_id, c.ask_flags, c.participant_id));
        }
        assert_eq!(
            sent,
            [
                (wire::ROOM_COMMAND_ADMIT, 3, 0, 0),
                (wire::ROOM_COMMAND_ADMIT, 0, 0, 0),
                (wire::ROOM_COMMAND_DECLINE, 5, 0, 0),
                (wire::ROOM_COMMAND_SET_ASK_TO_JOIN, 0, 0, 0),
                (wire::ROOM_COMMAND_REMOVE, 0, 0, 9),
            ]
        );
        stop_tx.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(5), session)
            .await
            .expect("stops")
            .unwrap();
    }

    /// The room player asks for voice, cameras and Ask to join; the join
    /// probe for nothing (docs/100 D11, §5.10).
    #[test]
    fn only_the_room_player_asks_for_ask_to_join() {
        assert_eq!(
            call_caps(true),
            wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA | wire::ROOM_CAP_ASK
        );
        assert_eq!(call_caps(false), 0);
    }

    /// The room field, the room link and the watch link are the engine's
    /// (docs/60 D8): a pasted link's grant survives the round trip.
    #[test]
    fn room_input_and_links_come_from_the_engine() {
        let hex = "5a".repeat(16);
        let link = room_link(
            "QX7P2K".into(),
            Some(RoomGrant::Creator {
                token_hex: hex.clone(),
            }),
            String::new(),
        );
        assert_eq!(
            link,
            format!("https://gawk.ioio.fi/#/room/QX7P2K?rt=c%3A{hex}")
        );
        assert_eq!(
            parse_room_input(link),
            Some(RoomInput {
                code: "QX7P2K".into(),
                grant: Some(RoomGrant::Creator { token_hex: hex }),
            })
        );
        let keyed = room_link(
            "lan-party".into(),
            Some(RoomGrant::Attach { key: "k3y".into() }),
            String::new(),
        );
        assert_eq!(
            parse_room_input(keyed).and_then(|i| i.grant),
            Some(RoomGrant::Attach { key: "k3y".into() })
        );
        assert_eq!(
            parse_room_input(" k7xq2m ".into()),
            Some(RoomInput {
                code: "k7xq2m".into(),
                grant: None,
            })
        );
        assert_eq!(
            parse_room_input("gawk://room/lan-party".into()).map(|i| i.code),
            Some("lan-party".into())
        );
        assert_eq!(parse_room_input("  ".into()), None);
        assert_eq!(
            room_link("QX7P2K".into(), None, String::new()),
            "https://gawk.ioio.fi/#/room/QX7P2K"
        );
        assert_eq!(
            watch_link("K7XQ2M".into(), gawk_engine::defaults::RELAY_URL.into()),
            "https://gawk.ioio.fi/#/view/K7XQ2M"
        );
    }

    /// A room or broadcast on a server other than the default fleet: the
    /// links name it, or a friend's browser would look the code up on the
    /// default.
    #[test]
    fn links_name_a_server_other_than_the_default() {
        let relay = "https://relay.example.com:4433".to_owned();
        assert_eq!(
            watch_link("K7XQ2M".into(), relay.clone()),
            "https://gawk.ioio.fi/#/view/K7XQ2M?relay=https%3A%2F%2Frelay.example.com%3A4433"
        );
        assert_eq!(
            room_link("QX7P2K".into(), None, relay),
            "https://gawk.ioio.fi/#/room/QX7P2K?relay=https%3A%2F%2Frelay.example.com%3A4433"
        );
    }
}
