package h264

import (
	"bytes"
	"encoding/hex"
	"testing"
)

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Two SPS from real encoders: the vectors the relay's media probe has
// always been tested with.
const (
	highSPS     = "67640028acd940780227e5c044000003000400000300f03c60c658"
	baselineSPS = "6742c01fd9005005bb0110000003001000000303c0f1832480"
)

func TestParseSPS(t *testing.T) {
	for _, c := range []struct {
		name string
		sps  string
		want SPS
	}{
		{"high 1080p, cropped from 1088", highSPS, SPS{ProfileIDC: 100, Constraints: 0x00, LevelIDC: 40, Width: 1920, Height: 1080}},
		{"constrained baseline 720p", baselineSPS, SPS{ProfileIDC: 66, Constraints: 0xc0, LevelIDC: 31, Width: 1280, Height: 720}},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, ok := ParseSPS(mustHex(t, c.sps))
			if !ok || got != c.want {
				t.Fatalf("ParseSPS = %+v, %v; want %+v", got, ok, c.want)
			}
		})
	}
}

func TestParseSPSRefusesWhatIsNotOne(t *testing.T) {
	sps := mustHex(t, highSPS)
	for name, nal := range map[string][]byte{
		"empty":                nil,
		"too short":            {0x67, 100, 0},
		"a PPS":                {0x68, 0xce, 0x3c, 0x80},
		"header only":          {0x67, 100, 0, 42},
		"truncated":            sps[:8],
		"every bit zero":       append([]byte{0x67, 66, 0, 31}, make([]byte, 32)...),
		"every bit one, high":  append([]byte{0x67, 100, 0, 31}, bytes.Repeat([]byte{0xff}, 4)...),
		"chroma_format_idc 4":  {0x67, 100, 0, 31, 0b1_00101_00, 0xff, 0xff, 0xff},
		"pic_order_cnt_type 3": {0x67, 66, 0, 31, 0b1_1_00100_1, 0xff, 0xff, 0xff},
	} {
		if got, ok := ParseSPS(nal); ok {
			t.Errorf("%s: ParseSPS accepted it as %+v", name, got)
		}
	}
	// Every truncation of a good SPS is refused or parses to a sane size;
	// none panics.
	for n := range sps {
		if got, ok := ParseSPS(sps[:n]); ok && (got.Width <= 0 || got.Height <= 0 || got.Width > maxDimension || got.Height > maxDimension) {
			t.Errorf("a %d-byte truncation parsed to %dx%d", n, got.Width, got.Height)
		}
	}
}

func TestUnescape(t *testing.T) {
	got := Unescape([]byte{0x00, 0x00, 0x03, 0x01, 0x00, 0x00, 0x03, 0x02})
	if want := []byte{0x00, 0x00, 0x01, 0x00, 0x00, 0x02}; !bytes.Equal(got, want) {
		t.Errorf("Unescape = %x, want %x", got, want)
	}
	if got := Unescape([]byte{0x01, 0x03, 0x04}); !bytes.Equal(got, []byte{0x01, 0x03, 0x04}) {
		t.Errorf("Unescape stripped a real 0x03: %x", got)
	}
}

func TestBitReader(t *testing.T) {
	// 1 | 010 | 011 | 00100 | 00101 | pad: ue 0, 1, 2, 3, 4.
	br := NewBitReader([]byte{0b1_010_011_0, 0b0100_0010, 0b1_0000000})
	for want := range uint32(5) {
		if got := br.UE(); got != want {
			t.Fatalf("UE #%d = %d", want, got)
		}
	}
	if br.Overrun() {
		t.Fatal("overrun inside the buffer")
	}
	// se: codes 1,2,3,4 are +1, -1, +2, -2.
	br = NewBitReader([]byte{0b010_011_00, 0b100_00101})
	for _, want := range []int32{1, -1, 2, -2} {
		if got := br.SE(); got != want {
			t.Fatalf("SE = %d, want %d", got, want)
		}
	}
	// Past the end: zeros, and it says so.
	br = NewBitReader([]byte{0xff})
	if br.U(8) != 0xff || br.Overrun() {
		t.Fatal("a full read of the buffer overran")
	}
	if br.U(4) != 0 || !br.Overrun() {
		t.Fatal("a read past the end did not overrun")
	}
	// More than 31 leading zeros is malformed, not an overflow.
	br = NewBitReader(make([]byte, 8))
	if br.UE() != 0 || !br.Overrun() {
		t.Fatal("a run of zeros was read as a code")
	}
}
