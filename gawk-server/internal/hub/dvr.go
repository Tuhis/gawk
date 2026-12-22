package hub

// The per-broadcast DVR ring (docs/26).
//
// A viewer's playout buffer is made of delay, not of pre-fetched data, so
// during a stall it needs exactly the frames captured during that stall. This
// ring keeps them, so a stalled write costs delay rather than data.
//
// Shape, and why:
//
//   - ONE ring per broadcast, N cursors. The bytes are identical for every
//     subscriber; copying them per subscriber would multiply memory by the
//     audience.
//   - Entries are whole GOPs, not loose datagrams. A cursor must be able to
//     *start*, and the only decodable start is a keyframe. It also lines up
//     with the carrier's per-GOP rotation, so replaying a GOP is
//     byte-identical on the wire to serving it live.
//   - Bounded by duration AND bytes, whichever binds first. The byte cap is
//     what keeps a 50 Mbps broadcaster from taking the pod down.
//
// Concurrency: one appender (the fan-out, under registry.mu) and N readers
// (the drains). Its own RWMutex, not registry.mu, so a drain reading history
// never contends with fan-out.

import (
	"context"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// DVROptions bounds one ring. Both bounds are enforced; whichever binds first
// evicts.
type DVROptions struct {
	// Window is how much wall-clock history to retain.
	Window time.Duration
	// MaxBytes caps the retained payload (keyframes + records), excluding
	// per-entry overhead.
	MaxBytes int
}

// dvrGop is one GOP's retained bytes: the keyframe message as it would be
// written to a keyframe stream, then the delta records — video chunks and their
// parity symbols (docs/75 D11) — in fan-out order.
type dvrGop struct {
	seq      int64
	at       time.Time
	keyframe []byte
	records  []dvrRecord
	bytes    int
	// kfID is the frameID in the keyframe's StreamFrame header, the GOP's
	// identity on every pod (docs/91 D2); kfIDOK is false when the keyframe
	// did not parse.
	kfID   uint32
	kfIDOK bool
}

// dvrRecord is one retained delta record and when it reached the ring.
type dvrRecord struct {
	at   time.Time
	data []byte
}

// DVRCursor is one subscriber's position. Values are immutable; every advance
// returns a new cursor, which keeps the drain's bookkeeping free of aliasing
// bugs and makes the whole thing safe to read under an RLock.
type DVRCursor struct {
	gopSeq int64
	// recordIdx is the index of the NEXT record to send. -1 means "the
	// keyframe has not been sent yet", which is where every cursor starts and
	// where a resync lands.
	recordIdx int
}

// AtFirstRecord moves past the keyframe to this GOP's first delta record.
func (c DVRCursor) AtFirstRecord() DVRCursor {
	if c.recordIdx < 0 {
		c.recordIdx = 0
	}
	return c
}

// Next advances one record within the current GOP.
func (c DVRCursor) Next() DVRCursor {
	c.recordIdx++
	return c
}

// GopSeq is the GOP this cursor is in — the /statusz and metrics identity.
func (c DVRCursor) GopSeq() int64 { return c.gopSeq }

// DVRRing is a bounded window of one broadcast, read by cursor.
type DVRRing struct {
	opts DVROptions

	mu      sync.RWMutex
	gops    []*dvrGop
	nextSeq int64
	// sessionSeq is the first GOP the current publisher session can own; see
	// EndSession.
	sessionSeq int64
	bytes      int
	// Closed and replaced on every append (dvrView.wake).
	wake chan struct{}
}

// NewDVRRing returns an empty ring bounded by opts.
func NewDVRRing(opts DVROptions) *DVRRing {
	return &DVRRing{opts: opts, wake: make(chan struct{})}
}

// wakeLocked releases everyone waiting and arms the next wait. Caller holds
// the write lock.
func (r *DVRRing) wakeLocked() {
	close(r.wake)
	r.wake = make(chan struct{})
}

// AppendKeyframe starts a new GOP; the previous one can no longer grow. msg is the
// full StreamFrame message bytes, exactly as they would go on a keyframe
// stream — copied, because the ring outlives the caller's buffer by seconds.
func (r *DVRRing) AppendKeyframe(msg []byte, at time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	g := &dvrGop{
		seq:      r.nextSeq,
		at:       at,
		keyframe: append([]byte(nil), msg...),
		bytes:    len(msg),
	}
	if hdr, err := wire.ParseStreamFrameHeader(msg); err == nil {
		g.kfID, g.kfIDOK = hdr.FrameID, true
	}
	r.nextSeq++
	r.gops = append(r.gops, g)
	r.bytes += g.bytes
	r.evictLocked(at)
	r.wakeLocked()
}

// AppendRecord adds one delta record to the current GOP. Records arriving
// before any keyframe are dropped: they are undecodable for every possible
// cursor, so retaining them would only cost memory.
func (r *DVRRing) AppendRecord(rec []byte, at time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.gops)
	if n == 0 {
		return
	}
	g := r.gops[n-1]
	g.records = append(g.records, dvrRecord{at: at, data: append([]byte(nil), rec...)})
	g.bytes += len(rec)
	r.bytes += len(rec)
	r.evictLocked(at)
	r.wakeLocked()
}

