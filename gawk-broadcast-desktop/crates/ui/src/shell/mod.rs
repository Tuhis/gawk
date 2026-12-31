//! The broadcaster shell both desktop apps run (WB6, docs/38 D12; shared
//! from R52 on, docs/54 D11): one window, the Linux GUI's card architecture;
//! window-is-the-app (closing ends the broadcast; no tray, no background
//! presence).
//!
//! Everything here is platform-neutral — settings, server profiles, rooms,
//! the session lifecycle, the identity latch, stats, diagnostics. A platform
//! plugs in through two seams, and nowhere else:
//!
//! * [`Platform`] — what to capture (its picker), how to notify, where
//!   credentials live, and its own callbacks and ticks;
//! * [`Media`] — the running capture/encode/audio pipeline the platform
//!   builds on Start.
//!
//! Moved verbatim from the Windows shell's `main.rs` when the macOS shell
//! arrived; the `#[cfg(windows)]` sites that used to reach into the Windows
//! pipeline are exactly the calls [`Media`] now carries.
//!
//! Threading model: Slint owns the UI thread; the engine runs on a tokio
//! runtime; media pumps run on their own threads. Everything flows back to
//! the UI through one std mpsc channel drained by a UI timer — no shared
//! state crosses the boundary.

use crate::instance::{self, Incoming, Launch, Request};
use crate::messages::{StartFailure, can_mint, first_line, message};
use crate::preview::PreviewFrame;
use crate::{
    MainWindow, RecentRow, RoomRow, SoundRow, StatRow, debuglog, diagnostics, fit,
    refresh_captions, version,
};
use gawk_engine::carrier::{DELIVERY_LABEL, Delivery};
use gawk_engine::clock::{Clock, MonotonicClock};
use gawk_engine::config::{self, Config, DEFAULT_SERVER_NAME, ServerProfile};
use gawk_engine::install::{self, Layout, Plan};
use gawk_engine::link::{self, DropReason, Dropped, Link};
use gawk_engine::lossnotice::{LossMonitor, NetworkFacts, Notice};
use gawk_engine::probe::ProbeResult;
use gawk_engine::room::RoomSummary;
use gawk_engine::sender::Sender;
use gawk_engine::session::{EngineEvent, Session, SessionConfig};
use gawk_engine::telemetry::{Hello, Reporter};
use gawk_engine::update::{self, Outcome, Update};
use gawk_engine::{RoomGrant, RoomInput, parse_room_input};
use slint::{ComponentHandle, Model, ModelRc, SharedString, VecModel};
use std::any::Any;
use std::cell::RefCell;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::mpsc;
use std::sync::{Arc, OnceLock};

mod broadcast;
mod callbacks;
mod events;
mod links;
mod local_relay;
mod picker;
mod picture;
mod platform;
mod probe;
mod rooms;
mod roster;
mod self_update;
mod settings;
mod stats;
mod system;
#[cfg(test)]
mod test_support;
mod tick;

use self::broadcast::*;
pub use self::broadcast::{on_air, restart_media};
use self::callbacks::*;
use self::events::*;
use self::links::*;
use self::local_relay::*;
pub use self::picker::reselect_source;
use self::picker::*;
pub use self::picture::rgba_image;
use self::picture::*;
use self::platform::*;
pub use self::platform::{
    Hooks, Media, MediaBuilder, MediaEnv, MediaInfo, Platform, Prepared, Thumb,
};
use self::probe::*;
use self::rooms::*;
use self::roster::*;
use self::self_update::*;
use self::settings::*;
use self::stats::*;
use self::system::*;
use self::tick::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum UiState {
    Idle,
    Starting,
    Live,
    /// A session with its publish leg closed and no media (docs/64 D9).
    Paused,
}

