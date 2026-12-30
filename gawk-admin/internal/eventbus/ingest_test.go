package eventbus

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/store"
	"github.com/Tuhis/gawk/gawk-admin/internal/store/storetest"
	"github.com/Tuhis/gawk/gawk-admin/internal/testwait"
	"github.com/Tuhis/gawk/gawk-server/events"
)

// The event → row mapping (docs/51 D5) without a database in the way. It is
// the part of this milestone with judgement in it: which types become rows,
// which category each row is, and which of the contract's properties the row
// carries.
//
// The property names come from R51's schemas, and reading the wrong one fails
// silently — a row that names nothing — so these tests spell the payloads the
// way the contract does.

func busEvent(t *testing.T, typ, subject string, data any) Event {
	t.Helper()
	at := time.Date(2026, 9, 18, 9, 30, 0, 0, time.UTC)
	body, err := events.Marshal(events.New(typ, "pod-a:1051", events.SourceRelay("pod-a"), subject, at, data))
	if err != nil {
		t.Fatal(err)
	}
	ev, err := decode(body)
	if err != nil {
		t.Fatal(err)
	}
	return ev
}

func payloadOf(t *testing.T, row store.Event) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(row.Payload, &out); err != nil {
		t.Fatalf("row payload is not an object: %v", err)
	}
	return out
}

// TestActivityRowNamesTheRoom: a room event's row must carry the room's code
// and key under the keys the portal renders rooms by. This is where reading
// "code" instead of the contract's "roomCode" would show up.
func TestActivityRowNamesTheRoom(t *testing.T) {
	ev := busEvent(t, events.TypeRoomParticipantJoined, "pf4tzn",
		events.RoomParticipantJoinedData{
			RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", ParticipantID: 7,
			Nickname: "tuhis", ClientKind: events.ClientKindWebBroadcaster,
		})

	row, stored := activityRow(ev)
	if !stored {
		t.Fatal("a participant join is a stored activity row")
	}
	if row.Type != store.EventRoomParticipantJoined || row.Category != store.CategoryActivity {
		t.Errorf("row = %+v", row)
	}
	if row.Actor != "system" {
		t.Errorf("actor = %q, want system: nobody in the portal did this", row.Actor)
	}
	if !row.OccurredAt.Equal(ev.Time) {
		t.Errorf("occurredAt = %v, want the event's own time %v", row.OccurredAt, ev.Time)
	}
	p := payloadOf(t, row)
	if p[store.PayloadRoom] != "pf4tzn" {
		t.Errorf("payload %q = %v, want the raw room code", store.PayloadRoom, p[store.PayloadRoom])
	}
	if p[store.PayloadRoomKey] != "aa11bb22cc33" {
		t.Errorf("payload %q = %v", store.PayloadRoomKey, p[store.PayloadRoomKey])
	}
	summary, _ := p[store.PayloadSummary].(string)
	if !strings.Contains(summary, "tuhis") {
		t.Errorf("summary = %q, want the nickname in it", summary)
	}
	// The whole CloudEvent is kept verbatim: the row IS the record of what
	// arrived, and the webhook projection is a separate step (docs/52 D4).
	if _, ok := p["event"]; !ok {
		t.Error("the payload does not carry the event verbatim")
	}
}

// TestActivityRowNamesTheBroadcast: the broadcast half of the same rule.
func TestActivityRowNamesTheBroadcast(t *testing.T) {
	ev := busEvent(t, events.TypeBroadcastStarted, "K7M2Q9",
		events.BroadcastStartedData{
			BroadcastID: "K7M2Q9", BroadcastKey: "3f9a1c4e7b2d",
			Role: events.RoleOrigin, StartedAt: "2026-09-18T09:30:00Z",
		})

	row, stored := activityRow(ev)
	if !stored {
		t.Fatal("a broadcast start is a stored activity row")
	}
	if row.BroadcastID != "K7M2Q9" {
		t.Errorf("broadcastId = %q, want the raw ID from the event", row.BroadcastID)
	}
	if row.BroadcastKey != "3f9a1c4e7b2d" {
		t.Errorf("broadcastKey = %q, want the event's broadcastKey, not its cleartext subject", row.BroadcastKey)
	}
}