// Purge drops everything the ring holds and wakes every waiter, so a cursor
// already in it finds nothing left to replay. Sequence numbers keep counting.
func (r *DVRRing) Purge() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.gops = nil
	r.bytes = 0
	r.wakeLocked()
}

// EndSession marks the publisher session boundary: every GOP retained so far
// belongs to a session that is over, and no later joiner starts on one. The
// GOPs stay, because a viewer already on the ring may not have been sent all
// of them yet.
func (r *DVRRing) EndSession() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.sessionSeq = r.nextSeq
}

// NewCursor returns where a joining subscriber starts: the newest GOP's
// keyframe, or the next GOP to arrive when the current publisher session has
// sent none.
func (r *DVRRing) NewCursor() DVRCursor {
	r.mu.RLock()
	defer r.mu.RUnlock()
	c := r.newestCursorLocked()
	c.gopSeq = max(c.gopSeq, r.sessionSeq)
	return c
}

func (r *DVRRing) newestCursorLocked() DVRCursor {
	if len(r.gops) == 0 {
		return DVRCursor{gopSeq: r.nextSeq, recordIdx: -1}
	}
	return DVRCursor{gopSeq: r.gops[len(r.gops)-1].seq, recordIdx: -1}
}

// dvrState is what the ring holds for a cursor.
type dvrState uint8

const (
	// dvrPending: the cursor's GOP has not arrived yet (or the ring was
	// purged under it).
	dvrPending dvrState = iota
	// dvrEvicted: the cursor's GOP has left the ring; it fell off the tail.
	dvrEvicted
	// dvrKeyframe: data is the GOP's keyframe, which the cursor still owes.
	dvrKeyframe
	// dvrRecordReady: data is the record at the cursor.
	dvrRecordReady
	// dvrGopDone: every record of a GOP that can no longer grow has been
	// read; next is the GOP after it.
	dvrGopDone
	// dvrLiveEdge: every record so far has been read, and the GOP is still
	// growing.
	dvrLiveEdge
)

// dvrView is everything a drain decides on, read from the ring in one step so
// that its parts always describe the same moment.
type dvrView struct {
	state dvrState
	// data is the ring's own slice and must not be modified; at is when it
	// arrived.
	data []byte
	at   time.Time

	// The cursor's GOP, zero when it is pending or evicted, and how far its
	// start is behind the newest GOP's.
	gop   dvrGopIdentity
	lagMs int64

	// next is the keyframe of the GOP after the cursor's, when hasNext.
	next    DVRCursor
	hasNext bool
	// newest is where a resync lands: the newest GOP's keyframe, whichever
	// publisher session it is from. newestAt is its arrival, zero on an empty
	// ring.
	newest   DVRCursor
	newestAt time.Time

	liveBps int
	// wake is closed by the first append after this view, so waiting on it
	// misses nothing.
	wake <-chan struct{}
}

