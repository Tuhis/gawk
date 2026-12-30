//! The viewer's Android half (docs/99 D15, D16): every codec decoded by
//! MediaCodec to the `Surface` the app attached for that viewer, and audio
//! played through AAudio, all from Rust. Kotlin hears status and stats only.
//!
//! The app hands a player's `Surface` over by viewer ID ([`attach_surface`],
//! [`detach_surface`], called from the Android core's JNI entry, docs/99
//! D8), so each tile of a room grid gets its own. A surface may arrive before
//! or after the stream's first `DecoderConfig`, and may go and come back
//! (PiP keeps it; the background without PiP doesn't): the decoder follows
//! it, and audio carries on meanwhile.
//!
//! Every `present_at_ms` is on the viewer's clock (an `Instant` epoch,
//! `CLOCK_MONOTONIC` on Android); it is mapped onto `CLOCK_MONOTONIC`
//! nanoseconds, the clock `releaseOutputBufferAtTime` and AAudio's
//! timestamps are on, at the moment each item is handed over.

use gawk_viewer::decode::h264::H264Stream;
use gawk_viewer::decode::media_codec_mime;
use gawk_viewer::decode::mediacodec::{MediaCodecDecoder, Queued, Window};
use gawk_viewer::decode::opus::Pcm;
use gawk_viewer::output::aaudio::{AAudioSink, monotonic_ns};
use gawk_viewer::session::{Command, ViewerClock};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::mpsc;

/// One viewer's Android outputs.
struct Entry {
    commands: mpsc::UnboundedSender<Command>,
    window: Option<Window>,
    /// The decoder for the config in force, shared with the bridge's
    /// [`VideoOut`] so a surface reaches it.
    video: Option<Arc<Mutex<MediaCodecDecoder>>>,
    audio: Option<AAudioSink>,
    /// After a stream that wouldn't open, no new try before this
    /// (`CLOCK_MONOTONIC` ns): not one per packet, on the thread that also
    /// feeds video.
    audio_retry_ns: i64,
    /// Orders surface changes against a decoder swap: held by
    /// [`attach_surface`], [`detach_surface`] and [`VideoOut::new`] from
    /// their read of `window`/`video` to their last `set_window`, so a
    /// surface can't land on a decoder being retired or miss the one being
    /// built. Per viewer, so the registry lock is never held while a codec
    /// stops or configures.
    surface: Arc<Mutex<()>>,
}

/// Viewer `id`'s surface lock (see [`Entry::surface`]).
fn surface_lock(id: u64) -> Option<Arc<Mutex<()>>> {
    registry()
        .lock()
        .unwrap()
        .get(&id)
        .map(|e| e.surface.clone())
}

fn registry() -> &'static Mutex<HashMap<u64, Entry>> {
    static R: OnceLock<Mutex<HashMap<u64, Entry>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// A new viewer (`Viewer::start`).
pub(crate) fn register(id: u64, commands: mpsc::UnboundedSender<Command>) {
    registry().lock().unwrap().insert(
        id,
        Entry {
            commands,
            window: None,
            video: None,
            audio: None,
            audio_retry_ns: 0,
            surface: Arc::default(),
        },
    );
}

/// A viewer dropped: its decoder, window and audio stream go with it.
pub(crate) fn unregister(id: u64) {
    let gone = registry().lock().unwrap().remove(&id);
    drop(gone);
}

/// The player's surface for viewer `id` (the JNI entry's
/// `attachSurface(id, surface)`), as a window whose reference this takes.
/// A live decoder switches to it; a new one starts at the next keyframe
/// (every 500 ms, docs/54 D7), with no resync asked for.
pub fn attach_surface(id: u64, window: Window) {
    log::info!("viewer {id}: surface attached");
    let Some(lock) = surface_lock(id) else {
        return;
    };
    let _held = lock.lock().unwrap();
    let video = {
        let mut r = registry().lock().unwrap();
        let Some(e) = r.get_mut(&id) else {
            return;
        };
        e.window = Some(window.clone());
        e.video.clone()
    };
    if let Some(v) = video {
        v.lock().unwrap().set_window(Some(window));
    }
}

/// The player lost its surface (`detachSurface(id)`): the decoder stops,
/// audio carries on (D16).
pub fn detach_surface(id: u64) {
    log::info!("viewer {id}: surface detached");
    let Some(lock) = surface_lock(id) else {
        return;
    };
    let _held = lock.lock().unwrap();
    let video = {
        let mut r = registry().lock().unwrap();
        let Some(e) = r.get_mut(&id) else {
            return;
        };
        e.window = None;
        e.video.clone()
    };
    if let Some(v) = video {
        v.lock().unwrap().set_window(None);
    }
}

/// The picture size viewer `id`'s decoder last reported (the player
/// letterboxes to it).
pub(crate) fn video_size(id: u64) -> Option<(u32, u32)> {
    let video = registry().lock().unwrap().get(&id)?.video.clone()?;
    video.lock().unwrap().video_size()
}

/// `present_at_ms` on the viewer's clock, as `CLOCK_MONOTONIC` ns.
fn monotonic_at(present_at_ms: f64, clock: ViewerClock) -> i64 {
    monotonic_ns() + ((present_at_ms - clock.now_ms()) * 1e6) as i64
}

