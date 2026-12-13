package readapi

// TH3's history browser over HTTP: every filter the query string carries is
// applied by the server (UD4), and the sort orders and three-state filters
// mean what they say.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
)

func getJSON(t *testing.T, srv *httptest.Server, path string, v any) {
	t.Helper()
	resp, err := http.Get(srv.URL + path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s = %d", path, resp.StatusCode)
	}
	if err := json.NewDecoder(resp.Body).Decode(v); err != nil {
		t.Fatalf("GET %s: %v", path, err)
	}
}

// historyRows seeds a varied set of rows, all started in the last hour.
func historyRows(t *testing.T, f *fixture) {
	t.Helper()
	min := int64(60_000)
	start := f.now.Add(-time.Hour).UnixMilli()
	rows := []rollup.Row{
		{SessionID: "h1", BroadcastKey: "aaaaaaaaaaaa", Role: "viewer", Browser: "Chrome", OS: "Windows", AppVersion: "1.0",
			StartedAt: start + 1*min, EndedAt: start + 11*min, DurationMs: 10 * min, Samples: 10, Stalls: 1,
			Config: map[string]string{"deliveryMode": "datagram"}, Verdict: verdictOf(t, rules.SeverityBad)},
		{SessionID: "h2", BroadcastKey: "aaaaaaaaaaaa", Role: "broadcaster", Browser: "Chrome", OS: "Windows", AppVersion: "1.1",
			StartedAt: start + 0*min, EndedAt: start + 30*min, DurationMs: 30 * min, Samples: 10,
			Verdict: verdictOf(t, rules.SeverityWarn)},
		{SessionID: "h3", BroadcastKey: "bbbbbbbbbbbb", Role: "viewer", Browser: "Firefox", OS: "Linux", AppVersion: "1.0",
			StartedAt: start + 5*min, EndedAt: start + 7*min, DurationMs: 2 * min, Samples: 10, Stalls: 5,
			Config: map[string]string{"deliveryMode": "stream"}, SeqGaps: 2},
		{SessionID: "h4", BroadcastKey: "bbbbbbbbbbbb", Role: "viewer", Media: "camera", RoomKey: "0123456789ab",
			StartedAt: start + 20*min, EndedAt: start + 25*min, DurationMs: 5 * min, Samples: 0},
		{SessionID: "h5", BroadcastKey: "0123456789ab", Role: "participant", Media: "call", RoomKey: "0123456789ab",
			StartedAt: start + 40*min, EndedAt: start + 44*min, DurationMs: 4 * min, Samples: 3,
			SchemaAnomalies: schema.Anomalies{Dropped: 9}},
		{SessionID: "h6", BroadcastKey: "cccccccccccc", Role: "viewer",
			StartedAt: start + 50*min, EndedAt: start + 51*min, DurationMs: 1 * min, Samples: 10, Truncated: true},
	}
	for _, r := range rows {
		f.putRow(t, r)
	}
}

func historyIDs(p HistoryPage) []string {
	out := make([]string, len(p.Rows))
	for i, r := range p.Rows {
		out[i] = r.SessionID
	}
	return out
}

func TestHistoryFiltersFromTheQueryString(t *testing.T) {
	f := newFixture(t)
	historyRows(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()

	cases := []struct {
		query string
		want  []string
	}{
		// Newest first by default.
		{"", []string{"h6", "h5", "h4", "h3", "h1", "h2"}},
		{"broadcast=bbbbbbbbbbbb", []string{"h4", "h3"}},
		{"room=0123456789ab", []string{"h5", "h4"}},
		{"role=viewer", []string{"h6", "h4", "h3", "h1"}},
		{"media=stream", []string{"h6", "h3", "h1", "h2"}},
		{"media=call", []string{"h5"}},
		{"media=camera", []string{"h4"}},
		{"verdict=bad", []string{"h1"}},
		// No stored verdict and no samples: unknown, never ok.
		{"verdict=unknown", []string{"h4"}},
		{"browser=Firefox", []string{"h3"}},
		{"os=Windows", []string{"h1", "h2"}},
		{"appVersion=1.0", []string{"h3", "h1"}},
		{"deliveryMode=datagram", []string{"h1"}},
		{"hasFindings=1", []string{"h1", "h2"}},
		{"hasFindings=0", []string{"h6", "h5", "h4", "h3"}},
		{"distrusted=true", []string{"h6", "h5", "h3"}},
		{"distrusted=no", []string{"h4", "h1", "h2"}},
		// The range is applied to the row, not only to the day partition.
		{"since=30m", []string{"h6", "h5"}},
		{"since=" + url.QueryEscape(f.now.Add(-30*time.Minute).Format(time.RFC3339)), []string{"h6", "h5"}},
		// until/to keep rows that STARTED by then: h2 (0), h1 (1), h3 (5).
		{"until=" + url.QueryEscape(f.now.Add(-50*time.Minute).Format(time.RFC3339)), []string{"h3", "h1", "h2"}},
		{"to=" + strconv.FormatInt(f.now.Add(-50*time.Minute).UnixMilli(), 10), []string{"h3", "h1", "h2"}},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			q := "since=2h&" + tc.query
			if strings.HasPrefix(tc.query, "since=") {
				q = tc.query // Query.Get reads the first value only
			}
			var page HistoryPage
			getJSON(t, srv, "/v1/history/sessions?"+q, &page)
			if got := historyIDs(page); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("?%s = %v, want %v", tc.query, got, tc.want)
			}
			if page.Total != len(tc.want) {
				t.Errorf("total = %d, want %d", page.Total, len(tc.want))
			}
		})
	}
}

