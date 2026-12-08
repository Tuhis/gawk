// Package roomsrc feeds static room definitions into the room registry
// (R42, docs/44 §4.3 "non-cluster mode"): a JSON file of rooms.FileRoom
// entries, reloaded on change and on SIGHUP. It is the -rooms-file lane;
// the Kubernetes lane (Room CRs, RM3) lives in internal/roomcluster.
//
// Same posture as internal/moderationsrc's file source, for the same
// reasons: mtime polling rather than fsnotify (no new dependency), a
// missing file means "no static rooms" (and ends any it previously
// defined), an unreadable or malformed file keeps the previous set.
package roomsrc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/filewatch"
	"github.com/Tuhis/gawk/gawk-server/rooms"
)

const defaultPoll = time.Second

// Options configures StartFile.
type Options struct {
	Registry Sink
	Log      *slog.Logger
	// PollInterval is a test seam; zero means one second.
	PollInterval time.Duration
}

// Sink is the registry surface the file source drives.
type Sink interface {
	ReplaceStatic(defs []rooms.FileRoom)
}

type fileSource struct {
	file *filewatch.File
	sink Sink
	log  *slog.Logger
}

// StartFile loads path synchronously, then keeps it in sync until ctx ends.
// A missing file is not fatal.
func StartFile(ctx context.Context, path string, opts Options) error {
	if opts.Registry == nil {
		return errors.New("roomsrc: Registry is required")
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	poll := opts.PollInterval
	if poll <= 0 {
		poll = defaultPoll
	}
	f := &fileSource{file: filewatch.New(path), sink: opts.Registry, log: opts.Log}
	f.reload("startup")
	f.file.Run(ctx, poll, f.reload)
	opts.Log.Info("rooms file source started", "path", path, "poll_interval", poll)
	return nil
}

func (f *fileSource) reload(why string) {
	path := f.file.Path()
	res := f.file.Read()
	switch res.State {
	case filewatch.Unreadable:
		if res.First {
			f.log.Warn("rooms file unreadable: keeping the previous static rooms", "path", path, "reason", why, "err", res.Err)
		}
		return
	case filewatch.Absent:
		f.log.Warn("rooms file absent: no static rooms", "path", path, "reason", why)
		f.sink.ReplaceStatic(nil)
		return
	}
	var defs []rooms.FileRoom
	if err := json.Unmarshal(res.Data, &defs); err != nil {
		f.log.Warn("rooms file is not a JSON array of rooms: keeping the previous static rooms", "path", path, "reason", why, "err", err)
		return
	}
	valid := defs[:0]
	for _, d := range defs {
		if _, err := rooms.NormalizeCode(d.Code); err != nil {
			f.log.Warn("rooms file entry skipped", "path", path, "err", fmt.Errorf("code: %w", err))
			continue
		}
		valid = append(valid, d)
	}
	f.sink.ReplaceStatic(valid)
	f.log.Info("rooms file loaded", "path", path, "reason", why, "rooms", len(valid), "skipped", len(defs)-len(valid))
}
