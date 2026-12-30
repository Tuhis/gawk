package transport

import (
	"net/http"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
)

// handlePopLink is CONNECT /pop/link (docs/76 §6.3): a PoP's link to the
// home fleet. ?pair=<token> is the pairing dial, redeemed after the
// upgrade; everything else carries Authorization: Bearer <credential>.
//
// Statuses before the upgrade: 404 without a PoP manager, 426 for another
// proto major, 401 / 403 / 429 from Authenticate, 404 / 410 / 403 / 429
// from CheckPairing, each with poplink.ReasonHeader. A pairing that loses a
// redeem race after the upgrade closes the session with the status as the
// session code (Go reads it, as the mint path's 429).
func (s *Server) handlePopLink(w http.ResponseWriter, r *http.Request) {
	const route = "pop_link"
	pairing := r.URL.Query().Has("pair")
	check := PopHome.Authenticate
	if pairing {
		check = PopHome.CheckPairing
	}
	home, pop := s.admitPop(w, r, route, check)
	if pop == nil {
		return
	}
	sess, ok := s.upgrade(w, r, route, "pop link", http.StatusInternalServerError)
	if !ok {
		return
	}
	defer s.trackSession(sess)()

	var issued string
	if pairing {
		p, cred, status, err := home.RedeemPairing(r.Context(), pop)
		if err != nil {
			s.metrics.Connection(route, metrics.OutcomeConflict)
			s.log.Info("pop pairing refused after upgrade", "pop", pop.Name, "status", status, "err", err)
			sess.CloseWithError(webtransport.SessionErrorCode(status), poplink.RefusalReason(err))
			return
		}
		pop, issued = p, cred
	}
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	if err := home.ServeLink(r.Context(), pop, poplink.WrapSession(sess), issued); err != nil {
		s.log.Info("pop link ended", "pop", pop.Name, "err", err)
	}
}
