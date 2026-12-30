//! The viewer, as the app sees it (docs/67 D3, D15, D16): one [`Viewer`] per
//! watched broadcast, running the Rust session on a thread of its own and
//! handing a [`ViewerListener`] everything already decoded or ready to
//! enqueue:
//!
//! - H.264 as length-prefixed samples, enqueued **compressed** to an
//!   `AVSampleBufferDisplayLayer`, with the parameter sets whenever the
//!   format description must be (re)built;
//! - VP8/VP9 decoded by libvpx and converted to NV12
//!   (`kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange`), with the `vpx`
//!   feature (on by default, docs/99 D15);
//! - Opus decoded to interleaved `f32` PCM.
//!
//! **On Android nothing crosses** (docs/99 D15, D16): every codec is decoded
//! by MediaCodec straight to the `Surface` the app attached for this viewer
//! ([`crate::android`]), and audio plays through AAudio, both from Rust. The
//! listener hears status and stats only; its four media methods are never
//! called there.
//!
//! Every item carries `present_at_ms` on the clock [`viewer_clock_ms`]
//! reads, which the app maps onto its own clock (on iOS, the host clock its
//! `AVSampleBufferRenderSynchronizer` runs on).
//!
//! Callbacks run on the viewer's thread: the app hops to its own queues.

use gawk_viewer::decode::h264::H264Stream;
use gawk_viewer::decode::opus::AudioDecoder;
#[cfg(feature = "vpx")]
use gawk_viewer::decode::vpx::{I420Frame, VpxCodec, VpxDecoder};
use gawk_viewer::pipeline::{PipelineStats, ViewerEvent};
use gawk_viewer::playout::PlayoutPreset;
use gawk_viewer::session::{
    self, Command, EndReason, ViewerClock, ViewerConfig, ViewerSink, ViewerState, WtSubscribeDialer,
};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::mpsc;

static CLOCK: OnceLock<ViewerClock> = OnceLock::new();

fn clock() -> ViewerClock {
    *CLOCK.get_or_init(ViewerClock::new)
}

/// Milliseconds on the clock every `present_at_ms` is on. The app samples it
/// beside the host clock once to map one onto the other.
#[uniffi::export]
pub fn viewer_clock_ms() -> f64 {
    clock().now_ms()
}

/// D15's two presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Preset {
    Balanced,
    LowestLatency,
}

