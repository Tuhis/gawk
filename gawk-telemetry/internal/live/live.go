// Package live is the in-memory projection behind the TM8 dashboard's `/live`
// endpoint (docs/33 §4.8.2).
//
// **Disk is for history; the live page never reads a session file.** The relay
// scraper refreshes the relay side every ~5 s and ingest refreshes the client
// side as batches land (~10 s), so the two halves of a row have DIFFERENT
// freshness — and the UI says so rather than painting them as one instant.
//
// Two honesty rules are structural here, not cosmetic:
//
//   - A viewer whose client telemetry has gone quiet while the relay still
//     sees the subscriber is **stale**.
//   - A subscriber that never reported at all (an old client, a blocked
//     endpoint) is **unknown**.
//
// Neither is ever `ok`. Painting an absence of evidence as green is the one
// thing an ops dashboard must not do.
package live

import (
	"sort"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/ingest"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/relayscrape"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rollup"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/rules"
	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
)

// Freshness bounds. A client is expected every ~10 s (its flush cadence) and
// the relay every scrape interval; these are the "we have not heard in a
// while" points, generous enough that one missed batch is not an alarm.
const (
	ClientStaleAfter = 30 * time.Second
	RelayStaleAfter  = 20 * time.Second
	// EndedRetention is how long an ended broadcast stays in the recent group.
	EndedRetention = 6 * time.Hour
	// MaxRecentEnded bounds the recessed history group.
	MaxRecentEnded = 10
	// EscalateSamples is the hysteresis: a state must hold for this many
	// consecutive evaluations to escalate. A single-sample blip must not
	// light the page up.
	EscalateSamples = 2
	// ClearDwell is how long a cleared fault persists before it disappears.
	// The asymmetry is deliberate for an ops view: problems should appear
	// promptly and must not vanish before the human finishes looking at them.
	ClearDwell = 15 * time.Second
	// EndedAfterMissedRounds is how many CONSECUTIVE complete scrape rounds may
	// omit a broadcast before it is declared ended. Absence from a complete
	// round is the relay's own statement that the hub is gone — a broadcaster
	// merely away keeps its hub, and its /statusz entry, through the whole R1
	// grace. Two rounds rather than one only because a broadcast created
	// between a pod's answer and the next round's start should cost a scrape
	// interval of latency, not a wrong verdict.
	EndedAfterMissedRounds = 2
	// EndedAfterQuiet ends a broadcast that nothing has said anything about
	// from EITHER side. It is the backstop, not the mechanism: it covers a
	// client-only deployment (no relay configured, so no round ever arrives to
	// declare an absence) and a fleet whose scraping has broken entirely.
	// Deliberately far longer than any freshness bound, and matched to the
	// relay's own 5-minute GC grace so it can never fire on a broadcast the
	// relay is still holding open.
	EndedAfterQuiet = 5 * time.Minute
	// SessionQuietAfter evicts a row neither side has mentioned. Matched to the
	// writer's default idle timeout, so a viewer's row leaves the live page at
	// about the moment its permanent rollup is written. A session that reported
	// and then stopped is removed by EndSession long before this; this is what
	// removes the ones that never reported at all, which no finalize covers.
	SessionQuietAfter = 2 * time.Minute
	// sweepEvery bounds how often the maintenance pass runs. It is cheap (a
	// walk of the fleet, no I/O) but ObserveClient runs per batch, and on a
	// thousand-viewer fleet that is a hundred calls a second.
	sweepEvery = 5 * time.Second
	// DipWindowSamples is the rolling window the dip detector runs over
	// (docs/33 D16) — 60 samples is ~2 minutes at the default 2 s report
	// interval. Bounded per session because this is one of the two places the
	// live projection keeps history (the other is the fps tail, sparks.go),
	// and a thousand-viewer fleet must not grow with session length.
	//
	// The window is what makes an episode survive hysteresis: an instantaneous
	// fact cannot hold for EscalateSamples consecutive evaluations, which is
	// precisely why intermittent collapses never lit the dashboard up before.
	DipWindowSamples = 60
	// IngressHistoryRounds is how many of the origin's scrapes the stream
	// bitrate is measured over (docs/91 SG3): ~2 minutes at the default 5 s
	// interval, matching the goodput window it is compared against. One
	// interval holds two or three keyframes, so a bitrate over it alone
	// swings with where they fell.
	IngressHistoryRounds = 24
	// CallLiveSamples bounds a face's decoded-rate window (R93): two minutes
	// at the 1 s cadence of docs/97 §5.4, twice what face-low-fps needs.
	CallLiveSamples = 120
)

// SessionView is one row in the broadcast detail table — a broadcaster or a
// viewer, distinguished by Role. They are the same kind of thing (both are
// sessions with tokens), which is why they share one table.
type SessionView struct {
	SessionID    string `json:"sessionId"`
	BroadcastKey string `json:"broadcastKey"`
	// RoomKey (R42, RM8) is the HMAC'd room the client said it was in, or
	// empty. A hint the client stated, not a relay-verified fact.
	RoomKey string `json:"roomKey,omitempty"`
	// ChainID is the client's reconnect-chain handle, or empty: every
	// session one screen opened carries the same one. A hint, like RoomKey.
	ChainID string `json:"chainId,omitempty"`
	// Media (R93, docs/97 D5) is "call" or "camera", empty for a stream.
	// The client's to state, like ChainID.
	Media string `json:"media,omitempty"`
	// Issuer is the issuer key of the PoP that served the session (docs/78
	// D3, from its token or from the PoP's observations), empty for home's.
	Issuer string `json:"issuer,omitempty"`
	// Pop is that PoP's display name, as home's operator named it (docs/78
	// D7), from the PoP's own observations; empty until one arrives, and for
	// home's sessions (R36 TU6).
	Pop         string          `json:"pop,omitempty"`
	Role        string          `json:"role"`
	Browser     string          `json:"browser,omitempty"`
	OS          string          `json:"os,omitempty"`
	AppVersion  string          `json:"appVersion,omitempty"`
	StartedAtMs int64           `json:"startedAtMs,omitempty"`
	Severity    rules.Severity  `json:"severity"`
	Verdict     string          `json:"verdict,omitempty"`
	Findings    []rules.Finding `json:"findings,omitempty"`
	// Freshness is reported per SIDE because the two are refreshed by
	// different mechanisms at different rates. Presenting them as one instant
	// would be a lie a viewer's absence could hide behind.
	ClientAgeMs int64  `json:"clientAgeMs"`
	RelayAgeMs  int64  `json:"relayAgeMs"`
	ClientState string `json:"clientState"` // reporting | stale | unknown
	RelayState  string `json:"relayState"`  // observed | stale | unknown
	// Metrics is the small curated set a row shows without expanding.
	Metrics map[string]float64 `json:"metrics,omitempty"`
	Config  map[string]string  `json:"config,omitempty"`
	// Legs are this viewer's R30 stripe leg sessions (R36 TU5), joined by
	// the relay's stripeOwner key — the one handle a leg shares with its
	// primary. A striped primary's own delta egress is suppressed at the
	// relay (docs/35 §5.8), so for a healthy striped viewer these are where
	// its delivery actually happens. Never counted as viewers.
	Legs []LegView `json:"legs,omitempty"`
}

