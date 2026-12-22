// Package hub implements the relay's pub/sub core: a registry of broadcast
// sessions, where each broadcast has a publisher fanning encoded video out to a
// small set of subscribers.
//
// The hub is a byte forwarder on two channels (docs/12):
//   - Delta frames travel as datagrams, forwarded verbatim; every subscriber
//     owns a bounded queue drained by its own goroutine, and a full queue drops
//     the datagram for that subscriber so a slow peer never blocks others.
//   - Keyframes travel as reliable unidirectional streams. Ingest reads each
//     one into a bounded buffer (which doubles as the cached keyframe), then
//     fan-out writes it to one uni stream per subscriber on a per-subscriber
//     goroutine with a write deadline. A stalled subscriber is cancelled and
//     recovers at the next keyframe; ingest never touches a subscriber stream.
package hub

import (
	"crypto/rand"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/broadcastid"
	"github.com/Tuhis/gawk/gawk-server/internal/clientinfo"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Sentinel errors. Check with errors.Is.
var (
	// ErrPublisherActive is returned by StartPublish while another publisher
	// holds the slot.
	ErrPublisherActive = errors.New("hub: a publisher is already active")
	// ErrFull is returned by Subscribe when MaxSubscribers is reached.
	ErrFull = errors.New("hub: subscriber limit reached")
	// ErrNotFound is returned when the requested broadcast ID does not exist.
	ErrNotFound = errors.New("hub: broadcast not found")
	// ErrMaxBroadcasts is returned by StartPublish when MaxBroadcasts limit is reached.
	ErrMaxBroadcasts = errors.New("hub: max concurrent broadcasts reached")
	// ErrTotalSubscribers is returned by Subscribe when MaxTotalSubscribers limit is reached.
	ErrTotalSubscribers = errors.New("hub: total subscriber limit reached")
)

// KeyframeOpenFailEvictThreshold is the number of *consecutive* keyframe
// stream-open failures after which a subscriber is evicted with
// wire.CloseCodeSubscriberUnresponsive. Persistent open failure means the
// peer's uni-stream credit is exhausted (docs/14): it never recovers, and
// without eviction /statusz counts a ghost viewer forever. 10 misses ≈ 5 s at
// the default GOP; the code is non-terminal, so a live client just
// reconnects. A constant, not a knob: this is leak cleanup.
const KeyframeOpenFailEvictThreshold = 10

// KeyframeSlowEvictThreshold is the same rule for opens that *succeed* while
// every write stalls out: streams are flow-controlled but datagrams are not,
// so a wedged stream path keeps taking deltas while no keyframe can land, and
// the viewer freezes on "awaiting keyframe" with no signal to either end.
const KeyframeSlowEvictThreshold = 10

// CarrierOpenFailEvictThreshold evicts a reliable subscriber whose carrier
// stream keeps failing to open. It needs its own streak: the keyframe opens
// first and the carrier lazily, so under scarce stream credit the carrier
// loses, and a shared streak zeroed by each keyframe open would leave the
// viewer at keyframe-only playback (2 fps) forever. A failed carrier *write*
// is not counted: dropping a stalled GOP's tail is the mode working.
const CarrierOpenFailEvictThreshold = 10

// CarrierWriteTimeout bounds how long ONE record write to a reliable carrier
// may block on flow control before the carrier is abandoned (docs/24). Not
// KeyframeWriteTimeout: a carrier record is written by the drain goroutine
// that owns the subscriber's entire delta path, so this deadline is the
// freeze every delta behind it inherits. One GOP (500 ms) is the natural
// bound — the next keyframe rotates the carrier anyway.
const CarrierWriteTimeout = 500 * time.Millisecond

// UndeliverableVideoAfter is how long a subscriber's keyframe hand-offs may
// keep moving zero bytes before the relay tells the viewer, on a datagram,
// that it holds video the session will not take (wire.TypeVideoUndeliverable,
// docs/24 finding 19). Below the eviction streaks (≈5 s) and DefaultDVRProgressTimeout
// (6 s) on purpose: the notice must reach the viewer while the session still
// exists, because WebKit may never report the close that follows an eviction.
// A constant, not a knob — the same reasoning as the eviction thresholds.
const UndeliverableVideoAfter = 3 * time.Second

// UndeliverableMinKeyframes is how many consecutive zero-byte hand-offs the
// span must contain: one failed write is a moment, not a verdict.
const UndeliverableMinKeyframes = 2

// UndeliverableNoticeInterval rate-limits the notice per subscriber. The
// condition is re-evaluated at every failed hand-off (GOP cadence), so this is
// what bounds a short-GOP broadcast to one notice a second.
const UndeliverableNoticeInterval = time.Second

// UndeliverableMaxNotices caps one episode (until a hand-off moves a byte).
// A current viewer acts on the second notice; the third covers one lost
// datagram. The cap exists for viewers that predate the notice: they drop it
// as a bad datagram but count it as inbound, and in resilient mode — where the
// count keepalive rides the wedged carrier — an endless notice would hold off
// the dead-session watchdog that is their only way out.
const UndeliverableMaxNotices = 3

// AudioSidebandQueueDepth bounds the reliable subscriber's audio lane: ~1.3 s
// of 50/s Opus packets, enough to absorb a scheduling hiccup and one
// CarrierWriteTimeout. Deliberately not QueueDepth, which is sized for video
// chunks and would let audio queue 20 s deep.
const AudioSidebandQueueDepth = 64

// DefaultDVRWindow and DefaultDVRMaxBytes bound the DVR ring (docs/26). The
// window is how long a stall the mode can hide and must exceed the viewer's
// playout buffer, which must strictly exceed the stall it covers. The byte cap
// is what protects the pod: 3 s of a 50 Mbps broadcaster is 18 MB.
const (
	DefaultDVRWindow   = 3 * time.Second
	DefaultDVRMaxBytes = 24 << 20
)

// MinDVRBufferMs is the smallest viewer buffer worth serving from a ring.
// Below it every replayed record would arrive late, so the subscriber is
// *downgraded* to plain carrier delivery — a query param must never reject a
// session.
const MinDVRBufferMs = 1000

// DefaultDVRProgressTimeout is how long a DVR subscriber may write nothing at
// all before the relay calls it unreachable (docs/26). Lag is this mode's
// point, so health is progress. The timer runs only while the ring holds data
// the cursor cannot get out (dvrNoteIdle), and 6 s of nothing against a 3 s
// ring has already lost every frame in it; a longer value only prolongs a
// wedged viewer's freeze. Matches the viewer's MEDIA_STALL_MS so the two
// backstops fire together.
const DefaultDVRProgressTimeout = 6 * time.Second

// DefaultDVRMaxCatchup is how much faster than live a recovering DVR
// subscriber may send. Covering a stall S with buffer B needs B/(B−S) times
// the bitrate, so 4x carries a 2 s stall on a 2.67 s buffer while still
// bounding a herd recovering from one shared network event. Negative
// disables the ceiling.
const DefaultDVRMaxCatchup = 4.0

// Conn is the connection interface required by subscribers.
// *webtransport.Session is wrapped in an adapter by the transport layer to
// satisfy this.
type Conn interface {
	// SendDatagram delivers one delta datagram (unreliable, may be dropped).
	SendDatagram(payload []byte) error
	// OpenKeyframeStream opens a fresh server-initiated unidirectional stream
	// to this subscriber for one keyframe (reliable).
	OpenKeyframeStream() (KeyframeStream, error)
	// OpenCarrierStream opens a fresh server-initiated unidirectional stream
	// used as a reliable delta carrier (docs/24). A distinct method only to
	// keep the two stream kinds visible in fakes and stats.
	OpenCarrierStream() (KeyframeStream, error)
	CloseWithError(code uint32, reason string) error
}

// SessionCloser is the slice of a publisher's session the hub needs to depose
// it when a newer publisher session takes over the broadcast (docs/06),
// bound after the session upgrade via Publisher.BindConn.
type SessionCloser interface {
	CloseWithError(code uint32, reason string) error
}

// KeyframeStream is the minimal write side of a unidirectional stream the hub
// uses to deliver one keyframe, or to carry a resilient subscriber's delta
// records.
type KeyframeStream interface {
	SetWriteDeadline(t time.Time) error
	Write(p []byte) (int, error)
	Close() error
	// CancelWrite aborts the stream with a reset (used to supersede a stale
	// in-flight keyframe or abandon a stalled subscriber).
	CancelWrite()
}

// Registry owns the map of active broadcasts and cumulative statistics.
type Registry struct {
	log  *slog.Logger
	opts Options

	mu   sync.Mutex
	hubs map[string]*broadcastHub

	// folded holds the counters of everything whose owner is gone: expired
	// broadcasts, and subscribers that closed after their hub did
	// (counters.go). The three ingress tallies are folded per leg.
	folded             hubCounters
	totalIngress       ingressTally
	totalEdgeIngress   ingressTally
	totalPopLegIngress ingressTally

	limiter *bandwidthLimiter

	// statsKey keys ObfuscateID so /statusz broadcast keys can't be
	// brute-forced back to joinable IDs (see Options.StatsKey).
	statsKey []byte
}

// primes is what a hub replays to a late joiner. All of it belongs to one
// publisher session and is dropped together, by resetting the struct: a cache
// added here needs no reset of its own.
type primes struct {
	// cachedKeyframe holds the full StreamFrame message of the last complete
	// keyframe, replayed verbatim to prime late joiners; immutable once set.
	cachedKeyframe          []byte
	cachedKeyframeID        uint32
	cachedKeyframeHasConfig bool

	// cachedClockMapping holds the latest ClockMapping datagram verbatim
	// (docs/15): relayed live, replayed to prime late joiners, and
	// invalidated on a new publisher session (a new clock timeline).
	cachedClockMapping []byte

	// cachedAudioConfig holds the latest AudioConfig datagram, with the
	// ClockMapping lifecycle (docs/20). The broadcaster re-sends it at 1 Hz,
	// so a cleared cache heals within a second.
	cachedAudioConfig []byte

	// cachedViewerCount holds the latest global ViewerCount datagram verbatim,
	// with the ClockMapping lifecycle (docs/23). On an origin the count pump
	// produces it; on an edge it arrives from upstream and is forwarded
	// verbatim (counts are pod-independent, no per-hop rewrite).
	cachedViewerCount []byte
}

// broadcastHub is the per-broadcast session unit.
type broadcastHub struct {
	registry *Registry
	id       string
	log      *slog.Logger

	publisherActive bool
	// publisherSessionID is the telemetry handle of the session currently
	// holding the publisher slot. Cleared alongside publisherActive so a
	// graced broadcast never attributes observations to an ended session.
	publisherSessionID string
	// publisherKind is "" for a broadcaster or PublisherKindPopLeg (docs/77
	// D16). Changed only through setPublisherKindLocked, so ingress-loss
	// counts never cross legs.
	publisherKind string
	// publisherEpoch identifies the publisher session whatever telemetry is
	// set to (docs/71 §9.1): minted on every claim, KEPT after the publisher
	// leaves (the admin row of a graced broadcast still names its last
	// session). R40's screening keys windows, sample numbering and the flag
	// lifecycle on it; the telemetry handle above is empty with telemetry
	// off, so it cannot serve.
	publisherEpoch string
	// publisher is the handle currently holding the slot (nil when inactive).
	// TakeOverPublish needs it to depose the incumbent.
	publisher  *Publisher
	generation uint64
	graceTimer *time.Timer
	graceStart time.Time
	// stalledSince is set by the stall sweep at onset (so it is logged once)
	// and cleared when a datagram returns. stalledReported is what
	// OnPublisherStalled was last told; a reclaim resets stalledSince but not
	// this, so a recovery by reclaim is still reported.
	stalledSince    time.Time
	stalledReported bool
	// edge marks a hub as derived state (docs/22): its "publisher" is this
	// pod's upstream pull from the origin, it is exempt from MaxBroadcasts,
	// and the Lease, not grace, is its liveness truth. Flipped only through
	// setRoleLocked so ingress-loss counts never cross legs.
	edge bool
	// popFed marks an origin hub whose publisher is a PoP's uplink leg, or was
	// until the grace it is in: unlike publisherKind it outlives the session,
	// and only a broadcaster's claim clears it (countsAsBroadcast).
	popFed bool

	subs map[*Subscriber]struct{}

	primes
	// keyframeSeq is a per-hub monotonic counter (never reset, even across
	// publisher restarts) so a late prime can't supersede a newer keyframe.
	keyframeSeq uint64

	// startedAt is when this hub was registered — the BROADCAST's age (it
	// survives grace and reclaims) for GET /internal/admin/broadcasts
	// (docs/42 §4.5). Never exposed on /statusz.
	startedAt time.Time

	// Usage labels and lifetime (docs/61). client is the publisher's
	// self-description; codec and codedHeight are probed from the media and
	// reset per session. publisherLeftAt is the last publisher disconnect.
	client          clientinfo.Info
	codec           string
	avccConfig      bool
	codedHeight     int
	publisherLeftAt time.Time
	peakViewers     uint32

	// dvr is this broadcast's DVR window, nil until a DVR subscriber joins
	// and shared by every one of them.
	dvr *DVRRing
	// dvrAudio is the same window for the audio lane, allocated beside it.
	dvrAudio *DVRAudioRing
	// Count-pump emit tracking (origin hubs only): the last count pushed and
	// when, making emits change-driven with a keepalive re-send.
	lastViewerCount        uint32
	lastViewerCountEmitAt  time.Time
	viewerCountEverEmitted bool

	// This broadcast's counters: its own traffic, plus what its closed
	// subscribers folded in; live subscribers are summed per snapshot.
	hubCounters
	// Ingress-loss window: cumulative counters live here — not on the
	// window — so a publisher-restart window reset can't lose them.
	ingress     ingressWindow
	ingressLoss ingressTally

	// R89 (camera.go): the room this broadcast is a camera of ("" = a
	// stream), set at creation and never changed; the publisher ingest cap
	// of a camera's origin hub, and the bytes it refused.
	cameraRoom            string
	ingestCap             *bandwidthLimiter
	ingestCapDroppedBytes uint64
}

// NewRegistry builds a Registry. Zero-valued Options fields get defaults.
func NewRegistry(log *slog.Logger, opts Options) *Registry {
	if opts.MaxSubscribers <= 0 {
		opts.MaxSubscribers = 15
	}
	if opts.DVRMaxCatchup == 0 {
		opts.DVRMaxCatchup = DefaultDVRMaxCatchup
	}
	if opts.DVRProgressTimeout <= 0 {
		opts.DVRProgressTimeout = DefaultDVRProgressTimeout
	}
	if opts.UndeliverableAfter <= 0 {
		opts.UndeliverableAfter = UndeliverableVideoAfter
	}
	if opts.StripeLegLease <= 0 {
		opts.StripeLegLease = DefaultStripeLegLease
	}
	if opts.DVR.Window <= 0 {
		opts.DVR.Window = DefaultDVRWindow
	}
	if opts.DVR.MaxBytes <= 0 {
		opts.DVR.MaxBytes = DefaultDVRMaxBytes
	}
	if opts.QueueDepth <= 0 {
		// ~1024 delta chunks ≈ 2.6 s of 1080p video (~13 chunks per frame).
		// Sized for a reliable subscriber, whose carrier write can park on
		// flow control; at ~0.65 s the queue shed under ordinary stalls. Near
		// inert for datagram subscribers, whose drain never blocks, and their
		// drop-newest policy means depth cannot turn into replayed staleness.
		opts.QueueDepth = 1024
	}
	if opts.BroadcastGrace <= 0 {
		opts.BroadcastGrace = 5 * time.Minute
	}
	if opts.MaxBroadcasts <= 0 {
		opts.MaxBroadcasts = 5
	}
	if opts.MaxTotalSubscribers <= 0 {
		opts.MaxTotalSubscribers = 50
	}
	if opts.MaxKeyframeBytes <= 0 {
		opts.MaxKeyframeBytes = wire.MaxKeyframeBytes
	}
	if opts.KeyframeWriteTimeout <= 0 {
		opts.KeyframeWriteTimeout = time.Second
	}
	var limiter *bandwidthLimiter
	if opts.MaxBandwidthBytes > 0 {
		limiter = newBandwidthLimiter(float64(opts.MaxBandwidthBytes))
	}
	statsKey := opts.StatsKey
	if len(statsKey) != 32 {
		statsKey = make([]byte, 32)
		if _, err := rand.Read(statsKey); err != nil {
			panic("hub: crypto/rand unavailable: " + err.Error())
		}
	}
	return &Registry{
		log:      log,
		opts:     opts,
		hubs:     make(map[string]*broadcastHub),
		limiter:  limiter,
		statsKey: statsKey,
	}
}

// InvalidatePrimes clears the cached primes NOW, when an edge's upstream
// session ends, so a viewer joining before the re-attach is never served
// origin A's prime alongside origin B's deltas. keyframeSeq is not reset.
func (r *Registry) InvalidatePrimes(id string) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b, exists := r.hubs[normID]
	if !exists {
		return
	}
	b.endReplaySessionLocked()
}

