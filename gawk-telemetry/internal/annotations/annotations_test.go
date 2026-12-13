package annotations

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	sid  = "0a0b0c0d0e0f101112131415"
	sid2 = "ffeeddccbbaa998877665544"
	bk   = "0123456789ab"
	bk2  = "ba9876543210"
)

// clock is a settable Now, so creation times are exact rather than "recent".
type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func newStore(t *testing.T) (*Store, *clock, string) {
	t.Helper()
	root := t.TempDir()
	c := &clock{t: time.Date(2026, 7, 26, 12, 0, 0, 0, time.UTC)}
	s, err := New(Options{Root: root, Now: c.now})
	if err != nil {
		t.Fatal(err)
	}
	return s, c, root
}

func mustAdd(t *testing.T, s *Store, a Annotation) Annotation {
	t.Helper()
	out, err := s.Add(a)
	if err != nil {
		t.Fatalf("Add(%+v): %v", a, err)
	}
	return out
}

func ids(as []Annotation) []string {
	out := make([]string, len(as))
	for i, a := range as {
		out[i] = a.ID
	}
	return out
}

func TestNewRequiresARoot(t *testing.T) {
	if _, err := New(Options{}); err == nil {
		t.Fatal("New without a Root succeeded")
	}
}

// The file lives beside rollups/, never under sessions/ or relay/, which are
// the trees Prune deletes.
func TestTheFileLivesInItsOwnSiblingDirectory(t *testing.T) {
	s, _, root := newStore(t)
	want := filepath.Join(root, "annotations", "annotations.ndjson")
	if s.Path() != want {
		t.Fatalf("Path() = %q, want %q", s.Path(), want)
	}
	if fi, err := os.Stat(filepath.Dir(want)); err != nil || !fi.IsDir() {
		t.Fatalf("New did not create the annotations directory: %v", err)
	}
	mustAdd(t, s, Annotation{SessionID: sid, Text: "note"})
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "annotations" {
		t.Fatalf("data root holds %v; an annotation must touch nothing else", entries)
	}
}

func TestNewFailsWhenTheDirectoryCannotBeCreated(t *testing.T) {
	root := t.TempDir()
	// A file where the directory must go.
	if err := os.WriteFile(filepath.Join(root, "annotations"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := New(Options{Root: root}); err == nil {
		t.Fatal("New succeeded with a file in the way of its directory")
	}
}

func TestAnEmptyStoreListsNothing(t *testing.T) {
	s, _, _ := newStore(t)
	got, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if got == nil || len(got) != 0 {
		t.Fatalf("empty store listed %#v, want an empty non-nil slice", got)
	}
}

func TestAddAssignsAnIDAndCreationTimeAndTrimsText(t *testing.T) {
	s, c, _ := newStore(t)
	got := mustAdd(t, s, Annotation{
		SessionID: sid, Text: "  switched to WiFi here \n", Author: "ops",
		// A caller cannot pre-set these: the store owns them.
		ID: "caller-chosen", CreatedAtMs: 1, Deleted: true,
	})
	if !idRe.MatchString(got.ID) {
		t.Errorf("assigned id %q is not 16 hex chars", got.ID)
	}
	if got.CreatedAtMs != c.now().UnixMilli() {
		t.Errorf("CreatedAtMs = %d, want the injected clock's %d", got.CreatedAtMs, c.now().UnixMilli())
	}
	if got.Text != "switched to WiFi here" {
		t.Errorf("Text = %q, want it trimmed", got.Text)
	}
	if got.Deleted {
		t.Error("a caller-supplied Deleted survived Add; a new note must be live")
	}
	listed, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0] != got {
		t.Fatalf("List = %+v, want exactly the saved %+v", listed, got)
	}
	second := mustAdd(t, s, Annotation{SessionID: sid, Text: "again"})
	if second.ID == got.ID {
		t.Error("two notes were assigned the same id")
	}
}

func TestAddRejectsInvalidAnnotations(t *testing.T) {
	cases := []struct {
		name string
		in   Annotation
	}{
		{"empty text", Annotation{SessionID: sid}},
		{"whitespace-only text", Annotation{SessionID: sid, Text: " \t\n "}},
		{"text over the bound", Annotation{SessionID: sid, Text: strings.Repeat("x", MaxTextBytes+1)}},
		{"author over the bound", Annotation{SessionID: sid, Text: "t", Author: strings.Repeat("a", MaxAuthorBytes+1)}},
		{"session id wrong length", Annotation{SessionID: "0a0b", Text: "t"}},
		{"session id upper case", Annotation{SessionID: strings.ToUpper(sid), Text: "t"}},
		{"session id path traversal", Annotation{SessionID: "../../../etc/passwdxxxxx", Text: "t"}},
		{"broadcast key wrong length", Annotation{BroadcastKey: "0123", Text: "t"}},
		{"broadcast key not hex", Annotation{BroadcastKey: "0123456789zz", Text: "t"}},
		{"pinned to nothing", Annotation{Text: "a note nobody will ever find"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, _, _ := newStore(t)
			out, err := s.Add(tc.in)
			if !errors.Is(err, ErrInvalid) {
				t.Fatalf("Add error = %v, want ErrInvalid", err)
			}
			if out != (Annotation{}) {
				t.Errorf("a rejected Add returned %+v", out)
			}
			// Nothing was written: a rejection must not leave a half record.
			if _, err := os.Stat(s.Path()); !os.IsNotExist(err) {
				t.Errorf("a rejected Add created the file (stat err %v)", err)
			}
		})
	}
}

func TestAddAcceptsTheExactBounds(t *testing.T) {
	s, _, _ := newStore(t)
	// Bounds are bytes, and inclusive. Leading/trailing spaces are trimmed
	// before the length check, so padding does not count against the bound.
	text := strings.Repeat("x", MaxTextBytes)
	got := mustAdd(t, s, Annotation{
		BroadcastKey: bk, Text: "  " + text + "  ", Author: strings.Repeat("a", MaxAuthorBytes),
	})
	if got.Text != text {
		t.Errorf("text of exactly MaxTextBytes was altered (len %d)", len(got.Text))
	}
	// Multi-byte text is counted in bytes, not runes.
	over := strings.Repeat("é", MaxTextBytes/2+1) // 2 bytes each
	if _, err := s.Add(Annotation{BroadcastKey: bk, Text: over}); !errors.Is(err, ErrInvalid) {
		t.Errorf("text of %d bytes (%d runes) was accepted", len(over), MaxTextBytes/2+1)
	}
}

func TestEachScopeAloneIsEnoughToPinANote(t *testing.T) {
	s, _, _ := newStore(t)
	for _, a := range []Annotation{
		{SessionID: sid, Text: "session"},
		{BroadcastKey: bk, Text: "broadcast"},
		{AtMs: 1_700_000_000_000, Text: "moment"},
	} {
		mustAdd(t, s, a)
	}
	got, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("listed %d, want 3", len(got))
	}
}

