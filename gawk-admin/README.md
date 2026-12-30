# gawk-admin — the moderation portal

[![Service coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-admin.json)](../docs/43-coverage-reporting.md) [![Portal coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-admin-ui.json)](../docs/43-coverage-reporting.md)

The operator's enforcement surface: see every live broadcast on the fleet,
**kill** one everywhere at once, **ban** its ID or its publisher's IP, and get
paged about it. R39; the design, the decisions and the rejected alternatives
are in [`docs/42`](../docs/42-admin-moderation-portal.md) — this file is only
how to build and run it.

It is **optional and off by default**. Nothing else in the stack requires it:
the relay enforces bans on its own, from `Ban` custom resources that a
`kubectl apply` can create with this service completely down.

## What it is made of

| Path | |
|---|---|
| `cmd/gawk-admin` | One binary, two modes: the default serves; `gawk-admin migrate` applies the schema and exits. |
| `migrations/` | Forward-only SQL, embedded. Never applied by the serving process. |
| `internal/store` | Postgres — the system of record (bans, events, webhooks, deliveries). |
| `internal/kube` | `Ban` CR client, the reconciler/janitor, leader election. |
| `internal/relayscan` | Headless-DNS pod discovery + the relay's `/internal/admin/*` scrape. |
| `internal/auth` | The portal's binding of the shared OIDC verifier (`gawk-server/oidcauth`: JWT validation, cached JWKS, role authorization). |
| `internal/api` | `/api/v1`. |
| `internal/openapi` | Serves `openapi.yaml` at `/api/v1/openapi.json` with this deployment's base URL substituted, and the event contract (`gawk-server/events`) at `/api/v1/asyncapi.json` and `/api/v1/schemas/events/`. |
| `internal/portal` | The SPA, embedded with `go:embed`. |
| `ui/` | That SPA (Vite + React + TypeScript + CSS modules). |
| `openapi.yaml` | The `/api/v1` contract. Hand-written, embedded, and held to the handlers by `go test`. |
| `deploy/` | Dockerfile + Helm chart. |

Two things about the module are worth knowing before you build it:

- It is the **fourth top-level Go module**, and it `replace`s `gawk-server`
  with the local tree. That is deliberate (docs/42 D13): `gawk-server/moderation`
  is public so the relay and the admin plane cannot drift apart on
  normalization, target matching or expiry semantics — the same reason `wire`
  is public. **The image therefore builds from the repository root**, not from
  this directory.
- The Go build **does not depend on npm**. A fresh clone compiles and runs; the
  portal then serves a page that says the bundle was never built. Build the UI
  when you want the UI.

## The API is a contract

`/api/v1` is described by [`openapi.yaml`](openapi.yaml), an OpenAPI 3.1
document every deployment serves at `GET /api/v1/openapi.json` (unauthenticated,
with its own base URL and role names substituted) and renders at `#/api` in the
portal, as a browsable reference with a Console drawer that sends any operation
as the signed-in operator. Generate a client from it in whatever language
you like — gawk ships none on purpose. The recipe for a service
identity, and what the API promises not to break, are in
[`docs/self-hosting.md` §9.8](../docs/self-hosting.md).

It is hand-written, and the reason that is safe is `TestOpenAPIMatchesRoutes`:
it walks the declared route table and the document in both directions, so a
route added without documenting it, an error code or event type outside the
enums, a role that disagrees, or an example that no longer decodes into its Go
type each fail `go test ./internal/api/...` before CI ever sees them. **Edit the
handler and the document in the same commit.** `redocly lint` in the `admin-ui`
job checks the other half — that the document is valid OpenAPI.

