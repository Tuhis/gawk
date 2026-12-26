package rules

import "github.com/Tuhis/gawk/gawk-server/wire"

// The docs/13 bottleneck playbook, transcribed row for row (docs/33 D6 +
// §4.7). Each rule keeps the playbook's own verdict wording, so a report and
// the human procedure say the same thing in the same words.
//
// Adding a rule here is how a field finding gets institutionalized: docs/20
// finding 8's concealment-vs-overflow ratio is a rule below, and finding 12's
// `avSkewMs` over-report becomes one the moment its signature is known — the
// 14-day window is what will let it be known.
//
// Thresholds are named constants rather than inline numbers, because the
// dashboard evaluates the SAME rules over a live window (§4.8.3) and a
// threshold that drifted between the two would put two disagreeing truths
// about one stream in front of an operator.

const (
	// A funnel gap this large between adjacent stages localizes a bottleneck.
	// Below it, normal variance.
	funnelGapRatio = 0.75
	// Frame-gap thresholds. One GOP is 500 ms; two is a freeze a viewer feels.
	stallWarnMs = 1000
	stallBadMs  = 3000
	// A subscriber dropping this many times the peer median is an outlier
	// rather than a fleet-wide problem.
	outlierDropRatio = 3
	// Ingress loss above this is leg A, not noise. RTP-style windowed loss
	// (R9 M3) is already smoothed, so a small nonzero value is real.
	ingressLossWarn = 0.005
	ingressLossBad  = 0.02
	// docs/75 RU0's two leg-A ratios, each in its own unit and with its own
	// thresholds (BUGS.md 2026-09-27: a chunk ratio is not interchangeable
	// with a frame ratio). Both are counted at the relay BEFORE parity, which
	// repairs isolated chunk loss: the 2026-09-27 incident's healthy baseline
	// was 0.1–0.4 % of chunks, which at ~10 chunks a frame damages a few
	// percent of frames that no viewer ever misses. Provisional until RU7's
	// baseline records the fleet's numbers.
	//
	// Damaged frames (lost or arrived with a chunk missing) per frame expected.
	ingressFrameLossWarn = 0.05
	ingressFrameLossBad  = 0.2
	// Chunks missing per chunk expected. F7's relay intake drops read about
	// 1 % here while viewers could not decode 39–47 % of frames.
	ingressChunkLossWarn = 0.01
	ingressChunkLossBad  = 0.05
	// docs/75 F7/D8: relay ingress loss the broadcaster's QUIC accounts for
	// less than this share of is not the uplink's. A QUIC packet carries
	// about one datagram at gawk's sizes, so the two ratios share a unit.
	uplinkExplainsShare = 0.1
	// docs/20 finding 8: overflow drops at this share of arrivals with
	// concealment climbing alongside is the latch, not ordinary loss.
	audioOverflowLatchRatio = 0.25
	// A playout offset pinned within this of its clamp is not adapting.
	playoutClampSlackMs = 50
	resilientClampMs    = 2000
	// DEFAULT_DVR_BUFFER_MS (gawk-app config.ts): a deep-buffer viewer's
	// floor when neither the relay nor the client reports its buffer.
	dvrDefaultBufferMs = 3000
	// docs/91 §2: goodput under this share of the stream's VIDEO rate is a
	// shortfall rather than measurement noise. Both sides are video (see
	// undersupplied); the margin is the funnel's quarter, because goodput and
	// the live rate are measured over different clocks and windows.
	undersupplyGoodputRatio = 0.75
	// What the relay's ingress count carries beyond the video a viewer's
	// videoBytesReceived counts (review round 1), bounded so it can be taken
	// off: the audio lane (128 kbps Opus, AUDIO_BITRATE_BPS in gawk-app),
	// allowed twice over for framing and the native broadcasters' lanes...
	audioAllowanceBps = 256_000
	// ...and the publisher's parity: at most wire.MaxParitySymbols symbols a
	// frame, none larger than a datagram, whatever parity the viewer itself
	// opted down to. At 60 fps that is 1.15 Mbit/s, most of a low-rate
	// stream, which is why the client's own live rate is preferred.
	parityAllowanceBitsPerFrame = wire.MaxParitySymbols * wire.MaxDatagramSize * 8
	// docs/91 §9.3 / §11.1: the loss-limited sender. Loss at or above this on
	// the relay's own counters for the connection is present (§11.1's lossy
	// rows read 0.16-1.07 %; a clean path reads 0)...
	pathLossPresentRatio = 0.001
	// ...while the smoothed RTT stays within 25 % of its minimum. A full link
	// read 150-220 ms over a 40 ms minimum: it queues before it drops.
	pathRttInflationMax = 1.25
	// docs/91 §9.1: K = 2 below 1.5x K = 1 means extra connections buy
	// nothing; at or above it they do.
	stripeAggregateGainMin = 1.5
	// "Each connection's goodput stayed roughly flat": the slowest connection
	// at the widest stripe keeps this share of one connection's goodput. On
	// a full link N connections split one total and each falls to ~1/N.
	stripeConnectionFlatRatio = 0.75
	// D16: where an intermittent collapse stops being "degraded" and becomes
	// "broken from a viewer's point of view": a tenth of a session spent
	// collapsed, or four separate collapses, is not a blip. Rule-side constants
	// for the same reason every other threshold here is: the live dashboard
	// evaluates these SAME rules over a rolling window, and a threshold that
	// drifted between the two would put two disagreeing truths about one stream
	// in front of an operator.
	dipShareBad = 0.1
	dipCountBad = 4
	// D17: how far under its configured target a broadcast may sit before the
	// gap is worth naming. Same shape as funnelGapRatio and deliberately the
	// same value — "a quarter down on what was asked for" is the same size of
	// discrepancy whether the comparison is between two funnel stages or
	// between intent and outcome.
	targetShortfallRatio = 0.75
	// docs/34 finding 3: a delta frame is packetized into ~9-10 datagrams plus
	// two parity symbols, so a browser receive queue shallower than this cannot
	// hold one frame's burst and sheds its head every time. Firefox 154
	// defaults to 1, measured.
	minSafeDatagramQueue = 16
	// R76 (docs/77 D1, owner 2026-10-24): what a native broadcaster may hold
	// while live, in the footprint the OS's own task manager shows. MiB,
	// because that is the unit Task Manager and Activity Monitor label "MB".
	memoryBudgetBytes = 100 << 20
	// docs/77 D11: growth from the window after warm-up to the session's last
	// window that is more than the 1 Hz footprint's jitter. The one known
	// leak (BUGS.md, the quinn waiter) costs under 1 MiB an hour; this is
	// what ten hours of it, or one real leak, would show.
	memoryGrowthWarnBytes = 32 << 20
	// R93 (docs/97 D13, §5.5): a call participant's concealed share of the
	// voice timeline it played (heard plus concealed). Over 2 % is voice
	// people notice breaking up; over 8 % is a call they cannot follow.
	voiceConcealWarnRatio = 0.02
	voiceConcealBadRatio  = 0.08
	// ...judged only once a minute of voice was heard, so a few lost packets
	// in the first seconds cannot read as a bad call.
	voiceMinHeardMs = 60_000
	// A face whose median decoded rate over its live samples is under this
	// is visibly choppy; the cameras send ~30.
	faceLowFpsThreshold = 15
	// ...over at least this many live samples (a minute at the 1 s cadence
	// of docs/97 §5.4 is 60; 30 is half of that, and enough for a median).
	faceMinLiveSamples = 30
)

// Playbook returns the full rule set.
func Playbook() []Rule {
	return []Rule{
		legBSingleViewer(),
		bandwidthCap(),
		relayEgressSaturation(),
		legABroadcasterUplink(),
		relayIntakeDrops(),
		popUplinkLeg(),
		encoderOverload(),
		sendPathGap(),
		decoderChoking(),
		stallAttribution(),
		keyframeGapChurn(),
		parityIneffective(),
		burstThresholdLoss(),
		configOrLimits(),
		resilientUndersupply(),
		perConnectionCeiling(),
		carrierQueueOverflow(),
		viewerReconnectLoop(),
		viewerCountGap(),
		dvrRingOutlived(),
		audioOverflowLatch(),
		intermittentFpsDips(),
		keyframeOnlyDelivery(),
		deliveredBelowTarget(),
		memoryOverBudget(),
		memoryGrowth(),
		// R93 (docs/97 D13): the call rules. Each runs on one kind of call
		// session only, and no stream rule above runs on any of them.
		voiceConcealment(),
		cameraCodecSwap(),
		faceLowFps(),
	}
}

// R93 (docs/97 D13, §5.5): too much of the voice a call participant heard was
// concealment. Points at the listener's side: the speakers' packets did not
// reach THIS participant in time.
func voiceConcealment() Rule {
	return Rule{
		ID:       "voice-concealment",
		Scope:    "participant",
		Media:    "call",
		Requires: []string{"client.voiceHeardMs", "client.voiceConcealedMs"},
		Verdict:  "Voice broke up for this participant: too much of what they heard was concealment",
		Action: "Look at the other participants of the same call on the room page. If they heard the " +
			"same speakers cleanly, the loss is on this listener's path (Wi-Fi, a busy uplink, the " +
			"bridge's distance); if everyone heard it, look at the speaker's side. Late packets beside " +
			"the concealment mean the voice arrived, too late (docs/94).",
		Why: "Voice rides the Mumble bridge, which reports nothing, so the listener's own playout is " +
			"the only witness. Its concealment — voice the decoder made up for a packet that was lost " +
			"or late — is what a person hears as a robotic or broken voice. The share is taken over " +
			"the whole session's voice timeline (heard plus concealed), and only once a minute of " +
			"voice was heard, so a few lost packets while joining cannot read as a bad call.",
		Thresholds: []Threshold{
			{Name: "voiceConcealWarnRatio", Value: voiceConcealWarnRatio, Unit: "ratio", Note: "concealed share of the voice timeline that is degraded"},
			{Name: "voiceConcealBadRatio", Value: voiceConcealBadRatio, Unit: "ratio", Note: "concealed share that is a call people cannot follow"},
			{Name: "voiceMinHeardMs", Value: voiceMinHeardMs, Unit: "ms", Note: "voice heard before the share is judged"},
		},
		Eval: func(f *Facts) *Finding {
			heard, _ := f.Client("voiceHeardMs")
			concealed, _ := f.Client("voiceConcealedMs")
			if heard < voiceMinHeardMs || heard+concealed <= 0 {
				return nil
			}
			ratio := concealed / (heard + concealed)
			if ratio <= voiceConcealWarnRatio {
				return nil
			}
			sev := SeverityWarn
			if ratio > voiceConcealBadRatio {
				sev = SeverityBad
			}
			ev := []Evidence{
				{Signal: "voiceConcealedRatio", Value: ratio, Unit: "ratio", From: FromDerived,
					Comparison: "concealed share of the voice this participant heard"},
				{Signal: "voiceHeardMs", Value: heard, Unit: "ms", From: FromClient},
				{Signal: "voiceConcealedMs", Value: concealed, Unit: "ms", From: FromClient},
			}
			if late, ok := f.Client("voiceLatePackets"); ok && late > 0 {
				ev = append(ev, Evidence{Signal: "voiceLatePackets", Value: late, From: FromClient,
					Comparison: "packets that arrived after their place was concealed"})
			}
			if stall, ok := f.Client("voiceStallMs"); ok && stall > 0 {
				ev = append(ev, Evidence{Signal: "voiceStallMs", Value: stall, Unit: "ms", From: FromClient,
					Comparison: "silence after concealment ran out"})
			}
			return &Finding{Severity: sev, Confidence: 0.6, Evidence: ev}
		},
	}
}

