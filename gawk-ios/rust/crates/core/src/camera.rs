//! R94 (docs/98 D7, D8): this participant's room camera, published.
//!
//! docs/93 §5.3's flow, driven by the room watcher's loop: CameraStart
//! (the app opened the camera first: a permission prompt can outlast the
//! 30 s ticket) → CameraTicket → a second engine session dialed with the
//! ticket (`/publish?camera=…`, no secret, never reclaimed) → its
//! BroadcastAnnounce and ResumeToken → CameraAttach → "on" once the
//! roster names it. Frames go through the broadcaster's own encoder
//! pipeline at the Camera rung; there is no audio (voice carries it).
//!
//! The rules and timers are docs/93 §1.5's: a ticket unanswered for 10 s,
//! a mint for 15 s, and an attach the relay can't place yet retried every
//! 2 s until 30 s after the ticket are failed attempts; new tickets after
//! 0, 1 and 3 s, then the camera gives up (a camera up 10 s earns its
//! budget back); an operator kill (4006) is final for the room session; a
//! roster that stops naming the camera for 2 s restarts it.

use crate::call::{CameraPhase, CameraStatus, camera_copy as copy};
use crate::rooms::RoomWatcher;
use gawk_broadcast::pipeline::Pipeline;
use gawk_broadcast::rung::Quality as RungQuality;
use gawk_engine::carrier::Delivery;
use gawk_engine::clock::{Clock, MonotonicClock};
use gawk_engine::relay::{BoxFuture, StartError};
use gawk_engine::room::{RoomRequest, RoomSummary, hex_decode, hex_encode};
use gawk_engine::session::{EngineEvent, Session, SessionConfig};
use gawk_wire as wire;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const TICKET_TIMEOUT: Duration = Duration::from_secs(10);
const MINT_TIMEOUT: Duration = Duration::from_secs(15);
const ATTACH_RETRY: Duration = Duration::from_secs(2);
const ATTACH_WINDOW: Duration = Duration::from_secs(30);
const RETRY_DELAYS_MS: [u64; 3] = [0, 1_000, 3_000];
const STABLE: Duration = Duration::from_secs(10);
const MISSING_GRACE: Duration = Duration::from_secs(2);

/// Where Swift's frames go: the running camera's encoder pipeline.
pub(crate) type Slot = Arc<Mutex<Option<Arc<Pipeline>>>>;

type Started = Result<(Arc<Session>, mpsc::UnboundedReceiver<EngineEvent>), StartError>;
/// Dials a camera session; the tests script it.
pub(crate) type Connect =
    Arc<dyn Fn(SessionConfig, Arc<dyn Clock>) -> BoxFuture<'static, Started> + Send + Sync>;

pub(crate) fn real_connect() -> Connect {
    Arc::new(|cfg, clock| Box::pin(Session::start(cfg, clock)))
}

/// What the camera's own tasks tell the loop, tagged with the attempt.
pub(crate) enum CamMsg {
    Dialed(u64, Started),
    // Boxed: an EngineEvent is far larger than the other variant (R97's
    // room events grew it), and this rides a channel.
    Event(u64, Box<EngineEvent>),
}

/// What the loop must do for the camera.
#[derive(Debug)]
pub(crate) enum Act {
    Request(RoomRequest),
    Status(CameraStatus),
}

pub(crate) struct CameraCfg {
    pub relay_url: String,
    pub origin: String,
    pub insecure: bool,
    pub cert_hashes: Vec<gawk_engine::transport::CertHash>,
}

enum St {
    Off,
    /// Waiting out a retry delay before the next CameraStart.
    Waiting {
        until: Instant,
    },
    Ticketing {
        deadline: Instant,
    },
    Dialing {
        nonce: Vec<u8>,
        ticket_at: Instant,
    },
    Minting {
        nonce: Vec<u8>,
        ticket_at: Instant,
        deadline: Instant,
        id: Option<String>,
        token: Option<Vec<u8>>,
    },
    Attaching {
        nonce: Vec<u8>,
        ticket_at: Instant,
        id: String,
        token: Vec<u8>,
        retry_at: Option<Instant>,
    },
    On {
        id: String,
        since: Instant,
        missing_since: Option<Instant>,
    },
    Failed,
    Moderated,
}

