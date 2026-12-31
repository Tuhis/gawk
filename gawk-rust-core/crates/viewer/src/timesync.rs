//! The client side of TimeSync (0x05): the SPA's `transport/time-sync.ts`.
//!
//! Ping the relay every [`TIME_SYNC_INTERVAL_MS`]; from each echo take an
//! NTP-style sample mapping the local clock onto the relay's:
//! `rtt = t1 − t0`, `offset = server − (t0 + rtt/2)`, so
//! `relay_us ≈ local_us + offset_us`. The lowest-RTT sample of the last
//! [`TIME_SYNC_SAMPLE_WINDOW`](gawk_engine::timesync::TIME_SYNC_SAMPLE_WINDOW)
//! wins: queueing makes the out/back asymmetry large, so the fastest exchange
//! is the most symmetric one. The samples are the engine's
//! [`TimeSyncEstimator`].

use gawk_engine::timesync::{TimeSyncEstimator, TimeSyncStats};
use gawk_wire::{TIME_SYNC_SIZE, TYPE_TIME_SYNC};

/// The SPA's `TIME_SYNC_INTERVAL_MS`.
pub const TIME_SYNC_INTERVAL_MS: f64 = 2000.0;

/// See the module docs. Pure: the caller passes its clock in µs.
#[derive(Debug, Default)]
pub struct TimeSync {
    est: TimeSyncEstimator,
    next_ping_ms: Option<f64>,
}

impl TimeSync {
    pub fn new() -> Self {
        Self::default()
    }

    /// The ping datagram when one is due (the first at once on connect,
    /// then every [`TIME_SYNC_INTERVAL_MS`]).
    pub fn ping_due(&mut self, now_ms: f64) -> Option<Vec<u8>> {
        if self.next_ping_ms.is_some_and(|t| now_ms < t) {
            return None;
        }
        self.next_ping_ms = Some(now_ms + TIME_SYNC_INTERVAL_MS);
        let mut d = Vec::with_capacity(TIME_SYNC_SIZE);
        gawk_wire::append_time_sync(&mut d, (now_ms * 1000.0).round() as u64, 0);
        Some(d)
    }

    /// Consumes a TimeSync datagram (well-formed or not) and returns true;
    /// false means "not mine, route it on".
    pub fn handle(&mut self, dgram: &[u8], now_us: u64) -> bool {
        if dgram.len() < 2 || dgram[1] != TYPE_TIME_SYNC {
            return false;
        }
        if let Ok((t0, server)) = gawk_wire::parse_time_sync(dgram) {
            self.est.record(t0, server, now_us);
        }
        true
    }

    pub fn best(&self) -> Option<TimeSyncStats> {
        self.est.best()
    }

    /// A new session: new relay, new clock.
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pings_at_once_then_on_the_interval() {
        let mut t = TimeSync::new();
        let first = t.ping_due(1000.0).unwrap();
        assert_eq!(gawk_wire::parse_time_sync(&first).unwrap(), (1_000_000, 0));
        assert!(t.ping_due(2999.0).is_none());
        assert!(t.ping_due(3000.0).is_some());
    }

    #[test]
    fn consumes_only_time_sync_datagrams() {
        let mut t = TimeSync::new();
        let mut echo = Vec::new();
        gawk_wire::append_time_sync(&mut echo, 1_000, 9_000);
        assert!(t.handle(&echo, 1_200));
        assert_eq!(t.best().unwrap().rtt_ms, 0.2);
        assert!(t.handle(&echo[..5], 1_300), "malformed is still consumed");
        let mut count = Vec::new();
        gawk_wire::append_viewer_count(&mut count, 3);
        assert!(!t.handle(&count, 1_400));
    }
}
