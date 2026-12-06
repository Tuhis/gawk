package roomsrv

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/voice"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Room cameras (R89, docs/93 CM2): the home pod's half. As with voice, the
// home is the authority (docs/80 D2): it decides who may publish a camera
// and who may watch one, and it owns the camera roster.
//
// A room HAS CAMERAS while this relay runs with -room-cameras and the room
// was created with them (D25): a dynamic room minted with ?cameras=1, a
// static room whose CR or rooms-file entry says so. Only then is rm.cam
// non-nil, and nothing in this file runs for any other room: no capability
// bit, no camera record, and the camera commands are the
// RoomRejectUnsupported every relay before R89 answered.
//
// Per room the registry keeps:
//
//   - the outstanding publish tickets, by nonce. A ticket holds one of the
//     room's camera slots from CameraStart until it is attached, superseded
//     or expired (D8).
//   - the camera roster: one entry per participant, the broadcast it
//     publishes and whether its publisher is live.
//   - who was sent a view ticket, so their viewer sessions can be closed and
//     their tickets refused when they go (D22).
//   - who had a camera ended by an operator; they get no new one in this
//     room session.
//
// The network halves are internal/transport's: verifying a ticket on the pod
// a browser dialled, the pod-to-pod calls, closing viewer sessions. This
// file reaches them through three hooks (Options.CameraConfirm, OnCameraEnd,
// OnCameraRevoked) and never does I/O under r.mu: what a decision causes is
// collected under the lock in cameraEffects and run after it.

// Camera defaults (docs/93 D6, D7, D8, D22).
const (
	DefaultMaxRoomCameras       = 8
	DefaultCameraPublishTTL     = 30 * time.Second
	DefaultCameraViewTTL        = 60 * time.Second
	DefaultCameraPublisherGrace = 10 * time.Second
	// cameraUnknownSettle is how long after its attach a camera may be
	// unknown to the broadcast source without being taken for gone: in
	// cluster mode the home learns of a camera on another pod from the
	// Lease cache, which can trail the attach.
	cameraUnknownSettle = 5 * time.Second
	// cameraConfirmTimeout bounds the holding pod's answer to a CameraAttach.
	cameraConfirmTimeout = 5 * time.Second
)

// CameraOptions configures room cameras; the zero value is the off-path.
// Enabled and MaxPerRoom cross from the config through roomOptions
// (TestRoomOptionsCarryAllKnobs); the durations are test seams and default
// to the constants above.
type CameraOptions struct {
	// Enabled is -room-cameras.
	Enabled bool
	// MaxPerRoom is -max-room-cameras: cameras on and cameras starting.
	MaxPerRoom int
	// PublishTicketTTL, ViewTicketTTL and PublisherGrace override the
	// defaults.
	PublishTicketTTL time.Duration
	ViewTicketTTL    time.Duration
	PublisherGrace   time.Duration
}

// Sentinel errors of ConsumeCameraTicket beyond the ticket's own
// (ErrCameraBadTicket, ErrCameraTicketExpired). The transport refuses the
// publish for every one of them.
var (
	// ErrCameraOff: the room has no cameras, or is not homed here.
	ErrCameraOff = errors.New("roomsrv: room has no cameras")
	// ErrCameraEpoch: the ticket was minted by an earlier home of the room.
	ErrCameraEpoch = errors.New("roomsrv: camera ticket from another home epoch")
	// ErrCameraReplay: the nonce was already consumed, superseded by a newer
	// CameraStart, or never issued.
	ErrCameraReplay = errors.New("roomsrv: camera ticket already used or superseded")
)

// CameraRef names one camera publish to the pod that holds it: by the nonce
// of the ticket it was published with, and by its broadcast ID once the home
// knows it (after CameraAttach). Addr is the holding pod's internal address
// as it gave it when the nonce was consumed; empty means this pod.
type CameraRef struct {
	Code        string
	Nonce       [wire.CameraNonceSize]byte
	BroadcastID string
	Addr        string
}

// cameraRevocationLinger is the least time a revocation stays in force from
// the moment it is made, whatever the revoked tickets' own expiry. Pods that
// are not the room's home close sessions only for an unexpired entry, and
// open sessions are not re-checked when their ticket lapses, so an entry
// that was already expired when written would close nothing. It covers the
// Room CR write, the informers' delivery and clock skew between pods.
const cameraRevocationLinger = 30 * time.Second

