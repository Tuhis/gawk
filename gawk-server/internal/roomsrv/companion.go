package roomsrv

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// The desktop share (R97 AJ10, docs/100 §5.11, D18–D24): "Share from the
// desktop app" puts the desktop app's screen in the call as the person who
// clicked, never as a second participant.
//
// The browser asks its home pod for a share ticket (ShareHandoff); the
// desktop app presents it once (CONNECT /room/{code}?share=) and is a
// companion of that participant: a control session that is in no roster,
// count, voice, camera or knock path, whose RoomState names its owner as
// yourID, and whose attachments are the owner's, labelled with the owner's
// nickname. It reconnects with the companion key it is sent first
// (?companion=), which needs no state on the pod: the key carries its own
// MAC, so a new home after a re-homing accepts it too and pairs it with the
// owner's ClaimShare (D23).
//
// One screen per person (D21): the owner's browser share ends the
// companion's, and the companion's ends the browser's.
//
// The ticket, the claim key and the companion key are credentials: never
// logged, never in /statusz, an event or the CR.

const (
	// ShareTicketTTL is how long a share ticket stays valid (D19): a cold
	// desktop app start and its add-server prompt.
	ShareTicketTTL = 120 * time.Second
	// ShareClaimGrace is how long a companion outlives its owner's session
	// waiting for a ClaimShare (D23).
	ShareClaimGrace = 30 * time.Second

	shareTicketVersion = 1
	shareTicketDomain  = "gawk-share-ticket-v1\x00"
	companionKeyDomain = "gawk-companion-key-v1\x00"
	shareClaimDomain   = "gawk-share-claim-v1\x00"
	// companionNonceSize is the companion key's random half; the other is
	// its MAC.
	companionNonceSize = wire.CompanionKeySize / 2
	shareTicketFixed   = 1 + 1 + 2 + wire.CameraNonceSize + 8 + 8 + sha256.Size
	companionCloseCode = wire.CloseCodeRoomShareEnded
)

// ShareTicket is what a share ticket vouches for (D19): the camera ticket's
// shape, under its own key and domain.
type ShareTicket struct {
	Code        string
	Participant uint16
	Nonce       [wire.CameraNonceSize]byte
	Epoch       uint64
	Expiry      time.Time
}

// MintShareTicket encodes and signs t.
func MintShareTicket(key []byte, t ShareTicket) ([]byte, error) {
	if len(key) < MinCameraKeyLen {
		return nil, errors.New("roomsrv: no share key")
	}
	if norm, err := rooms.NormalizeCode(t.Code); err != nil || norm != t.Code {
		return nil, errors.New("roomsrv: share ticket code is not normalized")
	}
	b := make([]byte, 0, shareTicketFixed+len(t.Code))
	b = append(b, shareTicketVersion, uint8(len(t.Code)))
	b = append(b, t.Code...)
	b = binary.BigEndian.AppendUint16(b, t.Participant)
	b = append(b, t.Nonce[:]...)
	b = binary.BigEndian.AppendUint64(b, t.Epoch)
	b = binary.BigEndian.AppendUint64(b, uint64(t.Expiry.UnixMilli()))
	return append(b, domainMAC(key, shareTicketDomain, b)...), nil
}

// domainMAC is HMAC-SHA256(key, domain ‖ body), which signs camera tickets,
// share tickets and companion keys, each under its own domain.
func domainMAC(key []byte, domain string, body []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(domain))
	m.Write(body)
	return m.Sum(nil)
}

