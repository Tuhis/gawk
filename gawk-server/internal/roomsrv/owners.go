package roomsrv

import (
	"bytes"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 (docs/103 D18): who attached each of the room's streams, to every
// participant of every room. A person's block hides their streams through
// it; the camera roster carries the same list, but only in rooms with
// cameras and only to participants that asked for them, so an ordinary
// screen-share room told nobody.
//
// The event is out of sequence. It follows a RoomState only when the list
// is not empty (clients clear it with each RoomState), and is pushed to
// everyone whenever the list changes, an empty list included. Older
// clients skip it as an unknown kind.

// streamOwnersLocked is the room's owner list: each attachment whose owner
// is still here, in attachment order.
func streamOwnersLocked(rm *room) []wire.RoomStreamOwner {
	var out []wire.RoomStreamOwner
	for _, a := range rm.attachments {
		if a.ownerPID == 0 || rm.participants[a.ownerPID] == nil || len(out) == wire.MaxRoomStreamOwners {
			continue
		}
		out = append(out, wire.RoomStreamOwner{BroadcastID: a.id, ParticipantID: a.ownerPID})
	}
	return out
}

func (r *Registry) streamOwnersRecordLocked(rm *room, seq uint32) []byte {
	rec, err := wire.AppendRoomEvent(nil, wire.RoomEvent{Seq: seq, Kind: wire.RoomEventStreamOwners, StreamOwners: streamOwnersLocked(rm)})
	if err != nil {
		r.log.Error("stream owners encode failed", "err", err)
		return nil
	}
	return frame(rec)
}

// sendStreamOwnersToLocked follows a RoomState p was just sent, when the
// room has owners to tell.
func (r *Registry) sendStreamOwnersToLocked(rm *room, p *Participant) {
	if len(streamOwnersLocked(rm)) == 0 {
		return
	}
	if rec := r.streamOwnersRecordLocked(rm, rm.seq); rec != nil {
		p.enqueueLocked(rec)
	}
}

// pushStreamOwnersLocked tells everyone the list, unless it is unchanged
// since the last push. Called after every sequenced room event, which is
// where an attach, a detach or an owner leaving happens.
func (r *Registry) pushStreamOwnersLocked(rm *room) {
	if rm.ended {
		return
	}
	if rm.lastOwners == nil && len(streamOwnersLocked(rm)) == 0 {
		return // never told anyone, and still nothing to tell
	}
	key := r.streamOwnersRecordLocked(rm, 0)
	if key == nil || bytes.Equal(key, rm.lastOwners) {
		return
	}
	rm.lastOwners = key
	rec := r.streamOwnersRecordLocked(rm, rm.seq)
	for _, p := range rm.participants {
		p.enqueueLocked(rec)
	}
}
