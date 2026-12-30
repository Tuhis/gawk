package popclient

import (
	"errors"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
)

// On every (re)link the PoP tells home what it holds, so home can drop the
// reservations it does not: a release lost while the link was down, or
// every broadcast of a relay that restarted. The record follows the
// relink's reserve and names the same broadcasts.
func TestLinkingSendsTheHeldSet(t *testing.T) {
	t.Run("a relay with nothing says so", func(t *testing.T) {
		f := newFakeHome(t)
		o := testOptions(t, f)
		o.HeldAfterStart = time.Nanosecond
		_, l := linkUp(t, f, o, poplink.Config{PopName: "p"})
		if h := expect[*poplink.Held](t, l); len(h.IDs) != 0 {
			t.Fatalf("held = %v, want none", h.IDs)
		}
	})

	// A relay that has just started does not know yet what it holds: its
	// broadcasters are still reconnecting, and each reclaim is tracked and
	// reserved as it lands. Saying "nothing" at once would have home release
	// broadcasts that are a second from resuming, ending them for everyone
	// watching from outside.
	t.Run("a relay that just started waits before it says so", func(t *testing.T) {
		f := newFakeHome(t)
		o := testOptions(t, f)
		o.HeldAfterStart = 400 * time.Millisecond
		c, l := linkUp(t, f, o, poplink.Config{PopName: "p"})
		none[*poplink.Held](t, l, 150*time.Millisecond)
		// A broadcaster comes back inside the hold.
		go c.up.ReserveMint(t.Context(), "ABC234")
		if h := expect[*poplink.Held](t, l); !slices.Equal(h.IDs, []string{"ABC234"}) {
			t.Fatalf("held = %v, want the broadcast that resumed during the hold", h.IDs)
		}
	})

	t.Run("after the reserve, the same broadcasts", func(t *testing.T) {
		f := newFakeHome(t)
		o := testOptions(t, f)
		o.HeldAfterStart = time.Nanosecond
		withCredential(t, o, "")
		f.route(func(dialRecord) (Session, *http.Response, error) { return nil, nil, errors.New("down") })
		c := New(o)
		run(t, c)
		waitState(t, c, headerIs(HeaderOffline))
		for _, id := range []string{"GHJ892", "ABC234", "DEF567"} {
			c.up.ReserveMint(t.Context(), id)
		}
		// Refused at home: not the PoP's, so not in what it holds.
		c.dispatch(poplink.TReserved, &poplink.Reserved{ID: "DEF567", Result: poplink.ReservedConflict})
		f.route(nil)
		l := f.nextLink(t)
		l.send(poplink.Config{PopName: "p"})

		var order []string
		var held *poplink.Held
		deadline := time.After(waitFor)
		for held == nil {
			select {
			case rec := <-l.recs:
				switch r := rec.(type) {
				case *poplink.Reserve:
					order = append(order, "reserve")
				case *poplink.Held:
					order = append(order, "held")
					held = r
				}
			case <-deadline:
				t.Fatalf("no held record (saw %v)", order)
			}
		}
		if !slices.Equal(order, []string{"reserve", "held"}) {
			t.Fatalf("records arrived as %v, want the reserve and then the held set", order)
		}
		if !slices.Equal(held.IDs, []string{"ABC234", "GHJ892"}) {
			t.Fatalf("held = %v", held.IDs)
		}
	})
}