// CameraRevocation tells every pod to close the camera viewer sessions a
// participant opened and to refuse their view tickets until Until (D22).
// Participant 0 means everyone in the room: the room ended, moved, or had
// its cameras turned off.
type CameraRevocation struct {
	Code        string
	Epoch       uint64
	Participant uint16
	Until       time.Time
}

// cameraRoom is the camera state of a room that has cameras.
type cameraRoom struct {
	// epoch is the home epoch the room's tickets were minted under, valid
	// once haveEpoch is set (the first ticket). It cannot change while this
	// pod holds the room: losing the lease ends the local copy.
	epoch     uint64
	haveEpoch bool
	tickets   map[[wire.CameraNonceSize]byte]*cameraTicket
	entries   map[uint16]*cameraEntry
	// barred are participants whose camera an operator ended; they get no
	// new ticket in this room session (§5.2 step 7).
	barred map[uint16]bool
	// viewers maps a participant to the expiry of the last view ticket they
	// were sent.
	viewers map[uint16]time.Time
	// lastRoster is the last pushed roster (encoded at seq 0).
	lastRoster []byte
}

type cameraTicket struct {
	pid    uint16
	nonce  [wire.CameraNonceSize]byte
	expiry time.Time
	// consumed is set when a pod's /publish spent the nonce; addr is that
	// pod. A consumed, unattached ticket has a broadcast behind it.
	consumed bool
	addr     string
	timer    *time.Timer
}

type cameraEntry struct {
	pid        uint16
	id         string
	nonce      [wire.CameraNonceSize]byte
	addr       string
	live       bool
	attachedAt time.Time
	// grace runs while the publisher is away (D6); nil while live.
	grace *time.Timer
}

func (e *cameraEntry) ref(code string) CameraRef {
	return CameraRef{Code: code, Nonce: e.nonce, BroadcastID: e.id, Addr: e.addr}
}

// cameraEffects is what a decision under r.mu asks of the transport.
type cameraEffects struct {
	ends []CameraRef
	revs []CameraRevocation
}

func (fx *cameraEffects) add(o cameraEffects) {
	fx.ends = append(fx.ends, o.ends...)
	fx.revs = append(fx.revs, o.revs...)
}

// runCameraEffects runs fx outside r.mu.
func (r *Registry) runCameraEffects(fx cameraEffects) {
	if r.opts.OnCameraEnd != nil {
		for _, e := range fx.ends {
			r.opts.OnCameraEnd(e)
		}
	}
	if r.opts.OnCameraRevoked != nil {
		for _, v := range fx.revs {
			r.opts.OnCameraRevoked(v)
		}
	}
}

func newCameraRoom() *cameraRoom {
	return &cameraRoom{
		tickets: make(map[[wire.CameraNonceSize]byte]*cameraTicket),
		entries: make(map[uint16]*cameraEntry),
		barred:  make(map[uint16]bool),
		viewers: make(map[uint16]time.Time),
	}
}

// slots counts the room's camera slots in use: one per participant with a
// camera on or a ticket outstanding (D8).
func (c *cameraRoom) slots() int {
	n := len(c.entries)
	seen := make(map[uint16]bool, len(c.tickets))
	for _, t := range c.tickets {
		if c.entries[t.pid] == nil && !seen[t.pid] {
			seen[t.pid] = true
			n++
		}
	}
	return n
}

// applyCamerasLocked makes rm's camera state match the room's setting
// (docs/93 D25): want is what the room was created or configured with, and
// it takes effect only with -room-cameras. A room gaining or losing cameras
// sends every participant a fresh RoomState, since the caps byte is the only
// place a client learns either. Losing them ends every camera, forgets every
// publish ticket and revokes every view ticket (§5.2 step 0).
func (r *Registry) applyCamerasLocked(rm *room, want bool) cameraEffects {
	rm.cameras = want
	on := r.opts.Cameras.Enabled && want
	switch {
	case rm.cam == nil && on:
		rm.cam = newCameraRoom()
		// What resendStatesLocked is about to send everyone is the
		// baseline: the next push goes out only for a change from it.
		rm.cam.lastRoster = r.cameraRosterRecordLocked(rm, 0)
		r.resendStatesLocked(rm)
	case rm.cam != nil && !on:
		fx := r.closeCamerasLocked(rm)
		r.resendStatesLocked(rm)
		return fx
	}
	return cameraEffects{}
}

