package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/api"
	"github.com/Tuhis/gawk/gawk-admin/internal/relayscan"
	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-admin/internal/store/storetest"
	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/moderation"
)

// R100 (docs/103 D8–D16): the leader's pull, the sweep, and the room actions,
// against a fake relay that keeps a queue per pod and a roster per room.

const (
	reportPod      = "gawk-server-0"
	reportPodAddr  = "10.42.0.7:2112"
	reporterAddr   = "198.51.100.44"
	reporterNick   = "ReporterBob"
	participantIP  = "203.0.113.150"
	reportHashKey  = "test-report-hash-key-0123456789"
	reportedPerson = 4
)

// fakeRelay is the R100 half of a relay pod: its report queue and the two
// participant routes. Every call is logged in order, and Remove records
// whether an IP ban on the participant was already in force when it ran.
type fakeRelay struct {
	mu      sync.Mutex
	boot    string
	queue   []relayscan.ReportRecord
	off     bool // the pod has no -reports: 404
	calls   []string
	epoch   uint64
	present bool
	addr    string
	// nickname is who holds the reported participant ID now; "" is the
	// reported person ("Alice").
	nickname string
	// banCheck reports whether the participant's address is banned at the
	// moment of a remove.
	banCheck       func() bool
	bannedAtRemove []bool
}

func (f *fakeRelay) Reports(_ context.Context, addr string, after uint64, boot string) (relayscan.ReportsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("reports %s after=%d boot=%s", addr, after, boot))
	if f.off {
		return relayscan.ReportsResponse{}, relayscan.ErrNotFound
	}
	if boot != f.boot {
		after = 0
	}
	out := relayscan.ReportsResponse{Schema: relayscan.SchemaReports, Pod: reportPod, Boot: f.boot, Reports: []relayscan.ReportRecord{}}
	for _, r := range f.queue {
		if r.Seq > after {
			out.Reports = append(out.Reports, r)
		}
	}
	return out, nil
}

func (f *fakeRelay) ParticipantAddress(_ context.Context, addr, code string, id int, epoch uint64) (relayscan.RoomParticipantAddress, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("address %s %s/%d@%d", addr, code, id, epoch))
	if epoch != f.epoch {
		return relayscan.RoomParticipantAddress{}, relayscan.ErrStaleEpoch
	}
	if !f.present || id != reportedPerson {
		return relayscan.RoomParticipantAddress{}, relayscan.ErrNotFound
	}
	nick := f.nickname
	if nick == "" {
		nick = "Alice"
	}
	return relayscan.RoomParticipantAddress{Schema: relayscan.SchemaRoomParticipantAddress, Pod: reportPod,
		Code: code, Epoch: epoch, ID: id, Nickname: nick, RemoteIP: f.addr}, nil
}

func (f *fakeRelay) RemoveParticipant(_ context.Context, addr, code string, id int, epoch uint64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, fmt.Sprintf("remove %s %s/%d@%d", addr, code, id, epoch))
	if f.banCheck != nil {
		f.bannedAtRemove = append(f.bannedAtRemove, f.banCheck())
	}
	if epoch != f.epoch {
		return relayscan.ErrStaleEpoch
	}
	if !f.present || id != reportedPerson {
		return relayscan.ErrNotFound
	}
	f.present = false
	return nil
}

func (f *fakeRelay) push(recs ...relayscan.ReportRecord) {
	f.mu.Lock()
	f.queue = append(f.queue, recs...)
	f.mu.Unlock()
}

func (f *fakeRelay) log() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

func withRelay(r *fakeRelay) harnessOption {
	return func(o *api.Options, _ *harness) { o.Relay = r }
}

func withReports(key string) harnessOption {
	return func(o *api.Options, _ *harness) {
		o.Config.ReportRepage = time.Hour
		if key != "" {
			o.Config.ReportHashKey = []byte(key)
		}
	}
}