// CloseInternalSubscribers closes every downstream edge session of a
// broadcast with the given code (4003 on demote — the edge clients
// re-resolve the lease and re-attach at the new origin). Local
// viewers are untouched: nobody chases viewers across pods.
func (r *Registry) CloseInternalSubscribers(id string, code uint32, reason string) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return
	}
	r.mu.Lock()
	b, exists := r.hubs[normID]
	if !exists {
		r.mu.Unlock()
		return
	}
	var internal []*Subscriber
	for s := range b.subs {
		if s.internal {
			internal = append(internal, s)
		}
	}
	r.mu.Unlock()

	for _, s := range internal {
		_ = s.sender.CloseWithError(code, reason)
		s.Close()
	}
}

// ExternalSubscribers reports the local (non-internal) session count for a
// broadcast — the edge linger signal. Stripe legs COUNT here on purpose: an
// edge serving only another pod's legs is still serving media and must not
// linger out (docs/35 §5.8).
func (r *Registry) ExternalSubscribers(id string) int {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b, exists := r.hubs[normID]
	if !exists {
		return 0
	}
	return b.externalSubsLocked()
}

// ViewerSubscribers reports the local WATCHING-HUMAN count for a broadcast —
// the number an edge reports upstream. Unlike ExternalSubscribers it
// excludes stripe legs: a leg keeps an edge alive but must never inflate the
// audience number.
func (r *Registry) ViewerSubscribers(id string) int {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b, exists := r.hubs[normID]
	if !exists {
		return 0
	}
	return b.externalHumansLocked()
}