func TestDeleteAppendsATombstoneAndRewritesNothing(t *testing.T) {
	s, c, _ := newStore(t)
	a := mustAdd(t, s, Annotation{SessionID: sid, Text: "first"})
	b := mustAdd(t, s, Annotation{SessionID: sid, Text: "second"})
	before, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	c.advance(time.Minute)
	if err := s.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	// Append-only: every byte that was there is still there, in place.
	if !bytes.HasPrefix(after, before) {
		t.Fatalf("delete rewrote the file:\nbefore %s\nafter  %s", before, after)
	}
	var tomb Annotation
	if err := json.Unmarshal(bytes.TrimSpace(after[len(before):]), &tomb); err != nil {
		t.Fatalf("the appended record is not one JSON line: %v (%q)", err, after[len(before):])
	}
	if tomb.ID != a.ID || !tomb.Deleted || tomb.CreatedAtMs != c.now().UnixMilli() {
		t.Errorf("tombstone = %+v, want id %s, deleted, stamped at the delete", tomb, a.ID)
	}
	if tomb.Text != "" || tomb.SessionID != "" {
		t.Errorf("tombstone repeats the deleted note's content: %+v", tomb)
	}

	got, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != b.ID {
		t.Fatalf("after delete List = %v, want only %s", ids(got), b.ID)
	}
	for _, x := range got {
		if x.Deleted {
			t.Error("List returned a tombstone")
		}
	}
}

func TestDeleteDistinguishesGoneFromNeverThereFromMalformed(t *testing.T) {
	s, _, _ := newStore(t)
	// Never there — on an empty store (no file yet) and on a populated one.
	if err := s.Delete("0123456789abcdef"); !errors.Is(err, ErrNotFound) {
		t.Errorf("delete on an empty store = %v, want ErrNotFound", err)
	}
	a := mustAdd(t, s, Annotation{SessionID: sid, Text: "x"})
	if err := s.Delete("0123456789abcdef"); !errors.Is(err, ErrNotFound) {
		t.Errorf("delete of an unknown id = %v, want ErrNotFound", err)
	}
	if err := s.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	// Gone: a second delete is not a silent success.
	if err := s.Delete(a.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second delete = %v, want ErrNotFound", err)
	}
	// Malformed ids are rejected before the file is read.
	for _, bad := range []string{"", "xyz", "0123456789ABCDEF", "0123456789abcdef0", "../annotations"} {
		if err := s.Delete(bad); !errors.Is(err, ErrInvalid) {
			t.Errorf("Delete(%q) = %v, want ErrInvalid", bad, err)
		}
	}
}

