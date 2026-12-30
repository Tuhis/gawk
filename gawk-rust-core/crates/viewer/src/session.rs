//! A viewer's life across subscribe sessions (docs/67 D13): dial, feed the
//! [`Pipeline`], tick it, reconnect on the SPA's policy, and stop for good on
//! a viewer-terminal close.
//!
//! The transport is the engine's [`RelaySession`] seam, the same one the
//! broadcaster publishes through, so the iOS viewer dials with the desktop's
//! wtransport setup (Origin header, keepalive, the vendored patch that
//! surfaces refusal statuses) and its tests can run against a fake.

use crate::pipeline::{Pipeline, ViewerEvent};
use crate::playout::PlayoutPreset;
use crate::reconnect::{
    RECONNECT_MAX_ATTEMPTS, SHORT_SESSION_MS, broadcaster_stopped_delay_ms, reconnect_delay_ms,
    short_session_delay_ms,
};
use gawk_engine::relay::{BoxFuture, RelaySession, SessionClose, StartError};
use gawk_wire::MAX_KEYFRAME_BYTES;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// The SPA's `REORDER_TICK_MS`: about one frame at 60 fps.
pub const TICK_MS: u64 = 16;
/// The SPA's stats cadence.
pub const STATS_INTERVAL_MS: f64 = 500.0;

/// Builds the subscribe URL (`viewer.ts`): the per-attempt session-group
/// `owner` token, the R59 labels (docs/61 D1; `app` from the injected
/// distribution, docs/67 D5), and `rejoin=1` on every attempt after the
/// first. No `secret`: it is publish-only. No `delivery`, `buffer` or
/// `parity`: v1 takes the fleet defaults (D13).
pub fn subscribe_url(
    relay_url: &str,
    broadcast_id: &str,
    owner: &str,
    rejoin: bool,
) -> Result<String, String> {
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    url.set_path(&format!("/subscribe/{broadcast_id}"));
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("owner", owner);
        q.append_pair("app", gawk_engine::defaults::this().app);
        q.append_pair("os", gawk_engine::relay::CLIENT_OS);
        if rejoin {
            q.append_pair("rejoin", "1");
        }
    }
    Ok(url.into())
}

/// R94 (docs/98 D6, docs/93 D22): a room camera's subscribe URL. The
/// room's view ticket (lowercase hex) is the only credential and nothing
/// else of a stream's subscribe applies; the R59 labels ride as on every
/// dial.
pub fn camera_subscribe_url(
    relay_url: &str,
    broadcast_id: &str,
    ticket_hex: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(relay_url).map_err(|e| format!("bad relay URL: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("relay URL must be https, got {}", url.scheme()));
    }
    url.set_path(&format!("/subscribe/{broadcast_id}"));
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("camera", &ticket_hex.to_ascii_lowercase());
        q.append_pair("app", gawk_engine::defaults::this().app);
        q.append_pair("os", gawk_engine::relay::CLIENT_OS);
    }
    Ok(url.into())
}

/// The close codes that end a face for the app to decide (docs/93 §5.2):
/// the camera ended (4014), access revoked (4000), an operator kill (4006),
/// a full stream or relay (4018, 4019).
fn camera_terminal(code: u32) -> bool {
    matches!(
        code,
        gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED
            | gawk_wire::CLOSE_CODE_BROADCAST_ENDED
            | gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR
            | gawk_wire::CLOSE_CODE_BROADCAST_FULL
            | gawk_wire::CLOSE_CODE_RELAY_FULL
    )
}

/// 16 hex chars, fresh per attempt: the SPA's `mintStripeOwnerToken`.
fn mint_owner() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos()),
    );
    format!("{:016x}", h.finish())
}

/// Opens a subscribe session. Production is [`WtSubscribeDialer`].
pub trait SubscribeDialer: Send + Sync {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn RelaySession>, StartError>>;
}

