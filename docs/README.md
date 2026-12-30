# Design docs

One numbered doc per milestone. Each carries the decisions, the alternatives
that were rejected and *why*, and explicit acceptance criteria — so a doc is
readable years later as a record of what was decided rather than a snapshot
of what was true that week. Status lives in [`ROADMAP.md`](../ROADMAP.md),
never here.

Not a design doc, but in this directory:

| File | What |
|---|---|
| [`self-hosting.md`](self-hosting.md) | **Run your own gawk** — prerequisites, TLS, install, cluster mode, troubleshooting |
| [`obs-setup.md`](obs-setup.md) | **Stream from OBS Studio** — the OBS settings for gawk's WHIP gateway, FFmpeg and GStreamer senders, and what the OBS page's messages mean |
| [`gotchas.md`](gotchas.md) | A consolidated list of gotchas, each of which cost real debugging time |
| [`implementation-tasks.md`](implementation-tasks.md) | The v0.x server design + chunk breakdown (A1–D3) |

## Where to start

Reading all of them is not the point. Three give you the shape of the system:

- [`03`](03-single-client-e2e.md) — the end-to-end path: hub, publish,
  subscribe, and the wire format everything else is built on.
- [`12`](12-worker-and-reliable-keyframes.md) — why keyframes travel over
  reliable streams while deltas stay on datagrams, and how the viewer merges
  the two.
- [`22`](22-relay-scale-out.md) — how one broadcast's audience spans pods
  without a coordinator: per-broadcast Leases, origin/edge cascade.

## The foundations (v0.1–v0.5)

| Doc | Milestone |
|---|---|
| [`01`](01-loopback-test.md) | Local loopback: capture → encode → decode in one tab |
| [`02`](02-webtransport-hello.md) | WebTransport hello-world: TLS, dev certs, echo |
| [`03`](03-single-client-e2e.md) | Single-client end-to-end: hub, publish/subscribe |
| [`04`](04-fanout.md) | Fan-out: multi-subscriber, restart-safe caches, `/statusz` |
| [`05`](05-resilience-deploy.md) | Resilience, packaging, Helm charts, CI/CD |

## The relay

| Doc | Milestone |
|---|---|
| [`06`](06-multi-broadcaster.md) | R1 — Multi-broadcaster: the registry and join-by-code |
| [`07`](07-hardening.md) | R2 — Hardening: limits, publish secret, rate limiting |
| [`09`](09-automatic-fallback.md) | R4 — Automatic resolution fallback |
| [`13`](13-observability.md) | R9 — Observability: metrics, `/statusz`, the diagnosis playbook |
| [`22`](22-relay-scale-out.md) | R17 — Scale-out & HA: origin/edge cascade, resume tokens |
| [`23`](23-live-viewer-count.md) | R18 — Live viewer count, aggregated across pods |
| [`26`](26-relay-dvr-buffer.md) | R21 — Relay DVR ring buffer for resilient viewers |
| [`45`](45-relay-refusal-reasons.md) | R43 — Relay refusal reasons the browser can see (close codes 4008–4011) |
| [`59`](59-close-notice.md) | R57 — Close codes Chrome can read: the in-band close notice (`SessionClosing`, 0x17) |
| [`76`](76-pop-relays.md) | R74 — PoP relays: `gawk-relay`, a one-click LAN relay paired with the home fleet; streams cross the venue's internet once, on demand, within a budget; a party wall; guests' clients switch to the local relay by themselves; pinned and named certificates |
| [`79`](79-stop-ends-the-broadcast.md) | R78 — Stop ends the broadcast: a publisher's close code 4014 ends it at once instead of a frozen grace; viewers see "Broadcast ended" and pick the stream up again by themselves if it restarts on the same code |

## Delivery and resilience

| Doc | Milestone |
|---|---|
| [`12`](12-worker-and-reliable-keyframes.md) | R8 — Reliable keyframes + worker offload |
| [`24`](24-viewer-network-resilience.md) | R19 — Resilient viewer mode for lossy networks |
| [`34`](34-live-edge-forward-parity.md) | R29 — Forward parity for live-edge delivery |
| [`35`](35-connection-interleaving.md) | R30 — Connection interleaving (striped delivery) |
| [`57`](57-wifi-uplink.md) | R55 — Broadcasting over Wi-Fi: the Mac's quiet status line, one deferred Improve button, QoS marking; the uplink transport moved to docs/75 on 2026-10-17 |