impl From<Preset> for PlayoutPreset {
    fn from(p: Preset) -> Self {
        match p {
            Preset::Balanced => PlayoutPreset::Balanced,
            Preset::LowestLatency => PlayoutPreset::LowestLatency,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct ViewerOptions {
    pub relay_url: String,
    pub broadcast_id: String,
    pub preset: Preset,
    /// Skip certificate verification: a local dev relay only.
    pub insecure: bool,
    /// R74 (docs/76 §6.1 item 5): the server's pinned certificate hashes,
    /// lowercase hex. Empty — the default, so the app may leave it out — is
    /// the system store.
    #[uniffi(default)]
    pub cert_hashes: Vec<String>,
    /// R74 (docs/76 item 43.7): this viewer follows a home relay's
    /// local-relay offer, so every subscribe carries `lr=1`. Set it when
    /// watching on home; leave it off on the PoP the viewer switched to.
    #[uniffi(default)]
    pub follow_offers: bool,
    /// R94 (docs/98 D6): a room camera's view ticket, lowercase hex
    /// (docs/93 D22). Set, the viewer subscribes to a face: the ticket rides
    /// as `camera=`, there is no audio, and a refusal or a coded close
    /// (camera off, access revoked) ends it so the app can decide. Empty —
    /// the default — is an ordinary stream.
    #[uniffi(default)]
    pub camera_ticket: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum ViewerEnd {
    /// 4000: the broadcaster stopped and the relay let the broadcast go.
    BroadcastEnded,
    /// 4006: an operator ended the broadcast.
    TerminatedByOperator,
    NotFound,
    GaveUp,
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum ViewerStatus {
    Connecting,
    Live,
    Reconnecting {
        attempt: u32,
        delay_ms: u64,
        /// 4002: the relay is draining for a planned restart.
        draining: bool,
        /// R74 4012 (docs/76 item 28): the stream is at a LAN party whose
        /// outside viewing is full; the viewer retries every 20 s. Show
        /// [`pop_uplink_full_message`].
        party_full: bool,
    },
    /// R78 (docs/79 D7, D8): the broadcaster stopped (4014). Show the ended
    /// card that says the stream comes back; the core keeps dialling the
    /// code, and [`ViewerStatus::Live`] follows when a broadcast is back.
    BroadcastStopped,
    Ended {
        reason: ViewerEnd,
    },
}

impl From<ViewerState> for ViewerStatus {
    fn from(s: ViewerState) -> Self {
        match s {
            ViewerState::Connecting => Self::Connecting,
            ViewerState::Live => Self::Live,
            ViewerState::Reconnecting {
                attempt,
                delay_ms,
                close_code,
            } => Self::Reconnecting {
                attempt,
                delay_ms,
                draining: close_code == Some(gawk_wire::CLOSE_CODE_SERVER_DRAINING),
                party_full: close_code == Some(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL),
            },
            ViewerState::BroadcastStopped => Self::BroadcastStopped,
            ViewerState::Ended(r) => Self::Ended {
                reason: match r {
                    EndReason::Closed(gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR) => {
                        ViewerEnd::TerminatedByOperator
                    }
                    EndReason::Closed(_) => ViewerEnd::BroadcastEnded,
                    EndReason::NotFound => ViewerEnd::NotFound,
                    EndReason::GaveUp => ViewerEnd::GaveUp,
                    EndReason::Stopped => ViewerEnd::Stopped,
                },
            },
        }
    }
}

/// What `CMVideoFormatDescriptionCreateFromH264ParameterSets` takes.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct H264Format {
    pub sps: Vec<Vec<u8>>,
    pub pps: Vec<Vec<u8>>,
    pub nal_length_size: u8,
}

/// One compressed H.264 access unit, length-prefixed.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct H264Sample {
    pub data: Vec<u8>,
    pub keyframe: bool,
    pub timestamp_us: u64,
    pub present_at_ms: f64,
    /// Rebuild the format description from this before enqueueing.
    pub format: Option<H264Format>,
}

/// One decoded VP8/VP9 frame as NV12 (`420YpCbCr8BiPlanarVideoRange`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct Nv12Frame {
    pub width: u32,
    pub height: u32,
    pub y: Vec<u8>,
    pub y_stride: u32,
    /// Interleaved Cb Cr, `ceil(height / 2)` rows.
    pub uv: Vec<u8>,
    pub uv_stride: u32,
    pub timestamp_us: u64,
    pub present_at_ms: f64,
}

/// One decoded audio packet: interleaved `f32`.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PcmBlock {
    pub sample_rate: u32,
    pub channels: u8,
    pub samples: Vec<f32>,
    pub present_at_ms: f64,
}

/// The stats sheet's numbers (G3, G8).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ViewerStats {
    pub offset_ms: f64,
    pub jitter_ms: Option<f64>,
    pub rtt_ms: Option<f64>,
    pub frames_completed: u64,
    pub frames_dropped: u64,
    pub frames_recovered_by_parity: u64,
    pub gap_resyncs: u64,
    pub drops_to_live: u64,
    pub viewer_count: Option<u32>,
}

impl From<PipelineStats> for ViewerStats {
    fn from(s: PipelineStats) -> Self {
        Self {
            offset_ms: s.offset_ms,
            jitter_ms: s.jitter_ms,
            rtt_ms: s.time_sync_rtt_ms,
            frames_completed: s.reassembly.frames_completed,
            frames_dropped: s.reassembly.frames_dropped_incomplete
                + s.reassembly.frames_dropped_late
                + s.reorder.deltas_dropped
                + s.reorder.keyframe_wait_drops,
            frames_recovered_by_parity: s.reassembly.frames_recovered_by_parity,
            gap_resyncs: s.reorder.gap_resyncs,
            drops_to_live: s.drops_to_live,
            viewer_count: s.viewer_count,
        }
    }
}

