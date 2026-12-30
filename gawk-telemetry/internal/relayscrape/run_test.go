package relayscrape

import (
	"context"
	"reflect"
	"testing"
	"time"
)

// signalSink forwards each round, so a test waits on the scrape itself.
type signalSink struct {
	*fakeSink
	rounds chan Round
}

func (s signalSink) ObserveRelay(r Round) {
	s.fakeSink.ObserveRelay(r)
	s.rounds <- r
}

// Run scrapes once immediately — a fresh pod must not wait a whole interval
// for its first view of the fleet — and returns when its context ends.
func TestRunScrapesAtOnceAndStopsWithItsContext(t *testing.T) {
	srv := podServing(t, originStatusz)
	sink := signalSink{fakeSink: newFakeSink(), rounds: make(chan Round, 4)}
	s, err := New(Options{
		Resolve: StaticResolver([]string{addrOf(srv)}), Sink: sink,
		// Far longer than the test: any round seen came from the immediate scrape.
		Interval: time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		s.Run(ctx)
		close(done)
	}()
	select {
	case r := <-sink.rounds:
		if !r.Complete || r.Pods != 1 || len(r.Observations) == 0 {
			t.Errorf("first round = %+v", r)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("Run did not scrape before its first tick")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("Run did not return after its context ended")
	}
	if n := len(sink.rounds); n != 0 {
		t.Errorf("%d extra rounds inside a one-hour interval", n)
	}
}

func TestNewRequiresAResolverAndASink(t *testing.T) {
	if _, err := New(Options{Sink: newFakeSink()}); err == nil {
		t.Error("New without a resolver succeeded")
	}
	if _, err := New(Options{Resolve: StaticResolver(nil)}); err == nil {
		t.Error("New without a sink succeeded")
	}
}

// DNSResolver joins every address with the port, bracketing IPv6 so the
// result is dialable. Literal addresses resolve without a DNS server.
func TestDNSResolverJoinsHostAndPort(t *testing.T) {
	for host, want := range map[string][]string{
		"127.0.0.1": {"127.0.0.1:2112"},
		"::1":       {"[::1]:2112"},
	} {
		got, err := DNSResolver(host, 2112)(context.Background())
		if err != nil {
			t.Fatalf("resolve %s: %v", host, err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("DNSResolver(%q) = %v, want %v", host, got, want)
		}
	}
}

func TestStaticResolverReturnsACopy(t *testing.T) {
	addrs := []string{"a:1", "b:2"}
	r := StaticResolver(addrs)
	got, _ := r(context.Background())
	got[0] = "tampered"
	again, _ := r(context.Background())
	if again[0] != "a:1" {
		t.Error("a caller mutated the resolver's address list")
	}
}

func TestEdgeRolesAreTheDownstreamHops(t *testing.T) {
	for role, want := range map[string]bool{
		"edge": true, "pop-edge": true, "origin": false, "": false, "pop": false, "Edge": false,
	} {
		if got := IsEdgeRole(role); got != want {
			t.Errorf("IsEdgeRole(%q) = %v, want %v", role, got, want)
		}
	}
}
