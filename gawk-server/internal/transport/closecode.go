package transport

import (
	"context"
	"errors"
	"time"

	"github.com/quic-go/webtransport-go"
)

// closingSession is what sessionCloseError needs of a session: a
// *webtransport.Session, or a PoP leg behind its test seam.
type closingSession interface {
	Context() context.Context
	AcceptUniStream(context.Context) (*webtransport.ReceiveStream, error)
}

// sessionCloseError returns the error a session closed with, waiting up to
// wait for it to close; nil if it is still open then. A closed session's
// stream map holds its close error (a *webtransport.SessionError when the
// peer closed with a code); any streams still queued ahead of it are
// accepted and dropped. The session's Context carries no cause, so this is
// the one place the code can be read after the fact.
func sessionCloseError(sess closingSession, wait time.Duration) error {
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case <-sess.Context().Done():
	case <-t.C:
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), wait)
	defer cancel()
	for {
		if _, err := sess.AcceptUniStream(ctx); err != nil {
			return err
		}
	}
}

// upstreamSessionError is how a proxied session's upstream ended, when it
// ended with a code: the copy's own error if it is the session error, else
// the session's close error. Closing a session resets its streams and
// queues the close capsule, and the reset can arrive first, so a copy from
// the upstream can end with a stream error or EOF while the code is only on
// the session. nil means no code: the caller's non-terminal default.
func upstreamSessionError(copyErr error, closeErr func() error) *webtransport.SessionError {
	var se *webtransport.SessionError
	if errors.As(copyErr, &se) {
		return se
	}
	if errors.As(closeErr(), &se) {
		return se
	}
	return nil
}
