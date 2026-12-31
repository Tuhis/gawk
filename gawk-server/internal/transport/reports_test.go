// R100 RB2 (docs/103 D3, D4, D6): the identity on viewer and room sessions,
// a standalone viewer's report on /subscribe, a room report, and a report
// made through a proxying pod landing in the home's queue.
package transport

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/reports"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

const testTermsURL = "https://gawk.example/#/terms"

// startReportServer is startRoomServer with D1's knobs set as given and, with
// -reports, a queue on both the transport and the room registry, as Run
// wires them.
func startReportServer(t *testing.T, ctx context.Context, takeReports bool, terms string) (int, *tls.Config, *reports.Queue, func(string) string) {
	t.Helper()
	cfg := config.Config{MaxSubscribers: 5, MaxIdleTimeout: 30 * time.Second, KeepAlivePeriod: 10 * time.Second,
		BroadcastGrace: 5 * time.Minute, Rooms: true, ReleaseVersion: "1.2.3", ServerName: "Lab",
		Reports: takeReports, TermsURL: terms}
	port, clientTLS, r, _, srv := startTestServerCfgLogSrv(t, ctx, cfg, discardLog)
	var q *reports.Queue
	if takeReports {
		q = reports.New(reports.Options{})
		srv.SetReports(q)
	}
	reg := roomsrv.NewRegistry(roomsrv.Options{Broadcasts: srv.RoomBroadcasts(), Obfuscate: r.ObfuscateID,
		Log: discardLog, EmptyGrace: time.Hour, Reports: q})
	srv.SetRooms(reg)
	return port, clientTLS, q, func(p string) string { return fmt.Sprintf("https://127.0.0.1:%d%s", port, p) }
}

