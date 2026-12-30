package eventbus

import (
	"context"
	"errors"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// FeedState says whether the stored activity can be trusted to be current
// (R103, docs/106 D6). It is about this portal's half of the feed only: a
// relay that publishes nothing looks the same here as a relay with nothing to
// say, which is why the API checks the scan against the rows as well.
type FeedState string

const (
	// FeedOff: no bus is configured.
	FeedOff FeedState = ""
	// FeedOK: nothing is waiting, or what waits is being worked through.
	FeedOK FeedState = "ok"
	// FeedBehind: messages wait, and nothing is acking them or storing them
	// fails.
	FeedBehind FeedState = "behind"
	// FeedUnknown: this replica could not ask.
	FeedUnknown FeedState = "unknown"
)

const (
	// feedTTL is how long an answer is reused, so open tabs do not multiply
	// calls to NATS. It is also the least time between two looks.
	feedTTL = 5 * time.Second
	// feedStall is how long the consumer must have acked nothing for waiting
	// messages to mean it has stopped.
	feedStall = 60 * time.Second
	// feedTimeout bounds one question. The broadcasts page waits on it.
	feedTimeout = 2 * time.Second
)

// feedCheck is the cached answer and the last look it came from.
type feedCheck struct {
	at    time.Time
	state FeedState
	// stalledAt is the ack floor of a look that found a stall, valid while
	// stalled: one look can catch a message in the instant between arriving
	// and being acked after a quiet hour, two at the same floor cannot.
	stalled   bool
	stalledAt uint64
}

// Feed reports whether the durable consumer is keeping up. Any replica can
// answer: it asks NATS about the consumer rather than reading the leader's
// memory, which on the other replicas is empty. It needs no grant the leader
// does not already use, since binding to the consumer reads the same
// information.
func (c *Consumer) Feed(ctx context.Context) FeedState {
	if c == nil {
		return FeedOff
	}
	c.feedMu.Lock()
	defer c.feedMu.Unlock()
	now := c.opts.Now()
	if !c.feed.at.IsZero() && now.Sub(c.feed.at) < feedTTL {
		return c.feed.state
	}
	info, err := c.consumerInfo(ctx)
	switch {
	case err != nil && ctx.Err() != nil:
		// The caller went away. That is no news about the bus: leave the last
		// look alone for the next caller.
		return FeedUnknown
	case err != nil:
		c.log.Debug("event bus feed check failed", "err", err)
		c.feed = feedCheck{at: now, state: FeedUnknown}
	default:
		c.feed = c.feed.next(now, info)
	}
	return c.feed.state
}

// next folds one look into the check.
func (f feedCheck) next(now time.Time, info *jetstream.ConsumerInfo) feedCheck {
	waiting := info.NumPending > 0 || info.NumAckPending > 0
	last := info.AckFloor.Last
	// A message on its second try was not stored on its first (AckWait passed),
	// whatever else is being acked: viewer counts are, without being stored.
	stalled := waiting && (info.NumRedelivered > 0 || last == nil || now.Sub(*last) > feedStall)
	out := feedCheck{at: now, state: FeedOK, stalled: stalled, stalledAt: info.AckFloor.Stream}
	if stalled && f.stalled && f.stalledAt == out.stalledAt {
		out.state = FeedBehind
	}
	return out
}

func (c *Consumer) consumerInfo(ctx context.Context) (*jetstream.ConsumerInfo, error) {
	c.connMu.Lock()
	nc, js := c.nc, c.js
	c.connMu.Unlock()
	if nc == nil || js == nil || !nc.IsConnected() {
		return nil, errors.New("eventbus: not connected")
	}
	ctx, cancel := context.WithTimeout(ctx, feedTimeout)
	defer cancel()
	cons, err := js.Consumer(ctx, c.opts.Stream, c.durable())
	if err != nil {
		return nil, err
	}
	// Consumer has just fetched it.
	return cons.CachedInfo(), nil
}
