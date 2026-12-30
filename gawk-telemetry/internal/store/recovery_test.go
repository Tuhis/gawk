package store

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

// crashedStore leaves r's lines in a plain file with no open handle, the way a
// process that died mid-session does, and returns a fresh store over the same
// root whose clock is an hour later.
func crashedStore(t *testing.T, refs ...SessionRef) *Store {
	t.Helper()
	now := time.Now()
	s := newTestStore(t, func() time.Time { return now })
	for _, r := range refs {
		if err := s.AppendSession(r, [][]byte{[]byte(`{"a":1}`), []byte(`{"a":2}`)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Options{Root: s.Root(), Now: func() time.Time { return now.Add(time.Hour) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	return reopened
}

// The recovery hook sees an orphan's full timeline, under its layout-derived
// identity, BEFORE the file is compressed — the only chance a crashed session
// has of getting its permanent rollup row.
func TestSweepHandsEachOrphanToTheRecoveryHookBeforeGzipping(t *testing.T) {
	r := ref()
	s := crashedStore(t, r)
	type call struct {
		ref        SessionRef
		lines      []string
		plainExist bool
	}
	var calls []call
	s.SetOrphanHook(func(got SessionRef, lines [][]byte) {
		c := call{ref: got}
		for _, ln := range lines {
			c.lines = append(c.lines, string(ln))
		}
		_, err := os.Stat(s.sessionPath(got, false))
		c.plainExist = err == nil
		calls = append(calls, c)
	})
	n, err := s.SweepOrphans(time.Minute)
	if err != nil || n != 1 {
		t.Fatalf("SweepOrphans = %d, %v; want 1", n, err)
	}
	want := []call{{ref: r, lines: []string{`{"a":1}`, `{"a":2}`}, plainExist: true}}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("hook calls = %+v, want %+v", calls, want)
	}
	// A second sweep finds nothing: the hook fires once per orphan.
	if n, err := s.SweepOrphans(time.Minute); err != nil || n != 0 || len(calls) != 1 {
		t.Errorf("second sweep = %d, %v, hook calls %d; want 0, nil, 1", n, err, len(calls))
	}
}

// A file whose path is not a valid session identity is still compressed (it
// is plainly abandoned) but never handed to the hook as if it were a session.
func TestSweepDoesNotRecoverAFileOutsideTheLayout(t *testing.T) {
	s := crashedStore(t)
	strays := []string{
		filepath.Join(s.Root(), "sessions", "date=2026-07-26", "broadcast=1a2b3c4d5e6f", "not-a-session.ndjson"),
		filepath.Join(s.Root(), "sessions", "date=2026-07-26", "loose", "000102030405060708090a0b.ndjson"),
		filepath.Join(s.Root(), "sessions", "elsewhere", "broadcast=1a2b3c4d5e6f", "000102030405060708090a0b.ndjson"),
	}
	old := time.Now().Add(-2 * time.Hour)
	for _, p := range strays {
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("{}\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, old, old); err != nil {
			t.Fatal(err)
		}
	}
	hooked := 0
	s.SetOrphanHook(func(SessionRef, [][]byte) { hooked++ })
	n, err := s.SweepOrphans(time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if hooked != 0 {
		t.Errorf("the recovery hook ran %d times for files with no session identity", hooked)
	}
	if n != len(strays) {
		t.Errorf("swept %d, want %d", n, len(strays))
	}
}

// A sweep with no hook installed (the hook is optional) is a plain gzip pass.
func TestSweepWithoutAHookStillFinalizes(t *testing.T) {
	r := ref()
	s := crashedStore(t, r)
	s.SetOrphanHook(nil)
	if n, err := s.SweepOrphans(time.Minute); err != nil || n != 1 {
		t.Fatalf("SweepOrphans = %d, %v", n, err)
	}
	if _, err := os.Stat(s.sessionPath(r, true)); err != nil {
		t.Errorf("no archive after the sweep: %v", err)
	}
}

// R31 TH2's assertion rests on this counter: every session-file read counts,
// and a rejected identifier never reaches the disk so it does not.
func TestSessionReadsCountsEveryRead(t *testing.T) {
	s := newTestStore(t, nil)
	if got := s.SessionReads(); got != 0 {
		t.Fatalf("fresh store reports %d reads", got)
	}
	r := ref()
	if err := s.AppendSession(r, [][]byte{[]byte(`{}`)}); err != nil {
		t.Fatal(err)
	}
	if s.SessionReads() != 0 {
		t.Error("an append counted as a read")
	}
	for i := 0; i < 3; i++ {
		if _, err := s.ReadSession(r); err != nil {
			t.Fatal(err)
		}
	}
	missing := r
	missing.SessionID = "ffffffffffffffffffffffff"
	if _, err := s.ReadSession(missing); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ReadSession(missing) = %v, want ErrNotFound", err)
	}
	bad := r
	bad.SessionID = "../x"
	if _, err := s.ReadSession(bad); !errors.Is(err, ErrBadIdentifier) {
		t.Fatalf("ReadSession(bad) = %v", err)
	}
	if got := s.SessionReads(); got != 4 {
		t.Errorf("SessionReads = %d, want 4 (3 hits + 1 miss; the invalid id never reaches disk)", got)
	}
}

func TestDateListingsAreSortedAndIgnoreForeignEntries(t *testing.T) {
	s := newTestStore(t, nil)
	if d, err := s.RollupDates(); err != nil || len(d) != 0 {
		t.Errorf("empty store RollupDates = %v, %v", d, err)
	}
	if d, err := s.dates(sessionsDir); err != nil || len(d) != 0 {
		t.Errorf("empty store dates(sessions) = %v, %v", d, err)
	}
	for _, d := range []string{"2026-07-26", "2026-07-01", "2026-07-12"} {
		if err := s.AppendRollup(d, []byte(`{}`)); err != nil {
			t.Fatal(err)
		}
	}
	for _, d := range []string{"2026-07-20", "2026-07-02"} {
		r := ref()
		r.Date = d
		if err := s.AppendSession(r, [][]byte{[]byte(`{}`)}); err != nil {
			t.Fatal(err)
		}
	}
	// Things an operator (or a crash) might leave lying around.
	for _, p := range []string{
		filepath.Join("rollups", "notes.txt"),
		filepath.Join("rollups", "garbage.ndjson"),
		filepath.Join("sessions", "README"),
	} {
		if err := os.WriteFile(filepath.Join(s.Root(), p), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{filepath.Join("rollups", "2026-07-05.ndjson"), filepath.Join("sessions", "date=bogus")} {
		if err := os.MkdirAll(filepath.Join(s.Root(), p), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	rd, err := s.RollupDates()
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"2026-07-01", "2026-07-12", "2026-07-26"}; !reflect.DeepEqual(rd, want) {
		t.Errorf("RollupDates = %v, want %v", rd, want)
	}
	sd, err := s.dates(sessionsDir)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"2026-07-02", "2026-07-20"}; !reflect.DeepEqual(sd, want) {
		t.Errorf("dates(sessions) = %v, want %v", sd, want)
	}
}

// A tree an operator removed out from under the service reads as empty, not
// as an error: the read paths must not fail because nothing was ever written.
func TestMissingTreesReadAsEmpty(t *testing.T) {
	s := newTestStore(t, nil)
	for _, d := range []string{"rollups", "sessions", "relay"} {
		if err := os.RemoveAll(filepath.Join(s.Root(), d)); err != nil {
			t.Fatal(err)
		}
	}
	if d, err := s.RollupDates(); err != nil || d != nil {
		t.Errorf("RollupDates = %v, %v", d, err)
	}
	if d, err := s.dates(sessionsDir); err != nil || d != nil {
		t.Errorf("dates(sessions) = %v, %v", d, err)
	}
	if l, err := s.ReadRollups(time.Time{}); err != nil || l != nil {
		t.Errorf("ReadRollups = %v, %v", l, err)
	}
	if l, err := s.ReadRelay("2026-07-26"); err != nil || l != nil {
		t.Errorf("ReadRelay = %v, %v", l, err)
	}
	if n, err := s.Prune(time.Now()); err != nil || n != 0 {
		t.Errorf("Prune = %d, %v", n, err)
	}
	if _, err := s.FindSession(ref().SessionID); !errors.Is(err, ErrNotFound) {
		t.Errorf("FindSession = %v, want ErrNotFound", err)
	}
	// And a write recreates what it needs.
	if err := s.AppendRollup("2026-07-26", []byte(`{}`)); err != nil {
		t.Errorf("AppendRollup into a removed tree: %v", err)
	}
}

// Prune deletes date partitions only — nothing else under sessions/ or relay/.
func TestPruneLeavesNonPartitionEntriesAlone(t *testing.T) {
	s := newTestStore(t, nil)
	keep := filepath.Join(s.Root(), "sessions", "lost+found")
	if err := os.MkdirAll(keep, 0o755); err != nil {
		t.Fatal(err)
	}
	if n, err := s.Prune(time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC)); err != nil || n != 0 {
		t.Fatalf("Prune = %d, %v; want 0", n, err)
	}
	if _, err := os.Stat(keep); err != nil {
		t.Errorf("Prune removed a non-partition directory: %v", err)
	}
}

func TestWritesAfterCloseFailAndEmptyAppendsWriteNothing(t *testing.T) {
	s := newTestStore(t, nil)
	r := ref()
	if err := s.AppendSession(r, nil); err != nil {
		t.Fatalf("empty append: %v", err)
	}
	if _, err := s.ReadSession(r); !errors.Is(err, ErrNotFound) {
		t.Errorf("an empty append created a session: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := s.AppendSession(r, [][]byte{[]byte(`{}`)}); err == nil {
		t.Error("append after Close succeeded")
	}
	if err := s.AppendRollup("2026-07-26", []byte(`{}`)); err == nil {
		t.Error("rollup append after Close succeeded")
	}
}

func TestDateIdentifiersAreValidatedOnEveryEntryPoint(t *testing.T) {
	s := newTestStore(t, nil)
	for _, d := range []string{"../x", "2026-7-1", "", "2026-07-26/../.."} {
		if err := s.AppendRollup(d, []byte(`{}`)); !errors.Is(err, ErrBadIdentifier) {
			t.Errorf("AppendRollup(%q) = %v", d, err)
		}
		if err := s.AppendRelay(d, "pod-a", [][]byte{[]byte(`{}`)}); !errors.Is(err, ErrBadIdentifier) {
			t.Errorf("AppendRelay(%q) = %v", d, err)
		}
		if _, err := s.ReadRelay(d); !errors.Is(err, ErrBadIdentifier) {
			t.Errorf("ReadRelay(%q) = %v", d, err)
		}
	}
	bad := ref()
	bad.BroadcastKey = "../../x"
	if err := s.FinalizeSession(bad); !errors.Is(err, ErrBadIdentifier) {
		t.Errorf("FinalizeSession(bad) = %v", err)
	}
	// Finalizing a session that never wrote anything is not an error.
	if err := s.FinalizeSession(ref()); err != nil {
		t.Errorf("FinalizeSession(no file) = %v", err)
	}
}

func TestNewRequiresARoot(t *testing.T) {
	if _, err := New(Options{}); err == nil {
		t.Error("New without a Root succeeded")
	}
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "sessions"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := New(Options{Root: root}); err == nil {
		t.Error("New succeeded with a file where sessions/ must go")
	}
}
