package roomsrv

import (
	"bytes"
	"context"
	"net/netip"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Knocks (R97 AJ3, docs/100 §5.3, §5.4): someone outside a room that asks,
// waiting to be let in.
//
// A knocker is not a participant, exactly as a peeker is not (peek.go): it
// is in rm.ask.knocks, never in rm.participants, so it is in no roster,
// count, bus event or participant limit, and it keeps no room alive. It is
// sent one record kind, wire.RoomKnock, built here from its own state and
// whether someone inside can answer: there is no code path from a RoomState,
// a RoomEvent or a ticket to a Knocker's conn.
//
// The knocker's name is shown to the people inside and never logged. Its
// address stays here, on the home pod, for the decline state (D9): never in
// a record, an event, a log line, the CR, /statusz or telemetry.

// Knock close codes, after the record that explains them. HTTP statuses as
// close codes, as the join route's post-upgrade refusals are. None is
// terminal for the app: it shows the record's card.
const (
	knockCloseAdmitted = 0
	knockCloseDeclined = 403
	knockCloseExpired  = 408
)

// Knocker is one knock session of a room.
type Knocker struct {
	reg  *Registry
	room *room
	conn Conn

	id    uint16
	nick  string
	src   netip.Addr
	since time.Time
	timer *time.Timer

	// latest holds the one waiting record not yet written; last is the one
	// last given, so an unchanged state sends nothing.
	latest chan []byte
	last   []byte
	// final is the session's last record and its close, sent once.
	final  chan knockFinal
	closed chan struct{}
	once   sync.Once
	// done is set under r.mu when the knock left rm.ask.knocks.
	done bool
}

type knockFinal struct {
	rec    []byte
	code   uint32
	reason string
	// now closes without the record or the settle (a re-home).
	now bool
}

// Done is closed when the knock is over, whoever ended it.
func (k *Knocker) Done() <-chan struct{} { return k.closed }

// SanitizeKnockName is what the people inside are shown for a knock's name:
// trimmed, valid UTF-8, at most MaxRoomNicknameLen bytes. "" when nothing
// usable is left (the route answers 400).
func SanitizeKnockName(name string) string {
	name = strings.TrimSpace(name)
	if !utf8.ValidString(name) {
		return ""
	}
	return strings.TrimSpace(truncate(name, wire.MaxRoomNicknameLen))
}

// AcquireKnockAddr counts one knock against src for -room-max-knocks-per-ip,
// as AcquirePeekAddr does for peeks.
func (r *Registry) AcquireKnockAddr(src netip.Addr) (release func(), err error) {
	if !src.IsValid() || r.askOpts().MaxPerIP <= 0 {
		return func() {}, nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.knockAddrs[src] >= r.askOpts().MaxPerIP {
		return nil, ErrKnockLimit
	}
	r.knockAddrs[src]++
	var once sync.Once
	return func() {
		once.Do(func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			if r.knockAddrs[src] <= 1 {
				delete(r.knockAddrs, src)
			} else {
				r.knockAddrs[src]--
			}
		})
	}, nil
}

// CheckKnock is the registry's part of CONNECT /room/{code}/knock's gates,
// in the design's order (docs/100 §5.3): an unknown code (ErrNotFound), a
// room that does not ask (ErrNotAsking), the address's decline state
// (ErrKnockRefused), no usable name (ErrKnockName), -room-max-knocks
// (ErrKnockLimit).
func (r *Registry) CheckKnock(code, name string, src netip.Addr) error {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return ErrNotFound
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		return ErrNotFound
	}
	return r.checkKnockLocked(rm, name, src)
}

func (r *Registry) checkKnockLocked(rm *room, name string, src netip.Addr) error {
	if !r.asksLocked(rm) {
		return ErrNotAsking
	}
	if d := rm.ask.declines[src]; d != nil && (d.count >= MaxDeclines || r.opts.Now().Before(d.until)) {
		return ErrKnockRefused
	}
	if SanitizeKnockName(name) == "" {
		return ErrKnockName
	}
	if len(rm.ask.knocks) >= r.askOpts().MaxPerRoom {
		return ErrKnockLimit
	}
	return nil
}

