//! Received voice, played (docs/98 §3.3, simplified from docs/94).
//!
//! Each speaker's packets go on a timeline keyed by seq. The first packet
//! of a transmission anchors it: its play time is its arrival plus the
//! speaker's target delay, and every later seq plays 10 ms per unit after
//! it. Each 10 ms block the mixer takes the packet that is due:
//!
//! - **present**: decoded on the transmission's own decoder (a fresh one per
//!   transmission, docs/80 §12.8), faded in on the first frame and out on
//!   the last;
//! - **lost** (a later packet is already here): one Opus PLC frame, and the
//!   timeline moves on;
//! - **late** (nothing later yet): PLC without moving the timeline, faded
//!   over a 120 ms budget, then silence, and after a second of nothing the
//!   transmission is over.
//!
//! The target is 20 ms plus the 0.98 quantile of how late this speaker's
//! packets ran over the last two seconds, within 30–400 ms, seeded at 60 ms
//! until fifty packets are seen. It is fixed for a transmission, so a delay
//! change lands in a pause, not in a word. A queue that has grown past its
//! target (a clump after a stall) drops its oldest packet to catch up.
//! The mixer sums the speakers at their gains and soft-limits at −1 dBFS.

use crate::{BLOCK, SAMPLE_RATE, SEQ_UNIT_MS};
use std::collections::{BTreeMap, HashMap, VecDeque};

pub const MIN_TARGET_MS: u64 = 30;
pub const MAX_TARGET_MS: u64 = 400;
pub const SEED_TARGET_MS: u64 = 60;
const BASE_MS: u64 = 20;
const SEED_PACKETS: usize = 50;
const LATENESS_WINDOW_MS: u64 = 2_000;
const CONCEAL_BUDGET_MS: u64 = 120;
const SILENCE_LIMIT_MS: u64 = 1_000;
/// A speaker lights up from their first frame and goes dark 250 ms after
/// their last, or at once on End (the web's `speaking.ts`).
pub const SPEAKING_HOLD_MS: u64 = 250;
/// A speaker with nothing for this long is forgotten (the web's 10 s).
const IDLE_FORGET_MS: u64 = 10_000;
/// A seq this far behind the timeline, or ahead of it, is a new
/// transmission (a native Mumble client restarts at 0 every time).
const RESTART_BEHIND: u32 = 50;
const RESTART_AHEAD: u32 = 500;
const LIMIT: f32 = 0.89;

struct Tx {
    base_seq: u32,
    /// When `base_seq` plays.
    base_ms: u64,
    /// When `base_seq` would have arrived on time: the lateness origin.
    origin_ms: u64,
    next_seq: u32,
    /// Blocks played without advancing (late concealment, silence).
    stretch_ms: u64,
    buf: BTreeMap<u32, Vec<u8>>,
    end_seq: Option<u32>,
    decoder: Option<opus::Decoder>,
    first: bool,
    concealed_ms: u64,
    silent_ms: u64,
    last_level: f32,
}

#[derive(Default)]
struct Speaker {
    tx: Option<Tx>,
    lateness: VecDeque<(u64, u64)>,
    packets: usize,
    last_frame_ms: u64,
    ended: bool,
    /// The target the current (or last) transmission used.
    target_ms: u64,
}

impl Speaker {
    fn target(&self) -> u64 {
        if self.packets < SEED_PACKETS || self.lateness.is_empty() {
            return SEED_TARGET_MS;
        }
        let mut v: Vec<u64> = self.lateness.iter().map(|(_, l)| *l).collect();
        v.sort_unstable();
        let i = ((v.len() as f64) * 0.98).ceil() as usize;
        let q = v[i.saturating_sub(1).min(v.len() - 1)];
        (BASE_MS + q).clamp(MIN_TARGET_MS, MAX_TARGET_MS)
    }

    fn note_lateness(&mut self, now: u64, late: u64) {
        self.lateness.push_back((now, late));
        while let Some((t, _)) = self.lateness.front() {
            if now.saturating_sub(*t) > LATENESS_WINDOW_MS {
                self.lateness.pop_front();
            } else {
                break;
            }
        }
    }
}

/// Per-speaker timelines, mixed. Not thread-safe; the call holds it in a
/// mutex the audio thread takes for one render.
#[derive(Default)]
pub struct Playout {
    speakers: HashMap<u32, Speaker>,
    gains: HashMap<u32, f32>,
    pub deafened: bool,
    fifo: VecDeque<f32>,
    pcm: Vec<f32>,
    /// Counters for the stats line and the tests.
    pub played: u64,
    pub concealed: u64,
    pub dropped: u64,
}

