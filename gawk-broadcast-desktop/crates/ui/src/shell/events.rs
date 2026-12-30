//! Draining the shell's message channel: background results and engine
//! events.

use super::*;

pub(super) fn pump_messages(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    loop {
        let msg = shell.borrow().msg_rx.try_recv();
        match msg {
            Ok(m) => handle_message(ui, shell, m),
            Err(_) => break,
        }
    }
    loop {
        let incoming = shell.borrow().inbox.as_ref().map(|rx| rx.try_recv());
        match incoming {
            Some(Ok(inc)) => handle_incoming(ui, shell, inc),
            _ => break,
        }
    }
    // D4: a link that arrived while starting applies once the start settles.
    let queued = {
        let mut sh = shell.borrow_mut();
        if sh.state == UiState::Starting {
            None
        } else {
            sh.pending_link.take()
        }
    };
    if let Some(link) = queued {
        apply_broadcast_link(ui, shell, link);
    }
}

pub(super) fn handle_message(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, msg: ShellMsg) {
    match msg {
        ShellMsg::Started {
            start,
            session,
            media,
        } => {
            let mut sh = shell.borrow_mut();
            // The engine-event forwarder runs while Pipeline::build is still
            // working, so an Ended (e.g. a 4004 supersede during the
            // trial-encode phase) can be handled BEFORE this message. That
            // ending already ran end_broadcast; a late Started must not
            // resurrect the dead session as "Live" — the run loop's single
            // Ended has been spent, so nothing would ever flip the UI back.
            // Nor may it pass for a newer start that is still going.
            if start != sh.start_gen || sh.state != UiState::Starting {
                log::warn!("pipeline came up after its session already ended; discarding it");
                media.shutdown();
                sh.rt.spawn(async move { session.stop().await });
                return;
            }
            sh.session = Some(session);
            adopt_media(ui, &mut sh, media);
            sh.state = UiState::Live;
            sh.live_since = Some(std::time::Instant::now());
            // docs/60 D12: set while live; a launch that still finds it set
            // means the app died live.
            sh.cfg.was_live = true;
            save_config(&mut sh);
            log::info!("live (broadcast id {:?})", sh.broadcast_id);
            // A quality change made while starting came after this media
            // took its settings (review of #1177).
            if sh
                .prepared_settings
                .is_some_and(|p| p != MediaSettings::of(&sh.cfg))
            {
                restart_when_settled(ui, &sh, shell);
            }
            let body = live_body(&sh.broadcast_id, ui.get_join_link().as_str());
            drop(sh);
            ui.set_live(true);
            ui.set_busy(true);
            notify("Broadcast started", &body, false);
        }
        ShellMsg::StartFailed { start, failure: f } => {
            let mut sh = shell.borrow_mut();
            // Its session's ending was already shown, and another start is
            // the current one.
            if start != sh.start_gen {
                log::warn!("an earlier start failed after a newer one began; ignoring it");
                return;
            }
            sh.state = UiState::Idle;
            sh.session = None;
            let app_url = sh.cfg.resolve_app_url();
            let mut text = message(&f, &app_url);
            // R74 (docs/76 item 43.5): a party's local relay that would not
            // take the broadcast is left for this app session; the next
            // start goes home.
            if let (Some(pop), StartFailure::Relay(_)) = (sh.local.live_on.clone(), &f) {
                sh.local.on_pop_refused();
                text = format!(
                    "{}'s local relay didn't take the broadcast. Go live again to use {}.\n\n{text}",
                    pop.name,
                    home_host(&sh.cfg)
                );
            }
            sh.local.on_end();
            render_local(ui, &sh);
            log::error!("start failed: {}", first_line(&text));
            sh.last_error = text.clone();
            // The error card points at the debug log: the curated sentence
            // says what happened, the log says why (docs/38 F-8).
            let card = debuglog::with_pointer(&text, sh.log_path.as_deref());
            drop(sh);
            ui.set_busy(false);
            ui.set_live(false);
            ui.set_error_text(card.into());
            ui.set_can_mint(can_mint(&f));
            notify("Broadcast failed to start", first_line(&text), true);
        }
        ShellMsg::Restarted { build, media } => {
            let mut sh = shell.borrow_mut();
            // An End (or a failure) while the media was building, or a
            // newer build asked for since: the session this pipeline was
            // built for has moved on.
            if build != sh.build_gen
                || sh.state != UiState::Live
                || sh.session.is_none()
                || !sh.restarting
            {
                log::warn!("restarted media came up after the broadcast moved on; discarding it");
                media.shutdown();
                return;
            }
            adopt_media(ui, &mut sh, media);
            sh.restarting = false;
            // Re-prime the relay's caches on whichever leg is up now; the
            // Resumed handler does the same for a leg that comes up later.
            if let Some(m) = sh.media() {
                m.force_idr();
            }
            log::info!("restarted on the same code");
            let again = std::mem::take(&mut sh.restart_again);
            drop(sh);
            if again {
                restart_media(ui, shell);
            }
        }
        ShellMsg::RestartFailed { build, failure: f } => {
            let mut sh = shell.borrow_mut();
            // A failure for a broadcast that moved on is not this one's.
            if build != sh.build_gen {
                log::warn!("a media build for an earlier broadcast failed; ignoring it");
                return;
            }
            sh.restarting = false;
            sh.restart_again = false;
            let app_url = sh.cfg.resolve_app_url();
            let text = message(&f, &app_url);
            log::error!("restart failed: {}", first_line(&text));
            // Nothing to send: the broadcast ends, and Ready says why.
            sh.pending_error = Some(text);
            if let Some(session) = sh.session.clone() {
                sh.rt.spawn(async move { session.stop().await });
            }
        }
        ShellMsg::Probed { url, result } => {
            let mut sh = shell.borrow_mut();
            sh.probe.in_flight = false;
            // A probe of a server that is no longer selected says nothing:
            // the selected one is probed next, at once.
            if url != sh.cfg.resolve_relay_url() {
                sh.probe.next_at = None;
                return;
            }
            sh.probe.next_at = Some(std::time::Instant::now() + PROBE_INTERVAL);
            if sh.probe.result.as_ref() != Some(&result) {
                log::info!("probe of the relay: {result:?}");
            }
            let offer = match &result {
                ProbeResult::Ok { offer: Some(o), .. } => Some(o.clone()),
                _ => None,
            };
            sh.probe.url = url;
            sh.probe.result = Some(result);
            render_probe(ui, &sh);
            // R74 (docs/76 item 43.3): the Ready page's probe of home is
            // where a broadcaster's offer arrives, in time to switch.
            if let Some(o) = offer {
                on_local_offer(ui, &mut sh, o);
            }
        }
        ShellMsg::Switched { found } => {
            let mut sh = shell.borrow_mut();
            on_switched(ui, &mut sh, found);
        }
        ShellMsg::SwitchRetry => {
            let mut sh = shell.borrow_mut();
            if let Some(o) = sh.local.retry_due() {
                spawn_switch_probe(&sh, o);
            }
        }
        ShellMsg::WallDone { show, result } => {
            let mut sh = shell.borrow_mut();
            sh.local.wall_busy = false;
            match result {
                // The PoP's next 0x18 carries the new state.
                Ok(()) => log::info!("party wall: {}", if show { "shown" } else { "hidden" }),
                Err(e) => {
                    log::warn!("party wall {}: {e}", if show { "show" } else { "hide" });
                    ui.set_status_line(format!("Couldn't reach the party wall: {e}").into());
                }
            }
            render_local(ui, &sh);
        }
        ShellMsg::Tested { url, result } => {
            let sh = shell.borrow();
            if url != edit_relay_url(&sh.cfg, &sh.edit_server) {
                return;
            }
            log::info!("test connection: {result:?}");
            let (state, text) = test_result_text(&result);
            ui.set_test_state(state);
            ui.set_test_result(text.into());
        }
        ShellMsg::Engine(ev) => handle_engine_event(ui, shell, ev),
        ShellMsg::UpdateChecked { outcome, manual } => {
            let mut sh = shell.borrow_mut();
            match &outcome {
                Outcome::Answered(Some(u)) => log::info!(
                    "update available: current {}, latest {}, {}",
                    version::RELEASE,
                    u.version,
                    u.release_url
                ),
                Outcome::Answered(None) => log::info!("update check: nothing newer"),
                Outcome::Unreachable(e) => log::info!("update check got no answer: {e}"),
            }
            let found = apply_update_outcome(&mut sh.cfg, &outcome, now_unix());
            if found.is_some() {
                save_config(&mut sh);
            }
            if sh.update.finish(found, manual) {
                ui.set_update_status(update_status_text(&outcome).into());
            }
            ui.set_update_checking(false);
            show_update(ui, sh.update.shown.as_ref());
            show_install(ui, &sh.update);
            maybe_stage(ui, &mut sh);
        }
        ShellMsg::UpdateStaged { version, result } => {
            let mut sh = shell.borrow_mut();
            sh.update.staging = false;
            match result {
                Ok(ready) => {
                    log::info!("update v{}: verified, ready to install", ready.version);
                    sh.update.ready = Some(ready);
                }
                Err(e) => {
                    log::warn!("update v{version}: not installable in place: {e}");
                    sh.update.given_up = Some(version);
                    sh.update.note = DOWNLOAD_FAILED_NOTE.into();
                }
            }
            show_install(ui, &sh.update);
        }
    }
}

