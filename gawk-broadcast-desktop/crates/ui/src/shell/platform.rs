//! The two seams a platform plugs in through: [`Platform`] and [`Media`],
//! with what the shell hands them.

use super::*;

/// A downscaled RGBA thumbnail: width, height, pixels.
pub type Thumb = (u32, u32, Vec<u8>);

/// What the shell shows about a built pipeline.
#[derive(Clone, Debug)]
pub struct MediaInfo {
    /// The encoder family for the header line: "Media Foundation",
    /// "VideoToolbox".
    pub family: &'static str,
    /// The accepted encoder's stable id — the last-good cache key (D9).
    pub encoder: String,
    pub codec: String,
    pub capture_path: String,
    /// The ACTUAL encode dimensions — the configured rung box fitted to
    /// the source aspect (D11 amendment), not the box itself.
    pub width: u32,
    pub height: u32,
    /// Whether the "what viewers see" thumbnail card shows.
    pub show_thumbnail: bool,
}

/// A running media pipeline, as the shell drives it. Every method is one
/// the Windows shell used to call on its pipeline directly.
pub trait Media: Send {
    fn info(&self) -> &MediaInfo;
    /// Resume re-prime (docs/38 D5): the next frame carries an IDR.
    fn force_idr(&self);
    fn take_thumbnail(&self) -> Option<Thumb>;
    fn capture_fps(&self) -> Option<f64>;
    /// "off" | "unavailable" | "active" | "error"
    fn audio_state(&self) -> String;
    fn audio_level(&self) -> f32;
    fn audio_silence_hint(&self) -> bool;
    /// The one-click switch from per-app to whole-system audio.
    fn switch_audio_to_system(&self);
    /// R97 (docs/100 D25): a call share's "Whose audio?" while live —
    /// switches only the audio lane, as [`Media::switch_audio_to_system`]
    /// does. The default handles Everything that way and logs the rest.
    fn switch_sound(&self, choice: &crate::sound::Choice) {
        match choice {
            crate::sound::Choice::Everything => self.switch_audio_to_system(),
            other => log::warn!("this platform cannot switch its sound to {other:?} while live"),
        }
    }
    /// Whether the shared window is minimized (the GUI hint).
    fn minimized(&self) -> bool;
    /// The capture mode now ("app" | "screen"), when the pipeline can change
    /// it mid-broadcast — macOS re-picks a display for whole-system audio
    /// (docs/54 D6). `None` keeps the mode Start resolved.
    fn capture_mode(&self) -> Option<&'static str> {
        None
    }
    /// Linux (docs/58 D6/D14): completed mid-session capture rebuilds.
    fn capture_restarts(&self) -> u64 {
        0
    }
    /// Linux: what the portal returned, "screen" | "window".
    fn share_mode(&self) -> Option<&'static str> {
        None
    }
    /// Linux: the binary whose audio is captured, when one application's is.
    fn audio_app(&self) -> Option<String> {
        None
    }
    /// Linux: the system-audio cascade's winner, to cache as
    /// `lastGoodAudioSource` and re-verify first next time (docs/58 D7).
    fn audio_source_to_cache(&self) -> Option<String> {
        None
    }
    /// A pump died; the broadcast should end with this message.
    fn take_failure(&self) -> Option<String>;
    /// Tears the media down in dependency order. No zombie capture.
    fn shutdown(self: Box<Self>);
    /// Tears the media down like [`Media::shutdown`], but hands back what the
    /// platform needs to capture the same source again — Linux's portal
    /// grant — for a pause or a quick restart (docs/64 D8, D9). The platform
    /// gets it back through [`Platform::source_returned`]. `None`: nothing
    /// to keep (the platform's own selection is still there).
    fn shutdown_keep_source(self: Box<Self>) -> Option<Box<dyn Any + Send>> {
        self.shutdown();
        None
    }
    fn as_any(&self) -> &dyn Any;
}

/// What a pipeline builder gets on the start thread.
pub struct MediaEnv {
    pub sender: Arc<Sender>,
    pub clock: Arc<dyn Clock>,
    pub rt: tokio::runtime::Handle,
}

/// Builds the pipeline, off the GUI thread (trial encodes run here).
pub type MediaBuilder = Box<dyn FnOnce(MediaEnv) -> Result<Box<dyn Media>, StartFailure> + Send>;

/// A start the platform has resolved: what is being shared, and how to
/// build the media for it.
pub struct Prepared {
    /// "app" | "screen" — diagnostics and the audio line.
    pub capture_mode: &'static str,
    /// What is shared, as Live's Sharing row names it: a window's title, a
    /// display's label, the picker's summary (docs/64 D7).
    pub source: String,
    /// The source is one window (the row's icon).
    pub source_is_window: bool,
    pub build: MediaBuilder,
}

/// Stateless platform services, reachable from code that holds no shell.
#[derive(Clone, Copy)]
pub struct Hooks {
    pub notify: fn(&str, &str, bool),
    pub creds: fn() -> Box<dyn config::Credentials>,
}

pub(super) static HOOKS: OnceLock<Hooks> = OnceLock::new();

pub(super) fn hooks() -> Hooks {
    *HOOKS
        .get()
        .expect("shell::run installs the platform hooks first")
}

