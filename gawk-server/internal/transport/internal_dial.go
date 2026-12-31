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
		// The URL carries the PSK: never let it reach a log.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return 0, err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(rsp.Body, 4096))
	_ = rsp.Body.Close()
	return rsp.StatusCode, nil
}
