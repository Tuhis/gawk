//! Android hardware H.264 encode (R96, docs/99 D9, D10): an `AMediaCodec`
//! encoder fed by a **persistent input surface** the screen capture's
//! VirtualDisplay draws into, so frames go GPU → encoder with no copy and
//! no Kotlin per frame. The surface outlives the encoder: a rotation or a
//! quality change builds a new encoder on the same surface, without a new
//! VirtualDisplay or a new consent (D11).
//!
//! The decisions (the cascade, the keys, the IDR timer, the trial gate) are
//! `mediacodec_policy`'s and host-tested; this module applies them. The
//! `codec-config` buffer is kept, never sent alone, and put in front of any
//! IDR that comes without its own SPS/PPS (docs/38 D10).
//!
//! **No codec call is made from a codec callback** ([`AsyncCodec`]). The NDK
//! delivers asynchronous callbacks on the same looper that serves
//! MediaCodec's own synchronous calls, so `releaseOutputBuffer` (or
//! `queueInputBuffer`) from inside a callback waits on itself forever — the
//! emulator's first run hung exactly there. Callbacks only queue events; a
//! worker thread per codec makes the calls. The viewer's decoder uses the
//! same wrapper.

use crate::cascade::ensure_idr_headers;
use crate::h264;
use crate::mediacodec_policy::{EncodeParams, IdrTimer, Step, Value, format};
use ndk_sys as ffi;
use std::ffi::{CString, c_char, c_void};
use std::sync::Mutex;
use std::sync::mpsc;

/// An `ANativeWindow` reference, released on drop: the persistent input
/// surface here, a player's `Surface` in the viewer.
pub struct Window(*mut ffi::ANativeWindow);

// SAFETY: ANativeWindow is reference-counted and thread-safe.
unsafe impl Send for Window {}
unsafe impl Sync for Window {}

impl Window {
    /// Takes over one reference the caller holds (from
    /// `ANativeWindow_fromSurface`, or a persistent input surface).
    ///
    /// # Safety
    /// `ptr` must be a valid `ANativeWindow` with a reference this call owns.
    pub unsafe fn from_owned(ptr: *mut ffi::ANativeWindow) -> Option<Self> {
        (!ptr.is_null()).then_some(Self(ptr))
    }

    pub fn as_ptr(&self) -> *mut ffi::ANativeWindow {
        self.0
    }
}

impl Clone for Window {
    fn clone(&self) -> Self {
        // SAFETY: a valid window gains a reference.
        unsafe { ffi::ANativeWindow_acquire(self.0) };
        Self(self.0)
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        // SAFETY: the reference this value owns.
        unsafe { ffi::ANativeWindow_release(self.0) };
    }
}

/// D9's persistent input surface (`AMediaCodec_createPersistentInputSurface`).
pub fn persistent_surface() -> Result<Window, String> {
    let mut ptr = std::ptr::null_mut();
    // SAFETY: a valid out-pointer.
    let r = unsafe { ffi::AMediaCodec_createPersistentInputSurface(&mut ptr) };
    if r.0 != 0 {
        return Err(format!("persistent input surface: {}", r.0));
    }
    // SAFETY: the call returned a window with one reference, now ours.
    unsafe { Window::from_owned(ptr) }.ok_or_else(|| "persistent input surface: null".into())
}

/// What a codec's callbacks report, in order, to its worker thread.
#[derive(Debug, Clone, Copy)]
pub enum CodecEvent {
    /// An input buffer is free (byte-buffer input only).
    Input(usize),
    /// An output buffer is ready, with its info.
    Output(usize, ffi::AMediaCodecBufferInfo),
    /// The codec failed (`media_status_t`).
    Error(i32),
    /// The output format changed (a decoder's picture size); the worker
    /// reads it with `AMediaCodec_getOutputFormat`.
    FormatChanged,
    /// Something other than the codec wants the worker's attention.
    Wake,
    /// The owner asks the worker to flush the codec (a decoder's drop to
    /// live).
    Flush,
    /// The owner is stopping the codec: the worker returns.
    Quit,
}

/// A codec handle a worker thread may use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodecHandle(pub *mut ffi::AMediaCodec);