/// Implemented by the app (Swift on iOS).
#[uniffi::export(with_foreign)]
pub trait ViewerListener: Send + Sync {
    fn on_status(&self, status: ViewerStatus);
    fn on_h264(&self, sample: H264Sample);
    fn on_nv12(&self, frame: Nv12Frame);
    fn on_audio(&self, pcm: PcmBlock);
    /// Drop everything queued in both renderers.
    fn on_flush(&self);
    /// The broadcast's codec isn't one this player handles.
    fn on_unsupported_codec(&self, codec: String);
    fn on_stats(&self, stats: ViewerStats);
}

/// Which decoder a `DecoderConfig`'s codec gets (docs/99 D15): a pure
/// function of the codec string, whether libvpx is built in, and whether
/// this is Android, so a host test can check Android's configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodePath {
    /// H.264 handed to the app compressed (iOS: `AVSampleBufferDisplayLayer`).
    H264Samples,
    /// VP8/VP9 decoded by libvpx and handed over as NV12.
    Libvpx,
    /// Every codec decoded by MediaCodec in Rust, straight to a `Surface`.
    MediaCodec,
    Unsupported,
}

/// See [`DecodePath`]. Android takes MediaCodec for H.264, VP9 and VP8
/// alike, so with libvpx off a VP8 or VP9 broadcast never reaches
/// `on_unsupported_codec` there (G7).
pub fn decode_path(codec: &str, vpx: bool, android: bool) -> DecodePath {
    let h264 = codec.starts_with("avc1") || codec.starts_with("avc3");
    let vp = codec == "vp8" || codec.starts_with("vp09.");
    if android && (h264 || vp) {
        DecodePath::MediaCodec
    } else if h264 {
        DecodePath::H264Samples
    } else if vp && vpx {
        DecodePath::Libvpx
    } else {
        DecodePath::Unsupported
    }
}

/// [`decode_path`] for this build.
fn this_decode_path(codec: &str) -> DecodePath {
    decode_path(codec, cfg!(feature = "vpx"), cfg!(target_os = "android"))
}

/// The decoder for the config in force.
enum Video {
    None,
    H264(H264Stream),
    #[cfg(feature = "vpx")]
    Vpx(VpxDecoder),
    #[cfg(target_os = "android")]
    MediaCodec(crate::android::VideoOut),
    Unsupported,
}

/// Turns the session's events into what the listener takes.
struct Bridge {
    /// This viewer's [`Viewer::id`]: on Android, what the app's surface is
    /// attached by.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    id: u64,
    listener: Arc<dyn ViewerListener>,
    commands: mpsc::UnboundedSender<Command>,
    state: Mutex<(Video, AudioDecoder)>,
    local: Arc<Mutex<LocalSeen>>,
}

/// R74: what the subscribe sessions said about a party's local relay, for
/// the app to read (the listener is the app's; these ride beside it).
#[derive(Debug, Default)]
struct LocalSeen {
    /// The latest fresh offer, until the app takes it.
    offer: Option<crate::localrelay::LocalRelayOffer>,
    info: Option<crate::localrelay::LocalRelayInfo>,
    /// R100 (docs/103 D3): what the relay said about itself on this
    /// viewer's session.
    identity: Option<crate::reports::SessionIdentity>,
}

impl Bridge {
    fn resync(&self) {
        let _ = self.commands.send(Command::Resync);
    }

