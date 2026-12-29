package wire

import (
	"bytes"
	"encoding/hex"
	"errors"
	"reflect"
	"testing"
)

// Golden vectors for R89's camera records (docs/93 §5.1, chunk CM1),
// computed by hand from the layout comment in room.go. Restated
// byte-identically in the TS mirror (gawk-app/src/transport/wire.test.ts)
// and the Rust crate (gawk-rust-core/crates/wire/tests/golden.rs).
// Do not regenerate them from code; if they change, the wire format changed.
const (
	// RoomCommand CameraStart / CameraStop / CameraWatch: no payload.
	goldenRoomCommandCameraStartHex = "011660"
	goldenRoomCommandCameraStopHex  = "011662"
	goldenRoomCommandCameraWatchHex = "011663"

	// RoomCommand CameraAttach: ABCDEF, resume token a0..af, nonce c0..cf.
	//
	//   01 16                 version, type = RoomCommand
	//   61                    kind = CameraAttach
	//   06 41 42 43 44 45 46  idLen = 6, "ABCDEF"
	//   10 a0 .. af           tokenLen = 16, resume token
	//   10 c0 .. cf           nonceLen = 16, publish ticket nonce
	goldenRoomCommandCameraAttachHex = "0116" + "61" + "06414243444546" +
		"10a0a1a2a3a4a5a6a7a8a9aaabacadaeaf" +
		"10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf"

	// RoomEvent CameraTicket at seq 7: nonce c0..cf, ticket aabb.
	//
	//   01 15                 version, type = RoomEvent
	//   00 00 00 07           seq = 7
	//   60                    kind = CameraTicket
	//   10 c0 .. cf           nonceLen = 16, nonce
	//   00 02 aa bb           ticketLen = 2, ticket
	goldenRoomEventCameraTicketHex = "0115" + "00000007" + "60" +
		"10c0c1c2c3c4c5c6c7c8c9cacbcccdcecf" + "0002" + "aabb"

	// RoomEvent CameraRosterUpdated at seq 7: two cameras (participant 2,
	// ABCDEF, live; participant 5, K7XQ2M, in its grace) and one stream
	// owner (attachment GHJKMN belongs to participant 2).
	//
	//   01 15 00 00 00 07 61
	//   02                            cameraCount = 2
	//     00 02                         participantID = 2
	//     06 41 42 43 44 45 46          idLen = 6, "ABCDEF"
	//     01                            flags = live
	//     00 05                         participantID = 5
	//     06 4b 37 58 51 32 4d          idLen = 6, "K7XQ2M"
	//     00                            flags = none
	//   01                            ownerCount = 1
	//     06 47 48 4a 4b 4d 4e          idLen = 6, "GHJKMN"
	//     00 02                         participantID = 2
	goldenRoomEventCameraRosterHex = "0115" + "00000007" + "61" +
		"02" + "0002" + "06414243444546" + "01" + "0005" + "064b375851324d" + "00" +
		"01" + "064748" + "4a4b4d4e" + "0002"

	// RoomEvent CameraRosterUpdated at seq 7: no cameras, no stream owners.
	goldenRoomEventCameraRosterEmptyHex = "0115" + "00000007" + "61" + "00" + "00"

	// RoomEvent CameraViewTicket at seq 7: valid for 60000 ms, ticket ccdd.
	//
	//   01 15 00 00 00 07 62
	//   00 00 ea 60           ttlMillis = 60000
	//   00 02 cc dd           ticketLen = 2, ticket
	goldenRoomEventCameraViewTicketHex = "0115" + "00000007" + "62" + "0000ea60" + "0002" + "ccdd"

	// RoomHello asking for voice and cameras: the golden RoomHello with
	// wantCaps 0x06.
	goldenRoomHelloCameraHex = "0113010106057475686973"

	// roomCapMaskBeforeR89 is the capability mask of every parser released
	// before R89: Go, TS and Rust (and so the desktop and iOS apps) all
	// rejected any bit outside it, in wantCaps and in caps. RoomCapCamera is
	// outside it, which is the whole reason for docs/93 D3's two rules.
	roomCapMaskBeforeR89 = RoomCapChat | RoomCapVoice
)

