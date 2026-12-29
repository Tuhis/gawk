//! Report (R100, docs/103 §5.3, §5.4, D4, D19), as both native apps see
//! it: the categories and their labels, the sheet's words, whether a
//! session offers Report at all, and the bookkeeping that pairs a room
//! report with its ack. The calls themselves are on the sessions:
//! [`crate::viewer::Viewer::report`] (a standalone stream) and the room
//! watchers' `report` ([`crate::rooms::RoomWatch::report`] here, the iOS
//! core's `RoomWatcher::report`).

use crate::safety::APP_CONTACT;
use gawk_engine::room::{ReportTarget, RoomCallEvent};
use gawk_wire as wire;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;

/// How long a report waits for the relay's ack (docs/103 §5.4).
pub const REPORT_ACK_TIMEOUT: Duration = gawk_viewer::session::REPORT_ACK_TIMEOUT;

/// What the relay said about itself on a session (docs/103 D3, D19):
/// `takes_reports` offers Report, `terms_url` is the operator's terms
/// (https, already checked; `None` for none). A session whose relay sent no
/// identity has none, and offers no Report.
#[derive(Debug, Clone, PartialEq, Eq, Default, uniffi::Record)]
pub struct SessionIdentity {
    pub takes_reports: bool,
    pub terms_url: Option<String>,
}

impl SessionIdentity {
    pub fn new(takes_reports: bool, terms_url: &str) -> Self {
        SessionIdentity {
            takes_reports,
            terms_url: Some(terms_url.to_owned()).filter(|u| !u.is_empty()),
        }
    }
}

/// D19: whether a session with this identity (or none) offers Report.
#[uniffi::export]
pub fn offers_report(identity: Option<SessionIdentity>) -> bool {
    identity.is_some_and(|i| i.takes_reports)
}

/// The six categories (docs/103 §5.3), in the sheet's order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, uniffi::Enum)]
pub enum ReportCategory {
    Sexual,
    Violence,
    Harassment,
    Spam,
    Illegal,
    Other,
}

impl ReportCategory {
    pub const ALL: [ReportCategory; 6] = [
        ReportCategory::Sexual,
        ReportCategory::Violence,
        ReportCategory::Harassment,
        ReportCategory::Spam,
        ReportCategory::Illegal,
        ReportCategory::Other,
    ];

    /// The wire value.
    pub fn wire(self) -> u8 {
        match self {
            ReportCategory::Sexual => wire::REPORT_CATEGORY_SEXUAL,
            ReportCategory::Violence => wire::REPORT_CATEGORY_VIOLENCE,
            ReportCategory::Harassment => wire::REPORT_CATEGORY_HARASSMENT,
            ReportCategory::Spam => wire::REPORT_CATEGORY_SPAM,
            ReportCategory::Illegal => wire::REPORT_CATEGORY_ILLEGAL,
            ReportCategory::Other => wire::REPORT_CATEGORY_OTHER,
        }
    }

    /// The label the sheet shows.
    pub fn label(self) -> &'static str {
        match self {
            ReportCategory::Sexual => "Sexual content",
            ReportCategory::Violence => "Violence or gore",
            ReportCategory::Harassment => "Harassment or hate",
            ReportCategory::Spam => "Spam or scam",
            ReportCategory::Illegal => "Illegal content or child safety",
            ReportCategory::Other => "Something else",
        }
    }
}

/// The categories in the sheet's order.
#[uniffi::export]
pub fn report_categories() -> Vec<ReportCategory> {
    ReportCategory::ALL.to_vec()
}

/// A category's label.
#[uniffi::export]
pub fn report_category_label(category: ReportCategory) -> String {
    category.label().to_owned()
}

/// A note's bound in characters, which the sheet counts to.
pub const REPORT_NOTE_MAX_CHARS: u32 = wire::MAX_REPORT_NOTE_CHARS as u32;

