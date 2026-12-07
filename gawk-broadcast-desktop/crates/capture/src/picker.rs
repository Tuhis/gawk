//! Picker candidates and the alt-tab eligibility filter (docs/38 D6).
//!
//! The in-app picker is structurally required, not a UX preference: the
//! system `GraphicsCapturePicker` returns an opaque item with no HWND and no
//! PID, and process-loopback audio (D8) needs the PID. So the app enumerates
//! top-level windows itself and must reproduce the alt-tab set — every
//! window a user would expect to see, none of the invisible tool/overlay
//! noise `EnumWindows` actually returns.
//!
//! The decision function is pure and portable so the filter is a unit test;
//! the Windows-only enumeration (`wgc::enumerate_windows`) fills
//! [`WindowProps`] from the real APIs and defers every judgment here.

/// Observable properties of a top-level window, as gathered by enumeration.
#[derive(Debug, Clone, Default)]
pub struct WindowProps {
    pub title: String,
    /// `IsWindowVisible`.
    pub visible: bool,
    /// DWM cloak state (`DWMWA_CLOAKED` != 0): UWP hosts, suspended apps and
    /// other-virtual-desktop windows are "visible" but composited nowhere.
    pub cloaked: bool,
    /// `WS_EX_TOOLWINDOW`: palettes/overlays that alt-tab also hides.
    pub tool_window: bool,
    /// `WS_EX_APPWINDOW`: forces a taskbar/alt-tab presence and overrides
    /// the owner rule below.
    pub app_window: bool,
    /// The window has an owner (`GW_OWNER` != 0): dialogs and satellites;
    /// alt-tab shows their owner instead.
    pub owned: bool,
    /// It is one of our own windows — sharing the picker would be a mirror
    /// maze.
    pub own_process: bool,
}

/// The alt-tab eligibility rule (docs/38 D6, WB3 acceptance row 1).
///
/// Mirrors the shell's documented behavior: visible, uncloaked, titled,
/// unowned top-level windows, minus `WS_EX_TOOLWINDOW`, with
/// `WS_EX_APPWINDOW` overriding the owner exclusion — and never ourselves.
/// Minimized windows stay listed: WGC delivers nothing for them until
/// restored, but excluding them would make "pick the game, then restore it"
/// impossible; the GUI's `IsIconic` hint owns that honesty (D6).
pub fn alt_tab_eligible(w: &WindowProps) -> bool {
    if !w.visible || w.cloaked || w.own_process || w.title.is_empty() {
        return false;
    }
    if w.tool_window && !w.app_window {
        return false;
    }
    if w.owned && !w.app_window {
        return false;
    }
    true
}

/// A window's icon as raw RGBA — the GUI builds its image type from this
/// directly, no image-codec dependency needed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IconRgba {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// One pickable window. `hwnd`/`pid` are raw so the type stays portable;
/// only the Windows half ever mints or consumes them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowCandidate {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    /// The app that owns the window, as the Sound row names it ("Rocket
    /// League"): see [`app_label`]. Empty when unknown.
    pub app: String,
    pub icon: Option<IconRgba>,
}

impl WindowCandidate {
    /// The same row as `other` as the picker draws it: the same window
    /// under the same title, with or without an icon. The pixels are not
    /// compared — an icon is read once per row (see [`known_icon`]).
    pub fn same_row(&self, other: &Self) -> bool {
        self.hwnd == other.hwnd
            && self.pid == other.pid
            && self.title == other.title
            && self.icon.is_some() == other.icon.is_some()
    }
}

/// Whether two enumerations would draw the same list. The picker polls
/// every second while open and replaces its rows only when this is false,
/// so an unchanged list is never rebuilt under the pointer.
pub fn same_windows(a: &[WindowCandidate], b: &[WindowCandidate]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.same_row(y))
}

/// The icon an earlier enumeration already read for this window under
/// this title, so a poll does not read every icon again. A window that had
/// none is asked again: an app's first window often sets its icon a moment
/// after it appears, and a 1 s poll sees it in that moment.
pub fn known_icon<'a>(
    prev: &'a [WindowCandidate],
    hwnd: isize,
    pid: u32,
    title: &str,
) -> Option<&'a IconRgba> {
    prev.iter()
        .find(|w| w.hwnd == hwnd && w.pid == pid && w.title == title)
        .and_then(|w| w.icon.as_ref())
}

/// The name the Sound row gives a window's app: the executable's
/// `FileDescription` when it has one, else its file name without the
/// extension, else empty (the row then says "the shared app"). Never "this
/// app", which reads as gawk itself.
pub fn app_label(description: Option<&str>, exe_path: &str) -> String {
    if let Some(d) = description.map(str::trim).filter(|d| !d.is_empty()) {
        return d.to_string();
    }
    let file = exe_path.rsplit(['\\', '/']).next().unwrap_or("");
    match file.rsplit_once('.') {
        Some((stem, ext)) if ext.eq_ignore_ascii_case("exe") => stem.to_string(),
        _ => file.to_string(),
    }
}

/// The app name an earlier enumeration already read for this process, so a
/// poll does not open every process again.
pub fn known_app(prev: &[WindowCandidate], pid: u32) -> Option<&str> {
    prev.iter()
        .find(|w| w.pid == pid && !w.app.is_empty())
        .map(|w| w.app.as_str())
}

/// One pickable monitor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonitorCandidate {
    pub hmonitor: isize,
    /// Friendly name when the API yields one, else the device name
    /// ("\\.\DISPLAY1").
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

