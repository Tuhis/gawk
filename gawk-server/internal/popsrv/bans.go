package popsrv

// bans.go: the home half of the moderation reach (docs/76 §6.9).
//
// Item 29: the link-home pod forwards every active ID ban (kill cooldowns
// are ID bans with an expiry) that names one of its PoP's broadcasts as a
// ban{id, until} record; the PoP ends the broadcast with 4006 and refuses
// its reclaims until the ban ends. "Its PoP's broadcasts" is the PoP's
// reservations, plus every ID the PoP has named on the link (reserve,
// state, wall, stats): a party-only broadcast past limits.maxBroadcasts has
// no reservation, and a kill of a forwarded one deletes its Lease fleet-wide
// in the same instant the ban event arrives.
//
// Item 31: a revoked, deleted or expired Pop loses its reservations, which
// ends the outside copies fleet-wide through the informers (viewers see
// 4000, a new dial 404). The link itself ends in link.go (bye + 4006).
//
// Every path here is idempotent: the ban source re-fires every record on
// each resync, and the Pop source on every status write.

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/pops"
)

// maxKnownPerPop bounds the IDs remembered per PoP from its records; a PoP
// carries at most a few dozen broadcasts, so the cap only guards memory.
const maxKnownPerPop = 4096

// banForwarder is the moderation reach on one pod: it learns each linked
// PoP's broadcast IDs from its records, forwards bans on a new link, on every
// ban record and on every sweep, and releases a revoked PoP's reservations.
type banForwarder struct {
	m    *Manager
	bans *moderation.Set
	res  Reservations // nil in tests: only the IDs the PoP named are known
	log  *slog.Logger

	mu    sync.Mutex
	known map[string]map[string]struct{} // pop -> IDs it named on the link
	sent  map[string]map[string]string   // pop -> ID -> until key last forwarded
	// sentGen is the link generation sent[pop] describes. A new link (a
	// relink, or a restarted PoP that lost its local bans) has a new
	// generation, which starts sent[pop] afresh so every ban goes out on it
	// again. Keying on the generation rather than clearing on the hello
	// matters: a sweep may forward on the new link before its hello is
	// read, and clearing then would send that ban twice.
	sentGen map[string]int64
}

// sentOn is pop's sent set for the link of generation gen, reset when the
// link changed. f.mu must be held.
func (f *banForwarder) sentOn(pop string, gen int64) map[string]string {
	if f.sentGen[pop] != gen || f.sent[pop] == nil {
		f.sent[pop] = map[string]string{}
		f.sentGen[pop] = gen
	}
	return f.sent[pop]
}

func newBanForwarder(m *Manager) *banForwarder {
	return &banForwarder{
		m:       m,
		bans:    m.opts.Bans,
		res:     m.opts.Reservations,
		log:     m.log.With("subsystem", "moderation"),
		known:   map[string]map[string]struct{}{},
		sent:    map[string]map[string]string{},
		sentGen: map[string]int64{},
	}
}

// HandleBan implements transport.PopHome: an active ID ban that names a PoP's
// broadcast goes to that PoP if this pod holds its link. Everything else
// (IP bans, expired records, IDs no PoP owns) is nothing to a PoP. It is told
// of every record the ban source applies, on every resync; one applied before
// the Manager was installed is caught by the sweep, which reads the ban set.
func (m *Manager) HandleBan(rec moderation.Record) { m.bans.handle(rec) }

func (f *banForwarder) handle(rec moderation.Record) {
	if rec.Target.Type != moderation.TargetBroadcastID || !rec.Active(f.m.now()) {
		return
	}
	norm, err := moderation.Normalize(rec)
	if err != nil {
		return
	}
	id := norm.Target.Value
	for _, pop := range f.owners(id) {
		go f.forward(pop, id, &norm)
	}
}