var (
	goldenCameraNonce = []byte{0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf}

	goldenCameraRoster = RoomEvent{
		Seq:  7,
		Kind: RoomEventCameraRosterUpdated,
		Cameras: []RoomCamera{
			{ParticipantID: 2, BroadcastID: "ABCDEF", Live: true},
			{ParticipantID: 5, BroadcastID: "K7XQ2M"},
		},
		StreamOwners: []RoomStreamOwner{{BroadcastID: "GHJKMN", ParticipantID: 2}},
	}
)

func TestCameraAllocations(t *testing.T) {
	if RoomCapCamera != 0x04 {
		t.Fatal("RoomCapCamera drifted from docs/93 D3")
	}
	if RoomCommandCameraStart != 0x60 || RoomCommandCameraAttach != 0x61 ||
		RoomCommandCameraStop != 0x62 || RoomCommandCameraWatch != 0x63 {
		t.Fatal("camera command kinds drifted from docs/93 §5.1")
	}
	if RoomEventCameraTicket != 0x60 || RoomEventCameraRosterUpdated != 0x61 || RoomEventCameraViewTicket != 0x62 {
		t.Fatal("camera event kinds drifted from docs/93 §5.1")
	}
	if CameraNonceSize != 16 || MaxCameraTicketLen != 512 || MaxRoomCameras != 255 || MaxRoomStreamOwners != 255 {
		t.Fatal("camera size constants drifted")
	}
	if RoomCameraFlagLive != 0x01 {
		t.Fatal("RoomCameraFlagLive drifted")
	}
	// The largest roster the wire can say fits one record.
	full := RoomEvent{Kind: RoomEventCameraRosterUpdated,
		Cameras: make([]RoomCamera, MaxRoomCameras), StreamOwners: make([]RoomStreamOwner, MaxRoomStreamOwners)}
	for i := range full.Cameras {
		full.Cameras[i] = RoomCamera{ParticipantID: uint16(i), BroadcastID: "ABCDEF", Live: true}
	}
	for i := range full.StreamOwners {
		full.StreamOwners[i] = RoomStreamOwner{BroadcastID: "ABCDEF", ParticipantID: uint16(i)}
	}
	got, err := AppendRoomEvent(nil, full)
	if err != nil || len(got) > MaxRoomRecordSize {
		t.Fatalf("full camera roster: %d bytes, %v", len(got), err)
	}
	back, err := ParseRoomEvent(got)
	if err != nil || !reflect.DeepEqual(back, full) {
		t.Fatalf("full camera roster did not round-trip: %v", err)
	}
}

// docs/93 D3: 0x04 is new to every shipped parser. The parsers released
// before R89 cannot be run from here, so their mask is restated as
// roomCapMaskBeforeR89 and this test pins both sides of the change: the old
// mask refuses the bit in wantCaps and in caps (which is why the relay must
// never send it to a client that did not ask, and why a client must retry a
// refused hello without it), and the widened parsers accept it and still
// refuse the next unknown bit.
func TestRoomCapCameraIsNewToEveryParserBeforeR89(t *testing.T) {
	if RoomCapCamera&roomCapMaskBeforeR89 != 0 {
		t.Fatal("RoomCapCamera was inside the pre-R89 mask: D3's rules would be unnecessary")
	}
	if roomCapMaskBeforeR97 != roomCapMaskBeforeR89|RoomCapCamera {
		t.Fatalf("pre-R97 mask = 0x%02x: R89 widened the pre-R89 mask by RoomCapCamera and nothing else", roomCapMaskBeforeR97)
	}
	// What a pre-R89 parser did with a caps byte, in wantCaps and in caps.
	preR89Accepts := func(caps uint8) bool { return caps&^uint8(roomCapMaskBeforeR89) == 0 }

	hello := mustHex(t, goldenRoomHelloHex)
	state := mustHex(t, goldenRoomStateStaticHex)
	for _, caps := range []uint8{RoomCapCamera, RoomCapVoice | RoomCapCamera, RoomCapChat | RoomCapVoice | RoomCapCamera} {
		if preR89Accepts(caps) {
			t.Fatalf("pre-R89 mask accepts 0x%02x", caps)
		}
		h, err := ParseRoomHello(patch(hello, 4, caps))
		if err != nil || h.WantCaps != caps {
			t.Fatalf("ParseRoomHello wantCaps 0x%02x = %+v, %v", caps, h, err)
		}
		s, err := ParseRoomState(patch(state, 3, caps))
		if err != nil || s.Caps != caps {
			t.Fatalf("ParseRoomState caps 0x%02x = %+v, %v", caps, s, err)
		}
	}
	// The widening is one bit: 0x10 and above stay reserved in both (R97
	// claims 0x08, ask_test.go).
	for _, caps := range []uint8{0x10, RoomCapCamera | 0x10, 0x80} {
		if _, err := ParseRoomHello(patch(hello, 4, caps)); !errors.Is(err, ErrBadRoomHello) {
			t.Errorf("ParseRoomHello wantCaps 0x%02x: %v", caps, err)
		}
		if _, err := AppendRoomHello(nil, RoomHello{Protocol: 1, WantCaps: caps}); !errors.Is(err, ErrBadRoomHello) {
			t.Errorf("AppendRoomHello wantCaps 0x%02x: %v", caps, err)
		}
		if _, err := ParseRoomState(patch(state, 3, caps)); !errors.Is(err, ErrBadRoomState) {
			t.Errorf("ParseRoomState caps 0x%02x: %v", caps, err)
		}
		if _, err := AppendRoomState(nil, RoomState{Code: "x", Caps: caps}); !errors.Is(err, ErrBadRoomState) {
			t.Errorf("AppendRoomState caps 0x%02x: %v", caps, err)
		}
	}
}