// VerifyShareTicket checks raw's MAC and expiry.
func VerifyShareTicket(key, raw []byte, now time.Time) (ShareTicket, error) {
	if len(key) < MinCameraKeyLen || len(raw) < shareTicketFixed-1+rooms.MinCodeLen || len(raw) > wire.MaxShareTicketLen {
		return ShareTicket{}, ErrForbidden
	}
	body, tag := raw[:len(raw)-sha256.Size], raw[len(raw)-sha256.Size:]
	if !hmac.Equal(tag, domainMAC(key, shareTicketDomain, body)) || body[0] != shareTicketVersion {
		return ShareTicket{}, ErrForbidden
	}
	codeLen := int(body[1])
	if len(body) != 2+codeLen+2+wire.CameraNonceSize+16 {
		return ShareTicket{}, ErrForbidden
	}
	t := ShareTicket{Code: string(body[2 : 2+codeLen])}
	rest := body[2+codeLen:]
	t.Participant = binary.BigEndian.Uint16(rest)
	copy(t.Nonce[:], rest[2:2+wire.CameraNonceSize])
	tail := rest[2+wire.CameraNonceSize:]
	t.Epoch = binary.BigEndian.Uint64(tail[:8])
	t.Expiry = time.UnixMilli(int64(binary.BigEndian.Uint64(tail[8:])))
	if !now.Before(t.Expiry) {
		return t, fmt.Errorf("%w: share ticket expired", ErrForbidden)
	}
	return t, nil
}

type companionNonce [companionNonceSize]byte

// companionKey is nonce ‖ MAC(code, nonce)[:8]: verifiable by any pod of
// the fleet without state.
func companionKey(key []byte, code string, n companionNonce) []byte {
	mac := domainMAC(key, companionKeyDomain, append([]byte(code+"\x00"), n[:]...))
	return append(append([]byte{}, n[:]...), mac[:wire.CompanionKeySize-companionNonceSize]...)
}

// claimKeyFor is the claim key a ShareHandoff hands the browser for the
// companion with nonce n: the owner's proof after a reload (D23).
func claimKeyFor(key []byte, code string, n companionNonce) (out [wire.ShareClaimKeySize]byte) {
	copy(out[:], domainMAC(key, shareClaimDomain, append([]byte(code+"\x00"), n[:]...)))
	return out
}

// companionBind is what CheckJoinWith hands Join for a companion session.
type companionBind struct {
	nonce companionNonce
	// owner is the participant a fresh ticket names; 0 for a companion key
	// whose binding this pod does not know (a re-homed room): it waits for
	// its owner's ClaimShare.
	owner uint16
	fresh bool
}

// shareBinding is one desktop app sharing as one participant.
type shareBinding struct {
	nonce    companionNonce
	claimKey [wire.ShareClaimKeySize]byte
	// owner is the participant it shares as; 0 while waiting for a claim.
	owner uint16
	// session is the companion's current control session, nil between a
	// drop and its reconnect.
	session *Participant
	// broadcasts are the attachments it made.
	broadcasts map[string]bool
	// grace runs while it has no owner (D23).
	grace *time.Timer
}

// handoff is a share ticket the home minted and has not seen used.
type handoff struct {
	owner  uint16
	expiry time.Time
}

// --- the handoff -----------------------------------------------------------

// shareHandoff is ShareHandoff (D18): a share ticket and a claim key for the
// participant who asked, in a room with cameras.
func (p *Participant) shareHandoff() {
	r := p.reg
	rm := p.room
	if p.share != nil {
		p.reject(wire.RoomCommandShareHandoff, wire.RoomRejectForbidden, "a companion cannot hand off")
		return
	}
	epoch, ok := r.store.Epoch(rm.code)
	r.mu.Lock()
	key := r.shareKeyLocked()
	if !rm.ended && (rm.cam == nil || key == nil || !ok) {
		r.mu.Unlock()
		p.reject(wire.RoomCommandShareHandoff, wire.RoomRejectUnsupported, "the room has no desktop share")
		return
	}
	defer r.mu.Unlock()
	if rm.ended {
		return
	}
	var nonce [wire.CameraNonceSize]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return
	}
	now := r.opts.Now()
	t := ShareTicket{Code: rm.code, Participant: p.id, Nonce: nonce, Epoch: epoch, Expiry: now.Add(ShareTicketTTL)}
	raw, err := MintShareTicket(key, t)
	if err != nil {
		r.log.Error("share ticket mint failed", "err", err)
		return
	}
	if rm.handoffs == nil {
		rm.handoffs = make(map[[wire.CameraNonceSize]byte]handoff)
	}
	for n, h := range rm.handoffs {
		if !now.Before(h.expiry) {
			delete(rm.handoffs, n)
		}
	}
	rm.handoffs[nonce] = handoff{owner: p.id, expiry: t.Expiry}
	var cn companionNonce
	copy(cn[:], nonce[:])
	claim := claimKeyFor(key, rm.code, cn)
	r.sendToLocked(rm, p, wire.RoomEvent{Kind: wire.RoomEventShareHandoff, ShareTicket: raw, ShareClaimKey: claim[:]})
}