// reportFleet is a one-pod fleet, complete, homing room r7k3mx in epoch 3
// with Alice (participant 4) streaming ABC234.
func reportFleet(present bool) relayscan.Snapshot {
	room := relayscan.RoomAggregate{Pod: reportPod, Room: relayscan.Room{Code: "r7k3mx", Key: "9c1d2e3f4a5b", Kind: "dynamic",
		Epoch: 3, DisplayCode: "R7K3MX"}}
	snap := relayscan.Snapshot{
		At: time.Now(), PodsResolved: 1, PodsAnswered: 1,
		Pods:  []relayscan.Pod{{Name: reportPod, Addr: reportPodAddr, Reachable: true}},
		Rooms: []relayscan.RoomAggregate{room},
	}
	if present {
		snap.Rooms[0].Participants = []relayscan.RoomParticipant{{ID: reportedPerson, Nickname: "Alice", Streaming: true}}
		snap.Broadcasts = []relayscan.Aggregate{{ID: "ABC234", Key: "3f9a1c2b4d5e", PublisherActive: true,
			OriginPod: reportPod, OriginAddr: reportPodAddr}}
	}
	return snap
}

func personReport(seq uint64, at time.Time, addr, nick string) relayscan.ReportRecord {
	return relayscan.ReportRecord{Seq: seq, ReceivedAt: at, Category: events.ReportCategoryHarassment,
		Note: "shouting slurs", TargetKind: events.ReportTargetPerson, RoomCode: "r7k3mx", RoomEpoch: 3,
		ParticipantID: reportedPerson, TargetNickname: "Alice", BroadcastIDs: []string{"ABC234"}, VoiceLive: true,
		ReporterNickname: nick, ReporterAddr: addr}
}

func newReportHarness(t *testing.T, relay *fakeRelay, key string, clock *testClock) *harness {
	t.Helper()
	h := newHarness(t, withRelay(relay), withReports(key), withClock(clock))
	h.fleet.set(reportFleet(true))
	return h
}

type wireReport struct {
	ID         int64    `json:"id"`
	State      string   `json:"state"`
	Resolution string   `json:"resolution"`
	TargetKind string   `json:"targetKind"`
	Count      int      `json:"count"`
	Reporters  int      `json:"reporters"`
	Live       bool     `json:"live"`
	Removable  bool     `json:"removable"`
	Categories []string `json:"categories"`
	Reports    []struct {
		ReporterNickname string `json:"reporterNickname"`
		ReporterHash     string `json:"reporterHash"`
	} `json:"reports"`
	Room *struct {
		Present bool `json:"present"`
	} `json:"room"`
}

type wireReportsPage struct {
	Reports []wireReport `json:"reports"`
	Status  struct {
		Route     bool  `json:"route"`
		Incidents int   `json:"incidents"`
		HashKey   bool  `json:"hashKey"`
		Refused   int64 `json:"refused"`
	} `json:"status"`
}

func eventsOf(t *testing.T, s *store.Store, typ string) []store.Event {
	t.Helper()
	evs, err := s.ListEvents(t.Context(), store.EventQuery{Types: []string{typ}})
	if err != nil {
		t.Fatal(err)
	}
	return evs
}

// D8, D9, D11, D13: the pull folds a brigade into one page, keeps its place
// per pod, restarts on a new boot, and the reporter's address reaches no log.
func TestReportPullPagesOnceAndKeepsItsPlace(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
	h := newReportHarness(t, relay, reportHashKey, clock)
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick), personReport(2, clock.Now(), "198.51.100.45", "Carol"))

	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	if len(page.Reports) != 1 || page.Reports[0].Count != 2 || page.Reports[0].Reporters != 2 || !page.Reports[0].Live {
		t.Fatalf("after the pull: %+v", page.Reports)
	}
	if n := len(eventsOf(t, h.store, store.EventReportReceived)); n != 1 {
		t.Fatalf("%d pages, want 1", n)
	}
	// No webhook is configured: the banner's condition.
	if page.Status.Route || page.Status.Incidents != 1 || !page.Status.HashKey {
		t.Fatalf("status = %+v, want no route, one incident, a key", page.Status)
	}

	// The next tick asks from where the last one stopped.
	h.api.ReportsTick(t.Context())
	if calls := relay.log(); calls[len(calls)-1] != "reports "+reportPodAddr+" after=2 boot=boot-a" {
		t.Fatalf("second pull asked %q", calls[len(calls)-1])
	}
	// A handover: a new API on the same database reads the same cursor.
	next := buildHarness(t, h.store, withRelay(relay), withReports(reportHashKey), withClock(clock))
	next.fleet.set(reportFleet(true))
	next.api.ReportsTick(t.Context())
	if calls := relay.log(); calls[len(calls)-1] != "reports "+reportPodAddr+" after=2 boot=boot-a" {
		t.Fatalf("the next leader asked %q", calls[len(calls)-1])
	}
	// The pod restarts: a new boot's seq 1 is a new report, not a duplicate.
	relay.mu.Lock()
	relay.boot, relay.queue = "boot-b", nil
	relay.mu.Unlock()
	relay.push(personReport(1, clock.Now(), "198.51.100.46", "Dave"))
	next.api.ReportsTick(t.Context())
	next.decode("GET", "/api/v1/reports", nil, 200, &page)
	if page.Reports[0].Count != 3 {
		t.Fatalf("after a new boot: count %d, want 3", page.Reports[0].Count)
	}
	cur, err := h.store.ReportCursors(t.Context())
	if err != nil || cur[reportPod] != (store.ReportCursor{Boot: "boot-b", Seq: 1}) {
		t.Fatalf("cursor = %+v, %v", cur, err)
	}

	// The detail view is the one place the reporter shows: hash and name.
	var detail wireReport
	h.decode("GET", fmt.Sprintf("/api/v1/reports/%d", page.Reports[0].ID), nil, 200, &detail)
	hash := store.HashReporter([]byte(reportHashKey), reporterAddr)
	if len(detail.Reports) != 3 || detail.Reports[0].ReporterNickname != reporterNick || detail.Reports[0].ReporterHash != hash {
		t.Fatalf("detail reports = %+v", detail.Reports)
	}
	for _, logs := range []string{h.logText(), next.logText()} {
		for _, never := range []string{reporterAddr, "198.51.100.45", hash, reporterNick} {
			if strings.Contains(logs, never) {
				t.Errorf("a log line carries %q:\n%s", never, logs)
			}
		}
	}
	if tables := storetest.TablesContaining(t, h.store, reporterAddr); len(tables) > 0 {
		t.Errorf("the reporter's address is stored in %v", tables)
	}
}