// RoomState and RoomAttachment are byte-identical after R89: the only change
// a camera room makes to a snapshot is the caps byte.
func TestGoldenRoomHelloAndStateWithCameraCap(t *testing.T) {
	want := mustHex(t, goldenRoomHelloCameraHex)
	h := goldenRoomHello
	h.WantCaps = RoomCapVoice | RoomCapCamera
	got, err := AppendRoomHello(nil, h)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("AppendRoomHello = %x, %v; want %x", got, err, want)
	}
	if back, err := ParseRoomHello(want); err != nil || back != h {
		t.Fatalf("ParseRoomHello = %+v, %v", back, err)
	}

	s := goldenRoomStateStatic
	s.Caps = RoomCapCamera
	wantState := patch(mustHex(t, goldenRoomStateStaticHex), 3, 0x04)
	gotState, err := AppendRoomState(nil, s)
	if err != nil || !bytes.Equal(gotState, wantState) {
		t.Fatalf("AppendRoomState = %x, %v; want %x", gotState, err, wantState)
	}
	if back, err := ParseRoomState(wantState); err != nil || !reflect.DeepEqual(back, s) {
		t.Fatalf("ParseRoomState = %+v, %v", back, err)
	}
}

func TestGoldenRoomCommandsCamera(t *testing.T) {
	for _, tc := range []struct {
		name string
		hex  string
		want RoomCommand
	}{
		{"start", goldenRoomCommandCameraStartHex, RoomCommand{Kind: RoomCommandCameraStart}},
		{"attach", goldenRoomCommandCameraAttachHex, RoomCommand{Kind: RoomCommandCameraAttach,
			BroadcastID: "ABCDEF", ResumeToken: goldenResumeToken, CameraNonce: goldenCameraNonce}},
		{"stop", goldenRoomCommandCameraStopHex, RoomCommand{Kind: RoomCommandCameraStop}},
		{"watch", goldenRoomCommandCameraWatchHex, RoomCommand{Kind: RoomCommandCameraWatch}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := mustHex(t, tc.hex)
			got, err := AppendRoomCommand(nil, tc.want)
			if err != nil || !bytes.Equal(got, want) {
				t.Fatalf("AppendRoomCommand = %x, %v; want %x", got, err, want)
			}
			c, err := ParseRoomCommand(want)
			if err != nil || !reflect.DeepEqual(c, tc.want) {
				t.Fatalf("ParseRoomCommand = %+v, %v", c, err)
			}
			// Strict: no trailing byte on any of them.
			if _, err := ParseRoomCommand(append(append([]byte(nil), want...), 0)); !errors.Is(err, ErrBadRoomCommand) {
				t.Fatalf("trailing byte: %v", err)
			}
		})
	}
	good := mustHex(t, goldenRoomCommandCameraAttachHex)
	for name, msg := range map[string][]byte{
		"token length 15":  patch(good, 10, 0x0f),
		"token length 17":  patch(good, 10, 0x11),
		"nonce length 15":  patch(good, 27, 0x0f),
		"nonce length 17":  patch(good, 27, 0x11),
		"bad broadcast id": patch(good, 4, '0'),
		"overrun":          good[:len(good)-1],
		"no nonce":         good[:27],
	} {
		if _, err := ParseRoomCommand(msg); !errors.Is(err, ErrBadRoomCommand) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, c := range map[string]RoomCommand{
		"short token":      {Kind: RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: []byte{1}, CameraNonce: goldenCameraNonce},
		"short nonce":      {Kind: RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: goldenResumeToken, CameraNonce: []byte{1}},
		"no nonce":         {Kind: RoomCommandCameraAttach, BroadcastID: "ABCDEF", ResumeToken: goldenResumeToken},
		"bad broadcast id": {Kind: RoomCommandCameraAttach, BroadcastID: "0OIL11", ResumeToken: goldenResumeToken, CameraNonce: goldenCameraNonce},
	} {
		if _, err := AppendRoomCommand(nil, c); !errors.Is(err, ErrBadRoomCommand) {
			t.Errorf("append %s: %v", name, err)
		}
	}
	// A lower-case ID normalizes, as in Attach.
	lower := append([]byte(nil), good...)
	copy(lower[4:10], "abcdef")
	if c, err := ParseRoomCommand(lower); err != nil || c.BroadcastID != "ABCDEF" {
		t.Fatalf("lower-case id: %+v, %v", c, err)
	}
}

