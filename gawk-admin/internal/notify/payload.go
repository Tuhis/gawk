package notify

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/Tuhis/gawk/gawk-admin/internal/store"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// The wire contract of a webhook delivery: Standard Webhooks headers around a
// CloudEvents body (docs/52 D1, D5). These are the exact strings a receiver
// matches on, so they are constants here and nowhere else.
const (
	// HeaderID carries the CloudEvents `id`, repeated on every retry of the
	// same event: the receiver's idempotency key.
	HeaderID = "webhook-id"
	// HeaderTimestamp is Unix seconds at send time.
	HeaderTimestamp = "webhook-timestamp"
	// HeaderSignature is `v1,<base64>` — see Sign.
	HeaderSignature = "webhook-signature"

	// ContentType is the body's media type: a CloudEvent in JSON structured
	// format.
	ContentType = events.ContentType

	// SignatureVersion labels the scheme inside webhook-signature. The
	// header format permits space-separated multiple signatures, which is
	// where a key rotation would go; nothing here sends more than one.
	SignatureVersion = "v1"
)

// testSummary is the one sentence a test delivery carries. A test send exists
// to prove the pipe end to end — including that the receiver renders
// `summary` — so it must read like a real notification on a phone, not like
// an empty probe.
const testSummary = "test notification from the gawk-admin portal: this webhook is configured correctly"

// eventNamespace derives the CloudEvents `id` of a portal-originated event
// from its moderation_events row id (docs/52 D1).
//
// Deriving rather than generating makes the id STABLE across retries and
// across receivers: the same event announces the same id to every webhook on
// every attempt, so a receiver that already acted on attempt 2 can ignore
// attempt 3 after its own 200 was lost, and two receivers can agree they saw
// one event. A fresh UUID per attempt would make every retry look like a new
// page.
var eventNamespace = uuid.MustParse("5b3f0c2e-9a7d-4f16-8e21-c4d0a6b7e8f9")

// EventID is the CloudEvents `id` — and the webhook-id — of the event
// recorded in the given moderation_events row.
func EventID(rowID int64) string {
	return uuid.NewSHA1(eventNamespace, []byte(strconv.FormatInt(rowID, 10))).String()
}

// portalPath is the route every broadcast-scoped delivery's portalUrl points
// at (`ui/src/router/router.ts` pins `#/broadcasts` as the default route
// precisely so a cold click from a push notification lands somewhere real).
//
// An event that names a broadcast appends `?key=<broadcastKey>` — the HMAC'd
// key, never the raw ID (docs/42 D8) — which the portal reads as a pre-filled
// filter, so a paged operator lands ON the offending row instead of visually
// matching a 12-hex key against a fleet-sized table.
const portalPath = "/#/broadcasts"

// roomsPortalPath is the deep link for a room event (R42): the rooms view,
// filtered by the HMAC'd room key the same way broadcasts are by theirs.
const roomsPortalPath = "/#/rooms"

func portalURL(externalURL, broadcastKey string) string {
	return deepLink(externalURL, portalPath, broadcastKey)
}

func deepLink(externalURL, path, key string) string {
	if externalURL == "" {
		return ""
	}
	if key == "" {
		return externalURL + path
	}
	return externalURL + path + "?key=" + url.QueryEscape(key)
}

// isRoomEvent reports whether a row type belongs to the room vocabulary
// (store.EventRoom*), which deep-links to the rooms view.
func isRoomEvent(rowType string) bool {
	return strings.HasPrefix(rowType, "room.")
}

// popsPortalPath is the PoPs view; a pop.* event links to its PoP's page
// (R74), the same route the portal's own detail link uses.
const popsPortalPath = "/#/pops"

// isPopEvent reports whether a row type is one of R74's store.EventPop*.
func isPopEvent(rowType string) bool {
	return strings.HasPrefix(rowType, "pop.")
}

