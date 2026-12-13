//! `gawk://` links (docs/68) and R74's server links.

use super::*;

/// How soon after launch the first link through the inbox counts as the
/// launch's own (macOS, docs/68 D10): the Apple Event arrives within the
/// first turns of the event loop.
pub(super) const COLD_LINK_WINDOW: std::time::Duration = std::time::Duration::from_secs(3);

/// A second launch or a link reached this instance (R66, docs/68 D6).
pub(super) fn handle_incoming(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, inc: Incoming) {
    // macOS: a viewer link that arrives first, right after launch, is the
    // launch's own; it opens the browser and the app quits (D3).
    let cold = shell
        .borrow_mut()
        .cold_until
        .take()
        .is_some_and(|t| std::time::Instant::now() < t);
    let cold_url = cold
        .then(|| cold_viewer_url(&inc.request, &shell.borrow().cfg))
        .flatten();
    if let Some(url) = cold_url {
        log::info!("a viewer link at launch: opening the browser and quitting");
        open_in_browser(&url);
        let _ = slint::quit_event_loop();
        return;
    }
    match inc.request {
        Request::Raise => {
            log::info!("a second launch: raising the window");
            shell.borrow_mut().platform.raise_window(ui, inc.activation);
        }
        Request::Open(link) => open_link(ui, shell, link, Some(inc.activation)),
    }
}

/// A broadcast link's parts, as a state applies them (docs/68 D4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct BroadcastLink {
    room: Option<String>,
    nick: Option<String>,
    /// The server the link names: its `relay=` origin, `None` for the
    /// default fleet (D1).
    relay: Option<String>,
    /// R97 (docs/100 D18–D20, D25): the link's one-time share ticket — a
    /// call share. A credential: never logged (its Debug is redacted),
    /// never saved, presented only to the link's own server.
    share: Option<link::ShareTicket>,
    dropped: Vec<Dropped>,
}

/// What the link card asks (docs/68 D4, D5); its answer acts on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum LinkCard {
    /// Live or paused: join this room, and take this nickname, now.
    JoinLive {
        room: Option<String>,
        nick: Option<String>,
    },
    /// Idle: a server no profile has. "Add and switch". A `gawk://server`
    /// link (R74) carries its pins and a label to name it by.
    AddServer {
        origin: String,
        cert_hashes: Vec<String>,
        label: Option<String>,
    },
    /// Idle: a `gawk://server` link with new pins for a saved server.
    /// "Trust and switch".
    RepinServer {
        name: String,
        cert_hashes: Vec<String>,
    },
}

/// A link reached the window (D3): a later launch's, with its activation
/// token in `raise`, or this launch's own (`raise` is `None`: the window is
/// about to show anyway). A viewer link goes to the browser without raising
/// the window; a broadcast link raises it and fills in the form; a rejected
/// one says why.
/// The share ticket for a start publishing on `target_key`, taken (single
/// use, docs/100 D19).
/// A ticket for another server is dropped, never presented: only the
/// server the link names may see it (docs/68 D5a, docs/100 §5.11).
pub(super) fn take_share_ticket(sh: &mut Shell, target_key: &str) -> Option<link::ShareTicket> {
    let (key, ticket) = sh.share_ticket.take()?;
    if key != target_key {
        log::info!("a call share's ticket is for another server; starting without it");
        return None;
    }
    Some(ticket)
}

/// The server key a link names: its `relay=`, else the default fleet's.
pub(super) fn link_server_key(link: &BroadcastLink) -> String {
    link.relay
        .clone()
        .or_else(|| config::relay_origin(gawk_engine::defaults::RELAY_URL))
        .map(|origin| config::server_key(&origin))
        .unwrap_or_default()
}

pub(super) fn open_link(
    ui: &MainWindow,
    shell: &Rc<RefCell<Shell>>,
    raw: Result<String, ()>,
    raise: Option<Option<String>>,
) {
    let raise_window = |activation: Option<Option<String>>| {
        if let Some(token) = activation {
            shell.borrow_mut().platform.raise_window(ui, token);
        }
    };
    let parsed = raw
        .map_err(|()| "the launch named more than one link".to_string())
        .and_then(|s| link::parse(&s).map_err(|e| e.to_string()));
    let parsed = match parsed {
        Ok(p) => p,
        Err(why) => {
            log::info!("a link was rejected: {why}");
            raise_window(raise);
            ui.set_page(0);
            ui.set_link_notice(format!("This link couldn't be opened: {why}.").into());
            return;
        }
    };
    // D13: the kind only, never a broadcast ID.
    log::info!("a {} link arrived", parsed.link.kind());
    match parsed.link {
        Link::Broadcast {
            room,
            nick,
            relay,
            share,
        } => {
            raise_window(raise);
            ui.set_page(0);
            apply_broadcast_link(
                ui,
                shell,
                BroadcastLink {
                    room,
                    nick,
                    relay,
                    share,
                    dropped: parsed.dropped,
                },
            );
        }
        Link::Server {
            relay,
            cert_hashes,
            label,
        } => {
            raise_window(raise);
            ui.set_page(0);
            apply_server_link(
                ui,
                shell,
                ServerLink {
                    relay,
                    cert_hashes,
                    label,
                    dropped: parsed.dropped,
                },
            );
        }
        viewer @ (Link::Watch { .. } | Link::Room { .. }) => {
            let app_url = shell.borrow().cfg.resolve_app_url();
            open_in_browser(&viewer.to_https(&app_url));
        }
    }
}

