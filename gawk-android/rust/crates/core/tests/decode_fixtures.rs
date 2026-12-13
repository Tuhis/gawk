//! G7's "Rust tests on recorded streams", on Android (docs/99 D22): the
//! viewer's three committed fixtures (H.264, VP8, VP9 — the same files the
//! host tests decode with libvpx) through `decode::mediacodec`, the
//! decoder the Android player uses, on the device's or emulator's own
//! MediaCodec decoders. Built with `cargo ndk … test --no-run`, pushed and
//! run over adb by android.yml (`scripts/decode-fixtures.sh`); it doesn't
//! compile for any other target.
//!
//! Frames are decoded into an `AImageReader`'s surface, which a thread
//! drains, so every frame has somewhere to go and its size can be read off
//! the image (CLAUDE.md: trust the frame).

#![cfg(target_os = "android")]

use gawk_encode::mediacodec::Window;
use gawk_viewer::decode::h264::H264Stream;
use gawk_viewer::decode::mediacodec::{MediaCodecDecoder, Queued, mime};
use gawk_viewer::output::aaudio::monotonic_ns;
use ndk_sys as ffi;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const H264: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../gawk-rust-core/crates/viewer/tests/fixtures/h264-320x240.h264"
));
const VP8: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../gawk-rust-core/crates/viewer/tests/fixtures/vp8-320x240.ivf"
));
const VP9: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../gawk-rust-core/crates/viewer/tests/fixtures/vp9-320x240.ivf"
));
const VP9_PORTRAIT: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../gawk-rust-core/crates/viewer/tests/fixtures/vp9-240x320.ivf"
));

/// An IVF file's frames (the fixtures' container: see the viewer's
/// `tests/decode_fixtures.rs`).
fn ivf_frames(b: &[u8]) -> Vec<&[u8]> {
    assert_eq!(&b[0..4], b"DKIF");
    let mut out = Vec::new();
    let mut off = usize::from(u16::from_le_bytes([b[6], b[7]]));
    while off + 12 <= b.len() {
        let size = u32::from_le_bytes(b[off..off + 4].try_into().unwrap()) as usize;
        off += 12;
        out.push(&b[off..off + size]);
        off += size;
    }
    out
}

/// The H.264 fixture's access units, split at its AUDs.
fn access_units(stream: &[u8]) -> Vec<&[u8]> {
    let mut starts: Vec<usize> = (0..stream.len().saturating_sub(4))
        .filter(|&i| stream[i..i + 4] == [0, 0, 0, 1] && stream[i + 4] & 0x1f == 9)
        .collect();
    starts.push(stream.len());
    starts.windows(2).map(|w| &stream[w[0]..w[1]]).collect()
}

