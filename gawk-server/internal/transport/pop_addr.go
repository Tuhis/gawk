package transport

import (
	"net/http"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
)

// handlePopAddr is CONNECT /pop/addr (docs/76 item 13): a short-lived dial
// a linked PoP makes over the address family its link did not use, so the
// fleet records both of its public addresses (offers match on them). It
// records the peer address and closes the session at once. Any pod serves
// it: the address goes into status.link.publicAddrs.
func (s *Server) handlePopAddr(w http.ResponseWriter, r *http.Request) {
	const route = "pop_addr"
	home, pop := s.admitPop(w, r, route, PopHome.Authenticate)
	if pop == nil {
		return
	}
	sess, ok := s.upgrade(w, r, route, "pop addr", http.StatusInternalServerError)
	if !ok {
		return
	}
	defer s.trackSession(sess)()
	s.metrics.Connection(route, metrics.OutcomeAccepted)
	home.RecordAddr(pop.Name, remoteIP(r.RemoteAddr))
	sess.CloseWithError(webtransport.SessionErrorCode(0), "recorded")
}
