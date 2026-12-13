//! Integration against the REAL gawk-server binary (docs/38 D18): "a
//! hand-written fake would only assert the engine against our belief about
//! the relay, which is the belief most worth doubting in a second
//! implementation of a protocol" — and this is the third.
//!
//! Ignored by default (they build and run the Go relay); CI and developers
//! run them with `cargo test -p gawk-engine --test relay_integration --
//! --ignored`. The harness mirrors the Go engine's
//! relay_integration_test.go: build gawk-server + gawk-devcert, self-signed
//! certs, free ports, poll /healthz.

#[path = "support/relay.rs"]
mod relay;
#[path = "support/udp_gate.rs"]
mod udp_gate;

use gawk_engine::clock::MonotonicClock;
use gawk_engine::relay::StartPhase;
use gawk_engine::room::RoomConn as _;
use gawk_engine::session::{EngineEvent, Session};
use relay::*;
use std::sync::Arc;
use std::time::Duration;

// The whole publisher protocol against the real relay: dial with the Origin
// header, announce + token + capabilities by type, keyframes on reliable
// streams, deltas on datagrams, clean stop.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn publishes_to_the_real_relay() {
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let (session, mut rx) = Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
        .await
        .unwrap();

    let (id, token) = collect_identity(&mut rx).await;
    assert_eq!(id.len(), 6, "announced code: {id}");
    assert!(
        id.chars()
            .all(|c| gawk_wire::BROADCAST_ID_ALPHABET.contains(c))
    );
    assert_eq!(token.len(), 32, "16-byte token, hex-encoded: {token}");

    // The relay's capabilities ride their own stream and arrive in no fixed
    // order relative to the announce and the token (docs/22 finding 9); a
    // delta burst fired before they land carries no parity and the R29
    // assertions below would flake. Wait for them the way a real capture
    // pipeline's first frames effectively do.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while session.stats().parity_level == 0 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "capabilities never arrived: {:?}",
            session.stats()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let sender = session.sender();
    sender.set_codec("avc1.42E02A");
    sender.send_video(keyframe(50_000, 1_000)).await;
    for i in 0..10u64 {
        sender.send_video(delta(5_000, 2_000 + i)).await;
    }
    // Give the reliable keyframe stream a moment to complete.
    tokio::time::sleep(Duration::from_millis(300)).await;

    let st = session.stats();
    assert!(
        st.sent_frames >= 10,
        "frames should reach the relay: {st:?}"
    );
    assert!(
        st.keyframe_streams_sent >= 1,
        "the keyframe rides a reliable stream: {st:?}"
    );
    // R29: the relay advertises parity (fleet default 2), so deltas carried
    // trailing parity symbols — capabilities arrived and were applied.
    assert!(
        st.parity_level > 0,
        "capabilities should have arrived: {st:?}"
    );
    assert!(st.parity_chunks_sent > 0, "{st:?}");

    session.stop().await;
    let ended = next_event(&mut rx, "ended", 5).await;
    assert_eq!(ended, EngineEvent::Ended { error: None });
}

// Gate 2a (docs/38 D2), proven end to end through the vendored patch: the
// HTTP status of a refused CONNECT reaches StartError. These are the
// relay's real statuses, not a fake's.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn rejection_statuses_surface_through_the_patched_transport() {
    let relay = Relay::start(&["-publish-secret", SECRET]);

    // Wrong secret → 401.
    let mut cfg = config(&relay, "", "");
    cfg.publish_secret = "wrong".into();
    let err = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap_err();
    assert_eq!((err.phase, err.status), (StartPhase::Connect, 401), "{err}");

    // A well-formed but unknown ID with a fabricated token → 403 (the token
    // cannot verify).
    let cfg = config(&relay, "ABCDEF", &"00".repeat(16));
    let err = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap_err();
    assert_eq!((err.phase, err.status), (StartPhase::Connect, 403), "{err}");

    // An invalid ID → 404.
    let cfg = config(&relay, "IL0", &"00".repeat(16));
    let err = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap_err();
    assert_eq!((err.phase, err.status), (StartPhase::Connect, 404), "{err}");
}

// G9: a rolling relay restart. The drain's 4002 is read from the
// CLOSE_WEBTRANSPORT_SESSION capsule (gate 2b), classified non-terminal,
// and the session reclaims its code on the restarted relay with the same
// frameId space.
#[cfg(unix)]
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn resume_survives_a_relay_restart() {
    let mut relay = Relay::start(&["-publish-secret", SECRET]);
    let (session, mut rx) = Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _token) = collect_identity(&mut rx).await;

    let sender = session.sender();
    sender.set_codec("avc1.42E02A");
    sender.send_video(keyframe(10_000, 1_000)).await;
    sender.send_video(delta(5_000, 2_000)).await;
    let frames_before = session.stats().encoded_frames;

    // Rolling restart: drain (4002 to every session), then the replacement
    // comes up on the same address. The resume key is derived from the
    // publish secret, so the restarted relay verifies the old token.
    relay.drain_and_stop();
    let relay = relay.restart();

    // The session must come back on its own — resuming, then resumed.
    let mut resumed = false;
    for _ in 0..20 {
        match next_event(&mut rx, "resuming/resumed", 30).await {
            EngineEvent::Resumed => {
                resumed = true;
                break;
            }
            EngineEvent::Resuming { .. } => continue,
            EngineEvent::Ended { error } => panic!("session ended instead of resuming: {error:?}"),
            _ => continue,
        }
    }
    assert!(resumed);
    assert_eq!(
        session.broadcast_id(),
        id,
        "the SAME code, reclaimed — never a mint"
    );

    // The frameId space carried over (continuity is the resume signal) and
    // frames flow to the restarted relay.
    sender.send_video(delta(5_000, 3_000)).await;
    let st = session.stats();
    assert_eq!(st.encoded_frames, frames_before + 1);
    assert!(st.resumes >= 1);

    session.stop().await;
    drop(relay);
}

