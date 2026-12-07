package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/readapi"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/sessions"
)

const (
	callSession = "0c0102030405060708090a0b"
	callRoom    = "c0ffee000001"
)

// callSeededAPI is seededAPI plus one call session (R93).
func callSeededAPI(t *testing.T) *readapi.API {
	t.Helper()
	api, st := seededAPI(t)
	now := time.Date(2026, 7, 26, 12, 0, 0, 0, time.UTC)
	w := sessions.NewWriter(sessions.Options{
		Store: st, Now: func() time.Time { return now },
		Finalize: sessions.RollupFinalizer(st, nil, nil, func() time.Time { return now }),
	})
	if err := w.Accept(ingest.Accepted{
		SessionID: callSession, BroadcastKey: callRoom, RoomKey: callRoom, ChainID: "aaaaaaaaaaaa",
		Media: "call", Role: "participant", Final: true,
		App:         ingest.AppInfo{Version: "0.90.0", Surface: "participant", Browser: "Chrome 158", OS: "Windows"},
		StartedAtMs: now.UnixMilli(), ReceivedAt: now,
		Samples: []ingest.Sample{{TMs: 0, Stats: map[string]any{"voice": "mic", "heardMs": 1000.0, "concealedMs": 10.0}}},
	}); err != nil {
		t.Fatal(err)
	}
	return api
}

// docs/97 D12: list_calls mirrors GET /v1/history/calls — same data through
// both façades — and list_sessions rows carry media.
func TestListCallsMirrorsTheHTTPRoute(t *testing.T) {
	api := callSeededAPI(t)
	now := func() time.Time { return time.Date(2026, 7, 26, 12, 30, 0, 0, time.UTC) }
	s, err := New(Options{API: api, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	mcpSrv := httptest.NewServer(s)
	defer mcpSrv.Close()
	httpSrv := httptest.NewServer(api.Handler())
	defer httpSrv.Close()

	res := callTool(t, mcpSrv, "list_calls", map[string]any{"since": "2026-07-26T11:00:00Z", "limit": 5})
	viaMCP, _ := json.Marshal(res["structuredContent"])

	resp, err := http.Get(httpSrv.URL + "/v1/history/calls?since=2026-07-26T11:00:00Z&limit=5")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var httpBody any
	if err := json.NewDecoder(resp.Body).Decode(&httpBody); err != nil {
		t.Fatal(err)
	}
	viaHTTP, _ := json.Marshal(httpBody)
	if string(viaMCP) != string(viaHTTP) {
		t.Errorf("MCP and HTTP disagree:\n mcp: %s\nhttp: %s", viaMCP, viaHTTP)
	}
	var page readapi.CallsPage
	if err := json.Unmarshal(viaMCP, &page); err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 1 || page.Rows[0].RoomKey != callRoom || page.Rows[0].Participants != 1 {
		t.Errorf("rows = %+v", page.Rows)
	}
	// Summaries only (D10): no session list, no samples.
	if strings.Contains(string(viaMCP), callSession) || strings.Contains(string(viaMCP), "heardMs") {
		t.Errorf("list_calls leaked session detail: %s", viaMCP)
	}

	sess := callTool(t, mcpSrv, "list_sessions", map[string]any{"since": "2h"})
	b, _ := json.Marshal(sess["structuredContent"])
	if !strings.Contains(string(b), `"media":"call"`) {
		t.Errorf("list_sessions rows carry no media: %s", b)
	}
	// The stream row is unchanged: it carries no media key.
	if strings.Count(string(b), `"media"`) != 1 {
		t.Errorf("media appears on a stream row: %s", b)
	}
}

// The server's instructions point a model at the call tools.
func TestInstructionsMentionCalls(t *testing.T) {
	_, srv := newServer(t, false)
	res := rpc(t, srv, "initialize", map[string]any{"protocolVersion": ProtocolVersion}, 1).Result.(map[string]any)
	if !strings.Contains(res["instructions"].(string), "list_calls") {
		t.Errorf("instructions = %q", res["instructions"])
	}
}
