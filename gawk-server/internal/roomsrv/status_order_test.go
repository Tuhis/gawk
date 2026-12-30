package roomsrv

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// parkOnce holds the first call after arm until release.
type parkOnce struct {
	mu      sync.Mutex
	armed   bool
	entered chan struct{}
	gate    chan struct{}
}

func newParkOnce() *parkOnce {
	return &parkOnce{entered: make(chan struct{}), gate: make(chan struct{})}
}

func (p *parkOnce) arm() {
	p.mu.Lock()
	p.armed = true
	p.mu.Unlock()
}

func (p *parkOnce) pass() {
	p.mu.Lock()
	park := p.armed
	p.armed = false
	p.mu.Unlock()
	if park {
		close(p.entered)
		<-p.gate
	}
}

// The last person leaves as another arrives. status.emptySince must end up
// saying what the room is, occupied: with the stamp left behind the portal
// shows it as empty, and the janitor starts its clock from it.
func TestEmptySinceWritesLandInOrder(t *testing.T) {
	var (
		mu     sync.Mutex
		stored bool
		slow   = newParkOnce()
	)
	f := newFixture(t, func(o *Options) {
		storeHooks(o).roomEmpty = func(_ string, empty bool) {
			slow.pass() // a slow API server
			mu.Lock()
			stored = empty
			mu.Unlock()
		}
	})
	res := f.mint(t, "ABCDEF")
	a, _ := f.join(t, res.Code, "a", Grants{}, nil)
	slow.arm()
	var wg sync.WaitGroup
	wg.Go(a.Leave)
	<-slow.entered
	joined := make(chan struct{})
	wg.Go(func() {
		defer close(joined)
		c := newFakeConn()
		if _, err := f.reg.Join(res.Code, wire.RoomHello{Protocol: 1, Nickname: "b"}, Grants{}, nil, c); err != nil {
			t.Error(err)
		}
	})
	// Long enough for the second write to overtake the first, if it can.
	select {
	case <-joined:
	case <-time.After(200 * time.Millisecond):
	}
	close(slow.gate)
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if stored {
		t.Fatal("the room is stored as empty with someone in it")
	}
}

// slowClearStore is a store whose clearing of the override can be held up.
type slowClearStore struct {
	fakeAskStore
	slow *parkOnce
}

func (s *slowClearStore) SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error {
	if o == nil {
		s.slow.pass()
	}
	return s.fakeAskStore.SetOverride(ctx, code, o)
}

func (s *slowClearStore) stored() *rooms.AskToJoinOverride {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.override
}

// An operator's edit voids the keeper's override and clears it on the CR in
// the background. A keeper who sets a new one right after must keep it: were
// the clear to land last, the next home would read the operator's setting
// and could let anyone in.
func TestAKeepersOverrideSurvivesTheOperatorsClear(t *testing.T) {
	store := &slowClearStore{slow: newParkOnce()}
	f, _ := staticAskFixture(t, store)
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	set := func(flags uint8) {
		keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin, AskFlags: flags})
	}
	set(0)
	if o := store.stored(); o == nil || o.On {
		t.Fatalf("setup: stored override = %+v", o)
	}

	store.slow.arm()
	if err := f.reg.UpsertStatic(StaticRoom{Code: "family", Cameras: true, AttachSecret: "s3cret", Ask: AskState{AskToJoin: false}}); err != nil {
		t.Fatal(err)
	}
	<-store.slow.entered
	done := make(chan struct{})
	go func() { set(wire.RoomAskFlagOn); close(done) }()
	select {
	case <-done:
	case <-time.After(200 * time.Millisecond):
	}
	close(store.slow.gate)
	<-done
	// The clear is a goroutine of its own; let it finish if it is still due.
	time.Sleep(50 * time.Millisecond)
	if o := store.stored(); o == nil || !o.On {
		t.Fatalf("stored override = %+v, want the keeper's newer one", o)
	}
}

// The same clear, run only after the keeper's write landed.
func TestALateClearLeavesANewerOverride(t *testing.T) {
	store := &fakeAskStore{}
	f, _ := staticAskFixture(t, store)
	keeper, kc, err := f.joinAs(t, "family", "keeper", askCaps, JoinCreds{AttachSecret: "s3cret", HaveAttach: true})
	if err != nil {
		t.Fatal(err)
	}
	kc.nextState(t)
	keeper.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandSetAskToJoin})
	f.reg.clearOverride(keeper.room)
	store.mu.Lock()
	defer store.mu.Unlock()
	if store.override == nil {
		t.Fatal("a clear that came late removed the override the room is using")
	}
}
