package transport

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Cluster-mode rooms (docs/44 §4.5). A public CONNECT /room/{code} on a pod
// not holding the room is either proxied — an internal session to the
// holder's /internal/room/{code} (cluster PSK + lease generation), the
// client's one bidirectional stream piped both ways — or, when the lease is
// absent, released or stale, adopted: force-take with generation CAS,
// rebuild from the CR, serve locally. Either way the holder sees one control
// stream per participant, so the registry has one code path. Reachable only
// with -rooms and -cluster-mode.

// RoomCluster is the transport's slice of *roomcluster.Store.
type RoomCluster interface {
	// Holding reports whether this pod holds the room's lease and at which
	// generation — the internal route's 404/409 fence.
	Holding(code string) (int64, bool)
	// Resolve returns the room's current home from the informer cache.
	Resolve(code string) (roomcluster.Home, bool)
	// Adopt takes the room over when its lease is not live; a live foreign
	// home is roomcluster.ErrHeldElsewhere.
	Adopt(ctx context.Context, code string) error
	// ReleaseAll releases this pod's room leases (the drain).
	ReleaseAll(ctx context.Context)
	// Lookup returns the room's CR from the informer cache (R89: a pod that
	// is not the home reads the camera setting, the home's lease generation
	// and the deny-list from it).
	Lookup(code string) (*rooms.Room, bool)
	// Addr is this pod's internal address, as its room leases advertise it.
	Addr() string
	// DenyCameraViewer writes a participant's camera denial to the room's
	// CR status (docs/93 D22). Best-effort with retries; it may block on
	// the API server, so call it off the caller's path.
	DenyCameraViewer(code string, generation int64, participant uint16, until time.Time)
}

// roomClusterWiring is everything SetRoomCluster installs, published as one
// atomic pointer for the reason clusterWiring is.
type roomClusterWiring struct {
	store   RoomCluster
	podName string
	dial    roomProxyDialer
	// vouch sends a PoP's vouched wall op to the wall's home pod (R74,
	// room_link.go).
	vouch roomVoucher
	// camera sends one camera call to another pod (R89, camera.go).
	camera cameraPoster
}

// roomProxyUpstream is one internal session to a room's home.
type roomProxyUpstream struct {
	sess *webtransport.Session
	d    *webtransport.Transport
}

func (u *roomProxyUpstream) close(code uint32, reason string) {
	_ = u.sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
	_ = u.d.Close()
}

// roomProxyDialer opens the internal room session. A pre-upgrade rejection
// by the home comes back as a non-zero status with the error, so the
// receiving pod can answer the participant with the same status.
type roomProxyDialer func(ctx context.Context, addr, path string) (status int, up *roomProxyUpstream, err error)

// newRoomProxyDialer is newEdgeDialer's twin for room control (same TLS,
// timers, PSK and internal Origin).
func newRoomProxyDialer(serverName, psk string, rootCAs *x509.CertPool) roomProxyDialer {
	return func(ctx context.Context, addr, path string) (int, *roomProxyUpstream, error) {
		d := &webtransport.Transport{
			TLSClientConfig: &tls.Config{ServerName: serverName, RootCAs: rootCAs},
			QUICConfig: &quic.Config{
				EnableDatagrams:                  true,
				EnableStreamResetPartialDelivery: true,
				MaxIdleTimeout:                   edgeIdleTimeout,
				KeepAlivePeriod:                  edgeKeepAlive,
			},
		}
		target := "https://" + addr + path + "&psk=" + url.QueryEscape(psk)
		rsp, sess, err := d.Dial(ctx, target, http.Header{"Origin": []string{internalEdgeOrigin}})
		if err != nil {
			_ = d.Close()
			if rsp != nil {
				return rsp.StatusCode, nil, fmt.Errorf("internal room dial to %s: status %d: %w", addr, rsp.StatusCode, err)
			}
			return 0, nil, err
		}
		return 0, &roomProxyUpstream{sess: sess, d: d}, nil
	}
}

