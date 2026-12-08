package roomsrv

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/events"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A removal (docs/100 D13) is a departure on the bus like any other, so its
// reason has to be one the event's schema names: a consumer that validates
// `data` against `dataschema` would otherwise reject the event outright
// (docs/52 D6 (b): a closed vocabulary may grow, in the contract).
func TestRemoveLeavesWithAReasonTheContractNames(t *testing.T) {
	rec := &busRecorder{}
	f := newFixture(t, func(o *Options) {
		askOpts(o)
		o.Ask.Store = &fakeAskStore{}
		o.OnEvent = rec.hook
		o.Obfuscate = func(s string) string { return "key-" + s }
	})
	res := f.mintAskCall(t)
	creator, cc, _ := f.creatorJoin(t, res, askCaps)
	_, pass := askAfterState(t, cc)
	guest, gc, err := f.joinAs(t, res.Code, "guest", askCaps, JoinCreds{Pass: hexOf(pass)})
	if err != nil {
		t.Fatal(err)
	}
	gc.nextState(t)

	creator.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandRemove, ParticipantID: guest.ID()})
	gc.nextEvent(t, wire.RoomEventRemoved)
	waitClosed(t, gc)
	guest.Leave() // what the transport does once the session is closed

	left := rec.only(events.TypeRoomParticipantLeft)
	if len(left) != 1 {
		t.Fatalf("got %d room.participant_left, want 1: %v", len(left), rec.types())
	}
	reason := left[0].Data.(events.RoomParticipantLeftData).Reason
	if reason != events.ParticipantLeftRemoved {
		t.Errorf("reason = %q, want %q", reason, events.ParticipantLeftRemoved)
	}

	raw, err := events.Schema(events.TypeRoomParticipantLeft)
	if err != nil {
		t.Fatal(err)
	}
	var schema struct {
		Properties struct {
			Reason struct {
				Enum []string `json:"enum"`
			} `json:"reason"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(raw, &schema); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(schema.Properties.Reason.Enum, reason) {
		t.Errorf("reason %q is not in the schema's vocabulary %v", reason, schema.Properties.Reason.Enum)
	}
}
