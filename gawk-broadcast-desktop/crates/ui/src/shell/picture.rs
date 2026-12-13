//! The preview picture and the thumbnail.

use super::*;

/// An RGBA buffer as a Slint image (thumbnails, window icons).
pub fn rgba_image(w: u32, h: u32, rgba: &[u8]) -> slint::Image {
    let mut buf = slint::SharedPixelBuffer::<slint::Rgba8Pixel>::new(w, h);
    buf.make_mut_bytes().copy_from_slice(rgba);
    slint::Image::from_rgba8(buf)
}

/// The Ready page's preview for this tick (docs/65 D4): wanted while idle
/// on the main page with the window in view.
pub(super) fn update_preview(ui: &MainWindow, sh: &mut Shell) {
    let wanted = sh.state == UiState::Idle && ui.get_page() == 0 && !ui.window().is_minimized();
    show_preview(ui, sh.platform.preview(ui, wanted));
}

pub(super) fn show_preview(ui: &MainWindow, frame: PreviewFrame) {
    match frame {
        PreviewFrame::Hidden => {
            if ui.get_has_preview() {
                // Let the picture go with the card, not at the next one.
                ui.set_preview(slint::Image::default());
                picture_bytes(Picture::Preview, 0);
            }
            ui.set_has_preview(false);
        }
        PreviewFrame::Keep => {}
        PreviewFrame::New((w, h, rgba)) => {
            picture_bytes(Picture::Preview, rgba.len() as u64);
            ui.set_preview(rgba_image(w, h, &rgba));
            ui.set_has_preview(true);
        }
    }
}

/// The two pictures the shell keeps on screen (docs/77 D4).
#[derive(Clone, Copy)]
pub(super) enum Picture {
    Preview,
    Thumbnail,
}

/// Records one picture's pixel bytes and reports the pair as the `preview`
/// memory component.
pub(super) fn picture_bytes(which: Picture, bytes: u64) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static PREVIEW: AtomicU64 = AtomicU64::new(0);
    static THUMBNAIL: AtomicU64 = AtomicU64::new(0);
    match which {
        Picture::Preview => PREVIEW.store(bytes, Ordering::Relaxed),
        Picture::Thumbnail => THUMBNAIL.store(bytes, Ordering::Relaxed),
    }
    gawk_engine::memory::set(
        gawk_engine::memory::Component::Preview,
        PREVIEW.load(Ordering::Relaxed) + THUMBNAIL.load(Ordering::Relaxed),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::shell::test_support::*;

    // docs/65 D2, D4: idle on the main page, the card shows the platform's
    // preview; on any other page none is wanted and the card hides it.
    #[test]
    fn ready_shows_the_preview_only_on_the_main_page() {
        let ui = window();
        let (shell, _, calls) = counting_shell();
        tick(&ui, &shell);
        assert!(ui.get_has_preview());
        assert_eq!(ui.get_preview().size().width, 2);
        ui.set_page(2);
        tick(&ui, &shell);
        assert!(!ui.get_has_preview());
        assert_eq!(*calls.borrow(), ["preview(true)", "preview(false)"]);
    }
}
