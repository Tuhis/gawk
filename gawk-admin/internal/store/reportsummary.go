package store

import (
	"fmt"
	"strings"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// The sentences of the R100 report events (docs/103 D13). They name the
// TARGET — by nickname, room code and broadcast ID, as every summary names
// its subject since docs/52 D9 — and never a reporter: the summary goes
// wherever the event goes, and the reporter's nickname and hash do not
// (OD16).

// SummarizeReportReceived is the page: who was reported, for what, by how
// many, and the newest note in the reporter's own words.
func SummarizeReportReceived(r ReportIncident) string {
	s := fmt.Sprintf("report about %s (%s): %s from %s",
		reportTarget(r), strings.Join(r.Categories, ", "), plural(r.Count, "report"), plural(r.Reporters, "reporter"))
	if r.Note != "" {
		s += " — \"" + r.Note + "\""
	}
	return s
}

// SummarizeReportReminded is the re-page (D14).
func SummarizeReportReminded(r ReportIncident, age time.Duration) string {
	return fmt.Sprintf("report about %s is still unacknowledged after %s (reminder %d; %s)",
		reportTarget(r), age.Round(time.Minute), r.Reminders, plural(r.Count, "report"))
}

// SummarizeReportResolved is how an incident ended (D12).
func SummarizeReportResolved(r ReportIncident, resolution, reason, actor string) string {
	what := "report about " + reportTarget(r) + " resolved by " + actorOrOperator(actor) + ": "
	switch resolution {
	case events.ReportResolutionDismissed:
		if reason != "" {
			return what + "dismissed (" + reason + ")"
		}
		return what + "dismissed"
	case events.ReportResolutionKilled:
		return what + "the broadcast was killed"
	case events.ReportResolutionBanned:
		return what + "banned"
	case events.ReportResolutionRemoved:
		return what + "removed from the room"
	case events.ReportResolutionRemovedBanned:
		return what + "removed from the room and banned"
	default:
		return what + resolution
	}
}

// reportTarget names what an incident is about.
func reportTarget(r ReportIncident) string {
	room := ""
	if r.RoomCode != "" {
		room = " in room " + r.RoomCode
	}
	switch r.TargetKind {
	case events.ReportTargetPerson:
		if r.TargetNickname != "" {
			return r.TargetNickname + room
		}
		return "a person" + room
	case events.ReportTargetVoiceUser:
		name := r.VoiceName
		if name == "" {
			name = r.TargetNickname
		}
		if name == "" {
			name = "a voice user"
		}
		return name + " on the voice server" + room
	default:
		if len(r.BroadcastIDs) > 0 {
			return "stream " + r.BroadcastIDs[0] + room
		}
		return "a stream" + room
	}
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}

// SummarizeReportFallback is the sentence for a report row that carries none
// of its own — some future producer's — built only from the closed payload,
// so it names the target as the event does and nothing else.
func SummarizeReportFallback(rowType string, p ReportPayload) string {
	r := ReportIncident{ID: p.IncidentID, TargetKind: p.TargetKind, BroadcastIDs: p.BroadcastIDs, RoomCode: p.RoomCode,
		TargetNickname: p.TargetNickname, Categories: p.Categories, Count: p.Count, Reporters: p.Reporters, Reminders: p.Reminder}
	switch rowType {
	case EventReportReminded:
		return "report about " + reportTarget(r) + " is still unacknowledged"
	case EventReportResolved:
		return SummarizeReportResolved(r, p.Resolution, p.Reason, "")
	default:
		r.Note = ""
		return SummarizeReportReceived(r)
	}
}
