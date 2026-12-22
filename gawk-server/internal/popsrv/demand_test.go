package popsrv

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/pops"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// A reserve record is answered per ID: ok, ok again for a PoP re-asserting
// its own reservation (a relink), conflict for one a home broadcast or
// another PoP holds, and limit past spec.limits.maxBroadcasts.
func TestReserveRecordsAreAnsweredPerID(t *testing.T) {
	r := hub.NewRegistry(harnessLog(t), hub.Options{})
	homeID, _, err := r.StartPublish("")
	if err != nil {
		t.Fatal(err)
	}
	src := &fakeSource{pops: map[string]*pops.Pop{
		"lan": {Spec: pops.PopSpec{Limits: pops.Limits{MaxBroadcasts: 2}}},
	}}
	src.pops["lan"].Name = "lan"
	m := New(Options{Source: src, Registry: r, Log: harnessLog(t)})
	res := NewMemReservations()
	u := m.StartUplink(UplinkOptions{Reservations: res})
	if _, err := res.Reserve(context.Background(), "OTHER2", "elsewhere", 0); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ id, want string }{
		{"K7XQ2M", poplink.ReservedOK},
		{"K7XQ2M", poplink.ReservedOK}, // re-asserted on a relink
		{homeID, poplink.ReservedConflict},
		{"OTHER2", poplink.ReservedConflict},
		{"ABC234", poplink.ReservedOK},
		{"DEF567", poplink.ReservedLimit},
	} {
		if got := u.reserveOne("lan", tc.id); got != tc.want {
			t.Errorf("reserve %s = %q, want %q", tc.id, got, tc.want)
		}
	}
	if owner, ok := u.ReservedFor("K7XQ2M"); !ok || owner != "lan" {
		t.Errorf("ReservedFor = %q, %v", owner, ok)
	}
}

// A single-pod home (-pops-file, no Leases, no edge pulls): an outside
// viewer of a PoP broadcast waits in a publisher-less hub, the want reaches
// the PoP, its leg claims that hub, the viewer gets the prime — and the
// linger closes the leg with 4013.
func TestSinglePodHomeServesAPoPBroadcastOnDemand(t *testing.T) {
	t.Parallel()
	h := startSinglePodHome(t, nil, "lan-party")
	p := h.pops["lan-party"]
	pub := wtDial(t, h.clientTLS, "https://"+p.addr+"/publish")
	id := announcedID(t, pub)
	h.reserved(t, id, "lan-party")
	kf := testKeyframe(t, 1)
	p.sendKeyframe(t, pub, id, kf)

	viewer := wtDial(t, h.clientTLS, "https://"+h.addr+"/subscribe/"+id)
	if got := firstKeyframe(t, viewer); !bytes.Equal(got, kf) {
		t.Fatal("prime differs")
	}
	if s := p.client.UplinkStats(); s.Legs != 1 {
		t.Fatalf("legs = %d", s.Legs)
	}
	viewer.CloseWithError(0, "")
	WaitFor(t, "4013 ends the want", func() bool {
		for _, b := range p.client.UplinkBroadcasts() {
			if b.ID == id {
				return !b.Wanted && !b.Forwarded
			}
		}
		return false
	})
	if owner, ok := h.up.ReservedFor(id); !ok || owner != "lan-party" {
		t.Fatal("the reservation did not survive the linger")
	}
}

func wtDial(t *testing.T, tlsCfg *tls.Config, target string) *webtransport.Session {
	t.Helper()
	d := &webtransport.Transport{TLSClientConfig: tlsCfg, QUICConfig: &quic.Config{EnableDatagrams: true, EnableStreamResetPartialDelivery: true}}
	t.Cleanup(func() { d.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, sess, err := d.Dial(ctx, target, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", target, err)
	}
	t.Cleanup(func() { sess.CloseWithError(0, "") })
	return sess
}

func announcedID(t *testing.T, sess *webtransport.Session) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for {
		st, err := sess.AcceptUniStream(ctx)
		if err != nil {
			t.Fatalf("no announce: %v", err)
		}
		data, _ := io.ReadAll(st)
		if _, typ, err := wire.PeekType(data); err == nil && typ == wire.TypeBroadcastAnnounce {
			id, _ := wire.ParseBroadcastAnnounce(data)
			return id
		}
	}
}

func firstKeyframe(t *testing.T, sess *webtransport.Session) []byte {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for {
		st, err := sess.AcceptUniStream(ctx)
		if err != nil {
			var se *webtransport.SessionError
			if errors.As(err, &se) {
				t.Fatalf("viewer closed with %d", se.ErrorCode)
			}
			t.Fatalf("no keyframe: %v", err)
		}
		data, _ := io.ReadAll(st)
		if _, typ, err := wire.PeekType(data); err == nil && typ == wire.TypeStreamFrame {
			return data
		}
	}
}

func testKeyframe(t *testing.T, frameID uint32) []byte {
	t.Helper()
	payload := bytes.Repeat([]byte{byte(frameID)}, 3000)
	msg, err := wire.AppendStreamFrameHeader(nil, wire.StreamFrameHeader{
		Keyframe: true, FrameID: frameID, TimestampUs: 16_667, PayloadLen: uint32(len(payload)),
	})
	if err != nil {
		t.Fatal(err)
	}
	return append(msg, payload...)
}
