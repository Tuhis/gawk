package roomsrv

// R93 CT2 (docs/97 D9, D11): the call session's telemetry hello. Home's
// registry sends it once per join, behind the RoomState and the rosters, to
// a participant that asked for cameras in a room that has them, and only
// when the transport installed a minting hook (the fleet collects
// telemetry). Never on a resync.

import (
	"bytes"
	"encoding/hex"
	"sync"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

const telemetryTestRoomKeyHex = "a1a2a3a4a5a6"

// callTelemetryHook records the room keys the registry minted for.
type callTelemetryHook struct {
	mu   sync.Mutex
	keys [][]byte
}

func (h *callTelemetryHook) mint(roomKey []byte) (wire.TelemetryHello, string, bool) {
	h.mu.Lock()
	h.keys = append(h.keys, append([]byte(nil), roomKey...))
	h.mu.Unlock()
	return wire.TelemetryHello{
		Enabled:          true,
		ReportIntervalMs: 2000,
		Token:            bytes.Repeat([]byte{0x5a}, wire.TelemetrySessionTokenSize),
		BroadcastKey:     roomKey,
	}, "https://t.example/v1/ingest", true
}

func (h *callTelemetryHook) calls() [][]byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([][]byte(nil), h.keys...)
}

// newTelemetryCamFixture is newCamFixture with an obfuscator that yields a
// real 6-byte room key and, when hook is set, the minting hook installed.
// It also adds a static room "plain" without cameras.
func newTelemetryCamFixture(t *testing.T, hook *callTelemetryHook) *camFixture {
	t.Helper()
	f := newCamFixture(t, func(o *Options) {
		o.Obfuscate = func(string) string { return telemetryTestRoomKeyHex }
		if hook != nil {
			o.CallTelemetry = hook.mint
		}
	})
	if err := f.reg.UpsertStatic(StaticRoom{Code: "plain"}); err != nil {
		t.Fatal(err)
	}
	return f
}

// recordsUntilMarker returns every record c received up to (not including)
// the ParticipantJoined event a fresh marker participant's join causes: the
// writer is FIFO, so that event fences everything enqueued before it.
func (f *fixture) recordsUntilMarker(t *testing.T, code string, c *fakeConn, marker string) []any {
	t.Helper()
	f.join(t, code, marker, Grants{}, nil)
	var out []any
	for {
		rec := c.next(t)
		if e, ok := rec.(wire.RoomEvent); ok && e.Kind == wire.RoomEventParticipantJoined && e.Participant.Nickname == marker {
			return out
		}
		out = append(out, rec)
	}
}

func telemetryHellos(recs []any) []wire.RoomEvent {
	var out []wire.RoomEvent
	for _, rec := range recs {
		if e, ok := rec.(wire.RoomEvent); ok && e.Kind == wire.RoomEventTelemetryHello {
			out = append(out, e)
		}
	}
	return out
}

func TestCallTelemetryHelloSentBehindStateAndRosters(t *testing.T) {
	hook := &callTelemetryHook{}
	f := newTelemetryCamFixture(t, hook)
	c := newFakeConn()
	if _, err := f.reg.Join("faces", wire.RoomHello{Protocol: 1, Nickname: "ann", WantCaps: wire.RoomCapCamera}, Grants{AttachOK: true}, nil, c); err != nil {
		t.Fatal(err)
	}
	recs := f.recordsUntilMarker(t, "faces", c, "marker")
	if len(recs) != 3 {
		t.Fatalf("join records = %d (%+v), want RoomState, camera roster, telemetry hello", len(recs), recs)
	}
	st, ok := recs[0].(wire.RoomState)
	if !ok || st.Caps&wire.RoomCapCamera == 0 {
		t.Fatalf("first record %+v, want a RoomState with the camera bit", recs[0])
	}
	if e, ok := recs[1].(wire.RoomEvent); !ok || e.Kind != wire.RoomEventCameraRosterUpdated {
		t.Fatalf("second record %+v, want the camera roster", recs[1])
	}
	e, ok := recs[2].(wire.RoomEvent)
	if !ok || e.Kind != wire.RoomEventTelemetryHello {
		t.Fatalf("third record %+v, want the telemetry hello", recs[2])
	}
	// Out of sequence: the snapshot's seq, not advanced.
	if e.Seq != st.Seq {
		t.Errorf("hello seq %d, RoomState seq %d", e.Seq, st.Seq)
	}
	key, _ := hex.DecodeString(telemetryTestRoomKeyHex)
	want, wantURL, _ := (&callTelemetryHook{}).mint(key)
	if !e.TelemetryHello.Enabled || e.TelemetryHello.ReportIntervalMs != want.ReportIntervalMs ||
		!bytes.Equal(e.TelemetryHello.Token, want.Token) || !bytes.Equal(e.TelemetryHello.BroadcastKey, key) ||
		e.TelemetryURL != wantURL {
		t.Errorf("hello = %+v url %q, want the hook's", e.TelemetryHello, e.TelemetryURL)
	}
	if !bytes.Equal(st.Key, key) {
		t.Errorf("RoomState key %x, hello key %x: they must match", st.Key, key)
	}
	if calls := hook.calls(); len(calls) != 1 || !bytes.Equal(calls[0], key) {
		t.Errorf("hook calls = %x, want one with the room key", calls)
	}
}

