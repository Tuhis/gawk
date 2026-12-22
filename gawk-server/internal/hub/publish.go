package hub

import (
	"errors"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// StartPublish claims a publisher slot.
// With an empty id, it mints a new broadcast ID.
// With a non-empty id, it attempts to reclaim the broadcast: ErrNotFound if it doesn't
// exist or has expired, and ErrPublisherActive if another publisher holds it.
func (r *Registry) StartPublish(id string) (string, *Publisher, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if id != "" {
		normID, err := broadcastid.Normalize(id)
		if err != nil {
			return "", nil, ErrNotFound
		}
		id = normID
	} else {
		if err := r.originSlotLocked(nil); err != nil {
			return "", nil, err
		}
		newID, err := r.drawIDLocked()
		if err != nil {
			return "", nil, err
		}
		id = newID
		r.newHubLocked(id)
	}

	b, exists := r.hubs[id]
	if !exists {
		return "", nil, ErrNotFound
	}
	if err := r.originSlotLocked(b); err != nil {
		return "", nil, err
	}
	pub, err := r.claimPublisherLocked(b)
	if err != nil {
		return "", nil, err
	}
	b.popFed = false
	// A real publisher claim makes (or re-makes) this hub the origin — a
	// prior demote-to-edge is over when the broadcaster comes home.
	r.setRoleLocked(b, false)
	r.busStarted(id, cameraKind(b))
	return id, pub, nil
}

// drawIDLocked draws a fresh broadcast ID that names no hub this process
// knows (live, graced or edge) and no reserved code (Options.IDReserved: a
// live room, an R74 PoP reservation). Caller holds r.mu.
func (r *Registry) drawIDLocked() (string, error) {
	for range 10 {
		id, err := broadcastid.Mint()
		if err != nil {
			return "", err
		}
		if _, exists := r.hubs[id]; !exists && !r.idReserved(id) {
			return id, nil
		}
	}
	return "", errors.New("hub: collision limits exceeded minting ID")
}

// MintUnusedID is the mint-only publish's draw (R33, docs/83 D3): a fresh ID
// under exactly StartPublish's collision rules, but nothing is created — no
// hub, no publisher slot, no broadcast.started, nothing counted against
// MaxBroadcasts. The ID is not reserved either: its only later use is a
// token-bearing reclaim, which creates the broadcast like any unknown-ID
// resume, so all a mint must guarantee is not naming a broadcast that exists
// at draw time (whose owner the minted token would otherwise let it
// supersede).
func (r *Registry) MintUnusedID() (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.drawIDLocked()
}

// ResumePublish claims the publisher slot of a specific broadcast ID,
// creating the hub when this process doesn't know it (docs/22). The caller
// MUST have verified a resume token first — the proof of ownership that
// makes an unknown ID a legitimate resume rather than a 404. Creating counts
// against MaxBroadcasts like a mint, and so does turning an exempt edge hub
// into an origin (checked before the slot, so an attached pull does not hide
// a full relay behind ErrPublisherActive).
func (r *Registry) ResumePublish(id string) (string, *Publisher, error) {
	return r.resumePublish(id, false)
}

// ResumePopLeg is ResumePublish for a PoP's uplink leg (docs/76): its
// broadcast counts against that PoP's own limit, never MaxBroadcasts, so the
// claim is not refused at the cap and the hub takes none of it.
func (r *Registry) ResumePopLeg(id string) (string, *Publisher, error) {
	return r.resumePublish(id, true)
}

func (r *Registry) resumePublish(id string, popLeg bool) (string, *Publisher, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return "", nil, ErrNotFound
	}
	b, exists := r.hubs[normID]
	if !popLeg {
		if err := r.originSlotLocked(b); err != nil {
			return "", nil, err
		}
	}
	if !exists {
		b = r.newHubLocked(normID)
	}
	pub, err := r.claimPublisherLocked(b)
	if err != nil {
		return "", nil, err
	}
	b.popFed = popLeg
	// The broadcaster re-homed onto this pod: origin again.
	r.setRoleLocked(b, false)
	r.busStarted(normID, cameraKind(b))
	return normID, pub, nil
}

// EdgePublish claims the publisher slot of an EDGE hub for a broadcast this
// pod serves via an upstream pull. Creating an edge hub is exempt from
// MaxBroadcasts — edge hubs are derived state, not broadcasts (docs/22).
// The claim resets the prime caches like a real publisher claim; with
// InvalidatePrimes on upstream loss, that makes a stale prime impossible.
func (r *Registry) EdgePublish(id string) (string, *Publisher, error) {
	return r.edgePublish(id, "")
}

// edgePublish is EdgePublish's body; cameraRoom marks a hub it creates
// (EdgePublishCamera).
func (r *Registry) edgePublish(id, cameraRoom string) (string, *Publisher, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return "", nil, ErrNotFound
	}
	b, exists := r.hubs[normID]
	if !exists {
		b = r.newHubLocked(normID)
		b.cameraRoom = cameraRoom
	}
	pub, err := r.claimPublisherLocked(b)
	if err != nil {
		return "", nil, err
	}
	// The role flips only on a SUCCESSFUL claim: on ErrPublisherActive the
	// hub may belong to a live origin publisher and must keep its role (and
	// with it the lease lifecycle hooks).
	r.setRoleLocked(b, true)
	return normID, pub, nil
}