// SAFETY: the NDK codec API is thread-safe; the owner keeps the codec alive
// until its worker has been joined.
unsafe impl Send for CodecHandle {}
unsafe impl Sync for CodecHandle {}

/// The callbacks' user data: the channel to the worker.
struct CallbackData {
    tx: Mutex<mpsc::Sender<CodecEvent>>,
}

/// An `AMediaCodec` in asynchronous mode whose callbacks only queue
/// [`CodecEvent`]s for a worker thread, which makes every codec call the
/// events ask for (see the module docs). Dropping it stops the codec, ends
/// and joins the worker, and deletes the codec, in that order.
pub struct AsyncCodec {
    handle: CodecHandle,
    tx: mpsc::Sender<CodecEvent>,
    callbacks: *const CallbackData,
    worker: Option<std::thread::JoinHandle<()>>,
}

// SAFETY: see `CodecHandle`; the callback data is only freed in Drop.
unsafe impl Send for AsyncCodec {}
unsafe impl Sync for AsyncCodec {}

impl AsyncCodec {
    /// Takes over `codec` (just created, not yet configured) and sets its
    /// asynchronous callbacks, which must precede `configure`. The events
    /// queue up until [`AsyncCodec::spawn`] starts the worker.
    ///
    /// # Safety
    /// `codec` must be a valid codec this call takes ownership of.
    pub unsafe fn new(
        codec: *mut ffi::AMediaCodec,
    ) -> Result<(Self, mpsc::Receiver<CodecEvent>), String> {
        let (tx, rx) = mpsc::channel();
        let callbacks = Box::into_raw(Box::new(CallbackData {
            tx: Mutex::new(tx.clone()),
        }));
        let cb = ffi::AMediaCodecOnAsyncNotifyCallback {
            onAsyncInputAvailable: Some(cb_input),
            onAsyncOutputAvailable: Some(cb_output),
            onAsyncFormatChanged: Some(cb_format),
            onAsyncError: Some(cb_error),
        };
        // SAFETY: a valid codec; the user data lives until Drop, after the
        // codec is stopped and deleted.
        let r =
            unsafe { ffi::AMediaCodec_setAsyncNotifyCallback(codec, cb, callbacks as *mut c_void) };
        let this = Self {
            handle: CodecHandle(codec),
            tx,
            callbacks,
            worker: None,
        };
        if r.0 != 0 {
            return Err(format!("async mode refused ({})", r.0));
        }
        Ok((this, rx))
    }

    pub fn handle(&self) -> CodecHandle {
        self.handle
    }

    /// A sender into the worker's queue, for events of the owner's own.
    pub fn sender(&self) -> mpsc::Sender<CodecEvent> {
        self.tx.clone()
    }

    /// Starts the worker on `rx`, the receiver [`AsyncCodec::new`] gave.
    pub fn spawn(
        &mut self,
        name: &str,
        worker: impl FnOnce(mpsc::Receiver<CodecEvent>) + Send + 'static,
        rx: mpsc::Receiver<CodecEvent>,
    ) {
        self.worker = Some(
            std::thread::Builder::new()
                .name(name.into())
                .spawn(move || worker(rx))
                .expect("spawn the codec worker"),
        );
    }
}

impl Drop for AsyncCodec {
    fn drop(&mut self) {
        // SAFETY: the codec this value owns. Stop first, so no callback comes
        // after the worker ends; then the worker; then the codec and the
        // callbacks' data.
        unsafe {
            ffi::AMediaCodec_stop(self.handle.0);
        }
        let _ = self.tx.send(CodecEvent::Quit);
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
        unsafe {
            ffi::AMediaCodec_delete(self.handle.0);
            drop(Box::from_raw(self.callbacks as *mut CallbackData));
        }
    }
}

fn send(user: *mut c_void, e: CodecEvent) {
    // SAFETY: `user` is the codec's `CallbackData`, alive until Drop.
    let data = unsafe { &*(user as *const CallbackData) };
    let _ = data.tx.lock().unwrap().send(e);
}

unsafe extern "C" fn cb_input(_: *mut ffi::AMediaCodec, user: *mut c_void, index: i32) {
    if index >= 0 {
        send(user, CodecEvent::Input(index as usize));
    }
}