func TestViewerAndRoomSessionsAreToldTheIdentity(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	port, tlsCfg, _, url := startReportServer(t, ctx, true, testTermsURL)

	pub := dial(t, ctx, url("/publish"), tlsCfg)
	defer pub.CloseWithError(0, "")
	id, tokenHex, consumed := readPublisherHandshakeMsgs(t, ctx, pub)
	want := wire.RelayIdentity{ServerVersion: "1.2.3", Name: "Lab", Notices: wire.RelayNoticeReports, TermsURL: testTermsURL}
	if got, n := identityFrom(t, append(consumed, collectUniMessages(t, pub, 1500*time.Millisecond)...)); n != 1 || got != want {
		t.Fatalf("publish identity %+v (%d), want %+v once", got, n, want)
	}
	sub := dialSubscriber(t, ctx, port, id, tlsCfg)
	defer sub.CloseWithError(0, "")
	if got, n := identityFrom(t, collectUniMessages(t, sub, 1500*time.Millisecond)); n != 1 || got != want {
		t.Fatalf("subscribe identity %+v (%d), want %+v once", got, n, want)
	}
	room := openControl(t, ctx, url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc"), tlsCfg, "tuhis")
	room.nextState(t)
	if got, n := identityFrom(t, collectUniMessages(t, room.sess, 1500*time.Millisecond)); n != 1 || got != want {
		t.Fatalf("room identity %+v (%d), want %+v once", got, n, want)
	}
}

// A terms URL alone sends the identity too, with a zero notices byte.
func TestTermsURLAloneSendsTheIdentity(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	port, reportTLS, _, url := startReportServer(t, ctx, false, testTermsURL)
	pub := dial(t, ctx, url("/publish"), reportTLS)
	defer pub.CloseWithError(0, "")
	id, _, _ := readPublisherHandshakeMsgs(t, ctx, pub)
	sub := dialSubscriber(t, ctx, port, id, reportTLS)
	defer sub.CloseWithError(0, "")
	got, n := identityFrom(t, collectUniMessages(t, sub, 1500*time.Millisecond))
	if n != 1 || got.Notices != 0 || got.TermsURL != testTermsURL {
		t.Fatalf("identity %+v (%d)", got, n)
	}
}

// The off-path: with neither knob, room sessions get no identity (the
// subscribe half is TestScreeningNoticeOffLeavesPublishSessionsAlone's), and
// a report is refused Unsupported.
func TestWithoutTheKnobsRoomSessionsStayAsTheyWere(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, reportTLS, _, url := startReportServer(t, ctx, false, "")
	pub := dial(t, ctx, url("/publish"), reportTLS)
	defer pub.CloseWithError(0, "")
	id, tokenHex, _ := readPublisherHandshakeMsgs(t, ctx, pub)
	room := openControl(t, ctx, url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc"), reportTLS, "tuhis")
	room.nextState(t)
	if _, n := identityFrom(t, collectUniMessages(t, room.sess, 1500*time.Millisecond)); n != 0 {
		t.Fatalf("room session got %d identities with both knobs off", n)
	}
	room.command(t, wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: 1, Report: wire.Report{Category: 1},
		ReportTarget: wire.ReportTarget{Kind: wire.ReportTargetStream, BroadcastID: id}})
	if e := room.nextEvent(t, wire.RoomEventCommandRejected); e.Reason != wire.RoomRejectUnsupported {
		t.Fatalf("report without -reports = %+v", e)
	}
}

func TestStandaloneReportIsAckedAndQueued(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	port, reportTLS, q, url := startReportServer(t, ctx, true, "")
	pub := dial(t, ctx, url("/publish"), reportTLS)
	defer pub.CloseWithError(0, "")
	id, _, _ := readPublisherHandshakeMsgs(t, ctx, pub)
	sub := dialSubscriber(t, ctx, port, id, reportTLS)
	defer sub.CloseWithError(0, "")

	for i := range 2 {
		if err := sendStandaloneReport(ctx, sub, wire.Report{Category: wire.ReportCategorySexual, Note: "not ok"}); err != nil {
			t.Fatalf("report %d: %v", i, err)
		}
	}
	// The ack goes out before the report is queued.
	waitFor(t, 5*time.Second, func() bool { return q.Len() > 0 }, "the report to be queued")
	recs, _ := q.After("", 0, 0)
	// The second is the same target from the same session: acked, dropped.
	if len(recs) != 1 {
		t.Fatalf("queued %+v", recs)
	}
	r := recs[0]
	if r.TargetKind != adminapi.ReportTargetStream || len(r.BroadcastIDs) != 1 || r.BroadcastIDs[0] != id ||
		r.Category != "sexual" || r.Note != "not ok" || r.ReporterAddr != "127.0.0.1" || r.RoomCode != "" {
		t.Fatalf("record = %+v", r)
	}

	// A malformed report gets no ack and does not end the session.
	st, err := sub.OpenStreamSync(ctx)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = st.Write([]byte{wire.Version, wire.TypeReport, 0, 9, 0, 0})
	_ = st.Close()
	_ = st.SetReadDeadline(time.Now().Add(5 * time.Second))
	if b, _ := io.ReadAll(st); len(b) != 0 {
		t.Fatalf("a malformed report got %x", b)
	}
	if err := sendStandaloneReport(ctx, sub, wire.Report{Category: wire.ReportCategoryOther}); err != nil {
		t.Fatalf("the session did not survive a malformed report: %v", err)
	}
	if n := q.Len(); n != 1 {
		t.Fatalf("%d records queued after repeats and a malformed report, want 1", n)
	}
}

// Without -reports a /subscribe session takes no report: the stream is
// never accepted, so no ack arrives.
func TestStandaloneReportWithoutReportsGetsNoAck(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	port, reportTLS, _, url := startReportServer(t, ctx, false, "")
	pub := dial(t, ctx, url("/publish"), reportTLS)
	defer pub.CloseWithError(0, "")
	id, _, _ := readPublisherHandshakeMsgs(t, ctx, pub)
	sub := dialSubscriber(t, ctx, port, id, reportTLS)
	defer sub.CloseWithError(0, "")
	sctx, scancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer scancel()
	if err := sendStandaloneReport(sctx, sub, wire.Report{Category: 1}); err == nil {
		t.Fatal("a relay without -reports acked a report")
	}
}

func TestRoomReportIsAckedAndQueuedWithTheReporter(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, reportTLS, q, url := startReportServer(t, ctx, true, "")
	pub := dial(t, ctx, url("/publish"), reportTLS)
	defer pub.CloseWithError(0, "")
	id, tokenHex, _ := readPublisherHandshakeMsgs(t, ctx, pub)
	creator := openControl(t, ctx, url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc"), reportTLS, "tuhis")
	st := creator.nextState(t)
	viewer := openControl(t, ctx, url("/room/"+strings.ToLower(st.Code)), reportTLS, "watcher")
	viewer.nextState(t)
	viewer.command(t, wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: 5,
		Report: wire.Report{Category: wire.ReportCategoryHarassment}, ReportTarget: wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: st.YourID}})
	if e := viewer.nextEvent(t, wire.RoomEventReportAck); e.ReportID != 5 {
		t.Fatalf("ack = %+v", e)
	}
	// The ack goes out before the report is queued.
	waitFor(t, 5*time.Second, func() bool { return q.Len() > 0 }, "the report to be queued")
	recs, _ := q.After("", 0, 0)
	if len(recs) != 1 || recs[0].ReporterAddr != "127.0.0.1" || recs[0].ReporterNickname != "watcher" ||
		recs[0].TargetNickname != "tuhis" || recs[0].RoomCode != strings.ToLower(st.Code) || recs[0].RoomEpoch == 0 {
		t.Fatalf("queued %+v", recs)
	}
}

