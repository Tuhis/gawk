//! The Android app's distribution identity (docs/99 D20, D24), injected
//! into the shared engine with `set_this` as the iOS app injects its own
//! (docs/67 D5).

use gawk_engine::defaults::Distribution;

/// Every string here is matched verbatim outside this workspace: `name` by
/// `gawk-telemetry`'s glossary (the telemetry `kind`), `origin` by the
/// production relay's `-allowed-origins` (`Tuhis/ioio`), `app` and `os` by
/// the relay's R59 metrics vocabulary (docs/61 D1). The APK is a GitHub
/// release asset (OD7), not a self-update asset, so there is none here.
pub const ANDROID: Distribution = Distribution {
    name: "gawk-android",
    origin: "gawk://android",
    asset: "",
    os: "Android",
    app: "android",
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_android_identity_is_pinned() {
        assert_eq!(
            ANDROID,
            Distribution {
                name: "gawk-android",
                origin: "gawk://android",
                asset: "",
                os: "Android",
                app: "android",
            }
        );
    }
}
