//! The broadcaster, as Swift sees it (docs/67 D6–D12, D17, D19, D21): one
//! [`Broadcaster`] per broadcast, the shared run loop
//! (`gawk_client::broadcast::BroadcastCore`, docs/99 D25) with the iOS media
//! pipeline in front.
//!
//! The capture code (ScreenCaptureKit, or D27's debug test source) asks
//! [`Broadcaster::plan`] what to make of each captured frame, converts it
//! upright into that size, and pushes it with [`Broadcaster::push_video`].
//! Pixel buffers cross the boundary as an opaque handle (the
//! `CVPixelBuffer`'s address, valid for the call: VideoToolbox retains what
//! it encodes), so neither side sees the other's object model (D3).
//!
//! Everything else — the options, statuses, counters, room events and the
//! listener, identity, quality changes, the room and the Upload row — is the
//! shared run loop's, moved to `gawk-client` in R96 so the Android app runs
//! the same one. The types are re-exported here under their old paths, and
//! Swift sees them unchanged.

use gawk_broadcast::audio::Asbd;
use gawk_broadcast::pipeline::Pipeline;
use gawk_broadcast::rotation::Rotation;
use gawk_broadcast::rung::Quality as RungQuality;
use gawk_client::broadcast::{BroadcastCore, PipelineFactory};
use std::sync::Arc;

pub use gawk_client::broadcast::{
    BroadcastCounters, BroadcastListener, BroadcastOptions, BroadcastRoomEvent, BroadcastStatus,
    Quality,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FrameRotation {
    R0,
    R90,
    R180,
    R270,
}

impl From<FrameRotation> for Rotation {
    fn from(r: FrameRotation) -> Self {
        match r {
            FrameRotation::R0 => Rotation::R0,
            FrameRotation::R90 => Rotation::R90,
            FrameRotation::R180 => Rotation::R180,
            FrameRotation::R270 => Rotation::R270,
        }
    }
}

impl From<Rotation> for FrameRotation {
    fn from(r: Rotation) -> Self {
        match r {
            Rotation::R0 => FrameRotation::R0,
            Rotation::R90 => FrameRotation::R90,
            Rotation::R180 => FrameRotation::R180,
            Rotation::R270 => FrameRotation::R270,
        }
    }
}

/// What to make of a captured frame: turn it by `rotation`, scale it into
/// `width` × `height`, as `420v`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct FramePlan {
    pub rotation: FrameRotation,
    pub width: u32,
    pub height: u32,
}

/// One audio buffer's `AudioStreamBasicDescription` fields (D11).
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct AudioDescription {
    pub format_id: u32,
    pub format_flags: u32,
    pub sample_rate: f64,
    pub channels: u32,
    pub bits_per_channel: u32,
}

/// One broadcast. [`Broadcaster::stop`] ends it cleanly.
#[derive(uniffi::Object)]
pub struct Broadcaster {
    core: BroadcastCore<Pipeline>,
}

/// The VideoToolbox pipeline on a publish session's sender.
fn factory() -> PipelineFactory<Pipeline> {
    Arc::new(|sender, rt, clock, quality| Arc::new(Pipeline::new(sender, rt, clock, quality)))
}

#[uniffi::export]
impl Broadcaster {
    /// Starts the publish session; media may be pushed once the status is
    /// [`BroadcastStatus::Live`] (pushes before then are dropped).
    #[uniffi::constructor]
    pub fn start(options: BroadcastOptions, listener: Arc<dyn BroadcastListener>) -> Arc<Self> {
        Arc::new(Self {
            core: BroadcastCore::start(options, listener, factory(), env!("CARGO_PKG_VERSION")),
        })
    }

    /// What to make of a `width` × `height` capture wanting `rotation`
    /// (`None`: face up/down or unknown) at host time `pts_100ns`.
    pub fn plan(
        &self,
        width: u32,
        height: u32,
        rotation: Option<FrameRotation>,
        pts_100ns: i64,
    ) -> FramePlan {
        let Some(pipeline) = self.core.pipeline() else {
            let rung = RungQuality::Standard.rung(width, height);
            return FramePlan {
                rotation: FrameRotation::R0,
                width: rung.width,
                height: rung.height,
            };
        };
        let p = pipeline.plan(width, height, rotation.map(Into::into), pts_100ns);
        FramePlan {
            rotation: p.rotation.into(),
            width: p.width,
            height: p.height,
        }
    }

    /// R74 (docs/76 item 45): what the PoP this broadcast is on says about
    /// itself, its party-wall state included; `None` on home.
    pub fn local_relay(&self) -> Option<crate::localrelay::LocalRelayInfo> {
        self.core.local_relay()
    }

    /// R74 (docs/76 item 43.3): a fresh offer home sent while live, taken
    /// once. The broadcast is never moved: the app probes it and says "Your
    /// next broadcast will use it."
    pub fn take_local_relay_offer(&self) -> Option<crate::localrelay::LocalRelayOffer> {
        self.core.take_local_relay_offer()
    }