// R93 (docs/97 D13, §5.5): a call camera's encoder was replaced mid-call.
// Points at the camera's own browser: its encoder failed and the next codec
// family took over (docs/93 D31).
func cameraCodecSwap() Rule {
	return Rule{
		ID:       "camera-codec-swap",
		Scope:    "broadcaster",
		Media:    "camera",
		Requires: []string{"client.cameraCodecSwaps"},
		Verdict:  "The camera's encoder was replaced during the call",
		Action: "The evidence names each swap. A swap away from avc1 is usually a browser whose " +
			"hardware H.264 encoder stalled (Firefox, docs/93 D31): the call went on, on a codec the " +
			"faces had to reconfigure for. Repeated swaps on one browser are worth a bug against " +
			"its encoder path.",
		Why: "The camera watches its own encoder: when frames are held too long it replaces the " +
			"encoder with the next codec family and says so in a camera-codec-swap event. Each swap " +
			"is a keyframe and a decoder reconfigure at every face, which people see as a freeze, " +
			"so even one is worth naming. Never worse than a warning: the camera recovered.",
		Eval: func(f *Facts) *Finding {
			n, _ := f.Client("cameraCodecSwaps")
			if n <= 0 {
				return nil
			}
			ev := []Evidence{
				{Signal: "cameraCodecSwaps", Value: n, From: FromClient, Comparison: "encoder replacements in the session"},
			}
			verdict := "The camera's encoder was replaced during the call"
			if names, ok := f.Text("codecSwaps"); ok && names != "" {
				ev = append(ev, Evidence{Signal: "codecSwaps", Text: names, From: FromClient,
					Comparison: "from->to, in order"})
				verdict = "The camera's encoder was replaced during the call: " + names
			}
			return &Finding{Severity: SeverityWarn, Verdict: verdict, Confidence: 0.6, Evidence: ev}
		},
	}
}

// R93 (docs/97 D13, §5.5): a face decoded too few frames while frames were
// arriving. Points at the watcher's side: the camera's frames reached it.
func faceLowFps() Rule {
	return Rule{
		ID:       "face-low-fps",
		Scope:    "viewer",
		Media:    "camera",
		Requires: []string{"client.faceLiveSamples", "client.faceDecodedFpsMedian"},
		Verdict:  "A face played choppily: it decoded too few frames while they were arriving",
		Action: "Compare the camera's own session (camera sent on the room page): if it sent ~30 fps, " +
			"this watcher's device could not decode its faces in time — many faces on a slow device, " +
			"or a codec it decodes in software. If the camera sent few frames, the face only shows " +
			"what it got.",
		Why: "A face is a small stream with no playout controller to hide anything, so its decoded " +
			"rate is what the watcher sees. Only live samples count — ones where frames were " +
			"arriving — so a camera that was switched off, or a face still dialling, does not read " +
			"as choppy. The median over at least half a minute of such samples keeps one bad moment " +
			"from reading as a bad face.",
		Thresholds: []Threshold{
			{Name: "faceLowFps", Value: faceLowFpsThreshold, Unit: "fps", Note: "median decoded rate under this over live samples"},
			{Name: "faceMinLiveSamples", Value: faceMinLiveSamples, Unit: "samples", Note: "live samples (receivedFps > 0) the median needs"},
		},
		Eval: func(f *Facts) *Finding {
			n, _ := f.Client("faceLiveSamples")
			fps, _ := f.Client("faceDecodedFpsMedian")
			if n < faceMinLiveSamples || fps >= faceLowFpsThreshold {
				return nil
			}
			ev := []Evidence{
				{Signal: "faceDecodedFpsMedian", Value: fps, Unit: "fps", From: FromClient, Comparison: "median over live samples"},
				{Signal: "faceLiveSamples", Value: n, Unit: "samples", From: FromClient},
			}
			return &Finding{Severity: SeverityWarn, Confidence: 0.6, Evidence: ev}
		},
	}
}

// memoryEvidence cites what the footprint is made of, where it was measured:
// the peak, the Rust heap and the video memory (docs/77 D2–D5). Footprint
// far above heap is memory held through libraries — the GPU driver, the
// media frameworks, the UI renderer — and that is where to look first.
func memoryEvidence(f *Facts) []Evidence {
	var ev []Evidence
	for _, s := range []struct{ name, comparison string }{
		{"memFootprintPeakBytes", "highest seen"},
		{"memHeapBytes", "the app's own Rust heap"},
		{"memGpuBytes", "video memory, beside the footprint"},
	} {
		if v, ok := f.Client(s.name); ok {
			ev = append(ev, Evidence{Signal: s.name, Value: v, Unit: "bytes", From: FromClient, Comparison: s.comparison})
		}
	}
	return ev
}

// R76 (docs/77 D11): the native broadcaster holds more than its budget. A
// warning however far over: the machine pays, viewers see nothing.
func memoryOverBudget() Rule {
	return Rule{
		ID:       "memory-over-budget",
		Scope:    "broadcaster",
		Requires: []string{"client.memFootprintBytes"},
		Verdict:  "The broadcaster uses more memory than its budget",
		Action: "Compare the footprint with memHeapBytes and memGpuBytes: footprint far above " +
			"the heap is library memory (GPU driver, media frameworks, UI renderer); the " +
			"memCaptureBytes … memTelemetryBytes components say which of the app's own queues " +
			"hold it (docs/77 §6).",
		Why: "The native broadcaster runs beside the game it shares, so every megabyte it holds is " +
			"one the game does not have. The footprint is the figure the OS's own task manager " +
			"shows, so the verdict matches what the person broadcasting sees. Never worse than a " +
			"warning: memory costs the machine, not the stream.",
		Thresholds: []Threshold{
			{Name: "memoryBudgetBytes", Value: memoryBudgetBytes, Unit: "bytes", Note: "the footprint a live native broadcaster may hold (owner, 2026-10-24)"},
		},
		Eval: func(f *Facts) *Finding {
			fp, _ := f.Client("memFootprintBytes")
			if fp <= memoryBudgetBytes {
				return nil
			}
			ev := append([]Evidence{
				{Signal: "memFootprintBytes", Value: fp, Unit: "bytes", From: FromClient, Comparison: "above the budget"},
			}, memoryEvidence(f)...)
			return &Finding{Severity: SeverityWarn, Confidence: 0.9, Evidence: ev}
		},
	}
}

// R76 (docs/77 D11): the footprint grew over the session — a leak, or a
// mid-stream change that costs memory. The session's events (a
// delivery-changed, a restart) say which.
func memoryGrowth() Rule {
	return Rule{
		ID:       "memory-growth",
		Scope:    "broadcaster",
		Requires: []string{"client.memFootprintGrowthBytes"},
		Verdict:  "The broadcaster's memory grew during the broadcast",
		Action: "Line the growth up with the session's events: a delivery-changed or restart at the " +
			"step is a setting that costs memory; a steady climb is a leak. The memory summary on " +
			"the rollup row has the early and late medians (docs/77 §6).",
		Why: "Growth is measured from the window after a two-minute warm-up to the session's last " +
			"window, over the minute memory events, which outlive the telemetry byte budget — so a " +
			"long broadcast is judged on all of it, not only until its samples ran out.",
		Thresholds: []Threshold{
			{Name: "memoryGrowthWarnBytes", Value: memoryGrowthWarnBytes, Unit: "bytes", Note: "late-window median above the early one by more than this"},
		},
		Eval: func(f *Facts) *Finding {
			g, _ := f.Client("memFootprintGrowthBytes")
			if g <= memoryGrowthWarnBytes {
				return nil
			}
			ev := append([]Evidence{
				{Signal: "memFootprintGrowthBytes", Value: g, Unit: "bytes", From: FromClient, Comparison: "late window over early"},
			}, memoryEvidence(f)...)
			return &Finding{Severity: SeverityWarn, Confidence: 0.8, Evidence: ev}
		},
	}
}

// The steady-state miss (docs/33 D17), and the exact complement of the dip
// rules above. Those are SELF-RELATIVE: they catch a stream falling below its
// own baseline. They structurally cannot catch a stream whose baseline was
// wrong all along — a broadcaster that asked for 60 fps and delivered 30 for
// the whole session has a flat baseline, zero episodes, and a perfect funnel
// (capture 30 → encode 30 → sent 30). Every other rule passes it.
//
// What makes this answerable at all is that the target is now recorded. What
// makes it HONEST is the capture comparison below: gawk's capture is
// damage-driven, so a motionless screen legitimately produces far fewer frames
// than the target, and a rule that read a shortfall as a fault would accuse
// every quiet stream on the fleet.
func deliveredBelowTarget() Rule {
	return Rule{
		ID:       "delivered-below-target",
		Scope:    "broadcaster",
		Requires: []string{"client.targetFps", "client.sentFps"},
		Verdict:  "Delivered rate is below what this broadcast was configured for",
		Action: "Compare against captureFps in the evidence: capture below target too means the " +
			"SOURCE is not producing frames (a static screen does this legitimately, and R4's auto " +
			"ladder deliberately does not step for it — docs/09). Capture at target with sent below " +
			"it is a pipeline problem, and encoder-overload / send-path-gap localize it.",
		Why: "The steady-state miss. Every other rule is self-relative and therefore blind to a " +
			"stream whose baseline was wrong from the first frame: a broadcaster that asked for " +
			"60 fps and delivered 30 throughout has a flat baseline, no dip episodes and a " +
			"perfect funnel. This compares OUTCOME against INTENT, which is only possible because " +
			"D17 records the target. Capture is read beside it because gawk's capture is " +
			"damage-driven — a motionless screen legitimately produces far fewer frames than the " +
			"target, and reading that as a fault would accuse every quiet stream.",
		Thresholds: []Threshold{
			{Name: "targetShortfallRatio", Value: targetShortfallRatio, Unit: "ratio", Note: "sent below this share of the configured target"},
		},
		Eval: func(f *Facts) *Finding {
			target, _ := f.Client("targetFps")
			sent, _ := f.Client("sentFps")
			if target <= 0 || sent >= target*targetShortfallRatio {
				return nil
			}
			ev := []Evidence{
				{Signal: "targetFps", Value: target, Unit: "fps", From: FromClient, Comparison: "configured target"},
				{Signal: "sentFps", Value: sent, Unit: "fps", From: FromClient, Comparison: "below target"},
			}
			verdict := "Delivered rate is below the configured target, and capture is keeping up — " +
				"the shortfall is in the pipeline, not the source"
			conf := 0.6
			sourceLimited := false
			if capture, ok := f.Client("captureFps"); ok {
				ev = append(ev, Evidence{Signal: "captureFps", Value: capture, Unit: "fps", From: FromClient})
				if capture < target*targetShortfallRatio {
					// Source-limited. Worth SAYING — a broadcaster who picked
					// 60 should know they are getting 30 — but it is not a
					// fault, and must not read as one.
					sourceLimited = true
					verdict = "Capture is not producing the configured target rate — source-limited, " +
						"which a static or low-motion screen does legitimately"
					conf = 0.5
				}
			}
			// The encoder's committed acceleration, read opportunistically and
			// deliberately NOT in Requires: the native engine (R14) reports its
			// encoder by name and no acceleration string, and a required signal
			// would make this whole rule dead for every native broadcaster.
			//
			// It only narrows a PIPELINE shortfall. On a source-limited one the
			// encoder is keeping up with everything it is given, so naming it
			// would point at the wrong stage — which is the failure mode this
			// rule's whole shape exists to avoid.
			if accel, ok := f.Text("acceleration"); ok && !sourceLimited {
				ev = append(ev, Evidence{
					Signal: "acceleration", Text: accel, From: FromClient,
					Comparison: "the acceleration the encoder committed to at configure time",
				})
				if accel == "software" {
					verdict = "Delivered rate is below the configured target while encoding in " +
						"SOFTWARE — the encoder is the first thing to suspect"
					conf = 0.75
				}
			}
			// The relay's own relayed rate turns this from the client's account
			// of itself into a corroborated one (D7).
			if relayed, ok := f.Relay("framesRelayedPerSec"); ok {
				ev = append(ev, Evidence{Signal: "framesRelayedPerSec", Value: relayed, From: FromRelay})
				conf += 0.2
			}
			// Never `bad`: a shortfall against a target is a discrepancy worth
			// surfacing, not a broken stream. The rules that describe an
			// actually-broken one are already in the playbook above.
			return &Finding{Severity: SeverityWarn, Verdict: verdict, Confidence: conf, Evidence: ev}
		},
	}
}

