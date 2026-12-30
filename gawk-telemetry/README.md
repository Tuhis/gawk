# gawk-telemetry

[![Service coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-telemetry.json)](../docs/43-coverage-reporting.md) [![Dashboard coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-telemetry-ui.json)](../docs/43-coverage-reporting.md)

Optional per-session diagnostics for a gawk relay fleet
([`../docs/33-telemetry-and-diagnostics.md`](../docs/33-telemetry-and-diagnostics.md)).

Every broadcast and every viewer session records what actually happened,
into a store that answers three questions with no human copy-pasting
anything: *how is this stream going right now*, *what was that specific
viewer's experience*, and *how does this compare to the average*.

It adds no measurement — the stats structs already exist client- and
relay-side. This is a pipe, a store and a query surface.

<!-- DASHBOARD SCREENSHOT PLACEHOLDER ─────────────────────────────────────
  Replace this block with:   ![dashboard](docs/assets/dashboard.png)

  What to capture: the landing view with at least one live broadcast and
  a couple of viewers — ideally one row in a warn/bad state so the
  severity sorting is visible. Blur or crop nothing (there's nothing
  sensitive: keys are obfuscated by design — worth showing off). PNG,
  ~1000 px wide. Commit as gawk-telemetry/docs/assets/dashboard.png.
──────────────────────────────────────────────────────────────────────── -->
> 📸 **Screenshot coming here** — the live fleet view with severity-sorted
> broadcasts and per-viewer status.

## Off by default

Telemetry is gated by the **relay**, not by this service. With no fleet
telemetry key the relay sends no `TelemetryHello` and every client
collects nothing — observably identical to a relay without telemetry
support. Three things have to be enabled together, sharing one key:

```sh
KEY=$(openssl rand -hex 32)
kubectl -n gawk create secret generic gawk-telemetry-key --from-literal=key="$KEY"

# 1. the relay mints session tokens + exposes the headless scrape Service
helm upgrade gawk-server ... \
  --set telemetry.enabled=true \
  --set telemetry.keyRef.name=gawk-telemetry-key --set telemetry.keyRef.key=key

# 2. this service verifies them
helm upgrade --install gawk-telemetry oci://ghcr.io/tuhis/charts/gawk-telemetry -n gawk \
  --set telemetryKeyRef.name=gawk-telemetry-key --set telemetryKeyRef.key=key

# 3. the frontend routes the same-origin ingest path
helm upgrade gawk-app ... --set telemetry.enabled=true
```

An install that leaves all three off renders byte-identically to the
pre-telemetry charts — asserted in CI, not merely intended.

## Two listeners — the split is the security posture

```mermaid
flowchart LR
    V["viewers + broadcasters"] -- "POST …/ingest<br/>(same-origin path on the frontend Ingress)" --> I[":8080 ingest<br/>PUBLIC"]
    O["operator"] -- "port-forward /<br/>internal Ingress + OIDC" --> R[":8081 read<br/>NEVER PUBLIC"]
    I --> S[("NDJSON partitions<br/>+ permanent rollups")]
    R --> S
    R --> D["dashboard · read API · MCP"]
```

| Listener | Default | Carries | Exposure |
|----------|---------|---------|----------|
| ingest | `:8080` | `POST /api/telemetry/v1/ingest` | **Public**, via a same-origin path on the frontend's Ingress |
| read | `:8081` | dashboard, read API, MCP | **Never public** — ClusterIP, port-forward, or an internal Ingress gated by OIDC (or basic auth) |
| metrics | `:8082` | `GET /metrics` (build info, SQL view probe) | ClusterIP only, for a Prometheus scrape; no identifiers |

The read side aggregates every broadcast on the fleet and should be no
more reachable than the relay's `/statusz`. The chart refuses to render a
read Ingress without an auth mode.

The read listener has three auth modes, exactly one at a time
([docs/55](../docs/55-telemetry-oidc.md) D1):

