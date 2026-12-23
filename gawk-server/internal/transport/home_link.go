package transport

import (
	"context"
	"net/http"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// HomeLink is a PoP relay's side of its link to a home fleet (R74, docs/76),
// linked or not: *popclient.Client. Installing one (SetHomeLink) is what makes
// a relay a PoP; a home pod and a plain gawk-server have none. An interface
// because popclient imports transport, never the reverse.
type HomeLink interface {
	// ReserveMint is asked on the mint path after the origin claim and
	// before the broadcast is announced (items 14-15): the PoP reserves the
	// fresh ID at home there. localOnly reports that the broadcast was
	// admitted but stays local to this relay (unlinked, a collision, or over
	// the PoP's limit); an error refuses the mint.
	ReserveMint(ctx context.Context, id string) (localOnly bool, err error)
	// PublisherLive is told of every accepted publisher session, minted or
	// reclaimed, after the post-upgrade ban re-check and before the
	// broadcast is announced, on the publish handler's goroutine: it must
	// not block.
	PublisherLive(r *http.Request, id string)

	// LocalRelayInfo is what every client session is told of the relay it is
	// on (item 45): its name, whether it is linked, the home app origin and
	// the wall code. publishID is the session's broadcast ID on a publish
	// session (so the on-wall state can be per broadcast) and "" on every
	// other kind. Called on its own goroutine; it must not block for long.
	LocalRelayInfo(publishID string) wire.LocalRelayInfo
	// WatchLocalRelayInfo calls changed when a publish session's
	// LocalRelayInfo may have changed (Hide, Show, the link). changed may
	// run on any goroutine and must not block; cancel stops it.
	WatchLocalRelayInfo(publishID string, changed func()) (cancel func())
	// ScreeningNotice reports that home's R40 screening notice is on and the
	// relay is linked (item 32): the party's broadcasters then see the
	// disclosure anyone streaming to home sees.
	ScreeningNotice() bool
	// TelemetryHello returns a hello for one session of broadcast id in role
	// (home's broadcast key and a token home minted, so the fleet key never
	// reaches the PoP, docs/78 D1) and the ingest URL to advertise (empty for
	// none). It waits until ctx is done when no token is at hand; ok is
	// false when there is none to give (home collects no telemetry, refused,
	// or the wait ran out).
	TelemetryHello(ctx context.Context, id string, role wire.TelemetryRole) (hello wire.TelemetryHello, advertiseURL string, ok bool)

	// PopDownlink is home as the downlink dials it: called on every local
	// miss and on every (re)dial, so a pairing, an unlink or a lowered budget
	// takes effect at once. ok false: not linked, a miss stays a miss.
	PopDownlink() (target PopDownlinkTarget, ok bool)
	// RoomForwarder is the way home for room joins.
	RoomForwarder
}

// homeLinkBox wraps the interface so it fits an atomic.Pointer.
type homeLinkBox struct{ l HomeLink }

// SetHomeLink makes this relay a PoP of l's home; nil makes it a plain relay
// again. Safe while serving.
func (s *Server) SetHomeLink(l HomeLink) {
	if l == nil {
		s.homeLink.Store(nil)
		return
	}
	s.homeLink.Store(&homeLinkBox{l: l})
}

func (s *Server) homeLinkOrNil() HomeLink {
	if b := s.homeLink.Load(); b != nil {
		return b.l
	}
	return nil
}

// publisherLive tells a PoP's home link of an accepted publisher.
func (s *Server) publisherLive(r *http.Request, id string) {
	if l := s.homeLinkOrNil(); l != nil {
		l.PublisherLive(r, id)
	}
}