// Beyond the playbook: the dips a median hides (docs/33 D16). These two exist
// because the audit that produced D16 found a stream collapsing to 2 fps every
// twenty seconds diagnosing as `healthy` — every funnel rule read the session
// median (30 fps, fine), `stall-attribution` never fired (2 fps is a 500 ms
// gap, under the 1000 ms threshold) and `keyframe-gap-churn`'s ratio was
// diluted from ~1.0 inside the dips to ~0.02 across the session.
//
// The split between them is the point: the first says THAT it happened, the
// second says WHY. A verdict that only says "your framerate dipped" tells an
// operator what they already knew.

// Dips: the collapse itself.
func intermittentFpsDips() Rule {
	return Rule{
		ID:       "intermittent-fps-dips",
		Scope:    "viewer",
		Requires: []string{"client.fpsDipEpisodes"},
		Verdict:  "Intermittent frame-rate collapse — episodes a median hides",
		Action: "Look at keyframe-only-delivery beside this: if that fired, the cause is delta loss " +
			"eating GOPs. If it did not, compare the dips against the broadcaster's sentFps — a " +
			"source-side stutter reaches every viewer.",
		Why: "The collapse a median hides. A session holding 30 fps that drops to the 500 ms GOP " +
			"cadence for six seconds a minute has a median of 30, and every funnel rule reading " +
			"that median passes. The dip detector measures episodes instead — distinct collapses " +
			"below half the session's own baseline — so 'it stutters every now and then' becomes " +
			"a number. Says THAT it happened; keyframe-only-delivery says why.",
		Thresholds: []Threshold{
			{Name: "dipShareBad", Value: dipShareBad, Unit: "ratio", Note: "share of the window spent collapsed that makes it bad rather than degraded"},
			{Name: "dipCountBad", Value: dipCountBad, Unit: "episodes", Note: "separate collapses that make it bad"},
		},
		Eval: func(f *Facts) *Finding {
			count, _ := f.Client("fpsDipEpisodes")
			if count == 0 {
				return nil
			}
			share, _ := f.Client("fpsDipShare")
			// Degraded is one thing; a tenth of the window spent collapsed, or
			// four separate collapses, is broken from a viewer's seat.
			sev := SeverityWarn
			if share >= dipShareBad || count >= dipCountBad {
				sev = SeverityBad
			}
			ev := []Evidence{
				{Signal: "fpsDipEpisodes", Value: count, From: FromClient, Comparison: "distinct collapses in the window"},
			}
			if worst, ok := f.Client("fpsDipWorstFps"); ok {
				ev = append(ev, Evidence{Signal: "fpsDipWorstFps", Value: worst, Unit: "fps", From: FromClient})
			}
			if share > 0 {
				ev = append(ev, Evidence{Signal: "fpsDipShare", Value: share, Unit: "ratio", From: FromClient,
					Comparison: "of the window spent below half the baseline"})
			}
			if longest, ok := f.Client("fpsDipLongestMs"); ok {
				ev = append(ev, Evidence{Signal: "fpsDipLongestMs", Value: longest, Unit: "ms", From: FromClient})
			}
			conf := 0.6
			// A dip the relay ALSO saw is anchored testimony rather than a
			// client's account of itself (D7) — and it localizes the leg.
			if dropped, ok := f.Relay("subscriberDropped"); ok && dropped > 0 {
				ev = append(ev, Evidence{Signal: "subscriberDropped", Value: dropped, From: FromRelay,
					Comparison: "the relay dropped for this subscriber too"})
				conf = 0.85
			}
			return &Finding{Severity: sev, Confidence: conf, Evidence: ev}
		},
	}
}

// Dips: the cause, for the commonest one. Playbook row 9's physics, measured
// inside the dip window instead of across a session that dilutes it.
//
// This does NOT replace keyframe-gap-churn: a stream broken CONTINUOUSLY should
// still fire that one, and both firing together is a coherent statement, not a
// duplicate.
func keyframeOnlyDelivery() Rule {
	return Rule{
		ID:       "keyframe-only-delivery",
		Scope:    "viewer",
		Requires: []string{"client.fpsDipResyncs", "client.fpsDipKeyframes"},
		Verdict: "Delta loss is eating whole GOPs — only keyframes are surviving, so the viewer sees " +
			"the keyframe cadence as its framerate",
		Action: "This is leg B for this viewer at the datagram level. R19 resilient mode (reliable " +
			"carriers) is the designed answer; a lower rung or bitrate reduces the exposure.",
		Why: "Playbook row 9's physics, measured INSIDE the dip window rather than across a " +
			"session that dilutes it. One gap resync per keyframe received means every GOP is " +
			"being broken by delta loss, so the viewer sees the keyframe cadence as their " +
			"framerate. Two keyframes is the least that can establish the ratio at all — below " +
			"that one unlucky GOP would read as a pattern.",
		Thresholds: []Threshold{
			{Name: "keyframeFloor", Value: 2, Unit: "keyframes", Note: "the fewest keyframes that can establish the ratio"},
			{Name: "resyncRatio", Value: 0.5, Unit: "ratio", Note: "resyncs per keyframe above which every GOP is being broken"},
		},
		Eval: func(f *Facts) *Finding {
			resyncs, _ := f.Client("fpsDipResyncs")
			keyframes, _ := f.Client("fpsDipKeyframes")
			// Two keyframes is the least that can establish a ratio at all;
			// below it a single unlucky GOP would read as a pattern.
			if keyframes < 2 || resyncs < keyframes*0.5 {
				return nil
			}
			ev := []Evidence{
				{Signal: "fpsDipResyncs", Value: resyncs, From: FromClient,
					Comparison: "gap resyncs during the dips, vs keyframes received"},
				{Signal: "fpsDipKeyframes", Value: keyframes, From: FromClient},
			}
			// The relay's ingress decides WHICH leg, not this viewer's own
			// numbers: chunks the relay never received are missing for every
			// viewer, and sending the operator to this viewer's network is
			// the 2026-09-27 misdiagnosis (BUGS.md).
			if legA := legALoss(f); legA.dirty() {
				ev = append(ev, legA.evidence()...)
				return &Finding{
					Severity: SeverityBad, Confidence: 0.85, Evidence: ev,
					Action: "This is leg A, not this viewer: the relay is missing chunks before it sends " +
						"them to anyone, so every viewer of this broadcast sees it. Diagnose the " +
						"broadcast — leg-a-broadcaster-uplink or relay-intake-drops says whose loss it is.",
				}
			}
			conf := 0.6
			if dropped, ok := f.Relay("keyframesDropped"); ok {
				ev = append(ev, Evidence{Signal: "subscriber.keyframesDropped", Value: dropped, From: FromRelay})
				// Present is not evidence; dropped keyframes are.
				if dropped > 0 {
					conf = 0.8
				}
			}
			return &Finding{Severity: SeverityBad, Confidence: conf, Evidence: ev}
		},
	}
}

// Row 1: one viewer stutters, others fine.
func legBSingleViewer() Rule {
	return Rule{
		ID:    "leg-b-single-viewer",
		Scope: "viewer",
		Requires: []string{
			"relay.subscriberDropped", "relay.peerMedianDropped", "relay.ingressLossRatio",
		},
		Verdict: "Leg B for this viewer — their downlink or machine",
		Action:  "Nothing to fix relay-side; check that viewer's network or device.",
		Why: "One viewer stutters and the others do not. The discriminator is the CONTRAST: this " +
			"subscriber's drops far above its peers' while the relay's own ingress is clean. " +
			"Either half alone means something else entirely — clean ingress with uniform drops " +
			"is relay egress, and dirty ingress is leg A whatever the subscribers look like.",
		Thresholds: []Threshold{
			{Name: "outlierDropRatio", Value: outlierDropRatio, Unit: "x peer median", Note: "how far above its peers a subscriber must drop to be an outlier"},
			{Name: "ingressLossWarn", Value: ingressLossWarn, Unit: "ratio", Note: "ingress loss above which this is not a single-viewer problem"},
			{Name: "ingressChunkLossWarn", Value: ingressChunkLossWarn, Unit: "ratio", Note: "ingress chunk loss above which this is not a single-viewer problem"},
		},
		Eval: func(f *Facts) *Finding {
			dropped, _ := f.Relay("subscriberDropped")
			peer, _ := f.Relay("peerMedianDropped")
			ingress, _ := f.Relay("ingressLossRatio")
			// The discriminator is the CONTRAST: this subscriber's drops far
			// above its peers' while the relay's own ingress is clean. Either
			// half alone means something else entirely.
			if legALoss(f).dirty() || dropped == 0 {
				return nil
			}
			if peer > 0 && dropped < peer*outlierDropRatio {
				return nil
			}
			if peer == 0 && dropped < 10 {
				return nil
			}
			return &Finding{
				Severity:   SeverityWarn,
				Confidence: 0.85,
				Evidence: []Evidence{
					{Signal: "subscriber.dropped", Value: dropped, From: FromRelay, Comparison: "vs peer median"},
					{Signal: "peer.median.dropped", Value: peer, From: FromRelay},
					{Signal: "broadcast.ingressLossRatio", Value: ingress, From: FromRelay},
				},
			}
		},
	}
}

// Row 2: all viewers stutter, egress drops reason="bandwidth".
func bandwidthCap() Rule {
	return Rule{
		ID:       "configured-bandwidth-cap",
		Scope:    "broadcast",
		Requires: []string{"relay.bandwidthDroppedDatagrams", "relay.ingressLossRatio"},
		Verdict:  "Configured bandwidth cap — the relay is shedding by policy, not by failure",
		Action:   "Raise -max-bandwidth or lower the ladder rung.",
		Why: "The relay shedding BY POLICY rather than by failure. Bandwidth-attributed egress " +
			"drops with clean ingress is a configured cap doing exactly what it was told to; " +
			"reading it as a fault sends an operator hunting a network problem that does not " +
			"exist.",
		Thresholds: []Threshold{
			{Name: "ingressLossWarn", Value: ingressLossWarn, Unit: "ratio", Note: "ingress loss above which this is leg A instead"},
		},
		Eval: func(f *Facts) *Finding {
			dropped, _ := f.Relay("bandwidthDroppedDatagrams")
			ingress, _ := f.Relay("ingressLossRatio")
			if dropped == 0 || legALoss(f).dirty() {
				return nil
			}
			return &Finding{
				Severity: SeverityBad, Confidence: 0.95,
				Evidence: []Evidence{
					{Signal: "bandwidthDroppedDatagrams", Value: dropped, From: FromRelay},
					{Signal: "ingressLossRatio", Value: ingress, From: FromRelay},
				},
			}
		},
	}
}

