package popsrv

import (
	"context"
	"errors"
	"io"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/pops"
)

// nextBan reads records until a Ban (a link may interleave a Config).
func nextBan(t *testing.T, r io.Reader) *poplink.Ban {
	t.Helper()
	for range 4 {
		if b, ok := next(t, r).(*poplink.Ban); ok {
			return b
		}
	}
	t.Fatal("no ban record")
	return nil
}

func idBan(id string, until *time.Time) moderation.Record {
	return moderation.Record{Target: moderation.Target{Type: moderation.TargetBroadcastID, Value: id}, ExpiresAt: until}
}

// The forwarder over one link: a reserved and banned ID goes out on the
// new link, an ID the PoP names later hears of its ban at once, a removed
// ban is lifted, IP and expired bans are not this subsystem's, and every
// path is idempotent across sweeps.
func TestBanForwarderOverALink(t *testing.T) {
	set := moderation.NewSet()
	res := NewMemReservations()
	h := newUnitHome(t, func(o *Options) { o.Bans, o.Reservations, o.BanSweep = set, res, 30*time.Millisecond })
	if _, err := res.Reserve(t.Context(), "K7XQ2M", "lan", 0); err != nil {
		t.Fatal(err)
	}
	if err := set.Upsert(idBan("k7xq2m", nil)); err != nil {
		t.Fatal(err)
	}
	f := h.m.bans

	_, c, _ := h.up(t, poplink.Hello{})
	if b := nextBan(t, c); b.ID != "K7XQ2M" || b.Until != nil {
		t.Fatalf("ban on the new link %+v, want K7XQ2M permanent", b)
	}

	// The PoP names IDs on every record kind; junk IDs are skipped.
	mustWrite(t, c, poplink.State{ID: "ABC234", Live: true})
	mustWrite(t, c, poplink.Wall{Op: "attach", ID: "DEF567"})
	mustWrite(t, c, poplink.Stats{Broadcasts: []adminapi.PopBroadcast{{ID: "GHJ789"}, {ID: "not-an-id"}}})
	mustWrite(t, c, poplink.Reserve{IDs: []string{"K7XQ2M", "bad"}})
	learned := func() int {
		f.mu.Lock()
		defer f.mu.Unlock()
		return len(f.known["lan"])
	}
	WaitFor(t, "IDs learned", func() bool { return learned() == 4 })

	exp := time.Now().Add(time.Hour).Truncate(time.Second)
	rec := idBan("def567", &exp)
	_ = set.Upsert(rec)
	h.m.HandleBan(rec)
	if b := nextBan(t, c); b.ID != "DEF567" || b.Until == nil || !b.Until.Equal(exp) {
		t.Fatalf("ban %+v, want DEF567 until %v", b, exp)
	}
	// Not ours: an IP ban, an expired ban, a malformed one, and an ID no
	// PoP owns or named.
	h.m.HandleBan(moderation.Record{Target: moderation.Target{Type: moderation.TargetIP, Value: "198.51.100.1"}})
	past := time.Now().Add(-time.Minute)
	h.m.HandleBan(idBan("GHJ789", &past))
	h.m.HandleBan(idBan("bad!", nil))
	h.m.HandleBan(idBan("MNP234", nil))
	if owners := f.owners("K7XQ2M"); len(owners) != 1 || owners[0] != "lan" {
		t.Fatalf("owners = %v; reservation and naming are one PoP", owners)
	}

	// The operator removes the DEF567 ban: the sweep lifts it at the PoP.
	if err := set.Remove(rec.Target); err != nil {
		t.Fatal(err)
	}
	if b := nextBan(t, c); b.ID != "DEF567" || b.Until == nil || !b.Until.Equal(poplink.BanLifted) {
		t.Fatalf("lift %+v, want DEF567 until BanLifted", b)
	}

	// A released ID is forgotten.
	mustWrite(t, c, poplink.Release{IDs: []string{"GHJ789", "junk"}})
	WaitFor(t, "ID forgotten", func() bool { return learned() == 3 })

	// A revoke releases the PoP's reservations.
	h.src.edit("lan", func(p *pops.Pop) { p.Spec.Revoked = true })
	WaitFor(t, "reservations released", func() bool { return len(res.List("lan")) == 0 })
}