unsafe extern "C" fn cb_output(
    _: *mut ffi::AMediaCodec,
    user: *mut c_void,
    index: i32,
    info: *mut ffi::AMediaCodecBufferInfo,
) {
    if index >= 0 && !info.is_null() {
        // SAFETY: `info` is valid for the call; it is copied.
        send(user, CodecEvent::Output(index as usize, unsafe { *info }));
    }
}

unsafe extern "C" fn cb_format(
    _: *mut ffi::AMediaCodec,
    user: *mut c_void,
    _: *mut ffi::AMediaFormat,
) {
    // The worker reads the format itself (a decoder's picture size).
    send(user, CodecEvent::FormatChanged);
}

unsafe extern "C" fn cb_error(
    _: *mut ffi::AMediaCodec,
    user: *mut c_void,
    error: ffi::media_status_t,
    _action: i32,
    _detail: *const c_char,
) {
    send(user, CodecEvent::Error(error.0));
}

/// One access unit out of the encoder: Annex-B, SPS/PPS before every IDR.
#[derive(Debug, Clone)]
pub struct EncodedAu {
    pub data: Vec<u8>,
    /// The frame's timestamp, µs on `CLOCK_MONOTONIC`: VirtualDisplay
    /// buffers carry `System.nanoTime()` stamps (D9's one clock).
    pub pts_us: u64,
    pub keyframe: bool,
}

type OnAu = Box<dyn Fn(EncodedAu) + Send + Sync>;
type OnError = Box<dyn Fn(String) + Send + Sync>;

/// One encoder on the persistent surface. Dropping it stops it; the surface
/// stays usable for the next one.
pub struct SurfaceEncoder {
    name: String,
    codec: AsyncCodec,
}

