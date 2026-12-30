//! The macOS platform for the shared shell (docs/54 D11): the system
//! content picker behind the Share card, the ScreenCaptureKit + VideoToolbox
//! pipeline behind `Media`, plaintext credentials in a mode-0600 file (D12).
//! Settings, rooms, the session lifecycle and stats are the shell's.

use crate::pipeline::{self, Pipeline};
use gawk_capture::fit::encode_size;
use gawk_capture::sck::StreamSettings;
use gawk_capture::sck_picker::{Picked, Picker, PickerEvent};
use gawk_engine::config::{self, Config};
use gawk_engine::lossnotice::NetworkFacts;
use gawk_ui::MainWindow;
use gawk_ui::preview::{PreviewFrame, PreviewSlot, PreviewSource};
use gawk_ui::shell::{Hooks, Media, Platform, Prepared, Shell};
use std::any::Any;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::mpsc;

pub struct Mac {
    picker: Picker,
    picked: Option<Picked>,
    events: mpsc::Receiver<PickerEvent>,
    /// The picker is on screen (see `Picker`: active only while presenting
    /// or live).
    presenting: bool,
    active: bool,
    /// A pick landed while on air with no media — a restart or a resume
    /// building its pipeline, which already took the old pick: the shell
    /// switches the broadcast to it (review of #423).
    restart_requested: bool,
    /// Ready's preview of the pick (docs/65 D3), keyed by `pick_gen`.
    preview: PreviewSlot<u64>,
    /// Bumped on every pick: a new pick is a new preview.
    pick_gen: u64,
    /// The shell wanted a preview on its last ask: the picker stays active
    /// with a pick held, so the indicator does not flicker between ticks.
    preview_wanted: bool,
    /// A pipeline existed at the last tick.
    has_media: bool,
    /// R97 (docs/100 D25): the call share's sound for the next start, or
    /// `None` for an ordinary broadcast.
    call_choice: Option<gawk_ui::sound::Choice>,
}

impl Mac {
    /// On the main thread: the picker is UI.
    pub fn new() -> Self {
        let (tx, events) = mpsc::channel();
        let picker = Picker::new(move |ev| {
            let _ = tx.send(ev);
        });
        Self {
            picker,
            picked: None,
            events,
            presenting: false,
            active: false,
            restart_requested: false,
            preview: PreviewSlot::default(),
            pick_gen: 0,
            preview_wanted: false,
            has_media: false,
            call_choice: None,
        }
    }

    /// "Choose what to share…" / "Change…": re-picking while live targets
    /// the running stream (D4).
    pub fn choose(&mut self, media: Option<&dyn Media>) {
        self.presenting = true;
        match live_capture(media) {
            Some(capture) => self.picker.present_for(capture),
            None => self.picker.present(),
        }
        self.active = true;
    }

    fn previewing(&self) -> bool {
        self.preview_wanted && self.picked.is_some()
    }

    fn set_active(&mut self, active: bool) {
        if self.active != active {
            self.picker.set_active(active);
            self.active = active;
        }
    }
}

fn live_capture(media: Option<&dyn Media>) -> Option<&gawk_capture::sck::Capture> {
    media?
        .as_any()
        .downcast_ref::<Pipeline>()
        .and_then(|p| p.capture())
}

/// The picked content fitted into the rung box, never upscaled (docs/54 D9).
fn stream_settings(cfg: &Config, picked: &Picked) -> StreamSettings {
    let (box_w, box_h, fps, _) = cfg.resolve_rung();
    let (width, height) = encode_size(picked.width, picked.height, box_w, box_h);
    StreamSettings { width, height, fps }
}

impl Platform for Mac {
    fn hooks(&self) -> Hooks {
        Hooks {
            notify: crate::notify::notify,
            creds,
        }
    }

