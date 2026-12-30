# R22 — iOS Native Fullscreen via MSE / ManagedMediaSource

Design doc for [ROADMAP R22](../ROADMAP.md#r22--ios-native-fullscreen-via-mse)
(designed 2026-07-23; **MF1–MF4 implemented 2026-07-25 + MF5's
observability/docs half — automated gates green incl. the new Chrome
`MediaSource` playback check; MF5's on-device verification pass is
pending** — see "Implementation status & deviations"). Supersedes the
native-fullscreen tier
of [R16](21-ios-video-fullscreen.md), whose `VideoTrackGenerator` MediaStream
tee was rejected after three on-device passes showed a **black** native player
(docs/21 "U4 findings"). This item makes the iPhone fullscreen button actually
show video — by feeding a hidden `<video>` from a
**`ManagedMediaSource`** (an fMP4 muxer over the already-encoded stream)
instead of a MediaStream, and calling the same `webkitEnterFullscreen()` R16
already wires up.

R16 evaluated MSE as **survey option C and rejected it up front** ("an fMP4
muxer + SourceBuffer buffering fights the sub-500 ms target; a large new
component for a fullscreen button") because the MediaStream tee looked cheaper.
The tee turned out to be **the** thing that doesn't work on iOS WebKit — the
native player cannot present a locally generated `MediaStreamTrack` (docs/21
third-pass verdict). A throwaway spike on a real iPhone (2026-07-23) then
proved the reverse for MSE:

> A `ManagedMediaSource`-backed `<video>` (fMP4 appended via `SourceBuffer`)
> **presents real frames** under `webkitEnterFullscreen()` on iPhone. Both the
> MMS button and a plain-`<video src>` control showed video; neither was black.

So the calculus that rejected option C is inverted by evidence: MSE is now the
*only known-working* native-fullscreen path on iPhone, and its one real
drawback — buffered latency vs. the sub-500 ms target — is confined to the
native-fullscreen view by scoping MSE **parallel** to the untouched WebCodecs
inline path (Decision 1), not as a replacement for it.

Two constraints carry over verbatim from R16 (they were always the right
constraints; only the mechanism was wrong):

1. **On every device with the Element Fullscreen API, nothing changes.**
   Byte-identical: no `<video>` in the DOM, no `ManagedMediaSource`, no muxer,
   no new worker messages. The whole feature stays gated on the *absence* of
   `Element.requestFullscreen` — the iPhone signature. (Sole overlay-only
   exception, unchanged from R16 Decision 9: the Feature Gates section reports
   `NativeVideoFullscreen` on every viewer.)
2. **The WebCodecs/canvas inline path survives untouched.** Paced presentation,
   adaptive offset, and interpolation keep painting the canvas exactly as
   today on iPhone as everywhere. MSE is a *second*, fullscreen-only surface;
   it never replaces the render pipeline (that was the rejected R16 survey
   option B, and MSE-primary-on-iOS is rejected again here for the same
   reason — see Rejected).

## Goal

An iPhone viewer taps fullscreen and gets real, chrome-free native fullscreen
showing the live stream, rotating to landscape like any video app; exiting
returns to the inline viewer seamlessly. Where the codec/capability probes
fail, the button still does something visible (CSS pseudo-fullscreen, which
also keeps interpolation) — the silent no-op stays dead on every device.
Desktop Chrome/Firefox and iPad behavior is untouched. Zero server, wire, and
broadcaster changes.

## Background: why MSE, why now

R16 established every platform fact this item rests on; the short version:

- **iPhone has no Element Fullscreen API.** `HTMLVideoElement.webkitEnterFullscreen()`
  is the only native fullscreen; it needs a **user gesture** and a `<video>`
  at `readyState ≥ HAVE_METADATA`, does not fire `fullscreenchange`
  (`webkitbeginfullscreen`/`webkitendfullscreen` instead), and a
  `display: none` video breaks it. `playsinline` keeps playback inline. All of
  this is already implemented in `useFullscreen.ts` (R16 Decision 2).
- **The viewer paints to an OffscreenCanvas in a worker** (R8 S6), so there is
  no `<video>` for that API to act on — R16 added a hidden one; R22 keeps it
  and changes only what feeds it.

What is new, and what makes option C viable now:

- **`ManagedMediaSource` (MMS) is the MSE variant on iPhone.** MSE only reached
  iPhone in **iOS 17.1** (late 2023), via `ManagedMediaSource` — a
  power/network-aware variant the system paces with `startstreaming` /
  `endstreaming` events and manages buffer eviction for. Plain
  `window.MediaSource` may be `undefined` on iPhone; `window.ManagedMediaSource`
  is the one to feature-detect (fall back to `MediaSource` where only it
  exists, e.g. desktop test harnesses). The API surface —
  `addSourceBuffer` / `appendBuffer` / `SourceBuffer` — is otherwise the same.
- **The WebTransport floor guarantees it.** WebTransport arrived on iOS in
  **Safari 26.4** (docs/21), far above the iOS 17.1 MMS floor — so every iPhone
  that can watch a gawk stream at all has MMS. There is no "can watch but lacks
  MMS" tier, exactly as there was no "lacks `VideoTrackGenerator`" tier.
- **`webkitEnterFullscreen` + MSE is the sanctioned iPhone path.** MMS exists
  on iPhone specifically so adaptive players (YouTube-style) can drive the
  native player, fullscreen included. Unlike a MediaStream source (which the
  native player refused — black), an MSE-backed `<video>` flows through
  WebKit's standard buffered-media decode/present pipeline — the pipeline the
  fullscreen player is built for. **Spike-confirmed on real hardware
  2026-07-23** (see header).
- **We already hold everything to mux.** The viewer worker has the encoded
  H.264 chunks *before* decode (`EncodedVideoChunk` inputs), the keyframe flag,
  and the `DecoderConfig`; `viewer.ts` already sniffs Annex-B vs AVCC and
  parses the avcC/SPS-PPS (`normalizeAvccExtradata`). An fMP4 muxer is a pure
  worker-side transform over data that is already in hand — **zero wire /
  server / broadcaster change** (the R16 scope guarantee, kept).

## The core insight: fork *upstream* of the decoder

R16's tee wrapped the **presented canvas frames** — *downstream* of the
decoder — and wrote them to a `VideoTrackGenerator`. That is post-decode,
locally generated media, and the iOS native player renders it black.

MSE takes **encoded bitstream**. So R22 forks the stream *upstream* of the
decoder — at the reorder buffer's release point, the same in-order,
deduplicated, freeze-on-gap-applied `ReleasedFrame` stream (`reorder-buffer.ts`)
that becomes `EncodedVideoChunk`s for the `VideoDecoder` in `viewer.ts`. The
muxer turns that stream into fMP4 and hands it to the native player, which does
its own decode. **This upstream move is the whole reason MSE renders and the
tee did not** — it is not a tuning difference, it is a different class of
media source.

The cost of taking the encoded stream instead of the presented one: the native
player shows the **real encoded cadence**, not R12's post-decode interpolated
60 fps (interpolated frames never exist as encoded bytes). That is retained for
all normal viewing and given up only inside the native player — see Decision 9.

## Decisions

1. **Parallel tee, not MSE-primary (the architecture; user-confirmed
   2026-07-23).** The WebCodecs/canvas inline path stays byte-identical on all
   platforms. On gated devices only, an MSE-fed hidden `<video>` is armed for
   the native-fullscreen moment. This preserves the sub-500 ms live-edge, R12
   paced/interpolated playback, and the R5 latency metrics for all inline (and
   CSS-pseudo-fullscreen) viewing on iPhone; MSE's buffered latency is confined
   to the native player, a deliberate native mode the user opted into by
   tapping fullscreen. **MSE-primary-on-iOS is rejected**: it would surrender
   all of the above everywhere on iPhone for a one-decode-path simplification
   (see Rejected).

2. **Gate + tiers unchanged; only tier-2's *source* changes.** Reuse R16's
   device gate (`elementFullscreenAvailable()` — absence of
   `Element.requestFullscreen`) and the three-tier `useFullscreen` with its
   `presentationVideo` seam and per-tier state tracking. Tier 2 stays
   `video.webkitEnterFullscreen()` on a ready `<video>`; what changes is that
   the video's media comes from `ManagedMediaSource.appendBuffer` rather than a
   `VideoTrackGenerator` MediaStream `srcObject`. `useFullscreen.ts` needs
   almost no change (the in-gesture `play()` + readyState gate already fit MSE;
   the "paused MediaStream is black" comment updates). Non-gated devices:
   no code path activates.

3. **Fork encoded frames at the reorder-buffer release; mux in the worker.**
   A new pure muxer consumes the `ReleasedFrame` stream and the `DecoderConfig`
   and emits fMP4 segments; it runs in the viewer worker (where the encoded
   frames already live) and posts segments to the main thread as **transferable
   `ArrayBuffer`s**, which the main thread appends to the MMS `SourceBuffer`.
   This mirrors R16's worker-produces / main-thread-consumes split (there:
   generator in worker, track transferred to main) — only the fork point moves
   upstream and the payload is bytes, not a track. The muxer lives at the
   worker-shell level beside the render sink, so it survives pipeline
   attempts/reconnects (R16 Decision 4's lifecycle, reused).

4. **The fMP4 muxer handles both wire formats and assumes no B-frames.**
   - *Init segment* (`ftyp` + `moov` with one AVC `trak`): the `avcC` comes
     from the `DecoderConfig` extradata when present (AVCC path — browser
     broadcaster); when extradata is empty (Annex-B path — the native Linux
     broadcaster, docs/19, in-band SPS/PPS at every IDR) the muxer extracts
     SPS/PPS from the keyframe's NALs and synthesizes the `avcC` itself. Visual
     dimensions come from the **SPS**, honoring docs/01 ("trust the bitstream,
     not metadata").
   - *Media segments* (`moof` + `mdat`, one per frame or per GOP): Annex-B
     start codes are rewritten to length-prefixed AVCC NAL units for the
     `mdat`; AVCC input is already length-prefixed. Because the protocol
     guarantees **no B-frames** (decode order == presentation order — a
     long-standing gawk invariant, docs/19), per-sample composition offsets are
     zero (`CTS == DTS`) and `baseMediaDecodeTime` advances monotonically off
     the frame timestamps. The µs timestamps map to a fixed movie timescale.
   - The muxer is DOM-free and golden-vector tested (the wire-test culture): a
     committed encoded slice produces byte-stable fMP4 whose box structure is
     asserted, and — the load-bearing automated proof — **plays in a Chrome
     `MediaSource` `<video>`** (Decision 10).

5. **Arm at `watching`; keep the video loaded-and-paused near live until the
   in-gesture play.** `webkitEnterFullscreen` must run inside the user gesture
   on a video that already has media, and the arm chain (create MMS → add
   SourceBuffer → append init + first GOP → metadata) is async — so pre-arm, as
   R16 Decision 5 concluded. On gated + capable devices, at `watching` the
   worker starts muxing and the main thread creates the MMS and keeps the
   hidden `<video>` **loaded but paused at the live edge** (ready, not
   presenting at full rate), so continuous dual-decode is avoided while the
   fullscreen tap always finds ready media. The in-gesture tier-2 handler seeks
   to the live edge, `play()`s, and `webkitEnterFullscreen()`s. **Pre-registered
   thermal escape hatches** (decided by MF5's on-device measurement, not up
   front): (a) defer the arm to the first control-revealing tap (every
   fullscreen tap on touch is normally preceded by one); (b) suspend the inline
   WebCodecs decode while native fullscreen is active (the canvas is invisible
   under the system player; exit resyncs to the next keyframe, ≤ one 500 ms
   GOP). Both are optimizations, not v1 scope.

6. **Live-edge management leans on MMS's managed buffering.** Appends are paced
   by MMS `startstreaming` / `endstreaming` (the system also evicts old
   buffered ranges, which keeps a long session bounded). *(Revised 2026-11-06:
   on iPhone it did not evict enough — 21 s held at 3360×2100 — so the
   presenter now prunes every MediaSource to a byte budget; see "Pruning: a
   byte budget, cut at a keyframe" below.)* The video is kept near
   live by seeking to `buffered.end` on play and a small catch-up if it drifts.
   Mid-stream config changes (R4/R13 resolution steps, codec pin) emit a fresh
   init segment (or `SourceBuffer.changeType` on a codec change); a broadcaster
   restart / frameID wrap resets the muxer and re-inits, driven by the reorder
   buffer's existing restart/backwards-keyframe signals. Native fullscreen
   therefore sits at MSE-buffer depth behind live — accepted, and measured
   inline-vs-fullscreen in MF5.

7. **Delete the R16 tee / generator / MediaStream path.** R22 removes
   `TeeRenderSink`, the `VideoTrackGenerator` arming, the `presentationTee`
   init flag, the `presentationTrack` transfer, and the MediaStream `srcObject`
   wiring — the exact cleanup R16's U4 verdict left pending in BUGS.md. What
   survives and is reused: the hidden `<video>` element and its hiding rules
   (R16 Decision 6), the gate, the `useFullscreen` tiers, and the
   `NativeVideoFullscreen` feature gate. The plumbing behind the video element
   is swapped from "presented-frame tee" to "encoded-frame muxer + MMS".

8. **Feature Gates / overlay reuse.** The `NativeVideoFullscreen` gate stays;
   `active` now means "MMS armed + capability probe passed." The R16 tee
   diagnostics (`presentationSurface.teedFrames`/`teeErrors`,
   `elementContentPeak`, the "Content sample" row) are replaced by MSE ones:
   `SourceBuffer` buffered depth, appended-segment count, append errors, video
   `readyState`/`paused`, and the inline-vs-fullscreen live-edge delta. The
   iPhone-reachable **Native Fullscreen** overlay section (visible rows on gated
   devices, since the Feature Gates tooltip is useless on a phone) carries over.

9. **Interpolation is retained inline, given up only in the native player
   (answer to the 2026-07-23 question; "good to have, not must have").**
   R12 interpolation is a post-decode, canvas-render-time synthesis; those
   frames are never encoded, so the native MSE player shows the true encoded
   cadence. Inline viewing and CSS pseudo-fullscreen keep interpolation on
   iPhone as everywhere — so the only view without synthesized mid-frames is the
   native system player, where seeing the real stream is fine. **Optional, not
   scoped**: a user preference to prefer CSS pseudo-fullscreen (interpolated,
   full-viewport) over the native player; default is native (it is the
   requested feature). If the broadcaster sends true 60 fps, the native player
   shows real 60 fps — interpolation only ever mattered when encoded cadence <
   display Hz.

10. **CI coverage in Chrome `MediaSource`; native presentation manual.** The
    muxer's correctness — valid fMP4 that decodes and presents — is verifiable
    in **headless Chrome**, which has `MediaSource` and plays fMP4/H.264, even
    though `webkitEnterFullscreen`'s native *presentation* is iPhone-only. The
    R20 tier-1 harness gains a **standalone** step that drives the production
    muxer and presenter *modules* — committed fixture in, a Chrome `<video>`
    out — and asserts frames present (`requestVideoFrameCallback` fires,
    `currentTime` advances). It is a component proof that happens to run in a
    real browser, **not a run of the viewer surface**: the viewer under Chrome is
    ungated, so it never builds a muxer at all. The iPhone-specific native-player
    rendering stays manual (MF5) — the spike already settled that — and so does
    everything the boundary below names. This is R20's "browser E2E where
    possible, platform-specific manual" split.

    **Where that coverage stops** (recorded after MF5 pass 1, because a green
    Chrome check reads as more than it is): the check imports the muxer and
    presenter directly and **never goes through the device gate** — the gate is
    the *absence* of `Element.requestFullscreen`, which Chrome has, so in the
    production viewer under Chrome `gated` is false and no R22 code runs at all
    (Decision 1's byte-identity guarantee; the tier-1 viewer scenario therefore
    proves nothing about this path, by design). The gate is not stubbed here, it
    is simply off the path — and elided with it are arm-at-`watching`, the
    worker/postMessage crossing, the audio probe firing off the stats tick,
    `useFullscreen`'s tier selection and the audio handoff, all of which are
    covered by jsdom tests against the connection seam instead. Two further gaps
    are structural rather than deferrable: **Chrome has no
    `ManagedMediaSource`** (verified), so MMS `streaming` parking, MMS's own
    eviction, and the `srcObject`-with-MediaSource wiring are unexercised (Chrome
    takes the object-URL fallback) — which is why open finding 5 below cannot be
    caught in CI; and **WebKit's pause-and-fire-`ended` on an MSE underrun is
    definitionally what Chrome does not do**, which is exactly why finding 1
    shipped with every check green.

11. **Scope boundaries.** Viewer-client only: zero server/wire/broadcaster
    changes; `#/debug/*` untouched; the main-thread pipeline fallback gets tier
    3 only (the muxer lives in the worker like R16's generator, and iOS is
    confirmed on the worker path — a muxer bridge for a path iOS never takes is
    complexity for nobody). **H.264 only in v1**: `isTypeSupported` for VP8/VP9
    fMP4 on iOS is unreliable and the muxing differs, so a VP-codec broadcaster
    (rare — a Firefox broadcaster) viewed on iPhone probes false and falls back
    to CSS pseudo-fullscreen. The Chromium and native-Linux broadcasters both
    send H.264 — the covered path. Known, inherited limitation: native
    fullscreen shows the **system** player UI, so gawk's overlay/menu/stats are
    unreachable there (available inline); the system pause button pauses a live
    stream and resuming seeks back to live.

## End-to-end path (gated devices only)

```
viewer worker (existing R8/R10/R12 pipeline, unchanged upstream):
  transport → reassemble → ReorderBuffer.release (in-order, freeze-on-gap)
    ├─ EncodedVideoChunk → VideoDecoder → PacedPresentationSink → OffscreenCanvas
    │     (inline surface — byte-identical, keeps pacing + interpolation)
    └─ armed: ReleasedFrame + DecoderConfig → fMP4 muxer   [new, worker-side]
          → fMP4 init/media segments ──transfer──▶ main thread

main thread (ViewerScreen, gated devices while watching):
  ManagedMediaSource ← appendBuffer(segment)   (paced by startstreaming/endstreaming)
    └─ hidden <video playsinline muted> ← srcObject = mms  (loaded, paused near live)
         fullscreen tap → tier 2: seek-to-live → play() → video.webkitEnterFullscreen()
                          (not ready / throws → tier 3: CSS pseudo-fullscreen)
         state: webkitbeginfullscreen / webkitendfullscreen → isFullscreen
```

Non-gated devices: none of the above exists; tier 1 (`requestFullscreen`) is
the entire feature, exactly as today.

## Direction survey

| Option | Sketch | Verdict |
|--------|--------|---------|
| **Parallel MSE tee (fork encoded → MMS → hidden `<video>`)** | Inline WebCodecs/canvas untouched; a worker-side fMP4 muxer feeds an MMS `<video>` armed only for native fullscreen | **Chosen** — the only source type that renders under `webkitEnterFullscreen` on iOS (spike), inline latency/smoothing preserved, non-iPhone byte-identical, deletes the dead R16 tee |
| MSE-primary on iOS | The MMS `<video>` is the whole viewer surface on iPhone; drop WebCodecs/canvas there | Rejected — surrenders paced playout, interpolation, and live-edge/TimeSync control *everywhere* on iPhone; buffered latency fights sub-500 ms; a large iOS-vs-rest divergence for a one-decode-path win |
| R16 `VideoTrackGenerator` MediaStream tee | Tee presented canvas frames into a generator track → `<video>` | Rejected by evidence — black across three on-device passes (docs/21); the native player can't present a locally generated MediaStream |
| CSS pseudo-fullscreen only | The current shipping fallback | Kept as the fallback tier (and the interpolation-preserving option), not the goal — browser chrome stays, no system-video affordances |

## Status

| Chunk | Scope | Acceptance criteria | Status |
|-------|-------|---------------------|--------|
| **MF1** | **fMP4 muxer (pure, worker-side, test-first)** — init segment (`ftyp`/`moov`/`avcC`) from `DecoderConfig`; SPS/PPS + dimensions from the bitstream on the empty-extradata Annex-B path; media segments (`moof`/`mdat`) with Annex-B→AVCC length-prefixing; `CTS == DTS` (no B-frames); monotonic `baseMediaDecodeTime`; fresh init segment on config change | DOM-free module; golden-vector byte-stable fMP4 from the committed fixture (box structure asserted); **AVCC and Annex-B inputs both produce valid init + media segments**; empty-extradata Annex-B synthesizes the `avcC` from in-band SPS/PPS; a codec/resolution change emits a new init segment; **the muxer output plays in a Chrome `MediaSource` `<video>` — frames present, `currentTime` advances** (the CI proof the bytes are real, iPhone-independent) | ✅ 2026-07-25 (`transport/fmp4-muxer.ts` + committed fixture `transport/h264-fixture.ts`; Chrome playback via `e2e/run.mjs --muxer-check`) |
| **MF2** | **MMS capability probe + gate wiring** — feature-detect `ManagedMediaSource`/`MediaSource` + `isTypeSupported(negotiated H.264 mime)` + a trial `addSourceBuffer`/tiny-append; surface to the main thread; map to the R16 `NativeVideoFullscreen` gate; H.264-only boundary | Probe correct on gated/non-gated and H.264-vs-VP; **non-gated byte-identical** (no MMS, no `<video>`, no new worker messages — explicit test); probe-fail (incl. VP codec) ⇒ tier-3 pseudo, no arm command sent; gate `active`/`detail` reflect the MSE state | ✅ 2026-07-25 (`features/viewer/msePresentation.ts` probe; deviation 2 below on the trial-append) |
| **MF3** | **Encoded-fork + MMS surface + native tier + R16 cleanup** — fork `ReorderBuffer` release to the worker muxer; post segments (transferable) to main; MMS `<video>` fed via `appendBuffer` on `startstreaming`/`endstreaming`; `useFullscreen` tier-2 seek-to-live + `play()` + `webkitEnterFullscreen`; arm-at-`watching` (paused-near-live); **delete `TeeRenderSink`/generator/MediaStream path** | Gated + capable: tap → `webkitEnterFullscreen` synchronously in-gesture on a ready MMS video (stubbed-video test); not-ready → pseudo without a dead tap; non-gated DOM has no video/MMS; teardown releases MMS/SourceBuffer/video (StrictMode-safe per R16's deferred-dispose finding); the R16 tee code is gone and the BUGS.md black-video entry is closed | ✅ 2026-07-25 |
| **MF4** | **Live-edge + config-change hardening** — MMS managed buffering (streaming events, bounded buffer), seek-to-live on play; mid-stream resolution/codec re-init; broadcaster-restart / frameID-wrap recovery via the reorder restart signals; (optional here) suspend inline decode during native fullscreen | Fullscreen live-edge delta within a small measured bound of inline; MMS buffer bounded over a long session; a mid-stream resolution/codec change re-inits without wedging the fullscreen video; a broadcaster restart recovers; seek-to-live keeps native fullscreen near live | ✅ 2026-07-25 (except the live-edge-delta *measurement*, which is on-device — MF5; suspend-inline-decode not taken, as scoped) |
| **MF5** | **Observability + on-device verification + docs sync** — MSE overlay rows (buffered depth, segments, append errors, `readyState`/`paused`, inline-vs-fullscreen live-edge) on gated devices; on-device passes; README/ROADMAP/CLAUDE sync; replace the R16 BUGS.md entry | Manual plan executed + findings recorded; **verdicts**: native fullscreen shows real frames (spike-confirmed — re-confirm in-app), latency acceptable, no thermal/battery red flags over ~20 min (this drives the Decision-5/MF4 suspend-canvas call), reconnect-while-armed works, config-change-while-fullscreen recovers; `NativeVideoFullscreen ✓` on iPhone; the R16 black-video BUGS.md entry becomes "resolved via MSE (R22)" | 🔶 overlay rows + docs sync + BUGS.md done 2026-07-25; **the on-device verification pass is pending** (not CI-reachable) |

Ordering: MF1 (pure muxer, CI-provable in Chrome) and MF2 (probe/gate) are
independently valuable and low-risk; MF3 is the behavioral landing that also
removes the dead R16 tier; MF4 hardens latency; MF5 verifies and closes. The
spike already de-risked the one load-bearing platform unknown, so **no chunk is
gated on an unverified iOS fact** — a difference from R16, whose U-chunks built
the whole native path before U4 could test it.

## Implementation status & deviations (2026-07-25)

MF1–MF4 implemented; MF5's observability/docs half done, and its first on-device
pass is **done** — see "On-device findings" below: native fullscreen shows real
video (the design's premise holds), with two liveness defects found and fixed
(infinite duration; audio muxed into the presentation) and three more diagnosed
and left open. A second on-device pass is needed for the fixes.
Automated gates green: gawk-app tsc/vitest/oxlint/build (855 tests
incl. the new muxer, presenter, fullscreen-tier, worker-tap and
controller-message-shape suites), plus
the full tier-1 e2e (fixture publisher → relay → production viewer, live +
resilient + deep-buffer passes) and the new `run.mjs --muxer-check` Chrome
`MediaSource` playback proof — both run locally and wired into the `e2e` CI
job (the muxer check runs first as its own step; failure artifacts land in
`out-muxer-check/`).

Where things live: the muxer is `gawk-app/src/transport/fmp4-muxer.ts` (pure,
DOM-free; golden vectors in its test against the committed
`transport/h264-fixture.ts` — the first 18 AUs of the same 320x240 stream
`gawk-broadcast/internal/fixture` embeds); the main-thread MMS surface is
`features/viewer/msePresentation.ts` (probe + `MsePresenter`); the encoded
fork rides the pipeline callbacks as `onReleasedFrame`
(`viewer.ts` → `viewer-session.ts` → `viewer-worker-core.ts`'s
`WorkerHost.frameTap`, generation-guarded); the worker shell owns the muxer
and posts `muxSegment` events with transferred buffers; the in-page CI driver
is `src/e2e/muxer-check-entry.ts`.

Deviations from the letter of the design, recorded so nobody "fixes" them
back:

1. **The muxer decides the wire format at keyframes and holds it sticky
   between them** — a per-frame Annex-B sniff (the viewer.ts precedent the
   design pointed at) is structurally unsafe here: an AVCC 4-byte length
   prefix for any 256–511-byte NAL is `00 00 01 xx`, byte-identical to a
   start code, and fixture frame 16 is exactly that (the AVCC/Annex-B
   equivalence test caught it producing a mangled sample). Keyframes are
   unambiguous — avcC-bearing config ⇒ AVCC, leading start code + in-band
   SPS/PPS ⇒ Annex-B — so the decision is made there and deltas inherit it.
2. **MF2's "trial `addSourceBuffer`/tiny-append" is the arm itself, not a
   separate probe step**: `addSourceBuffer` is only legal on an open,
   element-attached MediaSource, and the arm happens at `watching` — well
   before any fullscreen tap — so a real failure there degrades the gate to
   pseudo exactly as a pre-probe would have (`MsePresenter.failed` →
   `NativeVideoFullscreen ✗ / MSE surface failed → pseudo`). The synchronous
   probe half (ctor presence + H.264-only + `isTypeSupported`) runs on the
   first codec event.
3. **Broadcaster-restart recovery is timestamp-driven inside the muxer, not
   wired to the reorder buffer's restart callback**: the release stream the
   muxer taps already reflects the reorder buffer's restart resync, and the
   muxer re-anchors its own monotonic output timeline whenever input
   timestamps jump backwards (or absurdly forward, > 5 s) — so a restart
   plays through as a seamless continuation with `baseMediaDecodeTime` never
   moving backwards, no second signal path needed.
4. **The output timeline is muxer-owned and strictly monotonic** (input
   timestamps are the broadcaster's clock — huge, and reset by restarts);
   `timescale` is 1 MHz so wire µs map with no rounding, and the one-sample
   fragment layout makes `moof` a constant 100 B with `data_offset` 108
   (pinned by tests, so a box edit can't silently break the offset).
5. **Samples are rewritten to 4-byte-length AVCC NALs with AUD/SPS/PPS
   stripped** (parameter sets live in the avcC; in-band sets are an `avc3`
   affordance and Safari is strict about `avc1`); SEI and slices pass
   through byte-identical — asserted by the golden vectors and by ffmpeg
   decoding the concatenated output clean during development.
6. **`presentationSurfaceStats` reshaped, not extended**: the R16 tee fields
   (`teedFrames`/`teeErrors`/`elementContentPeak` and the "Content sample"
   row) died with the tee; the section now reports the muxer counters
   (worker), append counters + buffered span/behind-edge (main thread), and
   the element readyState/paused/size/rVFC rows that carry over.
7. **The hidden `<video>` no longer autoplays** — Decision 5's
   loaded-but-paused state is literal now: the element renders (gated +
   armed) without `autoPlay`, `useFullscreen` tier 2 does
   seek-to-live → `play()` → `webkitEnterFullscreen()` in-gesture, and both
   exit paths (system UI event and the toggle) pause it again so the second
   decode never outlives the native player.
8. **`MsePresenter` survives element remounts by caching the newest init
   segment**: a re-attach builds a fresh MediaSource, re-primes it from the
   cache and drops queued media up to the next keyframe (their references
   live in the old SourceBuffer). The same cache re-primes when queue
   overflow drops an init before it could append.
9. **Attachment tries `srcObject` first and falls back to an object URL** —
   WebKit's MMS-recommended wiring vs. Chromium (which rejects a MediaSource
   as `srcObject`); the CI muxer check exercises the object-URL path against
   real Chrome.
10. **A codec probe re-runs on every codec event** (not once): a broadcaster
    restart that lands on a VP codec flips the gate to
    `✗ codec … is not H.264 → pseudo` mid-view instead of leaving an armed
    surface whose muxer has silently stopped producing — and the hidden
    `<video>` unmounts with it (review finding), so the next tap actually
    falls to pseudo rather than native-presenting the stale, frozen
    pre-restart content off a still-ready element.

## On-device findings (MF5 pass 1, 2026-07-26)

The first real-iPhone test of the shipped MF1–MF4 path. **The headline result is
positive and supersedes docs/21's verdict: native fullscreen shows real video.**
Two defects came with it, both in the *liveness* of the presentation rather than
in the media, and both fixed below. The owner's report:

> Video now actually shows up in full screen. For a while.. The native player
> doesn't show "live" badge anymore. The video (in fullscreen) plays sometimes
> for a second, sometimes for 10, but always pauses after that. When I click the
> native "play" icon, it'll continue for another moment.

### Finding 1 — a live MSE presentation must declare `duration = Infinity` (fixed)

`MsePresenter` never set `MediaSource.duration`. Left unset, MSE's coded-frame
processing raises duration to the newest appended end timestamp, so the element
reports a **finite, growing** duration. That costs two distinct things:

* **The LIVE badge.** WebKit's native player draws a live UI when
  `duration === Infinity`; with a finite duration it draws an ordinary scrub bar.
  Every live MSE player (hls.js, dash.js, shaka) sets this explicitly for exactly
  this reason — it is not a detail we can leave to the default.
* **The pauses.** With a finite duration, "the playhead reached the buffered end"
  is indistinguishable from "the media resource ended". WebKit resolves that
  ambiguity by **pausing and firing `ended`** where Chromium stalls and resumes
  when more data arrives — which is also why CI (Chrome) could not have caught
  it. A manual tap then resumes, because by then more media has been appended and
  `currentTime < duration` again: precisely the reported "continues for another
  moment", on a loop.

Fixed in `declareLive()`, called from the `sourceopen` handler — the one moment
the setter is legal (readyState `open`, no SourceBuffer updating; a fresh source
has none). Infinity is never less than the highest end timestamp, so appends
cannot lower it and one write per MediaSource suffices; a re-attach re-declares
on the new source. A refusal is non-fatal (`failed` stays false — a finite
duration degrades the player's UI and stall behavior, it does not stop it
presenting) and surfaces as the overlay's **Live duration** row plus
`presentationSurface.liveDuration` in Copy diagnostics. CI asserts both the
presenter's verdict and `video.duration === Infinity` in real Chrome.

### Finding 2 — audio in native fullscreen (implemented, on-device pending)

The muxed presentation was video-only, so entering native fullscreen lost audio
entirely: the inline AudioWorklet sink keeps playing, but the native player
covers the page and the two are independently clocked. Owner decision: **mux the
R15 Opus lane into the presentation as a second track.**

Design, as implemented:

* **Two SourceBuffers on one MediaSource** (`video/mp4; codecs="avc1…"` +
  `audio/mp4; codecs="opus"`), the standard MSE shape — not one interleaved file.
  It keeps the working video path untouched when audio is absent, refused, or
  dies.
* **Opus-in-MP4 is probed, never assumed** (`probeMseAudio`). WebKit 17 added
  "one or two channel Opus audio in WebM and MPEG-4 containers", but nothing
  documents it *through* ManagedMediaSource, and Apple's own HLS mandates AAC. A
  refusal keeps the native player video-only with the inline sink unchanged, and
  reports the reason in the overlay's **Audio track** row. If the iPhone refuses
  it, the follow-up is transcoding to AAC in the viewer worker (the decoded
  `AudioData` is already in hand for the worklet) — the muxer, presenter, tap and
  timeline plumbing are all reusable.
* **One shared timeline.** The muxer republishes the video path's input→output
  offset on every frame, and audio maps through it. Both media carry timestamps
  on the same broadcaster `performance.now()` clock (docs/20's load-bearing sync
  decision), so relative A/V skew is zero by construction. Audio before the first
  video frame has no anchor and is dropped.
* **The audio track's timescale is its sample rate**, so every duration is an
  exact sample count (960 for a 20 ms frame) and the track cannot accumulate
  rounding drift against video.
* **Sample durations come from one packet of lookahead.** This is the
  load-bearing rule: `HTMLMediaElement.buffered` is the **intersection** of the
  tracks' ranges, so a hole in audio is a hole in playback and stalls the video
  the native player is showing. A sample's duration is therefore the real
  interval to its successor — which also means a lost datagram is absorbed by
  *stretching* the preceding sample over the gap (the range stays continuous and
  the audio renderer pads). Past `AUDIO_MAX_STRETCH_MS` (1 s) the loss is an
  outage rather than jitter: the sample is declared honestly, the hole is counted
  (`audioHoles`), and on a link that bad the video datagrams are gone too.
* **The audio SourceBuffer is created lazily, on the first audio *sample***, not
  when the config arrives. An audio track with no samples empties the buffered
  intersection — it would stall the video and could keep the element from ever
  reaching the readiness `webkitEnterFullscreen` requires.
* **Audio faults never touch video**: a refused `addSourceBuffer` (the plausible
  iOS outcome) drops the audio track for good and leaves `failed` false.
* **The handoff is exclusive.** Entering tier-2 fullscreen suppresses the inline
  sink (a new `audio.setSuppressed`, an override that never touches the persisted
  mute preference) and the hidden `<video>` is unmuted — declaratively, since
  both inputs are known before the tap, and honoring the viewer's own mute
  toggle; the viewer's volume is mirrored onto the element. Exit restores the
  inline sink. Without a muxed track nothing is suppressed, or fullscreen would
  be silent.
* **The stream's audio format now comes from the config message**, not the decode
  lane: they agree whenever decoding works, and where it doesn't (no
  `AudioDecoder` in scope) only the config knows the format at all — which is
  exactly the case this feature covers, an iPhone that cannot decode Opus itself
  still handing it to the native player.

**CI proof.** `run.mjs --muxer-check` now runs an audio leg: the page encodes
real Opus with the browser's own `AudioEncoder` (which forced the page onto a
`localhost` origin — `about:blank` is not a secure context and WebCodecs is
`[SecureContext]`), muxes it interleaved with the fixture video, and asserts the
`Opus`/`dOps` init segment is accepted, the track is created, and no holes
appear. The pre-existing "frames present + currentTime advances" assertions do
the heaviest lifting here for free: with both tracks appended the element only
plays where their ranges intersect, so a malformed audio timeline fails the video
verdict. Chrome reports `isTypeSupported('audio/mp4; codecs="opus"')` true; where
a runtime says false the leg is skipped **loudly**, never silently.

## On-device findings (MF5 pass 2, 2026-07-26)

Video and audio both play; the pass produced one measured platform verdict, one
defect whose cause I had **mis-attributed**, and one design error that CI caught
while fixing them. The owner's report: video shows until it freezes, audio is
audible, A/V sync is off except in live-edge mode, and "I'm not sure if the video
+ audio muxing together in full screen is actually working."

**It was not.** The capture answers that directly:

```
"audioMode": "unsupported: audio/mp4; codecs=\"opus\"",
"audioTrackActive": false,  "audioSegmentsAppended": 0,
presentationMux: { "audioInitSegments": 0, "audioSegments": 0, "audioSkipped": 0 }
```

`audioSkipped: 0` is the tell — the fork never ran at all, because the probe
refused before the worker was ever armed for audio. The audio being heard was the
inline AudioWorklet, which the code deliberately does **not** suppress when there
is no muxed track. That also explains the sync complaint: audio was following the
inline schedule while the fullscreen picture came from the MSE playhead, which
sits anywhere in the catch-up band (`bufferedAheadMs: 1672` at capture, with
`maybeCatchUp` only intervening past 2 s). Two independently-clocked outputs.

### Finding 4 — iOS refuses Opus in MP4; AAC is the answer (fixed)

Measured, not inferred: on iOS 18.7 / Safari 26.5.2,
`isTypeSupported('audio/mp4; codecs="opus"')` is **false** through
`ManagedMediaSource` — on the one device this whole feature exists for. Chrome
accepts it (the CI proof), so the Opus path stays as the cheap tier (in the app
its audio tap reached no muxer until 2026-12-29, because `ViewerSession` dropped
`onAudioMux`; no measured device takes this tier); below it the
probe now falls back to **AAC-LC (`mp4a.40.2`)**, the codec Apple's own HLS
mandates, by re-encoding the already-decoded PCM in the viewer worker.

* `transport/audio-transcode.ts` (`AacTranscoder`) taps the decoded stream the
  AudioWorklet sink already consumes — decode once, encode once, and the inline
  audio path is untouched. DOM-free and injectable, so it unit-tests with fakes.
  Any failure (no `AudioEncoder`, `configure()` refused, a mid-stream error) goes
  quiet and leaves the presentation video-only.
* The muxer gained an `mp4a` sample entry with a real **`esds`** descriptor chain
  (ES → DecoderConfig → DecoderSpecificInfo → SLConfig, ISO 14496-1 sizes
  asserted rather than assumed), carrying the **encoder's own**
  AudioSpecificConfig rather than a synthesized one — it is the encoder that
  decides the profile. AAC's 1024-sample frames replace Opus's 960 as the nominal
  duration; everything else in the audio timeline (lookahead, stretch, the shared
  video anchor) is codec-agnostic and unchanged.
* The tier is negotiated on the main thread and carried on the `arm` message, so
  the worker transcodes only when asked.
* **CI coverage, stated precisely** — `--muxer-check` runs twice, the second pass
  forcing the AAC tier (`?aac=1`), but what it proves *depends on the runner*, and
  the difference matters: **Chrome's AAC encoder is platform-dependent**. On macOS
  it is present, so that pass really does validate the `mp4a`/`esds` init segment,
  the transcoder reaching `active`, and video still presenting (which, because
  `buffered` is the intersection of the tracks, validates the AAC timeline too) —
  verified locally. On the **Linux CI runners it is absent**
  (`NotSupportedError: Unsupported codec type`), so there the same pass proves
  something different and equally worth guarding: that a runtime which cannot fill
  an audio track ends up video-only instead of stuck. So the AAC *muxing* is not
  CI-proven on Linux; the AAC *fallback* is. A committed AAC fixture would close
  that gap and is the obvious follow-up.

### Finding 5 — both SourceBuffers must exist before the first append (fixed)

Found by the new CI pass, not on the device, and it would have made finding 4
useless on the phone:

```
QuotaExceededError: Failed to execute 'addSourceBuffer': This MediaSource has
reached the limit of SourceBuffer objects it can handle.
```

An MSE implementation may refuse `addSourceBuffer` once the first init segment
has been parsed (Chromium's demuxer accepts new IDs only while initializing). The
audio buffer was created **lazily, on the first audio sample** — a rule finding 2
introduced for a good reason (an audio track holding an init and no samples still
empties the buffered intersection) but which is *always* too late on the AAC path,
where the encoder's config only exists after video has been appending for a while.

Fixed by separating the two things that were conflated: the **buffer** is created
up front, alongside the video one, from the mime alone (`setExpectedAudioMime`,
called as soon as the tier is negotiated — `addSourceBuffer` needs no bytes),
while the **init segment** is still withheld until a sample can follow it. Track
state now records `initAppended` rather than inferring it from the buffer's
existence, which is what the prime-from-cache path keys on. If the tier is learnt
after the video buffer already exists, the MediaSource is rebuilt (video re-primes
from its cached init at the next keyframe — a ≤1-GOP hiccup, invisible while the
armed element is paused).

Finding 5's up-front creation has a cost that took two CI runs to pin down, and
it is worth stating exactly, because the two implementations disagree. **An audio
SourceBuffer that never receives even its init segment is not merely idle:**
Chromium's demuxer waits for every added buffer's init segment before reporting
metadata at all, so video appended into the same MediaSource never becomes
playable — the first CI attempt hung for six minutes on a `play()` promise that
could never resolve. Other implementations treat a track-less buffer as absent and
play video regardless (macOS Chrome does).

So the presenter carries an **audio watchdog** (`AUDIO_FIRST_SAMPLE_TIMEOUT_MS`,
3 s) that fires on a real timer — not on the append tick, because the case it
exists for is precisely one where nothing is appending — and acts only on the
**observable symptom**: video appended, yet the element still reports no metadata
and no buffered range. Gating on the symptom rather than the proxy ("audio
produced nothing") is deliberate and was itself a bug first: rebuilding whenever
audio was quiet destroyed a *working* presentation on the implementation that
plays video anyway.

Two further robustness bugs surfaced in the same work, both fixed with tests:

* **A shared `error` handler let an audio failure blank the video.** Handlers are
  per-track now: a video error degrades the gate to pseudo, an audio error does
  not. Audio is additive, and on the AAC path it is the least-proven piece.
* **An abandoned audio buffer would freeze video anyway** — `buffered` being the
  intersection means a dead audio range stops the playable region advancing. So
  giving up on audio rebuilds the MediaSource video-only, and the drop is
  **sticky**: the worker muxer has no idea the presenter gave up and keeps
  producing segments, which would otherwise resurrect the track that just failed.

### Finding 3 (revised) — the buffered holes are the video sample durations

The capture shows `bufferedRanges: 5` — four holes across a 21 s span — which
confirms the hole problem is real on device. But my BUGS.md entry blamed MMS
parking, and the numbers rule that out:

```
segmentsAppended 7206 == muxInitSegments 1 + muxMediaSegments 7205   appendErrors: 0
```

Zero presenter-side drops. Nothing was shed by the queue, so the holes are in the
**timeline**, not in what got appended. The cause is the video sample-duration
scheme: `decodeTime = prevOut + delta_N` with `duration = delta_N`, so sample N
ends before N+1 begins by exactly `delta_{N+1} − delta_N` — every cadence increase
leaves a hole that big. With `reorderGapResyncs: 10`, each resync discards a GOP
and jumps the interval ~33 ms → ~500 ms, leaving a **~467 ms hole**.

This was finding #1 of the original investigation and I dropped it when
reorganizing into fixed/open — the audio track got one-frame lookahead in the
same change while video, where the bug was first identified, did not. Now fixed
the same way: a video sample's declared duration is the interval to its
**successor**, so consecutive samples abut and a long interval (a capture stall,
a discarded GOP) becomes a long-held frame — which is what the inline canvas does
anyway. Costs one frame of latency in the MSE path only. `flush()` covers
end-of-input for finite inputs (the fixture, the CI driver); the live pipeline
never calls it, because a live stream has no end.

The golden vectors are unchanged: the fixture's constant cadence makes the
forward and backward intervals equal, which is exactly why constant-cadence tests
could never have caught this. The new tests feed variable cadence and assert
abutment directly.

### Not the MSE path: the freeze is the known Safari stream wedge

Worth separating, because it wasted a pass' worth of suspicion. Every counter in
the capture is identical across all 20 samples (9.5 s) — `datagramsReceived`
37607, `carrierRecords` 34839, `audioPacketsReceived` 2713, even the 1 Hz
`viewerCount` — while `timeSinceLastInboundMs` climbs 1122 → 10652 with no reset
and no reconnect (a new pipeline would zero those counters). Earlier still, frames
had stopped 15.9 s before capture while inbound was 1.1 s stale.

In resilient mode that is decisive: video deltas ride reliable **carrier
streams**, keyframes ride reliable **uni streams**, audio rides **datagrams**
(docs/20 field finding 5). Streams wedged; datagrams kept flowing — which is
BUGS.md's known Safari signature, and exactly why video froze while audio kept
playing. **New severity note**: in default mode only keyframes ride streams, so
the same wedge degrades to an awaiting-keyframe slideshow; in resilient/Deep
buffer mode it kills video outright. The viewer-side keyframe backstop cannot
fire, because it requires frames to still be arriving.

Also recorded from the same capture: the stream was **3360×2100** (7 MP, decoded
twice on the phone — inline WebCodecs plus the native player) with 21 s buffered,
so `PRUNE_TRIGGER_S`'s 30 s was sized without frames this large in mind. A
plausible contributor to WebKit tearing down the pipeline, unproven from this
capture, and left open. *(Fixed 2026-11-06 — next section.)*

### Pruning: a byte budget, cut at a keyframe (fixed 2026-11-06)

The original bound was time only — past a 30 s buffered span, keep the newest
10 s — and it ran as a backstop for classic MediaSource on the assumption that
MMS evicts by itself. Both halves failed at 7 MP: 21 s is under the trigger, and
MMS had not evicted. A time window costs ~10× more memory at 3360×2100 than at
720p, so the bound is now what it protects, bytes:

- **Accounting.** The muxer stamps each media segment with `timeS`, its tfdt
  over the track timescale — the SourceBuffer timeline itself. The presenter
  records every appended video media segment's `(timeS, bytes, keyframe)` in a
  per-MediaSource ledger. Audio is cut alongside video but not counted
  (~16 KB/s). A re-attach starts the ledger over with the fresh MediaSource.
  MMS eviction the presenter cannot see only makes it overcount, which prunes
  earlier — the safe direction.
- **Trigger.** Ledger bytes over `PRUNE_BUDGET_BYTES` (8 MiB), or the buffered
  span over `PRUNE_CEILING_S` (30 s, the old trigger kept as a ceiling so a
  near-static low-bitrate stream stays bounded too). It runs on every
  MediaSource, MMS included.
- **Cut.** `remove(0, K)` on both SourceBuffers, where K is the newest keyframe
  at or before `playhead − PRUNE_BEHIND_S` (1 s) while playing, and at or
  before `end − liveEdgePolicy(mode).targetLagS − PRUNE_BEHIND_S` while paused:
  the paused element is the armed one, and the fullscreen entry seek replaces
  its stale playhead with a landing the mode's target lag behind the live edge
  (up to 1.5 s in Deep buffer). A track busy when the target moves takes it at
  its next idle moment, so the tracks converge on the same window and the
  intersection is not shortened.
- **Why so little history.** Nothing seeks behind the kept range: native
  fullscreen seeks toward live (the entry seek, `maybeCatchUp`, the stall
  watchdog's hole skip), and the two seeks that can step back — the entry
  seek's back-off from a playhead pinned at the end, and the watchdog's `ended`
  re-seek — stay within the mode's target lag of the end. What the playhead
  does need is its own GOP — MSE's `remove()` also drops every frame that
  depends on a removed one, up to the next random-access point, so a cut inside
  the playhead's GOP removes the frames *ahead* of it. Keyframe alignment makes
  that impossible. The paused keep range adds the mode's target lag to the 1 s
  margin, so the GOP the entry seek lands in is always kept; while playing, the
  playhead already sits at that lag. The margin also absorbs a stale
  `currentTime`.
- **The budget's size.** 8 MiB is ~2.5 s at 7 MP / 25 Mbps and ~10 s at
  1080p / 6 Mbps. It can be less than Deep buffer's 3 s catch-up trigger at
  7 MP, which is harmless: a playing element is cut relative to `currentTime`,
  never the edge, so the budget only ever removes history. It is a soft bound:
  with keyframe-aligned cuts the held bytes are at most the budget plus one GOP
  (a single GOP longer than the budget is never cut into).
- **Diagnostics.** `presenter.getStats()` and `presentationSurface` carry
  `bufferedBytes` (the ledger) and `prunedBytes` (cumulative), shown as the
  "Buffered bytes" row in the stats overlay.

| Goal | Verified by |
|---|---|
| 3360×2100-sized segments (~52 KB at 60 fps) are pruned well before 20 s; held bytes stay ≤ budget + one GOP | `msePresentation.test.ts` "prunes 3360×2100-sized segments well before 20 s, by bytes" |
| Every cut lands on a keyframe at or before `playhead − PRUNE_BEHIND_S` | "cuts only at a keyframe at or before the playhead minus the margin" |
| A paused (armed) element is pruned against the live edge, not its stale playhead | "prunes a paused (armed) element relative to the live edge…" |
| A paused element keeps the delivery mode's entry-seek cushion (`end − targetLagS − PRUNE_BEHIND_S`) | "keeps the Deep buffer entry seek cushion when pruning a paused element" |
| The 30 s time ceiling still bounds low-bitrate streams | "still prunes small segments by the time ceiling" |
| A single GOP is never cut into | "does not prune inside the only GOP" |
| Both tracks are cut to the same window | "prunes both tracks to the same window…" |
| `timeS` equals the segment's tfdt on both tracks | `fmp4-muxer.test.ts` (video: "reports each media segment's start…"; audio: "holds one packet back…") |
| A re-attach resets the ledger | "re-attaching starts the byte accounting over" |

### Still open from the same investigation (diagnosed, not fixed)

Recorded so the next pass starts here rather than re-deriving it, and tracked as
three entries in [`BUGS.md`](../BUGS.md) (all three are iPhone-native-fullscreen
only — the inline canvas path has no equivalent failure mode). Findings 1 and
2 may well be enough on their own — the point of the fixes is that an underrun
becomes a recoverable stall instead of a dead player — but these three are real
and independent. **They were deliberately not fixed in the same change**: 1 and 2
are what the owner scoped, and shipping the rest unverified would mean changing
the live-edge budget and adding a seek-issuing watchdog in the same pass that
first proved native fullscreen works at all — landing them separately keeps pass
2's verdict attributable.

3. **The live-edge cushion is ~100 ms and cannot grow.** `LIVE_EDGE_REJOIN_S`
   (0.1) in *both* `useFullscreen.seekToLiveEdge` and `MsePresenter.maybeCatchUp`
   — a duplicated constant, itself worth unifying. The subtlety is that the muxer
   is fed from `decodeReleased`, i.e. **after** the reorder buffer's paced
   release, so appends arrive at playback rate: the SourceBuffer can never build
   ahead while the element plays. Whatever the entry seek leaves is the entire
   budget for the session, and 100 ms is below the arrival jitter this project has
   already measured in the field (72–158 ms, docs/20 finding 6). `maybeCatchUp`
   then re-creates the condition every time lag exceeds 2 s. A shared
   `TARGET_LAG_S` of ~0.4–0.6 s is the fix; with audio now muxed it costs
   fullscreen latency but no lip-sync, since both tracks come off the same
   timeline.

   **Fix landed, on-device confirmation pending (2026-11-06).** One shared
   policy, `gawk-app/src/lib/liveEdge.ts` (`liveEdgePolicy`,
   `liveEdgeSeekTarget`), replaces both copies, and has two more users: the
   stall watchdog's recovery landing (its rejoin offset follows the mode
   through `PresentationWatchdog.setRejoinS`) and the paused-element prune keep
   range (see "Pruning"). The target lag scales with the
   delivery mode, because the cushion is fullscreen-only latency and the
   resilient and Deep-buffer viewers have already traded latency for
   smoothness:

   | Delivery mode | Target lag | Catch-up trigger | Why this value |
   |---|---|---|---|
   | live | 0.5 s | 2.0 s (unchanged) | ~3× the worst measured jitter (158 ms); middle of the 0.4–0.6 s band |
   | resilient | 1.0 s | 2.5 s | covers resilient's ~150–500 ms playout envelope plus the live cushion |
   | deep | 1.5 s | 3.0 s | Deep-buffer viewers are seconds behind already |

   Every seek lands **at** the target lag, never nearer the end. The trigger
   sits 1.5 s above the target, so a landed seek can't re-trigger on a jitter
   excursion. That fixes the DVR catch-up burst: a burst that crosses the
   trigger leaves the target cushion instead of `end − 0.1`, and one that stays
   inside the band only adds cushion. The entry seek also works in the other
   direction: a playhead pinned at the very end is backed off to the target.
   The mode comes from the screen's own state, not the transport module flag,
   which lives in the viewer worker when one runs. Unit tests cover the
   landing, the per-mode scaling, the burst and the entry back-off
   (`liveEdge.test.ts`, `msePresentation.test.ts`, `useFullscreen.test.ts`).
   **None of this has run on an iPhone yet.** It counts as confirmed only when
   an on-device pass shows `presentationSurface.bufferedAheadMs` near the
   mode's target, no longer pinned at ~100 ms, and `elementPaused` staying
   false through normal playback with `appendErrors: 0` and
   `bufferedRanges === 1`. Until then the `BUGS.md` entry stays, rewritten to
   list exactly that.

4. **Nothing watches for a stalled element.** WebKit's pause-on-underrun (finding
   1) and any hole in either track leave the native player stopped with no
   recovery path — no listener for `waiting`/`stalled`/`ended`/`pause` exists.
   Production players all ship this (hls.js's gap-controller nudges, seeks over
   holes, and re-plays). A tier-2-only watchdog that seeks into the newest
   buffered range and re-`play()`s is the general answer to both.
   **Fixed 2026-11-06, on-device confirmation pending** — see "Stall watchdog"
   below.
5. **MMS parking plus the bounded queue can manufacture holes while armed.**
   `pump()` parks on `streaming === false`; while armed the element is paused, so
   MMS's buffered-ahead only grows and it stops asking for data, while the queue
   fills and front-drops past `MAX_QUEUED_SEGMENTS`. Any arming period longer than
   the queue depth (~2–4 s) therefore leaves a hole between the last appended
   segment and where appends resume. Either keep the armed playhead following the
   buffered edge so MMS never parks, or treat resume-after-park as a
   discontinuity and seek into the newest range. **Fixed 2026-11-06 the second
   way, on-device confirmation pending** — see "Resume-after-park is a
   discontinuity" below.

### Stall watchdog (fixed 2026-11-06, on-device pending)

Item 4 above, built as `gawk-app/src/lib/presentationWatchdog.ts` and owned by
`useFullscreen`. Modeled on hls.js's gap-controller. On `waiting`, `stalled`,
`ended` or a starvation `pause` of the presentation `<video>` it reads the
newest buffered range and:

| Playhead | Action |
| --- | --- |
| behind the newest range's start (a hole, or an older range) | seek to the entry seek's live-edge landing (`max(start, end − rejoin offset)`), then `play()` if paused |
| inside it, < 100 ms ahead | nothing yet — poll every 250 ms until media arrives (replaying into an empty buffer just stalls again) |
| inside it with data ahead, paused or `ended` | wait until the rejoin offset (the mode's target lag, `liveEdgePolicy`) lies ahead — or the stall has lasted that plus `CUSHION_GRACE_MS` (1 s), in case MMS stops feeding a paused element — then `play()`. Appends arrive at 1×, so this is what rebuilds the cushion; seeking back to `end − rejoin offset` would replay frames already shown. If `ended`, first re-seek in place or forward to the cushion (`play()` on an ended element restarts from 0), never back |
| inside it with data ahead, playing but unmoved across one 250 ms retry | nudge 100 ms forward |

`playing` stands it down. Constraints, each with a test
(`presentationWatchdog.test.ts`, `useFullscreen.test.ts`):

* **Tier 2 only, fullscreen interval only.** `useFullscreen` starts it on entry
  (eagerly in the gesture, and again — idempotently — on
  `webkitbeginfullscreen`) and stops it on both exit paths *before* their own
  `pause()`. The armed-but-paused element (Decision 5) is never resumed: an
  armed element that underruns stays exactly as paused as it was.
* **Never fights a deliberate pause.** The system player has a pause button, and
  with a sub-second live-edge cushion a user pause also lands near the buffered end, so
  position cannot tell the two apart. The element's own state does: a pause is
  starvation only with `ended`, `readyState < HAVE_FUTURE_DATA`, or an
  unanswered `waiting`/`stalled` before it (covering an append that lands
  between WebKit's underrun and the `pause` event's dispatch). Any other pause
  is the user's, and the watchdog ignores everything until a `play` event. The
  trade-off is deliberate: a starvation pause the element misreports as healthy
  stays paused (today's behavior), rather than a user pause being undone.
* **Cannot spin.** Recovery actions are spaced ≥ 1 s apart
  (`RECOVERY_MIN_INTERVAL_MS`); the wait-for-data poll is not a recovery and
  costs one timer.

Counted into `presentationSurface` and the overlay's **Stall recoveries** row:
`stallRecoveries`, `stallRecoverySeeks`, `stallRecoveryPlayErrors`,
`lastStallCause`. A healthy session reads 0; a climbing count is a player that
keeps stalling and being rescued — a symptom worth chasing (live-edge cushion,
item 3; holes, item 5), not a fix.

**What the on-device pass should look for.** This shipped with unit tests
against a fake element only — Chrome does not pause on underrun, so CI cannot
exercise it (Decision 10's boundary). On an iPhone in native fullscreen:
(1) a stream that previously paused after 1–10 s keeps playing, and Copy
diagnostics shows `stallRecoveries` climbing with `lastStallCause` `ended` or
`pause` — proof the watchdog is what kept it alive; (2) the system pause button
keeps the video paused (no auto-resume) until play is tapped; (3) a healthy
long session reads `stallRecoveries: 0`; (4) exiting fullscreen leaves the
hidden element paused, with the counter frozen; (5) `stallRecoveryPlayErrors`
stays 0 — non-zero means WebKit refused a non-gesture `play()` in native
fullscreen, which would make the play half of this design moot on iOS.

## On-device findings (MF5 pass 3, 2026-07-26)

Finding 4 shipped the AAC tier and finding 5 fixed the buffer-ordering error CI
caught — and on the device the muxed audio track still died instantly, leaving
native fullscreen **silent**. The stream capture's signature was unambiguous and
identical every sample: `audioTranscode: "active"` with `muxAudioSegments`
climbing past 800 and `muxAudioHoles: 0` (the worker end perfect), against
`audioSegmentsAppended: 1`, `appendErrors: 1`, `audioTrackActive: false` (the
presenter had appended exactly one audio buffer — its init — taken exactly one
error, and had no audio SourceBuffer since). `segmentsAppended` carrying one more
video init than the muxer ever produced confirmed the rebuild that
`dropAudioTrack(true)` performs.

### The device probe (new, and the reason this took one pass instead of three)

Reasoning about WebKit from stats had already produced two wrong hypotheses (see
below). `gawk-app/device-probe.html` + `src/device-probe/main.ts` is a standalone
page that imports the **production** `Fmp4Muxer`, `AacTranscoder`, `MsePresenter`
and `probeMseAudio` and runs them on the phone, reporting: the `isTypeSupported`
matrix against `ManagedMediaSource` and `MediaSource` *separately*; the exact
bytes the device's AAC encoder returns; a **raw**, step-by-step append of the
production init segments capturing what `MsePresenter` swallows (`video.error`,
`MediaSource.readyState`, the `error` event); and an audible
`webkitEnterFullscreen` test mirroring `useFullscreen` tier 2. Built with
`device-probe.vite.config.ts`, served over a `cloudflared` quick tunnel, with the
same run on desktop Chrome as a control. Nothing imports it from the app bundle.
It found the root cause on its first run.

### Finding 6 — Safari returns an ES_Descriptor where the spec says AudioSpecificConfig (fixed)

WebCodecs specifies an AAC `decoderConfig.description` as the
**AudioSpecificConfig**, and Chrome returns exactly that — `11 90` for AAC-LC
48 kHz stereo. **Safari on iOS 18.7 returns the entire `esds` payload**: a
complete 39-byte `ES_Descriptor`, with the ASC three levels down and 4-byte
`0x80`-continuation descriptor sizes even for a 2-byte payload.

```
ES_Descriptor (34)                      ← what Safari hands back as `description`
└─ DecoderConfigDescriptor (20)            OTI 0x40, streamType byte 0x14, bufferSizeDB 6144
   └─ DecoderSpecificInfo (2) = 11 90      ← the AudioSpecificConfig, which is all the spec promises
```

`writeMp4aEntry` took it at face value and nested that whole descriptor inside its
own `DecoderSpecificInfo`, so on iOS we emitted an `esds` containing a second
`ES_Descriptor`. WebKit rejected the init segment with **`MEDIA_ERR_SRC_NOT_SUPPORTED`
(code 4)** and took the **whole MediaSource to `closed`** — not just the audio
buffer. `onTrackError` then ran the sticky `dropAudioTrack(true)`, rebuilding
video-only for the rest of the session. Every symptom followed from one malformed
descriptor.

The fix is `extractAudioSpecificConfig()` in `transport/audio-transcode.ts`,
applied in `handleOutput` — the boundary where the encoder's answer enters our
world, so downstream the muxer's contract stays "description **is** the ASC" and
its golden vectors do not move. It walks the ISO 14496-1 descriptor tree
(continuation sizes included), returns a bare ASC untouched (Chrome is
byte-identical), and passes through a shape it does not recognize rather than
guessing. `writeMp4aEntry` gained the matching guard: a description whose first
byte is `0x03`/`0x04` is refused outright, because an ASC's first byte carries the
5-bit audioObjectType in its high bits and so can never be either (AOT 0 is
"NULL"). That converts a silent MediaSource teardown into a visible `audioSkipped`
and a video-only presentation. Test-first, on the real 39 bytes from the device.

**Verified on device 2026-07-26**: ASC `1190`, audio init accepted, audio audible
in native fullscreen.

### Two hypotheses this killed, recorded so they are not re-proposed

Both were plausible from the stats alone and both were **wrong**; the probe cost
less than either would have.

* **"The codec string mismatches the encoder's real profile."**
  `addSourceBuffer('audio/mp4; codecs="mp4a.40.2"')` **succeeds** on iOS 18.7 —
  only the init *bytes* were ever refused. Deriving `mp4a.40.<AOT>` from the ASC
  is not needed and, on this device, actively harmful: the first probe build did
  exactly that, read AOT 0 out of the descriptor's leading `0x03` tag, and asked
  for `mp4a.40.0`, which iOS refuses with `NotSupportedError`.
* **"The element is silenced by the load-muted flip or by `video.volume`."**
  The probe measures `volumeSettable: true` on this device (the property
  round-trips; whether it moves the output route is still untested), and audio is
  audible with the element unmuted in-gesture. Not a factor here.

### Also measured, worth keeping

* `MediaSource` is **`undefined`** on iPhone — `ManagedMediaSource` is the only
  one. The MMS-only assumption is now measured, not assumed.
* The `isTypeSupported` matrix re-confirms finding 4 and adds detail:
  `codecs="opus"` **false**; `mp4a.40.2`, `mp4a.40.5`, `mp4a.40.29` and `mp4a.67`
  all **true**; `mp4a.40.34` false. HE-AAC is available if bitrate ever matters.
* **`webkitAudioDecodedByteCount` does not exist** on this Safari, so it is not
  the diagnostic to add. `audioTracks` **does** (`audioTracksOnElement: true`, and
  it read 0 while the track was dead) — that is the one-field addition to
  `presentationSurface` that would have made this failure self-evident from a
  stats capture, alongside `video.error.code/message` captured in `onTrackError`.
* The encoder's first chunk begins `21 20 03 …` — raw AAC, no ADTS syncword, so
  no de-framing is needed on this path.

### Open from this pass

* **Small audio glitches in native fullscreen.** Unattributed. The probe's own
  feeder is a candidate (it tops up one second of media per second, so any hiccup
  eats the cushion), but the leading suspect is the already-recorded **finding 3
  item 1**: the ~100 ms live-edge cushion that structurally cannot grow, which is
  below the 72–158 ms arrival jitter this project measured in docs/20 finding 6.
  Now that audio is audible it is also *audible evidence* for that item, and the
  shared `TARGET_LAG_S` fix should be measured against it.
* **Inline silence during the probe is a harness artifact, not a product defect.**
  `productionRun` mutes its element for the automated phase because iOS blocks
  unmuted autoplay outside a gesture, and unmutes inside the fullscreen tap. In
  the real viewer, inline audio comes from the AudioWorklet sink and is unaffected.
* **The inline-sink handoff is still gated on the probe, not on the live track**
  (`ViewerScreen.tsx` `nativeAudio = mseAudioProbe?.supported === true`, consumed
  by `onNativeEnter`). That is why this failure was *total silence* rather than a
  graceful degrade to inline audio: the one working output was deliberately muted
  for a muxed track that no longer existed. Gating on presenter state
  (`audioTrack && audioSegmentsAppended > 0`, plus a surfaced `audioDropped`) is
  the standing fix, independent of finding 6.

## On-device findings (MF5 pass 4, 2026-07-26)

Native fullscreen stopped working entirely: the button fell to CSS
pseudo-fullscreen for a whole session, on the build that had just been verified
audible. The capture localizes it precisely, and the chain runs backwards
through every hop:

```
tier: "pseudo"                     ← useFullscreen tier 2 needs readyState >= HAVE_METADATA
elementReadyState: 0, elementPaused: true, bufferedRanges: 0
segmentsAppended: 0, appendErrors: 0, lastAppendError: null
liveDuration: true                 ← so the MediaSource IS open and took duration = Infinity
armed: true, muxMediaSegments: 1043, muxErrors: 0   ← the worker muxer is healthy
```

`liveDuration` is only reported on an open source, so attach → `sourceopen` →
`duration = Infinity` all succeeded. With `failed` false (the gate reads
`armed`), that leaves exactly one code path in `pump()`: it returned before
appending anything, every single time, for a thousand segments.

### Finding 7 — MMS parking is a deadlock before the element has media (fixed)

`pump()` parked on `streaming === false`, and **that gate covered priming too** —
`addSourceBuffer`, the init segment, the first keyframe. But
ManagedMediaSource's `streaming` is the system saying *"I need more data"*, and
an element that has never been given an init segment needs nothing: `buffered`
is empty, `readyState` is 0, there is no decode to feed. So an MMS that opens
with `streaming` already false never asks, the presenter never primes, and
neither side ever moves — with **zero appends and zero errors** to show for it,
which is why nothing in the previous capture pointed at it.

The fix separates pacing from priming: parking is honored only once the element
reports playable media (`readyState >= HAVE_METADATA` **and** a buffered range).
Before that, appends go through regardless of `streaming`. Both readings come
from one `elementMediaState()`, three-valued so the two callers can disagree
about an unreadable `buffered`: the audio watchdog must not rebuild on an
unknown (it assumes media), priming must not park on one (it assumes none) — a
few appends the system did not ask for cost buffer, never the whole surface.

Steady-state parking is unchanged, so [`BUGS.md`](../BUGS.md)'s hole-while-armed
entry stays open on its own mechanism; this is only about never reaching the
first append. (That mechanism was fixed separately on 2026-11-06 — next
section but two.)

**Honesty about the diagnosis**: the capture proves the append loop never ran,
and cannot by itself distinguish *parked with segments in hand* from *never
handed a segment* — both read `appended 0, errors 0`. Parking is the leading
explanation because the wiring did not change between the working pass 3 and
this one, and because the device probe already had to write
`video.load(); video.play()` with the comment *"MMS only opens once the element
wants data"* to get its own raw run moving. The other branch got a fix too (see
below), and the diagnostics below make the next capture decisive instead of
inferential.

### The sink window: one lost init segment kills the session (fixed)

The second branch is real and was one badly-timed reconnect away. The worker
muxer emits its init segment **exactly once per session** and survives
reconnects by design (Decision 3) — while `ViewerScreen`'s arm effect
unregistered the segment sink whenever `status` left `'watching'`, which is what
a reconnect does. A segment posted into that window is gone, and
`MsePresenter.pushSegment` drops every later media segment for want of a cached
init: silently, permanently, with the same all-zero signature. The sink now
outlives status changes and is cleared with the presenter, on unmount.

### Diagnostics: make "nothing was appended" say where it stopped

Four fields, chosen so the next capture answers this without a round trip
(`presentationSurface`, plus two overlay rows):

| Field | What it settles |
| --- | --- |
| `segmentsReceived` | 0 against a climbing `muxMediaSegments` ⇒ the worker→main→sink hop, not the appender |
| `segmentsQueued` | at `MAX_QUEUED_SEGMENTS` with 0 appended ⇒ the appender is holding data the system will not take |
| `segmentsDroppedNoInit` | > 0 ⇒ the lost-init path above (permanent once it starts) |
| `mmsStreaming` | ManagedMediaSource's own flag; null on classic MediaSource |

The presenter already counted `queued`; it simply never left `getStats()`. That
is the recurring lesson of this milestone — every silent drop path needs a
counter, or an on-device capture cannot tell a broken hop from a paced one.

## Resume-after-park is a discontinuity (fixed 2026-11-06, on-device pending)

Finding 3 item 5, the last of pass 2's diagnosed-but-unfixed items. It was never
measured: pass 2's holes turned out to be the sample-duration bug, and no
capture since has shown the signature (`bufferedRanges > 1` with
`segmentsAppended` lagging `muxInitSegments + muxMediaSegments`). The mechanism
is reachable by construction, though — MMS parks a fed, paused element, and the
live stream does not stop for it — so it was fixed on the code path, with the
on-device confirmation left as the BUGS.md entry's exit criterion.

**The choice: (b), heal the resume, not (a), keep the playhead following the
edge.** (a) would stop MMS parking at its source, but only by contradicting
Decision 5 and depending on something nobody has measured:

* Decision 5's armed element is *loaded-but-paused* precisely so the phone does
  not run a second decode next to the inline WebCodecs one. A paused element
  that is seeked every few hundred milliseconds decodes from the previous
  keyframe to the target on every seek — continuous dual decode with extra steps,
  on the device where the thermal escape hatches were pre-registered.
  `maybeCatchUp` deliberately never seeks a paused element for this reason.
* Whether MMS un-parks when a paused playhead moves is Apple's undocumented
  water-mark policy. (a) would be a fix whose effect cannot be verified off a
  device and might not exist on one.
* Parking is the system working as designed (it is how MMS saves power while
  nothing is watching), so suppressing it fights the platform for a state
  nobody is looking at.

(b) leaves parking alone and makes its consequence harmless, with one seek per
resume rather than one per tick:

1. **Discard the stale backlog.** Queue overflow (`MAX_QUEUED_SEGMENTS`) no longer
   front-drops one segment at a time; it keeps only what starts at the newest
   queued keyframe, re-queues the newest dropped init if the backlog held one
   (so a parameter change inside it is not lost), counts the media it shed and
   marks the track discontinuous.
2. **Re-anchor at the next keyframe.** That keyframe is the first thing the track
   appends when MMS asks again; once its `updateend` lands it is in `buffered`.
3. **Seek into the newest range and trim the rest.** The playhead moves to the
   live edge of the element's newest range (`end − LIVE_EDGE_REJOIN_S`), and each
   track removes everything before **its own** newest range start. Per track,
   not at the element's intersection start: MSE's `remove()` extends to the next
   random access point, so a video trim ending mid-GOP would delete the rest of
   the GOP it was meant to keep. The trim is a remove, never an append, so it
   runs even while MMS is parked again. The element is back to one buffered range.

If MMS never un-parks while paused, the resume happens at the in-gesture
`play()`: the native player starts on the old range's edge, MMS asks for data,
and within the first appends the heal jumps it to the newest range — a brief
stale picture instead of a stall at a hole.

**Observable on-device**: `presentationSurface.segmentsDroppedOverflow` (segments
the queue shed) and `discontinuitiesHealed` (resumes that found a hole and fixed
it); the overlay's Segments row shows both once nonzero. A capture with a short
`segmentsAppended` and `segmentsDroppedOverflow` 0 is some other cause.

**Coverage**: unit tests against a fake MMS whose SourceBuffer models a
timeline (`msePresentation.test.ts`): park for longer than the queue, resume,
and assert one buffered range ending at the newest frame, a playhead inside it,
and both counters; plus a two-track case asserting each trim stops at that
track's own GOP boundary. Both failed with two ranges before the fix. CI's
`--muxer-check` still cannot reach this (Decision 10: Chrome has no
ManagedMediaSource), so **on-device confirmation is pending**: arm (join, don't
tap fullscreen), wait longer than the queue depth with MMS parked, then tap — the
capture should show `bufferedRanges: 1` throughout, and if
`segmentsDroppedOverflow > 0`, a matching `discontinuitiesHealed > 0`.

## Verification plan (manual, MF5)

On a real iPhone (Safari, plus Chrome-on-iOS for the same-WebKit check),
against the homelab deployment:

1. **Native path**: join a live broadcast → tap fullscreen → native video
   fullscreen with system UI; rotate to landscape; exit via system UI → inline
   viewer resumes seamlessly (the canvas never stopped); `isFullscreen` state
   correct throughout (button icon, menu label).
2. **Latency**: Copy-diagnostics live-edge drift inline vs. in fullscreen —
   record the added buffer depth; confirm it is acceptable for the native mode.
3. **Config change while fullscreen**: trigger an R4/R13 resolution step (or a
   codec pin) mid-view → the fullscreen video re-inits cleanly, no wedge.
4. **Reconnect while armed**: kill the relay pod mid-view → auto-reconnect →
   fullscreen still works without leaving/rejoining (one MMS across attempts).
5. **Probe-failure / VP tier**: a VP-codec broadcast (or a dev-forced probe
   failure) → the tap produces pseudo-fullscreen, no MMS, no video element;
   Feature Gates reads `NativeVideoFullscreen ✗`.
6. **Regression, non-gated**: desktop Chrome + Firefox — fullscreen unchanged,
   DOM has no video element, worker traffic unchanged (assert via logging);
   iPad — tier 1, R22 inert.
7. **Stall watchdog**: the checks under "Stall watchdog" above (recoveries
   counted, system pause respected, zero on a healthy session).
8. **Cost sanity**: ~20 min fullscreen session — battery/thermal; if
   concerning, apply the Decision-5 deferred-arm and/or suspend-inline-decode
   optimizations and re-measure.
9. Record findings + verdicts here; sync README/ROADMAP/CLAUDE; replace the
   R16 BUGS.md entry.

## Rooms (2026-12-30)

A room uses the same path for the one picture on its stage: the focused
stream in Focus, or a stream that is alone there. That is the rule a phone's
fullscreen orientation already follows. The hook is
`features/viewer/useNativePresentation.tsx`, shared with the viewer.

- **Only that stream is armed.** When the target moves, the tile left behind
  sends `disarm`, which drops its worker's muxer and transcoder and frees its
  MediaSource; the next `arm` starts a fresh muxer with a fresh init segment.
  Segments still in flight are dropped until the worker's `muxDisarmed`.
- **Several streams side by side are merged into one video** (Grid and Fit with
  two or more; below). A call's people page keeps pseudo-fullscreen.
- **Only the stream's sound moves to the native player.** Voice and any other
  stream stay on the room's AudioContext. The room's master mute and level are
  mirrored onto the element, which plays outside the mixer.
- **While the player is up its stream stays the target**, so a second stream
  joining does not close it. If the stream leaves the room, fullscreen ends.
- Faces, names and room controls are not visible in the native player.

| Goal | Verified by |
|---|---|
| Lone and focused streams go native on their own, without merging | `RoomScreen.native.test.tsx` |
| One armed stream at a time; no stale segments after a re-arm | same, `workerViewerController.test.ts`, `viewer.worker.test.ts` |
| Fullscreen ends when its element goes away | `useFullscreen.test.ts`, `RoomScreen.native.test.tsx` |
| Picture, stream sound and call voice play on an iPhone, before and after changing focus | **on-device pass pending** |

### Several streams at once (2026-12-30)

Question: can streams shown side by side go native too, merged into one video
in the browser?

| Way | Verdict |
|---|---|
| Fullscreen the whole page | Not on iPhone: MDN's data still lists `Element.requestFullscreen` as iPad only, and the Safari 27 to 27.3 notes don't add it |
| Join the H.264 streams without decoding | No: they differ in size, profile and timing, and one H.264 picture has a single set of parameters |
| **Draw the tiles into one 2D canvas and encode that** | **Built.** The result feeds the existing muxer and presenter |
| Home-screen app (`display: standalone`) | Already works: no browser bars, every tile, face and control, no extra encode. Not the native player |

Why the canvas way is not the one docs/21 found black: that was a **WebGL**
canvas. A `VideoFrame` from a **2D** canvas is not black on iPhone (measured
with `#/debug/camera`), and `capture.ts` already encodes an iPhone's upright
camera from one. "Rejected" below turns down re-encoding for smoother motion of
one stream; showing several is a different trade.

`#/debug/merge` runs the pipeline with streams it makes itself: N H.264
decodes, one 2D canvas, one H.264 encode at 30 fps, the production muxer and
presenter, `useFullscreen`. In headless Chromium on the dev host (software
decode, drawing and encode, so the speeds say nothing about a phone):

| Streams, output | Every stream in the `<video>` | Merged fps | Draw p50 | Encode p50 | Added delay p50 |
|---|---|---|---|---|---|
| 2, 1080p | yes | 29.7 | 21 ms | 50 ms | 595 ms |
| 4, 1080p | yes | 21.0 | 43 ms | 91 ms | 740 ms |
| 4, 720p | yes | 22.6 | 40 ms | 84 ms | 693 ms |

About 500 ms of the delay is the live-edge cushion a single stream has too.

The marks set for an iPhone, in fullscreen: every stream shows and moves,
`mergedFps` at least 27, `skippedEncoderBusy` near 0, `worstTickGapMs` under
200, added delay under 800 ms. It passed all of them (Safari 27.3.1, 1080p):

| Streams | Merged fps | Draw p50/p95 | Encode p50/p95 | Skipped | Worst gap | Added delay p50 |
|---|---|---|---|---|---|---|
| 2 | 29.9 | 13/14 ms | 23/25 ms | 0 | 60 ms | 569 ms |
| 4 | 30.0 | 17/19 ms | 27/29 ms | 0 | 31 ms | 652 ms |

**1080p at 30 fps, not 60** (owner decision, 2026-12-30). Measured at 60 on the
same iPhone, in fullscreen:

| Streams, output | Merged fps | Draw p50/p95 | Encode p50/p95 | Skipped | Presented fps | By eye |
|---|---|---|---|---|---|---|
| 2, 1080p | 59.5 | 11/12 ms | 27/33 ms | 0 | 43.5 | not smooth |
| 4, 1080p | 59.9 | 14/15 ms | 32/45 ms | 0 | 49.7 | not smooth |
| 2, 720p | 60.0 | 9/10 ms | 16/26 ms | 0 | 49.6 | smooth |
| 4, 720p | 60.0 | 11/12 ms | 19/28 ms | 0 | 54.5 | smooth |

Merging and encoding keep up at 60; the player does not at 1080p. 720p would,
but leaves each of 2 or 4 streams 640×360 instead of 960×540, so small text goes
soft. If this is reopened: 900p is the untested size between, and the probe's
`presentedFps` reads low, since it counts the page's frame callbacks (a busy page
misses some) and takes in the player opening and closing. Use
`requestVideoFrameCallback`'s `presentedFrames` between the first and last frame.

How a room does it (`features/room/native/`):

- **Only where the page can't go fullscreen itself**, the gate everything in
  this doc uses. Android, iPad and computers start none of it.
- **Frames come from the tiles' workers** (`transport/frame-fork.ts`): copies
  of what each tile presents, at most two on their way per tile, since a held
  frame is one the decoder can't reuse. On these devices the worker also keeps
  the newest one, for a screen that was already still when the merge began.
  Never the tiles' own canvases: those are WebGL.
- **Drawing and encoding run on the main thread**, as measured, into 1920×1080
  with the stream names drawn in. Faces and call controls are not in it.
- **Before the tap it runs at 1 fps**, because the video must have media loaded
  inside the gesture; at 30 fps only while the player is up. Until the video
  has loaded it runs at 5, so an early tap works. In headless Chromium the
  picture was at its normal delay about 0.75 s after a tap at 1 fps and up to
  1 s at 0.5 fps.
- **The streams' sound stays in the room's mixer**, held back to match the
  picture: 600 ms at the tap, then the measured lag. Voice is never delayed,
  so people talking are ahead of the picture by that much.
- **What the player shows stays until it closes**: streams may join and leave
  it, down to one. It ends with the last.
- **Anything that fails gives fullscreen back to the page**: no H.264 encoder,
  an encoder error or 3 s without an answer, or a refused segment. Safari 27.2
  fixed a stalled H.264 encoder and 27.3 one that buffered too many frames, so
  an older iOS may end up there.

| Goal | Verified by |
|---|---|
| Two or more side by side go native as one, and nothing changes on other devices | `RoomScreen.native.test.tsx` |
| Frame copies are bounded, and a still screen keeps its newest picture | `frame-fork.test.ts`, `render-sink.test.ts` |
| Rates, keyframes, a stalled encoder, a hidden page | `streamMerger.test.ts` |
| Streams' sound is delayed, voice is not | `roomAudio.test.ts` |
| Both streams show and move in the merged video, from a real relay | headless Chromium without the Element Fullscreen API, 2026-12-30 |
| The same on an iPhone, sound in step, over a call too; heat after 20 minutes | **on-device pass pending** |

## Non-goals

- **Custom controls/overlay inside native fullscreen** — impossible under
  `webkitEnterFullscreen`; the system UI is the UI (inherited from R16).
- **Interpolated frames inside the native player** — structurally impossible
  (post-decode synthesis can't be encoded); retained inline instead
  (Decision 9).
- **VP8/VP9 native fullscreen on iOS** — H.264-only in v1 (Decision 11); VP
  broadcasts fall back to pseudo on iPhone.
- **MSE as the inline render path on iOS** (MSE-primary) — rejected
  (Decision 1 / Rejected).
- **An iOS-reachable stats-overlay opener** — the same real diagnosability gap
  R16 noted; a separate small item, not scoped here.
- **`screen.orientation.lock()`** — unavailable on iOS Safari.
- **Server/wire/broadcaster changes** — none; the encoded stream we mux is the
  one already on the wire.

## Rejected

- **MSE-primary on iOS** — drops paced playout, interpolation, and
  live-edge/TimeSync control everywhere on iPhone, runs at buffered latency,
  and forks the iOS viewer from every other platform, all to save the parallel
  path's second decoder. The parallel tee's only extra cost is a worker-side
  muxer and (while armed) a native decoder — paid only on iPhone.
- **The R16 `VideoTrackGenerator` MediaStream tee** — proven black on iOS
  across three on-device passes (docs/21). R22 deletes it (Decision 7).
- **Lazy arm on the fullscreen tap** — the async MMS arm chain (create → add
  SourceBuffer → append → metadata) risks leaving the user gesture and
  producing a dead tap; pre-arm at `watching` (Decision 5), with deferred arm
  as a recorded thermal optimization.
- **Re-encoding interpolated canvas frames to feed the native player at 60 fps**
  — re-encoding H.264 on a phone for a fullscreen button is absurd; the native
  player shows real cadence (Decision 9).
- **WebRTC** for the presentation surface — set aside project-wide, and
  unnecessary: MMS is guaranteed on every gated device that can connect
  (Safari 26.4 ⊃ iOS 17.1).
