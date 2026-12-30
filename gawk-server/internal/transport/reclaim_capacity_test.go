package transport

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"net/http"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes/fake"

	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
)

// An edge hub fills no -max-broadcasts slot (docs/22 Decision 10) until its
// broadcaster re-homes onto the pod, so a full pod refuses that claim. By then
// the claim has stopped the pod's pull: the refusal must put it back, or the
// viewers here lose a broadcast that is still live on its origin.
func TestReclaimRefusedAtTheCapKeepsTheEdgesViewers(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cs := fake.NewClientset()
	cert, err := tlsutil.GenerateDevCert([]string{"localhost", "127.0.0.1"}, time.Hour)
	if err != nil {
		t.Fatalf("GenerateDevCert: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert.Leaf)
	clientTLS := &tls.Config{RootCAs: pool, ServerName: "localhost", NextProtos: []string{"h3"}}
	podA := startClusteredPod(t, ctx, cs, "pod-a", cert, pool, 0)
	podB := startClusteredPod(t, ctx, cs, "pod-b", cert, pool, 0)

	pub := dial(t, ctx, fmt.Sprintf("https://%s/publish", podA.addr()), clientTLS)
	defer pub.CloseWithError(0, "")
	id, token := readPublisherHandshake(t, ctx, pub)
	first := buildStreamKeyframe(t, 0, "avc1.42E02A", 3000)
	sendKeyframeStream(t, pub, first)
	waitFor(t, 5*time.Second, func() bool {
		return podA.registry.Stats().Broadcasts[podA.registry.ObfuscateID(id)].CachedKeyframeBytes == len(first)
	}, "keyframe cached on the origin")
	viewer := dialSubscriber(t, ctx, podB.port, id, clientTLS)
	defer viewer.CloseWithError(0, "")
	if _, got := readNextKeyframeStream(t, ctx, viewer); !bytes.Equal(got, first) {
		t.Fatal("the edge viewer was not primed")
	}

	for podB.registry.CheckPublishNew() == nil {
		if _, _, err := podB.registry.StartPublish(""); err != nil {
			t.Fatalf("StartPublish on pod B: %v", err)
		}
	}
	rsp, sess, err := dialOnce(t, ctx, fmt.Sprintf("https://%s/publish/%s?resume=%s", podB.addr(), id, token), clientTLS)
	if err == nil {
		sess.CloseWithError(0, "")
		t.Fatal("a full pod took the reclaim")
	}
	if rsp == nil || rsp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("refusal = %v (%v), want 429", rsp, err)
	}

	second := buildStreamKeyframe(t, 100, "avc1.42E02A", 2000)
	sendKeyframeStream(t, pub, second)
	readCtx, readCancel := context.WithTimeout(ctx, 20*time.Second)
	defer readCancel()
	for {
		// The re-attached pull may re-prime the viewer with the first one.
		if hdr, got := readNextKeyframeStream(t, readCtx, viewer); hdr.FrameID == 100 {
			if !bytes.Equal(got, second) {
				t.Fatal("keyframe not byte-identical after the refused reclaim")
			}
			return
		}
	}
}
