//! `gawk://` links (R66, docs/68 D1, D2): one grammar for every native app.
//!
//! ```text
//! gawk://broadcast[/][?room=<code>][&nick=<nickname>][&relay=<https-origin>][&share=<hex>]
//! gawk://watch/<BROADCAST-ID>[?relay=<https-origin>]
//! gawk://room/<code>[?nick=<nickname>][&relay=<https-origin>]
//! gawk://server?relay=<https-origin>[&certHash=<hex>[,<hex>]][&label=<name>]
//! ```
//!
//! `server` (R74, docs/76 §6.1 item 5) adds a saved server and selects it.
//! Its `relay` is required, and `certHash` — one or two lowercase SHA-256
//! hashes the server's certificate is pinned to — is kept only beside a
//! relay whose host is a private IP literal (RFC 1918, `fc00::/7`), the
//! same rule gawk-app applies to its `?certHash=`.
//!
//! `share` (R97, docs/100 D18–D20, AJ12) is the one credential a link may
//! carry: a single-use, two-minute share ticket the browser asked its relay
//! for, so the desktop app joins the call as a companion of the person who
//! clicked. It is kept as a [`ShareTicket`], whose `Debug` never prints it,
//! only on `broadcast`, and only for the server the link names: the shell
//! never saves it to recents, its config or a log (docs/100 §5.11, docs/68
//! D5a). [`Link::to_https`] never carries it.
//!
//! A link is untrusted input from any web page (D13), so this module only
//! reads it: what the app does with it is the shell's business, and nothing
//! here can start or capture, and the share ticket is the only secret it
//! carries. The golden vectors in
//! `tests/link-vectors.json` pin the parser and both builders; gawk-app's
//! builder (R67) and the iOS app (R65) restate them, never import them.

use crate::config;
use crate::defaults;
use crate::room::truncate_utf8;
use serde::{Deserialize, Serialize};

/// A link longer than this is rejected before anything reads it (D1).
pub const MAX_LINK_LEN: usize = 2048;

/// Shortest static room slug, as gawk-app's `MIN_ROOM_SLUG_LEN`.
pub const MIN_ROOM_SLUG_LEN: usize = 3;

/// The longest `label` a server link keeps, in bytes: a PoP's name is at
/// most 63 characters (docs/76 §6.2 item 7).
pub const MAX_SERVER_LABEL_LEN: usize = 63;

/// How many hashes a `certHash` may carry: the one a relay serves and the
/// next (docs/76 §6.1 item 3).
pub const MAX_CERT_HASHES: usize = 2;

/// What a link asks for. `relay` is the normalized origin of a server
/// other than the default fleet; `None` means the default fleet, never
/// "whatever this app has selected" (D1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Link {
    Broadcast {
        room: Option<String>,
        nick: Option<String>,
        relay: Option<String>,
        /// R97 (docs/100 D18): the share ticket of "Share from the desktop
        /// app", for `relay` (or the default fleet when that is `None`)
        /// only. Never saved, logged or shown.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        share: Option<ShareTicket>,
    },
    Watch {
        id: String,
        relay: Option<String>,
    },
    Room {
        code: String,
        nick: Option<String>,
        relay: Option<String>,
    },
    /// R74: a server to save and select. `relay` is never the default
    /// fleet; `cert_hashes` is empty or one or two lowercase 64-hex
    /// SHA-256 hashes, and non-empty only for a private-literal relay.
    Server {
        relay: String,
        #[serde(rename = "certHashes")]
        cert_hashes: Vec<String>,
        label: Option<String>,
    },
}

/// A share ticket from a `gawk://broadcast` link (R97, docs/100 D19): the
/// lowercase hex of the relay's opaque ticket, at most
/// `MAX_SHARE_TICKET_LEN` bytes. A credential: its `Debug` prints only its
/// length, and [`ShareTicket::expose`] is the one way to read it, for the
/// join URL.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ShareTicket(String);

impl ShareTicket {
    /// Validates `hex` (either case, even length, 1 to
    /// `MAX_SHARE_TICKET_LEN` bytes) and keeps it in lowercase, so one link
    /// has one spelling.
    pub fn parse(hex: &str) -> Option<ShareTicket> {
        let ok = !hex.is_empty()
            && hex.len().is_multiple_of(2)
            && hex.len() <= 2 * gawk_wire::MAX_SHARE_TICKET_LEN
            && hex.bytes().all(|b| b.is_ascii_hexdigit());
        ok.then(|| ShareTicket(hex.to_ascii_lowercase()))
    }

