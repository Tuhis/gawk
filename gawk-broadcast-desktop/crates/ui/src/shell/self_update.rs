//! The update check and R47's self-update (docs/48).

use super::*;

/// Why this launch skips the update check, or `None` to run it: the
/// setting, the environment, or a check GitHub answered within the last 15 minutes
/// (docs/47 D3, D6). `refetch` waives the 15 minutes (R47): a remembered
/// update carries no file list, so a build that can install in place asks
/// again rather than show a notice it cannot act on.
pub(super) fn update_check_skip(
    cfg: &Config,
    env_opted_out: bool,
    now: u64,
    refetch: bool,
) -> Option<&'static str> {
    if cfg.disable_update_check {
        Some("turned off in settings")
    } else if env_opted_out {
        Some("turned off by GAWK_NO_UPDATE_CHECK")
    } else if !refetch && !update::due(&cfg.last_update_check, now) {
        Some("checked within the last 15 minutes")
    } else {
        None
    }
}

/// The launch-time update check (docs/47 D3, at most every 15 minutes):
/// shows what the last answered check found, then — when one is due — asks
/// GitHub again on its own thread. Nothing schedules another; the Settings
/// button is the only other way a check starts.
pub(super) fn start_update_check(ui: &MainWindow, sh: &mut Shell) {
    let env_off = update::env_opted_out();
    // Turned off means no notice at all, not even a remembered one.
    if !sh.cfg.disable_update_check && !env_off {
        sh.update.shown =
            update::cached(&sh.cfg.update_version, &sh.cfg.update_url, version::RELEASE);
        show_update(ui, sh.update.shown.as_ref());
    }
    let refetch = sh.update.shown.is_some() && sh.update.target.is_some();
    if let Some(why) = update_check_skip(&sh.cfg, env_off, now_unix(), refetch) {
        log::info!("update check skipped: {why}");
        return;
    }
    sh.update.checking = spawn_update_check(sh, false);
    ui.set_update_checking(sh.update.checking);
    show_install(ui, &sh.update);
}

/// One check on its own thread, reported back through the message channel.
/// False when the thread could not be started.
pub(super) fn spawn_update_check(sh: &Shell, manual: bool) -> bool {
    let tx = sh.msg_tx.clone();
    let spawned = std::thread::Builder::new()
        .name("update-check".into())
        .spawn(move || {
            let dist = gawk_engine::defaults::this();
            let outcome = update::check(&update::manifest_url(dist), version::RELEASE, dist);
            let _ = tx.send(ShellMsg::UpdateChecked { outcome, manual });
        });
    if let Err(e) = &spawned {
        log::warn!("update check not started: {e}");
    }
    spawned.is_ok()
}

/// The update notice for this run, kept apart from the shell so its rules
/// can be tested without a window.
#[derive(Debug, Default)]
pub(super) struct UpdateState {
    /// What the notice shows.
    pub(super) shown: Option<Update>,
    /// The version dismissed this run: an automatic check that finds it
    /// again leaves the notice hidden until the app restarts.
    pub(super) dismissed: Option<String>,
    /// A check is in flight.
    pub(super) checking: bool,
    /// Check now was pressed while the launch check was in flight: that
    /// check's answer is reported as the button's.
    pub(super) manual_waiting: bool,
    /// R47: how this build replaces itself, read at startup. `None` when it
    /// cannot (macOS, docs/54 D17; or no path to itself).
    pub(super) target: Option<InstallTarget>,
    /// A download is in flight.
    pub(super) staging: bool,
    /// A verified build, ready to swap in.
    pub(super) ready: Option<Ready>,
    /// The version this run stops trying to stage: its download failed, or
    /// this install cannot be updated in place. The R45 line stays.
    pub(super) given_up: Option<String>,
    /// The version swapped in this run whose relaunch failed. It is on
    /// disk, so nothing more is staged until a restart; unlike `given_up`,
    /// Check now does not clear it.
    pub(super) installed: Option<String>,
    /// The line under the notice: the `.deb` instructions (docs/48 D9), or
    /// why an install failed.
    pub(super) note: String,
}

