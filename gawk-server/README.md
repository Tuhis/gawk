# gawk-server

[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-server.json)](../docs/43-coverage-reporting.md)

The Go WebTransport relay for gawk. Publishers (a broadcaster's browser or
a native broadcaster) send encoded video as QUIC datagrams; the relay fans
each broadcast out to its subscribers, caching the latest keyframe and
decoder config to prime late joiners. It runs standalone or, in cluster
mode, as a self-federating fleet of pods that spreads one hot broadcast's
audience across nodes.

Design, wire format and task breakdown:
[`../docs/implementation-tasks.md`](../docs/implementation-tasks.md);
cluster mode: [`../docs/22-relay-scale-out.md`](../docs/22-relay-scale-out.md).

```mermaid
flowchart LR
    P["Publisher"] -- "CONNECT /publish" --> H["hub<br/>(keyframe + config cache)"]
    H --> S1["Subscriber"]
    H --> S2["Subscriber"]
    H -- "CONNECT /internal/subscribe<br/>(cluster mode, PSK-gated)" --> E["edge pod"]
    E --> S3["Subscriber"]
```

## Routes

| Route | Purpose |
|---|---|
| `CONNECT /publish` | Start a broadcast; the relay mints a new broadcast ID |
| `CONNECT /publish/{id}` | Reclaim an existing ID. A token-bearing reclaim supersedes an active publisher session ("newest publisher wins") |
| `CONNECT /subscribe/{id}` | Watch a broadcast; when full, upgraded and closed with 4018 (broadcast full) or 4019 (relay full); primed with cached decoder config + last keyframe. `?delivery=reliable` opts into resilient carrier-stream delivery; adding `&buffer=<ms>` upgrades to the DVR ring (clamped to `-dvr-window`) |
| `CONNECT /internal/subscribe/{id}` | Cluster-mode edge pull — one pod dialing another's origin hub. PSK-gated, never exposed publicly |
| `CONNECT /echo` | Connectivity diagnostic (see `gawk-echo` below) |
| `GET /healthz` | Liveness |
| `GET /statusz` | JSON stats: subscribers, frames/datagrams relayed, drops, cached keyframe, per-subscriber detail. On this public port the document is up to one second old; the `-metrics-addr` mirror is always current |
| `CONNECT /internal/voice/{code}` | R79 room voice: gawk-mumble-bridge's session link to the room's home ([`../docs/80`](../docs/80-mumble-bridge.md) §11.3). Registered only with `-rooms` and the voice knobs set; PSK-gated, never exposed publicly |
| `CONNECT /publish?camera=<ticket>`, `/subscribe/{id}?camera=<ticket>` | R89 cameras in a room ([`../docs/93`](../docs/93-room-cameras.md) §5.2): a participant's camera is published with a ticket from its room instead of `-publish-secret`, and watched only with a view ticket of that room; every refusal is a `403` before the upgrade. Only with `-room-cameras`; without it the parameter means nothing |
| `POST /internal/roomcamera/{code}`, `POST /internal/camera` | R89: pod-to-pod camera calls in cluster mode (consume a publish ticket's nonce on the room's home; confirm or end a camera on the pod that holds it). Registered only with `-room-cameras`; PSK-gated, never exposed publicly |
| `CONNECT /pop/link`, `/pop/addr`, `/pop/publish/{id}`, `/pop/subscribe/{id}` | PoP relays' link and legs ([`../docs/76`](../docs/76-pop-relays.md) §9). Registered only with `-pops`; credential-gated |

A separate plain-TCP **ops endpoint** serves `GET /metrics` (Prometheus),
`/healthz`, `/readyz` and a mirror of `/statusz` on `-metrics-addr` (default `:2112`)
— the main server is HTTP/3-over-UDP only, which Prometheus and plain curl
can't reach. Never expose this port publicly; the Helm chart exposes it via
a ClusterIP Service + optional ServiceMonitor only. Details:
[`../docs/13-observability.md`](../docs/13-observability.md).

Two credential-gated surfaces ride the same listener and do not exist at all
(404) until their credential is set: the read-only moderation API,
`/internal/admin/*`, for `gawk-admin` (`-admin-api-token` or an admin OIDC
issuer; [`../docs/42`](../docs/42-admin-moderation-portal.md) §4.5), and
R40's `GET /internal/screening/broadcasts/{id}/keyframe` for `gawk-sampler`
(`-screening-token`, a different token by rule;
[`../docs/71`](../docs/71-content-flagging.md) §9.2). Its response says
`X-Gawk-Kind: camera` for a room camera (R89) and has no such header for a
stream. `-screening-notice`
tells every broadcaster the server screens streams. Both are described in
[`docs/flags.md`](docs/flags.md).

