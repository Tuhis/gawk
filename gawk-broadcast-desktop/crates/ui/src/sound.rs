//! A call share's sound (R97, docs/100 D25, OD11): the desktop app opened
//! from a call's "Share from the desktop app" link (`share=`). The call
//! plays in the browser, so its sound must not go back out with the share,
//! or everyone hears themselves twice.
//!
//! - **A window** defaults to that app's sound — per-app capture, as an
//!   ordinary share does — labelled with the app's name, never "this app",
//!   which reads as gawk itself. On Linux the portal doesn't say whose window
//!   it was ([`Pick::UnnamedWindow`]), so the sheet lists the apps playing
//!   sound, as docs/58 D9's does, and the default leaves the browser out.
//! - **A whole screen** defaults to **Everything except the browser**. Where
//!   the platform can't leave the browser out ([`Support`]), it falls back
//!   to **Everything**, with the warning on the Sound row (§6).
//! - **The Sound row's Change** opens "Whose audio?" on every platform. The
//!   choice is made on the ready screen before Start; while live the same
//!   sheet switches only the audio lane. It is **not remembered**: every new
//!   pick starts from its default.
//!
//! An ordinary broadcast (no `share=`) never reaches this module.
//!
//! Everything here is decision and wording: pure, and tested on any host.
//! Whether each platform's mechanism really keeps the call out is AJ14's
//! measurement on real machines.

/// What is being shared, as far as sound is concerned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pick {
    /// One window whose app the platform knows (`app` its name, `None`
    /// when unknown): Windows' picker, macOS's SCK window or app filter.
    Window { app: Option<String> },
    /// One window whose app nobody knows: Linux's portal (docs/58 D9).
    UnnamedWindow,
    /// A whole screen or display.
    Screen,
}

/// Whose sound goes out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    /// The shared window's app (Windows process loopback, macOS's filter).
    App,
    /// One application from the list of apps playing sound (Linux), by its
    /// binary.
    Listed(String),
    /// Every app but the browser.
    ExceptBrowser,
    /// Everything, the call included.
    Everything,
    /// Video only.
    NoAudio,
}

/// What this platform can do for a call share.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Support {
    /// The platform can leave the browser out of whole-system audio. When
    /// false, a screen falls back to Everything, with the warning.
    pub except_browser: bool,
    /// A window share can send everything instead. macOS can't without
    /// re-picking a display (docs/54 D6: system audio comes from a display
    /// filter), so its window sheet has no Everything row.
    pub window_everything: bool,
}

impl Default for Support {
    /// Nothing special: the browser can't be left out, and a window can
    /// send everything.
    fn default() -> Self {
        Self {
            except_browser: false,
            window_everything: true,
        }
    }
}

/// One app playing sound, for [`Pick::UnnamedWindow`]'s list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listed {
    pub binary: String,
    pub name: String,
    pub streams: usize,
}

/// One row of the call-share "Whose audio?" sheet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SheetRow {
    pub choice: Choice,
    pub title: String,
    pub sub: String,
    /// The sub line is a warning (Everything's).
    pub warn: bool,
}

pub const SHEET_TITLE: &str = "Whose audio?";
pub const SHEET_SUBTITLE: &str = "You're sharing into a call. The browser plays the call, so it's left out unless you choose Everything.";
/// Everything's warning: the call goes back out.
pub const EVERYTHING_WARNING: &str = "Includes the call: people will hear themselves twice";

/// The default for what was picked (D25).
pub fn default_choice(pick: &Pick, support: Support) -> Choice {
    match pick {
        Pick::Window { .. } => Choice::App,
        Pick::UnnamedWindow | Pick::Screen if support.except_browser => Choice::ExceptBrowser,
        Pick::UnnamedWindow | Pick::Screen => Choice::Everything,
    }
}

/// The app's name, when it has a usable one.
fn app_name(pick: &Pick) -> Option<&str> {
    match pick {
        Pick::Window { app: Some(a) } if !a.trim().is_empty() => Some(a.trim()),
        _ => None,
    }
}

