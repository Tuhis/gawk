package roomsrv

import (
	"errors"
	"strconv"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 (docs/103): a participant's report, resolved on the room's home pod
// (D6), and the operator's Remove (D15).
//
// Nothing here logs the reporter's or the target's address: the address
// goes into the queue record and nowhere else (a source-walk test in the
// transport package covers this file).

// ErrStaleEpoch is the admin participant routes' 409: the room has moved
// home since the epoch the caller holds, and participant IDs were re-issued.
var ErrStaleEpoch = errors.New("roomsrv: stale room epoch")

// report is RoomCommandReport (docs/103 D4, D6): resolve the target now,
// while the room knows who owns what, queue the record, and ack.
func (p *Participant) report(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	q := r.opts.Reports
	if q == nil {
		p.reject(cmd.Kind, wire.RoomRejectUnsupported, "this server does not take reports")
		return
	}
	if p.share != nil {
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "not from the desktop app")
		return
	}
	epoch, _ := r.store.Epoch(rm.code)

	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	if p.reportSess == nil {
		p.reportSess = q.NewSession()
	}
	sess := p.reportSess
	rec, key, drop := r.resolveReportLocked(rm, p, cmd)
	rec.RoomEpoch = epoch
	addr := p.grants.RemoteAddr
	// The ack goes out whatever happens next (D5): the reporter learns
	// nothing about limits or duplicates.
	r.sendToLocked(rm, p, wire.RoomEvent{Kind: wire.RoomEventReportAck, ReportID: cmd.ReportID})
	r.mu.Unlock()

	if drop != "" {
		q.Drop(drop)
		return
	}
	sess.Submit(addr, key, rec)
}

// resolveReportLocked turns a report command into a queue record and its
// one-per-target key, or names why it is dropped.
func (r *Registry) resolveReportLocked(rm *room, from *Participant, cmd wire.RoomCommand) (adminapi.ReportRecord, string, string) {
	rec := adminapi.ReportRecord{
		Category:         wire.ReportCategoryName(cmd.Report.Category),
		Note:             cmd.Report.Note,
		RoomCode:         rm.code,
		ReporterNickname: from.nick,
	}
	t := cmd.ReportTarget
	switch t.Kind {
	case wire.ReportTargetPerson:
		target := rm.participants[t.ParticipantID]
		if target == nil {
			return rec, "", reports.DropUnknown
		}
		if target == from {
			return rec, "", reports.DropSelf
		}
		rec.TargetKind = adminapi.ReportTargetPerson
		r.describePersonLocked(rm, target, &rec)
		return rec, "person:" + strconv.Itoa(int(target.id)), ""
	case wire.ReportTargetStream:
		id := t.BroadcastID
		owner, known := r.ownerOfLocked(rm, id)
		if !known {
			return rec, "", reports.DropUnknown
		}
		if owner != nil && owner == from {
			return rec, "", reports.DropSelf
		}
		rec.TargetKind = adminapi.ReportTargetStream
		if owner != nil {
			r.describePersonLocked(rm, owner, &rec)
			// The reported stream first: it is what the reporter saw.
			rec.BroadcastIDs = prependUnique(id, rec.BroadcastIDs)
		} else {
			rec.BroadcastIDs = []string{id}
			if a := rm.find(id); a != nil {
				rec.TargetNickname = a.label
			}
		}
		return rec, "stream:" + id, ""
	case wire.ReportTargetVoiceUser:
		rec.TargetKind = adminapi.ReportTargetVoiceUser
		rec.VoiceSession = t.VoiceSession
		rec.VoiceName = t.VoiceName
		if vr := rm.voice; vr != nil {
			for _, u := range vr.users {
				if u.Session == t.VoiceSession {
					rec.VoiceName = wire.TruncateVoiceName(u.Name)
					rec.VoiceLive = true
					break
				}
			}
			for pid, vs := range vr.sessions {
				if vs.mumble == t.VoiceSession && vs.mumble != 0 {
					// A gawk participant in voice: report the person.
					if target := rm.participants[pid]; target != nil {
						if target == from {
							return rec, "", reports.DropSelf
						}
						rec.TargetKind = adminapi.ReportTargetPerson
						rec.VoiceSession, rec.VoiceName = 0, ""
						r.describePersonLocked(rm, target, &rec)
						return rec, "person:" + strconv.Itoa(int(pid)), ""
					}
				}
			}
		}
		return rec, "voice:" + strconv.FormatUint(uint64(t.VoiceSession), 10), ""
	}
	return rec, "", reports.DropUnknown
}