// LegView is one stripe leg as the relay sees it now (R36 TU5).
type LegView struct {
	Member int    `json:"member"`
	N      int    `json:"n"`
	Pod    string `json:"pod"`
	Role   string `json:"role"` // origin | edge (pop-origin | pop-edge on a PoP)
	// DatagramsDropped is how many delta datagrams the relay dropped for this
	// leg in the latest scrape window — the relay's per-subscriber `dropped`
	// (queue overflows plus bandwidth-cap drops), as a window delta like every
	// other live relay counter. Absent until two scrapes of the leg exist, or
	// across a counter that went backwards. The relay reports no per-
	// subscriber sent counter, so there is no sent figure beside it.
	DatagramsDropped *float64 `json:"datagramsDropped,omitempty"`
	QueueDepth       int      `json:"queueDepth"`
	RelayAgeMs       int64    `json:"relayAgeMs"`
}

// BroadcastView is one row in the fleet view.
type BroadcastView struct {
	BroadcastKey string         `json:"broadcastKey"`
	Lifecycle    string         `json:"lifecycle"` // live | away | ended
	Severity     rules.Severity `json:"severity"`
	// WorstViewer is the worst severity among this broadcast's viewers, which
	// is what an operator scanning the fleet actually needs.
	WorstViewer rules.Severity     `json:"worstViewer"`
	Viewers     int                `json:"viewers"`
	UptimeMs    int64              `json:"uptimeMs"`
	EndedAgoMs  int64              `json:"endedAgoMs,omitempty"`
	Pod         string             `json:"pod,omitempty"`
	Role        string             `json:"role,omitempty"`
	Findings    []rules.Finding    `json:"findings,omitempty"`
	Sessions    []SessionView      `json:"sessions,omitempty"`
	Metrics     map[string]float64 `json:"metrics,omitempty"`
	// StripeLegs is how many R30 stripe leg sessions the relay holds for this
	// broadcast right now, attributed to a viewer or not (R36 TU5). Stated
	// beside Viewers rather than in it: a leg is a connection, not a viewer.
	StripeLegs int `json:"stripeLegs,omitempty"`
}

// Snapshot is what `/live` returns.
type Snapshot struct {
	AtMs int64 `json:"atMs"`
	// Live and Ended are NEVER interleaved (owner decision, §4.8.1): the
	// grouping IS the precedence, because only a live problem can still be
	// acted on. A live `warn` therefore outranks an ended `bad` by position,
	// while the ended row keeps its own hue.
	Live  []BroadcastView `json:"live"`
	Ended []BroadcastView `json:"ended"`
}

type sessionState struct {
	view        SessionView
	lastClient  time.Time
	lastRelay   time.Time
	relayFacts  map[string]float64
	clientFacts map[string]float64
	textFacts   map[string]string
	// prevSub is the previous scrape's subscriber record, so counter facts can
	// be reported as this window's delta rather than as a lifetime total that
	// can only ratchet upward.
	prevSub     relayscrape.Subscriber
	havePrevSub bool
	// lossHist is this connection's recent scrapes, oldest first, for a loss
	// window long enough to count (relayscrape.PathLossMinPackets) but no
	// older than pathLossMaxWindow.
	lossHist []lossPoint
	// stripeOwner is the relay's owner key on this viewer's primary
	// subscriber entry as last scraped: what its stripe legs are joined by
	// (R36 TU5). Per connection attempt, so it changes on a reconnect.
	stripeOwner string
	// The native broadcaster's cumulative QUIC packet counters at the end of
	// the previous batch, so uplinkPacketLossRatio is this window's.
	prevUplinkSent, prevUplinkLost float64
	havePrevUplink                 bool
	// dipWindow is the rolling sample history the D16 detector runs over,
	// capped at DipWindowSamples. Every sample of every batch lands here — the
	// gauges above still come from the last one, but a dip that happened in
	// the middle of a batch is exactly what the last-sample-only fold used to
	// throw away.
	dipWindow []rollup.Sample
	// goodputWindow is the same rolling window trimmed to what
	// rollup.DeriveGoodput reads (R87, docs/91 SG3), so the live goodput is
	// measured over the stretch the stored session's would be, not over one
	// batch.
	goodputWindow []rollup.Sample
	// spark is the two-minute fps tail GET /live/sparks serves (R36 TU7):
	// the other bounded history this projection keeps.
	spark sparkRing
	// calls accumulates a call session's rule inputs (R93, docs/97 D13):
	// voice sums and swap counts over the session, a face's decoded rates
	// over the newest CallLiveSamples live samples. Unused for a stream.
	calls rollup.CallFacts
	// Hysteresis state.
	pendingSeverity rules.Severity
	pendingCount    int
	heldSeverity    rules.Severity
	heldSince       time.Time
}

type broadcastState struct {
	key        string
	firstSeen  time.Time
	lastSeen   time.Time
	lastRelay  time.Time
	pod        string
	role       string
	relayFacts map[string]float64
	// pods holds each pod's own latest view of this broadcast. In cluster mode
	// the origin and every edge report the SAME obfuscated key (one statsKey
	// per fleet, by design), and the scraper appends their answers in
	// completion order — so a single fact map would be last-writer-wins in
	// nondeterministic order, flapping role, counts and rule outcomes at scrape
	// cadence. The card is derived from all of them instead (aggregateLocked).
	pods     map[string]*podView
	sessions map[string]*sessionState
	// legs are the broadcast's R30 stripe leg sessions on every pod, keyed by
	// pod and /statusz key (R36 TU5). Kept apart from sessions on purpose: a
	// leg has no telemetry identity and is never a viewer, so nothing that
	// iterates sessions — counts, peer baselines, verdicts — can meet one.
	legs map[string]*legState
	// missedRounds counts CONSECUTIVE complete scrape rounds that did not
	// mention this broadcast. Only meaningful once the relay has seen it at
	// all: a broadcast the relay has never observed (client-only, or shorter
	// than one scrape interval) is not absent from a round — it was never in
	// one, and its absence proves nothing.
	missedRounds int
}

// podView is one pod's latest broadcast-level answer, and the one before it.
//
// The previous answer is what makes the live path honest. /statusz counters are
// CUMULATIVE, and the playbook's counter rules ("did this happen?") are written
// for a session rollup, where the total is the session. Fed lifetime totals
// instead, they can only ratchet: one carrier overflow at minute 3 marks a
// viewer bad for the rest of a four-hour stream, and no hysteresis can clear it
// because the number never comes down. So the live path feeds the same rules a
// WINDOW — the delta since the previous scrape — under the same fact names.
// One engine, two windows: the rollup's window is the session, the dashboard's
// is a scrape interval.
type podView struct {
	pod    string
	role   string
	cur    relayscrape.Broadcast
	prev   relayscrape.Broadcast
	have   bool // a previous answer exists, so a delta is meaningful
	at     time.Time
	prevAt time.Time
	// ingress is the last IngressHistoryRounds observations' ingress bytes,
	// oldest first: what the stream bitrate is measured over.
	ingress []ingressPoint
}

type ingressPoint struct {
	atMs int64
	b    relayscrape.Broadcast
}

// legState is one stripe leg's latest /statusz entry and the one before it,
// so its drops are reported as a window like every other live counter.
type legState struct {
	pod, role, issuer string
	cur, prev         relayscrape.Subscriber
	have              bool
	lastRelay         time.Time
}

// endedEntry keeps the end INSTANT beside the stored view. The view carries
// only an age, which has to be recomputed per snapshot; storing the age would
// make the row's own retention arithmetic drift with every render.
type endedEntry struct {
	view BroadcastView
	at   time.Time
}

// Projection holds the fleet's current state.
type Projection struct {
	mu        sync.Mutex
	now       func() time.Time
	bcasts    map[string]*broadcastState
	ended     []endedEntry
	rs        []rules.Rule
	lastSweep time.Time
}

// New builds an empty projection.
func New(now func() time.Time) *Projection {
	if now == nil {
		now = time.Now
	}
	return &Projection{now: now, bcasts: map[string]*broadcastState{}, rs: rules.Playbook()}
}

