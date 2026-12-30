# gawk

[![CI](https://github.com/Tuhis/gawk/actions/workflows/ci.yml/badge.svg)](https://github.com/Tuhis/gawk/actions/workflows/ci.yml)
[![Desktop broadcaster CI](https://github.com/Tuhis/gawk/actions/workflows/broadcast-desktop.yml/badge.svg)](https://github.com/Tuhis/gawk/actions/workflows/broadcast-desktop.yml)
[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Ftotal.json)](docs/43-coverage-reporting.md)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[![Relay](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-server*&label=relay)](https://github.com/Tuhis/gawk/releases)
[![App](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-app*&label=app)](https://github.com/Tuhis/gawk/releases)
[![Desktop broadcaster](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-broadcast-desktop*&label=broadcast-desktop)](https://github.com/Tuhis/gawk/releases)
[![Telemetry](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-telemetry*&label=telemetry)](https://github.com/Tuhis/gawk/releases)
[![Admin](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-admin*&label=admin)](https://github.com/Tuhis/gawk/releases)
[![Sampler](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-sampler*&label=sampler)](https://github.com/Tuhis/gawk/releases)
[![Mumble bridge](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-mumble-bridge*&label=mumble-bridge)](https://github.com/Tuhis/gawk/releases)
[![WHIP gateway](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-whip-gateway*&label=whip-gateway)](https://github.com/Tuhis/gawk/releases)
[![mmproxy](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-mmproxy*&label=mmproxy)](https://github.com/Tuhis/gawk/releases)
[![iOS](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-ios*&label=ios)](https://github.com/Tuhis/gawk/releases)
[![Android](https://img.shields.io/github/v/release/Tuhis/gawk?filter=gawk-android*&label=android)](https://github.com/Tuhis/gawk/releases)

Self-hosted, low-latency live game streaming for the browser. A broadcaster
shares their screen; viewers join with a 6-character code and watch at
**sub-500 ms glass-to-glass latency** (≈50 ms measured on a hardware
encode/decode path) — no accounts, no plugins, no native app required.

![gawk demo — a broadcaster sharing a screen next to a viewer tab playing it, a millisecond stopwatch visible on both, the delta between them showing the glass-to-glass latency](docs/assets/demo.gif)

**[gawk.ioio.fi](https://gawk.ioio.fi)** runs this exact stack. This
repository is everything needed to run your own: two Helm charts, two
images, and a **[self-hosting guide](docs/self-hosting.md)**.

## Features

- **Sub-500 ms latency** — WebTransport datagrams + WebCodecs, tuned to
  favor dropped frames over stalled playback
- **Join by code** — no accounts, no installs for broadcasters or viewers
- **Scales horizontally** — a self-federating relay fleet carries hundreds
  of broadcasts and ~1,000 viewers on a single hot broadcast
- **Native broadcasters** for Linux, Windows, macOS, iOS and Android with true hardware
  encode (the browser cannot hardware-encode on Linux — [why](docs/19-linux-native-broadcaster.md))
- **System and per-application audio**, Opus, synchronized off a shared clock
- **Rooms** — several streams watched side by side, with optional voice
  through your own Mumble server and optional cameras
- **Calls** — an optional room of cameras and voice, started with no stream
- **OBS ingest** — an optional WHIP gateway ([setup](docs/obs-setup.md))
- **Resilience** — reliable carrier streams (the default uplink of the
  native and Chromium broadcasters, and a viewer's choice), a relay-side DVR buffer, and
  forward parity for lossy viewer links
- **Optional telemetry** — per-session diagnostics with a dashboard and an
  MCP surface, off by default
- **Self-hosting first** — Helm charts + GHCR images, single node to
  multi-pod cluster

**Browser support:** Chromium-first. Firefox works through documented
fallbacks. Safari (macOS, and every browser on iOS, which is WebKit
underneath) joins as a viewer, and desktop Safari can broadcast video
(its screen share carries no system audio); the iPhone fMP4 +
`ManagedMediaSource` playback path is
[docs/27](docs/27-ios-mse-fullscreen.md). The relay's
QUIC stack is the piece WebKit is pickiest about — a dependency bump broke
every WebKit viewer for six weeks in 2026 — so
[docs/gotchas.md](docs/gotchas.md) carries what a bump of that pair has to
re-verify.

## Quick links

| | |
|---|---|
| **Run it yourself** | [`docs/self-hosting.md`](docs/self-hosting.md) — DNS, TLS, single-node and cluster mode |
| **Local dev in 5 minutes** | [Quickstart](#quickstart-local-dev) below |
| **How it works** | [below](#architecture), then [`docs/`](docs/README.md) — one design doc per milestone |
| **What's built, what's next** | [`ROADMAP.md`](ROADMAP.md) |
| **Known bugs** | [`BUGS.md`](BUGS.md) |
| **Gotchas** | [`docs/gotchas.md`](docs/gotchas.md) |
| **Contributing** | [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`CODE-REVIEW.md`](CODE-REVIEW.md) |
| **Security** | [`SECURITY.md`](SECURITY.md) |

## Architecture

```mermaid
flowchart LR
    subgraph SRC["Broadcasters"]
        B1["Browser<br/>getDisplayMedia + WebCodecs"]
        B2["gawk-broadcast-linux<br/>native Linux, GPU encode"]
        B3["gawk-broadcast.exe<br/>native Windows, GPU encode"]
        B4["gawk-broadcast.app<br/>native macOS, GPU encode"]
    end
    subgraph FLEET["Relay fleet (Go)"]
        LB["UDP load balancer"]
        R1["relay pod<br/>(origin for this broadcast)"]
        R2["relay pod (edge)"]
    end
    V["Viewers<br/>web browser, joined by 6-char code"]
    B1 -- "WebTransport<br/>QUIC datagrams" --> LB
    B2 --> LB
    B3 --> LB
    B4 --> LB
    LB --> R1
    R1 -- "edge pull" --> R2
    R1 --> V
    R2 --> V
```

Every relay pod serves any viewer: the load balancer lands a connection
wherever, and a pod that isn't the broadcast's origin pulls the stream
from the pod that is ("edge pull").

The pipeline: capture → WebCodecs `VideoEncoder` → chunk into ≤ 1200-byte
datagrams → relay fans out → reassemble → `VideoDecoder` → canvas.

A few design points:

- **Transport is QUIC datagrams, not streams.** A lost chunk means a
  dropped frame, never stalled playback. Keyframes ride reliable streams.
- **The relay is a byte forwarder** that caches the latest decoder config
  and keyframe, so late joiners get a picture immediately.
- **One frozen wire format, three implementations** — Go (the source of
  truth), TypeScript, and the Rust crate the native apps share — kept
  byte-compatible by shared golden test vectors.
- **Codec is negotiated, not fixed** — H.264 hardware realtime is the happy
  path, with VP9/VP8 fallbacks.
- **Why not WebRTC/SFU?** Deliberate choice: a lower-level, self-owned
  pipeline over a mature but heavier stack, partly as a real exploration of
  newer browser transport and codec APIs. The trade-offs are discussed in
  [`docs/README.md`](docs/README.md).

## Quickstart (local dev)

Prerequisites: Docker and a Chromium-based browser.

```sh
git clone https://github.com/Tuhis/gawk && cd gawk
docker compose up
```

Open `http://localhost:8080/#/broadcast`, click **Start a stream** and pick a
screen — you get a 6-character code. Open the join link in another tab, or in
a fresh incognito window, and it connects. No Chrome flags needed.

The moderation portal is part of the same `up`: open `http://localhost:8088`,
click sign in, and you land back authenticated — the stack runs a test-only
identity provider that approves everyone as `operator`. Kills and bans made
there enforce through the same Ban-CR pipe a real deployment uses (a minimal
dev control plane ships in the stack; `docs/41` has the details).

Under the hood, the relay generates a self-signed certificate into `certs/`
and keeps it across restarts, and the stack renders that certificate's hash
into the frontend's `/config.js`. Because the hash arrives through
configuration rather than the broadcaster page's `localStorage`, join links
survive restarts and work in incognito and fresh profiles.

The compose stack is for development and evaluation only; use
[Helm](#run-your-own) for a real deployment.

### Choosing a certificate

The two setup levels differ only in where the certificate comes from;
everything downstream of `certs/` is identical. `./dev/certs.sh` picks one and
writes the `.env` that goes with it.

| Level | Prerequisite | What it adds |
|---|---|---|
| **devcert** (default) | Docker | This machine, in **Chrome or Firefox**. Works offline, no prompts, no accounts. |
| **acme** | a domain you control | A publicly trusted certificate on your own name, so a **phone or a second laptop joins with nothing installed**. Also a useful rehearsal for the DNS-01 issuance that [`docs/self-hosting.md`](docs/self-hosting.md) requires. |

There is deliberately no "install a local CA" level. `mkcert` and friends
produce a certificate your *browser chrome* trusts, but no browser will open a
**WebTransport** session over a locally-installed root — the page would load
and the stream would not. The default level's `serverCertificateHashes` path is
what both engines accept locally ([`docs/41`](docs/41-local-dev-stack.md) §6).

The ACME level uses DNS-01. Worth knowing before you dismiss it: DNS-01
proves control of the name, not reachability of the host. The A records you
add point at `127.0.0.1`; nothing about your machine is exposed.

To reach the stack from another device on your LAN, run `./dev/certs.sh` and
give it your LAN address when it asks — it widens `BIND_ADDR` and puts the
address in the certificate. The relay's ops listener stays on `127.0.0.1`
either way.

### The inner loop

The stack doesn't replace your editor loop. For relay work, run the server
as a host binary against the same persisted certificate:

```sh
cd gawk-server
go run ./cmd/gawk-server -dev-cert -cert-file ../certs/cert.pem -key-file ../certs/key.pem
```

That is the same pair the containerised relay presents, so the browser side
needs no reconfiguration when you switch between the two. (On Linux, run
`./dev/certs.sh` once first: it records your uid so the generated pair belongs
to you rather than to root.)

Frontend work — Vite with HMR, against the same relay:

```sh
docker compose --profile app-dev up --scale app=0     # http://localhost:5173
```

There are five optional compose profiles:

| Profile | For |
|---|---|
| `sim` | a live broadcast without screen-sharing anything (the join code is the `GAWK_PUBSIM_ID=` line in the logs) |
| `rooms` | two synthetic broadcasters already in a room: open `http://localhost:8080/#/room/devroom` and add your own screen as a third POV from there |
| `telemetry` | the optional diagnostics service, same-origin ingest; needs `GAWK_TELEMETRY_KEY` set too |
| `app-dev` | Vite with HMR over a bind mount |
| `bus` | NATS with JetStream, so the relay's event bus and the portal's activity feed work end to end: `EVENTBUS_URL=nats://nats:4222 docker compose --profile bus up` |

The content-screening sampler has a lane of its own, an override file
rather than a profile: `docker compose -f docker-compose.yml -f
dev/compose.screening.yml up` brings up two samplers on a test model that
flags magenta, magenta synthetic broadcasts and a stand-in pager
([docs/41](docs/41-local-dev-stack.md) §4.5).

Rooms are on in the stack (they are off by default in a real deployment);
`devroom` is a static room defined in `dev/rooms/rooms.json`, and any live
broadcast can mint a dynamic one from its Room panel.

Prefer the `app-dev` profile over a bare `npm run dev` when the relay is in a
container: it is served the generated `/config.js`, and a hand-run Vite is
not — it would fall back to `https://localhost:4433`, which resolves to `::1`
where the published UDP port is IPv4-only.

Run the test suites:

```sh
cd gawk-server && go vet ./... && CGO_ENABLED=1 go test -race ./...
cd gawk-app    && npm test && npm run lint && npm run build
./dev/stack_test.sh && ./dev/certs_test.sh   # the dev stack's own gates
```

Browser E2E (a real headless-Chrome viewer decoding real relayed frames)
runs on every PR; see [`e2e/README.md`](e2e/README.md) to run it locally.
The full design of the stack is [`docs/41`](docs/41-local-dev-stack.md).

## Run your own

Two Helm charts, two images, published to GHCR on every release with chart
version, `appVersion` and image tag always in lockstep:

```sh
helm upgrade --install gawk-server oci://ghcr.io/tuhis/charts/gawk-server \
  --version <X.Y.Z> -n gawk -f relay-values.yaml
helm upgrade --install gawk-app oci://ghcr.io/tuhis/charts/gawk-app \
  --version <X.Y.Z> -n gawk -f app-values.yaml
```

Before running these, read **[`docs/self-hosting.md`](docs/self-hosting.md)**.
It covers the parts that decide whether the deployment actually works: DNS,
TLS (WebTransport is stricter about certificates than a normal HTTPS
service), pointing the frontend at your relay, single-node versus cluster
mode, verification, and upgrades.

## Components

| Path | What it is |
|---|---|
| [`gawk-server/`](gawk-server/) | The Go relay — WebTransport endpoint, pub/sub hub, cluster-mode federation. Image + Helm chart. |
| [`gawk-app/`](gawk-app/) | React SPA — landing/join, broadcaster, viewer. Image + Helm chart. |
| [`gawk-broadcast-desktop/`](gawk-broadcast-desktop/) | Native **Windows**, **macOS** and **Linux** broadcasters (Rust) — Windows.Graphics.Capture + Media Foundation as a single static EXE; ScreenCaptureKit + VideoToolbox as a notarized `.app`; the XDG portal + GStreamer + PipeWire as a tarball. |
| [`gawk-telemetry/`](gawk-telemetry/) | Optional per-session diagnostics — ingest, history, dashboard, MCP. Off by default. Image + Helm chart. |
| [`gawk-admin/`](gawk-admin/) | Optional moderation portal — fleet-wide kill, durable ID/IP bans, OIDC-gated operator SPA, signed webhooks. Off by default. Image + Helm chart. |
| [`gawk-sampler/`](gawk-sampler/) | Optional content screening — scores each live broadcast's keyframe for explicit content and raises content flags in the portal for a person to judge. Off by default; ships observing, not paging. Image + Helm chart. |
| [`gawk-mumble-bridge/`](gawk-mumble-bridge/) | Optional room voice through your own Mumble server — each participant is their own Mumble user, Opus passed through untouched. Off by default. Image + Helm chart. |
| [`gawk-whip-gateway/`](gawk-whip-gateway/) | Optional OBS ingest — OBS and other WHIP senders stream to it over WebRTC, and it republishes each stream to the relay ([setup](docs/obs-setup.md)). Off by default. Image + Helm chart. |
| [`gawk-mmproxy/`](gawk-mmproxy/) | Optional sidecar for your murmur's pod that lets murmur see each web voice user's own address, so a Mumble ban covers one person, not a bridge pod. Off by default. Image only. |
| [`gawk-rust-core/`](gawk-rust-core/) | The Rust crates the native apps share — wire format, broadcast engine, capture, encode, audio, the native viewer. |
| [`gawk-ios/`](gawk-ios/) | The iOS app (iOS 27+) — broadcaster and native viewer in one, SwiftUI over the shared Rust crates. |
| [`gawk-android/`](gawk-android/) | The Android app (Android 14+) — broadcaster and native viewer in one, Jetpack Compose over the shared Rust crates. Sideloaded APKs. |
| [`common-ts/`](common-ts/) | Shared TypeScript for the operator SPAs (the OIDC session flow). |
| [`site/`](site/) | The project landing page and docs map, published to GitHub Pages. |
| [`e2e/`](e2e/) | Browser E2E harness — headless Chrome decoding real relayed frames, plus a kind cluster tier. |
| [`docs/`](docs/README.md) | Numbered design docs, one per milestone — decisions, rejected alternatives, acceptance criteria. |
| [`tools/`](tools/) | Repo tooling — third-party licence notices, icon generation, coverage, release manifests. |

## Gotchas

The full list lives in **[`docs/gotchas.md`](docs/gotchas.md)**; every entry
there cost real debugging time. The ones most likely to catch you first:

- **`go test -race` needs `CGO_ENABLED=1`**; many environments default to `0`.
- **Browser hardware encode does not exist on Linux.** That is why the
  native broadcasters exist — don't go flag-hunting.
  ([`docs/19`](docs/19-linux-native-broadcaster.md))
- **Raising `-max-idle-timeout` alone is a no-op** — `-keepalive-period` is
  what keeps idle viewers connected.
- **Trust the actual `VideoFrame`, not `MediaStreamTrack.getSettings()`** —
  Chrome's metadata has been observed to disagree with the frames it
  delivers. ([`docs/01`](docs/01-loopback-test.md))
- **`npx tsc --noEmit` in `gawk-app` passes vacuously** — `npm run build` is
  the real typecheck.
- **WSL2: Chrome must run *inside* WSL2** — Windows Chrome cannot complete a
  QUIC handshake into WSL2 NAT. ([`docs/02`](docs/02-webtransport-hello.md))

## Design docs

Each milestone has a numbered design doc recording the decisions made, the
alternatives rejected and why, and acceptance criteria.
[**`docs/README.md`**](docs/README.md) is the index; start with
[`docs/03`](docs/03-single-client-e2e.md) (the end-to-end path),
[`docs/12`](docs/12-worker-and-reliable-keyframes.md) (reliable keyframes),
and [`docs/22`](docs/22-relay-scale-out.md) (how one broadcast's audience
spans pods).

## Contributing

Contributions are welcome under the DCO (a `git commit -s` sign-off, no
CLA) — see [`CONTRIBUTING.md`](CONTRIBUTING.md) and
[`CODE-REVIEW.md`](CODE-REVIEW.md). Security reports:
[`SECURITY.md`](SECURITY.md).

## License

**[Apache-2.0](LICENSE)** — copyright (c) 2026 Juho Kuusisto. Apache-2.0
rather than MIT because this is a codec and transport project, and
Apache-2.0 carries an explicit patent grant from every contributor.

Every component ships a generated `THIRD-PARTY-NOTICES.md` listing what is
actually linked into that artifact:
[relay](gawk-server/THIRD-PARTY-NOTICES.md) ·
[app](gawk-app/THIRD-PARTY-NOTICES.md) ·
[Linux broadcaster](gawk-broadcast-desktop/THIRD-PARTY-NOTICES-linux.md) ·
[Windows broadcaster](gawk-broadcast-desktop/THIRD-PARTY-NOTICES.md) ·
[macOS broadcaster](gawk-broadcast-desktop/THIRD-PARTY-NOTICES-macos.md) ·
[telemetry](gawk-telemetry/THIRD-PARTY-NOTICES.md) ·
[telemetry UI](gawk-telemetry/ui/THIRD-PARTY-NOTICES.md) ·
[admin](gawk-admin/THIRD-PARTY-NOTICES.md) ·
[admin UI](gawk-admin/ui/THIRD-PARTY-NOTICES.md) ·
[sampler](gawk-sampler/THIRD-PARTY-NOTICES.md) ·
[Mumble bridge](gawk-mumble-bridge/THIRD-PARTY-NOTICES.md) ·
[WHIP gateway](gawk-whip-gateway/THIRD-PARTY-NOTICES.md) ·
[mmproxy](gawk-mmproxy/THIRD-PARTY-NOTICES.md) ·
[iOS](gawk-ios/THIRD-PARTY-NOTICES.md) ·
[Android](gawk-android/THIRD-PARTY-NOTICES.md).
Regenerate with `python3 tools/licenses/gen-notices.py`; CI gates every
dependency against a permissive allowlist. The one non-standard entry: the
desktop broadcasters' GUI (Windows, macOS and Linux, one shared Slint UI) uses
**Slint** under its Royalty-free Desktop License v2.0, whose attribution
requirement this badge satisfies:

<a href="https://slint.dev">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/MadeWithSlint-logo-dark.svg">
    <img alt="Made with Slint" width="106" src="docs/assets/MadeWithSlint-logo-light.svg">
  </picture>
</a>
