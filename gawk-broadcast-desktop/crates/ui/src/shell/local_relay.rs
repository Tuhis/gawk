//! R74's local relay switch and party wall.

use super::*;

// --- R74 PP14: the switch to a party's local relay (docs/76 §6.12) ---------

/// The home server's host as the chip names it: "Use gawk.ioio.fi instead".
pub(super) fn home_host(cfg: &Config) -> String {
    match cfg.selected_profile() {
        Some(p) => host_of(&p.url),
        None => host_of(&cfg.resolve_app_url()),
    }
}

/// The broadcast starting now publishes on `target` (decided before going
/// live, never moved after): the window and the wall's proof follow it.
pub(super) fn adopt_target(
    ui: &MainWindow,
    sh: &mut Shell,
    target: &crate::localswitch::Target,
    target_key: String,
    resume_token_hex: &str,
) {
    sh.local.on_start(target);
    sh.target_key = target_key;
    sh.resume_token_hex = resume_token_hex.to_owned();
    ui.set_upload_host(host_of(&target.relay_url).into());
    render_local(ui, sh);
}

/// The publish secret a broadcast on `target` presents. The home fleet's
/// is home's credential and never goes to a party's relay, whose host is
/// not home's operator; a gawk-relay runs with none (docs/76 §6.1).
pub(super) fn target_publish_secret(cfg: &Config, target: &crate::localswitch::Target) -> String {
    if target.pop.is_some() {
        String::new()
    } else {
        cfg.resolve_publish_secret()
    }
}

/// A fresh offer, from home's probe or a live publish session.
pub(super) fn on_local_offer(
    ui: &MainWindow,
    sh: &mut Shell,
    offer: gawk_engine::localrelay::Offer,
) {
    let live = sh.state != UiState::Idle;
    match sh.local.on_offer(offer, live, std::time::Instant::now()) {
        crate::localswitch::OfferStep::Probe(o) => {
            log::info!(
                "home offers a local relay ({} candidates); probing",
                o.candidates.len()
            );
            spawn_switch_probe(sh, o);
        }
        crate::localswitch::OfferStep::Renewed => render_local(ui, sh),
        crate::localswitch::OfferStep::Ignore => {}
    }
}

/// Probes an offer's candidates in parallel, pinned (item 43.2).
pub(super) fn spawn_switch_probe(sh: &Shell, offer: gawk_engine::localrelay::Offer) {
    let origin = sh.cfg.resolve_origin();
    let tx = sh.msg_tx.clone();
    sh.rt.spawn(async move {
        let found = gawk_engine::localrelay::probe_candidates(&offer, &origin).await;
        let _ = tx.send(ShellMsg::Switched { found });
    });
}

pub(super) fn on_switched(
    ui: &MainWindow,
    sh: &mut Shell,
    found: Option<gawk_engine::localrelay::Switch>,
) {
    let live = sh.state != UiState::Idle;
    let name = found.as_ref().map(|s| s.url.clone());
    match sh.local.on_probed(found, live, std::time::Instant::now()) {
        crate::localswitch::ProbedStep::Switched => {
            log::info!("the local relay answered at {name:?}; the next broadcast uses it");
        }
        crate::localswitch::ProbedStep::RetryAfter(d) => {
            log::info!("the local relay did not answer; retrying once in {d:?}");
            let tx = sh.msg_tx.clone();
            sh.rt.spawn(async move {
                tokio::time::sleep(d).await;
                let _ = tx.send(ShellMsg::SwitchRetry);
            });
        }
        crate::localswitch::ProbedStep::StayHome => {
            log::info!("the local relay did not answer; staying on home");
        }
    }
    render_local(ui, sh);
}

/// The chip, the live line and the wall line, from the switch state.
pub(super) fn render_local(ui: &MainWindow, sh: &Shell) {
    let now = std::time::Instant::now();
    let live = sh.state != UiState::Idle;
    ui.set_local_relay_chip(sh.local.chip(live, now).into());
    ui.set_local_relay_home(home_host(&sh.cfg).into());
    ui.set_local_relay_line(sh.local.live_line(now).into());
    ui.set_wall_state(sh.local.wall_state());
    ui.set_wall_busy(sh.local.wall_busy);
}

