//! The `gawk-ios` and `gawk-android` releases bump `rust/Cargo.lock` through
//! a `toml` extra-file whose jsonpath names the workspace's crates one by
//! one: release-please's `simple` type rewrites only the annotated line in
//! Cargo.toml. A crate missing from that list keeps its old version in the
//! lock, and the release PR fails every `--locked` step (gawk-devpub, PR
//! #467). Same guard as the desktop workspace's
//! `every_workspace_crate_is_in_the_lockfile_bump`.
//!
//! Both apps' `uniffi-bindgen` crates include this file as a test module
//! (`tests/release_config.rs`) and say which app they are, so
//! `CARGO_MANIFEST_DIR` is the including crate's.

use std::path::Path;

use super::{APP, MIN_CRATES};

const WORKSPACE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");

/// The workspace's own crates, by package name, from its `members` list.
fn workspace_crates() -> Vec<String> {
    let root = Path::new(WORKSPACE);
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).expect("workspace Cargo.toml");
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
            let crate_manifest = std::fs::read_to_string(root.join(member).join("Cargo.toml"))
                .unwrap_or_else(|e| panic!("{member}/Cargo.toml: {e}"));
            crate_manifest
                .lines()
                .find_map(|l| l.strip_prefix("name = "))
                .unwrap_or_else(|| panic!("{member} has no package name"))
                .trim_matches('"')
                .to_string()
        })
        .collect()
}

#[test]
fn every_workspace_crate_is_in_the_lockfile_bump() {
    let path = Path::new(WORKSPACE).join("../../release-please-config.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return; // a source tarball of this workspace alone
    };
    let config: serde_json::Value = serde_json::from_str(&raw).expect("config is JSON");
    let jsonpath = config["packages"][APP]["extra-files"]
        .as_array()
        .expect("extra-files")
        .iter()
        .find(|f| f["path"] == "rust/Cargo.lock")
        .and_then(|f| f["jsonpath"].as_str())
        .expect("a rust/Cargo.lock extra-file with a jsonpath");
    let crates = workspace_crates();
    assert!(crates.len() >= MIN_CRATES, "found only {crates:?}");
    for name in &crates {
        assert!(
            jsonpath.contains(&format!("@.name.value==\"{name}\"")),
            "{name} is missing from the {APP} rust/Cargo.lock jsonpath in release-please-config.json"
        );
    }
    // And the other way round: gawk-rust-core's crates (path dependencies
    // with no `source` in the lock, but not members) stay at their own,
    // never-bumped version (docs/99 D1). Bumping them would leave the lock
    // disagreeing with their manifests. Every package's entries are read,
    // root-relative ones included: before R95 the desktop package bumped
    // the shared crates in the iOS lock as /gawk-ios/rust/Cargo.lock.
    let lock =
        std::fs::read_to_string(Path::new(WORKSPACE).join("Cargo.lock")).expect("Cargo.lock");
    let core: Vec<String> = lock
        .split("[[package]]")
        .skip(1)
        .filter(|block| !block.contains("\nsource = "))
        .filter_map(|block| block.lines().find_map(|l| l.strip_prefix("name = ")))
        .map(|name| name.trim_matches('"').to_string())
        .filter(|name| name.starts_with("gawk-") && !crates.contains(name))
        .collect();
    assert!(core.len() >= 7, "found only {core:?}");
    let this_lock = format!("{APP}/rust/Cargo.lock");
    let mut bumps = Vec::new();
    for (package, spec) in config["packages"].as_object().expect("packages") {
        for f in spec["extra-files"].as_array().into_iter().flatten() {
            let Some(path) = f["path"].as_str() else {
                continue;
            };
            // `/…` is release-please's repo-root form; anything else is
            // relative to its package.
            let resolved = match path.strip_prefix('/') {
                Some(root) => root.to_string(),
                None => format!("{package}/{path}"),
            };
            if resolved == this_lock {
                bumps.push((
                    package.clone(),
                    f["jsonpath"].as_str().unwrap_or_default().to_string(),
                ));
            }
        }
    }
    assert!(!bumps.is_empty(), "no extra-file bumps this lock");
    for (package, path) in bumps {
        for name in &core {
            assert!(
                !path.contains(&format!("@.name.value==\"{name}\"")),
                "{name} is a gawk-rust-core crate: {package}'s jsonpath for {this_lock} must not bump it"
            );
        }
    }
}
