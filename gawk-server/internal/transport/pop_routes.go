package transport

import (
	"context"
	"crypto/x509"
	"net/http"
	"net/netip"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/pops"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// PopHome is the home side of R74 PoP relays (docs/76): *popsrv.Manager. An
// interface because popsrv imports transport, never the reverse.
type PopHome interface {
	// Authenticate checks a /pop/* request's Bearer credential: the Pop, or
	// the status to refuse with (401 / 403 / 429).
	Authenticate(r *http.Request) (*pops.Pop, int, error)
	// CheckPairing validates a pairing dial before the upgrade (404 / 410
	// / 403 / 429).
	CheckPairing(r *http.Request) (*pops.Pop, int, error)
	// RedeemPairing redeems the string after the upgrade and returns the
	// Pop as written and the new credential.
	RedeemPairing(ctx context.Context, p *pops.Pop) (*pops.Pop, string, int, error)
	// ServeLink runs the link until it ends; issued is the credential to
	// deliver first ("" on an ordinary link).
	ServeLink(ctx context.Context, p *pops.Pop, sess poplink.Session, issued string) error
	// RecordAddr records the address a /pop/addr dial came from.
	RecordAddr(pop string, remote netip.Addr)

	// LinkHolder is where pop's link is held: the pod address and the
	// link's generation (status.lease), ok false when it is not linked.
	LinkHolder(pop string) (addr string, gen int64, ok bool)
	// HoldsLink reports this pod's own link for pop and its generation.
	HoldsLink(pop string) (gen int64, ok bool)

	// ReservedFor names the PoP id is reserved for. Cluster mode reads the
	// Lease instead (popOwner).
	ReservedFor(id string) (pop string, ok bool)
	// Want forwards want{id} on pop's link, which this pod must hold, one
	// want per broadcast however many pods ask, and waits for the PoP's
	// answer up to the demand timeout or ctx: the refusal reason
	// (poplink.Refuse*), or "" when the PoP admitted it or did not answer.
	Want(ctx context.Context, pop, id string) (refusal string, err error)

	// Offer suggests a PoP relay to a client on that PoP's network (docs/76
	// items 41-42). remote is the session's canonical peer address (invalid
	// when unknown); lr reports the client sent lr=1, i.e. it will follow an
	// offer. ok false means no offer. Called on its own goroutine, once per
	// session.
	Offer(remote netip.Addr, lr bool) (offer wire.LocalRelayOffer, ok bool)
	// Defer is how long to hold the demand of a session at remote (item 21):
	// a guest who follows an offer to the PoP costs the venue nothing.
	Defer(remote netip.Addr, lr bool) time.Duration

	// HandleBan is told of every record HandleBanAdded sees, expired and
	// unparseable ones included. It runs on the ban source's callback, before
	// the local kill, and must not block.
	HandleBan(rec moderation.Record)
}

type popHomeBox struct{ h PopHome }

// SetPopHome installs the home side (serve's wirePops, with -pops on); nil
// removes it. Until then, and with -pops off, every /pop/* route answers 404
// and a miss on a PoP's reservation is an ordinary miss. Safe while serving.
func (s *Server) SetPopHome(h PopHome) {
	if h == nil {
		s.popHome.Store(nil)
		return
	}
	s.popHome.Store(&popHomeBox{h: h})
}

func (s *Server) popHomeOrNil() PopHome {
	if b := s.popHome.Load(); b != nil {
		return b.h
	}
	return nil
}

// registerPopRoutes adds the R74 home-side /pop/* routes (docs/76 §9) to
// the public mux. Called from New only with -pops on, so with it off not
// even a 404 handler of ours answers there.
//
// None of these handlers calls rateLimited or an IP-ban check: a venue's
// public address carries every guest at the party, and an IP ban on it
// must not cut the PoP's link or legs (docs/76 item 30). Authenticate has
// its own failure limiter instead — the exemption is by construction.
func (s *Server) registerPopRoutes(mux *http.ServeMux) {
	mux.HandleFunc("CONNECT /pop/link", s.handlePopLink)
	mux.HandleFunc("CONNECT /pop/addr", s.handlePopAddr)
	mux.HandleFunc("CONNECT /pop/publish/{id}", s.handlePopPublish)
	mux.HandleFunc("CONNECT /pop/subscribe/{id}", s.handlePopSubscribe)
	mux.HandleFunc("CONNECT /internal/pop/{name}", s.handleInternalPop)
	// The party wall's vouched attaches, pod to pod (R74 PP11, room_link.go).
	mux.HandleFunc("POST /internal/roomvouch/{code}", s.handleInternalRoomVouch)
}

// popCheck is how a /pop/* route identifies its caller: PopHome.Authenticate,
// or CheckPairing on a pairing dial.
type popCheck func(PopHome, *http.Request) (*pops.Pop, int, error)

// admitPop is the gate every /pop/* route starts with, in this order: the
// drain (503), no PoP manager (404), a proto major this relay does not speak
// (426), and check's 401 / 403 / 404 / 410 / 429, each refusal with
// poplink.ReasonHeader. A nil pop means it answered.
func (s *Server) admitPop(w http.ResponseWriter, r *http.Request, route string, check popCheck) (PopHome, *pops.Pop) {
	if s.rejectedDraining(w, route) {
		return nil, nil
	}
	home := s.popHomeOrNil()
	if home == nil {
		s.metrics.Connection(route, metrics.OutcomeNotFound)
		w.WriteHeader(http.StatusNotFound)
		return nil, nil
	}
	if _, err := poplink.CheckProto(r.URL.Query()); err != nil {
		s.metrics.Connection(route, metrics.OutcomeError)
		s.log.Warn("pop dial protocol skew", "route", route, "remote", r.RemoteAddr, "proto", r.URL.Query().Get("proto"))
		popRefuse(w, http.StatusUpgradeRequired, poplink.ReasonProto)
		return nil, nil
	}
	pop, status, err := check(home, r)
	if err != nil {
		s.metrics.Connection(route, metrics.OutcomeUnauthorized)
		reason := poplink.RefusalReason(err)
		if status == http.StatusTooManyRequests {
			reason = poplink.ReasonLimited
		}
		s.log.Info("pop dial refused", "route", route, "remote", r.RemoteAddr, "status", status, "reason", reason)
		popRefuse(w, status, reason)
		return nil, nil
	}
	return home, pop
}

// popRefuse writes a /pop/* refusal: the status, and the reason header the
// console reads (a used and an expired pairing string are both 410).
func popRefuse(w http.ResponseWriter, status int, reason string) {
	if reason != "" {
		w.Header().Set(poplink.ReasonHeader, reason)
	}
	w.WriteHeader(status)
}

// SetInternalRootCAs re-points the pod-to-pod edge dialer at pool instead
// of the system roots: the in-process fleet harnesses (popsrv's
// StartHomeAndPop) run a self-signed fleet certificate. No-op without
// -cluster-mode.
func (s *Server) SetInternalRootCAs(pool *x509.CertPool) {
	if em := s.edgeManager(); em != nil {
		em.dial = newEdgeDialer(s.cfg.InternalServerName, s.cfg.InternalPSK, pool, s.log)
	}
	if rc := s.roomClusterWiring(); rc != nil {
		rc.dial = newRoomProxyDialer(s.cfg.InternalServerName, s.cfg.InternalPSK, pool)
		rc.vouch = newRoomVoucher(s.cfg.InternalServerName, s.cfg.InternalPSK, pool)
	}
}