func TestGoldenRoomEventCameraTicket(t *testing.T) {
	want := mustHex(t, goldenRoomEventCameraTicketHex)
	ev := RoomEvent{Seq: 7, Kind: RoomEventCameraTicket, CameraNonce: goldenCameraNonce, CameraTicket: []byte{0xaa, 0xbb}}
	got, err := AppendRoomEvent(nil, ev)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("AppendRoomEvent = %x, %v; want %x", got, err, want)
	}
	back, err := ParseRoomEvent(want)
	if err != nil || !reflect.DeepEqual(back, ev) {
		t.Fatalf("ParseRoomEvent = %+v, %v", back, err)
	}
	for name, msg := range map[string][]byte{
		"nonce length 15": patch(want, 7, 0x0f),
		"nonce length 17": patch(want, 7, 0x11),
		"empty ticket":    append(append([]byte(nil), want[:24]...), 0, 0),
		"oversize ticket": patch(want, 24, 0x02), // ticketLen 0x0202 > MaxCameraTicketLen
		"overrun":         want[:len(want)-1],
		"trailing":        append(append([]byte(nil), want...), 0),
	} {
		if _, err := ParseRoomEvent(msg); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, e := range map[string]RoomEvent{
		"no nonce":        {Kind: RoomEventCameraTicket, CameraTicket: []byte{1}},
		"short nonce":     {Kind: RoomEventCameraTicket, CameraNonce: []byte{1}, CameraTicket: []byte{1}},
		"empty ticket":    {Kind: RoomEventCameraTicket, CameraNonce: goldenCameraNonce},
		"oversize ticket": {Kind: RoomEventCameraTicket, CameraNonce: goldenCameraNonce, CameraTicket: make([]byte, MaxCameraTicketLen+1)},
	} {
		if _, err := AppendRoomEvent(nil, e); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("append %s: %v", name, err)
		}
	}
	// The largest ticket fits.
	e := RoomEvent{Kind: RoomEventCameraTicket, CameraNonce: goldenCameraNonce, CameraTicket: make([]byte, MaxCameraTicketLen)}
	if got, err := AppendRoomEvent(nil, e); err != nil {
		t.Fatalf("max ticket: %v", err)
	} else if back, err := ParseRoomEvent(got); err != nil || !reflect.DeepEqual(back, e) {
		t.Fatalf("max ticket round trip: %v", err)
	}
}

