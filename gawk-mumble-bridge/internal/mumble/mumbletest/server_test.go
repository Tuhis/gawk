package mumbletest

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-mumble-bridge/internal/mumble"
)

func dial(t *testing.T, s *Server, name string) *mumble.Client {
	t.Helper()
	c, err := mumble.Dial(context.Background(), mumble.Config{Addr: s.Addr(), Username: name,
		TLS: mumble.TLSOptions{InsecureSkipVerify: true}, DialTimeout: 3 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// Murmur handles one message at a time and announces a channel inside the
// handler that made it, so a client that loses a create race has the
// winner's channel before its own denial. The fake must too: a bridge that
// retries on DenyChannelName otherwise finds nothing, many times over, and
// gives up (TestPrivateSessionReentersOnce flaked so on a loaded runner).
func TestLosingCreateRaceSeesTheWinnersChannelFirst(t *testing.T) {
	s := Start(t)
	parent := s.AddChannel(0, "Gawk")
	winner, loser := dial(t, s, "winner"), dial(t, s, "loser")
	created := make(chan struct{})
	s.mu.Lock()
	s.testCreated = func() {
		close(created)
		time.Sleep(200 * time.Millisecond) // a starved goroutine
	}
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	go func() { _, _ = winner.MakeChannel(ctx, parent, "room", true) }()
	<-created
	s.mu.Lock()
	s.testCreated = nil
	s.mu.Unlock()
	_, err := loser.MakeChannel(ctx, parent, "room", true)
	var den *mumble.DeniedError
	if !errors.As(err, &den) || den.Type != mumble.DenyChannelName {
		t.Fatalf("the loser's create: %v", err)
	}
	if _, ok := loser.FindChild(parent, "room"); !ok {
		t.Fatal("the loser was denied before it heard of the winner's channel")
	}
}

// Murmur gives a new temporary channel the removed one's ID, and every
// client hears the removal before the next creation. A client that heard
// them the other way round would drop the new channel for the old one's
// removal and never see it again.
func TestRemovalIsHeardBeforeAReusedIDsCreation(t *testing.T) {
	s := Start(t)
	parent := s.AddChannel(0, "Gawk")
	first, second, observer := dial(t, s, "first"), dial(t, s, "second"), dial(t, s, "observer")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	old, err := first.MakeChannel(ctx, parent, "room", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := waitFor(ctx, func() bool { _, ok := observer.FindChild(parent, "room"); return ok }); err != nil {
		t.Fatal("the observer never heard of the first channel")
	}
	removing := make(chan struct{})
	s.mu.Lock()
	s.testRemoved = func() {
		close(removing)
		time.Sleep(200 * time.Millisecond) // a starved goroutine
	}
	s.mu.Unlock()
	removed := make(chan struct{})
	go func() { s.RemoveChannel(old); close(removed) }()
	<-removing
	s.mu.Lock()
	s.testRemoved = nil
	s.mu.Unlock()
	id, err := second.MakeChannel(ctx, parent, "room", true)
	if err != nil {
		t.Fatal(err)
	}
	if id != old {
		t.Fatalf("the fake gave the new channel ID %d, not the old one's %d", id, old)
	}
	<-removed
	// Anything the server says next reaches the observer after the removal.
	s.SetMute(observer.Session(), true)
	if err := waitFor(ctx, func() bool { return observer.Self().Mute }); err != nil {
		t.Fatal("the observer never heard its mute")
	}
	if _, ok := observer.FindChild(parent, "room"); !ok {
		t.Fatal("the observer lost the new channel to the old one's removal")
	}
}

func waitFor(ctx context.Context, cond func() bool) error {
	for !cond() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * time.Millisecond):
		}
	}
	return nil
}
