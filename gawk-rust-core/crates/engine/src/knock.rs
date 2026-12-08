//! R97's knock (docs/100 §5.3, D3, AJ8): asking to be let into a room that
//! asks. `CONNECT /room/{code}/knock?name=<nick>` opens one server uni
//! stream of length-prefixed `RoomKnock` records, each a whole snapshot;
//! the client sends nothing, and closing the session is Cancel. A knocker
//! is in no roster or count.
//!
//! Every state but waiting is the session's last record: admitted carries
//! the pass the knocker then joins with (`?pass=`, [`crate::room`]), and
//! declined the seconds until the same address may ask again. A 4002 (a
//! drain, a re-homing) knocks again once, silently ([`run_knock`]).
//!
//! The reading is behind [`crate::peek::PeekConn`], the peek's one-stream
//! seam, so tests script the records; the transport side is
//! [`crate::transport::dial_knock_pinned`]. UI-free: the iOS app (gawk-ios)
//! draws the lobby, the waiting page and the outcome cards from what this
//! yields.

use crate::peek::PeekConn;
use crate::relay::{BoxFuture, SessionClose, StartError};
use gawk_wire as wire;
use tokio::sync::mpsc;

/// Where a knock stands (`RoomKnock` state, docs/100 §5.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnockState {
    /// Still asking. `answerable` says whether anyone inside can answer.
    Waiting,
    /// Let in: the record carries the pass.
    Admitted,
    /// Turned away: the record carries the cooldown.
    Declined,
    /// Nobody answered within the relay's knock timeout (10 min).
    Expired,
    /// The room ended.
    Ended,
    /// This address may not ask in this room again for its open period (D9).
    Refused,
}

impl KnockState {
    fn from_wire(state: u8) -> Option<KnockState> {
        Some(match state {
            wire::ROOM_KNOCK_WAITING => KnockState::Waiting,
            wire::ROOM_KNOCK_ADMITTED => KnockState::Admitted,
            wire::ROOM_KNOCK_DECLINED => KnockState::Declined,
            wire::ROOM_KNOCK_EXPIRED => KnockState::Expired,
            wire::ROOM_KNOCK_ENDED => KnockState::Ended,
            wire::ROOM_KNOCK_REFUSED => KnockState::Refused,
            _ => return None,
        })
    }

    /// Every state but waiting ends the knock.
    pub fn is_final(self) -> bool {
        self != KnockState::Waiting
    }
}

/// One `RoomKnock` record, owned.
#[derive(Clone, PartialEq, Eq)]
pub struct RoomKnockInfo {
    pub state: KnockState,
    /// Someone in the room can answer (D6); clear, the app says "Nobody is
    /// in the call yet" and keeps waiting.
    pub answerable: bool,
    /// Admitted only: the 16-byte pass to join with (`?pass=`, hex) and to
    /// keep as the room grant. A credential: never logged (`Debug` prints
    /// only its presence).
    pub pass: Option<Vec<u8>>,
    /// Declined only: seconds until this address may ask again; 0 means
    /// not in this room again.
    pub retry_after_secs: u16,
}

impl std::fmt::Debug for RoomKnockInfo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RoomKnockInfo")
            .field("state", &self.state)
            .field("answerable", &self.answerable)
            .field("pass", &self.pass.is_some())
            .field("retry_after_secs", &self.retry_after_secs)
            .finish()
    }
}

/// How one knock session ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KnockOutcome {
    /// A final record arrived (it was sent on the channel first).
    Answered(KnockState),
    /// The stream or the session went away without one: a room moved to
    /// another pod (4002), the network, or the caller cancelled.
    Closed(SessionClose),
    /// A record that is not a valid `RoomKnock`, or a length out of bounds.
    Malformed(String),
}