    fn on_video(&self, data: &[u8], keyframe: bool, timestamp_us: u64, present_at_ms: f64) {
        let mut state = self.state.lock().unwrap();
        match &mut state.0 {
            Video::H264(stream) => match stream.sample(data) {
                Ok(s) => {
                    let format = if s.format_changed {
                        stream.parameter_sets().map(|ps| H264Format {
                            sps: ps.sps.clone(),
                            pps: ps.pps.clone(),
                            nal_length_size: stream.nal_length_size(),
                        })
                    } else {
                        None
                    };
                    drop(state);
                    self.listener.on_h264(H264Sample {
                        data: s.data,
                        keyframe,
                        timestamp_us,
                        present_at_ms,
                        format,
                    });
                }
                // A frame that can't be framed: freeze to the next keyframe
                // rather than feed a broken chain (favor dropped frames).
                Err(_) => {
                    drop(state);
                    self.resync();
                }
            },
            #[cfg(feature = "vpx")]
            Video::Vpx(dec) => match dec.decode(data) {
                Ok(frames) => {
                    drop(state);
                    for f in frames {
                        self.listener.on_nv12(nv12(&f, timestamp_us, present_at_ms));
                    }
                }
                Err(_) => {
                    drop(state);
                    self.resync();
                }
            },
            #[cfg(target_os = "android")]
            Video::MediaCodec(out) => {
                // A frame MediaCodec can't take (a broken chain, a full
                // queue): freeze to the next keyframe, as above.
                if !out.queue(data, keyframe, timestamp_us, present_at_ms) {
                    drop(state);
                    self.resync();
                }
            }
            Video::None | Video::Unsupported => {}
        }
    }
}

impl ViewerSink for Bridge {
    fn state(&self, state: ViewerState) {
        self.listener.on_status(state.into());
    }

    fn event(&self, event: ViewerEvent) {
        match event {
            ViewerEvent::VideoConfig(c) => {
                let video = match this_decode_path(&c.codec) {
                    DecodePath::H264Samples => H264Stream::new(&c.codec, &c.extradata)
                        .map_or(Video::Unsupported, Video::H264),
                    #[cfg(feature = "vpx")]
                    DecodePath::Libvpx => VpxCodec::from_codec_string(&c.codec)
                        .and_then(|codec| VpxDecoder::new(codec).ok())
                        .map_or(Video::Unsupported, Video::Vpx),
                    #[cfg(target_os = "android")]
                    DecodePath::MediaCodec => {
                        crate::android::VideoOut::new(self.id, &c.codec, &c.extradata, clock())
                            .map_or(Video::Unsupported, Video::MediaCodec)
                    }
                    _ => Video::Unsupported,
                };
                let unsupported = matches!(video, Video::Unsupported);
                self.state.lock().unwrap().0 = video;
                if unsupported {
                    self.listener.on_unsupported_codec(c.codec);
                }
            }
            ViewerEvent::VideoFrame {
                keyframe,
                timestamp_us,
                data,
                present_at_ms,
                ..
            } => self.on_video(&data, keyframe, timestamp_us, present_at_ms),
            ViewerEvent::AudioConfig(c) => {
                let cfg = gawk_wire::AudioConfig {
                    codec: &c.codec,
                    sample_rate: c.sample_rate,
                    channels: c.channels,
                    description: &c.description,
                };
                // Audio never fails a broadcast (R25 Decision 6): a config it
                // can't take leaves the lane silent and video playing.
                let _ = self.state.lock().unwrap().1.configure(&cfg);
            }
            ViewerEvent::Audio {
                packet,
                present_at_ms,
            } => {
                let pcm = self.state.lock().unwrap().1.decode(&packet.payload);
                if let Ok(Some(p)) = pcm {
                    #[cfg(target_os = "android")]
                    crate::android::play_audio(self.id, p, present_at_ms, clock());
                    #[cfg(not(target_os = "android"))]
                    self.listener.on_audio(PcmBlock {
                        sample_rate: p.sample_rate,
                        channels: p.channels,
                        samples: p.samples,
                        present_at_ms,
                    });
                }
            }
            // docs/99 D16's drop to live: on Android the codec and the
            // audio stream are flushed here; elsewhere the app's renderers.
            #[cfg(target_os = "android")]
            ViewerEvent::Flush => {
                if let Video::MediaCodec(out) = &mut self.state.lock().unwrap().0 {
                    out.flush();
                }
                crate::android::flush_audio(self.id);
            }
            #[cfg(not(target_os = "android"))]
            ViewerEvent::Flush => self.listener.on_flush(),
            ViewerEvent::Stats(s) => self.listener.on_stats(s.into()),
            ViewerEvent::LocalRelayOffer(o) => {
                self.local.lock().unwrap().offer = Some((&o).into());
            }
            ViewerEvent::LocalRelay(i) => {
                self.local.lock().unwrap().info = Some((&i).into());
            }
            ViewerEvent::RelayIdentity {
                takes_reports,
                terms_url,
            } => {
                self.local.lock().unwrap().identity = Some(crate::reports::SessionIdentity::new(
                    takes_reports,
                    &terms_url,
                ));
            }
            ViewerEvent::ViewerCount(_)
            | ViewerEvent::TelemetryHello { .. }
            | ViewerEvent::TelemetryEndpoint(_) => {}
        }
    }
}

