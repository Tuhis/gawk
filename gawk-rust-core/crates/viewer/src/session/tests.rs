//! The session's policy against a scripted fake transport, on tokio's
//! paused clock: what reconnects, how fast, and what ends a viewer.

use super::*;
use gawk_engine::relay::{KeyframeWriter, SendDatagramError, ServerStream, StartPhase};
use std::sync::Mutex;

/// A session that closes with `close` once `live_for` has passed, and
/// optionally hands the viewer one server stream first.
struct FakeSession {
    close: SessionClose,
    live_for: Duration,
    stream: Mutex<Option<Vec<u8>>>,
}

struct FakeStream(Option<Vec<u8>>);

impl ServerStream for FakeStream {
    fn read_to_end(&mut self, _limit: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        let msg = self.0.take();
        Box::pin(async move { msg.ok_or_else(|| "read twice".to_string()) })
    }
}

impl RelaySession for FakeSession {
    fn send_datagram(&self, _dgram: &[u8]) -> Result<(), SendDatagramError> {
        Ok(())
    }
    fn open_keyframe_stream(&self) -> BoxFuture<'_, Result<Box<dyn KeyframeWriter>, String>> {
        Box::pin(async { Err("a viewer never opens streams".into()) })
    }
    fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>> {
        let msg = self.stream.lock().unwrap().take();
        Box::pin(async move {
            match msg {
                Some(m) => Ok(Box::new(FakeStream(Some(m))) as Box<dyn ServerStream>),
                None => std::future::pending().await,
            }
        })
    }
    fn receive_datagram(&self) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        Box::pin(std::future::pending())
    }
    /// R100: acks a well-formed Report, except one whose note is "hang",
    /// which never gets an answer.
    fn request_bidi(&self, msg: Vec<u8>, _limit: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
        Box::pin(async move {
            let r = gawk_wire::parse_report(&msg).map_err(|e| e.to_string())?;
            if r.note == "hang" {
                std::future::pending::<()>().await;
            }
            let mut ack = Vec::new();
            gawk_wire::append_report_ack(&mut ack);
            Ok(ack)
        })
    }
    fn closed(&self) -> BoxFuture<'_, SessionClose> {
        let (close, after) = (self.close.clone(), self.live_for);
        Box::pin(async move {
            tokio::time::sleep(after).await;
            close
        })
    }
}

/// Hands out one scripted outcome per dial; records every URL and when.
struct FakeDialer {
    script: Mutex<Vec<Result<FakeSession, u16>>>,
    dials: Mutex<Vec<(String, tokio::time::Instant)>>,
}

impl FakeDialer {
    fn new(script: Vec<Result<FakeSession, u16>>) -> Arc<Self> {
        Arc::new(Self {
            script: Mutex::new(script.into_iter().rev().collect()),
            dials: Mutex::new(Vec::new()),
        })
    }

    fn gaps_ms(&self) -> Vec<u64> {
        let d = self.dials.lock().unwrap();
        d.windows(2)
            .map(|w| (w[1].1 - w[0].1).as_millis() as u64)
            .collect()
    }
}

impl SubscribeDialer for FakeDialer {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn RelaySession>, StartError>> {
        self.dials
            .lock()
            .unwrap()
            .push((url.to_owned(), tokio::time::Instant::now()));
        let next = self.script.lock().unwrap().pop().unwrap_or(Err(0));
        Box::pin(async move {
            match next {
                Ok(s) => Ok(Arc::new(s) as Arc<dyn RelaySession>),
                Err(status) => Err(StartError {
                    phase: StartPhase::Connect,
                    status,
                    message: format!("refused {status}"),
                }),
            }
        })
    }
}

#[derive(Default)]
struct Sink {
    states: Mutex<Vec<ViewerState>>,
    events: Mutex<Vec<ViewerEvent>>,
}

impl ViewerSink for Sink {
    fn state(&self, s: ViewerState) {
        self.states.lock().unwrap().push(s);
    }
    fn event(&self, e: ViewerEvent) {
        self.events.lock().unwrap().push(e);
    }
}

fn closes_with(code: Option<u32>, after_ms: u64) -> Result<FakeSession, u16> {
    Ok(FakeSession {
        close: code.map_or(SessionClose::Abrupt("reset".into()), SessionClose::Code),
        live_for: Duration::from_millis(after_ms),
        stream: Mutex::new(None),
    })
}