// popEvent builds a pop.* event's subject, delivery and data from the named
// payload keys only. The name is read through the store's closed accessor
// and is required, with no safe default: a row without a DNS-label name is
// refused rather than sent naming nothing.
func popEvent(ev store.Event, typ, summary, externalURL string) (string, events.Delivery, any, error) {
	name := ev.PopName()
	if name == "" {
		return "", events.Delivery{}, nil, fmt.Errorf("notify: %s row %d names no PoP", ev.Type, ev.ID)
	}
	if ev.PayloadString(store.PayloadSummary) == "" {
		// The shared fallback cannot name the PoP; this one can.
		summary = store.SummarizePop(ev.Type, name, ev.Actor)
	}
	link := ""
	if externalURL != "" {
		link = externalURL + popsPortalPath + "/" + url.PathEscape(name)
	}
	delivery := events.Delivery{Summary: summary, PortalURL: link}
	display := ev.PayloadString(store.PayloadPopDisplayName)
	var data any
	switch typ {
	case events.TypePopCreated:
		data = events.PopCreatedData{Actor: ev.Actor, Pop: name, DisplayName: display}
	case events.TypePopUpdated:
		data = events.PopUpdatedData{Actor: ev.Actor, Pop: name, DisplayName: display}
	case events.TypePopRepaired:
		data = events.PopRepairedData{Actor: ev.Actor, Pop: name, DisplayName: display}
	case events.TypePopRevoked:
		data = events.PopRevokedData{Actor: ev.Actor, Pop: name, DisplayName: display}
	case events.TypePopDeleted:
		data = events.PopDeletedData{Actor: ev.Actor, Pop: name, DisplayName: display}
	default:
		return "", events.Delivery{}, nil, fmt.Errorf("notify: no data shape for %s", typ)
	}
	return name, delivery, data, nil
}

// reportsPortalPath is the Reports view; a report event links to its
// incident (R100, docs/103 §5.5).
const reportsPortalPath = "/#/reports"

// isReportEvent reports whether a row type is one of R100's
// store.EventReport*.
func isReportEvent(rowType string) bool {
	return strings.HasPrefix(rowType, "report.")
}

// reportEvent builds a report.* event's subject, delivery and data from the
// incident the row names, read through the store's closed accessor
// (Event.ReportIncident). It names the TARGET and never the reporter: the
// accessor has no field for a reporter's hash, nickname or address, so none
// can be built into a delivery whatever the row holds (docs/103 D13, OD16).
//
// A row without its incident, its categories or its target kind is refused
// rather than sent: those are required by the schema and have no safe
// default, the content_flag.resolved rule.
func reportEvent(ev store.Event, typ, summary, externalURL string) (string, events.Delivery, any, error) {
	p := ev.ReportIncident()
	if p.IncidentID == 0 || len(p.Categories) == 0 || p.TargetKind == "" {
		return "", events.Delivery{}, nil, fmt.Errorf("notify: %s row %d names no report incident", ev.Type, ev.ID)
	}
	if typ == events.TypeReportResolved && p.Resolution == "" {
		return "", events.Delivery{}, nil, fmt.Errorf("notify: report.resolved row %d carries no resolution", ev.ID)
	}
	inc := events.ReportIncident{
		IncidentID: p.IncidentID, Categories: p.Categories, Count: p.Count, Reporters: p.Reporters,
		TargetKind: p.TargetKind, BroadcastIDs: p.BroadcastIDs, RoomCode: p.RoomCode,
		TargetNickname: p.TargetNickname, Note: p.Note,
	}
	if ev.PayloadString(store.PayloadSummary) == "" {
		// The shared fallback names a broadcast; this one names the target.
		summary = store.SummarizeReportFallback(ev.Type, p)
	}
	// A room report is about its room, a stream report about its stream
	// (docs/52 D9): the cleartext code, else the first broadcast ID.
	subject := p.RoomCode
	if subject == "" && len(p.BroadcastIDs) > 0 {
		subject = p.BroadcastIDs[0]
	}
	link := ""
	if externalURL != "" {
		link = externalURL + reportsPortalPath + "/" + strconv.FormatInt(p.IncidentID, 10)
	}
	delivery := events.Delivery{Summary: summary, PortalURL: link}
	var data any
	switch typ {
	case events.TypeReportReceived:
		data = events.ReportReceivedData{Actor: ev.Actor, ReportIncident: inc}
	case events.TypeReportReminded:
		reminder := max(p.Reminder, 1)
		data = events.ReportRemindedData{Actor: ev.Actor, ReportIncident: inc, FirstReportAt: p.FirstReportAt, Reminder: reminder}
	case events.TypeReportResolved:
		data = events.ReportResolvedData{Actor: ev.Actor, ReportIncident: inc, Resolution: p.Resolution, Reason: p.Reason}
	default:
		return "", events.Delivery{}, nil, fmt.Errorf("notify: no data shape for %s", typ)
	}
	return subject, delivery, data, nil
}