/// The wtransport-backed dialer.
pub struct WtSubscribeDialer {
    pub origin: String,
    /// Skip certificate verification: dev certs only.
    pub insecure: bool,
    /// R74 (docs/76 §6.1 item 5): the server's pinned certificate hashes;
    /// empty trusts the system store.
    pub pins: Vec<gawk_engine::transport::CertHash>,
}

impl SubscribeDialer for WtSubscribeDialer {
    fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn RelaySession>, StartError>> {
        let url = url.to_owned();
        Box::pin(async move {
            let s = gawk_engine::transport::dial_subscribe_pinned(
                &url,
                &self.origin,
                self.insecure,
                &self.pins,
            )
            .await?;
            Ok(Arc::new(s) as Arc<dyn RelaySession>)
        })
    }
}

/// Where the viewer stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewerState {
    Connecting,
    Live,
    /// Waiting `delay_ms` before attempt `attempt`.
    Reconnecting {
        attempt: u32,
        delay_ms: u64,
        close_code: Option<u32>,
    },
    /// R78 (docs/79 D7): the broadcaster stopped (4014). Reported once; the
    /// viewer then waits on the code, dialling it on a fixed cadence outside
    /// the reconnect budget, and [`ViewerState::Live`] follows when a
    /// broadcast is back on it. Not an end: only the app's stop or a
    /// terminal close ends the wait.
    BroadcastStopped,
    Ended(EndReason),
}

/// Why a viewer stopped for good.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EndReason {
    /// A viewer-terminal close: 4000 (broadcast ended) or 4006 (operator
    /// kill).
    Closed(u32),
    /// The relay has no such broadcast (404 on the dial).
    NotFound,
    /// [`RECONNECT_MAX_ATTEMPTS`] attempts in a row failed.
    GaveUp,
    /// The app stopped it.
    Stopped,
}

/// Receives everything a viewer produces, on the viewer's task.
pub trait ViewerSink: Send + Sync {
    fn state(&self, state: ViewerState);
    fn event(&self, event: ViewerEvent);
}

/// What the app can tell a running viewer.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    /// The renderer put this frame on screen (D15's drop-to-live input).
    Presented {
        timestamp_us: u64,
    },
    /// The renderer's queue is too deep: resync at the next keyframe.
    Resync,
    /// How long the renderer holds a frame before showing it, measured
    /// (docs/99 D16); D15's drop to live allows for it.
    RendererHold {
        hold_ms: f64,
    },
    SetPreset(PlayoutPreset),
    /// R100 (docs/103 D4): report this session's broadcast to the server's
    /// operator. Sent on the session in hand; with none (between sessions)
    /// the reply is dropped, which the caller reads as not sent.
    Report(ReportRequest),
    Stop,
}

/// How long a report waits for the relay's ack (docs/103 §5.4).
pub const REPORT_ACK_TIMEOUT: Duration = Duration::from_secs(10);

/// Where a report's outcome goes, taken once.
type ReportReply = Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<Result<(), String>>>>>;

/// One standalone report and where its outcome goes: `Ok` once the
/// relay's ReportAck arrived, `Err` otherwise. Dropping it unanswered says
/// "not sent" too.
#[derive(Debug, Clone)]
pub struct ReportRequest {
    /// One of the wire's `REPORT_CATEGORY_*`.
    pub category: u8,
    pub note: String,
    reply: ReportReply,
}

impl ReportRequest {
    /// A request and the receiver its outcome arrives on.
    pub fn new(
        category: u8,
        note: String,
    ) -> (Self, tokio::sync::oneshot::Receiver<Result<(), String>>) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let req = ReportRequest {
            category,
            note,
            reply: Arc::new(std::sync::Mutex::new(Some(tx))),
        };
        (req, rx)
    }

    fn answer(&self, r: Result<(), String>) {
        if let Some(tx) = self.reply.lock().unwrap().take() {
            let _ = tx.send(r);
        }
    }
}

impl PartialEq for ReportRequest {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.reply, &other.reply)
    }
}

