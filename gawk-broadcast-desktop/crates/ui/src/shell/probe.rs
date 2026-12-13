//! The header's relay probe (docs/64 D1) and the Edit server page's Test
//! connection.

use super::*;

/// The header probe's state: what was found for which relay, and when to
/// look again.
#[derive(Debug, Default)]
pub(super) struct ProbeState {
    pub(super) url: String,
    pub(super) result: Option<ProbeResult>,
    pub(super) in_flight: bool,
    pub(super) next_at: Option<std::time::Instant>,
}

/// How often the header looks at the relay again while idle.
pub(super) const PROBE_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

/// What the probe found, as a server row's note.
pub(super) fn probe_note(probe: &ProbeState) -> String {
    match &probe.result {
        Some(ProbeResult::Ok { rtt_ms, .. }) => format!("{rtt_ms} ms"),
        Some(ProbeResult::Failed) => "Can't reach".into(),
        None => String::new(),
    }
}

/// Whether the header's probe should run now.
pub(super) fn probe_due(p: &ProbeState, now: std::time::Instant) -> bool {
    !p.in_flight && p.next_at.is_none_or(|t| t <= now)
}

/// Probes the selected relay in the background (docs/64 D1).
pub(super) fn run_probe(ui: &MainWindow, sh: &mut Shell) {
    let url = sh.cfg.resolve_relay_url();
    if url != sh.probe.url {
        sh.probe.url = url.clone();
        sh.probe.result = None;
        render_probe(ui, sh);
    }
    sh.probe.in_flight = true;
    let origin = sh.cfg.resolve_origin();
    let pins = sh.cfg.resolve_cert_hashes();
    let tx = sh.msg_tx.clone();
    sh.rt.spawn(async move {
        // R74 (docs/76 item 43.7): this app follows offers, so its /echo to
        // the selected server says so with lr=1.
        let result = gawk_engine::probe::probe_home(&url, &origin, false, &pins, true).await;
        let _ = tx.send(ShellMsg::Probed { url, result });
    });
}

/// The selected server changed, or Try again was pressed: back to
/// "Checking…", and a probe as soon as nothing else is in flight.
pub(super) fn restart_probe(ui: &MainWindow, sh: &mut Shell) {
    sh.probe.url = sh.cfg.resolve_relay_url();
    sh.probe.result = None;
    sh.probe.next_at = None;
    render_probe(ui, sh);
    if sh.state == UiState::Idle && !sh.probe.in_flight {
        run_probe(ui, sh);
    }
}

/// The header's status line, the unreachable banner's host and the server
/// list's note, from the probe.
pub(super) fn render_probe(ui: &MainWindow, sh: &Shell) {
    let (state, rtt) = match &sh.probe.result {
        None => (0, String::new()),
        Some(ProbeResult::Ok { rtt_ms, .. }) => (1, format!("{rtt_ms} ms")),
        Some(ProbeResult::Failed) => (2, String::new()),
    };
    ui.set_probe_state(state);
    ui.set_probe_rtt(rtt.into());
    ui.set_probe_host(host_of(&sh.cfg.resolve_relay_url()).into());
    seed_server_list(ui, &sh.cfg, &probe_note(&sh.probe));
    render_screening(ui, sh);
}

/// Whether the selected server's row in Settings is marked "Content
/// screening" (R40, docs/71 D13): its probe said it screens, or this
/// broadcast's publish session did. Only ever a mark that it does: nothing
/// says a server doesn't. Never a gate either: nothing waits on it and
/// nothing is refused for it.
pub(super) fn server_screens(probe: &ProbeState, session_screens: bool) -> bool {
    session_screens || matches!(probe.result, Some(ProbeResult::Ok { screens: true, .. }))
}

pub(super) fn render_screening(ui: &MainWindow, sh: &Shell) {
    ui.set_server_screens(server_screens(&sh.probe, sh.session_screens));
}

