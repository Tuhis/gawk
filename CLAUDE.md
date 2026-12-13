# Project: Self-Hosted Low-Latency Game Stream

## Purpose & Context
Self-hosted, low-latency live game-streaming platform: a broadcaster shares
their screen and viewers watch in the browser at sub-500ms glass-to-glass
latency (≈50ms measured on a hardware encode/decode path). Join-by-code UX
(no accounts, plugins, or native app), multiple simultaneous broadcasters,
and a custom Go relay that **scales horizontally** — a self-federating fleet
of relay pods carries hundreds of concurrent broadcasts and ~1000 viewers on
a single hot broadcast behind one UDP load balancer. Ships as Helm charts +
GHCR images, deployable from a single node to a Kubernetes cluster; the
reference deployment runs on a homelab with a 1gbps symmetric uplink.

WebTransport + WebCodecs is a deliberate choice over a mature WebRTC/SFU path
(e.g. OvenMediaEngine): a lower-level, self-owned pipeline chosen partly as a
genuine exploration of newer browser transport/codec APIs. That exploration
stays an explicit success criterion — a working low-latency stream *and* a
rewarding technical deep-dive — but it is not a licence to cut product corners.

## Where the detail lives — read these, don't mirror them here
This file holds only what a session **cannot** derive from the repo: locked-in
decisions, rationale, gotchas and prohibitions. Everything else has one
authoritative home. Read it there.

| You want | Read | Never |
|---|---|---|
| Status of every milestone (R1–R32+) | `ROADMAP.md` status table | copy status here |
| Design + decisions for a milestone | its `docs/NN-*.md` | summarise it here |
| Consolidated gotchas | `docs/gotchas.md` | duplicate them here |
| How to self-host a deployment | `docs/self-hosting.md` | re-explain it here |
| How to run the stack locally | `README.md` §Quickstart, `docs/41` | restate the lanes here |
| What each design doc covers | `docs/README.md` (the index) | maintain a second list |
| Open confirmed bugs | `BUGS.md` | enumerate them here |
| Coding + review rules | `CODE-REVIEW.md` | restate them here |
| Commit type/scope table, PR etiquette | `CONTRIBUTING.md` | restate them here |
| Wire types, close codes | `gawk-server/wire/wire.go` | maintain a second list |
| v0.x server chunk breakdown (A1–D3) | `docs/implementation-tasks.md` | — |
| Build/run per module | that module's `README.md` | — |

**This table is a rule, not a courtesy.** CLAUDE.md previously carried ~1,800
lines mirroring `ROADMAP.md`, `README.md` and the design docs. Every copy
drifted: it silently missed two shipped milestones (R29 forward parity, R30
connection interleaving) and three wire types, and contradicted itself on a
finding count. If you find yourself writing milestone narrative here, put it in
the doc and link it instead.

## Architecture (locked in)
- **Frontend**: React SPA (Vite + TypeScript + Zustand + CSS Modules)
- **Capture**: `getDisplayMedia` — whole-screen preferred (exclusive-fullscreen
  game compatibility). Frame delivery uses `MediaStreamTrackProcessor` on
  Chromium; falls back to a hidden `<video>` + `requestVideoFrameCallback` on
  Firefox (which lacks MSTP).
- **Encode/decode**: WebCodecs `VideoEncoder` / `VideoDecoder`. Codec is
  **negotiated**, not fixed: H.264 profiles and levels first, then VP9, then
  VP8 (`DEFAULT_CODEC_PREFERENCES` in `gawk-app/src/media/types.ts`), each
  probed with a cascade of hardware/latency config variants. H.264 hardware
  `realtime` mode is the happy path (Chromium broadcaster on the gaming PC);
  the fallbacks exist because Firefox's `VideoEncoder` support is much narrower.
- **Transport**: WebTransport datagrams (keyframes ride reliable uni streams)
- **Relay server**: Custom Go server using `github.com/quic-go/webtransport-go`.
  Pub/sub hub — one publisher fans out encoded video datagrams to subscriber
  sessions.

## Relay server behaviour
Recap only — the mechanisms live in `docs/03`, `docs/04`, `docs/06`, `docs/07`
and, for the multi-pod cascade, `docs/22`.

