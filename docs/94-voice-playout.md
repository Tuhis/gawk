# R90 — Room voice playout that conceals (docs/94)

**Status**: implemented 2026-11-28 (VO0–VO4), from a measurement of one
speaker in a room on the reference deployment (§3). Owner decision OD1 the
same day. Open: VO5, the owner's pass by ear on real devices (§8). `VO` =
voice playout.

This changes `gawk-app` only: how a browser plays the voice it receives. It
adds a second wasm built from pinned source, libopus's decoder
(`gawk-app/opus/`). The wire, the relay, the bridge and what a browser
*sends* don't change.

---

## 1. Why

A listener in the browser heard one speaker "breaking a bit". The same
speaker was clean to everyone listening in the Mumble app, and other
speakers were clean in the browser. docs/80 §12.6–§12.8 fixed three causes
of this for the same kind of speaker; it was better and still not right.

His packets arrive in irregular clumps, 40–90 ms late against their own
seq clock in an ordinary sentence and 137–161 ms a few times in five
minutes, with **no loss** (§3). Mumble's client hides that. Ours could
not, for three reasons:

1. **The cushion had no margin.** It was the worst lateness measured so
   far plus 20 ms, so every new worst ran it dry.
2. **Running dry was a cut.** WebCodecs decodes a packet when it arrives
   and has no concealment call (docs/80 §12.6, "Not done"). A jitter buffer
   behind it holds PCM; when it is empty there is nothing to play but
   silence, and the edges click.
3. **Short pauses stretched.** His talk gate closes for 0–100 ms inside
   sentences, as everyone's does. Each time, playback rebuilt its cushion
   from the queue's depth at that instant, which for a bursty sender is
   well under the target, so a pause the sender never made audible became
   one.

### Milestone acceptance criteria

| Goal | Verified by |
|---|---|
| A late run of packets shorter than the concealment budget plays with no silence | `voicePlayout.test.ts` "a short late run is covered without any silence" |
| A lost packet is concealed in place and the timeline holds | "conceals a lost packet in place and keeps the timeline" |
| Packets that were only stuck all still play; the delay that grew comes back out without a skip | "holds a stalled transmission…", "conceals while a late clump is on its way…" |
| A speaker's recurring lateness is learned and then costs nothing; one late run on its own is not chased | "does not chase one late run, but covers a peak that comes back", "learns a bursty speaker's lateness…" |
| A pause between transmissions plays as the sender made it | "plays the sender's pause between transmissions…", "places a transmission whose seq restarted by its arrival" |
| Every transmission still decodes on a reset decoder with Mumble's fades (docs/80 §12.8) | "decodes each transmission on a reset decoder…", "fades a transmission in…" |
| The measured speaker's captured packets play with no silence inside a transmission | §9.2, the replay |
| Voice never fails to play because the worklet could not start | `voicePlayoutEngine.test.ts` "falls back to WebCodecs, never fails" |
| The committed `opus.wasm` is what the pinned source builds | CI job `opus` |

## 2. Owner decision (2026-11-28)

| | Decision |
|---|---|
| OD1 | **Do both**: fix the existing path's cushion, pauses and dropout edges (it stays as the fallback), and build the packet buffer with libopus decoding at playout. Measure with injected stalls before shipping. |

## 3. VO0 — what was measured

A listen-only participant joined the room three times through the public
relay, as a browser does, and recorded each VoiceFrame's arrival time,
speaker, seq, end flag and size: about eight minutes, **no audio kept**. A
headless Chromium ran the shipping app in the same room for 150 s with the
worklet's reports and decoder timings hooked.

| | the bursty speaker (web client, Linux) | another web speaker |
|---|---|---|
| Inter-arrival p50 / p90 / p99 | 6 / 28 / 55 ms | 10 / 11.5 / 16 ms |
| Lateness per transmission, p50 / p90 / max | 51 / 71 / 161 ms | 6 / 10 / 15 ms, one 153 ms |
| Clump sizes | 1–8 packets | 1, rarely 2 |
| Packets lost in 5 min | 0 of 7,700 | 0 of 8,300 |
| Pauses between transmissions under 100 ms | 12 of 66 | 14 of 68 |

