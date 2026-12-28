//! Block, the community rules and the app's contact (R100, docs/103 §5.6,
//! §5.7, D17, D18, D20, D22), once for both native apps.
//!
//! - **Blocks** live on the device only (OD13), per server, and are never
//!   pruned (OD24). [`SafetyStore`] keeps them in one JSON file the app
//!   names (its own data directory), with the community rules' acceptance.
//! - **Matching** ([`SafetyStore::room_blocks`]) is D18 from the room's
//!   roster, so iOS and Android hide the same streams, cameras, voices and
//!   nicknames. A person matches by participant ID and nickname together
//!   (IDs are reused). A block covers only the IDs seen (OD15): a resumed
//!   broadcast keeps its ID and stays blocked; a new broadcast or a rejoin
//!   under a new participant ID is not.
//! - The **community rules** (D20) are bundled text with a version; the
//!   app asks again when [`COMMUNITY_RULES_VERSION`] moves.

use crate::rooms::RoomView;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// The app's own contact, compiled in (D22, OD21): a change needs a release.
pub const APP_CONTACT: &str = "info@tuhismedia.fi";

/// The bundled community rules' version (D20). Moving it asks every user
/// to agree again.
pub const COMMUNITY_RULES_VERSION: u32 = 1;

/// [`APP_CONTACT`], for Settings › About and the sheets' foot.
#[uniffi::export]
pub fn app_contact() -> String {
    APP_CONTACT.to_owned()
}

/// `mailto:` for [`APP_CONTACT`].
#[uniffi::export]
pub fn app_contact_mailto() -> String {
    format!("mailto:{APP_CONTACT}")
}

/// One paragraph of the rules: `lead` is shown bold before `text` (empty
/// for a paragraph without one).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RulesParagraph {
    pub lead: String,
    pub text: String,
}

/// The community rules sheet (docs/103 §5.7).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CommunityRules {
    pub version: u32,
    pub title: String,
    pub paragraphs: Vec<RulesParagraph>,
    /// The line above Agree.
    pub zero_tolerance: String,
    pub agree: String,
    pub not_now: String,
}

const ZERO_TOLERANCE: &str = "There is no tolerance for objectionable content or abusive users.";

/// The bundled rules, the same words in both apps.
#[uniffi::export]
pub fn community_rules() -> CommunityRules {
    let p = |lead: &str, text: &str| RulesParagraph {
        lead: lead.to_owned(),
        text: text.to_owned(),
    };
    CommunityRules {
        version: COMMUNITY_RULES_VERSION,
        title: "Community rules".into(),
        paragraphs: vec![
            p(
                "",
                "gawk lets you watch and share screens, cameras and voice with other people. \
                 By using it you agree to these rules on every server you use.",
            ),
            p(
                ZERO_TOLERANCE,
                "Do not share or say anything sexual, violent, hateful, harassing, threatening \
                 or illegal, and do not share anything involving a minor in a sexual or harmful \
                 way. Content or users that break these rules may be removed and banned without \
                 notice.",
            ),
            p(
                "Report and block.",
                "Use Report on a stream or a person to tell the server's operator, who reviews \
                 reports. Use Block to stop seeing and hearing someone on this device.",
            ),
            p(
                "Each server has an operator.",
                "The operator of the server you use runs it, moderates it and may have their \
                 own terms, which are linked on the server's page in Settings.",
            ),
            p("Contact:", APP_CONTACT),
        ],
        zero_tolerance: ZERO_TOLERANCE.into(),
        agree: "Agree".into(),
        not_now: "Not now".into(),
    }
}

/// What a block entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, uniffi::Enum)]
#[serde(rename_all = "camelCase")]
pub enum BlockKind {
    /// One stream (its broadcast IDs only).
    Stream,
    /// A person: their streams, camera, voice and nickname (OD14).
    Person,
}