pub(crate) struct CameraCtl {
    cfg: CameraCfg,
    connect: Connect,
    clock: Arc<dyn Clock>,
    tx: mpsc::UnboundedSender<CamMsg>,
    pub slot: Slot,
    st: St,
    wanted: bool,
    /// The last failure was the relay's 4000 (docs/93 §5.2): what a
    /// dropped room session does to its camera. A new session restarts it.
    relay_ended: bool,
    attempts: usize,
    /// The attempt the tasks' messages must carry to count.
    attempt_id: u64,
    session: Option<Arc<Session>>,
    status: CameraStatus,
}

impl CameraCtl {
    pub fn new(cfg: CameraCfg, connect: Connect, tx: mpsc::UnboundedSender<CamMsg>) -> Self {
        CameraCtl {
            cfg,
            connect,
            clock: Arc::new(MonotonicClock::new()),
            tx,
            slot: Arc::default(),
            st: St::Off,
            wanted: false,
            relay_ended: false,
            attempts: 0,
            attempt_id: 0,
            session: None,
            status: CameraStatus {
                phase: CameraPhase::Off,
                message: String::new(),
            },
        }
    }

    fn set(&mut self, phase: CameraPhase, message: &str, acts: &mut Vec<Act>) {
        let s = CameraStatus {
            phase,
            message: message.to_owned(),
        };
        if s != self.status {
            self.status = s.clone();
            acts.push(Act::Status(s));
        }
    }

    /// Ends the running publisher (4014, "camera off") and its pipeline.
    fn close_publisher(&mut self) {
        self.attempt_id += 1;
        if let Some(p) = self.slot.lock().unwrap().take() {
            p.close();
        }
        if let Some(s) = self.session.take() {
            tokio::spawn(async move { s.end().await });
        }
    }

    fn start_attempt(&mut self, now: Instant, acts: &mut Vec<Act>) {
        self.close_publisher();
        self.relay_ended = false;
        self.st = St::Ticketing {
            deadline: now + TICKET_TIMEOUT,
        };
        acts.push(Act::Request(RoomRequest::CameraStart));
        self.set(CameraPhase::Starting, "", acts);
    }

    /// A failed attempt: the next ticket after the budget's delay, or give
    /// up with `reason`.
    fn retry(&mut self, now: Instant, reason: &str, acts: &mut Vec<Act>) {
        self.close_publisher();
        if self.attempts >= RETRY_DELAYS_MS.len() {
            self.st = St::Failed;
            self.set(CameraPhase::Failed, reason, acts);
            return;
        }
        let delay = Duration::from_millis(RETRY_DELAYS_MS[self.attempts]);
        self.attempts += 1;
        self.st = St::Waiting { until: now + delay };
        if delay.is_zero() {
            self.start_attempt(now, acts);
        }
    }

    fn fail(&mut self, reason: &str, acts: &mut Vec<Act>) {
        self.close_publisher();
        // The caller sets it again when this failure is the relay's 4000.
        self.relay_ended = false;
        self.st = St::Failed;
        self.set(CameraPhase::Failed, reason, acts);
    }

    /// The camera button: on (also Try again after a failure) or off.
    pub fn want(&mut self, on: bool, room: Option<&RoomSummary>, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        if !on {
            let was = !matches!(self.st, St::Off | St::Failed | St::Moderated);
            self.wanted = false;
            self.close_publisher();
            self.st = St::Off;
            if was {
                acts.push(Act::Request(RoomRequest::CameraStop));
            }
            self.set(CameraPhase::Off, "", &mut acts);
            return acts;
        }
        if matches!(self.st, St::Moderated) {
            // docs/93: pressing it after a moderation only dismisses.
            self.st = St::Off;
            self.set(CameraPhase::Off, "", &mut acts);
            return acts;
        }
        self.wanted = true;
        match room {
            Some(r) if r.caps & wire::ROOM_CAP_CAMERA == 0 => {
                self.fail(copy::UNSUPPORTED, &mut acts);
            }
            Some(r) if !r.attach_ok => self.fail(copy::FORBIDDEN, &mut acts),
            _ => {
                if matches!(self.st, St::Off | St::Failed) {
                    self.attempts = 0;
                    self.start_attempt(now, &mut acts);
                }
            }
        }
        acts
    }

