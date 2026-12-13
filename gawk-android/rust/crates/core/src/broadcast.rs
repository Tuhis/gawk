//! The broadcaster, as Kotlin sees it (docs/99 D9–D14): one [`Broadcaster`]
//! per broadcast, the shared run loop (`gawk_client::broadcast`) with the
//! Android media pipeline in front.
//!
//! **Video never crosses into Kotlin.** The broadcaster owns a persistent
//! input surface (D9); Kotlin takes it through the JNI entry
//! (`NativeBridge.inputSurface(id)`) and points the MediaProjection's
//! VirtualDisplay (or, in a debug build, the synthetic source) at it, sized
//! by [`Broadcaster::plan`]. Frames go GPU → MediaCodec → the engine.
//! Rotation (D11) is [`Broadcaster::display_resized`]: a new encoder on the
//! same surface, inside the same publish session, and the size the
//! VirtualDisplay is resized to.
//!
//! Audio does cross: playback capture's float PCM with its monotonic
//! timestamp ([`Broadcaster::push_audio`], D12).
//!
//! One clock (D9): VirtualDisplay buffers, `AudioRecord`'s monotonic
//! timestamps and Rust's `Instant` are all `CLOCK_MONOTONIC`, mapped onto
//! the session clock by one mapper.

use crate::pcm::{f32_samples, to_stereo};
use gawk_audio::lane::{Block, Lane};
use gawk_client::broadcast::resample::Resampler;
use gawk_client::broadcast::rung::{Quality as RungQuality, Rung};
use gawk_client::broadcast::{
    BroadcastCore, BroadcastCounters, BroadcastListener, BroadcastOptions, MediaPipeline,
    PipelineCounters, PipelineFactory, Quality,
};
use gawk_encode::mediacodec::{EncodedAu, SurfaceEncoder, Window, persistent_surface};
use gawk_encode::mediacodec_policy::{
    self as policy, EncodeParams, EncoderInfo, Step, Trial, Verdict,
};
use gawk_engine::clock::{Clock, QpcMapper};
use gawk_engine::gate::FrameGate;
use gawk_engine::media::AccessUnit;
use gawk_engine::sender::Sender;
use gawk_viewer::output::aaudio::monotonic_ns;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::oneshot;

/// What `MediaCodecList` says about one `video/avc` encoder (D10): facts
/// only, every decision about them is `mediacodec_policy`'s.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct EncoderDescription {
    pub name: String,
    pub hardware: bool,
    pub cbr: bool,
    pub profiles: Vec<i32>,
}

impl From<&EncoderDescription> for EncoderInfo {
    fn from(e: &EncoderDescription) -> Self {
        EncoderInfo {
            name: e.name.clone(),
            hardware: e.hardware,
            cbr: e.cbr,
            profiles: e.profiles.clone(),
        }
    }
}

/// A capture size: what the VirtualDisplay is created or resized at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct CaptureSize {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Error, thiserror::Error)]
pub enum BroadcastStartError {
    /// No encoder may run (D10's refusal, shown as is).
    #[error("{reason}")]
    NoEncoder { reason: String },
    #[error("{reason}")]
    Surface { reason: String },
}

/// Why this device can't broadcast, before asking for consent; `None` when
/// it can. `allow_software`: an emulator in a debug build (D10).
#[uniffi::export]
pub fn encoder_refusal(encoders: Vec<EncoderDescription>, allow_software: bool) -> Option<String> {
    let list: Vec<EncoderInfo> = encoders.iter().map(Into::into).collect();
    policy::candidates(&list, allow_software, gawk_engine::defaults::APP_URL).err()
}

/// The broadcasters' input surfaces by ID, for the JNI entry.
fn surfaces() -> &'static Mutex<HashMap<u64, Window>> {
    static S: OnceLock<Mutex<HashMap<u64, Window>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// The persistent input surface of broadcaster `id`, for the JNI entry.