// closeCamerasLocked drops rm's camera state: every camera is ended, every
// ticket forgotten (the broadcast behind a consumed one is ended), and
// everyone's view tickets are revoked. Called when the room ends, moves or
// has its cameras turned off.
func (r *Registry) closeCamerasLocked(rm *room) cameraEffects {
	cam := rm.cam
	if cam == nil {
		return cameraEffects{}
	}
	var fx cameraEffects
	for _, e := range cam.entries {
		if e.grace != nil {
			e.grace.Stop()
		}
		delete(r.cameraByID, e.id)
		fx.ends = append(fx.ends, e.ref(rm.code))
	}
	for _, t := range cam.tickets {
		t.timer.Stop()
		if t.consumed {
			fx.ends = append(fx.ends, CameraRef{Code: rm.code, Nonce: t.nonce, Addr: t.addr})
		}
	}
	if len(cam.viewers) > 0 && cam.haveEpoch {
		until := r.opts.Now().Add(cameraRevocationLinger)
		for _, exp := range cam.viewers {
			if exp.After(until) {
				until = exp
			}
		}
		fx.revs = append(fx.revs, CameraRevocation{Code: rm.code, Epoch: cam.epoch, Until: until})
	}
	rm.cam = nil
	return fx
}

// cameraParticipantGoneLocked is the camera half of a participant's control
// session ending, for whatever reason (D6): their camera ends, their
// outstanding ticket is forgotten, and their view tickets are revoked.
func (r *Registry) cameraParticipantGoneLocked(rm *room, pid uint16) cameraEffects {
	cam := rm.cam
	if cam == nil {
		return cameraEffects{}
	}
	fx := r.dropCameraTicketsLocked(rm, pid)
	if e := r.removeCameraEntryLocked(rm, pid); e != nil {
		fx.ends = append(fx.ends, e.ref(rm.code))
	}
	delete(cam.barred, pid)
	if exp, ok := cam.viewers[pid]; ok {
		delete(cam.viewers, pid)
		// Never earlier than the linger: the other pods act on an entry
		// only while it is unexpired, and a viewer whose last ticket has
		// already lapsed may still hold open sessions there.
		if floor := r.opts.Now().Add(cameraRevocationLinger); exp.Before(floor) {
			exp = floor
		}
		fx.revs = append(fx.revs, CameraRevocation{Code: rm.code, Epoch: cam.epoch, Participant: pid, Until: exp})
	}
	return fx
}

// dropCameraTicketsLocked forgets pid's outstanding publish tickets. One
// whose nonce a pod already consumed has an unattached broadcast behind it,
// which is ended.
func (r *Registry) dropCameraTicketsLocked(rm *room, pid uint16) cameraEffects {
	var fx cameraEffects
	for nonce, t := range rm.cam.tickets {
		if t.pid != pid {
			continue
		}
		t.timer.Stop()
		delete(rm.cam.tickets, nonce)
		if t.consumed {
			fx.ends = append(fx.ends, CameraRef{Code: rm.code, Nonce: t.nonce, Addr: t.addr})
		}
	}
	return fx
}

// removeCameraEntryLocked takes pid's camera off the roster and returns it,
// nil when there is none. The caller pushes the roster and ends the
// broadcast.
func (r *Registry) removeCameraEntryLocked(rm *room, pid uint16) *cameraEntry {
	e := rm.cam.entries[pid]
	if e == nil {
		return nil
	}
	if e.grace != nil {
		e.grace.Stop()
	}
	delete(rm.cam.entries, pid)
	delete(r.cameraByID, e.id)
	return e
}

// --- the camera roster (D2, D4) -------------------------------------------

// cameraRosterEventLocked builds the snapshot: the cameras, by participant
// ID, and who owns each attached stream. An attachment nobody in the room
// owns (a mint's first broadcast before its session joins, an adopted
// room's, a party wall tile) is left out.
func (r *Registry) cameraRosterEventLocked(rm *room, seq uint32) wire.RoomEvent {
	ev := wire.RoomEvent{Seq: seq, Kind: wire.RoomEventCameraRosterUpdated}
	pids := make([]int, 0, len(rm.cam.entries))
	for pid := range rm.cam.entries {
		pids = append(pids, int(pid))
	}
	sort.Ints(pids)
	for _, pid := range pids {
		e := rm.cam.entries[uint16(pid)]
		ev.Cameras = append(ev.Cameras, wire.RoomCamera{ParticipantID: e.pid, BroadcastID: e.id, Live: e.live})
	}
	for _, a := range rm.attachments {
		if a.ownerPID == 0 || rm.participants[a.ownerPID] == nil || len(ev.StreamOwners) == wire.MaxRoomStreamOwners {
			continue
		}
		ev.StreamOwners = append(ev.StreamOwners, wire.RoomStreamOwner{BroadcastID: a.id, ParticipantID: a.ownerPID})
	}
	return ev
}