// dvrGopIdentity is a GOP's arrival time and its keyframe's frameID, what a
// striped connection needs to decide whether the GOP is its own
// (dvrServesGop).
type dvrGopIdentity struct {
	at     time.Time
	kfID   uint32
	kfIDOK bool
}

// Read returns what the ring holds for a cursor right now.
func (r *DVRRing) Read(c DVRCursor) dvrView {
	r.mu.RLock()
	defer r.mu.RUnlock()
	v := dvrView{wake: r.wake, newest: r.newestCursorLocked(), liveBps: r.liveRateLocked()}
	if len(r.gops) == 0 {
		return v
	}
	newest := r.gops[len(r.gops)-1]
	v.newestAt = newest.at
	// Sequence numbers in the ring are contiguous.
	i := c.gopSeq - r.gops[0].seq
	if i < 0 {
		v.state = dvrEvicted
		return v
	}
	if i >= int64(len(r.gops)) {
		return v
	}
	g := r.gops[i]
	v.gop = dvrGopIdentity{at: g.at, kfID: g.kfID, kfIDOK: g.kfIDOK}
	v.lagMs = newest.at.Sub(g.at).Milliseconds()
	if g != newest {
		v.next, v.hasNext = DVRCursor{gopSeq: g.seq + 1, recordIdx: -1}, true
	}
	switch {
	case c.recordIdx < 0:
		v.state, v.data, v.at = dvrKeyframe, g.keyframe, g.at
	case c.recordIdx < len(g.records):
		rec := g.records[c.recordIdx]
		v.state, v.data, v.at = dvrRecordReady, rec.data, rec.at
	case v.hasNext:
		v.state = dvrGopDone
	default:
		v.state = dvrLiveEdge
	}
	return v
}

// NewestGopSeq is the newest GOP's sequence, or one below the next one when
// the ring is empty, so every GOP still to arrive is newer.
func (r *DVRRing) NewestGopSeq() int64 {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if len(r.gops) == 0 {
		return r.nextSeq - 1
	}
	return r.gops[len(r.gops)-1].seq
}

// Bytes is the retained payload size, for the byte cap and /statusz.
func (r *DVRRing) Bytes() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.bytes
}

// LiveRateBps estimates the broadcast's current bitrate from what the ring
// itself holds — bytes over the span they cover. Returns 0 when the span is
// too short to estimate, which the pacer treats as "do not throttle".
func (r *DVRRing) LiveRateBps() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.liveRateLocked()
}

func (r *DVRRing) liveRateLocked() int {
	if len(r.gops) < 2 {
		return 0
	}
	span := r.gops[len(r.gops)-1].at.Sub(r.gops[0].at)
	if span < dvrMinRateSpan {
		return 0
	}
	return int(float64(r.bytes) / span.Seconds())
}

// Gops is the retained GOP count, for /statusz.
func (r *DVRRing) Gops() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.gops)
}

// evictLocked enforces both bounds. The newest GOP is never evicted, however
// large it is: dropping it would leave the ring with no decodable entry point
// at all, which is worse than briefly exceeding the cap.
func (r *DVRRing) evictLocked(now time.Time) {
	// A GOP leaves only once all of it is older than the window, which is
	// when its successor started more than a window ago. Measuring from its
	// own start dropped a GOP whose first frame was due but whose rest a
	// viewer's buffer still covered, so a cursor fell off the tail up to a GOP
	// before the lag check would have resynced it (docs/91 §11.3). The ring
	// therefore holds the window plus at most one GOP.
	for len(r.gops) > 1 && now.Sub(r.gops[1].at) > r.opts.Window {
		r.dropOldestLocked()
	}
	for len(r.gops) > 1 && r.opts.MaxBytes > 0 && r.bytes > r.opts.MaxBytes {
		r.dropOldestLocked()
	}
}

func (r *DVRRing) dropOldestLocked() {
	r.bytes -= r.gops[0].bytes
	r.gops[0] = nil // let the bytes go before the slice header does
	r.gops = r.gops[1:]
}

