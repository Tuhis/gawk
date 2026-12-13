//! When each decoded audio sample is heard (docs/99 D16): the scheduling
//! half of the Android audio sink, pure and host-tested.
//!
//! The viewer core stamps every Opus packet's PCM with the time it should be
//! heard (`present_at`, the playout estimator's, on the same clock as the
//! video). The sink's output stream asks for one buffer at a time, and knows
//! when that buffer's first frame will reach the speaker — on Android from
//! `AAudioStream_getTimestamp`, which follows the output path's real latency,
//! a Bluetooth headset's included. [`AudioSchedule::render`] fills the buffer
//! with whatever is due then: samples on time are copied, samples that are
//! late are dropped, and a gap before the next packet is silence. Audio
//! follows the clock the video is presented on, rather than the other way
//! round, so A/V sync holds when the output latency changes.
//!
//! Times are nanoseconds on one monotonic clock (`CLOCK_MONOTONIC` on
//! Android); the schedule never reads a clock itself.

use std::collections::VecDeque;

/// How far off schedule a sample may play before it is dropped (late) or
/// waited for (early). Small next to the playout offset (≥ 50 ms), large
/// enough that ordinary callback jitter never splits a packet.
pub const TOLERANCE_NS: i64 = 20_000_000;

/// How much audio the schedule holds before the oldest is dropped: past
/// this the sink isn't draining (a stalled stream), and holding more only
/// delays the recovery.
const MAX_QUEUED_NS: i64 = 2_000_000_000;

struct Block {
    /// When the block's first frame should be heard.
    at_ns: i64,
    /// Interleaved samples.
    samples: Vec<f32>,
    /// Frames already played or dropped.
    pos: usize,
}

/// See the module docs.
pub struct AudioSchedule {
    rate: u32,
    channels: usize,
    blocks: VecDeque<Block>,
    /// Frames dropped late, for the stats.
    pub dropped_frames: u64,
}

impl AudioSchedule {
    pub fn new(rate: u32, channels: usize) -> Self {
        Self {
            rate,
            channels: channels.max(1),
            blocks: VecDeque::new(),
            dropped_frames: 0,
        }
    }