func (r *Registry) cameraRosterRecordLocked(rm *room, seq uint32) []byte {
	rec, err := wire.AppendRoomEvent(nil, r.cameraRosterEventLocked(rm, seq))
	if err != nil {
		r.log.Error("camera roster encode failed", "err", err)
		return nil
	}
	return frame(rec)
}

// sendCameraRosterToLocked sends p the roster, out of sequence, right after
// every RoomState p gets: only when p asked for cameras and the room has
// them.
func (r *Registry) sendCameraRosterToLocked(rm *room, p *Participant) {
	if !p.wantCamera || rm.cam == nil {
		return
	}
	if rec := r.cameraRosterRecordLocked(rm, rm.seq); rec != nil {
		p.enqueueLocked(rec)
	}
}

// pushCameraRosterLocked sends the roster to every participant that asked
// for cameras, unless neither list changed since the last push. It is
// called after every sequenced room event, so a change to the stream owners
// (an attach, a detach, an owner leaving) is pushed too.
func (r *Registry) pushCameraRosterLocked(rm *room) {
	if rm.cam == nil || rm.ended {
		return
	}
	key := r.cameraRosterRecordLocked(rm, 0)
	if key == nil || bytes.Equal(key, rm.cam.lastRoster) {
		return
	}
	rm.cam.lastRoster = key
	rec := r.cameraRosterRecordLocked(rm, rm.seq)
	for _, p := range rm.participants {
		if p.wantCamera {
			p.enqueueLocked(rec)
		}
	}
}

// --- commands ---------------------------------------------------------------

func (r *Registry) cameraOpts() CameraOptions { return r.opts.Cameras }

// cameraKey is the fleet's camera ticket key, nil until the transport has
// installed its tokens.
func (r *Registry) cameraKeyLocked() []byte {
	if r.tokens == nil {
		return nil
	}
	return r.tokens.CameraKey()
}

// cameraStart answers CameraStart (docs/93 §5.2 step 1) with a publish
// ticket, addressed to the caller alone and out of sequence, or with a
// CommandRejected: Unsupported in a room without cameras or for a session
// that did not ask for them, Forbidden without the attach grant (D24) or
// after an operator ended the caller's camera, Limit at -max-room-cameras,
// Unavailable while this pod cannot name its epoch.
//
// A participant holds at most one slot. Starting again supersedes their own
// outstanding ticket and is allowed over their own roster entry, live or
// not, so it works in a room at the cap.
func (p *Participant) cameraStart() {
	r, rm := p.reg, p.room
	const cmd = wire.RoomCommandCameraStart
	epoch, haveEpoch := r.epochFor(rm.code)
	nonce, nonceErr := voice.NewNonce()
	var fx cameraEffects
	defer func() { r.runCameraEffects(fx) }()
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	cam := rm.cam
	var (
		reason uint8
		msg    string
	)
	switch {
	case cam == nil || !p.wantCamera:
		reason, msg = wire.RoomRejectUnsupported, "this room has no cameras"
	case !p.grants.AttachOK || rm.pop != "":
		reason, msg = wire.RoomRejectForbidden, "attach key required"
	case cam.barred[p.id]:
		reason, msg = wire.RoomRejectForbidden, "your camera was ended by an operator"
	}
	if reason == 0 {
		// The caller's own outstanding ticket goes first, so its slot is
		// free for the check below.
		fx = r.dropCameraTicketsLocked(rm, p.id)
		switch {
		case cam.entries[p.id] == nil && cam.slots() >= r.cameraOpts().MaxPerRoom:
			reason, msg = wire.RoomRejectLimit, "the room has no free camera slot"
		case !haveEpoch || nonceErr != nil:
			reason, msg = wire.RoomRejectUnavailable, "cameras are unavailable right now"
		}
	}
	if reason != 0 {
		r.mu.Unlock()
		// Logged, as the ticket below is: a camera that never reached a
		// publish leaves its only relay-side trace here.
		r.log.Info("camera start refused", "room_key", r.opts.Obfuscate(rm.code), "participant", p.id,
			"reason", rejectReasonName(reason))
		p.reject(cmd, reason, msg)
		return
	}
	now := r.opts.Now()
	expiry := now.Add(r.cameraOpts().PublishTicketTTL)
	ticket, err := MintCameraTicket(r.cameraKeyLocked(), CameraTicket{
		Kind: CameraTicketPublish, Code: rm.code, Participant: p.id, Nonce: nonce, Epoch: epoch, Expiry: expiry,
	})
	var rec []byte
	if err == nil {
		rec, err = wire.AppendRoomEvent(nil, wire.RoomEvent{Seq: rm.seq, Kind: wire.RoomEventCameraTicket, CameraNonce: nonce[:], CameraTicket: ticket})
	}
	if err != nil {
		r.mu.Unlock()
		r.log.Error("camera ticket mint failed", "room_key", r.opts.Obfuscate(rm.code), "err", err)
		p.reject(cmd, wire.RoomRejectUnavailable, "cameras are unavailable right now")
		return
	}
	cam.epoch, cam.haveEpoch = epoch, true
	t := &cameraTicket{pid: p.id, nonce: nonce, expiry: expiry}
	t.timer = r.opts.AfterFunc(r.cameraOpts().PublishTicketTTL, func() { r.cameraTicketExpired(rm, t) })
	cam.tickets[nonce] = t
	p.enqueueLocked(frame(rec))
	r.mu.Unlock()
	r.log.Info("camera ticket issued", "room_key", r.opts.Obfuscate(rm.code), "participant", p.id)
}

