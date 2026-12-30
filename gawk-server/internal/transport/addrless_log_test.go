package transport

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"testing"

	"github.com/quic-go/quic-go"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
)

// docs/100 §6: a knocker's address is never written beside the room. A
// failed UDP send ends the connection with the socket's error, which names
// the peer, and the connection's error is what a knock's lines log.
func TestKnockLoggersDropTheAddressInAnError(t *testing.T) {
	for _, peer := range []string{"203.0.113.7:51000", "[2001:db8::7]:51000", "[fe80::7%eth0]:51000"} {
		addr := net.UDPAddrFromAddrPort(netip.MustParseAddrPort(peer))
		send := &net.OpError{Op: "write", Net: "udp", Source: &net.UDPAddr{IP: net.IPv4(10, 0, 0, 1), Port: 4433},
			Addr: addr, Err: syscall.ENETUNREACH}
		// What quic-go makes of it (handleCloseError): only the text is left.
		ended := &quic.TransportError{ErrorCode: 1, ErrorMessage: send.Error()}

		for name, line := range map[string]func(s *Server){
			"session ended": func(s *Server) {
				conn, end := context.WithCancelCause(context.Background())
				end(ended)
				ctx, cancel := context.WithCancel(context.WithValue(context.Background(), connContextKey{}, conn))
				cancel()
				s.knockLog("room-knock", "faces").Debug("room knock ended", "reason", sessionEndReason(ctx, context.Cause(ctx)))
			},
			"stream open failed": func(s *Server) {
				s.knockLog("room-knock", "faces").Warn("room knock: stream open failed", "err", fmt.Errorf("open: %w", ended))
			},
			"proxied": func(s *Server) {
				s.homeProxyLog("faces", "pod-a", homeProxy{route: "room-knock-proxy"}).Info("upstream ended", "err", send)
			},
		} {
			logs := &syncBuffer{}
			s := &Server{registry: hub.NewRegistry(discardLog, hub.Options{}), log: slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))}
			line(s)
			out := logs.String()
			if !strings.Contains(out, "room_key=") || !strings.Contains(out, "network is unreachable") {
				t.Errorf("%s: the line lost its room or its cause: %s", name, out)
			}
			for _, part := range []string{addr.IP.String(), "51000"} {
				if strings.Contains(out, part) {
					t.Errorf("%s: the knocker's address beside the room: %s", name, out)
				}
			}
		}
	}
}

func TestRedactAddresses(t *testing.T) {
	for in, want := range map[string]string{
		"write udp 10.0.0.1:4433->203.0.113.7:51000: sendmsg: network is unreachable": "write udp (address)->(address): sendmsg: network is unreachable",
		"write udp [::]:4433->[2001:db8::7]:51000: sendmsg: x":                        "write udp (address)->(address): sendmsg: x",
		"from ::ffff:203.0.113.7":                      "from (address)",
		"gone: 2001:db8::":                             "gone: (address)",
		"to 203.0.113.7.":                              "to (address).",
		"timeout: no recent network activity":          "timeout: no recent network activity",
		"INTERNAL_ERROR (local): status 503, room a:b": "INTERNAL_ERROR (local): status 503, room a:b",
	} {
		if got := redactAddresses(in); got != want {
			t.Errorf("redactAddresses(%q) = %q, want %q", in, got, want)
		}
	}
}

// Every way an attribute reaches the handler is cleaned.
func TestWithoutAddressesCoversEveryAttr(t *testing.T) {
	logs := &syncBuffer{}
	log := withoutAddresses(slog.New(slog.NewTextHandler(logs, nil)))
	ip := netip.MustParseAddr("203.0.113.7")
	err := errors.New("dial 203.0.113.7: refused")
	log.With("a", err).WithGroup("g").Info("m", "b", ip, "c", slog.GroupValue(slog.Any("d", netip.AddrPortFrom(ip, 1))),
		"e", net.Addr(&net.UDPAddr{IP: ip.AsSlice(), Port: 2}), "n", 7)
	if out := logs.String(); strings.Contains(out, ip.String()) || !strings.Contains(out, "g.n=7") {
		t.Fatalf("log = %s", out)
	}
}