## The viewer

| Doc | Milestone |
|---|---|
| [`14`](14-viewer-render-performance.md) | R10 — Render performance: rAF coalescing, WebGL sink |
| [`15`](15-viewer-live-edge.md) | R5 — Live-edge measurement + opt-in smoothing |
| [`17`](17-viewer-playback-smoothing.md) | R12 — Paced presentation + adaptive playout offset |
| [`32`](32-live-edge-interpolation.md) | R27 — Frame interpolation in live-edge mode |
| [`37`](37-viewer-playback-presets.md) | R32 — Playback presets & settings UX |
| [`21`](21-ios-video-fullscreen.md) | R16 — iOS fullscreen via `<video>` (**rejected**, on-device) |
| [`27`](27-ios-mse-fullscreen.md) | R22 — iOS fullscreen via fMP4 + `ManagedMediaSource` |

## The broadcaster

| Doc | Milestone |
|---|---|
| [`08`](08-resolution-framerate-picker.md) | R3 — Resolution & framerate picker |
| [`16`](16-broadcaster-worker-offload.md) | R11 — Broadcaster worker offload |
| [`18`](18-advanced-broadcaster-settings.md) | R13 — Advanced settings, probe matrix, HW-aware ceilings |
| [`30`](30-broadcaster-capture-audio-guidance.md) | R24 — Capture & audio guidance |
| [`19`](19-linux-native-broadcaster.md) | R14 — Native **Linux** broadcaster |
| [`28`](28-native-broadcaster-audio.md) | R25 — Native broadcaster audio |
| [`39`](39-linux-app-sharing.md) | R35 — Single-app sharing (window + app audio) on Linux |
| [`38`](38-windows-native-broadcaster.md) | R34 — Native **Windows** broadcaster |
| [`54`](54-macos-native-broadcaster.md) | R52 — Native macOS broadcaster: ScreenCaptureKit + VideoToolbox in the shared Rust desktop workspace, system picker, Developer ID + notarization |
| [`58`](58-linux-desktop-broadcaster.md) | R56 — Linux in the shared Rust desktop workspace (in-process GStreamer + PipeWire, portal Share card), and retiring the Go `gawk-broadcast` app |
| [`47`](47-desktop-update-check.md) | R45 — Update notification for both desktop broadcasters (launch-time check of the R46 manifest) |
| [`48`](48-signed-in-place-update.md) | R47 — Signed in-place update for the desktop broadcasters (minisign over `SHA256SUMS`, rename-swap install; `.deb` installs get a notice, not a swap) |
| [`53`](53-app-icons.md) | R44 — App icons for both desktop broadcasters: one SVG, generated + drift-checked derivatives, Gio `app.ID` + desktop entry, Slint `Window.icon` + a linked `.res` |
| [`60`](60-desktop-redesign.md) | R58 — Desktop broadcaster redesign: pages instead of cards, the web app's visual language, saved rooms, an in-app roster and creator controls |
| [`64`](64-desktop-ux-pass-2.md) | R62 — Desktop UX pass 2: a probed server status and a non-default server strip, Pause / End and a quick restart on the same code, one Live layout alone or in a room, no setting in two places |
| [`65`](65-source-preview.md) | R63 — Source preview: the Live thumbnail for display shares on Windows, and a 1 Hz capture-only preview of the chosen source on Ready on all three platforms |
| [`66`](66-desktop-scrolling-and-window-fit.md) | R64 — Desktop scrolling and window fit: only the body scrolls, the page's buttons in a pinned action bar, problems pinned under the header, a window that grows to fit within the screen and remembers your size |
| [`67`](67-ios-app.md) | R65 — iOS app: a ScreenCaptureKit screen broadcaster (iOS 27) and a native player (fullscreen, PiP, background audio) in a new `gawk-ios` module, SwiftUI over the desktop workspace's Rust crates |
| [`68`](68-desktop-gawk-links.md) | R66 — `gawk://` links in the desktop broadcaster: one grammar for every native app, per-OS handler registration, a single-instance app, prefill that never starts a broadcast |
| [`69`](69-app-desktop-handoff.md) | R67 — Open a broadcast in the desktop app from `gawk-app`: an offer on the start card and in rooms, no install detection, a remembered "always" |
| [`70`](70-ios-ux-redesign.md) | R68 — iOS app UX redesign: gawk's dark tokens in Liquid Glass, three tabs with one code box for broadcasts and rooms, a video-only player with controls on tap, the web room screen, a Live Activity, iPad layouts |
| [`71`](71-content-flagging.md) | R40 — automatic content flagging: a `gawk-sampler` module scores cached keyframes with NudeNet, `gawk-admin` pages and tracks content flags, the operator judges live; ships observing, calibrated on real broadcasts before it flags |
| [`72`](72-moderation-timeline.md) | R70 — the broadcast moderation timeline: a per-broadcast drill-down of scores, incidents and events with a decision panel per incident; flicker pages once, returns after review are marked, dismissals carry a reason and a scope |
| [`73`](73-desktop-room-name.md) | R71 — your name in a room on the desktop broadcaster: asked on a blank-name join, a top-level row under the chosen room, renamed in place from your roster row while live |
| [`74`](74-open-source-licences-in-app.md) | R72 — open-source licences inside the native apps: each app embeds its generated notices and shows them in Settings; the generator adds iOS and the bundled C libraries; the iOS Rust graph gets its own licence gate |
| [`75`](75-reliable-uplink.md) | R73 — Reliable broadcaster uplink, measured first: the per-GOP carrier on leg A, quinn's congestion controller, the Reliable · Lowest latency choice; the browser broadcaster on Chrome's own stack; the lab (shipping QUIC stacks, real-encoder traces, the shipping viewer replayed) and its tables |
| [`88`](88-browser-reliable-uplink.md) | R84 — Browser Reliable uplink, measured first: the browser broadcaster's per-GOP carrier on R73's relay ingest with its keyframe at the head of the GOP's stream (Chrome has no stream priority), RU9's keyframe rules on that stream, the docs/75 Smoother dip traced to the lab replay's presentation phase; the browser's default since 2026-11-11, ahead of the gaming-PC pass |