func TestGoldenRoomEventCameraRoster(t *testing.T) {
	for _, tc := range []struct {
		name string
		hex  string
		ev   RoomEvent
	}{
		{"two cameras one owner", goldenRoomEventCameraRosterHex, goldenCameraRoster},
		{"empty", goldenRoomEventCameraRosterEmptyHex, RoomEvent{Seq: 7, Kind: RoomEventCameraRosterUpdated}},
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
	good := mustHex(t, goldenRoomEventCameraRosterHex)
	for name, msg := range map[string][]byte{
		"reserved camera flag":   patch(good, 17, 0x02),
		"bad camera id":          patch(good, 11, '0'),
		"camera id length 5":     patch(good, 10, 0x05),
		"bad owner id":           patch(good, 30, '0'),
		"camera count too large": patch(good, 7, 0x03),
		"owner count too large":  patch(good, 28, 0x02),
		"overrun":                good[:len(good)-1],
		"no owner count":         good[:28],
		"trailing":               append(append([]byte(nil), good...), 0),
	} {
		if _, err := ParseRoomEvent(msg); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, e := range map[string]RoomEvent{
		"bad camera id":   {Kind: RoomEventCameraRosterUpdated, Cameras: []RoomCamera{{BroadcastID: "0OIL11"}}},
		"empty camera id": {Kind: RoomEventCameraRosterUpdated, Cameras: []RoomCamera{{}}},
		"bad owner id":    {Kind: RoomEventCameraRosterUpdated, StreamOwners: []RoomStreamOwner{{BroadcastID: "0OIL11"}}},
		"too many cameras": {Kind: RoomEventCameraRosterUpdated,
			Cameras: make([]RoomCamera, MaxRoomCameras+1)},
		"too many owners": {Kind: RoomEventCameraRosterUpdated,
			StreamOwners: make([]RoomStreamOwner, MaxRoomStreamOwners+1)},
	} {
		if _, err := AppendRoomEvent(nil, e); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("append %s: %v", name, err)
		}
	}
	// IDs normalize on parse, as everywhere else in the room protocol.
	lower := append([]byte(nil), good...)
	copy(lower[11:17], "abcdef")
	if e, err := ParseRoomEvent(lower); err != nil || e.Cameras[0].BroadcastID != "ABCDEF" {
		t.Fatalf("lower-case id: %+v, %v", e, err)
	}
}

func TestGoldenRoomEventCameraViewTicket(t *testing.T) {
	want := mustHex(t, goldenRoomEventCameraViewTicketHex)
	ev := RoomEvent{Seq: 7, Kind: RoomEventCameraViewTicket, CameraViewTTLMillis: 60000, CameraViewTicket: []byte{0xcc, 0xdd}}
	got, err := AppendRoomEvent(nil, ev)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("AppendRoomEvent = %x, %v; want %x", got, err, want)
	}
	back, err := ParseRoomEvent(want)
	if err != nil || !reflect.DeepEqual(back, ev) {
		t.Fatalf("ParseRoomEvent = %+v, %v", back, err)
	}
	for name, msg := range map[string][]byte{
		"zero ttl":        mustHex(t, "0115"+"00000007"+"62"+"00000000"+"0002"+"ccdd"),
		"empty ticket":    mustHex(t, "0115"+"00000007"+"62"+"0000ea60"+"0000"),
		"oversize ticket": patch(want, 11, 0x02), // ticketLen 0x0202 > MaxCameraTicketLen
		"overrun":         want[:len(want)-1],
		"trailing":        append(append([]byte(nil), want...), 0),
	} {
		if _, err := ParseRoomEvent(msg); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for name, e := range map[string]RoomEvent{
		"zero ttl":        {Kind: RoomEventCameraViewTicket, CameraViewTicket: []byte{1}},
		"empty ticket":    {Kind: RoomEventCameraViewTicket, CameraViewTTLMillis: 1},
		"oversize ticket": {Kind: RoomEventCameraViewTicket, CameraViewTTLMillis: 1, CameraViewTicket: make([]byte, MaxCameraTicketLen+1)},
	} {
		if _, err := AppendRoomEvent(nil, e); !errors.Is(err, ErrBadRoomEvent) {
			t.Errorf("append %s: %v", name, err)
		}
	}
	// The TTL is a full uint32.
	max := RoomEvent{Kind: RoomEventCameraViewTicket, CameraViewTTLMillis: 0xffffffff, CameraViewTicket: []byte{1}}
	if got, err := AppendRoomEvent(nil, max); err != nil {
		t.Fatalf("max ttl: %v", err)
	} else if back, err := ParseRoomEvent(got); err != nil || back.CameraViewTTLMillis != 0xffffffff {
		t.Fatalf("max ttl round trip: %+v, %v", back, err)
	}
}

// A parser without the camera kinds skips them. That is what every client
// released before R89 does with these exact records (its default branch),
// and what this parser still does with the rest of the 0x60–0x6F range: the
// header fields come back filled in, so the reader keeps its place in the
// sequence and a relay can answer RoomRejectUnsupported.
func TestCameraRangeUnknownKindsStaySkippable(t *testing.T) {
	// The first unallocated kinds, the end of the range, and a record with
	// a payload this parser cannot know the shape of.
	for _, kind := range []byte{0x63, 0x64, 0x6f} {
		for _, payload := range []string{"", "0102030405"} {
			msg := append(mustHex(t, "0115"+"00000009"), kind)
			msg = append(msg, mustHex(t, payload)...)
			e, err := ParseRoomEvent(msg)
			if !errors.Is(err, ErrUnknownRoomKind) || e.Seq != 9 || e.Kind != kind {
				t.Errorf("event 0x%02x payload %q: %+v, %v", kind, payload, e, err)
			}
		}
		if _, err := AppendRoomEvent(nil, RoomEvent{Kind: kind}); !errors.Is(err, ErrUnknownRoomKind) {
			t.Errorf("append event 0x%02x: %v", kind, err)
		}
	}
	for _, kind := range []byte{0x64, 0x65, 0x6f} {
		for _, payload := range []string{"", "0102030405"} {
			msg := append(mustHex(t, "0116"), kind)
			msg = append(msg, mustHex(t, payload)...)
			c, err := ParseRoomCommand(msg)
			if !errors.Is(err, ErrUnknownRoomKind) || c.Kind != kind {
				t.Errorf("command 0x%02x payload %q: %+v, %v", kind, payload, c, err)
			}
		}
		if _, err := AppendRoomCommand(nil, RoomCommand{Kind: kind}); !errors.Is(err, ErrUnknownRoomKind) {
			t.Errorf("append command 0x%02x: %v", kind, err)
		}
	}
	// The camera events are out of sequence: the vectors above carry seq 7
	// three times over, and a reader that skips them as unknown reads the
	// same header fields a reader that knows them does.
	for _, h := range []string{goldenRoomEventCameraTicketHex, goldenRoomEventCameraRosterHex, goldenRoomEventCameraViewTicketHex} {
		e, err := ParseRoomEvent(mustHex(t, h))
		if err != nil || e.Seq != 7 {
			t.Errorf("%s: seq %d, %v", h, e.Seq, err)
		}
	}
}

// roomGoldenSeeds is every room control vector: the R42 set, R79's voice
// kinds, R89's camera kinds and R91's voice privacy and voice listening.
var roomGoldenSeeds = []string{
	goldenRoomReportPersonHex, goldenRoomReportVoiceHex, goldenRoomReportAckHex, goldenRoomStreamOwnersHex,
	goldenRoomHelloHex, goldenRoomHelloCameraHex,
	goldenRoomStateDynamicHex, goldenRoomStateStaticHex,
	goldenRoomEventJoinedHex, goldenRoomEventLeftHex, goldenRoomEventAttachmentUpdatedHex,
	goldenRoomEventAttachmentRemovedHex, goldenRoomEventEndingHex, goldenRoomEventRejectedHex,
	goldenRoomEventVoiceTicketHex, goldenRoomEventVoiceRosterHex, goldenRoomEventVoiceRosterEmptyHex,
	goldenRoomEventVoicePrivacyPrivateHex, goldenRoomEventVoicePrivacyOpenHex,
	goldenRoomEventVoiceListeningHex, goldenRoomEventVoiceListeningEmptyHex,
	goldenRoomEventCameraTicketHex, goldenRoomEventCameraRosterHex, goldenRoomEventCameraRosterEmptyHex,
	goldenRoomEventCameraViewTicketHex,
	goldenRoomCommandAttachHex, goldenRoomCommandDetachHex, goldenRoomCommandNickHex,
	goldenRoomCommandEndHex, goldenRoomCommandResyncHex, goldenRoomCommandVoiceJoinHex,
	goldenRoomCommandCameraStartHex, goldenRoomCommandCameraAttachHex,
	goldenRoomCommandCameraStopHex, goldenRoomCommandCameraWatchHex,
}

// checkRoomParsers runs the four room parsers over data. They must never
// panic, and whatever one of them accepts must re-encode and parse back to
// the same value: the encoders and parsers agree on every accepted input.
// (Bytes are not compared: a broadcast ID normalizes to upper case.)
func checkRoomParsers(t *testing.T, data []byte) {
	t.Helper()
	if h, err := ParseRoomHello(data); err == nil {
		enc, err := AppendRoomHello(nil, h)
		if err != nil {
			t.Fatalf("hello %x parsed but does not encode: %v", data, err)
		}
		if back, err := ParseRoomHello(enc); err != nil || back != h {
			t.Fatalf("hello %x: round trip %+v, %v", data, back, err)
		}
	}
	if s, err := ParseRoomState(data); err == nil {
		enc, err := AppendRoomState(nil, s)
		if err != nil {
			t.Fatalf("state %x parsed but does not encode: %v", data, err)
		}
		if back, err := ParseRoomState(enc); err != nil || !reflect.DeepEqual(back, s) {
			t.Fatalf("state %x: round trip %+v, %v", data, back, err)
		}
	}
	if e, err := ParseRoomEvent(data); err == nil {
		enc, err := AppendRoomEvent(nil, e)
		if err != nil {
			t.Fatalf("event %x parsed but does not encode: %v", data, err)
		}
		if back, err := ParseRoomEvent(enc); err != nil || !reflect.DeepEqual(back, e) {
			t.Fatalf("event %x: round trip %+v, %v", data, back, err)
		}
	} else if errors.Is(err, ErrUnknownRoomKind) && (len(data) < 7 || e.Kind != data[6]) {
		t.Fatalf("event %x: unknown kind without its header: %+v", data, e)
	}
	if c, err := ParseRoomCommand(data); err == nil {
		enc, err := AppendRoomCommand(nil, c)
		if err != nil {
			t.Fatalf("command %x parsed but does not encode: %v", data, err)
		}
		if back, err := ParseRoomCommand(enc); err != nil || !reflect.DeepEqual(back, c) {
			t.Fatalf("command %x: round trip %+v, %v", data, back, err)
		}
	} else if errors.Is(err, ErrUnknownRoomKind) && (len(data) < 3 || c.Kind != data[2]) {
		t.Fatalf("command %x: unknown kind without its header: %+v", data, c)
	}
}

// Every truncation and every single-byte corruption of every room vector:
// no panic, and no accepted input the encoders disagree with.
func TestRoomParsersFuzzNeverPanic(t *testing.T) {
	for _, h := range roomGoldenSeeds {
		seed := mustHex(t, h)
		for n := 0; n <= len(seed); n++ {
			checkRoomParsers(t, seed[:n])
		}
		for i := range seed {
			for _, v := range []byte{0x00, 0x01, 0x02, 0x04, 0x05, 0x06, 0x0f, 0x10, 0x11, 0x7f, 0x80, 0xff} {
				checkRoomParsers(t, patch(seed, i, v))
			}
		}
		// Every kind byte over an otherwise valid event and command.
		if seed[1] == TypeRoomEvent || seed[1] == TypeRoomCommand {
			at := 6
			if seed[1] == TypeRoomCommand {
				at = 2
			}
			for v := 0; v < 256; v++ {
				checkRoomParsers(t, patch(seed, at, byte(v)))
			}
		}
	}
}

// FuzzParseRoom is the same property under the fuzzer (go test -fuzz
// FuzzParseRoom ./wire); as a plain test it runs the seeds.
func FuzzParseRoom(f *testing.F) {
	for _, h := range roomGoldenSeeds {
		b, err := hex.DecodeString(h)
		if err != nil {
			f.Fatalf("bad seed hex %q: %v", h, err)
		}
		f.Add(b)
	}
	f.Add([]byte{})
	f.Add([]byte{0x01, 0x15})
	f.Fuzz(func(t *testing.T, data []byte) {
		checkRoomParsers(t, data)
	})
}
