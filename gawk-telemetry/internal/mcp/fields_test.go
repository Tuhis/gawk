package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
)

// get_session's `fields` is a comma list a model types by hand: stray commas
// are ignored rather than becoming an empty field name, the timeline carries
// exactly the named fields, and MCP and HTTP agree on the result.
func TestGetSessionFieldsNarrowTheTimelineOnBothSurfaces(t *testing.T) {
	api, _ := seededAPI(t)
	s, err := New(Options{API: api})
	if err != nil {
		t.Fatal(err)
	}
	mcpSrv := httptest.NewServer(s)
	defer mcpSrv.Close()
	httpSrv := httptest.NewServer(api.Handler())
	defer httpSrv.Close()

	const fields = ",receivedFps,,capToRenderMs,"
	res := callTool(t, mcpSrv, "get_session", map[string]any{"sessionId": testSession, "fields": fields, "points": 5.0})
	viaMCP, _ := json.Marshal(res["structuredContent"])

	var tl struct {
		Fields []string             `json:"fields"`
		Points []map[string]float64 `json:"points"`
	}
	if err := json.Unmarshal(viaMCP, &tl); err != nil {
		t.Fatal(err)
	}
	if want := []string{"receivedFps", "capToRenderMs"}; !reflect.DeepEqual(tl.Fields, want) {
		t.Errorf("fields = %q, want %q", tl.Fields, want)
	}
	if len(tl.Points) == 0 || len(tl.Points) > 5 {
		t.Fatalf("points = %d, want 1..5", len(tl.Points))
	}
	for _, p := range tl.Points {
		for k := range p {
			if k != "tMs" && k != "receivedFps" && k != "capToRenderMs" {
				t.Errorf("a point carries unrequested field %q", k)
			}
		}
		if p["receivedFps"] != 60 || p["capToRenderMs"] != 88 {
			t.Errorf("point = %v", p)
		}
	}

	resp, err := http.Get(httpSrv.URL + "/v1/sessions/" + testSession + "?points=5&fields=" + fields)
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
}

// Tools is the list tools/list advertises, so docs generated from it cannot
// drift from what a client sees.
func TestToolsIsWhatToolsListAdvertises(t *testing.T) {
	s, srv := newServer(t, false)
	r := rpc(t, srv, "tools/list", nil, 1)
	listed := r.Result.(map[string]any)["tools"].([]any)
	var names []string
	for _, tl := range listed {
		names = append(names, tl.(map[string]any)["name"].(string))
	}
	var want []string
	for _, tl := range s.Tools() {
		want = append(want, tl.Name)
	}
	if len(want) == 0 || !reflect.DeepEqual(names, want) {
		t.Errorf("tools/list = %v, Tools() = %v", names, want)
	}
}

func TestNewRequiresAnAPI(t *testing.T) {
	if _, err := New(Options{}); err == nil {
		t.Error("New without an API succeeded")
	}
}
