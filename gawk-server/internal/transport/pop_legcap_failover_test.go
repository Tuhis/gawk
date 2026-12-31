package transport

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/metrics"
)

// failoverLocator is a link that no pod can see for a while (its holder
// drained, the new holder's status.lease not yet in this pod's cache), then
// shows up held by this pod.
type failoverLocator struct {
	noPopHome
	visibleAt time.Time
	holds     atomic.Bool
}

func (f *failoverLocator) LinkHolder(string) (string, int64, bool) { return "", 0, false }
func (f *failoverLocator) HoldsLink(string) (int64, bool) {
	if time.Now().After(f.visibleAt) {
		f.holds.Store(true)
		return 3, true
	}
	return 0, false
}

func newLegCapServer(t *testing.T, loc PopHome) *Server {
	t.Helper()
	srv := New(config.Config{Addr: "127.0.0.1:0"}, hub.NewRegistry(discardLog, hub.Options{}), nil, discardLog,
		metrics.NewServerMetrics(prometheus.NewRegistry()))
	srv.SetCluster(&fakeCoordinator{leases: map[string]fakeLease{}}, "pod-self")
	srv.SetPopHome(loc)
	return srv
}

// docs/76 item 24: a link moving between pods is briefly invisible. Taking
// a slot keeps trying for popLegSlotTimeout instead of refusing the leg on
// the first look, so a failover does not refuse every leg dialled during it.
func TestLegSlotWaitsOutALinkFailover(t *testing.T) {
	loc := &failoverLocator{visibleAt: time.Now().Add(300 * time.Millisecond)}
	srv := newLegCapServer(t, loc)
	slot, err := srv.acquirePopLeg(context.Background(), testPop, "K7XQ2M", 20)
	if err != nil {
		t.Fatalf("acquire across a 300 ms failover: %v", err)
	}
	slot.release()
	if !loc.holds.Load() {
		t.Fatal("the slot was taken without the link being visible")
	}
}

// With no link at all, the leg is still refused once the window ends: the
// cap fails closed.
func TestLegSlotWithNoLinkFailsClosedAfterTheWindow(t *testing.T) {
	t.Parallel()
	loc := &failoverLocator{visibleAt: time.Now().Add(time.Hour)}
	srv := newLegCapServer(t, loc)
	start := time.Now()
	_, err := srv.acquirePopLeg(context.Background(), testPop, "K7XQ2M", 20)
	if !errors.Is(err, errPopUnlinked) {
		t.Fatalf("acquire with no link = %v, want errPopUnlinked", err)
	}
	if d := time.Since(start); d < popLegSlotTimeout-200*time.Millisecond || d > popLegSlotTimeout+time.Second {
		t.Fatalf("refused after %v, want about %v", d, popLegSlotTimeout)
	}
}

// heldLinkHome is a pod that holds testPop's link at generation 3, and no
// other PoP's.
type heldLinkHome struct{ noPopHome }

func (heldLinkHome) HoldsLink(pop string) (int64, bool) { return 3, pop == testPop }

// /internal/pop answers the same refusals for a want and for a leg slot, an
// unknown ID or link before a stale generation; only the slot has a cap.
func TestInternalPopRefusals(t *testing.T) {
	const psk = "fleet-psk"
	id := "K7XQ2M"
	for _, tc := range []struct {
		name, pop, id, gen, psk, proto string
		want                           int
		outcome                        string
	}{
		{"bad PSK", testPop, id, "3", "nope", "1", http.StatusUnauthorized, metrics.OutcomeUnauthorized},
		{"another proto", testPop, id, "3", psk, "99", http.StatusUpgradeRequired, metrics.OutcomeError},
		{"bad ID, stale generation", testPop, "!", "2", psk, "1", http.StatusNotFound, metrics.OutcomeNotFound},
		{"link not held", "other-pop", id, "3", psk, "1", http.StatusNotFound, metrics.OutcomeNotFound},
		{"no PoP name", "", id, "3", psk, "1", http.StatusNotFound, metrics.OutcomeNotFound},
		{"stale generation", testPop, id, "2", psk, "1", http.StatusConflict, metrics.OutcomeConflict},
		{"no generation", testPop, id, "", psk, "1", http.StatusConflict, metrics.OutcomeConflict},
	} {
		for _, param := range []string{"want", "leg"} {
			t.Run(param+"/"+tc.name, func(t *testing.T) {
				srv, sm, _ := newOutcomeServer(t, config.Config{InternalPSK: psk}, hub.Options{})
				srv.SetCluster(&fakeCoordinator{leases: map[string]fakeLease{}}, "pod-self")
				srv.SetPopHome(heldLinkHome{})
				q := url.Values{param: {tc.id}, "gen": {tc.gen}, "psk": {tc.psk}, "proto": {tc.proto}, "max": {"1"}}
				r := connectReq("https://relay/internal/pop/x?"+q.Encode(), nil)
				r.SetPathValue("name", tc.pop)
				w := httptest.NewRecorder()
				srv.handleInternalPop(w, r)
				if w.Code != tc.want {
					t.Errorf("status = %d, want %d", w.Code, tc.want)
				}
				if got := sm.ConnectionCount("internal_pop", tc.outcome); got != 1 {
					t.Errorf("internal_pop/%s = %v, want 1", tc.outcome, got)
				}
				if got := srv.PopLegSlots(testPop); got != 0 {
					t.Errorf("a refusal holds %d leg slots", got)
				}
			})
		}
	}
}
