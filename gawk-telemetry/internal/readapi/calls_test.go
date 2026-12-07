package readapi

// R93 (docs/97 D12, D13, §5.5): calls in the read API.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/live"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sessions"
)

const callRoom = "c0ffee000001"

// withVerdicts swaps the fixture's writer for one that stores a verdict at
// finalize, the way cmd/gawk-telemetry does, so findings reach the rows.
func (f *fixture) withVerdicts() {
	f.writer = sessions.NewWriter(sessions.Options{
		Store: f.store, Now: func() time.Time { return f.now },
		Finalize: sessions.RollupFinalizer(f.store, nil, func(row *rollup.Row, in rollup.Input) json.RawMessage {
			b, _ := json.Marshal(f.api.DiagnoseRow(*row, in, nil))
			return b
		}, func() time.Time { return f.now }),
	})
}

type callSeed struct {
	sid, key, role, media, chain, room string
	start                              time.Time
	stats                              []map[string]any
	events                             []ingest.Event
}

func (f *fixture) seedCall(t *testing.T, s callSeed) {
	t.Helper()
	if s.key == "" {
		s.key = bkey
	}
	if s.room == "" {
		s.room = callRoom
	}
	if s.start.IsZero() {
		s.start = f.now
	}
	samples := make([]ingest.Sample, 0, len(s.stats))
	for i, st := range s.stats {
		samples = append(samples, ingest.Sample{TMs: float64(i) * 1000, Stats: st})
	}
	if err := f.writer.Accept(ingest.Accepted{
		SessionID: s.sid, BroadcastKey: s.key, RoomKey: s.room, ChainID: s.chain, Media: s.media,
		Role: s.role, Final: true,
		App:         ingest.AppInfo{Version: "0.90.0", Surface: s.role, Browser: "Chrome 158", OS: "Windows"},
		StartedAtMs: s.start.UnixMilli(), ReceivedAt: s.start.Add(time.Duration(len(s.stats)) * time.Second),
		Samples: samples, Events: s.events,
	}); err != nil {
		t.Fatal(err)
	}
}

// voiceStats is n one-second call samples, each hearing `heard` ms of voice
// of which `concealed` was concealment.
func voiceStats(n int, heard, concealed float64) []map[string]any {
	out := make([]map[string]any, 0, n)
	for range n {
		out = append(out, map[string]any{
			"voice": "listening", "speakers": 2.0, "heardMs": heard, "concealedMs": concealed,
			"stallMs": 0.0, "latePackets": 1.0, "bufferedMsMax": 64.0, "targetMsMax": 60.0,
			"facesShown": 2.0, "facesLive": 2.0, "cameraOn": true, "streamsShown": 0.0,
		})
	}
	return out
}

func cameraStats(n int) []map[string]any {
	out := make([]map[string]any, 0, n)
	for i := range n {
		out = append(out, map[string]any{
			"codec": "vp8", "encodeLatencyMs": 16.0, "held": 0.0, "encodedFps": 29.9, "sentFps": 29.9,
			"width": 640.0, "height": 360.0, "keyframes": 3.0, "swaps": float64(min(i, 2)),
		})
	}
	return out
}

func faceStats(n int, decoded float64) []map[string]any {
	out := make([]map[string]any, 0, n)
	for i := range n {
		out = append(out, map[string]any{
			"receivedFps": 29.6, "decodedFps": decoded, "framesDecoded": float64(i * 29),
			"droppedFrames": 2.0, "firstFrameMs": 412.0,
		})
	}
	return out
}

