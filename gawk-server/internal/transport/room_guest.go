package transport

import (
	"net/http"
	"net/netip"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

// roomGuestRoute is what differs between the two routes someone OUTSIDE a
// room dials: a peek (room_peek.go) and a knock (room_knock.go). Everything
// before each one's own gate is the same and lives in admitRoomGuest.
type roomGuestRoute struct {
	route string // the metrics route
	what  string // the noun in log lines: "room peek"
	// acquire takes the address's slot in the route's per-address cap.
	acquire func(reg *roomsrv.Registry, src netip.Addr) (release func(), err error)
	// proxyPath is the internal route on the room's home pod; proxyRoute
	// its metrics route here.
	proxyPath  func(code string, gen int64, r *http.Request) string
	proxyRoute string
}

var (
	roomPeekRoute = roomGuestRoute{
		route: "room-peek", what: "room peek",
		acquire: (*roomsrv.Registry).AcquirePeekAddr,
		proxyPath: func(code string, gen int64, r *http.Request) string {
			return roomPeekProxyPath(code, gen, peekAsks(r))
		},
		proxyRoute: "room-peek-proxy",
	}
	roomKnockRoute = roomGuestRoute{
		route: "room-knock", what: "room knock",
		acquire:    (*roomsrv.Registry).AcquireKnockAddr,
		proxyPath:  roomKnockProxyPath,
		proxyRoute: "room-knock-proxy",
	}
)

// admitRoomGuest runs the gates a peek and a knock share, in the order the
// two handlers always ran them: draining, the rate limit, the IP ban, a
// registry and a code, the PoP rule, the per-address cap and the cluster
// route. ok false means it answered. Otherwise the room is served by this
// pod, code is normalized, and the caller owes release() when its session
// ends.
func (s *Server) admitRoomGuest(w http.ResponseWriter, r *http.Request, g roomGuestRoute) (reg *roomsrv.Registry, code string, release func(), ok bool) {
	if s.rejectedDraining(w, g.route) {
		return nil, "", nil, false
	}
	if s.rateLimited(r) {
		w.WriteHeader(http.StatusTooManyRequests)
		return nil, "", nil, false
	}
	if s.roomRejectBanned(w, r, g.route) {
		return nil, "", nil, false
	}
	reg = s.roomRegistry()
	code = r.PathValue("code")
	if reg == nil || code == "" {
		s.metrics.Connection(g.route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return nil, "", nil, false
	}
	// A code that does not normalize stays as typed and 404s in the
	// route's own gate.
	if norm, err := rooms.NormalizeCode(code); err == nil {
		code = norm
	}
	// A linked PoP sends joins of a room it does not hold to the home fleet
	// over its link (room_link.go). The link carries neither a peek nor a
	// knock (docs/100 §5.7), so such a room is not reachable here: 404, and
	// the app joins as it did before. A room the PoP holds itself is served.
	if s.peekGoesHome(reg, code) {
		s.metrics.Connection(g.route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return nil, "", nil, false
	}
	release, err := g.acquire(reg, s.peekSource(r))
	if err != nil {
		s.metrics.Connection(g.route, metrics.OutcomeLimitRejected)
		s.log.Warn(g.what+" rejected: address at its limit", "remote", r.RemoteAddr, "origin", r.Header.Get("Origin"))
		w.WriteHeader(http.StatusTooManyRequests)
		return nil, "", nil, false
	}
	if s.guestHomedElsewhere(w, r, code, g) {
		release() // held for as long as the proxied session ran
		return nil, "", nil, false
	}
	return reg, code, release, true
}

// guestHomedElsewhere is admitRoomGuest's cluster gate: roomHomedElsewhere
// without the adoption. True means it answered: proxied to the room's live
// home, or 404 because the room has a CR and no pod holds it. A join would
// adopt such a room; a peek or a knock must not, since adopting arms a fresh
// empty grace and neither keeps a room alive. The app then joins as it did
// before peeks, and that join adopts. False means serve locally: this pod
// holds the room, or there is no CR and the local registry decides.
func (s *Server) guestHomedElsewhere(w http.ResponseWriter, r *http.Request, code string, g roomGuestRoute) bool {
	rc := s.roomClusterWiring()
	if rc == nil {
		return false
	}
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return false
	}
	switch route, home, _ := rc.routeHome(r.Context(), norm, false); route {
	case homeLocal:
		return false
	case homeRemote:
		s.proxyRoomUni(w, r, rc, norm, home, g.proxyPath(norm, home.Generation, r), g.proxyRoute)
		return true
	}
	s.metrics.Connection(g.route, metrics.OutcomeNotFound)
	s.log.Info(g.what+": no live home, not adopting", "room_key", s.broadcastKey(norm))
	w.WriteHeader(http.StatusNotFound)
	return true
}

// upgrade turns r into a WebTransport session. ok false means it answered:
// Upgrade writes no status on failure, and without an explicit one the
// client would see an implicit 200 and believe it connected. The failure is
// counted under route and logged as "<what> upgrade failed".
//
// A handler that must undo something when the upgrade fails (a claimed
// publisher, a dialed upstream) does that BEFORE the status is written, so
// it keeps its own block and does not use this.
func (s *Server) upgrade(w http.ResponseWriter, r *http.Request, route, what string, status int) (*webtransport.Session, bool) {
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn(what+" upgrade failed", "err", err)
		w.WriteHeader(status)
		return nil, false
	}
	return sess, true
}
