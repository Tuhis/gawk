package roomsrv

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"net/netip"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Ask to join (R97, docs/100): a room with cameras may ask before people
// join. The link alone then lets nobody in. Someone outside knocks
// (knock.go), someone inside lets them in, and being let in gives a pass:
// a credential for the room's current open period that the app keeps for a
// reload.
//
// This file holds the room's setting, its keepers (who may switch it and
// remove people), the pass, the join gate and the open period (the pass
// epoch, D26). knock.go holds the knockers and the answers.
//
// A pass is a credential: it is never logged, never in /statusz, an event or
// the CR. Only its 32-bit ID is written down, and only to revoke it.

const (
	// DefaultMaxKnocks is -room-max-knocks' default: knockers waiting at
	// one room.
	DefaultMaxKnocks = 10
	// DefaultMaxKnocksPerIP is -room-max-knocks-per-ip's default. It lives
	// with the flag; AskOptions.MaxPerIP is taken as given (0 unlimited).
	DefaultMaxKnocksPerIP = 4
	// DefaultKnockTimeout is -room-knock-timeout's default (docs/100 D8).
	DefaultKnockTimeout = 10 * time.Minute
	// DefaultAskLeaseDuration is what the open period's due time adds to the
	// empty grace: the room lease's duration (roomcluster's
	// DefaultLeaseDuration), so a home that stopped renewing has been
	// replaceable for a whole lease before its rooms' passes lapse.
	DefaultAskLeaseDuration = 15 * time.Second
	// DeclineCooldown is how long an address waits after a decline before
	// it may knock again; after MaxDeclines declines it may not knock again
	// in the room's open period (docs/100 D9). Constants, not knobs.
	DeclineCooldown = 30 * time.Second
	MaxDeclines     = 3
	// passDomain separates a pass's MAC from every other credential made
	// with the same key.
	passDomain = "gawk-room-pass\x00"
	// passMACSize is the truncated HMAC in a pass, after its 4-byte ID.
	passMACSize = wire.RoomPassSize - 4
	// askStoreTimeout bounds one CR write the admission paths wait on.
	askStoreTimeout = 5 * time.Second
	// askAdvanceBackoff and askAdvanceBackoffMax pace the background retry
	// of an epoch advance whose write failed.
	askAdvanceBackoffMax = 8 * time.Second
)

// defaultAskAdvanceBackoff is the first wait of a failed advance's retry.
const defaultAskAdvanceBackoff = 500 * time.Millisecond

// Sentinel errors of the knock route (knock.go uses them too).
var (
	// ErrNotAsking: the room does not ask (409: the app joins as normal).
	ErrNotAsking = errors.New("roomsrv: room does not ask to join")
	// ErrKnockRefused: the address may not knock here now (403), inside a
	// decline cooldown or for the open period (D9).
	ErrKnockRefused = errors.New("roomsrv: knock refused for this address")
	// ErrKnockName: a knock with no usable name (400).
	ErrKnockName = errors.New("roomsrv: knock needs a name")
	// ErrKnockLimit: -room-max-knocks or -room-max-knocks-per-ip (429).
	ErrKnockLimit = errors.New("roomsrv: knock limit reached")
)

// AskOptions is the registry's half of R97. The zero value takes the
// defaults; there is no off switch (docs/100 §5.8): a room asks only when
// someone set it to.
type AskOptions struct {
	// MaxPerRoom is -room-max-knocks; <= 0 means DefaultMaxKnocks, and it
	// is capped at wire.MaxRoomKnocks.
	MaxPerRoom int
	// MaxPerIP is -room-max-knocks-per-ip: concurrent knocks from one
	// source address through this pod. 0 is unlimited.
	MaxPerIP int
	// Timeout is -room-knock-timeout; <= 0 means DefaultKnockTimeout.
	Timeout time.Duration
	// LeaseDuration is added to the empty grace for the open period's due
	// time; <= 0 means DefaultAskLeaseDuration.
	LeaseDuration time.Duration
	// Store persists the admission state on the Room CR (cluster mode).
	// Nil keeps it in memory: a single pod, or a rooms-file room.
	Store AskStore
	// Coalesce paces the knock queue and a knocker's waiting records; zero
	// means DefaultPeekCoalesce. A test seam.
	Coalesce time.Duration
	// AdvanceBackoff is the first wait of a failed epoch advance's retry;
	// zero means defaultAskAdvanceBackoff. A test seam (an option, not a
	// package variable, so a test's change never races another test's
	// retry goroutine).
	AdvanceBackoff time.Duration
}

