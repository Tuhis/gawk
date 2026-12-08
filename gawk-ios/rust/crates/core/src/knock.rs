//! R97 AJ8 (docs/100 §5.3, D3): asking to be let into a call that asks, as
//! Swift sees it. The knock is its own session on its own route
//! (`/room/{code}/knock?name=…`), the engine's [`gawk_engine::knock`]: no
//! roster, no media, no voice, no room session. The app draws the waiting
//! page and the outcome cards from what [`KnockListener`] is told, and on
//! Admitted joins the room with the pass it carries (D17).
//!
//! A pass is a credential (docs/100 §6): it crosses to Swift once, in the
//! admitted snapshot, to be kept as the room grant, and is never logged
//! here (`KnockInfo`'s `Debug` prints only whether it is there).

use gawk_engine::knock::{self, KnockDialer, KnockOutcome, KnockState, RoomKnockInfo};
use gawk_engine::relay::StartError;
use gawk_engine::room;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, watch};

/// Where a knock stands (`RoomKnock` state).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum KnockPhase {
    /// Still asking; `answerable` says whether anyone inside can answer.
    Waiting,
    /// Let in: `pass_hex` is the pass to join with.
    Admitted,
    /// Turned away: `retry_after_secs` until Ask again; 0 is "not in this
    /// room again" (the app shows the refused card, as the web does).
    Declined,
    /// Nobody answered within the relay's knock timeout (10 min).
    Expired,
    /// The call ended.
    Ended,
    /// This address may not ask in this call again (D9).
    Refused,
}

impl From<KnockState> for KnockPhase {
    fn from(s: KnockState) -> Self {
        match s {
            KnockState::Waiting => KnockPhase::Waiting,
            KnockState::Admitted => KnockPhase::Admitted,
            KnockState::Declined => KnockPhase::Declined,
            KnockState::Expired => KnockPhase::Expired,
            KnockState::Ended => KnockPhase::Ended,
            KnockState::Refused => KnockPhase::Refused,
        }
    }
}

/// One `RoomKnock` snapshot.
#[derive(Clone, PartialEq, Eq, uniffi::Record)]
pub struct KnockInfo {
    pub phase: KnockPhase,
    /// Someone in the call can answer (D6). Clear while waiting, the app
    /// says "Nobody is in the call yet" and keeps waiting.
    pub answerable: bool,
    /// Admitted only: the pass (hex), to join with and to keep as the
    /// room grant. Empty otherwise. A credential: never logged.
    pub pass_hex: String,
    /// Declined only: seconds until this address may ask again.
    pub retry_after_secs: u16,
}

impl std::fmt::Debug for KnockInfo {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KnockInfo")
            .field("phase", &self.phase)
            .field("answerable", &self.answerable)
            .field("pass", &!self.pass_hex.is_empty())
            .field("retry_after_secs", &self.retry_after_secs)
            .finish()
    }
}

impl From<RoomKnockInfo> for KnockInfo {
    fn from(k: RoomKnockInfo) -> Self {
        KnockInfo {
            phase: k.state.into(),
            answerable: k.answerable,
            pass_hex: k.pass.as_deref().map(room::hex_encode).unwrap_or_default(),
            retry_after_secs: k.retry_after_secs,
        }
    }
}

/// How a knock ended.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum KnockEnd {
    /// Its last `on_knock` was a final state: that is the answer.
    Answered,
    /// The relay says the room does not ask (409): join it as usual.
    NotAsking,
    /// Refused before it began. `status` is the relay's (403: this address
    /// is refused for now, D9; 404: no such call, or a relay before R97;
    /// 429, 451, 503 …), `message` the sentence for it.
    DialRefused { status: u16, message: String },
    /// The session went away with no answer, after the one silent knock
    /// again a 4002 gets (§5.3): the app offers Ask again.
    Lost,
}