/// An image reader whose surface the decoder renders to, drained on a
/// thread that keeps the last image's size.
struct Sink {
    reader: *mut ffi::AImageReader,
    window: Window,
    size: Arc<Mutex<Option<(i32, i32)>>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

struct ReaderPtr(*mut ffi::AImageReader);
unsafe impl Send for ReaderPtr {}

impl Sink {
    fn new(w: i32, h: i32) -> Self {
        let mut reader = std::ptr::null_mut();
        let mut window = std::ptr::null_mut();
        // SAFETY: valid out-pointers; the window belongs to the reader, so
        // it gains a reference of its own for `Window`.
        let window = unsafe {
            // AIMAGE_FORMAT_PRIVATE: whatever the decoder renders.
            assert_eq!(ffi::AImageReader_new(w, h, 0x22, 4, &mut reader).0, 0);
            assert_eq!(ffi::AImageReader_getWindow(reader, &mut window).0, 0);
            ffi::ANativeWindow_acquire(window);
            Window::from_owned(window).unwrap()
        };
        let (size, stop) = (Arc::new(Mutex::new(None)), Arc::new(AtomicBool::new(false)));
        let r = ReaderPtr(reader);
        let (s, st) = (size.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            let r = r;
            while !st.load(Ordering::Relaxed) {
                let mut image = std::ptr::null_mut();
                // SAFETY: a live reader; each acquired image is read and deleted.
                unsafe {
                    if ffi::AImageReader_acquireNextImage(r.0, &mut image).0 == 0
                        && !image.is_null()
                    {
                        let (mut iw, mut ih) = (0, 0);
                        ffi::AImage_getWidth(image, &mut iw);
                        ffi::AImage_getHeight(image, &mut ih);
                        *s.lock().unwrap() = Some((iw, ih));
                        ffi::AImage_delete(image);
                    } else {
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
            }
        });
        Self {
            reader,
            window,
            size,
            stop,
            thread: Some(thread),
        }
    }
}

impl Drop for Sink {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        // SAFETY: the reader this sink created; nothing reads it any more.
        unsafe { ffi::AImageReader_delete(self.reader) };
    }
}

/// Decodes `frames` (each with its keyframe flag) as `codec`, and returns
/// how many came out and the last image's size.
fn decode(codec: &str, frames: &[(Vec<u8>, bool)], w: i32, h: i32) -> (u64, Option<(i32, i32)>) {
    let sink = Sink::new(w, h);
    let out = Arc::new(AtomicU64::new(0));
    let o = out.clone();
    let mut dec = MediaCodecDecoder::new(
        mime(codec).unwrap(),
        None,
        Box::new(move |_, _| {
            o.fetch_add(1, Ordering::Relaxed);
        }),
    );
    dec.set_window(Some(sink.window.clone()));
    if let Some(e) = dec.take_error() {
        panic!("{codec}: {e}");
    }
    for (i, (data, key)) in frames.iter().enumerate() {
        // Due half a second ahead, so no frame counts as late: an image
        // reader takes a buffer as it is released, whatever its time.
        let q = dec.queue(
            data.clone(),
            *key,
            i as u64 * 33_333,
            monotonic_ns() + 500_000_000,
        );
        assert_ne!(q, Queued::Stuck, "{codec}: frame {i} stuck");
        assert_ne!(q, Queued::Waiting, "{codec}: frame {i} refused");
        std::thread::sleep(Duration::from_millis(10));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    let n = frames.len() as u64;
    while Instant::now() < deadline {
        let c = dec.counters();
        if c.rendered >= n {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let c = dec.counters();
    if let Some(e) = dec.take_error() {
        panic!("{codec}: {e}");
    }
    std::thread::sleep(Duration::from_millis(200));
    let size = *sink.size.lock().unwrap();
    // The player letterboxes from the decoder's own report of the picture
    // size, so it must match what reached the surface.
    let reported = dec.video_size().map(|(w, h)| (w as i32, h as i32));
    drop(dec);
    assert_eq!(reported, size, "{codec}: the decoder's reported size");
    assert_eq!(c.dropped_late, 0, "{codec}: frames dropped late");
    (c.rendered, size)
}

fn vpx_frames(b: &[u8], vp9: bool) -> Vec<(Vec<u8>, bool)> {
    ivf_frames(b)
        .into_iter()
        .map(|f| {
            // VP8: bit 0 of the frame tag is 0 for a key frame; VP9
            // (profile 0): frame_type, bit 2 of the first byte, is 0.
            let key = if vp9 {
                f[0] & 0x04 == 0
            } else {
                f[0] & 0x01 == 0
            };
            (f.to_vec(), key)
        })
        .collect()
}

#[test]
fn vp8_decodes_every_frame_through_media_codec() {
    let frames = vpx_frames(VP8, false);
    let (out, size) = decode("vp8", &frames, 320, 240);
    assert_eq!(out, frames.len() as u64, "frames out");
    assert_eq!(size, Some((320, 240)));
}

#[test]
fn vp9_decodes_every_frame_through_media_codec() {
    let frames = vpx_frames(VP9, true);
    let (out, size) = decode("vp09.00.10.08", &frames, 320, 240);
    assert_eq!(out, frames.len() as u64, "frames out");
    assert_eq!(size, Some((320, 240)));
}

#[test]
fn a_portrait_vp9_stream_reports_its_own_size() {
    let frames = vpx_frames(VP9_PORTRAIT, true);
    let (out, size) = decode("vp09.00.10.08", &frames, 240, 320);
    assert_eq!(out, frames.len() as u64);
    assert_eq!(size, Some((240, 320)));
}

#[test]
fn h264_annex_b_decodes_every_access_unit_through_media_codec() {
    let aus = access_units(H264);
    assert_eq!(aus.len(), 30);
    // The native broadcasters' DecoderConfig: the codec from the SPS, empty
    // extradata, the parameter sets in band (what `VideoOut` feeds).
    let codec = gawk_encode::h264::parse_codec_string(aus[0]).unwrap();
    let mut stream = H264Stream::new(&codec, &[]).unwrap();
    let frames: Vec<(Vec<u8>, bool)> = aus
        .iter()
        .map(|au| {
            (
                stream.annex_b_sample(au).unwrap().data,
                gawk_encode::h264::has_idr(au),
            )
        })
        .collect();
    assert!(frames[0].1, "the clip opens on an IDR");
    let (out, size) = decode(&codec, &frames, 320, 240);
    assert_eq!(out, frames.len() as u64, "frames out");
    assert_eq!(size, Some((320, 240)));
}

/// A new stream config builds a new decoder for the same player surface
/// while the old one is still alive (the viewer's `VideoOut`), and a
/// surface takes one producer: a second configure fails (-10000 on the
/// emulator) until the old decoder lets the window go, which `VideoOut`
/// does first.
#[test]
fn a_decoder_that_lets_go_of_the_window_frees_it_for_the_next() {
    let frames = vpx_frames(VP8, false);
    let sink = Sink::new(320, 240);
    let mut first = MediaCodecDecoder::new(mime("vp8").unwrap(), None, Box::new(|_, _| {}));
    first.set_window(Some(sink.window.clone()));
    assert!(first.take_error().is_none());

    let mut clash = MediaCodecDecoder::new(mime("vp8").unwrap(), None, Box::new(|_, _| {}));
    clash.set_window(Some(sink.window.clone()));
    assert!(
        clash.take_error().is_some(),
        "a held window refuses a second decoder"
    );
    drop(clash);

    first.set_window(None);
    let mut second = MediaCodecDecoder::new(mime("vp8").unwrap(), None, Box::new(|_, _| {}));
    second.set_window(Some(sink.window.clone()));
    assert_eq!(second.take_error(), None);
    let q = second.queue(frames[0].0.clone(), true, 0, monotonic_ns() + 500_000_000);
    assert_eq!(q, Queued::Accepted);
    drop(first);
}
