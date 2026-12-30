package notify

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-admin/internal/store"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// R100 (docs/103 D13): a report event carries the incident and its target
// through the store's closed accessor, validates against its schema, links
// to the incident, and never carries the reporter.

func reportRow(typ string, extra map[string]any) store.Event {
	payload := map[string]any{
		store.PayloadIncidentID: 17,
		// One category the contract knows, one it does not: the accessor
		// keeps the first and drops the second rather than forwarding it.
		store.PayloadCategories:     []string{"spam", "harassment", "<script>"},
		store.PayloadCount:          3,
		store.PayloadReporters:      2,
		store.PayloadTargetKind:     "person",
		store.PayloadBroadcastIDs:   []string{"ABC234", "not-an-id", "CAM789"},
		store.PayloadRoom:           "r7k3mx",
		store.PayloadTargetNickname: "Alice",
		store.PayloadNote:           "keeps spamming",
	}
	for k, v := range extra {
		payload[k] = v
	}
	raw, _ := json.Marshal(payload)
	return store.Event{ID: 5, Type: typ, Actor: "system", OccurredAt: time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC),
		BroadcastID: "ABC234", Payload: raw}
}

func TestReportEventsCarryTheIncidentThroughClosedAccessors(t *testing.T) {
	for _, tc := range []struct {
		row   string
		extra map[string]any
	}{
		{store.EventReportReceived, nil},
		{store.EventReportReminded, map[string]any{store.PayloadReminder: 2, store.PayloadFirstReportAt: "2026-12-24T10:00:00Z"}},
		{store.EventReportResolved, map[string]any{store.PayloadResolution: "removed_banned"}},
		{store.EventReportResolved, map[string]any{store.PayloadResolution: "dismissed", store.PayloadReason: "not_a_violation"}},
	} {
		t.Run(tc.row, func(t *testing.T) {
			body := render(t, reportRow(tc.row, tc.extra), "https://admin.example.com")
			envelope, data := decode(t, body)
			typ, _ := events.ModerationType(tc.row)
			validateData(t, typ, data)
			if envelope["subject"] != "r7k3mx" {
				t.Errorf("subject = %v, want the room code", envelope["subject"])
			}
			if data["portalUrl"] != "https://admin.example.com/#/reports/17" {
				t.Errorf("portalUrl = %v", data["portalUrl"])
			}
			cats, _ := json.Marshal(data["categories"])
			if string(cats) != `["harassment","spam"]` {
				t.Errorf("categories = %s, want the known ones in contract order", cats)
			}
			ids, _ := json.Marshal(data["broadcastIds"])
			if string(ids) != `["ABC234","CAM789"]` {
				t.Errorf("broadcastIds = %s", ids)
			}
			if data["count"] != float64(3) || data["reporters"] != float64(2) || data["targetNickname"] != "Alice" || data["note"] != "keeps spamming" {
				t.Errorf("incident fields: %v", data)
			}
		})
	}
}

// A standalone stream's report is about the stream: no room, the first
// broadcast ID is the subject.
func TestAStreamReportIsAboutItsStream(t *testing.T) {
	ev := reportRow(store.EventReportReceived, map[string]any{store.PayloadRoom: "", store.PayloadTargetKind: "stream"})
	envelope, data := decode(t, render(t, ev, ""))
	if envelope["subject"] != "ABC234" {
		t.Errorf("subject = %v", envelope["subject"])
	}
	if _, ok := data["roomCode"]; ok {
		t.Errorf("roomCode present on a standalone report: %v", data)
	}
	validateData(t, events.TypeReportReceived, data)
}

// TestAReportEventWithoutItsIncidentIsRefused: the incident, its categories
// and its target kind are required with no safe default, and a resolved
// incident needs its resolution.
func TestAReportEventWithoutItsIncidentIsRefused(t *testing.T) {
	for _, ev := range []store.Event{
		reportRow(store.EventReportReceived, map[string]any{store.PayloadIncidentID: 0}),
		reportRow(store.EventReportReceived, map[string]any{store.PayloadCategories: []string{"<script>"}}),
		reportRow(store.EventReportReminded, map[string]any{store.PayloadTargetKind: "someone"}),
		reportRow(store.EventReportResolved, map[string]any{store.PayloadResolution: "vanished"}),
	} {
		if got, err := buildEvent(ev, ""); err == nil {
			t.Errorf("%s: built %+v, want a refusal", ev.Type, got)
		}
	}
}

// TestAReportRowWithoutASummaryGetsOne: the fallback names the target from
// the closed payload, and nothing about the reporter.
func TestAReportRowWithoutASummaryGetsOne(t *testing.T) {
	for _, row := range []string{store.EventReportReceived, store.EventReportReminded} {
		ev := reportRow(row, map[string]any{"reporterNickname": poisonReporterNick})
		_, data := decode(t, render(t, ev, ""))
		summary, _ := data["summary"].(string)
		if !strings.Contains(summary, "Alice") || strings.Contains(summary, poisonReporterNick) {
			t.Errorf("%s fallback summary = %q", row, summary)
		}
	}
}