/// I420 → NV12: the luma rows as they are, the two chroma planes
/// interleaved, every plane tightly packed.
#[cfg(feature = "vpx")]
fn nv12(f: &I420Frame, timestamp_us: u64, present_at_ms: f64) -> Nv12Frame {
    let (w, h) = (f.width, f.height);
    let mut y = Vec::with_capacity(w * h);
    for row in 0..h {
        let start = row * f.y.stride;
        y.extend_from_slice(&f.y.data[start..start + w]);
    }
    let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
    let mut uv = Vec::with_capacity(cw * 2 * ch);
    for row in 0..ch {
        let (u, v) = (row * f.u.stride, row * f.v.stride);
        for col in 0..cw {
            uv.push(f.u.data[u + col]);
            uv.push(f.v.data[v + col]);
        }
    }
    Nv12Frame {
        width: w as u32,
        height: h as u32,
        y,
        y_stride: w as u32,
        uv,
        uv_stride: (cw * 2) as u32,
        timestamp_us,
        present_at_ms,
    }
}

/// One watched broadcast. Dropping it (or [`Viewer::stop`]) ends it.
#[derive(uniffi::Object)]
pub struct Viewer {
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    id: u64,
    commands: mpsc::UnboundedSender<Command>,
    local: Arc<Mutex<LocalSeen>>,
}

/// Viewer IDs, unique in the process (docs/99 D15): how the Android app's
/// JNI entry hands each viewer its `Surface`.
static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// docs/99 D15: the ID the app attaches this viewer's `Surface` by
/// (`attachSurface(id, surface)` through the Android core's JNI entry).
/// Android only, so it never reaches Swift.
#[cfg(target_os = "android")]
#[uniffi::export]
impl Viewer {
    pub fn id(&self) -> u64 {
        self.id
    }

    /// The decoded picture's size, once the decoder has one: MediaCodec
    /// scales a picture to whatever surface it is given, so the player sizes
    /// its surface to this to letterbox rather than stretch.
    pub fn video_size(&self) -> Option<VideoSize> {
        crate::android::video_size(self.id).map(|(width, height)| VideoSize { width, height })
    }
}

/// A decoded picture's size (Android, [`Viewer::video_size`]).
#[cfg(target_os = "android")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct VideoSize {
    pub width: u32,
    pub height: u32,
}