pub(crate) fn input_surface(id: u64) -> Option<Window> {
    surfaces().lock().unwrap().get(&id).cloned()
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// What every pipeline of one broadcast shares: the encoders it may try,
/// the surface, and the display's size.
struct Settings {
    candidates: Vec<EncoderInfo>,
    surface: Window,
    /// The display's size as captured (before the rung's fit).
    display: Mutex<(u32, u32)>,
    /// The cascade's (encoder, step) that worked, tried first next time
    /// (re-verified, never trusted: the trial gate still judges it).
    last_good: Mutex<Option<(usize, usize)>>,
    /// One build at a time across the broadcast's pipelines: a rotation
    /// and a codec error can both ask for one, and a quality change starts
    /// a new pipeline while the old one may still be in a trial. Two
    /// cascades on one surface fight over it.
    building: tokio::sync::Mutex<()>,
}

/// One broadcast. [`Broadcaster::stop`] ends it cleanly.
#[derive(uniffi::Object)]
pub struct Broadcaster {
    id: u64,
    core: BroadcastCore<AndroidPipeline>,
    settings: Arc<Settings>,
}

#[uniffi::export]
impl Broadcaster {
    /// Starts the publish session. `encoders` is `MediaCodecList`'s
    /// `video/avc` encoders, `allow_software` true only on an emulator in a
    /// debug build (D10), and the display size is the one to capture.
    #[uniffi::constructor]
    pub fn start(
        options: BroadcastOptions,
        encoders: Vec<EncoderDescription>,
        allow_software: bool,
        display_width: u32,
        display_height: u32,
        listener: Arc<dyn BroadcastListener>,
    ) -> Result<Arc<Self>, BroadcastStartError> {
        let list: Vec<EncoderInfo> = encoders.iter().map(Into::into).collect();
        let candidates = policy::candidates(&list, allow_software, gawk_engine::defaults::APP_URL)
            .map_err(|reason| BroadcastStartError::NoEncoder { reason })?;
        let surface =
            persistent_surface().map_err(|reason| BroadcastStartError::Surface { reason })?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        surfaces().lock().unwrap().insert(id, surface.clone());
        let settings = Arc::new(Settings {
            candidates,
            surface,
            display: Mutex::new((display_width, display_height)),
            last_good: Mutex::new(None),
            building: tokio::sync::Mutex::new(()),
        });
        let factory: PipelineFactory<AndroidPipeline> = {
            let settings = settings.clone();
            Arc::new(move |sender, rt, clock, quality| {
                AndroidPipeline::new(sender, rt, clock, quality, settings.clone())
            })
        };
        Ok(Arc::new(Self {
            id,
            core: BroadcastCore::start(options, listener, factory, env!("CARGO_PKG_VERSION")),
            settings,
        }))
    }

    /// The ID the JNI entry hands this broadcast's input surface out by.
    pub fn id(&self) -> u64 {
        self.id
    }

    /// The size to create the VirtualDisplay at for a `width` × `height`
    /// display, at `quality`: the rung's fit (D11).
    pub fn plan(&self, width: u32, height: u32, quality: Quality) -> CaptureSize {
        let r = RungQuality::from(quality).rung(width, height);
        CaptureSize {
            width: r.width,
            height: r.height,
        }
    }

    /// The size the live encoder runs at: Kotlin resizes the VirtualDisplay
    /// to it when it changes (a quality change builds a new pipeline at a
    /// new rung). `None` before an encoder runs.
    pub fn capture_size(&self) -> Option<CaptureSize> {
        let r = self.core.pipeline()?.rung()?;
        Some(CaptureSize {
            width: r.width,
            height: r.height,
        })
    }

    /// The display changed size (`onCapturedContentResize`, debounced by
    /// Kotlin; D11's rotation): a new encoder on the same surface, inside the
    /// same publish session, opening on an IDR. Returns the size to resize
    /// the VirtualDisplay to.
    pub fn display_resized(&self, width: u32, height: u32) -> CaptureSize {
        *self.settings.display.lock().unwrap() = (width, height);
        match self.core.pipeline() {
            Some(p) => {
                let r = p.quality.rung(width, height);
                p.rebuild();
                CaptureSize {
                    width: r.width,
                    height: r.height,
                }
            }
            None => {
                let r = RungQuality::Standard.rung(width, height);
                CaptureSize {
                    width: r.width,
                    height: r.height,
                }
            }
        }
    }

    /// One block of playback-captured audio (D12): interleaved float PCM
    /// as `AudioRecord` delivered it, as little-endian bytes (a `ByteArray`
    /// in Kotlin, not a list of boxed floats), and the `CLOCK_MONOTONIC`
    /// time of its first frame.
    pub fn push_audio(&self, pcm: Vec<u8>, channels: u32, sample_rate: u32, timestamp_ns: i64) {
        if let Some(p) = self.core.pipeline() {
            let samples = f32_samples(&pcm);
            p.push_audio(&samples, channels as usize, sample_rate, timestamp_ns);
        }
    }

    /// D12: playback capture delivered only digital silence for 5 s while
    /// capturing ("No app audio": the game opted out, or nothing plays).
    pub fn app_audio_silent(&self) -> bool {
        self.core
            .pipeline()
            .is_some_and(|p| p.audio.lock().unwrap().silent_ns >= SILENT_NS)
    }

    /// The encoder in use, for the stats sheet ("c2.qti.avc.encoder", and
    /// whether it is a software one on an emulator).
    pub fn encoder_name(&self) -> String {
        self.core
            .pipeline()
            .map(|p| p.encoder_name())
            .unwrap_or_default()
    }

    pub fn local_relay(&self) -> Option<gawk_client::localrelay::LocalRelayInfo> {
        self.core.local_relay()
    }

    pub fn take_local_relay_offer(&self) -> Option<gawk_client::localrelay::LocalRelayOffer> {
        self.core.take_local_relay_offer()
    }

    /// "active", "unavailable", "error" or "off".
    pub fn audio_state(&self) -> String {
        self.core.audio_state()
    }

    pub fn counters(&self) -> BroadcastCounters {
        self.core.counters()
    }

    /// The default network changed (D18): reconnect with the resume token.
    pub fn path_changed(&self) {
        self.core.path_changed();
    }

    pub fn force_idr(&self) {
        self.core.force_idr();
    }

    /// A quality change while live (docs/70 D12); Kotlin then resizes the
    /// VirtualDisplay to [`Broadcaster::capture_size`].
    pub fn set_quality(&self, quality: Quality) {
        self.core.set_quality(quality);
    }

    pub fn room_join(&self, code: String, attach_secret: String, creator_token_hex: String) {
        self.core.room_join(code, attach_secret, creator_token_hex);
    }

    pub fn room_create(&self) {
        self.core.room_create(false, false);
    }

    pub fn room_leave(&self) {
        self.core.room_leave();
    }

    pub fn room_remove(&self, broadcast_id: String) {
        self.core.room_remove(broadcast_id);
    }

    pub fn room_end(&self) {
        self.core.room_end();
    }

    pub fn room_set_nickname(&self, nickname: String) {
        self.core.room_set_nickname(nickname);
    }

    /// Ends the broadcast cleanly; the relay keeps the code for its grace
    /// (D14: the system's Stop, a revocation, leaving).
    pub fn stop(&self) {
        self.core.stop();
    }

    /// The app's Stop button (R78, docs/79 D9): ends it for viewers now.
    pub fn end(&self) {
        self.core.end();
    }
}

impl Drop for Broadcaster {
    fn drop(&mut self) {
        surfaces().lock().unwrap().remove(&self.id);
    }
}

/// 5 s of digital silence (D12).
const SILENT_NS: i64 = 5_000_000_000;

/// The live encoder and what it runs at.
struct Lineage {
    encoder: SurfaceEncoder,
    rung: Rung,
    /// Which encoder this is (every cascade step started gets a new one):
    /// only the live encoder's error rebuilds.
    serial: u64,
}

static NEXT_ENCODER: AtomicU64 = AtomicU64::new(1);

struct Video {
    lineage: Option<Lineage>,
    /// Bumped by every build: output from an older encoder is dropped.
    generation: u64,
    /// The first lineage names the codec; later ones restart it.
    lineages: u64,
}

struct Audio {
    lane: Option<Lane>,
    resampler: Option<Resampler>,
    stereo: Vec<f32>,
    resampled: Vec<f32>,
    bytes: Vec<u8>,
    state: &'static str,
    /// How long playback capture has been all zeros.
    silent_ns: i64,
}

/// See the module docs.
pub struct AndroidPipeline {
    sender: Arc<Sender>,
    rt: tokio::runtime::Handle,
    clock: Arc<dyn Clock>,
    mapper: QpcMapper,
    quality: RungQuality,
    settings: Arc<Settings>,
    gate: Arc<Mutex<FrameGate>>,
    notify: Arc<tokio::sync::Notify>,
    send_task: tokio::task::JoinHandle<()>,
    video: Arc<Mutex<Video>>,
    audio: Mutex<Audio>,
    failed: Arc<Mutex<Option<String>>>,
    retired: Arc<Mutex<bool>>,
    encoded: Arc<AtomicU64>,
    encoder_restarts: Arc<AtomicU64>,
    encoder_name: Arc<Mutex<String>>,
    /// The verdict channel of the encoder on trial, if one is: `close`
    /// rejects it so the trial's encoder lets go of the surface at once,
    /// not at its timeout, while the successor waits on `building`.
    trial_verdict: Mutex<Option<VerdictSlot>>,
}

type VerdictSlot = Arc<Mutex<Option<oneshot::Sender<Verdict>>>>;

impl AndroidPipeline {
    fn new(
        sender: Arc<Sender>,
        rt: tokio::runtime::Handle,
        clock: Arc<dyn Clock>,
        quality: RungQuality,
        settings: Arc<Settings>,
    ) -> Arc<Self> {
        let gate = Arc::new(Mutex::new(FrameGate::new()));
        let notify = Arc::new(tokio::sync::Notify::new());
        let send_task = {
            let (gate, notify, sender) = (gate.clone(), notify.clone(), sender.clone());
            rt.spawn(async move {
                loop {
                    notify.notified().await;
                    loop {
                        let au = gate.lock().unwrap().pop();
                        match au {
                            Some(au) => sender.send_video(au).await,
                            None => break,
                        }
                    }
                }
            })
        };
        let lane = Lane::new("playback-capture").ok();
        // One clock (D9): CLOCK_MONOTONIC in 100 ns ticks against the
        // session clock, sampled back to back.
        let mapper = QpcMapper::new(monotonic_ns() / 100, clock.now_us());
        let p = Arc::new(Self {
            sender,
            rt,
            clock,
            mapper,
            quality,
            settings,
            gate,
            notify,
            send_task,
            video: Arc::new(Mutex::new(Video {
                lineage: None,
                generation: 0,
                lineages: 0,
            })),
            audio: Mutex::new(Audio {
                state: if lane.is_some() {
                    "active"
                } else {
                    "unavailable"
                },
                lane,
                resampler: None,
                stereo: Vec::new(),
                resampled: Vec::new(),
                bytes: Vec::new(),
                silent_ns: 0,
            }),
            failed: Arc::default(),
            retired: Arc::default(),
            encoded: Arc::default(),
            encoder_restarts: Arc::default(),
            encoder_name: Arc::default(),
            trial_verdict: Mutex::new(None),
        });
        p.rebuild();
        p
    }

    /// Builds the encoder for the display's current size: the cascade with
    /// its trial gate (D10), on the broadcast's runtime. A persistent
    /// surface feeds one encoder at a time, so the old one stops first.
    fn rebuild(self: &Arc<Self>) {
        let this = self.clone();
        self.rt.spawn(async move { this.build(None).await });
    }

    /// Boxed: a codec error rebuilds from the encoder's own callback, so the
    /// future names itself.
    /// `failed`: the serial of an encoder that reported an error; the
    /// rebuild happens only while that encoder is still the live one.
    fn build(
        self: Arc<Self>,
        failed: Option<u64>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
        Box::pin(async move {
            let _one = self.settings.building.lock().await;
            if let Some(serial) = failed
                && self
                    .video
                    .lock()
                    .unwrap()
                    .lineage
                    .as_ref()
                    .is_none_or(|l| l.serial != serial)
            {
                return;
            }
            // Counted only for the live encoder's error: a rejected trial
            // encoder's late error (its stop, say) isn't a restart.
            if failed.is_some() {
                self.encoder_restarts.fetch_add(1, Ordering::Relaxed);
            }
            self.build_inner().await
        })
    }

    async fn build_inner(self: &Arc<Self>) {
        let (dw, dh) = *self.settings.display.lock().unwrap();
        let rung = self.quality.rung(dw, dh);
        let params = EncodeParams {
            width: rung.width,
            height: rung.height,
            fps: rung.fps,
            peak_bitrate_bps: rung.peak_bitrate_bps,
        };
        let (generation, old) = {
            let mut v = self.video.lock().unwrap();
            v.generation += 1;
            (v.generation, v.lineage.take())
        };
        // Stopped outside the lock: stopping waits for the encoder's
        // callbacks, which take it.
        drop(old);
        let mut order: Vec<(usize, usize)> = Vec::new();
        if let Some(lg) = *self.settings.last_good.lock().unwrap() {
            order.push(lg);
        }
        for (ci, c) in self.settings.candidates.iter().enumerate() {
            for si in 0..policy::steps(c).len() {
                if Some((ci, si)) != order.first().copied() {
                    order.push((ci, si));
                }
            }
        }
        let mut tried = Vec::new();
        for (ci, si) in order {
            if *self.retired.lock().unwrap() || self.video.lock().unwrap().generation != generation
            {
                return;
            }
            let cand = &self.settings.candidates[ci];
            let step = policy::steps(cand)[si];
            match self
                .try_step(self, cand, &step, &params, rung, generation)
                .await
            {
                // Superseded mid-trial (a newer build or a close): not a
                // lineage, so nothing to remember.
                Ok(false) => return,
                Ok(true) => {
                    *self.settings.last_good.lock().unwrap() = Some((ci, si));
                    *self.encoder_name.lock().unwrap() = format!(
                        "MediaCodec H.264 ({}{})",
                        cand.name,
                        if cand.hardware { "" } else { ", software" }
                    );
                    return;
                }
                Err(why) => {
                    log::warn!("encoder {} step {si}: {why}", cand.name);
                    tried.push(format!("{} step {si}: {why}", cand.name));
                }
            }
        }
        // The old encoder was stopped before the cascade (the surface feeds
        // one at a time), so a rebuild that finds none leaves no video:
        // the broadcast ends on it rather than staying Live with nothing.
        let what = if self.video.lock().unwrap().lineages == 0 {
            "no encoder worked".to_string()
        } else {
            format!("no encoder for {}x{}", rung.width, rung.height)
        };
        self.failed
            .lock()
            .unwrap()
            .get_or_insert(format!("{what}: {}", tried.join("; ")));
    }

    /// One cascade step: started, then judged by the trial gate on what it
    /// outputs in its first second. Accepted, it becomes the lineage.
    async fn try_step(
        &self,
        this: &Arc<Self>,
        cand: &EncoderInfo,
        step: &Step,
        params: &EncodeParams,
        rung: Rung,
        generation: u64,
    ) -> Result<bool, String> {
        let serial = NEXT_ENCODER.fetch_add(1, Ordering::Relaxed);
        let (verdict_tx, mut verdict_rx) = oneshot::channel::<Verdict>();
        let verdict_tx: VerdictSlot = Arc::new(Mutex::new(Some(verdict_tx)));
        *self.trial_verdict.lock().unwrap() = Some(verdict_tx.clone());
        // `close` sets `retired` before it looks for a slot: so either it saw
        // this one, or this sees it retired and starts no encoder (which
        // would hold the surface through a 1 s trial nobody judges).
        if *self.retired.lock().unwrap() {
            self.trial_verdict.lock().unwrap().take();
            return Ok(false);
        }
        let trial = Arc::new(Mutex::new(Some(Trial::new(self.clock.now_us()))));
        let on_au = {
            let (video, retired) = (self.video.clone(), self.retired.clone());
            let (gate, notify, sender) =
                (self.gate.clone(), self.notify.clone(), self.sender.clone());
            let (encoded, mapper) = (self.encoded.clone(), self.mapper);
            let (trial, verdict_tx) = (trial.clone(), verdict_tx.clone());
            Box::new(move |au: EncodedAu| {
                // Held through the sender calls: a retired pipeline's late
                // output must not rename the successor's codec.
                let closed = retired.lock().unwrap();
                if *closed {
                    return;
                }
                let mut v = video.lock().unwrap();
                if v.generation != generation {
                    return;
                }
                let mut trial = trial.lock().unwrap();
                if let Some(t) = trial.as_mut() {
                    // A trial whose verdict channel is gone was decided
                    // elsewhere (its timeout, an error, a close): this
                    // encoder is on its way out, so nothing of it is sent.
                    let mut slot = verdict_tx.lock().unwrap();
                    if slot.is_none() {
                        return;
                    }
                    let verdict = t.on_output(&au.data);
                    match &verdict {
                        Verdict::Pending => {}
                        Verdict::Accept { codec_string } => {
                            // The first lineage names the codec; a rotation
                            // or a rebuild restarts it on the same session
                            // (docs/67 D9).
                            if v.lineages == 0 {
                                sender.set_codec(codec_string);
                            } else {
                                sender.restart_codec(codec_string);
                            }
                            v.lineages += 1;
                        }
                        Verdict::Reject(_) => {}
                    }
                    let done = !matches!(verdict, Verdict::Pending);
                    let accepted = matches!(verdict, Verdict::Accept { .. });
                    if done && let Some(tx) = slot.take() {
                        let _ = tx.send(verdict);
                    }
                    drop(slot);
                    if !accepted {
                        return;
                    }
                    // The verdict is in: the trial ends here, under its
                    // lock, so the AUs that follow before `try_step` wakes
                    // pass straight through rather than read as Pending
                    // and vanish ahead of the gate (a gap viewers can't see).
                    *trial = None;
                }
                drop(trial);
                drop(v);
                encoded.fetch_add(1, Ordering::Relaxed);
                gate.lock().unwrap().offer(AccessUnit {
                    data: au.data,
                    timestamp_us: mapper.to_session_us(au.pts_us as i64 * 10),
                    keyframe: au.keyframe,
                });
                notify.notify_one();
            }) as Box<dyn Fn(EncodedAu) + Send + Sync>
        };
        let on_error = {
            let weak = Arc::downgrade(this);
            let rt = self.rt.clone();
            let verdict_tx = verdict_tx.clone();
            Box::new(move |e: String| {
                log::warn!("{e}");
                // In its trial, an error refuses the step at once (a stale
                // frame of the old size, after a rotation).
                if let Some(tx) = verdict_tx.lock().unwrap().take() {
                    let _ = tx.send(Verdict::Reject(e));
                    return;
                }
                // Live: rebuild, on the broadcast's runtime, if this is
                // still the live encoder.
                let weak = weak.clone();
                rt.spawn(async move {
                    if let Some(p) = weak.upgrade() {
                        p.build(Some(serial)).await;
                    }
                });
            }) as Box<dyn Fn(String) + Send + Sync>
        };
        let encoder = SurfaceEncoder::start(
            &cand.name,
            step,
            params,
            &self.settings.surface,
            on_au,
            on_error,
        )?;
        log::info!(
            "encoder {} started at {}x{} ({step:?})",
            cand.name,
            params.width,
            params.height
        );
        // The trial: the first output decides, or a second of nothing.
        let verdict = tokio::select! {
            v = &mut verdict_rx => v.unwrap_or(Verdict::Reject("trial abandoned".into())),
            _ = tokio::time::sleep(std::time::Duration::from_micros(policy::TRIAL_TIMEOUT_US)) => {
                // Taking the channel closes the trial to late output. If it
                // was already taken, a verdict raced the timer: use it.
                if verdict_tx.lock().unwrap().take().is_some() {
                    Verdict::Reject("no output within 1 s".into())
                } else {
                    verdict_rx
                        .try_recv()
                        .unwrap_or(Verdict::Reject("trial abandoned".into()))
                }
            }
        };
        self.trial_verdict.lock().unwrap().take();
        log::info!("encoder {}: {verdict:?}", cand.name);
        match verdict {
            Verdict::Accept { .. } => {
                trial.lock().unwrap().take();
                let mut v = self.video.lock().unwrap();
                if v.generation != generation {
                    return Ok(false);
                }
                // Every lineage opens on an IDR; the trial saw it.
                v.lineage = Some(Lineage {
                    encoder,
                    rung,
                    serial,
                });
                Ok(true)
            }
            Verdict::Reject(why) => Err(why),
            Verdict::Pending => Err("undecided".into()),
        }
    }

    fn push_audio(&self, samples: &[f32], channels: usize, rate: u32, timestamp_ns: i64) {
        if channels == 0 || rate == 0 {
            return;
        }
        let frames = samples.len() / channels;
        let ts = self.mapper.to_session_us(timestamp_ns / 100);
        let mut a = self.audio.lock().unwrap();
        let a = &mut *a;
        if a.lane.is_none() {
            return;
        }
        let block_ns = frames as i64 * 1_000_000_000 / i64::from(rate);
        if samples.iter().all(|&s| s == 0.0) {
            a.silent_ns = a.silent_ns.saturating_add(block_ns);
        } else {
            a.silent_ns = 0;
        }
        a.stereo.clear();
        to_stereo(samples, channels, &mut a.stereo);
        if a.resampler.as_ref().is_none_or(|r| r.in_rate() != rate) {
            match Resampler::new(rate) {
                Ok(r) => a.resampler = Some(r),
                Err(e) => {
                    a.lane = None;
                    a.state = "error";
                    log::warn!("audio: {e}; broadcast continues without audio");
                    return;
                }
            }
        }
        a.resampled.clear();
        if let Some(r) = a.resampler.as_mut() {
            r.process(&a.stereo, &mut a.resampled);
        }
        a.bytes.clear();
        a.bytes
            .extend(a.resampled.iter().flat_map(|s| s.to_le_bytes()));
        let out_frames = a.resampled.len() / 2;
        let bufs = [a.bytes.as_slice()];
        let block = Block::f32_stereo(&bufs, out_frames, ts);
        let Some(lane) = a.lane.as_mut() else { return };
        let out = lane.feed(Ok(block));
        if let Some(format) = out.advertise {
            self.sender.set_audio_format(format);
        }
        for packet in out.packets {
            self.sender.send_audio(packet);
        }
        if let Some(why) = out.failed {
            log::warn!("audio: {why}; broadcast continues without audio");
            a.state = "error";
        }
    }
}

impl MediaPipeline for AndroidPipeline {
    fn counters(&self) -> PipelineCounters {
        let v = self.video.lock().unwrap();
        let (width, height) = v
            .lineage
            .as_ref()
            .map_or((0, 0), |l| (l.rung.width, l.rung.height));
        let encoded = self.encoded.load(Ordering::Relaxed);
        // Surface input has no per-frame hook (D9): what came out of the
        // encoder is what was captured and admitted.
        PipelineCounters {
            pushed: encoded,
            admitted: encoded,
            encoded,
            encoder_restarts: self.encoder_restarts.load(Ordering::Relaxed),
            width,
            height,
            ..PipelineCounters::default()
        }
    }

    fn rung(&self) -> Option<Rung> {
        self.video.lock().unwrap().lineage.as_ref().map(|l| l.rung)
    }

    fn audio_state(&self) -> &'static str {
        self.audio.lock().unwrap().state
    }

    fn force_idr(&self) {
        if let Some(l) = &self.video.lock().unwrap().lineage {
            l.encoder.request_idr();
        }
    }

    fn take_failure(&self) -> Option<String> {
        self.failed.lock().unwrap().take()
    }

    fn close(&self) {
        *self.retired.lock().unwrap() = true;
        // An encoder still on trial holds the surface until its verdict:
        // reject it now, so the successor's cascade finds the surface free.
        let trial = self.trial_verdict.lock().unwrap().take();
        if let Some(tx) = trial.and_then(|slot| slot.lock().unwrap().take()) {
            let _ = tx.send(Verdict::Reject("pipeline closed".into()));
        }
        let old = {
            let mut v = self.video.lock().unwrap();
            v.generation += 1;
            v.lineage.take()
        };
        // Stopped outside the lock (see `build`), and before the successor
        // takes the surface.
        drop(old);
        {
            let mut a = self.audio.lock().unwrap();
            a.lane = None;
            a.state = "off";
        }
        self.send_task.abort();
    }

    fn encoder_name(&self) -> String {
        self.encoder_name.lock().unwrap().clone()
    }

    fn capture_path(&self) -> Option<String> {
        None
    }
}

impl Drop for AndroidPipeline {
    fn drop(&mut self) {
        // The live encoder's output closure holds `video`, which holds the
        // encoder: only taking the lineage breaks that cycle, and only
        // `restart()` closes a pipeline, so every other end path (Stop,
        // End, a failure) would leak a started codec and its thread.
        // `close` is idempotent.
        self.close();
    }
}