/// Sends one standalone report on `session` (docs/103 D4): a Report on a
/// fresh bidirectional stream, answered by a ReportAck on it, within
/// [`REPORT_ACK_TIMEOUT`].
pub async fn send_report(
    session: &dyn RelaySession,
    category: u8,
    note: &str,
) -> Result<(), String> {
    let mut msg = Vec::new();
    gawk_wire::append_report(&mut msg, &gawk_wire::Report { category, note })
        .map_err(|e| e.to_string())?;
    let answer = tokio::time::timeout(
        REPORT_ACK_TIMEOUT,
        session.request_bidi(msg, gawk_wire::REPORT_ACK_SIZE),
    )
    .await
    .map_err(|_| "no answer from the relay".to_owned())??;
    gawk_wire::parse_report_ack(&answer).map_err(|e| e.to_string())
}

/// What one viewer needs.
#[derive(Debug, Clone)]
pub struct ViewerConfig {
    pub relay_url: String,
    pub broadcast_id: String,
    pub preset: PlayoutPreset,
    /// R74 (docs/76 items 21, 43.7): this viewer follows a home relay's
    /// local-relay offer, so every subscribe carries `lr=1`. Cleared when
    /// it watches on the PoP it switched to.
    pub follow_offers: bool,
    /// R94 (docs/98 D6): subscribe to a room camera with this view ticket
    /// (hex) instead of a stream. Empty for a stream.
    pub camera_ticket: String,
}

/// Milliseconds on the viewer's monotonic clock, the one every
/// `present_at_ms` is on.
#[derive(Debug, Clone, Copy)]
pub struct ViewerClock {
    epoch: Instant,
}

impl ViewerClock {
    pub fn new() -> Self {
        Self {
            epoch: Instant::now(),
        }
    }

    pub fn now_ms(&self) -> f64 {
        self.epoch.elapsed().as_secs_f64() * 1000.0
    }
}

impl Default for ViewerClock {
    fn default() -> Self {
        Self::new()
    }
}

/// How one connected session ended.
enum SessionEnd {
    Closed(Option<u32>),
    Stall,
    Stopped,
}