/// A bare room participant for the test's second seat: the engine's
/// transport adapter (dial + one control stream) driven by hand, so what it
/// sees is the relay's RoomState, not the engine's summary of it.
struct Participant {
    conn: gawk_engine::transport::WtRoomConn,
}

impl Participant {
    async fn join(relay: &Relay, code: &str) -> Participant {
        let url = gawk_engine::room::room_url(&relay.url, code, "", "").unwrap();
        Participant::dial(&url, 0, "second").await
    }

    /// Dials `url` (a join or a call mint) and says RoomHello with `caps`,
    /// as a browser would.
    async fn dial(url: &str, caps: u8, nickname: &str) -> Participant {
        let conn = gawk_engine::transport::dial_room(url, gawk_engine::defaults::origin(), true)
            .await
            .expect("room join dial");
        let mut msg = Vec::new();
        gawk_wire::append_room_hello(
            &mut msg,
            &gawk_wire::RoomHello {
                protocol: gawk_wire::ROOM_PROTOCOL_VERSION,
                client_kind: gawk_wire::ROOM_CLIENT_WEB_VIEWER,
                want_caps: caps,
                nickname,
            },
        )
        .unwrap();
        let mut rec = Vec::new();
        gawk_wire::append_room_record(&mut rec, &msg).unwrap();
        conn.write(&rec).await.unwrap();
        Participant { conn }
    }

    /// Writes one RoomCommand.
    async fn command(&self, c: &gawk_wire::RoomCommand<'_>) {
        let mut msg = Vec::new();
        gawk_wire::append_room_command(&mut msg, c).unwrap();
        let mut rec = Vec::new();
        gawk_wire::append_room_record(&mut rec, &msg).unwrap();
        self.conn.write(&rec).await.unwrap();
    }

    /// Skips records until a RoomState; returns (yourID, code, caps).
    async fn state(&self, what: &str) -> (u16, String, u8) {
        for _ in 0..40 {
            let rec = self.next(what).await;
            if let Ok(s) = gawk_wire::parse_room_state(&rec) {
                return (s.your_id, s.code.to_owned(), s.caps);
            }
        }
        panic!("no RoomState within 40 records ({what})");
    }

    /// Skips records until a RoomEvent `pick` maps to something.
    async fn pick<T>(
        &self,
        what: &str,
        pick: impl Fn(&gawk_wire::RoomEvent<'_>) -> Option<T>,
    ) -> T {
        for _ in 0..60 {
            let rec = self.next(what).await;
            if let Ok(ev) = gawk_wire::parse_room_event(&rec)
                && let Some(t) = pick(&ev)
            {
                return t;
            }
        }
        panic!("no room event matched within 60 records ({what})");
    }

    /// The next framed message (Version ‖ Type ‖ payload); `what` names
    /// the record the caller is waiting for, for the timeout message.
    async fn next(&self, what: &str) -> Vec<u8> {
        let read = async {
            let hdr = self.conn.read(gawk_wire::ROOM_RECORD_HEADER_SIZE).await?;
            let n = gawk_wire::parse_room_record_length(&hdr).map_err(|e| e.to_string())?;
            self.conn.read(n).await
        };
        tokio::time::timeout(Duration::from_secs(10), read)
            .await
            .unwrap_or_else(|_| panic!("timed out waiting for a room record ({what})"))
            .expect("room stream open")
    }

    /// Skips records until one RoomEvent satisfies `want`; returns its
    /// (kind, reason). Bounded: a relay that never sends it fails the test
    /// with `what`, not a hang.
    async fn wait_event(
        &self,
        what: &str,
        want: impl Fn(&gawk_wire::RoomEvent<'_>) -> bool,
    ) -> (u8, u8) {
        for _ in 0..40 {
            let rec = self.next(what).await;
            let Ok((_, t)) = gawk_wire::peek_type(&rec) else {
                continue;
            };
            if t != gawk_wire::TYPE_ROOM_EVENT {
                continue;
            }
            let Ok(ev) = gawk_wire::parse_room_event(&rec) else {
                continue;
            };
            if want(&ev) {
                return (ev.kind, ev.reason);
            }
        }
        panic!("no room event matched within 40 records ({what})");
    }
}

// RM6 (docs/44 §9): the native attach is visible to another participant.
// The engine mints a room from its live broadcast (attach implicit), a bare
// second participant joins by code and sees the attachment with the label
// in ITS RoomState; stopping the publisher turns the attachment "away"
// (AttachmentUpdated live=false) for that participant.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_native_attach_is_visible_to_a_second_room_participant() {
    let relay = Relay::start(&["-publish-secret", SECRET, "-rooms"]);
    let mut cfg = config(&relay, "", "");
    cfg.room_new = true;
    cfg.nickname = "Juho's PC".into();
    let (session, mut rx) = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _token) = collect_identity(&mut rx).await;

    // The mint lands once the identity is known: code + creator token, and
    // the first summary already lists this broadcast (attach is implicit).
    let mut code = None;
    let mut creator = String::new();
    let mut listed = false;
    while code.is_none() || !listed {
        match next_event(&mut rx, "room created/state", 10).await {
            EngineEvent::RoomCreated {
                code: c,
                creator_token_hex,
            } => {
                assert_eq!(creator_token_hex.len(), 32, "{creator_token_hex}");
                code = Some(c);
                creator = creator_token_hex;
            }
            EngineEvent::RoomState(s) => {
                assert!(s.creator && s.dynamic && s.attach_ok, "{s:?}");
                listed = s.has(&id);
            }
            EngineEvent::RoomEnded { reason } => panic!("room ended: {reason}"),
            EngineEvent::RoomRejected { reason, message } => panic!("{reason}: {message}"),
            _ => {}
        }
    }
    let code = code.unwrap();
    assert_eq!(code.len(), 6, "a dynamic code: {code}");