    /// The ticket's hex, for the companion join's `share=` and nothing else.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for ShareTicket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "ShareTicket({} hex chars)", self.0.len())
    }
}

/// Why a parameter was left out. The link still applies without it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DropReason {
    /// A credential-shaped parameter: secrets never travel in links.
    Secret,
    /// A parameter this grammar doesn't have, or not on this path.
    Unknown,
    /// A known parameter with an unusable value, or a repeat of one.
    Invalid,
}

/// One parameter that was dropped, by name only: its value is never kept,
/// since it may be a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Dropped {
    pub param: String,
    pub why: DropReason,
}

/// A parsed link, and what was left out of it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parsed {
    pub link: Link,
    pub dropped: Vec<Dropped>,
}

/// Why a whole link was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkError {
    /// Over [`MAX_LINK_LEN`] bytes.
    TooLong,
    /// Not `gawk://…`.
    NotGawk,
    /// A path this grammar doesn't have.
    UnknownPath,
    /// `watch/` without a valid broadcast code.
    BadId,
    /// `room/` without a valid room code.
    BadCode,
    /// `server` without a usable relay other than the default fleet.
    NoRelay,
}

impl LinkError {
    /// The stable name the vectors use.
    pub fn code(self) -> &'static str {
        match self {
            LinkError::TooLong => "too-long",
            LinkError::NotGawk => "not-gawk",
            LinkError::UnknownPath => "unknown-path",
            LinkError::BadId => "bad-id",
            LinkError::BadCode => "bad-code",
            LinkError::NoRelay => "no-relay",
        }
    }
}

impl std::fmt::Display for LinkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            LinkError::TooLong => "the link is too long",
            LinkError::NotGawk => "it isn't a gawk:// link",
            LinkError::UnknownPath => "this app doesn't know what it asks for",
            LinkError::BadId => "its broadcast code isn't valid",
            LinkError::BadCode => "its room code isn't valid",
            LinkError::NoRelay => "it doesn't name a server",
        })
    }
}

impl std::error::Error for LinkError {}

/// Reads a `gawk://` link (D1). An invalid path or ID rejects the whole
/// link; an unusable, unknown or secret parameter is only dropped. Never
/// panics, whatever the input.
pub fn parse(raw: &str) -> Result<Parsed, LinkError> {
    if raw.len() > MAX_LINK_LEN {
        return Err(LinkError::TooLong);
    }
    let s = raw.trim();
    let rest = strip_prefix_ignore_case(s, "gawk://").ok_or(LinkError::NotGawk)?;
    // A fragment means nothing in this grammar.
    let rest = rest.split('#').next().unwrap_or("");
    let (path, query) = match rest.split_once('?') {
        Some((p, q)) => (p, q),
        None => (rest, ""),
    };
    let path = path.strip_suffix('/').unwrap_or(path);
    let (kind, arg) = match path.split_once('/') {
        Some((k, a)) => (k, Some(a)),
        None => (path, None),
    };
    let kind = kind.to_ascii_lowercase();
    let allowed: &[&str] = match (kind.as_str(), arg) {
        ("broadcast", None) => &["room", "nick", "relay", "share"],
        ("watch", Some(_)) => &["relay"],
        ("room", Some(_)) => &["nick", "relay"],
        ("server", None) => &["relay", "certHash", "label"],
        ("watch", None) => return Err(LinkError::BadId),
        ("room", None) => return Err(LinkError::BadCode),
        _ => return Err(LinkError::UnknownPath),
    };

    let mut dropped = Vec::new();
    let params = read_query(query, allowed, &mut dropped);
    let relay = params.relay;
    let nick = params.nick;
    // A hash beside anything but a private literal is dropped, whichever
    // order the parameters came in (docs/76 §6.1 item 5).
    let cert_hashes = match (params.cert_hashes, &relay) {
        (Some(h), Some(r)) if is_private_literal(r) => h,
        (Some(_), _) => {
            dropped.push(Dropped {
                param: "certHash".to_owned(),
                why: DropReason::Invalid,
            });
            Vec::new()
        }
        (None, _) => Vec::new(),
    };
    let link = match kind.as_str() {
        "broadcast" => Link::Broadcast {
            room: params.room,
            nick,
            relay,
            share: params.share,
        },
        "watch" => {
            let id = arg
                .and_then(|a| gawk_wire::normalize_broadcast_id(a.as_bytes()))
                .ok_or(LinkError::BadId)?;
            Link::Watch { id, relay }
        }
        "server" => Link::Server {
            relay: relay.ok_or(LinkError::NoRelay)?,
            cert_hashes,
            label: params.label,
        },
        _ => {
            let code = arg
                .filter(|a| is_valid_room_code(a))
                .ok_or(LinkError::BadCode)?;
            Link::Room {
                code: code.to_owned(),
                nick,
                relay,
            }
        }
    };
    Ok(Parsed { link, dropped })
}