#[uniffi::export]
impl Viewer {
    /// Starts watching; status and media arrive on `listener`.
    #[uniffi::constructor]
    pub fn start(options: ViewerOptions, listener: Arc<dyn ViewerListener>) -> Arc<Self> {
        let (tx, rx) = mpsc::unbounded_channel();
        let local: Arc<Mutex<LocalSeen>> = Arc::default();
        let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        #[cfg(target_os = "android")]
        crate::android::register(id, tx.clone());
        let bridge = Arc::new(Bridge {
            id,
            listener,
            commands: tx.clone(),
            state: Mutex::new((Video::None, AudioDecoder::new())),
            local: local.clone(),
        });
        let cfg = ViewerConfig {
            relay_url: options.relay_url,
            broadcast_id: options.broadcast_id,
            preset: options.preset.into(),
            follow_offers: options.follow_offers,
            camera_ticket: options.camera_ticket,
        };
        let dialer = Arc::new(WtSubscribeDialer {
            origin: gawk_engine::defaults::origin().to_owned(),
            insecure: options.insecure,
            pins: gawk_engine::transport::cert_hashes_from_hex(&options.cert_hashes),
        });
        // One thread, one current-thread runtime per viewer (D12's shape).
        std::thread::Builder::new()
            .name("gawk-viewer".into())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("a tokio runtime");
                rt.block_on(session::run(cfg, dialer, bridge, clock(), rx));
            })
            .expect("spawn the viewer thread");
        Arc::new(Self {
            id,
            commands: tx,
            local,
        })
    }

    /// The renderer put this frame on screen (D15's drop-to-live input).
    pub fn presented(&self, timestamp_us: u64) {
        let _ = self.commands.send(Command::Presented { timestamp_us });
    }

    /// The renderer's queue is too deep: resync at the next keyframe.
    pub fn resync(&self) {
        let _ = self.commands.send(Command::Resync);
    }

    pub fn set_preset(&self, preset: Preset) {
        let _ = self.commands.send(Command::SetPreset(preset.into()));
    }

    pub fn stop(&self) {
        let _ = self.commands.send(Command::Stop);
    }

    /// R74 (docs/76 item 43.3): a fresh local-relay offer home sent on this
    /// viewer's session, taken once: the app probes it
    /// ([`crate::localrelay::probe_local_relay`]) and, when a candidate
    /// answers, watches the same code there — one reconnect. `None` when
    /// there is none new.
    pub fn take_local_relay_offer(&self) -> Option<crate::localrelay::LocalRelayOffer> {
        self.local.lock().unwrap().offer.take()
    }

    /// R74 (docs/76 item 45): what the PoP this viewer watches on says
    /// about itself (`0x18`), if it is one.
    pub fn local_relay(&self) -> Option<crate::localrelay::LocalRelayInfo> {
        self.local.lock().unwrap().info.clone()
    }

    /// R100 (docs/103 D3, D19): what the relay said about itself on this
    /// viewer's session; Report is offered only when it says it takes
    /// reports ([`crate::reports::offers_report`]).
    pub fn relay_identity(&self) -> Option<crate::reports::SessionIdentity> {
        self.local.lock().unwrap().identity.clone()
    }

    /// R100 (docs/103 D4): reports this stream to the server's operator on
    /// the session in hand and waits for the relay's ack, at most ten
    /// seconds. Blocking: call it off the main thread.
    pub fn report(
        &self,
        category: crate::reports::ReportCategory,
        note: String,
    ) -> Result<(), crate::reports::ReportError> {
        use crate::reports::ReportError;
        if note.chars().count() > gawk_wire::MAX_REPORT_NOTE_CHARS {
            return Err(ReportError::Malformed);
        }
        let (req, answer) = session::ReportRequest::new(category.wire(), note);
        self.commands
            .send(Command::Report(req))
            .map_err(|_| ReportError::NoAnswer)?;
        let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
        else {
            return Err(ReportError::NoAnswer);
        };
        // The session bounds the exchange itself; this bounds a report that
        // waits in the queue while the viewer redials. The timeout is built
        // inside `block_on`: it needs a current runtime, and the app's
        // calling thread has none.
        match rt.block_on(async {
            tokio::time::timeout(crate::reports::REPORT_ACK_TIMEOUT, answer).await
        }) {
            Ok(Ok(Ok(()))) => Ok(()),
            _ => Err(ReportError::NoAnswer),
        }
    }
}

