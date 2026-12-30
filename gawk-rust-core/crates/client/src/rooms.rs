//! Rooms, as the native apps see them (docs/67 D20, D21; docs/99 D25):
//! `gawk://` links read by the shared parser every native app uses
//! (`engine::link`, docs/68 D1–D2), never re-parsed here; the room's
//! picture ([`RoomView`]) that the room player and the broadcaster's room
//! controls draw; and the room field's input, the room link and the watch
//! link (docs/60 D8, docs/70 D16), all the engine's.
//!
//! Moved here from the iOS core in R96 so the Android app shows the same
//! room (docs/99 D25); `gawk-core` re-exports every item under its old
//! path. The call (voice, cameras, Ask to join's controls) stays in the iOS
//! core until a second app joins calls (docs/99 §6). [`RoomWatch`] is the
//! watch-only room session the Android room player runs.

use crate::reports::{ReportBook, ReportCategory, ReportError, RoomReportTarget, SessionIdentity};
use gawk_engine::link::{self, Link};
use gawk_engine::room::{self, KnockAnswer, RoomCallEvent, RoomConfig, RoomSummary};
use gawk_engine::session::EngineEvent;
use gawk_engine::transport::WtRoomDialer;
use gawk_engine::{RoomGrant as EngineGrant, RoomInput as EngineInput};
use gawk_wire as wire;
use std::sync::{Arc, Mutex};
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

/// One person in the room's voice channel (docs/98 D14).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct VoiceMember {
    /// The Mumble session: what the iOS room watcher's `voice_speaking`
    /// lists and `voice_set_volume` takes.
    pub session: u32,
    /// Their name, without the bridge's " [web]" suffix for a gawk user.
    pub name: String,
    /// The room participant this is (0 for a native Mumble user).
    pub participant_id: u16,
    /// A native Mumble user (the "Mumble" tag).
    pub native: bool,
    pub self_mute: bool,
    pub self_deaf: bool,
    pub server_mute: bool,
    pub server_deaf: bool,
    pub suppressed: bool,
    /// R91's listening mark (docs/95 D16, OD15): a gawk user whose voice
    /// session joined listen-only. Never set on a native Mumble user.
    #[uniffi(default)]
    pub listening: bool,
}

/// One camera in the room (docs/93 D4).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RoomCameraInfo {
    pub participant_id: u16,
    /// Subscribed with a view ticket; never shown or put in a link.
    pub broadcast_id: String,
    pub live: bool,
}

/// Who attached one of the room's streams (docs/93 D4): how a streamer's
/// face finds their stream.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct StreamOwner {
    pub broadcast_id: String,
    pub participant_id: u16,
}

/// The bridge appends " [web]" to a gawk user's Mumble name (docs/80 D11).
pub fn display_name(name: &str) -> String {
    name.strip_suffix(" [web]").unwrap_or(name).to_owned()
}

pub fn voice_members(s: &RoomSummary) -> Vec<VoiceMember> {
    s.voice
        .iter()
        .map(|v| VoiceMember {
            session: v.session,
            name: display_name(&v.name),
            participant_id: v.participant_id,
            native: v.kind == wire::ROOM_VOICE_KIND_MUMBLE,
            self_mute: v.flags & wire::ROOM_VOICE_USER_SELF_MUTE != 0,
            self_deaf: v.flags & wire::ROOM_VOICE_USER_SELF_DEAF != 0,
            server_mute: v.flags & wire::ROOM_VOICE_USER_MUTE != 0,
            server_deaf: v.flags & wire::ROOM_VOICE_USER_DEAF != 0,
            suppressed: v.flags & wire::ROOM_VOICE_USER_SUPPRESSED != 0,
            listening: v.kind != wire::ROOM_VOICE_KIND_MUMBLE
                && v.participant_id != 0
                && s.voice_listening.contains(&v.participant_id),
        })
        .collect()
}

pub fn cameras(s: &RoomSummary) -> Vec<RoomCameraInfo> {
    s.cameras
        .iter()
        .map(|c| RoomCameraInfo {
            participant_id: c.participant_id,
            broadcast_id: c.broadcast_id.clone(),
            live: c.live,
        })
        .collect()
}

