//! The Settings card and the server list: seeding the window from the
//! config, reading it back, and the Ready page's derived lines.

use super::*;

/// The custom (non-default) profiles, in stored order — the combo box lists
/// them after the pinned default at index 0. The default's credentials-only
/// record is not a listed server; its secret shows in the secret field when
/// the default is selected.
pub(super) fn custom_profiles(cfg: &Config) -> Vec<&ServerProfile> {
    cfg.servers
        .iter()
        .filter(|p| p.name != DEFAULT_SERVER_NAME)
        .collect()
}

pub(super) fn server_labels(cfg: &Config) -> Vec<SharedString> {
    let mut labels = vec![SharedString::from("Official server")];
    for p in custom_profiles(cfg) {
        let name = p.name.trim();
        let url = p.url.trim();
        labels.push(
            if name.is_empty() && url.is_empty() {
                "(new server)".to_string()
            } else if name.is_empty() {
                url.to_string()
            } else {
                name.to_string()
            }
            .into(),
        );
    }
    labels
}

/// The detail line under each server in Settings: its relay address, and
/// for the selected one what the header's probe found ("24 ms", "Can't
/// reach", docs/64 D15). `probe_note` is empty while unknown.
pub(super) fn server_urls(cfg: &Config, probe_note: &str) -> Vec<SharedString> {
    let selected = selected_combo_index(cfg) as usize;
    let mut urls = vec![gawk_engine::defaults::RELAY_URL.to_string()];
    for p in custom_profiles(cfg) {
        urls.push(if p.url.trim().is_empty() {
            "No address yet".to_string()
        } else {
            p.url.trim().to_string()
        });
    }
    urls.into_iter()
        .enumerate()
        .map(|(i, u)| {
            if i == selected && !probe_note.is_empty() {
                format!("{u} · {probe_note}").into()
            } else {
                u.into()
            }
        })
        .collect()
}

/// The combo index of the selected server (0 = default; unknown names fall
/// back to the default, matching `Config::selected_profile`).
pub(super) fn selected_combo_index(cfg: &Config) -> i32 {
    custom_profiles(cfg)
        .iter()
        .position(|p| p.name == cfg.selected_server)
        .map_or(0, |i| (i + 1) as i32)
}

/// The profile name a combo index selects ("default" = the pinned default).
pub(super) fn combo_index_to_name(cfg: &Config, index: i32) -> String {
    if index <= 0 {
        return DEFAULT_SERVER_NAME.to_string();
    }
    custom_profiles(cfg)
        .get((index - 1) as usize)
        .map(|p| p.name.clone())
        .unwrap_or_else(|| DEFAULT_SERVER_NAME.to_string())
}

/// Seeds the Settings server list from the config: labels, addresses, the
/// selection. Called on load and whenever the selection or the list changes.
pub(super) fn seed_server_list(ui: &MainWindow, cfg: &Config, probe_note: &str) {
    ui.set_server_labels(ModelRc::new(VecModel::from(server_labels(cfg))));
    ui.set_server_urls(ModelRc::new(VecModel::from(server_urls(cfg, probe_note))));
    ui.set_set_server(selected_combo_index(cfg));
    ui.set_default_relay(gawk_engine::defaults::RELAY_URL.into());
}

/// Seeds the Edit server page from the profile it edits (docs/64 D15) —
/// `edit` is a profile name or the reserved default name — NOT on every
/// keystroke (rewriting a field's text mid-edit moves the caret).
pub(super) fn seed_edit_fields(ui: &MainWindow, cfg: &Config, edit: &str) {
    match custom_profiles(cfg).into_iter().find(|p| p.name == edit) {
        Some(p) => {
            ui.set_server_is_custom(true);
            ui.set_set_server_name(p.name.clone().into());
            ui.set_set_relay(p.url.clone().into());
            ui.set_set_secret(p.publish_secret.clone().into());
        }
        None => {
            ui.set_server_is_custom(false);
            ui.set_set_server_name("".into());
            ui.set_set_relay("".into());
            ui.set_set_secret(cfg.default_secret().into());
        }
    }
    ui.set_test_state(0);
    ui.set_test_result("".into());
}