// rejectReasonName names a CommandRejected reason for the logs.
func rejectReasonName(reason uint8) string {
	switch reason {
	case wire.RoomRejectLimit:
		return "limit"
	case wire.RoomRejectBadProof:
		return "bad-proof"
	case wire.RoomRejectNotFound:
		return "not-found"
	case wire.RoomRejectForbidden:
		return "forbidden"
	case wire.RoomRejectAlreadyAttached:
		return "already-attached"
	case wire.RoomRejectUnsupported:
		return "unsupported"
	case wire.RoomRejectUnavailable:
		return "unavailable"
	}
	return fmt.Sprintf("0x%02x", reason)
}

// cameraTicketExpired releases an unattached ticket's slot at its expiry.
// The pod holding a broadcast published with it ends that broadcast by
// itself at the same moment (it was never told the camera attached); the
// instruction sent here is the second line.
func (r *Registry) cameraTicketExpired(rm *room, t *cameraTicket) {
	var fx cameraEffects
	r.mu.Lock()
	if cam := rm.cam; cam != nil && cam.tickets[t.nonce] == t {
		delete(cam.tickets, t.nonce)
		if t.consumed {
			fx.ends = append(fx.ends, CameraRef{Code: rm.code, Nonce: t.nonce, Addr: t.addr})
		}
	}
	r.mu.Unlock()
	r.runCameraEffects(fx)
}

