package transport

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
)

// claimMint is the mint path's origin claim. Cluster mode: create the fresh
// ID's origin Lease — where the cluster-wide MaxBroadcasts binds (the
// registry limit is per-pod). On rejection a stream's hub goes into grace
// and is GC'd; nobody knows the ID. A camera's hub is removed at once.
//
// A draw that lands on an R74 PoP reservation (cluster.ErrReserved, docs/76
// item 14) is redrawn: its hub is removed outright — left in grace it would
// satisfy CheckSubscribe and keep the PoP broadcast's viewers on this pod off
// the edge pull — and a fresh ID is minted and claimed, at most mintRedraws
// times, all before anything is announced. The returned id and pub are the
// ones that won; ok false means the session was closed and the handler must
// return.
//
// cameraRoom is set for a room camera (R89, docs/93 §5.2): the Lease is
// created already naming the room, and a redraw mints another camera.
func (s *Server) claimMint(ctx context.Context, sess *webtransport.Session, id string, pub *hub.Publisher, cameraRoom string, log *slog.Logger) (string, *hub.Publisher, bool) {
	coord := s.clusterCoord()
	if coord == nil {
		return id, pub, true
	}
	for redraw := 0; ; redraw++ {
		cerr := s.claimFresh(ctx, coord, id, cameraRoom)
		if cerr == nil {
			return id, pub, true
		}
		pub.Close()
		if isReserved(cerr) {
			s.registry.EndBroadcast(id)
			if redraw == mintRedraws {
				s.metrics.Connection("publish", metrics.OutcomeError)
				log.Warn("minted broadcast IDs kept landing on PoP reservations", "redraws", mintRedraws)
				sess.CloseWithError(http.StatusServiceUnavailable, "failed to mint a broadcast ID")
				return "", nil, false
			}
			log.Info("minted broadcast ID is reserved for a PoP; redrawing", "broadcast_key", s.broadcastKey(id))
			var err error
			id, pub, err = s.startMint(cameraRoom)
			if err != nil {
				log.Warn("failed to start publish session on redraw", "err", err)
				if errors.Is(err, hub.ErrMaxBroadcasts) {
					s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
					sess.CloseWithError(429, "max concurrent broadcasts reached")
				} else {
					s.metrics.Connection("publish", metrics.OutcomeError)
					sess.CloseWithError(500, "failed to start publish session")
				}
				return "", nil, false
			}
			continue
		}
		log.Warn("origin lease create failed for minted broadcast", "id", id, "err", cerr)
		if cameraRoom != "" {
			// A camera never sits out the broadcast grace (docs/93 D6): its
			// owner publishes again as a new broadcast, so a hub left here is
			// one more against this pod's cap for every retry.
			s.registry.StopBroadcast(id)
		}
		if errors.Is(cerr, cluster.ErrMaxBroadcasts) {
			s.metrics.Connection("publish", metrics.OutcomeLimitRejected)
			sess.CloseWithError(429, "max concurrent broadcasts reached")
		} else {
			s.metrics.Connection("publish", metrics.OutcomeError)
			sess.CloseWithError(500, "failed to claim origin lease")
		}
		return "", nil, false
	}
}

// startMint mints a broadcast and claims its publisher slot: a stream, or
// with cameraRoom a camera of that room, marked and ingest-capped from the
// moment its hub exists (docs/93 D8).
func (s *Server) startMint(cameraRoom string) (string, *hub.Publisher, error) {
	if cameraRoom == "" {
		return s.registry.StartPublish("")
	}
	return s.registry.StartCameraPublish(cameraRoom, s.cfg.CameraMaxBandwidthBytes)
}

// claimFresh creates a freshly minted ID's origin Lease.
func (s *Server) claimFresh(ctx context.Context, coord ClusterCoordinator, id, cameraRoom string) error {
	if cameraRoom == "" {
		_, err := coord.Claim(ctx, id, false)
		return err
	}
	cc, ok := coord.(cameraClaimer)
	if !ok {
		return errors.New("transport: the cluster coordinator cannot mark a camera's lease")
	}
	_, err := cc.ClaimCamera(ctx, id, cameraRoom)
	return err
}