/// Everything background threads report back to the UI.
enum ShellMsg {
    /// The start `start` has its session and media.
    Started {
        start: u64,
        session: Arc<Session>,
        media: Box<dyn Media>,
    },
    /// It could not get them.
    StartFailed {
        start: u64,
        failure: StartFailure,
    },
    /// A resume from pause or a quick restart built its new media, for the
    /// build generation `build`.
    Restarted {
        build: u64,
        media: Box<dyn Media>,
    },
    /// It could not: the broadcast ends with this reason.
    RestartFailed {
        build: u64,
        failure: StartFailure,
    },
    /// The header's probe of `url` came back (docs/64 D1).
    Probed {
        url: String,
        result: ProbeResult,
    },
    /// Test connection on the Edit server page came back.
    Tested {
        url: String,
        result: ProbeResult,
    },
    /// R74: the probe of a local-relay offer's candidates came back: the
    /// first that answered, or none.
    Switched {
        found: Option<gawk_engine::localrelay::Switch>,
    },
    /// R74: the delay before the one retry of an offer's probe passed.
    SwitchRetry,
    /// R74: a party-wall Hide (`show == false`) or Show came back.
    WallDone {
        show: bool,
        result: Result<(), String>,
    },
    Engine(EngineEvent),
    /// An update check came back: the launch one, or one the Settings button
    /// asked for (`manual`), which also reports its result in Settings.
    UpdateChecked {
        outcome: Outcome,
        manual: bool,
    },
    /// R47: the download for `version` came back — verified and ready to
    /// swap in, or why not.
    UpdateStaged {
        version: String,
        result: Result<Ready, String>,
    },
}

/// Sequences resume-token persistence against the announce (docs/22 finding
/// 9: the relay's token stream can arrive BEFORE the announce). On a mint,
/// `cfg.last_broadcast_id` still holds the previous broadcast's id until the
/// announce lands — persisting a token the moment it arrives would pair the
/// new session's token with the old id, and a crash in that window leaves a
/// config whose Resume can only ever get the R17 gate's 403.
struct IdentityLatch {
    /// True once the running session's broadcast id is the persisted one —
    /// from its announce, or from the start on a resume (a reclaim's id is
    /// already the one on disk).
    announced: bool,
    pending_token: Option<String>,
}

impl IdentityLatch {
    fn new() -> Self {
        Self {
            announced: false,
            pending_token: None,
        }
    }

    /// A session is starting. `id_known` is true on a resume.
    fn on_start(&mut self, id_known: bool) {
        self.announced = id_known;
        self.pending_token = None;
    }

    /// A token arrived: returns it if it is safe to persist now, otherwise
    /// holds it for the announce.
    fn on_token(&mut self, token_hex: String) -> Option<String> {
        if self.announced {
            Some(token_hex)
        } else {
            self.pending_token = Some(token_hex);
            None
        }
    }

    /// The announce arrived: returns any held token, to persist together
    /// with the id it was minted for.
    fn on_announce(&mut self) -> Option<String> {
        self.announced = true;
        self.pending_token.take()
    }
}

