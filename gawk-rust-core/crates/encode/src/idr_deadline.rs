//! The time limit on a GOP counted in frames (docs/54 D7, docs/38 D9,
//! docs/58 D5). Capture is damage-driven, so `fps/2` frames can take any
//! time at all: without a limit the first frame after a static spell is a
//! delta against a keyframe as old as the spell, and a screen that changes
//! twice a second takes 15 s over a GOP. A viewer joining then waits that
//! long for a picture, and one already watching could take the missing
//! keyframe for a wedged stream and reconnect (docs/gotchas.md).
//!
//! Pure and portable; the encoders apply it at their input.

/// The most capture time from one IDR to the next, in µs. Four times the
/// 500 ms GOP, so a source at 15 fps or more (of a 60 fps rung) keeps the
/// frame-counted cadence and its bitrate, and well under the viewers' 8 s
/// keyframe watchdog.
pub const MAX_IDR_GAP_US: u64 = 2_000_000;

/// Says when an input frame must be an IDR because the last one is too old.
#[derive(Debug, Default)]
pub struct IdrDeadline {
    /// The capture time of the newest IDR, seen or asked for; `None` before
    /// the first frame.
    last_us: Option<u64>,
}

impl IdrDeadline {
    pub fn new() -> Self {
        Self::default()
    }

    /// A frame captured at `now_us` goes into the encoder, `forced` to an
    /// IDR already or not. Returns whether it must be forced. The first
    /// frame is an IDR by itself. An asked-for IDR counts at once: an
    /// encoder may hold a frame until the next one, and must not be asked
    /// again meanwhile.
    pub fn on_input(&mut self, now_us: u64, forced: bool) -> bool {
        let due = self
            .last_us
            .is_some_and(|last| now_us.saturating_sub(last) >= MAX_IDR_GAP_US);
        if forced || due || self.last_us.is_none() {
            self.on_idr(now_us);
        }
        forced || due
    }

    /// The encoder made the frame captured at `at_us` an IDR.
    pub fn on_idr(&mut self, at_us: u64) {
        self.last_us = self.last_us.max(Some(at_us));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRAME_US: u64 = 16_667;

    #[test]
    fn the_first_frame_after_a_static_spell_is_an_idr() {
        let mut d = IdrDeadline::new();
        assert!(!d.on_input(0, false), "the first frame is one by itself");
        assert!(!d.on_input(FRAME_US, false));
        assert!(d.on_input(15_000_000, false));
        assert!(!d.on_input(15_000_000 + FRAME_US, false), "asked once");
    }

    #[test]
    fn a_slow_trickle_gets_an_idr_every_two_seconds() {
        let mut d = IdrDeadline::new();
        let at: Vec<u64> = (0..13u64)
            .map(|i| i * 500_000)
            .filter(|&t| d.on_input(t, false))
            .collect();
        assert_eq!(at, vec![2_000_000, 4_000_000, 6_000_000]);
    }

    #[test]
    fn an_encoder_keeping_its_own_gop_is_left_alone() {
        let mut d = IdrDeadline::new();
        for i in 0..600u64 {
            assert!(!d.on_input(i * FRAME_US, false), "frame {i}");
            if i % 30 == 0 {
                d.on_idr(i * FRAME_US);
            }
        }
    }

    #[test]
    fn a_late_report_of_an_older_idr_does_not_ask_again() {
        let mut d = IdrDeadline::new();
        d.on_input(0, false);
        assert!(d.on_input(5_000_000, false));
        d.on_idr(0);
        assert!(!d.on_input(5_000_000 + FRAME_US, false));
    }

    #[test]
    fn an_on_demand_idr_is_passed_on_and_restarts_the_limit() {
        let mut d = IdrDeadline::new();
        d.on_input(0, false);
        assert!(d.on_input(1_500_000, true));
        assert!(!d.on_input(3_000_000, false));
        assert!(d.on_input(3_500_000, false));
    }
}