func TestHistorySortOrders(t *testing.T) {
	f := newFixture(t)
	historyRows(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()
	cases := []struct {
		query string
		want  []string
	}{
		// Worst first (bad, warn, unknown, ok), newest first within a severity.
		{"sort=severity", []string{"h1", "h3", "h2", "h4", "h6", "h5"}},
		// Every duration differs, so the order is decided by the sort alone.
		{"sort=duration", []string{"h2", "h1", "h4", "h5", "h3", "h6"}},
		{"sort=duration&asc=1", []string{"h6", "h3", "h5", "h4", "h1", "h2"}},
		{"sort=start&asc=true", []string{"h2", "h1", "h3", "h4", "h5", "h6"}},
		// An unknown column falls back to start.
		{"sort=bogus", []string{"h6", "h5", "h4", "h3", "h1", "h2"}},
	}
	for _, tc := range cases {
		t.Run(tc.query, func(t *testing.T) {
			var page HistoryPage
			getJSON(t, srv, "/v1/history/sessions?since=2h&"+tc.query, &page)
			if got := historyIDs(page); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("?%s = %v, want %v", tc.query, got, tc.want)
			}
		})
	}
	// Stalls: most first. Ties are stable, so check the leaders only.
	var page HistoryPage
	getJSON(t, srv, "/v1/history/sessions?since=2h&sort=stalls", &page)
	if got := historyIDs(page); got[0] != "h3" || got[1] != "h1" {
		t.Errorf("sort=stalls leads with %v, want h3 (5) then h1 (1)", got[:2])
	}
}

// The severities the sort above leans on, stated directly: a row with no
// stored verdict falls back to its own hard facts rather than claiming health.
func TestStoredSeverityFallsBackToHardFacts(t *testing.T) {
	for _, tc := range []struct {
		row  rollup.Row
		want rules.Severity
	}{
		{rollup.Row{Samples: 10}, rules.SeverityOK},
		{rollup.Row{Samples: 0}, rules.SeverityUnknown},
		{rollup.Row{Samples: 10, Stalls: 1}, rules.SeverityWarn},
		{rollup.Row{Samples: 10, Reconnects: 3}, rules.SeverityWarn},
		{rollup.Row{Samples: 10, Reconnects: 2}, rules.SeverityOK},
		// An unreadable stored verdict is not trusted either way.
		{rollup.Row{Samples: 10, Verdict: json.RawMessage(`"garbled"`)}, rules.SeverityOK},
	} {
		if got := severityOfRow(tc.row); got != tc.want {
			t.Errorf("severityOfRow(%+v) = %s, want %s", tc.row, got, tc.want)
		}
	}
}

func TestDistrustReasonsNameTheirCause(t *testing.T) {
	for _, tc := range []struct {
		row  rollup.Row
		want bool
	}{
		{rollup.Row{Truncated: true}, true},
		{rollup.Row{SeqGaps: 1}, true},
		{rollup.Row{Samples: 3, SchemaAnomalies: schema.Anomalies{Dropped: 4}}, true},
		// Dropped fields within one per sample are noise, not a client bug.
		{rollup.Row{Samples: 3, SchemaAnomalies: schema.Anomalies{Dropped: 3}}, false},
		// Unknown fields are clients running ahead, never a reason to distrust.
		{rollup.Row{Samples: 3, SchemaAnomalies: schema.Anomalies{Unknown: 50}}, false},
		{rollup.Row{}, false},
	} {
		if got := distrustReason(tc.row); (got != "") != tc.want {
			t.Errorf("distrustReason(%+v) = %q, want distrusted=%v", tc.row, got, tc.want)
		}
	}
}

