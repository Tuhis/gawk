//! The sender (docs/95 D5): one Opus frame per 10 ms block while the gate
//! is open, as VoiceFrame datagrams (docs/80 D20).
//!
//! The rules are the web's (`voiceController.ts`, docs/80 §12.8):
//!
//! - **A fresh encoder per talk spurt.** Mumble resets its decoder state at
//!   every transmission (`OPUS_RESET_STATE`); an encoder that carried state
//!   across a pause makes listeners decode garbage at the onset.
//! - **The seq clock runs through pauses.** It is anchored at the session's
//!   first packet; each spurt starts at `max(seq, elapsed / 10 ms)`, so a
//!   listener's timeline keeps the pause (docs/94 D4), and each packet adds
//!   its duration in 10 ms units.
//! - **A spurt ends with a terminator**: an empty payload with End set,
//!   carrying the next seq.
//! - Nothing is sent between spurts.

use crate::{BLOCK, SAMPLE_RATE, SEQ_UNIT_MS};
use gawk_wire as wire;

/// Opus settings (docs/80 §12.1): 48 kHz mono, 40 kbit/s, complexity 8,
/// DTX off. In-band FEC is off on senders, as on the web (docs/94 §7).
pub const BITRATE_BPS: i32 = 40_000;
pub const COMPLEXITY: i32 = 8;

pub struct SpurtSender {
    epoch_ms: Option<u64>,
    seq: u32,
    encoder: Option<opus::Encoder>,
    out: Vec<u8>,
    /// Datagrams built, terminators included (for the stats line).
    pub frames: u64,
}

impl Default for SpurtSender {
    fn default() -> Self {
        Self::new()
    }
}

fn frame(seq: u32, end: bool, payload: &[u8]) -> Option<Vec<u8>> {
    let mut d = Vec::with_capacity(wire::VOICE_FRAME_HEADER_SIZE + payload.len());
    wire::append_voice_frame(
        &mut d,
        &wire::VoiceFrameHeader {
            end,
            target: 0,
            speaker: 0,
            seq,
        },
        payload,
    )
    .ok()?;
    Some(d)
}

fn new_encoder() -> Option<opus::Encoder> {
    let mut e =
        opus::Encoder::new(SAMPLE_RATE, opus::Channels::Mono, opus::Application::Voip).ok()?;
    e.set_bitrate(opus::Bitrate::Bits(BITRATE_BPS)).ok()?;
    e.set_complexity(COMPLEXITY).ok()?;
    e.set_dtx(false).ok()?;
    e.set_inband_fec(false).ok()?;
    Some(e)
}

impl SpurtSender {
    pub fn new() -> Self {
        SpurtSender {
            epoch_ms: None,
            seq: 0,
            encoder: None,
            out: vec![0u8; wire::MAX_VOICE_PAYLOAD],
            frames: 0,
        }
    }

    /// Whether a spurt is being sent (the gate was open on the last block).
    pub fn sending(&self) -> bool {
        self.encoder.is_some()
    }

    /// One 10 ms block (`BLOCK` samples) at `now_ms` with the gate's
    /// verdict. Returns the datagrams to send: one frame while open, one
    /// terminator when a spurt ends, none otherwise.
    pub fn block(&mut self, now_ms: u64, samples: &[f32], open: bool) -> Vec<Vec<u8>> {
        debug_assert_eq!(samples.len(), BLOCK);
        let mut out = Vec::new();
        if !open {
            if self.encoder.take().is_some()
                && let Some(d) = frame(self.seq, true, &[])
            {
                self.frames += 1;
                out.push(d);
            }
            return out;
        }
        if self.encoder.is_none() {
            let epoch = *self.epoch_ms.get_or_insert(now_ms);
            let elapsed = (now_ms.saturating_sub(epoch) / SEQ_UNIT_MS) as u32;
            self.seq = self.seq.max(elapsed);
            self.encoder = new_encoder();
            if self.encoder.is_none() {
                return out;
            }
        }
        let Some(enc) = self.encoder.as_mut() else {
            return out;
        };
        let Ok(n) = enc.encode_float(samples, &mut self.out) else {
            return out;
        };
        if n == 0 {
            return out;
        }
        if let Some(d) = frame(self.seq, false, &self.out[..n]) {
            self.frames += 1;
            out.push(d);
        }
        self.seq = self
            .seq
            .wrapping_add((BLOCK as u64 * 1000 / SAMPLE_RATE as u64 / SEQ_UNIT_MS).max(1) as u32);
        out
    }

