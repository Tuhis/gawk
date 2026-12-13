package readapi

// TH8's HTTP surface: the one write path's status mapping (docs/36 UD16).

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/annotations"
)

// annotationServer serves an API whose annotation store is built over the
// fixture's own data root and clock (nil storeFor: no store at all).
func annotationServer(t *testing.T, storeFor func(*fixture) AnnotationStore) (*fixture, *httptest.Server) {
	t.Helper()
	f := newFixture(t)
	var notes AnnotationStore
	if storeFor != nil {
		notes = storeFor(f)
	}
	api, err := New(Options{Store: f.store, Now: func() time.Time { return f.now }, Annotations: notes})
	if err != nil {
		t.Fatal(err)
	}
	f.api = api
	srv := httptest.NewServer(api.Handler())
	t.Cleanup(srv.Close)
	return f, srv
}

func realNotes(t *testing.T, f *fixture) *annotations.Store {
	t.Helper()
	notes, err := annotations.New(annotations.Options{Root: f.store.Root(), Now: func() time.Time { return f.now }})
	if err != nil {
		t.Fatal(err)
	}
	return notes
}

func do(t *testing.T, method, url, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, string(b)
}

// A deployment without a store answers 501 on the write path, and an empty
// list (not null, not an error) on the read path, so a chart's marker layer has
// nothing to special-case.
func TestAnnotationsWithoutAStoreAreNotImplemented(t *testing.T) {
	f, srv := annotationServer(t, nil)
	if f.api.AnnotationsEnabled() || f.api.Meta().Annotations {
		t.Error("an API with no store claims annotations are enabled")
	}
	if code, _ := do(t, http.MethodPost, srv.URL+"/v1/annotations", `{"sessionId":"0c0000000000000000000001","text":"x"}`); code != http.StatusNotImplemented {
		t.Errorf("POST without a store = %d, want 501", code)
	}
	if code, _ := do(t, http.MethodDelete, srv.URL+"/v1/annotations/0123456789abcdef", ""); code != http.StatusNotImplemented {
		t.Errorf("DELETE without a store = %d, want 501", code)
	}
	code, body := do(t, http.MethodGet, srv.URL+"/v1/annotations", "")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Errorf("GET without a store = %d %q, want 200 []", code, body)
	}
}

