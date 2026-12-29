package ops

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
)

// R100 (docs/103 D8, D15): the report queue and the participant routes,
// behind the admin credential, and absent when their feature is off.

type fakeReports struct {
	boot  string
	after []uint64
	recs  []adminapi.ReportRecord
}

func (f *fakeReports) Boot() string { return f.boot }
func (f *fakeReports) After(boot string, seq uint64, _ int) ([]adminapi.ReportRecord, bool) {
	f.after = append(f.after, seq)
	if boot != f.boot {
		seq = 0
	}
	var out []adminapi.ReportRecord
	for _, r := range f.recs {
		if r.Seq > seq {
			out = append(out, r)
		}
	}
	return out, false
}

func reportHandler(t *testing.T, opts func(*AdminOptions)) http.Handler {
	t.Helper()
	r := hub.NewRegistry(discardLog, hub.Options{})
	o := &AdminOptions{Registry: r, Config: config.Config{AdminAPIToken: adminToken}, Pod: "pod-a",
		Auth: staticAuth(t, adminToken), Log: discardLog}
	if opts != nil {
		opts(o)
	}
	return Handler(r, nil, metrics.NewBaseRegistry("v"), discardLog, nil, o, nil)
}

func post(h http.Handler, path, bearer string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, nil)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	h.ServeHTTP(w, req)
	return w
}

func TestAdminReportsRoute(t *testing.T) {
	q := &fakeReports{boot: "b1", recs: []adminapi.ReportRecord{
		{Seq: 1, Category: "spam", TargetKind: "stream", BroadcastIDs: []string{"ABCDEF"}, ReporterAddr: "192.0.2.1"},
		{Seq: 2, Category: "other", TargetKind: "person", ParticipantID: 3},
	}}
	h := reportHandler(t, func(o *AdminOptions) { o.Reports = q })

	if w := get(h, "/internal/admin/reports", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("no credential = %d", w.Code)
	}
	w := get(h, "/internal/admin/reports?after=1&boot=b1", adminToken)
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache %q", w.Code, w.Header().Get("Cache-Control"))
	}
	var resp adminapi.ReportsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Schema != adminapi.SchemaReports || resp.Pod != "pod-a" || resp.Boot != "b1" || len(resp.Reports) != 1 || resp.Reports[0].Seq != 2 {
		t.Fatalf("response = %+v", resp)
	}
	if w := get(h, "/internal/admin/reports?after=x", adminToken); w.Code != http.StatusBadRequest {
		t.Fatalf("bad cursor = %d", w.Code)
	}

	// -reports off: the route does not exist.
	off := reportHandler(t, nil)
	if w := get(off, "/internal/admin/reports", adminToken); w.Code != http.StatusNotFound {
		t.Fatalf("without a queue = %d, want 404", w.Code)
	}
}

func TestAdminParticipantRoutes(t *testing.T) {
	var removed []uint16
	h := reportHandler(t, func(o *AdminOptions) {
		o.RoomParticipant = func(code string, epoch uint64, pid uint16) (adminapi.RoomParticipantAddress, error) {
			switch {
			case epoch != 7:
				return adminapi.RoomParticipantAddress{}, ErrParticipantStaleEpoch
			case pid != 3:
				return adminapi.RoomParticipantAddress{}, ErrParticipantNotFound
			}
			return adminapi.RoomParticipantAddress{Schema: adminapi.SchemaRoomParticipantAddress, Code: code, Epoch: epoch,
				ID: int(pid), RemoteIP: "192.0.2.9"}, nil
		}
		o.RoomRemove = func(_ string, epoch uint64, pid uint16) error {
			if epoch != 7 {
				return ErrParticipantStaleEpoch
			}
			removed = append(removed, pid)
			return nil
		}
	})
	w := get(h, "/internal/admin/rooms/abcdef/participants/3?epoch=7", adminToken)
	var got adminapi.RoomParticipantAddress
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.RemoteIP != "192.0.2.9" || got.Pod != "pod-a" {
		t.Fatalf("read = %d %s", w.Code, w.Body)
	}
	for path, want := range map[string]int{
		"/internal/admin/rooms/abcdef/participants/3?epoch=8": http.StatusConflict,
		"/internal/admin/rooms/abcdef/participants/4?epoch=7": http.StatusNotFound,
		"/internal/admin/rooms/abcdef/participants/0?epoch=7": http.StatusBadRequest,
		"/internal/admin/rooms/abcdef/participants/3":         http.StatusBadRequest,
	} {
		if w := get(h, path, adminToken); w.Code != want {
			t.Errorf("GET %s = %d, want %d", path, w.Code, want)
		}
	}
	if w := post(h, "/internal/admin/rooms/abcdef/participants/3/remove?epoch=7", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("remove without a credential = %d", w.Code)
	}
	if w := post(h, "/internal/admin/rooms/abcdef/participants/3/remove?epoch=8", adminToken); w.Code != http.StatusConflict {
		t.Fatalf("stale remove = %d", w.Code)
	}
	if w := post(h, "/internal/admin/rooms/abcdef/participants/3/remove?epoch=7", adminToken); w.Code != http.StatusNoContent || len(removed) != 1 {
		t.Fatalf("remove = %d, removed %v", w.Code, removed)
	}
	if w := get(h, "/internal/admin/rooms/abcdef/participants/3/remove?epoch=7", adminToken); w.Code != http.StatusMethodNotAllowed && w.Code != http.StatusNotFound {
		t.Fatalf("GET on remove = %d", w.Code)
	}
}