/// Runs a viewer until it ends; reports through `sink`, takes `commands`.
pub async fn run(
    cfg: ViewerConfig,
    dialer: Arc<dyn SubscribeDialer>,
    sink: Arc<dyn ViewerSink>,
    clock: ViewerClock,
    mut commands: mpsc::UnboundedReceiver<Command>,
) -> EndReason {
    let mut preset = cfg.preset;
    // Failed attempts since the last session that connected.
    let mut attempt: u32 = 0;
    let mut close_code: Option<u32> = None;
    // Consecutive connected sessions that died young and abruptly
    // (SHORT_SESSION_MS); one that held, or any coded close, resets it.
    let mut young_deaths: u32 = 0;
    let mut rejoin = false;
    // A 404 means "no such broadcast" only before any session connected:
    // after a relay restart the broadcast is unknown until its publisher
    // reclaims it, and a reconnecting viewer must ride that out.
    let mut ever_connected = false;
    // R78 (docs/79 D7): waiting on a stopped broadcaster's code.
    let mut stopped = false;
    sink.state(ViewerState::Connecting);
    loop {
        if stopped {
            // Not narrated: the ended state stays on screen through the wait.
            let delay_ms = broadcaster_stopped_delay_ms();
            if !wait(delay_ms, &mut commands, &mut preset).await {
                return end(&*sink, EndReason::Stopped);
            }
        } else if attempt > 0 {
            if attempt > RECONNECT_MAX_ATTEMPTS {
                return end(&*sink, EndReason::GaveUp);
            }
            let delay_ms = if attempt == 1 && young_deaths > 0 {
                short_session_delay_ms(young_deaths)
            } else {
                reconnect_delay_ms(attempt, close_code)
            };
            sink.state(ViewerState::Reconnecting {
                attempt,
                delay_ms,
                close_code,
            });
            if !wait(delay_ms, &mut commands, &mut preset).await {
                return end(&*sink, EndReason::Stopped);
            }
        }
        let camera = !cfg.camera_ticket.is_empty();
        let url = if camera {
            camera_subscribe_url(&cfg.relay_url, &cfg.broadcast_id, &cfg.camera_ticket)
        } else {
            subscribe_url(&cfg.relay_url, &cfg.broadcast_id, &mint_owner(), rejoin)
        };
        let url = match url {
            Ok(u) if cfg.follow_offers && !camera => {
                gawk_engine::localrelay::with_follow_offers(&u)
            }
            Ok(u) => u,
            // A malformed relay URL never heals.
            Err(_) => return end(&*sink, EndReason::GaveUp),
        };
        rejoin = true;
        let session = match dialer.dial(&url).await {
            Ok(s) => s,
            // Waiting on a stopped broadcast: a 404 (no broadcast on the code
            // yet) or any other failure keeps waiting, budget untouched.
            Err(_) if stopped => continue,
            // A face's ticket refused (403) or its camera unknown (404):
            // the app asks for a fresh ticket, the viewer can't.
            Err(e) if camera && matches!(e.status, 403 | 404) => {
                return end(&*sink, EndReason::NotFound);
            }
            Err(e) if e.status == 404 && !ever_connected => {
                return end(&*sink, EndReason::NotFound);
            }
            Err(_) => {
                // Unlike the web, a native client can read a refusal's status;
                // a full fleet (429) or a network error is worth the ladder.
                attempt += 1;
                close_code = None;
                continue;
            }
        };
        ever_connected = true;
        stopped = false;
        sink.state(ViewerState::Live);
        let mut pipeline = Pipeline::new(preset);
        // tokio's clock, so a paused test runtime measures it too.
        let connected_at = tokio::time::Instant::now();
        let outcome = run_session(
            &session,
            &mut pipeline,
            &*sink,
            &clock,
            &mut commands,
            &mut preset,
        )
        .await;
        session.close();
        match outcome {
            SessionEnd::Stopped => return end(&*sink, EndReason::Stopped),
            // A watchdog ended it: an abrupt drop, as far as the ladder goes.
            SessionEnd::Stall => close_code = None,
            SessionEnd::Closed(code) => {
                // A close without a code may still have been announced in-band
                // (SessionClosing, 0x17; R57).
                let code = code.or(pipeline.session_closing());
                if camera && let Some(c) = code.filter(|&c| camera_terminal(c)) {
                    return end(&*sink, EndReason::Closed(c));
                }
                if let Some(c) = code.filter(|&c| gawk_wire::terminal_for_viewer(c)) {
                    return end(&*sink, EndReason::Closed(c));
                }
                if code == Some(gawk_wire::CLOSE_CODE_BROADCASTER_STOPPED) {
                    // The stopped stream's queued frames and audio go now.
                    sink.event(ViewerEvent::Flush);
                    sink.state(ViewerState::BroadcastStopped);
                    stopped = true;
                    young_deaths = 0;
                    continue;
                }
                close_code = code;
            }
        }
        // Only an abrupt death counts as young: a coded close is the relay's
        // own word (a drain, an eviction) and keeps its policy.
        let lived = connected_at.elapsed().as_millis() as u64;
        if close_code.is_none() && lived < SHORT_SESSION_MS {
            young_deaths += 1;
        } else {
            young_deaths = 0;
        }
        // The session connected, so the count restarts: this is attempt 1.
        attempt = 1;
    }
}

/// Sleeps `delay_ms`, taking preset changes meanwhile; false when the app
/// stopped the viewer.
async fn wait(
    delay_ms: u64,
    commands: &mut mpsc::UnboundedReceiver<Command>,
    preset: &mut PlayoutPreset,
) -> bool {
    let sleep = tokio::time::sleep(Duration::from_millis(delay_ms));
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            _ = &mut sleep => return true,
            cmd = commands.recv() => match cmd {
                None | Some(Command::Stop) => return false,
                Some(Command::SetPreset(p)) => *preset = p,
                Some(_) => {}
            },
        }
    }
}

