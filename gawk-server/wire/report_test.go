package wire

import (
	"encoding/hex"
	"errors"
	"reflect"
	"strings"
	"testing"
)

// Golden vectors for R100's reports and RelayIdentity's terms URL (docs/103
// D2, D4). Restated byte-identically in gawk-app's wire.test.ts and
// gawk-rust-core's crates/wire/tests/golden.rs.
const (
	// Standalone Report: flags 0, category 3 (harassment), note "rude".
	goldenReportHex = "0122" + "00" + "03" + "0004" + "72756465"
	// ReportAck: flags 0.
	goldenReportAckHex = "0123" + "00"
	// RoomCommandReport about a stream: reportID 7, category 1, target
	// stream ABCDEF, no note.
	goldenRoomReportStreamHex = "0116" + "a0" + "0007" + "01" + "01" + "06414243444546" + "0000"
	// About a person: reportID 8, category 3, participant 5, note "rude".
	goldenRoomReportPersonHex = "0116" + "a0" + "0008" + "03" + "02" + "0005" + "0004" + "72756465"
	// About a native Mumble user: reportID 9, category 4, session 42, name
	// "Bob", note "spam".
	goldenRoomReportVoiceHex = "0116" + "a0" + "0009" + "04" + "03" + "0000002a" + "03" + "426f62" + "0004" + "7370616d"
	// RoomEventReportAck: seq 12 (out of sequence), reportID 7.
	goldenRoomReportAckHex = "0115" + "0000000c" + "a0" + "0007"
	// RoomEventStreamOwners: seq 12 (out of sequence), ABCDEF attached by
	// participant 5 and GHJKMN by 9.
	goldenRoomStreamOwnersHex = "0115" + "0000000c" + "a1" + "02" + "06414243444546" + "0005" + "0647484a4b4d4e" + "0009"
	// With no owners.
	goldenRoomStreamOwnersEmptyHex = "0115" + "0000000c" + "a1" + "00"

	goldenTermsURL    = "https://gawk.ioio.fi/#/terms"
	goldenTermsURLHex = "1c" + "68747470733a2f2f6761776b2e696f696f2e66692f232f7465726d73"
	// RelayIdentity with the reports notice only.
	goldenRelayIdentityReportsHex = goldenRelayIdentityHex + "02"
	// With only a terms URL: the notices byte is written, as zero, because
	// a later field follows it.
	goldenRelayIdentityTermsHex = goldenRelayIdentityHex + "00" + goldenTermsURLHex
	// With screening, reports and a terms URL.
	goldenRelayIdentityBothHex = goldenRelayIdentityHex + "03" + goldenTermsURLHex
)

func TestReportNumbers(t *testing.T) {
	if TypeReport != 0x22 || TypeReportAck != 0x23 || RoomCommandReport != 0xA0 || RoomEventReportAck != 0xA0 {
		t.Fatal("R100 wire numbers moved")
	}
	if TypeReport == TypeRoomPeek || TypeReport == TypeRoomKnock || TypeReportAck == TypeRoomKnock {
		t.Fatal("report types collide with R97's")
	}
	if RelayNoticeReports != 0x02 || RelayNoticeReports&RelayNoticeScreening != 0 {
		t.Fatal("reports notice bit")
	}
	for c, want := range map[uint8]string{1: "sexual", 2: "violence", 3: "harassment", 4: "spam", 5: "illegal", 6: "other", 0: "", 7: ""} {
		if got := ReportCategoryName(c); got != want {
			t.Errorf("category %d = %q, want %q", c, got, want)
		}
	}
}

