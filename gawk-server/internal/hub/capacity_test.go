package hub

import (
	"errors"
	"testing"
	"time"
)

// docs/22 Decision 10: an edge hub is derived state, exempt from
// MaxBroadcasts. Every check counted the registry's whole hub map, so on a
// small home the pulls it served refused its own broadcasters.
func TestEdgeHubsDoNotFillMaxBroadcasts(t *testing.T) {
	r := NewRegistry(discardLog, Options{MaxBroadcasts: 2, BroadcastGrace: time.Hour})
	for _, id := range []string{"AAAAAA", "BBBBBB", "CCCCCC"} {
		_, pub, err := r.EdgePublish(id)
		if err != nil {
			t.Fatalf("EdgePublish(%s): %v", id, err)
		}
		if id == "CCCCCC" {
			pub.Close() // waiting, or between two pulls: still an edge
		}
	}
	if err := r.CheckPublishNew(); err != nil {
		t.Fatalf("CheckPublishNew with only edge hubs = %v, want nil", err)
	}
	if _, _, err := r.StartPublish(""); err != nil {
		t.Fatalf("StartPublish beside edge hubs: %v", err)
	}
	if _, _, err := r.StartCameraPublish("faces", 0); err != nil {
		t.Fatalf("StartCameraPublish beside edge hubs: %v", err)
	}

	// Two origins: full, whichever way a third one arrives.
	if err := r.CheckPublishNew(); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("CheckPublishNew at the cap = %v, want ErrMaxBroadcasts", err)
	}
	if _, _, err := r.StartPublish(""); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("StartPublish at the cap = %v, want ErrMaxBroadcasts", err)
	}
	if _, _, err := r.StartCameraPublish("faces", 0); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("StartCameraPublish at the cap = %v, want ErrMaxBroadcasts", err)
	}
	if _, _, err := r.ResumePublish("DDDDDD"); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("ResumePublish of an unknown ID at the cap = %v, want ErrMaxBroadcasts", err)
	}
}

// A graced origin still holds its slot: its broadcaster may come back.
func TestGracedOriginStillCountsAgainstMaxBroadcasts(t *testing.T) {
	r := NewRegistry(discardLog, Options{MaxBroadcasts: 1, BroadcastGrace: time.Hour})
	id, pub, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	pub.Close()
	if err := r.CheckPublishNew(); !errors.Is(err, ErrMaxBroadcasts) {
		t.Fatalf("CheckPublishNew beside a graced origin = %v, want ErrMaxBroadcasts", err)
	}
	if _, _, err := r.ResumePublish(id); err != nil {
		t.Fatalf("its own reclaim: %v", err)
	}
}

// An exempt edge hub that becomes the origin (its broadcaster re-homes here)
// takes a slot then, so it must find one free, whether or not the pull still
// holds the publisher slot.
func TestEdgeHubBecomingOriginNeedsASlot(t *testing.T) {
	r := NewRegistry(discardLog, Options{MaxBroadcasts: 1, BroadcastGrace: time.Hour})
	_, pull, err := r.EdgePublish("AAAAAA")
	if err != nil {
		t.Fatalf("EdgePublish: %v", err)
	}
	other, origin, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	if _, _, err := r.ResumePublish("AAAAAA"); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("claim of an edge hub (pull attached) at the cap = %v, want ErrMaxBroadcasts", err)
	}
	pull.Close()
	if _, _, err := r.ResumePublish("AAAAAA"); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("claim of an edge hub at the cap = %v, want ErrMaxBroadcasts", err)
	}
	if _, _, known := r.BroadcastState("AAAAAA"); !known {
		t.Error("the refused claim removed the edge hub its viewers are on")
	}

	origin.Close()
	r.EndBroadcast(other)
	if _, _, err := r.ResumePublish("AAAAAA"); err != nil {
		t.Fatalf("claim of an edge hub with a slot free: %v", err)
	}
	if err := r.CheckPublishNew(); !errors.Is(err, ErrMaxBroadcasts) {
		t.Errorf("the claimed hub does not count: CheckPublishNew = %v, want ErrMaxBroadcasts", err)
	}
}

// docs/76 item 14: a PoP's broadcast counts against the PoP's own limit,
// never the fleet's -max-broadcasts, from the waiting hub through the leg and
// the grace after it. A full home must not refuse the leg either.
func TestPopFedBroadcastDoesNotCountAgainstMaxBroadcasts(t *testing.T) {
	r := NewRegistry(discardLog, Options{MaxBroadcasts: 1, BroadcastGrace: time.Hour})
	_, wait, err := r.EdgePublish("AAAAAA")
	if err != nil {
		t.Fatalf("EdgePublish: %v", err)
	}
	wait.Close()
	id, origin, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	_, leg, err := r.ResumePopLeg("AAAAAA")
	if err != nil {
		t.Fatalf("ResumePopLeg on its waiting hub at the cap: %v", err)
	}
	if _, _, err := r.ResumePopLeg("BBBBBB"); err != nil {
		t.Fatalf("ResumePopLeg of an unknown ID at the cap: %v", err)
	}
	origin.Close()
	r.EndBroadcast(id)
	if err := r.CheckPublishNew(); err != nil {
		t.Errorf("CheckPublishNew beside live PoP legs = %v, want nil", err)
	}
	leg.Close()
	if err := r.CheckPublishNew(); err != nil {
		t.Errorf("CheckPublishNew beside a graced PoP broadcast = %v, want nil", err)
	}
}
