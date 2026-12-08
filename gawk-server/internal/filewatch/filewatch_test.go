package filewatch

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// An edit that lands while a load is in progress must be picked up by the
// next poll. The three file sources each read the file and THEN recorded its
// mtime and size, so a write between the two was recorded as already loaded
// and stayed unread until the next edit: for the ban file, a ban appended
// during a reload was never enforced.
func TestAnEditDuringAReadIsSeenByTheNextPoll(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bans.json")
	if err := os.WriteFile(path, []byte("one"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := New(path)
	f.testHookAfterRead = func() {
		// A different size and a different mtime: nothing about the second
		// version looks like the first.
		if err := os.WriteFile(path, []byte("one,two"), 0o600); err != nil {
			t.Fatal(err)
		}
		later := time.Now().Add(time.Hour)
		if err := os.Chtimes(path, later, later); err != nil {
			t.Fatal(err)
		}
	}
	res := f.Read()
	f.testHookAfterRead = nil
	if res.State != Loaded || string(res.Data) != "one" {
		t.Fatalf("first read = %v %q", res.State, res.Data)
	}
	if !f.Changed() {
		t.Fatal("the edit that landed during the read is recorded as loaded; no poll will ever read it")
	}
	if res := f.Read(); string(res.Data) != "one,two" {
		t.Fatalf("second read = %q", res.Data)
	}
	if f.Changed() {
		t.Fatal("an unchanged file reads as changed")
	}
}

func TestStatesAreReportedOnce(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rooms.json")
	f := New(path)

	// Never there: absent once, then quiet.
	if res := f.Read(); res.State != Absent || !res.First {
		t.Fatalf("missing file = %+v", res)
	}
	if f.Changed() {
		t.Fatal("a still-absent file reads as changed")
	}
	if res := f.Read(); res.State != Absent || res.First {
		t.Fatalf("second read of a missing file = %+v, want Absent and not First", res)
	}

	// It appears.
	if err := os.WriteFile(path, []byte("[]"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !f.Changed() {
		t.Fatal("a file that appeared is not a change")
	}
	if res := f.Read(); res.State != Loaded || !res.First || string(res.Data) != "[]" {
		t.Fatalf("appeared file = %+v", res)
	}

	// Unreadable (a directory in its place): reported once, retried every tick.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	if res := f.Read(); res.State != Unreadable || !res.First || res.Err == nil {
		t.Fatalf("unreadable = %+v", res)
	}
	if !f.Changed() {
		t.Fatal("an unreadable file is not retried")
	}
	if res := f.Read(); res.State != Unreadable || res.First {
		t.Fatalf("second unreadable read = %+v, want not First", res)
	}

	// It vanishes: a change exactly once.
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if !f.Changed() {
		t.Fatal("a vanished file is not a change")
	}
	if res := f.Read(); res.State != Absent || !res.First {
		t.Fatalf("vanished = %+v", res)
	}
	if f.Changed() {
		t.Fatal("a vanished file keeps reading as changed")
	}
}