// D6: a report made through a proxying pod is resolved and queued on the
// home, with the reporter's own address carried over the PSK-gated forward.
func TestProxiedRoomReportLandsInTheHomeQueue(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	f := newRoomFleet(t)
	f.reports = true
	a := f.startRoomPod(t, ctx, "pod-a")
	b := f.startRoomPod(t, ctx, "pod-b")

	pub, id, tokenHex := dialPublisherHandshake(t, ctx, a.port, f.clientTLS)
	defer pub.CloseWithError(0, "")
	creator := openControl(t, ctx, a.url("/room/new?broadcast="+id+"&resume="+tokenHex+"&label=pc"), f.clientTLS, "tuhis")
	st := creator.nextState(t)
	code := strings.ToLower(st.Code)
	waitFor(t, 15*time.Second, func() bool {
		home, ok := b.store.Resolve(code)
		return ok && home.Live && home.Holder == "pod-a"
	}, "pod-b to resolve the home")

	joiner := openControl(t, ctx, b.url("/room/"+code), f.clientTLS, "viewer")
	joiner.nextState(t)
	joiner.command(t, wire.RoomCommand{Kind: wire.RoomCommandReport, ReportID: 9,
		Report: wire.Report{Category: wire.ReportCategorySpam}, ReportTarget: wire.ReportTarget{Kind: wire.ReportTargetPerson, ParticipantID: st.YourID}})
	if e := joiner.nextEvent(t, wire.RoomEventReportAck); e.ReportID != 9 {
		t.Fatalf("ack = %+v", e)
	}
	// The ack goes out before the report is queued.
	waitFor(t, 5*time.Second, func() bool { return a.reports.Len() > 0 }, "the report to be queued")
	recs, _ := a.reports.After("", 0, 0)
	if len(recs) != 1 || recs[0].ReporterAddr != "127.0.0.1" || recs[0].ReporterNickname != "viewer" {
		t.Fatalf("home queue = %+v", recs)
	}
	if b.reports.Len() != 0 {
		t.Fatalf("the proxying pod queued %d", b.reports.Len())
	}
	// A participant's own query cannot plant an address: peer= is stripped
	// from what the proxy forwards.
	if p := roomProxyPath(code, 1, map[string][]string{"peer": {"203.0.113.9"}}); strings.Contains(p, "203.0.113.9") {
		t.Fatalf("proxy path carries a planted peer: %s", p)
	}
}

// sendStandaloneReport is a viewer's report: one bidi stream, the Report,
// the send side closed, and the ReportAck read to the end.
func sendStandaloneReport(ctx context.Context, sess *webtransport.Session, rep wire.Report) error {
	st, err := sess.OpenStreamSync(ctx)
	if err != nil {
		return err
	}
	msg, err := wire.AppendReport(nil, rep)
	if err != nil {
		return err
	}
	if _, err := st.Write(msg); err != nil {
		return err
	}
	if err := st.Close(); err != nil {
		return err
	}
	if d, ok := ctx.Deadline(); ok {
		_ = st.SetReadDeadline(d)
	} else {
		_ = st.SetReadDeadline(time.Now().Add(5 * time.Second))
	}
	ack, err := io.ReadAll(st)
	if err != nil {
		return err
	}
	return wire.ParseReportAck(ack)
}
