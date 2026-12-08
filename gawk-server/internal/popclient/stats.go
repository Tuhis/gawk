package popclient

import (
	"cmp"
	"slices"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// maxStatsBroadcasts bounds the stats record's broadcast list, so the
// record stays far under poplink.MaxRecordBytes whatever a party does. Home
// refuses reservations past a Pop's maxBroadcasts (40 by default); past this
// many rows the forwarded ones are kept first, since those are the ones
// home's views join against its own.
const maxStatsBroadcasts = 128

// liveBroadcasts is what is live at this PoP, for the stats record (docs/76
// §9: gawk-admin's PoP badge, its live and forwarded counts, and the only
// row a party-only broadcast has, which is what an operator kills it from).
// The same rows the host console's Live table shows. guests counts the
// viewers watching at the PoP, a home broadcast pulled over the downlink
// included.
//
// OutsideViewers stays zero: who watches from outside is home's to count,
// and the PoP has no view of it.
func (c *Client) liveBroadcasts() (rows []adminapi.PopBroadcast, guests int) {
	reg := c.opts.Registry
	if reg == nil {
		return nil, 0
	}
	forwarded := map[string]bool{}
	for _, b := range c.up.broadcasts() {
		forwarded[b.ID] = b.Forwarded
	}
	for _, b := range reg.AdminStats() {
		guests += b.ViewersLocal
		if b.Role != "origin" || !b.PublisherActive && b.GraceRemainingSeconds == 0 {
			continue
		}
		row := adminapi.PopBroadcast{ID: b.ID, LocalViewers: b.ViewersLocal, Forwarded: forwarded[b.ID]}
		row.Wall, row.Label = c.WallRow(b.ID)
		if srv := c.opts.Server; srv != nil {
			if addr, ok := srv.PublisherRemote(b.ID); ok && addr.IsValid() {
				row.PublisherLanAddr = addr.String()
			}
		}
		rows = append(rows, row)
	}
	slices.SortFunc(rows, func(a, b adminapi.PopBroadcast) int {
		if a.Forwarded != b.Forwarded {
			if a.Forwarded {
				return -1
			}
			return 1
		}
		return cmp.Compare(a.ID, b.ID)
	})
	if len(rows) > maxStatsBroadcasts {
		rows = rows[:maxStatsBroadcasts]
	}
	return rows, guests
}
