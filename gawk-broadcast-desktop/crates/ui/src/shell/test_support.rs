//! Fixtures the shell's tests share across its modules, grouped by kind.

use super::*;
use i_slint_backend_testing::ElementHandle;
use slint::platform::{PointerEventButton, WindowEvent};
use std::time::Duration;

/// The default fleet's server key, which room credentials bind to.
pub(super) const S: &str = "https://api.gawk.ioio.fi:4433";

thread_local! {
    /// What `open_in_browser` was asked to open, in a test.
    pub(super) static OPENED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn opened() -> Vec<String> {
    OPENED.with(|o| o.borrow_mut().drain(..).collect())
}

// --- Links and the shells they land in (R66, docs/68 D3–D7) ---------------

/// A later launch's link, as the instance endpoint delivers it.
pub(super) fn warm(ui: &MainWindow, shell: &Rc<RefCell<Shell>>, link: &str) {
    handle_incoming(
        ui,
        shell,
        Incoming {
            request: Request::Open(Ok(link.into())),
            activation: Some("tok".into()),
        },
    );
}

pub(super) fn friend_cfg() -> Config {
    Config {
        servers: vec![ServerProfile {
            name: "Friend".into(),
            url: "https://relay.friend.example".into(),
            publish_secret: "s".into(),
            cert_hashes: Vec::new(),
        }],
        ..Default::default()
    }
}

pub(super) fn shell_with(cfg: Config) -> (Rc<RefCell<Shell>>, Rc<RefCell<Vec<String>>>) {
    let (shell, _, calls) = counting_shell();
    shell.borrow_mut().cfg = cfg;
    (shell, calls)
}

// --- Clicks, keys and settling the window (R71, docs/73) -----------------

pub(super) const NAME_FIELD: &str = "Your name in the room";

/// Clicks the element labelled `label` (a field: it takes focus).
pub(super) fn click(ui: &MainWindow, label: &str) {
    target(ui, label).mock_single_click(PointerEventButton::Left);
}

pub(super) fn press(ui: &MainWindow, key: slint::platform::Key) {
    let t: SharedString = key.into();
    ui.window()
        .dispatch_event(WindowEvent::KeyPressed { text: t.clone() });
    ui.window()
        .dispatch_event(WindowEvent::KeyReleased { text: t });
}

pub(super) fn settle_ui() {
    i_slint_backend_testing::mock_elapsed_time(Duration::from_millis(16));
}

// --- Pinned servers (R74 PP5, docs/76 §6.1 item 5) ------------------------

pub(super) const H1: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
pub(super) const LAN: &str = "https%3A%2F%2F192.168.1.20%3A4433";

// --- A window, configs, and shells on a counting platform -----------------

/// A MainWindow on Slint's testing backend (no display), per thread.
pub(super) fn window() -> MainWindow {
    i_slint_backend_testing::init_no_event_loop();
    MainWindow::new().unwrap()
}

pub(super) fn cfg_with_two_customs() -> Config {
    Config {
        servers: vec![
            ServerProfile {
                name: DEFAULT_SERVER_NAME.into(),
                url: gawk_engine::defaults::RELAY_URL.into(),
                publish_secret: "default-secret".into(),
                cert_hashes: Vec::new(),
            },
            ServerProfile {
                name: "Juho's homelab".into(),
                url: "https://relay.example:4433".into(),
                publish_secret: "s1".into(),
                cert_hashes: Vec::new(),
            },
            ServerProfile {
                name: "  ".into(), // hand-edited file; the GUI never writes this
                url: "https://other.example:4433".into(),
                publish_secret: String::new(),
                cert_hashes: Vec::new(),
            },
        ],
        ..Default::default()
    }
}

/// A platform that captures nothing and counts the hooks the shell calls.
#[derive(Default)]
pub(super) struct Counting {
    ended: Rc<std::cell::Cell<u32>>,
    /// The preview and start hooks, in call order.
    calls: Rc<RefCell<Vec<String>>>,
}

impl Platform for Counting {
    fn hooks(&self) -> Hooks {
        Hooks {
            notify: |_, _, _| {},
            creds: || Box::new(config::Plaintext),
        }
    }
    fn notices(&self) -> &'static str {
        include_str!("../../../../THIRD-PARTY-NOTICES.md")
    }
    fn init_window(&mut self, _ui: &MainWindow) {}
    fn prepare_start(&mut self, _ui: &MainWindow, _cfg: &Config) -> Result<Prepared, String> {
        self.calls.borrow_mut().push("prepare".into());
        Err("nothing to share in a test".into())
    }
    fn broadcast_ended(&mut self, _ui: &MainWindow) {
        self.ended.set(self.ended.get() + 1);
    }
    fn raise_window(&mut self, _ui: &MainWindow, activation: Option<String>) {
        self.calls
            .borrow_mut()
            .push(format!("raise({})", activation.unwrap_or_default()));
    }
    /// A source is always chosen: a picture whenever one is wanted.
    fn preview(&mut self, _ui: &MainWindow, wanted: bool) -> PreviewFrame {
        self.calls.borrow_mut().push(format!("preview({wanted})"));
        if wanted {
            PreviewFrame::New((2, 1, vec![0; 8]))
        } else {
            PreviewFrame::Hidden
        }
    }
    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

/// A shell with no config file, on a platform that counts its hooks.
pub(super) fn test_shell() -> (Rc<RefCell<Shell>>, Rc<std::cell::Cell<u32>>) {
    let (shell, ended, _) = counting_shell();
    (shell, ended)
}

#[allow(clippy::type_complexity)]
pub(super) fn counting_shell() -> (
    Rc<RefCell<Shell>>,
    Rc<std::cell::Cell<u32>>,
    Rc<RefCell<Vec<String>>>,
) {
    let platform = Counting::default();
    let ended = platform.ended.clone();
    let calls = platform.calls.clone();
    let _ = HOOKS.set(platform.hooks());
    let mut shell = build_shell(Box::new(platform), Config::default(), None, None, None);
    // No relay probe from a test tick.
    shell.probe.in_flight = true;
    (Rc::new(RefCell::new(shell)), ended, calls)
}

// --- Relays for a live session --------------------------------------------

/// A relay where nothing happens: enough for a live session's stats.
pub(super) struct QuietRelay;

impl gawk_engine::relay::RelaySession for QuietRelay {
    fn send_datagram(&self, _: &[u8]) -> Result<(), gawk_engine::relay::SendDatagramError> {
        Ok(())
    }
    fn open_keyframe_stream(
        &self,
    ) -> gawk_engine::relay::BoxFuture<
        '_,
        Result<Box<dyn gawk_engine::relay::KeyframeWriter>, String>,
    > {
        Box::pin(std::future::pending())
    }
    fn accept_uni(
        &self,
    ) -> gawk_engine::relay::BoxFuture<'_, Result<Box<dyn gawk_engine::relay::ServerStream>, String>>
    {
        Box::pin(std::future::pending())
    }
    fn receive_datagram(&self) -> gawk_engine::relay::BoxFuture<'_, Result<Vec<u8>, String>> {
        Box::pin(std::future::pending())
    }
    fn closed(&self) -> gawk_engine::relay::BoxFuture<'_, gawk_engine::relay::SessionClose> {
        Box::pin(std::future::pending())
    }
}