// seedTypicalCall is board 4's call in miniature: two participants, one with
// bad voice and a camera that swapped codecs, one clean with a slow face, and
// an unchained participant; plus a stream tile watched in the call.
func seedTypicalCall(t *testing.T, f *fixture) {
	t.Helper()
	f.withVerdicts()
	f.seedCall(t, callSeed{sid: "ca0000000000000000000001", key: callRoom, role: "participant", media: "call",
		chain: "aaaaaaaaaaaa", stats: voiceStats(90, 1000, 80)})
	f.seedCall(t, callSeed{sid: "ca0000000000000000000002", key: "cccccccccc01", role: "broadcaster", media: "camera",
		chain: "aaaaaaaaaaaa", stats: cameraStats(10), events: []ingest.Event{
			{TMs: 1000, Kind: "camera-codec-swap", Detail: "avc1->vp09"},
			{TMs: 2000, Kind: "camera-codec-swap", Detail: "vp09->vp8"},
		}})
	f.seedCall(t, callSeed{sid: "ca0000000000000000000003", key: callRoom, role: "participant", media: "call",
		chain: "bbbbbbbbbbbb", start: f.now.Add(time.Minute), stats: voiceStats(90, 1000, 2)})
	f.seedCall(t, callSeed{sid: "ca0000000000000000000004", key: "cccccccccc01", role: "viewer", media: "camera",
		chain: "bbbbbbbbbbbb", stats: faceStats(40, 9)})
	// A second call session from the same page (a reconnect) is one person.
	f.seedCall(t, callSeed{sid: "ca0000000000000000000005", key: callRoom, role: "participant", media: "call",
		chain: "bbbbbbbbbbbb", stats: voiceStats(5, 1000, 0)})
	// Unchained: its own participant.
	f.seedCall(t, callSeed{sid: "ca0000000000000000000006", key: callRoom, role: "participant", media: "call",
		stats: voiceStats(5, 1000, 0)})
	f.seedCall(t, callSeed{sid: "ca0000000000000000000007", role: "viewer", chain: "aaaaaaaaaaaa",
		stats: healthyViewerStats(5)})
}

