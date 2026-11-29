package serve

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/roomsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// recordingCameraServer is the transport as wireRoomCameraSeams sees it.
type recordingCameraServer struct {
	confirmed, ended []roomsrv.CameraRef
	revoked          []roomsrv.CameraRevocation
}

func (r *recordingCameraServer) CameraConfirm(_ context.Context, ref roomsrv.CameraRef) error {
	r.confirmed = append(r.confirmed, ref)
	return errors.New("the transport's answer")
}
func (r *recordingCameraServer) CameraEnd(ref roomsrv.CameraRef) { r.ended = append(r.ended, ref) }
func (r *recordingCameraServer) CameraRevoked(rev roomsrv.CameraRevocation) {
	r.revoked = append(r.revoked, rev)
}

// R89 (docs/93 §5.2): the registry's three camera hooks reach the transport
// in production. Without them a home would mint tickets and then neither
// confirm an attach against the pod holding the broadcast, nor end a camera,
// nor close a removed participant's viewer sessions, and every unit test
// with its own fakes would stay green: the R2 shape, one registry over.
func TestRoomCameraSeamsAreAllWired(t *testing.T) {
	var ro roomsrv.Options
	srv := &recordingCameraServer{}
	wireRoomCameraSeams(&ro, srv)
	if ro.CameraConfirm == nil || ro.OnCameraEnd == nil || ro.OnCameraRevoked == nil {
		t.Fatalf("a camera seam is not wired: %+v", ro)
	}
	ref := roomsrv.CameraRef{Code: "faces", BroadcastID: "ABCDEF", Addr: "10.0.0.2:4433"}
	if err := ro.CameraConfirm(context.Background(), ref); err == nil || err.Error() != "the transport's answer" {
		t.Fatalf("CameraConfirm = %v", err)
	}
	ro.OnCameraEnd(ref)
	ro.OnCameraRevoked(roomsrv.CameraRevocation{Code: "faces", Participant: 3})
	if len(srv.confirmed) != 1 || len(srv.ended) != 1 || len(srv.revoked) != 1 || srv.revoked[0].Participant != 3 {
		t.Fatalf("the transport saw %+v", srv)
	}
}

// The camera caps are gawk_limit series only where cameras are on. Their
// third knob, -camera-max-bandwidth, is consumed by the transport when it
// mints a camera's hub: transport's TestCameraIngestCapIsEnforced walks it
// from the config to the dropped bytes.
func TestCameraLimitsOnlyWithCameras(t *testing.T) {
	off := limits(config.Config{MaxRoomCameras: 8, CameraMaxBandwidthBytes: 250_000})
	for _, name := range []string{"max_room_cameras", "camera_max_bandwidth_bytes"} {
		if _, ok := off[name]; ok {
			t.Errorf("a %s limit series without cameras", name)
		}
	}
	on := limits(config.Config{Rooms: true, RoomCameras: true, MaxRoomCameras: 12, CameraMaxBandwidthBytes: 375_000})
	if on["max_room_cameras"] != 12 || on["camera_max_bandwidth_bytes"] != 375_000 {
		t.Errorf("camera limits = %v", on)
	}
}

// camSession is a room control session as a client drives it.
type camSession struct {
	sess   *webtransport.Session
	stream *webtransport.Stream
}

func (c *camSession) send(msg []byte) error {
	rec, err := wire.AppendRoomRecord(nil, msg)
	if err != nil {
		return err
	}
	_, err = c.stream.Write(rec)
	return err
}

func (c *camSession) next() ([]byte, error) {
	_ = c.stream.SetReadDeadline(time.Now().Add(10 * time.Second))
	var hdr [wire.RoomRecordHeaderSize]byte
	if _, err := io.ReadFull(c.stream, hdr[:]); err != nil {
		return nil, err
	}
	n, err := wire.ParseRoomRecordLength(hdr[:])
	if err != nil {
		return nil, err
	}
	buf := make([]byte, n)
	_, err = io.ReadFull(c.stream, buf)
	return buf, err
}

// event reads until an event of kind.
func (c *camSession) event(kind uint8) (wire.RoomEvent, error) {
	for {
		rec, err := c.next()
		if err != nil {
			return wire.RoomEvent{}, err
		}
		if e, err := wire.ParseRoomEvent(rec); err == nil && e.Kind == kind {
			return e, nil
		}
	}
}

