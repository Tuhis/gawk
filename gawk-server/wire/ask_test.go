package wire

import (
	"bytes"
	"encoding/hex"
	"errors"
	"reflect"
	"strings"
	"testing"
)

// Golden vectors for R97's records (docs/100 §5.3, §5.4, §5.11, chunks AJ1
// and AJ10), computed by hand from the layout comments in room.go and
// roomknock.go. Restated byte-identically in the TS mirror
// (gawk-app/src/transport/wire.test.ts) and the Rust crate
// (gawk-rust-core/crates/wire/tests/golden.rs). Do not regenerate them from
// code; if they change, the wire format changed.
const (
	// RoomHello asking for voice, cameras and Ask to join: wantCaps 0x0e.
	goldenRoomHelloAskHex = "011301010e057475686973"

	// RoomEvent KnockQueue at seq 7: Mikko (knock 3, 12 s) and Sanna
	// (knock 5, declined before, 125 s).
	//
	//   01 15 00 00 00 07 80
	//   02                       count = 2
	//     00 03 00 00 0c           knockID 3, flags 0, waited 12
	//     05 4d 69 6b 6b 6f        "Mikko"
	//     00 05 01 00 7d           knockID 5, asked before, waited 125
	//     05 53 61 6e 6e 61        "Sanna"
	goldenKnockQueueHex = "0115" + "00000007" + "80" + "02" +
		"0003" + "00" + "000c" + "054d696b6b6f" +
		"0005" + "01" + "007d" + "0553616e6e61"
	goldenKnockQueueEmptyHex = "0115" + "00000007" + "80" + "00"

	// RoomEvent KnockAnswered at seq 7: knock 3 let in by participant 2.
	goldenKnockAnsweredHex = "0115" + "00000007" + "81" + "0003" + "01" + "0002"

	// RoomEvent AskToJoin at seq 7: on, and you are a keeper.
	goldenAskToJoinHex = "0115" + "00000007" + "82" + "03"

	// RoomEvent Pass at seq 7: pass d0..df.
	goldenPassEventHex = "0115" + "00000007" + "83" + "10" + "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf"

	// RoomEvent Removed at seq 7.
	goldenRemovedHex = "0115" + "00000007" + "84"

	// RoomEvent ShareHandoff at seq 7: ticket aabbcc, claim key e0..ef.
	goldenShareHandoffHex = "0115" + "00000007" + "90" + "03" + "aabbcc" + "e0e1e2e3e4e5e6e7e8e9eaebecedeeef"

	// RoomEvent CompanionKey at seq 7: key f0..ff.
	goldenCompanionKeyHex = "0115" + "00000007" + "91" + "f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff"

	// RoomEvent ShareEnded at seq 7: shared from the browser (1).
	goldenShareEndedHex = "0115" + "00000007" + "92" + "01"

	// RoomCommands.
	goldenAdmitHex        = "0116" + "80" + "0003"
	goldenAdmitAllHex     = "0116" + "80" + "0000"
	goldenDeclineHex      = "0116" + "81" + "0005"
	goldenSetAskToJoinHex = "0116" + "82" + "01"
	goldenRemoveHex       = "0116" + "83" + "0004"
	goldenShareCmdHex     = "0116" + "90"
	goldenClaimShareHex   = "0116" + "91" + "e0e1e2e3e4e5e6e7e8e9eaebecedeeef"

	// RoomKnock records.
	goldenKnockWaitingHex  = "0121" + "00" + "01"
	goldenKnockAdmittedHex = "0121" + "01" + "01" + "10" + "d0d1d2d3d4d5d6d7d8d9dadbdcdddedf"
	goldenKnockDeclinedHex = "0121" + "02" + "01" + "001e"
	goldenKnockBarredHex   = "0121" + "02" + "00" + "0000"
	goldenKnockExpiredHex  = "0121" + "03" + "00"
	goldenKnockEndedHex    = "0121" + "04" + "00"
	goldenKnockRefusedHex  = "0121" + "05" + "00"

	// roomCapMaskBeforeR97 is the capability mask of every parser released
	// before R97: 0x08 is outside it (docs/100 D11).
	roomCapMaskBeforeR97 = RoomCapChat | RoomCapVoice | RoomCapCamera
)

var (
	goldenPass      = []byte{0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf}
	goldenClaimKey  = []byte{0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef}
	goldenCompanion = []byte{0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff}
)

