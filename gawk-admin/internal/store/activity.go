package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// Activity rows (R50, docs/51 D5): what the fleet is DOING, as opposed to what
// an operator did about it.
//
// Both live in moderation_events, separated by `category`, because they are
// the same shape and the portal reads them through one feed with one cursor.
// They differ in three ways that the code, not a convention, enforces:
//
//   - An activity row carries `source`, the CloudEvents id of the bus message
//     it came from, UNIQUE. That is what turns the bus's at-least-once
//     delivery into exactly-once at the table.
//   - Activity rows are pruned by age; moderation rows are the audit trail and
//     are never pruned here.
//   - Activity types are not webhook-eligible by default. R49 made four of
//     them deliverable to a webhook that lists them (WebhookEventTypes,
//     WebhookWants), never to one that does not.

// Event categories.
const (
	CategoryModeration = "moderation"
	CategoryActivity   = "activity"
)

// Activity event types: the bus types this deployment stores, in the short row
// form (the CloudEvents type minus its reverse-DNS prefix, docs/52 D6 (e) — a
// row type string is never equal to a CloudEvents type string).
//
// The two delta types are deliberately absent: broadcast.viewers and
// room.attachment_updated are acked and never stored. A write per five seconds
// per live thing, for data nobody audits, is not an audit trail.
const (
	EventBroadcastStarted       = "broadcast.started"
	EventBroadcastPublisherAway = "broadcast.publisher_away"
	EventBroadcastPublisherBack = "broadcast.publisher_back"
	EventBroadcastEnded         = "broadcast.ended"
	EventRoomOpened             = "room.opened"
	EventRoomHomeChanged        = "room.home_changed"
	EventRoomAttached           = "room.attached"
	EventRoomDetached           = "room.detached"
	EventRoomParticipantJoined  = "room.participant_joined"
	EventRoomParticipantLeft    = "room.participant_left"
	EventRoomParticipantUpdated = "room.participant_updated"
)

// ActivityEventTypes is the closed vocabulary of stored activity rows, in
// lifecycle order.
func ActivityEventTypes() []string {
	return []string{
		EventBroadcastStarted,
		EventBroadcastPublisherAway,
		EventBroadcastPublisherBack,
		EventBroadcastEnded,
		EventRoomOpened,
		EventRoomHomeChanged,
		EventRoomAttached,
		EventRoomDetached,
		EventRoomParticipantJoined,
		EventRoomParticipantLeft,
		EventRoomParticipantUpdated,
	}
}

// RowTypeForBusType maps a CloudEvents type onto the row type an activity row
// carries, and reports whether this type is stored at all. A delta type
// returns false — it is acked and forgotten.
func RowTypeForBusType(busType string) (string, bool) {
	short := strings.TrimPrefix(busType, events.TypePrefix)
	for _, t := range ActivityEventTypes() {
		if t == short {
			return short, true
		}
	}
	return "", false
}

// CloudEventsType maps any stored row type to its CloudEvents type: a
// moderation row through the contract's own table, an activity or screening
// row by the prefix it was stripped of (docs/52 D6 (e)).
func CloudEventsType(rowType string) (string, bool) {
	if t, ok := events.ModerationType(rowType); ok {
		return t, true
	}
	for _, a := range append(ActivityEventTypes(), ScreeningEventTypes()...) {
		if a == rowType {
			return events.TypePrefix + rowType, true
		}
	}
	return "", false
}

