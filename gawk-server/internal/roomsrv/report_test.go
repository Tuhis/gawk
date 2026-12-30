package roomsrv

import (
	"errors"
	"net/netip"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/rooms"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R100 (docs/103 D4–D6, D15): a participant's report is resolved on the
// home pod, queued with what the room knows, and acked whatever happens.

func reportCmd(id uint16, t wire.ReportTarget) wire.RoomCommand {
	return wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: id,
		Report: wire.Report{Category: wire.ReportCategoryHarassment, Note: "rude"}, ReportTarget: t}
}

func reportFixture(t *testing.T) (*fixture, *reports.Queue) {
	t.Helper()
	q := reports.New(reports.Options{})
	return newFixture(t, func(o *Options) { o.Reports = q }), q
}

var reporterAddr = netip.MustParseAddr("198.51.100.4")

// attachOwn has p attach id, so p owns a stream in the room; watch is any
// participant's conn that sees the attachment arrive.
func (f *fixture) attachOwn(t *testing.T, p *Participant, watch *fakeConn, id string) {
	t.Helper()
	f.bc.set(id, BroadcastState{Live: true, Viewers: 1})
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandAttach, BroadcastID: id, ResumeToken: f.tokens.MintResume(id), Label: "laptop"})
	watch.nextEvent(t, wire.RoomEventAttachmentAdded)
}

func TestReportAPersonResolvesTheirStreamsAndAcks(t *testing.T) {
	f, q := reportFixture(t)
	res := f.mint(t, "ABCDEF")
	streamer, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	viewer, vc := f.join(t, res.Code, "watcher", Grants{RemoteAddr: reporterAddr}, nil)
	vc.nextState(t)
	f.attachOwn(t, streamer, vc, "GHJKMN")

	viewer.HandleCommand(reportCmd(7, wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: streamer.ID()}))
	if e := vc.nextEvent(t, wire.RoomEventReportAck); e.ReportID != 7 {
		t.Fatalf("ack = %+v", e)
	}
	got, _ := q.After("", 0, 0)
	if len(got) != 1 {
		t.Fatalf("queued = %+v", got)
	}
	r := got[0]
	if r.TargetKind != adminapi.ReportTargetPerson || r.ParticipantID != int(streamer.ID()) || r.TargetNickname != "tuhis" ||
		len(r.BroadcastIDs) != 1 || r.BroadcastIDs[0] != "GHJKMN" || r.RoomCode != res.Code ||
		r.Category != "harassment" || r.Note != "rude" || r.ReporterNickname != "watcher" || r.ReporterAddr != reporterAddr.String() {
		t.Errorf("record = %+v", r)
	}

	// A second report about the same person from the same session is acked
	// and dropped (D5, D7); reporting their stream is a different target.
	viewer.HandleCommand(reportCmd(8, wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: streamer.ID()}))
	vc.nextEvent(t, wire.RoomEventReportAck)
	viewer.HandleCommand(reportCmd(9, wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: "GHJKMN"}))
	vc.nextEvent(t, wire.RoomEventReportAck)
	// A stream nobody in the room owns (the minted one) is reported by its
	// label.
	viewer.HandleCommand(reportCmd(10, wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: "ABCDEF"}))
	vc.nextEvent(t, wire.RoomEventReportAck)
	got, _ = q.After("", 0, 0)
	if len(got) != 3 || got[1].TargetKind != adminapi.ReportTargetStream || got[1].ParticipantID != int(streamer.ID()) ||
		got[1].BroadcastIDs[0] != "GHJKMN" || got[1].TargetNickname != "tuhis" {
		t.Fatalf("after a duplicate and a stream report: %+v", got)
	}
	if r := got[2]; r.ParticipantID != 0 || r.TargetNickname != "pc" || r.BroadcastIDs[0] != "ABCDEF" {
		t.Fatalf("unowned stream report = %+v", r)
	}
}

func TestReportRefusalsAreAckedAndDropped(t *testing.T) {
	f, q := reportFixture(t)
	res := f.mint(t, "ABCDEF")
	streamer, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	f.attachOwn(t, streamer, sc, "GHJKMN")
	for i, target := range []wire.ReportTarget{
		{Kind: wire.ReportTargetPerson, ParticipantID: streamer.ID()}, // yourself
		{Kind: wire.ReportTargetStream, BroadcastID: "GHJKMN"},        // your own stream
		{Kind: wire.ReportTargetPerson, ParticipantID: 999},           // nobody
		{Kind: wire.ReportTargetStream, BroadcastID: "PQRSTV"},        // not in this room
	} {
		streamer.HandleCommand(reportCmd(uint16(i+1), target))
		if e := sc.nextEvent(t, wire.RoomEventReportAck); e.ReportID != uint16(i+1) {
			t.Fatalf("ack %d = %+v", i, e)
		}
	}
	if q.Len() != 0 {
		t.Fatalf("queued %d", q.Len())
	}
}

