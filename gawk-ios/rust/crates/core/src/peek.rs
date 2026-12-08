//! R94 (docs/98; R91's peek, docs/95 §5.9, §5.10): looking at a room
//! without joining it, for the lobby and the after-call screen. A peeker is
//! in no roster or count, sends nothing, and does not keep a room open.

use gawk_engine::peek::{self, PeekConn, PeekOutcome, RoomPeekInfo};
use gawk_engine::relay::StartError;
use gawk_wire as wire;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

/// How long the first record may take, the dial included, before the room
/// counts as unavailable (docs/95 §5.10: "no record came in 5 s").
pub const FIRST_RECORD_WAIT: Duration = Duration::from_secs(5);

/// One look at the room.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PeekInfo {
    /// The room is over ("This call has ended"); nothing else is set.
    pub ended: bool,
    /// The room has voice.
    pub voice: bool,
    /// The room has cameras: it is a call.
    pub cameras: bool,
    /// How many people are in it.
    pub count: u32,
    /// Up to 24 of their names, in the order they came. Always empty in a
    /// call that asks (R97, docs/100 OD5): the count is all a stranger is
    /// told.
    pub names: Vec<String>,
    /// R97 (docs/100 D14, AJ8): the call asks before people join, so the
    /// lobby offers Ask to join instead of Join call. This app always
    /// peeks with `ask=1`; a relay before R97 never sets it.
    #[uniffi(default)]
    pub asks: bool,
}

impl From<RoomPeekInfo> for PeekInfo {
    fn from(p: RoomPeekInfo) -> Self {
        PeekInfo {
            ended: p.ended,
            voice: p.caps & wire::ROOM_CAP_VOICE != 0,
            cameras: p.caps & wire::ROOM_CAP_CAMERA != 0,
            count: u32::from(p.count),
            names: p.names,
            asks: p.asks,
        }
    }
}

/// How a peek ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PeekEnd {
    /// Nothing to be had: the dial was refused (an unknown code, a relay
    /// built before peeks, a refused origin, a limit — the relay answers
    /// them alike) or no record came within five seconds. The app joins as
    /// it would without a peek.
    Unavailable,
    /// The look went away after at least one record: the room moved to
    /// another pod, the relay's ten-minute cap, the network. Start a new
    /// peeker to look again.
    Lost,
    /// The room ended; its last `on_peek` said so.
    Ended,
}

/// Implemented in Swift; called on the peek's thread.
#[uniffi::export(with_foreign)]
pub trait PeekListener: Send + Sync {
    /// A whole snapshot: one at once, another whenever it changes.
    fn on_peek(&self, peek: PeekInfo);
    /// The peek is over (never after [`RoomPeeker::stop`]).
    fn on_closed(&self, end: PeekEnd);
}

/// A look at a room. Dropping it (or [`RoomPeeker::stop`]) ends it.
#[derive(uniffi::Object)]
pub struct RoomPeeker {
    stop: Mutex<Option<watch::Sender<bool>>>,
}

