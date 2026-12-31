package transport

import (
	"crypto/tls"
	"crypto/x509"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"
)

// newInternalTransport is a WebTransport dialer for one session inside the
// deployment (another pod, the voice bridge): TLS against serverName, since
// the address dialed is a raw pod IP or a Service, and the tight in-cluster
// QUIC timers.
func newInternalTransport(serverName string, rootCAs *x509.CertPool) *webtransport.Transport {
	return &webtransport.Transport{
		TLSClientConfig: &tls.Config{ServerName: serverName, RootCAs: rootCAs},
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
			MaxIdleTimeout:                   edgeIdleTimeout,
			KeepAlivePeriod:                  edgeKeepAlive,
		},
	}
}
