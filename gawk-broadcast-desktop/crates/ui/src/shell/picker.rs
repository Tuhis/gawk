//! The source picker and the sound a share carries.

use super::*;

/// A stable key for a Windows source (docs/60 D5): `display:<label>` or
/// `window:<title>`.
pub(super) fn source_key(tab: i32, name: &str) -> String {
    if tab == 1 {
        format!("display:{name}")
    } else {
        format!("window:{name}")
    }
}

/// The picker tab to open on, from the saved `pickerView`: Apps and games
/// unless the user last looked at Whole display.
pub(super) fn picker_view_tab(saved: &str) -> i32 {
    if saved == "display" { 1 } else { 0 }
}

pub(super) fn picker_view_key(tab: i32) -> &'static str {
    if tab == 1 { "display" } else { "" }
}

/// Which source to select, as (tab, index): the remembered one when it is
/// still listed, else the first display. `None` when nothing is listed.
pub(super) fn default_source(
    windows: &[String],
    monitors: &[String],
    last: &str,
) -> Option<(i32, usize)> {
    if let Some(title) = last.strip_prefix("window:")
        && let Some(i) = windows.iter().position(|w| w == title)
    {
        return Some((0, i));
    }
    if let Some(label) = last.strip_prefix("display:")
        && let Some(i) = monitors.iter().position(|m| m == label)
    {
        return Some((1, i));
    }
    (!monitors.is_empty()).then_some((1, 0))
}

/// Selects the default source in the Windows picker (docs/60 D5). The
/// macOS window lists nothing itself, so this is a no-op there.
pub(super) fn apply_default_source(ui: &MainWindow, cfg: &Config) {
    if ui.get_system_picker() {
        return;
    }
    let windows: Vec<String> = ui
        .get_windows()
        .iter()
        .map(|w| w.title.to_string())
        .collect();
    let monitors: Vec<String> = ui
        .get_monitors()
        .iter()
        .map(|m| m.label.to_string())
        .collect();
    match default_source(&windows, &monitors, &cfg.last_source) {
        Some((0, i)) => {
            ui.set_picker_tab(0);
            ui.set_selected_window(i as i32);
            ui.set_selected_monitor(-1);
        }
        Some((_, i)) => {
            ui.set_picker_tab(1);
            ui.set_selected_monitor(i as i32);
            ui.set_selected_window(-1);
        }
        None => {
            ui.set_selected_window(-1);
            ui.set_selected_monitor(-1);
        }
    }
    // The picker page shows the choice too (a refresh happens with it open);
    // the tab it is on stays.
    ui.set_draft_window(ui.get_selected_window());
    ui.set_draft_monitor(ui.get_selected_monitor());
}

/// The current picker selection's key, or `None` when nothing is selected.
pub(super) fn current_source_key(ui: &MainWindow) -> Option<String> {
    let tab = ui.get_picker_tab();
    if tab == 0 {
        let i = usize::try_from(ui.get_selected_window()).ok()?;
        ui.get_windows()
            .row_data(i)
            .map(|w| source_key(0, w.title.as_str()))
    } else {
        let i = usize::try_from(ui.get_selected_monitor()).ok()?;
        ui.get_monitors()
            .row_data(i)
            .map(|m| source_key(1, m.label.as_str()))
    }
}

/// Re-selects after the platform refreshed the window list (its indices
/// moved): the remembered source, else the first display.
pub fn reselect_source(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    apply_default_source(ui, &shell.borrow().cfg);
}

/// Windows' in-app picker as a call share's sound sees it (R97, docs/100
/// D25): the chosen window, with its app's name, or the chosen screen.
pub(super) fn picker_sound_pick(ui: &MainWindow) -> Option<crate::sound::Pick> {
    if ui.get_picker_tab() == 0 {
        let i = usize::try_from(ui.get_selected_window()).ok()?;
        let w = ui.get_windows().row_data(i)?;
        let app = w.app.trim().to_string();
        Some(crate::sound::Pick::Window {
            app: (!app.is_empty()).then_some(app),
        })
    } else {
        let i = usize::try_from(ui.get_selected_monitor()).ok()?;
        ui.get_monitors().row_data(i)?;
        Some(crate::sound::Pick::Screen)
    }
}

