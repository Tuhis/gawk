//! D11's thermal rule (*provisional* until AN0): heat steps the broadcast
//! down, never stops it. Kotlin hears `PowerManager`'s thermal status and
//! asks here what to do.

use gawk_client::broadcast::Quality;

/// `PowerManager.THERMAL_STATUS_SEVERE` and `_CRITICAL`.
pub const THERMAL_STATUS_SEVERE: i32 = 3;
pub const THERMAL_STATUS_CRITICAL: i32 = 4;

/// The quality to run at under thermal `status`, when it differs from
/// `current`; `None` to leave it. At SEVERE the broadcast steps down one
/// rung, at CRITICAL it drops to Cellular — with two rungs, both are
/// Cellular. It never steps back up by itself: the user's quality choice
/// does that.
#[uniffi::export]
pub fn thermal_quality(status: i32, current: Quality) -> Option<Quality> {
    (status >= THERMAL_STATUS_SEVERE && current != Quality::Cellular).then_some(Quality::Cellular)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heat_steps_down_and_never_stops_or_steps_up() {
        for status in 0..THERMAL_STATUS_SEVERE {
            assert_eq!(thermal_quality(status, Quality::Standard), None, "{status}");
        }
        assert_eq!(
            thermal_quality(THERMAL_STATUS_SEVERE, Quality::Standard),
            Some(Quality::Cellular)
        );
        assert_eq!(
            thermal_quality(THERMAL_STATUS_CRITICAL, Quality::Standard),
            Some(Quality::Cellular)
        );
        assert_eq!(thermal_quality(6, Quality::Cellular), None, "already down");
        assert_eq!(thermal_quality(0, Quality::Cellular), None, "no step up");
    }
}
