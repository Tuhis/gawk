package transport

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
)

// gateMint has a PoP's home clear a freshly minted broadcast (ReserveMint);
// every other relay admits it at once. False means it was refused: the hub claim was released, the session closed,
// and the handler must return. A refused stream's hub goes into grace and
// is GC'd (nobody knows the ID); a refused camera's is removed at once, as
// in claimMint (R89, docs/93 D6).
func (s *Server) gateMint(ctx context.Context, sess *webtransport.Session, id string, pub *hub.Publisher, log *slog.Logger) bool {
	link := s.homeLinkOrNil()
	if link == nil {
		return true
	}
	localOnly, err := link.ReserveMint(ctx, id)
	if err != nil {
		pub.Close()
		if _, camera := s.registry.CameraRoom(id); camera {
			s.registry.StopBroadcast(id)
		}
		s.metrics.Connection("publish", metrics.OutcomeError)
		log.Warn("minted broadcast refused by the mint gate", "broadcast_key", s.broadcastKey(id), "err", err)
		sess.CloseWithError(http.StatusServiceUnavailable, "failed to reserve broadcast")
		return false
	}
	if localOnly {
		log.Info("minted broadcast stays local-only", "broadcast_key", s.broadcastKey(id))
	}
	return true
}
