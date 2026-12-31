//! Every crate of this workspace is in release-please's lockfile bump. Lives
//! here because this crate is pure Rust and builds on any host.

/// This app's package in release-please-config.json.
const APP: &str = "gawk-ios";
/// Fewer workspace crates than this means the members list was misread.
const MIN_CRATES: usize = 5;

#[path = "../../../../../gawk-rust-core/testdata/release_config.rs"]
mod release_config;