// TestRoomEventNamingABroadcastIsStoredUnderTheRoom: room.attached,
// room.detached and room.attachment_updated carry BOTH keys. Before docs/52
// D9 the row's key column came from `subject`, which for a room event is the
// room; reading it from `data` must keep that, or anything that looks up a
// room's activity by the room's key stops finding its attachments.
func TestRoomEventNamingABroadcastIsStoredUnderTheRoom(t *testing.T) {
	for _, tc := range []struct {
		typ  string
		data any
	}{
		{events.TypeRoomAttached, events.RoomAttachedData{
			RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", BroadcastID: "K7M2Q9", BroadcastKey: "3f9a1c4e7b2d"}},
		{events.TypeRoomDetached, events.RoomDetachedData{
			RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", BroadcastID: "K7M2Q9", BroadcastKey: "3f9a1c4e7b2d"}},
	} {
		t.Run(tc.typ, func(t *testing.T) {
			row, stored := activityRow(busEvent(t, tc.typ, "pf4tzn", tc.data))
			if !stored {
				t.Fatal("not stored")
			}
			if row.BroadcastKey != "aa11bb22cc33" {
				t.Errorf("key column = %q, want the ROOM's key: the event is about the room", row.BroadcastKey)
			}
			if p := payloadOf(t, row); p[store.PayloadRoomKey] != "aa11bb22cc33" {
				t.Errorf("payload roomKey = %v", p[store.PayloadRoomKey])
			}
		})
	}
}

// TestDeltasAndUnknownTypesAreNotRows: the two coalesced types update the live
// view, and a type from a newer relay is unknown rather than an error. Neither
// becomes a row.
func TestDeltasAndUnknownTypesAreNotRows(t *testing.T) {
	for _, typ := range []string{
		events.TypeBroadcastViewers,
		events.TypeRoomAttachmentUpdated,
		"fi.ioio.gawk.room.something_newer",
	} {
		ev := busEvent(t, typ, "aa11bb22cc33", map[string]any{"roomKey": "aa11bb22cc33"})
		if _, stored := activityRow(ev); stored {
			t.Errorf("%s became a row", typ)
		}
	}
}

// TestRoomClosedBecomesTheSweepsRow is docs/51 D5's mapping: the relay's
// room.closed is recorded as the MODERATION room.ended the reconciler's sweep
// used to write, with the relay's reason attached — which is what lets the
// sweep be retired without a webhook receiver seeing any change.
func TestRoomClosedBecomesTheSweepsRow(t *testing.T) {
	ev := busEvent(t, events.TypeRoomClosed, "aa11bb22cc33",
		events.RoomClosedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33",
			Kind: events.RoomKindDynamic, Reason: events.RoomClosedGrace})

	row := roomClosedRow(ev)
	if row.Type != store.EventRoomEnded {
		t.Errorf("type = %q, want the store's own room.ended", row.Type)
	}
	if row.Category != store.CategoryModeration {
		t.Errorf("category = %q: this row is the audit trail's, not activity's", row.Category)
	}
	if row.Actor != "system" {
		t.Errorf("actor = %q, want system", row.Actor)
	}
	p := payloadOf(t, row)
	if p[store.PayloadRoom] != "pf4tzn" || p[store.PayloadRoomKey] != "aa11bb22cc33" {
		t.Errorf("payload = %v", p)
	}
	if p[store.PayloadReason] != events.RoomClosedGrace {
		t.Errorf("reason = %v, want the relay's own", p[store.PayloadReason])
	}
	// The sweep's row always named the kind, and the sentence it renders says
	// it ("a dynamic room ended"). Dropping it would make the replacement read
	// worse than the poll it replaced.
	if p[store.PayloadRoomKind] != events.RoomKindDynamic {
		t.Errorf("kind = %v, want the kind the sweep always wrote", p[store.PayloadRoomKind])
	}
	if summary, _ := p[store.PayloadSummary].(string); summary == "" {
		t.Error("no summary: every receiver is promised one sentence")
	}
	// It names the room, as the delivery does since docs/52 D9 — by its
	// display code when the event carries one, else by the code.
	if summary, _ := p[store.PayloadSummary].(string); !strings.Contains(summary, "pf4tzn") && !strings.Contains(summary, "PF4TZN") {
		t.Errorf("summary %q does not name the room", summary)
	}
}

// TestEveryStoredTypeSummarises: a row whose summary is its own type string is
// a row nobody can read in a notification.
func TestEveryStoredTypeSummarises(t *testing.T) {
	for _, rowType := range store.ActivityEventTypes() {
		summary := store.SummarizeActivity(rowType, "aa11bb22cc33", map[string]any{
			"nickname": "tuhis", "kind": events.RoomKindDynamic, "reason": events.BroadcastEndedGC,
		})
		if summary == rowType {
			t.Errorf("%s has no summary sentence of its own", rowType)
		}
		if strings.Contains(summary, "%!") {
			t.Errorf("%s summary is malformed: %q", rowType, summary)
		}
	}
}

// fakeRows stands in for the store: the dedup rule and the wake-the-dispatcher
// rule are the parts worth testing, and neither is about Postgres.
type fakeRows struct {
	appended  []store.Event
	sources   []string
	inserted  bool
	roomEnded bool
	since     time.Time
	err       error
}

func (f *fakeRows) AppendBusEvent(_ context.Context, e store.Event, source string, _ []store.ConfigWebhook) (bool, error) {
	f.appended = append(f.appended, e)
	f.sources = append(f.sources, source)
	return f.inserted, f.err
}

func (f *fakeRows) RoomEndedSince(_ context.Context, _ string, since time.Time) (bool, error) {
	f.since = since
	return f.roomEnded, f.err
}

// TestIngestDedupsAgainstTheOperatorsOwnRow is docs/51 D5's other half: the
// portal records room.ended inline when an operator ends a room, and the relay
// then publishes room.closed for the same end. Recording both would page every
// webhook twice for one event.
func TestIngestDedupsAgainstTheOperatorsOwnRow(t *testing.T) {
	ev := busEvent(t, events.TypeRoomClosed, "aa11bb22cc33",
		events.RoomClosedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", Reason: events.RoomClosedOperator})

	now := time.Date(2026, 9, 18, 12, 0, 0, 0, time.UTC)
	rows := &fakeRows{roomEnded: true}
	ing := &StoreIngester{Store: rows, RoomDedupWindow: 5 * time.Minute, Now: func() time.Time { return now }}

	inserted, err := ing.Ingest(t.Context(), ev)
	if err != nil || inserted {
		t.Fatalf("inserted=%v err=%v, want no second row", inserted, err)
	}
	if len(rows.appended) != 0 {
		t.Errorf("wrote %d rows for an end the portal already recorded", len(rows.appended))
	}
	if want := now.Add(-5 * time.Minute); !rows.since.Equal(want) {
		t.Errorf("dedup window looked back to %v, want %v", rows.since, want)
	}

	// With no such row, the same event IS recorded.
	rows.roomEnded, rows.inserted = false, true
	if inserted, err = ing.Ingest(t.Context(), ev); err != nil || !inserted {
		t.Fatalf("inserted=%v err=%v, want the row", inserted, err)
	}
	if len(rows.appended) != 1 || rows.appended[0].Type != store.EventRoomEnded {
		t.Fatalf("appended %+v", rows.appended)
	}
	if rows.sources[0] != ev.ID {
		t.Errorf("source = %q, want the CloudEvents id — the dedup key", rows.sources[0])
	}
}

// TestIngestWakesTheDispatcherOnlyOnAWrite: a duplicate must not kick the
// webhook loop, and a real row must.
func TestIngestWakesTheDispatcherOnlyOnAWrite(t *testing.T) {
	ev := busEvent(t, events.TypeRoomParticipantJoined, "pf4tzn",
		events.RoomParticipantJoinedData{RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33", ParticipantID: 7})

	woken := 0
	rows := &fakeRows{inserted: false}
	ing := &StoreIngester{Store: rows, Notify: func() { woken++ }}
	if _, err := ing.Ingest(t.Context(), ev); err != nil {
		t.Fatal(err)
	}
	if woken != 0 {
		t.Errorf("a duplicate woke the dispatcher %d times", woken)
	}

	rows.inserted = true
	if _, err := ing.Ingest(t.Context(), ev); err != nil {
		t.Fatal(err)
	}
	if woken != 1 {
		t.Errorf("a written row woke the dispatcher %d times, want 1", woken)
	}
}

// TestIngestSkipsWhatItDoesNotStore: a delta reaches the store not at all.
func TestIngestSkipsWhatItDoesNotStore(t *testing.T) {
	ev := busEvent(t, events.TypeBroadcastViewers, "3f9a1c4e7b2d",
		events.BroadcastViewersData{BroadcastKey: "3f9a1c4e7b2d", Role: events.RoleOrigin, ViewersLocal: 42})
	rows := &fakeRows{inserted: true}
	ing := &StoreIngester{Store: rows}
	inserted, err := ing.Ingest(t.Context(), ev)
	if err != nil || inserted {
		t.Fatalf("inserted=%v err=%v, want a delta to be stored nowhere", inserted, err)
	}
	if len(rows.appended) != 0 {
		t.Errorf("a delta reached the store: %+v", rows.appended)
	}
}

// TestSummariesTellTheReasonsApart: three of the four ways a session ends are
// not departures, and a feed that rendered them all as "left" would read as an
// exodus every time a pod rolls.
func TestSummariesTellTheReasonsApart(t *testing.T) {
	seen := map[string]bool{}
	for _, reason := range []string{
		events.ParticipantLeft,
		events.ParticipantLeftTimeout,
		events.ParticipantLeftRoomEnded,
		events.ParticipantLeftHomeMoved,
	} {
		summary := store.SummarizeActivity(store.EventRoomParticipantLeft, "aa11bb22cc33",
			map[string]any{"nickname": "tuhis", "reason": reason})
		if seen[summary] {
			t.Errorf("reason %q reads the same as another: %q", reason, summary)
		}
		seen[summary] = true
	}
}

// TestHomeChangedSummaryNamesThePodItCameFrom: the one fact an operator
// reading the feed wants from a re-home is where the room went, and from
// where.
func TestHomeChangedSummaryNamesThePodItCameFrom(t *testing.T) {
	with := store.SummarizeActivity(store.EventRoomHomeChanged, "aa11bb22cc33",
		map[string]any{"previousPod": "relay-1"})
	if !strings.Contains(with, "relay-1") {
		t.Errorf("summary = %q, want the previous pod named", with)
	}
	without := store.SummarizeActivity(store.EventRoomHomeChanged, "aa11bb22cc33", map[string]any{})
	if without == "" || strings.Contains(without, "relay-1") {
		t.Errorf("summary without a previous pod = %q", without)
	}
}

// TestStoppedEndSaysTheBroadcasterStopped: R78's `stopped` reason (docs/79
// D10) reads as the broadcaster's own act, not as a GC or a kill.
func TestStoppedEndSaysTheBroadcasterStopped(t *testing.T) {
	got := store.SummarizeActivity(store.EventBroadcastEnded, "aa11bb22cc33",
		map[string]any{"reason": events.BroadcastEndedStopped})
	if want := "broadcast aa11bb22cc33 was stopped by its broadcaster"; got != want {
		t.Errorf("summary = %q, want %q", got, want)
	}
}

// TestHomeChangedIsStored: a room moving pods is a discrete, low-rate fact
// worth a row — unlike the coalesced deltas.
func TestHomeChangedIsStored(t *testing.T) {
	ev := busEvent(t, events.TypeRoomHomeChanged, "aa11bb22cc33",
		events.RoomHomeChangedData{
			RoomCode: "pf4tzn", RoomKey: "aa11bb22cc33",
			Kind: events.RoomKindDynamic, PreviousPod: "relay-1",
		})
	row, stored := activityRow(ev)
	if !stored {
		t.Fatal("room.home_changed is not stored")
	}
	if row.Type != store.EventRoomHomeChanged || row.Category != store.CategoryActivity {
		t.Errorf("row = %+v", row)
	}
	if p := payloadOf(t, row); p[store.PayloadRoom] != "pf4tzn" {
		t.Errorf("payload does not name the room: %v", p)
	}
}

// R89 CM7 (docs/93 D12, OD20): a camera's start and stop are ingested like
// any broadcast's, keep the kind in the verbatim event a webhook or a bot
// reads, and are named as a camera in the feed, so the portal does not read
// as a stream starting every time someone turns a camera on.
func TestACameraIsNamedAsOne(t *testing.T) {
	started := busEvent(t, events.TypeBroadcastStarted, "K7M2Q9", events.BroadcastStartedData{
		BroadcastID: "K7M2Q9", BroadcastKey: "3f9a1c4e7b2d", Role: events.RoleOrigin,
		StartedAt: "2026-09-18T09:30:00Z", Kind: events.BroadcastKindCamera,
	})
	row, stored := activityRow(started)
	if !stored || row.Type != store.EventBroadcastStarted || row.BroadcastID != "K7M2Q9" {
		t.Fatalf("row = %+v, stored %v", row, stored)
	}
	if got := row.PayloadString(store.PayloadSummary); got != "camera K7M2Q9 started" {
		t.Errorf("summary = %q", got)
	}
	var payload struct {
		Event struct {
			Data map[string]any `json:"data"`
		} `json:"event"`
	}
	if err := json.Unmarshal(row.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Event.Data["kind"] != events.BroadcastKindCamera {
		t.Errorf("the stored event lost its kind: %v", payload.Event.Data)
	}

	for data, want := range map[string]string{
		events.BroadcastEndedStopped: "camera K7M2Q9 was turned off",
		events.BroadcastEndedKilled:  "camera K7M2Q9 was ended by an operator",
		events.BroadcastEndedGC:      "camera K7M2Q9 ended",
	} {
		got := store.SummarizeActivity(store.EventBroadcastEnded, "K7M2Q9",
			map[string]any{"reason": data, "kind": events.BroadcastKindCamera})
		if got != want {
			t.Errorf("ended (%s) = %q, want %q", data, got, want)
		}
	}
	// A stream's sentences are what they were, and a room event's own `kind`
	// (static or dynamic) is never read as a broadcast's.
	if got := store.SummarizeActivity(store.EventBroadcastStarted, "K7M2Q9", map[string]any{}); got != "broadcast K7M2Q9 started" {
		t.Errorf("stream start = %q", got)
	}
	if got := store.SummarizeActivity(store.EventRoomOpened, "r7k3mx", map[string]any{"kind": "camera"}); strings.Contains(got, "camera r7k3mx") {
		t.Errorf("a room event was named as a camera: %q", got)
	}
}

// A nickname may hold a NUL: it is valid UTF-8, so the relay lets it through.
// Postgres takes it in neither text nor jsonb, and an event it always refuses
// is redelivered for a day, with the feed reported behind all the while.
func TestAnEventWithANULIsStored(t *testing.T) {
	ev, err := decode([]byte(`{"id":"pod-a:1","source":"relay","type":"` + events.TypeRoomParticipantJoined + `","subject":"friday",` +
		`"time":"2026-12-30T12:00:00Z","data":{"roomCode":"friday","roomKey":"3f9a","nickname":"Mal\u0000ory","n":12345678901234567890,"path":"C:\\u0000"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := ev.str(keyNickname); got != "Malory" {
		t.Errorf("nickname = %q", got)
	}
	// Only the NUL goes: an escaped backslash before "u0000" is not one, and
	// a number keeps its digits.
	if got := ev.str("path"); got != `C:\u0000` {
		t.Errorf("path = %q", got)
	}
	if !strings.Contains(string(ev.Raw), "12345678901234567890") {
		t.Errorf("raw = %s", ev.Raw)
	}

	s := storetest.New(t)
	in := &StoreIngester{Store: s}
	if inserted, err := in.Ingest(t.Context(), ev); err != nil || !inserted {
		t.Fatalf("inserted = %v, err = %v", inserted, err)
	}
}

// An event Postgres will never take is dropped once, loudly, instead of being
// retried for a day with the feed reported behind. What follows it is stored.
func TestAnUnstorableEventIsDroppedAndCounted(t *testing.T) {
	url := runNATS(t)
	c := leading(t, url, &StoreIngester{Store: storetest.New(t)})
	outcomes := recordOutcomes(c)
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); _ = c.Run(ctx) }()
	defer func() { cancel(); <-done }()

	// Half an emoji: the relay's own encoder never writes one.
	publish(t, url, "pod-a:1", events.TypeRoomParticipantJoined, "friday",
		json.RawMessage(`{"roomCode":"friday","roomKey":"3f9a","nickname":"\ud83d"}`))
	publish(t, url, "pod-a:2", events.TypeRoomParticipantJoined, "friday",
		json.RawMessage(`{"roomCode":"friday","roomKey":"3f9a","nickname":"Alice"}`))
	testwait.Until(t, "both to be acked", func() bool {
		info, err := c.consumerInfo(ctx)
		return err == nil && info.AckFloor.Stream == 2
	})
	for outcome, want := range map[string]int{"unstorable": 1, "stored": 1, "redeliver": 0} {
		if got := outcomes.count(outcome); got != want {
			t.Errorf("%s = %d, want %d", outcome, got, want)
		}
	}
}