## Build & test

```sh
go build ./...
go vet ./...
"$(go -C ../tools/staticcheck tool -n staticcheck)" ./...   # staticcheck, as CI runs it
go test -race ./...
```

## Run

```sh
# Local dev, throwaway (ephemeral in-memory cert; hashes for Chrome are
# logged at startup, and are different on every start):
go run ./cmd/gawk-server -dev-cert

# Local dev, persisted — generate the pair into these paths if absent, load
# them if not. The hash survives restarts, so a join link keeps working:
go run ./cmd/gawk-server -dev-cert -cert-file ../certs/cert.pem -key-file ../certs/key.pem

# Production (cert-manager-provisioned files, reloaded automatically on renewal):
go run ./cmd/gawk-server -cert-file /tls/tls.crt -key-file /tls/tls.key
```

The middle form is what the dev stack runs and what relay work on the host
should use — it presents the same pair the containerised relay does, so the
browser side needs no reconfiguration when you switch between the two. Full
truth table: [`../docs/41`](../docs/41-local-dev-stack.md) §4.2.1.

Verify connectivity from the CLI (`-cert-hash` is logged by the server at
startup; a real CA-issued cert needs no `-cert-hash`):

```sh
go run ./cmd/gawk-echo -cert-hash <cert_hash_hex>
go run ./cmd/gawk-echo -url https://api.gawk.example:4433/echo -origin https://gawk.example
```

(The `-origin` flag matters when the relay runs with `-allowed-origins`.)

## Configuration

Every flag has a `GAWK_*` environment fallback (flag > env > default). The
ones a first install actually touches:

| Flag | Default | Why you'd set it |
|---|---|---|
| `-addr` | `:4433` | Listen address (UDP) |
| `-cert-file` / `-key-file` | (empty) | TLS cert + key; or `-dev-cert` for local dev |
| `-allowed-origins` | allow all | Set to your frontend's origin in any real deployment |
| `-publish-secret` | (empty) | Require a secret to publish |
| `-max-subscribers` / `-max-broadcasts` / `-max-total-subscribers` | 15 / 5 / 50 | Capacity limits |
| `-keepalive-period` | `10s` | Keeps idle viewers connected while the broadcaster is away — this, not `-max-idle-timeout`, is the knob |
| `-broadcast-grace` / `-publisher-stall-timeout` | `5m` / `90s` | How long an absent publisher keeps its ID; how long a connected one may send no datagram at all before it reads as away (`0` disables). `-publisher-stall-ends` (default off) additionally ends a broadcast stalled for the grace |
| `-metrics-addr` | `:2112` | Ops endpoint; the literal value `off` disables |
| `-cluster-mode` | `false` | Multi-pod federation; requires `-internal-psk` and `-internal-server-name` |
| `-eventbus-url` | (empty) | Publish lifecycle events to a NATS JetStream (R50). Off by default; the media path never waits for it |

The full table — including DVR, forward parity, telemetry and cluster
keys — with notes on the non-obvious ones:
**[`docs/flags.md`](docs/flags.md)**.

On SIGINT/SIGTERM the server drains before exiting: every open session gets
close code 4002 (clients reconnect immediately), cluster mode releases this
pod's Leases, and the process exits within ~1.5 s.

`cmd/gawk-loadgen` is the synthetic-viewer load tool: N subscribe sessions
against one broadcast, reporting frames/s, keyframes, frameID gaps and
aggregate bitrate:

```sh
go run ./cmd/gawk-loadgen -url https://api.gawk.example:4433 -id K7XQ2M -viewers 200 -duration 60s
```

`cmd/gawk-pubsim` is the synthetic publisher: it loops a committed H.264
and Opus fixture through the real publisher engine (`publisher`, fed by `internal/pubsim`), so the
dev stack's `sim` and `rooms` profiles, the `e2e` and `e2e-cluster` CI tiers
and the iOS viewer tests need no GPU. It prints the minted code as
`GAWK_PUBSIM_ID=<code>` on stdout, and its package comment lists the rest.
It dials with Origin `gawk-broadcast://native`. The engine is what remains
of the Go Linux broadcaster, removed in R56 LX9 (`docs/58` D15).
`-fixture magenta` publishes the R40 screening clip — 45 s of solid magenta,
then 45 s of solid grey, looped — which the screening test model flags and
then clears (see [`internal/pubsim/fixture/README.md`](internal/pubsim/fixture/README.md)).

```sh
CGO_ENABLED=0 go run ./cmd/gawk-pubsim -url https://127.0.0.1:4433 -insecure -duration 60s
```