    // A second seat joins by code: the relay's own snapshot lists the
    // native attachment with its label, live.
    let second = Participant::join(&relay, &code).await;
    let snapshot = second.next("the second seat's RoomState").await;
    let state = gawk_wire::parse_room_state(&snapshot).expect("first record is RoomState");
    assert_eq!(state.code, code);
    assert_eq!(state.attachments.len(), 1, "{state:?}");
    assert_eq!(state.attachments[0].broadcast_id, id);
    assert_eq!(state.attachments[0].label, "Juho's PC");
    assert!(state.attachments[0].live);
    assert_eq!(state.participants.len(), 2, "{state:?}");
    // The native broadcaster is in the roster under its nickname and
    // flagged streaming. The relay's mint attaches without an owner
    // participant; the engine's ownership Attach after the mint claims it,
    // and may land before or after the second seat's snapshot — accept it
    // from either.
    let streaming = |p: &gawk_wire::RoomParticipant<'_>| {
        p.kind == gawk_wire::ROOM_CLIENT_NATIVE
            && p.nickname == "Juho's PC"
            && p.flags & gawk_wire::ROOM_PARTICIPANT_FLAG_STREAMING != 0
    };
    assert!(
        state
            .participants
            .iter()
            .any(|p| p.nickname == "Juho's PC" && p.kind == gawk_wire::ROOM_CLIENT_NATIVE),
        "the native broadcaster is a participant: {state:?}"
    );
    if !state.participants.iter().any(streaming) {
        second
            .wait_event("the native participant flagged streaming", |ev| {
                ev.kind == gawk_wire::ROOM_EVENT_PARTICIPANT_UPDATED && streaming(&ev.participant)
            })
            .await;
    }

    // The engine detaches: the attachment goes, reason publisher — possible
    // only because the ownership attach made this session the attacher (a
    // bare creator's detach would read as reason creator).
    session.room_detach();
    let (_, reason) = second
        .wait_event("AttachmentRemoved after the detach", |ev| {
            ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_REMOVED && ev.attachment.broadcast_id == id
        })
        .await;
    assert_eq!(
        reason,
        gawk_wire::ROOM_DETACH_REASON_PUBLISHER,
        "detach reason"
    );
    loop {
        match next_event(&mut rx, "RoomDetached", 10).await {
            EngineEvent::RoomDetached { .. } => break,
            EngineEvent::RoomState(_) => {}
            other => panic!("{other:?} instead of RoomDetached"),
        }
    }

    // …and joins again by code with the creator grant, through the live
    // API: attached anew, live.
    session.room_join(&code, "", &creator);
    second
        .wait_event("AttachmentAdded after the re-join", |ev| {
            ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_ADDED
                && ev.attachment.broadcast_id == id
                && ev.attachment.live
        })
        .await;
    loop {
        match next_event(&mut rx, "RoomAttached", 10).await {
            EngineEvent::RoomAttached => break,
            EngineEvent::RoomState(_) => {}
            other => panic!("{other:?} instead of RoomAttached"),
        }
    }

    // Stop the publisher: the attachment survives as "away" (docs/44 §4.4 —
    // it outlives the participant until the broadcast grace expires). The
    // second seat sees AttachmentUpdated live=false, never a removal.
    session.stop().await;
    let (kind, _) = second
        .wait_event("AttachmentUpdated live=false after the stop", |ev| {
            ev.attachment.broadcast_id == id
                && (ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_REMOVED
                    || (ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_UPDATED && !ev.attachment.live))
        })
        .await;
    assert_eq!(
        kind,
        gawk_wire::ROOM_EVENT_ATTACHMENT_UPDATED,
        "a stopped publisher is away, not detached (grace applies)"
    );
}

// Gate 2b + the relay invariant: a newer publisher with a verified token
// deposes the incumbent with 4004, and the deposed session must NOT
// auto-resume back (two auto-resuming engines would depose each other
// forever).
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_superseded_publisher_stays_down() {
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let (session_a, mut rx_a) =
        Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
            .await
            .unwrap();
    let (id, token) = collect_identity(&mut rx_a).await;

    // A newer session claims the same code with the verified token.
    let (session_b, rx_b) =
        Session::start(config(&relay, &id, &token), Arc::new(MonotonicClock::new()))
            .await
            .unwrap();

    // The incumbent is deposed with 4004 — terminal for resume, surfaced
    // with the curated sentence, and no Resuming/Resumed ever follows.
    loop {
        match next_event(&mut rx_a, "the 4004 ending", 15).await {
            EngineEvent::Ended { error } => {
                let msg = error.expect("superseded is an error ending");
                assert!(msg.contains("superseded"), "{msg}");
                break;
            }
            EngineEvent::Resumed => panic!("a deposed publisher must never resume back"),
            _ => continue,
        }
    }

    session_b.stop().await;
    let _ = rx_b;
    session_a.stop().await;
}

// R78 (docs/79 D1, D2, D9): End's 4014 reaches the real relay, which ends
// the broadcast and closes its viewer with 4014 — while a plain stop leaves
// the viewer waiting through the grace. Repeated, because the code rides a
// CLOSE_WEBTRANSPORT_SESSION capsule that a connection close sent too soon
// discards (GAWK-PATCH.md item 4): one lucky ordering proves nothing.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn end_closes_the_viewers_with_4014_and_stop_keeps_them() {
    use gawk_engine::relay::{RelaySession as _, SessionClose};
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let viewer = |id: String| {
        let url = format!("{}/subscribe/{id}", relay.url);
        async move {
            gawk_engine::transport::dial_subscribe(&url, gawk_engine::defaults::origin(), true)
                .await
                .unwrap()
        }
    };

    for round in 0..10 {
        let (session, mut rx) =
            Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
                .await
                .unwrap();
        let (id, _) = collect_identity(&mut rx).await;
        let sub = viewer(id).await;
        session.end().await;
        let close = tokio::time::timeout(Duration::from_secs(3), sub.closed())
            .await
            .unwrap_or_else(|_| panic!("round {round}: the viewer was never closed"));
        assert_eq!(
            close,
            SessionClose::Code(gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED),
            "round {round}"
        );
    }

    let (session, mut rx) = Session::start(config(&relay, "", ""), Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _) = collect_identity(&mut rx).await;
    let sub = viewer(id).await;
    session.stop().await;
    assert!(
        tokio::time::timeout(Duration::from_secs(2), sub.closed())
            .await
            .is_err(),
        "a plain stop keeps the broadcast through the grace"
    );
}