// A pod without -reports answers 404: nothing there, not a failure.
func TestReportPullSkipsAPodWithoutReports(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", off: true}
	h := newReportHarness(t, relay, reportHashKey, clock)
	h.api.ReportsTick(t.Context())
	if strings.Contains(h.logText(), "level=WARN") {
		t.Fatalf("a pod without reports warned:\n%s", h.logText())
	}
	if cur, _ := h.store.ReportCursors(t.Context()); len(cur) != 0 {
		t.Fatalf("cursors = %+v", cur)
	}
}

// D10: without a hash key nothing is stored, the cursor stays where it is so
// a key set later picks the records up, and each record is counted once.
func TestReportsAreRefusedWithoutAHashKey(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
	var outcomes []string
	h := newHarness(t, withRelay(relay), withReports(""), withClock(clock), func(o *api.Options, _ *harness) {
		o.OnReport = func(outcome string) { outcomes = append(outcomes, outcome) }
	})
	h.fleet.set(reportFleet(true))
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick), personReport(2, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	h.api.ReportsTick(t.Context())
	if !slices.Equal(outcomes, []string{api.ReportOutcomeRefused, api.ReportOutcomeRefused}) {
		t.Fatalf("outcomes = %v, want two refusals", outcomes)
	}
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	if len(page.Reports) != 0 || page.Status.HashKey || page.Status.Refused != 2 {
		t.Fatalf("page = %+v", page)
	}
	if cur, _ := h.store.ReportCursors(t.Context()); len(cur) != 0 {
		t.Fatalf("the cursor moved past refused reports: %+v", cur)
	}
	if strings.Contains(h.logText(), reporterAddr) {
		t.Fatal("a refusal logged the reporter's address")
	}
}

