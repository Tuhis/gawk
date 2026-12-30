// Package mediaprobe reads a broadcast's codec family and coded resolution
// out of the media the relay already carries (R59, docs/61 D2): the codec
// string of a DecoderConfig, the SPS of an H.264 stream (AVCC extradata or an
// in-band Annex B NAL), and the keyframe headers of VP8 and VP9.
//
// It exists for metric labels only. Every function is header-only, never
// allocates proportionally to the frame, and reports "don't know" rather than
// an error: a probe that fails costs a label, never the media path.
package mediaprobe

import (
	"strings"

	"github.com/Tuhis/gawk/gawk-server/h264"
)

// Codec families, the closed vocabulary of the codec label.
const (
	CodecH264    = "h264"
	CodecVP8     = "vp8"
	CodecVP9     = "vp9"
	CodecAV1     = "av1"
	CodecOther   = "other"
	CodecUnknown = "unknown"
)

// CodecFamily maps a WebCodecs codec string ("avc1.42E02A", "vp09.00.10.08",
// "vp8") onto the codec label vocabulary. Empty is CodecUnknown.
func CodecFamily(codec string) string {
	switch {
	case codec == "":
		return CodecUnknown
	case strings.HasPrefix(codec, "avc1") || strings.HasPrefix(codec, "avc3"):
		return CodecH264
	case strings.HasPrefix(codec, "vp09"):
		return CodecVP9
	case codec == "vp8":
		return CodecVP8
	case strings.HasPrefix(codec, "av01"):
		return CodecAV1
	}
	return CodecOther
}

// ResolutionTier buckets a coded height into the resolution label
// vocabulary: sd, 720p, 1080p, 1440p, 2160p. Zero (not probed) is "unknown".
func ResolutionTier(height int) string {
	switch {
	case height <= 0:
		return "unknown"
	case height <= 480:
		return "sd"
	case height <= 720:
		return "720p"
	case height <= 1080:
		return "1080p"
	case height <= 1440:
		return "1440p"
	}
	return "2160p"
}

// ExtradataHeight returns the coded height carried by a DecoderConfig's
// extradata, or 0. Only H.264 carries one there (AVCC); VP8/VP9 configs have
// none and are probed from their keyframes instead.
func ExtradataHeight(family string, extradata []byte) int {
	if family != CodecH264 {
		return 0
	}
	sps := avccFirstSPS(extradata)
	if sps == nil {
		return 0
	}
	_, h, ok := h264SPSSize(sps)
	if !ok {
		return 0
	}
	return h
}

// KeyframeHeight returns the coded height of an encoded keyframe, or 0. The
// format is recognised from the bytes themselves (an Annex B start code with
// an SPS, the VP8 keyframe start code, the VP9 frame marker and sync code),
// so it needs no codec hint. AVCC H.264 keyframes carry no SPS and return 0;
// their height comes from ExtradataHeight.
func KeyframeHeight(payload []byte) int {
	if _, h, ok := vp8KeyframeSize(payload); ok {
		return h
	}
	if _, h, ok := vp9KeyframeSize(payload); ok {
		return h
	}
	if sps := annexBFirstSPS(payload); sps != nil {
		if _, h, ok := h264SPSSize(sps); ok {
			return h
		}
	}
	return 0
}

// vp8KeyframeSize parses the VP8 keyframe header (RFC 6386 §9.1): a 3-byte
// frame tag whose bit 0 is 0 on a keyframe, the start code 9d 01 2a, then
// 14-bit little-endian width and height.
func vp8KeyframeSize(p []byte) (w, h int, ok bool) {
	if len(p) < 10 || p[0]&1 != 0 || p[3] != 0x9d || p[4] != 0x01 || p[5] != 0x2a {
		return 0, 0, false
	}
	w = int(p[6]) | int(p[7]&0x3f)<<8
	h = int(p[8]) | int(p[9]&0x3f)<<8
	return w, h, w > 0 && h > 0
}

// vp9KeyframeSize parses the start of a VP9 uncompressed header (VP9
// bitstream spec §6.2) up to frame_size() on a keyframe.
func vp9KeyframeSize(p []byte) (w, h int, ok bool) {
	br := h264.NewBitReader(p)
	if br.U(2) != 2 { // frame_marker
		return 0, 0, false
	}
	low := br.U(1)
	high := br.U(1)
	profile := high<<1 | low
	if profile == 3 {
		br.U(1) // reserved_zero
	}
	if br.U(1) == 1 { // show_existing_frame
		return 0, 0, false
	}
	if br.U(1) != 0 { // frame_type: 0 = KEY_FRAME
		return 0, 0, false
	}
	br.U(1) // show_frame
	br.U(1) // error_resilient_mode
	if br.U(8) != 0x49 || br.U(8) != 0x83 || br.U(8) != 0x42 {
		return 0, 0, false
	}
	// color_config()
	if profile >= 2 {
		br.U(1) // ten_or_twelve_bit
	}
	const csRGB = 7
	if br.U(3) != csRGB { // color_space
		br.U(1) // color_range
		if profile == 1 || profile == 3 {
			br.U(1) // subsampling_x
			br.U(1) // subsampling_y
			br.U(1) // reserved_zero
		}
	} else if profile == 1 || profile == 3 {
		br.U(1) // reserved_zero
	}
	w = int(br.U(16)) + 1
	h = int(br.U(16)) + 1
	if br.Overrun() {
		return 0, 0, false
	}
	return w, h, true
}

// avccFirstSPS returns the first SPS NAL of an AVCDecoderConfigurationRecord
// (ISO/IEC 14496-15 §5.3.3.1), or nil.
func avccFirstSPS(rec []byte) []byte {
	if len(rec) < 8 || rec[0] != 1 || rec[5]&0x1f == 0 {
		return nil
	}
	n := int(rec[6])<<8 | int(rec[7])
	if n == 0 || len(rec) < 8+n {
		return nil
	}
	return rec[8 : 8+n]
}

// annexBScanWindow bounds the start-code search. An Annex B keyframe opens
// with its parameter sets (AUD, SPS, PPS, then SEI and slices), so the SPS is
// always near the front; scanning the whole frame would cost a pass over
// megabytes per keyframe, and deep into an AVCC frame a length prefix can
// read as a start code.
const annexBScanWindow = 512

// annexBFirstSPS returns the first SPS NAL (type 7) starting within the
// first annexBScanWindow bytes of an Annex B byte stream, from its header
// byte up to the next start code, or nil.
func annexBFirstSPS(p []byte) []byte {
	for i := 0; i+3 < len(p) && i < annexBScanWindow; i++ {
		if p[i] != 0 || p[i+1] != 0 || p[i+2] != 1 {
			continue
		}
		start := i + 3
		if p[start]&0x1f != 7 {
			continue
		}
		end := len(p)
		for j := start; j+2 < len(p); j++ {
			if p[j] == 0 && p[j+1] == 0 && (p[j+2] == 1 || p[j+2] == 0) {
				end = j
				break
			}
		}
		return p[start:end]
	}
	return nil
}

// h264SPSSize is the cropped frame size an SPS NAL (header byte included)
// declares: the gawk-server/h264 parser, which the publisher engine and the
// WHIP gateway read their SPS with too.
func h264SPSSize(nal []byte) (w, h int, ok bool) {
	sps, ok := h264.ParseSPS(nal)
	if !ok {
		return 0, 0, false
	}
	return sps.Width, sps.Height, true
}