/// A `gawk://server` link (R74, docs/76 §6.1 item 5), already parsed: its
/// hashes are present only for a private-literal relay.
pub(super) struct ServerLink {
    relay: String,
    cert_hashes: Vec<String>,
    label: Option<String>,
    dropped: Vec<Dropped>,
}

/// Saves and selects the link's server, only while idle and only after a
/// click for anything new: an unknown server, or new pins for a saved one.
/// A saved server with the same pins (or a link with none) is selected at
/// once, as a broadcast link's saved server is (D5).
pub(super) fn apply_server_link(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, link: ServerLink) {
    let idle = shell.borrow().state == UiState::Idle && !ui.get_crash_resume();
    if !idle {
        ui.set_link_notice(
            format!(
                "This link is for {}. End the broadcast to switch server.",
                host_of(&link.relay)
            )
            .into(),
        );
        return;
    }
    let mut filled = Vec::new();
    let found = shell.borrow().cfg.server_for_origin(Some(&link.relay));
    match found {
        Some(Ok(name)) => {
            let stored = shell
                .borrow()
                .cfg
                .cert_hashes_for_origin(&link.relay)
                .unwrap_or_default();
            if !link.cert_hashes.is_empty() && link.cert_hashes != stored {
                show_link_card(
                    ui,
                    &mut shell.borrow_mut(),
                    LinkCard::RepinServer {
                        name,
                        cert_hashes: link.cert_hashes,
                    },
                );
            } else {
                filled.push(format!("server {name}"));
                select_server(ui, &mut shell.borrow_mut(), &name);
            }
        }
        // The parser never lets the default fleet through; nothing to add.
        None => {}
        Some(Err(())) => show_link_card(
            ui,
            &mut shell.borrow_mut(),
            LinkCard::AddServer {
                origin: link.relay,
                cert_hashes: link.cert_hashes,
                label: link.label,
            },
        ),
    }
    ui.set_link_notice(link_notice(&filled, &link.dropped).into());
}

/// The page a cold start's viewer link opens (docs/68 D3): such a launch
/// opens the browser and exits without showing its window. `None` for
/// every other launch.
pub(super) fn cold_viewer_url(request: &Request, cfg: &Config) -> Option<String> {
    let Request::Open(Ok(raw)) = request else {
        return None;
    };
    match link::parse(raw).ok()?.link {
        Link::Broadcast { .. } | Link::Server { .. } => None,
        viewer => Some(viewer.to_https(&cfg.resolve_app_url())),
    }
}

/// D4: a broadcast link fills in the form while idle, waits while a start
/// settles (the latest wins), and asks first while live or paused.
pub(super) fn apply_broadcast_link(
    ui: &MainWindow,
    shell: &Rc<RefCell<Shell>>,
    link: BroadcastLink,
) {
    let state = shell.borrow().state;
    match state {
        UiState::Starting => {
            shell.borrow_mut().pending_link = Some(link);
        }
        // The crash's "resume?" offer is a paused broadcast without a
        // session: its server and room stay put too (review of #452).
        UiState::Idle if ui.get_crash_resume() => apply_link_live(ui, shell, link),
        UiState::Idle => apply_link_idle(ui, shell, link),
        UiState::Live | UiState::Paused => apply_link_live(ui, shell, link),
    }
}

pub(super) fn apply_link_idle(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, link: BroadcastLink) {
    {
        // R97 D25: the next broadcast is a call share's, or not; either way
        // its sound starts from the default.
        let mut sh = shell.borrow_mut();
        sh.call_share = link.share.is_some();
        // The ticket is for the next start only: the companion join
        // consumes it (docs/100 D19, single use).
        sh.share_ticket = link
            .share
            .clone()
            .map(|ticket| (link_server_key(&link), ticket));
        sh.call_sound.clear();
        sync_call_sound(ui, &mut sh);
    }
    let mut filled = Vec::new();
    // D5 first, so the room's stored key is looked up on the link's server.
    let found = shell.borrow().cfg.server_for_origin(link.relay.as_deref());
    match found {
        None => {
            if shell.borrow().cfg.selected_profile().is_some() {
                select_server(ui, &mut shell.borrow_mut(), DEFAULT_SERVER_NAME);
                filled.push("the default server".to_string());
            }
        }
        Some(Ok(name)) => {
            let selected = shell
                .borrow()
                .cfg
                .selected_profile()
                .map(|p| p.name.clone());
            if selected.as_deref() != Some(name.as_str()) {
                filled.push(format!("server {name}"));
                select_server(ui, &mut shell.borrow_mut(), &name);
            }
        }
        Some(Err(())) => {
            // Until the click, the room and nickname apply on the current
            // server (D5).
            let origin = link.relay.clone().unwrap_or_default();
            show_link_card(
                ui,
                &mut shell.borrow_mut(),
                LinkCard::AddServer {
                    origin,
                    cert_hashes: Vec::new(),
                    label: None,
                },
            );
        }
    }
    if let Some(code) = &link.room {
        choose_room(
            ui,
            shell,
            RoomInput {
                code: code.clone(),
                grant: None,
            },
        );
        filled.push(format!("room {code}"));
    }
    if let Some(nick) = &link.nick {
        set_link_nickname(ui, &mut shell.borrow_mut(), nick);
        filled.push(format!("nickname {nick}"));
    }
    ui.set_link_notice(link_notice(&filled, &link.dropped).into());
}