Later the same evening he spoke from the native Mumble client instead:
55 / 113 / 115 ms. docs/80 §12.6 measured the same shape from a native
Linux client a month earlier. The pattern is irregular, not a fixed audio
buffer period. Whether it is his network or his machine is not known and
does not change the fix: a listener has to cope with it either way.

Replaying the captured timings through the real `VoicePlayback` and
`AudioJitterBuffer` on a virtual clock gave four dropouts of 15–34 ms in
99 s of his speech and five of 35 short pauses stretched by more than
30 ms (§9.2, "0.65"); the real browser agreed (three dropouts against four
over the same stretch).

## 4. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **Packets are buffered and decoded at playout, in an AudioWorklet.** One `gawk-voice-playout` node on the room's voice bus takes every speaker's packets as they arrive, keeps them per speaker ordered by seq, and decodes each when its turn to play comes. | Concealment needs the decoder to be asked for audio *when a packet is missing at playout*. That is only possible if decoding happens then, which WebCodecs cannot do. The audio thread is also the one place that never waits on React, and it measures a packet's arrival against the clock that will play it, so a listener's own main-thread stalls are learned as lateness like any other. |
| D2 | **libopus 1.5.2's decoder, built to wasm in `gawk-app/opus/`**, committed and rebuilt in CI with a byte comparison: `build.sh`, the pins (tarball sha256 `65c1d2f7…`, the same digest-pinned `emscripten/emsdk:4.0.10` as RNNoise), Xiph's `COPYING`, and `gawk_opus.c`. | docs/81 D2's shape, for the same reasons: the app build, its Dockerfile, the dev stack and vitest need no Emscripten, and a hand-edited binary fails CI. Two builds on one host were byte-identical. |
| D3 | **One binary: scalar float, `-O3 -flto`, `-sSTANDALONE_WASM --no-entry`, fixed 4 MB memory, no JS glue, imports nothing.** `gawk_opus.c` exports five fixed-arity functions (`gawk_dec_create`, `_destroy`, `_reset`, `_decode`, `gawk_packet_samples`) because `opus_decoder_ctl` is variadic. No DRED, deep PLC or OSCE. 160 kB, 75 kB gzipped; fetched when someone joins voice, once per page. | A module with no imports instantiates synchronously in the worklet. Decoding costs 0.07 ms per 10 ms frame in Node on the build host: under 1 % of real time per speaker, so no SIMD build and no watchdog. Deep PLC needs megabytes of weights for a gain nobody has asked for. |
| D4 | **A speaker's packets sit on a timeline.** A packet's place is its seq × 10 ms from where the speaker's timeline began. A new transmission whose seq carried on from the last one within 250 ms of the time that passed keeps the timeline, so the pause plays as the sender made it (a gawk web speaker's seq counts through pauses). A seq that restarted (a Mumble client's, at every transmission) says nothing, so that transmission is placed as late as the speaker's last packet was. | The fix for §1's third cause. Depth says how much audio is queued, not how late the sender is running; the timeline separates the two. |
| D5 | **A missing packet is concealed two ways.** If a later packet of the same transmission is already buffered, the missing one is *lost*: one frame is concealed and the timeline moves on (with the very next packet in hand libopus decodes its in-band FEC when it has any). If nothing is buffered, the next packet is *late*: a frame is concealed **without** moving on, so the packet still plays when it comes and the delay has grown by what was concealed. | Late is the case this milestone exists for: nothing was lost, so nothing should be dropped. Lost is what a listener on a bad link needs. |
| D6 | **Concealment for a late packet is budgeted at 120 ms**, fading linearly to quiet over it. After that the speaker is silent, held at their place for up to 1 s; packets that arrive in that time all play. Past it the transmission is taken as over. | Opus's concealment of 10 ms CELT frames is convincing for a few frames and a drone after many. 1 s covers a Wi-Fi roam; a transmission whose terminator was lost must not hold the next one back for longer. |
| D7 | **The delay comes back out by removing pitch periods.** When a speaker has more buffered than their target plus 20 ms, the playout takes one pitch period (2.5–12.5 ms, found by normalised cross-correlation of 20 ms of decoded audio against itself, accepted at 0.7 or better, 0.5 when more than 100 ms over) out of what it just decoded, cross-faded over 5 ms: at most one per 60 ms, every frame when more than 100 ms over. Near-silence can lose up to 10 ms at once. | Speeding up without changing pitch, as WebRTC's NetEq does. A tone through it shows no break (§5's tests assert it). The alternative, dropping a frame, is a click. |
| D8 | **The target delay follows the speaker's lateness.** Lateness is a packet's (arrival − place) above the least seen in the last 5–10 s. The target is 20 ms over the larger of (a) the 0.98 quantile of a forgetting histogram of it (0.999 per packet) and (b) the **second-highest peak** among the speaker's late runs in their last 3000 packets, inside 30–400 ms, and at least 60 ms for a speaker's first 50 packets. It is kept per speaker for the voice session, across the 10 s idle release. | A quantile alone sat under his peaks: 11 concealments in 99 s (§9.1). The highest peak alone would chase one stall for half a minute at every listener's cost, when Opus conceals one stall for nothing. The second-highest says "this keeps happening". |
| D9 | **Delay is corrected in pauses for free.** A transmission after a pause starts when its first packet's place plus the fastest path plus the target comes round, so too much delay shortens the pause and too little lengthens it. A pause is never played shorter than 30 ms or than it was. | The classic adjustment; inaudible. Mid-speech, growing is left to D5 and shrinking to D7. |
| D10 | **Each transmission starts on a reset decoder and fades as Mumble's does** (`OPUS_RESET_STATE`; `sin(i·π/2N)` in on its first frame and out on its end-flagged last). | docs/80 §12.8, unchanged in substance. |
| D11 | **The main thread only routes.** `VoicePlayout` posts each frame to the node as its own copy, keeps the speaking indicators (from arrivals, as before), the bounded speaker set and the idle release, and sends each speaker's volume. It posts nothing while the room's AudioContext is not running. | A suspended context's clock stands still: every packet would seem to arrive at the moment it resumed. |
| D12 | **The worklet reports** each speaker's counters every 500 ms and on request (`PlayoutSpeakerStats`: buffered, target, lateness, and ms decoded, lost, concealed-late, silent, removed). `VoicePlayout.stats()` keeps the last report. | The numbers §9 is made of, from the shipping code. Not yet in telemetry or the stats overlay (§7). |
| D13 | **Fallbacks, never a failure.** If `opus.wasm` cannot be fetched or compiled, the node cannot be built, or the worklet reports an error at any time, the WebCodecs path (`VoicePlayback`) takes over for the rest of the voice session. Until the node is ready frames are not played (the speaking indicators already work). | docs/81 D13's rule. The window before ready is the fetch of a cached 75 kB asset. |
| D14 | **The WebCodecs path is fixed as far as it can be**: the cushion is 1.5× the measured lateness, under a 300 ms ceiling (was 150); a new spurt whose predecessor is still playing gets the sender's pause as silence behind it and keeps its cushion instead of rebuilding it; and a voice sink's worklet fades over 3 ms into a queue that runs dry and back in. | It is what plays if D13 ever fires. The pause fix only helps while the queue still holds audio, which is the short flap; a queue that ran dry still rebuilds (§9.2). |
| D15 | **Licence**: libopus is BSD-3-Clause. `gen-notices.py` gains a hand-listed entry beside RNNoise's, so `gawk-app/THIRD-PARTY-NOTICES.md` names it. | As docs/81 D19. |

