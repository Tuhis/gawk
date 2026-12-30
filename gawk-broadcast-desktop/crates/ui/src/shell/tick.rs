//! The UI timer's tick.

use super::*;

/// The 1 Hz working tick while broadcasting: stats rows, telemetry sample,
/// thumbnail, minimized hint, audio line, pipeline failure surfacing.
pub(super) fn tick(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let log_health;
    {
        let mut sh = shell.borrow_mut();
        update_preview(ui, &mut sh);
        if sh.state == UiState::Idle {
            sync_call_sound(ui, &mut sh);
            // R47: an update found while live downloads once idle again.
            maybe_stage(ui, &mut sh);
            // Idle: the header's status (docs/64 D1), on its own schedule.
            if probe_due(&sh.probe, std::time::Instant::now()) {
                run_probe(ui, &mut sh);
            }
            return;
        }
        if sh.state == UiState::Paused {
            // Paused: nothing is sent, so there is nothing to measure — the
            // badge's clock is all that moves.
            if let Some(since) = sh.paused_since {
                ui.set_paused_elapsed(format_elapsed(since.elapsed().as_secs()).into());
            }
            return;
        }
        sh.stats_countdown = sh.stats_countdown.saturating_sub(1);
        if sh.stats_countdown > 0 {
            return;
        }
        sh.stats_countdown = 4; // 4 × 250 ms = 1 s
        if sh.restarting {
            // A quick restart has no media for a moment: the watchdogs would
            // read that as a failing uplink. Only the clock moves.
            if let Some(since) = sh.live_since {
                let secs = live_secs(since.elapsed(), sh.paused_total, None);
                ui.set_live_elapsed(format_elapsed(secs).into());
            }
            return;
        }
        sh.health_countdown = sh.health_countdown.saturating_sub(1);
        log_health = sh.health_countdown == 0;
        if log_health {
            sh.health_countdown = 60; // one line per minute while live
        }
    }

    // A dead media pump ends the broadcast through the normal path.
    {
        let failure = shell.borrow().media().and_then(|m| m.take_failure());
        if let Some(f) = failure {
            log::error!("media pump died: {f}");
            let sh = shell.borrow();
            if let Some(session) = sh.session.clone() {
                sh.rt.spawn(async move { session.stop().await });
            }
            drop(sh);
            ui.set_error_text(f.into());
            return;
        }
    }

    let st = {
        let sh = shell.borrow();
        let st = merged_stats(&sh);
        sh.reporter.report(st.clone());
        sh.reporter.tick();
        st
    };

    // The upload-bandwidth watchdog (1 Hz): transitions are logged and the
    // warning line follows the hysteresis, not each individual sample.
    {
        let mut sh = shell.borrow_mut();
        let warned = sh.uplink.observe(&st);
        if warned != sh.uplink_warned {
            sh.uplink_warned = warned;
            if warned {
                let (_, _, _, bps) = sh.cfg.resolve_rung();
                let text = uplink_warning_text(bps);
                log::warn!("uplink warning raised: {text}");
                ui.set_uplink_warning(text.into());
            } else {
                log::info!("uplink warning cleared");
                ui.set_uplink_warning("".into());
            }
            // What the broadcaster was told, on the session's timeline:
            // whether the warning was right is R75's question (docs/77 D13).
            sh.reporter
                .event("uplink-warning", if warned { "raised" } else { "cleared" });
        }
    }

    // Loss in the air (docs/57 D7): the platform says what the broadcast
    // leaves on, the policy says whether viewers are paying for it.
    {
        let mut guard = shell.borrow_mut();
        let sh = &mut *guard;
        let relay = sh.session.as_ref().and_then(|s| s.relay_address());
        let facts = relay.and_then(|a| sh.platform.network_facts(a));
        if facts != sh.network {
            log::info!("network: {facts:?}");
            sh.network = facts;
            // The link's kind, never its name or address (docs/77 D13).
            if let Some(f) = facts {
                sh.reporter.event(
                    "network",
                    &format!("wifi={},vpn={},awdl={}", f.wifi, f.vpn, f.awdl_up),
                );
            }
        }
        let was_raised = sh.loss.raised();
        let notice = sh.loss.observe(&st, facts);
        if sh.loss.raised() != was_raised {
            let (lost, secs) = sh.loss.window_loss();
            let (level, what) = if sh.loss.raised() {
                (log::Level::Warn, "raised")
            } else {
                (log::Level::Info, "cleared")
            };
            log::log!(
                level,
                "uplink loss {what}: {lost} packets lost in the last {secs} s ({} lost of {} sent this broadcast), {facts:?}",
                st.uplink_packets_lost,
                st.uplink_packets_sent,
            );
            sh.reporter.event("uplink-loss", what);
        }
        sh.loss_notice = notice;
        // The bandwidth line speaks first: when the upload can't keep up,
        // that is the remedy to read. Neither can be dismissed: while
        // viewers are losing video, the broadcaster sees it (docs/57 OD7).
        let show = notice != Notice::None && !sh.uplink_warned;
        // One line in the alert slot, with Help beside it (docs/66 D4).
        ui.set_network_notice(if show { notice.short_text() } else { "" }.into());
    }

    // The remainder needs the shell only for the pipeline's widgets.
    let sh = shell.borrow();
    if log_health {
        log::info!(
            "health: capture {} fps, encode {:.1} fps, sent {:.1} fps, keyframe streams {} sent / {} superseded / {} failed, frames dropped at send {}, packets lost {} of {}, viewers {}, audio {}, memory {}",
            if st.capture_fps_available {
                format!("{:.1}", st.capture_fps)
            } else {
                "n/a".into()
            },
            st.encoder_fps,
            st.sent_fps,
            st.keyframe_streams_sent,
            st.keyframe_streams_superseded,
            st.keyframe_streams_failed,
            st.frames_dropped_at_send,
            st.uplink_packets_lost,
            st.uplink_packets_sent,
            st.viewer_count,
            st.audio_state,
            memory_summary(&st)
        );
    }

    ui.set_stats_rows(ModelRc::new(VecModel::from(stat_rows(
        &st, &sh.loss, sh.network,
    ))));
    if let Some(since) = sh.live_since {
        let secs = live_secs(since.elapsed(), sh.paused_total, None);
        ui.set_live_elapsed(format_elapsed(secs).into());
    }
    let bytes = upload_bytes(&st);
    let rate_bps = bytes.saturating_sub(sh.last_bytes) * 8;
    ui.set_connection_line(format!("{:.1} Mbps", rate_bps as f64 / 1e6).into());
    ui.set_connection_ok(!sh.uplink_warned && sh.loss_notice == Notice::None);
    drop(sh);
    shell.borrow_mut().last_bytes = bytes;
    let sh = shell.borrow();

    if let Some(p) = sh.media() {
        ui.set_audio_level(p.audio_level());
        let state = p.audio_state();
        let mode = p.capture_mode().unwrap_or(sh.capture_mode);
        let call =
            match (sh.call_share, sh.call_sound.pick(), sh.call_sound.choice()) {
                (true, Some(pick), Some(choice)) if state == "active" => Some(
                    crate::sound::live_line(pick, choice, &sh.platform.sound_apps()),
                ),
                _ => None,
            };
        ui.set_audio_line(call.unwrap_or_else(|| audio_line(&state, mode)).into());
        // In a call share the hint's "Share all sound instead" would send
        // the call back out; the Sound row's Change is the way there.
        let hint = !sh.call_share && mode == "app" && p.audio_silence_hint();
        ui.set_audio_hint(hint);
        if hint {
            ui.set_audio_hint_text(
                "No sound from the app yet. Some games play their sound through a separate process this capture can't hear."
                    .into(),
            );
        }
        ui.set_minimized_hint(
            if p.minimized() {
                "The shared window is minimized — restore it to resume video."
            } else {
                ""
            }
            .into(),
        );
        if let Some((w, h, rgba)) = p.take_thumbnail() {
            picture_bytes(Picture::Thumbnail, rgba.len() as u64);
            ui.set_thumbnail(rgba_image(w, h, &rgba));
        }
    }
}