// Row 3: all viewers stutter, queue_full on ALL subscribers.
func relayEgressSaturation() Rule {
	return Rule{
		ID:       "relay-egress-saturation",
		Scope:    "broadcast",
		Requires: []string{"relay.subscribersDropping", "relay.subscribers", "relay.ingressLossRatio"},
		Verdict:  "Relay egress / homelab uplink — every subscriber is dropping uniformly",
		Action:   "Check node network metrics and the uplink; this is not one viewer's problem.",
		Why: "ALL subscribers dropping uniformly with clean ingress — a shared bottleneck at the " +
			"relay or on its uplink. 'All of them', not 'several', is the whole point of the row: " +
			"a set of unlucky viewers is a different problem with a different fix, and the " +
			"threshold that separates them is the word 'every'.",
		Thresholds: []Threshold{
			{Name: "minSubscribers", Value: 2, Unit: "subscribers", Note: "below this there is no 'all of them' to observe"},
			{Name: "ingressLossWarn", Value: ingressLossWarn, Unit: "ratio", Note: "ingress loss above which this is leg A instead"},
		},
		Eval: func(f *Facts) *Finding {
			dropping, _ := f.Relay("subscribersDropping")
			total, _ := f.Relay("subscribers")
			// "All of them", not "several": the whole point of this row is
			// distinguishing a shared bottleneck from a set of unlucky viewers.
			if total < 2 || dropping < total || legALoss(f).dirty() {
				return nil
			}
			return &Finding{
				Severity: SeverityBad, Confidence: 0.8,
				Evidence: []Evidence{
					{Signal: "subscribersDropping", Value: dropping, From: FromRelay, Comparison: "of all subscribers"},
					{Signal: "subscribers", Value: total, From: FromRelay},
				},
			}
		},
	}
}

// Row 4: all viewers stutter, relay ingress loss RISING.
func legABroadcasterUplink() Rule {
	return Rule{
		ID:       "leg-a-broadcaster-uplink",
		Scope:    "broadcast",
		Requires: []string{"relay.ingressLossRatio"},
		Verdict:  "Leg A — the broadcaster's uplink is losing frames before the relay sees them",
		Action:   "Drop a ladder rung or the bitrate on the broadcaster.",
		Why: "The relay is losing frames BEFORE it ever sees a complete one — the broadcaster's " +
			"uplink, not anything downstream. Read in three units: whole frames never seen, frames " +
			"damaged (never seen or missing a chunk) and chunks, because uplink loss mostly arrives " +
			"as frames missing a chunk and a whole-frame count alone read a fifth of all chunks " +
			"lost as 0.01 % (BUGS.md, 2026-09-27). When the broadcaster's own QUIC reports losing " +
			"almost none of it, the loss is the relay's intake instead (relay-intake-drops).",
		Thresholds: []Threshold{
			{Name: "ingressLossWarn", Value: ingressLossWarn, Unit: "ratio", Note: "whole frames lost above which ingress loss is real rather than noise"},
			{Name: "ingressLossBad", Value: ingressLossBad, Unit: "ratio", Note: "whole frames lost above which it is broken rather than degraded"},
			{Name: "ingressFrameLossWarn", Value: ingressFrameLossWarn, Unit: "ratio", Note: "damaged frames (before parity) above which it is real"},
			{Name: "ingressFrameLossBad", Value: ingressFrameLossBad, Unit: "ratio", Note: "damaged frames above which it is broken"},
			{Name: "ingressChunkLossWarn", Value: ingressChunkLossWarn, Unit: "ratio", Note: "chunks lost above which it is real"},
			{Name: "ingressChunkLossBad", Value: ingressChunkLossBad, Unit: "ratio", Note: "chunks lost above which it is broken"},
		},
		Eval: func(f *Facts) *Finding {
			legA := legALoss(f)
			if !legA.dirty() || intakeNotUplink(f, legA) || popLeg(f) {
				return nil
			}
			sev := SeverityWarn
			if legA.bad() {
				sev = SeverityBad
			}
			ev := legA.evidence()
			if up, ok := f.Client("uplinkPacketLossRatio"); ok {
				ev = append(ev, Evidence{Signal: "uplinkPacketLossRatio", Value: up, Unit: "ratio", From: FromClient,
					Comparison: "the broadcaster's QUIC agrees the uplink is losing packets"})
			}
			return &Finding{Severity: sev, Confidence: 0.9, Evidence: ev}
		},
	}
}

// docs/75 F7/D8: relay ingress loss the uplink did not cause. quic-go keeps 32
// datagrams per WebTransport session and drops the rest silently, so a
// high-rung burst loses its tail INSIDE the relay; the ingress window counts
// those chunks exactly as it counts the network's. The broadcaster's QUIC
// packet counters tell the two apart.
func relayIntakeDrops() Rule {
	return Rule{
		ID:       "relay-intake-drops",
		Scope:    "broadcast",
		Requires: []string{"relay.ingressChunkLossRatio", "client.uplinkPacketLossRatio"},
		Verdict:  "The relay's own intake is dropping the broadcaster's datagrams — the uplink delivered them",
		Action: "Not the broadcaster's network: no rung or cable change fixes this. Check the relay pod's " +
			"CPU first (an overloaded relay drops here too — add pods, docs/22); on a relay with CPU to " +
			"spare it is quic-go's 32-datagram per-session queue overflowing on high-rung bursts, which " +
			"docs/75 D7 (RU2) lengthens.",
		Why: "The relay's ingress window cannot tell a chunk the network lost from one quic-go dropped " +
			"before the relay read it (docs/75 F7): both are simply missing. The broadcaster's QUIC " +
			"can — it counts the packets it had to declare lost. Chunk loss at the relay that the " +
			"uplink's own packet loss explains less than a tenth of happened after the packets " +
			"arrived. Without this row leg-a-broadcaster-uplink sends the operator to a clean uplink.",
		Thresholds: []Threshold{
			{Name: "ingressChunkLossWarn", Value: ingressChunkLossWarn, Unit: "ratio", Note: "chunks lost above which there is something to attribute"},
			{Name: "uplinkExplainsShare", Value: uplinkExplainsShare, Unit: "ratio", Note: "the share of the relay's chunk loss the uplink's packet loss must reach to be the cause"},
		},
		Eval: func(f *Facts) *Finding {
			legA := legALoss(f)
			if !legA.dirty() || !intakeNotUplink(f, legA) || popLeg(f) {
				return nil
			}
			up, _ := f.Client("uplinkPacketLossRatio")
			ev := append(legA.evidence(), Evidence{
				Signal: "uplinkPacketLossRatio", Value: up, Unit: "ratio", From: FromClient,
				Comparison: "the broadcaster's QUIC lost almost none of what the relay is missing",
			})
			sev := SeverityWarn
			if legA.bad() {
				sev = SeverityBad
			}
			return &Finding{Severity: sev, Confidence: 0.8, Evidence: ev}
		},
	}
}

// legA is the relay's testimony about leg A in each unit it reports. A ratio
// a relay does not report (the frame and chunk units arrived with docs/75
// RU0) is absent rather than zero.
type legA struct {
	whole, frames, chunks             float64
	haveWhole, haveFrames, haveChunks bool
}

// popLeg reports whether home's publisher for this broadcast is a PoP's
// uplink leg (docs/76, docs/77 D16): its ingress loss is then the venue's
// internet line, and the broadcaster's rows stand aside for popUplinkLeg.
func popLeg(f *Facts) bool {
	v, ok := f.Relay("publisherPopLeg")
	return ok && v == 1
}

// docs/77 D16: the relay's ingress loss on a broadcast whose publisher here is
// a PoP's uplink leg. The broadcaster publishes to the PoP over the venue's
// LAN; what home is missing, the venue's internet line lost.
func popUplinkLeg() Rule {
	return Rule{
		ID:       "pop-uplink-leg",
		Scope:    "broadcast",
		Requires: []string{"relay.ingressLossRatio", "relay.publisherPopLeg"},
		Verdict:  "The party's internet line is losing frames on the way home — the PoP's uplink leg, not the broadcaster",
		Action: "Not the broadcaster's settings: it publishes to the PoP over the venue's LAN. Check the " +
			"PoP's uplink in gawk-admin (its line and its budget, docs/76); a leg on datagrams " +
			"(-pop-leg-delivery) gives up R73's retransmission.",
		Why: "Home holds a PoP's uplink leg as this broadcast's publisher, so the ingress window that " +
			"measures a broadcaster's uplink everywhere else measures the venue's internet line here. " +
			"Blaming the broadcaster sends them to drop a rung that crosses no internet link at all.",
		Thresholds: []Threshold{
			{Name: "ingressLossWarn", Value: ingressLossWarn, Unit: "ratio", Note: "whole frames lost above which ingress loss is real rather than noise"},
			{Name: "ingressLossBad", Value: ingressLossBad, Unit: "ratio", Note: "whole frames lost above which it is broken rather than degraded"},
		},
		Eval: func(f *Facts) *Finding {
			legA := legALoss(f)
			if !popLeg(f) || !legA.dirty() {
				return nil
			}
			sev := SeverityWarn
			if legA.bad() {
				sev = SeverityBad
			}
			ev := append(legA.evidence(), Evidence{Signal: "publisherPopLeg", Value: 1, From: FromRelay,
				Comparison: "home's publisher is a PoP's uplink leg"})
			return &Finding{Severity: sev, Confidence: 0.9, Evidence: ev}
		},
	}
}

func legALoss(f *Facts) legA {
	var l legA
	l.whole, l.haveWhole = f.Relay("ingressLossRatio")
	l.frames, l.haveFrames = f.Relay("ingressFrameLossRatio")
	l.chunks, l.haveChunks = f.Relay("ingressChunkLossRatio")
	return l
}

// dirty: any one unit over its own threshold. Never summed across units.
func (l legA) dirty() bool {
	return l.whole >= ingressLossWarn || l.frames >= ingressFrameLossWarn || l.chunks >= ingressChunkLossWarn
}

func (l legA) bad() bool {
	return l.whole >= ingressLossBad || l.frames >= ingressFrameLossBad || l.chunks >= ingressChunkLossBad
}

func (l legA) evidence() []Evidence {
	var ev []Evidence
	if l.haveWhole {
		ev = append(ev, Evidence{Signal: "ingressLossRatio", Value: l.whole, Unit: "ratio", From: FromRelay,
			Comparison: "whole frames that never reached the relay"})
	}
	if l.haveFrames {
		ev = append(ev, Evidence{Signal: "ingressFrameLossRatio", Value: l.frames, Unit: "ratio", From: FromRelay,
			Comparison: "frames lost or missing a chunk, before parity"})
	}
	if l.haveChunks {
		ev = append(ev, Evidence{Signal: "ingressChunkLossRatio", Value: l.chunks, Unit: "ratio", From: FromRelay,
			Comparison: "chunks of arrived frames that never reached the relay"})
	}
	return ev
}

// intakeNotUplink: the relay is missing chunks and the broadcaster's QUIC
// lost under a tenth as large a share of its packets. Needs both sides; a
// broadcast without a native broadcaster's counters stays leg A.
func intakeNotUplink(f *Facts, l legA) bool {
	up, ok := f.Client("uplinkPacketLossRatio")
	if !ok || !l.haveChunks || l.chunks < ingressChunkLossWarn {
		return false
	}
	return up < l.chunks*uplinkExplainsShare
}

// Row 5: broadcaster's source is choppy, no network signals.
func encoderOverload() Rule {
	return Rule{
		ID:       "encoder-overload",
		Scope:    "broadcaster",
		Requires: []string{"client.captureFps", "client.encoderFps"},
		Verdict:  "Encoder overload — frames arrive faster than they encode",
		Action: "R4's auto ladder territory. On hardware encode paths watch the funnel gap: " +
			"encodeQueueSize under-fires there (docs/09 finding).",
		Why: "Frames arrive from capture faster than the encoder can consume them. The funnel gap " +
			"is the signal, not the queue depth: docs/09 found encodeQueueSize under-fires on " +
			"hardware encode paths, so a rule requiring it would be silent exactly where hardware " +
			"encode is the happy path.",
		Thresholds: []Threshold{
			{Name: "funnelGapRatio", Value: funnelGapRatio, Unit: "ratio", Note: "encoded below this share of captured is a bottleneck rather than variance"},
		},
		Eval: func(f *Facts) *Finding {
			capture, _ := f.Client("captureFps")
			encode, _ := f.Client("encoderFps")
			if capture <= 0 || encode >= capture*funnelGapRatio {
				return nil
			}
			ev := []Evidence{
				{Signal: "captureFps", Value: capture, Unit: "fps", From: FromClient},
				{Signal: "encoderFps", Value: encode, Unit: "fps", From: FromClient, Comparison: "below capture"},
			}
			// The queue depth corroborates but is not required: it is exactly
			// the signal docs/09 found under-fires on hardware encode.
			if q, ok := f.Client("encoderQueueDepth"); ok {
				ev = append(ev, Evidence{Signal: "encoderQueueDepth", Value: q, From: FromClient})
			}
			return &Finding{Severity: SeverityWarn, Confidence: 0.7, Evidence: ev}
		},
	}
}