func withAskDefaults(o AskOptions) AskOptions {
	if o.MaxPerRoom <= 0 {
		o.MaxPerRoom = DefaultMaxKnocks
	}
	if o.MaxPerRoom > wire.MaxRoomKnocks {
		o.MaxPerRoom = wire.MaxRoomKnocks
	}
	if o.Timeout <= 0 {
		o.Timeout = DefaultKnockTimeout
	}
	if o.LeaseDuration <= 0 {
		o.LeaseDuration = DefaultAskLeaseDuration
	}
	if o.Coalesce <= 0 {
		o.Coalesce = DefaultPeekCoalesce
	}
	if o.AdvanceBackoff <= 0 {
		o.AdvanceBackoff = defaultAskAdvanceBackoff
	}
	return o
}

// AskStore writes the admission state to the room's CR status (docs/100
// D13, D26). Every method writes only as the room's home, under the lease
// fence, and may block on the API server: the registry calls it outside its
// lock.
type AskStore interface {
	// SetOverride writes status.askToJoin; nil clears it.
	SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error
	// Revoke adds a pass ID to status.passesRevoked for epoch. An error
	// means it is not written, and the removal it guards does not happen.
	Revoke(ctx context.Context, code string, epoch uint32, passID uint32) error
	// Advance ends the open period: in one write, passEpoch from+1, and
	// passesRevoked, the override cleared. due is asked on the fresh CR's
	// status.lastOccupied on every attempt (a conflict re-reads); false
	// cancels the advance. It returns the epoch the CR holds afterwards
	// and whether this call advanced it.
	Advance(ctx context.Context, code string, from uint32, due func(lastOccupied *time.Time) bool) (uint32, bool, error)
	// Occupied stamps status.lastOccupied now: the join that filled an
	// empty room. Best effort; must not block the caller for long.
	Occupied(code string)
}

// askRoom is a room's admission state, under r.mu.
type askRoom struct {
	// spec is the room's own setting: spec.askToJoin, the rooms-file entry,
	// or ?ask=1 at a call's mint.
	spec bool
	// override is a keeper's mid-call setting (status.askToJoin), void
	// while its Spec differs from spec.
	override *rooms.AskToJoinOverride
	// epoch is the open period every pass is bound to (status.passEpoch).
	epoch uint32
	// revoked are the pass IDs removed in this epoch.
	revoked map[uint32]bool
	// lastOccupied is the last time the room is known to have had someone
	// in it: the CR's heartbeat at adoption, then this pod's own view.
	lastOccupied time.Time
	// due: the epoch must advance before any pass is accepted. Sticky until
	// the advance lands (D26).
	due bool
	// advancing: an advance write is in flight; retrying: the background
	// retry loop is running.
	advancing, retrying bool
	// passBase and passNext make pass IDs: the home's generation in the
	// high half, so a re-homed room never reissues an ID.
	passBase uint32
	passNext uint16

	// knocks are the sessions waiting (knock.go), by knock ID.
	knocks    map[uint16]*Knocker
	nextKnock uint16
	// declines is the decline state per source address (D9). In memory on
	// the home pod only, and dropped when the epoch advances.
	declines map[netip.Addr]*declineState
	// queueTimer is armed while a KnockQueue is owed to the room.
	queueTimer *time.Timer
}

type declineState struct {
	count int
	until time.Time
}

func (r *Registry) askOpts() AskOptions { return r.opts.Ask }

// asksLocked reports whether rm asks right now: it has cameras, and its
// keeper's override, or its own setting, says so. While an epoch advance is
// due the override counts as cleared (D26: the last period's "don't ask"
// must not open the door).
func (r *Registry) asksLocked(rm *room) bool {
	if rm.cam == nil {
		return false
	}
	if o := rm.ask.override; o != nil && !rm.ask.due && o.Spec == rm.ask.spec {
		return o.On
	}
	return rm.ask.spec
}

