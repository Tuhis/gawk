//! An app's third-party notices for Settings → Open-source licences (R72,
//! docs/74 D2), as the app sees them: the records, and the mapping from the
//! desktop's `gawk_engine::notices` parser, so one parser serves every app.
//!
//! The file itself is each app's own (`gawk-ios/THIRD-PARTY-NOTICES.md` on
//! iOS), so each app's core embeds it and exports the function that returns
//! it, through [`notices_from`] (docs/99 §12, CX2).

use gawk_engine::notices;

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoticePackage {
    pub name: String,
    /// Empty when the file gives none.
    pub version: String,
    /// As declared: an SPDX expression.
    pub license: String,
    pub copyright: Vec<String>,
}

/// Where an MPL package's source can be had (MPL-2.0 §3.2(a)).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoticeSource {
    pub package: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoticeText {
    pub license: String,
    pub applies_to: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct Notices {
    /// The generator's paragraphs on what ships, blank-line separated.
    pub intro: String,
    pub packages: Vec<NoticePackage>,
    pub sources: Vec<NoticeSource>,
    pub texts: Vec<NoticeText>,
}

/// `md`, a generated `THIRD-PARTY-NOTICES.md`, parsed into the records the
/// app shows.
pub fn notices_from(md: &str) -> Notices {
    let n = notices::parse(md);
    Notices {
        intro: n.intro,
        packages: n
            .packages
            .into_iter()
            .map(|p| NoticePackage {
                name: p.name,
                version: p.version,
                license: p.license,
                copyright: p.copyright,
            })
            .collect(),
        sources: n
            .sources
            .into_iter()
            .map(|s| NoticeSource {
                package: s.package,
                url: s.url,
            })
            .collect(),
        texts: n
            .texts
            .into_iter()
            .map(|t| NoticeText {
                license: t.license,
                applies_to: t.applies_to,
                body: t.body,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "# Third-party notices — `gawk-x`

The gawk test app.

## Packages

| Package | Version | License | Copyright |
|---|---|---|---|
| `libopus` | 1.3 | `BSD-3-Clause` | Copyright 2001-2011 Xiph.Org |
| `uniffi` | 0.32.2 | `MPL-2.0` | — |

## Source code

| Package | Source |
|---|---|
| `uniffi` 0.32.2 | <https://crates.io/crates/uniffi/0.32.2> |

## License texts

### 1. BSD-3-Clause — 1 package

Applies to: `libopus`

```
Redistribution and use
```
";

    // Each app's core embeds its own file; the mapping is shared.
    #[test]
    fn every_part_of_the_file_reaches_the_records() {
        let n = notices_from(SAMPLE);
        assert!(n.intro.contains("The gawk test app."), "{:?}", n.intro);
        assert_eq!(
            n.packages[0],
            NoticePackage {
                name: "libopus".into(),
                version: "1.3".into(),
                license: "BSD-3-Clause".into(),
                copyright: vec!["Copyright 2001-2011 Xiph.Org".into()],
            }
        );
        assert_eq!(n.packages.len(), 2);
        assert_eq!(
            n.sources,
            vec![NoticeSource {
                package: "uniffi 0.32.2".into(),
                url: "https://crates.io/crates/uniffi/0.32.2".into(),
            }]
        );
        assert_eq!(n.texts.len(), 1);
        assert_eq!(n.texts[0].license, "BSD-3-Clause");
        assert_eq!(n.texts[0].applies_to, "libopus");
        assert!(n.texts[0].body.contains("Redistribution and use"));
    }

    // R74 (docs/76 item 28): the shared engine's user-facing copy for 4012
    // PopUplinkFull, pinned on the app side because this crate reaches the
    // engine and wire crates by path (CONTRIBUTING.md). 4012 is not terminal
    // for a viewer: the native viewer keeps retrying.
    #[test]
    fn pop_uplink_full_copy_is_pinned_and_not_terminal() {
        assert_eq!(
            gawk_engine::resume::close_code_message(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL),
            "This stream is at a LAN party with limited internet. Outside viewing is full right now; we'll keep trying."
        );
        assert_eq!(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL, 4012);
        assert!(!gawk_wire::terminal_for_viewer(
            gawk_wire::CLOSE_CODE_POP_UPLINK_FULL
        ));
    }
}
