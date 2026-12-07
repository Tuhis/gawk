package readapi

// R93 (docs/97 D12, D13, §5.5): calls in the history browser and the facts
// the three call rules read.
//
// The service sees a call as a ROOM whose sessions include media `call` or
// `camera`. There is no call record anywhere: the room key every session of
// the call reports is the only thing tying them together, exactly as it is for
// a room of streams (R42), so the calls list is one more grouping over the
// same rollup scan the other history lists run.

import (
	"sort"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/live"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
)

// CallRow is one call in the calls list (§5.5).
type CallRow struct {
	RoomKey     string `json:"roomKey"`
	StartedAtMs int64  `json:"startedAtMs"`
	EndedAtMs   int64  `json:"endedAtMs,omitempty"`
	Live        bool   `json:"live,omitempty"`
	// Participants counts the people who REPORTED: distinct chain IDs of the
	// call sessions, a session without one counting as its own person. Never
	// the room's size — only people who ticked the box report (D14).
	Participants int `json:"participants"`
	// Cameras counts camera publisher sessions.
	Cameras int `json:"cameras"`
	// Sessions counts every session in the room, of any media.
	Sessions int `json:"sessions"`
	// VoiceConcealedPct is the worst participant's share of concealed voice,
	// absent when no call session played any voice.
	VoiceConcealedPct *float64       `json:"voiceConcealedPct,omitempty"`
	Severity          rules.Severity `json:"severity"`
	// Findings are the distinct rule IDs that fired on any of its sessions.
	Findings []string `json:"findings"`
}

// CallsPage is one page of calls.
type CallsPage struct {
	Rows       []CallRow `json:"rows"`
	Total      int       `json:"total"`
	NextCursor string    `json:"nextCursor,omitempty"`
	Coverage   `json:"coverage"`
}

// callOnly reports whether a live "broadcast" is only call sessions: the
// projection files a participant under its room key, which is not a
// broadcast and must not be listed as one (docs/97 §7).
func callOnly(b live.BroadcastView) bool {
	if len(b.Sessions) == 0 {
		return false
	}
	for _, s := range b.Sessions {
		if s.Role != "participant" {
			return false
		}
	}
	return true
}

// isCallMedia reports whether a row makes its room a call.
func isCallMedia(media string) bool {
	return media == ingest.MediaCall || media == ingest.MediaCamera
}

// SearchCalls is GET /v1/history/calls: one row per room key with any session
// whose media is call or camera. A room's other sessions (the stream tiles
// watched in the call) count toward its span, sessions and severity.
func (a *API) SearchCalls(q HistoryQuery) (*CallsPage, error) {
	rows, err := a.rollups(q.From)
	if err != nil {
		return nil, err
	}
	cov, err := a.coverage(q)
	if err != nil {
		return nil, err
	}
	liveIDs := a.liveSessionIDs()

	byRoom := map[string][]rollup.Row{}
	isCall := map[string]bool{}
	for _, r := range rows {
		if r.RoomKey == "" {
			continue
		}
		if !q.From.IsZero() && r.StartedAt > 0 && r.StartedAt < q.From.UnixMilli() {
			continue
		}
		if !q.To.IsZero() && r.StartedAt > q.To.UnixMilli() {
			continue
		}
		if q.RoomKey != "" && r.RoomKey != q.RoomKey {
			continue
		}
		byRoom[r.RoomKey] = append(byRoom[r.RoomKey], r)
		if isCallMedia(r.Media) {
			isCall[r.RoomKey] = true
		}
	}
	// A live call whose sessions have not finalized yet has no rollup row, so
	// the projection is asked too: a call happening now belongs at the top of
	// the list, not absent from it.
	liveRooms := map[string]bool{}
	if a.live != nil {
		for _, b := range a.live.Snapshot().Live {
			for _, s := range b.Sessions {
				if s.RoomKey == "" {
					continue
				}
				if q.RoomKey != "" && s.RoomKey != q.RoomKey {
					continue
				}
				liveRooms[s.RoomKey] = true
				if isCallMedia(s.Media) {
					isCall[s.RoomKey] = true
				}
			}
		}
	}

	out := make([]CallRow, 0, len(isCall))
	for key := range isCall {
		c := callRow(key, byRoom[key], liveIDs)
		if liveRooms[key] {
			c.Live = true
		}
		if c.Sessions == 0 && !c.Live {
			continue
		}
		out = append(out, c)
	}
	if a.live != nil {
		a.foldLiveCalls(out)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if q.Sort == "severity" && out[i].Severity.Rank() != out[j].Severity.Rank() {
			return out[i].Severity.Rank() > out[j].Severity.Rank()
		}
		if out[i].Live != out[j].Live {
			return out[i].Live
		}
		if out[i].StartedAtMs != out[j].StartedAtMs {
			return out[i].StartedAtMs > out[j].StartedAtMs
		}
		return out[i].RoomKey < out[j].RoomKey
	})
	total := len(out)
	page, next := paginate(out, q.Cursor, q.Limit, DefaultHistoryLimit, MaxHistoryLimit)
	return &CallsPage{Rows: page, Total: total, NextCursor: next, Coverage: cov}, nil
}

