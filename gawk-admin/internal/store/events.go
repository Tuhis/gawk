package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Tuhis/gawk/gawk-server/moderation"
)

const eventColumns = `id, type, occurred_at, actor, broadcast_key, broadcast_id, payload, category, source`

// DefaultEventLimit / MaxEventLimit bound the audit feed page size. A caller
// asking for a million rows gets MaxEventLimit, not an OOM.
//
// They are EXPORTED because the handler has to page by the same numbers: a
// cursor decided against the limit the caller asked for, while the rows were
// cut to the limit applied here, reports "no more pages" on a truncated feed
// and makes the remainder unreachable. One pair of constants, one clamp rule.
const (
	DefaultEventLimit = 50
	MaxEventLimit     = 500
)

// AppendEvent writes one audit/notification event and returns it with its
// assigned ID — which is also the cursor the portal feed pages by, and the
// foreign key every webhook delivery hangs off.
func (s *Store) AppendEvent(ctx context.Context, e Event) (Event, error) {
	if e.OccurredAt.IsZero() {
		e.OccurredAt = s.now()
	}
	e.OccurredAt = e.OccurredAt.UTC()
	payload := e.Payload
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	category := e.Category
	if category == "" {
		category = CategoryModeration
	}
	const q = `INSERT INTO moderation_events (type, occurred_at, actor, broadcast_key, broadcast_id, payload, category)
		VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ` + eventColumns
	row := s.pool.QueryRow(ctx, q, e.Type, e.OccurredAt, e.Actor,
		nullString(e.BroadcastKey), nullString(e.BroadcastID), []byte(payload), category)
	out, err := scanEvent(row)
	if err != nil {
		return Event{}, fmt.Errorf("store: append event: %w", err)
	}
	return out, nil
}