/// Follows the platform's pick on the ready screen and draws a call
/// share's Sound row and "Whose audio?" sheet (R97, docs/100 D25). While
/// live the pick stays the one the broadcast started with; only the
/// choice moves. An ordinary broadcast clears it all.
pub(super) fn sync_call_sound(ui: &MainWindow, sh: &mut Shell) {
    ui.set_call_share(sh.call_share);
    if !sh.call_share {
        ui.set_sound_rows(ModelRc::default());
        ui.set_call_sound_line("".into());
        ui.set_call_sound_warn(false);
        ui.set_sound_note("".into());
        return;
    }
    let support = sh.platform.sound_support();
    if sh.state == UiState::Idle {
        let pick = sh.platform.sound_pick(ui);
        sh.call_sound.sync(pick, support);
    }
    render_call_sound(ui, sh, support);
}

pub(super) fn render_call_sound(ui: &MainWindow, sh: &mut Shell, support: crate::sound::Support) {
    use crate::sound;
    let listed = sh.platform.sound_apps();
    let (Some(pick), Some(choice)) = (sh.call_sound.pick(), sh.call_sound.choice()) else {
        ui.set_sound_rows(ModelRc::default());
        ui.set_call_sound_line("".into());
        ui.set_call_sound_warn(false);
        ui.set_sound_note("".into());
        return;
    };
    let rows = sound::rows(pick, support, &listed);
    let selected = rows.iter().position(|r| &r.choice == choice);
    let (line, warn) = sound::ready_line(pick, choice, &listed);
    let model: Vec<SoundRow> = rows
        .iter()
        .map(|r| SoundRow {
            title: r.title.clone().into(),
            sub: r.sub.clone().into(),
            warn: r.warn,
        })
        .collect();
    ui.set_sound_rows(ModelRc::new(VecModel::from(model)));
    ui.set_sound_selected(selected.map_or(-1, |i| i as i32));
    ui.set_call_sound_line(line.into());
    ui.set_call_sound_warn(warn);
    let note = if rows
        .iter()
        .any(|r| r.choice == sound::Choice::ExceptBrowser)
    {
        sh.platform.sound_note()
    } else {
        String::new()
    };
    ui.set_sound_note(note.into());
}

