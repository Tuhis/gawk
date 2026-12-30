// Package timesync is the relay-side estimator of another clock's offset
// from TimeSync exchanges (wire.TypeTimeSync): NTP-style samples, lowest RTT
// of the last SampleWindow wins, because the fastest exchange is the most
// symmetric one (error ≈ that sample's rtt/2).
//
// It is the Go port of the client's TimeSyncEstimator
// (gawk-app/src/transport/time-sync.ts) and the one copy in this module:
// the publisher engine measures the relay's clock with it, and an edge pull
// and a PoP leg measure their upstream's. The two had a copy each.
package timesync

// SampleWindow is the rolling sample count (TS: TIME_SYNC_SAMPLE_WINDOW).
const SampleWindow = 8

type sample struct {
	offsetUs int64
	rttUs    uint64
}

// Estimator holds the window. The zero value is ready; it is not safe for
// concurrent use, so a caller that records and reads from different
// goroutines locks around it.
type Estimator struct {
	samples []sample
}

// Record ingests one echoed exchange: t0Us is the local send time,
// serverTimeUs the other clock at its reply, t1Us the local receive time
// (all µs; t0 and t1 on one local clock). otherUs ≈ localUs + offsetUs.
func (e *Estimator) Record(t0Us, serverTimeUs, t1Us uint64) {
	if t1Us < t0Us {
		return // impossible exchange (bogus/forged echo)
	}
	rttUs := t1Us - t0Us
	offsetUs := int64(serverTimeUs) - int64(t0Us+rttUs/2)
	e.samples = append(e.samples, sample{offsetUs: offsetUs, rttUs: rttUs})
	if len(e.samples) > SampleWindow {
		e.samples = e.samples[1:]
	}
}

// Best returns the lowest-RTT sample in the window; ok is false before the
// first sample. The earliest of equally fast samples wins.
func (e *Estimator) Best() (offsetUs int64, rttUs uint64, ok bool) {
	if len(e.samples) == 0 {
		return 0, 0, false
	}
	best := e.samples[0]
	for _, s := range e.samples[1:] {
		if s.rttUs < best.rttUs {
			best = s
		}
	}
	return best.offsetUs, best.rttUs, true
}