// ObserveClient folds one accepted batch into the projection. Called on the
// ingest goroutine, so it does only map work.
func (p *Projection) ObserveClient(a ingest.Accepted, browser, os, appVersion string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()

	b := p.broadcast(a.BroadcastKey, now)
	s, ok := b.sessions[a.SessionID]
	if !ok {
		s = &sessionState{
			view: SessionView{
				SessionID: a.SessionID, BroadcastKey: a.BroadcastKey, Role: a.Role,
				Browser: browser, OS: os, AppVersion: appVersion, StartedAtMs: a.StartedAtMs,
			},
			clientFacts: map[string]float64{},
			relayFacts:  map[string]float64{},
			textFacts:   map[string]string{},
		}
		b.sessions[a.SessionID] = s
	}
	// The room, like the rest of the identity, is the client's to state; a
	// key that first arrives on a later batch still attaches (R42, RM8).
	if s.view.RoomKey == "" && a.RoomKey != "" {
		s.view.RoomKey = a.RoomKey
	}
	if s.view.ChainID == "" && a.ChainID != "" {
		s.view.ChainID = a.ChainID
	}
	if s.view.Media == "" && a.Media != "" {
		s.view.Media = a.Media
	}
	if a.Issuer != "" {
		s.view.Issuer = a.Issuer
	}
	// Identity is the CLIENT's to state — the relay cannot know what browser is
	// on the far end — but the relay routinely creates the row first: it is
	// scraped every 5 s against a 10 s client flush, so setting these only on
	// creation left the column blank for almost every viewer. Backfilled on
	// every batch, and only from a value that says something, so a later batch
	// can never blank what an earlier one established.
	if browser != "" {
		s.view.Browser = browser
	}
	if os != "" {
		s.view.OS = os
	}
	if appVersion != "" {
		s.view.AppVersion = appVersion
	}
	if a.StartedAtMs != 0 {
		s.view.StartedAtMs = a.StartedAtMs
	}
	// The token binds the role, so the client's claim is the authoritative one:
	// a row the relay guessed at from which list it appeared in defers to it.
	if a.Role != "" {
		s.view.Role = a.Role
	}
	s.lastClient = now
	b.lastSeen = now
	defer p.sweepLocked(now)
	s.spark.fold(a, s.view.Role, now)

	// EVERY sample feeds the rolling dip window (D16). Folding only the last
	// one — as this did — discarded four of every five samples at a 2 s report
	// interval and a 10 s flush, which is how an intermittent collapse stayed
	// invisible to a dashboard watching it happen.
	dipField, dipCounters := rollup.PrimarySeries(a.Role)
	for _, smp := range a.Samples {
		// Trimmed to the handful of fields the detector reads: this is the one
		// place a sample is HELD rather than streamed past, and a window of
		// full stats maps times every viewer on the fleet is a lot of retained
		// telemetry to answer a question about six numbers.
		s.dipWindow = append(s.dipWindow,
			rollup.TrimSample(rollup.Sample{TMs: smp.TMs, Stats: smp.Stats}, dipField, dipCounters))
	}
	if n := len(s.dipWindow); n > DipWindowSamples {
		// Keep the newest. Copy rather than reslice: a reslice keeps the whole
		// backing array alive for the life of the session, which on a long
		// stream is exactly the leak the cap exists to prevent.
		s.dipWindow = append([]rollup.Sample(nil), s.dipWindow[n-DipWindowSamples:]...)
	}
	// Detect once per batch, into the same fact map every other client signal
	// lives in. Doing it at render time instead would re-run the whole window
	// for every session on every dashboard poll, to produce a number that can
	// only change when a batch arrives.
	//
	// A window that has become unjudgeable — a stream that genuinely settled
	// below the baseline floor — CLEARS the facts rather than leaving the last
	// judgement standing. A stale verdict is worse than an absent one: the
	// rule would keep firing on a session nothing can currently say anything
	// about.
	dips := rollup.DetectEpisodes(s.dipWindow, dipField, dipCounters).Facts()
	for _, k := range rollup.EpisodeFactNames {
		if v, ok := dips[k]; ok {
			s.clientFacts[k] = v
		} else {
			delete(s.clientFacts, k)
		}
	}
	if a.Role == "viewer" {
		s.foldGoodputLocked(a.Samples)
	}
	if s.view.Role == "participant" || s.view.Media != "" {
		s.foldCallsLocked(a)
	}

	// The LAST sample in the batch is "now" for this session.
	if n := len(a.Samples); n > 0 {
		stats := a.Samples[n-1].Stats
		for _, f := range liveNumericFields {
			v, ok := schema.Number(stats, f)
			if !ok && liveClearedWhenAbsent[f] {
				delete(s.clientFacts, f)
				continue
			}
			if ok {
				// #376: an old tab's clock fault reads as a 48-minute latency
				// in the row's cap→render column. Absent, and the previous
				// reading cleared rather than left standing as "now".
				if !rollup.PlausibleLatency(f, v) {
					delete(s.clientFacts, f)
					continue
				}
				s.clientFacts[f] = v
			}
		}
		// R29 finding 3 (docs/34): the receive-buffer verdict, flattened for the
		// same reason audioBuffer is — schema.Number is a flat lookup, so a
		// nested object is invisible to every rule and to the dashboard.
		if db := schema.Nested(stats, "datagramBuffer"); db != nil {
			if v, ok := schema.Number(db, "defaultDepth"); ok {
				s.clientFacts["datagramBufferDefault"] = v
			}
			if v, ok := schema.Number(db, "effective"); ok {
				s.clientFacts["datagramBufferDepth"] = v
			}
			if v, ok := schema.Bool(db, "governsDrops"); ok {
				s.clientFacts["datagramBufferGovernsDrops"] = boolToF(v)
			}
		}
		if ab := schema.Nested(stats, "audioBuffer"); ab != nil {
			if v, ok := schema.Number(ab, "overflowDrops"); ok {
				s.clientFacts["audioOverflowDrops"] = v
			}
			if v, ok := schema.Number(ab, "gapsConcealed"); ok {
				s.clientFacts["audioGapsConcealed"] = v
			}
		}
		if hw, ok := schema.Bool(stats, "isHardwareAccelerated"); ok {
			s.clientFacts["isHardwareAccelerated"] = boolToF(hw)
		}
		// Booleans reach the rule engine as 0/1, the same way
		// isHardwareAccelerated does — Facts is a float surface.
		if hidden, ok := schema.Bool(stats, "documentHidden"); ok {
			s.clientFacts["documentHidden"] = boolToF(hidden)
		}
		// A deep-mode fact (R87): cleared when the sample omits it, like
		// liveClearedWhenAbsent.
		if idle, ok := schema.Bool(stats, "dvrIdle"); ok {
			s.clientFacts["dvrIdle"] = boolToF(idle)
		} else {
			delete(s.clientFacts, "dvrIdle")
		}
		for _, f := range liveTextFields {
			if v, ok := schema.String(stats, f); ok {
				s.textFacts[f] = v
			}
		}
		s.foldUplinkLocked(a.Samples)
	}
}

// foldGoodputLocked keeps the goodput window and re-derives its facts (R87,
// docs/91 SG3). Like the dip facts, a window that can no longer support one
// clears it rather than leaving the last reading standing.
func (s *sessionState) foldGoodputLocked(samples []ingest.Sample) {
	for _, smp := range samples {
		s.goodputWindow = append(s.goodputWindow, rollup.TrimGoodputSample(rollup.Sample{TMs: smp.TMs, Stats: smp.Stats}))
	}
	if n := len(s.goodputWindow); n > DipWindowSamples {
		s.goodputWindow = append([]rollup.Sample(nil), s.goodputWindow[n-DipWindowSamples:]...)
	}
	g := rollup.DeriveGoodput(s.goodputWindow).Facts()
	for _, k := range rollup.GoodputFactNames {
		if v, ok := g[k]; ok {
			s.clientFacts[k] = v
		} else {
			delete(s.clientFacts, k)
		}
	}
}

