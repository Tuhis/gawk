package store

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/events"
)

// R100's report incidents (docs/103 D9–D14, §5.5).
//
// A viewer's report is queued on the relay pod that took it and pulled from
// there by the gawk-admin leader (D8, D9). Each one joins the oldest
// unresolved incident that shares one of its keys — a broadcast ID of the
// target, the target's participant ID in its room's home epoch, or a native
// Mumble user's name in a room — or opens a new one (D11). Opening an
// incident is the page (report.received); the reports after it update the row
// and page nobody (D13). The incident ends in exactly one resolution (D12).
//
// Two prohibitions shape this file. The reporter's ADDRESS is never stored:
// it is hashed with -report-hash-key before anything here sees a record
// (HashReporter), and ReportIngest has no field for it. And nothing about the
// reporter — their hash, their nickname — goes into an event payload: those
// are the portal's, behind OIDC (OD9, OD16). TestReportsKeepNoAddress walks
// every table for an address after a full ingest and Remove and ban.

// Report event row types (docs/103 D13): moderation rows, so a webhook with
// no filter receives all three.
const (
	EventReportReceived = "report.received"
	EventReportReminded = "report.reminded"
	EventReportResolved = "report.resolved"
)

// Report incident states (D12). An incident is unresolved while open or
// acknowledged.
const (
	ReportStateOpen         = "open"
	ReportStateAcknowledged = "acknowledged"
	ReportStateResolved     = "resolved"
)

// Report dismissal reasons (§5.5): a closed vocabulary, delivered as
// report.resolved's `reason`.
const (
	ReportDismissNotAViolation = "not_a_violation"
	ReportDismissDuplicate     = "duplicate"
	ReportDismissOther         = "other"
)

// ReportDismissReasons is the dismissal vocabulary, in the portal's order.
func ReportDismissReasons() []string {
	return []string{ReportDismissNotAViolation, ReportDismissDuplicate, ReportDismissOther}
}

// Report sentinels. Check with errors.Is.
var (
	// ErrReportNotOpen: acknowledge on an incident that is not open.
	ErrReportNotOpen = errors.New("store: report incident is not open")
	// ErrReportResolved: a resolution on an incident already resolved.
	ErrReportResolved = errors.New("store: report incident is already resolved")
	// ErrInvalidReport: a queued record this build cannot store (an unknown
	// category or target kind). It is skipped, never guessed at.
	ErrInvalidReport = errors.New("store: invalid report")
	// ErrInvalidReportReason: a dismissal names a reason outside the
	// vocabulary.
	ErrInvalidReportReason = errors.New("store: invalid report dismissal reason")
)

// Bounds a stored report keeps to (the relay enforces the note's; these are
// what this side trusts, since the event schema declares them).
const (
	maxReportNote     = 280
	maxReportNickname = 64
	maxReportRoomCode = 64
	maxReportVoice    = 128
	reportHashHexLen  = 16
)

// HashReporter is the reporter's keyed hash (D10): HMAC-SHA256 of the
// address under key, truncated to 16 hex characters. The address is parsed
// first, so one address hashes one way whatever spelling the relay used; an
// empty address (a PoP guest the relay could not see) hashes to "".
//
// It is the ONLY thing that may ever be done with a reporter's address in
// gawk-admin, and its caller drops the address as soon as it returns.
func HashReporter(key []byte, addr string) string {
	addr = strings.TrimSpace(addr)
	if addr == "" || len(key) == 0 {
		return ""
	}
	if ap, err := netip.ParseAddrPort(addr); err == nil {
		addr = ap.Addr().WithZone("").Unmap().String()
	} else if a, err := netip.ParseAddr(addr); err == nil {
		addr = a.WithZone("").Unmap().String()
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(addr))
	return hex.EncodeToString(mac.Sum(nil))[:reportHashHexLen]
}

// ReportIngest is one queued report as gawk-admin stores it: the relay's
// record with the reporter's address replaced by its hash. There is no field
// for an address, on purpose.
type ReportIngest struct {
	Pod  string
	Boot string
	Seq  uint64
	// ReceivedAt is when the relay took the report.
	ReceivedAt     time.Time
	Category       string
	Note           string
	TargetKind     string
	RoomCode       string
	RoomEpoch      uint64
	ParticipantID  int
	VoiceName      string
	TargetNickname string
	BroadcastIDs   []string
	VoiceLive      bool
	// ReporterNickname is the reporter's room nickname (portal only).
	ReporterNickname string
	// ReporterHash is HashReporter's output (portal only).
	ReporterHash string
}