**Outbound events are a second contract**, in the format built for them:
every webhook delivery (and every R50 bus message) is a CloudEvents 1.0 event
whose `data` has a JSON Schema, listed in an AsyncAPI 3.0 catalogue. Both live
in the public `gawk-server/events` package and are served by this binary at
`/api/v1/asyncapi.json` and `/api/v1/schemas/events/<type>.json`, unauthenticated
like the OpenAPI document. Deliveries are signed per Standard Webhooks
(`webhook-id`, `webhook-timestamp`, `webhook-signature`); the secret is base64
with an optional `whsec_` prefix, decoded to the key exactly as the reference
libraries do. The drift gates
are `go test` in both modules (`gawk-server/events` holds the types, schemas,
vectors and catalogue together; `internal/notify` holds the store's event
vocabulary and the projection to them) and the AsyncAPI validator
(`ui/scripts/validate-asyncapi.mjs`) in the `admin-ui` job. Design and rules: [`docs/52`](../docs/52-event-contract.md);
receiver recipe: [`docs/self-hosting.md` §9.5](../docs/self-hosting.md).

## Build

```sh
# The service. From this directory.
go build ./cmd/gawk-admin

# The portal bundle, into internal/portal/dist where go:embed picks it up.
cd ui && npm ci && npm run build
```

## Test

```sh
go vet ./...
"$(go -C ../tools/staticcheck tool -n staticcheck)" ./...   # staticcheck, as CI runs it
go test ./...
```

**The database-backed tests skip unless you give them a database.** That is
intentional — `go test ./...` stays green on a machine with no Postgres rather
than failing and training everyone to ignore red. It also means a green run
proves less than it looks like it does, so run them for real before you touch
the store, the reconciler or a migration:

```sh
docker run -d --rm --name gawk-admin-pg \
  -e POSTGRES_USER=gawk -e POSTGRES_PASSWORD=gawk -e POSTGRES_DB=gawkadmin \
  -p 55432:5432 postgres:19-alpine

export GAWK_ADMIN_TEST_DSN='postgres://gawk:gawk@127.0.0.1:55432/gawkadmin?sslmode=disable'
go test ./...
```

Each test creates and drops its own database off that DSN, so they run in
parallel and under `-race` without seeing each other's rows. CI does exactly
this with a service container, and then asserts the tests did not skip — a job
that silently skipped this suite would prove nothing.

The UI:

```sh
cd ui && npm ci && npm run lint && npm test && npm run build
```

## Run it locally

You need three things: a Postgres, a Kubernetes cluster with the `Ban` CRD (for
anything that writes bans), and an identity provider. The first is above; the
other two:

**The CRD.** Install it from the relay chart, or apply it directly:

```sh
helm template ../gawk-server/deploy/charts/gawk-server --set moderation.enabled=true \
  | kubectl apply -f -   # or: kubectl apply -f <(helm template … | yq 'select(.kind=="CustomResourceDefinition")')
```

**An identity provider.** Any spec-compliant OIDC provider works; the portal is
a **public client** (authorization code + PKCE) and there is no client secret
anywhere. A throwaway Keycloak:

```sh
docker run -d --rm --name gawk-idp -p 8081:8080 \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=admin \
  quay.io/keycloak/keycloak:27.0 start-dev
```

Then, in the admin console: create a realm, create a **public** client
`gawk-admin` with standard flow on and redirect URI `http://localhost:8090/*`
(add `http://localhost:5173/*` if you use the Vite dev server), give that
client a **client role** named `operator`, and assign it to your user. The
default roles-claim path is Keycloak's client-roles shape
(`resource_access.{audience}.roles`, with `{audience}` taken from
`-oidc-audience`), so with the client ID and the audience both `gawk-admin`
below, nothing else needs configuring. Point `-oidc-audience` at a separate
resource-server client and the `operator` role has to live on *that* client.

Now run it:

```sh
go run ./cmd/gawk-admin migrate \
  -pg-dsn 'postgres://gawk:gawk@127.0.0.1:55432/gawkadmin?sslmode=disable'

go run ./cmd/gawk-admin \
  -addr :8090 \
  -pg-dsn 'postgres://gawk:gawk@127.0.0.1:55432/gawkadmin?sslmode=disable' \
  -external-url http://localhost:8090 \
  -oidc-issuer http://localhost:8081/realms/gawk \
  -oidc-client-id gawk-admin \
  -oidc-audience gawk-admin \
  -relay-scan-target 127.0.0.1 \
  -relay-admin-token dev-token \
  -namespace default \
  -log-level debug
```

