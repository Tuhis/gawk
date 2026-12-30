# Self-hosting gawk

Everything you need to run your own gawk. Two Helm charts, two container
images, one Kubernetes namespace. Budget an hour for a first install, most of
it waiting for DNS and certificates.

If you only want to try gawk locally, you do not need any of this — the
[Quickstart](../README.md#quickstart-local-dev) runs the relay and the app on
your laptop in about five minutes with a self-signed certificate.

**Contents**

1. [What you are deploying](#1-what-you-are-deploying)
2. [Prerequisites](#2-prerequisites)
3. [TLS and DNS — read this before installing](#3-tls-and-dns--read-this-before-installing)
4. [Install](#4-install)
5. [Verify](#5-verify)
6. [Single-node vs cluster mode](#6-single-node-vs-cluster-mode)
7. [Broadcasting](#7-broadcasting)
8. [Operating it](#8-operating-it)
9. [`gawk-admin` — the moderation portal](#9-gawk-admin--the-moderation-portal-r39)
10. [Rooms (R42)](#10-rooms-r42)
11. [Troubleshooting](#11-troubleshooting)
12. [The event bus (NATS)](#12-the-event-bus-nats--r50)
13. [Automatic content screening](#13-automatic-content-screening-r40)
14. [PoP relays](#14-pop-relays-r74)
15. [Room voice through Mumble](#15-room-voice-through-mumble-r79)
16. [OBS and other WHIP senders](#16-obs-and-other-whip-senders-r33)

---

## 1. What you are deploying

| Component | What it does | Exposed as |
|---|---|---|
| **`gawk-server`** (the relay) | Terminates WebTransport, fans each broadcast out to its viewers | **UDP LoadBalancer**, its own DNS name and certificate |
| **`gawk-app`** (the web app) | Static SPA: landing/join, broadcaster, viewer | Ordinary HTTPS Ingress |
| `gawk-telemetry` *(optional)* | Per-session diagnostics. **Off by default; skip it on a first install.** | Internal only, plus one same-origin ingest path |
| `gawk-admin` *(optional)* | The moderation portal: fleet-wide kill, durable ID/IP bans, signed webhooks. **Off by default; skip it on a first install.** | ClusterIP by default; an OIDC-gated Ingress is a deliberate opt-in ([§9](#9-gawk-admin--the-moderation-portal-r39)) |
| `gawk-mumble-bridge` *(optional)* | Room voice: lets room participants talk in a Mumble channel from the browser, one Mumble user each. **Off by default; needs your own Mumble server.** | Its own **UDP LoadBalancer** for browsers; the relay's links and its ops port are internal only ([§15](#15-room-voice-through-mumble-r79)) |
| `gawk-mmproxy` *(optional)* | Real web-user addresses for Mumble: a sidecar in **your murmur's pod** that lets murmur see, ban and autoban each browser instead of the bridge pod. **Off by default; image only, no chart.** | Nothing public: a ClusterIP Service only the bridge's pods may reach ([§15.6](#156-real-addresses-in-mumble-r88)) |
| `gawk-whip-gateway` *(optional)* | OBS ingest: OBS Studio and other WHIP senders stream to it over WebRTC, and it republishes each stream to the relay. **Off by default.** | Its WHIP endpoint behind an HTTPS Ingress, plus one **UDP+TCP LoadBalancer** per pod on a shared address for media; its peer and ops ports are internal only ([§16](#16-obs-and-other-whip-senders-r33)) |
| `gawk-sampler` *(optional)* | Automatic content screening: scores each live broadcast's keyframe for explicit content and raises content flags in `gawk-admin`. **Off by default; ships observing, not paging.** | Internal only; reads the relay's screening route and posts flags to `gawk-admin` ([§13](#13-automatic-content-screening-r40)) |

The native broadcasters (`gawk-broadcast-linux`, `gawk-broadcast-windows` and
`gawk-broadcast-macos`) are
**not** deployed — they are binaries a
broadcaster downloads and runs against your relay. Nothing here installs
them. The same goes for `gawk-relay`, the PoP relay a host runs on a LAN and
pairs with your fleet ([§14](#14-pop-relays-r74)); the fleet's side of it is
off by default.

Charts and images are published to GHCR on every release, with chart
`version` == `appVersion` == image tag always in lockstep:

```
oci://ghcr.io/tuhis/charts/gawk-server      ghcr.io/tuhis/gawk-server
oci://ghcr.io/tuhis/charts/gawk-app         ghcr.io/tuhis/gawk-app
```

## 2. Prerequisites

- **A Kubernetes cluster** you can create LoadBalancer Services in.
- **A load balancer that can expose UDP** — MetalLB, or a cloud LB with UDP
  support. This is not optional and it is the requirement most likely to be
  missing: the relay speaks QUIC, so a UDP path from the public internet to
  the pod is the whole game.
- **An Ingress controller** for the web app (the chart defaults to class
  `nginx-int`; change `ingress.className` to whatever yours is).
- **cert-manager**, with a ClusterIssuer that can issue publicly-trusted
  certificates — the chart defaults to `letsencrypt-production` and
  `letsencrypt-staging` is the right first target. See
  [§3](#3-tls-and-dns--read-this-before-installing) for why a self-signed
  certificate will not do.
- **Two DNS names** you control, both resolving to this cluster.
- **`helm` ≥ 3.8** (OCI registry support).
- **Bandwidth.** Fan-out is linear and unencoded by the relay: 15 viewers of
  one 12 Mbps broadcast is ~180 Mbps of egress. The reference deployment runs
  on a 1 Gbps symmetric uplink. The relay has caps for exactly this
  (`config.maxSubscribers`, `config.maxBandwidth`) — set them to match your
  link rather than discovering the limit during a stream.

The images and charts are public. Nothing here needs a registry login.

## 3. TLS and DNS — read this before installing

This is where self-hosted installs go wrong, because the relay is not a
normal HTTPS service.

**The relay cannot sit behind your Ingress controller.** nginx (and most
reverse proxies) cannot proxy WebTransport: it is HTTP/3 over QUIC over UDP,
and the relay terminates TLS itself. So the relay gets a **LoadBalancer
Service on UDP**, its own DNS name, and its own certificate mounted into the
pod. Only the web app goes through your Ingress.

**The certificate must be publicly trusted.** Browsers will not open a
WebTransport session to an untrusted certificate. There is exactly one
exception, `serverCertificateHashes`, and it is a development mechanism: the
certificate must be ECDSA, valid for **at most 14 days**, and every client
has to be handed its SHA-256 hash out of band. That is what `-dev-cert` and
the app's "Dev cert hash" settings field are for. Do not try to run a
deployment on it — you would be re-issuing and re-distributing a hash every
fortnight.

So: **cert-manager issues a real certificate** for the relay's name, the
chart mounts it at `/tls`, and the relay's reloader picks up renewals per
handshake — no pod restart, no downtime.

**Rehearse this part before you touch Kubernetes.** The local development
stack's ACME level does the same issuance on your own domain, by hand:
`./dev/certs.sh` → *Let's Encrypt on a domain you control* obtains a
DNS-01-validated wildcard, checks CAA before spending an attempt, waits for
the TXT record to reach your authoritative nameservers, and explains the rate
limits when you hit them. What you learn there — which zone the challenge
lands in, how long propagation takes, what a CAA record does to you — is
exactly what the ClusterIssuer will need. It costs nothing and touches no
cluster: the A records point at `127.0.0.1`, because DNS-01 proves control of
the *name*, not reachability of the host. See
[`docs/41`](41-local-dev-stack.md) §4.4 and the
[README quickstart](../README.md#quickstart-local-dev).

**Two names, both pointing at this cluster:**

| Name | Points at | Example |
|---|---|---|
| The app | your Ingress controller's address | `gawk.example.com` |
| The relay | the **UDP LoadBalancer's** external IP | `relay.example.com` |

They must be different names: the relay's IP is its own LoadBalancer, not the
Ingress. Pin the LoadBalancer address (`service.loadBalancerIP`, or your
LB's annotation) so the record stays valid across reinstalls.

**A note on the port.** The relay listens on UDP **4433** by default. Some
networks — corporate guest wifi especially — block outbound UDP to anything
but 443. If your viewers hit that, set the chart's `service.port: 443`; the
container keeps listening on 4433 and the Service maps it, so only the URL
your clients dial changes. Whatever you choose has to appear in the app's
`config.relayUrl`.

## 4. Install

### 4.1 Namespace

```sh
kubectl create namespace gawk
```

### 4.2 Relay values

`relay-values.yaml`:

```yaml
certificate:
  enabled: true
  issuerRef:
    name: letsencrypt-staging      # switch to production once it works
    kind: ClusterIssuer
  dnsNames:
    - relay.example.com            # CHANGEME

service:
  type: LoadBalancer
  port: 4433
  loadBalancerIP: ""               # pin it if your DNS record is fixed

config:
  # Who may connect — see the note below. Empty allows anything, which is
  # fine for a first smoke test and wrong to leave in place.
  allowedOrigins:
    - https://gawk.example.com     # CHANGEME: the web app
    - gawk-broadcast://linux       # the Linux native broadcaster
    - gawk-broadcast://windows     # the Windows native broadcaster
    - gawk-broadcast://macos       # the macOS native broadcaster
    - gawk-broadcast://native      # gawk-pubsim (and the removed Go Linux app)
    - gawk://ios                   # the iOS app, to watch as well as broadcast
    - gawk://android               # the Android app, to watch as well as broadcast

  # Capacity. Defaults are conservative; raise them against your uplink.
  maxSubscribers: 15               # per broadcast
  maxBroadcasts: 5                 # concurrent broadcasts per pod
  maxTotalSubscribers: 50          # per pod

  # Who may broadcast. Without it, anyone who can reach the relay can start
  # a stream. Strongly recommended on anything public.
  publishSecret: "change-me"       # or publishSecretKeyRef, see below
```

**About `allowedOrigins`.** The relay checks the `Origin` header on every
CONNECT, and the list is exact strings — no wildcards, and the scheme counts.
Three kinds of client, and only the first two go in the list:

| Client | Origin it sends | Action |
|---|---|---|
| The web app | `https://` + the app's Ingress host | **Add it.** Must match `ingress.host` exactly |
| `gawk-broadcast-linux` | `gawk-broadcast://linux` | **Add it** if anyone will broadcast from Linux |
| `gawk-pubsim`, the simulated publisher | `gawk-broadcast://native` | **Add it** if you drive this relay with pubsim (the dev stack does). The removed Go Linux app, last released as `gawk-broadcast/v1.15.3`, sent it too |
| `gawk-broadcast-windows` | `gawk-broadcast://windows` | **Add it** if anyone will broadcast from Windows |
| `gawk-broadcast-macos` | `gawk-broadcast://macos` | **Add it** if anyone will broadcast from a Mac |
| `gawk-ios` | `gawk://ios` | **Add it** if anyone will watch or broadcast from an iPhone or iPad: the check covers `/subscribe` and `/echo` too. Since R94 the app joins room voice, so add it to the **bridge's** `allowedOrigins` too ([§15](#15-room-voice-through-mumble-r79)) |
| `gawk-android` | `gawk://android` | **Add it** if anyone will watch or broadcast from an Android phone. The app has no calls, so the bridge doesn't need it |
| Relay pods, in cluster mode | `gawk-server://native-internal-edge` | **Do not add it.** Built in |

The native broadcasters do not send an `https://` origin — they are not
browsers — so leaving them out is a working web app plus native apps that
are refused, with `origin rejected` in the relay log and nothing obviously
wrong on the client. Add them now even if you only expect browser
broadcasters; the strings are fixed and cost nothing.

The pod-to-pod edge origin is the opposite case: the relay accepts it
**only** on the PSK-gated `/internal/*` routes and never on a client-facing
path, so it is honoured without being listed and adding it buys nothing. It
is deliberately unlistable rather than merely unnecessary — that exemption
exists because setting `-allowed-origins` at all once made cluster-mode edge
dials fail silently ([docs/22](22-relay-scale-out.md) finding 12).

Prefer a Secret over a literal:

```sh
kubectl -n gawk create secret generic gawk-publish \
  --from-literal=secret="$(openssl rand -hex 24)"
```

```yaml
config:
  publishSecretKeyRef: { name: gawk-publish, key: secret }
```

Install it:

```sh
helm upgrade --install gawk-server oci://ghcr.io/tuhis/charts/gawk-server \
  --version <X.Y.Z> -n gawk -f relay-values.yaml
```

### 4.3 DNS

Get the LoadBalancer address and point the relay's name at it:

```sh
kubectl -n gawk get svc gawk-server -o wide
```

Wait for the certificate before moving on — `helm install` returns long
before Let's Encrypt does:

```sh
kubectl -n gawk get certificate
kubectl -n gawk describe certificate gawk-server-tls   # if it stays not-ready
```

### 4.4 App values

`app-values.yaml`:

```yaml
ingress:
  className: nginx                 # CHANGEME to your ingress class
  host: gawk.example.com           # CHANGEME
  tls:
    enabled: true
    secretName: gawk-app-tls
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-production

config:
  # The one value a self-hosted install cannot omit. Must match the relay's
  # certificate name and the Service port from §4.2. Without it the app
  # falls back to https://localhost:4433 and every viewer would have to
  # paste the URL into settings before a join link worked.
  relayUrl: "https://relay.example.com:4433"     # CHANGEME

  # Set true when the relay runs with a publish secret, so the broadcaster
  # is prompted for it. The secret itself is never shipped to the client.
  requirePublishSecret: true

  # Shown in the bundled terms text as the operating party.
  operatorName: "Example Org"
  operatorContact: "gawk@example.com"
```

```sh
helm upgrade --install gawk-app oci://ghcr.io/tuhis/charts/gawk-app \
  --version <X.Y.Z> -n gawk -f app-values.yaml
```

**On the terms text**: the app ships a default Terms of Use, and it is a
**template**. `operatorName` and `operatorContact` are substituted into it so
it names you rather than a placeholder, and `config.termsUrl` +
`config.termsHtml` replace the document wholesale with your own
([docs/29](29-terms-and-conditions.md)). Whoever runs an instance is
responsible for the terms it presents being meaningful for that deployment —
the bundled default is a starting point, not a decision anyone has made on
your behalf. Bump `config.termsVersion` after a meaningful edit and every
broadcaster is re-prompted to acknowledge them.

## 5. Verify

**The relay answers, with a real certificate:**

```sh
go run ./cmd/gawk-echo \
  -url https://relay.example.com:4433/echo \
  -origin https://gawk.example.com
```

A datagram round-trip means DNS, the UDP path, the certificate and the origin
allowlist are all correct at once. No `-cert-hash` is needed against a
publicly-trusted certificate; `-origin` has to be one of your
`allowedOrigins` values.

**The pod is healthy from the inside** (the ops endpoint is ClusterIP-only —
never expose it):

```sh
kubectl -n gawk port-forward svc/gawk-server-metrics 2112:2112
curl -s localhost:2112/healthz
curl -s localhost:2112/statusz | jq
curl -s localhost:2112/metrics | head
```

`/statusz` keys broadcasts by an HMAC rather than their real IDs — the IDs
are joinable, so they are never exposed.

**End to end**: open `https://gawk.example.com`, start a stream, and join the
code from a second browser (ideally on another network — that is what
actually proves the UDP path from outside).

## 6. Single-node vs cluster mode

**Start with one pod.** It is the default, it never talks to the Kubernetes
API, and it serves a real audience.

| | Single pod (default) | Cluster mode |
|---|---|---|
| `replicas` | 1 | 2+ |
| `config.clusterMode` | `false` | **`true`** (the chart refuses `replicas > 1` without it) |
| Kubernetes API | never touched | per-broadcast Leases (chart creates SA + Role + RoleBinding) |
| Shared Secrets | just the publish secret | reset key, internal PSK, resume-token key, stats key |
| Rollout behaviour | one pod drains, ~1 s freeze | pods drain one at a time, viewers reconnect at 0 ms |
| Capacity | one pod's CPU and NIC | one broadcast's audience spans pods |

You need cluster mode when a single broadcast's audience outgrows one pod, or
when you want rollouts not to interrupt streams. The mechanism —  the
publisher's pod claims a per-broadcast Lease as *origin*, other pods
*edge-pull* from it and re-fan-out — is in
[docs/22](22-relay-scale-out.md).

Create the fleet Secrets once, shared by every pod:

```sh
kubectl -n gawk create secret generic gawk-fleet \
  --from-literal=statelessResetKey=$(openssl rand -hex 32) \
  --from-literal=statsKey=$(openssl rand -hex 32) \
  --from-literal=internalPsk=$(openssl rand -hex 32) \
  --from-literal=resumeTokenKey=$(openssl rand -hex 32)
```

```yaml
replicas: 2
config:
  clusterMode: true
  statelessResetKeyRef: { name: gawk-fleet, key: statelessResetKey }
  statsKeyRef:          { name: gawk-fleet, key: statsKey }
  internalPskRef:       { name: gawk-fleet, key: internalPsk }
  resumeTokenKeyRef:    { name: gawk-fleet, key: resumeTokenKey }
  # Cross-node hops are SNAT'd to node IPs under externalTrafficPolicy:
  # Cluster, so a rollout's reconnect herd would trip the per-IP rate
  # limiter. List your node/pod CIDRs.
  trustedCidrs: ["10.42.0.0/16", "10.12.0.0/24"]   # CHANGEME
```

**`allowedOrigins` needs nothing added for cluster mode.** Pods announce
`gawk-server://native-internal-edge` to each other, which the relay accepts
only on the PSK-gated internal route — see [§4.2](#42-relay-values).

**Set `resumeTokenKeyRef` explicitly.** Left empty, the resume-token key is
derived from the publish secret — which every broadcaster holds, so any
broadcaster could compute another's token and take over their broadcast ID.
The independent key is what prevents that. Confirm
`config.resumeTokenKey` = `<set:explicit-key>` in the startup log.

**A relay that `gawk-whip-gateway` publishes to (OBS ingest, R33) needs two
more values.** The gateway is a trusted publish proxy: it presents
`publishProxy.token` and names each OBS user's address, so the relay's rate
limit, IP bans and the portal's publisher IP see that user instead of the
gateway pod ([docs/83](83-whip-gateway.md) D4). Put the token in a Secret
that only the relay and the gateway read, because whoever holds it can claim
any publisher IP:

```sh
kubectl -n gawk create secret generic gawk-publish-proxy-token \
  --from-literal=token=$(openssl rand -hex 32)
```

```yaml
publishProxy:
  tokenSecretRef: { name: gawk-publish-proxy-token, key: token }
config:
  resumeTokenKeyRef: { name: gawk-fleet, key: resumeTokenKey }
```

The chart refuses to render `publishProxy` without an explicit resume-token
key, and the relay refuses to start without one (D12): an OBS stream key is a
resume token, which a key derived from the publish secret lets anyone holding
the secret compute, and which a per-process key kills on every restart. This
applies to a single pod as much as to a fleet.

> **Setting the resume-token key for the first time is a one-time
> migration.** If the relay has been running without `resumeTokenKeyRef`
> (the chart default derives the key from the publish secret), setting it
> revokes every resume token in use, including the ones the desktop apps
> keep on disk. Their next reclaim fails and they mint a new code, so their
> viewers lose them once. Do it between broadcasts. A deployment that
> already sets the key is unaffected.

**MetalLB in L2 mode funnels all traffic through one announcing node**, so
replicas buy fan-out CPU and redundancy but not NIC bandwidth. With BGP mode
and ECMP on the router, add `service.externalTrafficPolicy: Local` — real
client IPs, exact rate limiting, and only nodes with a ready pod advertise
the route.

## 7. Broadcasting

**From a browser** — open the app, **Start a stream**, share a screen. Chrome
or another Chromium browser is the happy path. On Windows and macOS this gets
hardware encoding.

**From Linux, use the native broadcaster.** Browser hardware encode does not
exist on Linux — WebCodecs ships HW encode on Windows/macOS/Android only —
so a Linux broadcaster in a browser is software-encoding and will feel it.
`gawk-broadcast-linux` ([`gawk-broadcast-desktop`](../gawk-broadcast-desktop/README.md))
exists for this: portal capture plus a hardware GStreamer pipeline.

The native broadcasters default to the reference deployment, so point them
at yours: set the relay URL (and the publish secret) in the app's
settings. Set the telemetry URL to `off` unless you are running your own
telemetry service — the pairing rule already means a non-default relay
reports nowhere, but being explicit costs nothing.

They all send their own `Origin` header rather than an `https://` one, so they
have to be in the relay's `allowedOrigins` — see the table in
[§4.2](#42-relay-values).

**Handing a browser broadcast to the desktop app (R67,
[docs/69](69-app-desktop-handoff.md)).** On Windows, macOS and Linux the
app's broadcast page offers **Open in the desktop app**, and a room offers
"…or in the desktop app", both as a `gawk://broadcast` link carrying the
room, the nickname and your relay. A link to `#/broadcast?room=<code>&desktop=1`
tries the app as soon as it opens. These point users at the official desktop
builds; set the app chart's `config.desktopHandoff: false` to hide all of it.

## 8. Operating it

**Upgrades** are `helm upgrade` with a newer chart version. The Deployment
uses RollingUpdate with `maxSurge: 1, maxUnavailable: 0`, so a replacement pod
is Ready before the old one exits; draining pods send close code 4002 and
clients reconnect immediately. `helm rollback` is the same motion in reverse.

**Metrics.** Each server component serves Prometheus metrics on a
ClusterIP-only port that no Ingress routes:

| Chart | Port (`metrics.port`) | What it tells you |
|---|---|---|
| `gawk-server` | 2112 | delivery, loss and capacity ([docs/13](13-observability.md)); usage and the configured caps ([docs/61](61-usage-and-capacity-metrics.md)) |
| `gawk-admin` | 8091 | portal requests, the database pool, event and webhook outcomes |
| `gawk-telemetry` | 8082 | build info and the SQL views' health |

If you run prometheus-operator, set `metrics.serviceMonitor.enabled: true` on
each chart, with labels matching your Prometheus's `serviceMonitorSelector`.
For the `gawk-admin` database on CloudNativePG, `spec.monitoring.enablePodMonitor:
true` on the `Cluster` adds the operator's own exporter. The symptom →
signature playbook is [docs/13](13-observability.md).

**Capacity knobs**, all under `config`:

| Value | Default | What it protects |
|---|---|---|
| `maxSubscribers` | 15 | viewers per broadcast |
| `maxBroadcasts` | 5 | concurrent broadcasts per pod |
| `maxTotalSubscribers` | 50 | viewers per pod |
| `maxBandwidth` | 0 (unlimited) | total egress |
| `connRateLimit` / `connBurstLimit` | 3/s, 10 | connection floods per IP |

**Keepalive, not idle timeout.** If viewers drop while a broadcaster is away,
the knob is `config.keepalivePeriod` (default 10 s), not
`maxIdleTimeout` — the effective idle timeout is the minimum of both
endpoints' and browsers advertise ~30 s, so raising the server's alone does
nothing.

**Backups**: there is nothing to back up. The relay is stateless — broadcasts
live in memory and IDs are minted per session.

**Using your relay from other gawk UIs (R37,
[docs/40](40-relay-server-picker.md)).** Since R37 any gawk frontend that
permits alternative relays (its operator's `config.allowCustomRelays`,
default on) can talk to your relay — viewers arrive through share links
carrying `?relay=`, or by picking your server in the UI. Three things are
yours to configure:

- **Allow the UI origins.** The relay's `config.allowedOrigins` is the
  gate: list every frontend origin you want to serve (e.g.
  `["https://gawk.example.com", "https://gawk.ioio.fi"]`), or leave it
  empty to accept any origin. A UI you haven't allowed fails at CONNECT,
  which a browser can only report as "unreachable".
- **Name your relay.** `config.serverName` (e.g. `"Juho's homelab"`) is
  what server pickers show next to your relay's host after probing it over
  `/echo` — unset leaves it identified by version only.
- **Advertise your telemetry ingest** (only with `telemetry.enabled`).
  `telemetry.advertiseUrl` names YOUR frontend's public ingest URL (e.g.
  `https://gawk.example.com/api/telemetry/v1/ingest`); sessions arriving
  from foreign UIs then report diagnostics to *your* collector instead of
  dying at their home deployment's token check. An invalid URL fails relay
  startup on purpose. Verify the pairing end-to-end: join your relay from a
  foreign UI and check the session appears in your dashboard.

You can also **host a server directory** for your own UI's picker: a static
JSON (schema v1 — `{"version": 1, "servers": [{"label": "...", "url":
"https://relay...:4433"}]}`) referenced by the gawk-app chart's
`config.serverDirectoryUrl`. Serve it same-origin next to `/config.js` (the
`terms.html` ConfigMap pattern) or from any host that answers CORS for your
frontend's origin. Directory entries never carry credentials.

## 9. `gawk-admin` — the moderation portal (R39)

Optional, off by default, and the only part of gawk that is designed to be
**exposed to the internet behind an identity provider**. Read
[`docs/42`](42-admin-moderation-portal.md) for why; this section is what an
operator has to do.

What it gives you: every live broadcast on the fleet in one list, a **kill**
that ends one broadcast everywhere at once (viewers see "ended by a
moderator", the broadcaster's auto-resume is refused), durable **bans** on a
broadcast ID or a publisher's IP, an audit trail, and **webhooks** so a flagged
stream reaches you rather than waiting for you to look.

What it does not change: with `moderation.enabled` on, the relay enforces bans
from `Ban` custom resources **whether or not `gawk-admin` is running**. A
`kubectl apply` of one enforces on its own. That is the break-glass path, and
it is the reason the enforcement object is a CR and not an API call.

Without `gawk-admin` you manage bans by hand: `kubectl apply`/`delete` of
`Ban` objects ([§9.6](#96-break-glass-banning-with-kubectl)), or — for a relay
running outside Kubernetes, or if you would rather mount a file than install
the CRD — the relay's **file source** (`moderation.source:
"file:/path/to/bans.json"` in the chart, `-moderation-source=file:<path>` on
the binary): a JSON ban list, reloaded on change and on SIGHUP. What you give
up either way is the portal — the fleet list, the one-click kill, the audit
trail and the webhooks.

### 9.1 Prerequisites, beyond §2

- **A Postgres — and it has to exist before you install the chart.**
  `gawk-admin` keeps its system of record in Postgres (the audit trail, the ban
  rows, events, webhook deliveries), and every replica reads and writes the
  same database. **The chart does not create one.** It takes a *connection* to
  a database you run: the stateful half stays decoupled from the stateless
  release, and `helm uninstall` can never take the audit trail with it — that
  trail is the one artifact here that cannot be rebuilt from anything else.

  Give it the connection one of two ways — a literal DSN, or a Secret holding
  one (the Ref wins if you set both):

  ```yaml
  postgres:
    dsn: "postgres://gawk_admin:pw@postgres.db.svc:5432/gawk_admin?sslmode=require"
  ```

  ```yaml
  postgres:
    dsnSecretRef: {name: gawk-admin-pg, key: dsn}   # key defaults to "dsn"
  ```

  ```sh
  kubectl -n gawk create secret generic gawk-admin-pg \
    --from-literal=dsn='postgres://gawk_admin:pw@postgres.db.svc:5432/gawk_admin?sslmode=require'
  ```

  With neither set the chart **refuses to render**, naming both forms. Already
  running a Postgres — managed, on a VM, in another namespace? That is the
  whole integration: create the database and role, hand over the DSN.

  **Order matters.** The migration Job is a `pre-install` hook: it runs, and
  must succeed, *before* the Deployment rolls. If the database is not there
  yet, that Job fails, the release does not roll, and the portal is simply not
  installed — the correct, visible failure rather than pods CrashLooping on a
  connection that was never going to work. `kubectl -n gawk logs
  job/gawk-admin-migrate` is where it says so.

- **CloudNativePG, if you want the cluster run for you.** Nothing about
  `gawk-admin` requires CNPG, but it is the operator-grade way to run Postgres
  in a cluster and it needs no special support from this chart — its generated
  Secret *is* the Ref form above. The operator itself is a prerequisite;
  operators are cluster-scoped and usually already there:

  ```sh
  kubectl apply --server-side -f \
    https://raw.githubusercontent.com/cloudnative-pg/cloudnative-pg/release-1.28/releases/cnpg-1.28.0.yaml
  ```

  Then apply a `Cluster` of your own, once, outside the release. Two instances
  — a primary and one hot standby — because HA of the moderation plane is a
  stated reason it has a real database at all, and a single-instance cluster
  makes routine node maintenance an outage of the thing you reach for during
  an incident:

  ```yaml
  apiVersion: postgresql.cnpg.io/v1
  kind: Cluster
  metadata:
    name: gawk-admin-db
    namespace: gawk
  spec:
    instances: 2
    # Pinned rather than floating: a major-version jump is a migration, not an
    # upgrade.
    imageName: ghcr.io/cloudnative-pg/postgresql:18.2
    bootstrap:
      initdb:
        database: gawk_admin
        owner: gawk_admin
    storage:
      size: 2Gi
    resources:
      requests:
        cpu: 50m
        memory: 256Mi
      limits:
        memory: 1Gi
  ```

  CNPG publishes `<cluster>-app` for the application user it creates, and that
  Secret's `uri` key is a complete connection URI — exactly the DSN the chart
  wants. So the wiring is one value:

  ```yaml
  postgres:
    dsnSecretRef: {name: gawk-admin-db-app, key: uri}
  ```

  Wait for `kubectl -n gawk get cluster gawk-admin-db` to report a healthy
  primary before installing the chart, for the ordering reason above.

- **An OIDC provider** — Keycloak, Authelia, authentik, Google, anything
  spec-compliant. [§9.3](#93-the-identity-provider) is the recipe.

- **A third DNS name**, if you want the portal reachable from a phone. If you
  do not, skip the Ingress entirely and use
  `kubectl -n gawk port-forward svc/gawk-admin 8090:8090`.

```
oci://ghcr.io/tuhis/charts/gawk-admin       ghcr.io/tuhis/gawk-admin
```

### 9.2 Install

Two halves. **Turn the relay's side on first** — it is what installs the `Ban`
CRD, and `gawk-admin` writes into it. The ordering is an **upgrade** rule too,
not only an install one: upgrade the `gawk-server` chart before `gawk-admin`,
the same schema-before-writer discipline the migration hook enforces for
Postgres — a newer portal writing against an older installed CRD has its new
spec fields silently pruned (docs/42 §4.2 carries the CRD's additive-only
compatibility rule). With the event bus on, the release that brings cleartext
event subjects is the one exception, and goes portal first (§12.3).

```sh
helm upgrade --install gawk-server oci://ghcr.io/tuhis/charts/gawk-server \
  -n gawk -f relay-values.yaml \
  --set moderation.enabled=true \
  --set moderation.adminApi.tokenRef.name=gawk-admin-relay-token \
  --set moderation.adminApi.tokenRef.key=token
```

with the shared machine credential created once:

```sh
kubectl -n gawk create secret generic gawk-admin-relay-token \
  --from-literal=token=$(openssl rand -hex 32)
```

That token gates the relay's `/internal/admin/*` routes, which are
ClusterIP-only and return **404** until a credential is configured — the
surface stays dark, not merely locked. It is deliberately **not** the internal
PSK: a different trust domain, rotatable on its own.

Then the portal:

```sh
helm upgrade --install gawk-admin oci://ghcr.io/tuhis/charts/gawk-admin \
  -n gawk \
  --set postgres.dsnSecretRef.name=gawk-admin-db-app \
  --set postgres.dsnSecretRef.key=uri \
  --set externalUrl=https://admin.gawk.example.com \
  --set oidc.issuer=https://id.example.com/realms/gawk \
  --set oidc.clientId=gawk-admin \
  --set oidc.audience=gawk-admin \
  --set relay.adminTokenRef.name=gawk-admin-relay-token \
  --set relay.adminTokenRef.key=token \
  --set links.appBaseUrl=https://gawk.example.com \
  --set ingress.enabled=true \
  --set ingress.host=admin.gawk.example.com \
  --set ingress.className=nginx \
  --set ingress.tls.enabled=true --set ingress.tls.secretName=gawk-admin-tls
```

The chart **refuses to render an Ingress** unless `oidc.issuer`,
`oidc.clientId` and `oidc.audience` are all set. Authentication is enforced in
the process regardless; the guard exists so a misconfiguration cannot publish a
public hostname in front of a service that cannot boot.

`relay.scanTarget` defaults to `gawk-server-metrics-headless`, the relay
chart's headless metrics Service. If you renamed your relay release, set it to
match — that Service's A records are how the portal finds pods.

**Migrations run themselves.** The chart ships a `pre-install`/`pre-upgrade`
hook Job that runs `gawk-admin migrate` from the same image the Deployment is
about to roll, before it rolls — on a first install as much as on an upgrade,
which is possible precisely because the database is a prerequisite of the
release rather than something the release creates. If it fails, the release
halts: on an upgrade the old pods keep serving against the old schema (which
they are guaranteed to be able to do), and on a first install nothing comes up
at all. The manual form, for when you need it:

```sh
kubectl -n gawk run gawk-admin-migrate --rm -it --restart=Never \
  --image=ghcr.io/tuhis/gawk-admin:<the version you are installing> \
  --env=GAWK_ADMIN_PG_DSN="$(kubectl -n gawk get secret gawk-admin-db-app \
        -o jsonpath='{.data.uri}' | base64 -d)" \
  -- migrate
```

Use **the version you are installing**, not `latest`: the schema a release
needs travels inside that release's image, which is the whole point of the
subcommand living in the same binary.

### 9.3 The identity provider

The portal SPA is a **public client** — authorization code + PKCE, no client
secret, tokens held in browser memory only. The API authenticates every request
with the provider-issued JWT and authorizes it with a **role carried in the
token**. There is no allowlist in any config file: granting or revoking an
operator happens in the IdP, where identities are already managed and audited.

Keycloak, concretely:

1. Create a realm (or use an existing one).
2. Create client `gawk-admin`: **public** client, *Standard flow* on, *Direct
   access grants* off. Valid redirect URI: `https://admin.gawk.example.com/*`.
   Web origins: `https://admin.gawk.example.com`.
3. On that client, create a **client role** named `operator`, and assign it to
   the users who may act. (`flagger`, R40's content-sampler role, goes to a
   service identity rather than a person — [§13](#13-automatic-content-screening-r40).)
4. Client scopes → make sure the client's own audience lands in `aud`. With
   Keycloak's defaults, setting `oidc.audience` to the client ID is right.
5. **Access token lifespan: 5–15 minutes.** Realm settings → Tokens.
6. **Refresh token rotation on**: *Revoke Refresh Token* on, with a refresh
   token lifespan (SSO Session Idle) sized to how long you want an unattended
   tab to stay useful — 30 minutes is a reasonable start.

Steps 5 and 6 are not hardening theatre, they are the revocation model. **A JWT
cannot be revoked server-side before it expires**, so the access-token lifetime
*is* the revocation horizon: removing the `operator` role, or revoking the
refresh token or the IdP session, takes effect at the next refresh and not
before. Short access tokens make that horizon minutes instead of hours, and
refresh-token rotation makes it free for the person using the portal — the SPA
renews silently and nobody types a password more often.

Other providers: override `oidc.rolesClaim` with the dot-path to wherever that
provider puts roles (`groups` for a top-level claim, for example). The default
is Keycloak's client-roles shape with `{audience}` substituted into each
segment.

**When the IdP is down.** `gawk-admin` does not die and does not hang. It
starts, retries discovery in the background, and answers authenticated routes
with `401 idp_unavailable` — never a 500, and without spending the caller's
rate-limit budget — until discovery resolves; `/readyz` reports the unresolved
state, so the pods show it plainly. Once JWKS is cached, validation is offline,
so an IdP outage that starts *after* people are logged in costs nothing until
their tokens expire. **Enforcement is untouched either way**: relay pods are
reading CRs, and `kubectl apply` of a `Ban` needs no identity provider at all.

#### 9.3.1 The same IdP for the telemetry dashboard (R53)

If you run `gawk-telemetry` and route its read surface (dashboard, `/v1`,
`/live`, `/mcp`) through an Ingress, gate it with the same IdP rather than a
shared basic-auth password. The model is the portal's: a public client with
code + PKCE, tokens in memory, a role in the token (docs/55). Telemetry gets
**its own client and role**, so reading diagnostics grants nothing on the
portal and vice versa; an operator signed into one is signed into the other
through the IdP session, so following a portal deep link into the dashboard
opens it without a second login.

1. Client `gawk-telemetry`: **public**, *Standard flow* on, *Direct access
   grants* off. Valid redirect URIs: `https://<telemetry host>/*` **and**
   `http://localhost:8081/*`, so the dashboard also logs in through
   `kubectl port-forward svc/<release>-read 8081:8081` (add
   `http://localhost:5174/*` for the Vite dev server). Web origins: the same
   origins.
2. Client role **`telemetry-reader`** on that client; assign it to the people
   who may read diagnostics.
3. Audience: with Keycloak's defaults, `read.oidc.audience` = the client ID.
4. Access-token lifespan and refresh rotation are the realm settings from
   §9.3 steps 5–6; nothing new. The live stream ends at its token's `exp` and
   reconnects with a fresh one, so a removed role locks the dashboard out
   within one access-token lifetime.
5. Chart values (exactly one auth mode: the chart refuses `read.basicAuth`
   and `read.oidc` together, and an Ingress with neither):

   ```yaml
   read:
     ingress:
       enabled: true
       host: telemetry.gawk.example.com
     oidc:
       issuer: https://keycloak.example.com/realms/gawk
       clientId: gawk-telemetry
       audience: gawk-telemetry
       # rolesClaim: resource_access.{audience}.roles   (default)
       # role: telemetry-reader                         (default)
   ```

**Claude Code and `/mcp`.** `/mcp` answers an unauthenticated request with
the MCP authorization challenge, naming this issuer, so Claude Code runs the
browser login itself. Give it a pre-registered public client rather than
opening Keycloak's anonymous dynamic registration:

6. Client `gawk-telemetry-mcp`: public, *Standard flow* on, PKCE `S256`
   required, valid redirect URIs `http://localhost:53682/*` and
   `http://127.0.0.1:53682/*` (any free port, if it matches the command
   below), no web origins. Add an *Audience* mapper to its dedicated scope
   with *Included Client Audience* = `gawk-telemetry`, turn *Full scope
   allowed* off and add the `gawk-telemetry` client role `telemetry-reader`
   to its scope.
7. `claude mcp add --transport http gawk-telemetry https://telemetry.gawk.example.com/mcp --client-id gawk-telemetry-mcp --callback-port 53682`,
   then `/mcp` → *gawk-telemetry* → authenticate.

The fallback, if your Claude Code or IdP cannot run that flow: a
**confidential** client `gawk-telemetry-mcp-service` on the
client-credentials grant, `telemetry-reader` on its service account, the same
audience mapper, and a client-level access-token lifespan of a few hours. Mint
a token with the client secret and pass it as a static header
(`claude mcp add … --header "Authorization: Bearer <token>"`). Revocation is
then that token's lifetime — acceptable for a read-only surface reached from
your own machine, and the reason it is the fallback, not the default.

**Without an IdP**, keep `read.basicAuth` (or no Ingress at all and a
port-forward): OIDC needs the IdP reachable, so a laptop with no network
cannot log in. When the IdP is down with OIDC on, the dashboard shows an
IdP-unavailable message and `/readyz` on the read port answers `503`, but the
pod stays Ready — its probes are on the ingest `/healthz`, so viewers'
telemetry keeps landing.

### 9.4 IP bans need `externalTrafficPolicy: Local`

**This one can take your whole deployment out, so decide it before you need
it.** An IP ban bans the address the relay saw the publisher connect from.
Under `service.externalTrafficPolicy: Cluster`, kube-proxy SNATs cross-node
traffic, so the relay sees a **node IP** for many publishers — and banning that
is a fleet-wide outage switch that also blocks every innocent broadcaster
behind it. The relay cannot detect the misconfiguration; it has no way to know
the address it was handed is not the client's.

So: set `service.externalTrafficPolicy: Local` on the relay chart (which also
wants `podAntiAffinity` so every LB-eligible node has a pod), and check what
your relay actually logs as a publisher's remote address before you rely on ID
+ IP as distinct handles. The portal warns when the IP it resolved is shared by
more than half the live broadcasts, but that heuristic only fires when you
already have enough traffic for it to be obvious.

Also worth knowing: **an IP ban is the only handle that survives a re-mint**.
Banning a broadcast ID bans its resume token too (the token is
`HMAC(key, broadcastID)`), but nothing stops the same person minting a fresh
ID. With no accounts, ID and IP is all the identity that exists — the portal
says so in the UI rather than implying otherwise.

### 9.5 Webhooks

Chart-defined webhooks stay GitOps-reviewable and are immutable in the portal;
operator-created ones live in Postgres and can be added from a phone. Every
delivery is a [CloudEvents 1.0](https://cloudevents.io/) event, signed per
[Standard Webhooks](https://www.standardwebhooks.com/) with that webhook's own
key (R51, [docs/52](52-event-contract.md)).

```yaml
notifications:
  webhooks:
    - name: ops-pager
      url: https://ntfy.example.com/gawk-moderation
      secretRef: { name: gawk-admin-webhooks, key: ops-pager }
```

The signing key never appears in your values file: the chart renders the
webhook's *name*, its URL and the *name of an environment variable*, and wires
that variable from your Secret. **The secret is base64, with or without the
`whsec_` prefix** — the form every Standard Webhooks library takes: it strips
the optional prefix and decodes the rest, and so does gawk, so the decoded
bytes are the key on both sides. Make one with `openssl rand -base64 32`; a
value that is not base64 is refused at startup rather than signed with. The
portal generates `whsec_` secrets when you create a webhook there and shows
the secret exactly once. Whichever spelling you use, paste the same string
into your receiver's library.

**What arrives** — one `POST` per event per enabled webhook, retried at +5 s,
+30 s, +2 m and +10 m before the delivery is marked failed in the portal's
events view:

```
POST <webhookUrl>
Content-Type: application/cloudevents+json
webhook-id: 3c2e21c2-5f9a-5242-9ecd-5871bb85c4ac
webhook-timestamp: 1755702245
webhook-signature: v1,nfl3IscTF+VKstADus9H80KbvT9EBJC9C7d/kv9U5Z0=

{ "specversion": "1.0",
  "id": "3c2e21c2-5f9a-5242-9ecd-5871bb85c4ac",
  "source": "/gawk/admin",
  "type": "fi.ioio.gawk.broadcast.killed",
  "subject": "ABC123",
  "time": "2026-08-20T15:04:05Z",
  "datacontenttype": "application/json",
  "dataschema": "https://gawk.ioio.fi/schemas/events/fi.ioio.gawk.broadcast.killed.json",
  "data": {
    "actor": "juho@example.com",
    "broadcastId": "ABC123",
    "broadcastKey": "3f9a1c2b4d5e",
    "portalUrl": "https://admin.example.com/#/broadcasts?key=3f9a1c2b4d5e",
    "reason": "terms violation",
    "summary": "broadcast ABC123 was terminated by juho@example.com" } }
```

`webhook-signature` is `v1,` + base64 of HMAC-SHA256 over
`webhook-id + "." + webhook-timestamp + "." + body`, with the key being the
base64-decoded secret. `webhook-id` is the event's id; a retry repeats it, so it is your
idempotency key. Every event type, with the schema of its `data`, is in the
catalogue your deployment serves at `/api/v1/asyncapi.json`
([§9.8](#98-using-the-api-from-your-own-software)); `data.summary` is one human
sentence for a receiver that renders nothing else, and `data.portalUrl` is a
deep link into the portal.

**Which events a webhook gets.** Without an `events` list a webhook receives
every moderation event — kills, bans, room created/ended/secret rotated — and
nothing else, which is what an ops pager wants. With a list it receives
exactly the listed types. Four room activity events can only be had that way
(R49, [docs/50](50-rooms-read-api.md)): `room.attached`, `room.detached`,
`room.participant_joined` and `room.participant_left`, each delivered as the
relay's own bus event with `summary` and `portalUrl` added. They need the
event bus ([§12](#12-the-event-bus-nats--r50)); with it off, they never fire.

```yaml
notifications:
  webhooks:
    - name: ops-pager            # no events: moderation only, as always
      url: https://ntfy.example.com/gawk-moderation
      secretRef: { name: gawk-admin-webhooks, key: ops-pager }
    - name: mumble-bot
      url: https://bot.example.org/gawk
      secretRef: { name: gawk-admin-webhooks, key: mumble-bot }
      events: [room.attached, room.detached, room.participant_joined]
```

When a room moves to another relay pod (a rollout, a pod restart) its
participants reconnect, and the bus reports a `room.participant_left` with
`reason: home_moved` followed by a `room.participant_joined` with
`rejoin: true`. Nobody came or went, so both are dropped unless the list also
names `room.participant_rejoined`. An unknown name in the list stops the
portal from starting (chart) or is a `400` (portal-created webhooks, whose
form has the same picker).

**What your receiver must do**, and none of it is optional:

- **Verify the signature** before parsing anything. An unverified webhook
  endpoint is an endpoint anyone who learns its URL can page you from — and
  with a URL that appears in a values file, in Helm history and in your CI
  logs, assume they can. Any Standard Webhooks library does this; so does the
  snippet below.
- **Reject stale timestamps.** The signed material includes the timestamp;
  refuse a delivery where `|now − webhook-timestamp| > 300 s`. Without that
  check a captured request replays forever, signature and all.
- **Dispatch on `type`, and treat what you do not know as unknown.** New event
  types, new properties and new enum values arrive without notice; a breaking
  change is a new type beside the old one, never a changed one
  ([docs/52](52-event-contract.md) D6).
- **Treat the payload as a join capability.** A delivery names the broadcast
  or room in cleartext — `subject`, `broadcastId`, `roomCode`, `displayCode` —
  so anyone who can read it can watch that stream or join that room. It also carries **ban
  reasons**, room labels and participant nicknames, which are free text and
  routinely hold context you would not publish. It never carries a publisher
  IP address, and the portal link is keyed by the HMAC'd key, so it grants
  nothing on its own: acting in the portal still means logging in. Send
  deliveries to a channel you would be comfortable having read — by people
  you would let into the broadcast.

A complete receiver, standard library only — verified against a real delivery
from the dispatcher and a wrong-key delivery it must refuse:

```python
#!/usr/bin/env python3
"""A minimal gawk webhook receiver: Standard Webhooks verification, then the
body as a CloudEvent. Standard library only. Run it, point a webhook at it,
press *Send test* in the portal."""
import base64
import hashlib
import hmac
import json
import os
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

SECRET = os.environ["GAWK_WEBHOOK_SECRET"]  # exactly as configured, whsec_ or not


def signing_key(secret: str) -> bytes:
    # The Standard Webhooks rule: optional whsec_ prefix, then base64.
    return base64.b64decode(secret.removeprefix("whsec_"))


def verify(headers, body: bytes, tolerance=300):
    msg_id, ts = headers["webhook-id"], headers["webhook-timestamp"]
    if abs(time.time() - int(ts)) > tolerance:
        raise ValueError("stale webhook-timestamp")
    expected = hmac.new(signing_key(SECRET), f"{msg_id}.{ts}.".encode() + body, hashlib.sha256).digest()
    for entry in headers["webhook-signature"].split():
        version, _, sig = entry.partition(",")
        if version == "v1" and hmac.compare_digest(base64.b64decode(sig), expected):
            return json.loads(body)
    raise ValueError("no v1 signature matched")


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        try:
            event = verify(self.headers, body)
        except (KeyError, ValueError) as err:
            self.send_response(401)
            self.end_headers()
            print("rejected:", err)
            return
        # webhook-id is your idempotency key: a retry repeats it.
        print(event["type"], event["id"], event["data"].get("summary"))
        self.send_response(204)
        self.end_headers()


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 8099), Receiver).serve_forever()
```

### 9.6 Break-glass: banning with `kubectl`

`gawk-admin` down, Postgres down, or you simply have kubectl and no time:

```sh
kubectl -n gawk apply -f - <<'EOF'
apiVersion: gawk.ioio.fi/v1alpha1
kind: Ban
metadata:
  name: ban-id-abc123          # ban-id-<lowercased broadcast ID>
spec:
  target:
    type: broadcastId          # or: ip
    value: "ABC123"            # uppercase ID, or a CIDR like 203.0.113.7/32
  expiresAt: "2026-08-21T18:00:00Z"   # omit entirely for permanent
  reason: "operator: abuse report"
  createdBy: "kubectl"
EOF

kubectl -n gawk get bans
```

Relay pods pick it up through their informer and act immediately: any live
broadcast matching it is terminated with close code 4006 and every reclaim or
fresh publish attempt is refused with HTTP **451**. The name matters only for
idempotence — a re-ban of the same target should update the same object rather
than create a second one — and there is deliberately **no label selector on the
informer**, so a hand-written Ban that forgot a label still enforces.

When `gawk-admin` comes back, its reconciler **adopts** custom resources it has
no row for (recording them as `createdBy: kubectl`) rather than deleting them.
It also never garbage-collects while it cannot reach Postgres.

Unban by deleting the object — or, once the portal is back, from the portal, so
the action lands in the audit trail:

```sh
kubectl -n gawk delete ban ban-id-abc123
```

Expiry needs no janitor: relays evaluate `expiresAt` against their own clock at
check time, so an expired ban stops enforcing on schedule even if the object
outlives it.

### 9.7 What a portal compromise yields

Decide this is acceptable **before** you enable the Ingress, because it is the
honest inventory:

**It does yield** the ability to kill and ban broadcasts, and the **raw
broadcast IDs of every live broadcast** — which are joinable, so an attacker
holding the portal can watch anything currently streaming.

**It does not yield** relay configuration secrets (the effective-config view
redacts every secret-bearing field at the source, so the portal never holds
one), any media, or cluster credentials beyond `Ban` CRUD and a leader Lease in
one namespace — that is the entire Role the chart creates.

More things worth naming rather than discovering:

- **A database reader can forge webhook signatures** for portal-created
  webhooks, because their secrets are rows. Chart-defined webhooks keep their
  keys in Kubernetes Secrets and never enter the database; use those for the
  channel that matters.
- **A relay's NATS credential yields the ability to publish plausible events**
  (§12), which the portal records as *activity* — never as a moderation event,
  never as a ban — and which a webhook may forward. It yields nothing else: the
  relay's user can publish and cannot read the stream or reconfigure it.
  Since R49 such an event can reach a webhook that subscribed to room
  activity; it still reaches none that did not.
- **A leaked `rooms-reader` token is a join link to every room** until it
  expires (R49, [§9.8](#a-service-identity-for-a-bot)): the room reads return
  raw room codes and attached broadcast IDs. It yields no write, no ban and no
  address.
- **A leaked `rooms-manager` token can create static rooms** until it expires,
  and delete the rooms that same service account created (R60,
  [§9.8](#a-service-identity-for-a-bot)). It cannot delete or change any other
  room, read a roster, rotate a secret or end a dynamic room.
- **Rotating `config.resumeTokenKey` revokes every resume token fleet-wide**,
  instantly, for every broadcaster. It is the largest hammer in the box and it
  is not a moderation tool — but on a day when it is the right one, it is
  there.

### 9.8 Using the API from your own software

Everything the portal does, it does over `/api/v1` — and that API is described
by an OpenAPI 3.1 document your deployment serves:

```console
$ curl -s https://admin.gawk.example.com/api/v1/openapi.json | jq '.info'
```

It needs no token (it is public in the repository anyway, at
[`gawk-admin/openapi.yaml`](../gawk-admin/openapi.yaml)), it carries your own
base URL in `servers[0].url`, and `x-gawk-build` names the binary that answered.
Feed it to any generator you like — gawk ships no client package on purpose:
the contract is the deliverable. Signed in as an operator, `#/api` in the portal
renders the same document as a browsable reference, and its **Console** button
opens a drawer that sends any operation with your own session's token and shows
the response — the quickest way to see a real payload. Its "Copy as curl" gives
you the line below with a `$TOKEN` placeholder; the recipe is how a service
identity gets that token.

**What it promises.** `/api/v1` is additive within v1: fields and operations are
added, never removed or retyped, and the `code` and `type` enums only grow.
Write your client to ignore fields it does not know and to treat an unknown enum
value as unknown. A removal would be a `/api/v2`, which does not exist.

**Outbound events** — webhooks, and the bus where it is enabled — are not in
this document. They have their own, in the format built for event channels:
an AsyncAPI 3.0 catalogue at `/api/v1/asyncapi.json`, listing every event as
a CloudEvents message, with the JSON Schema of each event's `data` served
under `/api/v1/schemas/events/`. Both need no token, like the OpenAPI
document, and both are held to the code by `go test` in the same way. The
AsyncAPI ecosystem has generators and validators for them; the rules the
catalogue follows — additive within a type, a new versioned type for a
breaking change, a measured deprecation window — are in
[docs/52](52-event-contract.md). [§9.5](#95-webhooks) is how a delivery is
signed.

```console
$ curl -s https://admin.gawk.example.com/api/v1/asyncapi.json | jq '.channels.webhook.messages | keys'
```

#### A service identity for a bot

A bot is not a person, so it does not do the browser flow. Give it its own
**confidential client on the client-credentials grant**, in Keycloak:

1. Create client `gawk-bot`: *Client authentication* **on**, *Standard flow*
   **off**, *Service accounts roles* **on**. It has a client secret; that
   secret is the bot's credential, so treat it like one.
2. Client scopes → make sure the **audience** the portal validates (`aud`,
   normally the `gawk-admin` client ID) lands in this client's tokens too.
   Without it the portal answers `401`, correctly.
3. Service account roles → assign the role the bot needs, as a **client
   role of the `gawk-admin` client** (the portal reads
   `resource_access.<audience>.roles`). There are two:

   - **`rooms-reader`** reaches exactly `GET /api/v1/rooms`,
     `GET /api/v1/rooms/{name}` and `GET /api/v1/me` (R49,
     [docs/50](50-rooms-read-api.md)). It is what a bot that posts who is in
     a room needs. Those two reads return raw room codes, join links and
     broadcast IDs, so **a `rooms-reader` token can join every room and
     watch every attached broadcast in the deployment** — it cannot kill,
     ban, end a room, read bans or see a publisher's address.
   - **`rooms-manager`** reaches exactly `POST /api/v1/rooms`,
     `DELETE /api/v1/rooms/{name}` and `GET /api/v1/me` (R60,
     [docs/62](62-rooms-manager-role.md)). It is what a bot that keeps a
     static room per channel needs. It creates static rooms, and **deletes
     only the static rooms that same service account created** — any other
     room answers `403 room_not_owned`. The portal records the creator's
     `sub` on each room it creates, so re-creating the bot's client in the
     IdP (a new `sub`) leaves its old rooms to an operator. A bot usually
     holds this and `rooms-reader` together.
   - **`operator`** is the whole portal, kill and ban included. Give a bot
     that role only when you mean it.

   The claim values are `operator`, `rooms-reader` and `rooms-manager`
   unless you renamed them with `-operator-role` / `-rooms-reader-role` /
   `-rooms-manager-role` (`oidc.operatorRole` / `oidc.roomsReaderRole` /
   `oidc.roomsManagerRole` in the chart; set either of the latter two empty
   — `off` on the flag or its env var — to grant it nowhere). You never have to guess: the document your deployment serves
   states the values it expects, per operation, under `x-gawk-roles` — the
   repository copy names roles symbolically, the served copy names yours.

Then:

```console
$ TOKEN=$(curl -s -X POST \
    https://idp.example.com/realms/gawk/protocol/openid-connect/token \
    -d grant_type=client_credentials \
    -d client_id=gawk-bot -d client_secret="$GAWK_BOT_SECRET" | jq -r .access_token)

$ curl -s -H "Authorization: Bearer $TOKEN" \
    https://admin.gawk.example.com/api/v1/me | jq
{
  "email": "",
  "subject": "service-account-gawk-bot",
  "roles": ["rooms-reader"],
  "defaults": { "killCooldownSeconds": 600 },
  "features": { "rooms": true }
}

$ curl -s -H "Authorization: Bearer $TOKEN" \
    https://admin.gawk.example.com/api/v1/rooms/TuhisRoom | jq '{live, links, counts, participants}'
{
  "live": true,
  "links": { "join": "https://gawk.example.com/#/room/TuhisRoom" },
  "counts": { "participants": 3, "streaming": 2, "watching": 1, "attachments": 2 },
  "participants": [
    { "id": 1, "nickname": "tuhis", "clientKind": "native", "streaming": true, "speaking": false },
    …
  ]
}
```

`live: false` means no reachable relay pod is home for the room right now, so
who is in it is unknown — not that it is empty. Pair the reads with a webhook
subscribed to the room events ([§9.5](#95-webhooks)) and the bot fetches a
room when an event names it instead of polling.

With `rooms-manager` as well, the bot keeps its own rooms. Creating one that
already exists answers `409 room_exists`, which a provisioning bot can treat
as done:

```console
$ curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{"code": "gaming-cs2", "displayName": "CS2"}' \
    https://admin.gawk.example.com/api/v1/rooms | jq '.room.links'
{ "join": "https://gawk.example.com/#/room/gaming-cs2" }

$ curl -s -o /dev/null -w '%{http_code}\n' -X DELETE -H "Authorization: Bearer $TOKEN" \
    https://admin.gawk.example.com/api/v1/rooms/gaming-cs2
204
```

The compose stack's fake IdP ([docs/41](41-local-dev-stack.md)) has the same
shape for trying this locally: client `gawk-rooms-bot`, secret
`dev-rooms-bot-secret`, roles `rooms-reader` and `rooms-manager`, token
endpoint `http://localhost:8088/idp/token` (start the stack with
`ADMIN_ROOMS=1`):

```console
$ TOKEN=$(curl -s -u gawk-rooms-bot:dev-rooms-bot-secret -d grant_type=client_credentials \
    http://localhost:8088/idp/token | jq -r .access_token)
$ curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8088/api/v1/rooms | jq
```

A room the bot creates there is a `Room` CR with no relay behind it: the
compose relay takes its static rooms from `dev/rooms/rooms.json`
([docs/41](41-local-dev-stack.md)), so the room lists and deletes but cannot
be joined.

`/api/v1/me` is the probe worth calling first: it proves the token is accepted
*and* tells the bot which optional surfaces this deployment serves, so it offers
nothing that would answer `404`.

Two properties to design around, both of them consequences of
[§9.3](#93-the-identity-provider) rather than of the bot: an access token is
short-lived, so fetch a new one on `401` rather than caching one for a day; and
revoking the bot means removing its service-account role or the client itself,
which takes effect at its next token, not instantly.

### 9.9 Reports from the apps (R100)

The iOS, Android and web apps offer **Report** on a stream or a person only on
a server that says it takes reports ([docs/103](103-report-and-block.md) D19).
That is one relay switch, and **the relay cannot see whether anyone reads what
it collects**, so turn it on only together with the rest:

1. `gawk-admin` installed and scanning this fleet (§9.2), with a reporter
   hash key. Its leader pulls every pod's report queue from
   `GET /internal/admin/reports` on the ops listener every 15 s. Without the
   key it refuses reports (they stay on the relay for 24 h) and the portal
   says so in a banner:

   ```sh
   kubectl -n gawk create secret generic gawk-admin-report-hash \
     --from-literal=key=$(openssl rand -hex 32)
   ```

   ```yaml
   # gawk-admin values
   reports:
     hashKeyRef: {name: gawk-admin-report-hash, key: key}
     repage: 1h            # how often an unacknowledged, live incident re-pages
   ```
2. A webhook that delivers `report.received` (§9.5) to someone who will
   look. Unacknowledged incidents re-page every hour (`report.reminded`)
   while their target is live.
3. Then the relay:

   ```yaml
   reports:
     enabled: true        # GAWK_REPORTS; needs metrics.enabled (the ops listener)
     ratePerSession: 5    # reports a minute per session (default)
     ratePerIP: 20        # reports an hour per address (default)
   config:
     termsUrl: "https://gawk.example.com/#/terms"   # optional; GAWK_TERMS_URL
   ```

With `reports.enabled` and no `gawk-admin`, reports are acknowledged to the
reporter and dropped from the relay's memory after 24 hours, unread. Each pod
keeps at most 1 000. `gawk_reports_queued_total` and
`gawk_reports_dropped_total{reason}` say what the queue did.

`config.termsUrl` is independent: it advertises your terms to the native
apps, which link them from your server's page. Either knob makes the relay
send its identity on every viewer and room session; with both off those
sessions are unchanged.

**What a report holds.** The reporter's room nickname and address reach
`gawk-admin` over the ops listener. `gawk-admin` keeps a keyed hash of the
address, never the address, and keeps the nickname, the category and the note
with the incident. No event or webhook carries an address, the reporter's
nickname or the hash. A report never carries frames or audio, and never the
reported person's address: **Remove and ban** reads that from the relay at the
moment you act and writes it into the ban alone (docs/103 D15).

## 10. Rooms (R42)

Optional, **off by default**, and off is byte-identical to a relay without
the feature ([`docs/44`](44-rooms.md) D17). A room is a collection of
broadcasts people join as participants: multi-POV watching with a roster.
The media path is untouched; a room is control-plane state.

Turn it on in the relay chart:

```yaml
rooms:
  enabled: true
  emptyGrace: "60s"        # keep longer than a client reconnect interval
  maxRooms: 10
  maxBroadcasts: 4
  maxParticipants: 50
```

That renders the `Room` CRD (kept on uninstall, like `Ban`), the room
knobs, and — in cluster mode — a Role that lets the pods write `Room` CRs
and read the Secrets static rooms reference. Dynamic rooms need nothing
else: a broadcaster mints one from the broadcaster page (or
the native broadcasters' Room row), viewers type the six-character code into the
same join box a broadcast code goes in.

**The room creation secret is gone** (removed 2026-12-30). Relays used to
take `-room-create-secret` (`GAWK_ROOM_CREATE_SECRET`, chart
`rooms.createSecret`/`createSecretRef`), which refused a new room or call
without it. If you set it, an upgrade changes two things:

- Anyone who can stream to your relay can now create rooms, and, with
  `rooms.calls.enabled`, start calls. `config.publishSecret` is the gate
  that remains: **set it before you upgrade** if creation should stay
  limited to people you invited. `rooms.maxRooms` bounds how many rooms
  exist.
- A relay started with the `-room-create-secret` **flag** refuses to start
  ("flag provided but not defined") until you remove it. The
  `GAWK_ROOM_CREATE_SECRET` variable and the two chart values are ignored
  **without a warning**, so remove them yourself; a Secret that
  `createSecretRef` named is no longer read and can be deleted.

Joining a room never needed the secret, and static rooms, their attach
secrets and creator tokens work as before.

**Whoever holds a room's code can see who is in it without joining**
(R91, [`docs/95`](95-calls.md) §5.9): the app's call lobby and its
after-call screen look at the room first, through
`CONNECT /room/{code}/peek`. They are shown the participant count, up to
24 nicknames, and whether the room has cameras and voice; never a
broadcast ID. Nobody in the room is told, and a room is not kept open by
being looked at. It comes with rooms and has no switch; `rooms.peeks`
bounds it (50 looks at one room, 8 from one address on a pod). An app
talking to a relay older than this joins directly, as before.

**A room with cameras can ask before people join** (R97,
[`docs/100`](100-ask-to-join.md)). The link then gets someone to the
lobby; they ask with a name, and anyone in the room lets them in. A call
asks when its creator ticks "Ask before people join" on the start card,
which the app shows only with the app chart's `askToJoin: true`
(`config.js`). A static room asks when its CR has `spec.askToJoin: true`
(or `askToJoin: true` in its `-rooms-file` entry) and `spec.cameras`; people
who join with its attach secret walk in and may switch it off and on, and
remove someone. The portal shows the setting but does not change it: edit
the CR. A static room's let-in passes last one open period: once it has
been empty for `-room-empty-grace` plus 15 s, everyone let in asks again.
The relay serves it with rooms and has no switch; `rooms.knocks` bounds
it (10 people waiting at one room, 4 knocks from one address on a pod,
ten minutes before an unanswered knock ends). In cluster mode the
"Share from the desktop app" handoff and a companion's reconnect after a
pod restart need an explicit `-resume-token-key`, as cameras do.

**A static room** is a `Room` CR with a stable slug. The recipe by hand:

```bash
kubectl -n gawk create secret generic room-tuhisroom --from-literal=attachSecret=$(openssl rand -base64 18)
kubectl -n gawk apply -f - <<'EOF'
apiVersion: gawk.ioio.fi/v1alpha1
kind: Room
metadata: {name: tuhisroom}
spec:
  kind: static
  displayCode: TuhisRoom
  displayName: "Tuhis' room"
  attachSecretRef: {name: room-tuhisroom, key: attachSecret}
EOF
```

It is reachable at `https://<app>/#/room/TuhisRoom` on both pods the
moment it exists; the first participant's pod becomes its home. Anyone
with the link may watch; attaching a broadcast needs the attach secret
(the key field in the broadcaster page's Room panel, or in the native
broadcasters'). Deleting the CR ends the room
everywhere with close code 4007. With `gawk-admin` installed and its
`rooms.enabled=true`, the portal's Rooms page does all of this — create,
rotate the attach secret (shown once), end a dynamic room — but read
[§9.7](#97-what-a-portal-compromise-yields)'s Secrets caveat in the admin
chart's `rbac.yaml` first.

**Without Kubernetes** (`docker compose`, a bare binary) static rooms come
from `-rooms-file` / `GAWK_ROOMS_FILE`: a JSON array of
`{"code": "TuhisRoom", "displayName": "…", "attachSecret": "…",
"maxBroadcasts": 4, "maxParticipants": 50}`, reloaded on change and on SIGHUP exactly like
`-moderation-source=file`. Dynamic rooms are in-memory there and do not
survive a restart.

Observability: `/statusz` gains a `rooms` section keyed by the same HMAC'd
handle broadcasts use (never the code), `gawk_rooms_live{kind}`,
`gawk_room_participants{room}`, `gawk_room_attachments{room}` and
`gawk_room_proxied_sessions`; telemetry sessions carry the room key so the
R31 UI can list a room's sessions. Room codes are joinable secrets: they
appear in no log at Info and no `/statusz`. They do appear in webhook
deliveries about a room ([§9.5](#95-webhooks), docs/52 D9) and in
`gawk-admin`'s room reads.

**Reading rooms from your own software** — which rooms are live, who is in
one, what is attached, and a join link to post — is
`GET /api/v1/rooms` and `GET /api/v1/rooms/{name}` on `gawk-admin`, for an
operator or a `rooms-reader` service identity
([§9.8](#a-service-identity-for-a-bot)). The roster lives only on the room's
home relay pod, so `gawk-admin` reads it from each pod's ops listener
(`/internal/admin/rooms`, the same credential-gated surface the broadcasts
view uses) behind a 2-second cache.

### 10.1 Cameras in a room (R89)

Optional, **off by default** on the relay and in each room
([`docs/93`](93-room-cameras.md)). `rooms.cameras.enabled` in the relay chart
gives no room cameras: it allows a room to be created with them.

**Before you turn it on:**

- **With `config.clusterMode`, set `config.resumeTokenKey(Ref)`.** Every
  pod derives the camera ticket key from it. `config.publishSecret` is not
  enough, because every broadcaster holds it and could forge a ticket to
  watch any room's cameras; the chart and the relay refuse to start
  without the key. A single pod without it uses a random key per process,
  which is all one pod needs.
- **Upgrade every relay pod first.** A pod older than R89 knows nothing
  of tickets and serves a camera's viewers without checking them, so turn
  `rooms.cameras.enabled` on only once the whole fleet runs an R89 build
  (in practice: roll out the release, then flip the value in a second
  rollout).

- **A dynamic room** has cameras when its creator ticks **With cameras**.
  The setting is fixed for the room's life.
- **A static room** has cameras when its Room CR says `spec.cameras: true`:
  from the **Cameras** checkbox on the portal's create form, from the
  **Voice and cameras…** dialog on the room's row, from `"cameras": true`
  in `-rooms-file`, or from a bot through `rooms-manager`
  (`POST /api/v1/rooms` with `"cameras": true`). An operator switches it
  with `PUT /api/v1/rooms/{name}/cameras` and `{"cameras": true}` or
  `false`. The relay acts on the change at once: **switching cameras off
  ends every camera that is on in the room** and every session watching
  one. Switching them on starts nobody's camera.

**Size the relay's caps for cameras.** A camera counts toward
`config.maxBroadcasts`, which is 5 by default and cluster-wide with
`config.clusterMode`, and each person watching one toward
`config.maxSubscribers` (per broadcast) and `config.maxTotalSubscribers`. At
the defaults a relay holds one stream and four cameras, whatever
`rooms.cameras.maxPerRoom` says. For rooms of eight cameras beside four
streams, set `config.maxBroadcasts` to at least 12 per such room. A camera
the cap refuses shows its owner "Couldn’t connect your camera to the
server."

A camera is a broadcast. In the portal's Broadcasts view it is labelled
**Camera**, names its room and has no Watch link, because a camera plays
only for the people in its room: to look at one, join the room. Killing a
camera ends it for the room, and that participant cannot turn a camera on
again in that room session.

In events a camera's `broadcast.*` events carry `"kind": "camera"` in
`data`; a stream's carry no `kind`. A consumer that announces streams must
skip them (see [§12.6](#126-a-direct-subscriber)).

**Turn screening on before cameras** if you screen streams
([§13.8](#138-cameras-are-screened-too)), and read the terms: the bundled
terms cover cameras from version `2026-11-29`; if you serve your own
(`termsUrl`), revise them to cover cameras and to say they are screened.

### 10.2 Calls (R91)

Optional, **off by default** ([`docs/95`](95-calls.md)). A call is a
dynamic room with cameras, and voice where the bridge is installed
([§15](#15-room-voice-through-mumble-r79)), created with no broadcast:
**Start a call →** on the start page.

Turn it on in both charts:

- relay: `rooms.calls.enabled: true`. It needs `rooms.enabled` and
  `rooms.cameras.enabled` ([§10.1](#101-cameras-in-a-room-r89)); the chart
  refuses to render without them.
- app: `config.startCalls: true`. The app cannot ask the relay, so without
  it the link is not shown, and with it but no calls on the relay, the
  link's request is refused.

**Set `config.publishSecret`** on a relay that is not private. A call
starts with no broadcast, so the publish secret is what gates it. Without one, anyone who
reaches the relay can open `rooms.calls.maxPerIP` calls (default 2) of
`rooms.cameras.maxPerRoom` cameras each. That cap is per pod and exact
only with `service.externalTrafficPolicy: Local`; `rooms.maxRooms` bounds
the fleet.

Each camera in a call is a broadcast: size `config.maxBroadcasts` as
§10.1 says.

With voice, the bridge locks the call's temporary Mumble channel to the
call before any audio goes there. Someone already in the channel, or
listening to it, before the lock stays and is shown in the call's people
list.

## 11. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Viewer shows "connecting" forever; `gawk-echo` also fails | UDP is not reaching the pod. Check the LoadBalancer has an external IP, DNS points at it, and no firewall blocks UDP on your port |
| Works on your LAN, not from outside | Outbound UDP to non-443 blocked upstream — try `service.port: 443` |
| Browser console shows a certificate error on the WebTransport session | The relay certificate is not publicly trusted, or its name does not match `relayUrl`. `kubectl -n gawk get certificate` |
| Relay logs `origin rejected` | `config.allowedOrigins` does not contain the app's origin, scheme included |
| Every viewer has to paste a relay URL | `config.relayUrl` is unset on the app chart |
| Broadcaster is asked for a secret it does not have, or is refused | `requirePublishSecret` and the relay's `publishSecret` disagree |
| `helm upgrade` refuses with a replicas error | `replicas > 1` without `config.clusterMode: true` |
| Reconnect storms fail with rate-limit errors after a rollout | `config.trustedCidrs` missing in cluster mode |
| Relay logs `config.resumeTokenKey` = `<set:derived-from-publish-secret>` | `resumeTokenKeyRef` not set — see [§6](#6-single-node-vs-cluster-mode) |
| Portal answers 401 `idp_unavailable` on every request | The identity provider is unreachable and discovery has not resolved yet — see [§9.3](#93-the-identity-provider). `/readyz` says so too |
| Portal pods never go Ready | Postgres unreachable, or the schema is older than the binary's minimum — check the migration hook Job's logs |
| `gawk-admin` renders no Ingress and `helm` refuses the upgrade | `ingress.enabled` without all three of `oidc.issuer` / `oidc.clientId` / `oidc.audience` |
| `helm` refuses to render `gawk-admin` at all, naming `postgres.dsn` | Neither connection form is set. The chart does not create a database — [§9.1](#91-prerequisites-beyond-2) |
| `helm install gawk-admin` fails on the `-migrate` Job and nothing rolls | The database is not reachable yet (or does not exist). That is the pre-install hook doing its job; `kubectl -n gawk logs job/gawk-admin-migrate` |
| An IP ban blocked everybody | `service.externalTrafficPolicy: Cluster` — every publisher shared a node IP. [§9.4](#94-ip-bans-need-externaltrafficpolicy-local) |
| `kubectl get bans` says the resource type is unknown | The relay chart's `moderation.enabled` is off, so the CRD was never installed |
| A killed broadcaster came straight back | The kill cooldown elapsed, or the ban was on the ID and they minted a new one — [§9.4](#94-ip-bans-need-externaltrafficpolicy-local) |
| Guests on a paired PoP's LAN are never offered the switch | `service.externalTrafficPolicy: Cluster` — home sees node IPs, not the venue's address ([§14.1](#141-what-it-needs)); or the PoP's `guests.autoSwitch` is off |
| `helm` refuses the relay chart naming `pops.enabled` | It needs `config.clusterMode: true` ([§14](#14-pop-relays-r74)) |

Two starting points when something is stranger than the table:
[`docs/gotchas.md`](gotchas.md) is the consolidated list of things that have
already cost someone a debugging session, and [docs/13](13-observability.md)
maps metric signatures to causes.

Still stuck, or something here is wrong or missing? Open an issue — a
self-hosting report is a genuinely useful bug, since the reference deployment
cannot exercise every cluster shape.

## 12. The event bus (NATS) — R50

Optional, off by default, and off is byte-identical to a deployment without
it. Turn it on when you want something other than a human refreshing the
portal to know what the fleet is doing: the relays publish a broadcast
starting, a room opening, a person joining, a stream attaching — the moment it
happens — and `gawk-admin` consumes them into its Events view. Nothing polls.

**gawk does not ship NATS.** Same posture as Postgres (§9.1): the charts do
not own a stateful thing's upgrade story. Install it yourself, once.

### 12.1 Install NATS with JetStream

```sh
helm repo add nats https://nats-io.github.io/k8s/helm/charts/
helm upgrade --install nats nats/nats -n gawk \
  --set config.jetstream.enabled=true \
  --set config.jetstream.fileStore.pvc.size=5Gi
```

That is a single-server JetStream with a PVC. Clustering, TLS and
authentication are NATS's own documentation, not gawk's — but the two accounts
below are the part that matters here.

### 12.2 Two users, scoped

Give each side exactly what it needs, in your NATS config or operator setup:

- **The relays**: publish on `gawk.>` and nothing else. A compromised relay can
  then publish noise; it cannot read the stream or reconfigure it.
- **`gawk-admin`**: the JetStream API and consume permission on the one stream.
  It creates `GAWK_EVENTS`, owns its retention and runs the durable consumer.

```
authorization {
  users = [
    # subscribe _INBOX.> even though the relay only publishes: see §12.5.
    { user: gawk-relay, password: "…", permissions: { publish: ["gawk.>"], subscribe: ["_INBOX.>"] } }
    # $JS.ACK.> is not part of $JS.API.> and is not optional: see §12.5.
    { user: gawk-admin, password: "…", permissions: {
        publish: ["$JS.API.>", "$JS.ACK.>"], subscribe: ["_INBOX.>", "gawk.>"] } }
  ]
}
```

With NKey/JWT credentials instead, put each `.creds` file in a Secret and point
the charts at it:

```sh
kubectl -n gawk create secret generic gawk-relay-nats --from-file=user.creds=./relay.creds
kubectl -n gawk create secret generic gawk-admin-nats --from-file=user.creds=./admin.creds
```

### 12.3 Point both charts at it

```yaml
# gawk-server values
eventbus:
  url: "tls://nats.gawk.svc:4222"
  credsSecretRef: { name: gawk-relay-nats, key: user.creds }

# gawk-admin values
eventbus:
  url: "tls://nats.gawk.svc:4222"
  credsSecretRef: { name: gawk-admin-nats, key: user.creds }
```

Order does not matter, and neither does NATS being up. A relay publishing
before the stream exists drops and counts; the portal's elected leader creates
the stream as soon as it can reach NATS, retrying until it can. A bus that is
down, misconfigured or refusing the credential never stops the portal itself
from serving — moderation does not depend on the feed.

**One upgrade does have an order: the one that brings cleartext event
subjects** ([docs/52](52-event-contract.md) D9). With the bus on, upgrade
`gawk-admin` **before** `gawk-server` for that release. An older portal reads
the HMAC'd key from the event's `subject`; a newer relay puts the raw
broadcast ID or room code there, so every activity row the old portal ingests
in between stores the raw identifier as its key — and nothing rewrites those
rows once the portal catches up. The other order is safe: a newer portal reads
the key from `data`, which older relays have always sent. This release changes
no CRD, so it does not conflict with §9.2's relay-first rule. With GitOps
applying both charts at once, suspend the relay's release until the portal has
rolled, or accept a short window of mis-keyed activity rows.

### 12.4 Is it alive?

- `GET /api/v1/relays` has a `bus` section: last message and sequence gaps per
  publishing pod, and the stream's own state.
- On a relay: `gawk_eventbus_published_total` climbing, and
  `gawk_eventbus_dropped_total{reason}` not. The reason names the half that is
  broken: `publish` is the stream (missing, or refusing the message),
  `disconnected` is the connection (NATS unreachable, or a credential it does
  not accept yet), `queue_full` is a relay busier than its bus.
- Neither side gives up. A relay or portal with `eventbus.url` set keeps
  retrying for as long as the process lives, so a bus that was down, or a
  grant that landed late, needs no restart. Recovery is `event bus connected`
  in the log (`event bus reconnected` if the connection had been up before,
  and `event bus re-dialled` if the client had to be rebuilt) — grep for
  `event bus` and read the story, rather than for one exact line.
- From a shell with a subscribe credential:

```sh
nats sub 'gawk.>'
nats stream info GAWK_EVENTS
```

NATS subjects carry the fleet's HMAC'd keys only, so a `nats sub` listing shows
no joinable identifier. **Payloads carry raw broadcast IDs and room codes** —
and so does each event's CloudEvents `subject` — the same tier as the `Room`
and `Ban` CRs, so the bus is internal infrastructure and must never be routed
publicly. No IP address is ever published.

### 12.5 A bus you already run

The recipe above is the simple case: a NATS installed for gawk, users in a
config file, the portal creating its own stream. A shared bus usually looks
different, and both differences are chart values rather than forks.

**Client certificates instead of credentials.** A NATS with
`verify_and_map: true` takes the client certificate's subject DN *as* the
username — there is no password or `.creds` file anywhere, and renewal changes
nothing because the DN does not change. Issue one certificate per workload from
the bus's own CA (never a public issuer), grant the DN in the server's
`accounts`, and point the charts at the Secret:

```yaml
# gawk-server values                # gawk-admin values
eventbus:                           eventbus:
  url: "nats://nats.nats.svc:4222"    url: "nats://nats.nats.svc:4222"
  tlsSecretRef:                       tlsSecretRef:
    name: gawk-server-nats-tls          name: gawk-admin-nats-tls
```

`nats://` is correct even for a TLS-only bus: the client upgrades from the
server's INFO, TLS is not implied by the scheme. The same Secret's `ca.crt`
verifies the server, so a private CA needs no other wiring. `tls.crt` /
`tls.key` / `ca.crt` are cert-manager's names and the chart's defaults; override
`tlsCertKey` / `tlsKeyKey` / `tlsCAKey` if yours differ.

The permissions each identity needs, and the one that is easy to miss:

| Identity | publish | subscribe |
|---|---|---|
| relay | `gawk.>` (or your `subjectPrefix`) | `_INBOX.>` |
| portal, `manageStream: true` (the default) | `$JS.API.STREAM.>`, `$JS.API.CONSUMER.>`, `$JS.ACK.>` | `_INBOX.>` |
| portal, `manageStream: false` | `$JS.API.STREAM.INFO.<stream>`, `$JS.API.CONSUMER.>`, `$JS.ACK.>` | `_INBOX.>` |

The two portal rows differ because the default creates the stream — that is a
`STREAM.CREATE`, and a `STREAM.UPDATE` on every restart after a limit changes —
while `manageStream: false` only binds one by name. §12.2's simpler recipe
grants the whole `$JS.API.>` and covers both.

Three of these are easy to leave out, and all three fail as silence rather
than as an error:

**`subscribe: _INBOX.>` is required even for the relay, which only publishes.**
A JetStream publish acknowledgement comes back over a reply inbox; without it
the publish does not fail, it hangs — and the relay, which never waits on the
bus, simply counts drops.

**`publish: $JS.ACK.>` is required for the portal.** Acking a message is a
publish to the reply subject JetStream put on it, and that subject is *not*
under `$JS.API.>`. Without the grant every message is redelivered until
`maxDeliver` gives up. Ingest deduplicates, so nothing is written twice and
nothing looks wrong in the portal — the consumer simply never makes progress.

**`publish: $JS.API.STREAM.INFO.<stream>` is required with `manageStream:
false`.** Binding a stream by name is a `STREAM.INFO` request. A portal that
may create streams gets this inside a wider grant; one that may not needs it
named, or it waits forever for a stream it can see perfectly well.

**Streams declared elsewhere.** If your JetStream objects are reconciled from
git (NACK `Stream` / `Consumer` CRs, say), the portal must not create them: such
a deployment grants workloads no JetStream API at all, so the portal would
retry forever against a permission it will never be given. Turn its management
off and name what exists:

```yaml
eventbus:
  manageStream: false
  stream: GAWK_EVENTS
  consumer: gawk-admin
```

It then binds and consumes, with the delivery rules your CR declares —
`maxBytes` and `replicas` are ignored, because they describe a stream the chart
is no longer creating. The stream needs `subjects: ["gawk.>"]` (matching
`subjectPrefix`) and a `maxAge` that is your catch-up window; the consumer
wants explicit acks and, on a memory-backed bus, a `deliverPolicy` you have
thought about — a restart that loses cursors replays whatever the stream still
holds, which is safe here because ingest deduplicates on the event id, but it
is not free.

### 12.6 A direct subscriber

You can give a third consumer — a bot, a dashboard — its own NATS user with
subscribe-only permission on a filter such as `gawk.room.>`, without involving
`gawk-admin` at all. Know what you are granting: the same visibility the
portal's own consumer has for those subjects, raw room codes included. It is
your grant to make; make it deliberately.

A consumer that announces streams ("X started streaming") from
`broadcast.started` must skip an event whose `data.kind` is `camera`, or it
announces every camera someone turns on in a room
([§10.1](#101-cameras-in-a-room-r89)). Every `broadcast.*` event of a camera
carries the kind, so no start has to be remembered; a stream's events have
no `kind` at all. Treat a `kind` you do not know as "not a stream". The
announcer is not part of this repository: nothing here filters for it.

### 12.7 Turning it off

Unset `eventbus.url` on both charts. The portal's room sweep resumes, activity
events stop, and the stream can be deleted at your leisure. Nothing else
changes — which is the point of it being optional.

## 13. Automatic content screening (R40)

Optional, **off by default**, and when you install it, it starts in
**`observe` mode, which pages no one**. [`docs/71`](71-content-flagging.md)
is the design; this section is what an operator has to do.

What it gives you: `gawk-sampler` looks at every live broadcast's latest
keyframe every few seconds and scores it with NudeNet's nudity detector. A
**sustained** explicit signal (four of the last six samples over the
threshold, by default) raises a **content flag** in `gawk-admin`: the
broadcast is pinned to the top of the portal and your webhook pages you, and
keeps re-paging every 10 minutes until somebody acknowledges it. You judge by
joining the broadcast live (the portal's Watch link) and act through the
portal's kill and ban. Frames are never stored anywhere — not on disk, not in
a log, not in the flag — only scores and times.

What it is honest about: a nudity detector detects skin, not legality, and
game footage is full of it. That is why it ships in `observe` mode, and why
the thresholds are calibrated on your own traffic before it pages anyone
(§13.5). What it does **not** do: report anything to any authority. R40 stops
at flag, kill and ban; reporting is the operator's own business, and nothing
in gawk files or prepares a report.

### 13.1 Prerequisites

- **`gawk-admin`** (§9) — it is the only actuator; the sampler cannot kill.
- **A webhook that delivers `content_flag.raised`** (§9.5). This is not a
  recommendation: with no pager, the sampler **samples nothing** in `flag`
  mode, the portal shows a banner, and
  `gawk_sampler_paused{reason="no_flag_route"}` is `1`. Detecting without
  anyone to tell is worse than not detecting
  ([`docs/71`](71-content-flagging.md) §1, D12).
- **CPU**: one sample per broadcast every 5 s, CPU only. Two replicas is the
  default; if `gawk_sampler_interval_effective_seconds` climbs above twice
  the 5 s target, add replicas (§13.4).
- **Database room**: stored samples land in `gawk-admin`'s Postgres (30 days
  by default, and only samples above a 0.3 floor). Watch
  `gawk_admin_screening_samples_bytes` on a small volume.

### 13.2 Turn it on, in this order

1. **The relay** — open the keyframe route with its own token, and tell
   broadcasters you screen:

   ```yaml
   # gawk-server values
   screening:
     tokenSecretRef: {name: gawk-screening, key: token}   # or token: "…"
     notice: true
   ```

   The token must differ from the admin API token (the relay refuses to start
   otherwise): the admin token reads publisher IPs, and the sampler never
   needs them. `notice: true` makes every broadcaster app — web, desktop and
   iOS — mark your server "Content screening" among its details in the
   server list (its tooltip: "This server automatically screens streams for
   explicit content."). Nothing shows on the broadcast screen, and no app
   marks a server that doesn't screen. It is a separate switch because the
   relay cannot see whether a sampler runs: turn it on when you install the
   sampler and off when you remove it. The bundled terms describe screening as something an operator
   *may* do; if you run custom terms, say it there yourself.

2. **`gawk-admin`** — the screening routes and the flagger role:

   ```yaml
   # gawk-admin values
   screening:
     enabled: true
   ```

3. **A service identity for the sampler** — a confidential client on the
   client-credentials grant, exactly as §9.8's bot recipe, with one role: the
   **`flagger`** client role of the `gawk-admin` client. `flagger` reaches
   exactly `POST /api/v1/content-flags`, `GET /api/v1/screening/targets` and
   `POST /api/v1/screening/samples` — it cannot kill, ban or read publisher
   addresses. Never give the sampler `operator`.

4. **The sampler**:

   ```yaml
   # gawk-sampler values
   adminUrl: http://gawk-admin.gawk.svc:8090        # the in-cluster Service
   oidc:
     issuer: https://idp.example.com/realms/gawk
     clientId: gawk-sampler
     clientSecretRef: {name: gawk-sampler-oidc, key: secret}
   relay:
     screeningTokenRef: {name: gawk-screening, key: token}   # the relay's token
   metrics:
     serviceMonitor: {enabled: true}
     prometheusRule: {enabled: true}
   ```

   ```console
   $ helm upgrade --install gawk-sampler oci://ghcr.io/tuhis/charts/gawk-sampler \
       --namespace gawk --values sampler-values.yaml
   ```

   The init container downloads NudeNet's weights at install time from
   NudeNet's own GitHub release, pinned by SHA-256 (`model.url`,
   `model.sha256`; the 640 model's pin is in the chart's values comments).
   **The weights are AGPL-3.0 and never in gawk's image**: you fetch and run
   them unmodified, which the licence permits
   ([`docs/71`](71-content-flagging.md) §8.1). A cluster without egress to
   GitHub mounts a volume holding the file instead (`model.volume`).

### 13.3 Is it working?

- Every sampler pod is `Ready` once its model has loaded and ffmpeg was
  found.
- `gawk_sampler_samples_total` rises on every pod that has broadcasts to
  screen, and `gawk_sampler_targets{state="screened"}` summed across the
  pods is your live broadcast count.
- In the portal, **Calibration** lists observed flags and replays stored
  samples; with any traffic at all, samples arrive within a minute.

### 13.4 Two alerts, and what to do about them

The sampler chart's `PrometheusRule` carries both:

- **`GawkSamplerIntervalStretched`** — the samplers cannot keep up, so every
  broadcast is sampled less often than the target. Nothing is skipped;
  everything is slower. Add replicas.
- **`GawkSamplerShardsMissing`** (critical, after 2 minutes) — a share of the
  fleet is **not being screened at all**. Each sampler pod screens a fixed
  share (`gawk-sampler-<n>` takes share `n`). If that pod was on a node that
  became unreachable, Kubernetes will **not** replace it on its own: a
  StatefulSet never runs two pods of one name, and the old one stays
  Terminating until its kubelet answers. A plain `kubectl delete pod` does
  nothing. Do one of:

  ```console
  $ kubectl -n gawk delete pod gawk-sampler-<n> --grace-period=0 --force
  $ kubectl taint node <node> node.kubernetes.io/out-of-service=nodeshutdown:NoExecute
  ```

  The portal shows the same as a banner.

### 13.5 From `observe` to `flag`

In `observe` mode the sampler does everything except page: flags are
recorded as **observed** (never pinned, never re-paged, never killed), and
each one emits a low-priority `content_flag.observed` event that reaches only
a webhook whose filter names it — point one at a quiet channel if you want to
join live while the trigger is on screen. Let it run on real traffic (the
reference deployment's bar: at least 100 broadcast-hours over at least 20
games), then use **Calibration** to replay candidate thresholds over the
stored samples, and pick one with fewer than one would-trip per 100
broadcast-hours. Set it, then switch:

```yaml
# gawk-sampler values
config:
  mode: flag
  threshold: 0.8       # what your replay chose
```

Test the pager first with the portal's webhook **Test** button
(`POST /api/v1/webhooks/{name}/test`): a real flag's page is the same
delivery.

### 13.6 Judging a flag: the moderation timeline

Every broadcast row, every pinned flag and every observed flag in
**Calibration** links to **Timeline**: the broadcast's screening history on
one time axis — its publisher sessions, a score bar per time bucket, a strip
per detector label, its incidents and the moderation events — with a
**pattern** (isolated, flicker, sustained, recurring) and a suggested
decision. The levels it draws are the ones in force: the floor and the
threshold each session's sampler reported, and the portal's own critical
level ([`docs/72`](72-moderation-timeline.md) §4).

The panel beside it acts on one incident at a time, in two steps: **Look**
(Watch & acknowledge, which opens the stream and stops the re-pages) and
**Decide** — **Not a violation**, with a reason and how long to mute
re-flagging (until this episode clears, the mute period, or the rest of the
publisher session), or **Violation**, which ends the broadcast with the ban
length in the same form. A suggestion only pre-selects a choice; nothing on
the page acts by itself. On a phone the panel is a bar at the bottom of the
screen.

Two things change in what pages you: a score that flickers around the
threshold is **one incident** — it pages once, and its row says how many
times it tripped — and a flag on a broadcast whose earlier flag someone
acknowledged or dismissed is marked **returned after review**, in the portal
and as `returnedAfterReview: true` on the `content_flag.raised` webhook, so
your pager can route it at a higher priority.

### 13.7 The knobs worth knowing

All of them are documented in the charts' `values.yaml`; the full table is
[`docs/71`](71-content-flagging.md) §5. The ones you are likely to touch:

| Chart | Value | Default | What |
|---|---|---|---|
| sampler | `replicas` | `2` | Pods; each screens a fixed share. Changing it reshuffles every broadcast and resets its window — do it deliberately, never autoscale. |
| sampler | `config.threshold` / `window` / `windowHits` | `0.8` / `6` / `4` | When a window trips (until your calibration says otherwise). |
| admin | `screening.contentFlag.repage` | `10m` | Re-page cadence for an unacknowledged flag. |
| admin | `screening.contentFlag.mute` | `30m` | How long Dismiss mutes a broadcast. |
| admin | `screening.contentFlag.deadline` | `off` | Kill a broadcast whose flag nobody acknowledged within this long. |
| admin | `screening.contentFlag.autoKill` | `off` | Kill without a human on a very strong signal, e.g. `score>=0.9,hits>=10/12`. The page still goes out. |
| admin | `screening.sampleRetention` | `30d` | How long calibration data is kept. Flag-mode flags are the audit trail and are never pruned. |
| admin | `screening.contentFlag.rejoin` | `10m` | A clear of an unacknowledged flag is held this long; a re-trip inside it is the same incident and does not page again. `off` resolves every clear at once. |
| admin | `screening.criticalScore` | `0.7` | The moderation timeline's top band and its 24-hour ban suggestion. It flags nothing. |
| admin | `screening.sustainedAfter` | `3m` | How long a run above the threshold lasts before the timeline calls it sustained. |

### 13.8 Cameras are screened too

A room camera (R89, [§10.1](#101-cameras-in-a-room-r89)) is sampled like any
broadcast, **in the same mode and with the same threshold, window and
labels as streams**. There is no camera-specific knob. The relay tells the
sampler which broadcasts are cameras, and the label follows the flag:

- a camera's flag says **Camera** in the portal and has no Watch link
  (join its room to look);
- `content_flag.raised` and `content_flag.observed` carry
  `"kind": "camera"` in `data`, and their summary says "camera";
- `GET /api/v1/content-flags?kind=camera` (or `kind=stream`) lists one kind;
- a **Calibration** replay reports the cameras' share of its result
  ("Of which cameras");
- each sampler exports `gawk_sampler_samples_by_kind_total{kind}` and
  `gawk_sampler_window_trips_total{kind}`, `kind` being `stream` or
  `camera`.

The model was calibrated on game streams. **How often it false-flags faces
has not been measured** ([`docs/93`](93-room-cameras.md) §11), so before you
turn cameras on while screening in `flag` mode with a deadline or an
auto-kill policy, run with cameras for a while and read the camera share of
a replay at your threshold. If cameras trip far more often than streams,
the choices today are to keep those two automatic kills off or to keep
cameras off; cameras cannot yet have a threshold of their own.

The sampler, the relay and `gawk-admin` may be upgraded in any order: a
component that predates R89 neither sends nor needs the kind, and a camera
it screens is flagged without the label. A `gawk-admin` older than R89
refuses a body that carries the kind; a newer sampler resends such a flag
or batch without it, and logs "gawk-admin refused the kind field" once.

A room you trust — a **static room with an attach secret** — can be exempted
from screening in the portal's Rooms view. That exempts the room's attached
streams, not its cameras: a camera is not an attachment. Open and dynamic rooms cannot be:
anyone could join them, so exempting one would hand an abuser an unscreened
lane.

## 14. PoP relays (R74)

Optional and **off by default** in both charts. A PoP is a `gawk-relay` a
host runs on a LAN (a party, a venue) and pairs with your fleet: the
party's streams stay on the LAN and cross the venue's uplink only while
someone outside watches, and your fleet's streams cross its downlink once.
The design, and what is still unverified, is
[`docs/76`](76-pop-relays.md) (status in §11.1).

### 14.1 What it needs

- **Cluster mode** on the relay. The chart refuses `pops.enabled` without
  `config.clusterMode: true`: the `Pop` CRs are the chart's only PoP
  source, and a PoP's reserved broadcast IDs are origin Leases.
- **`service.externalTrafficPolicy: Local`** on the relay, if guests'
  clients are to switch to the PoP by themselves. Home recognises a guest
  by comparing the session's remote address with the PoP's public address
  (IPv4 exactly, IPv6 on the /64); under `Cluster` the relay sees node IPs
  and never sends an offer. This is the same requirement as IP bans,
  [§9.4](#94-ip-bans-need-externaltrafficpolicy-local). Everything else
  works without it.
- **`gawk-admin`** ([§9](#9-gawk-admin--the-moderation-portal-r39)) to
  create PoPs and their pairing strings. A party wall is a static room, so
  it also needs `rooms.enabled` in both charts ([§10](#10-rooms-r42)).
- For the **named tier** (a publicly trusted `https://p-xxxxxx.<zone>:4433`
  that guests' phones open with no app and no prompt): cert-manager with an
  issuer for that zone, and external-dns running with **`--source=crd`**
  (the `DNSEndpoint` CRD installed) and allowed to write the zone. Without
  it, PoPs are pinned-only: guests join by an IP-literal link carrying the
  certificate hash.

### 14.2 Install, relay chart first

The relay chart renders the `Pop` CRD (kept on uninstall, like `Ban` and
`Room`) and the relays' Role on it; `gawk-admin` only writes `Pop` CRs.
So upgrade the relay chart first, then turn the portal's half on.

```yaml
# gawk-server values
config:
  clusterMode: true
service:
  externalTrafficPolicy: Local
pops:
  enabled: true
  uplinkLinger: "30s"    # an uplink leg's life after its last outside viewer
  offerDefer: "2s"       # how long a guest's session waits for the switch before home pulls the stream anyway
  demandTimeout: "5s"    # how long an outside viewer waits for a PoP to start forwarding
```

```yaml
# gawk-admin values
pops:
  enabled: true
  homeEndpoint: "api.gawk.example:4433"   # the relay's public host:port; a pairing string names it. Required
  pairingTtl: "72h"
  # The named tier. Both empty = pinned links only; set both or neither.
  dnsZone: ""                              # e.g. pop.gawk.example
  certIssuer: ""                           # Issuer/<name> or ClusterIssuer/<name>
  dnsTtl: "60s"
```

The portal's RBAC for `certificaterequests` and `dnsendpoints` rides
`pops.enabled`, so turning the named tier on later is a values change. The
issuer should use Let's Encrypt's 6-day `shortlived` profile: a revoked
PoP's certificate then expires on its own (docs/76 item 38).

A portal with `pops.enabled` against a relay that predates R74 still works;
its PoPs scrape answers 404 and the relay stays reachable.

### 14.3 Without Kubernetes

`-pops` with `-pops-file` / `GAWK_POPS_FILE` (not a chart value, like
`-rooms-file`) takes a YAML or JSON list:

```yaml
- name: lanparty                    # DNS-1123 label
  uid: 0b6f6c1e-3d9a-4c37-9a51-2b8f0f6d7e10   # a UUID; the PoP's offer handle
  displayName: "LAN party"
  credentialSHA256: "<64 hex: sha256 of the credential the PoP presents>"
  # optional: notAfter, revoked, uplink {maxMbps, maxStreams},
  # downlink {maxMbps, maxStreams}, limits {maxBroadcasts, maxDownlinkStreams},
  # guests {autoSwitch}, wall {roomCode}
```

The file is validated all or nothing, and unknown keys are refused. It
reloads on change and on SIGHUP and keeps the previous set on a bad
rewrite; a bad file at startup refuses to start, and a missing one means no
PoPs. There is no pairing string: the host gives the relay
`gawk-cred:<host:port>/<credential>` instead (`-pair` or its console).
Editing an entry's `credentialSHA256` ends that PoP's link. Reservations
on a single-pod home are in memory and are rebuilt when the PoP relinks.
Pairing tokens and the named tier need the Kubernetes path.

### 14.4 The host's side: `gawk-relay`

`gawk-relay` is a single binary for Windows, macOS and Linux, attached to
each `gawk-server/vX.Y.Z` release, and an image,
`ghcr.io/tuhis/gawk-relay`. It runs with no flags: it keeps its keys and a
rolling self-signed certificate in a state directory and opens a console at
`http://127.0.0.1:4480` (loopback only), which shows the join QR code and
link, what is live, health and pairing. `http://127.0.0.1:4480/app/` is the
web app for the host's own machine and needs no internet. The host pastes
the pairing string there, or passes it as `-pair`.

In a container, use host networking and keep the state directory:

```sh
docker run -d --network host -v gawk-relay:/data ghcr.io/tuhis/gawk-relay
```

Without `--network host`, LAN detection finds the container's bridge
address and the console is unreachable; without the volume, every restart
mints new keys and certificate hashes, and printed join links stop working.
Pass `-lan-address` when detection picks the wrong interface. The relay's
own flags are in [`gawk-server/docs/flags.md`](../gawk-server/docs/flags.md#gawk-relay).

---

## 15. Room voice through Mumble (R79)

Room participants click **Join voice** in a room and talk with the people in
a Mumble channel, from the browser, without Mumble software. People on
desktop Mumble clients see them as `Alice [web]`; the room shows who is in
the channel. It is three things working together: your own Mumble server
(gawk ships none), the `gawk-mumble-bridge` chart, and the relay's
`rooms.voice` values. Design: [docs/80](80-mumble-bridge.md).

### 15.1 What it needs

- **Rooms on** (`rooms.enabled`, [§10](#10-rooms-r42)).
- **A Mumble server (murmur 1.5 or 1.6)** the bridge pods can reach on TCP,
  set up for bridged users (docs/80 §5):
  - `autobanAttempts=0`, or a value well above a bridge pod's connection
    rate (the reference deployment runs 200, the bridge's default
    `maxVoiceSessions`, which keeps a per-address throttle on password
    guessing). Murmur bans an address after 10 connections in 2 minutes,
    and every bridged user connects from a bridge pod's address, unless you
    run gawk-mmproxy ([§15.6](#156-real-addresses-in-mumble-r88)).
  - `users` sized for native **plus** bridged users (plus one observer per
    voice room in observer mode, below). At the cap the bridge closes the
    newcomer with "the Mumble server is full" and counts it.
  - Leave `username` unset, or allow spaces and brackets in it. The rule in
    murmur's sample ini does not, and bridged users then get `Alice_[web]`.
  - An access token for the bridge (`mumble.accessToken`), and an ACL
    granting the group `#<token>` **Enter** (and **Speak**) on every
    channel a room maps to, plus **MakeTempChannel** on the parent channel
    dynamic rooms' temporary channels go under (`mumble.tempParent`).
  - **Treat the access token as a password.** Any Mumble client can send
    access tokens (Server → Access Tokens), and one that sends the bridge's
    gets every grant `#<token>` holds, past a channel's `@all` deny
    included. Generate it (`openssl rand -hex 16`); never use a name such as
    the bridge's, which anyone on the server can read from a bridged user's
    client version.
  - **A channel with its own deny needs its own entry.** An entry on the
    root reaches only channels that inherit it; a channel that denies
    `@all` **Enter** (an invite-only channel) overrides the inherited grant,
    so put the `#<token>` entry on that channel, after the deny.
  - A **Mumble ban of a bridged user bans the bridge pod's address**, and so
    every gawk user on that pod. Kick bridged users; ban them in gawk.
  - **A call's temporary channel is locked by the bridge itself** (R91,
    [docs/95](95-calls.md) D12). For a room with cameras, the connection
    that creates the channel sets an ACL on it: it denies `@all` Enter,
    Traverse, Speak, Whisper, TextMessage and Listen and grants them back to
    `#<token>`, so no one else on the Mumble server can walk in or listen
    from outside. You set nothing up for this. The parent needs what it
    needed before, **MakeTempChannel** and **Enter** for `#<token>`: murmur
    gives the creator of a temporary channel Write on it, and that is what
    the bridge sets the ACL with. It does need `mumble.accessToken`: without
    one there is no group to let back in, the channel stays open and the
    bridge logs it once per room. What stays visible to everyone on the
    server is the channel's name and the names of the people in it, and a
    murmur admin passes every ACL. The room says "Only people in this call
    can hear you" only after the bridge read the lock back; `/statusz` shows
    it per room (`privateRequested`, `privateSessions`). Rooms with voice
    and no cameras keep the open channel. Don't run calls on murmur
    1.6.870: it numbers every temporary channel the same, so two dynamic
    voice rooms at once collide there ([gotchas](gotchas.md)).
- **Murmur's Ice, recommended** (R85, [docs/89](89-mumble-ice-roster.md)).
  With it the bridge reads the roster from murmur's administration
  interface and no bot sits in your channels. Without it the bridge runs in
  **observer mode**: a visible Mumble user, `gawkBridgeBot` (numbered when
  there are several), in every voice room's channel, which is also what
  keeps a dynamic room's temporary channel alive. Ice mode needs:
  - **murmur 1.5, or 1.6.1001 or later.** 1.6.870 (1.6.x RC1) crashes when
    a registered callback is dead, so on it the bridge never registers one
    and the roster follows changes only every `mumble.ice.reconcile`
    (30 s); `/statusz` says `callbacks: "unsafe"`.
  - **`ice=` on the private network**, e.g. `ice="tcp -h 10.0.0.5 -p 6502"`,
    and **`icesecretwrite`** set. The bridge needs the write secret
    (callbacks are refused with the read one), and the write secret grants
    all of Ice's administration: kick, ban, ACLs. Ice sends it in clear
    text, so neither the port nor the secret may leave the private network.
  - **Murmur able to reach every bridge pod's IP** on the callback port
    (`mumble.ice.callbackPort`, 6503): murmur dials each pod to push roster
    changes. A murmur outside the cluster usually cannot reach pod IPs; such
    a setup is what observer mode is for. If murmur's side has a
    NetworkPolicy, let it out to the bridge pods on that port.
  - In Ice mode a dynamic room's temporary channel appears when its first
    gawk user joins voice, not when the room is created, so a native user
    cannot wait in it before then. Static rooms show their Mumble users as
    before.
- **A public DNS name and certificate for the bridge** (the browser opens
  a WebTransport session to it), and a second UDP LoadBalancer address.
- **One shared Secret** for the relay and the bridge: the link PSK and
  the ticket key, which both read, and the Mumble access token, which only
  the bridge reads:

  ```sh
  kubectl -n gawk create secret generic gawk-voice \
    --from-literal=psk="$(openssl rand -hex 32)" \
    --from-literal=ticketSecret="$(openssl rand -hex 32)" \
    --from-literal=mumbleToken="$(openssl rand -hex 16)"
  ```

  Both charts read these into environment variables, so a changed value
  reaches the pods only on a rollout. After rotating one, roll the bridge
  (`kubectl rollout restart`, or a changed `podAnnotations` value where a
  GitOps tool owns the release) and, for `psk` or `ticketSecret`, the relay
  too (`kubectl rollout restart`; its chart has no `podAnnotations`).
  Rotating `mumbleToken` means adding the new `#<token>` entries before the
  rollout and removing the old ones after it.

### 15.2 Install, bridge first

```yaml
# gawk-mumble-bridge values
relayUrl: https://relay.example.com:4433      # the relay's public URL, or its
                                               # in-cluster Service with
                                               # relayServerName set to the
                                               # certificate's name
allowedOrigins: [https://gawk.example.com, gawk://ios]   # the iOS app joins voice too (R94)
pskRef: {name: gawk-voice, key: psk}
ticketSecretRef: {name: gawk-voice, key: ticketSecret}
certificate:
  enabled: true                                # cert-manager, as for the relay
  dnsNames: [voice.example.com]
mumble:
  addr: mumble.example.com:64738
  accessTokenRef: {name: gawk-voice, key: mumbleToken}
  certSha256: "<murmur's certificate SHA-256>" # or caRef, for a CA-signed murmur
  tempParent: "gawk rooms"
  ice:                                         # leave out for observer mode
    addr: mumble-ice.example.internal:6502     # murmur's ice= endpoint
    secretRef: {name: gawk-voice, key: mumbleIceWrite}  # murmur's icesecretwrite
```

For Ice mode, add murmur's write secret to the shared Secret
(`--from-literal=mumbleIceWrite=…`, the value of `icesecretwrite`). With
`networkPolicy.enabled`, the chart lets in the callback port only from
murmur, which you name: `networkPolicy.murmur.callbackCidr` (murmur's
address), or `podSelector`/`namespaceSelector` for a murmur in the cluster.
It refuses to render with neither, rather than open the port to everyone.
It also lets the pods out to `networkPolicy.murmur.icePort`.

```sh
helm upgrade --install gawk-mumble-bridge oci://ghcr.io/tuhis/charts/gawk-mumble-bridge \
  -n gawk -f bridge-values.yaml
```

Point `voice.example.com` at the bridge's LoadBalancer address, then:

```yaml
# gawk-server values
rooms:
  enabled: true
  voice:
    enabled: true
    bridgeAddr: gawk-mumble-bridge-internal.gawk.svc:4444
    publicUrl: https://voice.example.com:4443/voice
    pskSecretRef: {name: gawk-voice, key: psk}
    ticketSecretRef: {name: gawk-voice, key: ticketSecret}
    serverName: voice.example.com              # the bridge certificate's name
```

The relay refuses to start with only part of `rooms.voice` set. With it
unset, nothing changes: no voice capability, no voice UI, no new route.

### 15.3 Which rooms have voice

- **A static room** gets voice from `spec.integrations.mumble` on its Room
  CR, from the portal's Voice dialog, from `"mumble": {"channel": "…"}` in
  `-rooms-file`, or from a bot through `rooms-manager`. The channel is a
  `/`-separated path below the root; `{}` is the root channel. Such a room
  is watched as soon as it exists, so its Mumble roster shows before anyone
  opens it.
- **A dynamic room** gets a temporary channel when its creator ticks
  **Voice** (`/room/new?voice=1`), up to `rooms.voice.maxRooms`; murmur
  removes the channel once the room has ended and everyone has left. Its
  name is `gawk <key>` by default, never the room code
  (`mumble.tempChannelTemplate`).
- **A call** ([§10.2](#102-calls-r91)) always asks for voice, and gets it
  under the same `rooms.voice.maxRooms` cap.

### 15.4 Is it working?

- The relay's `/statusz` room rows carry `voiceLive: true` and
  `voiceObserver: "available"` once the bridge watches the channel.
  `unavailable` with the bridge's `/statusz` failure counts names the reason
  (murmur unreachable, full, autobanned, a channel it may not enter).
- The bridge's `/statusz` says `roster: "ice"` or `"observer"`.
- **Ice mode**: nobody from the bridge is in Mumble except gawk users in
  voice. Every bridge pod's `/statusz` `ice` object should read
  `available: true` and `callbacks: "registered"`:
  - `available: false` with `reason` `ice_unavailable` (Ice unreachable),
    `ice_secret` (a wrong secret, or the read secret), `ice_protocol` (a
    murmur whose Ice answers the bridge does not understand) or
    `ice_server_ambiguous` (several virtual servers: set
    `mumble.ice.serverId`). Voice keeps working meanwhile; only the roster
    is missing, and no bot appears.
  - `callbacks: "unreachable"` is a **misconfiguration**: murmur cannot
    reach this pod's IP on the callback port, so the pod stopped
    registering after two tries and the roster follows changes every
    `reconcile` only. `nextProbeInMs` is when it tries once more (10
    minutes, doubling to 2 hours). Each try that fails can stall murmur
    for about 0.2 s if the address blackholes, which is why it backs off.
    Once fixed, restart the bridge pods to skip the backoff.
  - `callbacks: "unsafe"`: murmur 1.6.870, see 15.1. Upgrade murmur.
  - `lastEventAgeMs` and `lastReconcileAgeMs` show the push and the 30 s
    re-read working; `gawk_bridge_ice_reconcile_drift_total` counts re-reads
    that found something the push missed, and should stay near zero.
- **Observer mode**: in Mumble, a user named `gawkBridgeBot` sits in each
  mapped channel: the room's observer. It never speaks.
- **A call's private channel** (rooms with cameras): each room in the
  bridge's `/statusz` has `privateRequested`, and `privateSessions` beside
  `voiceSessions`; in observer mode the room's `observer` has `private`
  too. The room is private while the two session counts are equal on every
  pod. Someone on your Mumble server who got into the channel before the
  lock stays in it; the room's People list shows them, marked "Mumble",
  including one who only listens from another channel.
  The relay's `/statusz` row for the room says what the people in it are
  told: `voicePrivateRequested: true`, and `voicePrivate: true` while at
  least one of them is in voice and every voice session read the lock back.
- Metrics: `gawk_bridge_voice_sessions`, `gawk_bridge_observers`,
  `gawk_bridge_mumble_failures_total{reason}` on the bridge;
  `gawk_rooms_voice_live` and `gawk_room_voice_sessions` on the relay. In
  Ice mode also `gawk_bridge_ice_registered`, `gawk_bridge_ice_events_total`,
  `gawk_bridge_ice_reconciles_total{result}` and
  `gawk_bridge_ice_registrations_total{result}`.

### 15.5 What to expect

- **Rollouts**: a draining bridge pod tells its browsers to rejoin and they
  land on another pod within a second or two; Mumble users see a leave and a
  rejoin. In Ice mode a draining pod removes its callback first, so a
  rollout costs murmur nothing. A pod that dies without cleaning up (a lost
  node) can stall murmur once, for about twice `mumble.ice.callbackTimeout`
  (0.2 s), if its address blackholes.
- **Capacity**: one bridge pod delivered every frame to 25 users in one
  channel with three talking, on a shared 8-core machine; at 50 the loss was
  murmur → bridge (docs/80 §12.4). Murmur sends one copy of every frame to
  each bridged user; size its host for that.
- **Privacy**: gawk never records voice, but murmur or any Mumble client in
  the channel can, and native users' names and mute state are visible to
  everyone in the room. The voice panel says so.

### 15.6 Real addresses in Mumble (R88)

Without it, murmur sees every web user at their bridge pod's address. A
Mumble ban of one web user then bans everyone on that pod, and autoban
counts a pod as one client. `gawk-mmproxy` runs in your murmur's pod and
gives murmur each browser's own address instead: bans, autoban and an
admin's connection info then work for web users as they do for native ones.
Design: [docs/92](92-mumble-real-client-addresses.md); the module's
[README](../gawk-mmproxy/README.md) has the detail.

**What it needs:**

- **murmur in a Kubernetes pod you can edit, or a Docker Compose service.**
  The proxy must share murmur's network namespace. A murmur you only have a
  login to can't use it.
- **murmur listening on loopback**: `host=` blank, the default. `host=::`
  binds an IPv6-only socket the proxy's IPv4 dial can't reach.
- **A CNI that enforces NetworkPolicy** (Calico, Cilium, kindnet; not plain
  flannel). The proxy believes any header that reaches its port, and the
  header decides the address murmur sees, so the NetworkPolicy is the trust
  boundary. Without one, anything in the cluster could make murmur see any
  address: dodge a Mumble ban, or get someone else's address banned.
- **IPv6 browsers** need `::1` on the pod's loopback (Kubernetes' default).
- **The `privileged` Pod Security level on murmur's namespace**
  (`pod-security.kubernetes.io/enforce: privileged`): the init container
  adds `NET_ADMIN`. Under `baseline` or `restricted` the patched pod is
  rejected, and a murmur Deployment on `strategy: Recreate` is left with no
  pod at all. Run `kubectl apply --dry-run=server` before rolling it out.

**Install:**

1. Add the init container and the sidecar from
   `gawk-mmproxy/deploy/k8s/mmproxy-patch.yaml` to murmur's Deployment (a
   kustomize patch, or by hand). Give the sidecar no readiness or liveness
   probe: it shares murmur's pod, and a probe on it could take murmur itself
   out of its Service and cut native users.
2. Add `deploy/k8s/service.yaml` (ClusterIP, port 64739) and
   `deploy/k8s/networkpolicy.yaml`, with your murmur pod's labels and the
   bridge's namespace (a pod can carry any label it likes, so the policy
   admits the bridge's label only from the bridge's namespace). The policy
   selects murmur's pod, so add every other port that reaches it, Ice in
   particular, or it is cut. **Never** expose 64739 on a LoadBalancer or
   NodePort.
3. Set the bridge's `mumble.proxy.addr` to the Service, e.g.
   `mumble-mmproxy.mumble:64739`, and roll the bridge.

`gawk-mmproxy/deploy/k8s/kustomization.yaml` shows all three around a stock
murmur.

**Docker Compose** (`gawk-mmproxy/deploy/compose/murmur.yml`): the proxy's
port must be reachable only from the bridge, on an internal network the two
share, and never published. The proxy shares murmur's namespace, so bind
`-listen` (`GAWK_MMPROXY_LISTEN`) to murmur's address on that internal
network, as the example does: the default listens on murmur's public
network too. **On a bare host** bind `-listen` to an address
only the bridge reaches or firewall it. The loopback routes there apply to
the whole host's loopback, so don't let another local proxy reach murmur
over loopback.

**Is it working?** Murmur's log shows each web user's `New connection` at
their own address, not a bridge pod's. The sidecar's `/readyz` on port 2114
answers `ready`, or names what's wrong: the routes missing (the init
container lacked `NET_ADMIN`), or murmur not listening where the loopback
dial reaches. `gawk_mmproxy_connections_total{result}` counts every outcome.

**What changes:**

- If the proxy is down, web voice joins fail with 4016 `murmur_unreachable`
  and web users in voice see *Voice unavailable* with Try again. Native
  users carry on. The bridge never falls back to its own address.
- **Autoban now counts each person's address.** Lower `autobanAttempts` from
  the "well above a pod's join rate" value of §15.1 to what one person's
  reconnects need. gawk doesn't measure that number for you.
- **Privacy:** murmur's admins see web users' real addresses, in its log,
  user info, bans and Ice, as they do for native users. gawk itself still
  never logs them.

## 16. OBS and other WHIP senders (R33)

Broadcasters who already stream with OBS Studio (30 or later) point OBS at
your server over WHIP instead of using the browser or the native apps. The
`gawk-whip-gateway` chart terminates WebRTC and republishes each stream to
your relay as an ordinary publisher, so viewers, rooms and moderation see a
broadcast like any other. The user's side is
[docs/obs-setup.md](obs-setup.md); the design is
[docs/83](83-whip-gateway.md).

A gateway publishes only to its own deployment's relay: the web app offers
the OBS page only while that relay is the selected server (docs/83 OD4).

### 16.1 What it needs

- **The relay's two values from [§6](#6-single-node-vs-cluster-mode)**:
  `publishProxy.tokenSecretRef` and an explicit `config.resumeTokenKeyRef`.
  Setting the key for the first time revokes every resume token in use once;
  §6 says how to do it between broadcasts.
- **A route in front of the WHIP endpoint that hashes on the bearer key**,
  so every request for a key (OBS's `POST` and `DELETE`, the OBS page's
  status reads) reaches the pod holding that key's session. The chart
  renders one of two:
  - **Gateway API** (`httpRoute`): an `HTTPRoute` on your Gateway's HTTPS
    listener for the WHIP host. Gateway API has no standard header hash, so
    the hash is the implementation's: with `httpRoute.keyHash:
    envoy-gateway` (the default) the chart adds an Envoy Gateway
    `BackendTrafficPolicy` with a consistent hash on `Authorization`.
  - **ingress-nginx** (`ingress`): the Ingress always sets
    `nginx.ingress.kubernetes.io/upstream-hash-by: "$http_authorization"`.

  On anything else (a Gateway API implementation without a header hash,
  another Ingress controller), run `replicas: 1`: with `httpRoute.keyHash:
  none` for an HTTPRoute, or with your own route to the chart's Service. Without the hash a stop and the status land on pods that never saw
  the session (a peer lookup between the pods covers rescales and rollouts,
  not a missing hash).
- **The proxy must see real client IPs**: the Gateway's or controller's own
  Service on `externalTrafficPolicy: Local`, or PROXY protocol. The gateway
  rate-limits `POST /whip` per OBS user and passes that address to the
  relay.
- **A shared address for media and a port per pod.** Pod N answers ICE on
  `media.basePort + N` (default 8189), UDP and ICE-TCP, through its own
  LoadBalancer Service; all of them share `publicAddress`. On MetalLB the
  chart's `metallb.universe.tf/allow-shared-ip` annotation does the sharing
  (`media.sharedIpAnnotation` renames it for MetalLB releases that use
  `metallb.io/`), and the Services stay on `externalTrafficPolicy: Cluster`,
  which MetalLB requires for Services with different selectors to share an
  address. Open `basePort` to `basePort + replicas − 1`, UDP and TCP, on the
  firewall and any port forward in front of the address.

### 16.2 `trustedProxyCidrs`

The gateway reads the OBS user's address from `X-Forwarded-For` only when
the request arrives from an address in `trustedProxyCidrs`:

- List **only the proxy that writes the header**: the Gateway's proxy pods
  (on Envoy Gateway, the `envoy` pods' range) or the ingress controller's,
  or, when it runs on `hostNetwork`, the exact node addresses (`/32`,
  `/128`). Never a subnet clients share; on a homelab the node subnet is
  often the broadcaster's own LAN. Never a kube-proxy SNAT hop in front of
  the proxy. Envoy and ingress-nginx both append the address they received
  the request from, which is what the gateway's right-to-left walk needs.
- A pod range is shared with every other pod in the cluster, so with
  `networkPolicy.enabled` set `networkPolicy.httpProxy` to the proxy's
  pods: then nothing else can reach the WHIP port to forge the header.
- On a dual-stack cluster, list both address families.
- **Left empty behind a proxy, every OBS user shares one rate-limit
  bucket**, on the gateway and on the relay. The chart's install notes warn
  about it. A list that misses the proxy's real address is counted in
  `gawk_whip_xff_misconfigured_total`, and the OBS page tells the user the
  server "can't see where your stream comes from" when the header is
  unusable.

### 16.3 Install

```sh
kubectl -n gawk create secret generic gawk-whip \
  --from-literal=internalToken=$(openssl rand -hex 32)
```

```yaml
# gawk-whip-gateway values
relay:
  url: https://relay.example.com:4433          # a name on the relay's certificate
  publishSecretRef: {name: gawk-server-secrets, key: publishSecret}   # if the relay has one
  publishProxyTokenRef: {name: gawk-publish-proxy-token, key: token}  # the relay's §6 Secret
publicAddress: 203.0.113.20                    # the media address OBS sends to
media:
  loadBalancerIP: 203.0.113.20
internalTokenRef: {name: gawk-whip, key: internalToken}
allowedOrigins: [https://gawk.example.com]     # the web app, for the OBS page's status reads
trustedProxyCidrs: [10.42.0.0/16]              # the Gateway's proxy pods (16.2)
httpRoute:
  enabled: true
  parentRefs:
    - name: gw-ext                             # your Gateway
      namespace: envoy-gateway-system
      sectionName: whip                        # its HTTPS listener for whip.example.com
  hostnames: [whip.example.com]
  keyHash: envoy-gateway
networkPolicy:
  enabled: true
  httpProxy:
    namespaceSelector: {kubernetes.io/metadata.name: envoy-gateway-system}
    podSelector: {app.kubernetes.io/name: envoy, app.kubernetes.io/component: proxy}
```

The Gateway's listener is yours, not the chart's: an HTTPS listener for the
WHIP host with its certificate, whose `allowedRoutes` admits the gateway's
namespace. The hash policy sets `mergeType: StrategicMerge`, so a
`BackendTrafficPolicy` you attach to the whole Gateway (timeouts, say) still
applies to this route. Check that the policy is `Accepted`:
`kubectl get backendtrafficpolicy gawk-whip-gateway -o jsonpath='{.status}'`.

On ingress-nginx, replace `httpRoute` with the Ingress, and point
`networkPolicy.httpProxy` at the controller (or leave it empty: the chart
falls back to `networkPolicy.ingressController`, whose default is
ingress-nginx):

```yaml
ingress:
  enabled: true
  className: nginx
  host: whip.example.com
  tls: {secretName: gawk-whip-gateway-tls}
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-production
```

```sh
helm upgrade --install gawk-whip-gateway oci://ghcr.io/tuhis/charts/gawk-whip-gateway \
  -n gawk -f whip-values.yaml
```

The gateway checks the relay's certificate by the URL's host name and has no
CA option, so `relay.url` uses a name the certificate carries. Then tell the
web app where the gateway is, which turns on the way in to the OBS page:

```yaml
# gawk-app values
config:
  whipGatewayUrl: https://whip.example.com
```

`helm install` prints these requirements again, filled in with your values.

### 16.4 Capacity

`maxSessions` (default 20) is per pod, and `maxSessionsHard` (default 1.25×)
is the ceiling a reconnect can push a pod to. Keys hash unevenly, so
`replicas × maxSessions` holds only on average, and only
`(replicas − 1) × maxSessions` sessions are safe through a pod restart: a
restarted pod's OBS clients reconnect to the others as new keys, and a full
pod answers `503` until OBS retries. The broadcasts wait in the relay's
grace meanwhile, so viewers keep the code. The defaults and the chart's
resource requests are estimates until gawk's lab measurement with real OBS
(docs/83 WG0); size from your own `gawk_whip_sessions` and pod CPU.
Every gateway session also counts against the relay's `maxBroadcasts`.

Changing `replicas` is a `helm upgrade`: it adds or removes media Services
and the pods' peer lists. Open the new port first.

### 16.5 Is it working?

- `gawk_whip_sessions` and `gawk_whip_posts_total{status}` on the ops port
  (`metrics.serviceMonitor.enabled`), with `gawk_whip_gop_seconds` showing
  what keyframe interval your users send and
  `gawk_whip_frames_dropped_total{reason}` what the reorder window drops.
- The relay counts a stream key minted from the OBS page as
  `gawk_connections_total{route="publish",outcome="minted"}`.
- Locally, `docker compose --profile whip up` runs the whole path with a
  test-pattern sender ([docs/41](41-local-dev-stack.md)).

