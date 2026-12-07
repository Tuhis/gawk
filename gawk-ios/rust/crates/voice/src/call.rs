//! The voice controller (docs/98 D5): what the web's `voiceController.ts`
//! does, for the app.
//!
//! The room session lives elsewhere (the core's room watcher); the
//! controller asks its [`CallHost`] for tickets and is told what came back.
//! It owns the bridge session, the talk gate, the sender and the playout.
//!
//! **Joining**: ask for a ticket (VoiceJoin) — the app has opened the
//! microphone first, because a permission prompt can outlast the ticket's
//! 30 s — dial the bridge, send the VoiceHello, and at once a VoiceControl
//! with the current flags (a click made while the hello was in flight has
//! nothing else to carry it).
//!
//! **Staying in voice** (docs/80's close codes): 4015 is terminal ("You
//! were removed from voice."), 4016 offers Try again, 4002 rejoins with a
//! fresh ticket at once, anything else walks the ladder (500 ms, 1, 2, 4,
//! 8 s, eight attempts). A rejoin's VoiceJoin answered Unavailable is one
//! more step (the observer moves with a drain, docs/gotchas.md). The budget
//! resets when the bridge says Connected. A new room session is a new
//! participant: the old session is closed and a fresh ticket asked for.
//!
//! **Sending** happens only when connected to Mumble and not muted,
//! deafened, listen-only, server-muted, server-deafened or suppressed.

use crate::BLOCK;
use crate::gate::{TalkGate, TalkMode, level_db};
use crate::playout::Playout;
use crate::sender::SpurtSender;
use crate::session::{self, BridgeState, SessionSink, VoiceConn, VoiceDialer};
use gawk_wire as wire;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

/// How long a ticket request may go unanswered (the web's 10 s).
pub const TICKET_TIMEOUT: Duration = Duration::from_secs(10);
/// The rejoin ladder (docs/80): the delays, and the attempts before giving up.
pub const REJOIN_DELAYS_MS: [u64; 5] = [500, 1_000, 2_000, 4_000, 8_000];
pub const MAX_REJOINS: u32 = 8;

/// The web's copy (`voiceCopy.ts`, `voiceController.ts`).
pub mod copy {
    pub const REMOVED: &str = "You were removed from voice.";
    pub const UNAVAILABLE: &str = "Voice is unavailable right now.";
    pub const LOST: &str = "Lost the voice connection.";
    pub const NO_VOICE: &str = "This room has no voice.";
    pub const FULL: &str = "Voice is full in this room.";
    pub const NO_ANSWER: &str = "The server didn’t answer the voice request.";
    pub const REACH: &str = "Couldn’t reach the voice server.";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Phase {
    /// Not in voice.
    #[default]
    Idle,
    /// Asking for a ticket and dialing ("Joining voice…").
    Joining,
    /// The bridge session is up; Mumble not yet ("Connecting to Mumble…").
    Connecting,
    /// In the channel.
    Connected,
    /// Lost, rejoining ("Reconnecting voice…").
    Reconnecting,
    /// Gave up; `message` says why, and Try again joins afresh.
    Failed,
    /// 4015: removed, terminal for this visit.
    Removed,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CallStatus {
    pub phase: Phase,
    pub message: String,
    pub listen_only: bool,
    pub muted: bool,
    pub deafened: bool,
    /// The bridge's VoiceState flags (server mute, deaf, suppressed).
    pub server_mute: bool,
    pub server_deaf: bool,
    pub suppressed: bool,
    /// This participant's Mumble session (0 until connected): the roster
    /// entry that is "you".
    pub session: u32,
}

/// The controller's view of the room: it asks for tickets, and hears
/// status changes.
pub trait CallHost: Send + Sync + 'static {
    fn request_ticket(&self);
    fn status(&self, status: CallStatus);
}

enum Cmd {
    Join { listen_only: bool },
    Leave,
    Ticket { url: String, ticket: Vec<u8> },
    Rejected { reason: u8 },
    RoomReset,
    Control,
}

/// The sending side: the mic thread encodes and sends under this lock.
struct Audio {
    sender: SpurtSender,
    gate: TalkGate,
    pending: Vec<f32>,
    conn: Option<Arc<dyn VoiceConn>>,
    can_send: bool,
}

struct Inner {
    host: Arc<dyn CallHost>,
    audio: Mutex<Audio>,
    /// The receiving side, apart from `audio` so the real-time render
    /// thread never waits for an Opus encode or a datagram send; it only
    /// contends with a packet's push.
    playout: Mutex<Playout>,
    status: Mutex<CallStatus>,
    epoch: Instant,
}

impl Inner {
    fn now_ms(&self) -> u64 {
        self.epoch.elapsed().as_millis() as u64
    }