// --- the cursor drain ------------------------------------------------------

// dvrRetryFloor keeps the drain from spinning on failures that return
// instantly (egress cap, refused stream open). A parked write already costs a
// full carrierWriteTimeout and needs no floor of its own.
const dvrRetryFloor = 20 * time.Millisecond

// dvrMinRateSpan is how much history the ring needs before its bitrate
// estimate is worth acting on. Below it the estimate swings with GOP size and
// the catch-up ceiling would throttle on noise.
const dvrMinRateSpan = 500 * time.Millisecond

// drainDVR replaces drainReliable on a DVR subscriber: it reads the ring at
// this subscriber's own cursor instead of a per-subscriber queue. Each GOP is
// served exactly as the live path serves one — keyframe on its own stream,
// then length-prefixed records on a carrier — so the viewer needs no concept
// of replay.
func (s *Subscriber) drainDVR() {
	defer s.retireCarrier()
	var scratch []byte
	s.dvrProgressAt.Store(time.Now().UnixMilli())
	// A drain wakes a parked loop once; after that the ring's wake does.
	drain := (<-chan struct{})(s.dvrDrainSig)
	for {
		if s.closed.Load() {
			return
		}
		if s.StripeDraining() {
			drain = nil
		}
		// Health in this mode is progress, not position: a cursor legitimately
		// sits seconds behind live, so the only honest question is whether it
		// is still moving. The shared keyframe/carrier eviction streaks key on
		// lag and would evict exactly the viewers this mode exists for.
		if s.dvrStalled() {
			s.evictOnce()
			return
		}
		v := s.dvr.Read(s.dvrCursor)
		behind := s.dvrFellBehind(v)

		// A draining leg past its point owes nothing more; checked before
		// any keyframe, so it never serves a GOP newer than the point. One
		// that falls behind ends its drain there instead of resyncing: the
		// backlog it abandons was a superseded leg's, not the viewer's
		// frame loss, so it must not count as a resync.
		if s.dvrDrainDone() || (s.StripeDraining() && behind) {
			s.finishDrain()
			return
		}
		if behind {
			s.dvrResync(v)
			continue
		}

		// Set by a state that must wait: for the next append, and with retry
		// also for dvrRetryFloor, when what is missing is not data. idle says
		// the wait is not a failure to deliver (dvrNoteIdle), noted after the
		// wait and not before: the wait itself is the idle time, and an away
		// broadcaster's can be minutes.
		var retry, idle bool
		switch v.state {
		case dvrPending:
			// A joiner on an away broadcast sits here for as long as the
			// broadcaster is gone.
			idle = true
		case dvrKeyframe:
			s.dvrNoteCursor(v.gop)
			if !s.dvrServesGop(v.gop) {
				// Another connection of this viewer's stripe serves this GOP
				// (docs/91 D3). A skip is idleness, not a stall: a connection
				// whose residue had no GOP for a while must not be evicted for
				// it. Except while the connection's last write failed: then a
				// skip proves nothing about reachability, and counting it would
				// let a dead connection that keeps resyncing onto other
				// connections' GOPs dodge DVRProgressTimeout forever.
				idle = !s.dvrFailing
				if v.hasNext {
					s.dvrCursor = v.next
					if idle {
						s.dvrNoteIdle()
					}
					continue
				}
				s.dvrNoteVideoLive()
				break
			}
			s.dvrNoteVideoAt(v.at)
			if s.dvrSendKeyframe(v) {
				continue
			}
			// The data is here and only the pacer's tokens are missing, which
			// no append announces: without the retry a silent broadcaster
			// leaves the backlog unsent until its return finds this viewer
			// "stalled" and evicts it.
			retry = true
		case dvrRecordReady:
			s.dvrNoteVideoAt(v.at)
			// The ring holds every parity symbol the producer emitted; this
			// cursor is served its own prefix, as the live fan-out serves a
			// queue (docs/75 D11).
			if idx := parityIndexIfParity(v.data); idx >= s.parityK {
				s.dvrCursor = s.dvrCursor.Next()
				continue
			}
			if s.dvrWriteRecord(v, &scratch) {
				continue
			}
			// The write did not land. Do NOT skip the GOP: waiting is the
			// point of the ring, and the checks at the top of this loop bound
			// the wait. writeCarrier already cancelled the dead stream, so the
			// next attempt opens a fresh one.
			retry = true
		case dvrGopDone:
			s.retireCarrier()
			s.dvrCursor = v.next
			continue
		case dvrLiveEdge:
			s.dvrNoteVideoLive()
			idle = true
		}

		var retryAfter <-chan time.Time
		if retry {
			retryAfter = time.After(dvrRetryFloor)
		}
		select {
		case <-v.wake:
		case <-drain:
		case <-retryAfter:
		case <-s.dvrStop:
			return
		}
		if idle {
			s.dvrNoteIdle()
		}
	}
}

