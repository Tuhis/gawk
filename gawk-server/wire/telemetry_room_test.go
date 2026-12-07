package wire

import (
	"bytes"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"
)

// R93 (docs/97 D9): RoomEventTelemetryHello. These two vectors are restated
// byte for byte in gawk-app/src/transport/wire.telemetryRoom.test.ts and
// gawk-broadcast-desktop/crates/wire/tests/golden.rs.
const (
	goldenRoomEventTelemetryHelloURLHex = "0115" + "00000007" + "70" +
		"01" + "07d0" +
		"0102030405060708090a0b0c0d0e0f101112131415161718" +
		"a1a2a3a4a5a6" +
		"001b" + "68747470733a2f2f742e6578616d706c652f76312f696e67657374"
	goldenRoomEventTelemetryHelloBareHex = "0115" + "00000007" + "70" +
		"01" + "07d0" +
		"0102030405060708090a0b0c0d0e0f101112131415161718" +
		"a1a2a3a4a5a6" +
		"0000"
)

func goldenTelemetryRoomHello(t *testing.T) TelemetryHello {
	t.Helper()
	return TelemetryHello{
		Enabled:          true,
		ReportIntervalMs: 2000,
		Token:            mustHex(t, "0102030405060708090a0b0c0d0e0f101112131415161718"),
		BroadcastKey:     mustHex(t, "a1a2a3a4a5a6"),
	}
}

func TestGoldenRoomEventTelemetryHello(t *testing.T) {
	if RoomEventTelemetryHello != 0x70 {
		t.Fatalf("telemetry hello kind 0x%02x", RoomEventTelemetryHello)
	}
	for _, tc := range []struct {
		name string
		hex  string
		ev   RoomEvent
	}{
		{"url", goldenRoomEventTelemetryHelloURLHex, RoomEvent{Seq: 7, Kind: RoomEventTelemetryHello,
			TelemetryHello: goldenTelemetryRoomHello(t), TelemetryURL: "https://t.example/v1/ingest"}},
		{"bare", goldenRoomEventTelemetryHelloBareHex, RoomEvent{Seq: 7, Kind: RoomEventTelemetryHello,
			TelemetryHello: goldenTelemetryRoomHello(t)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := mustHex(t, tc.hex)
			got, err := AppendRoomEvent(nil, tc.ev)
			if err != nil || !bytes.Equal(got, want) {
				t.Fatalf("AppendRoomEvent = %x, %v; want %x", got, err, want)
			}
			back, err := ParseRoomEvent(want)
			if err != nil || !reflect.DeepEqual(back, tc.ev) {
				t.Fatalf("ParseRoomEvent = %+v, %v", back, err)
			}
		})
	}
}

func TestRoomEventTelemetryHelloRejects(t *testing.T) {
	good := mustHex(t, goldenRoomEventTelemetryHelloURLHex)
	bare := mustHex(t, goldenRoomEventTelemetryHelloBareHex)
	for bit := 1; bit < 8; bit++ {
		if _, err := ParseRoomEvent(patch(good, 7, byte(1<<bit|1))); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("reserved flag bit %d: %v", bit, err)
		}
	}
	long := append(append([]byte(nil), bare[:len(bare)-2]...), 0x02, 0x01)
	long = append(long, bytes.Repeat([]byte{'a'}, 513)...)
	badUTF8 := append(append([]byte(nil), bare[:len(bare)-2]...), 0x00, 0x01, 0xff)
	for name, msg := range map[string][]byte{
		"short token":   good[:7+3+10],
		"no url length": bare[:len(bare)-1],
		"url overruns":  good[:len(good)-1],
		"trailing":      append(append([]byte(nil), good...), 0),
		"url too long":  long,
		"url not utf-8": badUTF8,
	} {
		if _, err := ParseRoomEvent(msg); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("parse %s: %v", name, err)
		}
	}
	h := goldenTelemetryRoomHello(t)
	for name, ev := range map[string]RoomEvent{
		"short token": {TelemetryHello: TelemetryHello{Token: h.Token[:23], BroadcastKey: h.BroadcastKey}},
		"short key":   {TelemetryHello: TelemetryHello{Token: h.Token, BroadcastKey: h.BroadcastKey[:5]}},
		"long url":    {TelemetryHello: h, TelemetryURL: "https://" + strings.Repeat("a", 512)},
		"bad utf-8":   {TelemetryHello: h, TelemetryURL: "\xff"},
	} {
		ev.Kind = RoomEventTelemetryHello
		if _, err := AppendRoomEvent(nil, ev); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("append %s: %v", name, err)
		}
	}
	// The next kind in the range stays unknown and skippable, with its
	// header filled in: what a client released before R93 does with 0x70.
	e, err := ParseRoomEvent(mustHex(t, "0115"+"00000007"+"71"+"01"))
	if !errors.Is(err, ErrUnknownRoomKind) || e.Seq != 7 || e.Kind != 0x71 {
		t.Fatalf("0x71 event: %+v %v", e, err)
	}
}

// A participant token verifies only as a participant: the role is in the tag
// (docs/97 D10), so the same bytes are no viewer's token for a broadcast
// whose key equals the room key.
func TestTelemetryParticipantRoleIsBound(t *testing.T) {
	key := bytes.Repeat([]byte{7}, TelemetryKeySize)
	roomKey := mustHex(t, "a1a2a3a4a5a6")
	now := time.Now()
	if !ValidTelemetryRole(TelemetryRoleParticipant) {
		t.Fatal("participant is not a valid role")
	}
	tok, err := MintTelemetrySessionToken(key, roomKey, TelemetryRoleParticipant, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := VerifyTelemetrySessionToken(key, tok, roomKey, TelemetryRoleParticipant, now); err != nil {
		t.Fatalf("participant verify: %v", err)
	}
	for _, role := range []TelemetryRole{TelemetryRoleViewer, TelemetryRoleBroadcaster} {
		if _, err := VerifyTelemetrySessionToken(key, tok, roomKey, role, now); err == nil {
			t.Errorf("participant token verified as %s", role)
		}
	}
}