// Row 6: encodes fine, viewers see low fps — the funnel splits send path from leg A.
func sendPathGap() Rule {
	return Rule{
		ID:       "send-path-gap",
		Scope:    "broadcaster",
		Requires: []string{"client.encoderFps", "client.sentFps"},
		Verdict:  "Send path — frames encode but do not leave the machine",
		Action:   "Compare against the relay's framesRelayed rate to split this from leg A.",
		Why: "Frames encode but do not leave the machine. Splitting this from leg A needs the " +
			"relay's own relayed rate — the client alone cannot tell 'I did not send' from 'the " +
			"network ate it', which is why the relay number lifts the confidence when it is " +
			"there.",
		Thresholds: []Threshold{
			{Name: "funnelGapRatio", Value: funnelGapRatio, Unit: "ratio", Note: "sent below this share of encoded is a bottleneck rather than variance"},
		},
		Eval: func(f *Facts) *Finding {
			encode, _ := f.Client("encoderFps")
			sent, _ := f.Client("sentFps")
			if encode <= 0 || sent >= encode*funnelGapRatio {
				return nil
			}
			ev := []Evidence{
				{Signal: "encoderFps", Value: encode, Unit: "fps", From: FromClient},
				{Signal: "sentFps", Value: sent, Unit: "fps", From: FromClient, Comparison: "below encoded"},
			}
			conf := 0.7
			// The relay's own relayed rate is the anchor that turns this from
			// testimony into a corroborated verdict.
			if relayed, ok := f.Relay("framesRelayedPerSec"); ok {
				ev = append(ev, Evidence{Signal: "framesRelayedPerSec", Value: relayed, From: FromRelay})
				conf = 0.85
			}
			return &Finding{Severity: SeverityWarn, Confidence: conf, Evidence: ev}
		},
	}
}

// Row 7: viewer fps low, network clean → the decoder.
func decoderChoking() Rule {
	return Rule{
		ID:       "decoder-choking",
		Scope:    "viewer",
		Requires: []string{"client.receivedFps", "client.decoderFps"},
		Verdict:  "Decoder choking — likely a software-decode fallback",
		Action:   "Lower the rung or the framerate; check isHardwareAccelerated.",
		Why: "Frames arrive and do not get decoded — typically a software-decode fallback. Both " +
			"sides of the ratio are medians, deliberately: an earlier version compared a median " +
			"against a p05 and fired on a clean 30 fps loopback stream, which is how a " +
			"confidently wrong verdict gets manufactured.",
		Thresholds: []Threshold{
			{Name: "funnelGapRatio", Value: funnelGapRatio, Unit: "ratio", Note: "decoded below this share of received is a bottleneck rather than variance"},
		},
		Eval: func(f *Facts) *Finding {
			received, _ := f.Client("receivedFps")
			decoded, _ := f.Client("decoderFps")
			if received <= 0 || decoded >= received*funnelGapRatio {
				return nil
			}
			ev := []Evidence{
				{Signal: "receivedFps", Value: received, Unit: "fps", From: FromClient},
				{Signal: "decoderFps", Value: decoded, Unit: "fps", From: FromClient, Comparison: "below received"},
			}
			conf := 0.6
			if hw, ok := f.Client("isHardwareAccelerated"); ok {
				ev = append(ev, Evidence{Signal: "isHardwareAccelerated", Value: hw, From: FromClient})
				if hw == 0 {
					conf = 0.75
				}
			}
			if q, ok := f.Client("decoderQueueDepth"); ok {
				ev = append(ev, Evidence{Signal: "decoderQueueDepth", Value: q, From: FromClient})
			}
			return &Finding{Severity: SeverityWarn, Confidence: conf, Evidence: ev}
		},
	}
}

// Row 8: smooth then freezes — where did it stop?
func stallAttribution() Rule {
	return Rule{
		ID:       "stall-attribution",
		Scope:    "viewer",
		Requires: []string{"client.timeSinceLastFrameMs"},
		Verdict:  "Playback stalled",
		Action:   "Check publisherActive: upstream stopped vs. this viewer's leg going dark.",
		Why: "Media stopped. Attribution is the whole value: 'the broadcaster stepped away' and " +
			"'this viewer's leg went dark' are indistinguishable from the client alone, and the " +
			"relay's publisher state is what separates them. A live inbound keepalive while " +
			"frames are dead is a third thing again — the stream wedge, not an outage.",
		Thresholds: []Threshold{
			{Name: "stallWarnMs", Value: stallWarnMs, Unit: "ms", Note: "two GOPs at the 500 ms cadence — a freeze a viewer feels"},
			{Name: "stallBadMs", Value: stallBadMs, Unit: "ms", Note: "above this it is broken rather than degraded"},
		},
		Eval: func(f *Facts) *Finding {
			gap, _ := f.Client("timeSinceLastFrameMs")
			if gap < stallWarnMs {
				return nil
			}
			sev := SeverityWarn
			if gap >= stallBadMs {
				sev = SeverityBad
			}
			ev := []Evidence{
				{Signal: "timeSinceLastFrameMs", Value: gap, Unit: "ms", From: FromClient},
			}
			verdict := "Playback stalled — cause not yet attributed"
			conf := 0.5
			// The relay's publisher state is what splits "the broadcaster
			// stepped away" from "this viewer's leg went dark" — the two look
			// identical from the client alone, which is the whole reason
			// relay numbers anchor.
			if active, ok := f.Relay("publisherActive"); ok {
				ev = append(ev, Evidence{Signal: "publisherActive", Value: active, From: FromRelay})
				conf = 0.9
				if active == 0 {
					verdict = "Playback stalled because the broadcaster stopped sending — not a viewer problem"
					sev = SeverityWarn
				} else {
					verdict = "Playback stalled while the broadcaster was live — leg B for this viewer"
				}
			}
			// A live inbound keepalive while frames are dead is the stream
			// wedge, not an outage (BUGS.md / docs/27).
			if inbound, ok := f.Client("timeSinceLastInboundMs"); ok && inbound < gap/2 {
				ev = append(ev, Evidence{
					Signal: "timeSinceLastInboundMs", Value: inbound, Unit: "ms",
					From: FromClient, Comparison: "far below the frame gap — the session is alive but media is not",
				})
			}
			return &Finding{Severity: sev, Verdict: verdict, Confidence: conf, Evidence: ev}
		},
	}
}

// Row 9: frequent "Awaiting keyframe" / gap resyncs on one viewer.
func keyframeGapChurn() Rule {
	return Rule{
		ID:       "keyframe-gap-churn",
		Scope:    "viewer",
		Requires: []string{"client.reorderGapResyncs", "client.keyframeStreamsReceived"},
		Verdict:  "Delta loss on leg B is eating GOPs",
		Action: "Keyframe cadence + reliable streams bound recovery; if lastKeyframeAgeMs is far " +
			"above the 500 ms GOP, something is wrong at the relay instead.",
		Why: "Delta loss on leg B eating whole GOPs, measured across the session rather than " +
			"inside a dip. One resync per keyframe is the signature; fewer is ordinary loss. Five " +
			"keyframes is the floor for the ratio to mean anything.",
		Thresholds: []Threshold{
			{Name: "keyframeFloor", Value: 5, Unit: "keyframes", Note: "the fewest keyframes that make the ratio meaningful"},
			{Name: "resyncRatio", Value: 0.5, Unit: "ratio", Note: "resyncs per keyframe above which every GOP is being broken"},
		},
		Eval: func(f *Facts) *Finding {
			resyncs, _ := f.Client("reorderGapResyncs")
			keyframes, _ := f.Client("keyframeStreamsReceived")
			// One resync per keyframe is the signature: every GOP is being
			// broken. Fewer is ordinary loss.
			if keyframes < 5 || resyncs < keyframes*0.5 {
				return nil
			}
			ev := []Evidence{
				{Signal: "reorderGapResyncs", Value: resyncs, From: FromClient, Comparison: "vs keyframes received"},
				{Signal: "keyframeStreamsReceived", Value: keyframes, From: FromClient},
			}
			conf := 0.6
			if slow, ok := f.Relay("keyframesDropped"); ok {
				ev = append(ev, Evidence{Signal: "subscriber.keyframesDropped", Value: slow, From: FromRelay})
				conf = 0.8
			}
			return &Finding{Severity: SeverityWarn, Confidence: conf, Evidence: ev}
		},
	}
}

// R29 (docs/34 §7.3): parity is being served and the viewer is STILL losing
// frames.
//
// The whole value of this rule is in its action text, because the two causes
// call for opposite responses:
//
//   - loss above what k covers → raise the fleet parity level;
//   - BURSTY loss → raising k is useless. A burst inside one frame consumes
//     several of its chunks at once, which is precisely the failure mode a
//     per-frame code cannot cover at any k (docs/34 §9 kill criterion 1 puts
//     the burst model at 37 % of GOPs still damaged even at k=4). The answer
//     there is Resilient mode, whose QUIC retransmission does not care how
//     the loss is distributed.
//
// The discriminator is how much parity RECOVERED relative to how much
// arrived. An under-provisioned code still repairs plenty and simply cannot
// keep up; a per-frame code facing bursts repairs almost nothing, because the
// erasures cluster into the frames whose symbols they also took out.
func parityIneffective() Rule {
	return Rule{
		ID:       "parity-ineffective",
		Scope:    "viewer",
		Requires: []string{"client.parityChunksReceived", "client.framesDroppedIncomplete"},
		Verdict:  "Forward parity is being served and frames are still being lost",
		Action: "Compare framesRecoveredByParity against parityChunksReceived in the evidence: a " +
			"code that is merely under-provisioned still recovers plenty, and raising the fleet " +
			"parity level helps. One recovering almost nothing is facing BURSTY loss, which no " +
			"per-frame code covers at any level — route that viewer to Resilient mode instead. " +
			"If burst-threshold-loss fired for the same session, read that first: R30 striping is " +
			"the designed answer to the per-connection threshold shape.",
		Why: "R29's forward parity is being served and frames are STILL being lost. The " +
			"discriminator is how much parity recovered relative to how much arrived: an " +
			"under-provisioned code still repairs plenty and simply cannot keep up, so raising " +
			"the fleet level helps; a per-frame code facing BURSTY loss repairs almost nothing, " +
			"because the erasures cluster into the very frames whose symbols they also took out — " +
			"and no k fixes that.",
		Thresholds: []Threshold{
			{Name: "symbolFloor", Value: 50, Unit: "chunks", Note: "parity has to actually be in play"},
			{Name: "incompleteFloor", Value: 10, Unit: "frames", Note: "enough loss for the ratio to mean anything"},
			{Name: "recoveryRatio", Value: 0.25, Unit: "ratio", Note: "losses below this share of recoveries are the structural residue every k has"},
			{Name: "minSafeDatagramQueue", Value: minSafeDatagramQueue, Unit: "datagrams", Note: "a receive queue shallower than one frame's burst sheds its head every time (docs/34 finding 3)"},
		},
		Eval: func(f *Facts) *Finding {
			symbols, _ := f.Client("parityChunksReceived")
			incomplete, _ := f.Client("framesDroppedIncomplete")
			// Parity has to actually be in play, and there has to be enough
			// traffic for the ratio below to mean anything.
			if symbols < 50 || incomplete < 10 {
				return nil
			}
			recovered, _ := f.Client("framesRecoveredByParity")
			// Still losing a material share of what parity was asked to
			// protect. Below this the code is working and the residue is the
			// structural one every k has (docs/34 §11).
			if incomplete < recovered*0.25 {
				return nil
			}
			ev := []Evidence{
				{Signal: "parityChunksReceived", Value: symbols, From: FromClient},
				{Signal: "framesRecoveredByParity", Value: recovered, From: FromClient,
					Comparison: "frames parity actually repaired"},
				{Signal: "framesDroppedIncomplete", Value: incomplete, From: FromClient,
					Comparison: "frames lost despite parity"},
			}
			// R29 finding 3 (docs/34): a THIRD cause, checked first because it
			// mimics the under-provisioned signature exactly and calls for the
			// opposite response. A shallow browser receive queue drops from
			// the HEAD of each frame's burst, so the parity symbols — written
			// last — survive while the data chunks ahead of them die in runs.
			// Recovery then looks respectable and "raise the fleet level"
			// spends uplink on every viewer to fix a defect in one client.
			//
			// Gated on the browser's OWN reported depth, so this is a fact
			// rather than an inference from the ratio it shares with the
			// under-provisioned case.
			depth, haveDepth := f.Client("datagramBufferDefault")
			governs, _ := f.Client("datagramBufferGovernsDrops")
			if haveDepth && depth < minSafeDatagramQueue {
				ev = append(ev,
					Evidence{Signal: "datagramBufferDefault", Value: depth, From: FromClient,
						Comparison: "datagrams the browser buffers, against a frame burst of ~10"},
					Evidence{Signal: "datagramBufferGovernsDrops", Value: governs, From: FromClient,
						Comparison: "whether this browser exposes the attribute that moves the drop threshold"})
				return &Finding{
					ID:         "parity-ineffective",
					Severity:   SeverityWarn,
					Confidence: 0.7,
					Verdict: "This browser's datagram receive queue is shallower than one frame — " +
						"it is dropping the head of each burst, which parity cannot repair",
					Evidence: ev,
					Action: "Not a parity level problem: the symbols arrive intact (they are sent last) " +
						"while the chunks ahead of them die in runs, so raising the fleet level buys " +
						"almost nothing. Route this viewer to Resilient or Deep-buffer mode — those " +
						"carry video on reliable streams and never touch the datagram queue.",
				}
			}
			// The verdict splits on the discriminator, so the operator reads
			// the cause rather than deriving it.
			verdict := "Forward parity is under-provisioned — loss exceeds what this level repairs"
			if recovered < incomplete*0.5 {
				verdict = "Forward parity is recovering almost nothing — the loss is bursty, and no per-frame code covers that"
				ev = append(ev, Evidence{
					Signal: "framesRecoveredByParity", Value: recovered, From: FromDerived,
					Comparison: "far below the frames lost — the signature of clustered rather than independent loss",
				})
			}
			return &Finding{Severity: SeverityWarn, Verdict: verdict, Confidence: 0.6, Evidence: ev}
		},
	}
}