// callRow folds one room's finished sessions into its call row.
func callRow(key string, rows []rollup.Row, live map[string]bool) CallRow {
	c := CallRow{RoomKey: key, Severity: rules.SeverityUnknown, Findings: []string{}}
	people := map[string]bool{}
	findings := map[string]bool{}
	// The worst KNOWN severity: a face that never got a picture reads
	// unknown, and that must not hide a participant whose voice was bad —
	// nor paint a call of healthy sessions as unknown. Unknown only when
	// nothing is known.
	var worst rules.Severity
	for _, r := range rows {
		c.Sessions++
		if live[r.SessionID] {
			c.Live = true
		}
		if c.StartedAtMs == 0 || (r.StartedAt > 0 && r.StartedAt < c.StartedAtMs) {
			c.StartedAtMs = r.StartedAt
		}
		if r.EndedAt > c.EndedAtMs {
			c.EndedAtMs = r.EndedAt
		}
		switch {
		case r.Media == ingest.MediaCall:
			person := r.ChainID
			if person == "" {
				person = "session:" + r.SessionID
			}
			people[person] = true
			if r.Voice != nil && r.Voice.ConcealedPct != nil &&
				(c.VoiceConcealedPct == nil || *r.Voice.ConcealedPct > *c.VoiceConcealedPct) {
				pct := *r.Voice.ConcealedPct
				c.VoiceConcealedPct = &pct
			}
		case r.Media == ingest.MediaCamera && r.Role == "broadcaster":
			c.Cameras++
		}
		if sev := severityOfRow(r); sev != rules.SeverityUnknown && (worst == "" || sev.Rank() > worst.Rank()) {
			worst = sev
		}
		for _, f := range storedReport(r).Findings {
			findings[f.ID] = true
		}
	}
	if worst != "" {
		c.Severity = worst
	}
	c.Participants = len(people)
	for id := range findings {
		c.Findings = append(c.Findings, id)
	}
	sort.Strings(c.Findings)
	return c
}

// foldLiveCalls raises a live call's severity to what the dashboard shows
// now, the way SearchBroadcasts does for a live broadcast.
func (a *API) foldLiveCalls(rows []CallRow) {
	idx := map[string]int{}
	for i, c := range rows {
		idx[c.RoomKey] = i
	}
	for _, b := range a.live.Snapshot().Live {
		for _, s := range b.Sessions {
			i, ok := idx[s.RoomKey]
			if !ok || s.RoomKey == "" {
				continue
			}
			c := &rows[i]
			if s.StartedAtMs > 0 && (c.StartedAtMs == 0 || s.StartedAtMs < c.StartedAtMs) {
				c.StartedAtMs = s.StartedAtMs
			}
			if s.Severity != rules.SeverityUnknown && s.Severity.Rank() > c.Severity.Rank() {
				c.Severity = s.Severity
			}
		}
	}
}