pub(super) fn apply_link_live(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, link: BroadcastLink) {
    let mut sh = shell.borrow_mut();
    let here = sh.cfg.server_key();
    let there = link
        .relay
        .clone()
        .or_else(|| config::relay_origin(gawk_engine::defaults::RELAY_URL))
        .unwrap_or_default();
    // Never touches the broadcast's server (D4). A room on another server
    // is not the room of that code here, so nothing joins either.
    if there != here {
        let what = match &link.room {
            Some(code) => format!("This link is for room {code} on {}.", host_of(&there)),
            None => format!("This link is for {}.", host_of(&there)),
        };
        ui.set_link_notice(format!("{what} End the broadcast to switch server.").into());
        return;
    }
    // The room this broadcast is already in needs no join.
    let current = sh.room.as_ref().map(|s| s.code.clone());
    let room = link.room.filter(|c| {
        !current
            .as_deref()
            .is_some_and(|cur| cur.eq_ignore_ascii_case(c))
    });
    let nick = link.nick.filter(|n| *n != sh.cfg.nickname);
    ui.set_link_notice(link_notice(&[], &link.dropped).into());
    if room.is_some() || nick.is_some() {
        show_link_card(ui, &mut sh, LinkCard::JoinLive { room, nick });
    }
}

/// Puts the card up, replacing any earlier one: the latest link wins.
pub(super) fn show_link_card(ui: &MainWindow, sh: &mut Shell, card: LinkCard) {
    let (title, body, accept, decline) = match &card {
        LinkCard::JoinLive {
            room: Some(code),
            nick,
        } => (
            format!("Join room {code} now?"),
            match nick {
                Some(n) => format!("Your broadcast joins the room now, as {n}."),
                None => "Your broadcast joins the room now.".to_string(),
            },
            "Join".to_string(),
            "Not now".to_string(),
        ),
        LinkCard::JoinLive { room: None, nick } => (
            format!("Use the nickname {} now?", nick.as_deref().unwrap_or("")),
            "The link renames your stream.".to_string(),
            "Use it".to_string(),
            "Not now".to_string(),
        ),
        LinkCard::AddServer {
            origin,
            cert_hashes,
            label,
        } if label.is_some() || !cert_hashes.is_empty() => (
            format!(
                "This link adds the server {}",
                label.clone().unwrap_or_else(|| host_of(origin))
            ),
            if cert_hashes.is_empty() {
                format!(
                    "Add {} and switch to it? It's saved with no publish secret; you're asked for one if it needs it.",
                    host_of(origin)
                )
            } else {
                format!(
                    "Add {} and switch to it? It's a local relay, trusted by its certificate's fingerprint rather than a certificate authority. It's saved with no publish secret; you're asked for one if it needs it.",
                    host_of(origin)
                )
            },
            "Add and switch".to_string(),
            keep_current(sh),
        ),
        LinkCard::AddServer { origin, .. } => (
            format!("This link uses the server {}", host_of(origin)),
            "Add it and switch to it? It's saved with no publish secret; you're asked for one if it needs it.".to_string(),
            "Add and switch".to_string(),
            keep_current(sh),
        ),
        LinkCard::RepinServer { name, .. } => (
            format!("This link has new certificate fingerprints for {name}"),
            "Trust them and switch to it? A local relay's fingerprints change every few days; only accept this from whoever runs it.".to_string(),
            "Trust and switch".to_string(),
            keep_current(sh),
        ),
    };
    ui.set_link_card_title(title.into());
    ui.set_link_card_body(body.into());
    ui.set_link_card_accept(accept.into());
    ui.set_link_card_decline(decline.into());
    sh.link_card = Some(card);
}

/// The card's second button: keep the server selected now.
pub(super) fn keep_current(sh: &Shell) -> String {
    format!(
        "Keep {}",
        sh.cfg
            .selected_profile()
            .map_or("the default server".to_string(), |p| p.name.clone())
    )
}

pub(super) fn clear_link_card(ui: &MainWindow, sh: &mut Shell) -> Option<LinkCard> {
    ui.set_link_card_title("".into());
    ui.set_link_card_body("".into());
    sh.link_card.take()
}

