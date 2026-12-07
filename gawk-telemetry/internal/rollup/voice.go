package rollup

import "github.com/Tuhis/gawk/gawk-telemetry/internal/schema"

// Voice is a call session's voice over the whole session (R93, docs/97
// §5.3). The client reports heardMs, concealedMs, stallMs and latePackets as
// the change since its previous sample, summed over speakers, so the session
// total is their sum — unlike a cumulative counter, whose total is its last
// reading.
type Voice struct {
	// HeardMs is voice decoded; ConcealedMs is voice concealed (lost plus
	// expanded). Together they are the voice timeline this listener played.
	HeardMs     float64 `json:"heardMs"`
	ConcealedMs float64 `json:"concealedMs"`
	StallMs     float64 `json:"stallMs"`
	LatePackets float64 `json:"latePackets"`
	// ConcealedPct is ConcealedMs as a percentage of the voice timeline
	// (heard plus concealed), so it stays within 0..100. Absent when no voice
	// was played at all: "no voice" is not "0 % concealed".
	ConcealedPct *float64 `json:"concealedPct,omitempty"`
	// Samples is how many samples carried any voice field.
	Samples int `json:"samples"`
}

// voiceDeltaFields are the per-sample deltas Voice sums.
var voiceDeltaFields = []string{"heardMs", "concealedMs", "stallMs", "latePackets"}

// foldVoice adds one sample's voice deltas, and reports whether it carried
// any.
func foldVoice(v *Voice, stats map[string]any) bool {
	seen := false
	for _, f := range voiceDeltaFields {
		x, ok := schema.Number(stats, f)
		// A negative delta is a client fault, not a measurement; it is left
		// out rather than allowed to cancel real concealment.
		if !ok || x < 0 {
			continue
		}
		seen = true
		switch f {
		case "heardMs":
			v.HeardMs += x
		case "concealedMs":
			v.ConcealedMs += x
		case "stallMs":
			v.StallMs += x
		case "latePackets":
			v.LatePackets += x
		}
	}
	if seen {
		v.Samples++
	}
	return seen
}

// computeVoice returns nil for every role but a participant, and for a
// participant that never reported a voice field: absent, never zeros.
func computeVoice(in Input) *Voice {
	if in.Role != "participant" {
		return nil
	}
	v := &Voice{}
	for _, s := range in.Samples {
		foldVoice(v, s.Stats)
	}
	if v.Samples == 0 {
		return nil
	}
	if total := v.HeardMs + v.ConcealedMs; total > 0 {
		pct := 100 * v.ConcealedMs / total
		v.ConcealedPct = &pct
	}
	return v
}

// CameraCodecSwapEvent is the event a call camera reports for each codec
// swap, detail "from->to" (docs/97 D6, §5.4).
const CameraCodecSwapEvent = "camera-codec-swap"

// CodecSwapsConfig is the Config key a call camera's swaps are recorded
// under on its row, "avc1->vp09, vp09->vp8", absent when it never swapped.
const CodecSwapsConfig = "codecSwaps"

// CodecSwaps lists each camera-codec-swap event's detail, in session order.
// A swap whose detail is empty is still a swap, named "?".
func CodecSwaps(events []Event) []string {
	var out []string
	for _, e := range events {
		if e.Kind != CameraCodecSwapEvent {
			continue
		}
		d := e.Detail
		if d == "" {
			d = "?"
		}
		out = append(out, d)
	}
	return out
}
