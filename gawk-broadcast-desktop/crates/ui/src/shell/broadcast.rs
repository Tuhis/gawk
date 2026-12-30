//! The broadcast's lifecycle: start, end, pause, resume and restart.

use super::*;

/// The settings a media build takes from the config; a change to one while
/// live restarts the media.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct MediaSettings {
    rung: (u32, u32, u32, u32),
    cpb_ms: u32,
    min_qp: u32,
}

impl MediaSettings {
    pub(super) fn of(cfg: &Config) -> Self {
        Self {
            rung: cfg.resolve_rung(),
            cpb_ms: cfg.encoder_cpb_ms,
            min_qp: cfg.encoder_min_qp,
        }
    }
}

/// Resolves a start, a resume or a restart — with the preview stopped
/// first, so the broadcast's capture never shares the source with it
/// (docs/65 D5).
pub(super) fn prepare(ui: &MainWindow, sh: &mut Shell) -> Result<Prepared, String> {
    show_preview(ui, sh.platform.preview(ui, false));
    // R97 D25: a call share's sound, decided on the ready screen.
    let choice = if sh.call_share {
        sync_call_sound(ui, sh);
        sh.call_sound.choice().cloned()
    } else {
        None
    };
    sh.platform.call_sound(choice);
    sh.prepared_settings = Some(MediaSettings::of(&sh.cfg));
    sh.platform.prepare_start(ui, &sh.cfg)
}

pub(super) fn state_label(s: UiState) -> &'static str {
    match s {
        UiState::Idle => "Not broadcasting",
        UiState::Starting => "Starting…",
        UiState::Live => "Live",
        UiState::Paused => "Paused",
    }
}

