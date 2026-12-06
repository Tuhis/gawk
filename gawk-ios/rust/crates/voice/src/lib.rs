//! Room voice for the iOS app (R93, docs/97 D5).
//!
//! Everything a participant needs to talk and listen through a room's
//! `gawk-mumble-bridge` (docs/80), except moving PCM in and out of the
//! device, which the app does with `AVAudioEngine` (docs/97 D1, D3):
//!
//! - [`gate`]: the talk gate — a level gate with a hangover, or push to talk.
//! - [`sender`]: 10 ms Opus frames on a fresh encoder per talk spurt, the
//!   seq clock and the end-of-transmission terminator (docs/80 §12.8).
//! - [`playout`]: per-speaker timelines that conceal late and lost packets
//!   and adapt their delay (docs/94, simplified as docs/97 §3.3), mixed.
//! - [`session`]: one bridge session — VoiceHello, VoiceState, VoiceControl,
//!   VoiceFrame datagrams and SessionClosing — over the [`session::VoiceConn`]
//!   seam.
//! - [`call`]: the controller — tickets, the rejoin ladder, the close codes,
//!   the flag rules — that the app drives.
//!
//! The wire types are the shared crate's (`gawk-wire`); there is no voice
//! mirror here.

pub mod call;
pub mod gate;
pub mod playout;
pub mod sender;
pub mod session;

/// Samples per second of every voice signal in and out of this crate.
pub const SAMPLE_RATE: u32 = 48_000;
/// One block: 10 ms of mono audio, one Opus frame (docs/80 §12.1).
pub const BLOCK: usize = 480;
/// One seq unit is 10 ms (docs/80 D20).
pub const SEQ_UNIT_MS: u64 = 10;
