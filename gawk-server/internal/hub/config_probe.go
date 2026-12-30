package hub

import (
	"github.com/Tuhis/gawk/gawk-server/internal/mediaprobe"
	"github.com/Tuhis/gawk/gawk-server/wire"
)

// configProbe is what a DecoderConfig says about the media (docs/61).
type configProbe struct {
	codec  string
	avcc   bool
	height int
}

// probeConfig reads the codec family, and for AVCC H.264 the coded height,
// from a DecoderConfig datagram. Header-only; called outside the lock.
func probeConfig(dgram []byte) configProbe {
	dc, err := wire.ParseDecoderConfig(dgram)
	if err != nil {
		return configProbe{}
	}
	family := mediaprobe.CodecFamily(dc.Codec)
	return configProbe{
		codec:  family,
		avcc:   family == mediaprobe.CodecH264 && len(dc.Extradata) > 0,
		height: mediaprobe.ExtradataHeight(family, dc.Extradata),
	}
}

// applyConfigProbeLocked records a config's probe on the hub. Caller holds
// r.mu.
func (b *broadcastHub) applyConfigProbeLocked(c configProbe) {
	if c.codec == "" {
		return
	}
	b.codec = c.codec
	b.avccConfig = c.avcc
	if c.height > 0 {
		b.codedHeight = c.height
	}
}

// noteConfig probes a DecoderConfig datagram for the usage labels.
func (p *Publisher) noteConfig(dgram []byte) {
	c := probeConfig(dgram)
	r := p.hub.registry
	r.mu.Lock()
	if !p.closed {
		p.hub.applyConfigProbeLocked(c)
	}
	r.mu.Unlock()
}

// splitKeyframe returns a StreamFrame message's embedded DecoderConfig
// datagram (nil when ConfigLen is 0) and its encoded payload. The lengths
// were validated when the message was read.
func splitKeyframe(msg []byte, hdr wire.StreamFrameHeader) (cfg, payload []byte) {
	off := wire.StreamFrameHeaderSize
	end := off + int(hdr.ConfigLen)
	if end > len(msg) {
		return nil, nil
	}
	if hdr.ConfigLen > 0 {
		cfg = msg[off:end]
	}
	return cfg, msg[end:]
}
