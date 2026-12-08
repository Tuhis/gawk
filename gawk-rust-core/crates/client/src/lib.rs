//! The platform-neutral half of the native apps' Rust core (R95, docs/99
//! D3): the UniFFI surface every app uses unchanged. Each app's own core
//! crate (`gawk-core` on iOS) links it, and UniFFI's library mode generates
//! its bindings beside the app's own, so the app sees these types under the
//! names they always had.
//!
//! Nothing here names a platform API. What an app embeds (its notices file)
//! or drives with a platform encoder stays in that app's core.

uniffi::setup_scaffolding!();

pub mod localrelay;
pub mod notices;
pub mod servers;
pub mod viewer;