func TestNotesSurviveReopen(t *testing.T) {
	s, c, root := newStore(t)
	keep := mustAdd(t, s, Annotation{SessionID: sid, Text: "keep", Author: "me", AtMs: 5})
	gone := mustAdd(t, s, Annotation{BroadcastKey: bk, Text: "gone"})
	if err := s.Delete(gone.ID); err != nil {
		t.Fatal(err)
	}

	reopened, err := New(Options{Root: root, Now: c.now})
	if err != nil {
		t.Fatal(err)
	}
	got, err := reopened.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0] != keep {
		t.Fatalf("after reopen List = %+v, want exactly %+v", got, keep)
	}
	// The tombstone is honoured by the new handle too.
	if err := reopened.Delete(gone.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("deleting a tombstoned id after reopen = %v, want ErrNotFound", err)
	}
	// And the new handle appends rather than truncating.
	mustAdd(t, reopened, Annotation{SessionID: sid, Text: "later"})
	got, err = s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("the first handle sees %d notes after the second appended, want 2", len(got))
	}
}

// A permanent artifact must stay readable past one bad record.
func TestACorruptLineDoesNotHideTheRest(t *testing.T) {
	s, _, _ := newStore(t)
	a := mustAdd(t, s, Annotation{SessionID: sid, Text: "before"})
	f, err := os.OpenFile(s.Path(), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	// A torn write, a record without an id, and blank lines.
	if _, err := f.WriteString("{\"id\":\"abc\n\n   \n{\"text\":\"no id\",\"sessionId\":\"" + sid + "\"}\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	b := mustAdd(t, s, Annotation{SessionID: sid, Text: "after"})

	got, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	gotIDs := map[string]bool{}
	for _, x := range got {
		gotIDs[x.ID] = true
	}
	if len(got) != 2 || !gotIDs[a.ID] || !gotIDs[b.ID] {
		t.Fatalf("List past a corrupt line = %v, want %s and %s", ids(got), a.ID, b.ID)
	}
	if err := s.Delete(b.ID); err != nil {
		t.Errorf("delete past a corrupt line: %v", err)
	}
}

func TestAnUnreadableFileIsAnErrorNotAnEmptyList(t *testing.T) {
	s, _, _ := newStore(t)
	// A directory where the file should be: reading it fails with something
	// other than not-exist, which must surface rather than read as "no notes".
	if err := os.Mkdir(s.Path(), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := s.List(Query{}); err == nil {
		t.Error("List over an unreadable file returned no error")
	}
	if err := s.Delete("0123456789abcdef"); err == nil || errors.Is(err, ErrNotFound) {
		t.Errorf("Delete over an unreadable file = %v, want a read error (not ErrNotFound)", err)
	}
	if _, err := s.Add(Annotation{SessionID: sid, Text: "x"}); err == nil {
		t.Error("Add over an unwritable file returned no error")
	}
}

func TestListFiltersByScope(t *testing.T) {
	s, c, _ := newStore(t)
	add := func(a Annotation) string {
		c.advance(time.Second)
		return mustAdd(t, s, a).ID
	}
	s1 := add(Annotation{SessionID: sid, Text: "s1"})
	s1b := add(Annotation{SessionID: sid, BroadcastKey: bk, Text: "s1 in b1"})
	s2 := add(Annotation{SessionID: sid2, BroadcastKey: bk2, Text: "s2 in b2"})
	b1 := add(Annotation{BroadcastKey: bk, Text: "b1"})
	moment := add(Annotation{AtMs: c.now().Add(time.Hour).UnixMilli(), Text: "moment only"})

	cases := []struct {
		name string
		q    Query
		want []string
	}{
		{"zero query returns everything", Query{}, []string{moment, b1, s2, s1b, s1}},
		{"session", Query{SessionID: sid}, []string{s1b, s1}},
		{"other session", Query{SessionID: sid2}, []string{s2}},
		{"broadcast", Query{BroadcastKey: bk}, []string{b1, s1b}},
		{"session AND broadcast", Query{SessionID: sid, BroadcastKey: bk}, []string{s1b}},
		{"mismatched session and broadcast", Query{SessionID: sid2, BroadcastKey: bk}, nil},
		{"unknown session", Query{SessionID: "000000000000000000000000"}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := s.List(tc.q)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Join(ids(got), ",") != strings.Join(tc.want, ",") {
				t.Errorf("List(%+v) = %v, want %v", tc.q, ids(got), tc.want)
			}
		})
	}
}

func TestListTimeRangeAppliesOnlyToTimePinnedNotes(t *testing.T) {
	s, _, _ := newStore(t)
	const at = int64(1_800_000_000_000)
	early := mustAdd(t, s, Annotation{SessionID: sid, AtMs: at - 10_000, Text: "early"}).ID
	mid := mustAdd(t, s, Annotation{SessionID: sid, AtMs: at, Text: "mid"}).ID
	late := mustAdd(t, s, Annotation{SessionID: sid, AtMs: at + 10_000, Text: "late"}).ID
	// Scope-pinned, no moment: about this session whatever the window.
	unpinned := mustAdd(t, s, Annotation{SessionID: sid, Text: "about the session"}).ID

	cases := []struct {
		name     string
		from, to int64
		want     []string
	}{
		{"inclusive bounds", at - 10_000, at + 10_000, []string{late, mid, early}},
		{"exact moment", at, at, []string{mid}},
		{"open-ended from", at, 0, []string{late, mid}},
		{"open-ended to", 0, at, []string{mid, early}},
		{"window covering nothing", at + 20_000, at + 30_000, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := s.List(Query{SessionID: sid, FromMs: tc.from, ToMs: tc.to})
			if err != nil {
				t.Fatal(err)
			}
			gotIDs := ids(got)
			// The unpinned note is always present, wherever it sorts.
			var timed []string
			sawUnpinned := false
			for _, id := range gotIDs {
				if id == unpinned {
					sawUnpinned = true
					continue
				}
				timed = append(timed, id)
			}
			if !sawUnpinned {
				t.Errorf("a scope-pinned note was filtered out by a time window: %v", gotIDs)
			}
			if strings.Join(timed, ",") != strings.Join(tc.want, ",") {
				t.Errorf("timed notes in [%d,%d] = %v, want %v", tc.from, tc.to, timed, tc.want)
			}
		})
	}
}

// Newest-pinned first: a time-pinned note sorts by its moment, an unpinned one
// by when it was written, and equal keys fall back to id so the order is
// stable across calls.
func TestListSortsNewestPinnedFirst(t *testing.T) {
	s, c, _ := newStore(t)
	created := c.now().UnixMilli()
	// Written at `created`, pinned well before it.
	old := mustAdd(t, s, Annotation{SessionID: sid, AtMs: created - 3_600_000, Text: "an hour ago"})
	// Written at `created`, pinned to nothing in time → sorts at `created`.
	unpinned := mustAdd(t, s, Annotation{SessionID: sid, Text: "no moment"})
	// Pinned in the future relative to when it was written.
	future := mustAdd(t, s, Annotation{SessionID: sid, AtMs: created + 60_000, Text: "later"})
	// Two at the same moment: tie broken by id.
	tieA := mustAdd(t, s, Annotation{SessionID: sid, AtMs: created - 60_000, Text: "tie"})
	tieB := mustAdd(t, s, Annotation{SessionID: sid, AtMs: created - 60_000, Text: "tie"})
	first, second := tieA.ID, tieB.ID
	if second < first {
		first, second = second, first
	}

	want := []string{future.ID, unpinned.ID, first, second, old.ID}
	for i := 0; i < 3; i++ {
		got, err := s.List(Query{})
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(ids(got), ",") != strings.Join(want, ",") {
			t.Fatalf("order = %v, want %v", ids(got), want)
		}
	}
}

// Every write is one whole line: concurrent adders must not interleave bytes,
// and every successful Add must be listed.
func TestConcurrentAddsAndDeletesLoseNothing(t *testing.T) {
	s, _, _ := newStore(t)
	const n = 64
	victims := make([]Annotation, n/2)
	for i := range victims {
		victims[i] = mustAdd(t, s, Annotation{SessionID: sid, Text: "victim"})
	}
	var wg sync.WaitGroup
	added := make(chan string, n)
	errs := make(chan error, 2*n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			a, err := s.Add(Annotation{BroadcastKey: bk, Text: strings.Repeat("y", 1000)})
			if err != nil {
				errs <- err
				return
			}
			added <- a.ID
		}()
	}
	for _, v := range victims {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			if err := s.Delete(id); err != nil {
				errs <- err
			}
		}(v.ID)
	}
	wg.Wait()
	close(added)
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	want := map[string]bool{}
	for id := range added {
		want[id] = true
	}
	got, err := s.List(Query{})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != n {
		t.Fatalf("listed %d notes after %d concurrent adds and %d deletes, want %d", len(got), n, len(victims), n)
	}
	for _, a := range got {
		if !want[a.ID] {
			t.Errorf("listed %s, which no concurrent Add returned (a victim survived?)", a.ID)
		}
	}
	// And the file is still n + 2*victims whole JSON lines.
	b, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if len(lines) != n+2*len(victims) {
		t.Errorf("file has %d lines, want %d", len(lines), n+2*len(victims))
	}
	for i, ln := range lines {
		if !json.Valid([]byte(ln)) {
			t.Fatalf("line %d is not valid JSON (interleaved write?): %.80q", i, ln)
		}
	}
}
