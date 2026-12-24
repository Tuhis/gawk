package hub

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"sync/atomic"
	"time"

	"github.com/Tuhis/gawk/gawk-server/internal/clientinfo"
	"github.com/Tuhis/gawk/gawk-server/internal/mediaprobe"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// Publisher is the active publisher session's handle.
type Publisher struct {
	hub    *broadcastHub
	closed bool
	// generation is the hub generation this session claimed. A Stop ends the
	// broadcast only while the hub is still on it, so a deposed or late
	// session never ends its successor (docs/79 D3). Immutable.
	generation uint64
	// conn is the session close handle bound after the upgrade (BindConn);
	// nil until then. Guarded by the registry lock, like closed.
	conn SessionCloser
	// send pushes a relay-originated datagram (the viewer count) to this
	// publisher. Nil until BindSend, cleared on Close. Guarded by the
	// registry lock, like conn.
	send func([]byte)
	// lastSeen is the stall clock: when this session last delivered ANY
	// datagram or keyframe stream (unix nanos; the claim time until then).
	// Atomic because the transport stamps it for every datagram outside r.mu.
	// Per Publisher, so a deposed session never freshens its successor.
	lastSeen atomic.Int64
	// uplinkCarriersOpen counts this session's open uplink carriers (R73),
	// bounded by MaxUplinkCarriers. Guarded by the registry lock.
	uplinkCarriersOpen int
}

// NoteSeen stamps the stall clock. The transport calls it for every datagram,
// including TimeSync, which never reaches HandleDatagram.
func (p *Publisher) NoteSeen() { p.lastSeen.Store(time.Now().UnixNano()) }

func (p *Publisher) lastSeenTime() time.Time { return time.Unix(0, p.lastSeen.Load()) }

// BindConn attaches the publisher's session close handle so a later
// TakeOverPublish can depose this session. It reports false when the
// publisher was already deposed before this bind; the caller must then end
// its session.
func (p *Publisher) BindConn(c SessionCloser) bool {
	r := p.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return false
	}
	p.conn = c
	return true
}

// SetTelemetrySession records the telemetry session handle this publisher
// session was told in its TelemetryHello (docs/33). A no-op with an empty id
// or on a closed or deposed publisher, which must never relabel the live one.
func (p *Publisher) SetTelemetrySession(sessionID string) {
	if sessionID == "" {
		return
	}
	r := p.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed || p.hub.publisher != p {
		return
	}
	p.hub.publisherSessionID = sessionID
}

// PublisherKindPopLeg marks a publisher that is a PoP's uplink leg (docs/76)
// rather than a broadcaster (docs/77 D16).
const PublisherKindPopLeg = "pop-leg"

// SetKind records what this publisher is: PublisherKindPopLeg for a PoP's
// uplink leg, "" for a broadcaster (the default). The ingress tally so far is
// folded into the leg it was measured on. A no-op on a closed or deposed
// publisher.
func (p *Publisher) SetKind(kind string) {
	r := p.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed || p.hub.publisher != p {
		return
	}
	r.setPublisherKindLocked(p.hub, kind)
}

// BindSend attaches the relay→publisher datagram sender for the count pump.
// It must be goroutine-safe (quic-go's SendDatagram is): the pump calls it
// concurrently with the read loop's TimeSync replies. A no-op on a closed or
// deposed publisher.
func (p *Publisher) BindSend(send func([]byte)) {
	r := p.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	p.send = send
}

