package main

// The PoP link (R74, docs/76 §6.2-6.3), the named tier over it (§6.11 items
// 38-40) and the console's view of both.

import (
	"context"
	"crypto/tls"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
	"github.com/Tuhis/gawk/gawk-server/cmd/gawk-relay/webapp"
	"github.com/Tuhis/gawk/gawk-server/internal/config"
	"github.com/Tuhis/gawk/gawk-server/internal/popclient"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/internal/relayconsole"
	"github.com/Tuhis/gawk/gawk-server/internal/serve"
)

// newPopLink makes the relay a PoP: it links to a home fleet when it holds a
// credential or was given -pair, and tells every client session what relay it
// is on, linked or standalone (item 45). Home's forwarded bans go into the
// relay's own ban set (§6.9).
func newPopLink(r *Relay, w serve.Wired) *popclient.Client {
	return popclient.New(popclient.Options{
		StateDir: r.StateDir,
		Version:  version,
		Pair:     r.Relay.Pair,
		Registry: w.Registry,
		Server:   w.Server,
		Bans:     w.Bans,
		Rolling:  r.Rolling,
		LAN:      r.LAN,
		Relay:    r.Relay,
		Cfg:      r.Cfg,
		Log:      r.Log,
	})
}

// newNamedTier is the relay's named address over its link.
func newNamedTier(r *Relay, link *popclient.Client) *popclient.Named {
	return popclient.NewNamed(link, popclient.NamedOptions{
		StateDir:  r.StateDir,
		UIAddr:    r.Relay.UIAddr,
		RelayPort: addrPort(r.Cfg.Addr),
		App:       webapp.FS(),
		Log:       r.Log,
	})
}

// withNamedCert answers a handshake for the named host with the named
// certificate, and every other one (IP literals, pinned clients) with
// next: https://<named>:4433 is then one origin for the page and the relay.
// named is nil until the tier is built, before the relay takes a session.
func withNamedCert(next serve.CertFunc, named func() *popclient.Named) serve.CertFunc {
	return func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if n := named(); n != nil {
			if c := n.Certificate(hello); c != nil {
				return c, nil
			}
		}
		return next(hello)
	}
}

// popConsoleLink is the console's view of the PoP link and named tier.
type popConsoleLink struct {
	c *popclient.Client
	n *popclient.Named
}

// Header maps the link's state onto the console's. "No credential" is the
// console's own to show (waiting to pair, or standalone once chosen).
func (p popConsoleLink) Header() string {
	h := p.c.State().Header
	if h == popclient.HeaderStandalone {
		return ""
	}
	return h
}

func (p popConsoleLink) HomeOrigin() string {
	if cfg := p.c.State().Config; cfg != nil {
		return cfg.HomeOrigin
	}
	return ""
}

// NamedHost is the name guests are sent to: only once the DNS self-check
// says the venue resolves it (docs/76 item 40); otherwise the console's QR
// falls back to the home link (or the pinned link).
func (p popConsoleLink) NamedHost() string {
	if p.n == nil {
		return ""
	}
	return p.n.GuestHost()
}

func (p popConsoleLink) Notice() string {
	if p.n == nil {
		return ""
	}
	return p.n.Notice()
}

// Health is the named tier's certificate and DNS self-check lines for the
// console's Health section (docs/76 §7.1).
func (p popConsoleLink) Health() []adminapi.HealthLine {
	if p.n == nil {
		return nil
	}
	return p.n.Health()
}

// WallRow is a broadcast's wall state and tile label for the Live table.
func (p popConsoleLink) WallRow(id string) (wall, label string) { return p.c.WallRow(id) }

func (p popConsoleLink) Pair(ctx context.Context, s string) error { return p.c.Pair(ctx, s) }

// LowerBudgets reaches the uplink's and the downlink's admission.
func (p popConsoleLink) LowerBudgets(up, down config.Budget) { p.c.LowerBudgets(up, down) }

func (p popConsoleLink) DisplayName() string {
	if cfg := p.c.State().Config; cfg != nil {
		return cfg.DisplayName
	}
	return ""
}

// Usage is the legs' use; the outside column only while linked.
func (p popConsoleLink) Usage() consoleUsage {
	up, down := p.c.UplinkStats(), p.c.DownlinkUse()
	u := consoleUsage{UplinkMbps: up.Mbps, UplinkStreams: up.Streams, DownlinkStreams: down.Streams}
	if p.c.State().Header != popclient.HeaderLinked {
		return u
	}
	u.Outside = map[string]consoleOutside{}
	for _, b := range p.c.UplinkBroadcasts() {
		u.Outside[b.ID] = outsideOf(b)
	}
	return u
}

// outsideOf is one broadcast's outside state (docs/76 §7.1, item 15: past
// the PoP's limit or in conflict a broadcast stays local-only).
func outsideOf(b popclient.BroadcastUplink) consoleOutside {
	switch {
	case b.Forwarded:
		return consoleOutside{State: relayconsole.OutsideForwarded, Mbps: b.Mbps}
	case b.BudgetFull, b.Reservation == poplink.ReservedLimit, b.Reservation == poplink.ReservedConflict:
		return consoleOutside{State: relayconsole.OutsidePartyOnly}
	}
	return consoleOutside{State: relayconsole.OutsideNotRequested}
}

func (p popConsoleLink) UplinkCeiling() config.Budget {
	if cfg := p.c.State().Config; cfg != nil {
		return config.Budget{Mbps: cfg.Uplink.MaxMbps, Streams: cfg.Uplink.MaxStreams}
	}
	return config.Budget{}
}