    fn update(&self, f: impl FnOnce(&mut CallStatus)) {
        let s = {
            let mut st = self.status.lock().unwrap();
            let before = st.clone();
            f(&mut st);
            if *st == before {
                return;
            }
            st.clone()
        };
        self.playout.lock().unwrap().deafened = s.deafened;
        let mut a = self.audio.lock().unwrap();
        a.can_send = s.phase == Phase::Connected
            && !s.muted
            && !s.deafened
            && !s.listen_only
            && !s.server_mute
            && !s.server_deaf
            && !s.suppressed;
        if !a.can_send {
            a.gate.reset();
        }
        drop(a);
        self.host.status(s);
    }

    fn hello_flags(s: &CallStatus) -> u8 {
        let mut f = 0;
        if s.listen_only {
            f |= wire::VOICE_HELLO_FLAG_LISTEN_ONLY;
        }
        if s.muted || s.deafened {
            f |= wire::VOICE_HELLO_FLAG_SELF_MUTE;
        }
        if s.deafened {
            f |= wire::VOICE_HELLO_FLAG_SELF_DEAF;
        }
        f
    }

    fn control_flags(s: &CallStatus) -> u8 {
        let mut f = 0;
        if s.muted || s.deafened || s.listen_only {
            f |= wire::VOICE_CONTROL_FLAG_SELF_MUTE;
        }
        if s.deafened {
            f |= wire::VOICE_CONTROL_FLAG_SELF_DEAF;
        }
        f
    }
}

struct Sink {
    inner: Arc<Inner>,
    connected: tokio::sync::watch::Sender<bool>,
}

impl SessionSink for Sink {
    fn state(&self, s: BridgeState) {
        let connected = s.flags & wire::VOICE_STATE_FLAG_CONNECTED != 0;
        self.inner.update(|st| {
            st.server_mute = s.flags & wire::VOICE_STATE_FLAG_SERVER_MUTE != 0;
            st.server_deaf = s.flags & wire::VOICE_STATE_FLAG_SERVER_DEAF != 0;
            st.suppressed = s.flags & wire::VOICE_STATE_FLAG_SUPPRESSED != 0;
            st.session = s.session;
            if matches!(
                st.phase,
                Phase::Connecting | Phase::Connected | Phase::Reconnecting
            ) {
                st.phase = if connected {
                    Phase::Connected
                } else {
                    Phase::Connecting
                };
                if connected {
                    st.message.clear();
                }
            }
        });
        let _ = self.connected.send(connected);
    }

    fn frame(&self, h: wire::VoiceFrameHeader, payload: &[u8]) {
        let now = self.inner.now_ms();
        self.inner
            .playout
            .lock()
            .unwrap()
            .push(h.speaker, h.seq, h.end, payload, now);
    }
}

/// One participant's room voice. Cheap to clone; every method is
/// non-blocking and safe from any thread (the audio threads included).
#[derive(Clone)]
pub struct VoiceCall {
    inner: Arc<Inner>,
    cmds: mpsc::UnboundedSender<Cmd>,
}

impl VoiceCall {
    /// A controller whose task runs on `rt`.
    pub fn new(
        rt: &tokio::runtime::Handle,
        dialer: Arc<dyn VoiceDialer>,
        host: Arc<dyn CallHost>,
    ) -> Self {
        let inner = Arc::new(Inner {
            host,
            playout: Mutex::new(Playout::new()),
            audio: Mutex::new(Audio {
                sender: SpurtSender::new(),
                gate: TalkGate::default(),
                pending: Vec::with_capacity(BLOCK * 4),
                conn: None,
                can_send: false,
            }),
            status: Mutex::new(CallStatus::default()),
            epoch: Instant::now(),
        });
        let (cmds, rx) = mpsc::unbounded_channel();
        rt.spawn(run(inner.clone(), dialer, rx));
        VoiceCall { inner, cmds }
    }

    pub fn status(&self) -> CallStatus {
        self.inner.status.lock().unwrap().clone()
    }

    /// Join voice (or listen only). Also Try again after a failure.
    pub fn join(&self, listen_only: bool) {
        let _ = self.cmds.send(Cmd::Join { listen_only });
    }

    pub fn leave(&self) {
        let _ = self.cmds.send(Cmd::Leave);
    }

