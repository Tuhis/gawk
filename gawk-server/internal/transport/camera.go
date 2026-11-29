package transport

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Room cameras, the transport's half (R89, docs/93 §5.2). A camera is an
// ordinary broadcast (D1); what this file adds is the two ticket gates and
// the pod-to-pod plumbing that lets the room's home pod stay the authority
// while the camera and its viewers sit on any pod.
//
//	/publish?camera=<ticket>        The ticket is verified offline, then the
//	                                room's home consumes its nonce (locally,
//	                                or POST /internal/roomcamera/{code}).
//	                                Only then is the publish-secret gate
//	                                skipped and a broadcast minted, marked as
//	                                the room's camera on its hub and, in
//	                                cluster mode, on its origin Lease.
//	/subscribe/<id>?camera=<ticket> For a camera broadcast only. The ticket
//	                                is verified offline against the camera's
//	                                room, the room's home epoch and the
//	                                deny-list; on the home pod the registry
//	                                answers instead.
//
// Home → holder, POST /internal/camera on the pod that consumed the nonce:
// "confirm" (CameraAttach: is this broadcast the one published with that
// nonce? then it is attached) and "end" (end it with 4014).
//
// Home → every pod: a participant's revocation is written to the Room CR's
// status.cameraDenied, which every pod's informer delivers; the room's own
// end, move or cameras-off needs no write, since every pod sees the CR go,
// its lease generation rise or spec.cameras clear (HandleRoomObserved).
//
// Everything here fails closed: a pod that cannot verify, cannot reach the
// home or does not know the room's state refuses.

// Close codes and reasons a camera session is ended with.
const (
	// A camera's viewers are closed with 4014 by the hub (StopBroadcast).
	// Its publisher gets the terminal 4000: a camera never reconnects (D6),
	// and the relay never sends 4014 to a publisher (wire.go).
	cameraPublisherEndCode = wire.CloseCodeBroadcastEnded
	cameraEndedReason      = "camera ended"
	// What a camera VIEWER reads (docs/93 §5.2 step 6): the terminal 4000
	// only when its own access was revoked (its participant left or was
	// removed, or its address was banned), since nothing it holds opens the
	// camera again; 4014 whenever the camera itself is gone, the room-wide
	// ends included (the room ended or moved, its cameras were turned off),
	// which the hub also sends for every expiry of a camera hub. A stall
	// eviction is the ordinary, non-terminal 4001.
	cameraRevokedReason = "camera access ended"
	cameraViewerEndCode = wire.CloseCodeBroadcasterStopped
	// cameraRPCTimeout bounds one pod-to-pod camera call.
	cameraRPCTimeout = 5 * time.Second
	// cameraQueryParam is the ticket's query parameter on both routes.
	cameraQueryParam = "camera"
)

// cameraPublish is one camera broadcast this pod holds.
type cameraPublish struct {
	code  string
	epoch uint64
	nonce [wire.CameraNonceSize]byte
	id    string
	pub   *hub.Publisher
	// sess is the publisher session, nil once its handler returned.
	sess drainSession
	// attached is set by the home's confirm; until then timer ends the
	// broadcast at the ticket's expiry.
	attached bool
	timer    *time.Timer
}

// cameraViewer is one camera viewer session on this pod.
type cameraViewer struct {
	code  string
	epoch uint64
	pid   uint16
	// remote is the session's address, for an IP ban (HandleBanAdded).
	remote netip.Addr
	sess   drainSession
}

// cameraState is the Server's camera bookkeeping, all under mu.
type cameraState struct {
	mu      sync.Mutex
	pubs    map[[wire.CameraNonceSize]byte]*cameraPublish
	viewers map[string]map[*cameraViewer]struct{} // by room code
}

// camerasOn reports whether this relay runs with -room-cameras.
func (s *Server) camerasOn() bool { return s.cfg.Rooms && s.cfg.RoomCameras }