// roomRowSummary is the handful of numbers a call's participant card shows
// for one session (docs/97 D12, board 4), read off its permanent row. Every
// key is present only when the row measured it — absent, never a zero
// standing in for "unknown" (D4).
//
//   - call session: voiceHeardMs, voiceConcealedMs, voiceConcealedPct,
//     voiceStallMs, latePackets, voiceDelayMs (median bufferedMsMax); label
//     voice.
//   - camera publisher: sentFps, encodeLatencyMs (medians), swaps,
//     keyframes; labels codec, resolution, codecSwaps.
//   - face: decodedFps, decodedFpsP05 (from its median and p05), firstFrameMs,
//     droppedFrames.
//   - stream viewer: receivedFps, renderedFps, capToRenderMs (medians).
//   - stream broadcaster: sentFps.
func roomRowSummary(r rollup.Row) (map[string]float64, map[string]string) {
	m := map[string]float64{}
	l := map[string]string{}
	median := func(series, key string) {
		if st := r.Series[series]; st != nil {
			m[key] = st.Median
		}
	}
	counter := func(name string) {
		if v, ok := r.Counters[name]; ok {
			m[name] = v
		}
	}
	label := func(name string) {
		if v, ok := r.Config[name]; ok && v != "" {
			l[name] = v
		}
	}
	switch {
	case r.Role == "participant":
		if v := r.Voice; v != nil {
			m["voiceHeardMs"] = v.HeardMs
			m["voiceConcealedMs"] = v.ConcealedMs
			m["voiceStallMs"] = v.StallMs
			m["latePackets"] = v.LatePackets
			if v.ConcealedPct != nil {
				m["voiceConcealedPct"] = *v.ConcealedPct
			}
		}
		median("bufferedMsMax", "voiceDelayMs")
		label("voice")
	case r.Media == ingest.MediaCamera && r.Role == "broadcaster":
		median("sentFps", "sentFps")
		median("encodeLatencyMs", "encodeLatencyMs")
		counter("swaps")
		counter("keyframes")
		label("codec")
		label("resolution")
		if d := r.Config[codecSwapsConfig]; d != "" {
			l["codecSwaps"] = d
		}
	case r.Media == ingest.MediaCamera:
		if st := r.Series["decodedFps"]; st != nil {
			m["decodedFps"] = st.Median
			m["decodedFpsP05"] = st.P05
		}
		if st := r.Series["firstFrameMs"]; st != nil {
			m["firstFrameMs"] = st.Min
		}
		counter("droppedFrames")
	case r.Role == "viewer":
		median("receivedFps", "receivedFps")
		median("renderedFps", "renderedFps")
		median("capToRenderMs", "capToRenderMs")
	case r.Role == "broadcaster":
		median("sentFps", "sentFps")
	}
	if len(m) == 0 {
		m = nil
	}
	if len(l) == 0 {
		l = nil
	}
	return m, l
}

// codecSwapsConfig is the rollup config key a call camera's swaps are
// recorded under, "avc1->vp09, vp09->vp8", by rollup.Compute.
const codecSwapsConfig = rollup.CodecSwapsConfig

// setCallFacts publishes what the three call rules read (docs/97 D13, §5.5),
// over the WHOLE stored session — each rule's question is about the call, not
// about its last sample — through the same accumulator the live projection
// folds batch by batch (rollup.CallFacts). The camera's swaps are also named
// by the row's config, as text codecSwaps.
func setCallFacts(f *rules.Facts, row rollup.Row, in rollup.Input) {
	var c rollup.CallFacts
	c.Fold(in.Samples, in.Events)
	for name, v := range c.Facts(row.Role, row.Media) {
		f.SetClient(name, v)
	}
}
