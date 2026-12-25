// Package relayscan enumerates the relay fleet for the admin portal (R39,
// docs/42 D12, §4.5).
//
// It resolves the relay's headless metrics Service to pod IPs and scrapes each
// pod's credential-gated /internal/admin/broadcasts, /internal/admin/config
// and, since R49, /internal/admin/rooms (docs/50 D3) and, since R74,
// /internal/admin/pops (docs/76 §9).
// This is the same discovery shape gawk-telemetry's relayscrape already
// proves in production (an injectable resolver plus an injectable HTTP client,
// so tests need neither DNS nor a network), and it was chosen over listing
// broadcast Leases because Leases exist only in cluster mode and carry no
// stats.
//
// Three properties are load-bearing:
//
//   - **One dead pod degrades itself, never the aggregate.** A pod that times
//     out becomes `reachable: false` in the relays view and contributes no
//     broadcasts; every other pod's data is returned unchanged. The portal's
//     job is to let an operator act during trouble, which is exactly when a
//     pod is likely to be unreachable.
//   - **Results are cached for at most 2 s.** The broadcasts view auto-refreshes
//     every 5 s and several handlers consult the same snapshot within one
//     request; without a cache, one operator with a browser open would put a
//     steady scrape load on every relay pod's ops listener.
//   - **Raw broadcast IDs live here.** These endpoints are the scoped
//     relaxation of the raw-ID invariant (D8) — ClusterIP-only and
//     credential-gated. Nothing in this package logs an ID or an IP above
//     Debug, and nothing hands either to a webhook.
package relayscan

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/adminapi"
)

// Response schema identifiers from docs/42 §4.5. They are checked rather than
// assumed: a relay from a future release that renames the shape should degrade
// to "unreachable-ish" rather than be silently misread.
const (
	SchemaBroadcasts = adminapi.SchemaBroadcasts
	SchemaConfig     = adminapi.SchemaConfig
	SchemaRooms      = adminapi.SchemaRooms
	SchemaPops       = adminapi.SchemaPops
)

// DefaultCacheTTL is the aggregate cache window (§4.7: "≤2 s cache").
const DefaultCacheTTL = 2 * time.Second

// DefaultTimeout bounds one pod's scrape. Deliberately short: a pod that
// cannot answer promptly is a pod whose numbers would be stale anyway, and a
// hung scrape must never hold an operator's kill dialog open.
const DefaultTimeout = 3 * time.Second

// DefaultScanBudget bounds one whole fleet scan. The scan runs detached from
// the caller that triggered it (see Snapshot), so it needs a deadline of its
// own rather than borrowing a request's — generous next to DefaultTimeout,
// because pods are scraped in parallel and this only has to catch resolution
// and a straggler.
const DefaultScanBudget = 10 * time.Second

// Broadcast is one broadcast as one pod sees it — the `broadcasts[]` element
// of gawk.admin.broadcasts.v1. An alias for the relay's own response type, so
// the two sides of the contract cannot drift ("reuse it; never mirror it"):
// this is the same struct `internal/hub` fills in.
type Broadcast = adminapi.Broadcast

// BroadcastsResponse is GET /internal/admin/broadcasts — the relay's own type.
type BroadcastsResponse = adminapi.BroadcastsResponse

// Room is one room as its home pod sees it — the relay's own type (R49).
type Room = adminapi.Room

// RoomAttachment and RoomParticipant are a room's rows — the relay's types.
type (
	RoomAttachment  = adminapi.RoomAttachment
	RoomParticipant = adminapi.RoomParticipant
)

// RoomsResponse is GET /internal/admin/rooms — the relay's own type.
type RoomsResponse = adminapi.RoomsResponse

// PopState is one PoP as its link-home pod sees it — the relay's own type
// (R74, docs/76 §9). It may carry the PoP's public and LAN addresses.
type PopState = adminapi.PopState

// PopBroadcast and HealthLine are a PoP's rows — the relay's types.
type (
	PopBroadcast = adminapi.PopBroadcast
	HealthLine   = adminapi.HealthLine
)

// PopsResponse is GET /internal/admin/pops — the relay's own type.
type PopsResponse = adminapi.PopsResponse

// ConfigResponse is GET /internal/admin/config. Config is decoded
// structurally: the relay's sanitized config is a map of knob names to values
// and the portal renders it as a table, so knowing the field set would buy
// nothing and would break on every new relay flag.
type ConfigResponse struct {
	Schema  string         `json:"schema"`
	Pod     string         `json:"pod"`
	Version string         `json:"version"`
	Config  map[string]any `json:"config"`
}

