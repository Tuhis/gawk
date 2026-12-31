# R95 and R96 — A shared Rust core, and an Android app (docs/99)

**Status**: designed 2026-12-07; owner decisions OD1–OD16 (§2) were taken
the same day in an interview. R95 shipped 2026-12-07. **R96's phase E
(AN1–AN7) was built 2026-12-12** and checked on an API 34 x86_64 emulator
against a locally built relay (§12, R96); phase D (AN0, the device halves of
AN3 and AN5, AN8) waits for the owner to name an acceptance device, and
AN1's release key and AN7's reference-deployment origin are the owner's
steps. Two milestones, in order:

- **R95 — `gawk-rust-core`** (chunks CX0–CX4): every Rust crate more than
  one app uses moves into a new top-level Cargo workspace. It's a move, with
  no change to behaviour or to the wire, and it ships on its own before any
  Android code.
- **R96 — the Android app** (chunks AN0–AN8): a new `gawk-android` module,
  with Jetpack Compose over the shared Rust core. Like the iOS app, it is a
  native broadcaster and a native viewer. Work runs **emulator first**
  (OD4): phase E builds and tests everything an emulator can run, and
  phase D starts once the owner has picked an acceptance device. Its first
  step is **AN0**, a throwaway spike whose pre-registered verdict (§9.2)
  gates the device acceptance of the broadcast pipeline.

Decisions marked *provisional* are confirmed or revised in §12 once AN0
has run. Status lives in [`ROADMAP.md`](../ROADMAP.md).

**Relationship to earlier work**

- **This is the iOS app's design on Android** ([docs/67](67-ios-app.md),
  R65; UX from [docs/70](70-ios-ux-redesign.md), R68). Where this document
  says nothing, docs/67 holds. That covers the wire handling (D13), the
  delta-loss rule, the playout estimator and drop-to-live (D15), the close
  codes, resume (R17), rooms (D21), telemetry and the server picker (D23).
  This document restates only what differs.
- **Watching on Android works today** in Chrome (WebTransport, WebCodecs,
  element fullscreen) and is **not changed**. **Broadcasting doesn't**: no
  Android browser has `getDisplayMedia` (`docs/gotchas.md`). The native
  broadcaster is the reason this milestone exists. The native viewer is in
  scope at the owner's choice (OD1) for parity with iOS: PiP, background
  audio and one app for both.
- docs/67 §3 rejected extracting a neutral shared workspace ahead of iOS,
  and left it to follow "if a third consumer appears". Android is that
  third consumer, so R95 does the extraction.

---

## 1. Why, and what "done" means

- **You can't broadcast from an Android phone or tablet today.** The
  browser can't capture the screen. Android's only way to do it is
  `MediaProjection`, which is native-only.
- **Watching in Chrome is good, but not complete.** There's no PiP from
  the canvas player, and audio stops when Chrome goes to the background.
- **The shared Rust has outgrown its home.** The desktop workspace holds
  the engine and the wire mirror, and the iOS workspace holds the only Rust
  viewer. A third app reaching into both would make two apps release
  couplings of a third. One neutral home removes that tangle.

### R95 milestone acceptance criteria

| # | Goal | Verified by |
|---|---|---|
| C1 | `gawk-rust-core/` holds every crate used by more than one app (`wire`, `engine`, `capture`, `encode`, `audio`, `viewer`, `client`) and the vendored patches. No app workspace has a copy | review; CX4's path gate |
| C2 | **Test parity**: every test and lint that ran on a moved crate before the move runs after it, on the same host and target, with the same count passing and ignored | CX1/CX2 record the before/after lists from CI logs |
| C3 | No behaviour change: the Windows, macOS and Linux desktop artifacts and the iOS app build, and the desktop and iOS suites pass unchanged. No wire change | CI |
| C4 | Every consumer builds against the patched `wtransport` and `quinn-proto` | the engine's existing build guard (docs/38 F-14); CX1 |
| C5 | A change under `gawk-rust-core/` can't merge with a releasing title unless each app it reaches releases, or the PR says which app it deliberately skips | CX3's coupling check, with tests |
| C6 | Every workspace pins the same Rust toolchain | CX1's toolchain check |
| C7 | No live reference to a moved path remains outside `docs/` and changelogs | CX4's path gate in CI |

### R96 milestone acceptance criteria

Pre-registered. "Device" means the acceptance device the owner names
before phase D (OD4). CI can't see device screen capture, a vendor
encoder's behaviour under thermal load, or PiP. As on every native
milestone, the device criteria decide whether R96 works.