// D12, D14: the sweep re-pages hourly while the target is live and the
// incident open; a target that left stops it; acknowledge stops it.
func TestReportSweepRepagesWhileLiveAndOpen(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
	h := newReportHarness(t, relay, reportHashKey, clock)
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())

	clock.advance(59 * time.Minute)
	h.api.ReportsTick(t.Context())
	clock.advance(time.Minute)
	h.api.ReportsTick(t.Context())
	if n := len(eventsOf(t, h.store, store.EventReportReminded)); n != 1 {
		t.Fatalf("after 1h: %d reminders, want 1", n)
	}
	// The person leaves (a complete scan without them): no reminder, and the
	// portal says so.
	h.fleet.set(reportFleet(false))
	clock.advance(2 * time.Hour)
	h.api.ReportsTick(t.Context())
	if n := len(eventsOf(t, h.store, store.EventReportReminded)); n != 1 {
		t.Fatalf("re-paged a target that left: %d reminders", n)
	}
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	if page.Reports[0].Live || page.Reports[0].State != store.ReportStateOpen {
		t.Fatalf("a target that left: %+v, want open and not live", page.Reports[0])
	}
	// An incomplete scan says nothing about liveness either way.
	incomplete := reportFleet(true)
	incomplete.PodsResolved = 2
	h.fleet.set(incomplete)
	h.api.ReportsTick(t.Context())
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	if page.Reports[0].Live {
		t.Fatal("an incomplete scan changed the liveness verdict")
	}
	// They come back: paged again (the last page is hours old).
	h.fleet.set(reportFleet(true))
	h.api.ReportsTick(t.Context())
	if n := len(eventsOf(t, h.store, store.EventReportReminded)); n != 2 {
		t.Fatalf("after they came back: %d reminders, want 2", n)
	}
	h.decode("POST", fmt.Sprintf("/api/v1/reports/%d/acknowledge", page.Reports[0].ID), map[string]any{}, 200, nil)
	clock.advance(5 * time.Hour)
	h.api.ReportsTick(t.Context())
	if n := len(eventsOf(t, h.store, store.EventReportReminded)); n != 2 {
		t.Fatalf("re-paged an acknowledged incident: %d reminders", n)
	}
}

// D12: a kill or a ban of the target's broadcast from the Broadcasts view
// resolves the incident, killed or banned.
func TestAKillOrBanFromTheBroadcastsViewResolvesTheIncident(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		body       any
		status     int
		resolution string
	}{
		{"kill", "/api/v1/broadcasts/ABC234/kill", map[string]any{"reason": "terms violation"}, 201, events.ReportResolutionKilled},
		{"id ban", "/api/v1/bans", map[string]any{"target": map[string]any{"type": "broadcastId", "value": "ABC234"},
			"reason": "terms violation", "expiresAt": nil}, 201, events.ReportResolutionBanned},
	} {
		t.Run(tc.name, func(t *testing.T) {
			clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
			relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
			h := newReportHarness(t, relay, reportHashKey, clock)
			relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
			h.api.ReportsTick(t.Context())
			h.decode("POST", tc.path, tc.body, tc.status, nil)
			var page wireReportsPage
			h.decode("GET", "/api/v1/reports?state=all", nil, 200, &page)
			if len(page.Reports) != 1 || page.Reports[0].State != store.ReportStateResolved || page.Reports[0].Resolution != tc.resolution {
				t.Fatalf("after a %s: %+v", tc.name, page.Reports)
			}
			if n := len(eventsOf(t, h.store, store.EventReportResolved)); n != 1 {
				t.Fatalf("%d report.resolved, want 1", n)
			}
		})
	}
}

// D15: Remove and ban reads the address, writes the IP ban, and removes only
// after; the address is in the bans table and nowhere else; the incident
// resolves removed_banned.
func TestRemoveAndBanBansBeforeItRemoves(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true, addr: participantIP}
	h := newReportHarness(t, relay, reportHashKey, clock)
	target := moderation.Target{Type: moderation.TargetIP, Value: participantIP + "/32"}
	relay.banCheck = func() bool {
		b, err := h.store.ActiveBanForTarget(context.Background(), target)
		return err == nil && b.Active(clock.Now())
	}
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	id := page.Reports[0].ID
	if !page.Reports[0].Removable {
		t.Fatalf("a person in a room is not removable: %+v", page.Reports[0])
	}

	var out struct {
		Report wireReport `json:"report"`
		Ban    *wireBan   `json:"ban"`
	}
	h.decode("POST", fmt.Sprintf("/api/v1/reports/%d/remove-and-ban", id),
		map[string]any{"reason": "harassment", "expiresAt": nil}, 200, &out)
	if out.Report.State != store.ReportStateResolved || out.Report.Resolution != events.ReportResolutionRemovedBanned {
		t.Fatalf("incident = %+v", out.Report)
	}
	if out.Ban == nil || out.Ban.Target.Value != participantIP+"/32" {
		t.Fatalf("ban = %+v", out.Ban)
	}
	calls := relay.log()
	if !slices.Equal(calls[len(calls)-2:], []string{
		"address " + reportPodAddr + " r7k3mx/4@3",
		"remove " + reportPodAddr + " r7k3mx/4@3",
	}) {
		t.Fatalf("relay calls = %v", calls)
	}
	if !slices.Equal(relay.bannedAtRemove, []bool{true}) {
		t.Fatalf("banned at the remove: %v, want the ban in force first", relay.bannedAtRemove)
	}
	if tables := storetest.TablesContaining(t, h.store, participantIP); !slices.Equal(tables, []string{"bans"}) {
		t.Fatalf("the participant's address is in %v, want bans only", tables)
	}
	if strings.Contains(h.logText(), participantIP) {
		t.Fatal("a log line carries the participant's address")
	}
	created := eventsOf(t, h.store, store.EventBanCreated)
	if len(created) != 1 || created[0].TargetType() != moderation.TargetIP {
		t.Fatalf("ban.created = %+v", created)
	}
}