// Pod is one relay pod's scrape result.
type Pod struct {
	// Name is what the pod reported; the scrape address when it reported
	// nothing (an unreachable pod still needs a stable row in the UI).
	Name string
	Addr string
	// Reachable reflects the broadcasts endpoint: the one that decides whether
	// this pod's broadcasts are known.
	Reachable bool
	// Err is why the broadcasts scrape failed, for the relays view.
	Err string
	// Version and Config come from the config endpoint, which is scraped
	// independently — a config hiccup must not hide live broadcasts.
	Version    string
	Config     map[string]any
	ConfigErr  string
	Broadcasts []Broadcast
	// Rooms are the rooms this pod is home for (R49). Scraped independently
	// like Config: a pod that answers broadcasts but not rooms — a relay
	// predating R49, or a hiccup — stays reachable, contributes no rooms, and
	// says why in RoomsErr.
	Rooms    []Room
	RoomsErr string
	// Pops are the PoPs whose link this pod holds (R74), scraped
	// independently the same way; PopsErr says why there are none when the
	// route failed.
	Pops    []PopState
	PopsErr string
}

// Placement is one pod's view of a broadcast in the aggregate.
type Placement struct {
	Pod  string
	Role string
	// Addr is the pod's scrape address (host:port of its ops listener) —
	// where R40's sampler reads the broadcast's keyframe (docs/71 D2).
	Addr         string
	ViewersLocal int
}

// Aggregate is one broadcast merged across every pod carrying it.
type Aggregate struct {
	ID                string
	Key               string
	PublisherActive   bool
	PublisherRemoteIP string
	// PublisherEpoch is the origin's handle for the current publisher
	// session (docs/71 §9.1); empty from a relay that predates R40.
	PublisherEpoch string
	// OriginPod and OriginAddr name the pod that reported the broadcast as
	// its origin, empty when no origin answered this scan. R40 screens
	// origins only (docs/71 D2).
	OriginPod  string
	OriginAddr string
	// Kind is "camera" for a room camera and "" for a stream; CameraRoom is
	// the normalized code of the camera's room (R89, docs/93 D12). Both from
	// the origin's row when one answered, like every whole-broadcast fact.
	// Empty from a relay older than R89.
	Kind          string
	CameraRoom    string
	StartedAt     time.Time
	ViewersGlobal uint32
	Pods          []Placement
}

// RoomAggregate is one live room with the pod that is home for it.
type RoomAggregate struct {
	Room
	// Pod names the home pod — the only pod that holds the roster.
	Pod string
}

// PopAggregate is one PoP with the pod that holds its link.
type PopAggregate struct {
	PopState
	// Pod names the link-home pod, the only pod with the PoP's counts.
	Pod string
}

// Snapshot is one whole-fleet view.
type Snapshot struct {
	At   time.Time
	Pods []Pod
	// Broadcasts are sorted by ID so the portal's table does not reshuffle
	// between refreshes.
	Broadcasts []Aggregate
	// Rooms are every room some reachable pod is home for, sorted by code
	// (R49, docs/50 D3). A room whose home pod did not answer is simply
	// absent: the portal renders it from its CR as not live.
	Rooms []RoomAggregate
	// Pops are every PoP some reachable pod holds the link of, sorted by
	// name (R74). A PoP whose link-home pod did not answer — or that is not
	// linked anywhere — is absent; the portal renders it from its CR.
	Pops []PopAggregate
	// PodsResolved / PodsAnswered make partial coverage visible rather than
	// letting an empty answer look like an empty fleet.
	PodsResolved int
	PodsAnswered int
}

// Broadcast finds one aggregate by raw ID.
func (s Snapshot) Broadcast(id string) (Aggregate, bool) {
	for _, b := range s.Broadcasts {
		if strings.EqualFold(b.ID, id) {
			return b, true
		}
	}
	return Aggregate{}, false
}

// Pop finds one PoP by name.
func (s Snapshot) Pop(name string) (PopAggregate, bool) {
	for _, p := range s.Pops {
		if p.Name == name {
			return p, true
		}
	}
	return PopAggregate{}, false
}

// Room finds one live room by normalized code.
func (s Snapshot) Room(code string) (RoomAggregate, bool) {
	for _, r := range s.Rooms {
		if r.Code == code {
			return r, true
		}
	}
	return RoomAggregate{}, false
}

// Resolver returns the current pod addresses to scrape ("10.42.0.7:2112").
type Resolver func(ctx context.Context) ([]string, error)