#[uniffi::export]
impl RoomPeeker {
    /// Looks at room `code` on the relay. `cert_hashes`: the server's pins
    /// (lowercase hex), empty for the system store.
    #[uniffi::constructor(default(cert_hashes = []))]
    pub fn start(
        relay_url: String,
        code: String,
        insecure: bool,
        listener: Arc<dyn PeekListener>,
        cert_hashes: Vec<String>,
    ) -> Arc<Self> {
        let pins = gawk_engine::transport::cert_hashes_from_hex(&cert_hashes);
        let (stop_tx, stop_rx) = watch::channel(false);
        std::thread::Builder::new()
            .name("gawk-peek".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("a tokio runtime");
                rt.block_on(async move {
                    let dial = async move {
                        // R97 (docs/100 D14): this app understands Ask
                        // to join, so the relay may say the call asks.
                        let url =
                            peek::room_peek_url_with(&relay_url, &code, true).map_err(|e| {
                                StartError {
                                    phase: gawk_engine::relay::StartPhase::Connect,
                                    status: 0,
                                    message: e,
                                }
                            })?;
                        let conn = gawk_engine::transport::dial_peek_pinned(
                            &url,
                            gawk_engine::defaults::origin(),
                            insecure,
                            &pins,
                        )
                        .await?;
                        Ok(Arc::new(conn) as Arc<dyn PeekConn>)
                    };
                    drive(dial, listener.as_ref(), stop_rx, FIRST_RECORD_WAIT).await;
                });
            })
            .expect("spawn the peek thread");
        Arc::new(Self {
            stop: Mutex::new(Some(stop_tx)),
        })
    }

    pub fn stop(&self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for RoomPeeker {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Runs one peek: the dial, the records, and the end, told to `listener`
/// unless `stop` turned true first. The first record (the dial included)
/// must come within `first_wait`.
pub(crate) async fn drive(
    dial: impl Future<Output = Result<Arc<dyn PeekConn>, StartError>>,
    listener: &dyn PeekListener,
    mut stop: watch::Receiver<bool>,
    first_wait: Duration,
) {
    let first_deadline = tokio::time::Instant::now() + first_wait;
    let stopped = async |stop: &mut watch::Receiver<bool>| loop {
        if stop.changed().await.is_err() || *stop.borrow() {
            return;
        }
    };
    let conn = tokio::select! {
        r = tokio::time::timeout_at(first_deadline, dial) => match r {
            Ok(Ok(c)) => c,
            _ => return listener.on_closed(PeekEnd::Unavailable),
        },
        _ = stopped(&mut stop) => return,
    };
    let (tx, mut rx) = mpsc::unbounded_channel();
    let reader = {
        let conn = conn.clone();
        tokio::spawn(async move { peek::read_peek(conn.as_ref(), &tx).await })
    };
    let mut seen = false;
    let end = loop {
        let first = tokio::time::sleep_until(first_deadline);
        tokio::select! {
            rec = rx.recv() => match rec {
                Some(p) => {
                    seen = true;
                    listener.on_peek(p.into());
                }
                None => break match reader.await {
                    Ok(PeekOutcome::Ended) => PeekEnd::Ended,
                    _ if seen => PeekEnd::Lost,
                    _ => PeekEnd::Unavailable,
                },
            },
            _ = first, if !seen => {
                reader.abort();
                break PeekEnd::Unavailable;
            }
            _ = stopped(&mut stop) => {
                reader.abort();
                return;
            }
        }
    };
    listener.on_closed(end);
}

#[cfg(test)]
mod tests {
    use super::*;
    use gawk_engine::relay::{BoxFuture, SessionClose, StartPhase};
    use std::collections::VecDeque;

    #[derive(Default)]
    struct Heard(Mutex<Vec<String>>);

    impl PeekListener for Heard {
        fn on_peek(&self, p: PeekInfo) {
            self.0.lock().unwrap().push(format!(
                "peek ended={} voice={} cameras={} {} {}",
                p.ended,
                p.voice,
                p.cameras,
                p.count,
                p.names.join(",")
            ));
        }
        fn on_closed(&self, end: PeekEnd) {
            self.0.lock().unwrap().push(format!("closed {end:?}"));
        }
    }

    /// The stream's bytes; then either a dead session or, with `hang`, a
    /// read that never returns.
    struct Scripted {
        bytes: Mutex<VecDeque<u8>>,
        hang: bool,
    }

    impl PeekConn for Scripted {
        fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            Box::pin(async move {
                let next = {
                    let mut b = self.bytes.lock().unwrap();
                    (b.len() >= n).then(|| b.drain(..n).collect())
                };
                match next {
                    Some(v) => Ok(v),
                    None if self.hang => std::future::pending().await,
                    None => Err("closed".into()),
                }
            })
        }
        fn closed(&self) -> BoxFuture<'_, SessionClose> {
            Box::pin(async { SessionClose::Code(4002) })
        }
    }

    fn record(p: &wire::RoomPeek<'_>) -> Vec<u8> {
        let mut msg = Vec::new();
        wire::append_room_peek(&mut msg, p).unwrap();
        let mut rec = Vec::new();
        wire::append_room_record(&mut rec, &msg).unwrap();
        rec
    }

    fn conn(recs: &[Vec<u8>], hang: bool) -> Arc<dyn PeekConn> {
        Arc::new(Scripted {
            bytes: Mutex::new(recs.concat().into()),
            hang,
        })
    }

    async fn run(dial: Result<Arc<dyn PeekConn>, StartError>) -> Vec<String> {
        let heard = Heard::default();
        let (_stop, stop_rx) = watch::channel(false);
        drive(async { dial }, &heard, stop_rx, Duration::from_millis(200)).await;
        heard.0.into_inner().unwrap()
    }

    fn call() -> Vec<u8> {
        record(&wire::RoomPeek {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            count: 3,
            names: vec!["Aino", "Kimmo", "Jussi"],
            ..Default::default()
        })
    }

    #[tokio::test]
    async fn a_call_is_seen_then_lost_when_the_room_moves() {
        assert_eq!(
            run(Ok(conn(&[call()], false))).await,
            [
                "peek ended=false voice=true cameras=true 3 Aino,Kimmo,Jussi",
                "closed Lost"
            ]
        );
    }

    /// R97 AJ8 (docs/100 D14, OD5): a call that asks says so, with the
    /// count and no names; the lobby shows Ask to join.
    #[tokio::test]
    async fn a_call_that_asks_says_so_with_the_count_only() {
        let (_stop, stop_rx) = watch::channel(false);
        let asks = record(&wire::RoomPeek {
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            count: 3,
            asks: true,
            ..Default::default()
        });
        let c = conn(&[asks], true);
        let seen: Arc<Mutex<Vec<PeekInfo>>> = Arc::default();
        struct Keep(Arc<Mutex<Vec<PeekInfo>>>);
        impl PeekListener for Keep {
            fn on_peek(&self, p: PeekInfo) {
                self.0.lock().unwrap().push(p);
            }
            fn on_closed(&self, _end: PeekEnd) {}
        }
        let keep = Keep(seen.clone());
        let run = drive(async { Ok(c) }, &keep, stop_rx, Duration::from_millis(50));
        let _ = tokio::time::timeout(Duration::from_millis(200), run).await;
        let seen = seen.lock().unwrap().clone();
        assert_eq!(
            seen,
            [PeekInfo {
                ended: false,
                voice: true,
                cameras: true,
                count: 3,
                names: vec![],
                asks: true,
            }]
        );
        // The peek this app dials always asks for the flag.
        assert_eq!(
            peek::room_peek_url_with("https://relay.test:4433", "K7XQ2P", true).unwrap(),
            "https://relay.test:4433/room/K7XQ2P/peek?ask=1"
        );
    }

    #[tokio::test]
    async fn an_ended_room_says_so_last() {
        let ended = record(&wire::RoomPeek {
            ended: true,
            ..Default::default()
        });
        assert_eq!(
            run(Ok(conn(&[call(), ended], false))).await,
            [
                "peek ended=false voice=true cameras=true 3 Aino,Kimmo,Jussi",
                "peek ended=true voice=false cameras=false 0 ",
                "closed Ended"
            ]
        );
    }

    #[tokio::test]
    async fn a_refused_dial_is_unavailable() {
        let refused = StartError {
            phase: StartPhase::Connect,
            status: 404,
            message: "status 404".into(),
        };
        assert_eq!(run(Err(refused)).await, ["closed Unavailable"]);
    }

    #[tokio::test]
    async fn no_record_in_time_is_unavailable() {
        assert_eq!(run(Ok(conn(&[], true))).await, ["closed Unavailable"]);
        // A session that dies before its first record is the same.
        assert_eq!(run(Ok(conn(&[], false))).await, ["closed Unavailable"]);
    }

    #[tokio::test]
    async fn a_seen_room_outlives_the_first_record_wait() {
        // Records keep coming after the wait; the look is not cut.
        let heard = Heard::default();
        let (_stop, stop_rx) = watch::channel(false);
        let c = conn(&[call()], true);
        let run = drive(async { Ok(c) }, &heard, stop_rx, Duration::from_millis(50));
        assert!(
            tokio::time::timeout(Duration::from_millis(300), run)
                .await
                .is_err(),
            "still looking"
        );
        assert_eq!(heard.0.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_stopped_peek_says_nothing() {
        let heard = Heard::default();
        let (stop, stop_rx) = watch::channel(false);
        let c = conn(&[], true);
        stop.send(true).unwrap();
        drive(async { Ok(c) }, &heard, stop_rx, Duration::from_secs(5)).await;
        assert!(heard.0.lock().unwrap().is_empty());
    }
}