// buildEvent renders a persisted moderation event as the CloudEvent a
// webhook receives: the envelope of docs/52 D1 around the D4 projection of
// the type's data.
//
// It is the one place a moderation_events row becomes an event. The typed
// data carries the raw broadcast ID or room code the row holds, exactly as the
// relay puts them on the bus, and since docs/52 D9 the projection removes
// nothing — the raw identifiers are delivered on purpose. What keeps
// everything ELSE in the row out of a delivery is that this function builds
// typed structs from named fields only: the jsonb may hold addresses and
// CIDRs, and nothing here reads it except through the accessors store closes
// the vocabulary of (EnforcementState, RoomKey, TargetType) and the named
// PayloadString keys.
func buildEvent(ev store.Event, externalURL string) (events.Event, error) {
	if ev.Category == store.CategoryActivity {
		return buildBusEvent(ev, externalURL)
	}
	// A moderation row maps through the contract's table; R40's screening
	// row (content_flag.observed) by its prefix. Both are built here, from
	// named fields — neither is a bus event carried verbatim.
	typ, ok := events.ModerationType(ev.Type)
	if !ok && ev.Type == store.EventContentFlagObserved {
		typ, ok = store.CloudEventsType(ev.Type)
	}
	if !ok {
		// A row type the contract does not know is a bug in whichever
		// producer wrote it — never something to invent a type for.
		return events.Event{}, fmt.Errorf("notify: no event type for row type %q", ev.Type)
	}
	// Read through the accessor, never as a raw string: it is what closes the
	// vocabulary, so this field can only ever be "" or "pending" whatever a
	// producer wrote into the payload.
	enforcement := string(ev.EnforcementState())
	summary := ev.PayloadString(store.PayloadSummary)
	if summary == "" {
		// Every event written by internal/api and internal/kube carries a
		// summary already. This fallback exists so an event from some future
		// producer still satisfies "summary present on every delivery" — and
		// it calls the ONE summariser (store.SummarizeWithEnforcement) rather
		// than growing a second one that could drift from it. The target TYPE
		// comes from the row (never its value, which may be an address), so an
		// IP ban is not announced as a ban on the broadcast it came from.
		summary = store.SummarizeWithEnforcement(ev.Type, ev.TargetType(), ev.BroadcastID, ev.Actor, ev.EnforcementState())
	}
	reason := ev.PayloadString(store.PayloadReason)

	var (
		data     any
		subject  string
		delivery events.Delivery
	)
	if isPopEvent(ev.Type) {
		var err error
		if subject, delivery, data, err = popEvent(ev, typ, summary, externalURL); err != nil {
			return events.Event{}, err
		}
	} else if isReportEvent(ev.Type) {
		var err error
		if subject, delivery, data, err = reportEvent(ev, typ, summary, externalURL); err != nil {
			return events.Event{}, err
		}
	} else if isRoomEvent(ev.Type) {
		// Through the accessor, never as a raw string: it is what closes the
		// vocabulary to a hex digest, so a room CODE written under the key by
		// mistake does not end up in the portal link.
		roomKey := ev.RoomKey()
		roomCode := ev.PayloadString(store.PayloadRoom)
		displayCode := ev.PayloadString(store.PayloadDisplayCode)
		kind := ev.PayloadString(store.PayloadRoomKind)
		// The subject is the cleartext code (docs/52 D9); the key stays in
		// `data` and in the portal link, which is keyed by it.
		subject = roomCode
		delivery = events.Delivery{Summary: summary, PortalURL: deepLink(externalURL, roomsPortalPath, roomKey)}
		switch typ {
		case events.TypeRoomCreated:
			data = events.RoomCreatedData{Actor: ev.Actor, RoomKey: roomKey, RoomCode: roomCode, DisplayCode: displayCode, Kind: kind}
		case events.TypeRoomEnded:
			data = events.RoomEndedData{Actor: ev.Actor, RoomKey: roomKey, RoomCode: roomCode, DisplayCode: displayCode, Kind: kind, Reason: reason}
		case events.TypeRoomSecretRotated:
			data = events.RoomSecretRotatedData{Actor: ev.Actor, RoomKey: roomKey, RoomCode: roomCode, DisplayCode: displayCode, Kind: kind}
		case events.TypeRoomScreeningChanged:
			// Through the accessor: the value is one of two words or the
			// event is not delivered with a guess. An unreadable value reads
			// as screened, the safe half — it claims no exemption.
			screening := ev.RoomScreening()
			if screening == "" {
				screening = events.RoomScreeningScreened
			}
			data = events.RoomScreeningChangedData{Actor: ev.Actor, RoomKey: roomKey, RoomCode: roomCode,
				DisplayCode: displayCode, Kind: kind, Screening: screening}
		default:
			return events.Event{}, fmt.Errorf("notify: no data shape for %s", typ)
		}
	} else {
		subject = ev.BroadcastID
		delivery = events.Delivery{Summary: summary, PortalURL: portalURL(externalURL, ev.BroadcastKey)}
		switch typ {
		case events.TypeBroadcastKilled:
			data = events.BroadcastKilledData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID, Reason: reason, Enforcement: enforcement}
		case events.TypeBanCreated:
			data = events.BanCreatedData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID, Reason: reason, Enforcement: enforcement}
		case events.TypeBanExpired:
			data = events.BanExpiredData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID, Reason: reason, Enforcement: enforcement}
		case events.TypeBanRemoved:
			data = events.BanRemovedData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID, Reason: reason, Enforcement: enforcement}
		case events.TypeContentFlagRaised, events.TypeContentFlagObserved:
			// Scores and metadata only (docs/71 D8), each read through the
			// store's closed accessor rather than copied from the jsonb.
			f := ev.ContentFlag()
			data = events.ContentFlagRaisedData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID,
				Reason: reason, FlagID: f.FlagID, SamplerID: f.SamplerID, Window: f.Window, Scores: f.Scores, Labels: f.Labels,
				// A page's mark only (docs/72 D4): an observed flag never had a
				// review to return after.
				ReturnedAfterReview: f.ReturnedAfterReview && typ == events.TypeContentFlagRaised,
				// "camera" or absent (docs/93 D23), through the accessor's
				// closed vocabulary like every field above.
				Kind: f.Kind}
		case events.TypeContentFlagReminded:
			f := ev.ContentFlag()
			signal := f.Signal
			if signal == "" {
				// The re-page is only ever sent for a live or unknown signal;
				// unknown is the one that cannot overstate.
				signal = events.ContentFlagSignalUnknown
			}
			reminder := f.Reminder
			if reminder < 1 {
				reminder = 1
			}
			data = events.ContentFlagRemindedData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID,
				FlagID: f.FlagID, RaisedAt: f.RaisedAt, Reminder: reminder, Signal: signal}
		case events.TypeContentFlagResolved:
			f := ev.ContentFlag()
			if f.Resolution == "" {
				// A resolution is required by the schema and has no safe
				// default: refuse rather than guess what happened.
				return events.Event{}, fmt.Errorf("notify: content_flag.resolved row %d carries no resolution", ev.ID)
			}
			data = events.ContentFlagResolvedData{Actor: ev.Actor, BroadcastKey: ev.BroadcastKey, BroadcastID: ev.BroadcastID,
				FlagID: f.FlagID, Resolution: f.Resolution, Reason: f.Reason}
		default:
			return events.Event{}, fmt.Errorf("notify: no data shape for %s", typ)
		}
	}
	full := events.New(typ, EventID(ev.ID), events.SourceAdmin, subject, ev.OccurredAt.UTC(), data)
	return project(full, delivery)
}

