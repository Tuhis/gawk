package store_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-admin/internal/store/storetest"
	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/events"
)

// R100 (docs/103 D9–D14): report incidents, with a fake clock throughout.

var reportKey = []byte("test-report-hash-key-0123456789")

// reportRec is one relay record: a report about participant 4 of room
// r7k3mx in home epoch 3, by a reporter at addr.
func reportRec(seq uint64, kind string, ids []string, addr, reporter string) adminapi.ReportRecord {
	return adminapi.ReportRecord{
		Seq: seq, ReceivedAt: t0.Add(time.Duration(seq) * time.Second), Category: events.ReportCategoryHarassment,
		Note: fmt.Sprintf("note %d", seq), TargetKind: kind, RoomCode: "r7k3mx", RoomEpoch: 3, ParticipantID: 4,
		TargetNickname: "Alice", BroadcastIDs: ids, VoiceLive: true,
		ReporterNickname: reporter, ReporterAddr: addr,
	}
}

// ingest hashes and stores one record the way the leader's pull does.
func ingest(t *testing.T, s *store.Store, pod, boot string, rec adminapi.ReportRecord, at time.Time) (store.ReportIncident, store.IngestStatus) {
	t.Helper()
	in, err := store.NewReportIngest(pod, boot, rec, store.HashReporter(reportKey, rec.ReporterAddr))
	if err != nil {
		t.Fatalf("NewReportIngest(%d): %v", rec.Seq, err)
	}
	inc, status, err := s.IngestReport(t.Context(), in, at, nil)
	if err != nil {
		t.Fatalf("IngestReport(%d): %v", rec.Seq, err)
	}
	return inc, status
}

// D11: Report stream on someone's tile and Report person on the same someone
// fold into one incident, which becomes a person incident; one page.
func TestAStreamReportAndAPersonReportFoldIntoOneIncident(t *testing.T) {
	s := storetest.New(t)
	stream := reportRec(1, events.ReportTargetStream, []string{"ABC234"}, "198.51.100.1", "Bob")
	stream.ParticipantID = 0 // the tile's owner unknown to this report
	first, st := ingest(t, s, "gawk-server-0", "boot-a", stream, t0)
	if st != store.IngestOpened || first.TargetKind != events.ReportTargetStream {
		t.Fatalf("first report: %s, %+v", st, first)
	}
	second, st := ingest(t, s, "gawk-server-1", "boot-b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.2", "Carol"), t0.Add(time.Minute))
	if st != store.IngestJoined || second.ID != first.ID {
		t.Fatalf("second report: %s into %d, want joined %d", st, second.ID, first.ID)
	}
	if second.TargetKind != events.ReportTargetPerson || second.ParticipantID != 4 || second.RoomEpoch != 3 ||
		second.Count != 2 || second.Reporters != 2 || second.Note != "note 1" {
		t.Fatalf("folded incident = %+v", second)
	}
	if n := len(eventsOfType(t, s, store.EventReportReceived)); n != 1 {
		t.Fatalf("%d report.received events, want 1: the second report pages nobody", n)
	}
}

// D11: a camera-only person who later starts a stream too stays one incident,
// and a later report about the stream alone joins it through the stream's ID.
func TestACameraOnlyPersonWhoLaterStreamsStaysOneIncident(t *testing.T) {
	s := storetest.New(t)
	cam, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"CAM789"}, "198.51.100.1", "Bob"), t0)
	both, st := ingest(t, s, "p", "b", reportRec(2, events.ReportTargetPerson, []string{"CAM789", "ABC234"}, "198.51.100.2", "Carol"), t0)
	if st != store.IngestJoined || both.ID != cam.ID || !slices.Equal(both.BroadcastIDs, []string{"CAM789", "ABC234"}) {
		t.Fatalf("after the stream started: %s %+v", st, both)
	}
	streamOnly := reportRec(3, events.ReportTargetStream, []string{"ABC234"}, "198.51.100.3", "")
	streamOnly.RoomCode, streamOnly.ParticipantID = "", 0
	got, st := ingest(t, s, "p", "b", streamOnly, t0)
	if st != store.IngestJoined || got.ID != cam.ID || got.Count != 3 || got.TargetKind != events.ReportTargetPerson {
		t.Fatalf("a standalone stream report: %s %+v", st, got)
	}
}