pub struct Shell {
    platform: Box<dyn Platform>,
    cfg: Config,
    cfg_path: Option<std::path::PathBuf>,
    /// Where the debug log landed (None when no config dir / init failed);
    /// error cards point at it so refusals are diagnosable from the field.
    log_path: Option<std::path::PathBuf>,
    state: UiState,
    session: Option<Arc<Session>>,
    media: Option<Box<dyn Media>>,
    media_info: Option<MediaInfo>,
    capture_mode: &'static str, // "app" | "screen"
    identity: IdentityLatch,
    broadcast_id: String,
    last_error: String,
    first_viewer_seen: bool,
    reporter: Arc<Reporter>,
    clock: Arc<MonotonicClock>,
    rt: tokio::runtime::Runtime,
    msg_tx: mpsc::Sender<ShellMsg>,
    msg_rx: mpsc::Receiver<ShellMsg>,
    stats_countdown: u8,
    /// 1-per-minute keyframe/fps health line into debug.log (F-12: the
    /// supersede livelock was invisible without send-side counters).
    health_countdown: u8,
    /// The upload-bandwidth watchdog, fed 1 Hz; fresh per broadcast.
    uplink: gawk_engine::uplink::UplinkMonitor,
    uplink_warned: bool,
    /// Loss in the air the bandwidth watchdog cannot see (docs/57 D7), fed
    /// 1 Hz; fresh per broadcast.
    loss: LossMonitor,
    loss_notice: Notice,
    network: Option<NetworkFacts>,
    /// R42: the grant the "Open room view" link carries — the creator token
    /// of a room this session minted, or the static room's attach key. In
    /// memory only: it is a one-broadcast affair.
    room_grant: Option<RoomGrant>,
    /// Set when the user clicked Detach/Leave, so the RoomDetached that
    /// follows is read as "we left" rather than "the creator removed us".
    room_leaving: bool,
    /// The last nickname sent to the relay for this session — a flush that
    /// would repeat it is skipped. A rename is sent only when committed
    /// (Enter, Save or focus loss: docs/73 D5): every SetNickname costs the
    /// relay a re-Attach and every participant a roster event.
    nick_sent: String,
    /// When the broadcast went live: the elapsed clock and the stopped
    /// summary (docs/60 D11).
    live_since: Option<std::time::Instant>,
    /// The most viewers seen during this broadcast.
    peak_viewers: u32,
    /// Bytes sent at the last 1 Hz tick, for the live upload rate.
    last_bytes: u64,
    /// "Create a new room" chosen before going live: the room is minted
    /// once the broadcast has its identity (docs/60 D8). In memory only.
    pending_create: bool,
    /// Set when this app asked the relay to end the room: that end shows no
    /// card (docs/60 D10).
    room_ending_by_me: bool,
    /// The running room session has had a snapshot: its end is a room
    /// ending, not a refused join.
    room_joined: bool,
    /// The latest room picture, for the roster.
    room: Option<RoomSummary>,
    /// The attach key the running room session joined with; remembered with
    /// the room in "Your rooms".
    room_key_used: String,
    /// The update notice and the checks behind it, for this run.
    update: UpdateState,
    /// A resume from pause or a quick restart is building its media
    /// (docs/64 D8); a second request while one runs waits for it.
    restarting: bool,
    restart_again: bool,
    /// The running reclaim was asked for by the app, not caused by a loss:
    /// its first attempt is not narrated (docs/64 OD4).
    reclaim_quiet: bool,
    /// The reclaim running is a resume from pause: its failure means the
    /// relay let the paused code go.
    resuming_from_pause: bool,
    /// When the current pause began, and how long earlier ones lasted — the
    /// summary counts time live, not time paused.
    paused_since: Option<std::time::Instant>,
    paused_total: std::time::Duration,
    /// What the broadcast last sent (width, height, fps), for the summary.
    last_sent: Option<(u32, u32, u32)>,
    /// A reason to show when the session's Ended arrives without one (a
    /// restart that could not build its media).
    pending_error: Option<String>,
    /// Debounces a quality change while live into one restart (docs/64 D13).
    quality_timer: slint::Timer,
    /// What the latest media build was prepared with.
    prepared_settings: Option<MediaSettings>,
    /// The header's probe of the selected relay (docs/64 D1).
    probe: ProbeState,
    /// The room this broadcast just left, for Rejoin (docs/64 D6).
    left_room: Option<LeftRoom>,
    /// The server the Edit server page shows (docs/64 D15): a profile name,
    /// or the reserved default name. Editing never selects.
    edit_server: String,
    /// The selected relay advertised the telemetry endpoint this broadcast
    /// reports to: its operator gets the diagnostics (docs/40 D16).
    foreign_telemetry: bool,
    /// This broadcast's publish session said its relay screens streams
    /// (R40, docs/71 D13). With the probe's word, whether the selected
    /// server's row is marked ([`server_screens`]).
    session_screens: bool,
    /// Which media build is current: bumped by every restart and resume,
    /// and by every start and end, so a build finishing for a broadcast
    /// that moved on is recognised and dropped (review of #423).
    build_gen: u64,
    /// Which start is current: bumped by every start and by nothing else.
    /// Not `build_gen`: a start that fails stops its session first, so its
    /// `Ended` can come before its `StartFailed`, whose reason must still show.
    start_gen: u64,
    /// The status the relay refused this broadcast's last reclaim with.
    reclaim_refused: Option<u16>,
    /// Window fit and your size (R64, docs/66 D8–D13).
    fit: fit::FitState,
    /// Your position (docs/66 D18).
    position: fit::PositionMemory,
    /// Second launches and links, from the single-instance endpoint or the
    /// macOS Apple Event handler (R66, docs/68 D6).
    inbox: Option<mpsc::Receiver<Incoming>>,
    /// A broadcast link that arrived while starting (docs/68 D4).
    pending_link: Option<BroadcastLink>,
    /// R97 (docs/100 D25): this app was opened from a call's "Share from
    /// the desktop app" link (`share=`), and its sound follows D25. Set by
    /// the link, cleared when the broadcast ends.
    call_share: bool,
    /// R97 (docs/100 D20): the share ticket the next start joins the room
    /// with, as its owner's companion, and the server key of the relay the
    /// link named: it goes to that server only (docs/68 D5a, docs/100
    /// §5.11). Taken by that start; dropped when another server is picked.
    share_ticket: Option<(String, link::ShareTicket)>,
    /// The call share's sound: the pick it follows and the choice.
    call_sound: crate::sound::CallSound,
    /// Until when the first request from the inbox may be this launch's
    /// own link (macOS, docs/68 D10): a viewer link then is a cold start.
    cold_until: Option<std::time::Instant>,
    /// What the link card on screen asks.
    link_card: Option<LinkCard>,
    /// R74 PP14 (docs/76 §6.12): a party's local relay home offered, the
    /// one the next broadcast publishes on, and this broadcast's on it.
    local: crate::localswitch::LocalSwitch,
    /// The server key this broadcast publishes on: the selected server's,
    /// or the switched-to PoP's.
    target_key: String,
    /// The broadcast's resume token, hex, as the session last said: the
    /// proof a party-wall Hide or Show presents to the PoP.
    resume_token_hex: String,
}