| Mode | Set | Gate | Use it for |
|------|-----|------|------------|
| none | nothing | none | ClusterIP + port-forward (the default) |
| oidc | `-oidc-issuer`, `-oidc-client-id`, `-oidc-audience` | bearer JWT carrying `-oidc-role` | any Ingress; the same IdP as `gawk-admin` ([recipe](../docs/self-hosting.md#931-the-same-idp-for-the-telemetry-dashboard-r53)) |
| basic | `-read-user`, `-read-password` | HTTP basic auth | no IdP; a laptop with no network |

In OIDC mode the dashboard signs in with code + PKCE and holds its tokens
in memory; `/v1/*`, `/live*` and `/mcp` need the role, `/v1/me` only a
valid token, and the page shell, `/auth/config` and `/readyz` are open. The
live stream ends at its token's expiry and reconnects with a fresh one, so
removing the role locks a reader out within one access-token lifetime.
`/readyz` on the read port reports IdP discovery (503 while unresolved), but
the pod's probes stay on the ingest `/healthz`: an IdP outage never takes
ingest down. Security headers (CSP, `frame-ancestors 'none'`) are sent in
every mode.

The metrics listener is separate because a scraper holds none of the read
listener's credentials. It carries the SQL console's health:
`gawk_telemetry_sql_view_up{view}` drops to 0 when a view has data on disk
but its probe query fails. The chart ships an opt-in ServiceMonitor and
PrometheusRule (`metrics.serviceMonitor`, `metrics.prometheusRule`) that
alert on it.

It also counts the batches the session writer drops.
`gawk_telemetry_late_batches_total` counts batches for a session that had
already ended: more than a stray few means `-session-idle` is shorter than
the clients' flush cadence. `gawk_telemetry_duplicate_batches_total` counts
batches already stored; a steady trickle is normal, because clients retry.

```sh
kubectl -n gawk port-forward svc/gawk-telemetry-read 8081:8081
open http://localhost:8081          # the live dashboard
curl localhost:8081/v1/sessions     # the read API
```

## The dashboard

The landing view lists every live broadcast with its broadcaster and each
viewer, severity-sorted, with anything obviously wrong highlighted before
you click anything. Peer sections cover single-session drill-down,
whole-broadcast comparison, history, field explorer, fleet trends, the
rule trace, and a read-only SQL console over the stored partitions (it
reads files under the data directory and nothing else on the pod). An
optional Ask box above the console drafts its SQL from a question in
English; the model sees the schema, never a row, and the operator runs
the draft ([docs/84](../docs/84-telemetry-ask-in-english.md)).

The full tour — every section, the SQL console's build-tag caveat,
operator notes, the find-a-stream lookup and how tab visibility is
handled: **[`docs/dashboard.md`](docs/dashboard.md)**.

## MCP

The read listener serves MCP at `/mcp` (streamable HTTP). Point Claude
Code at it through the same port-forward:

```json
{ "mcpServers": { "gawk": { "type": "http", "url": "http://localhost:8081/mcp" } } }
```

With OIDC on, `/mcp` answers an unauthenticated request with the MCP
authorization challenge (`401` + `resource_metadata`, RFC 9728 metadata at
`/.well-known/oauth-protected-resource/mcp` naming the issuer), and Claude
Code runs the browser sign-in itself against a pre-registered public
client; requests carrying an `Origin` header are refused. Setup, and a
client-credentials fallback: [self-hosting §9.3.1](../docs/self-hosting.md#931-the-same-idp-for-the-telemetry-dashboard-r53).

Start with `diagnose(sessionId)` — it runs the
[bottleneck playbook](../docs/13-observability.md#bottleneck-playbook) and
returns **ranked verdicts with evidence, never raw samples**. A 4-hour
session's diagnosis is under 1 KB; every default response is bounded at
32 KB and a test asserts it. Each piece of evidence is tagged
`relay | client | derived`, and a verdict resting only on client testimony
caps its own confidence — a wedged client's own accounting is the least
reliable evidence in the system, and it is exactly what a wedged client
sends.

## Storage

```
/data/
  sessions/date=2026-07-26/broadcast=<12 hex>/<sessionId>.ndjson[.gz]
  rollups/date=2026-07-26.ndjson          # permanent, one line per session
  relay/date=2026-07-26/<pod>.ndjson[.gz] # scraped relay snapshots
```

Hive-partitioned, so retention is a **directory delete, not a query**, and
DuckDB can read it straight off the PVC. DuckDB is a query option, not a
runtime dependency — the service is plain, cgo-free Go. Raw sessions are
kept 30 days; **rollups are permanent**. Ten viewers × 2 h/day ≈ 5 MB/day.

## Privacy

No IP addresses (the rate limiter uses one and never persists it), no full
user-agent strings (reduced on the device to `"Chrome 152"` /
`"Windows"`), no cross-broadcast identity, no persisted client ID, no
fingerprinting, and never any media. The one link between sessions is the
**chain ID**: a random handle one screen keeps in memory for one broadcast,
so its reconnects can be drawn as one participant. A reload, a new tab or
another broadcast is a new chain. The client never reports the raw
joinable broadcast ID — only the obfuscated key the relay handed it, which
the session token's HMAC binds.

## Rooms

A session that started inside a room (R42, `docs/44-rooms.md`) reports the
room's key — the relay's HMAC of the room code, handed over in `RoomState`,
the same 12-hex shape as the broadcast key and never the joinable code
itself. Ingest shape-checks it like `broadcastKey` but the session token
does not cover it, so it is a grouping hint, not proof of membership. It is
stored on every session line and on the permanent rollup row (additive; old
files simply lack it), shows on the session view as a *room* chip, and the
chip opens `#/room/<key>`: that room's sessions grouped by broadcast. On the
read API it is `roomKey` on the session detail (`detail=1`) and on history
rows, a `room=` filter on `/v1/history/sessions` and
`/v1/history/broadcasts`, `GET /v1/history/rooms/{key}` for one room, and
`POST /v1/resolve {"room": "<code>"}` to turn a code into its key (501
without a stats key, like the broadcast form). `/v1/sessions` and
`/v1/broadcasts` — the MCP defaults — do not change.

## Reconnect chains

A reconnect is a new relay session and so a new telemetry session. The
broadcast timeline draws a **participant** per lane, not a session. The web
client stamps a random `chainId` on every session one screen opens for one
broadcast. For clients that send none, a session is chained to one that
ended within 10 s before it from the same client class, but only when that
pairing is unambiguous (and, for a viewer, the earlier session ended by
reconnecting), and the lane says `inferred`. A lane's `segments` are
its sessions, each with the reason its reconnect gave and the relay pod that
served it. A run of short sessions ended by reconnecting is a `loop`, which
the stored broadcast verdict reports as `viewer-reconnect-loop`, citing the
GOPs the relay shed for that viewer when it did. Each viewer lane also
carries the relay's drops for it (`relay`), across every pod and role it was
served on. Design and acceptance criteria: `docs/33` §4.18.

## Build & test

```sh
go build ./...          # cgo-free, no query engine — what a fresh clone gets
go vet ./...
go test -race ./...
printf 'default:\nduckdb: -tags=duckdb\n' | \
  CGO_ENABLED=1 "$(go -C ../tools/staticcheck tool -n staticcheck)" -matrix ./...   # staticcheck, as CI runs it

# The DEPLOYED configuration. Needs a C toolchain; the image uses exactly this.
go test -tags duckdb ./internal/sqlengine/...

# The image builds from the REPO ROOT (local `replace` on gawk-server/wire):
docker build -f gawk-telemetry/deploy/Dockerfile -t gawk-telemetry:dev ..
```

Dashboard development (hot reload against a live backend), bundle build
rules, and the cgo/build-tag details:
**[`docs/development.md`](docs/development.md)**.

## Flags

Every flag has a `GAWK_TELEMETRY_*` environment fallback
(flag > env > default).

| Flag | Env | Default |
|------|-----|---------|
| `-telemetry-key` | `GAWK_TELEMETRY_KEY` | (required — 64 hex chars, the relay's key) |
| `-ingest-addr` | `GAWK_TELEMETRY_INGEST_ADDR` | `:8080` (public) |
| `-read-addr` | `GAWK_TELEMETRY_READ_ADDR` | `:8081` (never public) |
| `-data-dir` | `GAWK_TELEMETRY_DATA_DIR` | `/data` |
| `-retention-days` | `GAWK_TELEMETRY_RETENTION_DAYS` | `30` (raw only; rollups are permanent) |
| `-scrape-interval` | `GAWK_TELEMETRY_SCRAPE_INTERVAL` | `5s` |
| `-session-idle` | `GAWK_TELEMETRY_SESSION_IDLE` | `2m` |
| `-relay-headless-service` | `GAWK_TELEMETRY_RELAY_HEADLESS` | (empty = client-only telemetry) |
| `-relay-metrics-port` | `GAWK_TELEMETRY_RELAY_PORT` | `2112` |
| `-relay-addrs` | `GAWK_TELEMETRY_RELAY_ADDRS` | (empty; overrides the headless Service) |
| `-dashboard-base` | `GAWK_TELEMETRY_DASHBOARD_BASE` | (empty) |
| `-mcp` | `GAWK_TELEMETRY_MCP` | `true` |
| `-query-sql` | `GAWK_TELEMETRY_QUERY_SQL` | `true` (needs a `-tags duckdb` build to answer) |
| `-sql-memory-limit` | `GAWK_TELEMETRY_SQL_MEMORY_LIMIT` | `auto` (a quarter of the container's memory limit, min 128MiB; applies to each query's worker process) |
| `-sql-threads` | `GAWK_TELEMETRY_SQL_THREADS` | `2` (each holds a 32 MiB JSON read buffer) |
| `-sql-spill-limit` | `GAWK_TELEMETRY_SQL_SPILL_LIMIT` | `512MiB` (in `<data-dir>/.sql-spill`; `0` disables) |
| `-sql-probe-interval` | `GAWK_TELEMETRY_SQL_PROBE_INTERVAL` | `5m` (`0` disables the view probe) |
| `-ask-provider` | `GAWK_TELEMETRY_ASK_PROVIDER` | `none` (the SQL console's Ask box is off; `anthropic` or `openai` turns it on, [docs/84](../docs/84-telemetry-ask-in-english.md)) |
| `-ask-model` | `GAWK_TELEMETRY_ASK_MODEL` | `claude-sonnet-5-5` for `anthropic`; required for `openai` |
| `-ask-base-url` | `GAWK_TELEMETRY_ASK_BASE_URL` | `https://api.anthropic.com` for `anthropic`; required for `openai` (Ollama, llama.cpp, vLLM) |
| `-ask-api-key-file` | `GAWK_TELEMETRY_ASK_API_KEY_FILE` | (required for `anthropic`, optional for `openai`) |
| `-ask-context` | `GAWK_TELEMETRY_ASK_CONTEXT` | `full` for `anthropic`, `slim` for `openai` |
| `-ask-timeout` / `-ask-max-checks` / `-ask-rate` | `GAWK_TELEMETRY_ASK_TIMEOUT` / `_MAX_CHECKS` / `_RATE` | `2m0s` / `4` / `30` questions per operator per hour |
| `-metrics-addr` | `GAWK_TELEMETRY_METRICS_ADDR` | `:8082` (ClusterIP only; `off` disables) |
| `-stats-key` | `GAWK_TELEMETRY_STATS_KEY` | (empty = the find-a-stream lookup is off) |
| `-read-user` / `-read-password` | `GAWK_TELEMETRY_READ_USER` / `_PASSWORD` | (empty = no basic auth) |
| `-oidc-issuer` / `-oidc-client-id` / `-oidc-audience` | `GAWK_TELEMETRY_OIDC_ISSUER` / `_CLIENT_ID` / `_AUDIENCE` | (empty = no OIDC; all three or none, never with basic auth) |
| `-oidc-roles-claim` | `GAWK_TELEMETRY_OIDC_ROLES_CLAIM` | `resource_access.{audience}.roles` |
| `-oidc-role` | `GAWK_TELEMETRY_OIDC_ROLE` | `telemetry-reader` |
| `-dev-oidc-proxy` | `GAWK_TELEMETRY_DEV_OIDC_PROXY` | (empty; dev only — serves `/idp/` from this URL, never in the chart) |
| `-ingest-rate` / `-ingest-burst` | `GAWK_TELEMETRY_INGEST_RATE` / `_BURST` | `300` / `1200` (global) |
| `-ingest-session-rate` / `-ingest-session-burst` | `GAWK_TELEMETRY_INGEST_SESSION_RATE` / `_SESSION_BURST` | `1` / `10` (per session) |
| `-log-level` | `GAWK_TELEMETRY_LOG_LEVEL` | `info` |
| `-log-format` | `GAWK_TELEMETRY_LOG_FORMAT` | `json` |

The service **refuses to start without a key**: with none it could only
reject everything or accept anything, and neither is a mode worth having.
