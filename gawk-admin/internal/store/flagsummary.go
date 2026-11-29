package store

import (
	"fmt"
	"strings"
	"time"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/screening"
)

// The sentences of the R40 events (docs/71 D16). They name the broadcast by its
// raw ID, as every summary does since docs/52 D9, and never anything a
// delivery does not already carry.

// SummarizeContentFlagRaised is the page: what tripped, and what to do. It
// names the labels that fired, so the page says what was seen without a trip
// to the portal.
//
// kind is the flag's kind, here and in the three below: a camera is named as
// one, so whoever is paged knows they are about to look at a person's camera
// and not a game (docs/93 D12).
func SummarizeContentFlagRaised(broadcastID, kind string, labels []string, flagged, samples int, peak float64, returned bool) string {
	what := flaggedName(broadcastID, kind)
	if returned {
		// docs/72 D4: said first, because it changes what the page asks for.
		what += ", which returned after review"
	}
	return fmt.Sprintf("content flag raised on %s: %d of %d samples flagged%s, peak score %.2f — join and judge it",
		what, flagged, samples, labelList(labels), peak)
}

// SummarizeContentFlagObserved is the calibration notice (D19).
func SummarizeContentFlagObserved(broadcastID, kind string, labels []string, flagged, samples int, peak float64) string {
	return fmt.Sprintf("observe mode would have flagged %s: %d of %d samples%s, peak score %.2f",
		flaggedName(broadcastID, kind), flagged, samples, labelList(labels), peak)
}

// labelList is " (A, B)", or nothing for no labels. The labels are the
// validated closed vocabulary of screening.ContentFlag (upper-case detector
// names, at most screening.MaxLabels), so they are printed as they are.
func labelList(labels []string) string {
	if len(labels) == 0 {
		return ""
	}
	return " (" + strings.Join(labels, ", ") + ")"
}

// SummarizeContentFlagReminded is the re-page (D9). The signal is spelled out
// because "the sampler has gone quiet" asks for a different response from
// "it is still on screen".
func SummarizeContentFlagReminded(broadcastID, kind string, reminder int, age time.Duration, signal string) string {
	state := "the signal is still live"
	if signal == events.ContentFlagSignalUnknown {
		state = "the sampler has gone quiet"
	}
	return fmt.Sprintf("content flag on %s is still unacknowledged after %s (reminder %d; %s)",
		flaggedName(broadcastID, kind), age.Round(time.Minute), reminder, state)
}

// SummarizeContentFlagResolved is how a flag ended.
func SummarizeContentFlagResolved(broadcastID, kind, resolution, reason, actor string) string {
	what := "content flag on " + flaggedName(broadcastID, kind)
	ended := "the broadcast"
	if kind == screening.KindCamera {
		ended = "the camera"
	}
	switch resolution {
	case events.ContentFlagResolutionCleared:
		return what + " resolved: the signal cleared"
	case events.ContentFlagResolutionDismissed:
		return what + " was dismissed by " + actorOrOperator(actor)
	case events.ContentFlagResolutionKilled:
		return what + " resolved: " + ended + " was killed by " + actorOrOperator(actor)
	case events.ContentFlagResolutionAutoKilled:
		if reason != "" {
			return what + " resolved: killed automatically (" + reason + ")"
		}
		return what + " resolved: killed automatically"
	case events.ContentFlagResolutionEnded:
		return what + " resolved: " + ended + " ended"
	default:
		return what + " resolved"
	}
}

// SummarizeRoomScreening is room.screening_changed's sentence (D11).
func SummarizeRoomScreening(kind, name, actor string, exempt bool) string {
	what := "a room"
	switch {
	case kind != "" && name != "":
		what = kind + " room " + name
	case name != "":
		what = "room " + name
	}
	if exempt {
		return what + " was exempted from content screening by " + actorOrOperator(actor)
	}
	return what + " is screened again, by " + actorOrOperator(actor)
}

// flaggedName names what a flag is on: "camera ABC234" for a room camera,
// "broadcast ABC234" for a stream or a kind this build does not know.
func flaggedName(id, kind string) string {
	if kind != screening.KindCamera {
		return broadcastName(id)
	}
	if id == "" {
		return "a camera"
	}
	return "camera " + id
}

func broadcastName(id string) string {
	if id == "" {
		return "a broadcast"
	}
	return "broadcast " + id
}