fn units(samples: usize) -> u32 {
    ((samples as u64 * 1000 / SAMPLE_RATE as u64) / SEQ_UNIT_MS).max(1) as u32
}

impl Playout {
    pub fn new() -> Self {
        Playout {
            pcm: vec![0.0; BLOCK * 12],
            ..Default::default()
        }
    }

    /// A speaker's gain, 0–2 (0–200 %, the web's per-person volume).
    pub fn set_gain(&mut self, speaker: u32, gain: f32) {
        self.gains.insert(speaker, gain.clamp(0.0, 2.0));
    }

    /// The speakers lit up at `now_ms`.
    pub fn speaking(&self, now_ms: u64) -> Vec<u32> {
        let mut v: Vec<u32> = self
            .speakers
            .iter()
            .filter(|(_, s)| !s.ended && now_ms.saturating_sub(s.last_frame_ms) <= SPEAKING_HOLD_MS)
            .map(|(id, _)| *id)
            .collect();
        v.sort_unstable();
        v
    }

    /// The target delay a speaker's current transmission plays at.
    pub fn target_ms(&self, speaker: u32) -> Option<u64> {
        self.speakers.get(&speaker).map(|s| s.target_ms)
    }

    /// One VoiceFrame from `speaker`, arrived at `now_ms`.
    pub fn push(&mut self, speaker: u32, seq: u32, end: bool, payload: &[u8], now_ms: u64) {
        let sp = self.speakers.entry(speaker).or_default();
        let quiet_ms = now_ms.saturating_sub(sp.last_frame_ms);
        sp.last_frame_ms = now_ms;
        sp.ended = end;
        sp.packets += 1;
        // After a terminator, or a second of nothing, the next packet starts
        // a new transmission whatever its seq (a native Mumble client
        // restarts at 0; a web speaker's seq has run on through the pause).
        let restart = match &sp.tx {
            None => true,
            Some(tx) => {
                tx.end_seq.is_some()
                    || quiet_ms > SILENCE_LIMIT_MS
                    || seq.wrapping_add(RESTART_BEHIND) < tx.next_seq
                    || seq > tx.next_seq.wrapping_add(RESTART_AHEAD)
            }
        };
        if restart {
            if payload.is_empty() {
                // A lone terminator starts nothing.
                return;
            }
            let target = sp.target();
            sp.target_ms = target;
            sp.tx = Some(Tx {
                base_seq: seq,
                base_ms: now_ms + target,
                origin_ms: now_ms,
                next_seq: seq,
                stretch_ms: 0,
                buf: BTreeMap::new(),
                end_seq: None,
                decoder: opus::Decoder::new(SAMPLE_RATE, opus::Channels::Mono).ok(),
                first: true,
                concealed_ms: 0,
                silent_ms: 0,
                last_level: 1.0,
            });
        }
        let Some(tx) = sp.tx.as_mut() else { return };
        // Lateness against the transmission's on-time line; an early packet
        // moves the line itself. One from before the anchor (reordered) is
        // measured backwards from it and is never early.
        let on_time = if seq >= tx.base_seq {
            tx.origin_ms + u64::from(seq - tx.base_seq) * SEQ_UNIT_MS
        } else {
            tx.origin_ms
                .saturating_sub(u64::from(tx.base_seq - seq) * SEQ_UNIT_MS)
        };
        let late = now_ms.saturating_sub(on_time);
        if now_ms < on_time && seq >= tx.base_seq {
            tx.origin_ms -= on_time - now_ms;
        }
        if seq < tx.next_seq {
            // Too late to play; it still says how late this speaker runs.
            sp.note_lateness(now_ms, late);
            return;
        }
        if payload.is_empty() {
            if end {
                tx.end_seq = Some(seq);
            }
        } else {
            tx.buf.insert(seq, payload.to_vec());
            if end {
                tx.end_seq = Some(seq.wrapping_add(1));
            }
        }
        sp.note_lateness(now_ms, late);
    }

    /// `n` mixed samples at `now_ms`, 48 kHz mono. A callback larger than a
    /// block (512 or 1024 frames are common) needs several. They are built
    /// 10 ms apart, the last at `now_ms`. If they were all built at
    /// `now_ms`, only the first would find its packet due and the rest
    /// would be silent; building ahead of `now_ms` would ask for packets
    /// that haven't arrived yet.
    pub fn render(&mut self, n: usize, now_ms: u64) -> Vec<f32> {
        let need = n.saturating_sub(self.fifo.len()).div_ceil(BLOCK) as u64;
        for k in 0..need {
            let back = (need - 1 - k) * SEQ_UNIT_MS;
            let block = self.block(now_ms.saturating_sub(back), back);
            self.fifo.extend(block);
        }
        self.fifo.drain(..n).collect()
    }

