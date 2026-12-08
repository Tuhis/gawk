// Package filewatch is the relay's one watch-a-mounted-file mechanism for
// its file-backed sources (bans, static rooms, PoPs): a stat poll plus
// SIGHUP, the posture internal/tlsutil's certificate reloader set. There is
// no fsnotify dependency by decision (docs/42 §4.14's deviation note).
//
// A source owns what a file MEANS (its format, and whether a missing or
// malformed one clears or keeps the previous set); this package owns only
// when to read it again, which had been written out three times and was
// wrong the same way in each.
package filewatch

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// DefaultPoll is the poll interval every file source uses.
const DefaultPoll = time.Second

// State is what one Read found.
type State int

const (
	// Loaded: the file was read; Data holds its bytes.
	Loaded State = iota
	// Absent: there is no file.
	Absent
	// Unreadable: there is a file and it could not be read (a chmod slip, a
	// secret-mount rotation window). Not a deletion.
	Unreadable
)

// Result is one Read.
type Result struct {
	State State
	Data  []byte
	// First reports that this Read entered State: the previous one found
	// something else. Sources warn on it, so a condition a poll retries every
	// tick is reported once.
	First bool
	// Err is the read error when State is not Loaded.
	Err error
}

// File tracks one path. It is not safe for concurrent use: one goroutine
// (Run's) owns it after the caller's first Read.
type File struct {
	path string

	lastMod    time.Time
	lastSize   int64
	loaded     bool
	missing    bool
	unreadable bool

	// testHookAfterRead runs between the read and the bookkeeping, so a test
	// can land a write there. Nil in production.
	testHookAfterRead func()
}

// New returns a File for path. Nothing is read until Read.
func New(path string) *File { return &File{path: path} }

// Path is the watched path.
func (f *File) Path() string { return f.path }

// Changed reports whether the file should be read again: its mtime or size
// moved since the last Read, it appeared or vanished, or the last Read
// could not read it (retried every tick, so it is adopted the moment it can
// be). A file that is still absent, or was never there, stays quiet.
func (f *File) Changed() bool {
	fi, err := os.Stat(f.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return !f.missing
		}
		return !f.unreadable
	}
	return f.missing || f.unreadable || !f.loaded || !fi.ModTime().Equal(f.lastMod) || fi.Size() != f.lastSize
}

// Read reads the file and records what Changed compares against.
func (f *File) Read() Result {
	// Stat first: a write landing after it leaves an older mtime on record
	// than the file has, so the next poll reads again. The other order
	// records the newer file as loaded while holding the older bytes.
	fi, statErr := os.Stat(f.path)
	data, err := os.ReadFile(f.path)
	if f.testHookAfterRead != nil {
		f.testHookAfterRead()
	}
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			res := Result{State: Absent, First: !f.missing, Err: err}
			f.missing, f.unreadable, f.loaded = true, false, false
			f.lastMod, f.lastSize = time.Time{}, -1
			return res
		}
		res := Result{State: Unreadable, First: !f.unreadable, Err: err}
		f.unreadable = true
		return res
	}
	res := Result{State: Loaded, Data: data, First: !f.loaded}
	f.missing, f.unreadable, f.loaded = false, false, true
	if statErr == nil {
		f.lastMod, f.lastSize = fi.ModTime(), fi.Size()
	}
	return res
}

// Run calls reload("file changed") whenever a poll finds Changed, and
// reload("sighup") on SIGHUP, until ctx ends. poll <= 0 means DefaultPoll.
// The caller has done its own first, synchronous load.
func (f *File) Run(ctx context.Context, poll time.Duration, reload func(why string)) {
	if poll <= 0 {
		poll = DefaultPoll
	}
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	go func() {
		defer signal.Stop(hup)
		ticker := time.NewTicker(poll)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-hup:
				reload("sighup")
			case <-ticker.C:
				if f.Changed() {
					reload("file changed")
				}
			}
		}
	}()
}