/// What the query held, each value already validated.
#[derive(Default)]
struct Params {
    room: Option<String>,
    nick: Option<String>,
    relay: Option<String>,
    cert_hashes: Option<Vec<String>>,
    label: Option<String>,
    share: Option<ShareTicket>,
}

fn read_query(query: &str, allowed: &[&str], dropped: &mut Vec<Dropped>) -> Params {
    let mut out = Params::default();
    let mut seen: Vec<String> = Vec::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let mut drop = |param: &str, why| {
            dropped.push(Dropped {
                param: param.to_owned(),
                why,
            })
        };
        // A key that doesn't decode is still named by what was written.
        let Some(key) = decode(k) else {
            drop(k, DropReason::Unknown);
            continue;
        };
        if is_secret_shaped(&key) {
            drop(&key, DropReason::Secret);
            continue;
        }
        if !allowed.contains(&key.as_str()) {
            drop(&key, DropReason::Unknown);
            continue;
        }
        if seen.contains(&key) {
            drop(&key, DropReason::Invalid);
            continue;
        }
        seen.push(key.clone());
        let Some(value) = decode(v) else {
            drop(&key, DropReason::Invalid);
            continue;
        };
        // Blank counts as absent, and says nothing.
        if value.trim().is_empty() {
            continue;
        }
        let ok = match key.as_str() {
            "room" => is_valid_room_code(&value).then(|| out.room = Some(value)),
            "nick" => {
                let clean = sanitize_nickname(&value);
                (!clean.is_empty()).then(|| out.nick = Some(clean))
            }
            "certHash" => parse_cert_hashes(&value).map(|h| out.cert_hashes = Some(h)),
            "share" => ShareTicket::parse(&value).map(|t| out.share = Some(t)),
            "label" => {
                let clean = sanitize_label(&value);
                (!clean.is_empty()).then(|| out.label = Some(clean))
            }
            _ => config::relay_origin(&value).map(|origin| {
                // The default fleet is no `relay=` at all: canonical either way.
                if Some(&origin) != default_origin().as_ref() {
                    out.relay = Some(origin);
                }
            }),
        };
        if ok.is_none() {
            drop(&key, DropReason::Invalid);
        }
    }
    out
}

/// A `certHash` value: one or two lowercase 64-hex SHA-256 hashes,
/// comma-separated. `None` for anything else — upper case included, as in
/// gawk-app, so one link has one spelling.
pub fn parse_cert_hashes(value: &str) -> Option<Vec<String>> {
    let hashes: Vec<String> = value.split(',').map(str::to_owned).collect();
    let ok = hashes.len() <= MAX_CERT_HASHES && hashes.iter().all(|h| is_cert_hash(h));
    ok.then_some(hashes)
}

/// One lowercase 64-hex SHA-256 hash.
pub fn is_cert_hash(h: &str) -> bool {
    h.len() == 64 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// True when `origin`'s host is an IP literal in a private range: IPv4
/// 10/8, 172.16/12 or 192.168/16, or IPv6 `fc00::/7`. Loopback, link-local
/// and every hostname are not: a pin is kept only for an address that can
/// only be on the guest's own network (docs/76 §6.1 item 5, §13).
pub fn is_private_literal(origin: &str) -> bool {
    let Ok(u) = url::Url::parse(origin) else {
        return false;
    };
    match u.host() {
        Some(url::Host::Ipv4(a)) => a.is_private(),
        Some(url::Host::Ipv6(a)) => (a.segments()[0] & 0xfe00) == 0xfc00,
        _ => false,
    }
}

fn default_origin() -> Option<String> {
    config::relay_origin(defaults::RELAY_URL)
}

/// Credential-shaped names (D1): the room grant `rt`, and anything that
/// reads like a secret, token, key or password, in any case.
fn is_secret_shaped(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k == "rt"
        || ["secret", "token", "key", "pass", "auth", "grant", "cred"]
            .iter()
            .any(|w| k.contains(w))
}

/// Percent-decodes a query component as UTF-8, `+` as a space (what the
/// browser's `URLSearchParams` does). `None` for a bad escape or bytes that
/// aren't UTF-8 — never a lossy guess.
fn decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' => {
                let hex = b.get(i + 1..i + 3)?;
                let hex = std::str::from_utf8(hex).ok()?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 2;
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8(out).ok()
}

