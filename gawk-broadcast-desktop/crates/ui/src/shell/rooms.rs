//! Rooms: the name in a room, the pending and recent rooms, choosing,
//! leaving and the end of a room.

use super::*;

/// A room left with Leave room: what Rejoin joins again.
#[derive(Debug, Clone)]
pub(super) struct LeftRoom {
    pub(super) code: String,
    attach: String,
    creator: String,
}

/// The saved name everywhere it shows: the config, and the field
/// `read_settings` reads back at Start (docs/68 §8), with its avatar. A
/// name ends the name step's skip (docs/73 D9).
pub(super) fn set_nickname(ui: &MainWindow, sh: &mut Shell, nick: &str) {
    sh.cfg.nickname = nick.to_owned();
    if !nick.is_empty() {
        sh.cfg.nickname_skipped = false;
    }
    show_nickname(ui, &sh.cfg);
    save_config(sh);
}

pub(super) fn show_nickname(ui: &MainWindow, cfg: &Config) {
    let nick = cfg.nickname.as_str();
    ui.set_room_nickname(nick.into());
    ui.set_room_nickname_initial(if nick.is_empty() {
        SharedString::new()
    } else {
        initial_of(nick).into()
    });
    ui.set_room_nickname_tint(tint_for(nick));
    ui.set_nickname_skipped(cfg.nickname_skipped);
}

/// A name field committed (docs/73 D5): sanitized as a link's `nick=` is
/// (D9), saved, and sent to the room if there is one. The field is reset
/// to the result either way, so a name that sanitizes to the saved one
/// still shows tidied.
pub(super) fn commit_nickname(ui: &MainWindow, sh: &mut Shell, raw: &str) {
    let nick = gawk_engine::link::sanitize_nickname(raw);
    if nick == sh.cfg.nickname {
        show_nickname(ui, &sh.cfg);
        return;
    }
    set_nickname(ui, sh, &nick);
    flush_nickname(sh);
}

/// Sends the current nickname to the running session unless it is the one
/// already sent. Called when a name is committed.
pub(super) fn flush_nickname(sh: &mut Shell) {
    let nick = sh.cfg.nickname.clone();
    if nick == sh.nick_sent {
        return;
    }
    if let Some(session) = sh.session.clone() {
        session.room_set_nickname(&nick);
    }
    sh.nick_sent = nick;
}

/// The pending room's detail line when "Create a new room" was chosen
/// before going live. The window compares against this literal to label
/// the Go live button.
pub(super) const PENDING_CREATE_DETAIL: &str = "Made when you go live";

/// The Ready page's Room row (docs/60 D8): the room the next broadcast
/// joins or creates, as (label, detail). Empty = none.
pub(super) fn pending_room_view(cfg: &Config, pending_create: bool) -> (String, String) {
    if pending_create {
        return ("New room".into(), PENDING_CREATE_DETAIL.into());
    }
    match parse_room_input(&cfg.room) {
        Some(RoomInput { code, .. }) => (code, "Joins when you go live".into()),
        None => (String::new(), String::new()),
    }
}

/// "today", "yesterday", "3 days ago".
pub(super) fn ago(now: u64, then: u64) -> String {
    if then == 0 || then > now {
        return "recently".into();
    }
    match (now - then) / 86_400 {
        0 => "today".into(),
        1 => "yesterday".into(),
        d if d < 30 => format!("{d} days ago"),
        _ => "over a month ago".into(),
    }
}

/// "Your rooms" (docs/60 D8): saved rooms first, each group most recent
/// first (the config keeps that order).
pub(super) fn recent_rows(cfg: &Config, now: u64) -> Vec<RecentRow> {
    let row = |r: &config::RecentRoom| RecentRow {
        code: r.code.clone().into(),
        detail: if r.saved {
            format!("Saved · last joined {}", ago(now, r.last_joined))
        } else {
            format!("Last joined {}", ago(now, r.last_joined))
        }
        .into(),
        saved: r.saved,
    };
    let saved = cfg.recent_rooms.iter().filter(|r| r.saved).map(row);
    let others = cfg.recent_rooms.iter().filter(|r| !r.saved).map(row);
    saved.chain(others).collect()
}

