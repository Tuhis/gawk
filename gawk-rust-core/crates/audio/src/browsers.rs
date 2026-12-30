//! Which processes are web browsers, for a call share's "Everything except
//! the browser" (R97, docs/100 D25). The call's voices come from the
//! browser and the desktop app can't tell which tab is the call, so the
//! whole browser is left out.
//!
//! Portable on purpose: the lists and the decisions test on any host, and
//! each platform's capture only asks the question its own API can answer —
//! an executable name on Windows (WASAPI audio sessions), a bundle ID on
//! macOS, `application.process.binary` on Linux (PipeWire).
//!
//! Whether each mechanism really keeps the call out is AJ14's measurement,
//! on real machines; these are the decisions, not the proof.

use std::collections::{BTreeMap, HashMap};

/// A browser this module knows, under each platform's identity for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Browser {
    /// What the sheet calls it: "Firefox is still heard: …".
    pub name: &'static str,
    /// Windows executable names, lowercase, with `.exe`.
    pub exes: &'static [&'static str],
    /// macOS bundle IDs.
    pub bundle_ids: &'static [&'static str],
    /// Linux `application.process.binary` values (the basename).
    pub binaries: &'static [&'static str],
}

/// The browsers we leave out. The order is the tie-break when two play at
/// once with the same number of sessions (see [`choose_exclusion`]).
pub const BROWSERS: &[Browser] = &[
    Browser {
        name: "Chrome",
        exes: &["chrome.exe"],
        bundle_ids: &[
            "com.google.Chrome",
            "com.google.Chrome.beta",
            "com.google.Chrome.dev",
            "com.google.Chrome.canary",
        ],
        binaries: &[
            "chrome",
            "google-chrome",
            "google-chrome-stable",
            "google-chrome-beta",
            "google-chrome-unstable",
        ],
    },
    Browser {
        name: "Edge",
        exes: &["msedge.exe"],
        bundle_ids: &[
            "com.microsoft.edgemac",
            "com.microsoft.edgemac.Beta",
            "com.microsoft.edgemac.Dev",
            "com.microsoft.edgemac.Canary",
        ],
        binaries: &["msedge", "microsoft-edge", "microsoft-edge-stable"],
    },
    Browser {
        name: "Firefox",
        exes: &["firefox.exe"],
        bundle_ids: &[
            "org.mozilla.firefox",
            "org.mozilla.firefoxdeveloperedition",
            "org.mozilla.nightly",
        ],
        binaries: &["firefox", "firefox-bin", "firefox-esr", "firefox-nightly"],
    },
    Browser {
        name: "Safari",
        exes: &[],
        bundle_ids: &["com.apple.Safari", "com.apple.SafariTechnologyPreview"],
        binaries: &[],
    },
    Browser {
        name: "Brave",
        exes: &["brave.exe"],
        bundle_ids: &["com.brave.Browser", "com.brave.Browser.beta"],
        binaries: &["brave", "brave-browser"],
    },
    Browser {
        name: "Opera",
        exes: &["opera.exe", "opera_gx.exe"],
        bundle_ids: &["com.operasoftware.Opera", "com.operasoftware.OperaGX"],
        binaries: &["opera"],
    },
    Browser {
        name: "Vivaldi",
        exes: &["vivaldi.exe"],
        bundle_ids: &["com.vivaldi.Vivaldi"],
        binaries: &["vivaldi", "vivaldi-bin", "vivaldi-stable"],
    },
    Browser {
        name: "Arc",
        exes: &["arc.exe"],
        bundle_ids: &["company.thebrowser.Browser"],
        binaries: &[],
    },
    Browser {
        name: "Chromium",
        exes: &["chromium.exe"],
        bundle_ids: &["org.chromium.Chromium"],
        binaries: &["chromium", "chromium-browser"],
    },
    Browser {
        name: "Yandex Browser",
        // Its executable is the generic "browser.exe": too common a name to
        // leave out on sight.
        exes: &[],
        bundle_ids: &["ru.yandex.desktop.yandex-browser"],
        binaries: &["yandex-browser"],
    },
    Browser {
        name: "Zen",
        exes: &["zen.exe"],
        bundle_ids: &["app.zen-browser.zen"],
        binaries: &["zen", "zen-bin"],
    },
    Browser {
        name: "LibreWolf",
        exes: &["librewolf.exe"],
        bundle_ids: &["io.gitlab.librewolf-community"],
        binaries: &["librewolf"],
    },
    Browser {
        name: "Waterfox",
        exes: &["waterfox.exe"],
        bundle_ids: &["net.waterfox.waterfox"],
        binaries: &["waterfox"],
    },
    Browser {
        name: "Epiphany",
        exes: &[],
        bundle_ids: &[],
        binaries: &["epiphany", "epiphany-browser"],
    },
];

