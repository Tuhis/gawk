package main

// R100 (docs/103 RB9): the sim as a reporter, so the e2e lanes can send a
// viewer's report from a container or a kind runner without a browser.
// Both of the wire's report forms, as an app sends them:
//
//   - In a room (-code with -report): one RoomCommandReport after the first
//     RoomState, its target resolved from that state — "person:<nickname>"
//     the participant of that name, "stream:<broadcastID>" that stream. The
//     relay's RoomEventReportAck prints as
//
//     {"type":"reportAck","reportID":1}
//
//   - Standalone (-report-standalone <broadcastID>): a /subscribe session
//     to that broadcast, one Report on a bidirectional stream, the write
//     side closed, and the ReportAck read to the end; it prints the same
//     line without a reportID and exits 0.
//
// -report-category takes the events vocabulary (sexual, violence,
// harassment, spam, illegal, other) and -report-note the reporter's words.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// roomReportID is the one report a sim sends per session; the ack echoes it.
const roomReportID = 1

// reportOpts is the report half of the command line.
type reportOpts struct {
	// target is -report as given: "person:<nick>" or "stream:<id>".
	target string
	// standalone is -report-standalone's broadcast ID.
	standalone string
	category   uint8
	note       string
}

type reportAckJSON struct {
	Type     string `json:"type"`
	ReportID uint16 `json:"reportID,omitempty"`
}

// reportCategory maps the events vocabulary back to the wire's value.
func reportCategory(name string) (uint8, error) {
	for c := uint8(1); ; c++ {
		n := wire.ReportCategoryName(c)
		if n == "" {
			return 0, fmt.Errorf("-report-category %q: want sexual, violence, harassment, spam, illegal or other", name)
		}
		if n == name {
			return c, nil
		}
	}
}

// parseReportTarget checks -report's shape; the nickname is resolved later,
// against the room's state.
func parseReportTarget(s string) error {
	kind, val, ok := strings.Cut(s, ":")
	if !ok || val == "" || (kind != "person" && kind != "stream") {
		return fmt.Errorf("-report %q: want person:<nickname> or stream:<broadcastID>", s)
	}
	return nil
}

// roomReportCommand resolves -report against the room's state into the
// command to send.
func roomReportCommand(r reportOpts, st wire.RoomState) (wire.RoomCommand, error) {
	cmd := wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: roomReportID,
		Report: wire.Report{Category: r.category, Note: r.note}}
	kind, val, _ := strings.Cut(r.target, ":")
	switch kind {
	case "stream":
		cmd.ReportTarget = wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: val}
		return cmd, nil
	case "person":
		for _, p := range st.Participants {
			if p.Nickname == val && p.ID != st.YourID {
				cmd.ReportTarget = wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: p.ID}
				return cmd, nil
			}
		}
		return cmd, fmt.Errorf("-report: nobody else in room %s is named %q", st.Code, val)
	}
	return cmd, fmt.Errorf("-report %q: want person:<nickname> or stream:<broadcastID>", r.target)
}

// reportStream is the part of a bidirectional stream a standalone report
// uses.
type reportStream interface {
	io.Reader
	io.Writer
	Close() error
	SetDeadline(time.Time) error
}

// sendStandaloneReport writes one Report, closes the write side and reads
// the answer to the end, which must be one ReportAck.
func sendStandaloneReport(str reportStream, rep wire.Report) error {
	msg, err := wire.AppendReport(nil, rep)
	if err != nil {
		return err
	}
	_ = str.SetDeadline(time.Now().Add(10 * time.Second))
	if _, err := str.Write(msg); err != nil {
		return fmt.Errorf("write report: %w", err)
	}
	if err := str.Close(); err != nil {
		return fmt.Errorf("close report: %w", err)
	}
	ack, err := io.ReadAll(io.LimitReader(str, 64))
	if err != nil {
		return fmt.Errorf("read ack: %w", err)
	}
	return wire.ParseReportAck(ack)
}

// runStandaloneReport is -report-standalone: dial /subscribe/{id}, report,
// print the ack. Exit codes as run's (3 for a refused dial).
func runStandaloneReport(ctx context.Context, d *webtransport.Transport, o options, hdr http.Header, enc *json.Encoder) int {
	dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	rsp, sess, err := d.Dial(dialCtx, o.url+"/subscribe/"+url.PathEscape(o.report.standalone), hdr)
	cancel()
	if err != nil {
		return dialFailed(rsp, err, o.url, os.Stderr)
	}
	defer sess.CloseWithError(0, "roomsim done")
	str, err := sess.OpenStreamSync(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "gawk-roomsim: open report stream: %v\n", err)
		return 1
	}
	if err := sendStandaloneReport(str, wire.Report{Category: o.report.category, Note: o.report.note}); err != nil {
		fmt.Fprintf(os.Stderr, "gawk-roomsim: standalone report: %v\n", err)
		return 1
	}
	_ = enc.Encode(reportAckJSON{Type: "reportAck"})
	return 0
}