// SetRoomCluster installs the room store. Call after SetCluster
// (the drain hook chains onto the lease release) and before Run.
func (s *Server) SetRoomCluster(rc RoomCluster, podName string) {
	s.roomCluster.Store(&roomClusterWiring{
		store:   rc,
		podName: podName,
		dial:    newRoomProxyDialer(s.cfg.InternalServerName, s.cfg.InternalPSK, nil),
		vouch:   newRoomVoucher(s.cfg.InternalServerName, s.cfg.InternalPSK, nil),
		camera:  newCameraPoster(s.cfg.InternalServerName, s.cfg.InternalPSK, nil),
	})
	prev := s.onDrain
	s.onDrain = func() {
		if prev != nil {
			prev()
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		rc.ReleaseAll(ctx)
	}
}

func (s *Server) roomClusterWiring() *roomClusterWiring { return s.roomCluster.Load() }

// roomHomedElsewhere is handleRoom's cluster gate. True means it answered
// the request itself (proxied or rejected); false means serve locally — this
// pod holds or just adopted the room, or no CR exists and the local registry
// decides.
func (s *Server) roomHomedElsewhere(w http.ResponseWriter, r *http.Request, code string) bool {
	return s.homedElsewhere(w, r, code, s.proxyRoom)
}

// homedElsewhere is the cluster gate both room-scoped routes share: a public
// room join and a bridge's voice session link (voice_session.go) take the
// same route to the room's home, differing only in how they are proxied.
func (s *Server) homedElsewhere(w http.ResponseWriter, r *http.Request, code string,
	proxy func(http.ResponseWriter, *http.Request, *roomClusterWiring, string, roomcluster.Home)) bool {
	rc := s.roomClusterWiring()
	if rc == nil {
		return false
	}
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return false
	}
	switch route, home, err := rc.routeHome(r.Context(), norm, true); route {
	case homeLocal:
		return false
	case homeAdopted:
		s.metrics.Connection("room-adopt", metrics.OutcomeAccepted)
		return false
	case homeRemote:
		proxy(w, r, rc, norm, home)
		return true
	case homeContended:
		s.metrics.Connection("room-adopt", metrics.OutcomeConflict)
		w.WriteHeader(http.StatusServiceUnavailable)
		return true
	case homeGone:
		s.metrics.Connection("room-adopt", metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return true
	default:
		s.metrics.Connection("room-adopt", metrics.OutcomeError)
		s.log.Warn("room adoption failed", "room_key", s.broadcastKey(norm), "err", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return true
	}
}

// homeRoute is where a room-scoped request is served (docs/44 §4.5).
type homeRoute int

const (
	// homeLocal: this pod serves it. It holds the room's home lease, or the
	// room has no CR and the local registry decides.
	homeLocal homeRoute = iota
	// homeAdopted: homeLocal, by an adoption this call just made.
	homeAdopted
	// homeRemote: another pod holds a live lease; the Home says where.
	homeRemote
	// homeNone: nobody holds it and the caller does not adopt.
	homeNone
	// homeContended: the adoption lost its race and no live holder showed.
	homeContended
	// homeGone: the CR vanished under the adoption.
	homeGone
	// homeFailed: the adoption failed; the error says how.
	homeFailed
)

// routeHome decides where a request for a room is served: here, on the pod
// that holds its live home lease, or, for a caller that adopts, here after
// taking a lease nobody holds (absent, released or stale). A join and a
// PoP's wall vouch adopt; a peek and a knock keep no room alive and do not.
//
// The decision was written out in each of those callers.
func (rc *roomClusterWiring) routeHome(ctx context.Context, norm string, adopt bool) (homeRoute, roomcluster.Home, error) {
	if _, held := rc.store.Holding(norm); held {
		return homeLocal, roomcluster.Home{}, nil
	}
	home, found := rc.store.Resolve(norm)
	if !found {
		return homeLocal, roomcluster.Home{}, nil
	}
	elsewhere := func(h roomcluster.Home) bool { return h.Live && h.Holder != rc.podName }
	if elsewhere(home) {
		return homeRemote, home, nil
	}
	if !adopt {
		return homeNone, roomcluster.Home{}, nil
	}
	switch err := rc.store.Adopt(ctx, norm); {
	case err == nil:
		return homeAdopted, roomcluster.Home{}, nil
	case errors.Is(err, roomcluster.ErrHeldElsewhere):
		// Lost the race to another pod: it is the home now.
		if home, ok := rc.store.Resolve(norm); ok && elsewhere(home) {
			return homeRemote, home, nil
		}
		return homeContended, roomcluster.Home{}, nil
	case errors.Is(err, roomcluster.ErrNotFound):
		return homeGone, roomcluster.Home{}, nil
	default:
		return homeFailed, roomcluster.Home{}, err
	}
}

// roomProxyPath builds the internal route: the participant's own query
// (creator token, attach secret, nickname fallback) forwarded untouched,
// plus the lease generation. The PSK is the dialer's to add.
func roomProxyPath(code string, gen int64, q url.Values) string {
	fwd := url.Values{}
	for k, v := range q {
		// vouch is set only by a link stream's pipe (popVouchPath), never
		// carried over from a public request.
		if k == "psk" || k == "gen" || k == popVouchParam {
			continue
		}
		fwd[k] = v
	}
	fwd.Set("gen", strconv.FormatInt(gen, 10))
	return "/internal/room/" + code + "?" + fwd.Encode()
}

// proxyRoom forwards one participant's control session to the home pod.
func (s *Server) proxyRoom(w http.ResponseWriter, r *http.Request, rc *roomClusterWiring, code string, home roomcluster.Home) {
	const route = "room-proxy"
	log := s.log.With("route", route, "room_key", s.broadcastKey(code), "home", home.Holder)
	dialCtx, cancel := context.WithTimeout(r.Context(), edgeAttachTimeout)
	status, up, err := rc.dial(dialCtx, home.Addr, roomProxyPath(code, home.Generation, r.URL.Query()))
	cancel()
	if err != nil {
		if status != 0 {
			// The home answered pre-upgrade: pass its status through.
			s.metrics.Connection(route, metrics.OutcomeUnauthorized)
			log.Info("room proxy: home rejected pre-upgrade", "status", status)
			w.WriteHeader(status)
			return
		}
		// Dead upstream, but the lease is still live by the cache's clock,
		// so not adoptable yet; the client's reconnect adopts after staleness.
		s.metrics.Connection(route, metrics.OutcomeError)
		log.Warn("room proxy: home unreachable", "err", err)
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		up.close(0, "participant upgrade failed")
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		log.Warn("room proxy upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	defer s.trackSession(sess)()
	s.sendSessionNotices(sess, r, kindRoom)
	defer s.trackProxied(code, home.Kind)()
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	log = log.With("remote", sess.RemoteAddr())

	ctx := r.Context()
	helloCtx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	client, err := sess.AcceptStream(helloCtx)
	cancel()
	if err != nil {
		log.Warn("room proxy: participant opened no control stream", "err", err)
		sess.CloseWithError(roomCloseBadRequest, "no control stream")
		up.close(0, "participant left")
		return
	}
	upstream, err := up.sess.OpenStreamSync(ctx)
	if err != nil {
		log.Warn("room proxy: upstream stream open failed", "err", err)
		sess.CloseWithError(webtransport.SessionErrorCode(wire.CloseCodeServerDraining), "room home lost")
		up.close(0, "stream open failed")
		return
	}
	log.Info("room proxy session started", "generation", home.Generation)

	// Pipe both ways; whichever side ends first decides the other's fate.
	// The participant leaving closes the upstream cleanly. The upstream
	// ending closes the participant with the home's own code when it sent
	// one (RoomEnded 4007 must reach the client to be terminal), else with
	// the non-terminal draining code so it reconnects wherever the room
	// lands. The copies are raced: a quiet room sends nothing that would
	// fail against a dead participant, so waiting on home→participant
	// alone would leave a departed participant on the roster.
	fromClient := make(chan error, 1)
	go func() {
		_, err := io.Copy(upstream, client)
		fromClient <- err
	}()
	fromHome := make(chan error, 1)
	go func() {
		_, err := io.Copy(client, upstream)
		fromHome <- err
	}()
	participantLeft := func(err error) {
		log.Info("room proxy session ended", "reason", sessionEndReason(ctx, err))
		sess.CloseWithError(0, "")
		up.close(0, "participant left")
	}
	select {
	case err := <-fromClient:
		participantLeft(err)
	case upErr := <-fromHome:
		select {
		case err := <-fromClient:
			// Both ended at once: a dead participant also fails the
			// home→participant write.
			participantLeft(err)
			return
		default:
		}
		code, reason := uint32(wire.CloseCodeServerDraining), "room home lost"
		if se := upstreamSessionError(upErr, func() error { return sessionCloseError(up.sess, time.Second) }); se != nil {
			code, reason = uint32(se.ErrorCode), "room home closed"
		}
		log.Info("room proxy upstream ended", "close_code", code, "err", upErr)
		sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
		up.close(0, "")
	}
}

// handleInternalRoom is the home's side of proxying. Gates, in order: 404
// without cluster wiring, 401 bad PSK, 404 not the home, 409 stale
// generation, then the ordinary join gate (CheckJoin with the forwarded
// params) and serveRoomSession. No rate limit or ban check: the proxying pod
// already applied both.
func (s *Server) handleInternalRoom(w http.ResponseWriter, r *http.Request) {
	const route = "internal-room"
	if s.rejectedDraining(w, route) {
		return
	}
	reg, norm, ok := s.internalHomeGate(w, r, route, "internal room")
	if !ok {
		return
	}
	q := r.URL.Query()
	// The home's verdict is the gate (docs/100 D26): the pass is checked
	// here, against this pod's epoch and revocations, never a proxy's copy.
	grants, err := reg.CheckJoinWith(norm, joinCreds(q))
	if err != nil {
		status, outcome := roomJoinStatus(err)
		s.metrics.Connection(route, outcome)
		s.log.Warn("internal room join rejected pre-upgrade", "room_key", s.broadcastKey(norm), "status", status, "err", err)
		w.WriteHeader(status)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUpgradeFailed)
		s.log.Warn("internal room upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if pop := q.Get(popVouchParam); pop != "" {
		// PSK-gated: the pipe from the pod a PoP's link stream reached.
		grants.VouchedBy = s.popVouch(pop)
	}
	s.serveRoomSession(r, sess, reg, norm, grants, nil)
}

// HandleRoomLeaseLost is the store's OnLeaseLost dispatch: this pod's copy of
// the room is stale. The registry closes every session of the room with the
// non-terminal draining code, so they reconnect wherever the room now lives,
// and drops the local copy so a later adoption rebuilds from the CR
// (roomsrv.Registry.Rehome, which also says why the order matters).
func (s *Server) HandleRoomLeaseLost(code string) {
	norm, err := rooms.NormalizeCode(code)
	if err != nil {
		return
	}
	if reg := s.roomRegistry(); reg != nil {
		reg.Rehome(norm)
	}
	s.log.Info("room lease lost: local copy dropped, its sessions closed to reconnect", "room_key", s.broadcastKey(norm))
}

// proxiedRoom is the /statusz view of one proxied room on this pod.
type proxiedRoom struct {
	kind     string
	sessions int
}

// trackProxied counts one forwarded control session for /statusz and the
// gawk_room_proxied_sessions gauge.
func (s *Server) trackProxied(code, kind string) func() {
	s.sessMu.Lock()
	if s.proxiedRooms == nil {
		s.proxiedRooms = make(map[string]*proxiedRoom)
	}
	p := s.proxiedRooms[code]
	if p == nil {
		p = &proxiedRoom{kind: kind}
		s.proxiedRooms[code] = p
	}
	p.sessions++
	s.sessMu.Unlock()
	return func() {
		s.sessMu.Lock()
		if p := s.proxiedRooms[code]; p != nil {
			p.sessions--
			if p.sessions <= 0 {
				delete(s.proxiedRooms, code)
			}
		}
		s.sessMu.Unlock()
	}
}

// RoomStats is the /statusz + metrics rooms source: the registry's "home"
// rows plus one "proxy" row per room this pod forwards, keyed by the same
// HMAC. Nil with -rooms off. Implements ops.RoomStatsSource and
// metrics.RoomStatsSource.
func (s *Server) RoomStats() map[string]roomsrv.RoomStats {
	reg := s.roomRegistry()
	if reg == nil {
		return nil
	}
	out := reg.Stats()
	s.sessMu.Lock()
	for code, p := range s.proxiedRooms {
		key := s.broadcastKey(code)
		if _, home := out[key]; home {
			continue
		}
		out[key] = roomsrv.RoomStats{Kind: p.kind, Participants: p.sessions, Role: "proxy"}
	}
	s.sessMu.Unlock()
	return out
}

// TotalStats forwards the registry's totals (metrics.RoomStatsSource).
func (r roomStatsSource) TotalStats() roomsrv.Totals {
	if reg := r.s.roomRegistry(); reg != nil {
		return reg.TotalStats()
	}
	return roomsrv.Totals{}
}

// RoomStatsSource returns the rooms stats source for the ops endpoint and
// the metrics collector, or a nil interface when rooms are off (a typed nil
// would render an empty section).
func (s *Server) RoomStatsSource() metrics.RoomStatsSource {
	if s.roomRegistry() == nil {
		return nil
	}
	return roomStatsSource{s}
}

// internalHomeGate is the fence every pod-to-pod room route passes before it
// does anything for the caller (docs/44 §4.5): the cluster wiring and the
// registry exist, the fleet PSK matches, the code is one, this pod holds
// the room's home lease, and the caller dialled the generation it holds, so
// a pod that lost the lease a moment ago answers nothing for the room. It
// writes the refusal and reports ok=false, or returns the registry and the
// normalized code. what names the route in the logs.
//
// It was written out in each of the five handlers, and the copies had
// drifted in which refusals they counted and logged.
func (s *Server) internalHomeGate(w http.ResponseWriter, r *http.Request, route, what string) (reg *roomsrv.Registry, code string, ok bool) {
	rc := s.roomClusterWiring()
	reg = s.roomRegistry()
	if rc == nil || reg == nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return nil, "", false
	}
	q := r.URL.Query()
	if subtle.ConstantTimeCompare([]byte(q.Get("psk")), []byte(s.cfg.InternalPSK)) != 1 {
		s.metrics.Connection(route, metrics.OutcomeUnauthorized)
		s.log.Warn(what+" unauthorized: bad PSK", "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusUnauthorized)
		return nil, "", false
	}
	norm, err := rooms.NormalizeCode(r.PathValue("code"))
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return nil, "", false
	}
	heldGen, held := rc.store.Holding(norm)
	if !held {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		s.log.Warn(what+" rejected: not home", "room_key", s.broadcastKey(norm), "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusNotFound)
		return nil, "", false
	}
	if gen, err := strconv.ParseInt(q.Get("gen"), 10, 64); err != nil || gen != heldGen {
		s.metrics.Connection(route, metrics.OutcomeConflict)
		s.log.Warn(what+" rejected: stale generation", "room_key", s.broadcastKey(norm),
			"remote", r.RemoteAddr, "got", q.Get("gen"), "held", heldGen)
		w.WriteHeader(http.StatusConflict)
		return nil, "", false
	}
	return reg, norm, true
}