// --- pod-to-pod calls --------------------------------------------------------

// cameraRPC is the body of both internal camera routes.
type cameraRPC struct {
	Op string `json:"op"`
	// Ticket is the publish ticket, hex (consume).
	Ticket string `json:"ticket,omitempty"`
	// Addr is the calling pod's internal address (consume): where the home
	// sends confirm and end.
	Addr string `json:"addr,omitempty"`
	// Code, Nonce (hex) and ID name a camera to its holder (confirm, end).
	Code  string `json:"code,omitempty"`
	Nonce string `json:"nonce,omitempty"`
	ID    string `json:"id,omitempty"`
}

const (
	cameraOpConsume = "consume"
	cameraOpConfirm = "confirm"
	cameraOpEnd     = "end"
)

// cameraPoster POSTs one cameraRPC to another pod and returns its status.
type cameraPoster func(ctx context.Context, addr, pathAndQuery string, body cameraRPC) (int, error)

// newCameraPoster is the room voucher's twin (room_link.go): same server
// name, roots and PSK, HTTP/3 on the pod's listener.
func newCameraPoster(serverName, psk string, rootCAs *x509.CertPool) cameraPoster {
	tr := &http3.Transport{
		TLSClientConfig: &tls.Config{ServerName: serverName, RootCAs: rootCAs},
		QUICConfig:      &quic.Config{MaxIdleTimeout: edgeIdleTimeout, KeepAlivePeriod: edgeKeepAlive},
	}
	hc := &http.Client{Transport: tr, Timeout: cameraRPCTimeout}
	return func(ctx context.Context, addr, pathAndQuery string, body cameraRPC) (int, error) {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		sep := "?"
		if strings.Contains(pathAndQuery, "?") {
			sep = "&"
		}
		target := "https://" + addr + pathAndQuery + sep + "psk=" + url.QueryEscape(psk)
		hr, err := http.NewRequestWithContext(ctx, http.MethodPost, target, strings.NewReader(string(raw)))
		if err != nil {
			return 0, err
		}
		hr.Header.Set("Content-Type", "application/json")
		rsp, err := hc.Do(hr)
		if err != nil {
			// The URL carries the PSK: never let it reach a log.
			var ue *url.Error
			if errors.As(err, &ue) {
				err = ue.Err
			}
			return 0, fmt.Errorf("camera call to %s: %w", addr, err)
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(rsp.Body, 4096))
		_ = rsp.Body.Close()
		return rsp.StatusCode, nil
	}
}

// cameraSelf is this pod's internal address, "" on a single pod.
func (s *Server) cameraSelf() string {
	if rc := s.roomClusterWiring(); rc != nil {
		return rc.store.Addr()
	}
	return ""
}

// cameraLocal reports whether addr names this pod.
func (s *Server) cameraLocal(addr string) bool {
	return addr == "" || addr == s.cameraSelf()
}

// --- /publish?camera= --------------------------------------------------------

// decodeCameraTicket reads the ticket's lowercase hex from the query.
func decodeCameraTicket(q url.Values) ([]byte, bool) {
	v := q.Get(cameraQueryParam)
	if v == "" || len(v) > 2*wire.MaxCameraTicketLen {
		return nil, false
	}
	raw, err := hex.DecodeString(v)
	return raw, err == nil
}