    fn notices(&self) -> &'static str {
        include_str!("../../../THIRD-PARTY-NOTICES-macos.md")
    }

    fn init_window(&mut self, ui: &MainWindow) {
        ui.set_system_picker(true);
        ui.set_native_menu(true);
        // Consolas is Windows-only; Menlo ships with every macOS.
        ui.set_mono_font("Menlo".into());
    }

    /// Window fit (R64, docs/66 D15): the window's frame and its screen's
    /// visible frame, without the menu bar and the Dock.
    fn placement(&self, ui: &MainWindow) -> Option<gawk_ui::fit::Placement> {
        crate::place::placement(ui)
    }

    /// The client area's top-left, in points (docs/66 D18).
    fn window_position(&self, ui: &MainWindow) -> Option<(i32, i32)> {
        crate::place::window_position(ui)
    }

    fn place_window(&self, ui: &MainWindow, saved: (i32, i32), width: f32) {
        crate::place::place_window(ui, saved, width);
    }

    /// A link or a second launch of the bundle (R66, docs/68 D6): out of
    /// the Dock if minimized, shown, and the app activated — a window only
    /// ordered front stays behind the app that was active.
    fn raise_window(&mut self, ui: &MainWindow, _activation: Option<String>) {
        use slint::ComponentHandle;
        ui.window().set_minimized(false);
        let _ = ui.show();
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            objc2_app_kit::NSApplication::sharedApplication(mtm).activate();
        }
    }

    fn prepare_start(&mut self, _ui: &MainWindow, cfg: &Config) -> Result<Prepared, String> {
        let Some(picked) = self.picked.clone() else {
            return Err("Choose what to share first.".into());
        };
        // This start takes the latest pick: any switch asked for is done.
        self.restart_requested = false;
        let (_, _, _, bps) = cfg.resolve_rung();
        let params = pipeline::Params {
            stream: stream_settings(cfg, &picked),
            picked,
            peak_bitrate_bps: bps,
            last_good_encoder: (!cfg.last_good_encoder.is_empty())
                .then(|| cfg.last_good_encoder.clone()),
            audio: !cfg.disable_audio,
            // R97 D25: a call share's "No audio" still opens the stream's
            // audio, muted, so the sheet can turn it on while live.
            muted: self.call_choice == Some(gawk_ui::sound::Choice::NoAudio),
        };
        let capture_mode = params.picked.style.capture_mode();
        Ok(Prepared {
            capture_mode,
            source: params.picked.summary.clone(),
            source_is_window: capture_mode == "app",
            build: Box::new(move |env| {
                Pipeline::build(params, env).map(|p| Box::new(p) as Box<dyn Media>)
            }),
        })
    }

    fn tick(&mut self, ui: &MainWindow, media: Option<&dyn Media>) {
        while let Ok(ev) = self.events.try_recv() {
            self.presenting = false;
            match ev {
                PickerEvent::Picked(picked) => {
                    log::info!("picked {picked:?}");
                    ui.set_share_summary(picked.summary.clone().into());
                    ui.set_share_mode_label(
                        picked
                            .style
                            .audio_scope()
                            .label(picked.app.as_deref())
                            .into(),
                    );
                    ui.set_error_text("".into());
                    if let Some(p) = media.and_then(|m| m.as_any().downcast_ref::<Pipeline>()) {
                        // Live: the running capture switches in place
                        // (D4), so Live's Sharing row names the new pick.
                        p.repick(&picked);
                        ui.set_sharing_title(picked.summary.clone().into());
                        ui.set_sharing_window(picked.style.capture_mode() == "app");
                        ui.set_sharing_detail(
                            if picked.style.capture_mode() == "app" {
                                "Window"
                            } else {
                                "Display"
                            }
                            .into(),
                        );
                    } else if gawk_ui::shell::on_air(ui) {
                        // On air with no media: a restart or a resume is
                        // building on the old pick. Switch to this one once
                        // it is up (review of #423).
                        self.restart_requested = true;
                    }
                    self.picked = Some(picked);
                    self.pick_gen += 1;
                }
                PickerEvent::Cancelled => {}
                PickerEvent::Failed(text) => ui.set_error_text(text.into()),
            }
        }
        // "Use whole-system audio" (D6): a re-pick in display mode.
        if let Some(p) = media.and_then(|m| m.as_any().downcast_ref::<Pipeline>())
            && p.take_system_audio_request()
            && let Some(capture) = p.capture()
        {
            self.presenting = true;
            self.picker.present_display_for(capture);
        }
        // Active only while on screen, live or previewing a pick, so an app
        // with nothing picked never shows the system's screen-sharing
        // indicator (docs/65 OD1); live, the menu-bar control can re-pick
        // too (D4).
        self.has_media = media.is_some();
        self.set_active(self.presenting || self.has_media || self.previewing());
    }

    fn preview(&mut self, _ui: &MainWindow, wanted: bool) -> PreviewFrame {
        self.preview_wanted = wanted;
        let want = (wanted && self.picked.is_some()).then_some(self.pick_gen);
        if want.is_some() {
            self.set_active(true);
        }
        let picked = self.picked.clone();
        let frame = self.preview.update(want, |_| {
            let picked = picked.as_ref().ok_or("nothing picked")?;
            crate::preview::Preview::start(picked).map(|p| Box::new(p) as Box<dyn PreviewSource>)
        });
        self.set_active(self.presenting || self.has_media || self.previewing());
        frame
    }

    fn network_facts(&mut self, relay: std::net::SocketAddr) -> Option<NetworkFacts> {
        crate::network::probe(relay)
    }

    fn take_restart_request(&mut self) -> bool {
        std::mem::take(&mut self.restart_requested)
    }

    /// macOS keeps its pick across broadcasts (the Share card still shows
    /// it); only a switch still asked for is dropped with the broadcast.
    fn broadcast_ended(&mut self, _ui: &MainWindow) {
        self.restart_requested = false;
    }

    /// R97 (docs/100 D25): a window or app share is its app's sound (the
    /// filter scopes it, D6); a display is everyone's.
    fn sound_pick(&mut self, _ui: &MainWindow) -> Option<gawk_ui::sound::Pick> {
        self.picked
            .as_ref()
            .map(|p| sound_pick(p.style, p.app.as_deref()))
    }

    /// macOS can't leave the browser out yet. A display filter that
    /// excludes the browsers' bundle IDs would also take their windows out
    /// of the picture, and building one needs `SCShareableContent`, the
    /// Screen Recording grant the system picker exists to avoid (docs/54
    /// G8). Until AJ14 settles it, a display falls back to Everything with
    /// the warning (§6), and a window can't send everything without a
    /// display re-pick (D6).
    fn sound_support(&mut self) -> gawk_ui::sound::Support {
        gawk_ui::sound::Support {
            except_browser: false,
            window_everything: false,
        }
    }

    fn call_sound(&mut self, choice: Option<gawk_ui::sound::Choice>) {
        self.call_choice = choice;
    }

    fn as_any_mut(&mut self) -> &mut dyn Any {
        self
    }
}

