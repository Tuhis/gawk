//! The talk gate (docs/95 D4): what decides, block by block, whether this
//! participant is sending. Voice activity is a level gate on the processed
//! microphone signal — Apple's voice processing has already suppressed
//! steady noise — open while a block is at or above the threshold and held
//! open for 300 ms after the last one (docs/82's hangover). Push to talk
//! sends exactly while the button is held.

/// How long the gate stays open after the last loud block.
pub const HANGOVER_BLOCKS: u32 = 30;
/// The voice-activity threshold's default and bounds, dBFS (docs/95 D4).
pub const DEFAULT_THRESHOLD_DB: f32 = -45.0;
pub const MIN_THRESHOLD_DB: f32 = -60.0;
pub const MAX_THRESHOLD_DB: f32 = -20.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TalkMode {
    /// Sends while the level is at or above the threshold (dBFS).
    VoiceActivity { threshold_db: f32 },
    /// Sends while the button is held.
    PushToTalk,
}

impl Default for TalkMode {
    fn default() -> Self {
        TalkMode::VoiceActivity {
            threshold_db: DEFAULT_THRESHOLD_DB,
        }
    }
}

/// The RMS level of one block, dBFS (−120 for silence).
pub fn level_db(block: &[f32]) -> f32 {
    if block.is_empty() {
        return -120.0;
    }
    let sum: f32 = block.iter().map(|s| s * s).sum();
    let rms = (sum / block.len() as f32).sqrt();
    if rms <= 1e-6 {
        -120.0
    } else {
        (20.0 * rms.log10()).max(-120.0)
    }
}

#[derive(Debug, Default)]
pub struct TalkGate {
    pub mode: TalkMode,
    /// Push to talk: the button is down.
    pub held: bool,
    hold_left: u32,
}

impl TalkGate {
    pub fn new(mode: TalkMode) -> Self {
        TalkGate {
            mode,
            held: false,
            hold_left: 0,
        }
    }

    /// Whether the gate is open for this block, from its level.
    pub fn block(&mut self, level_db: f32) -> bool {
        match self.mode {
            TalkMode::PushToTalk => {
                self.hold_left = 0;
                self.held
            }
            TalkMode::VoiceActivity { threshold_db } => {
                if level_db >= threshold_db {
                    self.hold_left = HANGOVER_BLOCKS;
                    true
                } else if self.hold_left > 0 {
                    self.hold_left -= 1;
                    true
                } else {
                    false
                }
            }
        }
    }

    /// Closes the gate at once (muted, deafened, disconnected): no
    /// hangover carries over into the next spurt.
    pub fn reset(&mut self) {
        self.hold_left = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_is_rms_in_dbfs() {
        assert_eq!(level_db(&[0.0; 480]), -120.0);
        assert!((level_db(&[1.0; 480]) - 0.0).abs() < 0.01);
        assert!((level_db(&[0.1; 480]) + 20.0).abs() < 0.01);
        assert!((level_db(&[-0.01; 480]) + 40.0).abs() < 0.01);
    }

    #[test]
    fn voice_activity_opens_on_level_and_holds_300_ms() {
        let mut g = TalkGate::new(TalkMode::VoiceActivity {
            threshold_db: -40.0,
        });
        assert!(!g.block(-50.0), "under the threshold");
        assert!(g.block(-40.0), "at the threshold");
        for i in 0..HANGOVER_BLOCKS {
            assert!(g.block(-90.0), "held through block {i}");
        }
        assert!(!g.block(-90.0), "closed after 300 ms");
        g.block(-10.0);
        g.reset();
        assert!(!g.block(-90.0), "a reset carries no hangover");
    }

    #[test]
    fn push_to_talk_follows_the_button_only() {
        let mut g = TalkGate::new(TalkMode::PushToTalk);
        assert!(!g.block(0.0), "loud but not held");
        g.held = true;
        assert!(g.block(-120.0), "held and silent still sends");
        g.held = false;
        assert!(!g.block(0.0), "released: no hangover");
    }
}