// buildBusEvent renders an ACTIVITY row — one R50 ingested from the relay
// bus — as the event a webhook that subscribed to it receives (R49, docs/50
// D7): the bus event itself, as the row holds it verbatim, with the same
// `id`, `source`, `type`, `subject`, `time` and `data`, through the same
// projection every other type goes through. Nothing type-specific is added
// here: which activity rows reach this function at all is the webhook
// filter's decision, made at enqueue.
func buildBusEvent(ev store.Event, externalURL string) (events.Event, error) {
	var row struct {
		Event json.RawMessage `json:"event"`
	}
	if err := json.Unmarshal(ev.Payload, &row); err != nil || len(row.Event) == 0 {
		return events.Event{}, fmt.Errorf("notify: activity row %d carries no bus event", ev.ID)
	}
	var full events.Event
	if err := json.Unmarshal(row.Event, &full); err != nil {
		return events.Event{}, fmt.Errorf("notify: activity row %d: decoding its bus event: %w", ev.ID, err)
	}
	if want, ok := store.CloudEventsType(ev.Type); !ok || full.Type != want {
		// The row type and the event it carries disagree: a producer bug,
		// and delivering either reading would be a guess.
		return events.Event{}, fmt.Errorf("notify: activity row %d is %q but carries a %q event", ev.ID, ev.Type, full.Type)
	}
	path := portalPath
	if isRoomEvent(ev.Type) {
		path = roomsPortalPath
	}
	// The row's key column holds the room's HMAC'd key for a room event
	// (eventbus.Event.key), which is what the portal filters by.
	return project(full, events.Delivery{
		Summary:   ev.PayloadString(store.PayloadSummary),
		PortalURL: deepLink(externalURL, path, ev.BroadcastKey),
	})
}