// foldUplinkLocked derives uplinkPacketLossRatio (docs/75 D8) over the window
// since the previous batch: the native broadcaster's QUIC lost/sent packets,
// which relay-intake-drops sets against the relay's ingress loss. Cumulative
// counters, so a lifetime ratio would keep one bad minute in every later
// verdict. No packets sent in the window, or counters that went backwards (a
// new process), is no measurement.
func (s *sessionState) foldUplinkLocked(samples []ingest.Sample) {
	last := samples[len(samples)-1].Stats
	sent, okS := schema.Number(last, "uplinkPacketsSent")
	lost, okL := schema.Number(last, "uplinkPacketsLost")
	if !okS || !okL {
		return
	}
	baseSent, baseLost, have := s.prevUplinkSent, s.prevUplinkLost, s.havePrevUplink
	if !have && len(samples) > 1 {
		first := samples[0].Stats
		fs, okFS := schema.Number(first, "uplinkPacketsSent")
		fl, okFL := schema.Number(first, "uplinkPacketsLost")
		baseSent, baseLost, have = fs, fl, okFS && okFL
	}
	s.prevUplinkSent, s.prevUplinkLost, s.havePrevUplink = sent, lost, true
	if have && sent > baseSent && lost >= baseLost {
		s.clientFacts["uplinkPacketLossRatio"] = (lost - baseLost) / (sent - baseSent)
	} else {
		delete(s.clientFacts, "uplinkPacketLossRatio")
	}
}

// ObserveRelay folds a scrape round into the projection.
// relaySessionLocked finds or creates the session a relay observation names,
// marked with the observation's issuer. Caller holds p.mu.
func (p *Projection) relaySessionLocked(b *broadcastState, o relayscrape.Observation, role string) *sessionState {
	s, ok := b.sessions[o.SessionID]
	if !ok {
		s = &sessionState{
			view:        SessionView{SessionID: o.SessionID, BroadcastKey: o.BroadcastKey, Role: role},
			clientFacts: map[string]float64{},
			relayFacts:  map[string]float64{},
			textFacts:   map[string]string{},
		}
		b.sessions[o.SessionID] = s
	}
	if iss := o.Issuer(); iss != "" {
		s.view.Issuer = iss
		if o.PopName != "" {
			s.view.Pop = o.PopName
		}
	}
	return s
}

func (p *Projection) ObserveRelay(r relayscrape.Round) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	seen := make(map[string]bool, len(r.Observations))

	for _, o := range r.Observations {
		seen[o.BroadcastKey] = true
		b := p.broadcast(o.BroadcastKey, now)
		b.lastSeen = now
		b.lastRelay = now
		b.missedRounds = 0
		// docs/78 D8: a PoP's observations feed the sessions it served and
		// nothing else — never home's per-pod broadcast aggregation.
		issuer := o.Issuer()
		switch o.Kind {
		case "broadcast":
			if o.Broadcast == nil {
				continue
			}
			// A PoP's legs too: counted in the broadcast's legs, and joined
			// only within the relay that holds them.
			b.observeLegsLocked(o, now)
			if issuer != "" {
				if o.SessionID != "" {
					s := p.relaySessionLocked(b, o, "broadcaster")
					s.lastRelay = now
				}
				continue
			}
			pv, ok := b.pods[o.Pod]
			if !ok {
				pv = &podView{pod: o.Pod}
				b.pods[o.Pod] = pv
			} else {
				pv.prev, pv.prevAt, pv.have = pv.cur, pv.at, true
			}
			pv.role, pv.cur, pv.at = o.Role, *o.Broadcast, now
			pv.ingress = append(pv.ingress, ingressPoint{atMs: now.UnixMilli(), b: relayscrape.Broadcast{
				IngressDatagramBytes: o.Broadcast.IngressDatagramBytes, KeyframeBytesIn: o.Broadcast.KeyframeBytesIn,
				FramesRelayed: o.Broadcast.FramesRelayed,
			}})
			if n := len(pv.ingress); n > IngressHistoryRounds {
				pv.ingress = append([]ingressPoint(nil), pv.ingress[n-IngressHistoryRounds:]...)
			}

			// The publisher's session is named on the broadcast record
			// (`publisherSessionId`), not in subscriberDetails — it is the same
			// join as a subscriber's, arriving by a different door. Attaching it
			// here is what lets a broadcaster row read `observed` rather than
			// `unknown`, and what puts a relay-visible publisher that never
			// reported on the page at all instead of dropping it on the floor.
			// Empty for a relay predating R28 or one running with telemetry off,
			// which is a real state and not one to invent a session for.
			if o.SessionID == "" {
				continue
			}
			s, ok := b.sessions[o.SessionID]
			if !ok {
				s = &sessionState{
					view: SessionView{
						SessionID: o.SessionID, BroadcastKey: o.BroadcastKey, Role: "broadcaster",
					},
					clientFacts: map[string]float64{},
					relayFacts:  map[string]float64{},
					textFacts:   map[string]string{},
				}
				b.sessions[o.SessionID] = s
			}
			s.lastRelay = now
		case "subscriber":
			if o.Subscriber == nil || o.SessionID == "" {
				continue
			}
			s, ok := b.sessions[o.SessionID]
			if !ok {
				// The relay sees a subscriber the client side never reported.
				// That is a REAL state (an old client, a blocked endpoint) and
				// must render as `unknown`, never be dropped on the floor.
				s = &sessionState{
					view: SessionView{
						SessionID: o.SessionID, BroadcastKey: o.BroadcastKey, Role: "viewer",
					},
					clientFacts: map[string]float64{},
					relayFacts:  map[string]float64{},
					textFacts:   map[string]string{},
				}
				b.sessions[o.SessionID] = s
			}
			if issuer != "" {
				s.view.Issuer = issuer
				if o.PopName != "" {
					s.view.Pop = o.PopName
				}
			}
			sub := o.Subscriber
			s.lastRelay = now
			// The CURRENT key, cleared too: the token is minted per connection
			// attempt, so a reconnect's primary carries a new key (or none),
			// and the dead attempt's legs are nobody's.
			s.stripeOwner = sub.StripeOwner
			// Gauges are read as they stand; counters become this window's
			// delta, and are ABSENT until there is a window to measure (the
			// alternative — reporting the lifetime total for one scrape — is
			// the very thing this change exists to stop).
			// Rebuilt from this scrape alone, so a fact the scrape no longer
			// supports (a path the relay stopped reporting, a window with
			// nothing sent, a viewer out of deep mode) is gone, not stale.
			s.relayFacts = map[string]float64{
				"queueDepth": float64(sub.QueueDepth),
				"dvrLagMs":   float64(sub.DVRLagMs),
			}
			prev, have := s.prevSub, s.havePrevSub
			setDelta(s.relayFacts, "subscriberDropped", sub.Dropped, prev.Dropped, have)
			setDelta(s.relayFacts, "keyframesDropped", sub.KeyframesDropped, prev.KeyframesDropped, have)
			setDelta(s.relayFacts, "carrierQueueOverflow", sub.CarrierQueueOverflow, prev.CarrierQueueOverflow, have)
			setDelta(s.relayFacts, "carrierRecordsDropped", sub.CarrierRecordsDropped, prev.CarrierRecordsDropped, have)
			setDelta(s.relayFacts, "dvrResyncs", sub.DVRResyncs, prev.DVRResyncs, have)
			if sub.DVR && sub.DVRBufferMs > 0 {
				s.relayFacts["dvrBufferMs"] = float64(sub.DVRBufferMs)
			}
			// R87 (docs/91 §9.3): the connection's own path, as scraped; its
			// loss over this window, like every other live counter.
			if sub.PathSRTTMs > 0 {
				s.relayFacts["pathSrttMs"] = sub.PathSRTTMs
			}
			if sub.PathMinRTTMs > 0 {
				s.relayFacts["pathMinRttMs"] = sub.PathMinRTTMs
			}
			if loss, ok := s.pathLoss(*sub, now); ok {
				s.relayFacts["pathLossRatio"] = loss
			}
			s.prevSub, s.havePrevSub = *sub, true
		}
	}

	// Every pod's answer is in hand now, so the broadcast-level facts can be
	// derived from all of them at once rather than from whichever landed last.
	//
	// A pod that stopped carrying the broadcast (a re-home, a drained edge)
	// must stop counting first, or its last answer's viewers and drops are
	// summed until the broadcast ends. A complete round in which it did not
	// list the broadcast proves it no longer holds it; a pod that did not
	// answer is kept up to the relay staleness bound, as the legs are.
	for key := range seen {
		if b, ok := p.bcasts[key]; ok {
			for pod, pv := range b.pods {
				if (r.Complete && pv.at.Before(now)) || now.Sub(pv.at) > RelayStaleAfter {
					delete(b.pods, pod)
				}
			}
			b.aggregateLocked()
		}
	}

	// Peer medians, for the leg-B contrast. Computed here because it is a
	// cross-session fact no single observation carries.
	// Peers share a relay: a PoP's viewers are each other's peers, home's
	// are home's (docs/78 D8).
	for _, b := range p.bcasts {
		drops := map[string][]float64{}
		for _, s := range b.sessions {
			if v, ok := s.relayFacts["subscriberDropped"]; ok {
				drops[s.view.Issuer] = append(drops[s.view.Issuer], v)
			}
		}
		if len(drops) == 0 {
			continue
		}
		for _, d := range drops {
			sort.Float64s(d)
		}
		for _, s := range b.sessions {
			d := drops[s.view.Issuer]
			if len(d) == 0 {
				continue
			}
			s.relayFacts["peerMedianDropped"] = d[len(d)/2]
			if s.view.Issuer != "" {
				// The broadcast-level facts below are home's relay's; a
				// session a PoP served was not behind it.
				continue
			}
			s.relayFacts["ingressLossRatio"] = b.relayFacts["ingressLossRatio"]
			// The leg-A units a viewer's rules read to tell leg A from leg B,
			// and the stream bitrate its goodput is judged against (R87).
			// streamFramesPerSec bounds the parity in that bitrate.
			for _, k := range []string{"ingressFrameLossRatio", "ingressChunkLossRatio", "streamBitrateBps", "streamFramesPerSec"} {
				if v, ok := b.relayFacts[k]; ok {
					s.relayFacts[k] = v
				} else {
					delete(s.relayFacts, k)
				}
			}
			s.relayFacts["publisherActive"] = b.relayFacts["publisherActive"]
		}
	}

	// A home leg a complete round did not list has ended: every pod answered,
	// and none holds it. A partial round proves nothing about the pods that
	// did not answer, and a PoP's legs arrive through a best-effort side
	// route, so those age out by staleness instead (sweepLocked).
	if r.Complete {
		for _, b := range p.bcasts {
			for id, l := range b.legs {
				if l.issuer == "" && l.lastRelay.Before(now) {
					delete(b.legs, id)
				}
			}
		}
	}

	// A broadcast the relay has stopped listing has ENDED — but only a round
	// in which every pod answered is allowed to say so (see relayscrape.Round).
	if r.Complete {
		for key, b := range p.bcasts {
			if seen[key] || b.lastRelay.IsZero() {
				continue
			}
			b.missedRounds++
			if b.missedRounds >= EndedAfterMissedRounds {
				p.endBroadcastLocked(b, now)
			}
		}
	}
	p.sweepLocked(now)
}

