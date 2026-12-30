package wire

import (
	"bytes"
	"encoding/hex"
	"errors"
	"reflect"
	"strings"
	"testing"
)

// Golden vectors for RoomPeek (R91 CL9, docs/95 §5.9). The same bytes are
// restated in gawk-app/src/transport/wire.test.ts and
// gawk-rust-core/crates/wire/tests/golden.rs.
const (
	// A call with voice and cameras; Aino, Kimmo and Jussi are in it.
	goldenRoomPeekCallHex = "0120" + "00" + "06" + "0003" + "03" +
		"04" + "41696e6f" + "05" + "4b696d6d6f" + "05" + "4a75737369"
	// A room with neither, and nobody in it.
	goldenRoomPeekEmptyHex = "0120" + "00" + "00" + "0000" + "00"
	// 258 people, cameras only, one name sent: "Ä".
	goldenRoomPeekTruncatedHex = "0120" + "00" + "04" + "0102" + "01" + "02" + "c384"
	// The room ended.
	goldenRoomPeekEndedHex = "0120" + "01" + "00" + "0000" + "00"
	// R97 (docs/100 D14): a call that asks, three people in it, no names.
	goldenRoomPeekAsksHex = "0120" + "02" + "06" + "0003" + "00"
)

func TestGoldenRoomPeek(t *testing.T) {
	if TypeRoomPeek != TypeKeyframeCarrier+1 || TypeKeyframeCarrier != 0x1F {
		t.Fatalf("TypeRoomPeek = 0x%02x; docs/95 §5.9 and the mirrors pin 0x20", TypeRoomPeek)
	}
	if MaxRoomPeekNames != 24 || RoomPeekFlagEnded != 0x01 || RoomPeekFlagAsks != 0x02 {
		t.Fatalf("MaxRoomPeekNames = %d, RoomPeekFlagEnded = 0x%02x", MaxRoomPeekNames, RoomPeekFlagEnded)
	}
	for _, tc := range []struct {
		name, hex string
		peek      RoomPeek
	}{
		{"call", goldenRoomPeekCallHex, RoomPeek{Caps: RoomCapVoice | RoomCapCamera, Count: 3, Names: []string{"Aino", "Kimmo", "Jussi"}}},
		{"empty", goldenRoomPeekEmptyHex, RoomPeek{}},
		{"truncated", goldenRoomPeekTruncatedHex, RoomPeek{Caps: RoomCapCamera, Count: 258, Names: []string{"Ä"}}},
		{"ended", goldenRoomPeekEndedHex, RoomPeek{Ended: true}},
		{"asks", goldenRoomPeekAsksHex, RoomPeek{Asks: true, Caps: RoomCapVoice | RoomCapCamera, Count: 3}},
	} {
		want, err := hex.DecodeString(tc.hex)
		if err != nil {
			t.Fatal(err)
		}
		got, err := AppendRoomPeek(nil, tc.peek)
		if err != nil {
			t.Fatalf("%s: AppendRoomPeek: %v", tc.name, err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s: encoded %x, want %x", tc.name, got, want)
		}
		parsed, err := ParseRoomPeek(want)
		if err != nil {
			t.Fatalf("%s: ParseRoomPeek: %v", tc.name, err)
		}
		if !reflect.DeepEqual(parsed, tc.peek) {
			t.Errorf("%s: parsed %+v, want %+v", tc.name, parsed, tc.peek)
		}
	}
}

func TestRoomPeekRejectsMalformedRecords(t *testing.T) {
	for name, h := range map[string]string{
		"reserved flag bit":       "0120" + "04" + "00" + "0000" + "00",
		"asks with a name":        "0120" + "02" + "06" + "0001" + "01" + "01" + "41",
		"ended and asks":          "0120" + "03" + "00" + "0000" + "00",
		"chat capability bit":     "0120" + "00" + "01" + "0000" + "00",
		"unknown capability bit":  "0120" + "00" + "08" + "0000" + "00",
		"more names than people":  "0120" + "00" + "00" + "0000" + "01" + "01" + "41",
		"too many names":          "0120" + "00" + "00" + "0019" + "19" + strings.Repeat("0141", 25),
		"nickname too long":       "0120" + "00" + "00" + "0001" + "01" + "21" + strings.Repeat("41", 33),
		"nickname not UTF-8":      "0120" + "00" + "00" + "0001" + "01" + "01" + "ff",
		"nickname overruns":       "0120" + "00" + "00" + "0001" + "01" + "05" + "41",
		"missing name":            "0120" + "00" + "00" + "0002" + "02" + "01" + "41",
		"trailing byte":           "0120" + "00" + "00" + "0000" + "00" + "00",
		"ended with participants": "0120" + "01" + "00" + "0001" + "00",
		"ended with caps":         "0120" + "01" + "04" + "0000" + "00",
	} {
		msg, err := hex.DecodeString(h)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ParseRoomPeek(msg); !errors.Is(err, ErrBadRoomPeek) {
			t.Errorf("%s: err = %v, want ErrBadRoomPeek", name, err)
		}
	}
	short, _ := hex.DecodeString("0120" + "00" + "00" + "0000")
	if _, err := ParseRoomPeek(short); !errors.Is(err, ErrShortDatagram) {
		t.Errorf("short record: err = %v, want ErrShortDatagram", err)
	}
	state, _ := hex.DecodeString("0114" + "00" + "00" + "0000" + "00")
	if _, err := ParseRoomPeek(state); !errors.Is(err, ErrBadType) {
		t.Errorf("another type: err = %v, want ErrBadType", err)
	}
}

func TestAppendRoomPeekRefusesWhatTheParserWould(t *testing.T) {
	names := make([]string, MaxRoomPeekNames+1)
	for i := range names {
		names[i] = "a"
	}
	for name, p := range map[string]RoomPeek{
		"chat capability":        {Caps: RoomCapChat},
		"too many names":         {Count: 100, Names: names},
		"more names than people": {Count: 1, Names: []string{"a", "b"}},
		"long nickname":          {Count: 1, Names: []string{strings.Repeat("a", MaxRoomNicknameLen+1)}},
		"bad UTF-8":              {Count: 1, Names: []string{"\xff"}},
		"ended with people":      {Ended: true, Count: 1},
		"ended with caps":        {Ended: true, Caps: RoomCapCamera},
		"asks with names":        {Asks: true, Count: 1, Names: []string{"a"}},
		"asks and ended":         {Asks: true, Ended: true},
	} {
		if _, err := AppendRoomPeek(nil, p); !errors.Is(err, ErrBadRoomPeek) {
			t.Errorf("%s: err = %v, want ErrBadRoomPeek", name, err)
		}
	}
}

// The largest record a relay can send fits a room record with room to spare.
func TestRoomPeekLargestRecord(t *testing.T) {
	names := make([]string, MaxRoomPeekNames)
	for i := range names {
		names[i] = strings.Repeat("a", MaxRoomNicknameLen)
	}
	msg, err := AppendRoomPeek(nil, RoomPeek{Caps: RoomCapVoice | RoomCapCamera, Count: 65535, Names: names})
	if err != nil {
		t.Fatal(err)
	}
	if len(msg) != roomPeekMinSize+MaxRoomPeekNames*(1+MaxRoomNicknameLen) || len(msg) > 1024 {
		t.Fatalf("largest RoomPeek is %d bytes", len(msg))
	}
	if _, err := AppendRoomRecord(nil, msg); err != nil {
		t.Fatal(err)
	}
}