| # | Goal | Verified by |
|---|---|---|
| G1 | Starting a broadcast from the Broadcast tab (the system's screen-capture consent, whole display) streams the device's screen and its app audio to the default fleet, with no settings touched. A stock web viewer at `gawk.ioio.fi` plays it | device |
| G2 | A 30-minute broadcast while playing a 3D game: the process is never killed, there's no capture gap over 2 s, peak PSS is recorded, and the thermal status never reaches `THERMAL_STATUS_CRITICAL` | device; logged frame gaps, PSS and thermal status |
| G3 | Glass-to-glass latency from an Android broadcast to a desktop Chrome viewer is ≤ 250 ms, by R14 V4's photographed-reference method | device |
| G4 | A/V sync of an Android broadcast: viewer-reported median `\|avSkewMs\| ≤ 60 ms`, p95 ≤ 120 ms over 60 s (R25's criteria) | device; viewer diagnostics |
| G5 | Rotating the device mid-broadcast: viewers keep playing at the new aspect within one GOP (≤ 500 ms of frozen video) | device |
| G6 | The broadcast survives a relay pod restart, and an app relaunch within the grace period, on the same code (R17 resume) | integration test in CI (relay kill) + device |
| G7 | The native player plays H.264, VP9 and VP8 broadcasts (from Chrome, Firefox and the desktop apps) | emulator + device; Rust tests on recorded streams |
| G8 | Native-player glass-to-glass latency is within 100 ms of Chrome's on the same device and the same H.264 broadcast, both on Balanced | device |
| G9 | PiP and background audio: playback continues in PiP over another app, and audio continues with the screen locked, for 10 minutes each | emulator (functional) + device |
| G10 | A 5 s network outage while watching recovers to the live edge with no permanent added delay (drop-to-live, docs/67 D15) | device (airplane mode) + Rust test |
| G11 | Rooms: an Android broadcast attaches to a room and shows in the room's web view. The Android viewer plays a room of three in grid and focus | emulator + device |
| G12 | Stopping from the system (the projection notification's or status chip's Stop, or revoking consent) ends the broadcast cleanly and keeps the resume token for the grace period | emulator + device |
| G13 | Nothing changes for anyone else: no wire change. The relay change is the R59 `app=android` value, plus the origin on the reference deployment's allowlist. The desktop and iOS suites are unchanged by the shared-crate work in AN2 | CI + review |

---

## 2. Owner decisions (2026-12-07)

| # | Decision |
|---|---|
| OD1 | **iOS-parity v1**: a broadcaster *and* a native viewer, with rooms, PiP, background audio, opt-in telemetry and R37's server picker with per-server secrets, all gating the milestone together. |
| OD2 | **Extract a shared Rust workspace first**, rather than Android depending on crates inside `gawk-ios`. |
| OD3 | **Jetpack Compose** over UniFFI-generated Kotlin bindings, the counterpart of SwiftUI over UniFFI on iOS (docs/67 OD4). |
| OD4 | **No acceptance device yet: emulator first.** Phase E needs none. Phase D starts when the owner names one, and that device is written into §1 and §12 before AN0 runs. |
| OD5 | **The shared workspace is a new top-level `gawk-rust-core/`.** |
| OD6 | **Minimum Android 14 (API 34).** One MediaProjection model (per-session consent, typed foreground services, `MediaProjectionConfig`, `onCapturedContentResize`) and no older code paths. |
| OD7 | **Distributed as sideloaded APKs** to the owner's devices. Play Store distribution is a later milestone (§6). No self-update. |
| OD8 | **MediaCodec is driven from Rust through the NDK** (`AMediaCodec`), for encode and decode, next to `vt.rs`, `mft.rs` and `gst.rs`. |
| OD9 | **`gawk-rust-core` holds every shared crate**: `wire`, `engine`, `capture`, `encode` and `audio` leave `gawk-broadcast-desktop`, and `viewer` and the platform-neutral client core leave `gawk-ios`. |
| OD10 | **No microphone in v1.** App audio only, as on iOS (docs/67 OD8). |
| OD11 | **Package `fi.ioio.gawk`, the `gawk://` scheme**, Origin `gawk://android`, telemetry kind `gawk-android`, metrics `app=android`. |
| OD12 | **Android CI runs on the self-hosted Linux runners.** If those runners have no `/dev/kvm`, only the emulator job falls back to GitHub-hosted `ubuntu-latest` (D22). |
| OD13 | **R95 is its own milestone, before R96**, with one document covering both. |
| OD14 | **The viewer decodes VP8 and VP9 with MediaCodec only.** No libvpx on Android. |
| OD15 | **Core changes release the apps through CI-enforced coupling** (D5), unless the pinned release-please can attribute a second path to a component, in which case that is used instead. |
| OD16 | **A release signing key from AN1**, backed up offline and held as a GitHub Actions secret. PR builds are debug-signed. |

## 3. Alternatives considered and rejected

| Alternative | Why not |
|---|---|
| **Android path-depends on `gawk-ios` crates** | Every viewer fix would become an iOS-owned change that Android has to follow, and `gawk-ios` would become a release coupling for Android (OD2). |
| **One `gawk-mobile` workspace for both apps' cores** | One Rust release unit for two apps, which breaks docs/67 OD5's per-app component. |
| **Extracting only the mobile-shared crates** | It would leave two shared homes, with the desktop workspace still meaning "the engine" (OD9). |
| **Slint, sharing `main.slint`** | Rejected for iOS on the same grounds (docs/67 §3). PiP, projection consent, foreground services and the share sheet are Android-framework APIs, and phone UX isn't the desktop card. |
| **Compose Multiplatform for both apps** | It reopens a shipped SwiftUI app for no Android gain. |
| **A WebView around the SPA** | Android's WebView has no `getDisplayMedia` either, so it can't broadcast, and the gap is the whole reason for the app. For watching it inherits Chrome's limits. |
| **Broadcaster only** | Offered, and declined (OD1). |
| **MediaCodec in Kotlin** | A second, Kotlin implementation of the docs/54 D7 encoder invariants, outside the host-testable policy modules (OD8). |
| **ImageReader → buffers → encoder** (the iOS shape: frames pushed through Rust) | A copy per frame through `ByteBuffer` input, for a gate that Surface input already provides by dropping in the BufferQueue. D9 takes Surface input, and AN0 records whether that drops the way we want (V-5). |
| **libvpx on Android** | Android's compatibility definition requires VP8 and VP9 decoders on every device, and nobody has verified that `shiguredo_libvpx` cross-builds for the NDK (OD14). |
| **`MediaSync`** for A/V sync | Little used, and its behaviour under a flush and a re-anchor is unknown. Releasing codec output buffers at a timestamp against an AAudio clock is the documented pattern, and we own every part of it (D16). |
| **Microphone or camera broadcast** | OD10. Camera broadcasting is a different product (docs/67 OD1). |
| **A Play Store build in v1** | It pulls store policy into this milestone (foreground-service justification, the privacy form, UGC report and block). §6. |
| **Debug-signed APKs only** | Android installs an update only when the signing key matches, so a key that arrives later forces every device to uninstall, losing settings and resume tokens (OD16). |
| **QUIC connection migration** | Same reason as docs/67 D12: the UDP load balancer's conntrack keys on the 5-tuple (docs/22). |

---

## 4. R95 decisions — `gawk-rust-core`

### D1 — Layout

```
gawk-rust-core/
  Cargo.toml            # workspace; members below; [patch.crates-io] → vendor/
  Cargo.lock
  rust-toolchain.toml   # the one pinned compiler (D6)
  README.md
  crates/
    wire/  engine/  capture/  encode/  audio/   # from gawk-broadcast-desktop/crates
    viewer/                                     # from gawk-ios/rust/crates/viewer
    client/                                     # gawk-client: from gawk-ios/rust/crates/core (D3)
  vendor/  wtransport/  wtransport-proto/  quinn-proto/   # from gawk-broadcast-desktop/vendor
  tools/uplinklab/                              # from gawk-broadcast-desktop/tools (an engine lab)
```

`gawk-broadcast-desktop` keeps `crates/{ui,app-windows,app-macos,app-linux}`,
`tools/linux` and its notices. `gawk-ios/rust` keeps `core` (the iOS
UniFFI library: identity, the counting allocator, the Apple broadcast
glue), `broadcast`, `devpub`, `uniffi-bindgen` and R94's `voice`
([docs/98](98-ios-calls.md)). `voice` is platform-neutral but has one
consumer until an app other than iOS joins calls (§6), so it moves to
`gawk-rust-core` with the milestone that gives it a second consumer, not
before.

- **Crate package names don't change** (`gawk-wire`, `gawk-engine`, …), so
  no `use` line changes. Only the `path =` lines do.
- **The move uses `git mv`**, so history follows the files.
- **Each consumer workspace still declares `[patch.crates-io]`**, now
  pointing into `gawk-rust-core/vendor/`. A patch applies only inside the
  workspace that declares it, which `gawk-ios/rust/Cargo.toml` already
  works around today. The engine's build guard (docs/38 F-14) catches a
  consumer that forgets.
- `gawk-rust-core` is **not a release-please component**. It ships
  nothing of its own (D5).

### D2 — Three Cargo workspaces, one source of truth

The consumers stay separate workspaces with their own `Cargo.lock`, as
`gawk-ios/rust` is today, so the desktop's `ui`/Slint graph never enters
the mobile builds. The cost is three lock files that may resolve a shared
dependency differently, and a dependency build for each in CI. Renovate's
lock maintenance already covers several lock files. Moving to one workspace
was the alternative, and the owner placed the apps as separate components
(OD5).

### D3 — The client crate: the platform-neutral half of the iOS core

`gawk-client` takes the modules of `gawk-ios/rust/crates/core` that compile
on every host today and depend on nothing else in `gawk-ios`: `servers`,
`notices`, `localrelay` and `viewer` (the UniFFI viewer surface). They
keep their `uniffi` derives.
UniFFI's library mode generates bindings for every crate linked into the
final library, so the iOS `core` crate links `gawk-client` and Swift sees
the same types. `broadcast.rs` (the `Broadcaster` controller, gated to
Apple today) and `identity.rs` stay in `gawk-ios` for R95. AN2 splits the
controller along an encoder seam.

**`rooms` stays in `gawk-ios` for R95**, with `call`, `camera` and
`camera_stub`. `peek` would move on its own terms (it imports only
`gawk_engine`), but its only consumer is R94's call screen and Android v1
has no calls (§6), so it stays until a second consumer appears. `rooms.rs` imports `gawk_voice` and the core's
`call` and `camera` modules, and `camera.rs` imports `rooms` and
`gawk_broadcast`. Moving it would make `gawk-rust-core` depend by path on
`gawk-ios` crates, which is the coupling R95 exists to remove, or need a
seam, which is a refactor and not a move (C3).

**AN2 splits it for Android, and iOS keeps its own room surface.** Voice
and cameras run through the UniFFI types themselves: `RoomWatcher` is one
`uniffi::Object` with the `voice_*` and `camera_*` methods, `RoomListener`
is a foreign trait with `on_voice`, `on_camera` and `on_camera_view_ticket`,
and `RoomView` carries `voice`, `cameras` and `stream_owners`. The orphan
rule stops `gawk-ios` from adding exported methods to a `gawk-client`
type, and a client type carrying call fields would show Kotlin a voice
and camera API that Android leaves empty. So:

**The rule for AN2: shared controllers are plain Rust, and each app
exports its own.** `gawk-client` exports (UniFFI) only what both apps use
unchanged: `servers`, `notices`, `localrelay`, the viewer surface, the
link parsing and the shared room records. The room and broadcast
controllers move as non-exported cores that each app's core crate drives
from its own exported types. Android's exported types live in
`gawk-android-core`, which isn't linked into the iOS library, so Swift
never sees them and their names can't clash.

- **`RoomCore`** (plain Rust, in `gawk-client`):
  a thin layer over `gawk_engine::room::watch_room_with_identity`
  (already platform-neutral), split in two to match today's thread
  ordering: `RoomCore::new(cfg) -> (RoomHandles { requests, share, stop },
  RoomRun)` runs on any thread, so `RoomWatcher::start` still returns its
  handles synchronously and clones `requests` into `VoiceHost` and
  `CallLoop` first, and `RoomRun::spawn(dialer) -> events` runs on the
  app's room-thread runtime. Plus the call-free summary mapping (tiles,
  people, attach state). It doesn't run a loop of its own, and iOS's
  change is confined to the part of `RoomWatcher::start` that builds the
  session. iOS's
  `CallLoop` (`rooms.rs`) keeps driving the room thread exactly as it
  does now: it consumes every `EngineEvent` first, sends `VoiceJoin`,
  `CameraWatch` and the camera requests down `requests`, adds its
  `ctl_rx`/`cam_rx` arms and its `next_wake` timer, and sets
  `RoomConfig`'s call fields (`want_caps`, `mint_call`,
  `publish_secret`, `creator_token_hex`). Android's loop in
  `gawk-android-core` drives the same core with no call.
- **`BroadcastCore`** (plain Rust, in `gawk-client`): the `Broadcaster`
  controller behind the `EncoderBackend` seam (D25). Its room reports
  carry the engine's `RoomSummary` (an engine type, already call-agnostic)
  with `attached` and `needs_key`, never an app's view, as `RoomCore`'s
  events carry raw `EngineEvent`s. Each app maps it: iOS through
  `room_view()`, which keeps its call fields, Android through the client's
  call-free mapping. iOS keeps `Broadcaster` and `BroadcastListener` in
  `gawk-ios` as thin wrappers, `on_room_state(room: RoomView, …)` keeps its
  signature, and `push_video(pixel_buffer: u64, …)` stays iOS-only.
- **Shared records** move to `gawk-client` and are exported once: the
  link parsing (`GawkLink`, `ParsedLink`, `LinkError`, `parse_gawk_link`,
  `parse_room_input` with `RoomInput`, `room_link`, `watch_link`, `RoomGrant`
  and its `EngineGrant` conversions) and the room records both views use
  (`RoomTile`, `RoomPerson`), and the broadcaster's records and enums
  that both apps' listeners take (`Quality`, `FrameRotation`,
  `BroadcastOptions`, `AudioDescription`, `BroadcastStatus`,
  `BroadcastCounters`, `BroadcastRoomEvent` and the rest exported from
  `broadcast.rs` today, except what names a `CVPixelBuffer`). In library
  mode Swift sees them from the client crate under the same names.