// The whole relay as main runs it, with -room-cameras: a participant of a
// rooms-file room with cameras publishes one with a ticket and no publish
// secret, the attach is confirmed against the pod's own bookkeeping, and
// when the participant's control session ends the relay closes the camera's
// publisher. Each step needs a different piece of production wiring: the
// flag reaching the registry and the transport, the transport's ticket key
// reaching the registry, and the registry's hooks reaching the transport
// (wireRoomCameraSeams). Wired only into a test helper, every other camera
// test would still pass.
func TestRunWiresRoomCamerasEndToEnd(t *testing.T) {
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
	roomsPath := filepath.Join(t.TempDir(), "rooms.json")
	if err := os.WriteFile(roomsPath, []byte(`[{"code":"faces","cameras":true},{"code":"plain"}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := parseCfg(t, "-addr", addr, "-metrics-addr", "off", "-rooms", "-rooms-file", roomsPath,
		"-room-cameras", "-max-room-cameras", "3", "-camera-max-bandwidth", "1mbps", "-publish-secret", "s3cret")

	done := errors.New("done")
	var failure string
	fail := func(format string, args ...any) error {
		failure = fmt.Sprintf(format, args...)
		return done
	}
	dial := func(ctx context.Context, path string) (*webtransport.Session, int, error) {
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
	join := func(ctx context.Context, code string) (*camSession, wire.RoomState, error) {
		// The rooms file loads beside the relay: wait for the room.
		var sess *webtransport.Session
		deadline := time.Now().Add(10 * time.Second)
		for {
			var status int
			var err error
			if sess, status, err = dial(ctx, "/room/"+code); err == nil {
				break
			}
			if status != http.StatusNotFound || time.Now().After(deadline) {
				return nil, wire.RoomState{}, fmt.Errorf("join %s: status %d: %w", code, status, err)
			}
			time.Sleep(50 * time.Millisecond)
		}
		stream, err := sess.OpenStreamSync(ctx)
		if err != nil {
			return nil, wire.RoomState{}, err
		}
		c := &camSession{sess: sess, stream: stream}
		hello, _ := wire.AppendRoomHello(nil, wire.RoomHello{Protocol: wire.RoomProtocolVersion, ClientKind: wire.RoomClientWebViewer, Nickname: "a", WantCaps: wire.RoomCapCamera})
		if err := c.send(hello); err != nil {
			return nil, wire.RoomState{}, err
		}
		rec, err := c.next()
		if err != nil {
			return nil, wire.RoomState{}, err
		}
		st, err := wire.ParseRoomState(rec)
		return c, st, err
	}

	err = Run(t.Context(), cfg, func(*tls.ClientHelloInfo) (*tls.Certificate, error) { return &cert, nil }, slog.New(slog.DiscardHandler), Options{
		Extra: []func(context.Context, Wired) error{func(ctx context.Context, w Wired) error {
			if _, st, err := join(ctx, "plain"); err != nil || st.Caps != 0 {
				return fail("the room without cameras: caps 0x%02x, %v", st.Caps, err)
			}
			c, st, err := join(ctx, "faces")
			if err != nil || st.Caps != wire.RoomCapCamera {
				return fail("the camera room: caps 0x%02x, %v", st.Caps, err)
			}
			start, _ := wire.AppendRoomCommand(nil, wire.RoomCommand{Kind: wire.RoomCommandCameraStart})
			if err := c.send(start); err != nil {
				return fail("CameraStart: %v", err)
			}
			tk, err := c.event(wire.RoomEventCameraTicket)
			if err != nil {
				return fail("no camera ticket: %v", err)
			}
			nonce := append([]byte(nil), tk.CameraNonce...)
			// No publish secret anywhere in this dial.
			pub, status, err := dial(ctx, "/publish?camera="+hex.EncodeToString(tk.CameraTicket))
			if err != nil {
				return fail("camera publish: status %d: %v", status, err)
			}
			var id string
			var token []byte
			for id == "" || token == nil {
				str, err := pub.AcceptUniStream(ctx)
				if err != nil {
					return fail("publisher handshake: %v", err)
				}
				msg, _ := io.ReadAll(str)
				if _, typ, _ := wire.PeekType(msg); typ == wire.TypeBroadcastAnnounce {
					id, _ = wire.ParseBroadcastAnnounce(msg)
				} else if typ == wire.TypeResumeToken {
					token, _ = wire.ParseResumeToken(msg)
				}
			}
			attach, _ := wire.AppendRoomCommand(nil, wire.RoomCommand{Kind: wire.RoomCommandCameraAttach, BroadcastID: id, ResumeToken: token, CameraNonce: nonce})
			if err := c.send(attach); err != nil {
				return fail("CameraAttach: %v", err)
			}
			for {
				e, err := c.event(wire.RoomEventCameraRosterUpdated)
				if err != nil {
					return fail("the camera never reached the roster: %v", err)
				}
				if len(e.Cameras) == 1 && e.Cameras[0].BroadcastID == id {
					break
				}
			}
			if row := w.Registry.Stats().Broadcasts[w.Registry.ObfuscateID(id)]; row.Kind != hub.KindCamera {
				return fail("the camera's /statusz row = %+v", row)
			}
			mfs, err := w.Prom.Gather()
			if err != nil {
				return fail("Gather: %v", err)
			}
			seen := map[string]bool{}
			for _, mf := range mfs {
				seen[mf.GetName()] = true
				if mf.GetName() != "gawk_limit" {
					continue
				}
				for _, m := range mf.GetMetric() {
					for _, l := range m.GetLabel() {
						if l.GetValue() == "max_room_cameras" && m.GetGauge().GetValue() != 3 {
							return fail("gawk_limit max_room_cameras = %v, want 3", m.GetGauge().GetValue())
						}
						if l.GetValue() == "camera_max_bandwidth_bytes" && m.GetGauge().GetValue() != 125_000 {
							return fail("gawk_limit camera_max_bandwidth_bytes = %v", m.GetGauge().GetValue())
						}
					}
				}
			}
			for _, name := range []string{"gawk_rooms_with_cameras", "gawk_room_cameras", "gawk_broadcast_kind"} {
				if !seen[name] {
					return fail("no %s series with cameras on", name)
				}
			}
			// The owner's control session ends: the registry tells the
			// transport, which closes the publisher and removes the hub.
			_ = c.sess.CloseWithError(0, "")
			deadline := time.Now().Add(10 * time.Second)
			for {
				if _, _, known := w.Registry.BroadcastState(id); !known {
					break
				}
				if time.Now().After(deadline) {
					return fail("the camera outlived its owner's control session: OnCameraEnd is not wired")
				}
				time.Sleep(20 * time.Millisecond)
			}
			return done
		}},
	})
	if !errors.Is(err, done) {
		t.Fatalf("Run = %v", err)
	}
	if failure != "" {
		t.Fatal(failure)
	}
}