pub(super) fn handle_engine_event(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, ev: EngineEvent) {
    match ev {
        EngineEvent::Announce { broadcast_id } => {
            log::info!("announce: broadcast id {broadcast_id}");
            let mut sh = shell.borrow_mut();
            sh.broadcast_id = broadcast_id.clone();
            sh.cfg.last_broadcast_id = broadcast_id.clone();
            // A broadcast's server never changes while it runs: the
            // selected one, or the party's local relay it switched to.
            sh.cfg.last_broadcast_server = if sh.target_key.is_empty() {
                sh.cfg.server_key()
            } else {
                sh.target_key.clone()
            };
            // A token that beat this announce persists with it, atomically
            // paired with the id it was minted for.
            if let Some(token) = sh.identity.on_announce() {
                sh.cfg.last_resume_token = token;
            }
            save_config(&mut sh);
            // The selected server, also while on a party's local relay:
            // the PoP's guests are offered it from there (docs/76).
            let link = gawk_engine::join_link(
                &sh.cfg.resolve_app_url(),
                &broadcast_id,
                &sh.cfg.resolve_relay_url(),
            );
            drop(sh);
            ui.set_code(broadcast_id.clone().into());
            ui.set_code_chars(code_chars(&broadcast_id));
            ui.set_join_link(link.into());
            ui.set_resume_code(broadcast_id.into());
        }
        EngineEvent::ResumeToken { token_hex } => {
            let mut sh = shell.borrow_mut();
            sh.resume_token_hex = token_hex.clone();
            if let Some(token) = sh.identity.on_token(token_hex) {
                sh.cfg.last_resume_token = token;
                save_config(&mut sh);
            }
        }
        EngineEvent::ViewerCount(n) => {
            let mut sh = shell.borrow_mut();
            sh.peak_viewers = sh.peak_viewers.max(n);
            ui.set_watching(n as i32);
            ui.set_watching_known(true);
            if n > 0 && !sh.first_viewer_seen && sh.state == UiState::Live {
                sh.first_viewer_seen = true;
                notify(
                    "First viewer joined",
                    "Someone is watching your stream.",
                    false,
                );
            }
        }
        EngineEvent::TelemetryHello {
            enabled,
            report_interval_ms,
            token,
            broadcast_key_hex,
        } => {
            let sh = shell.borrow();
            sh.reporter.begin(&Hello {
                enabled,
                report_interval_ms,
                token,
                broadcast_key_hex,
            });
            note_encoder_tuning(&sh);
        }
        EngineEvent::TelemetryEndpoint { url } => {
            // R37 §4.10: the fleet that gates collection and mints the token
            // owns the destination — the advertised URL wins over the
            // configured one. The user's "off" still wins over both, and the
            // hello/endpoint arrival order doesn't matter (the reporter
            // adopts a session before its URL resolves).
            let mut sh = shell.borrow_mut();
            let effective = sh.cfg.effective_telemetry_url(Some(&url));
            log::info!("relay advertised telemetry ingest {url}; reporting to {effective:?}");
            // docs/40 D16, docs/64 D3: on a non-default server, diagnostics
            // going to its operator's ingest is said on the strip.
            sh.foreign_telemetry =
                sh.cfg.selected_profile().is_some() && effective.as_deref() == Some(url.as_str());
            ui.set_server_note(
                if sh.foreign_telemetry {
                    FOREIGN_DIAGNOSTICS_NOTE
                } else {
                    ""
                }
                .into(),
            );
            sh.reporter.set_url(effective);
        }
        EngineEvent::RelayNotices { screening } => {
            let mut sh = shell.borrow_mut();
            if screening != sh.session_screens {
                log::info!("the relay says it screens streams: {screening}");
            }
            sh.session_screens = screening;
            render_screening(ui, &sh);
        }
        EngineEvent::Resuming { attempt } => {
            log::info!("resuming (attempt {attempt})");
            let sh = shell.borrow();
            sh.reporter.event("resuming", "");
            // A reclaim the app asked for (a resume from pause, a quick
            // restart) is not narrated (docs/64 OD4): only a second attempt
            // — something is actually wrong — shows the reconnect.
            let quiet = sh.reclaim_quiet && attempt == 1;
            drop(sh);
            if !quiet {
                ui.set_resuming(true);
                ui.set_status_line(
                    if attempt > 1 {
                        format!("Reconnecting to the relay… (attempt {attempt})")
                    } else {
                        "Reconnecting to the relay…".to_string()
                    }
                    .into(),
                );
            }
        }
        EngineEvent::Resumed => {
            log::info!("resumed");
            let mut sh = shell.borrow_mut();
            sh.reporter.event("resumed", "");
            sh.reclaim_quiet = false;
            sh.resuming_from_pause = false;
            if let Some(m) = sh.media() {
                // Re-prime the relay's invalidated keyframe cache NOW
                // instead of waiting out the GOP (docs/38 D5).
                m.force_idr();
            }
            drop(sh);
            ui.set_resuming(false);
            ui.set_status_line("".into());
        }
        EngineEvent::Ended { error } => end_broadcast(ui, shell, error),
        EngineEvent::ReclaimRefused { status } => {
            log::warn!("the relay refused the reclaim with status {status}");
            shell.borrow_mut().reclaim_refused = Some(status);
        }
        EngineEvent::Paused => {
            log::info!("the publish leg is closed; the session holds the code");
            // No publisher, no count: the pill would state a stale fact.
            ui.set_watching_known(false);
        }

        // --- R42 rooms ---
        EngineEvent::RoomState(s) => {
            let mut sh = shell.borrow_mut();
            let attached = s.has(&sh.broadcast_id);
            let app_url = sh.cfg.resolve_app_url();
            let relay = sh.cfg.resolve_relay_url();
            let link = gawk_engine::room_link(&app_url, &s.code, sh.room_grant.as_ref(), &relay);
            // Never the code: the HMAC'd key is the log handle.
            log::info!(
                "room state: key {} · {} broadcasts · {} participants · attached {attached}",
                s.key_hex,
                s.attachments.len(),
                s.participants
            );
            if !sh.room_joined {
                // The first snapshot: the join worked, so it goes in "Your
                // rooms" (docs/60 D8).
                sh.room_joined = true;
                let key = sh.room_key_used.clone();
                let here = sh.cfg.server_key();
                sh.cfg.remember_room(&here, &s.code, &key, now_unix());
                save_config(&mut sh);
                refresh_ready(ui, &sh.cfg, sh.pending_create);
            }
            let paused = sh.state == UiState::Paused;
            let roster = roster_view(&s, &sh.broadcast_id, &app_url, &relay, s.creator, paused);
            ui.set_room_active(true);
            ui.set_room_code(s.code.clone().into());
            ui.set_room_link(link.into());
            ui.set_room_status("".into());
            ui.set_room_creator(s.creator);
            ui.set_room_streaming(roster.streaming);
            ui.set_room_watching(roster.watching);
            let (you, note) = own_line(&s, &roster.rows, &sh.cfg.nickname);
            ui.set_room_you(you);
            ui.set_room_you_note(note.into());
            // Ours is the card's own line (docs/73 D3), not a roster row.
            let others: Vec<RoomRow> = roster.rows.into_iter().filter(|r| !r.you).collect();
            ui.set_room_rows(ModelRc::new(VecModel::from(others)));
            ui.set_room_watchers(roster.watchers.into());
            ui.set_room_watcher_initials(ModelRc::new(VecModel::from(roster.watcher_initials)));
            ui.set_room_needs_key(room_needs_key(&s, attached));
            sh.room = Some(s);
        }
        EngineEvent::RoomCreated {
            code,
            creator_token_hex,
        } => {
            let mut sh = shell.borrow_mut();
            sh.room_grant = Some(RoomGrant::Creator(creator_token_hex));
            let link = gawk_engine::room_link(
                &sh.cfg.resolve_app_url(),
                &code,
                sh.room_grant.as_ref(),
                &sh.cfg.resolve_relay_url(),
            );
            drop(sh);
            log::info!("room minted");
            ui.set_room_code(code.into());
            ui.set_room_link(link.into());
        }
        EngineEvent::RoomAttached => {
            log::info!("attached to the room");
            ui.set_room_needs_key(false);
        }
        EngineEvent::RoomDetached { reason, by_creator } => {
            let mut sh = shell.borrow_mut();
            let left = sh.room_leaving;
            sh.room_leaving = false;
            log::info!("detached from the room: {reason}");
            if left {
                sh.room = None;
                let code = sh.left_room.as_ref().map(|l| l.code.clone());
                drop(sh);
                reset_room_ui(ui);
                // docs/64 D6: the Room row offers the room back.
                ui.set_room_left(code.unwrap_or_default().into());
            } else if by_creator {
                // docs/60 D10: a card, and out of the room — a broadcaster is
                // not left in a room its stream is no longer part of.
                let code = sh.room.take().map(|s| s.code).unwrap_or_default();
                if let Some(session) = sh.session.clone() {
                    session.room_leave();
                }
                forget_pending_room(&mut sh, &code);
                refresh_ready(ui, &sh.cfg, sh.pending_create);
                drop(sh);
                reset_room_ui(ui);
                let (title, body) = removed_card(&code);
                ui.set_room_card_title(title.into());
                ui.set_room_card_body(body.into());
            } else {
                drop(sh);
                ui.set_room_status(format!("Your stream isn't in the room: {reason}.").into());
            }
        }
        EngineEvent::RoomEnded { reason } => {
            let mut sh = shell.borrow_mut();
            log::warn!("room session over: {reason}");
            let by_me = sh.room_ending_by_me;
            let joined = sh.room_joined;
            let live = sh.state == UiState::Live;
            let code = sh
                .room
                .take()
                .map(|s| s.code)
                .unwrap_or_else(|| ui.get_room_code().to_string());
            sh.room_leaving = false;
            sh.room_ending_by_me = false;
            sh.room_joined = false;
            if joined {
                // A room that ended can't be rejoined: don't dial it again
                // on the next go-live.
                forget_pending_room(&mut sh, &code);
                refresh_ready(ui, &sh.cfg, sh.pending_create);
            }
            drop(sh);
            reset_room_ui(ui);
            match room_end_view(by_me, joined, live, &code, &reason) {
                RoomEndView::Quiet => {}
                RoomEndView::Status(text) => ui.set_room_status(text.into()),
                RoomEndView::Card(title, body) => {
                    ui.set_room_card_title(title.into());
                    ui.set_room_card_body(body.into());
                }
            }
        }
        EngineEvent::RoomRejected { reason, message } => {
            log::warn!("room command rejected: {reason} ({message})");
            let mut sh = shell.borrow_mut();
            // An EndRoom the relay refused leaves the room up.
            sh.room_ending_by_me = false;
            drop(sh);
            ui.set_room_status(format!("The server refused: {reason}.").into());
        }
        EngineEvent::RoomReconnecting { attempt } => {
            ui.set_room_status(
                if attempt > 1 {
                    format!("Reconnecting to the room… (attempt {attempt})")
                } else {
                    "Reconnecting to the room…".to_string()
                }
                .into(),
            );
        }
        // R74 (docs/76 item 45): the PoP this broadcast is on says its
        // name, link and party-wall state; the wall line follows it.
        EngineEvent::LocalRelay(info) => {
            let mut sh = shell.borrow_mut();
            log::info!(
                "local relay info: linked {}, on wall {}, wall {:?}",
                info.linked,
                info.on_wall,
                info.wall_code
            );
            sh.local.info = Some(info);
            render_local(ui, &sh);
        }
        // R74 (docs/76 item 43.3): an offer on a live broadcast's session
        // is for the next broadcast; this one is never moved.
        EngineEvent::LocalRelayOffer(offer) => {
            let mut sh = shell.borrow_mut();
            on_local_offer(ui, &mut sh, offer);
        }
        // R94 (docs/98 D9): only a room session that asked for voice or
        // cameras is answered; the desktop shells ask for neither.
        EngineEvent::RoomCall(_) => {}
        // R97: the desktop app never answers a knock (docs/100 §7), and a
        // companion's end is followed by `Ended` with its reason, which the
        // window shows as any end's.
        EngineEvent::RoomAsk(_) | EngineEvent::RoomShareEnded { .. } => {}
    }
}