/// The card's first button.
pub(super) fn link_card_accepted(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let card = clear_link_card(ui, &mut shell.borrow_mut());
    match card {
        Some(LinkCard::JoinLive { room, nick }) => {
            if let Some(n) = &nick {
                let mut sh = shell.borrow_mut();
                set_link_nickname(ui, &mut sh, n);
                flush_nickname(&mut sh);
            }
            if let Some(code) = room {
                log::info!("joining the room a link named");
                choose_room(ui, shell, RoomInput { code, grant: None });
            }
        }
        Some(LinkCard::AddServer {
            origin,
            cert_hashes,
            label,
        }) => {
            let mut sh = shell.borrow_mut();
            // Only while idle: a broadcast's server never changes under it.
            if sh.state != UiState::Idle {
                return;
            }
            let name = label.unwrap_or_else(|| host_of(&origin));
            let name = sh.cfg.add_server_pinned(&name, &origin, &cert_hashes);
            log::info!(
                "added a server from a link ({} pinned hashes)",
                cert_hashes.len()
            );
            select_server(ui, &mut sh, &name);
        }
        Some(LinkCard::RepinServer { name, cert_hashes }) => {
            let mut sh = shell.borrow_mut();
            if sh.state != UiState::Idle {
                return;
            }
            if sh.cfg.set_server_cert_hashes(&name, &cert_hashes) {
                log::info!("re-pinned a saved server from a link");
                select_server(ui, &mut sh, &name);
            }
        }
        None => {}
    }
}

/// Selects the server `name` names, as the Settings list does.
pub(super) fn select_server(ui: &MainWindow, sh: &mut Shell, name: &str) {
    sh.cfg.selected_server = name.to_owned();
    // A call share's ticket stays only while its link's server is the
    // selected one (docs/68 D5a).
    let here = sh.cfg.server_key();
    if sh
        .share_ticket
        .as_ref()
        .is_some_and(|(key, _)| *key != here)
    {
        sh.share_ticket = None;
    }
    save_config(sh);
    refresh_captions(ui, &sh.cfg);
    refresh_ready(ui, &sh.cfg, sh.pending_create);
    restart_probe(ui, sh);
}

/// D4, §8: the nickname goes into the field as well as the config —
/// `read_settings` reads the field back at Start.
pub(super) fn set_link_nickname(ui: &MainWindow, sh: &mut Shell, nick: &str) {
    set_nickname(ui, sh, nick);
}

