//! R91's peek (docs/95 §5.9, D17), for the iOS app (R94, docs/98): looking
//! at a room without joining it. `CONNECT /room/{code}/peek` opens one
//! server uni stream of length-prefixed `RoomPeek` records — a whole
//! snapshot each, one at once and another on each change — and the client
//! sends nothing. A peeker is in no roster or count.
//!
//! The reading is behind [`PeekConn`] so tests script the records; the
//! transport side is [`crate::transport::dial_peek_pinned`].

use crate::relay::{BoxFuture, SessionClose};
use gawk_wire as wire;
use tokio::sync::mpsc;

/// One `RoomPeek` record, owned.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RoomPeekInfo {
    /// The room is over; the record is the session's last and says nothing
    /// else.
    pub ended: bool,
    /// `ROOM_CAP_VOICE` and `ROOM_CAP_CAMERA` as the room has them.
    pub caps: u8,
    /// How many participants the room has.
    pub count: u16,
    /// Up to 24 of their nicknames, in participant ID order. Always empty
    /// in a room that asks (R97, docs/100 OD5): the count is all a stranger
    /// is told.
    pub names: Vec<String>,
    /// R97 (docs/100 D14): the room asks before people join, so the lobby
    /// offers Ask to join (a knock, [`crate::knock`]) instead of Join. Set
    /// only on a peek that asked ([`room_peek_url_with`]).
    pub asks: bool,
}

/// How a peek session ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PeekOutcome {
    /// An ended record arrived (it was sent on the channel first).
    Ended,
    /// The stream or the session went away without one: a room moved to
    /// another pod (4002), the ten-minute cap (408), the network.
    Closed(SessionClose),
    /// A record that is not a valid `RoomPeek`, or a length out of bounds.
    Malformed(String),
}

/// The peek session's one stream, as [`read_peek`] needs it.
pub trait PeekConn: Send + Sync {
    /// Exactly `n` bytes of the peek stream (accepted on the first read).
    fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>>;
    /// The session's close cause, once it is dead.
    fn closed(&self) -> BoxFuture<'_, SessionClose>;
}

/// The peek URL: `/room/{code}/peek` on the relay. https is enforced like
/// every other relay URL.
pub fn room_peek_url(relay_url: &str, code: &str) -> Result<String, String> {
    room_peek_url_with(relay_url, code, false)
}

/// [`room_peek_url`] that, with `ask`, adds `?ask=1` (R97, docs/100 D14):
/// this client understands Ask to join, so the relay may set the peek's
/// asks flag. A relay before R97 ignores it.
pub fn room_peek_url_with(relay_url: &str, code: &str, ask: bool) -> Result<String, String> {
    if code.is_empty() {
        return Err("room code is empty".into());
    }
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    url.set_path(&format!("/room/{code}/peek"));
    url.set_query(ask.then_some("ask=1"));
    Ok(url.into())
}

/// Parses one peek message (Version ‖ Type ‖ payload) into its owned form.
pub fn parse_peek(msg: &[u8]) -> Result<RoomPeekInfo, String> {
    let p = wire::parse_room_peek(msg).map_err(|e| e.to_string())?;
    Ok(RoomPeekInfo {
        ended: p.ended,
        caps: p.caps,
        count: p.count,
        names: p.names.iter().map(|n| (*n).to_owned()).collect(),
        asks: p.asks,
    })
}