- **iOS keeps `RoomWatcher`, `RoomListener`, `RoomView`, `Broadcaster`
  and `BroadcastListener`** in `gawk-ios`, with unchanged UniFFI
  signatures. Swift doesn't change, and AN2's acceptance says so.
- **Android's exported types** (in `gawk-android-core`) are named for
  Android: `AndroidRoom`, `AndroidRoomListener`, `RoomSnapshot`,
  `AndroidBroadcaster`, `AndroidBroadcastListener`.

- **The Swift-specific doc comments** ("as Swift sees it") are generalised
  to "as the app sees it". The code is unchanged.
- **A risk for CX2**: UniFFI may emit the moved types into a second
  generated Swift file. The Xcode project is generated (docs/67 D2), so
  CX2 adds that file to `project.yml`. The Swift sources must compile
  unchanged; a rename in Swift is a CX2 failure, not a fix-up.

### D4 — CI: the shared crates get their own workflow

After the move, `cargo test --workspace` in `gawk-broadcast-desktop` no
longer runs the shared crates' tests, because they're no longer members.
So:

- **A new `rust-core.yml`**, triggered on `gawk-rust-core/**` and
  `gawk-server/wire/**`. It runs on the self-hosted runners, in the
  `ubuntu:24.04` container (docs/58 D12: on Linux, `capture` and `audio`
  compile the GStreamer and PipeWire bindings). It runs `cargo test
  --workspace`, host clippy, clippy for `x86_64-pc-windows-msvc` through
  cargo-xwin with docs/38 D18's clang-cl wrapper, the vendored
  `quinn-proto` congestion test, and the real-relay integration suite
  (`relay_integration`, `relay_viewer`). Shared crates' macOS- and
  iOS-gated code is still compiled and linted by `broadcast-desktop.yml`'s
  `macos` job and by `ios.yml`, which keep their shared-path triggers,
  repointed.
- **Test parity (C2)**: CX1 and CX2 each list, from CI logs, every test
  binary and lint invocation that touched a moved crate before the move,
  and show the same list passing after it.
- **Coverage floors** (docs/43) follow the crates to `rust-core.yml`.
- **The license gate** stays per shipped graph (desktop, iOS, later
  Android), because cargo-deny judges what ships. `gawk-rust-core` gets no
  `deny.toml`.
- `desktop-ci-image.yml` rebuilds its image when
  `gawk-rust-core/rust-toolchain.toml` changes.

### D5 — Releasing: coupling enforced in CI

Release-please attributes a commit to a component by path. A fix under
`gawk-rust-core/` sits under no component, so it would release nothing.
Today an engine fix releases the desktop apps automatically, and R95 must
not quietly lose that.

1. **CX0 checks first** whether the pinned `release-please-action`
   (v5) can attribute a second path to a component. If it can, each app's
   component gains `gawk-rust-core/` and this rule is the whole of D5.
2. **Otherwise**, a `core-coupling` job in `ci.yml` applies to a PR whose
   title is releasing (`feat`, `fix`, `perf`, or `!`) and that changes
   `gawk-rust-core/` outside `tests/`, `**/testdata/**` and `*.md`. The job
   fails unless the PR has, for each app (`gawk-broadcast-desktop`,
   `gawk-ios`, and after AN1 `gawk-android`), either a commit touching
   that app's directory or a `core-no-release:<app>` label. The check's
   own decision logic has unit tests (a script under `tools/`, like
   `gen-notices.py`).
3. `CONTRIBUTING.md`'s "A shared desktop crate change is a `gawk-ios`
   change too" becomes "A `gawk-rust-core` change is a change to every app
   it reaches", naming the check and the labels.

### D6 — One toolchain

`gawk-rust-core/rust-toolchain.toml` is the pinned compiler. The consumer
files keep their own components and targets (iOS: `llvm-tools` and the two
iOS targets; Android: the NDK targets), but their `channel` must equal the
core's. A step in `rust-core.yml` fails on a mismatch. Renovate bumps the
toolchain as one grouped PR across all of them.

### D7 — Documentation follows the code

Updated in CX4: `CLAUDE.md`'s repository layout (a `gawk-rust-core` entry,
and the desktop and iOS entries' "by path" wording), `CONTRIBUTING.md`
(D5, the local test commands), the three module READMEs, `wire.go`'s mirror
comment and `wire.ts`'s pointers, and `docs/gotchas.md` entries that name
a live path. **Historical design docs are not rewritten**: a path in a
dated decision records where the file was then. The path gate (C7) has a
test fixture and excludes `docs/` and `CHANGELOG.md`.

---

## 5. R96 decisions — the Android app

### D8 — Layout: `gawk-android/`, a Rust workspace and a Gradle project

```
gawk-android/
  rust/                       # Cargo workspace; path deps on gawk-rust-core
    Cargo.toml                # [patch.crates-io] → ../../gawk-rust-core/vendor
    rust-toolchain.toml       # channel = core's; targets aarch64-linux-android, x86_64-linux-android
    crates/core/              # gawk-android-core: the cdylib Kotlin loads (identity, JNI handoff, Android glue)
    crates/uniffi-bindgen/
  app/                        # Gradle (Kotlin DSL), one :app module
    build.gradle.kts          # cargo-ndk task builds the .so per ABI before merge*JniLibs
    src/main/kotlin/fi/ioio/gawk/…
  CHANGELOG.md  README.md  THIRD-PARTY-NOTICES.md
```

- **One `.so`** (`libgawk_android_core.so`) per ABI: `arm64-v8a` for
  devices, `x86_64` for the emulator. 32-bit ABIs aren't built, because
  API 34 devices are 64-bit in practice and the emulator image is x86_64.
- **UniFFI Kotlin bindings** (they use JNA) are generated at build time
  from the built library (library mode) and never committed, as on iOS.
- **One hand-written JNI entry point** sits beside UniFFI, for the two
  things UniFFI can't carry: surfaces, in both directions (the encoder's
  persistent input surface Rust → Kotlin for the VirtualDisplay, D9, and
  each player's `Surface` Kotlin → Rust as an `ANativeWindow`, keyed by
  viewer ID through `attachSurface(id, …)`/`detachSurface(id)`, D15/D16),
  and the Android `Context` that `rustls-platform-verifier` must be
  initialised with (D13). It uses the `jni` crate, and nothing else
  crosses it.
- The Gradle wrapper and its checksum are committed. Gradle dependencies
  are pinned, and Renovate covers them.

### D9 — Capture: MediaProjection into the encoder's persistent Surface

```
MediaProjectionManager.createScreenCaptureIntent(createConfigForDefaultDisplay())
  → consent → foreground service (type mediaProjection) → getMediaProjection
  → createVirtualDisplay(w, h, dpi, AUTO_MIRROR, persistentInputSurface)
                     │  (frames go GPU → encoder; no copy, no Kotlin per frame)
                     ▼
     AMediaCodec H.264 encoder (encode/mediacodec.rs, D10), Surface input
                     │ Annex-B, SPS/PPS prepended to every IDR
                     ▼
   engine session (send policy, resume, timesync, parity, telemetry; R73's
   reliable carrier as the engine negotiates it) ─▶ wtransport ─▶ relay
AudioRecord(AudioPlaybackCaptureConfiguration(projection)) ─▶ Framer ─▶ libopus (D12)
```

- **The whole display, by configuration.** `createConfigForDefaultDisplay()`
  (API 34) asks for the display, not a single app, in line with
  CLAUDE.md's whole-screen preference: a single-app share stops following
  the user when they switch to a game. Whether the consent sheet on the
  acceptance device still offers a single app is V-1.
