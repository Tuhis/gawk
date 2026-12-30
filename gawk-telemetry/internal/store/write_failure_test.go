//go:build linux

package store

import (
	"bytes"
	"errors"
	"os"
	"strings"
	"syscall"
	"testing"
)

// limitFileSize makes the kernel refuse to grow any file past n bytes, which
// is what a full data volume looks like to a write: the part that fits is
// written and the rest fails. The returned function lifts the limit.
func limitFileSize(t *testing.T, n uint64) (lift func()) {
	t.Helper()
	var old syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_FSIZE, &old); err != nil {
		t.Fatal(err)
	}
	lift = func() {
		if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &old); err != nil {
			t.Fatal(err)
		}
	}
	if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &syscall.Rlimit{Cur: n, Max: old.Max}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lift)
	return lift
}

// A volume that was full for a moment must cost a session the batch that did
// not fit and nothing else: the next batch is stored, and no half-written
// line is left for it to be glued to.
func TestAppendRecoversAfterAFailedWrite(t *testing.T) {
	s := newTestStore(t, nil)
	r := ref()
	if err := s.AppendSession(r, [][]byte{[]byte(`{"a":1}`)}); err != nil {
		t.Fatalf("AppendSession: %v", err)
	}

	lift := limitFileSize(t, 32)
	big := []byte(`{"big":"` + strings.Repeat("x", 100) + `"}`)
	if err := s.AppendSession(r, [][]byte{big}); !errors.Is(err, syscall.EFBIG) {
		t.Fatalf("append past the limit = %v, want EFBIG", err)
	}
	lift()

	if err := s.AppendSession(r, [][]byte{[]byte(`{"a":2}`)}); err != nil {
		t.Fatalf("the append after a failed one: %v", err)
	}
	got, err := os.ReadFile(s.sessionPath(r, false))
	if err != nil {
		t.Fatal(err)
	}
	if want := []byte("{\"a\":1}\n{\"a\":2}\n"); !bytes.Equal(got, want) {
		t.Errorf("file = %q, want %q", got, want)
	}
}