/// The video side of one `DecoderConfig` on Android: what the bridge's
/// `Video::MediaCodec` holds.
pub(crate) struct VideoOut {
    decoder: Arc<Mutex<MediaCodecDecoder>>,
    /// H.264 only: the access units in MediaCodec's shape.
    h264: Option<H264Stream>,
    clock: ViewerClock,
}

impl VideoOut {
    /// `None` for a codec MediaCodec isn't asked for, or an H.264 config
    /// that can't be read.
    pub(crate) fn new(id: u64, codec: &str, extradata: &[u8], clock: ViewerClock) -> Option<Self> {
        let mime = media_codec_mime(codec)?;
        let h264 = if mime == "video/avc" {
            Some(H264Stream::new(codec, extradata).ok()?)
        } else {
            None
        };
        let csd = h264
            .as_ref()
            .and_then(|s| s.parameter_sets())
            .map(|ps| ps.media_codec_csd());
        let lock = surface_lock(id)?;
        let held = lock.lock().unwrap();
        let (window, commands, old) = {
            let mut r = registry().lock().unwrap();
            let e = r.get_mut(&id)?;
            (e.window.clone(), e.commands.clone(), e.video.take())
        };
        // A surface takes one producer, and the previous config's decoder
        // still holds it (the bridge drops it only after this returns): it
        // lets go first, or the new decoder's configure fails.
        if let Some(old) = old {
            old.lock().unwrap().set_window(None);
        }
        // The hold goes to the session about twice a second, not per frame.
        let sent = std::sync::atomic::AtomicU64::new(0);
        let on_rendered = Box::new(move |timestamp_us: u64, hold_ms: f64| {
            let _ = commands.send(Command::Presented { timestamp_us });
            if sent
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                .is_multiple_of(30)
            {
                let _ = commands.send(Command::RendererHold { hold_ms });
            }
        });
        log::info!(
            "viewer {id}: {codec} on MediaCodec, surface {}",
            if window.is_some() { "ready" } else { "not yet" }
        );
        let decoder = Arc::new(Mutex::new(MediaCodecDecoder::new(mime, csd, on_rendered)));
        if let Some(w) = window {
            decoder.lock().unwrap().set_window(Some(w));
        }
        if let Some(e) = registry().lock().unwrap().get_mut(&id) {
            e.video = Some(decoder.clone());
        }
        drop(held);
        Some(Self {
            decoder,
            h264,
            clock,
        })
    }

    /// Queues one frame; `false` asks the session to resync to the next
    /// keyframe (a stuck decoder only).
    pub(crate) fn queue(
        &mut self,
        data: &[u8],
        keyframe: bool,
        timestamp_us: u64,
        present_at_ms: f64,
    ) -> bool {
        let bytes = match &mut self.h264 {
            Some(stream) => match stream.annex_b_sample(data) {
                Ok(s) => s.data,
                Err(_) => return false,
            },
            None => data.to_vec(),
        };
        let at = monotonic_at(present_at_ms, self.clock);
        let d = self.decoder.lock().unwrap();
        if let Some(e) = d.take_error() {
            log::warn!("viewer decoder: {e}");
        }
        // Only a stuck decoder asks for a resync (see `Queued`).
        d.queue(bytes, keyframe, timestamp_us, at) != Queued::Stuck
    }

    pub(crate) fn flush(&mut self) {
        self.decoder.lock().unwrap().flush();
    }
}

/// One decoded audio packet, heard at `present_at_ms`. The stream opens on
/// the first packet and again when the format changes or the route did
/// (a disconnected stream, docs/99 D16); a stream that won't
/// open leaves the broadcast silent, never stopped (R25 Decision 6).
pub(crate) fn play_audio(id: u64, pcm: Pcm, present_at_ms: f64, clock: ViewerClock) {
    let channels = usize::from(pcm.channels);
    // Opening and closing a stream take a while: never under the registry
    // lock, which the UI thread's surface calls and every other tile take.
    let stale = {
        let mut r = registry().lock().unwrap();
        let Some(e) = r.get_mut(&id) else {
            return;
        };
        let fits = e.audio.as_ref().is_some_and(|a| {
            a.rate() == pcm.sample_rate && a.channels() == channels && !a.disconnected()
        });
        if fits {
            if let Some(a) = &e.audio {
                a.push(monotonic_at(present_at_ms, clock), pcm.samples);
            }
            return;
        }
        if monotonic_ns() < e.audio_retry_ns {
            return;
        }
        e.audio.take()
    };
    drop(stale);
    let sink = match AAudioSink::open(pcm.sample_rate, channels) {
        Ok(sink) => sink,
        Err(err) => {
            log::warn!("viewer audio: {err}; next try in a second");
            if let Some(e) = registry().lock().unwrap().get_mut(&id) {
                e.audio_retry_ns = monotonic_ns() + 1_000_000_000;
            }
            return;
        }
    };
    sink.push(monotonic_at(present_at_ms, clock), pcm.samples);
    let mut r = registry().lock().unwrap();
    // The viewer may have gone meanwhile; then the new sink just drops.
    if let Some(e) = r.get_mut(&id)
        && e.audio.is_none()
    {
        e.audio = Some(sink);
    }
}

/// Drops the queued audio (drop to live).
pub(crate) fn flush_audio(id: u64) {
    if let Some(a) = registry()
        .lock()
        .unwrap()
        .get(&id)
        .and_then(|e| e.audio.as_ref())
    {
        a.flush();
    }
}
