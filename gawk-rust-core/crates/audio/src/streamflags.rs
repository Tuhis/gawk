//! The `IAudioClient::Initialize` stream flags each WASAPI capture mode asks
//! for (docs/38 D8). Portable on purpose: `wasapi.rs` is `#[cfg(windows)]`
//! and never runs on the Linux CI hosts, so the choice lives here where its
//! tests do run, and `wasapi.rs` asserts at compile time that these values
//! are the windows crate's.

use crate::AudioMode;

/// `AUDCLNT_STREAMFLAGS_LOOPBACK`.
pub const LOOPBACK: u32 = 0x0002_0000;
/// `AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM`: insert a channel matrixer and a
/// sample-rate converter between the engine's mix format and ours.
pub const AUTOCONVERTPCM: u32 = 0x8000_0000;
/// `AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY`: with `AUTOCONVERTPCM`, the
/// better converter — "if the audio is ultimately intended to be heard by
/// humans".
pub const SRC_DEFAULT_QUALITY: u32 = 0x0800_0000;

/// The flag sets to try, in order, for one capture mode.
///
/// Both modes ask for 48 kHz stereo f32 and need the engine to convert to
/// it, process loopback included: its format being "ours to specify" (the
/// R34 assumption) does not mean the engine converts well unasked. Without
/// these flags a 44.1 kHz output device left a discontinuity at every 10 ms
/// packet boundary. Microsoft's ApplicationLoopback sample passes
/// `AUTOCONVERTPCM` on this path and names `SRC_DEFAULT_QUALITY` as the
/// better resampler. Plain `LOOPBACK` is the last resort: a Windows build
/// that rejects the conversion flags on the virtual device still gets audio.
pub fn initialize_attempts(mode: AudioMode) -> &'static [u32] {
    match mode {
        AudioMode::ProcessLoopback { .. } | AudioMode::ExcludeProcessTree { .. } => {
            &[LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY, LOOPBACK]
        }
        AudioMode::SystemLoopback => &[LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY],
        AudioMode::Off => &[],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONVERTED: u32 = LOOPBACK | AUTOCONVERTPCM | SRC_DEFAULT_QUALITY;

    #[test]
    fn process_loopback_asks_for_the_quality_resampler_first() {
        // 2026-12-06: without these flags, a 44.1 kHz output device made
        // process loopback deliver 48 kHz audio with a discontinuity at
        // every 10 ms packet boundary, a constant crackle on every viewer.
        let attempts = initialize_attempts(AudioMode::ProcessLoopback { pid: 1 });
        assert_eq!(attempts.first(), Some(&CONVERTED));
    }

    #[test]
    fn process_loopback_falls_back_to_plain_loopback_last() {
        // A Windows build that rejects the conversion flags on the virtual
        // process-loopback device still gets audio, not none.
        let attempts = initialize_attempts(AudioMode::ProcessLoopback { pid: 1 });
        assert_eq!(attempts.last(), Some(&LOOPBACK));
        assert_eq!(attempts.len(), 2);
    }

    #[test]
    fn exclude_mode_is_process_loopback_and_asks_the_same() {
        // R97 D25: the same virtual device, so the same conversion story.
        assert_eq!(
            initialize_attempts(AudioMode::ExcludeProcessTree { pid: 1 }),
            initialize_attempts(AudioMode::ProcessLoopback { pid: 1 })
        );
    }

    #[test]
    fn system_loopback_keeps_its_single_converted_attempt() {
        assert_eq!(initialize_attempts(AudioMode::SystemLoopback), &[CONVERTED]);
    }

    #[test]
    fn off_opens_nothing() {
        assert!(initialize_attempts(AudioMode::Off).is_empty());
    }
}