func (r *Registry) shareKeyLocked() []byte {
	if r.tokens == nil {
		return nil
	}
	if k := r.tokens.ShareKey(); len(k) >= MinCameraKeyLen {
		return k
	}
	return nil
}

// checkCompanion is CheckJoinWith for a desktop companion (D19, D20): a
// share ticket, single use on the home pod, or a companion key. It passes
// the Ask to join gate on that alone.
func (r *Registry) checkCompanion(norm string, c JoinCreds) (Grants, error) {
	epoch, epochOK := r.store.Epoch(norm)
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		return Grants{}, ErrNotFound
	}
	key := r.shareKeyLocked()
	if rm.cam == nil || key == nil {
		return Grants{}, fmt.Errorf("%w: no desktop share here", ErrForbidden)
	}
	if c.ShareTicket != "" {
		raw, err := hexBytes(c.ShareTicket, wire.MaxShareTicketLen)
		if err != nil {
			return Grants{}, fmt.Errorf("%w: share ticket", ErrForbidden)
		}
		now := r.opts.Now()
		t, err := VerifyShareTicket(key, raw, now)
		if err != nil || t.Code != norm || !epochOK || t.Epoch != epoch {
			return Grants{}, fmt.Errorf("%w: share ticket", ErrForbidden)
		}
		// Single use: the handoff goes with the first join on it, and nothing
		// puts a nonce back.
		h, pending := rm.handoffs[t.Nonce]
		if !pending || h.owner != t.Participant {
			return Grants{}, fmt.Errorf("%w: share ticket used", ErrForbidden)
		}
		owner := rm.participants[t.Participant]
		if owner == nil {
			return Grants{}, fmt.Errorf("%w: the ticket's owner has left", ErrForbidden)
		}
		delete(rm.handoffs, t.Nonce)
		var cn companionNonce
		copy(cn[:], t.Nonce[:])
		return Grants{AttachOK: owner.grants.AttachOK, Companion: &companionBind{nonce: cn, owner: t.Participant, fresh: true}}, nil
	}
	raw, err := hexBytes(c.CompanionKey, wire.CompanionKeySize)
	if err != nil || len(raw) != wire.CompanionKeySize {
		return Grants{}, fmt.Errorf("%w: companion key", ErrForbidden)
	}
	var cn companionNonce
	copy(cn[:], raw)
	if !hmac.Equal(raw, companionKey(key, norm, cn)) || rm.endedShares[cn] {
		return Grants{}, fmt.Errorf("%w: companion key", ErrForbidden)
	}
	g := Grants{AttachOK: true, Companion: &companionBind{nonce: cn}}
	if b := rm.shares[cn]; b != nil {
		g.Companion.owner = b.owner
		if o := rm.participants[b.owner]; o != nil {
			g.AttachOK = o.grants.AttachOK
		}
	}
	return g, nil
}

func hexBytes(s string, max int) ([]byte, error) {
	if len(s) == 0 || len(s) > 2*max || len(s)%2 != 0 {
		return nil, errors.New("bad hex length")
	}
	return hex.DecodeString(s)
}

// --- the companion session ---------------------------------------------------