// HandleDatagram processes and relays one publisher delta datagram. Keyframes
// arrive via IngestKeyframeStream, so a keyframe-flagged VideoChunk here is
// forwarded verbatim but not cached.
func (p *Publisher) HandleDatagram(dgram []byte) {
	p.NoteSeen()
	b := p.hub
	// A camera's ingest cap (R89, docs/93 D8): over it, the datagram is
	// dropped here, before any parsing or fan-out.
	if !b.ingestAllowed(len(dgram)) {
		return
	}
	if len(dgram) > wire.MaxDatagramSize {
		b.countBad()
		return
	}
	ver, typ, err := wire.PeekType(dgram)
	if err != nil || ver != wire.Version {
		b.countBad()
		return
	}
	switch typ {
	case wire.TypeVideoChunk:
		hdr, _, err := wire.ParseVideoChunk(dgram)
		if err != nil {
			b.countBad()
			return
		}
		p.relayVideoChunk(hdr, dgram)
	case wire.TypeDecoderConfig:
		if _, err := wire.ParseDecoderConfig(dgram); err != nil {
			b.countBad()
			return
		}
		p.noteConfig(dgram)
		p.relayDatagram(dgram)
	case wire.TypeParityChunk:
		// Deliberately NOT relayVideoChunk: a parity datagram would corrupt
		// its frame count and ingress-loss window.
		if _, _, err := wire.ParseParityChunk(dgram); err != nil {
			b.countBad()
			return
		}
		p.relayDatagram(dgram)
	case wire.TypeClockMapping:
		if _, err := wire.ParseClockMapping(dgram); err != nil {
			b.countBad()
			return
		}
		p.relayClockMapping(dgram)
	case wire.TypeViewerCount:
		if _, err := wire.ParseViewerCount(dgram); err != nil {
			b.countBad()
			return
		}
		p.relayViewerCount(dgram)
	case wire.TypeAudioFrame:
		if _, _, err := wire.ParseAudioFrame(dgram); err != nil {
			b.countBad()
			return
		}
		// No ingress-loss observation: the window assumes a single frameID
		// space, and audio loss is concealed (and counted) viewer-side.
		p.relayDatagram(dgram)
	case wire.TypeAudioConfig:
		if _, err := wire.ParseAudioConfig(dgram); err != nil {
			b.countBad()
			return
		}
		p.relayAudioConfig(dgram)
	default:
		b.countBad()
	}
}

// relayViewerCount forwards an upstream origin's global viewer count to this
// EDGE hub's local viewers (docs/23), verbatim. On an origin hub the
// "publisher" is a real broadcaster, which has no business announcing an
// audience number: dropped silently (spoof guard).
func (p *Publisher) relayViewerCount(dgram []byte) {
	b := p.hub
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed || !b.edge {
		return
	}
	b.IngressDatagramBytes += uint64(len(dgram))
	b.cacheAndFanViewerCountLocked(dgram)
}

// relayClockMapping forwards a ClockMapping datagram to all subscribers and
// caches a copy for late-joiner priming.
func (p *Publisher) relayClockMapping(dgram []byte) {
	b := p.hub
	r := b.registry
	msg := make([]byte, len(dgram))
	copy(msg, dgram)
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	b.cachedClockMapping = msg
	b.IngressDatagramBytes += uint64(len(msg))
	b.fanOutLocked(msg)
}

// relayAudioConfig forwards an AudioConfig datagram to all subscribers and
// caches a copy for late-joiner priming. Unlike ViewerCount it is accepted on
// origin and edge hubs alike: the publisher is exactly who should speak.
func (p *Publisher) relayAudioConfig(dgram []byte) {
	b := p.hub
	r := b.registry
	msg := make([]byte, len(dgram))
	copy(msg, dgram)
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	b.cachedAudioConfig = msg
	b.IngressDatagramBytes += uint64(len(msg))
	b.fanOutLocked(msg)
}

