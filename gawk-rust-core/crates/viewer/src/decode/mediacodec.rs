//! Android video decode (docs/99 D15, D16): one `AMediaCodec` decoder per
//! stream, for H.264, VP9 and VP8 alike (OD14: no libvpx on Android),
//! decoding straight to the player's `Surface` (an `ANativeWindow`).
//!
//! The codec runs in asynchronous mode through `gawk_encode::mediacodec`'s
//! [`AsyncCodec`]: its callbacks only queue events, and a worker thread per
//! codec makes every codec call (a call from inside a callback deadlocks on
//! the NDK's looper). Frames from the viewer thread wait in a short queue
//! for an input buffer; each decoded frame is released with
//! `releaseOutputBufferAtTime` at its presentation time on
//! `CLOCK_MONOTONIC` — the Android counterpart of the iOS synchronizer
//! presenting on vsync — or dropped unrendered when it is already late
//! (favor dropped frames over stalled playback).
//!
//! Input is what MediaCodec reads: Annex-B for H.264 (the caller converts,
//! `h264::H264Stream::annex_b_sample`), the frame as it came for VP8/VP9.
//!
//! The surface may come and go (D16): without one the codec is released and
//! frames are refused until a surface returns, and a new codec waits for a
//! keyframe. With a codec alive, a new surface is swapped in with
//! `AMediaCodec_setOutputSurface`.

use crate::output::aaudio::monotonic_ns;
use gawk_encode::mediacodec::{AsyncCodec, CodecEvent, CodecHandle, set, set_buffer};
use gawk_encode::mediacodec_policy::Value;
use ndk_sys as ffi;
use std::collections::VecDeque;
use std::ffi::CString;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};

/// Frames waiting for an input buffer before the queue is called stuck:
/// half a second at 60 fps.
const MAX_PENDING: usize = 30;

/// A decoded frame later than this is dropped instead of shown; a frame
/// less late is shown at once. Decoders hold a few frames (the emulator's
/// came out ~170 ms after their time), and dropping every slightly late
/// frame starved the session of `Presented`, so its drop to live — the
/// mechanism for a stream that stays behind (docs/67 D15) — fired again and
/// again on a picture that never showed.
const LATE_NS: i64 = 200_000_000;

/// Frames released per presentation-time entry kept for lookup.
const MAX_TIMES: usize = 64;

pub use super::media_codec_mime as mime;

// The window type is the encoder's (`gawk_encode::mediacodec`): one
// reference-counted handle for the persistent input surface and a player's
// surface alike.
pub use gawk_encode::mediacodec::Window;

struct Frame {
    data: Vec<u8>,
    pts_us: u64,
    keyframe: bool,
    /// When to show it, `CLOCK_MONOTONIC` ns.
    present_ns: i64,
}

/// What [`MediaCodecDecoder::queue`] did with a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Queued {
    Accepted,
    /// Dropped: no surface, or a delta before the keyframe it waits for.
    Waiting,
    /// The decoder isn't taking input: resync at the next keyframe.
    Stuck,
}

/// Counters for the stats sheet.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct DecodeCounters {
    pub queued: u64,
    pub rendered: u64,
    pub dropped_late: u64,
    pub dropped_no_surface: u64,
}

/// What the viewer thread and a codec's worker share.
struct Shared {
    /// Frames waiting for an input buffer.
    pending: Mutex<VecDeque<Frame>>,
    pending_len: AtomicUsize,
    /// A fresh codec or a flush: deltas are refused until a keyframe.
    need_keyframe: AtomicBool,
    counters: Mutex<DecodeCounters>,
    error: Mutex<Option<String>>,
    /// The decoded picture's size, from the codec's output format (its crop
    /// rectangle where it has one): what the player letterboxes to, since
    /// MediaCodec scales a picture to whatever surface it is given.
    size: Mutex<Option<(u32, u32)>>,
    on_rendered: Box<dyn Fn(u64, f64) + Send + Sync>,
}

/// One live codec and its worker.
struct Live {
    codec: AsyncCodec,
    wake: mpsc::Sender<CodecEvent>,
}

/// See the module docs.
pub struct MediaCodecDecoder {
    mime: &'static str,
    /// `csd-0`/`csd-1` (H.264 with known parameter sets), else empty.
    csd: Option<(Vec<u8>, Vec<u8>)>,
    shared: Arc<Shared>,
    live: Option<Live>,
    /// What the codec renders to; `None` while the player has no surface.
    window: Option<Window>,
}