impl MonitorCandidate {
    /// The picker line: "Dell U2723QE — 3840×2160 (primary)".
    pub fn label(&self) -> String {
        let mut s = format!("{} — {}×{}", self.name, self.width, self.height);
        if self.primary {
            s.push_str(" (primary)");
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(title: &str) -> WindowProps {
        WindowProps {
            title: title.into(),
            visible: true,
            ..Default::default()
        }
    }

    fn win(hwnd: isize, title: &str, icon: bool) -> WindowCandidate {
        WindowCandidate {
            hwnd,
            pid: 7,
            title: title.into(),
            app: String::new(),
            icon: icon.then(|| IconRgba {
                width: 1,
                height: 1,
                rgba: vec![hwnd as u8, 0, 0, 0xff],
            }),
        }
    }

    // The Sound row names the shared app, never "this app" (which reads as
    // gawk itself): the executable's FileDescription, else its file name
    // without the extension, else nothing (the row falls back to "the
    // shared app").
    #[test]
    fn app_label_names_the_shared_app() {
        let exe = r"C:\Program Files\Epic Games\rocketleague\Binaries\Win64\RocketLeague.exe";
        assert_eq!(app_label(Some("Rocket League"), exe), "Rocket League");
        assert_eq!(app_label(Some("  Rocket League  "), exe), "Rocket League");
        assert_eq!(app_label(None, exe), "RocketLeague");
        assert_eq!(app_label(Some(""), exe), "RocketLeague");
        assert_eq!(app_label(None, r"C:\Tools\obs64.EXE"), "obs64");
        assert_eq!(app_label(None, "Discord"), "Discord");
        assert_eq!(app_label(None, ""), "");
    }

    // A poll does not open every process again: a pid seen before keeps
    // the name it had.
    #[test]
    fn known_app_reuses_the_name_for_the_same_process() {
        let mut a = win(1, "Steam", false);
        a.app = "Steam".into();
        let prev = vec![a];
        assert_eq!(known_app(&prev, 7), Some("Steam"));
        assert_eq!(known_app(&prev, 8), None);
    }

    // The 1 s poll leaves the list alone unless a row would draw differently.
    #[test]
    fn a_poll_changes_the_list_only_when_a_row_would_draw_differently() {
        let a = vec![win(1, "Steam", true), win(2, "Elden Ring", false)];
        let mut b = a.clone();
        b[0].icon.as_mut().unwrap().rgba[0] = 99;
        assert!(same_windows(&a, &b), "icon pixels are not compared");
        assert!(!same_windows(&a, &a[..1]), "a window closed");
        assert!(
            !same_windows(&a, &[a[1].clone(), a[0].clone()]),
            "reordered"
        );
        assert!(!same_windows(
            &a,
            &[win(1, "Steam — Library", true), a[1].clone()]
        ));
        assert!(
            !same_windows(&a, &[a[0].clone(), win(2, "Elden Ring", true)]),
            "icon arrived"
        );
        assert!(
            !same_windows(&a, &[win(3, "Steam", true), a[1].clone()]),
            "new window"
        );
    }

    #[test]
    fn a_known_icon_is_reused_for_the_same_window_and_title_only() {
        let prev = vec![win(1, "Steam", true), win(2, "Elden Ring", false)];
        assert_eq!(known_icon(&prev, 1, 7, "Steam"), prev[0].icon.as_ref());
        assert_eq!(known_icon(&prev, 1, 7, "Steam — Library"), None, "retitled");
        assert_eq!(known_icon(&prev, 1, 8, "Steam"), None, "a reused handle");
        assert_eq!(
            known_icon(&prev, 2, 7, "Elden Ring"),
            None,
            "had none: ask again"
        );
        assert_eq!(known_icon(&prev, 3, 7, "Steam"), None);
    }

    #[test]
    fn plain_titled_visible_windows_are_eligible() {
        assert!(alt_tab_eligible(&plain("Elden Ring")));
    }

    #[test]
    fn invisible_cloaked_untitled_and_own_windows_are_not() {
        assert!(!alt_tab_eligible(&WindowProps {
            visible: false,
            ..plain("Hidden")
        }));
        // Cloaked-but-visible is the UWP/virtual-desktop trap: visibly
        // enumerable, composited nowhere.
        assert!(!alt_tab_eligible(&WindowProps {
            cloaked: true,
            ..plain("Suspended UWP")
        }));
        assert!(!alt_tab_eligible(&plain("")));
        assert!(!alt_tab_eligible(&WindowProps {
            own_process: true,
            ..plain("gawk-broadcast")
        }));
    }

    #[test]
    fn tool_windows_and_owned_dialogs_are_hidden_unless_appwindow_forces_them() {
        assert!(!alt_tab_eligible(&WindowProps {
            tool_window: true,
            ..plain("Palette")
        }));
        assert!(!alt_tab_eligible(&WindowProps {
            owned: true,
            ..plain("Settings dialog")
        }));
        // WS_EX_APPWINDOW is the documented override for both exclusions.
        assert!(alt_tab_eligible(&WindowProps {
            tool_window: true,
            app_window: true,
            ..plain("Forced tool")
        }));
        assert!(alt_tab_eligible(&WindowProps {
            owned: true,
            app_window: true,
            ..plain("Forced owned")
        }));
    }

    #[test]
    fn monitor_label_reads_like_the_picker_line() {
        let m = MonitorCandidate {
            hmonitor: 1,
            name: "Dell U2723QE".into(),
            width: 3840,
            height: 2160,
            primary: true,
        };
        assert_eq!(m.label(), "Dell U2723QE — 3840×2160 (primary)");
    }
}
