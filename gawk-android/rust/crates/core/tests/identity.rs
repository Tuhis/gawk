//! `initialize_core` injects the Android identity (docs/99 D20). In its own
//! test binary: `set_this` writes a process-wide global, and a test binary
//! is a process.

use gawk_engine::defaults;
use gawk_engine::relay::{CLIENT_OS, publish_url};

#[test]
fn initialize_core_makes_every_dial_say_gawk_android() {
    gawk_android_core::initialize_core();
    assert_eq!(defaults::this(), &gawk_android_core::identity::ANDROID);
    assert_eq!(defaults::origin(), "gawk://android");
    gawk_android_core::initialize_core();

    // The R59 labels on a dial (docs/61 D1): `app=android`, and the build
    // target's `os`, which is `android` on a device or emulator build.
    let url = publish_url(defaults::RELAY_URL, "", "", "").unwrap();
    assert!(
        url.ends_with(&format!("/publish?app=android&os={CLIENT_OS}")),
        "{url}"
    );

    let info = gawk_android_core::core_info();
    assert_eq!(info.distribution, "gawk-android");
    assert_eq!(info.origin, "gawk://android");
    assert_eq!(info.default_relay_url, "https://api.gawk.ioio.fi:4433");
    assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
}