/// The knock URL: `/room/{code}/knock?name=<nick>`. The name is sanitized
/// as any nickname and is required (OD6): `Err` when nothing is left of it.
/// https is enforced like every other relay URL.
pub fn room_knock_url(relay_url: &str, code: &str, name: &str) -> Result<String, String> {
    if code.is_empty() {
        return Err("room code is empty".into());
    }
    let name = crate::link::sanitize_nickname(name);
    if name.is_empty() {
        return Err("a name is needed to ask to join".into());
    }
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    url.set_path(&format!("/room/{code}/knock"));
    url.set_query(None);
    url.query_pairs_mut().append_pair("name", &name);
    Ok(url.into())
}

/// The sentence for a refused knock dial (docs/100 §5.3's gates). A 409
/// means the room does not ask: the app joins it as usual instead.
pub fn knock_dial_message(e: &StartError) -> String {
    match e.status {
        400 => "A name is needed to ask to join.".into(),
        403 => "This call isn't taking requests from you right now.".into(),
        404 => "This call has ended, or the link is wrong.".into(),
        409 => "This call doesn't ask: join it directly.".into(),
        429 => "Too many people are asking to join right now. Try again in a moment.".into(),
        451 => "The relay operator has banned this address from rooms.".into(),
        503 => "The relay is restarting. Try again in a moment.".into(),
        _ => e.message.clone(),
    }
}

/// Parses one knock message (Version ‖ Type ‖ payload) into its owned form.
pub fn parse_knock(msg: &[u8]) -> Result<RoomKnockInfo, String> {
    let k = wire::parse_room_knock(msg).map_err(|e| e.to_string())?;
    let state = KnockState::from_wire(k.state).ok_or("unknown knock state")?;
    Ok(RoomKnockInfo {
        state,
        answerable: k.answerable,
        pass: k.pass.map(<[u8]>::to_vec),
        retry_after_secs: k.retry_after,
    })
}

/// Reads the knock stream to its final record, sending each snapshot on
/// `tx`. A closed receiver ends the read as if the session closed.
pub async fn read_knock(
    conn: &dyn PeekConn,
    tx: &mpsc::UnboundedSender<RoomKnockInfo>,
) -> KnockOutcome {
    loop {
        let hdr = match conn.read(wire::ROOM_RECORD_HEADER_SIZE).await {
            Ok(h) => h,
            Err(_) => return KnockOutcome::Closed(conn.closed().await),
        };
        let n = match wire::parse_room_record_length(&hdr) {
            Ok(n) => n,
            Err(e) => return KnockOutcome::Malformed(e.to_string()),
        };
        let msg = match conn.read(n).await {
            Ok(m) => m,
            Err(_) => return KnockOutcome::Closed(conn.closed().await),
        };
        let info = match parse_knock(&msg) {
            Ok(i) => i,
            Err(e) => return KnockOutcome::Malformed(e),
        };
        let state = info.state;
        if tx.send(info).is_err() {
            return KnockOutcome::Closed(SessionClose::Abrupt("stopped".into()));
        }
        if state.is_final() {
            return KnockOutcome::Answered(state);
        }
    }
}

/// Dials one knock session. The engine's transport implements it
/// ([`crate::transport::WtKnockDialer`]); tests script it.
pub trait KnockDialer: Send + Sync {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Box<dyn PeekConn>, StartError>>;
}

