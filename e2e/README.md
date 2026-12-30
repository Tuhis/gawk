# gawk E2E harness (R20, docs/25)

A real Chromium viewer decoding real relayed frames, as a CI gate. Tier 1
(every PR) runs the relay + `gawk-pubsim` + the production viewer on one
machine; tier 2 (release-please PRs + `workflow_dispatch`) does the same
against a 2-replica cluster-mode relay on kind; the Z5 browser-broadcaster
mode replaces pubsim with a second Chromium publishing from the production
broadcaster surface. Assertions are **flow-shaped**
(frames arrive/decode/render, drops bounded, zero loopback ingress loss) —
never fps ceilings or latency numbers; see docs/25 Decision 6.

This directory is top-level because the harness spans multiple components;
`gawk-app` deliberately grows no E2E deps.

## Tier 1 locally

```sh
# once: binaries + built app
mkdir -p e2e/bin
(cd gawk-server && go build -o ../e2e/bin/gawk-server ./cmd/gawk-server)
(cd gawk-server && CGO_ENABLED=0 go build -o ../e2e/bin/gawk-pubsim ./cmd/gawk-pubsim)
(cd gawk-telemetry && CGO_ENABLED=0 go build -o ../e2e/bin/gawk-telemetry ./cmd/gawk-telemetry)  # --telemetry only
(cd gawk-app && npm ci && npm run build)
(cd e2e && npm ci)

# the run
cd e2e && node run.mjs
```

## The telemetry pass (R28, docs/33)

```sh
cd e2e && node run.mjs --telemetry
```

Every other R28 test runs against fakes, in-memory sinks or handler-level
calls. This is the only thing that proves the pipe EXISTS end to end: the relay
starts with a fleet telemetry key and mints a real `TelemetryHello` (0x0D) onto
a real uni stream; the production viewer parses it and POSTs a real batch
cross-origin (preflight included); and a real `gawk-telemetry` verifies the
token, stores the session, and answers `diagnose()` about it.

The assertion that matters is **the join**: the `sessionId` in the relay's
`/statusz` `subscriberDetails` is the same one in the stored session. Before
TM1 those were two datasets with no shared key, which is the gap R28 exists to
close — so it is the one claim worth proving against real processes.

It also checks what only real data can: that a clean loopback stream is
diagnosed **healthy** (the boring case must not invent problems), that the
stored `browser` is a coarse class and never a raw UA, that `relayCoverage` is
not `"none"` when the relay was scraped, and that the live projection and
dashboard serve.

Its first run found five defects the unit suite structurally could not:

| Defect | Why unit tests missed it |
|---|---|
| A method-scoped mux route (`"POST /v1/ingest"`) 404'd the CORS preflight, so the handler's OPTIONS branch was unreachable dead code and the browser blocked every POST | Handler tests call `ServeHTTP` directly, bypassing the mux |
| A late batch re-created a finalized session, writing a **second** permanent rollup row (one viewer → three rows) | Needed a real client flushing on its own schedule against a real idle sweep |
| `relayCoverage` was hardcoded `"none"` — the TM4 join was never wired into the row | No test joined a real scrape against a real session |
| `diagnose()` called a clean 30 fps stream "decoder choking" — it compared median received against **p05** decoded, so any warmup ramp looked like starvation | Synthetic fixtures had no warmup |
| Legitimate `null`s (`avSkewMs` with no audio, `connection` — no browser ships `getStats()`) were counted as data-quality anomalies, tripping the "a client bug is likely" flag on a healthy session | Fixtures sent tidy objects, not a real `ViewerStats` |

**Default-off is asserted on every other pass**, not only here: the standard
viewer run records every request to a telemetry path and fails if there is
one. Without a fleet key the relay sends no hello, so a viewer must issue
literally zero — and the same filter counted 3 when telemetry was on, so the
guard is load-bearing rather than vacuous.

`-session-idle` must exceed the client's 10 s flush interval. A shorter one
finalizes a live session between its own flushes; that is how the duplicate
rows above were produced.

The runner spawns `gawk-server -dev-cert` (scraping `cert_hash_hex` from its
log), `gawk-pubsim` (scraping `GAWK_PUBSIM_ID=` from stdout), and
`vite preview`; seeds the viewer's persisted transport settings via
localStorage; opens `#/view/<id>` in headless Chrome; reads two
Copy-diagnostics JSON captures ~5 s apart through a stubbed
`clipboard.writeText`; screenshots the canvas (composited — never canvas
readback, the R16 finding stands); and checks the relay's `/statusz`.
Artifacts (child logs, diagnostics JSONs, screenshots, browser console) land
in `out/`.