impl Shell {
    /// The platform, as its concrete type — for the platform's own
    /// callbacks, which captured the shell.
    pub fn platform_mut<T: Platform>(&mut self) -> &mut T {
        self.platform
            .as_any_mut()
            .downcast_mut::<T>()
            .expect("the shell runs the platform it was started with")
    }

    /// The running media pipeline, if live.
    pub fn media(&self) -> Option<&dyn Media> {
        self.media.as_deref()
    }

    /// The platform and the running media together — for a platform
    /// callback that acts on the live pipeline (macOS "Change…" re-picks
    /// for the running capture).
    pub fn platform_and_media<T: Platform>(&mut self) -> (&mut T, Option<&dyn Media>) {
        let media = self.media.as_deref();
        let platform = self
            .platform
            .as_any_mut()
            .downcast_mut::<T>()
            .expect("the shell runs the platform it was started with");
        (platform, media)
    }
}

fn creds() -> Box<dyn config::Credentials> {
    (hooks().creds)()
}

/// The shell's state, before any window exists: the runtime, the reporter
/// and the message channel, around a loaded config. `run` builds one; so
/// do the tests that drive `handle_message`.
fn build_shell(
    platform: Box<dyn Platform>,
    cfg: Config,
    cfg_path: Option<std::path::PathBuf>,
    log_path: Option<std::path::PathBuf>,
    install_target: Option<InstallTarget>,
) -> Shell {
    let clock = Arc::new(MonotonicClock::new());
    // version::RELEASE, not version::display(): this field doubles as the
    // telemetry schema version and gawk-telemetry groups sessions by it, so
    // the per-build "+g<sha>" suffix belongs in the window and the diagnostics
    // dump, not on the wire.
    let reporter = Arc::new(Reporter::new(version::RELEASE, clock.clone()));
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("tokio runtime");

    let (msg_tx, msg_rx) = mpsc::channel();
    let fit = fit::FitState::new((cfg.window_width, cfg.window_height));
    let position = fit::PositionMemory::new(cfg.window_position);
    let local = crate::localswitch::LocalSwitch::new(cfg!(target_os = "macos"));
    Shell {
        platform,
        cfg,
        cfg_path,
        log_path,
        state: UiState::Idle,
        session: None,
        media: None,
        media_info: None,
        capture_mode: "app",
        identity: IdentityLatch::new(),
        broadcast_id: String::new(),
        last_error: String::new(),
        first_viewer_seen: false,
        reporter,
        clock,
        rt,
        msg_tx,
        msg_rx,
        stats_countdown: 0,
        health_countdown: 0,
        uplink: gawk_engine::uplink::UplinkMonitor::new(),
        uplink_warned: false,
        loss: LossMonitor::new(),
        loss_notice: Notice::None,
        network: None,
        room_grant: None,
        room_leaving: false,
        nick_sent: String::new(),
        live_since: None,
        peak_viewers: 0,
        last_bytes: 0,
        pending_create: false,
        room_ending_by_me: false,
        room_joined: false,
        room: None,
        room_key_used: String::new(),
        update: UpdateState {
            target: install_target,
            ..Default::default()
        },
        restarting: false,
        restart_again: false,
        reclaim_quiet: false,
        resuming_from_pause: false,
        paused_since: None,
        paused_total: std::time::Duration::ZERO,
        last_sent: None,
        pending_error: None,
        quality_timer: slint::Timer::default(),
        prepared_settings: None,
        probe: ProbeState::default(),
        left_room: None,
        edit_server: DEFAULT_SERVER_NAME.to_string(),
        foreign_telemetry: false,
        session_screens: false,
        build_gen: 0,
        start_gen: 0,
        reclaim_refused: None,
        fit,
        position,
        inbox: None,
        pending_link: None,
        call_share: false,
        share_ticket: None,
        call_sound: crate::sound::CallSound::default(),
        link_card: None,
        cold_until: None,
        local,
        target_key: String::new(),
        resume_token_hex: String::new(),
    }
}

