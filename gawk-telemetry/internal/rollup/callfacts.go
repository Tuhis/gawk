package rollup

import (
	"sort"

	"github.com/Tuhis/gawk/gawk-telemetry/internal/schema"
)

// CallFacts accumulates what the three call rules read (R93, docs/97 D13,
// §5.5), so the stored session (the read API, over the whole timeline) and
// the live projection (batch by batch) derive them in ONE way — the reason
// every other fact pair here is shared too: two derivations of one number
// put two disagreeing truths in front of an operator.
//
//   - participant: voiceHeardMs, voiceConcealedMs, voiceLatePackets,
//     voiceStallMs — the sums of the per-sample deltas.
//   - camera publisher: cameraCodecSwaps — camera-codec-swap events, zero
//     when none, present once the session reported anything.
//   - face: faceLiveSamples (samples with receivedFps > 0 and a decodedFps)
//     and, when there is one, faceDecodedFpsMedian over them.
type CallFacts struct {
	// MaxLive bounds the decoded-rate window: 0 keeps every live sample (a
	// stored session, read once), a positive value keeps the newest (the
	// live projection, which must not grow with session length).
	MaxLive int

	voice     Voice
	haveVoice bool
	swaps     int
	seen      bool
	decoded   []float64
}

// Fold adds samples and events.
func (c *CallFacts) Fold(samples []Sample, events []Event) {
	if len(samples) > 0 || len(events) > 0 {
		c.seen = true
	}
	for _, s := range samples {
		if foldVoice(&c.voice, s.Stats) {
			c.haveVoice = true
		}
		recv, ok := schema.Number(s.Stats, "receivedFps")
		if !ok || recv <= 0 {
			continue
		}
		if d, ok := schema.Number(s.Stats, "decodedFps"); ok {
			c.decoded = append(c.decoded, d)
		}
	}
	if c.MaxLive > 0 && len(c.decoded) > c.MaxLive {
		c.decoded = append([]float64(nil), c.decoded[len(c.decoded)-c.MaxLive:]...)
	}
	c.swaps += len(CodecSwaps(events))
}

// Facts returns the facts for a session of this role and media; nil for a
// stream session.
func (c *CallFacts) Facts(role, media string) map[string]float64 {
	out := map[string]float64{}
	switch {
	case role == "participant":
		if c.haveVoice {
			out["voiceHeardMs"] = c.voice.HeardMs
			out["voiceConcealedMs"] = c.voice.ConcealedMs
			out["voiceLatePackets"] = c.voice.LatePackets
			out["voiceStallMs"] = c.voice.StallMs
		}
	case media == "camera" && role == "broadcaster":
		if c.seen {
			out["cameraCodecSwaps"] = float64(c.swaps)
		}
	case media == "camera" && role == "viewer":
		if c.seen {
			out["faceLiveSamples"] = float64(len(c.decoded))
			if len(c.decoded) > 0 {
				sorted := append([]float64(nil), c.decoded...)
				sort.Float64s(sorted)
				out["faceDecodedFpsMedian"] = quantile(sorted, 0.5)
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// CallFactNames is every name Facts can return, so a producer that refreshes
// them can clear the ones that no longer apply.
var CallFactNames = []string{
	"voiceHeardMs", "voiceConcealedMs", "voiceLatePackets", "voiceStallMs",
	"cameraCodecSwaps", "faceLiveSamples", "faceDecodedFpsMedian",
}