func TestReportWithoutTheQueueIsUnsupported(t *testing.T) {
	f := newFixture(t, nil)
	res := f.mint(t, "ABCDEF")
	streamer, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	_, vc := f.join(t, res.Code, "v", Grants{}, nil)
	vc.nextState(t)
	streamer.HandleCommand(reportCmd(1, wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: "ABCDEF"}))
	if e := sc.nextEvent(t, wire.RoomEventCommandRejected); e.Command != wire.RoomCommandReport || e.Reason != wire.RoomRejectUnsupported {
		t.Fatalf("reject = %+v", e)
	}
}

func TestReportANativeVoiceUserKeepsTheName(t *testing.T) {
	f, q := reportFixture(t)
	res := f.mint(t, "ABCDEF")
	_, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	viewer, vc := f.join(t, res.Code, "watcher", Grants{}, nil)
	vc.nextState(t)
	viewer.HandleCommand(reportCmd(3, wire.ReportTarget{Kind: wire.ReportTargetVoiceUser, VoiceSession: 42, VoiceName: "Bob"}))
	vc.nextEvent(t, wire.RoomEventReportAck)
	got, _ := q.After("", 0, 0)
	if len(got) != 1 || got[0].TargetKind != adminapi.ReportTargetVoiceUser || got[0].VoiceSession != 42 ||
		got[0].VoiceName != "Bob" || got[0].ReporterAddr != "" {
		t.Fatalf("record = %+v", got)
	}
}

// D15: the operator's address read and Remove, with the home epoch.
func TestAdminParticipantAndRemove(t *testing.T) {
	f, _ := reportFixture(t)
	res := f.mint(t, "ABCDEF")
	_, sc := f.join(t, res.Code, "tuhis", Grants{Creator: true, AttachOK: true}, res.CreatorToken)
	sc.nextState(t)
	target, tc := f.join(t, res.Code, "troll", Grants{RemoteAddr: reporterAddr}, nil)
	tc.nextState(t)
	epoch, _ := f.reg.Epoch(res.Code)

	if _, err := f.reg.AdminParticipant(res.Code, epoch+1, target.ID()); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("stale epoch read = %v", err)
	}
	if err := f.reg.AdminRemove(res.Code, epoch+1, target.ID()); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("stale epoch remove = %v", err)
	}
	if _, err := f.reg.AdminParticipant(res.Code, epoch, 999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("nobody = %v", err)
	}
	if _, err := f.reg.AdminParticipant("ZZZZZZ", epoch, target.ID()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no room = %v", err)
	}
	got, err := f.reg.AdminParticipant(res.Code, epoch, target.ID())
	if err != nil || got.RemoteIP != reporterAddr.String() || got.Nickname != "troll" || got.ID != int(target.ID()) ||
		got.Schema != adminapi.SchemaRoomParticipantAddress {
		t.Fatalf("read = %+v, %v", got, err)
	}
	if rooms := f.reg.AdminRooms(); len(rooms) != 1 || rooms[0].Epoch != epoch {
		t.Fatalf("admin row epoch = %+v, want %d", rooms, epoch)
	}

	if err := f.reg.AdminRemove(res.Code, epoch, target.ID()); err != nil {
		t.Fatal(err)
	}
	tc.nextEvent(t, wire.RoomEventRemoved)
	if code := waitClosed(t, tc); code != wire.CloseCodeRoomRemoved {
		t.Fatalf("close = %d, want 4021", code)
	}
	waitFor(t, func() bool {
		_, err := f.reg.AdminParticipant(res.Code, epoch, target.ID())
		return errors.Is(err, ErrNotFound)
	}, "the removed participant is gone")
}

// A static room that ends and is created again on a single pod (the rooms
// file loses it for a poll, an operator removes and restores it, a party
// wall is switched off and on) starts its participant IDs at 1 again, so it
// must have a new home epoch: the participant routes then refuse the first
// room's (code, epoch, ID) instead of acting on whoever holds that ID now.
func TestARecreatedStaticRoomHasANewEpoch(t *testing.T) {
	f, _ := reportFixture(t)
	f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "lan-team"}})
	reported, rc := f.join(t, "lan-team", "troll", Grants{RemoteAddr: reporterAddr}, nil)
	rc.nextState(t)
	epoch, ok := f.reg.Epoch("lan-team")
	if !ok {
		t.Fatal("no epoch for the first room")
	}

	f.reg.ReplaceStatic(nil)
	f.reg.ReplaceStatic([]rooms.FileRoom{{Code: "lan-team"}})
	other, oc := f.join(t, "lan-team", "bystander", Grants{RemoteAddr: netip.MustParseAddr("203.0.113.9")}, nil)
	oc.nextState(t)
	if other.ID() != reported.ID() {
		t.Fatalf("the new room gave participant ID %d, want the first room's %d again", other.ID(), reported.ID())
	}

	if _, err := f.reg.AdminParticipant("lan-team", epoch, other.ID()); !errors.Is(err, ErrStaleEpoch) {
		t.Errorf("the first room's (epoch, ID) read in the new room = %v, want ErrStaleEpoch", err)
	}
	if err := f.reg.AdminRemove("lan-team", epoch, other.ID()); !errors.Is(err, ErrStaleEpoch) {
		t.Errorf("the first room's (epoch, ID) removed in the new room = %v, want ErrStaleEpoch", err)
	}
}
