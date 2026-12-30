package hub

import (
	"math"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// noteKeyframeOpenFailedLocked advances the consecutive-open-failure streak and
// reports whether this failure is the one that evicts. Requires kfMu: the live
// path maintains the streak under a lock it already holds across the supersede
// decision, so this is the shared definition rather than a second one.
func (s *Subscriber) noteKeyframeOpenFailedLocked() bool {
	s.kfConsecOpenFailed++
	evict := !s.evicting && s.kfConsecOpenFailed >= KeyframeOpenFailEvictThreshold
	if evict {
		s.evicting = true
	}
	return evict
}

// noteKeyframeOpenFailed is the same streak for a caller that holds no lock —
// the DVR drain, which opens its keyframe streams itself.
func (s *Subscriber) noteKeyframeOpenFailed() {
	s.kfMu.Lock()
	evict := s.noteKeyframeOpenFailedLocked()
	s.kfMu.Unlock()
	if evict {
		s.evictOpenFailed()
	}
}

// evictOpenFailed evicts for the keyframe-open streak, off-goroutine: Close
// takes the registry lock and CloseWithError is a network op.
func (s *Subscriber) evictOpenFailed() {
	go s.evict("keyframe stream opens failing persistently",
		"consecutive_open_failures", KeyframeOpenFailEvictThreshold)
}

// noteKeyframeOpenSucceeded clears the streak; only consecutive failures mean
// a peer that cannot take streams at all.
func (s *Subscriber) noteKeyframeOpenSucceeded() {
	s.kfMu.Lock()
	s.kfConsecOpenFailed = 0
	s.kfMu.Unlock()
}

// noteCarrierOpenFailed advances the consecutive carrier-open-failure streak,
// evicting the subscriber when it crosses CarrierOpenFailEvictThreshold.
func (s *Subscriber) noteCarrierOpenFailed() {
	s.kfMu.Lock()
	s.carConsecOpenFailed++
	evict := !s.evicting && s.carConsecOpenFailed >= CarrierOpenFailEvictThreshold
	if evict {
		s.evicting = true
	}
	s.kfMu.Unlock()
	if evict {
		go s.evict("carrier stream opens failing persistently",
			"consecutive_open_failures", CarrierOpenFailEvictThreshold)
	}
}

// noteCarrierOpenSucceeded clears the carrier-open-failure streak.
func (s *Subscriber) noteCarrierOpenSucceeded() {
	s.kfMu.Lock()
	s.carConsecOpenFailed = 0
	s.kfMu.Unlock()
}

func (s *Subscriber) currentCarrier() KeyframeStream {
	s.carMu.Lock()
	defer s.carMu.Unlock()
	return s.carCurrent
}

// openCarrier opens a fresh carrier stream and writes its prologue. Open
// failures feed the same consecutive-failure eviction streak as keyframe
// stream opens: a zombie subscriber with exhausted
// stream credit fails both kinds and is evicted with 4001. At most one open
// is attempted per rotation (openCarrier failing marks the GOP dead), so the
// streak grows at GOP cadence, not record cadence. deadline is the caller's
// per-record budget, shared with the record write that follows; so is the
// prologue's egress-cap charge, which the caller has already taken.
func (s *Subscriber) openCarrier(deadline time.Time) bool {
	if _, ok := s.installCarrier(); !ok {
		return false
	}
	if !s.writeCarrier(wire.AppendCarrierPrologue(nil), deadline) {
		return false
	}
	s.egressCarrierBytes.Add(wire.CarrierPrologueSize)
	return true
}

// writeCarrier writes buf to the current carrier under the caller's deadline.
// A failed or timed-out write leaves a half-written record on the stream —
// unrecoverable framing for a length-prefixed protocol — so the carrier is
// cancelled; the viewer loses the tail of this GOP and resyncs at the keyframe
// it already reliably has.
func (s *Subscriber) writeCarrier(buf []byte, deadline time.Time) bool {
	s.carMu.Lock()
	st := s.carCurrent
	s.carMu.Unlock()
	if st == nil {
		return false // cancelled by Close between records
	}
	_ = st.SetWriteDeadline(deadline)
	if _, err := st.Write(buf); err != nil {
		st.CancelWrite()
		s.carMu.Lock()
		if s.carCurrent == st {
			s.carCurrent = nil
		}
		s.carMu.Unlock()
		return false
	}
	return true
}

// retireCarrier gracefully closes the current carrier (its GOP is over). A
// Close error means the peer reset it or the stream is wedged — cancel.
func (s *Subscriber) retireCarrier() {
	s.carMu.Lock()
	st := s.carCurrent
	s.carCurrent = nil
	s.carMu.Unlock()
	if st == nil {
		return
	}
	// Same per-record budget as a write: retiring runs on the drain goroutine
	// too, so a Close that blocks stalls the next GOP's records.
	_ = st.SetWriteDeadline(time.Now().Add(s.hub.registry.opts.carrierWriteTimeout()))
	if err := st.Close(); err != nil {
		st.CancelWrite()
	}
}

// sendKeyframe delivers one keyframe (the full StreamFrame message bytes) to
// this subscriber over a fresh unidirectional stream, superseding any stale
// in-flight one. seq orders sends: a lower seq than the last accepted is a
// stale prime and is skipped. The write itself runs on a separate goroutine so
// a stall never blocks the fan-out loop or the publisher.
func (s *Subscriber) sendKeyframe(msg []byte, seq uint64) {
	if s.closed.Load() {
		return
	}
	// The reliable keyframe counts against the global egress budget
	// (chargeKeyframe says how a refusal is counted).
	if !s.chargeKeyframe(len(msg)) {
		return
	}

	s.kfMu.Lock()
	if s.closed.Load() || seq < s.kfLastSeq {
		s.kfMu.Unlock()
		s.kfDroppedSuperseded.Add(1)
		return
	}
	s.kfLastSeq = seq
	if id, ok := keyframeID(msg); ok {
		s.kfNewestID = id
	}
	handedAt := time.Now()
	if s.legCarrier {
		// The leg writer's rotation also abandons a write blocked on the
		// old carrier and records the keyframe for its stale check (F10).
		s.legNoteKeyframe(msg)
	} else if s.reliable {
		// Per-GOP carrier rotation: the keyframe
		// that starts a GOP also rotates this subscriber's carrier. The drain
		// goroutine picks the new value up before its next record. Keyed on
		// accepted keyframes only (a superseded stale prime doesn't rotate)
		// and deliberately best-effort: a delta racing the keyframe may land
		// on the predecessor carrier — the viewer's reorder buffer sorts by
		// frameId regardless.
		s.carRotations.Add(1)
	}
	if s.kfCurrent != nil {
		// Supersede the stale in-flight keyframe; its writer goroutine's Write
		// returns an error and accounts the drop.
		s.kfCurrent.CancelWrite()
		s.kfCurrent = nil
	}
	stream, err := s.sender.OpenKeyframeStream()
	if err != nil {
		// Track the failure streak under kfMu. The evict itself runs
		// off-goroutine: Close takes the registry lock and CloseWithError is
		// a network op, neither belongs under kfMu.
		evict := s.noteKeyframeOpenFailedLocked()
		s.kfMu.Unlock()
		s.kfDroppedOpenFailed.Add(1)
		// Before the evict: the notice is a datagram, and it must leave
		// while the session still exists.
		s.noteKeyframeOutcome(handedAt, false)
		if evict {
			s.evictOpenFailed()
		}
		return
	}
	s.kfConsecOpenFailed = 0
	s.kfCurrent = stream
	s.kfWriters.Add(1)
	s.kfMu.Unlock()

	go s.writeKeyframe(stream, msg, handedAt)
}

func (s *Subscriber) writeKeyframe(stream KeyframeStream, msg []byte, handedAt time.Time) {
	defer s.kfWriters.Done()

	_ = stream.SetWriteDeadline(time.Now().Add(s.hub.registry.opts.KeyframeWriteTimeout))
	n, err := stream.Write(msg)
	// Whatever else this write was (delivered, slow, superseded), whether it
	// moved a byte is what tells a wedged session from a congested one.
	s.noteKeyframeOutcome(handedAt, n > 0)
	if err == nil {
		err = stream.Close()
	}

	// If kfCurrent no longer points at this stream, someone (a newer keyframe
	// or Close) cancelled it under kfMu — that classifies a failed write as
	// "superseded" rather than "slow". Checked under the same lock that does
	// the superseding, so the classification can't race the cause.
	//
	// The consecutive-slow streak is maintained under the same lock so it
	// cannot interleave with the supersede that decides whether this write
	// counts as a stall. A superseded write leaves the streak untouched; only
	// a genuine stall increments it, and any delivered keyframe clears it.
	s.kfMu.Lock()
	superseded := s.kfCurrent != stream
	if !superseded {
		s.kfCurrent = nil
	}
	evict := false
	switch {
	case err == nil:
		s.kfConsecSlow = 0
	case !superseded:
		s.kfConsecSlow++
		// A PoP leg crosses a WAN, where a congested line stalls keyframes
		// for a while: logged and counted, never evicted (docs/76 item 18).
		// The PoP redials a leg that is really dead.
		evict = !s.leg && !s.evicting && s.kfConsecSlow >= KeyframeSlowEvictThreshold
		if evict {
			s.evicting = true
		}
	}
	legSlow := s.leg && err != nil && !superseded && s.kfConsecSlow == KeyframeSlowEvictThreshold
	s.kfMu.Unlock()
	if legSlow {
		s.hub.log.Warn("PoP leg keyframe stream writes stalling persistently (not evicted)",
			"subscriber", s.statsKey, "consecutive_slow_keyframes", KeyframeSlowEvictThreshold)
	}

	if err != nil {
		stream.CancelWrite()
		if superseded {
			s.kfDroppedSuperseded.Add(1)
		} else {
			// Deadline exceeded (stalled flow control) or a write/close error
			// to this peer — either way, this subscriber couldn't take it.
			s.kfDroppedSlow.Add(1)
		}
		// Off-goroutine for the same reason as the open-failure path: Close
		// takes the registry lock and CloseWithError is a network op.
		if evict {
			go s.evict("keyframe stream writes stalling persistently",
				"consecutive_slow_keyframes", KeyframeSlowEvictThreshold)
		}
		return
	}
	s.keyframesSent.Add(1)
	s.egressKeyframeBytes.Add(uint64(len(msg)))
}

// keyframeID returns a StreamFrame message's frameID.
func keyframeID(msg []byte) (uint32, bool) {
	hdr, err := wire.ParseStreamFrameHeader(msg)
	if err != nil {
		return 0, false
	}
	return hdr.FrameID, true
}

// noteKeyframeOutcome feeds one keyframe hand-off into the undeliverable-video
// tracker (docs/24 finding 19) and sends the VideoUndeliverable notice it triggers,
// if any. moved is whether the hand-off put any byte on the wire: a failed
// open or a write that returned having moved nothing is the zero-byte case.
//
// Bytes, not completion, because completion is the wrong question twice
// over. A thin link that cannot finish a keyframe inside one GOP is
// congested, not wedged, and a reconnect would not help it. And quic-go's
// Write returns once all but one packet's worth is queued, so a small write
// "succeeds" on a stream that cannot send at all — which is also why carrier
// records are not an input here (docs/24 finding 19, D2).
//
// Called without kfMu held. Evaluated only at hand-off outcomes, so a static
// screen (no keyframes, no outcomes) can never produce a notice.
func (s *Subscriber) noteKeyframeOutcome(handedAt time.Time, moved bool) {
	// A viewer's own session only: an edge or PoP leg is judged by the pod
	// serving its viewers, and a stripe leg carries no keyframes.
	if s.internal || s.stripeLeg {
		return
	}
	s.kfMu.Lock()
	if moved {
		s.undelivered = 0
		s.undeliveredSince = time.Time{}
		s.episodeNotices = 0
		s.kfMu.Unlock()
		return
	}
	if s.closed.Load() {
		// Close cancels the in-flight write; that is not the viewer's link.
		s.kfMu.Unlock()
		return
	}
	s.undelivered++
	if s.undelivered == 1 {
		s.undeliveredSince = handedAt
	}
	now := time.Now()
	stalled := now.Sub(s.undeliveredSince)
	if s.undelivered < UndeliverableMinKeyframes || stalled < s.hub.registry.opts.UndeliverableAfter ||
		s.episodeNotices >= UndeliverableMaxNotices ||
		(!s.undeliverableNoticeAt.IsZero() && now.Sub(s.undeliverableNoticeAt) < UndeliverableNoticeInterval) {
		s.kfMu.Unlock()
		return
	}
	firstOfEpisode := s.episodeNotices == 0
	s.episodeNotices++
	s.undeliverableNoticeAt = now
	streak := s.undelivered
	msg := wire.AppendVideoUndeliverable(nil, wire.VideoUndeliverable{
		KeyframeID: s.kfNewestID,
		StalledMs:  uint32(min(stalled.Milliseconds(), math.MaxUint32)),
	})
	s.kfMu.Unlock()

	if firstOfEpisode {
		s.hub.log.Warn("subscriber's keyframes are moving no bytes; telling the viewer its video is undeliverable",
			"subscriber", s.statsKey, "stalled_ms", stalled.Milliseconds(), "consecutive_keyframes", streak)
	}
	s.undeliverableNotices.Add(1)
	// A datagram, always — the one path a stream-path wedge leaves open. Never
	// the queue: a reliable subscriber's drain would put it on a carrier.
	s.sendSidebandDatagram(msg)
}
