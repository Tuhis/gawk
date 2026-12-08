package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// RoomPeek (R91 CL9, docs/95 §5.9): what someone looking at a room without
// joining it is told. It is the ONLY record a peek session carries
// (CONNECT /room/{code}/peek): the relay opens one unidirectional stream to
// the peeker and writes length-prefixed RoomPeek records on it (the room
// control stream's record framing, AppendRoomRecord), one whole snapshot per
// record, the first at once and another whenever what it says changed. The
// peeker sends nothing.
//
// A record of its own, never a RoomState: a RoomState carries broadcast IDs
// (joinable), the room key, participant IDs and the creator token, and the
// room's events carry voice and camera tickets. None of that has a field
// here, so none of it can reach a peeker.
//
// Layout, after the common Version ‖ Type prefix:
//
//	byte 2    uint8 flags       RoomPeekFlag* bitmap; bits 2-7 reserved (0)
//	byte 3    uint8 caps        RoomCapVoice and RoomCapCamera only; every
//	                            other bit is reserved here (0)
//	bytes 4-5 uint16 count      participants in the room, all of them
//	byte 6    uint8 nameCount   0..MaxRoomPeekNames and never above count
//	then nameCount × (uint8 nickLen + nickname): valid UTF-8,
//	                            0..MaxRoomNicknameLen bytes, in participant
//	                            ID order
//
// RoomPeekFlagAsks (R97, docs/100 D14) says the room asks before people
// join. A relay sets it only on a peek that asked (?ask=1), because every
// parser before R97 rejects bit 1. A room that asks never sends names, to
// any peek: nameCount is 0 and count is the true count.
//
// With RoomPeekFlagEnded the room is over and the record is the session's
// last: caps, count and nameCount are 0. It exists because Chrome never
// reads the 4007 the close carries (docs/gotchas.md), as RoomEnding does on
// a control session.
//
// Strict in the house style: exact length, reserved bits zero.

// TypeRoomPeek identifies a RoomPeek record: relay → peeker. Allocated
// 2026-12-06 (R91 CL9).
const TypeRoomPeek = 0x20

const (
	// RoomPeekFlagEnded: the room ended; nothing follows.
	RoomPeekFlagEnded = 0x01
	// RoomPeekFlagAsks: the room asks before people join (R97).
	RoomPeekFlagAsks = 0x02
	roomPeekFlagMask = RoomPeekFlagEnded | RoomPeekFlagAsks
	// roomPeekCapMask is what a peek may say about a room: enough to tell a
	// call (cameras) and whether joining puts you in voice.
	roomPeekCapMask = RoomCapVoice | RoomCapCamera
	// MaxRoomPeekNames bounds the nicknames in one RoomPeek. A larger room
	// is told by count; the record stays under 1 KiB whatever the room.
	MaxRoomPeekNames = 24
	// roomPeekMinSize is the fixed part: prefix, flags, caps, count,
	// nameCount.
	roomPeekMinSize = 7
)

// ErrBadRoomPeek indicates a RoomPeek that fails validation.
var ErrBadRoomPeek = errors.New("wire: invalid room peek")

// RoomPeek is the parsed contents of a RoomPeek record.
type RoomPeek struct {
	// Ended: the room is over; every other field is zero.
	Ended bool
	// Asks: the room asks before people join (R97); Names is then empty.
	Asks bool
	// Caps is RoomCapVoice and RoomCapCamera as the room has them.
	Caps uint8
	// Count is how many participants the room has.
	Count uint16
	// Names are the first participants' nicknames, at most MaxRoomPeekNames
	// and never more than Count.
	Names []string
}

// AppendRoomPeek appends a RoomPeek message encoding p to dst.
func AppendRoomPeek(dst []byte, p RoomPeek) ([]byte, error) {
	if p.Caps&^roomPeekCapMask != 0 {
		return nil, fmt.Errorf("%w: reserved capability bits set (0x%02x)", ErrBadRoomPeek, p.Caps)
	}
	if len(p.Names) > MaxRoomPeekNames {
		return nil, fmt.Errorf("%w: %d names, max %d", ErrBadRoomPeek, len(p.Names), MaxRoomPeekNames)
	}
	if len(p.Names) > int(p.Count) {
		return nil, fmt.Errorf("%w: %d names for %d participants", ErrBadRoomPeek, len(p.Names), p.Count)
	}
	var flags uint8
	if p.Ended {
		if p.Caps != 0 || p.Count != 0 {
			return nil, fmt.Errorf("%w: an ended room says nothing else", ErrBadRoomPeek)
		}
		flags |= RoomPeekFlagEnded
	}
	if p.Asks {
		if p.Ended || len(p.Names) != 0 {
			return nil, fmt.Errorf("%w: a room that asks sends no names and has not ended", ErrBadRoomPeek)
		}
		flags |= RoomPeekFlagAsks
	}
	dst = append(dst, Version, TypeRoomPeek, flags, p.Caps)
	dst = binary.BigEndian.AppendUint16(dst, p.Count)
	dst = append(dst, uint8(len(p.Names)))
	for _, n := range p.Names {
		var err error
		if dst, err = appendStr8(dst, n, MaxRoomNicknameLen, ErrBadRoomPeek, "nickname"); err != nil {
			return nil, err
		}
	}
	return dst, nil
}

// ParseRoomPeek parses a RoomPeek message.
func ParseRoomPeek(msg []byte) (RoomPeek, error) {
	if err := checkPrefix(msg, TypeRoomPeek, roomPeekMinSize, "room peek"); err != nil {
		return RoomPeek{}, err
	}
	r := &roomReader{buf: msg, off: 2}
	var p RoomPeek
	flags := r.u8(ErrBadRoomPeek)
	if flags&^roomPeekFlagMask != 0 {
		r.fail(ErrBadRoomPeek, "reserved flag bits set (0x%02x)", flags)
	}
	p.Ended = flags&RoomPeekFlagEnded != 0
	p.Asks = flags&RoomPeekFlagAsks != 0
	p.Caps = r.u8(ErrBadRoomPeek)
	if r.err == nil && p.Caps&^roomPeekCapMask != 0 {
		r.fail(ErrBadRoomPeek, "reserved capability bits set (0x%02x)", p.Caps)
	}
	p.Count = r.u16(ErrBadRoomPeek)
	n := int(r.u8(ErrBadRoomPeek))
	if r.err == nil && n > MaxRoomPeekNames {
		r.fail(ErrBadRoomPeek, "%d names, max %d", n, MaxRoomPeekNames)
	}
	if r.err == nil && n > int(p.Count) {
		r.fail(ErrBadRoomPeek, "%d names for %d participants", n, p.Count)
	}
	if r.err == nil && p.Ended && (p.Caps != 0 || p.Count != 0 || p.Asks) {
		r.fail(ErrBadRoomPeek, "an ended room says nothing else")
	}
	if r.err == nil && p.Asks && n != 0 {
		r.fail(ErrBadRoomPeek, "a room that asks sends no names")
	}
	for i := 0; i < n && r.err == nil; i++ {
		p.Names = append(p.Names, r.str8(ErrBadRoomPeek, "nickname", MaxRoomNicknameLen))
	}
	if err := r.done(ErrBadRoomPeek); err != nil {
		return RoomPeek{}, err
	}
	return p, nil
}
