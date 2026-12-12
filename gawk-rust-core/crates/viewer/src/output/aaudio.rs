//! The Android audio sink (docs/99 D16): decoded Opus PCM out through an
//! AAudio output stream (`PERFORMANCE_MODE_LOW_LATENCY`, usage `MEDIA`),
//! timed by [`AudioSchedule`] against the stream's own timestamp, so audio
//! lands on the same `CLOCK_MONOTONIC` timeline as the video frames
//! MediaCodec releases.
//!
//! The data callback runs on AAudio's realtime thread and only takes a
//! mutex the viewer thread holds for a push or a flush.

use super::schedule::AudioSchedule;
use ndk_sys as ffi;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// Nanoseconds on `CLOCK_MONOTONIC`: what `releaseOutputBufferAtTime`,
/// `AAudioStream_getTimestamp` and Rust's `Instant` on Android all use.
pub fn monotonic_ns() -> i64 {
    let mut ts = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    // SAFETY: `ts` is a valid out-pointer; CLOCK_MONOTONIC always exists.
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
    ts.tv_sec * 1_000_000_000 + ts.tv_nsec
}

struct Shared {
    schedule: Mutex<AudioSchedule>,
    /// Set by the error callback: a route change (headphones, a Bluetooth
    /// headset) disconnects a default-device stream for good, and it has
    /// to be reopened, which the callback itself may not do.
    disconnected: AtomicBool,
}

/// One AAudio output stream for one viewer. Dropping it stops and closes
/// the stream.
pub struct AAudioSink {
    stream: *mut ffi::AAudioStream,
    /// Kept alive for the callback; reclaimed after the stream is closed.
    shared: *const Shared,
    rate: u32,
    channels: usize,
}

// SAFETY: the stream handle is only used through AAudio's thread-safe
// control calls (stop/close in Drop); the shared state is behind a mutex.
unsafe impl Send for AAudioSink {}
unsafe impl Sync for AAudioSink {}

unsafe extern "C" fn data_callback(
    stream: *mut ffi::AAudioStream,
    user: *mut c_void,
    data: *mut c_void,
    frames: i32,
) -> ffi::aaudio_data_callback_result_t {
    // SAFETY: `user` is the `Shared` the sink leaked for the stream's
    // lifetime; `data` holds `frames` float frames of the stream's channel
    // count (the format and channels the sink opened with).
    unsafe {
        let shared = &*(user as *const Shared);
        let mut schedule = shared.schedule.lock().unwrap();
        let ch = schedule.channels();
        let out = std::slice::from_raw_parts_mut(data as *mut f32, frames as usize * ch);
        let rate = i64::from(schedule.rate());
        // When this buffer's first frame is heard: from the timestamp of a
        // frame already presented, else the buffer's own depth from now.
        let written = ffi::AAudioStream_getFramesWritten(stream);
        let (mut pos, mut at) = (0i64, 0i64);
        let start_ns = if ffi::AAudioStream_getTimestamp(
            stream,
            libc::CLOCK_MONOTONIC as ffi::clockid_t,
            &mut pos,
            &mut at,
        ) == ffi::AAUDIO_OK
        {
            at + (written - pos) * 1_000_000_000 / rate
        } else {
            let depth = i64::from(ffi::AAudioStream_getBufferSizeInFrames(stream));
            monotonic_ns() + depth * 1_000_000_000 / rate
        };
        schedule.render(out, start_ns);
    }
    ffi::AAUDIO_CALLBACK_RESULT_CONTINUE as i32
}

unsafe extern "C" fn error_callback(
    _: *mut ffi::AAudioStream,
    user: *mut c_void,
    error: ffi::aaudio_result_t,
) {
    // SAFETY: as in `data_callback`.
    let shared = unsafe { &*(user as *const Shared) };
    log::info!("viewer audio: stream error {error}, reopening on the next packet");
    shared.disconnected.store(true, Ordering::Release);
}

impl AAudioSink {
    /// Opens and starts a float output stream at `rate` with `channels`.
    pub fn open(rate: u32, channels: usize) -> Result<Self, String> {
        let shared = Arc::into_raw(Arc::new(Shared {
            schedule: Mutex::new(AudioSchedule::new(rate, channels)),
            disconnected: AtomicBool::new(false),
        }));
        // SAFETY: plain AAudio builder calls on a builder this function owns;
        // the callback's user data outlives the stream (Drop closes the
        // stream before reclaiming it).
        unsafe {
            let mut builder = std::ptr::null_mut();
            let r = ffi::AAudio_createStreamBuilder(&mut builder);
            if r != ffi::AAUDIO_OK {
                drop(Arc::from_raw(shared));
                return Err(format!("AAudio builder: {r}"));
            }
            ffi::AAudioStreamBuilder_setDirection(builder, ffi::AAUDIO_DIRECTION_OUTPUT as i32);
            ffi::AAudioStreamBuilder_setSampleRate(builder, rate as i32);
            ffi::AAudioStreamBuilder_setChannelCount(builder, channels as i32);
            ffi::AAudioStreamBuilder_setFormat(builder, ffi::AAUDIO_FORMAT_PCM_FLOAT);
            ffi::AAudioStreamBuilder_setPerformanceMode(
                builder,
                ffi::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY as i32,
            );
            ffi::AAudioStreamBuilder_setUsage(builder, ffi::AAUDIO_USAGE_MEDIA as i32);
            ffi::AAudioStreamBuilder_setContentType(builder, ffi::AAUDIO_CONTENT_TYPE_MOVIE as i32);
            ffi::AAudioStreamBuilder_setDataCallback(
                builder,
                Some(data_callback),
                shared as *mut c_void,
            );
            ffi::AAudioStreamBuilder_setErrorCallback(
                builder,
                Some(error_callback),
                shared as *mut c_void,
            );
            let mut stream = std::ptr::null_mut();
            let r = ffi::AAudioStreamBuilder_openStream(builder, &mut stream);
            ffi::AAudioStreamBuilder_delete(builder);
            if r != ffi::AAUDIO_OK {
                drop(Arc::from_raw(shared));
                return Err(format!("AAudio open: {r}"));
            }
            let r = ffi::AAudioStream_requestStart(stream);
            if r != ffi::AAUDIO_OK {
                ffi::AAudioStream_close(stream);
                drop(Arc::from_raw(shared));
                return Err(format!("AAudio start: {r}"));
            }
            Ok(Self {
                stream,
                shared,
                rate,
                channels,
            })
        }
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    /// The stream is gone (a route change, docs/99 D16): drop the sink and
    /// open a new one on the current device.
    pub fn disconnected(&self) -> bool {
        self.shared().disconnected.load(Ordering::Acquire)
    }

    fn shared(&self) -> &Shared {
        // SAFETY: reclaimed only in Drop.
        unsafe { &*self.shared }
    }

    /// Queues PCM to be heard at `at_ns` (`CLOCK_MONOTONIC`).
    pub fn push(&self, at_ns: i64, samples: Vec<f32>) {
        self.shared().schedule.lock().unwrap().push(at_ns, samples);
    }

    /// Drops everything queued (docs/67 D15's drop to live).
    pub fn flush(&self) {
        self.shared().schedule.lock().unwrap().clear();
    }
}

impl Drop for AAudioSink {
    fn drop(&mut self) {
        // SAFETY: the stream is this sink's; after close no callback runs,
        // so the shared state can be reclaimed.
        unsafe {
            ffi::AAudioStream_requestStop(self.stream);
            ffi::AAudioStream_close(self.stream);
            drop(Arc::from_raw(self.shared));
        }
    }
}
