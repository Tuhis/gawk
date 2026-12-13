package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/live"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/opsmetrics"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/readapi"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sqlengine"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/store"
)

func noEnv(string) string { return "" }

func envMap(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

const key64 = "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a"

// Without the fleet key the service could only reject everything or accept
// anything. Refusing to start is the only honest third option.
func TestRefusesToStartWithoutTheFleetKey(t *testing.T) {
	for _, args := range [][]string{
		{},
		{"-telemetry-key", ""},
		{"-telemetry-key", "tooshort"},
		{"-telemetry-key", "zz" + key64[2:]},
	} {
		if _, err := parseFlags(args, noEnv); err == nil {
			t.Errorf("parseFlags(%v) succeeded without a usable key", args)
		}
	}
}

func TestDefaults(t *testing.T) {
	c, err := parseFlags([]string{"-telemetry-key", key64}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	// The two listeners are separate by default: only ingest is ever routed
	// publicly (D1/D14).
	if c.ingestAddr == c.readAddr {
		t.Error("ingest and read share a listener; the read side must be separately exposable")
	}
	// 30 days, raised from 14 by owner decision (docs/36 UD15): a release cycle
	// must fit inside the raw window, or "compare this to one from before the
	// R30 change" degrades to rollup-only.
	if c.retentionDays != 30 {
		t.Errorf("retentionDays = %d, want 30", c.retentionDays)
	}
	if c.scrapeInterval != 5*time.Second {
		t.Errorf("scrapeInterval = %v, want 5s", c.scrapeInterval)
	}
	// UD18 reverses D11's posture: the console is ON by default. What decides
	// whether it can ANSWER is the build (§8 Q1) — a binary without
	// `-tags duckdb` has no engine and says so — so the flag being on does not
	// by itself expose a query surface on a fresh clone.
	if !c.enableSQL {
		t.Error("query-sql off by default; UD18 made the console default-on")
	}
	// No auth by default — cluster-internal is R9 D1's posture.
	if c.basicAuthUser != "" {
		t.Error("read listener has auth by default")
	}
	if !c.mcpEnabled {
		t.Error("MCP off by default; it is the item's primary read surface")
	}
	// The SQL engine's budget is stated, never DuckDB's defaults (BUGS.md
	// 2026-08-20), and the probe that notices a broken view is on.
	if c.sqlThreads != sqlengine.DefaultThreads {
		t.Errorf("sqlThreads = %d, want %d", c.sqlThreads, sqlengine.DefaultThreads)
	}
	if c.sqlSpillLimit != sqlengine.DefaultSpillLimit {
		t.Errorf("sqlSpillLimit = %d, want %d", c.sqlSpillLimit, sqlengine.DefaultSpillLimit)
	}
	if c.sqlProbeInterval != 5*time.Minute {
		t.Errorf("sqlProbeInterval = %v, want 5m", c.sqlProbeInterval)
	}
	// The metrics listener is its own: never the public ingest one, and never
	// the read one, which sits behind operator auth a scraper does not have.
	if c.metricsAddr == "" || c.metricsAddr == c.ingestAddr || c.metricsAddr == c.readAddr {
		t.Errorf("metricsAddr = %q; want a third listener", c.metricsAddr)
	}
}

func TestSQLBudgetFlagsAndEnv(t *testing.T) {
	env := func(k string) string {
		return map[string]string{
			"GAWK_TELEMETRY_KEY":                key64,
			"GAWK_TELEMETRY_SQL_MEMORY_LIMIT":   "768MiB",
			"GAWK_TELEMETRY_SQL_THREADS":        "3",
			"GAWK_TELEMETRY_SQL_SPILL_LIMIT":    "0",
			"GAWK_TELEMETRY_SQL_PROBE_INTERVAL": "0",
			"GAWK_TELEMETRY_METRICS_ADDR":       ":9999",
		}[k]
	}
	c, err := parseFlags(nil, env)
	if err != nil {
		t.Fatal(err)
	}
	if c.sqlMemoryLimit != 768<<20 || c.sqlThreads != 3 || c.sqlSpillLimit != 0 ||
		c.sqlProbeInterval != 0 || c.metricsAddr != ":9999" {
		t.Errorf("env not honoured: %+v", c)
	}
	c, err = parseFlags([]string{"-sql-memory-limit", "1GiB", "-sql-threads", "4"}, env)
	if err != nil {
		t.Fatal(err)
	}
	if c.sqlMemoryLimit != 1<<30 || c.sqlThreads != 4 {
		t.Errorf("flags did not win over env: mem=%d threads=%d", c.sqlMemoryLimit, c.sqlThreads)
	}
	// The chart's metrics.enabled=false renders "off": an empty env var would
	// fall back to the default and leave the listener up.
	c, err = parseFlags(nil, envMap(map[string]string{
		"GAWK_TELEMETRY_KEY": key64, "GAWK_TELEMETRY_METRICS_ADDR": "off",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if c.metricsAddr != "" {
		t.Errorf("metricsAddr = %q with \"off\"; want the listener disabled", c.metricsAddr)
	}
}

// A bad budget must stop the process, not reach DuckDB: there it would only
// log a warning and leave the console unavailable — silently rotting again.
func TestRejectsAnUnusableSQLBudget(t *testing.T) {
	for _, extra := range [][]string{
		{"-sql-memory-limit", "lots"},
		{"-sql-memory-limit", "0"},
		{"-sql-spill-limit", "-1"},
		{"-sql-threads", "0"},
		{"-sql-probe-interval", "soon"},
		{"-sql-probe-interval", "-1m"},
	} {
		args := append([]string{"-telemetry-key", key64}, extra...)
		if _, err := parseFlags(args, noEnv); err == nil {
			t.Errorf("parseFlags(%v) accepted an unusable value", extra)
		}
	}
}

type probeFake struct{}

func (probeFake) Query(string) (*sqlengine.Result, error) {
	return nil, errors.New("Binder Error: Contents of view were altered")
}

// The first round runs at startup, so the gauge exists (and a broken view is
// visible) within one scrape of a restart rather than one probe interval.
func TestProbeLoopPublishesARoundAtStartup(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "rollups"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "rollups", "date=2026-09-22.ndjson"), []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// In a bubble the clock stands still until every goroutine is blocked:
	// once probeLoop is waiting on its ticker, the hour-long interval has not
	// begun to elapse, so whatever is published came from the startup round.
	synctest.Test(t, func(t *testing.T) {
		m := opsmetrics.New("test", true)
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			probeLoop(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), probeFake{}, root, time.Hour, m)
			close(done)
		}()
		synctest.Wait()
		rec := httptest.NewRecorder()
		m.Handler().ServeHTTP(rec, httptest.NewRequest("GET", "/metrics", nil))
		if !strings.Contains(rec.Body.String(), `gawk_telemetry_sql_view_up{view="rollups"} 0`) {
			t.Errorf("no probe round published at startup:\n%s", rec.Body.String())
		}
		cancel()
		<-done
	})
}

func TestEnvFallbackAndFlagPrecedence(t *testing.T) {
	env := envMap(map[string]string{
		"GAWK_TELEMETRY_KEY":            key64,
		"GAWK_TELEMETRY_INGEST_ADDR":    ":9000",
		"GAWK_TELEMETRY_RETENTION_DAYS": "30",
		"GAWK_TELEMETRY_QUERY_SQL":      "true",
		"GAWK_TELEMETRY_RELAY_HEADLESS": "gawk-server-metrics-headless.gawk.svc",
	})
	c, err := parseFlags(nil, env)
	if err != nil {
		t.Fatal(err)
	}
	if c.ingestAddr != ":9000" || c.retentionDays != 30 || !c.enableSQL {
		t.Errorf("env not applied: %+v", c)
	}
	if !strings.Contains(c.relayTargetDescription(), "headless") {
		t.Errorf("relay target = %q, want the headless Service", c.relayTargetDescription())
	}

	c, err = parseFlags([]string{"-ingest-addr", ":7000"}, env)
	if err != nil {
		t.Fatal(err)
	}
	if c.ingestAddr != ":7000" {
		t.Errorf("ingestAddr = %q, want the flag to win over env", c.ingestAddr)
	}
}

func TestRejectsInvalidDurationsAndRetention(t *testing.T) {
	for _, args := range [][]string{
		{"-telemetry-key", key64, "-scrape-interval", "nonsense"},
		{"-telemetry-key", key64, "-scrape-interval", "0s"},
		{"-telemetry-key", key64, "-session-idle", "-1m"},
		{"-telemetry-key", key64, "-retention-days", "0"},
	} {
		if _, err := parseFlags(args, noEnv); err == nil {
			t.Errorf("parseFlags(%v) accepted an invalid value", args)
		}
	}
}

// With no relay configured the service still runs — client-only telemetry —
// and says so rather than pretending it has a relay view.
func TestNoRelayConfiguredIsAValidMode(t *testing.T) {
	c, err := parseFlags([]string{"-telemetry-key", key64}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(c.relayTargetDescription(), "client-only") {
		t.Errorf("relay target = %q, want it to name the client-only mode", c.relayTargetDescription())
	}
	addrs, err := c.resolver()(nil)
	if err != nil || len(addrs) != 0 {
		t.Errorf("resolver = %v / %v, want an empty target list", addrs, err)
	}
}

func TestStaticRelayAddrsOverrideTheHeadlessService(t *testing.T) {
	c, err := parseFlags([]string{
		"-telemetry-key", key64,
		"-relay-headless-service", "headless.svc",
		"-relay-addrs", "10.0.0.1:2112, 10.0.0.2:2112",
	}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	addrs, err := c.resolver()(nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(addrs) != 2 || addrs[0] != "10.0.0.1:2112" {
		t.Errorf("addrs = %v", addrs)
	}
}

// CORS is for the SPLIT-ORIGIN deployment only (D1). The same-origin default
// must add no cross-origin surface at all.
func TestCORSOriginsAreOptIn(t *testing.T) {
	c, err := parseFlags([]string{"-telemetry-key", key64}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.corsOrigins) != 0 {
		t.Errorf("corsOrigins = %v by default, want none", c.corsOrigins)
	}

	c, err = parseFlags([]string{
		"-telemetry-key", key64,
		"-cors-origin", "https://gawk.example, http://127.0.0.1:4173",
	}, noEnv)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.corsOrigins) != 2 || c.corsOrigins[0] != "https://gawk.example" {
		t.Errorf("corsOrigins = %v", c.corsOrigins)
	}
}

// A fixed housekeeping ticker would silently dominate any shorter
// -session-idle, making the knob appear to do nothing.
func TestSweepIntervalFollowsTheIdleTimeout(t *testing.T) {
	for idle, want := range map[time.Duration]time.Duration{
		2 * time.Second:  2 * time.Second,  // floor
		6 * time.Second:  2 * time.Second,  // floor
		40 * time.Second: 10 * time.Second, // idle/4
		2 * time.Minute:  30 * time.Second, // ceiling
		1 * time.Hour:    30 * time.Second, // ceiling
	} {
		if got := sweepInterval(idle); got != want {
			t.Errorf("sweepInterval(%v) = %v, want %v", idle, got, want)
		}
	}
}

// The routes must be registered WITHOUT a method. Go's ServeMux matches on
// method, so a "POST /v1/ingest" pattern 404s the CORS preflight — leaving the
// handler's own OPTIONS branch unreachable and every cross-origin POST blocked
// by the browser before it is ever sent.
//
// This is a MUX-level test on purpose: every handler-level test calls
// ServeHTTP directly and would pass with the bug present. It was found by the
// e2e pass, not by the unit suite.
func TestIngestRoutesAcceptPreflights(t *testing.T) {
	mux := http.NewServeMux()
	probe := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Reached-Handler", r.Method)
		w.WriteHeader(http.StatusNoContent)
	})
	// Mirrors the registration in run().
	mux.Handle("/api/telemetry/v1/ingest", probe)
	mux.Handle("/v1/ingest", probe)

	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, path := range []string{"/api/telemetry/v1/ingest", "/v1/ingest"} {
		for _, method := range []string{http.MethodOptions, http.MethodPost} {
			req, err := http.NewRequest(method, srv.URL+path, nil)
			if err != nil {
				t.Fatal(err)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if got := resp.Header.Get("X-Reached-Handler"); got != method {
				t.Errorf("%s %s did not reach the handler (status %d) — a method-scoped "+
					"route would block the CORS preflight", method, path, resp.StatusCode)
			}
		}
	}
}

// The wiring finding (review finding 1). `Projection.EndSession` existed, was
// unit-tested, and had no production caller: a viewer's row stayed on the
// dashboard forever after its session ended. The point of this test is that it
// goes through the REAL writer construction — the seam the projection's own
// tests could not reach, and the reason a green suite shipped a dead hook.
func TestFinalizingASessionRemovesItFromTheLiveView(t *testing.T) {
	st, err := store.New(store.Options{Root: t.TempDir()})
	if err != nil {
		t.Fatalf("store: %v", err)
	}
	defer st.Close()

	projection := live.New(nil)
	api, err := readapi.New(readapi.Options{Store: st, Live: projection})
	if err != nil {
		t.Fatalf("readapi: %v", err)
	}
	cfg := config{sessionIdle: time.Minute, scrapeInterval: 5 * time.Second}
	w := newWriter(st, slog.New(slog.DiscardHandler), cfg, api, projection)

	accepted := ingest.Accepted{
		SessionID: "1c1c1c1c1c1c1c1c1c1c1c1c", BroadcastKey: "1a2b3c4d5e6f", Role: "viewer",
		App:     ingest.AppInfo{Version: "0.33.2", Surface: "viewer", Browser: "Chrome 152", OS: "Windows"},
		Samples: []ingest.Sample{{TMs: 0, Stats: map[string]any{"receivedFps": 60.0}}},
	}
	if err := w.Accept(accepted); err != nil {
		t.Fatalf("accept: %v", err)
	}
	if n := countSessions(projection.Snapshot()); n != 1 {
		t.Fatalf("live sessions after one batch = %d, want 1", n)
	}

	// The clean end: a `final` batch. The idle sweep and shutdown converge on
	// the same finalize, so covering one covers the shape of all three.
	accepted.Seq, accepted.Final = 1, true
	if err := w.Accept(accepted); err != nil {
		t.Fatalf("final accept: %v", err)
	}
	if n := countSessions(projection.Snapshot()); n != 0 {
		t.Errorf("live sessions after finalize = %d; the row outlives the session it describes", n)
	}
}

func countSessions(snap live.Snapshot) int {
	n := 0
	for _, b := range snap.Live {
		n += len(b.Sessions)
	}
	return n
}

// The optional gate for exposing the fleet-wide read listener through an
// Ingress — which is exactly the configuration where a timing side channel on
// the comparison would matter, since everything behind it aggregates every
// broadcast on the fleet.
func TestBasicAuthAcceptsOnlyTheExactCredentials(t *testing.T) {
	h := basicAuth(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}), "ops", "s3cret")

	for _, tc := range []struct {
		name       string
		user, pass string
		creds      bool
		want       int
	}{
		{"correct", "ops", "s3cret", true, http.StatusOK},
		{"wrong password", "ops", "wrong", true, http.StatusUnauthorized},
		{"wrong user", "nope", "s3cret", true, http.StatusUnauthorized},
		{"both wrong", "nope", "wrong", true, http.StatusUnauthorized},
		{"prefix of the password", "ops", "s3cre", true, http.StatusUnauthorized},
		{"no credentials at all", "", "", false, http.StatusUnauthorized},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/live", nil)
			if tc.creds {
				req.SetBasicAuth(tc.user, tc.pass)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Errorf("status = %d, want %d", rec.Code, tc.want)
			}
			if tc.want == http.StatusUnauthorized && rec.Header().Get("WWW-Authenticate") == "" {
				t.Error("a 401 without WWW-Authenticate leaves a browser with no way to authenticate")
			}
		})
	}
}