// ConsumeCameraTicket is /publish?camera='s single-use check, on the room's
// home pod (docs/93 D7, §5.2 step 2): the ticket's MAC, kind and expiry, the
// epoch, the room still having cameras, and the nonce being one this home
// issued, has not consumed and has not superseded. Only then is the nonce
// spent and addr recorded as the pod that will hold the broadcast. Each
// failure is its own sentinel; the transport refuses the publish for all.
func (r *Registry) ConsumeCameraTicket(raw []byte, addr string) (CameraTicket, error) {
	r.mu.Lock()
	key := r.cameraKeyLocked()
	r.mu.Unlock()
	now := r.opts.Now()
	t, err := VerifyCameraTicket(key, raw, CameraTicketPublish, now)
	if err != nil {
		return t, err
	}
	if epoch, ok := r.epochFor(t.Code); !ok || epoch != t.Epoch {
		return t, ErrCameraEpoch
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[t.Code]
	if !ok || rm.ended || rm.cam == nil {
		return t, ErrCameraOff
	}
	held := rm.cam.tickets[t.Nonce]
	if held == nil || held.pid != t.Participant || held.consumed {
		return t, ErrCameraReplay
	}
	held.consumed, held.addr = true, addr
	return t, nil
}

// cameraAttach answers CameraAttach (docs/93 §5.2 step 3). The nonce must be
// the caller's own consumed, unsuperseded ticket (Forbidden otherwise), the
// resume token must match the broadcast (BadProof), and the pod that spent
// the nonce must confirm that it published exactly this broadcast with it
// (NotFound when it did not, Unavailable when it cannot be asked). Then the
// caller's entry is added, or replaced: the roster naming the new broadcast
// is pushed before the old one is ended, so a viewer has the new ID when the
// old session closes.
func (p *Participant) cameraAttach(cmd wire.RoomCommand) {
	r, rm := p.reg, p.room
	id, err := broadcastid.Normalize(cmd.BroadcastID)
	if err != nil {
		p.reject(cmd.Kind, wire.RoomRejectNotFound, "invalid broadcast id")
		return
	}
	var nonce [wire.CameraNonceSize]byte
	copy(nonce[:], cmd.CameraNonce)
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	cam := rm.cam
	if cam == nil || !p.wantCamera {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectUnsupported, "this room has no cameras")
		return
	}
	t := cam.tickets[nonce]
	if len(cmd.CameraNonce) != wire.CameraNonceSize || t == nil || t.pid != p.id || !t.consumed {
		r.mu.Unlock()
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "camera ticket is not valid")
		return
	}
	tokens := r.tokens
	ref := CameraRef{Code: rm.code, Nonce: nonce, BroadcastID: id, Addr: t.addr}
	r.mu.Unlock()
	if tokens == nil || !tokens.VerifyResume(id, cmd.ResumeToken) {
		p.reject(cmd.Kind, wire.RoomRejectBadProof, "resume token does not match")
		return
	}
	if r.opts.CameraConfirm != nil {
		ctx, cancel := context.WithTimeout(context.Background(), cameraConfirmTimeout)
		err := r.opts.CameraConfirm(ctx, ref)
		cancel()
		switch {
		case errors.Is(err, ErrNotFound):
			p.reject(cmd.Kind, wire.RoomRejectNotFound, "camera broadcast not found")
			return
		case err != nil:
			r.log.Warn("camera attach could not be confirmed", "room_key", r.opts.Obfuscate(rm.code), "err", err)
			p.reject(cmd.Kind, wire.RoomRejectUnavailable, "cameras are unavailable right now")
			return
		}
	}
	var fx cameraEffects
	r.mu.Lock()
	// The lock was free during the confirm: the room may have ended or lost
	// its cameras, the ticket may have been superseded or expired, the
	// participant may have gone. The holding pod believes the camera is
	// attached, so it is told to end it.
	if rm.ended || rm.cam != cam || cam.tickets[nonce] != t || rm.participants[p.id] != p {
		r.mu.Unlock()
		r.runCameraEffects(cameraEffects{ends: []CameraRef{ref}})
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "camera ticket is not valid")
		return
	}
	t.timer.Stop()
	delete(cam.tickets, nonce)
	if old := r.removeCameraEntryLocked(rm, p.id); old != nil && old.id != id {
		fx.ends = append(fx.ends, old.ref(rm.code))
	}
	cam.entries[p.id] = &cameraEntry{pid: p.id, id: id, nonce: nonce, addr: ref.Addr, live: true, attachedAt: r.opts.Now()}
	r.cameraByID[id] = cameraOwner{code: rm.code, pid: p.id}
	r.pushCameraRosterLocked(rm)
	r.mu.Unlock()
	r.log.Info("camera attached", "room_key", r.opts.Obfuscate(rm.code), "broadcast_key", r.opts.Obfuscate(id), "participant", p.id, "replaced", len(fx.ends) > 0)
	r.runCameraEffects(fx)
}

// cameraStop answers CameraStop: the caller's camera leaves the roster and
// its broadcast is ended (the client has usually closed its publisher with
// 4014 already), and an outstanding ticket of theirs is forgotten. Nothing
// to stop is not an error.
func (p *Participant) cameraStop() {
	r, rm := p.reg, p.room
	var fx cameraEffects
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	if rm.cam == nil || !p.wantCamera {
		r.mu.Unlock()
		p.reject(wire.RoomCommandCameraStop, wire.RoomRejectUnsupported, "this room has no cameras")
		return
	}
	fx = r.dropCameraTicketsLocked(rm, p.id)
	if e := r.removeCameraEntryLocked(rm, p.id); e != nil {
		fx.ends = append(fx.ends, e.ref(rm.code))
		r.pushCameraRosterLocked(rm)
	}
	r.mu.Unlock()
	r.runCameraEffects(fx)
}