// D15: an active ban already covering the address stands, and the person is
// still removed.
func TestRemoveAndBanToleratesAnActiveBan(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true, addr: participantIP}
	h := newReportHarness(t, relay, reportHashKey, clock)
	h.decode("POST", "/api/v1/bans", map[string]any{"target": map[string]any{"type": "ip", "value": participantIP},
		"reason": "earlier", "expiresAt": nil}, 201, nil)
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	var out struct {
		Report wireReport `json:"report"`
		Ban    *wireBan   `json:"ban"`
	}
	h.decode("POST", fmt.Sprintf("/api/v1/reports/%d/remove-and-ban", page.Reports[0].ID),
		map[string]any{"reason": "again"}, 200, &out)
	if out.Ban == nil || out.Ban.Reason != "earlier" || out.Report.Resolution != events.ReportResolutionRemovedBanned {
		t.Fatalf("result = %+v", out)
	}
	if n := len(eventsOf(t, h.store, store.EventBanCreated)); n != 1 {
		t.Fatalf("%d ban.created, want only the earlier one", n)
	}
}

// D15's refusals: a stream incident is not removable; a room that moved home
// (a new epoch) or a person who left is gone; a PoP guest has no address.
func TestRemoveRefusals(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
	h := newReportHarness(t, relay, reportHashKey, clock)
	stream := personReport(1, clock.Now(), reporterAddr, "")
	stream.TargetKind, stream.RoomCode, stream.ParticipantID = events.ReportTargetStream, "", 0
	stream.BroadcastIDs = []string{"XYZ789"}
	relay.push(stream, personReport(2, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	ids := map[string]int64{}
	for _, r := range page.Reports {
		ids[r.TargetKind] = r.ID
	}
	if code := h.errorCode("POST", fmt.Sprintf("/api/v1/reports/%d/remove", ids["stream"]), map[string]any{}, 409); code != api.CodeReportNotRemovable {
		t.Errorf("a stream: %s", code)
	}
	person := fmt.Sprintf("/api/v1/reports/%d", ids["person"])
	// No address (a PoP guest): nothing to ban, nothing removed.
	if code := h.errorCode("POST", person+"/remove-and-ban", map[string]any{"reason": "x"}, 409); code != api.CodeReportNoAddress {
		t.Errorf("no address: %s", code)
	}
	if slices.ContainsFunc(relay.log(), func(c string) bool { return strings.HasPrefix(c, "remove ") }) {
		t.Fatal("removed a person whose address could not be banned")
	}
	// The room moved home: epoch 4 now.
	moved := reportFleet(true)
	moved.Rooms[0].Epoch = 4
	h.fleet.set(moved)
	if code := h.errorCode("POST", person+"/remove", map[string]any{}, 409); code != api.CodeReportTargetGone {
		t.Errorf("a moved room: %s", code)
	}
	// They left.
	h.fleet.set(reportFleet(true))
	relay.mu.Lock()
	relay.present = false
	relay.mu.Unlock()
	if code := h.errorCode("POST", person+"/remove", map[string]any{}, 409); code != api.CodeReportTargetGone {
		t.Errorf("a person who left: %s", code)
	}
	// Removal works while they are there, and resolves `removed`.
	relay.mu.Lock()
	relay.present = true
	relay.mu.Unlock()
	var out struct {
		Report wireReport `json:"report"`
	}
	h.decode("POST", person+"/remove", map[string]any{}, 200, &out)
	if out.Report.Resolution != events.ReportResolutionRemoved {
		t.Fatalf("remove: %+v", out.Report)
	}
	if code := h.errorCode("POST", person+"/remove", map[string]any{}, 409); code != api.CodeReportState {
		t.Errorf("a resolved incident: %s", code)
	}
}

// BUGS.md "A recreated static room reuses its home epoch": a static room
// deleted and created again restarts at epoch 1, so the incident's (code,
// epoch, participant) can name someone else. Room nicknames are unique, so
// both removals check the nickname the incident recorded and refuse, acting
// on no one, when the participant ID now belongs to another.
func TestRemoveRefusesWhenSomeoneElseHoldsTheID(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true, addr: participantIP, nickname: "Bystander"}
	h := newReportHarness(t, relay, reportHashKey, clock)
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	person := fmt.Sprintf("/api/v1/reports/%d", page.Reports[0].ID)
	if code := h.errorCode("POST", person+"/remove", map[string]any{}, 409); code != api.CodeReportTargetGone {
		t.Errorf("remove: %s", code)
	}
	if code := h.errorCode("POST", person+"/remove-and-ban", map[string]any{"reason": "x"}, 409); code != api.CodeReportTargetGone {
		t.Errorf("remove and ban: %s", code)
	}
	if slices.ContainsFunc(relay.log(), func(c string) bool { return strings.HasPrefix(c, "remove ") }) {
		t.Fatalf("removed someone else: %v", relay.log())
	}
	if tables := storetest.TablesContaining(t, h.store, participantIP); len(tables) != 0 {
		t.Fatalf("banned someone else: their address is in %v", tables)
	}
}

// The store keeps a reported nickname without NULs or edge whitespace, and
// the relay keeps it as given: a nickname with either is still the same
// person, so Remove goes ahead (review of #1114, round 1).
func TestRemoveMatchesANicknameTheStoreCleaned(t *testing.T) {
	for _, nick := range []string{"Mal\x00ory", "Mallory "} {
		t.Run(fmt.Sprintf("%q", nick), func(t *testing.T) {
			clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
			relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true, addr: participantIP, nickname: nick}
			h := newReportHarness(t, relay, reportHashKey, clock)
			rec := personReport(1, clock.Now(), reporterAddr, reporterNick)
			rec.TargetNickname = nick
			relay.push(rec)
			h.api.ReportsTick(t.Context())
			var page wireReportsPage
			h.decode("GET", "/api/v1/reports", nil, 200, &page)
			var got wireReport
			h.decode("POST", fmt.Sprintf("/api/v1/reports/%d/remove", page.Reports[0].ID), map[string]any{}, 200, &got)
			if !slices.ContainsFunc(relay.log(), func(c string) bool { return strings.HasPrefix(c, "remove ") }) {
				t.Fatalf("not removed: %v", relay.log())
			}
		})
	}
}