/// gawk-app's `isValidRoomCode`: a 3–32 character `[A-Za-z0-9-]` slug, or
/// a broadcast ID (six alphabet characters, which the slug rule already
/// admits). Case is kept.
pub fn is_valid_room_code(code: &str) -> bool {
    (MIN_ROOM_SLUG_LEN..=gawk_wire::MAX_ROOM_CODE_LEN).contains(&code.len())
        && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// JavaScript's `\s` and `trim()` set: Unicode White_Space without U+0085,
/// plus U+FEFF.
fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// gawk-app's `sanitizeNickname`: whitespace runs collapsed to one space,
/// trimmed, cut to `MAX_ROOM_NICKNAME_LEN` bytes on a character boundary,
/// trimmed again.
pub fn sanitize_nickname(raw: &str) -> String {
    collapse_and_cut(raw, gawk_wire::MAX_ROOM_NICKNAME_LEN)
}

fn collapse_and_cut(raw: &str, max: usize) -> String {
    let mut collapsed = String::with_capacity(raw.len());
    let mut in_space = false;
    for c in raw.trim_matches(is_js_space).chars() {
        if is_js_space(c) {
            if !in_space {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(c);
            in_space = false;
        }
    }
    truncate_utf8(&collapsed, max)
        .trim_matches(is_js_space)
        .to_owned()
}

/// A server link's `label`: [`sanitize_nickname`]'s rules, cut to
/// [`MAX_SERVER_LABEL_LEN`] bytes.
pub fn sanitize_label(raw: &str) -> String {
    collapse_and_cut(raw, MAX_SERVER_LABEL_LEN)
}

fn strip_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &s[prefix.len()..])
}

/// JavaScript's `encodeURIComponent`, so gawk-app's builder can match
/// [`Link::to_gawk`] byte for byte (docs/69 D3).
pub(crate) fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `?room=…&nick=…&relay=…` in that order, the absent ones left out; empty
/// when all are.
fn query(pairs: &[(&str, &Option<String>)]) -> String {
    let parts: Vec<String> = pairs
        .iter()
        .filter_map(|(k, v)| v.as_ref().map(|v| format!("{k}={}", encode_component(v))))
        .collect();
    if parts.is_empty() {
        String::new()
    } else {
        format!("?{}", parts.join("&"))
    }
}

/// `?relay=…[&certHash=a,b][&label=…]`: the relay and label encoded like
/// `encodeURIComponent`, the hashes written as they are (hex and a comma
/// need no escape, and a printed link stays readable).
fn server_query(relay: &str, cert_hashes: &[String], label: &Option<String>) -> String {
    let mut q = format!("?relay={}", encode_component(relay));
    if !cert_hashes.is_empty() {
        q.push_str("&certHash=");
        q.push_str(&cert_hashes.join(","));
    }
    if let Some(l) = label {
        q.push_str("&label=");
        q.push_str(&encode_component(l));
    }
    q
}

impl Link {
    /// The canonical `gawk://` form: lowercase path, parameters in the
    /// grammar's order, `relay` only for a server other than the default.
    pub fn to_gawk(&self) -> String {
        format!("gawk://{}", self.path_and_query())
    }

    /// The same intent as a gawk-app page on `app_url`: `#/broadcast?…`,
    /// `#/view/<ID>?…` or `#/room/<code>?…`.
    pub fn to_https(&self, app_url: &str) -> String {
        let base = app_url.trim_end_matches('/');
        match self {
            Link::Watch { id, relay } => {
                format!("{base}/#/view/{id}{}", query(&[("relay", relay)]))
            }
            // The web's standalone-relay link: the landing page with the
            // relay and its pins (docs/76 §6.1 item 5). The web has no label.
            Link::Server {
                relay, cert_hashes, ..
            } => format!("{base}/#/{}", server_query(relay, cert_hashes, &None)),
            // The share ticket is for the desktop app alone (docs/100
            // §5.11): the web page gets the link without it.
            Link::Broadcast {
                room, nick, relay, ..
            } => format!(
                "{base}/#/broadcast{}",
                query(&[("room", room), ("nick", nick), ("relay", relay)])
            ),
            _ => format!("{base}/#/{}", self.path_and_query()),
        }
    }