func TestGoldenReport(t *testing.T) {
	got, err := AppendReport(nil, Report{Category: ReportCategoryHarassment, Note: "rude"})
	if err != nil {
		t.Fatal(err)
	}
	if h := hex.EncodeToString(got); h != goldenReportHex {
		t.Fatalf("report = %s, want %s", h, goldenReportHex)
	}
	rep, err := ParseReport(got)
	if err != nil || rep != (Report{Category: 3, Note: "rude"}) {
		t.Fatalf("parse = %+v, %v", rep, err)
	}
	ack := AppendReportAck(nil)
	if h := hex.EncodeToString(ack); h != goldenReportAckHex {
		t.Fatalf("ack = %s", h)
	}
	if err := ParseReportAck(ack); err != nil {
		t.Fatal(err)
	}
}

func TestReportRefusals(t *testing.T) {
	long := strings.Repeat("a", MaxReportNoteRunes+1)
	wide := strings.Repeat("é", MaxReportNoteRunes) // 280 characters, 560 bytes: fine
	for name, rep := range map[string]Report{
		"category 0":  {Category: 0},
		"category 7":  {Category: 7},
		"note 281":    {Category: 1, Note: long},
		"note binary": {Category: 1, Note: "\xff"},
	} {
		if _, err := AppendReport(nil, rep); !errors.Is(err, ErrBadReport) {
			t.Errorf("%s: append err = %v", name, err)
		}
	}
	if _, err := AppendReport(nil, Report{Category: 6, Note: wide}); err != nil {
		t.Fatalf("280 two-byte characters: %v", err)
	}
	base := mustHex(t, goldenReportHex)
	bad := map[string][]byte{
		"flags":      func() []byte { b := append([]byte(nil), base...); b[2] = 1; return b }(),
		"category 0": func() []byte { b := append([]byte(nil), base...); b[3] = 0; return b }(),
		"category 7": func() []byte { b := append([]byte(nil), base...); b[3] = 7; return b }(),
		"trailing":   append(append([]byte(nil), base...), 0),
		"truncated":  base[:len(base)-1],
		"note 281 runes": func() []byte {
			b := []byte{Version, TypeReport, 0, 1, 0x01, 0x19}
			return append(b, long...)
		}(),
		"note over bytes": func() []byte {
			b := []byte{Version, TypeReport, 0, 1, 0x04, 0x61}
			return append(b, strings.Repeat("a", MaxReportNoteBytes+1)...)
		}(),
	}
	for name, msg := range bad {
		if _, err := ParseReport(msg); err == nil {
			t.Errorf("%s: parsed", name)
		}
	}
	if err := ParseReportAck([]byte{Version, TypeReportAck, 1}); err == nil {
		t.Error("ack flags parsed")
	}
	if err := ParseReportAck([]byte{Version, TypeReportAck, 0, 0}); err == nil {
		t.Error("ack trailing parsed")
	}
}

func TestGoldenRoomReport(t *testing.T) {
	cases := []struct {
		name string
		hex  string
		cmd  RoomCommand
	}{
		{"stream", goldenRoomReportStreamHex, RoomCommand{Kind: RoomCommandReport, ReportID: 7,
			Report: Report{Category: 1}, ReportTarget: ReportTarget{Kind: ReportTargetStream, BroadcastID: "ABCDEF"}}},
		{"person", goldenRoomReportPersonHex, RoomCommand{Kind: RoomCommandReport, ReportID: 8,
			Report: Report{Category: 3, Note: "rude"}, ReportTarget: ReportTarget{Kind: ReportTargetPerson, ParticipantID: 5}}},
		{"voice", goldenRoomReportVoiceHex, RoomCommand{Kind: RoomCommandReport, ReportID: 9,
			Report: Report{Category: 4, Note: "spam"}, ReportTarget: ReportTarget{Kind: ReportTargetVoiceUser, VoiceSession: 42, VoiceName: "Bob"}}},
	}
	for _, c := range cases {
		got, err := AppendRoomCommand(nil, c.cmd)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if h := hex.EncodeToString(got); h != c.hex {
			t.Fatalf("%s = %s, want %s", c.name, h, c.hex)
		}
		back, err := ParseRoomCommand(got)
		if err != nil || !reflect.DeepEqual(back, c.cmd) {
			t.Fatalf("%s: parse = %+v, %v", c.name, back, err)
		}
	}
	ev, err := AppendRoomEvent(nil, RoomEvent{Seq: 12, Kind: RoomEventReportAck, ReportID: 7})
	if err != nil {
		t.Fatal(err)
	}
	if h := hex.EncodeToString(ev); h != goldenRoomReportAckHex {
		t.Fatalf("ack = %s", h)
	}
	back, err := ParseRoomEvent(ev)
	if err != nil || back.Kind != RoomEventReportAck || back.ReportID != 7 || back.Seq != 12 {
		t.Fatalf("ack parse = %+v, %v", back, err)
	}
}