/// Reads the peek stream to its end, sending each snapshot on `tx`. A
/// closed receiver ends the read as if the session closed.
pub async fn read_peek(
    conn: &dyn PeekConn,
    tx: &mpsc::UnboundedSender<RoomPeekInfo>,
) -> PeekOutcome {
    loop {
        let hdr = match conn.read(wire::ROOM_RECORD_HEADER_SIZE).await {
            Ok(h) => h,
            Err(_) => return PeekOutcome::Closed(conn.closed().await),
        };
        let n = match wire::parse_room_record_length(&hdr) {
            Ok(n) => n,
            Err(e) => return PeekOutcome::Malformed(e.to_string()),
        };
        let msg = match conn.read(n).await {
            Ok(m) => m,
            Err(_) => return PeekOutcome::Closed(conn.closed().await),
        };
        let info = match parse_peek(&msg) {
            Ok(i) => i,
            Err(e) => return PeekOutcome::Malformed(e),
        };
        let ended = info.ended;
        if tx.send(info).is_err() {
            return PeekOutcome::Closed(SessionClose::Abrupt("stopped".into()));
        }
        if ended {
            return PeekOutcome::Ended;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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

    fn record(p: &wire::RoomPeek<'_>) -> Vec<u8> {
        let mut msg = Vec::new();
        wire::append_room_peek(&mut msg, p).unwrap();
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

    #[test]
    fn the_peek_url_is_the_rooms_own_path() {
        assert_eq!(
            room_peek_url("https://relay.example:4433", "K7XQ2M").unwrap(),
            "https://relay.example:4433/room/K7XQ2M/peek"
        );
        assert!(room_peek_url("http://relay.example", "K7XQ2M").is_err());
        assert!(room_peek_url("https://relay.example", "").is_err());
        // R97 (docs/100 D14): only a client that understands Ask to join
        // asks for the flag.
        assert_eq!(
            room_peek_url_with("https://relay.example:4433", "K7XQ2M", true).unwrap(),
            "https://relay.example:4433/room/K7XQ2M/peek?ask=1"
        );
        assert_eq!(
            room_peek_url_with("https://relay.example:4433", "K7XQ2M", false).unwrap(),
            room_peek_url("https://relay.example:4433", "K7XQ2M").unwrap()
        );
    }

    #[tokio::test]
    async fn a_room_that_asks_says_so_and_sends_no_names() {
        let conn = scripted(
            &[record(&wire::RoomPeek {
                caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
                count: 3,
                asks: true,
                ..Default::default()
            })],
            SessionClose::Code(0),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        read_peek(&conn, &tx).await;
        let p = rx.recv().await.unwrap();
        assert!(p.asks);
        assert_eq!((p.count, p.names.len()), (3, 0));
    }

    #[tokio::test]
    async fn each_snapshot_reaches_the_channel_until_the_session_closes() {
        let conn = scripted(
            &[
                record(&wire::RoomPeek {
                    caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
                    count: 3,
                    names: vec!["Aino", "Kimmo", "Jussi"],
                    ..Default::default()
                }),
                record(&wire::RoomPeek {
                    caps: wire::ROOM_CAP_CAMERA,
                    count: 258,
                    names: vec!["Ä"],
                    ..Default::default()
                }),
            ],
            SessionClose::Code(4002),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        assert_eq!(
            read_peek(&conn, &tx).await,
            PeekOutcome::Closed(SessionClose::Code(4002))
        );
        let first = rx.recv().await.unwrap();
        assert_eq!(first.count, 3);
        assert_eq!(first.names, ["Aino", "Kimmo", "Jussi"]);
        assert_eq!(first.caps, wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA);
        let second = rx.recv().await.unwrap();
        assert_eq!((second.count, second.names.len()), (258, 1));
    }

    #[tokio::test]
    async fn an_ended_record_is_the_last() {
        let conn = scripted(
            &[
                record(&wire::RoomPeek {
                    ended: true,
                    ..Default::default()
                }),
                // Nothing after it is read.
                record(&wire::RoomPeek {
                    count: 1,
                    ..Default::default()
                }),
            ],
            SessionClose::Code(4007),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        assert_eq!(read_peek(&conn, &tx).await, PeekOutcome::Ended);
        assert!(rx.recv().await.unwrap().ended);
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_record_that_is_not_a_peek_is_malformed() {
        // Reserved flag bits set.
        let mut rec = record(&wire::RoomPeek::default());
        let flags = wire::ROOM_RECORD_HEADER_SIZE + 2;
        rec[flags] = 0x80;
        let conn = scripted(&[rec], SessionClose::Code(0));
        let (tx, _rx) = mpsc::unbounded_channel();
        assert!(matches!(
            read_peek(&conn, &tx).await,
            PeekOutcome::Malformed(_)
        ));
    }
}