// sweepLocked is the maintenance pass: it ends broadcasts nothing has
// mentioned, evicts sessions neither side has mentioned, and expires the
// history group. Without it every viewer that ever connected stays a row
// forever — a leak, and worse, a dashboard that buries anything actually wrong
// under a wall of dead rows.
//
// It runs from every entry point rather than from a goroutine of its own: the
// projection's lock is already held on each of those paths, and a background
// ticker would be a second reason for this state to move.
func (p *Projection) sweepLocked(now time.Time) {
	if now.Sub(p.lastSweep) < sweepEvery {
		return
	}
	p.lastSweep = now

	for _, b := range p.bcasts {
		for id, s := range b.sessions {
			last := s.lastClient
			if s.lastRelay.After(last) {
				last = s.lastRelay
			}
			if !last.IsZero() && now.Sub(last) > SessionQuietAfter {
				delete(b.sessions, id)
			}
		}
		for id, l := range b.legs {
			if now.Sub(l.lastRelay) > RelayStaleAfter {
				delete(b.legs, id)
			}
		}
		if now.Sub(b.lastSeen) > EndedAfterQuiet {
			p.endBroadcastLocked(b, now)
		}
	}

	keep := p.ended[:0]
	for _, e := range p.ended {
		if now.Sub(e.at) <= EndedRetention {
			keep = append(keep, e)
		}
	}
	p.ended = keep
}

// endBroadcastLocked renders the broadcast one last time, files it under the
// recessed history group with that FINAL verdict, and evicts it. Rendering
// through the same path a live row uses is deliberate: an ended card that
// disagreed with the last live card an operator saw would be worse than no
// card at all.
func (p *Projection) endBroadcastLocked(b *broadcastState, now time.Time) {
	v := p.renderBroadcastLocked(b, now)
	v.Lifecycle = "ended"
	p.appendEndedLocked(v, now)
	delete(p.bcasts, b.key)
}

func (p *Projection) appendEndedLocked(v BroadcastView, at time.Time) {
	v.Lifecycle = "ended"
	// One key, one tombstone. A broadcast key names the CODE, not one session
	// of it, so the same key ends repeatedly — and two ended cards under one
	// key are two claims to be that broadcast's final verdict (and, since the
	// page keys its list by the broadcast key, two React children with the same
	// key). The newest run's verdict is the true one; the older one's history
	// lives in its permanent rollup, which is where history belongs.
	p.dropEndedLocked(v.BroadcastKey)
	p.ended = append([]endedEntry{{view: v, at: at}}, p.ended...)
	if len(p.ended) > MaxRecentEnded {
		p.ended = p.ended[:MaxRecentEnded]
	}
}

// dropEndedLocked forgets a key's stored tombstone. Called both when a newer
// one replaces it and when the key comes back to life, which is the invariant
// the two groups rest on: a broadcast appears in exactly one of them.
func (p *Projection) dropEndedLocked(key string) {
	keep := p.ended[:0]
	for _, e := range p.ended {
		if e.view.BroadcastKey != key {
			keep = append(keep, e)
		}
	}
	p.ended = keep
}