// IngestKeyframeStream reads one complete keyframe StreamFrame message from a
// publisher-initiated unidirectional stream into a single bounded buffer, then
// caches it and fans it out to subscribers. It reads at most MaxKeyframeBytes;
// an oversize or malformed stream is rejected (the caller resets it) and the
// existing cache is left intact. Runs on its own goroutine per stream.
func (p *Publisher) IngestKeyframeStream(stream io.Reader) error {
	p.NoteSeen()
	b := p.hub

	header := make([]byte, wire.StreamFrameHeaderSize)
	if _, err := io.ReadFull(stream, header); err != nil {
		b.countBad()
		return err
	}
	hdr, err := wire.ParseStreamFrameHeader(header)
	if err != nil {
		b.countBad()
		return err
	}
	total := wire.StreamFrameHeaderSize + int(hdr.ConfigLen) + int(hdr.PayloadLen)
	if total > b.registry.opts.MaxKeyframeBytes {
		b.countKeyframeOversize()
		return fmt.Errorf("hub: keyframe %d bytes exceeds MaxKeyframeBytes %d", total, b.registry.opts.MaxKeyframeBytes)
	}
	if !b.ingestAllowed(total) {
		return fmt.Errorf("hub: keyframe %d bytes exceeds the camera ingest cap", total)
	}

	msg := make([]byte, total)
	copy(msg, header)
	if _, err := io.ReadFull(stream, msg[wire.StreamFrameHeaderSize:]); err != nil {
		b.countBad()
		return err
	}
	// The message is exactly total bytes; a well-behaved publisher FINs here.
	// Trailing bytes mean a framing disagreement — reject rather than cache.
	var extra [1]byte
	if n, _ := stream.Read(extra[:]); n > 0 {
		b.countBad()
		return errors.New("hub: keyframe stream has trailing bytes past declared length")
	}

	p.onKeyframe(msg, hdr)
	return nil
}

// onKeyframe caches the keyframe and fans it out to every current subscriber.
// The cache swap and subscriber snapshot happen under the lock; the stream
// writes happen outside it, on per-subscriber goroutines.
func (p *Publisher) onKeyframe(msg []byte, hdr wire.StreamFrameHeader) {
	b := p.hub
	r := b.registry
	cfg, payload := splitKeyframe(msg, hdr)
	var cfgProbe configProbe
	if cfg != nil {
		cfgProbe = probeConfig(cfg)
	}
	kfHeight := mediaprobe.KeyframeHeight(payload)
	r.mu.Lock()
	if p.closed {
		r.mu.Unlock()
		return
	}
	if cfg != nil {
		b.applyConfigProbeLocked(cfgProbe)
	}
	// An AVCC H.264 keyframe carries no SPS; its height came from the
	// config's extradata, and a length prefix must not overwrite it.
	if kfHeight > 0 && !b.avccConfig {
		b.codedHeight = kfHeight
	}
	b.cachedKeyframe = msg
	if b.dvr != nil {
		b.dvr.AppendKeyframe(msg, time.Now())
	}
	b.cachedKeyframeID = hdr.FrameID
	b.cachedKeyframeHasConfig = hdr.ConfigLen > 0
	b.keyframeSeq++
	seq := b.keyframeSeq
	b.KeyframeStreamsIn++
	b.KeyframeBytesIn += uint64(len(msg))
	b.FramesRelayed++
	b.ingressLoss.add(b.ingress.observeFrame(hdr.FrameID))
	subs := make([]*Subscriber, 0, len(b.subs))
	for s := range b.subs {
		// A DVR subscriber's keyframes come from the ring at ITS cursor,
		// seconds behind live. Sending the live one too hands the viewer a
		// second, contradictory timeline and freezes its video while data
		// keeps arriving (docs/26).
		if s.dvr != nil {
			continue
		}
		// A stripe leg carries delta datagrams only — its viewer's
		// keyframes ride the primary session's streams.
		if s.stripeLeg {
			continue
		}
		subs = append(subs, s)
	}
	r.mu.Unlock()

	for _, s := range subs {
		s.sendKeyframe(msg, seq)
	}
}

// SetClient records the publisher session's self-description (docs/61) for
// the per-broadcast info gauge. Ignored on a closed or deposed publisher.
func (p *Publisher) SetClient(info clientinfo.Info) {
	r := p.hub.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	p.hub.client = info
}