/// The last path component, either separator: a Windows image path or a
/// Linux binary path both reduce to the name the lists hold.
fn basename(s: &str) -> &str {
    s.rsplit(['/', '\\']).next().unwrap_or(s).trim()
}

/// The browser a Windows executable is (`chrome.exe`, a full image path, any
/// case), if it is one.
pub fn by_exe(exe: &str) -> Option<&'static Browser> {
    let exe = basename(exe).to_ascii_lowercase();
    if exe.is_empty() {
        return None;
    }
    BROWSERS.iter().find(|b| b.exes.contains(&exe.as_str()))
}

/// The browser a macOS bundle ID is, if it is one. Bundle IDs compare
/// case-insensitively, as Launch Services does.
pub fn by_bundle_id(id: &str) -> Option<&'static Browser> {
    let id = id.trim();
    if id.is_empty() {
        return None;
    }
    BROWSERS
        .iter()
        .find(|b| b.bundle_ids.iter().any(|k| k.eq_ignore_ascii_case(id)))
}

/// The browser a PipeWire `application.process.binary` is, if it is one.
/// Flatpak and Snap builds report the same binary names.
pub fn by_binary(binary: &str) -> Option<&'static Browser> {
    let b = basename(binary).to_ascii_lowercase();
    if b.is_empty() {
        return None;
    }
    BROWSERS.iter().find(|x| x.binaries.contains(&b.as_str()))
}

/// Every bundle ID in [`BROWSERS`], for a filter that excludes them all.
pub fn all_bundle_ids() -> Vec<&'static str> {
    BROWSERS
        .iter()
        .flat_map(|b| b.bundle_ids.iter().copied())
        .collect()
}

/// One row of a process table: what the root walk reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub parent: u32,
    /// The executable's file name (`chrome.exe`).
    pub exe: String,
}

/// The table, by PID.
pub type ProcessTable = HashMap<u32, Process>;

/// Builds a [`ProcessTable`] from rows.
pub fn table(rows: impl IntoIterator<Item = Process>) -> ProcessTable {
    rows.into_iter().map(|p| (p.pid, p)).collect()
}

/// The root of `pid`'s browser: walks parent PIDs while the parent is the
/// same executable. A Chromium tab or audio-service process is a child of
/// the browser's main process, and process loopback's exclude mode takes
/// one process *tree*, so the main process is the one to name (D25).
///
/// Bounded and cycle-safe: Windows reuses PIDs, so a parent PID can point
/// at an unrelated, newer process — or back into the chain.
pub fn root_of(pid: u32, procs: &ProcessTable) -> u32 {
    let Some(start) = procs.get(&pid) else {
        return pid;
    };
    let exe = start.exe.to_ascii_lowercase();
    let mut cur = pid;
    let mut seen = vec![pid];
    while let Some(p) = procs.get(&cur) {
        let parent = p.parent;
        if parent == 0 || seen.contains(&parent) {
            break;
        }
        match procs.get(&parent) {
            Some(pp) if pp.exe.to_ascii_lowercase() == exe => {
                seen.push(parent);
                cur = parent;
            }
            _ => break,
        }
    }
    cur
}

/// What "Everything except the browser" leaves out on Windows, and what
/// the sheet says about the rest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exclusion {
    /// The root process whose tree exclude mode leaves out.
    pub pid: u32,
    pub browser: &'static str,
    /// The other browsers playing sound, which exclude mode can't also
    /// leave out (it takes one tree). Empty when there are none.
    pub still_heard: Vec<&'static str>,
}

impl Exclusion {
    /// "Firefox is still heard: only one browser can be left out." — the
    /// sheet's note, or empty.
    pub fn note(&self) -> String {
        still_heard_note(&self.still_heard)
    }
}

/// The sheet's two-browser note (D25): empty with none.
pub fn still_heard_note(names: &[&str]) -> String {
    let who = match names {
        [] => return String::new(),
        [one] => (*one).to_string(),
        [init @ .., last] => format!("{} and {last}", init.join(", ")),
    };
    let verb = if names.len() == 1 { "is" } else { "are" };
    format!("{who} {verb} still heard: only one browser can be left out.")
}

