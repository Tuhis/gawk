package eventbus

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/Tuhis/gawk/gawk-admin/internal/testwait"
	"github.com/Tuhis/gawk/gawk-server/events"
)

func look(pending uint64, floor uint64, acked *time.Time) *jetstream.ConsumerInfo {
	return &jetstream.ConsumerInfo{NumPending: pending, AckFloor: jetstream.SequenceInfo{Stream: floor, Last: acked}}
}

// The rule itself: one look at waiting messages is not a stall, two at the
// same ack floor are, and any progress clears it.
func TestFeedNeedsTwoLooksAtTheSameFloor(t *testing.T) {
	now := time.Now()
	longAgo, justNow := now.Add(-time.Hour), now.Add(-time.Second)
	var f feedCheck
	for i, step := range []struct {
		info *jetstream.ConsumerInfo
		want FeedState
	}{
		{look(0, 7, &longAgo), FeedOK},     // quiet, not behind
		{look(1, 7, &longAgo), FeedOK},     // the first message after a quiet hour
		{look(3, 7, &longAgo), FeedBehind}, // nobody took it
		{look(2, 8, &longAgo), FeedOK},     // moving again
		{look(9, 8, &justNow), FeedOK},     // busy
		{look(9, 0, nil), FeedOK},          // never acked anything
		{look(9, 0, nil), FeedBehind},
		{look(0, 9, &justNow), FeedOK},
	} {
		f = f.next(now, step.info)
		if f.state != step.want {
			t.Fatalf("look %d = %q, want %q", i, f.state, step.want)
		}
	}
}

// Against a real server: the replica that is NOT the leader gives the leader's
// answer, when the feed keeps up and when it has stopped.
func TestFeedIsTheSameOnEveryReplica(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{}
	leader := leading(t, url, ing)
	other := newConsumer(t, url, nil)
	clock := time.Now()
	for _, c := range []*Consumer{leader, other} {
		c.opts.Now = func() time.Time { return clock }
	}
	ctx, cancel := context.WithCancel(context.Background())
	runCtx, stop := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); _ = leader.Run(runCtx) }()

	publish(t, url, "pod-a:1", events.TypeBroadcastStarted, "k7m2q9", events.BroadcastStartedData{BroadcastID: "k7m2q9"})
	testwait.Until(t, "the event to be acked", func() bool {
		info, err := other.consumerInfo(ctx)
		return err == nil && info.AckFloor.Stream == 1
	})
	both := func(want FeedState) {
		t.Helper()
		for name, c := range map[string]*Consumer{"leader": leader, "other": other} {
			if got := c.Feed(ctx); got != want {
				t.Errorf("%s: feed = %q, want %q", name, got, want)
			}
		}
	}
	both(FeedOK)

	// Nobody consumes any more, and an event arrives.
	stop()
	<-done
	// Run returns before its subscription is gone, and an event sent in between
	// would still be handled.
	testwait.Until(t, "the leader's last pull request to end", func() bool {
		info, err := other.consumerInfo(ctx)
		return err == nil && info.NumWaiting == 0
	})
	publish(t, url, "pod-a:2", events.TypeBroadcastEnded, "k7m2q9", events.BroadcastEndedData{BroadcastID: "k7m2q9"})
	clock = clock.Add(2 * feedStall)
	both(FeedOK) // the first look only notes it
	clock = clock.Add(time.Second)
	both(FeedOK) // cached
	clock = clock.Add(feedTTL)
	both(FeedBehind)
}

func TestFeedIsUnknownWhenTheBusCannotAnswer(t *testing.T) {
	ctx := context.Background()
	if got := newConsumer(t, "nats://127.0.0.1:1", nil).Feed(ctx); got != FeedUnknown {
		t.Errorf("unreachable NATS: feed = %q, want unknown", got)
	}
	// Reachable, but nothing has made the durable yet.
	c := newConsumer(t, runNATS(t), nil)
	if got := c.Feed(ctx); got != FeedUnknown {
		t.Errorf("no consumer: feed = %q, want unknown", got)
	}
	if _, err := c.consumerInfo(ctx); err == nil || errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v, want NATS's own refusal", err)
	}
}

// A caller that gave up says nothing about the bus, so it must not leave
// "unknown" behind for the next one.
func TestFeedDoesNotCacheACancelledCaller(t *testing.T) {
	c := leading(t, runNATS(t), nil)
	if _, err := c.stream.CreateOrUpdateConsumer(t.Context(), jetstream.ConsumerConfig{
		Durable: ConsumerName, AckPolicy: jetstream.AckExplicitPolicy,
	}); err != nil {
		t.Fatal(err)
	}
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	if got := c.Feed(gone); got != FeedUnknown {
		t.Errorf("cancelled: feed = %q, want unknown", got)
	}
	if got := c.Feed(t.Context()); got != FeedOK {
		t.Errorf("the next caller: feed = %q, want ok", got)
	}
}

// Viewer counts are acked without touching the table, so acks keep arriving
// while no event can be stored. The feed is behind all the same.
func TestFeedIsBehindWhenOnlyStoringFails(t *testing.T) {
	url := runNATS(t)
	ing := &fakeIngest{err: errors.New("disk full")}
	leader := leading(t, url, ing)
	// Atomic: the consumer is still running, and reading it, when it moves.
	var ahead atomic.Int64
	leader.opts.Now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	// Redelivery comes after 30 s in production; a test cannot wait for it.
	if _, err := leader.stream.CreateOrUpdateConsumer(ctx, jetstream.ConsumerConfig{
		Durable: ConsumerName, AckPolicy: jetstream.AckExplicitPolicy, AckWait: 200 * time.Millisecond, MaxDeliver: -1,
	}); err != nil {
		t.Fatal(err)
	}
	leader.opts.ManageStream = false // keep that consumer as it is
	done := make(chan struct{})
	go func() { defer close(done); _ = leader.Run(ctx) }()
	defer func() { cancel(); <-done }()

	publish(t, url, "pod-a:1", events.TypeRoomParticipantJoined, "friday", events.RoomParticipantJoinedData{})
	publish(t, url, "pod-a:2", events.TypeBroadcastViewers, "k7m2q9", events.BroadcastViewersData{BroadcastID: "k7m2q9"})
	testwait.Until(t, "a delta acked and the join tried again", func() bool {
		info, err := leader.consumerInfo(ctx)
		return err == nil && info.AckFloor.Last != nil && info.NumRedelivered > 0
	})
	if got := leader.Feed(ctx); got != FeedOK {
		t.Errorf("first look = %q, want ok", got)
	}
	ahead.Add(int64(2 * feedTTL))
	if got := leader.Feed(ctx); got != FeedBehind {
		t.Errorf("second look = %q, want behind", got)
	}

	// Storing works again: the waiting join goes in, and the warning goes.
	ing.mu.Lock()
	ing.err = nil
	ing.mu.Unlock()
	testwait.Until(t, "the join to be stored and acked", func() bool {
		info, err := leader.consumerInfo(ctx)
		return err == nil && info.AckFloor.Stream == 2
	})
	ahead.Add(int64(2 * feedTTL))
	if got := leader.Feed(ctx); got != FeedOK {
		t.Errorf("after recovery = %q, want ok", got)
	}
}