pub(super) fn seed_settings(ui: &MainWindow, cfg: &Config) {
    seed_server_list(ui, cfg, "");
    // The shell's `edit_server` starts at the default: the page's fields
    // must say the same, or the first unrelated settings edit would write
    // the selected server's fields into the default's slot.
    seed_edit_fields(ui, cfg, DEFAULT_SERVER_NAME);
    show_nickname(ui, cfg);
    ui.set_picker_view(picker_view_tab(&cfg.picker_view));
    ui.set_set_app_url(cfg.app_url.clone().into());
    ui.set_set_telemetry(cfg.telemetry_url.clone().into());
    ui.set_set_update_check(!cfg.disable_update_check);
    ui.set_set_bitrate(if cfg.bitrate_bps == 0 {
        SharedString::new()
    } else {
        format!("{}", cfg.bitrate_bps as f64 / 1e6).into()
    });
    ui.set_set_resolution(match (cfg.width, cfg.height) {
        (2560, 1440) => 0,
        (0, 0) | (1920, 1080) => 1,
        (1280, 720) => 2,
        (854, 480) => 3,
        // Any other stored size is a custom one; show it in the fields.
        _ => 4,
    });
    if ui.get_set_resolution() == 4 {
        ui.set_set_custom_width(format!("{}", cfg.width).into());
        ui.set_set_custom_height(format!("{}", cfg.height).into());
    }
    ui.set_set_framerate(match cfg.fps {
        120 => 0,
        30 => 2,
        5 => 3,
        _ => 1,
    });
    seed_delivery(ui, cfg);
    ui.set_bitrate_smoothing_labels(choice_labels(&BITRATE_SMOOTHING));
    ui.set_set_bitrate_smoothing(choice_index(&BITRATE_SMOOTHING, cfg.encoder_cpb_ms));
    ui.set_quality_limit_labels(choice_labels(&QUALITY_LIMIT));
    ui.set_set_quality_limit(choice_index(&QUALITY_LIMIT, cfg.encoder_min_qp));
    refresh_ready(ui, cfg, false);
}

/// The Quality page's Bitrate smoothing choices (Linux): `encoderCpbMs` and its
/// label. A shorter buffer smooths more; the last is the shortest
/// `vah264enc` takes.
const BITRATE_SMOOTHING: [(u32, &str); 4] = [
    (0, "Default"),
    (1000, "Light"),
    (750, "Medium"),
    (500, "Strong"),
];

/// The Quality page's Quality limit choices (Linux): `encoderMinQp` and its
/// label. Starting points for testing on real broadcasts, not measured.
const QUALITY_LIMIT: [(u32, &str); 4] = [
    (0, "Default"),
    (20, "Light"),
    (24, "Medium"),
    (28, "Strong"),
];

fn choice_labels(choices: &[(u32, &str)]) -> ModelRc<SharedString> {
    ModelRc::new(VecModel::from(
        choices
            .iter()
            .map(|(_, label)| SharedString::from(*label))
            .collect::<Vec<_>>(),
    ))
}

/// -1 for a hand-edited value: the control then selects nothing.
fn choice_index(choices: &[(u32, &str)], value: u32) -> i32 {
    choices
        .iter()
        .position(|(v, _)| *v == value)
        .map_or(-1, |i| i as i32)
}

/// `None` when nothing is selected, which keeps a hand-edited value.
fn choice_at(choices: &[(u32, &str)], index: i32) -> Option<u32> {
    let i = usize::try_from(index).ok()?;
    choices.get(i).map(|(v, _)| *v)
}

/// The Quality page's Delivery control (R73, docs/75 §6): the engine's copy
/// and the stored choice, blank showing the engine's default.
pub(super) fn seed_delivery(ui: &MainWindow, cfg: &Config) {
    let strings = |f: fn(Delivery) -> &'static str| -> ModelRc<SharedString> {
        ModelRc::new(VecModel::from(
            Delivery::ALL
                .iter()
                .map(|d| SharedString::from(f(*d)))
                .collect::<Vec<_>>(),
        ))
    };
    ui.set_delivery_title(DELIVERY_LABEL.into());
    ui.set_delivery_labels(strings(Delivery::label));
    ui.set_delivery_hints(strings(Delivery::hint));
    ui.set_set_delivery(delivery_index(cfg.resolve_uplink_delivery()));
}

pub(super) fn delivery_index(d: Delivery) -> i32 {
    Delivery::ALL.iter().position(|x| *x == d).unwrap_or(0) as i32
}