/// How this build replaces itself (docs/48 D5, D6).
#[derive(Debug, Clone)]
pub(super) struct InstallTarget {
    /// The binary's path as read at startup.
    exe: PathBuf,
    layout: Layout,
    /// The arguments to relaunch with.
    args: Vec<OsString>,
}

/// A verified build that will replace the running one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Ready {
    pub(super) version: String,
    binary: PathBuf,
}

impl UpdateState {
    pub(super) fn dismiss(&mut self) {
        if let Some(u) = self.shown.take() {
            self.dismissed = Some(u.version);
        }
    }

    /// The update to download now, if any (docs/48 D4): one that is shown,
    /// lists signed files, and can be installed here; only while idle, one
    /// download at a time, not one already ready or given up on, and
    /// nothing once an update is installed.
    fn to_stage(&self, idle: bool) -> Option<Update> {
        let u = self.shown.as_ref()?;
        let wanted = idle
            && self.target.is_some()
            && self.installed.is_none()
            && !self.staging
            && u.files.is_some()
            && self.ready.as_ref().is_none_or(|r| r.version != u.version)
            && self.given_up.as_deref() != Some(u.version.as_str());
        wanted.then(|| u.clone())
    }

    /// Whether the shown release is the one staged: the button shows.
    fn ready_for_shown(&self) -> bool {
        matches!((&self.shown, &self.ready), (Some(u), Some(r)) if u.version == r.version)
    }

    /// What the notice offers: 2 Install and relaunch; 1 nothing yet, the
    /// install is on its way (a download in flight, or the launch check
    /// re-fetching a remembered update's file list); 0 the release page.
    fn phase(&self) -> i32 {
        let Some(u) = &self.shown else {
            return 0;
        };
        let refetching = self.checking
            && u.files.is_none()
            && self.target.is_some()
            && self.installed.is_none()
            && self.given_up.as_deref() != Some(u.version.as_str());
        if self.ready_for_shown() {
            2
        } else if self.staging || refetching {
            1
        } else {
            0
        }
    }

    /// Check now was pressed. True means start a check; false means one is
    /// already in flight, whose answer will be reported as this request's.
    pub(super) fn request_manual(&mut self) -> bool {
        if self.checking {
            self.manual_waiting = true;
            return false;
        }
        self.checking = true;
        true
    }

    /// A check came back with `found` (`None` = no answer, see
    /// [`apply_update_outcome`]). Returns whether the Settings row should
    /// report it: the button asked for it, directly or while it was in
    /// flight. An asked-for answer shows even a dismissed release — that is
    /// what was asked; an automatic one respects this run's dismissal.
    pub(super) fn finish(&mut self, found: Option<Option<Update>>, manual: bool) -> bool {
        self.checking = false;
        let manual = manual || std::mem::take(&mut self.manual_waiting);
        if let Some(found) = found {
            self.shown = if manual {
                self.dismissed = None;
                // Asking again retries an install this run gave up on: a
                // download cut off by the network is worth a second try.
                // An installed update keeps its restart note.
                self.given_up = None;
                if self.installed.is_none() {
                    self.note.clear();
                }
                found
            } else {
                found.filter(|u| self.dismissed.as_deref() != Some(u.version.as_str()))
            };
        }
        manual
    }

    /// The swap worked but the new build did not start: `version` is on
    /// disk, and starting the app again runs it.
    fn relaunch_failed(&mut self, version: &str) {
        self.installed = Some(version.to_owned());
        self.note = format!("Installed v{version}. Start the app again to use it.");
    }
}

