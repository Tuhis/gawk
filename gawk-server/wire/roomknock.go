package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// RoomKnock (R97 AJ1, docs/100 §5.3): what someone asking to join a room
// that asks is told. It is the ONLY record a knock session carries
// (CONNECT /room/{code}/knock?name=…): the relay opens one unidirectional
// stream to the knocker and writes length-prefixed RoomKnock records on it
// (AppendRoomRecord's framing), one whole snapshot per record. The knocker
// sends nothing; closing the session is Cancel.
//
// A record of its own, never a RoomState: a knocker is not a participant,
// and nothing that names one (IDs, the room key, tickets) has a field here.
//
// Layout, after the common Version ‖ Type prefix:
//
//	byte 2    uint8 state   RoomKnockState*; any other value is malformed
//	byte 3    uint8 flags   RoomKnockFlag* bitmap; bits 1-7 reserved (0)
//	then, admitted only:    uint8 passLen (RoomPassSize) + the pass
//	then, declined only:    uint16 seconds until the address may ask again
//	                        (0: not in this room again)
//
// Waiting records go out whenever the flag changes; every other state is
// the session's last record. The largest record is 21 bytes.
//
// Strict in the house style: exact length, reserved bits zero.

// TypeRoomKnock identifies a RoomKnock record: relay → knocker. Allocated
// 2026-12-08 (R97 AJ1).
const TypeRoomKnock = 0x21

// RoomKnock states.
const (
	RoomKnockWaiting  = 0
	RoomKnockAdmitted = 1
	RoomKnockDeclined = 2
	RoomKnockExpired  = 3
	RoomKnockEnded    = 4
	// RoomKnockRefused: this address was declined too often in this room
	// (docs/100 D9).
	RoomKnockRefused  = 5
	roomKnockStateMax = RoomKnockRefused
)

const (
	// RoomKnockFlagAnswerable: someone in the room can answer (docs/100 D6).
	RoomKnockFlagAnswerable = 0x01
	roomKnockFlagMask       = RoomKnockFlagAnswerable
	roomKnockMinSize        = 4
	// MaxRoomKnockSize is the largest RoomKnock record: an admitted one.
	MaxRoomKnockSize = roomKnockMinSize + 1 + RoomPassSize
)

// ErrBadRoomKnock indicates a RoomKnock that fails validation.
var ErrBadRoomKnock = errors.New("wire: invalid room knock")

// RoomKnock is the parsed contents of a RoomKnock record.
type RoomKnock struct {
	State uint8
	// Answerable: someone in the room can answer.
	Answerable bool
	// Pass is the pass of an admitted knock (RoomPassSize bytes); aliases
	// the input record on parse.
	Pass []byte
	// RetryAfter is a declined knock's seconds until the address may ask
	// again; 0 means not in this room again.
	RetryAfter uint16
}

// AppendRoomKnock appends a RoomKnock message encoding k to dst.
func AppendRoomKnock(dst []byte, k RoomKnock) ([]byte, error) {
	if k.State > roomKnockStateMax {
		return nil, fmt.Errorf("%w: state %d", ErrBadRoomKnock, k.State)
	}
	if (k.State == RoomKnockAdmitted) != (k.Pass != nil) {
		return nil, fmt.Errorf("%w: a pass goes with an admitted knock and nothing else", ErrBadRoomKnock)
	}
	if k.State == RoomKnockAdmitted && len(k.Pass) != RoomPassSize {
		return nil, fmt.Errorf("%w: pass %d bytes, want %d", ErrBadRoomKnock, len(k.Pass), RoomPassSize)
	}
	if k.State != RoomKnockDeclined && k.RetryAfter != 0 {
		return nil, fmt.Errorf("%w: a retry time goes with a declined knock only", ErrBadRoomKnock)
	}
	var flags uint8
	if k.Answerable {
		flags |= RoomKnockFlagAnswerable
	}
	dst = append(dst, Version, TypeRoomKnock, k.State, flags)
	switch k.State {
	case RoomKnockAdmitted:
		dst = append(dst, uint8(len(k.Pass)))
		dst = append(dst, k.Pass...)
	case RoomKnockDeclined:
		dst = binary.BigEndian.AppendUint16(dst, k.RetryAfter)
	}
	return dst, nil
}

// ParseRoomKnock parses a RoomKnock message.
func ParseRoomKnock(msg []byte) (RoomKnock, error) {
	if err := checkPrefix(msg, TypeRoomKnock, roomKnockMinSize, "room knock"); err != nil {
		return RoomKnock{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var k RoomKnock
	k.State = r.u8(ErrBadRoomKnock)
	if r.err == nil && k.State > roomKnockStateMax {
		r.fail(ErrBadRoomKnock, "state %d", k.State)
	}
	flags := r.u8(ErrBadRoomKnock)
	if r.err == nil && flags&^roomKnockFlagMask != 0 {
		r.fail(ErrBadRoomKnock, "reserved flag bits set (0x%02x)", flags)
	}
	k.Answerable = flags&RoomKnockFlagAnswerable != 0
	switch k.State {
	case RoomKnockAdmitted:
		k.Pass = r.bytes8(ErrBadRoomKnock, "pass", RoomPassSize)
		if r.err == nil && len(k.Pass) != RoomPassSize {
			r.fail(ErrBadRoomKnock, "pass %d bytes, want %d", len(k.Pass), RoomPassSize)
		}
	case RoomKnockDeclined:
		k.RetryAfter = r.u16(ErrBadRoomKnock)
	}
	if err := r.done(ErrBadRoomKnock); err != nil {
		return RoomKnock{}, err
	}
	return k, nil
}
