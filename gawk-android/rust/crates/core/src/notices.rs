//! The app's third-party notices for Settings → Open-source licences (R72's
//! posture, docs/99 D23): `gawk-android/THIRD-PARTY-NOTICES.md`, embedded in
//! the core and read by the shared parser, so the file the generator writes
//! is the file the app shows.

pub use gawk_client::notices::{NoticePackage, NoticeSource, NoticeText, Notices};

const FILE: &str = include_str!("../../../../THIRD-PARTY-NOTICES.md");

/// The notices, parsed. Kotlin asks once, when the page first opens.
#[uniffi::export]
pub fn third_party_notices() -> Notices {
    gawk_client::notices::notices_from(FILE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_app_shows_its_own_file_whole() {
        let n = third_party_notices();
        assert!(
            n.intro.contains("Android app"),
            "the Android file, not another app's"
        );
        assert!(n.packages.len() > 100);
        assert!(n.packages.iter().any(|p| p.name == "libopus"));
        assert!(
            !n.packages.iter().any(|p| p.name == "libvpx"),
            "no libvpx on Android (OD14)"
        );
        assert!(
            n.packages
                .iter()
                .any(|p| p.name == "uniffi" && p.license == "MPL-2.0")
        );
    }
}
