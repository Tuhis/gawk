package transport

// R100 on the transport (docs/103 D3, D4): the identity a viewer's session
// is told, and a standalone viewer's report on its /subscribe session.
//
// No log line here names the reporter's address: the address goes into the
// queue record and nowhere else (TestReportCodeLogsNoAddress walks this
// file).

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/netip"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// reportStreamTimeout bounds one report stream: the client writes a few
// hundred bytes and closes its side, so anything slower is not a client.
const reportStreamTimeout = 10 * time.Second

// maxReportStreams bounds the report streams one /subscribe session may
// have open at once; the rest are refused unread.
const maxReportStreams = 2

// SetReports installs R100's report queue (docs/103 D8). Called once from
// Run before the server accepts a session; nil leaves reports off.
func (s *Server) SetReports(q *reports.Queue) { s.reports = q }

// viewerIdentityOn is D3's switch: with -reports or -terms-url, every
// /subscribe and room session is told the relay's identity, because that is
// the session that has to say whether Report exists. With both off those
// sessions stay byte-identical.
func (s *Server) viewerIdentityOn() bool {
	return s.cfg.Reports || s.cfg.TermsURL != ""
}

// publishIdentityOn is when the publish route sends the identity itself: R40's
// -screening-notice, and since R100 either of D1's knobs (docs/103 §5.2).
func (s *Server) publishIdentityOn() bool {
	return s.cfg.ScreeningNotice || s.viewerIdentityOn()
}

// acceptReports serves a /subscribe session's report streams until the
// session ends (docs/103 D4): each one is a Report the client wrote and
// closed, answered by a ReportAck. id is the session's broadcast; addr the
// viewer's.
func (s *Server) acceptReports(sess *webtransport.Session, id string, addr netip.Addr, log *slog.Logger) {
	q := s.reports
	ctx := sess.Context()
	limiter := q.NewSession()
	slots := make(chan struct{}, maxReportStreams)
	for {
		stream, err := sess.AcceptStream(ctx)
		if err != nil {
			return
		}
		select {
		case slots <- struct{}{}:
		default:
			stream.CancelRead(0)
			stream.CancelWrite(0)
			continue
		}
		go func() {
			defer func() { <-slots }()
			s.serveReportStream(stream, id, addr, limiter, log)
		}()
	}
}

// reportStream is the part of a bidirectional stream serveReportStream uses.
type reportStream interface {
	io.Reader
	io.Writer
	Close() error
	SetDeadline(time.Time) error
	CancelRead(webtransport.StreamErrorCode)
	CancelWrite(webtransport.StreamErrorCode)
}

func (s *Server) serveReportStream(stream reportStream, id string, addr netip.Addr, limiter *reports.Session, log *slog.Logger) {
	_ = stream.SetDeadline(time.Now().Add(reportStreamTimeout))
	msg, err := io.ReadAll(io.LimitReader(stream, wire.MaxReportSize+1))
	if err != nil || len(msg) > wire.MaxReportSize {
		stream.CancelRead(0)
		stream.CancelWrite(0)
		log.Debug("report stream refused", "reason", reportReadReason(err, len(msg)))
		return
	}
	rep, err := wire.ParseReport(msg)
	if err != nil {
		stream.CancelWrite(0)
		log.Debug("report malformed", "err", err)
		return
	}
	// The ack goes out whatever the limits say (D5).
	if _, err := stream.Write(wire.AppendReportAck(nil)); err != nil {
		stream.CancelWrite(0)
		return
	}
	_ = stream.Close()
	limiter.Submit(addr, "stream:"+id, adminapi.ReportRecord{
		Category:     wire.ReportCategoryName(rep.Category),
		Note:         rep.Note,
		TargetKind:   adminapi.ReportTargetStream,
		BroadcastIDs: []string{id},
	})
}

func reportReadReason(err error, n int) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, io.ErrUnexpectedEOF):
		return "timeout"
	case err != nil:
		return "read"
	case n > wire.MaxReportSize:
		return "oversize"
	}
	return "unknown"
}