/// Runs the broadcaster window until it closes. `wire_platform` connects
/// the platform's own callbacks (its picker) once the window exists.
/// `launch` is what `main` found: this launch's link, and the inbox later
/// launches arrive on (R66, docs/68 D6).
pub fn run(
    platform: Box<dyn Platform>,
    wire_platform: impl FnOnce(&MainWindow, &Rc<RefCell<Shell>>),
    launch: Launch,
) {
    let _ = HOOKS.set(platform.hooks());

    let cfg_path = config::default_path();
    // The debug log lives next to broadcast.json; a windowed EXE has no
    // stderr, so this file is the only runtime record (docs/38 F-8).
    let log_path = debuglog::init(cfg_path.as_deref().and_then(|p| p.parent()));
    // Panics must reach the log: with no console, an unhooked panic is a
    // thread silently gone (the F-10 symptom class). The default hook still
    // runs after ours so dev shells keep the stderr backtrace.
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        log::error!("PANIC on thread {:?}: {info}", thread.name().unwrap_or("?"));
        default_hook(info);
    }));
    log::info!(
        "gawk-broadcast v{} starting on {} {}",
        version::display(),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
    platform.launch_log();
    let install_target = install_target();

    let mut cfg = match &cfg_path {
        Some(p) => {
            let (cfg, warn) = config::load(p, &*creds());
            if let Some(w) = warn {
                log::warn!("{w}");
            }
            cfg
        }
        None => Config::default(),
    };
    // R37 SP9: fold the legacy flat relay/secret pair into server profiles
    // (docs/40 §4.1.2). Writing the migrated shape back is what retires the
    // legacy fields; failure is only a warning — the in-memory shape is
    // already migrated and the write retries on the next settings save.
    if config::migrate(&mut cfg) {
        log::info!("migrated legacy settings (server profiles, a stored local-relay opt-out)");
        if let Some(p) = &cfg_path
            && let Err(e) = config::save(p, &cfg, &*creds())
        {
            log::warn!("could not save migrated settings: {e}");
        }
    }

    // A room saved as a pasted link (before the fix for #381's review) held
    // its grant in the clear: keep the code, move the grant to its wrapped
    // field, and rewrite the file.
    if let Some(input) = parse_room_input(&cfg.room)
        && input.grant.is_some()
    {
        store_room_choice(&mut cfg, &input);
        log::info!("moved a stored room link's grant into the credential store");
        if let Some(p) = &cfg_path
            && let Err(e) = config::save(p, &cfg, &*creds())
        {
            log::warn!("could not save the room settings: {e}");
        }
    }

    // docs/68 D3: a cold start for a viewer link opens the browser and exits
    // without showing a window.
    if let Some(url) = cold_viewer_url(&launch.request, &cfg) {
        log::info!("a viewer link at launch: opening the browser");
        open_in_browser(&url);
        return;
    }

    let shell = Rc::new(RefCell::new(build_shell(
        platform,
        cfg,
        cfg_path,
        log_path,
        install_target,
    )));
    if let Some(note) = &launch.note {
        log::warn!("{note}");
    }
    {
        let mut sh = shell.borrow_mut();
        sh.inbox = launch.inbox;
        if launch.link_in_inbox {
            sh.cold_until = Some(std::time::Instant::now() + COLD_LINK_WINDOW);
        }
    }

    let ui = MainWindow::new().expect("create window");
    ui.set_app_version(format!("v{}", version::display()).into());
    seed_settings(&ui, &shell.borrow().cfg);
    refresh_captions(&ui, &shell.borrow().cfg);
    {
        let sh = shell.borrow();
        let cfg = &sh.cfg;
        // docs/60 D12, docs/64 D11: still marked live at launch means the
        // app died live — it opens on Paused, with the code to resume.
        let crashed = cfg.was_live && !cfg.last_broadcast_id.is_empty();
        if crashed {
            log::info!("the last broadcast did not end in the app; offering to resume it");
            ui.set_resume_code(cfg.last_broadcast_id.clone().into());
            ui.set_code(cfg.last_broadcast_id.clone().into());
            ui.set_code_chars(code_chars(&cfg.last_broadcast_id));
            ui.set_join_link(
                gawk_engine::join_link(
                    &cfg.resolve_app_url(),
                    &cfg.last_broadcast_id,
                    &cfg.resolve_relay_url(),
                )
                .into(),
            );
            ui.set_crash_resume(true);
            ui.set_paused(true);
            if !cfg.room.is_empty() {
                ui.set_room_pending_detail("Rejoins when you resume".into());
            }
        }
    }
    shell.borrow_mut().platform.init_window(&ui);
    apply_default_source(&ui, &shell.borrow().cfg);

    wire_callbacks(&ui, &shell);
    wire_platform(&ui, &shell);
    start_update_check(&ui, &mut shell.borrow_mut());
    // docs/68 D6: the launch's own link, after the settings and the
    // crash-resume offer are in place. Nothing to raise: the window is
    // about to show.
    if let Request::Open(raw) = launch.request {
        open_link(&ui, &shell, raw, None);
    }

    // One timer drains the message channel and, while broadcasting, ticks
    // stats/thumbnail/hints at 1 Hz. Idle cost: an empty channel poll.
    let timer = slint::Timer::default();
    {
        let ui_weak = ui.as_weak();
        let shell = shell.clone();
        timer.start(
            slint::TimerMode::Repeated,
            std::time::Duration::from_millis(250),
            move || {
                if let Some(ui) = ui_weak.upgrade() {
                    pump_messages(&ui, &shell);
                    let restart = {
                        let mut sh = shell.borrow_mut();
                        let sh = &mut *sh;
                        sh.platform.tick(&ui, sh.media.as_deref());
                        // Taken only once live: a pick during Starting
                        // waits for Live, and one mid-restart queues
                        // behind it (restart_again).
                        sh.state == UiState::Live && sh.platform.take_restart_request()
                    };
                    // The platform's own picker chose a new source while
                    // live (Linux's portal): switch to it (docs/64 D12).
                    if restart {
                        restart_media(&ui, &shell);
                    }
                    tick(&ui, &shell);
                    fit_tick(&ui, &shell);
                }
            },
        );
    }

    // docs/66 D10, D13: the window opens at your size, and the first turn of
    // the event loop fits it to the screen rather than waiting a tick.
    let (w, h) = shell.borrow().fit.launch_size();
    if (w, h) != fit::DEFAULT_SIZE {
        ui.window().set_size(slint::LogicalSize::new(w, h));
    }
    // docs/66 D18: and where you left it, while that is still on a screen.
    if let Some(saved) = shell.borrow().cfg.window_position {
        shell.borrow().platform.place_window(&ui, saved, w);
    }
    {
        let ui_weak = ui.as_weak();
        let shell = shell.clone();
        slint::Timer::single_shot(std::time::Duration::ZERO, move || {
            if let Some(ui) = ui_weak.upgrade() {
                fit_tick(&ui, &shell);
            }
        });
    }

    ui.run().expect("run event loop");
    save_window(&shell);
    // ⌘Q (macOS) ends the event loop without the close dialog: never leave
    // a capture or a publisher session behind the window.
    shutdown_now(&shell);
}