// claimPublisherLocked takes the hub's publisher slot: cancels a running
// grace timer, bumps the generation, and resets the per-session caches.
// Caller holds r.mu.
func (r *Registry) claimPublisherLocked(b *broadcastHub) (*Publisher, error) {
	if b.publisherActive {
		return nil, ErrPublisherActive
	}

	if b.graceTimer != nil {
		b.graceTimer.Stop()
		b.graceTimer = nil
		b.graceStart = time.Time{}
	}

	b.publisherActive = true
	// The outgoing session's telemetry handle must not be attributed to the
	// new one, which gets its own after the upgrade.
	b.publisherSessionID = ""
	r.setPublisherKindLocked(b, "")
	// A new session, a new epoch — for a reclaim and a takeover too, which
	// reset the keyframe cache below for the same reason (frame IDs restart).
	b.publisherEpoch = newPublisherEpoch()
	b.generation++
	// A new stall clock (starting at the claim, so a publisher that never
	// sends still stalls) and a fresh onset log.
	b.stalledSince = time.Time{}

	// A new publisher session: frameIDs reset, the codec may differ, the clock
	// timeline and the audio config are its own. keyframeSeq is intentionally
	// NOT reset so a keyframe from the new session always outranks any stale
	// prime still in flight.
	b.endReplaySessionLocked()
	// The codec may differ too; the new session's first config and keyframe
	// re-probe it. The client is re-stamped by the transport.
	b.codec = ""
	b.avccConfig = false
	b.codedHeight = 0
	// The viewer-count prime went with the others; resetting the emit tracking
	// guarantees a fresh emit on the next tick.
	b.viewerCountEverEmitted = false
	// New session, new frameID space: reset the ingress-loss window (its
	// cumulative counters live on the hub and survive).
	b.ingress.reset()

	p := &Publisher{hub: b, generation: b.generation}
	p.lastSeen.Store(time.Now().UnixNano())
	b.publisher = p
	return p, nil
}

// TakeOverPublish claims the publisher slot for id even when another
// publisher holds it, deposing the incumbent — newest publisher wins
// (docs/06). A silently-dead publisher otherwise holds the slot until the
// QUIC idle timeout, and refusing its own reclaim forces a mint that orphans
// every viewer. It is the same-pod counterpart of the lease force-take: the
// caller MUST have verified the resume token, and MUST call this only after
// the claiming session has completed its upgrade, so a malformed request
// can never depose a healthy publisher. A deposed session (when one is
// bound) is closed with wire.CloseCodePublisherSuperseded, outside the
// lock. The only error is ErrNotFound.
func (r *Registry) TakeOverPublish(id string) (string, *Publisher, error) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return "", nil, ErrNotFound
	}

	r.mu.Lock()
	b, exists := r.hubs[normID]
	if !exists {
		r.mu.Unlock()
		return "", nil, ErrNotFound
	}
	var deposed SessionCloser
	superseded := false
	if old := b.publisher; b.publisherActive && old != nil {
		// Mark the incumbent closed so its late datagrams drop and its
		// deferred Close is a no-op (no grace timer, no lease release — both
		// now belong to the new publisher).
		old.closed = true
		deposed = old.conn
		// Tracked apart from deposed: an incumbent without a bound conn
		// still ended as replaced.
		superseded = true
		b.publisherActive = false
		b.publisher = nil
	}
	pub, err := r.claimPublisherLocked(b)
	if err != nil {
		// Unreachable after the depose above; guards a future refactor.
		r.mu.Unlock()
		return "", nil, err
	}
	// A real publisher claim makes (or re-makes) this hub the origin, same
	// as StartPublish/ResumePublish.
	r.setRoleLocked(b, false)
	r.mu.Unlock()

	// Two bus facts in order — ended (replaced), then started — so a
	// consumer can tell a takeover from a duplicate "started".
	if superseded {
		r.busEnded(normID, cameraKind(b), events.BroadcastEndedReplaced)
	}
	r.busStarted(normID, cameraKind(b))

	if deposed != nil {
		b.log.Info("active publisher superseded by token-bearing claim")
		_ = deposed.CloseWithError(uint32(wire.CloseCodePublisherSuperseded), "superseded by a new publisher session")
	}
	return normID, pub, nil
}

// CheckPublishNew is the read-only pre-upgrade check for minting a new
// broadcast: ErrMaxBroadcasts when the registry is at capacity, nil
// otherwise. StartPublish re-checks authoritatively under the same lock.
func (r *Registry) CheckPublishNew() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.originSlotLocked(nil)
}

// originSlotLocked is the one MaxBroadcasts check: may b (nil for a hub not
// made yet) be published to by a broadcaster on this relay? A hub that
// already counts needs nothing more; a new one, or an exempt one becoming an
// origin, needs a free slot. TakeOverPublish does not ask: ResumePublish
// refused before the upgrade. Caller holds r.mu.
func (r *Registry) originSlotLocked(b *broadcastHub) error {
	if b != nil && b.countsAsBroadcast() {
		return nil
	}
	n := 0
	for _, h := range r.hubs {
		if h.countsAsBroadcast() {
			n++
		}
	}
	if n >= r.opts.MaxBroadcasts {
		return ErrMaxBroadcasts
	}
	return nil
}

// countsAsBroadcast reports whether the hub fills a MaxBroadcasts slot: an
// origin hub does, through its grace too. An edge hub is derived state
// (docs/22 Decision 10), and a PoP-fed one counts against its PoP's own limit
// (docs/76 item 14). Caller holds r.mu.
func (b *broadcastHub) countsAsBroadcast() bool { return !b.edge && !b.popFed }
