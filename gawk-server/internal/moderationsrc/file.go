package moderationsrc

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/Tuhis/gawk/gawk-server/internal/filewatch"
	"github.com/Tuhis/gawk/gawk-server/moderation"
)

// fileSource reloads a JSON array of moderation.Records (docs/42 §4.14).
//
// DEVIATION from docs/42, deliberate: the doc says "fsnotify + SIGHUP".
// gawk-server has no fsnotify dependency and the repository's existing
// watch-a-mounted-file mechanism — internal/tlsutil/reload.go, which picks up
// cert-manager renewals — polls mtime instead (internal/filewatch). Following that keeps the relay
// image's dependency set unchanged for a dev-lane feature, and a ban file is
// edited by hand, not by a hot loop. SIGHUP is implemented as specified and
// is the instant path when a second of latency is a second too many.
type fileSource struct {
	file *filewatch.File
	sink Sink
	log  *slog.Logger
}

func startFile(ctx context.Context, path string, opts Options) error {
	poll := opts.PollInterval
	if poll <= 0 {
		poll = filewatch.DefaultPoll
	}
	f := &fileSource{file: filewatch.New(path), sink: Sink{Set: opts.Set, OnAdded: opts.OnBanAdded}, log: opts.Log}

	// Load once synchronously so a relay is enforcing before it accepts its
	// first publish. A missing file is not fatal — it is simply "no bans yet"
	// and the poller adopts it the moment it appears — but it is logged,
	// because an operator who pointed at the wrong path deserves to see it.
	f.reload("startup")
	f.file.Run(ctx, poll, f.reload)

	opts.Log.Info("moderation file source started", "path", path, "poll_interval", poll)
	return nil
}

func (f *fileSource) reload(why string) {
	path := f.file.Path()
	res := f.file.Read()
	switch res.State {
	case filewatch.Unreadable:
		// NOT a deletion: a chmod slip, a secret-mount rotation window,
		// an NFS/overlay blip. That is the same mistake class as the
		// malformed-JSON edit below and gets the same answer — keep
		// enforcing the last good list and retry — rather than lifting
		// every ban until someone notices the file is unreadable.
		// Warned once, because the poll retries on every tick.
		if res.First {
			f.log.Warn("moderation ban file unreadable: keeping the previous ban set",
				"path", path, "reason", why, "err", res.Err)
		}
		return
	case filewatch.Absent:
		f.log.Warn("moderation ban file absent: enforcing an empty ban set",
			"path", path, "reason", why)
		f.sink.Set.Replace(nil)
		return
	}

	var records []moderation.Record
	if err := json.Unmarshal(res.Data, &records); err != nil {
		// Keep enforcing the last good list: a fat-fingered edit must not
		// silently un-ban everyone.
		f.log.Warn("moderation ban file is not a JSON array of records: keeping the previous ban set",
			"path", path, "reason", why, "err", err)
		return
	}

	valid := make([]moderation.Record, 0, len(records))
	for _, r := range records {
		norm, err := moderation.Normalize(r)
		if err != nil {
			f.log.Warn("moderation ban file entry skipped",
				"path", path, "target_type", string(r.Target.Type), "err", err)
			continue
		}
		valid = append(valid, norm)
	}
	f.sink.replace(valid)
	f.log.Info("moderation ban file loaded",
		"path", path, "reason", why, "records", len(valid), "skipped", len(records)-len(valid))
}