// R30 (docs/35 §7): the finding-4 signature — chunks of LARGE frames dying
// while small frames stay clean. That shape is a per-connection burst
// buffer overflowing (docs/34 finding 4: a threshold at ~8 packets,
// head-of-burst, parity spared), not a lossy network: uniform loss takes
// small frames too and never matches. The two action branches depend on
// whether striping is already active, because they call for opposite
// responses — an idle stripe should engage (check the capability, the
// subscriber caps, the viewer's mode), while an ACTIVE stripe that still
// shows the signature means the per-connection composition does not hold on
// that path and the answer is Resilient mode, never more legs (docs/35 §10
// kill criterion 1's field echo).
func burstThresholdLoss() Rule {
	return Rule{
		ID:       "burst-threshold-loss",
		Scope:    "viewer",
		Requires: []string{"client.stripeLargeLossPct", "client.stripeLargeChunks"},
		Verdict:  "Large frames are losing chunks while small frames arrive clean — the burst-threshold shape",
		Action: "This is a per-connection receive-buffer overflow, not a lossy network. If striping is " +
			"not active, find out why (relay capability, subscriber caps, the viewer's Striping menu " +
			"setting); if it IS active and the loss persists, the split is not buying headroom on this " +
			"path — route the viewer to Resilient mode.",
		Why: "R30's shape: large frames losing chunks while small frames arrive clean. That is a " +
			"per-connection receive-buffer overflow, not a lossy network — a lossy network does " +
			"not distinguish frames by size. An INACTIVE stripe with this signature means " +
			"striping should be engaging and is not; an ACTIVE stripe that still shows it means " +
			"the split is not buying headroom on that path and the answer is Resilient mode, " +
			"never more legs.",
		Thresholds: []Threshold{
			{Name: "largeChunkFloor", Value: 500, Unit: "chunks", Note: "enough large-frame traffic for the percentages to mean anything"},
			{Name: "largeLossPct", Value: 1.0, Unit: "%", Note: "large-frame chunk loss above which the shape is real"},
			{Name: "smallLossPct", Value: 0.1, Unit: "%", Note: "small-frame loss must be below this, or the loss is uniform and this rule has nothing true to say"},
		},
		Eval: func(f *Facts) *Finding {
			largePct, haveLarge := f.Client("stripeLargeLossPct")
			largeChunks, _ := f.Client("stripeLargeChunks")
			if !haveLarge || largeChunks < 500 || largePct < 1.0 {
				return nil
			}
			smallPct, haveSmall := f.Client("stripeSmallLossPct")
			if !haveSmall || smallPct > 0.1 {
				// Shape unproven (no small-frame evidence) or uniform loss —
				// either way this rule has nothing true to say; the parity
				// and delivery rules own those cases.
				return nil
			}
			active, _ := f.Client("stripeActive")
			ev := []Evidence{
				{Signal: "stripeLargeLossPct", Value: largePct, From: FromClient,
					Comparison: "chunk loss on frames past the ~8-datagram threshold"},
				{Signal: "stripeSmallLossPct", Value: smallPct, From: FromClient,
					Comparison: "loss on frames under it — clean is the threshold signature"},
				{Signal: "stripeLargeChunks", Value: largeChunks, From: FromClient},
				{Signal: "stripeActive", Value: active, From: FromClient,
					Comparison: "stripe legs carrying deltas while this was measured"},
			}
			if active > 0 {
				return &Finding{
					Severity:   SeverityWarn,
					Confidence: 0.6,
					Verdict: "Striping is active and the burst-threshold loss persists — the " +
						"per-connection split is not buying headroom on this path",
					Evidence: ev,
					Action: "More legs will not help (docs/35 §10 criterion 1): route this viewer to " +
						"Resilient mode, whose reliable carriers retransmit regardless of burst shape.",
				}
			}
			return &Finding{
				Severity:   SeverityWarn,
				Confidence: 0.6,
				Verdict: "The path shows per-connection burst-threshold loss and striping is not " +
					"engaged",
				Evidence: ev,
				Action: "Striping should be engaging here. Check, in order: the relay advertises " +
					"CAP_STRIPED_DELIVERY (striped-delivery flag on), the subscriber caps have room " +
					"for legs, and the viewer's Striping menu setting is not 'off'.",
			}
		},
	}
}

// Row 10: nothing plays for anyone → config/limits, not media.
func configOrLimits() Rule {
	return Rule{
		ID:       "config-or-limits",
		Scope:    "broadcast",
		Requires: []string{"relay.publisherActive", "relay.framesRelayedPerSec"},
		Verdict:  "Config or limits, not media — a publisher is attached but nothing is being relayed",
		Action:   "Check connection outcomes: 401 (secret), 404 (bad ID), 429 (limits), origin_rejected (CORS).",
		Why: "A publisher is attached and nothing is being relayed. Nothing plays for anyone, and " +
			"no media signal explains it — which is what makes it a configuration or limits " +
			"problem rather than a delivery one.",
		Eval: func(f *Facts) *Finding {
			active, _ := f.Relay("publisherActive")
			rate, _ := f.Relay("framesRelayedPerSec")
			if active == 0 || rate > 0 {
				return nil
			}
			return &Finding{
				Severity: SeverityBad, Confidence: 0.8,
				Evidence: []Evidence{
					{Signal: "publisherActive", Value: active, From: FromRelay},
					{Signal: "framesRelayedPerSec", Value: rate, Unit: "fps", From: FromRelay},
				},
			}
		},
	}
}

// Row 11: resilient-mode viewer (R19) stutters anyway.
//
// docs/91 §2: the clamp is the MODE's own. A deep-buffer (DVR) viewer's
// playout floor is its DVR buffer — the deep profile's min and max are both
// that buffer (DVR_PLAYOUT_PROFILE, playout.ts) — so its offset sits at the
// clamp by design, healthy or not, and the 2000 ms resilient clamp this rule
// used to compare every mode against fired on every DVR viewer. The pin alone
// therefore says nothing there; what makes this undersupply is the goodput
// below the stream bitrate, and the rule now requires it in both modes.
func resilientUndersupply() Rule {
	return Rule{
		ID:    "resilient-undersupply",
		Scope: "viewer",
		Requires: []string{
			"client.playoutOffsetMs", "text.deliveryMode",
		},
		Verdict: "Sustained undersupply, not loss — the link cannot carry the stream bitrate",
		Action: "Reliable delivery cannot create bandwidth (docs/24). Lower the rung or bitrate. " +
			"If the mode reads 'reliable requested / datagrams served', the relay predates R19 X2.",
		Why: "An R19 resilient or R21 deep-buffer viewer stuttering anyway. The signature is the " +
			"playout buffer PINNED at its mode's clamp while the viewer receives less than the " +
			"stream carries: the mode has spent everything it has. Reliable delivery cannot create " +
			"bandwidth (docs/24), so this is a bitrate problem wearing a delivery problem's clothes. " +
			"A deep-buffer viewer's offset sits at its clamp by design (its floor IS its DVR " +
			"buffer), so there the goodput alone decides; a pin without the shortfall is a healthy " +
			"buffer. When the relay's path stats show a loss-limited sender rather than a full " +
			"link, the verdict names the connection, not the link (per-connection-ceiling).",
		Thresholds: []Threshold{
			{Name: "resilientClampMs", Value: resilientClampMs, Unit: "ms", Note: "the resilient mode's playout clamp"},
			{Name: "dvrDefaultBufferMs", Value: dvrDefaultBufferMs, Unit: "ms", Note: "a deep-buffer viewer's clamp when neither side reports its DVR buffer"},
			{Name: "playoutClampSlackMs", Value: playoutClampSlackMs, Unit: "ms", Note: "how close to the clamp counts as pinned"},
			{Name: "undersupplyGoodputRatio", Value: undersupplyGoodputRatio, Unit: "ratio", Note: "goodput below this share of the stream's video rate is undersupply"},
			{Name: "audioAllowanceBps", Value: audioAllowanceBps, Unit: "bps", Note: "audio taken off the relay's ingress rate when the client reports no live rate"},
			{Name: "parityAllowanceBitsPerFrame", Value: parityAllowanceBitsPerFrame, Unit: "bits", Note: "the most parity a frame carries (wire.MaxParitySymbols full datagrams), taken off per relayed frame"},
		},
		Eval: func(f *Facts) *Finding {
			mode, _ := f.Text("deliveryMode")
			if mode != "reliable" && mode != "dvr" {
				return nil
			}
			clamp, clampEv := playoutClamp(f, mode)
			offset, _ := f.Client("playoutOffsetMs")
			if offset < clamp-playoutClampSlackMs {
				return nil
			}
			ev, short := undersupplied(f)
			if !short {
				return nil
			}
			ev = append(ev,
				Evidence{Signal: "playoutOffsetMs", Value: offset, Unit: "ms", From: FromClient,
					Comparison: "at the " + mode + " clamp"},
				clampEv)
			conf := 0.7
			if share, ok := f.Client("fpsDipShare"); ok {
				ev = append(ev, Evidence{Signal: "fpsDipShare", Value: share, Unit: "ratio", From: FromClient,
					Comparison: "share of the window the frame rate spent under half its baseline"})
			}
			if dropped, ok := f.Relay("carrierRecordsDropped"); ok && dropped > 0 {
				ev = append(ev, Evidence{Signal: "carrierRecordsDropped", Value: dropped, From: FromRelay})
				conf = 0.85
			}
			if resyncs, ok := f.Relay("dvrResyncs"); ok && resyncs > 0 {
				ev = append(ev, Evidence{Signal: "dvrResyncs", Value: resyncs, From: FromRelay,
					Comparison: "the ring outran the viewer"})
				conf = 0.85
			}
			finding := &Finding{Severity: SeverityWarn, Confidence: conf, Evidence: ev}
			if pathEv, ok := lossLimitedPath(f); ok {
				finding.Evidence = append(finding.Evidence, pathEv...)
				finding.Verdict = "Sustained undersupply on this connection, not a full link — the " +
					"relay's sender is loss-limited below the stream bitrate"
				finding.Action = "See per-connection-ceiling: on this path one connection carries less " +
					"than the link does, so a lower rung or Most stable's striping helps where waiting does not."
			}
			return finding
		},
	}
}