// Options configure a Scanner.
type Options struct {
	// Resolve enumerates relay pods. Required.
	Resolve Resolver
	// Token is the relay's -admin-api-token, sent as a bearer credential.
	// Without it the relay answers 404 (the surface stays dark, §4.3).
	Token    string
	Client   *http.Client
	Log      *slog.Logger
	Now      func() time.Time
	CacheTTL time.Duration
	// ScanBudget bounds one detached fleet scan; 0 means DefaultScanBudget.
	ScanBudget time.Duration
}

// Scanner scrapes the fleet on demand, behind a short cache.
type Scanner struct {
	opts Options

	mu     sync.Mutex
	cached *Snapshot
	// inflight collapses concurrent misses into one fleet scrape: several
	// handlers in one request cycle must not each fan out to every pod.
	inflight *scanCall
}

type scanCall struct {
	done chan struct{}
	snap Snapshot
	err  error
}

// New builds a Scanner.
func New(opts Options) (*Scanner, error) {
	if opts.Resolve == nil {
		return nil, fmt.Errorf("relayscan: Options.Resolve is required")
	}
	if opts.Log == nil {
		opts.Log = slog.New(slog.DiscardHandler)
	}
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.CacheTTL <= 0 {
		opts.CacheTTL = DefaultCacheTTL
	}
	if opts.ScanBudget <= 0 {
		opts.ScanBudget = DefaultScanBudget
	}
	if opts.Client == nil {
		opts.Client = &http.Client{Timeout: DefaultTimeout}
	}
	return &Scanner{opts: opts}, nil
}

// Snapshot returns the fleet view, scraping only when the cached one has aged
// past the TTL.
//
// The scrape itself is DETACHED from whoever triggered it. A scan is shared
// work — every caller that arrives while it runs is handed the same result —
// so binding it to the initiator's request would let one operator closing a
// tab fail it for everybody parked on it: concurrent /broadcasts answering 503
// "the relay fleet could not be enumerated" and a kill's publisher resolution
// answering 400, with every relay pod healthy. It would also throw away the
// fan-out those callers were waiting on, since a failed scan caches nothing.
// The initiator therefore waits on the shared call exactly as a late caller
// does, and abandoning the wait abandons only its own request.
func (s *Scanner) Snapshot(ctx context.Context) (Snapshot, error) {
	now := s.opts.Now()

	s.mu.Lock()
	if s.cached != nil && now.Sub(s.cached.At) < s.opts.CacheTTL {
		snap := *s.cached
		s.mu.Unlock()
		return snap, nil
	}
	call := s.inflight
	if call == nil {
		call = &scanCall{done: make(chan struct{})}
		s.inflight = call
		go s.run(ctx, call, now)
	}
	s.mu.Unlock()

	select {
	case <-call.done:
		return call.snap, call.err
	case <-ctx.Done():
		return Snapshot{}, ctx.Err()
	}
}

// run performs one shared scan and publishes it to everyone waiting on call.
//
// It keeps a deadline of its own precisely because it no longer inherits one:
// a detached scan must not be an unbounded goroutine. Pod scrapes are already
// bounded by the HTTP client's timeout; this covers resolution and any
// pathological straggler.
func (s *Scanner) run(ctx context.Context, call *scanCall, now time.Time) {
	scanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.opts.ScanBudget)
	defer cancel()

	call.snap, call.err = s.scan(scanCtx, now)

	s.mu.Lock()
	if call.err == nil {
		snap := call.snap
		s.cached = &snap
	}
	s.inflight = nil
	s.mu.Unlock()
	close(call.done)
}

// Invalidate drops the cache. Called after a mutation so the operator's next
// refresh shows the effect of what they just did rather than a stale row.
func (s *Scanner) Invalidate() {
	s.mu.Lock()
	s.cached = nil
	s.mu.Unlock()
}

// scan fans out to every resolved pod. Only a resolution failure fails the
// whole call: a pod-level failure is data, not an error.
func (s *Scanner) scan(ctx context.Context, now time.Time) (Snapshot, error) {
	addrs, err := s.opts.Resolve(ctx)
	if err != nil {
		return Snapshot{}, fmt.Errorf("relayscan: resolve relay pods: %w", err)
	}
	sort.Strings(addrs)

	pods := make([]Pod, len(addrs))
	var wg sync.WaitGroup
	for i, addr := range addrs {
		wg.Add(1)
		go func(i int, addr string) {
			defer wg.Done()
			pods[i] = s.scrapePod(ctx, addr)
		}(i, addr)
	}
	wg.Wait()

	snap := Snapshot{At: now, Pods: pods, PodsResolved: len(addrs)}
	for _, p := range pods {
		if p.Reachable {
			snap.PodsAnswered++
		}
	}
	snap.Broadcasts = aggregate(pods)
	snap.Rooms = aggregateRooms(pods)
	snap.Pops = aggregatePops(pods)
	return snap, nil
}