fn cfg() -> ViewerConfig {
    ViewerConfig {
        relay_url: "https://relay.example:4433".into(),
        broadcast_id: "K7XQ2M".into(),
        preset: PlayoutPreset::Balanced,
        follow_offers: false,
        camera_ticket: String::new(),
    }
}

async fn run_with(
    dialer: Arc<FakeDialer>,
) -> (EndReason, Arc<Sink>, mpsc::UnboundedSender<Command>) {
    let sink = Arc::new(Sink::default());
    let (tx, rx) = mpsc::unbounded_channel();
    let reason = run(cfg(), dialer, sink.clone(), ViewerClock::new(), rx).await;
    (reason, sink, tx)
}

#[test]
fn a_face_subscribes_with_its_view_ticket_and_nothing_else() {
    let os = gawk_engine::relay::CLIENT_OS;
    let app = gawk_engine::defaults::this().app;
    assert_eq!(
        camera_subscribe_url("https://relay.example:4433", "CAM234", "AB01").unwrap(),
        format!("https://relay.example:4433/subscribe/CAM234?camera=ab01&app={app}&os={os}")
    );
}

/// R94 (docs/98 D6): a face whose camera was turned off (4014) ends at
/// once, where a stream would wait for its broadcaster to come back.
#[tokio::test(start_paused = true)]
async fn a_face_ends_when_its_camera_is_turned_off() {
    let dialer = FakeDialer::new(vec![closes_with(
        Some(gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED),
        0,
    )]);
    let sink = Arc::new(Sink::default());
    let (_tx, rx) = mpsc::unbounded_channel();
    let cfg = ViewerConfig {
        camera_ticket: "ab01".into(),
        ..cfg()
    };
    let reason = run(cfg, dialer.clone(), sink, ViewerClock::new(), rx).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED)
    );
    let dials = dialer.dials.lock().unwrap().clone();
    assert_eq!(dials.len(), 1);
    assert!(dials[0].0.contains("camera=ab01"), "{dials:?}");
}

#[test]
fn the_url_carries_owner_labels_and_rejoin() {
    let url = subscribe_url(
        "https://relay.example:4433",
        "K7XQ2M",
        "00ff00ff00ff00ff",
        false,
    )
    .unwrap();
    let os = gawk_engine::relay::CLIENT_OS;
    let app = gawk_engine::defaults::this().app;
    assert_eq!(
        url,
        format!(
            "https://relay.example:4433/subscribe/K7XQ2M?owner=00ff00ff00ff00ff&app={app}&os={os}"
        )
    );
    let again = subscribe_url("https://relay.example:4433", "K7XQ2M", "aa", true).unwrap();
    assert!(again.ends_with("&rejoin=1"));
    assert!(subscribe_url("http://relay.example", "K7XQ2M", "aa", false).is_err());
    assert_eq!(mint_owner().len(), 16);
}

#[tokio::test(start_paused = true)]
async fn a_terminal_close_ends_the_viewer() {
    for code in [
        gawk_wire::CLOSE_CODE_BROADCAST_ENDED,
        gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR,
    ] {
        let dialer = FakeDialer::new(vec![closes_with(Some(code), 100)]);
        let (reason, sink, _tx) = run_with(dialer.clone()).await;
        assert_eq!(reason, EndReason::Closed(code));
        assert_eq!(dialer.dials.lock().unwrap().len(), 1, "never redialled");
        assert_eq!(
            sink.states.lock().unwrap().last(),
            Some(&ViewerState::Ended(EndReason::Closed(code)))
        );
    }
}

#[tokio::test(start_paused = true)]
async fn a_drain_reconnects_at_once_with_rejoin_and_an_abrupt_drop_in_250ms() {
    let dialer = FakeDialer::new(vec![
        closes_with(Some(gawk_wire::CLOSE_CODE_SERVER_DRAINING), 100),
        closes_with(None, 100),
        closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 100),
    ]);
    let (reason, _sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    // Each session lived 100 ms; then 0 ms (drain), then 250 ms (abrupt).
    assert_eq!(dialer.gaps_ms(), [100, 350]);
    let dials = dialer.dials.lock().unwrap();
    assert!(!dials[0].0.contains("rejoin"));
    assert!(dials[1].0.contains("rejoin=1"));
    // A fresh owner token per attempt.
    assert_ne!(dials[0].0, dials[1].0);
}