/// Waits for a RoomState that `ok` accepts; a room or session ending on the
/// way fails the test.
async fn room_until(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    what: &str,
    mut ok: impl FnMut(&gawk_engine::room::RoomSummary) -> bool,
) {
    loop {
        match next_event(rx, what, 15).await {
            EngineEvent::RoomState(s) if ok(&s) => return,
            EngineEvent::RoomEnded { reason } => panic!("room ended waiting for {what}: {reason}"),
            EngineEvent::Ended { error } => panic!("session ended waiting for {what}: {error:?}"),
            _ => {}
        }
    }
}

// R62 (docs/64 D8–D9) against the real relay: a pause closes only the
// publish leg — the room keeps listing the stream, away — and a republish
// reclaims the SAME code and re-attaches, without the room session ever
// ending. A republish while live is the quick restart: the same code again.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_pause_keeps_the_room_and_a_republish_resumes_the_same_code() {
    let relay = Relay::start(&["-publish-secret", SECRET, "-rooms"]);
    let mut cfg = config(&relay, "", "");
    cfg.room_new = true;
    cfg.nickname = "Tuhis".into();
    let (session, mut rx) = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _token) = collect_identity(&mut rx).await;
    let ours_live = |live: bool| {
        let id = id.clone();
        move |s: &gawk_engine::room::RoomSummary| {
            s.attachments
                .iter()
                .any(|a| a.broadcast_id == id && a.live == live)
        }
    };
    room_until(&mut rx, "the room listing us live", ours_live(true)).await;

    session.pause();
    room_until(&mut rx, "the room showing us away", ours_live(false)).await;

    session.republish();
    let mut resumed = false;
    loop {
        match next_event(&mut rx, "the republish", 15).await {
            EngineEvent::Resumed => resumed = true,
            EngineEvent::Announce { broadcast_id } => {
                assert_eq!(broadcast_id, id, "a republish keeps the code");
            }
            EngineEvent::RoomState(s) if resumed && ours_live(true)(&s) => break,
            EngineEvent::RoomEnded { reason } => panic!("the room must survive a pause: {reason}"),
            EngineEvent::Ended { error } => panic!("ended: {error:?}"),
            _ => {}
        }
    }
    assert_eq!(session.broadcast_id(), id);

    // The quick restart: a republish while live, no pause in between.
    session.republish();
    loop {
        match next_event(&mut rx, "the restart", 15).await {
            EngineEvent::Resumed => break,
            EngineEvent::Paused => panic!("a restart is not a pause"),
            EngineEvent::RoomEnded { reason } => {
                panic!("the room must survive a restart: {reason}")
            }
            EngineEvent::Ended { error } => panic!("ended: {error:?}"),
            _ => {}
        }
    }
    assert_eq!(session.broadcast_id(), id);
    session.stop().await;
}

// R62 (docs/64 D1): the header's status comes from a probe of the real
// relay's /echo route — echoed datagrams for the RTT, and the RelayIdentity
// it sends at session start for the name.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn the_probe_reaches_the_real_relay_and_reads_its_name() {
    use gawk_engine::probe::{ProbeResult, probe};
    let relay = Relay::start(&["-server-name", "Test relay"]);
    match probe(&relay.url, gawk_engine::defaults::origin(), true).await {
        ProbeResult::Ok { name, .. } => assert_eq!(name.as_deref(), Some("Test relay")),
        other => panic!("the probe should reach the relay: {other:?}"),
    }
    drop(relay);

    // Nothing listening: the one failed state, within the connect timeout.
    let nobody = format!("https://127.0.0.1:{}", free_udp_port());
    assert_eq!(
        probe(&nobody, gawk_engine::defaults::origin(), true).await,
        ProbeResult::Failed
    );
}

fn relay_addr(relay: &Relay) -> std::net::SocketAddr {
    relay.url.trim_start_matches("https://").parse().unwrap()
}

// R65 IO5's CI flake: on a freshly booted Simulator the dial's first
// packets can be lost. When it is the relay's answers that are lost, one
// QUIC connection never recovers — the relay stops retransmitting its
// handshake and forgets the connection, the client keeps probing it until
// its 30 s idle timeout, and the broadcaster sits in "connecting" for
// 40-60 s. A dial must give up on such an attempt and start over on a
// fresh endpoint (a new port and connection ID), which the relay answers
// at once.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_dial_whose_first_answers_are_lost_recovers_on_a_fresh_endpoint() {
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let gate = udp_gate::UdpGate::start(
        relay_addr(&relay),
        udp_gate::Lose::Down,
        Duration::from_secs(5),
    );
    let url = gawk_engine::relay::publish_url(&gate.url(), "", SECRET, "").unwrap();
    let started = std::time::Instant::now();
    let dialed = tokio::time::timeout(
        Duration::from_secs(15),
        gawk_engine::transport::dial(&url, gawk_engine::defaults::origin(), true),
    )
    .await;
    let took = started.elapsed();
    assert!(
        matches!(dialed, Ok(Ok(_))),
        "the dial should recover within 15 s: {:?} after {took:?}",
        dialed.map(|r| r.err())
    );
    assert!(gate.clients() >= 2, "it recovered on a fresh endpoint");
}

// The same when the relay never hears the first packets: a fresh attempt
// lands soon after the path opens instead of riding one connection's
// exponential Initial backoff (sends at 0, 1, 3, 7, 15 s) to its next
// retransmission.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_dial_whose_first_packets_are_lost_lands_soon_after_the_path_opens() {
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let gate = udp_gate::UdpGate::start(
        relay_addr(&relay),
        udp_gate::Lose::Up,
        Duration::from_secs(8),
    );
    let url = gawk_engine::relay::publish_url(&gate.url(), "", SECRET, "").unwrap();
    let started = std::time::Instant::now();
    gawk_engine::transport::dial(&url, gawk_engine::defaults::origin(), true)
        .await
        .unwrap();
    let took = started.elapsed();
    assert!(
        took < Duration::from_secs(12),
        "landed {took:?} in; one connection's backoff takes 15 s"
    );
}

