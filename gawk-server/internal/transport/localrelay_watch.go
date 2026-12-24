package transport

import (
	"bytes"
	"log/slog"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// watchLocalRelayInfo re-sends a publish session's 0x18 whenever its
// encoding changes, until the session ends. first is the message already
// sent.
func (s *Server) watchLocalRelayInfo(sess *webtransport.Session, link HomeLink, publishID string, first []byte, log *slog.Logger) {
	if publishID == "" {
		return
	}
	last := first
	pending := make(chan struct{}, 1)
	cancel := link.WatchLocalRelayInfo(publishID, func() {
		select {
		case pending <- struct{}{}:
		default:
		}
	})
	go func() {
		defer cancel()
		for {
			select {
			case <-sess.Context().Done():
				return
			case <-pending:
			}
			msg, err := wire.AppendLocalRelayInfo(nil, link.LocalRelayInfo(publishID))
			if err != nil {
				log.Warn("local relay info update skipped: encode failed", "err", err)
				continue
			}
			if bytes.Equal(msg, last) {
				continue
			}
			last = msg
			if err := sendUniMessage(sess, msg); err != nil {
				log.Debug("local relay info update not sent", "err", err)
			}
		}
	}()
}