// keeperLocked: p may switch the setting and remove people (D26): the
// creator of a call, or in a static room whoever joined with its attach
// secret.
func (p *Participant) keeperLocked() bool {
	if p.room.kind == rooms.KindDynamic {
		return p.grants.Creator
	}
	return p.grants.Keeper
}

// epochMattersLocked: the room's passes need their open period tracked: a
// static room with cameras. A call never advances (its grace ends it). A
// static room that does not ask right now still tracks it, so passes from a
// period when it did ask cannot return when it asks again.
func (r *Registry) epochMattersLocked(rm *room) bool {
	return rm.kind == rooms.KindStatic && rm.cam != nil
}

// dueLocked computes, and latches, whether rm's open period has ended: no
// participant, and lastOccupied older than the empty grace plus the lease.
func (r *Registry) dueLocked(rm *room) bool {
	if rm.ask.due {
		return true
	}
	if !r.epochMattersLocked(rm) || len(rm.participants) > 0 {
		return false
	}
	if r.opts.Now().Sub(rm.ask.lastOccupied) > r.EmptyAfter() {
		rm.ask.due = true
	}
	return rm.ask.due
}

// EmptyAfter is how long a static room must have been empty for its open
// period to end: the empty grace plus the lease duration (docs/100 D26).
// The cluster store's Claim uses it for a room it adopts.
func (r *Registry) EmptyAfter() time.Duration {
	return r.opts.EmptyGrace + r.askOpts().LeaseDuration
}

// --- the pass ---------------------------------------------------------------

func passMAC(key []byte, code string, epoch, id uint32) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(passDomain))
	m.Write([]byte(code))
	var b [8]byte
	binary.BigEndian.PutUint32(b[:4], epoch)
	binary.BigEndian.PutUint32(b[4:], id)
	m.Write(b[:])
	return m.Sum(nil)[:passMACSize]
}

// MintPass makes the pass for (code, epoch, id) under key (docs/100 §5.5).
func MintPass(key []byte, code string, epoch, id uint32) []byte {
	out := make([]byte, 4, wire.RoomPassSize)
	binary.BigEndian.PutUint32(out, id)
	return append(out, passMAC(key, code, epoch, id)...)
}

// VerifyPass checks pass against (code, epoch) and returns its ID.
func VerifyPass(key []byte, code string, epoch uint32, pass []byte) (uint32, bool) {
	if len(key) == 0 || len(pass) != wire.RoomPassSize {
		return 0, false
	}
	id := binary.BigEndian.Uint32(pass[:4])
	return id, hmac.Equal(pass[4:], passMAC(key, code, epoch, id))
}

func (r *Registry) passKeyLocked() []byte {
	if r.tokens == nil {
		return nil
	}
	return r.tokens.PassKey()
}

// mintPassLocked issues a fresh pass for rm and returns it with its ID.
func (r *Registry) mintPassLocked(rm *room) ([]byte, uint32) {
	key := r.passKeyLocked()
	if key == nil {
		return nil, 0
	}
	rm.ask.passNext++
	if rm.ask.passNext == 0 {
		rm.ask.passNext = 1
	}
	id := rm.ask.passBase | uint32(rm.ask.passNext)
	return MintPass(key, rm.code, rm.ask.epoch, id), id
}

// passBaseFor is the high half of a room's pass IDs: the home's epoch (the
// lease generation in cluster mode), so a new home never reissues an ID.
func (r *Registry) passBaseFor(code string) uint32 {
	gen, _ := r.epochFor(code)
	return uint32(gen&0xFFFF) << 16
}

// sendPassLocked gives p its pass (RoomEventPass), minting one if it has
// none yet. Only in a room that asks, and only to a client that asked for
// RoomCapAsk: no other can keep it for a reload.
func (r *Registry) sendPassLocked(rm *room, p *Participant) {
	key := r.passKeyLocked()
	if key == nil || !p.wantAsk {
		return
	}
	if !p.hasPass {
		_, id := r.mintPassLocked(rm)
		p.passID, p.hasPass = id, true
	}
	pass := MintPass(key, rm.code, rm.ask.epoch, p.passID)
	r.sendToLocked(rm, p, wire.RoomEvent{Kind: wire.RoomEventPass, Pass: pass})
}