## Audio

| Doc | Milestone |
|---|---|
| [`20`](20-system-audio.md) | R15 — System audio: Opus over datagrams, video-master sync |

## Product surface

| Doc | Milestone |
|---|---|
| [`10`](10-production-ui.md) | R6 — Production UI |
| [`11`](11-cross-browser-compatibility.md) | Cross-browser: Firefox ↔ Chrome H.264 |
| [`29`](29-terms-and-conditions.md) | R23 — Terms & conditions |
| [`31`](31-quick-start-links.md) | R26 — Quick-start broadcast links |
| [`40`](40-relay-server-picker.md) | R37 — Streamlined relay server picker |
| [`44`](44-rooms.md) | R42 — Rooms: static and dynamic collections of broadcasts, joined as participants |
| [`46`](46-site-downloads.md) | R46 — Download section on the project site, fed by per-component release manifests |
| [`80`](80-mumble-bridge.md) | R79 — Room voice through a Mumble bridge: web participants talk with a room's Mumble channel through `gawk-mumble-bridge`, one Mumble user each |
| [`81`](81-noise-suppression.md) | R80 — RNNoise noise suppression for room voice: RNNoise 0.2 built from source to wasm, run in the capture worklet, its speech probability driving the talk gate |
| [`82`](82-voice-ux-and-learned-gate.md) | R81 — Room voice UX (its own panel, invite chip, Microphone popover, volume to 200 %) and a talk gate whose floor learns the speaker's level, auto gain off under RNNoise |
| [`89`](89-mumble-ice-roster.md) | R85 — A Mumble roster without a visible bot: the voice roster pushed by murmur's Ice callbacks with a 30 s reconciliation (none on 1.6.870, whose callback handling crashes; a short endpoint timeout because a blackholed callback freezes murmur), a dynamic room's temporary channel created by its first voice user, the R79 observer kept as the fallback without Ice |
| [`83`](83-whip-gateway.md) | R33 — WHIP ingest for OBS through `gawk-whip-gateway`: a separate deployable republishes OBS's WHIP as an ordinary publisher; the stream key is the broadcast ID + resume token, minted in the web app; the GOP is set in OBS and bounded by the gateway because OBS ignores PLI |
| [`84`](84-telemetry-ask-in-english.md) | R82 — Ask in English: a model drafts SQL for the telemetry console from a question, checked with `EXPLAIN` in a shadow catalogue of empty tables, never seeing a row (data mode B); NQ1–NQ4 built; Anthropic or any OpenAI-compatible server; the NQ0 spike's twenty graded questions |
| [`85`](85-upload-warning-full-uplink.md) | R75 — the native broadcaster's upload warning on a full uplink: quinn's BBR estimate measured and set aside, each keyframe's drain rate against the stream's wire rate instead, and carrier expiries read only on a short path |
| [`86`](86-telemetry-facelift.md) | R36 — the telemetry dashboard's usability pass and facelift: IBM Plex bundled, dark and light from one token set, content-fit and operator-resizable tables, chart stacks read through one axis and a readout rail, the service's age drawn as an axis extent, a striped viewer as one participant with its legs (relay `stripeOwner`), PoP labels, live sparklines, a two-column session page; TU1–TU12 |
| [`87`](87-room-fit-layout.md) | R83 — Fit: a room layout mode beside Grid that sizes each tile from its stream's decoded aspect ratio and arranges order-preserving rows or columns to maximise Σ ln(tile area); the web app and the iOS room player |
| [`90`](90-room-stream-visibility.md) | R86 — Choose which streams to watch in a room: the layout segment keeps Grid · Fit · Focus and a What to show pill offers All streams · Choose (a checkbox per stream, unticked ones unsubscribed) · None (the old Hide videos), remembered per room |
| [`91`](91-striped-dvr.md) | R87 — Striped deep-buffer delivery: a *Most stable* viewer's GOPs spread across up to four connections (GOP *k* on connection `mix32(keyframe frameID) mod N`, each with its own ring cursor) when one connection can't carry the stream; measured first in the lab (a loss-set per-connection ceiling, each connection adding its own share); also per-connection RTT and loss on `/statusz`, and `resilient-undersupply` no longer firing on every deep-buffer viewer |
| [`92`](92-mumble-real-client-addresses.md) | R88 — Real client addresses for bridged Mumble users: a new `gawk-mmproxy` in murmur's pod takes a PROXY v2 header from the bridge and dials murmur over loopback from the browser's own address (`IP_TRANSPARENT` plus a loopback policy route), so Mumble bans and autoban cover one person, not a bridge pod; trusted by NetworkPolicy, fails closed with 4016 |
| [`93`](93-room-cameras.md) | R89 — Cameras in a room: a camera is a 720p broadcast in a camera roster beside the voice roster (a new room capability, default off on the relay and chosen per room at creation, as voice is), watched only with a view ticket from its room and screened from day one; people are tiles when nothing is streamed and bubbles when something is, a streamer's face on their own stream; a measurement spike (lip sync against voice, receive cost, two encoders in a tab), run on the build host after the build, with the rest left to the owner pass |
| [`94`](94-voice-playout.md) | R90 — Room voice playout that conceals: voice packets are buffered per speaker in an AudioWorklet and decoded with libopus (wasm, `gawk-app/opus/`) at playout, so a late or lost packet is concealed instead of cut; the delay follows each speaker's recurring lateness and comes back out a pitch period at a time. The measurement that started it, the replays with injected stalls, and what the WebCodecs fallback still does. |
| [`95`](95-calls.md) | R91 — Calls: a room with cameras is a call. A "Start a call →" link mints a room with cameras and voice and no broadcast (`-room-calls`), joining joins voice listening and the microphone is asked for at Unmute, faces fill the stage with you as a corner circle, and the bridge locks a call's Mumble channel and reads the lock back (measured first on real murmur) |
| [`96`](96-room-chat.md) | R92 — Room chat: plain text to everyone in a room, in the People panel's reserved slot. One room command and two out-of-sequence events in the range R42 reserved, behind `-room-chat` and sent only to clients that ask; a short in-memory history for late joiners; rate limits; chat never evicts a slow participant; no message text in logs, events or telemetry; not bridged to Mumble text. Designed, not started; a fan-out spike runs first |
| [`97`](97-call-telemetry.md) | R93 — Calls in telemetry, asked first: a quiet, ticked-by-default, remembered "Send anonymous diagnostics" box in the call lobby and on a new start card gates every collector in a call; ticked, the camera, faces and a per-participant call session (new role and room event 0x70) report, and gawk-telemetry lists calls, shows one by participant and diagnoses voice concealment, codec swaps and slow faces |
| [`98`](98-ios-calls.md) | R94 — The iOS app joins the call: room voice (AVAudioEngine with voice processing, a Rust bridge client, sender and concealing playout in `gawk-voice`) and cameras (faces watched with the viewer core, your camera published at a Camera rung), drawn in Liquid Glass; CI runs the call against a real bridge and a fake murmur. |
| [`99`](99-android-app.md) | R95 and R96 — `gawk-rust-core`, one workspace for every shared Rust crate (moved from the desktop and iOS workspaces, test parity, CI-enforced release coupling); then an Android app on API 34+: MediaProjection into a Rust `AMediaCodec` encoder, playback-capture audio, a MediaCodec viewer timed against AAudio, PiP and background audio, Compose over UniFFI, emulator first |
| [`100`](100-ask-to-join.md) | R97 — Ask to join a call: an optional setting on a call where the link gets you to the lobby and someone already in the call lets you in. A knock session on its own route that is never a participant, a join refused without a pass, a stateless pass that survives reloads and re-homing, a waiting list and Let in / Decline for everyone inside, the creator's switch and Remove; "Share from the desktop app" as a companion of the person who clicked, one screen per person, and the call-share sound defaults; static rooms with cameras too. Designed on a canvas, owner decisions taken |
| [`101`](101-lobby-devices.md) | R98 — Your microphone and camera in the lobby: toggles and device pickers on the call lobby's and start card's preview, a local-only picture and level, restore-on-arrival only where the browser already allows it, and a one-shot word that turns them on in the call at Join; the picked microphone is every room's (`gawk:mic-device`). Revises docs/95 CL9 |
| [`102`](102-obs-in-rooms.md) | R99 — An OBS stream in a room: Share from OBS in a call and "…or from OBS" in other rooms, the room view re-attaching the OBS key's broadcast on every go-live, and the OBS page's Show it in a room (Join, Create a new room) |
| [`103`](103-report-and-block.md) | R100 — Report, block and contact in the apps, for App Review guideline 1.2: Report a stream or a person over the session already open (a room command, or a message on `/subscribe`), queued on the relay and pulled by `gawk-admin` into incidents that page and re-page; Block kept on the device, hiding a person's stream, camera, voice and nickname; a compiled-in contact; community rules agreed before the first watch or broadcast in the native apps; a relay notice bit and terms URL in `RelayIdentity`. Designed with the owner, not started |
| [`104`](104-privacy-policy.md) | R101 — A privacy policy: one policy for every client at `#/privacy`, written from data handling checked in the code, overridden like the terms; the relay names its operator's policy in `RelayIdentity`, after R100's terms URL; links in every app's Settings and diagnostics setting; App Store labels and `PrivacyInfo.xcprivacy` from one table; terms §7 points at it |
| [`105`](105-part-of-a-screen.md) | R102 — Share part of a screen: a drawn area cropped before scaling and encoding, on the web and the desktop broadcasters; held, never the whole screen, while the area is edited or stops being valid; the frame drawn outside the area; what each platform's capture and encoder path can crop |
| [`106`](106-broadcasts-by-room.md) | R103 — Broadcasts by room: the portal's Broadcasts page grouped by room with the people in each, joined server-side from the relay scan with the `Room` CRs as fallback; a "Just now" line from stored events with a feed-health check that works on either replica; Rooms refreshes itself; the bus-fed live view of docs/51 D7 deleted |