// JoinCompanion adds a companion control session (D20) after the upgrade
// and its RoomHello. It is no participant: nothing is told to anyone but
// the companion itself, which gets a RoomState naming its owner and then its
// companion key. A companion whose owner this pod does not know yet (after a
// re-homing) is sent nothing until the owner claims it.
func (r *Registry) JoinCompanion(code string, grants Grants, conn Conn) (*Participant, error) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil || grants.Companion == nil {
		return nil, ErrNotFound
	}
	// A replaced share's tiles leave the room: the CR's attachment list is
	// told once the lock is free (notifyAttachments takes it).
	var replaced *room
	defer func() {
		if replaced != nil {
			r.notifyAttachments(replaced)
		}
	}()
	r.mu.Lock()
	defer r.mu.Unlock()
	rm, ok := r.rooms[norm]
	if !ok || rm.ended {
		return nil, r.missingLocked(norm)
	}
	key := r.shareKeyLocked()
	if key == nil {
		return nil, ErrForbidden
	}
	bind := grants.Companion
	if rm.shares == nil {
		rm.shares = make(map[companionNonce]*shareBinding)
	}
	b := rm.shares[bind.nonce]
	if b == nil {
		if bind.fresh && rm.participants[bind.owner] == nil {
			return nil, fmt.Errorf("%w: the ticket's owner has left", ErrForbidden)
		}
		b = &shareBinding{nonce: bind.nonce, claimKey: claimKeyFor(key, rm.code, bind.nonce), broadcasts: make(map[string]bool)}
		if bind.fresh {
			b.owner = bind.owner
			// One companion per person: a second "Share from the desktop
			// app" replaces the first (D24).
			for _, old := range rm.shares {
				if old.owner == b.owner {
					if r.endShareLocked(rm, old, wire.RoomShareEndedReplaced) {
						replaced = rm
					}
				}
			}
		} else {
			// A re-homed room: wait for the owner's claim.
			b.grace = r.opts.AfterFunc(ShareClaimGrace, func() { r.shareGraceExpired(rm, b) })
		}
		rm.shares[bind.nonce] = b
	}
	p := &Participant{
		reg: r, room: rm, conn: conn, id: b.owner, kind: wire.RoomClientNative,
		grants: Grants{AttachOK: grants.AttachOK}, share: b,
		outbox: make(chan []byte, outboxDepth), closed: make(chan struct{}),
	}
	if prev := b.session; prev != nil {
		// A reconnect replaces a session that has not noticed it is gone.
		// It keeps its binding, so until its stream closes it is still held
		// to a companion's three commands; its Leave touches nothing, since
		// the binding's session is no longer it (companionLeaveLocked).
		go prev.conn.Close(wire.CloseCodeServerDraining, "companion reconnected")
		go prev.Leave()
	}
	b.session = p
	go p.writeLoop()
	if b.owner != 0 {
		r.sendCompanionStateLocked(rm, p)
	} else if pid, ok := r.claimWaitingLocked(rm, b.claimKey); ok {
		r.bindShareLocked(rm, b, pid)
	}
	return p, nil
}

// sendCompanionStateLocked gives a bound companion its RoomState (yourID
// its owner) and its key. Its grants are its owner's.
func (r *Registry) sendCompanionStateLocked(rm *room, p *Participant) {
	b := p.share
	if b == nil || b.owner == 0 {
		return
	}
	if o := rm.participants[b.owner]; o != nil {
		p.grants.AttachOK = o.grants.AttachOK
	}
	p.id = b.owner
	p.enqueueLocked(r.stateRecordLocked(rm, p))
	if key := r.shareKeyLocked(); key != nil {
		r.sendToLocked(rm, p, wire.RoomEvent{Kind: wire.RoomEventCompanionKey, CompanionKey: companionKey(key, rm.code, b.nonce)})
	}
}

// companionLeaveLocked is a companion session ending without its share
// ending: a drop it may reconnect from with its key.
func (r *Registry) companionLeaveLocked(p *Participant) {
	if b := p.share; b != nil && b.session == p {
		b.session = nil
	}
}

// companionOwnerGoneLocked starts the claim grace of every share pid owned
// (D23): the owner's reload claims it back.
func (r *Registry) companionOwnerGoneLocked(rm *room, pid uint16) {
	for _, b := range rm.shares {
		if b.owner != pid || b.grace != nil {
			continue
		}
		b := b
		b.grace = r.opts.AfterFunc(ShareClaimGrace, func() { r.shareGraceExpired(rm, b) })
	}
}

func (r *Registry) shareGraceExpired(rm *room, b *shareBinding) {
	r.mu.Lock()
	changed := false
	if rm.shares[b.nonce] == b && b.grace != nil {
		changed = r.endShareLocked(rm, b, wire.RoomShareEndedLeft)
	}
	r.mu.Unlock()
	if changed {
		r.notifyAttachments(rm)
	}
}