func (s *Scanner) scrapePod(ctx context.Context, addr string) Pod {
	p := Pod{Name: hostOf(addr), Addr: addr}

	var (
		wg    sync.WaitGroup
		bcast BroadcastsResponse
		bErr  error
		cfg   ConfigResponse
		cErr  error
		rooms RoomsResponse
		rErr  error
		pops  PopsResponse
		pErr  error
	)
	wg.Add(4)
	go func() {
		defer wg.Done()
		bErr = s.get(ctx, addr, "/internal/admin/broadcasts", &bcast)
		if bErr == nil && bcast.Schema != SchemaBroadcasts {
			bErr = fmt.Errorf("unexpected schema %q (want %q)", bcast.Schema, SchemaBroadcasts)
		}
	}()
	go func() {
		defer wg.Done()
		cErr = s.get(ctx, addr, "/internal/admin/config", &cfg)
		if cErr == nil && cfg.Schema != SchemaConfig {
			cErr = fmt.Errorf("unexpected schema %q (want %q)", cfg.Schema, SchemaConfig)
		}
	}()
	go func() {
		defer wg.Done()
		rErr = s.get(ctx, addr, "/internal/admin/rooms", &rooms)
		if rErr == nil && rooms.Schema != SchemaRooms {
			rErr = fmt.Errorf("unexpected schema %q (want %q)", rooms.Schema, SchemaRooms)
		}
	}()
	go func() {
		defer wg.Done()
		pErr = s.get(ctx, addr, "/internal/admin/pops", &pops)
		if pErr == nil && pops.Schema != SchemaPops {
			pErr = fmt.Errorf("unexpected schema %q (want %q)", pops.Schema, SchemaPops)
		}
	}()
	wg.Wait()

	if bErr != nil {
		// Debug, not Warn: the message can carry a pod address, and a rolling
		// relay deployment would otherwise spam Warn once per scrape.
		s.opts.Log.Debug("relayscan: pod broadcasts scrape failed", "addr", addr, "err", bErr)
		p.Err = bErr.Error()
	} else {
		p.Reachable = true
		p.Broadcasts = bcast.Broadcasts
		if bcast.Pod != "" {
			p.Name = bcast.Pod
		}
	}
	if cErr != nil {
		s.opts.Log.Debug("relayscan: pod config scrape failed", "addr", addr, "err", cErr)
		p.ConfigErr = cErr.Error()
	} else {
		p.Version = cfg.Version
		p.Config = cfg.Config
		if cfg.Pod != "" && !p.Reachable {
			p.Name = cfg.Pod
		}
	}
	switch {
	case !p.Reachable:
		// The pod is already reported as down; a second error says nothing.
	case rErr != nil:
		s.opts.Log.Debug("relayscan: pod rooms scrape failed", "addr", addr, "err", rErr)
		p.RoomsErr = rErr.Error()
		// A 404 here, with broadcasts answering, is a relay that predates
		// R49 — not the missing-token case get() would name.
		var nf *notFoundError
		if errors.As(rErr, &nf) {
			p.RoomsErr = "/internal/admin/rooms returned 404: the relay predates R49"
		}
	default:
		p.Rooms = rooms.Rooms
	}
	switch {
	case !p.Reachable:
	case pErr != nil:
		s.opts.Log.Debug("relayscan: pod pops scrape failed", "addr", addr, "err", pErr)
		p.PopsErr = pErr.Error()
		var nf *notFoundError
		if errors.As(pErr, &nf) {
			p.PopsErr = "/internal/admin/pops returned 404: the relay predates R74"
		}
	default:
		p.Pops = pops.Pops
	}
	return p
}

func (s *Scanner) get(ctx context.Context, addr, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+addr+path, nil)
	if err != nil {
		return err
	}
	if s.opts.Token != "" {
		req.Header.Set("Authorization", "Bearer "+s.opts.Token)
	}
	resp, err := s.opts.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		// 404 means the relay has no credential configured (§4.3) — worth
		// saying plainly, because it is the most likely misconfiguration.
		if resp.StatusCode == http.StatusNotFound {
			return &notFoundError{path: path}
		}
		return fmt.Errorf("%s returned %d", path, resp.StatusCode)
	}
	return decodeLimited(resp.Body, out)
}