    pub fn on_ticket(&mut self, nonce: Vec<u8>, ticket: Vec<u8>, now: Instant) -> Vec<Act> {
        let acts = Vec::new();
        if !matches!(self.st, St::Ticketing { .. }) {
            return acts;
        }
        self.attempt_id += 1;
        let attempt_id = self.attempt_id;
        self.st = St::Dialing {
            nonce,
            ticket_at: now,
        };
        let cfg = SessionConfig {
            relay_url: self.cfg.relay_url.clone(),
            origin: self.cfg.origin.clone(),
            insecure: self.cfg.insecure,
            cert_hashes: self.cfg.cert_hashes.clone(),
            camera_ticket_hex: hex_encode(&ticket),
            // Lowest latency only (docs/93 §5.3): no carriers for a face.
            uplink_delivery: Delivery::LowestLatency,
            ..SessionConfig::default()
        };
        let (connect, clock, tx) = (self.connect.clone(), self.clock.clone(), self.tx.clone());
        tokio::spawn(async move {
            let started = connect(cfg, clock).await;
            let _ = tx.send(CamMsg::Dialed(attempt_id, started));
        });
        acts
    }

    pub fn on_rejected(&mut self, command: u8, reason: u8, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match command {
            wire::ROOM_COMMAND_CAMERA_START if matches!(self.st, St::Ticketing { .. }) => {
                let line = match reason {
                    wire::ROOM_REJECT_UNSUPPORTED => copy::UNSUPPORTED,
                    wire::ROOM_REJECT_FORBIDDEN => copy::FORBIDDEN,
                    wire::ROOM_REJECT_LIMIT => copy::LIMIT,
                    _ => copy::UNAVAILABLE,
                };
                self.fail(line, &mut acts);
            }
            wire::ROOM_COMMAND_CAMERA_ATTACH => {
                if let St::Attaching {
                    ticket_at,
                    retry_at,
                    ..
                } = &mut self.st
                {
                    if reason == wire::ROOM_REJECT_UNAVAILABLE {
                        if now + ATTACH_RETRY < *ticket_at + ATTACH_WINDOW {
                            *retry_at = Some(now + ATTACH_RETRY);
                        } else {
                            self.fail(copy::ATTACH_UNAVAILABLE, &mut acts);
                        }
                    } else {
                        self.retry(now, copy::ATTACH_FORBIDDEN, &mut acts);
                    }
                }
            }
            _ => {}
        }
        acts
    }

    /// Every room picture. `new_session`: a reconnect made this participant
    /// someone new, so the camera starts over (docs/93 D6).
    pub fn on_room(&mut self, s: &RoomSummary, new_session: bool, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        if matches!(self.st, St::Off) {
            return acts;
        }
        if s.caps & wire::ROOM_CAP_CAMERA == 0 {
            // The room's cameras were switched off: nothing to ask for.
            self.wanted = false;
            self.close_publisher();
            self.st = St::Off;
            self.set(CameraPhase::Off, "", &mut acts);
            return acts;
        }
        if new_session {
            if matches!(self.st, St::Moderated) {
                self.st = St::Off;
                self.set(CameraPhase::Off, "", &mut acts);
            }
            // docs/98 D8, "4000 restart-if-new": a camera the relay ended
            // with the old session starts again with the new one.
            let restart = match self.st {
                St::Off => false,
                St::Failed => self.relay_ended,
                _ => true,
            };
            if self.wanted && restart {
                self.attempts = 0;
                self.start_attempt(now, &mut acts);
            }
            return acts;
        }
        let listed = |id: &str| {
            s.cameras
                .iter()
                .any(|c| c.participant_id == s.your_id && c.broadcast_id == id)
        };
        match &mut self.st {
            St::Attaching { id, .. } if listed(id) => {
                let id = id.clone();
                self.st = St::On {
                    id,
                    since: now,
                    missing_since: None,
                };
                self.set(CameraPhase::On, "", &mut acts);
            }
            St::On {
                id, missing_since, ..
            } => {
                if listed(id) {
                    *missing_since = None;
                } else if missing_since.is_none() {
                    *missing_since = Some(now);
                }
            }
            _ => {}
        }
        acts
    }

