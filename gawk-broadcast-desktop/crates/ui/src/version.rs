//! Which build of the broadcaster is running.
//!
//! Two values, deliberately not one — the same split as the Go broadcaster's
//! `internal/version`:
//!
//! * [`RELEASE`] is the workspace version release-please maintains in
//!   `Cargo.toml`. It is what goes on the telemetry wire, because
//!   gawk-telemetry groups sessions by `appVersion` and a per-build suffix
//!   would shatter every group into rows of one (docs/33 D15).
//! * [`display`] is what a human reads: the release plus the commit it was
//!   built from. There is no tag-triggered release build for this component —
//!   every EXE anyone runs is a CI artifact off main or a PR, or a local
//!   build — so a bare "1.0.0" in the window would be a lie on every copy in
//!   existence. The commit is the part that identifies the build.
//!
//! No `.dirty` marker here, unlike the Linux side. Go's `-buildvcs` recomputes
//! cleanliness on every build; a `git status` in build.rs would be frozen at
//! the last time Cargo decided to rerun the script, and a *stale* dirty flag
//! is worse than none — it is the one thing you would trust when checking
//! whether your edit made it into the binary.

/// The last released version of this component, maintained by release-please
/// in the workspace `Cargo.toml`.
pub const RELEASE: &str = env!("CARGO_PKG_VERSION");

/// git's classic abbreviation: unique enough in a repo this size, short enough
/// to sit in a window header.
const SHORT_REV_LEN: usize = 7;

static BUILD_REV: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// Hands over the commit this binary was built from, first thing in the
/// shell's `main`: `set_build_rev(option_env!("GAWK_BUILD_REV"))`, with the
/// variable stamped by the shell's own build.rs (crates/ui/build_rev.rs).
///
/// The shell stamps it rather than this crate so that this crate's compile
/// does not change with every commit — build_rev.rs has the measurements. A
/// second call is ignored: there is one build per binary.
pub fn set_build_rev(rev: Option<&'static str>) {
    if let Some(rev) = rev {
        let _ = BUILD_REV.set(rev);
    }
}

/// The build string: `1.0.0+g1a2b3c4`, or a bare `1.0.0` when the build had no
/// VCS information (a source-tarball build) or no shell handed one over (the
/// tests).
///
/// No leading `v` — callers that want one prepend it. This value also lands in
/// the diagnostics JSON, where a `v` would be noise.
pub fn display() -> String {
    compose(RELEASE, BUILD_REV.get().copied().unwrap_or(""))
}