// cameraWatch answers CameraWatch (docs/93 §5.2 step 4) with a view ticket
// for the room, out of sequence: any participant that asked for cameras may
// have one, with a camera of their own or not.
func (p *Participant) cameraWatch() {
	r, rm := p.reg, p.room
	const cmd = wire.RoomCommandCameraWatch
	epoch, haveEpoch := r.epochFor(rm.code)
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	cam := rm.cam
	var (
		reason uint8
		msg    string
	)
	switch {
	case cam == nil || !p.wantCamera:
		reason, msg = wire.RoomRejectUnsupported, "this room has no cameras"
	case !haveEpoch:
		reason, msg = wire.RoomRejectUnavailable, "cameras are unavailable right now"
	}
	if reason != 0 {
		r.mu.Unlock()
		p.reject(cmd, reason, msg)
		return
	}
	ttl := r.cameraOpts().ViewTicketTTL
	expiry := r.opts.Now().Add(ttl)
	ticket, err := MintCameraTicket(r.cameraKeyLocked(), CameraTicket{
		Kind: CameraTicketView, Code: rm.code, Participant: p.id, Epoch: epoch, Expiry: expiry,
	})
	var rec []byte
	if err == nil {
		rec, err = wire.AppendRoomEvent(nil, wire.RoomEvent{Seq: rm.seq, Kind: wire.RoomEventCameraViewTicket,
			CameraViewTTLMillis: uint32(ttl / time.Millisecond), CameraViewTicket: ticket})
	}
	if err != nil {
		r.mu.Unlock()
		r.log.Error("camera view ticket mint failed", "room_key", r.opts.Obfuscate(rm.code), "err", err)
		p.reject(cmd, wire.RoomRejectUnavailable, "cameras are unavailable right now")
		return
	}
	cam.epoch, cam.haveEpoch = epoch, true
	cam.viewers[p.id] = expiry
	p.enqueueLocked(frame(rec))
	r.mu.Unlock()
}

// --- what the transport asks ------------------------------------------------