/// Window fit (R64, docs/66 D8–D16): one look at the window and the main
/// page, the move that follows if any, and your size saved once it settles.
fn fit_tick(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let window = ui.window();
    let size = window.size().to_logical(window.scale_factor());
    let mut sh = shell.borrow_mut();
    let placement = sh.platform.placement(ui);
    let seen = fit::Observed {
        size: (size.width, size.height),
        main_page: ui.get_page() == 0,
        state: (ui.get_busy() || ui.get_paused(), ui.get_room_active()),
        needs: fit::Needs {
            min: ui.get_page_needs_min(),
            full: ui.get_page_needs(),
        },
        placement,
        arranged: window.is_maximized() || window.is_fullscreen() || window.is_minimized(),
        now: std::time::Instant::now(),
    };
    let mv = sh.fit.step(&seen);
    if let Some((w, h)) = sh.fit.take_save(seen.now) {
        store_window_size(&mut sh, w, h);
    }
    let pos = sh.platform.window_position(ui);
    sh.position.observe(pos, seen.now);
    if let Some(pos) = sh.position.take_save(seen.now) {
        store_window_position(&mut sh, pos);
    }
    drop(sh);
    let Some(mv) = mv else {
        return;
    };
    log::info!(
        "window fit ({:?}): {} -> {} px{}",
        mv.reason,
        size.height.round(),
        mv.client_h.round(),
        mv.y.map(|y| format!(", top to {}", y.round()))
            .unwrap_or_default()
    );
    window.set_size(slint::LogicalSize::new(size.width, mv.client_h));
    if let (Some(y), Some(p)) = (mv.y, placement) {
        window.set_position(slint::LogicalPosition::new(p.frame.x, y));
    }
}