// A refused CONNECT is an answer, not a lost dial: its status surfaces from
// the one attempt, never retried (a retry could only be refused again, and
// the StartError status is what the shells act on).
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_refused_connect_is_not_retried() {
    let relay = Relay::start(&["-publish-secret", SECRET]);
    let gate = udp_gate::UdpGate::start(relay_addr(&relay), udp_gate::Lose::Up, Duration::ZERO);
    let url = gawk_engine::relay::publish_url(&gate.url(), "", "wrong", "").unwrap();
    let err = gawk_engine::transport::dial(&url, gawk_engine::defaults::origin(), true)
        .await
        .err()
        .expect("a wrong secret is refused");
    assert_eq!((err.phase, err.status), (StartPhase::Connect, 401), "{err}");
    assert_eq!(gate.clients(), 1, "one attempt, one endpoint");
}

/// What one publish run delivered to a live-edge subscriber: the delta
/// frames it could decode (all data chunks, or enough parity to repair the
/// rest), out of those sent.
struct Delivered {
    decodable: usize,
    sent: usize,
    burst_dropped: u64,
    stats: gawk_engine::stats::Stats,
}

/// Publishes one GOP through a gate in front of the real relay — a
/// keyframe, then 30 deltas at 60 fps with every uplink packet of deltas
/// 10–15 dropped (~100 ms) — while a subscriber, straight to the relay,
/// counts the deltas that reach it.
async fn publish_through_a_burst(
    relay: &Relay,
    delivery: gawk_engine::carrier::Delivery,
) -> Delivered {
    use std::collections::HashMap;
    let gate = udp_gate::UdpGate::open(relay_addr(relay));
    let mut cfg = config(relay, "", "");
    cfg.relay_url = gate.url();
    cfg.uplink_delivery = delivery;
    let (session, mut rx) = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _) = collect_identity(&mut rx).await;
    // The capability rides its own stream (RU1: in no guaranteed order);
    // parity arrives in the same message, so its level says it landed.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while session.stats().parity_level == 0 {
        assert!(tokio::time::Instant::now() < deadline, "no capabilities");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let url = format!("{}/subscribe/{id}", relay.url);
    let sub = gawk_engine::transport::dial_subscribe(&url, gawk_engine::defaults::origin(), true)
        .await
        .unwrap();
    // frame → (data chunks seen, chunk count, parity symbols seen)
    let frames = Arc::new(std::sync::Mutex::new(
        HashMap::<u32, (Vec<bool>, u32)>::new(),
    ));
    let collector = {
        let frames = frames.clone();
        tokio::spawn(async move {
            use gawk_engine::relay::RelaySession as _;
            while let Ok(d) = sub.receive_datagram().await {
                let mut f = frames.lock().unwrap();
                if let Ok((h, _)) = gawk_wire::parse_video_chunk(&d) {
                    let e = f
                        .entry(h.frame_id)
                        .or_insert_with(|| (vec![false; h.chunk_count as usize], 0));
                    e.0[h.chunk_index as usize] = true;
                } else if let Ok((h, _)) = gawk_wire::parse_parity_chunk(&d) {
                    let e = f
                        .entry(h.frame_id)
                        .or_insert_with(|| (vec![false; h.chunk_count as usize], 0));
                    e.1 += 1;
                }
            }
        })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;

    let sender = session.sender();
    sender.set_codec("avc1.42E02A");
    sender.send_video(keyframe(20_000, 1_000)).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    const DELTAS: u32 = 30;
    for i in 1..=DELTAS {
        if i == 10 {
            gate.burst(true);
        }
        if i == 16 {
            gate.burst(false);
        }
        sender
            .send_video(delta(3_000, 1_000 + u64::from(i) * 16_667))
            .await;
        tokio::time::sleep(Duration::from_millis(16)).await;
    }
    gate.burst(false);
    // Time for QUIC to notice the burst and repair what it can.
    tokio::time::sleep(Duration::from_millis(1_500)).await;
    let stats = session.stats();
    session.stop().await;
    collector.abort();

    let f = frames.lock().unwrap();
    let decodable = (1..=DELTAS)
        .filter(|id| {
            f.get(id).is_some_and(|(data, parity)| {
                let missing = data.iter().filter(|seen| !**seen).count() as u32;
                missing <= *parity
            })
        })
        .count();
    Delivered {
        decodable,
        sent: DELTAS as usize,
        burst_dropped: gate.burst_dropped(),
        stats,
    }
}

// R73 RU3 (docs/75 D1–D3), against the real relay with RU1's carrier ingest:
// a ~100 ms loss burst on the uplink breaks the GOP when deltas travel as
// datagrams — every chunk of those frames is gone for every viewer — and
// loses no frame when they ride a carrier, which QUIC repairs.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_burst_that_breaks_a_gop_on_datagrams_loses_no_frame_on_the_carrier() {
    use gawk_engine::carrier::Delivery;
    let relay = Relay::start(&["-publish-secret", SECRET]);

    let datagrams = publish_through_a_burst(&relay, Delivery::LowestLatency).await;
    assert!(datagrams.burst_dropped > 0, "the burst dropped nothing");
    assert_eq!(datagrams.stats.uplink_mode, "datagram");
    assert!(
        datagrams.decodable < datagrams.sent,
        "the burst should break the GOP on datagrams: {}/{} decodable",
        datagrams.decodable,
        datagrams.sent
    );

    let carrier = publish_through_a_burst(&relay, Delivery::Reliable).await;
    eprintln!(
        "burst: datagrams {}/{} decodable ({} packets dropped), carrier {}/{} ({} dropped)",
        datagrams.decodable,
        datagrams.sent,
        datagrams.burst_dropped,
        carrier.decodable,
        carrier.sent,
        carrier.burst_dropped
    );
    assert!(carrier.burst_dropped > 0, "the burst dropped nothing");
    let st = &carrier.stats;
    assert_eq!(st.uplink_mode, "carrier", "{st:?}");
    assert_eq!(st.uplink_carriers_opened, 1, "{st:?}");
    assert_eq!((st.uplink_records_shed, st.uplink_carriers_expired), (0, 0));
    assert_eq!(
        carrier.decodable, carrier.sent,
        "the carrier loses no frame to the burst ({} dropped packets): {st:?}",
        carrier.burst_dropped
    );
}