`migrate` first, always: the serving process **never** runs DDL. If the schema
is older than the binary's minimum it refuses to serve — `/readyz` false and a
log line saying so — rather than issuing queries against a shape it does not
understand.

Every flag has a `GAWK_ADMIN_*` environment fallback (flag > env > default), and
every knob appears in the startup log line, which is the only confirmation
surface for what a pod actually parsed.

For UI work, `npm run dev` in `ui/` proxies `/api`, `/auth`, `/healthz` and
`/readyz` to `http://127.0.0.1:8090` (override with `GAWK_ADMIN_TARGET`), so
point it at the process above or at a port-forward:

```sh
kubectl -n production port-forward svc/gawk-admin 8090:8090
```

Remember to add the dev origin to the IdP client's redirect URIs, or the
authorization request is refused before it ever reaches us.

## The event bus (R50)

Optional, off by default. With `-eventbus-url` set, the elected leader consumes
the relays' NATS JetStream and ingests what it publishes as **activity** rows —
a second category beside the moderation audit trail, filterable in the Events
view and pruned by `-activity-retention` (the audit trail never is). Ingest is
exactly-once: every row carries the bus message's CloudEvents id in a unique
`source` column, so a redelivery writes nothing and is acked anyway.

An event that fails to store is retried for 24 hours, so a database outage
loses nothing shorter than that. The exception is an event Postgres refuses for
its content (SQLSTATE class 22), which no retry can store. It is dropped with
an error in the log and counted as
`gawk_admin_events_ingested_total{outcome="unstorable"}`. No known event does
this, so any count is a bug to report.

Turning it on cannot take the portal down: the consumer connects in the
background and the leader retries the stream, so an unreachable or
misconfigured NATS leaves the feed empty and everything else working. `GET
/api/v1/relays`' `bus` section is where that shows.

Two consequences worth knowing before turning it on:

- The reconciler's once-a-minute **room sweep is retired** while the bus is on.
  A room's end now arrives from the relay that ended it, with its reason, and
  is recorded as the same `room.ended` row a webhook receiver has always got.
- Activity rows reach **no** webhook by default. Ingesting a thousand joins
  pages nobody; four room activity types (`room.attached`, `room.detached`,
  `room.participant_joined`, `room.participant_left`) are delivered only to a
  webhook whose `events` list names them (R49,
  [`docs/50`](../docs/50-rooms-read-api.md) D8).

Setup, including the two scoped NATS users:
[`docs/self-hosting.md`](../docs/self-hosting.md) §12.

## Content flagging (R40)

Optional, off by default. With `-screening` (chart `screening.enabled`) the
portal is the half of [`docs/71`](../docs/71-content-flagging.md) that pages
and acts; `gawk-sampler` is the half that looks. The sampler holds only the
`flagger` role (`-flagger-role`), which reaches exactly three routes — post a
content flag, read its shard's target list, store samples — and never a kill.
Every kill, the operator's and the two automatic ones, goes through the R39
kill path here.

- **No pager, no flagging.** While no enabled webhook would deliver
  `content_flag.raised`, a `flag`-mode post answers `503 no_flag_route`, the
  samplers pause, and the portal shows a banner. `content_flag.observed`
  (observe mode) reaches only a webhook whose `events` list names it.
- **A flag keeps paging.** An open flag re-pages every `-content-flag-repage`
  while its signal is live *or* unknown (no report for
  `-content-flag-stale-after`): a silent sampler is not a clean broadcast.
  Acknowledge stops the re-pages; dismiss resolves the flag and mutes the
  broadcast for `-content-flag-mute`.
- **Automatic kills are built and off.** `-content-flag-auto-kill`
  (`score>=0.9,hits>=10/12`) and `-content-flag-deadline` (`30m`) both default
  to `off`; when they fire, the actor is `system:content-flag`.