    pub fn on_msg(&mut self, msg: CamMsg, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match msg {
            CamMsg::Dialed(attempt_id, started) if attempt_id == self.attempt_id => {
                let St::Dialing { nonce, ticket_at } = &self.st else {
                    return acts;
                };
                let (nonce, ticket_at) = (nonce.clone(), *ticket_at);
                match started {
                    Ok((session, mut events)) => {
                        let pipeline = Arc::new(Pipeline::new(
                            session.sender(),
                            tokio::runtime::Handle::current(),
                            self.clock.clone(),
                            RungQuality::Camera,
                        ));
                        *self.slot.lock().unwrap() = Some(pipeline);
                        self.session = Some(session);
                        let tx = self.tx.clone();
                        tokio::spawn(async move {
                            while let Some(e) = events.recv().await {
                                if tx.send(CamMsg::Event(attempt_id, Box::new(e))).is_err() {
                                    return;
                                }
                            }
                        });
                        self.st = St::Minting {
                            nonce,
                            ticket_at,
                            deadline: now + MINT_TIMEOUT,
                            id: None,
                            token: None,
                        };
                    }
                    // The ticket is single-use: a failed dial is a new
                    // CameraStart, never a redial (docs/93 D7).
                    Err(_) => self.retry(now, copy::NO_PUBLISH, &mut acts),
                }
            }
            // A session that came up for an attempt since abandoned (the
            // camera was turned off while it dialed): end it.
            CamMsg::Dialed(_, Ok((session, _))) => {
                tokio::spawn(async move { session.end().await });
            }
            CamMsg::Event(attempt_id, e) if attempt_id == self.attempt_id => match *e {
                EngineEvent::Announce { broadcast_id } => {
                    if let St::Minting { id, .. } = &mut self.st {
                        *id = Some(broadcast_id);
                    }
                    self.maybe_attach(&mut acts);
                }
                EngineEvent::ResumeToken { token_hex } => {
                    if let St::Minting { token, .. } = &mut self.st {
                        *token = hex_decode(&token_hex);
                    }
                    self.maybe_attach(&mut acts);
                }
                EngineEvent::Ended { error } => {
                    let operator = gawk_engine::resume::close_code_message(
                        wire::CLOSE_CODE_TERMINATED_BY_OPERATOR,
                    );
                    let relay =
                        gawk_engine::resume::close_code_message(wire::CLOSE_CODE_BROADCAST_ENDED);
                    match error.as_deref() {
                        Some(m) if m == operator => {
                            self.close_publisher();
                            self.st = St::Moderated;
                            self.set(CameraPhase::Moderated, copy::MODERATED, &mut acts);
                        }
                        Some(m) if m == relay => {
                            self.fail(copy::RELAY_ENDED, &mut acts);
                            self.relay_ended = true;
                        }
                        _ if self.wanted => self.retry(now, copy::LOST, &mut acts),
                        _ => {}
                    }
                }
                _ => {}
            },
            _ => {}
        }
        acts
    }

    fn maybe_attach(&mut self, acts: &mut Vec<Act>) {
        if let St::Minting {
            nonce,
            ticket_at,
            id: Some(id),
            token: Some(token),
            ..
        } = &self.st
        {
            let (nonce, ticket_at, id, token) =
                (nonce.clone(), *ticket_at, id.clone(), token.clone());
            acts.push(Act::Request(RoomRequest::CameraAttach {
                broadcast_id: id.clone(),
                resume_token: token.clone(),
                nonce: nonce.clone(),
            }));
            self.st = St::Attaching {
                nonce,
                ticket_at,
                id,
                token,
                retry_at: None,
            };
        }
    }

