package transport

// R93 CT2 (docs/97 D9, D10): the room registry's call telemetry hook. The
// transport owns the fleet key, so it fills the hook (SetRooms) and only
// when the fleet collects telemetry. internal/roomsrv's tests cover who
// gets the hello and when, against a fake hook.

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

func TestCallTelemetryHookMintsAParticipantToken(t *testing.T) {
	const advertised = "https://gawk.example.com/api/telemetry/v1/ingest"
	cfg := telemetryCfg()
	cfg.TelemetryAdvertiseURL = advertised
	srv := New(cfg, nil, nil, discardLog, nil)
	mint := srv.callTelemetry()
	if mint == nil {
		t.Fatal("no hook with the telemetry key set")
	}
	roomKey := []byte{0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6}
	hello, url, ok := mint(roomKey)
	if !ok || !hello.Enabled || url != advertised || !bytes.Equal(hello.BroadcastKey, roomKey) {
		t.Fatalf("hook = %+v %q %v", hello, url, ok)
	}
	if hello.ReportIntervalMs != uint16(cfg.TelemetryReportInterval.Milliseconds()) {
		t.Errorf("interval %d ms, want the fleet's %v", hello.ReportIntervalMs, cfg.TelemetryReportInterval)
	}
	if _, err := wire.VerifyTelemetrySessionToken(testTelemetryKey, hello.Token, roomKey, wire.TelemetryRoleParticipant, time.Now()); err != nil {
		t.Fatalf("token does not verify as a participant against the room key: %v", err)
	}
	for _, role := range []wire.TelemetryRole{wire.TelemetryRoleViewer, wire.TelemetryRoleBroadcaster} {
		if _, err := wire.VerifyTelemetrySessionToken(testTelemetryKey, hello.Token, roomKey, role, time.Now()); err == nil {
			t.Errorf("participant token verified as %s", role)
		}
	}
	// A bad key is nothing to give, never a panic or a malformed hello.
	if _, _, ok := mint([]byte{1, 2, 3}); ok {
		t.Error("hook minted for a 3-byte room key")
	}
}

func TestNoCallTelemetryHookWithoutTheKey(t *testing.T) {
	cfg := telemetryCfg()
	cfg.TelemetryKey = nil
	cfg.TelemetryAdvertiseURL = "https://gawk.example.com/api/telemetry/v1/ingest"
	if New(cfg, nil, nil, discardLog, nil).callTelemetry() != nil {
		t.Fatal("hook installed with no telemetry key")
	}
}

// Over the wire, through SetRooms (the production path, serve's run.go
// builds the registry without the hook): a camera-cap participant of a
// camera room reads one 0x70 behind its RoomState and roster, verifiable as
// a participant against the RoomState's key; with no key, none.
func TestCallTelemetryHelloOverTheWire(t *testing.T) {
	for _, withKey := range []bool{true, false} {
		name := "telemetry on"
		if !withKey {
			name = "telemetry off"
		}
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			relay := startCamRelay(t, ctx, func(c *config.Config) {
				if withKey {
					c.TelemetryKey = testTelemetryKey
					c.TelemetryReportInterval = 2 * time.Second
				}
			}, nil)
			if err := relay.reg.UpsertStatic(roomsrv.StaticRoom{Code: "faces", Cameras: true}); err != nil {
				t.Fatal(err)
			}
			alice, st := joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "alice")
			// Fence: a second join's ParticipantJoined follows anything the
			// relay queued for alice's join.
			joinCamera(t, ctx, relay.url("/room/faces"), relay.tls, "bob")
			var hellos []wire.RoomEvent
			for {
				msg := alice.next(t)
				_, typ, _ := wire.PeekType(msg)
				if typ != wire.TypeRoomEvent {
					continue
				}
				e, err := wire.ParseRoomEvent(msg)
				if err != nil {
					t.Fatal(err)
				}
				if e.Kind == wire.RoomEventParticipantJoined {
					break
				}
				if e.Kind == wire.RoomEventTelemetryHello {
					hellos = append(hellos, e)
				}
			}
			if !withKey {
				if len(hellos) != 0 {
					t.Fatalf("hellos = %d with telemetry off", len(hellos))
				}
				return
			}
			if len(hellos) != 1 {
				t.Fatalf("hellos = %d, want 1", len(hellos))
			}
			h := hellos[0].TelemetryHello
			if len(st.Key) != wire.RoomKeySize || !bytes.Equal(h.BroadcastKey, st.Key) {
				t.Fatalf("hello key %x, RoomState key %x", h.BroadcastKey, st.Key)
			}
			if _, err := wire.VerifyTelemetrySessionToken(testTelemetryKey, h.Token, st.Key, wire.TelemetryRoleParticipant, time.Now()); err != nil {
				t.Fatalf("token does not verify: %v", err)
			}
		})
	}
}
