package transport

import (
	"context"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Room control sessions (docs/44 §4.2). CONNECT /room/new mints a dynamic
// room from a live broadcast; CONNECT /room/{code} joins one. The client
// opens one bidirectional stream and sends a RoomHello; the relay answers a
// RoomState, then streams RoomEvent deltas while reading RoomCommands. Media
// never touches this session (tiles are ordinary /subscribe sessions). The
// routes exist only with -rooms on.

const (
	// roomHelloTimeout bounds how long a joined session may take to open its
	// control stream and send RoomHello before the relay gives up on it.
	roomHelloTimeout = 10 * time.Second
	// roomWriteTimeout bounds one control record write to a participant;
	// past it the participant is treated as gone.
	roomWriteTimeout = 5 * time.Second
	// roomCloseBadRequest is the application close code for a session that
	// broke the control protocol (no hello, malformed record).
	roomCloseBadRequest = 400
)

// SetRooms installs the room registry. Call once from main, before Run; nil
// (or never calling it) is -rooms off. Stored atomically, like SetModeration.
// It also hands the registry what the transport owns: the resume-token
// credentials and, when the fleet collects telemetry, the call session's
// minting hook (R93, docs/97 D9).
func (s *Server) SetRooms(reg *roomsrv.Registry) {
	if reg != nil {
		reg.SetTokens(s.resume)
		reg.SetCallTelemetry(s.callTelemetry())
	}
	s.rooms.Store(reg)
}

func (s *Server) roomRegistry() *roomsrv.Registry { return s.rooms.Load() }

// RoomBroadcasts is the registry's view of a broadcast, answered fleet-wide.
// The local hub answers first (it knows live/away and the global viewer
// count G). Otherwise, in cluster mode, the origin lease as the informer last
// saw it: held and renewing is known+live, in grace is known+away, no lease
// is unknown.
//
// The origin's stall stamp (docs/44 §4.9) comes from the lease both for a
// lease-only answer and for a local edge hub, whose "publisher" is this pod's
// pull and never stalls locally. The origin pod's own hub is authoritative:
// it flips at read time, while the stamp lags the 1 Hz sweep.
//
// The coordinator is read through the late-bound wiring, so main can build
// the registry before SetCluster.
func (s *Server) RoomBroadcasts() roomsrv.BroadcastSource { return roomBroadcasts{s} }

type roomBroadcasts struct{ s *Server }

func (b roomBroadcasts) BroadcastState(id string) (roomsrv.BroadcastState, bool) {
	live, viewers, known := b.s.registry.BroadcastState(id)
	coord := b.s.clusterCoord()
	if known {
		if live && coord != nil {
			if origin, _, stalled, ok := coord.Lookup(id); ok && stalled && !b.s.isOrigin(origin) {
				live = false
			}
		}
		return roomsrv.BroadcastState{Live: live, Viewers: viewers}, true
	}
	if coord == nil {
		return roomsrv.BroadcastState{}, false
	}
	origin, inGrace, stalled, ok := coord.Lookup(id)
	if !ok {
		return roomsrv.BroadcastState{}, false
	}
	// Viewers is 0 on purpose: G reaches this pod only through an edge
	// session, which exists only while someone here watches — and then
	// the local hub answered above.
	return roomsrv.BroadcastState{Live: origin.Holder != "" && !inGrace && !stalled}, true
}

// isOrigin reports whether this pod holds the broadcast's origin lease —
// the pod name SetCluster was given, read through the same wiring.
func (s *Server) isOrigin(origin cluster.Origin) bool {
	em := s.edgeManager()
	return em != nil && origin.Holder == em.podName
}

// roomStatsSource lets the H3 /statusz route (built in New, before SetRooms)
// read the registry installed later; nil omits the rooms section.
type roomStatsSource struct{ s *Server }

func (r roomStatsSource) Stats() map[string]roomsrv.RoomStats { return r.s.RoomStats() }

// roomRejectBanned is rejectBanned for the room route: same 451, same log
// discipline (no raw code, no ban reason at Warn).
func (s *Server) roomRejectBanned(w http.ResponseWriter, r *http.Request, route string) bool {
	peer := remoteIP(r.RemoteAddr)
	rec, banned := s.banSet().BannedIP(peer, s.clock())
	if !banned {
		return false
	}
	s.metrics.Connection(route, metrics.OutcomeBanned)
	s.log.Warn("room rejected: banned", "route", route,
		"remote", r.RemoteAddr, "origin", r.Header.Get("Origin"), "target_type", string(rec.Target.Type))
	s.log.Debug("room ban detail", "remote", r.RemoteAddr, "target", rec.Target.Value, "ban_reason", rec.Reason)
	w.WriteHeader(http.StatusUnavailableForLegalReasons)
	return true
}

// handleRoomNew mints a dynamic room (docs/44 §4.4 step 1). With call=1 it
// mints a call instead, which needs no broadcast (handleCallNew). Query params:
// broadcast (the live broadcast to attach), resume (its resume token, hex),
// label (tile label), create (the -room-create-secret), name (nickname
// fallback), voice (=1 asks for a voice-live room, R79 docs/80 C3; granted
// only with voice configured and under -voice-max-rooms, otherwise the room
// is minted without it). Every gate answers pre-upgrade: 403 wrong create secret or
// resume token, 404 unknown broadcast, 409 broadcast already in a room it
// did not mint, 429 -max-rooms, 503 store unavailable. A broadcast still in
// the room it minted gets that room again (roomsrv.Registry.Mint).
func (s *Server) handleRoomNew(w http.ResponseWriter, r *http.Request) {
	const route = "room"
	if s.rejectedDraining(w, route) {
		return
	}
	if s.rateLimited(r) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	if s.roomRejectBanned(w, r, route) {
		return
	}
	reg := s.roomRegistry()
	if reg == nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	q := r.URL.Query()
	if q.Get("call") == "1" {
		s.handleCallNew(w, r, reg)
		return
	}
	token, _ := hex.DecodeString(q.Get("resume"))
	res, err := reg.Mint(r.Context(), roomsrv.MintRequest{
		BroadcastID:  q.Get("broadcast"),
		ResumeToken:  token,
		Label:        q.Get("label"),
		CreateSecret: q.Get("create"),
		Voice:        q.Get("voice") == "1",
		// R89 (docs/93 D25): ignored by the registry without -room-cameras.
		Cameras: q.Get("cameras") == "1",
		// R97 (docs/100 D1): only with cameras.
		Ask: q.Get("ask") == "1",
	})
	if err != nil {
		status, outcome := roomMintStatus(err)
		s.metrics.Connection(route, outcome)
		// The broadcast ID is joinable; the failure is logged by key only.
		s.log.Warn("room mint rejected", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"),
			"broadcast_key", s.broadcastKey(q.Get("broadcast")), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	// The room exists from here whether or not the upgrade succeeds (the
	// creator reconnects with the token), so count it here — unless it is
	// a repeat an earlier mint already counted.
	if !res.Repeated {
		s.metrics.RoomMinted()
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		// End a fresh, empty room now rather than reserve the broadcast for
		// the empty grace. A repeat may have people in it; leave it.
		if !res.Repeated {
			reg.EndRoom(res.Code, wire.RoomEndReasonEmpty)
		}
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("room mint upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden) // never an implicit 200
		return
	}
	s.serveRoomSession(r, sess, reg, res.Code, roomsrv.Grants{Creator: true, AttachOK: true}, res.CreatorToken)
}

// handleCallNew is /room/new?call=1 (R91, docs/95 D2, §5.1): a dynamic
// room with cameras, and voice where the relay has a bridge, minted with no
// broadcast. broadcast, resume, label, voice and cameras are ignored. The
// drain, the rate limiter and the IP ban have already answered; the rest,
// in order and each before the upgrade: 404 without -room-calls and
// -room-cameras, 403 wrong or missing create secret, 403 wrong or missing
// publish secret (a call's participants publish cameras, D3), 429
// -max-calls-per-ip, 429 -max-rooms, 503 store unavailable.
func (s *Server) handleCallNew(w http.ResponseWriter, r *http.Request, reg *roomsrv.Registry) {
	const route = "room"
	q := r.URL.Query()
	err := s.checkCallGates(reg, q.Get("create"), q.Get("secret"))
	var res roomsrv.MintResult
	if err == nil {
		res, err = reg.MintCall(r.Context(), roomsrv.MintCallRequest{CreateSecret: q.Get("create"), Source: s.callSource(r),
			// R97 (docs/100 D1): the call asks before people join.
			Ask: q.Get("ask") == "1"})
	}
	if err != nil {
		status, outcome := roomMintStatus(err)
		s.metrics.Connection(route, outcome)
		// No room exists on this path, so the address is not next to a code.
		s.log.Warn("call mint rejected", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	// Counted as every minted room is: it exists whether or not the upgrade
	// succeeds.
	s.metrics.RoomMinted()
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		// End it now rather than hold a -max-calls-per-ip slot for the empty
		// grace: a refused origin would otherwise lock its address out.
		reg.EndRoom(res.Code, wire.RoomEndReasonEmpty)
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		// The room and the address are never in one line (docs/95 §6).
		s.log.Warn("call mint upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden) // never an implicit 200
		return
	}
	s.serveRoomSession(r, sess, reg, res.Code, roomsrv.Grants{Creator: true, AttachOK: true}, res.CreatorToken)
}

// errCallPublishSecret is the publish-secret refusal of a call mint; it
// wraps ErrForbidden so the route answers 403, as the design fixes
// (docs/95 §5.1), where /publish itself answers 401.
var errCallPublishSecret = fmt.Errorf("%w: publish secret", roomsrv.ErrForbidden)

// checkCallGates runs the call mint's gates that precede the caps, in the
// design's order: enabled, create secret, publish secret. The registry
// checks the first two again in MintCall; they are asked here so the
// publish secret, which is the transport's, is answered between them and
// the caps.
func (s *Server) checkCallGates(reg *roomsrv.Registry, create, secret string) error {
	if !reg.CallsEnabled() {
		return roomsrv.ErrCallsDisabled
	}
	if err := reg.CheckCreateSecret(create); err != nil {
		return err
	}
	if s.cfg.PublishSecret != "" && subtle.ConstantTimeCompare([]byte(secret), []byte(s.cfg.PublishSecret)) != 1 {
		return errCallPublishSecret
	}
	return nil
}

// callSource is the address a call room is counted against for
// -max-calls-per-ip, or the zero address for a request the cap does not
// apply to. The exemptions are the connection rate limiter's (rateLimited):
// loopback, and -trusted-cidrs. A remote address that does not parse (QUIC
// never produces one) shares one bucket rather than going uncounted.
func (s *Server) callSource(r *http.Request) netip.Addr {
	addr := remoteIP(r.RemoteAddr)
	if !addr.IsValid() {
		return netip.IPv6Unspecified()
	}
	if addr.IsLoopback() && !s.testHookRateLimitLoopback.Load() {
		return netip.Addr{}
	}
	if addrInCIDRs(addr, s.cfg.TrustedCIDRs) {
		return netip.Addr{}
	}
	return addr
}

func roomMintStatus(err error) (int, string) {
	switch {
	case errors.Is(err, roomsrv.ErrCallsDisabled):
		return http.StatusNotFound, metrics.OutcomeNotFound
	case errors.Is(err, roomsrv.ErrMaxCalls):
		return http.StatusTooManyRequests, metrics.OutcomeLimitRejected
	case errors.Is(err, roomsrv.ErrForbidden):
		return http.StatusForbidden, metrics.OutcomeUnauthorized
	case errors.Is(err, roomsrv.ErrNotFound):
		return http.StatusNotFound, metrics.OutcomeNotFound
	case errors.Is(err, roomsrv.ErrAlreadyAttached):
		return http.StatusConflict, metrics.OutcomeConflict
	case errors.Is(err, roomsrv.ErrMaxRooms):
		return http.StatusTooManyRequests, metrics.OutcomeLimitRejected
	case errors.Is(err, roomsrv.ErrUnavailable):
		return http.StatusServiceUnavailable, metrics.OutcomeError
	}
	return http.StatusInternalServerError, metrics.OutcomeError
}

// handleRoom joins a room (docs/44 §4.2). Query params: creator (creator
// token, hex), attach (attach secret), name (nickname fallback). 404 for an
// unknown code, 403 for a wrong creator token or attach secret, 429 at the
// participant limit, 451 for a banned IP.
func (s *Server) handleRoom(w http.ResponseWriter, r *http.Request) {
	const route = "room"
	if s.rejectedDraining(w, route) {
		return
	}
	if s.rateLimited(r) {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	if s.roomRejectBanned(w, r, route) {
		return
	}
	reg := s.roomRegistry()
	code := r.PathValue("code")
	// A linked PoP sends its guests' joins home (R74 item 36, room_link.go);
	// a room it holds locally, or any join while unlinked, stays here.
	if code != "" && s.forwardRoomJoin(w, r, reg, code) {
		return
	}
	if reg == nil || code == "" {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	// Normalize before hashing: room_key in logs must match the key
	// /statusz, RoomState and the CR's status.key publish. A code that
	// does not normalize stays as typed and 404s in CheckJoin.
	if norm, err := rooms.NormalizeCode(code); err == nil {
		code = norm
	}
	// Cluster mode (docs/44 §4.5): proxy to a room's live home, or adopt
	// it first; either way the join gate runs on the home.
	if s.roomHomedElsewhere(w, r, code) {
		return
	}
	grants, err := reg.CheckJoinWith(code, joinCreds(r.URL.Query()))
	if err != nil {
		status, outcome := roomJoinStatus(err)
		s.metrics.Connection(route, outcome)
		s.log.Warn("room join rejected pre-upgrade", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"),
			"room_key", s.broadcastKey(code), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("room upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	s.serveRoomSession(r, sess, reg, code, grants, nil)
}

// joinCreds reads a join's credentials from its query: the creator token,
// the attach secret, and since R97 an Ask to join pass and a desktop
// companion's share ticket or key (docs/100 §5.5, D20). None is logged.
func joinCreds(q url.Values) roomsrv.JoinCreds {
	return roomsrv.JoinCreds{
		CreatorToken: q.Get("creator"), AttachSecret: q.Get("attach"), HaveAttach: q.Has("attach"),
		Pass: q.Get("pass"), ShareTicket: q.Get("share"), CompanionKey: q.Get("companion"),
	}
}

// roomJoinStatus maps CheckJoin's sentinels onto the join route's status
// vocabulary; shared by the public and the internal route.
func roomJoinStatus(err error) (int, string) {
	switch {
	case errors.Is(err, roomsrv.ErrNotFound):
		return http.StatusNotFound, metrics.OutcomeNotFound
	case errors.Is(err, roomsrv.ErrForbidden):
		return http.StatusForbidden, metrics.OutcomeUnauthorized
	case errors.Is(err, roomsrv.ErrFull):
		return http.StatusTooManyRequests, metrics.OutcomeLimitRejected
	case errors.Is(err, roomsrv.ErrUnavailable):
		// The static room's Secret could not be read: fail closed, like
		// mint and attach when the API server is away.
		return http.StatusServiceUnavailable, metrics.OutcomeError
	}
	return http.StatusInternalServerError, metrics.OutcomeError
}

// serveRoomSession runs one control session to completion: accept the
// client's bidirectional stream, read RoomHello, join, then pump commands
// until the session or the room ends.
func (s *Server) serveRoomSession(r *http.Request, sess *webtransport.Session, reg *roomsrv.Registry, code string, grants roomsrv.Grants, creatorToken []byte) {
	const route = "room"
	defer s.trackSession(sess)()
	s.sendSessionNotices(sess, r, kindRoom)
	if norm, err := rooms.NormalizeCode(code); err == nil {
		defer s.trackRoomSession(norm, sess)()
	}
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	log := s.log.With("remote", sess.RemoteAddr(), "route", route, "room_key", s.broadcastKey(code))

	ctx := r.Context()
	helloCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	stream, err := sess.AcceptStream(helloCtx)
	cancel()
	if err != nil {
		log.Warn("room session opened no control stream", "err", err)
		sess.CloseWithError(roomCloseBadRequest, "no control stream")
		return
	}
	conn := &roomConn{stream: stream, closeFn: func(code uint32, reason string) {
		_ = sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
	}}
	s.runRoomControl(ctx, log, conn, reg, code, grants, creatorToken, r.URL.Query().Get("name"))
}

// runRoomControl runs one participant's control stream once the session is
// up: read RoomHello, join, then pump commands until the stream or the room
// ends. Every refusal closes through conn, so the same code path serves a
// WebTransport session and a room stream a PoP proxies over its link
// (room_link.go). nickFallback is the join's ?name=.
func (s *Server) runRoomControl(ctx context.Context, log *slog.Logger, conn *roomConn, reg *roomsrv.Registry, code string,
	grants roomsrv.Grants, creatorToken []byte, nickFallback string) {
	helloCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	rec, err := conn.read(helloCtx)
	cancel()
	if err != nil {
		log.Warn("room hello not received", "err", err)
		conn.Close(roomCloseBadRequest, "expected RoomHello")
		return
	}
	hello, err := wire.ParseRoomHello(rec)
	if err != nil {
		log.Warn("room hello malformed", "err", err)
		conn.Close(roomCloseBadRequest, "malformed RoomHello")
		return
	}
	if hello.Nickname == "" {
		hello.Nickname = nickFallback
	}
	var p *roomsrv.Participant
	if grants.Companion != nil {
		// A desktop companion (R97, docs/100 D20): no participant.
		p, err = reg.JoinCompanion(code, grants, conn)
	} else {
		p, err = reg.Join(code, hello, grants, creatorToken, conn)
	}
	if err != nil {
		switch {
		case errors.Is(err, roomsrv.ErrFull):
			conn.Close(http.StatusTooManyRequests, "room full")
		case errors.Is(err, roomsrv.ErrForbidden):
			// The open period ended between the gate and the join (R97).
			conn.Close(http.StatusForbidden, "refused")
		default:
			conn.Close(http.StatusNotFound, "room ended")
		}
		log.Warn("room join rejected post-upgrade", "err", err)
		return
	}
	defer p.Leave()
	log.Info("room session started", "participant", p.ID(), "client_kind", hello.ClientKind,
		"creator", grants.Creator, "attach_ok", grants.AttachOK, "companion", grants.Companion != nil)

	for {
		rec, err := conn.read(ctx)
		if err != nil {
			log.Info("room session ended", "participant", p.ID(), "reason", sessionEndReason(ctx, err))
			return
		}
		cmd, err := wire.ParseRoomCommand(rec)
		if err != nil && !errors.Is(err, wire.ErrUnknownRoomKind) {
			log.Warn("room command malformed", "participant", p.ID(), "err", err)
			conn.Close(roomCloseBadRequest, "malformed RoomCommand")
			return
		}
		p.HandleCommand(cmd)
	}
}

// roomStream is a control stream as roomConn uses it: a WebTransport bidi
// stream, or a PoP link's room stream (room_link.go).
type roomStream interface {
	io.Reader
	io.Writer
	SetReadDeadline(time.Time) error
	SetWriteDeadline(time.Time) error
}

// roomConn adapts one control stream and the way its session closes to
// roomsrv.Conn. closeFn runs once. With inBand (a link's room stream, whose
// close is a record on the stream itself) it runs under the write lock, so
// the close never interleaves with a room record; a session close is
// immediate and unblocks a stuck write instead.
type roomConn struct {
	stream  roomStream
	closeFn func(code uint32, reason string)
	inBand  bool
	wmu     sync.Mutex
	closed  atomic.Bool
}

func (c *roomConn) Write(ctx context.Context, record []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	deadline := time.Now().Add(roomWriteTimeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = c.stream.SetWriteDeadline(deadline)
	_, err := c.stream.Write(record)
	return err
}

func (c *roomConn) Close(code uint32, reason string) {
	if c.closed.CompareAndSwap(false, true) {
		if c.inBand {
			c.wmu.Lock()
			defer c.wmu.Unlock()
		}
		c.closeFn(code, reason)
	}
}

// CloseWithError is Close as a drainSession, so a lease loss can close a
// link-proxied participant the way it closes a session (trackRoomSession).
func (c *roomConn) CloseWithError(code webtransport.SessionErrorCode, reason string) error {
	c.Close(uint32(code), reason)
	return nil
}

// read returns the next framed message (Version ‖ Type ‖ payload) or an
// error. The length prefix is validated before any allocation.
func (c *roomConn) read(ctx context.Context) ([]byte, error) {
	if d, ok := ctx.Deadline(); ok {
		_ = c.stream.SetReadDeadline(d)
	} else {
		_ = c.stream.SetReadDeadline(time.Time{})
	}
	var hdr [wire.RoomRecordHeaderSize]byte
	if _, err := io.ReadFull(c.stream, hdr[:]); err != nil {
		return nil, err
	}
	n, err := wire.ParseRoomRecordLength(hdr[:])
	if err != nil {
		return nil, err
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(c.stream, buf); err != nil {
		return nil, err
	}
	return buf, nil
}