#[tokio::test(start_paused = true)]
async fn failed_dials_climb_the_ladder_and_give_up_after_ten() {
    // One session that drops, then nothing but refusals (429, relay full).
    let mut script = vec![closes_with(None, 0)];
    script.extend((0..20).map(|_| Err(429)));
    let dialer = FakeDialer::new(script);
    let (reason, _sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(reason, EndReason::GaveUp);
    assert_eq!(dialer.dials.lock().unwrap().len(), 1 + 10);
    assert_eq!(
        dialer.gaps_ms(),
        [
            250, 2000, 4000, 8000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000
        ]
    );
}

// R74 (docs/76 item 28): a PoP whose uplink is full closes with 4012; the
// viewer keeps trying every 20 s, well past the ladder's ten attempts.
#[tokio::test(start_paused = true)]
async fn a_full_party_uplink_retries_every_20s_without_giving_up() {
    let full = Some(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL);
    let mut script: Vec<_> = (0..12).map(|_| closes_with(full, 0)).collect();
    script.push(closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 0));
    let dialer = FakeDialer::new(script);
    let (reason, sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    assert_eq!(dialer.gaps_ms(), vec![20_000; 12]);
    assert!(sink.states.lock().unwrap().iter().any(|s| matches!(
        s,
        ViewerState::Reconnecting {
            close_code: Some(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL),
            delay_ms: 20_000,
            ..
        }
    )));
}

// R74 (docs/76 item 43.7): a viewer that follows offers says so on every
// subscribe to home; one that does not, never.
#[tokio::test(start_paused = true)]
async fn a_viewer_that_follows_offers_sends_lr_on_every_subscribe() {
    let dialer = FakeDialer::new(vec![
        closes_with(None, 0),
        closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 0),
    ]);
    let sink = Arc::new(Sink::default());
    let (_tx, rx) = mpsc::unbounded_channel();
    let cfg = ViewerConfig {
        follow_offers: true,
        ..cfg()
    };
    run(cfg, dialer.clone(), sink, ViewerClock::new(), rx).await;
    let dials = dialer.dials.lock().unwrap().clone();
    assert_eq!(dials.len(), 2);
    assert!(dials.iter().all(|(u, _)| u.ends_with("&lr=1")), "{dials:?}");

    let dialer = FakeDialer::new(vec![closes_with(
        Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED),
        0,
    )]);
    run_with(dialer.clone()).await;
    assert!(!dialer.dials.lock().unwrap()[0].0.contains("lr="));
}

#[tokio::test(start_paused = true)]
async fn an_unknown_broadcast_ends_at_once() {
    let dialer = FakeDialer::new(vec![Err(404)]);
    let (reason, _sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(reason, EndReason::NotFound);
}

#[tokio::test(start_paused = true)]
async fn a_session_closing_announces_the_code_a_bare_close_lacks() {
    // R57: Chrome-shaped closes carry no code; the in-band 0x17 names it.
    let mut closing = Vec::new();
    gawk_wire::append_session_closing(&mut closing, gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR)
        .unwrap();
    let dialer = FakeDialer::new(vec![Ok(FakeSession {
        close: SessionClose::Abrupt("no code".into()),
        live_for: Duration::from_millis(500),
        stream: Mutex::new(Some(closing)),
    })]);
    let (reason, _sink, _tx) = run_with(dialer).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR)
    );
}

#[tokio::test(start_paused = true)]
async fn stop_ends_a_live_viewer() {
    let dialer = FakeDialer::new(vec![closes_with(None, 3_600_000)]);
    let sink = Arc::new(Sink::default());
    let (tx, rx) = mpsc::unbounded_channel();
    let task = tokio::spawn(run(cfg(), dialer, sink.clone(), ViewerClock::new(), rx));
    tokio::time::sleep(Duration::from_millis(50)).await;
    tx.send(Command::Stop).unwrap();
    assert_eq!(task.await.unwrap(), EndReason::Stopped);
    let states = sink.states.lock().unwrap();
    assert_eq!(states[..2], [ViewerState::Connecting, ViewerState::Live]);
}

#[tokio::test(start_paused = true)]
async fn a_404_while_reconnecting_is_a_restarted_relay_not_an_unknown_broadcast() {
    // After a relay restart the broadcast is unknown until its publisher
    // reclaims it: the viewer must keep climbing the ladder, not give up.
    let dialer = FakeDialer::new(vec![
        closes_with(Some(gawk_wire::CLOSE_CODE_SERVER_DRAINING), 100),
        Err(404),
        Err(404),
        closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 100),
    ]);
    let (reason, _sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    assert_eq!(dialer.dials.lock().unwrap().len(), 4);
}