## 5. Architecture

```
bridge ──VoiceFrame datagrams──▶ VoiceSession ──▶ VoicePlayout (main thread)
                                                    │  speaking indicators, speaker set, volumes
                                                    ▼  {speaker, seq, end, opus}  (port, transferred)
                                   gawk-voice-playout (AudioWorklet, one node)
                                     per speaker: packets by seq ─▶ libopus (wasm) ─▶ PCM
                                                  lateness ─▶ target delay
                                                  conceal · hold · remove pitch periods
                                     mix at 48 kHz ─▶ context rate ─▶ voice bus ─▶ limiter ─▶ speakers
```

Files: `voicePlayout.ts` (the processor source and its protocol),
`voicePlayoutEngine.ts` (`VoicePlayout`), `opusDecoder.ts` and
`wasmModule.ts` (the loader), `gawk-app/opus/` (the build). The processor's
tests run its source in a fake worklet scope with the real `opus.wasm` and
real Opus packets (the bridge's 440 Hz fixture: a break in a tone is
exactly measurable).

## 6. Risks

- **Opus concealment on speech was not judged by ear.** The tests prove a
  tone stays whole and the counters prove nothing is cut; how a concealed
  40 ms of this speaker sounds is VO5's question. Mumble uses the same
  call on the same packets.
