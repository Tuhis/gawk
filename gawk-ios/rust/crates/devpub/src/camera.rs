//! `--camera` (R93, docs/97 D17): the fixture is a room CAMERA, not a
//! stream — what the iOS UI tests watch as a face. It joins `--room` asking
//! for the camera capability, asks for a ticket (CameraStart), publishes the
//! fixture on a camera session (`/publish?camera=…`), attaches it
//! (CameraAttach), and loops the fixture. A camera never reclaims, so a lost
//! session, or a refused or unanswered step, starts over with a new ticket.
//! Prints `GAWK_DEVPUB_CAMERA=<ID>` the first time the room lists it.

use gawk_engine::carrier::Delivery;
use gawk_engine::clock::{Clock, MonotonicClock};
use gawk_engine::media::AccessUnit;
use gawk_engine::room::{self, RoomCallEvent, RoomConfig, RoomRequest};
use gawk_engine::session::{EngineEvent, Session, SessionConfig};
use gawk_engine::transport::WtRoomDialer;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio::time::MissedTickBehavior;

const RETRY: Duration = Duration::from_secs(2);

pub struct Fixture {
    pub codec: String,
    pub units: Vec<Vec<u8>>,
    pub keyframes: Vec<bool>,
    pub fps: u64,
}

pub async fn run(url: String, insecure: bool, room_code: String, nick: String, f: Fixture) {
    let origin = gawk_engine::defaults::origin().to_owned();
    let (events_tx, mut events) = mpsc::unbounded_channel();
    let (_stop_tx, stop_rx) = watch::channel(false);
    let (requests, requests_rx) = mpsc::unbounded_channel();
    let cfg = RoomConfig {
        relay_url: url.clone(),
        origin: origin.clone(),
        insecure,
        code: room_code,
        nickname: nick,
        want_caps: gawk_wire::ROOM_CAP_CAMERA,
        ..RoomConfig::default()
    };
    let dialer = Arc::new(WtRoomDialer {
        origin: origin.clone(),
        insecure,
        pins: Vec::new(),
    });
    tokio::spawn(room::watch_room_with_requests(
        cfg,
        dialer,
        events_tx,
        stop_rx,
        requests_rx,
    ));

    let clock: Arc<dyn Clock> = Arc::new(MonotonicClock::new());
    let mut tick = tokio::time::interval(Duration::from_micros(1_000_000 / f.fps));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let start = tokio::time::Instant::now();
    let mut your_id: u16;
    let mut asked = false;
    let mut nonce: Vec<u8> = Vec::new();
    let mut session: Option<(Arc<Session>, mpsc::UnboundedReceiver<EngineEvent>)> = None;
    let (mut id, mut token): (Option<String>, Option<Vec<u8>>) = (None, None);
    let mut attached = String::new();
    let mut said = false;
    let mut retry_at: Option<tokio::time::Instant> = None;
    let mut i = 0usize;
    loop {
        tokio::select! {
            ev = events.recv() => {
                let Some(ev) = ev else { return };
                match ev {
                    EngineEvent::RoomState(s) => {
                        your_id = s.your_id;
                        if s.caps & gawk_wire::ROOM_CAP_CAMERA == 0 {
                            eprintln!("camera: the room has no cameras (is the relay run with -room-cameras?)");
                        } else if !asked {
                            asked = true;
                            let _ = requests.send(RoomRequest::CameraStart);
                        }
                        if !said && !attached.is_empty()
                            && s.cameras.iter().any(|c| c.participant_id == your_id && c.broadcast_id == attached)
                        {
                            said = true;
                            println!("GAWK_DEVPUB_CAMERA={attached}");
                        }
                    }
                    EngineEvent::RoomReconnecting { .. } => {
                        // A new participant after the reconnect: start over.
                        if let Some((s, _)) = session.take() { s.end().await; }
                        asked = false;
                        attached.clear();
                    }
                    EngineEvent::RoomCall(RoomCallEvent::CameraTicket { nonce: n, ticket }) => {
                        nonce = n;
                        let cfg = SessionConfig {
                            relay_url: url.clone(),
                            origin: origin.clone(),
                            insecure,
                            camera_ticket_hex: room::hex_encode(&ticket),
                            uplink_delivery: Delivery::LowestLatency,
                            ..SessionConfig::default()
                        };
                        match Session::start(cfg, clock.clone()).await {
                            Ok(started) => {
                                started.0.sender().set_codec(&f.codec);
                                session = Some(started);
                                (id, token) = (None, None);
                                i = 0;
                            }
                            Err(e) => {
                                eprintln!("camera: could not publish: {e}");
                                retry_at = Some(tokio::time::Instant::now() + RETRY);
                            }
                        }
                    }
                    EngineEvent::RoomCall(RoomCallEvent::Rejected { command, reason, .. }) => {
                        eprintln!("camera: the room refused command {command:#x} (reason {reason})");
                        if let Some((s, _)) = session.take() { s.end().await; }
                        retry_at = Some(tokio::time::Instant::now() + RETRY);
                    }
                    EngineEvent::RoomEnded { reason } => {
                        eprintln!("camera: the room ended: {reason}");
                        std::process::exit(1);
                    }
                    _ => {}
                }
            }
            ev = async {
                match session.as_mut() {
                    Some((_, rx)) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                match ev {
                    Some(EngineEvent::Announce { broadcast_id }) => id = Some(broadcast_id),
                    Some(EngineEvent::ResumeToken { token_hex }) => token = room::hex_decode(&token_hex),
                    ended @ (Some(EngineEvent::Ended { .. }) | None) => {
                        let error = match ended { Some(EngineEvent::Ended { error }) => error, _ => None };
                        eprintln!("camera: the session ended: {}", error.as_deref().unwrap_or("closed"));
                        session = None;
                        attached.clear();
                        retry_at = Some(tokio::time::Instant::now() + RETRY);
                        continue;
                    }
                    _ => {}
                }
                if attached.is_empty() && let (Some(i), Some(t)) = (&id, &token) {
                    attached = i.clone();
                    let _ = requests.send(RoomRequest::CameraAttach {
                        broadcast_id: i.clone(),
                        resume_token: t.clone(),
                        nonce: nonce.clone(),
                    });
                }
            }
            _ = tick.tick() => {
                if let Some((s, _)) = &session {
                    s.sender()
                        .send_video(AccessUnit {
                            data: f.units[i].clone(),
                            timestamp_us: start.elapsed().as_micros() as u64,
                            keyframe: f.keyframes[i],
                        })
                        .await;
                    i = (i + 1) % f.units.len();
                }
            }
            _ = tokio::time::sleep_until(retry_at.unwrap_or_else(tokio::time::Instant::now)), if retry_at.is_some() => {
                retry_at = None;
                eprintln!("camera: asking for a new ticket");
                let _ = requests.send(RoomRequest::CameraStart);
            }
        }
    }
}
