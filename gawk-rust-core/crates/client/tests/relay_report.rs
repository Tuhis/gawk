//! R100 RB5 (docs/103 §9): the native apps' report calls against the REAL
//! relay with `-reports` and `-terms-url`: a room report gets its
//! `RoomEventReportAck` and a standalone report its `TypeReportAck`, and
//! both sessions carry the relay's identity (D3), so Report is offered.
//!
//! Ignored by default like the engine's relay suite: it builds and runs the
//! Go relay, and needs RB2's relay (the `-reports` knob). Run with
//! `cargo test -p gawk-client --no-default-features --test relay_report --
//! --ignored --test-threads=1`; `GAWK_IT_RELAY_BIN_DIR` points it at
//! prebuilt binaries.

#[path = "../../engine/tests/support/relay.rs"]
mod relay;

use gawk_client::reports::{ReportCategory, RoomReportTarget, SessionIdentity};
use gawk_client::rooms::{RoomView, RoomWatch, RoomWatchListener};
use gawk_client::viewer::{
    H264Sample, Nv12Frame, PcmBlock, Preset, Viewer, ViewerListener, ViewerOptions, ViewerStats,
    ViewerStatus,
};
use gawk_engine::clock::MonotonicClock;
use gawk_engine::session::Session;
use relay::{Relay, SECRET, collect_identity, config, delta, keyframe};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const TERMS: &str = "https://gawk.example/#/terms";

#[derive(Default)]
struct Rooms(Mutex<Option<RoomView>>);

impl RoomWatchListener for Rooms {
    fn on_room(&self, room: RoomView) {
        *self.0.lock().unwrap() = Some(room);
    }
    fn on_reconnecting(&self, _attempt: u32) {}
    fn on_ended(&self, _reason: String) {}
}

struct Quiet;

impl ViewerListener for Quiet {
    fn on_status(&self, _status: ViewerStatus) {}
    fn on_h264(&self, _sample: H264Sample) {}
    fn on_nv12(&self, _frame: Nv12Frame) {}
    fn on_audio(&self, _pcm: PcmBlock) {}
    fn on_flush(&self) {}
    fn on_unsupported_codec(&self, _codec: String) {}
    fn on_stats(&self, _stats: ViewerStats) {}
}