/// The hash of the certificate the relay at `relay_url` serves, read off
/// an unverified dial — what `gawk-devcert` printed for it. Like the
/// engine's dial, an unanswered attempt starts over on a fresh endpoint:
/// one connection whose first answers were lost never recovers (R65 IO5),
/// and a single 15 s attempt failed this way on the macOS runner.
async fn served_hash(relay_url: &str) -> gawk_engine::transport::CertHash {
    use gawk_engine::transport::{DIAL_ATTEMPT_TIMEOUT, DIAL_TIMEOUT};
    let deadline = tokio::time::Instant::now() + DIAL_TIMEOUT;
    let conn = loop {
        let config = wtransport::ClientConfig::builder()
            .with_bind_default()
            .with_no_cert_validation()
            .build();
        let client = wtransport::Endpoint::client(config).expect("client endpoint");
        let options = wtransport::endpoint::ConnectOptions::builder(format!("{relay_url}/echo"))
            .add_header("origin", gawk_engine::defaults::origin())
            .build();
        if let Ok(done) = tokio::time::timeout(DIAL_ATTEMPT_TIMEOUT, client.connect(options)).await
        {
            // The endpoint drives the connection: keep it alive with it.
            break (client, done.expect("insecure dial"));
        }
        assert!(tokio::time::Instant::now() < deadline, "the dial answered");
    };
    let chain = conn.1.peer_identity().expect("the relay's certificate");
    *chain.as_slice()[0].hash().as_ref()
}

// R74 PP5 (docs/76 §6.1 item 5): the real relay with its dev certificate
// (ECDSA P-256, 13 days, SANs localhost and 127.0.0.1), with verification
// on: pinned to its hash, a
// session publishes and the probe reads the relay; a wrong pin is refused
// in the connect phase, where the shells offer what to do next.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_session_pinned_to_the_real_relays_certificate_publishes() {
    use gawk_engine::probe::{ProbeResult, probe_pinned};
    let other_hash = || [0x5a_u8; 32];

    let r = Relay::start(&["-publish-secret", SECRET]);
    let hash = served_hash(&r.url).await;
    let origin = gawk_engine::defaults::origin();

    let mut cfg = config(&r, "", "");
    cfg.insecure = false;
    cfg.cert_hashes = vec![other_hash(), hash];
    let (session, mut rx) = Session::start(cfg.clone(), Arc::new(MonotonicClock::new()))
        .await
        .expect("a pinned publish dial");
    loop {
        match next_event(&mut rx, "the announce", 10).await {
            EngineEvent::Announce { broadcast_id } => {
                assert_eq!(broadcast_id.len(), 6);
                break;
            }
            _ => continue,
        }
    }
    session.stop().await;

    let probed = probe_pinned(&r.url, origin, false, &[hash]).await;
    assert!(matches!(probed, ProbeResult::Ok { .. }), "{probed:?}");
    assert_eq!(
        probe_pinned(&r.url, origin, false, &[other_hash()]).await,
        ProbeResult::Failed
    );

    cfg.cert_hashes = vec![other_hash()];
    let refused = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .expect_err("a wrong pin is refused");
    assert_eq!(refused.phase, StartPhase::Connect);
    assert_eq!(refused.status, 0);
}

// R74 PP14 (docs/76 item 43.2): the switch's candidate probe against the
// real relay, pinned with verification on. A candidate that never answers
// does not hold up the one that does, and a candidate pinned to the wrong
// hash is not a switch.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_switch_probes_the_offers_candidates_pinned_against_the_real_relay() {
    use gawk_engine::localrelay::{Candidate, Offer, probe_candidates};

    let r = Relay::start(&["-publish-secret", SECRET]);
    let hash = served_hash(&r.url).await;
    let origin = gawk_engine::defaults::origin();
    let offer = |hashes: Vec<gawk_engine::transport::CertHash>| Offer {
        handle: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab".into(),
        name: "Assembly 2026".into(),
        validity: Duration::from_secs(3600),
        candidates: vec![
            // Nothing listens there: the probe's dial times out.
            Candidate {
                url: "https://127.0.0.1:9".into(),
                hashes: vec![[0x11; 32]],
            },
            Candidate {
                url: r.url.clone(),
                hashes,
            },
        ],
    };

    let started = std::time::Instant::now();
    let found = probe_candidates(&offer(vec![[0x5a; 32], hash]), origin)
        .await
        .expect("the pinned candidate answers");
    assert_eq!(found.url, r.url);
    assert_eq!(found.hashes, vec![[0x5a; 32], hash]);
    assert!(
        started.elapsed() < gawk_engine::probe::PROBE_CONNECT_TIMEOUT,
        "not serialised behind the dead candidate: {:?}",
        started.elapsed()
    );

    assert_eq!(
        probe_candidates(&offer(vec![[0x5a; 32]]), origin).await,
        None
    );
}

// --- R97 Ask to join (docs/100) ---------------------------------------------

/// The engine's next room-side event that `pick` accepts, skipping the rest;
/// a room or broadcast ending fails the test unless `pick` takes it.
async fn engine_until<T>(
    rx: &mut tokio::sync::mpsc::UnboundedReceiver<EngineEvent>,
    what: &str,
    mut pick: impl FnMut(&EngineEvent) -> Option<T>,
) -> T {
    for _ in 0..200 {
        let ev = next_event(rx, what, 30).await;
        if let Some(t) = pick(&ev) {
            return t;
        }
        match ev {
            EngineEvent::RoomEnded { reason } => panic!("room ended waiting for {what}: {reason}"),
            EngineEvent::Ended { error } => panic!("ended waiting for {what}: {error:?}"),
            _ => {}
        }
    }
    panic!("no engine event matched ({what})");
}

