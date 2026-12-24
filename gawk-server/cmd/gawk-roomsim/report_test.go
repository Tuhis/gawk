package main

import (
	"bytes"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 RB9: the report flags are the lanes' contract (e2e/reports-assert.sh,
// e2e/reports-cluster-assert.sh), so each rule is pinned.
func TestParseArgsReport(t *testing.T) {
	o, err := parseArgs([]string{"-code", "devroom", "-nick", "rita", "-report", "person:mallory",
		"-report-category", "harassment", "-report-note", "slurs in voice"})
	if err != nil {
		t.Fatal(err)
	}
	if o.report.target != "person:mallory" || o.report.category != wire.ReportCategoryHarassment || o.report.note != "slurs in voice" {
		t.Fatalf("report = %+v", o.report)
	}
	if o.path != "/room/devroom?name=rita" {
		t.Fatalf("path = %q", o.path)
	}

	o, err = parseArgs([]string{"-report-standalone", "AB2CD3", "-url", "https://relay:4433/"})
	if err != nil {
		t.Fatal(err)
	}
	if o.report.standalone != "AB2CD3" || o.report.category != wire.ReportCategoryOther || o.url != "https://relay:4433" {
		t.Fatalf("standalone = %+v (url %q)", o.report, o.url)
	}

	for _, tc := range []struct {
		args    []string
		wantErr string
	}{
		{[]string{"-report", "person:x"}, "-report requires -code"},
		{[]string{"-code", "x", "-report", "nobody"}, "want person:<nickname> or stream:<broadcastID>"},
		{[]string{"-code", "x", "-report", "person:"}, "want person:<nickname>"},
		{[]string{"-code", "x", "-report", "voice:x"}, "want person:<nickname>"},
		{[]string{"-code", "x", "-report", "person:x", "-report-category", "rude"}, `-report-category "rude"`},
		{[]string{"-code", "x", "-report", "person:x", "-report-note", strings.Repeat("n", wire.MaxReportNoteRunes+1)}, "-report-note"},
		{[]string{"-report-standalone", "AB2CD3", "-code", "x"}, "-report-standalone excludes"},
		{[]string{"-report-standalone", "AB2CD3", "-report", "person:x"}, "-report-standalone excludes"},
		{[]string{"-report-standalone", "AB2CD3", "-publish"}, "-report-standalone excludes"},
	} {
		if _, err := parseArgs(tc.args); err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Errorf("%v: err = %v, want containing %q", tc.args, err, tc.wantErr)
		}
	}
}

func TestRoomReportCommandResolvesTheTarget(t *testing.T) {
	st := wire.RoomState{Code: "devroom", YourID: 3, Participants: []wire.RoomParticipant{
		{ID: 2, Nickname: "mallory"}, {ID: 3, Nickname: "mallory"}, {ID: 4, Nickname: "rita"},
	}}
	r := reportOpts{target: "person:mallory", category: wire.ReportCategorySpam, note: "n"}
	cmd, err := roomReportCommand(r, st)
	if err != nil {
		t.Fatal(err)
	}
	// Never yourself, even under the same name.
	if cmd.Kind != wire.RoomCommandReport || cmd.ReportID != roomReportID || cmd.ReportTarget.Kind != wire.ReportTargetPerson ||
		cmd.ReportTarget.ParticipantID != 2 || cmd.Report != (wire.Report{Category: wire.ReportCategorySpam, Note: "n"}) {
		t.Fatalf("cmd = %+v", cmd)
	}
	cmd, err = roomReportCommand(reportOpts{target: "stream:AB2CD3", category: 1}, st)
	if err != nil || cmd.ReportTarget != (wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: "AB2CD3"}) {
		t.Fatalf("stream cmd = %+v, %v", cmd, err)
	}
	if _, err := roomReportCommand(reportOpts{target: "person:zed", category: 1}, st); err == nil || !strings.Contains(err.Error(), `named "zed"`) {
		t.Fatalf("unknown nickname: %v", err)
	}
}

// -report sends its command once, after the first RoomState, and the
// relay's ack prints as its own line.
func TestPumpSendsTheRoomReportAndPrintsTheAck(t *testing.T) {
	var stream bytes.Buffer
	stream.Write(stateRec(t, wire.RoomState{Seq: 1, YourID: 3, Code: "devroom",
		Participants: []wire.RoomParticipant{{ID: 2, Nickname: "mallory"}, {ID: 3, Nickname: "rita"}}}))
	stream.Write(eventRec(t, wire.RoomEvent{Kind: wire.RoomEventReportAck, ReportID: roomReportID}))
	stream.Write(stateRec(t, wire.RoomState{Seq: 2, YourID: 3, Code: "devroom"}))

	r := reportOpts{target: "person:mallory", category: wire.ReportCategoryOther}
	var out, sent bytes.Buffer
	err := pumpWith(&stream, json.NewEncoder(&out), io.Discard, func(st wire.RoomState) error {
		cmd, err := roomReportCommand(r, st)
		if err != nil {
			return err
		}
		return sendCommand(&sent, cmd)
	})
	if err != io.EOF {
		t.Fatalf("pump: %v", err)
	}
	want := commandRec(t, wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: roomReportID,
		Report: wire.Report{Category: wire.ReportCategoryOther}, ReportTarget: wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: 2}})
	if !bytes.Equal(sent.Bytes(), want) {
		t.Fatalf("sent %x, want %x", sent.Bytes(), want)
	}
	lines := decodeLines(t, out.String())
	if len(lines) != 3 || lines[1]["type"] != "reportAck" || lines[1]["reportID"] != float64(roomReportID) {
		t.Fatalf("lines:\n%s", out.String())
	}
}

// fakeReportStream records what the sim writes and answers with reply.
type fakeReportStream struct {
	wrote  bytes.Buffer
	closed bool
	reply  *bytes.Reader
}

func (f *fakeReportStream) Read(p []byte) (int, error)  { return f.reply.Read(p) }
func (f *fakeReportStream) Write(p []byte) (int, error) { return f.wrote.Write(p) }
func (f *fakeReportStream) Close() error                { f.closed = true; return nil }
func (f *fakeReportStream) SetDeadline(time.Time) error { return nil }

func TestSendStandaloneReport(t *testing.T) {
	rep := wire.Report{Category: wire.ReportCategoryViolence, Note: "gore"}
	str := &fakeReportStream{reply: bytes.NewReader(wire.AppendReportAck(nil))}
	if err := sendStandaloneReport(str, rep); err != nil {
		t.Fatal(err)
	}
	want, _ := wire.AppendReport(nil, rep)
	if !bytes.Equal(str.wrote.Bytes(), want) || !str.closed {
		t.Fatalf("wrote %x (closed %v), want %x", str.wrote.Bytes(), str.closed, want)
	}
	// Anything but exactly one ack is a failure.
	for _, reply := range [][]byte{nil, {wire.Version, wire.TypeReportAck}, append(wire.AppendReportAck(nil), 0)} {
		if err := sendStandaloneReport(&fakeReportStream{reply: bytes.NewReader(reply)}, rep); err == nil {
			t.Errorf("reply %x accepted", reply)
		}
	}
}