func TestAskAllocations(t *testing.T) {
	if RoomCapAsk != 0x08 || TypeRoomKnock != 0x21 {
		t.Fatal("RoomCapAsk or TypeRoomKnock drifted from docs/100")
	}
	if RoomEventKnockQueue != 0x80 || RoomEventKnockAnswered != 0x81 || RoomEventAskToJoin != 0x82 ||
		RoomEventPass != 0x83 || RoomEventRemoved != 0x84 {
		t.Fatal("admission event kinds drifted from docs/100 §5.4")
	}
	if RoomCommandAdmit != 0x80 || RoomCommandDecline != 0x81 || RoomCommandSetAskToJoin != 0x82 || RoomCommandRemove != 0x83 {
		t.Fatal("admission command kinds drifted from docs/100 §5.4")
	}
	if RoomEventShareHandoff != 0x90 || RoomEventCompanionKey != 0x91 || RoomEventShareEnded != 0x92 ||
		RoomCommandShareHandoff != 0x90 || RoomCommandClaimShare != 0x91 {
		t.Fatal("desktop share kinds drifted from docs/100 §5.11")
	}
	if RoomRejectGone != 8 || RoomDetachReasonRemoved != 4 {
		t.Fatal("reject or detach reasons drifted")
	}
	if CloseCodeRoomRemoved != 4021 || CloseCodeRoomShareEnded != 4022 {
		t.Fatal("close codes drifted from docs/100 D13, D21")
	}
	if RoomPassSize != 16 || MaxRoomKnocks != 32 || ShareClaimKeySize != 16 || CompanionKeySize != 16 || MaxRoomKnockSize != 21 {
		t.Fatal("R97 size constants drifted")
	}
}