// drainControlSideband delivers a DVR subscriber's non-video datagrams —
// ClockMapping, the ViewerCount keepalive, DecoderConfig — over the
// unreliable path, immediately. They must never queue behind the video cursor:
// the keepalive is what a viewer's dead-session watchdog reads as proof its
// session is alive, and a DVR cursor is *designed* to sit seconds behind.
func (s *Subscriber) drainControlSideband() {
	for dgram := range s.queue {
		s.sendSidebandDatagram(dgram)
	}
}

// dvrFellBehind reports the two ways a cursor stops being worth serving: the
// ring evicted its GOP, or it has fallen further behind than the viewer's
// declared buffer, so everything it would replay is already past due there.
func (s *Subscriber) dvrFellBehind(v dvrView) bool {
	if v.state == dvrEvicted {
		return true
	}
	s.dvrLagMs.Store(v.lagMs)
	return s.dvrBufferMs > 0 && v.lagMs > int64(s.dvrBufferMs)
}

// dvrResync jumps the cursor to the newest keyframe — the mode's only frame
// loss, and the one signal operators should watch.
func (s *Subscriber) dvrResync(v dvrView) {
	// Debug, not Info: a viewer on a short link resyncs every few seconds,
	// and fleet-wide that is noise; the counters carry the rate. What only a
	// log can say is which connection of a striped viewer fell behind, and
	// why (docs/91 §11).
	if s.hub.log.Enabled(context.Background(), slog.LevelDebug) {
		s.hub.log.Debug("dvr resync",
			"subscriber", s.statsKey,
			"stripe_leg", s.stripeLeg, "stripe_member", int(s.stripeMember),
			"off_tail", v.state == dvrEvicted, "lag_ms", s.dvrResyncLagMs(v.newestAt),
			"buffer_ms", s.dvrBufferMs, "gop_seq", s.dvrCursor.GopSeq())
	}
	s.retireCarrier()
	s.dvrCursor = v.newest
	s.dvrResyncs.Add(1)
}

// dvrResyncLagMs is the cursor's lag behind the newest GOP right now. It
// reads the cursor's published GOP time, because a cursor that fell off the
// tail has no GOP left in the ring to measure from.
func (s *Subscriber) dvrResyncLagMs(newest time.Time) int64 {
	at := s.dvrCursorAtMs.Load()
	if at == 0 || newest.IsZero() {
		return 0
	}
	return newest.UnixMilli() - at
}

// dvrNoteVideoAt publishes the arrival time of the video the drain is about to
// send, which the audio drain is held to (docs/26 Decision 8b). dvrCursor
// itself is owned by the video drain goroutine and must never be read from
// another. Per record and not per GOP: measured from the GOP's start, a
// caught-up viewer's audio past the skew budget waited for the next keyframe.
func (s *Subscriber) dvrNoteVideoAt(at time.Time) { s.dvrVideoAt.Store(at.UnixNano()) }

// dvrNoteVideoLive publishes that no video is waiting, so none holds audio
// back: on a static screen no frame comes for as long as nothing moves.
func (s *Subscriber) dvrNoteVideoLive() { s.dvrVideoAt.Store(math.MaxInt64) }