// claimShare is ClaimShare (D23): the owner, back after a reload, takes its
// desktop share again with the claim key its handoff carried.
func (p *Participant) claimShare(cmd wire.RoomCommand) {
	r := p.reg
	rm := p.room
	if p.share != nil || len(cmd.ClaimKey) != wire.ShareClaimKeySize {
		p.reject(cmd.Kind, wire.RoomRejectForbidden, "a companion cannot claim")
		return
	}
	var ck [wire.ShareClaimKeySize]byte
	copy(ck[:], cmd.ClaimKey)
	r.mu.Lock()
	if rm.ended {
		r.mu.Unlock()
		return
	}
	for _, b := range rm.shares {
		if hmac.Equal(b.claimKey[:], ck[:]) && (b.owner == 0 || rm.participants[b.owner] == nil || b.owner == p.id) {
			r.bindShareLocked(rm, b, p.id)
			r.mu.Unlock()
			r.notifyAttachments(rm)
			return
		}
	}
	// Not here yet: after a re-homing the companion may reconnect after
	// its owner. The claim waits for it for the grace.
	// One claim waits per participant (a person has one desktop app, D21)
	// and none past its grace, so the keys a session sends cannot grow this.
	now := r.opts.Now()
	for k, w := range rm.claims {
		if w.pid == p.id || !now.Before(w.until) || rm.participants[w.pid] == nil {
			delete(rm.claims, k)
		}
	}
	if rm.claims == nil {
		rm.claims = make(map[[wire.ShareClaimKeySize]byte]claimWait)
	}
	rm.claims[ck] = claimWait{pid: p.id, until: r.opts.Now().Add(ShareClaimGrace)}
	r.mu.Unlock()
}

type claimWait struct {
	pid   uint16
	until time.Time
}

func (r *Registry) claimWaitingLocked(rm *room, ck [wire.ShareClaimKeySize]byte) (uint16, bool) {
	w, ok := rm.claims[ck]
	if !ok {
		return 0, false
	}
	delete(rm.claims, ck)
	if !r.opts.Now().Before(w.until) || rm.participants[w.pid] == nil {
		return 0, false
	}
	return w.pid, true
}

// bindShareLocked makes pid the owner of b: its attachments are pid's, and
// its companion gets a fresh RoomState.
func (r *Registry) bindShareLocked(rm *room, b *shareBinding, pid uint16) {
	if b.grace != nil {
		b.grace.Stop()
		b.grace = nil
	}
	b.owner = pid
	for _, a := range rm.attachments {
		if b.broadcasts[a.id] {
			a.ownerPID = pid
			a.label = rm.uniqueLabelLocked(rm.participants[pid].nick, a.id)
			r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventAttachmentUpdated, Attachment: a.record()}, 0)
		}
	}
	if o := rm.participants[pid]; o != nil {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: o.recordLocked()}, 0)
	}
	if b.session != nil {
		r.sendCompanionStateLocked(rm, b.session)
	}
}

// endShareLocked ends a desktop share: its attachments are detached, the
// companion is told why and closed with 4022 (terminal), and its key stops
// working. It reports whether attachments were removed: the caller then
// calls notifyAttachments once the lock is free, so the CR's
// status.attachments (what a re-homed room is rebuilt from) loses them too.
func (r *Registry) endShareLocked(rm *room, b *shareBinding, reason uint8) bool {
	if rm.shares[b.nonce] != b {
		return false
	}
	delete(rm.shares, b.nonce)
	if rm.endedShares == nil {
		rm.endedShares = make(map[companionNonce]bool)
	}
	rm.endedShares[b.nonce] = true
	if b.grace != nil {
		b.grace.Stop()
		b.grace = nil
	}
	var gone []*attachment
	for _, a := range rm.attachments {
		if b.broadcasts[a.id] {
			gone = append(gone, a)
		}
	}
	for _, a := range gone {
		r.removeAttachmentLocked(rm, a, wire.RoomDetachReasonPublisher)
	}
	if o := rm.participants[b.owner]; o != nil && len(gone) > 0 {
		r.broadcastLocked(rm, wire.RoomEvent{Kind: wire.RoomEventParticipantUpdated, Participant: o.recordLocked()}, 0)
	}
	if s := b.session; s != nil {
		b.session = nil
		r.sendToLocked(rm, s, wire.RoomEvent{Kind: wire.RoomEventShareEnded, Reason: reason})
		s.closeAfterDrain(companionCloseCode, "share ended")
	}
	return len(gone) > 0
}