pub(super) fn start_broadcast(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, resume: bool) {
    let mut sh = shell.borrow_mut();
    if sh.state != UiState::Idle {
        return;
    }
    let edit = sh.edit_server.clone();
    sh.edit_server = read_settings(ui, &mut sh.cfg, &edit);
    save_config(&mut sh);
    refresh_captions(ui, &sh.cfg);

    // The reclaim identity: only on the Resume button, the persisted token
    // only with the ID it was minted for, and both only to the server they
    // were minted on (review of #452).
    //
    // R74 (docs/76 item 43.3): the broadcast publishes on the party's local
    // relay when a fresh offer's candidate answered, else on the selected
    // server; it is decided here, before going live, and never moved after.
    let target = sh.local.target(
        &sh.cfg.resolve_relay_url(),
        sh.cfg.resolve_cert_hashes(),
        &sh.cfg.local_relay_wall_hidden,
        std::time::Instant::now(),
    );
    let target_key = config::server_key(&target.relay_url);
    let (broadcast_id, resume_token) = if resume {
        let (id, token) = sh.cfg.resume_identity_on(&target_key);
        if id.is_empty() && !sh.cfg.last_broadcast_id.is_empty() {
            log::info!("the last broadcast was on another server; starting a new one");
        }
        (id, token)
    } else {
        (String::new(), String::new())
    };

    // The platform decides mode + target BEFORE the session dial, so a
    // missing selection is an instant, local error.
    let prepared = {
        let sh = &mut *sh;
        match prepare(ui, sh) {
            Ok(p) => p,
            Err(text) => {
                ui.set_error_text(text.into());
                return;
            }
        }
    };
    sh.capture_mode = prepared.capture_mode;
    {
        let sh = &mut *sh;
        if sh.platform.remember(&mut sh.cfg) {
            save_config(sh);
        }
    }
    // docs/60 D5: the source this broadcast shares is the one to preselect
    // next time.
    if let Some(key) = current_source_key(ui) {
        sh.cfg.last_source = key;
        save_config(&mut sh);
    }

    log::info!(
        "start requested: mode {}, resume {resume} (id {:?}), relay {}",
        sh.capture_mode,
        broadcast_id,
        target.relay_url
    );
    sh.state = UiState::Starting;
    sh.identity.on_start(!broadcast_id.is_empty());
    sh.health_countdown = 0; // first health line right after going live
    sh.uplink = gawk_engine::uplink::UplinkMonitor::new();
    sh.uplink_warned = false;
    ui.set_uplink_warning("".into());
    sh.loss = LossMonitor::new();
    sh.loss_notice = Notice::None;
    sh.network = None;
    ui.set_network_notice("".into());
    sh.last_error.clear();
    sh.first_viewer_seen = false;
    ui.set_error_text("".into());
    ui.set_can_mint(false);
    ui.set_busy(true);
    ui.set_live(false);
    ui.set_copied_note("".into());
    ui.set_summary_visible(false);
    ui.set_crash_resume(false);
    ui.set_paused(false);
    ui.set_room_left("".into());
    sh.left_room = None;
    ui.set_link_notice("".into());
    sh.foreign_telemetry = false;
    ui.set_server_note("".into());
    // A new broadcast's session says it again, or not.
    sh.session_screens = false;
    render_screening(ui, &sh);
    sh.paused_since = None;
    sh.paused_total = std::time::Duration::ZERO;
    sh.restarting = false;
    sh.restart_again = false;
    sh.reclaim_quiet = false;
    sh.resuming_from_pause = false;
    sh.pending_error = None;
    sh.reclaim_refused = None;
    // A build still finishing for an earlier broadcast is not this one's,
    // nor is an earlier start.
    sh.build_gen += 1;
    sh.start_gen += 1;
    let start = sh.start_gen;
    show_sharing(ui, &prepared.source, prepared.source_is_window);
    ui.set_live_quality("".into());
    ui.set_live_quality_detail("".into());
    if !resume {
        // A mint's code arrives with the announce; until then the last
        // broadcast's code must not show (or be copied) as this one's.
        ui.set_code("".into());
        ui.set_join_link("".into());
    }
    ui.set_room_card_title("".into());
    ui.set_room_card_body("".into());
    ui.set_live_elapsed("".into());
    ui.set_watching(0);
    ui.set_watching_known(false);
    ui.set_connection_line("".into());
    ui.set_connection_ok(true);
    sh.live_since = None;
    sh.peak_viewers = 0;
    sh.last_bytes = 0;

    // R42: the pending room is joined (or, docs/60 D8, created) from the
    // start; the attach lands once the identity does (the engine's own
    // latch). A pasted link is reduced to its code, and its grant used: an
    // attach key joins with it, a creator token rejoins as creator.
    let room = if sh.pending_create {
        None
    } else {
        parse_room_input(&sh.cfg.room)
    };
    let room_new = sh.pending_create;
    // A create is one-shot: the next broadcast mints no second room.
    sh.pending_create = false;
    let (room_code, attach, creator) = start_room(&sh.cfg, room.as_ref());
    sh.room_grant = if !creator.is_empty() {
        Some(RoomGrant::Creator(creator.clone()))
    } else if room_code.is_empty() {
        None
    } else {
        attach_grant(&attach)
    };
    begin_room_session(&mut sh, &attach);
    reset_room_ui(ui);
    if room_new || !room_code.is_empty() {
        ui.set_room_active(true);
        ui.set_room_code(room_code.clone().into());
        ui.set_room_status(
            if room_new {
                "Creating a room…"
            } else {
                "Joining the room…"
            }
            .into(),
        );
    }
    // The session joins a plain code itself; a creator grant is presented
    // through room_join once the session exists.
    // A call share's ticket goes with this start only (single use).
    let share_ticket = if room_code.is_empty() {
        None
    } else {
        take_share_ticket(&mut sh, &target_key)
    };
    let late_join = (!creator.is_empty() && share_ticket.is_none())
        .then(|| (room_code.clone(), attach.clone(), creator));

    adopt_target(ui, &mut sh, &target, target_key, &resume_token);
    let scfg = SessionConfig {
        relay_url: target.relay_url.clone(),
        broadcast_id,
        resume_token_hex: resume_token,
        publish_secret: target_publish_secret(&sh.cfg, &target),
        origin: sh.cfg.resolve_origin(),
        insecure: false,
        cert_hashes: target.pins.clone(),
        follow_offers: target.follow_offers,
        wall_hidden: target.wall_hidden,
        room_code: if late_join.is_some() {
            String::new()
        } else {
            room_code
        },
        room_new,
        room_attach_secret: attach,
        room_create_secret: String::new(),
        nickname: sh.cfg.nickname.clone(),
        uplink_delivery: sh.cfg.resolve_uplink_delivery(),
        congestion: sh.cfg.resolve_congestion(),
        // R94 (docs/98): the desktop broadcasters publish no room camera
        // and mint rooms without voice or cameras.
        camera_ticket_hex: String::new(),
        room_mint_voice: false,
        room_mint_cameras: false,
        // R97 (docs/100 D20): a call share joins as its owner's companion,
        // once, with the link's ticket.
        room_share_ticket: share_ticket,
    };
    sh.nick_sent = sh.cfg.nickname.clone();
    let clock: Arc<dyn gawk_engine::clock::Clock> = sh.clock.clone();
    let msg_tx = sh.msg_tx.clone();
    let rt_handle = sh.rt.handle().clone();
    // No advertised URL yet — a fresh session starts from the configured
    // resolution; a 0x12 TelemetryEndpoint repoints it when it arrives.
    sh.reporter.set_url(sh.cfg.effective_telemetry_url(None));

    drop(sh);

    std::thread::spawn(move || {
        // Phase 1: connect (the only phase where a mint may be offered).
        let started = rt_handle.block_on(Session::start(scfg, clock.clone()));
        let (session, mut events) = match started {
            Ok(x) => x,
            Err(e) => {
                log::error!("relay connect failed: {} (status {})", e.message, e.status);
                let _ = msg_tx.send(ShellMsg::StartFailed {
                    start,
                    failure: StartFailure::Relay(e),
                });
                return;
            }
        };

        if let Some((code, attach, creator)) = &late_join {
            session.room_join(code, attach, creator);
        }

        // Engine events flow to the UI for the life of the session.
        {
            let msg_tx = msg_tx.clone();
            rt_handle.spawn(async move {
                while let Some(ev) = events.recv().await {
                    let _ = msg_tx.send(ShellMsg::Engine(ev));
                }
            });
        }

        // Phase 2: media. A failure here stops the session and is NOT
        // offered a mint (R1's rule — the relay may already hold our ID).
        //
        // catch_unwind: a panic in the media bring-up must become a visible
        // start failure, not a thread that dies leaving the UI in
        // "Starting…" forever (the panic hook has already logged the
        // payload and location).
        let env = MediaEnv {
            sender: session.sender(),
            clock,
            rt: rt_handle.clone(),
        };
        let built =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (prepared.build)(env)));
        match built {
            Ok(Ok(media)) => {
                let _ = msg_tx.send(ShellMsg::Started {
                    start,
                    session,
                    media,
                });
            }
            Ok(Err(f)) => {
                rt_handle.block_on(session.stop());
                let _ = msg_tx.send(ShellMsg::StartFailed { start, failure: f });
            }
            Err(_) => {
                rt_handle.block_on(session.stop());
                let _ = msg_tx.send(ShellMsg::StartFailed {
                    start,
                    failure: StartFailure::Capture(
                        "the media pipeline crashed while starting (a bug — the details are in the debug log)"
                            .into(),
                    ),
                });
            }
        }
    });
}