// AppendEventAndEnqueue writes one event AND its per-webhook delivery rows in
// a single transaction.
//
// It exists to close the AppendEvent → EnqueueDeliveries window: the two
// writes land in the same Postgres, and separately they left a gap in which a
// crash — or a transient error on the second call, which had no retry, since
// deliveries are only ever enqueued from the recording path — lost that one
// event's webhook fan-out while the event claimed to be recorded. §4.10's "a
// failed delivery must be seen" (and R40's "a flag must reach a human")
// inherit this pipe, so the two writes commit together or not at all.
//
// config are the enabled CHART-defined webhooks with their filters, which are
// not rows here; the enabled UI-created set is read INSIDE the transaction so
// a concurrent webhook edit cannot split the decision from the write. A UI
// name shadowed by a config name yields at most one delivery row (the queue is
// keyed by name), which the dispatcher's resolve() signs with the config
// secret — the same config-wins rule notify applies at send time (docs/42 D9).
// Each webhook's filter decides whether it is a receiver (docs/50 D8).
func (s *Store) AppendEventAndEnqueue(ctx context.Context, e Event, config []ConfigWebhook) (Event, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Event{}, fmt.Errorf("store: append event: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	out, err := s.appendEventTx(ctx, tx, e, config)
	if err != nil {
		return Event{}, err
	}

	if err := tx.Commit(ctx); err != nil {
		return Event{}, fmt.Errorf("store: append event: %w", err)
	}
	return out, nil
}

// appendEventTx is AppendEventAndEnqueue inside a caller's transaction: R40's
// flag transitions write their row and their event together (contentflags.go),
// so a page cannot be lost between the two. e.Category is honoured — empty is
// moderation — because content_flag.observed is a screening row.
func (s *Store) appendEventTx(ctx context.Context, tx pgx.Tx, e Event, config []ConfigWebhook) (Event, error) {
	if e.OccurredAt.IsZero() {
		e.OccurredAt = s.now()
	}
	e.OccurredAt = e.OccurredAt.UTC()
	payload := e.Payload
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	category := e.Category
	if category == "" {
		category = CategoryModeration
	}

	const q = `INSERT INTO moderation_events (type, occurred_at, actor, broadcast_key, broadcast_id, payload, category)
		VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ` + eventColumns
	out, err := scanEvent(tx.QueryRow(ctx, q, e.Type, e.OccurredAt, e.Actor,
		nullString(e.BroadcastKey), nullString(e.BroadcastID), []byte(payload), category))
	if err != nil {
		return Event{}, fmt.Errorf("store: append event: %w", err)
	}

	if err := s.enqueueDeliveriesTx(ctx, tx, out.ID, out, config); err != nil {
		return Event{}, err
	}
	return out, nil
}

// ClampEventLimit is the page-size rule, in one place so a caller computing a
// pagination cursor and this package cutting the rows cannot disagree.
func ClampEventLimit(limit int) int {
	if limit <= 0 {
		return DefaultEventLimit
	}
	if limit > MaxEventLimit {
		return MaxEventLimit
	}
	return limit
}

// EventQuery is one page request against the feed.
//
// A struct rather than three positional arguments because the feed grows
// filters (R50 adds `category`), and a caller that means "the newest page of
// room events" should not have to pass a zero it does not care about in a
// position it cannot name.
type EventQuery struct {
	// AfterID is the cursor: 0 starts at the newest event, otherwise only
	// events strictly OLDER than that ID are returned — "after" in feed order,
	// which is descending ID.
	AfterID int64
	// Limit is clamped by ClampEventLimit; 0 means DefaultEventLimit.
	Limit int
	// Types restricts the page to these event types. Empty means every type.
	// Values are validated by the caller against IsEventType — an unknown name
	// here would simply return nothing, which reads as "no such events" rather
	// than "no such event type".
	Types []string
	// Category restricts the page to moderation or activity rows (R50). Empty
	// means every category: the handler, not the store, decides what an
	// unfiltered request defaults to, because "the audit trail" and "the
	// firehose" are a UI choice.
	Category string
}

// ListEvents returns the feed newest-first.
func (s *Store) ListEvents(ctx context.Context, q EventQuery) ([]Event, error) {
	limit := ClampEventLimit(q.Limit)
	// $3 is NULL for "every type" rather than an empty array: `= ANY('{}')` is
	// false for every row, so an empty array would silently answer an empty
	// feed instead of the whole one.
	var types any
	if len(q.Types) > 0 {
		types = q.Types
	}
	const sql = `SELECT ` + eventColumns + ` FROM moderation_events
		WHERE ($1 = 0 OR id < $1) AND ($3::text[] IS NULL OR type = ANY($3))
		  AND ($4 = '' OR category = $4)
		ORDER BY id DESC LIMIT $2`
	rows, err := s.pool.Query(ctx, sql, q.AfterID, limit, types, q.Category)
	if err != nil {
		return nil, fmt.Errorf("store: list events: %w", err)
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		e, err := scanEvent(rows)
		if err != nil {
			return nil, fmt.Errorf("store: list events: %w", err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// LastStarted returns when each broadcast key's latest stored
// broadcast.started occurred, for those that have one at or after since. A key
// with none is absent (R103, docs/106 §5).
func (s *Store) LastStarted(ctx context.Context, keys []string, since time.Time) (map[string]time.Time, error) {
	rows, err := s.pool.Query(ctx, `SELECT broadcast_key, max(occurred_at) FROM moderation_events
		WHERE broadcast_key = ANY($1) AND occurred_at >= $2 AND type = $3
		GROUP BY broadcast_key`, keys, since.UTC(), EventBroadcastStarted)
	if err != nil {
		return nil, fmt.Errorf("store: last started: %w", err)
	}
	defer rows.Close()
	out := map[string]time.Time{}
	for rows.Next() {
		var key string
		var at time.Time
		if err := rows.Scan(&key, &at); err != nil {
			return nil, fmt.Errorf("store: last started: %w", err)
		}
		out[key] = at
	}
	return out, rows.Err()
}

// MaxBroadcastEvents bounds one broadcast's event log in the timeline.
const MaxBroadcastEvents = 500

// EventsForBroadcast returns the events about one broadcast that occurred in
// [from, to], newest first, at most MaxBroadcastEvents (docs/72 D7): matched
// by its key, or — for a row written before the fleet scan knew the key — by
// one of ids.
func (s *Store) EventsForBroadcast(ctx context.Context, key string, ids []string, from, to time.Time) ([]Event, error) {
	if ids == nil {
		ids = []string{}
	}
	rows, err := s.pool.Query(ctx, `SELECT `+eventColumns+` FROM moderation_events
		WHERE (broadcast_key = $1 OR (broadcast_key IS NULL AND broadcast_id = ANY($2)))
		  AND occurred_at >= $3 AND occurred_at <= $4
		ORDER BY occurred_at DESC, id DESC LIMIT $5`,
		key, ids, from.UTC(), to.UTC(), MaxBroadcastEvents)
	if err != nil {
		return nil, fmt.Errorf("store: events for broadcast: %w", err)
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		e, err := scanEvent(rows)
		if err != nil {
			return nil, fmt.Errorf("store: events for broadcast: %w", err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// GetEvent returns one event by ID.
func (s *Store) GetEvent(ctx context.Context, id int64) (Event, error) {
	row := s.pool.QueryRow(ctx, `SELECT `+eventColumns+` FROM moderation_events WHERE id = $1`, id)
	e, err := scanEvent(row)
	if err != nil {
		return Event{}, noRows(err)
	}
	return e, nil
}

func scanEvent(row pgx.Row) (Event, error) {
	var (
		e        Event
		key      *string
		id       *string
		payload  []byte
		category *string
		source   *string
	)
	if err := row.Scan(&e.ID, &e.Type, &e.OccurredAt, &e.Actor, &key, &id, &payload,
		&category, &source); err != nil {
		return Event{}, err
	}
	e.Category = derefString(category)
	e.Source = derefString(source)
	e.BroadcastKey = derefString(key)
	e.BroadcastID = derefString(id)
	e.OccurredAt = e.OccurredAt.UTC()
	if len(payload) > 0 {
		e.Payload = json.RawMessage(payload)
	}
	return e, nil
}

// Summarize is the one human sentence a webhook receiver can render without
// templating (docs/42 §4.10's `summary` field), for an event whose enforcement
// object is in step with the record.
//
// It names the broadcast by its RAW ID — the string an operator typed into the
// join box, and since docs/52 D9 the same string the delivery's `subject` and
// `broadcastId` carry, so the sentence says nothing the event does not already
// hand its receiver. It still never names an IP: an IP ban says only that the
// target is a publisher IP, and at most which broadcast it was taken from.
//
// Every producer that does NOT project a CR inline is in-sync by construction,
// which is why this shorter form exists rather than making every caller say
// so: internal/kube's adoption path records a ban whose CR is the very object
// it adopted, and its expiry path records a ban the relays have already
// stopped enforcing against their own clocks (§4.2). internal/api, the one
// producer that writes a row and a CR in the same request, uses
// SummarizeWithEnforcement and grades on which of the two landed.
func Summarize(eventType string, targetType moderation.TargetType, broadcastID, actor string) string {
	return SummarizeWithEnforcement(eventType, targetType, broadcastID, actor, EnforcementInSync)
}

// SummarizeWithEnforcement is that same one sentence, graded on whether the
// enforcement object that MAKES the event true has been written yet.
//
// This is the whole reason the grading reaches the summary at all: an event is
// a statement of something that happened, and "a broadcast was terminated" is
// not a true statement when nothing has been terminated. `summary` is the part
// a dumb webhook-to-push bridge shows on a phone with no templating, so it is
// the part that must not overstate — a pending kill says the kill was
// RECORDED, and a pending removal says the target is STILL banned.
//
// It is the single source of the sentence in both grades; Summarize delegates
// here rather than growing a second copy, because two summarisers is exactly
// how a pending sentence and an in-sync one drift apart.
func SummarizeWithEnforcement(eventType string, targetType moderation.TargetType, broadcastID, actor string, enforcement EnforcementState) string {
	who := actorOrOperator(actor)
	pending := enforcement == EnforcementPending
	ban := banPhrase(targetType, broadcastID)
	switch eventType {
	case EventBroadcastKilled:
		subject := "a broadcast"
		if broadcastID != "" {
			subject = "broadcast " + broadcastID
		}
		if pending {
			// The verb moves from "was terminated" to "a kill … was recorded"
			// on purpose: the recording is the only part that happened.
			return "a kill of " + subject + " was recorded by " + who +
				" — NOT enforced yet, the broadcast is still live"
		}
		return subject + " was terminated by " + who
	case EventBanCreated:
		if pending {
			return ban + " was recorded by " + who + " — NOT enforced yet"
		}
		return ban + " was created by " + who
	case EventBanExpired:
		if pending {
			return ban + " expired in the record — the target is STILL banned"
		}
		return ban + " expired"
	case EventBanRemoved:
		if pending {
			return ban + " was lifted in the record by " + who +
				" — the target is STILL banned"
		}
		return ban + " was lifted by " + who
	case EventRoomCreated, EventRoomEnded, EventRoomSecretRotated, EventRoomScreeningChanged:
		// Rooms have no enforcement grade: a CR write either landed or the
		// mutation failed outright, there is no row ahead of it.
		return SummarizeRoom(eventType, "", "", actor)
	case EventPopCreated, EventPopUpdated, EventPopRepaired, EventPopRevoked, EventPopDeleted:
		// A PoP row names no broadcast; the broadcast column is not read.
		return SummarizePop(eventType, "", actor)
	case EventContentFlag, EventContentFlagObserved, EventContentFlagReminded, EventContentFlagResolved:
		// The flag sentences need the flag; every R40 producer writes one, so
		// this is the no-payload fallback a delivery must still be able to
		// render (§4.10: never an empty notification).
		subject := "a broadcast"
		if broadcastID != "" {
			subject = "broadcast " + broadcastID
		}
		switch eventType {
		case EventContentFlag:
			return "content flag raised on " + subject
		case EventContentFlagObserved:
			return "observe mode would have flagged " + subject
		case EventContentFlagReminded:
			return "content flag on " + subject + " is still unacknowledged"
		default:
			return "content flag on " + subject + " resolved"
		}
	default:
		// An unknown type gets a DIRECTION-FREE qualifier: with no idea
		// whether the event asserts a ban or its lifting, "not enforced yet"
		// could be the backwards half. Saying less is the safe failure.
		if pending {
			return eventType + " — enforcement pending"
		}
		return eventType
	}
}

// banPhrase is the noun phrase a ban sentence starts with. A ban on a
// broadcast names the broadcast; a ban on a publisher IP names the broadcast
// it was taken from, if any, and never the address.
func banPhrase(targetType moderation.TargetType, broadcastID string) string {
	if targetType == moderation.TargetIP {
		if broadcastID != "" {
			return "a ban on the publisher IP of broadcast " + broadcastID
		}
		return "a publisher IP ban"
	}
	if broadcastID != "" {
		return "a ban on broadcast " + broadcastID
	}
	return "a broadcast ban"
}

// SummarizePop is the one sentence for a pop.* event (R74, docs/76 §7.2): the
// PoP by its name ("" when unknown) and the operator. It never names an
// address, the pairing string or the credential.
func SummarizePop(eventType, name, actor string) string {
	what := "a PoP"
	if name != "" {
		what = "PoP " + name
	}
	who := actorOrOperator(actor)
	switch eventType {
	case EventPopCreated:
		return what + " was created by " + who
	case EventPopUpdated:
		return what + " was edited by " + who
	case EventPopRepaired:
		return what + " was given a new pairing string by " + who
	case EventPopRevoked:
		return what + " was revoked by " + who
	case EventPopDeleted:
		return what + " was deleted by " + who
	default:
		return eventType
	}
}

// SummarizeRoom is the one sentence for a room event (R42, docs/44 D20). It
// names the room as people know it — pass the display code when there is one,
// the code otherwise, "" when neither is known — and its kind. Since docs/52
// D9 the delivery carries the code and the display code anyway, so the
// sentence may too. It never names the attach secret.
func SummarizeRoom(eventType, kind, name, actor string) string {
	what := "a room"
	switch {
	case kind != "" && name != "":
		what = kind + " room " + name
	case name != "":
		what = "room " + name
	case kind != "":
		what = "a " + kind + " room"
	}
	who := actorOrOperator(actor)
	switch eventType {
	case EventRoomCreated:
		return what + " was created by " + who
	case EventRoomSecretRotated:
		return "the attach secret of " + what + " was rotated by " + who
	case EventRoomScreeningChanged:
		return "the content screening of " + what + " was changed by " + who
	case EventRoomEnded:
		if actor == "" || actor == "system" {
			// The relay ended it: empty grace expired, or the creator ended
			// it from the room view. Nobody in the portal did this.
			return what + " ended"
		}
		if kind == "static" {
			return what + " was deleted by " + who
		}
		return what + " was ended by " + who
	default:
		return eventType
	}
}

// RoomEndedSince reports whether a room.ended event naming this room (by its
// raw code under PayloadRoom) was recorded at or after since.
//
// It is the reconciler's deduplication: the portal records room.ended inline
// when an operator ends a dynamic room, and the leader's next sweep then sees
// the same CR vanish. Without this the audit trail would show every
// operator-ended room ending twice — once attributed, once "system" — and
// every webhook would page twice under distinct delivery IDs.
func (s *Store) RoomEndedSince(ctx context.Context, room string, since time.Time) (bool, error) {
	const q = `SELECT EXISTS (
		SELECT 1 FROM moderation_events
		WHERE type = $1 AND payload->>$2 = $3 AND occurred_at >= $4)`
	var found bool
	if err := s.pool.QueryRow(ctx, q, EventRoomEnded, PayloadRoom, room, since.UTC()).Scan(&found); err != nil {
		return false, fmt.Errorf("store: room ended since: %w", unstorable(err))
	}
	return found, nil
}

func actorOrOperator(actor string) string {
	if actor == "" {
		return "an operator"
	}
	return actor
}

// enqueueDeliveriesTx writes one pending delivery row per enabled webhook
// whose filter wants ev (WebhookWants), inside the caller's transaction.
//
// config are the enabled CHART-defined webhooks, which are not rows; the
// enabled UI-created set is read INSIDE the transaction so a concurrent
// webhook edit cannot split the decision from the write. A UI name shadowed by
// a config name yields at most one delivery row — the queue is keyed by name,
// the dispatcher signs with the config secret (docs/42 D9), and it is the
// CONFIG webhook's filter that decides, so a shadowed row's filter never
// reaches a receiver it does not describe.
func (s *Store) enqueueDeliveriesTx(ctx context.Context, tx pgx.Tx, eventID int64, ev Event, config []ConfigWebhook) error {
	seen := make(map[string]struct{}, len(config))
	names := make([]string, 0, len(config))
	for _, h := range config {
		if _, dup := seen[h.Name]; dup {
			continue
		}
		seen[h.Name] = struct{}{}
		if WebhookWants(h.Events, ev) {
			names = append(names, h.Name)
		}
	}
	rows, err := tx.Query(ctx, `SELECT name, events FROM webhooks WHERE enabled = true`)
	if err != nil {
		return fmt.Errorf("store: append event: list webhooks: %w", err)
	}
	for rows.Next() {
		var (
			n      string
			filter []string
		)
		if err := rows.Scan(&n, &filter); err != nil {
			rows.Close()
			return fmt.Errorf("store: append event: list webhooks: %w", err)
		}
		if _, dup := seen[n]; dup {
			continue
		}
		seen[n] = struct{}{}
		if WebhookWants(filter, ev) {
			names = append(names, n)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("store: append event: list webhooks: %w", err)
	}

	now := s.now().UTC()
	for _, name := range names {
		if _, err := tx.Exec(ctx, `INSERT INTO webhook_deliveries (event_id, webhook_name, state, attempts, next_attempt_at)
			VALUES ($1,$2,'pending',0,$3) ON CONFLICT (event_id, webhook_name) DO NOTHING`,
			eventID, name, now); err != nil {
			return fmt.Errorf("store: append event: enqueue deliveries: %w", err)
		}
	}
	return nil
}