/// AJ12 (docs/100 D18–D23): "Share from the desktop app" against the real
/// relay. The browser (a bare seat with cameras) asks for a share ticket;
/// the engine joins on it as the browser's companion: its RoomState names
/// the owner, and the broadcast it attaches is the owner's, labelled with
/// the owner's name. A rolling restart (4002 to everyone) is survived on
/// the companion key: the owner rejoins and claims the share, and the
/// companion re-attaches. The owner's Stop sharing (a Detach of the
/// companion's broadcast) ends it: ShareEnded then 4022, the engine ends
/// the broadcast, and never redials.
#[cfg(unix)]
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_desktop_companion_shares_as_its_owner_survives_a_drain_and_ends_on_4022() {
    let code = "aj-share";
    let dir = std::env::temp_dir().join(format!("gawk-it-aj12-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let rooms = dir.join("rooms.json");
    std::fs::write(
        &rooms,
        format!(r#"[{{"code": "{code}", "displayName": "AJ12", "cameras": true}}]"#),
    )
    .unwrap();
    // An explicit -resume-token-key, as a fleet runs: the share and
    // companion keys derive from it, so the restarted relay verifies the
    // companion key the first one sent (without it they are random per
    // process).
    let key = "5a".repeat(32);
    let mut relay = Relay::start(&[
        "-publish-secret",
        SECRET,
        "-resume-token-key",
        &key,
        "-rooms",
        "-room-cameras",
        "-rooms-file",
        rooms.to_str().unwrap(),
    ]);
    let join = gawk_engine::room::room_url(&relay.url, code, "", "").unwrap();
    let owner = Participant::dial(&join, gawk_wire::ROOM_CAP_CAMERA, "Aino").await;
    let (owner_id, _, _) = owner.state("the owner's RoomState").await;
    owner
        .command(&gawk_wire::RoomCommand {
            kind: gawk_wire::ROOM_COMMAND_SHARE_HANDOFF,
            ..gawk_wire::RoomCommand::default()
        })
        .await;
    let (ticket, claim) = owner
        .pick("the share handoff", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_SHARE_HANDOFF)
                .then(|| (ev.share_ticket.to_vec(), ev.share_claim_key.to_vec()))
        })
        .await;

    // The link the browser would open, read the way the shell reads it.
    let link = gawk_engine::link::parse(&format!(
        "gawk://broadcast?room={code}&nick=Aino&share={}",
        gawk_engine::room::hex_encode(&ticket)
    ))
    .unwrap();
    let gawk_engine::link::Link::Broadcast { share, .. } = link.link else {
        panic!("a broadcast link");
    };
    let mut cfg = config(&relay, "", "");
    cfg.room_code = code.into();
    cfg.room_share_ticket = share;
    cfg.nickname = "Desktop".into();
    let (session, mut rx) = Session::start(cfg, Arc::new(MonotonicClock::new()))
        .await
        .unwrap();
    let (id, _) = collect_identity(&mut rx).await;
    let s = engine_until(&mut rx, "the companion's confirmed state", |ev| match ev {
        EngineEvent::RoomState(s) if s.companion => Some(s.clone()),
        _ => None,
    })
    .await;
    assert_eq!(s.your_id, owner_id, "a companion's yourID is its owner's");
    assert!(
        s.people.iter().all(|p| p.nickname != "Desktop"),
        "a companion is in no roster: {s:?}"
    );
    let label = owner
        .pick("the companion's attachment", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_ADDED && ev.attachment.broadcast_id == id)
                .then(|| ev.attachment.label.to_owned())
        })
        .await;
    assert_eq!(label, "Aino", "labelled with the owner's name");
    let owners = owner
        .pick("the stream owner", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_CAMERA_ROSTER_UPDATED
                && ev.stream_owners.iter().any(|o| o.broadcast_id == id))
            .then(|| ev.stream_owners.clone())
        })
        .await;
    assert!(
        owners
            .iter()
            .any(|o| o.broadcast_id == id && o.participant_id == owner_id),
        "the stream is the owner's: {owners:?}"
    );

    // A rolling restart: 4002 to every session. The owner's browser
    // rejoins and claims the share; the companion comes back on its key.
    relay.drain_and_stop();
    let relay = relay.restart();
    let owner = Participant::dial(&join, gawk_wire::ROOM_CAP_CAMERA, "Aino").await;
    let (owner_id, _, _) = owner.state("the owner's state after the restart").await;
    owner
        .command(&gawk_wire::RoomCommand {
            kind: gawk_wire::ROOM_COMMAND_CLAIM_SHARE,
            claim_key: &claim,
            ..gawk_wire::RoomCommand::default()
        })
        .await;
    let mut reconnected = false;
    engine_until(&mut rx, "the companion back as the owner", |ev| match ev {
        EngineEvent::RoomReconnecting { .. } => {
            reconnected = true;
            None
        }
        EngineEvent::RoomState(s) if reconnected && s.companion && s.your_id == owner_id => {
            Some(())
        }
        _ => None,
    })
    .await;
    owner
        .pick("the companion's attachment after the restart", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_ATTACHMENT_ADDED && ev.attachment.broadcast_id == id)
                .then_some(())
        })
        .await;

    // Stop sharing from the call: the owner detaches the companion's
    // broadcast (it is the owner's). The share ends, terminally.
    owner
        .command(&gawk_wire::RoomCommand {
            kind: gawk_wire::ROOM_COMMAND_DETACH,
            broadcast_id: id.clone(),
            ..gawk_wire::RoomCommand::default()
        })
        .await;
    let reason = gawk_engine::room::ShareEndReason::StoppedFromCall;
    let mut told = false;
    let error = engine_until(&mut rx, "the share ending the broadcast", |ev| match ev {
        EngineEvent::RoomShareEnded { reason: r } => {
            assert_eq!(*r, reason);
            told = true;
            None
        }
        EngineEvent::RoomReconnecting { .. } => panic!("a 4022 is never redialed"),
        EngineEvent::Ended { error } => Some(error.clone()),
        _ => None,
    })
    .await;
    assert!(told, "the shell hears why");
    assert_eq!(error.as_deref(), Some(reason.message()));
    session.stop().await;
    drop(relay);
}