// A ban for a PoP whose link this pod does not hold goes nowhere and is not
// remembered as sent, so the link-home pod's sweep still sends it.
func TestBanForwarderWithoutTheLink(t *testing.T) {
	set := moderation.NewSet()
	h := newUnitHome(t, func(o *Options) { o.Bans = set })
	f := h.m.bans
	if d := h.m.opts.BanSweep; d != poplink.LeaseRenew {
		t.Fatalf("default sweep %v", d)
	}
	f.learn("lan", "K7XQ2M")
	_ = set.Upsert(idBan("K7XQ2M", nil))
	f.forward("lan", "K7XQ2M", nil)
	f.sweepPop("lan")
	// Nothing was remembered as sent: the link, once it is here, gets it.
	_, c, _ := h.up(t, poplink.Hello{})
	if b := nextBan(t, c); b.ID != "K7XQ2M" {
		t.Fatalf("ban on the new link %+v, want K7XQ2M", b)
	}
	// No reservation store: a revoke releases nothing and does not panic.
	f.checkRevoked(context.Background(), "missing", true)
}

type failingRelease struct{ Reservations }

func (failingRelease) ReleaseAll(context.Context, string) error { return errors.New("api down") }
func (failingRelease) List(string) []string                     { return []string{"K7XQ2M"} }

// A failed release keeps what the forwarder knows, so the sweep retries;
// the sweep skips a Pop whose cache shows no reservations.
func TestCheckRevokedRetriesAFailedRelease(t *testing.T) {
	revoked := func(res Reservations) *banForwarder {
		h := newUnitHome(t, func(o *Options) { o.Reservations, o.BanSweep = res, time.Hour })
		h.src.mu.Lock()
		h.src.pops["lan"].Spec.Revoked = true // no event: the test asks
		h.src.mu.Unlock()
		return h.m.bans
	}
	f := revoked(failingRelease{})
	f.learn("lan", "K7XQ2M")
	f.checkRevoked(context.Background(), "lan", false)
	if len(f.ids("lan")) == 0 {
		t.Fatal("a failed release forgot the PoP's IDs")
	}

	g := revoked(NewMemReservations())
	g.learn("lan", "ABC234")
	g.checkRevoked(context.Background(), "lan", false) // nothing reserved: skipped
	if len(g.ids("lan")) != 1 {
		t.Fatal("the sweep released a PoP with no reservations")
	}
	g.checkRevoked(context.Background(), "lan", true) // an event always asks
	if len(g.ids("lan")) != 0 {
		t.Fatal("an event's release kept the IDs")
	}
}

func TestLearnIsBounded(t *testing.T) {
	f := newUnitHome(t, nil).m.bans
	f.mu.Lock()
	f.known["lan"] = map[string]struct{}{}
	for i := range maxKnownPerPop {
		f.known["lan"][string(rune(i))] = struct{}{}
	}
	f.mu.Unlock()
	f.learn("lan", "K7XQ2M")
	f.mu.Lock()
	_, ok := f.known["lan"]["K7XQ2M"]
	f.mu.Unlock()
	if ok {
		t.Fatal("learn went past maxKnownPerPop")
	}
}

// A sweep can forward a ban on a new link before its hello is read (the
// link is registered, and its control stream accepted, first). The hello
// must not then forget that the ban already went out on this very link:
// the PoP would get the same ban twice (the flake in
// TestForwardedBansAreIdempotentAcrossResyncs, which counts exactly 2).
func TestABanSweptBeforeTheHelloIsNotSentTwice(t *testing.T) {
	set := moderation.NewSet()
	res := NewMemReservations()
	h := newUnitHome(t, func(o *Options) { o.Bans, o.Reservations, o.BanSweep = set, res, time.Hour })
	if _, err := res.Reserve(context.Background(), "K7XQ2M", "lan", 0); err != nil {
		t.Fatal(err)
	}
	_ = set.Upsert(idBan("K7XQ2M", nil))

	pop, _ := h.serve(t, "")
	c := ctrlStream(t, pop)
	WaitFor(t, "control stream accepted", func() bool {
		l := h.m.local("lan")
		if l == nil {
			return false
		}
		l.wmu.Lock()
		defer l.wmu.Unlock()
		return l.ctrl != nil
	})
	// The sweep tick lands in that window.
	go h.m.bans.sweepPop("lan")
	if b := nextBan(t, c); b.ID != "K7XQ2M" {
		t.Fatalf("swept ban %+v", b)
	}
	mustWrite(t, c, poplink.Hello{})
	if _, ok := next(t, c).(*poplink.Config); !ok {
		t.Fatal("no config after the hello")
	}
	got := make(chan any, 1)
	go func() {
		if rec, err := poplink.Read(c); err == nil {
			got <- rec
		}
	}()
	select {
	case rec := <-got:
		t.Fatalf("a second record on the link: %+v; the ban went out twice", rec)
	case <-time.After(300 * time.Millisecond):
	}
}

