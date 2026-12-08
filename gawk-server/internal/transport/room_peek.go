package transport

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Peek sessions (R91 CL9, docs/95 §5.9). CONNECT /room/{code}/peek looks at
// a room without joining it: the relay opens one unidirectional stream and
// writes RoomPeek records on it (who is there, and whether the room has
// cameras and voice) until the peeker goes, the room ends, or the peek
// reaches its age. The peeker sends nothing: a stream it opens is a protocol
// error and closes the session.
//
// The route is its own path, not a parameter of the join route, so that a
// relay built before it answers 404: `/room/{code}?peek=1` would be a join
// there, and the person looking would be in the room.
//
// No session notices are sent on a peek (sendSessionNotices): its one
// incoming stream is the peek stream, and a peeker follows no local relay
// offer.

// roomPeekSuffix is what follows the code on both peek routes.
const roomPeekSuffix = "/peek"

// handleRoomPeek is CONNECT /room/{code}/peek. Gates, each before the
// upgrade and in the join route's order: 503 draining, 429 rate limit, 451
// banned address, 404 without a registry, then 404 on a linked PoP for a
// room it sends home (below), 429 -room-max-peeks-per-ip, the cluster gate
// (proxied to the room's home; 404 when no pod holds it, since a peek adopts
// nothing), 404 unknown room, 429 -room-max-peeks, and 403 when the upgrade
// refuses the Origin. An unknown code is answered exactly
// as the join route answers it, behind the same rate limiter, so a peek is
// no cheaper a way to guess codes than a join.
func (s *Server) handleRoomPeek(w http.ResponseWriter, r *http.Request) {
	const route = "room-peek"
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
	// A linked PoP sends joins of a room it does not hold to the home fleet
	// over its link (room_link.go). The link carries no peek, so such a
	// room is not peekable here: 404, and the app joins as it did before.
	// A room the PoP holds itself is served below.
	if s.peekGoesHome(reg, code) {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	release, err := reg.AcquirePeekAddr(s.peekSource(r))
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeLimitRejected)
		s.log.Warn("room peek rejected: address at its limit", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	defer release()
	if s.peekHomedElsewhere(w, r, code) {
		return
	}
	if err := reg.CheckPeek(code); err != nil {
		status, outcome := roomPeekStatus(err)
		s.metrics.Connection(route, outcome)
		s.log.Warn("room peek rejected pre-upgrade", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"),
			"room_key", s.broadcastKey(code), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("room peek upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden) // never an implicit 200
		return
	}
	s.servePeekSession(r, sess, reg, code, route, peekAsks(r))
}

// peekAsks: the peek understands Ask to join (?ask=1, R97 docs/100 D14),
// so it may be told the room asks.
func peekAsks(r *http.Request) bool { return r.URL.Query().Get("ask") == "1" }

// roomPeekStatus maps CheckPeek's sentinels onto statuses: the join route's
// 404 for an unknown room, and 429 for a peek limit as for a full room.
func roomPeekStatus(err error) (int, string) {
	switch {
	case errors.Is(err, roomsrv.ErrNotFound):
		return http.StatusNotFound, metrics.OutcomeNotFound
	case errors.Is(err, roomsrv.ErrPeekLimit):
		return http.StatusTooManyRequests, metrics.OutcomeLimitRejected
	}
	return http.StatusInternalServerError, metrics.OutcomeError
}

// peekSource is the address a peek is counted against for
// -room-max-peeks-per-ip, with callSource's exemptions (loopback and
// -trusted-cidrs, the connection rate limiter's own).
func (s *Server) peekSource(r *http.Request) netip.Addr { return s.callSource(r) }

// peekGoesHome reports whether this relay is a linked PoP that would send a
// join of code to the home fleet.
func (s *Server) peekGoesHome(reg *roomsrv.Registry, code string) bool {
	fwd := s.roomForwarderOrNil()
	if fwd == nil {
		return false
	}
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return false
	}
	_, local := reg.Lookup(norm)
	return fwd.ForwardRoom(norm, local)
}

// peekHomedElsewhere is handleRoomPeek's cluster gate, roomHomedElsewhere
// without the adoption. True means it answered: proxied to the room's live
// home, or 404 because the room has a CR and no pod holds it. A join would
// adopt such a room; a peek must not, since adopting arms a fresh empty
// grace and a peek keeps no room alive. The app then joins as it did before
// peeks, and that join adopts. False means serve locally: this pod holds the
// room, or there is no CR and the local registry decides.
func (s *Server) peekHomedElsewhere(w http.ResponseWriter, r *http.Request, code string) bool {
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
		s.proxyRoomPeek(w, r, rc, norm, home)
		return true
	}
	s.metrics.Connection("room-peek", metrics.OutcomeNotFound)
	s.log.Info("room peek: no live home, not adopting", "room_key", s.broadcastKey(norm))
	w.WriteHeader(http.StatusNotFound)
	return true
}

// roomPeekProxyPath is the internal peek route. Of the peeker's own query
// only ask=1 (R97) is forwarded.
func roomPeekProxyPath(code string, gen int64, ask bool) string {
	p := "/internal/room/" + code + roomPeekSuffix + "?gen=" + strconv.FormatInt(gen, 10)
	if ask {
		p += "&ask=1"
	}
	return p
}

// proxyRoomPeek forwards one peek to the room's home pod and pipes the
// home's records to the peeker as bytes. A home built before peeks answers
// its 404, which passes through like every pre-upgrade status.
func (s *Server) proxyRoomPeek(w http.ResponseWriter, r *http.Request, rc *roomClusterWiring, code string, home roomcluster.Home) {
	s.proxyRoomUni(w, r, rc, code, home, roomPeekProxyPath(code, home.Generation, peekAsks(r)), "room-peek-proxy")
}

// proxyRoomUni pipes one relay→client unidirectional session (a peek, or a
// knock since R97) from the room's home pod to the client as bytes.
func (s *Server) proxyRoomUni(w http.ResponseWriter, r *http.Request, rc *roomClusterWiring, code string, home roomcluster.Home, path, route string) {
	log := s.log.With("route", route, "room_key", s.broadcastKey(code), "home", home.Holder)
	dialCtx, cancel := context.WithTimeout(r.Context(), edgeAttachTimeout)
	status, up, err := rc.dial(dialCtx, home.Addr, path)
	cancel()
	if err != nil {
		if status != 0 {
			s.metrics.Connection(route, metrics.OutcomeUnauthorized)
			log.Info("room peek proxy: home rejected pre-upgrade", "status", status)
			w.WriteHeader(status)
			return
		}
		s.metrics.Connection(route, metrics.OutcomeError)
		log.Warn("room peek proxy: home unreachable", "err", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		up.close(0, "peeker upgrade failed")
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		log.Warn("room peek proxy upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	defer s.trackSession(sess)()
	s.metrics.Connection(route, metrics.OutcomeAccepted)

	ctx := sess.Context()
	openCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	upstream, err := up.sess.AcceptUniStream(openCtx)
	var client *webtransport.SendStream
	if err == nil {
		client, err = sess.OpenUniStreamSync(openCtx)
	}
	cancel()
	if err != nil {
		log.Warn("room peek proxy: stream setup failed", "err", err)
		sess.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeServerDraining), "room home lost")
		up.close(0, "stream setup failed")
		return
	}
	go s.refusePeekerStreams(ctx, sess)

	fromHome := make(chan error, 1)
	go func() {
		_, err := io.Copy(client, upstream)
		fromHome <- err
	}()
	select {
	case <-ctx.Done():
		// The peeker left, or broke the protocol and was closed.
		up.close(0, "peeker left")
	case upErr := <-fromHome:
		if ctx.Err() != nil {
			up.close(0, "peeker left")
			return
		}
		// The home's own code when it sent one (4007 after the ended
		// record, 408 at the peek's age), else the non-terminal 4002.
		code, reason := uint32(wire.CloseCodeServerDraining), "room home lost"
		var se *webtransport.SessionError
		if errors.As(upErr, &se) {
			code, reason = uint32(se.ErrorCode), "room home closed"
		} else if err := peekUpstreamCloseError(up.sess); err != nil {
			code, reason = uint32(err.ErrorCode), "room home closed"
		}
		log.Info("room peek proxy upstream ended", "close_code", code, "err", upErr)
		sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
		up.close(0, "")
	}
}

// peekUpstreamCloseError asks a closed upstream session for its close
// error: the read that noticed the close may have returned a bare EOF or a
// stream error instead (docs/gotchas.md, "Go clients do read the code, but
// not from every call").
func peekUpstreamCloseError(sess *webtransport.Session) *webtransport.SessionError {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, err := sess.AcceptUniStream(ctx)
	var se *webtransport.SessionError
	if errors.As(err, &se) {
		return se
	}
	return nil
}

// handleInternalRoomPeek is the home's side of a proxied peek. Gates, as on
// /internal/room: 404 without cluster wiring, 401 bad PSK, 404 not the home,
// 409 stale generation, then the peek gate and the session. No rate limit,
// ban check or per-address cap: the proxying pod applied them where the
// peeker's address is visible.
func (s *Server) handleInternalRoomPeek(w http.ResponseWriter, r *http.Request) {
	const route = "internal-room-peek"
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
		s.log.Warn("internal room peek unauthorized: bad PSK", "remote", r.RemoteAddr)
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
	if err := reg.CheckPeek(norm); err != nil {
		status, outcome := roomPeekStatus(err)
		s.metrics.Connection(route, outcome)
		s.log.Warn("internal room peek rejected pre-upgrade", "room_key", s.broadcastKey(norm), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("internal room peek upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	s.servePeekSession(r, sess, reg, norm, route, peekAsks(r))
}

// servePeekSession runs one peek to completion on the room's home: open the
// stream, register with the registry (which writes the first RoomPeek), and
// wait for either side to end it.
func (s *Server) servePeekSession(r *http.Request, sess *webtransport.Session, reg *roomsrv.Registry, code, route string, wantAsk bool) {
	defer s.trackSession(sess)()
	// A lease loss closes this room's sessions with 4002; a peek goes with
	// them and looks again wherever the room lands.
	defer s.trackRoomSession(code, sess)()
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	log := s.log.With("remote", sess.RemoteAddr(), "route", route, "room_key", s.broadcastKey(code))

	ctx := sess.Context()
	openCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	stream, err := sess.OpenUniStreamSync(openCtx)
	cancel()
	if err != nil {
		log.Warn("room peek: stream open failed", "err", err)
		sess.CloseWithError(roomCloseBadRequest, "no peek stream")
		return
	}
	conn := &peekConn{stream: stream, sess: sess}
	p, err := reg.PeekWith(code, wantAsk, conn)
	if err != nil {
		// The room ended, or its last peek slot went, between the gate and
		// here: the status as the close code, as a join's is.
		status, _ := roomPeekStatus(err)
		conn.Close(uint32(status), "peek refused")
		log.Warn("room peek rejected post-upgrade", "err", err)
		return
	}
	defer p.Leave()
	go s.refusePeekerStreams(ctx, sess)
	log.Debug("room peek started")
	select {
	case <-ctx.Done():
	case <-p.Done():
	}
	logPeekEnd(log, ctx)
}

func logPeekEnd(log *slog.Logger, ctx context.Context) {
	log.Debug("room peek ended", "reason", sessionEndReason(ctx, ctx.Err()))
}

// refusePeekerStreams closes a peek whose client opens a stream of either
// kind: a peeker has nothing to say, so a hello or a command is a protocol
// error (400), never read and never answered. It returns when the session
// ends.
func (s *Server) refusePeekerStreams(ctx context.Context, sess *webtransport.Session) {
	refuse := func() {
		sess.CloseWithError(roomCloseBadRequest, "a peek takes no streams")
	}
	go func() {
		if _, err := sess.AcceptUniStream(ctx); err == nil {
			refuse()
		}
	}()
	if _, err := sess.AcceptStream(ctx); err == nil {
		refuse()
	}
}

// peekConn adapts a peek's send stream and session to roomsrv.Conn.
type peekConn struct {
	stream *webtransport.SendStream
	sess   *webtransport.Session
	wmu    sync.Mutex
	once   sync.Once
}

func (c *peekConn) Write(_ context.Context, record []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_ = c.stream.SetWriteDeadline(time.Now().Add(roomWriteTimeout))
	_, err := c.stream.Write(record)
	return err
}

func (c *peekConn) Close(code uint32, reason string) {
	c.once.Do(func() {
		_ = c.sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
	})
}