/// The Delivery a control index stands for; out of range is the default.
pub(super) fn delivery_at(i: i32) -> Delivery {
    usize::try_from(i)
        .ok()
        .and_then(|i| Delivery::ALL.get(i).copied())
        .unwrap_or_default()
}

/// Stores the Delivery the page shows. Blank stays blank while the page
/// shows the default, so the engine's default (and its RU7 flip) keeps
/// applying to anyone who never chose; a choice is stored as its word.
pub(super) fn store_delivery(cfg: &mut Config, chosen: Delivery) {
    if cfg.uplink_delivery.trim().is_empty() && chosen == Delivery::default() {
        return;
    }
    cfg.uplink_delivery = chosen.as_str().to_owned();
}

/// Reads the settings widgets back into the config: verbatim including
/// blanks — blank means "follow the default", and baking today's default in
/// would pin this user to it forever. The server fields land in the profile
/// the Edit server page shows, `edit` (docs/64 D15), which need not be the
/// selected one; the legacy flat relay/secret pair stays retired after
/// migration. Returns the edited profile's name after any rename.
pub(super) fn read_settings(ui: &MainWindow, cfg: &mut Config, edit: &str) -> String {
    let secret = ui.get_set_secret().trim().to_string();
    let mut edited = edit.to_string();
    let is_custom = custom_profiles(cfg).iter().any(|p| p.name == edit);
    if is_custom {
        // A rename follows the Linux UpdateCustomServer rule: an empty,
        // reserved, or already-taken new name keeps the old one — the name
        // is the selection key, so a collision would make two profiles
        // indistinguishable. The selection follows the rename.
        let new_name = ui.get_set_server_name().trim().to_string();
        let rename = !new_name.is_empty() && new_name != edit && !cfg.profile_name_taken(&new_name);
        let p = cfg
            .servers
            .iter_mut()
            .find(|p| p.name == edit)
            .expect("edited profile exists");
        if rename {
            p.name = new_name.clone();
        }
        let url = ui.get_set_relay().trim().to_string();
        // R74: pins belong to the address they were published for; a
        // profile moved to another origin trusts the system store again.
        if config::relay_origin(&url) != config::relay_origin(&p.url) {
            p.cert_hashes.clear();
        }
        p.url = url;
        p.publish_secret = secret;
        if rename {
            if cfg.selected_server == edit {
                cfg.selected_server = new_name.clone();
            }
            edited = new_name;
        }
    } else {
        // The default: the secret edits its credentials-only record (F4 —
        // identity fixed, credential slot editable), keyed to the URL it is
        // saved against (F9). An empty secret removes the record.
        cfg.set_default_secret(&secret);
    }
    // The room itself is chosen by explicit actions (the room sheet), not
    // read back from a field here.
    cfg.nickname = ui.get_room_nickname().trim().to_string();
    cfg.app_url = ui.get_set_app_url().trim().to_string();
    cfg.telemetry_url = ui.get_set_telemetry().trim().to_string();
    cfg.disable_update_check = !ui.get_set_update_check();
    cfg.bitrate_bps = parse_bitrate_mbps(ui.get_set_bitrate().as_str());
    (cfg.width, cfg.height) = match ui.get_set_resolution() {
        0 => (2560, 1440),
        2 => (1280, 720),
        3 => (854, 480),
        4 => parse_custom_resolution(
            ui.get_set_custom_width().as_str(),
            ui.get_set_custom_height().as_str(),
        ),
        _ => (0, 0), // the default rung stays a blank, not a number
    };
    cfg.fps = match ui.get_set_framerate() {
        0 => 120,
        2 => 30,
        3 => 5,
        _ => 0,
    };
    store_delivery(cfg, delivery_at(ui.get_set_delivery()));
    if let Some(ms) = choice_at(&BITRATE_SMOOTHING, ui.get_set_bitrate_smoothing()) {
        cfg.encoder_cpb_ms = ms;
    }
    if let Some(qp) = choice_at(&QUALITY_LIMIT, ui.get_set_quality_limit()) {
        cfg.encoder_min_qp = qp;
    }
    edited
}