- **Pitch-period removal on speech** likewise: correct on a tone, gated on
  a 0.7 correlation, not listened to.
- **Safari and iOS were not run.** The worklet uses nothing RNNoise's does
  not already use there (a Module in `processorOptions`, synchronous
  instantiation). Chrome for Testing 159 and Firefox 159 give identical output
  through an `OfflineAudioContext`; headless Firefox on the build host
  could not start a live AudioContext, so its live run is VO5's too.
- **A speaker with recurring 300 ms stalls gets a 320 ms delay** (§9.2).
  That is the decision D8 makes; the ceiling is 400 ms.

## 7. Out of scope

- Enabling Opus in-band FEC on gawk's own senders (the decoder side is
  here; it costs bitrate and needs its own measurement).
- Playout counters in telemetry or the stats overlay.
- Moving a web speaker's encode and send off the main thread, in case the
  clumps are made there.
- `voicePlaybackSupported()` still asks for `AudioDecoder`, which only the
  fallback needs.

## 8. Chunks

| Chunk | What | Acceptance |
|---|---|---|
| VO0 | Measure the speaker and replay the capture | §3; done |
| VO1 | `gawk-app/opus/`: build, pins, CI job, notices, the image smoke check | CI `opus` rebuilds byte-identical; `opusDecoder.test.ts` (no imports, the five exports); the smoke job finds `opus.wasm` gzipped as `application/wasm` |
| VO2 | The playout processor (D4–D10, D12) | `voicePlayout.test.ts`, every row of §1's table |
| VO3 | `VoicePlayout`, the loader, the fallback (D11, D13) | `voicePlayoutEngine.test.ts`; `e2e/voice.mjs` still passes |
| VO4 | The WebCodecs path's fixes (D14), test-first | `voicePlayback.test.ts` "tells the sink the sender's pause", "leaves room over the measured lateness"; `audio-buffer.test.ts` "re-anchor with the sender's pause"; `audioSink.test.ts` "declick" |
| VO5 | The owner listens: the measured speaker in Chrome, Firefox and Safari, and on a phone | Not run |

## 9. Results (2026-11-28)

### 9.1 Choosing the target (D8)

The bursty speaker's 99 s, replayed through the processor with real Opus
packets (synthetic speech, 10 ms frames) at the captured timings:

| Target | Times a late packet was concealed | Concealed | Target, median |
|---|---|---|---|
| 0.98 quantile + 20 ms | 11 | 270 ms | 80 ms |
| That, or the second-highest recurring peak + 20 ms | 4 (10, 20, 40, 40 ms) | 110 ms | 106 ms |

### 9.2 Old path, fixed path, new path

The same replay for all three: "0.65" is the shipped WebCodecs path, "D14"
that path with its fixes, "playout" the worklet. Captures are trimmed of
their last 3 s (the probe leaving). Stalls are injected by holding every
packet that would arrive in a window and releasing them together at its
end. A *cut* is silence inside a transmission; *concealed* is Opus PLC in
place of a late packet; *silence* is what is left after the 120 ms budget.