/// Picks the browser tree to leave out, from the PIDs that own audio
/// sessions on the render endpoint (`playing`, active ones first is not
/// required: every listed PID counts once per session) and the process
/// table. The browser with the most sessions wins; a tie goes to the
/// order of [`BROWSERS`] — Chrome before Edge before Firefox — so the
/// choice is stable between the sheet and Start. `None` when no browser
/// owns a session.
///
/// Two processes of the same browser with different roots (two profiles
/// started apart) count as that browser once, under its busiest root.
pub fn choose_exclusion(playing: &[u32], procs: &ProcessTable) -> Option<Exclusion> {
    // browser index → root pid → sessions
    let mut found: BTreeMap<usize, BTreeMap<u32, usize>> = BTreeMap::new();
    for &pid in playing {
        let Some(p) = procs.get(&pid) else { continue };
        let Some(b) = by_exe(&p.exe) else { continue };
        let idx = BROWSERS.iter().position(|x| x == b).expect("listed");
        *found
            .entry(idx)
            .or_default()
            .entry(root_of(pid, procs))
            .or_default() += 1;
    }
    let ranked: Vec<(usize, u32, usize)> = {
        let mut v: Vec<(usize, u32, usize)> = found
            .iter()
            .map(|(&idx, roots)| {
                let total = roots.values().sum();
                let (&root, _) = roots
                    .iter()
                    .max_by_key(|(pid, n)| (**n, std::cmp::Reverse(**pid)))
                    .expect("non-empty");
                (idx, root, total)
            })
            .collect();
        v.sort_by_key(|&(idx, _, total)| (std::cmp::Reverse(total), idx));
        v
    };
    let (&(idx, pid, _), rest) = ranked.split_first()?;
    Some(Exclusion {
        pid,
        browser: BROWSERS[idx].name,
        still_heard: rest.iter().map(|&(i, _, _)| BROWSERS[i].name).collect(),
    })
}