/// Your size and position, as they stand at quit, if a manual resize or a
/// move hasn't been saved yet.
fn save_window(shell: &Rc<RefCell<Shell>>) {
    let mut sh = shell.borrow_mut();
    let due = std::time::Instant::now() + fit::SAVE_DELAY;
    if let Some((w, h)) = sh.fit.take_save(due) {
        store_window_size(&mut sh, w, h);
    }
    if let Some(pos) = sh.position.take_save(due) {
        store_window_position(&mut sh, pos);
    }
}

fn store_window_position(sh: &mut Shell, pos: (i32, i32)) {
    if sh.cfg.window_position != Some(pos) {
        sh.cfg.window_position = Some(pos);
        save_config(sh);
    }
}

fn store_window_size(sh: &mut Shell, w: u32, h: u32) {
    if (sh.cfg.window_width, sh.cfg.window_height) != (w, h) {
        sh.cfg.window_width = w;
        sh.cfg.window_height = h;
        save_config(sh);
    }
}

/// Stops the session (bounded) and the media, for a quit.
fn shutdown_now(shell: &Rc<RefCell<Shell>>) {
    let session = shell.borrow_mut().session.take();
    if let Some(session) = session {
        {
            let sh = shell.borrow();
            let _ = sh.rt.block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(3), session.stop()).await
            });
        }
        // Stopped by the app, so not a crash: no resume question at the
        // next launch (docs/60 D12).
        let mut sh = shell.borrow_mut();
        sh.cfg.was_live = false;
        save_config(&mut sh);
    }
    if let Some(m) = shell.borrow_mut().media.take() {
        m.shutdown();
    }
}

