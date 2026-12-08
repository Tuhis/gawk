package transport

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// Knock sessions (R97 AJ3, docs/100 §5.3). CONNECT /room/{code}/knock?name=
// asks to be let into a room that asks: the relay opens one unidirectional
// stream and writes RoomKnock records on it until someone inside answers,
// the knock expires, the room ends, or the knocker goes (Cancel). The
// knocker sends nothing.
//
// A path of its own, like the peek's: a relay built before R97 answers 404
// rather than joining the person.
//
// The name is shown to the people inside and never logged here. The
// knocker's address goes to the home pod (as ?src= on the PSK-gated
// internal route) for the decline state, and nowhere else.

const roomKnockSuffix = "/knock"

// handleRoomKnock is CONNECT /room/{code}/knock. Gates, each before the
// upgrade, in the design's order: 503 draining, 429 rate limit, 451 banned
// address, 404 without a registry, 404 on a linked PoP for a room it sends
// home, 429 -room-max-knocks-per-ip, the cluster gate (proxied to the home;
// 404 when no pod holds the room, since a knock adopts nothing), 404 an
// unknown code, 409 a room that does not ask, 403 the address's decline
// state, 400 an empty name, 429 -room-max-knocks, and 403 when the upgrade
// refuses the Origin.
func (s *Server) handleRoomKnock(w http.ResponseWriter, r *http.Request) {
	const route = "room-knock"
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
	if reg == nil || code == "" {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if norm, err := rooms.NormalizeCode(code); err == nil {
		code = norm
	}
	// A linked PoP does not carry knocks home (docs/100 §5.7): 404, as for
	// a peek.
	if s.peekGoesHome(reg, code) {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	release, err := reg.AcquireKnockAddr(s.peekSource(r))
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeLimitRejected)
		s.log.Warn("room knock rejected: address at its limit", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	defer release()
	if s.knockHomedElsewhere(w, r, code) {
		return
	}
	src := remoteIP(r.RemoteAddr)
	if err := reg.CheckKnock(code, r.URL.Query().Get("name"), src); err != nil {
		s.refuseKnock(w, r, route, code, err)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("room knock upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden) // never an implicit 200
		return
	}
	s.serveKnockSession(sess, reg, code, route, r.URL.Query().Get("name"), src)
}

func (s *Server) refuseKnock(w http.ResponseWriter, r *http.Request, route, code string, err error) {
	status, outcome := roomKnockStatus(err)
	s.metrics.Connection(route, outcome)
	// Never the name (it is shown to the people inside, not logged), and
	// never the knocker's address beside the room (docs/100 §6).
	s.log.Warn("room knock rejected pre-upgrade", "origin", r.Header.Get("Origin"),
		"room_key", s.broadcastKey(code), "status", status, "err", err)
	w.WriteHeader(status)
}

// roomKnockStatus maps CheckKnock's sentinels onto the route's statuses.
func roomKnockStatus(err error) (int, string) {
	switch {
	case errors.Is(err, roomsrv.ErrNotFound):
		return http.StatusNotFound, metrics.OutcomeNotFound
	case errors.Is(err, roomsrv.ErrNotAsking):
		return http.StatusConflict, metrics.OutcomeConflict
	case errors.Is(err, roomsrv.ErrKnockRefused):
		return http.StatusForbidden, metrics.OutcomeUnauthorized
	case errors.Is(err, roomsrv.ErrKnockName):
		return http.StatusBadRequest, metrics.OutcomeError
	case errors.Is(err, roomsrv.ErrKnockLimit):
		return http.StatusTooManyRequests, metrics.OutcomeLimitRejected
	}
	return http.StatusInternalServerError, metrics.OutcomeError
}

// knockHomedElsewhere is peekHomedElsewhere for a knock: proxied to the
// room's live home, or 404 when no pod holds it (a knock adopts nothing; the
// app then joins, which adopts and refuses without a pass).
func (s *Server) knockHomedElsewhere(w http.ResponseWriter, r *http.Request, code string) bool {
	rc := s.roomClusterWiring()
	if rc == nil {
		return false
	}
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return false
	}
	if _, held := rc.store.Holding(norm); held {
		return false
	}
	home, found := rc.store.Resolve(norm)
	if !found {
		return false
	}
	if home.Live && home.Holder != rc.podName {
		s.proxyRoomUni(w, r, rc, norm, home, roomKnockProxyPath(norm, home.Generation, r), "room-knock-proxy")
		return true
	}
	s.metrics.Connection("room-knock", metrics.OutcomeNotFound)
	w.WriteHeader(http.StatusNotFound)
	return true
}

// roomKnockProxyPath is the internal knock route: the name, and the
// knocker's address for the home's decline state.
func roomKnockProxyPath(code string, gen int64, r *http.Request) string {
	q := url.Values{}
	q.Set("gen", strconv.FormatInt(gen, 10))
	q.Set("name", r.URL.Query().Get("name"))
	if src := remoteIP(r.RemoteAddr); src.IsValid() {
		q.Set("src", src.String())
	}
	return "/internal/room/" + code + roomKnockSuffix + "?" + q.Encode()
}

// handleInternalRoomKnock is the home's side of a proxied knock: the
// internal routes' fence (404 no wiring, 401 bad PSK, 404 not the home, 409
// stale generation), then the knock gate.
func (s *Server) handleInternalRoomKnock(w http.ResponseWriter, r *http.Request) {
	const route = "internal-room-knock"
	if s.rejectedDraining(w, route) {
		return
	}
	rc := s.roomClusterWiring()
	reg := s.roomRegistry()
	if rc == nil || reg == nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	q := r.URL.Query()
	if subtle.ConstantTimeCompare([]byte(q.Get("psk")), []byte(s.cfg.InternalPSK)) != 1 {
		s.metrics.Connection(route, metrics.OutcomeUnauthorized)
		s.log.Warn("internal room knock unauthorized: bad PSK", "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	norm, err := rooms.NormalizeCode(r.PathValue("code"))
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	heldGen, held := rc.store.Holding(norm)
	if !held {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	gen, err := strconv.ParseInt(q.Get("gen"), 10, 64)
	if err != nil || gen != heldGen {
		s.metrics.Connection(route, metrics.OutcomeConflict)
		w.WriteHeader(http.StatusConflict)
		return
	}
	src, _ := netip.ParseAddr(q.Get("src"))
	if err := reg.CheckKnock(norm, q.Get("name"), src); err != nil {
		s.refuseKnock(w, r, route, norm, err)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("internal room knock upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	s.serveKnockSession(sess, reg, norm, route, q.Get("name"), src)
}

// serveKnockSession runs one knock to completion on the room's home.
func (s *Server) serveKnockSession(sess *webtransport.Session, reg *roomsrv.Registry, code, route, name string, src netip.Addr) {
	defer s.trackSession(sess)()
	// A lease loss closes this room's sessions with 4002; the app knocks
	// again wherever the room lands (docs/100 §5.3).
	defer s.trackRoomSession(code, sess)()
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	// No knocker address beside the room (docs/100 §6).
	log := s.log.With("route", route, "room_key", s.broadcastKey(code))

	ctx := sess.Context()
	openCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	stream, err := sess.OpenUniStreamSync(openCtx)
	cancel()
	if err != nil {
		log.Warn("room knock: stream open failed", "err", err)
		sess.CloseWithError(roomCloseBadRequest, "no knock stream")
		return
	}
	conn := &peekConn{stream: stream, sess: sess}
	k, err := reg.Knock(code, name, src, conn)
	if err != nil {
		status, _ := roomKnockStatus(err)
		conn.Close(uint32(status), "knock refused")
		log.Warn("room knock rejected post-upgrade", "err", err)
		return
	}
	defer k.Leave()
	go s.refusePeekerStreams(ctx, sess)
	log.Debug("room knock started")
	select {
	case <-ctx.Done():
	case <-k.Done():
	}
	log.Debug("room knock ended", "reason", sessionEndReason(ctx, context.Cause(ctx)))
}