// Knock adds a knock session to a room after the transport has upgraded it,
// and sends the first record. It re-checks the gates under the lock, as Join
// re-checks the participant limit. The knocker's writer runs until Leave.
func (r *Registry) Knock(code, name string, src netip.Addr, conn Conn) (*Knocker, error) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil, ErrNotFound
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		return nil, r.missingLocked(norm)
	}
	if err := r.checkKnockLocked(rm, name, src); err != nil {
		return nil, err
	}
	// Knock IDs ascend so the queue's order is the order people asked in.
	// At the top of the range the counter restarts once the room has
	// nobody waiting; until then no new knock fits.
	if rm.ask.nextKnock == 0xFFFF {
		if len(rm.ask.knocks) > 0 {
			return nil, ErrKnockLimit
		}
		rm.ask.nextKnock = 0
	}
	rm.ask.nextKnock++
	k := &Knocker{
		reg: r, room: rm, conn: conn,
		id: rm.ask.nextKnock, nick: SanitizeKnockName(name), src: src, since: r.opts.Now(),
		latest: make(chan []byte, 1), final: make(chan knockFinal, 1), closed: make(chan struct{}),
	}
	if rm.ask.knocks == nil {
		rm.ask.knocks = make(map[uint16]*Knocker)
	}
	rm.ask.knocks[k.id] = k
	k.timer = time.AfterFunc(r.askOpts().Timeout, func() { r.expireKnock(rm, k) })
	k.sendLocked(r.waitingRecordLocked(rm))
	r.queueDirtyLocked(rm)
	go k.writeLoop()
	return k, nil
}

// Leave ends the knock: a knocker who closed the session cancelled. The
// transport calls it when the session ends for any reason. Idempotent.
func (k *Knocker) Leave() {
	k.once.Do(func() {
		r := k.reg
		rm := k.room
		r.mu.Lock()
		if !k.done {
			r.finishKnockLocked(rm, k, wire.RoomKnockOutcomeCancelled, 0, &r.knockOutcomes.Cancelled)
		}
		close(k.closed)
		r.mu.Unlock()
	})
}

// finishKnockLocked takes k off the waiting list and tells the people inside
// how it ended (KnockAnswered). The knocker's own last record is the
// caller's.
func (r *Registry) finishKnockLocked(rm *room, k *Knocker, outcome uint8, by uint16, metric *uint64) {
	if k.done {
		return
	}
	k.done = true
	if k.timer != nil {
		k.timer.Stop()
	}
	delete(rm.ask.knocks, k.id)
	*metric++
	if outcome != 0 {
		ev := wire.RoomEvent{Kind: wire.RoomEventKnockAnswered, KnockID: k.id, KnockOutcome: outcome, KnockBy: by}
		for _, p := range rm.participants {
			if p.wantAsk {
				r.sendToLocked(rm, p, ev)
			}
		}
	}
	r.queueDirtyLocked(rm)
}

// endLocked gives k its last record and close.
func (k *Knocker) endLocked(rec []byte, code uint32, reason string) {
	select {
	case k.final <- knockFinal{rec: rec, code: code, reason: reason}:
	default:
	}
}

func knockRecord(kn wire.RoomKnock) []byte {
	msg, err := wire.AppendRoomKnock(nil, kn)
	if err != nil {
		return nil
	}
	return frame(msg)
}

// answerableLocked: someone in the room can answer a knock (D6).
func (r *Registry) answerableLocked(rm *room) bool {
	for _, p := range rm.participants {
		if p.wantAsk {
			return true
		}
	}
	return false
}

func (r *Registry) waitingRecordLocked(rm *room) []byte {
	return knockRecord(wire.RoomKnock{State: wire.RoomKnockWaiting, Answerable: r.answerableLocked(rm)})
}