fn end(sink: &dyn ViewerSink, reason: EndReason) -> EndReason {
    sink.state(ViewerState::Ended(reason.clone()));
    reason
}

async fn run_session(
    session: &Arc<dyn RelaySession>,
    pipeline: &mut Pipeline,
    sink: &dyn ViewerSink,
    clock: &ViewerClock,
    commands: &mut mpsc::UnboundedReceiver<Command>,
    preset: &mut PlayoutPreset,
) -> SessionEnd {
    // Receiving runs in pump tasks that hand whole messages back here, so the
    // pipeline has one owner and no receive future is ever dropped half-way:
    // `select!` drops the losing branches every round, and an `accept_uni`
    // dropped while it reads a stream's header would lose that stream.
    // Stream bodies are read on tasks of their own (a keyframe can be large).
    let (dgram_tx, mut dgram_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let (stream_tx, mut stream_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let mut readers = tokio::task::JoinSet::new();
    {
        let session = session.clone();
        readers.spawn(async move {
            while let Ok(d) = session.receive_datagram().await {
                if dgram_tx.send(d).is_err() {
                    break;
                }
            }
        });
    }
    {
        let session = session.clone();
        let mut bodies = tokio::task::JoinSet::new();
        readers.spawn(async move {
            while let Ok(mut s) = session.accept_uni().await {
                let tx = stream_tx.clone();
                bodies.spawn(async move {
                    if let Ok(msg) = s.read_to_end(MAX_KEYFRAME_BYTES).await {
                        let _ = tx.send(msg);
                    }
                });
                while bodies.try_join_next().is_some() {}
            }
        });
    }
    let mut tick = tokio::time::interval(Duration::from_millis(TICK_MS));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // R100: reports in flight; dropped with the session, which answers each
    // "not sent".
    let mut reports = tokio::task::JoinSet::new();
    let closed = session.closed();
    tokio::pin!(closed);
    let mut out = Vec::new();
    let mut last_stats_ms = f64::NEG_INFINITY;
    loop {
        tokio::select! {
            close = &mut closed => {
                readers.abort_all();
                return SessionEnd::Closed(match close {
                    SessionClose::Code(c) => Some(c),
                    SessionClose::Abrupt(_) => None,
                });
            }
            Some(d) = dgram_rx.recv() => {
                pipeline.on_datagram(&d, clock.now_ms(), &mut out);
            }
            Some(msg) = stream_rx.recv() => {
                pipeline.on_stream(&msg, clock.now_ms(), &mut out);
            }
            _ = tick.tick() => {
                let now = clock.now_ms();
                if pipeline.stall(now).is_some() {
                    readers.abort_all();
                    return SessionEnd::Stall;
                }
                if let Some(ping) = pipeline.time_sync_ping(now) {
                    let _ = session.send_datagram(&ping);
                }
                pipeline.tick(now, &mut out);
                if now - last_stats_ms >= STATS_INTERVAL_MS {
                    last_stats_ms = now;
                    out.push(ViewerEvent::Stats(pipeline.stats(now)));
                }
            }
            cmd = commands.recv() => match cmd {
                None | Some(Command::Stop) => {
                    readers.abort_all();
                    return SessionEnd::Stopped;
                }
                Some(Command::Presented { timestamp_us }) => pipeline.note_presented(timestamp_us),
                Some(Command::Resync) => pipeline.request_resync(clock.now_ms(), &mut out),
                Some(Command::RendererHold { hold_ms }) => pipeline.note_renderer_hold(hold_ms),
                Some(Command::SetPreset(p)) => {
                    *preset = p;
                    pipeline.set_preset(p);
                }
                Some(Command::Report(req)) => {
                    let session = session.clone();
                    reports.spawn(async move {
                        let r = send_report(session.as_ref(), req.category, &req.note).await;
                        req.answer(r);
                    });
                    while reports.try_join_next().is_some() {}
                }
            },
        }
        for e in out.drain(..) {
            sink.event(e);
        }
    }
}

#[cfg(test)]
mod tests;