// NewReportIngest validates a relay record and builds what is stored from
// it. The reporter's address is NOT copied: the caller hashes it first and
// passes the hash. An unknown category or target kind is ErrInvalidReport;
// over-long text is cut to the bounds the event schemas declare, and a
// broadcast ID outside the broadcast alphabet is dropped.
func NewReportIngest(pod, boot string, rec adminapi.ReportRecord, reporterHash string) (ReportIngest, error) {
	if !slices.Contains(events.ReportCategories(), rec.Category) {
		return ReportIngest{}, fmt.Errorf("%w: category %q", ErrInvalidReport, rec.Category)
	}
	switch rec.TargetKind {
	case events.ReportTargetStream, events.ReportTargetPerson, events.ReportTargetVoiceUser:
	default:
		return ReportIngest{}, fmt.Errorf("%w: target kind %q", ErrInvalidReport, rec.TargetKind)
	}
	in := ReportIngest{
		Pod: pod, Boot: boot, Seq: rec.Seq, ReceivedAt: rec.ReceivedAt.UTC(),
		Category: rec.Category, Note: text(rec.Note, maxReportNote),
		TargetKind: rec.TargetKind, RoomEpoch: rec.RoomEpoch,
		TargetNickname:   text(rec.TargetNickname, maxReportNickname),
		VoiceName:        text(rec.VoiceName, maxReportVoice),
		VoiceLive:        rec.VoiceLive,
		ReporterNickname: text(rec.ReporterNickname, maxReportNickname),
		ReporterHash:     reporterHash,
	}
	if code := strings.ToLower(strings.TrimSpace(rec.RoomCode)); len(code) <= maxReportRoomCode {
		in.RoomCode = code
	}
	if rec.ParticipantID > 0 && rec.ParticipantID <= 0xFFFF && in.RoomCode != "" {
		in.ParticipantID = rec.ParticipantID
	}
	for _, id := range rec.BroadcastIDs {
		if isBroadcastID(id) && !slices.Contains(in.BroadcastIDs, id) {
			in.BroadcastIDs = append(in.BroadcastIDs, id)
		}
	}
	if in.ReceivedAt.IsZero() {
		return ReportIngest{}, fmt.Errorf("%w: no receivedAt", ErrInvalidReport)
	}
	if len(in.Keys()) == 0 {
		// A report about nothing this side can name — no broadcast, no
		// participant, no voice user — cannot be folded or acted on.
		return ReportIngest{}, fmt.Errorf("%w: no target", ErrInvalidReport)
	}
	return in, nil
}

// Keys is the report's key set (D11).
func (in ReportIngest) Keys() []string {
	var keys []string
	for _, id := range in.BroadcastIDs {
		keys = append(keys, "b:"+id)
	}
	if in.RoomCode != "" && in.ParticipantID > 0 {
		keys = append(keys, "p:"+in.RoomCode+":"+strconv.FormatUint(in.RoomEpoch, 10)+":"+strconv.Itoa(in.ParticipantID))
	}
	if in.RoomCode != "" && in.TargetKind == events.ReportTargetVoiceUser && in.VoiceName != "" {
		keys = append(keys, "v:"+in.RoomCode+":"+in.VoiceName)
	}
	return keys
}

// isBroadcastID reports whether s is six characters of the broadcast
// alphabet, the shape the event schema declares.
func isBroadcastID(s string) bool {
	if len(s) != 6 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if !strings.ContainsRune("23456789ABCDEFGHJKMNPQRSTUVWXYZ", rune(s[i])) {
			return false
		}
	}
	return true
}

// ReportedNickname is a nickname as a report stores it: without NULs or
// edge whitespace, clipped. A nickname read back from the relay goes through
// it before it's compared with a stored one, since the relay keeps both.
func ReportedNickname(s string) string { return text(s, maxReportNickname) }

// text is a relay's text field as stored: without NUL, which is valid UTF-8
// but which Postgres refuses in text (a refused record would stall its
// pod's pull until the relay dropped it), trimmed and cut to n runes.
func text(s string, n int) string {
	return clip(strings.TrimSpace(strings.ReplaceAll(s, "\x00", "")), n)
}

// clip cuts s to at most n runes, on a rune boundary.
func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}

// ReportIncident is one row of report_incidents.
type ReportIncident struct {
	ID               int64
	Keys             []string
	State            string
	Resolution       string
	ResolutionReason string
	TargetKind       string
	BroadcastIDs     []string
	RoomCode         string
	RoomEpoch        uint64
	ParticipantID    int
	VoiceName        string
	TargetNickname   string
	Categories       []string
	Note             string
	Count            int
	Reporters        int
	FirstReportAt    time.Time
	LastReportAt     time.Time
	AcknowledgedAt   *time.Time
	AcknowledgedBy   string
	ResolvedAt       *time.Time
	ResolvedBy       string
	Reminders        int
	LastPagedAt      time.Time
	TargetLive       bool
	LiveCheckedAt    *time.Time
}

// Unresolved reports whether the incident is open or acknowledged.
func (r ReportIncident) Unresolved() bool { return r.State != ReportStateResolved }