/// The relay the Edit server page's Test connection dials: the edited
/// profile's (empty until it has an address), or the pinned default's.
/// The pins Test connection dials the edited server with (R74): the
/// profile's own, none for the default fleet.
pub(super) fn edit_cert_hashes(cfg: &Config, edit: &str) -> Vec<gawk_engine::transport::CertHash> {
    custom_profiles(cfg)
        .into_iter()
        .find(|p| p.name == edit)
        .map(|p| gawk_engine::transport::cert_hashes_from_hex(&p.cert_hashes))
        .unwrap_or_default()
}

pub(super) fn edit_relay_url(cfg: &Config, edit: &str) -> String {
    match custom_profiles(cfg).into_iter().find(|p| p.name == edit) {
        Some(p) if p.url.trim().is_empty() => String::new(),
        Some(p) => config::resolve_relay_url(&p.url),
        None => config::resolve_relay_url(""),
    }
}

/// Test connection's result belongs to the address it tested: an edit that
/// moves the address clears it — and re-enables the button a test still
/// running had disabled, since that test's late answer is then discarded as
/// stale (review of #423).
pub(super) fn clear_test_if_moved(ui: &MainWindow, before: &str, after: &str) {
    if before != after {
        ui.set_test_state(0);
        ui.set_test_result("".into());
    }
}