// §5.5: dismiss takes a closed reason; acknowledge only an open incident.
func TestReportDismissAndAcknowledge(t *testing.T) {
	clock := &testClock{t: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)}
	relay := &fakeRelay{boot: "boot-a", epoch: 3, present: true}
	h := newReportHarness(t, relay, reportHashKey, clock)
	relay.push(personReport(1, clock.Now(), reporterAddr, reporterNick))
	h.api.ReportsTick(t.Context())
	var page wireReportsPage
	h.decode("GET", "/api/v1/reports", nil, 200, &page)
	path := fmt.Sprintf("/api/v1/reports/%d", page.Reports[0].ID)
	if code := h.errorCode("POST", path+"/dismiss", map[string]any{"reason": "boring"}, 400); code != api.CodeBadRequest {
		t.Errorf("bad reason: %s", code)
	}
	var got wireReport
	h.decode("POST", path+"/dismiss", map[string]any{"reason": "duplicate"}, 200, &got)
	if got.Resolution != events.ReportResolutionDismissed {
		t.Fatalf("dismissed = %+v", got)
	}
	if code := h.errorCode("POST", path+"/acknowledge", map[string]any{}, 409); code != api.CodeReportState {
		t.Errorf("acknowledge a resolved incident: %s", code)
	}
	if code := h.errorCode("GET", "/api/v1/reports/999", nil, 404); code != api.CodeNotFound {
		t.Errorf("missing: %s", code)
	}
	if code := h.errorCode("GET", "/api/v1/reports?state=sideways", nil, 400); code != api.CodeBadRequest {
		t.Errorf("bad state: %s", code)
	}
	// The resolved event's delivery shape carries no reporter.
	res := eventsOf(t, h.store, store.EventReportResolved)
	raw, _ := json.Marshal(res)
	if strings.Contains(string(raw), reporterNick) || strings.Contains(string(raw), reporterAddr) {
		t.Fatalf("report.resolved carries the reporter: %s", raw)
	}
}
