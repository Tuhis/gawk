//! The app's third-party notices for Settings → Open-source licences (R72,
//! docs/74 D2): `gawk-ios/THIRD-PARTY-NOTICES.md`, embedded in the core and
//! read by the desktop's `gawk_engine::notices`, so the file the generator
//! writes is the file the app shows and one parser serves every app. The
//! records and the mapping are `gawk-client`'s (docs/99 D3); the file, and
//! so the export, are the iOS app's own.

pub use gawk_client::notices::{NoticePackage, NoticeSource, NoticeText, Notices};

const FILE: &str = include_str!("../../../../THIRD-PARTY-NOTICES.md");

/// The notices, parsed. Swift asks once, when the page first opens.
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
            n.intro.contains("iOS app"),
            "the iOS file, not a desktop one"
        );
        assert!(n.packages.len() > 100);
        for native in ["libopus", "libvpx"] {
            assert!(n.packages.iter().any(|p| p.name == native), "{native}");
        }
        assert!(
            n.packages
                .iter()
                .any(|p| p.name == "uniffi" && p.license == "MPL-2.0")
        );
        assert!(n.sources.iter().any(|s| s.package.starts_with("uniffi ")));
        assert!(
            n.texts
                .iter()
                .any(|t| t.body.contains("Mozilla Public License Version 2.0"))
        );
    }
}