/// Runs a knock to its end: dials `url`, reads it, and on a 4002 (the room
/// moved, a drain) knocks once more without a word (docs/100 §5.3); the
/// people inside see the same person arrive again. `Err` is a refused dial
/// ([`knock_dial_message`] says why; 409 means the room does not ask).
/// Dropping the future closes the session, which is Cancel.
pub async fn run_knock(
    dialer: &dyn KnockDialer,
    url: &str,
    tx: &mpsc::UnboundedSender<RoomKnockInfo>,
) -> Result<KnockOutcome, StartError> {
    let mut knocked_again = false;
    loop {
        let conn = dialer.dial(url).await?;
        let outcome = read_knock(conn.as_ref(), tx).await;
        match outcome {
            KnockOutcome::Closed(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING))
                if !knocked_again =>
            {
                knocked_again = true;
            }
            other => return Ok(other),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::relay::StartPhase;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    /// The stream's bytes, then a read error (the session died with
    /// `close`).
    struct Scripted {
        bytes: Mutex<VecDeque<u8>>,
        close: SessionClose,
    }

    impl PeekConn for Scripted {
        fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            Box::pin(async move {
                let mut b = self.bytes.lock().unwrap();
                if b.len() < n {
                    return Err("stream closed".into());
                }
                Ok(b.drain(..n).collect())
            })
        }
        fn closed(&self) -> BoxFuture<'_, SessionClose> {
            Box::pin(async move { self.close.clone() })
        }
    }

    fn record(k: &wire::RoomKnock<'_>) -> Vec<u8> {
        let mut msg = Vec::new();
        wire::append_room_knock(&mut msg, k).unwrap();
        let mut rec = Vec::new();
        wire::append_room_record(&mut rec, &msg).unwrap();
        rec
    }

    fn scripted(recs: &[Vec<u8>], close: SessionClose) -> Scripted {
        Scripted {
            bytes: Mutex::new(recs.concat().into()),
            close,
        }
    }

    fn waiting(answerable: bool) -> Vec<u8> {
        record(&wire::RoomKnock {
            state: wire::ROOM_KNOCK_WAITING,
            answerable,
            ..Default::default()
        })
    }

    const PASS: [u8; wire::ROOM_PASS_SIZE] = [0x5a; wire::ROOM_PASS_SIZE];

    #[test]
    fn the_knock_url_carries_the_sanitized_name() {
        assert_eq!(
            room_knock_url("https://relay.example:4433", "K7XQ2M", "  Mikko \t K ").unwrap(),
            "https://relay.example:4433/room/K7XQ2M/knock?name=Mikko+K"
        );
        // OD6: a name is required.
        assert!(room_knock_url("https://relay.example", "K7XQ2M", " \t").is_err());
        assert!(room_knock_url("https://relay.example", "", "Mikko").is_err());
        assert!(room_knock_url("http://relay.example", "K7XQ2M", "Mikko").is_err());
    }

    #[tokio::test]
    async fn waiting_snapshots_then_admitted_with_the_pass() {
        let conn = scripted(
            &[
                waiting(false),
                waiting(true),
                record(&wire::RoomKnock {
                    state: wire::ROOM_KNOCK_ADMITTED,
                    answerable: true,
                    pass: Some(&PASS),
                    ..Default::default()
                }),
                // Nothing after the final record is read.
                waiting(true),
            ],
            SessionClose::Code(0),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        assert_eq!(
            read_knock(&conn, &tx).await,
            KnockOutcome::Answered(KnockState::Admitted)
        );
        let first = rx.recv().await.unwrap();
        assert_eq!(
            (first.state, first.answerable),
            (KnockState::Waiting, false)
        );
        assert!(rx.recv().await.unwrap().answerable);
        let admitted = rx.recv().await.unwrap();
        assert_eq!(admitted.pass.as_deref(), Some(&PASS[..]));
        assert!(rx.try_recv().is_err());
        // The pass never reaches a Debug string.
        assert!(!format!("{admitted:?}").contains("5a"));
    }

    #[tokio::test]
    async fn each_final_state_ends_the_read() {
        for (state, want) in [
            (wire::ROOM_KNOCK_EXPIRED, KnockState::Expired),
            (wire::ROOM_KNOCK_ENDED, KnockState::Ended),
            (wire::ROOM_KNOCK_REFUSED, KnockState::Refused),
        ] {
            let conn = scripted(
                &[record(&wire::RoomKnock {
                    state,
                    ..Default::default()
                })],
                SessionClose::Code(0),
            );
            let (tx, mut rx) = mpsc::unbounded_channel();
            assert_eq!(read_knock(&conn, &tx).await, KnockOutcome::Answered(want));
            assert_eq!(rx.recv().await.unwrap().state, want);
        }
        let conn = scripted(
            &[record(&wire::RoomKnock {
                state: wire::ROOM_KNOCK_DECLINED,
                retry_after: 30,
                ..Default::default()
            })],
            SessionClose::Code(0),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        assert_eq!(
            read_knock(&conn, &tx).await,
            KnockOutcome::Answered(KnockState::Declined)
        );
        assert_eq!(rx.recv().await.unwrap().retry_after_secs, 30);
    }

    #[tokio::test]
    async fn a_record_that_is_not_a_knock_is_malformed() {
        let mut rec = waiting(false);
        // Reserved flag bits set.
        rec[wire::ROOM_RECORD_HEADER_SIZE + 3] = 0x80;
        let conn = scripted(&[rec], SessionClose::Code(0));
        let (tx, _rx) = mpsc::unbounded_channel();
        assert!(matches!(
            read_knock(&conn, &tx).await,
            KnockOutcome::Malformed(_)
        ));
    }

    struct Dialer {
        conns: Mutex<VecDeque<Result<Scripted, u16>>>,
        dials: Mutex<u32>,
    }

    impl KnockDialer for Dialer {
        fn dial(&self, _url: &str) -> BoxFuture<'_, Result<Box<dyn PeekConn>, StartError>> {
            *self.dials.lock().unwrap() += 1;
            let next = self.conns.lock().unwrap().pop_front();
            Box::pin(async move {
                match next {
                    Some(Ok(c)) => Ok(Box::new(c) as Box<dyn PeekConn>),
                    Some(Err(status)) => Err(StartError {
                        phase: StartPhase::Connect,
                        status,
                        message: format!("status {status}"),
                    }),
                    None => panic!("no scripted knock"),
                }
            })
        }
    }

    fn dialer(conns: Vec<Result<Scripted, u16>>) -> Dialer {
        Dialer {
            conns: Mutex::new(conns.into()),
            dials: Mutex::new(0),
        }
    }

    #[tokio::test]
    async fn a_drain_knocks_again_once() {
        let d = dialer(vec![
            Ok(scripted(&[waiting(true)], SessionClose::Code(4002))),
            Ok(scripted(&[waiting(true)], SessionClose::Code(4002))),
        ]);
        let (tx, mut rx) = mpsc::unbounded_channel();
        let out = run_knock(&d, "https://relay.example/room/K7XQ2M/knock?name=a", &tx)
            .await
            .unwrap();
        // The second drain is not knocked through again.
        assert_eq!(out, KnockOutcome::Closed(SessionClose::Code(4002)));
        assert_eq!(*d.dials.lock().unwrap(), 2);
        assert_eq!(rx.recv().await.unwrap().state, KnockState::Waiting);
        assert_eq!(rx.recv().await.unwrap().state, KnockState::Waiting);

        let d = dialer(vec![
            Ok(scripted(&[waiting(false)], SessionClose::Code(4002))),
            Ok(scripted(
                &[record(&wire::RoomKnock {
                    state: wire::ROOM_KNOCK_ADMITTED,
                    pass: Some(&PASS),
                    ..Default::default()
                })],
                SessionClose::Code(0),
            )),
        ]);
        assert_eq!(
            run_knock(&d, "u", &tx).await.unwrap(),
            KnockOutcome::Answered(KnockState::Admitted)
        );
    }

    #[tokio::test]
    async fn other_closes_and_refused_dials_are_not_retried() {
        let d = dialer(vec![Ok(scripted(&[], SessionClose::Code(408)))]);
        let (tx, _rx) = mpsc::unbounded_channel();
        assert_eq!(
            run_knock(&d, "u", &tx).await.unwrap(),
            KnockOutcome::Closed(SessionClose::Code(408))
        );
        let d = dialer(vec![Err(409)]);
        let e = run_knock(&d, "u", &tx).await.unwrap_err();
        assert_eq!(e.status, 409);
        assert_eq!(*d.dials.lock().unwrap(), 1);
        assert!(knock_dial_message(&e).contains("doesn't ask"));
    }
}
