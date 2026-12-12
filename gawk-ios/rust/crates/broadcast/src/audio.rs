//! App audio into the shared lane's contract (docs/67 D11): interleaved
//! stereo `f32` at 48 kHz, whatever the capture delivered.
//!
//! The format is read from every buffer's ASBD, never assumed: the
//! requested 48 kHz stereo is a request, and ReplayKit's app audio was seen
//! as 44.1 kHz and big-endian 16-bit (V-3). The shared `pcm` shim refuses
//! both on purpose (on the desktop they're surprises worth an error), so
//! iOS converts here first: byte order, sample type, planar or interleaved,
//! mono or stereo, then the shared fixed-ratio polyphase resampler
//! (`gawk_client::broadcast::resample`).

/// `kAudioFormatLinearPCM` ('lpcm').
const FORMAT_LINEAR_PCM: u32 = 0x6C70_636D;
const FLAG_IS_FLOAT: u32 = 1 << 0;
const FLAG_IS_BIG_ENDIAN: u32 = 1 << 1;
const FLAG_IS_SIGNED_INTEGER: u32 = 1 << 2;
const FLAG_IS_NON_INTERLEAVED: u32 = 1 << 5;

// The resampler and the lane's rate moved to `gawk-client` (R96, docs/99
// D12): the Android app resamples its playback capture with the same one.
pub use gawk_client::broadcast::resample::{OUT_RATE, Resampler};

/// One buffer's ASBD fields, as Swift reads them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Asbd {
    pub format_id: u32,
    pub format_flags: u32,
    pub sample_rate: f64,
    pub channels: u32,
    pub bits_per_channel: u32,
}

/// `frames` frames from `buffers` (one per channel when planar) as
/// interleaved stereo `f32`, appended to `out`. Mono is duplicated.
pub fn to_stereo_f32(
    asbd: &Asbd,
    buffers: &[&[u8]],
    frames: usize,
    out: &mut Vec<f32>,
) -> Result<(), String> {
    if asbd.format_id != FORMAT_LINEAR_PCM {
        return Err(format!("audio is not linear PCM ({:#x})", asbd.format_id));
    }
    let channels = asbd.channels as usize;
    if !(1..=2).contains(&channels) {
        return Err(format!("{channels}-channel audio"));
    }
    let float = asbd.format_flags & FLAG_IS_FLOAT != 0;
    let big = asbd.format_flags & FLAG_IS_BIG_ENDIAN != 0;
    let bytes = match (float, asbd.bits_per_channel) {
        (true, 32) => 4,
        (false, 16) if asbd.format_flags & FLAG_IS_SIGNED_INTEGER != 0 => 2,
        (_, bits) => return Err(format!("{bits}-bit PCM")),
    };
    let planar = asbd.format_flags & FLAG_IS_NON_INTERLEAVED != 0;
    let need = if planar { channels } else { 1 };
    let per_buffer = frames * bytes * if planar { 1 } else { channels };
    if buffers.len() < need || buffers[..need].iter().any(|b| b.len() < per_buffer) {
        return Err("audio buffers shorter than their frame count".into());
    }
    let sample = |buf: &[u8], i: usize| -> f32 {
        let b = &buf[i * bytes..i * bytes + bytes];
        if bytes == 4 {
            let a = [b[0], b[1], b[2], b[3]];
            if big {
                f32::from_be_bytes(a)
            } else {
                f32::from_le_bytes(a)
            }
        } else {
            let a = [b[0], b[1]];
            let v = if big {
                i16::from_be_bytes(a)
            } else {
                i16::from_le_bytes(a)
            };
            f32::from(v) / 32768.0
        }
    };
    out.reserve(frames * 2);
    for f in 0..frames {
        let (l, r) = match (planar, channels) {
            (true, 1) | (false, 1) => {
                let v = sample(buffers[0], f);
                (v, v)
            }
            (true, _) => (sample(buffers[0], f), sample(buffers[1], f)),
            (false, _) => (sample(buffers[0], 2 * f), sample(buffers[0], 2 * f + 1)),
        };
        out.push(l);
        out.push(r);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asbd(flags: u32, rate: f64, channels: u32, bits: u32) -> Asbd {
        Asbd {
            format_id: FORMAT_LINEAR_PCM,
            format_flags: flags,
            sample_rate: rate,
            channels,
            bits_per_channel: bits,
        }
    }

    #[test]
    fn converts_big_endian_int16_interleaved_stereo() {
        let a = asbd(FLAG_IS_SIGNED_INTEGER | FLAG_IS_BIG_ENDIAN, 44_100.0, 2, 16);
        let pcm: Vec<u8> = [16384i16, -16384, 0, 32767]
            .iter()
            .flat_map(|s| s.to_be_bytes())
            .collect();
        let mut out = Vec::new();
        to_stereo_f32(&a, &[&pcm], 2, &mut out).unwrap();
        assert_eq!(out, [0.5, -0.5, 0.0, 32767.0 / 32768.0]);
    }

    #[test]
    fn converts_planar_float_and_duplicates_mono() {
        let planar = asbd(FLAG_IS_FLOAT | FLAG_IS_NON_INTERLEAVED, 48_000.0, 2, 32);
        let l: Vec<u8> = [0.25f32, 0.5]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let r: Vec<u8> = [-0.25f32, -0.5]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let mut out = Vec::new();
        to_stereo_f32(&planar, &[&l, &r], 2, &mut out).unwrap();
        assert_eq!(out, [0.25, -0.25, 0.5, -0.5]);
        let mono = asbd(FLAG_IS_FLOAT, 48_000.0, 1, 32);
        out.clear();
        to_stereo_f32(&mono, &[&l], 2, &mut out).unwrap();
        assert_eq!(out, [0.25, 0.25, 0.5, 0.5]);
    }

    #[test]
    fn refuses_what_it_cannot_convert() {
        let mut out = Vec::new();
        let bad = Asbd {
            format_id: 0x6161_6320, // 'aac '
            ..asbd(FLAG_IS_FLOAT, 48_000.0, 2, 32)
        };
        assert!(to_stereo_f32(&bad, &[&[0; 16]], 2, &mut out).is_err());
        assert!(
            to_stereo_f32(
                &asbd(FLAG_IS_FLOAT, 48_000.0, 6, 32),
                &[&[0; 96]],
                2,
                &mut out
            )
            .is_err()
        );
        assert!(
            to_stereo_f32(
                &asbd(FLAG_IS_FLOAT, 48_000.0, 2, 32),
                &[&[0; 8]],
                2,
                &mut out
            )
            .is_err()
        );
    }
}
