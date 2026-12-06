package serve

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// R91 (docs/95 D3): the call cap is a gawk_limit series only where calls
// are on, as the camera and voice caps are.
func TestCallLimitOnlyWithCalls(t *testing.T) {
	if _, ok := limits(config.Config{Rooms: true, RoomCameras: true, MaxCallsPerIP: 2})["max_calls_per_ip"]; ok {
		t.Error("a max_calls_per_ip limit series without calls")
	}
	on := limits(config.Config{Rooms: true, RoomCameras: true, RoomCalls: true, MaxCallsPerIP: 7})
	if on["max_calls_per_ip"] != 7 {
		t.Errorf("call limit = %v", on)
	}
}

// R91 CL9 (docs/95 §5.9): the peek caps are gawk_limit series only where
// rooms are on.
func TestPeekLimitsOnlyWithRooms(t *testing.T) {
	off := limits(config.Config{RoomMaxPeeks: 50, RoomMaxPeeksPerIP: 8})
	if _, ok := off["room_max_peeks"]; ok {
		t.Error("a room_max_peeks limit series without rooms")
	}
	if _, ok := off["room_max_peeks_per_ip"]; ok {
		t.Error("a room_max_peeks_per_ip limit series without rooms")
	}
	on := limits(config.Config{Rooms: true, RoomMaxPeeks: 31, RoomMaxPeeksPerIP: 5})
	if on["room_max_peeks"] != 31 || on["room_max_peeks_per_ip"] != 5 {
		t.Errorf("peek limits = %v", on)
	}
}

// runCalls starts the whole relay as main runs it with args and hands probe
// a dialer for it; probe's error ends the run.
func runCalls(t *testing.T, args []string, probe func(ctx context.Context, w Wired, dial func(path string) (*webtransport.Session, int, error)) error) {
	t.Helper()
	noKube(t)
	cert, err := tlsutil.GenerateDevCert([]string{"localhost", "127.0.0.1"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert.Leaf)
	clientTLS := &tls.Config{RootCAs: pool, ServerName: "localhost", NextProtos: []string{"h3"}}
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := pc.LocalAddr().String()
	pc.Close()
	cfg := parseCfg(t, append([]string{"-addr", addr, "-metrics-addr", "off"}, args...)...)

	done := errors.New("done")
	var failure error
	err = Run(t.Context(), cfg, func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return &cert, nil }, slog.New(slog.DiscardHandler), Options{
		Extra: []func(context.Context, Wired) error{func(ctx context.Context, w Wired) error {
			dial := func(path string) (*webtransport.Session, int, error) {
				d := webtransport.Transport{TLSClientConfig: clientTLS,
					QUICConfig: &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true}}
				t.Cleanup(func() { d.Close() })
				deadline := time.Now().Add(10 * time.Second)
				for {
					rsp, sess, err := d.Dial(ctx, "https://"+addr+path, nil)
					if err == nil {
						return sess, 0, nil
					}
					if rsp != nil {
						return nil, rsp.StatusCode, err
					}
					if time.Now().After(deadline) {
						return nil, 0, err
					}
					time.Sleep(50 * time.Millisecond)
				}
			}
			failure = probe(ctx, w, dial)
			return done
		}},
	})
	if !errors.Is(err, done) {
		t.Fatalf("Run = %v", err)
	}
	if failure != nil {
		t.Fatal(failure)
	}
}

// The whole relay as main runs it, with -room-calls: /room/new?call=1 mints
// a room with cameras and no broadcast, behind the publish secret, and the
// cap is exported. Each step needs a piece of production wiring the unit
// tests install by hand: -room-calls and -room-cameras reaching the
// registry (roomOptions), the transport's token key reaching it (SetRooms),
// and -publish-secret reaching the call gate. Wired only into a test
// helper, every other call test would still pass (the R2 rule).
func TestRunWiresRoomCallsEndToEnd(t *testing.T) {
	runCalls(t, []string{"-rooms", "-room-cameras", "-room-calls", "-max-calls-per-ip", "7", "-publish-secret", "s3cret"},
		func(ctx context.Context, w Wired, dial func(string) (*webtransport.Session, int, error)) error {
			if _, status, _ := dial("/room/new?call=1"); status != http.StatusForbidden {
				return fmt.Errorf("a call without the publish secret: status %d, want 403", status)
			}
			if _, status, _ := dial("/room/new"); status != http.StatusNotFound {
				return fmt.Errorf("a mint with no broadcast and no call=1: status %d, want 404", status)
			}
			sess, status, err := dial("/room/new?call=1&secret=s3cret")
			if err != nil {
				return fmt.Errorf("the call mint: status %d: %v", status, err)
			}
			stream, err := sess.OpenStreamSync(ctx)
			if err != nil {
				return err
			}
			c := &camSession{sess: sess, stream: stream}
			hello, _ := wire.AppendRoomHello(nil, wire.RoomHello{Protocol: wire.RoomProtocolVersion, ClientKind: wire.RoomClientWebViewer, Nickname: "a", WantCaps: wire.RoomCapCamera})
			if err := c.send(hello); err != nil {
				return err
			}
			rec, err := c.next()
			if err != nil {
				return fmt.Errorf("no RoomState: %v", err)
			}
			st, err := wire.ParseRoomState(rec)
			if err != nil {
				return err
			}
			if st.Flags != wire.RoomStateFlagDynamic|wire.RoomStateFlagCreator|wire.RoomStateFlagAttachOK || st.Caps != wire.RoomCapCamera ||
				len(st.CreatorToken) != wire.RoomCreatorTokenSize || len(st.Attachments) != 0 {
				return fmt.Errorf("the call's first state = %+v", st)
			}
			// The camera ticket is granted: the room really has cameras.
			start, _ := wire.AppendRoomCommand(nil, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
			if err := c.send(start); err != nil {
				return err
			}
			if _, err := c.event(wire.RoomEventCameraTicket); err != nil {
				return fmt.Errorf("no camera ticket in a call: %v", err)
			}
			mfs, err := w.Prom.Gather()
			if err != nil {
				return err
			}
			found := false
			for _, mf := range mfs {
				if mf.GetName() != "gawk_limit" {
					continue
				}
				for _, m := range mf.GetMetric() {
					for _, l := range m.GetLabel() {
						if l.GetValue() == "max_calls_per_ip" {
							found = true
							if m.GetGauge().GetValue() != 7 {
								return fmt.Errorf("gawk_limit max_calls_per_ip = %v, want 7", m.GetGauge().GetValue())
							}
						}
					}
				}
			}
			if !found {
				return errors.New("no gawk_limit max_calls_per_ip series with calls on")
			}
			return nil
		})
}

// Without -room-calls the same relay answers a call mint with 404, with or
// without the secret.
func TestRunWithoutRoomCallsRefusesACall(t *testing.T) {
	runCalls(t, []string{"-rooms", "-room-cameras", "-publish-secret", "s3cret"},
		func(_ context.Context, _ Wired, dial func(string) (*webtransport.Session, int, error)) error {
			for _, path := range []string{"/room/new?call=1", "/room/new?call=1&secret=s3cret"} {
				if _, status, _ := dial(path); status != http.StatusNotFound {
					return fmt.Errorf("%s without -room-calls: status %d, want 404", path, status)
				}
			}
			return nil
		})
}
