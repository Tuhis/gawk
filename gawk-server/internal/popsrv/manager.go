package popsrv

import (
	"context"
	"errors"
	"log/slog"
	"net/netip"
	"slices"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/Tuhis/gawk/gawk-server/internal/cluster"
	"github.com/Tuhis/gawk/gawk-server/internal/hub"
	"github.com/Tuhis/gawk/gawk-server/internal/poplink"
	"github.com/Tuhis/gawk/gawk-server/internal/popsrc"
	"github.com/Tuhis/gawk/gawk-server/internal/transport"
	"github.com/Tuhis/gawk/gawk-server/moderation"
	"github.com/Tuhis/gawk/gawk-server/pops"
)

// LeaseStale is how long after its last renewal another pod still believes a
// PoP's link (status.lease.renewedAt): six missed renewals. Rooms allow three,
// but their lease decides who serves, and this one only whether to offer a
// guest the relay, so it leaves more room for a slow API server.
const LeaseStale = 6 * poplink.LeaseRenew

// ErrNotHolder: SendToLink on a pod that does not hold the PoP's link.
var ErrNotHolder = errors.New("popsrv: this pod does not hold the PoP's link")

// LinkSession is a link session as the home side sees it.
type LinkSession = poplink.Session

// Options wires a Manager.
type Options struct {
	// Pod and PodAddr name this pod in status.lease (POD_NAME, POD_IP:port).
	Pod, PodAddr string
	Source       popsrc.Source
	Status       popsrc.StatusWriter
	// Coord is nil in single-pod mode.
	Coord    *cluster.Coordinator
	Registry *hub.Registry
	// Reservations is the fleet's reservation set (nil in tests that need
	// none: nothing is ever reserved then).
	Reservations Reservations
	// Bans is this pod's ban set, the one its ban source fills.
	Bans *moderation.Set
	// Wall is the transport half of the party wall; nil with -rooms off:
	// config tells the PoPs, and their rooms stay local.
	Wall WallHost
	// Telemetry is what home's own sessions report with; without a key home
	// collects none, and so neither does a PoP.
	Telemetry TelemetryOptions
	// DemandTimeout is -pop-demand-timeout: how long a want waits for the
	// PoP's answer (default 5 s).
	DemandTimeout time.Duration
	// OfferDefer is -pop-offer-defer: how long a matching lr=1 session's
	// demand is held (docs/76 item 21). Zero turns the hold off.
	OfferDefer time.Duration
	// Prom registers the PoP counters; nil registers nothing.
	Prom prometheus.Registerer
	// HomeOrigin is the home app origin config tells a PoP
	// (https://host[:port], no path).
	HomeOrigin string
	// HomeRooms reports home runs -rooms (item 16); ScreeningNotice mirrors
	// the R40 notice (item 32).
	HomeRooms, ScreeningNotice bool
	Now                        func() time.Time
	Log                        *slog.Logger

	// LeaseRenew overrides poplink.LeaseRenew (tests).
	LeaseRenew time.Duration
	// BanSweep is how often every linked PoP's IDs are checked against the
	// ban set, and every Pop for a revoke or a passed end date (default
	// poplink.LeaseRenew).
	BanSweep time.Duration
	// HelloTimeout bounds the wait for a PoP's first record (default 10s).
	HelloTimeout time.Duration
	// ByeGrace is how long a Bye gets to reach the PoP before the 4006
	// close (default 1s; the PoP closes first once it has read it).
	ByeGrace time.Duration
}

// LinkedPop is one PoP with a live link somewhere in the fleet, as the
// offer matcher (W3-offers) reads it.
type LinkedPop struct {
	Name, UID, DisplayName string
	PublicAddrs            []netip.Prefix
	LanAddr                string
	PinnedHashes           []string
	NamedHost              string
	AutoSwitch             bool
}