// idReserved is the mint-time room-code check (see Options.IDReserved).
func (r *Registry) idReserved(id string) bool {
	return r.opts.IDReserved != nil && r.opts.IDReserved(id)
}

// BroadcastState is the one-lock read a room needs about an attachment
// (docs/44 §4.7): known at all, publisher live (vs. away within the grace),
// and the fleet-global viewer count G — on an origin the aggregate
// globalViewersLocked computes, on an edge the G its origin last sent down
// (a pod-local count would show only the viewers sharing the home pod).
// Three separate calls would race each other across a grace expiry.
func (r *Registry) BroadcastState(id string) (live bool, viewers int, known bool) {
	normID, err := broadcastid.Normalize(id)
	if err != nil {
		return false, 0, false
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b, exists := r.hubs[normID]
	if !exists {
		return false, 0, false
	}
	if b.edge {
		return b.publisherActive, b.edgeGlobalViewersLocked(), true
	}
	return b.publisherActive && !b.stalledLocked(time.Now()), int(b.globalViewersLocked()), true
}

// IngressBytes is the media a broadcast's publisher has sent so far: its
// datagram bytes plus its keyframe stream bytes, the two counters /statusz
// reports as ingressDatagramBytes and keyframeBytesIn. ok is false for an
// unknown ID. It exists so a caller that samples a rate (the PoP uplink's
// admission budget, twice a second) reads two counters and not a whole
// Stats snapshot, which walks every broadcast and subscriber under the lock
// every relayed datagram takes.
func (r *Registry) IngressBytes(id string) (n uint64, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	b, ok := r.hubs[id]
	if !ok {
		return 0, false
	}
	return b.ingressDatagramBytes + b.keyframeBytesIn, true
}

// newHubLocked creates and registers an empty hub. Caller holds r.mu.
func (r *Registry) newHubLocked(id string) *broadcastHub {
	b := &broadcastHub{
		registry:  r,
		id:        id,
		log:       r.log.With("broadcast_id", id),
		subs:      make(map[*Subscriber]struct{}),
		startedAt: time.Now(),
	}
	r.hubs[id] = b
	return b
}

// UplinkCarriersEnabled reports Options.UplinkCarriers, which the metrics
// collector reads to keep the uplink series off a relay with the feature off.
func (r *Registry) UplinkCarriersEnabled() bool { return r.opts.UplinkCarriers }

func (b *broadcastHub) fanOutLocked(dgram []byte) {
	b.datagramsRelayed++
	// The DVR ring is fed ONCE per broadcast, not per subscriber (docs/26).
	// Only media is retained: control traffic is live-edge by nature and goes
	// straight out through the sideband, so a DVR subscriber's keepalive is
	// never delayed by the depth of its video cursor. Parity is media: the
	// ring keeps every symbol beside the chunks it protects, and each cursor
	// replays its own prefix (docs/75 D11).
	if b.dvr != nil && isCarrierMediaDatagram(dgram) {
		b.dvr.AppendRecord(dgram, time.Now())
	}
	if b.dvrAudio != nil && isAudioDatagram(dgram) {
		b.dvrAudio.Append(dgram, time.Now())
	}
	// Stripe routing (docs/35) is computed lazily, only when a
	// stripe-involved subscriber is present, so a fleet with no striping pays
	// nothing beyond two field reads per subscriber.
	var (
		stripeOrd        uint32
		stripeIsDelta    bool
		stripeClassified bool
		stripeNow        int64
	)
	classify := func() {
		if stripeClassified {
			return
		}
		stripeOrd, stripeIsDelta = deltaOrdinal(dgram)
		stripeNow = time.Now().UnixNano()
		stripeClassified = true
	}
	// Parity is served as a per-subscriber PREFIX of the producer's symbols;
	// the relay computes nothing, one comparison per subscriber (docs/34).
	if idx := parityIndexIfParity(dgram); idx >= 0 {
		for s := range b.subs {
			if s.dvrStripeLeg() {
				continue
			}
			// An EDGE session is exempt: the prefix belongs at the pod that
			// SERVES the viewer. The origin cannot know an edge's subscribers'
			// k, and clamping here would silently strip parity from every
			// viewer behind the cascade.
			if s.internal || idx < s.parityK {
				// A leg forwards only its share of the prefix, a striped
				// primary none; only the primary's withheld symbols count
				// as suppressed (a leg's are routing).
				if s.dvr == nil && (s.stripeLeg || s.stripeUntil.Load() != 0) {
					classify()
					if stripeIsDelta && !s.wantsDeltaLocked(stripeOrd, stripeNow) {
						if !s.stripeLeg {
							b.stripeSuppressedDatagrams++
						}
						continue
					}
				}
				s.enqueueLocked(dgram)
				b.parityDatagramsForwarded++
			} else {
				b.paritySuppressed++
			}
		}
		return
	}
	for s := range b.subs {
		if s.dvrStripeLeg() {
			continue
		}
		// A leg receives only its share of delta datagrams and nothing else;
		// a striped primary skips deltas but keeps everything else. A striped
		// DVR primary takes the plain path: its media comes from the ring, and
		// enqueueLocked already keeps it out of the queue.
		if s.dvr == nil && (s.stripeLeg || s.stripeUntil.Load() != 0) {
			classify()
			if s.stripeLeg && !stripeIsDelta {
				continue
			}
			if stripeIsDelta && !s.wantsDeltaLocked(stripeOrd, stripeNow) {
				if !s.stripeLeg {
					b.stripeSuppressedDatagrams++
				}
				continue
			}
		}
		s.enqueueLocked(dgram)
	}
}

// parityIndexIfParity returns the symbol index when dgram is a parity chunk,
// else -1, so fanOutLocked's hot path pays a single type peek.
func parityIndexIfParity(dgram []byte) int {
	if !isParityDatagram(dgram) {
		return -1
	}
	return parityIndexOf(dgram)
}
