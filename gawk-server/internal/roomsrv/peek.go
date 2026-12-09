package roomsrv

import (
	"bytes"
	"context"
	"errors"
	"net/netip"
	"sort"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Peeks (R91 CL9, docs/95 §5.9): looking at a room without joining it, for
// the app's lobby and its after-call screen.
//
// A peeker is not a participant. It is in rm.peekers, never in
// rm.participants, and everything a room does for the people in it reads
// rm.participants: the roster, the counts in /statusz and the admin API, the
// participant limit, the bus events, and the empty grace. So a peeker is in
// no roster, is counted nowhere but in RoomStats.Peeks, publishes nothing,
// and does not keep a room alive.
//
// What it is sent is one record kind, wire.RoomPeek, built here from the
// room's capabilities and nicknames and from nothing else. It is never
// handed a RoomState or a RoomEvent, so no broadcast ID, room key,
// participant ID, ticket or chat message can reach it: there is no code path
// from those to a Peeker's conn.

const (
	// DefaultMaxPeeksPerRoom is -room-max-peeks' default.
	DefaultMaxPeeksPerRoom = 50
	// DefaultMaxPeeksPerIP is -room-max-peeks-per-ip's default. It lives
	// with the flag, as DefaultMaxCallsPerIP does: Options.Peeks.MaxPerIP is
	// taken as given, and 0 there is unlimited.
	DefaultMaxPeeksPerIP = 8
	// DefaultPeekCoalesce is how long a change waits for more before one
	// RoomPeek goes out: a burst of joins is one record.
	DefaultPeekCoalesce = 250 * time.Millisecond
	// DefaultPeekMaxAge ends a peek that has been open this long, so a tab
	// left on the lobby does not hold a -room-max-peeks slot for ever. The
	// app looks again when the page is in front.
	DefaultPeekMaxAge = 10 * time.Minute
	// PeekCloseExpired is the close code of a peek that reached its age: an
	// HTTP status as a close code, as the join route's refusals are. Not
	// terminal; the peeker may look again.
	PeekCloseExpired = 408
)

// ErrPeekLimit: -room-max-peeks reached for the room, or
// -room-max-peeks-per-ip for the address.
var ErrPeekLimit = errors.New("roomsrv: peek limit reached")

// PeekOptions is the registry's half of the peek. The zero value takes the
// per-room default and leaves the per-address cap off (the flag carries its
// own default, as -max-calls-per-ip does).
type PeekOptions struct {
	// MaxPerRoom is -room-max-peeks: concurrent peeks of one room, on its
	// home pod. <= 0 means DefaultMaxPeeksPerRoom.
	MaxPerRoom int
	// MaxPerIP is -room-max-peeks-per-ip: concurrent peeks from one source
	// address through this pod. 0 is unlimited.
	MaxPerIP int
	// Coalesce and MaxAge are test seams; zero means the defaults above.
	Coalesce time.Duration
	MaxAge   time.Duration
}

func withPeekDefaults(o PeekOptions) PeekOptions {
	if o.MaxPerRoom <= 0 {
		o.MaxPerRoom = DefaultMaxPeeksPerRoom
	}
	if o.Coalesce <= 0 {
		o.Coalesce = DefaultPeekCoalesce
	}
	if o.MaxAge <= 0 {
		o.MaxAge = DefaultPeekMaxAge
	}
	return o
}

// Peeker is one peek session of a room.
type Peeker struct {
	reg  *Registry
	room *room
	conn Conn

	// latest holds the one record not yet written. A peek is a whole
	// snapshot, so a newer one replaces an unwritten older one: a slow
	// peeker skips states, it never queues them.
	latest chan []byte
	// last is the record this peeker was last given, so an unchanged room
	// sends nothing.
	last []byte
	// ending is closed, under the registry lock, when the room ends.
	ending chan struct{}
	// wantAsk: the peek asked (?ask=1, R97 docs/100 D14), so it may be told
	// the room asks; a peek that did not would reject the bit.
	wantAsk bool
	closed  chan struct{}
	once    sync.Once
}

// Done is closed when the peek is over, whoever ended it.
func (p *Peeker) Done() <-chan struct{} { return p.closed }

// CheckPeek is the pre-upgrade gate of CONNECT /room/{code}/peek: the room
// exists (ErrNotFound, as CheckJoin answers an unknown code) and has a peek
// slot free (ErrPeekLimit). It takes no credential: looking needs none, as
// joining to watch needs none.
func (r *Registry) CheckPeek(code string) error {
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
	if len(rm.peekers) >= r.opts.Peeks.MaxPerRoom {
		return ErrPeekLimit
	}
	return nil
}

// AcquirePeekAddr counts one peek against src for -room-max-peeks-per-ip and
// returns its release. The zero address is not counted: the transport passes
// it for the addresses its connection rate limiter also exempts. The count
// is this pod's, taken where the peeker's own address is seen.
func (r *Registry) AcquirePeekAddr(src netip.Addr) (release func(), err error) {
	if !src.IsValid() || r.opts.Peeks.MaxPerIP <= 0 {
		return func() {}, nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.peekAddrs[src] >= r.opts.Peeks.MaxPerIP {
		return nil, ErrPeekLimit
	}
	r.peekAddrs[src]++
	var once sync.Once
	return func() {
		once.Do(func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			if r.peekAddrs[src] <= 1 {
				delete(r.peekAddrs, src)
			} else {
				r.peekAddrs[src]--
			}
		})
	}, nil
}

// Peek adds a peek session to a room after the transport has upgraded it,
// and sends the first RoomPeek. It re-checks the room and the per-room cap
// under the lock, as Join re-checks the participant limit. The peeker's
// writer runs until Leave.
func (r *Registry) Peek(code string, conn Conn) (*Peeker, error) {
	return r.PeekWith(code, false, conn)
}

// PeekWith is Peek for a peek that may or may not understand Ask to join
// (?ask=1, docs/100 D14).
func (r *Registry) PeekWith(code string, wantAsk bool, conn Conn) (*Peeker, error) {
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
	if len(rm.peekers) >= r.opts.Peeks.MaxPerRoom {
		return nil, ErrPeekLimit
	}
	p := &Peeker{
		reg: r, room: rm, conn: conn,
		latest: make(chan []byte, 1), ending: make(chan struct{}), closed: make(chan struct{}),
		wantAsk: wantAsk,
	}
	if rm.peekers == nil {
		rm.peekers = make(map[*Peeker]struct{})
	}
	rm.peekers[p] = struct{}{}
	p.sendLocked(r.peekRecordLocked(rm, wantAsk))
	go p.writeLoop()
	return p, nil
}

// Leave ends the peek. Idempotent; the transport calls it when the session
// ends for any reason. Nothing else in the room changes: no event, no grace.
func (p *Peeker) Leave() {
	p.once.Do(func() {
		r := p.reg
		r.mu.Lock()
		delete(p.room.peekers, p)
		close(p.closed)
		r.mu.Unlock()
	})
}

// sendLocked gives the peeker rec unless it is what it already has.
func (p *Peeker) sendLocked(rec []byte) {
	if rec == nil || bytes.Equal(rec, p.last) {
		return
	}
	p.last = rec
	select {
	case <-p.latest:
	default:
	}
	p.latest <- rec
}

func (p *Peeker) writeLoop() {
	ctx := context.Background()
	age := time.NewTimer(p.reg.opts.Peeks.MaxAge)
	defer age.Stop()
	for {
		select {
		case <-p.closed:
			return
		case rec := <-p.latest:
			if err := p.conn.Write(ctx, rec); err != nil {
				p.conn.Close(uint32(500), "peek write failed")
				p.Leave()
				return
			}
		case <-p.ending:
			// The ended record first, then the close a settle later, for the
			// reason RoomEnding precedes a participant's 4007 (writeLoop
			// above): a browser reads the record, never the code.
			if rec := endedPeekRecord(); rec != nil {
				_ = p.conn.Write(ctx, rec)
			}
			select {
			case <-time.After(closeSettle):
			case <-p.closed:
			}
			p.conn.Close(wire.CloseCodeRoomEnded, "room ended")
			p.Leave()
			return
		case <-age.C:
			p.conn.Close(PeekCloseExpired, "peek expired")
			p.Leave()
			return
		}
	}
}

func endedPeekRecord() []byte {
	msg, err := wire.AppendRoomPeek(nil, wire.RoomPeek{Ended: true})
	if err != nil {
		return nil
	}
	return frame(msg)
}

// peekRecordLocked is the room as a peeker sees it: the two capabilities a
// joining session could be shown, the participant count, and the first
// MaxRoomPeekNames nicknames in participant ID order. A room that asks
// sends no names to any peek (docs/100 OD5), and says it asks only to a
// peek that asked (wantAsk).
func (r *Registry) peekRecordLocked(rm *room, wantAsk bool) []byte {
	var caps uint8
	if rm.voice != nil {
		caps |= wire.RoomCapVoice
	}
	if rm.cam != nil {
		caps |= wire.RoomCapCamera
	}
	count := len(rm.participants)
	if count > 0xFFFF {
		count = 0xFFFF
	}
	ids := make([]int, 0, len(rm.participants))
	for id := range rm.participants {
		ids = append(ids, int(id))
	}
	sort.Ints(ids)
	if len(ids) > wire.MaxRoomPeekNames {
		ids = ids[:wire.MaxRoomPeekNames]
	}
	asks := r.asksLocked(rm)
	names := make([]string, 0, len(ids))
	for _, id := range ids {
		if asks {
			break
		}
		names = append(names, rm.participants[uint16(id)].nick)
	}
	msg, err := wire.AppendRoomPeek(nil, wire.RoomPeek{Asks: asks && wantAsk, Caps: caps, Count: uint16(count), Names: names})
	if err != nil {
		r.log.Error("room peek encode failed", "err", err)
		return nil
	}
	return frame(msg)
}

// peekDirtyLocked notes that what a peeker is shown may have changed. One
// record goes out per Coalesce window, and only to a peeker whose last
// record differs.
func (r *Registry) peekDirtyLocked(rm *room) {
	if len(rm.peekers) == 0 || rm.peekTimer != nil || rm.ended {
		return
	}
	rm.peekTimer = time.AfterFunc(r.opts.Peeks.Coalesce, func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		rm.peekTimer = nil
		if rm.ended || len(rm.peekers) == 0 {
			return
		}
		recs := map[bool][]byte{}
		for p := range rm.peekers {
			rec, ok := recs[p.wantAsk]
			if !ok {
				rec = r.peekRecordLocked(rm, p.wantAsk)
				recs[p.wantAsk] = rec
			}
			p.sendLocked(rec)
		}
	})
}

// endPeeksLocked is the room's end as its peekers see it: the ended record
// and 4007 when the room is over, or the non-terminal 4002 at once when it
// is only moving to another home (the peeker looks again and finds it
// there). Returns the closes to run outside the lock.
func (r *Registry) endPeeksLocked(rm *room) []func() {
	if rm.peekTimer != nil {
		rm.peekTimer.Stop()
		rm.peekTimer = nil
	}
	var out []func()
	for p := range rm.peekers {
		p := p
		if rm.releasing {
			out = append(out, func() {
				p.conn.Close(wire.CloseCodeServerDraining, "room re-homed")
				p.Leave()
			})
			continue
		}
		close(p.ending)
	}
	return out
}