/// A quiet relay that records every close's application code (0 for a
/// plain close).
#[derive(Default)]
pub(super) struct ClosingRelay {
    pub(super) codes: std::sync::Mutex<Vec<u32>>,
}

impl gawk_engine::relay::RelaySession for ClosingRelay {
    fn send_datagram(&self, d: &[u8]) -> Result<(), gawk_engine::relay::SendDatagramError> {
        QuietRelay.send_datagram(d)
    }
    fn open_keyframe_stream(
        &self,
    ) -> gawk_engine::relay::BoxFuture<
        '_,
        Result<Box<dyn gawk_engine::relay::KeyframeWriter>, String>,
    > {
        Box::pin(std::future::pending())
    }
    fn accept_uni(
        &self,
    ) -> gawk_engine::relay::BoxFuture<'_, Result<Box<dyn gawk_engine::relay::ServerStream>, String>>
    {
        Box::pin(std::future::pending())
    }
    fn receive_datagram(&self) -> gawk_engine::relay::BoxFuture<'_, Result<Vec<u8>, String>> {
        Box::pin(std::future::pending())
    }
    fn closed(&self) -> gawk_engine::relay::BoxFuture<'_, gawk_engine::relay::SessionClose> {
        Box::pin(std::future::pending())
    }
    fn close(&self) {
        self.codes.lock().unwrap().push(0);
    }
    fn close_with_code(&self, code: u32) -> gawk_engine::relay::BoxFuture<'_, ()> {
        self.codes.lock().unwrap().push(code);
        Box::pin(async {})
    }
}

/// A live shell on a session over `relay`.
pub(super) fn live_on(relay: Arc<ClosingRelay>) -> (MainWindow, Rc<RefCell<Shell>>) {
    let ui = window();
    let (shell, _) = test_shell();
    wire_callbacks(&ui, &shell);
    let session = {
        let sh = shell.borrow();
        let _rt = sh.rt.enter();
        Session::start_with_session(
            SessionConfig::default(),
            relay,
            Arc::new(MonotonicClock::new()),
        )
        .0
    };
    let mut sh = shell.borrow_mut();
    sh.session = Some(session);
    sh.state = UiState::Live;
    drop(sh);
    (ui, shell)
}

// --- Finding what the window shows ----------------------------------------

pub(super) fn target(ui: &MainWindow, label: &str) -> ElementHandle {
    ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .unwrap_or_else(|| panic!("no element labelled {label:?}"))
}

pub(super) fn shows(ui: &MainWindow, label: &str) -> bool {
    ElementHandle::find_by_accessible_label(ui, label)
        .next()
        .is_some()
}