// endCompanionsOfLocked ends every share pid owns (Remove, D24), and reports
// whether attachments were removed.
func (r *Registry) endCompanionsOfLocked(rm *room, pid uint16, reason uint8) bool {
	changed := false
	for _, b := range rm.shares {
		if b.owner == pid && r.endShareLocked(rm, b, reason) {
			changed = true
		}
	}
	return changed
}

// endCompanionsLocked closes every companion with the room (EndRoom): they
// were sent the RoomEnding like everyone, and get the terminal 4007. A room
// that is only moving closes them with the non-terminal 4002 like its other
// sessions, so the desktop app reconnects on its companion key and waits at
// the new home for its owner's claim (docs/100 AJ10).
func (r *Registry) endCompanionsLocked(rm *room) []func() {
	code, reason := uint32(wire.CloseCodeRoomEnded), "room ended"
	if rm.releasing {
		code, reason = wire.CloseCodeServerDraining, "room re-homed"
	}
	var out []func()
	for _, b := range rm.shares {
		if b.grace != nil {
			b.grace.Stop()
		}
		if s := b.session; s != nil {
			out = append(out, func() { s.closeAfterDrain(code, reason) })
		}
	}
	rm.shares = nil
	return out
}

// supersededLocked is what an attach of id by p ends, one screen per person
// (D21): a companion's ends its owner's browser shares, an owner's browser
// attach ends its companions'.
func (r *Registry) supersededLocked(rm *room, p *Participant, id string) (browser []*attachment, companions []*shareBinding) {
	if b := p.share; b != nil {
		for _, a := range rm.attachments {
			if a.id != id && a.ownerPID == b.owner && !b.broadcasts[a.id] {
				browser = append(browser, a)
			}
		}
		return browser, nil
	}
	for _, b := range rm.shares {
		if b.owner == p.id && len(b.broadcasts) > 0 && !b.broadcasts[id] {
			companions = append(companions, b)
		}
	}
	return nil, companions
}

// supersededByLocked counts the attachments supersededLocked would remove.
func (r *Registry) supersededByLocked(rm *room, p *Participant, id string) int {
	browser, companions := r.supersededLocked(rm, p, id)
	n := len(browser)
	for _, b := range companions {
		for _, a := range rm.attachments {
			if b.broadcasts[a.id] {
				n++
			}
		}
	}
	return n
}

// companionAttachedLocked applies one screen per person (D21) after an
// attach by p of a.
func (r *Registry) companionAttachedLocked(rm *room, p *Participant, a *attachment) {
	browser, companions := r.supersededLocked(rm, p, a.id)
	if b := p.share; b != nil {
		b.broadcasts[a.id] = true
		for _, x := range browser {
			r.removeAttachmentLocked(rm, x, wire.RoomDetachReasonPublisher)
		}
		if o := rm.participants[b.owner]; o != nil && len(browser) > 0 {
			r.sendToLocked(rm, o, wire.RoomEvent{Kind: wire.RoomEventShareEnded, Reason: wire.RoomShareEndedToDesktop})
		}
	}
	for _, b := range companions {
		r.endShareLocked(rm, b, wire.RoomShareEndedBrowser)
	}
}

// companionDetachedLocked is the other half of D22: the owner detaching its
// companion's broadcast from the call ends the companion.
func (r *Registry) companionDetachedLocked(rm *room, p *Participant, id string) {
	if b := p.share; b != nil {
		delete(b.broadcasts, id)
		return
	}
	for _, b := range rm.shares {
		if b.owner == p.id && b.broadcasts[id] {
			delete(b.broadcasts, id)
			r.endShareLocked(rm, b, wire.RoomShareEndedStopped)
		}
	}
}