/// One block (D17). `server` is the relay's normalized origin
/// ([`server_key`]); `room_code` and `participant_id` name a person in a
/// room (empty and 0 otherwise); `voice_sessions` are their voice roster
/// sessions (a native Mumble user is matched by these and the name). A
/// person matches by ID and `nickname` together, never the ID alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct BlockEntry {
    /// Stable within the store: what [`SafetyStore::unblock`] takes.
    pub id: String,
    pub server: String,
    pub kind: BlockKind,
    pub broadcast_ids: Vec<String>,
    #[serde(default)]
    pub room_code: String,
    #[serde(default)]
    pub participant_id: u16,
    #[serde(default)]
    pub voice_sessions: Vec<u32>,
    /// As seen when blocked; may be empty for a standalone stream.
    #[serde(default)]
    pub nickname: String,
    /// Milliseconds since the Unix epoch.
    pub blocked_at_ms: u64,
}

impl BlockEntry {
    /// The Blocked list's row: the nickname as seen, or "Stream *code*".
    pub fn title(&self) -> String {
        if !self.nickname.is_empty() {
            self.nickname.clone()
        } else {
            format!(
                "Stream {}",
                self.broadcast_ids.first().map_or("", String::as_str)
            )
        }
    }
}

/// [`BlockEntry::title`].
#[uniffi::export]
pub fn block_title(entry: BlockEntry) -> String {
    entry.title()
}

/// What D18 hides in one room, from its roster: every list is what the
/// app must not subscribe, dial, play or name.
#[derive(Debug, Clone, PartialEq, Eq, Default, uniffi::Record)]
pub struct RoomBlocks {
    /// Tiles not to subscribe (R86's Choose mechanism).
    pub streams: Vec<String>,
    /// Cameras never to dial.
    pub cameras: Vec<String>,
    /// Participants shown as one collapsed "Blocked person" row, and with
    /// no nickname on a tile or face.
    pub people: Vec<u16>,
    /// Voice roster sessions muted on this device.
    pub voice_sessions: Vec<u32>,
}

/// The Block confirmation's words (docs/103 §5.6).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct BlockSheetCopy {
    pub title: String,
    pub body: String,
    /// The limits (OD15).
    pub help: String,
    pub block: String,
    pub contact: String,
}

/// The confirmation for blocking `nickname` (a person, or a stream's
/// label) on the server at `relay_url`; an empty nickname is "this stream".
#[uniffi::export]
pub fn block_sheet_copy(relay_url: String, nickname: String) -> BlockSheetCopy {
    let host = crate::reports::server_host(relay_url);
    let (title, body) = if nickname.is_empty() {
        (
            "Block this stream".to_owned(),
            format!("You won't see or hear this stream on {host}. They aren't told."),
        )
    } else {
        (
            format!("Block {nickname}"),
            format!("You won't see or hear {nickname} in rooms on {host}. They aren't told."),
        )
    };
    BlockSheetCopy {
        title,
        body,
        help: "A block covers the streams and person you saw. Someone who starts a new \
               broadcast or rejoins under a new session isn't blocked. Report them so the \
               operator can ban them."
            .into(),
        block: "Block".into(),
        contact: format!("Contact: {APP_CONTACT}"),
    }
}