// CameraViewer reports whether a view ticket's holder may open a camera
// viewer session right now, on the room's home pod: the room still has
// cameras, the ticket is from this home's epoch, and the participant it
// names is still in the room and was sent a view ticket. The home needs no
// deny-list: it knows who is in the room.
func (r *Registry) CameraViewer(t CameraTicket) bool {
	if epoch, ok := r.epochFor(t.Code); !ok || epoch != t.Epoch {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[t.Code]
	if !ok || rm.ended || rm.cam == nil || rm.participants[t.Participant] == nil {
		return false
	}
	_, issued := rm.cam.viewers[t.Participant]
	return issued
}

// CameraRoomOpen reports whether this registry homes code at epoch with its
// cameras on: what CameraViewer checks before it asks about the ticket's
// participant. False there means the refusal is the room's, not the
// participant's (the transport's close code tells the two apart).
func (r *Registry) CameraRoomOpen(code string, epoch uint64) bool {
	if e, ok := r.epochFor(code); !ok || e != epoch {
		return false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[code]
	return ok && !rm.ended && rm.cam != nil
}

// HomesRoom reports whether this registry holds the room: the pod that
// answers CameraViewer and ConsumeCameraTicket itself.
func (r *Registry) HomesRoom(code string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[code]
	return ok && !rm.ended
}

// --- the camera's publisher (D6, §5.2 step 7) -------------------------------

// cameraOwner is whose camera a broadcast is.
type cameraOwner struct {
	code string
	pid  uint16
}

// cameraEntryLocked finds the roster entry of broadcast id, nil when it is
// no camera of a room this pod homes.
func (r *Registry) cameraEntryLocked(id string) (*room, *cameraEntry) {
	own, ok := r.cameraByID[id]
	if !ok {
		return nil, nil
	}
	rm := r.rooms[own.code]
	if rm == nil || rm.ended || rm.cam == nil {
		return nil, nil
	}
	e := rm.cam.entries[own.pid]
	if e == nil || e.id != id {
		return nil, nil
	}
	return rm, e
}

// setCameraLive flips a camera between live and its publisher grace. A
// camera whose publisher dropped stays on the roster, not live, for the
// grace; its owner may start over it (cameraStart), and with no new attach
// the entry is removed and the broadcast ended when the grace expires.
// Coming back live cancels the grace: the source's "not live" also covers a
// publisher that is connected but silent.
func (r *Registry) setCameraLive(id string, live bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, e := r.cameraEntryLocked(id)
	if e == nil || e.live == live {
		return
	}
	e.live = live
	if e.grace != nil {
		e.grace.Stop()
		e.grace = nil
	}
	if !live {
		e.grace = r.opts.AfterFunc(r.cameraOpts().PublisherGrace, func() { r.cameraGraceExpired(rm, e) })
	}
	r.pushCameraRosterLocked(rm)
}

func (r *Registry) cameraGraceExpired(rm *room, e *cameraEntry) {
	var fx cameraEffects
	r.mu.Lock()
	if cam := rm.cam; cam != nil && !rm.ended && cam.entries[e.pid] == e && !e.live {
		r.removeCameraEntryLocked(rm, e.pid)
		fx.ends = append(fx.ends, e.ref(rm.code))
		r.pushCameraRosterLocked(rm)
	}
	r.mu.Unlock()
	r.runCameraEffects(fx)
}

// cameraGone removes the roster entry of a camera whose broadcast no longer
// exists: its publisher closed with 4014, or the hub was removed for any
// other reason. barred marks an operator's kill (CameraTerminated).
func (r *Registry) cameraGone(id string, barred bool) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, e := r.cameraEntryLocked(id)
	if e == nil {
		return false
	}
	r.removeCameraEntryLocked(rm, e.pid)
	if barred {
		rm.cam.barred[e.pid] = true
	}
	r.pushCameraRosterLocked(rm)
	return true
}

// CameraTerminated is an operator's kill of broadcast id (docs/93 §5.2 step
// 7): if it is a camera of a room homed here, its entry goes at once, with
// no grace, and its owner gets no new camera for the rest of their room
// session. Every pod runs it for a broadcast-ID ban, so the home learns of a
// kill on another pod from its own ban event.
func (r *Registry) CameraTerminated(id string) bool {
	norm, err := broadcastid.Normalize(id)
	if err != nil {
		return false
	}
	if !r.cameraGone(norm, true) {
		return false
	}
	r.log.Warn("camera ended by an operator", "broadcast_key", r.opts.Obfuscate(norm))
	return true
}

// refreshCameras is Refresh's camera half: the live flag of every camera,
// re-read from the broadcast source. It is how the home follows a camera
// held by another pod, whose hub hooks fire there, and the backstop for a
// missed hook here. An unknown camera is gone, once it is old enough for
// the source to have heard of it.
func (r *Registry) refreshCameras() {
	type probe struct {
		id  string
		age time.Duration
	}
	now := r.opts.Now()
	r.mu.Lock()
	var probes []probe
	for _, rm := range r.rooms {
		if rm.cam == nil {
			continue
		}
		for _, e := range rm.cam.entries {
			probes = append(probes, probe{id: e.id, age: now.Sub(e.attachedAt)})
		}
	}
	r.mu.Unlock()
	for _, p := range probes {
		state, known := r.opts.Broadcasts.BroadcastState(p.id)
		switch {
		case known:
			r.setCameraLive(p.id, state.Live)
		case p.age >= cameraUnknownSettle:
			r.cameraGone(p.id, false)
		}
	}
}

// --- stats ------------------------------------------------------------------

// cameraCountsLocked is a room's cameras on the roster and tickets
// outstanding.
func cameraCountsLocked(rm *room) (cameras, starting int) {
	if rm.cam == nil {
		return 0, 0
	}
	return len(rm.cam.entries), len(rm.cam.tickets)
}

// withCameraDefaults applies the defaults and the wire's bound: the roster's
// camera count is one byte (the config refuses a larger -max-room-cameras).
func withCameraDefaults(o CameraOptions) CameraOptions {
	if o.MaxPerRoom <= 0 {
		o.MaxPerRoom = DefaultMaxRoomCameras
	}
	if o.MaxPerRoom > wire.MaxRoomCameras {
		o.MaxPerRoom = wire.MaxRoomCameras
	}
	if o.PublishTicketTTL <= 0 {
		o.PublishTicketTTL = DefaultCameraPublishTTL
	}
	if o.ViewTicketTTL <= 0 {
		o.ViewTicketTTL = DefaultCameraViewTTL
	}
	if o.PublisherGrace <= 0 {
		o.PublisherGrace = DefaultCameraPublisherGrace
	}
	return o
}

// camerasWanted reads a CR's setting.
func camerasWanted(cr *rooms.Room) bool { return cr != nil && cr.Spec.Cameras }