// OD8: a brigade of 20 reporters is one incident, one page, with the count
// and the distinct reporters; the same reporter twice is one reporter.
func TestABrigadeIsOnePage(t *testing.T) {
	s := storetest.New(t)
	var last store.ReportIncident
	for i := 1; i <= 20; i++ {
		last, _ = ingest(t, s, "p", "b", reportRec(uint64(i), events.ReportTargetPerson, []string{"ABC234"},
			fmt.Sprintf("198.51.100.%d", i), fmt.Sprintf("r%d", i)), t0)
	}
	again, _ := ingest(t, s, "p", "b", reportRec(21, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "r1"), t0)
	if again.ID != last.ID || again.Count != 21 || again.Reporters != 20 {
		t.Fatalf("brigade: %+v, want 21 reports from 20 reporters", again)
	}
	if n := len(eventsOfType(t, s, store.EventReportReceived)); n != 1 {
		t.Fatalf("%d pages, want 1", n)
	}
}

// A single relay's home epoch is a random uint64 (roomsrv.randomEpoch), so
// half of them are at or above 2^63. The incident must hand back the epoch
// the relay gave, bit for bit, or Remove names a stale epoch and the relay
// answers 409 (found by the R100 RB9 compose lane).
func TestAnEpochAboveInt64RoundTrips(t *testing.T) {
	s := storetest.New(t)
	rec := reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob")
	rec.RoomEpoch = 1<<63 + 12345
	inc, _ := ingest(t, s, "p", "b", rec, t0)
	got, err := s.GetReportIncident(t.Context(), inc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if inc.RoomEpoch != rec.RoomEpoch || got.RoomEpoch != rec.RoomEpoch {
		t.Fatalf("epoch = %d (ingest) / %d (read), want %d", inc.RoomEpoch, got.RoomEpoch, rec.RoomEpoch)
	}
	// And a second report in the same epoch still folds into it.
	rec2 := reportRec(2, events.ReportTargetPerson, nil, "198.51.100.3", "Dan")
	rec2.RoomEpoch = rec.RoomEpoch
	joined, st := ingest(t, s, "p", "b", rec2, t0)
	if st != store.IngestJoined || joined.ID != inc.ID || joined.RoomEpoch != rec.RoomEpoch {
		t.Fatalf("same epoch, second report: %s %+v", st, joined)
	}
}

// D9: a page read twice across a leader handover is stored once.
func TestAReportReadTwiceIsStoredOnce(t *testing.T) {
	s := storetest.New(t)
	rec := reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob")
	first, _ := ingest(t, s, "p", "b", rec, t0)
	_, st := ingest(t, s, "p", "b", rec, t0)
	if st != store.IngestDuplicate {
		t.Fatalf("re-read: %s, want duplicate", st)
	}
	got, err := s.GetReportIncident(t.Context(), first.ID)
	if err != nil || got.Count != 1 {
		t.Fatalf("after a re-read: %+v, %v", got, err)
	}
	// The same seq under a NEW boot is a different record.
	if _, st := ingest(t, s, "p", "b2", rec, t0); st != store.IngestJoined {
		t.Fatalf("same seq, new boot: %s, want joined", st)
	}
}

// D11: a report matching two unresolved incidents joins the oldest.
func TestAReportMatchingTwoIncidentsJoinsTheOldest(t *testing.T) {
	s := storetest.New(t)
	a := reportRec(1, events.ReportTargetStream, []string{"ABC234"}, "198.51.100.1", "")
	a.RoomCode, a.ParticipantID = "", 0
	b := reportRec(2, events.ReportTargetStream, []string{"CAM789"}, "198.51.100.1", "")
	b.RoomCode, b.ParticipantID = "", 0
	older, _ := ingest(t, s, "p", "b", a, t0)
	newer, _ := ingest(t, s, "p", "b", b, t0)
	if older.ID == newer.ID {
		t.Fatal("two unrelated streams folded")
	}
	both := reportRec(3, events.ReportTargetPerson, []string{"CAM789", "ABC234"}, "198.51.100.1", "")
	got, _ := ingest(t, s, "p", "b", both, t0)
	if got.ID != older.ID {
		t.Fatalf("joined %d, want the oldest %d", got.ID, older.ID)
	}
}

// D14 with a fake clock: an open incident whose target is live re-pages
// every repage; acknowledging stops it; a target that left stops it.
func TestReportRepaging(t *testing.T) {
	s := storetest.New(t)
	ctx := t.Context()
	inc, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0)
	const repage = time.Hour
	if _, ok, err := s.RemindReport(ctx, inc.ID, repage, t0.Add(59*time.Minute), nil); err != nil || ok {
		t.Fatalf("at 59m: ok=%v err=%v, want not due", ok, err)
	}
	r, ok, err := s.RemindReport(ctx, inc.ID, repage, t0.Add(time.Hour), nil)
	if err != nil || !ok || r.Reminders != 1 {
		t.Fatalf("at 1h: %+v ok=%v err=%v", r, ok, err)
	}
	if _, ok, _ := s.RemindReport(ctx, inc.ID, repage, t0.Add(90*time.Minute), nil); ok {
		t.Fatal("re-paged 30m after the last page")
	}
	// The target leaves: no page while it is gone.
	if err := s.SetReportLiveness(ctx, inc.ID, false, t0.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.RemindReport(ctx, inc.ID, repage, t0.Add(3*time.Hour), nil); ok {
		t.Fatal("re-paged an incident whose target is no longer live")
	}
	if err := s.SetReportLiveness(ctx, inc.ID, true, t0.Add(3*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.RemindReport(ctx, inc.ID, repage, t0.Add(3*time.Hour), nil); !ok {
		t.Fatal("no re-page once the target was live again")
	}
	reminded := eventsOfType(t, s, store.EventReportReminded)
	if len(reminded) != 2 {
		t.Fatalf("%d reminders, want 2", len(reminded))
	}
	if p := reminded[0].ReportIncident(); p.Reminder != 2 || p.IncidentID != inc.ID || p.FirstReportAt == "" {
		t.Fatalf("reminder payload: %+v", p)
	}
	// Acknowledge stops it; acknowledging twice is a state error.
	if _, err := s.AcknowledgeReport(ctx, inc.ID, "op", t0.Add(4*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AcknowledgeReport(ctx, inc.ID, "op", t0.Add(4*time.Hour)); !errors.Is(err, store.ErrReportNotOpen) {
		t.Fatalf("second acknowledge: %v, want ErrReportNotOpen", err)
	}
	if _, ok, _ := s.RemindReport(ctx, inc.ID, repage, t0.Add(9*time.Hour), nil); ok {
		t.Fatal("re-paged an acknowledged incident")
	}
	// A report on an acknowledged incident joins it and pages nobody.
	joined, st := ingest(t, s, "p", "b", reportRec(2, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.2", "Carol"), t0.Add(5*time.Hour))
	if st != store.IngestJoined || joined.ID != inc.ID || joined.State != store.ReportStateAcknowledged {
		t.Fatalf("a report on an acknowledged incident: %s %+v", st, joined)
	}
}

// D12: every resolution, each with one report.resolved; a resolved incident
// is final, and a new report about the same target opens a new incident.
func TestReportResolutions(t *testing.T) {
	ctx := t.Context()
	for _, tc := range []struct {
		resolution, reason string
	}{
		{events.ReportResolutionDismissed, store.ReportDismissNotAViolation},
		{events.ReportResolutionKilled, ""},
		{events.ReportResolutionBanned, ""},
		{events.ReportResolutionRemoved, ""},
		{events.ReportResolutionRemovedBanned, ""},
	} {
		t.Run(tc.resolution, func(t *testing.T) {
			s := storetest.New(t)
			inc, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0)
			var (
				got store.ReportIncident
				err error
			)
			if tc.resolution == events.ReportResolutionDismissed {
				got, err = s.DismissReport(ctx, inc.ID, tc.reason, "op", t0.Add(time.Minute), nil)
			} else {
				got, err = s.ResolveReport(ctx, inc.ID, tc.resolution, "", "op", t0.Add(time.Minute), nil)
			}
			if err != nil || got.State != store.ReportStateResolved || got.Resolution != tc.resolution ||
				got.ResolutionReason != tc.reason || got.ResolvedBy != "op" {
				t.Fatalf("resolved = %+v, %v", got, err)
			}
			resolved := eventsOfType(t, s, store.EventReportResolved)
			if len(resolved) != 1 {
				t.Fatalf("%d report.resolved, want 1", len(resolved))
			}
			if p := resolved[0].ReportIncident(); p.Resolution != tc.resolution || p.Reason != tc.reason {
				t.Fatalf("resolved payload: %+v", p)
			}
			if _, err := s.ResolveReport(ctx, inc.ID, events.ReportResolutionKilled, "", "op", t0, nil); !errors.Is(err, store.ErrReportResolved) {
				t.Fatalf("resolving twice: %v, want ErrReportResolved", err)
			}
			next, st := ingest(t, s, "p", "b", reportRec(2, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0.Add(time.Hour))
			if st != store.IngestOpened || next.ID == inc.ID {
				t.Fatalf("a report after resolution: %s %d, want a new incident", st, next.ID)
			}
		})
	}
	s := storetest.New(t)
	inc, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0)
	if _, err := s.DismissReport(ctx, inc.ID, "because", "op", t0, nil); !errors.Is(err, store.ErrInvalidReportReason) {
		t.Fatalf("an unknown dismissal reason: %v", err)
	}
}

// D12: a kill or ban of one of the incident's broadcast IDs resolves every
// unresolved incident naming it, and only those.
func TestAKillResolvesTheIncidentsNamingTheBroadcast(t *testing.T) {
	s := storetest.New(t)
	named, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"CAM789", "ABC234"}, "198.51.100.1", "Bob"), t0)
	other := reportRec(2, events.ReportTargetStream, []string{"XYZ789"}, "198.51.100.1", "")
	other.RoomCode, other.ParticipantID = "", 0
	unrelated, _ := ingest(t, s, "p", "b", other, t0)
	done, err := s.ResolveReportsForBroadcast(t.Context(), "ABC234", events.ReportResolutionKilled, "op", t0, nil)
	if err != nil || len(done) != 1 || done[0].ID != named.ID || done[0].Resolution != events.ReportResolutionKilled {
		t.Fatalf("resolved %+v, %v", done, err)
	}
	if got, _ := s.GetReportIncident(t.Context(), unrelated.ID); got.State != store.ReportStateOpen {
		t.Fatalf("an unrelated incident was resolved: %+v", got)
	}
}

// D9: a cursor moves forward within a boot, restarts on a new boot, and
// outlives the process that wrote it — the next leader reads it from Postgres.
func TestReportCursorSurvivesAHandoverAndRestartsOnANewBoot(t *testing.T) {
	s := storetest.New(t)
	ctx := t.Context()
	ingest(t, s, "gawk-server-0", "boot-a", reportRec(7, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0)
	// A second store on the same database is the next leader.
	next := store.NewWithPool(s.Pool())
	cur, err := next.ReportCursors(ctx)
	if err != nil || cur["gawk-server-0"] != (store.ReportCursor{Boot: "boot-a", Seq: 7}) {
		t.Fatalf("the next leader's cursors = %+v, %v", cur, err)
	}
	if err := next.SetReportCursor(ctx, "gawk-server-0", "boot-a", 3, t0); err != nil {
		t.Fatal(err)
	}
	if cur, _ := next.ReportCursors(ctx); cur["gawk-server-0"].Seq != 7 {
		t.Fatalf("a cursor moved backwards within a boot: %+v", cur)
	}
	if err := next.SetReportCursor(ctx, "gawk-server-0", "boot-b", 0, t0); err != nil {
		t.Fatal(err)
	}
	if cur, _ := next.ReportCursors(ctx); cur["gawk-server-0"] != (store.ReportCursor{Boot: "boot-b", Seq: 0}) {
		t.Fatalf("a new boot did not restart the cursor: %+v", cur)
	}
}

// D10: 16 hex characters, keyed, one value per address however spelled.
func TestHashReporter(t *testing.T) {
	h := store.HashReporter(reportKey, "198.51.100.7")
	if !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(h) {
		t.Fatalf("hash %q is not 16 hex characters", h)
	}
	for _, spelling := range []string{"198.51.100.7:4433", "::ffff:198.51.100.7", " 198.51.100.7 "} {
		if got := store.HashReporter(reportKey, spelling); got != h {
			t.Errorf("%q hashes to %q, want %q", spelling, got, h)
		}
	}
	if store.HashReporter([]byte("another-key-0123456789abc"), "198.51.100.7") == h {
		t.Error("the hash does not depend on the key")
	}
	if store.HashReporter(reportKey, "") != "" || store.HashReporter(nil, "198.51.100.7") != "" {
		t.Error("no address or no key must hash to nothing")
	}
}

// NewReportIngest refuses what it cannot store and cuts what it may.
func TestNewReportIngestValidates(t *testing.T) {
	bad := reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "", "")
	bad.Category = "rude"
	if _, err := store.NewReportIngest("p", "b", bad, ""); !errors.Is(err, store.ErrInvalidReport) {
		t.Errorf("unknown category: %v", err)
	}
	bad = reportRec(1, "someone", []string{"ABC234"}, "", "")
	if _, err := store.NewReportIngest("p", "b", bad, ""); !errors.Is(err, store.ErrInvalidReport) {
		t.Errorf("unknown target kind: %v", err)
	}
	nothing := reportRec(1, events.ReportTargetStream, []string{"not-an-id"}, "", "")
	nothing.RoomCode, nothing.ParticipantID = "", 0
	if _, err := store.NewReportIngest("p", "b", nothing, ""); !errors.Is(err, store.ErrInvalidReport) {
		t.Errorf("a report naming nothing: %v", err)
	}
	long := reportRec(1, events.ReportTargetPerson, []string{"ABC234", "abc234", "ABC234"}, "", "")
	long.Note = strings.Repeat("é", 400)
	in, err := store.NewReportIngest("p", "b", long, "")
	if err != nil || len([]rune(in.Note)) != 280 || !slices.Equal(in.BroadcastIDs, []string{"ABC234"}) {
		t.Errorf("cut: %d runes, ids %v, %v", len([]rune(in.Note)), in.BroadcastIDs, err)
	}
	voice := reportRec(1, events.ReportTargetVoiceUser, nil, "", "")
	voice.ParticipantID, voice.VoiceName = 0, "MumbleMike"
	in, err = store.NewReportIngest("p", "b", voice, "")
	if err != nil || !slices.Equal(in.Keys(), []string{"v:r7k3mx:MumbleMike"}) {
		t.Errorf("a voice user's keys: %v, %v", in.Keys(), err)
	}
}

// OD16, D13: no report event carries the reporter's hash or nickname, and
// none carries an address.
func TestReportEventsNameNoReporter(t *testing.T) {
	s := storetest.New(t)
	ctx := t.Context()
	inc, _ := ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.77", "ReporterBob"), t0)
	ingest(t, s, "p", "b", reportRec(2, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.78", "ReporterCarol"), t0)
	if _, _, err := s.RemindReport(ctx, inc.ID, time.Minute, t0.Add(time.Hour), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ResolveReport(ctx, inc.ID, events.ReportResolutionRemoved, "", "op", t0.Add(2*time.Hour), nil); err != nil {
		t.Fatal(err)
	}
	hash := store.HashReporter(reportKey, "198.51.100.77")
	rows, err := s.ListEvents(ctx, store.EventQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("%d events, want received, reminded, resolved", len(rows))
	}
	for _, ev := range rows {
		for _, never := range []string{"ReporterBob", "ReporterCarol", hash, "198.51.100.7"} {
			if strings.Contains(string(ev.Payload), never) || strings.Contains(ev.Actor, never) {
				t.Errorf("%s carries %q: %s", ev.Type, never, ev.Payload)
			}
		}
	}
	// The portal half: the reports carry both.
	reports, err := s.ReportsForIncident(ctx, inc.ID)
	if err != nil || len(reports) != 2 || reports[0].ReporterHash != hash || reports[0].ReporterNickname != "ReporterBob" {
		t.Fatalf("reports = %+v, %v", reports, err)
	}
}

// D10, D15: after a full ingest, no table holds a reporter's address. (The
// API test that runs Remove and ban holds the bans row to the participant's
// address and every other table to none.)
func TestReportsKeepNoAddress(t *testing.T) {
	s := storetest.New(t)
	ingest(t, s, "p", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "203.0.113.99", "Bob"), t0)
	ingest(t, s, "p", "b", reportRec(2, events.ReportTargetPerson, []string{"ABC234"}, "2001:db8::99", "Carol"), t0)
	for _, addr := range []string{"203.0.113.99", "2001:db8::99"} {
		if tables := storetest.TablesContaining(t, s, addr); len(tables) > 0 {
			t.Errorf("%s is stored in %v", addr, tables)
		}
	}
}

// Review finding: U+0000 is valid UTF-8 but Postgres refuses it in text, and
// a refused record would stall its pod's pull until the relay dropped it.
// Every text field loses it before storage.
func TestANULInAReportIsStrippedAndStored(t *testing.T) {
	rec := reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bo\x00b")
	rec.Note, rec.TargetNickname, rec.VoiceName = "ru\x00de", "Ali\x00ce", "Mi\x00ke"
	in, err := store.NewReportIngest("p", "b", rec, "")
	if err != nil {
		t.Fatal(err)
	}
	if in.Note != "rude" || in.TargetNickname != "Alice" || in.VoiceName != "Mike" || in.ReporterNickname != "Bob" {
		t.Fatalf("ingest = %+v", in)
	}
	s := storetest.New(t)
	if inc, st := ingest(t, s, "p", "b", rec, t0); st != store.IngestOpened || inc.Note != "rude" {
		t.Fatalf("stored: %s %+v", st, inc)
	}
}

// Review finding: a person who rejoins under a new participant ID and is
// reported again (joining through their stream's ID) moves the incident to
// that ID and nickname, so Remove reaches them. A report received earlier,
// pulled later from another pod, doesn't move it back.
func TestARejoinedPersonMovesTheIncident(t *testing.T) {
	s := storetest.New(t)
	first, _ := ingest(t, s, "p0", "b", reportRec(1, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.1", "Bob"), t0)
	rejoined := reportRec(5, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.2", "Carol")
	rejoined.ParticipantID, rejoined.RoomEpoch, rejoined.TargetNickname = 9, 4, "Alice2"
	moved, st := ingest(t, s, "p0", "b", rejoined, t0)
	if st != store.IngestJoined || moved.ID != first.ID || moved.ParticipantID != 9 || moved.RoomEpoch != 4 || moved.TargetNickname != "Alice2" {
		t.Fatalf("after the rejoin: %s %+v", st, moved)
	}
	older := reportRec(3, events.ReportTargetPerson, []string{"ABC234"}, "198.51.100.3", "Dan")
	older.ParticipantID, older.TargetNickname = 7, "Someone"
	kept, _ := ingest(t, s, "p1", "b", older, t0)
	if kept.ParticipantID != 9 || kept.RoomEpoch != 4 || kept.TargetNickname != "Alice2" {
		t.Fatalf("an older report moved the incident: %+v", kept)
	}
}

// Review finding: a native Mumble user's report events carry their name as
// targetNickname, as the event contract says.
func TestAVoiceUserReportEventNamesThem(t *testing.T) {
	s := storetest.New(t)
	voice := reportRec(1, events.ReportTargetVoiceUser, nil, "198.51.100.1", "Bob")
	voice.ParticipantID, voice.TargetNickname, voice.VoiceName = 0, "", "MumbleMike"
	ingest(t, s, "p", "b", voice, t0)
	evs := eventsOfType(t, s, store.EventReportReceived)
	if len(evs) != 1 {
		t.Fatalf("%d events", len(evs))
	}
	var p map[string]any
	if err := json.Unmarshal(evs[0].Payload, &p); err != nil {
		t.Fatal(err)
	}
	if p[store.PayloadTargetNickname] != "MumbleMike" {
		t.Fatalf("payload = %v", p)
	}
}
