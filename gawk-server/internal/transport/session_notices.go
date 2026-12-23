package transport

import (
	"log/slog"
	"net/http"
	"net/netip"
	"strings"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// sessionKind names the client-facing route a session arrived on, for
// sendSessionNotices.
type sessionKind uint8

const (
	kindEcho sessionKind = iota
	kindPublish
	kindSubscribe
	kindRoom
)

func (k sessionKind) String() string {
	switch k {
	case kindEcho:
		return "echo"
	case kindPublish:
		return "publish"
	case kindSubscribe:
		return "subscribe"
	case kindRoom:
		return "room"
	}
	return "unknown"
}

// LocalRelayProvider is what a PoP relay installs (R74, docs/76 item 45) so
// every client session learns it is on a local relay: its name, whether it
// is linked, the home app origin and the wall code. publishID is the
// session's broadcast ID on a publish session (so the on-wall state can be
// per broadcast) and "" on every other kind. Called on its own goroutine,
// once per session; it must not block for long.
type LocalRelayProvider interface {
	LocalRelayInfo(publishID string) wire.LocalRelayInfo
}

// localRelayBox wraps the interface so it fits an atomic.Pointer.
type localRelayBox struct{ p LocalRelayProvider }

// SetLocalRelay installs the PoP's LocalRelayInfo provider; nil removes it.
// Safe while serving.
func (s *Server) SetLocalRelay(p LocalRelayProvider) {
	if p == nil {
		s.localRelay.Store(nil)
		return
	}
	s.localRelay.Store(&localRelayBox{p: p})
}

// sendSessionNotices sends the per-session R74 notices (docs/76) at the tail
// of every client-facing session setup: /echo, /publish, a viewer's
// /subscribe (never a stripe leg) and room sessions. It must not block the
// caller: each send runs on its own goroutine.
//
// Never on /internal/* or /pop/*: an edge or PoP pump reads every uni
// stream there as media. The callers already keep to client routes; the
// path guard keeps a future caller honest. The offer also never goes to a
// session announcing popOrigin — a PoP's own dial to home is not a guest.
//
// On a publish session the broadcast ID comes from the {id} path value;
// a minted session has none there, so the publish route calls
// sendPublishSessionNotices with the minted ID instead.
func (s *Server) sendSessionNotices(sess *webtransport.Session, r *http.Request, k sessionKind) {
	var publishID string
	if k == kindPublish {
		if id, err := broadcastid.Normalize(r.PathValue("id")); err == nil {
			publishID = id
		}
	}
	s.sendNotices(sess, r, peerSource(r), k, publishID)
}

// sendPublishSessionNotices is sendSessionNotices for a publish session
// whose broadcast ID the handler holds (minted or reclaimed). src is the
// publisher the handler resolved: behind a trusted publish proxy (docs/83
// D4) a local relay offer is matched against the proxied address, like
// every other per-IP decision, never against the gateway's.
func (s *Server) sendPublishSessionNotices(sess *webtransport.Session, r *http.Request, src requestSource, id string) {
	s.sendNotices(sess, r, src, kindPublish, id)
}

func (s *Server) sendNotices(sess *webtransport.Session, r *http.Request, src requestSource, k sessionKind, publishID string) {
	if p := r.URL.Path; strings.HasPrefix(p, "/internal/") || strings.HasPrefix(p, "/pop/") {
		return
	}
	if k == kindPublish && !s.cfg.ScreeningNotice && s.screeningNoticeOn() {
		// Home's screening notice mirrored by a linked PoP (docs/76 item
		// 32). With the relay's own -screening-notice the publish route
		// sends it already.
		go s.sendRelayIdentity(sess, s.log.With("remote", src.remote, "route", k.String()))
	}
	lr := s.localRelay.Load()
	home := s.popHomeOrNil()
	if lr == nil && home == nil {
		return
	}
	if k != kindPublish {
		publishID = ""
	}
	log := s.log.With("remote", src.remote, "route", k.String())
	if lr != nil {
		go s.sendLocalRelayInfo(sess, lr.p, publishID, log)
	}
	if home != nil && r.Header.Get("Origin") != popOrigin {
		remote := src.addr
		follows := r.URL.Query().Get("lr") == "1"
		go s.sendLocalRelayOffer(sess, home, remote, follows, log)
	}
}

// sendLocalRelayInfo encodes and sends one LocalRelayInfo. Encode failure is
// a provider bug (Warn); a send failure is the client's business (Debug).
func (s *Server) sendLocalRelayInfo(sess *webtransport.Session, p LocalRelayProvider, publishID string, log *slog.Logger) {
	msg, err := wire.AppendLocalRelayInfo(nil, p.LocalRelayInfo(publishID))
	if err != nil {
		log.Warn("local relay info skipped: encode failed", "err", err)
		return
	}
	if err := sendUniMessage(sess, msg); err != nil {
		log.Debug("local relay info not sent", "err", err)
	}
	s.watchLocalRelayInfo(sess, p, publishID, msg, log) // R74: the on-wall state follows Hide/Show
}

// sendLocalRelayOffer asks home and, on a match, sends one
// LocalRelayOffer. Same logging rule as sendLocalRelayInfo.
func (s *Server) sendLocalRelayOffer(sess *webtransport.Session, home PopHome, remote netip.Addr, lr bool, log *slog.Logger) {
	offer, ok := home.Offer(remote, lr)
	if !ok {
		return
	}
	msg, err := wire.AppendLocalRelayOffer(nil, offer)
	if err != nil {
		log.Warn("local relay offer skipped: encode failed", "err", err)
		return
	}
	if err := sendUniMessage(sess, msg); err != nil {
		log.Debug("local relay offer not sent", "err", err)
	}
}