    /// The room's VoiceTicket.
    pub fn ticket(&self, url: String, ticket: Vec<u8>) {
        let _ = self.cmds.send(Cmd::Ticket { url, ticket });
    }

    /// The room refused VoiceJoin with this `ROOM_REJECT_*`.
    pub fn rejected(&self, reason: u8) {
        let _ = self.cmds.send(Cmd::Rejected { reason });
    }

    /// The room session is a new one (a reconnect): this participant is
    /// someone new to the relay, so any ticket or session is worthless.
    pub fn room_reset(&self) {
        let _ = self.cmds.send(Cmd::RoomReset);
    }

    pub fn set_muted(&self, muted: bool) {
        self.inner.update(|s| s.muted = muted);
        let _ = self.cmds.send(Cmd::Control);
    }

    pub fn set_deafened(&self, deafened: bool) {
        self.inner.update(|s| s.deafened = deafened);
        let _ = self.cmds.send(Cmd::Control);
    }

    pub fn set_mode(&self, mode: TalkMode) {
        let mut a = self.inner.audio.lock().unwrap();
        a.gate.mode = mode;
        a.gate.reset();
    }

    /// Push to talk: the button is down.
    pub fn set_talking(&self, held: bool) {
        self.inner.audio.lock().unwrap().gate.held = held;
    }

    /// A speaker's volume, 0–2 (the roster's session ID).
    pub fn set_gain(&self, speaker: u32, gain: f32) {
        self.inner.playout.lock().unwrap().set_gain(speaker, gain);
    }

    /// Microphone samples, 48 kHz mono, any length. Encoded and sent in
    /// 10 ms blocks while the gate is open and sending is allowed.
    pub fn push_mic(&self, samples: &[f32]) {
        let now = self.inner.now_ms();
        let mut a = self.inner.audio.lock().unwrap();
        a.pending.extend_from_slice(samples);
        while a.pending.len() >= BLOCK {
            let block: Vec<f32> = a.pending.drain(..BLOCK).collect();
            let open = a.can_send && {
                let level = level_db(&block);
                a.gate.block(level)
            };
            let out = a.sender.block(now, &block, open);
            if let Some(conn) = a.conn.clone() {
                for d in out {
                    let _ = conn.send_datagram(&d);
                }
            }
        }
    }

    /// `n` samples of received voice, 48 kHz mono.
    pub fn render(&self, n: usize) -> Vec<f32> {
        let now = self.inner.now_ms();
        self.inner.playout.lock().unwrap().render(n, now)
    }

    /// The Mumble sessions speaking now.
    pub fn speaking(&self) -> Vec<u32> {
        let now = self.inner.now_ms();
        self.inner.playout.lock().unwrap().speaking(now)
    }