/// The custom-resolution parser: both fields must parse to positive
/// integers or the pair falls back to the default rung (0, 0) — a half-
/// typed size must not persist as a mangled rung. Values clamp into
/// [128, 3840] × [128, 2160] (4K is the ceiling) and floor to even (NV12
/// needs even dimensions). The result is a bounding box: the encode
/// resolution is the source aspect fitted inside it (docs/38 D11).
/// Help for the "dropping some video" line (docs/57 D7): the README
/// section with the remedies, in D7's order.
pub(super) const NETWORK_HELP_URL: &str = "https://github.com/Tuhis/gawk/blob/main/gawk-broadcast-desktop/README.md#broadcasting-over-wi-fi-on-a-mac";

/// The uplink warning line: names the active bitrate so the remedy (lower
/// it) is one thought away.
pub(super) fn uplink_warning_text(bitrate_bps: u32) -> String {
    format!(
        "Your upload can't keep up with the stream, so people watching may see frozen or \
         delayed video. Lower the upload cap (now {:.0} Mbps), or free up upload bandwidth.",
        f64::from(bitrate_bps) / 1e6
    )
}

pub(super) fn parse_custom_resolution(w: &str, h: &str) -> (u32, u32) {
    let dim = |s: &str, max: u32| -> Option<u32> {
        match s.trim().parse::<u32>() {
            Ok(v) if v > 0 => Some((v.clamp(128, max)) & !1),
            _ => None,
        }
    };
    match (dim(w, 3840), dim(h, 2160)) {
        (Some(w), Some(h)) => (w, h),
        _ => (0, 0),
    }
}

/// Blank/unparseable/≤0 ⇒ 0 (= the default); otherwise clamped to
/// [1, 100] Mbps. Comma decimals accepted (the Linux GUI's parser).
pub(super) fn parse_bitrate_mbps(s: &str) -> u32 {
    let s = s.trim().replace(',', ".");
    if s.is_empty() {
        return 0;
    }
    match s.parse::<f64>() {
        Ok(v) if v > 0.0 => (v.clamp(1.0, 100.0) * 1e6) as u32,
        _ => 0,
    }
}

/// Mbps for display: "12", "2.5".
pub(super) fn fmt_mbps(bps: u32) -> String {
    let mbps = f64::from(bps) / 1e6;
    if (mbps - mbps.round()).abs() < 0.05 {
        format!("{:.0}", mbps)
    } else {
        format!("{:.1}", mbps)
    }
}

/// The Ready page's Quality row (docs/60 D4): what the next broadcast sends.
pub(super) fn quality_line(cfg: &Config) -> String {
    let (title, detail) = quality_rows(cfg);
    format!("{title} · {detail}")
}

/// The Paused page's Quality row (docs/64 D9), in Live's shape: what the
/// next start sends ("1080p · 60 fps"), then its cap ("up to 12 Mbps").
pub(super) fn quality_rows(cfg: &Config) -> (String, String) {
    let (w, h, fps, bps) = cfg.resolve_rung();
    let size = match (w, h) {
        (2560, 1440) => "1440p".to_string(),
        (1920, 1080) => "1080p".to_string(),
        (1280, 720) => "720p".to_string(),
        (854, 480) => "480p".to_string(),
        (w, h) => format!("up to {w}×{h}"),
    };
    (
        format!("{size} · {fps} fps"),
        format!("up to {} Mbps", fmt_mbps(bps)),
    )
}

/// Live's Quality row: what is actually encoded (the aspect-fitted size,
/// docs/38 D11), then the encoder and the cap.
pub(super) fn live_quality_rows(height: u32, fps: u32, bps: u32) -> (String, String) {
    (
        format!("{height}p · {fps} fps"),
        // The cascade accepts hardware encoders only (docs/38 G3).
        format!("H.264 hardware · up to {} Mbps", fmt_mbps(bps)),
    )
}

/// The host of a URL, for display: `https://gawk.ioio.fi/x` → `gawk.ioio.fi`.
pub(super) fn host_of(url: &str) -> String {
    let rest = url.trim().split_once("://").map_or(url.trim(), |(_, r)| r);
    rest.split(['/', '?', '#']).next().unwrap_or("").to_string()
}

/// The non-default server strip (docs/64 D3): `None` on the pinned default,
/// else the server's name (its address when unnamed) and its host.
pub(super) fn server_strip(cfg: &Config) -> Option<(String, String)> {
    let p = cfg.selected_profile()?;
    let host = host_of(&p.url);
    let name = if p.name.trim().is_empty() {
        host.clone()
    } else {
        p.name.trim().to_string()
    };
    Some((name, host))
}