/// What the room field was read as, and whether Join may go (docs/60 D8):
/// a pasted link is echoed so the user sees its key was picked up.
pub(super) fn room_input_echo(input: &str) -> (String, bool) {
    if input.trim().is_empty() {
        return (String::new(), false);
    }
    match parse_room_input(input) {
        None => ("That isn't a room code or a room link.".into(), false),
        Some(RoomInput {
            code,
            grant: Some(RoomGrant::Attach(_)),
        }) => (format!("Room {code} · key included"), true),
        Some(RoomInput {
            code,
            grant: Some(RoomGrant::Creator(_)),
        }) => (format!("Room {code} · you made this room"), true),
        Some(RoomInput { code, grant: None }) if input.contains("#/room/") => {
            (format!("Room {code}"), true)
        }
        Some(_) => (String::new(), true),
    }
}

/// The next broadcast joins no room: its code goes with the credentials
/// stored for it.
pub(super) fn clear_pending_room(cfg: &mut Config) {
    cfg.room.clear();
    cfg.room_attach_secret.clear();
    cfg.room_creator_token.clear();
    cfg.room_server.clear();
}

/// The code of the room we are in, or the one being joined.
pub(super) fn current_room_code(sh: &Shell, ui: &MainWindow) -> String {
    match &sh.room {
        Some(s) => s.code.clone(),
        None => ui.get_room_code().to_string(),
    }
}

/// Clears the pending room when it is `code`: the room is gone for us.
pub(super) fn forget_pending_room(sh: &mut Shell, code: &str) {
    let pending = parse_room_input(&sh.cfg.room).map(|r| r.code);
    if !code.is_empty() && pending.is_some_and(|p| p.eq_ignore_ascii_case(code)) {
        clear_pending_room(&mut sh.cfg);
        save_config(sh);
    }
}

/// How a room session's end shows (docs/60 D10).
#[derive(Debug, PartialEq, Eq)]
pub(super) enum RoomEndView {
    /// We ended it ourselves: back to "Not in a room", no card.
    Quiet,
    /// The join never worked, or we are not live: one status line.
    Status(String),
    /// Someone else ended a room we were in, while live: a card.
    Card(String, String),
}

pub(super) fn sentence(s: &str) -> String {
    let mut c = s.chars();
    let first: String = c
        .next()
        .map(|f| f.to_uppercase().collect())
        .unwrap_or_default();
    let mut out = first + c.as_str();
    if !out.ends_with('.') {
        out.push('.');
    }
    out
}

pub(super) fn room_end_view(
    by_me: bool,
    joined: bool,
    live: bool,
    code: &str,
    reason: &str,
) -> RoomEndView {
    if by_me {
        return RoomEndView::Quiet;
    }
    if !joined {
        return RoomEndView::Status(format!("Couldn't join the room: {reason}."));
    }
    if !live {
        return RoomEndView::Status(sentence(reason));
    }
    let title = if code.is_empty() {
        "The room is over".to_string()
    } else {
        format!("Room {code} is over")
    };
    RoomEndView::Card(
        title,
        format!(
            "{} Your stream is still live on its own code, and people watching through it are still watching.",
            sentence(reason)
        ),
    )
}

/// The card for our stream being removed by the room's creator (D10).
pub(super) fn removed_card(code: &str) -> (String, String) {
    (
        if code.is_empty() {
            "Your stream was removed from the room".to_string()
        } else {
            format!("Your stream was removed from {code}")
        },
        "The room's creator took your stream out of the room. It is still live on its own code, and people watching through it are still watching.".to_string(),
    )
}

/// Resets the per-room-session flags for a new join or mint.
pub(super) fn begin_room_session(sh: &mut Shell, key: &str) {
    sh.room_leaving = false;
    sh.room_ending_by_me = false;
    sh.room_joined = false;
    sh.room = None;
    sh.room_key_used = key.to_owned();
}