// Manager is the home side of the PoP links on one pod: transport's PopHome,
// installed by one SetPopHome. Its parts read the links it holds and handle
// the records that arrive on them (link.handle).
type Manager struct {
	opts    Options
	log     *slog.Logger
	limiter *failLimiter

	mu    sync.Mutex
	links map[string]*link // by Pop name: the links THIS pod serves

	uplink *uplink
	bans   *banForwarder
	named  *namedCerts
	offers *offers
	// wall is nil with -rooms off, telemetry while home collects none.
	wall      *wall
	telemetry *Telemetry
}

var _ transport.PopHome = (*Manager)(nil)

// New builds the Manager with every part of the home side, and runs it until
// ctx ends. It follows the Pop source, so a Re-pair, revoke or end date ends a
// live link at once. Live links end with their sessions.
func New(ctx context.Context, o Options) *Manager {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	if o.LeaseRenew <= 0 {
		o.LeaseRenew = poplink.LeaseRenew
	}
	if o.HelloTimeout <= 0 {
		o.HelloTimeout = 10 * time.Second
	}
	if o.ByeGrace <= 0 {
		o.ByeGrace = time.Second
	}
	if o.BanSweep <= 0 {
		o.BanSweep = poplink.LeaseRenew
	}
	if o.DemandTimeout <= 0 {
		o.DemandTimeout = 5 * time.Second
	}
	m := &Manager{
		opts:    o,
		log:     o.Log.With("component", "pops"),
		limiter: newFailLimiter(o.Now),
		links:   map[string]*link{},
	}
	m.uplink = newUplink(m)
	m.bans = newBanForwarder(m)
	m.named = newNamedCerts(m)
	m.offers = newOffers(m)
	if o.Wall != nil {
		m.wall = newWall(ctx, m)
	}
	m.telemetry = newTelemetry(m)
	if o.Source != nil {
		context.AfterFunc(ctx, o.Source.Subscribe(func(name string) {
			if l := m.local(name); l != nil {
				go l.recheck()
				go m.named.deliver(name)
			}
			go m.bans.checkRevoked(ctx, name, true)
		}))
	}
	go m.bans.sweepLoop(ctx)
	return m
}

// Source is the Pop source the manager reads.
func (m *Manager) Source() popsrc.Source { return m.opts.Source }

// SendToLink writes rec on the PoP's control stream. Only the link-home
// pod can: elsewhere it is ErrNotHolder.
func (m *Manager) SendToLink(pop string, rec poplink.Record) error {
	l := m.local(pop)
	if l == nil {
		return ErrNotHolder
	}
	return l.write(rec)
}

// LinkHolder reports which pod holds the PoP's link: this pod's own links
// first, then status.lease as the source last saw it.
func (m *Manager) LinkHolder(pop string) (addr string, gen int64, ok bool) {
	if l := m.local(pop); l != nil {
		return m.opts.PodAddr, l.gen, true
	}
	if m.opts.Source == nil {
		return "", 0, false
	}
	p, found := m.opts.Source.Get(pop)
	if !found || p.Status.Lease == nil || p.Status.Lease.Holder == "" {
		return "", 0, false
	}
	return p.Status.Lease.Addr, p.Status.Lease.Generation, true
}

// HoldsLink reports this pod's own link for pop and its generation
// (transport's fleet-wide downlink leg cap counts on the link-home pod).
func (m *Manager) HoldsLink(pop string) (gen int64, ok bool) {
	if l := m.local(pop); l != nil {
		return l.gen, true
	}
	return 0, false
}