// --- R78 (docs/79 D7): the broadcaster stopped (4014) -------------------------

const STOPPED: u32 = gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED;

fn stopped_states(sink: &Sink) -> usize {
    sink.states
        .lock()
        .unwrap()
        .iter()
        .filter(|s| **s == ViewerState::BroadcastStopped)
        .count()
}

// 4014 is reported once, then the same code is dialled every 5 s plus up to
// 1 s of jitter, through more failed dials than the reconnect budget holds,
// with no Reconnecting narration; a dial that lands plays again.
#[tokio::test(start_paused = true)]
async fn a_stopped_broadcast_waits_on_a_fixed_cadence_and_resumes() {
    let mut script = vec![closes_with(Some(STOPPED), 100)];
    script.extend((0..15).map(|_| Err(404)));
    script.push(closes_with(
        Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED),
        100,
    ));
    let dialer = FakeDialer::new(script);
    let (reason, sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    assert_eq!(
        dialer.dials.lock().unwrap().len(),
        1 + 15 + 1,
        "never gave up"
    );
    let gaps = dialer.gaps_ms();
    assert!((5100..=6100).contains(&gaps[0]), "{gaps:?}");
    for g in &gaps[1..] {
        assert!((5000..=6000).contains(g), "{gaps:?}");
    }
    assert!(
        gaps.windows(2).any(|w| w[0] != w[1]) || gaps.len() < 3,
        "jittered: {gaps:?}"
    );
    assert!(dialer.dials.lock().unwrap()[1].0.contains("rejoin=1"));
    let states = sink.states.lock().unwrap().clone();
    assert_eq!(stopped_states(&sink), 1, "reported once: {states:?}");
    assert!(
        !states
            .iter()
            .any(|s| matches!(s, ViewerState::Reconnecting { .. })),
        "the wait is not narrated as reconnecting: {states:?}"
    );
    let at = states
        .iter()
        .position(|s| *s == ViewerState::BroadcastStopped)
        .unwrap();
    assert_eq!(states[at + 1], ViewerState::Live, "playing again");
    assert!(
        sink.events.lock().unwrap().contains(&ViewerEvent::Flush),
        "the stopped stream's frames are let go"
    );
}

// A terminal close while waiting (the code came back and was killed, or
// garbage-collected) ends the viewer for good.
#[tokio::test(start_paused = true)]
async fn a_terminal_close_during_the_wait_ends_it() {
    for code in [
        gawk_wire::CLOSE_CODE_BROADCAST_ENDED,
        gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR,
    ] {
        let dialer = FakeDialer::new(vec![
            closes_with(Some(STOPPED), 0),
            Err(404),
            closes_with(Some(code), 0),
        ]);
        let (reason, _sink, _tx) = run_with(dialer.clone()).await;
        assert_eq!(reason, EndReason::Closed(code));
        assert_eq!(dialer.dials.lock().unwrap().len(), 3);
    }
}

// Chrome-shaped: the close carries no code, the in-band SessionClosing names
// 4014 (docs/79 D5), and the viewer waits all the same.
#[tokio::test(start_paused = true)]
async fn the_in_band_notice_of_a_stop_waits_too() {
    let mut closing = Vec::new();
    gawk_wire::append_session_closing(&mut closing, STOPPED).unwrap();
    let mut script = vec![Ok(FakeSession {
        close: SessionClose::Abrupt("no code".into()),
        live_for: Duration::from_millis(500),
        stream: Mutex::new(Some(closing)),
    })];
    script.extend((0..12).map(|_| Err(404)));
    script.push(closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 0));
    let dialer = FakeDialer::new(script);
    let (reason, sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    assert_eq!(stopped_states(&sink), 1);
    assert_eq!(dialer.dials.lock().unwrap().len(), 1 + 12 + 1);
}