- **A persistent input surface** (`AMediaCodec_createPersistentInputSurface`,
  handed to Kotlin through D8's JNI entry) is what the VirtualDisplay
  draws into. It outlives the encoder, so a rotation or a quality change
  recreates the codec without recreating the VirtualDisplay or asking for
  consent again (D11). On API 34, a `MediaProjection` permits one
  `createVirtualDisplay`.
- **Frame pacing**: Surface input has no per-frame hook in Rust. The
  encoder is configured with `KEY_MAX_FPS_TO_ENCODER = 60` (the role of
  `capture`'s `FpsGate`) and `KEY_REPEAT_PREVIOUS_FRAME_AFTER` = 100 ms. A
  static screen produces no frames, and without repeats a forced IDR would
  wait for the next change. Backpressure is the BufferQueue's: when the
  encoder is behind, the producer drops (favor dropped frames).
  `ENCODER_MAX_IN_FLIGHT` has nothing to gate on this path. Whether the
  queue drops rather than stalls is V-5.
- **The clock**: VirtualDisplay buffers carry `CLOCK_MONOTONIC`
  timestamps, `AudioRecord.getTimestamp(…, TIMEBASE_MONOTONIC)` uses the
  same clock, and Rust's `Instant` on Android is `CLOCK_MONOTONIC`. So the
  engine's `MonotonicClock` serves both, and A/V skew is zero by
  construction. V-4 verifies the encoder's output PTS on the device.
- **A synthetic source for phase E** (debug builds only, like docs/67 D27):
  a Kotlin renderer draws a moving pattern with a frame counter and clock
  into the same persistent surface (`lockHardwareCanvas`), with rotations
  on a timer, plus a tone fed to the same `Framer`. Everything from the
  encoder down is the real pipeline.

### D10 — Encode: `encode/mediacodec.rs`, the docs/54 D7 invariants

A new backend beside `vt.rs`, `mft.rs` and `gst.rs`, gated
`cfg(target_os = "android")`, with its policy (the config cascade and how
each refusal is classified) in a portable `mediacodec_policy.rs` that runs
as a host test, as `vt_policy` does.

| docs/54 D7 invariant | On MediaCodec |
|---|---|
| Hardware only, no software rung (docs/38 §7) | Choose an encoder that `isHardwareAccelerated()` for `video/avc`. A device with none is refused with the desktop's message. **Phase E is the exception**: the emulator has only `c2.android.avc.encoder`, so debug builds accept a software encoder on an emulator (`ro.kernel.qemu`) and say so in the stats sheet |
| Low latency | `KEY_LATENCY = 1` (or 0 where the encoder allows it), `KEY_PRIORITY = 0` (realtime), `KEY_OPERATING_RATE` = 60, no B-frames (`KEY_MAX_B_FRAMES = 0`), Baseline or Constrained High as the cascade finds |
| Forced 500 ms GOP | `KEY_I_FRAME_INTERVAL = 0.5` (a float since API 25), **plus** an app-side timer that sends `PARAMETER_KEY_REQUEST_SYNC_FRAME` when 500 ms pass without an IDR, because vendor encoders treat the interval as a hint |
| On-demand IDR | `PARAMETER_KEY_REQUEST_SYNC_FRAME` |
| SPS/PPS before every IDR, Annex-B, empty extradata (docs/38 D10) | `KEY_PREPEND_HEADER_TO_SYNC_FRAMES = 1`. If the encoder ignores it, the backend prepends the stored `csd-0`/`csd-1` itself. The `codec-config` buffer is never sent alone |
| Rate control | CBR where `isBitrateModeSupported(CBR)`, else VBR at D11's mean, with peak = D11's peak. `PARAMETER_KEY_VIDEO_BITRATE` changes the rate live |
| Trial gate before going live | A trial session built like the live one encodes synthetic frames before the code is shown. A cascade step that fails configure or emits nothing in 1 s is refused and the next tried |

Vendor encoders differ more than VideoToolbox does. The cascade and its
order are *provisional* until AN0 records which steps the acceptance
device takes (V-2).

### D11 — Rung, rotation and thermals *(provisional)*

- **Rung**: docs/67 D8's, unchanged: the long edge fit into 1920 with
  `capture::fit::fit_within`, 60 fps cap, 8 Mbps peak / 75 % mean,
  500 ms GOP, and **Cellular** (720p30, 3 Mbps) chosen automatically on a
  metered network (D18). The rung table becomes shared code in AN2
  (`gawk-client`), not a copy.
- **Rotation is a resolution change** (docs/67 D9): on
  `MediaProjection.Callback.onCapturedContentResize` (API 34), debounced
  500 ms, the app calls `VirtualDisplay.resize` with the new fitted size
  and recreates the encoder on the same persistent surface **inside the
  same publish session**: a new `DecoderConfig` and an IDR, with the code
  unchanged. Whether the display arrives upright in both orientations is
  V-3. Android rotates the mirrored display for us, which is expected but
  is checked.
- **Thermals**: `PowerManager.addThermalStatusListener`. At
  `THERMAL_STATUS_SEVERE` step down one rung and say so in the live status.
  At `CRITICAL` drop to Cellular. Never stop the broadcast for heat.

### D12 — App audio: playback capture, read from what arrives

- **Source**: `AudioRecord` built with
  `AudioPlaybackCaptureConfiguration(projection)`, matching usages `MEDIA`,
  `GAME` and `UNKNOWN`, requesting 48 kHz stereo PCM float. **This needs the
  `RECORD_AUDIO` runtime permission**, even though no microphone is
  captured (OD10). The app asks once, explaining it as "to send the sound
  your games make", and broadcasts video-only if refused.
- **Apps can opt out** (`allowAudioPlaybackCapture="false"` or a capture
  policy), and those apps are silent in the broadcast. The live status
  shows "No app audio" after 5 s of digital silence while capturing, so
  the user can tell an opted-out game from a broken pipeline. AN0 records
  which of a short list of popular games opt out (V-6).
- **The format comes from the stream**, not from the request
  (`AudioRecord.getFormat()`), as docs/67 D11 does. The resampler that
  iOS's `broadcast/audio.rs` already has moves to `gawk-client` in AN2 and
  is shared.
- **Encode**: the shared `audio` crate, unchanged (R25: libopus 48 kHz
  stereo, 128 kbps, 20 ms, DTX/FEC off, `RESTRICTED_LOWDELAY`). Audio never
  fails a broadcast (R25 Decision 6).

### D13 — Transport: the engine's, with Android's trust store

- **The engine, unchanged**, on docs/67 D12's current-thread runtime on one
  thread. Android's low-memory killer treats a foreground service better
  than iOS's jetsam treats a backgrounded app, but the reasons for one
  thread still hold, and AN0's PSS measurement (V-7) can relax it.
- **TLS roots**: `engine/transport.rs` uses `rustls-platform-verifier` on
  iOS. AN2 widens that `cfg` to Android. On Android the crate checks
  through the system's `X509TrustManager`, needs its companion Kotlin
  component in the APK (shipped as a local Maven repository inside the
  crate's source), and needs a one-time init with the app `Context`
  through D8's JNI entry before the first dial.
- **No connection migration**. A path change (D18) means reconnecting with
  the resume token (docs/67 D12).
- **`self-update` off**: the Android graph depends on the engine with
  `default-features = false`, and `android.yml` asserts it as `ios.yml`
  does.

### D14 — Lifecycle: projection and foreground service onto the engine's states

| Android | Engine |
|---|---|
| Consent granted; the `mediaProjection` foreground service starts in the foreground, then `getMediaProjection` | Start capture. With a stored resume token for the selected server, `/publish/{id}` with it (R17); otherwise mint. Show the code |
| `onCapturedContentVisibilityChanged(false)` (API 34: the captured content is hidden) | Nothing: the display is captured, so it is always visible. Logged for V-1 |
| The user's Stop: the app's **Stop**, the projection notification's action, the status-bar chip, or `MediaProjection.Callback.onStop` from a revocation (G12) | Close the session cleanly. Keep the resume token for the grace period |
| Process death (low-memory killer, crash, an OEM battery manager) | Nothing runs. The relay holds the slot through the GC grace, and the next start (with new consent: API 34 requires it every session) reclaims it with the stored token (G6) |
| Close code 4000, 4004 or 4006, or a `SessionClosing` naming one (`engine::resume::terminal_for_publisher`) | Stop the projection and show the engine's sentence for that code, from `engine::resume::close_code_message`, never restated |
| 4001–4003, transport loss | The engine's resume loop, unchanged |

The broadcast's notification (required for the foreground service) shows
the code and a **Stop** action, and opens the app when tapped. On API 34+
the user can swipe it away (only media-session, CallStyle and DPC
notifications are exempt). That doesn't stop the service, and a
`deleteIntent` re-posts it, so the code stays one pull-down away (D19).

### D15 — The viewer core: the shared one

`gawk-viewer` and `gawk-client`'s viewer surface, as moved by R95, with
one change in AN2: **libvpx becomes a default-on cargo feature (`vpx`)**,
on `gawk-viewer` and on `gawk-client`, which forwards it to
`gawk-viewer/vpx`. In `gawk-client`'s manifest: `gawk-viewer = { …,
default-features = false }`, `vpx = ["gawk-viewer/vpx"]` and
`default = ["vpx"]`, because a default dependency there would switch
libvpx back on through feature unification. Android depends on
`gawk-client` and `gawk-viewer` with `default-features = false`, as it
does on the engine (`self-update`), and `android.yml` asserts that
`shiguredo_libvpx` is absent from the Android `cargo tree` (D22).
Default-on keeps `rust-core.yml`'s `cargo test --workspace` running the
VP8/VP9 fixture tests and the docs/43 coverage floor where they are.
`tests/decode_fixtures.rs` imports `decode::vpx` unconditionally, so its
VP8/VP9 cases get `cfg(feature = "vpx")`, leaving the H.264 and Opus
ones running. A separate step in `rust-core.yml`, `cargo test -p
gawk-client --no-default-features --lib` (scoped to the crate so the
engine's features stay as they are), runs the dispatch test below with
`vpx` off.
`gawk-client`'s viewer surface uses libvpx directly (`VpxDecoder`, the
`Video::Vpx` variant, the NV12 conversion and its tests), so those get
`cfg(feature = "vpx")` too, and iOS turns the feature on through
`gawk-client` (the import, `Video::Vpx`, its decode arm, the
`VpxCodec::from_codec_string` / `VpxDecoder::new` arm in the
`VideoConfig` match, `nv12()` and the test planes). `Nv12Frame` and
`on_nv12` don't touch libvpx and stay ungated.

Gating alone would leave a VP8 or VP9 `VideoConfig` falling through to
`Video::Unsupported` on Android, which fails G7. On iOS `on_h264` hands
Swift Apple-shaped samples, but Android decodes in Rust (OD8, D16), so no
frame should cross to Kotlin at all. AN2 adds:

- **`gawk-viewer/decode/mediacodec.rs`** (`cfg(target_os = "android")`):
  one `AMediaCodec` decoder per stream for H.264, VP9 and VP8, output to
  the `ANativeWindow` the player hands over (D16).
- **A `Video::MediaCodec` variant in `gawk-client`'s viewer bridge**,
  `cfg(target_os = "android")`, chosen for all three codecs. No method is
  added to `ViewerListener`: it's a foreign trait, so a new method would
  have to be implemented in Swift.
- **Codec dispatch as a pure function** (codec string, the `vpx` feature
  and the target → which decoder), so a host test can check Android's
  configuration: with `vpx` off, a VP8 or VP9 `VideoConfig` selects
  MediaCodec and never reaches `on_unsupported_codec`.
- **Surfaces by viewer ID**: `Viewer` gains a `cfg(target_os = "android")`
  exported `id()`. D8's JNI entry takes `attachSurface(id, surface)` and
  `detachSurface(id)`, looks the viewer up in a registry, and hands it the
  `ANativeWindow`. That's how each tile of a room grid gets its own
  surface, and how D16's `setOutputSurface` lifecycle reaches the codec.
  A cfg'd method doesn't reach Swift.
- **Audio and flush stay in Rust on Android**: an AAudio sink in
  `gawk-viewer/output/aaudio.rs` (D16), one clock shared by it and the
  MediaCodec sink, and the bridge handles `Flush` itself (codec and
  stream, D16's drop-to-live). On Android the bridge never calls
  `on_h264`, `on_nv12`, `on_audio` or `on_flush`: Kotlin gets status and
  stats only. `ViewerListener` is a foreign trait, so Kotlin implements
  those four as no-ops; that's deliberate, and adding an Android-only
  method instead would force a Swift change.

For the decoder's config, the H.264
helpers already give an `avcC` record or SPS/PPS lists. MediaCodec wants
`csd-0`/`csd-1` (or in-band Annex-B), and AN2 adds that shape beside the
`AVSampleBufferDisplayLayer` one, tested on the same vectors.

### D16 — Playout: MediaCodec to a Surface, timed against an AAudio clock

- **Video**: one `AMediaCodec` decoder per stream, output to the player's
  `SurfaceView` (its `Surface` handed through D8's JNI entry),
  `KEY_LOW_LATENCY = 1` where the decoder lists `FEATURE_LowLatency`.
  Output buffers are released with `AMediaCodec_releaseOutputBufferAtTime`
  at the frame's presentation time on `CLOCK_MONOTONIC`, which is the
  Android equivalent of the iOS synchronizer presenting on vsync. H.264,
  VP9 and VP8 take the same path. A `DecoderConfig` change re-creates the
  decoder (docs/67 D9's rotations).
- **Audio**: Opus is decoded by libopus in Rust (docs/67 D16) and written
  to an **AAudio** output stream (`PERFORMANCE_MODE_LOW_LATENCY`, usage
  `MEDIA`) from Rust. `AAudioStream_getTimestamp(CLOCK_MONOTONIC)` gives
  the frame position that's actually playing, and that's the **master
  clock**: video presentation times are mapped through it, so A/V sync
  holds when the audio path's latency changes (a Bluetooth headset).
  Without audio the clock is `CLOCK_MONOTONIC` itself.
- **Offset**: docs/67 D15's estimator, shared code, unchanged:
  `clamp(arrivalP95 − arrivalMin + 34, 50, 350)` ms, seeded at 150 ms,
  slewed in the timestamps. Presets **Balanced** and **Lowest latency**
  as on iOS.
- **Drop to live**: unchanged (docs/67 D15). Flush the codec and the
  AAudio stream, wait for the next keyframe, re-anchor.
- **Surface lifecycle**: when the activity loses its surface (background
  without PiP), the decoder is stopped and audio continues. When a surface
  returns, `AMediaCodec_setOutputSurface` re-attaches it if the codec
  lives, otherwise the codec restarts at the next keyframe.

### D17 — PiP and background audio

- **PiP**: the player activity sets `PictureInPictureParams` with the
  stream's aspect ratio and `setAutoEnterEnabled(true)`, so going home
  enters PiP. The `SurfaceView` keeps its surface through the transition,
  so decoding doesn't restart. A play/pause remote action only (no scrubber:
  it's live).
- **Background audio**: while watching, a foreground service of type
  `mediaPlayback` with a `MediaSession`, so audio continues with the
  screen locked and the session appears in the system's media controls.
  Leaving the player stops the service.
- **A broadcaster watching someone else** runs both services. That works,
  and AN0 measures its cost.

### D18 — Settings, secrets, network, links

| What | Where / how |
|---|---|
| Selected server, room to attach, quality, playout preset, telemetry opt-in | Jetpack DataStore |
| Per-server secrets (R37), R17 resume tokens | A file encrypted with an AES-GCM key in Android Keystore. The key requires no user authentication and no unlocked device, so a broadcast resumes behind a locked screen (iOS: `AfterFirstUnlock`). Not `EncryptedSharedPreferences`, which is deprecated |
| Path changes, metered networks | `ConnectivityManager.NetworkCallback`: a change of the default network tells the engine to reconnect with its token. `NET_CAPABILITY_NOT_METERED` absent selects Cellular (D11) |
| Links | An intent filter for `gawk://watch/<CODE>`, `gawk://room/<CODE>` and `relay=` (docs/67 D20, parsed by `gawk-client` from AN2, D3). Verified `https://gawk.ioio.fi` App Links need `/.well-known/assetlinks.json` from `gawk-app`'s nginx, and belong with distribution (§6) |

R67's "open in the desktop app" offer stays off on Android (docs/69 G3).
Offering the Android app from `gawk-app` belongs with distribution.

### D19 — The UI: Compose, the iOS app's information architecture

Three tabs, **Watch**, **Broadcast** and **Settings**, with one code box
for broadcasts and rooms, the player with controls on tap, and the room
grid and focus. This is docs/70's structure and its labels, rendered in
Material 3 with gawk's dark tokens (from `gawk-app/src/styles/global.css`,
checked by a script like `gawk-ios/scripts/check-theme.sh`). No Live
Activity counterpart in v1: the broadcast's foreground notification is the
glanceable surface. Before the UI chunk, mockups are drawn with the real
labels and no invented features (the house rule for mockups).

### D20 — Identity, origin, metrics, telemetry

- **Distribution** `gawk-android`, injected with
  `engine::defaults::set_this` from `gawk-android-core`'s `identity.rs`;
  telemetry `kind: "gawk-android"`.
- **Origin** `gawk://android` on every dial. The reference deployment's
  relay values (`Tuhis/ioio`) gain it before the first device dial (AN7).
- **Metrics**: `app=android&os=android`. `os=android` is already in R59's
  vocabulary (`gawk-server/internal/clientinfo/clientinfo.go`). `app`
  gains `android` in a `gawk-server` commit. An older relay labels the app
  `other`, which is the designed degradation.
- **Telemetry**: opt-in, as on iOS (docs/67 D23). `gawk-telemetry` accepts
  the kind.

### D21 — Phases: emulator first

| Runs in the emulator (phase E) | Device only (phase D) |
|---|---|
| The whole app, every screen and flow | Whether the process survives 30 min behind a game (OEM battery managers included) |
| The Rust core (an `x86_64-linux-android` build of the same code) | PSS behind a game, and how close the low-memory killer comes |
| MediaProjection consent and capture of the emulator's display, if the emulator delivers it (V-9) | Hardware encode behaviour: the cascade, GOP compliance, latency (V-2) |
| The pipeline from D9's synthetic source down, through the emulator's software encoder | Thermals and battery |
| The viewer end to end: MediaCodec decode (the emulator's software Codec2 decoders), AAudio, A/V sync, drop-to-live, PiP, background audio | Glass-to-glass latency on a real path; G8's comparison with Chrome |
| Rooms, links, the server picker, telemetry, Keystore | Hardware decoder instance limits in a room (V-8) |
| Network changes (emulator network controls) | Cellular, and Wi-Fi ↔ cellular handover |

Phase E proves the code is correct and phase D proves it fits. No emulator
number is ever quoted as evidence for G2, G3, G4 or G8.

### D22 — CI: `android.yml`

- **Triggers**: `gawk-android/**`, `gawk-rust-core/**`,
  `gawk-server/wire/**`. `rust-core.yml` doesn't need to watch
  `gawk-android/rust/**`, because the Android crate is a consumer, not a
  shared crate.
- **Rust**: in the `ubuntu:24.04` container with the NDK, `cargo test` for
  the host-testable Android crates, `cargo ndk` builds for `arm64-v8a` and
  `x86_64`, clippy for `aarch64-linux-android`, the `self-update`
  assertion, an assertion that `shiguredo_libvpx` is absent from the
  Android `cargo tree` (D15), and cargo-deny with the Android graph's targets.
- **Gradle**: `assembleDebug`, unit tests, lint, and the Gradle
  dependencies' licences through `tools/licenses/gen-notices.py`, extended
  for Maven artifacts, against the same allowlist.
- **Emulator**: an x86_64 API 34 image with KVM. Instrumented tests run
  the D9 synthetic broadcast against a `gawk-server` built in the job
  (the emulator reaches the host at `10.0.2.2`, with the dev stack's
  certificate lane, docs/41), checked from the host by `gawk-client`'s
  viewer, and a viewer smoke test against `gawk-pubsim`. **Decode
  fixtures**: a cargo-ndk test binary, pushed and run over `adb`, decodes
  the three committed fixtures (`h264-320x240.h264`, `vp8-320x240.ivf`,
  `vp9-320x240.ivf`) through `mediacodec.rs` on the emulator's Codec2
  decoders and checks frame count and size. That's G7's "Rust tests on
  recorded streams" on Android.
  This is the publisher-through-restart and viewer integration pair of
  docs/67 D24, on Android. If the self-hosted runners lack `/dev/kvm`,
  only this job runs on GitHub-hosted `ubuntu-latest` (OD12), and AN1
  records which.
- **Artifacts**: a debug-signed APK on every PR. On a push to `main` that
  moves `gawk-android`'s version (a release) and on a manual run, a
  release-signed APK (OD16), attached to the GitHub release by
  `android.yml`'s `release` job. The release PR builds the same APK
  unsigned, so a broken release build shows before the merge. That's the
  sideload path (OD7). Until 2026-12-30 every matching push to `main` built
  the signed APK.

### D23 — Versioning, signing, conventions

- **A `gawk-android` release-please component** (tag
  `gawk-android/vX.Y.Z`, starting at 0.1.0). `versionName` is the
  component version, and `versionCode = major × 1 000 000 + minor × 1 000
  + patch`, which is monotonic as SemVer is.
- **Signing (OD16)**: AN1 generates one RSA-4096 release keystore. The
  owner keeps the offline backup, and the keystore and its passwords are
  Actions secrets used only by the release job. Losing it means no update
  for any installed copy, so the backup is a checklist item in AN1's
  acceptance. A later Play Store milestone can register it as the app
  signing key, so installed devices keep updating.
- **Commit scope `android`** in `CONTRIBUTING.md`'s table, with D5's
  check extended to it.
- **Notices**: `gawk-android/THIRD-PARTY-NOTICES.md` (the Android Rust
  graph plus the Gradle dependencies), shown under Settings → Open-source
  licences (R72's posture).
- **CLAUDE.md** gains a `gawk-android` entry when AN1 lands, with the
  facts the tree doesn't show: the path dependency on `gawk-rust-core`, the
  JNI handoff, the persistent input surface, and that the release key
  can't be replaced.

### D24 — Identifiers

| What | Value |
|---|---|
| `applicationId` / namespace | `fi.ioio.gawk` |
| URL scheme | `gawk://` |
| Label | gawk |
| Foreground service types | `mediaProjection` (D9), `mediaPlayback` (D17) |
| Permissions | `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `RECORD_AUDIO` (D12), `POST_NOTIFICATIONS`, `INTERNET`, `ACCESS_NETWORK_STATE` |
| `minSdk` / `targetSdk` | 34 / the newest stable SDK at AN1 |

The `applicationId` and the signing key are permanent once a device has
installed the app.

### D25 — What R96 changes outside `gawk-android`

All in AN2 or AN7, each carrying the coupling commits D5 asks for:

- **`gawk-rust-core`**: `encode/mediacodec.rs` and its policy; the
  `cfg` widening for `rustls-platform-verifier`; `BroadcastCore`, the
  `Broadcaster` controller as plain Rust behind an `EncoderBackend` seam
  (VideoToolbox pushed frames on iOS, Surface input on Android), with the
  rung table and resampler moved alongside; `RoomCore`, the shared room
  records and the link parsing (D3); the default-on `vpx` feature, the
  MediaCodec decoder, codec dispatch, viewer IDs and the AAudio sink
  (D15); and the MediaCodec config shape.
- **`gawk-ios`**: keeps `vpx` on (the default), and keeps its exported
  `Broadcaster`, `BroadcastListener`, `RoomWatcher`, `RoomListener` and
  `RoomView`, now driving `BroadcastCore` (with its existing
  `pipeline.rs` as the encoder backend) and `RoomCore` (D3). Swift
  doesn't change.
- **`gawk-server`**: `app=android` in `clientinfo`.
- **`gawk-telemetry`**: accepts the `gawk-android` kind.
- **Reference deployment (`Tuhis/ioio`)**: `gawk://android` in the relay's
  `allowedOrigins`.

---

## 6. Non-goals

- **Play Store distribution**: signing in CI is in scope, but store
  upload, the Data safety form, foreground-service declarations, UGC
  report and block (with R39/R40), App Links with `assetlinks.json`, and
  how `gawk-app` offers the app are a later milestone.
- Microphone and commentary (OD10); camera broadcasting.
- Joining a call: R94's room voice and cameras in the iOS app
  ([docs/98](98-ios-calls.md)) have no Android counterpart in v1. The
  Android room player watches streams only, and a later milestone ports
  R94 on top of the shared core.
- R19 reliable delivery, R21 DVR and R30 striping in the viewer (as
  docs/67 §5).
- Any change to the web app on Android.
- Tablets and foldables get the phone layout, adapted with window size
  classes. No dedicated large-screen design in v1.
- 32-bit ABIs, Android TV, ChromeOS-specific work.

## 7. What deliberately does not exist

Inherited from docs/67 §6: no software encode in release builds, no
viewer→server keyframe back-channel, no auto-resume through
4000/4004/4006 (publisher) or reconnect through 4000/4006 (viewer), no
second clock, no QUIC connection migration, no self-update, and no raw
broadcast IDs in logs or telemetry. Added here: no libvpx on Android
(OD14), no Kotlin implementation of encoder policy (OD8), no
`EncryptedSharedPreferences`, and no wire mirror in Kotlin (Kotlin sees
UniFFI records only).

## 8. Risks

| Risk | Mitigation |
|---|---|
| Vendor encoders ignore the GOP interval, the prepend-headers key or CBR | D10's app-side IDR timer and header prepend; the trial gate; AN0 records the device's behaviour (V-2) |
| OEM battery managers kill the foreground service behind a game | AN0 measures on the acceptance device; the app links to the system's battery-optimisation exemption from Settings; resume within the grace covers a kill (G6) |
| Popular games opt out of playback capture | D12's "No app audio" status; V-6 records which games do |
| `RECORD_AUDIO` alarms users for a broadcaster that captures no microphone | D12's explanation before the system prompt; video-only if refused |
| R95's move breaks a test silently by dropping it from CI | C2's before/after test lists |
| A core change stops releasing the desktop apps | D5's coupling check |
| Three lock files resolve a shared dependency differently | Renovate lock maintenance covers all three; the shared crates' own tests run against core's lock, and each consumer's CI runs its own |
| Hardware decoder instance limits in a four-tile room | V-8; fall back to fewer playing tiles, as iOS caps tiles (docs/67 D21) |
| Emulator CI without KVM on the self-hosted runners | OD12's hosted fallback for one job |
| Losing the release key | D23: an offline backup is part of AN1's acceptance |

---

## 9. Chunks and acceptance criteria

### 9.0 R95 — `gawk-rust-core`

| Chunk | Scope | Accepted when |
|---|---|---|
| **CX0** | Check whether release-please v5 can attribute a second path to a component; record the answer in §12 | §12 says which D5 branch applies |
| **CX1** | D1's workspace with `wire`, `engine`, `capture`, `encode`, `audio`, `vendor/`, `tools/uplinklab` moved by `git mv`; desktop and iOS repointed; D4's `rust-core.yml`; D6's toolchain check | C2 for these crates (the lists in the PR); C3; C4; C6 |
| **CX2** | `viewer` and D3's `gawk-client` moved out of `gawk-ios`; the iOS core links it; `project.yml` updated | C2 for these crates, iOS's `relay_viewer` included; the Swift sources compile unchanged; the simulator tests pass |
| **CX3** | D5: the release-please path (if CX0 says yes) or the `core-coupling` job and its tested script; `CONTRIBUTING.md` | C5, with a test PR shape for each branch of the check |
| **CX4** | D7's documentation; the path gate | C7; CLAUDE.md describes `gawk-rust-core` |

### 9.1 R96 — the Android app

Phase E: AN1–AN7, each accepted on its emulator criteria. Phase D: AN0
first (once the device is named), then AN3's and AN5's device criteria,
then AN8.

| Chunk | Scope | Accepted when |
|---|---|---|
| **AN0** (phase D, first) | **Spike (a throwaway branch, never merged).** A minimal app linking the engine and a first `mediacodec.rs`: whole-display projection at 1080p60 with app audio to the fleet, with a 3D game in front. Log capture gaps over 2 s, PSS every second, thermal status, dropped frames and IDR spacing; photograph glass-to-glass. Walk the encoder cascade and record which steps the device's encoder accepts and honours (V-2). Record V-1, V-3–V-8 | §9.2's verdict and the V-items are recorded in §12 |
| **AN1** | Scaffolding: D8, D20's identity, D22's CI (Rust, Gradle, emulator, licences), D23's component, signing key and conventions, D24 | CI green on a PR touching only `gawk-android`; on a PR touching only `gawk-rust-core`, `android.yml` runs; the release-signed APK installs over the previous one in the emulator; the key's offline backup confirmed by the owner; KVM availability recorded |
| **AN2** | D25's shared changes: the controller seam, `mediacodec.rs` and its policy, the verifier `cfg`, the `vpx` feature, D15's MediaCodec decoder, dispatch, viewer IDs and AAudio sink, D3's `RoomCore`, `BroadcastCore`, shared records and link parsing, and the MediaCodec config shape | Host tests for the new policy and config shape pass; `gawk-client` builds for `aarch64-linux-android` without `vpx`; the D15 dispatch test shows a VP8/VP9 `VideoConfig` selecting MediaCodec with `vpx` off (the `-p gawk-client --no-default-features` step); `android.yml`'s tree check finds no `shiguredo_libvpx`; `cargo test --workspace` still runs the VP8/VP9 fixture tests; the iOS `RoomWatcher`/`RoomListener`/`RoomView`/`Broadcaster`/`BroadcastListener` UniFFI signatures are unchanged and Swift compiles unchanged; iOS and desktop suites unchanged (G13's CI half); D5's check passes with the coupling commits |
| **AN3** | The broadcast pipeline: D9–D14, D18's path handling | **Emulator**: the synthetic broadcast (and real projection, if V-9) plays in a desktop Chrome viewer, rotations included, and survives a relay restart in CI (G6's CI half); G12 on the emulator. **Device**: G1 (with settings seeded), G2, G3, G4, G5, G6 |
| **AN4** | The broadcaster UI: D19's Broadcast tab, D18's secrets, the server picker, room attach, the notification | **Emulator**, then device: the code shows within 2 s of the first frame; a non-default server with a secret works; an attach shows in the room's web view (G11's first half) |
| **AN5** | The native player: D15–D17 | **Emulator**: G7 (all three codecs, including D22's decode-fixture binary over `adb`), G9 functionally, G10 with the emulator's network controls, drop-to-live tested in Rust. **Device**: G7–G10, G8 included |
| **AN6** | Joining and rooms in the viewer: D18's links, D19's Watch tab and room views | Emulator: a `gawk://` link opens the right broadcast; `relay=` shows the strip; G11's second half |
| **AN7** | Telemetry and metrics: D20 in `gawk-server`, `gawk-telemetry` and the reference deployment | A test session appears in the telemetry dashboard; relay metrics label it `app="android"`; the reference relay accepts `gawk://android` |
| **AN8** | The owner's device pass: broadcaster and viewer, H.264/VP9/VP8 sources, a room, battery and thermal notes | G1–G13 recorded in §12 |

### 9.2 AN0 pre-registered verdict

On the acceptance device, broadcasting a 3D game at D11's rung for
30 minutes:

- **Pass**: the process is never killed; no capture gap over 2 s while the
  game is in front; IDRs at most 600 ms apart throughout; glass-to-glass
  ≤ 250 ms to a desktop Chrome viewer; thermal status never `CRITICAL`.
  D9–D13 are confirmed as written, and peak PSS is recorded (V-7).
- **Conditional**: no kill and no gap, but glass-to-glass over 250 ms,
  IDR spacing over 600 ms, or `CRITICAL` once. Move to the 1280 long-edge
  rung, or to the next cascade step for an IDR miss, measure again, and
  amend D10/D11 before AN3's device criteria.
- **Fail**: every other first-run outcome, including any process kill or
  any capture gap over 2 s with the game in front. A kill by an OEM
  battery manager is re-run once with the app exempted from battery
  optimisation. If that passes, the exemption becomes a required
  first-run step in AN4 and the verdict is Conditional; any other kill
  stops phase D for a redesign.

The three buckets are exhaustive. A Conditional re-measure is judged by
Pass's criteria at the amended settings, and anything else is a Fail.

## 10. V-items (verified on device, recorded in §12)

| # | Question | Decides |
|---|---|---|
| V-1 | Does the consent sheet still offer a single app under `createConfigForDefaultDisplay()`? What does `onCapturedContentVisibilityChanged` report behind a game? | D9, D14 |
| V-2 | Which encoder cascade steps the device takes; whether it honours `KEY_I_FRAME_INTERVAL = 0.5`, `PREPEND_HEADER_TO_SYNC_FRAMES`, CBR and `KEY_LATENCY` | D10 |
| V-3 | Does the mirrored display arrive upright in both orientations, and in a landscape-locked game? Does `onCapturedContentResize` fire on rotation? | D11 |
| V-4 | Are encoder output PTS on `CLOCK_MONOTONIC`, matching `AudioRecord`'s monotonic timestamps? | D9, D12, G4 |
| V-5 | When the encoder is behind, does the VirtualDisplay's BufferQueue drop frames or stall the producer? | D9 |
| V-6 | The capture's real audio format, and which of a named list of popular games opt out of playback capture | D12 |
| V-7 | Peak PSS of the broadcasting process at 1080p60 and 720p30, current-thread vs multi-thread runtime | D11, D13, §9.2 |
| V-8 | Hardware decoder instances available for four simultaneous room tiles, and their thermal cost | D16, AN5 |
| V-9 | Does MediaProjection deliver frames on the API 34 x86_64 emulator? (answerable in phase E) | D21, D22 |
| V-10 | Does AAudio's timestamp track a Bluetooth headset's latency well enough for G4-grade sync on the viewer? | D16 |

## 11. Open questions

None blocking R95. For R96, **the acceptance device** (OD4) is open
until the owner names it, and phase D waits for it.

## 12. Deviations and field findings

### R95 (2026-12-07)

**CX0 — release-please can't attribute a second path.** The pinned
`release-please-action@v5` bundles release-please `^17.6` (17.12.0 when
checked). Its config schema has no option naming extra paths for a
package, and its commit splitter assigns each changed file to the single
longest package path that prefixes it. So D5's second branch applies:
coupling enforced in CI.

**D5 — the coupling check is its own workflow, `core-coupling.yml`, not a
`ci.yml` job.** Its verdict depends on the PR's title and labels, so it
must re-run on `edited`, `labeled` and `unlabeled`; putting those triggers
on `ci.yml` would re-run every job for a one-second check. It is not
path-filtered: `main`'s ruleset has required checks, and a filtered-out
workflow reports no check run, so only an unfiltered one can be made
required. On a PR with no shipped core change it passes at once. Its logic is `tools/rustcore/rustcore.py coupling`, with
unit tests for every branch. Three refinements of D5's sketch:

- **It reads the PR's diff, not its individual commits.** Under squash
  merge the files in the diff are the files in the commit release-please
  sees, so "a commit touching the app's directory" and "the diff touches
  it" are the same test.
- **It asks only the apps the change reaches.** The apps are derived from
  the manifests: every release-please package with a `Cargo.toml` that
  depends into `gawk-rust-core/` by path or patches its `vendor/`. What
  each app reaches is its normal and build dependencies (never dev ones),
  transitively, plus the patches its workspaces apply. A viewer change needs
  only `gawk-ios`, a vendored `quinn-proto` change both apps. R96's
  `gawk-android` joins the day its manifests depend on the core, with no
  edit to the check.
- **More paths release nothing**: besides `tests/`, `testdata/` and
  `*.md`, the core's `Cargo.lock` (only its own tests resolve against it),
  its `rust-toolchain.toml` (D6's check couples that) and `tools/` (the
  uplink lab ships nowhere). The core's root `Cargo.toml` reaches every
  app, because its `[workspace.package]` and `[workspace.dependencies]`
  are inherited wherever its crates build.

**D3 — `notices` is split.** `notices.rs` embedded
`gawk-ios/THIRD-PARTY-NOTICES.md`, so it wasn't platform-neutral. The
records and the mapping from the engine's parser (`notices_from`) moved to
`gawk-client`; the embedded file and the exported `third_party_notices()`
stay in `gawk-ios`'s `notices.rs`. Swift sees the same function and the
same records. `servers`, `localrelay` and `viewer` moved whole, and
`gawk-core` re-exports all three under their old module paths.

**D3's CX2 risk happened as predicted.** UniFFI's library mode now writes
`gawk_client.swift`, `gawk_clientFFI.h` and `gawk_clientFFI.modulemap`
beside the core's. `build-core.sh` syncs both sets and concatenates the two
module maps into the one `module.modulemap` Swift reads, and `project.yml`
compiles `Generated/gawk_client.swift`. Checked on a Linux host build
before the Xcode CI ran: the union of `public`/`open` declarations in the
two generated files is a superset of the old file's (nothing removed; the
additions are the second file's own converter helpers and its
`uniffiEnsureGawkClientInitialized`). The one Swift source edit is a test
fixture path in `MediaSamplesTests.swift`, which reads the viewer's fixture
from its new directory.

**D4 — the viewer and `gawk-client` aren't built on Linux or Windows.**
They link libvpx through `shiguredo_libvpx`'s source build, which has only
ever run on macOS (the viewer came from the iOS workspace). `rust-core.yml`
excludes them; `ios.yml` lints and tests them on its macOS runner from the
core's manifest, as it did when they were its members (C2: same host). The
other crates' Darwin clippy, tests and relay tier, which
`broadcast-desktop.yml`'s `macos-check` ran, are `rust-core.yml`'s
`macos` job on `macos-latest`: `cargo test` can't test a path dependency
outside its workspace, so they couldn't stay in the desktop job.

**D1 — the core's crates are `0.0.0`, never bumped.** They left both
apps' release-please lockfile bumps; the guard tests in `gawk-ui`
(`version.rs`) and `uniffi-bindgen` (`release_config.rs`) now also fail if
a core crate is added back to a bump. Bumping one would leave an app's
`Cargo.lock` disagreeing with the core's manifests and fail every
`--locked` step of the release PR. Each app's binary still reports its own
version.

**C7's gate also skips `ROADMAP.md`** (its milestone narratives are
history, like `docs/`) and its own directory (its fixtures name the
retired paths). It matches full repository paths only; relative mentions
inside a module (`crates/wire` in a Go comment) still read correctly from
the core and are left alone.

**Coverage**: `gawk-broadcast-desktop`'s floor of 79 covered the shared
crates. The R95 PR's own CI measured both halves in the real configuration:
`gawk-rust-core` 92.9% of lines, `gawk-broadcast-desktop` (the window and
the shells) 76.1%. By `coverage-floors.json`'s rule the floors are 91 and
75; the desktop's drop from 79 is the split, not lost coverage.

**C2 — test parity, from CI logs.** On Linux, the 26 test binaries that
`broadcast-desktop.yml`'s `test` ran before the move (main, run
47856559440) are exactly the 26 that its `test` and `rust-core.yml`'s
`test` run after it, each with the same passed and ignored counts. Both
relay tiers are included.