/// The sheet's rows for `pick`, in order: the window's app (a named
/// window), or the apps playing sound (an unnamed window); then Everything
/// except the browser (where supported); Everything; No audio. A screen
/// has no app row.
pub fn rows(pick: &Pick, support: Support, listed: &[Listed]) -> Vec<SheetRow> {
    let mut out = Vec::new();
    match pick {
        Pick::Window { .. } => out.push(SheetRow {
            choice: Choice::App,
            title: match app_name(pick) {
                Some(a) => format!("{a} only"),
                None => "Shared window only".into(),
            },
            sub: "Sound from the window you share".into(),
            warn: false,
        }),
        Pick::UnnamedWindow => out.extend(listed.iter().map(|a| SheetRow {
            choice: Choice::Listed(a.binary.clone()),
            title: a.name.clone(),
            sub: format!(
                "{} · {}",
                a.binary,
                if a.streams == 1 {
                    "1 stream".to_string()
                } else {
                    format!("{} streams", a.streams)
                }
            ),
            warn: false,
        })),
        Pick::Screen => {}
    }
    if support.except_browser {
        out.push(SheetRow {
            choice: Choice::ExceptBrowser,
            title: "Everything except the browser".into(),
            sub: "What you hear on this computer, without the call".into(),
            warn: false,
        });
    }
    let window = matches!(pick, Pick::Window { .. });
    if !window || support.window_everything {
        out.push(SheetRow {
            choice: Choice::Everything,
            title: "Everything".into(),
            sub: EVERYTHING_WARNING.into(),
            warn: true,
        });
    }
    out.push(SheetRow {
        choice: Choice::NoAudio,
        title: "No audio".into(),
        sub: "Video only".into(),
        warn: false,
    });
    out
}

/// The ready screen's Sound row: the line, and whether it is a warning.
pub fn ready_line(pick: &Pick, choice: &Choice, listed: &[Listed]) -> (String, bool) {
    match choice {
        Choice::App => (
            match app_name(pick) {
                Some(a) => format!("Only {a}'s sound · follows what you share"),
                None => "Only the shared app's sound · follows what you share".into(),
            },
            false,
        ),
        Choice::Listed(b) => (
            match listed.iter().find(|a| &a.binary == b) {
                Some(a) => format!("Only {}'s sound", a.name),
                None => format!("Only {b}'s sound, once it plays"),
            },
            false,
        ),
        Choice::ExceptBrowser => (
            "Everything except the browser · the call stays out".into(),
            false,
        ),
        Choice::Everything => (
            "Everything · includes the call: people will hear themselves twice".into(),
            true,
        ),
        Choice::NoAudio => ("No audio · video only".into(), false),
    }
}

/// The Live page's Sound row while audio is `active`: what is going out.
/// Other states keep the shell's own wording (no audio, an error).
pub fn live_line(pick: &Pick, choice: &Choice, listed: &[Listed]) -> String {
    match choice {
        Choice::App => match app_name(pick) {
            Some(a) => format!("{a}'s sound"),
            None => "The shared app's sound".into(),
        },
        Choice::Listed(b) => match listed.iter().find(|a| &a.binary == b) {
            Some(a) => format!("{}'s sound", a.name),
            None => format!("{b}'s sound"),
        },
        Choice::ExceptBrowser => "Everything except the browser".into(),
        Choice::Everything => "Everything, including the call".into(),
        Choice::NoAudio => "No audio (turned off)".into(),
    }
}

/// What a share's sound is now: the pick it follows and the choice for it.
/// The choice follows the pick — a new pick starts from its default — and
/// nothing is remembered beyond this share.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CallSound {
    pick: Option<Pick>,
    choice: Option<Choice>,
    /// The person chose on the sheet for this pick.
    chosen: bool,
}

impl CallSound {
    /// Follows the platform's current pick. A different pick (another
    /// window, a screen instead) starts from its default; the same pick
    /// keeps what the person chose — unless the platform can no longer
    /// honour it (the browser can't be left out any more).
    pub fn sync(&mut self, pick: Option<Pick>, support: Support) {
        if pick != self.pick {
            self.pick = pick;
            self.chosen = false;
            self.choice = self.pick.as_ref().map(|p| default_choice(p, support));
            return;
        }
        let Some(p) = &self.pick else { return };
        let unsupported = self.choice == Some(Choice::ExceptBrowser) && !support.except_browser;
        if unsupported || (!self.chosen && self.choice != Some(default_choice(p, support))) {
            self.chosen = false;
            self.choice = Some(default_choice(p, support));
        }
    }