// admitCameraPublish is the camera publish gate, pre-upgrade (docs/93 §5.2
// step 2): the ticket is verified here, then the room's home consumes its
// nonce. Status 0 admits. 403 refuses a ticket that is missing, malformed,
// forged, expired, from an earlier home, already used or superseded, or for
// a room without cameras. 503 means the home could not be asked: no publish
// is admitted on this pod's own word.
func (s *Server) admitCameraPublish(ctx context.Context, q url.Values) (roomsrv.CameraTicket, int, error) {
	raw, ok := decodeCameraTicket(q)
	reg := s.roomRegistry()
	if !ok || reg == nil {
		return roomsrv.CameraTicket{}, http.StatusForbidden, errors.New("no usable camera ticket")
	}
	t, err := roomsrv.VerifyCameraTicket(s.resume.CameraKey(), raw, roomsrv.CameraTicketPublish, s.clock())
	if err != nil {
		return t, http.StatusForbidden, err
	}
	rc := s.roomClusterWiring()
	if rc == nil {
		if _, err := reg.ConsumeCameraTicket(raw, ""); err != nil {
			return t, http.StatusForbidden, err
		}
		return t, 0, nil
	}
	if _, held := rc.store.Holding(t.Code); held {
		if _, err := reg.ConsumeCameraTicket(raw, rc.store.Addr()); err != nil {
			return t, http.StatusForbidden, err
		}
		return t, 0, nil
	}
	home, found := rc.store.Resolve(t.Code)
	switch {
	case !found || !home.Live || home.Holder == rc.podName || home.Addr == "":
		return t, http.StatusServiceUnavailable, errors.New("the room has no reachable home")
	case uint64(home.Generation) != t.Epoch:
		return t, http.StatusForbidden, roomsrv.ErrCameraEpoch
	}
	callCtx, cancel := context.WithTimeout(ctx, cameraRPCTimeout)
	defer cancel()
	status, err := rc.camera(callCtx, home.Addr,
		"/internal/roomcamera/"+url.PathEscape(t.Code)+"?gen="+strconv.FormatInt(home.Generation, 10),
		cameraRPC{Op: cameraOpConsume, Ticket: hex.EncodeToString(raw), Addr: rc.store.Addr()})
	switch {
	case err != nil:
		return t, http.StatusServiceUnavailable, err
	case status == http.StatusNoContent:
		return t, 0, nil
	case status == http.StatusForbidden || status == http.StatusNotFound || status == http.StatusConflict:
		return t, http.StatusForbidden, fmt.Errorf("the room's home refused the ticket (%d)", status)
	}
	return t, http.StatusServiceUnavailable, fmt.Errorf("the room's home answered %d", status)
}