// knockersDirtyLocked re-tells every knocker whether someone can answer;
// unchanged, nothing is sent.
func (r *Registry) knockersDirtyLocked(rm *room) {
	if len(rm.ask.knocks) == 0 {
		return
	}
	rec := r.waitingRecordLocked(rm)
	for _, k := range rm.ask.knocks {
		k.sendLocked(rec)
	}
}

func (k *Knocker) sendLocked(rec []byte) {
	if rec == nil || bytes.Equal(rec, k.last) {
		return
	}
	k.last = rec
	select {
	case <-k.latest:
	default:
	}
	k.latest <- rec
}

func (k *Knocker) writeLoop() {
	ctx := context.Background()
	pace := k.reg.askOpts().Coalesce
	var lastWrite time.Time
	for {
		select {
		case <-k.closed:
			return
		case f := <-k.final:
			if !f.now && f.rec != nil {
				_ = k.conn.Write(ctx, f.rec)
				// The record before the close, a settle apart (peek.go).
				select {
				case <-time.After(closeSettle):
				case <-k.closed:
				}
			}
			k.conn.Close(f.code, f.reason)
			k.Leave()
			return
		case rec := <-k.latest:
			// Waiting records at most one per pace (docs/100 §5.3).
			if wait := pace - time.Since(lastWrite); wait > 0 {
				select {
				case <-time.After(wait):
				case <-k.closed:
					return
				}
				// A newer state may have replaced this one meanwhile.
				select {
				case newer := <-k.latest:
					rec = newer
				default:
				}
			}
			if err := k.conn.Write(ctx, rec); err != nil {
				k.conn.Close(uint32(500), "knock write failed")
				k.Leave()
				return
			}
			lastWrite = time.Now()
		}
	}
}

func (r *Registry) expireKnock(rm *room, k *Knocker) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if k.done {
		return
	}
	r.finishKnockLocked(rm, k, wire.RoomKnockOutcomeExpired, 0, &r.knockOutcomes.Expired)
	k.endLocked(knockRecord(wire.RoomKnock{State: wire.RoomKnockExpired}), knockCloseExpired, "knock expired")
}

// endKnocksLocked is the room's end as its knockers see it: the ended
// record and 4007, or the non-terminal 4002 at once on a re-home (the app
// knocks again where the room lands). The queue is not carried over.
func (r *Registry) endKnocksLocked(rm *room) []func() {
	if rm.ask.queueTimer != nil {
		rm.ask.queueTimer.Stop()
		rm.ask.queueTimer = nil
	}
	for _, k := range rm.ask.knocks {
		k.done = true
		if k.timer != nil {
			k.timer.Stop()
		}
		if rm.releasing {
			select {
			case k.final <- knockFinal{code: wire.CloseCodeServerDraining, reason: "room re-homed", now: true}:
			default:
			}
			continue
		}
		r.knockOutcomes.Ended++
		k.endLocked(knockRecord(wire.RoomKnock{State: wire.RoomKnockEnded}), wire.CloseCodeRoomEnded, "room ended")
	}
	rm.ask.knocks = nil
	return nil
}

// --- the people inside ------------------------------------------------------

// knockQueueEventLocked is the waiting list as the people inside see it,
// oldest knock first.
func (r *Registry) knockQueueEventLocked(rm *room) wire.RoomEvent {
	ids := make([]int, 0, len(rm.ask.knocks))
	for id := range rm.ask.knocks {
		ids = append(ids, int(id))
	}
	sort.Ints(ids)
	now := r.opts.Now()
	ev := wire.RoomEvent{Kind: wire.RoomEventKnockQueue}
	for _, id := range ids {
		if len(ev.Knocks) == wire.MaxRoomKnocks {
			break
		}
		k := rm.ask.knocks[uint16(id)]
		waited := now.Sub(k.since) / time.Second
		if waited > 0xFFFF {
			waited = 0xFFFF
		}
		var flags uint8
		if _, before := rm.ask.declines[k.src]; before && k.src.IsValid() {
			flags |= wire.RoomKnockEntryFlagAskedBefore
		}
		ev.Knocks = append(ev.Knocks, wire.RoomKnockEntry{KnockID: k.id, Flags: flags, Waited: uint16(waited), Nickname: k.nick})
	}
	return ev
}

