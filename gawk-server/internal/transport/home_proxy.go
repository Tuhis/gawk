package transport

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// The way to a room's home pod (docs/44 §4.5). Four things that reach the
// wrong pod are carried to the home as bytes: a join, a bridge's voice
// link, a peek or a knock, and a join that came over a PoP's link. Each dials
// the home, passes its refusal through, pipes, and ends with the home's own
// close code. That last step is why they share one path: written out four
// times it was fixed in two of them, and the others told a removed
// participant to reconnect.

// homeProxy is what differs between the proxied routes.
type homeProxy struct {
	// route is the metrics route, "" for one that counts nothing here; what
	// the noun in log lines; peer who is at the near end.
	route, what, peer string
	// path is the internal route to dial.
	path string
	// refused is the metrics outcome of a home that answered with a status.
	refused string
	// started runs once the near session is up; its result when it ends.
	started func(sess *webtransport.Session) (ended func())
	// open sets the streams up. On an error the session closes with code.
	open func(ctx context.Context, sess *webtransport.Session, up *roomProxyUpstream) (st homeStreams, code uint32, err error)
	// settle holds the close back so a last record in the pipe is read
	// before it, unless the near end goes first.
	settle time.Duration
	// logRemote puts the near end's address on the log lines, which name the
	// room. Never for a knock: its address is not written beside the room
	// (docs/100 §6), and without this no address in an error is either.
	logRemote bool
	// ownReason passes the home's close reason on with its code.
	ownReason bool
}

// homeStreams is the piped half of a proxied session. A two-way one copies
// toHome until the near end leaves; a one-way one has no toHome, and gone
// says so instead.
type homeStreams struct {
	toHome   func() error
	toClient func() error
	gone     <-chan struct{}
}

// level is what an ordinary start or end is logged at: a peek or a knock is
// debug, as at the home (room_peek.go).
func (st homeStreams) level() slog.Level {
	if st.toHome == nil {
		return slog.LevelDebug
	}
	return slog.LevelInfo
}

func twoWay(client, upstream io.ReadWriter) homeStreams {
	return homeStreams{
		toHome:   func() error { _, err := io.Copy(upstream, client); return err },
		toClient: func() error { _, err := io.Copy(client, upstream); return err },
	}
}

// openTwoWay takes the one bidirectional stream the near end opens within
// wait and opens its twin to the home.
func openTwoWay(wait time.Duration) func(context.Context, *webtransport.Session, *roomProxyUpstream) (homeStreams, uint32, error) {
	return func(ctx context.Context, sess *webtransport.Session, up *roomProxyUpstream) (homeStreams, uint32, error) {
		actx, cancel := context.WithTimeout(ctx, wait)
		defer cancel()
		client, err := sess.AcceptStream(actx)
		if err != nil {
			return homeStreams{}, roomCloseBadRequest, err
		}
		upstream, err := up.sess.OpenStreamSync(ctx)
		if err != nil {
			return homeStreams{}, wire.CloseCodeServerDraining, err
		}
		return twoWay(client, upstream), 0, nil
	}
}

// openToClient takes the one unidirectional stream the home opens and opens
// its twin to the near end, which may open none of its own.
func (s *Server) openToClient(_ context.Context, sess *webtransport.Session, up *roomProxyUpstream) (homeStreams, uint32, error) {
	ctx := sess.Context()
	octx, cancel := context.WithTimeout(ctx, roomHelloTimeout)
	defer cancel()
	upstream, err := up.sess.AcceptUniStream(octx)
	if err != nil {
		return homeStreams{}, wire.CloseCodeServerDraining, err
	}
	client, err := sess.OpenUniStreamSync(octx)
	if err != nil {
		return homeStreams{}, wire.CloseCodeServerDraining, err
	}
	go s.refusePeekerStreams(ctx, sess)
	return homeStreams{
		toClient: func() error { _, err := io.Copy(client, upstream); return err },
		gone:     ctx.Done(),
	}, 0, nil
}

// homeProxyLog is the logger of one proxied session, free of addresses
// unless p allows the near end's.
func (s *Server) homeProxyLog(code, holder string, p homeProxy) *slog.Logger {
	log := s.log.With("route", p.route, "room_key", s.broadcastKey(code), "home", holder)
	if !p.logRemote {
		log = withoutAddresses(log)
	}
	return log
}