// owners is every PoP id belongs to: its reservation, and every PoP that
// named it on its link.
func (f *banForwarder) owners(id string) []string {
	var out []string
	if r := f.res; r != nil {
		if pop, ok := r.Owner(id); ok {
			out = append(out, pop)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for pop, ids := range f.known {
		if _, ok := ids[id]; !ok {
			continue
		}
		dup := false
		for _, p := range out {
			dup = dup || p == pop
		}
		if !dup {
			out = append(out, pop)
		}
	}
	return out
}

// forward sends one ban to pop's link when this pod holds it and the same
// ban (same ID, same end) has not gone out on this link already. rec nil
// reads the ban set; an ID that is not banned (any more) is cleared so a
// later ban goes out again.
func (f *banForwarder) forward(pop, id string, rec *moderation.Record) {
	l := f.m.local(pop)
	if l == nil {
		return // another pod holds the link, or none does
	}
	if rec == nil {
		r, banned := f.bans.BannedID(id, f.m.now())
		if !banned {
			f.lift(pop, id, l.gen)
			return
		}
		rec = &r
	}
	key := untilKey(rec.ExpiresAt)
	f.mu.Lock()
	sent := f.sentOn(pop, l.gen)
	if prev, ok := sent[id]; ok && prev == key {
		f.mu.Unlock()
		return
	}
	sent[id] = key
	f.mu.Unlock()

	var until *time.Time
	if rec.ExpiresAt != nil {
		t := rec.ExpiresAt.UTC()
		until = &t
	}
	if err := f.m.SendToLink(pop, poplink.Ban{ID: id, Until: until}); err != nil {
		f.mu.Lock()
		if f.sentGen[pop] == l.gen && f.sent[pop][id] == key {
			delete(f.sent[pop], id)
		}
		f.mu.Unlock()
		f.log.Debug("pop ban not forwarded; the next sweep retries", "pop", pop, "err", err)
		return
	}
	f.log.Info("ban forwarded to pop", "pop", pop, "permanent", until == nil)
}

// lift tells pop that a ban forwarded on this link no longer holds (an
// operator removed it, or a cooldown ended early or ran out), so the PoP
// stops refusing the ID; a ban never forwarded here sends nothing.
func (f *banForwarder) lift(pop, id string, gen int64) {
	f.mu.Lock()
	on := f.sentOn(pop, gen)
	_, sent := on[id]
	delete(on, id)
	f.mu.Unlock()
	if !sent {
		return
	}
	until := poplink.BanLifted
	if err := f.m.SendToLink(pop, poplink.Ban{ID: id, Until: &until}); err != nil {
		f.log.Debug("pop ban lift not sent", "pop", pop, "err", err)
		return
	}
	f.log.Info("ban lifted at pop", "pop", pop)
}

// sweepPop forwards every active ban on one PoP's IDs.
func (f *banForwarder) sweepPop(pop string) {
	if f.m.local(pop) == nil {
		return
	}
	for _, id := range f.ids(pop) {
		f.forward(pop, id, nil)
	}
}

// ids is pop's reservations and the IDs it named.
func (f *banForwarder) ids(pop string) []string {
	seen := map[string]struct{}{}
	var out []string
	add := func(id string) {
		if _, dup := seen[id]; !dup {
			seen[id] = struct{}{}
			out = append(out, id)
		}
	}
	if r := f.res; r != nil {
		for _, id := range r.List(pop) {
			add(id)
		}
	}
	f.mu.Lock()
	for id := range f.known[pop] {
		add(id)
	}
	f.mu.Unlock()
	return out
}

func (f *banForwarder) sweepLoop(ctx context.Context) {
	t := time.NewTicker(f.m.opts.BanSweep)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		f.m.mu.Lock()
		linked := make([]string, 0, len(f.m.links))
		for name := range f.m.links {
			linked = append(linked, name)
		}
		f.m.mu.Unlock()
		for _, pop := range linked {
			f.sweepPop(pop)
		}
		if src := f.m.opts.Source; src != nil {
			for _, p := range src.List() {
				f.checkRevoked(ctx, p.Name, false)
			}
		}
	}
}

// checkRevoked releases a PoP's reservations once it is revoked, deleted or
// past its end date. From a source event it always asks the store (a
// deleted CR leaves nothing else to go on); from the sweep only when the
// cache still shows reservations, which is what catches an end date that
// passed with no event.
func (f *banForwarder) checkRevoked(ctx context.Context, name string, event bool) {
	p, found := f.m.pop(name)
	if found && !ended(p, f.m.now()) {
		return
	}
	r := f.res
	if r == nil {
		return
	}
	if !event && len(r.List(name)) == 0 {
		return
	}
	rctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := r.ReleaseAll(rctx, name); err != nil {
		f.log.Warn("releasing a revoked pop's reservations failed; the sweep retries", "pop", name, "err", err)
		return
	}
	f.mu.Lock()
	delete(f.known, name)
	delete(f.sent, name)
	delete(f.sentGen, name)
	f.mu.Unlock()
	f.log.Info("pop reservations released", "pop", name, "deleted", !found)
}

// ended reports a Pop that admits no link: revoked or past spec.notAfter.
func ended(p *pops.Pop, now time.Time) bool {
	return p.Spec.Revoked || (p.Spec.NotAfter != nil && now.After(p.Spec.NotAfter.Time))
}

func (f *banForwarder) learn(pop string, ids ...string) {
	var fresh []string
	f.mu.Lock()
	set := f.known[pop]
	if set == nil {
		set = map[string]struct{}{}
		f.known[pop] = set
	}
	for _, raw := range ids {
		id, err := broadcastid.Normalize(raw)
		if err != nil {
			continue
		}
		if _, ok := set[id]; ok || len(set) >= maxKnownPerPop {
			continue
		}
		set[id] = struct{}{}
		fresh = append(fresh, id)
	}
	f.mu.Unlock()
	// A PoP naming an ID that is banned already (a restarted PoP, or a
	// reclaim racing the kill) hears of the ban at once.
	for _, id := range fresh {
		go f.forward(pop, id, nil)
	}
}

func (f *banForwarder) forget(pop string, ids ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, raw := range ids {
		if id, err := broadcastid.Normalize(raw); err == nil {
			delete(f.known[pop], id)
		}
	}
}

func untilKey(t *time.Time) string {
	if t == nil {
		return "permanent"
	}
	return t.UTC().Format(time.RFC3339Nano)
}