    /// One upright `420v` frame (`pixel_buffer`: a `CVPixelBuffer`'s
    /// address, valid for the call), its host PTS in 100 ns, and its
    /// `SCFrameStatus`.
    pub fn push_video(&self, pixel_buffer: u64, pts_100ns: i64, status: i64) {
        let Some(pipeline) = self.core.pipeline() else {
            return;
        };
        if pixel_buffer == 0 {
            return;
        }
        // SAFETY: Swift passes the address of a live CVPixelBuffer that it
        // keeps alive for the duration of this call; it is only borrowed
        // here, and VideoToolbox takes its own retain for the encode.
        let pixels = unsafe { &*(pixel_buffer as *const objc2_core_video::CVPixelBuffer) };
        pipeline.push_video(pixels, Some(pts_100ns), status);
    }

    /// One audio buffer: its ASBD, its buffers (one per channel when
    /// planar), its frame count and host PTS in 100 ns.
    pub fn push_audio(
        &self,
        format: AudioDescription,
        buffers: Vec<Vec<u8>>,
        frames: u32,
        pts_100ns: i64,
    ) {
        let Some(pipeline) = self.core.pipeline() else {
            return;
        };
        let asbd = Asbd {
            format_id: format.format_id,
            format_flags: format.format_flags,
            sample_rate: format.sample_rate,
            channels: format.channels,
            bits_per_channel: format.bits_per_channel,
        };
        let refs: Vec<&[u8]> = buffers.iter().map(Vec::as_slice).collect();
        pipeline.push_audio(&asbd, &refs, frames as usize, Some(pts_100ns));
    }

    /// "active", "unavailable", "error" or "off" (D11: audio never fails a
    /// broadcast, it says so instead).
    pub fn audio_state(&self) -> String {
        self.core.audio_state()
    }

    /// Where frames went so far, and the Upload row; zeros before the
    /// session is up.
    pub fn counters(&self) -> BroadcastCounters {
        self.core.counters()
    }

    /// The network path changed (D19): reconnect with the resume token now
    /// instead of waiting out idle timeouts. QUIC migration is off (D12).
    pub fn path_changed(&self) {
        self.core.path_changed();
    }

    /// The capture resumed after a pause (a call): re-prime with an IDR.
    pub fn force_idr(&self) {
        self.core.force_idr();
    }

    /// Changes the quality while live (docs/70 D12): see
    /// `BroadcastCore::set_quality`.
    pub fn set_quality(&self, quality: Quality) {
        self.core.set_quality(quality);
    }

    /// Joins a room (a code or a static slug), replacing any current one;
    /// the broadcast attaches once it has its code. `attach_secret` is a
    /// gated static room's key and `creator_token_hex` rejoins as its
    /// creator; either may be empty. A no-op before the session is up.
    pub fn room_join(&self, code: String, attach_secret: String, creator_token_hex: String) {
        self.core.room_join(code, attach_secret, creator_token_hex);
    }

    /// Mints a new room from this broadcast (docs/70 D16), replacing any
    /// current one: [`BroadcastRoomEvent::Created`] follows.
    /// `voice`, `cameras` (R94, docs/98 D15): ask for a room with voice
    /// and with cameras.
    #[uniffi::method(default(voice = false, cameras = false))]
    pub fn room_create(&self, voice: bool, cameras: bool) {
        self.core.room_create(voice, cameras);
    }

    /// Detaches this broadcast and leaves the room (docs/70 D17's Leave):
    /// [`BroadcastRoomEvent::Detached`] follows, and no more room states.
    pub fn room_leave(&self) {
        self.core.room_leave();
    }

    /// Removes another stream from the room (creator only, docs/70 D18).
    /// The broadcast stays in the room.
    pub fn room_remove(&self, broadcast_id: String) {
        self.core.room_remove(broadcast_id);
    }

    /// Ends the room for everyone (creator only, docs/70 D18):
    /// [`BroadcastRoomEvent::Ended`] follows. The broadcast carries on.
    pub fn room_end(&self) {
        self.core.room_end();
    }

    /// Renames you in the room, and the tile your stream shows; a room
    /// joined later uses the new name too.
    pub fn room_set_nickname(&self, nickname: String) {
        self.core.room_set_nickname(nickname);
    }

    /// Ends the broadcast cleanly; the relay keeps the code for its grace.
    /// Leaving the app, a failure, a drop: everything but the Stop button.
    pub fn stop(&self) {
        self.core.stop();
    }

    /// The Stop button (R78, docs/79 D9): ends the broadcast and tells the
    /// relay the broadcaster stopped on purpose (4014), so it ends the
    /// broadcast for its viewers now instead of holding it through its
    /// grace. A Go live on the same code later starts it again.
    pub fn end(&self) {
        self.core.end();
    }
}

/// The host clock the capture's PTS are on, in 100 ns, for the test source
/// (D27) to stamp its frames like ScreenCaptureKit would.
#[uniffi::export]
pub fn host_time_100ns() -> i64 {
    gawk_capture::host::now_100ns()
}