// dvrNoteCursor publishes the cursor's GOP as atomics, for /statusz and the
// resync log.
func (s *Subscriber) dvrNoteCursor(gop dvrGopIdentity) {
	s.dvrGopSeq.Store(s.dvrCursor.GopSeq())
	s.dvrCursorAtMs.Store(gop.at.UnixMilli())
}

// dvrSendKeyframe writes the cursor's keyframe on its own stream, reusing the
// live path's accounting. Returns false when the catch-up ceiling holds it
// back (the caller retries) — a failed *write* still advances, because the
// GOP's records are useless without it and blocking here would wedge the
// cursor.
func (s *Subscriber) dvrSendKeyframe(v dvrView) bool {
	msg := v.data
	// The ceiling covers keyframes too: they are the largest single thing a
	// recovering cursor sends, so exempting them would leave the biggest
	// bursts unbounded. Not-yet is a wait, not a drop — the caller retries.
	if !s.dvrPace.allow(len(msg), s.dvrPaceBps(v.liveBps)) {
		return false
	}
	if !s.chargeKeyframe(len(msg)) {
		s.dvrCursor = s.dvrCursor.AtFirstRecord()
		return true
	}
	// The undeliverable-video tracker names the newest keyframe handed off;
	// for this subscriber that is the cursor's, however far behind live.
	if kid, ok := keyframeID(msg); ok {
		s.kfMu.Lock()
		s.kfNewestID = kid
		s.kfMu.Unlock()
	}
	handedAt := time.Now()
	st, err := s.sender.OpenKeyframeStream()
	if err != nil {
		// Same streak as the live path (sendKeyframe): a peer that refuses
		// KeyframeOpenFailEvictThreshold consecutive keyframe streams has
		// exhausted its stream credit and is a zombie, whatever its mode.
		// drainDVR opens its own streams, so it must feed the streak itself.
		s.noteKeyframeOutcome(handedAt, false)
		s.noteKeyframeOpenFailed()
		s.kfDroppedOpenFailed.Add(1)
		s.dvrFailing = true
		s.dvrCursor = s.dvrCursor.AtFirstRecord()
		return true
	}
	s.noteKeyframeOpenSucceeded()
	_ = st.SetWriteDeadline(time.Now().Add(s.hub.registry.opts.KeyframeWriteTimeout))
	n, err := st.Write(msg)
	s.noteKeyframeOutcome(handedAt, n > 0)
	if err != nil {
		st.CancelWrite()
		s.kfDroppedSlow.Add(1)
		s.dvrFailing = true
	} else if err := st.Close(); err != nil {
		st.CancelWrite()
		s.kfDroppedSlow.Add(1)
		s.dvrFailing = true
	} else {
		s.keyframesSent.Add(1)
		s.egressKeyframeBytes.Add(uint64(len(msg)))
		s.dvrNoteProgress()
		s.dvrFailing = false
	}
	s.dvrCursor = s.dvrCursor.AtFirstRecord()
	return true
}

// dvrWriteRecord frames and writes one record, opening this GOP's carrier
// lazily. Returns false when the carrier could not take it.
func (s *Subscriber) dvrWriteRecord(v dvrView, scratch *[]byte) bool {
	rec := v.data
	needsOpen := s.currentCarrier() == nil
	framed, n, ok := frameCarrierRecord(rec, scratch, needsOpen)
	if !ok {
		s.carrierRecordsDropped.Add(1)
		s.dvrCursor = s.dvrCursor.Next()
		return true
	}
	// Catch-up ceiling (see dvrPacer). Checked before the global cap so a
	// throttled record is a retry rather than a charged drop.
	if !s.dvrPace.allow(n, s.dvrPaceBps(v.liveBps)) {
		return false
	}
	if !s.chargeEgress(n) {
		return false
	}
	deadline := time.Now().Add(s.hub.registry.opts.carrierWriteTimeout())
	if needsOpen && !s.openCarrier(deadline) {
		s.dvrFailing = true
		return false
	}
	if !s.writeCarrier(framed, deadline) {
		s.dvrFailing = true
		return false
	}
	s.noteCarrierRecord(rec, framed)
	s.dvrCursor = s.dvrCursor.Next()
	s.dvrNoteProgress()
	s.dvrFailing = false
	return true
}