pub fn stream_owners(s: &RoomSummary) -> Vec<StreamOwner> {
    s.stream_owners
        .iter()
        .map(|o| StreamOwner {
            broadcast_id: o.broadcast_id.clone(),
            participant_id: o.participant_id,
        })
        .collect()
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
    /// R100 (docs/103 D19): this room session's relay takes reports, so
    /// Report is offered. Clear until (and unless) its RelayIdentity says so.
    #[uniffi(default)]
    pub takes_reports: bool,
    /// The operator's terms from the same identity (D21), https only.
    #[uniffi(default)]
    pub terms_url: Option<String>,
    /// Which RoomState this view came from (the engine's
    /// `RoomSummary::snapshot_id`; 0 when unknown). A person block follows a
    /// rename only between two views of the same snapshot (docs/103 D17).
    #[uniffi(default)]
    pub snapshot_id: u64,
}

impl RoomView {
    /// The view with what the session's RelayIdentity said (R100).
    pub fn with_identity(mut self, identity: Option<&crate::reports::SessionIdentity>) -> Self {
        self.takes_reports = identity.is_some_and(|i| i.takes_reports);
        self.terms_url = identity.and_then(|i| i.terms_url.clone());
        self
    }
}

/// The engine's room summary as the apps see it, for the viewer's room and
/// the broadcaster's alike.
pub fn room_view(s: RoomSummary) -> RoomView {
    let voice = voice_members(&s);
    let cameras = cameras(&s);
    let stream_owners = stream_owners(&s);
    RoomView {
        voice_capable: s.caps & wire::ROOM_CAP_VOICE != 0,
        cameras_capable: s.caps & wire::ROOM_CAP_CAMERA != 0,
        voice_available: s.voice_available,
        voice_private: s.voice_private,
        creator_token_hex: String::new(),
        ask_capable: s.caps & wire::ROOM_CAP_ASK != 0,
        ask_to_join: s.ask_to_join,
        keeper: s.keeper,
        snapshot_id: s.snapshot_id,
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
        takes_reports: false,
        terms_url: None,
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

/// Implemented by the app; called on the room's thread. The watch-only
/// room session's events (docs/99 D19: the Android room player watches
/// streams, it doesn't join the call).
#[uniffi::export(with_foreign)]
pub trait RoomWatchListener: Send + Sync {
    fn on_room(&self, room: RoomView);
    /// Reconnecting the control session (attempt counter).
    fn on_reconnecting(&self, attempt: u32);
    /// Over for good: the room ended, the join was refused, or a reconnect
    /// gave up. The tiles' own viewers are untouched.
    fn on_ended(&self, reason: String);
}

/// One room watched for its roster, so the room view can subscribe to each
/// attached broadcast: the engine's room session (`watch_room_with_identity`)
/// on a thread of its own, as every Rust session runs (docs/67 D12). No
/// voice, no cameras, no Ask to join's controls: the relay is asked for no
/// capabilities, so it sends none of them. Dropping it (or
/// [`RoomWatch::stop`]) leaves the room.
#[derive(uniffi::Object)]
pub struct RoomWatch {
    stop: Mutex<Option<watch::Sender<bool>>>,
    /// R100: the session's requests (only Report, from the watcher).
    requests: mpsc::UnboundedSender<room::RoomRequest>,
    reports: Arc<ReportBook>,
    identity: Arc<Mutex<Option<SessionIdentity>>>,
}

#[uniffi::export]
impl RoomWatch {
    /// `cert_hashes`: the server's pins (R74; lowercase hex), empty for the
    /// system store. `creator_token_hex` rejoins a room you created,
    /// `attach_secret` is a static room's key and `pass_hex` a pass from a
    /// knock's Let in; each may be empty.
    #[uniffi::constructor(default(
        cert_hashes = [],
        creator_token_hex = "",
        attach_secret = "",
        pass_hex = ""
    ))]
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        relay_url: String,
        code: String,
        nickname: String,
        insecure: bool,
        listener: Arc<dyn RoomWatchListener>,
        cert_hashes: Vec<String>,
        creator_token_hex: String,
        attach_secret: String,
        pass_hex: String,
    ) -> Arc<Self> {
        let pins = gawk_engine::transport::cert_hashes_from_hex(&cert_hashes);
        let (stop_tx, stop_rx) = watch::channel(false);
        let origin = gawk_engine::defaults::origin().to_owned();
        let cfg = RoomConfig {
            relay_url,
            origin: origin.clone(),
            insecure,
            code,
            nickname,
            creator_token_hex,
            attach_secret,
            pass_hex,
            ..RoomConfig::default()
        };
        let dialer = Arc::new(WtRoomDialer {
            origin,
            insecure,
            pins,
        });
        let (requests, requests_rx) = mpsc::unbounded_channel();
        let reports = Arc::new(ReportBook::default());
        let identity: Arc<Mutex<Option<SessionIdentity>>> = Arc::default();
        let state = WatchState {
            listener,
            reports: reports.clone(),
            identity: identity.clone(),
            last: None,
        };
        std::thread::Builder::new()
            .name("gawk-room".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("a tokio runtime");
                rt.block_on(watch_loop(cfg, dialer, state, stop_rx, requests_rx));
            })
            .expect("spawn the room thread");
        Arc::new(Self {
            stop: Mutex::new(Some(stop_tx)),
            requests,
            reports,
            identity,
        })
    }

    /// R100 (docs/103 D4): reports `target` to the server's operator and
    /// waits for the relay's ack, at most ten seconds. Blocking: call it
    /// off the main thread. Offer it only when the room view's
    /// `takes_reports` is set (D19).
    pub fn report(
        &self,
        category: ReportCategory,
        target: RoomReportTarget,
        note: String,
    ) -> Result<(), ReportError> {
        send_room_report(&self.reports, &self.requests, category, target, note)
    }

    /// What the relay said about itself on this session (R100), if it did.
    pub fn relay_identity(&self) -> Option<SessionIdentity> {
        self.identity.lock().unwrap().clone()
    }

    pub fn stop(&self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for RoomWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Sends one room report through a room session's `requests` and waits
/// for its answer (R100): the watcher here and the iOS core's call share it.
pub fn send_room_report(
    book: &ReportBook,
    requests: &mpsc::UnboundedSender<room::RoomRequest>,
    category: ReportCategory,
    target: RoomReportTarget,
    note: String,
) -> Result<(), ReportError> {
    let pending = book.begin(&target, &note)?;
    let sent = requests.send(room::RoomRequest::Report {
        report_id: pending.report_id,
        category: category.wire(),
        target: target.engine(),
        note,
    });
    if sent.is_err() {
        book.fail_all();
    }
    book.wait(pending)
}

/// The watcher's side of the session's events: the last view, patched
/// with the relay's identity when it arrives (R100), and the reports'
/// answers.
struct WatchState {
    listener: Arc<dyn RoomWatchListener>,
    reports: Arc<ReportBook>,
    identity: Arc<Mutex<Option<SessionIdentity>>>,
    last: Option<RoomView>,
}

impl WatchState {
    /// Hands one room session event to the watch listener.
    fn deliver(&mut self, e: EngineEvent) {
        match e {
            EngineEvent::RoomState(s) => {
                let v = room_view(s).with_identity(self.identity.lock().unwrap().as_ref());
                self.last = Some(v.clone());
                self.listener.on_room(v);
            }
            EngineEvent::RoomReconnecting { attempt } => self.listener.on_reconnecting(attempt),
            EngineEvent::RoomEnded { reason } => {
                self.reports.fail_all();
                self.listener.on_ended(reason)
            }
            EngineEvent::RoomCall(RoomCallEvent::RelayIdentity {
                takes_reports,
                terms_url,
            }) => {
                let id = SessionIdentity::new(takes_reports, &terms_url);
                *self.identity.lock().unwrap() = Some(id.clone());
                if let Some(v) = self.last.take() {
                    let v = v.with_identity(Some(&id));
                    self.last = Some(v.clone());
                    self.listener.on_room(v);
                }
            }
            EngineEvent::RoomCall(c) => {
                self.reports.on_event(&c);
            }
            _ => {}
        }
    }
}

/// The room session, its events handed to the listener until it ends.
async fn watch_loop(
    cfg: RoomConfig,
    dialer: Arc<dyn room::RoomDialer>,
    mut state: WatchState,
    stop: watch::Receiver<bool>,
    requests_rx: mpsc::UnboundedReceiver<room::RoomRequest>,
) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    // No share: the watcher only watches (and reports, R100).
    let (_share, share_rx) = watch::channel(None);
    let session = tokio::spawn(room::watch_room_with_identity(
        cfg,
        dialer,
        tx,
        stop,
        requests_rx,
        share_rx,
    ));
    while let Some(e) = rx.recv().await {
        state.deliver(e);
    }
    state.reports.fail_all();
    let _ = session.await;
}

#[cfg(test)]
mod tests {
    use super::*;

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