// playoutClamp is the playout offset's ceiling in the viewer's mode, with
// the evidence naming where it came from. The deep profile's clamp is
// max(resilient clamp, DVR buffer) (DVR_PLAYOUT_PROFILE, playout.ts); the
// buffer is the relay's figure when it reports one (the anchor), else the
// client's, else the default every client starts from.
func playoutClamp(f *Facts, mode string) (float64, Evidence) {
	if mode != "dvr" {
		return resilientClampMs, Evidence{Signal: "resilientClampMs", Value: resilientClampMs, Unit: "ms",
			From: FromDerived, Comparison: "the resilient profile's clamp"}
	}
	buf, from := float64(dvrDefaultBufferMs), FromDerived
	if v, ok := f.Relay("dvrBufferMs"); ok && v > 0 {
		buf, from = v, FromRelay
	} else if v, ok := f.Client("dvrBufferMs"); ok && v > 0 {
		buf, from = v, FromClient
	}
	return max(buf, resilientClampMs), Evidence{Signal: "dvrBufferMs", Value: buf, Unit: "ms", From: from,
		Comparison: "the deep-buffer floor, which the offset sits on by design"}
}

// undersupplied reports whether the viewer received less video than the
// stream carries, with the evidence it was judged on. Two ways, in order:
//
//   - Deep mode: the client's own pair (review round 2). dvrGoodputBps and
//     dvrLiveRateBps come from ONE meter — complete-frame video bytes,
//     deduplicated, no parity, audio or framing — so both sides count the
//     same thing. rollup.DeriveGoodput reduces them to dvrSupplyRatio, the
//     share of the live rate delivered over the samples that are not idle:
//     a starved window (bytes arriving, no frame completing) counts as 0,
//     while a paused broadcaster (dvrIdle) and a restart (rate absent) say
//     nothing about supply. When the pair is present it decides.
//   - Otherwise (reliable mode, older clients): the byte counter's goodput
//     against a floor under the relay's ingress. The two count different
//     things, so the comparison is made one-sided rather than equal:
//     videoGoodputBps is an UPPER bound on the video received (it also
//     counts received parity, carrier framing and duplicates), and
//     streamBitrateBps less the most audio and parity it can carry, at the
//     frame rate measured over the SAME window (streamFramesPerSec), is a
//     LOWER bound on the stream's video. Goodput under 0.75 of the floor
//     therefore means received video under 0.75 of the stream's, whatever
//     the true parity, audio and duplicates were; every mismatch errs toward
//     silence. A floor at or under zero (a low-rate stream) supports no
//     verdict, nor does a window with no frame rate.
func undersupplied(f *Facts) (ev []Evidence, short bool) {
	if ratio, ok := f.Client("dvrSupplyRatio"); ok {
		ev = []Evidence{{Signal: "dvrSupplyRatio", Value: ratio, Unit: "ratio", From: FromClient,
			Comparison: "share of the live rate delivered, starved windows counted, pauses not"}}
		if g, ok := f.Client("dvrGoodputBps"); ok {
			ev = append(ev, Evidence{Signal: "dvrGoodputBps", Value: g, Unit: "bps", From: FromClient,
				Comparison: "video received, over the same windows (mean)"})
		}
		if l, ok := f.Client("dvrLiveRateBps"); ok {
			ev = append(ev, Evidence{Signal: "dvrLiveRateBps", Value: l, Unit: "bps", From: FromClient,
				Comparison: "the live rate of the video it is meant to receive, same meter (mean)"})
		}
		return ev, ratio < undersupplyGoodputRatio
	}
	goodput, okG := f.Client("videoGoodputBps")
	stream, okS := f.Relay("streamBitrateBps")
	fps, okF := f.Relay("streamFramesPerSec")
	if !okG || !okS || !okF || stream <= 0 || fps <= 0 {
		return nil, false
	}
	floor := stream - audioAllowanceBps - parityAllowanceBitsPerFrame*fps
	if floor <= 0 {
		return nil, false
	}
	return []Evidence{
		{Signal: "videoGoodputBps", Value: goodput, Unit: "bps", From: FromClient,
			Comparison: "video bytes received per second, parity and framing included: an upper bound"},
		{Signal: "streamBitrateBps", Value: stream, Unit: "bps", From: FromRelay,
			Comparison: "what the relay ingested over the same window, audio and parity included"},
		{Signal: "streamFramesPerSec", Value: fps, Unit: "fps", From: FromRelay,
			Comparison: "frames relayed over the same window: bounds the parity taken off"},
		{Signal: "videoFloorBps", Value: floor, Unit: "bps", From: FromDerived,
			Comparison: "the least of the ingress that can be video, the comparison"},
	}, goodput < floor*undersupplyGoodputRatio
}

// lossLimitedPath is docs/91 §9.3's discriminator, read from the relay's own
// QUIC counters for this viewer's connection: loss present while the
// smoothed RTT stays near its minimum. A full link fills its queue first, so
// its RTT climbs 4-5x before it loses anything (§11.1's 8 Mbit/s row);
// random loss on an unqueued path leaves the RTT where it was and caps a
// loss-based sender per connection.
func lossLimitedPath(f *Facts) ([]Evidence, bool) {
	srtt, okS := f.Relay("pathSrttMs")
	minRTT, okM := f.Relay("pathMinRttMs")
	loss, okL := f.Relay("pathLossRatio")
	if !okS || !okM || !okL || minRTT <= 0 {
		return nil, false
	}
	if loss < pathLossPresentRatio || srtt > minRTT*pathRttInflationMax {
		return nil, false
	}
	return []Evidence{
		{Signal: "pathLossRatio", Value: loss, Unit: "ratio", From: FromRelay,
			Comparison: "packets the relay declared lost on this connection"},
		{Signal: "pathSrttMs", Value: srtt, Unit: "ms", From: FromRelay,
			Comparison: "smoothed RTT under load, within reach of its minimum: no queue"},
		{Signal: "pathMinRttMs", Value: minRTT, Unit: "ms", From: FromRelay},
	}, true
}

// R87 (docs/91 §8 SG3): one connection carries less than the stream while
// the link has room for more. Two signatures, either suffices, both behind
// the same shortfall: (a) the relay's path stats show a loss-limited sender
// (§9.3), or (b) a striped deep-buffer session's aggregate rose with its
// width while each connection's own goodput stayed where it was (§11.1's
// "every added connection brings its own share").
func perConnectionCeiling() Rule {
	return Rule{
		ID:    "per-connection-ceiling",
		Scope: "viewer",
		// The relay's broadcast record: signature (a) and the fallback read
		// it, and a session with no relay coverage cannot be told apart from
		// a full link. The supply comparison's two ways are in undersupplied.
		Requires: []string{"relay.streamBitrateBps"},
		Verdict:  "A per-connection ceiling, not a full link — one connection carries less than the stream while the path has room for more",
		Action: "Most stable with Striping on Auto spreads the GOPs over more connections, each needing a " +
			"share of the bitrate (docs/91). Without striping, a lower rung is the only fix.",
		Why: "docs/91 §2 and §11.1. quic-go's Cubic on the relay is the sender, and a loss-based " +
			"sender on a path with random (not queue) loss settles near 1.22·MSS/(RTT·√p) per " +
			"connection, below the stream on an ordinary mobile link. Two signatures say so. The " +
			"relay's own path stats show loss while the smoothed RTT stays near its minimum: a " +
			"full link instead queues first and pushes the RTT up 4-5x before it loses anything. " +
			"Or, in a striped deep-buffer session, the aggregate rose with the width while each " +
			"connection kept roughly its single-connection goodput: on a full link the " +
			"connections would split a fixed total instead.",
		Thresholds: []Threshold{
			{Name: "undersupplyGoodputRatio", Value: undersupplyGoodputRatio, Unit: "ratio", Note: "goodput below this share of the stream's video rate is a shortfall"},
			{Name: "audioAllowanceBps", Value: audioAllowanceBps, Unit: "bps", Note: "audio taken off the relay's ingress rate when the client reports no live rate"},
			{Name: "parityAllowanceBitsPerFrame", Value: parityAllowanceBitsPerFrame, Unit: "bits", Note: "the most parity a frame carries (wire.MaxParitySymbols full datagrams), taken off per relayed frame"},
			{Name: "pathLossPresentRatio", Value: pathLossPresentRatio, Unit: "ratio", Note: "relay-side packet loss on the connection at which loss counts as present"},
			{Name: "pathRttInflationMax", Value: pathRttInflationMax, Unit: "ratio", Note: "smoothed RTT within this multiple of the minimum is an unqueued path (docs/91 §9.3)"},
			{Name: "stripeAggregateGainMin", Value: stripeAggregateGainMin, Unit: "ratio", Note: "the aggregate at the widest stripe over width 1 that counts as a rise (docs/91 §9.1)"},
			{Name: "stripeConnectionFlatRatio", Value: stripeConnectionFlatRatio, Unit: "ratio", Note: "the slowest connection at the widest stripe keeps at least this share of width-1 goodput"},
		},
		Eval: func(f *Facts) *Finding {
			ev, short := undersupplied(f)
			if !short {
				return nil
			}
			pathEv, lossLimited := lossLimitedPath(f)
			stripeEv, scaled := stripeScaled(f)
			switch {
			case lossLimited && scaled:
				return &Finding{Severity: SeverityWarn, Confidence: 0.9,
					Evidence: append(append(ev, pathEv...), stripeEv...)}
			case lossLimited:
				return &Finding{Severity: SeverityWarn, Confidence: 0.8, Evidence: append(ev, pathEv...)}
			case scaled:
				return &Finding{
					Severity: SeverityWarn, Confidence: 0.6, Evidence: append(ev, stripeEv...),
					Verdict: "A per-connection ceiling — striping added throughput connection by connection " +
						"and the stream still did not fit",
					Action: "Striping is working as designed and is not wide enough for this stream on this " +
						"path: a lower rung fits it, or the width cap is the limit to look at.",
				}
			}
			return nil
		},
	}
}