// Linked lists the PoPs linked anywhere in the fleet: this pod's links from
// memory, the others from status.link as the source last saw it, while their
// lease is still renewed.
func (m *Manager) Linked() []LinkedPop {
	m.mu.Lock()
	locals := make([]*link, 0, len(m.links))
	for _, l := range m.links {
		locals = append(locals, l)
	}
	m.mu.Unlock()
	var out []LinkedPop
	seen := map[string]bool{}
	for _, l := range locals {
		lp, ok := l.linkedPop()
		if ok {
			out = append(out, lp)
			seen[lp.Name] = true
		}
	}
	if m.opts.Source != nil {
		for _, p := range m.opts.Source.List() {
			if seen[p.Name] || p.Status.Link == nil || !p.Status.Link.Connected ||
				!m.leaseLive(p.Status.Lease) || p.Spec.Revoked {
				continue
			}
			lp := LinkedPop{
				Name: p.Name, UID: string(p.UID), DisplayName: p.Spec.DisplayName,
				PublicAddrs:  parsePrefixes(p.Status.Link.PublicAddrs),
				LanAddr:      p.Status.Link.LanAddr,
				PinnedHashes: slices.Clone(p.Status.Link.PinnedHashes),
				AutoSwitch:   p.AutoSwitch(),
			}
			lp.NamedHost = offeredNamedHost(&p)
			out = append(out, lp)
		}
	}
	slices.SortFunc(out, func(a, b LinkedPop) int {
		switch {
		case a.Name < b.Name:
			return -1
		case a.Name > b.Name:
			return 1
		}
		return 0
	})
	return out
}

// leaseLive reports whether some pod held l within LeaseStale. A pod that
// died never cleared status.link.connected; its lease only stopped moving.
func (m *Manager) leaseLive(l *pops.Lease) bool {
	return l != nil && l.Holder != "" && l.RenewedAt != nil && m.now().Sub(l.RenewedAt.Time) <= LeaseStale
}

func (m *Manager) local(name string) *link {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.links[name]
}

// register installs l as this pod's link for its PoP and returns the one it
// replaced (a PoP that relinked to the same pod).
func (m *Manager) register(l *link) *link {
	m.mu.Lock()
	defer m.mu.Unlock()
	old := m.links[l.name]
	m.links[l.name] = l
	return old
}

func (m *Manager) unregister(l *link) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.links[l.name] == l {
		delete(m.links, l.name)
	}
}

// pop reads a Pop from the source.
func (m *Manager) pop(name string) (*pops.Pop, bool) {
	if m.opts.Source == nil {
		return nil, false
	}
	return m.opts.Source.Get(name)
}

func (m *Manager) now() time.Time { return m.opts.Now() }

// config builds the Config record for p.
func (m *Manager) config(p *pops.Pop) poplink.Config {
	c := poplink.Config{
		PopName:         p.Name,
		UID:             string(p.UID),
		DisplayName:     p.Spec.DisplayName,
		HomeOrigin:      m.opts.HomeOrigin,
		Uplink:          p.EffectiveUplink(),
		Downlink:        p.Spec.Downlink,
		MaxBroadcasts:   p.EffectiveLimits().MaxBroadcasts,
		AutoSwitch:      p.AutoSwitch(),
		ScreeningNotice: m.opts.ScreeningNotice,
		HomeRooms:       m.opts.HomeRooms,
	}
	if p.Spec.Wall != nil {
		c.WallCode = p.Spec.Wall.RoomCode
	}
	if p.Status.TLS != nil && p.Spec.NamedAddress.Enabled {
		c.NamedHost = p.Status.TLS.Host
	}
	if p.Spec.NotAfter != nil {
		t := p.Spec.NotAfter.Time
		c.NotAfter = &t
	}
	if m.telemetry != nil {
		c.Telemetry = m.telemetry.config()
	}
	return c
}

// offeredNamedHost is the named candidate an offer may carry for p: the
// host gawk-admin assigned, only while the named address is on and only
// once a certificate was issued for it (status.tls.host is assigned before
// issuance, and an offer must not send guests to a name the PoP cannot
// serve yet, or whose DNS record was deleted with the tier). Every pod,
// the link-home one included, offers this and never the PoP's own Hello
// claim (docs/76 §6.11).
func offeredNamedHost(p *pops.Pop) string {
	if p == nil || !p.Spec.NamedAddress.Enabled || p.Status.TLS == nil || p.Status.TLS.Certificate == "" {
		return ""
	}
	return p.Status.TLS.Host
}

// background is a context for the writes a link makes after its session
// ended (the lease release), bounded so a dead API server cannot hang it.
func background() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 5*time.Second)
}