/// Polls `f` until it answers, for at most ten seconds.
async fn eventually<T>(what: &str, f: impl Fn() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// A static room `code` in a rooms file under a fresh temp dir.
fn rooms_file(code: &str, tag: &str) -> (std::path::PathBuf, String) {
    let dir = std::env::temp_dir().join(format!("gawk-it-{tag}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let rooms = dir.join("rooms.json");
    std::fs::write(
        &rooms,
        format!(r#"[{{"code": "{code}", "displayName": "RB5"}}]"#),
    )
    .unwrap();
    let path = rooms.to_str().unwrap().to_owned();
    (dir, path)
}

fn join(relay: &Relay, code: &str, nick: &str, listener: Arc<Rooms>) -> Arc<RoomWatch> {
    RoomWatch::start(
        relay.url.clone(),
        code.into(),
        nick.into(),
        true,
        listener,
        vec![],
        String::new(),
        String::new(),
        String::new(),
    )
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "builds and runs the real gawk-server with RB2's -reports (cargo test -- --ignored)"]
async fn room_and_standalone_reports_are_acked_by_the_real_relay() {
    let code = "rb5-report";
    let (dir, rooms) = rooms_file(code, "rb5");
    let relay = Relay::start(&[
        "-publish-secret",
        SECRET,
        "-rooms",
        "-rooms-file",
        &rooms,
        "-reports",
        "-terms-url",
        TERMS,
    ]);

    // A room: Mika and Sam. Sam's view says the relay takes reports.
    let mika = Arc::new(Rooms::default());
    let mika_watch = join(&relay, code, "Mika", mika.clone());
    let mika_id = eventually("Mika's RoomState", || {
        mika.0.lock().unwrap().as_ref().map(|v| v.your_id)
    })
    .await;
    let sam = Arc::new(Rooms::default());
    let sam_watch = join(&relay, code, "Sam", sam.clone());
    let view = eventually("Sam's view with the relay's identity", || {
        sam.0
            .lock()
            .unwrap()
            .clone()
            .filter(|v| v.takes_reports && v.people.iter().any(|p| p.id == mika_id))
    })
    .await;
    assert_eq!(view.terms_url.as_deref(), Some(TERMS));
    assert_eq!(
        sam_watch.relay_identity(),
        Some(SessionIdentity {
            takes_reports: true,
            terms_url: Some(TERMS.into()),
        })
    );
    let w = sam_watch.clone();
    let room_report = tokio::task::spawn_blocking(move || {
        w.report(
            ReportCategory::Harassment,
            RoomReportTarget::Person {
                participant_id: mika_id,
            },
            "said things".into(),
        )
    })
    .await
    .unwrap();
    assert_eq!(room_report, Ok(()), "RoomEventReportAck");

    // A standalone stream: a live broadcast and a viewer on it.
    let (session, mut rx) = Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _) = collect_identity(&mut rx).await;
    let sender = session.sender();
    sender.set_codec("avc1.42E02A");
    sender.send_video(keyframe(5_000, 1_000)).await;
    sender.send_video(delta(1_000, 2_000)).await;
    let viewer = Viewer::start(
        ViewerOptions {
            relay_url: relay.url.clone(),
            broadcast_id: id,
            preset: Preset::Balanced,
            insecure: true,
            cert_hashes: vec![],
            follow_offers: false,
            camera_ticket: String::new(),
        },
        Arc::new(Quiet),
    );
    let identity = eventually("the subscribe session's identity", || {
        viewer.relay_identity()
    })
    .await;
    assert!(identity.takes_reports);
    assert_eq!(identity.terms_url.as_deref(), Some(TERMS));
    // From a plain thread, as the apps call it (Task.detached,
    // Dispatchers.IO): no tokio runtime there, unlike spawn_blocking's.
    let v = viewer.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(v.report(ReportCategory::Spam, "a scam link".into()));
    });
    let standalone = rx.await.expect("report panicked");
    assert_eq!(standalone, Ok(()), "TypeReportAck");

    viewer.stop();
    sam_watch.stop();
    mika_watch.stop();
    session.stop().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// D19 against the real relay: without `-reports` or `-terms-url` the
/// relay sends no identity on these sessions, so no Report is offered, and
/// a room report is refused rather than left hanging.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "builds and runs the real gawk-server with RB2's -reports (cargo test -- --ignored)"]
async fn a_relay_without_reports_offers_none() {
    let code = "rb5-noreport";
    let (dir, rooms) = rooms_file(code, "rb5n");
    let relay = Relay::start(&["-publish-secret", SECRET, "-rooms", "-rooms-file", &rooms]);
    let mika = Arc::new(Rooms::default());
    let mika_watch = join(&relay, code, "Mika", mika.clone());
    let mika_id = eventually("Mika's RoomState", || {
        mika.0.lock().unwrap().as_ref().map(|v| v.your_id)
    })
    .await;
    let sam = Arc::new(Rooms::default());
    let sam_watch = join(&relay, code, "Sam", sam.clone());
    eventually("Sam's RoomState", || sam.0.lock().unwrap().clone()).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!sam.0.lock().unwrap().as_ref().unwrap().takes_reports);
    assert_eq!(sam_watch.relay_identity(), None);
    let w = sam_watch.clone();
    let r = tokio::task::spawn_blocking(move || {
        w.report(
            ReportCategory::Other,
            RoomReportTarget::Person {
                participant_id: mika_id,
            },
            String::new(),
        )
    })
    .await
    .unwrap();
    assert!(r.is_err(), "{r:?}");
    sam_watch.stop();
    mika_watch.stop();
    let _ = std::fs::remove_dir_all(dir);
}