// project is the webhook projection of docs/52 D4 as D9 left it: the same
// event with the two delivery-added properties filled in, and nothing
// removed. Same `id`, `source`, `type`, `subject`, `time` and `dataschema` —
// a webhook delivery of a bus event is the same event to a consumer that sees
// both, and since D9 that holds for `data` as well.
//
// It is still a step of its own rather than a struct literal at each call
// site: `summary` and `portalUrl` are what gawk-admin adds as the delivering
// intermediary, and they are added in exactly one place. R49 delivers bus
// events through this same function.
//
// What it no longer does is strip the properties the schemas mark
// `x-gawk-sensitive`. A receiver is a place the operator chose to send
// joinable identifiers; the mark now warns them of that rather than naming a
// filter (docs/52 D9).
func project(full events.Event, delivery events.Delivery) (events.Event, error) {
	// Through JSON rather than reflection: the delivery-added properties are
	// JSON property names, and this is the one representation in which they
	// are exactly the keys.
	raw, err := json.Marshal(full.Data)
	if err != nil {
		return events.Event{}, fmt.Errorf("notify: encoding %s data: %w", full.Type, err)
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return events.Event{}, fmt.Errorf("notify: %s data is not an object: %w", full.Type, err)
	}
	if delivery.Summary != "" {
		data["summary"] = delivery.Summary
	}
	if delivery.PortalURL != "" {
		data["portalUrl"] = delivery.PortalURL
	}
	projected := full
	projected.Data = data
	return projected, nil
}

// testEvent is the synthetic event of a test send: `fi.ioio.gawk.webhook.test`
// from `/gawk/admin`, with a fresh id (a test is not a moderation action and
// has no row to derive one from), about no broadcast and no room.
func testEvent(now time.Time, externalURL string) events.Event {
	return events.New(events.TypeWebhookTest, uuid.New().String(), events.SourceAdmin, "", now.UTC(),
		events.WebhookTestData{Delivery: events.Delivery{
			Summary:   testSummary,
			PortalURL: portalURL(externalURL, ""),
		}})
}

// Sign returns the webhook-signature value for a delivery: the Standard
// Webhooks construction, `v1,` + base64(HMAC-SHA256(key, id + "." +
// timestamp + "." + body)).
//
// **The id and the timestamp are inside the signed material, not merely
// alongside it.** The timestamp is what makes the receiver's replay window
// enforceable — an attacker who captures a delivery cannot re-date it,
// because moving the timestamp invalidates the signature — and the id is what
// keeps a captured delivery from being re-identified as a different event.
//
// key is what config.SigningKey derives from the webhook's secret. Exported
// because the self-hosting guidance documents this construction and receivers
// verify it with off-the-shelf Standard Webhooks libraries; keeping one Go
// definition beside a pinned vector means the documented construction and the
// shipped signer cannot drift.
func Sign(key []byte, id string, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, key)
	// Written in pieces rather than concatenated: identical bytes, no copy
	// of a body that may be kilobytes.
	mac.Write([]byte(id))
	mac.Write([]byte("."))
	mac.Write([]byte(strconv.FormatInt(timestamp, 10)))
	mac.Write([]byte("."))
	mac.Write(body)
	return SignatureVersion + "," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
}