/// The error an ending shows, and whether Ready offers a new code instead
/// (docs/64 D9). A resume from pause the relay refused with 404 means the
/// relay let the paused code go: said as that, with a new code one click
/// away.
pub(super) fn ending_error(
    error: Option<String>,
    resuming_from_pause: bool,
    refused: Option<u16>,
    code: &str,
) -> (Option<String>, bool) {
    // Only a 404 is "gone": 401/403/409/451 keep their own reason, and a
    // relay unreachable for the whole window is a loss, not an expiry.
    if error.is_some() && resuming_from_pause && refused == Some(404) {
        return (
            Some(format!(
                "The server no longer holds {code}: a paused broadcast is kept for a few \
                 minutes. Go live for a new code."
            )),
            true,
        );
    }
    (error, false)
}

pub(super) fn end_broadcast(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, error: Option<String>) {
    let mut sh = shell.borrow_mut();
    let was_live = matches!(sh.state, UiState::Live | UiState::Paused);
    sh.local.on_end();
    if was_live {
        // docs/76 OD18: a "Use … instead" picked for this broadcast ends
        // with it.
        sh.local.end_stream();
    }
    // A resume from pause the relay refused: the paused code is gone
    // (docs/64 D9). Said as that, with a new code one click away.
    let pending = sh.pending_error.take();
    let (error, paused_code_gone) = ending_error(
        error.or(pending),
        sh.resuming_from_pause,
        sh.reclaim_refused.take(),
        &sh.broadcast_id,
    );
    // The summary card (docs/64 D10), read before the session goes: time
    // live, not time paused.
    let summary = sh.live_since.map(|since| {
        let st = merged_stats(&sh);
        let secs = live_secs(
            since.elapsed(),
            sh.paused_total,
            sh.paused_since.map(|p| p.elapsed()),
        );
        let (_, h, fps) = sh.last_sent.unwrap_or((st.width, st.height, st.fps));
        summary_rows(sh.peak_viewers, upload_bytes(&st), secs, h, fps)
    });
    sh.live_since = None;
    sh.paused_since = None;
    sh.paused_total = std::time::Duration::ZERO;
    sh.restarting = false;
    sh.restart_again = false;
    sh.reclaim_quiet = false;
    sh.resuming_from_pause = false;
    sh.pending_error = None;
    sh.last_sent = None;
    sh.left_room = None;
    sh.foreign_telemetry = false;
    sh.session_screens = false;
    render_screening(ui, &sh);
    sh.quality_timer.stop();
    // A build still running for this broadcast finishes for nobody.
    sh.build_gen += 1;
    // Back on Ready: the header's status looks at the relay again now.
    sh.probe.next_at = None;
    // Ended inside the app: no resume question at the next launch (D12).
    sh.cfg.was_live = false;
    save_config(&mut sh);
    sh.state = UiState::Idle;
    render_local(ui, &sh);
    sh.session = None;
    sh.media_info = None;
    if let Some(m) = sh.media.take() {
        m.shutdown();
    }
    // Ending from Paused has no media to shut down: the platform lets go of
    // what a pause handed back (review of #423).
    {
        let sh = &mut *sh;
        sh.platform.broadcast_ended(ui);
    }
    // R97 D25: a call share is one broadcast, and its sound isn't kept.
    sh.call_share = false;
    sh.share_ticket = None;
    sh.call_sound.clear();
    sync_call_sound(ui, &mut sh);
    if let Some(e) = &error {
        log::error!("broadcast ended with error: {e}");
        sh.last_error = e.clone();
        sh.reporter.event("error", e);
    } else {
        log::info!("broadcast ended");
    }
    sh.reporter.event("ended", "");
    sh.reporter.finish();
    // The room session lives as long as the broadcast it attaches; the
    // engine already stopped it.
    sh.room_grant = None;
    sh.room_leaving = false;
    sh.room = None;
    let pending_create = sh.pending_create;
    refresh_ready(ui, &sh.cfg, pending_create);
    drop(sh);
    reset_room_ui(ui);
    ui.set_show_room_sheet(false);
    ui.set_show_details(false);

    // A clean end shows the summary card, with its undo; an error shows the
    // error card on the plain Ready page.
    match (&summary, &error) {
        (Some(rows), None) => {
            ui.set_summary_rows(ModelRc::new(VecModel::from(rows.clone())));
            ui.set_summary_visible(true);
        }
        _ => ui.set_summary_visible(false),
    }

    ui.set_busy(false);
    ui.set_live(false);
    ui.set_paused(false);
    ui.set_paused_elapsed("".into());
    ui.set_room_left("".into());
    ui.set_server_note("".into());
    ui.set_live_quality("".into());
    ui.set_live_quality_detail("".into());
    ui.set_resuming(false);
    ui.set_status_line("".into());
    ui.set_watching(0);
    ui.set_watching_known(false);
    ui.set_live_elapsed("".into());
    ui.set_connection_line("".into());
    ui.set_encode_line("".into());
    ui.set_audio_line("".into());
    ui.set_audio_hint(false);
    ui.set_show_thumbnail(false);
    ui.set_minimized_hint("".into());
    ui.set_uplink_warning("".into());
    ui.set_network_notice("".into());
    if let Some(e) = &error {
        ui.set_error_text(e.clone().into());
        ui.set_can_mint(paused_code_gone);
        notify(
            "Broadcast ended unexpectedly",
            "Your screen is no longer being shared.",
            true,
        );
    } else if was_live {
        notify(
            "Broadcast ended",
            "Your screen is no longer being shared.",
            false,
        );
    }
}