/// The whole format, split out from the environment lookup so it can be tested
/// without rebuilding the crate under different env vars.
fn compose(release: &str, rev: &str) -> String {
    let rev = rev.trim();
    if rev.is_empty() {
        // Nothing to add, and "+gunknown" would be worse than silence: it
        // looks like a commit until you try to look it up.
        return release.to_string();
    }
    let short: String = rev.chars().take(SHORT_REV_LEN).collect();
    // "+" is SemVer build metadata, ignored for precedence — which is the
    // honest reading: this is the 1.0.0 line, at this commit. A "-dev."
    // pre-release suffix would sort *before* 1.0.0, i.e. backwards.
    format!("{release}+g{short}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_formats() {
        assert_eq!(compose("1.0.0", ""), "1.0.0");
        assert_eq!(compose("1.0.0", "   "), "1.0.0");
        assert_eq!(
            compose("1.0.0", "2986a7ffc842204b0648b4cb0e0082642d0bd78f"),
            "1.0.0+g2986a7f"
        );
        assert_eq!(compose("1.0.0", "abc12"), "1.0.0+gabc12");
    }

    /// Whatever the VCS situation of the machine running the tests, the build
    /// string leads with the release — the window header and the diagnostics
    /// dump both rely on that prefix being the thing you can look up in the
    /// changelog.
    #[test]
    fn display_starts_with_the_release() {
        let got = display();
        assert!(
            got.starts_with(RELEASE),
            "{got} should start with {RELEASE}"
        );
        let rest = &got[RELEASE.len()..];
        assert!(
            rest.is_empty() || rest.starts_with("+g"),
            "{got}: suffix {rest} is neither empty nor a +g revision"
        );
    }

    /// The R2 lesson, applied to versioning: a value that is wired everywhere
    /// except where it ships is worse than no value. `RELEASE` comes from the
    /// workspace `Cargo.toml`, which release-please updates through a generic
    /// extra-files entry — a mechanism that fails *silently* if the annotation
    /// comment is reformatted or the config entry is dropped, leaving the
    /// window showing a version that has not existed for six releases. This
    /// turns that into a red release PR.
    #[test]
    fn release_matches_the_manifest() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../.release-please-manifest.json"
        );
        let Ok(raw) = std::fs::read_to_string(path) else {
            // Building from a source tarball of this workspace alone. Nothing
            // to check against, and nothing wrong.
            return;
        };
        let manifest: serde_json::Value = serde_json::from_str(&raw).expect("manifest is JSON");
        let want = manifest["gawk-broadcast-desktop"]
            .as_str()
            .expect("manifest has a gawk-broadcast-desktop entry");
        assert_eq!(
            RELEASE, want,
            "Cargo.toml says {RELEASE} but .release-please-manifest.json says {want} — \
             release-please updated one and not the other; check the extra-files entry \
             and the x-release-please-version comment in the workspace Cargo.toml"
        );
    }

    /// The names of the workspace's own crates, from its `members` list.
    /// Not every `gawk-*` package `Cargo.lock` lists without a `source`:
    /// since R95 (docs/99 D1) that also takes in gawk-rust-core's crates,
    /// which are path dependencies here and never follow this release.
    fn workspace_crates() -> Vec<String> {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let manifest = std::fs::read_to_string(format!("{root}/Cargo.toml"))
            .expect("the workspace Cargo.toml");
        let members = manifest
            .split_once("members = [")
            .and_then(|(_, rest)| rest.split_once(']'))
            .map(|(list, _)| list)
            .expect("a members list");
        members
            .split(',')
            .map(|m| m.trim().trim_matches('"'))
            .filter(|m| !m.is_empty())
            .map(|member| {
                let raw = std::fs::read_to_string(format!("{root}/{member}/Cargo.toml"))
                    .unwrap_or_else(|e| panic!("{member}/Cargo.toml: {e}"));
                raw.lines()
                    .find_map(|l| l.strip_prefix("name = "))
                    .unwrap_or_else(|| panic!("{member} has no package name"))
                    .trim_matches('"')
                    .to_string()
            })
            .collect()
    }

    /// Every `toml` extra-file, in any package, that resolves to `lock`
    /// (repo-relative): (package, jsonpath). A path starting with `/` is
    /// release-please's repo-root form; any other is relative to its package.
    fn lock_bumps(config: &serde_json::Value, lock: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for (package, spec) in config["packages"].as_object().expect("packages") {
            for f in spec["extra-files"].as_array().into_iter().flatten() {
                let Some(path) = f["path"].as_str() else {
                    continue;
                };
                let resolved = match path.strip_prefix('/') {
                    Some(root) => root.to_string(),
                    None => format!("{package}/{path}"),
                };
                if resolved == lock {
                    let jsonpath = f["jsonpath"].as_str().unwrap_or_default();
                    out.push((package.clone(), jsonpath.to_string()));
                }
            }
        }
        out
    }

    /// The `gawk-*` packages `Cargo.lock` lists from gawk-rust-core: path
    /// dependencies outside this workspace.
    fn core_crates_in_lock() -> Vec<String> {
        let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../Cargo.lock"))
            .expect("the workspace Cargo.lock");
        raw.split("[[package]]")
            .skip(1)
            .filter(|block| !block.contains("\nsource = "))
            .filter_map(|block| {
                let name = block.lines().find_map(|l| l.strip_prefix("name = "))?;
                Some(name.trim_matches('"').to_string())
            })
            .filter(|name| name.starts_with("gawk-"))
            .filter(|name| !workspace_crates().contains(name))
            .collect()
    }

    /// release-please's `simple` release type rewrites only the annotated
    /// line in Cargo.toml, so Cargo.lock kept saying 1.8.0 through the 2.0.0
    /// release and every local build dirtied the tree. A `toml` extra-file
    /// now bumps the lock's workspace entries, by name — so every workspace
    /// crate must be in its jsonpath, or a new crate's entry silently stops
    /// following the release. (The versions themselves cannot be checked
    /// from a test: cargo corrects the lock before it compiles anything. The
    /// host clippy job's `--locked` is that guard.)
    #[test]
    fn every_workspace_crate_is_in_the_lockfile_bump() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../release-please-config.json"
        );
        let Ok(raw) = std::fs::read_to_string(path) else {
            return; // a source tarball of this workspace alone
        };
        let config: serde_json::Value = serde_json::from_str(&raw).expect("config is JSON");
        let jsonpath = config["packages"]["gawk-broadcast-desktop"]["extra-files"]
            .as_array()
            .expect("extra-files")
            .iter()
            .find(|f| f["path"] == "Cargo.lock")
            .and_then(|f| f["jsonpath"].as_str())
            .expect("a Cargo.lock extra-file with a jsonpath");
        let members = workspace_crates();
        assert!(members.len() >= 4, "found only {members:?}");
        for name in members {
            assert!(
                jsonpath.contains(&format!("@.name.value==\"{name}\"")),
                "{name} is missing from the Cargo.lock jsonpath in release-please-config.json"
            );
        }
        // And the other way round: gawk-rust-core's crates stay at their
        // own, never-bumped version (docs/99 D1). Bumping them here would
        // leave the lock disagreeing with their manifests, and every
        // `--locked` step of the release PR red. Every package's entries are
        // read, root-relative ones included: before R95 the desktop package
        // itself bumped the shared crates in /gawk-ios/rust/Cargo.lock.
        let core = core_crates_in_lock();
        assert!(core.len() >= 5, "found only {core:?}");
        let bumps = lock_bumps(&config, "gawk-broadcast-desktop/Cargo.lock");
        assert!(!bumps.is_empty(), "no extra-file bumps this lock");
        for (package, path) in bumps {
            for name in &core {
                assert!(
                    !path.contains(&format!("@.name.value==\"{name}\"")),
                    "{name} is a gawk-rust-core crate: {package}'s Cargo.lock jsonpath must not bump it"
                );
            }
        }
    }
}