- **Calibration data is pruned, the audit trail is not.** Samples, observed
  flags and their events go after `-screening-sample-retention` (`30d`) on the
  leader's hourly tick; `flag`-mode flags stay. The samples table's size is
  `gawk_admin_screening_samples_bytes`, and sampler shards that stopped polling
  are `gawk_admin_screening_shards_missing`.

The Keycloak `flagger` client and the sampler chart:
[`docs/self-hosting.md`](../docs/self-hosting.md).

## Viewers' reports (R100)

The portal half of [`docs/103`](../docs/103-report-and-block.md): viewers
report a stream or a person from the apps, the relay that took the report
queues it, and this portal pulls, folds and pages. Nothing is automatic: a
report never kills, bans or hides anything by itself.

- **The pull.** The leader reads every relay pod's
  `GET /internal/admin/reports` on the relay scan's cadence, remembering each
  pod's `(boot, seq)` in Postgres (`report_scan_cursor`, migration `0007`), so
  a handover reads nothing twice and a restarted pod is read from its start.
  A relay without `-reports` answers 404, which means "no reports here".
- **The reporter's address is hashed and dropped.** `-report-hash-key`
  (chart `reports.hashKeyRef`, a Secret) keys an HMAC-SHA256 of the address,
  cut to 16 hex characters; only the hash is stored. Without a key, reports
  are refused, left on the relay (it keeps them 24 h), counted in
  `gawk_admin_reports_total{outcome="refused"}`, and the Reports tab says so.
- **One incident per target, one page.** Reports sharing a broadcast ID, a
  participant in a room's home epoch, or a Mumble user's name fold into the
  oldest unresolved incident. Opening one is `report.received`; the reports
  after it update the row. An open incident whose target is still live
  re-pages (`report.reminded`) every `-report-repage` (`1h`) until someone
  acknowledges it. If no enabled webhook would deliver `report.received`, the
  Reports tab shows a banner.
- **Acting.** `/api/v1/reports/{id}`: acknowledge, dismiss
  (`not_a_violation`, `duplicate`, `other`), remove from the room, and remove
  and ban, which reads the person's address from the room's home pod, writes
  the IP ban (an active one stands), and only then removes them. Kill and
  ban are the Broadcasts actions; a kill or a ban of one of an incident's
  broadcasts, from anywhere in the portal, resolves it (`report.resolved`).
- **What never leaves the portal.** No event carries an address, a reporter's
  nickname or their hash; the incident page is the one place the last two
  show. Remove and ban's address goes into the `bans` row and nowhere else.
  Everything is kept: incidents, notes, nicknames and hashes. Rotating the
  key unlinks old hashes.

## Broadcasts by room (R103)

The Broadcasts page groups streams by the room they are in, with the people
in each ([`docs/106`](../docs/106-broadcasts-by-room.md)); **One list**
switches back to the plain table, per browser.

- **Where the rooms come from.** `GET /api/v1/broadcasts` joins them from the
  same relay scan as the rows. The `Room` CRs are read only when a pod's
  rooms didn't answer, or when a stream is in two rooms (a party wall and an
  ordinary one). What neither can tell is shown as **Room unknown** or
  "people unknown", never as outside or empty.
- **Just now** is the last 15 minutes of starts, ends, joins and departures
  from the stored activity, so it needs `-eventbus-url`. "Recent events may
  be missing." means the bus consumer has stalled, a live stream's start was
  never stored, or NATS or Postgres can't be reached. The stream list itself
  never depends on the bus.

## Room cameras (R89)

A participant's camera in a room ([`docs/93`](../docs/93-room-cameras.md)) is
a broadcast the relay marks `kind: camera`, and the portal says so wherever a
moderator meets it: **Camera** on the row in Broadcasts, with the room it
belongs to, on its content flag, in the kill dialogs, and in the summary of
its events. A camera plays only for the people in its room, so its row and
its flag carry no watch link: `links.watch` is absent for a camera.