// --- R62 (docs/64): pause and the quick restart --------------------------------

/// How long a quality change while live settles before it applies: a
/// click, a drag or a typed size becomes one restart (docs/64 D13).
pub(super) const QUALITY_SETTLE: std::time::Duration = std::time::Duration::from_millis(1200);

/// Restarts the media once quality changes stop coming (docs/64 D13).
pub(super) fn restart_when_settled(ui: &MainWindow, sh: &Shell, shell: &Rc<RefCell<Shell>>) {
    let shell = shell.clone();
    let ui = ui.as_weak();
    sh.quality_timer
        .start(slint::TimerMode::SingleShot, QUALITY_SETTLE, move || {
            if let Some(ui) = ui.upgrade() {
                log::info!("quality changed while live: restarting on the same code");
                restart_media(&ui, &shell);
            }
        });
}

/// Seconds live: the broadcast's age minus its pauses.
pub(super) fn live_secs(
    elapsed: std::time::Duration,
    paused_total: std::time::Duration,
    current_pause: Option<std::time::Duration>,
) -> u64 {
    elapsed
        .saturating_sub(paused_total)
        .saturating_sub(current_pause.unwrap_or_default())
        .as_secs()
}

/// Live's Sharing row (docs/64 D7): what is being sent.
pub(super) fn show_sharing(ui: &MainWindow, source: &str, window: bool) {
    ui.set_sharing_title(source.into());
    ui.set_sharing_detail(
        if window {
            "Window"
        } else if source.is_empty() {
            ""
        } else {
            "Display"
        }
        .into(),
    );
    ui.set_sharing_window(window);
}

/// Takes a built pipeline into the running broadcast: the caches it
/// settles, and the lines that describe it.
pub(super) fn adopt_media(ui: &MainWindow, sh: &mut Shell, media: Box<dyn Media>) {
    let info = media.info().clone();
    // Cache the accepted encoder for next launch (D9).
    if sh.cfg.last_good_encoder != info.encoder {
        sh.cfg.last_good_encoder = info.encoder.clone();
        save_config(sh);
    }
    // And, on Linux, the audio cascade's winner (docs/58 D7).
    if let Some(src) = media.audio_source_to_cache()
        && sh.cfg.last_good_audio_source != src
    {
        sh.cfg.last_good_audio_source = src;
        save_config(sh);
    }
    let (_, _, fps, bps) = sh.cfg.resolve_rung();
    ui.set_encode_line(
        format!(
            "{} — {} · {} · {}×{}@{}",
            info.family, info.encoder, info.capture_path, info.width, info.height, fps
        )
        .into(),
    );
    let (quality, detail) = live_quality_rows(info.height, fps, bps);
    ui.set_live_quality(quality.into());
    ui.set_live_quality_detail(detail.into());
    ui.set_show_thumbnail(info.show_thumbnail);
    sh.last_sent = Some((info.width, info.height, fps));
    sh.media_info = Some(info);
    sh.media = Some(media);
    note_encoder_tuning(sh);
}