func TestHistoryPagingIsBoundedAndForgivesABadCursor(t *testing.T) {
	f := newFixture(t)
	historyRows(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()
	var all HistoryPage
	getJSON(t, srv, "/v1/history/sessions?since=2h", &all)

	var page HistoryPage
	getJSON(t, srv, "/v1/history/sessions?since=2h&limit=4&cursor=4", &page)
	if got := historyIDs(page); !reflect.DeepEqual(got, historyIDs(all)[4:]) || page.NextCursor != "" {
		t.Errorf("tail page = %v (next %q)", got, page.NextCursor)
	}
	// A cursor past the end, or not a number, restarts rather than erroring.
	for _, c := range []string{"99", "-3", "abc"} {
		getJSON(t, srv, "/v1/history/sessions?since=2h&limit=2&cursor="+c, &page)
		if got := historyIDs(page); !reflect.DeepEqual(got, historyIDs(all)[:2]) || page.NextCursor != "2" {
			t.Errorf("cursor %q = %v (next %q), want the first page", c, got, page.NextCursor)
		}
	}
	// A limit beyond the maximum is clamped, not obeyed.
	rows := make([]int, MaxHistoryLimit+10)
	got, next := paginate(rows, "", MaxHistoryLimit+10, DefaultHistoryLimit, MaxHistoryLimit)
	if len(got) != MaxHistoryLimit || next != strconv.Itoa(MaxHistoryLimit) {
		t.Errorf("paginate over the max = %d rows, next %q", len(got), next)
	}
}

func TestRoomRouteIsTheRoomFilter(t *testing.T) {
	f := newFixture(t)
	historyRows(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()
	var viaPath, viaQuery HistoryPage
	getJSON(t, srv, "/v1/history/rooms/0123456789ab?since=2h", &viaPath)
	getJSON(t, srv, "/v1/history/sessions?since=2h&room=0123456789ab", &viaQuery)
	if !reflect.DeepEqual(historyIDs(viaPath), historyIDs(viaQuery)) || len(viaPath.Rows) != 2 {
		t.Errorf("room route %v, room filter %v", historyIDs(viaPath), historyIDs(viaQuery))
	}
	// A key that matches nothing is an empty page, not a 404.
	var none HistoryPage
	getJSON(t, srv, "/v1/history/rooms/ffffffffffff?since=2h", &none)
	if len(none.Rows) != 0 || none.Total != 0 {
		t.Errorf("unknown room = %+v", none)
	}
}

func TestBroadcastHistoryFoldsSessionsPerBroadcast(t *testing.T) {
	f := newFixture(t)
	historyRows(t, f)
	srv := httptest.NewServer(f.api.Handler())
	defer srv.Close()

	var page BroadcastPage
	getJSON(t, srv, "/v1/history/broadcasts?since=2h", &page)
	byKey := map[string]BroadcastRow{}
	var keys []string
	for _, r := range page.Rows {
		byKey[r.BroadcastKey] = r
		keys = append(keys, r.BroadcastKey)
	}
	// The call participant's key is its room, never a broadcast row.
	if _, ok := byKey["0123456789ab"]; ok || len(page.Rows) != 3 || page.Total != 3 {
		t.Fatalf("broadcast rows = %v", keys)
	}
	// Most recently seen first by default.
	if want := []string{"cccccccccccc", "aaaaaaaaaaaa", "bbbbbbbbbbbb"}; !reflect.DeepEqual(keys, want) {
		t.Errorf("order = %v, want %v", keys, want)
	}
	a := byKey["aaaaaaaaaaaa"]
	start := f.now.Add(-time.Hour).UnixMilli()
	if a.Sessions != 2 || a.Viewers != 1 || a.Broadcaster != "h2" || a.AppVersion != "1.1" ||
		a.WorstVerdict != rules.SeverityBad || a.Findings != 2 ||
		a.FirstSeenMs != start || a.LastSeenMs != start+30*60_000 {
		t.Errorf("broadcast A = %+v", a)
	}
	// The room a camera face reported is carried to its broadcast's row.
	if b := byKey["bbbbbbbbbbbb"]; b.RoomKey != "0123456789ab" || b.Sessions != 2 || b.Broadcaster != "" {
		t.Errorf("broadcast B = %+v", b)
	}

	getJSON(t, srv, "/v1/history/broadcasts?since=2h&sort=severity", &page)
	if page.Rows[0].BroadcastKey != "aaaaaaaaaaaa" {
		t.Errorf("sort=severity leads with %s, want the bad broadcast", page.Rows[0].BroadcastKey)
	}
	getJSON(t, srv, "/v1/history/broadcasts?since=2h&appVersion=1.0", &page)
	keys = keys[:0]
	for _, r := range page.Rows {
		keys = append(keys, r.BroadcastKey)
	}
	sort.Strings(keys)
	if want := []string{"aaaaaaaaaaaa", "bbbbbbbbbbbb"}; !reflect.DeepEqual(keys, want) {
		t.Errorf("appVersion=1.0 = %v, want %v", keys, want)
	}
	getJSON(t, srv, "/v1/history/broadcasts?since=2h&broadcast=cccccccccccc", &page)
	if len(page.Rows) != 1 || page.Rows[0].BroadcastKey != "cccccccccccc" {
		t.Errorf("broadcast filter = %+v", page.Rows)
	}
	getJSON(t, srv, "/v1/history/broadcasts?since=2h&room=0123456789ab", &page)
	if len(page.Rows) != 1 || page.Rows[0].BroadcastKey != "bbbbbbbbbbbb" {
		t.Errorf("room filter = %+v", page.Rows)
	}
	getJSON(t, srv, "/v1/history/broadcasts?since=10m", &page)
	if len(page.Rows) != 1 || page.Rows[0].BroadcastKey != "cccccccccccc" {
		t.Errorf("since=10m = %+v", page.Rows)
	}
}