    fn path_and_query(&self) -> String {
        match self {
            Link::Broadcast {
                room,
                nick,
                relay,
                share,
            } => {
                let share = share.as_ref().map(|t| t.expose().to_owned());
                format!(
                    "broadcast{}",
                    query(&[
                        ("room", room),
                        ("nick", nick),
                        ("relay", relay),
                        ("share", &share)
                    ])
                )
            }
            Link::Watch { id, relay } => format!("watch/{id}{}", query(&[("relay", relay)])),
            Link::Room { code, nick, relay } => {
                format!("room/{code}{}", query(&[("nick", nick), ("relay", relay)]))
            }
            Link::Server {
                relay,
                cert_hashes,
                label,
            } => format!("server{}", server_query(relay, cert_hashes, label)),
        }
    }

    /// The kind alone — what a log line may say about a link (D13: no raw
    /// broadcast IDs in logs).
    pub fn kind(&self) -> &'static str {
        match self {
            Link::Broadcast { .. } => "broadcast",
            Link::Watch { .. } => "watch",
            Link::Room { .. } => "room",
            Link::Server { .. } => "server",
        }
    }
}

/// Finds the one `gawk:` argument in a command line (D7): Windows passes
/// the link as `"%1"`, the Linux desktop entry as `%u`. Everything else is
/// ignored. `None` when there is none; `Some(Err(()))` when there are two
/// or more, which rejects the launch's link.
pub fn link_argument<S: AsRef<str>>(args: &[S]) -> Option<Result<String, ()>> {
    let mut found = args.iter().map(AsRef::as_ref).filter(|a| is_gawk_link(a));
    let first = found.next()?;
    if found.next().is_some() {
        return Some(Err(()));
    }
    Some(Ok(first.to_owned()))
}

