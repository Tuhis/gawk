package hub

import (
	"sync"
	"time"
)

type bandwidthLimiter struct {
	mu     sync.Mutex
	rate   float64
	burst  float64
	tokens float64
	last   time.Time
}

func newBandwidthLimiter(rate float64) *bandwidthLimiter {
	return &bandwidthLimiter{
		rate:   rate,
		burst:  rate,
		tokens: rate,
		last:   time.Now(),
	}
}

func (l *bandwidthLimiter) consume(n int) bool {
	if l.rate <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now()
	elapsed := now.Sub(l.last).Seconds()
	l.last = now

	l.tokens += elapsed * l.rate
	if l.tokens > l.burst {
		l.tokens = l.burst
	}

	if l.tokens >= float64(n) {
		l.tokens -= float64(n)
		return true
	}
	return false
}

func (r *Registry) consumeBandwidth(n int) bool {
	if r.limiter == nil {
		return true
	}
	return r.limiter.consume(n)
}

// countBandwidthDrop records one bandwidth-limited *datagram* drop. It runs
// on drain goroutines, which can outlive their broadcast: after
// handleGraceExpiry has folded the hub's counters into the totals and deleted
// it, incrementing the orphaned hub struct would lose the count — credit the
// totals directly then.
func (b *broadcastHub) countBandwidthDrop(n int) {
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	c := b.sinkLocked()
	c.BandwidthDroppedDatagrams++
	c.BandwidthDroppedBytes += uint64(n)
}

// countBandwidthDropBytes records the bytes of a bandwidth-limited *keyframe*
// drop. The count itself lives in the subscriber's per-cause keyframe drop
// counters — bandwidthDroppedDatagrams must stay datagram-only so
// queue-overflow drops can be derived by subtraction without going negative.
func (b *broadcastHub) countBandwidthDropBytes(n int) {
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	b.sinkLocked().BandwidthDroppedBytes += uint64(n)
}