### R96 phase E (2026-12-12)

Built in one pass, AN1–AN7, and checked on the API 34 x86_64 emulator
(`system-images;android-34;google_apis;x86_64`) against a `gawk-server`
built from this tree. No emulator number here is evidence for G2, G3, G4 or
G8 (D21).

**What the emulator verified.**

| Criterion | Emulator result |
|---|---|
| AN3: the synthetic broadcast plays | D9's source → persistent input surface → `c2.android.avc.encoder` (software; D10's phase E exception) → the engine → the relay, which holds a config and a keyframe and relays every frame; the trial gate accepts `avc1.42C02A`; IDRs about every 500 ms |
| AN3: rotations | The source turns every 20 s; the encoder is rebuilt on the same surface inside the same publish session, accepted in ~135 ms |
| G6, CI half | `scripts/emulator-e2e.sh`: the relay is killed and restarted (same `-resume-token-key`), and the broadcast comes back **on the same code** |
| G12, app half | End broadcast from the Broadcast tab ends it at the relay (4014); a refused reclaim (403, a relay with another token key) says "Couldn't go live", forgets the identity, and the next start mints a code |
| G7 | `scripts/decode-fixtures.sh`: the viewer's H.264, VP8, VP9 and portrait VP9 fixtures decode, every frame, through `decode/mediacodec.rs` on the emulator's decoders, at the size each frame reports |
| AN5: the native player | The app's player plays the Android broadcast on a `SurfaceView` (goldfish H.264 decoder, AAudio stream open) |
| G11, viewer half | A broadcast that creates a room; the room player shows it in the room (and the creator token rejoins the same room on the next go-live) |
| D18's links | `gawk://watch/…` and `gawk://room/…` open the player and the room |
| D20 | `app=android&os=android` on every dial (`clientinfo` test, the core's identity test); Origin `gawk://android` |

**Deviations from the design.**

- **D10 — the NDK has no codec list.** Kotlin reads `MediaCodecList` and
  hands over facts only (name, hardware, CBR, profiles); every decision —
  which encoders may run, the cascade, the keys, the IDR timer, the trial
  gate — is `encode/mediacodec_policy.rs`, host-tested (OD8 holds).
- **D10 — the cascade has a fourth dimension: `prepend-sps-pps-to-idr-frames`.**
  The emulator's encoder refuses the key at `configure` rather than
  ignoring it, so each step is tried with it and then without; the backend
  prepends the stored `codec-config` either way.
- **D10 — the trial gate is the live encoder's first second**, not a
  separate synthetic-frame session: with surface input there is no Rust
  path to feed synthetic frames. A step that refuses to configure, errors,
  emits nothing in 1 s, or whose first output isn't an IDR with SPS/PPS is
  refused, and the next tried. The last good step is tried first next time.
- **D15/D16 — no codec call from a codec callback.** The NDK serves async
  callbacks on the looper MediaCodec's synchronous calls go through, so a
  call from a callback deadlocks. `encode/mediacodec.rs`'s `AsyncCodec`
  queues the callbacks' events for a worker thread per codec, and the
  encoder and decoder both use it.
- **D15 — SPS/PPS go before every IDR on the MediaCodec path**
  (`H264Stream::annex_b_sample`), not only on a format change: a decoder
  that starts or flushes at an IDR has no `csd` for a native broadcaster.
- **D16 — the clock is `CLOCK_MONOTONIC`; audio follows it.** Video is
  released at its time on `CLOCK_MONOTONIC`; the AAudio sink
  (`output/aaudio.rs`) asks a host-tested scheduler (`output/schedule.rs`)
  for what is due at the time `AAudioStream_getTimestamp` says the buffer
  will be heard, dropping late samples and waiting out early ones. Audio
  therefore tracks a changing output latency (a Bluetooth headset) rather
  than video tracking the audio clock; V-10 checks it on the device.
- **D16 — a renderer's hold.** Decoders keep a few frames (the emulator's
  ~170 ms), which tripped D15's drop to live (two playout offsets) and,
  with a 40 ms lateness cut, dropped almost every frame. A new viewer
  command, `RendererHold`, lets the decoder report its measured hold, which
  the drop-to-live threshold allows for (0 on iOS, unchanged), and frames
  up to 200 ms late are shown.