/// With no browser holding an audio session (the call not yet audible), a
/// running browser's main process is still worth leaving out: its first
/// sound would otherwise go out. The first root in [`BROWSERS`] order,
/// lowest PID first.
pub fn any_running_browser(procs: &ProcessTable) -> Option<Exclusion> {
    let mut best: Option<(usize, u32)> = None;
    for p in procs.values() {
        let Some(b) = by_exe(&p.exe) else { continue };
        let idx = BROWSERS.iter().position(|x| x == b).expect("listed");
        let root = root_of(p.pid, procs);
        if best.is_none_or(|(bi, bp)| (idx, root) < (bi, bp)) {
            best = Some((idx, root));
        }
    }
    best.map(|(idx, pid)| Exclusion {
        pid,
        browser: BROWSERS[idx].name,
        still_heard: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, parent: u32, exe: &str) -> Process {
        Process {
            pid,
            parent,
            exe: exe.into(),
        }
    }

    #[test]
    fn windows_executables_are_recognised_by_file_name_in_any_case() {
        for exe in [
            "chrome.exe",
            "msedge.exe",
            "firefox.exe",
            "brave.exe",
            "opera.exe",
            "vivaldi.exe",
            "arc.exe",
        ] {
            assert!(by_exe(exe).is_some(), "{exe}");
        }
        assert_eq!(by_exe("CHROME.EXE").unwrap().name, "Chrome");
        assert_eq!(
            by_exe(r"C:\Program Files\Mozilla Firefox\firefox.exe")
                .unwrap()
                .name,
            "Firefox"
        );
        assert_eq!(by_exe("msedge.exe").unwrap().name, "Edge");
        for not in [
            "RocketLeague.exe",
            "chrome",
            "discord.exe",
            "",
            "spotify.exe",
        ] {
            assert_eq!(by_exe(not), None, "{not}");
        }
    }

    #[test]
    fn macos_bundle_ids_are_recognised() {
        for (id, name) in [
            ("com.google.Chrome", "Chrome"),
            ("com.microsoft.edgemac", "Edge"),
            ("org.mozilla.firefox", "Firefox"),
            ("com.apple.Safari", "Safari"),
            ("com.brave.Browser", "Brave"),
            ("company.thebrowser.Browser", "Arc"),
            ("com.vivaldi.Vivaldi", "Vivaldi"),
            ("com.operasoftware.Opera", "Opera"),
        ] {
            assert_eq!(by_bundle_id(id).map(|b| b.name), Some(name), "{id}");
        }
        assert_eq!(by_bundle_id("COM.APPLE.SAFARI").unwrap().name, "Safari");
        for not in ["com.apple.Music", "com.spotify.client", "fi.ioio.gawk", ""] {
            assert_eq!(by_bundle_id(not), None, "{not}");
        }
        let all = all_bundle_ids();
        assert!(all.contains(&"com.google.Chrome"));
        assert!(all.contains(&"com.apple.Safari"));
    }

    #[test]
    fn linux_process_binaries_are_recognised() {
        for (bin, name) in [
            ("firefox", "Firefox"),
            ("firefox-bin", "Firefox"),
            ("chrome", "Chrome"),
            ("google-chrome-stable", "Chrome"),
            ("chromium", "Chromium"),
            ("brave", "Brave"),
            ("msedge", "Edge"),
            ("/usr/lib/firefox/firefox", "Firefox"),
        ] {
            assert_eq!(by_binary(bin).map(|b| b.name), Some(name), "{bin}");
        }
        for not in ["supertuxkart", "spotify", "mpv", "gawk-broadcast", ""] {
            assert_eq!(by_binary(not), None, "{not}");
        }
    }

    #[test]
    fn the_root_walk_climbs_while_the_parent_is_the_same_executable() {
        // explorer → chrome (main) → chrome (audio service) → chrome (tab)
        let t = table([
            p(4, 0, "System"),
            p(100, 4, "explorer.exe"),
            p(200, 100, "chrome.exe"),
            p(210, 200, "chrome.exe"),
            p(220, 210, "Chrome.exe"),
            p(300, 100, "RocketLeague.exe"),
        ]);
        assert_eq!(root_of(220, &t), 200);
        assert_eq!(root_of(210, &t), 200);
        assert_eq!(root_of(200, &t), 200, "the root is its own root");
        assert_eq!(root_of(300, &t), 300, "a different parent stops the walk");
        assert_eq!(root_of(999, &t), 999, "an unknown PID is itself");
    }

    #[test]
    fn the_root_walk_survives_reused_pids_and_cycles() {
        // A parent PID pointing at a dead process, and a cycle Windows'
        // PID reuse can produce.
        let t = table([
            p(10, 77, "msedge.exe"), // 77 is gone
            p(20, 30, "firefox.exe"),
            p(30, 20, "firefox.exe"),
        ]);
        assert_eq!(root_of(10, &t), 10);
        let r = root_of(20, &t);
        assert!(r == 20 || r == 30, "terminates inside the cycle");
    }

    #[test]
    fn one_browser_playing_is_left_out_by_its_root_with_no_note() {
        let t = table([
            p(100, 4, "explorer.exe"),
            p(200, 100, "chrome.exe"),
            p(210, 200, "chrome.exe"),
            p(300, 100, "RocketLeague.exe"),
        ]);
        let e = choose_exclusion(&[210, 300], &t).unwrap();
        assert_eq!(e.pid, 200);
        assert_eq!(e.browser, "Chrome");
        assert!(e.still_heard.is_empty());
        assert_eq!(e.note(), "");
    }

    #[test]
    fn two_browsers_playing_say_the_other_is_still_heard() {
        let t = table([
            p(100, 4, "explorer.exe"),
            p(200, 100, "chrome.exe"),
            p(210, 200, "chrome.exe"),
            p(500, 100, "firefox.exe"),
            p(510, 500, "firefox.exe"),
        ]);
        // One session each: the tie goes to the list's order, Chrome.
        let e = choose_exclusion(&[510, 210], &t).unwrap();
        assert_eq!(e.browser, "Chrome");
        assert_eq!(e.pid, 200);
        assert_eq!(
            e.note(),
            "Firefox is still heard: only one browser can be left out."
        );
        // Firefox with more sessions wins instead, and Chrome is named.
        let e = choose_exclusion(&[510, 500, 210], &t).unwrap();
        assert_eq!(e.browser, "Firefox");
        assert_eq!(e.pid, 500);
        assert_eq!(
            e.note(),
            "Chrome is still heard: only one browser can be left out."
        );
    }

    #[test]
    fn the_note_lists_every_browser_still_heard() {
        assert_eq!(still_heard_note(&[]), "");
        assert_eq!(
            still_heard_note(&["Firefox", "Edge"]),
            "Firefox and Edge are still heard: only one browser can be left out."
        );
        assert_eq!(
            still_heard_note(&["Firefox", "Edge", "Brave"]),
            "Firefox, Edge and Brave are still heard: only one browser can be left out."
        );
    }

    #[test]
    fn no_browser_session_means_no_exclusion_from_sessions() {
        let t = table([p(300, 100, "RocketLeague.exe"), p(200, 100, "chrome.exe")]);
        assert_eq!(choose_exclusion(&[300], &t), None);
        assert_eq!(choose_exclusion(&[], &t), None);
        // But a running browser is still found for the fallback.
        let e = any_running_browser(&t).unwrap();
        assert_eq!((e.pid, e.browser), (200, "Chrome"));
        assert_eq!(any_running_browser(&table([p(1, 0, "game.exe")])), None);
    }
}