// Crash recovery (review finding 3). A process that dies with sessions open
// leaves their `.ndjson` files behind; the next process gzipped them and wrote
// no rollup row at all, so once `retentionDays` pruned the raw partition the
// session had never existed — the opposite of D4's promise that the
// per-session summary is permanent. The sweep has the whole timeline in hand,
// and every stored line is self-describing, so it can roll one up.
func TestOrphanedSessionsFromACrashStillGetTheirRollup(t *testing.T) {
	dir := t.TempDir()
	ref := store.SessionRef{
		Date: "2026-07-26", BroadcastKey: "1a2b3c4d5e6f", SessionID: "2c2c2c2c2c2c2c2c2c2c2c2c",
	}

	// The dead process: a session with a real timeline on disk and no finalize.
	dead, err := store.New(store.Options{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	lines := [][]byte{
		[]byte(`{"kind":"meta","sessionId":"2c2c2c2c2c2c2c2c2c2c2c2c","broadcastKey":"1a2b3c4d5e6f","role":"viewer","app":{"version":"0.33.2","surface":"viewer","browser":"Chrome 152","os":"Windows"},"startedAtMs":1785715200000,"receivedAtMs":1785715200000}`),
		[]byte(`{"kind":"sample","sessionId":"2c2c2c2c2c2c2c2c2c2c2c2c","broadcastKey":"1a2b3c4d5e6f","role":"viewer","tMs":0,"stats":{"receivedFps":30},"receivedAtMs":1785715200000}`),
		[]byte(`{"kind":"sample","sessionId":"2c2c2c2c2c2c2c2c2c2c2c2c","broadcastKey":"1a2b3c4d5e6f","role":"viewer","tMs":2000,"stats":{"receivedFps":30},"receivedAtMs":1785715202000}`),
	}
	if err := dead.AppendSession(ref, lines); err != nil {
		t.Fatal(err)
	}
	if err := dead.Close(); err != nil {
		t.Fatal(err)
	}

	// The next process, wired exactly as run() wires it.
	st, err := store.New(store.Options{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	projection := live.New(nil)
	api, err := readapi.New(readapi.Options{Store: st, Live: projection})
	if err != nil {
		t.Fatal(err)
	}
	cfg := config{sessionIdle: time.Minute, scrapeInterval: 5 * time.Second}
	cfg.sessionIdle = 0
	if n, err := startupRecovery(st, slog.New(slog.DiscardHandler), cfg, api); err != nil || n != 1 {
		t.Fatalf("startup recovery finalized %d sessions (err %v), want 1", n, err)
	}

	rows, err := api.ListSessions(readapi.ListSessionsQuery{Since: time.UnixMilli(0)})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Fatalf("rollup rows = %d, want 1 — a session open at a crash left no permanent trace", len(rows))
	}
	if rows[0].SessionID != ref.SessionID || rows[0].Role != "viewer" {
		t.Errorf("row identity = %q/%q; identity must come from the records themselves",
			rows[0].SessionID, rows[0].Role)
	}

	// Running the sweep again must not write a second row for the same session
	// — the file is gzipped now, and duplicate rows corrupt every query over
	// the permanent artifact.
	if _, err := st.SweepOrphans(0); err != nil {
		t.Fatal(err)
	}
	rows, err = api.ListSessions(readapi.ListSessionsQuery{Since: time.UnixMilli(0)})
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 {
		t.Errorf("rollup rows after a second sweep = %d, want 1", len(rows))
	}
}