/// A row of the call share's sheet was clicked: the choice for this pick,
/// and while live, the audio lane switches to it (D25).
pub(super) fn sound_row_chosen(ui: &MainWindow, sh: &mut Shell, index: i32) {
    let support = sh.platform.sound_support();
    let listed = sh.platform.sound_apps();
    let Some(pick) = sh.call_sound.pick().cloned() else {
        return;
    };
    let rows = crate::sound::rows(&pick, support, &listed);
    let Some(row) = usize::try_from(index).ok().and_then(|i| rows.get(i)) else {
        return;
    };
    let changed = sh.call_sound.choice() != Some(&row.choice);
    sh.call_sound.choose(row.choice.clone());
    log::info!("call share sound: {:?}", row.choice);
    if changed && let Some(m) = sh.media() {
        m.switch_sound(&row.choice);
    }
    render_call_sound(ui, sh, support);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MonitorRow, WindowRow};

    use crate::shell::test_support::*;

    fn window_row(title: &str) -> WindowRow {
        WindowRow {
            hwnd: 1,
            pid: 1,
            title: title.into(),
            app: "".into(),
            icon: slint::Image::default(),
            has_icon: false,
        }
    }

    // docs/64 D14 (BUGS.md): the picker tab being LOOKED AT decided what a
    // start captured. Choose a window, open the picker, look at Whole
    // display, go Back: the window must still be the source.
    #[test]
    fn looking_at_the_other_picker_tab_keeps_the_chosen_source() {
        let ui = window();
        ui.set_windows(ModelRc::new(VecModel::from(vec![
            window_row("Discord"),
            window_row("Counter-Strike 2"),
        ])));
        ui.set_monitors(ModelRc::new(VecModel::from(vec![MonitorRow {
            hmonitor: 1,
            label: "Display 1".into(),
        }])));
        ui.set_picker_tab(0);
        ui.set_selected_window(1);
        ui.set_selected_monitor(-1);

        ui.invoke_view_picker_tab(1);

        assert_eq!(
            current_source_key(&ui).as_deref(),
            Some("window:Counter-Strike 2")
        );
    }

    fn picker_fixture() -> MainWindow {
        let ui = window();
        ui.set_windows(ModelRc::new(VecModel::from(vec![
            window_row("Discord"),
            window_row("Counter-Strike 2"),
        ])));
        ui.set_monitors(ModelRc::new(VecModel::from(vec![MonitorRow {
            hmonitor: 1,
            label: "Display 1".into(),
        }])));
        ui
    }

    // The Sound row names the app being shared. "Only this app's sound"
    // read as gawk's own sound (owner, 2026-12-07).
    #[test]
    fn the_sound_row_names_the_shared_app() {
        let ui = window();
        let mut game = window_row("Rocket League (64-bit, DX11)");
        game.app = "Rocket League".into();
        ui.set_windows(ModelRc::new(VecModel::from(vec![
            window_row("Untitled - Notepad"),
            game,
        ])));
        ui.set_picker_tab(0);
        ui.set_selected_window(1);
        assert_eq!(
            ui.get_sound_line(),
            "Only Rocket League's sound · follows what you share"
        );
        // A window whose app has no name.
        ui.set_selected_window(0);
        assert_eq!(
            ui.get_sound_line(),
            "Only the shared app's sound · follows what you share"
        );
        // Nothing chosen yet.
        ui.set_selected_window(-1);
        assert_eq!(
            ui.get_sound_line(),
            "Only the shared app's sound · follows what you share"
        );
        ui.set_picker_tab(1);
        assert_eq!(ui.get_sound_line(), "Everything you hear on this computer");
        assert!(!ui.get_sound_line().contains("this app"));
    }

    // ----- R97 (docs/100 D25): a call share's sound -----

    /// A platform on Windows' in-app picker that can (or can't) leave the
    /// browser out, and records the sound choice each Start hands it.
    struct CallPlatform {
        except: bool,
        note: String,
        started_with: Rc<RefCell<Vec<Option<crate::sound::Choice>>>>,
        pending: Option<Option<crate::sound::Choice>>,
    }

    impl Platform for CallPlatform {
        fn hooks(&self) -> Hooks {
            Hooks {
                notify: |_, _, _| {},
                creds: || Box::new(config::Plaintext),
            }
        }
        fn notices(&self) -> &'static str {
            ""
        }
        fn init_window(&mut self, _ui: &MainWindow) {}
        fn sound_support(&mut self) -> crate::sound::Support {
            crate::sound::Support {
                except_browser: self.except,
                ..Default::default()
            }
        }
        fn sound_note(&mut self) -> String {
            self.note.clone()
        }
        fn call_sound(&mut self, choice: Option<crate::sound::Choice>) {
            self.pending = Some(choice);
        }
        fn prepare_start(&mut self, _ui: &MainWindow, _cfg: &Config) -> Result<Prepared, String> {
            let c = self
                .pending
                .take()
                .expect("call_sound runs before every start");
            self.started_with.borrow_mut().push(c);
            Err("nothing to share in a test".into())
        }
        fn as_any_mut(&mut self) -> &mut dyn Any {
            self
        }
    }

    #[allow(clippy::type_complexity)]
    fn call_shell(
        except: bool,
    ) -> (
        Rc<RefCell<Shell>>,
        Rc<RefCell<Vec<Option<crate::sound::Choice>>>>,
    ) {
        let started = Rc::new(RefCell::new(Vec::new()));
        let platform = CallPlatform {
            except,
            note: String::new(),
            started_with: started.clone(),
            pending: None,
        };
        let _ = HOOKS.set(platform.hooks());
        let mut shell = build_shell(Box::new(platform), Config::default(), None, None, None);
        shell.probe.in_flight = true;
        (Rc::new(RefCell::new(shell)), started)
    }

    /// Windows' picker with Rocket League and a display, Rocket League
    /// chosen.
    fn call_picker() -> MainWindow {
        let ui = window();
        let mut game = window_row("Rocket League (64-bit, DX11)");
        game.app = "Rocket League".into();
        ui.set_windows(ModelRc::new(VecModel::from(vec![game])));
        ui.set_monitors(ModelRc::new(VecModel::from(vec![MonitorRow {
            hmonitor: 1,
            label: "Display 1".into(),
        }])));
        ui.set_picker_tab(0);
        ui.set_selected_window(0);
        ui.set_selected_monitor(-1);
        ui
    }

    fn sheet_titles(ui: &MainWindow) -> Vec<String> {
        ui.get_sound_rows()
            .iter()
            .map(|r| r.title.to_string())
            .collect()
    }

    fn pick_screen(ui: &MainWindow) {
        ui.set_picker_tab(1);
        ui.set_selected_window(-1);
        ui.set_selected_monitor(0);
    }

    #[test]
    fn a_call_share_link_makes_the_sound_follow_d25() {
        let ui = call_picker();
        let (shell, _) = call_shell(true);
        let ticket = "ab".repeat(16);
        open_link(
            &ui,
            &shell,
            Ok(format!("gawk://broadcast?room=K7XQ2P&share={ticket}")),
            None,
        );
        assert!(shell.borrow().call_share);
        assert!(ui.get_call_share());
        // AJ12 (docs/100 D20): the ticket waits for the next start's
        // companion join, and is shown nowhere.
        assert_eq!(
            shell
                .borrow()
                .share_ticket
                .as_ref()
                .map(|(_, t)| t.expose().to_string()),
            Some(ticket.clone())
        );
        assert!(!format!("{:?}", shell.borrow().share_ticket).contains(&ticket));
        assert_eq!(
            ui.get_sound_line(),
            "Only Rocket League's sound · follows what you share"
        );
        // A link without share= is an ordinary broadcast again.
        open_link(&ui, &shell, Ok("gawk://broadcast?room=K7XQ2P".into()), None);
        assert!(!shell.borrow().call_share);
        assert!(!ui.get_call_share());
        assert!(shell.borrow().share_ticket.is_none());
        assert_eq!(ui.get_sound_rows().row_count(), 0);
    }

    // Review of #965 (finding 4), docs/68 D5a, docs/100 §5.11: the ticket
    // goes only to the server the link names — not to the current server
    // while the AddServer card waits, nor after another server is picked.
    #[test]
    fn a_call_share_ticket_goes_only_to_the_server_its_link_names() {
        let ui = call_picker();
        let ticket = "ab".repeat(16);
        let link =
            format!("gawk://broadcast?room=K7XQ2P&relay=https://other.example&share={ticket}");
        let here = |shell: &Rc<RefCell<Shell>>| shell.borrow().cfg.server_key();

        // The card is up and the default server is still selected: a start
        // there carries no ticket.
        let (shell, _) = call_shell(true);
        open_link(&ui, &shell, Ok(link.clone()), None);
        assert!(shell.borrow().link_card.is_some());
        let key = here(&shell);
        assert_ne!(key, "https://other.example");
        assert!(take_share_ticket(&mut shell.borrow_mut(), &key).is_none());

        // Accepting the card switches to the link's server: the ticket
        // goes there.
        let (shell, _) = call_shell(true);
        open_link(&ui, &shell, Ok(link.clone()), None);
        link_card_accepted(&ui, &shell);
        let key = here(&shell);
        assert_eq!(key, "https://other.example");
        assert_eq!(
            take_share_ticket(&mut shell.borrow_mut(), &key).map(|t| t.expose().to_string()),
            Some(ticket.clone())
        );

        // Picking another server afterwards drops it for good.
        let (shell, _) = call_shell(true);
        open_link(&ui, &shell, Ok(link.clone()), None);
        link_card_accepted(&ui, &shell);
        select_server(&ui, &mut shell.borrow_mut(), DEFAULT_SERVER_NAME);
        assert!(shell.borrow().share_ticket.is_none());
    }

    #[test]
    fn a_call_share_window_defaults_to_its_app_and_a_screen_leaves_the_browser_out() {
        let ui = call_picker();
        let (shell, _) = call_shell(true);
        shell.borrow_mut().call_share = true;
        tick(&ui, &shell);
        assert_eq!(
            ui.get_sound_line(),
            "Only Rocket League's sound · follows what you share"
        );
        assert!(!ui.get_call_sound_warn());
        assert_eq!(
            sheet_titles(&ui),
            [
                "Rocket League only",
                "Everything except the browser",
                "Everything",
                "No audio"
            ]
        );
        assert_eq!(ui.get_sound_selected(), 0);

        pick_screen(&ui);
        tick(&ui, &shell);
        assert_eq!(
            ui.get_sound_line(),
            "Everything except the browser · the call stays out"
        );
        assert_eq!(
            sheet_titles(&ui),
            ["Everything except the browser", "Everything", "No audio"],
            "no app row for a screen"
        );
        assert_eq!(ui.get_sound_selected(), 0);
        let rows = ui.get_sound_rows();
        assert_eq!(
            rows.row_data(1).unwrap().sub,
            "Includes the call: people will hear themselves twice"
        );
        assert!(rows.row_data(1).unwrap().warn);
    }

    #[test]
    fn where_the_browser_cant_be_left_out_a_screen_is_everything_with_the_warning() {
        let ui = call_picker();
        let (shell, started) = call_shell(false);
        shell.borrow_mut().call_share = true;
        pick_screen(&ui);
        tick(&ui, &shell);
        assert_eq!(
            ui.get_sound_line(),
            "Everything · includes the call: people will hear themselves twice"
        );
        assert!(ui.get_call_sound_warn());
        assert_eq!(sheet_titles(&ui), ["Everything", "No audio"]);
        let _ = prepare(&ui, &mut shell.borrow_mut());
        assert_eq!(*started.borrow(), [Some(crate::sound::Choice::Everything)]);
    }

    #[test]
    fn the_sheets_choice_goes_to_start_and_is_not_remembered() {
        let ui = call_picker();
        let (shell, started) = call_shell(true);
        shell.borrow_mut().call_share = true;
        pick_screen(&ui);
        tick(&ui, &shell);
        // "Everything" on the sheet, before Start.
        sound_row_chosen(&ui, &mut shell.borrow_mut(), 1);
        assert_eq!(ui.get_sound_selected(), 1);
        assert!(ui.get_call_sound_warn());
        tick(&ui, &shell);
        assert_eq!(ui.get_sound_selected(), 1, "kept while the pick stays");
        let _ = prepare(&ui, &mut shell.borrow_mut());
        // Another pick and back: each starts from its default.
        ui.set_picker_tab(0);
        ui.set_selected_window(0);
        tick(&ui, &shell);
        pick_screen(&ui);
        tick(&ui, &shell);
        let _ = prepare(&ui, &mut shell.borrow_mut());
        use crate::sound::Choice;
        assert_eq!(
            *started.borrow(),
            [Some(Choice::Everything), Some(Choice::ExceptBrowser)]
        );
        // An out-of-range row changes nothing.
        sound_row_chosen(&ui, &mut shell.borrow_mut(), 9);
        assert_eq!(ui.get_sound_selected(), 0);
    }

    #[test]
    fn an_ordinary_broadcast_keeps_todays_sound() {
        let ui = call_picker();
        let (shell, started) = call_shell(true);
        tick(&ui, &shell);
        assert!(!ui.get_call_share());
        assert_eq!(ui.get_sound_rows().row_count(), 0);
        assert_eq!(
            ui.get_sound_line(),
            "Only Rocket League's sound · follows what you share"
        );
        pick_screen(&ui);
        tick(&ui, &shell);
        assert_eq!(ui.get_sound_line(), "Everything you hear on this computer");
        let _ = prepare(&ui, &mut shell.borrow_mut());
        assert_eq!(*started.borrow(), [None], "no D25 choice");
    }

    /// Media that records what the sheet asked of it while live.
    struct Switches(Arc<std::sync::Mutex<Vec<crate::sound::Choice>>>);

    impl Media for Switches {
        fn info(&self) -> &MediaInfo {
            unimplemented!("not read by this test")
        }
        fn force_idr(&self) {}
        fn take_thumbnail(&self) -> Option<Thumb> {
            None
        }
        fn capture_fps(&self) -> Option<f64> {
            None
        }
        fn audio_state(&self) -> String {
            "active".into()
        }
        fn audio_level(&self) -> f32 {
            0.0
        }
        fn audio_silence_hint(&self) -> bool {
            false
        }
        fn switch_audio_to_system(&self) {}
        fn switch_sound(&self, choice: &crate::sound::Choice) {
            self.0.lock().unwrap().push(choice.clone());
        }
        fn minimized(&self) -> bool {
            false
        }
        fn take_failure(&self) -> Option<String> {
            None
        }
        fn shutdown(self: Box<Self>) {}
        fn as_any(&self) -> &dyn Any {
            self
        }
    }

    #[test]
    fn while_live_the_sheet_switches_only_the_sound() {
        let ui = call_picker();
        let (shell, _) = call_shell(true);
        shell.borrow_mut().call_share = true;
        pick_screen(&ui);
        tick(&ui, &shell);
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        {
            let mut sh = shell.borrow_mut();
            sh.state = UiState::Live;
            sh.media = Some(Box::new(Switches(seen.clone())));
        }
        // The picker moving while live doesn't touch the share's sound.
        ui.set_picker_tab(0);
        ui.set_selected_window(0);
        tick(&ui, &shell);
        assert_eq!(
            shell.borrow().call_sound.pick(),
            Some(&crate::sound::Pick::Screen)
        );
        sound_row_chosen(&ui, &mut shell.borrow_mut(), 1);
        // The same row again is no switch.
        sound_row_chosen(&ui, &mut shell.borrow_mut(), 1);
        assert_eq!(*seen.lock().unwrap(), [crate::sound::Choice::Everything]);
        assert!(ui.get_call_sound_warn());
        // Over: the next share starts from scratch.
        shell.borrow_mut().media = None;
        shell.borrow_mut().state = UiState::Idle;
        shell.borrow_mut().call_share = false;
        shell.borrow_mut().call_sound.clear();
        tick(&ui, &shell);
        assert_eq!(ui.get_sound_rows().row_count(), 0);
    }

    #[test]
    fn the_two_browser_note_shows_only_with_the_except_row() {
        let ui = call_picker();
        let (shell, _) = call_shell(true);
        {
            let mut sh = shell.borrow_mut();
            sh.call_share = true;
            sh.platform_mut::<CallPlatform>().note =
                "Firefox is still heard: only one browser can be left out.".into();
        }
        pick_screen(&ui);
        tick(&ui, &shell);
        assert_eq!(
            ui.get_sound_note(),
            "Firefox is still heard: only one browser can be left out."
        );
        // Without the except row, the note has nothing to explain.
        let (shell, _) = call_shell(false);
        {
            let mut sh = shell.borrow_mut();
            sh.call_share = true;
            sh.platform_mut::<CallPlatform>().note = "x".into();
        }
        tick(&ui, &shell);
        assert_eq!(ui.get_sound_note(), "");
    }

    // The picker opens on Apps and games until the user has looked at a
    // tab, even when the preselected source is a display.
    #[test]
    fn the_picker_opens_on_apps_by_default() {
        let ui = picker_fixture();
        seed_settings(&ui, &Config::default());
        apply_default_source(&ui, &Config::default());
        assert_eq!(ui.get_picker_tab(), 1, "the fallback source is a display");

        ui.invoke_open_picker();

        assert_eq!(ui.get_page(), 1);
        assert_eq!(ui.get_draft_tab(), 0);
    }

    // It then opens on the tab last looked at, saved across launches.
    #[test]
    fn the_picker_reopens_on_the_tab_last_looked_at() {
        let ui = picker_fixture();
        let (shell, _) = shell_with(Config::default());
        wire_callbacks(&ui, &shell);
        ui.invoke_open_picker();
        ui.invoke_view_picker_tab(1);
        ui.set_page(0);

        ui.invoke_open_picker();
        assert_eq!(ui.get_draft_tab(), 1);
        assert_eq!(shell.borrow().cfg.picker_view, "display");

        ui.invoke_view_picker_tab(0);
        assert_eq!(shell.borrow().cfg.picker_view, "");

        // A later launch reads it back (a second window: the backend is
        // per thread).
        let next = MainWindow::new().unwrap();
        let cfg = Config {
            picker_view: "display".into(),
            ..Default::default()
        };
        seed_settings(&next, &cfg);
        next.invoke_open_picker();
        assert_eq!(next.get_draft_tab(), 1);
    }

    // A refresh with the picker open keeps the tab being looked at.
    #[test]
    fn a_picker_refresh_keeps_the_tab_in_view() {
        let ui = picker_fixture();
        seed_settings(&ui, &Config::default());
        apply_default_source(&ui, &Config::default());
        ui.invoke_open_picker();
        assert_eq!(ui.get_draft_tab(), 0);

        apply_default_source(&ui, &Config::default());

        assert_eq!(ui.get_draft_tab(), 0);
    }

    // A row click chooses it at once; no second press of Share this.
    #[test]
    fn clicking_a_picker_row_chooses_it() {
        let ui = picker_fixture();
        let (shell, _) = shell_with(Config::default());
        wire_callbacks(&ui, &shell);
        apply_default_source(&ui, &Config::default());
        ui.invoke_open_picker();

        ui.invoke_pick_window(1);

        assert_eq!(ui.get_page(), 0);
        assert_eq!(
            current_source_key(&ui).as_deref(),
            Some("window:Counter-Strike 2")
        );
        assert_eq!(shell.borrow().cfg.last_source, "window:Counter-Strike 2");

        ui.invoke_open_picker();
        ui.invoke_view_picker_tab(1);
        ui.invoke_pick_monitor(0);

        assert_eq!(ui.get_page(), 0);
        assert_eq!(
            current_source_key(&ui).as_deref(),
            Some("display:Display 1")
        );
    }

    #[test]
    fn the_source_is_the_remembered_one_else_the_first_display() {
        let windows = vec!["ELDEN RING™".to_string(), "Discord".to_string()];
        let monitors = vec!["Display 1".to_string(), "Display 2".to_string()];
        assert_eq!(default_source(&windows, &monitors, ""), Some((1, 0)));
        assert_eq!(
            default_source(&windows, &monitors, &source_key(0, "Discord")),
            Some((0, 1))
        );
        assert_eq!(
            default_source(&windows, &monitors, &source_key(1, "Display 2")),
            Some((1, 1))
        );
        // Remembered but gone: back to the first display.
        assert_eq!(
            default_source(&windows, &monitors, "window:Closed game"),
            Some((1, 0))
        );
        assert_eq!(default_source(&windows, &[], "window:Closed game"), None);
        assert_eq!(source_key(1, "Display 1"), "display:Display 1");
        assert_eq!(source_key(0, "Discord"), "window:Discord");
    }
}
