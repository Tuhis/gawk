package popsrv_test

import (
	"context"
	"fmt"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrv/popsrvtest"
	"io"
	"net/netip"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/lanaddr"
	"github.com/Tuhis/gawk/gawk-server/internal/popclient"
	"github.com/Tuhis/gawk/gawk-server/internal/tlsutil"
	"github.com/Tuhis/gawk/gawk-server/pops"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// In-process, against the harness fleet: a guest behind the PoP's public
// address (127.0.0.1 here) gets the offer on /echo from either pod, with
// the Pop UID as the handle and the PoP's LAN address and rolling hashes as
// the candidate; the link-home pod's /internal/admin/pops row counts it;
// autoSwitch false stops it.
func TestAMatchingGuestGetsTheOfferFromEveryPod(t *testing.T) {
	t.Parallel()
	rolling, err := tlsutil.NewRolling(tlsutil.RollingOptions{Dir: t.TempDir(), Hosts: func() []string { return []string{"localhost"} }})
	if err != nil {
		t.Fatal(err)
	}
	f, pop := popsrvtest.StartHomeAndPop(t, 2, popsrvtest.WithPopClient(func(o *popclient.Options) {
		o.LAN = lanaddr.NewWatcher("192.168.1.20", time.Hour)
		o.Rolling = rolling
	}))
	offers := make([]*popsrv.Offers, len(f.Pods))
	for i, pod := range f.Pods {
		offers[i] = popsrv.NewOffers(pod.Manager, popsrv.OffersOptions{Defer: 2 * time.Second})
		pod.Server.SetOfferer(offers[i])
	}
	f.Route(1)
	pairLinked(t, f, pop)
	uid := string(f.GetPop(t, popName).UID)
	cur, next := rolling.Hashes()
	loopback := netip.MustParseAddr("127.0.0.1")
	popsrvtest.WaitFor(t, "home-0 sees the link in status", func() bool {
		_, ok := offers[0].Offer(loopback, false)
		return ok
	})

	for i, pod := range f.Pods {
		got, ok := echoOffer(t, f, pod)
		if !ok {
			t.Fatalf("%s sent no offer", pod.Name)
		}
		if got.Handle != uid || got.Name != "Assembly 2026" || len(got.Candidates) != 1 ||
			got.Candidates[0].URL != fmt.Sprintf("https://192.168.1.20:%d", pop.Port) || len(got.Candidates[0].Hashes) != 2 ||
			got.Candidates[0].Hashes[0] != fleetHash(t, cur) || got.Candidates[0].Hashes[1] != fleetHash(t, next) {
			t.Fatalf("pod %d offer = %+v", i, got)
		}
	}
	popsrvtest.WaitFor(t, "the link-home pod counts its offers", func() bool {
		rows := f.Pods[1].Manager.AdminPops()
		return len(rows) == 1 && rows[0].OffersSent >= 1
	})

	off := false
	f.UpdateSpec(t, popName, func(s *pops.PopSpec) { s.Guests.AutoSwitch = &off })
	for i := range f.Pods {
		popsrvtest.WaitFor(t, "autoSwitch false reaches the matcher", func() bool {
			_, ok := offers[i].Offer(loopback, false)
			return !ok
		})
	}
	if got, ok := echoOffer(t, f, f.Pods[1]); ok {
		t.Fatalf("offer with autoSwitch false: %+v", got)
	}
}

// echoOffer opens a guest /echo session on a home pod and returns its
// LocalRelayOffer, if one arrives within a second of the other notices.
func echoOffer(t *testing.T, f *popsrvtest.HomeFleet, pod *popsrvtest.HomePod) (wire.LocalRelayOffer, bool) {
	t.Helper()
	sess := clientDial(t, f, "https://"+pod.Addr()+"/echo?lr=1")
	defer sess.CloseWithError(0, "")
	for {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		st, err := sess.AcceptUniStream(ctx)
		cancel()
		if err != nil {
			return wire.LocalRelayOffer{}, false
		}
		data, _ := io.ReadAll(st)
		if len(data) >= 2 && data[1] == wire.TypeLocalRelayOffer {
			offer, err := wire.ParseLocalRelayOffer(data)
			if err != nil {
				t.Fatal(err)
			}
			return offer, true
		}
	}
}

func fleetHash(t *testing.T, h string) [32]byte {
	t.Helper()
	out, ok := popsrv.HashOf(h)
	if !ok {
		t.Fatalf("bad hash %q", h)
	}
	return out
}
