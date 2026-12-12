//! Playback capture's PCM as it crosses from Kotlin (docs/99 D12): the
//! bytes `AudioRecord` delivered, and any channel count made stereo for the
//! shared lane. Pure, so it is host-tested.

/// Little-endian `f32` bytes as samples; a trailing partial sample is
/// dropped.
pub(crate) fn f32_samples(bytes: &[u8]) -> Vec<f32> {
    bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect()
}

/// Interleaved PCM of any channel count as interleaved stereo: mono is
/// duplicated, more than two channels keep the first two (the front pair).
pub(crate) fn to_stereo(samples: &[f32], channels: usize, out: &mut Vec<f32>) {
    out.reserve(samples.len() / channels * 2);
    for frame in samples.chunks_exact(channels) {
        let l = frame[0];
        let r = if channels > 1 { frame[1] } else { l };
        out.push(l);
        out.push(r);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kotlin_s_bytes_are_little_endian_floats() {
        let mut b: Vec<u8> = [0.5f32, -1.0]
            .iter()
            .flat_map(|f| f.to_le_bytes())
            .collect();
        b.push(7);
        assert_eq!(f32_samples(&b), [0.5, -1.0]);
    }

    #[test]
    fn audio_becomes_stereo_whatever_the_channel_count() {
        let mut out = Vec::new();
        to_stereo(&[0.1, 0.2], 1, &mut out);
        assert_eq!(out, [0.1, 0.1, 0.2, 0.2]);
        out.clear();
        to_stereo(&[0.1, 0.2, 0.3, 0.4, 0.5, 0.6], 3, &mut out);
        assert_eq!(out, [0.1, 0.2, 0.4, 0.5]);
    }
}
