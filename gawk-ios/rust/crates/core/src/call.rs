//! R93 (docs/97): the call in a room, as Swift sees it — the voice roster
//! and the cameras on the room view, the voice controller's status, the
//! view tickets faces subscribe with, and the room camera's status. The
//! room watcher (`rooms.rs`) owns the pieces and forwards the room
//! session's answers to them.

use gawk_engine::room::RoomSummary;
use gawk_voice::call::{CallStatus, Phase};
use gawk_wire as wire;
use std::time::{Duration, Instant};

/// One person in the room's voice channel (docs/97 D14).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct VoiceMember {
    /// The Mumble session: what [`crate::rooms::RoomWatcher::voice_speaking`]
    /// lists and [`crate::rooms::RoomWatcher::voice_set_volume`] takes.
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
pub(crate) fn display_name(name: &str) -> String {
    name.strip_suffix(" [web]").unwrap_or(name).to_owned()
}

pub(crate) fn voice_members(s: &RoomSummary) -> Vec<VoiceMember> {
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

pub(crate) fn cameras(s: &RoomSummary) -> Vec<RoomCameraInfo> {
    s.cameras
        .iter()
        .map(|c| RoomCameraInfo {
            participant_id: c.participant_id,
            broadcast_id: c.broadcast_id.clone(),
            live: c.live,
        })
        .collect()
}

pub(crate) fn stream_owners(s: &RoomSummary) -> Vec<StreamOwner> {
    s.stream_owners
        .iter()
        .map(|o| StreamOwner {
            broadcast_id: o.broadcast_id.clone(),
            participant_id: o.participant_id,
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum VoicePhase {
    Idle,
    Joining,
    Connecting,
    Connected,
    Reconnecting,
    Failed,
    Removed,
}

/// The voice controller's state (docs/97 §3.2), replaced on every change.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct VoiceStatus {
    pub phase: VoicePhase,
    /// Why it failed, or the removal line; empty otherwise.
    pub message: String,
    pub listen_only: bool,
    pub muted: bool,
    pub deafened: bool,
    pub server_mute: bool,
    pub server_deaf: bool,
    pub suppressed: bool,
    /// Your Mumble session (0 until connected).
    pub session: u32,
}

impl From<CallStatus> for VoiceStatus {
    fn from(s: CallStatus) -> Self {
        VoiceStatus {
            phase: match s.phase {
                Phase::Idle => VoicePhase::Idle,
                Phase::Joining => VoicePhase::Joining,
                Phase::Connecting => VoicePhase::Connecting,
                Phase::Connected => VoicePhase::Connected,
                Phase::Reconnecting => VoicePhase::Reconnecting,
                Phase::Failed => VoicePhase::Failed,
                Phase::Removed => VoicePhase::Removed,
            },
            message: s.message,
            listen_only: s.listen_only,
            muted: s.muted,
            deafened: s.deafened,
            server_mute: s.server_mute,
            server_deaf: s.server_deaf,
            suppressed: s.suppressed,
            session: s.session,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum CameraPhase {
    Off,
    /// Asking for a ticket, dialing, attaching.
    Starting,
    /// The room lists it.
    On,
    /// Gave up; `message` says why, and the button retries.
    Failed,
    /// An operator turned it off (4006): not again in this room session.
    Moderated,
}

/// This participant's camera (docs/93 §4.1), replaced on every change.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CameraStatus {
    pub phase: CameraPhase,
    pub message: String,
}

/// The web's camera copy (`cameraCopy.ts`'s FAILURE_TEXT), the lines the
/// iOS camera can reach.
pub mod camera_copy {
    pub const UNSUPPORTED: &str = "This room has no cameras.";
    pub const FORBIDDEN: &str = "You can’t turn on a camera in this room.";
    pub const LIMIT: &str =
        "This room has as many cameras on as it allows. Try again when someone turns theirs off.";
    pub const UNAVAILABLE: &str = "Cameras are unavailable right now. Try again in a moment.";
    pub const ENCODER: &str = "This phone couldn’t encode the camera’s video.";
    pub const LOST: &str = "Your camera lost its connection to the server. Turn it on again.";
    pub const NO_PUBLISH: &str =
        "Couldn’t connect your camera to the server. Try again in a moment.";
    pub const ATTACH_FORBIDDEN: &str = "Your camera took too long to start. Turn it on again.";
    pub const ATTACH_UNAVAILABLE: &str =
        "The server couldn’t add your camera to the room. Try again in a moment.";
    pub const RELAY_ENDED: &str = "The server turned your camera off. Turn it on again.";
    pub const MODERATED: &str = "Your camera was turned off by the server operator.";
}

/// The room's view ticket for its cameras (docs/93 D22): asked for while
/// faces are wanted, renewed at half its life, dropped with a new room
/// session. Pure state; the watcher's loop drives it.
#[derive(Debug, Default)]
pub(crate) struct ViewTickets {
    pub wanted: bool,
    pending_since: Option<Instant>,
    current: Option<(Vec<u8>, Instant, Duration)>,
}

/// A request unanswered this long is asked again (the web's 10 s).
const VIEW_TICKET_TIMEOUT: Duration = Duration::from_secs(10);

impl ViewTickets {
    /// Whether to send CameraWatch now.
    pub fn due(&mut self, now: Instant) -> bool {
        if !self.wanted {
            return false;
        }
        if let Some(since) = self.pending_since
            && now.duration_since(since) < VIEW_TICKET_TIMEOUT
        {
            return false;
        }
        let renew = match &self.current {
            None => true,
            Some((_, at, ttl)) => now.duration_since(*at) >= *ttl / 2,
        };
        if renew {
            self.pending_since = Some(now);
        }
        renew
    }

    /// The relay's CameraViewTicket.
    pub fn answered(&mut self, ticket: Vec<u8>, ttl_ms: u32, now: Instant) {
        self.pending_since = None;
        self.current = Some((ticket, now, Duration::from_millis(u64::from(ttl_ms.max(1)))));
    }

    /// The ticket a new dial may use: none in its last min(5 s, ttl/4).
    pub fn usable(&self, now: Instant) -> Option<Vec<u8>> {
        let (t, at, ttl) = self.current.as_ref()?;
        let margin = (*ttl / 4).min(Duration::from_secs(5));
        (now.duration_since(*at) + margin < *ttl).then(|| t.clone())
    }

    /// A new room session: the ticket is worthless.
    pub fn reset(&mut self) {
        self.pending_since = None;
        self.current = None;
    }

    /// When the loop should next look (renewal, or a lost request).
    pub fn next_check(&self, now: Instant) -> Duration {
        if !self.wanted {
            return Duration::from_secs(3600);
        }
        let mut d = Duration::from_secs(1);
        if let Some((_, at, ttl)) = &self.current {
            let renew_at = *at + *ttl / 2;
            d = d.min(renew_at.saturating_duration_since(now));
        }
        d.max(Duration::from_millis(50))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bridge_suffix_is_not_shown() {
        assert_eq!(display_name("Sam [web]"), "Sam");
        assert_eq!(display_name("bob"), "bob");
    }

    #[test]
    fn view_tickets_are_asked_once_renewed_at_half_life_and_dropped_on_reset() {
        let t0 = Instant::now();
        let mut v = ViewTickets::default();
        assert!(!v.due(t0), "not while no face is wanted");
        v.wanted = true;
        assert!(v.due(t0));
        assert!(!v.due(t0 + Duration::from_secs(1)), "one request in flight");
        v.answered(vec![1, 2], 60_000, t0 + Duration::from_secs(1));
        assert_eq!(v.usable(t0 + Duration::from_secs(2)), Some(vec![1, 2]));
        assert!(!v.due(t0 + Duration::from_secs(20)));
        assert!(
            v.due(t0 + Duration::from_secs(31)),
            "renewed at half its life"
        );
        // In its last 5 s a ticket is handed to no new dial.
        assert_eq!(v.usable(t0 + Duration::from_secs(57)), None);
        v.answered(vec![3], 60_000, t0 + Duration::from_secs(32));
        v.reset();
        assert_eq!(v.usable(t0 + Duration::from_secs(33)), None);
        assert!(v.due(t0 + Duration::from_secs(33)));
        // An unanswered request is asked again after 10 s.
        assert!(!v.due(t0 + Duration::from_secs(40)));
        assert!(v.due(t0 + Duration::from_secs(44)));
    }
}