    /// Whether this participant is being sent (the gate is open).
    pub fn sending(&self) -> bool {
        self.inner.audio.lock().unwrap().sender.sending()
    }
}

/// How one bridge session ended, for the ladder.
enum Next {
    Idle,
    Failed(String),
    Removed,
    /// Rejoin after this delay, counting one attempt.
    Rejoin(Duration),
    /// The room session is new: ask again now, attempts unchanged.
    Reask,
}

async fn run(
    inner: Arc<Inner>,
    dialer: Arc<dyn VoiceDialer>,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
) {
    loop {
        // Idle, failed or removed: wait for a join.
        let listen_only = loop {
            match rx.recv().await {
                None => return,
                Some(Cmd::Join { listen_only }) => break listen_only,
                Some(_) => {}
            }
        };
        inner.update(|s| {
            s.phase = Phase::Joining;
            s.message.clear();
            s.listen_only = listen_only;
            s.server_mute = false;
            s.server_deaf = false;
            s.suppressed = false;
            s.session = 0;
        });
        let mut attempts: u32 = 0;
        let mut rejoining = false;
        let end = 'call: loop {
            // Ask for a ticket.
            inner.host.request_ticket();
            let deadline = tokio::time::sleep(TICKET_TIMEOUT);
            tokio::pin!(deadline);
            let ticket = loop {
                tokio::select! {
                    _ = &mut deadline => break Err(Next::from_timeout(rejoining)),
                    cmd = rx.recv() => match cmd {
                        None => return,
                        Some(Cmd::Leave) => break 'call Next::Idle,
                        Some(Cmd::Ticket { url, ticket }) => break Ok((url, ticket)),
                        Some(Cmd::Rejected { reason }) => break Err(Next::from_reject(reason, rejoining)),
                        Some(Cmd::RoomReset) => {
                            inner.host.request_ticket();
                            deadline.as_mut().reset(tokio::time::Instant::now() + TICKET_TIMEOUT);
                        }
                        Some(Cmd::Join { .. } | Cmd::Control) => {}
                    }
                }
            };
            let next = match ticket {
                Err(next) => next,
                Ok((url, ticket)) => {
                    session_once(
                        &inner,
                        dialer.as_ref(),
                        &mut rx,
                        &url,
                        &ticket,
                        &mut attempts,
                    )
                    .await
                }
            };
            match next {
                Next::Idle => break Next::Idle,
                Next::Failed(m) => break Next::Failed(m),
                Next::Removed => break Next::Removed,
                Next::Reask => {
                    rejoining = true;
                    inner.update(|s| s.phase = Phase::Reconnecting);
                }
                Next::Rejoin(delay) => {
                    attempts += 1;
                    if attempts > MAX_REJOINS {
                        break Next::Failed(copy::LOST.into());
                    }
                    rejoining = true;
                    inner.update(|s| s.phase = Phase::Reconnecting);
                    let sleep = tokio::time::sleep(delay);
                    tokio::pin!(sleep);
                    loop {
                        tokio::select! {
                            _ = &mut sleep => break,
                            cmd = rx.recv() => match cmd {
                                None => return,
                                Some(Cmd::Leave) => break 'call Next::Idle,
                                _ => {}
                            }
                        }
                    }
                }
            }
        };
        {
            let mut a = inner.audio.lock().unwrap();
            a.conn = None;
            a.sender.reset();
        }
        inner.update(|s| {
            s.session = 0;
            match end {
                Next::Failed(m) => {
                    s.phase = Phase::Failed;
                    s.message = m;
                }
                Next::Removed => {
                    s.phase = Phase::Removed;
                    s.message = copy::REMOVED.into();
                }
                _ => {
                    s.phase = Phase::Idle;
                    s.message.clear();
                }
            }
        });
    }
}

impl Next {
    fn from_timeout(rejoining: bool) -> Next {
        if rejoining {
            Next::Rejoin(Duration::ZERO)
        } else {
            Next::Failed(copy::NO_ANSWER.into())
        }
    }

    fn from_reject(reason: u8, rejoining: bool) -> Next {
        match reason {
            wire::ROOM_REJECT_UNAVAILABLE if rejoining => {
                Next::Rejoin(Duration::from_millis(REJOIN_DELAYS_MS[0]))
            }
            wire::ROOM_REJECT_UNAVAILABLE => Next::Failed(copy::UNAVAILABLE.into()),
            wire::ROOM_REJECT_UNSUPPORTED => Next::Failed(copy::NO_VOICE.into()),
            wire::ROOM_REJECT_LIMIT => Next::Failed(copy::FULL.into()),
            r => Next::Failed(format!("The server refused voice ({r}).")),
        }
    }
}