// proxyToHome carries one session to the room's home pod.
func (s *Server) proxyToHome(w http.ResponseWriter, r *http.Request, rc *roomClusterWiring, code string, home roomcluster.Home, p homeProxy) {
	log := s.homeProxyLog(code, home.Holder, p)
	up, status := s.dialHome(r.Context(), rc, home, p, log)
	if up == nil {
		w.WriteHeader(status)
		return
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		up.close(0, p.peer+" upgrade failed")
		s.metrics.Connection(p.route, metrics.OutcomeUpgradeFailed)
		log.Warn(p.what+" upgrade failed", "err", err)
		w.WriteHeader(http.StatusForbidden)
		return
	}
	defer s.trackSession(sess)()
	if p.started != nil {
		defer p.started(sess)()
	}
	s.metrics.Connection(p.route, metrics.OutcomeAccepted)
	if p.logRemote {
		log = log.With("remote", sess.RemoteAddr())
	}

	st, refusal, err := p.open(r.Context(), sess, up)
	if err != nil {
		log.Warn(p.what+": stream setup failed", "close_code", refusal, "err", err)
		reason := "room home lost"
		if refusal == roomCloseBadRequest {
			reason = "no stream"
		}
		_ = sess.CloseWithError(webtransport.SessionErrorCode(refusal), reason)
		up.close(0, "stream setup failed")
		return
	}
	log.Log(r.Context(), st.level(), p.what+" session started", "generation", home.Generation)
	pipeToHome(r.Context(), log, up, st, p, func(code uint32, reason string) {
		_ = sess.CloseWithError(webtransport.SessionErrorCode(code), reason)
	})
	// Closed already when the home ended it; this is the near end leaving.
	_ = sess.CloseWithError(0, "")
}

// dialHome opens the internal session for p. A nil upstream comes with the
// status to answer instead: the home's own when it refused, else 503. The
// lease of a home that cannot be reached is still live by the cache's
// clock, so the room is not adoptable yet; the client's reconnect adopts it
// once it goes stale.
func (s *Server) dialHome(ctx context.Context, rc *roomClusterWiring, home roomcluster.Home, p homeProxy, log *slog.Logger) (*roomProxyUpstream, int) {
	dialCtx, cancel := context.WithTimeout(ctx, edgeAttachTimeout)
	defer cancel()
	status, up, err := rc.dial(dialCtx, home.Addr, p.path)
	if err == nil {
		return up, 0
	}
	outcome := p.refused
	if status != 0 {
		log.Info(p.what+": home rejected pre-upgrade", "status", status)
	} else {
		status, outcome = http.StatusServiceUnavailable, metrics.OutcomeError
		log.Warn(p.what+": home unreachable", "err", err)
	}
	if p.route != "" {
		s.metrics.Connection(p.route, outcome)
	}
	return nil, status
}

// pipeToHome copies until either end is done, and leaves the upstream
// closed. The near end leaving closes only that: a quiet room sends nothing
// that would fail against a departed participant, so both copies are
// watched, and when both end at once it left (a dead participant also fails
// the copy to it). The home ending calls end with the home's own close code,
// which a terminal one must be to be obeyed, else with the non-terminal
// 4002, so the client reconnects wherever the room lands.
func pipeToHome(ctx context.Context, log *slog.Logger, up *roomProxyUpstream, st homeStreams, p homeProxy, end func(code uint32, reason string)) {
	left := st.gone
	var leftErr error
	if st.toHome != nil {
		done := make(chan struct{})
		go func() {
			leftErr = st.toHome()
			close(done)
		}()
		left = done
	}
	fromHome := make(chan error, 1)
	go func() { fromHome <- st.toClient() }()

	var upErr error
	ended := false
	select {
	case <-left:
	case upErr = <-fromHome:
		select {
		case <-left:
		default:
			ended = true
		}
	}
	if !ended {
		log.Log(ctx, st.level(), p.what+" session ended", "reason", sessionEndReason(ctx, leftErr))
		up.close(0, p.peer+" left")
		return
	}
	code, reason := uint32(wire.CloseCodeServerDraining), "room home lost"
	// The code is on the session, which can end a moment after its stream.
	if se := upstreamSessionError(upErr, func() error { return sessionCloseError(up.sess, time.Second) }); se != nil {
		code, reason = uint32(se.ErrorCode), "room home closed"
		if p.ownReason {
			reason = se.Message
		}
	}
	if p.settle > 0 {
		select {
		case <-left:
		case <-time.After(p.settle):
		}
	}
	log.Info(p.what+" upstream ended", "close_code", code, "err", upErr)
	end(code, reason)
	up.close(0, "")
}