impl SurfaceEncoder {
    /// Creates `name` (from `MediaCodecList`), configures it with `step`'s
    /// keys at `params`, binds `surface` as its input and starts it. Output
    /// goes to `on_au` on the encoder's worker thread; a codec error to
    /// `on_error`.
    pub fn start(
        name: &str,
        step: &Step,
        params: &EncodeParams,
        surface: &Window,
        on_au: OnAu,
        on_error: OnError,
    ) -> Result<Self, String> {
        let cname = CString::new(name).map_err(|e| e.to_string())?;
        // SAFETY: NDK calls on a codec this function creates; `AsyncCodec`
        // owns it from the first call on and stops and deletes it however
        // this function returns.
        let (mut codec, rx) = unsafe {
            let raw = ffi::AMediaCodec_createCodecByName(cname.as_ptr());
            if raw.is_null() {
                return Err(format!("{name}: could not create"));
            }
            AsyncCodec::new(raw).map_err(|e| format!("{name}: {e}"))?
        };
        let h = codec.handle().0;
        // SAFETY: a live codec, and a format this block owns.
        unsafe {
            let fmt = ffi::AMediaFormat_new();
            for (key, value) in format(step, params) {
                set(fmt, key, value);
            }
            let r = ffi::AMediaCodec_configure(
                h,
                fmt,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                ffi::AMEDIACODEC_CONFIGURE_FLAG_ENCODE as u32,
            );
            ffi::AMediaFormat_delete(fmt);
            if r.0 != 0 {
                return Err(format!("{name}: configure refused ({})", r.0));
            }
            let r = ffi::AMediaCodec_setInputSurface(h, surface.as_ptr());
            if r.0 != 0 {
                return Err(format!("{name}: input surface refused ({})", r.0));
            }
            let r = ffi::AMediaCodec_start(h);
            if r.0 != 0 {
                return Err(format!("{name}: start refused ({})", r.0));
            }
        }
        let handle = codec.handle();
        codec.spawn(
            "gawk-encoder",
            move |rx| encoder_worker(handle, rx, on_au, on_error),
            rx,
        );
        Ok(Self {
            name: name.to_owned(),
            codec,
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// An on-demand IDR (`PARAMETER_KEY_REQUEST_SYNC_FRAME`).
    pub fn request_idr(&self) {
        request_sync(self.codec.handle());
    }

    /// Changes the bitrate live (`PARAMETER_KEY_VIDEO_BITRATE`).
    pub fn set_bitrate(&self, bps: u32) {
        // SAFETY: a live codec and a format this block owns.
        unsafe {
            let f = ffi::AMediaFormat_new();
            set(f, "video-bitrate", Value::I32(bps as i32));
            ffi::AMediaCodec_setParameters(self.codec.handle().0, f);
            ffi::AMediaFormat_delete(f);
        }
    }
}

/// The encoder's worker: every output buffer copied out and released, the
/// `codec-config` kept, the headers prepended where an IDR lacks them, and
/// D10's IDR timer.
fn encoder_worker(
    codec: CodecHandle,
    rx: mpsc::Receiver<CodecEvent>,
    on_au: OnAu,
    on_error: OnError,
) {
    let mut csd: Vec<u8> = Vec::new();
    let mut idr = IdrTimer::new();
    while let Ok(event) = rx.recv() {
        match event {
            CodecEvent::Output(index, info) => {
                // SAFETY: an output buffer index this live codec handed over;
                // the bytes are copied out before it is released.
                let bytes = unsafe {
                    let mut size = 0usize;
                    let buf = ffi::AMediaCodec_getOutputBuffer(codec.0, index, &mut size);
                    let (off, len) = (info.offset.max(0) as usize, info.size.max(0) as usize);
                    let bytes = if buf.is_null() || off + len > size {
                        Vec::new()
                    } else {
                        std::slice::from_raw_parts(buf.add(off), len).to_vec()
                    };
                    ffi::AMediaCodec_releaseOutputBuffer(codec.0, index, false);
                    bytes
                };
                if bytes.is_empty() {
                    continue;
                }
                if info.flags & ffi::AMEDIACODEC_BUFFER_FLAG_CODEC_CONFIG != 0 {
                    // Kept for IDRs that come without their own, never sent alone.
                    csd = bytes;
                    continue;
                }
                let keyframe = info.flags & ffi::AMEDIACODEC_BUFFER_FLAG_KEY_FRAME != 0
                    || h264::has_idr(&bytes);
                let data = ensure_idr_headers(bytes, keyframe, &csd);
                let pts_us = info.presentationTimeUs.max(0) as u64;
                if idr.on_output(keyframe, pts_us) {
                    request_sync(codec);
                }
                on_au(EncodedAu {
                    data,
                    pts_us,
                    keyframe,
                });
            }
            CodecEvent::Error(e) => on_error(format!("MediaCodec encoder error {e}")),
            CodecEvent::Quit => return,
            CodecEvent::Input(_)
            | CodecEvent::Wake
            | CodecEvent::Flush
            | CodecEvent::FormatChanged => {}
        }
    }
}

fn request_sync(codec: CodecHandle) {
    // SAFETY: a live codec and a format this block owns.
    unsafe {
        let f = ffi::AMediaFormat_new();
        set(f, "request-sync", Value::I32(0));
        ffi::AMediaCodec_setParameters(codec.0, f);
        ffi::AMediaFormat_delete(f);
    }
}

/// # Safety
/// `f` must be a live `AMediaFormat`.
pub unsafe fn set(f: *mut ffi::AMediaFormat, key: &str, value: Value) {
    let k = CString::new(key).expect("no NUL");
    // SAFETY: per this function's contract.
    unsafe {
        match value {
            Value::I32(v) => ffi::AMediaFormat_setInt32(f, k.as_ptr(), v),
            Value::I64(v) => ffi::AMediaFormat_setInt64(f, k.as_ptr(), v),
            Value::F32(v) => ffi::AMediaFormat_setFloat(f, k.as_ptr(), v),
            Value::Str(v) => {
                let v = CString::new(v).expect("no NUL");
                ffi::AMediaFormat_setString(f, k.as_ptr(), v.as_ptr())
            }
        }
    }
}

/// # Safety
/// `f` must be a live `AMediaFormat`.
pub unsafe fn set_buffer(f: *mut ffi::AMediaFormat, key: &str, v: &[u8]) {
    let k = CString::new(key).expect("no NUL");
    // SAFETY: per this function's contract.
    unsafe { ffi::AMediaFormat_setBuffer(f, k.as_ptr(), v.as_ptr() as *const c_void, v.len()) }
}
