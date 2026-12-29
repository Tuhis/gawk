//! The window's callbacks.

use super::*;

/// The settings whose change while live restarts the media.
fn media_settings(cfg: &Config) -> impl PartialEq + use<> {
    (cfg.resolve_rung(), cfg.encoder_cpb_ms, cfg.encoder_min_qp)
}

pub(super) fn wire_callbacks(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let ui_weak = ui.as_weak();

    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_start_broadcast(move || {
            if let Some(ui) = ui_weak.upgrade() {
                start_broadcast(&ui, &shell, false);
            }
        });
    }
    {
        // Resume: back from a pause on the running session (docs/64 D9), or
        // — with no session — the persisted code: after a crash (D11) or
        // the summary card's undo (D10).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_resume_broadcast(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let paused = shell.borrow().state == UiState::Paused;
                if paused {
                    resume_from_pause(&ui, &shell);
                } else {
                    start_broadcast(&ui, &shell, true);
                }
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_pause_broadcast(move || {
            if let Some(ui) = ui_weak.upgrade() {
                pause_broadcast(&ui, &shell);
            }
        });
    }
    {
        // End (docs/64 D10): live or paused, the session ends and Ready
        // shows the summary card. It closes the publish leg with 4014
        // (docs/79 D9), so viewers see the broadcast end instead of a frozen
        // frame; Pause, restarts, a quit and failures keep stop()'s grace.
        // The card's "Resume on CODE" still works: the relay recreates the
        // broadcast on a token-bearing reclaim of the code.
        let shell = shell.clone();
        ui.on_stop_broadcast(move || {
            let sh = shell.borrow();
            if let Some(session) = sh.session.clone() {
                sh.rt.spawn(async move { session.end().await });
            }
        });
    }
    // Copy link and Copy code confirm in place, in the button and on the
    // code itself (docs/66 D2, docs/64 D17).
    {
        let ui_weak = ui_weak.clone();
        ui.on_copy_link(move || {
            if let Some(ui) = ui_weak.upgrade() {
                copy_text(ui.get_join_link().as_str());
            }
        });
    }
    {
        let ui_weak = ui_weak.clone();
        ui.on_copy_code(move || {
            if let Some(ui) = ui_weak.upgrade() {
                copy_text(ui.get_code().as_str());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_copy_diagnostics(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let sh = shell.borrow();
                let st = merged_stats(&sh);
                let dump = diagnostics::render(
                    &st,
                    sh.network,
                    &sh.broadcast_id,
                    state_label(sh.state),
                    &sh.last_error,
                    sh.capture_mode,
                    debuglog::now_rfc3339(),
                );
                copy_text(&dump);
                ui.set_copied_note("Diagnostics copied".into());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_settings_edited(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let media_before = media_settings(&sh.cfg);
                let delivery_before = sh.cfg.resolve_uplink_delivery();
                let relay_before = sh.cfg.resolve_relay_url();
                let edit = sh.edit_server.clone();
                let tested_before = edit_relay_url(&sh.cfg, &edit);
                sh.edit_server = read_settings(&ui, &mut sh.cfg, &edit);
                save_config(&mut sh);
                clear_test_if_moved(
                    &ui,
                    &tested_before,
                    &edit_relay_url(&sh.cfg, &sh.edit_server),
                );
                // The lists follow name/URL edits live; the Edit page's
                // fields are not reseeded (that would move the caret of the
                // field being typed in).
                ui.set_server_labels(ModelRc::new(VecModel::from(server_labels(&sh.cfg))));
                let note = probe_note(&sh.probe);
                ui.set_server_urls(ModelRc::new(VecModel::from(server_urls(&sh.cfg, &note))));
                refresh_captions(&ui, &sh.cfg);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                if sh.cfg.resolve_relay_url() != relay_before {
                    // The selected server's own address changed: look again.
                    restart_probe(&ui, &mut sh);
                }
                // docs/75 D4: Delivery applies at the next keyframe, live or
                // not — no restart, no new dial.
                let delivery = sh.cfg.resolve_uplink_delivery();
                if delivery != delivery_before
                    && let Some(session) = &sh.session
                {
                    log::info!("delivery changed to {}", delivery.as_str());
                    session.set_uplink_delivery(delivery);
                    // On the session's timeline, so a change in what the
                    // broadcast costs lines up with its cause (docs/77 D8).
                    sh.reporter.event("delivery-changed", delivery.as_str());
                }
                // docs/64 D13: a quality change while live applies itself,
                // once typing and dragging settle.
                if sh.state == UiState::Live && media_settings(&sh.cfg) != media_before {
                    let restart_shell = shell.clone();
                    let restart_ui = ui.as_weak();
                    sh.quality_timer.start(
                        slint::TimerMode::SingleShot,
                        QUALITY_SETTLE,
                        move || {
                            if let Some(ui) = restart_ui.upgrade() {
                                log::info!(
                                    "quality changed while live: restarting on the same code"
                                );
                                restart_media(&ui, &restart_shell);
                            }
                        },
                    );
                }
            }
        });
    }
    {
        // A committed name persists and, while a session exists, renames on
        // the relay too (the tile label follows — one name feeds both, as
        // on the web broadcaster page). Typing alone changes nothing.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_nickname_commit(move |raw| {
            if let Some(ui) = ui_weak.upgrade() {
                commit_nickname(&ui, &mut shell.borrow_mut(), raw.as_str());
            }
        });
    }
    {
        // "Join as a guest" (docs/73 D1): the next blank-name join doesn't
        // ask. The join itself follows from the sheet.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_nickname_skip(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                sh.cfg.nickname_skipped = true;
                show_nickname(&ui, &sh.cfg);
                save_config(&mut sh);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_server_selected(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                // Field edits were already persisted per keystroke, so the
                // old selection's values are safe; just repoint and reseed.
                sh.cfg.selected_server = combo_index_to_name(&sh.cfg, ui.get_set_server());
                save_config(&mut sh);
                refresh_captions(&ui, &sh.cfg);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                restart_probe(&ui, &mut sh);
            }
        });
    }
    {
        // Edit (docs/64 D15): open a server's page without selecting it.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_edit_server(move |index| {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                sh.edit_server = combo_index_to_name(&sh.cfg, index);
                seed_edit_fields(&ui, &sh.cfg, &sh.edit_server);
            }
        });
    }
    {
        // A new server is one to use: it is selected, and its page opens.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_add_server(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let name = sh.cfg.add_custom_server();
                sh.cfg.selected_server = name.clone();
                sh.edit_server = name;
                save_config(&mut sh);
                seed_edit_fields(&ui, &sh.cfg, &sh.edit_server);
                refresh_captions(&ui, &sh.cfg);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                restart_probe(&ui, &mut sh);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_remove_server(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let edited = sh.edit_server.clone();
                if !custom_profiles(&sh.cfg).iter().any(|p| p.name == edited) {
                    return; // the pinned default is not removable
                }
                sh.cfg.servers.retain(|p| p.name != edited);
                if sh.cfg.selected_server == edited {
                    sh.cfg.selected_server = DEFAULT_SERVER_NAME.to_string();
                }
                sh.edit_server = DEFAULT_SERVER_NAME.to_string();
                save_config(&mut sh);
                seed_edit_fields(&ui, &sh.cfg, &sh.edit_server);
                refresh_captions(&ui, &sh.cfg);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                restart_probe(&ui, &mut sh);
            }
        });
    }
    {
        // Test connection (docs/64 D15): the header's probe, on demand, for
        // the server the Edit page shows.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_test_server(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let sh = shell.borrow();
                let url = edit_relay_url(&sh.cfg, &sh.edit_server);
                let pins = edit_cert_hashes(&sh.cfg, &sh.edit_server);
                if url.is_empty() {
                    ui.set_test_state(3);
                    ui.set_test_result("Add the relay address first.".into());
                    return;
                }
                ui.set_test_state(1);
                ui.set_test_result("".into());
                let origin = sh.cfg.resolve_origin();
                let tx = sh.msg_tx.clone();
                sh.rt.spawn(async move {
                    let result =
                        gawk_engine::probe::probe_pinned(&url, &origin, false, &pins).await;
                    let _ = tx.send(ShellMsg::Tested { url, result });
                });
            }
        });
    }
    {
        // The unreachable banner's Try again.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_probe_now(move || {
            if let Some(ui) = ui_weak.upgrade() {
                restart_probe(&ui, &mut shell.borrow_mut());
            }
        });
    }
    {
        // R74: the chip's "Use gawk.ioio.fi instead" (docs/76 item 43.6).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_local_relay_opt_out(move || {
            if let Some(ui) = ui_weak.upgrade() {
                local_relay_opt_out(&ui, &shell);
            }
        });
    }
    {
        // R74: "On the party wall · Hide" and its Show (docs/76 item 34).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_wall_toggle(move || {
            if let Some(ui) = ui_weak.upgrade() {
                wall_toggle(&ui, &shell);
            }
        });
    }
    {
        let shell = shell.clone();
        ui.on_switch_to_system_audio(move || {
            if let Some(m) = shell.borrow().media() {
                m.switch_audio_to_system();
            }
        });
    }
    {
        // R97 (docs/100 D25): a row of the call share's "Whose audio?".
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_sound_row_chosen(move |i| {
            if let Some(ui) = ui_weak.upgrade() {
                sound_row_chosen(&ui, &mut shell.borrow_mut(), i);
            }
        });
    }
    {
        // The room sheet's field: echo what it reads as (docs/60 D8).
        let ui_weak = ui_weak.clone();
        ui.on_room_input_edited(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let raw = ui.get_room_input();
                let (echo, ok) = room_input_echo(raw.as_str());
                ui.set_room_input_echo(echo.into());
                ui.set_room_input_ok(ok);
                let code = parse_room_input(raw.as_str()).map(|i| i.code);
                ui.set_room_input_code(code.unwrap_or_default().into());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_join(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let raw = ui.get_room_input().to_string();
                match parse_room_input(&raw) {
                    Some(input) => choose_room(&ui, &shell, input),
                    None => {
                        ui.set_room_input_echo("That isn't a room code or a room link.".into());
                        ui.set_room_input_ok(false);
                    }
                }
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_join_recent(move |code| {
            if let Some(ui) = ui_weak.upgrade() {
                let input = RoomInput {
                    code: code.to_string(),
                    grant: None,
                };
                choose_room(&ui, &shell, input);
            }
        });
    }
    {
        // Idle, "Create a new room" is a pending create that mints once the
        // broadcast has its identity; live, it mints now (docs/60 D8).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_create(move || {
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_show_room_sheet(false);
                ui.set_room_left("".into());
                let mut sh = shell.borrow_mut();
                sh.left_room = None;
                let live = sh.session.is_some();
                sh.pending_create = store_room_create(&mut sh.cfg, live);
                save_config(&mut sh);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                let Some(session) = sh.session.clone() else {
                    return;
                };
                sh.room_grant = None;
                begin_room_session(&mut sh, "");
                drop(sh);
                log::info!("room mint requested");
                session.room_create();
                ui.set_room_active(true);
                ui.set_room_code("".into());
                ui.set_room_link("".into());
                ui.set_room_status("Creating a room…".into());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_toggle_saved(move |code| {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let saved = sh
                    .cfg
                    .recent_rooms
                    .iter()
                    .any(|r| r.saved && r.code.eq_ignore_ascii_case(code.as_str()));
                sh.cfg.set_room_saved(code.as_str(), !saved);
                save_config(&mut sh);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_pending_dismiss(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                sh.pending_create = false;
                sh.cfg.room.clear();
                sh.cfg.room_attach_secret.clear();
                sh.cfg.room_creator_token.clear();
                sh.cfg.room_server.clear();
                save_config(&mut sh);
                refresh_ready(&ui, &sh.cfg, false);
            }
        });
    }
    {
        // Leave room: detach and leave, and the next broadcast joins no room.
        // What was left is kept for Rejoin (docs/64 D6).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_detach(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let code = match &sh.room {
                    Some(s) => s.code.clone(),
                    None => ui.get_room_code().to_string(),
                };
                sh.left_room = left_room(&code, &sh.room_key_used, sh.room_grant.as_ref());
                sh.room_leaving = true;
                sh.cfg.room.clear();
                sh.cfg.room_attach_secret.clear();
                sh.cfg.room_creator_token.clear();
                sh.cfg.room_server.clear();
                save_config(&mut sh);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
                if let Some(session) = sh.session.clone() {
                    session.room_detach();
                }
                ui.set_room_status("Leaving the room…".into());
            }
        });
    }
    {
        // Rejoin: the room just left, with the grant it was joined with.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_rejoin(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let left = shell.borrow_mut().left_room.take();
                ui.set_room_left("".into());
                if let Some(left) = left {
                    log::info!("rejoining the room just left");
                    choose_room(&ui, &shell, rejoin_input(&left));
                }
            }
        });
    }
    {
        let shell = shell.clone();
        ui.on_room_remove(move |broadcast_id| {
            if let Some(session) = shell.borrow().session.clone() {
                log::info!("removing another stream from the room");
                session.room_remove(broadcast_id.as_str());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_end(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let mut sh = shell.borrow_mut();
                let Some(session) = sh.session.clone() else {
                    return;
                };
                sh.room_ending_by_me = true;
                drop(sh);
                log::info!("ending the room");
                session.room_end();
                ui.set_room_status("Ending the room…".into());
            }
        });
    }
    {
        // A gated static room admitted us as a watcher: rejoin with the key
        // the user typed, and keep it with the room (docs/60 D8).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_room_key_submit(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let key = ui.get_room_key_input().trim().to_string();
                if key.is_empty() {
                    return;
                }
                let mut sh = shell.borrow_mut();
                let Some(session) = sh.session.clone() else {
                    return;
                };
                let code = match &sh.room {
                    Some(s) => s.code.clone(),
                    None => ui.get_room_code().to_string(),
                };
                if code.is_empty() {
                    return;
                }
                // The key typed is stored for the server it was used on
                // (docs/68 D5a).
                let here = sh.cfg.server_key();
                sh.cfg.room_attach_secret = key.clone();
                sh.cfg.room_server = here.clone();
                sh.cfg.remember_room(&here, &code, &key, now_unix());
                save_config(&mut sh);
                sh.room_grant = attach_grant(&key);
                begin_room_session(&mut sh, &key);
                drop(sh);
                log::info!("rejoining the room with an attach key");
                session.room_join(&code, &key, "");
                ui.set_room_key_input("".into());
                ui.set_room_needs_key(false);
                ui.set_room_status("Joining with the key…".into());
            }
        });
    }
    {
        let ui_weak = ui_weak.clone();
        ui.on_link_notice_dismiss(move || {
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_link_notice("".into());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_link_card_accepted(move || {
            if let Some(ui) = ui_weak.upgrade() {
                link_card_accepted(&ui, &shell);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_link_card_declined(move || {
            if let Some(ui) = ui_weak.upgrade() {
                clear_link_card(&ui, &mut shell.borrow_mut());
            }
        });
    }
    {
        let ui_weak = ui_weak.clone();
        ui.on_room_card_dismiss(move || {
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_room_card_title("".into());
                ui.set_room_card_body("".into());
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_copy_room_link(move || {
            if let Some(ui) = ui_weak.upgrade() {
                // The link friends get carries no grant: the creator token
                // and an attach key are this broadcaster's own.
                let sh = shell.borrow();
                let code = match &sh.room {
                    Some(s) => s.code.clone(),
                    None => ui.get_room_code().to_string(),
                };
                if code.is_empty() {
                    return;
                }
                // The button confirms in place (docs/66 D2).
                copy_text(&gawk_engine::room_link(
                    &sh.cfg.resolve_app_url(),
                    &code,
                    None,
                    &sh.cfg.resolve_relay_url(),
                ));
            }
        });
    }
    {
        let ui_weak = ui_weak.clone();
        ui.on_summary_dismiss(move || {
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_summary_visible(false);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        // End on the crash's Paused page (docs/64 D11): there is no session
        // to stop — back to plain Ready, and no question at the next launch.
        ui.on_resume_dismiss(move || {
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_crash_resume(false);
                ui.set_paused(false);
                ui.set_code("".into());
                ui.set_join_link("".into());
                let mut sh = shell.borrow_mut();
                sh.cfg.was_live = false;
                save_config(&mut sh);
                refresh_ready(&ui, &sh.cfg, sh.pending_create);
            }
        });
    }
    {
        // The Windows picker's tab, opened on next time — across launches.
        let shell = shell.clone();
        ui.on_picker_view_changed(move |tab| {
            let mut sh = shell.borrow_mut();
            sh.cfg.picker_view = picker_view_key(tab).into();
            save_config(&mut sh);
        });
    }
    {
        // The Windows picker's row click (or Share this / Switch):
        // remembered, and while live, switched to at once (docs/64 D12).
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_source_picked(move || {
            if let Some(ui) = ui_weak.upgrade() {
                let live = {
                    let mut sh = shell.borrow_mut();
                    if let Some(key) = current_source_key(&ui) {
                        sh.cfg.last_source = key;
                        save_config(&mut sh);
                    }
                    sh.state == UiState::Live
                };
                if live {
                    log::info!("source changed while live: restarting on the same code");
                    restart_media(&ui, &shell);
                }
            }
        });
    }
    {
        ui.on_open_link(move |link| open_in_browser(link.as_str()));
    }
    {
        // Parsed on the first open, not at launch: few users look, and the
        // file is a few hundred kilobytes.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_open_licences(move || {
            let Some(ui) = ui_weak.upgrade() else { return };
            if ui.get_licences().row_count() == 0 {
                let notices = gawk_engine::notices::parse(shell.borrow().platform.notices());
                ui.set_licences(ModelRc::new(VecModel::from(crate::licences::rows(
                    &notices,
                ))));
            }
            ui.set_page(5);
        });
    }
    {
        // Dismissing hides the notice until the app restarts; nothing is
        // stored, so the next launch shows it again.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_dismiss_update(move || {
            shell.borrow_mut().update.dismiss();
            if let Some(ui) = ui_weak.upgrade() {
                show_update(&ui, None);
                show_install(&ui, &shell.borrow().update);
            }
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_install_update(move || {
            if let Some(ui) = ui_weak.upgrade() {
                install_now(&ui, &shell);
            }
        });
    }
    {
        // The Settings button: an explicit ask, so it runs whatever the
        // opt-out and the 15-minute gate say.
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.on_check_for_updates(move || {
            let mut sh = shell.borrow_mut();
            // A check already in flight (the launch one) answers this click.
            if sh.update.request_manual() && !spawn_update_check(&sh, true) {
                sh.update.checking = false;
            }
            if let Some(ui) = ui_weak.upgrade() {
                ui.set_update_checking(sh.update.checking);
                ui.set_update_status(if sh.update.checking {
                    "Checking…".into()
                } else {
                    "Couldn't start the check.".into()
                });
                show_install(&ui, &sh.update);
            }
        });
    }
    ui.on_network_notice_help(|| open_in_browser(NETWORK_HELP_URL));
    {
        let shell = shell.clone();
        ui.on_quit_confirmed(move || {
            // Stop cleanly (bounded), then leave: the relay's grace period,
            // not this app, decides how long viewers wait.
            shutdown_now(&shell);
            let _ = slint::quit_event_loop();
        });
    }
    {
        let shell = shell.clone();
        let ui_weak = ui_weak.clone();
        ui.window().on_close_requested(move || {
            let busy = shell.borrow().state != UiState::Idle;
            if busy {
                // Fullscreen-game alt-tab misclicks make accidental closes
                // likely on the target machine; ask (docs/38 D12).
                if let Some(ui) = ui_weak.upgrade() {
                    ui.set_confirm_close(true);
                }
                slint::CloseRequestResponse::KeepWindowShown
            } else {
                let _ = slint::quit_event_loop();
                slint::CloseRequestResponse::HideWindow
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;
    use slint::platform::{PointerEventButton, WindowEvent};
    use std::cell::Cell;
    use std::time::Duration;

    // R72 (docs/74 D3): Settings' View opens page 5 with the platform's
    // own notices, parsed on that first open; Back returns to Settings.
    #[test]
    fn open_licences_lists_the_platforms_notices() {
        let ui = window();
        let (shell, _, _) = counting_shell();
        wire_callbacks(&ui, &shell);
        ui.set_page(2);
        assert_eq!(ui.get_licences().row_count(), 0, "nothing parsed at launch");
        ui.invoke_open_licences();
        assert_eq!(ui.get_page(), 5);
        let rows = ui.get_licences();
        assert!(
            rows.iter()
                .any(|r| r.kind == 2 && r.title == "libopus 1.6.1")
        );
        assert!(rows.iter().filter(|r| r.kind == 3).count() > 10);
    }

    /// Live, with a code and a link, shown so the copy targets lay out and
    /// take pointer events. The counters count copy-code and copy-link calls.
    fn live_with_code() -> (MainWindow, Rc<Cell<u32>>, Rc<Cell<u32>>) {
        let ui = window();
        ui.window().set_size(slint::LogicalSize::new(480.0, 900.0));
        ui.set_live(true);
        ui.set_busy(true);
        ui.set_code("ABC123".into());
        ui.set_code_chars(code_chars("ABC123"));
        ui.set_join_link("https://gawk.ioio.fi/ABC123".into());
        let codes = Rc::new(Cell::new(0));
        let links = Rc::new(Cell::new(0));
        let c = codes.clone();
        ui.on_copy_code(move || c.set(c.get() + 1));
        let l = links.clone();
        ui.on_copy_link(move || l.set(l.get() + 1));
        ui.show().unwrap();
        (ui, codes, links)
    }

    const CODE: &str = "Copy code ABC123";
    const LINK: &str = "Copy link https://gawk.ioio.fi/ABC123";

    fn hover(ui: &MainWindow, label: &str) {
        let e = target(ui, label);
        let (p, s) = (e.absolute_position(), e.size());
        ui.window().dispatch_event(WindowEvent::PointerMoved {
            position: slint::LogicalPosition::new(p.x + s.width / 2.0, p.y + s.height / 2.0),
        });
    }

    // The code and the link copied only on a second click: the FocusScope
    // over the TouchArea took the first press to grab focus.
    #[test]
    fn one_click_copies_the_code_and_the_link() {
        let (ui, codes, links) = live_with_code();
        target(&ui, CODE).mock_single_click(PointerEventButton::Left);
        assert_eq!(codes.get(), 1, "the first click on the code copies it");
        target(&ui, LINK).mock_single_click(PointerEventButton::Left);
        assert_eq!(links.get(), 1, "the first click on the link copies it");
    }

    // "Copied" never went away: the flash Timer was `running: false`, and
    // restart() only restarts a timer that is already running.
    #[test]
    fn the_copied_tip_clears_after_a_moment() {
        let (ui, _, _) = live_with_code();
        for label in [CODE, LINK] {
            target(&ui, label).mock_single_click(PointerEventButton::Left);
            assert!(shows(&ui, "Copied"), "{label}: a click shows Copied");
            ui.window().dispatch_event(WindowEvent::PointerExited);
            i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(1300));
            assert!(!shows(&ui, "Copied"), "{label}: Copied clears after 1.2 s");
            assert!(
                !shows(&ui, "Click to copy"),
                "{label}: no tip once the pointer has left"
            );
        }
    }

    // The link said "Click to copy" on hover; the code said nothing.
    #[test]
    fn hovering_the_code_or_the_link_offers_click_to_copy() {
        let (ui, _, _) = live_with_code();
        for label in [CODE, LINK] {
            ui.window().dispatch_event(WindowEvent::PointerExited);
            assert!(!shows(&ui, "Click to copy"), "{label}: no tip before hover");
            hover(&ui, label);
            assert!(shows(&ui, "Click to copy"), "{label}: hover shows the tip");
        }
    }
}