impl MediaCodecDecoder {
    /// A decoder for `mime` (see [`mime`]). `on_rendered` hears each frame's
    /// PTS as it is released to the surface (the session's drop-to-live
    /// input, `Command::Presented`), with the decoder's hold so far: how
    /// long a frame spends between going in and coming out, smoothed
    /// (`Command::RendererHold`). No codec exists until a surface does.
    pub fn new(
        mime: &'static str,
        csd: Option<(Vec<u8>, Vec<u8>)>,
        on_rendered: Box<dyn Fn(u64, f64) + Send + Sync>,
    ) -> Self {
        Self {
            mime,
            csd,
            shared: Arc::new(Shared {
                pending: Mutex::new(VecDeque::new()),
                pending_len: AtomicUsize::new(0),
                need_keyframe: AtomicBool::new(true),
                counters: Mutex::default(),
                error: Mutex::new(None),
                size: Mutex::new(None),
                on_rendered,
            }),
            live: None,
            window: None,
        }
    }

    pub fn counters(&self) -> DecodeCounters {
        *self.shared.counters.lock().unwrap()
    }

    /// The decoded picture's size, once the codec has said it.
    pub fn video_size(&self) -> Option<(u32, u32)> {
        *self.shared.size.lock().unwrap()
    }

    /// The codec's error, if it reported one.
    pub fn take_error(&self) -> Option<String> {
        self.shared.error.lock().unwrap().take()
    }

    pub fn has_surface(&self) -> bool {
        self.window.is_some()
    }

    /// The player's surface arrived (`Some`) or went away (`None`). Returns
    /// whether a new codec started, which waits for the next keyframe.
    pub fn set_window(&mut self, window: Option<Window>) -> bool {
        match window {
            None => {
                self.live = None;
                self.window = None;
                false
            }
            Some(w) => {
                if let Some(live) = &self.live
                    // SAFETY: a live codec and a valid window.
                    && unsafe { ffi::AMediaCodec_setOutputSurface(live.codec.handle().0, w.as_ptr()) }.0 == 0
                {
                    self.window = Some(w);
                    return false;
                }
                self.live = None;
                self.window = Some(w);
                match self.start_codec() {
                    Ok(live) => self.live = Some(live),
                    Err(e) => *self.shared.error.lock().unwrap() = Some(e),
                }
                true
            }
        }
    }

    /// Queues one access unit. A frame the decoder can't use yet — no
    /// surface, or a delta while it waits for a keyframe — is dropped and
    /// the decoder keeps waiting ([`Queued::Waiting`]); only a stuck queue
    /// asks the session to resync ([`Queued::Stuck`]). A resync arrives as a
    /// flush, so asking for one while merely waiting would flush away the
    /// keyframe that ends the wait.
    pub fn queue(&self, data: Vec<u8>, keyframe: bool, pts_us: u64, present_ns: i64) -> Queued {
        let Some(live) = &self.live else {
            self.shared.counters.lock().unwrap().dropped_no_surface += 1;
            return Queued::Waiting;
        };
        if self.shared.need_keyframe.load(Ordering::Acquire) {
            if !keyframe {
                return Queued::Waiting;
            }
            self.shared.need_keyframe.store(false, Ordering::Release);
        }
        {
            let mut pending = self.shared.pending.lock().unwrap();
            if pending.len() >= MAX_PENDING {
                pending.clear();
                self.shared.pending_len.store(0, Ordering::Release);
                self.shared.need_keyframe.store(true, Ordering::Release);
                log::warn!("decoder: stuck, {MAX_PENDING} frames waiting for input");
                return Queued::Stuck;
            }
            pending.push_back(Frame {
                data,
                pts_us,
                keyframe,
                present_ns,
            });
            self.shared
                .pending_len
                .store(pending.len(), Ordering::Release);
        }
        self.shared.counters.lock().unwrap().queued += 1;
        let _ = live.wake.send(CodecEvent::Wake);
        Queued::Accepted
    }

    /// docs/67 D15's drop to live: everything in the codec and the queue
    /// goes, and the next frame taken is a keyframe.
    pub fn flush(&self) {
        self.shared.pending.lock().unwrap().clear();
        self.shared.pending_len.store(0, Ordering::Release);
        self.shared.need_keyframe.store(true, Ordering::Release);
        if let Some(live) = &self.live {
            let _ = live.wake.send(CodecEvent::Flush);
        }
    }

