package transport

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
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

// newPodHTTPClient is an HTTP/3 client for another pod's listener: the
// internal dialers' server name, roots and timers.
func newPodHTTPClient(serverName string, rootCAs *x509.CertPool, timeout time.Duration) *http.Client {
	tr := &http3.Transport{
		TLSClientConfig: &tls.Config{ServerName: serverName, RootCAs: rootCAs},
		QUICConfig:      &quic.Config{MaxIdleTimeout: edgeIdleTimeout, KeepAlivePeriod: edgeKeepAlive},
	}
	return &http.Client{Transport: tr, Timeout: timeout}
}

// sendPodJSON sends hr, a JSON POST to another pod, and returns the status
// it answered; the answer's body is dropped.
func sendPodJSON(hc *http.Client, hr *http.Request) (int, error) {
	hr.Header.Set("Content-Type", "application/json")
	rsp, err := hc.Do(hr)
	if err != nil {
		return 0, withoutURL(err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(rsp.Body, 4096))
	_ = rsp.Body.Close()
	return rsp.StatusCode, nil
}

// withoutURL is err without the URL it quotes. An internal URL carries the
// PSK, and callers log these errors, so every error from building or sending
// an internal request goes through here.
func withoutURL(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return ue.Err
	}
	return err
}