// queueDirtyLocked sends the waiting list to everyone who can answer, one
// record per Coalesce window.
func (r *Registry) queueDirtyLocked(rm *room) {
	if rm.ask.queueTimer != nil || rm.ended {
		return
	}
	rm.ask.queueTimer = time.AfterFunc(r.askOpts().Coalesce, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		rm.ask.queueTimer = nil
		if rm.ended {
			return
		}
		ev := r.knockQueueEventLocked(rm)
		for _, p := range rm.participants {
			if p.wantAsk {
				r.sendToLocked(rm, p, ev)
			}
		}
	})
}

// admit is Admit (docs/100 D12): any participant that asked for RoomCapAsk
// lets one knock in, or everyone waiting (knock ID 0).
func (p *Participant) admit(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	if !p.wantAsk {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "this client cannot answer")
		return
	}
	if cmd.KnockID != 0 && rm.ask.knocks[cmd.KnockID] == nil {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectGone, "already answered")
		return
	}
	if rm.ask.due {
		// The open period is ending and its advance has not landed (D26): a
		// pass signed now would be refused at the knocker's join. The knock
		// stays queued; the advance retries in the background.
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectUnavailable, "try again in a moment")
		return
	}
	r.admitLocked(rm, cmd.KnockID, p.id)
	r.mu.Unlock()
}

// admitLocked lets knock id in (0: everyone waiting), answered by by (0: the
// setting was turned off). Each gets a pass in its last record.
func (r *Registry) admitLocked(rm *room, id uint16, by uint16) []func() {
	var targets []*Knocker
	if id == 0 {
		for _, k := range rm.ask.knocks {
			targets = append(targets, k)
		}
		sort.Slice(targets, func(i, j int) bool { return targets[i].id < targets[j].id })
	} else if k := rm.ask.knocks[id]; k != nil {
		targets = append(targets, k)
	}
	for _, k := range targets {
		pass, _ := r.mintPassLocked(rm)
		if pass == nil {
			continue
		}
		r.finishKnockLocked(rm, k, wire.RoomKnockOutcomeLetIn, by, &r.knockOutcomes.LetIn)
		k.endLocked(knockRecord(wire.RoomKnock{State: wire.RoomKnockAdmitted, Answerable: true, Pass: pass}), knockCloseAdmitted, "let in")
	}
	return nil
}

// decline is Decline (docs/100 D12, D9).
func (p *Participant) decline(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	if !p.wantAsk {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "this client cannot answer")
		return
	}
	k := rm.ask.knocks[cmd.KnockID]
	if k == nil {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectGone, "already answered")
		return
	}
	defer r.mu.Unlock()
	retry := uint16(DeclineCooldown / time.Second)
	barred := false
	if k.src.IsValid() {
		if rm.ask.declines == nil {
			rm.ask.declines = make(map[netip.Addr]*declineState)
		}
		d := rm.ask.declines[k.src]
		if d == nil {
			d = &declineState{}
			rm.ask.declines[k.src] = d
		}
		d.count++
		d.until = r.opts.Now().Add(DeclineCooldown)
		barred = d.count >= MaxDeclines
	}
	if barred {
		retry = 0
	}
	r.finishKnockLocked(rm, k, wire.RoomKnockOutcomeDeclined, p.id, &r.knockOutcomes.Declined)
	k.endLocked(knockRecord(wire.RoomKnock{State: wire.RoomKnockDeclined, Answerable: true, RetryAfter: retry}), knockCloseDeclined, "declined")
	if barred {
		// Any other knock from the same address is refused with it.
		for _, other := range rm.ask.knocks {
			if other.src == k.src {
				r.finishKnockLocked(rm, other, wire.RoomKnockOutcomeDeclined, p.id, &r.knockOutcomes.Refused)
				other.endLocked(knockRecord(wire.RoomKnock{State: wire.RoomKnockRefused}), knockCloseDeclined, "refused")
			}
		}
	}
}