    /// Ends any spurt without a terminator (the session is gone) and forgets
    /// the seq clock: a new session anchors a new one.
    pub fn reset(&mut self) {
        self.encoder = None;
        self.epoch_ms = None;
        self.seq = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(i: usize) -> Vec<f32> {
        (0..BLOCK)
            .map(|n| {
                (((i * BLOCK + n) as f32) * 440.0 * std::f32::consts::TAU / 48_000.0).sin() * 0.3
            })
            .collect()
    }

    fn parse(d: &[u8]) -> (wire::VoiceFrameHeader, usize) {
        let (h, p) = wire::parse_voice_frame(d).unwrap();
        (h, p.len())
    }

    #[test]
    fn a_spurt_is_one_frame_per_block_then_a_terminator() {
        let mut s = SpurtSender::new();
        assert!(
            s.block(0, &tone(0), false).is_empty(),
            "nothing before a spurt"
        );
        let mut seqs = Vec::new();
        for i in 0..3 {
            let out = s.block(i as u64 * 10, &tone(i), true);
            assert_eq!(out.len(), 1);
            let (h, n) = parse(&out[0]);
            assert!(!h.end && n > 0);
            assert_eq!(
                (h.target, h.speaker),
                (0, 0),
                "a client sends target and speaker 0"
            );
            seqs.push(h.seq);
        }
        assert_eq!(seqs, [0, 1, 2], "10 ms frames add one unit each");
        assert!(s.sending());
        let out = s.block(30, &tone(3), false);
        assert_eq!(out.len(), 1);
        let (h, n) = parse(&out[0]);
        assert!(h.end && n == 0, "an empty End frame");
        assert_eq!(h.seq, 3, "carrying the next seq");
        assert!(!s.sending());
        assert!(
            s.block(40, &tone(4), false).is_empty(),
            "nothing between spurts"
        );
    }

    #[test]
    fn the_seq_clock_runs_through_a_pause() {
        let mut s = SpurtSender::new();
        s.block(1_000, &tone(0), true);
        s.block(1_010, &tone(1), true);
        s.block(1_020, &tone(2), false);
        // 1.5 s after the session's first packet: seq 150, not 2.
        let out = s.block(2_500, &tone(3), true);
        assert_eq!(parse(&out[0]).0.seq, 150);
        // A spurt right after another keeps counting from where it was.
        s.block(2_510, &tone(4), false);
        let out = s.block(2_515, &tone(5), true);
        assert_eq!(parse(&out[0]).0.seq, 151);
    }

    #[test]
    fn every_spurt_starts_on_a_fresh_encoder() {
        // A fresh encoder's first packet of a block is identical whatever
        // came before; one that kept state would encode it differently.
        let first = |s: &mut SpurtSender, at: u64| {
            let out = s.block(at, &tone(7), true);
            let (_, p) = wire::parse_voice_frame(&out[0]).unwrap();
            p.to_vec()
        };
        let mut a = SpurtSender::new();
        let fresh = first(&mut a, 0);
        let mut b = SpurtSender::new();
        for i in 0..20 {
            b.block(i * 10, &tone(i as usize), true);
        }
        b.block(200, &tone(0), false);
        assert_eq!(
            first(&mut b, 210),
            fresh,
            "the second spurt's encoder is new"
        );
    }
}