- Caches the last keyframe + decoder config to prime newly-joined viewers
  (`gawk-server/internal/hub`); a **new publisher session invalidates both
  caches** (frameIDs reset, config may differ), while caches persist when the
  broadcaster is merely away (GC grace period defaults to 5 minutes).
- **Drops chunks for slow subscribers rather than blocking others**
  (per-subscriber bounded queue, non-blocking enqueue).
- Routes: `CONNECT /publish` (mint ID), `CONNECT /publish/{id}` (reclaim),
  `CONNECT /subscribe/{id}`, `/internal/subscribe/{id}` (edge pull, cluster
  mode), `/echo`, `GET /healthz`, `GET /statusz`.

### Relay invariants (rules, not narrative)
- **Every new knob must be plumbed through `registryOptions` in
  `internal/serve/options.go`** (shared by `gawk-server` and, since R74,
  `gawk-relay`) — flags + `GAWK_*` envs + Helm values. The R2
  post-implementation review found a whole set of limits wired only into the
  test helper, so they never reached production.
- **Never expose raw broadcast IDs, and never hash them unkeyed.** They are
  joinable and only ~31^6 strong; `/statusz` keys them by a per-process HMAC.
- **Raising `-max-idle-timeout` alone is a no-op.** The effective timeout is
  the min of both endpoints and browsers advertise ~30s — `-keepalive-period`
  is the mechanism that keeps idle viewers connected while a broadcaster is away.