func TestSearchCallsListsOneRowPerCall(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	// A room of streams only is not a call.
	f.seedCall(t, callSeed{sid: "cb0000000000000000000001", room: "0a0a0a0a0a0a", role: "viewer",
		stats: healthyViewerStats(5)})

	page, err := f.api.SearchCalls(HistoryQuery{From: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 1 || len(page.Rows) != 1 {
		t.Fatalf("calls = %d (total %d), want 1: %+v", len(page.Rows), page.Total, page.Rows)
	}
	c := page.Rows[0]
	if c.RoomKey != callRoom {
		t.Errorf("roomKey = %q", c.RoomKey)
	}
	if c.Participants != 3 {
		t.Errorf("participants = %d, want 3 (two chains, one unchained)", c.Participants)
	}
	if c.Cameras != 1 || c.Sessions != 7 {
		t.Errorf("cameras/sessions = %d/%d, want 1/7", c.Cameras, c.Sessions)
	}
	if c.VoiceConcealedPct == nil || *c.VoiceConcealedPct < 7 || *c.VoiceConcealedPct > 8 {
		t.Errorf("voiceConcealedPct = %v, want the worst participant's ~7.4", c.VoiceConcealedPct)
	}
	if c.StartedAtMs != f.now.UnixMilli() || c.EndedAtMs <= c.StartedAtMs {
		t.Errorf("span = %d..%d", c.StartedAtMs, c.EndedAtMs)
	}
	want := "camera-codec-swap,face-low-fps,voice-concealment"
	if got := strings.Join(c.Findings, ","); got != want {
		t.Errorf("findings = %q, want %q", got, want)
	}
	if c.Severity != rules.SeverityWarn {
		t.Errorf("severity = %s, want warn", c.Severity)
	}
}

func TestSearchCallsHonoursRangeAndLimit(t *testing.T) {
	f := newFixture(t)
	for i := range 3 {
		f.seedCall(t, callSeed{sid: fmt.Sprintf("cd%022d", i), room: fmt.Sprintf("dd00000000%02d", i),
			role: "participant", media: "call", start: f.now.Add(time.Duration(-i) * time.Hour),
			stats: voiceStats(3, 1000, 0)})
	}
	page, err := f.api.SearchCalls(HistoryQuery{From: f.now.Add(-90 * time.Minute), Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 2 || len(page.Rows) != 1 || page.NextCursor == "" {
		t.Fatalf("total/rows/next = %d/%d/%q, want 2/1/set", page.Total, len(page.Rows), page.NextCursor)
	}
	if page.Rows[0].RoomKey != "dd0000000000" {
		t.Errorf("first row = %s, want the newest call", page.Rows[0].RoomKey)
	}
	if page.Rows[0].VoiceConcealedPct == nil || *page.Rows[0].VoiceConcealedPct != 0 {
		t.Errorf("a clean call reads %v concealed, want 0", page.Rows[0].VoiceConcealedPct)
	}
}

func TestHistoryCallsRoute(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/v1/history/calls?from=" + fmt.Sprint(f.now.Add(-time.Hour).UnixMilli()) + "&limit=10")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	var page CallsPage
	if err := json.NewDecoder(resp.Body).Decode(&page); err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 1 || page.Rows[0].RoomKey != callRoom {
		t.Errorf("rows = %+v", page.Rows)
	}
}

// The room page (`#/room/<key>`) groups a call by participant from the
// history rows: each row carries its media, its chain and the summary its
// participant card draws.
func TestRoomRowsCarryMediaChainAndSummary(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	page, err := f.api.SearchSessions(HistoryQuery{From: f.now.Add(-time.Hour), RoomKey: callRoom})
	if err != nil {
		t.Fatal(err)
	}
	if page.Total != 7 {
		t.Fatalf("room rows = %d, want 7", page.Total)
	}
	by := map[string]HistoryRow{}
	for _, r := range page.Rows {
		by[r.SessionID] = r
	}
	call := by["ca0000000000000000000001"]
	if call.Media != "call" || call.Role != "participant" || call.ChainID != "aaaaaaaaaaaa" {
		t.Errorf("call row = %+v", call)
	}
	if call.Metrics["voiceConcealedPct"] < 7 || call.Metrics["voiceHeardMs"] != 90_000 ||
		call.Metrics["voiceDelayMs"] != 64 || call.Labels["voice"] != "listening" {
		t.Errorf("call summary = %v %v", call.Metrics, call.Labels)
	}
	if call.TopFinding != "voice-concealment" {
		t.Errorf("topFinding = %q", call.TopFinding)
	}
	cam := by["ca0000000000000000000002"]
	if cam.Media != "camera" || cam.Labels["codec"] != "vp8" || cam.Labels["resolution"] != "640x360" ||
		cam.Labels["codecSwaps"] != "avc1->vp09, vp09->vp8" || cam.Metrics["swaps"] != 2 ||
		cam.Metrics["encodeLatencyMs"] != 16 {
		t.Errorf("camera summary = %v %v", cam.Metrics, cam.Labels)
	}
	face := by["ca0000000000000000000004"]
	if face.Media != "camera" || face.Role != "viewer" || face.Metrics["decodedFps"] != 9 ||
		face.Metrics["firstFrameMs"] != 412 {
		t.Errorf("face summary = %v", face.Metrics)
	}
	tile := by["ca0000000000000000000007"]
	if tile.Media != "" || tile.Metrics["receivedFps"] != 60 {
		t.Errorf("stream tile = %+v", tile)
	}
	// media filters the history list; "stream" is the absent tag.
	for media, want := range map[string]int{"call": 4, "camera": 2, "stream": 1} {
		p, err := f.api.SearchSessions(HistoryQuery{From: f.now.Add(-time.Hour), RoomKey: callRoom, Media: media})
		if err != nil {
			t.Fatal(err)
		}
		if p.Total != want {
			t.Errorf("media=%s: %d rows, want %d", media, p.Total, want)
		}
	}
}

// Rows outside a room carry no summary: the history list stays as it was.
func TestRowsOutsideARoomCarryNoSummary(t *testing.T) {
	f := newFixture(t)
	f.seed(t, "ce0000000000000000000001", "viewer", healthyViewerStats(5), nil)
	page, err := f.api.SearchSessions(HistoryQuery{From: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(page.Rows[0])
	for _, k := range []string{"metrics", "labels", "media", "chainId"} {
		if strings.Contains(string(b), `"`+k+`"`) {
			t.Errorf("a plain stream row carries %q: %s", k, b)
		}
	}
}

// list_sessions rows carry media (D12); a stream row is byte-identical to
// before because the field is omitted.
func TestListSessionsCarriesMedia(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	rows, err := f.api.ListSessions(ListSessionsQuery{Since: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]int{}
	for _, r := range rows {
		seen[r.Media]++
	}
	if seen["call"] != 4 || seen["camera"] != 2 || seen[""] != 1 {
		t.Errorf("media counts = %v", seen)
	}
}

// A call session's broadcastKey is its room key: it must never be listed as
// a broadcast (docs/97 §7).
func TestParticipantSessionsAreNotBroadcasts(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	bs, err := f.api.ListBroadcasts(f.now.Add(-time.Hour), 50)
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range bs {
		if b.BroadcastKey == callRoom {
			t.Errorf("list_broadcasts lists the call's room key as a broadcast: %+v", b)
		}
	}
	page, err := f.api.SearchBroadcasts(HistoryQuery{From: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	for _, b := range page.Rows {
		if b.BroadcastKey == callRoom {
			t.Errorf("history broadcasts lists the call's room key: %+v", b)
		}
	}
}

// D13 on stored sessions: diagnose() of each kind of call session runs its
// own rule and no stream rule.
func TestDiagnoseCallSessions(t *testing.T) {
	f := newFixture(t)
	seedTypicalCall(t, f)
	for sid, want := range map[string]string{
		"ca0000000000000000000001": "voice-concealment",
		"ca0000000000000000000002": "camera-codec-swap",
		"ca0000000000000000000004": "face-low-fps",
	} {
		rep, err := f.api.Diagnose(sid)
		if err != nil {
			t.Fatal(err)
		}
		if len(rep.Findings) != 1 || rep.Findings[0].ID != want {
			t.Errorf("%s: findings = %+v, want only %s", sid, rep.Findings, want)
		}
		for _, u := range rep.Unavailable {
			t.Errorf("%s: a stream rule %s was considered (unavailable) on a call session", sid, u.ID)
		}
	}
	// The clean participant passes its one rule.
	rep, err := f.api.Diagnose("ca0000000000000000000003")
	if err != nil {
		t.Fatal(err)
	}
	if !rep.Healthy || strings.Join(rep.Passed, ",") != "voice-concealment" {
		t.Errorf("clean participant: healthy=%v passed=%v findings=%+v", rep.Healthy, rep.Passed, rep.Findings)
	}
	// A call camera that never swapped passes camera-codec-swap.
	f.seedCall(t, callSeed{sid: "ca0000000000000000000009", key: "cccccccccc02", role: "broadcaster",
		media: "camera", stats: cameraStats(3)})
	rep, err = f.api.Diagnose("ca0000000000000000000009")
	if err != nil {
		t.Fatal(err)
	}
	if !rep.Healthy {
		t.Errorf("a camera without swaps: %+v", rep.Findings)
	}
}

// maximalCallFacts are the call sessions' share of the read path's inventory.
func (f *fixture) maximalCallFacts(t *testing.T) []*rules.Facts {
	t.Helper()
	part := rollup.Input{SessionID: "cf0000000000000000000001", BroadcastKey: callRoom, Role: "participant",
		Media: "call", StartedAtMs: 1000, EndedAtMs: 91000}
	for _, s := range voiceStats(90, 1000, 20) {
		s["stallMs"] = 5.0
		part.Samples = append(part.Samples, rollup.Sample{TMs: float64(len(part.Samples)) * 1000, Stats: s})
	}
	cam := rollup.Input{SessionID: "cf0000000000000000000002", BroadcastKey: bkey, Role: "broadcaster",
		Media: "camera", StartedAtMs: 1000, EndedAtMs: 11000,
		Events: []rollup.Event{{TMs: 1000, Kind: "camera-codec-swap", Detail: "avc1->vp09"}}}
	for _, s := range cameraStats(10) {
		cam.Samples = append(cam.Samples, rollup.Sample{TMs: float64(len(cam.Samples)) * 1000, Stats: s})
	}
	face := rollup.Input{SessionID: "cf0000000000000000000003", BroadcastKey: bkey, Role: "viewer",
		Media: "camera", StartedAtMs: 1000, EndedAtMs: 41000}
	for _, s := range faceStats(40, 29) {
		face.Samples = append(face.Samples, rollup.Sample{TMs: float64(len(face.Samples)) * 1000, Stats: s})
	}
	var out []*rules.Facts
	for _, in := range []rollup.Input{part, cam, face} {
		out = append(out, f.api.factsFor(rollup.Compute(in), in, nil))
	}
	return out
}

// A live call session is no broadcast either (docs/97 §7): the fleet
// timeline's live pass must skip it as its stored pass does, or a running
// call shows as a live "broadcast" keyed by its room.
func TestFleetTimelineLeavesOutLiveCallSessions(t *testing.T) {
	f := newFixture(t)
	proj := live.New(func() time.Time { return f.now })
	proj.ObserveClient(ingest.Accepted{
		SessionID: "ca11ca11ca11ca11ca11ca11", BroadcastKey: callRoom, Role: "participant", Media: "call",
		RoomKey:     callRoom,
		App:         ingest.AppInfo{Version: "0.99.0", Surface: "participant"},
		StartedAtMs: f.now.Add(-time.Minute).UnixMilli(), ReceivedAt: f.now,
		Samples: samplesOf([]map[string]any{{"voice": "mic", "heardMs": 2000.0, "concealedMs": 0.0}}),
	}, "Chrome 158", "Windows", "0.99.0")
	api, err := New(Options{Store: f.store, Live: proj, Now: func() time.Time { return f.now }})
	if err != nil {
		t.Fatal(err)
	}
	tl, err := api.FleetTimelineOf(HistoryQuery{From: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range tl.Rows {
		if r.BroadcastKey == callRoom {
			t.Errorf("the fleet timeline lists a live call's room key as a broadcast: %+v", r)
		}
	}
}