/// A room was chosen in the sheet (docs/60 D8). It becomes the room the
/// next broadcast joins, and when live it is joined now. The grant a pasted
/// link carried wins over a key on file for that room.
pub(super) fn choose_room(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, input: RoomInput) {
    let mut sh = shell.borrow_mut();
    let (attach, creator) = store_room_choice(&mut sh.cfg, &input);
    sh.pending_create = false;
    // A room chosen replaces the one just left (docs/64 D6).
    sh.left_room = None;
    ui.set_room_left("".into());
    save_config(&mut sh);
    refresh_ready(ui, &sh.cfg, false);
    ui.set_show_room_sheet(false);
    ui.set_room_input("".into());
    ui.set_room_input_echo("".into());
    ui.set_room_input_ok(false);
    ui.set_room_input_code("".into());
    let Some(session) = sh.session.clone() else {
        return;
    };
    sh.room_grant = if creator.is_empty() {
        attach_grant(&attach)
    } else {
        Some(RoomGrant::Creator(creator.clone()))
    };
    begin_room_session(&mut sh, &attach);
    drop(sh);
    log::info!("room join requested");
    session.room_join(&input.code, &attach, &creator);
    ui.set_room_active(true);
    ui.set_room_code(input.code.into());
    ui.set_room_link("".into());
    ui.set_room_status("Joining the room…".into());
}

/// The room a start joins and what it presents: (code, attach key, creator
/// token hex). docs/68 D5a, the choke point: stored credentials go only to
/// the server they were stored for; otherwise none do, and the relay's own
/// prompt asks. A grant in a stored room link is the user's, for this
/// server.
pub(super) fn start_room(cfg: &Config, room: Option<&RoomInput>) -> (String, String, String) {
    let Some(RoomInput { code, grant }) = room else {
        return (String::new(), String::new(), String::new());
    };
    let (stored_attach, stored_creator) = cfg.pending_room_credentials();
    if stored_attach.is_empty()
        && stored_creator.is_empty()
        && (!cfg.room_attach_secret.is_empty() || !cfg.room_creator_token.is_empty())
    {
        log::info!("the room's stored credentials belong to another server; not presented");
    }
    let attach = match grant {
        Some(RoomGrant::Attach(k)) => k.clone(),
        _ => stored_attach,
    };
    let creator = match grant {
        Some(RoomGrant::Creator(hex)) => hex.clone(),
        _ => stored_creator,
    };
    (code.clone(), attach, creator)
}

/// Records the chosen room as the one the next broadcast joins, and
/// returns its (attach key, creator token hex).
///
/// `room` is stored in the clear, so it holds only the code: a pasted
/// link's grant goes to the wrapped `roomAttachSecret` or
/// `roomCreatorToken` (review of #381).
pub(super) fn store_room_choice(cfg: &mut Config, input: &RoomInput) -> (String, String) {
    // docs/68 D5a: a key on file is reused only if it was stored for the
    // selected server, and what is stored now is bound to it.
    let here = cfg.server_key();
    let attach = match &input.grant {
        Some(RoomGrant::Attach(k)) => k.clone(),
        _ => cfg
            .room_attach_key(&here, &input.code)
            .unwrap_or_default()
            .to_owned(),
    };
    let creator = match &input.grant {
        Some(RoomGrant::Creator(hex)) => hex.clone(),
        _ => String::new(),
    };
    cfg.room = input.code.clone();
    cfg.room_attach_secret = attach.clone();
    cfg.room_creator_token = creator.clone();
    cfg.room_server = here;
    (attach, creator)
}

/// "Create a new room" (docs/60 D8), for the config: the new room replaces
/// the stored one whether live or not, so the next go-live doesn't return
/// to the old room. A create is one-shot, so nothing takes its place.
/// Returns whether it is a pending create (not live).
pub(super) fn store_room_create(cfg: &mut Config, live: bool) -> bool {
    clear_pending_room(cfg);
    !live
}

/// A static room's attach key as the room-view grant; none when unset.
pub(super) fn attach_grant(key: &str) -> Option<RoomGrant> {
    (!key.is_empty()).then(|| RoomGrant::Attach(key.to_owned()))
}

/// The room card back to "no room session": the inputs stay, the live
/// picture goes.
pub(super) fn reset_room_ui(ui: &MainWindow) {
    ui.set_room_active(false);
    ui.set_room_code("".into());
    ui.set_room_link("".into());
    ui.set_room_status("".into());
    ui.set_room_creator(false);
    ui.set_room_streaming(0);
    ui.set_room_watching(0);
    ui.set_room_rows(ModelRc::default());
    ui.set_room_you(RoomRow::default());
    ui.set_room_you_note("".into());
    ui.set_room_watchers("".into());
    ui.set_room_watcher_initials(ModelRc::default());
    ui.set_room_needs_key(false);
}