/// The strip's disclosure line (docs/40 D16): shown while this broadcast's
/// diagnostics go to the non-default server's operator.
pub(super) const FOREIGN_DIAGNOSTICS_NOTE: &str =
    "Diagnostics from this broadcast go to this server's operator.";

/// The Ready page's derived lines: quality, server, the pending room and
/// "Your rooms".
pub(super) fn refresh_ready(ui: &MainWindow, cfg: &Config, pending_create: bool) {
    ui.set_quality_line(quality_line(cfg).into());
    let (title, detail) = quality_rows(cfg);
    ui.set_quality_title(title.into());
    ui.set_quality_detail(detail.into());
    match server_strip(cfg) {
        Some((name, host)) => {
            ui.set_server_custom(true);
            ui.set_server_name(name.into());
            ui.set_server_host(host.into());
        }
        None => ui.set_server_custom(false),
    }
    let (label, detail) = pending_room_view(cfg, pending_create);
    ui.set_room_pending(label.into());
    ui.set_room_pending_detail(detail.into());
    ui.set_recent_rooms(ModelRc::new(VecModel::from(recent_rows(cfg, now_unix()))));
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // Pins belong to the address they were published for: moving a
    // profile to another origin drops them, a rename keeps them.
    #[test]
    fn editing_a_pinned_servers_address_drops_its_pins() {
        let ui = window();
        let mut cfg = Config::default();
        cfg.add_server_pinned("LAN", "https://192.168.1.20:4433", &[H1]);
        seed_edit_fields(&ui, &cfg, "LAN");
        ui.set_set_server_name("Party".into());
        let edited = read_settings(&ui, &mut cfg, "LAN");
        assert_eq!(edited, "Party");
        assert_eq!(cfg.servers[0].cert_hashes, vec![H1.to_string()]);

        ui.set_set_relay("https://192.168.1.20:4433/".into());
        read_settings(&ui, &mut cfg, "Party");
        assert_eq!(
            cfg.servers[0].cert_hashes,
            vec![H1.to_string()],
            "same origin"
        );

        ui.set_set_relay("https://192.168.1.21:4433".into());
        read_settings(&ui, &mut cfg, "Party");
        assert!(cfg.servers[0].cert_hashes.is_empty());
    }

    #[test]
    fn bitrate_parser_matches_the_linux_gui() {
        assert_eq!(parse_bitrate_mbps(""), 0);
        assert_eq!(parse_bitrate_mbps("  "), 0);
        assert_eq!(parse_bitrate_mbps("junk"), 0);
        assert_eq!(parse_bitrate_mbps("-4"), 0);
        assert_eq!(parse_bitrate_mbps("16"), 16_000_000);
        assert_eq!(parse_bitrate_mbps("2,5"), 2_500_000);
        assert_eq!(parse_bitrate_mbps("0.5"), 1_000_000); // clamped up
        assert_eq!(parse_bitrate_mbps("400"), 100_000_000); // clamped down
    }

    #[test]
    fn custom_resolution_clamps_to_4k_and_falls_back_when_half_typed() {
        assert_eq!(parse_custom_resolution("2560", "1080"), (2560, 1080));
        // The 4K ceiling, per axis.
        assert_eq!(parse_custom_resolution("7680", "4320"), (3840, 2160));
        // Odd sizes floor to even (NV12), tiny sizes clamp up.
        assert_eq!(parse_custom_resolution("1281", "721"), (1280, 720));
        assert_eq!(parse_custom_resolution("16", "16"), (128, 128));
        // Half-typed or junk: fall back to the default rung, never persist
        // a mangled pair.
        assert_eq!(parse_custom_resolution("1920", ""), (0, 0));
        assert_eq!(parse_custom_resolution("", ""), (0, 0));
        assert_eq!(parse_custom_resolution("abc", "720"), (0, 0));
        assert_eq!(parse_custom_resolution("0", "720"), (0, 0));
    }

    // R37 SP9: the combo mapping — index 0 is the pinned default, customs
    // follow in stored order, and the default's credentials-only record is
    // never a listed server.
    #[test]
    fn server_combo_mapping_round_trips() {
        let mut cfg = cfg_with_two_customs();
        let labels = server_labels(&cfg);
        assert_eq!(labels.len(), 3, "default + 2 customs, no credential row");
        assert_eq!(labels[0], "Official server");
        let urls = server_urls(&cfg, "");
        assert_eq!(urls.len(), labels.len(), "one detail line per server");
        assert_eq!(urls[0], gawk_engine::defaults::RELAY_URL);
        assert_eq!(labels[1], "Juho's homelab");
        // A nameless profile is labelled by its URL, never a blank row.
        assert_eq!(labels[2], "https://other.example:4433");

        assert_eq!(selected_combo_index(&cfg), 0);
        cfg.selected_server = "Juho's homelab".into();
        assert_eq!(selected_combo_index(&cfg), 1);
        // Unknown selection degrades to the default.
        cfg.selected_server = "gone".into();
        assert_eq!(selected_combo_index(&cfg), 0);

        assert_eq!(combo_index_to_name(&cfg, 0), DEFAULT_SERVER_NAME);
        assert_eq!(combo_index_to_name(&cfg, 1), "Juho's homelab");
        assert_eq!(combo_index_to_name(&cfg, 2), "  ");
        // Out-of-range indices name the default, never a panic.
        assert_eq!(combo_index_to_name(&cfg, -1), DEFAULT_SERVER_NAME);
        assert_eq!(combo_index_to_name(&cfg, 99), DEFAULT_SERVER_NAME);
    }

    #[test]
    fn the_engine_dial_follows_the_selected_profile() {
        let mut cfg = cfg_with_two_customs();
        // Default selected: default URL, the credential record's secret.
        assert_eq!(cfg.resolve_relay_url(), gawk_engine::defaults::RELAY_URL);
        assert_eq!(cfg.resolve_publish_secret(), "default-secret");
        // Custom selected: that profile's URL and secret.
        cfg.selected_server = "Juho's homelab".into();
        assert_eq!(cfg.resolve_relay_url(), "https://relay.example:4433");
        assert_eq!(cfg.resolve_publish_secret(), "s1");
    }

    #[test]
    fn quality_line_names_the_next_broadcast() {
        let mut cfg = Config::default();
        assert_eq!(quality_line(&cfg), "1080p · 60 fps · up to 12 Mbps");
        cfg.width = 1280;
        cfg.height = 720;
        cfg.fps = 30;
        cfg.bitrate_bps = 2_500_000;
        assert_eq!(quality_line(&cfg), "720p · 30 fps · up to 2.5 Mbps");
        cfg.width = 3440;
        cfg.height = 1440;
        assert!(quality_line(&cfg).starts_with("up to 3440×1440 · "));
    }

    // docs/64 D3: the strip names a non-default server and its host, and
    // never renders on the pinned default.
    #[test]
    fn the_strip_names_a_non_default_server_and_nothing_else() {
        let mut cfg = cfg_with_two_customs();
        assert_eq!(server_strip(&cfg), None, "the default shows no strip");
        cfg.selected_server = "Juho's homelab".into();
        let (name, host) = server_strip(&cfg).unwrap();
        assert_eq!(name, "Juho's homelab");
        assert!(!host.is_empty() && !host.contains("://"), "{host}");
        // A nameless profile is named by its host.
        cfg.selected_server = "  ".into();
        assert_eq!(
            server_strip(&cfg),
            Some(("other.example:4433".into(), "other.example:4433".into()))
        );
        assert_eq!(host_of("https://gawk.ioio.fi/#/x"), "gawk.ioio.fi");
    }

    // Review of #423: a test still running when the relay address is edited
    // must not leave the button stuck on "Testing…" — its answer is for the
    // old address and is dropped, so the edit clears the test.
    #[test]
    fn editing_the_address_clears_a_test_of_the_old_one() {
        let ui = window();
        ui.set_test_state(1);
        clear_test_if_moved(&ui, "https://a.example:4433", "https://a.example:4433");
        assert_eq!(ui.get_test_state(), 1, "same address: the test runs on");
        clear_test_if_moved(&ui, "https://a.example:4433", "https://b.example:4433");
        assert_eq!(ui.get_test_state(), 0, "the button works again");
        ui.set_test_state(2);
        ui.set_test_result("Reachable · 24 ms".into());
        clear_test_if_moved(&ui, "https://b.example:4433", "https://c.example:4433");
        assert_eq!(
            (ui.get_test_state(), ui.get_test_result().as_str()),
            (0, "")
        );
    }

    // A launch with a custom server selected: the shell edits the default
    // until an Edit is clicked, so an unrelated settings change (a quality
    // click) must not carry the custom server's secret into the default's.
    #[test]
    fn a_settings_change_at_launch_leaves_the_default_secret_alone() {
        let ui = window();
        let mut cfg = cfg_with_two_customs();
        cfg.selected_server = "Juho's homelab".into();
        cfg.servers
            .iter_mut()
            .find(|p| p.name == "Juho's homelab")
            .unwrap()
            .publish_secret = "homelab-secret".into();
        seed_settings(&ui, &cfg);
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.default_secret(), "default-secret", "the default's own");
        assert_eq!(cfg.resolve_publish_secret(), "homelab-secret");
    }

    // R73 RU5 (docs/75 §6): the Quality page's Delivery control shows the
    // engine's copy, opens on the engine's default for a blank file, and
    // persists a choice as its broadcast.json word — while a page that was
    // never touched keeps the file blank, so the default's flip reaches it.
    #[test]
    fn the_delivery_control_shows_its_copy_and_persists_a_choice() {
        let ui = window();
        let mut cfg = Config::default();
        seed_settings(&ui, &cfg);
        assert_eq!(ui.get_delivery_title(), "Delivery");
        let labels: Vec<String> = ui.get_delivery_labels().iter().map(|s| s.into()).collect();
        assert_eq!(labels, ["Reliable", "Lowest latency"]);
        let hints: Vec<String> = ui.get_delivery_hints().iter().map(|s| s.into()).collect();
        assert_eq!(hints, Delivery::ALL.map(|d| d.hint().to_owned()));
        assert_eq!(ui.get_set_delivery(), delivery_index(Delivery::default()));

        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.uplink_delivery, "", "untouched stays blank");

        ui.set_set_delivery(delivery_index(Delivery::LowestLatency));
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.uplink_delivery, "lowest-latency");
        ui.set_set_delivery(delivery_index(Delivery::Reliable));
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.uplink_delivery, "reliable", "a choice is kept");

        let next = MainWindow::new().unwrap();
        cfg.uplink_delivery = "lowest-latency".into();
        seed_settings(&next, &cfg);
        assert_eq!(
            next.get_set_delivery(),
            delivery_index(Delivery::LowestLatency)
        );
    }

    #[test]
    fn the_bitrate_smoothing_persists_a_choice_and_keeps_a_hand_edited_length() {
        let ui = window();
        let mut cfg = Config::default();
        seed_settings(&ui, &cfg);
        assert!(!ui.get_encoder_tuning_shown(), "only Linux turns it on");
        assert_eq!(ui.get_set_bitrate_smoothing(), 0);
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.encoder_cpb_ms, 0, "untouched stays the default");

        for (i, (ms, _)) in BITRATE_SMOOTHING.iter().enumerate() {
            ui.set_set_bitrate_smoothing(i as i32);
            read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
            assert_eq!(cfg.encoder_cpb_ms, *ms);
            seed_settings(&ui, &cfg);
            assert_eq!(ui.get_set_bitrate_smoothing(), i as i32);
        }

        cfg.encoder_cpb_ms = 600;
        seed_settings(&ui, &cfg);
        assert_eq!(ui.get_set_bitrate_smoothing(), -1);
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.encoder_cpb_ms, 600);
    }

    #[test]
    fn the_quality_limit_persists_a_choice_and_keeps_a_hand_edited_value() {
        let ui = window();
        let mut cfg = Config::default();
        seed_settings(&ui, &cfg);
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.encoder_min_qp, 0, "untouched stays the default");

        for (i, (qp, _)) in QUALITY_LIMIT.iter().enumerate() {
            ui.set_set_quality_limit(i as i32);
            read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
            assert_eq!(cfg.encoder_min_qp, *qp);
            seed_settings(&ui, &cfg);
            assert_eq!(ui.get_set_quality_limit(), i as i32);
        }

        cfg.encoder_min_qp = 22;
        seed_settings(&ui, &cfg);
        assert_eq!(ui.get_set_quality_limit(), -1);
        read_settings(&ui, &mut cfg, DEFAULT_SERVER_NAME);
        assert_eq!(cfg.encoder_min_qp, 22);
        assert_eq!(cfg.encoder_cpb_ms, 0, "the two are independent");
    }
}
