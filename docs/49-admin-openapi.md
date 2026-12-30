# R48 — OpenAPI contract for the `gawk-admin` API (docs/49)

**Status**: designed 2026-09-15; **shipped 2026-09-16** (OA1–OA4);
**revised 2026-09-21** (OA5: the API page's Console). Chunks
**OA1–OA5** (`OA` = OpenAPI; two-letter prefix per the R21+ convention). `gawk-admin` only —
its Go module, its SPA, its chart values and the self-hosting guide. Nothing
here touches the relay, the wire format or any other module. **R49**
([docs/50](50-rooms-read-api.md)) is the first milestone that adds routes
under this contract and is written to depend on the drift check this one
ships. **Webhooks are not described here** (D7, revised 2026-09-16): the
event contract for both webhooks and the R50 bus is R51
([docs/52](52-event-contract.md)), and this document links to it.

## 1. Purpose

`gawk-admin` has served a JSON API under `/api/v1` since R39 (docs/42 §4.7),
and R42 added the rooms routes to it. It is a real API: bearer-JWT
authenticated, a fixed error envelope whose `code` values the SPA branches
on, cursor pagination, three-outcome mutations. But its only consumer is the
SPA that ships in the same binary, and its only description is the route
table in docs/42 §4.7 — which §11.1 already records as having drifted from
what shipped (the `202` grade, the composite cursor, the rooms routes came
later). There is no machine-readable contract, no served description, and
nothing that fails when a handler's JSON changes shape.

The owner's question that prompted this (2026-09-15): *does gawk-admin or
the relay expose HTTP APIs external software could use?* The answer today
is "yes, if you read the Go". The next milestone's consumer is a Mumble bot
in a separate repository (R49); the deliverable that makes that possible
without reading the Go is a published, served, drift-checked OpenAPI
document. The contract, not a client, is what gawk ships (owner decision).

What already exists, so the reader does not go looking:

- **The routes**: `gawk-admin/internal/api/api.go:219-246`, registered
  one by one on a `net/http` mux behind `protect()` (Authn + RequireRole).
  Plain handlers; no framework, no annotations, no reflection.
- **The error envelope**: `{"error":{"code","message"}}` with the `Code*`
  constants at `api.go:60-71` and the room codes in `rooms.go:42-50`. The
  package comment calls the codes *contract, not log text*.
- **Response types**: hand-written structs per handler (`roomJSON`,
  `relayJSON`, the ban shapes in `store`), most with doc comments that say
  which fields are portal-only and why.
- **Webhook payloads**: `internal/notify/payload.go` — one `Payload`
  struct, `gawk.moderation-event.v1`, signed with `Sign()`; the signature
  construction is already documented for receivers in docs/self-hosting
  §9.5.
- **A test that walks every route**:
  `TestRoutesAreBehindTheInjectedRoleCheck` (`api_test.go:142`) proves
  each registered route is behind the role check. It is the shape the
  drift check copies: enumerate the mux, assert a property of every entry.
- **Serving conventions**: `/auth/config` is the one unauthenticated JSON
  route, pinned to `{issuer, clientId, audience}`; the SPA is embedded and
  its no-external-assets test (`internal/portal`) enforces the CSP as a
  build property.
- **CI**: the `admin`, `admin-ui`, `licenses` and `notices` jobs in
  `.github/workflows/ci.yml`; `admin-ui` already runs `npm run lint`.

## 2. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **The contract is a hand-written OpenAPI 3.1 document, `gawk-admin/openapi.yaml`, reviewed like code.** No generator, no annotations, no new Go dependency. | The API is ~25 operations on plain `net/http` handlers with hand-shaped JSON. A generator (swaggo, kin-openapi, oapi-codegen) would need every handler annotated or every type re-declared in its dialect, add a dependency to a security-sensitive module, and still not describe the three-outcome mutation grades or the "secrets never appear" rules — those are prose. A hand-written file can say them. Drift is the risk of hand-writing, and D3 is the answer. |
| D2 | **The document is embedded and served by `gawk-admin` at `GET /api/v1/openapi.json`, unauthenticated, with `servers[0].url` rewritten to the deployment's `-external-url` at serve time.** YAML is the source; the served form is JSON (converted once at start-up with `sigs.k8s.io/yaml`, already in the module graph via client-go). `Cache-Control: public, max-age=300`, an `ETag` of the bytes. | A bot author's first command is `curl https://admin…/api/v1/openapi.json`; generator tooling fetches a URL. Nothing in the document is deployment-specific except the base URL, and nothing in it is secret: the repository is public, so the route surface already is. Unauthenticated matches `/auth/config`, the other bootstrap route, and lets the D5 page load the document before login. The security headers wrap it like everything else (`auth.SecurityHeaders` is mux-level). |
| D3 | **A Go test is the drift gate, both directions.** `Routes()` builds from a declared table (`method`, `pattern`, `roles`, `requires`, handler) instead of inline `mux.Handle` calls, where `requires` names the feature that must be on for the entry to be registered (`rooms` for the R42/R49 routes, `flagger` for R40's reserved route, empty for the rest — today's `a.opts.Rooms != nil` guard at `api.go:240`, moved into data). **The test walks the table, never a constructed mux**, so it is independent of which features the test process enables; it loads `openapi.yaml` and asserts: (a) every table entry has a matching `paths.<pattern>.<method>`, with `{id}` placeholders equal; (b) every operation in the document has a table entry — no documented-but-missing route — and an operation whose entry has a `requires` carries the matching `x-gawk-requires`, so a consumer can tell which routes a given deployment serves; (c) every `Code*` constant appears in the error schema's `code` enum and vice versa; (d) the `type` enum of `GET /api/v1/events` — its filter parameter and the response's `type` field — equals `store.AllEventTypes()` and vice versa; which of those may reach a webhook is not this document's question: `store.WebhookEventTypes()`, the subset the dispatcher forwards and the R49 `events` filter validates against, is held equal to the AsyncAPI `webhook` channel by docs/52 D7 (revised 2026-09-16; the first draft checked a webhook schema here); (e) each operation's `x-gawk-roles` matches the table's roles; (f) every response example in the document decodes into the handler's Go response type with `DisallowUnknownFields`, and every request example into its request type. | The R2 lesson in API form: a contract nobody is forced to update is a contract that lies. (f) is the cheap, dependency-free half of schema validation: an example that names a field the struct lost fails, and a struct that gains a field the example lacks is caught by a second pass that marshals a fully-populated fixture and asserts every key appears in the schema's `properties`. Full JSON-Schema validation would need `kin-openapi`; it is listed in §2 Rejected with the reason. |
| D4 | **The document is also linted as OpenAPI in CI**, by `@redocly/cli lint` run from the `admin-ui` job (a pinned devDependency in `ui/package.json`, so the lockfile fixes the version). Ruleset: `recommended`, plus `operation-operationId` and `no-unused-components` as errors. | D3 checks the document against the code; this checks the document against the standard. A malformed `$ref` or a missing `operationId` would otherwise surface only when someone feeds the file to a generator. The UI job already has node and runs lint; no new job, no new runner image. **The job's path filter must be widened** (`ci.yml:191` matches `gawk-admin/(ui|internal/portal)/` only), or a PR that changes only `openapi.yaml` never runs the step that lints it — found by docs/52 D3, fixed in EC1 or OA2, whichever lands first. |
| D5 | **The SPA gets an "API" view at `#/api`, behind the normal login, rendering the served document with an embedded **Redoc**, lazily loaded.** *(Revised 2026-09-17; the first cut used `swagger-ui-dist` for its "Try it out" button.)* The bundle is a separate Vite chunk imported on first navigation, so the moderation views' load cost is unchanged. **No credential reaches it**: Redoc renders and does not execute, so there is no token to inject and no same-origin guard to get right. **Revised again 2026-09-21 (OA5): the page gains an in-house "Console" drawer** (`ui/src/views/ApiConsole.tsx`, `apiConsole.ts`) that sends one documented operation as the signed-in operator and shows the response. It is built from the served document — an operation picker grouped by tag, a field per path/query parameter (a `<select>` for enums), the documented request example pre-filled as an editable JSON body — and it sends through `AuthSession.authorizedFetch` with a **relative `api/v1/…` path** the module builds; there is no URL field. Anything but `GET` asks once before sending. "Copy as curl" writes the §9.8 shape with a `$TOKEN` placeholder, never the token. The drawer opens on the operation the Redoc hash names, follows sidebar clicks through Redoc's exported `history` service, and links back to the docs. Redoc itself is unchanged and still token-free. **Revised again 2026-11-01 (OA6): Redoc 3.** Redoc 3 is a react-router application that themes through CSS custom properties; three things follow. (a) **It runs inside a `HashRouter` of the view's own, with `basename="/api"`** (Redoc's own `basePath` is `/`; *fixed 2026-12-21*: it was `basePath="/api"` on a root router, and Redoc rewrites any location it is handed that is not one of its routes, so the portal's `#/broadcasts` nav link became the `broadcasts` tag at `#/api/broadcasts` — under a basename the router renders nothing outside `#/api`, and Redoc never sees a portal route), so every page of the reference is a route under `#/api/…` (`/api/<tag>/<operationid>`, slugged lower case) that the portal router already resolves to this view; left without a router Redoc mounts a `BrowserRouter` and rewrites `location.pathname`, which the hash-routed portal cannot have (docs/42 §4.9). Redoc 2's `#tag/…/operation/…` links are still resolved and rewritten to the route they mean. (b) **The Console renders inside the same router**: it follows a sidebar click as a router navigation (`useLocation`, keyed on the whole location so a click on the route the router already holds still counts; never while a request is in flight), takes the reference to an operation picked in its own picker the same way (a navigation Redoc scrolls to and Back undoes; opening the drawer moves nothing), opens on the address bar (Redoc's scroll spy rewrites it without the router), and links back with a router `Link`; `history` is gone from Redoc's exports. (c) **The theme moved from options to CSS**: `ApiView.css` points Redoc's base tokens at the portal's variables on `<html>`, scoped with `:has(.gawk-redoc)`, and Redoc's own light/dark (from `prefers-color-scheme`, as the portal's) does the rest; Redoc's colour-mode switch is hidden. Options are now `disableTelemetry: true` (Redoc 3 reports usage to Redocly by default), `hideDownloadButtons: false`, `showExtensions: true`. **Search is on**: Redoc 3 indexes in the page when it cannot start a worker, so the CSP no longer costs it; `vite.config.ts` removes the worker probe, the CDN logos and icon sets, the telemetry collector URL and an inline `data:` icon font at build time, so the page draws no CSP violation at all. | The page is read far more often than it is used as a REPL, and it has to read well — owner decision 2026-09-17, overriding the first cut's reasoning that executing a call mattered more than the layout. `curl` with a client-credentials token (self-hosting §9.8) is what replaced "Try it out", and it is what a bot author ends up writing anyway. The swap also removed the one reason a third-party bundle in the security-critical SPA was ever handed an access token. Embedded, never a CDN: the portal's CSP is `default-src 'self'` and the no-external-assets test enforces it (docs/42 §4.8). The view is behind login because it is a page of the admin portal, not because the document is secret (D2). **OA5's rationale** (owner question 2026-09-21: *can the API page try calls with the current user's token?*): the part of "Try it out" worth having is sending a call with the token already in hand; the part that cost was a third-party bundle holding it. An in-house drawer keeps the first and drops the second: the token stays where `client.ts` keeps it, the path cannot leave the origin because the module never builds an absolute one (`apiConsole.test.ts` pins this), the CSP is untouched, and the readability decision stands because the drawer is a tool picked up beside the reference, closed on every visit, not a mode of the page. Swagger UI beside Redoc — two large bundles and the token problem back — is the option not taken (§2). **OA6's rationale**: staying on Redoc 2 was the alternative (a Renovate cap), declined 2026-11-01 in favour of migrating. Hash routes under `#/api` rather than a `MemoryRouter`, because a memory router would lose what the hash gives every other view — reload, Back, a shareable link to one operation. CSS rather than a JS palette because that is the only theming API Redoc 3 has, and it drops R48's palette-reading code; the remount on an OS scheme change stays, because Redoc 3 picks light or dark once, when it mounts. |
| D6 | **Roles are declared per operation with `x-gawk-roles: [operator]`** (R49 adds `rooms-reader` to its routes), and the single security scheme is `bearerAuth` (`http`, `bearer`, `bearerFormat: JWT`). The `info.description` states the authentication model in three sentences: OIDC-issued JWT, roles in the token, no cookies. | OpenAPI has no vocabulary for "which role"; an extension key is the honest way to say it, and D3 (e) keeps it true. A generated client sees one bearer scheme, which is exactly the shape a client-credentials bot implements. |
| D7 | **Outbound webhooks are not described in the OpenAPI document.** *(Revised 2026-09-16; the first draft put them under OpenAPI 3.1's top-level `webhooks` with the `X-Gawk-*` headers and the `Sign()` construction.)* They are one channel of the event contract in [docs/52](52-event-contract.md): a CloudEvents body, Standard Webhooks headers, one JSON Schema per event type and an AsyncAPI 3.0 catalogue served at `/api/v1/asyncapi.json`. This document's `info.description` links to that URL, and 3.1 is kept for its JSON Schema 2020-12 alignment, not for `webhooks`. *(Landed 2026-09-17, R51 EC3: `GET /api/v1/asyncapi.json` and `GET /api/v1/schemas/events/{name}` are two more unauthenticated entries in the route table, served by `internal/openapi` beside this document.)* | The R50 bus made the webhook body one projection of an event that also travels on NATS; OpenAPI can describe an HTTP delivery but has no vocabulary for a subject or a stream, so describing webhooks here would have split one event across two documents in two formats. One catalogue, in the format built for event channels, with the drift tests of docs/52 D7 holding it to the code. |
| D8 | **`info.version` is the `gawk-admin` release version**, maintained by release-please's `extra-files` with `type: generic` — a `# x-release-please-version` marker comment on the `version:` line, exactly the updater every existing `extra-files` entry in `release-please-config.json` already uses (the charts' `Chart.yaml`, the broadcasters' `version.go`, the Windows `Cargo.toml`). The served document carries the same value; `x-gawk-build` carries the ldflags build string. | A consumer reading the repository file and one fetching it from a deployment must agree on which version they are looking at. The `generic` updater is proven in this repository on YAML, Go and TOML files, so no fallback is designed; the `yaml`/`jsonpath` updater was the first draft and was dropped because it would have been the one unverified piece of release automation in the chunk. |
| D9 | **What the document promises, in its own words.** `info.description` states: `/api/v1` is additive within v1 — fields and operations are added, never removed or retyped; a removal is a `/api/v2`; the error `code` enum and the event `type` enum only grow; examples carry fictional identifiers. Every response that can carry a raw broadcast ID, a room code or an IP is marked `x-gawk-sensitive: true` with a one-line reason, (webhook bodies carry their own marks in the docs/52 catalogue). | The consumer needs to know what may change under them. Additive-only is what §4.10's `enforcement` and `roomKey` fields already practised without saying so; saying so makes it a rule D3 can hold the next change to. The sensitivity marks make the D8 relaxation visible where the consumer reads, not only where the maintainer does. |

### Rejected

- **Generating the document from Go** (swaggo comment annotations,
  kin-openapi reflection, oapi-codegen server stubs) — D1: annotations on
  every handler, a dependency in the auth-bearing module, and the parts
  that matter most (mutation grades, secrecy rules) are prose either way.
- **Full JSON-Schema validation of every handler's output in tests** via
  `kin-openapi` — a dependency with its own CVE history for a check that
  D3 (f)'s example round-trip plus the fixture-key pass gets most of the
  way to. Revisit if a shape drift slips past those.
- **Serving the document only behind OIDC** — the route surface is public
  in the repository; hiding the served copy would only cost the bot author
  and the D5 page's first load (D2).
- **A generated client package shipped by gawk** — owner decision
  2026-09-15: the contract is the deliverable; the bot's repository
  generates or hand-writes its client.
- **Documenting the relay's `/internal/admin/*` routes in the same
  document** — their contract is the `adminapi` Go package (docs/42 §4.5),
  they are ClusterIP-only, and their one consumer compiles the types. A
  second description would be the mirror CLAUDE.md forbids.
- **Documenting `gawk-telemetry`'s ingest** — a different module with its
  own posture (docs/33); not this milestone.
- **Swagger UI** for the SPA page — it can execute a request, which Redoc
  cannot, and that is why it was chosen first. Reversed 2026-09-17 on how the
  page reads (D5). Its npm footprint was the smaller of the two by a wide
  margin (two redistributed packages against Redoc's hundred-odd), which is
  the one thing that got worse.
- **Bringing Swagger UI back beside Redoc for a "Try it" tab** (considered
  2026-09-21 when the owner asked for in-browser calls) — two ~1 MB bundles
  on one page, and the operator's access token handed to a third-party
  bundle again, with the same-origin guard that implies. The in-house
  Console (D5, OA5) is the answer: a few hundred lines that send through
  the session like every view does.
- **Injecting a "Try it" button into Redoc's operation panels** — Redoc's
  DOM is generated and its class names are styled-components hashes that
  change on every upgrade (`ApiView.css` already avoids them). The drawer
  links to and from Redoc through the hash it writes instead.

## 3. Where it plugs in

| Piece | Where it is today | What OA changes |
|---|---|---|
| Route registration | `internal/api/api.go:213-262` inline `mux.Handle` calls; the rooms block behind `a.opts.Rooms != nil` (`api.go:240`) | A `routeTable` slice `{method, pattern, roles, requires, handler}`; `Routes()` ranges over it and skips entries whose `requires` feature is off. Behaviour identical; the table is what D3 enumerates, and D3 walks the table rather than the mux so a rooms-off test still checks the rooms routes. `TestRoutesAreBehindTheInjectedRoleCheck` walks the same table. |
| Error codes | `api.go:60-71`, `rooms.go:42-50` | Unchanged; D3 (c) reads them via a small `allErrorCodes()` helper. |
| Event types | `internal/store/store.go:126-138`; no helper enumerates them today | **Two new helpers**: `store.AllEventTypes()` (every row type; the enum of the `type` filter on `GET /events`) and `store.WebhookEventTypes()`, the webhook-eligible subset (equal to `AllEventTypes()` until R49 D8 adds stored-but-not-forwarded activity types). D3 (d) reads the first; the dispatcher's filter (R49) and the docs/52 D7 catalogue test hold the second to the AsyncAPI `webhook` channel. |
| The document | — | **New** `gawk-admin/openapi.yaml` (3.1): every route in §4.7 of docs/42 as shipped (§11.1 deviations included), the rooms routes, the schemas, examples, `x-gawk-roles`, `x-gawk-sensitive`; no `webhooks` section (D7) — a link to `/api/v1/asyncapi.json` in `info.description`. |
| Serving | `cmd/gawk-admin/main.go:205-224` mux; `internal/portal` embed pattern | **New** `internal/openapi` package: `//go:embed openapi.yaml`, YAML→JSON once, `servers` rewrite, `Handler()`; registered as a table entry `GET /api/v1/openapi.json` **inside `Routes()`** (the `/api/v1/` prefix is mounted on the outer mux via `a.Routes()` at `main.go:207`, so that is where any `/api/v1/*` route lives) with empty `roles`, which `Routes()` translates to **no `protect()` wrapper** — the one such entry, and the drift test's (e) documents it as `x-gawk-roles: []`. Registration order is irrelevant: the Go 1.22+ `ServeMux` picks the most specific pattern, so the exact route wins over the `/api/v1/` catch-all wherever it is added. |
| SPA | `ui/src/router/router.ts:42` `VIEWS`; `ui/src/views/*` | `api` added to `VIEWS`; **new** `views/ApiView.tsx`, lazily imported by `App.tsx`, rendering `<RedocStandalone>`; `views/apiDocs.ts` holds the options and the relative document URL; nav link. No token holder is involved. **OA5 (2026-09-21)**: `views/ApiConsole.tsx` + `ApiConsole.module.css` (the drawer) and `views/apiConsole.ts` (the pure model: operations from the document, relative request paths, the curl line, the Redoc hash) join the same lazy chunk; `ApiView.tsx` gains the "Console" toggle and the `withConsole` wrapper class that narrows Redoc while the drawer is open. The drawer sends through `useSession().authorizedFetch` — the token holder the views already use. **OA6 (2026-11-01)**: `ApiView.tsx` wraps the page in a `HashRouter` (`react-router`, now a direct dependency, as is `styled-components`; `yaml` is gone) and drops the `withConsole` narrowing in favour of overlaying the samples column; `apiDocs.ts` loses the JS theme and gains the docs-route helpers; `ApiView.css` is rewritten for Redoc 3's tokens. |
| CI | `admin-ui` job (`ci.yml:1029`) | One step: `npx redocly lint openapi.yaml` from `gawk-admin/ui` with `../openapi.yaml`. `licenses`/`notices`: Redoc's tree (§5). |
| Release automation | `release-please-config.json` `extra-files`, all `type: generic` | One more `generic` entry for `gawk-admin/openapi.yaml`, with the `# x-release-please-version` marker on its `info.version` line (D8). |
| Docs | docs/self-hosting §9; `gawk-admin/README.md` | §9.8 "Using the API from your own software": where the document is, the bearer model, a Keycloak client-credentials recipe for a service identity, the additive-only promise. README: one paragraph and the `#/api` page. |

## 4. Chunks and acceptance criteria

| Chunk | Scope | Verified by |
|---|---|---|
| **OA1** | The route table refactor; `openapi.yaml` covering every shipped route, error code and event type; the two `EventTypes` helpers; the D3 drift test | `go test ./internal/api/...` green with the new `TestOpenAPIMatchesRoutes` covering (a)–(f); deliberately deleting one route from the document, or renaming one `Code*` constant, or adding a field to `roomJSON` without touching the document, each fails the test (asserted once by hand in the PR description, and kept as three `t.Run` negative cases against an in-memory mutated copy). `TestRoutesAreBehindTheInjectedRoleCheck` still passes over the table, and both tests pass with `Rooms == nil` in the test options (the table, not the mux, is what they walk). Every example in the document decodes into its Go type with unknown fields disallowed. |
| **OA2** | `internal/openapi`: embed, YAML→JSON, `servers` rewrite, ETag; the `GET /api/v1/openapi.json` route; release-please `extra-files`; `redocly lint` in CI (D2, D4, D8) | Handler test: unauthenticated `GET` → 200 `application/json`, `servers[0].url` equals `-external-url`, `info.version` equals the embedded file's, security headers present, no `Set-Cookie`; a request with a bad bearer is still 200 (unauthenticated by design); `If-None-Match` → 304. CI: the lint step runs in `admin-ui` and a document with a dangling `$ref` fails it (checked once in a draft commit). The next release PR after merge bumps `info.version` via the `generic` marker (the same mechanism that bumps the charts' `Chart.yaml`), checked once when that PR opens. |
| **OA3** | The SPA `#/api` view with embedded Redoc, lazy chunk (D5) | `ApiView.test.tsx`: the view mounts, hands Redoc the relative document URL, and is handed **no** token — the session is never asked for one; `apiDocs.test.ts` pins the relative URL's sub-path resolution; `router.test.ts` covers `#/api`; the `internal/portal` no-external-assets test passes over the built bundle (no CDN); `npm run build` emits Redoc as a separate chunk not referenced by the entry chunk; `licenses`/`notices` green. Manual on the docs/41 dev stack: log in, open API, read `GET /api/v1/me`. |
| **OA4** | Docs: self-hosting §9.8 (bearer model, service identity recipe, additive-only promise), `gawk-admin/README.md`, `docs/README.md` index row, this document's status, the ROADMAP row and entry | Review. The recipe is executed once against the dev stack's fake IdP (`cmd/gawk-fakeidp`'s `/mint`, or Keycloak if the reference deployment is used) and the resulting token calls `GET /api/v1/me` successfully. |
| **OA6** (2026-11-01) | **Redoc 3** (D5 revised): the `HashRouter` and `/api` base, the Console's router wiring, the CSS theme, the build-time CSP rewrites, the dependency changes | `ApiView.test.tsx`: Redoc is mounted **inside a router** (`useInRouterContext()` true) under the router's basename `/api` (Redoc's `basePath` `/`), a Redoc 2 link is rewritten before Redoc reads the location, and (2026-12-21) a portal nav link to `#/broadcasts` leaves the page instead of being rewritten by a stand-in that canonicalises locations as Redoc 3 does. `ApiConsole.test.tsx` (in a `HashRouter`): opens on the docs route in the address bar — including one the scroll spy rewrote after the router read it; follows a router navigation, including one to the pathname the router already holds; does **not** follow a silent `replaceState`, nor anything while a request is in flight; picking an operation navigates the router to its docs route; keeps what was typed when the docs land on the operation already open; its docs link is `#/api/<tag>/<id>`. `apiConsole.test.ts`: `operationFromDocsLocation` reads the router path and the raw hash with a field anchor, refuses a tag, a section or the right ID under the wrong tag, and round-trips `docsRouteForOperation` for every fixture operation. `apiDocs.test.ts`: telemetry off, download on, extensions on, no credential, the base resolves through `parseHash` to the API page, Redoc 2 fragments map to their routes. `router.test.ts`: `#/api/…` routes (with a second `#`) and Redoc 2 fragments resolve to `api`. `internal/portal` no-external-assets also forbids `otel.cloud.redocly.com` and `cdn.redocly.com`, and `vite build` fails if any of its Redoc rewrites stops matching, or if a search worker probe or an inline `data:` font survives in any emitted chunk or stylesheet. **Browser pass** (headless Chromium, production build served with the portal's exact CSP): every one of the served document's 39 operations has a Redoc link equal to `docsRouteForOperation`'s; no CSP violation and no off-origin request on load or during a search; search returns results; composited text contrast ≥ 4.5:1 (UI glyphs ≥ 3:1) on seven reference pages in both schemes; the sidebar's search box, the mobile menu and the Console toggle sit below the portal header's live height (`--gawk-header-h`, measured by `ApiView`) at 1400, 900, 700 and 390 px, where the header is 52, 70, 105 and 126 px tall; the Console follows a sidebar click, picking an operation in it or following its docs link scrolls Redoc to the operation, and Back returns both; an OS scheme flip re-themes the page; no horizontal scroll at 390 px. |
| **OA5** (2026-09-21) | The API page's **Console** drawer (D5 revised): `apiConsole.ts`, `ApiConsole.tsx`, the toggle in `ApiView.tsx`; docs (this document, ROADMAP, README, self-hosting §9.8) | `apiConsole.test.ts`: every operation of a fixture document is listed with method, tag, role, parameters (`$ref` followed, path ones required, enums and defaults read) and pre-filled example; `buildRequestPath` yields `api/v1/…` **with no leading slash**, encodes path values, throws on an empty **required** value — path or query alike (review of PR #337) — and sends only the optional query values that were filled; `curlFor` carries `$TOKEN` and the served `servers[0].url`. `ApiConsole.test.tsx`: the request leaves through the **session stub** (`authorizedFetch`, relative path, method, compact JSON body, `Content-Type`); a `GET` sends on one click, anything else shows the caution and sends only on the second; invalid JSON and an empty path parameter are refused before anything leaves; the token appears nowhere in the DOM or the curl line; 204 renders as "(no body)", a 4xx in the failure colour with the error envelope; sensitive responses carry the document's reason; the drawer opens on the Redoc hash, follows a `history` emit, resets on operation change, closes on Escape and the button. `ApiView.test.tsx`: the drawer is closed on mount, opens from a **floating** toggle (fixed, visible however far down the reference the reader is; gone while the drawer is open, back on close — owner tweak 2026-09-21), adds `withConsole` to Redoc's wrapper, and Redoc is still handed no token. `npm run lint`/`build` clean, the console in the `ApiView.js` chunk only; `internal/portal` no-external-assets green. **Manual on the docs/41 dev stack** (`--profile sim`): log in, open API → Console, send `GET /api/v1/me` and `GET /api/v1/broadcasts`, walk a mutation to its confirm step and cancel, click a sidebar operation and see the console follow, check the light scheme and a phone width. |

### What shipped (2026-09-16)

All four chunks, in one PR, as designed — with three deviations worth naming
rather than discovering:

- **`GET /api/v1/events` gained the `?type=` filter** D3 (d) documents. It did
  not exist: the design's drift check named a filter parameter the handler had
  never had. Adding it was the smaller of the two honest options (owner
  decision), so the enum is one vocabulary on both the parameter and the
  response field, and R50 has only `category` left to add. It is repeated or
  comma-separated, and an unknown name is `400`, never an empty page.
- **The `flagger` entry in the route table does not exist yet.** D3 names
  `requires: flagger` for R40's reserved route, but that route has no handler
  to bind — the path is frozen and deliberately unregistered — so `Requires`
  ships with `rooms` as its only value and R40 adds the second.
- **The list envelopes became declared Go types.** They were `map[string]any`
  literals, so (f)'s example round-trip had nothing to decode into. Naming them
  is what turns the check into a check.

Verified against a running deployment (the docs/41 compose stack), which is
where two errors the repository gates cannot see were found and fixed:

- **`PodPlacement.role` was documented as `home`/`edge`. It is
  `origin`/`edge`** — the relay's own `/statusz` vocabulary
  (`adminapi.go:38`). Nothing in the repository could have caught it: D3 (f)
  holds examples to Go *types*, and the field is a plain string. A live
  response did.
- **`servers[0].description` was a paragraph**, which Swagger UI renders inside
  the server picker, where it is unreadable. It is one line now; the
  explanation lives in `info.description`, which has room for it.

The live pass that found them is worth repeating when this document changes
substantially: mint a token from the dev stack's fake IdP, call every route,
and validate each response against the *served* document with a JSON Schema
validator. All 23 cases pass — every list and mutation route, both cursor
shapes, the room routes, and the error envelopes for 400/404/409. It is not a
CI gate: it needs a whole deployment with rows in it, and the `admin` job's
Postgres-backed tests plus D3 cover the cheap half on every PR.

**Review round 2 found the gap that mattered most** (PR #323): the enum held
only `internal/api`'s codes, so it was missing every code `internal/auth`
writes — `unauthorized`, `idp_unavailable`, `forbidden`, `rate_limited` — and
the 401/403 examples said `bad_request`, which no such response ever carries.
The API's most common failure, a missing or expired token, was the one it
described wrongly, and D9's "the enum only grows" would have been broken on
day one. The drift check could not see it: it parsed one package, and auth's
codes were string literals.

Three changes, together: `internal/auth` names its codes as `Code*` constants
(they are contract, exactly like `internal/api`'s); the hand-written
`allErrorCodes()` is **gone**, replaced by a derivation that walks the `Code*`
constants of both packages, so the list cannot be short again; and `429` is
documented on every operation that declares a role. `method_not_allowed` is
deliberately excluded — it is `/auth/config`'s alone, and a method mismatch
under `/api/v1` matches the catch-all and answers 404
(`TestAMethodMismatchIsTheCatchAlls404` pins that, so the exclusion cannot
quietly become wrong).

The same round also moved D6 from prose to behaviour: **the served copy now
substitutes `x-gawk-roles`** with this deployment's configured claim value, the
way it already substituted `servers[0].url`. The repository file names roles
symbolically (`operator`); a deployment that set `-operator-role` serves a
document naming what its tokens must actually carry, so a bot author never has
to guess.

Two things the design did not anticipate:

- **`openapi.yaml` is embedded through a one-line root package**
  (`gawk-admin/contract.go`), because `//go:embed` cannot reach outside its own
  directory and the document belongs at the module root, where a reader,
  `redocly lint` and release-please's `extra-files` all look for it.
- **`swagger-ui-dist` pulled in `@scarf/scarf`**, whose postinstall script
  reports installs home, and which needed `scarfSettings.enabled: false` in
  `ui/package.json` to silence. Moot since D5's reversal: Redoc does not
  depend on it, and the setting is gone. The lesson it taught is in
  `docs/gotchas.md` and still applies to the next npm dependency.

Success criterion, end to end: on the reference deployment, `curl
https://<admin>/api/v1/openapi.json | openapi-generator-cli validate` (or
`redocly lint`) passes; a client generated from that document in any
language lists broadcasts with a client-credentials token; the SPA's API
page executes the same call from its Console (OA5); and in the repository, adding a route
without documenting it fails `go test` before it reaches CI.

## 5. Security considerations

- **The document exposes nothing that the repository does not.** No
  deployment-specific value beyond the external URL, no secret, no
  identifier; examples are fictional. Serving it unauthenticated is
  consistent with `/auth/config` (D2).
- **The API page runs a third-party bundle inside the security-critical
  SPA.** It is embedded (CSP `'self'`), version-pinned by the lockfile,
  loaded only on the API view, and rendered from a document the same
  binary serves — no user-supplied spec is ever loaded. **It is handed no
  credential at all**: Redoc renders and does not execute, so unlike the
  Swagger UI it replaced there is no token to inject (D5, revised
  2026-09-17). `ApiView.test.tsx` asserts the session is never even asked
  for one.
- **The Console (OA5) sends with the operator's token, and sees none of
  it.** The request goes through `AuthSession.authorizedFetch`, the one
  place in the SPA that attaches a bearer header — the same seam every
  view uses — with a path `apiConsole.ts` builds from the served document:
  relative, `api/v1/…`, so there is no origin in it to get wrong and no
  same-origin guard to write. There is no URL field, so an operator cannot
  be talked into pointing their token at another host from this page. The
  curl line carries `$TOKEN`, never the token, because it is meant to be
  pasted into a chat or a ticket. Mutations confirm once; a 403 flips the
  session to its forbidden page exactly as a view's would, because the
  API has one role and that 403 is about the session, not the call. The
  console is first-party code in the Redoc chunk, not a new dependency.
- **Redoc 3 phones home unless told not to** (OA6). Its telemetry is off
  twice: `disableTelemetry: true` in the options, and the collector URL
  stripped from the bundle at build time, which the no-external-assets test
  asserts. The CSP would refuse the request regardless; neither lock relies
  on that. Its page actions include "Open in ChatGPT/Claude", which put the
  current section of this document, as YAML, in the query string of a link
  to those sites when an operator clicks one. The document is public (D2),
  the served copy adds only this deployment's base URL and role names, and
  nothing is sent unless the operator clicks.
- **Redoc 2's dependency tree was two orders of magnitude larger** than
  `swagger-ui-dist`'s two packages, and that was the real cost of D5's
  reversal. *Redoc 3 (OA6) ships one prebuilt bundle with everything
  inlined, so the runtime tree is now `react-router`, `styled-components`
  and their few dependencies; the record below is R48's.* The exact tally is in
  [`gawk-admin/ui/THIRD-PARTY-NOTICES.md`](../gawk-admin/ui/THIRD-PARTY-NOTICES.md),
  which is generated and moves with every bump; the part that does not
  move is the shape of it. **All of it is permissive and none of it is
  copyleft**: MIT, ISC and BSD but for a handful — one Apache-2.0, one
  Python-2.0 (`argparse`, via js-yaml), and `dompurify` dual
  `MPL-2.0 OR Apache-2.0`, where Apache-2.0 is the one taken. Nothing is
  copyleft-only, source-available or field-restricted.
  Three packages (all gone with Redoc 3, and their overrides with them) needed `NPM_LICENSE_OVERRIDES` in
  `tools/licenses/gen-notices.py` because their npm metadata is wrong, not
  because their licences are: `decko` and `stickyfill` ship an MIT LICENSE
  and omit the manifest field, and `url-template` declares the non-SPDX
  "BSD" over three-clause text. Each override records what the file says.
  `Python-2.0` (argparse, via js-yaml) went on the allowlist proper — it
  is a distinct licence, not a metadata bug.
- **Sensitivity marks are documentation, not enforcement.** A route
  marked `x-gawk-sensitive` is still gated by the same role check it was
  yesterday; the mark tells the consumer what they are receiving.

## 6. Operations

- **Reading the contract**: `https://<admin>/api/v1/openapi.json`, or the
  `#/api` page after login, or `gawk-admin/openapi.yaml` at the release
  tag.
- **Changing the API**: edit the handler and the document in the same
  commit; `go test ./internal/api/...` says whether they agree. A change
  that removes or retypes anything is a `/api/v2` conversation, not a
  patch (D9).
- **Version mismatch between file and served copy** means the binary was
  built from a commit the release PR had not touched yet; the served
  `x-gawk-build` says which binary answered.