// Close releases the publisher slot and schedules the GC grace timer. A no-op
// on a deposed publisher: arming the grace timer there would
// garbage-collect a live broadcast.
func (p *Publisher) Close() {
	b := p.hub
	r := b.registry
	r.mu.Lock()

	if p.closed {
		r.mu.Unlock()
		return
	}
	p.closed = true
	p.send = nil
	b.publisherActive = false
	b.publisherSessionID = ""
	r.setPublisherKindLocked(b, "")
	b.publisher = nil
	b.publisherLeftAt = time.Now()

	if r.opts.BroadcastGrace > 0 {
		gen := b.generation
		id := b.id
		b.graceStart = time.Now()
		b.graceTimer = time.AfterFunc(r.opts.BroadcastGrace, func() {
			r.handleGraceExpiry(id, gen)
		})
	}
	id := b.id
	edge := b.edge
	r.mu.Unlock()

	// Outside the lock (k8s API I/O). ORIGIN hubs only: an edge's upstream
	// pull ending has no business touching the origin's lease.
	if !edge && r.opts.Hooks.OnPublisherClosed != nil {
		r.opts.Hooks.OnPublisherClosed(id)
	}
}

// Stop is Close for a publisher that stopped on purpose (R78, docs/79 D2):
// it releases the slot and then ends the broadcast now, closing every
// subscriber with 4014, instead of holding it through the grace. It reports
// whether it removed the hub. Only while the hub is still this session's —
// the same hub object at the same generation, with nobody publishing — so a
// session deposed by a reclaim, or one whose stop is read after the code was
// claimed again, ends nothing (D3).
func (p *Publisher) Stop() bool {
	p.Close()
	b, gen := p.hub, p.generation
	return b.registry.removeBroadcast(b.id, func(cur *broadcastHub) bool {
		return cur == b && cur.generation == gen
	}, false, uint32(wire.CloseCodeBroadcasterStopped), "broadcaster stopped")
}

// cachedAudioConfigSnapshot returns the latest AudioConfig datagram for the
// audio DVR's resync re-emit. Under the registry lock: the drain reads it from
// its own goroutine.
func (b *broadcastHub) cachedAudioConfigSnapshot() []byte {
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	return b.cachedAudioConfig
}

func (b *broadcastHub) countBad() {
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	b.sinkLocked().BadDatagrams++
}

func (b *broadcastHub) countKeyframeOversize() {
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	b.sinkLocked().KeyframeStreamsOversize++
}

// relayDatagram forwards a datagram verbatim to all subscribers (no caching).
func (p *Publisher) relayDatagram(dgram []byte) {
	b := p.hub
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	b.IngressDatagramBytes += uint64(len(dgram))
	b.fanOutLocked(dgram)
}

func (p *Publisher) relayVideoChunk(hdr wire.VideoChunkHeader, dgram []byte) {
	b := p.hub
	r := b.registry
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.closed {
		return
	}
	if hdr.ChunkIndex == 0 {
		b.FramesRelayed++
	}
	b.IngressDatagramBytes += uint64(len(dgram))
	b.ingressLoss.add(b.ingress.observeChunk(hdr.FrameID, int(hdr.ChunkIndex), int(hdr.ChunkCount)))
	b.fanOutLocked(dgram)
}

// newPublisherEpoch mints a publisher session's epoch (docs/71 §9.1): 16
// lower-case hex characters. Random rather than a counter so a hub that is
// garbage-collected and re-created under the same ID — or the same
// broadcast reclaimed on another pod — can never repeat an epoch, and with it
// a keyframe ETag or a sample sequence.
func newPublisherEpoch() string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		// Unreachable on supported platforms (crypto/rand.Read does not fail
		// since Go 1.24); a constant here would merge every session.
		panic("hub: crypto/rand unavailable: " + err.Error())
	}
	return hex.EncodeToString(buf[:])
}