### Demo streams

`-file` loops a clip of your own, so a demo stream needs no capturing machine:
the clip is encoded once and only re-sent. Every release publishes the tool as
`ghcr.io/tuhis/gawk-pubsim`. Run it beside the relay and the constant
publisher-to-relay traffic stays on the local network; the uplink carries only
what viewers watch.

The clip is H.264 in MPEG-TS, without B-frames, starting on a keyframe. Its
own frame rate is used. Sound is optional: 20 ms packets of stereo Opus,
looped in step with the picture. The whole clip is held in memory. A keyframe
every half second matches the real broadcasters:

```sh
ffmpeg -i recording.mp4 -t 60 -vf "scale=-2:720,fps=30" \
  -c:v libx264 -preset slow -profile:v high -pix_fmt yuv420p \
  -b:v 2500k -maxrate 3000k -bufsize 1500k \
  -bf 0 -g 15 -keyint_min 15 -sc_threshold 0 \
  -x264-params repeat-headers=1 \
  -c:a libopus -b:a 128k -ar 48000 -ac 2 -frame_duration 20 -f mpegts clip.ts

docker run --rm -v "$PWD/clip.ts:/clip.ts:ro" ghcr.io/tuhis/gawk-pubsim \
  -url https://api.gawk.example:4433 -file /clip.ts -room demo -nick "Demo 1"
```

A static room that takes an attach secret reads it from
`GAWK_ROOM_ATTACH_SECRET`; without one, anyone in the room can add a stream.

## gawk-relay

`cmd/gawk-relay` is the PoP relay a host runs on a LAN
([`../docs/76`](../docs/76-pop-relays.md)): the same relay body as
`gawk-server` (`internal/serve`), LAN-shaped defaults, a loopback console on
`127.0.0.1:4480` and the web app embedded. It starts with no flags.

```sh
./cmd/gawk-relay/webapp/stage.sh          # build gawk-app and stage it for the embed
CGO_ENABLED=0 go build ./cmd/gawk-relay
./gawk-relay                              # console: http://127.0.0.1:4480
```

Without `stage.sh` the binary embeds a placeholder page instead of the app;
release builds run the webapp package's test with `GAWK_RELAY_REQUIRE_APP=1`,
which fails on the placeholder. The image builds
from the repo root:

```sh
docker build -f gawk-server/deploy/Dockerfile.relay -t gawk-relay:dev .    # from the repo root
docker run -d --network host -v gawk-relay:/data gawk-relay:dev
```

Use host networking (LAN detection would otherwise find the bridge address,
and the console is loopback-only) and keep `/data`, or each restart mints
new keys and certificate hashes. Its own flags:
[`docs/flags.md`](docs/flags.md#gawk-relay).

## Docker

```sh
docker build -f deploy/Dockerfile -t gawk-server:dev .
docker run --rm -d --name gawk -p 4433:4433/udp gawk-server:dev -dev-cert
docker logs gawk 2>&1 | grep cert_hash_hex   # → hash for gawk-echo / the app
```

Distroless static, non-root, ~16 MB. `gawk-echo` is included in the image:
the server is HTTP/3-only, so the Helm chart's k8s probes exec it against
localhost, and it doubles as an in-container diagnostic. There is no shell
in the image — anything exec'd must be a binary path in exec-form.

## Deploy (Helm)

The chart lives in `deploy/charts/gawk-server/` and is published to
`oci://ghcr.io/tuhis/charts/gawk-server`, versioned in lockstep with the
image (chart `version` == `appVersion` == image tag).

```sh
helm upgrade --install gawk-server oci://ghcr.io/tuhis/charts/gawk-server \
  --version <X.Y.Z> -n gawk -f my-values.yaml
```

Values that must be set per install: `certificate.dnsNames` and
`config.allowedOrigins` (the frontend's origin) — see the comments in
[`deploy/charts/gawk-server/values.yaml`](deploy/charts/gawk-server/values.yaml).
(`imagePullSecrets` is only needed if you mirror the images to a private
registry; the published ones are public.)
Full runbook: [`../docs/05-resilience-deploy.md`](../docs/05-resilience-deploy.md).

`replicas` defaults to `1`; the chart refuses `replicas > 1` unless
`config.clusterMode: true` — without it the hub is an in-memory single-pod
pub/sub and overlapping pods would split the publisher from its
subscribers. The Deployment strategy is `RollingUpdate` (`maxSurge: 1`,
`maxUnavailable: 0`): pods drain one at a time with a Ready replacement
already up before the old one exits, even at `replicas: 1`.