/// The quiet line after a link (D4): what it filled in, then what it left
/// out. Empty when it did neither.
pub(super) fn link_notice(filled: &[String], dropped: &[Dropped]) -> String {
    let mut out = String::new();
    if !filled.is_empty() {
        out = format!("From the link: {}.", filled.join(", "));
    }
    if !dropped.is_empty() {
        let names: Vec<String> = dropped
            .iter()
            .map(|d| match d.why {
                DropReason::Secret => format!("{} (links never carry secrets)", d.param),
                DropReason::Unknown => format!("{} (not known here)", d.param),
                DropReason::Invalid => format!("{} (not valid)", d.param),
            })
            .collect();
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&format!("Left out: {}.", names.join(", ")));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // D4, Idle: the room becomes the pending one, the nickname fills the
    // field and the config, nothing starts, and a notice says what changed.
    #[test]
    fn an_idle_broadcast_link_fills_in_the_form_and_raises_the_window() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        ui.set_page(2);
        warm(
            &ui,
            &shell,
            "gawk://broadcast?room=lan-party&nick=Juho&rt=a%3Ak",
        );
        let sh = shell.borrow();
        assert_eq!(sh.state, UiState::Idle);
        assert!(sh.session.is_none());
        assert_eq!(sh.cfg.room, "lan-party");
        assert_eq!(sh.cfg.room_attach_secret, "", "a link never carries a key");
        assert_eq!(sh.cfg.nickname, "Juho");
        assert_eq!(ui.get_room_nickname(), "Juho");
        assert_eq!(ui.get_room_pending(), "lan-party");
        assert_eq!(ui.get_page(), 0);
        assert_eq!(*calls.borrow(), ["raise(tok)"]);
        let notice = ui.get_link_notice().to_string();
        assert!(
            notice.contains("room lan-party") && notice.contains("nickname Juho"),
            "{notice}"
        );
        assert!(
            notice.contains("rt (links never carry secrets)"),
            "{notice}"
        );
        assert_eq!(ui.get_link_card_title(), "");
    }

    // §8: read_settings reads the nickname field at Start, so a link that
    // set only the config would lose it.
    #[test]
    fn the_links_nickname_survives_a_later_start() {
        let ui = window();
        let (shell, _) = shell_with(Config::default());
        warm(&ui, &shell, "gawk://broadcast?nick=Juho");
        start_broadcast(&ui, &shell, false);
        assert_eq!(shell.borrow().cfg.nickname, "Juho");
    }

    // D4, Starting: the link waits for the start to settle, and the latest
    // one wins.
    #[test]
    fn a_link_while_starting_waits_and_the_latest_wins() {
        let ui = window();
        let (shell, _) = shell_with(Config::default());
        shell.borrow_mut().state = UiState::Starting;
        warm(&ui, &shell, "gawk://broadcast?room=first");
        warm(&ui, &shell, "gawk://broadcast?room=second&nick=Two");
        pump_messages(&ui, &shell);
        assert_eq!(shell.borrow().cfg.room, "");
        shell.borrow_mut().state = UiState::Idle;
        pump_messages(&ui, &shell);
        let sh = shell.borrow();
        assert_eq!(
            (sh.cfg.room.as_str(), sh.cfg.nickname.as_str()),
            ("second", "Two")
        );
        assert!(sh.pending_link.is_none());
    }

    // D4, Live/Paused: nothing changes without a click; Join applies the
    // room and the nickname, Not now leaves everything alone.
    #[test]
    fn a_link_while_live_asks_before_joining() {
        let ui = window();
        for state in [UiState::Live, UiState::Paused] {
            let (shell, calls) = shell_with(Config::default());
            shell.borrow_mut().state = state;
            warm(&ui, &shell, "gawk://broadcast?room=lan-party&nick=Juho");
            assert_eq!(shell.borrow().cfg.room, "");
            assert_eq!(shell.borrow().cfg.nickname, "");
            assert_eq!(ui.get_link_card_title(), "Join room lan-party now?");
            assert!(ui.get_link_card_body().contains("as Juho"));
            assert_eq!(*calls.borrow(), ["raise(tok)"]);

            link_card_accepted(&ui, &shell);
            let sh = shell.borrow();
            assert_eq!(
                (sh.cfg.room.as_str(), sh.cfg.nickname.as_str()),
                ("lan-party", "Juho")
            );
            assert_eq!(ui.get_room_nickname(), "Juho");
            assert_eq!(ui.get_link_card_title(), "");
            assert!(sh.link_card.is_none());
        }

        let (shell, _) = shell_with(Config::default());
        shell.borrow_mut().state = UiState::Live;
        warm(&ui, &shell, "gawk://broadcast?room=lan-party");
        clear_link_card(&ui, &mut shell.borrow_mut());
        assert_eq!(ui.get_link_card_title(), "");
        assert_eq!(shell.borrow().cfg.room, "");
    }

    #[test]
    fn a_nickname_only_link_while_live_asks_too() {
        let ui = window();
        let (shell, _) = shell_with(Config::default());
        shell.borrow_mut().state = UiState::Live;
        warm(&ui, &shell, "gawk://broadcast?nick=Juho");
        assert_eq!(ui.get_link_card_title(), "Use the nickname Juho now?");
        assert_eq!(shell.borrow().cfg.nickname, "");
        link_card_accepted(&ui, &shell);
        assert_eq!(shell.borrow().cfg.nickname, "Juho");
    }

    // D4: a live broadcast's server never changes; a link for another server
    // says so and joins nothing.
    #[test]
    fn a_link_for_another_server_while_live_only_says_so() {
        let ui = window();
        let (shell, _) = shell_with(friend_cfg());
        shell.borrow_mut().state = UiState::Live;
        warm(
            &ui,
            &shell,
            "gawk://broadcast?room=lan-party&relay=https%3A%2F%2Frelay.friend.example",
        );
        assert_eq!(ui.get_link_card_title(), "");
        assert!(
            ui.get_link_notice()
                .contains("End the broadcast to switch server")
        );
        let sh = shell.borrow();
        assert!(sh.cfg.selected_profile().is_none());
        assert_eq!(sh.cfg.room, "");
    }

    // Review of #452: while the crash's "resume?" offer is up, the paused
    // broadcast's server must not change under it, or Resume would present
    // its reclaim token to another relay. A link follows the Paused rules.
    #[test]
    fn a_link_never_switches_server_under_a_crash_resume_offer() {
        let ui = window();
        let (shell, _) = shell_with(Config {
            was_live: true,
            last_broadcast_id: "K7XQ2M".into(),
            last_resume_token: "aa11".into(),
            last_broadcast_server: S.into(),
            ..friend_cfg()
        });
        ui.set_crash_resume(true);
        ui.set_paused(true);
        warm(
            &ui,
            &shell,
            "gawk://broadcast?room=lan-party&relay=https%3A%2F%2Frelay.friend.example",
        );
        warm(
            &ui,
            &shell,
            "gawk://broadcast?relay=https%3A%2F%2Fnew.example",
        );
        assert_eq!(ui.get_link_card_title(), "");
        assert!(ui.get_link_notice().contains("switch server"));
        let sh = shell.borrow();
        assert!(sh.cfg.selected_profile().is_none(), "still the default");
        assert_eq!(sh.cfg.servers.len(), 1, "nothing added");
        assert_eq!(sh.cfg.room, "");
        assert_eq!(sh.cfg.resume_identity().0, "K7XQ2M");
        drop(sh);

        // The same server's link asks before changing the room Resume rejoins.
        warm(&ui, &shell, "gawk://broadcast?room=lan-party");
        assert_eq!(ui.get_link_card_title(), "Join room lan-party now?");
        assert_eq!(shell.borrow().cfg.room, "");
    }

    // D5: no relay= means the default fleet; a saved server's origin selects
    // it; an unknown one asks, and the room and nickname apply meanwhile.
    #[test]
    fn a_links_server_selects_the_default_a_saved_one_or_asks() {
        let ui = window();
        let (shell, _) = shell_with(Config {
            selected_server: "Friend".into(),
            ..friend_cfg()
        });
        warm(&ui, &shell, "gawk://broadcast?room=abc");
        assert!(
            shell.borrow().cfg.selected_profile().is_none(),
            "default selected"
        );
        assert!(ui.get_link_notice().contains("the default server"));

        warm(
            &ui,
            &shell,
            "gawk://broadcast?relay=https%3A%2F%2FRelay.Friend.example%2F",
        );
        assert_eq!(shell.borrow().cfg.selected_server, "Friend");
        assert_eq!(ui.get_link_card_title(), "");

        warm(
            &ui,
            &shell,
            "gawk://broadcast?room=other&nick=N&relay=https%3A%2F%2Fnew.example%3A4433",
        );
        assert_eq!(
            ui.get_link_card_title(),
            "This link uses the server new.example:4433"
        );
        assert_eq!(ui.get_link_card_decline(), "Keep Friend");
        {
            let sh = shell.borrow();
            assert_eq!(
                sh.cfg.selected_server, "Friend",
                "nothing switches without a click"
            );
            assert_eq!(
                (sh.cfg.room.as_str(), sh.cfg.nickname.as_str()),
                ("other", "N")
            );
            assert_eq!(sh.cfg.servers.len(), 1);
        }
        clear_link_card(&ui, &mut shell.borrow_mut());
        assert_eq!(shell.borrow().cfg.servers.len(), 1);

        warm(
            &ui,
            &shell,
            "gawk://broadcast?relay=https%3A%2F%2Fnew.example%3A4433",
        );
        link_card_accepted(&ui, &shell);
        let sh = shell.borrow();
        let added = sh.cfg.selected_profile().expect("switched");
        assert_eq!(
            (
                added.name.as_str(),
                added.url.as_str(),
                added.publish_secret.as_str()
            ),
            ("new.example:4433", "https://new.example:4433", "")
        );
    }

    const H2: &str = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
    // A server link asks first, then saves the server under its label with
    // its pins and selects it; nothing else on the form changes.
    #[test]
    fn a_server_link_adds_a_pinned_server_after_a_click() {
        let ui = window();
        let (shell, calls) = shell_with(friend_cfg());
        warm(
            &ui,
            &shell,
            &format!("gawk://server?relay={LAN}&certHash={H1},{H2}&label=Assembly%202026"),
        );
        assert_eq!(*calls.borrow(), ["raise(tok)"]);
        assert_eq!(ui.get_page(), 0);
        assert_eq!(
            ui.get_link_card_title(),
            "This link adds the server Assembly 2026"
        );
        assert!(
            ui.get_link_card_body().contains("certificate"),
            "{}",
            ui.get_link_card_body()
        );
        assert_eq!(ui.get_link_card_accept(), "Add and switch");
        assert_eq!(
            shell.borrow().cfg.servers.len(),
            1,
            "nothing without a click"
        );

        link_card_accepted(&ui, &shell);
        let sh = shell.borrow();
        let added = sh.cfg.selected_profile().expect("switched");
        assert_eq!(added.name, "Assembly 2026");
        assert_eq!(added.url, "https://192.168.1.20:4433");
        assert_eq!(added.cert_hashes, vec![H1.to_string(), H2.to_string()]);
        assert_eq!(added.publish_secret, "");
        assert_eq!(sh.cfg.resolve_cert_hashes(), vec![[0xa1; 32], [0xb2; 32]]);
    }

    // No label: the host names it. A hash beside a public address was
    // dropped by the parser, and the notice says so.
    #[test]
    fn a_server_link_without_a_label_is_named_by_its_host() {
        let ui = window();
        let (shell, _) = shell_with(Config::default());
        warm(
            &ui,
            &shell,
            &format!("gawk://server?relay=https%3A%2F%2F203.0.113.7%3A4433&certHash={H1}"),
        );
        // With nothing but the address, the card is a broadcast link's.
        assert_eq!(
            ui.get_link_card_title(),
            "This link uses the server 203.0.113.7:4433"
        );
        assert!(ui.get_link_notice().contains("certHash (not valid)"));
        link_card_accepted(&ui, &shell);
        let sh = shell.borrow();
        let added = sh.cfg.selected_profile().expect("switched");
        assert_eq!(added.name, "203.0.113.7:4433");
        assert!(added.cert_hashes.is_empty());
    }

    // A saved server with the same pins is selected at once; new pins for
    // it ask first, and a link with none never unpins it.
    #[test]
    fn a_server_link_for_a_saved_server_selects_it_and_asks_before_repinning() {
        let ui = window();
        let mut cfg = friend_cfg();
        cfg.add_server_pinned("LAN", "https://192.168.1.20:4433", &[H1]);
        let (shell, _) = shell_with(cfg);

        warm(
            &ui,
            &shell,
            &format!("gawk://server?relay={LAN}&certHash={H1}"),
        );
        assert_eq!(ui.get_link_card_title(), "");
        assert_eq!(shell.borrow().cfg.selected_server, "LAN");
        assert!(ui.get_link_notice().contains("server LAN"));

        warm(&ui, &shell, &format!("gawk://server?relay={LAN}"));
        assert_eq!(ui.get_link_card_title(), "");
        assert_eq!(
            shell.borrow().cfg.servers[1].cert_hashes,
            vec![H1.to_string()]
        );

        select_server(&ui, &mut shell.borrow_mut(), "Friend");
        warm(
            &ui,
            &shell,
            &format!("gawk://server?relay={LAN}&certHash={H2},{H1}"),
        );
        assert_eq!(
            ui.get_link_card_title(),
            "This link has new certificate fingerprints for LAN"
        );
        assert_eq!(shell.borrow().cfg.selected_server, "Friend");
        assert_eq!(
            shell.borrow().cfg.servers[1].cert_hashes,
            vec![H1.to_string()]
        );
        link_card_accepted(&ui, &shell);
        let sh = shell.borrow();
        assert_eq!(sh.cfg.selected_server, "LAN");
        assert_eq!(
            sh.cfg.servers[1].cert_hashes,
            vec![H2.to_string(), H1.to_string()]
        );
        assert_eq!(sh.cfg.servers.len(), 2, "nothing added");
    }

    // A broadcast's server never changes under it (D4).
    #[test]
    fn a_server_link_while_live_only_says_so() {
        let ui = window();
        for state in [UiState::Live, UiState::Paused, UiState::Starting] {
            let (shell, _) = shell_with(Config::default());
            shell.borrow_mut().state = state;
            warm(
                &ui,
                &shell,
                &format!("gawk://server?relay={LAN}&certHash={H1}"),
            );
            assert_eq!(ui.get_link_card_title(), "");
            assert!(
                ui.get_link_notice()
                    .contains("End the broadcast to switch server"),
                "{}",
                ui.get_link_notice()
            );
            assert!(shell.borrow().cfg.servers.is_empty());
        }
    }

    // It is not a viewer link: a cold start with one shows the window.
    #[test]
    fn a_server_link_is_never_a_cold_viewer_start() {
        let request = Request::Open(Ok(format!("gawk://server?relay={LAN}")));
        assert_eq!(cold_viewer_url(&request, &Config::default()), None);
    }

    // D5a: the two-link sequence. A first link adds and switches to a
    // hostile server; a second names the user's static room there. The key
    // stored for the room on the default fleet is never presented.
    #[test]
    fn a_rooms_key_never_follows_a_link_to_another_server() {
        let ui = window();
        let mut cfg = Config::default();
        cfg.remember_room(S, "lan-party", "k3y", 1);
        let (shell, _) = shell_with(cfg);
        let evil = "relay=https%3A%2F%2Fevil.example";
        warm(&ui, &shell, &format!("gawk://broadcast?{evil}"));
        link_card_accepted(&ui, &shell);
        assert_eq!(shell.borrow().cfg.server_key(), "https://evil.example");
        warm(
            &ui,
            &shell,
            &format!("gawk://broadcast?room=lan-party&{evil}"),
        );
        let sh = shell.borrow();
        let room = parse_room_input(&sh.cfg.room);
        assert_eq!(
            start_room(&sh.cfg, room.as_ref()).1,
            "",
            "no key to evil.example"
        );
        assert_eq!(
            sh.cfg.room_attach_key(S, "lan-party"),
            Some("k3y"),
            "still S's"
        );
    }

    // D5a: a manual switch presents nothing either; the matching server does.
    #[test]
    fn a_rooms_key_goes_only_to_the_server_it_was_stored_for() {
        let mut cfg = friend_cfg();
        cfg.remember_room(S, "lan-party", "k3y", 1);
        store_room_choice(
            &mut cfg,
            &RoomInput {
                code: "lan-party".into(),
                grant: None,
            },
        );
        let room = parse_room_input(&cfg.room);
        assert_eq!(start_room(&cfg, room.as_ref()).1, "k3y");
        cfg.selected_server = "Friend".into();
        assert_eq!(
            start_room(&cfg, room.as_ref()),
            ("lan-party".into(), "".into(), "".into())
        );
        // Chosen again on Friend: the key on file is the default's, not Friend's.
        let (attach, _) = store_room_choice(
            &mut cfg,
            &RoomInput {
                code: "lan-party".into(),
                grant: None,
            },
        );
        assert_eq!(attach, "");
    }

    // D3: a viewer link goes to the browser and leaves the window where it
    // is; a cold one never shows the window at all.
    #[test]
    fn viewer_links_open_the_browser_without_raising_the_window() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        opened();
        warm(
            &ui,
            &shell,
            "gawk://watch/abc234?relay=https%3A%2F%2Fr.example",
        );
        warm(&ui, &shell, "gawk://room/lan-party?nick=Juho");
        assert_eq!(
            opened(),
            [
                "https://gawk.ioio.fi/#/view/ABC234?relay=https%3A%2F%2Fr.example",
                "https://gawk.ioio.fi/#/room/lan-party?nick=Juho",
            ]
        );
        assert!(calls.borrow().is_empty(), "no raise: {:?}", calls.borrow());
        assert_eq!(shell.borrow().cfg.room, "");

        let cfg = Config {
            app_url: "https://gawk.example.org/".into(),
            ..Default::default()
        };
        let open = |s: &str| Request::Open(Ok(s.into()));
        assert_eq!(
            cold_viewer_url(&open("gawk://watch/ABC234"), &cfg).as_deref(),
            Some("https://gawk.example.org/#/view/ABC234")
        );
        assert_eq!(
            cold_viewer_url(&open("gawk://room/lan-party"), &cfg).as_deref(),
            Some("https://gawk.example.org/#/room/lan-party")
        );
        assert_eq!(
            cold_viewer_url(&open("gawk://broadcast?room=abc"), &cfg),
            None
        );
        assert_eq!(cold_viewer_url(&open("gawk://watch/nope"), &cfg), None);
        assert_eq!(cold_viewer_url(&Request::Open(Err(())), &cfg), None);
        assert_eq!(cold_viewer_url(&Request::Raise, &cfg), None);
    }

    // D3, G7: a rejected link shows the window with the reason and changes
    // nothing.
    #[test]
    fn a_rejected_link_says_why_and_changes_nothing() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        warm(&ui, &shell, "gawk://settings?room=abc");
        assert_eq!(
            ui.get_link_notice(),
            "This link couldn't be opened: this app doesn't know what it asks for."
        );
        handle_incoming(
            &ui,
            &shell,
            Incoming {
                request: Request::Open(Err(())),
                activation: None,
            },
        );
        assert!(ui.get_link_notice().contains("more than one link"));
        assert_eq!(*calls.borrow(), ["raise(tok)", "raise()"]);
        assert_eq!(shell.borrow().cfg, Config::default());
    }

    // D3, D10: on macOS the launch's own link comes through the inbox. A
    // viewer link first thing after launch opens the browser and quits,
    // without a raise; after that, viewer links are warm.
    #[test]
    fn a_viewer_link_first_after_a_macos_launch_is_a_cold_start() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        opened();
        shell.borrow_mut().cold_until =
            Some(std::time::Instant::now() + std::time::Duration::from_secs(60));
        warm(&ui, &shell, "gawk://watch/ABC234");
        assert_eq!(opened(), ["https://gawk.ioio.fi/#/view/ABC234"]);
        assert!(shell.borrow().cold_until.is_none());
        assert!(calls.borrow().is_empty());

        // A broadcast link first is applied as usual, and ends the window.
        shell.borrow_mut().cold_until =
            Some(std::time::Instant::now() + std::time::Duration::from_secs(60));
        warm(&ui, &shell, "gawk://broadcast?room=abc");
        assert_eq!(shell.borrow().cfg.room, "abc");
        assert!(shell.borrow().cold_until.is_none());
    }

    // OD1: a second launch with no link raises the window, and only that.
    #[test]
    fn a_second_launch_raises_the_window() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        handle_incoming(
            &ui,
            &shell,
            Incoming {
                request: Request::Raise,
                activation: None,
            },
        );
        assert_eq!(*calls.borrow(), ["raise()"]);
        assert_eq!(ui.get_link_notice(), "");
    }

    // D6: the launch's own link fills in the form without a raise (the
    // window is about to show).
    #[test]
    fn the_launch_link_applies_without_a_raise() {
        let ui = window();
        let (shell, calls) = shell_with(Config::default());
        open_link(&ui, &shell, Ok("gawk://broadcast?room=abc".into()), None);
        assert_eq!(shell.borrow().cfg.room, "abc");
        assert!(calls.borrow().is_empty());
    }

    #[test]
    fn the_notice_names_what_was_filled_and_left_out() {
        assert_eq!(link_notice(&[], &[]), "");
        let d = |p: &str, why| Dropped {
            param: p.into(),
            why,
        };
        assert_eq!(
            link_notice(
                &["room abc".into()],
                &[d("rt", DropReason::Secret), d("fps", DropReason::Unknown)]
            ),
            "From the link: room abc. Left out: rt (links never carry secrets), fps (not known here)."
        );
        assert_eq!(
            link_notice(&[], &[d("relay", DropReason::Invalid)]),
            "Left out: relay (not valid)."
        );
    }
}