/// Applies a check's outcome to the config. An answer restarts the 15
/// minutes and replaces the cached result; the notice then shows what it
/// found (`Some(found)`). No answer changes nothing (`None`): the stamp and
/// any notice already showing stay.
pub(super) fn apply_update_outcome(
    cfg: &mut Config,
    outcome: &Outcome,
    now: u64,
) -> Option<Option<Update>> {
    match outcome {
        Outcome::Answered(found) => {
            cfg.last_update_check = update::format_rfc3339(now);
            cfg.update_version = found.as_ref().map_or(String::new(), |u| u.version.clone());
            cfg.update_url = found
                .as_ref()
                .map_or(String::new(), |u| u.release_url.clone());
            Some(found.clone())
        }
        Outcome::Unreachable(_) => None,
    }
}

/// The Settings button's result line.
pub(super) fn update_status_text(outcome: &Outcome) -> String {
    match outcome {
        Outcome::Answered(Some(u)) => format!("Version {} is available.", u.version),
        Outcome::Answered(None) => format!("You have the latest version (v{}).", version::RELEASE),
        Outcome::Unreachable(_) => "Couldn't reach GitHub. Try again later.".into(),
    }
}

/// R47: how this build replaces itself. Read once, at startup, before
/// anything could rename the binary: after a Linux swap `/proc/self/exe`
/// reads `<path> (deleted)` (docs/48 D6). Also clears what an earlier update
/// left beside the binary.
pub(super) fn install_target() -> Option<InstallTarget> {
    let layout = Layout::of(gawk_engine::defaults::this())?;
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            log::info!("in-place update off: no path to this binary ({e})");
            return None;
        }
    };
    for p in install::cleanup(&exe) {
        log::info!("removed {}, left by an earlier update", p.display());
    }
    Some(InstallTarget {
        exe,
        layout,
        // docs/68 D7, G10: the launch's link was applied once already.
        args: instance::relaunch_args(&std::env::args_os().skip(1).collect::<Vec<_>>()),
    })
}

/// Starts the download of the shown update when one is due (docs/48 D4):
/// after a check answers, and on the idle tick, so an update found while
/// live downloads once the broadcast ends.
pub(super) fn maybe_stage(ui: &MainWindow, sh: &mut Shell) {
    let Some(u) = sh.update.to_stage(sh.state == UiState::Idle) else {
        return;
    };
    let Some(target) = sh.update.target.clone() else {
        return;
    };
    sh.update.note.clear();
    match install::plan(&target.exe, target.layout, Path::new(install::DEB_LIST)) {
        Plan::Deb => {
            log::info!(
                "update v{}: a .deb install, so no in-place update",
                u.version
            );
            sh.update.given_up = Some(u.version.clone());
            sh.update.note = deb_note(&u);
        }
        Plan::NotWritable(why) => {
            log::info!("update v{}: cannot install in place: {why}", u.version);
            sh.update.given_up = Some(u.version.clone());
            sh.update.note = NOT_WRITABLE_NOTE.into();
        }
        Plan::InPlace { staging } => {
            log::info!("update v{}: downloading and verifying", u.version);
            let tx = sh.msg_tx.clone();
            let layout = target.layout;
            let version = u.version.clone();
            let spawned = std::thread::Builder::new()
                .name("update-download".into())
                .spawn(move || {
                    let result = update::stage(&u, version::RELEASE, &staging).and_then(|s| {
                        install::prepare(layout, &s.file, &staging).map(|binary| Ready {
                            version: s.version,
                            binary,
                        })
                    });
                    let _ = tx.send(ShellMsg::UpdateStaged {
                        version: u.version,
                        result,
                    });
                });
            match spawned {
                Ok(_) => sh.update.staging = true,
                Err(e) => {
                    log::warn!("update download not started: {e}");
                    sh.update.given_up = Some(version);
                    sh.update.note = DOWNLOAD_FAILED_NOTE.into();
                }
            }
        }
    }
    show_install(ui, &sh.update);
}