- **A token-bearing reclaim supersedes an active publisher session** ("newest
  publisher wins", close code 4004). A silently-dead publisher otherwise holds
  its slot until the QUIC idle timeout, and the old 409 made the broadcaster's
  own reclaim fall back to minting a new ID, orphaning every viewer. The R17
  resume-token gate must pass first, so tokenless requests can't kill a healthy
  broadcast.
- **Close codes 4000 and 4004 are terminal** — no client reconnect (4004 is a
  publisher's own zombie session losing a resume-token race, "terminal for
  resume" per its `wire.go` doc comment). 4001/4002/4003 are not; see the doc
  comments in `wire.go` before adding a code.
- Session-end reasons are cause-recovered via `http3.Server.ConnContext`
  (`internal/transport/endreason.go`). Without it every abrupt death logged an
  identical, useless `reason: "context canceled"`. Don't "simplify" it back.

## Repository layout
Module roles and the facts `ls` can't tell you. Layout itself: read the tree.

- `gawk-app` — frontend SPA.
- `gawk-server` — the Go relay. Its `wire` package is **public** (not
  `internal/`) specifically so other modules (`gawk-telemetry`) can import
  it (R14 Decision 1). Reuse it; **never mirror it**. It also holds
  `gawk-pubsim` (`cmd/gawk-pubsim` + `internal/pubsim`), the simulated
  publisher the dev stack, `e2e`, `e2e-cluster` and the iOS viewer tests
  drive: the slice of the removed Go Linux broadcaster's engine it runs on
  moved here in R56 LX9 (`docs/58` D15). It still dials with Origin
  `gawk-broadcast://native`, so keep that origin in allow-lists.
- `gawk-broadcast-desktop` — native Windows broadcaster (R34), from R52 the
  macOS one and from R56 the Linux one (`crates/app-linux`,
  `gawk-broadcast-linux`, `docs/58`): a **Rust Cargo workspace**, not a Go
  module (renamed from `gawk-broadcast-windows` in R52 MB0, `docs/54` D2).
  One workspace version and release unit, but the **distribution** names
  stay per platform: the `gawk-broadcast-windows-*` EXE/artifact, the
  `releases/gawk-broadcast-windows/latest.json` manifest and the telemetry
  `kind` did not change with the directory. The distribution identity is
  `engine::defaults::this()`, which the **shell injects** (`set_this`); the
  target OS never picks it, because the Windows shell is built and tested on
  Linux hosts (`docs/58` D2). The Linux shell runs GStreamer and a PipeWire
  control connection **in-process** (`docs/58` OD3/OD4), and everything
  that compiles Linux code in CI runs in an `ubuntu:24.04` container
  (`docs/58` D12); its zbus must never get the `tokio` feature
  (`docs/gotchas.md`). Its crates are the window and the three shells;
  everything under them is `gawk-rust-core`'s (below). Its Windows CI jobs **run
  on the self-hosted Linux runners, cross-compiled to msvc with cargo-xwin** —
  see `docs/38` D18 before touching it, especially the clang-cl/libopus
  wrapper — while its `macos` job is the one deliberate exception, on
  GitHub-hosted `macos-latest` (`docs/54` D15). The window is one shared
  `crates/ui/main.slint`; platforms differ in properties and one card, never
  in a forked `.slint` (`docs/54` D11).
- `gawk-rust-core` — every Rust crate more than one app uses (R95,
  `docs/99` §4): `wire`, `engine`, `capture`, `encode`, `audio`, the native
  `viewer`, `gawk-client` (the platform-neutral half of the apps' UniFFI
  core) and the vendored `wtransport`/`quinn-proto` patches. A Cargo
  workspace of its own that **ships nothing and is no release-please
  component**: the apps (desktop, iOS, Android) depend on it **by path**
  and keep their own workspaces, locks and release units (`docs/99` D2), and every app
  workspace repeats the `[patch.crates-io]` lines, because a patch applies
  only inside the workspace that declares it. Its `crates/wire` is the
  **third wire copy** (vectors restated, never imported). Because
  release-please attributes by path, a releasing change here must touch
  each app it reaches or label `core-no-release:<app>`; the `core-coupling`
  workflow enforces it (`docs/99` D5, `CONTRIBUTING.md`). Its
  `rust-toolchain.toml` is the one pinned compiler: every workspace's
  `channel` must equal it (D6). Its gates are `rust-core.yml`, except the
  viewer and `gawk-client`, which link libvpx from source and are tested
  with it on macOS in `ios.yml` (and without it, `vpx` off, on Linux in
  `rust-core.yml`). A crate moves here when a second app uses it, not
  before (`voice`, the call and the room watcher stay in `gawk-ios`
  until then).
- `gawk-ios` — the iOS app (R65, `docs/67`): SwiftUI over a Rust core
  (UniFFI), broadcaster and native viewer in one app. Its `rust/` workspace
  uses `gawk-rust-core`'s crates **by path** — no fifth wire mirror — and
  its `gawk-core` library links `gawk-client`, so the Swift bindings are two
  generated files (`gawk_core.swift`, `gawk_client.swift`) in one Swift
  module. A releasing change to a core crate it ships needs a commit
  touching `gawk-ios/` in the same PR (`CONTRIBUTING.md`), and the engine's
  `self-update` feature must never
  reach the iOS graph (App Store rule, D4; `ios.yml` enforces it). The
  **app captures the screen itself, in process, through iOS 27's
  ScreenCaptureKit** (`docs/67` OD17) — there is no ReplayKit extension,
  App Group or shared Keychain group; don't add one back unless IO0's
  verdict (§9.1) says iOS suspends the capturing app. Its one extension is
  R68's Live Activity widget (`GawkLiveActivity`, `docs/70` D15): it only
  draws the state the app sends, so it holds no media, links no Rust and
  needs no App Group (`ios.yml` checks the linking). The Xcode project is
  generated by XcodeGen from `app/project.yml` and never committed.
- `gawk-android` — the Android app (R96, `docs/99`): Jetpack Compose over
  the Rust core in `rust/` (UniFFI Kotlin bindings, generated at build time,
  never committed), Android 14+, sideloaded APKs. Its `rust/` workspace
  uses `gawk-rust-core`'s crates **by path** with the engine, viewer and
  client at `default-features = false`: `self-update` and **libvpx**
  (`vpx`) must never reach the Android graph (OD14; `android.yml` checks
  both), and VP8/VP9 decode through MediaCodec. **Video never crosses into
  Kotlin**: the broadcaster owns a persistent MediaCodec input surface the
  VirtualDisplay draws into (a rotation or quality change rebuilds the
  encoder on the same surface), and each player's `Surface` is handed to
  its viewer by ID. Surfaces and the app `Context` cross through the one
  hand-written JNI entry (`NativeBridge`, `crates/core/src/jni.rs`);
  nothing else does. **Never call a codec from an NDK MediaCodec callback**
  (it deadlocks on the NDK's looper): every codec goes through
  `gawk_encode::mediacodec::AsyncCodec`'s worker. Encoder policy is Rust
  (`encode/mediacodec_policy.rs`); Kotlin only lists `MediaCodecList`'s
  facts (OD8). **The release signing key can't be replaced**: Android
  updates an installed app only from the same key, so losing it strands
  every install (OD16; it lives in Actions secrets and the owner's offline
  backup, never in the repo). The `applicationId` `fi.ioio.gawk` is as
  permanent. Its notices need Gradle (`./gradlew :app:runtimeLicenses`,
  then `gen-notices.py android`).
- `gawk-telemetry` — optional per-session diagnostics service; the **third**
  top-level Go module, **default off everywhere**. Two listeners, and the split
  **is** the security posture: ingest is public (same-origin path on the
  frontend Ingress), while the dashboard/read API/MCP sit on a listener that is
  never routed publicly. Keep it that way.
- `gawk-admin` — optional moderation portal (R39); the **fourth** top-level Go
  module and fourth deployable, **default off everywhere**. It `replace`s
  `gawk-server` for its public packages — `moderation` (D13), `oidcroles`,
  `adminapi` (the `/internal/admin/*` response types), since R42 `rooms`
  (the `Room` CR types and code rules) and, since R51, `events` (the
  CloudEvents envelope, every event's `data` type, the JSON Schemas, the
  AsyncAPI catalogue and the golden vectors; same reason `wire` is public:
  reuse, never mirror) and, since R53, `oidcauth` — the **one** OIDC
  verifier, shared by the relay's ops listener, the portal and telemetry;
  never copy it (`docs/55` D2) — so its **image builds from the repo root**.
  A semantic change to any of those packages needs a `gawk-admin`-scoped
  commit in the same PR (`CONTRIBUTING.md` has the release-coupling rule). Two prohibitions travel
  with it: the relay's `/internal/admin/*` routes may carry **raw broadcast IDs
  and publisher IPs** and must never be routed publicly, and **no event, on the
  bus or in a webhook, ever carries a publisher IP**. Events DO carry raw
  broadcast IDs and room codes, in `subject` and in `data`, on both channels —
  that is `docs/52` D9 (2026-09-22), which lifted the raw-ID half of `docs/42`
  D8; don't "restore" the webhook projection that stripped them.
  Its migrations are forward-only and **a merged migration file is
  immutable**; CI enforces both (`docs/42` §4.15).
- `gawk-sampler` — automatic content screening (R40, `docs/71`); the
  **fifth** top-level Go module and fifth deployable, **default off
  everywhere**, and when installed it starts in `observe` mode, which pages
  no one. It reads each live broadcast's cached keyframe from the relay's
  `/internal/screening/…` route (its own `-screening-token`, never the admin
  token), decodes it in an **ffmpeg subprocess** per sample (a minimal LGPL
  build, never linked: a decoder crash kills one sample, not the sampler)
  and scores it in-process with ONNX Runtime; flags go to `gawk-admin`,
  which is the only actuator. Its shared types are the public
  `gawk-server/screening` package — a semantic change there needs commits
  touching `gawk-admin/` **and** `gawk-sampler/` in the same PR. Three
  prohibitions travel with it: **no frame bytes are ever written to disk,
  logged, posted or exposed** (D8); the sampler holds only the `flagger`
  role and the screening token — **it never kills and never reads
  publisher IPs** (D2, D14); and **no NudeNet code or weights enter the
  repository or an image** — both are AGPL-3.0, so pre/post-processing is
  reimplemented and the weights are fetched at deploy time (`docs/71` §8.1).
  CI and the dev stack run a generated test model instead.
- `gawk-mumble-bridge` — room voice through Mumble (R79, `docs/80`); the
  **sixth** top-level Go module and sixth deployable, **default off
  everywhere**: a relay without `-voice-*` never dials one. Each gawk voice
  participant is their own Mumble user (`Alice [web]`) and Opus passes
  through untouched (no codec is linked, `CGO_ENABLED=0`). Its Mumble side is
  a **first-party client**, not gumble: gumble is MPL-2.0, outside the Go
  licence allowlist (`docs/80` §11.1 C1) — don't re-propose a fork without
  that decision. The **relay's home pod is the authority** over who is in
  voice: it mints the single-use tickets and holds the observer and session
  links (D2); the bus never carries voice control (D3). Its shared types are
  the public `gawk-server/voice` package (tickets, the channel key, the link
  messages) — a semantic change there needs a commit touching
  `gawk-mumble-bridge/` in the same PR. Two prohibitions travel with it:
  **no voice audio is ever written to disk, logged, recorded or exposed**
  (D24, a source-walk test enforces it), and its internal listener (links,
  `/statusz`) is **never routed publicly**. Its murmur integration tests run
  against real murmur (`testdata/murmur.sh`); the in-process fake missed
  every surprise MV5 found (`docs/gotchas.md`).
- `gawk-whip-gateway` — WHIP ingest for OBS (R33, `docs/83`); the
  **seventh** top-level Go module and seventh deployable, **default off
  everywhere**. It terminates OBS's WebRTC with pion and republishes into the
  relay through the public `gawk-server/publisher` engine as an ordinary
  publisher: the relay, wire and viewers don't change. A semantic change to
  `publisher` needs a commit touching `gawk-whip-gateway/` in the same PR
  (`CONTRIBUTING.md`). The stream key `gawk1_<ID>_<token>` **is** the resume
  token, a full publish credential: never log it, put it in a URL, telemetry
  or a status response, and key records by its hash. The gateway holds no
  token-minting key (keys come from the relay's mint-only
  `CONNECT /publish?mint=1`), and the relay's `-publish-proxy-token`, which
  lets it claim any publisher IP, lives only in the gateway's Secret and
  requires an explicit `-resume-token-key` (D12). Its internal peer listener
  is **never routed publicly**. OBS ignores PLI, so the GOP is set in OBS and
  bounded by the gateway; the gateway sends PLI on session start and resume
  only, never on loss or periodically (`docs/15` D6).
- `gawk-mmproxy` — real web-user addresses for murmur (R88, `docs/92`); the
  **eighth** top-level Go module and deployable, **default off
  everywhere**, standard library and `golang.org/x/sys` only. It runs only
  inside the operator's murmur pod (an init container, `routes`, and a
  sidecar, `serve`), so it ships an **image and tested deploy snippets but
  no Helm chart**, a deliberate exception to "one chart per component"
  (`docs/92` OD8); release-please bumps the image tag in the snippets. The
  bridge (`-mumble-proxy-addr`) sends it a standard PROXY v2 header and it
  dials murmur over loopback from the browser's address; the header bytes
  are pinned by vectors in both modules, and a test fails if the two copies
  differ. Prohibitions: its port is **never** routed publicly or reachable
  from anything but bridge pods (a NetworkPolicy is the whole trust
  boundary, `docs/92` D9/D16), it **never logs a client address or uses one
  as a metric label** (D10, a source-walk test), and the sidecar gets **no
  readiness or liveness probe**: it shares murmur's pod, so a probe could
  drop murmur from its Service (D15). The binary's `cap_net_raw+ep` file
  capability means every container running the image needs `NET_RAW`
  (`docs/gotchas.md`).
- `common-ts/` — shared **TypeScript only** (R53): repo-internal npm packages
  with no build step, consumed by the operator SPAs via `file:` (today
  `oidc-session`, the hand-rolled OIDC flow of `gawk-admin` and
  `gawk-telemetry`). Shared Go never goes here — it is a public package in
  `gawk-server`. Each consumer commits a `common-ts.lock`; that lock is what
  makes a shared change release every consumer (`docs/55` D10,
  `CONTRIBUTING.md`). `gawk-app` must never consume it.
- `docs/` — per-milestone design notes. Each component has `deploy/`
  (Dockerfile + Helm chart; `gawk-mmproxy` alone has no chart, see above);
  `.github/workflows/` holds CI + release automation.

## Key constraints / principles to respect
- ~1200-byte safe datagram payload limit drives the chunking design — don't
  assume larger payloads are safe.
- **Favor dropped frames over stalled playback** (this is why datagrams, not
  streams, were chosen).
- Self-hosted target with bandwidth headroom (a known operator, not the open
  internet) means we can trade some robustness for simplicity vs. a
  general-purpose public streaming platform — even though the relay now scales
  out horizontally, we don't owe a hostile-network SLA.
- **Trust the actual `VideoFrame` in hand, not `MediaStreamTrack.getSettings()`
  or any other metadata source** — Chrome's `getSettings()` has been observed
  to disagree with the frames MSTP actually delivers. Configure encoders and
  compute layout from the frames themselves. See `docs/01-loopback-test.md`.
- **Bug fixes are test-first**: write the failing test, watch it fail, then fix.
  See `CODE-REVIEW.md` — every rule there exists because its absence cost a real
  bug.

## Rejected — don't re-propose without new evidence
Each of these was investigated and settled; the reasoning is in the linked doc.
Re-deriving them costs a cycle and has happened before.

- **Browser hardware encode on Linux** — it does not exist. WebCodecs HW encode
  ships on Windows/macOS/Android only; Chromium's Linux encode path is VA-API
  only, and on NVIDIA `nvidia-vaapi-driver` is decode-only *by design*. Don't go
  flag-hunting. (`docs/19`)
- **Direct VAAPI for the native broadcaster** — rejected: it reproduces exactly
  the limitation R14 exists to escape. Vulkan Video is the target API.
  (`docs/19`)
- **`pipewiregrab`** — not in mainline FFmpeg (an unmerged patchset carried
  downstream by Jami). Don't re-propose without verifying it actually merged.
  (`docs/19`)
- **Deepening the viewer buffer to survive outages** — it *relocates* the freeze
  to after the outage and adds permanent latency. The relay-side DVR ring is the
  answer. (`docs/26`)
- **A viewer→server keyframe-request back-channel** — rejected for good.
  (`docs/15` Decision 6)
- **A fixed playout offset** (the 200 ms sketch) — rejected in favour of the
  adaptive controller. (`docs/12`)
- **"Unready-then-linger" pod draining** — wrong: kube-proxy flushes UDP
  conntrack on endpoint removal, so drains send close code 4002 *while the pod
  is still Ready*. (`docs/22`)
- **Canvas readback on iOS WebKit** — `VideoFrame`-from-WebGL-canvas content is
  black there even with `preserveDrawingBuffer`. Don't build on it. (`docs/21`)
- **Native `webkitEnterFullscreen` fed by a MediaStream** — black across three
  on-device passes; the shipping iPhone path is an fMP4 muxer +
  `ManagedMediaSource`, with CSS pseudo-fullscreen as fallback. (`docs/21` U4,
  `docs/27`)
- **Tray icon and global hotkeys for the native GUI** — deferred; the research
  is already written down. Don't re-derive it. (`docs/19`)
- **Broadcaster worker offload (R11) on Chrome/macOS** — not a gate bug and
  not fixable in gawk. Measured 2026-08-20: Chrome 150 exposes MSTP on
  `Window` only, and worker scope has no `MediaStreamTrackProcessor`,
  `MediaStreamTrackGenerator` or `MediaStreamTrack` — so the track is not
  transferable and the worker can't build a processor. There is no path to
  worker-side encode without native support; the main-thread fallback is the
  accepted outcome there, as it is on Firefox. Safari is the opposite case: its
  MSTP is worker-only and tracks transfer, so it takes the worker path
  (`docs/gotchas.md`, 2026-09-24). Probe the capability before re-proposing.
  (`docs/16` Decision 1, `docs/gotchas.md`)
- **Dropping the compiled-in default relay** (making `-url` required, or
  defaulting to empty because the repository is public) — rejected 2026-08-19.
  Prioritising the official deployment is the product decision; the answer to
  "someone else's binary points at my uplink" is the relay's own gates —
  `-publish-secret`, `allowedOrigins`, and the `docs/07` caps — not a worse
  first run for everyone. (`docs/40`)

## Conventions
- **README.md is marketing for humans browsing the repo** (decided
  2026-08-27). Keep it that way: no project-status/process-tracking sections
  (that lives in `ROADMAP.md`/`BUGS.md` — link, don't inline), no hardcoded
  counts that drift (e.g. "41 design docs"), and a plain, matter-of-fact
  tone — no narrated flourishes ("That is the whole list.", "in one breath",
  "What happened:"), no over-bolded proclamations. Write like a maintainer,
  not a pitch deck.
- **Every design doc must define explicit acceptance criteria** for its
  milestones and chunks (a per-chunk criteria table à la
  `docs/implementation-tasks.md`, or a goal → verified-by table à la `docs/07`).
  The R2 review traced its critical finding partly to a doc that listed proposed
  changes without acceptance criteria, so nothing forced the "does the flag
  actually reach production?" question.
- **Chunk prefixes: every single letter A–Z is claimed.** New milestones use
  two-letter prefixes (e.g. `DV1`, `MF1`, `TM1`, `CG1`, `UX1`).
- New wire types and close codes are allocated in `gawk-server/wire/wire.go`
  and must be mirrored in the TS (`wire.ts`) and `gawk-rust-core`
  (`crates/wire`) checks, with golden vectors kept byte-identical across all
  three copies (the Go `wirecheck` mirror went with the Go broadcaster in R56
  LX9). `rust-core.yml` triggers on `gawk-server/wire/**`, so the Rust
  mirror's gates run in the same PR as the wire change.
- **Commit messages *and* PR titles must be Conventional Commits.** PRs land by
  squash merge, so the PR title becomes the commit subject on `main` — it is the
  string release-please parses. A non-conforming title releases nothing and
  leaves the change out of the changelog; commit 74c3107 ("R37: streamlined
  relay server picker") is exactly that failure. This applies to the title of
  every PR, including docs- and chore-only ones. Type/scope table and the
  bump rules: `CONTRIBUTING.md`.
- **The app icon has one source, `assets/icon/gawk.svg`.** The PNG set, the
  `.ico` and the `.res` beside it are generated by `go run ./tools/icon
  generate` and pixel-drift-checked in CI; never hand-edit them, and never
  add a second copy of the mark for a platform to consume (`docs/53`).
- Keep `docs/gotchas.md` in sync when a new gotcha lands in `docs/`,
  and remove `BUGS.md` entries when they are fixed.

## Deployment & CI (locked in — decided 2026-07-12)
- **Helm charts, one per component**, separately versioned; **chart version ==
  appVersion == image tag** always. The frontend is deployed too, behind the
  cluster's HTTP proxy (on the reference deployment Gateway API with Envoy
  Gateway, routes managed in `Tuhis/ioio`; ingress-nginx is gone there); the
  relay is a UDP LoadBalancer (an HTTP proxy can't carry WebTransport).
- **Versioning**: SemVer 2 from conventional commits via release-please
  (monorepo manifest mode, **one combined release PR** — separate PRs conflicted
  on the shared manifest, don't switch back; tags stay per-component:
  `gawk-server/vX.Y.Z` / `gawk-app/vX.Y.Z` — `tag-separator: "/"`, so tags
  cut before that change still carry the older `gawk-telemetry-v1.6.1` shape).
- **Registry**: GHCR — images `ghcr.io/tuhis/<component>`, charts
  `oci://ghcr.io/tuhis/charts/<component>` (lowercase; packages are public —
  pulls need no credentials).
- **The official deployment is the default target.** The broadcasters compile
  in `https://api.gawk.ioio.fi:4433` (and, only when that same fleet is the
  resolved relay, the telemetry ingest); `gawk.ioio.fi` is the reference UI.
  Self-hosting and third-party relays are first-class, not tolerated: R37's
  server picker, `?relay=` links and per-server secrets (`docs/40`) are the
  supported path to them, and the default is what makes the short join link
  and the zero-flag native broadcasters work.
- **CI is publish-only; deploys are automated cluster-side.** Whenever a new
  version is released it is deployed to the homelab automatically. CI never
  touches the cluster — no cluster credentials in GitHub. Manual
  `helm upgrade --install` remains the initial-install / break-glass path
  (runbook in `docs/05`). Don't re-propose raw manifests, semantic-release, or
  CI-driven deploys without discussion.

## On the horizon (not started)
- Media over QUIC (MoQ) — explicitly deferred; still an unstable IETF draft
  (draft-17 surveyed) with no native browser support yet. Don't build toward it
  now.

## Explicitly set aside (don't suggest reintroducing without discussion)
- WebRTC + self-hosted SFU (OvenMediaEngine, LiveKit, mediasoup) — more mature,
  was the "safe" choice, deliberately not taken
- MoQ — future direction, not current