    /// One block at `now_ms`. `slack_ms`: how far before the callback's
    /// own time this block is built, so packets that arrived since are not
    /// counted as a queue to catch up.
    fn block(&mut self, now_ms: u64, slack_ms: u64) -> [f32; BLOCK] {
        let mut mix = [0f32; BLOCK];
        let pcm = &mut self.pcm;
        let mut forget = Vec::new();
        for (id, sp) in self.speakers.iter_mut() {
            let gain = self.gains.get(id).copied().unwrap_or(1.0);
            let Some(tx) = sp.tx.as_mut() else {
                if now_ms.saturating_sub(sp.last_frame_ms) > IDLE_FORGET_MS {
                    forget.push(*id);
                }
                continue;
            };
            let due = tx.base_ms
                + u64::from(tx.next_seq.wrapping_sub(tx.base_seq)) * SEQ_UNIT_MS
                + tx.stretch_ms;
            if now_ms < due {
                continue;
            }
            // Catch up a queue that outgrew its target by more than 60 ms.
            if let Some((&last, _)) = tx.buf.iter().next_back() {
                let queued = u64::from(last.wrapping_sub(tx.next_seq)) * SEQ_UNIT_MS;
                if queued > sp.target_ms + 60 + slack_ms
                    && let Some((&oldest, _)) = tx.buf.iter().next()
                {
                    tx.buf.remove(&oldest);
                    tx.next_seq = oldest.wrapping_add(1).max(tx.next_seq);
                    self.dropped += 1;
                }
            }
            let mut out_len = 0;
            let mut fade_in = false;
            let mut fade_out = false;
            let mut level = 1.0f32;
            let mut finished = false;
            if let Some(p) = tx.buf.remove(&tx.next_seq) {
                if let Some(dec) = tx.decoder.as_mut()
                    && let Ok(n) = dec.decode_float(&p, pcm, false)
                {
                    out_len = n;
                    fade_in = tx.first;
                    tx.first = false;
                    tx.next_seq = tx.next_seq.wrapping_add(units(n));
                    tx.concealed_ms = 0;
                    tx.silent_ms = 0;
                    self.played += 1;
                    if tx.end_seq.is_some_and(|e| tx.next_seq >= e) {
                        fade_out = true;
                        finished = true;
                    }
                } else {
                    tx.next_seq = tx.next_seq.wrapping_add(1);
                }
            } else if tx.end_seq.is_some_and(|e| tx.next_seq >= e) {
                finished = true;
            } else if tx.buf.keys().any(|&s| s > tx.next_seq) {
                // Lost: conceal one frame and move on.
                if let Some(dec) = tx.decoder.as_mut()
                    && let Ok(n) = dec.decode_float(&[], &mut pcm[..BLOCK], false)
                {
                    out_len = n;
                }
                tx.next_seq = tx.next_seq.wrapping_add(1);
                self.concealed += 1;
            } else if tx.concealed_ms < CONCEAL_BUDGET_MS && !tx.first {
                // Late: conceal in place, fading, and let the timeline slip.
                if let Some(dec) = tx.decoder.as_mut()
                    && let Ok(n) = dec.decode_float(&[], &mut pcm[..BLOCK], false)
                {
                    out_len = n;
                }
                tx.concealed_ms += SEQ_UNIT_MS;
                tx.stretch_ms += SEQ_UNIT_MS;
                level = 1.0 - tx.concealed_ms as f32 / CONCEAL_BUDGET_MS as f32;
                self.concealed += 1;
            } else {
                tx.stretch_ms += SEQ_UNIT_MS;
                tx.silent_ms += SEQ_UNIT_MS;
                if tx.silent_ms >= SILENCE_LIMIT_MS {
                    finished = true;
                }
            }
            if out_len > 0 && !self.deafened {
                let n = out_len.min(BLOCK);
                let from = tx.last_level;
                for (i, s) in pcm[..n].iter().enumerate() {
                    let t = i as f32 / n as f32;
                    let mut g = from + (level - from) * t;
                    if fade_in {
                        g *= t;
                    }
                    if fade_out {
                        g *= 1.0 - t;
                    }
                    mix[i] += s * g * gain;
                }
            }
            tx.last_level = level;
            if finished {
                sp.tx = None;
            }
        }
        for id in forget {
            self.speakers.remove(&id);
        }
        for s in mix.iter_mut() {
            let a = s.abs();
            if a > LIMIT {
                let over = (a - LIMIT) / (1.0 - LIMIT);
                *s = s.signum() * (LIMIT + (1.0 - LIMIT) * over.tanh());
            }
        }
        mix
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sender::SpurtSender;

    /// One talk spurt of `n` frames of a tone and its terminator, as
    /// (seq, payload, end).
    fn spurt(n: usize) -> Vec<(u32, Vec<u8>, bool)> {
        let mut s = SpurtSender::new();
        let mut out = Vec::new();
        for i in 0..=n {
            let block: Vec<f32> = (0..BLOCK)
                .map(|k| {
                    (((i * BLOCK + k) as f32) * 300.0 * std::f32::consts::TAU / 48_000.0).sin()
                        * 0.4
                })
                .collect();
            for d in s.block(i as u64 * 10, &block, i < n) {
                let (h, p) = gawk_wire::parse_voice_frame(&d).unwrap();
                out.push((h.seq, p.to_vec(), h.end));
            }
        }
        out
    }

    fn energy(v: &[f32]) -> f32 {
        v.iter().map(|s| s * s).sum::<f32>() / v.len().max(1) as f32
    }

    /// Plays `arrivals` (seq, arrival ms) of a spurt, rendering every 10 ms
    /// up to `until_ms`; returns the per-block energies.
    fn run(
        p: &mut Playout,
        frames: &[(u32, Vec<u8>, bool)],
        arrivals: &[(usize, u64)],
        until_ms: u64,
    ) -> Vec<f32> {
        let mut out = Vec::new();
        let mut t = 0;
        while t <= until_ms {
            for (i, at) in arrivals {
                if *at == t {
                    let (seq, payload, end) = &frames[*i];
                    p.push(7, *seq, *end, payload, t);
                }
            }
            out.push(energy(&p.render(BLOCK, t)));
            t += 10;
        }
        out
    }

    #[test]
    fn an_on_time_spurt_plays_every_frame_after_the_seed_delay() {
        let frames = spurt(30);
        let arrivals: Vec<_> = (0..=30).map(|i| (i, i as u64 * 10)).collect();
        let mut p = Playout::new();
        let e = run(&mut p, &frames, &arrivals, 500);
        assert_eq!(p.target_ms(7), Some(SEED_TARGET_MS));
        assert!(
            e[..SEED_TARGET_MS as usize / 10].iter().all(|&x| x == 0.0),
            "silent until the target"
        );
        assert!(
            e[7..35].iter().all(|&x| x > 0.001),
            "every frame audible: {e:?}"
        );
        assert_eq!((p.played, p.concealed), (30, 0));
    }

    #[test]
    fn a_clumpy_speaker_conceals_instead_of_cutting_and_the_next_spurt_waits_longer() {
        // Packets in clumps of four, the last one 40 ms late (docs/94 §1's
        // speaker): the first spurt conceals; the next one learns.
        let frames = spurt(60);
        let arrivals: Vec<_> = (0..=60).map(|i| (i, (i as u64 / 4) * 40 + 40)).collect();
        let mut p = Playout::new();
        let e = run(&mut p, &frames, &arrivals, 1_200);
        let audible = e.iter().filter(|&&x| x > 0.0005).count();
        assert!(
            audible >= 60,
            "no frame lost to a cut: {audible} audible blocks"
        );
        assert_eq!(p.played, 60, "every packet played");
        // Seed 60 ms covers 40 ms of clumping: nothing had to be concealed.
        assert_eq!(p.concealed, 0);
        assert!(p.speakers[&7].packets >= SEED_PACKETS);
        // A clump's last packet arrives with its first: against the
        // earliest line, each clump's first packet runs 30 ms late, so the
        // next spurt waits 20 + 30 ms.
        let next = p.speakers[&7].target();
        assert_eq!(next, 50, "learned target");
    }

    #[test]
    fn a_lost_packet_is_concealed_once_and_the_timeline_moves_on() {
        let frames = spurt(20);
        let arrivals: Vec<_> = (0..=20)
            .filter(|&i| i != 8)
            .map(|i| (i, i as u64 * 10))
            .collect();
        let mut p = Playout::new();
        let e = run(&mut p, &frames, &arrivals, 400);
        assert_eq!((p.played, p.concealed), (19, 1));
        let audible = e.iter().filter(|&&x| x > 0.0005).count();
        assert!(audible >= 20, "the gap is filled: {audible}");
    }

    /// PR #947 review: a packet from before the one that anchored the
    /// transmission (plain datagram reordering) is late, not early, and
    /// must not move the on-time line by the whole u32 range.
    #[test]
    fn a_packet_from_before_the_anchor_is_late_and_moves_nothing() {
        let frames = spurt(30);
        let mut arrivals: Vec<_> = (0..=30).map(|i| (i, i as u64 * 10 + 10)).collect();
        arrivals.swap(0, 1);
        arrivals[0].1 = 10;
        arrivals[1].1 = 10;
        let mut p = Playout::new();
        run(&mut p, &frames, &arrivals, 500);
        assert_eq!(p.played, 29, "the rest of the spurt plays: {}", p.played);
        assert_eq!(p.target_ms(7), Some(SEED_TARGET_MS), "lateness kept sane");
    }

    /// PR #947 round 1: an `AVAudioSourceNode` callback is often 512 or
    /// 1024 frames, not 480. Every block a callback needs gets its own
    /// time, so speech plays whole, without holes or drift, whatever the
    /// callback size.
    #[test]
    fn a_spurt_plays_whole_at_any_callback_size() {
        for frames_per_call in [480usize, 512, 1024, 4096] {
            let frames = spurt(200);
            let mut p = Playout::new();
            let mut next = 0;
            let mut rendered = 0u64;
            let mut blocks = Vec::new();
            while rendered < 48 * 3_000 {
                let now = rendered * 1000 / u64::from(SAMPLE_RATE);
                while next < frames.len() && next as u64 * 10 <= now {
                    let (seq, payload, end) = &frames[next];
                    p.push(7, *seq, *end, payload, next as u64 * 10);
                    next += 1;
                }
                let out = p.render(frames_per_call, now);
                blocks.extend(out.chunks(BLOCK).map(|b| energy(b) > 0.001));
                rendered += frames_per_call as u64;
            }
            assert_eq!(
                (p.played, p.concealed),
                (200, 0),
                "{frames_per_call} frames per callback"
            );
            let first = blocks.iter().position(|&b| b).unwrap();
            let last = blocks.iter().rposition(|&b| b).unwrap();
            let holes = blocks[first..=last].iter().filter(|&&b| !b).count();
            assert_eq!(
                holes, 0,
                "{frames_per_call}: silent blocks inside the speech"
            );
        }
    }

    #[test]
    fn a_restarted_seq_is_a_new_transmission_on_a_fresh_decoder() {
        let frames = spurt(10);
        let mut p = Playout::new();
        for (i, (seq, payload, end)) in frames.iter().enumerate() {
            p.push(3, *seq, *end, payload, i as u64 * 10);
        }
        let mut t = 0;
        while t < 400 {
            p.render(BLOCK, t);
            t += 10;
        }
        assert_eq!(p.played, 10);
        // A native Mumble client starts its next transmission at seq 0.
        for (i, (seq, payload, end)) in frames.iter().enumerate() {
            p.push(3, *seq, *end, payload, 1_000 + i as u64 * 10);
        }
        let mut t = 1_000;
        while t < 1_400 {
            p.render(BLOCK, t);
            t += 10;
        }
        assert_eq!(p.played, 20, "the restarted transmission plays");
    }

    #[test]
    fn speaking_lights_on_a_frame_holds_250_ms_and_goes_dark_on_end() {
        let frames = spurt(1);
        let mut p = Playout::new();
        p.push(5, 0, false, &frames[0].1, 100);
        assert_eq!(p.speaking(100), [5]);
        assert_eq!(p.speaking(350), [5]);
        assert!(p.speaking(351).is_empty());
        p.push(5, 1, false, &frames[0].1, 400);
        p.push(5, 2, true, &[], 410);
        assert!(p.speaking(410).is_empty(), "End clears at once");
    }

    #[test]
    fn gains_scale_and_deafen_silences_but_keeps_the_timeline() {
        let frames = spurt(20);
        let arrivals: Vec<_> = (0..=20).map(|i| (i, i as u64 * 10)).collect();
        let mut loud = Playout::new();
        let e1: f32 = run(&mut loud, &frames, &arrivals, 300).iter().sum();
        let mut quiet = Playout::new();
        quiet.set_gain(7, 0.5);
        let e2: f32 = run(&mut quiet, &frames, &arrivals, 300).iter().sum();
        assert!(
            (e2 / e1 - 0.25).abs() < 0.05,
            "half gain is a quarter of the energy"
        );
        let mut deaf = Playout::new();
        deaf.deafened = true;
        let e3: f32 = run(&mut deaf, &frames, &arrivals, 300).iter().sum();
        assert_eq!(e3, 0.0);
        assert_eq!(deaf.played, 20, "still consumed");
    }
}