No system Chrome? Point `GAWK_E2E_CHROME` at any Chromium ≥ ~140, e.g. a
playwright download (`npx playwright install chromium`). On a bare distro the
browser may also need `libnss3 libnspr4 libasound2t64` (extractable per-user
via `apt-get download` + `dpkg -x` + `LD_LIBRARY_PATH` if you can't install).

The tier-1 run then repeats the viewer scenario once in **R19 resilient mode**
(`gawk:resilient-mode` seeded before app boot, artifacts tagged
`resilient-<attempt>`), asserting that the viewer negotiates
`?delivery=reliable` and that its carrier reader keeps consuming rotating
carrier streams — the only automated exercise of the browser half of that
path. It reuses the running relay/publisher/preview, so it costs one browser
session. Loss is deliberately **not** injected here: behaviour under loss is
covered deterministically by `gawk-server/internal/transport/resilient_loss_test.go`
(a UDP forwarder dropping 15 % of the relay→viewer packets). See docs/25
finding 16 and docs/24 finding 10.

Then an **R25 audio pass** (docs/28 NA7, artifacts tagged `audio-<attempt>`).
It launches a *second* publisher — `gawk-pubsim -audio`, replaying the
committed Opus fixture through the real engine send path — and points one
viewer at it. A second publisher rather than a flag on the first, deliberately:
tier-1's standing assertion is that the **no-audio path stays intact**, and
that only means something while a video-only broadcast is still running beside
this one. (It is also why `assertRelaySide` takes an expected active-publisher
count instead of hardcoding 1.)

The assertions are flow-shaped like the rest: `audioState` active, the
advertised format (`opus` / 48000 / 2 ch) as the *viewer* parsed it, packets
arriving, and ≥ 80 % of them decoding. NA7 pre-registered a kill criterion for
the sink rows — if a browser exposes no `AudioWorklet` sink, `overflowDrops`
and `gapsSkipped` go unasserted and the harness **says so in its output**
rather than passing quietly (docs/25's no-silent-caps rule). In practice
headless Chrome does drive the sink, so they are asserted.

## Browser broadcaster (Z5)

```sh
cd e2e && node run.mjs --browser-broadcast
```

No pubsim: a second headless Chromium drives the production `#/broadcast`
surface. The capture picker is auto-granted by launching that browser with
`--auto-select-tab-capture-source-by-title=gawk-e2e-motion-source`, pointing
at an animated-canvas tab the harness opens first — **tab** capture, because
headless *screen* capture grants but delivers solid black frames (docs/25
finding 10). The harness scrapes the minted code from the LIVE topbar,
asserts the encode funnel from the broadcaster's own Copy-diagnostics JSON
(capture/encode/sent flowing, keyframes + streams growing, an `avc1.*`
codec), then runs the normal viewer scenario against that broadcast. The
worker offload path doesn't engage headlessly (no worker MSTP, no track
transfer — finding 12), so the broadcaster runs the main-thread pipeline;
the placement is recorded, not asserted.

Then R84's uplink-outage passes (docs/88 BR4): two more browser broadcasters,
each publishing through a forwarder that drops every uplink packet for
150 ms of each 1.5 s, one on *Lowest latency* and one on *Reliable* (seeded
through the Delivery setting's storage key), each watched by a *Smoother*
viewer. The *Lowest latency* pass is the control: its viewer must freeze.
On *Reliable* the broadcaster must run its carrier and shed nothing, and
its viewer must resync less often than the control's, and only where the
relay dropped a GOP's stale tail behind the next keyframe (docs/75 D2). The
relay's ingress-loss window finalizes ~34 s later, too late for a 12 s pass,
so it is not read.

## Rooms (R42)

```sh
cd e2e && node run.mjs --rooms
```

Its own mode, like `--telemetry`: the relay starts with `-rooms`, and two
`gawk-pubsim` publishers stand in for two broadcasters — the first with
`-room-new -nick alpha` (it prints `ROOM <CODE> <creatorTokenHex>` on stdout,
which the harness scrapes), the second with `-room <CODE> -nick bravo
-fixture large` (16:9 beside A's 4:3, for Fit). A headless viewer then opens
`#/room/<CODE>` with a seeded nickname and walks the modes:

| Step | Assertion (flow-shaped, docs/25 Decision 6) |
|---|---|
| Grid | two tiles, each tile's `data-frames` advancing across a ~5 s gap; every active broadcast on `/statusz` has ≥ 1 subscriber |
| Fit | each tile's box has its decoded frame's shape (`data-frame-w/h`, within 2 %), two different shapes seen; every primary session's `/statusz` `key` (stripe legs excluded) unchanged from Grid — the switch moved tiles, never re-dialed (docs/87) |
| Key `2` | tile 2 becomes `data-variant="focus"`, tile 1 `small`, within 3 s; the focused tile keeps advancing and the subscriber keys are still Grid's — focus is a gain change, never a re-dial (docs/44 §4.7) |
| Choose, bravo unticked (R86) | one tile; **one broadcast reads `subscribers: 0` on `/statusz` and the other ≥ 1** — a hidden stream is unsubscribed, not just not drawn (docs/90 D3) |
| None (the old Hide videos) | no tiles; **both broadcasts read `subscribers: 0` on `/statusz`** while the `rooms` row still counts the same participants (the browser's control session stayed) |
| Leave | the room's participant count drops by exactly one |

The subscriber count is the relay's own view, which is why it is the
load-bearing assertion: the unit suite proves the room view *opens no
media session* for a hidden stream or under None against a fake, this
proves the relay agrees.
Note the participant count is 3 while everyone is in (both pubsims hold
their room control session for the process lifetime), so the pass asserts
"unchanged by None, minus one on Leave" rather than a literal 1.

Skips cleanly (prints `SKIP` and passes) when `gawk-pubsim -h` lists no
`-room-new` — rebuild it from `gawk-server/` first. Artifacts:
`room-grid.png`, `room-fit.png`, `room-focus.png`, `room-hidden.png`, `console-rooms.log`,
`pubsim-room-{a,b}.log`.

## Room cameras (R89)

```sh
(cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server ./cmd/gawk-camsim)
node e2e/cameras.mjs
```

Its own script and stack (relay on its own ports, `-rooms -room-cameras`, a
rooms file, a ban file and the admin API), with the browsers on Chromium's
fake camera and fake screen capture: `--use-fake-ui-for-media-stream`
answers the `getDisplayMedia` picker with a generated screen, so the
broadcaster needs no capture source tab. Two browsers, three participants
in the main room. About 20 seconds. CI runs it in `e2e`'s `rooms-pop` group.

| Step | Assertion |
|---|---|
| A room created with the checkbox unticked | no Camera button and no call bar, for its creator and a guest; the `rooms` row on `/statusz` has no `camerasOn`. The checkbox starts unchecked for the next room too |
| Camera on, camera off | the others' pages show the face live (`data-state="live"`, named by its accessible label); `/statusz` has one `kind: "camera"` broadcast with two subscribers. Off: the face goes and the broadcast is gone from `/statusz` (a camera has no grace). On a 900 px window the lifted call bar overlaps no face, no tile control and no toast, measured from the page |
| The owner leaves | their camera broadcast is gone from `/statusz`. The third participant's `/statusz` subscriber key on the room's stream is the same one from before any camera: a stream beside a camera never re-dials |
| A viewer that ignores its removal | `gawk-camsim`, a raw client: no view ticket is refused with 403; sessions opened with a ticket are closed with 4000 after it leaves the room and keeps them; its old ticket is refused. The camera stays on |
| An operator kill | a broadcast-ID ban (the raw ID read from the admin API) ends the camera; its owner's page says so; the first press of Camera dismisses the line and the second is refused by the relay ("You can’t turn on a camera in this room.") |
| A room removal | a static camera room is taken out of the rooms file: its camera is gone from `/statusz` |
| An IP ban | a ban covering the browsers ends a camera |

`e2e/cameras-assert.sh <namespace>` is the cluster tier's step (`e2e-cluster`,
after `moderation-assert.sh`). `node cameras.mjs --hold-camera` is its
publisher: a browser goes live against `GAWK_E2E_URL`, makes a room with
cameras, turns its camera on and holds it. `gawk-camsim` then spreads twelve
flows over the two pods, and the script reads each pod's `/statusz` to know
that the pod which is not the camera's origin served some of them as an
edge: no ticket is refused; after the viewer leaves and keeps its sessions,
all twelve are closed with 4000 and the Room CR carries the
`status.cameraDenied` entry that told the other pod; the old ticket is
refused; the camera is still on. "Removed" is the end of the viewer's control
session, the only way a participant ever goes as far as the relay is
concerned. An IP ban cannot stand in for it there: every client arrives from
one address through the kind port mapping.

## Ask to join (R97, docs/100 AJ9)

```sh
(cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server)
node e2e/ask-to-join.mjs
# pass 4 too: a relay built before R97
GAWK_E2E_OLD_SERVER_BIN=/path/to/gawk-server-pre-r97 node e2e/ask-to-join.mjs
```

Its own script and stack: a relay on its own ports (4843, ops 2822, preview
4203; the older relay 4844 / 2823) with `-rooms -room-cameras -room-calls`,
a rooms file and `-room-empty-grace 2s`, and the app with `askToJoin: true`
in `window.__GAWK_CONFIG__`. Two browsers, one context per person, so each
person has their own session storage. Every assertion on a page uses the
app's own words (`lobbyCopy.ts`, `roomCopy.ts`); every claim about who is
in the room is read from the `rooms` home row on `/statusz`
(`participants`, `knocks`, `askToJoin`). Each page counts its
`getUserMedia` calls, so "joined listening" is "never asked for a
microphone". About 60 seconds, 21 of them waiting out pass 5's open period.
CI runs it in `e2e`'s `rooms-pop` group, with the relay of the
`gawk-server/v0.47.1` tag (before R97) as the older relay.

| Pass | Assertion |
|---|---|
| Let in | a call started with "Ask before people join" ticked: the invite card says "People with the link ask to join…" and `/statusz` has `askToJoin`. The lobby shows the count only ("1 person is here", no name), the ask line, and Ask to join, disabled with an empty name. A knock is `knocks: 1`, not a participant; the inside sees "bob wants to join"; Let in puts bob in the call (Leave, `participants: 2`, his row in alice's People) with no `getUserMedia`. His reload rejoins on the pass without the lobby |
| Remove | the creator's row menu, Remove from call, Remove: bob sees "You were removed from the call", `/statusz` drops him and his row leaves People. His reload is the lobby of a call that asks, and his knock reaches the creator's prompt again |
| Decline | carol knocks, the creator declines: "You weren't let in", in no roster or queue. Run after Remove: every browser is 127.0.0.1, and a decline holds the address off the room for 30 s (D9) |
| An older relay | only with `GAWK_E2E_OLD_SERVER_BIN`: the box ticked, the invite card says "This server doesn't support Ask to join. Anyone with the link can join." |
| A static room | a rooms-file room with cameras, an attach secret and `askToJoin`: the secret (`?rt=a:…`) walks in without the lobby; a code-only browser knocks and is let in and holds a `p:` grant; both leave; after grace + the 15 s lease the relay advances the pass epoch and refuses the stored pass, the reload is the lobby, and the knock is `knocks: 1` again |

## Report and Block (R100, docs/103 RB9)

```sh
(cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server)
(cd gawk-server && CGO_ENABLED=0 go build -o ../e2e/bin/gawk-pubsim ./cmd/gawk-pubsim)
node e2e/reports.mjs
```

Its own script and stack: a relay with `-rooms -reports -admin-api-token`
on its own ports (4845, ops 2824, preview 4204), a second relay without
`-reports` (4846 / 2825), and a `gawk-pubsim -room-new` streamer on each.
Every word clicked is the app's own (`reportCopy.ts`). The witnesses are
the relay's: its report queue, read on `/internal/admin/reports` exactly as
`gawk-admin` pulls it, and the broadcast's primary subscriber sessions on
`/statusz` (stripe legs come and go on their own schedule, so the count is
of primaries; the pass also requires the whole `subscribers` figure to
fall). About 15 seconds. CI runs it in `e2e`'s `viewer` group.

| Pass | Assertion |
|---|---|
| Report a stream | alice, in the room with bob, right-clicks the streamer's tile, Report stream…, a category and a note, Send: "Thanks. The operator of … will review this.", with Block streamer and Done |
| Report a person | People, More for bob, Report…, Send: the thank-you, with Block bob |
| The queue | two records: the stream (its broadcast, owned by the streamer) and bob, each with alice's nickname and address, the room's code, and the epoch `/internal/admin/rooms` gives the room; categories and notes as chosen |
| Block a stream | bob's tile menu, Block stream…, Block: his tile goes, `/statusz` drops from two viewers to one, alice keeps hers, and bob stays in the room |
| The player | carol reports the broadcast from `#/view/<id>`'s More options: a third record, a stream with no room, participant or nickname (the standalone `Report` on the `/subscribe` session) |
| Reports off | on the relay without `-reports`, the tile, People and player menus offer Block and no Report |

The operator side (`gawk-admin`'s incidents, the webhook, Remove and ban)
is the compose lane's, `e2e/reports-assert.sh`, and the person on a
non-home pod is `e2e-cluster`'s, `e2e/reports-cluster-assert.sh`.

## Gated static room (R42 D8)

```sh
cd e2e && node run.mjs --rooms-gated
```

The room state that nothing else can prove. A static room is gated by an
attach secret; a participant who brings none is **admitted as a watcher** and
gets a `RoomState` with `ATTACH_OK` clear. The client deliberately sends no
`Attach` in that state, so there is no `CommandRejected` — nothing on the wire
to assert, which is exactly how it once failed silently (`docs/44` §11.1).

The relay here starts with `-rooms -rooms-file <written>`, the file source's
hand-written shape, whose room carries an inline `attachSecret`. The publisher
is the **browser** (the Z5 tab-capture broadcaster), because the state only
exists for a participant that brought a stream of its own.

| Step | Assertion |
|---|---|
| Join by code, no secret | the `rooms` row on `/statusz` lists our participant with `attachments: 0` — admitted, not refused — and the page shows "Your stream isn't in this room" with no tile on the stage |
| A wrong secret | the relay refuses it in the session there is (`PresentSecret`); the prompt says "That secret didn't work" and stays, over a room and a live broadcast that go on |
| The right secret | typed into the same prompt: `attachments: 1` on `/statusz`, the own tile appears, the gated copy is gone, and the page has dialed the room once in all |
| **Start streaming here**, a wrong secret | the button says the room needs its secret; a guest presses it and types a wrong one: the dialog says so and stays for another try, over the room; `/statusz` has no active broadcast and exactly the one participant |
| **Start streaming here**, the right secret | typed into the same dialog: Chromium's picker opens on that click; `attachments: 1` without leaving the room or dialing it again, and Stop streaming ends the broadcast with the participant still there |

The wrong-secret step once corrected an assumption the unit tests had happily
encoded: a secret refused at join reaches JS as `refused`, not `forbidden`,
because `WebTransportError` carries no HTTP status. That path is now only an
older relay's (unit tests cover it); a current one answers in the session.

Artifacts: `rooms-gated-card.png`, `rooms-gated-wrong-secret.png`,
`rooms-gated-attached.png`, `rooms-gated-start-*.png`,
`console-broadcaster-gated.log`, `console-gated-start.log`.

## Screening notice (R40)

```sh
cd e2e && node run.mjs --screening-notice
```

The relay starts with `-screening-notice`, and the Z5 tab-capture broadcaster
goes LIVE on it. The relay says so in a `RelayIdentity` on the publish
session itself (`docs/71` D13), so the line "This server automatically
screens streams for explicit content." must appear on the LIVE topbar, once,
with the server picker never opened — no `/echo` probe runs in this pass. The
`--browser-broadcast` pass is the control: its relay has no flag, and it
asserts the line is absent. Artifact: `console-broadcaster-screening.log`.

## PoP relays (R74)

Three standalone scripts, each owning its stack. All need
`bin/gawk-server`, `bin/gawk-pubsim` and `npm ci` here; the last two need
`bin/gawk-relay` too. `pop-pinned.mjs` and `pop-switch.mjs` serve a built
`gawk-app/dist`, while `pop-uplink-full.mjs` dials from a blank page and
needs `bin/gawk-devcert` instead.

```sh
cd e2e && node pop-pinned.mjs        # PP5: a pinned-hash link to a relay on a private address
cd e2e && node run.mjs --pop-switch  # PP14: runs pop-switch.mjs, a guest following home's offer to a PoP
cd e2e && node pop-uplink-full.mjs   # PP8: the fourth outside stream reads 4012
```

`pop-pinned.mjs` and `pop-switch.mjs` need a private, non-loopback IPv4 on
the host (`GAWK_E2E_LAN_IP` picks one); without it they fail, or log SKIP
with `--allow-skip`. `pop-switch.mjs` also needs UDP `:4433` free, because
that is the port an offer names. Both grant or deny Local Network Access
through CDP; what a person sees at the headful prompt is not their claim.
`pop-switch.mjs` leaves the browser's `chrome-net-log.json` in its output
directory (the netlog viewer linked from `chrome://net-export` opens it). A
switch whose first dial goes unanswered freezes for the app's 5 s dial
timeout, and the net-log shows what the browser sent and received for that
handshake.
Only `pop-pinned.mjs` runs in CI so far ([`docs/76`](../docs/76-pop-relays.md)
§11.1).

## Content flagging, end to end (R40)

```sh
docker compose -f docker-compose.yml -f dev/compose.screening.yml up -d --build --wait
./e2e/screening-assert.sh
```

Not a `run.mjs` pass: it runs against the compose stack's screening lane
(`dev/compose.screening.yml`, `docs/71` §9.7) — two samplers on the
generated test model, three magenta `gawk-pubsim` broadcasts and a webhook
receiver. The script checks, in order: the two shards split the fleet and
each sampler pod screens its own share; a sustained magenta signal pages; a
dismissal mutes; the grey phase clears a flag and the next magenta phase
pages again; a stopped sampler is reported as a missing shard and found
again; and in `observe` mode only the opt-in channel hears anything while
the stored samples replay to would-trips. About six minutes, most of it the
fixture's 45 s phases. The `dev-stack` CI job runs it on every change that
can break the stack.

## fMP4 muxer playback check (R22)

```sh
cd e2e && node run.mjs --muxer-check
```

Standalone and fast (~10 s): no relay, publisher or preview. Bundles the
production R22 muxer + MSE presenter with the committed H.264 fixture
(rolldown, `gawk-app/src/e2e/muxer-check-entry.ts`), loads the bundle into a
blank headless-Chrome page, and asserts the muxed bytes actually PLAY in a
`MediaSource` `<video>` — frames present via `requestVideoFrameCallback`,
`currentTime` advances, dimensions match the SPS (docs/27 Decision 10). This
is the CI proof the fMP4 is real media; the iPhone-native *presentation* stays
manual (docs/27 MF5). Runs first in the `e2e` job; artifacts in
`out-muxer-check/`. Prerequisites: `npm ci` in `gawk-app` (rolldown bundles
straight from source — no `npm run build` needed) and `npm ci` here.

## Tier 2 locally (kind)

Mirror the `e2e-cluster` job in `.github/workflows/ci.yml` — it is written to
be replayable line by line: build + `kind load` the image, `gawk-devcert` →
TLS secret, `helm install` with replicas=2 + clusterMode + NodePort 30443 +
throwaway fleet secrets + `SSL_CERT_FILE=/tls/tls.crt` (edge pods verify
their internal dials against the mounted self-signed cert — the edge dialer
never skips verification), then pubsim + `gawk-loadgen -viewers 12` +
`node run.mjs --external` + `./cluster-assert.sh gawk-e2e` +
`./moderation-assert.sh gawk-e2e <id> <admin-token>`.

The moderation step runs **last** on purpose: it kills the broadcast every
step before it depends on, and then bans the publisher's IP. It is also the
only place the harness observes *why* sessions ended — `gawk-loadgen
-expect-close-code 4006` reads the application close code off the session
itself (so 4000, a code-less transport death, and a session nothing closed all
fail differently), and `gawk-pubsim` prints `GAWK_PUBSIM_DIAL_STATUS=<n>` and
exits 3 when a dial is refused with an HTTP status, which is what makes
docs/42 D15's "451 so a native broadcaster can say *banned*" testable rather
than merely intended. Both are diagnostics: without the flag loadgen behaves
exactly as before, and pubsim's extra line only appears on a refused dial.

`./reports-cluster-assert.sh gawk-e2e <admin-token>` (R100, the chart's
`reports.enabled=true`) puts a static room's home on one pod and joins the
reported person and the reporter through the other, retrying a join until
the proxy's `/statusz` row counts it. It asserts that the report is in the
home pod's queue only, at the epoch the home's `/internal/admin/rooms`
gives the room, and that the relay's Remove route answers 404 on the proxy,
409 to a stale epoch and 204 to the room's, closing the proxied session
with 4021. It never bans: through the kind port mapping every client shares
one address.

## Env knobs

| Var | Default | Meaning |
|---|---|---|
| `GAWK_E2E_SERVER_BIN` / `GAWK_E2E_PUBSIM_BIN` | `e2e/bin/...` | tier-1 binaries |
| `GAWK_E2E_CHROME` | first system Chrome found | browser executable |
| `GAWK_E2E_APP_DIR` | `../gawk-app` | built app checkout |
| `GAWK_E2E_RELAY_PORT` / `GAWK_E2E_OPS_PORT` / `GAWK_E2E_PREVIEW_PORT` | 4433 / 2112 / 4173 | ports |
| `GAWK_E2E_URL` / `GAWK_E2E_CERT_HASH` / `GAWK_E2E_ID` / `GAWK_E2E_OPS` | — | `--external` inputs |
| `GAWK_E2E_OUT_DIR` | `out` | artifact directory (CI keeps the two tier-1 steps apart) |

## Flake policy

One in-harness retry of the browser scenario (relaunch the browser, never the
relay/publisher — docs/25 Decision 8), logged loudly as `RETRY:`. Recurring
attempt-1 failures are findings for docs/25, not noise to rerun away.

## Room voice (R79, docs/80 MV7)

```sh
mkdir -p e2e/bin
(cd gawk-server && go build -o ../e2e/bin/ ./cmd/gawk-server ./cmd/gawk-pubsim ./cmd/gawk-devcert)
(cd gawk-mumble-bridge && go build -o ../e2e/bin/ ./cmd/gawk-mumble-bridge ./cmd/gawk-mumblesim)
(cd gawk-mmproxy && CGO_ENABLED=0 go build -o ../e2e/bin/ ./cmd/gawk-mmproxy)
node e2e/voice.mjs
```

Every component real: the relay, two `gawk-mumble-bridge` pods behind
`udp-lb.mjs` (a UDP LoadBalancer stand-in with kube-proxy's per-flow pinning
and terminating endpoints), murmur 1.6 in docker, three Chromium participants
on the fake microphone and `gawk-mumblesim`, a native Mumble user that echoes
what it hears. Six passes: the voice roster before anyone is in voice, audio
both ways, a Mumble mute and kick, a bridge pod drain mid-call, a dynamic
room's temporary channel, and a gawk IP ban. CI runs it as `e2e-voice`.
R88 (docs/92) puts gawk-mmproxy beside murmur by default (`VOICE_PROXY=off`
dials murmur directly) and has `udp-lb.mjs` give each browser flow its own
loopback address, so murmur sees each browser at its own address; pass 9
kickbans one participant and checks the others stay in voice.

`e2e/voice-load.sh [N …]` is the one-pod load measurement (not a gate):
N real voice participants in one channel, three talking, with delivery, join
latency and CPU per N appended to `docs/assets/80/load/results.jsonl`.

`e2e/voice-panel.mjs` is MV6's: the voice panel against an in-page fake relay
and bridge, with screenshots at phone and desktop widths. CI runs it in
`e2e-voice`'s rnnoise leg. Its no-overflow check (`overflowAt` in
`voice-fake.mjs`) measures only once every finite animation has ended: the
pinned column slides in with a transform, and a measurement mid-slide puts
its head off the right edge.

## RNNoise in room voice (R80, docs/81 NS4)

```sh
node e2e/voice-rnnoise.mjs                       # Chromium; CI runs this in e2e-voice
node e2e/voice-rnnoise.mjs --corpus DIR          # + §1's keyboard-minute row
node e2e/voice-rnnoise.mjs --browsers firefox,webkit
```

The same in-page fake relay and bridge as `voice-panel.mjs`
(`voice-fake.mjs`), with Chromium's microphone played from a WAV the script
generates (keyboard, then speech over it): RNNoise on by default, a switch
to Browser and back that re-opens the microphone, each judged on the
frames sent, and screens with the Audio section open. `--corpus` takes the
directory `docs/assets/81/harness/fetch-corpus.sh` fills (downloaded at run
time, never committed) and plays NS0's minute of real keyboard. Firefox and
WebKit need their host libraries and a sound server; where those are
missing, run the script in `mcr.microsoft.com/playwright` with a PulseAudio
null sink, as `docs/assets/81/harness/run-all.sh` does.