func TestCallTelemetryHelloNotOnResync(t *testing.T) {
	hook := &callTelemetryHook{}
	f := newTelemetryCamFixture(t, hook)
	c := newFakeConn()
	p, err := f.reg.Join("faces", wire.RoomHello{Protocol: 1, Nickname: "ann", WantCaps: wire.RoomCapCamera}, Grants{AttachOK: true}, nil, c)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(telemetryHellos(f.recordsUntilMarker(t, "faces", c, "m1"))); n != 1 {
		t.Fatalf("hellos on join = %d, want 1", n)
	}
	p.HandleCommand(wire.RoomCommand{Kind: wire.RoomCommandResync})
	recs := f.recordsUntilMarker(t, "faces", c, "m2")
	if _, ok := recs[0].(wire.RoomState); !ok {
		t.Fatalf("resync did not answer with a RoomState: %+v", recs)
	}
	if n := len(telemetryHellos(recs)); n != 0 {
		t.Fatalf("hellos on resync = %d, want 0", n)
	}
	if n := len(hook.calls()); n != 1 {
		t.Fatalf("hook minted %d times, want once (the join)", n)
	}
}

func TestCallTelemetryHelloWithheld(t *testing.T) {
	for _, tc := range []struct {
		name    string
		hook    bool
		room    string
		caps    uint8
		grants  Grants
		comment string
	}{
		{"no cameras in the room", true, "plain", wire.RoomCapCamera, Grants{}, "not a call (docs/97 D1)"},
		{"did not ask for cameras", true, "faces", wire.RoomCapVoice, Grants{}, "an older client, or a native app"},
		{"no hook", false, "faces", wire.RoomCapCamera, Grants{}, "the fleet collects no telemetry"},
		{"over a pop link", true, "faces", wire.RoomCapCamera, Grants{VouchedBy: func(string) bool { return false }},
			"never sees the camera bit, so its room is no call to it"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hook := &callTelemetryHook{}
			var h *callTelemetryHook
			if tc.hook {
				h = hook
			}
			f := newTelemetryCamFixture(t, h)
			c := newFakeConn()
			if _, err := f.reg.Join(tc.room, wire.RoomHello{Protocol: 1, Nickname: "ann", WantCaps: tc.caps}, tc.grants, nil, c); err != nil {
				t.Fatal(err)
			}
			recs := f.recordsUntilMarker(t, tc.room, c, "marker")
			if _, ok := recs[0].(wire.RoomState); !ok {
				t.Fatalf("first record %+v, want a RoomState", recs[0])
			}
			if n := len(telemetryHellos(recs)); n != 0 {
				t.Fatalf("hellos = %d, want 0 (%s)", n, tc.comment)
			}
			if n := len(hook.calls()); n != 0 {
				t.Fatalf("hook minted %d times, want 0", n)
			}
		})
	}
}

// A hook that has nothing to give (ok false) sends nothing, and the join
// still succeeds.
func TestCallTelemetryHelloHookDeclines(t *testing.T) {
	f := newTelemetryCamFixture(t, nil)
	f.reg.SetCallTelemetry(func([]byte) (wire.TelemetryHello, string, bool) { return wire.TelemetryHello{}, "", false })
	c := newFakeConn()
	if _, err := f.reg.Join("faces", wire.RoomHello{Protocol: 1, Nickname: "ann", WantCaps: wire.RoomCapCamera}, Grants{}, nil, c); err != nil {
		t.Fatal(err)
	}
	if n := len(telemetryHellos(f.recordsUntilMarker(t, "faces", c, "marker"))); n != 0 {
		t.Fatalf("hellos = %d, want 0", n)
	}
}

// SetCallTelemetry is how the transport installs the hook after building
// the registry (it owns the telemetry key, as it owns the resume key).
func TestSetCallTelemetryInstallsHook(t *testing.T) {
	f := newTelemetryCamFixture(t, nil)
	hook := &callTelemetryHook{}
	f.reg.SetCallTelemetry(hook.mint)
	c := newFakeConn()
	if _, err := f.reg.Join("faces", wire.RoomHello{Protocol: 1, Nickname: "ann", WantCaps: wire.RoomCapCamera}, Grants{}, nil, c); err != nil {
		t.Fatal(err)
	}
	if n := len(telemetryHellos(f.recordsUntilMarker(t, "faces", c, "marker"))); n != 1 {
		t.Fatalf("hellos = %d, want 1", n)
	}
}