/// Implemented in Swift; called on the knock's thread.
#[uniffi::export(with_foreign)]
pub trait KnockListener: Send + Sync {
    /// A whole snapshot: waiting ones while it waits, then the final one.
    fn on_knock(&self, knock: KnockInfo);
    /// The knock is over (never after [`RoomKnocker::stop`]).
    fn on_closed(&self, end: KnockEnd);
}

/// One knock. Dropping it (or [`RoomKnocker::stop`]) closes the session,
/// which is Cancel.
#[derive(uniffi::Object)]
pub struct RoomKnocker {
    stop: Mutex<Option<watch::Sender<bool>>>,
}

#[uniffi::export]
impl RoomKnocker {
    /// Asks to be let into `code` on the relay as `name` (required, OD6:
    /// a name that sanitizes to nothing ends at once with a 400-shaped
    /// [`KnockEnd::DialRefused`]). `cert_hashes`: the server's pins
    /// (lowercase hex), empty for the system store.
    #[uniffi::constructor(default(cert_hashes = []))]
    pub fn start(
        relay_url: String,
        code: String,
        name: String,
        insecure: bool,
        listener: Arc<dyn KnockListener>,
        cert_hashes: Vec<String>,
    ) -> Arc<Self> {
        let pins = gawk_engine::transport::cert_hashes_from_hex(&cert_hashes);
        let (stop_tx, stop_rx) = watch::channel(false);
        std::thread::Builder::new()
            .name("gawk-knock".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("a tokio runtime");
                rt.block_on(async move {
                    let url = match knock::room_knock_url(&relay_url, &code, &name) {
                        Ok(u) => u,
                        Err(message) => {
                            return listener.on_closed(KnockEnd::DialRefused {
                                status: 400,
                                message,
                            });
                        }
                    };
                    let dialer = gawk_engine::transport::WtKnockDialer {
                        origin: gawk_engine::defaults::origin().to_owned(),
                        insecure,
                        pins,
                    };
                    drive(&dialer, &url, listener.as_ref(), stop_rx).await;
                });
            })
            .expect("spawn the knock thread");
        Arc::new(Self {
            stop: Mutex::new(Some(stop_tx)),
        })
    }

    /// Cancel: closes the knock. Nothing more is said to the listener.
    pub fn stop(&self) {
        if let Some(tx) = self.stop.lock().unwrap().take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for RoomKnocker {
    fn drop(&mut self) {
        self.stop();
    }
}

fn end_of(r: Result<KnockOutcome, StartError>) -> KnockEnd {
    match r {
        Ok(KnockOutcome::Answered(_)) => KnockEnd::Answered,
        Ok(KnockOutcome::Closed(_) | KnockOutcome::Malformed(_)) => KnockEnd::Lost,
        Err(e) if e.status == 409 => KnockEnd::NotAsking,
        Err(e) => KnockEnd::DialRefused {
            status: e.status,
            message: knock::knock_dial_message(&e),
        },
    }
}

/// Runs one knock: the dial, its snapshots and its end, told to `listener`
/// unless `stop` turned true first (Cancel, which drops the session).
pub(crate) async fn drive(
    dialer: &dyn KnockDialer,
    url: &str,
    listener: &dyn KnockListener,
    mut stop: watch::Receiver<bool>,
) {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let run = knock::run_knock(dialer, url, &tx);
    tokio::pin!(run);
    let stopped = async |stop: &mut watch::Receiver<bool>| loop {
        if stop.changed().await.is_err() || *stop.borrow() {
            return;
        }
    };
    let outcome = loop {
        tokio::select! {
            biased;
            _ = stopped(&mut stop) => return,
            Some(info) = rx.recv() => listener.on_knock(info.into()),
            r = &mut run => break r,
        }
    };
    while let Ok(info) = rx.try_recv() {
        listener.on_knock(info.into());
    }
    listener.on_closed(end_of(outcome));
}

#[cfg(test)]
mod tests {
    use super::*;
    use gawk_engine::peek::PeekConn;
    use gawk_engine::relay::{BoxFuture, SessionClose, StartPhase};
    use gawk_wire as wire;
    use std::collections::VecDeque;
    use std::time::Duration;

    #[derive(Default)]
    struct Heard(Mutex<Vec<String>>);

    impl KnockListener for Heard {
        fn on_knock(&self, k: KnockInfo) {
            self.0.lock().unwrap().push(format!(
                "knock {:?} answerable={} pass={} retry={}",
                k.phase, k.answerable, k.pass_hex, k.retry_after_secs
            ));
        }
        fn on_closed(&self, end: KnockEnd) {
            self.0.lock().unwrap().push(format!("closed {end:?}"));
        }
    }

    /// The stream's bytes; then a dead session with `close`, or with
    /// `hang` a read that never returns.
    struct Scripted {
        bytes: Mutex<VecDeque<u8>>,
        close: SessionClose,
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
                    None => Err("stream closed".into()),
                }
            })
        }
        fn closed(&self) -> BoxFuture<'_, SessionClose> {
            Box::pin(async move { self.close.clone() })
        }
    }

    /// Hands out scripted knocks in turn, or a refusal with a status.
    struct Dialer {
        conns: Mutex<VecDeque<Result<Scripted, u16>>>,
        dials: Mutex<Vec<String>>,
    }

    impl KnockDialer for Dialer {
        fn dial(&self, url: &str) -> BoxFuture<'_, Result<Box<dyn PeekConn>, StartError>> {
            self.dials.lock().unwrap().push(url.to_owned());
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
            dials: Mutex::default(),
        }
    }

    fn record(k: &wire::RoomKnock<'_>) -> Vec<u8> {
        let mut msg = Vec::new();
        wire::append_room_knock(&mut msg, k).unwrap();
        let mut rec = Vec::new();
        wire::append_room_record(&mut rec, &msg).unwrap();
        rec
    }

    fn conn(recs: &[Vec<u8>], close: SessionClose) -> Scripted {
        Scripted {
            bytes: Mutex::new(recs.concat().into()),
            close,
            hang: false,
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

    fn admitted() -> Vec<u8> {
        record(&wire::RoomKnock {
            state: wire::ROOM_KNOCK_ADMITTED,
            answerable: true,
            pass: Some(&PASS),
            ..Default::default()
        })
    }

    async fn run(d: &Dialer) -> Vec<String> {
        let heard = Heard::default();
        let (_stop, stop_rx) = watch::channel(false);
        drive(
            d,
            "https://relay.test/room/K7XQ2P/knock?name=Mikko",
            &heard,
            stop_rx,
        )
        .await;
        heard.0.into_inner().unwrap()
    }

    /// AJ6: nobody inside, then someone who can answer, then Let in: the
    /// pass reaches Swift in the admitted snapshot, and the knock is over.
    #[tokio::test]
    async fn waiting_then_let_in_hands_over_the_pass() {
        let d = dialer(vec![Ok(conn(
            &[waiting(false), waiting(true), admitted()],
            SessionClose::Code(0),
        ))]);
        assert_eq!(
            run(&d).await,
            [
                "knock Waiting answerable=false pass= retry=0".to_owned(),
                "knock Waiting answerable=true pass= retry=0".to_owned(),
                format!(
                    "knock Admitted answerable=true pass={} retry=0",
                    "5a".repeat(16)
                ),
                "closed Answered".to_owned(),
            ]
        );
    }

    /// AJ6: each way a knock ends has its own snapshot, then Answered.
    #[tokio::test]
    async fn each_outcome_is_its_own_snapshot() {
        for (state, retry, want) in [
            (
                wire::ROOM_KNOCK_DECLINED,
                30,
                "Declined answerable=false pass= retry=30",
            ),
            (
                wire::ROOM_KNOCK_DECLINED,
                0,
                "Declined answerable=false pass= retry=0",
            ),
            (
                wire::ROOM_KNOCK_EXPIRED,
                0,
                "Expired answerable=false pass= retry=0",
            ),
            (
                wire::ROOM_KNOCK_ENDED,
                0,
                "Ended answerable=false pass= retry=0",
            ),
            (
                wire::ROOM_KNOCK_REFUSED,
                0,
                "Refused answerable=false pass= retry=0",
            ),
        ] {
            let d = dialer(vec![Ok(conn(
                &[record(&wire::RoomKnock {
                    state,
                    retry_after: retry,
                    ..Default::default()
                })],
                SessionClose::Code(0),
            ))]);
            assert_eq!(
                run(&d).await,
                [format!("knock {want}"), "closed Answered".to_owned()]
            );
        }
    }

    /// AJ6: a 4002 knocks once more without a visible change; the second
    /// session's answer is the knock's.
    #[tokio::test]
    async fn a_drain_knocks_again_silently() {
        let d = dialer(vec![
            Ok(conn(&[waiting(true)], SessionClose::Code(4002))),
            Ok(conn(&[waiting(true), admitted()], SessionClose::Code(0))),
        ]);
        let heard = run(&d).await;
        assert_eq!(heard.last().unwrap(), "closed Answered");
        assert!(heard[heard.len() - 2].starts_with("knock Admitted"));
        assert_eq!(d.dials.lock().unwrap().len(), 2, "one knock again");
        assert!(!heard.iter().any(|l| l.contains("Lost")));
    }

    /// A second drain, or any other close with no answer, is Lost (Ask
    /// again); a malformed record is too.
    #[tokio::test]
    async fn a_knock_with_no_answer_is_lost() {
        let d = dialer(vec![
            Ok(conn(&[waiting(true)], SessionClose::Code(4002))),
            Ok(conn(&[], SessionClose::Code(4002))),
        ]);
        assert_eq!(run(&d).await.last().unwrap(), "closed Lost");
        let mut bad = waiting(true);
        bad[wire::ROOM_RECORD_HEADER_SIZE + 3] = 0x80;
        let d = dialer(vec![Ok(conn(&[bad], SessionClose::Code(0)))]);
        assert_eq!(run(&d).await, ["closed Lost"]);
    }

    /// 409 means the call no longer asks: the app joins as usual. Every
    /// other refusal says why, in the engine's words.
    #[tokio::test]
    async fn refused_dials_say_why() {
        let d = dialer(vec![Err(409)]);
        assert_eq!(run(&d).await, ["closed NotAsking"]);
        let d = dialer(vec![Err(403)]);
        let heard = run(&d).await;
        assert_eq!(heard.len(), 1);
        assert!(heard[0].contains("status: 403"), "{heard:?}");
        assert!(
            heard[0].contains("isn't taking requests from you"),
            "{heard:?}"
        );
        let d = dialer(vec![Err(404)]);
        assert!(run(&d).await[0].contains("status: 404"));
    }

    /// Cancel: a stopped knock drops its session and says nothing more.
    #[tokio::test]
    async fn cancel_says_nothing_more() {
        let d = dialer(vec![Ok(Scripted {
            bytes: Mutex::new(waiting(true).into()),
            close: SessionClose::Code(0),
            hang: true,
        })]);
        let heard = Heard::default();
        let (stop, stop_rx) = watch::channel(false);
        let run = drive(&d, "u", &heard, stop_rx);
        tokio::pin!(run);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), &mut run)
                .await
                .is_err(),
            "still waiting"
        );
        stop.send(true).unwrap();
        tokio::time::timeout(Duration::from_secs(1), run)
            .await
            .expect("Cancel ends it");
        assert_eq!(
            *heard.0.lock().unwrap(),
            ["knock Waiting answerable=true pass= retry=0"]
        );
    }

    /// docs/100 §6: a pass is a credential; a printed snapshot never
    /// carries it.
    #[test]
    fn a_pass_never_reaches_a_debug_string() {
        let k: KnockInfo = RoomKnockInfo {
            state: KnockState::Admitted,
            answerable: true,
            pass: Some(PASS.to_vec()),
            retry_after_secs: 0,
        }
        .into();
        assert_eq!(k.pass_hex, "5a".repeat(16));
        assert!(!format!("{k:?}").contains("5a5a"));
    }
}