// The user leaving cancels the wait: no more dials.
#[tokio::test(start_paused = true)]
async fn stop_cancels_the_wait() {
    let mut script = vec![closes_with(Some(STOPPED), 0)];
    script.extend((0..100).map(|_| Err(404)));
    let dialer = FakeDialer::new(script);
    let sink = Arc::new(Sink::default());
    let (tx, rx) = mpsc::unbounded_channel();
    let task = tokio::spawn(run(
        cfg(),
        dialer.clone(),
        sink.clone(),
        ViewerClock::new(),
        rx,
    ));
    tokio::time::sleep(Duration::from_secs(14)).await;
    tx.send(Command::Stop).unwrap();
    assert_eq!(task.await.unwrap(), EndReason::Stopped);
    let dials = dialer.dials.lock().unwrap().len();
    assert!((2..=3).contains(&dials), "{dials}");
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(dialer.dials.lock().unwrap().len(), dials);
    assert_eq!(
        sink.states.lock().unwrap().last(),
        Some(&ViewerState::Ended(EndReason::Stopped))
    );
}

// 8bac8416ded2 (docs/24 finding 20): sessions that connect and die young to a
// watchdog climb their own ladder instead of redialling at 250 ms forever, and
// never spend the give-up budget, since every one of them connected. The
// SPA's `viewer-session.test.ts` pins the same ladder.
#[tokio::test(start_paused = true)]
async fn sessions_that_die_young_back_off_and_never_give_up() {
    let mut script: Vec<_> = (0..RECONNECT_MAX_ATTEMPTS + 3)
        .map(|_| closes_with(None, 8_000))
        .collect();
    script.push(closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 0));
    let dialer = FakeDialer::new(script);
    let (reason, _sink, _tx) = run_with(dialer.clone()).await;
    assert_eq!(
        reason,
        EndReason::Closed(gawk_wire::CLOSE_CODE_BROADCAST_ENDED)
    );
    let delays: Vec<u64> = dialer.gaps_ms().iter().map(|g| g - 8_000).collect();
    assert_eq!(delays[..7], [250, 1000, 2000, 4000, 8000, 15_000, 15_000]);
}

// A session that held clears it: the next abrupt drop is ordinary again.
#[tokio::test(start_paused = true)]
async fn a_session_that_held_clears_the_young_death_ladder() {
    let dialer = FakeDialer::new(vec![
        closes_with(None, 8_000),
        closes_with(None, 8_000),
        closes_with(None, 8_000),
        closes_with(None, SHORT_SESSION_MS + 1_000),
        closes_with(Some(gawk_wire::CLOSE_CODE_BROADCAST_ENDED), 0),
    ]);
    run_with(dialer.clone()).await;
    let gaps = dialer.gaps_ms();
    assert_eq!(gaps[3], SHORT_SESSION_MS + 1_000 + 250);
}

/// R100 (docs/103 D3, D4): the relay's identity on a subscribe session is
/// handed on, and a standalone report is acked on the session in hand, or
/// times out after ten seconds.
#[tokio::test(start_paused = true)]
async fn a_report_rides_the_session_and_the_identity_is_handed_on() {
    let mut identity = Vec::new();
    gawk_wire::append_relay_identity(
        &mut identity,
        &gawk_wire::RelayIdentity {
            server_version: "1.50.0",
            name: "",
            notices: gawk_wire::RELAY_NOTICE_REPORTS,
            terms_url: "",
        },
    )
    .unwrap();
    let dialer = FakeDialer::new(vec![Ok(FakeSession {
        close: SessionClose::Abrupt("reset".into()),
        live_for: Duration::from_secs(60),
        stream: Mutex::new(Some(identity)),
    })]);
    let sink = Arc::new(Sink::default());
    let (tx, rx) = mpsc::unbounded_channel();
    let task = tokio::spawn(run(cfg(), dialer, sink.clone(), ViewerClock::new(), rx));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(sink.events.lock().unwrap().iter().any(|e| matches!(
        e,
        ViewerEvent::RelayIdentity {
            takes_reports: true,
            terms_url
        } if terms_url.is_empty()
    )));
    let (req, answer) = ReportRequest::new(gawk_wire::REPORT_CATEGORY_SPAM, "a note".into());
    tx.send(Command::Report(req)).unwrap();
    assert_eq!(answer.await.unwrap(), Ok(()));
    let (req, answer) = ReportRequest::new(gawk_wire::REPORT_CATEGORY_SPAM, "hang".into());
    let sent = tokio::time::Instant::now();
    tx.send(Command::Report(req)).unwrap();
    assert!(answer.await.unwrap().is_err());
    assert_eq!(sent.elapsed(), REPORT_ACK_TIMEOUT);
    tx.send(Command::Stop).unwrap();
    task.await.unwrap();
}