// Report is one row of reports: what one viewer said, and who (by hash and
// nickname — never by address) said it.
type Report struct {
	ID               int64
	IncidentID       int64
	Category         string
	Note             string
	TargetKind       string
	BroadcastIDs     []string
	ParticipantID    int
	VoiceName        string
	TargetNickname   string
	VoiceLive        bool
	ReporterHash     string
	ReporterNickname string
	Pod              string
	ReceivedAt       time.Time
}

const incidentColumns = `id, keys, state, resolution, resolution_reason, target_kind, broadcast_ids, room_code,
	room_epoch, participant_id, voice_name, target_nickname, categories, note, report_count, reporters,
	first_report_at, last_report_at, acknowledged_at, acknowledged_by, resolved_at, resolved_by,
	reminders, last_paged_at, target_live, live_checked_at`

func scanIncident(row pgx.Row) (ReportIncident, error) {
	var (
		r                                   ReportIncident
		resolution, reason, ackBy, resolvBy *string
		pid                                 *int32
		epoch                               int64
	)
	if err := row.Scan(&r.ID, &r.Keys, &r.State, &resolution, &reason, &r.TargetKind, &r.BroadcastIDs, &r.RoomCode,
		&epoch, &pid, &r.VoiceName, &r.TargetNickname, &r.Categories, &r.Note, &r.Count, &r.Reporters,
		&r.FirstReportAt, &r.LastReportAt, &r.AcknowledgedAt, &ackBy, &r.ResolvedAt, &resolvBy,
		&r.Reminders, &r.LastPagedAt, &r.TargetLive, &r.LiveCheckedAt); err != nil {
		return ReportIncident{}, err
	}
	r.Resolution, r.ResolutionReason = derefString(resolution), derefString(reason)
	r.AcknowledgedBy, r.ResolvedBy = derefString(ackBy), derefString(resolvBy)
	// The column holds the relay's uint64 bit for bit (a single relay's
	// epoch is random, so half are at or above 2^63 and read back
	// negative); 0 is "none".
	r.RoomEpoch = uint64(epoch)
	if pid != nil {
		r.ParticipantID = int(*pid)
	}
	if r.BroadcastIDs == nil {
		r.BroadcastIDs = []string{}
	}
	r.FirstReportAt, r.LastReportAt, r.LastPagedAt = r.FirstReportAt.UTC(), r.LastReportAt.UTC(), r.LastPagedAt.UTC()
	for _, t := range []*time.Time{r.AcknowledgedAt, r.ResolvedAt, r.LiveCheckedAt} {
		if t != nil {
			*t = t.UTC()
		}
	}
	return r, nil
}