pub(crate) fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// A code as its characters, for the six boxes.
fn code_chars(code: &str) -> ModelRc<SharedString> {
    let chars: Vec<SharedString> = code.chars().map(|c| c.to_string().into()).collect();
    ModelRc::new(VecModel::from(chars))
}

fn save_config(shell: &mut Shell) {
    if let Some(path) = shell.cfg_path.clone()
        && let Err(e) = config::save(&path, &shell.cfg, &*creds())
    {
        log::warn!("could not save settings: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // docs/22 finding 9: the token stream can beat the announce. On a mint
    // the persisted id is still the PREVIOUS broadcast's until the announce,
    // so an early token must be held, never persisted against the old id.
    #[test]
    fn a_token_that_beats_the_announce_is_held_for_it() {
        let mut latch = IdentityLatch::new();
        latch.on_start(false); // mint: no id yet
        assert_eq!(latch.on_token("aa11".into()), None, "must not persist yet");
        assert_eq!(
            latch.on_announce(),
            Some("aa11".into()),
            "the announce releases the held token"
        );
        // After the announce, later tokens (mid-session re-mints) persist
        // immediately — the id on disk is now this session's.
        assert_eq!(latch.on_token("bb22".into()), Some("bb22".into()));
    }

    #[test]
    fn announce_then_token_persists_immediately() {
        let mut latch = IdentityLatch::new();
        latch.on_start(false);
        assert_eq!(latch.on_announce(), None);
        assert_eq!(latch.on_token("aa11".into()), Some("aa11".into()));
    }

    #[test]
    fn a_resume_start_reclaims_a_known_id_so_tokens_persist_immediately() {
        let mut latch = IdentityLatch::new();
        latch.on_start(true); // resume: the id on disk IS this session's
        assert_eq!(latch.on_token("aa11".into()), Some("aa11".into()));
    }

    #[test]
    fn a_new_start_clears_any_stale_held_token() {
        let mut latch = IdentityLatch::new();
        latch.on_start(false);
        assert_eq!(latch.on_token("aa11".into()), None);
        // The session dies before its announce; a new mint starts.
        latch.on_start(false);
        assert_eq!(
            latch.on_announce(),
            None,
            "the dead session's token must not attach to the new announce"
        );
    }
}
