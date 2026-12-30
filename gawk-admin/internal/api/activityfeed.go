package api

// Whether recent activity can be trusted to be complete (R103, docs/106 §5).
// Two checks, because either half of the feed can stop: the durable consumer
// says whether this portal is keeping up, and the scan says whether the relays
// are publishing: a stream that is live with no stored start is an event that
// never arrived. Neither uses the leader's memory, so any replica answers.

import (
	"context"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/eventbus"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
)

const (
	// startGrace is how long a start event has to be stored.
	startGrace = time.Minute
	// startWindow is how far back a missing start still counts as recent.
	startWindow = 10 * time.Minute
	// startSlack allows for the scan's and the event's own rounding. Both
	// times come from the same pod's clock.
	startSlack = 2 * time.Second
)

// activityFeedJSON is absent from the page when no bus is configured.
type activityFeedJSON struct {
	State eventbus.FeedState `json:"state"`
}

// askFeed puts the question to the bus and returns at once. NATS can take its
// whole timeout to not answer, and the page must not add that to a slow scan.
func (a *API) askFeed(ctx context.Context) <-chan eventbus.FeedState {
	out := make(chan eventbus.FeedState, 1)
	if a.opts.Bus == nil {
		out <- eventbus.FeedOff
		return out
	}
	go func() { out <- a.opts.Bus.Feed(ctx) }()
	return out
}

func (a *API) activityFeed(ctx context.Context, state eventbus.FeedState, snap relayscan.Snapshot) *activityFeedJSON {
	if state == eventbus.FeedOff {
		return nil
	}
	if state == eventbus.FeedOK {
		missing, err := a.startMissing(ctx, snap)
		switch {
		case err != nil:
			a.log.Warn("checking the activity feed against the scan failed", "err", err)
			state = eventbus.FeedUnknown
		case missing:
			state = eventbus.FeedBehind
		}
	}
	return &activityFeedJSON{State: state}
}

// startMissing reports whether a stream that started recently has no stored
// start.
func (a *API) startMissing(ctx context.Context, snap relayscan.Snapshot) (bool, error) {
	now := a.now()
	started := map[string]time.Time{}
	var keys []string
	for _, b := range snap.Broadcasts {
		age := now.Sub(b.StartedAt)
		// Only the origin knows when a broadcast started, and only a
		// publisher's claim is published.
		if b.OriginPod == "" || !b.PublisherActive || b.Key == "" || age < startGrace || age > startWindow {
			continue
		}
		started[b.Key] = b.StartedAt
		keys = append(keys, b.Key)
	}
	if len(keys) == 0 {
		return false, nil
	}
	stored, err := a.opts.Store.LastStarted(ctx, keys, now.Add(-startWindow-startSlack))
	if err != nil {
		return false, err
	}
	for key, at := range started {
		if stored[key].Before(at.Add(-startSlack)) {
			return true, nil
		}
	}
	return false, nil
}