impl Drop for Viewer {
    fn drop(&mut self) {
        let _ = self.commands.send(Command::Stop);
        #[cfg(target_os = "android")]
        crate::android::unregister(self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(feature = "vpx")]
    use gawk_viewer::decode::vpx::Plane;

    /// docs/99 D15: Android decodes every codec with MediaCodec, so with
    /// libvpx off a VP8 or VP9 config selects MediaCodec and never reaches
    /// `on_unsupported_codec`; elsewhere H.264 goes to the app compressed
    /// and VP8/VP9 need libvpx. Runs with `vpx` off too (rust-core.yml's
    /// `--no-default-features` step).
    #[test]
    fn android_takes_media_codec_for_every_codec_with_libvpx_off() {
        for codec in ["vp8", "vp09.00.10.08", "avc1.42E01F", "avc3.640028"] {
            assert_eq!(
                decode_path(codec, false, true),
                DecodePath::MediaCodec,
                "{codec}"
            );
        }
        assert_eq!(
            decode_path("av01.0.04M.08", false, true),
            DecodePath::Unsupported
        );
        // Elsewhere: H.264 compressed to the app, VP8/VP9 only with libvpx.
        assert_eq!(
            decode_path("avc1.42E01F", true, false),
            DecodePath::H264Samples
        );
        assert_eq!(decode_path("vp8", true, false), DecodePath::Libvpx);
        assert_eq!(
            decode_path("vp09.00.10.08", false, false),
            DecodePath::Unsupported
        );
        // This build's own answer follows its features and target.
        let vp9 = this_decode_path("vp09.00.10.08");
        if cfg!(target_os = "android") {
            assert_eq!(vp9, DecodePath::MediaCodec);
        } else if cfg!(feature = "vpx") {
            assert_eq!(vp9, DecodePath::Libvpx);
        } else {
            assert_eq!(vp9, DecodePath::Unsupported);
        }
    }

    #[cfg(feature = "vpx")]
    #[test]
    fn nv12_packs_luma_and_interleaves_chroma() {
        // 3×3 with padded strides: chroma is ceil(3/2) = 2 square.
        let plane = |stride, w, rows, base: u8| Plane {
            data: (0..stride * rows).map(|i| base + i as u8).collect(),
            stride,
            width: w,
            rows,
        };
        let f = I420Frame {
            width: 3,
            height: 3,
            y: plane(4, 3, 3, 0),
            u: plane(3, 2, 2, 100),
            v: plane(3, 2, 2, 200),
        };
        let out = nv12(&f, 7, 1.5);
        assert_eq!(out.y, [0, 1, 2, 4, 5, 6, 8, 9, 10]);
        assert_eq!(out.uv, [100, 200, 101, 201, 103, 203, 104, 204]);
        assert_eq!((out.y_stride, out.uv_stride), (3, 4));
        assert_eq!((out.width, out.height, out.timestamp_us), (3, 3, 7));
    }

    #[test]
    fn statuses_name_the_terminal_codes() {
        let s: ViewerStatus = ViewerState::Ended(EndReason::Closed(
            gawk_wire::CLOSE_CODE_TERMINATED_BY_OPERATOR,
        ))
        .into();
        assert_eq!(
            s,
            ViewerStatus::Ended {
                reason: ViewerEnd::TerminatedByOperator
            }
        );
        let s: ViewerStatus = ViewerState::Reconnecting {
            attempt: 1,
            delay_ms: 0,
            close_code: Some(gawk_wire::CLOSE_CODE_SERVER_DRAINING),
        }
        .into();
        assert!(matches!(
            s,
            ViewerStatus::Reconnecting {
                draining: true,
                party_full: false,
                ..
            }
        ));
        // R78 (docs/79 D7): a stopped broadcaster is its own status, not an
        // end: the player waits on the code.
        let s: ViewerStatus = ViewerState::BroadcastStopped.into();
        assert_eq!(s, ViewerStatus::BroadcastStopped);
        // R74 (docs/76 item 28): 4012 waits with its own copy, 20 s apart.
        let s: ViewerStatus = ViewerState::Reconnecting {
            attempt: 1,
            delay_ms: 20_000,
            close_code: Some(gawk_wire::CLOSE_CODE_POP_UPLINK_FULL),
        }
        .into();
        assert_eq!(
            s,
            ViewerStatus::Reconnecting {
                attempt: 1,
                delay_ms: 20_000,
                draining: false,
                party_full: true,
            }
        );
    }
}
