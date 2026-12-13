package readapi

// TH7 over hand-written rollup rows, so each test states exactly the rows a
// trend, a cohort or the fleet timeline is computed from.

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

// putRow appends one permanent row under the partition of its end (or start).
func (f *fixture) putRow(t *testing.T, r rollup.Row) {
	t.Helper()
	at := r.EndedAt
	if at == 0 {
		at = r.StartedAt
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.store.AppendRollup(time.UnixMilli(at).UTC().Format(store.DateLayout), b); err != nil {
		t.Fatal(err)
	}
}

// withRetention rebuilds the fixture's API with a raw window.
func (f *fixture) withRetention(t *testing.T, days int) {
	t.Helper()
	api, err := New(Options{Store: f.store, Now: func() time.Time { return f.now }, RetentionDays: days})
	if err != nil {
		t.Fatal(err)
	}
	f.api = api
}

func verdictOf(t *testing.T, sev rules.Severity) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(rules.Report{Findings: []rules.Finding{{ID: "test", Verdict: "test", Severity: sev}}})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func fps(median, p95 float64) map[string]*rollup.Stat {
	return map[string]*rollup.Stat{"receivedFps": {N: 10, Median: median, P95: p95}}
}

// trendRows seeds three viewer stream sessions ending inside the last hour,
// plus a call participant and a camera face that a viewer trend must not see.
func trendRows(t *testing.T, f *fixture) {
	t.Helper()
	end := f.now.Add(-10 * time.Minute).UnixMilli()
	row := func(id string) rollup.Row {
		return rollup.Row{SessionID: id, BroadcastKey: bkey, Role: "viewer", StartedAt: end - 60_000, EndedAt: end, Samples: 10}
	}
	r1 := row("s1")
	r1.Stalls, r1.Reconnects, r1.LongestStallMs = 2, 1, 3000
	r1.Verdict = verdictOf(t, rules.SeverityBad)
	r1.Series = fps(30, 31)
	r1.Counters = map[string]float64{"framesDropped": 5}
	r1.Episodes = map[string]*rollup.Episodes{"receivedFps": {Count: 2}}
	r2 := row("s2")
	r2.Reconnects = 3
	r2.Series = fps(20, 25)
	r2.Relay = map[string]float64{"relayDrops": 7}
	r3 := row("s3")
	r3.Stalls, r3.LongestStallMs = 4, 1000
	r3.Series = fps(10, 12)
	part := row("p1")
	part.Role, part.Media = "participant", "call"
	face := row("c1")
	face.Media = "camera"
	face.Series = fps(1, 1)
	for _, r := range []rollup.Row{r1, r2, r3, part, face} {
		f.putRow(t, r)
	}
}

func TestTrendMetricsAndStats(t *testing.T) {
	f := newFixture(t)
	trendRows(t, f)
	cases := []struct {
		metric, stat, role string
		value              float64
		sessions           int
	}{
		{"stalls", "sum", "", 6, 3},
		{"stalls", "mean", "", 2, 3},
		// Nearest-rank, never interpolated.
		{"reconnects", "p95", "", 3, 3},
		{"longestStallMs", "median", "", 1000, 3},
		{"sessions", "sum", "", 3, 3},
		// "any" is the only role that sees the call participant and the face.
		{"sessions", "sum", "any", 5, 5},
		// A share is a mean of zeroes and ones; only s1's stored verdict is bad.
		{"badShare", "mean", "", 1.0 / 3, 3},
		// A series' median per row, then the bucket's median over rows.
		{"receivedFps", "", "", 20, 3},
		// p95 reads each row's own p95, then the bucket's p95 over rows.
		{"receivedFps", "p95", "", 31, 3},
		// A counter or a relay number is a metric too, from the rows that have it.
		{"framesDropped", "sum", "", 5, 1},
		{"relayDrops", "sum", "", 7, 1},
		// Rows without a recorded episode are not zero-episode rows.
		{"dipEpisodes", "sum", "", 2, 1},
	}
	for _, tc := range cases {
		t.Run(tc.metric+"/"+tc.stat+"/"+tc.role, func(t *testing.T) {
			tr, err := f.api.Trends(TrendQuery{
				From: f.now.Add(-time.Hour), To: f.now, Metric: tc.metric, Stat: tc.stat, Role: tc.role,
				BucketMs: int64(2 * time.Hour / time.Millisecond),
			})
			if err != nil {
				t.Fatal(err)
			}
			if len(tr.Series) != 1 || len(tr.Series[0].Points) != 1 {
				t.Fatalf("series = %+v, want one line of one bucket", tr.Series)
			}
			p := tr.Series[0].Points[0]
			if math.Abs(p.Value-tc.value) > 1e-9 || p.Sessions != tc.sessions || tr.Series[0].Sessions != tc.sessions {
				t.Errorf("value %v from %d sessions, want %v from %d", p.Value, p.Sessions, tc.value, tc.sessions)
			}
			if p.Thin != (p.Sessions < ThinSampleFloor) {
				t.Errorf("a bucket of %d sessions has thin=%v", p.Sessions, p.Thin)
			}
		})
	}
}

// A metric no row carries is an empty chart, stated as an empty list rather
// than a null the UI has to special-case.
func TestTrendOfAnUnknownMetricIsEmptyNotNull(t *testing.T) {
	f := newFixture(t)
	trendRows(t, f)
	tr, err := f.api.Trends(TrendQuery{From: f.now.Add(-time.Hour), Metric: "noSuchMetric"})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(tr)
	var got struct{ Series []any }
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Series == nil || len(got.Series) != 0 {
		t.Errorf("series = %s, want []", b)
	}
}

func TestTrendGroupsNameTheirUnknowns(t *testing.T) {
	f := newFixture(t)
	end := f.now.Add(-time.Minute).UnixMilli()
	for i, r := range []rollup.Row{
		{Browser: "Chrome 152", OS: "Windows", AppVersion: "0.33.2", Config: map[string]string{"resolution": "1920x1080", "deliveryMode": "datagram"}},
		{Browser: "Firefox 140", OS: "Linux", AppVersion: "0.34.0", Config: map[string]string{"resolution": "1280x720", "deliveryMode": "stream"}},
		{},
	} {
		r.SessionID, r.Role, r.StartedAt, r.EndedAt, r.Samples = fmt.Sprintf("g%d", i), "viewer", end-1000, end, 1
		f.putRow(t, r)
	}
	for by, want := range map[string][]string{
		"browser":      {"Chrome 152", "Firefox 140", "unknown"},
		"os":           {"Linux", "Windows", "unknown"},
		"appVersion":   {"0.33.2", "0.34.0", "unknown"},
		"resolution":   {"1280x720", "1920x1080", "unknown"},
		"deliveryMode": {"datagram", "stream", "unknown"},
		"":             {"all"},
	} {
		tr, err := f.api.Trends(TrendQuery{From: f.now.Add(-time.Hour), Metric: "sessions", Stat: "sum", GroupBy: by})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, s := range tr.Series {
			got = append(got, s.Group)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("groupBy %q = %v, want %v (sorted, missing values named)", by, got, want)
		}
	}
}

func TestTrendBucketsAreOrderedAndBounded(t *testing.T) {
	f := newFixture(t)
	from := f.now.Add(-3 * time.Hour)
	for i, ago := range []time.Duration{30 * time.Minute, 150 * time.Minute, 155 * time.Minute} {
		end := f.now.Add(-ago).UnixMilli()
		f.putRow(t, rollup.Row{SessionID: fmt.Sprintf("b%d", i), Role: "viewer", StartedAt: end - 1000, EndedAt: end, Samples: 1})
	}
	// A row outside the range is not counted.
	f.putRow(t, rollup.Row{SessionID: "old", Role: "viewer", StartedAt: from.Add(-time.Hour).UnixMilli(), EndedAt: from.Add(-time.Minute).UnixMilli(), Samples: 1})

	hour := int64(time.Hour / time.Millisecond)
	tr, err := f.api.Trends(TrendQuery{From: from, To: f.now, Metric: "sessions", Stat: "sum", BucketMs: hour})
	if err != nil {
		t.Fatal(err)
	}
	pts := tr.Series[0].Points
	// 155 and 150 minutes ago land in bucket 0, 30 minutes ago in bucket 2.
	want := []TrendPoint{
		{AtMs: from.UnixMilli(), Value: 2, Sessions: 2, Thin: true},
		{AtMs: from.UnixMilli() + 2*hour, Value: 1, Sessions: 1, Thin: true},
	}
	if !reflect.DeepEqual(pts, want) {
		t.Errorf("points = %+v, want %+v", pts, want)
	}

	// A resolution finer than MaxBuckets allows is coarsened, not obeyed.
	month := f.now.AddDate(0, 0, -30)
	tr, err = f.api.Trends(TrendQuery{From: month, To: f.now, BucketMs: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if want := int64(f.now.Sub(month)/time.Millisecond) / MaxBuckets; tr.BucketMs != want {
		t.Errorf("bucket = %d, want %d (range / MaxBuckets)", tr.BucketMs, want)
	}

	// No range and no bucket: the last week in ~60 buckets.
	tr, err = f.api.Trends(TrendQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if want := int64(7*24*time.Hour/time.Millisecond) / 60; tr.BucketMs != want {
		t.Errorf("default bucket = %d, want %d", tr.BucketMs, want)
	}
	if tr.Metric != "receivedFps" || tr.Stat != "median" {
		t.Errorf("defaults = %s/%s, want receivedFps/median", tr.Metric, tr.Stat)
	}
}

// A range reaching past the raw window is answered from rollups alone, and
// the answer says so.
func TestTrendBeyondTheRawWindowSaysSo(t *testing.T) {
	f := newFixture(t)
	f.withRetention(t, 7)
	f.putRow(t, rollup.Row{SessionID: "x", Role: "viewer", StartedAt: f.now.AddDate(0, 0, -20).UnixMilli(), Samples: 1})
	tr, err := f.api.Trends(TrendQuery{From: f.now.AddDate(0, 0, -30)})
	if err != nil {
		t.Fatal(err)
	}
	if tr.Note == "" {
		t.Error("a 30-day trend over a 7-day raw window does not say it is rollup-only")
	}
	tr, err = f.api.Trends(TrendQuery{From: f.now.Add(-time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if tr.Note != "" {
		t.Errorf("a range inside the raw window carries a note: %q", tr.Note)
	}
}

func TestCohortsCompareGroupsAndStateTheirLabels(t *testing.T) {
	f := newFixture(t)
	end := f.now.Add(-time.Minute).UnixMilli()
	n := 0
	add := func(version string, median float64) {
		n++
		f.putRow(t, rollup.Row{
			SessionID: fmt.Sprintf("c%02d", n), Role: "viewer", AppVersion: version,
			StartedAt: end - 1000, EndedAt: end, Samples: 10, Series: fps(median, median),
		})
	}
	for i := 0; i < 5; i++ {
		add("1.0", 30)
	}
	add("2.0", 15)
	add("2.0", 15)

	from := f.now.Add(-time.Hour)
	c, err := f.api.Cohorts(CohortQuery{
		AFrom: from, BFrom: from, GroupBy: "appVersion", AValue: "1.0", BValue: "2.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	if c.A.Label != "1.0" || c.B.Label != "2.0" {
		t.Errorf("labels = %q/%q, want the group values", c.A.Label, c.B.Label)
	}
	if c.A.Value != 30 || c.A.Sessions != 5 || c.A.Thin {
		t.Errorf("arm A = %+v, want 30 over 5 sessions, not thin", c.A)
	}
	if c.B.Value != 15 || c.B.Sessions != 2 || !c.B.Thin {
		t.Errorf("arm B = %+v, want 15 over 2 sessions, thin", c.B)
	}
	if c.Delta != -15 || c.Ratio != 0.5 {
		t.Errorf("delta %v ratio %v, want -15 and 0.5", c.Delta, c.Ratio)
	}
	if c.Note == "" {
		t.Error("a 5-vs-2 comparison does not say its baseline is thin")
	}

	// Range labels: a closed range, an open one, and none.
	c, err = f.api.Cohorts(CohortQuery{AFrom: from, ATo: f.now})
	if err != nil {
		t.Fatal(err)
	}
	if c.A.Label != "2026-07-26 → 2026-07-26" || c.B.Label != "all" {
		t.Errorf("labels = %q / %q", c.A.Label, c.B.Label)
	}
	// With both arms over every session the comparison is not thin and has no
	// note — and a zero baseline never produces a ratio.
	if c.A.Sessions != 7 || c.B.Sessions != 7 || c.Note != "" {
		t.Errorf("all-vs-all = %+v / %+v, note %q", c.A, c.B, c.Note)
	}
	c, err = f.api.Cohorts(CohortQuery{AFrom: from, Metric: "stalls", Stat: "sum"})
	if err != nil {
		t.Fatal(err)
	}
	if c.A.Label != "since 2026-07-26" {
		t.Errorf("open-range label = %q", c.A.Label)
	}
	if c.A.Value != 0 || c.Ratio != 0 {
		t.Errorf("zero-stall arms: value %v ratio %v; a zero baseline must not divide", c.A.Value, c.Ratio)
	}
}

func TestFleetTimelineMergesBandsAndPutsTheWorstFirst(t *testing.T) {
	f := newFixture(t)
	base := f.now.Add(-2 * time.Hour).UnixMilli()
	min := int64(60_000)
	const keyA, keyB = "aaaaaaaaaaaa", "bbbbbbbbbbbb"
	put := func(id, key, role string, from, to int64, sev rules.Severity) {
		r := rollup.Row{SessionID: id, BroadcastKey: key, Role: role, StartedAt: base + from*min, EndedAt: base + to*min, Samples: 10}
		if sev != "" {
			r.Verdict = verdictOf(t, sev)
		}
		f.putRow(t, r)
	}
	// Broadcast B is healthy and started first.
	put("b1", keyB, "viewer", -5, 60, rules.SeverityOK)
	put("b0", keyB, "broadcaster", -5, 60, rules.SeverityOK)
	// Broadcast A: two overlapping warn viewers, then a separate warn span
	// with a bad one inside it.
	put("a1", keyA, "viewer", 0, 10, rules.SeverityWarn)
	put("a2", keyA, "viewer", 5, 20, rules.SeverityWarn)
	put("a3", keyA, "viewer", 30, 40, rules.SeverityWarn)
	put("a4", keyA, "viewer", 35, 38, rules.SeverityBad)
	put("a5", keyA, "viewer", 50, 55, rules.SeverityOK)
	// A call participant's key is a room, never a timeline row.
	put("p1", "cccccccccccc", "participant", 0, 60, rules.SeverityBad)
	// A session that ended before the range is not on it.
	put("old", "dddddddddddd", "viewer", -100, -90, rules.SeverityBad)

	tl, err := f.api.FleetTimelineOf(HistoryQuery{From: time.UnixMilli(base - 30*min)})
	if err != nil {
		t.Fatal(err)
	}
	if len(tl.Rows) != 2 {
		t.Fatalf("rows = %+v, want broadcasts A and B only", tl.Rows)
	}
	a, b := tl.Rows[0], tl.Rows[1]
	if a.BroadcastKey != keyA || a.Severity != rules.SeverityBad {
		t.Fatalf("first row = %s/%s, want the bad broadcast A first", a.BroadcastKey, a.Severity)
	}
	if a.Sessions != 5 || a.Viewers != 5 || a.FromMs != base || a.ToMs != base+55*min {
		t.Errorf("row A = %+v", a)
	}
	wantBands := []SeverityBand{
		{FromMs: base, ToMs: base + 20*min, Severity: rules.SeverityWarn},
		{FromMs: base + 30*min, ToMs: base + 40*min, Severity: rules.SeverityBad},
	}
	if !reflect.DeepEqual(a.Bands, wantBands) {
		t.Errorf("bands = %+v, want %+v", a.Bands, wantBands)
	}
	if b.BroadcastKey != keyB || b.Severity != rules.SeverityOK || b.Sessions != 2 || b.Viewers != 1 || len(b.Bands) != 0 {
		t.Errorf("row B = %+v", b)
	}
}

func TestFleetTimelineStatesWhatItOmits(t *testing.T) {
	f := newFixture(t)
	f.withRetention(t, 7)
	start := f.now.Add(-time.Hour).UnixMilli()
	for i := 0; i < MaxTimelineRows+3; i++ {
		f.putRow(t, rollup.Row{
			SessionID: fmt.Sprintf("o%04d", i), BroadcastKey: fmt.Sprintf("%012x", i), Role: "viewer",
			StartedAt: start + int64(i), EndedAt: start + 1000, Samples: 1,
		})
	}
	// One broadcast older than the raw window: its detail is rollup-only.
	oldStart := f.now.AddDate(0, 0, -10).UnixMilli()
	f.putRow(t, rollup.Row{SessionID: "old", BroadcastKey: "eeeeeeeeeeee", Role: "viewer", StartedAt: oldStart, EndedAt: oldStart + 1000, Samples: 1})

	tl, err := f.api.FleetTimelineOf(HistoryQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(tl.Rows) != MaxTimelineRows || tl.RowsOmitted != 4 {
		t.Errorf("rows %d omitted %d, want %d and 4", len(tl.Rows), tl.RowsOmitted, MaxTimelineRows)
	}
	// With no From the axis starts at the earliest row shown, which (all being
	// ok, sorted by start) is the old one — marked rollup-only.
	if tl.FromMs != oldStart || tl.ToMs != f.now.UnixMilli() {
		t.Errorf("axis = %d..%d, want %d..now", tl.FromMs, tl.ToMs, oldStart)
	}
	if tl.Rows[0].BroadcastKey != "eeeeeeeeeeee" || !tl.Rows[0].RollupOnly {
		t.Errorf("first row = %+v, want the old broadcast marked rollup-only", tl.Rows[0])
	}
	if tl.Rows[1].RollupOnly {
		t.Error("a broadcast inside the raw window is marked rollup-only")
	}
}

func TestMergeBandsLeavesDisjointSpansAlone(t *testing.T) {
	in := []SeverityBand{
		{FromMs: 50, ToMs: 60, Severity: rules.SeverityWarn},
		{FromMs: 0, ToMs: 10, Severity: rules.SeverityBad},
		// Touching counts as overlapping: one bar, not two abutting ones.
		{FromMs: 10, ToMs: 20, Severity: rules.SeverityWarn},
		// Wholly inside the previous span.
		{FromMs: 12, ToMs: 15, Severity: rules.SeverityWarn},
	}
	got := mergeBands(in)
	want := []SeverityBand{
		{FromMs: 0, ToMs: 20, Severity: rules.SeverityBad},
		{FromMs: 50, ToMs: 60, Severity: rules.SeverityWarn},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("mergeBands = %+v, want %+v", got, want)
	}
	if one := mergeBands(want[:1]); !reflect.DeepEqual(one, want[:1]) {
		t.Errorf("a single band changed: %+v", one)
	}
}