    pub fn on_timer(&mut self, now: Instant) -> Vec<Act> {
        let mut acts = Vec::new();
        match &mut self.st {
            St::Waiting { until } if now >= *until => self.start_attempt(now, &mut acts),
            St::Ticketing { deadline } if now >= *deadline => {
                self.retry(now, copy::UNAVAILABLE, &mut acts)
            }
            St::Minting { deadline, .. } if now >= *deadline => {
                self.retry(now, copy::NO_PUBLISH, &mut acts)
            }
            St::Attaching {
                nonce,
                ticket_at,
                id,
                token,
                retry_at,
            } => {
                if now >= *ticket_at + ATTACH_WINDOW {
                    self.fail(copy::ATTACH_UNAVAILABLE, &mut acts);
                } else if retry_at.is_some_and(|t| now >= t) {
                    *retry_at = None;
                    acts.push(Act::Request(RoomRequest::CameraAttach {
                        broadcast_id: id.clone(),
                        resume_token: token.clone(),
                        nonce: nonce.clone(),
                    }));
                }
            }
            St::On {
                since,
                missing_since,
                ..
            } => {
                if now.duration_since(*since) >= STABLE {
                    self.attempts = 0;
                }
                if missing_since.is_some_and(|t| now.duration_since(t) >= MISSING_GRACE) {
                    self.attempts = 0;
                    self.start_attempt(now, &mut acts);
                }
            }
            _ => {}
        }
        acts
    }

    /// When [`Self::on_timer`] next has something to do.
    pub fn next_deadline(&self) -> Option<Instant> {
        match &self.st {
            St::Waiting { until } => Some(*until),
            St::Ticketing { deadline } | St::Minting { deadline, .. } => Some(*deadline),
            St::Attaching {
                ticket_at,
                retry_at,
                ..
            } => Some(
                retry_at
                    .unwrap_or(*ticket_at + ATTACH_WINDOW)
                    .min(*ticket_at + ATTACH_WINDOW),
            ),
            St::On {
                since,
                missing_since,
                ..
            } => Some(match missing_since {
                Some(t) => *t + MISSING_GRACE,
                None => (*since + STABLE).max(Instant::now() + Duration::from_secs(1)),
            }),
            St::Dialing { .. } | St::Off | St::Failed | St::Moderated => None,
        }
    }
}

/// Swift's camera frames (docs/98 D7): planned and pushed as the
/// broadcaster's are, into the running camera's pipeline. Dropped while
/// no camera session is up.
#[uniffi::export]
impl RoomWatcher {
    /// What to make of a `width` × `height` camera frame wanting
    /// `rotation` (`None`: unknown) — the upright size to convert it to.
    pub fn camera_plan(
        &self,
        width: u32,
        height: u32,
        rotation: Option<crate::broadcast::FrameRotation>,
        pts_100ns: i64,
    ) -> crate::broadcast::FramePlan {
        let pipeline = self.camera_slot.lock().unwrap().clone();
        let Some(p) = pipeline else {
            let rung = RungQuality::Camera.rung(width, height);
            return crate::broadcast::FramePlan {
                rotation: crate::broadcast::FrameRotation::R0,
                width: rung.width,
                height: rung.height,
            };
        };
        let plan = p.plan(width, height, rotation.map(Into::into), pts_100ns);
        crate::broadcast::FramePlan {
            rotation: plan.rotation.into(),
            width: plan.width,
            height: plan.height,
        }
    }