/// Dials and serves one bridge session; returns what comes next.
async fn session_once(
    inner: &Arc<Inner>,
    dialer: &dyn VoiceDialer,
    rx: &mut mpsc::UnboundedReceiver<Cmd>,
    url: &str,
    ticket: &[u8],
    attempts: &mut u32,
) -> Next {
    let ladder = |attempts: u32| {
        Duration::from_millis(REJOIN_DELAYS_MS[(attempts as usize).min(REJOIN_DELAYS_MS.len() - 1)])
    };
    let conn = tokio::select! {
        c = dialer.dial(url) => c,
        cmd = wait_leave(rx) => return cmd,
    };
    let conn = match conn {
        Ok(c) => c,
        Err(e) if e.status != 0 => {
            // The bridge answered and refused (an expired ticket, a full
            // bridge): try again with a fresh ticket, on the ladder.
            let _ = e;
            return Next::Rejoin(ladder(*attempts));
        }
        Err(_) => return Next::Rejoin(ladder(*attempts)),
    };
    let status = inner.status.lock().unwrap().clone();
    let hello = session::hello_record(Inner::hello_flags(&status), ticket);
    let Some(hello) = hello else {
        conn.close();
        return Next::Failed(copy::REACH.into());
    };
    if conn.write(&hello).await.is_err() {
        conn.close();
        return Next::Rejoin(ladder(*attempts));
    }
    if let Some(c) = session::control_record(Inner::control_flags(&status)) {
        let _ = conn.write(&c).await;
    }
    inner.update(|s| s.phase = Phase::Connecting);
    inner.audio.lock().unwrap().conn = Some(conn.clone());

    let (connected_tx, mut connected_rx) = tokio::sync::watch::channel(false);
    let sink = Arc::new(Sink {
        inner: inner.clone(),
        connected: connected_tx,
    });
    let serve = session::serve(conn.clone(), sink);
    tokio::pin!(serve);
    let code = loop {
        tokio::select! {
            code = &mut serve => break code,
            changed = connected_rx.changed() => {
                if changed.is_ok() && *connected_rx.borrow() {
                    *attempts = 0;
                }
            }
            cmd = rx.recv() => match cmd {
                None | Some(Cmd::Leave) => {
                    conn.close();
                    inner.audio.lock().unwrap().conn = None;
                    return Next::Idle;
                }
                Some(Cmd::RoomReset) => {
                    conn.close();
                    inner.audio.lock().unwrap().conn = None;
                    return Next::Reask;
                }
                Some(Cmd::Control) => {
                    let s = inner.status.lock().unwrap().clone();
                    if let Some(c) = session::control_record(Inner::control_flags(&s))
                        && conn.write(&c).await.is_err()
                    {
                        // The session is going; serve will say how.
                    }
                }
                Some(_) => {}
            }
        }
    };
    {
        let mut a = inner.audio.lock().unwrap();
        a.conn = None;
        a.sender.reset();
    }
    match code {
        Some(wire::CLOSE_CODE_VOICE_REMOVED) => Next::Removed,
        Some(wire::CLOSE_CODE_VOICE_UNAVAILABLE) => Next::Failed(copy::UNAVAILABLE.into()),
        Some(wire::CLOSE_CODE_SERVER_DRAINING) => Next::Rejoin(Duration::ZERO),
        _ => Next::Rejoin(ladder(*attempts)),
    }
}