    fn start_codec(&self) -> Result<Live, String> {
        let window = self.window.as_ref().ok_or("no surface")?.as_ptr();
        let mime = CString::new(self.mime).expect("no NUL");
        // SAFETY: NDK calls on a codec this function creates; `AsyncCodec`
        // owns it from the first call on.
        let (mut codec, rx) = unsafe {
            let raw = ffi::AMediaCodec_createDecoderByType(mime.as_ptr());
            if raw.is_null() {
                return Err(format!("no {} decoder", self.mime));
            }
            AsyncCodec::new(raw)?
        };
        let h = codec.handle().0;
        // SAFETY: a live codec and formats this block owns.
        unsafe {
            let mut low_latency = true;
            loop {
                let format = ffi::AMediaFormat_new();
                set(format, "mime", Value::Str(self.mime));
                // The real size comes with the stream; decoders adapt.
                set(format, "width", Value::I32(1920));
                set(format, "height", Value::I32(1080));
                if low_latency {
                    set(format, "low-latency", Value::I32(1));
                }
                if let Some((csd0, csd1)) = &self.csd {
                    set_buffer(format, "csd-0", csd0);
                    set_buffer(format, "csd-1", csd1);
                }
                let r = ffi::AMediaCodec_configure(h, format, window, std::ptr::null_mut(), 0);
                ffi::AMediaFormat_delete(format);
                if r.0 == 0 {
                    break;
                }
                if !low_latency {
                    return Err(format!("configure {}: {}", self.mime, r.0));
                }
                // A decoder that refuses the key: configure without it.
                low_latency = false;
            }
            let r = ffi::AMediaCodec_start(h);
            if r.0 != 0 {
                return Err(format!("start {}: {}", self.mime, r.0));
            }
        }
        self.shared.pending.lock().unwrap().clear();
        self.shared.pending_len.store(0, Ordering::Release);
        self.shared.need_keyframe.store(true, Ordering::Release);
        let wake = codec.sender();
        let (handle, shared) = (codec.handle(), self.shared.clone());
        codec.spawn(
            "gawk-decoder",
            move |rx| decoder_worker(handle, rx, shared),
            rx,
        );
        Ok(Live { codec, wake })
    }
}