/// AJ8 (docs/100 §5.2–§5.5) against the real relay: a call minted with
/// `ask=1` asks; a peek with `ask=1` says so and names no one; a join
/// without a pass is 403 before the upgrade; a knock waits, answerable,
/// until the creator lets it in; the admitted record's pass joins.
#[tokio::test]
#[ignore = "builds and runs the real gawk-server (cargo test -- --ignored)"]
async fn a_knock_is_let_in_and_joins_with_its_pass() {
    use gawk_engine::knock::{self, KnockOutcome, KnockState};
    let relay = Relay::start(&[
        "-publish-secret",
        SECRET,
        "-rooms",
        "-room-cameras",
        "-room-calls",
    ]);
    let ask = gawk_wire::ROOM_CAP_CAMERA | gawk_wire::ROOM_CAP_ASK;
    let mint = gawk_engine::room::room_new_call_url_with(&relay.url, "", SECRET, true).unwrap();
    let creator = Participant::dial(&mint, ask, "Kimmo").await;
    let (_, code, caps) = creator.state("the call's first state").await;
    assert_ne!(
        caps & gawk_wire::ROOM_CAP_ASK,
        0,
        "the relay knows Ask to join"
    );
    let flags = creator
        .pick("AskToJoin", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_ASK_TO_JOIN).then_some(ev.ask_flags)
        })
        .await;
    assert_eq!(
        flags,
        gawk_wire::ROOM_ASK_FLAG_ON | gawk_wire::ROOM_ASK_FLAG_KEEPER,
        "the call asks and its creator is a keeper"
    );

    // The lobby's peek.
    let peek_url = gawk_engine::peek::room_peek_url_with(&relay.url, &code, true).unwrap();
    let peek = gawk_engine::transport::dial_peek_pinned(
        &peek_url,
        gawk_engine::defaults::origin(),
        true,
        &[],
    )
    .await
    .expect("peek dial");
    let (ptx, mut prx) = tokio::sync::mpsc::unbounded_channel();
    let reading = tokio::spawn(async move {
        let out = gawk_engine::peek::read_peek(&peek, &ptx).await;
        drop(peek);
        out
    });
    let p = tokio::time::timeout(Duration::from_secs(10), prx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(p.asks && p.count == 1 && p.names.is_empty(), "{p:?}");
    reading.abort();

    // No pass, no way in.
    let join = gawk_engine::room::room_url(&relay.url, &code, "", "").unwrap();
    let refused =
        gawk_engine::transport::dial_room(&join, gawk_engine::defaults::origin(), true).await;
    assert_eq!(refused.err().map(|e| e.status), Some(403));

    // The knock.
    let dialer = gawk_engine::transport::WtKnockDialer {
        origin: gawk_engine::defaults::origin().into(),
        insecure: true,
        pins: Vec::new(),
    };
    let url = knock::room_knock_url(&relay.url, &code, "Mikko").unwrap();
    let (ktx, mut krx) = tokio::sync::mpsc::unbounded_channel();
    let knocking = tokio::spawn(async move { knock::run_knock(&dialer, &url, &ktx).await });
    let first = tokio::time::timeout(Duration::from_secs(10), krx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first.state, KnockState::Waiting);
    assert!(first.answerable, "the creator can answer");
    let knock_id = creator
        .pick("the waiting list", |ev| {
            (ev.kind == gawk_wire::ROOM_EVENT_KNOCK_QUEUE && !ev.knocks.is_empty()).then(|| {
                assert_eq!(ev.knocks[0].nickname, "Mikko");
                ev.knocks[0].knock_id
            })
        })
        .await;
    creator
        .command(&gawk_wire::RoomCommand {
            kind: gawk_wire::ROOM_COMMAND_ADMIT,
            knock_id,
            ..gawk_wire::RoomCommand::default()
        })
        .await;
    let outcome = tokio::time::timeout(Duration::from_secs(10), knocking)
        .await
        .unwrap()
        .unwrap()
        .expect("the knock dialed");
    assert_eq!(outcome, KnockOutcome::Answered(KnockState::Admitted));
    let mut pass = None;
    while let Ok(k) = krx.try_recv() {
        pass = k.pass.or(pass);
    }
    let pass = pass.expect("admitted carries the pass");
    assert_eq!(pass.len(), gawk_wire::ROOM_PASS_SIZE);

    // The engine joins on the pass, as the iOS room player does.
    let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
    let (stop, stop_rx) = tokio::sync::watch::channel(false);
    let cfg = gawk_engine::room::RoomConfig {
        relay_url: relay.url.clone(),
        origin: gawk_engine::defaults::origin().into(),
        insecure: true,
        code: code.clone(),
        nickname: "Mikko".into(),
        want_caps: ask,
        pass_hex: gawk_engine::room::hex_encode(&pass),
        ..gawk_engine::room::RoomConfig::default()
    };
    let dialer = Arc::new(gawk_engine::transport::WtRoomDialer {
        origin: cfg.origin.clone(),
        insecure: true,
        pins: Vec::new(),
    });
    let task = tokio::spawn(gawk_engine::room::watch_room(
        cfg, dialer, events_tx, stop_rx,
    ));
    let s = engine_until(
        &mut events,
        "the let-in participant's state",
        |ev| match ev {
            EngineEvent::RoomState(s) if s.ask_to_join => Some(s.clone()),
            _ => None,
        },
    )
    .await;
    assert!(!s.keeper, "a let-in guest is no keeper");
    assert_eq!(s.people.len(), 2, "{s:?}");
    stop.send(true).unwrap();
    let _ = task.await;
    drop(relay);
}