/// The note's length as the wire counts it (Unicode scalar values, not
/// Swift's graphemes or Kotlin's UTF-16 units): the sheet's live count.
#[uniffi::export]
pub fn report_note_length(note: String) -> u32 {
    note.chars().count() as u32
}

/// The note's bound, for the sheet's "n/280".
#[uniffi::export]
pub fn report_note_max() -> u32 {
    REPORT_NOTE_MAX_CHARS
}

/// The note cut to its bound, for a text field that took a paste too long.
#[uniffi::export]
pub fn report_note_clamp(note: String) -> String {
    note.chars().take(wire::MAX_REPORT_NOTE_CHARS).collect()
}

/// What a report is about, as the sheet's title names it.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum ReportSubject {
    /// A stream: "Report this stream".
    Stream,
    /// A person in the room: "Report *nickname*".
    Person { nickname: String },
    /// A native Mumble user in the voice roster.
    VoiceUser { name: String },
}

/// The Report sheet's words (docs/103 §5.4), shared so both apps say the
/// same thing.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ReportSheetCopy {
    pub title: String,
    pub note_placeholder: String,
    /// "The operator of *host* reviews reports.", or the Mumble line.
    pub where_it_goes: String,
    pub send: String,
    /// After Send.
    pub thanks: String,
    /// No ack within ten seconds.
    pub failed: String,
    /// The Contact line at the foot of the sheet.
    pub contact: String,
}

/// The host a relay URL names, as the sheets say it: `gawk.ioio.fi`, or
/// `relay.example:4433` when the port isn't the default.
#[uniffi::export]
pub fn server_host(relay_url: String) -> String {
    match url::Url::parse(relay_url.trim()) {
        Ok(u) => match (u.host_str(), u.port()) {
            (Some(h), Some(p)) if p != 4433 && p != 443 => format!("{h}:{p}"),
            (Some(h), _) => h.to_owned(),
            (None, _) => relay_url,
        },
        Err(_) => relay_url,
    }
}

/// The sheet's words for `subject` on the server at `relay_url`.
#[uniffi::export]
pub fn report_sheet_copy(relay_url: String, subject: ReportSubject) -> ReportSheetCopy {
    let host = server_host(relay_url);
    let (title, where_it_goes) = match &subject {
        ReportSubject::Stream => (
            "Report this stream".to_owned(),
            format!("The operator of {host} reviews reports."),
        ),
        ReportSubject::Person { nickname } => (
            format!("Report {nickname}"),
            format!("The operator of {host} reviews reports."),
        ),
        ReportSubject::VoiceUser { name } => (
            format!("Report {name}"),
            format!(
                "{name} is on the voice server, not in gawk. The operator handles this in Mumble."
            ),
        ),
    };
    ReportSheetCopy {
        title,
        note_placeholder: "Add a note (optional)".into(),
        where_it_goes,
        send: "Send".into(),
        thanks: format!("Thanks. The operator of {host} will review this."),
        failed: format!("This report couldn't be sent. Try again, or write to {APP_CONTACT}."),
        contact: format!("Contact: {APP_CONTACT}"),
    }
}

/// Why a report wasn't sent. The sheet says [`ReportSheetCopy::failed`]
/// for each; the variants are for the tests and the logs.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Error, thiserror::Error)]
pub enum ReportError {
    /// No ack within ten seconds, or no session to send it on.
    #[error("no answer from the server")]
    NoAnswer,
    /// The relay doesn't take reports (an older relay, or `-reports` off).
    #[error("the server doesn't take reports")]
    Unsupported,
    /// The note or target is one the wire can't carry.
    #[error("the report is malformed")]
    Malformed,
}

/// A room report's target (docs/103 D4).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum RoomReportTarget {
    /// One of the room's streams.
    Stream { broadcast_id: String },
    /// A participant: their stream, camera, voice and nickname together.
    Person { participant_id: u16 },
    /// A native Mumble user, by roster session and name.
    VoiceUser { session: u32, name: String },
}