// dvrStalled reports that nothing at all has been written for this subscriber
// in DVRProgressTimeout — unreachable, however healthy its lag looks.
func (s *Subscriber) dvrStalled() bool {
	last := s.dvrProgressAt.Load()
	if last == 0 {
		return false
	}
	return time.Since(time.UnixMilli(last)) > s.hub.registry.opts.DVRProgressTimeout
}

// dvrNoteProgress records that bytes actually reached this subscriber.
func (s *Subscriber) dvrNoteProgress() {
	s.dvrProgressAt.Store(time.Now().UnixMilli())
}

// dvrNoteIdle records that the drain had nothing to send, so dvrStalled
// measures unreachability rather than idleness. Without it the stall check,
// re-evaluated only when an append wakes the parked drain, would fire on an
// away broadcaster's return and evict every Deep-buffer viewer the moment the
// broadcast resumes. Deliberately not called on the retry-after-failure path:
// a write that could not land is exactly what the timer exists to catch.
func (s *Subscriber) dvrNoteIdle() {
	s.dvrProgressAt.Store(time.Now().UnixMilli())
}

// evictOnce closes an unreachable subscriber with the non-terminal 4001, at
// most once — the same latch and the same code the keyframe streaks use, so a
// live client that was merely congested reconnects and continues.
func (s *Subscriber) evictOnce() {
	s.kfMu.Lock()
	first := !s.evicting
	s.evicting = true
	s.kfMu.Unlock()
	if first {
		go s.evict("nothing written to a deep-buffer viewer",
			"progress_timeout", s.hub.registry.opts.DVRProgressTimeout)
	}
}

// DVRResyncs is how many times this subscriber fell off the ring's tail.
func (s *Subscriber) DVRResyncs() uint64 { return s.dvrResyncs.Load() }

// DVRLagMs is how far behind the live edge this subscriber's cursor sits.
func (s *Subscriber) DVRLagMs() int64 { return s.dvrLagMs.Load() }

// --- negotiation -----------------------------------------------------------

// NegotiateDelivery turns the subscribe query into a delivery mode and an
// accepted buffer. raw is the `buffer` parameter exactly as it arrived;
// window is the relay's configured ring depth.
//
// A query parameter must never reject a session: it is a hint from a client
// that may be older, newer, or simply wrong, so every unusable value degrades
// to a working subscriber.
func NegotiateDelivery(reliable bool, raw string, window time.Duration) (wire.DeliveryMode, int) {
	if !reliable {
		// `buffer` without `delivery=reliable` is meaningless, and must not
		// silently upgrade a datagram viewer into a mode it never asked for.
		return wire.DeliveryDatagrams, 0
	}
	ms, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || ms <= 0 {
		// Absent, malformed, negative, zero, or wider than an int: plain
		// carrier delivery.
		return wire.DeliveryReliable, 0
	}
	if ms < MinDVRBufferMs {
		// Honest downgrade: below this every replayed record would arrive past
		// its due time at the viewer, so a ring would only add latency.
		return wire.DeliveryReliable, 0
	}
	if window <= 0 {
		// Must match newHub, which defaults a zero window to DefaultDVRWindow
		// when it builds the ring; otherwise the grant clamps to 0 ms while the
		// broadcast holds a full ring.
		window = DefaultDVRWindow
	}
	if max := int(window / time.Millisecond); ms > max {
		ms = max
	}
	if ms < MinDVRBufferMs {
		// The clamp can land below the floor when the operator's window is
		// itself tiny. Granting DVR with a sub-minimum buffer is incoherent:
		// the viewer deepens its playout to a depth the relay never holds.
		return wire.DeliveryReliable, 0
	}
	return wire.DeliveryDVR, ms
}