/// The decoder's worker: free input buffers filled from the queue, decoded
/// frames released at their time or dropped late, and flushes.
fn decoder_worker(codec: CodecHandle, rx: mpsc::Receiver<CodecEvent>, shared: Arc<Shared>) {
    let mut inputs: VecDeque<usize> = VecDeque::new();
    // Presentation time and input time per PTS, for frames in the codec.
    let mut times: VecDeque<(u64, i64, i64)> = VecDeque::new();
    // The decoder's hold, ms, smoothed (EMA α = 0.1).
    let mut hold_ms: Option<f64> = None;
    // Events read past during a flush that still need handling.
    let mut backlog: VecDeque<CodecEvent> = VecDeque::new();
    while let Some(event) = backlog.pop_front().or_else(|| rx.recv().ok()) {
        match event {
            CodecEvent::Quit => return,
            CodecEvent::Flush => {
                log::info!(
                    "decoder: flush ({} inputs held, {} frames in the codec)",
                    inputs.len(),
                    times.len()
                );
                // In asynchronous mode a flush is followed by a start
                // to get buffers again; every index held is void.
                inputs.clear();
                times.clear();
                // SAFETY: a live codec.
                unsafe { ffi::AMediaCodec_flush(codec.0) };
                // Buffer events queued before the flush name indices it
                // voided: drop them, keep the rest. A stale one that comes
                // later still can't do harm: a duplicate input index is
                // ignored and one with no buffer is skipped (below).
                for e in rx.try_iter() {
                    if !matches!(e, CodecEvent::Input(_) | CodecEvent::Output(..)) {
                        backlog.push_back(e);
                    }
                }
                // SAFETY: a live, flushed codec.
                unsafe { ffi::AMediaCodec_start(codec.0) };
            }
            CodecEvent::Error(e) => {
                *shared.error.lock().unwrap() = Some(format!("MediaCodec decoder error {e}"));
            }
            CodecEvent::Input(index) => {
                if !inputs.contains(&index) {
                    inputs.push_back(index);
                }
            }
            CodecEvent::FormatChanged => {
                if let Some(size) = output_size(codec) {
                    *shared.size.lock().unwrap() = Some(size);
                }
            }
            CodecEvent::Wake => {}
            CodecEvent::Output(index, info) => {
                log::debug!("decoder: output {index} flags {}", info.flags);
                let pts = info.presentationTimeUs as u64;
                let now = monotonic_ns();
                let entry = times
                    .iter()
                    .position(|&(p, _, _)| p == pts)
                    .and_then(|i| times.remove(i));
                let at = entry.map(|(_, at, _)| at);
                if let Some((_, _, queued)) = entry {
                    let h = (now - queued) as f64 / 1e6;
                    hold_ms = Some(hold_ms.map_or(h, |m| m + 0.1 * (h - m)));
                }
                // SAFETY: an output buffer index this live codec handed over.
                let rendered = unsafe {
                    match at {
                        Some(at) if at >= now - LATE_NS => {
                            ffi::AMediaCodec_releaseOutputBufferAtTime(codec.0, index, at.max(now));
                            true
                        }
                        _ => {
                            ffi::AMediaCodec_releaseOutputBuffer(codec.0, index, false);
                            false
                        }
                    }
                };
                {
                    let mut c = shared.counters.lock().unwrap();
                    if rendered {
                        c.rendered += 1;
                    } else {
                        c.dropped_late += 1;
                    }
                    let n = c.rendered + c.dropped_late;
                    if n == 1 || n.is_multiple_of(150) {
                        log::info!(
                            "decoder: {c:?}, late by {} ms",
                            (now - at.unwrap_or(now)) / 1_000_000
                        );
                    }
                }
                if rendered {
                    (shared.on_rendered)(pts, hold_ms.unwrap_or(0.0));
                }
            }
        }
        // Fill what free input buffers there are.
        while let Some(&index) = inputs.front() {
            if shared.pending_len.load(Ordering::Acquire) == 0 {
                break;
            }
            inputs.pop_front();
            let mut size = 0usize;
            // SAFETY: an input index this live codec handed over; null if
            // a flush voided it since.
            let buf = unsafe { ffi::AMediaCodec_getInputBuffer(codec.0, index, &mut size) };
            if buf.is_null() {
                log::debug!("decoder: input {index} is stale, skipped");
                continue;
            }
            let Some(frame) = ({
                let mut p = shared.pending.lock().unwrap();
                let f = p.pop_front();
                shared.pending_len.store(p.len(), Ordering::Release);
                f
            }) else {
                inputs.push_front(index);
                break;
            };
            times.push_back((frame.pts_us, frame.present_ns, monotonic_ns()));
            while times.len() > MAX_TIMES {
                times.pop_front();
            }
            // SAFETY: `buf` is input buffer `index` of this live codec,
            // `size` bytes long.
            unsafe {
                if size < frame.data.len() {
                    // Too big for the buffer: give it back empty and wait for
                    // a keyframe rather than feed a broken chain.
                    ffi::AMediaCodec_queueInputBuffer(codec.0, index, 0, 0, frame.pts_us, 0);
                    shared.pending.lock().unwrap().clear();
                    shared.pending_len.store(0, Ordering::Release);
                    shared.need_keyframe.store(true, Ordering::Release);
                    continue;
                }
                std::ptr::copy_nonoverlapping(frame.data.as_ptr(), buf, frame.data.len());
                let flags = if frame.keyframe {
                    ffi::AMEDIACODEC_BUFFER_FLAG_KEY_FRAME
                } else {
                    0
                };
                ffi::AMediaCodec_queueInputBuffer(
                    codec.0,
                    index,
                    0,
                    frame.data.len(),
                    frame.pts_us,
                    flags,
                );
            }
        }
    }
}

/// The picture size the codec's output format names: its crop rectangle
/// where it has one, else its width and height.
fn output_size(codec: CodecHandle) -> Option<(u32, u32)> {
    // SAFETY: a live codec; the format returned is this function's to delete.
    unsafe {
        let f = ffi::AMediaCodec_getOutputFormat(codec.0);
        if f.is_null() {
            return None;
        }
        let key = |k: &str| CString::new(k).expect("no NUL");
        let (mut l, mut t, mut r, mut b) = (0, 0, 0, 0);
        let crop =
            ffi::AMediaFormat_getRect(f, key("crop").as_ptr(), &mut l, &mut t, &mut r, &mut b);
        let (mut w, mut h) = (0, 0);
        let sized = ffi::AMediaFormat_getInt32(f, key("width").as_ptr(), &mut w)
            && ffi::AMediaFormat_getInt32(f, key("height").as_ptr(), &mut h);
        ffi::AMediaFormat_delete(f);
        if crop && r >= l && b >= t {
            Some(((r - l + 1) as u32, (b - t + 1) as u32))
        } else if sized && w > 0 && h > 0 {
            Some((w as u32, h as u32))
        } else {
            None
        }
    }
}