/// Puts the Bitrate smoothing and Quality limit in use on the telemetry
/// timeline, so broadcasts with different settings can be compared. Only
/// `vah264enc` has them. Called for new media and for a new telemetry
/// session, whichever comes last.
pub(super) fn note_encoder_tuning(sh: &Shell) {
    if let Some((smoothing, limit)) = encoder_tuning_in_use(sh) {
        sh.reporter.event("bitrate-smoothing", &smoothing);
        sh.reporter.event("quality-limit", &limit);
    }
}

/// What the running `vah264enc` was built with.
fn encoder_tuning_in_use(sh: &Shell) -> Option<(String, String)> {
    use gawk_encode::gst_policy::{effective_cpb_ms, effective_min_qp};
    sh.media_info
        .as_ref()
        .filter(|i| i.encoder == "vah264enc")?;
    let used = sh.prepared_settings?;
    let or_default = |v: Option<String>| v.unwrap_or_else(|| "default".into());
    Some((
        or_default(effective_cpb_ms(used.cpb_ms).map(|ms| format!("{ms} ms"))),
        or_default(effective_min_qp(used.min_qp).map(|qp| format!("min-qp {qp}"))),
    ))
}

/// Pause (docs/64 D9): the media goes (keeping the platform's source), the
/// session closes its publish leg and holds the code, and the room stays.
pub(super) fn pause_broadcast(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut guard = shell.borrow_mut();
    let sh = &mut *guard;
    if sh.state != UiState::Live || sh.restarting {
        return;
    }
    let Some(session) = sh.session.clone() else {
        return;
    };
    sh.quality_timer.stop();
    if let Some(m) = sh.media.take()
        && let Some(kept) = m.shutdown_keep_source()
    {
        sh.platform.source_returned(ui, kept);
    }
    sh.media_info = None;
    session.pause();
    sh.state = UiState::Paused;
    sh.paused_since = Some(std::time::Instant::now());
    sh.reporter.event("paused", "");
    log::info!("paused (broadcast id {:?})", sh.broadcast_id);
    drop(guard);
    ui.set_paused(true);
    ui.set_live(false);
    ui.set_paused_elapsed(format_elapsed(0).into());
    ui.set_resuming(false);
    ui.set_status_line("".into());
    ui.set_audio_hint(false);
    ui.set_minimized_hint("".into());
    ui.set_uplink_warning("".into());
    ui.set_network_notice("".into());
    ui.set_error_text("".into());
}

/// Resume from a pause: what the rows say now (they could all change), on
/// the same code, in the same room.
pub(super) fn resume_from_pause(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut guard = shell.borrow_mut();
    let sh = &mut *guard;
    if sh.state != UiState::Paused {
        return;
    }
    let Some(session) = sh.session.clone() else {
        return;
    };
    let prepared = match prepare(ui, sh) {
        Ok(p) => p,
        Err(text) => {
            // Still paused; the page says what to choose.
            ui.set_error_text(text.into());
            return;
        }
    };
    if let Some(since) = sh.paused_since.take() {
        sh.paused_total += since.elapsed();
    }
    sh.state = UiState::Live;
    sh.resuming_from_pause = true;
    sh.reporter.event("unpaused", "");
    log::info!("resuming from pause");
    drop(guard);
    ui.set_error_text("".into());
    ui.set_paused(false);
    ui.set_paused_elapsed("".into());
    ui.set_live(true);
    republish(ui, shell, session, prepared);
}

/// Whether a broadcast is on air: starting or live, including while a
/// restart or a resume builds its new media and there is none — not Idle,
/// not Paused. The platforms read it when their own picker hands them a new
/// source: on air, the pick must switch the broadcast (a restart request),
/// because the running build already took the old one (review of #423).
/// Paused, Resume takes the pick and nothing restarts.
pub fn on_air(ui: &MainWindow) -> bool {
    ui.get_busy() && !ui.get_paused()
}

/// The quick restart (docs/64 D8): the running broadcast switches to what
/// the source and quality settings say now, on the same code. Not
/// narrated; a request during one runs after it.
pub fn restart_media(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut guard = shell.borrow_mut();
    let sh = &mut *guard;
    if sh.state != UiState::Live {
        return;
    }
    if sh.restarting {
        sh.restart_again = true;
        return;
    }
    let Some(session) = sh.session.clone() else {
        return;
    };
    sh.quality_timer.stop();
    if let Some(m) = sh.media.take()
        && let Some(kept) = m.shutdown_keep_source()
    {
        sh.platform.source_returned(ui, kept);
    }
    sh.media_info = None;
    let prepared = match prepare(ui, sh) {
        Ok(p) => p,
        Err(text) => {
            // Nothing to capture any more: the broadcast ends, saying why.
            log::error!("restart has no source: {text}");
            sh.pending_error = Some(text);
            sh.rt.spawn(async move { session.stop().await });
            return;
        }
    };
    sh.reporter.event("restart", "");
    log::info!("restarting on the same code");
    drop(guard);
    republish(ui, shell, session, prepared);
}

