//! The Android app's Rust core (R96, docs/99 D8): the one library Kotlin
//! loads (`libgawk_android_core.so`), with its UniFFI surface. Nothing
//! tokio- or NDK-shaped crosses it; Kotlin sees records, enums and callback
//! interfaces only — and, through the one hand-written JNI entry beside it
//! (`jni.rs`), the two things UniFFI can't carry: surfaces, and the app
//! `Context` the certificate verifier needs.
//!
//! [`initialize_core`] must run first, before anything reads the engine's
//! identity; the app's `NativeBridge.init(context)` runs the verifier's init
//! beside it.

uniffi::setup_scaffolding!();

#[cfg(target_os = "android")]
pub mod broadcast;
pub mod identity;
#[cfg(target_os = "android")]
mod jni;
pub mod notices;
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod pcm;
pub mod thermal;

// The platform-neutral modules are `gawk-client`'s (docs/99 D3, D25):
// servers, the local relay, rooms, the viewer and the broadcaster's records.
// UniFFI's library mode generates their Kotlin beside this crate's.
pub use gawk_client::{localrelay, rooms, servers, viewer};

/// What the core reports about itself to Kotlin: the build and the defaults
/// it resolves to (docs/99 D20).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CoreInfo {
    /// The `gawk-android` component version (`versionName`, D23).
    pub version: String,
    /// The telemetry `kind` and distribution name, `gawk-android`.
    pub distribution: String,
    /// The Origin header every dial sends, `gawk://android`.
    pub origin: String,
    /// The compiled-in default relay (CLAUDE.md: the official deployment is
    /// the default target).
    pub default_relay_url: String,
    /// The reference UI that join links point at.
    pub default_app_url: String,
}

/// Injects the Android identity into the shared engine (docs/99 D20).
/// Idempotent; call it once at process start.
#[uniffi::export]
pub fn initialize_core() {
    gawk_engine::defaults::set_this(&identity::ANDROID);
    #[cfg(target_os = "android")]
    jni::init_logging();
}

/// The core's build and defaults, for the Settings screen and the tests.
#[uniffi::export]
pub fn core_info() -> CoreInfo {
    let this = gawk_engine::defaults::this();
    CoreInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        distribution: this.name.to_owned(),
        origin: this.origin.to_owned(),
        default_relay_url: gawk_engine::defaults::RELAY_URL.to_owned(),
        default_app_url: gawk_engine::defaults::APP_URL.to_owned(),
    }
}