/// The chip's "Use … instead": the next broadcast goes home, and once it
/// has ended the PoP's offer is followed again (docs/76 OD18). Never
/// stored.
pub(super) fn local_relay_opt_out(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut sh = shell.borrow_mut();
    if sh.local.opt_out(std::time::Instant::now()).is_some() {
        log::info!("the next broadcast uses home instead of the local relay");
    }
    render_local(ui, &sh);
}

/// "On the party wall · Hide" / Show (docs/76 item 34): a Detach or Attach
/// of this broadcast on the PoP's wall, remembered for the next publish.
pub(super) fn wall_toggle(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut sh = shell.borrow_mut();
    let (Some(pop), Some(info)) = (sh.local.live_on.clone(), sh.local.info.clone()) else {
        return;
    };
    if sh.local.wall_busy || info.wall_code.is_empty() {
        return;
    }
    let show = !info.on_wall;
    let target = gawk_engine::localrelay::WallTarget {
        pop_url: pop.url.clone(),
        origin: sh.cfg.resolve_origin(),
        pins: pop.hashes.clone(),
        wall_code: info.wall_code.clone(),
        broadcast_id: sh.broadcast_id.clone(),
        resume_token_hex: sh.resume_token_hex.clone(),
        label: sh.cfg.nickname.clone(),
    };
    if crate::localswitch::remember(&mut sh.cfg.local_relay_wall_hidden, &pop.handle, !show) {
        save_config(&mut sh);
    }
    sh.local.wall_busy = true;
    render_local(ui, &sh);
    let tx = sh.msg_tx.clone();
    sh.rt.spawn(async move {
        let result = gawk_engine::localrelay::wall_command(&target, show).await;
        let _ = tx.send(ShellMsg::WallDone { show, result });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    fn pop_offer() -> gawk_engine::localrelay::Offer {
        gawk_engine::localrelay::Offer {
            handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab".into(),
            name: "Assembly 2026".into(),
            validity: std::time::Duration::from_secs(3600),
            candidates: vec![gawk_engine::localrelay::Candidate {
                url: "https://127.0.0.1:9".into(),
                hashes: vec![[7; 32]],
            }],
        }
    }

    fn pop_switch() -> gawk_engine::localrelay::Switch {
        gawk_engine::localrelay::Switch {
            handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab".into(),
            name: "Assembly 2026".into(),
            url: "https://127.0.0.1:9".into(),
            hashes: vec![[7; 32]],
            rtt_ms: 2,
        }
    }

    // R74 PP14 (docs/76 item 43.3, §7.3): a candidate that answered on the
    // Ready page shows the chip, and the next Go live publishes on the PoP
    // and says so; the home fleet's publish secret never goes there.
    #[test]
    fn a_switch_found_on_ready_shows_the_chip_and_the_broadcast_goes_there() {
        let ui = window();
        let (shell, _) = test_shell();
        shell.borrow_mut().cfg.publish_secret = "home-only".into();
        let now = std::time::Instant::now();
        assert!(matches!(
            shell.borrow_mut().local.on_offer(pop_offer(), false, now),
            crate::localswitch::OfferStep::Probe(_)
        ));
        handle_message(
            &ui,
            &shell,
            ShellMsg::Switched {
                found: Some(pop_switch()),
            },
        );
        assert_eq!(ui.get_local_relay_chip(), "Assembly 2026 · local relay");
        assert_eq!(ui.get_local_relay_home(), "gawk.ioio.fi");

        let target = start_on_held(&ui, &shell);
        assert_eq!(ui.get_upload_host(), "127.0.0.1:9");
        assert_eq!(ui.get_local_relay_chip(), "", "no chip while live");
        assert_eq!(
            ui.get_local_relay_line(),
            "Live on Assembly 2026's local relay"
        );
        let sh = shell.borrow();
        assert_eq!(sh.target_key, config::server_key("https://127.0.0.1:9"));
        assert_eq!(sh.local.live_on.as_ref().map(|s| s.rtt_ms), Some(2));
        assert_eq!(target.pins, vec![[7; 32]]);
        assert!(!target.follow_offers, "no lr=1 to the PoP");
        assert_eq!(target_publish_secret(&sh.cfg, &target), "");
        let home = sh.local.target(
            &sh.cfg.resolve_relay_url(),
            vec![],
            &[],
            now + std::time::Duration::from_secs(7200),
        );
        assert!(home.follow_offers, "lr=1 to home");
        assert_eq!(target_publish_secret(&sh.cfg, &home), "home-only");
    }

    /// What `start_broadcast` does with the target once the platform has
    /// prepared (the test platform never does).
    fn start_on_held(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) -> crate::localswitch::Target {
        let mut sh = shell.borrow_mut();
        sh.state = UiState::Starting;
        let wall_hidden = sh.cfg.local_relay_wall_hidden.clone();
        let target = sh.local.target(
            &sh.cfg.resolve_relay_url(),
            sh.cfg.resolve_cert_hashes(),
            &wall_hidden,
            std::time::Instant::now(),
        );
        let key = config::server_key(&target.relay_url);
        adopt_target(ui, &mut sh, &target, key, "c0ffee");
        target
    }

    // docs/76 item 43.6, OD18: "Use gawk.ioio.fi instead" sends the next
    // broadcast home and holds for that broadcast only. Nothing is stored,
    // and once it has ended the PoP's next offer is followed again.
    #[test]
    fn the_chips_opt_out_is_never_stored_and_lasts_one_broadcast() {
        let ui = window();
        let (shell, _) = test_shell();
        wire_callbacks(&ui, &shell);
        let now = std::time::Instant::now();
        shell.borrow_mut().local.on_offer(pop_offer(), false, now);
        handle_message(
            &ui,
            &shell,
            ShellMsg::Switched {
                found: Some(pop_switch()),
            },
        );
        ui.invoke_local_relay_opt_out();
        assert_eq!(ui.get_local_relay_chip(), "");
        {
            let sh = shell.borrow();
            let stored = serde_json::to_string(&sh.cfg).unwrap();
            assert!(!stored.contains("localRelayOptOuts"), "{stored}");
            assert!(!stored.contains(&pop_switch().handle), "{stored}");
            assert_eq!(
                sh.local
                    .target(&sh.cfg.resolve_relay_url(), vec![], &[], now)
                    .pop,
                None
            );
        }
        // The broadcast goes live on home, where the offer is ignored, and
        // ends.
        shell.borrow_mut().state = UiState::Live;
        assert_eq!(
            shell.borrow_mut().local.on_offer(pop_offer(), true, now),
            crate::localswitch::OfferStep::Ignore
        );
        end_broadcast(&ui, &shell, None);
        assert!(matches!(
            shell.borrow_mut().local.on_offer(pop_offer(), false, now),
            crate::localswitch::OfferStep::Probe(_)
        ));
    }

    // docs/76 item 34: on a PoP with a wall, the live line offers Hide,
    // and after the PoP's 0x18 says hidden, Show.
    #[test]
    fn the_wall_line_follows_the_pops_info() {
        let ui = window();
        let (shell, _) = test_shell();
        let now = std::time::Instant::now();
        shell.borrow_mut().local.on_offer(pop_offer(), false, now);
        handle_message(
            &ui,
            &shell,
            ShellMsg::Switched {
                found: Some(pop_switch()),
            },
        );
        start_on_held(&ui, &shell);
        let info = |on_wall| gawk_engine::localrelay::LocalRelay {
            linked: true,
            on_wall,
            name: Some("Assembly 2026".into()),
            home_origin: "https://gawk.ioio.fi".into(),
            wall_code: "assembly-2026".into(),
        };
        handle_engine_event(&ui, &shell, EngineEvent::LocalRelay(info(true)));
        assert_eq!(ui.get_wall_state(), 1);
        handle_engine_event(&ui, &shell, EngineEvent::LocalRelay(info(false)));
        assert_eq!(ui.get_wall_state(), 2);
    }
}