## Testing, telemetry, operations

| Doc | Milestone |
|---|---|
| [`25`](25-e2e-testing-in-ci.md) | R20 — Real-browser E2E in CI, both tiers |
| [`33`](33-telemetry-and-diagnostics.md) | R28 — Advanced diagnostics & telemetry |
| [`36`](36-telemetry-ui-history.md) | R31 — Telemetry UI v2: a diagnosis SPA |
| [`78`](78-pop-telemetry.md) | R77 — PoP telemetry: home mints a PoP's tokens over its link (the key never leaves the fleet), an issuer key inside the token's nonce, the PoP's relay-side view through home, and joins that keep PoP and home apart |
| [`77`](77-broadcaster-memory.md) | R76 — Broadcaster memory, measured: the task manager's footprint, the Rust heap, GPU memory and per-component gauges in telemetry; a 100 MB budget while live; a minute memory event that outlives the byte budget; `memory-over-budget` and `memory-growth` |
| [`41`](41-local-dev-stack.md) | R38 — Local dev stack: `docker compose up`, two certificate lanes |
| [`42`](42-admin-moderation-portal.md) | R39 — Admin portal for moderation: fleet-wide kill, durable bans, `gawk-admin` |
| [`43`](43-coverage-reporting.md) | R41 — Test coverage measurement, per-component floors and badges |
| [`49`](49-admin-openapi.md) | R48 — OpenAPI contract for the `gawk-admin` API: served, drift-checked, with an embedded Redoc page and an in-browser Console (OA5) |
| [`50`](50-rooms-read-api.md) | R49 — Rooms read API and room activity events: the `rooms-reader` role, `/internal/admin/rooms`, opt-in webhooks |
| [`51`](51-relay-event-bus.md) | R50 (shipped) — Relay event bus over NATS JetStream: lifecycle, participant, attachment and viewer events, consumed by `gawk-admin`; nothing polls |
| [`52`](52-event-contract.md) | R51 (shipped, revised 2026-09-22) — Event contract: CloudEvents envelope, one JSON Schema per event type, AsyncAPI catalogue, Standard Webhooks delivery; the lifecycle rules for every event on the bus and in webhooks, and D9's cleartext identities |
| [`55`](55-telemetry-oidc.md) | R53 — OIDC for the telemetry read surface: the portal's auth boundary on the dashboard, read API and MCP; one shared `gawk-server/oidcauth` verifier for relay, portal and telemetry, and the first shared TypeScript package (`common-ts/oidc-session`) with per-consumer lock files |
| [`56`](56-admin-mcp.md) | R54 — MCP server for the `gawk-admin` API: Claude Code acts as the signed-in operator via the MCP OAuth flow against the deployment's IdP; tools generated from the OpenAPI contract, mutations on by default (`-mcp-mutations=false` for read-only) |
| [`61`](61-usage-and-capacity-metrics.md) | R59 — Usage and capacity metrics: new vs resumed broadcasts, viewer joins, durations, client mix, caps as metrics, `gawk-admin` metrics; replaces R9 M8 |
| [`62`](62-rooms-manager-role.md) | R60 — The `rooms-manager` role: static room create and delete for a bot's service identity, deleting only the rooms it created |
| [`63`](63-linux-deb-package.md) | R61 — A `.deb` for the Linux broadcaster: the launcher entry and icon installed system-wide, `Depends` from `dpkg-shlibdeps` plus what the app `dlopen()`s, install-tested in fresh containers |

## Conventions

- A new milestone gets the next number; the file name is
  `NN-short-slug.md`.
- Every doc defines **explicit acceptance criteria** — a per-chunk criteria
  table or a goal → verified-by table. A doc that lists proposed changes
  without them is how the R2 review's critical finding got missed.
- Chunk prefixes: every single letter A–Z is claimed, so new milestones use
  two-letter prefixes (`DV1`, `MF1`, `TM1`, `CG1`, `UX1`).
- Decisions get revised in place with a dated note, not silently rewritten —
  see [`38`](38-windows-native-broadcaster.md) D12 for the shape of one.