/// Why the notice offers the release page instead of a button. The
/// details are in the log; the user needs to know only that this copy
/// won't update itself, and that Check now tries again.
pub(super) const NOT_WRITABLE_NOTE: &str =
    "This copy can't update itself: its folder isn't writable.";
pub(super) const DOWNLOAD_FAILED_NOTE: &str =
    "The download didn't work. Check now in Settings tries again, or download it yourself.";

/// docs/48 D9: what a `.deb` install is told instead of a button.
pub(super) fn deb_note(u: &Update) -> String {
    u.deb.as_ref().map_or(String::new(), |name| {
        format!("Installed from the .deb: download {name}, then run sudo apt install ./{name}")
    })
}

pub(super) fn show_install(ui: &MainWindow, st: &UpdateState) {
    ui.set_update_phase(st.phase());
    ui.set_update_note(
        if st.shown.is_some() {
            st.note.as_str()
        } else {
            ""
        }
        .into(),
    );
}

/// The Install and relaunch button (docs/48 D4-D6): swap, start the new
/// build with this one's arguments, and quit. Never while a broadcast is
/// starting or live; the button is disabled then too.
pub(super) fn install_now(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let mut sh = shell.borrow_mut();
    if sh.state != UiState::Idle {
        return;
    }
    let (Some(target), Some(ready)) = (sh.update.target.clone(), sh.update.ready.take()) else {
        return;
    };
    match install::swap(target.layout, &target.exe, &ready.binary) {
        Ok(()) => {
            log::info!("installed v{} over {}", ready.version, target.exe.display());
            // docs/68 D7, G11: the new build waits for this one to exit
            // and takes the instance over, rather than handing off to it.
            match std::process::Command::new(&target.exe)
                .args(&target.args)
                .arg(instance::RELAUNCHED_FROM)
                .arg(std::process::id().to_string())
                .spawn()
            {
                Ok(_) => {
                    log::info!("started v{}; this build exits", ready.version);
                    drop(sh);
                    let _ = slint::quit_event_loop();
                    return;
                }
                Err(e) => {
                    log::warn!("installed v{} but could not start it: {e}", ready.version);
                    sh.update.relaunch_failed(&ready.version);
                }
            }
        }
        Err(e) => {
            log::warn!("update v{} not installed: {e}", ready.version);
            sh.update.given_up = Some(ready.version.clone());
            sh.update.note = format!("Couldn't install the update: {e}");
        }
    }
    show_install(ui, &sh.update);
}