// sendToLocked enqueues one out-of-sequence event to one participant: the
// current seq, not advanced (the voice and camera events' rule).
func (r *Registry) sendToLocked(rm *room, p *Participant, ev wire.RoomEvent) {
	ev.Seq = rm.seq
	rec, err := wire.AppendRoomEvent(nil, ev)
	if err != nil {
		r.log.Error("room event encode failed", "kind", ev.Kind, "err", err)
		return
	}
	p.enqueueLocked(frame(rec))
}

// sendAskToLocked sends p the AskToJoin event, in a room with cameras, to a
// participant that asked for RoomCapAsk.
func (r *Registry) sendAskToLocked(rm *room, p *Participant) {
	if rm.cam == nil || !p.wantAsk {
		return
	}
	var flags uint8
	if r.asksLocked(rm) {
		flags |= wire.RoomAskFlagOn
	}
	if p.keeperLocked() {
		flags |= wire.RoomAskFlagKeeper
	}
	r.sendToLocked(rm, p, wire.RoomEvent{Kind: wire.RoomEventAskToJoin, AskFlags: flags})
}

// sendAskStateToLocked is what follows a RoomState for p: the setting, its
// pass where the room asks, and the waiting list while not empty.
func (r *Registry) sendAskStateToLocked(rm *room, p *Participant) {
	if rm.cam == nil {
		return
	}
	r.sendAskToLocked(rm, p)
	if r.asksLocked(rm) {
		r.sendPassLocked(rm, p)
	}
	if p.wantAsk && len(rm.ask.knocks) > 0 {
		r.sendToLocked(rm, p, r.knockQueueEventLocked(rm))
	}
}

// askChangedLocked tells everyone the setting may have changed, and the
// peekers and knockers what follows from it.
func (r *Registry) askChangedLocked(rm *room) {
	for _, p := range rm.participants {
		r.sendAskToLocked(rm, p)
	}
	r.peekDirtyLocked(rm)
}

// --- the join gate -------------------------------------------------------------

// JoinCreds is what a join presents (docs/44 §4.2, docs/100 §5.5, D20).
type JoinCreds struct {
	CreatorToken string
	AttachSecret string
	HaveAttach   bool
	// Pass is an Ask to join pass, hex (R97).
	Pass string
	// ShareTicket and CompanionKey join a desktop companion (R97 D20,
	// companion.go); hex.
	ShareTicket  string
	CompanionKey string
}

// askGateLocked is the Ask to join gate of a join (docs/100 §5.5): in a room
// that asks, the creator token in a call, the attach secret in a static
// room, else a valid pass for the current epoch, else ErrForbidden. In a
// room that does not ask a presented pass is still checked, so a reload
// keeps its ID for a later Remove, but never refuses.
func (r *Registry) askGateLocked(rm *room, g *Grants, pass string) error {
	asks := r.asksLocked(rm)
	walksIn := (rm.kind == rooms.KindDynamic && g.Creator) || (rm.kind == rooms.KindStatic && g.Keeper)
	if pass != "" && rm.cam != nil {
		raw, err := decodeHex(pass)
		key := r.passKeyLocked()
		if err == nil && key != nil && !r.dueLocked(rm) {
			if id, ok := VerifyPass(key, rm.code, rm.ask.epoch, raw); ok && !rm.ask.revoked[id] {
				g.PassID, g.HasPass, g.PassEpoch = id, true, rm.ask.epoch
			}
		}
	}
	if !asks || walksIn || g.HasPass {
		return nil
	}
	return ErrForbidden
}

// --- the open period (D26) ------------------------------------------------------

