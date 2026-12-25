//! Reports (R100, docs/103 D4), mirroring gawk-server/wire/report.go.
//!
//! A viewer tells the server's operator about a stream or a person. In a room
//! it is [`crate::ROOM_COMMAND_REPORT`] on the control stream, answered by
//! [`crate::ROOM_EVENT_REPORT_ACK`] (both in `room.rs`). On a standalone
//! /subscribe session it is [`TYPE_REPORT`] on a client-opened bidirectional
//! stream, answered by [`TYPE_REPORT_ACK`] on the same stream; its target is
//! the session's broadcast. Layouts after Version ‖ Type:
//!
//! ```text
//! 0x22 Report:    uint8 flags (0), uint8 category, uint16 noteLen + note
//! 0x23 ReportAck: uint8 flags (0)
//! ```
//!
//! The client writes one Report and closes its side; the relay answers one
//! ReportAck and closes. No length prefix: the stream's end is the message's
//! end. An ack says only "received" (D5). Strict: exact length, flags zero.

use crate::{VERSION, WireError, room::check_prefix};

/// A standalone Report (client → relay). Allocated 2026-12-24 (R100 RB1).
pub const TYPE_REPORT: u8 = 0x22;
/// The relay's answer to a [`TYPE_REPORT`].
pub const TYPE_REPORT_ACK: u8 = 0x23;

/// Report categories (docs/103 §5.3). Any other value is malformed.
pub const REPORT_CATEGORY_SEXUAL: u8 = 1;
pub const REPORT_CATEGORY_VIOLENCE: u8 = 2;
pub const REPORT_CATEGORY_HARASSMENT: u8 = 3;
pub const REPORT_CATEGORY_SPAM: u8 = 4;
pub const REPORT_CATEGORY_ILLEGAL: u8 = 5;
pub const REPORT_CATEGORY_OTHER: u8 = 6;
pub(crate) const REPORT_CATEGORY_MAX: u8 = REPORT_CATEGORY_OTHER;

/// Room report target kinds.
pub const REPORT_TARGET_STREAM: u8 = 1;
pub const REPORT_TARGET_PERSON: u8 = 2;
pub const REPORT_TARGET_VOICE_USER: u8 = 3;

/// A note's bound in characters (Unicode scalar values).
pub const MAX_REPORT_NOTE_CHARS: usize = 280;
/// A note's bound in UTF-8 bytes.
pub const MAX_REPORT_NOTE_BYTES: usize = 4 * MAX_REPORT_NOTE_CHARS;
/// The largest standalone Report.
pub const MAX_REPORT_SIZE: usize = 6 + MAX_REPORT_NOTE_BYTES;
/// A ReportAck's exact size.
pub const REPORT_ACK_SIZE: usize = 3;

/// The notices bit a relay sets when it takes reports (docs/103 D2).
pub const RELAY_NOTICE_REPORTS: u8 = 0x02;
/// RelayIdentity's terms URL bound (docs/103 D1).
pub const MAX_TERMS_URL_LEN: usize = 200;

/// A report's body: a category and an optional note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Report<'a> {
    /// One of the `REPORT_CATEGORY_*` constants.
    pub category: u8,
    /// At most [`MAX_REPORT_NOTE_CHARS`] characters.
    pub note: &'a str,
}

/// The events vocabulary for a category (docs/103 §5.3), or `None`.
pub fn report_category_name(c: u8) -> Option<&'static str> {
    Some(match c {
        REPORT_CATEGORY_SEXUAL => "sexual",
        REPORT_CATEGORY_VIOLENCE => "violence",
        REPORT_CATEGORY_HARASSMENT => "harassment",
        REPORT_CATEGORY_SPAM => "spam",
        REPORT_CATEGORY_ILLEGAL => "illegal",
        REPORT_CATEGORY_OTHER => "other",
        _ => return None,
    })
}

/// Whether a category and note are within the wire's bounds.
pub(crate) fn valid_report_body(category: u8, note: &str) -> bool {
    (1..=REPORT_CATEGORY_MAX).contains(&category)
        && note.len() <= MAX_REPORT_NOTE_BYTES
        && note.chars().count() <= MAX_REPORT_NOTE_CHARS
}

/// Decodes a note's bytes, refusing invalid UTF-8 and over-long notes.
pub(crate) fn parse_report_note(b: &[u8]) -> Option<&str> {
    let s = std::str::from_utf8(b).ok()?;
    (s.chars().count() <= MAX_REPORT_NOTE_CHARS).then_some(s)
}

/// Appends a standalone Report.
pub fn append_report(dst: &mut Vec<u8>, r: &Report<'_>) -> Result<(), WireError> {
    if !valid_report_body(r.category, r.note) {
        return Err(WireError::BadReport);
    }
    dst.extend_from_slice(&[VERSION, TYPE_REPORT, 0, r.category]);
    dst.extend_from_slice(&(r.note.len() as u16).to_be_bytes());
    dst.extend_from_slice(r.note.as_bytes());
    Ok(())
}

/// Parses a standalone Report; the note borrows `msg`.
pub fn parse_report(msg: &[u8]) -> Result<Report<'_>, WireError> {
    check_prefix(msg, TYPE_REPORT, 6)?;
    let category = msg[3];
    if msg[2] != 0 || !(1..=REPORT_CATEGORY_MAX).contains(&category) {
        return Err(WireError::BadReport);
    }
    let n = u16::from_be_bytes([msg[4], msg[5]]) as usize;
    if n > MAX_REPORT_NOTE_BYTES || 6 + n != msg.len() {
        return Err(WireError::BadReport);
    }
    let note = parse_report_note(&msg[6..]).ok_or(WireError::BadReport)?;
    Ok(Report { category, note })
}

/// Appends a ReportAck.
pub fn append_report_ack(dst: &mut Vec<u8>) {
    dst.extend_from_slice(&[VERSION, TYPE_REPORT_ACK, 0]);
}

/// Parses a ReportAck.
pub fn parse_report_ack(msg: &[u8]) -> Result<(), WireError> {
    check_prefix(msg, TYPE_REPORT_ACK, REPORT_ACK_SIZE)?;
    if msg[2] != 0 || msg.len() != REPORT_ACK_SIZE {
        return Err(WireError::BadReport);
    }
    Ok(())
}

/// Whether `u` is a terms URL the wire carries (docs/103 D21): "https://",
/// then a host that does not start with '/', '?' or '#', all printable ASCII
/// without spaces, at most [`MAX_TERMS_URL_LEN`] bytes. Byte-wise, as in Go
/// and TypeScript, so the three copies agree.
pub fn valid_terms_url(u: &str) -> bool {
    const SCHEME: &str = "https://";
    let b = u.as_bytes();
    b.len() > SCHEME.len()
        && b.len() <= MAX_TERMS_URL_LEN
        && u.starts_with(SCHEME)
        && !matches!(b[SCHEME.len()], b'/' | b'?' | b'#')
        && b.iter().all(|c| (0x21..=0x7e).contains(c))
}