func TestAnnotationCRUDOverHTTP(t *testing.T) {
	var notes *annotations.Store
	f, srv := annotationServer(t, func(f *fixture) AnnotationStore { notes = realNotes(t, f); return notes })
	if !f.api.AnnotationsEnabled() || !f.api.Meta().Annotations {
		t.Error("an API with a store does not report annotations as enabled")
	}
	sid := "0c0000000000000000000001"

	code, body := do(t, http.MethodPost, srv.URL+"/v1/annotations",
		`{"sessionId":"`+sid+`","atMs":1000,"text":"  switched to WiFi here  ","author":"ops"}`)
	if code != http.StatusOK {
		t.Fatalf("create = %d %q, want 200", code, body)
	}
	var created annotations.Annotation
	if err := json.Unmarshal([]byte(body), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.Text != "switched to WiFi here" || created.SessionID != sid || created.Author != "ops" {
		t.Fatalf("created = %+v", created)
	}
	if created.CreatedAtMs != f.now.UnixMilli() {
		t.Errorf("createdAtMs = %d, want the store's clock %d", created.CreatedAtMs, f.now.UnixMilli())
	}
	other, err := notes.Add(annotations.Annotation{BroadcastKey: bkey, AtMs: 5000, Text: "elsewhere"})
	if err != nil {
		t.Fatal(err)
	}

	list := func(query string) []annotations.Annotation {
		t.Helper()
		code, body := do(t, http.MethodGet, srv.URL+"/v1/annotations"+query, "")
		if code != http.StatusOK {
			t.Fatalf("list%s = %d %q", query, code, body)
		}
		var out []annotations.Annotation
		if err := json.Unmarshal([]byte(body), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got := list(""); len(got) != 2 {
		t.Errorf("unfiltered list = %d notes, want 2", len(got))
	}
	if got := list("?session=" + sid); len(got) != 1 || got[0].ID != created.ID {
		t.Errorf("?session= = %+v, want only the created note", got)
	}
	if got := list("?broadcast=" + bkey); len(got) != 1 || got[0].ID != other.ID {
		t.Errorf("?broadcast= = %+v, want only %s", got, other.ID)
	}
	if got := list("?from=2000&to=6000"); len(got) != 1 || got[0].ID != other.ID {
		t.Errorf("?from=2000&to=6000 = %+v, want only the note at 5000", got)
	}
	if got := list("?from=0&to=1500"); len(got) != 1 || got[0].ID != created.ID {
		t.Errorf("?to=1500 = %+v, want only the note at 1000", got)
	}

	if code, _ := do(t, http.MethodDelete, srv.URL+"/v1/annotations/"+created.ID, ""); code != http.StatusNoContent {
		t.Errorf("delete = %d, want 204", code)
	}
	if code, _ := do(t, http.MethodDelete, srv.URL+"/v1/annotations/"+created.ID, ""); code != http.StatusNotFound {
		t.Errorf("second delete = %d, want 404: 'gone' and 'never there' both read as not found", code)
	}
	if code, _ := do(t, http.MethodDelete, srv.URL+"/v1/annotations/not-an-id", ""); code != http.StatusBadRequest {
		t.Errorf("delete of a malformed id = %d, want 400", code)
	}
	if got := list(""); len(got) != 1 || got[0].ID != other.ID {
		t.Errorf("after delete list = %+v, want only %s", got, other.ID)
	}
}

func TestAnnotationCreateRejectsBadInputWith400(t *testing.T) {
	var notes *annotations.Store
	_, srv := annotationServer(t, func(f *fixture) AnnotationStore { notes = realNotes(t, f); return notes })
	for name, body := range map[string]string{
		"not json":          `{"text":`,
		"wrong type":        `{"text":42}`,
		"pinned to nothing": `{"text":"floating"}`,
		"empty text":        `{"sessionId":"0c0000000000000000000001","text":"  "}`,
		"bad session id":    `{"sessionId":"ZZ","text":"x"}`,
		// A valid note padded past the 64 KiB body bound with a field the
		// decoder ignores: only the bound can turn this into a 400.
		"oversized body": `{"sessionId":"0c0000000000000000000001","text":"x","pad":"` + strings.Repeat("x", 70<<10) + `"}`,
	} {
		t.Run(name, func(t *testing.T) {
			code, _ := do(t, http.MethodPost, srv.URL+"/v1/annotations", body)
			if code != http.StatusBadRequest {
				t.Errorf("POST %s = %d, want 400", name, code)
			}
		})
	}
	got, err := notes.List(annotations.Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Errorf("rejected creates stored %d notes", len(got))
	}
}

// failingNotes is a store whose every operation fails with something that is
// neither ErrInvalid nor ErrNotFound — a full disk, a read error.
type failingNotes struct{ err error }

func (f failingNotes) Add(annotations.Annotation) (annotations.Annotation, error) {
	return annotations.Annotation{}, f.err
}
func (f failingNotes) Delete(string) error { return f.err }
func (f failingNotes) List(annotations.Query) ([]annotations.Annotation, error) {
	return nil, f.err
}

// A storage failure is a 500, never a 400 or 404: the operator must not be told
// their note was malformed, or already gone, when the disk is what failed.
func TestAnnotationStorageFailuresAre500(t *testing.T) {
	_, srv := annotationServer(t, func(*fixture) AnnotationStore { return failingNotes{err: errors.New("disk full")} })
	if code, _ := do(t, http.MethodPost, srv.URL+"/v1/annotations", `{"sessionId":"0c0000000000000000000001","text":"x"}`); code != http.StatusInternalServerError {
		t.Errorf("create on a failing store = %d, want 500", code)
	}
	if code, _ := do(t, http.MethodDelete, srv.URL+"/v1/annotations/0123456789abcdef", ""); code != http.StatusInternalServerError {
		t.Errorf("delete on a failing store = %d, want 500", code)
	}
	if code, _ := do(t, http.MethodGet, srv.URL+"/v1/annotations", ""); code != http.StatusInternalServerError {
		t.Errorf("list on a failing store = %d, want 500", code)
	}
}

// nilListNotes returns a nil slice, which a fake (or a future store) may do;
// the API still answers [] rather than null.
type nilListNotes struct{ failingNotes }

func (nilListNotes) List(annotations.Query) ([]annotations.Annotation, error) { return nil, nil }

func TestAnnotationListIsNeverNull(t *testing.T) {
	_, srv := annotationServer(t, func(*fixture) AnnotationStore { return nilListNotes{} })
	code, body := do(t, http.MethodGet, srv.URL+"/v1/annotations", "")
	if code != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Errorf("list of a store returning nil = %d %q, want 200 []", code, body)
	}
}