/// A relay URL as blocks key it: its origin, lowercased, without a path.
/// An unparsable URL keys as itself, trimmed.
#[uniffi::export]
pub fn server_key(relay_url: String) -> String {
    match url::Url::parse(relay_url.trim()) {
        Ok(u) => u.origin().ascii_serialization().to_ascii_lowercase(),
        Err(_) => relay_url.trim().to_owned(),
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    #[serde(default)]
    rules_accepted: u32,
    #[serde(default)]
    blocks: Vec<BlockEntry>,
    #[serde(default)]
    next_id: u64,
}

/// The device's blocks and the rules' acceptance, in one file. Every
/// change is written at once (a temporary file renamed over the old).
/// A file that can't be read starts the store empty; one that can't be
/// written keeps the change in memory for this run.
#[derive(uniffi::Object)]
pub struct SafetyStore {
    path: Option<PathBuf>,
    saved: Mutex<Saved>,
    /// The nicknames each room showed in the last view [`room_blocks`] saw,
    /// by (server, room code), with that view's snapshot: what a rename is
    /// told from. Lock order: `saved`, then this.
    ///
    /// [`room_blocks`]: SafetyStore::room_blocks
    seen: Mutex<HashMap<(String, String), Seen>>,
}

/// One room's last view, for [`SafetyStore::follow_renames`].
struct Seen {
    snapshot_id: u64,
    nicknames: Vec<(u16, String)>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

impl SafetyStore {
    fn save(&self, s: &Saved) {
        let Some(path) = &self.path else { return };
        let Ok(json) = serde_json::to_vec_pretty(s) else {
            return;
        };
        let tmp = path.with_extension("tmp");
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }

    /// A blocked person who renamed since the last view of the same
    /// snapshot is the same person, so their block takes the new name. A new
    /// snapshot may give the ID to someone else, so a rename across one (or
    /// in a view with no snapshot ID) is not followed. Whether a block moved.
    fn follow_renames(&self, s: &mut Saved, server: &str, room: &RoomView) -> bool {
        let code = room.code.to_ascii_lowercase();
        let mut pids: Vec<u16> = room
            .people
            .iter()
            .map(|p| p.id)
            .chain(room.voice.iter().map(|v| v.participant_id))
            .filter(|&p| p != 0)
            .collect();
        pids.sort_unstable();
        pids.dedup();
        let nicknames: Vec<(u16, String)> = pids
            .into_iter()
            .filter_map(|p| nickname_in(room, p).map(|n| (p, n.to_owned())))
            .collect();
        let now = Seen {
            snapshot_id: room.snapshot_id,
            nicknames,
        };
        let prev = self
            .seen
            .lock()
            .unwrap()
            .insert((server.to_owned(), code.clone()), now);
        let Some(prev) = prev else { return false };
        if room.snapshot_id == 0 || prev.snapshot_id != room.snapshot_id {
            return false;
        }
        let mut moved = false;
        for (pid, was) in &prev.nicknames {
            let Some(name) = nickname_in(room, *pid) else {
                continue;
            };
            if name == was {
                continue;
            }
            for b in s.blocks.iter_mut().filter(|b| {
                b.server == server
                    && b.kind == BlockKind::Person
                    && b.room_code == code
                    && b.participant_id == *pid
                    && b.nickname == *was
            }) {
                b.nickname = name.to_owned();
                moved = true;
            }
        }
        moved
    }

    fn add(&self, mut e: BlockEntry) -> BlockEntry {
        let mut s = self.saved.lock().unwrap();
        s.next_id += 1;
        e.id = format!("b{}", s.next_id);
        e.blocked_at_ms = now_ms();
        s.blocks.push(e.clone());
        self.save(&s);
        e
    }
}

#[uniffi::export]
impl SafetyStore {
    /// Opens the store at `path` (a file in the app's own data directory).
    #[uniffi::constructor]
    pub fn open(path: String) -> Arc<Self> {
        let path = PathBuf::from(path);
        let saved = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Arc::new(SafetyStore {
            path: Some(path),
            saved: Mutex::new(saved),
            seen: Mutex::default(),
        })
    }

    /// A store that writes nothing (UI tests, previews).
    #[uniffi::constructor]
    pub fn in_memory() -> Arc<Self> {
        Arc::new(SafetyStore {
            path: None,
            saved: Mutex::default(),
            seen: Mutex::default(),
        })
    }

    // --- the community rules (D20) ---

    /// The sheet comes up before the first watch, room, call or broadcast,
    /// and again when the rules' version moves.
    pub fn needs_rules_agreement(&self) -> bool {
        self.saved.lock().unwrap().rules_accepted < COMMUNITY_RULES_VERSION
    }

    /// Agree: records this version, on the device only.
    pub fn accept_rules(&self) {
        let mut s = self.saved.lock().unwrap();
        s.rules_accepted = COMMUNITY_RULES_VERSION;
        self.save(&s);
    }

    /// The version last agreed to (0 for none).
    pub fn rules_accepted_version(&self) -> u32 {
        self.saved.lock().unwrap().rules_accepted
    }

    // --- blocks (D17) ---

    /// Every block, grouped by server, newest first within each.
    pub fn blocks(&self) -> Vec<BlockEntry> {
        let mut v = self.saved.lock().unwrap().blocks.clone();
        v.sort_by(|a, b| {
            a.server
                .cmp(&b.server)
                .then(b.blocked_at_ms.cmp(&a.blocked_at_ms))
                .then(b.id.cmp(&a.id))
        });
        v
    }

    pub fn unblock(&self, id: String) {
        let mut s = self.saved.lock().unwrap();
        s.blocks.retain(|b| b.id != id);
        self.save(&s);
    }

    /// Blocks one stream (a tile, or a standalone stream). `label` is the
    /// tile's label, empty for a standalone stream.
    pub fn block_stream(
        &self,
        relay_url: String,
        broadcast_id: String,
        label: String,
        room_code: String,
    ) -> BlockEntry {
        self.add(BlockEntry {
            id: String::new(),
            server: server_key(relay_url),
            kind: BlockKind::Stream,
            broadcast_ids: vec![broadcast_id.to_ascii_uppercase()],
            room_code: room_code.to_ascii_lowercase(),
            participant_id: 0,
            voice_sessions: vec![],
            nickname: label,
            blocked_at_ms: 0,
        })
    }

    /// Blocks a person in `room`: their participant ID, every broadcast ID
    /// the roster gives them (their streams, their camera) and their voice
    /// session (OD14).
    pub fn block_person(
        &self,
        relay_url: String,
        room: RoomView,
        participant_id: u16,
    ) -> BlockEntry {
        let nickname = nickname_in(&room, participant_id)
            .unwrap_or_default()
            .to_owned();
        let mut broadcast_ids: Vec<String> = room
            .stream_owners
            .iter()
            .filter(|o| o.participant_id == participant_id)
            .map(|o| o.broadcast_id.clone())
            .chain(
                room.cameras
                    .iter()
                    .filter(|c| c.participant_id == participant_id)
                    .map(|c| c.broadcast_id.clone()),
            )
            .map(|id| id.to_ascii_uppercase())
            .collect();
        broadcast_ids.dedup();
        let voice_sessions = room
            .voice
            .iter()
            .filter(|v| !v.native && v.participant_id == participant_id)
            .map(|v| v.session)
            .collect();
        self.add(BlockEntry {
            id: String::new(),
            server: server_key(relay_url),
            kind: BlockKind::Person,
            broadcast_ids,
            room_code: room.code.to_ascii_lowercase(),
            participant_id,
            voice_sessions,
            nickname,
            blocked_at_ms: 0,
        })
    }

    /// Blocks a native Mumble user in `room`'s voice roster by session.
    pub fn block_voice_user(
        &self,
        relay_url: String,
        room_code: String,
        session: u32,
        name: String,
    ) -> BlockEntry {
        self.add(BlockEntry {
            id: String::new(),
            server: server_key(relay_url),
            kind: BlockKind::Person,
            broadcast_ids: vec![],
            room_code: room_code.to_ascii_lowercase(),
            participant_id: 0,
            voice_sessions: vec![session],
            nickname: name,
            blocked_at_ms: 0,
        })
    }

    /// Whether a standalone stream is blocked (D18's "You blocked this
    /// stream" card).
    pub fn is_stream_blocked(&self, relay_url: String, broadcast_id: String) -> bool {
        let server = server_key(relay_url);
        let id = broadcast_id.to_ascii_uppercase();
        self.saved
            .lock()
            .unwrap()
            .blocks
            .iter()
            .any(|b| b.server == server && b.broadcast_ids.contains(&id))
    }

    /// The blocks that cover a standalone stream, for its card's Unblock.
    pub fn blocks_for_stream(&self, relay_url: String, broadcast_id: String) -> Vec<BlockEntry> {
        let server = server_key(relay_url);
        let id = broadcast_id.to_ascii_uppercase();
        self.saved
            .lock()
            .unwrap()
            .blocks
            .iter()
            .filter(|b| b.server == server && b.broadcast_ids.contains(&id))
            .cloned()
            .collect()
    }

    /// The person block that hides `participant_id` in `room`, if any:
    /// what the collapsed row's Unblock removes.
    pub fn block_for_person(
        &self,
        relay_url: String,
        room: RoomView,
        participant_id: u16,
    ) -> Option<BlockEntry> {
        let s = self.saved.lock().unwrap();
        let server = server_key(relay_url);
        let ctx = RoomCtx::new(&server, &room);
        s.blocks
            .iter()
            .find(|b| ctx.blocks_person(b, participant_id))
            .cloned()
    }

    /// D18 for one room, from its roster. The apps ask on every view, so
    /// this is also where a blocked person's rename is followed
    /// ([`follow_renames`](Self::follow_renames)).
    pub fn room_blocks(&self, relay_url: String, room: RoomView) -> RoomBlocks {
        let mut s = self.saved.lock().unwrap();
        let server = server_key(relay_url);
        if self.follow_renames(&mut s, &server, &room) {
            self.save(&s);
        }
        room_blocks(&s.blocks, &server, &room)
    }
}

/// The nickname `pid` shows in `room` now: the roster's, or their voice
/// name. What a person block records and, with the ID, matches: participant
/// IDs restart at 1 whenever a room starts on a pod (a relay restart, a
/// failover, a recreated static room), so an ID alone later names a
/// stranger.
fn nickname_in(room: &RoomView, pid: u16) -> Option<&str> {
    room.people
        .iter()
        .find(|p| p.id == pid)
        .map(|p| p.nickname.as_str())
        .or_else(|| {
            room.voice
                .iter()
                .find(|v| v.participant_id == pid)
                .map(|v| v.name.as_str())
        })
}

/// The room a match is made in.
struct RoomCtx<'a> {
    server: &'a str,
    code: String,
    room: &'a RoomView,
}

impl<'a> RoomCtx<'a> {
    fn new(server: &'a str, room: &'a RoomView) -> Self {
        RoomCtx {
            server,
            code: room.code.to_ascii_lowercase(),
            room,
        }
    }

    /// The broadcast IDs the roster gives `pid`: their streams and camera.
    fn owned_ids(&self, pid: u16) -> impl Iterator<Item = String> + '_ {
        self.room
            .stream_owners
            .iter()
            .filter(move |o| o.participant_id == pid)
            .map(|o| o.broadcast_id.to_ascii_uppercase())
            .chain(
                self.room
                    .cameras
                    .iter()
                    .filter(move |c| c.participant_id == pid)
                    .map(|c| c.broadcast_id.to_ascii_uppercase()),
            )
    }

    /// Whether person block `b` covers participant `pid` here: the same
    /// participant in the same room under the nickname blocked
    /// ([`nickname_in`]), or someone who owns a broadcast the block saw (a
    /// broadcaster who resumed keeps their ID, OD15).
    fn blocks_person(&self, b: &BlockEntry, pid: u16) -> bool {
        if b.server != self.server || b.kind != BlockKind::Person || pid == 0 {
            return false;
        }
        (b.participant_id == pid
            && b.room_code == self.code
            && nickname_in(self.room, pid) == Some(b.nickname.as_str()))
            || self.owned_ids(pid).any(|id| b.broadcast_ids.contains(&id))
    }
}