// handleInternalRoomCamera is POST /internal/roomcamera/{code}: a camera
// call to the room's home from the pod a browser dialled. Gates as
// /internal/room's: 404 without cluster wiring, 401 bad PSK, 404 not the
// home, 409 stale generation. Then consume: 204, or 403 for a ticket the
// home refuses.
func (s *Server) handleInternalRoomCamera(w http.ResponseWriter, r *http.Request) {
	const route = "internal-roomcamera"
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
		s.log.Warn("internal room camera unauthorized: bad PSK", "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	norm, err := rooms.NormalizeCode(r.PathValue("code"))
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	heldGen, held := rc.store.Holding(norm)
	if !held {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if gen, err := strconv.ParseInt(q.Get("gen"), 10, 64); err != nil || gen != heldGen {
		s.metrics.Connection(route, metrics.OutcomeConflict)
		w.WriteHeader(http.StatusConflict)
		return
	}
	var req cameraRPC
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil || req.Op != cameraOpConsume {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	raw, err := hex.DecodeString(req.Ticket)
	if err == nil {
		var t roomsrv.CameraTicket
		if t, err = reg.ConsumeCameraTicket(raw, req.Addr); err == nil && t.Code != norm {
			// Unreachable for a ticket this home minted for another room
			// (the nonce would be unknown here), but the path is the fence.
			err = roomsrv.ErrCameraBadTicket
		}
	}
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUnauthorized)
		s.log.Info("camera ticket refused for another pod", "room_key", s.broadcastKey(norm), "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	w.WriteHeader(http.StatusNoContent)
}

// cameraClaimer is the coordinator's camera mint claim (cluster.Coordinator
// implements it). A coordinator without it cannot mark the Lease, and an
// unmarked camera would be a stream to every edge, so the publish fails.
type cameraClaimer interface {
	ClaimCamera(ctx context.Context, broadcastID, room string) (int64, error)
}

// isCameraBroadcast reports whether id is a camera, by this pod's hub or, in
// cluster mode, by the origin Lease as the informer last saw it.
func (s *Server) isCameraBroadcast(id string) bool {
	if _, ok := s.registry.CameraRoom(id); ok {
		return true
	}
	if coord := s.clusterCoord(); coord != nil {
		if origin, _, _, ok := coord.Lookup(id); ok && origin.CameraRoom != "" {
			return true
		}
	}
	return false
}

// trackCameraPublish records a camera this pod now holds and arms its
// unattached deadline: with no confirm from the home by the ticket's
// expiry, the pod ends the broadcast by itself (D7).
func (s *Server) trackCameraPublish(t roomsrv.CameraTicket, id string, pub *hub.Publisher, sess drainSession) *cameraPublish {
	cp := &cameraPublish{code: t.Code, epoch: t.Epoch, nonce: t.Nonce, id: id, pub: pub, sess: sess}
	wait := t.Expiry.Sub(s.clock())
	s.cams.mu.Lock()
	if s.cams.pubs == nil {
		s.cams.pubs = make(map[[wire.CameraNonceSize]byte]*cameraPublish)
	}
	// A camera that outlived its session (attached, publisher dropped) stays
	// here until its home ends it or its hub expires; drop the ones whose
	// hub is gone.
	for nonce, old := range s.cams.pubs {
		if old.sess == nil {
			if _, alive := s.registry.CameraRoom(old.id); !alive {
				delete(s.cams.pubs, nonce)
			}
		}
	}
	s.cams.pubs[cp.nonce] = cp
	cp.timer = time.AfterFunc(wait, func() {
		s.cams.mu.Lock()
		expired := s.cams.pubs[cp.nonce] == cp && !cp.attached
		s.cams.mu.Unlock()
		if expired {
			s.log.Info("camera never attached: ending it", "broadcast_key", s.broadcastKey(cp.id), "room_key", s.broadcastKey(cp.code))
			s.endCameraPublish(cp)
		}
	})
	s.cams.mu.Unlock()
	return cp
}

// cameraPublisherReturned runs when a camera's publisher session ends. A
// camera that was never attached goes with its session. An attached one
// whose hub survives (a drop: the hub is in its grace) is kept, without a
// session, for the home to end.
func (s *Server) cameraPublisherReturned(cp *cameraPublish) {
	s.cams.mu.Lock()
	cp.sess = nil
	attached := cp.attached
	_, alive := s.registry.CameraRoom(cp.id)
	if !attached || !alive {
		if s.cams.pubs[cp.nonce] == cp {
			delete(s.cams.pubs, cp.nonce)
		}
		cp.timer.Stop()
	}
	s.cams.mu.Unlock()
	if !attached && alive {
		s.registry.StopBroadcast(cp.id)
	}
}

// endCameraPublish ends one camera this pod holds: its publisher, if still
// connected, is detached and closed with the terminal 4000, and the hub is
// removed with 4014 to its viewers and edges.
func (s *Server) endCameraPublish(cp *cameraPublish) {
	s.cams.mu.Lock()
	if s.cams.pubs[cp.nonce] == cp {
		delete(s.cams.pubs, cp.nonce)
	}
	cp.timer.Stop()
	sess := cp.sess
	cp.sess = nil
	s.cams.mu.Unlock()
	if sess != nil {
		// Detach first, so the hub's removal finds no publisher to close
		// with its own code.
		cp.pub.Close()
		closeWithNoticeAsync(sess, cameraPublisherEndCode, cameraEndedReason)
	}
	s.registry.StopBroadcast(cp.id)
}

// findCameraPublish finds a held camera by nonce, or by broadcast ID.
func (s *Server) findCameraPublish(code string, nonce [wire.CameraNonceSize]byte, id string) *cameraPublish {
	s.cams.mu.Lock()
	defer s.cams.mu.Unlock()
	if cp := s.cams.pubs[nonce]; cp != nil && cp.code == code {
		return cp
	}
	if id != "" {
		for _, cp := range s.cams.pubs {
			if cp.id == id && cp.code == code {
				return cp
			}
		}
	}
	return nil
}

// confirmCameraLocal is "confirm" on the holding pod: ref's broadcast must
// be the one published with ref's nonce.
func (s *Server) confirmCameraLocal(ref roomsrv.CameraRef) error {
	s.cams.mu.Lock()
	defer s.cams.mu.Unlock()
	cp := s.cams.pubs[ref.Nonce]
	if cp == nil || cp.code != ref.Code || cp.id != ref.BroadcastID {
		return roomsrv.ErrNotFound
	}
	cp.attached = true
	cp.timer.Stop()
	return nil
}

// endCameraLocal is "end" on the holding pod. A camera it no longer tracks
// (its session and bookkeeping are gone, its hub is in grace) is still
// ended, by ID, when the hub says it is that room's camera.
func (s *Server) endCameraLocal(ref roomsrv.CameraRef) {
	if cp := s.findCameraPublish(ref.Code, ref.Nonce, ref.BroadcastID); cp != nil {
		s.endCameraPublish(cp)
		return
	}
	if ref.BroadcastID == "" {
		return
	}
	if room, ok := s.registry.CameraRoom(ref.BroadcastID); ok && room == ref.Code {
		s.registry.StopBroadcast(ref.BroadcastID)
	}
}

// CameraConfirm is roomsrv.Options.CameraConfirm.
func (s *Server) CameraConfirm(ctx context.Context, ref roomsrv.CameraRef) error {
	if s.cameraLocal(ref.Addr) {
		return s.confirmCameraLocal(ref)
	}
	rc := s.roomClusterWiring()
	if rc == nil {
		return roomsrv.ErrUnavailable
	}
	status, err := rc.camera(ctx, ref.Addr, "/internal/camera", cameraRPC{
		Op: cameraOpConfirm, Code: ref.Code, Nonce: hex.EncodeToString(ref.Nonce[:]), ID: ref.BroadcastID})
	switch {
	case err != nil:
		return fmt.Errorf("%w: %v", roomsrv.ErrUnavailable, err)
	case status == http.StatusNoContent:
		return nil
	case status == http.StatusNotFound:
		return roomsrv.ErrNotFound
	}
	return fmt.Errorf("%w: camera holder answered %d", roomsrv.ErrUnavailable, status)
}

// cameraEndTries and cameraEndBackoff shape the home's "end" to a camera's
// holder: the first wait, doubled each time (1 s … 32 s, about a minute in
// all). The backoff is a var so tests need not wait.
const cameraEndTries = 7

var cameraEndBackoff = time.Second

// CameraEnd is roomsrv.Options.OnCameraEnd: end a camera with 4014 on the
// pod that holds it (docs/93 §5.2 step 8). A camera on another pod is told
// off the caller's path, and the call is retried with a backoff: when the
// camera's publisher keeps publishing, this call is the only thing that ends
// it there. A pod that never hears it ends the camera anyway when the
// room's lease generation moves or its publisher goes.
func (s *Server) CameraEnd(ref roomsrv.CameraRef) {
	if s.cameraLocal(ref.Addr) {
		s.endCameraLocal(ref)
		return
	}
	if s.roomClusterWiring() == nil {
		return
	}
	body := cameraRPC{Op: cameraOpEnd, Code: ref.Code, Nonce: hex.EncodeToString(ref.Nonce[:]), ID: ref.BroadcastID}
	go func() {
		wait := cameraEndBackoff
		for attempt := 0; attempt < cameraEndTries; attempt++ {
			if attempt > 0 {
				time.Sleep(wait)
				wait *= 2
			}
			rc := s.roomClusterWiring()
			if rc == nil {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), cameraRPCTimeout)
			status, err := rc.camera(ctx, ref.Addr, "/internal/camera", body)
			cancel()
			if err == nil && status == http.StatusNoContent {
				return
			}
			s.log.Warn("camera end not delivered", "room_key", s.broadcastKey(ref.Code),
				"broadcast_key", s.broadcastKey(ref.BroadcastID), "attempt", attempt+1, "status", status, "err", err)
		}
	}()
}

// handleInternalCamera is POST /internal/camera: the home's confirm or end
// for a camera this pod holds. 401 bad PSK, 400 malformed; confirm answers
// 204 or 404, end always 204 (ending what is already gone is not an error).
func (s *Server) handleInternalCamera(w http.ResponseWriter, r *http.Request) {
	const route = "internal-camera"
	if subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("psk")), []byte(s.cfg.InternalPSK)) != 1 || s.cfg.InternalPSK == "" {
		s.metrics.Connection(route, metrics.OutcomeUnauthorized)
		s.log.Warn("internal camera unauthorized: bad PSK", "remote", r.RemoteAddr)
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var req cameraRPC
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ref := roomsrv.CameraRef{Code: req.Code, BroadcastID: req.ID}
	nonce, err := hex.DecodeString(req.Nonce)
	if err != nil || len(nonce) != wire.CameraNonceSize {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	copy(ref.Nonce[:], nonce)
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	switch req.Op {
	case cameraOpConfirm:
		if err := s.confirmCameraLocal(ref); err != nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
	case cameraOpEnd:
		s.endCameraLocal(ref)
	default:
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// --- /subscribe/<id>?camera= -------------------------------------------------

// admitCameraViewer is the camera viewer gate, pre-upgrade (docs/93 §5.2
// step 5), for a broadcast whose hub says it is room's camera. It returns
// the viewer to track, or an error: the ticket is missing, malformed,
// forged, expired, for another room, from another home epoch, its
// participant is gone or denied, the room has cameras off, or this pod does
// not know the room's state.
func (s *Server) admitCameraViewer(q url.Values, room string) (*cameraViewer, error) {
	v, err := s.verifyViewTicket(q)
	if err != nil {
		return nil, err
	}
	if v.code != room {
		return nil, errors.New("view ticket is for another room")
	}
	if ok, _ := s.cameraViewerCheck(v); !ok {
		return nil, errors.New("view ticket is revoked, from another home, or the room's cameras are off")
	}
	return v, nil
}

// verifyViewTicket checks a view ticket offline: MAC, kind and expiry.
func (s *Server) verifyViewTicket(q url.Values) (*cameraViewer, error) {
	raw, ok := decodeCameraTicket(q)
	if !ok {
		return nil, errors.New("no usable camera view ticket")
	}
	t, err := roomsrv.VerifyCameraTicket(s.resume.CameraKey(), raw, roomsrv.CameraTicketView, s.clock())
	if err != nil {
		return nil, err
	}
	return &cameraViewer{code: t.Code, epoch: t.Epoch, pid: t.Participant}, nil
}

// cameraGoneForTicket reports whether a camera /subscribe that found no
// hub holds a view ticket this pod would admit for the ticket's own room:
// then the viewer is told the camera ended (4014) instead of getting a 404
// it cannot read. Anything less gets the usual 404, so the answer says
// nothing to a dial without a good ticket.
func (s *Server) cameraGoneForTicket(q url.Values) bool {
	if !s.camerasOn() || !q.Has(cameraQueryParam) {
		return false
	}
	v, err := s.verifyViewTicket(q)
	if err != nil {
		return false
	}
	ok, _ := s.cameraViewerCheck(v)
	return ok
}

// cameraViewerAllowed is cameraViewerCheck's verdict alone.
func (s *Server) cameraViewerAllowed(v *cameraViewer) bool {
	ok, _ := s.cameraViewerCheck(v)
	return ok
}

// cameraViewerCheck is the part of the gate that can change after a ticket
// was minted. The room's home asks its registry, which knows who is in the
// room. Any other pod reads the Room CR its informer holds: the cameras
// setting, the home's lease generation (the ticket's epoch) and the
// deny-list. No CR, which includes an informer that has not synced, refuses.
//
// roomWide reports a refusal that is the room's (no such room here, another
// home epoch, cameras off), as opposed to the participant's own (gone, never
// sent a view ticket, denied): a session that fails it is closed with 4014
// and 4000 respectively.
func (s *Server) cameraViewerCheck(v *cameraViewer) (ok, roomWide bool) {
	reg := s.roomRegistry()
	if !s.camerasOn() || reg == nil {
		return false, true
	}
	t := roomsrv.CameraTicket{Code: v.code, Epoch: v.epoch, Participant: v.pid}
	rc := s.roomClusterWiring()
	if rc != nil {
		if _, held := rc.store.Holding(v.code); !held {
			cr, found := rc.store.Lookup(v.code)
			if !found || !cr.Spec.Cameras || cr.Status.Lease == nil || uint64(cr.Status.Lease.Generation) != v.epoch {
				return false, true
			}
			return !cr.Status.Denies(cr.Status.Lease.Generation, v.pid, s.clock()), false
		}
	}
	if reg.CameraViewer(t) {
		return true, false
	}
	return false, !reg.CameraRoomOpen(v.code, v.epoch)
}

// trackCameraViewer registers an open camera viewer session, so a
// revocation can find it; the returned func unregisters it.
func (s *Server) trackCameraViewer(v *cameraViewer, sess drainSession) func() {
	v.sess = sess
	s.cams.mu.Lock()
	if s.cams.viewers == nil {
		s.cams.viewers = make(map[string]map[*cameraViewer]struct{})
	}
	set := s.cams.viewers[v.code]
	if set == nil {
		set = make(map[*cameraViewer]struct{})
		s.cams.viewers[v.code] = set
	}
	set[v] = struct{}{}
	s.cams.mu.Unlock()
	return func() {
		s.cams.mu.Lock()
		if set := s.cams.viewers[v.code]; set != nil {
			delete(set, v)
			if len(set) == 0 {
				delete(s.cams.viewers, v.code)
			}
		}
		s.cams.mu.Unlock()
	}
}

// closeCameraViewers closes this pod's camera viewer sessions of room code
// that pick selects, with closeCode (4000 for a revocation, 4014 for a
// room-wide end), and returns how many.
func (s *Server) closeCameraViewers(code string, closeCode uint32, pick func(*cameraViewer) bool) int {
	s.cams.mu.Lock()
	var closing []*cameraViewer
	for v := range s.cams.viewers[code] {
		if pick(v) {
			closing = append(closing, v)
		}
	}
	s.cams.mu.Unlock()
	reason := cameraRevokedReason
	if closeCode == cameraViewerEndCode {
		reason = cameraEndedReason
	}
	for _, v := range closing {
		closeWithNoticeAsync(v.sess, closeCode, reason)
	}
	return len(closing)
}

// closeCameraViewersIn closes, with the terminal 4000, this pod's camera
// viewer sessions from inside an IP ban's prefix, in every room: an IP ban
// revokes camera viewing from that address (D22). Every pod runs it from
// its own ban event, as it kills publishers; the dial gate refuses the
// address afterwards (handleSubscribe).
func (s *Server) closeCameraViewersIn(prefix netip.Prefix) int {
	s.cams.mu.Lock()
	var closing []*cameraViewer
	for _, set := range s.cams.viewers {
		for v := range set {
			if v.remote.IsValid() && prefix.Contains(v.remote) {
				closing = append(closing, v)
			}
		}
	}
	s.cams.mu.Unlock()
	for _, v := range closing {
		closeWithNoticeAsync(v.sess, wire.CloseCodeBroadcastEnded, cameraRevokedReason)
	}
	return len(closing)
}

// CameraRevoked is roomsrv.Options.OnCameraRevoked, on the room's home
// (docs/93 §5.2 step 6): the participant's camera viewer sessions on this
// pod close now, with 4000, and in cluster mode the denial is written to
// the Room CR, from which every other pod closes its own and refuses the
// participant's tickets. Participant 0 is the whole room (it ended, or its
// cameras were turned off), whose sessions close with 4014: nobody's own
// access was revoked. It needs no write: every pod sees the CR deleted, its
// lease generation rise or its cameras cleared.
func (s *Server) CameraRevoked(rev roomsrv.CameraRevocation) {
	var n int
	if rev.Participant == 0 {
		n = s.closeCameraViewers(rev.Code, cameraViewerEndCode, func(*cameraViewer) bool { return true })
	} else {
		n = s.closeCameraViewers(rev.Code, wire.CloseCodeBroadcastEnded, func(v *cameraViewer) bool {
			return v.epoch == rev.Epoch && v.pid == rev.Participant
		})
	}
	if n > 0 {
		s.log.Info("camera viewer sessions closed", "room_key", s.broadcastKey(rev.Code), "sessions", n, "whole_room", rev.Participant == 0)
	}
	if rc := s.roomClusterWiring(); rc != nil && rev.Participant != 0 {
		go rc.store.DenyCameraViewer(rev.Code, int64(rev.Epoch), rev.Participant, rev.Until)
	}
}

// HandleRoomObserved is the room store's dispatch for every Room CR this
// pod's informer delivers, on every pod (cluster mode only). It is how a pod
// that is not the room's home learns what ends camera sessions it holds:
//
//   - the CR is gone, or its cameras are off: every camera viewer session
//     and every camera broadcast of the room on this pod ends;
//   - the home's lease generation is past a session's epoch: the room moved,
//     and nothing from the old home carries over (§5.2);
//   - status.cameraDenied names a session's participant: that session closes.
//
// Only a generation strictly past the epoch counts, so a stale replay of an
// older view of the CR ends nothing.
func (s *Server) HandleRoomObserved(cr *rooms.Room, deleted bool) {
	if !s.camerasOn() || cr == nil {
		return
	}
	code := cr.Name
	off := deleted || !cr.Spec.Cameras
	var gen int64
	if cr.Status.Lease != nil {
		gen = cr.Status.Lease.Generation
	}
	now := s.clock()
	// The room's own end (4014), then the participants' revocations (4000).
	// A session both passes match is sent both notices and a browser reads
	// the later one; either way its camera is gone and it does not redial.
	n := s.closeCameraViewers(code, cameraViewerEndCode, func(v *cameraViewer) bool {
		return off || v.epoch < uint64(gen)
	})
	n += s.closeCameraViewers(code, wire.CloseCodeBroadcastEnded, func(v *cameraViewer) bool {
		return cr.Status.Denies(int64(v.epoch), v.pid, now)
	})
	if n > 0 {
		s.log.Info("camera viewer sessions closed", "room_key", s.broadcastKey(code), "sessions", n, "cameras_off", off)
	}
	s.cams.mu.Lock()
	var ending []*cameraPublish
	for _, cp := range s.cams.pubs {
		if cp.code == code && (off || cp.epoch < uint64(gen)) {
			ending = append(ending, cp)
		}
	}
	s.cams.mu.Unlock()
	for _, cp := range ending {
		s.log.Info("camera ended: its room ended, moved or turned cameras off", "broadcast_key", s.broadcastKey(cp.id), "room_key", s.broadcastKey(code))
		s.endCameraPublish(cp)
	}
}