| Speaker, speech | Timing | 0.65: cuts | D14: cuts | playout: silences | playout: concealed | playout: target |
|---|---|---|---|---|---|---|
| bursty, 99 s | as captured | 4 (53 ms) | 1 (5 ms) | 0 | 4 times, 110 ms | 106 ms |
| | + a 150 ms stall every 10 s | 7 (185 ms) | 3 (104 ms) | 0 | 5 times, 290 ms | 175 ms |
| | + a 300 ms stall every 10 s | — | — | 1 (113 ms) | 6 times, 350 ms | 320 ms |
| | + a 600 ms stall every 20 s | — | — | 5 (1393 ms) | 18 times, 810 ms | 350 ms |
| | 2 % of packets lost | — | — | 0 | 206 lost frames concealed in place | 106 ms |
| bursty, 36 s | as captured | 4 (64 ms) | 2 (3 ms) | 0 | 3 times, 70 ms | 103 ms |
| | + a 150 ms stall every 10 s | 7 (142 ms) | 3 (38 ms) | 0 | 3 times, 140 ms | 184 ms |
| steady, 135 s | as captured (one 153 ms hiccup) | 2 (107 ms) | 2 (99 ms) | 0 | 2 times, 120 ms | 35 ms |
| | + a 150 ms stall every 10 s | 11 (350 ms) | 3 (213 ms) | 0 | 3 times, 250 ms | 165 ms |
| | + a 300 ms stall every 10 s | — | — | 2 (273 ms) | 4 times, 300 ms | 315 ms |
| steady, 75 s | as captured | 3 (36 ms) | 3 (36 ms) | 0 | 1 time, 30 ms | 30 ms |
| | + a 150 ms stall every 10 s | 11 (271 ms) | 5 (139 ms) | 0 | 2 times, 190 ms | 167 ms |

- **As captured, the playout never cuts.** What the old path cut it
  conceals, a few times a minute for the bursty speaker and at about the
  delay he had before (the 0.65 cushion's median was 88 ms).
- **A stall that recurs is learned from its second occurrence**: of the
  150 ms stalls that fell in speech the playout concealed for the first
  two or three and absorbed the rest; the same for 300 ms, at a 320 ms
  delay. 600 ms is past the ceiling and costs every time.
- **D14 on its own** takes the bursty speaker from four cuts to one or two
  for about 35 ms more delay, and does less for stalls. Its pause fix
  moved stretched pauses from 5 to 4 of 35: most of them had already run
  the queue dry. The playout plays pauses from the timeline (D4).
- "—": the old path's replay model is not valid there (a stall over
  200 ms splits a transmission in it), and it has no notion of a lost
  packet: Chromium's decoder closes the audio up over one.

### 9.3 The real room

The built app, served to a headless Chromium under the production origin
by request interception, listening in the same room for five minutes
(44.1 kHz context, so the resampler ran). The bursty speaker was on his
native Mumble client by then. The counters are the worklet's own, summed
over the speakers' idle releases:

| Speaker | Speech | Lost | Concealed (late) | Silence | Target, median / max |
|---|---|---|---|---|---|
| the bursty speaker (native, 10 ms) | 42.7 s, 33 transmissions | 0 | 150 ms | 16 ms | 120 / 161 ms |
| a native speaker, 10 ms | 71.2 s | 0 | 60 ms | 0 | 55 / 135 ms |
| a native speaker, 20 ms frames | 89.4 s | 0 | 0 | 0 | 35 / 60 ms |

The worklet came up (`ready`), nothing fell back, no packet arrived late
for its place, and the page's main thread stalled for more than 40 ms
three times (118 ms at worst), which the same counters include.

### 9.4 Engines

The processor, `opus.wasm` and the tone fixture through an
`OfflineAudioContext` at 48 kHz and at 44.1 kHz, one packet missing:
Chrome for Testing 159 and Firefox 159 report the same counters (1490 ms decoded,
10 ms concealed) and a 441 Hz tone out. WebKit was not available on the
build host.
