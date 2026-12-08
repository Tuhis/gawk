package popclient

import (
	"slices"
	"testing"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
)

// The stats record is how home, and through it gawk-admin, learns what is
// live at a PoP (docs/76 §9: the Broadcasts rows' `pop` object, "7 live ·
// 2 forwarded", and the row a party-only broadcast is killed from). The
// record had the fields and nothing ever filled them: home's tests wrote
// them by hand, so every linked PoP showed 0 live and a party-only
// broadcast had no row at all.
func TestStatsRecordListsThePoPsBroadcasts(t *testing.T) {
	p := newUplinkPoP(t, poplink.Config{PopName: "assembly"})
	forwarded, pubA := p.publish(t)
	defer pubA.Close()
	p.reserve(t, forwarded, poplink.ReservedOK)
	expect[*poplink.State](t, p.l)
	p.l.send(poplink.Want{ID: forwarded})
	p.nextLeg(t)
	p.waitRow(t, forwarded, func(b BroadcastUplink, _ bool) bool { return b.Forwarded })

	// Over the PoP's limit at home: party-only, and exactly the row that
	// exists nowhere else.
	partyOnly, pubB := p.publish(t)
	defer pubB.Close()
	p.reserve(t, partyOnly, poplink.ReservedLimit)

	got := p.c.stats().Broadcasts
	slices.SortFunc(got, func(a, b adminapi.PopBroadcast) int {
		if a.Forwarded == b.Forwarded {
			return 0
		}
		if a.Forwarded {
			return -1
		}
		return 1
	})
	if len(got) != 2 {
		t.Fatalf("stats lists %d broadcasts, want 2: %+v", len(got), got)
	}
	if got[0].ID != forwarded || !got[0].Forwarded {
		t.Errorf("forwarded row = %+v", got[0])
	}
	if got[1].ID != partyOnly || got[1].Forwarded {
		t.Errorf("party-only row = %+v", got[1])
	}
}