// aggregateLocked derives one broadcast's fact set from every pod carrying it.
//
// Which pod a number comes from is not a detail — it is the difference between
// a fact and a coincidence:
//
//   - The ORIGIN is authoritative for anything measured on the publisher's leg
//     (ingress loss, publisherActive) because only the origin has that leg, and
//     for `viewersGlobal`, which R18 already aggregates there as
//     `ownExternalSubs + Σ edge reports`. Recomputing a second fleet total that
//     could disagree with the one the broadcaster is being shown would be worse
//     than having none.
//   - EGRESS is per pod and therefore additive: each pod sends to its own
//     subscribers and drops its own datagrams.
//   - The AUDIENCE is the sum of each pod's real subscribers. Edge sessions and
//     R30 stripe legs are excluded (relayscrape.IsAudience): both are plumbing,
//     never an audience member, or every hop would manufacture a viewer nobody
//     is and every striped viewer would count five times.
func (b *broadcastState) aggregateLocked() {
	f := map[string]float64{}
	origin := b.originLocked()

	realSubs := 0
	var dropped, bwDropped, keyframesIn sum
	var dropping sum
	for _, pv := range b.pods {
		dropped.add(deltaOf(pv.cur.DatagramsDropped, pv.prev.DatagramsDropped, pv.have))
		bwDropped.add(deltaOf(pv.cur.BandwidthDroppedDatagrams, pv.prev.BandwidthDroppedDatagrams, pv.have))
		keyframesIn.add(deltaOf(pv.cur.KeyframeStreamsIn, pv.prev.KeyframeStreamsIn, pv.have))

		// "Dropping" has to mean "in this window" for the same reason: on a
		// drops-over-stalls relay, "has ever dropped one datagram" converges to
		// true for every subscriber on any long broadcast, so the lifetime form
		// of this discriminator eventually accuses every healthy fleet.
		was := map[string]uint64{}
		for _, sub := range pv.prev.SubscriberDetails {
			// A stripe leg carries no sessionId (it is never sent the
			// telemetry hello), so it would be keyed by its /statusz key and
			// counted as a viewer of its own. Legs are attributed separately
			// (observeLegsLocked) and never counted here.
			if !sub.Audience() {
				continue
			}
			was[subKey(sub)] = sub.Dropped
		}
		n := 0
		for _, sub := range pv.cur.SubscriberDetails {
			if !sub.Audience() {
				continue
			}
			realSubs++
			if before, known := was[subKey(sub)]; known && sub.Dropped > before {
				n++
			}
		}
		dropping.add(float64(n), pv.have)
	}
	set(f, "datagramsDropped", dropped)
	set(f, "bandwidthDroppedDatagrams", bwDropped)
	set(f, "keyframeStreamsIn", keyframesIn)
	set(f, "subscribersDropping", dropping)
	// Gauges: what is true right now, not what accumulated.
	f["subscribersFleetTotal"] = float64(realSubs)
	f["subscribers"] = float64(realSubs)

	if origin != nil {
		f["publisherActive"] = boolToF(origin.cur.PublisherActive)
		f["publisherPopLeg"] = boolToF(origin.cur.PublisherKind == relayscrape.PublisherKindPopLeg)
		f["viewersGlobal"] = float64(origin.cur.ViewersGlobal)
		relayed, relayedOK := deltaOf(origin.cur.FramesRelayed, origin.prev.FramesRelayed, origin.have)
		lost, lostOK := deltaOf(origin.cur.IngressFramesLost, origin.prev.IngressFramesLost, origin.have)
		if relayedOK {
			f["framesRelayed"] = relayed
			// The RATE, which playbook row 10 requires and which nothing
			// produced before (review finding 5): "a publisher is attached but
			// nothing is being relayed" is a question about now, and the
			// scraper has had two consecutive observations in hand all along.
			if secs := origin.at.Sub(origin.prevAt).Seconds(); secs > 0 {
				f["framesRelayedPerSec"] = relayed / secs
			}
		}
		if lostOK {
			f["ingressFramesLost"] = lost
		}
		// A lifetime average keeps a past loss episode firing leg-A long after
		// the link recovered; the ratio is computed over the window too.
		if relayedOK && lostOK {
			if total := relayed + lost; total > 0 {
				f["ingressLossRatio"] = lost / total
			} else {
				f["ingressLossRatio"] = 0
			}
		}
		// docs/75 RU0: the same window in the units that see uplink loss —
		// frames lost or damaged, and chunks. A whole-frame ratio alone read
		// a fifth of all chunks lost as 0.01 % (BUGS.md, 2026-09-27).
		if origin.have {
			frame, frameOK, chunk, chunkOK := origin.cur.IngressLoss().RatiosSince(origin.prev.IngressLoss())
			if frameOK {
				f["ingressFrameLossRatio"] = frame
			}
			if chunkOK {
				f["ingressChunkLossRatio"] = chunk
			}
		}
		// R87 (docs/91 SG3): the stream's ingested bitrate over the origin's
		// recent rounds — the supply a viewer's goodput is judged against —
		// and the frame rate over the SAME rounds, which bounds the parity in
		// it (framesRelayedPerSec above is one scrape's).
		if n := len(origin.ingress); n > 1 {
			first, last := origin.ingress[0], origin.ingress[n-1]
			if bps, fps, ok := relayscrape.StreamRates(first.b, last.b, first.atMs, last.atMs); ok {
				f["streamBitrateBps"] = bps
				f["streamFramesPerSec"] = fps
			}
		}
		b.pod, b.role = origin.pod, origin.role
	}
	b.relayFacts = f
}

// sum accumulates deltas across pods, remembering whether ANY pod had a window
// to measure. If none did, the fact is omitted entirely rather than reported as
// zero: "no measurement yet" and "measured, and nothing happened" are different
// claims, and only the second one is evidence.
type sum struct {
	v  float64
	ok bool
}

func (s *sum) add(v float64, ok bool) {
	if ok {
		s.v += v
		s.ok = true
	}
}

func set(f map[string]float64, name string, s sum) {
	if s.ok {
		f[name] = s.v
	}
}

func setDelta(f map[string]float64, name string, cur, prev uint64, have bool) {
	if v, ok := deltaOf(cur, prev, have); ok {
		f[name] = v
	}
}

// deltaOf is one window's worth of a cumulative counter. A counter that went
// BACKWARDS is a relay restart or a re-created hub, never negative traffic: the
// window is void and the next one measures from the new baseline.
func deltaOf(cur, prev uint64, have bool) (float64, bool) {
	if !have || cur < prev {
		return 0, false
	}
	return float64(cur - prev), true
}

// subKey identifies a subscriber across scrapes. The sessionId is the real
// identity (TM1); the /statusz key is the fallback for the internal sessions
// that are never issued one.
func subKey(s relayscrape.Subscriber) string {
	if s.SessionID != "" {
		return s.SessionID
	}
	return s.Key
}

// originLocked picks the pod whose answer speaks for the broadcast: the origin
// if one is known, otherwise the lowest pod name — deterministic, so a
// single-role fleet (or a scrape that caught only edges mid-rehome) still
// renders the same card twice in a row.
func (b *broadcastState) originLocked() *podView {
	var fallback *podView
	for _, pv := range b.pods {
		if pv.role == "origin" {
			return pv
		}
		if fallback == nil || pv.pod < fallback.pod {
			fallback = pv
		}
	}
	return fallback
}

func (p *Projection) broadcast(key string, now time.Time) *broadcastState {
	b, ok := p.bcasts[key]
	if !ok {
		b = &broadcastState{
			key: key, firstSeen: now, relayFacts: map[string]float64{},
			pods:     map[string]*podView{},
			sessions: map[string]*sessionState{},
			legs:     map[string]*legState{},
		}
		p.bcasts[key] = b
		// A key that is streaming again cannot also be a recently-ended one.
		// Codes come back — a broadcaster resuming past the relay's grace, a
		// native broadcaster reclaiming its ID across a rollout, an auto-resume
		// slower than EndedAfterMissedRounds — and the stale tombstone used to
		// sit beside the live card for the whole retention window, telling an
		// operator that a stream they can act on right now is over.
		p.dropEndedLocked(key)
	}
	return b
}