    /// The person chose on the sheet.
    pub fn choose(&mut self, choice: Choice) {
        if self.pick.is_some() {
            self.choice = Some(choice);
            self.chosen = true;
        }
    }

    pub fn pick(&self) -> Option<&Pick> {
        self.pick.as_ref()
    }

    pub fn choice(&self) -> Option<&Choice> {
        self.choice.as_ref()
    }

    /// The share is over: the next one starts from its default.
    pub fn clear(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const YES: Support = Support {
        except_browser: true,
        window_everything: true,
    };
    const NO: Support = Support {
        except_browser: false,
        window_everything: true,
    };
    /// macOS: no exclusion, and a window can't send everything.
    const MAC: Support = Support {
        except_browser: false,
        window_everything: false,
    };

    fn rl() -> Pick {
        Pick::Window {
            app: Some("Rocket League".into()),
        }
    }

    fn titles(rows: &[SheetRow]) -> Vec<&str> {
        rows.iter().map(|r| r.title.as_str()).collect()
    }

    #[test]
    fn a_window_defaults_to_its_apps_sound() {
        assert_eq!(default_choice(&rl(), YES), Choice::App);
        assert_eq!(default_choice(&rl(), NO), Choice::App);
        assert_eq!(
            default_choice(&Pick::Window { app: None }, YES),
            Choice::App
        );
    }

    #[test]
    fn a_screen_defaults_to_everything_except_the_browser() {
        assert_eq!(default_choice(&Pick::Screen, YES), Choice::ExceptBrowser);
        // Linux's unnamed window too: the sheet lists the apps, and until
        // one is chosen the call stays out.
        assert_eq!(
            default_choice(&Pick::UnnamedWindow, YES),
            Choice::ExceptBrowser
        );
    }

    #[test]
    fn without_support_a_screen_falls_back_to_everything_with_the_warning() {
        assert_eq!(default_choice(&Pick::Screen, NO), Choice::Everything);
        let (line, warn) = ready_line(&Pick::Screen, &Choice::Everything, &[]);
        assert!(warn);
        assert_eq!(
            line,
            "Everything · includes the call: people will hear themselves twice"
        );
        // The sheet doesn't offer what can't be done.
        let r = rows(&Pick::Screen, NO, &[]);
        assert_eq!(titles(&r), ["Everything", "No audio"]);
    }

    #[test]
    fn a_named_window_sheet_has_the_app_row_first() {
        let r = rows(&rl(), YES, &[]);
        assert_eq!(
            titles(&r),
            [
                "Rocket League only",
                "Everything except the browser",
                "Everything",
                "No audio"
            ]
        );
        assert_eq!(r[0].sub, "Sound from the window you share");
        assert_eq!(r[1].sub, "What you hear on this computer, without the call");
        assert_eq!(
            r[2].sub,
            "Includes the call: people will hear themselves twice"
        );
        assert!(r[2].warn);
        assert!(!r[0].warn && !r[1].warn && !r[3].warn);
        assert_eq!(r[3].sub, "Video only");
        assert!(titles(&r).iter().all(|t| !t.contains("This app")));
    }

    #[test]
    fn a_macos_window_sheet_has_no_everything_row() {
        assert_eq!(
            titles(&rows(&rl(), MAC, &[])),
            ["Rocket League only", "No audio"]
        );
        // A display still offers Everything, which is then its default.
        assert_eq!(
            titles(&rows(&Pick::Screen, MAC, &[])),
            ["Everything", "No audio"]
        );
        assert_eq!(default_choice(&Pick::Screen, MAC), Choice::Everything);
        assert_eq!(default_choice(&rl(), MAC), Choice::App);
    }

    #[test]
    fn an_unnamed_window_says_shared_window_only() {
        for app in [None, Some(" ".to_string())] {
            let r = rows(&Pick::Window { app }, YES, &[]);
            assert_eq!(r[0].title, "Shared window only");
            assert_eq!(r[0].choice, Choice::App);
        }
    }

    #[test]
    fn a_screen_sheet_has_no_app_row() {
        let r = rows(&Pick::Screen, YES, &[]);
        assert_eq!(
            titles(&r),
            ["Everything except the browser", "Everything", "No audio"]
        );
        assert!(r.iter().all(|r| r.choice != Choice::App));
    }

    #[test]
    fn a_linux_window_sheet_lists_the_apps_playing() {
        let listed = [
            Listed {
                binary: "supertuxkart".into(),
                name: "SuperTuxKart".into(),
                streams: 1,
            },
            Listed {
                binary: "spotify".into(),
                name: "Spotify".into(),
                streams: 2,
            },
        ];
        let r = rows(&Pick::UnnamedWindow, YES, &listed);
        assert_eq!(
            titles(&r),
            [
                "SuperTuxKart",
                "Spotify",
                "Everything except the browser",
                "Everything",
                "No audio"
            ]
        );
        assert_eq!(r[0].sub, "supertuxkart · 1 stream");
        assert_eq!(r[1].sub, "spotify · 2 streams");
        assert_eq!(r[0].choice, Choice::Listed("supertuxkart".into()));
        assert_eq!(
            ready_line(&Pick::UnnamedWindow, &r[0].choice, &listed).0,
            "Only SuperTuxKart's sound"
        );
        assert_eq!(
            ready_line(&Pick::UnnamedWindow, &Choice::Listed("x".into()), &[]).0,
            "Only x's sound, once it plays"
        );
    }

    #[test]
    fn the_sound_row_names_the_choice() {
        assert_eq!(
            ready_line(&rl(), &Choice::App, &[]),
            (
                "Only Rocket League's sound · follows what you share".into(),
                false
            )
        );
        assert_eq!(
            ready_line(&Pick::Window { app: None }, &Choice::App, &[]).0,
            "Only the shared app's sound · follows what you share"
        );
        assert_eq!(
            ready_line(&Pick::Screen, &Choice::ExceptBrowser, &[]),
            (
                "Everything except the browser · the call stays out".into(),
                false
            )
        );
        assert_eq!(
            ready_line(&Pick::Screen, &Choice::NoAudio, &[]),
            ("No audio · video only".into(), false)
        );
        assert_eq!(live_line(&rl(), &Choice::App, &[]), "Rocket League's sound");
        assert_eq!(
            live_line(&Pick::Screen, &Choice::ExceptBrowser, &[]),
            "Everything except the browser"
        );
        assert_eq!(
            live_line(&Pick::Screen, &Choice::Everything, &[]),
            "Everything, including the call"
        );
    }

    #[test]
    fn the_choice_follows_the_pick_and_is_not_remembered() {
        let mut s = CallSound::default();
        assert_eq!(s.choice(), None, "nothing picked, nothing chosen");
        s.sync(Some(Pick::Screen), YES);
        assert_eq!(s.choice(), Some(&Choice::ExceptBrowser));
        s.choose(Choice::Everything);
        s.sync(Some(Pick::Screen), YES);
        assert_eq!(s.choice(), Some(&Choice::Everything), "kept for this pick");
        // A window instead: its own default.
        s.sync(Some(rl()), YES);
        assert_eq!(s.choice(), Some(&Choice::App));
        // Back to the screen: its default again, not the earlier choice.
        s.sync(Some(Pick::Screen), YES);
        assert_eq!(s.choice(), Some(&Choice::ExceptBrowser));
        // The share ends; the next starts from the default.
        s.choose(Choice::NoAudio);
        s.clear();
        s.sync(Some(Pick::Screen), YES);
        assert_eq!(s.choice(), Some(&Choice::ExceptBrowser));
    }

    #[test]
    fn a_choice_the_platform_cannot_keep_falls_back_to_the_default() {
        let mut s = CallSound::default();
        s.sync(Some(rl()), YES);
        s.choose(Choice::ExceptBrowser);
        s.sync(Some(rl()), NO);
        assert_eq!(s.choice(), Some(&Choice::App));
        // An untouched default follows support both ways.
        let mut s = CallSound::default();
        s.sync(Some(Pick::Screen), NO);
        assert_eq!(s.choice(), Some(&Choice::Everything));
        s.sync(Some(Pick::Screen), YES);
        assert_eq!(s.choice(), Some(&Choice::ExceptBrowser));
        // A choice with nothing picked is ignored.
        let mut s = CallSound::default();
        s.choose(Choice::NoAudio);
        assert_eq!(s.choice(), None);
    }
}
