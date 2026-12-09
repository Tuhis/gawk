// Package h264 is the little of H.264 the relay and its ingest gateways
// read: the sequence parameter set, far enough for the profile, the level
// and the cropped picture size, and the bit reader that takes.
//
// It is public for the reason `wire` is: gawk-whip-gateway reads the same
// SPS the relay does, and a second parser is a second set of edge cases
// (reuse, never mirror). There were three: the publisher engine's, the
// relay's media probe's and the gateway's, each with its own bit reader,
// emulation-prevention pass and exp-Golomb code.
//
// Nothing here decodes video, and nothing here trusts its input: every
// function takes bytes off the network.
package h264

// NAL unit types (H.264 Table 7-1) the callers tell apart.
const (
	NALNonIDR = 1
	NALIDR    = 5
	NALSPS    = 7
	NALPPS    = 8
)

// maxDimension bounds a parsed picture size. Level 6.2 tops out at 8192
// wide; anything past this is a damaged or hostile header.
const maxDimension = 16384

// SPS is the part of a sequence parameter set the callers report or check.
type SPS struct {
	// ProfileIDC, Constraints and LevelIDC are the three bytes after the NAL
	// header: what the WebCodecs codec string "avc1.PPCCLL" is made of.
	ProfileIDC  uint8
	Constraints uint8
	LevelIDC    uint8
	// Width and Height are the cropped picture size in pixels.
	Width, Height int
}

// ParseSPS parses an SPS NAL, header byte included (H.264 §7.3.2.1.1). ok is
// false for anything that is not a well-formed SPS with a sane picture
// size: a truncated or over-long header, a value outside its range.
func ParseSPS(nal []byte) (s SPS, ok bool) {
	if len(nal) < 4 || nal[0]&0x1f != NALSPS {
		return SPS{}, false
	}
	s = SPS{ProfileIDC: nal[1], Constraints: nal[2], LevelIDC: nal[3]}
	br := NewBitReader(Unescape(nal[4:]))
	br.UE() // seq_parameter_set_id
	chroma := uint32(1)
	separateColour := false
	switch s.ProfileIDC {
	case 100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135:
		chroma = br.UE()
		if chroma > 3 {
			return SPS{}, false
		}
		if chroma == 3 {
			separateColour = br.U(1) == 1
		}
		br.UE()           // bit_depth_luma_minus8
		br.UE()           // bit_depth_chroma_minus8
		br.U(1)           // qpprime_y_zero_transform_bypass_flag
		if br.U(1) == 1 { // seq_scaling_matrix_present_flag
			lists := 8
			if chroma == 3 {
				lists = 12
			}
			for i := range lists {
				if br.U(1) == 1 {
					size := 16
					if i >= 6 {
						size = 64
					}
					skipScalingList(br, size)
				}
			}
		}
	}
	br.UE()          // log2_max_frame_num_minus4
	switch br.UE() { // pic_order_cnt_type
	case 0:
		br.UE() // log2_max_pic_order_cnt_lsb_minus4
	case 1:
		br.U(1) // delta_pic_order_always_zero_flag
		br.SE() // offset_for_non_ref_pic
		br.SE() // offset_for_top_to_bottom_field
		n := br.UE()
		if n > 255 {
			return SPS{}, false
		}
		for range n {
			br.SE()
		}
	case 2:
	default:
		return SPS{}, false
	}
	br.UE() // max_num_ref_frames
	br.U(1) // gaps_in_frame_num_value_allowed_flag
	wMbs := br.UE() + 1
	hMapUnits := br.UE() + 1
	frameMbsOnly := br.U(1)
	if frameMbsOnly == 0 {
		br.U(1) // mb_adaptive_frame_field_flag
	}
	br.U(1) // direct_8x8_inference_flag
	var cl, cr, ct, cb uint32
	if br.U(1) == 1 { // frame_cropping_flag
		cl, cr, ct, cb = br.UE(), br.UE(), br.UE(), br.UE()
	}
	if br.Overrun() {
		return SPS{}, false
	}
	// Crop units (H.264 §7.4.2.1.1, Table 6-1).
	subW, subH := uint64(2), uint64(2)
	switch chroma {
	case 2:
		subH = 1
	case 3:
		subW, subH = 1, 1
	}
	fmo := uint64(frameMbsOnly)
	cropX, cropY := subW, subH*(2-fmo)
	if chroma == 0 || separateColour {
		cropX, cropY = 1, 2-fmo
	}
	// 64-bit: the four crops and the two sizes are each up to 2^32, and a
	// hostile header must not wrap its way back into range.
	w := uint64(wMbs) * 16
	h := (2 - fmo) * uint64(hMapUnits) * 16
	cropW := cropX * (uint64(cl) + uint64(cr))
	cropH := cropY * (uint64(ct) + uint64(cb))
	if w > maxDimension || h > maxDimension || cropW >= w || cropH >= h {
		return SPS{}, false
	}
	s.Width, s.Height = int(w-cropW), int(h-cropH)
	return s, true
}

func skipScalingList(br *BitReader, size int) {
	last, next := int32(8), int32(8)
	for range size {
		if next != 0 {
			next = (last + br.SE() + 256) % 256
		}
		if next != 0 {
			last = next
		}
	}
}

// Unescape removes the emulation-prevention bytes from a NAL's payload
// (00 00 03 → 00 00): the encoder inserts a 0x03 after any 00 00 that would
// otherwise read as a start code, and a bit reader must not see it.
func Unescape(p []byte) []byte {
	out := make([]byte, 0, len(p))
	zeros := 0
	for _, b := range p {
		if zeros >= 2 && b == 3 {
			zeros = 0
			continue
		}
		if b == 0 {
			zeros++
		} else {
			zeros = 0
		}
		out = append(out, b)
	}
	return out
}

// BitReader reads MSB-first. Reading past the end yields zeros and sets
// Overrun, so a truncated header parses to values the caller then rejects
// with one check at the end, not one per field.
type BitReader struct {
	buf     []byte
	pos     int
	overrun bool
}

// NewBitReader reads buf from its first bit.
func NewBitReader(buf []byte) *BitReader { return &BitReader{buf: buf} }

// Overrun reports that a read ran past the end, or met a malformed code.
func (b *BitReader) Overrun() bool { return b.overrun }

// U reads an n-bit unsigned value, n ≤ 32.
func (b *BitReader) U(n int) uint32 {
	var v uint32
	for range n {
		v <<= 1
		if b.pos >= len(b.buf)*8 {
			b.overrun = true
			continue
		}
		v |= uint32(b.buf[b.pos/8]>>(7-b.pos%8)) & 1
		b.pos++
	}
	return v
}

// UE reads an unsigned Exp-Golomb code, ue(v). More than 31 leading zeros
// is malformed; it marks Overrun rather than overflowing.
func (b *BitReader) UE() uint32 {
	zeros := 0
	for b.U(1) == 0 {
		if b.overrun || zeros == 31 {
			b.overrun = true
			return 0
		}
		zeros++
	}
	return (1<<zeros - 1) + b.U(zeros)
}

// SE reads a signed Exp-Golomb code, se(v): k → (−1)^(k+1) ⌈k/2⌉.
func (b *BitReader) SE() int32 {
	k := b.UE()
	if k&1 == 1 {
		return int32((k + 1) / 2)
	}
	return -int32(k / 2)
}