- **Screening.** A camera is listed to its sampler shard with
  `"kind": "camera"`, and the kind on a posted flag is stored
  (`content_flags.kind`, migration `0006`) and returned. One set of rules
  applies to a flag whatever its kind. `GET /api/v1/content-flags?kind=camera`
  or `kind=stream` filters, and a replay's `cameras` object is the cameras'
  share of its totals. A room's screening exemption covers its attached
  streams, never its cameras.
- **Events.** A camera's `broadcast.*` events arrive from the bus with
  `data.kind: "camera"` and are stored verbatim; `content_flag.raised` and
  `content_flag.observed` carry the same property. No webhook receives
  `broadcast.*` (they are not webhook-eligible), so nothing here announces a
  camera.
- **The room setting.** `POST /api/v1/rooms` accepts `"cameras": true`
  (operator and `rooms-manager`), and `PUT /api/v1/rooms/{name}/cameras`
  switches a static room's setting (operator). Both write `spec.cameras` on
  the Room CR; off removes the key. The relay acts on the CR: switching
  cameras off ends every camera in the room.

## PoP relays (R74)

Optional, off by default. With `-pops` (chart `pops.enabled`) the portal
serves `/api/v1/pops` and the PoPs view, operator-only, for the `gawk-relay`
PoPs of [`docs/76`](../docs/76-pop-relays.md) §7.2: create, edit, re-pair,
revoke and delete a `Pop` CR. A pairing string is shown once, at create or
re-pair, and only its SHA-256 is stored. A party wall is a static `Room`
owned by the `Pop`, so it needs `-rooms` too.

| Flag | Env | Default |
|---|---|---|
| `-pops` | `GAWK_ADMIN_POPS` | `false` |
| `-pop-home-endpoint` | `GAWK_ADMIN_POP_HOME_ENDPOINT` | (empty; the relay's public `host:port` a pairing string names, e.g. `api.gawk.ioio.fi:4433`; required with `-pops`) |
| `-pop-pairing-ttl` | `GAWK_ADMIN_POP_PAIRING_TTL` | `72h` |
| `-pop-dns-zone` | `GAWK_ADMIN_POP_DNS_ZONE` | (empty; the named tier's zone) |
| `-pop-cert-issuer` | `GAWK_ADMIN_POP_CERT_ISSUER` | (empty; `Issuer/<name>` or `ClusterIssuer/<name>`, set together with `-pop-dns-zone`) |
| `-pop-dns-ttl` | `GAWK_ADMIN_POP_DNS_TTL` | `60s` |

With both named-tier flags set, a reconciler gives each opted-in PoP a
random `p-xxxxxx` host in the zone, an external-dns `DNSEndpoint` for its
LAN address and one cert-manager `CertificateRequest` per CSR. The `Pop`
CRD comes from the relay chart (`pops.enabled` there). Setup:
[`docs/self-hosting.md`](../docs/self-hosting.md#14-pop-relays-r74) §14.

## Deploy

Chart in `deploy/charts/gawk-admin`, image `ghcr.io/tuhis/gawk-admin`, chart at
`oci://ghcr.io/tuhis/charts/gawk-admin`. Chart version == appVersion == image
tag, always.

**The chart does not create a database.** It takes a connection to one that
already exists — `postgres.dsn`, or `postgres.dsnSecretRef: {name, key}` — and
refuses to render with neither. A CloudNativePG cluster is just the Ref form:
CNPG's generated `<cluster>-app` Secret carries the DSN under `uri`. The
database has to be up before `helm install`, because the migration Job is a
`pre-install` hook.

The full operator-facing story — bringing that Postgres (with a
copy-pasteable CNPG `Cluster` manifest), the IdP recipe, why IP bans need
`externalTrafficPolicy: Local`, what a portal compromise does and does not
yield — is in
[`docs/self-hosting.md`](../docs/self-hosting.md#9-gawk-admin--the-moderation-portal-r39).