// The stream owners every room sends (docs/103 D18): a person's block
// reaches their streams in a room without cameras too.
func TestGoldenRoomStreamOwners(t *testing.T) {
	if RoomEventStreamOwners != 0xA1 {
		t.Fatal("RoomEventStreamOwners moved")
	}
	for name, c := range map[string]struct {
		hex    string
		owners []RoomStreamOwner
	}{
		"two":  {goldenRoomStreamOwnersHex, []RoomStreamOwner{{BroadcastID: "ABCDEF", ParticipantID: 5}, {BroadcastID: "GHJKMN", ParticipantID: 9}}},
		"none": {goldenRoomStreamOwnersEmptyHex, nil},
	} {
		ev := RoomEvent{Seq: 12, Kind: RoomEventStreamOwners, StreamOwners: c.owners}
		got, err := AppendRoomEvent(nil, ev)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if h := hex.EncodeToString(got); h != c.hex {
			t.Fatalf("%s = %s, want %s", name, h, c.hex)
		}
		back, err := ParseRoomEvent(got)
		if err != nil || !reflect.DeepEqual(back, ev) {
			t.Fatalf("%s: parse = %+v, %v", name, back, err)
		}
	}
	two := mustHex(t, goldenRoomStreamOwnersHex)
	for name, msg := range map[string][]byte{
		"trailing":  append(append([]byte(nil), two...), 0),
		"truncated": two[:len(two)-1],
		"bad id":    func() []byte { b := append([]byte(nil), two...); b[9] = '!'; return b }(),
	} {
		if _, err := ParseRoomEvent(msg); err == nil || errors.Is(err, ErrUnknownRoomKind) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	many := make([]RoomStreamOwner, MaxRoomStreamOwners+1)
	for i := range many {
		many[i] = RoomStreamOwner{BroadcastID: "ABCDEF", ParticipantID: 1}
	}
	if _, err := AppendRoomEvent(nil, RoomEvent{Kind: RoomEventStreamOwners, StreamOwners: many}); err == nil {
		t.Error("appended 256 owners")
	}
}

func TestRoomReportRefusals(t *testing.T) {
	for name, c := range map[string]RoomCommand{
		"category":      {Kind: RoomCommandReport, Report: Report{Category: 9}, ReportTarget: ReportTarget{Kind: ReportTargetPerson, ParticipantID: 1}},
		"target kind":   {Kind: RoomCommandReport, Report: Report{Category: 1}, ReportTarget: ReportTarget{Kind: 4}},
		"participant 0": {Kind: RoomCommandReport, Report: Report{Category: 1}, ReportTarget: ReportTarget{Kind: ReportTargetPerson}},
		"no voice name": {Kind: RoomCommandReport, Report: Report{Category: 1}, ReportTarget: ReportTarget{Kind: ReportTargetVoiceUser}},
		"bad stream":    {Kind: RoomCommandReport, Report: Report{Category: 1}, ReportTarget: ReportTarget{Kind: ReportTargetStream, BroadcastID: "!"}},
		"long note": {Kind: RoomCommandReport, Report: Report{Category: 1, Note: strings.Repeat("x", 281)},
			ReportTarget: ReportTarget{Kind: ReportTargetPerson, ParticipantID: 1}},
	} {
		if _, err := AppendRoomCommand(nil, c); err == nil {
			t.Errorf("%s: appended", name)
		}
	}
	person := mustHex(t, goldenRoomReportPersonHex)
	for name, msg := range map[string][]byte{
		"category 0":  func() []byte { b := append([]byte(nil), person...); b[5] = 0; return b }(),
		"category 7":  func() []byte { b := append([]byte(nil), person...); b[5] = 7; return b }(),
		"target 0":    func() []byte { b := append([]byte(nil), person...); b[6] = 0; return b }(),
		"target 4":    func() []byte { b := append([]byte(nil), person...); b[6] = 4; return b }(),
		"person 0":    func() []byte { b := append([]byte(nil), person...); b[7], b[8] = 0, 0; return b }(),
		"trailing":    append(append([]byte(nil), person...), 0),
		"truncated":   person[:len(person)-1],
		"voice empty": mustHex(t, "0116a0000904030000002a000000"),
	} {
		if _, err := ParseRoomCommand(msg); err == nil || errors.Is(err, ErrUnknownRoomKind) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestGoldenRelayIdentityR100(t *testing.T) {
	cases := []struct {
		name string
		hex  string
		id   RelayIdentity
	}{
		{"neither (R37 shape)", goldenRelayIdentityHex, RelayIdentity{ServerVersion: "1.42.0", Name: "gawk home"}},
		{"reports", goldenRelayIdentityReportsHex, RelayIdentity{ServerVersion: "1.42.0", Name: "gawk home", Notices: RelayNoticeReports}},
		{"terms only", goldenRelayIdentityTermsHex, RelayIdentity{ServerVersion: "1.42.0", Name: "gawk home", TermsURL: goldenTermsURL}},
		{"both", goldenRelayIdentityBothHex, RelayIdentity{ServerVersion: "1.42.0", Name: "gawk home",
			Notices: RelayNoticeScreening | RelayNoticeReports, TermsURL: goldenTermsURL}},
	}
	for _, c := range cases {
		got, err := AppendRelayIdentity(nil, c.id)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if h := hex.EncodeToString(got); h != c.hex {
			t.Fatalf("%s = %s, want %s", c.name, h, c.hex)
		}
		back, err := ParseRelayIdentity(got)
		if err != nil || back != c.id {
			t.Fatalf("%s: parse = %+v, %v", c.name, back, err)
		}
	}
	// A further appended field (R101's privacy URL) is ignored.
	more := append(mustHex(t, goldenRelayIdentityBothHex), 0x05, 'x', 'y')
	if back, err := ParseRelayIdentity(more); err != nil || back.TermsURL != goldenTermsURL {
		t.Fatalf("trailing: %+v, %v", back, err)
	}
}

func TestRelayIdentityDropsBadTermsURL(t *testing.T) {
	base := goldenRelayIdentityHex + "02"
	for name, field := range map[string]string{
		"http":     "13" + hex.EncodeToString([]byte("http://example.com/")),
		"no host":  "09" + hex.EncodeToString([]byte("https:///")),
		"space":    "0d" + hex.EncodeToString([]byte("https://a b/c")),
		"overruns": "40" + hex.EncodeToString([]byte("https://example.com")),
		"empty":    "00",
	} {
		id, err := ParseRelayIdentity(mustHex(t, base+field))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if id.TermsURL != "" || id.Name != "gawk home" || id.Notices != RelayNoticeReports {
			t.Errorf("%s: %+v", name, id)
		}
	}
	for _, u := range []string{"http://x", "https://", "https:///x", "https://a b", "ftp://x", "https://" + strings.Repeat("a", 193)} {
		if _, err := AppendRelayIdentity(nil, RelayIdentity{ServerVersion: "1", TermsURL: u}); !errors.Is(err, ErrBadRelayIdentity) {
			t.Errorf("%q: err = %v", u, err)
		}
	}
	if !ValidTermsURL("https://" + strings.Repeat("a", 192)) {
		t.Error("200-byte URL refused")
	}
}