    pub fn channels(&self) -> usize {
        self.channels
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    fn frame_ns(&self, frames: usize) -> i64 {
        (frames as i128 * 1_000_000_000 / i128::from(self.rate)) as i64
    }

    fn frames_in(&self, ns: i64) -> usize {
        if ns <= 0 {
            return 0;
        }
        (ns as i128 * i128::from(self.rate) / 1_000_000_000) as usize
    }

    /// Queues one block of interleaved samples, to be heard from `at_ns`.
    /// Blocks arrive in order; one that starts before the queue's end
    /// overlaps it and replaces nothing — the overlap is dropped as late
    /// when it is reached.
    pub fn push(&mut self, at_ns: i64, samples: Vec<f32>) {
        if samples.is_empty() {
            return;
        }
        self.blocks.push_back(Block {
            at_ns,
            samples,
            pos: 0,
        });
        // Bound the queue by time.
        while let (Some(first), Some(last)) = (self.blocks.front(), self.blocks.back()) {
            if last.at_ns - first.at_ns <= MAX_QUEUED_NS {
                break;
            }
            let b = self.blocks.pop_front().expect("non-empty");
            self.dropped_frames += ((b.samples.len() / self.channels) - b.pos) as u64;
        }
    }

    /// Drops everything queued (a drop to live, a new timeline).
    pub fn clear(&mut self) {
        self.blocks.clear();
    }

    /// How much is queued, in frames.
    pub fn queued_frames(&self) -> usize {
        self.blocks
            .iter()
            .map(|b| b.samples.len() / self.channels - b.pos)
            .sum()
    }

    /// Fills `out` (interleaved, a whole number of frames) with what is due
    /// from `start_ns`, the time its first frame is heard.
    pub fn render(&mut self, out: &mut [f32], start_ns: i64) {
        let ch = self.channels;
        let total = out.len() / ch;
        let mut done = 0;
        while done < total {
            let t = start_ns + self.frame_ns(done);
            let Some(b) = self.blocks.front_mut() else {
                out[done * ch..].fill(0.0);
                return;
            };
            let frames = b.samples.len() / ch;
            if b.pos >= frames {
                self.blocks.pop_front();
                continue;
            }
            let rate = self.rate;
            let cur = b.at_ns + (b.pos as i128 * 1_000_000_000 / i128::from(rate)) as i64;
            if cur < t - TOLERANCE_NS {
                // Late: skip to where the block should be now.
                let behind = ((t - cur) as i128 * i128::from(rate) / 1_000_000_000) as usize;
                let skip = behind.clamp(1, frames - b.pos);
                b.pos += skip;
                self.dropped_frames += skip as u64;
                continue;
            }
            if cur > t + TOLERANCE_NS {
                // Early: silence until it is due, or to the buffer's end.
                let gap = self.frames_in(cur - t).clamp(1, total - done);
                out[done * ch..(done + gap) * ch].fill(0.0);
                done += gap;
                continue;
            }
            let n = (frames - b.pos).min(total - done);
            out[done * ch..(done + n) * ch]
                .copy_from_slice(&b.samples[b.pos * ch..(b.pos + n) * ch]);
            b.pos += n;
            done += n;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: i64 = 1_000_000;

    /// A mono block of `frames` frames whose samples count up from `from`.
    fn ramp(from: usize, frames: usize) -> Vec<f32> {
        (from..from + frames).map(|i| i as f32).collect()
    }

    #[test]
    fn on_time_audio_plays_through_and_the_rest_is_silence() {
        // 1 kHz mono: one frame per millisecond keeps the arithmetic plain.
        let mut s = AudioSchedule::new(1000, 1);
        s.push(100 * MS, ramp(1, 10));
        let mut out = [9.0; 15];
        s.render(&mut out, 100 * MS);
        assert_eq!(&out[..10], &ramp(1, 10)[..]);
        assert_eq!(&out[10..], &[0.0; 5], "nothing queued: silence");
        assert_eq!(s.queued_frames(), 0);
    }

    #[test]
    fn early_audio_waits_behind_silence() {
        let mut s = AudioSchedule::new(1000, 1);
        s.push(150 * MS, ramp(1, 10));
        let mut out = [9.0; 60];
        s.render(&mut out, 100 * MS);
        assert_eq!(&out[..50], &[0.0; 50]);
        assert_eq!(&out[50..60], &ramp(1, 10)[..]);
    }

    #[test]
    fn late_audio_is_dropped_up_to_where_it_should_be() {
        let mut s = AudioSchedule::new(1000, 1);
        s.push(0, ramp(1, 100));
        let mut out = [9.0; 10];
        // The output reaches the block 40 ms after it should have started:
        // the first 40 frames are dropped, the 41st plays first.
        s.render(&mut out, 40 * MS);
        assert_eq!(&out[..], &ramp(41, 10)[..]);
        assert_eq!(s.dropped_frames, 40);
    }

    #[test]
    fn small_drift_inside_the_tolerance_never_splits_a_packet() {
        let mut s = AudioSchedule::new(1000, 1);
        s.push(100 * MS, ramp(1, 10));
        s.push(110 * MS, ramp(11, 10));
        let mut out = [9.0; 20];
        // 15 ms early and late are both within 20 ms: played back to back.
        s.render(&mut out, 115 * MS);
        assert_eq!(&out[..], &ramp(1, 20)[..]);
        assert_eq!(s.dropped_frames, 0);
        let mut s = AudioSchedule::new(1000, 1);
        s.push(100 * MS, ramp(1, 20));
        let mut out = [9.0; 20];
        s.render(&mut out, 85 * MS);
        assert_eq!(&out[..], &ramp(1, 20)[..]);
    }

    #[test]
    fn stereo_frames_stay_interleaved() {
        let mut s = AudioSchedule::new(1000, 2);
        s.push(100 * MS, vec![1.0, -1.0, 2.0, -2.0]);
        let mut out = [9.0; 8];
        s.render(&mut out, 100 * MS);
        assert_eq!(out, [1.0, -1.0, 2.0, -2.0, 0.0, 0.0, 0.0, 0.0]);
    }

    #[test]
    fn a_flush_empties_it_and_the_queue_is_bounded_in_time() {
        let mut s = AudioSchedule::new(1000, 1);
        s.push(0, ramp(0, 10));
        s.clear();
        assert_eq!(s.queued_frames(), 0);
        for i in 0..30 {
            s.push(i * 100 * MS, ramp(0, 100));
        }
        // 3 s pushed, 2 s kept.
        assert!(s.queued_frames() <= 2100, "{}", s.queued_frames());
        assert!(s.dropped_frames >= 900);
    }

    #[test]
    fn a_48k_stream_maps_frames_to_time_exactly() {
        let mut s = AudioSchedule::new(48_000, 2);
        // A 20 ms packet due 30 ms into a 60 ms buffer: past the tolerance,
        // so it waits behind exactly 30 ms of silence.
        s.push(30 * MS, vec![0.5; 960 * 2]);
        let mut out = vec![9.0; 2880 * 2];
        s.render(&mut out, 0);
        assert!(out[..1440 * 2].iter().all(|&x| x == 0.0));
        assert!(out[1440 * 2..2400 * 2].iter().all(|&x| x == 0.5));
        assert!(out[2400 * 2..].iter().all(|&x| x == 0.0));
    }
}
