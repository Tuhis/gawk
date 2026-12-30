package roomsrv

import (
	"context"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// Store is where a room's state outlives this pod's memory. A single pod
// has nowhere and uses LocalStore; in cluster mode it is roomcluster.Store,
// over the Room CR and its home lease (docs/44 §4.3, §4.5).
//
// The registry calls every method outside its own lock unless it says
// otherwise: most do I/O. A write that fails is the store's to log, except
// where the method returns an error, which refuses what was asked. Writes
// about one room come one at a time and in order (room.statusMu).
type Store interface {
	// Shared reports whether other pods home rooms too and read this state.
	// It decides two things. The broadcast source is then fleet-wide, so a
	// broadcast it no longer knows is gone and Refresh expires it, where on
	// a single pod only the hub's expiry hook does (docs/44 §4.5). And a
	// static room's pass epoch is the stored one, where a single pod starts
	// a new one with every process (docs/100 D26).
	Shared() bool

	// Reserve takes a dynamic code for room, on top of the registry's own
	// checks (docs/44 §4.2). ErrUnavailable and ErrMaxRooms refuse the mint;
	// any other error means the code is taken, and the mint retries with
	// another one.
	Reserve(ctx context.Context, room *rooms.Room) error
	// Unreserve gives a reservation back when the mint was lost after it.
	Unreserve(ctx context.Context, code string)
	// VoiceRooms counts the voice-live dynamic rooms of the whole fleet, for
	// -voice-max-rooms. The registry counts its own itself.
	VoiceRooms() int

	// RoomEnded: the room is over. Not called for a room that moved to
	// another home (Rehome): it lives on there.
	RoomEnded(code string)
	// RoomEmpty: a dynamic room became empty, or stopped being it.
	RoomEmpty(code string, empty bool)
	// AttachmentsChanged: the room's attachments are now list, what its next
	// home rebuilds it from.
	AttachmentsChanged(code string, list []rooms.Attachment)

	// AttachSecret resolves a static room's attach secret at join time: the
	// portal rotates the Secret in place, and a copy taken earlier would
	// keep admitting the old one. found=false means the room has no Secret
	// reference and its definition's inline secret rules. An error means the
	// reference could not be read, and the join fails closed.
	AttachSecret(code string) (secret string, found bool, err error)
	// Epoch is the room's home epoch, which its voice, camera and share
	// tickets are bound to and its pass IDs are made from (docs/80 D7): the
	// lease generation, ok false when this pod does not hold the lease. May
	// be called under the registry's lock.
	//
	// A room's participant IDs start at 1 whenever it starts on a pod, so
	// the epoch must change with every start too: (code, epoch, participant
	// ID) is how a report incident names a person (docs/103 D15), and an
	// epoch a room had before would let it name someone else.
	Epoch(code string) (epoch uint64, ok bool)
	// Homed and Unhomed bracket a room's life in this registry: called under
	// the registry's lock as the room enters and leaves its rooms, so they
	// must not call back into the registry.
	Homed(code string)
	Unhomed(code string)

	// The admission state (docs/100 D13, D26), which only the room's home
	// writes.

	// SetOverride writes the keeper's Ask to join setting; nil clears it.
	SetOverride(ctx context.Context, code string, o *rooms.AskToJoinOverride) error
	// Revoke adds a pass ID to the revoked ones of epoch. An error means it
	// is not written, and the removal it guards does not happen.
	Revoke(ctx context.Context, code string, epoch uint32, passID uint32) error
	// Advance ends the open period: in one write, the pass epoch from+1, and
	// the revocations and the override cleared. due is asked on the stored
	// lastOccupied on every attempt (a conflict re-reads); false cancels the
	// advance. It returns the epoch stored afterwards and whether this call
	// advanced it.
	Advance(ctx context.Context, code string, from uint32, due func(lastOccupied *time.Time) bool) (uint32, bool, error)
	// Occupied: a join filled an empty static room, which its open period
	// is counted from. Best effort.
	Occupied(code string)
}

// LocalStore is the Store of a relay whose rooms are all its own: nothing
// is written anywhere, and every write succeeds. Each room has its own
// random epoch from the moment it is homed, so a ticket from before a
// restart is not honoured after it, and a room that ends and starts again
// (the rooms file loses it for a poll, a party wall is switched off and on)
// is a new room to the participant routes.
type LocalStore struct {
	mu     sync.Mutex
	epochs map[string]uint64
}

// NewLocalStore returns a LocalStore with no rooms. The zero value is one
// too.
func NewLocalStore() *LocalStore { return &LocalStore{} }

// Homed gives the room a new epoch.
func (s *LocalStore) Homed(code string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.epochs == nil {
		s.epochs = make(map[string]uint64)
	}
	s.epochs[code] = randomEpoch()
}

// Unhomed forgets the room's epoch.
func (s *LocalStore) Unhomed(code string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.epochs, code)
}

func (s *LocalStore) Epoch(code string) (uint64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.epochs[code]
	return e, ok
}

func (*LocalStore) Shared() bool { return false }

func (*LocalStore) Reserve(context.Context, *rooms.Room) error { return nil }
func (*LocalStore) Unreserve(context.Context, string)          {}
func (*LocalStore) VoiceRooms() int                            { return 0 }

func (*LocalStore) RoomEnded(string)                              {}
func (*LocalStore) RoomEmpty(string, bool)                        {}
func (*LocalStore) AttachmentsChanged(string, []rooms.Attachment) {}

func (*LocalStore) AttachSecret(string) (string, bool, error) { return "", false, nil }

func (*LocalStore) SetOverride(context.Context, string, *rooms.AskToJoinOverride) error { return nil }
func (*LocalStore) Revoke(context.Context, string, uint32, uint32) error                { return nil }
func (*LocalStore) Occupied(string)                                                     {}

// Advance always advances: the registry has already judged the period over
// from its own lastOccupied, which here is the only one there is.
func (*LocalStore) Advance(_ context.Context, _ string, from uint32, _ func(*time.Time) bool) (uint32, bool, error) {
	return from + 1, true, nil
}