// settleAdvance runs a due epoch advance before a join is judged. Called
// outside the lock. A failed write leaves the advance due (fail closed: no
// pass is accepted) and starts the background retry.
func (r *Registry) settleAdvance(code string) {
	r.mu.Lock()
	rm, ok := r.rooms[code]
	if !ok || rm.ended || !r.dueLocked(rm) || rm.ask.advancing {
		r.mu.Unlock()
		return
	}
	rm.ask.advancing = true
	from := rm.ask.epoch
	r.mu.Unlock()

	epoch, advanced, err := from+1, true, error(nil)
	if st := r.askOpts().Store; st != nil {
		ctx, cancel := context.WithTimeout(context.Background(), askStoreTimeout)
		threshold := r.EmptyAfter()
		epoch, advanced, err = st.Advance(ctx, code, from, func(last *time.Time) bool {
			return last == nil || r.opts.Now().Sub(*last) > threshold
		})
		cancel()
	}

	r.mu.Lock()
	rm.ask.advancing = false
	if r.rooms[code] != rm || rm.ended {
		r.mu.Unlock()
		return
	}
	if err != nil {
		retry := !rm.ask.retrying
		rm.ask.retrying = true
		r.mu.Unlock()
		r.log.Warn("room pass epoch advance failed: no pass is accepted until it lands", "room_key", r.opts.Obfuscate(code), "err", err)
		if retry {
			go r.retryAdvance(code, rm)
		}
		return
	}
	if !advanced && epoch == from {
		// The CR says the room was occupied after all: nothing ends, and the
		// period goes on from now, as after an advance, or the next empty
		// join would find it due again at once (review of #965 round 3).
		rm.ask.due = false
		rm.ask.lastOccupied = r.opts.Now()
		r.mu.Unlock()
		return
	}
	r.applyAdvanceLocked(rm, epoch)
	r.mu.Unlock()
	r.log.Info("room pass epoch advanced", "room_key", r.opts.Obfuscate(code))
}

// applyAdvanceLocked is the new open period: every old pass, revocation,
// override and decline goes.
func (r *Registry) applyAdvanceLocked(rm *room, epoch uint32) {
	rm.ask.epoch = epoch
	rm.ask.due = false
	// The new period starts now: with the old stamp an empty room would be
	// due again at once and advance a second time.
	rm.ask.lastOccupied = r.opts.Now()
	rm.ask.revoked = nil
	rm.ask.override = nil
	rm.ask.declines = nil
	for _, p := range rm.participants {
		// Present participants' passes were of the old period; a new one is
		// minted on demand.
		p.hasPass = false
	}
	r.askChangedLocked(rm)
	if r.asksLocked(rm) {
		for _, p := range rm.participants {
			r.sendPassLocked(rm, p)
		}
	} else if len(rm.ask.knocks) > 0 {
		// The room stopped asking while this advance was due: the knocks
		// held for it are let in now, with passes of the new period.
		for _, c := range r.admitLocked(rm, 0, 0) {
			go c()
		}
	}
}

// retryAdvance keeps trying a failed advance in the background, as a camera
// denial's write is retried: with people back in the room no later
// empty-room join would try it again.
func (r *Registry) retryAdvance(code string, rm *room) {
	defer func() {
		r.mu.Lock()
		rm.ask.retrying = false
		r.mu.Unlock()
	}()
	for wait := r.askOpts().AdvanceBackoff; ; wait = min(2*wait, askAdvanceBackoffMax) {
		time.Sleep(wait)
		r.mu.Lock()
		still := r.rooms[code] == rm && !rm.ended && rm.ask.due
		r.mu.Unlock()
		if !still {
			return
		}
		r.settleAdvance(code)
	}
}

// Occupied is the cluster store's heartbeat seam (docs/100 D26,
// roomcluster Options.Occupied): whether the room has a participant and no
// due advance, so the lease renewal stamps status.lastOccupied.
func (r *Registry) Occupied(code string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[code]
	if !ok || rm.ended || len(rm.participants) == 0 || rm.ask.due {
		return false
	}
	rm.ask.lastOccupied = r.opts.Now()
	return rm.kind == rooms.KindStatic
}

// occupiedLocked notes that rm has someone in it now. It reports whether
// the store should be told (the join that filled an empty static room).
func (r *Registry) occupiedLocked(rm *room, wasEmpty bool) bool {
	if rm.ask.due {
		// Not refreshed until the advance lands (D26).
		return false
	}
	rm.ask.lastOccupied = r.opts.Now()
	return wasEmpty && r.epochMattersLocked(rm) && r.askOpts().Store != nil
}

// --- the commands -----------------------------------------------------------