func collectIncidents(rows pgx.Rows) ([]ReportIncident, error) {
	defer rows.Close()
	out := []ReportIncident{}
	for rows.Next() {
		r, err := scanIncident(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// IngestStatus says what IngestReport did with a record.
type IngestStatus string

const (
	// IngestOpened: the report opened an incident and paged.
	IngestOpened IngestStatus = "opened"
	// IngestJoined: the report joined an unresolved incident; no page.
	IngestJoined IngestStatus = "joined"
	// IngestDuplicate: the record was stored before (a page read twice
	// across a leader handover); nothing changed.
	IngestDuplicate IngestStatus = "duplicate"
)

// reportIngestLock serializes ingests across replicas. Only the leader
// ingests, but a leadership handover can briefly run two, and folding is a
// read-then-write over a key set no unique index can express.
const reportIngestLock = 0x52313030 // "R100"

// IngestReport stores one report: it joins the oldest unresolved incident
// sharing one of its keys, or opens one with its report.received and the
// webhook fan-out, and advances the pod's cursor past it — all in one
// transaction, so a crash between the three cannot page twice or lose a
// report (D9, D11, D13).
func (s *Store) IngestReport(ctx context.Context, in ReportIngest, now time.Time, config []ConfigWebhook) (ReportIncident, IngestStatus, error) {
	now = now.UTC()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, reportIngestLock); err != nil {
		return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
	}

	var dup bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM reports WHERE pod = $1 AND boot = $2 AND seq = $3)`,
		in.Pod, in.Boot, int64(in.Seq)).Scan(&dup); err != nil {
		return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
	}
	if dup {
		if err := advanceCursor(ctx, tx, in.Pod, in.Boot, in.Seq, now); err != nil {
			return ReportIncident{}, "", err
		}
		if err := tx.Commit(ctx); err != nil {
			return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
		}
		return ReportIncident{}, IngestDuplicate, nil
	}

	keys := in.Keys()
	existing, err := scanIncident(tx.QueryRow(ctx, `SELECT `+incidentColumns+` FROM report_incidents
		WHERE state <> 'resolved' AND keys && $1 ORDER BY id LIMIT 1 FOR UPDATE`, keys))
	found := err == nil
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
	}

	var (
		inc    ReportIncident
		status IngestStatus
	)
	if !found {
		var pid *int32
		if in.ParticipantID > 0 {
			v := int32(in.ParticipantID)
			pid = &v
		}
		inc, err = scanIncident(tx.QueryRow(ctx, `INSERT INTO report_incidents
			(keys, state, target_kind, broadcast_ids, room_code, room_epoch, participant_id, voice_name, target_nickname,
			 categories, note, report_count, reporters, first_report_at, last_report_at, last_paged_at, target_live, live_checked_at)
			VALUES ($1,'open',$2,$3,$4,$5,$6,$7,$8,$9,$10,0,0,$11,$11,$12,true,$12) RETURNING `+incidentColumns,
			keys, in.TargetKind, nonNil(in.BroadcastIDs), in.RoomCode, int64(in.RoomEpoch), pid, in.VoiceName, in.TargetNickname,
			[]string{in.Category}, in.Note, in.ReceivedAt, now))
		if err != nil {
			return ReportIncident{}, "", fmt.Errorf("store: open report incident: %w", err)
		}
		status = IngestOpened
	} else {
		inc, status = existing, IngestJoined
	}

	if err := insertReport(ctx, tx, inc.ID, in); err != nil {
		return ReportIncident{}, "", err
	}
	inc, err = foldReport(ctx, tx, inc, in, keys)
	if err != nil {
		return ReportIncident{}, "", err
	}
	if status == IngestOpened {
		if _, err := s.appendEventTx(ctx, tx, reportEvent(EventReportReceived, inc, "system", now,
			SummarizeReportReceived(inc), nil), config); err != nil {
			return ReportIncident{}, "", fmt.Errorf("store: report received: %w", err)
		}
	}
	if err := advanceCursor(ctx, tx, in.Pod, in.Boot, in.Seq, now); err != nil {
		return ReportIncident{}, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return ReportIncident{}, "", fmt.Errorf("store: ingest report: %w", err)
	}
	return inc, status, nil
}

func insertReport(ctx context.Context, tx pgx.Tx, incidentID int64, in ReportIngest) error {
	var pid *int32
	if in.ParticipantID > 0 {
		v := int32(in.ParticipantID)
		pid = &v
	}
	if _, err := tx.Exec(ctx, `INSERT INTO reports
		(incident_id, category, note, target_kind, broadcast_ids, participant_id, voice_name, target_nickname, voice_live,
		 reporter_hash, reporter_nickname, pod, boot, seq, received_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
		incidentID, in.Category, in.Note, in.TargetKind, nonNil(in.BroadcastIDs), pid, in.VoiceName, in.TargetNickname, in.VoiceLive,
		in.ReporterHash, in.ReporterNickname, in.Pod, in.Boot, int64(in.Seq), in.ReceivedAt); err != nil {
		return fmt.Errorf("store: insert report: %w", err)
	}
	return nil
}

// foldReport merges a report into its incident row (D11): the key set, the
// target's broadcast IDs, its categories, the count and the distinct
// reporters, the newest note and nickname. A person report joining a stream
// incident makes it a person incident, so the room actions apply.
func foldReport(ctx context.Context, tx pgx.Tx, inc ReportIncident, in ReportIngest, keys []string) (ReportIncident, error) {
	mergedKeys := union(inc.Keys, keys)
	ids := union(inc.BroadcastIDs, in.BroadcastIDs)
	var cats []string
	for _, c := range events.ReportCategories() {
		if slices.Contains(inc.Categories, c) || c == in.Category {
			cats = append(cats, c)
		}
	}
	// The person is the newest report's that names one: someone who
	// rejoined under a new ID, or whose room moved home, and was reported
	// again (through their stream's ID) is who Remove reaches. Their
	// nickname goes with the ID, as Remove checks the two together. Pods
	// are pulled one after another, so "newest" is the report's own time.
	kind, room, epoch, pid := inc.TargetKind, inc.RoomCode, inc.RoomEpoch, inc.ParticipantID
	nick := inc.TargetNickname
	newer := !in.ReceivedAt.Before(inc.LastReportAt)
	if in.ParticipantID > 0 && (pid == 0 || kind == events.ReportTargetStream || newer) {
		kind, room, epoch, pid = events.ReportTargetPerson, in.RoomCode, in.RoomEpoch, in.ParticipantID
		if in.TargetNickname != "" {
			nick = in.TargetNickname
		}
	} else {
		if room == "" && in.RoomCode != "" {
			room, epoch = in.RoomCode, in.RoomEpoch
		}
		if in.TargetNickname != "" && (nick == "" || (pid == 0 && newer)) {
			nick = in.TargetNickname
		}
	}
	var pidArg *int32
	if pid > 0 {
		v := int32(pid)
		pidArg = &v
	}
	last := inc.LastReportAt
	if in.ReceivedAt.After(last) {
		last = in.ReceivedAt
	}
	out, err := scanIncident(tx.QueryRow(ctx, `UPDATE report_incidents SET
		keys = $2, broadcast_ids = $3, categories = $4, target_kind = $5, room_code = $6, room_epoch = $7,
		participant_id = $8,
		voice_name = CASE WHEN $9 <> '' THEN $9 ELSE voice_name END,
		target_nickname = $10,
		note = CASE WHEN $11 <> '' THEN $11 ELSE note END,
		report_count = (SELECT count(*) FROM reports WHERE incident_id = $1),
		reporters = (SELECT count(DISTINCT reporter_hash) FILTER (WHERE reporter_hash <> '')
		                  + count(*) FILTER (WHERE reporter_hash = '') FROM reports WHERE incident_id = $1),
		last_report_at = $12, target_live = true
		WHERE id = $1 RETURNING `+incidentColumns,
		inc.ID, mergedKeys, ids, cats, kind, room, int64(epoch), pidArg, in.VoiceName, nick, in.Note, last))
	if err != nil {
		return ReportIncident{}, fmt.Errorf("store: fold report: %w", err)
	}
	return out, nil
}

func union(a, b []string) []string {
	out := append([]string{}, a...)
	for _, v := range b {
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// ReportCursor is the leader's place in one pod's report queue (D9).
type ReportCursor struct {
	Boot string
	Seq  uint64
}

// ReportCursors returns every pod's cursor.
func (s *Store) ReportCursors(ctx context.Context) (map[string]ReportCursor, error) {
	rows, err := s.pool.Query(ctx, `SELECT pod, boot, seq FROM report_scan_cursor`)
	if err != nil {
		return nil, fmt.Errorf("store: report cursors: %w", err)
	}
	defer rows.Close()
	out := map[string]ReportCursor{}
	for rows.Next() {
		var (
			pod, boot string
			seq       int64
		)
		if err := rows.Scan(&pod, &boot, &seq); err != nil {
			return nil, fmt.Errorf("store: report cursors: %w", err)
		}
		out[pod] = ReportCursor{Boot: boot, Seq: uint64(max(seq, 0))}
	}
	return out, rows.Err()
}

// SetReportCursor moves a pod's cursor: to a new boot outright, within one
// boot only forward. A page that carried no records still moves it when the
// boot changed, so the next request asks the new boot's queue.
func (s *Store) SetReportCursor(ctx context.Context, pod, boot string, seq uint64, now time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("store: report cursor: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := advanceCursor(ctx, tx, pod, boot, seq, now.UTC()); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func advanceCursor(ctx context.Context, tx pgx.Tx, pod, boot string, seq uint64, now time.Time) error {
	if _, err := tx.Exec(ctx, `INSERT INTO report_scan_cursor (pod, boot, seq, updated_at) VALUES ($1,$2,$3,$4)
		ON CONFLICT (pod) DO UPDATE SET boot = EXCLUDED.boot, seq = EXCLUDED.seq, updated_at = EXCLUDED.updated_at
		WHERE report_scan_cursor.boot <> EXCLUDED.boot OR report_scan_cursor.seq < EXCLUDED.seq`,
		pod, boot, int64(seq), now); err != nil {
		return fmt.Errorf("store: report cursor: %w", err)
	}
	return nil
}

// GetReportIncident returns one incident.
func (s *Store) GetReportIncident(ctx context.Context, id int64) (ReportIncident, error) {
	r, err := scanIncident(s.pool.QueryRow(ctx, `SELECT `+incidentColumns+` FROM report_incidents WHERE id = $1`, id))
	if err != nil {
		return ReportIncident{}, noRows(err)
	}
	return r, nil
}

// Report list filters.
const (
	ReportFilterUnresolved = "unresolved"
	ReportFilterResolved   = "resolved"
	ReportFilterAll        = "all"
)

// DefaultReportLimit / MaxReportLimit bound one page of the incident list.
const (
	DefaultReportLimit = 100
	MaxReportLimit     = 500
)

// ListReportIncidents returns incidents, open ones pinned first, then newest
// first (§5.5). state is open, acknowledged, or one of the ReportFilter*
// values; empty means unresolved.
func (s *Store) ListReportIncidents(ctx context.Context, state string, limit int) ([]ReportIncident, error) {
	if limit <= 0 {
		limit = DefaultReportLimit
	}
	limit = min(limit, MaxReportLimit)
	if state == "" {
		state = ReportFilterUnresolved
	}
	rows, err := s.pool.Query(ctx, `SELECT `+incidentColumns+` FROM report_incidents
		WHERE ($1 = 'all' OR ($1 = 'unresolved' AND state <> 'resolved') OR state = $1)
		ORDER BY (state = 'open') DESC, id DESC LIMIT $2`, state, limit)
	if err != nil {
		return nil, fmt.Errorf("store: list report incidents: %w", err)
	}
	return collectIncidents(rows)
}

// UnresolvedReportIncidents returns every open or acknowledged incident, the
// leader's sweep.
func (s *Store) UnresolvedReportIncidents(ctx context.Context) ([]ReportIncident, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+incidentColumns+` FROM report_incidents WHERE state <> 'resolved' ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("store: unresolved report incidents: %w", err)
	}
	return collectIncidents(rows)
}

// CountReportIncidents counts every incident ever opened. The no-pager banner
// shows only once reports have arrived (docs/103 §6).
func (s *Store) CountReportIncidents(ctx context.Context) (int, error) {
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM report_incidents`).Scan(&n); err != nil {
		return 0, fmt.Errorf("store: count report incidents: %w", err)
	}
	return n, nil
}

// ReportsForIncident returns an incident's reports, oldest first.
func (s *Store) ReportsForIncident(ctx context.Context, id int64) ([]Report, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, incident_id, category, note, target_kind, broadcast_ids, participant_id,
		voice_name, target_nickname, voice_live, reporter_hash, reporter_nickname, pod, received_at
		FROM reports WHERE incident_id = $1 ORDER BY received_at, id`, id)
	if err != nil {
		return nil, fmt.Errorf("store: reports for incident: %w", err)
	}
	defer rows.Close()
	out := []Report{}
	for rows.Next() {
		var (
			r   Report
			pid *int32
		)
		if err := rows.Scan(&r.ID, &r.IncidentID, &r.Category, &r.Note, &r.TargetKind, &r.BroadcastIDs, &pid,
			&r.VoiceName, &r.TargetNickname, &r.VoiceLive, &r.ReporterHash, &r.ReporterNickname, &r.Pod, &r.ReceivedAt); err != nil {
			return nil, fmt.Errorf("store: reports for incident: %w", err)
		}
		if pid != nil {
			r.ParticipantID = int(*pid)
		}
		if r.BroadcastIDs == nil {
			r.BroadcastIDs = []string{}
		}
		r.ReceivedAt = r.ReceivedAt.UTC()
		out = append(out, r)
	}
	return out, rows.Err()
}

// AcknowledgeReport moves an open incident to acknowledged: re-paging stops,
// nothing is resolved (D12, D14).
func (s *Store) AcknowledgeReport(ctx context.Context, id int64, actor string, now time.Time) (ReportIncident, error) {
	r, err := scanIncident(s.pool.QueryRow(ctx, `UPDATE report_incidents SET
		state = 'acknowledged', acknowledged_at = $2, acknowledged_by = $3
		WHERE id = $1 AND state = 'open' RETURNING `+incidentColumns, id, now.UTC(), actor))
	if err == nil {
		return r, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return ReportIncident{}, fmt.Errorf("store: acknowledge report: %w", err)
	}
	if _, err := s.GetReportIncident(ctx, id); err != nil {
		return ReportIncident{}, err
	}
	return ReportIncident{}, ErrReportNotOpen
}

// DismissReport resolves an incident as dismissed with the operator's reason,
// with report.resolved.
func (s *Store) DismissReport(ctx context.Context, id int64, reason, actor string, now time.Time, config []ConfigWebhook) (ReportIncident, error) {
	if reason != "" && !slices.Contains(ReportDismissReasons(), reason) {
		return ReportIncident{}, fmt.Errorf("%w: %q", ErrInvalidReportReason, reason)
	}
	return s.ResolveReport(ctx, id, events.ReportResolutionDismissed, reason, actor, now, config)
}

// ResolveReport resolves one incident (any of D12's resolutions) with its
// report.resolved, in one transaction. ErrReportResolved when it already is.
func (s *Store) ResolveReport(ctx context.Context, id int64, resolution, reason, actor string, now time.Time, config []ConfigWebhook) (ReportIncident, error) {
	if !slices.Contains(events.ReportResolutions(), resolution) {
		return ReportIncident{}, fmt.Errorf("store: unknown report resolution %q", resolution)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ReportIncident{}, fmt.Errorf("store: resolve report: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	out, ok, err := s.resolveReportTx(ctx, tx, id, resolution, reason, actor, now.UTC(), config)
	if err != nil {
		return ReportIncident{}, err
	}
	if !ok {
		if _, err := s.GetReportIncident(ctx, id); err != nil {
			return ReportIncident{}, err
		}
		return ReportIncident{}, ErrReportResolved
	}
	if err := tx.Commit(ctx); err != nil {
		return ReportIncident{}, fmt.Errorf("store: resolve report: %w", err)
	}
	return out, nil
}

func (s *Store) resolveReportTx(ctx context.Context, tx pgx.Tx, id int64, resolution, reason, actor string, now time.Time, config []ConfigWebhook) (ReportIncident, bool, error) {
	out, err := scanIncident(tx.QueryRow(ctx, `UPDATE report_incidents SET
		state = 'resolved', resolution = $2, resolution_reason = $3, resolved_at = $4, resolved_by = $5
		WHERE id = $1 AND state <> 'resolved' RETURNING `+incidentColumns,
		id, resolution, nullString(reason), now, actor))
	if errors.Is(err, pgx.ErrNoRows) {
		return ReportIncident{}, false, nil
	}
	if err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: resolve report: %w", err)
	}
	extra := map[string]any{PayloadResolution: resolution}
	if reason != "" {
		extra[PayloadReason] = reason
	}
	if _, err := s.appendEventTx(ctx, tx, reportEvent(EventReportResolved, out, actor, now,
		SummarizeReportResolved(out, resolution, reason, actor), extra), config); err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: report resolved: %w", err)
	}
	return out, true, nil
}

// ResolveReportsForBroadcast resolves every unresolved incident naming the
// broadcast — a kill or a ban of it from anywhere in the portal (D12), the
// way R70 D6 answers content flags. resolution is killed or banned.
func (s *Store) ResolveReportsForBroadcast(ctx context.Context, broadcastID, resolution, actor string, now time.Time, config []ConfigWebhook) ([]ReportIncident, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+incidentColumns+` FROM report_incidents
		WHERE state <> 'resolved' AND $1 = ANY(broadcast_ids) ORDER BY id`, broadcastID)
	if err != nil {
		return nil, fmt.Errorf("store: reports for broadcast: %w", err)
	}
	list, err := collectIncidents(rows)
	if err != nil {
		return nil, fmt.Errorf("store: reports for broadcast: %w", err)
	}
	var out []ReportIncident
	for _, inc := range list {
		r, err := s.ResolveReport(ctx, inc.ID, resolution, "", actor, now, config)
		if errors.Is(err, ErrReportResolved) {
			continue
		}
		if err != nil {
			return out, err
		}
		out = append(out, r)
	}
	return out, nil
}

// SetReportLiveness records the leader's verdict on whether an incident's
// target is still live (D12).
func (s *Store) SetReportLiveness(ctx context.Context, id int64, live bool, now time.Time) error {
	_, err := s.pool.Exec(ctx, `UPDATE report_incidents SET target_live = $2, live_checked_at = $3
		WHERE id = $1 AND state <> 'resolved'`, id, live, now.UTC())
	if err != nil {
		return fmt.Errorf("store: report liveness: %w", err)
	}
	return nil
}

// RemindReport re-pages an open incident whose target is live and whose last
// page is at least repage old (D14), with report.reminded. The condition is
// in the UPDATE, so a leadership handover that briefly runs two sweeps sends
// one reminder, not two. ok is false when the incident was not due.
func (s *Store) RemindReport(ctx context.Context, id int64, repage time.Duration, now time.Time, config []ConfigWebhook) (ReportIncident, bool, error) {
	now = now.UTC()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: remind report: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	r, err := scanIncident(tx.QueryRow(ctx, `UPDATE report_incidents SET
		reminders = reminders + 1, last_paged_at = $2
		WHERE id = $1 AND state = 'open' AND target_live AND last_paged_at <= $3
		RETURNING `+incidentColumns, id, now, now.Add(-repage)))
	if errors.Is(err, pgx.ErrNoRows) {
		return ReportIncident{}, false, nil
	}
	if err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: remind report: %w", err)
	}
	if _, err := s.appendEventTx(ctx, tx, reportEvent(EventReportReminded, r, "system", now,
		SummarizeReportReminded(r, now.Sub(r.FirstReportAt)), map[string]any{
			PayloadReminder:      r.Reminders,
			PayloadFirstReportAt: rfc3339(r.FirstReportAt),
		}), config); err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: remind report: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ReportIncident{}, false, fmt.Errorf("store: remind report: %w", err)
	}
	return r, true, nil
}

// ReportRoute reports whether any enabled webhook — chart-defined or
// UI-created, through its filter — would deliver report.received. False with
// reports arriving is the portal's banner (docs/103 §6).
func (s *Store) ReportRoute(ctx context.Context, config []ConfigWebhook) (bool, error) {
	return s.wouldDeliver(ctx, config, Event{Type: EventReportReceived})
}

// Payload keys of the report rows. A delivery reads them only through
// Event.ReportIncident, which closes every vocabulary.
const (
	PayloadIncidentID     = "incidentId"
	PayloadCategories     = "categories"
	PayloadCount          = "count"
	PayloadReporters      = "reporters"
	PayloadTargetKind     = "targetKind"
	PayloadBroadcastIDs   = "broadcastIds"
	PayloadTargetNickname = "targetNickname"
	PayloadNote           = "note"
	PayloadFirstReportAt  = "firstReportAt"
)

// reportEvent is a report row: the incident as every report event carries
// it, the sentence, and the event's own keys. It names the target only —
// never a reporter's hash or nickname, which this function is never given.
func reportEvent(typ string, r ReportIncident, actor string, at time.Time, summary string, extra map[string]any) Event {
	payload := map[string]any{
		PayloadSummary:        summary,
		PayloadIncidentID:     r.ID,
		PayloadCategories:     r.Categories,
		PayloadCount:          r.Count,
		PayloadReporters:      r.Reporters,
		PayloadTargetKind:     r.TargetKind,
		PayloadBroadcastIDs:   r.BroadcastIDs,
		PayloadTargetNickname: r.TargetNickname,
		PayloadNote:           r.Note,
	}
	if r.TargetNickname == "" && r.VoiceName != "" {
		// A native Mumble user: the contract's "or a Mumble user's name",
		// cut to the nickname bound (voice names run to 128).
		payload[PayloadTargetNickname] = clip(r.VoiceName, maxReportNickname)
	}
	if r.RoomCode != "" {
		payload[PayloadRoom] = r.RoomCode
	}
	for k, v := range extra {
		payload[k] = v
	}
	bid := ""
	if len(r.BroadcastIDs) > 0 {
		bid = r.BroadcastIDs[0]
	}
	return Event{Type: typ, OccurredAt: at, Actor: actor, BroadcastID: bid, Payload: EncodePayload(payload)}
}

// ReportPayload is a report event's payload as a delivery may read it: every
// field through a closed vocabulary or a shape check, the EnforcementState
// rule. Whatever a producer wrote, a category is one of six words, a
// broadcast ID six characters of the alphabet, a note at most 280 runes.
type ReportPayload struct {
	IncidentID     int64
	Categories     []string
	Count          int
	Reporters      int
	TargetKind     string
	BroadcastIDs   []string
	RoomCode       string
	TargetNickname string
	Note           string
	Reminder       int
	FirstReportAt  string
	Resolution     string
	Reason         string
}

// ReportIncident decodes the payload of a report event.
func (e Event) ReportIncident() ReportPayload {
	var raw struct {
		IncidentID     json.Number `json:"incidentId"`
		Categories     []string    `json:"categories"`
		Count          json.Number `json:"count"`
		Reporters      json.Number `json:"reporters"`
		TargetKind     string      `json:"targetKind"`
		BroadcastIDs   []string    `json:"broadcastIds"`
		Room           string      `json:"room"`
		TargetNickname string      `json:"targetNickname"`
		Note           string      `json:"note"`
		Reminder       json.Number `json:"reminder"`
		FirstReportAt  string      `json:"firstReportAt"`
		Resolution     string      `json:"resolution"`
		Reason         string      `json:"reason"`
	}
	if len(e.Payload) == 0 || json.Unmarshal(e.Payload, &raw) != nil {
		return ReportPayload{}
	}
	var out ReportPayload
	if id, err := strconv.ParseInt(raw.IncidentID.String(), 10, 64); err == nil && id > 0 {
		out.IncidentID = id
	}
	for _, c := range events.ReportCategories() {
		if slices.Contains(raw.Categories, c) {
			out.Categories = append(out.Categories, c)
		}
	}
	if n, err := strconv.Atoi(raw.Count.String()); err == nil && n >= 0 {
		out.Count = n
	}
	if n, err := strconv.Atoi(raw.Reporters.String()); err == nil && n >= 0 {
		out.Reporters = n
	}
	switch raw.TargetKind {
	case events.ReportTargetStream, events.ReportTargetPerson, events.ReportTargetVoiceUser:
		out.TargetKind = raw.TargetKind
	}
	for _, id := range raw.BroadcastIDs {
		if isBroadcastID(id) {
			out.BroadcastIDs = append(out.BroadcastIDs, id)
		}
	}
	// A room code is a CR name; an address can never be one (no ':' and no
	// all-digit dotted quad survives ValidateRoomCode-like checks), but the
	// accessor refuses anything that parses as an address regardless.
	if _, err := netip.ParseAddr(raw.Room); err != nil && raw.Room != "" && len(raw.Room) <= maxReportRoomCode && printable(raw.Room) {
		out.RoomCode = raw.Room
	}
	if utf8.RuneCountInString(raw.TargetNickname) <= maxReportNickname {
		out.TargetNickname = raw.TargetNickname
	}
	if utf8.RuneCountInString(raw.Note) <= maxReportNote {
		out.Note = raw.Note
	}
	if n, err := strconv.Atoi(raw.Reminder.String()); err == nil && n > 0 {
		out.Reminder = n
	}
	out.FirstReportAt = timestampOrEmpty(raw.FirstReportAt)
	if slices.Contains(events.ReportResolutions(), raw.Resolution) {
		out.Resolution = raw.Resolution
	}
	if slices.Contains(ReportDismissReasons(), raw.Reason) {
		out.Reason = raw.Reason
	}
	return out
}