impl RoomReportTarget {
    pub fn engine(&self) -> ReportTarget {
        match self {
            RoomReportTarget::Stream { broadcast_id } => ReportTarget::Stream(broadcast_id.clone()),
            RoomReportTarget::Person { participant_id } => ReportTarget::Person(*participant_id),
            RoomReportTarget::VoiceUser { session, name } => ReportTarget::VoiceUser {
                session: *session,
                name: name.clone(),
            },
        }
    }

    /// Whether the wire can carry it.
    fn valid(&self) -> bool {
        match self {
            RoomReportTarget::Stream { broadcast_id } => !broadcast_id.is_empty(),
            RoomReportTarget::Person { participant_id } => *participant_id != 0,
            RoomReportTarget::VoiceUser { name, .. } => {
                !name.is_empty() && name.len() <= wire::MAX_VOICE_NAME_LEN
            }
        }
    }
}

/// Pairs each room report with its answer (docs/103 D4): the report ID is
/// the reporter's own, echoed in the ack; a relay without reports refuses
/// with a CommandRejected that names no ID, so it answers the oldest
/// report still waiting (the relay answers commands in order).
#[derive(Default)]
pub struct ReportBook {
    inner: Mutex<BookInner>,
}

#[derive(Default)]
struct BookInner {
    next: u16,
    pending: VecDeque<(u16, mpsc::Sender<Result<(), ReportError>>)>,
}

/// A report waiting for its answer.
pub struct PendingReport {
    pub report_id: u16,
    rx: mpsc::Receiver<Result<(), ReportError>>,
}

impl ReportBook {
    /// Checks a report and opens its entry. The caller sends
    /// [`gawk_engine::room::RoomRequest::Report`] with the returned ID.
    pub fn begin(
        &self,
        target: &RoomReportTarget,
        note: &str,
    ) -> Result<PendingReport, ReportError> {
        if !target.valid() || note.chars().count() > wire::MAX_REPORT_NOTE_CHARS {
            return Err(ReportError::Malformed);
        }
        let (tx, rx) = mpsc::channel();
        let mut b = self.inner.lock().unwrap();
        b.next = b.next.wrapping_add(1).max(1);
        let report_id = b.next;
        b.pending.push_back((report_id, tx));
        Ok(PendingReport { report_id, rx })
    }

    /// Takes a room session's call event; true when it was a report's.
    pub fn on_event(&self, e: &RoomCallEvent) -> bool {
        let mut b = self.inner.lock().unwrap();
        match e {
            RoomCallEvent::ReportAck { report_id } => {
                if let Some(i) = b.pending.iter().position(|(id, _)| id == report_id)
                    && let Some((_, tx)) = b.pending.remove(i)
                {
                    let _ = tx.send(Ok(()));
                }
                true
            }
            RoomCallEvent::Rejected { command, .. } if *command == wire::ROOM_COMMAND_REPORT => {
                if let Some((_, tx)) = b.pending.pop_front() {
                    let _ = tx.send(Err(ReportError::Unsupported));
                }
                true
            }
            _ => false,
        }
    }

    /// Waits for `p`'s answer, at most [`REPORT_ACK_TIMEOUT`]. Blocking:
    /// the app calls the report off its main thread.
    pub fn wait(&self, p: PendingReport) -> Result<(), ReportError> {
        let r =
            p.rx.recv_timeout(REPORT_ACK_TIMEOUT)
                .unwrap_or(Err(ReportError::NoAnswer));
        self.inner
            .lock()
            .unwrap()
            .pending
            .retain(|(id, _)| *id != p.report_id);
        r
    }

