package readapi

// SearchCalls over hand-written rollup rows: what makes a room a call, who
// counts as a participant, and which severity a call reads.

import (
	"reflect"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

func pct(v float64) *float64 { return &v }

func callRows(t *testing.T, f *fixture) {
	t.Helper()
	min := int64(60_000)
	start := f.now.Add(-time.Hour).UnixMilli()
	for _, r := range []rollup.Row{
		// Room A: two people, one of them reconnected (same chain, two
		// sessions), one camera, and a face that never got a picture.
		{SessionID: "a1", RoomKey: "aaaaaaaaaaaa", Role: "participant", Media: "call", ChainID: "alice",
			StartedAt: start + 10*min, EndedAt: start + 20*min, Samples: 10,
			Voice: &rollup.Voice{ConcealedPct: pct(2)}, Verdict: verdictOf(t, rules.SeverityOK)},
		{SessionID: "a2", RoomKey: "aaaaaaaaaaaa", Role: "participant", Media: "call", ChainID: "alice",
			StartedAt: start + 21*min, EndedAt: start + 30*min, Samples: 10,
			Voice: &rollup.Voice{ConcealedPct: pct(9)}, Verdict: verdictOf(t, rules.SeverityWarn)},
		{SessionID: "a3", RoomKey: "aaaaaaaaaaaa", Role: "participant", Media: "call",
			StartedAt: start + 12*min, EndedAt: start + 25*min, Samples: 10},
		{SessionID: "a4", RoomKey: "aaaaaaaaaaaa", Role: "broadcaster", Media: "camera",
			StartedAt: start + 11*min, EndedAt: start + 28*min, Samples: 10},
		{SessionID: "a5", RoomKey: "aaaaaaaaaaaa", Role: "viewer", Media: "camera",
			StartedAt: start + 11*min, EndedAt: start + 28*min, Samples: 0},
		// A stream watched inside the room still counts toward its span.
		{SessionID: "a6", RoomKey: "aaaaaaaaaaaa", BroadcastKey: "0f0f0f0f0f0f", Role: "viewer",
			StartedAt: start + 5*min, EndedAt: start + 35*min, Samples: 10},
		// Room B: a call whose only session never measured anything.
		{SessionID: "b1", RoomKey: "bbbbbbbbbbbb", Role: "viewer", Media: "camera",
			StartedAt: start + 40*min, EndedAt: start + 41*min, Samples: 0},
		// Room C: stream sessions only — a room, but not a call.
		{SessionID: "c1", RoomKey: "cccccccccccc", BroadcastKey: "0e0e0e0e0e0e", Role: "viewer",
			StartedAt: start + 50*min, EndedAt: start + 55*min, Samples: 10},
		// No room at all.
		{SessionID: "d1", Role: "participant", Media: "call", StartedAt: start + 50*min, Samples: 10},
	} {
		f.putRow(t, r)
	}
}

func callKeys(p *CallsPage) []string {
	var out []string
	for _, r := range p.Rows {
		out = append(out, r.RoomKey)
	}
	return out
}

func TestCallRowsFoldTheirRoom(t *testing.T) {
	f := newFixture(t)
	callRows(t, f)
	page, err := f.api.SearchCalls(HistoryQuery{From: f.now.Add(-2 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	// Newest first; the stream-only room and the room-less session are absent.
	if got, want := callKeys(page), []string{"bbbbbbbbbbbb", "aaaaaaaaaaaa"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("calls = %v, want %v", got, want)
	}
	a := page.Rows[1]
	start := f.now.Add(-time.Hour).UnixMilli()
	// alice (two sessions, one chain) and a chainless participant.
	if a.Participants != 2 || a.Cameras != 1 || a.Sessions != 6 {
		t.Errorf("room A participants/cameras/sessions = %d/%d/%d, want 2/1/6", a.Participants, a.Cameras, a.Sessions)
	}
	if a.StartedAtMs != start+5*60_000 || a.EndedAtMs != start+35*60_000 {
		t.Errorf("room A span = %d..%d", a.StartedAtMs, a.EndedAtMs)
	}
	// The WORST participant's concealment.
	if a.VoiceConcealedPct == nil || *a.VoiceConcealedPct != 9 {
		t.Errorf("concealed = %v, want 9", a.VoiceConcealedPct)
	}
	// The face that read unknown does not hide the warn.
	if a.Severity != rules.SeverityWarn {
		t.Errorf("room A severity = %s, want warn", a.Severity)
	}
	if !reflect.DeepEqual(a.Findings, []string{"test"}) {
		t.Errorf("findings = %v, want the distinct ids", a.Findings)
	}
	// A call that knows nothing reads unknown, never ok.
	b := page.Rows[0]
	if b.Severity != rules.SeverityUnknown || b.Participants != 0 || b.VoiceConcealedPct != nil || len(b.Findings) != 0 || b.Findings == nil {
		t.Errorf("room B = %+v", b)
	}
}

func TestCallFiltersAndSeveritySort(t *testing.T) {
	f := newFixture(t)
	callRows(t, f)
	from := f.now.Add(-2 * time.Hour)
	for name, tc := range map[string]struct {
		q    HistoryQuery
		want []string
	}{
		"room":          {HistoryQuery{From: from, RoomKey: "aaaaaaaaaaaa"}, []string{"aaaaaaaaaaaa"}},
		"stream room":   {HistoryQuery{From: from, RoomKey: "cccccccccccc"}, nil},
		"severity sort": {HistoryQuery{From: from, Sort: "severity"}, []string{"aaaaaaaaaaaa", "bbbbbbbbbbbb"}},
		// Rows that started after `to` are out: room B, and every room-A
		// session but the stream tile — which alone does not make a call.
		"to": {HistoryQuery{From: from, To: time.UnixMilli(f.now.Add(-time.Hour).UnixMilli() + 6*60_000)}, nil},
		// Rows that started before `from` are out.
		"from": {HistoryQuery{From: f.now.Add(-25 * time.Minute)}, []string{"bbbbbbbbbbbb"}},
	} {
		page, err := f.api.SearchCalls(tc.q)
		if err != nil {
			t.Fatal(err)
		}
		if got := callKeys(page); !reflect.DeepEqual(got, tc.want) || page.Total != len(tc.want) {
			t.Errorf("%s: calls = %v (total %d), want %v", name, got, page.Total, tc.want)
		}
	}
}