// setAskToJoin is SetAskToJoin (docs/100 D12): a keeper turns the setting
// on or off. On, everyone present gets a pass; off, everyone waiting is let
// in.
func (p *Participant) setAskToJoin(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	on := cmd.AskFlags&wire.RoomAskFlagOn != 0
	// Across the write and the change it makes here, so the stored override
	// is the one in effect (room.statusMu).
	rm.statusMu.Lock()
	defer rm.statusMu.Unlock()
	r.mu.Lock()
	switch {
	case rm.ended:
		r.mu.Unlock()
		return
	case rm.cam == nil:
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectUnsupported, "the room has no cameras")
		return
	case !p.keeperLocked():
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "only a keeper can change this")
		return
	case rm.ask.due:
		// An override from now would be cleared by the pending advance, and
		// turning it off would admit with passes of the ending period (D26).
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectUnavailable, "try again in a moment")
		return
	}
	o := &rooms.AskToJoinOverride{On: on, Spec: rm.ask.spec}
	code := rm.code
	r.mu.Unlock()

	if st := r.askOpts().Store; st != nil {
		ctx, cancel := context.WithTimeout(context.Background(), askStoreTimeout)
		err := st.SetOverride(ctx, code, o)
		cancel()
		if err != nil {
			r.log.Warn("room ask to join write failed", "room_key", r.opts.Obfuscate(code), "err", err)
			p.reject(cmd.Kind, wire.RoomRejectUnavailable, "the setting could not be saved")
			return
		}
	}

	var closes []func()
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	rm.ask.override = o
	if on {
		for _, q := range rm.participants {
			r.sendPassLocked(rm, q)
		}
	} else {
		closes = r.admitLocked(rm, 0, p.id)
	}
	r.askChangedLocked(rm)
	r.mu.Unlock()
	for _, c := range closes {
		c()
	}
	r.log.Info("room ask to join set", "room_key", r.opts.Obfuscate(code), "on", on)
}

// ApplyAskSpec is an operator edit of a static room's setting (the CR's
// spec.askToJoin or the rooms-file entry): it applies at once and voids a
// keeper's override set against the old value (docs/100 D26).
func (r *Registry) applyAskSpecLocked(rm *room, spec bool) (cleared bool) {
	if rm.ask.spec == spec {
		return false
	}
	rm.ask.spec = spec
	if rm.ask.override != nil {
		rm.ask.override = nil
		cleared = true
	}
	r.askChangedLocked(rm)
	if r.asksLocked(rm) {
		for _, p := range rm.participants {
			r.sendPassLocked(rm, p)
		}
	} else if !rm.ask.due {
		for _, c := range r.admitLocked(rm, 0, 0) {
			go c()
		}
	}
	// While an advance is due the waiting knocks stay queued: a pass now
	// would be the ending period's. applyAdvanceLocked lets them in.
	return cleared
}

// clearOverride writes the cleared override after an operator edit, unless a
// keeper has set a newer one by the time it runs.
func (r *Registry) clearOverride(rm *room) {
	st := r.askOpts().Store
	if st == nil {
		return
	}
	rm.statusMu.Lock()
	defer rm.statusMu.Unlock()
	r.mu.Lock()
	moot := rm.ended || rm.ask.override != nil
	r.mu.Unlock()
	if moot {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), askStoreTimeout)
	defer cancel()
	if err := st.SetOverride(ctx, rm.code, nil); err != nil {
		r.log.Warn("room ask to join override clear failed", "room_key", r.opts.Obfuscate(rm.code), "err", err)
	}
}