pub(super) fn show_update(ui: &MainWindow, update: Option<&Update>) {
    ui.set_update_version(
        update
            .map_or(String::new(), |u| format!("v{}", u.version))
            .into(),
    );
    ui.set_update_url(
        update
            .map_or(String::new(), |u| u.release_url.clone())
            .into(),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    // docs/47 D3/D6: the setting and the env each turn the check off, and a
    // check GitHub answered today is not repeated.
    #[test]
    fn the_update_check_runs_only_when_on_and_due() {
        let now = 1_790_000_000;
        let cfg = Config::default();
        assert_eq!(update_check_skip(&cfg, false, now, false), None);
        assert!(
            update_check_skip(&cfg, true, now, false).is_some(),
            "env opt-out"
        );
        let off = Config {
            disable_update_check: true,
            ..Default::default()
        };
        assert!(
            update_check_skip(&off, false, now, false).is_some(),
            "setting"
        );
        assert!(
            update_check_skip(&off, false, now, true).is_some(),
            "setting, refetch"
        );
        let recent = Config {
            last_update_check: update::format_rfc3339(now - 60),
            ..Default::default()
        };
        assert!(
            update_check_skip(&recent, false, now, false).is_some(),
            "not due"
        );
        // R47: a remembered update this build could install asks again.
        assert_eq!(
            update_check_skip(&recent, false, now, true),
            None,
            "refetch"
        );
        assert!(
            update_check_skip(&recent, true, now, true).is_some(),
            "env still wins"
        );
    }

    #[test]
    fn an_answer_restarts_the_window_and_caches_what_it_found() {
        let now = 1_790_000_000;
        let found = Update {
            version: "2.1.0".into(),
            release_url: "https://github.com/Tuhis/gawk/releases/tag/gawk-broadcast-desktop/v2.1.0"
                .into(),
            files: None,
            deb: None,
        };

        let mut cfg = Config::default();
        let shown = apply_update_outcome(&mut cfg, &Outcome::Answered(Some(found.clone())), now);
        assert_eq!(shown, Some(Some(found.clone())));
        assert_eq!(cfg.last_update_check, update::format_rfc3339(now));
        assert_eq!(cfg.update_version, "2.1.0");
        assert_eq!(cfg.update_url, found.release_url);
        // A relaunch inside the window shows it from the cache.
        assert_eq!(
            update::cached(&cfg.update_version, &cfg.update_url, "2.0.0"),
            Some(found.clone())
        );

        // "Nothing newer" clears the cache, so a stale notice cannot return.
        let got = apply_update_outcome(&mut cfg, &Outcome::Answered(None), now + 1000);
        assert_eq!(got, Some(None));
        assert_eq!(cfg.last_update_check, update::format_rfc3339(now + 1000));
        assert!(cfg.update_version.is_empty() && cfg.update_url.is_empty());

        // No answer changes nothing: the stamp and the cache stay.
        let mut cfg = Config {
            last_update_check: "2026-09-01T00:00:00Z".into(),
            update_version: "2.1.0".into(),
            update_url: found.release_url.clone(),
            ..Default::default()
        };
        let got = apply_update_outcome(&mut cfg, &Outcome::Unreachable("offline".into()), now);
        assert_eq!(got, None);
        assert_eq!(cfg.last_update_check, "2026-09-01T00:00:00Z");
        assert_eq!(cfg.update_version, "2.1.0");
    }

    fn release(v: &str) -> Update {
        Update {
            version: v.into(),
            release_url: format!(
                "https://github.com/Tuhis/gawk/releases/tag/gawk-broadcast-desktop/v{v}"
            ),
            files: None,
            deb: None,
        }
    }

    // PR #415 review: a notice dismissed while the launch fetch is in
    // flight must not come back when that fetch finds the same release.
    #[test]
    fn a_dismissed_notice_stays_hidden_when_the_launch_check_finds_it_again() {
        let mut st = UpdateState {
            shown: Some(release("2.1.0")), // from the cache
            checking: true,                // the launch fetch
            ..Default::default()
        };
        st.dismiss();
        assert_eq!(st.shown, None);
        st.finish(Some(Some(release("2.1.0"))), false);
        assert_eq!(st.shown, None, "dismissed until restart");
        // A newer release than the dismissed one still shows.
        st.finish(Some(Some(release("2.2.0"))), false);
        assert_eq!(st.shown, Some(release("2.2.0")));
    }

    // Asking explicitly overrides a dismissal: the answer is what was asked.
    #[test]
    fn check_now_shows_a_dismissed_release_again() {
        let mut st = UpdateState {
            shown: Some(release("2.1.0")),
            ..Default::default()
        };
        st.dismiss();
        assert!(st.request_manual());
        assert!(st.finish(Some(Some(release("2.1.0"))), true));
        assert_eq!(st.shown, Some(release("2.1.0")));
    }

    // PR #415 review: Check now during the launch fetch must not be a
    // silent no-op — the in-flight answer is reported as the button's.
    #[test]
    fn check_now_during_the_launch_check_reports_that_checks_answer() {
        let mut st = UpdateState {
            checking: true, // the launch fetch
            ..Default::default()
        };
        assert!(!st.request_manual(), "no second request");
        assert!(st.checking);
        let report = st.finish(Some(None), false);
        assert!(report, "the button asked, so the row reports");
        assert!(!st.checking);
        // The next automatic answer is not the button's.
        st.checking = true;
        assert!(!st.finish(Some(None), false));
    }

    #[test]
    fn no_answer_keeps_the_notice() {
        let mut st = UpdateState {
            shown: Some(release("2.1.0")),
            checking: true,
            ..Default::default()
        };
        st.finish(None, false);
        assert_eq!(st.shown, Some(release("2.1.0")));
    }

    #[test]
    fn the_settings_button_says_what_the_check_found() {
        let found = Update {
            version: "2.1.0".into(),
            release_url: String::new(),
            files: None,
            deb: None,
        };
        assert_eq!(
            update_status_text(&Outcome::Answered(Some(found))),
            "Version 2.1.0 is available."
        );
        assert_eq!(
            update_status_text(&Outcome::Answered(None)),
            format!("You have the latest version (v{}).", version::RELEASE)
        );
        assert!(update_status_text(&Outcome::Unreachable("x".into())).contains("Couldn't reach"));
    }

    // ---- R47 (docs/48 D4, D9) -------------------------------------------

    fn signed(v: &str) -> Update {
        let remote = |name: &str| update::Remote {
            name: name.into(),
            url: format!(
                "https://github.com/Tuhis/gawk/releases/download/gawk-broadcast-desktop/v{v}/{name}"
            ),
            size: 1,
        };
        Update {
            files: Some(Box::new(update::ReleaseFiles {
                asset: remote("gawk-broadcast-linux-x86_64.tar.gz"),
                sums: remote("SHA256SUMS"),
                sig: remote("SHA256SUMS.minisig"),
            })),
            deb: Some(format!("gawk-broadcast_{v}_amd64.deb")),
            ..release(v)
        }
    }

    fn installable(shown: Option<Update>) -> UpdateState {
        UpdateState {
            shown,
            target: Some(InstallTarget {
                exe: PathBuf::from("/opt/gawk/gawk-broadcast-linux"),
                layout: Layout::LinuxTarball,
                args: Vec::new(),
            }),
            ..Default::default()
        }
    }

    #[test]
    fn a_signed_update_downloads_only_while_idle_and_once() {
        let mut st = installable(Some(signed("2.1.0")));
        assert_eq!(st.to_stage(false), None, "never while starting or live");
        assert_eq!(st.to_stage(true), Some(signed("2.1.0")));
        st.staging = true;
        assert_eq!(st.to_stage(true), None, "one download at a time");
        st.staging = false;
        st.ready = Some(Ready {
            version: "2.1.0".into(),
            binary: PathBuf::from("/opt/gawk/.gawk-update/gawk-broadcast-linux"),
        });
        assert!(st.ready_for_shown());
        assert_eq!(st.to_stage(true), None, "already ready");
        // A newer release replaces the ready one: download it, hide the button.
        st.shown = Some(signed("2.2.0"));
        assert!(!st.ready_for_shown());
        assert_eq!(st.to_stage(true), Some(signed("2.2.0")));
    }

    #[test]
    fn nothing_downloads_without_files_a_target_or_after_giving_up() {
        assert_eq!(
            installable(Some(release("2.1.0"))).to_stage(true),
            None,
            "a remembered update has no file list"
        );
        let macos = UpdateState {
            shown: Some(signed("2.1.0")),
            ..Default::default()
        };
        assert_eq!(macos.to_stage(true), None, "no install target");
        let mut st = installable(Some(signed("2.1.0")));
        st.given_up = Some("2.1.0".into());
        assert_eq!(st.to_stage(true), None);
        st.shown = Some(signed("2.2.0"));
        assert!(
            st.to_stage(true).is_some(),
            "a newer release is tried afresh"
        );
        let mut dismissed = installable(Some(signed("2.1.0")));
        dismissed.dismiss();
        assert_eq!(
            dismissed.to_stage(true),
            None,
            "a dismissed notice downloads nothing"
        );
    }

    /// The notice's offer: the button only for the staged release, a
    /// "downloading" line while the install is on its way, and the release
    /// page otherwise.
    #[test]
    fn the_notice_offers_what_this_copy_can_do() {
        assert_eq!(UpdateState::default().phase(), 0, "nothing shown");
        // A remembered update at launch: the re-fetch is on its way to the
        // file list, unless it gets no answer.
        let mut st = installable(Some(release("2.1.0")));
        st.checking = true;
        assert_eq!(st.phase(), 1);
        st.finish(None, false);
        assert_eq!(st.phase(), 0, "offline: the release page");
        // Answered with the signed files: downloading, then ready.
        st.finish(Some(Some(signed("2.1.0"))), false);
        st.staging = true;
        assert_eq!(st.phase(), 1);
        st.staging = false;
        st.ready = Some(Ready {
            version: "2.1.0".into(),
            binary: PathBuf::from("/opt/gawk/.gawk-update/gawk-broadcast-linux"),
        });
        assert_eq!(st.phase(), 2);
        // A newer release than the ready one: no button until it is staged.
        st.shown = Some(signed("2.2.0"));
        assert_eq!(st.phase(), 0);
        st.staging = true;
        assert_eq!(st.phase(), 1);

        // No in-place install here (macOS), or given up: the release page,
        // even while a check runs.
        let macos = UpdateState {
            shown: Some(release("2.1.0")),
            checking: true,
            ..Default::default()
        };
        assert_eq!(macos.phase(), 0);
        let mut gave_up = installable(Some(release("2.1.0")));
        gave_up.given_up = Some("2.1.0".into());
        gave_up.checking = true;
        assert_eq!(gave_up.phase(), 0);
    }

    /// Check now retries what this run gave up on, so a download cut off
    /// once is not stuck behind the release page until a restart. An
    /// automatic check does not.
    #[test]
    fn check_now_retries_a_failed_download() {
        let mut st = installable(Some(signed("2.1.0")));
        st.given_up = Some("2.1.0".into());
        st.note = DOWNLOAD_FAILED_NOTE.into();
        st.finish(Some(Some(signed("2.1.0"))), false);
        assert_eq!(st.to_stage(true), None, "the automatic check keeps it");
        assert!(st.request_manual());
        st.finish(Some(Some(signed("2.1.0"))), true);
        assert_eq!(st.to_stage(true), Some(signed("2.1.0")));
        assert_eq!(st.note, "", "the old failure no longer applies");
    }

    /// The swap worked but the new build did not start. It is on disk, so
    /// nothing downloads again this run, Check now included, and the note
    /// keeps saying to start the app again. A second Windows swap would
    /// fail on the running `<exe>.old` and call the update not installed.
    #[test]
    fn an_installed_update_is_not_downloaded_again() {
        let mut st = installable(Some(signed("2.1.0")));
        st.relaunch_failed("2.1.0");
        let note = st.note.clone();
        assert!(st.request_manual());
        st.finish(Some(Some(signed("2.1.0"))), true);
        assert_eq!(st.to_stage(true), None, "Check now leaves it installed");
        assert_eq!(st.note, note, "and still says to start the app again");
        st.finish(Some(Some(signed("2.2.0"))), false);
        assert_eq!(st.to_stage(true), None, "nor a newer one, until a restart");
        st.shown = Some(release("2.2.0"));
        st.checking = true;
        assert_eq!(st.phase(), 0, "no download is on its way");
    }

    #[test]
    fn a_deb_install_is_told_the_package_and_the_command() {
        assert_eq!(
            deb_note(&signed("2.1.0")),
            "Installed from the .deb: download gawk-broadcast_2.1.0_amd64.deb, then run \
             sudo apt install ./gawk-broadcast_2.1.0_amd64.deb"
        );
        // No .deb on the release (a soft attach): the plain R45 line.
        assert_eq!(deb_note(&release("2.1.0")), "");
    }
}
