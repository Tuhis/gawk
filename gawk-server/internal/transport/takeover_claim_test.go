package transport

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/quic-go/webtransport-go"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// takeoverClaimCoordinator answers every Claim with claimErr (nil: success)
// and records the claims and lease deletes it sees.
type takeoverClaimCoordinator struct {
	fakeCoordinator
	claimErr error

	mu      sync.Mutex
	claims  []string
	deletes []string
}

func (c *takeoverClaimCoordinator) Claim(_ context.Context, id string, _ bool) (int64, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.claims = append(c.claims, id)
	if c.claimErr != nil {
		return 0, c.claimErr
	}
	return 1, nil
}

func (c *takeoverClaimCoordinator) Delete(_ context.Context, id string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.deletes = append(c.deletes, id)
	return nil
}

func (c *takeoverClaimCoordinator) seen() (claims, deletes []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.claims...), append([]string(nil), c.deletes...)
}

// waitSessionClose waits for sess to be closed by the relay and returns
// its close code.
func waitSessionClose(t *testing.T, ctx context.Context, sess *webtransport.Session) webtransport.SessionErrorCode {
	t.Helper()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	for {
		st, err := sess.AcceptUniStream(ctx)
		if err != nil {
			var se *webtransport.SessionError
			if !errors.As(err, &se) {
				t.Fatalf("session ended with %v, want a WebTransport session close", err)
			}
			return se.ErrorCode
		}
		st.CancelRead(0)
	}
}

// A token-bearing reclaim deposes a live publisher on this pod only once
// the origin Lease is its own: when the takeover's lease claim is refused,
// the new session is closed and the incumbent keeps publishing. It used to
// be deposed first (4004, terminal), leaving the broadcast with no
// publisher at all — and on a PoP reservation the cache had not seen yet,
// a resume token could cut a PoP's uplink leg.
func TestTakeoverLeaseRefusalKeepsTheIncumbent(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		want webtransport.SessionErrorCode
	}{
		{"lease API error", errors.New("apiserver unavailable"), http.StatusServiceUnavailable},
		{"PoP reservation", fmt.Errorf("%w: %s", cluster.ErrReserved, testPop), http.StatusConflict},
		{"camera", fmt.Errorf("%w: K7XQ2M", cluster.ErrCamera), http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			port, clientTLS, reg, _, srv := startTestServerCfgLogSrv(t, ctx, seamTestConfig(), discardLog)

			// Minted single-pod, so the mint path's own claim is not refused.
			first, id, token := dialPublisherHandshake(t, ctx, port, clientTLS)
			defer first.CloseWithError(0, "")
			waitFor(t, 5*time.Second, func() bool {
				return reg.Stats().Broadcasts[reg.ObfuscateID(id)].PublisherActive
			}, "first publisher registered")

			coord := &takeoverClaimCoordinator{claimErr: tc.err}
			srv.SetCluster(coord, "pod-self")

			second := dial(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/publish/%s?resume=%s", port, id, token), clientTLS)
			if code := waitSessionClose(t, ctx, second); code != tc.want {
				t.Fatalf("reclaim closed with %d, want %d", code, tc.want)
			}
			if claims, _ := coord.seen(); len(claims) != 1 {
				t.Fatalf("lease claims = %v, want exactly one", claims)
			}

			// The incumbent was never deposed: its session is open and it
			// still holds the slot.
			select {
			case <-first.Context().Done():
				t.Fatalf("incumbent publisher session closed: %v", context.Cause(first.Context()))
			case <-time.After(200 * time.Millisecond):
			}
			if !reg.Stats().Broadcasts[reg.ObfuscateID(id)].PublisherActive {
				t.Fatal("incumbent publisher lost the slot to a reclaim whose lease claim was refused")
			}
		})
	}
}

// With the lease claimed before the takeover, a takeover that then finds
// no hub (GC'd, or removed by a ban, since the claim attempt) must not
// leave this pod holding a Lease for a broadcast it does not have: nothing
// else would ever end it, since a Lease's lifetime follows its hub's.
func TestTakeoverOfAVanishedHubDeletesTheClaimedLease(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	port, clientTLS, reg, _, srv := startTestServerCfgLogSrv(t, ctx, seamTestConfig(), discardLog)

	first, id, token := dialPublisherHandshake(t, ctx, port, clientTLS)
	defer first.CloseWithError(0, "")
	waitFor(t, 5*time.Second, func() bool {
		return reg.Stats().Broadcasts[reg.ObfuscateID(id)].PublisherActive
	}, "first publisher registered")

	coord := &takeoverClaimCoordinator{}
	srv.SetCluster(coord, "pod-self")
	// The hub vanishes in the window between the claim attempt (slot
	// active) and the takeover.
	hook := func(hookID string) {
		if hookID == id {
			reg.StopBroadcast(id)
		}
	}
	srv.testHookPostUpgradePublish.Store(&hook)

	second := dial(t, ctx, fmt.Sprintf("https://127.0.0.1:%d/publish/%s?resume=%s", port, id, token), clientTLS)
	if code := waitSessionClose(t, ctx, second); code != webtransport.SessionErrorCode(wire.CloseCodeBroadcastEnded) {
		t.Fatalf("reclaim closed with %d, want %d (broadcast ended)", code, wire.CloseCodeBroadcastEnded)
	}
	claims, deletes := coord.seen()
	if len(claims) != len(deletes) {
		t.Fatalf("lease claims %v but deletes %v: a claimed Lease outlived its hub", claims, deletes)
	}
}