/// What a platform supplies to the shared shell.
pub trait Platform: 'static {
    fn hooks(&self) -> Hooks;
    /// This distribution's generated third-party notices, embedded with
    /// `include_str!` (R72, docs/74 D2): the shell picks the file the way it
    /// picks its identity, never the target OS. Settings shows them.
    fn notices(&self) -> &'static str;
    /// After the logger is up: platform facts worth a debug.log line.
    fn launch_log(&self) {}
    /// Before the window shows: the platform's card and initial picker.
    fn init_window(&mut self, ui: &MainWindow);
    /// Start was pressed: resolve what to share, or say why not (the
    /// error card's text). Runs on the GUI thread before the dial, so a
    /// missing selection is an instant, local error.
    fn prepare_start(&mut self, ui: &MainWindow, cfg: &Config) -> Result<Prepared, String>;
    /// Every UI tick (250 ms), for platform events that arrive off-thread.
    fn tick(&mut self, _ui: &MainWindow, _media: Option<&dyn Media>) {}
    /// 1 Hz while live: what carries the broadcast to `relay` (docs/57 D7).
    /// `None` — the default — keeps the "dropping some video" line off.
    fn network_facts(&mut self, _relay: std::net::SocketAddr) -> Option<NetworkFacts> {
        None
    }
    /// After a successful `prepare_start`: what this start decided that the
    /// config should remember (Linux: the whose-audio choice, docs/39 D5).
    /// Returns true when it changed anything; the shell then saves.
    fn remember(&mut self, _cfg: &mut Config) -> bool {
        false
    }
    /// A pause or a quick restart shut the media down and handed its source
    /// back ([`Media::shutdown_keep_source`]): keep it for the next
    /// `prepare_start`, unless a newer pick already replaced it.
    fn source_returned(&mut self, _ui: &MainWindow, _source: Box<dyn Any + Send>) {}
    /// The platform's own picker chose a new source while live and wants the
    /// broadcast to switch to it: true once per request, and the shell does
    /// a quick restart on the same code (docs/64 D12).
    fn take_restart_request(&mut self) -> bool {
        false
    }
    /// R97 (docs/100 D25): what a call share's sound follows — the source
    /// chosen now, on the ready screen. The default reads Windows' in-app
    /// picker (a window, with its app's name, or a screen); the system
    /// picker platforms answer from their own pick.
    fn sound_pick(&mut self, ui: &MainWindow) -> Option<crate::sound::Pick> {
        picker_sound_pick(ui)
    }
    /// Whether this platform can leave the browser out of whole-system
    /// audio. The default can't: a screen then falls back to Everything,
    /// with the warning.
    fn sound_support(&mut self) -> crate::sound::Support {
        crate::sound::Support::default()
    }
    /// The apps playing sound, for a window whose app nobody knows (Linux).
    fn sound_apps(&self) -> Vec<crate::sound::Listed> {
        Vec::new()
    }
    /// A note under the sheet: Windows' "Firefox is still heard: only one
    /// browser can be left out." Asked every tick on the ready screen of a
    /// call share; empty by default.
    fn sound_note(&mut self) -> String {
        String::new()
    }
    /// Right before [`Platform::prepare_start`]: the call share's sound
    /// choice, or `None` for an ordinary broadcast, which keeps today's
    /// rules.
    fn call_sound(&mut self, _choice: Option<crate::sound::Choice>) {}
    /// The broadcast is over (End, a failure, a quit): let go of anything
    /// held for it. Ending from Paused finds no media to shut down, so a
    /// source handed back at the pause ([`Platform::source_returned`]) is
    /// released here — Linux's portal grant and its sharing indicator.
    fn broadcast_ended(&mut self, _ui: &MainWindow) {}
    /// The Ready page's source preview (docs/65 D4, D7), asked every tick:
    /// `wanted` while the window is idle on the main page and not minimized,
    /// and false before every `prepare_start` (D5). The platform runs a
    /// capture-only preview exactly while it is wanted and something is
    /// chosen — its [`crate::preview::PreviewSlot`] does the bookkeeping. The default: none.
    fn preview(&mut self, _ui: &MainWindow, _wanted: bool) -> PreviewFrame {
        PreviewFrame::Hidden
    }
    /// Where the window and the screen's work area are, for window fit
    /// (R64, docs/66 D15). `None` — the default — leaves the window's size
    /// to the user.
    fn placement(&self, _ui: &MainWindow) -> Option<fit::Placement> {
        None
    }
    /// Where the window would restore to — its frame's top-left, in the
    /// platform's own units — even while maximized, snapped or minimized,
    /// so the next launch can open there (docs/66 D18). `None` — the
    /// default — remembers nothing.
    fn window_position(&self, _ui: &MainWindow) -> Option<(i32, i32)> {
        None
    }
    /// Before the window shows: open it at `saved`, a
    /// [`Platform::window_position`] from an earlier launch, if that is
    /// still on a screen ([`fit::launch_position`]); `width` is the
    /// window's logical client width. The default leaves it to the system.
    fn place_window(&self, _ui: &MainWindow, _saved: (i32, i32), _width: f32) {}
    /// Brings the window to the front for a second launch or a link (R66,
    /// docs/68 D6). `activation` is the Wayland activation token the
    /// launcher gave the second launch (D8). The default shows the window
    /// and nothing more.
    fn raise_window(&mut self, ui: &MainWindow, _activation: Option<String>) {
        let _ = ui.show();
    }
    fn as_any_mut(&mut self) -> &mut dyn Any;
}
