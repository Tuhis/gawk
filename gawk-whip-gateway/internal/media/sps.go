package media

import (
	"errors"

	"github.com/Tuhis/gawk/gawk-server/h264"
)

var errBadSPS = errors.New("media: unparseable SPS")

// SPS is the part of a sequence parameter set the gateway reports or checks.
type SPS struct {
	ProfileIDC  uint8
	Constraints uint8
	LevelIDC    uint8
	// Width and Height are the cropped picture size (D9's resolution).
	Width, Height int
}

// Supported reports whether viewers can decode it (D5: Constrained
// Baseline, Main or High, up to level 5.2). Plain Baseline is accepted too:
// real encoders never use the FMO/ASO tools that separate it from
// Constrained Baseline, and libdatachannel-based senders label everything
// 42e01f anyway.
func (s SPS) Supported() bool {
	switch s.ProfileIDC {
	case 66, 77, 100:
	default:
		return false
	}
	return s.LevelIDC <= 52
}

// ParseSPS parses an SPS NAL (header byte included): the gawk-server/h264
// parser, the one the relay reads the same SPS with.
func ParseSPS(nal []byte) (SPS, error) {
	p, ok := h264.ParseSPS(nal)
	if !ok {
		return SPS{}, errBadSPS
	}
	return SPS{ProfileIDC: p.ProfileIDC, Constraints: p.Constraints, LevelIDC: p.LevelIDC, Width: p.Width, Height: p.Height}, nil
}