- **D16 — letterboxing.** MediaCodec scales to the surface, so the player
  sizes it from the decoder's output format (`Viewer::video_size`, Android
  only, like `Viewer::id`).
- **D25/D3 — what moved to `gawk-client`, and what didn't.** The
  broadcaster's run loop moved whole, as `BroadcastCore<P: MediaPipeline>`,
  with the records, statuses, room events and `BroadcastListener`; iOS's
  `Broadcaster` is a thin UniFFI wrapper over it with the VideoToolbox
  pipeline, and Android's over the MediaCodec one. Its tests moved with it
  and now run on Linux too, against a fake pipeline. The room's records,
  the room view and the link helpers moved; iOS's `RoomWatcher` stays, as
  it is the call's loop (R94), and Android gets a watch-only `RoomWatch`
  over the same engine session, since calls are out of scope (§6). The rung
  and the resampler moved. `refuses_identity` and `end_reason` are new
  shared exports Kotlin and Swift use.
- **D13 — the verifier's Kotlin component** comes from the crate's
  GitHub-hosted Maven repository (`org.rustls:rustls-platform-verifier`),
  at the `rustls-platform-verifier-android` version in `Cargo.lock`, not a
  local repository inside the crate.
- **D19 — no Live Activity counterpart**, as designed; the UI covers the
  three tabs, the player with PiP and stats, the room grid and focus, the
  server picker with publish secrets (Keystore AES-GCM file), and the
  licences page. Mockups were not drawn first: the screens follow the iOS
  app's labels (§D19) and want the owner's look in AN8.
