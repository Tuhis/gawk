package hub

import (
	"sync"
	"time"

	"github.com/Tuhis/gawk/gawk-server/wire"
)

// What every carrier writer shares. A carrier is a reliable stream of
// length-prefixed records (docs/24); five drains write one: the resilient
// viewer's per-GOP video carrier, a PoP leg's, a DVR cursor's, and the audio
// lane of a resilient and of a DVR viewer. They differ on purpose in what
// ends a write (a 500 ms deadline, a rotation, nothing) and in how a stream
// is retired, and those policies stay with each drain. The steps below were
// the same in all of them and were written out in each.

// frameCarrierRecord frames one datagram as a carrier record and reports the
// bytes it will put on the wire: the record, plus the prologue when this is
// the record whose lazy open starts the carrier. ok is false only for a
// datagram that cannot be framed, which is unreachable for queued datagrams
// (all ≤ MaxDatagramSize).
func frameCarrierRecord(dgram []byte, scratch *[]byte, needsOpen bool) (framed []byte, n int, ok bool) {
	framed, err := wire.AppendCarrierRecord((*scratch)[:0], dgram)
	if err != nil {
		return nil, 0, false
	}
	*scratch = framed
	n = len(framed)
	if needsOpen {
		n += wire.CarrierPrologueSize
	}
	return framed, n, true
}

// chargeEgress takes n bytes from the pod-wide egress cap for a datagram or
// a carrier record about to be written. Over the cap it reports false and
// counts a bandwidth DATAGRAM drop, so queue_full stays derivable by
// subtraction. Charge only what is about to go out: the bucket is shared,
// so charging an unwritten record throttles somebody else's viewers.
func (s *Subscriber) chargeEgress(n int) bool {
	if s.hub.registry.consumeBandwidth(n) {
		return true
	}
	s.dropped.Add(1)
	s.hub.countBandwidthDrop(n)
	return false
}

// chargeKeyframe is chargeEgress for a keyframe stream, checked before the
// stream opens because a stream cannot be dropped mid-flight. A refusal
// counts its bytes against the shared dropped-bytes counter and its own
// keyframe drop reason, never the datagram drop counter: the reasons must
// not bleed across kinds.
func (s *Subscriber) chargeKeyframe(n int) bool {
	if s.hub.registry.consumeBandwidth(n) {
		return true
	}
	s.kfDroppedBandwidth.Add(1)
	s.hub.countBandwidthDropBytes(n)
	return false
}

// noteCarrierRecord counts one record written to a video carrier: the
// record, its framed bytes, and parity's share of them (docs/75 D11).
func (s *Subscriber) noteCarrierRecord(dgram, framed []byte) {
	s.carrierRecords.Add(1)
	s.egressCarrierBytes.Add(uint64(len(framed)))
	s.noteCarrierParity(dgram, len(framed))
}

// installCarrier opens a fresh video carrier stream and makes it the
// current one, which Close cancels. Open failures feed the same
// consecutive-failure eviction streak as keyframe stream opens: a zombie
// subscriber with exhausted stream credit fails both kinds and is evicted
// with 4001. The caller writes the prologue under its own write policy.
func (s *Subscriber) installCarrier() (KeyframeStream, bool) {
	st, err := s.sender.OpenCarrierStream()
	if err != nil {
		s.noteCarrierOpenFailed()
		return nil, false
	}
	s.noteCarrierOpenSucceeded()

	s.carMu.Lock()
	if s.closed.Load() {
		s.carMu.Unlock()
		st.CancelWrite()
		return nil, false
	}
	s.carCurrent = st
	s.carMu.Unlock()
	s.carrierStreams.Add(1)
	return st, true
}

// --- the audio carrier -----------------------------------------------------
//
// Audio rides a reliable stream of its OWN on every subscriber that gets
// reliable delivery at all — resilient and DVR alike (docs/20). Sharing the
// VIDEO carrier would make audio inherit the deltas' head-of-line blocking
// and the per-GOP tail drop; a separate QUIC stream has neither problem.
//
// There is no rotation: audio has no keyframes, and a resync is just a
// timestamp discontinuity the viewer's jitter buffer handles. The records
// are audio datagrams, which the viewer already routes by type.

// audioCarrier is one audio lane's stream, opened lazily. One goroutine, the
// lane's drain, writes it; Close cancels it from elsewhere so a write parked
// on a congested stream does not hold the subscriber's teardown, which is
// what the mutex is for.
//
// It deliberately does NOT increment carrierStreams ("how many GOPs got a
// carrier?"); its records and bytes still count in carrierRecords and
// egressCarrierBytes.
type audioCarrier struct {
	mu sync.Mutex
	st KeyframeStream
	// cancelled: Close has been here. Nothing is opened or written again.
	cancelled bool
}

// up reports whether the stream is open: when it is not, the next record
// pays for the prologue too (frameCarrierRecord's needsOpen).
func (c *audioCarrier) up() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.st != nil
}

// write opens the carrier if it is not up and writes one framed record onto
// it, under the same per-record deadline the video carrier uses.
//
// A failure cancels the stream and reports false: the caller drops that
// packet and the next one (20 ms later) reopens. Deliberately NOT fed into
// the 4001 eviction streak: a peer that cannot take streams already fails
// the keyframe and video-carrier opens.
func (c *audioCarrier) write(s *Subscriber, framed []byte) bool {
	deadline := time.Now().Add(s.hub.registry.opts.carrierWriteTimeout())
	c.mu.Lock()
	st, cancelled := c.st, c.cancelled
	c.mu.Unlock()
	if cancelled {
		return false
	}
	if st == nil {
		opened, err := s.sender.OpenCarrierStream()
		if err != nil {
			return false
		}
		// Installed before its prologue is written, so Close can cancel
		// that write too.
		c.mu.Lock()
		if c.cancelled {
			c.mu.Unlock()
			opened.CancelWrite()
			return false
		}
		c.st = opened
		c.mu.Unlock()
		st = opened
		_ = st.SetWriteDeadline(deadline)
		if _, err := st.Write(wire.AppendCarrierPrologue(nil)); err != nil {
			c.drop(st)
			return false
		}
		s.egressCarrierBytes.Add(wire.CarrierPrologueSize)
	}
	_ = st.SetWriteDeadline(deadline)
	if _, err := st.Write(framed); err != nil {
		c.drop(st)
		return false
	}
	s.carrierRecords.Add(1)
	s.egressCarrierBytes.Add(uint64(len(framed)))
	return true
}

// drop resets st after a failed write and forgets it, so the next record
// reopens.
func (c *audioCarrier) drop(st KeyframeStream) {
	st.CancelWrite()
	c.mu.Lock()
	if c.st == st {
		c.st = nil
	}
	c.mu.Unlock()
}

// retire gracefully closes the carrier when its drain exits. Same per-record
// budget as a write: this runs on the drain goroutine, so a Close that
// blocks would hold the session's teardown.
func (c *audioCarrier) retire(s *Subscriber) {
	c.mu.Lock()
	st := c.st
	c.st = nil
	c.mu.Unlock()
	if st == nil {
		return
	}
	_ = st.SetWriteDeadline(time.Now().Add(s.hub.registry.opts.carrierWriteTimeout()))
	if err := st.Close(); err != nil {
		st.CancelWrite()
	}
}

// cancel resets the carrier for a closing subscriber: a write in flight
// fails at once, and the lane writes nothing more.
func (c *audioCarrier) cancel() {
	c.mu.Lock()
	st := c.st
	c.st, c.cancelled = nil, true
	c.mu.Unlock()
	if st != nil {
		st.CancelWrite()
	}
}