// EndSession removes a finished session from the live view. Called from the
// writer's finalize path — the ONE place that knows a session is over, and the
// same place that writes its permanent row, so the live view and the artifact
// agree about when it ended.
func (p *Projection) EndSession(broadcastKey, sessionID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if b, ok := p.bcasts[broadcastKey]; ok {
		delete(b.sessions, sessionID)
	}
}

// NoteEnded moves a broadcast into the recessed history group with its stored
// verdict (owner decision, §4.8.1). Served from there rather than
// recomputed — it shows the FINAL verdict, and it costs nothing.
func (p *Projection) NoteEnded(v BroadcastView) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.appendEndedLocked(v, p.now())
}

// Snapshot renders the current fleet, evaluating the SAME rules diagnose()
// uses (§4.8.3). One engine: two disagreeing truths about one stream would be
// worse than no dashboard at all.
func (p *Projection) Snapshot() Snapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := p.now()
	p.sweepLocked(now)
	out := Snapshot{AtMs: now.UnixMilli()}

	for _, b := range p.bcasts {
		out.Live = append(out.Live, p.renderBroadcastLocked(b, now))
	}

	// Severity, NOT recency, sorts the live group: problems float to the top
	// and a healthy fleet is a short quiet list.
	sort.SliceStable(out.Live, func(i, j int) bool {
		a, b := out.Live[i], out.Live[j]
		ar := maxRank(a.Severity, a.WorstViewer)
		br := maxRank(b.Severity, b.WorstViewer)
		if ar != br {
			return ar > br
		}
		return a.BroadcastKey < b.BroadcastKey
	})

	for _, e := range p.ended {
		v := e.view
		v.EndedAgoMs = now.Sub(e.at).Milliseconds()
		out.Ended = append(out.Ended, v)
	}
	return out
}

// foldCallsLocked folds a call session's batch into its rule inputs (R93) and
// refreshes the facts they give, through the accumulator the stored session
// uses too, so the live page and diagnose() agree.
func (s *sessionState) foldCallsLocked(a ingest.Accepted) {
	s.calls.MaxLive = CallLiveSamples
	samples := make([]rollup.Sample, len(a.Samples))
	for i, smp := range a.Samples {
		samples[i] = rollup.Sample{TMs: smp.TMs, Stats: smp.Stats}
	}
	events := make([]rollup.Event, len(a.Events))
	for i, e := range a.Events {
		events[i] = rollup.Event{TMs: e.TMs, Kind: e.Kind, Detail: e.Detail}
	}
	s.calls.Fold(samples, events)
	facts := s.calls.Facts(s.view.Role, s.view.Media)
	for _, k := range rollup.CallFactNames {
		if v, ok := facts[k]; ok {
			s.clientFacts[k] = v
		} else {
			delete(s.clientFacts, k)
		}
	}
}

// factsLocked assembles the broadcast-scope fact set: the relay's broadcast
// facts, plus the one broadcaster fact a broadcast rule reads — its uplink's
// own packet loss, which tells the uplink's loss from the relay intake's
// (docs/75 D8, relay-intake-drops).
func (b *broadcastState) factsLocked() *rules.Facts {
	bf := rules.NewFacts(b.key, "broadcast", "")
	for k, v := range b.relayFacts {
		bf.SetRelay(k, v)
	}
	// The broadcaster heard from most recently, if a restart left two.
	var latest *sessionState
	for _, s := range b.sessions {
		if _, ok := s.clientFacts["uplinkPacketLossRatio"]; ok && s.view.Role == "broadcaster" &&
			(latest == nil || s.lastClient.After(latest.lastClient)) {
			latest = s
		}
	}
	if latest != nil {
		bf.SetClient("uplinkPacketLossRatio", latest.clientFacts["uplinkPacketLossRatio"])
	}
	return bf
}

// renderBroadcastLocked builds one card. Shared by the live group and by the
// end path, so an ended broadcast's stored card is the same computation an
// operator was looking at a second earlier.
func (p *Projection) renderBroadcastLocked(b *broadcastState, now time.Time) BroadcastView {
	bv := BroadcastView{
		BroadcastKey: b.key,
		Pod:          b.pod,
		Role:         b.role,
		UptimeMs:     now.Sub(b.firstSeen).Milliseconds(),
		Metrics:      copyF(b.relayFacts),
	}
	// Lifecycle is carried SEPARATELY from severity: a broadcaster in the R1
	// grace period is `away`, which is not a fault. `ended` is not decided
	// here — absence from a complete scrape round decides it, and this render
	// is what that decision stores.
	if b.relayFacts["publisherActive"] == 1 {
		bv.Lifecycle = "live"
	} else {
		bv.Lifecycle = "away"
	}

	rep := rules.Evaluate(b.factsLocked(), p.rs)
	bv.Severity = rep.Severity()
	bv.Findings = rep.Findings

	legs, nLegs := b.legViewsLocked(now)
	bv.StripeLegs = nLegs

	worst := rules.SeverityOK
	haveViewer := false
	for _, s := range b.sessions {
		sv := p.renderSession(s, now)
		sv.Legs = legs[s]
		bv.Sessions = append(bv.Sessions, sv)
		if sv.Role == "viewer" {
			haveViewer = true
			bv.Viewers++
			if sv.Severity.Rank() > worst.Rank() {
				worst = sv.Severity
			}
		}
	}
	if !haveViewer {
		worst = rules.SeverityUnknown
	}
	bv.WorstViewer = worst
	// The broadcaster is pinned first: it is the same kind of row, but it is
	// the one whose problems explain everyone else's.
	sort.SliceStable(bv.Sessions, func(i, j int) bool {
		a, c := bv.Sessions[i], bv.Sessions[j]
		if (a.Role == "broadcaster") != (c.Role == "broadcaster") {
			return a.Role == "broadcaster"
		}
		if a.Severity.Rank() != c.Severity.Rank() {
			return a.Severity.Rank() > c.Severity.Rank()
		}
		return a.SessionID < c.SessionID
	})
	return bv
}

func (p *Projection) renderSession(s *sessionState, now time.Time) SessionView {
	v := s.view
	// The dip readings are already in clientFacts (folded at batch time), so
	// they ride into Metrics with everything else — the dashboard shows what
	// the verdict was computed from, not only its conclusion.
	v.Metrics = copyF(s.clientFacts)
	v.Config = copyS(s.textFacts)

	v.ClientAgeMs = ageMs(s.lastClient, now)
	v.RelayAgeMs = ageMs(s.lastRelay, now)
	v.ClientState = freshness(s.lastClient, now, ClientStaleAfter)
	v.RelayState = freshness(s.lastRelay, now, RelayStaleAfter)
	if v.RelayState == "reporting" {
		v.RelayState = "observed"
	}

	rep := rules.Evaluate(s.facts(v), p.rs)
	v.Findings = rep.Findings
	v.Verdict = rep.Summary()

	// Hysteresis applies to the RULE-DERIVED severity, which is a judgement
	// over noisy measurements and can flap. It deliberately does NOT apply to
	// the freshness override below: "this client has been silent for 30 s" is
	// a clock reading, not a measurement, and there is no blip to filter out.
	// Delaying it would mean showing a viewer as healthy after it demonstrably
	// stopped reporting — the exact failure the override exists to prevent.
	v.Severity = p.hysteresis(s, rep.Severity(), now)

	// A client that never reported, or that has gone quiet, is NEVER ok — no
	// matter what the rules made of the numbers the relay can still see.
	switch v.ClientState {
	case "unknown":
		v.Severity = rules.SeverityUnknown
	case "stale":
		if v.Severity == rules.SeverityOK {
			v.Severity = rules.SeverityUnknown
		}
	}
	return v
}