    /// One upright `420v` camera frame (`pixel_buffer`: a `CVPixelBuffer`'s
    /// address, valid for the call) and its host PTS in 100 ns.
    pub fn camera_push_video(&self, pixel_buffer: u64, pts_100ns: i64) {
        let pipeline = self.camera_slot.lock().unwrap().clone();
        let Some(p) = pipeline else { return };
        if pixel_buffer == 0 {
            return;
        }
        // SAFETY: as `Broadcaster::push_video`: Swift keeps the buffer alive
        // for the call; it is only borrowed, and VideoToolbox retains it.
        let pixels = unsafe { &*(pixel_buffer as *const objc2_core_video::CVPixelBuffer) };
        p.push_video(pixels, Some(pts_100ns), 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctl() -> CameraCtl {
        let (tx, _rx) = mpsc::unbounded_channel();
        let connect: Connect = Arc::new(
            |_: SessionConfig, _: Arc<dyn Clock>| -> BoxFuture<'static, Started> {
                Box::pin(std::future::pending::<Started>())
            },
        );
        CameraCtl::new(
            CameraCfg {
                relay_url: "https://relay.example:4433".into(),
                origin: "gawk://ios".into(),
                insecure: false,
                cert_hashes: Vec::new(),
            },
            connect,
            tx,
        )
    }

    fn room() -> RoomSummary {
        RoomSummary {
            code: "QX7P2K".into(),
            your_id: 7,
            attach_ok: true,
            caps: wire::ROOM_CAP_VOICE | wire::ROOM_CAP_CAMERA,
            ..Default::default()
        }
    }

    fn asks_for_a_ticket(acts: &[Act]) -> bool {
        acts.iter()
            .any(|a| matches!(a, Act::Request(RoomRequest::CameraStart)))
    }

    /// PR #947 round 2 (docs/93 §5.2, docs/98 D8): a room session that drops
    /// makes the participant someone new, and the relay closes its camera
    /// with 4000 at once, usually before the new session's snapshot. The
    /// camera the person still wants starts again on that snapshot instead
    /// of staying "turned off by the server".
    #[test]
    fn a_4000_before_a_new_room_session_starts_the_camera_again() {
        let now = Instant::now();
        let mut c = ctl();
        assert!(asks_for_a_ticket(&c.want(true, Some(&room()), now)));
        let ended = gawk_engine::resume::close_code_message(wire::CLOSE_CODE_BROADCAST_ENDED);
        let attempt = c.attempt_id;
        c.on_msg(
            CamMsg::Event(
                attempt,
                Box::new(EngineEvent::Ended {
                    error: Some(ended.to_owned()),
                }),
            ),
            now,
        );
        assert!(matches!(c.status.phase, CameraPhase::Failed));
        let acts = c.on_room(&room(), true, now);
        assert!(asks_for_a_ticket(&acts), "started again: {acts:?}");
        assert!(matches!(c.status.phase, CameraPhase::Starting));
    }

    /// PR #947 round 3: the flag means "the last failure was the relay's
    /// 4000". A later refusal of another kind (the room no longer lets you
    /// attach) clears it, so a new session doesn't retry a forbidden camera.
    #[test]
    fn a_later_refusal_clears_the_4000_restart() {
        let now = Instant::now();
        let mut c = ctl();
        c.want(true, Some(&room()), now);
        let ended = gawk_engine::resume::close_code_message(wire::CLOSE_CODE_BROADCAST_ENDED);
        let attempt = c.attempt_id;
        c.on_msg(
            CamMsg::Event(
                attempt,
                Box::new(EngineEvent::Ended {
                    error: Some(ended.to_owned()),
                }),
            ),
            now,
        );
        let forbidden = RoomSummary {
            attach_ok: false,
            ..room()
        };
        c.want(true, Some(&forbidden), now);
        assert!(matches!(c.status.phase, CameraPhase::Failed));
        assert!(!asks_for_a_ticket(&c.on_room(&room(), true, now)));
    }

    /// The same 4000 with no new session after it (the relay ended the
    /// camera on its own) stays failed until the person presses the button.
    #[test]
    fn a_4000_in_the_same_room_session_stays_failed() {
        let now = Instant::now();
        let mut c = ctl();
        c.want(true, Some(&room()), now);
        let ended = gawk_engine::resume::close_code_message(wire::CLOSE_CODE_BROADCAST_ENDED);
        let attempt = c.attempt_id;
        c.on_msg(
            CamMsg::Event(
                attempt,
                Box::new(EngineEvent::Ended {
                    error: Some(ended.to_owned()),
                }),
            ),
            now,
        );
        assert!(!asks_for_a_ticket(&c.on_room(&room(), false, now)));
        assert!(matches!(c.status.phase, CameraPhase::Failed));
    }
}
