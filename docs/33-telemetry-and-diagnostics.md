# R28 — Advanced diagnostics & telemetry (docs/33)

Design doc for [ROADMAP R28](../ROADMAP.md#r28--advanced-diagnostics--telemetry).

Every broadcast and every viewer session records what actually happened, into
a store that answers three questions with no human copy-pasting anything:
*how is this stream going right now*, *what was that specific viewer's
experience*, and *how does this compare to the average*. The headline consumer
is **Claude, not a dashboard** — "the stream stuttered last night, find out
why" should start from data the machine fetches and narrows itself.

---

## 1. Purpose

### 1.1 What R9 left on the table, and why the trigger fired

R9 named this exact feature and deferred it, with a condition attached
([docs/13](13-observability.md), Non-goals):

> **Client→server metrics push.** Browser clients can't be scraped, and
> shipping their stats to the relay (to re-export via Prometheus) is a new
> protocol surface + retention story for marginal gain at 15 viewers. The
> copy-diagnostics-JSON button covers the "get me that viewer's numbers"
> case. Deferred, not rejected — **revisit if remote troubleshooting of
> friends' sessions becomes routine.**

It became routine. R15 alone produced **twelve field findings**, every one of
them diagnosed from hand-shuttled Copy-diagnostics blobs; R19, R21 and R22 ran
the same loop. And the findings that took longest are precisely the ones a
single pasted 10-second window cannot support:

- **docs/20 finding 8** (the overflow/concealment latch) needed the *ratio* of
  two counters over time and a healthy session to compare against. It was
  identified only once someone thought to look at concealment-vs-overflow
  together — a comparison the store should make automatic.
- **docs/20 finding 12** (`avSkewMs` over-reports on long/stressed sessions)
  stayed open for two days for a structural reason: it manifests on **long**
  sessions, and nobody had a long session's worth of samples — the R15
  verification plan asked for "short healthy sessions" as a workaround, and
  the one multi-hour capture that existed (`avSkewMs` = 18788 ms) could not be
  reproduced on demand. *(Resolved 2026-07-26 by #152, after this design was
  written, by driving the module with synthetic playhead traces instead of
  waiting for another field capture. That does not weaken the argument — it
  sharpens it: the fix took a second hand-shuttled capture, a confounded
  accelerated retry, and finally a reconstruction from first principles,
  which is exactly the cycle a 14-day window of real sessions replaces.)*
- **docs/27 findings 1–5** were found across three on-device iPhone passes,
  each costing a full manual cycle, because the device is where the data was
  and the data did not survive the session.

R9's own cost/benefit still reads correctly — it was right *then*. What
changed is the denominator: the number of open questions that need history
rather than a snapshot.

### 1.2 What already exists (this doc adds no measurement layer)

| Surface | Where | Shape |
|---------|-------|-------|
| `ViewerStats` | `gawk-app/src/transport/viewer.ts` | ~80 fields, 500 ms tick, incl. R5 latency/drift, R12 jitter, R15 audio + `audioBuffer`, R18 count, R19/R21 delivery, R22 `presentationMux` |
| `BroadcastStats` | `gawk-app/src/transport/broadcaster.ts` | funnel (capture→gate→encode→sent), encoder queue/latency, R4 ladder, R13 ceilings |
| `engine.Stats` | `gawk-broadcast/internal/engine` | the native broadcaster's equivalent, incl. R18 `ViewerCount` |
| `RegistryStats` / `SubscriberStats` | `gawk-server/internal/hub/hub.go:312` | per-broadcast + **per-subscriber** detail, incl. R9 ingress loss, carrier + DVR counters |
| `DiagnosticsBuffer` | `gawk-app/src/lib/diagnostics.ts` | a bounded rolling window that already serializes exactly the JSON blob this design wants to *send* |
| Prometheus | `gawk-server/internal/metrics`, `internal/ops` | fleet-health families on a plain-TCP ops port |

R28 adds a **pipe, a store, and a query surface**. If a chunk finds itself
adding a new measurement, that is a signal it drifted.

### 1.3 The load-bearing gap

`/statusz` reports `subscriberDetails[].key` — a random per-session handle
(`newSubscriberStatsKey`, `hub.go:2845`) — and **nothing ever tells the client
its own key**. So the relay's view of a viewer and that viewer's view of
itself are two datasets that cannot be joined. "Per-viewer experience" is
exactly that join. Everything in this design is downstream of an identifier
that both ends know (D2).

---

## 2. Decisions locked with the owner (2026-07-26)

| Axis | Decision |
|------|----------|
| Architecture | A new **optional `gawk-telemetry` service**, **files-first**: gzipped NDJSON session artifacts on a PVC, queried by plain Go (DuckDB for ad-hoc — D11). Chart-gated, default off; a deployment that does not enable it behaves exactly as today |
| Retention | **14 days full fidelity**, then pruned by partition-directory delete — plus a **permanent per-session rollup** row. *(Default raised to 30 days by R31 UD15, so a release cycle fits inside the raw window; the mechanism is unchanged.)* |
| Read surfaces | **All four**: an **MCP server with `diagnose()`** (primary, machine-facing), a **plain HTTP JSON API**, a **minimal built-in web dashboard**, and the **Grafana dashboard deferred since R9 M8** |
| Collection | **Always on for every viewer and broadcaster, zero PII** — no IP addresses stored, coarse browser/OS class instead of the UA string, no cross-broadcast identity, no fingerprinting. R23's terms text updated to say so plainly |

---

## 3. Design decisions

### D1 — Collection is out-of-band HTTPS, not in-band WebTransport

Telemetry must **outlive the transport it is reporting on**. The failures
worth catching — the Safari stream wedge, a 4002 rollout blip, the R22
underrun pause, "it just froze" — are transport or session failures, and stats
that ride the failing session die exactly when they become interesting. That
alone settles it, and two further properties fall out:

- `navigator.sendBeacon` on `visibilitychange → hidden` delivers the final
  batch after the page is gone. An in-band path has no such hook: the session
  is already closing.
- Retry with backoff is possible, because the telemetry path has its own
  independent failure domain.

**The endpoint is a same-origin path on the frontend host** — the gawk-app
Ingress (`nginx-int`, cert-manager TLS, `gawk-app/deploy/charts/gawk-app/values.yaml`)
routes `/api/telemetry/` to the `gawk-telemetry` Service. No new
LoadBalancer, no new DNS record, no new certificate. Same-origin also removes
CORS from the picture entirely, which matters more than it sounds: a
cross-origin `sendBeacon` with `Content-Type: application/json` needs a
preflight it cannot perform during unload, and the usual workaround is to lie
about the content type. Same-origin needs neither.

The default ingest URL is therefore **the same-origin path, with no
configuration at all**; `config.js` may override it (an operator splitting the
services), and that override is the only case that has to think about CORS.

**Only the ingest path is routed publicly.** The read API and the dashboard
sit on a separate listener that the public Ingress never exposes (D14) — the
write surface has to be reachable by every viewer, the read surface has no
reason to be reachable by any of them.

### D2 — The correlation ID: a relay-minted, stateless-verifiable session token (wire `0x0D`)

The relay mints a per-session token and delivers it **in-band** after upgrade
— the browser WebTransport API exposes no response headers, the same
constraint that put R17's resume token (0x09) and R21's DeliveryAck (0x0C) on
the wire. New message **`TypeTelemetryHello = 0x0D`** (next free; 0x0C is
R21's), relay→client, sent once per session on both `/publish*` and
`/subscribe/{id}`; clients parse it and never send it.

It carries three things the client cannot otherwise know:

1. **The session token** — the ingest credential *and* the join key.
2. **The obfuscated broadcast key** — so the client never sends the raw
   broadcast ID (D8).
3. **Whether telemetry is enabled at all, and at what cadence** — the relay
   is the authority, so a disabled deployment produces clients that never
   collect anything rather than clients that POST into a void.

The token is a **stateless HMAC**, exactly R17's resume-token pattern
(`gawk-server/wire`, keyed by a shared fleet Secret): any relay pod mints it,
`gawk-telemetry` verifies it with no lookup, no shared database, and no
chatter with the relay. That buys the property that makes an unauthenticated
public write surface tolerable: **the ingest only accepts records from clients
that actually connected to a relay in this fleet**.

Relation to the existing `statsKey`: they stay **independent**, and the
relay's own scraped record carries both. `statsKey` remains the 32-bit
`/statusz` display handle it is today (unchanged semantics, unchanged tests);
`subscriberDetails` gains an additive `sessionId` field, and the relay is the
only party that sees both — which is where the join happens. Deriving one from
the other would leak part of a bearer credential into a public-ish JSON
endpoint for no benefit.

### D3 — Storage: hive-partitioned NDJSON, 14 days raw + permanent rollups

> **Amended by R31 (docs/36 UD15, 2026-07-30):** `-retention-days` now defaults
> to **30**, not 14. Nothing about the mechanism changed — retention is still a
> directory delete and rollups are still permanent — but a raw window shorter
> than a release cycle made "compare this session to one from before the R30
> change" rollup-only, which is the one comparison the permanent rows exist to
> support at full resolution.

```
/data/
  sessions/date=2026-07-26/broadcast=<12 hex>/<sessionId>.ndjson[.gz]
  rollups/date=2026-07-26.ndjson          # permanent, one line per session
  relay/date=2026-07-26/<pod>.ndjson[.gz] # scraped relay snapshots (D5)
```

`date=`/`broadcast=` are hive-style partitions, so both plain Go and a DuckDB
`read_json_auto(..., hive_partitioning=1)` prune by path instead of scanning.
Retention is then **a directory delete**, not a query.

A session file is written **plain while the session is open** and gzipped on
finalize (session end, or an idle timeout for sessions that vanish). Appending
to a gzip stream is legal but awkward to reason about under crash; a startup
sweep that finalizes orphaned `.ndjson` files is a directory scan and obviously
correct. One file per session means one writer per file — no interleaving, no
locking.

### D4 — The rollup schema is the one genuinely costly decision

Raw samples are disposable — 14 days and gone, and their shape may drift with
every milestone. The **rollup row is permanent**, so it is the only place
where getting the schema wrong is expensive. Rules:

- **Additive forever.** Fields are appended, never renamed or repurposed. A
  reader must tolerate rows from older releases missing newer fields — which
  sparse JSON gives for free, and which the query layer must not undermine by
  assuming presence. Enforced since 2026-09-22 by `internal/storedshape`: every
  stored path (rollups, raw session lines and their typed stats fields, relay
  observations, annotations) is recorded with its JSON type in a golden file,
  and a changed or removed one fails CI. The SQL views union partitions by
  name, so a type change does not fail at write time. It turns the column into
  JSON over all history.
- **Percentiles, not means, for anything experiential.** A mean fps over a
  session with one 4-second freeze looks fine. Median + p95 (+ p05 where the
  bad tail is low, e.g. fps) is the shape.
- **Store the verdict, not just the numbers.** `diagnose()`'s output at
  session end is recorded on the row (D6), which is what makes "has this got
  better since the R15 fix?" a single query over rollups instead of a
  re-analysis of raw windows that no longer exist.

Full field list in §4.6.

### D5 — The relay is *scraped*, and never pushes

`gawk-telemetry` polls each relay pod's existing ops `/statusz` (R9 M1) and
derives relay-side session records itself. The relay gains **no outbound HTTP
client, no telemetry queue, and no new failure mode**. That is not fastidiousness:
the relay process carries the media hot path for every broadcast on the pod,
and R19's finding 12 and R21's design are both about how a queue in that
process becomes a stall in someone's video. The one thing this design must
never do is put a telemetry backpressure path inside it.

Consequences, accepted and recorded:

- **Sessions shorter than the scrape interval are invisible to the relay
  side.** Their rollups are client-only and carry
  `relayCoverage: "none" | "partial" | "full"`, so a verdict never silently
  rests on a relay view that does not exist.
- **Close-time folded totals are missed** — a subscriber's final counters are
  folded into hub totals on close. The last pre-close scrape is the record;
  the delta to the fold is bounded by the scrape interval. Default 5 s.
- **Per-pod scraping needs per-pod addresses.** The existing metrics Service
  is a ClusterIP and load-balances, so scraping it hits one random pod. The
  relay chart gains an **optional headless companion Service**
  (`clusterIP: None`) whose DNS A records enumerate the pods; telemetry
  resolves it each interval. The existing metrics Service and its
  ServiceMonitor are untouched — Prometheus's scrape path must not change
  shape because telemetry showed up.

### D6 — `diagnose()`: the docs/13 playbook as code

The [bottleneck playbook](13-observability.md#bottleneck-playbook) is a
14-row symptom → discriminating-signals → verdict table. It is already written
and already correct; it has been the actual debugging procedure since R9.
`diagnose()` executes it.

Each rule is a small declarative record: `id`, the signals it *requires*,
a predicate over a session (or a broadcast's sessions) in a time window, a
verdict, and the **evidence** — the concrete numbers the predicate fired on.
Output is a **ranked list of candidates with evidence and confidence**, plus
an explicit list of signals that were unavailable, never a single asserted
answer. Two additions telemetry makes possible that the human procedure never
had:

- **Self-comparison**: this session's bad window against its own healthy
  window.
- **Fleet comparison**: this session against the rollup median for the same
  delivery mode / browser class / rung.

This is the chunk that decides whether R28 succeeded. An MCP surface that
returns raw samples is *worse* than today's copy-paste, because it spends
context to arrive at the same place.

### D7 — Relay numbers anchor; client numbers are testimony

A verdict must never let a client's self-report override a relay counter that
contradicts it. This is a correctness stance, not a security one — the trust
model is a known operator (CLAUDE.md), and nobody is forging telemetry. The
point is subtler and was earned the hard way in docs/20 finding 7: **a wedged
client's own accounting is the least reliable evidence in the system, and it
is exactly what a wedged client sends.** `queuedMs` was a shadow of the
worklet's real depth; it was confidently wrong; it drove the drop decisions.

So each rule declares its evidence's provenance (`relay` | `client` |
`derived`), and a rule resting only on client evidence caps its own
confidence. Where the two disagree, **the disagreement is itself a finding**
and gets surfaced rather than resolved silently.

### D8 — Zero-PII envelope, and where PII would otherwise leak in

"No PII" is a claim that has to survive the implementation, so name every
place it could leak:

| Leak | Mitigation |
|------|-----------|
| Raw broadcast ID (joinable, only ~31^6 strong — R9 D3) | The client never learns an ID it should not send: `TelemetryHello` carries the **obfuscated** key (`ObfuscateID`, `hub.go:1322`), and the ingest rejects anything else in that field |
| Full `navigator.userAgent` | Reduced **client-side** to browser family + major version + OS family (`"Chrome 152"` / `"Windows"`). The raw string never leaves the device |
| Source IP in the service, its logs, or the ingress access log | The service never reads, stores or logs the source IP; the chart's nginx annotations disable access logging on the telemetry path. Rate limiting uses the IP **without persisting it** — the same posture as R2's limiter |
| Fingerprintable extras (screen geometry, device memory, exact codec support matrices) | Not collected. The stats objects are pipeline metrics; anything identifying is an addition, not a subtraction, and must be argued for |
| Broadcast/session correlation across time | Session tokens are per-session and per-broadcast; there is no viewer identity, no cookie, no persisted client ID. *Amended 2026-11-28 (§4.18):* a session may carry a **chain ID**, a random handle held in memory by one screen for one broadcast, which links that screen's reconnects to each other and nothing wider — a reload, a new tab or another broadcast is a new chain |

R23's terms are updated (TM2): the existing text already reserves broad
monitor/analyze rights, and its factual "as currently operated, no persistent
media recording" **stays true** — telemetry is metrics, never media. But
silence about an always-on collection is not good enough; the practice
statement gains a sentence naming what is collected and what is not, and
`termsVersion` bumps.

### D9 — Never on the media hot path; an ingest failure is invisible

Collection is idle-time work on already-computed objects, under a hard byte
budget. Ingest is fire-and-forget: a failed POST is retried with backoff up to
a small cap and then **dropped**, silently, forever. No user-visible error, no
retry storm, no unbounded buffer. If telemetry can degrade a stream, the item
has failed on its own terms — so this is an acceptance criterion (TM2), not an
aspiration.

### D10 — Context discipline is an API property, not a habit

The failure mode this item exists to prevent is reachable by building it
carelessly: 80 fields × 200 samples of JSON is context incineration. So the
read API enforces it structurally:

- Every tool has a **bounded default response**. `get_session` returns a
  downsampled projection (default ~40 points, a curated field set); the full
  firehose requires naming fields *and* a window explicitly.
- `diagnose()` returns verdicts + evidence, never the underlying series.
- A documented **soft ceiling of 32 KB** on any default tool response, and a
  test that asserts it against a synthetic 4-hour session.

### D11 — DuckDB is a query option, not a runtime dependency

> **Amended by R31 (docs/36 UD18 + §8 Q1, 2026-07-30):** the owner chose a SQL
> console **on by default**, which reverses this decision's posture that
> arbitrary SQL should be a deliberate act. The arithmetic below still holds —
> DuckDB is not needed to ANSWER anything a first-class endpoint answers — so
> the resolution keeps it optional at the level that matters: `internal/sqlengine`
> sits behind a `duckdb` build tag, `go build ./...` on a fresh clone is still
> cgo-free and links none of it, and only the deployed image pays. What did
> change is that `mcp.Options.SQL` finally has a producer; it had accepted one
> since R28 with nothing ever supplying it, so the tool was a stub.

*Refines the ROADMAP sketch, which said "DuckDB rollups".* The arithmetic
does not support making it a dependency: 14 days of rollups is a few thousand
JSON lines, and a first-class endpoint reads either one session file or the
rollup set. Plain Go does that in milliseconds.

So: **all first-class endpoints are plain Go** over rollups + session files —
which keeps `gawk-telemetry` cgo-free, dependency-light and buildable
everywhere. DuckDB stays exactly where it earns its keep: **ad-hoc
exploration** over the raw window, as a documented recipe (`read_json_auto`
with hive partitioning, straight off the PVC), plus an *optional*,
default-disabled `query_sql` MCP tool for when a question has no endpoint yet.
The storage layout (D3) is chosen to make that recipe work well; nothing in
the service depends on it.

### D12 — A fourth module and chart, default off

`gawk-telemetry/` becomes a top-level Go module beside `gawk-broadcast/`,
following its established pattern exactly: `replace github.com/Tuhis/gawk/gawk-server => ../gawk-server`
for the shared token/wire code (R14 Decision 1's precedent — import `wire`,
never mirror it), its own release-please component, its own image and Helm
chart. It is **optional**: `telemetry.enabled: false` by default in both the
relay chart (mint no tokens, expose no headless Service) and the app chart
(no ingest route). An install that never enables it is byte-identical to
today, and that is checkable by `helm template` diff (TM3).

### D13 — Client collection lives on the main thread; zero worker changes

Both stats objects already arrive on the main thread fully assembled — the
viewer screen merges in `audioBuffer`, `featureGates` and
`presentationSurface` before stats reach the overlay, and `BroadcastStats`
comes back through the worker shell the same way. The collector therefore
subscribes to the same stats the overlay renders. **No worker message, no
transport change, no pipeline change**, on either surface. The native
broadcaster (R14/R25) gets a small reporter goroutine over `engine.Stats`.

### D14 — The built-in dashboard is a first-class surface, and Grafana answers a different question

Both were asked for; building the same view twice would waste that. The split
is by question, and by *time horizon*:

- **Built-in dashboard** (served by `gawk-telemetry`, Go `embed`, no build
  step): **what is happening right now** — every live broadcast, its
  broadcaster, and every one of its viewers, with anything obviously wrong
  **highlighted without the operator going looking for it**. Plus the
  after-the-fact session page with sparklines and the `diagnose()` verdict.
  This is the surface that replaces "ask the friend to paste a blob", and it
  is the only surface a human uses *while a stream is live*. Full design in
  §4.8.
- **Grafana** (finally closing R9 M8): **trends over time** — fleet health,
  release-over-release comparison, capacity — driven by Prometheus as R9
  designed it. Rollup-derived panels are a stretch that would need a
  JSON/Infinity datasource pointed at the read API; flagged as an open
  question (§8), not a commitment.

The consequence, recorded because it reverses an earlier ordering in this
doc's own drafting: **the dashboard is not the droppable half.** A live
operational view is the thing an owner reaches for at 21:00 when a friend says
"it's stuttering", and it is what makes the always-on collection worth having
before any AI is involved. Grafana (TM9) is the part that can slip; the
dashboard (TM8) cannot.

**Exposure**: only the *ingest* path is public (D1). The dashboard and the
read API live on a **separate listener**, exposed via ClusterIP and, at the
operator's discretion, an internal-only Ingress — never on the public path
that carries ingest. That is R9 D1's posture for `/metrics`, for the same
reason: the read side aggregates every broadcast on the fleet, and it should
be no more reachable than `/statusz` is today. Consistent with that
precedent, it carries no auth by default (cluster-internal), with optional
basic auth for operators who route it through an Ingress.

### D15 — Strict envelope, tolerant payload, typed rollup

Validation is not one policy. A batch carries two kinds of data with opposite
requirements, and applying one stance to both breaks something either way.

**The envelope is protocol: strict, reject on violation.** `v`, `token`,
`role`, `broadcastKey`, `seq`, `final`, `app.*`, `startedAtMs`, and the
*structure* of `samples`/`events` (array; each entry a finite numeric `tMs`
and an object `stats`). Wrong type, missing field or unknown `v` ⇒ **400 and
nothing written**. It is small, stable, security-relevant, and it is the same
posture `wire` takes ("strict, like every other parser here").

**The stats payload is data: tolerant reader, never reject.** Strictness here
would actively hurt, for a structural reason rather than a stylistic one —
**version skew is permanent, not transient**. Stats objects are produced by a
browser SPA a viewer may have loaded hours ago, and `ViewerStats` has grown in
R5, R9, R10, R12, R15, R16, R18, R19, R21 and R22. A closed field list on the
service means shipping a gawk-app with a new field rejects every batch from
updated clients until the service is redeployed, and an old open tab is
rejected forever — losing telemetry exactly during a deploy, which is when it
is most wanted. R17 already wrote the rule down for internal protocols: skew
tolerance is mandatory. So:

- **Known fields are typed.** A declared field list with expected types; a
  wrongly-typed value is **dropped and counted**, never fatal. This matters
  most for anything feeding percentile math or a `diagnose()` predicate — a
  string `"30"`, a `null`, or a non-finite number must never silently become
  a data point in an fps series.
- **Unknown fields are kept verbatim** into the NDJSON. A new client's new
  field survives an old service and becomes queryable the day the service
  learns its name. The store is schemaless, so this costs nothing.
- **`app.version` in the envelope is the schema version.** No separate field:
  every sample is already attributable to the exact release that produced it.

**Structural bounds are enforced regardless of types** — max samples per
batch, max events, max fields per stats object, max nesting depth, max string
length. This is the part that actually protects the disk and the JSON parser,
and being type-agnostic it does not rot as the stats objects grow.

**Schema quality is a signal, not an error.** Coerced, dropped and unknown
field counts are tallied per session and land on the rollup row
(`schemaAnomalies`), so "this client is sending nonsense" becomes a
diagnosable fact rather than a silent hole. Both directions are useful: a
spike of *unknown* fields means clients are running ahead of the service, a
spike of *coercions* means a real client bug.

**The rollup is strictly typed, by construction.** It is the permanent
artifact (D4) and therefore the one worth rigidity — and because the service
computes it from already-validated inputs, a value that could not be computed
is **absent**, never a wrongly-typed guess. Raw samples are disposable in 14
days; put the rigor where the permanence is.

### D16 — Episodes are the unit of experiential truth; medians describe the steady state

Added 2026-07-27, after an audit asked whether R28 as shipped could answer the
question it was built for: *"why is this stream stuttering, and why does my
viewer framerate drop to 2 every now and then?"* It could not. The data was all
present and one rule already encoded that exact signature, yet every consumer
of that data collapsed the session to a **median** or to a **single last
sample**, so an intermittent collapse came back `healthy`.

Six mechanisms hid it, and they are worth naming because each looked correct in
isolation:

1. **Funnel rules read session medians.** 30 fps with periodic 5-second dips has
   a median of 30, so every funnel rule passes. This was deliberate: an earlier
   version compared one side's median against the other's p05 and falsely fired
   `decoder-choking` on a clean e2e stream. The fix for that false positive
   installed a false negative here.
2. **The rollup computes `p05` and `min` for every fps series and no rule reads
   them.** `playoutOffsetMs`'s P95 was the only tail statistic any rule
   consumed.
3. **2 fps evades every freeze detector.** The stall threshold is 1000 ms; at
   2 fps frames arrive every ~500 ms, so `timeSinceLastFrameMs` never crosses
   it. `stalls: 0` for a visibly stuttering stream. This is not a coincidence —
   2 fps *is* the 500 ms GOP cadence, so the keyframe-only failure mode sits
   precisely under the freeze threshold by construction.
4. **`keyframe-gap-churn` is diluted by the session window.** It needs
   `resyncs ≥ keyframes × 0.5`; inside a dip that ratio is ~1.0, but across a
   30-minute session with occasional dips it is ~0.02. The rule was right, the
   window was wrong.
5. **The live projection folded only the last sample of each batch** — four of
   every five samples never reached the live rules — and `EscalateSamples = 2`
   then suppressed what survived, because an instantaneous fact cannot hold for
   two consecutive evaluations.
6. **The client decimated before sending**, keeping one stats tick per
   `reportIntervalMs` and discarding the three between with no aggregation.

The decision: **stop trying to make one statistic answer two questions.** A
median answers *"did this stage keep up for most of the session?"* — which is
what the funnel ratios ask, and it must keep answering exactly that, because
finding 2's false positive is a real failure mode. Dips are a **separate,
orthogonal** measurement answering *"did this session ever fall apart, how
often, for how long, and what did the counters do while it did?"*

So episodes are added *beside* the percentiles rather than replacing anything:

- **Nothing about the funnel ratios changes.** No ratio ever mixes statistics.
- **An episode is a contiguous run of samples** where the primary rate sits
  below a fraction of that session's own baseline. Self-relative, so a
  deliberate 5 fps stream is not permanently accused, and a 60 fps stream
  dropping to 20 is caught even though 20 fps would be fine elsewhere.
- **Counter deltas are captured across the episode.** This is what turns "your
  fps dipped" into "your fps dipped *because* every GOP was broken and only
  keyframes survived" — playbook row 9 evaluated inside the dip window, where
  its ratio is meaningful, instead of across a session that dilutes it.
- **The same detector runs on both windows** (D6's one-engine rule): the
  rollup's window is the session, the live projection's is a rolling ~2-minute
  window. An episode fact is *durable within its window*, which is what makes
  it survive the hysteresis that instantaneous facts could never clear.

Two supporting changes follow, and neither is optional if the first is to work:

- **The client keeps the interval's minimum** rather than only its last tick.
  It rides as a nested `intervalMin` object (the `audioBuffer` precedent), so a
  dip shorter than one report interval is still visible. Deliberately **not**
  by emitting the worst tick as *the* sample: that would bias every median
  downward and re-break the funnel ratios finding 1 protects.
- **`get_session`'s downsampling becomes envelope-preserving.** Decimation —
  every Nth sample — is exactly the wrong reduction for troubleshooting: it
  drops transients silently, and a 4-second dip in a 30-minute session had
  roughly an 8 % chance of surviving into the default view. Each bucket now
  yields its **worst** sample, so a dip can never be downsampled away, and the
  response says so.

**Why not simply lower the stall threshold?** Because 2 fps is not a freeze and
must not be reported as one. A viewer receiving 2 fps is receiving media
continuously; a stall is the absence of it. Collapsing the two would make
`stalls` mean two different things and would still miss a dip to 8 fps.

---

## 4. Mechanism

### 4.1 Wire: `TelemetryHello` (0x0D)

Fixed 35 bytes, big-endian, strict-parsed like every sibling message, golden
vectors mirrored into all three `wire` implementations (Go, `wire.ts`,
`gawk-broadcast`'s `wirecheck`):

| Offset | Size | Field |
|--------|------|-------|
| 0 | 1 | `Version` (0x01) |
| 1 | 1 | `TypeTelemetryHello` (0x0D) |
| 2 | 1 | flags — bit 0 `enabled`; bits 1–7 reserved, must be 0 |
| 3 | 2 | `reportIntervalMs` (uint16) |
| 5 | 24 | session token (§4.2) |
| 29 | 6 | obfuscated broadcast key (raw digest; hex-encoded by the client) |

Sent once per session, after upgrade, on `/publish`, `/publish/{id}` and
`/subscribe/{id}`. **Not** sent on `/internal/subscribe` — an edge is
plumbing, not a client (R17 W4's `internal` flag already marks it). Clients
parse and never send; a `TelemetryHello` arriving where a client is the sender
is dropped, matching `TypeViewerCount`'s rule.

`enabled: 0` means the fleet has telemetry off: the client collects nothing
and the remaining fields are ignored. A relay predating R28 sends nothing at
all, which the client treats identically — so an old relay and a
telemetry-disabled relay produce the same (correct) client behaviour.

### 4.2 The session token

```
token = expHour (uint32 BE) ‖ nonce (12 B) ‖ tag (8 B)          # 24 bytes
tag   = HMAC-SHA256(telemetryKey, expHour ‖ nonce ‖ broadcastKey ‖ role)[:8]
```

- `telemetryKey` is a 32-byte fleet Secret (chart-provisioned, same shape as
  R17's `statsKey`/`internalPsk`/`resumeTokenKey`). Absent ⇒ telemetry
  disabled, `enabled: 0`.
- `expHour` is mint time + 24 h in unix hours. The verifier rejects expired
  tokens with one HMAC and no bucket sweep — a long broadcast is well inside
  the window, and a token that outlives its session is only useful for
  submitting records that would be attributed to a session that ended.
- `role` ∈ {`viewer`, `broadcaster`} is bound into the tag, so a viewer's
  token cannot submit broadcaster-shaped records.
- **`sessionId` = hex(nonce)** (24 chars). It is what appears in storage,
  filenames, `/statusz` `subscriberDetails[].sessionId`, and every read API.
  The *token* — the credential — is never stored, by either the relay
  (stateless) or the service (verify-and-discard).

A forged token requires the fleet key. A replayed one is bounded by expiry
and, being tied to one `sessionId`, can only pollute a session that already
exists.

### 4.3 Ingest envelope, batching, budget

`POST /api/telemetry/v1/ingest`, `Content-Type: application/json`,
optionally `Content-Encoding: gzip`:

```jsonc
{
  "v": 1,
  "token": "<48 hex>",
  "role": "viewer",
  "broadcastKey": "<12 hex>",
  "seq": 3,                    // batch counter; gaps are recorded, not fatal
  "final": false,              // true on the unload beacon
  "app": { "version": "0.9.1", "surface": "viewer",
           "browser": "Chrome 152", "os": "Windows" },
  "startedAtMs": 1769424000000,
  "samples": [ { "tMs": 0, "stats": { /* ViewerStats verbatim */ } } ],
  "events":  [ { "tMs": 8123, "kind": "reconnect", "detail": "close 4002" } ]
}
```

**Events matter as much as samples.** A 2-second sample grid cannot represent
a reconnect, a close code, a delivery-mode switch, an R4 ladder step, a
decoder error, or an R22 presentation handoff — and those are exactly what a
human narrates when describing what went wrong. They are cheap and they carry
the story.

Sizing, which is what justifies files-first over any real database:

- A `ViewerStats` sample is ~1.5 KB of JSON. Reporting cadence is ~2 s (the
  overlay keeps its 500 ms tick), so ~750 B/s/viewer uncompressed.
- Batches flush every ~10 s ⇒ ~7.5 KB, comfortably under the browser's 64 KB
  `keepalive`/`sendBeacon` body cap. `CompressionStream('gzip')` where
  available (feature-detected, like everything else here) takes it to ~1 KB —
  NDJSON of near-identical records compresses ~10×.
- Ten viewers × 2 h/day ≈ **5 MB/day stored**, ≈ **75 MB for the whole 14-day
  window**. A PVC and a prune job cover it; ClickHouse would be answering a
  question nobody asked.
- Hard per-session byte budget (16 MiB since R76, [docs/77](77-broadcaster-memory.md) D12; it was
  4 MB, meant as a 5-hour session, which a native broadcaster filled in about
  90 minutes at the 2 s cadence). On
  exhaustion the collector drops to events-only and records that it did — a
  truncated session must never look like a complete one.

Validation of this envelope is strict; validation of the `stats` objects
inside it deliberately is not, and the structural bounds that hold either way
(samples per batch, fields per object, nesting depth, string length) are in
**D15**.

Flush hooks: the periodic timer, and `visibilitychange → hidden` via
`sendBeacon` (`pagehide`/`unload` are unreliable on mobile; `hidden` is the
one that fires, and it is bfcache-compatible).

### 4.4 Relay scrape and join

Every `scrapeInterval` (default 5 s), for each pod resolved from the headless
Service: `GET /statusz` → append one line per broadcast and per subscriber to
`relay/date=…/<pod>.ndjson`, stamped with the observation time and the pod's
role (origin/edge, already in `/statusz` since R17).

The join is `sessionId`, present on both sides: the client's own records under
`sessions/`, the relay's observations under `relay/`. At finalize the rollup
row carries both, plus `relayCoverage` (D5).

### 4.5 Rollup row (permanent — §D4's rules apply)

One line per session in `rollups/date=….ndjson`:

- **Identity**: `sessionId`, `broadcastKey`, `role`, `relayPod`, `relayRole`,
  `appVersion`, `relayVersion`, `browser`, `os`, `startedAt`, `endedAt`,
  `durationMs`, `relayCoverage`.
- **Data quality** (D15): `schemaAnomalies` — counts of coerced, dropped and
  unknown stats fields, plus batch `seq` gaps and whether the session hit its
  byte budget. A verdict computed over a session with a high anomaly count is
  a verdict to distrust, and this is what makes that visible.
- **Configuration** (what this session *was*): delivery mode, playout mode,
  interpolation on/off, resolution + fps rung, codec, hardware acceleration,
  `pipelineContext`, `renderer`, `transport`, `presentationSurface`.
- **Funnel** (median/p05 or p95 as appropriate): viewer `receivedFps`,
  `decoderFps`, `renderedFps`; broadcaster `captureFps`, `encoderFps`,
  `sentFps`.
- **Episodes** (D16, §4.10): per primary series, the count / total / longest /
  worst / share of the dips a median hides, plus the delivery-counter deltas
  measured *inside* them. Additive and keyed by series name.
- **Health**: stall count, total and longest stall ms, `reorderGapResyncs`,
  `framesDroppedIncomplete`, `framesDroppedLate`, keyframe waits,
  `configsApplied`, reconnect count + close codes seen.
- **Latency/jitter**: median + p95 of `capToRenderMs`, `liveEdgeDriftMs`,
  `timeSyncRttMs`, `playoutOffsetMs`, `arrivalJitterMs`,
  `renderCadenceP95Ms`.
- **Audio**: `audioState`, `avSkewMs` median/p95, underruns, `gapsConcealed`,
  `gapsSkipped`, `overflowDrops`, `resets`, `contextSampleRate`.
- **Relay side** (joined): `dropped`, `sendErrors`, `keyframesSent/Dropped`,
  carrier counters, DVR counters, and the broadcast's `ingressFramesLost`.
- **Verdict**: `diagnose()`'s ranked output at session end, with evidence and
  confidence.

### 4.6 Read API and MCP tools

One implementation, two façades — the MCP server is a thin wrapper over the
same handlers, so they cannot drift:

| Tool / endpoint | Returns | Default bound |
|---|---|---|
| `list_broadcasts(since, limit)` | broadcast summaries with session counts + worst verdict | 50 rows |
| `list_sessions(broadcast?, since, role?, verdict?, limit)` | rollup rows, projected | 50 rows |
| `get_session(sessionId, fields?, window?)` | **envelope-preserving** downsampled timeline + events (D16 — each bucket yields its worst sample, so a dip is never decimated away) | ~40 points, curated fields |
| `diagnose(sessionId \| broadcastKey, window?)` | ranked verdicts + evidence + unavailable signals | verdicts only |
| `compare(sessionIds[] \| session vs fleet)` | field-by-field deltas vs the fleet median for the same class | 1 table |
| `fleet_summary(since, groupBy?)` | the "overall average": percentiles by delivery mode / browser / rung | 1 table |
| `query_sql(sql)` | DuckDB passthrough — **optional, default disabled** (D11) | operator-set |

### 4.7 Rule shape for `diagnose()`

```
Rule {
  id            "leg-b-single-viewer"
  requires      [relay.subscriber.dropped, relay.broadcast.ingressFramesLost,
                 client.timeSinceLastFrameMs]
  predicate     this subscriber's drop rate ≫ peer median AND ingress loss ≈ 0
  verdict       "Leg B for this viewer — their downlink or machine"
  evidence      the actual numbers, each tagged relay | client | derived
  confidence    capped when only client-provenance evidence fired (D7)
}
```

The initial rule set is the docs/13 playbook's 14 rows, transcribed. New rules
are how a field finding gets institutionalized: docs/20 finding 8's
concealment-vs-overflow ratio is a rule; finding 12's `avSkewMs` over-report
becomes a rule the moment its signature is known — and the 14-day window is
what will let it be known.

### 4.8 The live dashboard

The operator-facing half of the item (D14). Its single design goal:
**someone who opens it during a live stream should see whether anything is
wrong before they click anything.** Everything below follows from that.

#### 4.8.1 Three views, deep-linkable

1. **Fleet view** (the landing page) — two groups, never interleaved.
   **Live** first: one row per live broadcast with short broadcast key,
   uptime, broadcaster health, viewer count, **worst viewer health**, and the
   two or three relay signals that matter at a glance (ingress loss, egress
   drops, publisher present/away), sorted by **severity, not recency** — so
   problems float to the top and a healthy fleet is a short quiet list. Then
   **Recently ended** below it (owner decision 2026-07-26): the last ~10
   broadcasts within ~6 h, recency-sorted, each carrying its stored
   `diagnose()` verdict. That group is served straight from the rollup index
   (permanent, tiny), not the live projection — so it costs nothing and it
   shows the *final* verdict rather than a re-computation.
   **A live `warn` always outranks an ended `bad`**: the grouping is the
   precedence, because only the live one can still be acted on. An empty
   fleet is then honest *and* useful — you land on what just happened instead
   of a blank page.
2. **Broadcast detail** — the broadcaster and its viewers **in one table**,
   because they are the same kind of thing: both are sessions with tokens,
   distinguished by a `role` column, with the broadcaster pinned first. The
   broadcaster row carries the send-side funnel (capture → gate → encode →
   sent), encoder queue and pressure, active rung/codec, and uplink signals;
   each viewer row carries delivery mode, received/decoded/rendered fps,
   stall state, live-edge drift and capture→render latency, audio state, and
   its own health. Any row expands to a sparkline strip over the last few
   minutes.
3. **Session detail** — the after-the-fact view of one ended session: the
   full timeline, the events (reconnects, close codes, ladder steps, mode
   changes), and the stored `diagnose()` verdict with its evidence.

Every view is **deep-linkable** (hash routes, matching the main app's
convention), so "look at this" is a pasted URL. `diagnose()` output includes
the dashboard URL for the session it analysed — which is what lets Claude hand
a human something to *look* at rather than a wall of numbers.

#### 4.8.2 Where "live" comes from

The live view is served from an **in-memory projection**, not from disk: the
relay scraper (D5) refreshes the relay side every ~5 s, and ingest refreshes
the client side as batches land (~10 s). Disk is for history; the live page
never reads a session file.

That means the two halves of a row have **different freshness**, and the UI
says so rather than painting them as one instant: relay-side values are ≤ 5 s
old, client-side values ≤ ~15 s. A viewer whose client telemetry has gone
quiet while the relay still sees the subscriber is shown as **stale**, and a
subscriber that never reports at all (an old client, a blocked endpoint) is
shown as **unknown** — never as healthy. Painting an absence of evidence as
green is the one thing an ops dashboard must not do.

The page **polls one endpoint** (`/live`) every 2 s. Not SSE or WebSocket:
polling has no connection state to lose, survives any proxy, is trivially
debuggable with `curl`, and 2 s against an in-memory projection costs
nothing at this scale.

#### 4.8.3 Health model — one rule engine, two windows

Severity comes from **the same rules as `diagnose()`** (D6), evaluated over
the live rolling window instead of a stored session. Two truths about the same
stream disagreeing on a dashboard would be worse than no dashboard, so there
is one engine; live evaluation simply uses the subset of rules whose signals
are available continuously.

The window is what makes "one engine" work, and it is a property of the
**facts**, not of the rules (deviation 21). Relay counters are cumulative, and
the playbook's counter rules are written for a rollup, where the total *is* the
session; fed lifetime totals they could only ratchet, and no hysteresis can
clear a number that never comes down. So the live projection feeds per-scrape
**deltas under the same fact names**: the rollup's window is the session, the
dashboard's is a scrape interval, and each rule reads one name either way.
Gauges (queue depth, DVR lag, subscriber counts) stay absolute — a delta of
"how deep is the queue" is not a thing.

A rule may only require a signal a producer actually emits. That is not a
convention but a test: `rules.ProducibleFacts` lists every producible fact
tagged by producer, every rule's `Requires` must be listed, and each producer's
emitted set must equal exactly its share. Row 10 shipped requiring a signal
nothing produced, which fails invisibly — the rule reads `unavailable` forever
and looks like a rule.

Four states, deliberately few: **ok · warn · bad · unknown**. Lifecycle
(`live` / `away` / `ended`) is carried *separately* — a broadcaster in the
R1 grace period is `away`, which is not a fault.

The two dimensions are orthogonal and mean different things, which the
presentation has to respect (§4.8.4). A **live** row's severity is a claim
about *right now*, computed over the rolling window; an **ended** row's is a
claim about *how the whole session went*, read from the stored verdict. So
they are labelled differently — `LIVE · warn` against `ended 14 min ago ·
2 issues` — because "is stuttering" and "stuttered" are not the same
statement, and a dashboard that renders them identically invites acting on a
problem that is already over.

What lights a row up, by side:

| Side | Warn / bad signals |
|---|---|
| Broadcast | relay ingress loss above threshold; publisher active but no frames relayed; egress drops with `reason="bandwidth"`; keyframe drops with `reason="slow"` across *all* subscribers; approaching a configured limit |
| Broadcaster session | encode funnel gap (post-gate fps ≫ encoder fps), encoder queue growing, sent fps below encoded fps, repeated reconnects |
| Viewer session | stalled (`timeSinceLastFrameMs` beyond a GOP multiple); received fps far below the broadcaster's sent fps; decoded ≪ received; that subscriber's queue/carrier drops or DVR resyncs climbing; playout offset pinned at its clamp; audio underruns/overflow drops; reconnect churn |
| Either | no telemetry despite the relay seeing the session (**unknown**, never ok) |

**Escalation is hysteretic**, following the project's dwell instinct (R4, R27):
a state must hold for two consecutive evaluations to escalate, and clears only
after a dwell (~15 s). For an ops view the asymmetry is deliberate — problems
should appear promptly and must not vanish before the human finishes looking
at them.

#### 4.8.4 Presentation

**Amended 2026-07-27 (owner decision): the page is a React SPA (`ui/`), built
by Vite and embedded in the binary.** The original decision is preserved below
because the reasoning still governs — what changed is one half of it.

The locked text said *"no build step and no external asset fetch — the
dashboard must work on a port-forward from a laptop with no network."* Those
are two claims with very different weight, and only the first was traded:

- **"No external asset fetch" is load-bearing and unchanged.** A built bundle
  embedded in the binary satisfies it identically — every byte still comes from
  this process. It is asserted against the built output, not assumed: the
  document may reference only relative paths, and nothing shipped may name a
  package registry or font service.
- **"No build step" was the convenience half**, and it stopped paying. §4.8.1
  designs three deep-linkable views with per-row sparklines; one was built, and
  the remaining two are where hand-rolled DOM gets expensive. The evidence was
  already on the record: both UI defects found on first deployment — cards
  collapsing on every poll, and the find-marker vanishing — were the same
  defect, `root.textContent = ''` followed by a full rebuild, and each was fixed
  by hand-writing state preservation that a reconciling renderer provides for
  free. A third view would have meant hand-rolling a router too.

What the SPA is **not** allowed to change: the health model, the severity and
lifecycle channels, the never-green rule for absent evidence, and the polling
cadence. All of it carries over, and the tests moved with it — the two Go
source-level guards written when this module had no JS runtime are now real
component tests.

Rejected alternative — **a separate frontend service** (own image, chart and
nginx, mirroring `gawk-app`). It buys independent deployability, which for an
ops page shipping in lockstep with its own backend is close to worthless, and
it costs three things that are not: basic auth currently wraps the dashboard,
`/v1/*` and `/mcp` in one place and would have to move to the Ingress; the page
would need CORS or Ingress-level routing to reach its own API; and
`kubectl port-forward svc/gawk-telemetry-read 8081:8081` would stop being
sufficient — which is the workflow this section exists to protect. Revisit if
the UI ever needs to deploy on its own cadence.

Operational consequences, recorded so they are not rediscovered: `go build`
never depends on npm (a committed placeholder keeps `//go:embed dist`
compilable, and a bundle-less binary serves an honest "UI not built" page);
assets use stable filenames rather than content hashes, because the page is
served `no-store` and hashing would buy nothing; and CI builds the UI in its own
job while the release image builds it in its own Docker stage, so nothing
generated is committed.

*Superseded original:* Plain HTML + a small vanilla JS file, embedded in the
binary (Go `embed`), **no build step and no external asset fetch** — the
dashboard must work on a port-forward from a laptop with no network.

It is deliberately **not** part of R6's design system: different origin,
different build, no shared tokens, and coupling an ops page to the product's
component library buys nothing. It does borrow R6's **monochrome restraint**,
for a functional reason — in an otherwise monochrome table, one amber row is
unmissable.

Colour therefore carries **two orthogonal channels, and nothing else**:

- **Severity → hue.** Amber and red accents, reserved exclusively for
  `warn`/`bad`; `ok` and `unknown` spend no hue at all.
- **Lifecycle → contrast.** Live rows at full contrast, ended rows
  **recessed** (desaturated, lower contrast), `away` between them. So an
  ended `bad` still shows its red — you can see at a glance that last
  night went badly — but it cannot out-shout a live `warn` sitting above
  it. Recession is what lets the ended group be present without competing
  for attention, which is the whole reason it is safe to show it.

**Neither channel is ever encoded by colour alone.** Every row carries a
status glyph and a text label (`LIVE`, `away`, `ended 14 min ago`) alongside
the severity word, so the page survives a colour-blind reader, a greyscale
screenshot pasted into a chat, and the ended group being distinguishable at
all if the CSS fails to load.

No login, no time-range picker on the live view (it is live), no
configuration. The fleet view is the whole product for the common case.

---

## 4.9 Implementation status & deviations (2026-07-26)

**TM1–TM8 implemented; TM9 (Grafana) dropped by owner decision.** Automated
gates green in all four modules (`gawk-server` gofmt/vet/`-race`,
`gawk-telemetry` gofmt/vet/`-race`, `gawk-broadcast` vet/tests,
`gawk-app` tsc/vitest/oxlint/build) plus `helm lint`/`helm template` on all
three charts. **Manual verification (§6) is pending** — none of the eight
numbered passes has been run.

Deviations from the design as written, recorded rather than silently absorbed:

1. **The hello rides a reliable uni stream, not a datagram** (owner decision).
   §4.1 said "sent once per session, after upgrade" without naming a carrier,
   and the two precedents disagree: ResumeToken (0x09) uses a uni stream,
   DeliveryAck (0x0C) used a datagram and had to grow a re-announce loop
   because one-shot join-time datagrams get lost. A lost hello is worse than a
   mislabelled row — it is a session that silently never reports — so the
   ResumeToken precedent won. The viewer already dispatches server uni streams
   by wire type, so 0x0D slots in beside StreamFrame and ReliableCarrier.

2. **D13's "no worker message" holds for collection, not for the hello.**
   Collection genuinely lives on the main thread and adds no worker traffic.
   But wire 0x0D *arrives* inside the viewer's nested transport worker, so it
   crosses as its own message on both worker hops (`telemetryHello`).
   Deliberately its own message rather than a `ViewerStats` field: the token is
   a bearer credential, and `ViewerStats` is what Copy diagnostics serializes
   for pasting into a chat.

3. **D8's framing was loose; the mechanism is what was implemented.** A viewer
   obviously *does* know the raw broadcast ID — it is in `#/view/<id>`. What
   prevents it being reported is that the session token's HMAC binds the
   *obfuscated* key, so a batch carrying anything else fails verification. The
   ingest rejects it as a 400 before a byte is written.

4. **A payload number can never reject a batch.** Go's JSON decoder *errors* on
   a number overflowing float64, so decoding `stats` inline would have let one
   absurd value inside a payload reject the whole batch — exactly the
   strictness D15 rules out for payload data. `stats` is therefore kept raw at
   envelope-decode time and decoded separately with `UseNumber`, turning the
   overflow into a drop-and-count. Found by the test written for D15's
   tolerance criterion.

5. **Truncation is announced, not just flagged.** Setting the byte-budget flag
   was not enough: once samples stop, every later flush is empty and returns
   early, so the marker would never have reached the wire and a clipped session
   would have read as one that simply ended. Crossing the budget now emits a
   `telemetry-budget-exhausted` event, which guarantees at least one more
   batch carrying `truncated`.

6. **p05 does not catch a short freeze, and the rollup says so.** The
   acceptance criterion's "mean hides a freeze" argument stops working at
   percentiles too: two bad samples in 122 is 1.6 %, below the 5th percentile,
   so `p05` correctly reads 30 fps through a 4-second stall. That is precisely
   why the row carries explicit `stalls`/`longestStallMs`/`totalStallMs`
   fields, counted as *episodes* rather than samples. The test asserts both
   halves, including the limit.

7. **Freshness overrides severity *after* hysteresis, not before.**
   Hysteresis is for rule-derived severity, which is a judgement over noisy
   measurements. "This client has been silent for 30 s" is a clock reading with
   no blip to filter; delaying it would have shown a viewer as healthy after it
   demonstrably stopped reporting — the exact failure the override exists to
   prevent.

8. **Stored sessions are self-describing on read.** `ParseTimeline` originally
   took the role from the live state only, so a session read back from disk
   lost it and every role-scoped rule was silently skipped. Identity now comes
   from the records, which already carry it on every line.

9. **MCP is streamable HTTP on the read listener** (owner decision), and the
   JSON-RPC surface is implemented directly rather than through an SDK — three
   methods over one POST endpoint did not justify a dependency tree, following
   the same instinct that kept DuckDB out of the runtime (D11).

10. **`diagnose()` on a healthy session returns a positive verdict** (owner
    decision, closing the §8 open question): the checks that passed, the
    signals that were unavailable, and any caveats. Returning nothing is honest
    but reads as a failure and gives a caller no way to tell a clean session
    from an analysis that never ran.

11. **The rule set is 15, not 14.** docs/13's fourteen rows plus
    `audio-overflow-latch` — docs/20 finding 8's concealment-vs-overflow ratio,
    which took a human noticing two counters together. Institutionalizing it is
    exactly what D6 says new rules are for.

12. **`gawk-telemetry` does not scale horizontally, and the chart refuses to
    try.** One writer per session file (D3) and one in-memory live projection;
    `replicaCount > 1` fails template rendering, and the strategy is `Recreate`
    so two pods never hold the same PVC.

13. **The app chart's default render is not byte-identical** — it gains one
    inert `"telemetryUrl": ""` line in `config.js`, which `getTelemetryUrl()`
    reads as unset. The relay chart's default render *is* byte-identical,
    asserted by diff against `HEAD`, and both are checked in CI.

14. **`relayCoverage` "full" requires two scrape intervals**, not one. A
    session sampled once cannot support a claim of full coverage even if the
    scrape happened to catch it.

15. **Native telemetry needs an explicit `-telemetry-url`.** The browser
    defaults to a same-origin path on the page it was served from; a native
    binary has only the relay origin, which is a different host by construction
    (the relay is a UDP LoadBalancer, the frontend an Ingress — the same reason
    `config.AppURL` exists separately). Unset means off. — **Superseded
    2026-07-27 by §4.15**: the premise (not derivable) still holds, the
    conclusion (therefore off) did not survive contact with the fleet the
    binaries are actually handed out for. Unset now means the default fleet's
    collector, and `off` is the opt-out.

16. **TM9 (Grafana) dropped**, per the owner's scope decision and the doc's own
    "TM9 is the droppable one". The §8 rollup-datasource question stays open.

17. **An R20 e2e pass was added** (`e2e/run.mjs --telemetry`), which the chunk
    table never asked for. Every other R28 test runs against fakes, in-memory
    sinks or handler-level calls — the same shape as the gap docs/24 finding 10
    found in R19, where "every carrier test ran against in-memory fakes or a
    zero-loss loopback, so a regression degrading carriers back to lossy
    delivery would ship green". The pass proves the pipe EXISTS: a real relay
    mints a real 0x0D onto a real uni stream, a real browser parses it and
    POSTs a real batch, and a real service verifies the token and stores a
    session `diagnose()` can answer about — with **the join** (the relay's
    `subscriberDetails[].sessionId` equalling the stored session's) as the
    headline assertion, because that is the gap R28 exists to close.
    Default-off is asserted on **every other** pass: the standard viewer run
    fails if it sees a single telemetry request.

### Review-round fixes (2026-07-27)

An adversarial review of the whole change (PR #151) found eleven defects and
four nits. What changed, and the reasoning worth not re-deriving:

18. **The live projection had no lifecycle** (finding 1). `EndSession` and
    `NoteEnded` had no production caller, so `Snapshot().Ended` was always
    empty — the recessed "Recently ended" group, a headline TM8 requirement,
    could never render — and nothing ever left `bcasts`/`sessions`, so every
    viewer that ever connected stayed a row forever. **A broadcast ends when a
    scrape round stops listing it**: that is the relay's own statement, since a
    GC'd hub disappears from `/statusz` while a broadcaster merely away keeps
    its entry through the whole R1 grace, so no threshold had to be invented.
    `relayscrape.Round` therefore carries `Complete` — only a round in which
    every pod answered may be read as an absence — and **a pod that answers
    with no broadcasts counts as having answered**, because its empty answer IS
    the evidence. Two quiet-timeout backstops sit under it (5 min per
    broadcast, matched to the relay's GC grace; 2 min per session, matched to
    the writer's idle timeout) for the client-only deployment, where no round
    ever arrives to declare anything absent. Session ends are wired at the
    writer's finalize, so all three endings converge. `newWriter` was extracted
    from `run()` so the wiring itself is testable — the original suite called
    the end methods directly, which is precisely why a dead hook shipped green.

19. **The ingest limiter was fleet-global wearing a per-IP name** (finding 2).
    Every browser arrives through the frontend Ingress, so `RemoteAddr` keying
    gave the whole fleet one bucket with a per-IP budget: ~50 concurrent
    sessions at the shipped defaults, against this project's ~1000-viewer
    target. It is now two tiers — a **global** cap sized from the target
    (300/s, burst 1200, which covers the whole fleet flushing at once after an
    R17 rolling update) and a **per-verified-session** bucket applied after the
    token check (1/s, burst 10). The fairness tier is now stronger than what it
    replaced: a session id is authenticated, so unlike an IP or a header it
    cannot be borrowed — and no client IP is consulted or bucketed at all,
    which is what D8 claimed and the code did not quite do.

20. **429 meant different things to the two collectors** (finding 2's tail).
    The native reporter treated every non-5xx as permanent; the browser retried
    everything blind. Both now retry 429 and only 429 — the one 4xx that says
    "later, not never" — and drop a rejection the service will repeat
    identically. The browser transport gained an outcome shape to carry that; a
    bare boolean still means what it meant.

21. **The live path evaluated cumulative counters** (finding 4). §4.8.3
    promised "the same rule engine … over a live window" and no window existed:
    `carrier-queue-overflow` marked a viewer bad for four hours over one event
    at minute 3, and `relay-egress-saturation`'s "every subscriber has dropped
    something" converges to true on any long broadcast of a drops-over-stalls
    relay. The projection now keeps each pod's and each subscriber's previous
    scrape and feeds **deltas under the same fact names** — one engine, two
    windows: the rollup's is the session, the dashboard's is a scrape interval.
    Counters and gauges are enumerated rather than guessed; a first observation
    emits no counter fact at all (a session already hours old has lifetime
    totals that say nothing about now); a counter going backwards is a relay
    restart, so that window is void.

22. **Broadcast facts were last-writer-wins across pods** (finding 6). Origin
    and edge report the same key by design and the scraper collects them
    concurrently, so role, counts and rule outcomes flapped at scrape cadence.
    Facts are held per pod and derived deterministically: the **origin** is
    authoritative for the publisher's leg and for `viewersGlobal` (R18 already
    aggregates it there — a second fleet total that could disagree would be
    worse than none), egress is additive, and the audience is the sum of each
    pod's real subscribers with edges excluded.

23. **One advertised rule could never fire, and five could not fire where it
    matters** (finding 5). Row 10 required `relay.framesRelayedPerSec`, which
    no producer set. The signal is now produced on both paths, and the guard
    the review asked for came with it: `rules.ProducibleFacts` is the inventory
    of what the producers actually emit, tagged by producer, held from both
    sides — every rule's `Requires` must be listed, and each producer's emitted
    set must equal exactly its share. Writing it immediately found **four more
    rules dead on the read path** (`leg-b-single-viewer`,
    `relay-egress-saturation`, `bandwidth-cap`, `viewer-count-gap`), which had
    required broadcast-level signals only ever derived for the dashboard — so
    `diagnose()`, the surface this item exists for, could not fire a third of
    the playbook. It also caught four fact names invented while writing the
    inventory, which is the argument for pinning it against real emission
    rather than against a hand-maintained list.

24. **Ingest had no idempotency** (finding 8). A replayed batch was appended and
    counted twice; a client offline past the finalize tombstone produced a
    second rollup row for one session. A batch numbered below what its session
    has stored is now dropped and counted, and the read path collapses rollup
    rows by sessionId keeping the last. Both stay tolerant of the legitimate
    cases: a gap is still a gap, and a first batch numbered above zero is a
    resumed session rather than a duplicate.

25. **StrictMode killed the browser collector** (finding 7). Cleanup called the
    terminal `stop()`, and StrictMode's mount→cleanup→remount reuses the same
    ref, so every dev session collected nothing. Cleanup now runs `finish()`
    synchronously and defers only the terminal flag, which the next effect
    setup cancels — the shape `useViewerConnection`'s worker teardown already
    uses. Recreating the collector was rejected: both screens close over the
    returned value inside `useCallback`s and StrictMode does not re-render
    between cleanup and remount, so a swapped instance would bind them to a
    dead object — an invisible failure in place of a visible one.

26. **Read-listener credentials were compared with `!=`** (finding 11), on the
    one surface an operator may route through an Ingress. Now `crypto/subtle`,
    both halves evaluated.

27. **Truncation split characters, and oversized objects dropped fields in map
    order** (nits). Byte-boundary truncation stored invalid UTF-8 that
    `json.Marshal` rewrites to U+FFFD — a corrupted value, not a shortened one
    — in three Go helpers and, one encoding layer down, in the browser's
    UTF-16 `slice`. `sanitizeObject` now visits known fields first, then
    unknown, both lexical, so which fields survive an oversized payload is
    reproducible. D15's contract is unchanged: still tolerant, still
    drop-and-count.

28. **The telemetry-off CI claim was stronger than the check** (nit). The PR
    body said "asserted by diff"; the step grepped for two tokens. It is now a
    whole-render, case-insensitive absence check — deliberately not a golden
    byte-diff, because the render carries the chart version, appVersion and
    image tag, so a golden file would need regenerating at every release-please
    bump and would fail for reasons that have nothing to do with telemetry.

### Defects the e2e pass found on its first run

All five were fixed at the source; none was reachable from the unit suite.

- **The CORS preflight could never reach the handler.** The ingest routes were
  registered method-scoped (`"POST /v1/ingest"`), and Go's `ServeMux` matches
  on method — so an `OPTIONS` preflight 404'd, the handler's own OPTIONS branch
  was unreachable dead code, and the browser blocked every cross-origin POST
  before sending it. Handler-level tests call `ServeHTTP` directly and pass
  with the bug present; the regression test is deliberately at the mux level.
  (Split-origin CORS itself was unimplemented until this pass needed it —
  D1 acknowledges the mode and nothing served it.)

- **A late batch duplicated the permanent rollup row.** With an idle timeout
  shorter than the client's flush interval, the sweep finalized a live session
  between its own flushes and every later batch re-created it: ONE viewer
  produced THREE rows. Duplicate rows corrupt every query over the permanent
  artifact (D4), so a finalized session now carries a tombstone for one idle
  timeout and a late batch is dropped and counted (`LateBatches`) rather than
  resurrecting it.

- **`relayCoverage` was never joined.** The rollup hardcoded `"none"`; TM4's
  join existed for `diagnose()`'s facts but was never written back to the row.
  That is not a missing field but an active lie — every verdict would be
  caveated as client-only even when the relay watched the whole session. The
  `Verdicter` hook now takes the row by pointer so the join happens before the
  verdict that reasons about it.

- **`diagnose()` was confidently wrong about a clean stream.** It fired
  `decoder-choking` on a healthy 30 fps loopback viewer because `factsFor` took
  the **median** of `receivedFps` and the **p05** of `decoderFps` — comparing
  "typical received" against "worst decoded", which any session with a warmup
  ramp fails. Both sides of a funnel ratio are now medians. This is exactly the
  §8 "verdicts that are confidently wrong" risk, and mixing statistics across a
  ratio is how you manufacture one.

- **Legitimate absence was counted as a data-quality anomaly.** `ViewerStats`
  declares dozens of fields as `T | null` (`avSkewMs` with no audio,
  `connection` because no browser ships `getStats()`, `renderedFps` on the
  main-thread path). Counting those as `dropped` gave a healthy 13-sample
  session 70 anomalies, which `distrustReason()` then reported as *"a client
  bug is likely"* — the false-alarm mirror of the wrong verdict above. A null
  is now **absence**: omitted from the stored object, counted as nothing. Only
  a wrongly-typed *non-null* value is an anomaly. Nested unknowns also count
  once rather than once per child.

Two smaller things the same run surfaced: the collector classified headless
Chrome as `"unknown"` (it reports `HeadlessChrome/`, never `Chrome/`), and four
`ReassemblerStats` counters were missing from the known-field table, arriving
as unknowns on every sample. Both fixed; a structural test now pins that every
field of that interface is typed.

### First-deployment findings (2026-07-27)

R28 reached a real cluster for the first time. The pipe worked end to end on the
first live broadcast — the relay minted `0x0D`, a browser reported, and the
headline join held (`publisherSessionId` and `subscriberDetails[].sessionId`
both equalled their stored sessions). Four defects surfaced that no test had
reached, all test-first fixed:

1. **The live projection dropped the publisher's relay half.** `ObserveRelay`'s
   `broadcast` branch received `o.SessionID` (the scraper sets it from
   `publisherSessionId`) and discarded it: only the `subscriber` branch ever
   attached a session or set `lastRelay`. So a broadcaster read `relayState
   unknown` / `relayAgeMs -1` on a page whose own relay data named it, and — the
   worse half — **a relay-visible publisher that never reported was not rendered
   at all**, which is precisely the "absence of evidence must still appear" rule
   the subscriber branch was written to honour. Every test helper had built
   broadcast observations with no session id, which is why it shipped green.

   Not a consequence, though it looked like one: the three broadcaster rules
   read client signals *by design* (the capture→encode→send funnel is not
   visible to a relay), so their capped confidence is D7 working, not damage.

2. **Client identity never backfilled.** `Browser`/`OS`/`AppVersion`/
   `StartedAtMs` were set only in `ObserveClient`'s create branch. The relay is
   scraped every 5 s against a 10 s client flush, so for a viewer the row almost
   always existed already and the client column stayed blank for the whole
   session. Backfilled on every batch now, from non-empty values only so a later
   batch cannot blank an earlier one. Note the coupling: fix 1 made publisher
   rows relay-creatable too, so shipping it alone would have blanked the
   broadcaster column as well.

3. **The dashboard collapsed every expanded card on each 2 s poll.** `render()`
   rebuilds every card and recomputed `open` from severity alone, so reading a
   session table was impossible. What is carried across the rebuild is
   deliberately *not* open-state but the operator's **disagreement with the
   severity default** — remembering raw open-state would pin a card open long
   after its fault cleared and defeat the auto-open the page exists for.

4. **A stream could not be found by its code.** Added `POST /v1/resolve`
   (§4.12).

### 4.12 Finding a stream by its code

The zero-PII envelope (D8) means the dashboard can only ever label a row with
the obfuscated key, and an operator holding the six-character code off their own
screen had no way to find that row. The mapping is now available, and the shape
is the whole point:

- **One direction, server-side.** `-stats-key` (optional, unset by default) lets
  the service compute `hex(HMAC-SHA256(statsKey, code)[:6])` — the same
  construction as `Registry.ObfuscateID` — and the page highlights the matching
  card. The key never reaches a browser: `hub_test.go` pins that the digest is
  not offline-computable, and shipping the key to the client would destroy that.
- **`POST`, never a query string.** A join credential in a URL lands in browser
  history, `Referer` and every proxy log; a GET shape is not routable at all.
  The code is never stored and never logged.
- **Nothing about D8 relaxes.** The code is operator input, not client-reported;
  `/statusz` is untouched, so R2's hardening decision stands.
- **Off by default, and the cost is stated rather than buried:** a service
  holding the stats key can enumerate join codes for the broadcasts it stores
  (31⁶ HMACs is minutes). Enabling it is a deliberate act, the posture
  `query_sql` already takes.

The construction is a mirror of code this module cannot import (`ObfuscateID`
lives in gawk-server's `internal/hub`), so it is pinned by a **golden vector**
the way every other mirror in this repo is — verified three ways against the
real implementation and against `openssl`.
### 4.13 Telling a viewer which session it is (2026-07-27)

§4.12's mirror image. That one gave an operator holding a join code a way to
find the *broadcast*; this one gives an operator on a voice call a way to find
the *person* — the actual shape of the problem R28 was built for, where a friend
says "it keeps stuttering" and the dashboard is showing four viewers on that
broadcast, all of them anonymous by design (D8: no IP, no UA, no cross-session
identity). Nothing on either screen connected the two, so the operator was back
to guessing from the numbers, which is exactly what `diagnose()` exists to stop.

The viewer stats overlay now opens with a **Telemetry → Session id** row.

- **The sessionId, never the token.** They are 24 bytes of one field and the
  distinction is the whole security argument (§4.2): the sessionId *names* a
  session — the relay already records the same value in
  `subscriberDetails[].sessionId`, the ingest re-derives it from the verified
  token — while the tag is what *authorizes* writing to one. So the id goes on
  screen and into Copy diagnostics; `lib/telemetry.ts`'s standing rule that the
  token reaches the ingest endpoint and nowhere else is untouched, and a test
  pins that the blob never contains it.
- **Eight characters on screen, twenty-four in the tooltip and the blob.** The
  dashboard's session column prints `sessionId.slice(0, 8)`, so the row matches
  it by construction, and eight hex characters is about what a person can read
  down a phone line. `diagnose()` wants all 24, so the full id rides the
  tooltip and the Copy-diagnostics JSON.
- **Only an id that has a row.** The value is read back from the collector, not
  derived from the hello: a fleet with telemetry off still sends a well-formed
  token in a hello that starts no session, and naming that would send an
  operator hunting for a row that cannot exist. No session ⇒ `—`, with the
  reason in the tooltip.
- **Kept after the session ends, replaced on reconnect.** A viewer reads their
  id out *because* the stream just broke, and the dashboard keeps ended sessions
  in their own group (D14). A reconnect is a new token and a new row, so the
  row follows it.
- **First, not last.** The one person who needs the row is being talked through
  finding it on a phone; it should not be below six sections of funnel counters.

Deliberately viewer-only for now: the broadcaster overlay belongs to the
operator, who already knows which broadcast is theirs. The same row on that
surface is a small, obvious follow-up if joining a broadcaster row by hand ever
becomes the awkward step.

### 4.14 Tab visibility (2026-07-27)

A viewer whose tab is in the background reports `renderedFps: 0` while decode
carries on perfectly: the browser stops firing rAF. Nothing in the data could
tell that apart from a rendering failure, because the difference is not in any
number — it is a fact only the document knows.

**What was actually at risk, stated precisely, because the obvious answer is
wrong.** No rule reads `renderedFps`, and the dip detector runs on
`receivedFps`/`sentFps` (§4.10), so a backgrounded viewer has never produced a
false verdict. The real exposure is the **permanent rollup row** (D4): a session
where the tab was minimised for half its life recorded a `renderedFps` median
describing tab state rather than rendering, on the one artifact that is never
pruned. Second is the human reading the dashboard, who saw a cliff with no
explanation. Third is any rule added later that reads a presentation series.

The signal is two fields on both `ViewerStats` and `BroadcastStats`:
`documentHidden` (state at the instant of the sample) and `documentHiddenMs`
(**cumulative**). The counter is what makes an interval answerable — a sample is
an instant, but every rate in these stats is measured over the gap between
samples, so "hidden right now" cannot say whether the window that produced a
number was clean. Counter-deltas are already how the live projection and the
rollup read this class of signal (TM10), so it composes with machinery that
exists. Collected on the main thread, because `document` does not exist in a
worker — which keeps D13 intact: no worker message, on either surface.

**The two roles are treated oppositely, and getting this backwards would hide a
real fault.** For a *viewer*, a hidden window is not evidence of anything wrong
— nothing was supposed to be rendered — so hidden samples are excluded from the
viewer's **presentation** series (`renderedFps`, `renderCadenceP95Ms`) and from
nothing else: received, decoded, jitter and latency all kept being measured by
the worker, and filtering those would be the same error in the other direction.
For a *broadcaster*, a hidden tab is throttled by the browser, so it genuinely
sends fewer frames and **every viewer sees it** — that is a fault to explain,
never one to filter away. No broadcaster series is filtered, and a test pins the
difference.

Absent visibility fields mean *keep the sample*: every client predating the
signal reports nothing, and dropping their data would silently empty the series
for the entire installed base. A session spent wholly in the background
therefore has **no** presentation series rather than a confident zero — "not
measured" and "measured, and it was zero" are different claims, and only the
second is evidence.

The dashboard shades hidden spans on the timeline and names them in the legend,
so the collapse reads as a fact rather than a mystery. The shading is
low-contrast by design: it qualifies the data, it does not compete with it, and
the words carry the meaning if the tint does not survive a screenshot.

### 4.15 The native broadcaster reports by default (2026-07-27)

Deviation 15 above made native telemetry opt-in — "unset means off" — reasoning
from a fact that is still true: the ingest URL is not derivable from anything a
native binary knows, because telemetry is a same-origin path on the *frontend*
Ingress while the relay is a UDP LoadBalancer. What that argument establishes is
that the address must be **written down somewhere**. It does not establish that
the somewhere has to be the user.

And the user was the wrong place to put it, for the same reason the default
relay URL was: the native broadcaster is not a general-purpose tool people
deploy, it is a binary handed to a friend so they can stream a game
(`INSTALL.md` is addressed to exactly that person). Asking them for two URLs
before anything works is friction paid on the first run, every time; asking them
for the *telemetry* URL in particular is asking a question they cannot answer
and would never think to. The consequence was that R28's entire native producer
was, in practice, dark — the one broadcaster surface that runs on the hardware
whose findings filled docs/19 and docs/20, reporting nothing, on a service built
because hand-shuttled diagnostics blobs had stopped scaling.

**What changed.** `config.DefaultRelayURL` and `config.DefaultTelemetryURL` name
the reference fleet, both surfaces resolve at use rather than at save, and the
CLI flag / GUI field / env var override as before. Three values, one rule each:

| `telemetryUrl` | result |
| --- | --- |
| blank | `DefaultTelemetryURL`, **only** when the relay resolves to `DefaultRelayURL` |
| a URL | that endpoint, on any relay |
| `off` | nothing sent — no request of any kind leaves the process |

**The pairing rule is the part worth not re-deriving.** Blank does not mean "the
reference collector, always"; it means "this fleet's collector, and I am on the
default fleet". A session's token is an HMAC minted by the relay it connected to
(D2), so a batch produced against a self-hosted relay cannot be verified by
someone else's collector — it would be rejected 4xx and dropped on the first
attempt. Nothing would land either way; the reason to make it not *happen* is
that silently POSTing a private deployment's session data to a third party's
host is the wrong default even when the third party discards it. An operator
running their own fleet sets their own URL and gets exactly what they asked for.

**`off` needs a word because blank is taken.** Empty already means "use the
default", so the opt-out cannot also be empty. The relay's `-metrics-addr off`
(R9) had already spelled this idea, and reusing the spelling beats inventing a
second one.

**Resolution happens at use, never at save.** Neither the config file nor the
GUI's Save writes a resolved default back, so a release that moves the fleet
address moves with it instead of being pinned by whatever every user's config
captured the first time they pressed Save — and blanking a field is how you get
back to following the default. A test asserts `Save` writes neither constant.

**The reporter's endpoint became mutable** (`Reporter.SetURL`, read per
`Start`). It was fixed at construction, which was fine when it came from a flag
and wrong the moment it came from a settings field: editing the field would
otherwise have needed an app restart to mean anything. Queued batches keep the
endpoint they were *produced* for rather than picking one up at send time — a
repoint must not deliver the previous session's final batch to the new
collector, whose key cannot verify that token anyway.

**Default-on is disclosed, not buried.** The CLI prints where it reports on
startup with the way to stop it; the GUI's settings card shows the resolved
relay and the resolved collector (or "off — nothing is sent") computed live from
what is typed, not from what was last saved. R23's terms already describe what
is collected (`termsVersion` 2026-07-26), and the GUI's existing terms line is
unchanged.

Unchanged: everything downstream. Zero wire, relay, service, viewer and
`gawk-app` changes; D8's zero-PII posture, the hello gate (a relay with no
telemetry key sends no hello and a client that gets none collects nothing), and
the byte-identical-when-off chart renders all stand.

### 4.16 A key appears in exactly one group (2026-07-27)

Reported from the deployed dashboard: broadcasts visible in **Live and in
Recently ended at the same time**. Two bugs, one root — nothing ever reconciled
the recessed group against a broadcast key that came back.

A broadcast key names the **code**, not one session of it. Codes come back, by
design and often: a broadcaster resuming past the relay's grace, R14's
auto-resume (docs/19 Decision 21), R17's reclaim across a rollout — each
re-creates the hub under the same ID, and one fleet `statsKey` makes that the
same obfuscated key. `endBroadcastLocked` filed a tombstone and deleted the
state; the next observation of that key re-created it live, and the tombstone
then sat beside the live card for the whole `EndedRetention` window (6 h). The
result is the one thing §4.8.1's grouping decision forbids: **two cards making
contradictory claims about one broadcast**, the recessed one saying "nothing
here can still be acted on" about a stream that is live right now. The same
gap's other half filed a *second* tombstone when that run ended, so one key
could hold two final verdicts — and, since the page keys its list by the
broadcast key, two React children with the same key.

The invariant now holds in the projection, not in the renderer: `broadcast()`
drops a key's tombstone when it re-creates that key live, and
`appendEndedLocked` replaces a key's previous tombstone rather than prepending
beside it. **Newest verdict wins** — the run that just ended is the one an
operator is looking for, and the previous run's history is in its permanent
rollup, which is where history belongs. Bounded by construction: `p.ended`
carries at most one entry per key.

Not a false end, and worth stating so it is not re-diagnosed as one: two
consecutive *complete* rounds that omit the broadcast really are the relay's own
statement that the hub is gone (§4.8.2). The projection was right that the
broadcast ended; it was wrong that the tombstone still described a key that had
since come back.

### 4.17 History repair: two corruptions rewritten (2026-11-01)

*Removed 2026-12-29 (owner decision).* The repair ran on the reference
deployment, and its code, `-repair-history` and `config.repairHistory` are
gone. This section stays as the record of what rows with a `repairs` field
went through. The bound and the readers' leg rule below still apply, and so
does the start gate, which now covers the orphan sweep. A data dir last
written by v1.14.1 or older should boot any release from v1.14.2 until this
removal once before going further.

**Owner decision, 2026-11-01:** two known corruptions in stored history are
rewritten in place, despite D4's "the rollup row is permanent". D4 still
holds for everything else. This is a one-time repair with a recorded scope,
not a precedent for editing history when a number looks odd.

**What was corrupt.**

1. **#376's latency.** From about 2026-07-28 until the client fix (#376,
   2026-09-25), viewers published the broadcaster tab's *age* (seconds to
   48 minutes) as `capToRenderMs` and `liveEdgeDriftMs`. Those samples
   went into the rollup row's `Series` Stat. The raw samples are past the
   retention window, so a poisoned Stat cannot be recomputed.
2. **R30 stripe legs.** A striped viewer holds one primary and up to four
   leg relay sessions, all carrying its sessionId (docs/35 §5.8). Before
   #657 the scraper stored legs as if they were viewers, with no marker,
   and `JoinRelay` took the row's subscriber facts (`relay.dropped`,
   `keyframesDropped`, `carrierQueueOverflow`, `carrierRecordsDropped`,
   `dvrResyncs`) from whichever observation came **last**, which could be
   a leg on another pod. The session diagnose (`factsFor`) and the dip
   movers had the same read. It was still live on `main` after #657 for
   any relay line already on disk.

**The bound.** `rollup.MaxPlausibleLatencyMs = 120 000` (two minutes). The
deepest delay a playout mode is built for is gawk-app's Deep buffer at its
30 s maximum (`MAX_DVR_BUFFER_MS`; the relay's `-dvr-window` defaults to 3 s
and has no upper limit, but the viewer clamps its buffer to 30 s, so a larger
relay window only stores more), where every `capToRenderMs` sample is a little over
30 s. The bound clears that with room, and nothing this platform does
produces a two-minute latency: a larger value is a clock fault. #376's
values ran up to 48 minutes; samples from a broadcaster tab younger than two
minutes slip under the bound and stay, which is the price of not deleting
real Deep-buffer history. gawk-app's source guard (#668) uses the same
bound, and #670 moved it to 120 s with this one. If a native viewer ever
publishes `capToRenderMs` with a deeper buffer, revisit both. *Revised 2026-11-01 in #669's review: the first value, 30 s, equalled
the Deep buffer's maximum and would have deleted real Stats.*

**What changes going forward.**

- `rollup.Compute` leaves latency samples above the bound out of the Stat,
  and the series is absent if none are left. The live projection drops such
  a reading from the row (and clears the previous one, so a stale value is
  not left showing as "now"). No rule reads either series today; the live
  row's cap→render column is where a bogus value would mislead. Raw lines
  keep the value: ingest stays tolerant (D15).
- `JoinRelay`, `factsFor` and `relayMovers` use one predicate,
  `relayObservation.viewerOf`, judged by `relayscrape.IsAudience`. An edge
  session or a stripe leg never feeds a session's own relay facts, pod or
  role.

**What the repair rewrites** (`internal/repair`, run once at startup):

- **Rollups, every date.** A `capToRenderMs` or `liveEdgeDriftMs` entry
  whose `max` exceeds the bound is **deleted**. It is not clamped or
  re-derived: absent means "could not be computed" (D15). On a viewer row
  that striped (`counters.stripeLegDials > 0`, or `series.stripeActive.max
  > 0`), the five subscriber-derived `relay` keys are deleted, because they
  may be a leg's. `ingressFramesLost` and `framesRelayed` come from the
  broadcast and stay. Each changed row lists what was done in the new
  additive `repairs` field: `latency-implausible-2026-11`,
  `stripe-leg-relay-2026-11`.
- **Raw relay files, every date still present (plain and `.gz`).** One
  scrape round stamps every pod's observations with the same `atMs`
  (`ScrapeOnce` reads the clock once), and a leg can land on any pod behind
  the UDP load balancer. So a group is `atMs + broadcastKey + sessionId`
  across all pod files of a date. Stored subscriber lines and the
  broadcast lines' `subscriberDetails` are grouped separately under the same
  rule. In a group with more than one audience entry and no `stripeLeg`
  marker, all but one are marked `stripeLeg: true`. The one kept is the
  entry with the most keyframes, because legs never receive keyframes
  (docs/35 §5.1). On a tie (no member has a keyframe yet) the first in file
  order is kept, which is arbitrary. Counts are then right. On a tie day a
  session's own drop figure may be a leg's. That data expires with the raw
  window anyway.

**What it cannot do.** It cannot restore a deleted Stat, or a striped
viewer's real relay counters on a row whose raw relay lines are already
pruned. Those fields are now absent rather than wrong. `relayPod` and
`relayRole` on a striped row are left as written, and may name a leg's pod.
Rows finalized before #376 from non-striped viewers whose latency stayed
under the bound are untouched, even if some of their samples were
inflated: the bound only removes values that cannot be latencies.

Two limits of the relay pass:
- **It needs a fleet-wide `statsKey`.** The group key includes
  `broadcastKey`, which is the relay's HMAC of the broadcast ID. Without a
  shared `config.statsKey` (`GAWK_STATS_KEY`) each pod draws its own random
  key, so one broadcast has a different `broadcastKey` on every pod (and
  after every restart). A leg on another pod is then never grouped with its
  primary and stays unmarked. The reference deployment sets the shared key.
- **A reconnect can be mistaken for a leg.** If a viewer's old relay
  session lingers until the QUIC idle timeout (about 30 s) after it
  reconnects under the same telemetry `sessionId`, those rounds hold two
  audience entries, and the dead one (more keyframes so far) is kept while
  the live one is marked. That affects a few rounds of raw data, which
  expire with the window.

**How it runs.** On the first start of a release that carries it, `run()`
binds the ingest listener first, behind a start gate, and then calls
`repair.Run`. The store, the scraper and the real ingest handler are built
only after it returns, so nothing appends while files are rewritten. During
the repair the gate answers `/healthz` with 200, so the liveness probe (no
`startupProbe`, about 90 s of failures allowed) does not kill the pod. Every
other ingest request gets **503 with `Retry-After: 30`**. The read listener
is not up yet, and **the scraper does not run**. So that one boot has an
ingest outage and a relay-data gap as long as the repair: clients retry
their batches, and relay observations for that window are simply missing.

Rollup rows are rewritten through `map[string]json.RawMessage`, so fields a
newer release wrote survive (docs/gotchas.md). Relay lines are never decoded
into values. A small scanner finds the fields the grouping needs and where
each subscriber object ends, and the marking is a byte edit: `"stripeLeg":
true` is inserted before the object's closing brace, or an existing
`stripeLeg` value is overwritten. Key order and every other byte stay as
stored. Lines that do not parse, and lines with nothing to fix, are kept byte
for byte. Unchanged files are not rewritten. A changed file is streamed
through a temp file in the same directory, `fsync` and `rename`, and stays
gzip at the default level, so the volume does not grow. A relay file that
cannot be read whole (a `.gz` cut short) is skipped and counted, never
rewritten from its readable prefix. Leftover temp files from an interrupted
run are removed first.

**One attempt, ever.** `<data>/repairs/2026-11-history.started` is written
before the first file is touched, and `2026-11-history.done`, with a JSON
summary of what changed, when it completes. The same summary is logged as one
`history repair applied` line. A boot that finds `.started` without `.done`
knows an attempt died (OOM, liveness kill) or failed. It removes any leftover
temp files, logs a Warn naming the file, and boots normally without
repairing. Every rewrite is atomic, so a partial run leaves consistent,
partly repaired data. To re-run, delete `.started` and restart. Repaired data
is a fixed point, so a re-run changes nothing already fixed, and it finishes
a relay group an interrupted run marked only partly.

**Operator note:** the signal handler is installed after the repair, so a
SIGTERM during it (a second `helm upgrade`, whose `Recreate` strategy
terminates the old pod first, or a node drain) ends the process at once and counts as a death. Don't roll
the deployment again until the `history repair applied` line is logged
(about six minutes at the reference deployment's size).

A returned error is treated like a death, not retried at the next boot. The
errors it can hit (a full volume, an unreadable directory) recur, and a retry
per boot would repeat the whole outage window on every restart.
`-repair-history=false` (`GAWK_TELEMETRY_REPAIR_HISTORY`, chart
`config.repairHistory`) skips it entirely.

**Measured, 2026-11-01**, on a synthetic data dir shaped like production
(765 MB on disk: 14 dates of pre-#657 gzip relay files from 3 pods with a
round every 5 s, 4 broadcasts of 7 viewers each with a quarter striped, about
13 GB of JSON uncompressed; plus 100 days of rollups), with `GOMAXPROCS=1`
to approximate the 500m CPU request:

| | wall | peak RSS |
|---|---|---|
| first version (`encoding/json` decode, map re-encode, file buffered in memory) | ~2.5 min per date, about 36 min projected (stopped after 4 dates) | 1.41 GiB and climbing |
| shipped version (scanner, hashed group index, streamed byte edits) | **6 min 11 s** for all 14 dates | **439 MiB** |

In the shipped version, gzip recompression is about half the CPU. Rewriting
at `BestSpeed` cut a date from 27 s to 19 s but made the files 1.75 times
larger, which is too much on a 2 GiB volume holding 800 MB. `/healthz`
answered 200 on all 185 two-second probes during the run, and ingest
answered 503 on all of them. A second boot logged `already applied` in under
a second. A boot after the first one was `SIGKILL`ed 25 s in logged the Warn
and started normally. Production should therefore expect roughly **6
minutes of ingest 503s and no relay scraping** on that one boot.

| Goal | Verified by |
|---|---|
| A leg (or edge) observation after the primary does not set the row's relay counters, pod or role; legs alone give coverage `none` | `readapi.TestJoinRelayIgnoresStripeLegsAndEdges` |
| Session diagnose and dip movers ignore legs | `readapi.TestSessionRelayReadersIgnoreStripeLegs` |
| Latency samples above the bound are out of the Stat; at the bound they stay; all-bogus gives an absent series | `rollup.TestImplausibleLatencySamplesAreExcluded`, `rollup.TestAllImplausibleLatencyLeavesSeriesAbsent` |
| A 30 s Deep-buffer viewer's latency is plausible; the bound keeps at least 4× headroom over `MAX_DVR_BUFFER_MS` | `rollup.TestDeepBufferLatencyIsPlausible` |
| The live row drops an implausible latency and clears the stale one | `live.TestLiveRowDropsImplausibleLatency` |
| Rollup repair: poisoned series and leg-derived relay keys deleted, broadcast keys kept, `repairs` recorded (appended to an existing list), unknown fields and series preserved, unparsable lines verbatim, unchanged rows and files untouched | `repair.TestRollupRepair` |
| Relay repair: one audience entry per session per round across pod files, the keyframe holder kept, already-marked entries not counted (post-#657 rounds need nothing), `.gz` stays gzip, unknown fields preserved, quiet dates untouched | `repair.TestRelayRepair` |
| Relay repair re-run after a stop between two pod files' rewrites finishes the group, primary kept | `repair.TestRelayRepairFinishesAPartlyMarkedGroup` |
| Runs once (done marker with summary); an operator re-run changes nothing already fixed; crash residue removed; an unreadable relay file is skipped, not fatal and not rewritten; an empty data dir completes and is marked | `repair.TestRunOnceAndIdempotent`, `repair.TestUnreadableRelayFileIsSkippedNotFatal`, `repair.TestRunOnEmptyDataDir` |
| One attempt: the in-progress marker precedes the first rewrite; `.started` without `.done` skips the repair (and removes temp files) with `ErrPreviousAttempt`, and deleting `.started` allows a re-run | `repair.TestInProgressMarkerPrecedesTheFirstRewrite`, `repair.TestAPreviousAttemptIsNeverRetried`, `main.TestRepairHistoryRunsOnceBeforeTheStore` ("previous attempt died") |
| Relay marks are minimal byte edits: insert into the right object (strings containing braces, empty objects, whitespace), overwrite an explicit `false`, untouched lines byte-identical | `repair.TestRelayEditsAreMinimal` |
| `/healthz` answers 200 and everything else 503 with `Retry-After` until the real handler is installed | `main.TestStartGateServesHealthzUntilOpened`; the production-sized measurement above |
| Flag, env and default; startup wiring runs before the store and logs one summary line; disabled touches nothing | `main.TestRepairHistoryFlag`, `main.TestRepairHistoryRunsOnceBeforeTheStore`, `helm template` with `config.repairHistory` default and `false` |
| `repairs` is an additive stored field | `storedshape` golden (`rollups.repairs`) |

### 4.18 One participant, many sessions (2026-11-28)

**What went wrong.** On broadcast `8bac8416ded2` one Chrome viewer in
Reliable delivery reconnected eighteen times in three and a half minutes:
each session's stream-path watchdog fired after 8 s without a keyframe while
the edge relay serving it shed whole GOPs (carrier queue overflow), and each
reconnect re-joined into the same backlog. The broadcast timeline drew that
as eighteen viewers. Its 24-lane cap kept the first 24 sessions by join time,
so most of the loop, and the session that finally held, were listed only as
"14 further participants". The stored broadcast verdict said `healthy` with a
caveat that "32 of 34 viewers" were degraded, and named no cause.

The cause was structural. A reconnect is a new relay session with a new token
(§4.2), so it is a new stored session. That stays correct for the store: two
transport sessions' samples must never merge into one row. Nothing linked the
sessions afterwards, though.

**Decisions.**

- **The client states the chain.** The web collector mints a random 6-byte
  **chain ID** per screen and stamps it on every batch of every session that
  screen opens (`chainId` on the envelope, 12 hex characters). A new
  broadcast in the same screen mints a new one, so it never links two
  broadcasts. It is memory-only and random, so a reload is a new chain. It
  passes D8 for the same reason a sessionId does: it names sessions and
  identifies nobody. Ingest shape-checks it like `roomKey`, and like
  `roomKey` the token does not cover it, so it is a grouping hint and not an
  identity. It is stored on the session's **meta line** and on the rollup row
  (additive, `storedshape` golden), and on the live row.
- **The read API infers chains it was not told.** Older clients and the
  native ones send no chain ID. For those, a session is chained to the one
  before it when it starts within 10 s of that one's end (2 s of overlap
  tolerated), from the same client class (role, browser, OS, version, room,
  issuer), and only when the pairing is unambiguous on both sides. A viewer
  link also needs the earlier session to have ended by reconnecting: every
  web reconnect logs that event on the session it ends, and the native iOS
  viewer sends no viewer telemetry, so a viewer that ended without one left,
  and a same-class viewer arriving seconds later is somebody else.
  Broadcasters resume without that event and keep the gap rule alone. The
  gate can also resolve a pairing that was ambiguous (a viewer who left no
  longer rivals one who reconnected); it merges wrongly only if the leaver's
  final batch was lost. A web
  viewer's reconnect measured 2.5–2.9 s end to start. A lane built this way
  says `inferred`.
- **A lane is a participant.** `GET /v1/broadcasts/{key}` returns one lane
  per chain. Its `segments` are the sessions in order, each with its delivery
  mode, relay pod and `endReason` (the reconnect that ended it, numbers
  reduced to N). Its series run across all of them, with a break at each
  boundary and the gap shaded. `sessions` and `chain` say how many sessions
  there were and how they were joined. A single-session lane is unchanged.
- **A reconnect loop is named.** A loop is a run of
  `rules.ReconnectLoopMinSessions` (3) or more consecutive sessions, each
  ending in the client's own reconnect within
  `rules.ReconnectLoopMaxSessionMs` (60 s), counting the session the last
  reconnect landed in. The loop ends where that last reconnect landed (the
  landing session's start), not when the landing session ended, which may be
  an hour of healthy playback later; a loop with no session after it ends
  where its last looping session ended. The stored verdict chains the live
  sessions too, so a landing session still playing counts. The lane carries it as `loop` and draws
  it as a band.
  The stored broadcast verdict gains `viewer-reconnect-loop` (scope
  broadcast), with the loop's length, span, dominant reason and, from the
  relay, the GOPs shed, keyframes dropped and pods for that viewer's looping
  sessions (the landing session's drops are its own). When the
  relay shed GOPs, the action is to change delivery (Datagrams or DVR, or a
  lower rung), because reconnecting cannot help. It is stored-only (the live
  projection holds no chain), and it reads `passed` when nobody loops.
- **The relay's side sits under the viewer.** Each viewer lane gets a
  `relay` sub-lane: what the relay dropped for that viewer per second
  (`dropped + carrierRecordsDropped`), across every pod and role it was
  served on (edges included), with the totals. A relay session's counters
  start at zero with it, so the first scrape's drops are drawn as a rate from
  the session's start (on its first pod only, and not when that start is
  under a second before the scrape: the two clocks differ).
- **The cap keeps what matters.** Over `MaxLanes`, broadcasters are always
  kept, then live participants, looping ones, the worst, and the most
  recent, all still drawn in join order. The old cut by join time hid
  exactly the end of a broadcast.

**Acceptance criteria.**

| Criterion | Verified by |
|---|---|
| Ingest carries an optional `chainId`; absent and empty mean unchained; a malformed one is a 400 | `ingest.TestIngestCarriesAnOptionalChainID`, `ingest.TestIngestRejectsEnvelopeViolations` (chainId rows) |
| The chain ID is on the meta line only, lands on the rollup row and is read back from disk; an unchained session mentions none | `sessions.TestChainIDIsStoredOnTheMetaLineAndOnTheRollup`, `sessions.TestUnchainedSessionMentionsNoChainID` |
| The live row carries it | `live.TestLiveSessionCarriesTheClientsChainID` |
| One collector stamps one chain ID across reconnects, a fresh one per collector, and a new one for a new broadcast | gawk-app `telemetry.test.ts` "chain ID" |
| Linked chains are exact and role-scoped; inferred chains need the reconnect gap, the same client and no rival, and for a viewer a reconnect that ended the earlier session; a long gap is a new participant | `readapi.TestLinkedChainIsExactAndNeverMixedWithInference`, `TestChainIDIsScopedToItsRole`, `TestInferredChainFoldsAReconnectLoopIntoOneParticipant`, `TestAmbiguousPairingsAreNotChained`, `TestALongGapIsANewParticipant`, `TestAViewerWhoLeftIsNotChainedToTheNextArrival` |
| The loop is the run of short reconnect-ended sessions plus where the last reconnect landed; one reconnect is not a loop; reasons normalize, keeping a close code | `readapi.TestLongestLoopFindsTheRunOfFutileReconnects`, `TestTwoReconnectsAreNotALoop`, `TestALoopAtTheChainsEndHasNoLanding`, `TestReconnectReasonNormalizesTheWatchdogsNumbers`, `TestReconnectReasonKeepsTheCloseCode` |
| A looping viewer is one lane: segments with end reasons and pods, the loop ending at the landing session's start, a bad verdict, and the relay sub-lane's totals; an all-healthy chain folds to ok; the sub-lane draws drops before the first scrape; a live row carries its room | `readapi.TestALinkedReconnectLoopIsOneLane`, `TestAHealthyChainFoldsToOK`, `TestALoopWithNoLandingEndsWithItsLastLoopingSession`, `TestTheRelaySubLaneDrawsDropsBeforeTheFirstScrape`, `TestTheRelaySeedIgnoresAStartJustBeforeTheFirstScrape`, `TestTheRelaySeedIsOnlyTheFirstPods`, `TestALiveRowCarriesItsRoomKey` |
| The stored broadcast verdict names the loop, with relay evidence and the change-delivery action, from an inferred chain too; its span stops where the loop landed; it passes when nobody loops | `readapi.TestTheBroadcastVerdictNamesTheReconnectLoop`, `TestTheLoopRulePassesWhenNobodyLoops`, `TestTheStoredVerdictCountsALiveLandingSession`, `rules.TestReconnectLoopAdviceFollowsTheRelaysEvidence` |
| Every new fact name is produced by the stored broadcast verdict | `readapi.TestStoredBroadcastEmitsItsShareOfTheInventory`, `rules.TestEveryRuleRequirementIsProducible` |
| Over the cap the broadcaster and the newest participants survive and lanes stay in join order; the tiers rank broadcaster, live, looping, worst, newest | `readapi.TestOverTheLaneCapTheNewestParticipantsAreKept`, `TestTheLaneCapPrefersLiveThenLoopsThenWorst` |
| The page draws one participant: session count, loop tag, header session count, relay sub-lane; lines break at session boundaries | ui `BroadcastView.test.tsx`, `lib/chains.test.ts` |
| `chainId` is an additive stored field | `storedshape` golden (`rollups.chainId`, `sessions.chainId`) |

## 4.10 Dip episodes (D16)

The detector, its facts and its two rules. Named constants throughout, shared
by both windows — a threshold that drifted between the stored verdict and the
live dashboard would put two disagreeing truths about one stream in front of an
operator (the same reason §4.8.3 gives for one rule engine).

**Primary series.** Viewer sessions are judged on `receivedFps`, broadcaster
sessions on `sentFps`. One series per role: the dip is a claim about what that
side *delivered*, and adding more series would multiply verdicts without adding
information — the counter deltas below are what localize the cause.

**Baseline.** The median of the primary series over the window. Self-relative
by design: an absolute floor would accuse a deliberate 5 fps stream forever and
would miss a 60 fps stream collapsing to 20.

**Detection.** A sample is *in a dip* when its value is at or below
`baseline × DipRatio` (0.5). Contiguous in-dip samples form one episode. Two
guards keep the detector honest:

- **`MinBaselineFps` (5).** Below this the session has no meaningful steady
  state to dip from, and every wobble would be an episode.
- **`MinEpisodeSamples` (1) with duration measured from real sample
  timestamps.** A single sample is a real episode — at a 2 s report interval it
  is up to 2 s of bad experience — but its duration is reported from `tMs`
  deltas, never assumed.

Where a sample carries `intervalMin`, the detector reads the interval's minimum
instead of its last tick, so a sub-interval dip is not invisible. Baseline and
every funnel ratio keep reading the primary field, untouched.

**Counter deltas.** Across each episode the detector records how far the
delivery counters advanced: `reorderGapResyncs`, `keyframeStreamsReceived`,
`framesDroppedIncomplete`, `framesDroppedLate`, `framesDiscardedAwaitingKey`.
Summed across episodes, these are what separate the causes — loss eating GOPs,
reassembly failing, or frames arriving too late to use.

**Rollup row** gains one additive field, `episodes`, keyed by series name so it
grows without a schema migration (D4):

```
episodes: { receivedFps: { count, totalMs, longestMs, worstValue,
                           baseline, share, deltas: {…} } }
```

**Facts** (both producers, per §4.8.3's two-sided contract):
`client.fpsDipEpisodes`, `client.fpsDipShare`, `client.fpsDipWorstFps`,
`client.fpsDipLongestMs`, `client.fpsDipResyncs`, `client.fpsDipKeyframes`.

**Two rules**, and the split matters — the first says *that* it happened, the
second says *why*:

| Rule | Fires when | Verdict |
|---|---|---|
| `intermittent-fps-dips` | ≥1 episode in the window; `bad` at ≥ `dipShareBad` (0.1) of the window or ≥ `dipCountBad` (4) episodes, else `warn` | "Intermittent frame-rate collapse — episodes a median hides" |
| `keyframe-only-delivery` | during dips, `resyncs ≥ keyframes × 0.5` with ≥2 keyframes seen | "Delta loss is eating whole GOPs — only keyframes are surviving, so the viewer sees the keyframe cadence as its framerate" |

`keyframe-only-delivery` is deliberately **not** a replacement for
`keyframe-gap-churn`: that rule still answers the session-wide question
correctly, and a stream broken *continuously* should fire it. The new rule is
the same physics measured inside the window where it is legible. Both may fire;
ranking puts the more severe first, and their evidence differs.

Which leg is the relay's call, not the viewer's (docs/75 RU0): when the
relay's ingress facts show leg-A loss (`ingressLossRatio`,
`ingressFrameLossRatio` or `ingressChunkLossRatio` over its threshold),
`keyframe-only-delivery`'s action names leg A and points at the broadcast
diagnosis instead of this viewer's network. The leg-B action, and its
relay-anchored confidence, need a clean ingress and dropped keyframes, not
merely a reported `keyframesDropped`.

Relay corroboration lifts confidence where present (`subscriberDropped`,
`keyframesDropped`) — a dip the relay also saw is anchored testimony, a dip
only the client reports stays capped at the D7 client-only ceiling.

**Live window.** `ObserveClient` folds **every** sample of a batch into a
per-session ring (`DipWindowSamples`, 60 ≈ 2 min at a 2 s interval), not just
the last. The last sample still supplies the instantaneous gauges; the ring
supplies the episode facts. Because an episode stays in the ring for its whole
duration, it survives `EscalateSamples` — which is exactly the property an
instantaneous fact lacked.

**Dashboard.** Viewer rows gain a **Dips** column: episode count in the window
and the worst fps seen, `—` when the window has no baseline yet. Rendered in
the same monochrome-plus-severity-hue discipline as the rest (§4.8.4); the
column is text, never colour-only.

**An episode must be a fall, so a run starting at the first sample is not one.**
Found by CI, not by review: the first TM10 push turned the telemetry E2E red,
because that step asserts `diagnose()` calls a clean loopback session *healthy*
and its harness explicitly settles for **pre-decode zeros** — a viewer reports
0 fps until the first frame decodes, then ramps. The detector read that ramp as
a collapse and every healthy session acquired a finding in its first seconds.

The rule that fixes it is the definition doing its job: an episode is a *fall
from* a baseline, and at index 0 nothing was observed to fall from. A starting
stream and a collapsing one look locally identical — the difference lives
entirely in what came before, and at the first sample there is no before. A
stream that is genuinely bad from its first sample is not lost: it drags the
baseline down with it, where `MinBaselineFps` and the D17 steady-state rule
take over.

Two details this pass also pinned, because both were live bugs the first
version had:

- **`WorstValue` is tracked per run, not globally.** Folded in only when a run
  is accepted, or a discarded warmup leaves its low-water mark behind on the
  result — which it did, reporting `worstFps: 0` for a session whose real dip
  was 2.
- The e2e assertion's shape is now **also a unit test**
  (`TestWarmupZerosDoNotMakeACleanSessionUnhealthy`), so this class fails in
  milliseconds rather than after a four-process browser run. It sits beside the
  pre-existing `TestWarmupRampDoesNotFakeAFunnelGap` — the same lesson, learned
  twice, which is itself the argument for pinning it.

---

## 4.11 The configured target (D17)

D16 made an *intermittent* collapse visible. This makes a **steady-state** one
visible, and the two are exact complements — neither subsumes the other.

The dip detector is self-relative: it asks whether a stream fell below **its
own** baseline. It therefore cannot, by construction, see a stream whose
baseline was wrong all along. A broadcaster that asked for 60 fps and delivered
30 for the entire session has a flat baseline, **zero episodes**, and a perfect
funnel (capture 30 → encode 30 → sent 30). Every rule in the playbook passes
it, and correctly so: nothing *degraded*. It simply never was what it was asked
to be.

Nothing could see that because **the target was never recorded**. Two separate
gaps:

- **`BroadcastStats` carried no video configuration at all** — no dimensions,
  no target framerate, no video bitrate (only `audioBitrateBps`). The R13
  settings store holds all of it and it never reached telemetry. Worse, the
  three fields that *were* reported — `autoRung`, `autoCeiling`, `autoFps` —
  are `null` in explicit mode by design, so **the more deliberately a
  broadcaster configured the stream, the less was recorded about it**.
- **The native engine reported its rung and the rollup dropped it.** `Width`,
  `Height`, `Fps` and `BitrateBps` were typed and landed in raw NDJSON, but
  appeared in neither `broadcasterConfig` nor `broadcasterSeries` — so they
  were pruned at 14 days having never reached a row, a rule or a verdict.

And `Config["resolution"]` was derived from `frameWidth`/`frameHeight`, which
only a **viewer** reports, so broadcaster rows carried no resolution and
`fleet_summary(groupBy: "resolution")` grouped every broadcaster under
`unknown`.

**Recorded from what the encoder committed to, never from what asked for it.**
The values come from `EncoderConfigured` at the one point the encoder is
configured — the same "trust the real thing, not the metadata" rule the capture
path follows, because a rung can be refused, clamped or renegotiated, and
telemetry that reported the *request* would describe a stream that never ran.
It re-runs on every encoder recreate, so an R4 auto step or an R13 live
settings change moves the target with it.

New client fields: `targetWidth`, `targetHeight`, `targetFps`,
`targetBitrateBps`, `codec`, `acceleration`. The rollup persists them as
`config.resolution` / `targetFps` / `targetBitrateKbps` (native spellings
mapped, so one query covers both producers), and `resolution` now resolves
per role — target dims for a broadcaster, decoded dims for a viewer.

**One rule, `delivered-below-target`** (facts `client.targetFps`,
`client.targetBitrateBps`), firing under `targetShortfallRatio` (0.75).

The honesty problem is what shapes it. gawk's capture is **damage-driven**, so
a motionless screen legitimately produces far fewer frames than the target —
docs/09 records this as a real-hardware finding, and R4's auto ladder
deliberately does *not* step for it. A rule that read any shortfall as a fault
would accuse every quiet stream on the fleet. So `captureFps` is the
discriminator and rides in the evidence either way:

| Capture | Verdict |
|---|---|
| below target too | "Capture is not producing the configured target rate — source-limited, which a static or low-motion screen does legitimately" |
| at target | "Delivered rate is below the configured target, and capture is keeping up — the shortfall is in the pipeline, not the source" |

Severity is **`warn`, never `bad`**: a shortfall against a target is a
discrepancy worth surfacing, not a broken stream — the rules that describe an
actually-broken one are already in the playbook. Relay `framesRelayedPerSec`
lifts confidence where present (D7).

The dashboard's broadcaster row shows the target beside the rate
(`30 / 30 →60`), because a rate means nothing without the number it is supposed
to be.

**Acceleration is the discriminator on the pipeline branch.** The encoder's
committed acceleration (`hardware` / `software` / `unknown`, from
`classifyAcceleration` — the browser's *resolved* `isConfigSupported` echo where
it gives one, the request where it does not) narrows a shortfall the capture
comparison has already placed downstream: *"delivered below target while
encoding in SOFTWARE — the encoder is the first thing to suspect"*. Read
**opportunistically, never in `Requires`** — the native engine (R14) reports its
encoder by name and no acceleration string, and requiring it would make the
whole rule dead for every native broadcaster. It is deliberately silent on a
**source-limited** shortfall: there the encoder is keeping up with everything it
is given, so naming it would point at the wrong stage.

Note what `hardware` does and does not claim. WebCodecs exposes no post-hoc
readback, so it means *the browser committed to hardware at configure time*, not
that hardware silicon was verifiably used — the same advisory caveat R13 records
for its probe matrix.

**The inventory gained a `readapi`-only tag, and the contract test gained its
teeth back.** `factsFor` copies every rollup `Config` key into the fact set, so
the D17 keys became text facts — and eleven config facts turned out to be
emitted while unlisted in `rules.ProducibleFacts`, `text.resolution` among them
since before R28's D16 work. The two-sided guard did not catch it because its
fixture **substituted a hand-written `row.Config`** for the computed one, and
mixed viewer and broadcaster keys into a single viewer row — so it asserted
against a shape production never builds, and claimed coverage of broadcaster
keys a viewer row cannot produce. It now derives `Config` from samples and
unions a maximal viewer session with a maximal broadcaster one. Nine of the
eleven are stored-session-only (the rollup *derives* `resolution` and the target
trio; the rest are config the live row does not carry), which is the case
`producible.go` had anticipated in a comment and never had: hence the third
tag. `acceleration` and `codec` are `both` — an operator wants "is this
broadcaster in software right now?" live, not only post-mortem.

`Evidence` gained a `Text` field for the same reason. Config is half of what
explains a stream and its values are words; before this the only way to cite one
was to encode it into a numeric's `Comparison`, which made the evidence
unparseable by anything but a human. Additive and `omitempty`, so stored
verdicts from older releases still load (D4).

---

## 5. Chunks and acceptance criteria

| Chunk | Scope | Acceptance criteria |
|-------|-------|---------------------|
| **TM1** | **Correlation ID**: `TypeTelemetryHello` (0x0D) + token mint/verify in `gawk-server/wire`; relay sends it on publish/subscribe (never `/internal/subscribe`); `subscriberDetails` gains `sessionId`; TS + `wirecheck` mirrors | Golden vectors byte-identical across Go/TS/`wirecheck`, incl. a strict-parse suite (wrong version/type/length, reserved flag bits set, expired token, tampered `broadcastKey`, tampered `role`); mint→verify round-trip and cross-fleet-key rejection; edge sessions provably receive none; `/statusz` gains `sessionId` additively with every existing key unchanged; no `telemetryKey` ⇒ `enabled: 0` and no behaviour change |
| **TM2** | **Client collectors**: browser viewer + broadcaster (main-thread, D13), native engine reporter, zero-PII envelope, batching/budget/beacon, R23 terms update + `termsVersion` bump | Unit tests: envelope carries obfuscated key + coarse browser/OS and **never** the raw UA or raw broadcast ID (asserted by grepping the serialized body); budget exhaustion degrades to events-only and records it; POST failure is silently dropped after N retries with **no** user-visible effect and no unbounded buffer; `enabled: 0` / no hello ⇒ zero network requests; jsdom test of the `visibilitychange` beacon path; **stats-tick timing unchanged** and no worker message added (asserted against the existing worker-protocol tests); terms page renders the new practice sentence; gawk-app gates green |
| **TM3** | **`gawk-telemetry` service**: module + image + chart (default off), ingest handler (token verify, D15 validation, size caps, two-tier rate limit — a fleet-sized global cap plus a per-verified-session bucket, no IP consulted or stored), NDJSON writer, finalize + orphan sweep, 14-day prune | **Envelope strictness**: ingest rejects bad/expired/tampered token, oversize body, wrong `v`, role mismatch, malformed JSON, and a malformed `samples`/`events` *structure* — each with its own test and **no partial write**. **Payload tolerance (D15)**: a batch whose `stats` carries an unknown field is accepted and the field survives verbatim into the NDJSON; a wrongly-typed known field (string, `null`, non-finite) is dropped, counted, and does **not** reject the batch or reach any numeric series; a synthetic "next release" stats object with 20 new fields ingests cleanly against the current build (the skew case that motivates the whole decision). **Structural bounds** rejected independently of types (samples/events per batch, fields per object, nesting depth, string length), each with a boundary test. Plus: a valid batch lands as exactly N lines in the right partition; crash mid-session leaves a `.ndjson` that the startup sweep finalizes; prune deletes only partitions older than the window (property test around the boundary); **source IP appears in no file and no log line** (asserted over the whole data dir + captured logs); `helm template` with `telemetry.enabled: false` renders nothing telemetry-related at all (a whole-render absence check; see deviation 28 for why not a golden byte-diff) |
| **TM4** | **Relay scrape + join**: headless companion Service in the relay chart, per-pod `/statusz` poll, relay records, `relayCoverage` | Fake multi-pod `/statusz` fixture (origin + edge, R17 shapes) produces one record per broadcast and per subscriber per pod; join by `sessionId` reconstructs a session's two-sided view; a session shorter than the interval yields `relayCoverage: "none"` and is never silently treated as full; a pod disappearing mid-scrape does not lose other pods' records; existing metrics Service + ServiceMonitor renders unchanged |
| **TM5** | **Rollups**: finalize-time computation, permanent row, additive-schema guarantee, `schemaAnomalies` | Scripted session → rollup row matches expected percentiles (incl. the "mean hides a freeze" case: a session with one 4 s stall must show it in p95 and in the stall fields); a rollup row from a synthetic *older* schema version still loads and queries; rollups survive a raw-partition prune (the point of the split). **Typed by construction (D15)**: every emitted numeric field is a finite number or **absent** — never a coerced guess, a `null`, or a zero standing in for "unknown" — asserted over a session whose samples are deliberately full of dropped/wrong-typed fields; that same session's `schemaAnomalies` counts match the ingest-side tally, and a session that hit its byte budget or has `seq` gaps says so on the row |
| **TM6** | **Read API + `diagnose()`**: HTTP JSON handlers, the docs/13 rule set, evidence provenance + confidence capping | Each transcribed playbook row has a test driving a synthetic session that fires it and one that does not; a client-only-evidence rule caps confidence (D7); relay/client disagreement surfaces as a finding rather than resolving silently; missing signals appear in `unavailable` instead of changing the verdict; **every default response ≤ 32 KB against a synthetic 4-hour session** (D10) |
| **TM7** | **MCP server**: the tools of §4.6 over the TM6 handlers, auth, docs | Each tool round-trips against a seeded store; the same query through HTTP and MCP returns the same data (one implementation, asserted); default bounds hold; `query_sql` is absent unless explicitly enabled; a documented end-to-end transcript: "diagnose yesterday's broadcast" from cold |
| **TM8** | **Live dashboard** (§4.8): in-memory live projection + `/live` endpoint, the three views, the shared-engine health model with hysteresis, embedded assets, separate non-public listener | **The headline criterion — an operator opening the fleet view during a staged-bad broadcast identifies the faulty stream, and which side is at fault, without clicking anything.** Plus: severity ordering puts the worst broadcast first (property test over generated fleets); a viewer whose client telemetry stops renders **stale**, and one that never reported renders **unknown** — neither ever `ok` (both asserted); the broadcaster and its viewers appear in one table with the broadcaster pinned first; live severity for a given window equals `diagnose()`'s verdict for the same window (one engine, asserted — they may not disagree); hysteresis holds (a single-sample blip does not escalate; a cleared fault persists through the dwell); relay-side and client-side freshness are labelled separately; served with no build step and **no external asset fetch** (asserted by loading with the network blocked); renders empty / live / degraded / relay-coverage-missing states; severity is never colour-only (glyph + label present in the DOM for each state); **the ended group renders below the live group and never interleaves — a live `warn` outranks an ended `bad`** — reads its verdict from the rollup index rather than recomputing, is recessed rather than hue-suppressed (an ended `bad` still shows red), and labels its claim in the past tense; the fleet view with zero live broadcasts shows recent history rather than an empty page; the read listener is absent from the public Ingress in `helm template` |
| **TM9** | *(droppable)* **Grafana dashboard** — closing R9 M8 | Dashboard JSON imports cleanly against a scraping Prometheus and every panel returns data during a test broadcast (M8's original criterion, unchanged); if the rollup-datasource question (§8) resolves negative, Prometheus-only panels ship and the finding is written back here |

| **TM10** | **Dip episodes** (D16, §4.10): client `intervalMin`, rollup episode detection + counter deltas, `intermittent-fps-dips` + `keyframe-only-delivery` rules, live rolling window folding every sample, envelope-preserving `get_session` downsampling, dashboard Dips column | **The headline criterion — a synthetic session at a healthy steady rate with periodic collapses to the keyframe cadence produces a non-healthy verdict naming the dips, where the same session before this chunk produced `healthy`** (asserted as a pair, so the test proves the gap was real). Plus: session medians and every funnel ratio are **unchanged** by the presence of dips (asserted against the pre-change values — finding 1's false positive must not return); a genuinely steady session produces zero episodes and stays `healthy`; a deliberately slow stream below `MinBaselineFps` produces no episodes at any rate; episode duration comes from real sample timestamps, and a single-sample episode is counted with its real interval; counter deltas are attributed to the episode that contains them; `keyframe-only-delivery` fires on a keyframe-cadence dip and does **not** fire on a dip with no resync activity; the live projection folds every sample of a batch (asserted by a batch whose dip is not in its last sample) and an episode survives `EscalateSamples` where an instantaneous fact did not; `get_session`'s default downsampling never drops a dip (a synthetic session with one short dip shows it at default `points`, asserted against decimation); both producers emit the new facts, so `rules.ProducibleFacts` stays two-sided; the 32 KB default-response ceiling still holds |

| **TM11** | **The configured target** (D17, §4.11): `BroadcastStats` target fields from `EncoderConfigured`, rollup config for both producer spellings, role-correct `resolution`, `delivered-below-target` rule, dashboard target column | **The headline criterion — a broadcaster session that asked for 60 fps and delivered a flawless 30 for its whole duration produces a non-healthy verdict naming the shortfall**, where no dip rule fires on it (asserted together: the two mechanisms are complements and neither may claim the other's case). Plus: a session meeting its target at any rate is not accused; a source-limited shortfall (capture below target too) is worded as source-limited, is **never `bad`**, and carries `captureFps` in its evidence so the claim is checkable; the target is recorded from `EncoderConfigured` and not from the settings store (so a refused or clamped rung reports what actually ran); `config.resolution` resolves from target dims for a broadcaster and decoded dims for a viewer, with the native `Width`/`Height`/`Fps`/`BitrateBps` spellings mapped to the same keys; both producers emit the new facts so `rules.ProducibleFacts` stays two-sided; the 32 KB ceiling still holds |

Chunk prefix **TM** (two letters; A–Z claimed). Dependency spine:
TM1 → TM2/TM3 → TM4 → TM5 → TM6 → TM7/TM8 → TM9. Two chunks carry the
item's value and neither is droppable: **TM6** (`diagnose()`) is what makes it
work for the machine, **TM8** (the live dashboard) is what makes it work for a
human at 21:00 during a live stream. **TM9 is the droppable one** — trends can
wait, a stuttering broadcast cannot.

Every chunk follows [CODE-REVIEW.md](../CODE-REVIEW.md) — tests with the
change, bug fixes test-first.

---

## 6. Verification plan

Automated criteria are per-chunk above. Manual verify (the usual posture):

1. **End-to-end, single pod**: broadcast + 2 viewers with telemetry enabled;
   sessions appear under `sessions/`, rollups on close, `diagnose()` returns a
   plausible verdict for a *healthy* session (the boring case must not invent
   problems).
2. **Attribution drill, re-run against `diagnose()`**: stage the cheap
   playbook rows exactly as R9's verification did — throttle one viewer, set a
   low `-max-bandwidth`, force SW decode, briefly kill the broadcaster's
   uplink — and assert `diagnose()` reaches the same verdict the playbook's
   human procedure does. **This is the item's headline criterion.** Findings
   written back here.
3. **Cluster mode** (2 pods): per-pod scrape covers both, an origin/edge split
   session joins correctly, no double-counted subscribers.
4. **The AI loop, measured**: from a cold session, ask Claude to diagnose a
   staged-bad broadcast using only MCP. Criterion — **a correct verdict inside
   ~3 tool calls and well under the context a pasted blob costs today**. If it
   takes a raw dump to get there, TM6 is not done.
5. **The human loop, measured**: with a broadcast running and one viewer
   deliberately degraded (devtools throttle), open the dashboard cold on a
   phone or a second machine. Criterion — **the bad stream is identifiable,
   and attributable to the right side, from the fleet view alone, within
   seconds and without clicking**. Then repeat with the *broadcaster* degraded
   instead, and confirm the highlight moves to the broadcaster row rather than
   smearing across every viewer. If the operator has to drill in to find out
   something is wrong, TM8 is not done.
6. **Dashboard honesty**: kill one viewer's telemetry (block the ingest path
   in devtools) while it keeps watching happily, and confirm it reads
   **stale/unknown** rather than `ok` or `bad`; stop a broadcaster and confirm
   `away` is presented as a lifecycle state, not a fault.
7. **Privacy audit**: after a mixed session, grep the entire data directory
   and service logs for the raw broadcast ID, any full UA string, and any
   source IP. Zero hits, or the chunk is not done.
8. **Disabled-by-default**: an install with telemetry off shows no new
   requests from any client, no new Service, and no behaviour delta.

---

## 7. Non-goals

- **No media recording**, and nothing that makes R23's "no persistent media
  recording" statement untrue.
- **No PII**: no IP storage, no full UA strings, no cross-broadcast viewer
  identity, no fingerprinting (D8).
- **Not a Prometheus replacement.** Fleet health, live graphs and alert-shaped
  questions stay Prometheus's; R28 is per-session forensics beside it.
- **No OpenTelemetry / distributed tracing** — docs/13's stance stands.
- **No alerting or paging rules** for a hobby stream.
- **No hosted SaaS export.** Viewer telemetry stays in the homelab.
- **No sampling or opt-in gating** — always-on was the owner's decision, and
  opt-in reliably lacks data from the one viewer having the problem.
  *Revised for calls only by R93 (2026-12-07, [docs/97](97-call-telemetry.md)):
  a room with cameras reports only while a box, ticked by default, stays ticked; streams
  keep this rule.*
- **No new measurements.** If a chunk needs a counter that does not exist, it
  belongs to the milestone that owns that subsystem.

---

## 8. Risks and open questions

- **Context blowup** — the failure this item exists to prevent, reachable by
  building it carelessly. Mitigated structurally by D10 and asserted in TM6/
  TM7, because a habit is not a mitigation.
- **A new public write surface** on a deployment that today exposes only UDP
  4433 and static files. Mitigated by the stateless token (D2), body caps,
  non-persisting rate limits, and the fact that the worst case is junk in a
  prunable partition.
- **Verdicts that are confidently wrong.** The playbook was written for a
  human applying judgement; as code it will be believed. Mitigated by ranked
  candidates + evidence + provenance-capped confidence (D6/D7) — and it stays
  a risk.
- **Scrape-interval blindness** (D5): sub-5 s sessions have no relay side. A
  push path is the fix if it ever matters; it is deliberately not v1.
- **Storage growth** if the budget or prune is wrong. The arithmetic in §4.3
  is comfortable; a 60-viewer stress test is not, and the per-session budget
  is what bounds it.
- **Open: Grafana over rollups.** Prometheus panels (M8's original scope) are
  settled; rollup-driven panels would need a JSON/Infinity datasource against
  the read API. Deliberately unresolved until TM9 has the data to justify it.
  **TM9 was dropped from the R28 implementation (owner scope decision,
  2026-07-26)**, so R9 M8 stays open — trends can wait, and the built-in
  dashboard (TM8) covers the live question TM9 never would have.
- **The dashboard's health model is the same rules as `diagnose()` (§4.8.3),
  so a bad rule is now wrong in two places at once** — on a live page a human
  trusts at a glance, as well as in a verdict. That is the correct trade (two
  disagreeing truths would be worse), but it raises the cost of a sloppy rule,
  and it is why TM8's criteria assert the two agree rather than assuming it.
- ~~Open: what the fleet view shows when nothing is live.~~ **Resolved
  (owner, 2026-07-26): show recent ended broadcasts, distinguished by status
  and colour.** The live/history line the concern was about is kept by
  *grouping* rather than omission — a separate recency-sorted group below the
  live one, recessed in contrast, labelled in the past tense, and never
  interleaved, so a live `warn` always outranks an ended `bad` (§4.8.1,
  §4.8.4). Colour keeps carrying severity in hue; lifecycle rides contrast,
  which is what lets both be visible at once without competing.
- **Open: token lifetime vs very long broadcasts.** 24 h covers every
  plausible session; a broadcast outliving it would need a re-issued hello. A
  periodic re-hello is the obvious fix and is deferred until it is real.
- ~~**Open: what `diagnose()` should do with a session that is simply
  healthy.**~~ **Resolved (owner, 2026-07-26): a positive verdict with its
  basis.** The report carries `healthy: true`, the `passed` rule ids, the
  `unavailable` ones with the signal each was missing, and any caveats — so "no
  issues found" is distinguishable from "the analysis never ran", which is the
  same honesty rule TM8 applies to unknown/stale. `Severity()` returns
  `unknown` rather than `ok` when nothing could be evaluated at all.

---

## 9. Rejected alternatives

| Option | Why not |
|--------|---------|
| **Aggregates into the existing Prometheus** | Prometheus structurally cannot hold per-session detail — per-session labels are cardinality suicide (R9 D3 already says so). It answers "p95 viewer stall time", never "what happened to *that* viewer", which is half the ask |
| **Live-only ring in the relay, exposed via `/statusz`** | Smallest possible change and perfect correlation, but nothing survives the session — and telemetry riding the WebTransport session dies exactly when the transport is the problem (D1) |
| **ClickHouse / Grafana Faro + LGTM** | Wildly out of proportion at 5 broadcasts and 50 viewers; a real operational burden; docs/13 already rejected OTel for this system. Faro's SDK is web-vitals-shaped, so all the interesting instrumentation would still be written by hand |
| **Hosted SaaS (Grafana Cloud / Axiom / Honeycomb)** | Viewer telemetry leaves the homelab to a third party — against the self-hosted premise and a real question for third-party viewers. The client collector would still have to be built |
| **Embedding the store in the relay** | R17 made relay pods homogeneous, stateless and rollout-disposable. Giving one a database undoes that, and puts a storage failure domain inside the media hot path |
| **Relay pushes telemetry instead of being scraped** | Adds an outbound dependency and a queue to the process that carries every broadcast's hot path (D5). Revisit only if sub-scrape-interval sessions become diagnostically important |
| **SQLite instead of files** | Considered and offered; the owner chose files-first. NDJSON is directly readable by the primary consumer, needs no migrations, and makes retention a directory delete. SQLite's advantages (indexes, live dashboard queries) are not load-bearing at this volume |