- **D23 — the component starts at `0.0.0`** with `bump-minor-pre-major`,
  so its first `feat` release is 0.1.0; `versionCode` is 1 until then.
- **D23 — commit scope.** `CONTRIBUTING.md` has no scope table, so the
  `android` scope is named where the apps are listed.
- **D22 — KVM.** The self-hosted pods expose no `/dev/kvm`, so the
  emulator job runs on GitHub-hosted `ubuntu-latest` (OD12's fallback)
  unless `ANDROID_EMULATOR_RUNNER` names a pool that has it.
- **D22 — the container.** The jobs run in `ghcr.io/tuhis/gawk-android-ci`
  (`android-ci-image.yml`), pulled through the in-cluster registry cache,
  once the `ANDROID_CI_IMAGE` repository variable names it, and in stock
  `ubuntu:26.04` otherwise. `android-container-setup` installs whatever the
  image lacks either way. `android.yml`'s header has the detail.
  Since 2026-12-31 `gradle` and the new `checks` job (lint and licences,
  split off so that the emulator doesn't wait for them) run without a
  container when the runner's own image has the toolchain and warm Cargo and
  Gradle homes: `gawk-android-ci`'s `runner-*` tags, which
  `android-container-setup/runner-image.sh` makes.
- **D22 — notices.** `gen-notices.py android` reads the Gradle runtime
  classpath's POM licences from a `runtimeLicenses` task, and `--check`
  gates them against the same allowlist. It is regenerated only when named,
  so `android.yml` (which has Gradle) checks its freshness, not
  `licenses-fresh`. Renovate's post-upgrade task can't run Gradle, so a
  Gradle dependency bump needs the notices regenerated by hand until it can.
  *Superseded 2026-12-21:* leaving the file out of the default run also
  left every Rust bump that reaches `gawk-android/rust/Cargo.lock` (tokio,
  lock file maintenance: PRs #1069, #1070) failing `android.yml`. The task
  now writes `app/runtime-licenses.json`, which is committed, so the default
  run (Renovate's, `licenses-fresh`'s) regenerates the Android file too;
  `android.yml` re-runs the task and fails when the committed report is
  stale. Only a Gradle dependency bump still needs the task run by hand.

**Open.**

- **AN1's release key** (OD16): generate the RSA-4096 keystore, keep the
  offline backup, and set `GAWK_ANDROID_KEYSTORE_B64`,
  `GAWK_ANDROID_KEYSTORE_PASSWORD` and `GAWK_ANDROID_KEY_PASSWORD`. The
  key's alias is `gawk`; a different one goes in the Actions variable
  `GAWK_ANDROID_KEY_ALIAS`. Until then `android.yml`'s release job builds
  an unsigned APK and attaches nothing.
- **AN7's reference deployment**: `gawk://android` in the relay's
  `allowedOrigins` (`Tuhis/ioio`) before the first device dial.
- **Phase D**: AN0's spike and V-1–V-10 on the acceptance device, then G1–G5
  and G8–G10 there, and AN8. The thermal step-down (D11) and app audio's
  playback capture (D12) have only been compiled, not run: the emulator
  test uses the synthetic source.

