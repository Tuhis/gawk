package relayscan

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// R100's three relay routes: the bearer token rides every call, the query is
// the contract's, and 404 and 409 come back typed.
func TestReportRoutes(t *testing.T) {
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		switch {
		case r.URL.Path == "/internal/admin/reports":
			_ = json.NewEncoder(w).Encode(adminapi.ReportsResponse{Schema: adminapi.SchemaReports, Pod: "p", Boot: "b",
				Reports: []adminapi.ReportRecord{{Seq: 3, Category: "spam"}}, More: true})
		case strings.HasSuffix(r.URL.Path, "/remove") && r.URL.Query().Get("epoch") == "9":
			w.WriteHeader(http.StatusConflict)
		case strings.HasSuffix(r.URL.Path, "/remove"):
			w.WriteHeader(http.StatusNoContent)
		case strings.Contains(r.URL.Path, "/participants/5"):
			w.WriteHeader(http.StatusNotFound)
		default:
			_ = json.NewEncoder(w).Encode(adminapi.RoomParticipantAddress{Schema: adminapi.SchemaRoomParticipantAddress,
				Code: "r7k3mx", Epoch: 3, ID: 4, RemoteIP: "203.0.113.9"})
		}
	}))
	defer srv.Close()
	s, err := New(Options{Resolve: StaticResolver(), Token: "tok"})
	if err != nil {
		t.Fatal(err)
	}
	addr := strings.TrimPrefix(srv.URL, "http://")
	ctx := context.Background()

	page, err := s.Reports(ctx, addr, 2, "b")
	if err != nil || len(page.Reports) != 1 || !page.More || page.Reports[0].Seq != 3 {
		t.Fatalf("Reports = %+v, %v", page, err)
	}
	got, err := s.ParticipantAddress(ctx, addr, "r7k3mx", 4, 3)
	if err != nil || got.RemoteIP != "203.0.113.9" {
		t.Fatalf("ParticipantAddress = %+v, %v", got, err)
	}
	if _, err := s.ParticipantAddress(ctx, addr, "r7k3mx", 5, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an unknown participant: %v, want ErrNotFound", err)
	}
	if err := s.RemoveParticipant(ctx, addr, "r7k3mx", 4, 3); err != nil {
		t.Fatalf("RemoveParticipant: %v", err)
	}
	if err := s.RemoveParticipant(ctx, addr, "r7k3mx", 4, 9); !errors.Is(err, ErrStaleEpoch) {
		t.Fatalf("a stale epoch: %v, want ErrStaleEpoch", err)
	}
	want := []string{
		"GET /internal/admin/reports?after=2&boot=b",
		"GET /internal/admin/rooms/r7k3mx/participants/4?epoch=3",
		"GET /internal/admin/rooms/r7k3mx/participants/5?epoch=3",
		"POST /internal/admin/rooms/r7k3mx/participants/4/remove?epoch=3",
		"POST /internal/admin/rooms/r7k3mx/participants/4/remove?epoch=9",
	}
	if strings.Join(seen, "\n") != strings.Join(want, "\n") {
		t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(seen, "\n"), strings.Join(want, "\n"))
	}
}