/// True when `s` has the `gawk:` scheme, in any case.
pub fn is_gawk_link(s: &str) -> bool {
    strip_prefix_ignore_case(s.trim(), "gawk:").is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One golden vector (`tests/link-vectors.json`).
    #[derive(Deserialize)]
    struct Vector {
        name: String,
        input: String,
        #[serde(default)]
        link: Option<Link>,
        #[serde(default)]
        error: Option<String>,
        #[serde(default)]
        dropped: Vec<Dropped>,
        #[serde(default)]
        gawk: Option<String>,
        #[serde(default)]
        https: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vectors {
        app_url: String,
        vectors: Vec<Vector>,
    }

    fn vectors() -> Vectors {
        serde_json::from_str(include_str!("../tests/link-vectors.json")).expect("vectors parse")
    }

    #[test]
    fn the_golden_vectors_pass() {
        let v = vectors();
        assert!(v.vectors.len() > 30);
        for t in &v.vectors {
            match parse(&t.input) {
                Ok(p) => {
                    assert!(t.error.is_none(), "{}: parsed, want {:?}", t.name, t.error);
                    assert_eq!(Some(&p.link), t.link.as_ref(), "{}", t.name);
                    assert_eq!(p.dropped, t.dropped, "{}", t.name);
                    let gawk = p.link.to_gawk();
                    assert_eq!(Some(&gawk), t.gawk.as_ref(), "{}", t.name);
                    assert_eq!(
                        Some(&p.link.to_https(&v.app_url)),
                        t.https.as_ref(),
                        "{}",
                        t.name
                    );
                    // The canonical form is a fixed point.
                    let again = parse(&gawk).unwrap_or_else(|e| panic!("{}: {e}", t.name));
                    assert_eq!(again.link, p.link, "{}: canonical re-parse", t.name);
                    assert!(again.dropped.is_empty(), "{}", t.name);
                }
                Err(e) => {
                    assert_eq!(Some(e.code()), t.error.as_deref(), "{}", t.name);
                    assert!(t.link.is_none(), "{}", t.name);
                }
            }
        }
    }

    #[test]
    fn the_vectors_name_every_rule_both_ways() {
        let names: Vec<String> = vectors().vectors.into_iter().map(|v| v.name).collect();
        // Every D1 rule has an accepting and a rejecting vector; their names
        // carry the rule so a rule losing either side is a visible gap.
        for rule in [
            "case", "alphabet", "slug", "nick", "relay", "secret", "unknown", "length",
            // R74 (docs/76 §6.1 item 5): the gawk://server form.
            "server", "certhash", "label",
            // R97 (docs/100 D18): the share ticket on gawk://broadcast.
            "share",
        ] {
            for side in ["accept", "reject"] {
                let tag = format!("{rule}/{side}");
                assert!(
                    names.iter().any(|n| n.starts_with(&tag)),
                    "no vector named {tag}…"
                );
            }
        }
    }

    /// G7: truncated and mutated vectors never panic, and whatever parses
    /// round-trips through the canonical form.
    #[test]
    fn garbage_never_panics() {
        let inputs: Vec<String> = vectors().vectors.into_iter().map(|v| v.input).collect();
        let subs: [&str; 12] = [
            "%", "%E2%82", "\u{0}", "?", "&", "/", "#", "=", "é", "%FF", "\u{feff}", "+",
        ];
        for s in &inputs {
            let chars: Vec<(usize, char)> = s.char_indices().collect();
            for &(i, _) in &chars {
                for cut in [&s[..i], &s[i..]] {
                    check(cut);
                }
                for sub in subs {
                    let mut m = s.clone();
                    m.insert_str(i, sub);
                    check(&m);
                    let mut r = s.clone();
                    let end = chars
                        .iter()
                        .find(|(j, _)| *j > i)
                        .map_or(s.len(), |(j, _)| *j);
                    r.replace_range(i..end, sub);
                    check(&r);
                }
            }
        }
        check(&format!(
            "gawk://broadcast?nick={}",
            "x".repeat(MAX_LINK_LEN)
        ));
        check(&"%".repeat(MAX_LINK_LEN));
    }

    fn check(input: &str) {
        if let Ok(p) = parse(input) {
            let again = parse(&p.link.to_gawk()).expect("canonical form parses");
            assert_eq!(again.link, p.link, "{input:?}");
        }
    }

    #[test]
    fn the_link_argument_is_the_one_gawk_argument() {
        let none: [&str; 2] = ["gawk-broadcast", "--relaunched-from"];
        assert_eq!(link_argument(&none), None);
        assert_eq!(
            link_argument(&["app", "GAWK://broadcast?room=abc"]),
            Some(Ok("GAWK://broadcast?room=abc".to_string()))
        );
        assert_eq!(
            link_argument(&["app", "gawk://broadcast", "gawk://room/abc"]),
            Some(Err(()))
        );
        assert!(!is_gawk_link("gawk-broadcast://windows"));
        assert!(is_gawk_link(" gawk:x"));
    }

    /// R97 (docs/100 §5.11): the share ticket is a credential. Neither
    /// the ticket nor a link holding it prints it, and the https form never
    /// carries it.
    #[test]
    fn a_share_ticket_never_prints() {
        let p = parse("gawk://broadcast?room=abc&share=C0FFEE00").unwrap();
        let Link::Broadcast { share, .. } = &p.link else {
            panic!("a broadcast link");
        };
        assert_eq!(share.as_ref().map(ShareTicket::expose), Some("c0ffee00"));
        for printed in [format!("{:?}", p.link), format!("{p:?}")] {
            assert!(!printed.to_lowercase().contains("c0ffee"), "{printed}");
        }
        assert!(!p.link.to_https("https://gawk.ioio.fi").contains("share"));
        assert_eq!(ShareTicket::parse(""), None);
    }

    #[test]
    fn nicknames_sanitize_like_the_web() {
        assert_eq!(sanitize_nickname("  a \t\n b  "), "a b");
        assert_eq!(sanitize_nickname("\u{feff}x\u{a0}y"), "x y");
        // 32 bytes, cut on a character boundary, then trimmed again.
        let long = format!("{}é", "x".repeat(31));
        assert_eq!(sanitize_nickname(&long), "x".repeat(31));
        let spaced = format!("{} y", "x".repeat(31));
        assert_eq!(sanitize_nickname(&spaced), "x".repeat(31));
        assert_eq!(sanitize_nickname("   "), "");
    }
}
