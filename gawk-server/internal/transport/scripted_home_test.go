package transport

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/roomcluster"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// scriptedHome is a room's home pod whose sessions a test scripts, for what
// a real home does only when the scheduler lets it.
type scriptedHome struct {
	addr string
	pool *x509.CertPool
}

func startScriptedHome(t *testing.T, serve func(sess *webtransport.Session)) *scriptedHome {
	t.Helper()
	cert, err := tlsutil.GenerateDevCert([]string{"localhost", "127.0.0.1"}, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	h := &scriptedHome{addr: pc.LocalAddr().String(), pool: x509.NewCertPool()}
	h.pool.AddCert(cert.Leaf)
	mux := http.NewServeMux()
	wt := &webtransport.Server{
		H3: &http3.Server{
			TLSConfig:       http3.ConfigureTLSConfig(&tls.Config{Certificates: []tls.Certificate{cert}}),
			Handler:         mux,
			EnableDatagrams: true,
			QUICConfig:      &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true},
		},
		CheckOrigin: func(*http.Request) bool { return true },
	}
	webtransport.ConfigureHTTP3Server(wt.H3)
	mux.HandleFunc("CONNECT /internal/", func(w http.ResponseWriter, r *http.Request) {
		sess, err := wt.Upgrade(w, r)
		if err != nil {
			return
		}
		serve(sess)
		<-sess.Context().Done()
	})
	go func() { _ = wt.Serve(pc) }()
	t.Cleanup(func() { _ = wt.Close(); _ = pc.Close() })
	return h
}

// finThenClose ends the control stream cleanly and closes the session with
// code only afterwards: the order in which a copy from the home ends with
// EOF and says nothing of the code.
func finThenClose(code uint32) func(*webtransport.Session) {
	return func(sess *webtransport.Session) {
		stream, err := sess.AcceptStream(sess.Context())
		if err != nil {
			return
		}
		_ = stream.Close()
		time.Sleep(100 * time.Millisecond)
		_ = sess.CloseWithError(webtransport.SessionErrorCode(code), "from the home")
	}
}

// homes points srv at h as the home of code.
func (h *scriptedHome) homes(fc *fakeRoomCluster, srv *Server, code string) {
	fc.setHome(code, roomcluster.Home{Kind: "static", Holder: "pod-b", Addr: h.addr, Generation: 3, Live: true})
	srv.roomClusterWiring().dial = newRoomProxyDialer("localhost", "fleet-psk", h.pool)
}

// A PoP guest in a room homed on another pod learns why it was closed, as a
// direct participant does: a removal (4021) or an ended room (4007) that
// arrived as the non-terminal 4002 would have it reconnect.
func TestAPipedPopGuestGetsTheHomesCloseCode(t *testing.T) {
	for _, code := range []uint32{wire.CloseCodeRoomEnded, wire.CloseCodeRoomRemoved} {
		fc := &fakeRoomCluster{}
		srv, _, _ := newFakeClusterServer(t, fc, &scriptedDialer{})
		startScriptedHome(t, finThenClose(code)).homes(fc, srv, "assembly-2026")
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		p := serveLinkStream(t, ctx, srv, testWallPop, "/room/assembly-2026", "name=party")
		if s := p.status(t); s != http.StatusOK {
			t.Fatalf("piped join status = %d", s)
		}
		p.hello(t, "")
		if c := p.closed(t); c.code != code {
			t.Errorf("the guest was closed with %d, the home sent %d", c.code, code)
		}
		cancel()
	}
}