// remove is Remove (docs/100 D13, §5.6, AJ4): a keeper removes a
// participant from a room that asks. The revocation is written first; no
// write, no removal.
func (p *Participant) remove(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	if !p.keeperLocked() {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "only a keeper can remove people")
		return
	}
	if !r.asksLocked(rm) {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectUnsupported, "only a room that asks can remove people")
		return
	}
	target := rm.participants[cmd.ParticipantID]
	if target == nil {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectGone, "they have left")
		return
	}
	if target == p {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "you cannot remove yourself")
		return
	}
	if !target.hasPass {
		_, id := r.mintPassLocked(rm)
		target.passID, target.hasPass = id, true
	}
	passID, epoch, code := target.passID, rm.ask.epoch, rm.code
	r.mu.Unlock()

	if st := r.askOpts().Store; st != nil {
		ctx, cancel := context.WithTimeout(context.Background(), askStoreTimeout)
		err := st.Revoke(ctx, code, epoch, passID)
		cancel()
		if err != nil {
			r.log.Warn("room removal refused: revocation not written", "room_key", r.opts.Obfuscate(code), "err", err)
			p.reject(cmd.Kind, wire.RoomRejectUnavailable, "the removal could not be saved")
			return
		}
	}

	r.mu.Lock()
	if rm.ended || rm.participants[cmd.ParticipantID] != target {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectGone, "they have left")
		return
	}
	if rm.ask.epoch == epoch {
		if rm.ask.revoked == nil {
			rm.ask.revoked = make(map[uint32]bool)
		}
		rm.ask.revoked[passID] = true
	}
	r.removals++
	// The final record, then 4021 a settle later (closeAfterDrain).
	r.sendToLocked(rm, target, wire.RoomEvent{Kind: wire.RoomEventRemoved})
	target.leaveReason = events.ParticipantLeftRemoved
	voiceCloses := r.closeParticipantVoiceLocked(rm, target.id, wire.CloseCodeVoiceRemoved, voiceReasonRemoved)
	// Their attachments go with them, with their own reason: a removed
	// person's screen must not stay on the stage.
	var gone []*attachment
	for _, a := range rm.attachments {
		if a.ownerPID == target.id {
			gone = append(gone, a)
		}
	}
	for _, a := range gone {
		r.removeAttachmentLocked(rm, a, wire.RoomDetachReasonRemoved)
	}
	sharesGone := r.endCompanionsOfLocked(rm, target.id, wire.RoomShareEndedRemoved)
	r.mu.Unlock()
	runVoiceCloses(voiceCloses)
	target.closeAfterDrain(wire.CloseCodeRoomRemoved, "removed")
	if len(gone) > 0 || sharesGone {
		r.notifyAttachments(rm)
	}
	r.log.Info("room participant removed", "room_key", r.opts.Obfuscate(code), "participant", target.id, "by", p.id)
}

// --- seeding ----------------------------------------------------------------------

// AskState is a room's admission state as the CR or the rooms file hands it
// to the registry: the setting, and for an adopted room its status.
type AskState struct {
	// AskToJoin is spec.askToJoin (or the rooms-file entry, or ?ask=1).
	AskToJoin bool
	// The rest is status, read on adoption only.
	Override      *rooms.AskToJoinOverride
	PassEpoch     uint32
	PassesRevoked []uint32
	LastOccupied  *time.Time
}

// AskStateFromCR reads a Room CR's admission state.
func AskStateFromCR(cr *rooms.Room) AskState {
	st := AskState{AskToJoin: cr.Spec.AskToJoin, PassEpoch: cr.Status.PassEpoch,
		PassesRevoked: append([]uint32(nil), cr.Status.PassesRevoked...)}
	if o := cr.Status.AskToJoin; o != nil {
		c := *o
		st.Override = &c
	}
	if cr.Status.LastOccupied != nil {
		t := cr.Status.LastOccupied.Time
		st.LastOccupied = &t
	}
	return st
}

// seedAskLocked sets a room's admission state when this pod starts homing
// it. A rooms-file room (no store) starts its epoch at a random value: a
// restart ends every session, and passes from before it must not work.
func (r *Registry) seedAskLocked(rm *room, st AskState) {
	rm.ask.spec = st.AskToJoin
	rm.ask.override = st.Override
	rm.ask.epoch = st.PassEpoch
	if rm.kind == rooms.KindStatic && r.askOpts().Store == nil {
		rm.ask.epoch = uint32(randomEpoch())
	}
	rm.ask.revoked = nil
	for _, id := range st.PassesRevoked {
		if rm.ask.revoked == nil {
			rm.ask.revoked = make(map[uint32]bool)
		}
		rm.ask.revoked[id] = true
	}
	rm.ask.lastOccupied = r.opts.Now()
	if st.LastOccupied != nil {
		rm.ask.lastOccupied = *st.LastOccupied
	}
	rm.ask.passBase = r.passBaseFor(rm.code)
}