    /// The session is over: every report still waiting was not sent.
    pub fn fail_all(&self) {
        for (_, tx) in self.inner.lock().unwrap().pending.drain(..) {
            let _ = tx.send(Err(ReportError::NoAnswer));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_match_the_wire_and_the_doc() {
        let got: Vec<(u8, &str)> = ReportCategory::ALL
            .iter()
            .map(|c| (c.wire(), c.label()))
            .collect();
        assert_eq!(
            got,
            [
                (1, "Sexual content"),
                (2, "Violence or gore"),
                (3, "Harassment or hate"),
                (4, "Spam or scam"),
                (5, "Illegal content or child safety"),
                (6, "Something else"),
            ]
        );
        for c in ReportCategory::ALL {
            assert!(wire::report_category_name(c.wire()).is_some());
        }
    }

    // D19: no identity, or one without the bit, offers no Report.
    #[test]
    fn report_is_offered_only_with_the_bit() {
        assert!(!offers_report(None));
        assert!(!offers_report(Some(SessionIdentity::new(
            false,
            "https://example.org/terms"
        ))));
        assert!(offers_report(Some(SessionIdentity::new(true, ""))));
        assert_eq!(SessionIdentity::new(true, "").terms_url, None);
    }

    #[test]
    fn the_sheet_names_the_host_and_the_contact() {
        let c = report_sheet_copy(
            "https://api.gawk.ioio.fi:4433".into(),
            ReportSubject::Person {
                nickname: "Mika".into(),
            },
        );
        assert_eq!(c.title, "Report Mika");
        assert_eq!(
            c.where_it_goes,
            "The operator of api.gawk.ioio.fi reviews reports."
        );
        assert_eq!(
            c.thanks,
            "Thanks. The operator of api.gawk.ioio.fi will review this."
        );
        assert_eq!(
            c.failed,
            "This report couldn't be sent. Try again, or write to info@tuhismedia.fi."
        );
        let c = report_sheet_copy("https://relay.example:8443".into(), ReportSubject::Stream);
        assert_eq!(c.title, "Report this stream");
        assert_eq!(
            c.where_it_goes,
            "The operator of relay.example:8443 reviews reports."
        );
        let c = report_sheet_copy(
            "https://relay.example:4433".into(),
            ReportSubject::VoiceUser {
                name: "Pekka".into(),
            },
        );
        assert_eq!(
            c.where_it_goes,
            "Pekka is on the voice server, not in gawk. The operator handles this in Mumble."
        );
    }

    #[test]
    fn the_note_counts_as_the_wire_does() {
        assert_eq!(report_note_length("åäö👍".into()), 4);
        let long = "é".repeat(300);
        assert_eq!(report_note_length(report_note_clamp(long)), 280);
    }

    #[test]
    fn the_book_pairs_acks_by_id_and_refusals_in_order() {
        let book = ReportBook::default();
        let person = RoomReportTarget::Person { participant_id: 3 };
        let a = book.begin(&person, "").unwrap();
        let b = book.begin(&person, "").unwrap();
        assert_ne!(a.report_id, b.report_id);
        assert!(book.on_event(&RoomCallEvent::ReportAck {
            report_id: b.report_id
        }));
        assert_eq!(book.wait(b), Ok(()));
        assert!(book.on_event(&RoomCallEvent::Rejected {
            command: wire::ROOM_COMMAND_REPORT,
            reason: wire::ROOM_REJECT_UNSUPPORTED,
            message: String::new(),
        }));
        assert_eq!(book.wait(a), Err(ReportError::Unsupported));
        // Another command's refusal is not a report's.
        assert!(!book.on_event(&RoomCallEvent::Rejected {
            command: wire::ROOM_COMMAND_VOICE_JOIN,
            reason: 0,
            message: String::new(),
        }));
        let c = book.begin(&person, "").unwrap();
        book.fail_all();
        assert_eq!(book.wait(c), Err(ReportError::NoAnswer));
        assert_eq!(
            book.begin(&RoomReportTarget::Person { participant_id: 0 }, "")
                .err(),
            Some(ReportError::Malformed)
        );
        assert_eq!(
            book.begin(&person, &"x".repeat(281)).err(),
            Some(ReportError::Malformed)
        );
    }
}
