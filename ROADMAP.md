# Roadmap

High-level roadmap for the work that follows v0.5. The v0.x milestones
(loopback → hello-world → single-client → fan-out → resilience + deploy,
chunks A1–D4) are complete — see [`docs/implementation-tasks.md`](docs/implementation-tasks.md).
This document is
the equivalent forward-looking view: what we build next, in what order, and
why.

**How this document is used**: each item below is deliberately high-level.
When an item is picked up, it gets its own numbered design doc continuing the
existing `docs/NN-*.md` series (milestones, chunked tasks, acceptance
criteria — same shape as `docs/implementation-tasks.md` used for the server).
This file then just tracks per-item status and links to that doc. Ordering is
a proposal based on dependencies and risk, not a contract — but reordering
should be a conscious decision, since later items assume earlier ones (R2's
limits are per-broadcast, R4 builds on R3's ladder, R6 presents whatever
feature set exists).

| # | Item | Status |
|---|------|--------|
| R1 | [Multi-broadcaster support](#r1--multi-broadcaster-support) | ✅ done ([docs/06](docs/06-multi-broadcaster.md)) |
| R2 | [Hardening](#r2--hardening) | ✅ done ([docs/07](docs/07-hardening.md)) |
| R3 | [Broadcaster resolution & framerate picker](#r3--broadcaster-resolution--framerate-picker) | ✅ done ([docs/08](docs/08-resolution-framerate-picker.md)) |
| R4 | [Automatic resolution fallback](#r4--automatic-resolution-fallback) | ✅ done — manually verified 2026-07-14 ([docs/09](docs/09-automatic-fallback.md)) |
| R5 | [Viewer live-edge enhancements](#r5--viewer-live-edge-enhancements) | ✅ done (re-scoped; Q1–Q4) — manual verify passed 2026-07-15 ([docs/15](docs/15-viewer-live-edge.md)) |
| R6 | [Production UI](#r6--production-ui) | ✅ done (J1–J6); manual browser verify passed 2026-07-14 ([docs/10](docs/10-production-ui.md)) |
| R7 | [Hardware-supported controls & capture constraints](#r7--hardware-supported-controls--capture-constraints) | ⤳ superseded by R13 |
| R8 | [Worker Offloading & Reliable Keyframes](#r8--worker-offloading--reliable-keyframes) | ✅ done (S1–S7: reliable keyframes + worker offload); browser-verified 2026-07-14 ([docs/12](docs/12-worker-and-reliable-keyframes.md)) |
| R9 | [Observability & metrics](#r9--observability--metrics) | ✅ done (M1–M7); manually verified 2026-07-14; M8 (Grafana) superseded by R59 — the dashboard lives in Grafana, not the repo ([docs/13](docs/13-observability.md), [docs/61](docs/61-usage-and-capacity-metrics.md)) |
| R10 | [Viewer render performance](#r10--viewer-render-performance) | ✅ done — P1–P3 + decoder-queue bump + field-finding fixes (keyframe wait 1 s, relay zombie eviction) implemented and re-verified on Chrome + Firefox 2026-07-14 (P4 remainder deferred) ([docs/14](docs/14-viewer-render-performance.md)) |
| R11 | [Broadcaster worker offload](#r11--broadcaster-worker-offload) | ⚠️ implemented 2026-07-14 (K1–K4); automated gates green, but the **manual browser verify failed 2026-08-03**: on macOS the broadcaster overlay reads `Pipeline: Main thread` in every browser tried, i.e. the worker path is not being taken (BUGS.md) ([docs/16](docs/16-broadcaster-worker-offload.md)) |
| R12 | [Viewer playback smoothing](#r12--viewer-playback-smoothing) | ✅ T1–T4 implemented 2026-07-15 (measurement + paced presentation + adaptive offset + interpolation scaffold); **adaptive + interpolation are the viewer defaults since 2026-07-15**; manual browser verify done 2026-07-19; T5 (motion-estimated interpolation) + T6 (findings) not started/droppable ([docs/17](docs/17-viewer-playback-smoothing.md)) |
| R13 | [Advanced broadcaster settings](#r13--advanced-broadcaster-settings) | ✅ implemented 2026-07-15 (L1–L5); automated gates green, **manual browser verify passed 2026-08-03** ([docs/18](docs/18-advanced-broadcaster-settings.md)) |
| R14 | [Native Linux broadcaster](#r14--native-linux-broadcaster) | ✅ V0–V7 implemented 2026-07-15, automated gates green; **manual verify on the gaming PC done 2026-07-19** (hardware encode/portal/GUI — not CI-reachable); V8 (direct Vulkan Video) still gated on V2's on-hardware result, not started; **V9 (build version in the window) implemented 2026-08-01** ([docs/19](docs/19-linux-native-broadcaster.md)). **The Go app was removed on 2026-10-08** (R56 LX9, [docs/58](docs/58-linux-desktop-broadcaster.md) D15); Linux ships from `gawk-broadcast-desktop`, and only `gawk-pubsim` and the engine slice it runs on remain, moved into `gawk-server` |
| R15 | [System audio](#r15--system-audio) | 🔧 designed 2026-07-15, graduated (toggle removed) 2026-07-23; **N1–N6 implemented; hardware playback produced fourteen field findings — all fourteen fixed (incl. video-master A/V sync, a live-edge buffer-depth floor, and the two re-anchor fixes for leaving Deep buffer / toggling paced playback, merged as #123 + #125; finding 12 — `avSkewMs` over-reports on long/stressed sessions, a metric bug, audio is actually fine — root-caused and fixed 2026-07-26; finding 14 (2026-07-27) **partly reverses finding 5**: audio now rides its own long-lived reliable stream on every reliable subscriber (R19 + R21), and only the *video* carrier remains off-limits — live-edge keeps the same treatment behind default-off `-live-edge-audio-on-reliable-stream`). Manual verification reached step 3 of 9 (2026-07-24) then stopped on test-machine performance trouble; needs a full re-run** ([docs/20](docs/20-system-audio.md)) |
| R16 | [iOS native fullscreen](#r16--ios-native-fullscreen) | ⚠️ U1–U3 implemented 2026-07-16; **U4 verdict 2026-07-19: native `webkitEnterFullscreen` still shows a black video on iPhone across three on-device passes → native tier not viable, pseudo-fullscreen (CSS) is the shipping path** (docs/21 U4 pre-registered verdict; BUGS.md) ([docs/21 U4 findings](docs/21-ios-video-fullscreen.md)) |
| R17 | [Relay scale-out & high availability](#r17--relay-scale-out--high-availability) | ✅ W1–W6 implemented 2026-07-16, automated gates green; kind two-pod smoke automated + **green in the `e2e-cluster` CI job (2026-07-18)**; remaining homelab drills (rollout/crash/rebind blips, conntrack empiricism) + 200-viewer scale proof closed as owner-accepted 2026-07-19 (CI non-goals — kind lacks the physics) ([docs/22](docs/22-relay-scale-out.md)) |
| R18 | [Live viewer count](#r18--live-viewer-count) | ✅ Y1–Y6 implemented 2026-07-18, automated gates green; cluster viewer-count check (origin `viewersGlobal` == Σ per-pod real viewers, edges excluded) **automated in the `e2e-cluster` CI job 2026-07-19**; single-pod browser manual verify **passed 2026-08-03** (count matches across two viewers and decrements on leave) ([docs/23](docs/23-live-viewer-count.md)) |
| R19 | [Resilient viewer mode for lossy networks](#r19--resilient-viewer-mode-for-lossy-networks) | ✅ X2–X5 implemented 2026-07-18, automated gates green; X1 netem/browser baseline + X6 verification done 2026-07-19 (lossy-network behaviour — not CI-reachable) ([docs/24](docs/24-viewer-network-resilience.md)) |
| R20 | [E2E testing in CI](#r20--e2e-testing-in-ci) | 🔧 Z1 done + Z2/Z3 implemented 2026-07-18; **both tiers green in real CI** (tier-1 `e2e` on every PR; `e2e-cluster` on the 2026-07-18 release PRs — Z3's green-on-a-release-PR acceptance met, origin/edge split + browser viewer asserted); Z5 browser-broadcaster implemented 2026-07-19 (spike: viable headless via tab capture — screen capture delivers black frames); Z4 burn-in → required flip pending ([docs/25](docs/25-e2e-testing-in-ci.md)) |
| R21 | [Relay DVR ring buffer for resilient mode](#r21--relay-dvr-ring-buffer-for-resilient-mode) | 🔧 designed 2026-07-23; **DV1–DV5 implemented same day** (wire 0x0C `TypeDeliveryAck`, `-dvr-*` flags, `internal/hub/dvr*.go`, viewer "Deep buffer" mode; automated gates green incl. e2e deep-buffer pass), DV6 on-hardware verification + tuning pending ([docs/26](docs/26-relay-dvr-buffer.md)) |
| R22 | [iOS native fullscreen via MSE](#r22--ios-native-fullscreen-via-mse) | 🔶 MF1–MF4 implemented 2026-07-25 (+ MF5 observability/docs; automated gates green incl. the Chrome `MediaSource` playback check; R16 tee deleted); **MF5 on-device verification pending** ([docs/27](docs/27-ios-mse-fullscreen.md)) |
| R23 | [Terms & conditions / usage terms](#r23--terms--conditions--usage-terms) | ✅ implemented 2026-07-24 (TC1–TC5); automated gates green (gawk-app + gawk-broadcast + helm), **manual browser verify passed 2026-08-03** ([docs/29](docs/29-terms-and-conditions.md)) |
| R24 | [Broadcaster capture & audio guidance](#r24--broadcaster-capture--audio-guidance) | ✅ designed + CG1–CG5 implemented 2026-07-24 (browser-aware share/audio tips + reactive notes; frontend-only, zero server/wire/pipeline change); automated gates green, **manual browser verify passed 2026-08-03** ([docs/30](docs/30-broadcaster-capture-audio-guidance.md)) |
| R25 | [Native broadcaster audio](#r25--native-broadcaster-audio) | 🔧 designed 2026-07-23; **NA1 spike done + NA2–NA7 implemented 2026-07-27**, automated gates green in both Go modules and a new tier-1 e2e audio pass green in a real headless Chrome; **NA8's on-hardware pass pending** ([docs/28](docs/28-native-broadcaster-audio.md)). **The Go app was removed on 2026-10-08** (R56 LX9, [docs/58](docs/58-linux-desktop-broadcaster.md) D15), so NA8 will not be run on it; pubsim still streams the Opus fixture |
| R26 | [Quick-start broadcast links](#r26--quick-start-broadcast-links) | 🔧 designed 2026-07-25, not started (QL1–QL6); frontend-only ([docs/31](docs/31-quick-start-links.md)) |
| R27 | [Frame interpolation in live-edge mode](#r27--frame-interpolation-in-live-edge-mode) | 🔧 designed 2026-07-25, revised in owner review through 2026-07-26 (timestamp-scheduled blends; variable-fps slew/dwell policy; A/V sync = fixed ≈16.7 ms audio delay; Decision 4 default-on carry-over accepted), not started (LI1–LI4) ([docs/32](docs/32-live-edge-interpolation.md)) |
| R28 | [Advanced diagnostics & telemetry](#r28--advanced-diagnostics--telemetry) | 🔧 designed + **TM1–TM8 implemented 2026-07-26, TM10 (dip episodes) + TM11 (configured target) 2026-07-27**, automated gates green in all four modules; TM9 (Grafana) dropped by owner scope decision, so R9 M8 stays open. Manual verification pending ([docs/33](docs/33-telemetry-and-diagnostics.md) §4.9) |
| R29 | [Forward parity for live-edge delivery](#r29--forward-parity-for-live-edge-delivery) | ✅ designed 2026-07-27, **FP1–FP8 implemented 2026-07-28**; gates green in all four modules incl. a Go loss-injection test (17.5x frame-loss cut at 3% loss, zero corruption) and a browser e2e pass behind a 5% lossy link (30/30 fps protected vs 25.9/17.9 control). incl. Prometheus `parity_*` metrics + docs/13 playbook rows ([docs/34](docs/34-live-edge-forward-parity.md) §11) |
| R30 | [Connection interleaving for live-edge delivery](#r30--connection-interleaving-for-live-edge-delivery) | 🔶 designed + **ST2–ST6 implemented 2026-07-29** (owner instruction moved implementation ahead of ST1); gates green in all four modules incl. a race-clean Go burst-threshold proof (control 8.3 % loss, 13/60 eighteen-chunk frames complete; striped ×3: 60/60 at 0.0 %, zero mismapped); §13.1 UI browser verify (ST5's manual half) **passed 2026-08-03** on desktop Chrome against the fleet; **ST1 paired on-hardware runs + ST7 acceptance/loadgen still owner-pending**; **ST8–ST10 leg-lifecycle correction implemented 2026-08-13** (orphaned-leg reap via ?owner= token + 20 s liveness lease, closing the 2026-08-03 BUGS.md leak) ([docs/35](docs/35-connection-interleaving.md) §12, §13, §14) |
| R31 | [Telemetry UI v2: a purpose-built diagnosis SPA](#r31--telemetry-ui-v2-a-purpose-built-diagnosis-spa) | ✅ designed + **TH1–TH11 implemented 2026-07-30**; gates green (Go race + `-tags duckdb`, oxlint / 49 UI tests / build, and the no-external-fetch test over the built bundle); both §8 open questions resolved by the owner — build-tagged cgo DuckDB, SSE kept with the poll as fallback; **on-hardware pass passed 2026-08-03** (driven against real accumulated session data over the internal Ingress) ([docs/36](docs/36-telemetry-ui-history.md) §9); read-surface only — zero wire/relay/viewer/broadcaster change |
| R32 | [Viewer playback presets & settings UX](#r32--viewer-playback-presets--settings-ux) | 🚧 designed + **UX1–UX6 implemented 2026-07-29**; gates green (1129 tests / oxlint / build) and live-verified in Chrome against the fleet on broadcast `5UP4XW` — control-bar preset pill, settings panel, menu cut 17 rows → 7; **on-device (iPhone) pass pending**; `gawk-app` viewer only — zero server/wire/broadcaster/pipeline change ([docs/37](docs/37-viewer-playback-presets.md) §13) |
| R33 | [WHIP ingest for OBS through `gawk-whip-gateway`](#r33--whip-ingest-for-obs-through-gawk-whip-gateway) | 🔧 **implemented 2026-11-02** (WG1–WG9; designed 2026-11-01, [docs/83](docs/83-whip-gateway.md), owner decisions OD1–OD10), open: WG0's lab pass with real OBS (latency, loss, the reorder window's numbers, per-session CPU for `maxSessions`), WG10's owner pass on the reference deployment, and the OBS page's Room row (docs/83 §12.4); **WG11 (per-session broadcaster telemetry) implemented 2026-11-03**, its ioio pass open — a separate default-off deployable terminates OBS's WHIP with pion and republishes through the now-public Go publisher engine; the stream key is the broadcast ID + resume token, minted in the web app's OBS page (`#/broadcast/obs`) through a mint-only `CONNECT /publish?mint=1` (close 4017); the relay trusts the gateway's `Gawk-Publisher-Ip` with `-publish-proxy-token`; several replicas behind an Ingress hashing on the key, a UDP port per pod; `docker compose --profile whip up` streams a test pattern through it |
| R34 | [Native Windows broadcaster](#r34--native-windows-broadcaster) | 🔧 designed 2026-07-30 (Rust + Media Foundation + Slint; owner decisions OD1–OD13); **WB0–WB8 implemented 2026-07-30/31** (Cargo workspace + path-filtered CI + release-please component; wire mirror with golden vectors incl. Go-generated GF(256) parity pins; engine core seam-tested + wtransport with 5 vendored interop patches + real-relay integration suite; WGC capture + VideoProcessor + drop-only gating; trial-gated MFT cascade with the G3 refusal; WASAPI process/endpoint loopback + Opus under the R25 contract; Slint GUI with the full D12 card set; R28 reporter; single static EXE + INSTALL doc in the CI artifact); **WB9 (build version in the window) 2026-08-01**; **remaining: the on-hardware acceptance pass** — G1/G2/G6–G9 and the docs/38 §10 V-register on the gaming PC ([docs/38](docs/38-windows-native-broadcaster.md)) |
| R35 | [Single-app sharing (window + app audio) in the native Linux broadcaster](#r35--single-app-sharing-window--app-audio-in-the-native-linux-broadcaster) | 🔧 designed + **implemented 2026-08-01** (AS1–AS6: portal `source_type`/`size`, bounding-box fit geometry, `gawk-pw-helper` virtual-sink tee, engine + GUI whose-audio step). Audio plane integration-tested against a real headless PipeWire daemon; AS7 was never run on the Go app: its register folded into R56's (docs/58 D15). **The Go app was removed on 2026-10-08** (R56 LX9, [docs/58](docs/58-linux-desktop-broadcaster.md) D15), `gawk-pw-helper` with it ([docs/39](docs/39-linux-app-sharing.md)) |
| R36 | [Telemetry UI usability pass and facelift](#r36--telemetry-ui-usability-pass-and-facelift) | 🔧 **implemented 2026-11-05** (TU1–TU12, [docs/86](docs/86-telemetry-facelift.md); relay half of TU5 in #714); open: the owner's pass on the reference deployment — built to the Claude Design canvas: IBM Plex bundled, dark and light from one token set, tables measured to their content and resizable by the operator, broadcast lanes and the session timeline read through one time axis and a readout rail with no text inside a lane, the service's age drawn as an axis extent instead of a coverage warning, a striped viewer as one participant with its legs (keyed `stripeOwner` in `/statusz`), PoP-served viewers labelled, 2-minute sparklines per live session, a two-column session page with one row per dip, and phone triage rows
| R37 | [Streamlined relay server picker](#r37--streamlined-relay-server-picker) | 🔧 designed 2026-08-06, revised 2026-08-13 after adversarial review (F1–F11) + extended with relay-advertised telemetry (D14–D17); **SP1–SP9 + SP11–SP13 implemented 2026-08-14** — ?relay= links + picker + in-session indicator, wire 0x11/0x12 in all four mirrors with golden vectors, /echo identity probe, server directory, native profiles in both GUIs, telemetry-follows-the-relay (wildcard-CORS ingest + text/plain beacon); gates green in all five modules. **Remaining: SP10's manual cross-deployment pass + the native GUI probe display (deferred, docs/40 implementation status)** ([docs/40](docs/40-relay-server-picker.md)) |
| R38 | [Local development stack](#r38--local-development-stack) | 🔧 designed 2026-08-14, **LD1–LD7 implemented 2026-08-17** — `docker compose up` gives a working broadcast with nothing to copy-paste; the relay's dev certificate now persists (`-dev-cert` + `-cert-file`), its hash reaches the frontend through `/config.js` so the chrome-free viewer route works in a fresh profile, and `dev/certs.sh` switches between the self-signed and ACME lanes. Profiles for a synthetic broadcaster, telemetry and Vite HMR; a `dev-stack` CI job that round-trips a datagram through the published port. The **Firefox pass is done** — it joins the default lane unchanged, which is why the mkcert lane was withdrawn (no browser does WebTransport over a locally-installed CA, [docs/41](docs/41-local-dev-stack.md) §6). **Remaining: lane C's live issuance** ([docs/41](docs/41-local-dev-stack.md) §10) |
| R39 | [Admin portal for moderation](#r39--admin-portal-for-moderation) | ✅ designed 2026-08-20, **AP1–AP8 implemented 2026-08-20** — a fleet-wide kill that actually reaches every pod (`Ban` CRs the relays watch, close code 4006 terminal in all four wire mirrors, HTTP 451 on the publish path), durable ID/IP bans with longest-prefix CIDR matching, and **`gawk-admin`**: the fourth top-level module and fourth deployable — an OIDC-gated operator SPA over Postgres (the chart takes a connection to a database it does not create), horizontally scaled from v1 with leader-elected background work, signed multi-webhook notifications, and forward-only migrations applied by a Helm hook Job under an expand–contract policy CI enforces. Deliberately deviating from the sketch below, the portal is **internet-exposable behind OIDC** rather than internal-only, so a paged operator can judge and kill from a phone. Verified by the four modules' suites, `helm` render assertions, an image smoke run and a kind two-pod tier that applies a real `Ban` and watches both pods drop the broadcast. **Closed 2026-09-14 by the manual pass on the reference deployment** — a real Windows-broadcaster stream killed from a phone (Firefox, Keycloak), all eleven steps, no deviations ([docs/42](docs/42-admin-moderation-portal.md) §11.2) |
| R40 | [Automatic content flagging (NSFW keyframe screening)](#r40--automatic-content-flagging-nsfw-keyframe-screening) | 🔶 designed 2026-10-12 (owner decisions OD1–OD14); **CF0–CF8 implemented 2026-10-13 in one PR** — CF0's licence check passed (NudeNet's code and weights are AGPL-3.0; the weights are fetched at deploy time and run unmodified, never redistributed, and no NudeNet code is ported). A fifth module, `gawk-sampler`, scores every live broadcast's cached keyframe every 5 s from a new token-gated relay route, decoding in an ffmpeg subprocess and inferring with ONNX Runtime, sharded across a two-pod StatefulSet; `gawk-admin` turns its posts into content flags that page, re-page until acknowledged and pin the broadcast, with the auto-kill and deadline-kill tiers built but off, a calibration replay over stored samples, and room exemptions. Every broadcaster surface shows a one-line notice when the relay screens. Ships in `observe` mode; the compose stack's screening lane and its CI tier run the whole flag path on a generated test model. **CF9 pending** — calibration on the reference deployment, then the switch to `flag` ([docs/71](docs/71-content-flagging.md)) |
| R41 | [Test coverage measurement and badges](#r41--test-coverage-measurement-and-badges) | 🔧 designed + **CV1–CV6 implemented 2026-09-02** — every component's job measures its own coverage, gates itself against a floor in `coverage-floors.json`, and pushes to `main` publish shields.io endpoints to an orphan `badges` branch (no third-party service, no token beyond `GITHUB_TOKEN`). Root README carries the size-weighted aggregate; each component README carries its own ([docs/43](docs/43-coverage-reporting.md)) |
| R42 | [Rooms](#r42--rooms) | ✅ **implemented 2026-09-04** (RM1–RM9 in one PR): wire types 0x13–0x16 + close code 4007 in all four mirrors, single-pod relay + `Room` CRD cluster mode (home-pod lease, proxy, adoption, janitor, kind assert), SPA room view (grid / focus / hide videos, people panel, broadcaster Room panel), native attach on Linux and Windows, admin static-room CRUD + webhooks, telemetry room key. `-rooms` defaults off and off is byte-identical. Open: the §10 manual pass on the reference deployment ([docs/44](docs/44-rooms.md) §11) |
| R43 | [Relay refusal reasons the browser can see](#r43--relay-refusal-reasons-the-browser-can-see) | 🔧 designed 2026-09-05, not started (RR1–RR5) — non-mandatory follow-up to R42: a refused `CONNECT`'s HTTP status is invisible to the WebTransport JS API, so every relay refusal reads "connection rejected" in the browser; answer policy refusals after the upgrade with new close codes 4008–4011 + a reason, keep rate limiting pre-upgrade ([docs/45](docs/45-relay-refusal-reasons.md)) |
| R44 | [App icons for the native broadcasters](#r44--app-icons-for-the-native-broadcasters) | 🔧 designed + **IC1–IC5 implemented 2026-09-18** — one SVG (`assets/icon/gawk.svg`) with a Go generator whose PNG/ICO/RES derivatives are committed and pixel-drift-checked in CI; Linux gets `app.ID` + a desktop entry and hicolor set in the tarball with `install-desktop.sh`, and the notifier uses the icon when installed; Windows gets Slint `Window.icon` plus a `.res` linked directly (no resource compiler), with CI walking the EXE's resource tree to prove it landed. **Remaining: the on-desktop manual pass** (docs/53 §4). Packaging + GUI only, zero wire/relay/pipeline change ([docs/53](docs/53-app-icons.md)) |
| R45 | [Update notification for the desktop broadcasters](#r45--update-notification-for-the-desktop-broadcasters) | 🔧 **implemented 2026-09-30** (AU3–AU5 in one PR; AU1/AU2 dropped with the Go app's freeze, docs/58 OD6): all three desktop shells fetch their R46 `latest.json` at launch, at most every 15 minutes (owner change 2026-09-30; the last answer is cached across relaunches), with a fixed User-Agent and nothing identifying, and show a "vX.Y.Z available — release notes" line under Go live that Dismiss hides until restart (a card at the top of Ready since 2026-10-02, docs/48 §8); Settings → Updates → Check now asks immediately; launch-check opt-out in Advanced or `GAWK_NO_UPDATE_CHECK=1`; one sentence added to terms §7 without a `termsVersion` bump. Live-checked against the real v2.0.0 manifest under Xvfb; the Windows-VM glance (AU4 manual) is the owner's. Installing from inside the app is R47 ([docs/47](docs/47-desktop-update-check.md)) |
| R46 | [Download section on the project site](#r46--download-section-on-the-project-site) | ✅ **implemented 2026-09-14** (DL1–DL4 in one PR): the attach jobs publish `releases/<component>/latest.json` to the `badges` branch after a successful attach, and the landing page's new Download section reads it — newest version, date, size, direct link and sha256 per platform, with a working no-script fallback. DL5 (same day): the SPA's landing footer links to the site and straight to that section ([docs/46](docs/46-site-downloads.md)) |
| R47 | [Signed in-place update for the desktop broadcasters](#r47--signed-in-place-update-for-the-desktop-broadcasters) | 🔧 **implemented 2026-10-01** (SU1–SU5 in one PR); the first signed release and the Windows/Linux manual passes are the owner's. CI signs `SHA256SUMS` with the release key (trusted comment `gawk-broadcast-desktop X.Y.Z`); Windows and the Linux tarball download the newer release while idle, verify the signature, the signed version and the hash against one compiled-in key, and offer **Install and relaunch**, disabled while live; a `.deb` install gets a notice naming the newer package and the apt command instead (D9); macOS keeps the notice (docs/54 D17). **Field fix 2026-10-02**: the download had failed in every release since 2.2.0 (ureq refuses a body of exactly its limit); fixed and checked live, installs on 2.2.0–2.4.0 update by hand once; the notice moved to the top of Ready (§8) ([docs/48](docs/48-signed-in-place-update.md)) |
| R48 | [OpenAPI contract for the `gawk-admin` API](#r48--openapi-contract-for-the-gawk-admin-api) | ✅ shipped 2026-09-16 (OA1–OA4) — a hand-written OpenAPI 3.1 document for `/api/v1` (webhooks are R51's catalogue, revised 2026-09-16), embedded and served at `GET /api/v1/openapi.json`, held to the code by a two-way Go drift test and `redocly lint`, with an embedded Redoc page at `#/api` and, since 2026-09-21 (OA5), an in-house Console drawer on it that sends any documented operation as the signed-in operator. The contract is the deliverable; no client is shipped ([docs/49](docs/49-admin-openapi.md)) |
| R49 | [Rooms read API and room activity events](#r49--rooms-read-api-and-room-activity-events) | ✅ **implemented 2026-09-29** (RA1–RA5 in one PR): `GET /api/v1/rooms` (summaries with `live`, `links.join` and `counts`) and `GET /api/v1/rooms/{name}` with the live roster and attachment state, merged from the Room CRs and a new read-only `/internal/admin/rooms` on the relay ops listener; a `rooms-reader` role (`-rooms-reader-role`) for client-credentials service identities such as the planned Mumble bot; and opt-in `room.attached` / `room.detached` / `room.participant_joined` / `room.participant_left` webhooks behind a per-webhook `events` filter (migration 0003), delivered as the R50 bus event — **nothing polls**. Open: the self-hosting §9.8 recipe run against the compose stack and against Keycloak on the reference deployment, and the end-to-end success criterion ([docs/50](docs/50-rooms-read-api.md) §4) |
| R50 | [Relay event bus over NATS JetStream](#r50--relay-event-bus-over-nats-jetstream) | ✅ shipped 2026-09-18 (EB1–EB5) — the relay publishes broadcast and room lifecycle, participant, attachment and coalesced viewer-count events to an operator-provided NATS JetStream from its existing fan-out points, never blocking the media path; `gawk-admin`'s leader consumes a durable stream into the events feed with exactly-once ingest and retires the room sweep. **Optional, default off, off is byte-identical.** R49's activity webhooks depend on it ([docs/51](docs/51-relay-event-bus.md)) |
| R51 | [Event contract: CloudEvents, JSON Schema, AsyncAPI](#r51--event-contract-cloudevents-json-schema-asyncapi) | ✅ shipped 2026-09-17 (EC1–EC4) — one CloudEvents 1.0 envelope for the R50 bus and the webhooks, one JSON Schema per event type in the public `gawk-server/events` package (23 types, golden vectors, drift tests), an AsyncAPI 3.0 catalogue served by `gawk-admin` at `/api/v1/asyncapi.json` with the schemas under `/api/v1/schemas/events/`, Standard Webhooks delivery replacing the `X-Gawk-*` headers, and naming/versioning/deprecation rules `go test` enforces; **R50 EB1 and R49 RA4 build on it** ([docs/52](docs/52-event-contract.md)) |
| R52 | [Native macOS broadcaster](#r52--native-macos-broadcaster) | 🔧 designed 2026-09-18 (owner decisions OD1–OD10); MB0 (the rename) implemented 2026-09-22, MB1 (workspace split + macOS CI job + shell) 2026-09-23, MB2 (capture) 2026-09-23 with its manual pass owner-pending, MB3 (encode) 2026-09-23, MB4 (audio) 2026-09-23, MB5 (shell) 2026-09-23, MB6 telemetry only (update rows blocked on R45/R47), MB7 (release path) 2026-09-23 awaiting the Apple secrets, MB8 owner-pending — Rust in a shared desktop workspace (`gawk-broadcast-windows` → `gawk-broadcast-desktop`, MB0 is the rename and lands alone), ScreenCaptureKit video + per-app audio via the system picker, VideoToolbox low-latency H.264 with an app-forced 500 ms GOP, macOS 14+ Apple Silicon, Developer ID + notarization from CI secrets, built on `macos-latest`; per-distribution release manifests keep R45 and the site card untouched ([docs/54](docs/54-macos-native-broadcaster.md)) |
| R53 | [OIDC for the telemetry read surface](#r53--oidc-for-the-telemetry-read-surface) | 🔶 designed 2026-09-20 (owner decisions OD1–OD10); **TO1–TO5 implemented 2026-10-03 in one PR** (automated gates green); §10 manual pass (V-1–V-7) and the reference-deployment switch in the GitOps repo pending — the `gawk-telemetry` read listener (dashboard, `/v1`, `/live`, `/mcp`) adopts R39's auth boundary: OIDC public client + PKCE in the SPA, bearer JWT + a client-scoped `telemetry-reader` role on a separate Keycloak client, same IdP and recipe as `gawk-admin`, SSO across the portal's deep links. TO1 lifts the JWT verifier the relay and the portal each carry today into one public `gawk-server/oidcauth` package, and the SPA flow into `common-ts/oidc-session`, the first package under a new root for shared TypeScript, consumed by both operator UIs (third consumer ⇒ no third copy); per-consumer lock files plus a required CI check make any `common-ts` change release every consumer. Basic auth stays as the no-IdP mode; ClusterIP default is unchanged; ingest is untouched and the pod's probes stay on ingest ([docs/55](docs/55-telemetry-oidc.md)) |
| R54 | [MCP server for the `gawk-admin` API](#r54--mcp-server-for-the-gawk-admin-api) | 🔧 designed 2026-09-22 (owner decisions OD1–OD10), not started (MC1–MC5) — **lands after R53**: a remote MCP endpoint `/mcp` on `gawk-admin` so Claude Code acts **as the signed-in operator**, authorized by the MCP spec's OAuth flow against the deployment's own Keycloak (RFC 9728 challenge + metadata; a pre-registered public client `gawk-admin-mcp`, no dynamic registration). Tools are generated from the served OpenAPI document and dispatched through the same route table, so auth, roles and audit are the API's own; mutations on by default behind `-mcp-mutations`; every authenticated operation exposed, secret-bearing ones included; publisher IPs redacted unless `-mcp-reveal-ips`; events record the OAuth client beside the actor. One MCP transport lifted from telemetry into `gawk-server/mcphttp`. Default off ([docs/56](docs/56-admin-mcp.md)) |
| R55 | [Broadcasting over Wi-Fi](#r55--broadcasting-over-wi-fi) | **transport split out to R73 ([docs/75](docs/75-reliable-uplink.md)) 2026-10-17**; 🔧 designed 2026-09-23 (owner decisions OD1–OD6 taken 2026-09-24); **WU3 implemented 2026-09-29 ahead of WU2** (OD7: the Mac app now notices sustained QUIC packet loss on Wi-Fi and Help names `ifconfig awdl0 down`; hardware pass 2026-09-29 through a VPN: raised with AWDL up, cleared with it down), WU5/WU6 not started (WU0–WU2 moved to R73 as RU0, RU1 and RU3), WU4 deferred — leg-A loss from a Mac on Wi-Fi (AWDL) freezes viewers; the per-GOP reliable stream it designed for deltas moved to R73, which revised its deadline, default and escape hatch on measurements; QoS marking shipped; silent by default, a plain status line on measured harm; the AirDrop-pausing **Improve** helper decided after WU2 ([docs/57](docs/57-wifi-uplink.md)) |
| R56 | [Linux in the desktop workspace, and retiring the Go broadcaster](#r56--linux-in-the-desktop-workspace-and-retiring-the-go-broadcaster) | ✅ LX1–LX6 built 2026-09-29 (LX0's spike skipped by owner decision, its questions moved to LX7); **LX7 accepted 2026-10-08** on the owner's AMD + Wayland machine, which the owner judged enough (the NVIDIA half not run); **LX8 dropped** by owner decision the same day (no deprecation release); **LX9 removal done 2026-10-08** — a third shell `crates/app-linux` in `gawk-broadcast-desktop/` sharing the engine, wire, `main.slint` and audio lane; the Linux layer rebuilt, not ported: `ashpd` portal, **in-process** `gstreamer-rs` with R14's hardware-only cascade, the docs/39 app-audio tee on an in-process `pipewire-rs` connection, one monotonic clock, no MPEG-TS pipe; new identity `gawk-broadcast-linux` / `gawk-broadcast://linux`; tarball, x86_64, Ubuntu 24.04-class floor; desktop workspace to 2.0.0. The Go app was frozen from 2026-09-24 and removed on 2026-10-08, leaving `gawk-pubsim` as test tooling inside `gawk-server` (OD11 reversed the same day: the `gawk-broadcast` module is gone); its last release is `gawk-broadcast/v1.15.3` ([docs/58](docs/58-linux-desktop-broadcaster.md)) |
| R57 | [Close codes Chrome can read](#r57--close-codes-chrome-can-read) | ✅ shipped 2026-09-24 (CN1–CN4) — Chrome never read a relay close code (webtransport-go sends STOP_SENDING ahead of the close capsule; 1 of 84 arrived), so 4000/4004/4006 now travel in-band first as `SessionClosing` (0x17) and a room ends on its `RoomEnding`; the broadcaster's room view returns to the live stage when the room ends or its stream is removed ([docs/59](docs/59-close-notice.md)) |
| R58 | [Desktop broadcaster redesign](#r58--desktop-broadcaster-redesign) | ✅ shipped 2026-09-29 (DR1–DR6) — designed 2026-09-28 in a Claude Design pass and owner-approved the same day; DR1–DR5 implemented 2026-09-28, the DR6 hardware pass done by the owner on Windows and macOS 2026-09-29 — the shared `main.slint` window becomes pages (Ready, Live, Settings, Advanced, the Windows picker) in the web app's tokens with one primary action each; Windows picks and remembers a source; saved and recent rooms, one room field with no attach-key field, an in-app roster with Watch links, and creator controls (remove a stream, end the room) revising docs/44 D13 with no wire change; a stopped summary with Go live again, a crash-resume question, banners for notices; and the room-view grant fixed to the SPA's `c:`/`a:` format ([docs/60](docs/60-desktop-redesign.md)) |
| R59 | [Usage and capacity metrics](#r59--usage-and-capacity-metrics) | ✅ done — designed 2026-09-29 (owner decisions OD1–OD7); UM1–UM4 implemented 2026-09-29, UM5 (fleet scrape targets) and UM6 (dashboard) verified on the reference deployment 2026-09-30 — the `gawk.ioio.fi` Grafana dashboard (kept in Grafana, replacing R9 M8's checked-in JSON) needs series the relay doesn't have: new vs resumed broadcasts, viewer joins without stripe legs or reconnects, broadcast and watch durations, peak viewers, a client/codec/resolution mix with a closed label vocabulary (client identity as dial query params, codec and resolution parsed from the media), the caps as `gawk_limit`, and a metrics listener for `gawk-admin` ([docs/61](docs/61-usage-and-capacity-metrics.md)) |
| R60 | [The `rooms-manager` role](#r60--the-rooms-manager-role) | ✅ **implemented 2026-09-29** (RW1–RW3 in one PR): a second bot role on `gawk-admin` beside R49's `rooms-reader`, for a Mumble bot that keeps a room per voice channel — `POST /api/v1/rooms`, `DELETE /api/v1/rooms/{name}` and `/me`, nothing else (`-rooms-manager-role`, chart `oidc.roomsManagerRole`, `off` grants it nowhere). Every portal room now records its creator's `sub` on the `Room` CR, and a caller without `operator` deletes only the static rooms it created (`403 room_not_owned` otherwise), checked and deleted as one UID-bound operation. The fake IdP's bot client carries both roles. **Verified 2026-09-29** on the reference deployment (gawk-admin 1.6.0, a Keycloak client-credentials service account) and against the compose stack's fake IdP ([docs/62](docs/62-rooms-manager-role.md) §7) |
| R61 | [A `.deb` for the Linux broadcaster](#r61--a-deb-for-the-linux-broadcaster) | 🔧 **implemented 2026-09-30** (DB1–DB3 in one PR), owner's install pass open: `gawk-broadcast_<version>_amd64.deb` beside the tarball, so the launcher entry and icon land in `/usr/share` and the Wayland icon works without `install-desktop.sh`; install-tested in fresh Ubuntu 24.04 and Debian 13 containers. Amends docs/58 OD7 ([docs/63](docs/63-linux-deb-package.md)) |
| R62 | [Desktop UX pass 2](#r62--desktop-ux-pass-2) | 🔧 **implemented 2026-10-01** (DX1–DX5; designed 2026-09-30 in a Claude Design pass, owner decisions OD1–OD10), the owner's hardware pass (DX6) open — the header's always-green server pill becomes a probed status line (`/echo` RTT, Can't reach server) and a non-default server gets docs/40's persistent strip; Stop becomes **Pause** (the Live view with Resume in Pause's place, the code and the room kept, every row still changeable) and **End** (a summary card with an undo); changing the source or the quality while live is an unannounced quick restart on the same code (in place on macOS); Live keeps one layout alone or in a room, the room adding only its card with Leave room in view; Quality gets its own page (from the Quality row) and stays editable while live, Advanced folds into a per-server Edit page, and no setting lives in two places; the Windows picker-tab selection bug is fixed test-first. Revises docs/60 D3, D11, D12 ([docs/64](docs/64-desktop-ux-pass-2.md)) |
| R63 | [Source preview](#r63--source-preview) | 🔧 **implemented 2026-10-02** (PV1–PV5; designed 2026-10-01, owner decisions OD1–OD4), the owner's hardware pass (PV6) open — Windows shows the Live thumbnail when sharing a display too, and Ready previews the chosen source at 1 Hz on all three platforms through a capture-only stream (WGC, `SCStream`, `pipewiresrc` on the held grant) that runs only while Ready is in view and stops before every start; on macOS the screen-sharing indicator shows while a pick is held (OD1). Revises docs/38 D12.5 and docs/60 D4 ([docs/65](docs/65-source-preview.md)) |
| R64 | [Desktop scrolling and window fit](#r64--desktop-scrolling-and-window-fit) | 🔧 **implemented 2026-10-02** (WF1–WF3; designed the same day in a Claude Design pass, owner decisions OD1–OD5), the owner's hardware pass (WF4) open — on Ready, Live and Paused only the body scrolls: the page's buttons sit in a pinned action bar (Go live; Copy link · Copy code · Pause or Resume · End), problems viewers feel now pin as a one-line strip under the header, and the preview or source card shrinks before anything scrolls. The window grows to fit the page within the screen's work area, moves up rather than under the taskbar, shrinks back only on a change of state, never fights a manual resize and remembers your size between launches; Linux clamps at launch only in v1. Revises docs/64 D6, D9 and docs/60 D7, D13 ([docs/66](docs/66-desktop-scrolling-and-window-fit.md)) |
| R65 | [iOS app: native broadcaster and viewer](#r65--ios-app-native-broadcaster-and-viewer) | ✅ done — proposed 2026-10-03 (owner decisions OD1–OD16; OD17 2026-10-04 moved capture to ScreenCaptureKit); IO1–IO7 implemented 2026-10-04 (Simulator-verified, first device fixes 2026-10-05); **IO0 and IO8 by the owner on device 2026-10-12: an hour-long broadcast of iPhone gameplay, so iOS keeps the capturing app running behind a game and ScreenCaptureKit stays** (IO8 by waiver; D8/D12 still provisional) — a new top-level `gawk-ios` module: SwiftUI over a Rust core (UniFFI) that path-depends on the desktop workspace's wire, engine, encode and audio crates; iOS 27's ScreenCaptureKit captures the device screen and its audio in the app itself (the ReplayKit extension is deprecated in the iOS 27 SDK) and streams it through VideoToolbox H.264; a native player (VideoToolbox / libvpx → `AVSampleBufferDisplayLayer`) adds fullscreen, PiP and background audio; rooms, server picker and telemetry in v1; iPhone + iPad, iOS 27+; signed for the owner's own devices, TestFlight/App Store a later milestone. no wire change; the relay gains only R59's `app=ios` label and the `gawk://ios` origin. Simulator-first: phase S builds the app, viewer and broadcast pipeline (on a synthetic source) in the Simulator; phase D opens with **IO0, a measuring spike of whether iOS keeps the capturing app running behind a game, with a pre-registered, exhaustive verdict whose Fail branch restores the ReplayKit extension**; iPhone 17 Pro Max + iPad Pro ([docs/67](docs/67-ios-app.md)) |
| R66 | [`gawk://` links in the desktop broadcaster](#r66--gawk-links-in-the-desktop-broadcaster) | 🔧 **implemented 2026-10-03** (LH1–LH5 in one PR; proposed the same day, owner decisions OD1, OD2, OD4), the owner's pass on each OS (LH6) open — one `gawk://` grammar for every native app (`broadcast`, `watch`, `room`), parsed by a new `engine::link` with golden vectors; Windows self-registers under `HKCU` on every launch, macOS declares `CFBundleURLTypes` and takes the Apple Event, Linux adds `x-scheme-handler/gawk` to the desktop entry and the `.deb`; the app becomes single-instance (named pipe / session D-Bus / LaunchServices) so a link reaches the running window; a link prefills room, nickname and a matching saved server and never starts anything, and viewer links go to the browser ([docs/68](docs/68-desktop-gawk-links.md)) |
| R67 | [Open a broadcast in the desktop app from `gawk-app`](#r67--open-a-broadcast-in-the-desktop-app-from-gawk-app) | 🔧 **implemented 2026-10-06** (HO1–HO3 in one PR; proposed 2026-10-03, owner decision OD3; the owner's UX review and `?desktop=1` (D9) on 2026-10-06), the owner's per-browser pass (HO4, V-1) open — on Windows, macOS and Linux the broadcaster's start card and a room's "Start streaming here" offer **Open in the desktop app** (a `gawk://broadcast` link with room, nickname and a non-default relay, never a secret); no install detection, the browser flow stays underneath an **Opening** modal with "Open again" and "Continue in the browser", plus a quiet "Get the app" link only for users not known to have the app (HO5, 2026-11-03); an opt-in "always" makes broadcast links from outside launch the app once per room in a tab, behind an **Opened** modal; `#/broadcast?…&desktop=1` asks for the app from the link itself; operator switch `config.desktopHandoff` ([docs/69](docs/69-app-desktop-handoff.md)) |
| R68 | [iOS app UX redesign](#r68--ios-app-ux-redesign) | ✅ done — designed 2026-10-05 in a Claude Design pass (owner decisions OD1–OD12 from canvas comments and chat), **IX1–IX9 implemented 2026-10-06** (Simulator-verified; deviations in docs/70 §10), IX10 (the owner's device pass) closed by the owner 2026-10-12 — the R65 screens rebuilt on the web app's dark tokens and the desktop's primitives in iOS 26+ Liquid Glass: three tabs (Watch, Broadcast, Settings; rooms join from the one code box, as on the web); a player that is only the video until a tap shows glass controls (LIVE chip, a code pill that copies the link as the room's does, PiP, a settings menu, a two-height stats drawer); Broadcast as one button then one code, with quality changeable while live on the same code; the room player as the web room screen with Grid / Focus and a People sheet; a Live Activity in the Dynamic Island; iPad layouts. Whatever the design needs that the app or core lacks (room roster, creator controls, upload rate, link handling) is built here. no wire or relay change ([docs/70](docs/70-ios-ux-redesign.md)) |
| R70 | [Broadcast moderation timeline](#r70--broadcast-moderation-timeline) | 🔧 **implemented 2026-10-15** (MT1–MT6 in one PR; designed the same day in a Claude Design pass, owner decisions OD1–OD9), the owner's pass on the reference deployment (MT7) open — `#/broadcasts/<key>` in `gawk-admin` draws one broadcast's screening history on one time axis (sessions, a score bar per bucket against each session's reported threshold and the configurable critical level, per-label strips, incidents, mutes and events) with a server-computed pattern and suggestion, and a decision panel per incident: Look (Watch & acknowledge), then Decide (Not a violation with a reason and a mute scope, or Violation with the ban length in one form); a bottom bar on a phone. The flag lifecycle gains a rejoin window (`-content-flag-rejoin`, 10m: flicker is one incident and pages once), `returnedAfterReview` on raises, dismissal reasons and `episode` / `duration` / `session` mutes, and a ban that resolves its flag; the sampler reports its window rule in every batch. Revises docs/71 D9, D10 ([docs/72](docs/72-moderation-timeline.md)) |
| R71 | [Your name in a room, up front (desktop)](#r71--your-name-in-a-room-up-front-desktop) | 🔧 **implemented 2026-10-19** (NM1–NM4 and NM5's Settings row in one PR; proposed and drawn the same day, owner decisions OD1–OD3), the owner's pass on each OS (NM5) open — a blank-name join asks for a name first, the name becomes a top-level row under a chosen room, and on Live your own roster row renames in place; renames are sent on Enter or focus loss, not per keystroke ([docs/73](docs/73-desktop-room-name.md)) |
| R72 | [Open-source licences inside the native apps](#r72--open-source-licences-inside-the-native-apps) | 🔧 **implemented 2026-10-20** (OL1–OL5 in one PR, at the owner's request), the owner's look on each platform (OL6) open — every native app embeds its generated third-party notices and shows them under Settings → Open-source licences, so they survive a single-file download and a self-update; the generator adds the iOS app and the C libraries `-sys` crates compile in (libopus, libvpx), and the iOS Rust graph gets its own `cargo-deny` gate, with UniFFI's MPL-2.0 a scoped exception and its source linked ([docs/74](docs/74-open-source-licences-in-app.md)) |
| R73 | [Reliable broadcaster uplink](#r73--reliable-broadcaster-uplink) | 🔧 **designed 2026-10-17** from a lab measurement pass (the shipping quinn and quic-go stacks, real-encoder frame sizes, the shipping viewer replayed), split out of R55, extended 2026-10-18; **owner decisions OD1–OD6 taken 2026-10-18/19**; **RU0–RU6, RU8 and RU9 implemented, merged 2026-10-21/22** (#535–#539, #541, #543, #550: the relay's 512-deep datagram queue, parity for *Smoother*/*Most stable*, the browser's bounded send queue, leg-A telemetry, carrier ingest, and the engine's Reliable delivery and BBR behind settings); BBR made the engine default 2026-10-21 and **Reliable the default delivery 2026-11-05**, both by owner decision ahead of RU7 (*Lowest latency* stays a choice on the Quality page); open: RU7's hardware pass, now a check on the shipped defaults; R75 for the upload warning under BBR implemented 2026-11-05 (docs/85) — the per-GOP carrier costs nothing on a clean path and keeps GOPs whole through bursts and outages; quinn's Cubic, not the delivery mode, is what breaks a lossy path longer than a LAN, and its BBR fixes that; the relay itself drops ~1 % of a 1440p publisher's chunks in quic-go's 32-deep datagram queue, leaving 39–47 % of frames undecodable, and 512 entries fix it where 4096 only adds delay on a busy relay; viewers on *Smoother* and *Most stable* get no parity, so today 0.1 % uplink loss costs them one frame in eight while *Balanced* loses none, and only the carrier protects them from outages; BBR plus a longer relay queue without the carrier fixes random loss for live-edge viewers and nothing else; beside a household's upload only the carrier with BBR stays watchable, and BBR's cost is on an uplink the stream nearly fills (7–10 % of its own packets lost, the household's upload left about half its share); the browser broadcaster runs Chrome's Cubic whatever it asks, pays per datagram, and queues instead of dropping (tens of seconds of backlog on a lossy long path, `BUGS.md`), while a browser carrier with a keyframe gate gives the default viewer 97.9–99.9 % of frames at 10 ms and 96–99.6 % at 40 ms where Chrome's Cubic holds, at about a round trip per GOP on long clean paths (OD5, decided 2026-10-19: the queue fixed now as RU9, a browser Reliable mode later as its own milestone); decided: the relay's queue to 512, parity for *Smoother*/*Most stable* and the browser's send-queue bug first, then the carrier with BBR, Reliable becoming the default after the hardware pass and BBR with it if its own gates pass, *Lowest latency* a real choice ([docs/75](docs/75-reliable-uplink.md)) |
| R74 | [PoP relays](#r74--pop-relays) | 🔧 **designed 2026-10-21** in an owner interview (decisions OD1–OD14), revised 2026-10-22 for R73 (OD15–OD16); **in progress: PP2–PP14 implemented 2026-10-22** with their automated rows green, and PP8's uplink lab keeps the carrier as the PoP leg's default; **PP8's time to first frame (cold p50 254 ms at 40 ms RTT) and PP9's downlink lab measured 2026-11-25, the PP0 harness landed with its Firefox and headful-Chrome rows (Firefox 161 refuses a public page's WebTransport to a LAN relay even after Allow), PP11's wall rows in `e2e-cluster`, and the iOS room participant switch and OD18 on the native apps built**; open: PP0's Safari, Windows Firewall and macOS rows, PP1's sign-off, PP4's macOS notarization, PP12's staging issuance, PP14's device passes and the first Swift build, and PP15 ([docs/76 §11.1](docs/76-pop-relays.md#111-status-2026-10-22-revised-2026-11-26)) — `gawk-relay`, a one-click LAN relay for a party that pairs with the home fleet from `gawk-admin`: party streams stay on the LAN and cross the venue's uplink once, only while someone outside watches, within a budget the operator sets; home streams cross the downlink once; both legs carry deltas on R73's per-GOP carrier, so a loss on the venue's line is retransmitted rather than lost for everyone on the far side; a party wall for outsiders; home recognises guests by the venue's public address and their clients switch to the local relay by themselves; a pinned self-signed certificate always, a named one through cert-manager and external-dns when the fleet is set up for it. Measured first: Chrome 151 blocks WebTransport from a public page to a LAN address until the site has the local-network permission, and pins a certificate by hash without checking its name ([docs/76](docs/76-pop-relays.md)) |
| R75 | [An upload warning that sees a full uplink](#r75--an-upload-warning-that-sees-a-full-uplink) | 🔧 **designed and implemented 2026-11-05** (UW1–UW4, measured first in the engine-backed lab); open: UW5, the owner's hardware pass — quinn's BBR estimate turned out not to measure the uplink for a video stream (7.5 Mbps on a clean 30 Mbps link, 0 for a whole run), so the warning reads each keyframe's drain rate against the stream's own wire rate instead (slower than 1.2× it, two round trips allowed), and reads carrier expiries only under 50 ms of RTT; on table O's thin cell beside an upload it now shows within its 5 s in both delivery modes with BBR in every run (with Cubic, one run of six 5 s late), stays off on every alone uplink with room and on every matrix cell RU4 gates ([docs/85](docs/85-upload-warning-full-uplink.md)) |
| R76 | [Broadcaster memory, measured](#r76--broadcaster-memory-measured) | 🔧 **designed and implemented 2026-10-24** (MM1–MM4, MM7–MM8: a telemetry audit, PoP traffic kept out of home's data); open: MM5's hardware pass and MM6's baseline and reduction — the native broadcasters report what their process holds (the task manager's footprint, the Rust heap, GPU memory and five component gauges) to telemetry and diagnostics, against a 100 MB budget while live; the per-session telemetry budget goes from 4 to 16 MiB (a native session's samples ran out after about 90 minutes), a minute `memory` event outlives it, and two playbook rules warn on a footprint over budget and on growth during a broadcast ([docs/77](docs/77-broadcaster-memory.md)) |
| R77 | [PoP telemetry](#r77--pop-telemetry) | 🔧 **designed and implemented 2026-10-24** (PT1–PT6, automated rows green); open: a real party end to end — PoP sessions report like home's without the telemetry key leaving the fleet: home mints a PoP's tokens over its link, scoped to what the PoP serves and rate-limited, marked with the PoP's issuer inside the token's nonce; the PoP's relay-side view reaches the telemetry service through home's ops listener; every join keeps PoP and home apart ([docs/78](docs/78-pop-telemetry.md)) |
| R78 | [Stop ends the broadcast](#r78--stop-ends-the-broadcast) | 🔧 **implemented 2026-10-24** (BE1–BE6 in one PR, owner decisions OD1–OD5 the same day), the owner's pass on the reference deployment open — a deliberate Stop (web Stop, desktop End, iOS End or stopping the recording) closes the publish session with the new close code **4014**, and the relay ends the broadcast at once instead of holding a frozen frame through the grace; viewers are told 4014 (in-band too), see "Broadcast ended", and keep redialling the code every 5 s so a restart on the same code resumes by itself; LAN-party broadcasts end at home too; desktop Pause, restarts, a closed tab and every failure keep the grace. Measured first: Chrome's close code reaches the relay in 180 of 180 trials, main thread and worker ([docs/79](docs/79-stop-ends-the-broadcast.md)) |
| R79 | [Room voice through a Mumble bridge](#r79--room-voice-through-a-mumble-bridge) | 🔧 **implemented 2026-10-26** (MV0–MV7; owner decisions OD1–OD33 2026-10-25), **MV8 first pass on the reference deployment 2026-10-26** (a static room in an invite-only channel and a dynamic room's temporary channel, desktop browser ↔ desktop Mumble both ways, cleanup on room end; docs/80 §12.5), open: MV0's owner-device rows and the latency sign-off, then MV8's phones, kicks, mid-call rollout and latency — room participants join a room's voice from the browser and talk with the people in its Mumble channel without Mumble software: the new default-off `gawk-mumble-bridge` gives each gawk user their own Mumble connection (`Alice [web]`) through a first-party Mumble client, passes Opus through untouched over WebTransport with the browser mixing, and shows native Mumble users in the room; static rooms map to existing channels, `?voice=1` dynamic rooms get temporary ones; the relay's home pod mints single-use tickets and stays the authority over the observer and session links. Measured: 10 ms Opus frames work in Chromium, Firefox and WebKit, ~22–26 ms of browser pipeline; one bridge pod delivers everything to 25 users in one channel; an e2e with real murmur covers both directions, Mumble moderation, a pod drain, a temporary channel and a gawk ban ([docs/80](docs/80-mumble-bridge.md) §12) |
| R80 | [RNNoise noise suppression for room voice](#r80--rnnoise-noise-suppression-for-room-voice) | 🔧 **implemented 2026-10-27** (NS1–NS4, after the NS0 measurement spike and owner decisions OD1–OD5 the same day); open: NS5's owner pass on five platforms with real microphones — RNNoise 0.2, built from source to a committed, CI-verified wasm, denoises web voice in the capture AudioWorklet on every browser, on by default; its speech probability with a level floor drives the talk gate (default on 0.90, floor −50 dBFS); an Audio section switches RNNoise · Browser · Off and the threshold mid-call with Hear yourself. Measured: +20 ms, ~0.3 ms CPU per 10 ms frame; with nobody talking, a keyboard ends 10 dB below its input where Chromium as opened today (auto gain on) sends it 11–13 dB louder; NS4 replaced the designed linear 44.1→48 kHz resampler with a windowed sinc after measuring it send a third more keyboard ([docs/81](docs/81-noise-suppression.md) §12) |
| R81 | [Room voice UX and a learned talk gate](#r81--room-voice-ux-and-a-learned-talk-gate) | 🔧 **implemented 2026-10-28** (VX0–VX3, owner decisions OD1–OD5 the same day); open: VX4, the owner's pass with real microphones — voice gets its own panel (a header Voice button with the count, a flyout that pins beside the stage, People and Voice as tabs on a phone), an invite chip or a one-time hint so new users find it, a first-join talk-mode card, a Microphone popover on the dock, and per-person volume to 200 % behind a limiter; RNNoise's gate floor follows the speaker's learned level, auto gain is off under RNNoise with our own gain after the gate. Measured first: Chromium's auto gain lifts a hum in a pause to the speaker's own level, so no floor worked with it on; with it off, a person humming 15 dB below the speaker went from 91 % sent to 40 %, a background voice from 90 % to 20 % ([docs/82](docs/82-voice-ux-and-learned-gate.md) §12) |
| R82 | [Ask in English in the telemetry SQL console](#r82--ask-in-english-in-the-telemetry-sql-console) | 🔧 **implemented 2026-11-05** (NQ1–NQ4, after the NQ0 spike, NQ0b's NaN fix and owner decisions OD1–OD5 on 2026-11-01/02); open: NQ5, the owner pass on the reference deployment and an Ollama on a GPU — an optional question box above `#/sql`: a model drafts DuckDB SQL from English, checks it with `EXPLAIN` in a shadow catalogue of empty tables built from the learned schema, and puts it in the editor with one line on how it read the question; the operator runs it. The model never sees a row. Anthropic (official SDK) or any OpenAI-compatible server (Ollama, llama.cpp, vLLM), server-side on the read listener, default off. Measured: with a curated glossary, Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5 each drafted 19 of 20 questions right (the owner's four included) at about $0.028, $0.013 and $0.001 a question; without it, Sonnet got 14, every miss from not knowing what the values mean; a 7B local model on CPU gave no answer to the full prompt in 30 min and 3 of 5 right on a slim one; the spike also found that a NaN or ±Inf result killed the SQL worker (fixed in NQ0b) ([docs/84](docs/84-telemetry-ask-in-english.md) §12) |
| R83 | [Fit: a room layout that follows the streams' shapes](#r83--fit-a-room-layout-that-follows-the-streams-shapes) | 🔧 **implemented 2026-11-10** (FL1–FL3 web, FL5 iOS; owner decisions OD1: a choice, not a replacement, and OD2: iOS too), open: FL4, the owner pass — a fourth room layout mode, **Fit**, beside Grid: tiles take each stream's decoded aspect ratio and are arranged in order-preserving rows or columns, scored by Σ ln(tile area), so two 32:9 broadcasters stack on a 16:9 viewer instead of sitting side by side. Prototype: 25 % → 100 % of a 1080p stage is video for that case; over ten mixes at four stage sizes, more of the screen is video in 32 of 40 and the same in the rest, and Grid's own geometry is a candidate, so Fit never scores below it. The web app and the iOS app's room player (one algorithm, ported to Swift and pinned to the same table): no wire, relay or Rust-core change ([docs/87](docs/87-room-fit-layout.md)) |
| R84 | [Browser Reliable uplink](#r84--browser-reliable-uplink) | 🔧 **designed 2026-11-10** from a lab pass on Chrome's own QUIC stack (Chrome for Testing 151 and 158, the shipping viewer replayed at four presentation phases); **owner decisions taken 2026-11-10** (OD1 = K3, "get rid of the extra round trip"); **Reliable the browser's default since 2026-11-11** (OD2, owner, ahead of BR0 and BR5: the field data reviewed after a few weeks); the owner chose to build before BR0, which now gates the default, not the code; **BR1–BR4 built** (relay and wire, the browser's carrier lane and its Delivery setting, Chromium only, and the lab and e2e on the shipping code: Reliable costs nothing on a clean path at 10–100 ms on Chrome 151, 157 and 158) — the browser broadcaster gets docs/75's per-GOP carrier on RU1's relay ingest, so its *Smoother* and *Most stable* viewers stop freezing on uplink bursts and outages (99.0–100 % shown at 10 ms where today's datagrams give 71.6–80.1 %); Chrome 151–158 expose no stream priority, so docs/75's keyframe gate cost a round trip per GOP (83 against 67 ms on screen at 40 ms, 167 against 100 ms at 100 ms), and putting the keyframe at the head of the GOP's own stream removes it (67 and 100 ms) at the price of one stream type and one capability bit on the relay; that stream follows RU9's keyframe rules, because docs/75's 150 ms reset left 136 of 199 keyframes unacknowledged where Chrome's Cubic collapses; docs/75's intermittent *Smoother* dip behind the gate is the lab replay locking onto a bad presentation phase, not the uplink ([docs/88](docs/88-browser-reliable-uplink.md)) |
| R85 | [A Mumble roster without a visible bot](#r85--a-mumble-roster-without-a-visible-bot) | 🔶 **MI1–MI4 implemented 2026-11-15**, MI5 (the owner pass on the reference deployment) open; **designed 2026-11-15** from the MI0 spike on real murmur 1.5.939 and 1.6.870, **redesigned around Ice callbacks the same day** after the reference murmur moved to 1.6.1001 (MI0b), **owner decisions OD1–OD7 taken 2026-11-15** (Ice, the first voice user creates the temporary channel, read-write allowed, the visible observer as the fallback without Ice, both modes tested, no bot on an Ice outage, callbacks rather than polling), R79's `gawkBridgeBot` observer leaves Mumble: each bridge pod registers an Ice `ServerCallback` with murmur through a minimal first-party Ice client and endpoint, keeps a mirror of the server's users and channels from the events, and re-registers and re-reads it every 30 s; a dynamic room's temporary channel is created by its first gawk voice user; without Ice the visible observer stays; no relay, wire or app change. Measured: callbacks arrive in 0.22 ms, faster than a Mumble client sees the same change; **murmur 1.6.870 segfaults when the newest callback is dead** (fixed upstream in 1.6.1001, so the bridge never registers on 1.6.870); murmur drops a registration after one refused delivery without telling the client; **an endpoint that blackholes freezes murmur's whole event loop** for about twice its timeout, 4.5 min with no timeout, so the bridge registers a 100 ms timeout (0.22 s freeze) and removes its registration on every clean exit; 1.6 numbers its default server 0, 1.5 numbers it 1; two first joins racing for one temporary channel end up in one channel; found while implementing, murmur's login channel tree leaves `temporary` out, so the temporary-channel cap counts in the Ice mirror ([docs/89](docs/89-mumble-ice-roster.md)) |
| R86 | [Choose which streams to watch in a room](#r86--choose-which-streams-to-watch-in-a-room) | 🔧 **implemented 2026-11-19** (VS1–VS3; owner decision OD1 the same day: of five designs mocked on a design canvas, visibility as its own control), open: VS4, the owner pass — the room footer's segment keeps the layouts (Grid · Fit · Focus) and a new pill beside it says what is shown: **All streams**, **Choose** (a checkbox per stream) or **None**, the old Hide videos (a broadcaster's Preview only). An unticked stream has no tile and no media session, new streams arrive shown, numbers keep the room's order, `Shift`+`1`–`4` hide or show a stream, and the choice is remembered per room on the device; a stored `hidden` mode loads as None. Verified on a real relay by the e2e rooms pass: one stream hidden reads 0 subscribers on `/statusz` while the other keeps its own. Web app only: no relay, wire or iOS change ([docs/90](docs/90-room-stream-visibility.md)) |
| R87 | [Striped deep-buffer delivery](#r87--striped-deep-buffer-delivery) | 🔧 **implemented 2026-11-20** (SG1–SG4; owner decision OD1 the same day: build ahead of SG0's field half), open: SG0's field run and SG5, the owner pass on the owner's mobile path — a *Most stable* viewer whose one connection can't carry the stream now spreads whole GOPs over the primary and up to three R30 legs: GOP *k* goes to connection `fmix32(keyframe frameID) mod N`, each connection runs its own ring cursor, the client reorders GOPs against the playout deadline, and Auto engages only on measured undersupply and keeps a wider step only if it raised goodput 20 %. Measured first (SG0, lab): at 40 ms one deep-buffer connection gets 8.4 Mbit/s at 0.5 % random loss and 6.0 at 1 % against a 10.7 Mbit/s 1080p60 stream, every added connection adds its own share, Firefox matches quic-go's client, and a full link instead stays flat while its RTT climbs 4–5×; the field case's two concurrent connections each held 5.05 Mbit/s through the owner's VPN. Also: per-connection RTT and loss on `/statusz`, a latent DVR pacer wedge on keyframes larger than its burst, and `resilient-undersupply`, which fired on every deep-buffer viewer, fixed beside a new `per-connection-ceiling` rule ([docs/91](docs/91-striped-dvr.md)) |
| R88 | [Real client addresses for bridged Mumble users](#r88--real-client-addresses-for-bridged-mumble-users) | 🔧 **implemented 2026-11-26** (PX1–PX5; designed the same day from the PX0 spike on real murmur 1.6.1001, owner decisions OD1–OD9 2026-11-25/26), the reference deployment's rollout a separate task (OD7) — murmur sees every bridged web user at its bridge pod's address, so a Mumble ban of one web user bans everyone on that pod and autoban counts a pod as one client. A new default-off `gawk-mmproxy` (eighth Go module, image only, no chart) runs in murmur's pod: the bridge sends it a standard PROXY v2 header with the browser's address, and it dials murmur over loopback from that address (`IP_TRANSPARENT` with only `CAP_NET_RAW`; the loopback policy routes from an init container with `CAP_NET_ADMIN`). Trust is a NetworkPolicy, and the bridge fails closed with 4016. Measured: murmur logs, bans and autobans the spoofed address; a native client on the same address works beside it, UDP included; IPv6 and a murmur restart work; about 0.06 ms added; murmur rejects a banned address with a TCP reset, so the proxy passes resets on and closes with a FIN when murmur is down, or the two would look alike ([docs/92](docs/92-mumble-real-client-addresses.md)) |
| R89 | [Cameras in a room](#r89--cameras-in-a-room) | 🔧 designed 2026-11-27 (owner decisions OD1–OD22, on a design canvas; revised 2026-11-29: cameras are chosen per room at creation), CM1 to CM8 merged (#875) and deployed on the reference deployment 2026-11-30 (CM7 without its calibration on faces; CM8's e2e steps pass on one relay and on a two-pod kind cluster, and its first run found four defects, fixed: docs/93 §11.2); the post-build review's findings fixed on the branch, in the relay, the app and the sampler; **CM0 ran 2026-11-29 on the build host**, headless Chromium only (click → first face, the camera's encode settings and its encode → draw path, two encoders in one tab, WebTransport sessions per page, the receive cost of up to four faces): nothing it measured contradicts D5, D8 or D10, and lip sync against voice, phones, Firefox and Safari, picture quality, a mobile network, eight faces and echo are not measured (docs/93 §11.0); CM10 (faces sized to the screen, dragged freely without piling up, never faded) after the owner's first look; CM9, the owner pass, is next ([docs/93](docs/93-room-cameras.md)) |
| R90 | [Room voice playout that conceals](#r90--room-voice-playout-that-conceals) | 🔧 **implemented 2026-11-28** (VO0–VO4; owner decision OD1 the same day), open: VO5, the owner's pass by ear — one speaker whose packets arrive in clumps (40–90 ms late, peaks of 160, no loss) broke up in the browser and not in the Mumble app. Voice now plays through an AudioWorklet that buffers Opus packets per speaker, decodes each with libopus (a second wasm built from pinned source, `gawk-app/opus/`) when its turn comes, conceals late and lost packets with Opus PLC, learns each speaker's recurring lateness and takes delay back out a pitch period at a time. The WebCodecs path stays as the fallback, with more headroom, pauses kept and declicked dropouts. Measured on the captured timings: 4 cuts in 99 s become none, with 4 concealments of 10–40 ms at about the same delay ([docs/94](docs/94-voice-playout.md)) |
| R91 | [Calls: a room with cameras is a call](#r91--calls-a-room-with-cameras-is-a-call) | 🔧 **designed 2026-12-06** with the owner on a design canvas (owner decisions OD1–OD13, 2026-12-05/06); **CL0 ran 2026-12-06** on real murmur 1.5.939 and 1.6.1001: a tokenless Mumble client can enter and listen to a fresh temporary channel, the channel's creator holds Write on it and can lock it, and someone who got in or started listening first keeps hearing until the channel is removed. **CL1 to CL8 built 2026-12-06** and checked in headless Chromium against a real relay, bridge and murmur 1.6.1001, **CL9 (the lobby), CL11 and CL12 the same day**; open: CL10 (the e2e script and the revision notes in docs/44 and docs/93) and the owner's pass; **CL16 2026-12-07**: the stream room's create sheet drops its cameras checkbox (OD20, D18), so a dynamic room gets cameras only as a call — a "Start a call →" link on the start page mints a room with cameras and voice and no broadcast (`-room-calls`, default off), joining it joins voice listening and the browser asks for the microphone only at Unmute, the other people's faces fill the stage edge to edge with you as a circle in the corner, nothing resizes when someone speaks, the call bar gains Leave and a Share screen split, and the bridge locks a call's Mumble channel and reads the lock back before the app says only the call can hear you ([docs/95](docs/95-calls.md)) |
| R92 | [Room chat](#r92--room-chat) | 🔧 designed 2026-12-06, not started (CH0–CH8; owner decisions OD-A to OD-G open, each with a recommendation) — plain text to everyone in a room, in the People panel's reserved chat slot: one room command and two out-of-sequence room events in the range R42 reserved (0x40, 0x41), behind a relay switch (`-room-chat`, default off) and sent only to clients that ask for the capability, so released web bundles and the native apps see nothing. Messages live in the home pod's memory only, with a short bounded history for late joiners that is dropped when the room empties; per-person and per-room rate limits; a participant that falls behind loses chat, not its place in the room. Not end-to-end encrypted, and no message text in logs, events, webhooks, `/statusz` or telemetry. Not bridged to Mumble text. CH0 measures the fan-out on a real relay before the limits are fixed ([docs/96](docs/96-room-chat.md)) |
| R93 | [Calls in telemetry, asked first](#r93--calls-in-telemetry-asked-first) | 🔧 **designed and built 2026-12-07** (CT1–CT5; owner decisions OD1–OD5 recommended and built as recommended, open for the owner's pass), open: CT6's e2e step and the owner's pass — calls reported nothing: the relay already sent camera and face sessions a telemetry hello and the app dropped it, voice has no telemetry, and the week before held 217 viewer and 31 broadcaster sessions and no camera, face or voice one. Now a call asks first: the lobby and a new start card at `#/call` carry a quiet, ticked-by-default, remembered "Send anonymous diagnostics" box, and unticking it means no telemetry request from the page while in the call, stream tiles included; rooms without cameras keep always-on collection. Ticked, the camera and each face report (`media: camera`) and each participant gets a call session of its own (new role `participant`, keyed by the room key, its hello a new out-of-sequence room event 0x70) carrying voice concealment, stalls and delay from the voice playout. gawk-telemetry lists calls (`#/calls`, `/v1/history/calls`, MCP `list_calls`), shows a call by participant, and diagnoses voice concealment, camera codec swaps and slow faces ([docs/97](docs/97-call-telemetry.md)) |
| R94 | [The iOS app joins the call](#r94--the-ios-app-joins-the-call) | 🔧 **implemented 2026-12-06** (IV1–IV8, and IV10–IV14 for R91's call; owner decisions OD1–OD4 the same day: parity with the web's call, Liquid Glass first, R91 in the same milestone), open: IV9, the owner's device pass — the room player shows who is in voice and everyone's camera, talks and listens through the room's bridge, turns your camera on and off and switches it; a room with cameras is a call as on the web: a lobby before joining, voice joined listening with Unmute, the others edge to edge and you in the corner, Share screen and Leave in the bar, an after-call screen, and Start a call on the Watch tab ([docs/98](docs/98-ios-calls.md)) |
| R95 | [`gawk-rust-core`: one home for the shared Rust](#r95--gawk-rust-core-one-home-for-the-shared-rust) | 🔧 **implemented 2026-12-07** (CX0–CX4; owner decisions in docs/99 §2), CX0 found release-please can't attribute a second path, so a `core-coupling` workflow enforces the release coupling (docs/99 §12). every Rust crate more than one app uses moves into a new top-level Cargo workspace: `wire`, `engine`, `capture`, `encode`, `audio` and the vendored `wtransport`/`quinn-proto` from `gawk-broadcast-desktop`, and the viewer core and the platform-neutral half of the iOS core (`gawk-client`) from `gawk-ios`. A move with no behaviour or wire change, gated on test parity (every test and lint that ran on a moved crate runs after it), a new `rust-core.yml`, one pinned toolchain, and a CI check that a core change can't merge with a releasing title unless each app it reaches releases too. Ahead of the Android app, R96 ([docs/99](docs/99-android-app.md)) |
| R96 | [Android app: native broadcaster and viewer](#r96--android-app-native-broadcaster-and-viewer) | 🔧 **phase E implemented 2026-12-12** (AN1–AN7; designed 2026-12-07, owner decisions OD1–OD16 the same day), checked on an API 34 emulator against a local relay: the synthetic broadcast through MediaCodec to the relay, rotations, a relay restart back on the same code (G6's CI half), End broadcast, the native player and room player decoding it, and the decode fixtures (H.264, VP8, VP9) through MediaCodec (G7's emulator half); open: AN1's release key (OD16), AN7's `gawk://android` origin on the reference deployment, and phase D (AN0, the device criteria, AN8), which waits for an acceptance device — a new `gawk-android` module, Jetpack Compose over the shared Rust core through UniFFI. Broadcasts the whole display through MediaProjection into a persistent encoder Surface, H.264 hardware encode through NDK `AMediaCodec` in Rust (`encode/mediacodec.rs`), and app audio through playback capture. A native viewer decodes H.264, VP9 and VP8 with MediaCodec (no libvpx) and presents against `CLOCK_MONOTONIC` with audio scheduled to AAudio's timestamps, with PiP and background audio. Rooms, the server picker and opt-in telemetry as on iOS; the broadcaster's run loop and the room records moved to `gawk-client` and are shared with iOS. Sideloaded APKs ([docs/99](docs/99-android-app.md)) |
| R97 | [Ask to join a call](#r97--ask-to-join-a-call) | 🔧 implemented 2026-12-08 (AJ0–AJ12; AJ13 owner pass and AJ14 real-machine audio measurement left; static rooms with cameras included) — an optional setting on a call: with it on, the link gets you to the lobby, you ask with a name, everyone in the call sees who is asking and the first Let in puts you in, listening. A knock is its own session on its own route (`/room/{code}/knock`), never a participant; a join without a pass or the creator token is refused before the upgrade; being let in gives a stateless pass that survives reloads, drains and re-homing; the creator can switch it mid-call and remove someone. New room events and commands in a new admission range (0x80), a peek flag set only when asked, close codes 4021 and 4022; an older relay that ignores the setting makes the app say the call is open ([docs/100](docs/100-ask-to-join.md)) |
| R98 | [Your microphone and camera in the lobby](#r98--your-microphone-and-camera-in-the-lobby) | 🔧 implemented 2026-12-09 (LP1–LP4; owner decisions OD1–OD3 the same day), open: LP5, the owner's pass — the call lobby and the start card get a microphone and a camera toggle on the preview, with a device picker, your camera's picture and the microphone's level. The browser is asked only from a tap; what was on in the last call comes back by itself where the browser already allows it. What is on at Join is on in the call (unmuted, camera started behind the terms), and the picked microphone becomes every room's microphone (`gawk:mic-device`). Revises docs/95 CL9 ([docs/101](docs/101-lobby-devices.md)) |
| R99 | [An OBS stream in a room](#r99--an-obs-stream-in-a-room) | 🔧 implemented 2026-12-11 (OB1–OB6; owner decisions OD1–OD3 2026-12-09 and 2026-12-11), open: OB7, the owner's pass with a real OBS — Share from OBS in a call's Share arrow, and "…or from OBS" in other rooms: the room view attaches this browser's OBS key's broadcast as the person, every time the gateway reads live, so OBS's Stop and Start need no click; the OBS page gets Show it in a room (Join, or Create a new room, minted from the OBS broadcast once it is live). Closes docs/83 §12.4's missing Room row. Web app only: no relay, wire or gateway change ([docs/102](docs/102-obs-in-rooms.md)) |
| R100 | [Report, block and contact in the apps](#r100--report-block-and-contact-in-the-apps) | 🔧 designed 2026-12-23 with the owner (OD1–OD28); **RB0–RB9 implemented 2026-12-24** — relay, `gawk-admin`, web and the native core tested, with browser, compose and kind e2e lanes; the iOS and Android app code first builds in CI; open: RB10 (owner pass and App Review) and BUGS.md's recreated-static-room epoch — what App Review guideline 1.2 asks of the iOS app, on iOS, Android and the web: Report a stream or a person (a category and an optional note) over the room or `/subscribe` session already open, behind a relay switch (`-reports`) advertised as a new `RelayIdentity` notice bit, hidden where the server doesn't advertise it; the relay rate-limits and queues reports, `gawk-admin` pulls them into incidents that page (`report.received`) and re-page hourly, with Remove and Remove and ban for a person in a room. Block is on the device and covers the IDs seen. A compiled-in contact, community rules agreed before the first watch or broadcast in the native apps, a relay-advertised terms URL (`-terms-url`), and the zero-tolerance clause in the web's bundled terms. No event carries an IP or the reporter ([docs/103](docs/103-report-and-block.md)) |
| R101 | [A privacy policy](#r101--a-privacy-policy) | 🔧 designed 2026-12-23, not started (PY1–PY9; owner decisions OD1–OD18 2026-12-22 and 2026-12-23) — one privacy policy for every client, bundled in `gawk-app` at `#/privacy` and overridden like the terms (`privacyUrl`/`privacyHtml`). Written from data handling checked in the code and on the reference deployment: nicknames 72 h, relay-log IPs 30 days, IP bans kept indefinitely, diagnostics 30 days raw with summaries kept, no media stored. The relay names its operator's policy (`-privacy-url`, appended to `RelayIdentity` after R100's `termsUrl`), so the native apps link to the selected server's. States R100's report retention. Links in Settings and in the diagnostics setting on iOS, Android, desktop and web (Android gains its missing terms link). App Store labels and `PrivacyInfo.xcprivacy` (User ID, Performance Data, Other Diagnostic Data) held to one table. Terms §7 shrinks to point at it ([docs/104](docs/104-privacy-policy.md)) |
| R102 | [Share part of a screen](#r102--share-part-of-a-screen) | 🔧 designed 2026-12-23, not started (PA0–PA7; questions OD1–OD6 open for the owner, each with a recommendation) — draw a rectangle and share only that, on the web and in the Windows, macOS and Linux broadcasters. A crop before the encoder, so the relay, the wire and viewers don't change, and before scaling, so half an ultrawide arrives twice as large at the same quality setting. Nothing outside the area is ever encoded: the stream holds its last picture while the area is edited or when the display changes, and never falls back to the whole screen ([docs/105](docs/105-part-of-a-screen.md)) |
| R103 | [Broadcasts by room](#r103--broadcasts-by-room) | 🔧 BG1–BG5 implemented 2026-12-30; BG6, the owner's pass, is open — the portal's Broadcasts page groups streams by room and shows who is in each, with a "Just now" line of recent starts and joins that says when events may be missing, and the Rooms page refreshes itself. The relay scan stays the source of truth; the in-memory live view R50 kept for a live page is deleted. `gawk-admin` only ([docs/106](docs/106-broadcasts-by-room.md)) |

---

## R1 — Multi-broadcaster support

**Goal**: multiple simultaneous, independent 1-to-many sessions. Many
broadcasters can each stream to their own audience at the same time. Starting a broadcast
mints a short, shareable **broadcast ID**; the broadcaster's UI shows the ID
and a direct join link (`#/view/<id>`), and viewers join by pasting the code
or clicking the link.

**Why first**: this reshapes the hub, the routes, and the URL scheme that
everything else builds on. Hardening limits (R2) are per-broadcast,
`/statusz` becomes per-broadcast, and the production UI (R6) is designed
around the join-by-code flow. Doing R1 later means reworking all of them.

**Scope sketch**:

- The hub (`gawk-server/internal/hub`) becomes a registry of independent
  broadcast sessions keyed by broadcast ID. Everything that is currently
  singleton state — publisher slot, subscriber set, cached decoder config,
  cached last keyframe — becomes per-broadcast. The existing semantics carry
  over unchanged *within* a broadcast: new-publisher-session invalidates that
  broadcast's caches, caches persist while its broadcaster is merely away,
  slow subscribers get drops not blocking.
- **Broadcast IDs are ephemeral and per-session**: a new code is minted each
  time a broadcast starts and dies when the broadcast ends. Short enough to
  read out loud (~6 characters), from an unambiguous alphabet (no `0/O`,
  `1/l/I`). With ~5 concurrent broadcasts the space is nowhere near
  exhaustion; unguessability is what matters (see R2 access-control note).
- Routes grow an ID dimension: publish targets a specific broadcast,
  subscribe requires one. `409 publisher exists` becomes per-broadcast.
- Frontend: broadcast page surfaces the ID + copyable join link; view page
  accepts an ID from the URL hash or a text field. `ViewerSession`
  reconnect logic re-joins the same broadcast ID.

**Key design questions** (for the design doc):

- **How the ID reaches the broadcaster at session setup.** The WebTransport
  JS API exposes no response headers or body on the CONNECT, so the server
  can't mint the ID in the CONNECT response. Two candidate shapes:
  client-mints the ID and publishes to `/publish/<id>` (server rejects
  collisions — fine, they're ~impossible), or a tiny HTTPS
  `POST /broadcasts` mint endpoint called before CONNECT. Client-minted is
  simpler; the mint endpoint gives the server control (and a natural place
  for the R2 broadcast secret). Decide in the design doc.
- **Broadcast lifecycle when the publisher drops.** Today "broadcaster away,
  caches persist" is the desired behavior for a relay restartable
  broadcaster. Per-broadcast, an abandoned session must eventually be
  garbage-collected (timeout after publisher disconnect with no return) or
  the registry leaks. Viewers of a GC'd broadcast need a terminal state, not
  infinite reconnect.
- What `/statusz` looks like with N broadcasts (see R2).

**Non-goals**: persistent per-broadcaster channels ("juho's channel" with a
stable bookmarkable ID surviving restarts) — deliberately deferred; it needs
an identity/persistence story the ephemeral design avoids. Noted as a
possible follow-up, not part of R1.

**Status**: Implemented and fully verified (2026-07-12) — see [`docs/06-multi-broadcaster.md`](docs/06-multi-broadcaster.md) progress table.

## R2 — Hardening

**Goal**: the relay enforces explicit limits and a minimal trust model
instead of relying on obscurity and good behavior, so a bug, a rogue client,
or an accidentally-shared URL can't take a deployment down.

**Why here**: limits are naturally per-broadcast and per-server, so this
lands right after R1 defines what a broadcast is. It's also a prerequisite
for being comfortable leaving the service running unattended.

**Scope sketch**:

- **Configurable limits**: max concurrent broadcasts (default ~5), max
  viewers per broadcast (default 15, extending today's global 429 semantics),
  connection-attempt rate limiting. All via flags + Helm values, matching the
  existing pattern in `gawk-server/internal/config`.
- **Access control — shared secret to broadcast**: publishing requires a
  pre-shared key configured server-side (Helm value / secret) and entered
  once in the broadcaster UI. Viewing stays gated only by knowing the
  unguessable broadcast ID — acceptable for a ~15-friend audience, and
  losing a viewer secret ceremony keeps join friction near zero.
- **Resource bounds**: cap memory held per broadcast for the cached keyframe
  + decoder config (a hostile or buggy publisher shouldn't be able to grow
  them unboundedly), and bound total registry size via the broadcast limit.
- **Defensive parsing**: strict validation limits on datagram headers
  (chunk counts, lengths, config sizes) — malformed input drops the datagram
  or the session, never panics or allocates unboundedly.
- **Observability**: `/statusz` reports per-broadcast stats (viewer counts,
  drop rates, cache state) plus server-wide totals, so limit tuning is
  data-driven.
- **Bandwidth limits**: configurable cap on bandwidth consumed by the relay
  server instance, ensuring server admin can stay within agreed bandwidth
  consumption. What to do when limit is reached is left to the design
  document.

**Key design questions**: where the broadcast secret is presented (CONNECT
header vs. the R1 mint endpoint — these two designs should be decided
together); whether rate limiting lives in the relay or is better done at the
homelab edge; what, if anything, needs to change in the Helm charts' defaults
for a "safe by default" install.

**Non-goals**: real user accounts, tokens, or a login flow — out of scope for
a self-hosted deployment. DDoS-grade protection — this targets self-hosted
operators behind their own edge, not an open public platform.

**Status**: done.

## R3 — Broadcaster resolution & framerate picker

**Goal**: the broadcaster chooses what they send. Resolution: **native /
1080p / 720p / 480p**. Framerate: **native / 60 / 30 / 5 fps**. Native
remains the default; the lower rungs trade fidelity for encode headroom and
bandwidth (5 fps is the "screen-sharing a menu, saving my uplink" mode).

**Why here**: independent of R1/R2 (it's broadcaster-side media pipeline
work) but a hard prerequisite for R4, which automates stepping down the same
ladder. Building the picker first means R4 only adds the *decision*, not the
machinery.

**Scope sketch**:

- **Scaling happens broadcaster-side, before encode.** WebCodecs
  `VideoEncoder` does not scale — a scaling stage goes into
  `gawk-app/src/media/` between capture and encoder, likely
  `VideoFrame → OffscreenCanvas (or createImageBitmap resize) → new
  VideoFrame`. Requesting a lower capture resolution from `getDisplayMedia`
  instead is *not* the plan: we keep capture at native and scale ourselves,
  so the ladder can change mid-stream (R4) without renegotiating capture.
- **Framerate limiting = timestamp-based frame dropping before encode** —
  skip frames until the inter-frame interval matches the target. No capture
  renegotiation here either.
- Selected resolution means "cap the longer dimension at the rung's 16:9
  width equivalent (1080p → 1920), preserve aspect ratio" — ultrawide
  3440×1440 at 1080p becomes 1920×804, not a 16:9 squeeze. Capping the
  longer dimension (not the shorter) keeps total pixel count bounded even
  for pathological aspect ratios like 25000×1080.
- Encoder reconfiguration on ladder change (new config → new keyframe →
  viewers' decoders reconfigure via the existing DecoderConfig re-emit path —
  this flow already exists for late joiners and should be verified for
  mid-stream config changes).
- UI: picker on the broadcast page, disabled/locked once R6 decides where
  settings live.

**Key design questions**: cheapest scaling path that stays off the main
thread (OffscreenCanvas in the existing worker vs. main-thread canvas);
whether 480p at 60 fps is worth allowing or the matrix should be constrained;
how a mid-stream resolution change interacts with the relay's cached
keyframe (stale-resolution keyframe priming a new viewer for one GOP).

**Constraints to respect**: the project rule from `docs/01` is doubly
important here — derive all dimensions from the actual `VideoFrame` in hand,
never `getSettings()`; and keep H.264's even-dimension requirement when
computing scaled sizes.

**Status**: done — implemented and manually verified 2026-07-13 (chunks
H1–H4) — see
[`docs/08-resolution-framerate-picker.md`](docs/08-resolution-framerate-picker.md).

## R4 — Automatic resolution fallback

**Goal**: if the broadcaster's machine can't sustain encoding at the current
resolution, step down the R3 ladder automatically instead of stuttering or
dying — and step back up when the machine recovers. The broadcaster left the
default ("auto") on a laptop that can't do native — the stream should
degrade to 720p on its own, with a visible indication, rather than requiring
the broadcaster to diagnose encoder backpressure themselves.

**Why here**: pure delta on top of R3 — the ladder, the scaling stage, and
mid-stream reconfiguration all exist; R4 adds detection and the decision
loop.

**Scope sketch**:

- **Detection**: sustained `VideoEncoder.encodeQueueSize` growth, encode
  errors, or output falling persistently behind the target framerate. Needs
  hysteresis — a one-off spike (scene change, background task) must not
  trigger a downgrade.
- **Action**: step down one rung (resolution first; possibly framerate as a
  later rung), reconfigure via the R3 machinery, notify the UI ("streaming
  at 720p — encoder can't keep up at 1080p").
- Auto-stepping exists only in a new **"auto" resolution selection** (the
  default). An *explicit* rung is honored unconditionally — no stepping in
  either direction; frame drops are preferred over going against the
  broadcaster's stated choice (a passive "encoder can't keep up" warning is
  the only feedback there).

**Key design questions**: whether to ever step back **up** automatically
(risk: oscillation; a conservative option is "step down automatically,
step up manually" for v1 — decide in the design doc); exact
detection thresholds and window sizes (needs empirical tuning on the real
gaming PC); whether bitrate reduction should be a rung on the ladder before
resolution drops.

**Non-goals**: per-viewer adaptation (simulcast/SVC-style "each viewer gets
what their downlink supports") — that's a different architecture (the relay
is a byte forwarder by design) and explicitly out of scope.

**Status**: done — implemented + released 2026-07-13, manually verified
2026-07-14 (chunks I1–I3 + automated
gates) — see [`docs/09-automatic-fallback.md`](docs/09-automatic-fallback.md).
The design resolved the open questions above: detection is the encode-queue
rejection ratio with a sliding window + cooldown; stepping is
resolution-only, lives behind a new "auto" selection (the default), and goes
**both down and up** there — step-up probes carry exponential backoff so
steady overload can't pump quality; explicit rungs are never stepped;
bitrate is not a fallback rung. Zero relay-server, wire-format, and viewer
changes. **Real-hardware caveat**: the auto step-down could not be induced on
the gaming PC's hardware encode path — hardware encoders don't surface
backpressure via `encodeQueueSize`, so the rejection signal under-fires
there; observed perf limits were source-side (4K capture), a correct no-op.
Software-path verification + threshold tuning completed 2026-07-14 (see the
doc's "Manual verification findings"); a hardware-strain signal remains a
possible deferred follow-up.

## R5 — Viewer live-edge enhancements

**Goal**: viewers never fall behind live. **Playing the latest frames is
strictly more important than playing every frame** — this has been the
project's transport philosophy from day one (datagrams, drops over stalls);
R5 extends it through the viewer's decode/render pipeline, which today can
still accumulate latency under load.

**Why here**: benefits from R3/R4 first reducing pathological input (a
struggling encoder produces exactly the bursty, gappy stream that stresses
the viewer), and the design doc should measure before building — some of
this may already be adequate.

**Scope sketch**:

- **Latest-frame-first rendering**: if multiple decoded frames are pending,
  render the newest and drop the rest — never queue decoded frames for
  smooth-but-late playback.
- **Backlog discard + skip-ahead**: if reassembled-but-undecoded frames pile
  up (slow decode, tab throttling, network burst after a stall), discard the
  backlog. Because inter-frames can't decode without their predecessors,
  skipping means jumping to the **next keyframe** — drop everything until
  one arrives, then resume. (The viewer already does this for the *lost-frame*
  case — freeze-on-gap, CLAUDE.md build-order item 11: a non-contiguous delta
  waits for the next keyframe rather than decoding corruption. R5 generalizes
  the same drop-to-keyframe move to the *backlog/slow-decode* case.)
- **Live-edge measurement**: expose glass-to-glass / capture-to-render delta
  in stats (the wire format already carries capture timestamps) so "are we
  at live?" is observable, not vibes. Feeds the R6 debug overlay.
- Recovery-time bound: after any stall (reconnect, tab unfocus), time back
  to live is bounded by the keyframe interval (currently a 500 ms time-based
  GOP, `keyframeIntervalMs`) — evaluate whether that interval is right once
  skip-ahead exists.

**Key design questions**: whether a **viewer→server keyframe-request signal**
is worth adding so a behind viewer doesn't wait up to a full GOP for the next
keyframe. Today the data flow is strictly one-way (broadcaster → relay →
viewers) and the relay deliberately doesn't talk back to the broadcaster;
a request channel is a real protocol addition (new wire message, relay
aggregation/debouncing so 15 viewers can't spam the encoder). May be
overkill given the existing cached-keyframe priming — the design doc should
start with measurements.

**Status**: done — re-scoped + designed 2026-07-14, **Q1–Q3 implemented the
same day**, **Q4 measurement pass + manual verify passed 2026-07-15** (live
sessions; all knobs kept — `keyframeIntervalMs` 500, `KEYFRAME_WAIT_MS`
1000, `PLAYOUT_OFFSET_MS` 150. Measured glass-to-glass: ~50 ms with
hardware encode+decode — well under the 500 ms target — up to ~2500 ms when
software codec paths are involved; latency is dominated by codec path
placement, reinforcing R7) — see
[`docs/15-viewer-live-edge.md`](docs/15-viewer-live-edge.md).
All automated gates green; implementation notes (18/10-byte
messages, decoder-output measurement point, cached-keyframe-style mapping
lifecycle) are in the doc. The audit there found most of the sketch above already landed
elsewhere: latest-frame-first rendering became R10 P1
(`CoalescingRenderSink`), and backlog discard + skip-ahead became the R8 S5
reorder buffer's drop-to-keyframe resync. The **keyframe-request
back-channel is rejected for good** (500 ms GOP, reliable keyframe streams,
and the R10 finding that keyframe *delivery* — not cadence — is the
bottleneck; a request signal makes the congested case worse). What remains,
designed as chunks Q1–Q4: a zero-protocol-change **live-edge drift** metric
(windowed-min baseline over the capture timestamps, which `capture.ts`
already stamps on the broadcaster's `performance.now()` clock), **absolute
glass-to-glass latency** via new `TimeSync` (0x05) / `ClockMapping` (0x06)
wire messages using the relay's monotonic clock as the common reference, an
**opt-in smoothed-playout mode** (reorder-release pacing,
`PLAYOUT_OFFSET_MS = 150`, default off, visibly costed — resolving the
trade R8 Decision 7 deferred here), and a measurement-driven tuning pass
over the GOP / `KEYFRAME_WAIT_MS` knobs.

## R6 — Production UI

**Goal**: the UI stops looking like a diagnostics rig. For the real
audience: fullscreen-first viewing, join by code or link, minimal chrome
that gets out of the way — think Netflix but sleeker, with Apple-calibre
polish and restraint. A friend clicking a join link should see the stream
and essentially nothing else.

**Why last**: the UI presents whatever feature set exists — join-by-code
(R1), broadcaster settings (R3), degradation notices (R4), live-edge status
(R5). Building it earlier means rebuilding it.

**Scope sketch**:

- **Viewer experience**: land on `#/view/<id>` → stream fills the viewport,
  controls (fullscreen, leave, maybe volume when audio ever lands) fade out
  after inactivity. Sensible idle/connecting/broadcaster-away states instead
  of raw status text.
- **Broadcaster experience**: start broadcast → pick screen → get shown the
  broadcast code + copy-link button prominently; settings (R3 pickers,
  broadcast secret) tucked behind an unobtrusive panel.
- **The current UI survives as the debug surface**: today's stats-heavy
  broadcast/view pages and the loopback page move behind a hidden `#/debug`
  route (not linked from the production UI) and stay maintained — they are
  the troubleshooting story. Additionally a lightweight stats overlay
  (keyboard shortcut, à la Netflix's `Ctrl+Shift+Alt+D`) in the production
  viewer covers the "is it the stream or my machine" question without
  leaving the sleek UI.
- Visual design pass: typography, spacing, dark-first palette, motion — this
  is a design effort, not just a re-layout, and the design doc should include
  actual mockups before implementation.

**Key design questions**: how much of the existing page code is reused vs.
rebuilt (the transport/media modules are UI-agnostic and carry over
untouched; the React pages are probably rebuilt); whether `#/debug` shares
components with the production UI or stays frozen as-is.

**Status**: done — implemented 2026-07-13, manual browser verify passed
2026-07-14 (chunks J1–J6) — see
[`docs/10-production-ui.md`](docs/10-production-ui.md). Taste locked
(monochrome/restrained, segmented code entry, preview-hero broadcaster,
subtle motion); the open key design questions are resolved in the doc (debug
stays frozen and does **not** share components; the React page shells were
rebuilt while all transport/media/state modules carry over untouched). All
automated gates green (tsc, 162 tests, lint, build); **manual browser verify
passed 2026-07-14** (visual polish + real WebTransport/WebCodecs/fullscreen/
screen share). Zero
server/wire/pipeline changes. Note R5 was skipped for now — the doc does not
depend on it and slots an R5 live-edge metric into the stats overlay if/when
it lands.

## R7 — Hardware-supported controls & capture constraints

**Goal**: Adjust the broadcaster resolution and framerate pickers in the UI to only show options that are verified to be supported by the browser's hardware acceleration capability, and apply selected settings directly to the capture layer (`getDisplayMedia` / `applyConstraints`) rather than just capping at the encoder/preprocessor level.

**Why here**: Prevents broadcasters from selecting unsupported high-framerate/high-resolution configurations that would force a fallback to software encoding or trigger hard caps mid-stream, and minimizes resource consumption by aligning capture parameters with the selected output target.

**Scope sketch**:

- **Hardware-Aware UI Controls**: Probe the browser's `VideoEncoder.isConfigSupported()` on startup or picker load, and dynamically disable or filter out picker options (e.g., 60fps at 4K) if they are resolved to software acceleration or are completely unsupported by the GPU.
- **Direct Capture Constraint Propagation**: When the user selects a resolution or framerate rung (or when auto fallback chooses one), propagate the constraints directly to the active `MediaStreamTrack` using `track.applyConstraints()`. This ensures the browser only captures what we actually intend to encode, saving capture pipeline overhead.
- **Dynamic Capture Resolution Capping**: Translate resolution rungs to specific capture constraints on `getDisplayMedia` and track updates, rather than capturing at native resolution and scaling via `FramePreprocessor` when scaled down.

**Key design questions**:
- How to handle `applyConstraints` failures or latency (e.g., how the pipeline is kept stable during live track renegotiation).
- How the "auto" fallback controller interacts with capture-level renegotiation without triggering infinite loop resets.
- Designing the UI representation for disabled options (e.g., warning tooltips explaining GPU hardware limits).

**Status**: superseded by [R13 — Advanced broadcaster settings](#r13--advanced-broadcaster-settings)
(decided 2026-07-15). Both bullets — hardware-aware UI controls and
capture-constraint propagation — carry into R13; the third bullet
(requesting the rung's resolution directly in `getDisplayMedia`) was
rejected there in favor of a broad grant + live `applyConstraints`, which
never requires re-prompting the screen picker.

## R8 — Worker Offloading & Reliable Keyframes

**Goal**: Maximize UI responsiveness by moving the viewer pipeline off the main thread, and prevent stream freezes by sending keyframes over reliable WebTransport streams instead of unreliable datagrams.

**Why here**: Addresses the two major performance bottlenecks discovered during manual verification and cross-browser testing—network drops leading to `Dropped Incomplete` (especially in Chrome), and decoder performance limiting frame rates (resulting in `Awaiting keyframe` drops). Moving to a Web Worker allows rendering with `OffscreenCanvas` for fluid UI, and reliable streams ensure that massive keyframes are never ruined by a single UDP packet loss.

**Scope sketch**:

- **Web Worker Pipeline**: Move `ViewerPipeline` logic, `WebTransport` reads, and WebCodecs decoding to a dedicated worker. Pass an `OffscreenCanvas` from the main thread so all rendering happens locally inside the worker.
- **Reliable Keyframe Transmission**: Broadcaster detects when a chunk is a keyframe, and rather than splitting it into 1100-byte UDP datagrams via `packetizeFrame`, encodes it and sends it over a `createUnidirectionalStream()`.
- **Go Server Backend Upgrade**: The server's `transport/server.go` and `hub` will need to be refactored to support accepting Unidirectional Streams from the publisher and multiplexing/forwarding them to all subscribers, handling backpressure appropriately.
- **Jitter/Reorder Playout Buffer**: Delta frames over datagrams may arrive before the reliable keyframe stream finishes. The viewer must buffer these "early" frames for up to 200ms and use their `timestampUs` to pace release into the decoder, smoothing out network micro-bursts.

**Key design questions**: How to manage server-side backpressure when a subscriber stalls on a reliable stream, preventing it from blocking the publisher's broadcast stream.

**Status**: **done (S1–S7: reliable keyframes + worker offload); browser-verified
2026-07-14** — full design in
[`docs/12-worker-and-reliable-keyframes.md`](docs/12-worker-and-reliable-keyframes.md)
(chunks S1–S7). Implemented end-to-end, covered by automated tests, and
confirmed working in the browser: keyframes now travel over per-subscriber
reliable uni streams with server store-and-forward fan-out (write deadline,
supersede-stale, late-joiner priming), and the viewer merges them with datagram
deltas in a pure, bounded reorder buffer with freeze-on-gap. **S6 (worker
offload) is implemented and verified**: the whole viewer pipeline (and reconnect
state machine, via a reused `ViewerSession`) runs in a Web Worker that renders
decoded frames to a transferred `OffscreenCanvas` and never `postMessage`s a
frame; a capability handshake plus a main-thread `ViewerSession` fallback covers
browsers/environments without worker WebCodecs. `/statusz` and both stats
surfaces expose the new keyframe-stream and reorder counters; all automated gates
are green and the end-to-end browser verification passed on the target build.
The design resolved the open questions: the relay uses
**store-and-forward fan-out** — it receives each keyframe stream *completely*
into a bounded, cache-doubling buffer (capped by a new `MaxKeyframeBytes`)
before opening one uni stream per subscriber, so the publisher ingest is
structurally decoupled from every subscriber; a subscriber that stalls is
`CancelWrite`-ed after a write deadline, superseded by the newest keyframe
(≤1 in-flight per subscriber), and recovers at the next keyframe — the datagram
"drops over stalls" discipline at stream granularity. **Only keyframes go
reliable; deltas stay on datagrams.** The preliminary sketch's fixed 200 ms
playout offset was **rejected** as contrary to the project's live-edge
philosophy — the viewer gets a bounded *reorder* buffer (no constant latency),
and constant-offset playout is left to R5. The worker offload keeps a
host-agnostic, synchronously-testable pipeline core and transfers the
`OffscreenCanvas` exactly once (reconnect logic moves into the worker). New
relay knobs are plumbed through `registryOptions` to production per the R2
finding.

## R9 — Observability & metrics

**Goal**: turn the accreted per-feature counters into a designed
observability system. The relay exposes **Prometheus-compatible metrics on a
non-public endpoint** (scraped in-cluster via a ServiceMonitor); both the
broadcaster and the viewer get a production stats overlay (the viewer's
interaction model, extended to both surfaces); and the metrics are chosen so
any playback problem can be attributed from data alone: broadcaster encode,
broadcaster→relay network, relay egress/bandwidth cap, relay→viewer network,
viewer decode, or viewer render.

**Why now**: R8 closed the last known transport-level failure mode, so the
remaining work is tuning and diagnosis — which today runs on vibes. The
relay's `/statusz` is served over HTTP/3 only (the server has no TCP
listener), so *nothing* can scrape or even conveniently `curl` it; the relay
has no ingress-loss signal (it can't distinguish "broadcaster never sent it"
from "uplink lost it"); neither client measures its own connection; and the
broadcaster's production UI shows almost no stats at all.

**Scope sketch** (full design in [`docs/13-observability.md`](docs/13-observability.md)):

- **Server**: a second plain-TCP ops listener (`-metrics-addr`, default
  `:2112`) serving `/metrics` (client_golang), `/healthz`, and a mirrored
  `/statusz`; a snapshot `prometheus.Collector` over the existing
  `Registry.Stats()` (one source of truth — no parallel bookkeeping);
  refined counters (keyframe-drop reasons split, `sendErrors` finally
  exposed, egress bytes); an RTP-style ingress-loss window (frames/chunks
  the broadcaster sent that never arrived — the leg-A attribution signal);
  route/limit outcome counters; per-subscriber detail in `/statusz`.
- **Chart**: metrics ClusterIP Service + gated ServiceMonitor; the metrics
  port never touches the public LoadBalancer.
- **Clients**: `WebTransport.getStats()` sampling (feature-detected;
  RTT/loss/send-rate per leg, per end) and a full pipeline **funnel** —
  capture → post-gate → encoded → *actually sent* fps on the broadcaster,
  received → decoded → rendered fps on the viewer; a shared sectioned
  overlay on both surfaces with windowed rates and a "Copy diagnostics"
  JSON export (the remote-troubleshooting story in place of any
  client-metrics-push channel).
- **Doc**: a bottleneck playbook mapping symptom → metric signature →
  verdict, kept in docs/13 for humans and Claude alike.

**Key design decisions** (resolved in the doc): separate TCP listener rather
than any attempt to scrape H3; snapshot collector over `Registry.Stats()`
rather than duplicate Prometheus counters in the hub; obfuscated-ID
`broadcast` labels with bounded cardinality and **no per-subscriber labels**
(per-subscriber detail lives in `/statusz` JSON); client→server metrics push
and true glass-to-glass latency are non-goals (the latter stays R5's,
slotting into the same overlay row later).

**Status**: done — implemented 2026-07-14 (chunks M1–M7), manually verified
2026-07-14; M8 — the Grafana dashboard and optional QUIC tracer — was
superseded on 2026-09-29 by R59 (the dashboard lives in Grafana).
All automated gates green. Two
implementation notes fed back into the doc: the metric naming split into
`gawk_broadcast_*` (per-broadcast label) vs `gawk_relay_*` (lifetime totals)
because client_golang rejects one family with two label sets, and
`-metrics-addr` disables via the literal `off` (an empty env var reads as
unset). Manual verify — cluster scrape path, playbook attribution drills,
browser overlays on Chrome + Firefox — passed 2026-07-14; see the doc's
verification plan.

## R10 — Viewer render performance

**Goal**: close the Firefox viewer gap — a significant "Dropped (incomplete)"
rate plus decoded fps below received fps that Chrome doesn't show. Diagnosis:
the R8 worker runs transport, decode *and* render on one thread, and the sink
draws every decoded frame through Firefox's slow 2D-canvas
`drawImage(VideoFrame)` path (synchronous CPU conversion) — starving the
datagram reader (silent datagram drops) and the decoder simultaneously.

**Why now**: R9 made the funnel measurable, and the first real Firefox
sessions produced exactly the signature above. The two cheapest fixes both
live entirely behind the R8 `RenderSink` seam.

**Scope sketch**:

- **P1 — coalesced rendering**: latest-frame-wins, at most one draw per
  worker `requestAnimationFrame` tick; superseded frames closed unseen (the
  R5 "latest-frame-first rendering" bullet, landed early at the sink level).
- **P2 — WebGL render sink**: textured-quad `texImage2D(VideoFrame)` instead
  of 2D `drawImage` (chosen over `bitmaprenderer`, which adds a per-frame
  `createImageBitmap` allocation + async hop and may hit the same software
  conversion in Gecko); 2D sink kept as fallback; active renderer exposed in
  stats/overlay.
- **P3 — transport/decode worker split**: `ViewerPipeline` consumes a new
  `ViewerTransport` seam; the viewer worker spawns a **nested** transport
  worker (one per pipeline attempt) that runs the WebTransport read loops
  and posts datagrams/keyframes as transferable buffers, so decode/render
  pressure can never starve the browser's incoming-datagram queue. The same
  `LocalViewerTransport` implementation serves the in-process fallbacks.
- **P4 (partially pulled forward)** — decoder queue bound raised 5 → 10 (a
  briefly-behind decoder absorbs the burst instead of cycling
  drop-to-keyframe); the rest (decode-path confirmation, rung guidance)
  deferred pending measurements (Firefox H.264 WebCodecs is often software).

P1–P4 were zero server/wire/broadcaster changes; the main-thread fallback
path is untouched throughout.

**Status**: P1–P3 + decoder-queue bump implemented 2026-07-14; the first
field diagnostics session (same day, doc'd in docs/14) then produced two
follow-up fixes — `KEYFRAME_WAIT_MS` 200→1000 ms (store-and-forwarded
keyframes measured landing >500 ms behind their datagram deltas; 200 ms
degenerated every GOP into keyframe-only playback on a congested peer) and
**relay eviction of zombie subscribers** after 10 consecutive keyframe
stream-open failures (non-terminal close code 4001) — the one server-side
change in R10. Chrome 152 `getStats()` breakage was root-caused 2026-07-14:
Chromium removed the API entirely (see docs/13 D7), not a gawk bug.
Re-verification on both browsers passed 2026-07-14 (P4 remainder stays
deferred pending future measurements) — see
[`docs/14-viewer-render-performance.md`](docs/14-viewer-render-performance.md).

## R11 — Broadcaster worker offload

**Goal**: run the broadcaster's frame path — capture consumption, pre-encode
scaling/gating, encode, packetize, send — in a dedicated Web Worker, mirroring
the viewer's R8 S6 architecture, so main-thread work on the broadcast page
can never add jitter to the frame pipeline. Explicitly *not* an OS-priority
fix: a worker shares the renderer process, so Chrome's process-level
backgrounding applies regardless — this addresses main-thread *contention*
only (and the heavy lifting was already out of the renderer: NVENC runs in
the GPU process).

**Why now**: asked directly while investigating how to prioritize the
broadcaster against other apps on the gaming PC; chosen for architectural
symmetry with the viewer (S6) and as insurance against main-thread jank, with
the honest caveat above recorded in the design doc.

**Scope sketch** (full design in
[`docs/16-broadcaster-worker-offload.md`](docs/16-broadcaster-worker-offload.md)):

- **Track transfer, not readable transfer**: main thread runs
  `getDisplayMedia` (window scope + user gesture) and keeps the original
  track for the preview; a `track.clone()` is transferred into the worker,
  which creates its own `MediaStreamTrackProcessor` — frames are born,
  scaled, encoded and closed entirely in the worker, zero per-frame copies
  or postMessages.
- **`BroadcastPipeline` gains a media-source seam** (the R10 P3 move applied
  to the other end): the worker-side source waits for the transferred track;
  the default source wraps `startCapture` unchanged.
- **Connect-before-picker preserved**: the worker connects `/publish` first,
  then asks main for capture (`awaitingCapture`); `BroadcastStartError.phase`
  semantics (reclaim→mint only on `'connect'`) are identical.
- **Capability gate + fallback**: worker boot handshake (VideoEncoder,
  WebTransport, MSTP, OffscreenCanvas) plus a synchronous track-transfer
  probe (dummy `canvas.captureStream()` track; `DataCloneError` throws
  sender-side). Any failure → the untouched main-thread pipeline (Firefox
  always lands there). `BroadcastStats.pipelineContext` + an overlay
  "Pipeline" row make the placement observable.
- Zero server / wire / viewer changes; the frozen `#/debug/broadcast` page
  keeps the main-thread pipeline.

**Status**: implemented 2026-07-14 (chunks K1–K4; `BroadcastWorkerCore` +
`broadcaster.worker.ts` + `WorkerBroadcastSession`/`createBroadcastSession`,
seam refactor in `capture.ts`/`broadcaster.ts`). All automated gates green
(23 new tests). Manual browser verify pending — see the doc's verification
plan (Chrome worker path + funnel-rate baseline comparison, Firefox fallback,
main-thread CPU-throttle kill test).

## R13 — Advanced broadcaster settings

**Goal**: rehaul the resolution/framerate settings into a
hardware-acceleration-aware system. Probe the encoder's capabilities up
front (`VideoEncoder.isConfigSupported()` matrix over resolution × framerate
× codec × acceleration) so the **default is the best configuration that
hardware acceleration supports**; give the broadcaster an advanced panel
(acceleration tri-state, resolution, framerate, bitrate override, codec
override) with probe-annotated options; and align the **capture** layer with
the selection via live `track.applyConstraints()` so a 720p30 session stops
paying full 4K@60 capture cost — without ever restarting the stream.

**Why now**: supersedes R7 and absorbs both of its bullets. The R4
verification on the gaming PC showed the capture side is the real cost
(source-limited 4K capture), and the R4 hardware-path finding (HW encoders
don't surface backpressure via `encodeQueueSize`) means picking a
HW-supported config *up front* matters more than reacting later.

**Locked decisions** (full design in
[`docs/18-advanced-broadcaster-settings.md`](docs/18-advanced-broadcaster-settings.md)):

- **HW-aware auto ceiling**: 'auto' stays the default selection; the probe
  matrix sets its ceiling to the highest rung that resolves hardware at the
  selected fps (1080p ceiling when nothing does — Firefox, software mode).
  R4 stepping below the ceiling is untouched and stays **encode-only**
  (up-probes need the higher-res source still flowing).
- **The framerate default is probe-driven too**: a new 'auto' framerate
  selection (default) resolves framerate-first — **60 fps when any rung
  probes hardware at 60**, else 30; never 'native'. This consciously
  revises build-order item 11's 30 fps fan-out default: with hardware
  encode confirmed, 60 is the default experience (the software path keeps
  30). 'auto' fps never runtime-steps — R4 stays resolution-only.
- **Tri-state acceleration control**: auto (prefer HW, fall back) /
  hardware only (refuses to run software — the "did NVENC engage" mode) /
  software only.
- **Capture alignment = broad `getDisplayMedia` grant + live
  `applyConstraints`** on the sticky target (explicit rung or auto
  ceiling): **no settings change ever requires a stream restart** or
  re-picking the screen. The preprocessor stays as the safety net — frames
  remain truth (docs/01). On the R11 worker path, constraints apply to the
  transferred clone worker-side (the design's main spike).
- Probe-driven picker annotation (badges, never removal — explicit software
  choices are honored; the old force-cap-to-30 heuristics are removed),
  bitrate override ([0.5, 50] Mbps), codec pin, and an overlay Encode row
  showing the *actual* codec + acceleration (runtime truth over probe
  truth).
- Zero server / wire / viewer changes.

**Status**: implemented 2026-07-15 (chunks L1–L5; probe matrix, encoder
tri-state + overrides, HW-aware auto ceiling + 'auto' fps, capture
alignment, annotated pickers + advanced settings panel + overlay rows). All
automated gates green; zero server changes. Manual browser verify pending —
see the docs/18 verification plan, including the applyConstraints spike
outcome on the real gaming PC (Chrome worker path) and Firefox.

---

## R12 — Viewer playback smoothing

**Goal**: reduce residual playback judder beyond R5's fixed-offset smoothing,
in three layers: (1) a **jitter measurement foundation** (presentation-cadence
error measured at the actual paint, arrival-jitter percentiles, decode
jitter — so acceptance criteria are numbers); (2) a new, separate opt-in
**"Paced playback (adaptive)"** mode — sub-frame-accurate presentation pacing
(a `PacedPresentationSink` holding ≤3 decoded frames to vsync-aligned target
times, subsuming `CoalescingRenderSink`) with a jitter-tracked adaptive
playout offset (clamp(p95 − min + headroom, 50–350 ms), asymmetric slew)
instead of the fixed 150 ms; and (3) **experimental frame interpolation**
(WebGL2 block-matching optical-flow-lite, 30 → 60 fps) with a pre-registered
kill criterion — a documented rejection is a valid completion.

**Why now**: the docs/15 non-goal ("sub-frame presentation pacing — worth
revisiting if Q4 measures visible judder with smoothing on") is deliberately
re-opened, measurement-first. The existing "Smooth playback" (fixed 150 ms)
toggle is preserved as-is; the new machinery is a separate viewer opt-in
(user decision 2026-07-15). FEC and keyframe-burst taming were surveyed in
this design round and not selected — candidate future items.

**Scope**: client-only, zero server/wire changes; live-edge stays the
default; every drop/resync policy fires unchanged in every mode. Chunks
T1–T6 (T4/T5 interpolation droppable as a unit). Full design in
[`docs/17-viewer-playback-smoothing.md`](docs/17-viewer-playback-smoothing.md).

**Status**: designed 2026-07-15; **T1–T4 implemented the same day**
(jitter measurement, `PacedPresentationSink` + three-mode playout with the
new "Paced playback (adaptive)" toggle, `PlayoutController` adaptive offset,
opportunistic blend-interpolation scaffold behind its own experimental
toggle). **Default flipped the same day (user decision)**: the production
viewer now defaults to adaptive paced playback + interpolation; the
right-click menu disables either, and a legacy explicit opt-out migrates to
live-edge (docs/17 Decision 8, as superseded). All automated gates green
(391 vitest tests, build, lint); manual browser verify done 2026-07-19 (the
doc's verification plan; the R20 `e2e` browser job also runs the adaptive
paced + interpolated pipeline green on every PR — rendered fps ≈ 2× received,
the α=0.5 mid-slots). T5 (motion-estimated interpolation, droppable) and
T6 (measurement findings + constant verdicts) not started.

**Revised 2026-07-23 (docs/17 Decision 10, user decision)**: the fixed
150 ms `'fixed'` mode is **retired from the production menu** — adaptive
dominates it at every point on the trade curve (its clamp floor of 50 ms
sits *below* fixed's constant on a clean link, its ceiling above it on a
dirty one, its warmup seeds at the same 150 ms, and only adaptive sets a
`displayTargetMs`, so fixed paid the buffering latency while presenting
unpaced). Viewer pacing is now one binary toggle, relabelled **"Paced
playback"**; the mode survives as an `isDevEnvironment()`-gated diagnostic
("Smooth playback (fixed 150 ms)") because a measurement-free offset is
what separates a pacing bug from a jitter-estimator bug (PLAYOUT-1,
docs/24 finding 8). Stored `'fixed'` and the legacy `gawk:smoothed-playout
=== '1'` both migrate to `'adaptive'`. Viewer-UI only; zero
server/wire/pipeline changes.

**Superseded 2026-07-29 by R32 (owner decision, docs/37 deviation 7)**: the
`'fixed'` mode is **removed outright** — `PlayoutMode` is `'off' |
'adaptive'`, a stored `'fixed'` migrates to `'adaptive'` in every build, and
the dev-gated menu entry is gone. The dominance argument above is why that
was safe; what did not survive is the "keep it as a diagnostic" half, because
R32 made the viewer menu actions-only and this was its one pacing row, kept
for a control nobody had reached for since. Pacing is now a property of the
chosen preset, not a control.

---

## R14 — Native Linux broadcaster

**Goal**: a standalone native broadcaster for Linux with **hardware encode**
as a hard requirement, bypassing the browser — a Gio **GUI app** for normal
use, plus a CLI over the same engine for headless/debug use. Easy to use,
minimal dependencies: every runtime dependency is a stock distro package, and
the desktop's share picker appears on every start (the choice is never
persisted — reversed 2026-07-16). Speaks the existing
publisher protocol byte-for-byte: zero server, wire and viewer changes. The
browser broadcaster is untouched and stays the path for Windows/macOS — and
for Linux machines without a usable hardware encoder (there is deliberately
no software rung here).

**Why**: the browser cannot do hardware encode on Linux, and this is a
platform gap rather than a tuning problem. WebCodecs `VideoEncoder` hardware
encode ships on Windows/macOS/Android only — Linux gets hardware *decode*
only — and Chromium's VA-API doc disclaims Linux support outright. On NVIDIA
it is structurally impossible: Chromium's Linux encode path is VA-API only,
and `nvidia-vaapi-driver` is decode-only by design. So a Linux broadcaster
means software x264 (and the game fps that costs) unless it stops being a
browser.

**Scope sketch** (full design in
[`docs/19-linux-native-broadcaster.md`](docs/19-linux-native-broadcaster.md)):

- **One engine, two shells, own module** — `gawk-broadcast/` (a new top-level
  Go module) holds `internal/engine`: a `Session` (`Start`/`Stop`) +
  `Callbacks`, deliberately mirroring the TS
  `BroadcastSessionLike`/`BroadcastCallbacks` so the two broadcasters stay
  legible to each other. `cmd/gawk-broadcast` (CLI) and
  `cmd/gawk-broadcast-gui` are thin shells over it. The GUI requirement is
  what forces this shape: a `main` full of flags and globals would have to be
  dismantled to grow a window. The CLI isn't scaffolding — it proves the
  engine end-to-end (V4 gates the protocol *and* the latency bias) and stays
  as the headless path, the analogue of the frozen `#/debug/broadcast` page.
- **V0 promotes `internal/wire` → public `gawk-server/wire`** so the new
  module can import it (Go's `internal/` rule forbade a top-level module; the
  originally-planned same-module layout silently coupled relay CI to Gio's
  cgo/header stack and made broadcaster commits bump + auto-redeploy the
  relay — decided 2026-07-15). Own release-please component
  (`gawk-broadcast-vX.Y.Z`), own CI job with the Gio build deps; relay CI,
  image and homelab deploys become immune to broadcaster work. Wire reuse
  stays compile-time-coupled via the local `replace` + golden vectors.
- **The viewer already auto-detects Annex-B vs AVCC** (the `isAnnexB`
  start-code sniff in `viewer.ts`), so the engine emits raw Annex-B with
  empty extradata and never builds an avcC record — the nastiest interop
  risk is designed out before it exists.
- **Capture = Go-owned XDG ScreenCast portal + GStreamer subprocess.** The
  engine does the portal handshake itself (~250 lines of `godbus`): the
  desktop's own share picker, cursor embedded. **The picker appears on every
  start — the choice is never persisted (reversed 2026-07-16; no restore
  token is requested or stored), so Start, Resume and restarts all re-prompt.**
  Within a single Start, cascade retries reuse the in-memory grant (no
  re-prompt). Capture/encode runs in a `gst-launch-1.0` child
  (`pipewiresrc fd=…`), preserving crash isolation; every runtime dependency
  is a stock distro package. **`pipewiregrab` was rejected on review
  (2026-07-15): it is not in mainline FFmpeg** — an unmerged patchset carried
  downstream by Jami; mainline ffmpeg has no PipeWire input at all. Don't
  re-propose it without verifying it merged.
- **Hardware-only encode, Vulkan first**: `vulkanh264enc` → `nvh264enc` →
  `vah264enc` → **refusal pointing at the browser broadcaster** (no software
  rung — user decision 2026-07-15; the browser already covers software).
  Each candidate accepted only after a **real trial encode** (`videotestsrc`,
  never the portal), last-good encoder cached, the live start is the final
  probe. Friends publish from GPUs we can't survey, so all three backends are
  permanent infrastructure.
- **MPEG-TS over the pipe** (not raw Annex-B + AUD splitting): one PES = one
  AU via `payload_unit_start_indicator`, `h264parse config-interval=-1`
  guarantees in-band SPS/PPS at every IDR (load-bearing — the empty-extradata
  config means late-joiner priming only works with self-sufficient
  keyframes), and PES PTS comes free as the upgrade path if V4's 15 ms
  timestamp-bias gate fails (upgrade = *clock-anchored* PTS; unanchored PTS
  only stabilizes the bias).
- **Vulkan Video (`VK_KHR_video_encode_h264`) is the target encode API**, in
  two stages — it is the only encode API spanning RADV, ANV and NVIDIA with
  no `nvidia-vaapi-driver`-shaped asterisk. **Direct VAAPI is rejected**:
  Chromium's Linux backend is VA-API only, which is *exactly why* it can't
  encode on NVIDIA. Stage 1 (V2): `vulkanh264enc` leads the cascade, and the
  **reference bitstream is generated offline with mainline ffmpeg's
  `h264_vulkan` (≥7.1)** from a committed y4m fixture — no capture, no
  patches. Stage 2 (V8): direct Vulkan Video in Go, gated on Stage 1, with
  differential criteria of decodes-clean + PSNR-within-ε-of-reference +
  structural sanity (byte/frame identity is unachievable and not the bar).
- **GUI is Gio** (native Wayland, no XWayland, no webview; Fyne/Wails
  v3/GTK4 rejected — see doc). **The window is the app**: closing it ends
  the broadcast, no background state. No preview (you're looking at your own
  screen). **Notifications via `godbus` with urgency levels — failures are
  critical urgency**, because KDE's portal inhibits normal notifications
  *while screen casting* (verified; the original design's only mid-game
  signal was suppressed by the act of broadcasting). **No viewer count and
  no "first viewer joined" notification** — nothing on the wire tells a
  publisher about subscribers (browser parity; a `SubscriberCount` message
  is a possible future wire change, not an R14 smuggle-in). **Tray and
  global hotkeys stay deferred**, with the research recorded in the doc.
- **No ladder, no auto-fallback**: fixed rung — **1080p60**, 500 ms GOP —
  now coherent because the engine is hardware-only by construction (tracks
  R13's framerate-first rule). `SetLadder` is cut from the v1 surface
  entirely (a rung change restarts the child; cheap to add later, though a
  restart now costs a share dialog since the choice is never persisted). R4's `FallbackController` is
  deliberately not ported — its `encodeQueueSize` trigger is exactly the one
  R4's own hardware finding showed never fires on HW encode. No
  auto-reconnect; **Resume** applies the browser's existing
  reclaim→mint-only-on-`connect` rule, and the engine's `StartError` carries
  the same `Phase` distinction *plus the HTTP status* (webtransport-go
  exposes it — 401/404/409/429 become sentences, which the browser's opaque
  `WebTransportError` can't do).
- **Encoder invariants + uplink policy are explicit acceptance criteria**:
  no B-frames (decode order == presentation order is a protocol assumption),
  ≤1 frame encoder-internal latency per candidate, drop-only fps gating
  (never CFR conversion of damage-driven capture), ≤1 in-flight keyframe
  stream with supersede, drop-frame-remainder on datagram send failure, MTU
  re-chunk on `DatagramTooLargeError`.
- Not a container/chart/CI-deploy component: binaries you run on your own PC,
  outside the cluster deployment model.

**Status**: designed 2026-07-15; **revised 2026-07-15 after design review**
(capture vehicle → Go-owned portal + GStreamer subprocess, hardware-only
Vulkan-first cascade with browser refusal, own module + public wire, MPEG-TS
framing, critical-urgency notifications, viewer-count features dropped;
chunks now **V0–V7 + V8** — V0 module split, engine V1–V3, CLI shell V4, GUI
V5–V6, docs V7, V8 direct Vulkan Video encode gated on V2's Stage-1 result).

**V0–V7 implemented 2026-07-15**; automated gates green (both Go modules:
gofmt, `go vet`, `go test -race`; frontend untouched). The engine's
integration tests build and run the **real `gawk-server`** and publish a
committed H.264 fixture through it, attaching a real subscriber — a fake
relay would only test our belief about the relay, which is the belief most
worth doubting in a second implementation. **Manual verification on the
gaming PC is done (2026-07-19)** — the gate that matters, and one that is
**not CI-reachable**: everything about hardware encode, the portal picker
(shown every start — never persisted), the V4 latency-bias measurement and
the no-hardware refusal is unobservable from a WSL2 box or a hosted CI runner
with no GPU encode block and no desktop portal. **V8 is not started** and stays
hard-gated on V2's on-hardware Stage-1 Vulkan result. Three recorded
deviations from the doc (see docs/19): the announce read is detached, the
mpegts fixture is ffmpeg-generated rather than pipeline-captured, and the
integration tests run the real relay binary.

---

## R15 — System audio

**Goal**: viewers hear the broadcaster's game audio, in sync with the video
to within casual tolerance, without giving up live-edge: audio drops are
concealed as brief silence, never as growing delay. Ships as an
**experimental, default-off** feature — an "Enable audio (experimental)"
toggle in the broadcaster's advanced settings; the viewer surfaces audio
controls (mute/volume, overlay Audio section) only when audio is actually
received in the stream. **Graduated 2026-07-23** (user decision, docs/20
"Graduation"): the toggle is removed and the broadcaster requests system
audio on every start — a browser that can't start a source broadcasts
video-only, and `capture.ts` remembers that refusal for the page session so
the next start needs no user intervention.

**Why now**: the last big missing piece of the actual watching experience —
R6 reserved the volume-control slot and docs/15 reserved the clock story for
it. The transport layer is finally quiet enough (R8/R10 closed the video
failure modes) that a third media lane rides existing mechanisms.

**Direction (settled 2026-07-15 after an options survey)**: **Opus via
WebCodecs over datagrams** — chosen over Opus-over-reliable-streams
(head-of-line stalls, new server fan-out mechanism), raw PCM datagrams
(1.5 Mbps/viewer for nothing Opus doesn't give), and MediaRecorder+MSE
(container latency). One Opus packet (48 kHz stereo, 128 kbps, 20 ms,
~320 B) per datagram — no chunking, no keyframes, no reliable streams.

**Scope sketch** (full design in [`docs/20-system-audio.md`](docs/20-system-audio.md)):

- **Wire + relay**: new `TypeAudioFrame` (0x07, 16 B header: own seq space +
  timestampUs on the shared broadcaster clock) and `TypeAudioConfig` (0x08),
  golden vectors Go↔TS; hub gains two dispatch cases + a `cachedAudioConfig`
  join-prime slot mirroring the ClockMapping lifecycle; config re-sent at
  1 Hz (no keyframe to anchor re-emits to). Audio never touches the video
  ingress-loss window or `framesRelayed`.
- **Broadcaster**: parallel audio lane in `BroadcastPipeline` (audio MSTP →
  shared-clock anchor → `AudioEncoder` → datagrams), audio processing off
  (game audio, not voice); no-audio-track (Firefox, unchecked picker box) is
  a graceful video-only state; worker path transfers the audio clone beside
  the video clone. Audio is decided at broadcast start, never mid-stream —
  the one R13 live-apply exception, forced by `getDisplayMedia` (an audio
  track can't be conjured without re-prompting).
- **Viewer**: demux in the reassembler; `AudioDecoder` in the viewer worker;
  decoded `AudioData` transferred to a main-thread `AudioWorklet` ring
  buffer (`AudioContext` can't live in a worker — the first deliberate
  decoded-media worker→main crossing); gaps → silence, late → drop,
  live-edge discipline throughout; no Opus FEC/PLC in v1 (WebCodecs exposes
  no hook).
- **A/V sync ("good-enough", user decision; direction inverted 2026-07-20
  — docs/20 field finding 4)**: one capture clock for both media makes skew
  a subtraction; `avSkewMs` measured always (target median ≤ 60 ms, p95
  ≤ 120 ms). **Video is the master clock and is never rescheduled for
  audio**, in every playout mode: audio is the medium with slack (one Opus
  packet per datagram, no reassembly or keyframe wait, so it arrives
  materially earlier than video), so it waits. Because the AudioWorklet
  consumes exactly `sampleRate` samples/s at 1×, alignment is a *start-time*
  decision — audio's first chunk is held until the video presentation
  schedule says it is due — and residual clock drift is a *rate* problem,
  absorbed by a sub-audible ±0.4% playback trim. Frame interpolation is
  unaffected by construction. (The original design made audio the master in
  the R12 paced modes; that inverted after it froze video on first hardware
  playback.)

**Non-goals**: microphone/voice mixing, multiple audio tracks, audio in the
R14 native broadcaster (wire messages are ready; noted as an R14 follow-up),
FEC/PLC, DTX, audio-only mode.

**Status**: designed 2026-07-15 (chunks N1–N6); design refreshed
2026-07-19 against R16–R20 (docs/20 "Design refresh"); **N1–N6 implemented
2026-07-19** — wire 0x07/0x08 + relay dispatch/cache, broadcaster audio lane
behind the experimental toggle (main-thread + worker paths), viewer decode →
AudioWorklet sink with the live-edge ring-buffer policies, A/V skew, and both
overlays' Audio sections. **First hardware playback 2026-07-20 produced four
field findings** (docs/20), all fixed test-first: the toggle failed the whole
broadcast where no system-audio source could start; video froze wholesale
because the display target and the release gate ran off different clocks; the
jitter buffer's target was an overflow ceiling with no floor, so the sink
played at ~0 ms depth; and — owner decision — **Decision 10 inverted to
video-master**, audio aligned at start to the video schedule with a
sub-audible rate trim for drift. **Ten more followed through 2026-07-27, for
fourteen in total — all fixed** (findings 5–9 by 2026-07-23: audio taken off
the R19 *video* carrier, a live-edge buffer-depth floor, honest depth
accounting with worklet-stall recovery, the overflow-drop-vs-concealment
fight plus the context's real sample rate, and `avSkewMs` measuring buffering
rather than lip-sync; then 10 and 11, the two re-anchor fixes for leaving Deep
buffer / toggling paced playback; 12, `avSkewMs` over-reporting on
long/stressed sessions — a metric bug, audio itself fine — root-caused and
fixed 2026-07-26; 13, audio settling ~`outputLatency` behind the picture while
the skew read zero, fixed by measuring at the listener, which root-caused 12
with it; and **14 (2026-07-27), which partly reverses finding 5** — audio now
rides its own long-lived reliable stream on every reliable subscriber (R19 and
R21, one shared implementation), so only the *video* carrier remains
off-limits, with live-edge behind default-off
`-live-edge-audio-on-reliable-stream` because a live-edge viewer holds only
finding 6's ~90–150 ms depth and a retransmit past that becomes a stall).
The owner reported audio playing reliably as of 2026-07-23, which graduated it
out of experimental. Automated gates green in all three modules; the formal
docs/20 verification-plan pass has not been re-run. Deviations recorded in
docs/20 "Implementation status".

---

## R16 — iOS native fullscreen

**Goal**: the viewer's fullscreen button works on iPhone. Today it is a
**silent no-op**: iPhone Safari (and therefore every iOS browser — all
WebKit) has no Element Fullscreen API, and the viewer paints to a canvas,
so there is nothing to call iPhone's only native fullscreen —
`HTMLVideoElement.webkitEnterFullscreen()` — on. **Hard requirement: on
every device that has Element Fullscreen (desktop, Android, iPad ≥ 16.4),
nothing changes** — no video element, no new worker messages, byte-identical
behavior.

**Why now**: found while diagnosing iOS viewer reports (2026-07-15); the
on-device confirmation that iOS Safari runs the full worker pipeline
(transport + rendering in workers) resolved the design's one blocking
unknown. WebTransport shipped on iOS in Safari 26.4 (2026-03), and since
`VideoTrackGenerator` shipped in Safari 18, every iPhone that can watch a
stream at all has the API this design needs — no capability tiers among
connectable iPhones.

**Scope sketch** (full design in
[`docs/21-ios-video-fullscreen.md`](docs/21-ios-video-fullscreen.md)):

- **Canvas tee, not a new render path**: the R12 paced/interpolating WebGL
  sinks keep painting the OffscreenCanvas exactly as today; a new
  `TeeRenderSink` decorator wraps the context sink and, once armed, wraps
  each **presented** frame (interpolated mid-frames included) as
  `new VideoFrame(canvas, {timestamp})` into a worker-side
  `VideoTrackGenerator` — so the smoothed output, not raw decode, is what
  fullscreen shows.
- The generator's `MediaStreamTrack` transfers to the main thread once and
  feeds a hidden, **pre-armed** `<video playsinline muted>` (armed at
  `watching` — `webkitEnterFullscreen` needs an in-gesture call on a video
  that already has media, so lazy arming risks a dead tap).
- **Tiered `useFullscreen`**: element fullscreen where it exists (today's
  behavior, untouched) → `webkitEnterFullscreen()` on the armed video →
  CSS pseudo-fullscreen as the universal fallback — a silent no-op stops
  being reachable on any device.
- Gate: absence of `Element.requestFullscreen` (an iPhone signature),
  checked once on the main thread; capability probe
  (`VideoTrackGenerator` + trial `VideoFrame`-from-canvas) before any
  protocol change, with a **pre-registered fallback**: if the probe fails
  on real iPhone hardware, the native path is dropped and pseudo-fullscreen
  ships (documented rejection = valid completion, R12 pattern).
- **New "Feature Gates" stats-overlay section** (R16 is its first
  consumer): gate-controlled features listed by **UpperCamelCase** name
  (TS string-literal union) with active state + detail;
  `ViewerStats.featureGates`. First and only gate for now:
  `NativeVideoFullscreen`. The section renders only where gates are
  reported (broadcaster overlay untouched); it appears on every *viewer*,
  including non-gated ones (`✗ — element fullscreen available`) — the one
  deliberate, overlay-only R16-visible change outside iPhone.
- Viewer-client only: zero server/wire/broadcaster changes; `#/debug/*`
  untouched; main-thread pipeline fallback gets the pseudo tier only.

**Non-goals**: custom UI inside native fullscreen (structurally impossible —
the system player UI is the UI); an iOS-reachable stats-overlay opener
(real gap, separate item); audio through the element (R15's business);
offering the video surface on non-gated devices.

**Status**: U1–U3 implemented 2026-07-16 (gate + tiered fullscreen +
Feature Gates section; worker tee + generator/track transfer; hidden video
surface + native-fullscreen wiring); automated gates green. **U4 verdict
2026-07-19: the native path does not work on iPhone** — `webkitEnterFullscreen`
enters but shows a **black video** across three on-device passes, and the
decoded-frame clone tee (no canvas readback) did not cure it. Per the
pre-registered U4 criteria (high Content sample + still black ⇒ the native
player can't present locally generated MediaStreams on this WebKit), the
native tier is rejected and **pseudo-fullscreen (CSS) is the shipping path**;
the runtime probe (`new VideoFrame(OffscreenCanvas)` in a worker) and gate
already fall back to it. See docs/21 "U4 findings" and BUGS.md.

---

## R17 — Relay scale-out & high availability

**Goal**: the relay runs as N homogeneous pods behind the existing UDP
LoadBalancer — any pod can ingest or serve any broadcast, one hot broadcast's
audience spreads across pods (design target: hundreds of concurrent
broadcasts, ~500–1k viewers on a hot one), and a **version rollout never
breaks a stream**: the broadcaster auto-resumes (same ID, same viewer URLs,
no `getDisplayMedia` re-prompt) and every viewer's worst artifact is a ≤1 s
freeze. Pod crashes recover automatically within a few seconds (best-effort,
explicitly looser than the rollout bound). Single-pod deployments keep
byte-identical behavior behind a `-cluster-mode` flag.

**Why now**: product prep — this is the load-bearing gap between a
single-node demo and a deployment real audiences can rely on. Today a relay restart
doesn't blip streams, it **orphans** them: `/publish/{id}` on an unknown ID
returns 404 (no re-claim path), so every deploy forces a new broadcast ID and
kills every viewer URL; the broadcaster has no auto-reconnect at all (terminal
error UI + capture re-prompt); the chart hard-pins `replicas: 1` +
`strategy: Recreate`; and clients of an abruptly killed pod hang until the
~30 s QUIC idle timeout because no `StatelessResetKey` is configured.

**Direction (settled 2026-07-16 after an options survey)**: a
**self-federating origin/edge cascade over the existing WebTransport wire
protocol** — the publisher's pod claims a per-broadcast Kubernetes Lease and
becomes that broadcast's *origin*; other pods *edge-pull* on demand via an
internal subscribe route and re-fan-out locally. Join-prime, store-and-forward
keyframes, and drop-newest queues all compose per hop, and cascade depth is
structurally ≤ 2. Chosen over a NATS-backplane design (runner-up: a new
stateful system to operate and a TCP hop in the datagram media path —
revisit-if triggers recorded in docs/22) and over per-broadcast sharding
(caps a hot broadcast at one pod — fails the audience requirement).

**Scope sketch** (full design in [`docs/22-relay-scale-out.md`](docs/22-relay-scale-out.md)):

- **Rollout resilience first (W1–W2, valuable at replicas:1)**: SIGTERM drain
  sends a new non-terminal close code **4002** to every session *while the
  pod is still Ready* (kube-proxy flushes UDP conntrack on endpoint removal,
  so "unready then linger" is the wrong order); a **shared QUIC
  `StatelessResetKey`** makes abrupt deaths detectable in ~1 RTT; clients
  reconnect with 0 ms delay on 4002 (≤250 ms on abrupt errors) instead of
  today's 1 s floor.
- **Restart-survivable broadcasts**: broadcaster auto-resume (capture +
  encoder kept alive, transport-only reconnect, forced keyframe on re-attach)
  plus **resume tokens** — HMAC over the broadcast ID, keyed by the fleet
  `resumeTokenKey` when set (it wins over the HKDF-from-publish-secret
  fallback, which every secret-holder can compute — PR #47 review),
  delivered in-band as new wire message **0x09**, required for every
  `/publish/{id}` claim including IDs unknown to the receiving pod (which
  now create the hub). With the explicit key this also closes today's
  graced-ID hijack hole.
- **Federation (W3–W5, dormant behind `-cluster-mode`)**: per-broadcast Lease
  origin registry (force-take fencing via an `originGeneration`, leaderless
  janitor GC, lease deletion = cluster-wide "broadcast ended");
  `/internal/subscribe/{id}` edge pull (PSK-gated, generation-fenced, dials
  the lease's pod IP only — never the Service VIP); per-hop ClockMapping
  rewrite via a Go port of the client TimeSync estimator (no cluster-wide
  clock); edge prime caches invalidated on upstream loss; an origin losing
  its lease self-demotes to edge (closing edge sessions with **4003**).
- **Fleet plumbing (W5–W6)**: shared `statsKey` so a broadcast keeps one
  obfuscated metrics identity across pods; origin/edge role labels + a
  separate edge-leg ingress-loss window; per-IP limiter trusted-CIDR bypass
  (MetalLB L2 + `externalTrafficPolicy: Cluster` SNAT would throttle rollout
  reconnect herds; `Local` is rejected — L2 would pin all traffic to the
  announcing node); chart flips to `replicas: 2` + RollingUpdate
  maxSurge 1 / maxUnavailable 0 + PDB + a drain-aware `/readyz`.

**Key design questions (answered in docs/22)**: why drain must be
close-first (UDP conntrack semantics), why no server-side resume epoch is
needed (frameID continuity — R10's machinery already covers both resume and
restart), how deep the cascade can get (structurally 2), what happens on NAT
rebind split-brain (lease force-take + self-demotion), and which R2 limits
stay per-pod vs become cluster-wide.

**Non-goals**: zero-blip rollouts (QUIC session handoff isn't implementable
on quic-go and ≤1 s doesn't need it), crash RTO under the rollout bound
(~2–10 s typical, ≤ ~15 s target), geo edges (the cascade extends there
later), HPA (manual replicas in v1), cross-pod `/statusz` aggregation,
multi-tenant auth, MoQ.

**Status**: designed 2026-07-16 (chunks W1–W6); W1–W6 implemented
2026-07-16 with all automated gates green. Rebased onto R14 2026-07-18,
which surfaced and fixed a real interop bug: the native engine read only
the "first" server uni stream, but accept order is not open order — it now
dispatches by wire type and persists the resume token (docs/22 finding 9).
The kind two-pod smoke is now automated and **green in the `e2e-cluster` CI
job** (2026-07-18, docs/25 Z3): the real chart with `replicas=2` +
`clusterMode` on a pinned kind cluster, with the origin/edge split asserted
from per-pod `/statusz` and a real browser viewer green against the cluster.
The remaining homelab drills (rollout / crash / rebind blip measurements,
conntrack empiricism) and the 200-viewer load proof are closed as
owner-accepted 2026-07-19 — CI non-goals, since kind has none of that
physics. Per-chunk status and implementation findings in
[docs/22](docs/22-relay-scale-out.md).

---

## R18 — Live viewer count

**Goal**: both the broadcaster and every viewer of a stream see how many people
are currently watching it — a live "N watching" figure that updates promptly as
viewers join and leave. The broadcaster's production UI finally fills the
viewer-count slot `docs/10` already reserved (it renders nothing today); each
viewer sees the same count.

**Why**: this is the `SubscriberCount` message deliberately deferred from R14
(Decision 18) and named as future work in `docs/19`, `docs/10`, `CLAUDE.md` and
this roadmap. The count itself already exists server-side (`len(b.subs)`,
surfaced in `/statusz` and the `gawk_broadcast_subscribers` metric); what's
missing is a wire path to push it to clients. R14 refused to smuggle it in
precisely because it's a shared change that benefits **both** broadcasters
(browser + native) — so it lands once, for both, as its own wire+relay item.

**Scope sketch**:

- **Wire**: a new relay-originated message type (small fixed size: version +
  type + count). Its type byte must be **coordinated with R15's reserved
  0x07/0x08 audio types and R17's 0x09 resume token** — allocate the next
  genuinely free byte at implementation time. Golden vectors added to all three mirrors
  (`wire_test.go`, `wire.test.ts`, `wirecheck_test.go`).
- **Relay — the one genuinely new piece**: a **relay→publisher push channel**.
  The relay is a one-way byte forwarder today (it only reads from the publisher
  session; `hub.Publisher` holds no session handle). The count source already
  exists at the two mutation points — `Registry.Subscribe` and
  `Subscriber.Close`/`evict`, both under `r.mu` with the fresh `len(b.subs)` in
  hand. Fan-out **to subscribers** reuses the `ClockMapping` template
  (`fanOutLocked` + a cached value primed to late joiners + cache-invalidate on
  new publisher session). Pushing **to the publisher** needs new plumbing: give
  the hub a sender onto the publisher's `webtransport.Session`.
  Debounce/coalesce join/leave churn so a reconnect storm can't spam either end.
- **Browser broadcaster**: intercept the message in the existing publisher read
  loop (`broadcaster.ts`, which today only catches TimeSync replies); add a
  `viewerCount` field to `BroadcastStats`; render it in the reserved production
  slot + a Delivery overlay row.
- **Native broadcaster (R14)**: same interception in `engine.go`
  `readDatagrams`; add the count to the engine `Stats` + a `Callbacks` field;
  surface it in the Gio GUI. Removes the two "deliberately absent" comments
  (`engine.go`, GUI `main.go`).
- **Viewer**: add a case to the reassembler `switch` (mirroring
  `pushClockMapping`) → new `onSubscriberCount` callback → `viewerCount` in
  `ViewerStats` → overlay row, with an optional prominent "N watching" badge in
  `ViewerScreen`.

**Key design questions** (for the design doc):

- Push mechanism to the publisher: periodic datagram (simplest; matches the
  TimeSync-reply precedent, lossy → pair with periodic re-emit + cache) vs a
  persistent server→publisher uni stream vs reusing the announce stream.
- Exactly what counts: subscribers only (the broadcaster's own preview is not a
  viewer); whether a connecting-but-not-yet-subscribed session is included.
- Debounce window / max update rate; whether to also emit the current value
  immediately on a new join and on a new publisher session.
- Whether to bundle a "first viewer joined" signal (R14 mentioned it alongside)
  or keep v1 to a bare count.
- Whether the viewer sees a production-prominent badge or an overlay-only row.

**Non-goals**: viewer identity/names or a presence list (just a number);
historical/peak analytics (that stays `/statusz` + Prometheus territory);
per-viewer adaptation.

**Status**: **implemented 2026-07-18 (Y1–Y6, same day as the design)**;
automated gates green across all three modules. The **2-pod kind cluster
viewer-count check is now automated in the `e2e-cluster` CI job**
(2026-07-19, `e2e/cluster-assert.sh`: origin `viewersGlobal` == Σ per-pod
real viewers, edge-pod viewers counted, edge sessions excluded); single-pod
browser + native passes, re-home, and storm manual verify remain pending (the
docs/23 verification plan). Anchored on the cluster-mode counting model
(only real viewers, counted once, summed across the origin/edge cascade —
edges are plumbing, never counted): edges report their local viewer count up
the existing internal-subscribe session, the origin aggregates and pushes the
global total to the broadcaster + fans it to all viewers, and the whole thing
reuses the R5 `ClockMapping` cache/prime/fan-out template + a new wire type
`0x0B TypeViewerCount`. Backlog item promoted from R14 Decision 18 — and its
deferred "first viewer joined" notification ships with it (native GUI,
critical urgency, derived client-side from the 0 → ≥1 transition). See
docs/23's "Implementation status" for the recorded deviations.

---

## R19 — Resilient viewer mode for lossy networks

*(Numbering: `docs/23` is R18 above (live viewer count, designed 2026-07-18) —
hence R19 and `docs/24`.)*

**Goal**: a viewer on a lossy network (LTE/5G mobile, hotel Wi-Fi) enables a
new opt-in **"Resilient mode (mobile networks)"** and gets smooth,
artifact-free video at 0.5–2 s behind live instead of the freeze-and-stutter
the default live-edge mode produces under packet loss. Everyone else —
default-mode viewers, both broadcasters, the relay's behavior for
non-resilient subscribers — stays byte-identical.

**Why**: today a single lost delta datagram means freeze-until-next-keyframe
(up to ~500 ms), which at mobile-typical bursty loss rates fires several
times a second; and the R12 adaptive playout offset is clamped at 350 ms —
sized for LAN jitter, not cellular spikes. Every defense so far assumes loss
is rare; mobile viewers need a mode where loss is *expected* and paid for
with latency instead of stutter.

**Scope sketch** (full design in
[`docs/24-viewer-network-resilience.md`](docs/24-viewer-network-resilience.md)):

- **Opt-in per-subscriber reliable delivery** (survey verdict over
  buffer-only, relay-cache+NACK, and FEC): the viewer subscribes with
  `?delivery=reliable` (publish-secret query-param precedent) and the relay
  delivers its delta datagrams as length-prefixed **verbatim records on
  per-GOP reliable uni "carrier" streams** — QUIC retransmission recovers
  loss for free, the relay stays a byte forwarder (no frame reassembly), and
  the viewer feeds records into its existing datagram pipeline unchanged.
  Keyframe streams, store-and-forward, supersede and the 4001 eviction are
  untouched. Carrier rotation at keyframe fan-out is the drop point —
  drops-over-stalls preserved at GOP granularity. This deliberately
  supersedes docs/12 Decision 1 ("deltas stay on datagrams — permanently")
  **for this opt-in mode only**; the default mode keeps the founding choice.
- **One new stream-kind discriminator byte + record framing** (golden
  vectors in all three wire mirrors; the byte is allocated at implementation
  time — 0x09 is R17's resume token, 0x07/0x08 are R15's), zero new
  datagram messages, zero broadcaster changes (the lossy leg fixed is
  relay→viewer).
- **Extended adaptive buffering**: a resilient `PlayoutController` profile —
  clamp **[150, 2000] ms**, seed 500 — plus wider reorder-buffer capacity
  and RTT-scale gap patience; the same adaptive formula, so a clean mobile
  link sits well under 1 s. Pacing/interpolation/tee machinery all unchanged
  by construction. Degrades gracefully against an old relay (buffer-only).
- **Manual toggle first** (own right-click toggle, persisted, default off;
  mode change = deliberate reconnect); auto-detection is a designed-but-
  deferred suggest-banner keyed off existing loss/jitter stats — never a
  silent flip.
- Observability: Delivery-mode overlay row + carrier counters, `/statusz`
  and Prometheus reliable-subscriber dimensions, a bottleneck-playbook row.
- **R17 interop**: reliable conversion happens at the pod serving the
  subscriber; origin→edge internal subscriptions stay datagram-based
  (in-cluster links are effectively lossless) and the `delivery` param is
  never propagated upstream.

**Non-goals**: FEC and NACK/ARQ (rejected in the survey), auto-switching in
v1, broadcaster-side anything, per-viewer quality adaptation, audio (R15 —
one-paragraph amendment there when it lands), DVR/rewind.

**Status**: designed 2026-07-18 (chunks X1–X6 with per-chunk acceptance
criteria); **X2–X5 implemented 2026-07-18** — wire type 0x0A
(`TypeReliableCarrier`), relay carrier drain + per-GOP rotation, viewer
stream-kind dispatch + resilient profile, the toggle, and full observability;
automated gates green on both Go modules and the app. X1 (netem baseline +
three-engine browser spike — needs real browsers/hardware; implemented ahead
of it as a recorded deviation, see docs/24 "Implementation status") and X6
(verification + tuning, incl. the real-phone LTE session) done 2026-07-19 —
the lossy-network behaviour this mode exists for is not CI-reachable (the R20
E2E runs a clean loopback link with zero loss and default datagram delivery).
User
decisions anchoring scope: reliable-streams + extended-buffer mechanism;
~2 s adaptive latency budget; manual toggle first.

---

## R20 — E2E testing in CI

**Goal**: a GitHub Actions pipeline that proves, before a release ships,
that streaming actually works end-to-end — a real browser viewer decodes
and renders real frames published through the real relay binary — in both
**single-pod and cluster-mode** relay configurations. A regression that
breaks streaming should fail checks on the release PR, not be discovered
after the homelab auto-deploys the release.

**Why**: every automated gate today stops below the browser. `go test
-race` runs real in-process WebTransport servers, and
`gawk-broadcast/internal/engine/relay_integration_test.go` even builds +
runs the actual `gawk-server` binary and publishes a committed H.264
fixture through the native engine — but nothing anywhere executes
WebCodecs or a browser's WebTransport stack (the app's vitest suite is
jsdom), which is exactly where field regressions keep surfacing: nearly
every recent roadmap item carries a "manual browser verify pending" tail.
Meanwhile deploys are automated cluster-side on release, so a broken
release reaches the homelab unattended. R17 additionally left the
kind/k3s two-pod smoke as a pending manual drill
([docs/22](docs/22-relay-scale-out.md) "Verification plan") — the cluster
tier here automates it. The repo being private makes CI minutes billable
(2,000 free/month), so the pipeline is designed to a minutes budget.

**Scope sketch** (full design in
[`docs/25-e2e-testing-in-ci.md`](docs/25-e2e-testing-in-ci.md)):

- **Tier 1 — single-pod browser E2E on every PR**: real relay with
  `-dev-cert`, real video published by a new **`gawk-pubsim`** CLI (the
  native engine replaying the committed H.264 fixture on loop — the
  `relay_integration_test.go` pattern as a standalone tool, which also
  makes the manual `gawk-loadgen` drills self-contained), and the
  **production viewer page in headless system Chromium** via
  playwright-core (the `gawk-app:verify` skill's recipes), TLS solved by
  `cert_hash_hex` → the app's existing `serverCertificateHashes` support.
- **Success signal = the viewer's own R9 diagnostics JSON** (captured via
  the `clipboard.writeText` stub precedent), with **flow-shaped
  assertions** sized for a contended 2-core runner — frames received /
  decoded / rendered, no sustained stalls, ≈0 loopback ingress loss —
  plus a composited-screenshot non-black check; never fps ceilings or
  latency numbers.
- **Tier 2 — cluster-mode E2E on release-please PRs only** (user
  decision; `workflow_dispatch` escape hatch): fresh pinned **kind**
  cluster per run, the real chart with `replicas=2` +
  `config.clusterMode=true` + NodePort over kind `extraPortMappings`
  UDP (`kubectl port-forward` is TCP-only), `gawk-pubsim` + ~12
  `gawk-loadgen` sessions to spread across both pods, and per-pod
  `/statusz`/metrics assertions proving the origin/edge split — the
  automated successor to docs/22's pending two-pod smoke. Release-please
  refreshes the release PR per main merge, so this still re-runs against
  each merged change while a release is pending.
- **Budget guardrails**: concurrency cancel-in-progress, hard
  `timeout-minutes` caps, no push-to-main runs (every change arrives via
  a PR and the release PR re-checks the aggregate), measured minutes
  recorded with a trigger-narrowing (never assertion-thinning) fallback.
- **Flake policy**: both tiers land advisory, flip to required after a
  clean burn-in; every flake is a root-caused findings entry.
- **Browser-broadcaster tier is a pre-registered droppable stretch**
  (Z5): `getDisplayMedia` automation spike (`--auto-select-desktop-
  capture-source` → Xvfb headful → injected `BroadcastMediaSource` hook)
  with kill criteria — a documented rejection is a valid completion.

**Non-goals**: replacing the hardware-bound manual verifies (gaming-PC
hardware encode, iPhone native fullscreen — no CI runner has that
hardware, or a GPU at all); performance/latency benchmarking (shared
runners are far too noisy — functional "does it stream" only); the
homelab-only drills (conntrack flush empiricism, ECMP/MetalLB behavior —
kind has none of that physics); the 200-viewer scale proof (stays a
manual drill); Firefox in v1 (deferred with a recorded revisit-if);
CI-driven deploys (locked decision: CI publishes, the cluster deploys
itself).

**Status**: Z1 done + Z2/Z3 implemented 2026-07-18, Z5 implemented
2026-07-19 (chunks Z1–Z5 with
per-chunk acceptance criteria — `Y` is R18's, claimed by the same-day
docs/23 design). The Z1 spike verdict: **hash-pinned WebTransport works in
headless Chrome as-is** (no SPKI flag, no Xvfb). Test-the-test passed
locally (publisher killed / wrong ID both go red), and the whole tier-2
flow was rehearsed on a local kind cluster — executing docs/22's pending
two-pod smoke (origin/edge split proven from per-pod `/statusz`, browser
viewer green against the cluster). **Both tiers are now green in real CI**:
tier-1 `e2e` on every PR, and `e2e-cluster` on the 2026-07-18 release PRs
(runs 29659639321 / 29659067892 — Z3's green-on-a-release-PR acceptance met;
step 18 asserted the origin/edge split, browser viewer green). The Z5 spike
verdict: **the browser broadcaster works headless too, via tab capture** —
`--auto-select-tab-capture-source-by-title` against a harness-owned
animated tab (headless *screen* capture grants but delivers black frames);
a second tier-1 step publishes from the production broadcaster surface with
the encode funnel asserted from its own diagnostics, ~17 s wall locally.
Pending: the
Z4 burn-in → required flip — plus a re-run on the new self-hosted `ioio-k8s`
runners, since the CI runner migration landed 2026-07-19 after those green
runs (which were on GitHub-hosted runners), and the Z5 step's first CI
runtime measurement. See
docs/25 "Implementation status & findings".
User decisions anchoring scope: cluster-mode
verification on release-please PRs only; free-tier CI minutes as a
design constraint, held by trigger scoping rather than assertion
thinning.

## R21 — Relay DVR ring buffer for resilient mode

**Goal**: make resilient mode ride out a multi-second connectivity stall
with **no freeze and no lost frames**, by giving each broadcast a short
(2–3 s, configurable) ring of itself on the relay and serving every
resilient subscriber from its own cursor into that ring. Pre-registered
success criterion: a viewer with a 3 s playout offset survives a **2 s
total blackout** with zero discarded frames, given ≥3× recovery
bandwidth.

**Why**: R19 shipped the viewer half of the trade — a deep adaptive
playout buffer — but not the relay half, so the mode only survives *loss
and jitter on a connected link*, not an actual outage. The 2026-07-22
paired capture (BUGS.md) showed why: the viewer's buffer is made of
*delay*, not of pre-fetched data, so during a stall it needs precisely
the frames captured during that stall — and the relay destroys exactly
those, first at the 500 ms `CarrierWriteTimeout` and then in docs/24
finding 17's dead-GOP purge. Both are right for live-edge delivery and
fatal for a mode whose premise is that late frames are fine. Deepening
the viewer buffer alone does not fix it: it *relocates* the freeze to
after the outage and adds permanent latency. The capacity was never
missing (the per-subscriber queue is already ~2.6 s); what is missing is
keyframes inside that window and any notion of where each subscriber is
in the stream.

**Scope sketch** (full design in
[`docs/26-relay-dvr-buffer.md`](docs/26-relay-dvr-buffer.md)):

- **One ring per broadcast, cursors per subscriber** — one copy of the
  bytes, N readers; also makes fan-out O(1) instead of O(subscribers).
- **The ring stores GOPs**, not loose datagrams: a cursor must be able to
  start, and the only decodable start is a keyframe. Replay of a GOP is
  byte-identical on the wire to a live one, so **zero wire changes** and
  almost no viewer changes.
- **Falling off the tail is the only frame loss the mode has** — the
  design converts "stalls over 500 ms lose frames" into "stalls over the
  ring window lose frames". It moves the cliff; it does not remove it.
- **The buffer must strictly exceed the stall**: covering a stall `S`
  with buffer `B` needs burst bandwidth `B/(B−S)` × bitrate, so 2 s of
  buffer cannot cover a 2 s stall at any bandwidth. Per-subscriber
  catch-up ceiling (default 2×) keeps one recovering viewer from taking
  the pod's whole egress budget.
- **Audio joins the ring** behind its own flag — a partial reversal of
  docs/20 field finding 5, gated and measured, because a video-only DVR
  fixes the picture and leaves the sound full of holes.
- Health becomes "is the cursor advancing?", not "is it at live?", or
  the existing eviction thresholds start killing healthy viewers.
- Mode off ⇒ byte-identical; the ring is allocated lazily and freed with
  the last DVR subscriber.

Chunks **DV1–DV6** (every single-letter prefix A–Z is taken). Designed
2026-07-23; DV1–DV5 implemented the same day, automated gates green; DV6
on-hardware verification pending.

---

## R22 — iOS native fullscreen via MSE

**Goal**: the iPhone fullscreen button shows real native fullscreen video —
not the silent no-op it is today, and not the black native player R16's
MediaStream tee produced. An iPhone viewer taps fullscreen and gets the live
stream in the system player (landscape, chrome-free); exiting returns to the
inline viewer seamlessly. Desktop/Android/iPad untouched; zero
server/wire/broadcaster changes.

**Why now**: R16 shipped the device gate, the tiered `useFullscreen`, the
hidden `<video>`, and the Feature Gates overlay — but its native tier
(`VideoTrackGenerator` → MediaStream → `<video>`) showed **black** across three
on-device passes, and the pre-registered verdict rejected it (docs/21 U4;
pseudo-fullscreen ships). R16 had also rejected MSE up front as survey option C
("an fMP4 muxer fights the sub-500 ms target; too heavy for a fullscreen
button"). A real-iPhone spike (2026-07-23) inverted that: a
`ManagedMediaSource`-backed `<video>` **presents real frames** under
`webkitEnterFullscreen` where a MediaStream is black — because the native
player accepts standard buffered media, not a locally generated track. MSE is
now the *only known-working* native-fullscreen path on iPhone.

**Scope sketch** (full design in [`docs/27`](docs/27-ios-mse-fullscreen.md)):

- **Parallel, not primary** (user-confirmed 2026-07-23): the WebCodecs/canvas
  inline path stays byte-identical (sub-500 ms live-edge, R12 pacing +
  interpolation, R5 metrics all preserved on iPhone); MSE feeds a *second*,
  fullscreen-only `<video>`, so its buffered latency is confined to the native
  player. MSE-primary-on-iOS was rejected (it would surrender all of that
  everywhere on iPhone).
- **Fork upstream of the decoder**: a worker-side fMP4 muxer consumes the
  reorder buffer's release stream (the encoded frames that feed the decoder)
  plus the `DecoderConfig`, and hands fMP4 to a `ManagedMediaSource`. That
  upstream fork — vs. R16's downstream presented-frame tee — is *exactly why*
  MSE renders and the tee did not. Handles both wire formats (AVCC browser +
  Annex-B native); no B-frames ⇒ trivial fMP4 timing. Zero
  wire/server/broadcaster change.
- **Reuse the R16 scaffolding, delete its tee**: the gate, tiers,
  `presentationVideo` seam, hidden-`<video>` rules, and `NativeVideoFullscreen`
  feature gate all survive; only tier-2's *source* changes from MediaStream to
  MMS. R22 deletes `TeeRenderSink`/generator/MediaStream wiring — the cleanup
  R16's U4 verdict left pending in BUGS.md.
- **Interpolation**: retained for all inline + CSS-pseudo-fullscreen viewing;
  the native player shows real encoded cadence (synthesized frames are never
  encoded). "Good to have, not must have" — satisfied for normal viewing.
- **CI-provable in Chrome**: the muxer's fMP4 plays in Chrome's `MediaSource`
  (R20 tier-1 harness), so muxer correctness becomes a browser gate; only the
  iPhone-native presentation stays manual (spike-confirmed). H.264-only in v1
  (a VP-codec broadcast probes false on iPhone → CSS pseudo-fullscreen).

Chunks **MF1–MF5** (two-letter prefix — A–Z taken). Designed 2026-07-23,
spike-confirmed on iPhone the same day; **MF1–MF4 implemented 2026-07-25**
(+ MF5's observability/docs half; the R16 tee is deleted and the muxer's
output is CI-proven to play in Chrome `MediaSource` via
`e2e/run.mjs --muxer-check`). **Four on-device passes on 2026-07-26**
confirmed real video **and** audio in native fullscreen: passes 1–3 fixed a
missing LIVE badge/`duration=Infinity`, WebKit pausing on underrun instead of
recovering, and iOS 18.7 refusing Opus-in-MP4 through `ManagedMediaSource`
(fixed with a worker-side AAC-LC transcode tier), plus revised the root cause
of buffered holes (a video sample-duration bug, not MMS parking); pass 4 found
and fixed a regression where `pump()` deadlocked priming appends on MMS
`streaming`, blanking the tier for a whole session. Still open: the ~100 ms
live-edge cushion that structurally cannot grow, no stall watchdog on the
presentation element, unmeasured steady-state MMS parking, and 20+ s of media
buffered on the phone (tracked in BUGS.md) — a further on-device pass is
pending; see docs/27 "Implementation status & deviations".

---

## R23 — Terms & conditions / usage terms

**Goal**: `gawk-app` states the terms under which the deployment may be used,
and both surfaces make them reachable. A broadcaster acknowledges them once
before their first broadcast; a viewer can read them from any surface without
a click-through gate. The operator can replace the text for their own
deployment without forking the app.

**Why**: the platform relays whatever is on a broadcaster's screen to whoever
holds the join code — today with no stated rules, no stated retention
position, and nothing telling an operator's friends what is and isn't
acceptable to stream. Join-by-code UX (no accounts, no login) is a deliberate
product decision, so the terms have to work without an identity to bind them
to. This is also the first item whose content is partly **not** a technical
artifact: the default text is a writing task, and the operator's own text is a
deployment concern.

**Scope sketch**:

- **A terms surface**: a `#/terms` hash route in the production UI (R6 design
  system, monochrome/restrained, readable long-form typography), linked
  unobtrusively from the landing page and from the broadcaster's settings
  panel; the viewer surface links it from the "⋮" menu (docs/24 finding 9's
  bottom-bar entry point) rather than adding chrome to the cinematic view.
- **One-time broadcaster acknowledgment**: shown before the first broadcast
  start, persisted in `localStorage` under the existing `gawk:*` key
  convention (`gawk:terms-accepted-<version>`), re-prompted when the terms
  version changes. Broadcasting is the action with consequences (you are
  publishing your screen), so it is the action that carries the gate.
  **Viewers are not gated** — a join link that opens a modal instead of the
  stream is the friction R1/R6 spent their design budget removing.
- **Operator-customizable text**: shipped default content plus a
  deployment-level override, so a self-hosted operator states their own rules.
  The mechanism is a design question (below), not decided here.
- **Content the default text has to cover**: acceptable use (what you may
  stream), that broadcast content is relayed to anyone holding the code, that
  the relay does not record or persist media (true today — the relay caches a
  keyframe, and R21 would add a seconds-deep ring; both are in-memory and
  short-lived, and the text must stay accurate if R21 lands), no warranty /
  self-hosted "as is" positioning, and the operator's contact point.
- **Non-goals**: accounts, signature capture, or any server-side record of
  acceptance (there is no identity to attach it to — R2 non-goals stand); a
  cookie banner (the app sets no cookies and does no analytics); per-viewer
  legal gating; localization beyond English in v1.

**Key design questions** (for the design doc):

- **How the override reaches the app.** The frontend is a static nginx image,
  so the candidates are a build-time env var (rebuild per operator — wrong for
  a chart-installed image), a runtime `config.json` fetched on boot and mounted
  from a ConfigMap via the existing `gawk-app` chart, or a Markdown/HTML file
  served alongside the SPA. The chart already has a values surface; a
  ConfigMap-mounted document is the obvious shape, but the boot-time fetch
  interacts with the app's current zero-network-before-connect startup and
  needs a fallback when it 404s.
- **How the terms version is defined** (so acknowledgment re-prompts on
  meaningful edits but not on typo fixes) — an explicit version field in the
  content document rather than a content hash, most likely.
- **Whether the acknowledgment blocks or annotates.** A blocking modal before
  the first `getDisplayMedia` call is the strong form; a persistent inline
  notice on the broadcaster surface is the weak one. This interacts with R13's
  "no settings change ever restarts the stream" ergonomics and with the
  broadcaster's connect-before-picker ordering (R11) — the gate belongs before
  connect, not between connect and picker.
- **Whether the native broadcaster (R14) needs the same acknowledgment.** It
  publishes to the same relay under the same operator's terms, but it is a
  binary you run on your own PC, outside the deployment. Probably a one-line
  reference in its GUI + README rather than a gate; decide explicitly.

**Status**: designed 2026-07-24 (chunks TC1–TC5) — full design, decisions,
and the default terms text in
[`docs/29-terms-and-conditions.md`](docs/29-terms-and-conditions.md).
**TC1–TC5 implemented 2026-07-24**; automated gates green (gawk-app tsc + 765
vitest tests + oxlint + build, helm lint/render, gawk-broadcast vet + gofmt +
app tests + GUI build), manual browser verify pending — see the doc's §10.
Owner decisions locked: **Finnish governing-law one-liner** (no
explicit forum clause); **no hard age gate** — the text states 18+ with
under-18 parental/guardian consent, nothing recorded; **monitoring posture
reserves broad rights *and* states current practice** (broad
monitor/analyze/record/block/remove discretion, plus a factual "as currently
operated, no persistent media recording — not a warranty"); **English only**.
Frontend-only (zero server / wire / broadcaster-protocol change): a `#/terms`
route + bundled default text, a one-time *blocking* broadcaster acknowledgment
before the first connect (viewers never gated), and operator customization via
the existing runtime `config.js`/ConfigMap plus an optional
sanitized-HTML body override. The text is a **protective template written to
the operator's priorities, not legal advice** — the doc carries that caveat
and reproduces it in the chart README. The native broadcaster (R14) gets a
one-line reference + link, not a gate.

---

## R24 — Broadcaster capture & audio guidance

**Goal**: the broadcaster surface tells a first-time streamer *what to pick in
the share picker and why*, in a few short lines they read once — **whole
screen vs. a single window**, and **how to actually get audio through**. Today
both are tribal knowledge: the UI offers the browser's picker and says nothing,
so a broadcaster picks a window, alt-tabs out of their game, and streams a
frozen rectangle — or ticks "Enable audio", picks a window, and gets silence
(or a broadcast that refuses to start at all).

**Why**: these are the two most common self-inflicted broadcast failures, and
both are *documented* — in `CLAUDE.md`, in
[docs/20 field finding 1](docs/20-system-audio.md) — nowhere the person
starting a broadcast will ever look. The facts are settled; what's missing is
that they reach the surface where the decision is made. It is also the cheapest
possible follow-up to R15: the audio path's dominant failure mode is not a bug
we can fix in code, it is a picker choice made without information.

**Scope sketch** (no design doc yet — it should get one if it grows past
static copy):

- **Whole screen vs. window** — whole screen is the recommended default:
  exclusive-fullscreen games are frequently *not* capturable as a window, and
  a window share stops updating (or shows nothing) the moment the game is
  alt-tabbed, minimized, or renders through an overlay. Window share is the
  right pick when the broadcaster deliberately wants to show one app and keep
  the rest of the desktop private.
- **How to share audio** — the two-step nature is the whole point: the
  broadcaster must enable audio in gawk's advanced settings **and** tick the
  picker's "Share system audio" / "Share tab audio" checkbox; the checkbox is
  what the OS actually acts on. Worth stating plainly:
  - audio is **experimental and off by default**, and the toggle applies at
    the **next broadcast start** (`getDisplayMedia` can't add an audio track
    without re-prompting — the one R13 live-apply exception);
  - **system audio is Chromium-on-Windows in practice**; Linux and macOS
    screen/window shares have no loopback source at all;
  - **a tab share carries tab audio everywhere** (internal mirroring, no OS
    loopback involved) — the reliable fallback, and the way to sanity-check
    that audio works at all;
  - Chromium's audio request is **all-or-nothing**: if the audio source can't
    start, the *entire* capture fails (`NotReadableError`). The pipeline
    already retries once without audio and reports `audioState:
    'unavailable'`, so the UI has a truthful signal to explain rather than a
    mystery.
- **Placement**: near the start-broadcast control (before the picker opens —
  after it, the advice arrives too late to act on) and echoed compactly in the
  advanced settings' audio row. Short, skimmable, dismissible; not a wizard,
  not a modal wall of text.
- **Reactive follow-up (small)**: when a broadcast ends up video-only after
  the audio retry, or capture dimensions suggest a window share went static,
  say so where the broadcaster can see it — the guidance is most useful
  *after* the mistake, not only before it.

**Non-goals**: platform detection heuristics that promise more than we can
verify; automating the picker (browsers deliberately don't allow it);
per-OS screenshot walkthroughs to maintain; re-litigating R15's audio
architecture — this item ships *words*, not pipeline changes.

**Status**: **designed + CG1–CG5 implemented 2026-07-24** (full design in
[`docs/30`](docs/30-broadcaster-capture-audio-guidance.md)); automated gates
green (gawk-app tsc/vitest/oxlint/build), manual browser verify pending
(needs Chromium on Windows + a no-system-audio OS + Firefox — owner-run).
Frontend-only; **zero server/wire/broadcaster-protocol/media-pipeline change**.
Reconciled with the sketch's staleness: R15 graduated the audio toggle away on
2026-07-23, so gawk always requests audio and the only step the user owns is
the picker's "Share audio" checkbox. Shipped as a **collapsed pre-start
"Sharing tips" disclosure** (never on the start path), **dismissible reactive
live notes** (audio-missing / window-share, gated on the real
`audioLaneSupported()` capability so Firefox is never nagged about audio it
can't have), a **compact settings echo**, and an **honest stats-overlay
audio-state** on unsupported browsers. An adversarial design review (self +
independent subagent) ran before implementation; its findings — chiefly that
Firefox surfaces `'no-track'`, not `'unsupported'` — are folded into the doc.

---

## R25 — Native broadcaster audio

**Goal**: a Linux broadcaster running `gawk-broadcast` publishes **system
audio** alongside their screen, and a viewer hears it in sync — with no
viewer-side and no relay-side change of any kind. Audio is on by default and
never costs a broadcast: a machine with no usable audio source publishes video
exactly as it does today, and says so.

**Why**: R15 built the audio feature; only the *browser* got a producer. The
wire messages (0x07/0x08), the relay's dispatch and config cache, the viewer's
decode → jitter buffer → AudioWorklet path, and nine field findings' worth of
hardening are all engine-agnostic and already shipped. docs/20 recorded this as
a non-goal *with the shape of the follow-up already written down* — "a
GStreamer audio chain (`pipewiresrc`/`pulsesrc` → `opusenc`) emitting the same
0x07/0x08 messages from the engine" — and even mirrored R15's golden vectors
into `gawk-broadcast`'s `wirecheck` ahead of need. This is that follow-up, and
it is a producer change and nothing else. Today the native broadcaster is the
one way to stream from Linux with hardware encode, and it is silent.

**Status (2026-07-27)**: NA1's spike answered every unverified fact on real
hardware, and **NA2–NA7 are implemented**. A native broadcast now carries
system audio by default: probed source cascade (`pipewiresrc` following the
default sink, then `pulsesrc`), Opus encoded in the same GStreamer child, muxed
into the same MPEG-TS, and stamped through the **same `ptsAnchor` as video** —
so relative A/V skew is zero by construction. Zero relay, wire, viewer and
`gawk-app` changes, as designed. `gawk-pubsim -audio` replays a committed Opus
fixture through the real engine, and a new tier-1 e2e pass has a real headless
Chrome decoding it (250 arrived / 250 decoded, `opus` 48000 Hz 2 ch) beside a
still-video-only broadcast. **NA8** — the on-hardware A/V run and the
`restricted-lowdelay` listening check — is the remaining work, sequenced after
R15's pending re-verification because `avSkewMs` is the instrument both need.

**Scope sketch** (full design in
[`docs/28-native-broadcaster-audio.md`](docs/28-native-broadcaster-audio.md)):

- **Capture is outside the portal.** The ScreenCast portal carries no audio;
  system audio comes from the **default sink's monitor** via PipeWire (which
  the portal already proves is present). The share picker stays video-only.
- **A probed source cascade**, `pipewiresrc` with `stream.capture.sink=true`
  first — because WirePlumber *follows* the default sink, so a headphone ↔
  speaker switch re-routes instead of erroring — then `pulsesrc
  @DEFAULT_MONITOR@`, then an explicit device. Same trial-then-believe pattern
  as the encoder cascade, but the audio trial pops no picker, so it runs
  **before** the portal handshake.
- **Encode stays in GStreamer** (Opus 48 kHz stereo, 20 ms, DTX off,
  128 kbps). Moving it into Go means cgo, which would put libopus headers on
  `gawk-pubsim`'s build path and break the CI harness's whole reason for
  existing.
- **One child, one pipe: audio is muxed into the existing MPEG-TS.** Verified
  on hardware by NA1: `mpegtsmux` takes `audio/x-opus`, carries it (PMT
  `stream_type 0x06` + `"Opus"` registration, PES `0xBD`, one access unit per
  PES, 20.0 ms PTS steps), and does **not** hold audio hostage to
  damage-driven video — with the video pad starved for 4.6 s, audio still
  arrived every 20.0 ms. The cost is teaching `internal/mpegts` one more
  shape; the prize is the next bullet.
- **One PTS anchor for both media** — the load-bearing sync decision. Both
  media share one PTS timeline, so one anchor maps both with one affine
  function and relative A/V skew is zero by construction, exactly as
  `performance.now()` gives the browser. A second pipe (the pre-registered
  fallback) would reintroduce a constant lip-sync bias nothing can measure.
- **Audio never fails a broadcast**: no source ⇒ video-only and say so; a live
  failure that names an audio element ⇒ drop audio and retry the same rung;
  audio is an **outer** cascade dimension, never a per-rung one (that would be
  18 attempts and a minute of startup).
- **The CI fixture becomes audio-capable** — a committed Opus fixture behind a
  default-off `gawk-pubsim` flag, so tier-1 exercises the real engine send path
  while keeping the existing no-audio assertion running.

Chunks **NA1–NA8** (two-letter prefix; A–Z claimed). Designed 2026-07-23;
**NA1 done 2026-07-27** — two runs on a Debian 13 / KDE machine via a
self-contained tester script (`gawk-broadcast/scripts/na1-audio-spike.sh`),
written so someone with a Linux box and no context can run one command and send
back one tarball. It confirmed the muxing decision rather than overturning it,
closed both of the design's unverified risks (`stream.capture.sink` forwarding
and `@DEFAULT_MONITOR@` resolution — and all six probed source spellings
captured real system audio), showed candidate 1 surviving a mid-recording
default-output switch, and pinned the Opus-in-TS control header to real bytes:
it begins **`7F E0`, not `FF E0`**, because the spec's 11-bit prefix holds
`0x3FF` — ten ones, not eleven. NA4's fixture is committed at
`gawk-broadcast/internal/mpegts/testdata/`. NA2–NA8 not started.

**Sequencing note**: the manual A/V pass should follow R15's pending hardware
re-verification. The lip-sync criterion is measured with `avSkewMs`, which only
became a lip-sync metric in docs/20 field finding 9 (before it, it read over
2000 ms on a healthy session) — and that fix has not had its own field pass
yet. Debugging a new audio lane through an unverified instrument would indict
the wrong half.

---

## R26 — Quick-start broadcast links

**Goal**: a link that lands you at the share picker. Bookmark it on the gaming
PC, or embed it on another page/tool, and going from cold browser to live costs
**one click** instead of four — with quality settings carried in the URL rather
than chosen in a panel every time.

**Why here**: pure UX polish on top of a feature set that is now complete, and
the cheapest item on the roadmap by a wide margin — frontend-only, zero
server/wire/protocol change, four existing seams (`parseRoute`,
`broadcastSettingsStore`, `BroadcasterScreen.beginStart`, the R23 terms gate)
carry all of it. Nothing else depends on it, so it can slot in whenever.

**The constraint that shapes everything**: `getDisplayMedia` requires
**transient user activation**, so no link can reach zero clicks — a fresh
document has no activation and navigation does not carry it across documents.
`media/capture.ts` already records this the hard way (the R15 finding-1 comment
explaining why the video-only retry usually cannot re-prompt). R26 therefore
removes every click that is *not* the capture gesture, and every decision:
the "Start a stream" click, the settings-panel visit, and — where already
satisfied — the terms and secret prompts.

**Scope sketch**:

- **Query grammar on the existing route**, in the hash:
  `#/broadcast?start=1&res=720&fps=30`. The fragment is never sent to the
  server and never appears in a `Referer`. `parseRoute` splits the query off
  before matching, which also fixes a latent bug — `#/view/<id>?utm_source=…`
  currently bounces to the landing page.
- **The grammar can express nothing the settings panel cannot**: `res`, `fps`,
  `hw`, `bitrate` (Mbps), `codec`, each validated against the *imported*
  vocabulary from `media/ladder.ts` / `probe.ts` / `types.ts`, so there is no
  second list to drift. Unknown or invalid params are ignored with a quiet
  note, never fatal — a link is hand-authored and long-lived.
- **A dedicated minimal surface** when armed: brand, one button, one line of
  what will happen. It calls the existing `beginStart` and nothing else, so
  reclaim→mint, `StartError.phase` handling and the LIVE stage stay
  byte-identical. A bare `#/broadcast` renders exactly as today. **Minimal ≠
  tipless**: R24's sharing tips still render when undismissed, since they are
  advice about the very next action (which surface to share, ticking "Share
  audio" *in the picker*) and an armed link is exactly the flow that reaches
  that picker with the least context.
- **Link settings are a session-only override** — applied to the store without
  touching `localStorage`, so a bookmarked 480p "quick share" link can't
  silently rewrite the 1080p default used for gaming. A manual change during
  the session still persists.
- **Gates move ahead of the button, never away**: an armed link with unaccepted
  terms opens the R23 modal on load, and its "Agree & continue" click *is* the
  capture gesture. On a secret-required deployment the prompt is skipped when a
  secret is already stored (a wrong one then fails at connect, recoverably).
- **A "Copy quick-start link" builder** in the settings panel, emitting only
  non-default values. A URL grammar with no UI is a feature only its author
  can use.

**Decisions already locked with the owner** (2026-07-25, full table in the
doc): the publish secret is **never** carryable in a link (a link gets
bookmarked, synced, pasted and screenshotted — a credential must not inherit
that lifecycle); settings are session-only; the armed surface is dedicated, not
the existing card; and **no pre-connect on page load** — an abandoned bookmark
tab would otherwise hold one of the relay's 5 default broadcast slots for the
5-minute GC grace, so five stray tabs would lock out the deployment.

**Risk worth naming**: the activation window (~5 s in Chrome) already contains
**three** async stages before `getDisplayMedia` is reached — the R11 worker
boot and capability gate (`BOOT_TIMEOUT_MS` is 2 s, a hard worst case), the
WebTransport dial, and R13's `refreshMatrix()` probes. R26 doesn't add to it,
but a one-click surface is where a lost activation reads as "the link is
broken" — so click→picker becomes a measured acceptance criterion (< 2 s).
Which stage dominates is deliberately left to measurement; the doc ranks the
levers instead: **worker boot is the safest to pre-warm** (holds no relay slot,
allocates no encoder contexts), the dial cannot move (that is pre-connect,
rejected above), and **probing at load is the least attractive** despite being
the obvious one — it is precisely what OOM-crashed a tab on 2026-07-15, since
each pending `isConfigSupported` holds a real encoder instance. An
activation-specific "click again" recovery ships regardless.

**Non-goals**: zero-click autostart (browser-enforced; an operator can add
Chrome's `--auto-select-desktop-capture-source` on their own PC to drop the
picker *dialog*, never the click); a **stable bookmarkable broadcast ID** —
R17 requires a relay-minted resume token for all `/publish/{id}` claims so a
client cannot choose its own ID, and carrying that token in a link is a publish
credential; persistent channels remain R1's deferred item. Viewer-side link
params are a deliberate follow-up, not part of R26 — a join link is a *shared*
artifact whose parameters travel to other people's devices.

Chunks **QL1–QL6**. Designed 2026-07-25, not started —
[docs/31](docs/31-quick-start-links.md).

---

## R27 — Frame interpolation in live-edge mode

**Goal**: the "Frame interpolation (experimental)" toggle (R12 T4) works in
**live-edge** mode too, not only under paced playback. A viewer who turned
Paced playback off — the lowest-latency mode — can still get 30 fps content
presented at 60 fps, at a cost of a hold offset `H` of **about one source
frame gap** (≈33 ms at 30 fps), paid only while interpolation has something
to buy. Today interpolation is structurally unreachable there: mid-frames
need both endpoints in hand, live-edge presents each frame the moment it
decodes, so frame N+1 doesn't exist yet when N paints — ≥1 frame of latency
is the price of admission, and the design's job is making that price exact,
bounded, and conditional.

**Why**: interpolation + adaptive pacing is the viewer default, but the
live-edge opt-out currently forces an all-or-nothing choice — minimum latency
*or* interpolation. Adaptive at its floor adds ≥50 ms and grows with jitter
(clamp 350 ms) — a jitter envelope; the live-edge hold offset is derived from
the **frame interval** and never grows past a hard cap. On the ~50 ms
glass-to-glass reference path that difference is material. Feasibility was
investigated 2026-07-25: **feasible and small** — presenting frames at
timestamp slots with display targets is exactly what the T4 paced machinery
already does, so the change confines to the pipeline supplying targets in
live-edge, a small pure hold-offset policy, and stats/menu gating.

**Scope sketch** (full design in
[`docs/32-live-edge-interpolation.md`](docs/32-live-edge-interpolation.md);
mechanism revised in owner review from arrival-triggered to
timestamp-scheduled — the rejected variant is recorded in its Decision 1):

- **Timestamp-scheduled hold offset `H`**: in live-edge with interpolation
  active, each frame gets `displayTargetMs = ts + arrivalBaseline + H` — the
  same schedule shape and anchor adaptive mode uses (the baseline is already
  maintained in every mode) — and the **unmodified** T4 paced-sink machinery
  does the rest: slot presentation, early-upload, `midSlotMs` mid-blends.
  Blends land **timestamp-true** (source-timeline midpoints through one
  affine schedule), not at jittery arrival instants. `H` ≈ one median source
  gap, from a pure estimator, capped at `MAX_LIVE_EDGE_HOLD_MS = 67`; frames
  whose jitter exceeds `H` present ASAP (never worse than live-edge today),
  intervals whose next frame is late simply aren't interpolated — bounded
  latency with opportunistic smoothness, vs. adaptive's guaranteed
  smoothness with jitter-sized latency.
- **Variable game framerate is the designed-for case** (owner review): fps
  swings with GPU load, so `H` is a prediction committed one frame ahead —
  it **slews** toward the windowed median (never steps; the R12 rate-nudge
  lesson — video cadence only, audio is insulated by the fixed delay) with
  dual-threshold engage/disengage hysteresis + dwell so fps oscillating
  around a boundary can't flap the video timing, and the median shrugs off
  100 ms+ hitches. Both prediction-error directions degrade gracefully (too
  small ⇒ the interval isn't interpolated; too large ⇒ a few ms extra hold
  inside the cap), and blend *placement* stays exact regardless — mids are
  computed from both frames' actual timestamps, `H` only gates availability.
  Net effect: a **dips smoother** — engages in the ~20–40 fps heavy-load
  regime where sample-and-hold judder is worst, disengages near display Hz.
- **Zero latency when there's nothing to buy**: `H = 0` (pure live-edge,
  byte-identical) when no mid rAF tick fits (60 fps on a 60 Hz display),
  when the median gap exceeds the cap (≲15 fps content), and whenever the
  toggle is off; `H` is additionally capped by a low percentile of recent
  gaps so a 60 fps burst can never ask the sink to hold more than
  `MAX_HELD_FRAMES` (the docs/20 finding-2 failure shape). Release stays
  immediate — the reorder buffer is untouched; the sink is the only holder
  (≤2 frames).
- **One toggle, gate widened** — **accepted (owner decision 2026-07-25,
  docs/32 Decision 4)**: the existing menu entry + `gawk:interpolation` key
  govern both modes; `stats.interpolation` becomes capability-based and the
  ViewerScreen gate reduces to `stats.interpolation != null`. Accepted
  consequence: with interpolation defaulting on, turning Paced playback off
  lands on live-edge + `H` (≈1 frame) unless interpolation is also unticked.
- **A/V sync = a fixed ≈16.7 ms audio delay** (owner decision 2026-07-26,
  superseding the earlier schedule-coupled variant — docs/32 Decision 5
  records it): one 60 fps interval, applied on the audio-alignment side
  whenever the live-edge interpolation gate is open; the live `H` **never
  touches the audio schedule**. 16.7 ms sits below the audio rate trim's
  20 ms deadband, so every transition (toggle, engage/disengage) is
  absorbed silently — which deletes the slew-vs-trim sizing, engage-step
  absorption and finding-11 re-anchor coupling wholesale. Residuals are
  bounded and named: ≈ `H` − 16.7 audio lead when engaged (~16 ms at
  30 fps, imperceptible; exact on 120/144 Hz displays where 60 fps
  engages), ≈ 16.7 ms lag when disengaged; `avSkewMs` verifies, the
  constant is the knob.
- **Cost visible**: new overlay "Interpolation hold" row (live `H`); the
  `presentation` stat reports `paced-*` whenever targets are in effect while
  `playoutMode` stays `'off'`; `capToRenderMs`/`liveEdgeDriftMs`
  measurement-point caveat recorded (sampled at decode, exclude the sink
  hold).
- **Pre-registered kill criteria** (T4/T5 precedent): interpolated-interval
  rate under ~50 % on a clean link, side-by-side reading worse than plain
  live-edge, or added latency > 1.5× the median gap ⇒ remove/confine — a
  documented rejection is a valid completion.
- Viewer-client only: zero server/wire/broadcaster changes, zero new worker
  messages; paced/adaptive path byte-identical; resilient/Deep-buffer modes
  unaffected (they force adaptive); main-thread/2D/WebGL1 paths unchanged.

Chunks **LI1–LI4** (two-letter prefix; A–Z claimed): LI1 hold-offset policy +
pipeline targets (pure, test-first), LI2 gating + observability, LI3 fixed
A/V audio delay, LI4 verification + keep/kill verdict. LI3's hardware leg
and LI4 should follow R15's pending hardware re-verification — its formal
docs/20 pass, not `avSkewMs` finding 12, which is fixed.

**Status**: designed 2026-07-25; revised in owner review through 2026-07-26
(timestamp-scheduled mechanism; variable-fps slew/dwell policy; A/V sync
simplified to the fixed ≈16.7 ms audio delay; Decision 4 accepted);
not started.

---

## R28 — Advanced diagnostics & telemetry

**Status (2026-07-27)**: **TM1–TM8 + TM10/TM11 implemented**, automated gates green
in all four modules. **TM9 (Grafana) dropped** by owner scope decision — R9 M8
stays open. **Manual verification (docs/33 §6) is pending**; deviations are
recorded in [docs/33 §4.9](docs/33-telemetry-and-diagnostics.md). Everything is
**default off**: without a fleet telemetry key the relay sends no hello and
every client collects nothing, and both the relay and telemetry charts render
byte-identically to pre-R28 (asserted in CI).

**TM10 — dip episodes (2026-07-27, [docs/33 D16 + §4.10]
(docs/33-telemetry-and-diagnostics.md))**: an audit asked whether R28 as
shipped could answer *"why is this stream stuttering, and why does my viewer
framerate drop to 2 every now and then?"* — and it could not. The data was all
there, but every consumer collapsed a session to a **median** or a **single
last sample**, so a stream collapsing to 2 fps every twenty seconds diagnosed
as `healthy` (a test now pins that it no longer does). Six mechanisms hid it,
each defensible alone: funnel rules read medians; the rollup computed `p05`/
`min` that no rule read; 2 fps *is* the 500 ms GOP cadence and so sits under
the 1000 ms stall threshold by construction; `keyframe-gap-churn`'s ratio
diluted from ~1.0 inside a dip to ~0.02 across a session; the live projection
folded only the last sample of each batch and hysteresis then suppressed what
survived; and the client decimated 3 of every 4 ticks with no aggregation. The
fix adds **episodes** beside the percentiles rather than changing them — the
funnel ratios are untouched, and a test asserts dips cannot make them fire.

**Goal**: every broadcast and every viewer session records what actually
happened, automatically, into a store that answers three questions without a
human copy-pasting anything: *how is this stream going right now*, *what was
that specific viewer's experience*, and *how does this compare to the average*.
The headline consumer is **Claude, not a dashboard** — "the stream stuttered
last night, find out why" should start from data the machine can fetch and
narrow itself.

**Why now**: R9 named this and deferred it — "Client→server metrics push.
Browser clients can't be scraped… The copy-diagnostics-JSON button covers the
'get me that viewer's numbers' case. Deferred, not rejected — **revisit if
remote troubleshooting of friends' sessions becomes routine**"
([docs/13](docs/13-observability.md) Non-goals). It became routine. Every
field-finding cycle in R15 (twelve findings), R19, R21 and R22 ran on
hand-shuttled diagnostics blobs, and the ones that took longest — audio
finding 8's overflow/concealment latch, finding 12's `avSkewMs` over-report
(root-caused and fixed 2026-07-26) — are exactly the ones needing *history*
and *comparison across sessions*, which a single pasted 10-second window
structurally cannot give.

**Why it's cheap-ish**: the measurement work is already done. `ViewerStats`
(~80 fields), `BroadcastStats`, the native engine's `Stats`, the relay's
`RegistryStats`/`subscriberDetails` and R9's Prometheus families all exist and
are maintained; `lib/diagnostics.ts` already builds precisely the JSON blob
this item wants to send. R28 adds a **pipe, a store, and a query surface** —
not a measurement layer.

### Decisions locked with the owner (2026-07-26)

| Axis | Decision |
|------|----------|
| Architecture | A new **optional `gawk-telemetry` service**, **files-first**: gzipped NDJSON session artifacts on a PVC + DuckDB queried over them on demand. No relational schema, no migrations, no time-series DB to operate. Chart-gated, default off; a deployment that doesn't enable it is byte-identical to today |
| Retention | **14 days full fidelity**, then pruned — plus a **permanent per-session rollup** (a small summary row: peak/median funnel rates, stall count and duration, drift/latency percentiles, delivery mode, verdict). Trends survive forever at a size that never needs thinking about |
| Read surfaces | **All four**: an **MCP server with a `diagnose()` tool** (primary, machine-facing), a **plain HTTP JSON API**, a **minimal built-in web dashboard** served by `gawk-telemetry`, and the **Grafana dashboard deferred since R9 M8** |
| Collection | **Always on for every viewer and broadcaster, zero PII** — no IP addresses stored, coarse browser/OS class instead of the full UA string, no cross-broadcast identity or fingerprinting. The R23 terms text is updated to say so plainly |

### The load-bearing missing piece

`/statusz` already carries `subscriberDetails[].key`, a per-session random
handle for each subscriber — and **nothing ever tells the client its own key**.
So the relay's view of a viewer and that viewer's own view of itself are two
datasets that cannot be joined, which is precisely what "per-viewer experience"
requires. R28's first chunk is a relay-minted **correlation ID delivered to the
client** (new wire type — `0x0D` is the next free one; 0x0C is R21's
`TypeDeliveryAck`, whose join-time delivery is the template). Everything else
is downstream of that ID existing.

### Scope sketch

- **Collection is out-of-band HTTPS, not in-band WebTransport** — the expert
  call, stated so it isn't relitigated: telemetry must **outlive the transport
  it is reporting on**. The freeze cases are transport failures, and stats that
  ride the failing session die exactly when they get interesting. Out-of-band
  also allows `navigator.sendBeacon` on tab close/freeze and retry-with-backoff.
  The ingest is a **path on the existing frontend Ingress host** (`nginx-int`,
  cert-manager TLS already there) routed to the `gawk-telemetry` Service — no
  new LoadBalancer, no new DNS record, no CORS.
- **Batched and downsampled at the client**: the stats tick stays 500 ms for
  the overlays; reporting is coarser (~2 s) and flushed every ~10 s, gzipped,
  under a hard per-session byte budget. Arithmetic, because it is what justifies
  files-first: a sample is ~1.5 KB of JSON, so ~750 B/s/viewer, and NDJSON of
  near-identical records compresses ~10×. Ten viewers for two hours a day is
  ~5 MB/day stored, ~75 MB for the full 14-day window. A PVC and a prune job
  cover it; ClickHouse would be answering a question nobody asked.
- **All three clients report**: browser viewer, browser broadcaster, and the
  R14 native Linux broadcaster (a Go client — same envelope, same endpoint).
- **The relay reports its own side**: per-broadcast and per-subscriber session
  records emitted at close/GC (where the hub already folds counters), plus
  periodic snapshots, keyed by the same correlation ID. In cluster mode the
  serving pod owns the subscriber record; the origin owns the broadcast record.
  Prometheus keeps its job (fleet health, live graphs); telemetry owns
  per-session forensics.
- **The docs/13 playbook becomes code.** That symptom→signature→verdict table
  is already written and already correct; `diagnose(broadcast|session)` executes
  it and returns the *discriminating signals plus ranked verdict candidates* —
  not a raw dump. This is the difference between the AI use case working and it
  being a slower copy-paste: an 80-field × 200-sample dump is context
  incineration, a narrowed answer is a diagnosis.
- **A live operator dashboard is a first-class half of the item**, not a
  garnish on the machine-facing surfaces: one page listing every active
  broadcast with its broadcaster **and** each of its viewers, anything
  obviously wrong **highlighted before the operator clicks anything**, and
  severity — not recency — as the sort within the live group, so problems
  float to the top and a healthy fleet is a short quiet list. **Recently
  ended broadcasts render as a separate recessed group below** (owner
  decision), carrying their stored verdicts — so an empty fleet is honest
  *and* useful — with the grouping itself acting as precedence: a live
  `warn` always outranks an ended `bad`, because only the live one can still
  be acted on. It runs the **same rule engine**
  as `diagnose()` (two disagreeing truths about one stream would be worse than
  no dashboard) over a live window, with four states (ok/warn/bad/**unknown**)
  and a hard rule that an *absence* of telemetry is never painted as health.
  This is what an owner reaches for at 21:00 when a friend says "it's
  stuttering", and it earns its keep before any AI is involved.
- **Client numbers are self-reported; relay numbers are the anchor.** A verdict
  must never let a client's claim override a relay counter that contradicts it.
  Not a security posture (the trust model is a known operator) — a correctness
  one: a wedged viewer's self-report is the least reliable evidence in the
  system, and it is exactly what a wedged viewer sends.
- **Never on the media hot path.** Collection is idle-time work with a byte
  budget; a failing or absent ingest endpoint is fire-and-forget and must be
  invisible to playback. If telemetry can degrade a stream, the item has failed.

### Key design questions (answered in [docs/33](docs/33-telemetry-and-diagnostics.md))

- **Ingest hardening**: this is the system's first *unauthenticated inbound
  write surface* (the relay only accepts media from token-holders). Body size
  caps, per-IP rate limiting at the ingress (using IPs without storing them),
  a per-session budget, and whether the relay-minted correlation ID doubles as
  a weak ingest token — it is already unguessable and already scoped to a live
  session.
- **The rollup schema**: what a permanent per-session summary must contain to
  answer "is p95 viewer experience better than a month ago" without the raw
  window. Chosen once, kept forever — the one place a schema decision is
  genuinely costly to revise.
- **Artifact layout and GC**: partitioning (by day / broadcast / session), so
  DuckDB can prune by path instead of scanning, and so the 14-day prune is a
  directory delete.
- **Whether MCP is a mode of `gawk-telemetry` or a separate binary**, and how
  it authenticates from wherever Claude runs.
- **Own dashboard vs Grafana division of labour** — both were asked for, so the
  doc should say which question each answers rather than building the same view
  twice.
- **Terms wording** (R23): the current text's factual "no persistent media
  recording" stays true — telemetry is metrics, not media — but silence about
  metrics collection is not good enough for an always-on policy.

### Non-goals

- **No media recording**, and nothing that makes R23's statement untrue.
- **No PII**: no IP storage, no full UA strings, no viewer identity across
  broadcasts, no fingerprinting. Coarse browser/OS class is the ceiling.
- **Not a Prometheus replacement.** Fleet health, live graphs and the M8
  dashboard stay Prometheus's job; R28 is per-session forensics beside it.
- **No OpenTelemetry / distributed tracing** — docs/13's stance stands.
- **No alerting or paging rules** for a hobby stream.
- **No hosted SaaS export.** Viewer telemetry stays in the homelab; that was
  the whole point of self-hosting.
- **No sampling or opt-in gating** — the owner chose always-on, and an opt-in
  scheme reliably lacks data from the one viewer having the problem.

### Named risks

- **Context blowup** — the failure mode this item exists to prevent, reachable
  by building it carelessly. If the MCP tools hand Claude raw samples, R28 is a
  regression against copy-paste. `diagnose()` narrowing is a hard requirement,
  not a nicety.
- **A new public write endpoint** on a deployment that currently exposes only
  UDP 4433 and static files.
- **Storage growth** if the byte budget or prune job is wrong; the arithmetic
  above is comfortable, an unbudgeted 60-viewer stress test is not.
- **Verdicts that are confidently wrong.** The playbook was written for a human
  reading it with judgement; as code it will be believed. Verdicts must carry
  the signals they rest on, and rank candidates rather than assert one.

Chunks **TM1–TM9** (two-letter prefix; A–Z claimed): TM1 correlation ID
(wire + relay + client plumbing), TM2 client collectors (browser viewer +
broadcaster, native engine, zero-PII envelope, R23 terms update), TM3
`gawk-telemetry` service (ingest, validation, NDJSON writer, retention, chart —
default off), TM4 relay-side session records incl. cluster-mode attribution,
TM5 rollups + DuckDB query layer, TM6 HTTP JSON read API + the `diagnose()`
engine (docs/13 playbook as code), TM7 MCP server, TM8 the live operator
dashboard, TM9 the deferred R9 M8 Grafana dashboard. TM1→TM3 are the
dependency spine. **Two chunks carry the item's value and neither is
droppable**: TM6 makes it work for the machine, TM8 makes it work for a human
during a live stream. **TM9 is the droppable one** — trends can wait, a
stuttering broadcast cannot.

**Status**: designed 2026-07-26 —
[docs/33](docs/33-telemetry-and-diagnostics.md); TM1–TM8 implemented the
same day, TM10 (dip episodes) + TM11 (configured target) on 2026-07-27,
automated gates green in all four modules; TM9 (Grafana) dropped
by owner scope decision (R9 M8 stays open); manual verification pending.
The design doc
refines two things sketched above: **DuckDB is a query option, not a runtime
dependency** (all first-class endpoints are plain Go over rollups + session
files, which keeps the service cgo-free — docs/33 D11), and **the relay is
scraped rather than pushing** (no outbound HTTP client, no telemetry queue in
the process that carries every broadcast's hot path — D5, with the
sub-scrape-interval blindness recorded as an accepted cost).

---

## R29 — Forward parity for live-edge delivery

**Goal**: a live-edge viewer on a lossy link decodes essentially every frame
the broadcaster sent, at unchanged latency, without switching to Resilient
mode and paying its 0.5–2 s buffer. Two parity chunks per delta frame
(`k = 2`) generated by **both** producers, filtered **per subscriber** by the
relay, paired with a configurable **per-GOP frame-loss allowance** (default 1).

**Why**: this is the first item found by R28 telemetry rather than by hand,
and the numbers are the argument. Viewer session `8591c54d` (Firefox/macOS,
datagram delivery) measured **24.2% of frames arriving incomplete** and only
**18.5% reaching the decoder**, with `reorderGapResyncs` at 1.94/s against
1.99 keyframes/s — ~97% of GOPs broken. The relay's own view of that
subscriber was `dropped: 0`, `sendErrors: 0`, `keyframesDropped: 0`, and leg A
ingress loss 9 frames in 28,376. The relay sent every byte; the frames died in
flight.

The mechanism is an amplification chain: ~3% datagram loss × ~9 chunks/frame
⇒ 24% frame loss × ~20 deltas/GOP ⇒ essentially every GOP holed, and then
freeze-on-gap discards everything after the first hole until the next
keyframe. **A 3% packet-loss link becomes an 81% video-loss experience** — the
network destroys 24%, the viewer policy the remaining 57%. Freeze-over-
corruption (item 11b) is not malfunctioning; it was chosen when gaps were
rare, and at 24% frame loss its trade inverts.

Projected at the measured loss rate, `k = 2` with allowance 1 takes GOP
freezes from **99.6% → 0.26%** and decoded framerate from **8.3 → 42.7 fps**
of 42.9 attempted, for +22% on the broadcaster's uplink.

**Scope sketch** (full design in
[`docs/34`](docs/34-live-edge-forward-parity.md)):

- **RAID-6 style P/Q over GF(2⁸)** — MDS for `k ≤ 2` with 256-entry tables and
  ~100 lines per mirror, versus several times that for general Reed-Solomon at
  no extra recovery. `P` alone *is* the `k=1` code, and that **prefix
  property** is what makes per-subscriber `k` free: one computation at the
  maximum, each consumer taking a prefix. Hard guard at `n > 255`, where `g^i`
  wraps and the code stops being MDS.
- **Broadcaster-side generation, relay-side filtering.** The relay computes
  nothing. Relay-side generation was evaluated and rejected: it does not
  reassemble deltas today, `Registry.mu` is process-wide so GF work under
  `fanOutLocked` would serialize every broadcast on the pod, and an origin
  cannot know an edge's subscribers' `k`. Broadcaster-side keeps the relay a
  byte forwarder and the cascade unchanged; the cost lands on the
  well-provisioned leg (0.03% measured loss) and does not compete with the
  encoder, since parity is arithmetic over already-encoded bytes.
- **Per-subscriber is cheaper than a common setting**, not more expensive:
  CPU is per-frame and shared (fan-out already hands every subscriber the same
  slice), while egress is charged only to viewers who asked — ~86k vs ~8.6k
  extra sends/s on a 1000-viewer broadcast with 10% lossy viewers.
- **Live-edge only.** Resilient/Deep-buffer ride reliable carriers where QUIC
  retransmits, so parity is redundant and the relay suppresses it.
- **Per-GOP loss allowance** (default 1, `N=0` byte-identical to today):
  parity reduces how often a frame is unrecoverable, the allowance bounds what
  one costs. Neither substitutes for the other — the allowance alone barely
  moves clean fps, because it converts freezes into artifacts without reducing
  loss.
- **Two wire allocations**: `0x0E TypeParityChunk` (13 B — deliberately not 20,
  or a full-payload parity datagram would breach the 1200 cap) and
  `0x0F TypeRelayCapabilities`, which gates emission so a new broadcaster
  against an old relay stays byte-identical. Strict parsers forbid extending
  an existing message, and JS cannot read HTTP response headers, so the
  capability has to be its own in-band message.
- **Requested vs. active** everywhere in stats (the R19 "reliable requested /
  datagrams served" precedent), piped to R28 telemetry as typed rollup fields
  with a new `parity-ineffective` `diagnose()` rule whose action text
  distinguishes under-provisioned `k` from bursty loss — opposite responses.

**Open decision**: the default parity level (§5.2). Recommendation is `k=1`
by default with `k=2` in the viewer menu — the only option that helps by
default without charging the whole fleet the maximum.

**Named risk**: per-frame parity is exactly the scheme burst loss defeats. The
measurement says this link is i.i.d. — an i.i.d. model predicts 8.3 decoded
fps against a measured 7.96, while a burst model predicts 16.6 — but that is
one session, and it is the assumption most worth re-checking. Pre-registered
kill criteria in docs/34 §9; the response to bursty loss is Resilient mode,
never a larger `k`.

---

## R30 — Connection interleaving for live-edge delivery

**Status**: designed 2026-07-29
([docs/35](docs/35-connection-interleaving.md), chunks ST1–ST7); **ST2–ST6
implemented the same day** (owner instruction moved implementation ahead of
ST1's on-hardware experiment; deviations + the CI burst-threshold proof in
docs/35 §12), **ST1/ST7 on-hardware halves owner-pending**. **ST8–ST10
implemented 2026-08-13** (docs/35 §14): the leg-lifecycle correction —
orphaned legs are reaped via a viewer-minted `?owner=` token plus a 20 s
liveness lease, closing the 2026-08-03 BUGS.md leak.
This entry carried the evidence the design started from; docs/35 preserves it
(§1) and settles the design questions below — owner decisions 2026-07-29:
adaptive grow-only N sized from the measured per-frame datagram count (never
a bandwidth estimate), per-connection burst target **6** (headroom under the
measured ~8), engagement via auto-detect of the finding-4 loss signature plus
a manual tri-state toggle (default `auto`; no default-on fleet-wide). ST1 —
the end-to-end split experiment on the affected machine — gates everything
else and can fail (pre-registered kill criteria, docs/35 §10).

**Goal**: eliminate the burst-length datagram loss measured in R29 finding 4
**without adding latency and without lowering quality**, by splitting each delta
frame's datagrams across several WebTransport connections so that no single
connection ever sees a burst long enough to overflow.

**Why this and not the two obvious alternatives.** The loss is not a lossy
network in the usual sense — it is a threshold. Measured on the affected
viewer's own machine against the live fleet
([`docs/34`](docs/34-live-edge-forward-parity.md) finding 4, 2487 frames):

| chunks in the frame | 1–8 | 9 | 11 | 14 | 18 |
|---|---|---|---|---|---|
| chunk loss | **0.00 %** | 0.9 % | 3.8 % | 6.8 % | 8.5 % |

986 frames of eight chunks or fewer lost **not one datagram**. Past eight, loss
climbs with burst length. It lands on the *head* of each burst (index 2 worst at
8.7 %, zero from index 10 on), which is why parity — written last — loses
**0.00 %** while chunks lose 3.76 %, and why the last chunk of a frame is
effectively never lost. It is a buffer roughly eight packets deep evicting
oldest-first, **below anything JavaScript can reach**: leg A is clean, the relay
drops nothing, the receiver's drain rate is irrelevant (stalling it 10 ms every
25 datagrams moved loss 3.13 % → 3.14 %), and the WebTransport receive-buffer
attribute is inert on Firefox (finding 3).

So the lever is burst length, and there are exactly three ways to shorten it:

1. **Make frames smaller** — lower rung or bitrate. Works; costs picture
   quality.
2. **Pace the burst** — spread a frame's datagrams across its interval. Works;
   costs up to a frame interval of latency on the last chunk.
3. **Split the burst across transports** — each connection sees `n/N` chunks,
   sent simultaneously. Costs neither.

**Owner decision (2026-07-29): 1 and 2 are rejected. Minimal latency, maximal
quality.** Both trade away exactly what the product exists to deliver, so the
harder option is the right one.

**What makes 3 physically available** is finding 5: the bottleneck is
**per-connection**, not shared. Four simultaneous connections to the same
broadcast — 4× the aggregate traffic through the same host and path — cost about
10 % more per-connection loss (3.55 % → 3.90 %), nowhere near proportional. Each
connection has its own headroom. Split an 18-chunk frame three ways and every
connection carries six, under the measured threshold on all of them.

**Interleaving is the zero-latency form of pacing** — same mechanism (shorten
the burst any one connection sees), without spreading it in time. That is the
whole argument for paying its cost.

**Evidence and instruments** (all merged, re-runnable against a live broadcast):

- [`docs/34`](docs/34-live-edge-forward-parity.md) findings 2–5 — the full
  chain, including two conclusions that were withdrawn on measurement and why.
- `e2e/datagram-loss-profile.mjs` — reconstructs each frame's arrival set from
  `chunkIndex`/`chunkCount`/`parityIndex`, so loss is measurable **from the
  viewer alone, with no source anchor**. Produced the threshold and the
  head-of-burst profile. That property is not incidental — see the constraint
  below.
- `e2e/datagram-connection-scaling.mjs` — the per-connection vs shared test.
- Both need an origin the fleet's `-allowed-origins` accepts, and Playwright's
  Firefox: `serverCertificateHashes` refuses a `-dev-cert` relay (Mozilla bug
  1873263), so a local relay is not a substitute.

**Constraint the design must not spend: viewer-side self-measurability.**

Every number in this entry was obtained from a viewer, with nothing but the
bytes it received. That is possible because a `VideoChunk` header carries
`chunkIndex` **and `chunkCount`** — so a receiver knows how many datagrams a
frame was split into, and therefore what it is missing — and a parity header
carries `parityIndex` against a known `min(2, n)`. Expected and received are
both derivable on the spot. No relay counter, no broadcaster telemetry, no
clock alignment between two vantage points.

This is what made the investigation tractable at all. Findings 2 and 3 were
argued from counters measured at two ends and **both reached wrong
conclusions**; finding 4 settled it in one 100-second run because the frame
carries its own expectation. It is also what will decide whether R30 worked:
the acceptance test is this instrument reporting ~0 % where it now reports
3.8–12.6 %.

So the chunk→connection mapping must keep a viewer able to answer *"which
datagrams should have arrived, and on which connection?"* from the wire:

- **`chunkCount` must stay frame-global**, not per-connection. A receiver that
  only learns its own connection's share can no longer see what the frame as a
  whole was owed.
- **The mapping must be derivable by the receiver**, not merely known to the
  sender — otherwise per-*connection* loss attribution dies exactly when it
  becomes the thing worth measuring. A deterministic rule (e.g. `chunk i →
  connection i mod N`) with `N` discoverable satisfies this; an opaque or
  sender-chosen assignment does not.
- **Both instruments must still run after R30.** If they need updating for the
  new mapping, that update is part of the item, not a follow-up — a change that
  breaks its own measurement cannot be shown to have worked.

**Design questions the doc has to answer** (all decided in
[docs/35](docs/35-connection-interleaving.md) §4–§5, kept here as the record
of what was open when the entry was written):

- **How many connections, and fixed or adaptive?** The threshold is ~8 on this
  path and frames run to ~23 chunks, so N=3 covers observed sizes — but loss
  magnitude varied 3.8 % → 12.6 % on the *same* machine between sessions, so the
  design should key on burst length rather than on a loss rate, and consider
  adapting N to measured frame size.
- **Which connection carries what.** Keyframe streams (R8), parity (R29), audio
  (R15), and the control traffic that is not media at all — ClockMapping,
  ViewerCount, DeliveryAck, TelemetryHello — need homes. Parity's current
  immunity comes from being written last; on a split it should not land at the
  head of any connection's burst.
- **Primary-session semantics.** Session identity (R28's 0x0D token), R18 viewer
  count, R21 DVR cursor, R19 delivery negotiation and R17 resume are all
  per-session concepts today. One connection has to be primary, and the failure
  of a secondary must degrade rather than tear down.
- **How chunks map to connections** — round-robin vs contiguous blocks. With
  head-drop the position *within each connection's* burst is what matters, so
  the mapping is a real design variable, not a formality.
- **Relay cost against R17.** N× per-subscriber state (queue, drain goroutine,
  DVR cursor, carrier and keyframe streams), N× handshakes and keepalives,
  against a ~1000-viewer hot-broadcast target. This is the item's main expense.
- **Join cost and the R2 rate limiter.** N handshakes per viewer at join, into a
  per-IP limiter of 3/s burst 10, with rollout reconnect herds (R17 W6).
- **N independent congestion controllers on one path** — fairness and aggregate
  aggressiveness at scale; the N=4 test says they coexist on one link, which is
  not the same as saying 1000 viewers × N do.
- **Live-edge only**, like parity: Resilient and Deep-buffer ride reliable
  carriers where QUIC retransmits, so there is nothing to win there.

**Named risks**:

- **The core claim is a composition, not a direct measurement.** "Below eight
  chunks a connection loses nothing" plus "connections do not compete for that
  headroom" implies interleaving works — but nothing has yet split a real send
  side and measured it. The first chunk of the design must be exactly that
  experiment, and it must be able to fail.
- **The threshold is one path's property.** It held on the affected viewer, and
  that is the path that matters, but a fixed N tuned to it may not generalize.
- **Connection count is the scaling axis R17 spent an entire milestone on.**
  Multiplying it is the kind of change that is cheap at one viewer and expensive
  at a thousand.

**Non-goals**: capping frame size, pacing (both rejected above), and any change
to Resilient/Deep-buffer delivery.

---

## R31 — Telemetry UI v2: a purpose-built diagnosis SPA

**Status**: **TH1–TH11 implemented 2026-07-30**; an on-hardware pass against the
homelab fleet is owner-pending. Chunks **TH1–TH11**, in three waves.
Design: [docs/36](docs/36-telemetry-ui-history.md); what shipped and where it
deviates is [§9](docs/36-telemetry-ui-history.md#9-what-was-built-and-where-it-deviates).

R28 built a store and a query surface, and then wired a **live-only** page to
it. The dashboard consumes **two of the eight** read endpoints — `/live` and
`/v1/resolve`. Everything historical the service already stores *and already
serves* (`/v1/sessions`, `/v1/sessions/{id}` with its full timeline and every
event, `/diagnose`, `/compare`, `/v1/fleet`, `/v1/broadcasts`) is reachable
only by `curl` or by an operator with Claude Code pointed at MCP. The page is
excellent for the ten seconds after someone says "it's stuttering" and silent
ten minutes later.

Three of the gaps are **defects, not missing features**:

1. **`diagnose()` emits dead links.** It sets
   `DashboardURL = base + "#/session/<id>"`; the SPA has no router. Those URLs
   are serialized into every rollup row's `verdict` blob — and **rollups are
   permanent**, so the defect is being written into the one artifact that is
   never pruned. Fixing it is correctness, not scope.
2. **The timeline is a tab-local memory.** `lib/history.ts` accumulates from
   the polls the page already makes: 10 minutes, gone on reload, *"history
   starts when the page is opened."* Best during the incident, worthless after
   it — inverted from what a post-mortem needs.
3. **The dashboard asserts where the API argues.** Cards render
   `finding.verdict` as a bare sentence; `Evidence`, `Confidence`, `Action`,
   `Passed` and `Unavailable` — D6/D7's whole provenance apparatus — never
   reach a screen.

**The finding that shaped the design**: `store.ReadSession` flushes the open
writer so *"a read during a live session sees what has been appended"* — so
the full-resolution timeline of a **live** session is already on disk and
already served. The client-side accumulation was never necessary; it is a
layer to delete, not extend. `internal/live`'s *"the live page never reads a
session file"* stance still holds — it governs the **fleet scan** (every
session, every 2 s), not one file on one human's click.

### Owner decisions (2026-07-29)

| | Decision |
|---|---|
| Charting | **Apache ECharts, bundled.** Chosen for `echarts.connect()` — synchronised crosshair + zoom across separate instances *is* the multi-lane timeline, built in rather than built by us. Canvas; `markArea`/`markLine` give shading, episodes and event markers natively. `echarts/core` with explicit registration + a local React hook (not `echarts-for-react`) |
| Scale | **~50 broadcasts / ~200 viewers**, lists virtualized. Above homelab reality, below R17's ceiling |
| Landing | **Live fleet stays home**; History / Explore / Fleet / Rules become peer sections |
| Visual | **Dense ops console, dark.** Deliberately *not* R6's monochrome tokens — those were designed for a cinematic viewer |
| Retention | **Configurable, default 14 → 30 days.** Covers a release cycle, so cross-release comparison stays full-resolution. Rollups stay permanent |
| Writes | **Annotations only** — notes pinned to a session or a timestamp, stored beside rollups, permanent, exported into markdown |
| Mobile | **Read-only triage**; dense views are desktop-only and say so |
| SQL | **Console on by default** — see the named risk below |
| Watch | **In-tab only**: star a broadcast, it pins and changes on escalation. No notifications (background tabs throttle to ~1/min), no server state |
| Rules | **Full read-only transparency** — catalogue + per-session trace. No tuning: stored verdicts ran under the thresholds of their day |
| Dips | **Explained, including across sessions** — TM10 already captures per-episode counter deltas; the cross-session half must state its own confidence |

Grafana is **deferred again** (owner, 2026-07-29), so R9 M8 stays open and TH7
is now the home for trends.

### Chunks

**Wave 1 — foundations + history**: TH1 routing/permalinks/URL state (the
correctness fix, unblocks the rest) · TH2 session detail from disk · TH3
history browser.
**Wave 2 — correlation + depth**: TH4 multi-lane broadcast timeline · TH5
metric explorer + a server-owned field catalogue · TH6 verdicts, evidence and
the rule catalogue.
**Wave 3 — fleet + intelligence**: TH7 fleet timeline & trends · TH8
annotations · TH9 dip explainer + cross-session correlation · TH10 SQL console
· TH11 ergonomics (binding each surface as it ships, not landing at the end).

TH1+TH2 alone close "it was bad at 21:04" and the dead-link defect, and are
worth shipping on their own.

### Named risks, as resolved

- **The SQL console was not a flag flip** — and the owner chose to pay for it
  (docs/36 §8 Q1). `internal/sqlengine` splits on a `duckdb` build tag: a fresh
  clone stays cgo-free and the console says plainly that this build has no
  engine, while the deployed image is `-tags duckdb` on `distroless/cc-debian13`
  (`cc` for the C++ runtime DuckDB needs, and pinned to the builder's Debian
  release — both were wrong on the first attempt and cost a deploy, docs/36
  §9.3). The module gained its first third-party dependency and its first
  `go.sum`, and `mcp.Options.SQL` finally has a producer after accepting one
  since R28.
- **SSE was the author's call and the owner kept it** (docs/36 UD22). The
  stream sends only changes — the projection is hashed and an identical one is
  skipped — so an idle fleet costs a heartbeat; the client falls back to the
  2 s poll and says which one is feeding the page.
- **One rule engine, now visible in more places.** docs/33 §8 already names the
  cost of the dashboard sharing `diagnose()`'s engine; TH6/TH9 raise it — and
  are also the mitigation, since evidence and a trace on screen are what let a
  human catch a rule that is confidently wrong.
- **Cross-session correlation can manufacture a causal story.** Two viewers
  dipping together is evidence about a shared leg, not proof of one; the
  acceptance criteria require co-occurrence wording and a stated confidence.

**Non-goals**: no new measurement (R28 §7 stands) · not a Prometheus
replacement · no alerting/paging infrastructure · no rule tuning · no control
actions · no public exposure of the read surface and no external asset fetch ·
no PII or new identity · no auth/RBAC model.
## R32 — Viewer playback presets & settings UX

**Goal**: a first-time viewer can see what playback mode they are in and
change it to a better one for their connection **in two taps**, without
meeting a single knob they should not touch — while everything reachable
today stays reachable, and the owner can still talk a friend through setting
Striping over the phone.

**Why now**: every milestone from R12 onward added its viewer control to one
flat right-click menu, and nothing was ever removed. The worst realistic case
today — live-edge delivery, a stream with audio, interpolation available,
non-dev build — is **17 rows, of which 11 are tuning knobs that already ship
with the correct default for the average viewer** (live edge, adaptive pacing,
fleet-max parity, auto striping, interpolation on). Someone who opens the menu
to mute the stream is shown eleven decisions in order to find the one they
wanted. Three concrete defects come with it:

- **The menu can run off-screen with no way to scroll.** `.menu` sets
  `max-width` but no `max-height` and no `overflow`, and the placement clamp
  floors `top` at `PAD` — so at the touch row height, 17 rows (~740 px) put
  *Copy link*, *Terms of use* and *Leave* below an iPhone landscape viewport,
  unreachable. This is a bug, and it is fixed first (UX1), independently of
  the rest.
- **Irrelevant options vanish rather than gray.** Parity and striping are
  filtered out of the array entirely under Resilient/Deep, so the menu changes
  *length* with the delivery mode and a viewer who saw "Loss protection" once
  cannot find it again — and is told nothing about why.
- **Frame interpolation appears mid-session**, because it is gated on
  `stats?.interpolation != null` and stats arrive a second or two after
  connect. The menu grows a row while the user is looking at it.

Underneath all three: `MenuItem` is `{ label, onSelect }` — no `disabled`, no
groups, no radio semantics. Checkmarks are string suffixes (`'Paced playback
✓'`), so `aria-checked` does not exist and a screen reader hears a *changing
accessible name* where the state changed.

**The load-bearing insight** (and the reason the presets are honest rather
than decorative): the four controls are not four independent choices, and two
of them are not on the same axis at all. Delivery mode and paced playback buy
smoothness with **latency**; loss protection and striping buy robustness with
**bandwidth and connection count, at zero latency cost**. An earlier sketch
mapped parity and striping into the presets ("Lowest latency" = parity off +
striping off); that is recorded as **rejected** in docs/37 §3, because turning
them off does not lower latency by a millisecond. So presets govern delivery +
pacing; parity, striping and interpolation are Advanced, stay at their
defaults, and are exactly what "Custom" tracks.

**Shape** (owner decisions, 2026-07-29):

- **Presets promoted to the control bar** — a text pill showing the current
  mode (`Balanced ▾`) that opens a four-row popover. One axis, monotonic in
  latency: **Lowest latency** (live, unpaced) → **Balanced** (today's default)
  → **Smoother** (resilient) → **Most stable** (deep buffer).
- **"Custom" only once the user has gone off-preset** — never offered on a
  clean install; it is a state you land in, shown checked and inert, not an
  option you pick.
- **A real settings panel**, reusing the broadcaster's existing scrim +
  slide-in `GlassPanel` pattern, with Advanced collapsed behind a disclosure
  carrying a `· N changed` marker.
- **Not-applicable options gray with their reason on the row**, never removed
  — touch has no hover, and a gray row with no explanation is worse than an
  absent one.
- **The right-click / "⋮" menu becomes actions-only** (≤ 8 rows).

**Decisions worth not re-deriving** (full set in docs/37 §5):

- **No new persisted key — the preset is derived, never stored.** The five
  existing keys stay exactly as they are and the preset is a *view* over them:
  no migration, no drift between a stored preset and the values it claims to
  describe, and a legacy R19-era configuration keeps working and simply reads
  Custom. A stored preset would be a second source of truth for state that
  already has one.
- **A preset is a complete configuration; picking one resets the advanced
  knobs to defaults.** The alternative — sticky, orthogonal advanced values —
  makes the pill label lie ("Balanced" while striping is forced off). The cost
  is accepted and bounded.
- **Reconnects are disclosed because they are visible**: delivery and parity
  are in `useViewerConnection`'s session-effect deps and re-dial; pacing,
  striping and interpolation are separate live-crossing effects and never do.
  Only the former carry `· reconnects`, or the annotation means nothing.
- **The panel renders inside the viewer root, never portalled to `body`** — in
  CSS pseudo-fullscreen (the iPhone shipping tier, docs/21 U4) the fullscreen
  element *is* that root, so anything portalled out is invisible.

**Named risks**: picking a preset discards advanced choices (bounded, and the
`· N changed` marker makes the deviation visible first); phone support gains
one step for the advanced knobs (accepted — dev-gating them was rejected
because the owner's remote-troubleshooting flow is load-bearing here); one
more control in a bar designed for restraint; and churn in a 1019-line test
file that matches on exact `'✓'`-suffixed labels, where the rule is that every
*behavioural* assertion survives and only the selector changes.

**Pre-registered fallback**: if the on-device pass finds the panel worse than
what it replaced, R32 keeps UX1 + UX2 and falls back to a **two-tier menu**
(`Playback ▸` / `Advanced ▸` drill-downs), which still fixes the overflow bug
and the vanishing rows.

**Non-goals**: any mechanism change (zero server/wire/relay/broadcaster/
pipeline); re-litigating R12's adaptive+interpolation default or R30 finding
6's striping default; R19 Decision 11's auto-detect suggest-banner, which
stays deferred — R32 is its prerequisite, since once presets exist the banner
has one thing to suggest instead of four knobs to set; the frozen `#/debug/*`
surfaces; the broadcaster surface; and the stats overlay, which stays the
ground truth and the Copy-diagnostics path.

---

## R33 — WHIP ingest for OBS through `gawk-whip-gateway`

**Goal**: let a broadcaster stream from OBS Studio (or FFmpeg's `-f whip`,
GStreamer's `whipsink`) using OBS's built-in WHIP output (RFC 9725), with no
plugin, instead of the browser or native broadcasters.

**Why**: OBS gives scenes, overlays, several sources and its own audio mixer,
which `getDisplayMedia` and the native apps don't. People who already stream
elsewhere with OBS shouldn't have to give it up. Requested in the mumisija
ideas list (#12 OBS support, #19 OBS output plugin; #19 is settled as WHIP).

**Design**: [docs/83](docs/83-whip-gateway.md). A separate, default-off
deployable `gawk-whip-gateway` (owner decision 2026-11-01: never in the relay
binary) terminates WebRTC with pion and republishes into the relay through
the Go publisher engine, as an ordinary publisher; relay, wire and viewers
are unchanged. The WHIP bearer token is the stream key `gawk1_<ID>_<token>`
(broadcast ID + the never-expiring resume token), so the join code stays the
same every session; the web app mints it through a new mint-only
`CONNECT /publish?mint=1` and shows it in an OBS panel with the gateway's
live verdict. The gateway is a trusted publish proxy so bans and rate limits
see the OBS IP. OBS's WHIP output ignores PLI and its keyframe interval is
whole seconds, so the GOP is configured in OBS (1 s), measured by the
gateway, warned above 1.1 s and refused above 2.2 s; PLI is sent on events
only, never periodically (`docs/15` D6). Replaces the 2026-07-29 sketch that
put WHIP inside `gawk-server`.

**Status**: designed 2026-11-01; owner decisions OD1–OD8 taken 2026-11-01
(OD6: the gateway waits about one round trip for a retransmit, 20–150 ms;
OD7: several replicas from the start, as a StatefulSet with a UDP port per
pod and the Ingress hashing on the bearer key), OD9–OD10 on 2026-11-02.
**WG1–WG9 implemented 2026-11-02**; what the build settled is
[docs/83 §12](docs/83-whip-gateway.md#12-implementation-contract-2026-11-02).
Open: WG0 (the lab pass with real OBS, which sets the provisional reorder
window, `maxSessions` and pod resources), WG10 (the owner pass on the
reference deployment, then OD8's `whip.gawk.ioio.fi`), and the OBS page's
Room row (§12.4). **WG11** (2026-11-03, [docs/83 §13](docs/83-whip-gateway.md#13-broadcaster-telemetry-for-obs-sessions-wg11-2026-11-03)):
each OBS session posts R28 broadcaster telemetry, the engine's stats plus
the OBS → gateway leg, after production showed about 6 % of an OBS
broadcast's frames dropped inside the gateway (about 1 NACK in 5
unrepaired within D6's window); its numbers on ioio decide D6's sizing.

---

## R34 — Native Windows broadcaster

**Goal**: a Windows counterpart to `gawk-broadcast` (R14) with two capture
modes selectable at start — **share one application** (its window plus that
app's own audio, independent of anything else on the desktop) or **share the
whole desktop** — and, like R14, **hardware video encode only**: if no
hardware encoder probes clean, the app refuses to start and points the user
at the browser broadcaster rather than falling back to software.

**Why this is different from R14's motivation**: R14 exists because the
browser structurally *cannot* hardware-encode on Linux. That is **not** true
on Windows — WebCodecs hardware encode already ships there (CLAUDE.md
architecture note), and R14's own doc says so plainly: "Does not: help
Windows/macOS broadcasters (**already fine**)" (docs/19), and R25 lists
"Windows/macOS native broadcasters" as a non-goal for the same reason
(docs/28). So this item is **not** re-litigating that — the driver here is
**capture fidelity, not encode capability**: `getDisplayMedia` is
whole-screen-preferred by design (CLAUDE.md, for exclusive-fullscreen game
compatibility) and exposes no per-application audio at all — Chrome's
"share a tab/window" capture does not give you that window's audio in
isolation, only whole-system loopback. Windows itself has had a per-process
audio-loopback API since 10 2004+ that no browser surfaces. A native app is
the only way to give a broadcaster "just this game, video and audio, nothing
else on my desktop" without alt-tabbing out of a fullscreen game to the
browser's picker.

**Why now**: same underlying goal as R14 (native capture fidelity beyond
what the browser exposes), but **not a sibling in implementation** — see
below.

**Not a Go module addition — a separate codebase, almost certainly C++ or
Rust.** R14's Linux design leans on Go for two reasons that don't carry
over: the XDG portal handshake is comfortably reachable over D-Bus from
pure Go, and `gawk-broadcast` could directly `import` the relay's own
`gawk-server/wire` package plus reuse `quic-go`/`webtransport-go` — the
exact library the relay itself runs. Neither holds on Windows:

- **Capture/encode is COM/WinRT-shaped** (`Windows.Graphics.Capture`,
  WASAPI process-loopback activation, Media Foundation). Go's COM/WinRT
  story is thin to nonexistent; C++ (with C++/WinRT) or Rust (via the
  Microsoft-maintained `windows-rs` crate, which fully projects WinRT and
  Win32/COM) are the realistic choices, not Go-plus-cgo.
- **The wire protocol becomes a third independent reimplementation**
  (alongside the TS frontend and the Go relay/native-Linux code), not an
  import — same discipline CLAUDE.md already requires between the Go and
  TS mirrors ("golden vectors kept byte-identical across all mirrors"),
  now extended to a third language. This is a real, permanent cost: every
  future wire type or close code needs a matching hand-written patch here
  too, with no compiler-enforced link back to `wire.go` the way R14's
  Linux build gets for free.
- **A QUIC/WebTransport client is probably the single biggest feasibility
  question** — bigger than the encode APIs, because it's the one piece
  every language ecosystem does *not* reliably have. Rust has real options
  (QUIC via `quinn`, with WebTransport layered on top); C++ has nothing
  comparable outside a browser engine's own QUIC stack. If the choice comes
  down to C++ vs. Rust, this is the argument that should decide it, not the
  Windows-API ergonomics (both languages bind those fine).
- One upside the language switch buys back: R14's GStreamer-subprocess +
  MPEG-TS-pipe design exists specifically because Go's cgo/GStreamer story
  is painful. Rust's `gstreamer-rs` bindings are first-class and
  officially maintained by the GStreamer project — a Rust implementation
  could link GStreamer in-process (`appsink` straight into the
  WebTransport client) instead of managing a child process and a pipe
  framing format, if the design doc decides the subprocess's crash
  isolation (R14 Decision) isn't worth keeping here too.

Given this, expect a **new top-level component** (its own directory, e.g.
`gawk-broadcast-windows/`, not a subpackage of the `gawk-broadcast` Go
module), its own build tooling (CMake/MSVC or Cargo), its own CI job, and
its own release/versioning story — mirroring *why* R14 made `gawk-broadcast`
a separate Go module (isolate an unrelated toolchain from the relay's CI
and release cadence), just with a starker toolchain split this time.

**Scope sketch** (language-agnostic pieces — apply regardless of the C++
vs. Rust call):

- **Capture, mode 1 (single app)**: `Windows.Graphics.Capture` (WGC)
  scoped to one window's `HWND` — hardware-composited, and (since Windows
  10 2004+) works even when that window is minimized or occluded, which
  `getDisplayMedia`'s picker cannot do at all.
- **Capture, mode 2 (whole desktop)**: WGC scoped to a monitor, or DXGI
  Desktop Duplication — the Windows analogue of R14's portal monitor
  capture.
- **Audio, mode 1**: WASAPI **process-loopback** capture
  (`AUDIOCLIENT_ACTIVATION_PARAMS` / `PROCESS_LOOPBACK`, Windows 10 2004+)
  scoped to the captured app's process (tree), so only that app's audio is
  mixed in — the specific Windows-only capability that makes "share this
  app and only its audio" possible at all.
- **Audio, mode 2**: ordinary system-wide WASAPI endpoint loopback, the
  same shape as today's whole-desktop system audio (R15/R25).
- **Encode is Windows-native hardware, cascade-probed**: Media Foundation
  (`IMFTransform` H.264/HEVC encoders, vendor-agnostic) and/or vendor SDKs
  (NVENC, Quick Sync, AMF), each accepted only after a real trial encode —
  same discipline as R14's Vulkan/VAAPI cascade, just a different API
  surface. No software rung, ever — refusal is the correct behavior when
  nothing probes clean, identical to R14's stance and the CLAUDE.md
  reason the browser covers the software case instead.
- **No ladder**: a single fixed rung (1080p60, 500 ms GOP) as in R14,
  unless probing shows a need to cap lower on weaker hardware encoders.
- **GUI and notifications are a fresh choice, not a port**: Gio's Windows
  backend is Go, so it doesn't carry over into a C++/Rust codebase either
  way — pick a native stack (WinUI 3 / Win32 directly in C++, or a Rust
  GUI crate) and Windows toast notifications, independent of what R14's
  GUI looks like.
- **Packaging**: a native installer (MSI or a self-contained EXE) bundling
  whatever media/runtime dependencies the chosen capture/encode stack
  needs — a different distribution shape from R14's "every dependency is
  a stock distro package" promise, and not inherited from it.

**Key design questions**:

- **C++ vs. Rust**, decided primarily by QUIC/WebTransport client
  availability (see above) rather than by Windows-API ergonomics alone.
- **Whether to depend on GStreamer at all**, or go directly against Media
  Foundation/WASAPI/D3D11 COM APIs with no intermediary — a real option in
  either language now, unlike R14's Go-forced subprocess boundary.
- **Whether process-loopback audio actually follows a captured game** when
  the game spawns helper/launcher/anti-cheat processes outside its own
  process tree — an on-hardware verification question, not a spec-reading
  one.
- Whether "share one app" always implies "that app has a visible window" or
  needs a no-window/minimized-only variant — UX decision for the design doc.
- How much of the wire-protocol reimplementation can be generated or
  golden-vector-tested against the Go/TS mirrors from day one, so drift is
  caught in CI rather than discovered on a broadcaster's machine.

**Non-goals**: any change to the relay, wire *format*, or viewer — the
protocol itself doesn't change, only who else speaks it; zero
server/viewer changes. A software-encode fallback — explicitly rejected;
refuse and point at the browser broadcaster, which already works fine on
Windows. A macOS native broadcaster — not requested, and WebCodecs already
gets hardware encode there too, so the capture-fidelity motivation above
would need its own macOS-specific research (e.g. ScreenCaptureKit's
per-app capture and audio story) before it earns a separate item. Tray
icon / global hotkeys — R14 deferred these for Linux-specific reasons
(D-Bus StatusNotifierItem, GTK dependency risk) that don't obviously apply
on Windows, but revisiting them is out of scope here too; don't let this
item smuggle them back in. Sharing a GUI, build, or release pipeline with
the Linux `gawk-broadcast` — the toolchains no longer overlap enough to
make that worth forcing.

**Status**: proposed 2026-07-29; **designed 2026-07-30** —
[docs/38](docs/38-windows-native-broadcaster.md) (Rust, `wtransport`,
Windows.Graphics.Capture + WASAPI process loopback, Media Foundation
hardware MFTs only, Slint GUI, portable single EXE; owner decisions
OD1–OD12). Not started (chunks WB0–WB8).

---

## R35 — Single-app sharing (window + app audio) in the native Linux broadcaster

**Goal**: R34's mode 1, on Linux — `gawk-broadcast` gains a **share one
application** mode: that app's window as video plus **only** that app's
audio, so a second app playing sound on the same PC is inaudible to viewers.
Whole-desktop + system audio (today's behavior) remains the other mode,
unchanged.

**Why**: the same capture-fidelity driver as R34, and it bites harder on
Linux — the native app is already the *only* hardware-encode path there
(R14), so its capture story should not trail the Windows sibling's. Today a
Linux broadcaster who picks a window in the portal dialog still ships their
whole desktop's audio: every notification ping, voice call, and second app
goes out to viewers. "Just this game, video and audio" is the promise the
Windows app makes; this item is what it takes to make it on Linux.

**Feasibility findings (investigated 2026-08-01)** — recorded here so the
design doc doesn't restart from zero:

- **Window video already works, silently.** `internal/portal` already
  requests `types = MONITOR | WINDOW` in `SelectSources`, so the desktop's
  picker already offers windows and picking one broadcasts it. What's
  missing is everything *around* that: the engine never learns a window was
  picked, audio stays whole-system regardless, and the encode geometry
  stretches the source to the configured rung (see the geometry point
  below).
- **The engine can detect the choice without new permissions.** The portal's
  `Start` results carry a per-stream `source_type` (ScreenCast interface
  v3+) and a `size`; `ParseStartResults` currently discards both. That is
  enough to branch the mode and to size the encode — no second dialog, no
  new portal calls, Decision 5 (the desktop's picker is the picker, every
  start) untouched.
- **Per-app audio is a PipeWire-native capability; no portal is involved.**
  The ScreenCast portal carries no audio (docs/28 Decision 1) and there is
  no audio portal at all — but gawk-broadcast is unsandboxed and talks to
  PipeWire directly, which is exactly how the field-proven prior art does
  it. OBS's `pipewire-audio-capture` plugin's application mode: create a
  virtual sink (media class `Audio/Sink/Internal`, hidden from apps,
  channel layout matching the default sink), **link** the target app's
  `Stream/Output/Audio` ports into it — a tee, not a re-route: PipeWire
  output ports fan out, so the app keeps playing to the speakers and the
  sink gets a copy — watch the registry so streams the app opens or reopens
  get re-linked, and capture the virtual sink's monitor.
- **The virtual-sink shape fits gawk's architecture unusually well.** The
  gst child's pipeline is static once launched — it cannot re-target a
  source mid-flight — but with a virtual sink the child just captures **one
  static node forever** (`pipewiresrc target-object=<sink serial>`, the
  existing R25 audio branch and Opus contract byte-for-byte unchanged), and
  all the dynamism (which app, streams appearing/dying, re-links) lives
  outside GStreamer in PipeWire link management. No pipeline restarts, no
  A/V-sync model change: one child, one muxer, one PTS timeline (docs/28
  Decision 4) survives intact. The control plane can stay subprocess-shaped
  like everything else in this module: `pw-dump`/`pw-cli`/`pw-link` ship in
  the stock `pipewire` packages the app already hard-requires (PipeWire is
  not D-Bus, so `godbus` buys nothing here; if CLI-driving proves too
  brittle under stream churn, the design doc weighs a small long-lived
  native helper instead). A
  simpler-but-weaker variant — target the app's stream node directly, no
  virtual sink — misses multi-stream apps and dies with the first stream
  teardown (in-game menu → game restart audio); the design doc decides
  whether it exists even as a rung.
- **The honest UX divergence: Linux cannot have the Windows one-picker
  flow.** The portal deliberately never reveals which app or PID owns the
  picked window — stream properties are `id`/`position`/`size`/
  `source_type`/`mapping_id` only (verified against the portal spec). So
  "you picked this window ⇒ I capture its process's audio" is structurally
  impossible; window→app correlation does not exist on Linux. The workable
  flow: portal picker for the window (unchanged), then gawk's own small
  "whose audio?" step listing audio-emitting apps from the PipeWire
  registry (`application.name` / `application.process.binary`), preselected
  when exactly one app is emitting. One extra click, stated plainly in the
  UI — not fought, and not hidden behind a heuristic that guesses wrong.

**Scope sketch**:

- **Portal/engine**: parse `source_type` + `size` from `Start`; mode in
  stats, the R28 report, and the GUI's encode line.
- **Geometry — fit, never stretch**: port docs/38 D11's amendment (the
  configured resolution is a bounding box; the source aspect is fitted
  inside it, floored to even; the fit is taken at start and mid-session
  aspect changes letterbox rather than stretch). Today's Linux pipeline
  pins exact `width=W,height=H` caps, which stretches any non-16:9 window —
  a bug this item fixes for window sources and a behavior audit for monitor
  ones. The portal's `size` supplies the fit input *before* the pipeline
  launches; per the standing trust-the-frame rule, the negotiated caps are
  the runtime truth to verify it against.
- **App-audio capturer**: virtual sink + link management + registry watch
  in Go; the gst audio branch re-pointed at the sink's monitor in app mode.
  Audio stays **subordinate** (R25 Decision 6): sink creation or link
  failures degrade to system audio or audio-off with a notification — never
  a failed broadcast. Cleanup must be crash-safe; the tee shape makes the
  worst case benign (a leftover hidden sink, never re-routed app audio),
  and that property is a design requirement, not an accident to lose.
- **GUI**: the app-audio picker step in app mode; the D8-style silence
  hint ported from Windows — if the chosen app stays silent ~10 s while
  live, offer a one-click switch to whole-system audio (games that route
  audio through a helper process with a different binary name are the same
  failure class as Windows' V-3a, and the same honest escape hatch works,
  because a re-link is a new capture, not a renegotiation: same Opus
  stream, same seq space, viewers notice nothing).

**Key design questions** (for the design doc):

- Follow semantics: match the app's streams by `application.process.binary`
  (OBS's choice), `application.name`, or PID — and what "the same app" means
  across a game restart.
- Link/sink ownership: which PipeWire object lifetimes are tied to our
  connection vs. linger, so both a clean stop and a SIGKILL leave the
  sound server pristine — verified, not assumed.
- CLI control plane (`pw-cli`/`pw-link`/`pw-dump -m`) vs. a small native
  helper: is driving links over subprocess tooling reliable enough under
  stream churn, and what does its failure look like.
- Window-stream lifecycle on real compositors, on hardware: does capture
  survive the window resizing (DMA-BUF renegotiation is the fragile spot —
  docs/19 gotchas), going exclusive-fullscreen (the docs/19 "capture stops
  on fullscreen" report, never yet re-tested first-hand, is *this* item's
  problem now), being occluded, being minimized (KWin vs. Mutter differ) —
  each either works or gets an honest in-GUI hint, per compositor.
- Whether the audio-app choice may persist across starts, or re-asks every
  time like the portal picker (Decision 5's spirit) — owner call.
- Whether mode is chosen before Start in the GUI ("share an app" / "share
  the desktop", à la R34 D12) or inferred from what the picker returned —
  and what happens when they disagree (user said app, picked a monitor).

**Non-goals**: any change to the relay, wire format, viewer, or the browser
broadcaster — zero wire/server diffs, same as R34's G4 stance. A gawk-drawn
*window* picker (the desktop's portal picker stays the picker — Decision 5
is not reopened, and neither are restore tokens). Mic capture (OD8's stance
holds project-wide). Windows-parity for its own sake — where Linux
structurally can't match (one-picker correlation), the divergence ships
labeled instead of imitated badly.

**Status**: proposed, investigated and designed 2026-08-01
([docs/39](docs/39-linux-app-sharing.md); owner decisions AD1–AD4);
**implemented the same day** — chunks AS1–AS6. The design resolves this
section's open questions, and docs/39 §8 records where the *build* amended the
design: `application.process.binary` turned out to need object binding rather
than registry globals (so the helper binds clients and stream nodes, and needs
two round-trips before it can honestly say "nothing is playing"), and the
capture sink is created once and never recreated, because recreating it would
change the serial a running `pipewiresrc` addresses.

What shipped: portal `source_type`/`size` parsing, bounding-box fit geometry
(which also fixed a live stretch bug for ultrawide *monitors*), the
`gawk-pw-helper` virtual-sink tee with crash-safe cleanup, engine integration
with every D6 failure row degrading rather than failing, the GUI's whose-audio
card and silence escape hatch, `-audio-app` for the CLI, and docs. The audio
control plane is integration-tested against a real headless PipeWire daemon in
CI (D7's bet, paid off).

**AS7 — the on-hardware register (docs/39 §6) — is outstanding, and it is what
decides the milestone.** V-2 through V-4 in particular (window resize,
exclusive-fullscreen, occlusion/minimisation per compositor) are claims this
work makes on paper that only a desktop can settle.

**Post-ship fix, 2026-08-01 — mid-session capture restart.** A window share
died 27 s in with `pipewiresrc: stream error: unhandled format`, one viewer
attached, and ended the broadcast. V-2's fallback branch — "the child dies and
the cascade restart reuses the portal session" — turned out to be an assumption
the design doc made and no code implemented: the capture ladder only ever ran
inside the start-time probe window. `Source.restartCapture` now rebuilds the
pipeline on the portal grant already in memory (rate-limited, ladder-walking,
counted as `captureRestarts`, first frame a keyframe carrying a config epoch).
The correction and its four properties are recorded in docs/39 D2; V-2 itself
stays open, now as a question about *how well* the rebuild behaves per
compositor rather than whether it exists.

---

## R36 — Telemetry UI usability pass and facelift

**Goal**: make the `gawk-telemetry` dashboard pleasant to *use*, not just
correct. R31 built the diagnosis SPA and its answers are right, but the
surfaces that carry them have picked up small frictions that cost an operator
time on every visit. This milestone clears them, along with one gap that is
more than cosmetic: the UI cannot show a striped viewer's legs at all. Since
2026-11-05 it also includes the visual facelift R31 left out (§ The facelift).

**Why now**: the owner hits every item below in a normal session, and none of
them is deep. Each is cheap to fix and only looks careless in aggregate.
Left alone, they are why the tool gets used less than it should be.

**Revised 2026-11-05.** Every claim below was re-checked against `main` at
a4c78cf9. All the UI frictions are still present, in files no commit has
touched since R31 landed (0fad1397). Things that changed after the first
draft:
- R42 added the room view, which reuses the history grid.
- R53 added the OIDC sign-in chrome.
- R82 added the Ask box above the SQL console.
- #657 and #669 fixed the counting half of the stripe item.

Re-checking the other half of the stripe item showed that its first-draft
premise was wrong (item 4 below). The owner then widened the milestone from a
usability sweep to a facelift and asked for the facelift to be designed. That
design is a Claude Design canvas, [gawk telemetry facelift
(R36)](https://claude.ai/artifact/UuTW23kL5wtEJZWYCD6e8x) (private to the
owner).

**Scope**:

1. **Column widths that fit their content.** Every table declares its widths
   before it has data and truncates anything that does not fit. Nothing in the
   UI auto-sizes a column, and the operator cannot widen one: the only
   `ResizeObserver` in the code resizes charts (`ui/src/charts/useChart.ts:59`).
   The offenders:
   - **History browser.** A virtualized CSS grid with a hardcoded track list,
     `24px 15ch 7ch 8ch 14ch minmax(10ch, 1fr) 6ch minmax(12ch, 2fr)`
     (`ui/src/views/HistoryView.module.css:10–11`), with every cell ellipsised
     (:38–49). It is a grid because a `<tr>` cannot be absolutely positioned,
     which is also why it gets no automatic table layout. The R42 room view
     reuses the same grid (`RoomView.tsx:12`), so it shares the defect and
     will share the fix.
   - **Live session table.** `table-layout: fixed`
     (`components/SessionTable.module.css:12`) with percentage widths
     (:60–87, colgroup at `SessionTable.tsx:45–57`).
   - **Fleet stripes.** `14ch 1fr 12ch` (`FleetView.module.css:25`).
   - **SQL results.** Every cell is ellipsised past `max-width: 40ch`
     (`SqlView.module.css:50–52`), and cells carry no `title`
     (`SqlView.tsx:303`), so a truncated value cannot be read at all. R82's
     Ask box left this table alone.
   - **Findings evidence and dip movers.** The same fixed layout, with
     percentage colgroups of 34/20/12/34 (`Findings.tsx:78–83`) and
     38/32/14/16 (`DipPanel.tsx:47–52`).
   - **Explore field picker.** `260px 1fr` with ellipsised field names
     (`ExploreView.module.css:3`, :47).

   `view.module.css:172–195` also holds a fixed-layout `.table` that nothing
   uses; delete it.

   The behaviour wanted, in order: **columns size to their content when the
   viewport allows it**, and when it does not, **the operator can resize
   them**, with the choice surviving a reload.

   This collides with the no-layout-shift rule
   (`gawk-telemetry/docs/development.md:114–121`). The fixed percentage
   colgroups exist because a `ch`-based colgroup once summed past its
   container and pushed the last column off-screen. Content-fit therefore
   has to keep two guarantees: the table always fits its container, and no
   width changes while values tick.

   The canvas proposes this answer:
   - Widths are measured once per data load, then frozen.
   - The free-text column (verdict) takes the remainder and is the only one
     that ellipsises.
   - Every header boundary has a drag grip, and double-clicking a grip fits
     that column to its content.
   - A *reset widths* action restores the measured layout.
   - Widths persist per table in `localStorage`, not in the URL.

   docs/36:298 still points to "the README's no-layout-shift rules", which
   moved to `docs/development.md` in 030a057c. Fix that pointer while here.
2. **A tooltip that stays put.** `TimeChart` sets `trigger: 'axis'` with no
   `position` or `confine` (`ui/src/charts/TimeChart.tsx:135–136`), so
   ECharts places each tooltip relative to the cursor and flips it near an
   edge. The broadcast view's lanes are separate ECharts instances joined by
   `echarts.connect()` (`useChart.ts:83`, group `broadcast-<key>` at
   `BroadcastView.tsx:94`), so the crosshair is shared but the tooltip is
   not. Its horizontal position depends on which lane the cursor is over and
   which way it arrived, which reads as a bug rather than a placement policy.

   The canvas proposes two changes:
   - **Lane stacks get a readout rail instead of a tooltip.** Each lane's
     value at the crosshair is printed in a fixed column at that lane's right
     edge, and the crosshair time sits in a sticky header above the stack.
     Comparing lanes becomes a vertical eye movement and nothing else.
   - **Single charts pin the tooltip** to the plot's top-right corner, with
     `confine` set.
3. **Retire the pointless coverage banner.** `readapi.coverage()`
   (`internal/readapi/history.go:358`, note text at :381–383) emits *"nothing
   is stored before …; the earlier part of this range is unanswerable, not
   empty"* whenever the requested `from` predates the first stored rollup.
   It is worse than the first draft said, for two reasons:
   - The broadcast view always asks for now − 7 days (`BroadcastView.tsx:51`),
     so while the service is younger than a week, every broadcast page shows
     the banner.
   - The fleet view renders only the timeline's coverage and ignores the
     trend and cohort coverage it also receives (`FleetView.tsx:132`).

   Where the note comes from and where it shows:
   - **Callers of `coverage()`:** `history.go:133` and :274,
     `broadcast.go:166`, `trends.go:78`, :265 and :412, and `readapi.go:1551`.
   - **Renderer:** `CoverageNote` (`components/Chrome.tsx:66–73`), a bare
     `<p role="note">` that cannot be dismissed. That is on purpose: a
     coverage limit is not a thing to hide.
   - **Empty-state copy that defers to it:** `HistoryView.tsx:201–207`,
     `RoomView.tsx:124–130` and `FleetView.tsx:142–145`.

   The undismissible design is right for a range that really reaches past the
   retention boundary. It is wrong for "you asked for 14 days and this
   service is 5 days old", which is not a caveat but the service's age. The
   distinction to build:
   - **Truncated by retention:** worth saying, once, quietly.
   - **Truncated because the service did not exist yet:** shown as the axis
     extent, not as a warning. On the canvas, that is a hatched *"not
     installed yet"* region on the time axis and a *"data since 31 Oct"*
     label on the range control.
4. **Show a striped viewer as one participant with N legs.** This is the item
   that is not cosmetic. Since R30, a live-edge viewer can carry its deltas on
   N stripe legs, and each leg is an ordinary `hub.Subscriber`.

   *Fixed since the first draft:*
   - #657 (2026-10-31) decodes `stripeLeg` (`internal/relayscrape/scrape.go:171`)
     and filters every audience loop through one predicate,
     `relayscrape.IsAudience`. Legs no longer inflate `subscribers` or pad
     the population behind `peerMedianDropped`, the baseline that
     `leg-b-single-viewer` compares against (`setAudienceFacts`,
     `internal/readapi/readapi.go:875–893`; the live aggregate,
     `internal/live/live.go:718–736`; the rule,
     `internal/rules/playbook.go:421–441`).
   - #669 (2026-11-01) repaired stored history that was poisoned before #657
     and routes every reader through `viewerOf`.

   *Still open, and now by design:* the scraper drops legs before storing
   anything (`scrape.go:443–452`). A healthy striped viewer's primary has its
   own delta flow suppressed at the relay (docs/35 §5.8), so the UI still
   shows that viewer with near-zero delta egress. Its real delivery happens
   on legs that appear nowhere.

   *Premise corrected:* the first draft said `/statusz` "already publishes the
   join" of a viewer to its legs. It does not:
   - `stripeMember` is the leg's residue index, member *j* of *N*
     (`gawk-server/internal/hub/hub.go:366–369`). It does not identify a
     viewer.
   - A leg's dial returns before the telemetry hello
     (`gawk-server/internal/transport/server.go:1460–1474`; the hello is at
     :1520), so a leg's `sessionId` is always empty.
   - That contradicts the comments #657 and #669 left behind
     (`scrape.go:447–449`, `live.go:724–725`: a leg "carries the viewer's
     sessionId"), which need correcting.
   - The only handle that ties a viewer's sessions together is the
     viewer-minted `?owner=` token (`hub/stripe.go:68–75`), and `/statusz`
     does not publish it.

   Attributing legs to their viewer therefore needs **one relay change**: an
   owner key on the primary's and each leg's subscriber stats, keyed with the
   stats key so it joins across pods and the token itself is never exposed.
   This touches `/statusz` only; the wire does not change.

   With that key, the scrape keeps legs as attributed records and the UI
   renders one row or lane per viewer. The canvas shows a `striped ×3 · 2
   pods` tag on the viewer's row and the legs as sub-rows, each with its pod,
   datagrams sent and datagrams dropped. Legs stay out of every count and
   baseline, as #657 made them.
5. **Say when a viewer is on a PoP.** This item is new since the first draft.
   The broadcast view reads only the home relay's lines
   (`internal/readapi/broadcast.go:363`, :504, `FilterIssuer(lines, "")`).
   A viewer served by an R77 PoP therefore gets a client lane but no
   relay-side figures, and nothing in `ui/src` says the viewer was on a PoP.
   The session view already filters by the row's issuer (`readapi.go:631`,
   :1168). The fix: tag lanes and rows with the PoP that served them, and say
   *"relay figures are on the PoP"* instead of drawing an empty relay
   reading.
6. **And the rest of the same kind.** The design doc opens with a complete
   inventory. Seen on the reference deployment (headless screenshots,
   2026-11-05):
   - **Lane labels collide.** Every `markArea` and `markLine` on a broadcast
     lane carries a text label at the lane's top edge. Overlapping labels
     merge into runs like *"not joitabl hidden"* and
     *"taltatdipbhidipdipdipdipden"*.
   - **Event markers form a picket fence.** The broadcaster lane draws one
     labelled marker per stored event, which fills the whole lane.
   - **Axes and notes repeat on every lane.** Each lane repeats its own time
     axis, y-axis and *"worst of every N samples"* note, so axis furniture
     takes about a third of every lane's height.
   - **History headers do not line up with their columns.** The `session`
     and `client` headers sit 20–30 px left of their values.
   - **History cells truncate their own content.** The `started` column cuts
     the time off (*"11/04/2026 08:2…"*), the role reads *"broadca…"*, and
     the headers read *"DURA…"* and *"STAL…"*. The 24 px severity column
     cuts the badge's word to one letter, so rows read *"● B"*, *"△ W"* and
     *"○ O"*.
   - **The session page is about 5,900 px tall.** The dip report expands all
     13 episodes, each with about 15 movers, so the notes are a long scroll
     below the charts.
   - **The fleet trend can be blank with no explanation.** When every bucket
     is thin (fewer than 5 sessions, drawn as a break), the chart draws
     nothing while its legend still lists five series, and nothing says why
     the plot is empty. Its zoom slider also overprints the time-axis labels.
   - **Fleet stripes have no ticks.** The stripe axis is labelled only at its
     two ends.

   Found in the code:
   - **Hardcoded dark-theme colours.** These bypass the tokens, so light mode
     paints them wrong:
     - the "not joined" and "left" lane veils are `rgba(11,12,14,0.55)`
       (`BroadcastView.tsx:179`, :182), which draws a black veil on a white
       chart;
     - note markers are `#58a6ff` (`SessionView.tsx:143`,
       `BroadcastView.tsx:77`);
     - the re-home marker is `#a371f7` (`BroadcastView.tsx:98`);
     - the crosshair is `#58a6ff` (`TimeChart.tsx:137`);
     - the series palette is a dark-tuned list (`charts/echarts.ts:73–`).
   - **No sparklines.** UD14 promised "a sparkline on every row", and none
     shipped. The canvas draws a 2-minute fps sparkline per live session. That
     needs a short tail in the live projection: a read-surface addition, not
     a new measurement (UD3).
   - **Truncation with no way to see the whole value:**
     - lane meta (`BroadcastView.module.css:44–50`);
     - the header's background-gap and clock slots, at 46ch and 28ch
       (`Chrome.module.css:82`, :125).
   - **Fixed-width session-id inputs** in Explore (32rem,
     `ExploreView.tsx:139`) and Rules (26rem, `RulesView.tsx:75`).
   - **Session chart titles** are unit names (`by fps`, `by ms`;
     `SessionView.tsx` `buildCharts`) rather than what each chart answers.

**The facelift.** UD14 settled the idiom (a dense ops console, dark by
default, hue reserved for severity), and the canvas keeps it. What it adds is
the visual layer R31 never got:
- **Type.** One type pair, IBM Plex Sans and Plex Mono, bundled as
  latin-subset woff2, because UD7 forbids fetching a font. 13 px body, 11 px
  labels, tabular figures everywhere, and mono for every identifier.
- **Surfaces.** A four-step surface scale replaces today's two panel tones.
- **Severity.** Severity stays hue plus glyph plus word. Badges become tinted
  pills, and a `bad` or `warn` broadcast card gets a severity edge.
- **Series colours.** A categorical palette (blue, violet, teal, pink,
  slate) that never borrows a severity hue. Event markers are neutral;
  operator notes use the accent colour.
- **Light theme.** The same tokens with new values, which removes the
  dark-only literals listed in item 6.
- **Phone.** Read-only triage on a phone (UD17) gets its own board.

The canvas has eight boards: Live, Broadcast, Session, History, Fleet,
SQL with Ask, Foundations (tokens and components) and Phone. Measured
against the production screenshots, they change the layout in these ways:
- **Broadcast lanes.** A lane stack shares one sticky time axis instead of
  repeating it per lane. No text is drawn inside a lane: events become ticks
  on the lane's floor, and their names live in the readout rail and on hover.
- **Session page.** Two columns: the verdict, timeline and dips on the left;
  identity, the fleet comparison and notes on the right. Dips become one
  table row per episode, and any row expands to show everything that moved.
- **Charts.** Timeline charts are titled by the question they answer
  (*"Did frames arrive, decode and render?"*), not by their unit.
- **Fleet trend.** Thin trend buckets are drawn hollow, and the plot explains
  itself when every bucket is thin.

R31's information architecture stands: the nav, routes, URL state and
landing view (UD13) do not change.

**Key design questions**:

- **Where widths live, and whether one mechanism covers both.** The canvas
  proposes `localStorage` per table, because a URL carrying eight column
  widths stops being pasteable. It also proposes one mechanism: a measured
  default plus operator overrides. Confirm both, and say what "reset" resets.
- **Whether the virtualized history grid stays a grid.** Measuring content
  over a windowed row set means measuring only what is rendered, which brings
  back the reflow-while-scrolling that TH11 forbids. Measure on page load,
  then freeze, probably wins, but the design doc should state it.
- **The owner key.** Its exact `/statusz` shape and keying, and whether a
  leg that re-homes mid-session keeps its attribution across pods. After that
  comes the information-design question of *one viewer, N legs*: sub-rows,
  sub-lanes on demand, or a badge. It interacts with the 24-lane ceiling
  (`MaxLanes`, `internal/readapi/broadcast.go:42–46`), since legs must not
  consume lanes.
- **Whether the coverage note should ever be silent.** The R31 reasoning
  that made it undismissible is sound. This milestone narrows *when it
  fires*, and the design doc should re-derive that boundary rather than
  assume it.
- **The cost of bundled fonts.** Today the bundle is 873 kB raw (docs/36
  §9.2). Two latin-subset Plex weights per family add roughly 100–150 kB.
  Weigh that against TH11's first-paint budget, and keep the no-external-fetch
  test green.
- **The sparkline tail.** How many points the live projection carries, and
  at what cadence, without breaking UD1's bounds on the default payloads.
- **Hollow thin buckets.** R31 drew a bucket of fewer than 5 sessions as a
  break, never a point (UD9's spirit: no claim from a thin baseline). On a
  small fleet, that stance blanks the whole trend chart. Drawing thin buckets
  as hollow, unconnected points softens it. Decide whether hollow is honest
  enough or whether the in-plot explanation alone should carry it.

**Non-goals**:
- Changes to what telemetry *collects*: ingest, the wire and the reporter
  contract stay as they are.
- Relay changes beyond the one keyed owner field in `/statusz` subscriber
  stats.
- Changes to the rules playbook's thresholds. This milestone fixes
  *populations* and presentation, not the ratios they are compared against.
- Information-architecture changes. R31's sections, routes and URL state
  stand.

A visual redesign is no longer a non-goal, by owner decision on 2026-11-05.

**Status**: proposed 2026-08-01, revised 2026-11-05, and **implemented
2026-11-05** as chunks TU1–TU12. [docs/86](docs/86-telemetry-facelift.md)
records the decisions and acceptance criteria, including answers to every
design question above:
- widths are measured once per load and kept per table in `localStorage`;
- the history grid stays a grid, measured with a canvas over every loaded row;
- the owner key is a keyed HMAC, new per transport attempt, absent on PoPs;
- the coverage note is silent only for the service's own age;
- the bundled fonts add about 101 kB, and the whole change about 153 kB;
- the sparkline tail comes from its own endpoint;
- thin trend buckets are drawn hollow and confident ones as points.

The relay half of TU5 shipped first, in #714. Open: the owner's pass on the
reference deployment.

---

## R37 — Streamlined relay server picker

**Goal**: make a self-hosted (or, someday, managed) `gawk-server` usable
from **any** gawk UI that permits alternative relays — while keeping the
join-by-code flow exactly as streamlined as it is today. The mechanism that
matters most: broadcast IDs are per-relay, so once two relays exist a plain
code only joins if viewer and broadcaster share one. R37's answer is a
**`?relay=` query parameter on share and broadcast links** (the link "just
works" whatever relay the sharer is on, as a session-only override that
never silently persists), backed by a **server picker reachable from the
home screen** — a subtle chip opening a panel with a saved-server list in
localStorage (per-server label, URL, publish secret, and dev cert hash; the
deployment's own relay pinned and non-removable), a **probe** over the
existing `/echo` route for validity + latency plus a new relay-identity wire
message (0x11 — version and operator-set name in-band, since WebTransport
exposes no response headers), an operator-fetched **server directory**, and
**saved server profiles in both native broadcaster GUIs**. Gated on both
sides: `allowCustomRelays` in the frontend's config.js (default on) and the
relay's existing `allowedOrigins`. **Telemetry follows the relay** (owner
decision 2026-08-13, D14–D17): the relay advertises its own ingest URL
in-band (wire 0x12, composing with the frozen 0x0D hello), a
relay-advertised URL always wins over the deployment's `telemetryUrl`, the
ingest listener grows wildcard CORS + a CORS-safelisted unload beacon, and
choosing a relay is the consent — so foreign-relay sessions report to that
operator's collector instead of being rejected at the home deployment's
token check. Managed-relay support is groundwork only — the schemas reserve
extension points, no auth code ships.

**Status**: designed 2026-08-06 (owner decisions D1–D13); revised
2026-08-13 after the owner's adversarial review (F1–F11 folded in) and
extended the same day with the telemetry phase (D14–D17). **SP1–SP9 +
SP11–SP13 implemented 2026-08-14** across all five modules, gates green
(app 1255 tests/lint/build; relay, telemetry and Linux broadcaster race
suites; Windows workspace tests + native clippy). Remaining: SP10's manual
cross-deployment verification pass, and the deferred native-GUI probe
display — see the implementation-status note in
[docs/40](docs/40-relay-server-picker.md).

---

## R38 — Local development stack

**Goal**: **you can run gawk on your own computer with one command.**

Today, getting a stream working locally looks like this:

```sh
# install Go, install Node, then:
go run ./cmd/gawk-server -dev-cert   # terminal 1
npm run dev                          # terminal 2
# then: find "cert_hash_hex" in terminal 1's log, copy it,
#       open the app's ⚙ settings, paste it in
# then: do that copy-paste AGAIN every time you restart the relay
```

After R38:

```sh
git clone https://github.com/Tuhis/gawk && cd gawk
docker compose up
# open the printed URL and broadcast. That's it.
```

**Who this is for and what they get**:

- **Someone trying gawk out** — sees it working in a couple of minutes
  instead of giving up during setup.
- **A new contributor** — can run the thing they're changing, without
  installing Go and Node first.
- **A self-hoster** — practises the real certificate setup on their laptop
  before doing it for real on a server.
- **Us** — "let me just check that locally" becomes a normal thing to do.
  Most of gawk's behaviour is only visible with a relay, a broadcaster and a
  viewer all running at once, and right now that is enough work that we
  mostly don't bother.

**Why the certificate is the hard part**: browsers refuse to open a
WebTransport connection unless they trust the server's certificate — and
nobody will issue you a certificate for `localhost`, because certificates
prove *you own a name*, and everyone's machine "owns" localhost. Every bit of
today's awkwardness (the hash, the copy-paste, the pasting it again) is a
workaround for that one problem.

So R38 builds **one stack where the certificate is a swappable part**, and
offers two ways to fill it:

| | What you need | What you get |
|---|---|---|
| **A** *(default)* | nothing but Docker | Works in **Chrome and Firefox** on your own machine. No setup, no internet needed. |
| **C** | a domain name you own | Also works from **your phone and other computers**, with nothing installed on them. A guided wizard walks you through it. |

Everything else in the stack is identical in both — only where the certificate
comes from changes.

A third lane (**B**, `mkcert -install` for a locally-trusted CA) was designed,
built and then **withdrawn on 2026-08-17**: no browser will open a WebTransport
session over a locally-installed root, so the page loaded and the stream never
started. Firefox — the reason that lane existed — turns out to work on lane A
unchanged. The measurements are in [docs/41](docs/41-local-dev-stack.md) §6.

**Two fixes that do most of the work in lane A**:

- **Stop throwing the certificate away.** The relay currently generates a new
  one every start, which is the only reason you re-paste the hash. Generate
  it once, keep it, and the copy-paste disappears — and local dev starts
  using the same certificate-from-a-file path the real deployment uses.
- **Give the app the hash itself.** Today the viewer page can only find it
  because the broadcast page happened to save it in the browser first, so a
  fresh browser profile or a second computer just fails. Handing it to the
  app at startup fixes that.

**Also included**: optional extras you turn on only when you want them — a
fake broadcaster (so you can test the viewer without screen-sharing),
telemetry, and a hot-reloading frontend for UI work. Plus a CI job that runs
the whole thing, because a dev setup nobody tests quietly breaks.

**Non-goals**: this is **not** a way to deploy gawk for real — Helm charts
stay the only supported path, and the compose file says so out loud. The
native Linux/Windows broadcasters aren't part of it either (they're apps you
install, not services). And gawk will not run a DNS or certificate service of
its own.

**Rejected in the design** (see [docs/41](docs/41-local-dev-stack.md) §6, so
nobody re-proposes them): free "magic DNS" services like `nip.io`/`sslip.io`
(they hand out *names*, not certificates, and you can't get a certificate for
a name that points at your own laptop without running a public DNS server);
services like `localhost.direct` that publish a ready-made certificate *and
its private key* (convenient, but a public key gets revoked sooner or later
and then every contributor breaks at once, for reasons we can't fix);
committing a certificate and key to this repo (same problem, faster); and
running a whole local Kubernetes (k3d/Tilt — that just brings back the pile
of prerequisites this milestone exists to remove, and the `e2e` kind tier
already covers cluster testing in CI).

**Status**: designed 2026-08-14, not started (LD1–LD7). Built in three
phases: A (compose + the zero-setup lane) → B (the trusted-certificate lanes)
→ C (extras, CI, docs).

---

## R39 — Admin portal for moderation

**Goal**: give the operator a management surface for the things `kubectl` and
the telemetry UI can't do today: **stop a fraudulent or malicious broadcast**
immediately, **ban a broadcaster from publishing** (timed or permanent), and —
lower priority, an idea rather than a commitment — adjust a small set of
relay settings dynamically. The portal is an *actuator*; for *observation* it
links into the R31 telemetry UI (per-broadcast and per-session views) rather
than duplicating any of its read functionality.

**Why this is wanted**: today there is no moderation story at all. If someone
streams something abusive, the operator's only tools are killing relay pods
(which takes every other broadcast down with them) or rotating the deployment.
R23 gave the platform usage terms; this milestone gives the operator a way to
actually enforce them, per-broadcast, without collateral damage.

**Scope sketch**:

- **Stop a broadcast**: enumerate live broadcasts (the `/statusz` data the
  relay already has), pick one, terminate it — publisher session closed with a
  terminal close code, caches (keyframe/config, DVR ring) purged, viewers
  disconnected. Must take effect **fleet-wide**: since R17 a broadcast's
  publisher lives on one pod but edges pull it everywhere, so a kill is a
  control-plane operation across pods, not a call to one of them.
- **Ban from broadcasting** (timed or permanent): a kill that sticks. The
  ban must survive the R17 "newest publisher wins" reclaim — a resume token
  must not resurrect a killed broadcast — and must survive pod restarts, so
  bans need durable, fleet-shared storage (the relay currently persists
  nothing).
- **Admin surface**: a small UI + API. Security posture follows
  `gawk-telemetry`'s split exactly: the admin listener/Ingress is **never
  routed publicly** — network placement *is* the auth boundary, with
  credentials on top TBD in the design doc.
- **Telemetry integration, not duplication**: each broadcast row deep-links
  to the R31 broadcast view (and session traces) where telemetry is deployed;
  the portal itself renders only what it needs to act (ID, uptime, viewer
  count, pod placement).
- **Dynamic settings** (explicitly lower priority): the deploy model is
  GitOps — CI never touches the cluster, cluster-side automation deploys
  releases — so "adjust settings from a portal" most plausibly means the
  portal writes to the config repo (or a values file) and the existing
  machinery rolls it out, not the portal mutating live pods. May well be cut
  from v1; moderation is the point.

**Key design questions**:

- **What identity does a ban attach to?** There are no accounts (join-by-code
  is a locked-in principle). Candidate handles: the broadcast ID (weak — the
  banned party mints a new one), the R17 resume token, source IP (NAT
  collateral; also needs the LB to preserve client IPs), or some combination
  with a short default ban that mostly serves to stop an active abuser's
  re-mint loop. Whether "ban" can mean anything stronger than "this ID +
  this IP, for a while" without introducing accounts is *the* central
  question, and the design doc must answer it honestly rather than promise
  permanence it can't deliver.
- **Where the control plane lives.** Options: a new admin listener inside
  `gawk-server` with pod-to-pod fan-out over the existing internal-federation
  path; a separate small service that talks to all pods; or piggybacking on
  the Kubernetes API (a ConfigMap/CRD the pods watch — which would also give
  bans durability and GitOps-style auditability for free). Interacts directly
  with the ban-storage question.
- **Raw broadcast IDs in the portal.** The "never expose raw broadcast IDs"
  invariant exists because `/statusz` was unauthenticated-adjacent; an admin
  surface is privileged and arguably *needs* the raw ID (the operator can
  join the stream to inspect it). Decide whether the invariant relaxes for
  the authenticated admin surface or the portal acts through the HMAC'd keys.
- **A new terminal close code** (or reuse of 4000) for "terminated by
  operator" / "banned" — anything new must be allocated in `wire.go` and
  mirrored in all four wire implementations with golden vectors, and clients
  must treat it as terminal (no reconnect loop hammering a ban).
- **Where the UI lives**: a fourth deployable, a page inside `gawk-telemetry`
  (wrong on the face of it — telemetry is read-only, default-off, and its
  posture doc says the internal listener never mutates), or served by the
  relay itself on the admin listener. Needs deciding early because it fixes
  the Helm/release-please footprint.

**Non-goals**: user accounts or viewer-side identity — join-by-code stays;
content *detection* (this is a tool for a human operator acting on their own
judgment, not automated moderation — automated *flagging* is proposed
separately as R40, which feeds this portal rather than growing inside it);
banning *viewers* (viewers are anonymous
by design; the abuse vector is publishing); a public-facing report/flag
button (single-operator platform — reports arrive out of band); any general
live-config mutation beyond the narrow, explicitly-listed knobs if the
dynamic-settings idea survives design at all.

**Status**: designed 2026-08-20 ([docs/42](docs/42-admin-moderation-portal.md),
chunks AP1–AP8); **AP1–AP8 implemented 2026-08-20**. The design answered the
questions above: bans attach to broadcast ID + publisher IP (CIDR), each timed
or permanent, with plain "kill" = a 10-minute ID cooldown; enforcement is a
`Ban` CRD relay pods watch (Postgres in a new `gawk-admin` service is the
system of record); the raw-ID invariant relaxes only on authenticated admin
surfaces; close code 4006 is terminal for viewers and publisher; and —
deviating deliberately from the sketch above — the portal is
internet-exposable behind full OIDC rather than internal-only, so a paged
operator can act from a phone. The dynamic-settings idea survived design only
as a **read-only** effective-config view (docs/42 D10): GitOps stays the sole
mutation channel.

`gawk-admin` is the fourth top-level module and the fourth deployable —
image, chart and release-please component, in the same one-combined-release-PR
model as the rest. Deviations found during implementation, and what each is
verified by, are in [docs/42](docs/42-admin-moderation-portal.md) §11.1–§11.2.

**Remaining**: the milestone-closing manual pass on the reference deployment —
kill a real broadcast from a phone through the OIDC portal and watch every
consequence land ([docs/42](docs/42-admin-moderation-portal.md) §11.3). It
needs a real cluster, a real identity provider and a live broadcast, so it is
owner-pending; nothing else holds this row.

---

## R40 — Automatic content flagging (NSFW keyframe screening)

**Goal**: detect prohibited visual content on live broadcasts automatically
and surface it to the operator for action. The category we most want to keep
off the platform is CSAM; the dedicated tooling for that (PhotoDNA,
Google CSAI Match) is gated to vetted large platforms and hash-matches only
*known* material, so it is unavailable and largely inapplicable to live
screen capture. The practical instrument is a **general NSFW/nudity
classifier used as a proxy**: this is not a nudity platform, so *any*
sustained high-confidence NSFW signal is grounds to flag — and the worst
category is a subset of what such a classifier fires on. The milestone must
be honest about this: it detects skin, not legality; a human decides.

**Depends on R39.** A verdict without an actuator is useless. Fleet-wide
kill, the reclaim-proof durable ban, the terminal close code and the
operator notification surface are all R39 deliverables; R40 is a *producer*
of flag/kill events into that machinery, not a second enforcement path.

**Why this is wanted**: R23 gave the platform usage terms and R39 gives the
operator enforcement, but both assume the operator *finds out*. A
single-operator platform has no 24/7 eyes; automatic screening closes the
gap between "abusive broadcast starts" and "operator learns of it" from
hours to seconds. Doing it deliberately also puts the operator in a better
legal position than informal spot-checking (see the DSA notes in the design
questions).

**Posture: flag-and-notify, not auto-block.** Sampler scores keyframes;
above threshold it pages the operator and pins the broadcast to the top of
the R39 portal; the operator joins, judges, and kills/bans through R39.
Auto-terminate exists only as an optional, very-high-confidence,
sustained-signal tier (defaults conservative or off) — a false auto-kill on
a known-operator platform costs more than minutes of human latency.

**Scope sketch**:

- **A sampler service, not relay code.** A separate deployable that attaches
  to each live broadcast and periodically obtains its **latest keyframe** —
  keyframes are self-contained, ride reliable streams, and the hub already
  caches one per broadcast, so sampling costs one decode every few seconds
  per broadcast, entirely off the hot path (zero viewer-latency impact).
  Candidate taps: pull like an internal edge via `/internal/subscribe/{id}`,
  or a new internal "current keyframe" endpoint on the relay. The sampler
  carries the heavy dependencies (H.264/VP9/VP8 decode via libavcodec or an
  ffmpeg subprocess; ONNX runtime for the model) so the relay image stays
  lean. Default **off**, internal-only — the `gawk-telemetry` posture.
- **Classifier**: a self-hostable NudeNet-class NSFW model (ONNX, CPU-fast).
  No external API — verdicts on captured screens never leave the deployment.
- **Scoring with hysteresis**: decisions on a sustained window of sampled
  keyframes, never a single frame (game content produces skin-toned false
  positives constantly).
- **Notify + act through R39**: a flag event carries broadcast ID (HMAC'd or
  raw per R39's decision), timestamps, scores — and pushes an operator
  notification. Kill/ban is invoked via the R39 API, never directly.
- **Evidence is metadata only.** Flagged *frames* are never persisted — if
  the flag is right, retaining the material is itself the legal hazard. The
  operator inspects by joining the live broadcast (which R39 enables).

**Key design questions**:

- **Where the sampler lives**: a new top-level module (fifth), or a second
  binary in `gawk-server`'s module sharing the wire/edge-pull code it needs?
  Fixes the Helm/release-please footprint; interacts with R39's same
  question about the portal.
- **Model selection and thresholds**: which open model, what precision on
  *game* footage (the dominant legitimate content), what sampling cadence ×
  hundreds of broadcasts costs in CPU, and whether the auto-terminate tier
  survives design at all.
- **Decode dependency shape**: cgo libavcodec vs. ffmpeg subprocess — image
  size, CVE surface, and crash isolation (a malformed bitstream must kill at
  most one sample, never the sampler).
- **Legal fit (DSA)**: under DSA Art. 7 (Good Samaritan), voluntary
  own-initiative detection does **not** forfeit the Art. 6 hosting-liability
  exemption — but knowledge gained **must be acted on expeditiously**, so an
  unwatched flag queue is legally worse than no scanner. The design must
  ensure a flag always reaches a human (or the auto-tier) — no silent
  backlog. Also decide what, if anything, triggers a report to authorities
  (Finland: police / NCMEC-equivalent routing) and document it in the R23
  terms.
- **Knob plumbing**: everything (enable, cadence, thresholds, auto-tier)
  through `registryOptions`-style flags + `GAWK_*` envs + Helm values in
  whichever module it lands — the R2 lesson applies verbatim.

**Non-goals**: CSAM hash-matching (tooling is gated and inapplicable to live
capture — revisit only if access is ever actually obtainable); audio
analysis; copyright/DMCA detection; text/chat moderation (there is no chat);
persisting flagged media; any viewer-side scanning or identity; building
enforcement machinery of its own (that is R39's job).

**Status**: designed 2026-10-12 in [docs/71](docs/71-content-flagging.md)
(owner decisions OD1–OD14; the sketch above is superseded where they
differ — notably reporting to authorities is out of scope and the sampler is
a fifth module). CF0–CF8 implemented 2026-10-13, CF0's licence gate passed
(docs/71 §8.1). CF9 — calibration on the reference deployment in `observe`
mode, then the switch to `flag` — is open.

---

## R41 — Test coverage measurement and badges

**Goal**: know how much of each component its own suite executes, keep that
number from silently falling, and show it. Eight suites across four
toolchains report coverage in four formats; one normaliser turns them into
one record, each component's own CI job gates itself against a floor in
`coverage-floors.json`, and pushes to `main` publish shields.io endpoints to
an orphan `badges` branch that the root README and every component README
point at.

**Why a self-owned branch rather than Codecov**: CI here is publish-only and
holds no credentials for anything else, and a coverage report is a file-by-file
map of the source tree. The branch costs the PR diff-coverage comments a
hosted service would give; the floor gate is what actually changes an outcome,
and it needs no account. See [docs/43](docs/43-coverage-reporting.md) D1.

**Non-goals**: a coverage target (the gate is a floor, not an aspiration);
counting the E2E and kind tiers, which prove things unit tests cannot and
belong to no single component; and excluding the paths CI structurally cannot
reach (the Gio GUI, the Windows capture and encode stack) — they stay in the
denominator, and the floors are set against a baseline that includes them.

**Status**: designed + implemented 2026-09-02, chunks CV1–CV6
([docs/43](docs/43-coverage-reporting.md)). Measured baseline **74.6%
aggregate** (24,548/32,893 units): `gawk-admin-ui` 91.5%, `gawk-server` 81.9%,
`gawk-broadcast-windows` 80.3%, `gawk-app` 79.7%, `gawk-admin` 78.9%,
`gawk-telemetry` 67.3%, `gawk-broadcast` 64.4%, `gawk-telemetry-ui` **18.7%**.
The dashboard SPA is a finding rather than a datum — it ships in an image and
is tested like a prototype; the floor gates it where it stands rather than
blessing it. `gawk-broadcast` is the one number structurally depressed by code
CI cannot reach (its Gio GUI needs a display).

---

## R42 — Rooms

**Goal**: a **room** is a logical collection of broadcasts that people join
*as participants* rather than as viewers of one stream. The broadcast is
unchanged — `/publish`, `/subscribe`, the keyframe cache, the DVR ring and
the cluster edge-pull path are untouched — and a room is control-plane
state layered on top: which broadcasts are attached, who is present, and
later what else the room can do. Two kinds: **static** rooms are
preconfigured with a stable slug (`TuhisRoom`) and reached by link;
**dynamic** rooms are minted on demand with a six-character code and joined
from the same join box as a broadcast. A broadcaster can attach their
broadcast to any room at any time, and their room experience is the
participant view plus their own tile's controls.

**Why this is wanted**: the common use is a friend group in a voice channel
while one or more of them stream. Every extra streamer today is another
code to paste and another tab, with nothing saying the tabs belong
together. Multi-POV watching with instant switching and a roster is the
missing piece on its own; the room model is also the object that voice
(a Mumble bridge) and room chat attach to later, and the design reserves
explicit hooks for both without building either.

**Scope sketch** (settled with the owner, [docs/44](docs/44-rooms.md) §2):

- Rooms are `Room` custom resources (the R39 `Ban` pattern) — static ones
  written by `gawk-admin` or `kubectl`, dynamic ones written by the relay at
  mint — carrying everything another pod needs to adopt the room, and
  **never the participant list**. Home pod by consistent hash with lease
  fencing; other pods proxy room control; media is never proxied.
- Room control is one new WebTransport route, `CONNECT /room/{code}`, with
  four new wire types (0x13–0x16) and close code 4007, mirrored in all four
  wire implementations. Attach proof is the broadcast's existing resume
  token; dynamic rooms carry a creator token, static rooms an attach secret.
- Room view: grid by default, focus mode, and a "hide videos" mode that
  keeps a participant in the room with no media sessions. It keeps the
  viewer's cinematic language — video edge to edge, header and footer
  overlays that fade on idle — with an optional, pinnable people-and-chat
  side panel. Audio follows the mode: focus plays one POV, grid mixes every
  tile with per-tile volume and a master. Nickname per session, no
  accounts. Dynamic rooms are created only from a running broadcast; the
  landing page is unchanged. Native broadcasters attach by flag/profile
  and get an "open room view" action.
- Every knob through `registryOptions`; `-rooms` defaults off.

**Non-goals**: voice, chat, input forwarding and room recording (hooks
only); thumbnails for non-focused tiles (listed follow-up); accounts;
cross-relay rooms; any change to the media wire.

**Status**: designed 2026-09-03; the UI/UX design pass was done the same
day in Claude Design ([docs/44](docs/44-rooms.md) §4.9 revision and §12);
**implemented 2026-09-04**, chunks RM1–RM9, with deviations and the
verified-by table in [docs/44](docs/44-rooms.md) §11. Open: the §10 manual
pass on the reference deployment.

## R43 — Relay refusal reasons the browser can see

**Goal**: when the relay refuses a dial — at capacity, wrong publish
secret, unknown broadcast, banned — the browser shows *why*, the way the
native broadcasters already do.

**Why this is wanted**: the relay answers every refusal precisely, as an
HTTP status on the `CONNECT` request before the WebTransport upgrade. The
natives read that status; the browser cannot — the WebTransport JS API
exposes neither the status nor the body of a refused `CONNECT`, so every
refusal reads "WebTransport connection rejected" on the broadcaster and
"Streamer offline" on the viewer. Found on the dev stack on 2026-09-05: a
relay at its broadcast cap, an opaque error in the page, the real reason
only in the container log.

**Scope sketch** ([docs/45](docs/45-relay-refusal-reasons.md) §2): the one
reason-bearing channel a browser has is an accepted session closed with an
application code and a reason string, which the relay already uses for the
post-upgrade capacity race. Policy refusals move behind the upgrade and
get proper close codes (4008 at capacity, 4009 unauthorized, 4010 not
found, 4011 forbidden) mirrored in all four wire implementations; the
reason string stays diagnostic, the code is what every client renders.
Rate limiting and draining stay pre-upgrade — the abuse gate bounds the
cost. In the browser a close before the announce is a connect failure
(no resume scheduled), and R37's "prompt for a secret on any foreign-relay
failure" heuristic becomes exact. Natives add the codes to their terminal
sets. docs/07's pre-upgrade decision is recorded as reversed, with the
evidence.

**Non-goals**: rendering the relay's free-text reason (a third-party relay
must not put words in the UI); any preflight endpoint; changing what the
relay decides — only how it says it.

**Status**: designed 2026-09-05 ([docs/45](docs/45-relay-refusal-reasons.md)),
chunks RR1–RR5, not started. Non-mandatory; proposed as a follow-up PR to
R42 because it changes relay behaviour every client depends on.

---

## R44 — App icons for the native broadcasters

**Goal**: both desktop broadcasters carry the gawk lightning bolt — the
same mark the web app uses as its favicon — as a proper application icon:
in the window title bar, the taskbar/dock, the Windows Explorer file
listing, and the Linux application launcher. Today neither app has any
icon at all: the Gio window is title-only
(`gawk-broadcast/cmd/gawk-broadcast-gui/main.go`), the Slint `MainWindow`
declares no `icon`, and the EXE carries no resource. The only "icon" in
either tree is the stock freedesktop `video-display` name the Linux
notifier borrows.

**Why this is wanted**: a nameless generic-window glyph in the taskbar is
the first thing a friend sees after the SmartScreen prompt, and it reads as
"unfinished". It is also the cheapest brand-consistency win available: the
mark already exists, the web app already ships it, and nothing in the
pipeline is touched.

**Owner decisions (2026-09-10)**:

- **Design: the flat bolt on a rounded purple tile.** One shared source
  SVG — the bolt path lifted from `gawk-app/public/favicon.svg`, rendered
  light on a `#863bff` rounded square. The favicon's glow layers (fifteen
  blurred ellipses, `color(display-p3 …)` fills) do not survive icon
  rasterizers and are not carried over; the web favicon itself stays as it
  is. The tile is what keeps the mark legible at 16 px and on a dark
  taskbar, which a bare bolt on transparent is not.
- **One source of truth, generated derivatives checked in.** The SVG lives
  once at the repo root (`assets/icon/`), and a script produces the PNG
  size set, the `.ico` and any platform bundle from it. The PNG/ICO
  outputs are committed so neither build needs an SVG rasterizer, but a CI
  check regenerates them and fails on drift, the same shape as the wire
  golden vectors.

**Scope sketch**:

- **Linux (`gawk-broadcast`)**. Gio exposes no window-icon option on X11
  or Wayland; the desktop resolves the icon from the Wayland `app_id` /
  X11 class hint through a `.desktop` entry and the hicolor icon theme.
  So: set `gioui.org/app.ID` (today it defaults to `os.Args[0]`'s
  basename, which is fragile), ship `gawk-broadcast.desktop` plus the
  hicolor SVG/PNG set in the release tarball, and give INSTALL.md the
  `~/.local/share/{applications,icons}` steps (or an `install-desktop`
  helper). The D-Bus notifier switches from the stock `video-display`
  name to the installed icon, with the stock name as fallback when the
  desktop entry is not installed. The CLI binary and `gawk-pw-helper`
  are untouched.
- **Windows (`gawk-broadcast-windows`)**. Two separate surfaces: the
  Slint `Window.icon` property covers the title bar and taskbar at
  runtime (toolkit-level, cross-compile-safe), and an embedded resource
  (`winresource`/`embed-resource` in the app crate's `build.rs`) covers
  Explorer and the "unknown publisher" dialog. The resource step is the
  one real risk: the build cross-compiles on Linux with cargo-xwin and
  clang-cl (docs/38 D18), so it must go through `llvm-rc`, never
  `rc.exe`; the design doc owns proving that in CI before anything else.
- **Both**: no change to wire, relay, engine or viewer; icon files are
  release assets, not runtime downloads.

**Key design questions**: whether the Linux tarball should grow an
`install-desktop` subcommand or stay a documented copy (a subcommand
touches the same "known operator, no installer" posture as docs/19
Decision 24); whether the tile colour needs a dark-theme variant; and
whether the Gio `app.ID` change should land as a separate, earlier
commit, since it changes what window managers key their per-app settings
on.

**Non-goals**: a tray icon (R14 Decision 15 / docs/38 OD7 — still
deferred, and a launcher icon is not a tray icon); an installer, code
signing or winget (docs/38 OD6/D17, and see R45 for where signing may
return); redesigning the web favicon; macOS.

**Design** ([docs/53](docs/53-app-icons.md)): decisions D1–D10 settle the
key questions above — the tarball ships `share/` + `install-desktop.sh`
rather than a subcommand (D4); one tile, no dark variant (D1); the Gio
`app.ID` change is its own commit inside the PR (D3). The Windows resource
goes through **no resource compiler at all**: a generated `.res` is a
committed derivative and the linker takes it directly (D7), with CI
verifying the EXE's resource tree (D8).

**Status**: designed + **IC1–IC5 implemented 2026-09-18**. Remaining: the
on-desktop manual pass in docs/53 §4 (GNOME/KDE launcher and taskbar;
Explorer, the publisher dialog and the taskbar on Windows).

---

## R45 — Update notification for the desktop broadcasters

**Goal**: a broadcaster running `gawk-broadcast` or `gawk-broadcast-windows`
learns that a newer release exists without visiting GitHub. Today there is
no version check anywhere: both apps show their own build in the window
(R14 V9, R34 WB9) and report the bare release to telemetry (R28), but
nothing ever compares that against what is published. docs/38 lists
auto-update as an explicit non-goal (OD6) and pencils in "a version-check
toast" as a later convenience; this is that item, with its scope decided.
Installing the update from inside the app was originally this milestone's
second phase and is now **R47**, split out 2026-09-15 because it is gated
on a release signing key that does not exist yet.

**Why this is wanted**: the desktop apps are distributed as fixed-name
GitHub Release assets that a friend downloads once and never again. Every
fix to the encoder cascade, the portal path or the wire mirrors then takes
effect only for people who happen to re-download, and the operator has no
way to retire a broken build short of telling everyone in person. The
relay side is redeployed automatically on every release; the client side
is the one place a release does not reach.

**Owner decisions (2026-09-10)**:

- **Notify first, install-in-place later.** This milestone ships the
  check plus an "update available" notice in both GUIs (and a one-line
  hint in the CLI's startup log) linking to the release page. Download,
  verify, replace, relaunch is R47.
- **Check on startup, default on, opt-out.** One request at launch, never
  during a live broadcast, at most once a day (last-checked timestamp in
  the existing settings store). `-no-update-check` /
  `GAWK_NO_UPDATE_CHECK=1` and a GUI setting turn it off. This is the first
  outbound call the apps make that is not to a relay and telemetry is
  default-off, so the request must carry nothing identifying: a plain
  `GET` for a static file, no version or ID in the URL or headers.
  The READMEs and the R23 terms name it.

**Design** ([docs/47](docs/47-desktop-update-check.md)):

- **Version source**: the per-component `latest.json` R46 publishes to the
  `badges` branch, at a compiled-in URL. Not the GitHub API (wrong release
  in a monorepo, rate-limited), and not the relay's `RelayIdentity`: a
  third-party relay must never steer which binary a broadcaster runs.
- **Compare**: the `X.Y.Z` release part only (`version.Release` in Go,
  `version::RELEASE` in Rust), strictly newer; `+g<sha>` and `.dirty`
  builds are never nagged about their own release. Manifest validation
  mirrors the site's (`schema`, component, version regex, URL prefixes);
  any failure is "no update".
- **UI**: a dismissible line under the version badge in both GUIs
  ("v1.15.0 available — release notes") that opens the browser; the CLI
  logs once. Dismissal is per version. No toast: KDE's portal and Focus
  Assist both swallow them exactly when a broadcaster is at the keyboard.
- **No new dependencies**: Go stdlib; the Rust side reuses `ureq` on
  rustls in `gawk-engine`, so docs/38 D18's cross-compile surface is
  untouched.
- **Retraction**: republish the manifest at the previous version plus a
  `fix:` release; the notice never says "downgrade".

**Non-goals**: downloading or installing anything (R47); winget, flatpak,
AppImage, an MSI or any package-manager distribution — the portable-binary
posture stands (docs/38 OD6, docs/19 Decision 24); updating the browser app
(the SPA is redeployed cluster-side on every release); a "minimum client
version" the relay enforces (a compatibility break is handled by the wire
mirrors' golden vectors and close codes, not by refusing old clients); any
relay-driven update channel.

**Depends on**: R46 (shipped). R44 is a natural sibling (both touch the
same release packaging and READMEs) and the two should land as
separate PRs.

**Status**: implemented 2026-09-30 — AU3, AU4 and AU5 in one PR
([docs/47](docs/47-desktop-update-check.md) §7). AU1 and AU2 (the Go app)
are not built: the Go broadcaster is frozen (docs/58 OD6), and Linux users
get the check from the Rust app. The terms sentence landed without a
`termsVersion` bump (D12's recommendation). Open: a glance at the notice on
a Windows machine or VM when the next desktop release is out (AU4's manual
line).

---

## R46 — Download section on the project site

**Goal**: the landing page at https://tuhis.github.io/gawk/ offers the
native broadcasters directly — one card per platform with the newest
version, its date and size, a download button and the file's SHA-256 — and
keeps itself current across releases without anyone touching `site/`.

**Why this is wanted**: the native apps are the one part of gawk a user has
to download, and the site did not offer them. The releases page holds six
components' worth of tags, so "get the Linux app" meant knowing which of
them to look for.

**Owner decisions (2026-09-14)**:

- **Version source: a per-component `latest.json` on the `badges` branch**
  — the manifest R45 sketched, shipped now, written by the attach job that
  already uploads the binaries and only after that upload succeeded. Not the
  GitHub API (`releases/latest` names the wrong component; the list endpoint
  is rate-limited per visitor), and not a Pages-time render (the release
  commit lands minutes before its assets exist).
- **On the landing page**, between "Run it" and "Browser support", plus a
  nav link. No hero call-to-action: the hero stays on the browser-first pitch.
- **The first two manifests are seeded from the shipped assets**, not from
  a backfill rebuild, so the checksums stay those of the binaries on the
  release pages.

**Chunks**: DL1 writer + action + attach wiring; DL2 seeding; DL3 the
section; DL4 docs; DL5 the SPA landing footer's About / Get the app links
(docs/46 §6). Design and acceptance criteria:
[docs/46](docs/46-site-downloads.md).

**Status**: implemented 2026-09-14 (DL1–DL4 in one PR, DL5 in a second).
DL2 done the same day, after the merge: `manifest.py build` against the
downloaded `gawk-broadcast/v1.13.0` and `gawk-broadcast-windows/v1.3.0`
assets, pushed to `badges`; the live section fills in.

---

## R47 — Signed in-place update for the desktop broadcasters

**Goal**: the "vX.Y.Z available" line R45 puts under the version badge
becomes an **install and relaunch** button: the app downloads the newer
release, verifies it, replaces itself and relaunches on click. This was
R45's second phase, split out 2026-09-15.

**Why this is wanted**: R45 removes "not knowing"; the manual download,
unpack and replace that follows is still the step that keeps most fixes
from reaching most people. The relay and the SPA are redeployed on every
release; the desktop apps should be one click behind, not one afternoon.

**Why it is separate**: trust. Both binaries are unsigned by design
(docs/38 D17; the Linux release job's own comment), which is acceptable for
a manual download from a page the user is looking at and not for code that
replaces itself over a chain whose only anchor is TLS to GitHub — anyone
who can write the `badges` branch could otherwise point every broadcaster
at an arbitrary binary. So the release set gets a signature first.

**Owner decisions (2026-09-10, carried over from R45)**:

- **Gated on a release signing key.** Detached minisign/ed25519
  signatures, produced in CI from a repository secret, verified against
  a public key compiled into the apps; docs/38 D17's "unsigned by design"
  is revisited for this milestone only.
- **"Download ready, click to install."** The app never restarts itself;
  the button is disabled while a broadcast is live.

**Design** ([docs/48](docs/48-signed-in-place-update.md)):

- **One signature over `SHA256SUMS`** (`SHA256SUMS.minisig`, attached by
  the desktop attach job and therefore listed in the R46 manifests with no
  writer change; the frozen Go app is not signed), not per-asset and not over the manifest. **One public key
  compiled in** (owner decision 2026-10-01; two keys, current + next, was
  the earlier design). A planned rotation, or one after a leak, is a
  bridge release signed with the old key that carries the new one; the
  leak case is also the revocation. A lost key means one manual download
  for everyone, prompted by the R45 notice.
- **Verify before touching anything**: signature, then the asset's hash
  against `SHA256SUMS`, then rename. Refuse any version ≤ the running
  one, so a compromised manifest is a no-op rather than a rollback.
- **Windows**: download `<exe>.new`, rename the running EXE to `.old`,
  rename `.new` into place, relaunch, delete `.old` next start. No helper
  process. Self-written files carry no Mark-of-the-Web, so SmartScreen is
  expected not to re-prompt — an acceptance criterion to verify on a real
  machine, not an assumption; if it fails, Windows stops at "download
  ready".
- **Linux tarball**: staging dir beside the binary, verify, one rename of
  `gawk-broadcast-linux`, relaunch from the path saved at startup (after
  the swap `/proc/self/exe` reads `… (deleted)`); a non-writable
  directory falls back to the R45 notice.
- **Linux `.deb`** (R61, added 2026-09-30): never swapped in place, since
  `/usr/bin` belongs to dpkg. The notice names
  `gawk-broadcast_<version>_amd64.deb` and the `sudo apt install` line.
  No `pkexec`; an apt repository (docs/63 D7) remains the real in-place
  path if the `.deb` catches on.
- **macOS**: a notarized bundle swap, designed in docs/54 D17 on top of
  this milestone's signing and verification.
- **No new crate** for verification: `ring` (already in the lockfile via
  rustls) verifies ed25519.

**Non-goals**: Authenticode / a code-signing certificate (revisit only if
the SmartScreen expectation fails); a helper updater binary; auto-restart;
installing while live with a deferred relaunch; winget, flatpak, AppImage,
MSI (docs/38 OD6, docs/19 Decision 24).

**Depends on**: R45 (the check, compare, opt-out and notice are reused
unchanged; shipped 2026-09-30); a minisign key pair and two repository
secrets (generated and set 2026-10-01, key ID `EFB62FBC86D13877`).

**Status**: designed 2026-09-15, refreshed 2026-09-30 (one attach job,
Rust only, D6 rewritten for the one-binary tarball, D9 for the `.deb`);
**implemented 2026-10-01**, SU1–SU5 in one PR. The implementation adds one
rule to D3: the version installed is the one in the signed trusted comment,
never the manifest's, so a manifest cannot pass off an older signed release
as newer. Owner-pending: the first release carrying `SHA256SUMS.minisig`,
and the SU3 (Windows VM, SmartScreen) and SU4 (`~/Downloads` tarball,
`.deb`) passes, which need two signed releases. Details in
[docs/48](docs/48-signed-in-place-update.md) §7.

**Field fix 2026-10-02** (SU6, SU7): no release from 2.2.0 to 2.4.0 ever
installed in place. ureq refuses a body of exactly its byte limit, and the
limit was each file's exact size, so every download failed and the notice
stayed a release-page link without saying why. Fixed and checked live
against the published 2.3.0; installs on those three versions download the
fix by hand once. The notice moved to the top of the Ready page, says which
step it is at, says why when it falls back to the release page, and Check
now retries a failed download ([docs/48](docs/48-signed-in-place-update.md)
§8).

---

## R48 — OpenAPI contract for the `gawk-admin` API

**Goal**: `gawk-admin`'s `/api/v1` — and the signed webhooks it sends —
described by a machine-readable OpenAPI 3.1 document that lives in the
repository, is served by every deployment at `GET /api/v1/openapi.json`,
and cannot drift from the handlers without failing `go test`. External
software integrates against the document, not against the Go.

**Why this is wanted**: the API has been real since R39 — bearer-JWT
authenticated, a fixed error envelope, cursor pagination, three-outcome
mutations — but its only consumer is the SPA in the same binary and its
only description is the route table in docs/42 §4.7, which has already
drifted from what shipped. The first external consumer is R49's Mumble
bot, in its own repository; "read the handlers" is not a contract it can
be built against.

**Owner decisions (2026-09-15)**:

- **Hand-written, in the repository, reviewed like code** — no generator,
  no annotations, no new Go dependency in the auth-bearing module. The
  three-outcome mutation grades and the "secrets never appear" rules are
  prose either way.
- **Served by `gawk-admin`**, unauthenticated like `/auth/config`, with
  the deployment's base URL substituted; **an embedded Redoc page** behind
  the normal login (Swagger UI in the first cut; swapped 2026-09-17 on how
  the page reads, losing "try it out" and, with it, the only reason a
  third-party bundle was handed an access token). **2026-09-21 (OA5)**: the
  page gains an in-house **Console** drawer — pick an operation, fill its
  parameters and the pre-filled example body, send as the signed-in
  operator through the session, read the response, copy the `curl` line
  with a `$TOKEN` placeholder. First-party code beside Redoc, which stays
  token-free; the request path is built relative from the document, so
  the token cannot leave the origin.
- **The contract is the whole deliverable.** gawk ships no client package;
  a consumer generates or hand-writes one from the document.

**Scope sketch** ([docs/49](docs/49-admin-openapi.md) §2): the route
registration becomes a declared table so a Go test can walk it in both
directions — every route documented, every documented operation
registered, every error `code` and event `type` in the enums, every
example decoding into its handler's type with unknown fields refused;
`redocly lint` in the `admin-ui` CI job; a link to the R51 event catalogue
instead of an OpenAPI `webhooks` section (revised 2026-09-16);
`x-gawk-roles` per operation; `x-gawk-sensitive` marks on every response
that may carry a raw ID, code or IP; `info.version` kept by release-please;
an additive-only-within-v1 promise stated in the document itself; a
self-hosting recipe for a service identity on the client-credentials grant.

**Non-goals**: a generated client; describing the relay's
`/internal/admin/*` (its contract is the `adminapi` Go package) or the
telemetry ingest; a `/api/v2`; JSON-Schema-validating every response in
tests (a dependency for a check the example round-trip mostly covers).

**Status**: ✅ shipped 2026-09-16 — chunks OA1–OA4 in
[docs/49](docs/49-admin-openapi.md), which records what deviated from the
design. `GET /api/v1/events` gained the `?type=` filter D3 (d) assumed and
the handler had never had; the list envelopes became declared Go types, which
is what makes the example round-trip a real check. R49 depends on this.

---

## R49 — Rooms read API and room activity events

**Goal**: external software — first, a Mumble bot in its own repository —
can ask `gawk-admin` which rooms are live, who is in one and what is
streaming there, receive a join link to post, and be told when a stream
attaches or a person arrives. Two `GET`s, a read-only role, and four
opt-in webhook events.

**Why this is wanted**: R42 named a Mumble bridge as the first room
integration and reserved hooks for it (docs/44 §4.11). Before a bridge,
the useful and cheap thing is a bot that reads room state and posts into
the voice channel — but today the only machine-readable room data is the
`Room` CR, which by design never holds the roster, and the only API role
is `operator`, which can kill and ban.

**Owner decisions (2026-09-15)**:

- **Full detail: attachments and the live roster.** The roster exists
  only in the home pod, so the relay gains one read-only route on its
  credential-gated ops listener (`/internal/admin/rooms`, the docs/42 §4.5
  pattern) and relayscan scrapes it with the same 2 s cache.
- **A new `rooms-reader` role**, granted to an OIDC client-credentials
  service identity, that reaches exactly the two room `GET`s and `/me`;
  the operator role is not handed to a bot.
- **The raw room code and a join link are returned to that role** — a
  scoped relaxation of docs/44 D16 on docs/42 D8's terms; posting a way in
  is the bot's purpose.
- **Webhooks, sourced from the R50 bus** (revised 2026-09-16 — the
  first draft's five-second poll-and-diff watcher was rejected: no
  periodic polling): `room.attached`, `room.detached`,
  `room.participant_joined`, `room.participant_left`, **opt-in per
  webhook** so the ops pager on an operator's phone never buzzes on a
  join. With the bus off, the read API works and the activity webhooks
  never fire.
- **The bot lives elsewhere**; gawk ships the API and its OpenAPI
  description (R48), nothing bot-specific.

**Scope sketch** ([docs/50](docs/50-rooms-read-api.md) §2): `adminapi`
room types shared between relay and portal (reuse, never mirror);
`GET /api/v1/rooms` as summaries with counts and `live`,
`GET /api/v1/rooms/{name}` with `attachments[]` and `participants[]`
(nickname, kind, streaming, speaking, the reserved identity); a `Room`
that no reachable pod is home for renders from the CR with `live: false`;
an `events` filter on webhooks (one expand-only migration) over the
activity events R50 ingests, delivered as the bus event's CloudEvent under
the R51 contract (revised 2026-09-16; since 2026-09-22 nothing is stripped
from it — [docs/52](docs/52-event-contract.md) D9 delivers the room code and
broadcast ID in cleartext) — never an IP; the portal's Rooms view shows the
same roster.

**Non-goals**: the bridge itself, voice, chat; any periodic polling in
`gawk-admin`; a server-push feed from `gawk-admin` (SSE noted as a later
option); a public relay route for bots; a static bot token; a generic
`reader` role over every `GET`; storing the roster in the CR.

**Depends on**: R48 (the document and its drift check exist before these
routes land), R50 (the activity events), R51 (the webhook format RA4
delivers) and R42.

**Status**: designed 2026-09-15, revised 2026-09-16, **implemented
2026-09-29** — chunks RA1–RA5 in [docs/50](docs/50-rooms-read-api.md), whose
§7 records what the implementation decided where the design was silent (the
merge lists scan-only rooms too; an empty `events` list receives nothing; a
`PUT` replaces the filter). Open: RA5's two recipe runs (compose stack,
Keycloak on the reference deployment) and the end-to-end success criterion
on the reference deployment with the R50 bus on.

---

## R50 — Relay event bus over NATS JetStream

**Goal**: the relay tells the rest of the system what is happening the
moment it happens — a broadcast starts, stalls or ends, a room is minted
or ends, a stream attaches, a person joins, a viewer count moves — by
publishing to an operator-provided NATS JetStream. `gawk-admin` consumes
the stream instead of scraping and sweeping; anything else the operator
grants a credential to can consume it too. **Nothing polls.**

**Why this is wanted**: everything the portal knows about live state it
learns by asking — `relayscan` on request, the reconciler's room sweep
once a minute — and the first draft of R49 turned that into events by
polling the merged room view every five seconds and diffing. The owner
rejected periodic polling outright (2026-09-16). The relay already fans
every one of these transitions out to room participants and to the
`Room` CR; the same points can publish to a bus, and then a Mumble bot, a
webhook or a dashboard is one subscription away from the truth with no
scrape in the loop.

**Owner decisions (2026-09-16)**:

- **Everything on the bus**: room lifecycle, attachment and participant
  changes, broadcast lifecycle, *and* viewer-count and stall deltas
  (coalesced to at most one per key per five seconds).
- **JetStream, at-least-once**: a persisted stream with a day of history
  and a durable consumer, so a portal restart or leadership move loses
  nothing; `gawk-admin` deduplicates on a per-pod sequence for
  exactly-once at the table.
- **NATS is operator-provided**, URL and credential Secret in both
  charts' values — the Postgres posture. **Default off everywhere; off is
  byte-identical.**
- **R49 keeps its events and takes them from here.**

**Scope sketch** ([docs/51](docs/51-relay-event-bus.md) §2): one relay
package owns the NATS client behind a non-blocking bounded channel, so
the media path never waits and overflow is a counted drop; every message
is a CloudEvent under the R51 contract (revised 2026-09-16); subjects carry
HMAC'd keys, payloads carry raw IDs and codes (internal tier, like the
CRs), never IPs; the home pod publishes room events and the origin pod
broadcast events; `gawk-admin` creates the stream, consumes on the leader,
ingests activity rows with a `source` unique key, retires the room sweep
when the bus is on, and shows bus health on `/relays`; import-containment
tests in both modules keep the client library in one package each;
permission-scoped NATS users (publish-only for relays, one stream for the
portal, subscribe-only for a direct consumer such as the bot).

**Non-goals**: replacing `relayscan` with a bus-fed cache (the hook is
there; its failure model deserves its own milestone); a NATS subchart;
core NATS; blocking or retrying publishes in the relay; any HTTP push
from the relay to the portal.

**Depends on**: R42 for the room events; R48 for the events-feed
contract changes; R51 for the envelope, schemas and catalogue (EB1 after
EC1). R49's RA4 depends on this.

**Status**: ✅ shipped 2026-09-18 — EB1–EB5, in
[docs/51](docs/51-relay-event-bus.md) (§0 lists where the implementation
departs from the design). It publishes R51's contract, which shipped first.
EB6 (2026-09-21) followed the first reference deployment: a configured bus
is never abandoned (D11), and the chart bug that CrashLoopBackOffed the
portal on its own default `eventbus.maxBytes`.

---

## R51 — Event contract: CloudEvents, JSON Schema, AsyncAPI

**Goal**: every event gawk emits — on the R50 bus and in a webhook — is a
CloudEvents 1.0 event whose `data` has a published JSON Schema, listed in
one AsyncAPI 3.0 catalogue that every deployment serves, delivered over
HTTP per Standard Webhooks, under naming, versioning and deprecation rules
that `go test` enforces. External software integrates against standards
and a served document, not against gawk's envelope or its Go.

**Why this is wanted**: R50 was about to give gawk a second hand-rolled
event envelope beside the R39 webhook one, both documented in prose, with
no schema files and no rule for change — and review of the R50 draft
already caught one type string meaning two payload shapes. This is a
public project; the owner's framing (2026-09-16) is longevity over quick
wins. Webhooks have no production consumer yet, so the wire format can be
replaced now at no cost, and only now.

**Owner decisions (2026-09-16)**:

- **CloudEvents 1.0, structured JSON, on both channels**, adopted as a
  spec without its SDK; no gawk envelope, no extension attributes.
- **One JSON Schema 2020-12 per event type in a new public
  `gawk-server/events` package** (the `wire` posture: reuse, never mirror),
  with sensitive properties marked so one schema serves the bus and its
  webhook projection.
- **AsyncAPI 3.0 as the catalogue and the registry**, hand-written beside
  the schemas, linted in CI, served at `/api/v1/asyncapi.json`; a message's
  presence under the `webhook` channel *is* webhook eligibility.
- **Standard Webhooks replaces the `X-Gawk-*` headers and `sha256=`
  signature**; nothing runs alongside.
- **Rules with tests**: reverse-DNS types under `fi.ioio.gawk`, additive
  within a type, a new versioned type for a breaking change with a
  measurable deprecation window, and a Go drift gate in both modules with
  a test-only validator.

**Scope sketch** ([docs/52](docs/52-event-contract.md) §2): the envelope
mapping (`id` = `<pod>:<seq>` on the bus, `source` per producer,
`subject` = the HMAC'd key, `dataschema` = the schema `$id`); the schema
package, `$id` scheme and the deferred site resolution; the AsyncAPI
channels, `x-gawk-since`/`x-gawk-status`, the served bundle and the CI
filter fix the R48 lint step also needs; the one-schema-two-projections
rule; Standard Webhooks headers, signed material and the `whsec_` key
rule; the lifecycle rules; the drift tests; and what moves in R48 D7,
R49 D7 and R50 D3.

**Non-goals**: `cloudevents/sdk-go`; binary content mode; a schema
registry service or Protobuf/Avro; describing bus events in OpenAPI;
making the schema `$id` resolve on the project site (deferred with its
reason); signature-key rotation (the header format leaves room).

**Depends on**: R48 OA1–OA2 (route table, `EventTypes` helpers, the
serving package) before EC2–EC3; EC1 stands alone. R50 EB1 and R49 RA4
depend on this.

**Status**: shipped 2026-09-17 (EC1–EC4); what landed and the decisions
taken on the way are in [docs/52](docs/52-event-contract.md) §7. **Revised
2026-09-22**: D9 makes every event name its broadcast or room in cleartext —
`subject` is the raw ID or room code, the webhook projection strips
nothing, every room event carries `displayCode`, and the `summary` sentences
name the broadcast ID or the room's display code too
([docs/52](docs/52-event-contract.md) §8).

---

## R52 — Native macOS broadcaster

**Goal**: a macOS counterpart to `gawk-broadcast` (R14, Linux) and
`gawk-broadcast-windows` (R34) with the same two capture modes — **share one
application** (its window plus only that app's audio) or **share the whole
desktop** (plus system audio) — hardware video encode only, and the same
engine semantics the relay and viewer already know. Zero relay, wire-format
or viewer change; the protocol does not change, only who else speaks it.

**Why**: the same driver as R34, not R14. WebCodecs already hardware-encodes
on macOS, so the browser broadcaster is fine for encode; what it cannot do
is capture fidelity — `getDisplayMedia` on macOS gives whole-screen or one
window with **no per-application audio** (Chrome's macOS system-audio share
is whole-system at best, and only on screen share), and the browser's picker
means alt-tabbing out of a fullscreen game. macOS has had exactly the APIs
that close this gap for a while and no browser surfaces them:
ScreenCaptureKit can scope both video *and audio* to one application, and
VideoToolbox exposes a dedicated low-latency hardware encoder mode. R34's
non-goals said macOS "would need its own ScreenCaptureKit research to earn a
separate item"; this is that research, and the item.

**Research summary (2026-09-18)** — the facts the design doc builds on, with
the version gates that decide the floor:

- **Capture: ScreenCaptureKit** (macOS 12.3+). `SCContentFilter` scopes a
  stream to one window (`desktopIndependentWindow`, follows the window
  across displays), one application, or one display. Frames arrive as
  IOSurface-backed `CVPixelBuffer`s (BGRA, or `420v`/`420f` 4:2:0 straight
  from the compositor, i.e. **the colour conversion the Windows app does on
  a D3D11 VideoProcessor is free here**), with `minimumFrameInterval` and a
  `queueDepth` of 3–8 surfaces the app must hand back within
  `(queueDepth − 1) / fps` or capture stalls. An occluded window is captured
  in full; a **minimized** window pauses delivery (same landing as docs/38
  D6: last frame stays up, GUI hint). A static screen yields `.idle`
  frames, so the VFR/drop-only discipline of R14 Decision 13 applies
  unchanged. HDR capture (`captureDynamicRange`) is macOS 15+ and out of
  day-one scope. macOS has no exclusive-fullscreen mode: fullscreen Metal
  games are ordinary windows and SCK is how OBS captures them.
- **Audio: ScreenCaptureKit on the same stream** (`capturesAudio`, macOS
  13+). Audio filters at the *application* level — a window filter yields
  its owning app's audio, which is precisely mode 1. Reliable app scoping
  since 14.4. Format is read from the buffer's ASBD (Float32 48 kHz in the
  field, never assumed). The alternative, **Core Audio process taps**
  (`AudioHardwareCreateProcessTap`, macOS 14.2+), takes a flat PID list
  with no tree following and a second TCC prompt; it is the pre-registered
  fallback if the on-hardware pass finds a game whose audio escapes the SCK
  app filter, not day-one scope.
- **Encode: VideoToolbox** with
  `kVTVideoEncoderSpecification_EnableLowLatencyRateControl` (macOS 11.3+):
  always hardware, one-in-one-out, no B-frames or lookahead, High profile,
  plus `RealTime`, `AverageBitRate`, `MaxKeyFrameInterval`,
  `AllowFrameReordering = false` and forced IDR on request. It takes SCK's
  `CVPixelBuffer` directly — **zero-copy from compositor to encoder**.
  Output is AVCC with SPS/PPS in the `CMFormatDescription`; the app writes
  Annex-B itself and derives `avc1.PPCCLL` from the SPS, exactly like
  docs/38 D10. Known knob trap (Apple DTS, 2025): VBR is incompatible with
  low-latency mode and CBR is only partially supported; ABR via
  `AverageBitRate` (+ `DataRateLimits`) is the mode to trial. HEVC
  low-latency exists on Apple Silicon but the viewer's negotiated list is
  H.264 → VP9 → VP8, so H.264 only. **AV1 hardware encode does not exist on
  any Apple Silicon** through M5 (decode only) — don't go looking.
- **Permissions and signing are load-bearing, not packaging polish.** The
  Screen Recording TCC grant is bound to the app's code-signing identity:
  an unsigned or ad-hoc-signed build gets a *new* identity every rebuild,
  so every update re-prompts (or, per field reports on Sequoia, is silently
  denied). Sequoia also removed the Control-click "Open" override for
  unsigned apps, and adds a periodic "bypass the system picker" re-approval
  dialog for apps that select content themselves — apps that use
  `SCContentSharingPicker` are reported exempt. A Developer ID + notarized
  app therefore isn't optional here the way Authenticode was on Windows
  (docs/38 D17).
- **WebTransport client**: `wtransport`/`quinn` are tested on macOS; the
  vendored `wtransport` patch (docs/38 OD13) carries over. There is no
  credible Swift WebTransport client (Network.framework's `NWProtocolQUIC`
  is raw QUIC; the one Swift library requires macOS 26 and is a reference
  implementation), which is what keeps the Windows language decision valid
  here too.
- **Rust bindings**: the `objc2-*` framework crates (`screen-capture-kit`,
  `video-toolbox`, `core-media`, `core-video`) are the auto-generated,
  Apple-complete option; `cidre` covers all of SCK + VT + Core Audio under
  one API but is a single-author research project; the safe
  `screencapturekit` crate bridges through Swift. Slint's macOS backend
  (winit + Skia/Metal) is production-grade, so the R34 GUI carries over.

**Owner decisions (2026-09-18)**:

| # | Decision | Choice |
|---|---|---|
| OD1 | Code shape | **One shared Cargo workspace, two binaries.** `gawk-broadcast-windows/` is renamed **`gawk-broadcast-desktop/`**; `wire`, `engine` and the portable halves of `audio` (Opus, framer, level meter) are shared; `capture`/`encode`/the platform half of `audio` grow `cfg(target_os = "macos")` siblings or sibling crates; `app` splits into the Windows and macOS shells. One workspace version, one release-please component (`gawk-broadcast-desktop/vX.Y.Z`), one changelog — **a Windows-only fix bumps the macOS binary too, and that is accepted.** |
| OD2 | Rename sequencing | **MB0, a pure rename landed as its own PR before any macOS code**: zero behaviour change, the Windows artifact byte-identical modulo the embedded path/name strings, every reference (workflow, release-please, R46 manifest path, site card, docs/38, CLAUDE.md, READMEs) updated in that one PR. |
| OD3 | Signing and distribution | **Apple Developer ID + notarization**, from the first release artifact. The signing certificate and notarization credentials are repository secrets used only in the release job (an App Store Connect API key, so nothing identifying ever appears in the tree or the logs); PRs build ad-hoc-signed test bundles and attach nothing (the existing gate). Distributed as a notarized, stapled `.app` in a `.zip` on the GitHub Release, listed on the R46 download card. |
| OD4 | CI host | **GitHub-hosted `macos-latest` (Apple Silicon), path-filtered** — the one deliberate exception to docs/38 D18's "everything on the self-hosted Linux runners". Free and unlimited on a public repo, has the SDK, `codesign` and `notarytool` natively, and avoids the Xcode SLA grey zone of extracting the SDK onto Linux. Host-side lint/tests of the portable crates keep running on the Linux runners in the existing job. |
| OD5 | Floor and architecture | **macOS 14 (Sonoma)+, Apple Silicon only.** 14.0 brings the system picker, 13+ brings SCK audio, 14.2's process taps are runtime-checked if ever needed. Intel Macs are pointed at the browser broadcaster (which hardware-encodes there); no universal binary and no x86_64 verification surface. |
| OD6 | Picker | **The system `SCContentSharingPicker`**, not an in-app picker: Apple's own window/app/display dialog, reported exempt from the Sequoia re-approval prompt. Unlike Windows D6 this is a product trade-off, not forced: the picker's `SCContentFilter` already carries the app, so per-app audio works without a PID. What it costs is the Windows GUI's in-app thumbnails-and-repick; `allowsRepicking` covers re-pick. |
| OD7 | Audio API | **ScreenCaptureKit audio on the same `SCStream`** (one permission, one clock, one capture stack); Core Audio process taps are the pre-registered fallback, taken only on on-hardware evidence. |
| OD8 | Encode | **VideoToolbox low-latency H.264 only**, trial-gated per the docs/38 D9 cascade discipline (a session is accepted only after a real trial encode meets the invariants table). No software rung: with no hardware encoder the app refuses with the R34-style message. |
| OD9 | GUI | **Slint** (the R34 shell's `.slint` files reused; platform-specific cards differ). Notifications via `UNUserNotificationCenter`; no tray icon, no global hotkeys, no microphone (docs/38 OD7/OD8 stand). |
| OD10 | Telemetry, terms, update check | In scope day one, mirroring the Windows shell: R28 reporter, TC5 terms posture, and the R45 notice / R47 install (R47's rename-swap is replaced by a notarized bundle swap — see key questions). |

**Scope sketch**:

- **MB0 — the rename.** `gawk-broadcast-windows/` → `gawk-broadcast-desktop/`
  with the workspace, workflow (`broadcast-desktop.yml`), release-please
  component, `coverage-floors.json` key, R46 manifest path, site download
  card, THIRD-PARTY-NOTICES, docs/38 and CLAUDE.md all updated; the Windows
  EXE keeps its file name. Acceptance: the Windows job is green, the
  artifact still runs on the gaming PC, a docs-only PR still doesn't
  trigger the job.
- **Workspace split.** `crates/app` → `crates/app-windows` + `crates/app-macos`
  (two `[[bin]]`s, each `cfg`-gated so `cargo test --workspace` on any host
  still runs the portable halves); `capture`/`encode`/`audio` gain macOS
  backends behind the same `VideoSource`/`AudioSource`/encoder seams the
  engine already talks to. The engine port is **not** repeated: D5's parity
  table is inherited by construction, and that is the whole point of OD1.
- **Capture**: `SCStream` from the picker's filter; `420v` pixel format
  requested first (no conversion stage), BGRA as the fallback if a trial
  shows VT rejecting it; `minimumFrameInterval` = 1/fps; `queueDepth` sized
  from the encoder's in-flight budget with the docs/38 ring-soundness pin
  restated for SCK's pool; cursor via `showsCursor`; timestamps from the
  sample buffer's presentation time on the `mach_absolute_time` clock —
  D7's "one clock end to end" holds with the host clock swapped.
- **Encode**: `VTCompressionSession` with low-latency rate control; the
  trial checks the D9 invariants (no reordering, IDR spacing at 500 ms,
  parameter sets emitted before every IDR or prepended from the format
  description, ≤ 1 frame internal latency, forced IDR honoured). Frames
  never leave the GPU until the encoded AU comes back.
- **Audio**: SCK audio → the shared Opus framer under R25's contract
  verbatim; mode 1 is the app filter, mode 2 is the display filter with
  `excludeCurrentProcessAudio`. Audio never fails a broadcast (D8).
- **GUI**: the Windows information architecture with the picker card
  replaced by a "Choose what to share…" button that opens the system
  picker and a live thumbnail from the stream itself.
- **Packaging and CI**: a `.app` bundle assembled in CI (`Info.plist` with
  `NSScreenCaptureUsageDescription`, the R44 `.icns` once it exists,
  hardened runtime), signed with Developer ID, notarized and stapled,
  attached to the release beside the Windows EXE with its own `SHA256SUMS`
  line, and published to `releases/gawk-broadcast-desktop/latest.json` as a
  second platform asset. `cargo-deny` and the notices gate cover the new
  crates.
- **Docs**: `docs/54-macos-native-broadcaster.md` (design + chunks
  MB0–MB8 + an on-hardware verification register), README section,
  `docs/gotchas.md` entries for the TCC/signing and SCK pool rules,
  `docs/self-hosting.md` untouched.

**Design** ([docs/54](docs/54-macos-native-broadcaster.md)) — the open
questions the proposal listed, resolved there: bindings are the `objc2-*`
framework crates with `cidre` as the named fallback (D3); the R47 install
becomes a verified bundle swap with "download ready" as the fallback
(D17); the Sequoia picker exemption is a verification-register item, not
an assumption (V-1); the 500 ms GOP under low-latency mode is forced by
the app frame by frame (D7, V-3); the R46 manifests stay **per
distribution** (`gawk-broadcast-windows`, `gawk-broadcast-macos`) so the
rename touches neither R45's URL nor the existing site card (D14); the
origin is `gawk-broadcast://macos` (D16).

**Non-goals**: software encode; HEVC/AV1 (viewer list is H.264-first, and
AV1 encode does not exist on Apple hardware); HDR capture (macOS 15+, a
follow-up rung); Intel Macs and a universal binary (OD5); microphone, tray
icon, global hotkeys (docs/38 OD7/OD8); Mac App Store distribution and the
sandbox it requires; an in-app picker (OD6 — plan B only); Core Audio
process taps (OD7 — fallback only); any relay, wire-format or viewer change
beyond the origin-allowlist line; sharing code with the Go Linux
broadcaster.

**Depends on**: R34 (the workspace it extends). R44 (icons) supplies the
`.icns`; R45/R47 both say "both GUIs" and become "all three" — their docs
get a dated note when MB lands, not before. The signing secrets (docs/54
D13) are needed before MB7's first signed artifact; MB0–MB6 do not need
them.

**Status**: designed 2026-09-18 (owner decisions OD1–OD10); **MB0 (the
rename) implemented 2026-09-22**, landing alone as D2 requires; **MB1
(workspace split, shared `crates/ui`, the `macos-latest` CI job, the macOS
shell) implemented and owner-verified 2026-09-23**; **MB2 (ScreenCaptureKit
capture through the system picker) implemented 2026-09-23**, its manual
pass owner-pending; **MB3 (VideoToolbox encode, the first real broadcast)
implemented 2026-09-23** on a shared shell core, its trial and
encode-to-relay criteria verified on an M1; **MB4 (ScreenCaptureKit audio on
the same stream) implemented 2026-09-23**, G1/G2/V-4 owner-pending; **MB5
(the macOS shell: Settings… ⌘,, notifications, the Share card) implemented
2026-09-23**; **MB6** telemetry in, its update notice/install **blocked on
R45/R47 (not started)**; **MB7 (signing, notarization, the macOS release
asset and manifest, site card, docs) implemented 2026-09-23**, the macOS
distribution switching on once the owner adds the five Apple secrets
(docs/54 §11); MB8 is the owner's on-hardware pass. Chunks in
[docs/54](docs/54-macos-native-broadcaster.md).

---

## R53 — OIDC for the telemetry read surface

**Goal**: the `gawk-telemetry` read listener — dashboard, `/v1/*`, `/live`,
`/mcp` — is gated the way `gawk-admin` is gated: the SPA is an OIDC public
client (code flow + PKCE, tokens in memory, refresh-token rotation), every
read carries a provider-issued JWT validated statelessly, and authorization
is a Keycloak client role in that token. Same IdP, same role shape, same
self-hosting recipe as R39, so an operator signed into the portal follows a
telemetry deep link and the dashboard simply opens.

**Why**: R28 gave the read listener the `/statusz` posture — cluster-internal,
optional basic auth behind an internal Ingress (docs/33 D14) — and the
reference deployment runs it that way: one shared `admin` password in the
`gawk-fleet` Secret. Since R39 the same operator holds a real identity with
per-person revocation on the portal and a shared string on the surface the
portal links to. Granting a second operator is an IdP action on one and a
Secret rotation on the other; the MCP endpoint hands Claude Code the same
password in a config file. R39 already built the boundary; this item is
its second consumer.

**Scope sketch** (chunks TO1–TO5 in [docs/55](docs/55-telemetry-oidc.md)):

- **TO1 — one verifier.** The JWT verifier exists twice today
  (`gawk-server/internal/ops/auth.go` and `gawk-admin/internal/auth`: the
  `RemoteKeySet` wrapper, the JWKS fetch floor, discovery with backoff, the
  priming fetch, and a fake-issuer harness each). A third copy is the
  mirror CLAUDE.md forbids, so TO1 lifts it into a public
  `gawk-server/oidcauth` package (+ `oidcauthtest`) that the relay, the
  portal and telemetry all import. The relay's containment test keeps its
  property — `internal/ops/auth.go` stays the only relay importer — and the
  `CONTRIBUTING.md` release-coupling rule grows to three components. The
  same chunk extracts the portal's hand-rolled OIDC flow (`session.ts`,
  `pkce.ts`) into `common-ts/oidc-session` — the first package under a new
  root directory for shared TypeScript (Go stays in `gawk-server`'s public
  packages; languages never share a root) — that both operator SPAs
  consume via `file:`, one source, not a mirror (OD5, OD5a). Because
  release-please attributes commits by path and `common-ts/` belongs to no
  component, each consumer commits a `common-ts.lock` with the package's
  git tree hash; a required CI check (check-only since 2026-10-03: the
  author runs the update) fails while any is stale, so a `feat`/`fix`
  touching the shared flow releases both consumers and nothing else
  changes for consumer-only PRs (OD5b, docs/55 D10). Zero behaviour
  change; both existing suites pass with untouched assertions.
- **TO2 — telemetry backend.** `-oidc-issuer` / `-oidc-client-id` /
  `-oidc-audience` / `-oidc-roles-claim` / `-oidc-role` (+ envs + chart);
  exactly one of basic-auth mode and OIDC mode; `/auth/config` and `/v1/me`;
  R39's security headers in every mode; the SSE live stream ends at the
  token's `exp`, so a long-lived connection cannot outlive revocation;
  `/readyz` on the read listener reports IdP discovery state — **served,
  not wired as the pod's probe**, because readiness is pod-wide and an IdP
  outage must never pull the pod out of the public ingest Service (OD6).
- **TO3 — SPA.** `@gawk/oidc-session` as a dependency; bearer on every
  call; the `EventSource` live feed becomes a `fetch`-driven stream because
  `EventSource` cannot send a header; the 2 s poll fallback and the
  no-external-assets test stay.
- **TO4 — MCP.** The MCP authorization spec's `401` challenge and RFC 9728
  protected-resource metadata naming the IdP, so Claude Code runs the
  browser flow itself; a client-credentials service identity is the
  designed-in fallback if Keycloak's default dynamic-registration policy
  gets in the way.
- **TO5 — chart, docs, reference deployment, manual pass.** Chart
  fail-guard: an Ingress needs basic auth *or* OIDC, never neither, never
  both. Keycloak recipe beside §9.3 (a separate public client
  `gawk-telemetry` with its own client-scoped `telemetry-reader` role;
  `localhost` redirect URIs so the port-forward keeps working). The
  reference deployment switches over in the GitOps repo after the release.

**Non-goals**: reversing the ClusterIP default; authenticating ingest;
sub-roles inside telemetry (it is all read-only); removing basic-auth mode
(the offline-laptop port-forward and the IdP-less single node still need
it); a shared TypeScript package; Grafana or a query audit log.

**Depends on**: R39 (the model), R49 D1's `RequireAnyRole` shape (adopted,
not required). Touches `gawk-server`, `gawk-admin` and `gawk-telemetry` in
TO1; telemetry only from TO2 on.

**Status**: designed 2026-09-20 (owner decisions OD1–OD9: shared
`gawk-server/oidcauth`, basic auth kept as an exclusive mode, a separate
`gawk-telemetry` IdP client with `telemetry-reader`, MCP via the spec's
OAuth flow, `common-ts/oidc-session` for the SPA flow with per-consumer
lock files and a required check (bot bump dropped 2026-10-03), `/readyz` served but not probed, one PR;
OD5a/OD5b revised 2026-09-21). **TO1–TO5 implemented 2026-10-03** in one
PR; the §10 manual pass and the reference-deployment switch (Keycloak
clients `gawk-telemetry`/`gawk-telemetry-mcp`, `read.oidc.*` on, basic auth
off) are pending. Deviations are recorded in docs/55 §11 — chunks TO1–TO5
and the manual verification register in [docs/55](docs/55-telemetry-oidc.md).


---

## R54 — MCP server for the `gawk-admin` API

**Goal**: Claude Code can use the moderation API **as the operator who is
using it**. Setup is one `claude mcp add` line and one browser login
against the deployment's own Keycloak. No token is pasted, no bot secret
sits in a config file, and access is revoked at the IdP, as it is for the
portal. The audit feed records the operator and names the client
("*alice via gawk-admin-mcp*").

**Why**: since R48 the admin API has a served, drift-checked contract, and
§9.8 gives bots a client-credentials identity. An AI agent is neither a
bot nor the SPA: it acts for a person, so a service identity is the wrong
model (shared secret, no per-person revocation, an audit feed that blames
"gawk-bot"), and it cannot borrow the browser's in-memory token. Without
this item the practical options are a pasted token or `curl` with a bot
secret, which is exactly what R39 exists to avoid. A remote MCP server
authorized by plain OAuth 2.1 against the existing IdP is the standard
answer: the client discovers the IdP from the server, runs the browser
flow and refreshes tokens itself. R53 already chose this path for
telemetry's `/mcp` (docs/55 D6) and left open how Claude Code registers.
This item answers that for both services.

**Scope sketch** (chunks MC1–MC5 in [docs/56](docs/56-admin-mcp.md)):

- **MC1 — one MCP transport.** The JSON-RPC / streamable-HTTP plumbing
  that `gawk-telemetry/internal/mcp` hand-rolls moves to a public
  `gawk-server/mcphttp` package, carrying telemetry's `405` on `GET` and
  R53 TO4's `Origin` rule (any `Origin` header is refused: no browser
  client of `/mcp` exists, and comparing with `Host` would not stop DNS
  rebinding), and adding the spec's `MCP-Protocol-Version` check.
  Telemetry keeps only its tools, and its existing tests pass unedited.
  Two behaviour changes are named and pinned rather than hidden: an
  oversized body becomes `413`, and an unknown protocol version `400`.
  Lands alone, as a `fix(telemetry)`.
- **MC2 — tools from the contract.** Every operation in `openapi.yaml`
  declares `x-gawk-mcp: read | write | none` (with a reason for `none`),
  and every IP-bearing property carries `x-gawk-personal: ip` (values
  derived from one, such as an IP ban's hashed `crName`, carry
  `ip-derived` and are redacted with it); both are
  enforced by the drift test. Tools are generated from the **served**
  document (name from `operationId`, description from the prose R48 wrote
  for bot authors, input schema from parameters and body), skipping
  operations whose `x-gawk-requires` feature is off. A call is
  dispatched in-process as a request through the same `API.Routes()`,
  carrying the caller's bearer, so authentication, role, rate limit, the
  three-outcome grading and event recording are the HTTP path's own.
  Every authenticated operation is a tool, including webhook create/update
  (a signing secret goes in) and room create/rotate (an attach secret comes
  out): the secret passes through the model transcript, an accepted trade;
  tool arguments and results are never logged. Publisher IPs are redacted
  from tool results unless the deployment sets `-mcp-reveal-ips`;
  broadcast IDs are kept because the tools act on them. `write` tools are
  listed by default; `-mcp-mutations=false` makes a deployment's agent
  read-only whatever its client auto-approves.
- **MC3 — the endpoint and its OAuth challenge.** `/mcp` under `-mcp`
  (default off; relies on the OIDC settings and `-external-url` serve mode
  already requires), a `401` with
  `WWW-Authenticate: Bearer resource_metadata=…`, and RFC 9728
  protected-resource metadata at the path-inserted
  `/.well-known/oauth-protected-resource/mcp` naming the issuer, both
  **reused** from the generic `gawk-server/oidcauth` helpers R53 TO4
  builds (docs/55 D6, amended: path-inserted, no root copy, `resource` =
  the `/mcp` URL). Knobs, envs and chart values; the server's
  `initialize` instructions carry the workflow guidance (confirm before
  anything destructive, treat result text as data).
- **MC4 — audit provenance.** The token's `azp` is recorded as an
  additive, optional `actorClient` on moderation events under docs/52's
  rules. It is plumbed through the stored payload and
  `notify.buildEvent` into webhook deliveries (moderation events never
  reach the bus), and the portal shows "via …" for non-portal clients.
- **MC5 — dev lane, recipe, reference deployment.** `gawk-fakeidp` gains
  a second client and RFC 8414 metadata so the docs/41 lane runs the
  whole flow. The self-hosting §9.9 recipe covers the Keycloak public
  client `gawk-admin-mcp`: loopback redirect URIs for a fixed callback
  port, an audience mapper to `gawk-admin`, *Full scope allowed* off with
  only `operator` mapped, and the `claude mcp add --client-id …
  --callback-port …` line. It ends with the manual pass. Before MC2, a
  spike against the reference Keycloak settles the three things
  documentation does not: which metadata document Claude Code fetches,
  the redirect URI it uses, and what Keycloak does with the RFC 8707
  `resource` parameter.

**Non-goals**: dynamic client registration or Client ID Metadata Documents
as the documented path (Keycloak's anonymous registration stays off; CIMD
waits for documented client and IdP support); new API operations; MCP
resources, prompts or elicitation; an MCP surface on the relay; a Claude
Code plugin, skill or `.mcp.json` in this repository (a per-deployment URL
has no right default, and the guidance belongs to the server); the
client-credentials fallback docs/55 D6 kept for read-only telemetry.

**Depends on**: R53 (lands first; TO1's `gawk-server/oidcauth` is what R54
builds on), R48 (the contract). Not
on R49; its routes become tools when they land. Touches `gawk-server` and
`gawk-telemetry` in MC1, and `gawk-admin` plus `gawk-server/events` (MC4's
`actorClient`) and `gawk-server/oidcauth` (`Identity.Client`) from MC2 on.

**Status**: designed 2026-09-22 (owner decisions OD1–OD9: remote MCP on
`gawk-admin` on the portal's public Ingress, tools generated from the
contract, mutations on by default behind a knob, every operation exposed
including secret-bearing ones, a pre-registered public client with no DCR,
IP redaction with a reveal knob, `azp` provenance, guidance in the server
not a plugin, R53 first then two PRs). Not started. Chunks MC1–MC5 and the verification register are in
[docs/56](docs/56-admin-mcp.md).

---

## R55 — Broadcasting over Wi-Fi

**Goal**: a native broadcaster on Wi-Fi streams without viewer freezes. Deltas
on the broadcaster → relay leg ride a reliable QUIC stream per GOP that is
reset at a deadline, so QUIC's own retransmission recovers bursty Wi-Fi loss
wherever the relay supports it. The experience is Apple-like: silent by
default, and only when viewers are actually losing video does the Mac app
say so in one plain sentence. Whether that line also gets an **Improve**
button (pause AirDrop and Handoff while live) is decided after WU2.

**Why**: the first macOS broadcast (R52, 2026-09-23) froze a viewer every few
seconds. The app was clean; the relay counted 3.7 % of frames never arriving
(leg A) — and that figure excludes partly received frames. AWDL on the Mac's
Wi-Fi was most of it: with `awdl0` down the viewer's broken frames fell
roughly tenfold. One lost chunk costs the rest of a 500 ms GOP. R19 fixed the
same failure for leg B and left leg A alone because leg A had always been
clean.

*Split 2026-10-17*: the transport (WU0–WU2 below, the carrier's decisions
and its goals) moved to **R73** ([docs/75](docs/75-reliable-uplink.md)),
which measured it first and revises it. R55 keeps WU3–WU6.

**Scope sketch** (chunks WU0–WU6 in [docs/57](docs/57-wifi-uplink.md)):

- **WU0** — *moved to R73 as RU0* — fix the live view's zeroed relay facts (BUGS.md), report leg-A
  loss in frames including partly received ones (`ingressFrameLossRatio`),
  record a baseline.
- **WU1** — *moved to R73 as RU1* — relay: accept `0x0A` carriers from a publisher behind
  `CapUplinkCarriers`; each record ingested exactly as the same datagram;
  `-uplink-carriers` plumbed through `registryOptions`; flow-control windows
  sized from time and `-uplink-max-bitrate` (default 50 Mbps) instead of
  quic-go's 512 KB / 768 KB initial stream and connection windows (D9).
- **WU2** — *moved to R73 as RU3* — Rust engine: carrier per GOP, 150 ms deadline reset, always on
  when the relay supports it, Settings → Advanced → Video delivery
  (Automatic · Legacy, behind a warning), keyframe stream prioritised,
  telemetry incl. local QUIC loss;
  outage injection at 50 Mbps proves recovery with headroom and a clean
  expiry without it.
- **WU3** — macOS: a quiet status line that appears only when viewers are
  actually losing video, in plain words (no jargon, no notifications, ask
  once); no button until OD4 is decided, Help carries the remedies.
  *Implemented 2026-09-29 ahead of WU2 (OD7)*, on QUIC's packet counters.
- **WU4** — one **Improve** button: pauses AirDrop and Handoff while live on
  Wi-Fi via an `SMAppService` helper approved once in System Settings;
  everything comes back by itself, crash-safe the `gawk-pw-helper` way.
  **Deferred** (OD4): built only if WU2's measurement shows residual harm.
- **WU5** — `NET_SERVICE_TYPE_VI` marking, shipped unconditionally (OD6);
  a packet capture proves it reaches the wire.
- **WU6** — on-hardware acceptance pass.

**Status**: 🔧 designed 2026-09-23; owner decisions OD1–OD6 taken
2026-09-24 (per-GOP carrier; always on when supported; 150 ms deadline;
Improve deferred until after WU2; Rust desktop first; QoS marking shipped);
WU3 implemented 2026-09-29; the transport split out to R73 on 2026-10-17.

---

## R56 — Linux in the desktop workspace, and retiring the Go broadcaster

**Goal**: one codebase for all three native broadcasters. Linux becomes a
third shell (`crates/app-linux`) in the Rust `gawk-broadcast-desktop`
workspace — same engine, wire mirror, `main.slint`, audio lane and encoder
cascade code as Windows and macOS — and the Go `gawk-broadcast` app is
frozen, then removed.

**Why**: two of the three native apps share code by construction; the
Linux one shares none, so every cross-cutting feature (rooms, the server
picker, telemetry, the update notice) is built twice and the engines have
already drifted (resume IDR, the F-12 keyframe fix, close-while-live, the
default app URL and bitrate, R55's uplink carriers). The Go app's
subprocess, MPEG-TS pipe, PTS anchor and cgo helper exist to avoid cgo in
Go, not because Linux needs them.

**Scope sketch** (chunks LX0–LX9 in
[docs/58](docs/58-linux-desktop-broadcaster.md)):

- **LX0** — spike and go/no-go on both GPUs: `ashpd` portal + in-process
  GStreamer to the production relay; measure the in-process crash posture;
  a lessons ledger over docs/19 and docs/39's findings.
- **LX1** — identity (`gawk-broadcast-linux`, `gawk-broadcast://linux`),
  config (the Go app's own file, `XDG_CONFIG_HOME`, four Linux keys), an
  `ubuntu:24.04` CI container, the empty shell.
- **LX2–LX4** — capture + the video pipeline (one clock, capture ladder,
  mid-session rebuild, thumbnail), encode (the R14 cascade under the shared
  trial validator, forced IDR), audio (system cascade into the shared libopus
  lane; the docs/39 tee on an in-process PipeWire connection with a CI kill
  matrix).
- **LX5–LX6** — the shell (portal Share card, whose-audio card, D-Bus
  notifications), the tarball, the third manifest and site card, desktop
  2.0.0.
- **LX7** — on-hardware pass: NVIDIA + AMD/Intel, KDE Plasma Wayland.
- **LX8–LX9** — a last Go release with a deprecation notice; then removal,
  keeping `gawk-pubsim` as Go test tooling.

**Status**: ✅ designed 2026-09-24; owner decisions OD1–OD15 taken the same
day. LX1–LX6 built 2026-09-29: `crates/app-linux`, the portal, the
in-process GStreamer cascade and capture ladder with mid-session rebuild, the
in-process PipeWire control plane (headless-daemon tests and a kill matrix in
CI), the whose-audio sheet, the tarball and the third release manifest, with
the desktop workspace's next release forced to 2.0.0. LX0's spike was
skipped by owner decision: the product was built first, and the spike's
hardware questions (V-1's crash posture above all) open LX7, the pass that
decides R56. On 2026-10-08 the owner accepted LX7 on their AMD + Wayland
machine without the NVIDIA half, dropped LX8 (no deprecation release; the
last Go release stays `gawk-broadcast/v1.15.3`), and LX9 removed the Go app
the same day. The owner also reversed OD11: `gawk-pubsim` and the engine
slice it runs on moved into `gawk-server` (`cmd/gawk-pubsim`,
`internal/pubsim`) and the `gawk-broadcast` module was deleted, its
`wirecheck` wire mirror with it.

---

## R57 — Close codes Chrome can read

**Goal**: every close code a browser client acts on reaches Chrome.

**Why**: ending a room left the broadcaster on a black stage under
"Reconnecting to the room…". The relay had sent 4007, but Chrome never
reads a webtransport-go close code. Its close packet puts STOP_SENDING on the
CONNECT stream ahead of the close capsule, and Chrome fails the session on
it. A probe measured 1 code of 84 reaching Chrome, so viewers never saw
"Broadcast ended" (4000), a deposed publisher resumed back (4004), and a
killed broadcast's clients retried into the ban (4006). Upstream calls it a
Chromium bug (quic-go/webtransport-go#242). The owner chose an in-band notice
over a patched fork of the library (docs/59 OD1).

**Scope** (chunks CN1–CN4 in [docs/59](docs/59-close-notice.md)):

- **CN1** — `SessionClosing` (0x17): `Version ‖ Type ‖ uint32 code`, in all
  four wire mirrors with golden vectors.
- **CN2** — the relay sends it a 250 ms settle before closing with 4000,
  4004 or 4006, on external publish/subscribe sessions only.
- **CN3** — the web viewer and broadcaster use the noticed code when
  `closed` carries none.
- **CN4** — a room ends on its `RoomEnding` whatever the close code. The
  broadcaster's room view returns to the live stage when the room ends or its
  stream is removed, and leaves the room when the broadcast itself fails.

**Status**: ✅ shipped 2026-09-24, verified in real Chrome for all four codes
(docs/59 §8).

---

## R58 — Desktop broadcaster redesign

**Goal**: the desktop window is simple for a first broadcast, flexible for a
power user, and looks like the rest of gawk; rooms work from inside it.

**Why**: the shared window (docs/54 D11) grew one card per milestone into a
settings form with Start in the middle, in a palette of its own, and its
room support was a code field, an attach-key field and a status sentence.

**Scope** (chunks DR1–DR6 in [docs/60](docs/60-desktop-redesign.md)):

- **DR1** — engine: the room roster (nicknames, streaming, speaking),
  remove-a-stream and end-room commands, and the `c:`/`a:` room-view grant.
- **DR2** — config: saved and recent rooms, the crash flag, the last source.
- **DR3** — the shell's view logic as tested pure functions.
- **DR4** — `main.slint` rewritten as pages on shared primitives in the web
  app's tokens.
- **DR5** — the Windows source default and memory; macOS unchanged.
- **DR6** — the owner's hardware pass on Windows and macOS.

**Status**: ✅ shipped 2026-09-29 — designed and approved 2026-09-28;
DR1–DR5 implemented 2026-09-28; DR6, the owner's hardware pass on Windows
and macOS, passed 2026-09-29.

---

## R59 — Usage and capacity metrics

**Goal**: the production dashboard answers how gawk is used and how close it
is to its limits, from Prometheus alone.

**Why**: rebuilding the dashboard on 2026-09-29 showed that the existing
series can't tell a new broadcast from a reconnect or a viewer from a stripe
leg, record no durations or client mix, and hide the caps in env vars;
`gawk-admin` has no metrics at all.

**Scope** (chunks UM1–UM6 in [docs/61](docs/61-usage-and-capacity-metrics.md)):

- **UM1** — relay: started/joins counters, duration and peak histograms,
  the per-broadcast info gauge, `gawk_limit`, dynamic rooms minted.
- **UM2** — web app: client identity on both dials, `rejoin=1` on
  reconnects.
- **UM3** — desktop broadcaster: client identity on the publish dial.
- **UM4** — `gawk-admin`: a metrics listener, chart Service and
  ServiceMonitor.
- **UM5** — deployment: scrape `gawk-admin`, `gawk-telemetry` and the admin
  database.
- **UM6** — the dashboard's usage rows move to the new series.

**Status**: ✅ done. Designed 2026-09-29; UM1–UM4 implemented 2026-09-29;
UM5 (all three scrape targets `up` in production) and UM6 (the dashboard on
the new series, caps from `gawk_limit`, a `gawk-admin` and database row)
verified on the reference deployment 2026-09-30
([docs/61](docs/61-usage-and-capacity-metrics.md) §6).

---

## R60 — The `rooms-manager` role

**Goal**: a bot's service identity can create static rooms and delete the
ones it created, without the `operator` role.

**Why**: a Mumble bot, in its own repository, keeps one permanent
static room per voice channel and removes the rooms of channels that are no
longer configured. R49 gave it the reads; the writes needed `operator`,
which can also kill, ban and read publisher IPs.

**Scope** (chunks RW1–RW3 in [docs/62](docs/62-rooms-manager-role.md)):

- **RW1** — kube client: a creator annotation on every portal-created room;
  a delete that runs a check on the object it reads and is bound to it by
  UID.
- **RW2** — `gawk-admin`: the `rooms-manager` role on create, delete and
  `/me`; a caller without `operator` deletes only the static rooms its own
  `sub` created (`403 room_not_owned`); the knob, chart value and OpenAPI.
- **RW3** — the fake IdP's bot client carries both bot roles; e2e, docs.

**Non-goals**: a per-creator room quota (deferred, docs/62 §2); secret
rotation or ending rooms for the bot; exposing the creator on the API.

**Status**: ✅ implemented 2026-09-29 (gawk-admin 1.6.0) and verified on the
reference deployment the same day with a Keycloak service account holding
both bot roles, and against the compose stack's fake IdP
([docs/62](docs/62-rooms-manager-role.md) §7). Nothing is open on the gawk
side; the Mumble bot itself lives in its own repository.

---

## R61 — A `.deb` for the Linux broadcaster

**Goal**: installing the Linux app gives it its icon in the launcher, the
taskbar and notifications, and pulls in the packages it needs.

**Why**: on Wayland the icon comes only from a desktop entry matching the
window's app ID. winit drops the window's own icon there. The tarball ships
that entry, but nothing installs it until the user runs `install-desktop.sh`,
so most installs showed the stock icon. docs/58 OD7 had ruled packages out
without recorded reasoning; the owner chose `.deb` on 2026-09-30.

**Scope** (chunks DB1–DB3 in [docs/63](docs/63-linux-deb-package.md)):

- **DB1** — `tools/linux/build-deb.sh` (plain `dpkg-deb`, `Depends` from
  `dpkg-shlibdeps` plus the dlopen and runtime lists, no maintainer
  scripts) and `tools/linux/test-deb.sh`.
- **DB2** — CI: build in `linux`, install-test in a fresh `ubuntu:24.04` /
  `debian:trixie` matrix (`linux-deb`), attach only when that passed.
- **DB3** — the site's `.deb` button, INSTALL.md, the desktop README,
  docs/58 amendment, gotchas.

**Non-goals**: an apt repository or a signed package (D7); Flatpak and
AppImage (§2 Rejected); aarch64.

**Status**: 🔧 implemented 2026-09-30. The owner's install pass on KDE
Plasma (Wayland) from the first release that carries the package is open
(docs/63 §4).

---

## R62 — Desktop UX pass 2

**Goal**: the desktop window tells the truth about the server, lets a
broadcaster pause, change what they share and resume on the same code, and
looks the same whether or not they're in a room.

**Why**: the header's server pill draws a green dot that nothing checks and
a ⌄ that opens Settings. A stop replaces Ready with a summary page, so
nothing can change before resuming, and only macOS can change the source
while live. A room rearranges the Live page instead of adding to it. A
heuristic review of the window found settings disabled under a banner that
says they apply next time, settings in two places, three different
resume screens and a picker bug.

**Scope** (chunks DX1–DX6 in [docs/64](docs/64-desktop-ux-pass-2.md)):

- **DX1** — engine: the relay probe (`/echo` RTT, `RelayIdentity`).
- **DX2** — engine and shell: the publish leg separated from the session,
  so Pause and the restart on the same code both keep the room.
- **DX3** — the shell's view logic as tested pure functions: Pause, End,
  the crash variant, Rejoin, the status and the strip, settings applied
  while live, and the picker selection fix (test first).
- **DX4** — `main.slint`: the status line, the strip, one Live layout with
  the room card and its Paused variant, the summary card, the Edit server
  page in place of Advanced, one room sheet, click to copy on the code and the link.
- **DX5** — platform glue: the Windows picker and the Linux portal re-pick
  while live; macOS keeps its in-place re-pick.
- **DX6** — the owner's hardware pass on Windows, macOS and Linux.

**Non-goals**: an in-place source swap on Windows or Linux (OD1: the quick
restart is enough); telling viewers "paused" rather than "away", which
would be a wire change; a countdown for the relay's grace period.

**Status**: 🔧 implemented 2026-10-01 (DX1–DX5) — designed 2026-09-30,
owner decisions OD1–OD10 the same day and evening. The engine side is
verified against the real relay (a pause keeps the room; a republish keeps
the code). DX6, the owner's hardware pass on Windows, macOS and Linux, is
open.

## R63 — Source preview

**Goal**: the broadcaster sees what they are about to share before going
live, and sees what viewers see while live whatever they share.

**Why**: Windows showed the Live thumbnail only for a shared window, so a
display share left the centre of the Live page empty. Ready showed the
chosen source's icon and title, so a wrong pick was found in front of
viewers.

**Scope** (chunks PV1–PV6 in [docs/65](docs/65-source-preview.md)):

- **PV1** — Windows: the Live thumbnail in both capture modes.
- **PV2** — shell: `PreviewSlot` and `Platform::preview`, the tick's
  "wanted" rule, the stop before every `prepare_start`, the Ready card.
- **PV3** — Windows: a capture-only WGC preview.
- **PV4** — macOS: an `SCStream` preview at 320×180 and 1 fps; the picker
  active while it runs.
- **PV5** — Linux: `gst_policy::preview_plan` and the `gst::Preview` runner
  on the held portal grant.
- **PV6** — the owner's hardware pass on Windows, macOS and Linux.

**Non-goals**: a smooth (frame-rate) preview (OD3; docs/65 §7 has the
cost analysis); excluding gawk's window from capture (OD2); thumbnails in
the Windows picker list.

**Status**: 🔧 implemented 2026-10-02 (PV1–PV5) — designed 2026-10-01 with
the owner's decisions OD1–OD4. The shell and Linux parts are tested in the
Linux container; the Windows and macOS platform code is checked by CI's
cross clippy and macOS job. PV6, the owner's hardware pass, is open.

---

## R64 — Desktop scrolling and window fit

**Goal**: the desktop window's important buttons are always in reach, and
the window uses the screen's height when the page needs it.

**Why**: Ready, Live and Paused scroll as one page, buttons included. At the
default 520 × 800, Live alone needs ≈ 893 px, so Pause and End start below
the edge the moment you go live. In a room of three it needs ≈ 1,145, and
the room card shows only its header. Ready after End at the 440 × 600
minimum puts Go live 61 px below the edge. Some pages will always scroll on
some screens, so the buttons can't be part of what scrolls.

**Scope** (chunks WF1–WF4 in [docs/66](docs/66-desktop-scrolling-and-window-fit.md)):

- **WF1** — `main.slint`: the four zones, the action bars, the alert slot,
  Details as the Upload row's link, the elastic preview and source card,
  the scroll edges, the wide layout, and the heights window fit reads.
- **WF2** — the shell: window fit and launch size as tested pure functions
  on the UI tick, manual resizes told apart, and `windowWidth` /
  `windowHeight` in the config.
- **WF3** — platform glue: where the window and the work area are, on
  Windows and macOS; the launch clamp on all three.
- **WF4** — the owner's hardware pass on Windows, macOS and Linux.

**Non-goals**: a Settings switch for window fit (OD3: a manual resize
overrides it); growing the window on Linux (docs/66 D14: neither Wayland nor
winit 0.30 says where the window or the work area is); remembering the
window's position (since added on Windows and macOS as WF5–WF6,
docs/66 D18, owner 2026-11-19); changing the width.

**Status**: 🔧 implemented 2026-10-02 (WF1–WF3) — designed the same day,
owner decisions OD1–OD5. The layout is verified headless: at 440 × 600 the
bar's controls stay in the window in every state, and each page's
published height is exact to the pixel. WF4, the owner's hardware pass on
Windows, macOS and Linux, is open.

---

## R65 — iOS app: native broadcaster and viewer

**Goal**: broadcast an iPhone or iPad screen, and watch any broadcast in a
native player with fullscreen, PiP and background audio.

**Why**: iOS Safari has no `getDisplayMedia`, so there is no way to
broadcast from iOS today; capturing the whole screen is native-only, and
from iOS 27 an app does it itself through ScreenCaptureKit (docs/67 OD17). Watching in Safari works but
has no PiP or background audio, and iPhone fullscreen depends on R22's
MSE workaround.

**Scope** (chunks IO0–IO8 in [docs/67](docs/67-ios-app.md)):

- **IO0** — throwaway spike: background capture behind a game, memory,
  thermals and latency against a pre-registered verdict that gates the rest.
- **IO1** — `gawk-ios` scaffolding, UniFFI, XcodeGen, iOS CI, iOS gating in
  the shared desktop crates.
- **IO2** — the broadcast pipeline (capture, encode, audio, rotation, resume).
- **IO3** — the broadcaster UI (code and share, server picker, rooms).
- **IO4** — the Rust viewer core (reassembly, Opus, libvpx).
- **IO5** — the native player (AVFoundation timing, PiP, background audio).
- **IO6** — join by code, `gawk://` links and the rooms view.
- **IO7** — telemetry kind and R59's `app=ios` label.
- **IO8** — the owner's on-device pass.

**Non-goals**: TestFlight / App Store distribution (a follow-up milestone),
mic audio, camera broadcasting, R19/R21/R30 delivery modes in the viewer,
porting R12's presentation machinery (interpolation; the adaptive offset
estimator is ported, docs/67 D15), any change to the Safari viewer, Android.

**Status**: ✅ done 2026-10-12. Proposed 2026-10-03; IO1 implemented 2026-10-04 (the `gawk-ios` workspace, XcodeGen project, `ios.yml`, the shared crates' iOS gating and `self-update` feature); IO4 implemented 2026-10-04 (the Rust viewer core: reassembly with parity repair, reorder, the adaptive playout offset, the subscribe session, Opus/libvpx/H.264 decode, and the real-relay loss-and-restart test); IO2, IO3, IO5, IO6 and IO7 implemented 2026-10-04 and verified in the Simulator, with the first device runs' fixes (iOS TLS trust, encoder rebuild after backgrounding, Stop, broadcaster telemetry) on 2026-10-05. IO0 and IO8, the owner's device pass, 2026-10-12: about an hour of iPhone gameplay broadcast from the app, so iOS keeps the capturing app running behind a game, OD17 stands and the ReplayKit fallback is not needed. The owner closed IO8 by waiver; D8 and D12 stay provisional until V-1 and thermals are measured (docs/67 §12). TestFlight / App Store distribution is the follow-up milestone.

---

## R66 — `gawk://` links in the desktop broadcaster

**Goal**: a `gawk://broadcast?room=…` link opens the desktop app, or brings
the running one to the front, with the room, nickname and server filled in.

**Why**: a room's "Start streaming" link always opens the browser
broadcaster. Nothing can open the desktop app, which has the better capture
path, and a second launch starts a second process on the same config file.

**Scope** (chunks LH1–LH6 in [docs/68](docs/68-desktop-gawk-links.md)):

- **LH1** — the grammar and `engine::link` with golden vectors; pasted
  `gawk://` links in the Room sheet.
- **LH2** — shell integration: prefill rules per state, server matching,
  viewer links to the browser, argument handling.
- **LH3** — Linux: desktop entry, `.deb` checks, D-Bus single instance.
- **LH4** — Windows: `HKCU` registration, mutex + named pipe.
- **LH5** — macOS: `CFBundleURLTypes`, the Apple Event handler.
- **LH6** — the owner's pass on all three OSes.

**Non-goals**: a desktop viewer, universal links / MSIX, the frozen Go
`gawk-broadcast`, an unregister toggle, R26 parameters in links.

**Status**: 🔧 LH1–LH5 implemented 2026-10-03; LH6, the owner's pass on
Windows, macOS and Linux, is open. Deviations, and V-2's answer from the
winit source, are in docs/68 §12.

---

## R67 — Open a broadcast in the desktop app from `gawk-app`

**Goal**: where the SPA is about to start a broadcast, offer to do it in the
desktop app instead, without ever stranding a user who doesn't have it.

**Why**: the SPA can't detect the app, so the handoff has to be an offer
with the browser flow kept intact underneath. R66 provides the link it
opens.

**Scope** (chunks HO1–HO4 in [docs/69](docs/69-app-desktop-handoff.md)):

- **HO1** — the link builder on R66's vectors; the `desktopHandoff` config
  and chart value.
- **HO2** — the offer on the start card and in rooms, the Opening modal,
  desktop-OS gating.
- **HO3** — the remembered "always" choice and automatic launch (the
  Opened modal), and `?desktop=1` links (D9), after R66 ships.
- **HO4** — the owner's per-browser pass.

**Non-goals**: viewer handoff, install detection, the iOS app from iOS
Safari (a follow-up after R65), secrets in links.

**Status**: 🔧 implemented 2026-10-06 (HO1–HO3); HO4, the owner's
per-browser pass, open.

---

## R68 — iOS app UX redesign

**Goal**: an iOS app that looks like gawk and works like an iOS app: the
web app's dark tokens and primitives on iOS 26+ structure, a player that
is only the video until you tap it, one button and then one code to go
live, and the web room screen in Liquid Glass.

**Why**: the R65 screens are stock SwiftUI forms. They follow the system's
light mode, put the player inside a form row, bury the code on Live, leave
Rooms as a placeholder tab and don't open `gawk://` links. The owner: "the
UX is terrible."

**Design**: drawn in Claude Design on 2026-10-05 and revised to the
owner's canvas comments the same day. The canvas is
<https://claude.ai/artifact/7ErQDw4oYaBFxKE192r8b5> (private: ask the
maintainer); [docs/70](docs/70-ios-ux-redesign.md) wins where they differ.

**Scope** (chunks IX1–IX10 in [docs/70](docs/70-ios-ux-redesign.md)):

- **IX1** — the design foundation: `Theme.swift` on `global.css`'s tokens
  with a CI drift check, dark only, the shared primitives.
- **IX2** — three tabs (Watch, Broadcast, Settings), the Watch join card,
  the web's join resolver for broadcast and room codes, `gawk://` handling.
- **IX3** — the player: video only, controls on tap, the code pill,
  the settings menu, the two-height stats drawer, automatic PiP.
- **IX4** — Broadcast: Ready, Live, Reconnecting and the summary after
  End; quality changes while live on the same code; the upload rate.
- **IX5** — rooms for the broadcaster: the room sheet, the room card,
  creator controls, no room player while live.
- **IX6** — the room player: the web room's chrome, Grid / Focus, the
  four-at-once cap, the People sheet and nickname edit.
- **IX7** — Settings, Edit server, the non-default strip, the unreachable
  banner, the refused-start alert.
- **IX8** — a Live Activity on the Lock Screen and in the Dynamic Island
  (a widget extension; revises docs/67 §6).
- **IX9** — iPad layouts and an accessibility audit.
- **IX10** — the owner's device pass.

**Non-goals**: any change to the wire, the relay, the viewer core's
playout, capture or encode; the Safari viewer; the desktop apps;
TestFlight / App Store distribution (R65's follow-up).

**Status**: ✅ done 2026-10-12. Designed 2026-10-05 (owner decisions
OD1–OD12). IX1–IX9 implemented 2026-10-06 and verified in the iPhone and iPad
Simulators against a local relay, with their deviations in
[docs/70](docs/70-ios-ux-redesign.md) §10. IX10, the owner's device pass,
closed by the owner 2026-10-12 alongside R65's IO8; what it didn't record is
listed in docs/70 §10.3.

---

## R70 — Broadcast moderation timeline

**Goal**: an operator judging a content flag sees the broadcast's history —
when it was scored high, for how long, how often, what was decided before —
and decides in one place, with the actions grouped by what they act on.

**Why**: R40 pages with one flag at a time. The same score means a game
cutscene when it appears once in two hours and banned content when it never
goes away, and the portal showed neither. R40's lifecycle also paged again on
every re-trip of a score hovering at the threshold.

**Design**: drawn in Claude Design on 2026-10-15 in two iterations with the
owner (the second regrouped the actions: incident vs broadcaster). The
canvas is <https://claude.ai/artifact/SRirh4W1RHk3S1Td81VaN3> (private: ask
the maintainer); [docs/72](docs/72-moderation-timeline.md) wins where they
differ.

**Scope** (chunks MT1–MT7 in [docs/72](docs/72-moderation-timeline.md)):

- **MT1** — the contract: the sampler's window rule in every sample batch;
  `returnedAfterReview` on `content_flag.raised`.
- **MT2** — the lifecycle: held clears and the rejoin window, returns after
  review, dismissal reasons and scoped mutes, migration 0005.
- **MT3** — the knobs: `-screening-critical`, `-screening-sustained-after`,
  `-content-flag-rejoin`, with chart values.
- **MT4** — `GET /api/v1/screening/timeline`, with the pattern and the
  suggestion; a ban resolves its broadcast's flag.
- **MT5** — the portal view, the decision panel, the phone bottom bar, and
  the links into it.
- **MT6** — docs.
- **MT7** — the owner's pass on the reference deployment.

**Non-goals**: any frame or thumbnail (docs/71 D8 stands); automatic kills
beyond R40's off-by-default policies; changing the detector or its
thresholds (CF9 does that).

**Status**: 🔧 implemented 2026-10-15; MT7 open.

## R71 — Your name in a room, up front (desktop)

**Goal**: a first-time desktop broadcaster joins a room under their own
name, not the relay's `guest-<id>`, and can see and change it wherever the
room is on screen.

**Why**: the name lives only at the foot of the Add to a room sheet and
behind **Manage ›**; the web app asks on first join, the desktop app never
does.

**Scope** (chunks NM1–NM5 in [docs/73](docs/73-desktop-room-name.md)):
rename on accept only; the name step on a blank-name join; the name row on
Ready and Paused; the card's own row on Live with the relay's form and a
guest nudge; a Settings row (OD2) and the owner's pass. No wire or relay
change; the engine gains one profile key, `nicknameSkipped`.

**Status**: 🔧 implemented 2026-10-19; NM5's per-OS pass open.

---

## R72 — Open-source licences inside the native apps

**Goal**: the third-party notices the licences require travel inside every
native app, readable from Settings, including the iOS app before it is
distributed.

**Why**: the desktop notices shipped beside the binary (a single-file
download or a self-update left them behind), libopus's own BSD text was
missing, and the iOS app had no notices file and no licence gate at all
(UniFFI's MPL-2.0 had never been judged).

**Scope** (chunks OL1–OL6 in [docs/74](docs/74-open-source-licences-in-app.md)):
the generator's `ios` component and bundled C libraries; `gawk-ios/rust/deny.toml`
in the `licenses` job; one notices parser in `gawk_engine`; the desktop's
Settings row and licences page; the iOS About row and licences screen; the
owner's look on each platform. No wire or relay change.

**Status**: 🔧 implemented 2026-10-20; OL6 open.

---

## R73 — Reliable broadcaster uplink

**Goal**: a broadcast survives the broadcaster's own connection dropping
data — a burst on Wi-Fi, the radio away for AirDrop, a lossy long path —
without viewers freezing to the next keyframe, at a latency cost that is
measured, small, and the broadcaster's to refuse.

**Why**: R55 found leg A failing on a Mac on Wi-Fi and designed a per-GOP
reliable stream for deltas. The owner split the transport out on
2026-10-17 — it is not a Wi-Fi feature — with the instruction to measure
latency and user experience before deciding, to keep the lowest latency a
choice, and to reconsider the default if reliability is nearly free. The
lab (docs/75 §4) found it is free on a clean path, decisive on bursts and
outages, and that quinn's default congestion controller is the bigger
problem on any lossy path longer than a LAN.

**Scope** (chunks RU0–RU9 in [docs/75](docs/75-reliable-uplink.md)):

- **RU0** — telemetry that sees leg A in frames, and tells the uplink's
  loss from the relay's own (docs/57 WU0, moved).
- **RU1** — relay: carrier ingest behind `CapUplinkCarriers` (WU1, moved).
- **RU2** — relay: quic-go's 32-deep per-session datagram queue made 512
  deep, so a high-rung frame's burst survives a scheduling gap (today it
  drops ~1 % of a 1440p publisher's chunks after QUIC acknowledged them,
  and a viewer cannot decode 39–47 % of frames), and no deeper, because on
  a busy relay a longer queue is only delay.
- **RU3** — engine: the carrier sender — per GOP, keyframe first, superseded
  GOPs shed at the sender (WU2, moved and revised).
- **RU4** — engine: quinn's BBR instead of Cubic, behind gates, with the
  upload warning required to fire where BBR's own loss is worst.
- **RU5** — the Quality page's Delivery choice (Reliable · Lowest latency),
  Diagnostics, and the R55 line's harm input per mode.
- **RU6** — the lab, landed so the numbers can be re-measured.
- **RU7** — the hardware pass.
- **RU8** — relay: parity for *Smoother* and *Most stable* viewers too
  (revises docs/34 §3): their reliable leg B repairs leg-B loss but not a
  chunk the broadcaster's uplink lost.
- **RU9** — the browser broadcaster's send queue drops video and audio
  past one GOP, sends keyframes the F-12 way (one written at a time, 2 s
  unacknowledged before an abort, never dropped for age, the rest of a
  GOP's deltas giving way while its keyframe waits behind a late one), and
  tells the broadcaster their upload can't keep up, instead of queueing
  without bound (OD5; a slow uplink cost tens of seconds of backlog).

**Non-goals**: a viewer-side change; pacing or frame-size capping; a
home-grown congestion controller; a browser Reliable mode (measured in
docs/75 F18; OD5 makes it a milestone of its own, after this one).

**Order** (owner, 2026-10-18/19): RU0, RU2, RU8 and RU9 first — relay,
telemetry and the browser's send queue, fixing today's bugs; then RU1,
RU3, RU4 and RU5 together, BBR shipping with the carrier and not ahead of
it; after RU7, Reliable becomes the default, and BBR in the same release if
its own gates pass. A browser Reliable mode follows as a milestone of its
own (OD5).

**Status**: 🔧 designed 2026-10-17, extended 2026-10-18; owner decisions
OD1 (Reliable by default), OD2 (BBR in both modes, with the carrier), OD4
(a 512-deep queue), OD3 (the broadcaster and the operator choose) and OD6
(parity for reliable delivery) taken 2026-10-18, OD5 (fix the browser's
send queue now as RU9, a browser Reliable mode later) 2026-10-19.
RU0–RU6, RU8 and RU9 merged 2026-10-21/22; BBR the engine default
2026-10-21 and Reliable the default delivery 2026-11-05, both by owner
decision ahead of RU7, which stays open as a check on those defaults.

## R74 — PoP relays

**Goal**: a relay you bring to a LAN party. Double-click `gawk-relay` and
the people in the room stream and watch over the LAN. Pair it with the home
fleet and people outside can watch the party's streams too, each stream
crossing the venue's internet once, and only while someone outside is
watching.

**Why**: at a party today every stream goes up the venue's uplink and comes
back down once per guest watching it, though broadcaster and viewer share a
switch. The venue's internet is usually the scarcest thing there. docs/22
left geo PoPs open as "the same protocol over WAN, designed later"; a party
relay is the first one, with the twist that it sits behind NAT, so it dials
out and the home fleet asks it for streams.

**Scope** (chunks PP0–PP15 in [docs/76](docs/76-pop-relays.md)):

- **Phase A, the standalone relay**: PP0 measures what the design leans on
  (Safari pinning, the Chrome prompt, Windows Firewall, the macOS prompt);
  PP1 is the design pass; PP2 the zero-config profile with a persisted,
  rolling pinned certificate; PP3 the localhost console; PP4 binaries for
  three OSes and a multi-arch image; PP5 pinned relay links in every client
  (revises docs/40 D3 for private IP literals) and the PoP's own notice
  (`0x18`).
- **Phase B, federation**: PP6 the `Pop` CRD and the `gawk-admin` PoPs view;
  PP7 the link and pairing; PP8 reserved IDs and the on-demand uplink with
  its budget (`4012`, `4013`), on R73's carrier and measured in R73's lab
  before that default ships; PP9 the on-demand downlink, a carrier too;
  PP10 moderation that reaches the party; PP11 the party wall; PP12 the
  named certificate and the PoP-served web app.
- **Phase C, the switch**: PP13 offers from home (`0x19`); PP14 clients
  switching by themselves on web, desktop and iOS. PP15 is the party pass.

**Non-goals**: a multi-process PoP or PoP-to-PoP links, geo routing, any
change to the media wire, new stateful infrastructure.

**Order**: phase A is useful on its own and goes first; B needs A; C needs
B's link. Within B, the wall (PP11) ships with federation (OD8).

**Status**: 🔧 designed 2026-10-21 (owner decisions OD1–OD14 the same day);
revised 2026-10-22 after R73 landed (OD15–OD16: both legs on R73's
carrier); in progress: PP2–PP14 implemented 2026-10-22, with their
automated acceptance rows passing. PP8's uplink lab ran the same day and
`-pop-leg-delivery` stays `carrier`. On 2026-11-25 PP8's time to first
frame was measured (cold p50 254 ms at 40 ms RTT, target 1.5 s), PP9's
downlink lab kept the carrier as the downlink default, the PP0 harness
landed with its Firefox and headful-Chrome rows (Firefox 161 refuses a
public page's WebTransport to a LAN relay even after Allow, so Firefox
guests may need the named tier), PP11's wall rows moved into `e2e-cluster`
with a real `gawk-relay`, and the iOS room participant switch and OD18's
per-stream opt-out were built on the native apps. The first relay release
(`gawk-server/v0.42.0`) shipped without its macOS asset. The rows left
need the owner, hardware or Apple secrets: PP0's Safari, Windows Firewall
and macOS rows, PP1, PP4's notarization, PP12's staging issuance, PP14's
device passes and the first Swift build of the room switch, and the PP15
party pass ([docs/76 §11.1](docs/76-pop-relays.md#111-status-2026-10-22-revised-2026-11-26)).

---

## R75 — An upload warning that sees a full uplink

**Goal**: the native broadcaster's "upload can't keep up" warning shows
when the uplink cannot carry the stream at its rung, whichever congestion
controller runs, and stays silent when the link merely loses packets.

**Why**: R73's engine lab run (docs/75 §8 RU4, §11 table O3) found the
warning wrong both ways while it read packet loss: radio outages held it
for whole runs while viewers saw 97 % of frames. R73 made it a capacity
signal judged on send-side counters, which fixed the outages, but with BBR
(the default since 2026-10-21) a thin uplink shows no send-side symptom:
BBR holds the stream's rate and the network drops the excess. There
datagrams left up to 72 % of frames undecodable with the warning raised
in 1 run of 3, and the carrier never raised it. Owner decision
2026-10-21: a follow-up, not a blocker for R73.

**Design**: [docs/85](docs/85-upload-warning-full-uplink.md). The proposed
direction (the stream's bitrate against quinn's bandwidth estimate) was
measured first and set aside: BBR's estimate takes only samples that were
not application-limited, which a video stream almost never produces, and
the window over RTT grows without bound. The warning instead times each
keyframe stream from its write to its acknowledgement: a second in which
every keyframe drained slower than 1.2× the stream's wire rate, two
round trips allowed, is bad, in both delivery modes. Carrier expiries count only under 50 ms of
minimum RTT, which removes RU4's false raise on a long lossy path.

**Acceptance**: docs/85 §1. On table O's 15 Mbps cell beside an upload the
warning shows within 5 s of the upload in both delivery modes with BBR and
with Cubic, in every run; it stays off on 30 Mbps alone and on every
matrix cell RU4 gates; table tests replay the lab's seconds.

**Status**: 🔧 UW1–UW4 implemented 2026-11-05; unit rows green, lab rows
green but one: carrier · Cubic beside the upload raised 5 s late in one run
of six (docs/85 §7). UW5, the hardware pass, open.

---

## R76 — Broadcaster memory, measured

**Goal**: know what each native broadcaster's process holds and where, from
telemetry, and hold it to a budget: **100 MB while live** (owner,
2026-10-24).

**Why**: the owner saw the Windows broadcaster go from about 250 MB to
almost 750 MB after switching Delivery to Reliable mid-broadcast, and
telemetry could show neither the step nor the baseline. A lab run ruled out
the Reliable send path (flat at 7–10 MB in every condition) and found that a
native session's samples stopped after about 90 minutes, when its 4 MiB
telemetry budget ran out; the budget is 16 MiB now (about 5.4 hours).

**Design**: [docs/77](docs/77-broadcaster-memory.md) — the footprint in the
OS task manager's own figure, a counting allocator for the Rust heap, GPU
memory (DXGI on Windows, the kernel's graphics ledger on Apple), five
component gauges (capture, encode, send, preview, telemetry), a minute
`memory` event that outlives the byte budget, a whole-session memory summary
on the rollup row, and two warn-only playbook rules
(`memory-over-budget`, `memory-growth`).

**Telemetry audit** (2026-10-24, docs/77 D12–D16): the per-session budget is
16 MiB; the native shells record the upload warning, the loss notice and the
network kind as events; the stored row now carries the Delivery setting, the
uplink mode and the congestion controller, and the counters today's engine
spells in lowerCamelCase; and PoP traffic is kept out of home's data — a web
viewer following an offer ends home's telemetry session, and home marks a
PoP leg's publisher so its loss is the venue's line (`pop-uplink-leg`), never
the broadcaster's.

**Status**: MM1–MM4 and MM7–MM8 implemented 2026-10-24 with their automated
rows green; MM5 (hardware pass, the report reproduced) and MM6 (baseline and
reduction to the budget) not started.

---

## R77 — PoP telemetry

**Goal**: sessions a PoP relay serves (docs/76) report telemetry and join
their relay-side view, as home's do, without the fleet's telemetry key ever
reaching a PoP.

**Design**: [docs/78](docs/78-pop-telemetry.md) — owner decisions
2026-10-24: home mints over the link (not a per-PoP derived key), the issuer
rides the token's nonce under its tag (no format or client change), and the
relay-side phase ships with it.

**Status**: PT1–PT6 implemented 2026-10-24 with their automated rows green;
a real party end to end is open.

---

## R78 — Stop ends the broadcast

**Goal**: when the broadcaster stops on purpose, viewers stop seeing the
stream at once, with no frozen frame left up, and get it back by themselves
if the broadcaster starts again on the same code.

**Why**: owner report 2026-10-24. Every stop closed the publish session
plainly, so the relay held the broadcast through its 5-minute grace and
viewers stared at the last frame until the GC.

**Design**: [docs/79](docs/79-stop-ends-the-broadcast.md) — close code 4014
in both directions, `Publisher.Stop` through the shared removal body, edge
pass-through, the viewer's waiting redial, the bus reason `stopped`.

**Acceptance**: docs/79 §1 and §6.

**Status**: 🔧 implemented 2026-10-24; the owner's pass on the reference
deployment open.

---

## R79 — Room voice through a Mumble bridge

**Goal**: a room participant clicks Join voice and talks with the people in
the room's Mumble channel, as in a Meet call without a webcam, from a
desktop or phone browser. People on native Mumble clients see web users as
ordinary Mumble users, and the room shows who is in Mumble.

**Why**: the room's common use is a friend group in a voice channel while
some of them stream (R42). The voice lives in Mumble, so everyone needs a
desktop client beside the tab, and a phone or a friend with a link has no
way in. docs/44 §4.11 reserved the hooks; R49 and R60 served the separate
Mumble bot, which stays.

**Design**: [docs/80](docs/80-mumble-bridge.md) — a new `gawk-mumble-bridge`
deployable (default off) with one Mumble connection per web user through a
thin gumble fork, raw Opus passthrough over WebTransport with browser-side
mixing, relay-minted voice tickets, the relay's home pod as the authority
over direct observer and session links (not the event bus), and the
operator's own murmur.

**Acceptance**: docs/80 §1 and §9. MV0 measures first and sets the latency
target.

**Status**: 🔧 implemented 2026-10-26 (MV0–MV7); MV8's first pass on the
reference deployment 2026-10-26 (docs/80 §12.5): a static and a dynamic
room, desktop browser and desktop Mumble talking both ways, the temporary
channel removed when the room ended. MV0's Safari, Chrome Android and
echo-cancellation rows need the owner's devices, the owner signs off the
latency target from docs/80 §12.1, and the rest of MV8 is phones, a kick
from each side, a bridge rollout mid-call and latency.

---

## R80 — RNNoise noise suppression for room voice

**Goal**: a web participant in room voice is denoised by RNNoise, the
denoiser Mumble's desktop client offers, before the voice is encoded, and
the talk gate opens on speech rather than on loudness.

**Why**: the noise that matters in a gaming room is the keyboard under the
microphone. NS0 measured Chromium, as gawk opens the microphone today,
sending a keyboard 11–13 dB louder than it came in while nobody talks
(auto gain lifts it, suppression does not reduce it), and today's level
gate open for 96 % of a
minute of typing on the raw signal and 55 % after Chromium's own
processing.

**Design**: [docs/81](docs/81-noise-suppression.md) — the RNNoise 0.2
release built from pinned source in an Emscripten image pinned by digest to a
standalone wasm (committed, rebuilt and byte-compared in CI), run inside the
voice capture AudioWorklet on every browser with a linear resampler to
48 kHz, the browser's own suppression off; a gate over RNNoise's speech
probability with hysteresis, a hold and a level floor, its threshold a user
setting; an Audio section in the voice panel for A/B (RNNoise · Browser ·
Off, a live meter, Hear yourself); fallbacks to today's behaviour for no
SIMD, a failed load or a CPU overrun. No server, bridge or wire change.

**Acceptance**: docs/81 §1 and §9.

**Status**: 🔧 implemented 2026-10-27 (NS0–NS4; results in docs/81
§12.7). Open: NS5, the owner-device rows (Safari on macOS and iOS, Chrome
on Android, a real microphone), where the default threshold is confirmed:
through headless Chromium a minute of keyboard sent 1.1–3.4 % against §1's
≤ 3 %.

---

## R81 — Room voice UX and a learned talk gate

**Goal**: new users find room voice and can use it without the people panel,
and RNNoise's talk gate stops sending hums and background voices.

**Why**: voice was the third section of a panel behind a people icon, and
the dock appeared only after joining, so new users did not find it. Quiet
hums got through with RNNoise on: VX0 measured why — RNNoise's probability
says *voice*, not *this speaker*, and Chromium's auto gain lifts a hum in a
pause to the speaker's own level, so docs/81's fixed −50 dBFS floor (or any
floor) could not tell them apart.

**Design**: [docs/82](docs/82-voice-ux-and-learned-gate.md) — a header
Voice button opening a voice flyout that pins into a column; an invite chip
or a one-time hint; a first-join talk-mode card; the threshold laid over the
live meter, hidden in push to talk; a Microphone popover on the dock; phone
tabs and a thumb bar; per-person volume 0–200 % with a limiter. The gate's
floor is the speaker's learned level (0.85 quantile of confident speech,
15 s half-life) minus a margin from the same slider (12 dB by default),
clamped to −50..−30 dBFS; auto gain off under RNNoise and Off, with a gain
after the gate from the learned level. Web app only: no relay, bridge or
wire change.

**Acceptance**: docs/82 §1 and §9.

**Status**: 🔧 implemented 2026-10-28 (VX0–VX3; results in docs/82 §12).
Open: VX4 — real microphones on five platforms, a real hum and TV, leaning
back mid-call, D6's gain on a quiet microphone, Firefox and WebKit e2e.

## R82 — Ask in English in the telemetry SQL console

**Goal**: an operator asks the telemetry console a question in English and
gets DuckDB SQL to run, without knowing the store's shape.

**Why**: the `#/sql` console (R31 UD18) answers anything the views can
express, but only for someone who knows that times are epoch milliseconds,
that `series.capToRenderMs.median` is glass-to-glass latency and that
`browser` holds `Firefox 159`. Most of the owner's questions are not exact
("how does user experience compare between Linux and Windows?").

**Design**: [docs/84](docs/84-telemetry-ask-in-english.md). A server-side
`POST /v1/query/ask` on the read listener; the model's only tool checks a
draft with `EXPLAIN` (data mode B: no rows, no values); the prompt is built
from the learned schema, the field catalogue and a curated glossary checked
against them; the draft goes into the editor with its interpretation and is
never run for the operator. Anthropic through the official Go SDK, or any
OpenAI-compatible server. Default off. Read surface only: no wire, relay or
client change.

**Acceptance**: docs/84 §1 and §9.

**Status**: 🔧 implemented 2026-11-05: NQ0 (results in docs/84 §12), NQ0b
(2026-11-02) and NQ1–NQ4 (docs/84 §13) done, owner decisions OD1–OD5
taken. Open: NQ5, the owner pass.

## R83 — Fit: a room layout that follows the streams' shapes

**Goal**: a room viewer can pick a layout that makes as much of their
screen video as the streams' shapes allow.

**Why**: the room grid (R42, docs/44 D11) is `ceil(√n)` equal cells with
every video letterboxed inside its cell. Two broadcasters sharing 32:9
ultrawide screens land side by side on a 16:9 viewer, and three
quarters of the screen is black; stacked, they fill it.

**Design**: [docs/87](docs/87-room-fit-layout.md) — a fourth `RoomMode`,
**Fit** (Grid · Fit · Focus · Hide videos), Grid unchanged and still the
default. A pure `fitLayout` tries rows and columns over every
order-preserving split (even splits only above 10 tiles), each sized
justified or balanced, plus Grid's own geometry, and keeps the best
Σ ln(tile area) with 3 % stickiness. Shapes come from the decoded frames (16:9 until the first
one, a 2 % deadband). The web app, and since OD2 the iOS room player
(FL5: the same algorithm in Swift, pinned to the same table).

**Acceptance**: docs/87 §1 and §9.

**Status**: 🔧 implemented 2026-11-10 (FL1–FL3 web, FL5 iOS; notes in
docs/87 §13–§14).
Open: FL4, the owner pass.

## R84 — Browser Reliable uplink

**Goal**: a broadcast from the browser survives bursts and outages on the
broadcaster's uplink as a native one does since R73, at no latency cost on
a clean path, so its *Smoother* and *Most stable* viewers stop freezing to
the next keyframe.

**Why**: docs/75 OD5 (owner, 2026-10-19) fixed the browser's send queue in
R73 (RU9) and left "a browser Reliable mode on RU1's relay ingest" to a
milestone of its own, measured on the gaming PC first, with two things to
settle: an intermittent *Smoother* dip behind docs/75's keyframe gate, and
the gate's round trip per GOP on long clean paths. `BUGS.md` "Smoother and
Most stable viewers freeze on uplink loss that Balanced viewers never see"
is still open for the browser broadcaster.

**Design**: [docs/88](docs/88-browser-reliable-uplink.md). A per-GOP carrier
whose records are the browser's datagrams byte for byte (RU1, unchanged);
the keyframe at the head of the GOP's stream instead of a gate, as a new
stream type behind a new capability bit (OD1); that stream under RU9's
keyframe rules (OD5); the native Delivery control and copy (OD3), Reliable
the default after the lab and field passes (OD2), Chromium first (OD4).

**Scope** (chunks BR0–BR5): **BR0** the gaming-PC measurement (gates the
default, OD2 and G8); **BR1** relay and wire, the keyframe carrier (OD1 took it);
**BR2** the browser's carrier lane; **BR3** the setting, Diagnostics and
telemetry; **BR4** the lab and CI on the shipping code; **BR5** the field
pass and the default.

**Non-goals**: a viewer change; a browser congestion controller; changing
*Lowest latency*; the native engine adopting the inline keyframe; a
keyframe request; changing the rung on loss.

**Acceptance**: docs/88 §8 (goals G1–G8 and the per-chunk tables).

**Status**: 🔧 designed 2026-11-10; owner decisions taken 2026-11-10
(docs/88 §3); built before BR0 by the owner's choice (docs/88 §8
*Order*); **Reliable the default since 2026-11-11** (owner, ahead of BR0
and BR5; the field data reviewed after a few weeks). BR1–BR4 built 2026-11-10: on the shipping code G1 (no cost on a clean path at 10–100 ms), G2, G4 and G5 met on Chrome 151, 157 and 158, G3 on 157 and 158 and missed by 0.02 point on 151 (docs/88 §8 BR4). BR0 and BR5 not run.

## R85 — A Mumble roster without a visible bot

**Goal**: nobody in Mumble sees a gawk bot. Gawk users in voice show up as
`Alice [web]`, as they do today, and the room still shows who is in
Mumble.

**Why**: R79's observer is a visible Mumble user, `gawkBridgeBot`, in every
voice room's channel, numbered when there are several (docs/80 OD33 and
§10). The owner: a better experience if Mumble users didn't see it.

**Design**: [docs/89](docs/89-mumble-ice-roster.md). The roster comes from
murmur's Ice callbacks, with a 30 s reconciliation for what murmur can
drop silently, and none on 1.6.870, whose callback handling crashes
(§3). A dynamic room's temporary channel is created by its first gawk
voice user. The observer link to the relay is unchanged, and without Ice
the visible observer stays.

**Scope** (chunks MI0–MI5): **MI0** the spikes (done); **MI1** the minimal
Ice client and callback endpoint; **MI2** the bridge's Ice mode; **MI3** config, chart and docs;
**MI4** the voice e2e in both modes; **MI5** the owner pass on the
reference deployment.

**Non-goals**: polling as the primary path; Ice for moderation or channel
creation; any relay, wire or web app change.

**Acceptance**: docs/89 §7 (goals G1–G8 and the per-chunk tables).

**Status**: 🔶 designed 2026-11-15 and redesigned around callbacks the
same day; owner decisions OD1–OD7 taken 2026-11-15; no open questions;
MI0 done; **MI1–MI4 implemented 2026-11-15** (docs/89 §10: the Ice client
and endpoint, Ice mode, the chart and docs, the voice e2e in both modes);
MI5, the owner pass on the reference deployment, open.

---

## R86 — Choose which streams to watch in a room

**Goal**: a room participant can hide individual streams, not only all of
them, and a hidden stream costs nothing.

**Why**: the room footer's segment mixed two questions — the layout (Grid,
Fit, Focus) and what to show (Hide videos) — and the second was all or
nothing. The owner asked for a way to hide individual streams with good UX
in the current look.

**Design**: [docs/90](docs/90-room-stream-visibility.md). Two controls: the
segment keeps Grid · Fit · Focus, and a pill beside it opens All streams ·
Choose · None, with a checkbox per stream under Choose. Hiding is
unsubscribing (the tile unmounts, its media session closes), the choice is
a set of hidden broadcast IDs so new streams arrive shown, remembered per
room by code (20 rooms, 64 IDs each); None is global and replaces Hide
videos, migrating a stored `hidden` mode. Numbers keep the room's order;
`Shift`+`1`–`4` hide or show; a layout pick leaves None.

**Acceptance**: docs/90 §1 and §7.

**Status**: 🔧 implemented 2026-11-19 (VS1–VS3, notes in docs/90 §8).
Open: VS4, the owner pass.

---

## R87 — Striped deep-buffer delivery

**Goal**: a *Most stable* viewer whose single connection can't carry the
stream, on a link that can, plays without DVR resyncs.

**Why**: on 2026-11-19 the owner watched a room on a mobile link in
Firefox. The 1080p60 stream needed 10.7 Mbit/s and each deep-buffer
connection delivered 5.05 Mbit/s, two connections at once, so the link had
room. The ring jumped the viewer forward 622 times in 55 minutes. R30's
stripe legs are refused in reliable and DVR modes (docs/35 §3) because
they were built for burst loss, not for a throughput ceiling.

**Design**: [docs/91](docs/91-striped-dvr.md). GOPs are striped across the
primary and up to three legs by a static hash of the keyframe's frameID.
Each connection runs its own ring cursor over its residue, and the
client reorders GOPs against the playout deadline. Auto engages on measured
undersupply and grows only while the aggregate rises. SG0 first measures
whether the ceiling is per connection (build this) or per stream (pipeline
GOP carriers on one connection instead), against kill criteria registered
in docs/91 §9.

**Acceptance**: docs/91 §1 and §8.

**Status**: 🔧 implemented 2026-11-20 (SG1–SG4; SG0's lab half and
instruments 2026-11-19, docs/91 §11.1; where the code differs from the plan,
docs/91 §12). Open: SG0's field run and SG5, the owner pass on the owner's
mobile path.

---

## R88 — Real client addresses for bridged Mumble users

**Goal**: murmur sees each bridged web user (R79) at the browser's own
address, so Mumble bans, autoban and an admin's connection info work for
web users the way they do for native clients.

**Why**: every bridged user of a pod reaches murmur from that pod's
address (docs/80 §11.5). A Mumble ban of one web user bans everyone on
that pod, and murmur's per-address autoban has to sit far above a pod's
join rate (the reference deployment runs `autobanAttempts=200`). The
bridge already knows the real address and gives it to the relay for
gawk's own IP bans; only murmur can't see it. Murmur has no PROXY
protocol support (mumble-voip/mumble#4769, open since 2021).

**Design**: [docs/92](docs/92-mumble-real-client-addresses.md). A new
default-off module, `gawk-mmproxy`, runs in murmur's pod (image only, no
chart). The bridge's `-mumble-proxy-addr` sends it a standard PROXY v2
header with the browser's address before TLS. It dials murmur over
loopback from that address with `IP_TRANSPARENT`, and a loopback policy
route returns murmur's replies to it. An init container installs the
routes with `CAP_NET_ADMIN`, and the proxy itself holds only
`CAP_NET_RAW`. A NetworkPolicy is the trust boundary, and the bridge
fails closed with 4016.

**Acceptance**: docs/92 §7.

**Status**: 🔧 implemented 2026-11-26 (PX1–PX5; docs/92 §10 maps every
criterion to its test, §3.1 has what implementing found: a reset the
proxy's own write consumed, a file capability that blocks `exec`, murmur's
`host=::` binding a v6only socket). Designed the same day from the PX0
spike against real murmur 1.6.1001 (docs/92 §3); owner decisions OD1–OD9
taken 2026-11-25 and 2026-11-26. The reference deployment's rollout is a
separate task (OD7).

---

## R89 — Cameras in a room

**Goal**: a participant in a room can turn a camera on, so a room with
voice becomes a call with faces, with or without a game stream in it.

**Why**: a room with voice (R42, R79) is most of a call already, but
nobody can see anybody, and a room where nobody streams is an empty
stage. The owner expects both camera-only calls and calls around one or
several streams.

**Design**: [docs/93](docs/93-room-cameras.md), with the design canvas
linked from its header. A camera is an ordinary broadcast published from
the browser at 720p30; the media wire and the hub do not change. The room protocol gains a camera capability and a camera
roster beside the voice roster, so cameras are not attachments and
clients that don't ask for the capability see today's room. One layout
model: people are tiles when nothing is streamed and bubbles when
something is, with a streamer's face on their own stream. Watching a
camera needs a view ticket from its room, and cameras are screened by
`gawk-sampler` from the first release. Default off twice: the operator
allows cameras on the relay (`-room-cameras`), and a room has them only
if it was created with them, as with voice.
Web app only, phones included; the iOS app and the desktop broadcasters
are out of scope.

**Acceptance**: docs/93 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 CM1 to CM8 merged (#875), released in gawk-server 0.44.0
and gawk-app 0.67.0, and on the reference deployment with
`rooms.cameras.enabled` since 2026-11-30. CM10, after the owner's first
look on 2026-11-30: faces grow with the screen within bounds, each Focus
face drags anywhere on the stage with edge snapping and never onto
another, a streamer's face drags within their own tile, and faces never
fade (docs/93 D27–D30). CM11, after the owner's report of a lagging camera
from Firefox the same day: Firefox's H.264 encoder holds 15–20 frames back
whatever `latencyMode` says, so a camera encoder that holds frames or takes
over 150 ms a frame is replaced by the next codec family in the same
session; on Firefox the camera lands on VP8 at 16 ms a frame (docs/93
D31). The post-build review's findings are fixed on the branch, in the
relay (a camera denial kept for its whole time, the camera ticket key
never derived from the publish secret, a reclaim refused from the Lease,
a refused camera's hub removed, 4014 and 4000 to camera viewers when they
apply) and in the app (a camera's 4000 blocks only that camera, no redial
with a used ticket, the current terms before the first camera, the
camera controller built only in a camera room, among others), and the
sampler resends a flag without its kind to an older `gawk-admin`.

CM0 ran on 2026-11-29 on the build host, after the build (docs/93 OD24),
in headless Chromium with software codecs and a synthetic camera
(`e2e/measure/`, docs/93 §11.0). It measured click → first face on
another viewer (about 120 ms on one relay), the camera's encode settings
against D5 (1280×720, 30 fps, about 1.2 Mbit/s, as asked), the camera's
encode → draw path through the relay, a screen and a camera encoder in
one tab (the camera cost the screen's encoder nothing measurable),
WebTransport sessions in one page (no limit up to 256), and the receive
cost of up to four faces beside a stream. Nothing it measured contradicts
D5, D8 or D10. Not measured: lip sync against voice, phones, Firefox and
Safari, picture quality, a mobile network, eight faces (the host could
not feed them validly), cluster-mode toggle cost and echo. Those are the
rows that decide the milestone, and they fall to CM9, the owner pass,
which is next.

---

## R90 — Room voice playout that conceals

**Goal**: a speaker whose packets arrive late or in clumps sounds in the
browser as they do in the Mumble app: no cuts, no clicks, no stretched
pauses.

**Why**: one speaker in a room on the reference deployment "broke up a
bit" for browser listeners only. Measured, his packets run 40–90 ms late
in clumps, with peaks of 160 ms and no loss. The browser's playback sized
its cushion with no margin, cut to silence when it ran dry (WebCodecs has
no concealment call) and stretched his short pauses. docs/80 §12.6–§12.8
had already fixed three other causes for the same kind of speaker.

**Design**: [docs/94](docs/94-voice-playout.md). Voice packets go to one
AudioWorklet as they arrive. It keeps them per speaker on a timeline,
decodes each with libopus when its turn to play comes (the decoder built
to wasm from pinned source in `gawk-app/opus/`, as RNNoise is), conceals a
late or lost packet with Opus's own PLC, sets each speaker's delay from
the lateness their packets keep reaching, and removes pitch periods to
bring a delay back down. The WebCodecs path stays as the fallback and is
fixed as far as it goes. `gawk-app` only: the wire, the relay and the
bridge don't change.

**Acceptance**: docs/94 §1 (milestone) and §8 (per chunk).

**Status**: 🔧 implemented 2026-11-28 (VO0–VO4; docs/94 §9 has the
replays with injected stalls and loss, five minutes in the real room, and
the two engines). Open: VO5, the owner's pass by ear on real devices,
Safari and phones included.

---

## R91 — Calls: a room with cameras is a call

**Goal**: someone who wants to talk face to face starts a call from the
start page with one click and sends a link; nobody has to start a stream,
tick a box or join voice from a panel.

**Why**: R89 made a room with cameras a call, but the way in is still a
streaming tool's: start a broadcast, open the Room sheet, choose voice
and cameras, then join voice. The owner wants a person who uses a
messenger's or a meeting tool's calls to consider this instead.

**Design**: [docs/95](docs/95-calls.md), with the design canvas linked
from its header. A call is not a new object: it is a dynamic room with
cameras and voice. The relay learns to mint such a room without a
broadcast (`/room/new?call=1`, behind `-room-calls`, the create and
publish secrets, and a per-address cap). The room view keys on the
camera capability: voice joins itself listen-only, Unmute restarts the
voice session with a microphone, the stage arranges itself (faces edge to
edge with nobody sharing, you as a circle in the corner, no size change
for the speaker), the call bar carries Leave and a Share screen split,
and the People panel drops what the bar covers. The Mumble bridge locks a
call's temporary channel with an ACL the creating connection sets and
reads back, and a new room event tells the app when that held. Rooms
without cameras do not change.

**Acceptance**: docs/95 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 designed 2026-12-06; CL0 (the Mumble permission spike) ran
the same day (docs/95 §10). CL1 to CL9, CL11 and CL12 built 2026-12-06
(docs/95 §12). Open: CL10 and the owner's pass. Not in this pass:
remembering rooms, raise hand, reactions, chat, the mini window (docs/95 §7).

---

## R92 — Room chat

**Goal**: people in a room, and above all in a call, can write to each
other: a link, a code, a sentence from someone listening without a
microphone.

**Why**: rooms have reserved text chat since R42 (a capability bit, a
kind range, a slot in the People panel; docs/44 §4.11), and R91 left it
out of the first pass of calls (docs/95 §7). A call without it sends
people to another app to pass a link.

**Design**: [docs/96](docs/96-room-chat.md). Plain text to everyone in
the room and nothing else: no direct messages, files or reactions. One
room command and two room events in the reserved range, out of sequence
and sent only to participants whose hello asked for `RoomCapChat`, so a
released web bundle, a desktop app or the iOS app in the same room is
sent nothing. The relay (`-room-chat`, default off) stamps each message
with its own clock and the sender's name, rate-limits per person and per
room, and keeps a short history in the home pod's memory for late
joiners (`-room-chat-history`), dropped when the room empties, ends or
moves. Chat never evicts a slow participant: it is skipped for them and
caught up from the history. The app fills the People panel's chat
section on desktop and in the phone sheet, renders text as text with
`https:` and `http:` addresses as links, and marks the panel toggle
while there are unread messages. Chat is not end-to-end encrypted, and
message text goes in no log, event, webhook, status page or telemetry.
Mumble text is not bridged.

**Acceptance**: docs/96 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 designed 2026-12-06, not started. CH0, a spike on a real
relay, runs first and fixes the limits. Open owner decisions: docs/96
§11 (history for late joiners, Mumble text, join and leave lines,
moderation, links, one switch or per room, a preview over the stage).
Not in this pass: chat in the native apps, Mumble text, removing a
person, system lines (docs/96 §7).

---

## R93 — Calls in telemetry, asked first

**Goal**: when a call goes wrong, the people who agreed to it can be
diagnosed like a stream's viewers; nobody in a call reports without being
asked.

**Why**: calls (R89, R91) sent no telemetry at all, and a call is more
personal than a stream. The owner asked for a checkbox before a call is
started or joined.

**Design**: [docs/97](docs/97-call-telemetry.md), with the design canvas
linked from its header. One remembered box in the lobby and on a new start
card; a closed gate means the room view's collectors never begin. The
camera and faces use the hellos the relay already sends; each participant
gets a call session keyed by the room key for voice and the call's own
state, through a new room event and telemetry role. The service stores a
`media` tag, lists calls, groups a call by participant and adds three
rules.

**Acceptance**: docs/97 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 designed and built 2026-12-07 (CT1–CT5). Open: CT6's e2e
step and the owner's pass; OD1–OD5 were built as recommended. Not in this
pass: a mid-call switch, screen shares started from a call, the native
apps (docs/97 §6).

---

## R94 — The iOS app joins the call

**Goal**: in a room with voice and cameras, someone on the iOS app is in
the call: they see who is in voice and everyone's camera, talk and listen,
and turn their own camera on — as on the web, drawn in Liquid Glass.

**Why**: docs/80 OD11 and docs/93 §7 left the iOS app out of voice and
cameras; an iPhone in a call room watched the streams in silence, and
could not create a room with voice or cameras.

**Design**: [docs/98](docs/98-ios-calls.md). The shared engine's room
session asks for the capabilities and carries the call's requests (the
desktop broadcasters still ask for none); a new `gawk-voice` crate holds
the bridge client, the talk gate, the Opus sender and a concealing
per-speaker playout; the core drives voice, keeps the faces' view ticket
and publishes your camera on a second engine session at a Camera rung;
Swift moves PCM through `AVAudioEngine` with voice processing and frames
from `AVCaptureSession`, and draws the call bar, faces and join sheet in
Liquid Glass. R91's call (docs/95) came to iOS in the same milestone
(docs/98 §3.6, D18–D27): the engine reads R91's privacy and listening
events, mints a call, peeks, and lets a viewer's room session attach a
screen the phone shares; the app has R91's lobby, listening join and
Unmute, self-arranging stage, bar, People and after-call screen, and
Start a call.

**Acceptance**: docs/98 §1 (milestone) and §7 (per chunk).

**Status**: 🔧 implemented 2026-12-06 (IV1–IV8, IV10–IV14). Open: IV9,
the owner's pass on a device (talking on the loudspeaker and a headset,
the camera turned and switched, a web participant seeing and hearing the
phone, Share screen and Start a call).

---

## R95 — `gawk-rust-core`: one home for the shared Rust

**Goal**: every Rust crate that more than one app uses lives in one
neutral workspace, so a third app (R96) depends on it rather than on
another app's crates.

**Why**: the engine and the wire mirror live in the desktop workspace,
and the only Rust viewer lives in `gawk-ios`. docs/67 §3 deferred the
extraction "if a third consumer appears", and Android is that consumer.

**Design**: [docs/99](docs/99-android-app.md) §4. A new top-level
`gawk-rust-core/` workspace holds `wire`, `engine`, `capture`, `encode`,
`audio`, `viewer`, `client` and the vendored patches, moved with `git mv`
and keeping their package names. Desktop, iOS and later Android stay
separate workspaces that depend on it by path. A new `rust-core.yml`
runs the moved crates' tests and lints. A CI check (or release-please,
if it can attribute a second path) makes a core change release every
app it reaches.

**Acceptance**: docs/99 §1 (C1–C7) and §9.0.

**Status**: 🔧 implemented 2026-12-07 (CX0–CX4). CX0: the pinned
release-please (17.x, through release-please-action v5) attributes each
file to one package path and has no second-path option, so D5's coupling
check is the mechanism: a `core-coupling` workflow, with its logic and
tests in `tools/rustcore/`. Deviations and the test-parity lists are in
docs/99 §12.

---

## R96 — Android app: native broadcaster and viewer

**Goal**: broadcast an Android phone's screen and app audio, and watch
gawk natively with PiP and background audio, as the iOS app does.

**Why**: no Android browser has `getDisplayMedia`, so Android can't
broadcast at all today. Watching works in Chrome but has no PiP and stops
in the background.

**Design**: [docs/99](docs/99-android-app.md) §5. `gawk-android`
(Compose over a UniFFI Kotlin binding, API 34+): MediaProjection of the
whole display into a persistent `AMediaCodec` input surface; a Rust
MediaCodec encode backend under docs/54 D7's invariants; playback-capture
audio through the shared Opus encoder; the shared engine for transport
and resume. The viewer is the shared viewer core, with MediaCodec decode
for all three codecs, timed against an AAudio master clock at docs/17's
adaptive offset. PiP, a `mediaPlayback` service, rooms, links, the server
picker and opt-in telemetry. Sideloaded APKs, release-signed from AN1.

**Acceptance**: docs/99 §1 (G1–G13), §9.1, and AN0's pre-registered
verdict (§9.2).

**Status**: 🔧 phase E implemented 2026-12-12 (AN1–AN7), checked on an
API 34 emulator. Open: AN1's release key (OD16), AN7's `gawk://android`
origin on the reference deployment, and phase D (AN0, the device
criteria, AN8), which waits for the owner to name an acceptance device.
Not in this pass: Play Store distribution, microphone, camera
(docs/99 §6).

---

## R97 — Ask to join a call

**Goal**: a call can be set so that its link gets you only to the door:
you ask with a name, and someone already in the call lets you in or
declines, as in Meet and Zoom.

**Why**: a call's link is its only key (docs/95 §6). A forwarded message,
a screenshot of the invite card or the QR code on a shared screen puts a
stranger straight into the call.

**Design**: [docs/100](docs/100-ask-to-join.md). A setting chosen on the
start card (`?call=1&ask=1`, stored as `spec.askToJoin`), changed by the
creator mid-call; the peek says the room asks and shows no names; a knock
session on `CONNECT /room/{code}/knock` that is never a participant;
participants with the new capability get the waiting list and answer
with Admit or Decline, the first answer winning; being let in gives a
stateless pass kept as a room grant; the creator can remove someone,
which revokes the pass on the CR. A static room with cameras can ask
too: the operator sets it and its attach secret walks in. "Share from the desktop app" becomes a
companion of the person who clicked (a one-time ticket in the `gawk://`
link): no second participant, their face on their screen, one screen per
person (revises docs/95 D11). Design canvas:
<https://claude.ai/artifact/21HwXLifqZFn7wDm5Qth1g>.

**Acceptance**: docs/100 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 implemented 2026-12-08 in one PR (AJ0–AJ12): the AJ0 spike
measured a knock held 9 minutes in a hidden tab delivered in 2 ms (docs/100
§9.1); the wire in three copies, the relay, the cluster store and CRD, the
web app, the shared engine, the desktop companion and its sound defaults
(D25), the iOS app (verified by CI only) and `e2e/ask-to-join.mjs`. Left for
the owner: AJ14, measuring "everything except the browser" on real
Windows, macOS and Linux machines (macOS falls back to Everything with the
warning until then, docs/100 D25), and AJ13, the owner's pass on the
reference deployment.

## R98 — Your microphone and camera in the lobby

**Goal**: check your camera and microphone before the others see and hear
you, and join with them on.

**Why**: the lobby showed only your initial and said the devices were off
until you turned them on in the call (docs/95 CL9). Every mainstream call
app lets you check them first.

**Design**: [docs/101](docs/101-lobby-devices.md). Toggles and device
pickers on the lobby's and the start card's preview, a local-only preview
(nothing is sent before Join), restore-on-arrival only where the browser
already allows it, and a one-shot word to the call at Join, which re-opens
the devices through the call's own Unmute and Camera paths.

**Acceptance**: docs/101 §1 (milestone) and §8 (per chunk).

**Status**: 🔧 implemented 2026-12-09 (LP1–LP4), checked in headless
Chromium with fake devices. Left: LP5, the owner's pass.

---

## R99 — An OBS stream in a room

**Goal**: someone who streams with OBS can be in a room or a call with
their OBS stream as their screen, through OBS's own Stop and Start.

**Why**: R33 left the OBS page without its Room row (docs/83 §12.4): a
one-off attach would not survive OBS's Stop Streaming, which ends the
broadcast (4014) and takes it out of the room (R78). Only the dev
stack's `gawk-whipsim -room` could put an OBS stream in a room.

**Design**: [docs/102](docs/102-obs-in-rooms.md). The room view holds it:
armed, it polls the gateway for this browser's OBS key (also in a hidden
tab) and attaches the key's broadcast through its own room session
whenever OBS is live, so the stream is the person's own (their camera
rides it in a call). The OBS page joins a room or creates one from the
OBS broadcast. Web app only.

**Acceptance**: docs/102 §1 (milestone) and §8 (per chunk).

**Status**: 🔧 implemented 2026-12-11 (OB1–OB6). Left: OB7, the owner's
pass with a real OBS.

---

## R100 — Report, block and contact in the apps

**Goal**: the iOS app meets App Review guideline 1.2 (user-generated
content), and every viewer, on iOS, Android and the web, can report
abuse to the server's operator, block someone, and find a contact.

**Why**: docs/67 §5 deferred 1.2's report and block to a distribution
milestone. The sampler (R40) and the portal (R39) filter and act, but no
app could report, block a person or show a contact, and the native apps
asked no one to agree to anything.

**Design**: [docs/103](docs/103-report-and-block.md). A report rides the
session the viewer already has open and is queued on the relay;
`gawk-admin` pulls it into an incident that pages and re-pages. Blocks
stay on the device. Community rules carry the zero-tolerance line.

**Acceptance**: docs/103 §1 (milestone) and §9 (per chunk).

**Status**: 🔧 designed 2026-12-23, owner decisions OD1–OD28 taken;
RB0–RB9 implemented 2026-12-24 (docs/103 §10). Open: RB10, the owner's
pass on the three apps and the App Store submission, and the recreated
static room's epoch (`BUGS.md`).

---

## R101 — A privacy policy

**Goal**: gawk has a privacy policy that App Store review accepts, one URL
for every client, true of the code and of the official deployment, and
replaceable by any operator.

**Why**: App Store review needs a privacy policy URL and an in-app link
(guideline 5.1.1), and the privacy labels must match it. The only text
today is terms §7, written for the web: it calls diagnostics automatic
for every session (they're opt-in on iOS and Android) and gives a
14-day retention the code doesn't have (30).

**Design**: [docs/104](docs/104-privacy-policy.md). A bundled
`#/privacy` page in `gawk-app` with the terms' override mechanism; a
relay knob carried as an appended `RelayIdentity` field after R100's
`termsUrl`, so native apps show the selected server's policy; links in Settings and beside
diagnostics on every client; one labels table the plist is checked
against; terms §7 pointing at the policy.

**Acceptance**: docs/104 §1 (milestone) and §8 (per chunk).

**Status**: 🔧 designed 2026-12-23, not started.

---

## R102 — Share part of a screen

**Goal**: a broadcaster draws a rectangle on their screen and shares only
that, in the web app and in the desktop broadcasters.

**Why**: a whole ultrawide desktop reaches viewers as a thin strip, and a
window share can't show two applications or leave out a game's chat. Zoom
and Webex have it. Discord users ask for it and install virtual monitor
drivers to get it.

**Design**: [docs/105](docs/105-part-of-a-screen.md). A crop on the
broadcaster's machine before scaling and encoding, a hold that sends
nothing while the area is edited or no longer valid, a frame on the desktop
drawn outside the area (Windows, macOS), and an editor in the page or the
window where the desktop can't be drawn on. Web first is recommended (OD1).

**Acceptance**: docs/105 §2 (milestone) and §7 (per chunk).

**Status**: 🔧 designed 2026-12-23, not started. OD1–OD6 are open for the
owner.

---

## R103 — Broadcasts by room

**Goal**: an operator opening the portal sees which streams belong together,
who is there and what just happened, on the page they already land on.

**Why**: R50 left a live fleet page for a later milestone. Drawn five ways
with the owner on 2026-12-30, the most useful was a better Broadcasts page:
it already refreshes every 5 s, but it is a flat list, and the people are on
the Rooms page, which doesn't refresh.

**Design**: [docs/106](docs/106-broadcasts-by-room.md). The server joins
rooms to broadcasts from the one relay scan, falling back to the `Room` CRs
when a room's pod doesn't answer. Recent activity comes from the events
already stored, with a health check that works on either replica. The unused
bus-fed live view (docs/51 D7) is deleted.

**Acceptance**: docs/106 §1 (milestone) and §7 (per chunk).

**Status**: 🔧 BG1–BG5 implemented 2026-12-30. BG6, the owner's pass on the
reference deployment, is open.

---

## Explicitly out of scope (unchanged from CLAUDE.md)

Restated here so the roadmap doesn't quietly reopen settled decisions:

- **WebRTC + self-hosted SFU** (OvenMediaEngine, LiveKit, mediasoup) — the
  mature path, deliberately not taken; this project exists to explore
  WebTransport + WebCodecs.
- **Media over QUIC (MoQ)** — still an unstable IETF draft with no native
  browser support; a future direction, not a current target. Don't build
  toward it.
- **Persistent broadcaster channels** — deferred beyond R1 (see R1
  non-goals).
- **Viewer→server keyframe-request back-channel** — rejected for good in the
  R5 design ([docs/15](docs/15-viewer-live-edge.md), Decision 6): overtaken
  by the 500 ms GOP, reliable keyframe streams (R8), and cached-keyframe
  priming; the R10 field finding showed keyframe *delivery*, not cadence, is
  the bottleneck — a request signal produces more keyframes and makes the
  congested case worse, while breaking the one-way data-flow design.