/// What Rejoin needs of a room just left: its code and the grant it was
/// joined with — the creator token, else the attach key.
pub(super) fn left_room(code: &str, key_used: &str, grant: Option<&RoomGrant>) -> Option<LeftRoom> {
    if code.is_empty() {
        return None;
    }
    let creator = match grant {
        Some(RoomGrant::Creator(hex)) => hex.clone(),
        _ => String::new(),
    };
    let attach = match grant {
        Some(RoomGrant::Attach(k)) => k.clone(),
        _ => key_used.to_owned(),
    };
    Some(LeftRoom {
        code: code.to_owned(),
        attach,
        creator,
    })
}

/// Rejoin's room choice, as if the link were pasted again.
pub(super) fn rejoin_input(l: &LeftRoom) -> RoomInput {
    let grant = if !l.creator.is_empty() {
        Some(RoomGrant::Creator(l.creator.clone()))
    } else if !l.attach.is_empty() {
        Some(RoomGrant::Attach(l.attach.clone()))
    } else {
        None
    };
    RoomInput {
        code: l.code.clone(),
        grant,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use slint::platform::WindowEvent;

    use crate::shell::test_support::*;
    use std::time::Duration;

    /// Types into the focused field, one key at a time.
    fn type_text(ui: &MainWindow, text: &str) {
        for c in text.chars() {
            let t: SharedString = c.to_string().into();
            ui.window()
                .dispatch_event(WindowEvent::KeyPressed { text: t.clone() });
            ui.window()
                .dispatch_event(WindowEvent::KeyReleased { text: t });
        }
    }

    /// Ready with a pending room and no name: the name row's field is open
    /// (D2). Shown, so the field lays out and takes clicks.
    fn ready_in_a_room(cfg: Config) -> (MainWindow, Rc<RefCell<Shell>>) {
        let ui = window();
        ui.window().set_size(slint::LogicalSize::new(520.0, 900.0));
        let (shell, _) = shell_with(cfg);
        seed_settings(&ui, &shell.borrow().cfg);
        wire_callbacks(&ui, &shell);
        ui.set_room_pending("lan-party".into());
        ui.set_room_pending_detail("Joins when you go live".into());
        ui.show().unwrap();
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        (ui, shell)
    }

    // D5: every pause in typing renamed you to the whole room, "J", "Ju",
    // "Juh"…; now nothing is saved or sent until Enter.
    #[test]
    fn typing_a_name_sends_nothing_until_enter() {
        let (ui, shell) = ready_in_a_room(Config::default());
        click(&ui, NAME_FIELD);
        type_text(&ui, "Juho");
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(700));
        assert_eq!(shell.borrow().cfg.nickname, "", "saved while typing");
        assert_eq!(shell.borrow().nick_sent, "", "sent while typing");

        press(&ui, slint::platform::Key::Return);
        assert_eq!(shell.borrow().cfg.nickname, "Juho");
        assert_eq!(shell.borrow().nick_sent, "Juho");
        assert_eq!(ui.get_room_nickname(), "Juho");
    }

    // D5: Esc puts the saved name back and sends nothing; leaving the field
    // commits what it holds.
    #[test]
    fn esc_keeps_the_saved_name_and_focus_loss_commits() {
        let cfg = Config {
            nickname: "Juho".into(),
            ..Default::default()
        };
        let (ui, shell) = ready_in_a_room(cfg);
        shell.borrow_mut().nick_sent = "Juho".into();
        assert!(!shows(&ui, NAME_FIELD), "a set name shows closed");
        click(&ui, "Change your name");
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        type_text(&ui, "-x");
        press(&ui, slint::platform::Key::Escape);
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        assert!(!shows(&ui, NAME_FIELD), "Esc closes the field");
        assert_eq!(shell.borrow().cfg.nickname, "Juho");
        assert_eq!(shell.borrow().nick_sent, "Juho");

        click(&ui, "Change your name");
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        // The name opens selected: typing replaces it.
        type_text(&ui, "Mika");
        // Focus moves on, as a click elsewhere would move it.
        ui.window()
            .dispatch_event(WindowEvent::WindowActiveChanged(false));
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        assert_eq!(shell.borrow().cfg.nickname, "Mika");
        assert_eq!(shell.borrow().nick_sent, "Mika");
    }

    // D9: a committed name is the link's rule — whitespace collapsed and
    // trimmed, cut to 32 bytes — and a name ends the skip.
    #[test]
    fn a_committed_name_is_sanitized_and_ends_the_skip() {
        let ui = window();
        let (shell, _) = shell_with(Config {
            nickname_skipped: true,
            ..Default::default()
        });
        let mut sh = shell.borrow_mut();
        commit_nickname(&ui, &mut sh, "  Ju   ho ");
        assert_eq!(sh.cfg.nickname, "Ju ho");
        assert!(!sh.cfg.nickname_skipped);
        assert_eq!(ui.get_room_nickname(), "Ju ho");
        assert_eq!(ui.get_room_nickname_initial(), "J");
        assert!(!ui.get_nickname_skipped());
        commit_nickname(&ui, &mut sh, &"ä".repeat(20));
        assert_eq!(
            sh.cfg.nickname,
            "ä".repeat(16),
            "32 bytes, on a char boundary"
        );
        commit_nickname(&ui, &mut sh, "   ");
        assert_eq!(sh.cfg.nickname, "", "clearing it is becoming a guest");
        assert_eq!(ui.get_room_nickname_initial(), "");
    }

    /// The Add to a room sheet, open, with a code typed.
    fn add_sheet(cfg: Config) -> (MainWindow, Rc<RefCell<Shell>>) {
        let ui = window();
        ui.window().set_size(slint::LogicalSize::new(520.0, 900.0));
        let (shell, _) = shell_with(cfg);
        seed_settings(&ui, &shell.borrow().cfg);
        wire_callbacks(&ui, &shell);
        ui.set_show_room_sheet(true);
        ui.set_room_input("lan-party".into());
        ui.invoke_room_input_edited();
        ui.show().unwrap();
        i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
        (ui, shell)
    }

    // D1: a blank-name join asks first; the name is saved and the join
    // goes on.
    #[test]
    fn a_blank_name_join_asks_for_a_name_first() {
        let (ui, shell) = add_sheet(Config::default());
        click(&ui, "Join");
        settle_ui();
        assert_eq!(ui.get_name_step(), 1);
        assert_eq!(shell.borrow().cfg.room, "", "nothing joined yet");
        assert!(shows(&ui, "Join lan-party"));

        click(&ui, "Your name");
        type_text(&ui, "Juho");
        click(&ui, "Join lan-party");
        settle_ui();
        let sh = shell.borrow();
        assert_eq!(sh.cfg.nickname, "Juho");
        assert_eq!(sh.cfg.room, "lan-party");
        assert_eq!(ui.get_name_step(), 0);
        assert_eq!(ui.get_room_pending(), "lan-party");
    }

    // Review of #530: the shell closes the sheet itself (an ending, a
    // link's choose_room). An unanswered name step must not come back in
    // place of the room list when the sheet next opens.
    #[test]
    fn closing_the_sheet_from_anywhere_drops_the_name_step() {
        let (ui, _shell) = add_sheet(Config::default());
        click(&ui, "Join");
        settle_ui();
        assert_eq!(ui.get_name_step(), 1);
        ui.set_show_room_sheet(false);
        settle_ui();
        assert_eq!(ui.get_name_step(), 0);
    }

    // D1, D9, OD3: "Join as a guest" joins with no name, and the next
    // blank-name join doesn't ask.
    #[test]
    fn join_as_a_guest_joins_and_stops_asking() {
        let (ui, shell) = add_sheet(Config::default());
        click(&ui, "Create a new room");
        settle_ui();
        assert_eq!(ui.get_name_step(), 3);
        assert!(shows(&ui, "Create room"));
        click(&ui, "Join as a guest");
        settle_ui();
        {
            let sh = shell.borrow();
            assert!(sh.cfg.nickname_skipped);
            assert_eq!(sh.cfg.nickname, "");
            assert!(sh.pending_create, "the create went on");
        }
        assert_eq!(ui.get_name_step(), 0);

        ui.set_show_room_sheet(true);
        settle_ui();
        click(&ui, "Join");
        settle_ui();
        assert_eq!(ui.get_name_step(), 0, "asked once");
        assert_eq!(shell.borrow().cfg.room, "lan-party");
    }

    // D1, D8: a name already set — typed or from a link's nick= — goes
    // straight through.
    #[test]
    fn a_set_name_joins_without_asking() {
        let (ui, shell) = add_sheet(Config::default());
        warm(&ui, &shell, "gawk://broadcast?nick=Juho");
        ui.set_show_room_sheet(true);
        settle_ui();
        click(&ui, "Join");
        settle_ui();
        assert_eq!(ui.get_name_step(), 0);
        assert_eq!(shell.borrow().cfg.room, "lan-party");
    }

    // D7: the active room's sheet no longer carries the name; the card's
    // own line does.
    #[test]
    fn the_room_sheet_has_no_name_row() {
        let ui = window();
        ui.window().set_size(slint::LogicalSize::new(520.0, 900.0));
        ui.set_room_nickname("Juho".into());
        ui.set_room_active(true);
        ui.set_show_room_sheet(true);
        ui.show().unwrap();
        settle_ui();
        assert!(
            !shows(&ui, "Change your name"),
            "no name row on the room sheet"
        );
        assert!(!shows(&ui, NAME_FIELD));
    }

    // --- docs/60 DR3: the redesign's view logic ---------------------------

    // Review of #381: creating a room while live left the old room as the
    // pending one, so the next go-live (and a crash resume) went back to it.
    #[test]
    fn creating_a_room_replaces_the_stored_one_idle_or_live() {
        for live in [false, true] {
            let mut cfg = Config {
                room: "old-room".into(),
                room_attach_secret: "k".into(),
                room_creator_token: "ab".repeat(16),
                ..Default::default()
            };
            let pending = store_room_create(&mut cfg, live);
            assert_eq!(pending, !live, "a pending create only while idle");
            assert_eq!(
                (
                    cfg.room.as_str(),
                    cfg.room_attach_secret.as_str(),
                    cfg.room_creator_token.as_str()
                ),
                ("", "", ""),
                "live {live}: the old room must not be rejoined"
            );
        }
    }

    // Review finding on #381: a pasted link's `?rt=` grant is a credential.
    // `room` is stored in the clear, so it must hold only the code; the
    // attach key and the creator token go to their wrapped fields.
    #[test]
    fn a_pasted_links_grant_never_reaches_the_file_in_the_clear() {
        use gawk_engine::config::{load, save};
        struct Wrap;
        impl config::Credentials for Wrap {
            fn wrap(&self, v: &str) -> String {
                if v.is_empty() {
                    String::new()
                } else {
                    format!("wrapped:{}", v.chars().rev().collect::<String>())
                }
            }
            fn unwrap(&self, s: &str) -> String {
                s.strip_prefix("wrapped:")
                    .map_or_else(|| s.to_owned(), |v| v.chars().rev().collect())
            }
        }
        let dir = std::env::temp_dir().join(format!("gawk-shell-grant-{}", std::process::id()));
        let path = dir.join("broadcast.json");
        let token = "5a".repeat(16);
        for (raw, secret) in [
            (
                "https://gawk.ioio.fi/#/room/lan-party?rt=a%3Ak3ysecret".to_string(),
                "k3ysecret".to_string(),
            ),
            (
                format!("https://gawk.ioio.fi/#/room/K7XQ2M?rt=c:{token}"),
                token.clone(),
            ),
        ] {
            let mut cfg = Config::default();
            let input = parse_room_input(&raw).unwrap();
            let (attach, creator) = store_room_choice(&mut cfg, &input);
            assert_eq!(cfg.room, input.code, "room holds the code only");
            assert!(attach == secret || creator == secret);
            save(&path, &cfg, &Wrap).unwrap();
            let on_disk = std::fs::read_to_string(&path).unwrap();
            assert!(!on_disk.contains(&secret), "grant in the clear: {on_disk}");
            // The grant survives the round trip, for the next go-live.
            let (loaded, _) = load(&path, &Wrap);
            assert!(
                loaded.room_attach_secret == secret || loaded.room_creator_token == secret,
                "{loaded:?}"
            );
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_pending_room_reads_from_the_config_or_a_pending_create() {
        let mut cfg = Config::default();
        assert_eq!(
            pending_room_view(&cfg, false),
            (String::new(), String::new())
        );
        cfg.room = "https://gawk.ioio.fi/#/room/lan-party?rt=a%3Ak3y".into();
        assert_eq!(
            pending_room_view(&cfg, false),
            ("lan-party".into(), "Joins when you go live".into())
        );
        // A pending create wins over a stored room.
        assert_eq!(
            pending_room_view(&cfg, true),
            ("New room".into(), PENDING_CREATE_DETAIL.into())
        );
        cfg.room = "not a room".into();
        assert_eq!(pending_room_view(&cfg, false).0, "");
    }

    #[test]
    fn your_rooms_lists_saved_ones_first() {
        let mut cfg = Config::default();
        let day = 86_400;
        cfg.remember_room(S, "older", "", 10 * day);
        cfg.remember_room(S, "TuhisRoom", "", 11 * day);
        cfg.remember_room(S, "newest", "", 12 * day);
        cfg.set_room_saved("TuhisRoom", true);
        let rows = recent_rows(&cfg, 12 * day + 60);
        let codes: Vec<&str> = rows.iter().map(|r| r.code.as_str()).collect();
        assert_eq!(codes, ["TuhisRoom", "newest", "older"]);
        assert!(rows[0].saved);
        assert_eq!(rows[0].detail, "Saved · last joined yesterday");
        assert_eq!(rows[1].detail, "Last joined today");
        assert_eq!(rows[2].detail, "Last joined 2 days ago");
        assert_eq!(ago(100 * day, 10 * day), "over a month ago");
        assert_eq!(ago(100, 0), "recently");
    }

    #[test]
    fn the_room_field_echoes_what_it_read() {
        assert_eq!(room_input_echo("  "), (String::new(), false));
        assert_eq!(room_input_echo("lan-party"), (String::new(), true));
        assert_eq!(
            room_input_echo("https://gawk.ioio.fi/#/room/lan-party?rt=a%3Ak3y"),
            ("Room lan-party · key included".into(), true)
        );
        assert_eq!(
            room_input_echo(&format!(
                "https://gawk.ioio.fi/#/room/K7XQ2M?rt=c:{}",
                "ab".repeat(16)
            )),
            ("Room K7XQ2M · you made this room".into(), true)
        );
        assert_eq!(
            room_input_echo("https://gawk.ioio.fi/#/room/K7XQ2M"),
            ("Room K7XQ2M".into(), true)
        );
        assert!(!room_input_echo("not a room").1);
    }

    // docs/64 D6: Rejoin joins the room just left with the grant it was
    // joined with — the creator token first, else the attach key.
    #[test]
    fn rejoin_uses_the_grant_the_room_was_joined_with() {
        assert!(
            left_room("", "k", None).is_none(),
            "no code, nothing to rejoin"
        );
        let creator = left_room("P9HDZ3", "", Some(&RoomGrant::Creator("ab".repeat(16)))).unwrap();
        assert!(matches!(
            rejoin_input(&creator).grant,
            Some(RoomGrant::Creator(ref h)) if h == &"ab".repeat(16)
        ));
        let keyed = left_room("TuhisRoom", "hunter2", None).unwrap();
        let input = rejoin_input(&keyed);
        assert_eq!(input.code, "TuhisRoom");
        assert!(matches!(input.grant, Some(RoomGrant::Attach(ref k)) if k == "hunter2"));
        let open = left_room("P9HDZ3", "", None).unwrap();
        assert!(rejoin_input(&open).grant.is_none());
    }

    #[test]
    fn a_room_end_is_a_card_only_when_someone_else_ended_our_room() {
        assert_eq!(
            room_end_view(true, true, true, "P9HDZ3", "the room's creator ended it"),
            RoomEndView::Quiet
        );
        match room_end_view(false, true, true, "P9HDZ3", "the room's creator ended it") {
            RoomEndView::Card(title, body) => {
                assert_eq!(title, "Room P9HDZ3 is over");
                assert!(body.starts_with("The room's creator ended it. Your stream is still live"));
            }
            other => panic!("{other:?}"),
        }
        assert_eq!(
            room_end_view(false, false, true, "NOPE00", "no such room"),
            RoomEndView::Status("Couldn't join the room: no such room.".into())
        );
        assert_eq!(
            room_end_view(false, true, false, "P9HDZ3", "the room ended"),
            RoomEndView::Status("The room ended.".into())
        );
        let (title, body) = removed_card("TuhisRoom");
        assert_eq!(title, "Your stream was removed from TuhisRoom");
        assert!(body.contains("still live on its own code"));
    }
}