// stripeScaled is signature (b): over a striped deep-buffer session, the
// aggregate at the widest stripe rose over width 1 while the slowest
// connection at that width kept close to the width-1 goodput.
func stripeScaled(f *Facts) ([]Evidence, bool) {
	width, okW := f.Client("dvrStripeWidthMax")
	one, ok1 := f.Client("stripeWidth1GoodputBps")
	agg, okA := f.Client("stripeMaxWidthGoodputBps")
	slowest, okC := f.Client("stripeMaxWidthConnMinBps")
	if !okW || !ok1 || !okA || !okC || width < 2 || one <= 0 {
		return nil, false
	}
	if agg < one*stripeAggregateGainMin || slowest < one*stripeConnectionFlatRatio {
		return nil, false
	}
	return []Evidence{
		{Signal: "dvrStripeWidthMax", Value: width, Unit: "connections", From: FromClient},
		{Signal: "stripeWidth1GoodputBps", Value: one, Unit: "bps", From: FromClient,
			Comparison: "one connection's goodput"},
		{Signal: "stripeMaxWidthGoodputBps", Value: agg, Unit: "bps", From: FromClient,
			Comparison: "the aggregate at the widest stripe: it rose with the width"},
		{Signal: "stripeMaxWidthConnMinBps", Value: slowest, Unit: "bps", From: FromClient,
			Comparison: "the slowest connection at that width: still about one connection's share"},
	}, true
}

// Row 12: resilient viewer freezes to keyframes repeatedly (docs/24 finding 11).
func carrierQueueOverflow() Rule {
	return Rule{
		ID:       "carrier-queue-overflow",
		Scope:    "viewer",
		Requires: []string{"relay.carrierQueueOverflow"},
		Verdict:  "The carrier drain cannot keep up for this viewer — deltas are dropped BEFORE reaching the reliable stream",
		Action: "Distinct from carrierRecordsDropped (the carrier itself stalled) and from plain " +
			"queue_full (a normal slow viewer). The viewer sees holes in a stream it trusts as in-order.",
		Why: "docs/24 finding 11: the carrier drain cannot keep up, so deltas are dropped BEFORE " +
			"they reach the reliable stream. Distinct from carrierRecordsDropped (the carrier " +
			"itself stalled) and from plain queue_full (an ordinary slow viewer) — this viewer " +
			"sees holes in a stream it is entitled to trust as in-order, which is the worst of " +
			"the three.",
		Eval: func(f *Facts) *Finding {
			overflow, _ := f.Relay("carrierQueueOverflow")
			if overflow == 0 {
				return nil
			}
			return &Finding{
				Severity: SeverityBad, Confidence: 0.9,
				Evidence: []Evidence{
					{Signal: "carrierQueueOverflow", Value: overflow, From: FromRelay},
				},
			}
		},
	}
}

// ReconnectLoopMinSessions is how many consecutive short sessions — every one
// but the last ended by the client's own reconnect — make a reconnect loop.
// Three is two reconnects that did not help, which one transient (a re-home,
// a bad second) does not produce. The read API's loop detector compares
// against this same constant, so the catalogue shows what a verdict used.
const ReconnectLoopMinSessions = 3

// ReconnectLoopMaxSessionMs is how long a session in a loop may last. A
// session that held longer than this was a recovery, not part of a loop.
const ReconnectLoopMaxSessionMs = 60_000

// A viewer reconnecting over and over, each new session re-joining straight
// into whatever ended the last one. The client's watchdogs are right to give
// up on a stalled session; what they cannot see is that the next session
// will stall the same way, because the cause — the path to that viewer, or
// the viewer itself — survives the reconnect. On the timeline this was a
// crowd of short-lived "viewers" (8bac8416ded2, 2026-11-28: one Chrome
// viewer, 18 sessions in three and a half minutes, each killed by the
// stream-path watchdog while the relay shed whole GOPs for it).
func viewerReconnectLoop() Rule {
	return Rule{
		ID:       "viewer-reconnect-loop",
		Scope:    "broadcast",
		Requires: []string{"client.reconnectLoopSessions", "client.reconnectLoopSpanMs"},
		Verdict:  "A viewer is stuck in a reconnect loop — each reconnect re-joins straight into the failure that ended the last",
		Action: "Open the broadcast timeline: the looping viewer is one lane, each reconnect marked with its reason, " +
			"and the relay's drops for that viewer under it. Reconnecting cannot fix a cause that survives it.",
		Why: "One participant, many short sessions, each ended by the client's own reconnect. One reconnect is " +
			"the mechanism working; a run of them means the cause outlives the session — the viewer's path or " +
			"device, not the transport session that was torn down. Sessions are joined into participants by the " +
			"client's chain ID, or, for clients that send none, by an unambiguous end-to-start gap.",
		Thresholds: []Threshold{
			{Name: "ReconnectLoopMinSessions", Value: ReconnectLoopMinSessions, Unit: "sessions", Note: "consecutive short sessions ended by reconnecting, counting the one the last reconnect landed in"},
			{Name: "ReconnectLoopMaxSessionMs", Value: ReconnectLoopMaxSessionMs, Unit: "ms", Note: "a session longer than this ends a loop: it held"},
		},
		Eval: func(f *Facts) *Finding {
			sessions, _ := f.Client("reconnectLoopSessions")
			if sessions < ReconnectLoopMinSessions {
				return nil
			}
			span, _ := f.Client("reconnectLoopSpanMs")
			ev := []Evidence{
				{Signal: "reconnectLoopSessions", Value: sessions, Unit: "sessions", From: FromClient, Comparison: "in one participant, back to back"},
				{Signal: "reconnectLoopSpanMs", Value: span, Unit: "ms", From: FromClient},
			}
			if n, ok := f.Client("reconnectLoopViewers"); ok && n > 1 {
				ev = append(ev, Evidence{Signal: "reconnectLoopViewers", Value: n, From: FromClient, Comparison: "viewers looping; the longest loop is cited"})
			}
			if reason, ok := f.Text("reconnectLoopReason"); ok && reason != "" {
				count, _ := f.Client("reconnectLoopReasonCount")
				ev = append(ev, Evidence{Signal: "reconnectLoopReason", Value: count, Text: reason, From: FromClient, Comparison: "reconnects giving this reason"})
			}
			conf := 0.7
			action := ""
			shed, haveShed := f.Relay("reconnectLoopGopsShed")
			if haveShed {
				ev = append(ev, Evidence{Signal: "reconnectLoopGopsShed", Value: shed, From: FromRelay, Comparison: "whole GOPs the relay shed for this viewer (carrier queue overflow)"})
				if kf, ok := f.Relay("reconnectLoopKeyframesDropped"); ok {
					ev = append(ev, Evidence{Signal: "reconnectLoopKeyframesDropped", Value: kf, From: FromRelay})
				}
				if pods, ok := f.Text("reconnectLoopPods"); ok && pods != "" {
					ev = append(ev, Evidence{Signal: "reconnectLoopPods", Text: pods, From: FromRelay, Comparison: "the relay pods the loop's sessions landed on"})
				}
				conf = 0.8
				if shed > 0 {
					conf = 0.9
					action = "The relay shed whole GOPs for this viewer: its reliable path cannot carry the stream, so " +
						"every reconnect re-joins into the same backlog. Datagrams or DVR delivery, or a lower ladder " +
						"rung, will hold where reconnecting will not. Open the broadcast timeline for the viewer's lane."
				}
			}
			return &Finding{Severity: SeverityBad, Confidence: conf, Evidence: ev, Action: action}
		},
	}
}

// Row 13: broadcaster shows fewer viewers than expected (R18).
func viewerCountGap() Rule {
	return Rule{
		ID:       "viewer-count-gap",
		Scope:    "broadcast",
		Requires: []string{"relay.viewersGlobal", "relay.subscribersFleetTotal"},
		Verdict:  "Edge report / aggregation gap — the origin's global count is below the fleet's actual subscribers",
		Action:   "Check the origin's edgeSessions against the edges' subscribers, and edge logs for re-attach churn.",
		Why: "R18's count, disagreeing with itself across the fleet: the origin's global figure is " +
			"below what the edges actually hold. An aggregation or edge-report gap, and at " +
			"replicas 1 it cannot fire at all.",
		Eval: func(f *Facts) *Finding {
			global, _ := f.Relay("viewersGlobal")
			fleet, _ := f.Relay("subscribersFleetTotal")
			if fleet == 0 || global >= fleet {
				return nil
			}
			return &Finding{
				Severity: SeverityWarn, Confidence: 0.85,
				Evidence: []Evidence{
					{Signal: "viewersGlobal", Value: global, From: FromRelay, Comparison: "below the fleet total"},
					{Signal: "subscribersFleetTotal", Value: fleet, From: FromRelay},
				},
			}
		},
	}
}

// Row 14: DVR viewer (R21) freezes despite ring-backed delivery.
func dvrRingOutlived() Rule {
	return Rule{
		ID:       "dvr-ring-outlived",
		Scope:    "viewer",
		Requires: []string{"relay.dvrResyncs"},
		Verdict:  "Stalls are outliving the ring — the cursor fell off the tail",
		Action: "Raise -dvr-window, or accept it: covering a stall S with buffer B needs B/(B-S)x " +
			"burst bandwidth, so the buffer must strictly EXCEED the stall.",
		Why: "An R21 DVR viewer freezing despite ring-backed delivery: the cursor fell off the " +
			"tail. The playbook's own caveat is encoded here — LAG alone is the feature working " +
			"exactly as designed, and resyncs are the mode's only real frame loss.",
		Eval: func(f *Facts) *Finding {
			resyncs, _ := f.Relay("dvrResyncs")
			if resyncs == 0 {
				return nil
			}
			ev := []Evidence{{Signal: "dvrResyncs", Value: resyncs, From: FromRelay}}
			// The playbook's own caveat, encoded: lag with resyncs FLAT is the
			// mode working exactly as designed, not a fault.
			if lag, ok := f.Relay("dvrLagMs"); ok {
				ev = append(ev, Evidence{
					Signal: "dvrLagMs", Value: lag, Unit: "ms", From: FromRelay,
					Comparison: "lag alone is the feature; resyncs are the mode's only frame loss",
				})
			}
			return &Finding{Severity: SeverityWarn, Confidence: 0.85, Evidence: ev}
		},
	}
}

// Beyond the 14 rows: docs/20 finding 8's concealment-vs-overflow ratio, which
// took a human noticing two counters together. Institutionalizing it is
// exactly what D6 says new rules are for.
func audioOverflowLatch() Rule {
	return Rule{
		ID:       "audio-overflow-latch",
		Scope:    "viewer",
		Requires: []string{"client.audioOverflowDrops", "client.audioPacketsReceived"},
		Verdict:  "Audio overflow latch — the buffer is shedding real audio and replacing it with silence",
		Action: "docs/20 finding 8: overflow drops that cannot lower the depth, concealed by silence " +
			"that re-adds it. Check gapsConcealed against overflowDrops and the context sample rate.",
		Why: "docs/20 finding 8, institutionalized. Overflow drops that cannot lower the buffer " +
			"depth, concealed by silence that re-adds it — the buffer sheds real audio and " +
			"replaces it with nothing. It took a human noticing two counters together; the ratio " +
			"of concealment to overflow is what made it legible, so both ride the evidence.",
		Thresholds: []Threshold{
			{Name: "audioOverflowLatchRatio", Value: audioOverflowLatchRatio, Unit: "ratio", Note: "overflow drops as a share of arrivals that indicates the latch"},
			{Name: "packetFloor", Value: 50, Unit: "packets", Note: "below this there is not enough audio to judge"},
		},
		Eval: func(f *Facts) *Finding {
			drops, _ := f.Client("audioOverflowDrops")
			received, _ := f.Client("audioPacketsReceived")
			if received < 50 || drops < received*audioOverflowLatchRatio {
				return nil
			}
			ev := []Evidence{
				{Signal: "audioBuffer.overflowDrops", Value: drops, From: FromClient, Comparison: "share of arrivals"},
				{Signal: "audioPacketsReceived", Value: received, From: FromClient},
			}
			// The RATIO of concealment to overflow is what identified the
			// original bug; carrying both is what makes the evidence legible.
			if concealed, ok := f.Client("audioGapsConcealed"); ok {
				ev = append(ev, Evidence{Signal: "audioBuffer.gapsConcealed", Value: concealed, From: FromClient})
			}
			return &Finding{Severity: SeverityWarn, Confidence: 0.6, Evidence: ev}
		},
	}
}