// decodeLimited decodes one bounded JSON body.
func decodeLimited(body io.Reader, out any) error {
	return json.NewDecoder(io.LimitReader(body, 8<<20)).Decode(out)
}

// aggregate merges each pod's view of a broadcast into one row.
//
// The origin pod wins for every whole-broadcast fact (publisher liveness, the
// publisher's address, start time, the global viewer count) because it is the
// only pod that HAS them; an edge pod knows its own local subscribers and
// little else. Where no origin answered — a pod mid-restart — the first edge
// view stands in, so the broadcast is still visible and still killable.
func aggregate(pods []Pod) []Aggregate {
	byID := map[string]*Aggregate{}
	origin := map[string]bool{}
	for _, p := range pods {
		if !p.Reachable {
			continue
		}
		for _, b := range p.Broadcasts {
			agg, ok := byID[b.ID]
			if !ok {
				agg = &Aggregate{ID: b.ID, Key: b.Key}
				byID[b.ID] = agg
			}
			isOrigin := b.Role == "origin"
			if isOrigin || !origin[b.ID] {
				agg.Key = b.Key
				agg.PublisherActive = b.PublisherActive
				agg.PublisherRemoteIP = b.PublisherRemoteIP
				agg.PublisherEpoch = b.PublisherEpoch
				agg.Kind, agg.CameraRoom = b.Kind, b.CameraRoom
				agg.StartedAt = b.StartedAt
				agg.ViewersGlobal = b.ViewersGlobal
			}
			if isOrigin {
				origin[b.ID] = true
				agg.OriginPod, agg.OriginAddr = p.Name, p.Addr
			}
			agg.Pods = append(agg.Pods, Placement{Pod: p.Name, Role: b.Role, Addr: p.Addr, ViewersLocal: b.ViewersLocal})
		}
	}
	out := make([]Aggregate, 0, len(byID))
	for _, agg := range byID {
		sort.Slice(agg.Pods, func(i, j int) bool { return agg.Pods[i].Pod < agg.Pods[j].Pod })
		out = append(out, *agg)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// notFoundError is a 404 from a pod, typed so a caller can tell "this route
// does not exist" from every other failure without parsing the message.
type notFoundError struct{ path string }

func (e *notFoundError) Error() string {
	return e.path + " returned 404: the relay has no -admin-api-token configured"
}

// aggregateRooms lists every room some reachable pod is home for. Exactly one
// pod is home for a room; should two briefly claim it (an adoption racing a
// lease expiry), the first pod in scrape order (sorted by address) stands, so
// the answer is stable.
func aggregateRooms(pods []Pod) []RoomAggregate {
	seen := map[string]bool{}
	var out []RoomAggregate
	for _, p := range pods {
		for _, r := range p.Rooms {
			if seen[r.Code] {
				continue
			}
			seen[r.Code] = true
			out = append(out, RoomAggregate{Room: r, Pod: p.Name})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out
}

// aggregatePops lists every PoP some reachable pod reports. One pod holds a
// PoP's link; across a force-take (docs/76 item 11) two can briefly report
// it, and the one that says it is linked stands, then the first in scrape
// order, so the answer is stable.
func aggregatePops(pods []Pod) []PopAggregate {
	idx := map[string]int{}
	var out []PopAggregate
	for _, p := range pods {
		for _, st := range p.Pops {
			i, seen := idx[st.Name]
			if !seen {
				idx[st.Name] = len(out)
				out = append(out, PopAggregate{PopState: st, Pod: p.Name})
				continue
			}
			if st.Linked && !out[i].Linked {
				out[i] = PopAggregate{PopState: st, Pod: p.Name}
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func hostOf(addr string) string {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	return host
}

// DNSResolver resolves the headless Service's A records to pod addresses on
// every call, so pods appearing and disappearing during a rollout are followed
// without a restart (the relayscrape pattern, docs/42 D12).
func DNSResolver(host string, port int) Resolver {
	return func(ctx context.Context) ([]string, error) {
		var r net.Resolver
		ips, err := r.LookupHost(ctx, host)
		if err != nil {
			return nil, err
		}
		out := make([]string, 0, len(ips))
		for _, ip := range ips {
			out = append(out, net.JoinHostPort(ip, fmt.Sprint(port)))
		}
		return out, nil
	}
}

// StaticResolver scrapes a fixed list — single-pod installs, local
// development, and tests.
func StaticResolver(addrs ...string) Resolver {
	return func(context.Context) ([]string, error) {
		return append([]string(nil), addrs...), nil
	}
}