fn room_blocks(blocks: &[BlockEntry], server: &str, room: &RoomView) -> RoomBlocks {
    let ctx = RoomCtx::new(server, room);
    let here: Vec<&BlockEntry> = blocks.iter().filter(|b| b.server == server).collect();
    let blocked_id = |id: &str| {
        let id = id.to_ascii_uppercase();
        here.iter().any(|b| b.broadcast_ids.contains(&id))
    };
    // Everyone the roster names: people, stream owners, camera owners and
    // gawk voice users.
    let mut pids: Vec<u16> = room
        .people
        .iter()
        .map(|p| p.id)
        .chain(room.stream_owners.iter().map(|o| o.participant_id))
        .chain(room.cameras.iter().map(|c| c.participant_id))
        .chain(room.voice.iter().map(|v| v.participant_id))
        .filter(|&p| p != 0)
        .collect();
    pids.sort_unstable();
    pids.dedup();
    let people: Vec<u16> = pids
        .into_iter()
        .filter(|&p| here.iter().any(|b| ctx.blocks_person(b, p)))
        .collect();
    let owner = |id: &str| {
        room.stream_owners
            .iter()
            .find(|o| o.broadcast_id.eq_ignore_ascii_case(id))
            .map(|o| o.participant_id)
    };
    let streams = room
        .tiles
        .iter()
        .filter(|t| {
            blocked_id(&t.broadcast_id)
                || owner(&t.broadcast_id).is_some_and(|p| people.contains(&p))
        })
        .map(|t| t.broadcast_id.clone())
        .collect();
    let cameras = room
        .cameras
        .iter()
        .filter(|c| blocked_id(&c.broadcast_id) || people.contains(&c.participant_id))
        .map(|c| c.broadcast_id.clone())
        .collect();
    let voice_sessions = room
        .voice
        .iter()
        .filter(|v| {
            (v.participant_id != 0 && people.contains(&v.participant_id))
                || (v.native
                    && here.iter().any(|b| {
                        // A native user: their session and name (murmur
                        // reuses sessions after a restart).
                        b.kind == BlockKind::Person
                            && b.participant_id == 0
                            && b.room_code == ctx.code
                            && b.voice_sessions.contains(&v.session)
                            && b.nickname == v.name
                    }))
        })
        .map(|v| v.session)
        .collect();
    RoomBlocks {
        streams,
        cameras,
        people,
        voice_sessions,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rooms::{RoomCameraInfo, RoomPerson, RoomTile, StreamOwner, VoiceMember};

    const RELAY: &str = "https://relay.example:4433";

    fn voice(session: u32, pid: u16, name: &str) -> VoiceMember {
        VoiceMember {
            session,
            name: name.into(),
            participant_id: pid,
            native: pid == 0,
            self_mute: false,
            self_deaf: false,
            server_mute: false,
            server_deaf: false,
            suppressed: false,
            listening: false,
        }
    }

    /// Mika (7) streams K7XQ2M with camera CAM777 and is in voice; Sam (8)
    /// is you; Pekka is a native Mumble user.
    fn room(mika: u16, stream: &str) -> RoomView {
        RoomView {
            code: "QX7P2K".into(),
            display_name: String::new(),
            participants: 2,
            tiles: vec![
                RoomTile {
                    broadcast_id: stream.into(),
                    label: "Mika".into(),
                    live: true,
                    viewer_count: 1,
                },
                RoomTile {
                    broadcast_id: "S8S8S8".into(),
                    label: "Sam".into(),
                    live: true,
                    viewer_count: 1,
                },
            ],
            people: vec![
                RoomPerson {
                    id: mika,
                    nickname: "Mika".into(),
                    streaming: true,
                },
                RoomPerson {
                    id: 8,
                    nickname: "Sam".into(),
                    streaming: true,
                },
            ],
            your_id: 8,
            creator: false,
            dynamic: true,
            attach_ok: true,
            voice_capable: true,
            cameras_capable: true,
            voice_available: true,
            voice: vec![
                voice(41, mika, "Mika"),
                voice(42, 8, "Sam"),
                voice(43, 0, "Pekka"),
            ],
            cameras: vec![RoomCameraInfo {
                participant_id: mika,
                broadcast_id: "CAM777".into(),
                live: true,
            }],
            stream_owners: vec![
                StreamOwner {
                    broadcast_id: stream.into(),
                    participant_id: mika,
                },
                StreamOwner {
                    broadcast_id: "S8S8S8".into(),
                    participant_id: 8,
                },
            ],
            voice_private: false,
            creator_token_hex: String::new(),
            ask_capable: false,
            ask_to_join: false,
            keeper: false,
            knocks: vec![],
            takes_reports: false,
            terms_url: None,
            snapshot_id: 0,
        }
    }

    // D18: a blocked participant's stream, camera, voice and nickname.
    #[test]
    fn a_blocked_person_loses_their_stream_camera_voice_and_name() {
        let store = SafetyStore::in_memory();
        assert_eq!(
            store.room_blocks(RELAY.into(), room(7, "K7XQ2M")),
            RoomBlocks::default()
        );
        let e = store.block_person(RELAY.into(), room(7, "K7XQ2M"), 7);
        assert_eq!(e.nickname, "Mika");
        assert_eq!(e.broadcast_ids, ["K7XQ2M", "CAM777"]);
        assert_eq!(e.voice_sessions, [41]);
        assert_eq!(
            store.room_blocks(RELAY.into(), room(7, "K7XQ2M")),
            RoomBlocks {
                streams: vec!["K7XQ2M".into()],
                cameras: vec!["CAM777".into()],
                people: vec![7],
                voice_sessions: vec![41],
            }
        );
        // Another server's room with the same code is untouched.
        assert_eq!(
            store.room_blocks("https://other.example:4433".into(), room(7, "K7XQ2M")),
            RoomBlocks::default()
        );
        assert!(
            store
                .block_for_person(RELAY.into(), room(7, "K7XQ2M"), 7)
                .is_some()
        );
    }

    // OD15: a broadcaster who resumes keeps their broadcast ID, so a rejoin
    // under a new participant ID is still blocked; a new broadcast from a
    // new participant is not.
    #[test]
    fn a_resumed_broadcast_stays_blocked_and_a_new_one_does_not() {
        let store = SafetyStore::in_memory();
        store.block_person(RELAY.into(), room(7, "K7XQ2M"), 7);
        let rejoined = store.room_blocks(RELAY.into(), room(12, "K7XQ2M"));
        assert_eq!(rejoined.people, [12]);
        assert_eq!(rejoined.streams, ["K7XQ2M"]);
        assert_eq!(rejoined.voice_sessions, [41]);
        let mut fresh = room(12, "NEW123");
        fresh.cameras.clear();
        assert_eq!(
            store.room_blocks(RELAY.into(), fresh),
            RoomBlocks::default()
        );
    }

    // A stream block hides that stream only; the person stays.
    #[test]
    fn a_stream_block_hides_only_the_stream() {
        let store = SafetyStore::in_memory();
        store.block_stream(
            RELAY.into(),
            "k7xq2m".into(),
            "Mika".into(),
            "QX7P2K".into(),
        );
        let b = store.room_blocks(RELAY.into(), room(7, "K7XQ2M"));
        assert_eq!(b.streams, ["K7XQ2M"]);
        assert!(b.people.is_empty() && b.cameras.is_empty() && b.voice_sessions.is_empty());
        assert!(store.is_stream_blocked(RELAY.into(), "K7XQ2M".into()));
        assert!(!store.is_stream_blocked("https://other.example".into(), "K7XQ2M".into()));
    }

    // A native Mumble user is matched by roster session in that room.
    #[test]
    fn a_blocked_native_user_is_muted() {
        let store = SafetyStore::in_memory();
        store.block_voice_user(RELAY.into(), "qx7p2k".into(), 43, "Pekka".into());
        let b = store.room_blocks(RELAY.into(), room(7, "K7XQ2M"));
        assert_eq!(b.voice_sessions, [43]);
        assert!(b.people.is_empty());
    }

    // Participant IDs restart at 1 whenever the room starts on a pod (a
    // relay restart, a failover, a recreated static room) and Mumble
    // sessions when murmur restarts, so an ID alone later names a stranger.
    // A person block needs the ID and the nickname it was made with; a
    // broadcast ID still matches alone.
    #[test]
    fn a_stranger_who_later_holds_the_id_is_not_blocked() {
        let store = SafetyStore::in_memory();
        store.block_person(RELAY.into(), room(7, "K7XQ2M"), 7);
        store.block_voice_user(RELAY.into(), "qx7p2k".into(), 43, "Pekka".into());
        let mut later = room(7, "NEW123");
        later.people[0].nickname = "Aino".into();
        later.voice[0] = voice(50, 7, "Aino");
        later.voice[2] = voice(43, 0, "Someone");
        later.cameras[0].broadcast_id = "CAM999".into();
        assert_eq!(
            store.room_blocks(RELAY.into(), later.clone()),
            RoomBlocks::default()
        );
        assert!(store.block_for_person(RELAY.into(), later, 7).is_none());
    }

    /// `room(7, …)` in snapshot `id`, with Mika renamed Mikko and nothing
    /// of the broadcasts the block saw: only the name can match.
    fn renamed(id: u64) -> RoomView {
        let mut r = room(7, "NEW111");
        r.snapshot_id = id;
        r.people[0].nickname = "Mikko".into();
        r.voice[0] = voice(41, 7, "Mikko");
        r.cameras[0].broadcast_id = "CAM999".into();
        r
    }

    // Review of #1114, round 1: a blocked person who renames in the same
    // snapshot is the same person, so the block takes the new name.
    #[test]
    fn a_rename_in_the_same_snapshot_keeps_the_block() {
        let store = SafetyStore::in_memory();
        let mut before = room(7, "K7XQ2M");
        before.snapshot_id = 5;
        store.block_person(RELAY.into(), before.clone(), 7);
        let _ = store.room_blocks(RELAY.into(), before);
        let blocks = store.room_blocks(RELAY.into(), renamed(5));
        assert_eq!(blocks.people, vec![7]);
        assert_eq!(blocks.voice_sessions, vec![41]);
        assert_eq!(store.blocks()[0].nickname, "Mikko");
    }

    // A new snapshot may give the ID to someone else, and a view with no
    // snapshot ID says nothing: neither is followed.
    #[test]
    fn a_rename_across_snapshots_is_not_followed() {
        for (first, then) in [(5, 6), (0, 0)] {
            let store = SafetyStore::in_memory();
            let mut before = room(7, "K7XQ2M");
            before.snapshot_id = first;
            store.block_person(RELAY.into(), before.clone(), 7);
            let _ = store.room_blocks(RELAY.into(), before);
            let blocks = store.room_blocks(RELAY.into(), renamed(then));
            assert!(blocks.people.is_empty(), "{first} → {then}: {blocks:?}");
            assert_eq!(store.blocks()[0].nickname, "Mika");
        }
    }

    // D17, OD24: blocks and the rules' acceptance survive a restart, and
    // Unblock removes one.
    #[test]
    fn the_store_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("gawk-safety-{}", std::process::id()));
        let path = dir.join("safety.json");
        let _ = std::fs::remove_file(&path);
        let p = path.to_string_lossy().into_owned();
        let store = SafetyStore::open(p.clone());
        assert!(store.needs_rules_agreement());
        store.accept_rules();
        let person = store.block_person(RELAY.into(), room(7, "K7XQ2M"), 7);
        store.block_stream(RELAY.into(), "ZZZ999".into(), String::new(), String::new());
        drop(store);

        let store = SafetyStore::open(p.clone());
        assert!(!store.needs_rules_agreement());
        assert_eq!(store.rules_accepted_version(), COMMUNITY_RULES_VERSION);
        let blocks = store.blocks();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].title(), "Stream ZZZ999", "newest first");
        assert_eq!(blocks[1].title(), "Mika");
        store.unblock(person.id);
        drop(store);
        let store = SafetyStore::open(p);
        assert_eq!(store.blocks().len(), 1);
        assert_eq!(
            store.room_blocks(RELAY.into(), room(7, "K7XQ2M")),
            RoomBlocks::default()
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    // D20: the rules carry the zero-tolerance line and the contact.
    #[test]
    fn the_rules_carry_the_line_above_agree_and_the_contact() {
        let r = community_rules();
        assert_eq!(r.version, COMMUNITY_RULES_VERSION);
        assert_eq!(
            r.zero_tolerance,
            "There is no tolerance for objectionable content or abusive users."
        );
        assert_eq!(r.paragraphs[1].lead, r.zero_tolerance);
        assert_eq!(r.paragraphs.last().unwrap().text, "info@tuhismedia.fi");
        assert_eq!(app_contact_mailto(), "mailto:info@tuhismedia.fi");
    }

    #[test]
    fn servers_key_by_origin() {
        assert_eq!(
            server_key("https://Relay.Example:4433/".into()),
            "https://relay.example:4433"
        );
        assert_eq!(
            server_key("https://gawk.ioio.fi".into()),
            "https://gawk.ioio.fi"
        );
    }

    #[test]
    fn the_block_sheet_says_what_happens() {
        let c = block_sheet_copy(RELAY.into(), "Mika".into());
        assert_eq!(c.title, "Block Mika");
        assert_eq!(
            c.body,
            "You won't see or hear Mika in rooms on relay.example. They aren't told."
        );
    }
}
