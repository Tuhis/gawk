package store

import (
	"testing"

	"github.com/Tuhis/gawk/gawk-server/events"
)

// A removal is not somebody leaving (docs/100 D13): the feed says who it
// happened to, like the other reasons that are the room acting on a person.
func TestSummarizeActivityNamesARemoval(t *testing.T) {
	got := SummarizeActivity(EventRoomParticipantLeft, "key", map[string]any{
		"displayCode": "ABC-DEF", "nickname": "guest", "reason": events.ParticipantLeftRemoved,
	})
	left := SummarizeActivity(EventRoomParticipantLeft, "key", map[string]any{
		"displayCode": "ABC-DEF", "nickname": "guest",
	})
	if got == left {
		t.Fatalf("a removal reads as a plain departure: %q", got)
	}
}