/// The shared half of a resume from pause and a quick restart: a new
/// lineage on the sender, a fresh publish leg under the same identity, and
/// the new media built off the GUI thread.
pub(super) fn republish(
    ui: &MainWindow,
    shell: &Rc<RefCell<Shell>>,
    session: Arc<Session>,
    prepared: Prepared,
) {
    let mut guard = shell.borrow_mut();
    let sh = &mut *guard;
    sh.capture_mode = prepared.capture_mode;
    if sh.platform.remember(&mut sh.cfg) {
        save_config(sh);
    }
    if let Some(key) = current_source_key(ui) {
        sh.cfg.last_source = key;
        save_config(sh);
    }
    show_sharing(ui, &prepared.source, prepared.source_is_window);
    // The watchdogs start over with the new media.
    sh.uplink = gawk_engine::uplink::UplinkMonitor::new();
    sh.uplink_warned = false;
    sh.loss = LossMonitor::new();
    sh.loss_notice = Notice::None;
    ui.set_uplink_warning("".into());
    ui.set_network_notice("".into());
    sh.restarting = true;
    sh.reclaim_quiet = true;
    // A new pipeline is a new lineage on the same broadcast: its codec and
    // audio format describe it, not the last one (docs/64 D8).
    session.sender().new_lineage();
    session.republish();
    sh.build_gen += 1;
    let build = sh.build_gen;
    let tx = sh.msg_tx.clone();
    let clock: Arc<dyn gawk_engine::clock::Clock> = sh.clock.clone();
    let rt = sh.rt.handle().clone();
    let env = MediaEnv {
        sender: session.sender(),
        clock,
        rt,
    };
    drop(guard);
    std::thread::spawn(move || {
        // catch_unwind, as at Start: a panic in the bring-up must end the
        // broadcast visibly, not leave it live with no media.
        let built =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| (prepared.build)(env)));
        let msg = match built {
            Ok(Ok(media)) => ShellMsg::Restarted { build, media },
            Ok(Err(failure)) => ShellMsg::RestartFailed { build, failure },
            Err(_) => ShellMsg::RestartFailed {
                build,
                failure: StartFailure::Capture(
                    "the media pipeline crashed while restarting (a bug — the details are in the debug log)"
                        .into(),
                ),
            },
        };
        let _ = tx.send(msg);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // docs/65 D5: a start stops the preview before the platform resolves
    // what to capture, so the two never share the source.
    #[test]
    fn a_start_stops_the_preview_before_it_prepares() {
        let ui = window();
        let (shell, _, calls) = counting_shell();
        tick(&ui, &shell);
        calls.borrow_mut().clear();
        start_broadcast(&ui, &shell, false);
        assert_eq!(*calls.borrow(), ["preview(false)", "prepare"]);
        assert!(!ui.get_has_preview());
    }

    // Review of #423: a media build carries its generation, and one that
    // finishes after its broadcast moved on (an End, a new Go live) is
    // dropped — it must not stop the new broadcast or leave its error for
    // the next End.
    #[test]
    fn a_build_for_a_broadcast_that_moved_on_is_dropped() {
        let ui = window();
        let (shell, _) = test_shell();
        shell.borrow_mut().build_gen = 2;
        handle_message(
            &ui,
            &shell,
            ShellMsg::RestartFailed {
                build: 1,
                failure: StartFailure::Capture("the old build's failure".into()),
            },
        );
        assert_eq!(shell.borrow().pending_error, None);
        // The current build's failure is still the broadcast's.
        handle_message(
            &ui,
            &shell,
            ShellMsg::RestartFailed {
                build: 2,
                failure: StartFailure::Capture("this build's failure".into()),
            },
        );
        assert!(shell.borrow().pending_error.is_some());
    }

    // Review of #423: only a 404 says the relay let a paused code go; any
    // other refusal keeps its own error, and offers no new code (minting
    // would fail the same way after a 401 or a 451).
    #[test]
    fn only_a_404_reads_as_the_paused_code_gone() {
        let err = || Some("lost the connection to the relay and could not resume: x".to_string());
        let (text, mint) = ending_error(err(), true, Some(404), "HT4M9R");
        assert!(
            text.unwrap()
                .starts_with("The server no longer holds HT4M9R")
        );
        assert!(mint);
        for status in [401, 403, 409, 451] {
            assert_eq!(
                ending_error(err(), true, Some(status), "HT4M9R"),
                (err(), false)
            );
        }
        // Unreachable for the whole window: no status, the real error.
        assert_eq!(ending_error(err(), true, None, "HT4M9R"), (err(), false));
        // A 404 on a loss while live is the engine's own sentence.
        assert_eq!(
            ending_error(err(), false, Some(404), "HT4M9R"),
            (err(), false)
        );
        assert_eq!(ending_error(None, true, None, "HT4M9R"), (None, false));
    }

    // Review of #423: an ending tells the platform, so a source handed back
    // at a pause (Linux's portal grant) is let go when End comes from
    // Paused, where there is no media to shut down.
    // Review of #423: one rule for "on air" that both system-picker
    // platforms read when a pick lands — a restart or resume building its
    // media is on air with no media; Paused and Idle are not.
    #[test]
    fn on_air_is_starting_or_live_media_or_not() {
        let ui = window();
        assert!(!on_air(&ui), "idle");
        ui.set_busy(true);
        assert!(on_air(&ui), "starting");
        ui.set_live(true);
        assert!(on_air(&ui), "live, or a restart building its media");
        ui.set_live(false);
        ui.set_paused(true);
        assert!(!on_air(&ui), "paused: Resume takes the pick");
        ui.set_busy(false);
        assert!(!on_air(&ui), "the crash's Paused page");
    }

    #[test]
    fn an_ending_tells_the_platform() {
        let ui = window();
        let (shell, ended) = test_shell();
        shell.borrow_mut().state = UiState::Paused;
        end_broadcast(&ui, &shell, None);
        assert_eq!(ended.get(), 1);
    }

    fn wait_for_codes(relay: &ClosingRelay, n: usize) -> Vec<u32> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let codes = relay.codes.lock().unwrap().clone();
            if codes.len() >= n || std::time::Instant::now() > deadline {
                return codes;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    // R78 (docs/79 D9): End says the broadcaster stopped — the publish leg
    // closes with 4014 and the relay ends the broadcast now.
    #[test]
    fn end_closes_the_publish_leg_with_4014() {
        let relay = Arc::new(ClosingRelay::default());
        let (ui, shell) = live_on(relay.clone());
        ui.invoke_stop_broadcast();
        assert_eq!(
            wait_for_codes(&relay, 1),
            [gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED]
        );
        shell.borrow_mut().session = None;
    }

    // R78 (docs/79 D9, docs/64 D9): Pause keeps the grace — a plain close,
    // so viewers wait for Resume.
    #[test]
    fn pause_closes_the_publish_leg_plainly() {
        let relay = Arc::new(ClosingRelay::default());
        let (ui, shell) = live_on(relay.clone());
        ui.invoke_pause_broadcast();
        assert_eq!(wait_for_codes(&relay, 1), [0]);
        assert_eq!(shell.borrow().state, UiState::Paused);
        shell.borrow_mut().session = None;
    }

    // RU5 (docs/75 D4): a Delivery change while live reaches the session —
    // which applies it at the next keyframe — with no quality restart.
    #[test]
    fn a_live_delivery_change_reaches_the_session_without_a_restart() {
        let ui = window();
        let (shell, _) = test_shell();
        wire_callbacks(&ui, &shell);
        seed_settings(&ui, &shell.borrow().cfg);
        let session = {
            let sh = shell.borrow();
            let _rt = sh.rt.enter();
            Session::start_with_session(
                SessionConfig::default(),
                Arc::new(QuietRelay),
                Arc::new(MonotonicClock::new()),
            )
            .0
        };
        {
            let mut sh = shell.borrow_mut();
            sh.session = Some(session.clone());
            sh.state = UiState::Live;
        }
        assert_eq!(session.stats().uplink_mode_requested, "reliable");

        ui.set_set_delivery(delivery_index(Delivery::LowestLatency));
        ui.invoke_settings_edited();
        assert_eq!(session.stats().uplink_mode_requested, "lowest-latency");
        assert_eq!(shell.borrow().cfg.uplink_delivery, "lowest-latency");
        assert!(
            !shell.borrow().quality_timer.running(),
            "Delivery is not a quality change: no restart"
        );
        shell.borrow_mut().session = None;
    }

    /// Media with nothing behind it but its description.
    struct Described(MediaInfo);

    impl Media for Described {
        fn info(&self) -> &MediaInfo {
            &self.0
        }
        fn force_idr(&self) {}
        fn take_thumbnail(&self) -> Option<Thumb> {
            None
        }
        fn capture_fps(&self) -> Option<f64> {
            None
        }
        fn audio_state(&self) -> String {
            "off".into()
        }
        fn audio_level(&self) -> f32 {
            0.0
        }
        fn audio_silence_hint(&self) -> bool {
            false
        }
        fn switch_audio_to_system(&self) {}
        fn minimized(&self) -> bool {
            false
        }
        fn take_failure(&self) -> Option<String> {
            None
        }
        fn shutdown(self: Box<Self>) {}
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    fn described() -> Box<Described> {
        Box::new(Described(MediaInfo {
            family: "VA-API",
            encoder: "vah264enc".into(),
            codec: "avc1.640028".into(),
            capture_path: "zero-copy".into(),
            width: 1920,
            height: 1080,
            show_thumbnail: false,
        }))
    }

    // A session can end while its media is still building. Go live again
    // before that build finishes, and it reports into the newer start.
    #[test]
    fn media_from_an_earlier_start_does_not_go_live_as_the_current_one() {
        let (ui, shell) = live_on(Arc::new(ClosingRelay::default()));
        let session = {
            let mut sh = shell.borrow_mut();
            sh.state = UiState::Starting;
            sh.start_gen = 2;
            sh.session.take().unwrap()
        };
        let started = |start| ShellMsg::Started {
            start,
            session: session.clone(),
            media: described(),
        };
        handle_message(&ui, &shell, started(1));
        assert_eq!(shell.borrow().state, UiState::Starting);
        assert!(shell.borrow().session.is_none());
        assert!(shell.borrow().media.is_none());

        handle_message(&ui, &shell, started(2));
        assert_eq!(shell.borrow().state, UiState::Live);
        let mut sh = shell.borrow_mut();
        sh.quality_timer.stop();
        sh.session = None;
    }

    #[test]
    fn a_failure_of_an_earlier_start_leaves_the_current_one_alone() {
        let ui = window();
        let (shell, _) = test_shell();
        shell.borrow_mut().state = UiState::Starting;
        shell.borrow_mut().start_gen = 2;
        let failed = |start| ShellMsg::StartFailed {
            start,
            failure: StartFailure::Capture("no picture".into()),
        };
        handle_message(&ui, &shell, failed(1));
        assert_eq!(shell.borrow().state, UiState::Starting);
        assert_eq!(ui.get_error_text(), "");

        handle_message(&ui, &shell, failed(2));
        assert_eq!(shell.borrow().state, UiState::Idle);
        assert!(ui.get_error_text().contains("no picture"));
    }

    // A failed start stops its session before it reports, so the session's
    // clean Ended can be handled first.
    #[test]
    fn a_failed_start_says_why_even_after_its_session_ended() {
        let ui = window();
        let (shell, _) = test_shell();
        shell.borrow_mut().state = UiState::Starting;
        let start = shell.borrow().start_gen;
        handle_message(
            &ui,
            &shell,
            ShellMsg::Engine(EngineEvent::Ended { error: None }),
        );
        handle_message(
            &ui,
            &shell,
            ShellMsg::StartFailed {
                start,
                failure: StartFailure::Capture("no picture".into()),
            },
        );
        assert!(ui.get_error_text().contains("no picture"));
    }

    /// A start that goes live, with `edit` made in Settings after the start
    /// took its settings: the tuning reported, and whether a restart follows.
    fn started_after(edit: impl FnOnce(&MainWindow)) -> (Option<(String, String)>, bool) {
        let (ui, shell) = live_on(Arc::new(ClosingRelay::default()));
        seed_settings(&ui, &shell.borrow().cfg);
        let session = shell.borrow_mut().session.take().unwrap();
        shell.borrow_mut().state = UiState::Starting;
        let _ = prepare(&ui, &mut shell.borrow_mut());
        edit(&ui);
        let media = described();
        let start = shell.borrow().start_gen;
        handle_message(
            &ui,
            &shell,
            ShellMsg::Started {
                start,
                session,
                media,
            },
        );
        let mut sh = shell.borrow_mut();
        let restarts = sh.quality_timer.running();
        sh.quality_timer.stop();
        sh.session = None;
        (encoder_tuning_in_use(&sh), restarts)
    }

    fn untuned() -> Option<(String, String)> {
        Some(("default".into(), "default".into()))
    }

    // Review of #1177: Settings stays reachable while a start dials and
    // trials encoders, and the start already took its settings.
    #[test]
    fn a_quality_change_while_starting_restarts_once_live_and_is_not_reported_early() {
        let after = started_after(|ui| {
            ui.set_set_quality_limit(3);
            ui.invoke_settings_edited();
        });
        assert_eq!(after, (untuned(), true));
    }

    #[test]
    fn a_start_with_no_change_does_not_restart() {
        assert_eq!(started_after(|_| {}), (untuned(), false));
    }

    #[test]
    fn an_encoder_tuning_change_while_live_restarts_the_media() {
        let ui = window();
        let (shell, _) = test_shell();
        wire_callbacks(&ui, &shell);
        seed_settings(&ui, &shell.borrow().cfg);
        shell.borrow_mut().state = UiState::Live;
        ui.invoke_settings_edited();
        assert!(!shell.borrow().quality_timer.running(), "nothing changed");

        ui.set_set_bitrate_smoothing(3);
        ui.invoke_settings_edited();
        assert_eq!(shell.borrow().cfg.encoder_cpb_ms, 500);
        assert!(shell.borrow().quality_timer.running());
        shell.borrow().quality_timer.stop();

        ui.set_set_quality_limit(2);
        ui.invoke_settings_edited();
        assert_eq!(shell.borrow().cfg.encoder_min_qp, 24);
        assert!(shell.borrow().quality_timer.running());
        shell.borrow().quality_timer.stop();
    }
}
