package hub

import (
	"errors"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Short forms of Subscribe for this package's tests.

func (r *Registry) subscribeReliable(id string, conn Conn, parityK int) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{Mode: wire.DeliveryReliable, ParityRequested: parityK, ParityServed: parityK})
}

func (r *Registry) subscribeInternal(id string, conn Conn) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{Internal: true})
}

func (r *Registry) subscribeDVR(id string, conn Conn, bufferMs, parityK int, owner string) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{Mode: wire.DeliveryDVR, BufferMs: bufferMs,
		ParityRequested: parityK, ParityServed: parityK, Owner: owner})
}

func (r *Registry) subscribeParity(id string, conn Conn, parityK int, owner string) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{ParityRequested: parityK, ParityServed: parityK, Owner: owner})
}

func (r *Registry) subscribeStripeLeg(id string, conn Conn, leg StripeLeg, parityK int) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{Stripe: &leg, ParityRequested: parityK, ParityServed: parityK})
}

func (r *Registry) subscribeLeg(id string, conn Conn, o LegOptions) (*Subscriber, error) {
	return r.Subscribe(id, conn, SubscribeSpec{Leg: &o})
}

// viewerSubscribers is the broadcast's local count of watching humans.
func (r *Registry) viewerSubscribers(id string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	if b := r.hubs[id]; b != nil {
		return b.externalHumansLocked()
	}
	return 0
}

// Combinations no route asks for are refused, not half-served.
func TestSubscribeRefusesAnInvalidSpec(t *testing.T) {
	r := NewRegistry(discardLog, Options{StripedDelivery: true, StripedDVR: true})
	id, _, err := r.StartPublish("")
	if err != nil {
		t.Fatalf("StartPublish: %v", err)
	}
	const owner = "aabbccdd00112233"
	leg := func() *StripeLeg { return &StripeLeg{N: 2, Member: 1, Owner: owner} }
	for name, sp := range map[string]SubscribeSpec{
		"internal and reliable": {Internal: true, Mode: wire.DeliveryReliable},
		"internal and owned":    {Internal: true, Owner: owner},
		"internal with parity":  {Internal: true, ParityServed: 1},
		"live edge with buffer": {BufferMs: 2000},
		"internal with buffer":  {Internal: true, BufferMs: 2000},
		"reliable and owned":    {Mode: wire.DeliveryReliable, Owner: owner},
		"internal stripe leg":   {Internal: true, Stripe: leg()},
		"PoP leg on the ring":   {Leg: &LegOptions{}, Mode: wire.DeliveryDVR, BufferMs: 2000},
		"stripe leg with mode":  {Stripe: leg(), Mode: wire.DeliveryDVR, BufferMs: 2000},
		"stripe leg with owner": {Stripe: leg(), Owner: owner},
	} {
		if _, err := r.Subscribe(id, &fakeSender{}, sp); !errors.Is(err, ErrInvalidSubscribe) {
			t.Errorf("%s: %v, want ErrInvalidSubscribe", name, err)
		}
	}
	if got := r.DownstreamSessions(id); got != 0 {
		t.Errorf("%d refused sessions are on the hub", got)
	}
}