/// A pick as a call share's sound sees it: a window or app share names its
/// app, a display is a screen.
fn sound_pick(
    style: gawk_capture::sck_policy::ShareStyle,
    app: Option<&str>,
) -> gawk_ui::sound::Pick {
    match style.audio_scope() {
        gawk_capture::sck_policy::AudioScope::ThisApp => gawk_ui::sound::Pick::Window {
            app: app
                .map(str::trim)
                .filter(|a| !a.is_empty())
                .map(str::to_owned),
        },
        gawk_capture::sck_policy::AudioScope::WholeSystem => gawk_ui::sound::Pick::Screen,
    }
}

/// The "choose content" callback, wired once the window exists.
pub fn wire(ui: &MainWindow, shell: &Rc<RefCell<Shell>>) {
    let shell = shell.clone();
    ui.on_choose_content(move || {
        let mut sh = shell.borrow_mut();
        let (mac, media) = sh.platform_and_media::<Mac>();
        mac.choose(media);
    });
}

/// docs/54 D12: macOS is Unix, so the Linux rule applies — plaintext in a
/// mode-0600 file, no Keychain (a Keychain ACL is bound to the signing
/// identity, so every dev build would prompt).
fn creds() -> Box<dyn config::Credentials> {
    Box::new(config::Plaintext)
}

#[cfg(test)]
mod tests {
    use super::sound_pick;
    use gawk_capture::sck_policy::ShareStyle;
    use gawk_ui::sound::Pick;

    // R97 (docs/100 D25): a window or app share is its app's sound, named;
    // a display is a screen.
    #[test]
    fn a_pick_is_a_window_with_its_app_or_a_screen() {
        assert_eq!(
            sound_pick(ShareStyle::Window, Some("Rocket League")),
            Pick::Window {
                app: Some("Rocket League".into())
            }
        );
        assert_eq!(
            sound_pick(ShareStyle::Application, Some(" ")),
            Pick::Window { app: None }
        );
        assert_eq!(
            sound_pick(ShareStyle::Display, Some("Safari")),
            Pick::Screen
        );
    }
}