// facts assembles one session's fact set. Extracted from renderSession so a
// test can assert what this producer actually emits against the inventory a
// rule is allowed to require (rules.ProducibleFacts) — the guard for a rule
// requiring a signal nobody produces (review finding 5).
func (s *sessionState) facts(v SessionView) *rules.Facts {
	f := rules.NewFacts(v.SessionID, "session", v.Role)
	f.Media = v.Media
	for k, val := range s.clientFacts {
		f.SetClient(k, val)
	}
	for k, val := range s.relayFacts {
		f.SetRelay(k, val)
	}
	for k, val := range s.textFacts {
		f.SetText(k, val)
	}
	return f
}

// hysteresis follows the project's dwell instinct (R4, R27): a state must hold
// for EscalateSamples consecutive evaluations to escalate, and clears only
// after ClearDwell. The asymmetry is deliberate for an ops view — problems
// should appear promptly and must not vanish before the human finishes looking
// at them.
func (p *Projection) hysteresis(s *sessionState, computed rules.Severity, now time.Time) rules.Severity {
	if s.heldSeverity == "" {
		s.heldSeverity = computed
		s.heldSince = now
		s.pendingSeverity = computed
		s.pendingCount = 1
		return computed
	}
	if computed == s.heldSeverity {
		s.pendingSeverity = computed
		s.pendingCount = 0
		s.heldSince = now
		return s.heldSeverity
	}
	if computed != s.pendingSeverity {
		s.pendingSeverity = computed
		s.pendingCount = 1
	} else {
		s.pendingCount++
	}

	worse := computed.Rank() > s.heldSeverity.Rank()
	if worse {
		if s.pendingCount >= EscalateSamples {
			s.heldSeverity = computed
			s.heldSince = now
			s.pendingCount = 0
		}
		return s.heldSeverity
	}
	// Improving: hold the old (worse) state through the dwell.
	if now.Sub(s.heldSince) >= ClearDwell {
		s.heldSeverity = computed
		s.heldSince = now
		s.pendingCount = 0
	}
	return s.heldSeverity
}

func freshness(last, now time.Time, staleAfter time.Duration) string {
	if last.IsZero() {
		return "unknown"
	}
	if now.Sub(last) > staleAfter {
		return "stale"
	}
	return "reporting"
}

func ageMs(last, now time.Time) int64 {
	if last.IsZero() {
		return -1
	}
	return now.Sub(last).Milliseconds()
}

func maxRank(a, b rules.Severity) int {
	if a.Rank() > b.Rank() {
		return a.Rank()
	}
	return b.Rank()
}

func boolToF(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

func copyF(m map[string]float64) map[string]float64 {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]float64, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func copyS(m map[string]string) map[string]string {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// The curated set a live row carries. Deliberately small: the live page is a
// scan surface, and the full firehose is a different question (D10).
var liveNumericFields = []string{
	"receivedFps", "decoderFps", "renderedFps", "decoderQueueDepth",
	"timeSinceLastFrameMs", "timeSinceLastInboundMs", "lastKeyframeAgeMs",
	"capToRenderMs", "liveEdgeDriftMs", "playoutOffsetMs", "arrivalJitterMs",
	"reorderGapResyncs", "keyframeStreamsReceived", "avSkewMs", "viewerCount",
	"audioPacketsReceived",
	// R29 (docs/34 §7.3): parity's own numbers, so a live row can explain a
	// lossy viewer in the moment rather than only after the rollup.
	"parityChunksReceived", "framesRecoveredByParity", "framesDroppedIncomplete",
	// R29 finding 3: the shortfall parityRecoveryFailures could not see.
	"parityInsufficient",
	// R30 (docs/35 §7): the burst-threshold-loss rule's inputs, live.
	"stripeLargeLossPct", "stripeSmallLossPct", "stripeLargeChunks",
	"stripeActive", "stripeNeeded",
	// R21/R87: the deep buffer and its stripe width (docs/91 SG3).
	// Cleared when a sample omits them (liveClearedWhenAbsent). The client's
	// rate pair is not read here: it is derived over the goodput window.
	"dvrBufferMs", "dvrStripeWidth",
	"captureFps", "encoderFps", "sentFps", "encoderQueueDepth",
	"EncoderFps", "SentFps",
	// D17: the target, so the live row can show a shortfall too.
	"targetFps", "targetBitrateBps",
	// Tab visibility: how long this client has been backgrounded in total. A
	// hidden tab stops firing rAF, so renderedFps beside it means nothing
	// without it.
	"documentHiddenMs",
	// R76 (docs/77 D11): what the native broadcaster holds right now. The
	// growth fact is stored-session only: a live window cannot see hours.
	"memFootprintBytes", "memFootprintPeakBytes", "memHeapBytes", "memGpuBytes",
}

// liveClearedWhenAbsent are the live fields whose ABSENCE from the latest
// sample is itself a statement (R87, review round 2): the deep-mode fields
// are omitted outside deep mode, so the last value kept would describe a
// mode the viewer has left. The older fields keep their last value, as they
// always have.
var liveClearedWhenAbsent = map[string]bool{"dvrBufferMs": true, "dvrStripeWidth": true}

var liveTextFields = []string{
	// docs/77 D14: the native broadcaster's uplink, live.
	"uplinkModeRequested", "uplinkMode", "uplinkCongestion",
	"deliveryMode", "playoutMode", "playbackPreset", "renderer", "pipelineContext", "transport",
	"audioState", "autoRung", "Encoder", "Codec",
	// D17: the encoder's committed acceleration and codec. An operator looking
	// at a broadcaster delivering half its target wants to know whether it is
	// encoding in software before they look anywhere else.
	"acceleration", "codec",
}

// pathLossMaxWindow bounds how far back the loss window reaches: a slow
// stream's window grows until it holds enough packets, and a connection that
// went quiet stops reporting the loss it had once this has passed.
const pathLossMaxWindow = 60 * time.Second

type lossPoint struct {
	at  time.Time
	sub relayscrape.Subscriber
}

// pathLoss is the connection's loss over the shortest recent window that
// sent at least relayscrape.PathLossMinPackets: one ~5 s scrape for a stream
// of a few Mbit/s, longer for a slow or near-idle one, and nothing when even
// pathLossMaxWindow did not send enough. A changed relay key, or counters
// that went backwards, are a different connection, so the history starts
// over.
func (s *sessionState) pathLoss(sub relayscrape.Subscriber, now time.Time) (float64, bool) {
	if n := len(s.lossHist); n > 0 {
		last := s.lossHist[n-1].sub
		// A different relay key is a different connection: the session id
		// survives a reconnect, and two pods can report it during a re-home.
		if sub.Key != last.Key || sub.PathPacketsSent < last.PathPacketsSent || sub.PathPacketsLost < last.PathPacketsLost {
			s.lossHist = nil
		}
	}
	for len(s.lossHist) > 0 && now.Sub(s.lossHist[0].at) > pathLossMaxWindow {
		s.lossHist = s.lossHist[1:]
	}
	var loss float64
	var ok bool
	for i := len(s.lossHist) - 1; i >= 0 && !ok; i-- {
		loss, ok = sub.PathLossRatio(s.lossHist[i].sub)
	}
	s.lossHist = append(s.lossHist, lossPoint{at: now, sub: sub})
	return loss, ok
}
