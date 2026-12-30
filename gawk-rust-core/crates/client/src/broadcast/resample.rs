//! A fixed-ratio polyphase resampler to the audio lane's 48 kHz (docs/67
//! D11): app audio arrives at whatever rate the platform captured it at —
//! ReplayKit's was seen at 44.1 kHz (V-3), Android's playback capture
//! reports its own (docs/99 D12) — and the lane takes 48 kHz stereo `f32`.
//! Moved here from the iOS broadcast crate in R96 so both phones share it.

/// The lane's rate (R25).
pub const OUT_RATE: u32 = 48_000;

/// Taps per polyphase branch: a windowed-sinc low-pass, good enough for a
/// game's audio at 128 kbps Opus.
const TAPS: usize = 16;

/// A fixed-ratio polyphase resampler for interleaved stereo `f32`. The
/// filter bank is built once for a rate; the hot path allocates nothing
/// beyond what `out` already holds.
#[derive(Debug, Clone)]
pub struct Resampler {
    in_rate: u32,
    /// Interpolation factor L and decimation factor M (out/in = L/M).
    up: usize,
    down: usize,
    /// `up` branches of [`TAPS`] coefficients each.
    bank: Vec<f32>,
    /// The last [`TAPS`] input frames (stereo pairs), oldest first.
    history: Vec<[f32; 2]>,
    /// Position in the upsampled stream, modulo `up`, of the next output.
    phase: usize,
}

fn gcd(a: usize, b: usize) -> usize {
    if b == 0 { a } else { gcd(b, a % b) }
}

impl Resampler {
    pub fn new(in_rate: u32) -> Result<Self, String> {
        if in_rate == 0 || in_rate > 384_000 {
            return Err(format!("audio at {in_rate} Hz"));
        }
        let g = gcd(OUT_RATE as usize, in_rate as usize);
        let (up, down) = (OUT_RATE as usize / g, in_rate as usize / g);
        // The cutoff is the lower Nyquist of the two rates, in units of the
        // upsampled rate.
        let cutoff = 0.5 / up.max(down) as f64 * 0.95;
        let len = TAPS * up;
        let center = (len - 1) as f64 / 2.0;
        let mut proto = vec![0f64; len];
        for (i, c) in proto.iter_mut().enumerate() {
            let x = i as f64 - center;
            let sinc = if x == 0.0 {
                2.0 * cutoff
            } else {
                (2.0 * std::f64::consts::PI * cutoff * x).sin() / (std::f64::consts::PI * x)
            };
            // Blackman window.
            let n = i as f64 / (len - 1) as f64;
            let w = 0.42 - 0.5 * (2.0 * std::f64::consts::PI * n).cos()
                + 0.08 * (4.0 * std::f64::consts::PI * n).cos();
            *c = sinc * w * up as f64;
        }
        // Branch p holds taps p, p+up, p+2up, …, reversed so branch·history
        // is a forward dot product over oldest→newest.
        let mut bank = vec![0f32; len];
        for p in 0..up {
            for t in 0..TAPS {
                bank[p * TAPS + (TAPS - 1 - t)] = proto[p + t * up] as f32;
            }
        }
        Ok(Self {
            in_rate,
            up,
            down,
            bank,
            history: vec![[0.0; 2]; TAPS],
            phase: 0,
        })
    }

    pub fn in_rate(&self) -> u32 {
        self.in_rate
    }

    /// Resamples interleaved stereo `input`, appending to `out`.
    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        if self.up == self.down {
            out.extend_from_slice(input);
            return;
        }
        for &frame in input.as_chunks::<2>().0 {
            self.history.rotate_left(1);
            self.history[TAPS - 1] = frame;
            // Every input frame advances the upsampled clock by `up`; emit
            // an output each time it passes a multiple of `down`.
            while self.phase < self.up {
                let branch = &self.bank[self.phase * TAPS..(self.phase + 1) * TAPS];
                let (mut l, mut r) = (0f32, 0f32);
                for (c, h) in branch.iter().zip(&self.history) {
                    l += c * h[0];
                    r += c * h[1];
                }
                out.push(l);
                out.push(r);
                self.phase += self.down;
            }
            self.phase -= self.up;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tone's frequency from its zero crossings over the settled middle.
    fn frequency(samples: &[f32], rate: f64) -> f64 {
        let left: Vec<f32> = samples.as_chunks::<2>().0.iter().map(|f| f[0]).collect();
        let mid = &left[left.len() / 4..left.len() * 3 / 4];
        let crossings = mid.windows(2).filter(|w| w[0] < 0.0 && w[1] >= 0.0).count();
        crossings as f64 * rate / mid.len() as f64
    }

    #[test]
    fn resamples_44100_to_48000_keeping_pitch_and_length() {
        let mut rs = Resampler::new(44_100).unwrap();
        let input: Vec<f32> = (0..44_100)
            .flat_map(|i| {
                let v = (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 44_100.0).sin() * 0.5;
                [v, v]
            })
            .collect();
        let mut out = Vec::new();
        // In uneven pieces, as capture delivers them.
        for piece in input.chunks(2 * 1031) {
            rs.process(piece, &mut out);
        }
        let frames = out.len() / 2;
        assert!((47_990..=48_010).contains(&frames), "{frames} frames");
        let f = frequency(&out, 48_000.0);
        assert!((f - 440.0).abs() < 3.0, "pitch {f} Hz");
        let peak = out[out.len() / 2..]
            .iter()
            .fold(0f32, |m, v| m.max(v.abs()));
        assert!((0.45..0.55).contains(&peak), "gain {peak}");
    }

    #[test]
    fn passes_48000_through_untouched() {
        let mut rs = Resampler::new(48_000).unwrap();
        let mut out = Vec::new();
        rs.process(&[0.1, 0.2, 0.3, 0.4], &mut out);
        assert_eq!(out, [0.1, 0.2, 0.3, 0.4]);
    }
}