/// Test connection's line: (2 reachable | 3 can't reach, the sentence). The
/// relay's own name is its operator's claim, so it is quoted beside the
/// facts, never in place of the address (docs/40 F6).
pub(super) fn test_result_text(r: &ProbeResult) -> (i32, String) {
    match r {
        ProbeResult::Ok {
            rtt_ms,
            name: Some(n),
            ..
        } => (2, format!("Reachable · {rtt_ms} ms · calls itself “{n}”")),
        ProbeResult::Ok {
            rtt_ms, name: None, ..
        } => (2, format!("Reachable · {rtt_ms} ms")),
        ProbeResult::Failed => (
            3,
            "Can't reach this server. Check the address, and that UDP to its port isn't blocked."
                .into(),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // Test connection probes the edited server with its own pins; the
    // default and an unpinned server have none.
    #[test]
    fn the_edited_servers_pins_are_what_test_connection_uses() {
        let mut cfg = friend_cfg();
        cfg.add_server_pinned("LAN", "https://192.168.1.20:4433", &[H1]);
        assert_eq!(edit_cert_hashes(&cfg, "LAN"), vec![[0xa1; 32]]);
        assert!(edit_cert_hashes(&cfg, "Friend").is_empty());
        assert!(edit_cert_hashes(&cfg, DEFAULT_SERVER_NAME).is_empty());
    }

    // docs/64 D15: the selected server's row carries the probe's finding;
    // the others carry their address alone.
    #[test]
    fn the_selected_servers_row_carries_the_probe() {
        let mut cfg = cfg_with_two_customs();
        cfg.selected_server = "Juho's homelab".into();
        let urls = server_urls(&cfg, "41 ms");
        assert!(!urls[0].contains("41 ms"));
        assert!(urls[1].ends_with(" · 41 ms"), "{}", urls[1]);
        assert!(!urls[2].contains("41 ms"));
        let mut probe = ProbeState::default();
        assert_eq!(probe_note(&probe), "");
        probe.result = Some(ProbeResult::Failed);
        assert_eq!(probe_note(&probe), "Can't reach");
        probe.result = Some(ProbeResult::Ok {
            rtt_ms: 24,
            name: None,
            screens: false,
            local: None,
            offer: None,
        });
        assert_eq!(probe_note(&probe), "24 ms");
    }

    // R40 (docs/71 D13): the selected server is marked as screening from
    // its probe or from the publish session, and from nothing else.
    #[test]
    fn the_screening_mark_follows_the_probe_and_the_session() {
        let mut probe = ProbeState::default();
        assert!(!server_screens(&probe, false), "nothing known");
        assert!(server_screens(&probe, true), "the session said so");
        probe.result = Some(ProbeResult::Ok {
            rtt_ms: 24,
            name: None,
            screens: true,
            local: None,
            offer: None,
        });
        assert!(server_screens(&probe, false), "the probe said so");
        probe.result = Some(ProbeResult::Ok {
            rtt_ms: 24,
            name: None,
            screens: false,
            local: None,
            offer: None,
        });
        assert!(!server_screens(&probe, false));
        probe.result = Some(ProbeResult::Failed);
        assert!(!server_screens(&probe, false));
    }

    // docs/64 D1: the probe runs at once when nothing is known, again
    // after its interval, and never twice at a time.
    #[test]
    fn the_probe_runs_when_due_and_one_at_a_time() {
        let now = std::time::Instant::now();
        let mut p = ProbeState::default();
        assert!(probe_due(&p, now), "nothing known: at once");
        p.in_flight = true;
        assert!(!probe_due(&p, now), "one at a time");
        p.in_flight = false;
        p.next_at = Some(now + PROBE_INTERVAL);
        assert!(!probe_due(&p, now));
        assert!(probe_due(&p, now + PROBE_INTERVAL));
    }

    // docs/64 D15: Test connection dials the EDITED server — the default's
    // pinned address, a custom one's own, nothing for one without an
    // address — and quotes the relay's name beside the facts.
    #[test]
    fn test_connection_dials_the_edited_server_and_says_what_it_found() {
        let mut cfg = cfg_with_two_customs();
        cfg.selected_server = "Juho's homelab".into();
        assert_eq!(
            edit_relay_url(&cfg, DEFAULT_SERVER_NAME),
            config::resolve_relay_url("")
        );
        assert_eq!(
            edit_relay_url(&cfg, "  "),
            config::resolve_relay_url("https://other.example:4433")
        );
        let blank = cfg.add_custom_server();
        assert_eq!(edit_relay_url(&cfg, &blank), "");

        assert_eq!(
            test_result_text(&ProbeResult::Ok {
                rtt_ms: 41,
                name: Some("Homelab relay".into()),
                screens: false,
                local: None,
                offer: None,
            }),
            (2, "Reachable · 41 ms · calls itself “Homelab relay”".into())
        );
        assert_eq!(
            test_result_text(&ProbeResult::Ok {
                rtt_ms: 41,
                name: None,
                screens: true,
                local: None,
                offer: None,
            }),
            (2, "Reachable · 41 ms".into())
        );
        assert_eq!(test_result_text(&ProbeResult::Failed).0, 3);
    }

    // docs/64 D15: Edit writes to the server it shows — which need not be
    // the selected one — and a rename follows the selection only when it
    // renames the selected server.
    #[test]
    fn edit_never_switches_servers() {
        let ui = window();
        let mut cfg = cfg_with_two_customs();
        cfg.selected_server = DEFAULT_SERVER_NAME.into();
        seed_settings(&ui, &cfg);
        seed_edit_fields(&ui, &cfg, "Juho's homelab");
        assert!(ui.get_server_is_custom());
        ui.set_set_server_name("Homelab".into());
        ui.set_set_secret("s3cret".into());
        let edited = read_settings(&ui, &mut cfg, "Juho's homelab");
        assert_eq!(edited, "Homelab");
        assert_eq!(
            cfg.selected_server, DEFAULT_SERVER_NAME,
            "still the default"
        );
        let p = cfg.servers.iter().find(|p| p.name == "Homelab").unwrap();
        assert_eq!(p.publish_secret, "s3cret");

        // The default's page shows the default's own secret.
        cfg.set_default_secret("official");
        cfg.selected_server = "Homelab".into();
        seed_edit_fields(&ui, &cfg, DEFAULT_SERVER_NAME);
        assert!(!ui.get_server_is_custom());
        assert_eq!(ui.get_set_secret(), "official");
    }
}