func TestGoldenAskEvents(t *testing.T) {
	for _, tc := range []struct {
		name, hex string
		ev        RoomEvent
	}{
		{"queue", goldenKnockQueueHex, RoomEvent{Seq: 7, Kind: RoomEventKnockQueue, Knocks: []RoomKnockEntry{
			{KnockID: 3, Waited: 12, Nickname: "Mikko"},
			{KnockID: 5, Flags: RoomKnockEntryFlagAskedBefore, Waited: 125, Nickname: "Sanna"},
		}}},
		{"queue empty", goldenKnockQueueEmptyHex, RoomEvent{Seq: 7, Kind: RoomEventKnockQueue}},
		{"answered", goldenKnockAnsweredHex, RoomEvent{Seq: 7, Kind: RoomEventKnockAnswered, KnockID: 3, KnockOutcome: RoomKnockOutcomeLetIn, KnockBy: 2}},
		{"ask to join", goldenAskToJoinHex, RoomEvent{Seq: 7, Kind: RoomEventAskToJoin, AskFlags: RoomAskFlagOn | RoomAskFlagKeeper}},
		{"pass", goldenPassEventHex, RoomEvent{Seq: 7, Kind: RoomEventPass, Pass: goldenPass}},
		{"removed", goldenRemovedHex, RoomEvent{Seq: 7, Kind: RoomEventRemoved}},
		{"share handoff", goldenShareHandoffHex, RoomEvent{Seq: 7, Kind: RoomEventShareHandoff, ShareTicket: []byte{0xaa, 0xbb, 0xcc}, ShareClaimKey: goldenClaimKey}},
		{"companion key", goldenCompanionKeyHex, RoomEvent{Seq: 7, Kind: RoomEventCompanionKey, CompanionKey: goldenCompanion}},
		{"share ended", goldenShareEndedHex, RoomEvent{Seq: 7, Kind: RoomEventShareEnded, Reason: RoomShareEndedBrowser}},
	} {
		want := mustHex(t, tc.hex)
		got, err := AppendRoomEvent(nil, tc.ev)
		if err != nil {
			t.Fatalf("%s: AppendRoomEvent: %v", tc.name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s: encoded %x, want %x", tc.name, got, want)
		}
		back, err := ParseRoomEvent(want)
		if err != nil {
			t.Fatalf("%s: ParseRoomEvent: %v", tc.name, err)
		}
		if !reflect.DeepEqual(back, tc.ev) {
			t.Errorf("%s: parsed %+v, want %+v", tc.name, back, tc.ev)
		}
	}
}

func TestGoldenAskCommands(t *testing.T) {
	for _, tc := range []struct {
		name, hex string
		cmd       RoomCommand
	}{
		{"admit", goldenAdmitHex, RoomCommand{Kind: RoomCommandAdmit, KnockID: 3}},
		{"admit all", goldenAdmitAllHex, RoomCommand{Kind: RoomCommandAdmit}},
		{"decline", goldenDeclineHex, RoomCommand{Kind: RoomCommandDecline, KnockID: 5}},
		{"set ask", goldenSetAskToJoinHex, RoomCommand{Kind: RoomCommandSetAskToJoin, AskFlags: RoomAskFlagOn}},
		{"remove", goldenRemoveHex, RoomCommand{Kind: RoomCommandRemove, ParticipantID: 4}},
		{"share handoff", goldenShareCmdHex, RoomCommand{Kind: RoomCommandShareHandoff}},
		{"claim share", goldenClaimShareHex, RoomCommand{Kind: RoomCommandClaimShare, ClaimKey: goldenClaimKey}},
	} {
		want := mustHex(t, tc.hex)
		got, err := AppendRoomCommand(nil, tc.cmd)
		if err != nil {
			t.Fatalf("%s: AppendRoomCommand: %v", tc.name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s: encoded %x, want %x", tc.name, got, want)
		}
		back, err := ParseRoomCommand(want)
		if err != nil {
			t.Fatalf("%s: ParseRoomCommand: %v", tc.name, err)
		}
		if !reflect.DeepEqual(back, tc.cmd) {
			t.Errorf("%s: parsed %+v, want %+v", tc.name, back, tc.cmd)
		}
	}
}

func TestGoldenRoomKnock(t *testing.T) {
	for _, tc := range []struct {
		name, hex string
		k         RoomKnock
	}{
		{"waiting", goldenKnockWaitingHex, RoomKnock{State: RoomKnockWaiting, Answerable: true}},
		{"admitted", goldenKnockAdmittedHex, RoomKnock{State: RoomKnockAdmitted, Answerable: true, Pass: goldenPass}},
		{"declined", goldenKnockDeclinedHex, RoomKnock{State: RoomKnockDeclined, Answerable: true, RetryAfter: 30}},
		{"declined for good", goldenKnockBarredHex, RoomKnock{State: RoomKnockDeclined}},
		{"expired", goldenKnockExpiredHex, RoomKnock{State: RoomKnockExpired}},
		{"ended", goldenKnockEndedHex, RoomKnock{State: RoomKnockEnded}},
		{"refused", goldenKnockRefusedHex, RoomKnock{State: RoomKnockRefused}},
	} {
		want := mustHex(t, tc.hex)
		got, err := AppendRoomKnock(nil, tc.k)
		if err != nil {
			t.Fatalf("%s: AppendRoomKnock: %v", tc.name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s: encoded %x, want %x", tc.name, got, want)
		}
		back, err := ParseRoomKnock(want)
		if err != nil {
			t.Fatalf("%s: ParseRoomKnock: %v", tc.name, err)
		}
		if !reflect.DeepEqual(back, tc.k) {
			t.Errorf("%s: parsed %+v, want %+v", tc.name, back, tc.k)
		}
	}
	if n := len(mustHex(t, goldenKnockAdmittedHex)); n != MaxRoomKnockSize {
		t.Fatalf("admitted knock is %d bytes, MaxRoomKnockSize %d", n, MaxRoomKnockSize)
	}
}

func TestAskRecordsRejectMalformed(t *testing.T) {
	entry := func(id string, flags string, nick string) string {
		return id + flags + "0001" + nick
	}
	events := map[string]string{
		"queue zero id":        "011500000007" + "80" + "01" + entry("0000", "00", "0141"),
		"queue descending":     "011500000007" + "80" + "02" + entry("0005", "00", "0141") + entry("0003", "00", "0141"),
		"queue duplicate":      "011500000007" + "80" + "02" + entry("0005", "00", "0141") + entry("0005", "00", "0141"),
		"queue reserved flag":  "011500000007" + "80" + "01" + entry("0001", "02", "0141"),
		"queue empty name":     "011500000007" + "80" + "01" + entry("0001", "00", "00"),
		"queue too many":       "011500000007" + "80" + "21" + strings.Repeat(entry("0001", "00", "0141"), 33),
		"queue trailing":       goldenKnockQueueEmptyHex + "00",
		"answered zero id":     "011500000007" + "81" + "0000" + "01" + "0002",
		"answered outcome 0":   "011500000007" + "81" + "0003" + "00" + "0002",
		"answered outcome 5":   "011500000007" + "81" + "0003" + "05" + "0002",
		"ask reserved bits":    "011500000007" + "82" + "04",
		"ask high bit":         "011500000007" + "82" + "80",
		"ask trailing":         goldenAskToJoinHex + "00",
		"pass short":           "011500000007" + "83" + "0f" + strings.Repeat("d0", 15),
		"pass long":            "011500000007" + "83" + "11" + strings.Repeat("d0", 17),
		"removed trailing":     goldenRemovedHex + "00",
		"handoff empty ticket": "011500000007" + "90" + "00" + strings.Repeat("e0", 16),
		"handoff short claim":  "011500000007" + "90" + "01" + "aa" + strings.Repeat("e0", 15),
		"handoff trailing":     goldenShareHandoffHex + "00",
		"companion short":      "011500000007" + "91" + strings.Repeat("f0", 15),
		"companion trailing":   goldenCompanionKeyHex + "00",
		"share ended reason 0": "011500000007" + "92" + "00",
		"share ended reason 7": "011500000007" + "92" + "07",
	}
	for name, h := range events {
		if _, err := ParseRoomEvent(mustHex(t, h)); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("event %s: err = %v, want ErrBadRoomEvent", name, err)
		}
	}
	commands := map[string]string{
		"admit short":        "0116" + "80" + "00",
		"decline zero":       "0116" + "81" + "0000",
		"set ask keeper bit": "0116" + "82" + "02",
		"set ask trailing":   goldenSetAskToJoinHex + "00",
		"remove zero":        "0116" + "83" + "0000",
		"share trailing":     goldenShareCmdHex + "00",
		"claim short":        "0116" + "91" + strings.Repeat("e0", 15),
		"claim trailing":     goldenClaimShareHex + "00",
	}
	for name, h := range commands {
		if _, err := ParseRoomCommand(mustHex(t, h)); !errors.Is(err, ErrBadRoomCommand) {
			t.Errorf("command %s: err = %v, want ErrBadRoomCommand", name, err)
		}
	}
	knocks := map[string]string{
		"unknown state":       "0121" + "06" + "00",
		"reserved flag":       "0121" + "00" + "02",
		"admitted no pass":    "0121" + "01" + "00",
		"admitted short pass": "0121" + "01" + "00" + "0f" + strings.Repeat("d0", 15),
		"declined no retry":   "0121" + "02" + "00",
		"waiting trailing":    goldenKnockWaitingHex + "00",
		"declined trailing":   goldenKnockDeclinedHex + "00",
	}
	for name, h := range knocks {
		if _, err := ParseRoomKnock(mustHex(t, h)); !errors.Is(err, ErrBadRoomKnock) {
			t.Errorf("knock %s: err = %v, want ErrBadRoomKnock", name, err)
		}
	}
}

func TestAppendAskRefusesWhatTheParserWould(t *testing.T) {
	for name, e := range map[string]RoomEvent{
		"queue zero id":    {Kind: RoomEventKnockQueue, Knocks: []RoomKnockEntry{{Nickname: "a"}}},
		"queue descending": {Kind: RoomEventKnockQueue, Knocks: []RoomKnockEntry{{KnockID: 2, Nickname: "a"}, {KnockID: 1, Nickname: "b"}}},
		"queue no name":    {Kind: RoomEventKnockQueue, Knocks: []RoomKnockEntry{{KnockID: 1}}},
		"queue flag":       {Kind: RoomEventKnockQueue, Knocks: []RoomKnockEntry{{KnockID: 1, Flags: 2, Nickname: "a"}}},
		"queue too many":   {Kind: RoomEventKnockQueue, Knocks: make([]RoomKnockEntry, MaxRoomKnocks+1)},
		"answered id 0":    {Kind: RoomEventKnockAnswered, KnockOutcome: 1},
		"answered out 0":   {Kind: RoomEventKnockAnswered, KnockID: 1},
		"ask bits":         {Kind: RoomEventAskToJoin, AskFlags: 0x04},
		"pass short":       {Kind: RoomEventPass, Pass: goldenPass[:15]},
		"handoff no tick":  {Kind: RoomEventShareHandoff, ShareClaimKey: goldenClaimKey},
		"handoff long":     {Kind: RoomEventShareHandoff, ShareTicket: make([]byte, MaxShareTicketLen+1), ShareClaimKey: goldenClaimKey},
		"handoff no claim": {Kind: RoomEventShareHandoff, ShareTicket: []byte{1}},
		"companion short":  {Kind: RoomEventCompanionKey, CompanionKey: goldenCompanion[:8]},
		"ended reason 0":   {Kind: RoomEventShareEnded},
		"ended reason 7":   {Kind: RoomEventShareEnded, Reason: 7},
	} {
		if _, err := AppendRoomEvent(nil, e); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("event %s: err = %v, want ErrBadRoomEvent", name, err)
		}
	}
	for name, c := range map[string]RoomCommand{
		"decline 0":   {Kind: RoomCommandDecline},
		"set keeper":  {Kind: RoomCommandSetAskToJoin, AskFlags: RoomAskFlagKeeper},
		"remove 0":    {Kind: RoomCommandRemove},
		"claim short": {Kind: RoomCommandClaimShare, ClaimKey: goldenClaimKey[:4]},
	} {
		if _, err := AppendRoomCommand(nil, c); !errors.Is(err, ErrBadRoomCommand) {
			t.Errorf("command %s: err = %v, want ErrBadRoomCommand", name, err)
		}
	}
	for name, k := range map[string]RoomKnock{
		"state 6":           {State: 6},
		"admitted no pass":  {State: RoomKnockAdmitted},
		"pass when waiting": {State: RoomKnockWaiting, Pass: goldenPass},
		"retry when ended":  {State: RoomKnockEnded, RetryAfter: 3},
		"short pass":        {State: RoomKnockAdmitted, Pass: goldenPass[:3]},
	} {
		if _, err := AppendRoomKnock(nil, k); !errors.Is(err, ErrBadRoomKnock) {
			t.Errorf("knock %s: err = %v, want ErrBadRoomKnock", name, err)
		}
	}
}

// docs/100 D11: 0x08 is new to every shipped parser, as 0x04 was in R89.
func TestRoomCapAskIsNewToEveryParserBeforeR97(t *testing.T) {
	if RoomCapAsk&roomCapMaskBeforeR97 != 0 {
		t.Fatal("RoomCapAsk was inside the pre-R97 mask")
	}
	if roomCapMask != roomCapMaskBeforeR97|RoomCapAsk {
		t.Fatalf("roomCapMask = 0x%02x: R97 widens the pre-R97 mask by RoomCapAsk and nothing else", roomCapMask)
	}
	hello := mustHex(t, goldenRoomHelloAskHex)
	h, err := ParseRoomHello(hello)
	if err != nil || h.WantCaps != RoomCapVoice|RoomCapCamera|RoomCapAsk {
		t.Fatalf("ParseRoomHello = %+v, %v", h, err)
	}
	if hello[4]&^uint8(roomCapMaskBeforeR97) == 0 {
		t.Fatal("a pre-R97 parser would accept the ask hello")
	}
	state := mustHex(t, goldenRoomStateStaticHex)
	for _, caps := range []uint8{0x10, 0x20, 0x40, 0x80} {
		if _, err := ParseRoomHello(patch(hello, 4, caps)); !errors.Is(err, ErrBadRoomHello) {
			t.Errorf("ParseRoomHello wantCaps 0x%02x: %v", caps, err)
		}
		if _, err := ParseRoomState(patch(state, 3, caps)); !errors.Is(err, ErrBadRoomState) {
			t.Errorf("ParseRoomState caps 0x%02x: %v", caps, err)
		}
	}
}

// docs/100 D10: a parser without the kinds skips them. The 0x80 and 0x90
// ranges were unknown kinds before R97; the next kinds in each still are.
func TestAskUnknownKindsStillSkip(t *testing.T) {
	for _, k := range []uint8{0x85, 0x8f, 0x93, 0x9f} {
		msg := mustHex(t, "011500000007"+hex.EncodeToString([]byte{k}))
		e, err := ParseRoomEvent(msg)
		if !errors.Is(err, ErrUnknownRoomKind) || e.Kind != k || e.Seq != 7 {
			t.Errorf("event 0x%02x: %+v, %v", k, e, err)
		}
		c, err := ParseRoomCommand(mustHex(t, "0116"+hex.EncodeToString([]byte{k})))
		if !errors.Is(err, ErrUnknownRoomKind) || c.Kind != k {
			t.Errorf("command 0x%02x: %+v, %v", k, c, err)
		}
	}
}

// The largest KnockQueue fits a record.
func TestKnockQueueLargest(t *testing.T) {
	e := RoomEvent{Kind: RoomEventKnockQueue}
	for i := 0; i < MaxRoomKnocks; i++ {
		e.Knocks = append(e.Knocks, RoomKnockEntry{KnockID: uint16(i + 1), Waited: 600, Nickname: strings.Repeat("a", MaxRoomNicknameLen)})
	}
	msg, err := AppendRoomEvent(nil, e)
	if err != nil || len(msg) > 2048 {
		t.Fatalf("largest KnockQueue: %d bytes, %v", len(msg), err)
	}
	back, err := ParseRoomEvent(msg)
	if err != nil || !reflect.DeepEqual(back, e) {
		t.Fatalf("largest KnockQueue did not round-trip: %v", err)
	}
}