async fn wait_leave(rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Next {
    loop {
        match rx.recv().await {
            None | Some(Cmd::Leave) => return Next::Idle,
            Some(Cmd::RoomReset) => return Next::Reask,
            Some(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gawk_engine::relay::{BoxFuture, ServerStream, SessionClose, StartError, StartPhase};
    use std::collections::VecDeque;
    use tokio::sync::{mpsc::UnboundedReceiver, mpsc::UnboundedSender, watch};

    #[derive(Default)]
    struct Host {
        tickets: Mutex<u32>,
        statuses: Mutex<Vec<CallStatus>>,
    }

    impl CallHost for Host {
        fn request_ticket(&self) {
            *self.tickets.lock().unwrap() += 1;
        }
        fn status(&self, s: CallStatus) {
            self.statuses.lock().unwrap().push(s);
        }
    }

    impl Host {
        fn tickets(&self) -> u32 {
            *self.tickets.lock().unwrap()
        }
        fn last(&self) -> CallStatus {
            self.statuses
                .lock()
                .unwrap()
                .last()
                .cloned()
                .unwrap_or_default()
        }
    }

    struct FakeConn {
        records: UnboundedSender<Vec<u8>>,
        datagrams_out: UnboundedSender<Vec<u8>>,
        inbox: tokio::sync::Mutex<(UnboundedReceiver<Vec<u8>>, Vec<u8>)>,
        dgrams_in: tokio::sync::Mutex<UnboundedReceiver<Vec<u8>>>,
        close: watch::Receiver<Option<SessionClose>>,
        closed_by_us: Mutex<bool>,
    }

    impl VoiceConn for FakeConn {
        fn write(&self, record: &[u8]) -> BoxFuture<'_, Result<(), String>> {
            let _ = self.records.send(record.to_vec());
            Box::pin(async { Ok(()) })
        }
        fn read(&self, n: usize) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            Box::pin(async move {
                let mut g = self.inbox.lock().await;
                while g.1.len() < n {
                    match g.0.recv().await {
                        Some(c) => g.1.extend_from_slice(&c),
                        None => return Err("closed".into()),
                    }
                }
                Ok(g.1.drain(..n).collect())
            })
        }
        fn send_datagram(&self, d: &[u8]) -> Result<(), String> {
            let _ = self.datagrams_out.send(d.to_vec());
            Ok(())
        }
        fn receive_datagram(&self) -> BoxFuture<'_, Result<Vec<u8>, String>> {
            Box::pin(async move {
                self.dgrams_in
                    .lock()
                    .await
                    .recv()
                    .await
                    .ok_or_else(|| "closed".to_string())
            })
        }
        fn accept_uni(&self) -> BoxFuture<'_, Result<Box<dyn ServerStream>, String>> {
            Box::pin(std::future::pending())
        }
        fn closed(&self) -> BoxFuture<'_, SessionClose> {
            let mut rx = self.close.clone();
            Box::pin(async move {
                loop {
                    if let Some(c) = rx.borrow().clone() {
                        return c;
                    }
                    if rx.changed().await.is_err() {
                        return SessionClose::Abrupt("gone".into());
                    }
                }
            })
        }
        fn close(&self) {
            *self.closed_by_us.lock().unwrap() = true;
        }
    }

    /// The bridge's end of one scripted session.
    struct Bridge {
        records: UnboundedReceiver<Vec<u8>>,
        datagrams: UnboundedReceiver<Vec<u8>>,
        to_client: UnboundedSender<Vec<u8>>,
        _dgrams_to_client: UnboundedSender<Vec<u8>>,
        close: watch::Sender<Option<SessionClose>>,
        conn: Arc<FakeConn>,
    }

    impl Bridge {
        async fn record(&mut self) -> Vec<u8> {
            let rec = tokio::time::timeout(Duration::from_secs(5), self.records.recv())
                .await
                .expect("a record")
                .expect("open");
            rec[2..].to_vec()
        }
        fn state(&self, flags: u8, session: u32) {
            let mut msg = Vec::new();
            wire::append_voice_state(
                &mut msg,
                &wire::VoiceState {
                    flags,
                    session,
                    name: "Sam [web]",
                },
            )
            .unwrap();
            let mut rec = Vec::new();
            wire::append_room_record(&mut rec, &msg).unwrap();
            self.to_client.send(rec).unwrap();
        }
        fn end(&self, cause: SessionClose) {
            self.close.send(Some(cause)).unwrap();
        }
    }

    fn scripted() -> (Arc<dyn VoiceConn>, Bridge) {
        let (rec_tx, rec_rx) = mpsc::unbounded_channel();
        let (dg_tx, dg_rx) = mpsc::unbounded_channel();
        let (to_client, inbox) = mpsc::unbounded_channel();
        let (dgi_tx, dgi_rx) = mpsc::unbounded_channel();
        let (close_tx, close_rx) = watch::channel(None);
        let conn = Arc::new(FakeConn {
            records: rec_tx,
            datagrams_out: dg_tx,
            inbox: tokio::sync::Mutex::new((inbox, Vec::new())),
            dgrams_in: tokio::sync::Mutex::new(dgi_rx),
            close: close_rx,
            closed_by_us: Mutex::new(false),
        });
        (
            conn.clone(),
            Bridge {
                records: rec_rx,
                datagrams: dg_rx,
                to_client,
                _dgrams_to_client: dgi_tx,
                close: close_tx,
                conn,
            },
        )
    }

    #[derive(Default)]
    struct Dialer {
        conns: Mutex<VecDeque<Arc<dyn VoiceConn>>>,
        urls: Mutex<Vec<String>>,
    }

    impl VoiceDialer for Dialer {
        fn dial(&self, url: &str) -> BoxFuture<'_, Result<Arc<dyn VoiceConn>, StartError>> {
            self.urls.lock().unwrap().push(url.to_owned());
            let next = self.conns.lock().unwrap().pop_front();
            Box::pin(async move {
                next.ok_or(StartError {
                    phase: StartPhase::Connect,
                    status: 0,
                    message: "no bridge".into(),
                })
            })
        }
    }

    fn call(conns: Vec<Arc<dyn VoiceConn>>) -> (VoiceCall, Arc<Host>, Arc<Dialer>) {
        let host = Arc::new(Host::default());
        let dialer = Arc::new(Dialer {
            conns: Mutex::new(conns.into()),
            ..Dialer::default()
        });
        let c = VoiceCall::new(
            &tokio::runtime::Handle::current(),
            dialer.clone(),
            host.clone(),
        );
        (c, host, dialer)
    }

    /// Lets the controller task run until `f` holds (paused time advances
    /// only through the controller's own timers).
    async fn until(mut f: impl FnMut() -> bool) {
        for _ in 0..2_000 {
            if f() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("condition never held");
    }

    fn loud() -> Vec<f32> {
        (0..BLOCK).map(|i| ((i as f32) * 0.2).sin() * 0.5).collect()
    }

    const URL: &str = "https://v.example:4443/voice";

    #[tokio::test(start_paused = true)]
    async fn joining_sends_the_hello_and_flags_then_sends_only_while_allowed() {
        let (conn, mut bridge) = scripted();
        let (c, host, dialer) = call(vec![conn]);
        c.join(false);
        until(|| host.tickets() == 1).await;
        assert_eq!(host.last().phase, Phase::Joining);
        c.ticket(URL.into(), vec![9, 9]);
        let hello = bridge.record().await;
        let h = wire::parse_voice_hello(&hello).unwrap();
        assert_eq!((h.flags, h.ticket), (0, &[9u8, 9][..]));
        assert_eq!(
            wire::parse_voice_control(&bridge.record().await).unwrap(),
            0,
            "the flags at once"
        );
        assert_eq!(dialer.urls.lock().unwrap()[0], URL);
        until(|| host.last().phase == Phase::Connecting).await;

        // Not connected to Mumble yet: nothing is sent.
        c.push_mic(&loud());
        assert!(bridge.datagrams.try_recv().is_err());
        bridge.state(wire::VOICE_STATE_FLAG_CONNECTED, 42);
        until(|| host.last().phase == Phase::Connected).await;
        assert_eq!(host.last().session, 42);
        c.push_mic(&loud());
        let (fh, p) = {
            let d = bridge.datagrams.try_recv().expect("a frame");
            let (h, p) = wire::parse_voice_frame(&d).unwrap();
            (h, p.len())
        };
        assert!(!fh.end && p > 0);
        assert!(c.sending());

        // Muted: the control record says so, the spurt ends with a
        // terminator, and nothing more is sent.
        c.set_muted(true);
        let ctl = wire::parse_voice_control(&bridge.record().await).unwrap();
        assert_eq!(ctl, wire::VOICE_CONTROL_FLAG_SELF_MUTE);
        c.push_mic(&loud());
        let d = bridge.datagrams.try_recv().expect("the terminator");
        assert!(wire::parse_voice_frame(&d).unwrap().0.end);
        c.push_mic(&loud());
        assert!(bridge.datagrams.try_recv().is_err());

        // Deafened: self-mute and self-deaf.
        c.set_muted(false);
        bridge.record().await;
        c.set_deafened(true);
        let ctl = wire::parse_voice_control(&bridge.record().await).unwrap();
        assert_eq!(
            ctl,
            wire::VOICE_CONTROL_FLAG_SELF_MUTE | wire::VOICE_CONTROL_FLAG_SELF_DEAF
        );

        // Server mute blocks sending too.
        c.set_deafened(false);
        bridge.record().await;
        bridge.state(
            wire::VOICE_STATE_FLAG_CONNECTED | wire::VOICE_STATE_FLAG_SERVER_MUTE,
            42,
        );
        until(|| host.last().server_mute).await;
        c.push_mic(&loud());
        assert!(bridge.datagrams.try_recv().is_err());

        c.leave();
        until(|| host.last().phase == Phase::Idle).await;
        assert!(
            *bridge.conn.closed_by_us.lock().unwrap(),
            "leaving closes the session"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn listen_only_says_so_and_never_sends() {
        let (conn, mut bridge) = scripted();
        let (c, host, _) = call(vec![conn]);
        c.join(true);
        until(|| host.tickets() == 1).await;
        c.ticket(URL.into(), vec![1]);
        let h = wire::parse_voice_hello(&bridge.record().await)
            .unwrap()
            .flags;
        assert_eq!(h, wire::VOICE_HELLO_FLAG_LISTEN_ONLY);
        let ctl = wire::parse_voice_control(&bridge.record().await).unwrap();
        assert_eq!(
            ctl,
            wire::VOICE_CONTROL_FLAG_SELF_MUTE,
            "listen-only is self-muted"
        );
        bridge.state(wire::VOICE_STATE_FLAG_CONNECTED, 7);
        until(|| host.last().phase == Phase::Connected).await;
        c.push_mic(&loud());
        assert!(bridge.datagrams.try_recv().is_err());
    }

    /// Connects a call and returns it with its bridge and host.
    async fn connected(conns: usize) -> (VoiceCall, Arc<Host>, Vec<Bridge>) {
        let mut bridges = Vec::new();
        let mut list: Vec<Arc<dyn VoiceConn>> = Vec::new();
        for _ in 0..conns {
            let (c, b) = scripted();
            list.push(c);
            bridges.push(b);
        }
        let (c, host, _) = call(list);
        c.join(false);
        until(|| host.tickets() == 1).await;
        c.ticket(URL.into(), vec![1]);
        bridges[0].record().await;
        bridges[0].state(wire::VOICE_STATE_FLAG_CONNECTED, 7);
        until(|| host.last().phase == Phase::Connected).await;
        (c, host, bridges)
    }

    #[tokio::test(start_paused = true)]
    async fn removed_4015_is_terminal() {
        let (_c, host, bridges) = connected(1).await;
        bridges[0].end(SessionClose::Code(wire::CLOSE_CODE_VOICE_REMOVED));
        until(|| host.last().phase == Phase::Removed).await;
        assert_eq!(host.last().message, copy::REMOVED);
        tokio::time::sleep(Duration::from_secs(30)).await;
        assert_eq!(host.tickets(), 1, "no rejoin");
    }

    #[tokio::test(start_paused = true)]
    async fn unavailable_4016_fails_with_try_again() {
        let (c, host, bridges) = connected(1).await;
        bridges[0].end(SessionClose::Code(wire::CLOSE_CODE_VOICE_UNAVAILABLE));
        until(|| host.last().phase == Phase::Failed).await;
        assert_eq!(host.last().message, copy::UNAVAILABLE);
        c.join(false);
        until(|| host.tickets() == 2).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_drain_rejoins_at_once_and_a_drop_on_the_ladder() {
        let (c, host, bridges) = connected(2).await;
        bridges[0].end(SessionClose::Code(wire::CLOSE_CODE_SERVER_DRAINING));
        until(|| host.tickets() == 2).await;
        assert_eq!(host.last().phase, Phase::Reconnecting);
        c.ticket(URL.into(), vec![2]);
        let mut b = bridges;
        b[1].record().await;
        b[1].state(wire::VOICE_STATE_FLAG_CONNECTED, 8);
        until(|| host.last().phase == Phase::Connected).await;

        // An abrupt drop waits out the first rung (500 ms) before asking.
        b[1].end(SessionClose::Abrupt("idle".into()));
        tokio::time::sleep(Duration::from_millis(350)).await;
        assert_eq!(host.tickets(), 2, "not yet");
        until(|| host.tickets() == 3).await;
    }

    #[tokio::test(start_paused = true)]
    async fn the_ladder_gives_up_after_eight_rejoins() {
        let (c, host, bridges) = connected(1).await;
        bridges[0].end(SessionClose::Abrupt("idle".into()));
        // Every rejoin's dial fails (no more scripted bridges).
        for n in 2..=9 {
            until(|| host.tickets() == n).await;
            c.ticket(URL.into(), vec![1]);
        }
        until(|| host.last().phase == Phase::Failed).await;
        assert_eq!(host.last().message, copy::LOST);
    }

    #[tokio::test(start_paused = true)]
    async fn refusals_fail_with_the_web_s_words_but_a_rejoin_s_unavailable_is_a_step() {
        for (reason, msg) in [
            (wire::ROOM_REJECT_LIMIT, copy::FULL),
            (wire::ROOM_REJECT_UNSUPPORTED, copy::NO_VOICE),
            (wire::ROOM_REJECT_UNAVAILABLE, copy::UNAVAILABLE),
        ] {
            let (c, host, _) = call(vec![]);
            c.join(false);
            until(|| host.tickets() == 1).await;
            c.rejected(reason);
            until(|| host.last().phase == Phase::Failed).await;
            assert_eq!(host.last().message, msg);
        }
        let (c, host, _) = connected(1).await;
        let _ = &c;
        // The room drops and the rejoin is answered Unavailable: one more
        // step, not the end of voice.
        c.room_reset();
        until(|| host.tickets() == 2).await;
        c.rejected(wire::ROOM_REJECT_UNAVAILABLE);
        until(|| host.tickets() == 3).await;
        assert_eq!(host.last().phase, Phase::Reconnecting);
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_room_session_closes_the_old_bridge_session_and_asks_again() {
        let (c, host, bridges) = connected(1).await;
        c.room_reset();
        until(|| host.tickets() == 2).await;
        assert!(*bridges[0].conn.closed_by_us.lock().unwrap());
    }

    #[tokio::test(start_paused = true)]
    async fn an_unanswered_ticket_request_fails_after_ten_seconds() {
        let (c, host, _) = call(vec![]);
        c.join(false);
        until(|| host.tickets() == 1).await;
        tokio::time::sleep(TICKET_TIMEOUT + Duration::from_millis(50)).await;
        until(|| host.last().phase == Phase::Failed).await;
        assert_eq!(host.last().message, copy::NO_ANSWER);
    }
}