// A relink (to this pod or another) is a new link: what went out on the
// old one is sent again, because a restarted PoP may have lost it.
func TestABanIsResentOnANewLinkToTheSamePod(t *testing.T) {
	set := moderation.NewSet()
	res := NewMemReservations()
	h := newUnitHome(t, func(o *Options) { o.Bans, o.Reservations, o.BanSweep = set, res, time.Hour })
	_, _ = res.Reserve(context.Background(), "K7XQ2M", "lan", 0)
	_ = set.Upsert(idBan("K7XQ2M", nil))
	_, c1, _ := h.up(t, poplink.Hello{})
	if b := nextBan(t, c1); b.ID != "K7XQ2M" {
		t.Fatalf("first link's ban %+v", b)
	}
	_, c2, _ := h.up(t, poplink.Hello{})
	if b := nextBan(t, c2); b.ID != "K7XQ2M" {
		t.Fatalf("second link's ban %+v", b)
	}
}

// A ban that is lifted and set again while a sweep runs must reach the PoP
// in that order. The sweep used to decide on a lift, and write it, in two
// steps: a new ban forwarded in between was overtaken by the lift, so the
// PoP dropped a ban this pod had on record as delivered, for as long as the
// link lasted.
func TestALiftNeverOvertakesANewerBan(t *testing.T) {
	const id = "K7XQ2M"
	set := moderation.NewSet()
	h := newUnitHome(t, func(o *Options) { o.Bans, o.BanSweep = set, time.Hour })
	f := h.m.bans
	_, c, _ := h.up(t, poplink.Hello{})
	f.learn("lan", id)

	// last is what the PoP holds: the newest record it read for the ID.
	var last atomic.Pointer[poplink.Ban]
	go func() {
		for {
			rec, err := poplink.Read(c)
			if err != nil {
				return
			}
			if b, ok := rec.(*poplink.Ban); ok {
				last.Store(b)
			}
		}
	}()
	banned := func() bool { b := last.Load(); return b != nil && b.Until == nil }

	rec := idBan(id, nil)
	for round := range 3000 {
		_ = set.Upsert(rec)
		f.sweepPop("lan")
		_ = set.Remove(rec.Target)
		var wg sync.WaitGroup
		wg.Go(func() { f.sweepPop("lan") })
		wg.Go(func() {
			_ = set.Upsert(rec)
			f.forward("lan", id, &rec)
		})
		wg.Wait()
		// The next sweep repairs whatever this pod knows it still owes.
		f.sweepPop("lan")
		deadline := time.Now().Add(5 * time.Second)
		for !banned() {
			if time.Now().After(deadline) {
				t.Fatalf("round %d: the ID is banned and the sweep has run, but the PoP's last record is %+v", round, last.Load())
			}
			time.Sleep(50 * time.Microsecond)
		}
	}
}

// A Pop whose end date passes while nobody holds its link still loses its
// reservations, on the sweep (no source event fires for a passing date).
func TestAPassedEndDateReleasesTheReservations(t *testing.T) {
	src := &fakeSource{pops: map[string]*pops.Pop{}}
	end := metav1.NewTime(time.Now().Add(150 * time.Millisecond))
	src.pops[popName] = &pops.Pop{ObjectMeta: metav1.ObjectMeta{Name: popName, UID: types.UID("u")}, Spec: pops.PopSpec{NotAfter: &end}}
	res := NewMemReservations()
	if r, _ := res.Reserve(context.Background(), "ABC234", popName, 0); r != poplink.ReservedOK {
		t.Fatal(r)
	}
	if r, _ := res.Reserve(context.Background(), "ABC235", "other", 0); r != poplink.ReservedOK {
		t.Fatal(r)
	}
	New(t.Context(), Options{Source: src, Reservations: res, BanSweep: 50 * time.Millisecond})
	WaitFor(t, "the expired PoP's reservation released", func() bool { return len(res.List(popName)) == 0 })
	if _, ok := res.Owner("ABC235"); !ok {
		t.Fatal("another PoP's reservation was released too")
	}
}

// A deleted Pop CR releases its reservations on the source event.
func TestADeletedPopReleasesItsReservations(t *testing.T) {
	src := &fakeSource{pops: map[string]*pops.Pop{popName: {ObjectMeta: metav1.ObjectMeta{Name: popName}}}}
	res := NewMemReservations()
	_, _ = res.Reserve(context.Background(), "ABC234", popName, 0)
	New(t.Context(), Options{Source: src, Reservations: res, BanSweep: time.Hour})
	time.Sleep(50 * time.Millisecond)
	if len(res.List(popName)) != 1 {
		t.Fatal("a live Pop's reservation was released")
	}
	delete(src.pops, popName)
	for _, fn := range src.subs {
		fn(popName)
	}
	WaitFor(t, "the deleted PoP's reservation released", func() bool { return len(res.List(popName)) == 0 })
}
