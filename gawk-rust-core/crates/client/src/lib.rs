//! The platform-neutral half of the native apps' Rust core (R95, docs/99
//! D3): the UniFFI surface every app uses unchanged. Each app's own core
//! crate (`gawk-core` on iOS) links it, and UniFFI's library mode generates
//! its bindings beside the app's own, so the app sees these types under the
//! names they always had.
//!
//! Nothing here names a platform API except the Android viewer's outputs
//! (`android`, docs/99 D15), which only an Android build compiles. What an
//! app embeds (its notices file) or drives with a platform encoder stays in
//! that app's core: the broadcaster's run loop is here, its media pipeline
//! is the app's (`broadcast::MediaPipeline`).

uniffi::setup_scaffolding!();

#[cfg(target_os = "android")]
pub mod android;
pub mod broadcast;
pub mod localrelay;
pub mod notices;
pub mod reports;
pub mod rooms;
pub mod safety;
pub mod servers;
pub mod viewer;