// AppendBusEvent inserts one row ingested from the relay event bus, ignoring a
// duplicate, and fans it out to webhooks when its type is webhook-eligible.
//
// An event Postgres refuses for its content is ErrUnstorable.
//
// The (inserted=false, err=nil) return is the ordinary case for a redelivery,
// not an error: the consumer acks either way, which is exactly what makes the
// bus's at-least-once delivery exactly-once storage.
//
// e.Category selects the row's kind — activity for the bus's own types, and
// moderation for the one type that is MAPPED onto a row the portal already
// wrote before R50 (room.closed becomes room.ended, docs/51 D5). The insert
// and the delivery rows commit together, the same rule AppendEventAndEnqueue
// exists for: an event that claims to be recorded must have its fan-out.
func (s *Store) AppendBusEvent(ctx context.Context, e Event, source string, config []ConfigWebhook) (inserted bool, err error) {
	if source == "" {
		return false, fmt.Errorf("store: append bus event: empty source (the dedup key)")
	}
	if e.OccurredAt.IsZero() {
		e.OccurredAt = s.now()
	}
	category := e.Category
	if category == "" {
		category = CategoryActivity
	}
	payload := e.Payload
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("store: append bus event: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	const q = `INSERT INTO moderation_events
		(type, occurred_at, actor, broadcast_key, broadcast_id, payload, category, source)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		ON CONFLICT (source) WHERE source IS NOT NULL DO NOTHING
		RETURNING id`
	var id int64
	switch err := tx.QueryRow(ctx, q, e.Type, e.OccurredAt.UTC(), e.Actor,
		nullString(e.BroadcastKey), nullString(e.BroadcastID), []byte(payload),
		category, source).Scan(&id); {
	case errors.Is(err, pgx.ErrNoRows):
		// The duplicate case: this exact bus message is already a row.
		return false, nil
	case err != nil:
		return false, fmt.Errorf("store: append bus event: %w", unstorable(err))
	}

	// Only webhook-eligible types fan out, and each webhook's filter decides
	// whether it is one of the receivers (R49, docs/50 D8): an ingested join
	// reaches only a webhook that asked for joins, while the mapped room.ended
	// keeps reaching every receiver that has always had it.
	if isWebhookEventType(e.Type) {
		e.Payload = payload
		if err := s.enqueueDeliveriesTx(ctx, tx, id, e, config); err != nil {
			return false, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return false, fmt.Errorf("store: append bus event: %w", err)
	}
	return true, nil
}

func isWebhookEventType(t string) bool {
	for _, known := range WebhookEventTypes() {
		if known == t {
			return true
		}
	}
	return false
}

// PruneActivityEvents deletes activity rows older than the cutoff and returns
// how many went. Moderation rows are never touched: the audit trail is the one
// thing in this table nobody is allowed to age out.
//
// Since R49 an activity row can have deliveries (a webhook that lists a room
// activity type), and webhook_deliveries references its event with no
// cascade. So the expired rows' deliveries go in the SAME statement: the
// foreign key is checked at the end of the statement, and a prune that
// deleted only the events would fail as a whole on the first delivered row —
// and keep failing every tick, pruning nothing (PR #388 review).
func (s *Store) PruneActivityEvents(ctx context.Context, olderThan time.Time) (int64, error) {
	const q = `WITH doomed AS (
			SELECT id FROM moderation_events WHERE category = 'activity' AND occurred_at < $1
		), deliveries AS (
			DELETE FROM webhook_deliveries WHERE event_id IN (SELECT id FROM doomed)
		)
		DELETE FROM moderation_events WHERE id IN (SELECT id FROM doomed)`
	tag, err := s.pool.Exec(ctx, q, olderThan.UTC())
	if err != nil {
		return 0, fmt.Errorf("store: prune activity events: %w", err)
	}
	return tag.RowsAffected(), nil
}

// SummarizeActivity is the one human sentence an activity row carries, the
// activity counterpart of Summarize.
//
// `key` is the CloudEvents subject of the event this row came from, which
// since docs/52 D9 is the CLEARTEXT broadcast ID or room code — so the
// sentence names the thing a person typed to join ("room tuhisroom opened")
// rather than a digest nobody can place. That is only sayable because the
// same delivery now carries the raw identifiers beside it; the sentence never
// invents an identity the event does not already hand its receiver, and it
// still never names an IP.
func SummarizeActivity(eventType, key string, data map[string]any) string {
	str := func(k string) string {
		v, _ := data[k].(string)
		return v
	}
	// A room camera is named as one (R89, docs/93 D12): the feed must not read
	// as a stream starting every time someone turns a camera on.
	what := "a broadcast"
	if key != "" {
		what = "broadcast " + key
	}
	camera := false
	switch eventType {
	case EventBroadcastStarted, EventBroadcastPublisherAway, EventBroadcastPublisherBack, EventBroadcastEnded:
		if camera = str("kind") == events.BroadcastKindCamera; camera {
			what = "a camera"
			if key != "" {
				what = "camera " + key
			}
		}
	}
	// A room is named by its display code when the event carries one — the
	// casing the operator chose, which the subject's normalised code has lost.
	room := "a room"
	if name := str(PayloadDisplayCode); name != "" {
		room = "room " + name
	} else if key != "" {
		room = "room " + key
	}
	switch eventType {
	case EventBroadcastStarted:
		return what + " started"
	case EventBroadcastPublisherAway:
		return "the broadcaster of " + what + " went away"
	case EventBroadcastPublisherBack:
		return "the broadcaster of " + what + " is back"
	case EventBroadcastEnded:
		switch str("reason") {
		case events.BroadcastEndedKilled:
			return what + " was ended by an operator"
		case events.BroadcastEndedReplaced:
			return "the publisher of " + what + " was replaced"
		case events.BroadcastEndedStopped:
			if camera {
				// The room's home ends a camera this way, whoever turned it
				// off: its owner, a removal, the room ending.
				return what + " was turned off"
			}
			return what + " was stopped by its broadcaster"
		default:
			return what + " ended"
		}
	case EventRoomHomeChanged:
		if prev := str("previousPod"); prev != "" {
			return room + " moved to this pod from " + prev
		}
		return room + " moved to another pod"
	case EventRoomOpened:
		kind := str("kind")
		if kind != "" {
			return "a " + kind + " " + room + " opened"
		}
		return room + " opened"
	case EventRoomAttached:
		return "a stream attached to " + room
	case EventRoomDetached:
		return "a stream left " + room
	case EventRoomParticipantJoined:
		return nickOr("someone", str("nickname")) + " joined " + room
	case EventRoomParticipantLeft:
		// Every reason but the plain one is not a departure at all, and a feed
		// that rendered them as one would read as an exodus every time a pod
		// rolls.
		who := nickOr("someone", str("nickname"))
		switch str("reason") {
		case events.ParticipantLeftHomeMoved:
			return who + " is reconnecting to " + room + "'s new pod"
		case events.ParticipantLeftRoomEnded:
			return who + " was disconnected when " + room + " ended"
		case events.ParticipantLeftTimeout:
			return who + " stopped responding and was dropped from " + room
		case events.ParticipantLeftRemoved:
			return who + " was removed from " + room
		default:
			return who + " left " + room
		}
	case EventRoomParticipantUpdated:
		return nickOr("a participant", str("nickname")) + " changed in " + room
	default:
		return eventType
	}
}

// nickOr keeps a missing nickname from rendering as an empty subject. A
// nickname is free text and not sensitive — the same posture the webhook docs
// already state for reasons and labels.
func nickOr(fallback, nick string) string {
	if nick == "" {
		return fallback
	}
	return nick
}