// describePersonLocked fills in what the room knows about a participant:
// the nickname as shown, their streams and camera, and whether they are in
// voice. Never their address (OD7).
func (r *Registry) describePersonLocked(rm *room, target *Participant, rec *adminapi.ReportRecord) {
	rec.ParticipantID = int(target.id)
	rec.TargetNickname = target.nick
	for _, a := range rm.attachments {
		if a.ownerPID == target.id {
			rec.BroadcastIDs = append(rec.BroadcastIDs, a.id)
		}
	}
	if rm.cam != nil {
		if e := rm.cam.entries[target.id]; e != nil && e.id != "" {
			rec.BroadcastIDs = append(rec.BroadcastIDs, e.id)
		}
	}
	if vr := rm.voice; vr != nil {
		if vs := vr.sessions[target.id]; vs != nil && vs.joined {
			rec.VoiceLive = true
		}
	}
}

// ownerOfLocked finds who a broadcast in the room belongs to: an
// attachment's owner, or a camera's. known is false when the broadcast is
// neither attached nor a camera here.
func (r *Registry) ownerOfLocked(rm *room, id string) (owner *Participant, known bool) {
	if a := rm.find(id); a != nil {
		return rm.participants[a.ownerPID], true
	}
	if rm.cam != nil {
		for pid, e := range rm.cam.entries {
			if e.id == id {
				return rm.participants[pid], true
			}
		}
	}
	return nil, false
}

func prependUnique(id string, ids []string) []string {
	out := []string{id}
	for _, x := range ids {
		if x != id {
			out = append(out, x)
		}
	}
	return out
}

// AdminParticipant reads one participant for the operator (docs/103 D15):
// the address Remove and ban writes into an IP Ban, and the nickname. It
// returns ErrNotFound when this pod is not the room's home or the
// participant is gone, and ErrStaleEpoch when epoch is not the room's.
func (r *Registry) AdminParticipant(code string, epoch uint64, pid uint16) (adminapi.RoomParticipantAddress, error) {
	rm, err := r.adminRoom(code, epoch)
	if err != nil {
		return adminapi.RoomParticipantAddress{}, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	p := rm.participants[pid]
	if rm.ended || p == nil {
		return adminapi.RoomParticipantAddress{}, ErrNotFound
	}
	out := adminapi.RoomParticipantAddress{
		Schema: adminapi.SchemaRoomParticipantAddress, Code: rm.code, Epoch: epoch, ID: int(pid), Nickname: p.nick,
	}
	if a := p.grants.RemoteAddr; a.IsValid() {
		out.RemoteIP = a.Unmap().String()
	}
	return out, nil
}

// AdminRemove removes a participant on the operator's word (docs/103 D15),
// as a keeper's Remove does: their session, camera and voice end, their
// streams leave the stage, and in a room that asks their pass is revoked.
// Same errors as AdminParticipant.
func (r *Registry) AdminRemove(code string, epoch uint64, pid uint16) error {
	rm, err := r.adminRoom(code, epoch)
	if err != nil {
		return err
	}
	r.mu.Lock()
	target := rm.participants[pid]
	if rm.ended || target == nil {
		r.mu.Unlock()
		return ErrNotFound
	}
	asks := r.asksLocked(rm)
	if asks && !target.hasPass {
		_, id := r.mintPassLocked(rm)
		target.passID, target.hasPass = id, true
	}
	passID, passEpoch := target.passID, rm.ask.epoch
	r.mu.Unlock()
	if asks {
		if err := r.revokePass(rm, passEpoch, passID); err != nil {
			return err
		}
	}
	r.mu.Lock()
	if rm.ended || rm.participants[pid] != target {
		r.mu.Unlock()
		return ErrNotFound
	}
	r.removeParticipantLocked(rm, target, passEpoch, passID, asks)
	r.log.Info("room participant removed by the operator", "room_key", r.opts.Obfuscate(rm.code), "participant", pid)
	return nil
}

// adminRoom resolves code to a room this pod homes at epoch.
func (r *Registry) adminRoom(code string, epoch uint64) (*room, error) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return nil, ErrNotFound
	}
	r.mu.Lock()
	rm := r.rooms[norm]
	r.mu.Unlock()
	if rm == nil {
		return nil, ErrNotFound
	}
	if cur, ok := r.store.Epoch(norm); !ok || cur != epoch {
		return nil, ErrStaleEpoch
	}
	return rm, nil
}
