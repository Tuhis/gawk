# Gotchas

Hard-won lessons, each of which cost real debugging time. This file is the
consolidated list; the details live in the linked design docs, and the rule
in [CLAUDE.md](../CLAUDE.md) is that a gotcha has exactly one home — here —
rather than being restated in the doc that discovered it.

It lived in `README.md` until 2026-08-01, where it had grown to 937 of that
file's 1,143 lines and buried everything a newcomer needed. Nothing was
dropped in the move.

Add to it when a new gotcha lands in `docs/`.

---

**Environment**

- **`nix-shell -p nasm` sets `AS=as`, and libvpx's configure then
  assembles with GNU `as`** ("can't open elf64 for reading"), so the iOS
  Rust core's host tests fail to build on a NixOS host. Run them as
  `nix-shell -p nasm --run 'env -u AS cargo test …'`. ([docs/98](98-ios-calls.md))
- **The macOS CI runners have no Docker, so real murmur can't run there.**
  The iOS app's call tests use `gawk-fakemurmur` (the bridge's
  `mumbletest` fake as a process) behind a real bridge; anything the fake
  doesn't model is the bridge's own integration tests' to catch.
  ([docs/98](98-ios-calls.md) D17)

- **`kind load docker-image` fails for a pulled multi-platform image** under
  Docker's containerd image store ("ctr: content digest … not found"), and
  `docker save --platform` refuses an image whose local copy has lost its
  layers (a long-lived store; a fresh pull exports fine). Import with
  `docker save --platform … | ctr images import`. Don't make the kind node
  pull from Docker Hub instead: it has no mirror or credentials, and the
  pull failed intermittently in CI. ([docs/92](92-mumble-real-client-addresses.md)
  §3.1 F21)
- **Two `vite preview` servers cannot run from one `gawk-app` checkout.**
  The second fails in `vite:command-lock` and never listens, whatever port
  it was given, so an E2E script started while another's preview is up
  times out "waiting for vite preview". Stop the first. ([docs/93](93-room-cameras.md) §11.2)
- **A compose service built as a YAML merge of one with `network_mode:
  service:…` keeps that network mode**, and `!reset null` did not clear it
  on Compose 5.4: every `docker compose run` of it shares the other's
  address. And a `run --rm` container's freed address goes straight to the
  next one, so two reporters run one after the other are one address. The
  reports lane defines its reporter without the merge and keeps the first
  reporter running while the second reports. ([docs/103](103-report-and-block.md) §10 RB9)
- **Playwright closes the browser on SIGTERM by default**, before the
  script's own handler runs. A script that is told to stop with a signal and
  then reads the page once more must launch with `handleSIGTERM: false`
  (`e2e/cameras.mjs --hold-camera`). ([docs/93](93-room-cameras.md) §11.2)
- **A Playwright page is never a hidden tab.** Playwright gives every page
  its own window and turns on focus emulation, so `document.visibilityState`
  stays `visible` even for a page behind another, headless or headed, and
  its default flags (`--disable-background-timer-throttling`,
  `--disable-renderer-backgrounding`, …) switch off the throttling a hidden
  tab gets. Minimizing the window over CDP does nothing under Xvfb with no
  window manager. A hidden-tab test drives a plain Chrome over raw CDP
  (`--remote-debugging-port`), headed under `xvfb-run`, and opens the
  hidden page with `Target.createTarget({background: true})` in the visible
  page's window. ([docs/100](100-ask-to-join.md) AJ0)
- **Chromium's fake screen capture is not a 1080p60 stream.** Under
  `--use-fake-ui-for-media-stream`, headless, `getSettings()` reports
  3840×2160 (or 3840×2280) at 60 fps, and the frames arrive at about
  20 a second; after the ladder the stream is 1080p20. A measurement "beside a
  1080p60 stream" made with it is beside 1080p20. ([docs/93](93-room-cameras.md) §11.0)
- **A lab relay at the defaults takes one stream and four cameras.**
  A camera counts toward `-max-broadcasts` (5), and the one over it is
  refused in the WebTransport handshake: Chromium logs
  `ERR_QUIC_PROTOCOL_ERROR`, not a status, and the app gives up after three
  tickets. Raise `-max-broadcasts` and the subscriber caps for any run with
  more cameras. ([docs/93](93-room-cameras.md) §11.0)
- **Reading pixels back inside a `VideoEncoder.encode` wrapper is not free.**
  CM0's frame-number readback (an 8×1 `drawImage` and `getImageData` per
  frame) doubled the camera's measured encode latency, 7 ms to 14 ms, on
  software encode. Turn such instrumentation off in any pass that measures
  encode cost (`e2e/measure/hooks.js`, `g2g`). ([docs/93](93-room-cameras.md) §11.0)
- **A browser will not re-dial a relay that was restarted under it for a
  long time.** Headless Chromium kept answering `ERR_QUIC_PROTOCOL_ERROR`
  and then timed out dial after dial against a relay restarted on the same
  port with the same certificate, for minutes. Start new browsers after
  restarting a lab relay; it says nothing about the app's reconnect. ([docs/93](93-room-cameras.md) §11.2)
- **In a linked worktree, Go's embedded `vcs.revision` can name an unrelated
  commit.** Every build in the R74 lab worktree stamped `d0da1e64`. Check a
  lab binary's provenance by rebuilding it and comparing with `cmp`, not
  with `go version -m`. ([docs/76](76-pop-relays.md) §11.2)
- **WSL2: Chrome must run *inside* WSL2** alongside the server. Windows
  Chrome cannot complete a QUIC handshake to a server in WSL2 NAT mode
  (localhost forwarding is TCP-only; via the NAT IP Chrome idle-times-out
  even though CLI clients work). ([docs/02](02-webtransport-hello.md))
- **Point a browser at the relay by IP literal, not `localhost`, whenever the
  relay is in a container.** `localhost` resolves to `::1` first on macOS and
  most Linux desktops, Docker publishes a UDP port on IPv4 only, and a QUIC
  dial gets none of the happy-eyeballs fallback that hides this for the app's
  TCP port — the browser reports a bare "Opening handshake failed" and the
  relay logs nothing at all, because nothing reached it. The compose stack
  therefore renders `relayUrl: "https://127.0.0.1:4433"`.
  ([docs/41](41-local-dev-stack.md) §4.7)
- **Colima does not forward UDP with its default port forwarder**, so a
  published QUIC port silently swallows every packet (`docker port` shows the
  mapping; nothing arrives). Its forwarder is SSH, which is TCP-only. Fix:
  `colima start --port-forwarder grpc`. Docker Desktop's userland proxy
  handles UDP as-is. ([docs/41](41-local-dev-stack.md) §4.7)
- **The `alpine` base image has no `openssl` binary** (verified on 3.21) —
  only the libraries. `dev/config-gen.sh` computes the certificate's DER hash
  with busybox instead (PEM is base64-wrapped DER), because installing
  openssl would need the network in the one lane whose claim is that it works
  offline. ([docs/41](41-local-dev-stack.md) §4.7)
- **`go test -race` needs `CGO_ENABLED=1`** — this environment defaults to 0.
- **client-go's fake `PrependReactor`/`AddReactor` take no lock**, while
  `Invokes` reads the chain under one. Adding a reactor while any goroutine
  of the code under test can still call the client (a `roomcluster` renew
  loop, an informer) is a data race the detector only sees when that
  goroutine wins a timing window — it surfaced once in a loaded
  `go test -race ./...`. Install reactors before starting the goroutine
  and arm them with an atomic flag, or give the loop an hour-long interval
  (`TestReleaseRetriesThroughAConflict`, `loggingStore`).
- **`gawk-telemetry` builds cgo-free by default and its SQL engine does not
  exist in that build.** `internal/sqlengine` sits behind `//go:build duckdb`;
  `go build ./...` on a fresh clone links no DuckDB and the console reports
  itself unavailable, while the shipped image is `CGO_ENABLED=1 -tags duckdb`
  on `distroless/cc-debian13`. So `-query-sql` being on (its default) is *not*
  the same claim as "queries work here", and CI builds both configurations.
  ([docs/36](36-telemetry-ui-history.md) §8 Q1)
- **A DuckDB view pins the columns it saw at `CREATE VIEW`.** The telemetry
  SQL views are `SELECT * FROM read_json_auto(glob, union_by_name=1)` over
  trees that keep growing new fields (D15). If they are registered once at
  boot, the first partition that adds a field or widens a type fails every
  query on that view, `count(*)` included, with `Binder Error: Contents of
  view were altered`, until the pod restarts. `sqlengine` re-registers
  missing views on each query and re-registers all of them, then retries
  once, on that error. Test any change there against a partition written
  *after* `Open`, not against a fresh store. ([docs/36](36-telemetry-ui-history.md) §TH10)
- **DuckDB's JSON reader holds a 32 MiB buffer per thread, and its default
  is one thread per core.** On a many-core node an unpruned scan of the
  telemetry `sessions` view needed more than the pod's whole memory before
  reading a byte, and failed with `Out of Memory Error: failed to allocate
  data of size 32.0 MiB`. The thread count, not the data size, sets that
  floor. The engine now runs with a stated budget (`-sql-threads 2`,
  `-sql-memory-limit auto` = a quarter of the cgroup limit,
  `preserve_insertion_order=false`, spill capped on the data PVC). Don't
  raise the threads without raising the memory limit.
  ([docs/36](36-telemetry-ui-history.md) §TH10)
- **DuckDB's `memory_limit` does not bound what `read_json_auto` allocates,
  and DuckDB keeps it for the life of the process.** Schema sniffing and
  read buffers live outside the buffer manager: `duckdb_memory()` says 0
  bytes while RSS climbs, a lower limit only makes queries fail, and closing
  the database returns about half. In the telemetry pod the 5-minute view
  probe grew it to the 2 GiB limit every 30–90 minutes. Only process exit
  returns it, so the service runs every query in a short-lived worker
  (`sqlengine.OpenIsolated`); never open DuckDB in the service process.
  ([docs/36](36-telemetry-ui-history.md) §TH10)
- **A first-verb SQL allowlist does not make a DuckDB console read-only.**
  `SELECT` reaches `read_text`, `glob` and `https://` readers, and
  `EXPLAIN ANALYZE` executes the statement it explains, `COPY … TO`
  included. The telemetry console is confined in the engine as well
  (`sqlengine` `confine`: external access off, the data directory the only
  allowed directory, configuration locked), and `Check` looks past
  `EXPLAIN`. Any new DuckDB connection that runs operator SQL needs both.
  Two side effects: `duckdb_extensions()` no longer answers (it stats the
  home directory), and the worker inherits an allowlist of environment
  names (`workerEnvKeep`), so a variable a worker should see must be added
  there. ([docs/36](36-telemetry-ui-history.md) §TH10)
- **Registering every telemetry SQL view at once grows with the store, so
  it must never gate the engine.** The open once also built the whole view
  catalogue in a single worker, which sniffs every file under `/data`, and a
  failed open is never retried. On 2026-10-22 that hit the 30 s budget on a
  1.13.0 rollout: the engine stayed unwired for the life of the pod and the
  dashboard hid its SQL tab. The open now fails only if a worker that
  registers no views cannot answer; the catalogue is best effort, and the
  meta says `sqlFailed` so the tab stays and states the error.
- **`read_json_auto(…, union_by_name=1)` sniffs every file under its glob,
  and a DuckDB view over it does so on every query, not once.** Without
  `union_by_name` the JSON reader samples 32 files; with it, all of them —
  and a view re-binds its table function each time it is read, so `SELECT
  count(*) … WHERE date = today` paid for the whole 30-day tree twice
  (CREATE VIEW, then the query). With a fresh worker per query nothing
  carried over. On 2026-10-24 a rejoin storm doubled the `sessions` tree to
  ~4,600 files and the view never answered again: 23 s to register plus
  49 s to probe, on a 30 s budget. The views now name their columns
  (`read_json(…, columns=…)`, which binds without opening a file), learned
  per file and kept in `<data-dir>/.sql-schema/` keyed by size and mtime, so
  a query sniffs only new or changed files. DuckDB's own type merge is not
  reachable from outside (it merges an internal structure, not types), so
  `sqlengine/coltype.go` mirrors it, pinned against the real sniffer in
  `learn_test.go`. A one-column `columns=` list also needs `records='true'`,
  or the record type is auto-detected — by sniffing.
  ([docs/36](36-telemetry-ui-history.md) §TH10)
- **A `sessions` sample's time is `tMs`, milliseconds since the session
  started, never `receivedAtMs` or `startedAtMs`.** `receivedAtMs` is when
  the sample's batch arrived: one session's 2,821 samples shared 644 values,
  so a chart over it stacks samples on a few hundred x positions.
  `startedAtMs` is set only on `kind = 'meta'` lines, so adding it to `tMs`
  gives null on every sample. `tMs` itself is not an epoch: through
  `to_timestamp` it draws a 1970 axis. In the NQ0 spike, all three Claude
  models made one of these mistakes in at least one run. ([docs/84](84-telemetry-ask-in-english.md) §12.3)
- **An ECharts tooltip forces its axis pointer to snap, whatever
  `tooltip.axisPointer.snap` says.** Only the axis's own
  `xAxis.axisPointer.snap: false` turns it off. In a connected chart stack
  the snap happens per member, so hovering over a lane whose participant
  had left pulled the whole stack's crosshair back to that lane's last
  sample. ([docs/86](86-telemetry-facelift.md) D4)
- **`echarts.connect()` relays an inside-zoom between charts but not a
  slider's.** The telemetry stacks relay the zoom themselves to every
  member, and stop when a member reports the zoom it was just given; the
  echo can arrive after a synchronous guard flag has already been reset,
  so the guard compares values instead. ([docs/86](86-telemetry-facelift.md) D4)
- **In a connected ECharts group, `updateAxisPointer` fires on every member,
  and the members the mouse is NOT over report an empty `axesInfo`.**
  Taking the last event as the crosshair makes it null on every move; only
  `globalout` means the cursor left. ([docs/86](86-telemetry-facelift.md) D4)
- **The telemetry live stream is silent while nothing changes.** Identical
  snapshots are skipped and only a keepalive comment arrives, every 20 s, so
  judging the stream by the poll's 6 s staleness called every idle fleet
  "stale". Any received bytes count, and stream mode allows 25 s.
  ([docs/86](86-telemetry-facelift.md) D11)
- **`encoding/json` refuses NaN, ±Inf and a map not keyed by strings, and
  fails the whole value.** A DuckDB DOUBLE is NaN or infinite after any
  0/0 or 1/0 (an `avg` of a ratio over an empty session is enough), and the
  driver returns a `MAP` as `map[any]any`. Before NQ0b either one made the
  SQL worker exit without answering. `sqlengine`'s `jsonSafe` turns them
  into `"NaN"`/`"Infinity"`/`"-Infinity"` and a string-keyed object; any
  new path that encodes engine values must go through it.
  ([docs/84](84-telemetry-ask-in-english.md) NQ0b)
- **`EXPLAIN` against the real telemetry views is not data-free.** A
  dynamic `PIVOT … ON col` with no `IN` list runs `SELECT DISTINCT col` while
  binding, so a binder error's candidate list carries stored values and
  whether `SELECT "Windows" FROM (PIVOT …)` binds says whether a value
  exists; file table functions sniff files at bind time. Anything that
  checks SQL for a model (R82's Ask box) binds it in
  `sqlengine`'s shadow catalogue — empty tables from the learned schema,
  external access off, configuration locked, its own worker with an empty
  environment — never against the store. The real views add hive keys
  after the file columns in name order (`broadcast` before `date`), which
  the shadow tables must match. ([docs/84](84-telemetry-ask-in-english.md) D2, §12.6)
- **Go's HTTP transport can resend a POST on a reused connection, so a fake
  server can see one request more than the client made.** It flaked R82's
  retry tests one run in a few under `-race`. Count attempts with a
  counting `RoundTripper` on the client when the number of retries is the
  assertion. ([docs/84](84-telemetry-ask-in-english.md) §13)
- **A stored telemetry field never changes type and is never renamed.** The
  SQL views union partitions by name, so a field that is a number in old
  rows and a string in new ones turns the column into JSON for every query
  over history, and rollups are permanent. `internal/storedshape` pins every
  stored path in a golden file; a new field is recorded with
  `GAWK_UPDATE_GOLDEN=1 go test ./internal/storedshape/`, and a changed or
  removed one fails CI. Never edit a recorded line to make it pass: add a
  new field. ([docs/33](33-telemetry-and-diagnostics.md) D4)
- **Never rewrite a stored telemetry row by decoding it into the current Go
  struct.** `json.Unmarshal` into `rollup.Row` (or `relayscrape.Observation`)
  silently drops every field the struct does not declare, so a rewrite run
  by an older binary — or a newer row read by today's — deletes data on the
  one artifact that is never pruned. Rewrite through
  `map[string]json.RawMessage`, touch only the keys you own, keep lines that
  do not parse byte for byte, and encode with `SetEscapeHTML(false)` (plain
  `json.Marshal` rewrites `<` as `<` even inside a `RawMessage`). Also:
  rollup files are `rollups/<date>.ndjson`, without the `date=` prefix that
  D3's tree and the relay/session partitions use.
  ([docs/33](33-telemetry-and-diagnostics.md) §4.17)
- **Leg-A loss has three units and none of them is a substitute for
  another.** `ingressFramesLost` counts only frames of which *no* chunk
  arrived, so uplink loss — frames arriving a chunk short — read 0.01 %
  while a fifth of all chunks were gone. The relay's damaged-frame ratio
  (`ingressFrameLossRatio`) is counted *before* parity, so a healthy
  baseline of 0.1–0.4 % chunk loss already damages a few percent of frames
  that no viewer misses. Each ratio has its own thresholds in
  `rules/playbook.go`; never sum them, and never divide lifetime counters —
  a late episode in a long broadcast vanishes into the history.
  ([docs/75](75-reliable-uplink.md) RU0)
- **A cgo image that BUILDS is not an image that runs**, and nothing catches
  the difference at build time. The telemetry image shipped twice-broken —
  `distroless/base` has no libstdc++ for a C++ dependency, and a builder whose
  glibc is newer than the runtime's produces an unrunnable binary — both
  surfacing only as dynamic-linker errors on first start. The builder and base
  are now pinned to the same Debian release, and CI starts every image it
  builds. ([docs/36](36-telemetry-ui-history.md) §9.3)
- **`go test ./gawk-telemetry/internal/dashboard/` is green and proves nothing
  without `npm run build` first.** Its no-external-fetch tests assert against
  `dist/`, which the Go job never builds, so they *skip by design*. That is the
  test guarding the bundled-chart decision — run it deliberately after touching
  `gawk-telemetry/ui/src/charts/`.
  ([docs/36](36-telemetry-ui-history.md) §0.4)
- **`npx tsc --noEmit` in `gawk-app` passes vacuously** — the root
  `tsconfig.json` is solution-style (references only), so it checks nothing.
  `npm run build` (`tsc -b`) is the real typecheck; vitest strips types and
  won't catch type errors either. ([CODE-REVIEW.md](../CODE-REVIEW.md))
- **npm may silently skip native bindings** (rolldown/vite 8, oxlint) due to
  [npm/cli#4828](https://github.com/npm/cli/issues/4828); build/lint/test
  then die with "Cannot find native binding" and the documented
  delete-and-reinstall remedy does not help. Workaround:
  `npm install @rolldown/binding-linux-x64-gnu @oxlint/binding-linux-x64-gnu --no-save`.
  ([docs/03](03-single-client-e2e.md))
- **UDP buffers**: quic-go wants ~7 MiB receive buffers; Linux defaults to
  208 KiB. `sysctl -w net.core.rmem_max=7500000 net.core.wmem_max=7500000`
  for real streaming loads.
- **The production viewer (`#/view/<id>`) has no cert-hash field** — it is
  deliberately chrome-free (fullscreen + leave only). The local `docker
  compose` stack solves this by *configuring* the hash: `dev/config-gen.sh`
  renders `devCertHashHex` into `/config.js`, so the route works in a fresh
  profile, in incognito and on a second machine (R38, `docs/41` D4). Without
  that stack, set the hash once in the broadcaster's ⚙ panel — it persists to
  same-origin `localStorage`, which is why a fresh profile used to fail — or
  use `#/debug/view`, which keeps the full settings form.
  ([docs/10](10-production-ui.md), [docs/41](41-local-dev-stack.md))
- **The debug viewer uses `#/debug/view/<id>`, not `#/view/<id>`** — R6 gave
  `#/view/<id>` to the production viewer, and `ViewPage` syncs its code into the
  hash, so it must stay in its own namespace or clicking **Watch** bounces you
  into the production UI. Any "frozen" page that writes `location.hash` is not
  actually route-frozen. ([docs/10](10-production-ui.md))
- **A codec the viewer's browser can't decode is a *terminal* error, not a
  reconnect** — an unsupported codec (e.g. Chrome can't decode a Firefox
  broadcaster's `avc1.640034` High-5.2) fails every attempt identically, so the
  viewer shows a "can't play this stream" card and stops instead of looping the
  auto-reconnect. Decoder/codec failures are tagged `fatal` in
  `ViewerPipeline`; `ViewerSession` reconnects only on transport drops. (H.264
  `description` handling also matters: an Annex-B extradata blob must *not* be
  passed as the AVCC `description` — `viewer.ts` sniffs `avcC`'s `0x01` prefix.)
- **A host-target rustflag makes a cross build stop sharing with a host
  build**, and it looks like noise rather than a regression. Cargo does not
  apply `target.<triple>.rustflags` to host artifacts while cross-compiling,
  but does apply them when building *for* the host — so setting one
  workflow-wide in the `gawk-broadcast-desktop` (then `-windows`) CI made `cargo xwin clippy
  --target msvc` build all 107 proc-macro and build-script units bare and
  `cargo clippy` rebuild every one of them (367 units → 481, the step 2:02 →
  2:58). Scope such flags to the job that needs them.
  ([docs/38](38-windows-native-broadcaster.md) D18)
- **The desktop shell's `open_in_browser` goes through `cmd /c start` on
  Windows, so a URL is a command line there.** Rust's argument quoting reacts
  only to whitespace and quotes (its BatBadBut escaping covers `.bat`/`.cmd`
  targets, not `cmd` itself), so `&`, `|`, `^` and `%VAR%` in the URL reach
  cmd.exe as syntax: `…/tag/v9&calc.exe` runs `calc.exe` on click. A URL
  that comes from outside the app needs a character allowlist, not just a
  prefix check. The R45 update notice was caught by review with a prefix
  check only (`update::safe_release_url`); the roster's watch links are safe
  because the wire decode holds broadcast IDs to their alphabet.
  ([docs/47](47-desktop-update-check.md) §5)
- **After a self-update renames over the running binary, the process can no
  longer find itself.** On Linux, `std::env::current_exe()` reads
  `/proc/self/exe`, which then resolves to `<path> (deleted)`; on Windows
  the running EXE's own path now names the `.old` copy. The R47 install
  reads the path once at startup, keeps it, and relaunches that.
  ([docs/48](48-signed-in-place-update.md) D6)
- **A signature over `SHA256SUMS` does not say which release it is.** A
  manifest could point a verified download at an older, signed release and
  call it newer. R47 signs with the trusted comment
  `gawk-broadcast-desktop X.Y.Z` (covered by the signature) and installs the
  version read from there, never the manifest's. Also: minisign 0.11+ signs
  prehashed (BLAKE2b-512) by default, which `ring` cannot verify, so the
  apps use `minisign-verify`. ([docs/48](48-signed-in-place-update.md) D3,
  D7)
- **ureq before 3.5.2 refused a body of exactly its limit.** Its limit
  reader errored on the read after `limit` bytes, even when that read would
  only find the end. Passing a file's known size as the limit therefore
  failed every download, and that is how R47's install failed silently in
  every release from 2.2.0 to 2.4.0. The fix was one byte of headroom, until
  ureq 3.5.2 made the limit inclusive and the headroom let a body one byte
  *over* the limit through. The engine now passes the limit straight through
  and pins `ureq = "3.5.2"` as its floor; don't lower it, and don't add
  headroom back. Test a limit with a body of exactly its size and one byte
  over, over real HTTP, not with a stubbed download.
  ([docs/48](48-signed-in-place-update.md) §8)
- **The release signing key has two copies that must change together**: the
  `RELEASE_KEY` constant the apps compile in and
  `tools/releases/keys/gawk-release.pub`, which CI verifies every signature
  with. An engine test and a `tools/releases` test each pin one to the other.
  During a planned rotation the checked-in file stays on the old key until
  the bridge release is out. ([docs/48](48-signed-in-place-update.md) §6)
- **`producer | grep -q` under `set -o pipefail` fails on success** — and in CI
  shell that reads as the opposite of what happened. `grep -q` exits at its
  first match, the producer's next write gets EPIPE, and `pipefail` hands the
  pipeline the producer's failure. `tar -tzf … | grep -qx "$want"` therefore
  reported the file it had just *found* as missing from the release tarball,
  and published `gawk-broadcast-v1.11.0` with no assets; the same shape in an
  `if` (`echo "$out" | grep -q`) silently reads as "no match" instead. Use a
  here-string (`grep -q … <<<"$var"`) — no pipeline, no SIGPIPE. Producers that
  are read to the end (`grep -c`, `grep -B/-A`) are not exposed to it.
- **On the self-hosted runners, CI's Go caches are shared and persistent** —
  GOMODCACHE and GOCACHE point at a CephFS volume that every runner on a node
  reads and writes at the same moment (`.github/actions/go-shared-cache`,
  mounted by ioio `actions-runners/ci-cache.yaml`). Each node has its own
  subdirectory. Don't merge them into one tree while the nodes' kernel lacks
  the CVE-2026-80527 fix: a CephFS reader then sleeps forever once a client on
  another node touches the same file, and that hung a CI job for 18 minutes.
  Two consequences of sharing at all. A
  `go clean -cache` or `-modcache` in a workflow deletes the cache out from
  under every concurrent job; the two tmpfs reclaims that do this are gated on
  `GO_SHARED_CACHE`, and any new one must be too. And a warm GOCACHE would
  answer `go test` with `(cached)` even when the real input changed — the broadcast relay
  integration test shells out to `go build`, whose inputs Go cannot see — so
  the action adds `-count=1` to GOFLAGS by default. Builds stay cached; test
  results are not, except in a job that opts in with `test-results: cached`
  and then runs every such package under its own `-count=1` (`server` and
  `server-coverage` do, for `publisher`). A new test that execs
  `go build`, or reads anything Go's test cache cannot see (a service, a
  binary off `PATH`), in gawk-server belongs on that fresh list. Go's own 5-day trim is far too slow for this volume (a Renovate
  wave of one-line go.mod bumps recompiles everything above each, per node,
  and filled 120Gi in a day), so the action also deletes GOCACHE entries
  unused for 48h, in the background, once per node every 6h (`trim.sh`).
- **Cargo checks a crate's checksum when it downloads it, not when it finds it
  in its cache.** Anything that can write to `registry/cache` or `registry/src`
  can therefore change what gets compiled, lockfile or not. That is why CI's
  shared crate store (`.github/actions/download-cache`) is not a Cargo
  directory: it checks every archive against the lockfile and copies it into
  the job's own `CARGO_HOME`. npm does check its cache on every read, so
  npm's cache is shared directly.
- **A BuildKit `cache-to` export fails the BUILD when the registry is down**,
  unlike `cache-from`, whose failure is only a miss. The in-cluster zot that
  carries the sampler's ffmpeg layer cache (`dev-stack-screening` in
  `ci.yml`) has returned 503 on every request for an hour before (ioio
  `registry-cache.yaml`, 2026-10-15), so every `cache_to`/`cache-to` there
  carries `ignore-error=true`. And export only from the wide runs: the
  `docker` job's A/B measured an export at 30-145 s, which a PR should not pay.
- **A CI staging directory named after one the checkout already has is a
  release with no binaries** — and it fails *after* the release exists, so the
  tag is already published. Both attach jobs staged their assets in `assets/`
  and ran `sha256sum ./*` in it; once R44 added the icon source tree at
  `assets/icon/`, `mkdir -p assets` silently reused it and `sha256sum` died on
  `./icon: Is a directory`, publishing `gawk-broadcast/v1.15.0` and
  `gawk-broadcast-windows/v1.5.0` with zero assets. The staging directory is
  now `release-assets/`, and `attach-release-assets` fails loudly on any
  non-file entry rather than skipping it (a skip would drop exactly the asset
  whose absence nobody notices). Pick staging names no checkout can create.

**Certificates (`serverCertificateHashes` rules — Chromium *and* Firefox)**

- Dev cert must be **ECDSA P-256** and its **total validity span ≤ 14 days,
  clock-skew backdate included** — a 14 d + 1 h cert is rejected with an
  opaque `CERTIFICATE_VERIFY_FAILED (certificate unknown)`. The Go probe
  won't catch this; only Chrome enforces it. ([docs/02](02-webtransport-hello.md))
- `-dev-cert` **alone** regenerates the certificate on every server start —
  the hash has to be re-pasted after each restart, and a stale one fails
  identically. It also means the viewer's **auto-reconnect can never heal a
  relay restart** in that mode. Since R38 the fix is a flag combination
  rather than a separate tool: `-dev-cert` **with** `-cert-file`/`-key-file`
  generates the pair once into those paths and loads it every time after,
  which is what `docker compose up` uses and what the host-binary inner loop
  should use too. (`gawk-devcert -out certs` still writes a pair by hand.)
  ([docs/05](05-resilience-deploy.md), [docs/41](41-local-dev-stack.md) §4.2.1)
- **`--ignore-certificate-errors` does not apply to WebTransport**, and
  neither does `--ignore-certificate-errors-spki-list`: Chrome's QUIC
  handshake still fails with `QUIC_TLS_CERTIFICATE_UNKNOWN`. The only two
  ways into a browser are `serverCertificateHashes` (ECDSA P-256, ≤ 14 d —
  **Firefox implements it too**, not just Chromium) and a **publicly**
  trusted certificate. ([docs/41](41-local-dev-stack.md) §6)
- **Installing a local CA does not help — in any browser.** `mkcert` and
  friends give you a certificate the browser trusts for ordinary TLS, so the
  page loads over HTTPS with no warning, and then the WebTransport dial to the
  relay is refused: Chrome fails with `ERR_QUIC_CERT_ROOT_NOT_KNOWN` (its QUIC
  proof verifier requires `is_issued_by_known_root`), and Firefox verifies the
  certificate successfully and closes the session anyway
  (`Http3Session::Authenticated … hasThirdPartyRoots=1,
  servCertHashesSucceeded=0` → `NS_ERROR_NET_RESET`). The symptom is a working
  UI that cannot connect, which reads like a relay bug and is not one. Measured
  in both engines on 2026-08-17; it is why R38 has no mkcert lane.
  ([docs/41](41-local-dev-stack.md) §6)

**Local network access (R74)**

- **Chrome blocks WebTransport from a public page to a LAN address until the
  site has the local-network permission** (Chrome 147+, measured on 151 on
  2026-10-21). Script sees only `WebTransportError: Opening handshake
  failed`; the reason, `net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`, is
  in the console alone, so it reads like a dead relay. "Local" is judged by
  the address the connection uses: a public DNS name that resolves to a LAN
  address is blocked the same way. A page served from a LAN or loopback
  address is not restricted when it dials a LAN address.
  ([docs/76](76-pop-relays.md) §3)
- **Headless Chrome never shows that prompt; it denies.** To test with the
  permission granted, use CDP `Browser.setPermission({permission: {name:
  'local-network'}, setting: 'granted', origin, browserContextId})`. Without
  `browserContextId` the grant lands in the default context, and a
  Playwright context keeps reporting `prompt` (measured).
  `--ip-address-space-overrides=<ip>:<port>=public` makes a local test page
  count as public. ([docs/76](76-pop-relays.md) §3)
- **A hash-pinned certificate's names are not checked.** Chrome accepted a
  pinned relay at `https://10.0.2.2:4434` whose certificate named only
  `localhost`: the hash, the validity span and the key type are what count.
  ([docs/76](76-pop-relays.md) §3 M5)
- **CDP `Browser.grantPermissions` replaces an origin's granted set on every
  call.** Granting the Local Network Access names (`localNetworkAccess`,
  `localNetwork`, `loopbackNetwork`) one call at a time leaves only the last
  one granted, and the WebTransport dial still fails with
  `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`. Grant them in one call, which
  Playwright's `context.grantPermissions(['local-network-access'], {origin})`
  does. An app served from loopback is not gated when it dials a private
  address (loopback is the more private space), so a test of the gate marks
  the origin public with `--ip-address-space-overrides=<host:port>=public`
  (headless Chromium 151.0.7922.34, 2026-10-22; `e2e/pop-pinned.mjs`).
  ([docs/76](76-pop-relays.md) §11.1 PP5)
- **Firefox (161) refuses a public page's WebTransport to a LAN address
  outright, and granting the permission does not help.** There is no
  prompt. Script sees `WebTransportError: WebTransport connection rejected`,
  the same text a wrong pin gives, while a `fetch` from the same page
  prompts and, once allowed, goes through. `permissions.query({name:
  'local-network'})` then reads `granted`, but WebTransport is still
  refused. The pinned QUIC handshake completes before Firefox closes the
  connection, so the relay logs no session. A loopback or LAN page is not
  affected. To make a local test page public, set
  `network.lna.address_space.public.override` to `<ip>:<port>`; set
  `network.lna.enabled=false` for the control (Firefox 161.0, 2026-11-25,
  `tools/popprobe`). ([docs/76](76-pop-relays.md) §3 P5–P7)

**webtransport-go (v0.11.x) — all fail at runtime, not compile time**

- ALPN must be added manually: wrap your TLS config in
  `http3.ConfigureTLSConfig(...)`, the library won't.
- WebTransport SETTINGS must be enabled manually:
  `webtransport.ConfigureHTTP3Server(s.H3)`, or clients reject with
  "server didn't enable WebTransport".
- Go *clients* need `EnableStreamResetPartialDelivery: true` in their
  `quic.Config`. ([docs/02](02-webtransport-hello.md))
- **`Upgrade` writes no status when it fails.** Without an explicit
  `w.WriteHeader(...)` after a failed `s.wt.Upgrade`, the client sees an
  implicit 200 and believes it connected. Every upgrade-failure path in
  `internal/transport` writes its own status; a new route must too.
  ([docs/22](22-relay-scale-out.md) finding 12)
- **Chrome never reads a close code this relay sends.** `CloseWithError`
  sends STOP_SENDING on the CONNECT stream in the same packet as the close
  capsule, and *ahead* of it. Chrome fails the session on that frame, so
  `WebTransport.closed` rejects with "Connection lost." and no code.
  Measured 2026-09-24: 1 of 84 closes readable in Chrome; Firefox reads them.
  Upstream calls it a Chromium bug and won't change it
  (quic-go/webtransport-go#242). Any code a browser must act on is therefore
  sent in-band first as `SessionClosing` (0x17) and closed a settle later
  (`internal/transport/closenotice.go`). A new terminal code joins
  `noticedCloseCode`, or Chrome sees a plain drop. Go clients do read the
  code, but not from every call: when a session closes, one pending read can
  return the `*webtransport.SessionError` while another returns a bare `EOF`
  or the context error its sibling's cancel caused. Take the error from the
  loop that has it, or ask the session afterwards (`AcceptUniStream` on a
  closed session returns its close error). ([docs/59](59-close-notice.md))
- **The other direction works: the relay does read a close code Chrome
  sends.** `wt.close({closeCode})` reached webtransport-go in 180 of 180
  trials, from the main thread and from a worker terminated right after.
  The code is in the session's close error, and the datagram loop sees a
  bare `EOF`. **A client that closes its QUIC connection along with the
  session loses it**: webtransport-go's `Transport.Dial` does exactly that
  (`context.AfterFunc` on the session), and its CONNECTION_CLOSE beat the
  capsule in 25 of 30 runs, as quinn's `Connection::close` can. To send a
  code a relay must act on, keep the connection until the capsule is
  delivered. ([docs/79](79-stop-ends-the-broadcast.md) §1) Go clients
  hit it too: the shared Go publisher engine's `StopBroadcast()` 4014 read
  as a drop 1 run in 2 on loopback, leaving the broadcast in grace, until
  `gawk-server/publisher/relay.go` (`dialWebTransportHeader`) dialled QUIC
  itself and let the connection linger until the relay closed it; the PoP
  dialer (`internal/popclient`, R78) carries the same fix. A Go client
  whose close code matters must own its QUIC connection, not use
  `Transport.Dial`. ([docs/83](83-whip-gateway.md) WG1)
- **Since v0.12.0, `webtransport.Server.Config` must be set or WebKit refuses
  every session** — with a nil `Config` the library advertises
  `WT_MAX_SESSIONS` without the three `WT_INITIAL_MAX_*` SETTINGS the draft
  makes mandatory alongside it, and Safari (macOS and every iOS browser)
  declines before the extended CONNECT, so the relay logs nothing at all.
  `Server.Config` is the only door: keys written into
  `H3.AdditionalSettings` are wiped by `Server.init`. The relay sets the trio
  to `1 << 60` and `TestRelayAdvertisesWebTransportFlowControlSettings`
  reads the SETTINGS back with a bare HTTP/3 client. Setting `Config` also
  turns capsule flow control on with any peer that advertises the trio;
  Chromium and Firefox do not, so nothing changes for them. Verified against
  real Safari 2026-09-21; the full forensic record (both defects, the
  upstream live matrix, what was ruled out) is the BUGS.md entry "Every
  WebKit viewer fails to join since the quic-go bump", removed by PR #342 —
  read it from git history. (quic-go/webtransport-go#355)
- **`quic-go` and `webtransport-go` minor versions are one wire-compatibility
  surface and move together** — neither cross-pairing compiles, and the
  v0.61/v0.12 pair broke Safari for *two* independent reasons (the SETTINGS
  above, and quic-go sending only the draft-09 `RESET_STREAM_AT` transport
  parameter, fixed in v0.62.0 by sending both codepoints — quic-go#5782). CI
  has no WebKit client, so a bump of that pair is the one dependency update
  that needs a Safari pass before it rolls to the fleet.
- **quic-go sends a stateless reset only in answer to a packet longer than
  its smallest reset** (42 bytes, `MinStatelessResetSize` in quic-go's
  `transport.go`). A test that probes a dead connection with tiny datagrams
  draws no reset and flakes; probe with large packets
  (`cmd/gawk-relay/kill_test.go`). ([docs/76](76-pop-relays.md) §11 PP2)
- **quic-go gives no signal that a FIN'd stream was fully acknowledged.**
  The PoP leg writer therefore resets a finished carrier on a plain 150 ms
  timer (`LegResetDelay`). Fake carrier streams in tests must wake a blocked
  `Write` when `SetWriteDeadline` is called, or abandoning a write at a
  rotation cannot be tested. ([docs/76](76-pop-relays.md) item 18)
- **Session close code hiding on datagram reads**: In both Go and JS, when a session is closed with a custom error code, reading from the datagram queue/channel returns only a generic `EOF` or channel-closed status. To retrieve the actual close code (e.g. `4000`), the client must listen to `wt.closed` (JS) or block on `AcceptStream` / `AcceptUniStream` (Go). ([docs/06](06-multi-broadcaster.md))
- **…and `wt.closed` can lose the settle-order race**: on a server close, the
  datagram read loop and the `wt.closed` promise settle in unspecified,
  browser-dependent order. If close semantics (like 4000 = "broadcast ended,
  don't reconnect") ride on `wt.closed` alone, a read-loop-first settle
  silently degrades them to an anonymous drop. On read-loop termination,
  race `wt.closed` with a short timeout before deciding
  (`transport/viewer-transport.ts`, `handleReadLoopEnd`). ([docs/06](06-multi-broadcaster.md))

**Observability (R9)**

- **`GAWK_METRICS_ADDR` cannot be disabled with an empty value** — the env
  helper treats empty as unset and falls back to the default `:2112`. The
  literal `off` disables; the Helm chart passes it when
  `metrics.enabled=false`. ([docs/13](13-observability.md))
- **client_golang rejects one metric family with two label sets** — you
  can't emit `gawk_x_total{broadcast=…}` and an unlabeled `gawk_x_total`
  from the same registry (gather fails with "inconsistent label
  dimensions"). Hence the `gawk_broadcast_*` / `gawk_relay_*` split.
  ([docs/13](13-observability.md))
- **`WebTransport.getStats()` currently exists in NO shipping browser** —
  Chromium removed its pre-spec implementation (absent in 150/151/152;
  spec-conformant rewrite "in development",
  [chromestatus](https://chromestatus.com/feature/5194440034746368)) and
  Firefox never had it, so the overlays' `connection.*` rows read `—`
  everywhere and per-leg attribution leans on relay-side counters. Every
  consumer must feature-detect and treat all fields as nullable
  (`transport/net-stats.ts` — spec-aligned, lights up on re-ship). The
  self-owned rows are immune: `RTT (time-sync)` and, since 2026-07-15,
  "Video bitrate (recv)"/"(sent)" — clients count their own video bytes
  (`videoBytesReceived`/`bytesSent`) instead of asking the transport.
  ([docs/13](13-observability.md))

**Cross-browser (Firefox, `docs/11`)**

- **Firefox negotiates a 1024-byte WebTransport datagram MTU, not 1200** — so
  the packetizer reads `wt.datagrams.maxDatagramSize` at runtime rather than
  assume the ~1200-byte ceiling; a datagram over the negotiated limit is
  silently dropped. ([docs/11](11-cross-browser-compatibility.md))
- **The browser's incoming datagram queue drops the OLDEST datagram, and it is
  shallow by default** — so a frame's back-to-back burst (its ~9-11 chunks,
  then its two parity symbols) loses its *head*, not its tail, before the read
  loop is ever scheduled. No reader can win that race, and it is invisible:
  nothing counts it on either side. A live Firefox 154 session lost **10.5 % of
  delta chunks and 0.05 % of parity** on one FIFO over one connection — which
  no network can do, and which is exactly the correlated multi-chunk loss a
  per-frame k=2 code cannot repair. `LocalViewerTransport` now raises
  `incomingMaxBufferedDatagrams` (Firefox ships only the older
  `incomingHighWaterMark`; Chromium is removing it, so both are tried) to 256
  and reports the result in the **`DatagramReceiveBuffer`** feature gate.
  Set it in the realm that owns the `WebTransport` — on the worker path the
  main thread has no handle on it. **The write is not the fix on Firefox, and
  this is measured, not inferred**: `incomingMaxBufferedDatagrams` is ABSENT
  there and only the legacy `incomingHighWaterMark` exists, defaulting to
  **1 datagram**. A paired A/B against a live broadcast
  (`e2e/firefox-datagram-buffer.mjs` — two subscribers, same seconds, hwm 1 vs
  8192, reader stalled to stress the queue) moves delivery by less than its own
  A/A noise floor, with the repeats disagreeing on direction: the attribute
  stores and reads back while dropping continues unchanged, so a readback proves
  storage, never effect. The same runs confirm the mechanism — stalling the
  reader changes loss by 0.01 points. The drop is not in the page at all — see
  the next entry.
  ([docs/34](34-live-edge-forward-parity.md))
- **Datagram loss is a function of ENCODED FRAME SIZE, not of the network being
  "bad"** — measured with `e2e/datagram-loss-profile.mjs`, which reconstructs
  each frame's arrival set from `chunkIndex`/`chunkCount` in the headers and so
  needs no source anchor. On a real link: frames of **≤ 8 chunks lost 0.00 %**
  (986 frames, not one datagram), while loss climbs monotonically past that —
  3.8 % at 11 chunks, 8.5 % at 18. The loss lands on the HEAD of each frame's
  burst (index 2 worst at 8.7 %, **zero from index 10 on**), which is why
  parity — written last — loses 0.00 %, and why the last chunk of a frame is
  effectively never lost. It is a path buffer ~8 packets deep evicting
  oldest-first, **below anything JavaScript can reach**: leg A is clean, the
  relay drops nothing, and neither the reader's speed nor the WebTransport
  buffer attribute moves it. Practical consequence: "lower the rung or the
  bitrate" would move frames under the threshold — but capping quality and
  pacing (which costs latency) are both **rejected**; the answer is R30's
  connection interleaving, the zero-latency way to shorten a burst. The
  bottleneck is **per-connection**: 4x the aggregate traffic cost ~10% more
  per-connection loss, so splitting a frame across transports puts every one of
  them under the threshold. Instruments:
  `e2e/datagram-loss-profile.mjs` and `e2e/datagram-connection-scaling.mjs`.
  ([docs/34](34-live-edge-forward-parity.md), [ROADMAP](../ROADMAP.md))
- **Firefox's H.264 `VideoEncoder` holds 15–20 frames back, whatever
  `latencyMode` says** — `realtime` is accepted and resolved, and changes
  nothing. Its `encodeQueueSize` stays at 0 meanwhile, so the queue gate
  never sees it: the frames are inside the codec. Telemetry: about 600 ms
  of encode latency on every Firefox web broadcast on Windows (156–162),
  1.4 s on Linux; Firefox 158 on Linux: 1.8–3 s at 720p30 for every
  profile, VP9 0.85–1 s, **VP8 21 ms**. A frame count (encodes minus
  outputs, less the queue) or the encode latency tells it; a camera
  switches family on either (docs/93 D31). Screens don't yet (`BUGS.md`).
  Playwright's Firefox build has no H.264 encoder at all, so it can't show
  this: use a stock Firefox with FFmpeg (puppeteer-core drives one over
  WebDriver BiDi). ([docs/93](93-room-cameras.md) D31, §9.1)
- **Firefox's `VideoEncoder` emits a malformed AVCC record** (bad reserved
  bits + a duplicated NALU-type byte); the viewer repairs it in
  `normalizeAvccExtradata` before configuring the decoder.
  ([docs/11](11-cross-browser-compatibility.md))
- **System audio is Chromium-only, and even there it needs the picker's
  checkbox** — the broadcaster always *requests* system audio (R15 graduated it
  to always-on), but the OS only shares it when the user ticks "Share audio" /
  "Share tab audio" in the share picker; there is no system-audio source on
  macOS/Linux screen shares (a **tab** share carries audio everywhere via
  internal mirroring — the reliable fallback), and Firefox lacks WebCodecs
  `AudioEncoder`/MSTP so it streams video-only. R24 surfaces this **browser-aware
  by feature detection** (`audioLaneSupported()`, never UA sniffing) as
  dismissible pre-start tips + reactive notes, and never gates the start path.
  A note **fires only where audio is achievable** — Firefox is told video-only
  up front, never nagged at runtime. ([docs/30](30-broadcaster-capture-audio-guidance.md))
- **A single-window share is the classic "frozen rectangle"** — it stops
  updating (or was never capturable) when the game goes exclusive-fullscreen or
  is alt-tabbed. Whole-screen is the recommended default for games; R24 nudges
  toward it whenever a `window` capture surface is detected
  (`displaySurface`, an advisory category only — never pipeline config).
  ([docs/30](30-broadcaster-capture-audio-guidance.md))
- **A WebTransport `ready` can stay pending forever, and nothing in the
  browser times it out.** A Firefox viewer opening a room link sometimes sat
  on a tile's "Connecting…" until a reload, while the relay logged nothing:
  no CONNECT ever reached it, so no handler ran and no telemetry hello was
  sent. A room opens about 1 + 5N sessions at once (control, then a
  primary and four stripe legs per tile), which is the likely trigger. Every
  web dial now goes through `dialWebTransport` (`transport/connection.ts`):
  5 s per attempt, then the attempt is closed and the dial starts over on a
  fresh session, for up to 30 s. These are the desktop engine's
  `DIAL_ATTEMPT_TIMEOUT` / `DIAL_TIMEOUT` (R65 IO5). Never `await wt.ready`
  bare on a new code path.

**Cross-browser (Safari / WebKit)**

- **WebKit has no `datagrams.writable`, only `datagrams.createWritable()`.**
  The spec deprecated the attribute. Chromium and Firefox still ship it, WebKit
  never did. Open every datagram writer through `openDatagramWriter()`
  (`transport/connection.ts`), which prefers `.writable` and falls back. Until
  2026-09-24 a Safari broadcast died at session setup ("undefined is not an
  object (evaluating 'e.datagrams.writable.getWriter')"). The same bug made the
  server picker's probe fail every relay and stopped Safari viewers from ever
  sending a TimeSync ping, which is why `timeSyncRttMs` was always null in the
  July Safari captures.
- **Safari honours `getDisplayMedia` only from inside the user-gesture
  handler.** Chromium grants ~5 s of transient activation. WebKit rejects a call
  made after the worker boot and relay connect with "getDisplayMedia must be
  called from a user gesture handler". `BroadcasterScreen.handleStart` opens the
  picker before its first `await` and hands the grant to the session
  (`createBroadcastSession(…, grant)`). Nothing may be awaited ahead of that
  call. Side effect: the picker opens while the relay connects, so an
  unreachable relay reports its error after the pick, not instead of it.
- The two fixes above were verified on desktop Safari 26.5.2 (2026-09-24): the
  broadcast went live against the local dev stack, on the R11 worker path
  (`broadcaster.worker` logged the publish connect).
- **Safari's `MediaStreamTrackProcessor` is worker-only** (`Exposed=DedicatedWorker`),
  and a `MediaStreamTrack` transfers into a worker. That is the opposite of
  Chrome on macOS (see the R11 entry in CLAUDE.md), so Safari passes the R11
  capability gate and broadcasts from the worker path.
- **Only the relay can tell a stream-path wedge from a static screen.** When
  WebKit stops taking stream bytes, datagrams keep arriving, and in resilient
  mode even the control sideband rides the (wedged) carrier. Screen capture is
  damage-driven, so a viewer without audio cannot tell "no video because
  wedged" from "no video because nothing moved". The relay can, because it
  handed out a keyframe and saw how many bytes that moved: it sends the
  `0x1E` VideoUndeliverable datagram and the viewer reconnects. Don't build a
  client heuristic for the no-audio case.
  ([docs/24](24-viewer-network-resilience.md#undeliverable-video-notice-finding-19-2026-11-06))
- **An old keyframe is not a wedged stream path.** The native encoders count
  their GOP in frames and capture is damage-driven, so after a static spell
  the first frames were deltas, with the last keyframe as old as the spell.
  The viewers' keyframe watchdog read "frames arriving, no keyframe for 8 s"
  and reconnected a healthy session each time a still desktop moved, and
  again and again on one that changed less than four times a second (over
  400 recorded reconnects, 2026-12). The watchdog now times only an unbroken
  run of frames and needs 120 deltas since the last keyframe
  (`KEYFRAME_STALL_MIN_DELTAS`, two of the longest GOPs), and the encoders
  allow at most 2 s of capture time between keyframes
  (`gawk-rust-core/crates/encode/src/idr_deadline.rs`). Judge starvation by
  what arrived, never by a timestamp's age alone.
- **A frameID comparison means nothing across a broadcaster restart, and a
  wedged viewer can't see the restart.** A new publisher session renumbers
  from 0 while the relay keeps its subscribers, so a viewer wedged across it
  holds only an old-run keyframe whose ID compares as "later" than every
  notice of the new run. A hub-side run marker doesn't help: keyframes don't
  carry it, and an edge hub's `generation` doesn't move when the origin's
  publisher restarts. The notice's `stalledMs` does: a held keyframe older
  than the stall can't make a notice stale (docs/24 D7).
  ([docs/24](24-viewer-network-resilience.md#undeliverable-video-notice-finding-19-2026-11-06))
- **A quic-go `Write` that returned is not proof that the bytes can be sent.**
  `SendStream.Write` returns once all but one packet's worth (~1.4 KB) is
  queued, so a fresh stream's prologue and first carrier record "succeed" on a
  connection with no flow-control credit at all. Judge deliverability by the
  `n` of a write too big to buffer (a keyframe), never by small writes
  returning. A related trap: at the default 500 ms GOP, a parked keyframe
  write is superseded before `KeyframeWriteTimeout` (1 s), and a superseded
  write never feeds the slow-keyframe eviction streak.
  ([docs/24](24-viewer-network-resilience.md#undeliverable-video-notice-finding-19-2026-11-06))

- **iCloud Private Relay stops Safari's WebTransport on any port.** Measured
  2026-12-29 on an iPhone (Safari 27.3.1): with Private Relay on, no session
  reached the relay on :4433, on Wi-Fi or on mobile data, and a third party's
  echo server on UDP :443 did not connect either; off, gawk connected at once.
  So moving the relay to 443 does not help. The dial isn't refused, it goes
  unanswered, and a page can't detect Private Relay, so a Safari connect
  unanswered for 5 s says where to turn it off (`lib/slowConnectHint.ts`).
  Only a transport that isn't WebTransport would work with it on.
- **Safari on iOS 27 shares the screen; Android browsers still don't.**
  iOS/iPadOS 27 brought `getDisplayMedia` to Safari (so to every iOS
  browser), and the web broadcaster streams from it. Chrome, Firefox and
  Samsung Internet on Android, and Safari before iOS 27, have no
  `getDisplayMedia` at all. Detect it on `navigator.mediaDevices` before
  offering a start, never by user agent; a missing `mediaDevices` (an
  insecure page, jsdom) is not a verdict. iOS Safari also has no Screen
  Orientation `lock()`, and on iPhone the Fullscreen API works on video
  elements only. ([reviews/mobile-touch-review.md](reviews/mobile-touch-review.md) F1, F2)
- **Safari shares the screen without sound, on iOS and macOS.** WebKit's
  `getDisplayMedia` drops the `audio` request without an error, so the grant
  just has no audio track (read in `MediaDevices.cpp` on WebKit's main branch,
  2026-12-29; not measured on a device). Nothing in the page can add it, so
  the copy says so. The iOS app captures sound.
- **An iPhone's silent mode mutes Web Audio** unless the page asks for
  `navigator.audioSession.type = 'playback'` (found on the owner's phone,
  2026-12-30: every stats counter healthy, no sound). But `'playback'` ends a
  live microphone track, by the Audio Session spec. Both live in
  `gawk-app/src/lib/audioSession.ts`: anything that plays through a new
  `AudioContext` takes `holdPlayback()`, and every microphone opens through
  `openMicrophone()`, never `getUserMedia` directly.

**Frontend UI**

- **Capture a small draggable on `pointerdown`, not after the drag
  threshold.** A fast drag leaves a 72 px face before the first
  `pointermove` arrives, so that move targets whatever is under it and the
  drag never starts. jsdom fires every event at the element it is given and
  hides this. ([docs/93](93-room-cameras.md) D28, CM10)
- **Chrome delivers nothing to a pointer-capture target with
  `pointer-events: none`.** A Focus face sits in a wrapper as large as the
  speaker's bubble that takes no events itself, so the stream under its
  corners stays clickable; capture goes on the pressed element, and the
  events still bubble to the wrapper's handlers. ([docs/93](93-room-cameras.md) D28, CM10)
- **A modal overlay must be portalled to `<body>`, never mounted where it is
  triggered.** `position: fixed` resolves against the nearest ancestor with a
  `transform`, `filter`, `backdrop-filter`, `perspective`, `contain` or
  `container-type` — not the viewport. The R37 server picker was opened from
  the landing chip, whose row is `position: absolute; transform:
  translateX(-50%)`, so the picker's full-screen scrim and centring layer
  collapsed to the chip's own ~78px box: a sliver of a panel pinned to the
  bottom of the page. Nothing in the panel's own CSS was wrong, and the two
  session-screen call sites rendered it correctly, which is what made it look
  like a panel bug rather than a mount-point bug. Portalled to `<body>` it also
  leaves every in-app stacking context, so it needs a z-index above all of them
  (the viewer's `.pseudoFullscreen` reaches 100), and the host must be
  `document.fullscreenElement ?? document.body` — the Fullscreen API paints
  only the fullscreen element's own subtree, and the viewer goes fullscreen on
  its root, so a `<body>` child would be invisible over a fullscreen stream.
  ([docs/40](40-relay-server-picker.md) §4.3)
- **A `ContextMenu` renders in its screen's `PortalHost`, never where it is
  opened.** It is placed in window coordinates with `position: fixed`, and
  the glass panels' `backdrop-filter` makes them its containing block: the
  People panel's row menu landed off screen, so Remove from call could not
  be reached. The body is no answer either, for the fullscreen reason above.
  Each screen that goes fullscreen names its root (a full-window box with no
  filter or transform) through `ui/portalHost.ts`; elsewhere the menu falls
  back to the body.
- **A full-screen centring layer stacked over a scrim eats every
  "click outside".** The dismiss handler sat on the scrim, but the transparent
  centring layer above it covered the same area and had none, so no click ever
  reached the scrim. One element that both dims and centres — closing only when
  the click's `target` is the element itself — has no such gap. Pair it with an
  Escape handler; neither substitutes for the other.
  ([docs/40](40-relay-server-picker.md) §4.3)

- **A bare element rule in `global.css` outranks every CSS-module `:hover`.**
  `button:hover:not(:disabled)` scores (0,2,1) — higher than a module's
  `.row:hover` at (0,2,0) — so the legacy base-button background bled into
  every production surface whose hover rule did not restate `background`:
  server-list rows, the landing "Start a stream" link, the broadcaster's
  "Sharing tips", the viewer's unmute prompt. Each rendered near-white text on
  the light-blue accent, unreadable. The `<Button>` primitive looked fine
  purely by accident — its rules also use `:not(:disabled)`, so they tie-break
  above the global one, which is why the damage looked like scattered
  one-off bugs instead of one rule. Fix: wrap a legacy global element rule in
  `:where()` so it carries zero specificity and any single class beats it.
  Don't chase it by adding `background` to each module hover.
  ([docs/10](10-production-ui.md))
- **An exit-animation class must come *after* the base rule that animates the
  same element**, not merely exist. `.panel` and `.panelOut` both score
  (0,1,0), so source order alone picks the winner: declared above `.panel`,
  the picker's `.panelOut` lost and the panel vanished instantly while the
  backdrop faded out behind it. Nothing in the DOM looked wrong — the class
  was applied, the `closing` flag flipped, the element unmounted on schedule.
  The only tell is `getComputedStyle(el).animationName` still naming the
  *enter* animation mid-exit, which is worth sampling whenever an exit
  animation "does not play". ([docs/40](40-relay-server-picker.md) §4.3)

- **Shift changes a digit's `KeyboardEvent.key`, and differently per
  layout**: Shift+2 is `@` on US and `"` on Nordic keyboards, so a
  `{ key: '2', shift: true }` shortcut never matched by `key`. `useHotkey`
  matches a Shift shortcut's digit by its number-row `code` (`Digit2`)
  instead. ([docs/90](90-room-stream-visibility.md) §8)

**Media pipeline**

- **A canvas player gets no free display wake lock — take one explicitly.**
  Browsers keep the screen awake only while an `HTMLMediaElement` plays video.
  Both gawk surfaces paint canvases instead (the viewer's WebCodecs → WebGL
  sink; the broadcaster's screen capture), so the OS sees an idle page and runs
  its normal idle timer: on macOS the display dims a few minutes in and then
  sleeps, mid-stream, **fullscreen included** — fullscreen has never controlled
  display sleep, so there is no fullscreen flag to look for. Both screens hold a
  `navigator.wakeLock` screen lock while live (`lib/useWakeLock.ts`). The trap
  when touching it: the UA **auto-releases the lock whenever the document is
  hidden and never re-acquires it**, so it must be re-requested on
  `visibilitychange` or one tab switch loses it for the rest of the stream.
- **Trust the actual `VideoFrame`, never `MediaStreamTrack.getSettings()`** —
  Chrome has been observed reporting one resolution while delivering frames
  at another. Configure encoders from the first real frame.
  ([docs/01](01-loopback-test.md))
- H.264 needs **even dimensions**; `getDisplayMedia` can hand out odd sizes
  on some DPI combos — round down to even before configuring the encoder.
- Constrain only `width` in `getDisplayMedia`; constraining both dimensions
  makes Chrome pillarbox ultrawide sources.
- WebCodecs: the **first chunk after `VideoDecoder.configure()` must be a
  keyframe**, and decoder configure/decode calls must be strictly ordered
  (promise-chain them).
- **A lost frame corrupts everything until the next keyframe — so the viewer
  freezes on a frameId gap.** Inter-frame coding means a delta whose reference
  was dropped decodes to visible garbage. Since R8 this freeze-on-gap policy
  lives in **one place** — the pure `transport/reorder-buffer.ts`, which merges
  reliable stream keyframes with datagram deltas by frameId and, on a
  non-contiguous *delta*, holds the last good frame (waits for the next
  keyframe) instead of decoding corruption. Consequences: the **500 ms GOP**
  (`keyframeIntervalMs`, cut from 2000) is what keeps that freeze short, and gap
  discards surface on the **"Awaiting keyframe"** / gap-resync stats — so those
  counters rising on Chrome during heavy motion is the fix working, not a
  decoder falling behind.
  ([docs/03](03-single-client-e2e.md), [docs/12](12-worker-and-reliable-keyframes.md))
- **Keyframes arrive hundreds of ms behind their own deltas — the reorder
  wait must cover *transfer* latency, not just reordering jitter (R10).**
  A ~236 KB keyframe is store-and-forwarded as one stream while its trailing
  deltas arrive instantly as datagrams; to a congested peer it was measured
  landing > 500 ms late. With `KEYFRAME_WAIT_MS` at 200 ms the held deltas
  expired first, so every GOP became keyframe-only ~2 fps playback — the
  telltale signature is **one gap resync per keyframe with zero reassembler
  drops**. The wait is now 1000 ms (bounded by `MAX_BUFFERED_FRAMES`).
  Relatedly, a subscriber whose keyframe stream *opens* fail persistently
  (exhausted stream credit — a zombie session that stopped reading streams)
  is now **evicted** after 10 consecutive failures with non-terminal close
  code 4001, so it reconnects if live and stops costing fan-out if dead.
  ([docs/14](14-viewer-render-performance.md))
- **An adaptive buffer can only be as deep as its estimator can measure.**
  R19's resilient playout controller clamps to `[150, 2000] ms`, but the
  arrival-jitter signal driving it came from a **fixed-range histogram**
  (500 ms, values past it clamp into the top bin), so the offset could never
  exceed **~534 ms** — the advertised upper half was dead, and the design doc
  had explicitly reasoned that the tracker "needs no changes". It survived
  design, implementation and a manual verification pass because every test
  fed the *controller* a synthetic jitter number instead of measuring one.
  The histogram's range and window are now part of `PlayoutProfile`, with a
  test asserting `quantileRangeMs >= maxMs` per profile. When a control law
  and its estimator are tuned in different files, check the estimator's
  dynamic range covers the law's envelope.
  ([docs/24](24-viewer-network-resilience.md))
- **A right-click menu is not a UI on a phone** — and a button that opens a
  popup needs two things jsdom will never tell you about. R19's "Resilient
  mode (mobile networks)" toggle lived only in the viewer's context menu,
  i.e. the feature built for phones was unreachable on phones; the fix is a
  visible "⋮" button in the control bar opening the *same* menu. Building it
  surfaced two browser-only traps. (1) **The opener is inside the
  outside-click handler's world**: the menu closes on any outside
  `pointerdown`, including the button's own, so the ensuing `click` re-opens
  what the pointerdown just closed and the button can never dismiss its own
  menu. A "was it open at pointerdown?" guard *passes in jsdom* — `fireEvent`
  runs inside `act`, which defers the flush — and fails in Chrome, which
  runs a microtask checkpoint between listeners. The menu now takes an
  `anchorRef` and excludes it from "outside": no race to time. (2)
  **Measuring an element mid-animation measures the animation**:
  `getBoundingClientRect()` on the menu returned its `scale(0.97)` opening
  frame, 3 % small, enough to drift it onto the button — and a fixed
  element's shrink-to-fit width depends on where you put it, so measuring at
  the requested position returns a squeezed size that then feeds the
  placement math. Measure the layout box (`offsetWidth`/`offsetHeight`) from
  a neutral corner, hidden until placed.
  ([docs/24](24-viewer-network-resilience.md))
- **A menu with no `max-height` grows off the bottom of the screen, and
  clamping its *position* does not save it.** Every milestone from R12 on
  added its viewer control to one flat context menu until the worst case was
  17 rows (~740 px at the touch row height) — past a phone's landscape
  viewport, with `Copy link`, `Terms of use` and `Leave` simply unreachable.
  The placement math looked correct and was: it floors `top` at the 8 px pad,
  which keeps the *head* on screen and says nothing about the tail. A menu
  needs a height bound and `overflow-y` as well as a position, and the bound
  has to feed the placement math — an unclamped `offsetHeight` sends a
  bottom-right anchor far off the top instead. Also: **a '✓' glued into a
  label string is not a state**, it is a changing accessible name; use
  `aria-checked` with the mark drawn from it in CSS, and keep the row's
  cost/reason line as `aria-describedby` so the name stays the label alone.
  ([docs/37](37-viewer-playback-presets.md))
- **A silently-dead publisher session holds its slot for up to the QUIC idle
  timeout (~30 s), and rejecting the broadcaster's own reclaim in that window
  killed live broadcasts.** The reclaim got 409 from its own zombie session,
  clients fell back to minting a new ID (the browser can't tell 409 from
  404), and the old broadcast — with every viewer — was GC'd mid-stream.
  Since 2026-07-18 a resume-token-bearing claim that completes its upgrade
  **supersedes** the incumbent instead ("newest publisher wins" — the
  same-pod counterpart of R17's lease force-take; deposed session gets close
  code 4004, `CloseCodePublisherSuperseded`); a malformed request that fails
  the upgrade still deposes nothing.
  ([docs/06](06-multi-broadcaster.md))
- **frameIds are uint32 serial numbers — every comparison must be wrap- and
  restart-aware, and moving keyframes off datagrams (R8) silently broke the
  restart path (R10).** The reassembler drops "late" deltas against a
  watermark that only keyframes could reset — but since R8 keyframes bypass
  it on streams, so a broadcaster restart (frameIds reset to 0, viewers stay
  connected) dropped *every* new-session delta as late for ~36 min: a 2 fps
  keyframe slideshow. Signature: "Dropped (late)" climbing at full frame
  rate, `keyframeWaitDrops` flat. Now: stream keyframes sync the watermark
  (`noteStreamKeyframe`), frameId comparisons use serial arithmetic
  (`wire.frameIdAhead`, handles uint32 rollover), and a serially-backwards
  keyframe triggers an immediate reorder resync (a grace wait there costs an
  extra GOP of freeze). ([docs/14](14-viewer-render-performance.md))
- **Keyframes go over a reliable uni stream; deltas stay on datagrams (R8).**
  A keyframe split into ~1200-byte datagrams is ruined by a single lost packet,
  and heavy-motion keyframes are large — so the broadcaster sends each keyframe
  (config prepended) over `createUnidirectionalStream()` and the relay
  **stores-and-forwards** it: it reads the whole keyframe into a bounded buffer
  (capped by `MaxKeyframeBytes`) *before* fanning out one uni stream per
  subscriber, which is what structurally decouples the publisher from any slow
  subscriber. A subscriber that stalls past `KeyframeWriteTimeout` is
  `CancelWrite`-ed and superseded by the newest keyframe (**≤1 in-flight per
  subscriber**) — "drops over stalls" at stream granularity. Only keyframes are
  reliable; making deltas reliable would reintroduce head-of-line blocking.
  ([docs/12](12-worker-and-reliable-keyframes.md))
- **`transferControlToOffscreen()` is one-shot and irreversible — so the viewer
  worker must outlive React's StrictMode remount (R8).** The production viewer
  runs its pipeline in a Web Worker and hands it the `<canvas>` via
  `transferControlToOffscreen()`; a second call on the same element throws, and
  a transferred canvas can't be reclaimed for a main-thread 2D context. So the
  worker + transfer are created **once for the life of the view** (reconnects
  happen *inside* the worker, reusing `ViewerSession`), and teardown is
  **deferred a macrotask** so StrictMode's synchronous unmount→remount reuses
  the same worker instead of trying to transfer twice. Worker support is probed
  with a **boot handshake before the transfer**, so an unsupported worker
  (e.g. no worker WebCodecs) falls back to the main-thread pipeline with the
  canvas still attached. ([docs/12](12-worker-and-reliable-keyframes.md))
- **Firefox's 2D-canvas `drawImage(VideoFrame)` is a synchronous CPU
  conversion — and on a shared viewer worker thread it starves everything
  else (R10).** When one thread runs the datagram reader, decoder feeding
  *and* rendering, a slow per-frame draw overflows the browser's small
  incoming-datagram queue (silent drops → "Dropped (incomplete)") and backs
  up decode (decoded fps < received fps). Hence two structural fixes: the
  worker renders through `createRenderSink()` — a **WebGL** textured-quad
  sink (2D fallback) wrapped in a **coalescing** sink that draws at most
  once per rAF tick, latest-frame-wins — and the WebTransport read loops run
  in a **nested transport worker** (`transport.worker.ts`, one per pipeline
  attempt behind the `ViewerTransport` seam) posting transferable buffers,
  so decode/render pressure can't reach the datagram queue at all.
  Consequence: "Rendered fps" reads ≈min(decoded fps, display Hz) — rendered
  *below* decoded under load is coalescing working, not frame loss. Every
  fallback here degrades silently, so the overlay shows the actual placement:
  "Renderer" / "Pipeline" / "Transport" read **WebGL / Worker / Worker** on
  the fast path (— / Main thread / In-process on the no-worker fallback).
  ([docs/14](14-viewer-render-performance.md))
- **Every worker has its own `performance.timeOrigin` (its creation moment) —
  a `performance.now()` reading is meaningless in another worker.** Field bug
  (2026-07-19): the TimeSync offset is measured inside the *nested transport
  worker*, but capture→render latency applied it to the *viewer worker's*
  `now()`. Identical origins on first connect masked it; any mid-view
  reconnect (resilient-mode toggle, 4002 rollout drain, auto-reconnect)
  spawns a fresh transport worker minutes after the viewer worker, and the
  latency row inflated by exactly that age gap (~3 min after ~3 min of
  watching). `TimeSyncStats` now carries `timeOriginMs` and consumers rebase
  onto the sample's clock domain before applying the offset. When timing data
  crosses a worker boundary, ship its `timeOrigin` with it.
  ([docs/15](15-viewer-live-edge.md))
- **Transferring a `MediaStreamTrack` detaches it — the broadcast worker gets
  a *clone*, the original stays for the preview (R11).** The broadcaster
  pipeline runs in a Web Worker fed by a transferred `track.clone()` (MSTP is
  created *in the worker* — transferring `processor.readable` instead would
  keep piping every frame through the main-thread realm, defeating the
  split). `getDisplayMedia` itself must stay on main (window scope + user
  gesture), and transferability is probed **before** committing to the worker
  path by postMessage-ing a dummy `canvas.captureStream()` track —
  non-transferable types throw `DataCloneError` *synchronously on the
  sender*, no roundtrip needed. Firefox lands on the untouched main-thread
  pipeline via the same boot-handshake fallback as the viewer; the overlay's
  broadcaster "Pipeline" row shows which path is live and, on the main
  thread, which gate rejected the worker (`Main thread — MediaStreamTrackProcessor
  unavailable in worker scope`; the same `pipelineFallbackReason` rides
  Copy diagnostics).
  ([docs/16](16-broadcaster-worker-offload.md))
- **Chrome on macOS exposes MSTP on `Window` only — worker scope has no
  `MediaStreamTrackProcessor`, no `MediaStreamTrackGenerator`, and no
  `MediaStreamTrack` at all**, so the broadcaster's worker offload can never
  engage there and `probeTrackTransfer` throws `DataCloneError` for the same
  underlying reason (the whole breakout-box + transferable-track surface is
  off). Measured on Chrome 150 / macOS, 2026-08-20, in both module and classic
  dedicated workers; `VideoEncoder`, `VideoDecoder`, `WebTransport` and
  `OffscreenCanvas` are all present there, so a "worker capability" check that
  stops at those reads healthy and tells you nothing. This is the exact
  inverse of what the spec assumes, so **probe the capability, don't infer it
  from the spec or from another platform**. The *viewer's* offload is
  unaffected — it needs only `OffscreenCanvas` +
  `transferControlToOffscreen` + a worker-scope `VideoDecoder`, all present.
  The broadcaster overlay's "Pipeline" row names this as the reason
  (`Main thread — MediaStreamTrackProcessor unavailable in worker scope`),
  so a regression on another platform is a one-glance read, not a probe
  session. ([docs/16](16-broadcaster-worker-offload.md))
- **`isConfigSupported({hardwareAcceleration: 'prefer-hardware'})` answering
  `supported: true` is Chromium's hardware commitment** — the spec has no
  "require hardware", but Chromium returns false when it can't do HW, which
  is what makes the R13 probe matrix (and its "hardware only" mode)
  meaningful. The probe stays *advisory*: the live `configure()` result wins,
  and the overlay's "Encode mode" row shows the runtime truth — picker
  badges are predictions, not guarantees.
  ([docs/18](18-advanced-broadcaster-settings.md))
- **`isConfigSupported` is not free on Chrome — never fire probes
  unbounded.** Every *pending* call holds a real encoder instance (software
  probes at 4K allocate full encoder contexts), so requesting the
  broadcaster surface's ~170 matrix combos in parallel OOM-crashed the tab.
  `EncoderSupportProber` gates all probes through a fixed slot pool
  (`MAX_CONCURRENT_PROBES`, 4) and the per-codec matrices only probe once
  the settings panel opens — route any new probe callers through the
  prober, never `VideoEncoder.isConfigSupported` directly in a loop.
  ([docs/18](18-advanced-broadcaster-settings.md))
- **Track-clone constraints are per-track and must be applied worker-side
  (R13).** Capture alignment (`track.applyConstraints` on the sticky
  resolution/fps target) lands on whichever track feeds MSTP: the
  transferred clone inside the broadcast worker, or the original on the
  main-thread path. Constraining the main-thread original does nothing for
  a worker session — clones hold independent constraints (that's also why
  the preview stays native). And the probe matrix refines from real frame
  dims **upward only**: re-probing at our own constrained dims would feed
  the ceiling its own output (constrain → smaller frames → lower ceiling →
  constrain…). ([docs/18](18-advanced-broadcaster-settings.md))
- **An AVCC length prefix can be byte-identical to an Annex-B start code** —
  a 4-byte length prefix for any 256–511-byte NAL is `00 00 01 xx`, so a
  per-frame "does it start with a start code?" sniff will misparse real AVCC
  frames (the muxer fixture's frame 16 is exactly that). Decide the wire
  format at keyframes — avcC-bearing config ⇒ AVCC, leading start code with
  in-band SPS/PPS ⇒ Annex-B — and keep it sticky for the deltas.
  ([docs/27](27-ios-mse-fullscreen.md))
- **An fMP4 sample's declared duration must be the interval to its SUCCESSOR,
  not from its predecessor** — otherwise every cadence increase leaves a hole
  exactly that big in the buffered timeline, and a live stream's cadence is never
  constant (a reorder-gap resync discards a GOP and jumps ~33 ms → ~500 ms). It
  costs one frame of lookahead. Constant-cadence fixtures cannot catch this: the
  forward and backward intervals are equal there, which is why it shipped twice.
  ([docs/27](27-ios-mse-fullscreen.md))
- **A bounded append queue behind ManagedMediaSource's `streaming` pacing
  manufactures holes** — MMS stops asking for data while a paused element has
  buffer ahead, the live stream keeps coming, and whatever the queue sheds is a
  gap between the last appended frame and the resume keyframe. Treat the resume
  as a discontinuity (seek into the newest range, trim the older ones), and trim
  each SourceBuffer at **its own** newest range start: `remove()` extends to the
  next random access point, so a video trim ending mid-GOP deletes the rest of
  that GOP. ([docs/27](27-ios-mse-fullscreen.md))
- **An MSE SourceBuffer that never receives its init segment can block the whole
  MediaSource** — Chromium's demuxer waits for every added buffer's init segment
  before reporting metadata, so video appended alongside an unfed audio buffer
  never becomes playable and `play()` returns a promise that can never resolve
  (this hung a CI run for six minutes; `play()` resolves only when playback
  *begins*, so always race it against a timeout in a test harness). Other
  implementations treat a track-less buffer as absent and play video regardless —
  so a watchdog for this must act on the observable symptom (video appended, still
  no metadata and no buffered range), never on the proxy "the other track is
  quiet", or it destroys working presentations on the forgiving implementations.
  ([docs/27](27-ios-mse-fullscreen.md))
- **All of an MSE MediaSource's SourceBuffers must be added before the first init
  segment is appended** — Chromium's demuxer accepts new IDs only while
  initializing and throws `QuotaExceededError` ("reached the limit of SourceBuffer
  objects") afterwards. So create the buffer from its **mime** as soon as the
  track is known, and withhold only the init *segment* until you have bytes for
  it; a track's buffer existing and a track's init being appended are two
  different things worth tracking separately.
  ([docs/27](27-ios-mse-fullscreen.md))
- **`ManagedMediaSource.streaming` must never gate the *first* appends** — MMS
  sets it when the element needs more data, and an element that has never been
  given an init segment needs nothing (`buffered` empty, `readyState` 0). Park
  priming behind it and neither side moves: the source stays open, no append is
  ever attempted, no error is ever raised, and on iPhone the native fullscreen
  tier silently disappears for the whole session because `webkitEnterFullscreen`
  requires `HAVE_METADATA`. Prime through the park; pace only a fed element.
  ([docs/27](27-ios-mse-fullscreen.md))
- **A segment stream whose init segment is emitted once per session cannot
  tolerate a sink that comes and goes** — the R22 worker muxer survives
  reconnects and never re-emits its init, so unregistering the main-thread sink
  on a status change (a reconnect) can lose that one segment, after which every
  media segment is dropped for want of it. Silently, permanently. Tie such a
  sink's lifetime to its consumer, not to connection state.
  ([docs/27](27-ios-mse-fullscreen.md))
- **iOS refuses Opus in MP4 through ManagedMediaSource** — measured on iOS 18.7 /
  Safari 26.5.2: `isTypeSupported('audio/mp4; codecs="opus"')` is false, even
  though WebKit 17 added Opus-in-MP4 for file playback and Chrome's MSE accepts
  it. AAC-LC (`mp4a.40.2`), the codec Apple's own HLS mandates, is the fallback —
  which for a WebCodecs pipeline means transcoding the decoded PCM.
  ([docs/27](27-ios-mse-fullscreen.md))
- **A live MSE presentation must set `duration = Infinity`** — otherwise MSE
  keeps raising duration to the newest appended end timestamp, and two things
  break: the native player draws a finite scrub bar instead of the LIVE badge,
  and "the playhead reached the buffered end" becomes indistinguishable from
  "the media ended". **WebKit resolves that by pausing and firing `ended` on an
  MSE buffer underrun, where Chromium stalls and resumes** — so on iPhone every
  hiccup killed playback until the user tapped play, and no Chrome-based CI
  could see it. Set it in the `sourceopen` handler: the setter throws unless
  readyState is `open` with no SourceBuffer updating.
  ([docs/27](27-ios-mse-fullscreen.md))
- **`HTMLMediaElement.buffered` is the INTERSECTION of the SourceBuffers'
  ranges** — so with a muxed audio track, a hole in audio is a hole in playback
  and stalls the *video* the native player is showing. Hence one packet of
  lookahead in the audio muxer (a sample's declared duration must be the real
  interval to its successor, which also lets a lost datagram be absorbed by
  stretching the preceding sample over the gap), and hence the audio
  SourceBuffer is created on the first audio *sample*, never when its config
  arrives — an audio track with no samples empties the intersection.
  ([docs/27](27-ios-mse-fullscreen.md))
- **WebCodecs is `[SecureContext]`, and `about:blank` is not one** — an e2e page
  loaded via `about:blank` has `AudioEncoder`/`VideoEncoder` undefined (while
  non-gated APIs like `AudioData` and `MediaSource` are present, so it looks
  like a codec-support problem rather than an origin problem). Serve the page
  from a `localhost` origin — the `--muxer-check` harness fulfills one
  intercepted request in memory rather than starting a server.
  ([docs/27](27-ios-mse-fullscreen.md))
- **iPhone has no Element Fullscreen API** — `Element.requestFullscreen`
  ships on iPadOS (16.4+) but not iPhone, in every iOS browser (all WebKit),
  so an optional-chained call is a silent no-op there. The only native
  fullscreen is `HTMLVideoElement.webkitEnterFullscreen()`: it needs a user
  gesture and a video with loaded media (hence the pre-armed hidden
  `<video>` — since R22 fed by a worker-side fMP4 muxer through
  `ManagedMediaSource`, after R16's MediaStream tee proved the native player
  renders locally generated tracks black), it does **not** fire
  `fullscreenchange` (track `webkitbeginfullscreen`/`webkitendfullscreen`
  instead), and **`display: none` on the video breaks it** — hide by
  size/position. ([docs/21](21-ios-video-fullscreen.md))
- **One pipeline, one pacing schedule.** The reorder buffer's release gate and
  the paced sink's display target must derive from the *same* baseline. R15
  moved the display target onto the audio playhead and left the release gate
  on the arrival baseline; the difference (audio's jitter buffer + output
  latency) landed every frame in `PacedPresentationSink` long before its slot,
  and the sink drops the **oldest** past `MAX_HELD_FRAMES` — so it discarded
  each frame just as it came due. Total video freeze, the instant audio
  started. Video is now the master outright: both ends read the arrival
  baseline, av-sync exports no video-side lever at all, and audio aligns to
  video. ([docs/20](20-system-audio.md) field findings 2 + 4)
- **Audio alignment is a start-time decision, not a buffering one.** The
  AudioWorklet consumes exactly `sampleRate` samples per second at 1×, so once
  playback has begun, holding chunks longer changes queue *depth* and nothing
  else — it cannot change when a given sample is heard. Lip sync is therefore
  set by *when playback starts* (hold the first chunk until the video
  presentation schedule says it is due), and everything after it is a **rate**
  problem: drift is absorbed by a sub-audible ±0.4% playback trim, never a
  step or a skip. ([docs/20](20-system-audio.md) field finding 4)
- **A control loop's metric must measure where the user is, and stop reading
  when it stops measuring.** Because alignment is a start-time decision (above)
  and the drift trim integrates away from it, `avSkewMs` is not a diagnostic —
  it is the *only* thing deciding where audio ends up on a long session. Two
  ways that bit. (1) It compared video against the AudioWorklet's playhead,
  which is the sample being *written*; the speaker plays it `outputLatency`
  later, so a perfectly synced stream read `−outputLatency` and the trim
  dutifully drove that to zero — walking audio 100 ms late on a 120 ms device
  and 280 ms on a 300 ms one, with the overlay showing ~0 the whole way. Measure
  at the listener (`getOutputTimestamp()` gives the audible position *and* when
  it is audible, as one measurement). (2) The skew is written only where a frame
  is *presented* but read on the stats tick, so a throttled tab (`renderedFps: 0`
  while audio plays on) fed the trim a frozen number open-loop; a stale sample
  now reads null instead. ([docs/20](20-system-audio.md) field finding 13)
- **A metric that means two things means nothing.** `avSkewMs` was read in the
  thousands on long sessions while audio sounded fine, and three findings argued
  over the number, because one subtraction was being asked to report both "audio
  is offset from video" (lip sync, actionable) and "the audio timeline is losing
  ground" (starvation debt, which collapses the moment audio recovers). The
  arithmetic is identical; only the companion signal separates them. The viewer
  now reports **Playhead advance** — how far the audio playhead moved against
  the wall clock over the last second — beside the skew: `1.000×` with a skew is
  lip sync, `0.934×` with a skew is debt still being accrued (and 0.934×
  reproduces the field capture's 1986 ms over 30 s exactly). Deliberately
  reported, never used to suppress the skew — when audio really has fallen
  behind, that reading is true. ([docs/20](20-system-audio.md) field
  finding 12)
- **Don't smooth a measurement you were handed exactly.** The same metric's
  mapping low-passed each 4 Hz playhead report toward its own prediction at
  20 ms/s. A playhead that moves in jumps — a buffer skipping a hole, a re-prime
  resuming at live — outruns that cap, so the smoothing traded bounded input
  jitter for an unbounded one-directional bias, and a snap threshold had already
  been bolted on to paper over the worst of it. Anchor on the measurement;
  smooth the *output* if anything. Related: bound how far an estimator will
  extrapolate — at 1500 ms against a 4 Hz reporter this one could invent 1.5 s
  of skew out of an assumption. ([docs/20](20-system-audio.md) field
  finding 12)
- **Stamp both media at the same pipeline stage.** Video is stamped at capture
  arrival, before encode; audio's shared-clock anchor was pinned in the *encoder
  output* callback, so MSTP delivery + Opus algorithmic delay + queueing + the
  one-shot `configure()` init were written into every audio timestamp for the
  session. Nothing downstream can see it — those timestamps *are* the reference
  the two media are compared against, so `avSkewMs` reads a clean zero while lip
  sync is wrong. ([docs/20](20-system-audio.md) field finding 13)
- **A drop policy and a concealment policy can cancel each other out.** R15's
  audio buffer dropped an incoming chunk on overflow *without* advancing its
  expected-timestamp cursor, so the run of drops came back as a hole — which
  the gap branch then filled with exactly as much synthesized silence,
  re-adding the depth the drop existed to shed. Overflow-dropping could
  therefore never lower the depth, only convert audio into silence: on Safari
  the buffer latched at the ceiling and served **74 % overflow drops against
  zero packet loss** (received == decoded), ~25 % real audio and ~75 % silence.
  Two symptoms that cannot both be true — overflow drops climbing *and*
  underruns climbing — are the signature. ([docs/20](20-system-audio.md)
  field finding 8)
- **A depth estimate credited down at 4 Hz is stale by 250 ms** — more than the
  200 ms of overflow slack it was being compared against, so a healthy
  real-time producer feeding a real-time sink cleared the ceiling near the end
  of every report window and dropped audio ~46×/s. Extrapolate a known-rate
  drain between reports. ([docs/20](20-system-audio.md) field finding 8)
- **Don't shadow a queue you don't own — make its owner report it.** R15's
  audio buffer maintained its own count of what the AudioWorklet held, from
  deliveries and drain deltas. A shadow cannot audit itself, and it drifted for
  three different reasons across two findings (undelivered chunks while the node
  booted; an assumed context sample rate; a suspended context that stopped
  reporting), each time latching the buffer above its overflow ceiling with no
  way back. The worklet now reports its own depth in **content ms** (each
  chunk's `frameCount / sampleRate`, so the context's rate cannot enter the
  accounting), and a cumulative counter on each side reconciles the chunks
  in flight when the report was generated.
  ([docs/20](20-system-audio.md) field findings 7 + 8)
- **An AudioContext does not have to run at the rate you asked for** — macOS
  hands back the device rate (44.1 kHz is routine) for 48 kHz content, and a
  browser may reject the `sampleRate` option outright. Playing one source sample
  per output frame there is 8.8 % slow and a semitone low, *and* under-drains
  the queue by 8 %/s. Always read `ctx.sampleRate` back; the worklet's read rate
  is `content ÷ context`, with the drift trim multiplying it (the fractional
  resampler is already there for the trim — the bug is hardcoding its base
  to 1). ([docs/20](20-system-audio.md) field finding 8)
- **A jitter-buffer target that is only a ceiling is not a jitter buffer** —
  R15's audio buffer enforced its 40–150 ms target on overflow but forwarded
  every chunk to the worklet on arrival, so the sink played at ~0 ms depth and
  any jitter ran it dry (zero is a reflecting barrier: underruns discard time
  that can never be won back). The target must be a **floor**: prime to it
  before playing, rebuild it after a genuine dry spell.
  ([docs/20](20-system-audio.md) field finding 3)
- **`getDisplayMedia` audio is all-or-nothing, not best-effort** — if the
  browser cannot start a system-audio source it rejects the **whole**
  request with `NotReadableError: Could not start audio source`, taking video
  down with it; it does *not* degrade to a video-only grant. Two independent
  failure classes, and the exception is identical for both: **platform** (no
  loopback path at all — Linux and macOS screen/window shares) and **device
  state** (Windows *can* capture system audio, and still fails when the
  default output endpoint won't open for loopback — exclusive-mode holders,
  disconnected/asleep endpoints, some virtual devices). **Tab audio uses
  Chrome's internal mirroring path, not OS loopback, so it works where system
  audio doesn't** — it's the discriminator when triaging, and the fallback
  when capturing. `capture.ts` retries once without audio, but that retry
  needs its own transient activation, which the seconds spent in the picker
  have usually already spent — so a failed first start is the common landing
  spot. Since audio became unconditional (2026-07-23) the refusal is
  **remembered for the rest of the page session**, so simply starting again
  broadcasts video-only; a reload retries audio, because the device-state
  class of failure is transient.
  ([docs/20](20-system-audio.md) field finding 1 + Graduation)
- **~1200-byte safe datagram payload** drives the chunking design — don't
  assume larger datagrams survive the path.
- **Raising the QUIC idle timeout does not keep idle viewers alive** — the
  effective timeout is the min of both endpoints' advertised values and
  browsers advertise ~30s. The server-side keepalive (`-keepalive-period`)
  is the mechanism. ([docs/05](05-resilience-deploy.md))
- **Any repeated relay datagram is a keepalive, so keep re-announce bursts
  tight.** Datagrams are ack-eliciting: the `DeliveryAck` (0x0C) re-announce
  covers only the startup race (4 × 150 ms), and repeats spread over seconds
  would hold an idle connection past `-max-idle-timeout` on their own.
  `TestIdleSubscriberTimesOutWithoutKeepalive` guards it.
  ([docs/26](26-relay-dvr-buffer.md))
- **The viewer-count pump must keep emitting while the publisher is away.**
  Viewers stay attached through the grace period, and `ViewerCount` is then
  the only app-layer traffic they get; skip away publishers in
  `PumpViewerCounts` and a client can no longer tell "my session died
  silently" from "the broadcaster stepped away".
  ([docs/23](23-live-viewer-count.md))
- **A connected publisher is not necessarily a sending one.** A broadcaster
  tab in the background keeps its QUIC session alive (keepalives are
  answered by the browser's network process, not by the page's JavaScript)
  while its capture and encoder are stalled — on the macOS main-thread
  path a hidden tab's frames simply stop. Until 2026-09-06 that was "live"
  to the relay for as long as the tab existed: a slot held, a black room
  tile marked live, five hours measured. Liveness now has a datagram input
  (`-publisher-stall-timeout`, docs/06 revision 2026-09-06): away after
  90 s with no datagram at all — TimeSync and ClockMapping count, so a
  paused game or a static screen stays live and only a frozen page reads
  as away — and ended at the broadcast grace only with the opt-in
  `-publisher-stall-ends`. Do not shorten the timeout below ~90 s: Chrome
  wakes a tab hidden for more than five minutes once a minute, and a
  shorter value makes such a tab flap. When a "live" tile is black, read
  `publisherStalled` on `/statusz` before suspecting the viewer.
- **The same min-of-both rule bounds every in-cluster transient, and a
  cross-pod accounting assertion has to wait longer than that bound.** The
  edge dialer advertises `edgeIdleTimeout` (4 s) with 1 s keepalives, so an
  origin↔edge session that loses its keepalives to a stalled runner is dead
  on *both* ends within ~4 s and re-dialled after a jittered backoff of up to
  2 s — a dip (or, for a session the origin upgraded but the edge abandoned,
  a ghost) in the origin's `EdgeSessions` that can outlast a short window
  while every pod is healthy. `TestMultiPodEdgePullE2E` gave that accounting
  5 s and failed once in CI (2026-09-05, PR #302) with a message that named
  no numbers; 25 local runs under `-race` and 30 under CI-like contention
  never reproduced it. Cross-pod accounting waits now use
  `waitForCascade` (`cascadeSettleBudget`, 15 s — twice the worst single
  transient, inside the tests' 30 s contexts) and fail *with* the last
  observed figures from both pods. Don't shorten it back to "it's usually
  instant". ([docs/22](22-relay-scale-out.md) Decision 10)
- **Hardware encoders don't surface backpressure via `encodeQueueSize`** —
  they drain frames without the queue growing past R4's `> 2` threshold, so
  the encode-queue rejection signal (auto-fallback's sole trigger) under-fires
  on the hardware path the gaming PC uses. Low fps there is usually
  source-limited, not encoder strain (encoder queue stays 0–2, `Dropped
  (source)` flat). Reproduce real backpressure with DevTools CPU throttling,
  which forces the software encode path.
  ([docs/09](09-automatic-fallback.md))

**Native Linux broadcaster (R14)**

*The Go app these entries were learned on (`gawk-broadcast/`) was removed on
2026-10-08 (R56 LX9, [docs/58](58-linux-desktop-broadcaster.md) D15); Linux
now ships from `gawk-broadcast-desktop`. Entries naming its code or files are
historical. They stay because the Rust Linux shell rebuilt the same layer
(docs/58's lessons ledger marks which ones apply there), and the `mpegts`
entries still describe code `gawk-pubsim` runs (now
`gawk-server/internal/pubsim/mpegts`).*

- **The browser cannot hardware-encode on Linux — don't go flag-hunting.**
  WebCodecs `VideoEncoder` HW encode ships on Windows/macOS/Android only
  (Linux gets HW *decode*), Chromium's own VA-API doc disclaims Linux, and
  on NVIDIA it's impossible in principle: Chromium's Linux encode path is
  VA-API only and `nvidia-vaapi-driver` is decode-only by design. That gap
  is the entire reason `gawk-broadcast/` exists.
  ([docs/19](19-linux-native-broadcaster.md))
- **`gawk-broadcast` is the *only* Annex-B publisher — and the only thing
  exercising the viewer's Annex-B branch.** It emits raw Annex-B with
  **empty DecoderConfig extradata** and builds no avcC record; with no avcC
  (`0x01`-led) extradata the viewer (`viewer.ts`) configures the decoder
  without a `description`, i.e. as Annex-B. The format comes from the config,
  never from sniffing the frame (see the AVCC-prefix gotcha). The browser
  broadcaster always sends AVCC, so a
  regression there breaks native broadcasts while browser ones stay green.
  ([docs/19](19-linux-native-broadcaster.md))
- **`h264parse config-interval=-1` is load-bearing, not cosmetic.** Empty
  extradata means a late joiner primed with the relay's cached keyframe can
  only decode if SPS/PPS travel *inside* the keyframe AU. Drop the flag and
  late joiners see nothing while everyone already watching is fine.
  ([docs/19](19-linux-native-broadcaster.md))
- **Don't gate the native broadcaster on Wayland** — the XDG ScreenCast
  portal works on X11 GNOME sessions too. Gate on the portal call
  succeeding, never on the session type.
  ([docs/19](19-linux-native-broadcaster.md))
- **A Gio widget that animates on a state it never leaves free-runs the
  window.** `gioui.org/x`'s `component.TextField` executed an
  `op.InvalidateCmd` on *every* frame a field held text, so the native
  broadcaster's GUI redrew at the compositor's rate from launch and burned
  20–30 % CPU sitting idle. It hid twice over: the fields are pre-filled from
  the saved config (a fresh config doesn't reproduce it) and the settings panel
  is laid out disabled while live, where a zero `input.Source` swallows the
  invalidate — so it vanished exactly when someone was watching for it. The GUI
  now draws its own text fields and the dependency is gone. Guard the property,
  not the symptom: assert an idle window schedules no already-due wakeups
  (`cmd/gawk-broadcast-gui/main_test.go`), never a CPU threshold.
  ([docs/19](19-linux-native-broadcaster.md))
- **`vah264enc` ignores a `cpb-size` shorter than half a second, and its
  `bitrate` is the target, not the ceiling.** In VBR the element's maximum is
  `bitrate * 100 / target-percentage`; a `cpb-size` (kbit) under half that
  maximum is dropped for the two-second default with only an INFO log. Pass
  75 % of the upload cap as `bitrate`, never the cap: until 2026-12-30 we
  passed the cap, and 8 Mbps allowed about 10.7. Read from GStreamer 1.24, 1.26 and main (`_calculate_bitrate_hrd`,
  `_ensure_rate_control`). ([docs/58](58-linux-desktop-broadcaster.md) D5)
- **`pipewiregrab` is NOT in mainline FFmpeg** — it's an unmerged patchset
  carried downstream by Jami; mainline ffmpeg has no PipeWire input at all.
  This is why capture is a GStreamer subprocess. Don't re-propose it
  without verifying it actually merged.
  ([docs/19](19-linux-native-broadcaster.md))
- **The Opus-in-MPEG-TS control header begins `7F E0`, not `FF E0`.** The
  mapping spec's 11-bit prefix holds the value `0x3FF`, which is *ten* ones —
  so an 11-bit field carrying it is one zero bit followed by ten ones, and the
  first byte is `0x7F`. A demuxer that syncs on `0xFF` finds nothing, ever.
  Measured on real muxer output, and pinned by the committed fixture in
  `gawk-server/internal/pubsim/mpegts/testdata/`. Also: GStreamer writes one Opus
  access unit per PES, ffmpeg batches five — the format permits both, so parse
  a loop. ([docs/28](28-native-broadcaster-audio.md))
- **A muxer's audio cadence follows the *declared* caps framerate, not actual
  frame arrival.** `mpegtsmux` is `GstAggregator`-based and aggregates against
  a clock deadline derived from the pipeline's declared latency. Starve the
  video pad for 4.6 s with 30 fps caps and audio keeps flowing every 20 ms;
  declare `framerate=1/5` and the same starvation clumps audio into 5-second
  bursts, because one video frame interval *is* the pipeline's latency. This
  is a second, non-obvious reason `BuildPipeline` pins `framerate=<fps>/1` on
  the encoder caps — docs/19 added it for rate control, and audio smoothness
  on a motionless screen rides on it too.
  ([docs/28](28-native-broadcaster-audio.md))
- **One PTS anchor maps both media in the native broadcaster, and splitting it
  is an invisible lip-sync bug.** Audio and video come out of one `mpegtsmux`
  on one pipeline running time, so one `ptsAnchor` maps both with one affine
  function and the relative A/V skew is zero *by construction*. Give audio its
  own anchor — which looks tidier — and it ships a constant
  (video path latency − audio path latency) offset that no viewer instrument
  can detect or remove. `TestOneAnchorStampsBothMedia` exists to fail that
  refactor; note that it has to script the clock, because a fixture delivered
  in bulk makes arrival effectively constant and collapses both media onto it,
  which would let a split anchor pass.
  ([docs/28](28-native-broadcaster-audio.md))
- **Notifications must be critical urgency or the broadcaster never sees
  them** — KDE's portal inhibits normal notifications *while screen
  casting*, so the act of broadcasting suppresses exactly the notifications
  a fullscreen broadcaster needs. Failures use critical; going live doesn't.
  ([docs/19](19-linux-native-broadcaster.md))
- **The viewer count is relay-pushed and eventually-consistent (~1–2 s)** —
  since R18 (2026-07-18) both broadcasters and every viewer show a live
  "N watching" figure over a new relay-originated `ViewerCount` datagram
  (0x0B). It is only ever trusted from a relay peer: a broadcaster-sent
  count is dropped (spoof guard), and in cluster mode edges report their
  local count up while the origin fans the global total down — edge
  sessions themselves are never counted.
  ([docs/23](23-live-viewer-count.md))
- **`pipewiresrc` can die with `stream error: unhandled format` — that's
  capture, not the encoder.** The compositor's chosen screencast format
  sometimes can't be mapped onto the downstream caps (DMA-BUF modifier/DRM-caps
  skew, 10-bit HDR desktops). The live start walks a three-rung capture ladder
  per encoder (rate-capped zero-copy — `max-framerate` asked of the
  compositor — then free negotiation, then system-memory pinned
  `video/x-raw`) before advancing the cascade, and an all-pipewiresrc failure
  reports as `ErrCaptureFormat`, never "no hardware encoder". Diagnose with
  `GST_DEBUG=pipewire*:5` (the child inherits env).
  ([docs/19](19-linux-native-broadcaster.md))
- **The same death *mid-broadcast* rebuilds the pipeline instead of ending
  the broadcast** — a window's screencast format is renegotiated when it
  resizes, changes output or hands over its surface, and until 2026-08-01
  that killed a working stream outright (the ladder only ever ran at start).
  A rebuild reuses the portal grant (no second picker), keeps the relay
  session, frameId space and the frame/audio channels, and walks the whole
  ladder from the encoder that was working — so a stack whose DMA-BUF
  negotiation has gone bad converges on system-memory capture by itself. The
  bound is a *rate* — 60 rebuilds per 30 s — because the thing worth refusing
  is a hot loop, not a stream that recovers now and then for hours; and it is
  counted (`captureRestarts`), since the viewer's only symptom is a freeze
  ending on the next keyframe.
  ([docs/39](39-linux-app-sharing.md) D2)
- **`mpegts.AU.Data` aliases the demuxer's buffer — clone before it outlives
  the callback.** A frame handed to the channel un-cloned is rewritten by
  the AUs demuxed behind it: in the field this meant clean debug dumps (both
  taps read the bytes while still valid) but a black viewer — the SPS parse
  ran on recycled bytes, so no DecoderConfig was ever derived, and an
  unconfigured `VideoDecoder` swallows chunks with zero errors. Motion
  scrambled queued frames to reference soup; a static screen (drained
  channel) stayed sharp. `-race` catches it outright.
  ([docs/19](19-linux-native-broadcaster.md))
- **Gio has no window-icon API on Linux; `app.ID` is the whole mechanism.**
  The desktop resolves the icon from the Wayland `app_id` / X11 class hint
  through a desktop entry of the same name, so `gioui.org/app.ID`, the
  entry's file name, its `Icon=` and `StartupWMClass=` and the hicolor icon
  file name must all be identical — a mismatch in any one shows the stock
  icon with no error anywhere. Gio's default ID is the binary's basename,
  so a renamed binary used to change the window's identity. Set it in the
  main package's `init`, not `-ldflags -X` (a plain `go build` must ship it
  too). ([docs/53](53-app-icons.md) D3)
- **A notification naming an icon the theme cannot resolve shows no icon at
  all**, not a stock one — the notifier looks the app icon up in the XDG
  data dirs first and falls back to `video-display`.
  ([docs/53](53-app-icons.md) D5)

**Native Windows broadcaster (R34)**

- **Stock `wtransport` 0.7.1 cannot interop with quic-go** — four defects,
  every one invisible to unit tests: rejected-CONNECT status discarded,
  HashMap headers randomly ordering pseudo-headers after fields (a
  coin-flip H3_MESSAGE_ERROR), unknown H3 frames treated as violations
  (GOAWAY killed shutdown), and close-code capsules split across DATA
  frames silently skipped. Vendored + patched in-repo; every site marked
  `GAWK PATCH`. ([docs/38](38-windows-native-broadcaster.md) §11)
- **The hosted Windows runner's WARP has no D3D11 video support** — device
  creation with `D3D11_CREATE_DEVICE_VIDEO_SUPPORT` fails
  `DXGI_ERROR_UNSUPPORTED`, so GPU-conversion tests must self-skip there
  and run on real hardware. ([docs/38](38-windows-native-broadcaster.md) F-6)
- **Process loopback needs `AUTOCONVERTPCM | SRC_DEFAULT_QUALITY` too** —
  its capture format is yours to pick, but the engine still converts from
  the device rate to it, and without the flags a 44.1 kHz output device
  left a click on every 10 ms packet boundary: a constant crackle over
  clean game audio, invisible to every packet counter.
  ([docs/38](38-windows-native-broadcaster.md) F-15)
- **The system `GraphicsCapturePicker` is structurally unusable** for
  per-app audio: it returns an item with no HWND and no PID, and process-
  loopback capture needs the PID — hence the in-app picker.
  ([docs/38](38-windows-native-broadcaster.md) D6)
- **`lld-link` and `link.exe` take a compiled `.res` as a plain input** —
  no `rc.exe`, `llvm-rc` or resource crate is needed to give the EXE an
  icon once the `.res` exists, which is why the icon's `.res` is a
  generated, committed derivative like the `.ico`. GNU `ld` does not (it
  needs `windres`), so the link arg is emitted for msvc only.
  ([docs/53](53-app-icons.md) D7)
- **Slint embeds `@image-url` files for Rust output by default**, so the
  window icon can live outside the crate; `SLINT_EMBED_RESOURCES=false` in
  the environment would turn it into an absolute build-machine path inside
  the shipped binary. Nothing sets it; do not.
  ([docs/53](53-app-icons.md) §6)
- **`cargo tree -e normal` walks proc-macro crates, whose dependencies
  resolve for the BUILD host** — so a notices file generated on a Mac
  listed `objc2` for the Windows EXE, and one generated on Linux listed
  `dlib`. `gen-notices.py` passes `no-proc-macro`; a proc macro is never in
  the artifact anyway. ([docs/54](54-macos-native-broadcaster.md) §11, MB7)
- **Don't gate fps by minimum spacing from the last admitted frame.**
  Damage-driven capture stamps frames on the display's vsync grid, so 60 fps
  content on a 144 Hz monitor arrives 13.9/20.8 ms apart. A gate that needs
  ~16 ms since the last frame drops every short gap and never makes it up,
  and the result was 36 fps (a 144 Hz source: 48). Gate on a virtual
  schedule with an early allowance, as both `FpsGate`s now do.
  ([docs/38](38-windows-native-broadcaster.md) D6)
- **`RegisterEndpointNotificationCallback` keeps a raw pointer.** It takes
  no reference of its own, so releasing the last reference to an
  `IMMNotificationClient` before
  `UnregisterEndpointNotificationCallback` frees it while it is still
  registered, and the next device event crashes the process inside
  `mmdevapi.dll`, with nothing logged. Hold it in a `Registration`, which
  unregisters first, and never unregister from inside a callback.
  ([docs/38](38-windows-native-broadcaster.md) F-13)

**Native macOS broadcaster (R52)**

- **macOS never shows a window's icon; the Dock and Finder read the
  bundle's `.icns`.** Slint's `Window.icon` (docs/53 D6) is ignored there —
  winit applies it on Windows and X11 only — so a bundle without
  `CFBundleIconFile` is a blank tile, with no error anywhere. `bundle.sh`
  copies `assets/icon/gawk.icns` and checks it with `iconutil`.
  ([docs/53](53-app-icons.md) D11)
- **An active `SCContentSharingPicker` puts the system's screen-sharing
  indicator in the menu bar**, whether or not anything is being captured.
  Activating it at launch made an idle app look like it was sharing; it is
  activated on present and while a capture runs, and deactivated otherwise.
  ([docs/54](54-macos-native-broadcaster.md) §11, MB2)
- **Low-latency VideoToolbox ignores the GOP keys** — "infinite GOP after the
  IDR" by documentation — so the 500 ms GOP is the app's: `ForceKeyFrame` on
  every `fps/2`-th submitted frame. Verified honoured on an M1 (V-3).
  ([docs/54](54-macos-native-broadcaster.md) D7, §11 MB3)
- **VideoToolbox's parameter sets live only in the format description.** The
  AVCC output has no in-band SPS/PPS, and the Annex-B wire has no extradata,
  so every IDR gets them prepended from the sample's description — skip it
  and a viewer joining on that keyframe cannot decode it.
  ([docs/54](54-macos-native-broadcaster.md) D8)
- **`UNUserNotificationCenter` throws in a process without a bundle
  identifier** — an Objective-C exception, not an error — so a bare
  `cargo run` build must not touch it; notifications are enabled only when
  running as the `.app`, and go to `debug.log` otherwise.
  ([docs/54](54-macos-native-broadcaster.md) §11, MB5)
- **Nothing may unwind into an Objective-C or VideoToolbox callback** — it
  aborts the process. Every delegate, output and completion entry point runs
  behind `sck_policy::CallbackGuard` or its own `catch_unwind`, and a caught
  panic ends the broadcast as a session error.
  ([docs/54](54-macos-native-broadcaster.md) D3)
- **Audio needs its own panic fence, and its locks must survive one.**
  Sharing video's fence would end the broadcast on an audio panic (D6 says
  audio never does); and the audio queue holds the lane's mutex while it
  feeds it, so a caught panic poisons that mutex — the GUI's 250 ms level
  read then `unwrap()`s a `PoisonError` on the UI thread and the app dies.
  A poisoned lane reads as silence.
  ([docs/54](54-macos-native-broadcaster.md) §11, MB4)
- **No broadcaster send counter sees Wi-Fi loss.** A datagram that AWDL
  (or anything else on the air) drops has already "sent" fine, so frames
  dropped at send, keyframe supersedes and sent fps all stay clean while
  viewers freeze. Only QUIC's ack-based loss detection sees it
  (`quinn::ConnectionStats::path.lost_packets`, exposed as
  `uplinkPacketsLost`). The bandwidth watchdog is deliberately blind to
  this; the network notice reads the QUIC counter.
  ([docs/57](57-wifi-uplink.md) OD7)

**iOS app (R65)**

- **`gawk-ios/rust` needs `nasm` or `yasm` on `PATH` to build on a Linux
  host** (shiguredo_libvpx's source build). And `gawk-core`'s `broadcast`
  module is `cfg(macos|ios)`, so a Linux `cargo test` there does not compile
  it: only `ios.yml` checks those edits. ([docs/76](76-pop-relays.md) §11.1)
- **The iOS 27 SDK deprecates the ReplayKit broadcast extension.**
  `RPBroadcastSampleHandler` is "No longer supported" and `RPSampleBufferType`
  points at `SCStreamOutputType`: iOS 27 brings `SCStream` and
  `SCContentSharingPicker` to iPhone and iPad, and an app captures the whole
  display itself, in the background under the `screen-capture` mode
  (without it the stream stops with `SCStreamErrorMissingBackgroundMode`).
  Whether iOS really keeps it running behind a game was disputed in public
  reports at the time, which is what IO0 measures.
  ([docs/67](67-ios-app.md) OD17, §12)
- **ScreenCaptureKit on iOS is not macOS's.** iOS 27's
  `SCStreamConfiguration` has `width`, `height` and the audio keys, but no
  `pixelFormat`, `minimumFrameInterval`, `queueDepth` or `scalesToFit`, so
  conversion to `420v` and the frame-rate cap stay in the pipeline
  (`VTPixelTransferSession`, `FpsGate`), and `SCShareableContent` is
  macOS-only: content comes from the picker. ([docs/67](67-ios-app.md) D8)
- **Xcode's Run Script phase exports the iOS `SDKROOT`, and cargo inherits
  it.** Cargo compiles build scripts and proc macros for the Mac, and those
  links fail against the iOS SDK; `scripts/build-core.sh` unsets it and lets
  rustc and cc-rs find the iOS SDK by target triple. It also runs cargo from
  inside `gawk-ios/rust`, because rustup picks `rust-toolchain.toml` by
  directory and UniFFI's library mode runs `cargo metadata` in the current
  one. ([docs/67](67-ios-app.md) §12)
- **A `[patch]` applies only in the workspace that declares it.**
  `gawk-ios/rust` path-depends on the desktop engine, but the desktop
  workspace's patched wtransport (the HTTP status of a refused CONNECT,
  docs/38 D2) doesn't come with it: the iOS workspace repeats the
  `[patch.crates-io]` lines, or it silently builds the stock crate.
  ([docs/67](67-ios-app.md) §12)
- **One dependency line can turn the engine's `self-update` back on.**
  Features unify across the graph, so the shared crates take `gawk-engine`
  with `default-features = false` and only the desktop shells ask for the
  default. A new shared crate that forgets it puts App-Store-forbidden
  self-update code in the iOS app; `ios.yml` fails on it.
  ([docs/67](67-ios-app.md) D4, §12)
- **A UniFFI function named `initialize` collides with
  `NSObject.initialize`** in any Swift subclass of `NSObject` that calls it
  ("static member 'initialize' cannot be used on instance"). The core's
  entry point is `initialize_core` → `initializeCore()`.
  ([docs/67](67-ios-app.md) §12)
- **`IPHONEOS_DEPLOYMENT_TARGET` in the environment breaks `go build`.**
  clang honours it, so cgo (`runtime/cgo`) compiles for iOS against the Mac
  SDK and fails ("using sysroot for 'macOS' but targeting
  'arm64-apple-ios'"). Set it only where an iOS Rust build runs; the relay
  test harness strips it before building the Go tools.
  ([docs/67](67-ios-app.md) §12)
- **iOS invalidates a hardware encoder when the app goes to the
  background.** The next `VTCompressionSessionEncodeFrame` returns
  `kVTInvalidSessionErr` (-12903). It means "build a new session", not
  "the encoder is broken": the pipeline rebuilds instead of ending the
  broadcast. ([docs/67](67-ios-app.md) §12)
- **iOS's Screen Sharing sheet stays up after the picker, and the capture
  is black while it shows.** No API completes or dismisses it; the user
  closes it. Its Stop Sharing arrives as the stream's stop.
  ([docs/67](67-ios-app.md) §12)
- **`rustls-native-certs` trusts nothing on iOS.** It has no iOS backend
  and falls back to the Unix certificate directories, so a client built
  with wtransport's `with_native_certs` fails every certificate with
  `UnknownIssuer`, on devices and in the Simulator alike. iOS verifies
  through `rustls-platform-verifier` (Security.framework). A dev relay
  with `insecure` hides it. ([docs/67](67-ios-app.md) §12)
- **The iOS 27 Simulator SDK has no ScreenCaptureKit.** The framework is
  missing from the Simulator SDK, not just inert, so capture code is
  `canImport`-gated and builds for devices only; the Simulator broadcasts
  from D27's test source. ([docs/67](67-ios-app.md) V-12, §12)
- **VideoToolbox's low-latency, hardware-required encoder doesn't open in
  the Simulator** (`VTCompressionSessionCreate` fails with `-12908`).
  Simulator builds use a software session instead, and that one needs
  `MaxFrameDelayCount = 0`: by default it holds frames back, D10's
  in-flight gate stops feeding it, and the encode starves.
  ([docs/67](67-ios-app.md) V-11, §12)
- **VideoToolbox can't scale and rotate in one pass.**
  `VTPixelTransferSession` scales and converts but can't rotate, and
  `VTPixelRotationSession` rotates but can't scale, so a frame in panel
  orientation takes two passes, scaling first. Each pass needs its own
  output pool: the two sizes evict each other from a shared one.
  ([docs/67](67-ios-app.md) D9, §12)

**iOS app, the redesign (R68)**

- **`.glassEffect(.regular.interactive())` inside a `Button`'s label eats
  the tap.** The glass takes the touch for its own press effect and the
  button's action never runs. Use plain glass and let the button style
  give the press feedback. ([docs/70](70-ios-ux-redesign.md) §10.1)
- **The accessibility audit fails text on bare Liquid Glass over flat
  surfaces**, even where the text reads clearly, while the same text on
  a solid ground passes. Keep the glass as a rim and put a solid token
  ground under the content. Over video every control stays glass, and
  contrast isn't audited there. ([docs/70](70-ios-ux-redesign.md) §10.1)
- **`XCUIApplication.open(_:)` can start a fresh copy of the app** instead
  of handing the URL to the running one, so a link test sees a new
  process's state. `XCUIDevice.shared.system.open(_:)` delivers it as
  another app would. ([docs/70](70-ios-ux-redesign.md) §10.1)
- **XCUITest can't read the pasteboard the app wrote** ("Operation not
  authorized"), and **an alert's text field keeps no SwiftUI
  identifier**. Expose a copied state through the control's accessibility
  value, and find alert fields as `alerts.textFields.firstMatch`.
  ([docs/70](70-ios-ux-redesign.md) §10.1)
- **ActivityKit's `Activity` isn't `Sendable`.** Under Swift 6, `await
  activity.update(…)` from the main actor is a data-race error. Send the
  activity's `id` and look it up with `Activity<…>.activities` in a
  `nonisolated` function. ([docs/70](70-ios-ux-redesign.md) D15)
- **The relay's defaults refuse a UI-test run.** At most 5 broadcasts,
  each kept for a 5 min grace, means the sixth Go live in a run gets 429
  "The server is full". Rooms are also off by default. `ios.yml` starts its
  relay with `-rooms`, raised caps and a long grace.
  ([docs/70](70-ios-ux-redesign.md) §10.1)
- **`simctl bootstatus` answers about nine minutes before an iOS 27
  Simulator's first boot is over** on a 3-core, 7 GB GitHub runner: load
  400-500, up to 230 processes runnable. Anything with a deadline started
  in that window can miss it: a QUIC dial, a tap, a decode count. Build
  first, boot, then wait for the load (`gawk-ios/scripts/settle.sh`); and
  never boot a second Simulator on the same runner. Installing an app
  starts another round (widgets, App Shortcuts, Spotlight), so install and
  open it before the wait, not in the test step.
  ([docs/70](70-ios-ux-redesign.md) §10.4)
- **The Simulator's `apsd` spins on a CI runner**, and its log traffic keeps
  both `diagnosticd`s busy too: 1-1.5 of three cores, idle or not.
  `gawk-ios/scripts/quiet-simulator.sh` boots it out; the app uses no push.
  ([docs/70](70-ios-ux-redesign.md) §10.4)
- **The engine stops resuming after five minutes, and a runner can stall
  for longer.** Its publish session ends and its room session gives up, so
  a fixture that leaves recovery to the engine is gone for the rest of
  the run. `gawk-devpub` starts its session again (reclaiming the code)
  and joins its room again; the CI relay keeps empty rooms for 60 min.
  ([docs/70](70-ios-ux-redesign.md) §10.4)
- **A menu item that was chosen can stay in the hierarchy, refusing taps,
  for 10 s and more**, and a menu stalled open looks the same. Confirm a
  choice by its effect, never by the menu's state (`choose(_:from:in:until:)`
  in `UITestSupport.swift`). ([docs/70](70-ios-ux-redesign.md) §10.4)
- **A crash in a value witness after small edits can be a stale
  incremental build.** In Xcode 27, `EXC_BAD_ACCESS` in `destroy for
  Banner` inside a view's body came from code compiled against an older
  layout. Deleting the app's `Intermediates.noindex/Gawk.build` fixed it.
  Rule this out before hunting for a memory bug. ([docs/70](70-ios-ux-redesign.md) §10.1)
- **From iOS 27.2, a glass view in a `GlassEffectContainer` is framed for
  accessibility as its content** (text and icon), without its padding or
  frame, unless a content shape follows the `.glassEffect`. The audit then
  fails a 30 pt chip as too small to hit. Put `.contentShape(…)` after the
  glass. ([docs/70](70-ios-ux-redesign.md) §10.5)
- **XCTest taps a row under a pinned button without scrolling** when the
  row's centre is in the strip between the button and the tab bar: it
  finds the row hittable there, and the touch goes to the pinned button.
  A tap on Leave ended the broadcast that way. Drag the row clear first
  (`bringAbove` in `UITestSupport.swift`).
  ([docs/70](70-ios-ux-redesign.md) §10.5)

**Android app (R96)**

- **Never call a codec from an NDK MediaCodec callback.** The NDK delivers
  `AMediaCodec_setAsyncNotifyCallback`'s callbacks on the same looper that
  serves MediaCodec's own synchronous calls, so `releaseOutputBuffer` or
  `queueInputBuffer` from inside one waits on itself forever (the first
  emulator run hung there; `debuggerd -b` showed it). The callbacks only
  queue events; a worker thread per codec makes every call
  (`gawk_encode::mediacodec::AsyncCodec`). Set the callback before
  `configure`. ([docs/99](99-android-app.md) §12)
- **An encoder may refuse `prepend-sps-pps-to-idr-frames` outright.** The
  emulator's `c2.android.avc.encoder` fails `configure` with it ("Failed to
  set KEY_PREPEND_HEADER_TO_SYNC_FRAMES"), it doesn't ignore it. Each cascade
  step is tried with it and then without; the backend prepends the stored
  `codec-config` itself. ([docs/99](99-android-app.md) D10, §12)
- **A persistent input surface feeds one encoder at a time.** Stop the old
  encoder before the next one takes the surface, and never build two at
  once: a rotation and a codec error both asked for a rebuild, and two
  cascades fought over the surface. Builds are serialised, and only the
  live encoder's error rebuilds. ([docs/99](99-android-app.md) §12)
- **A `Surface`'s hardware canvas keeps the first buffer size it saw.**
  After a rotation, `lockHardwareCanvas` kept drawing the old size into an
  encoder configured for the new one, which produced nothing. The debug
  synthetic source draws with a software canvas, which takes the size the
  encoder in place asks for on every frame; the real path resizes the
  VirtualDisplay. ([docs/99](99-android-app.md) D9, §12)
- **Give MediaCodec the SPS and PPS before every IDR.** A native
  broadcaster's `DecoderConfig` has empty extradata, so the decoder has no
  `csd`, and the viewer's passthrough lifts in-band sets out of the stream.
  When the first IDR arrived before the player had a surface, the sets went
  with it and the decoder never decoded a frame. `annex_b_sample` puts them
  in front of every IDR. ([docs/99](99-android-app.md) D15, §12)
- **A decoder's own hold is not a backlog.** Android decoders keep a few
  frames (the emulator's ~170 ms), which is more than D15's drop-to-live
  threshold of two playout offsets, so the session dropped to live again
  and again, and dropping every slightly late frame starved it of
  `Presented`. The decoder reports its measured hold (`RendererHold`) and
  shows frames up to 200 ms late. ([docs/99](99-android-app.md) D16, §12)
- **MediaCodec scales a picture to whatever surface it gets.** A
  `SurfaceView` the wrong shape stretches the stream; the player sizes its
  surface from the decoder's output format (`Viewer::video_size`).
  ([docs/99](99-android-app.md) D16)
- **UniFFI's Kotlin bindings can't name a field `message` on an error
  variant**: it collides with `Throwable.message` and the generated file
  doesn't compile. `gawk-client/uniffi.toml` renames the existing
  `LinkError.Invalid.message` for Kotlin only; name new fields otherwise.
- **UniFFI's library mode reads its metadata from the library's symbol
  table**, so `strip = true` made bindgen find nothing. The Android
  workspace strips debug info only; AGP strips what it packages.
- **rustls-platform-verifier 0.7's Kotlin component is not inside the
  crate.** It comes from the project's GitHub-hosted Maven repository
  (group `org.rustls`), at the version of the `rustls-platform-verifier-android`
  crate in `Cargo.lock`, which `app/build.gradle.kts` reads.
  ([docs/99](99-android-app.md) D13, §12)
- **AGP 9.5 wants build-tools 36 and Compose 1.13 wants compileSdk 37.1**;
  both are pinned explicitly (`buildToolsVersion`, `compileSdk { release(37)
  { minorApiLevel = 2 } }`) to what `scripts/install-sdk.sh` installs.
- **cargo-ndk 4 puts test binaries under `target/<triple>/release/build/<crate>/<hash>/out/`**,
  not `deps/`; `scripts/decode-fixtures.sh` looks in both.
- **In a container job, `~/.gradle` is not where Gradle writes.** The runner
  sets `HOME=/github/home`, but Gradle's default is Java's `user.home`, which
  is `/root`: an `actions/cache` of `~/.gradle` saved nothing, with only a
  warning. `android-container-setup` sets `GRADLE_USER_HOME`.
- **Two containers can't share a `GRADLE_USER_HOME`.** Gradle hands cache
  locks over through localhost, so the second job times out waiting. Share a
  copy through `GRADLE_RO_DEP_CACHE` instead.

**Native Linux broadcaster, in the desktop workspace (R56)**

- **On Wayland the window's own icon is dropped; the installed desktop
  entry is the only source.** winit 0.30 has no `xdg-toplevel-icon-v1`, so
  Slint's `Window.icon` reaches X11 but not Wayland. GNOME and KDE resolve
  the icon from `set_xdg_app_id` through `fi.ioio.gawk.broadcast.desktop`;
  until the `.deb` or `install-desktop.sh` has installed it, the window
  shows the stock icon.
  ([docs/53](53-app-icons.md) §6, [docs/63](63-linux-deb-package.md))
- **`dpkg-shlibdeps` can't see what winit `dlopen()`s.** xkbcommon,
  Wayland, EGL/GL and the X11 libraries are loaded by soname at runtime, so
  they are not `NEEDED` entries and the `.deb` names them by hand. "It
  resolves after install" isn't proof: the GStreamer plugins pull most of
  them in transitively, which hid a missing `libxrender1`. `test-deb.sh`
  requires each from a direct dependency, in a fresh container, never the
  build one (its `-dev` packages satisfy anything).
  ([docs/63](63-linux-deb-package.md) D4, D8)
- **An old per-user desktop entry shadows the `.deb`'s.** `~/.local/share`
  comes before `/usr/share`, so an earlier `install-desktop.sh` entry keeps
  launching the tarball binary. Run `install-desktop.sh --uninstall` first.
  ([docs/63](63-linux-deb-package.md) D9)
- **A headless-PipeWire test may not bet on a fixed window.** CI's
  desktop-pool pods request one CPU on shared nodes, and a node can sit at
  100% (both `pwctl_daemon` failures on PR #953 did, while the same suite
  passed at 94%). Starved, a 700 ms `pw-record` window closes before any
  sample arrives, and a child that tears down 500 ms after reporting takes
  its links with it before the parent looks. Poll for the condition up to
  `pwtest::SETTLE` (`hears`, `wait_for`) and hand off with a signal, never
  a sleep.
- **Never build zbus with its `tokio` feature in the desktop workspace**
  (or in `gawk-rust-core`, whose `capture` crate links ashpd, since R95).
  ashpd's *default* feature is `tokio`, which turns on `zbus/tokio`. Cargo
  unifies features, so every zbus user in the process then needs a tokio
  runtime, including code in Slint's stack that calls zbus on the GUI thread.
  The result is a launch panic: "there is no reactor running". Use ashpd's
  `async-io` feature; its futures still poll from a tokio runtime.
  ([docs/58](58-linux-desktop-broadcaster.md) §11 F-2)
- **A buffer's capture time is `base_time + running time`, never
  `base_time + PTS`.** GstVideoEncoder subclasses may shift their output
  segment: x264enc moves PTS by 1000 hours to keep DTS positive. Take every
  timestamp through the segment of the pad it was seen on.
  ([docs/58](58-linux-desktop-broadcaster.md) §11 F-3)
- **Don't `Drop` buffers in a gstreamer-rs 0.25 buffer probe.** It trips a
  `gst_mini_object_unref: assertion 'mini_object != NULL'` critical per
  buffer. To stop a source after N frames, make the probe blocking
  (`BLOCK | BUFFER`) and return `Ok` to hold it and `Pass` to let a buffer
  through. ([docs/58](58-linux-desktop-broadcaster.md) §11 F-4)
- **`pipewiresrc` blocks its state change for up to 30 s, uninterruptibly,
  when the session manager never links the stream.** A deadline checked
  after `set_state` returns can't bound it; run it on a thread you can leave
  behind, as the audio trial does. `Capture::start` still makes the call
  directly. ([docs/58](58-linux-desktop-broadcaster.md) D7)
- **`pipewiresink` can deadlock while it starts on PipeWire 1.6** (Ubuntu
  26.04; 1.0 on 24.04 doesn't have the wait). Its format callback waits,
  holding the loop lock, for a buffer pool that only the streaming thread
  activates, and that thread needs the same lock to get there. It takes a
  streaming thread that wakes late, so a busy CI node hits it and an idle
  machine doesn't. The stuck stream exists but never runs, and captures
  linked to it get no samples. gawk only captures, so this is a hazard for
  test players: wait until the node is `running`, and replace one that never
  gets there (`emitter` in `gawk-rust-core/crates/audio/tests/support/pwtest.rs`).
- **A PipeWire core error is not always a lost connection.** The daemon also
  reports small things there: destroying an object it has already removed gets
  `-2: unknown resource N op:7`, which any program that connects and leaves
  quickly can cause. Only `EPIPE` means the connection is gone; PipeWire's own
  tools give up on nothing else (`pwctl.rs`).
- **Pin the pipeline's clock.** `pipewiresrc` provides a clock of its own,
  and a pipeline picks the most upstream provider. `use_clock` with the
  system clock in its monotonic mode is what makes GStreamer's time the
  engine's `Instant`. ([docs/58](58-linux-desktop-broadcaster.md) D4)
- **A trial's latency check means nothing after EOS**, which flushes every
  held frame out. Feed live, stop, wait, and snapshot before draining.
  ([docs/58](58-linux-desktop-broadcaster.md) §11 F-4)
- **The portal's stream `size` is in compositor coordinates, not pixels.**
  A 2560×1440 monitor at 150 % reports 1707×960, so the other shells'
  never-upscale rule would under-size a scaled display.
  ([docs/58](58-linux-desktop-broadcaster.md) §11 F-7)
- **A `#[path]` on a module inside an inline `mod` resolves from a directory
  that may not exist** (`src/<file>/<mod>/`), and Linux will not `..` out of
  a directory that isn't there. Declare the shared test harness at the top
  of the file instead.
- **The desktop apps ignore `SSL_CERT_FILE` and `SSL_CERT_DIR`.**
  wtransport removes both from the environment while it reads the native
  store, so a desktop build pointed at a dev relay with a self-made CA
  still fails its probe and its dial. Put the CA in the system store (in a
  container, append it to `/etc/ssl/certs/ca-certificates.crt`).
  (2026-10-13)

**The desktop window (Slint, every shell)**

- **Slint sizes a window from its `preferred-height` only when it first
  shows.** After that the winit backend applies only the min and max
  constraints. A page that grows its preferred height doesn't grow the
  window, so window fit has to call `Window::set_size` itself. Checked in
  `i-slint-backend-winit` 1.17.1 (`winitwindowadapter.rs`).
  ([docs/66](66-desktop-scrolling-and-window-fit.md) D16)
- **Binding anything that changes horizontal layout to `root.width` is a
  binding loop** (`root.layoutinfo-h -> … -> root.layoutinfo-h`): the root's
  width is bound to its own layout info at compile time. `if root.width <
  500px: Btn {…}` in the action bar failed the build, and passing the test
  through a component property didn't help. A `changed width =>` handler
  that sets a plain property does: a handler isn't a binding.
  ([docs/66](66-desktop-scrolling-and-window-fit.md) §6a)
- **`ElementHandle` finds nothing without Slint's debug info.** The
  testing backend's element search (by id or accessible label) needs the
  generated code to carry it. It prints a hint and returns an empty result,
  so every lookup quietly fails. `crates/ui/build.rs` turns it on for debug
  builds, the tests among them, and leaves release builds without it.
  ([docs/66](66-desktop-scrolling-and-window-fit.md) WF1)

**`gawk://` links and single instance (R66)**

- **`cmd /c start "" <url>` cuts a URL at the first `&`.** cmd reads `&` as
  a command separator, and Rust only quotes an argument that has spaces in
  it. A one-parameter room link survived that; a `gawk://` link's page
  (`#/room/<code>?nick=…&relay=…`) lost everything after `nick`. The
  desktop apps open pages with `rundll32 url.dll,FileProtocolHandler`,
  which passes the URL to the shell as it is.
  ([docs/68](68-desktop-gawk-links.md) §12)
- **winit 0.30 can't raise an open window on Wayland.** `focus_window()`
  does nothing there, and an xdg-activation token is applied only when a
  window is created. So the token a second launch forwards can't focus the
  running window. Read in the winit 0.30.13 source. The Linux app shows a
  notification instead. ([docs/68](68-desktop-gawk-links.md) §12, V-2)
- **AppKit installs its own `GURL` Apple Event handler during
  `finishLaunching`**, and that replaces any handler installed before it.
  winit 0.30 owns the app delegate and doesn't forward
  `application:openURLs:`. Install the handler from
  `NSApplicationWillFinishLaunchingNotification`.
  ([docs/68](68-desktop-gawk-links.md) D10)
- **zbus reports a name that's already taken as `Err(Error::NameTaken)`**,
  not as `Ok(RequestNameReply::Exists)`, when it's requested with
  `DO_NOT_QUEUE`. A claim that only matches `Exists` turns a lost race into
  an error. ([docs/68](68-desktop-gawk-links.md) §12)
- **`CreateMutexW` succeeds on a mutex that already exists**, and returns
  a handle with `ERROR_ALREADY_EXISTS` set. A claim that keeps that handle
  holds the mutex open after the owner exits, so an update relaunch that
  retries the claim never wins it. Close the handle on `ERROR_ALREADY_EXISTS`.
  ([docs/68](68-desktop-gawk-links.md) D7)

**Single-application audio on Linux (R35)**

- **`application.process.binary` is not in PipeWire's registry global
  properties.** A stream node's globals carry `client.id` and no application
  identity; the owning Client's globals stop at `application.name`. The binary
  — which is what per-application capture must match on across a game restart —
  appears only in the properties a **bound** object reports through its info
  event. A helper that trusted globals would show an application list it could
  not link, and would report "nothing is playing audio" while a game was.
  Binding also means **two** registry round-trips before that list is
  trustworthy: the first delivers the globals and triggers the binds, and the
  info events land after its `done`.
  ([docs/39](39-linux-app-sharing.md) F1)
- **Never recreate the capture sink mid-broadcast.** The GStreamer child
  addresses it by `object.serial`, so destroying and recreating it — the
  obvious reaction to a default-device layout change — moves the target out
  from under a running `pipewiresrc` and kills the audio branch. Re-link into
  the existing sink instead. ([docs/39](39-linux-app-sharing.md) F2)
- **An application's stream node is an adapter, and its output ports speak the
  layout it negotiated toward the default sink.** A 5.1 game playing to stereo
  speakers has *stereo* output ports — the downmix already happened. So a
  surround machine is modelled by surround speakers, not by a surround
  application, and reading the application's own ports is the direct way to ask
  what layout a capture sink must have.
  ([docs/39](39-linux-app-sharing.md) F3)
- **The portal never says which application owns the window you picked** — no
  PID, no name, by privacy design. Windows' one-picker "share this app, get its
  audio" flow is structurally impossible on Linux; the shipping flow asks, and
  says why. ([docs/39](39-linux-app-sharing.md) §1)
- **WirePlumber needs a session bus, and a default sink takes a moment after
  the sink node exists.** A headless PipeWire test harness that starts an
  emitter too early gets `stream error: no target node available`, which reads
  like a bug in the code under test rather than a race in the harness.
  ([docs/39](39-linux-app-sharing.md) F6)
- **The stock WirePlumber config cannot run on a container runner**: it enables
  the Bluetooth monitor, which loads the logind plugin, which fails fatally
  with no `/run/systemd` and no system bus — and a dead session manager means
  nothing routes, so no application stream ever grows ports. Invisible on a
  developer's machine, which has logind. A headless harness must supply its own
  config with the linking half and no hardware monitors.
  ([docs/39](39-linux-app-sharing.md) F6)

**The broadcaster uplink (R73)**

- **quinn writes DATAGRAM frames into every packet ahead of stream data**
  (`populate_packet`). With deltas as datagrams, a keyframe stream gets only
  what is left: at full rate it livelocked F-12's supersede rule
  ([docs/38](38-windows-native-broadcaster.md) F-12), and under a window
  that loss has shrunk it starves keyframes while deltas stay fast — and no
  delta decodes before its keyframe ([docs/75](75-reliable-uplink.md) F6).
- **quinn cannot tell you which bytes of a stream were acknowledged.**
  `SendStream` has no per-offset acknowledgement; `stopped()` (and
  wtransport's `finish()`) resolve only once a finished stream is fully
  acknowledged. A deadline like "reset when the oldest unacknowledged
  record is 150 ms old" cannot be built on it — enforce deadlines where a
  stream ends ([docs/75](75-reliable-uplink.md) D3).
- **quic-go keeps 32 datagrams per WebTransport session and drops the
  newest.** `http3`'s `streamDatagramQueueLen = 32` is a tail drop, silent
  and not configurable, on server and client sessions alike. 32 is about a
  millisecond of a 1440p delta's burst: on a clean path a real relay with
  CPU to spare lost ~1 % of a 1440p publisher's chunks, all of them
  acknowledged by QUIC first, counted them as leg-A loss, and left a viewer
  unable to decode 39–47 % of frames. A goroutine that only drains the
  queue does not help: its own channel never overflowed, the loss was in
  quic-go's 32 before any reader took the datagrams. A longer queue does —
  128 already took it to zero — but size it for a burst, not a backlog: on a
  relay short of CPU every extra entry is delay, and 4096 had the worst tail
  of the depths measured ([docs/75](75-reliable-uplink.md) F7, F16, D7).
- **Stock quic-go sends every DATAGRAM packet in its own `sendmsg`.** Its
  GSO batching only continues after a packet of exactly the path's maximum
  size, and a datagram packet never is (a full chunk is about 1235 bytes
  against 1280–1452). That cost the relay a system call per chunk per
  viewer, the largest single item in its CPU profile. The vendored copy
  batches runs of equal-size packets instead; don't pad datagrams to the
  maximum to get batching, which costs up to ~18 % of the bandwidth
  (`third_party/quic-go/GAWK-PATCH.md`, patch 2).
- **gawk-server's quic-go is a vendored, patched copy, so bumping quic-go
  means re-deriving it.** `gawk-server/go.mod` replaces quic-go with
  `third_party/quic-go` (upstream at the required version, 512-deep
  session queue, D7, GSO batching of equal-size packets, and one pooled
  buffer per sent datagram). Moving the `require` line alone changes
  nothing that is built; Renovate leaves quic-go alone, and CI's `tidy` job fails until
  `third_party/quic-go/gawk-derive.sh` has re-derived the copy (its
  `GAWK-PATCH.md` has the steps). A `replace` only applies in the main
  module: anything that builds gawk-server packages from *another* module
  (gawk-admin, -telemetry, -sampler, none of which reaches quic-go today)
  gets stock quic-go and its 32. Build the relay from `gawk-server/`, and
  copy `third_party/quic-go/go.mod` before a Dockerfile's
  `go mod download` ([docs/75](75-reliable-uplink.md) D7).
- **quinn's MTU black-hole detector reads random loss as a black hole.**
  More than three loss bursts of full-size packets, with no larger packet
  acknowledged since, reset the path MTU to 1200; `max_datagram_size` falls
  to 1165 and a 1200-byte chunk fails `TooLarge`. At 2 % random loss it
  fired within 17 s. The engine re-chunks once and carries on; anything
  else that sends datagrams over quinn must handle `TooLarge` too, or it
  silently loses every frame from then on
  ([docs/75](75-reliable-uplink.md) F8).
- **Reliable delivery repairs leg B, not leg A.** A chunk the broadcaster's
  uplink lost never reached the relay, so the carrier has nothing to
  retransmit, and *Smoother* and *Most stable* have a loss allowance of 0:
  without parity it is a freeze to the next keyframe, whatever their buffer.
  At 0.1 % uplink loss: 100 % of frames for *Balanced*, ~88 % for them
  ([docs/75](75-reliable-uplink.md) F14). Since RU8 (D11) the relay serves
  them parity on the carrier and the DVR ring keeps it, which repairs random
  loss; an outage takes whole frames, and only the carrier uplink (RU3)
  repairs that. Don't reintroduce a delivery-mode clamp in
  `hub.NegotiateParity`.
- **quinn's BBR estimate does not measure the uplink for a video stream.**
  Its bottleneck-bandwidth max filter takes only samples that were not
  application-limited, and a video stream nearly always is, so on a clean
  30 Mbps uplink it read 7.5 Mbps under an 11.4 Mbps stream, and 0 for a
  whole run. The window over RTT is no better: Cubic's grows without bound
  while application-limited, and quinn paces at the window, not at BBR's
  pacing rate. Measure the path with the stream's own reliable writes
  instead: a keyframe's time to acknowledgement is what the upload warning
  reads ([docs/85](85-upload-warning-full-uplink.md) F1, D1).
- **On a long path every carrier that meets a loss expires.** A lost packet
  costs a stream about three round trips before it is acknowledged, so at
  100 ms that is twice the carrier's 150 ms deadline, whatever the uplink's
  capacity. Expiries say nothing about capacity there; the upload warning
  reads them only under 50 ms of minimum RTT
  ([docs/85](85-upload-warning-full-uplink.md) F4, D5).
- **quinn's default Cubic cannot carry the default rung over a lossy long
  path.** It treats every random loss as congestion: at 40 ms RTT, 0.1 %
  loss already leaves 16–23 % of frames undecodable in either delivery
  mode, and at 100 ms it halves the throughput
  ([docs/75](75-reliable-uplink.md) F4).
- **quinn's BBR overruns an uplink the stream nearly fills.** With the
  stream's ceiling at 80 % of the link and nothing else on it, it lost
  7–10 % of its own packets where Cubic lost 1 %: 43 % of frames
  undecodable on datagrams. Where the uplink has room it keeps a household's
  TCP upload at 90–102 % of its fair share; on such a link, about half
  ([docs/75](75-reliable-uplink.md) F17). Measured before the fix below;
  not re-measured yet.
- **Stock quinn-proto's BBR estimate can never fall.** Its max filter is
  fed only new maxima, so one ack-compression spike (two acks microseconds
  apart, easy when a send batch shares one `now`) or the rate of a path
  that has since slowed paces the rest of the connection. The desktop
  engine builds against a patched copy for this
  ([docs/38](38-windows-native-broadcaster.md) F-14).
- **Bumping quinn-proto means re-deriving its vendored copy.** Every
  Rust workspace (`gawk-rust-core`, `gawk-broadcast-desktop`,
  `gawk-ios/rust`, `gawk-rust-core/tools/uplinklab`) `[patch]`es it to
  `gawk-rust-core/vendor/quinn-proto` (R95, docs/99 D1). Cargo skips a `[patch]`
  whose version no longer matches with only a warning, so `gawk-engine`
  names a constant only the patched copy has: a quinn bump that drags
  quinn-proto forward fails to compile there until `gawk-derive.sh` has
  re-derived the copy (its `GAWK-PATCH.md` has the steps). CI fails if the
  copy is not upstream plus `gawk.patch`.
- **Packet loss does not tell a thin uplink from a radio.** An 80 ms
  outage every second or so (AWDL's shape) loses 5–20 % of a second's
  packets on a link with room; BBR on a link the stream nearly fills loses
  2–30 % of its own. A ≥ 5 % loss signal held the upload warning through
  every outage cell while the Reliable viewer saw 97 %. A thin uplink shows
  as work backing up on the sender — quinn's send buffer, shed carrier
  records, keyframes outliving their GOP — so the warning reads only those,
  and loss is the Wi-Fi/network notice's input. Where BBR holds the rate
  and the network drops the excess, nothing backs up: loss is all there
  is, and only the loss notice speaks. `uplinkDatagramsDropped` counts
  what is still queued too, so it can go down
  ([docs/75](75-reliable-uplink.md) RU4).
- **Chrome's WebTransport runs Cubic whatever `congestionControl` says.**
  Chrome 151's net-log (`QUIC_CONGESTION_CONTROL_CONFIGURED`) shows
  `CUBIC_BYTES` for `low-latency`, `default` and `throughput` alike; a page
  cannot choose BBR. It also caps `maxDatagramSize` at 1024, sends one
  datagram per packet, and exposes neither `getStats()` nor stream
  `sendOrder` ([docs/75](75-reliable-uplink.md) F18). All of it still held
  on Chrome 158 (docs/88 F6): a browser sender orders a keyframe ahead of
  its deltas only by putting them on one stream.
- **The uplink lab's viewer replay can lock onto a bad presentation
  phase.** It shows a 60 fps source on an exact 60 Hz vsync with a 0.25 ms
  clock and nothing drifts, so when frame targets land within about a
  millisecond of the sink's half-vsync due boundary, one vsync in three
  finds two frames due: 40 of 60 shown every second, without a stall, for
  the whole run. Which runs land there is luck — it was docs/75 F18's
  "intermittent Smoother dip behind the gate", and it hit an unrelated
  sender's Balanced viewer in docs/88 (72.7 % shown; the same trace shifted
  by 1 ms read 98.0 %). A single replay's "shown" with little stall is not
  a finding; re-score with `tools/uplinklab/phase.py` and read the median
  ([docs/88](88-browser-reliable-uplink.md) F1).
- **The lab's browser sender takes the newest Chrome for Testing it finds**
  in playwright's cache, so installing a newer one silently changes what a
  `chrome-*` set measures. Pin one: `CHROME=…`, or `matrix.py`'s
  `c<major>-*` modes ([docs/88](88-browser-reliable-uplink.md) §4).
- **Chrome pays per datagram.** On the lab host its datagram packets left
  375–480 µs apart (p50) at 0, 10 and 100 ms RTT alike, so a frame's chunks
  spread out and Chrome topped out near 1 800 datagrams a second with no
  thread saturated; stream data does not pay it. Measure a browser sender's datagram rate on the
  machine that matters. Its `outgoingMaxAge` does not bound a page's
  backlog either: that queue is the page's own
  ([docs/75](75-reliable-uplink.md) F18, tables P6–P7).
- **Chrome resolves a send stream's `close()` on acknowledgement**, and
  `abort()` still sends `RST_STREAM` while that close is in flight — the
  two pieces a per-GOP deadline needs. It FINs in a frame of its own, so a
  reader that stops at the declared length never retires the stream, and
  quic-go's 100-stream credit runs out after 100 keyframes (the relay
  reads to the FIN; the lab's receiver did not)
  ([docs/75](75-reliable-uplink.md) §4).
- **Shape only the upstream when you model a home uplink.** A `tbf` on a
  loopback queues both directions in one FIFO, so acknowledgements and ping
  replies wait behind the upload they report on. It overstated the
  household's ping and the TCP flow's loss to BBR; steer the downlink around
  the shaper (`tools/uplinklab/fair/run.sh`, [docs/75](75-reliable-uplink.md) §4).
- **The relay's R19 carrier writer and R73's carrier reader don't pair.**
  `drainReliable` diverts only audio (to a carrier of its own) and writes
  every other queued type onto the video carrier: `ViewerCount`, which the
  count pump fans to every subscriber at least every 5 s, `DecoderConfig`
  and `ClockMapping` too. `IngestUplinkCarrier` takes only `VideoChunk` and
  `ParityChunk` records and ends the carrier on anything else, so a count
  would cut a GOP every few seconds. The drain also only closes a
  superseded carrier, and the reader holds three per publisher, so after a
  stall on a lossy line the next GOP's carrier can be refused. The drain also resets a
  carrier whose record waits 500 ms (`CarrierWriteTimeout`) and drops the
  rest of that GOP, where R73 never resets within a GOP. A Go sender
  feeding the reader needs R73's sender rules (two carriers live, the
  superseded one reset 150 ms after it finished, a write blocked on an old
  GOP abandoned at the next keyframe), and must time that reset itself:
  quic-go's `Close` returns before anything is acknowledged. webtransport-go v0.13 also hides
  quic-go's `SetPriority`, so a Go sender cannot put a keyframe stream
  ahead of a carrier ([docs/76](76-pop-relays.md) item 18).

**Broadcaster memory (R76)**

- **A telemetry session's samples stop at its byte budget; size the budget
  in samples, not hours.** A native sample is about 1.7 KB and the fleet
  asks for one every 2 s, so the old 4 MiB budget — documented as five
  hours — stopped them after about 90 minutes. It is 16 MiB (about 5.4
  hours) since R76; anything asked of a longer broadcast must ride an event,
  as the minute `memory` event does ([docs/77](77-broadcaster-memory.md)
  M2, D9, D12).
- **Task Manager's "Memory" is the private working set, and its "MB" is
  MiB.** Not the working set, not the commit charge. Activity Monitor's is
  `phys_footprint`. A memory figure that should match what a user sees has
  to be the same one ([docs/77](77-broadcaster-memory.md) D1, D2).
- **On a party broadcast, home's ingress window is the venue's line.** Home
  holds a PoP's uplink leg as the publisher, so before docs/77 D16 its loss
  read as the broadcaster's uplink in `/statusz`, the metrics and the
  playbook. Anything new that reads ingress loss must check
  `publisherKind` ([docs/77](77-broadcaster-memory.md) D16).
- **A telemetry session must end with its relay session.** Stopping a
  session drops its `ended` event, and a PoP sends no telemetry hello, so a
  viewer that redials without ending the collector posts the new relay's
  stats under the old relay's token ([docs/77](77-broadcaster-memory.md) D15).
- **The engine's memory gauges are process-wide statics.** A test that
  asserts their exact values races every other test in its binary that
  touches the same queue: give it its own test binary, as
  `crates/engine/tests/memory_gauges.rs` has ([docs/77](77-broadcaster-memory.md) MM2).

**PoP telemetry (R77)**

- **A PoP and home obfuscate the same broadcast ID differently.** Each
  registry HMACs IDs with its own stats key, so a token that verifies under
  home's key must be minted over home's `ObfuscateID(id)` and the hello must
  carry that key, not the PoP's ([docs/78](78-pop-telemetry.md) §2).
- **`/statusz` is served on the public listener too.** Both listeners serve
  the same document, so anything PoP-identifying goes on an ops-only route
  (`/internal/telemetry/pops`), never into `/statusz`
  ([docs/78](78-pop-telemetry.md) D7).
- **The public `/statusz` is up to one second old; the ops one is current.**
  A snapshot holds `Registry.mu`, the lock every relayed datagram takes, and
  the HTTP/3 route is unauthenticated, so it serves a stored document for
  `ops.PublicStatuszMaxAge`. Read the ops listener when pairing a capture
  with a client's diagnostics. In `internal/transport` tests the helpers
  set `testHookStatuszFresh`; a server built with a bare `New` serves the
  cached route ([docs/13](13-observability.md)).
- **A party broadcast is observed by two relays under one broadcast key.**
  Home sees its PoP-leg publisher and outside viewers, the PoP its own
  broadcaster and LAN viewers. Every relay-line reader must filter by issuer
  (`relayscrape.FilterIssuer`) or a home session reads the PoP's counters
  ([docs/78](78-pop-telemetry.md) D8).

**Relay fleet (R17)**

- **Sessions created as a group must carry their group identity from
  birth — a later association is unreconstructable.** R30's stripe legs
  were ordinary subscribers "sharing nothing" with their primary by design,
  so when the relay evicted a primary out from under a viewer that never
  reacted, its legs held subscriber slots for the life of the broadcast —
  and the QUIC idle timeout can never fire on a leg, because the relay's own
  delta flow keeps the peer's stack acking while the app is gone. The one
  live capture read `subscribers: 4 / viewersGlobal: 0`: invisible on
  exactly the surface an operator watches, since legs are excluded from the
  viewer count. Fixed by a viewer-minted `?owner=` token on every dial of an
  attempt (required on legs; an unowned primary cannot stripe), an ownership
  reap in `Subscriber.Close`, and a 20 s per-leg liveness lease renewed by a
  1 Hz heartbeat — the cross-pod backstop, since legs may land on pods that
  never see the primary. Watch `stripeLegsReaped` /
  `gawk_stripe_legs_reaped_total`: zero on a healthy fleet.
  ([docs/35](35-connection-interleaving.md) §14)
- **`reason: "context canceled"` in a session-ended log meant "we don't
  know"** — and it is the *normal* reason for any abrupt death, so an idle
  timeout, a stateless reset and a peer's CONNECTION_CLOSE all looked
  identical. quic-go tears streams down inside `handleCloseError` but only
  cancels the connection context in a `defer` that runs after `Conn.run`
  returns, and http3 links the request context to the *stream* with a plain
  `context.AfterFunc(str.Context(), cancel)` — which discards the cause. The
  relay now keeps the connection's context via `http3.Server.ConnContext` and
  reports `context.Cause` from it (`internal/transport/endreason.go`); the
  wait in there is load-bearing, because the stream always wins that race.
  A real cause (`EOF`, `timeout: no recent network activity`) is never
  overwritten. ([docs/19](19-linux-native-broadcaster.md))
- **A native broadcaster reclaims its own broadcast now** (2026-07-27): a
  dropped transport is retried for up to 5 minutes rather than ending the
  session, and `OnEnded` means the broadcast is genuinely over. Close codes
  **4000 and 4004 are never resumed** — "newest publisher wins" only
  converges because the deposed publisher stays down, so an engine that
  reclaimed after a 4004 would flap forever against the one that deposed it.
  ([docs/19](19-linux-native-broadcaster.md))
- **Every `/publish/{id}` claim needs a resume token** (wire 0x09, the
  `resume` query param) — including reclaims that used to work bare. An old
  client's tokenless reclaim gets 403 and falls back to minting; that's the
  designed hijack fix, not a bug. The native broadcaster persists the token
  as `lastResumeToken` beside `lastBroadcastId`.
  ([docs/22](22-relay-scale-out.md))
- **Server uni-stream accept order is NOT open order.** The relay sends the
  announce (0x03) and the resume token (0x09) on two uni streams;
  webtransport-go delivers them to `AcceptUniStream` in nondeterministic
  order — the native engine saw the token first in ~half of dials, and its
  old "read the first stream, strict-parse as announce" turned that into
  "no broadcast code". Dispatch server messages by wire type, never by
  arrival order. ([docs/22](22-relay-scale-out.md) finding 9) The same holds
  for the mint-only publish (`CONNECT /publish?mint=1`, R33): its
  SessionClosing (0x17, code 4017) is a third uni stream, and it can be
  accepted before the announce or the token. A client that stops at the
  close notice, or treats the session ending as "no key", loses the key;
  read every stream to the end, dispatch by type, and finish once both the
  ID and the token are in (`gawk-whip-gateway/cmd/gawk-whipsim`,
  `TestMintResultDispatchesByTypeInAnyOrder`).
  ([docs/83](83-whip-gateway.md) D3)
- **The hijack fix needs an explicit `resumeTokenKey` to hold between
  broadcasters** — a token key derived from the broadcaster-distributed
  publish secret is computable by every broadcaster, so it only stops
  non-secret-holders. Set the independent server-side key (it wins over the
  secret derivation; `config.resumeTokenKey` = `<set:explicit-key>` in the startup
  log confirms). ([docs/22](22-relay-scale-out.md))
- **Fleet-shared Secrets are load-bearing**: without a shared resume-token
  key (or publish secret), re-homing 403s on every pod except the minting
  one; without a shared `statsKey`, one broadcast has N metric identities;
  without the shared `StatelessResetKey`, abrupt pod deaths cost the ~30 s
  idle timeout instead of ~1 RTT. Check `config.resumeTokenKey` in the
  startup log. ([docs/22](22-relay-scale-out.md))
- **Drain is close-first-while-Ready, never "unready then linger"** —
  kube-proxy flushes UDP conntrack on endpoint removal, so an
  established flow can be re-DNAT'd mid-stream at an unspecified time; the
  4002 close must go out while the conntrack entries still point at the
  draining pod. Don't re-derive this. ([docs/22](22-relay-scale-out.md))
- **`replicas > 1` requires `config.clusterMode: true`** — the chart
  refuses to render otherwise (two pods without federation split the
  publisher from the subscribers). ([docs/22](22-relay-scale-out.md))
- **The ClockMapping is rewritten per hop, never forwarded verbatim** across
  an edge pull — each pod's monotonic clock has an arbitrary epoch, so a
  forwarded mapping would corrupt viewers' capture→render latency by that
  epoch difference. ([docs/22](22-relay-scale-out.md))
- **An edge passes on its origin's close code; it doesn't reconstruct it.**
  The origin closes its edge sessions with 4000 or 4006, and the edge ends
  its own viewers with that code. Reconstructing the reason from the edge
  pod's state when the Lease went told every edge viewer 4000 for a
  moderator's kill: an IP ban names no broadcast on an edge pod, and an ID
  ban can reach its informer after the Lease deletion does. The Lease says
  *that* it's over, the origin says *why*; a Lease deletion waits a bounded
  500 ms for an attached pull to report. That kill never passes through
  `Server.terminate`, so the edge counts it in
  `gawk_moderation_terminations_total` itself, or the pod reports 0 for a
  kill it carried out. ([docs/59](59-close-notice.md) D2,
  [docs/22](22-relay-scale-out.md) Decision 10)

**Moderation and the admin portal (R39)**

- **client-go ≥ 1.35 defaults the `WatchListClient` feature gate ON, which
  makes a `SharedIndexInformer` fed by a `watch.FakeWatcher` never sync and
  never call `List`.** The reflector opens a streaming watch-list and waits
  forever for an `initial-events-end` bookmark the fake never sends. It fails
  as a silent 5-second timeout with **nothing logged below klog `-v=3`**, so
  the informer simply appears to do nothing. Fix in informer tests:
  `clientfeaturestesting.SetFeatureDuringTest(t, clientfeatures.WatchListClient, false)`.
  Production is unaffected — a real API server sends the bookmark.
  ([docs/42](42-admin-moderation-portal.md) §4.2)
- **A same-origin dev IdP's issuer must use the CONTAINER's listen port, not
  just the published one.** The compose portal lane's issuer is
  `http://localhost:8088/idp`, and gawk-admin fetches it from INSIDE its own
  container — where `localhost:8088` is its own loopback, so the /idp proxy
  loop only closes if the container LISTENS on 8088 too. Publishing
  `8088:8090` produced a portal that served fine while `/readyz` said
  `connection refused` on its own issuer forever. The compose file pins
  container port == published port == the ADMIN_URL port, with a comment
  saying the equality is load-bearing.
- **Two dev-stack image traps, one `up` apart** (2026-08-27): the
  `postgres:18` image refuses the classic `/var/lib/postgresql/data` mount
  point (mount `/var/lib/postgresql` — docker-library/postgres#37), and
  `rancher/kine` runs as `nobody`, so a named volume mounted anywhere but the
  image's own declared `/db` directory is root-owned and unwritable ("unable
  to open database file").
- **kube-apiserver 1.38 can't write through kine with
  `ConsistentGetFromCache` on** (Beta, default on from 1.38). Cache-backed
  updates and deletes send etcd txns with an empty `Else` branch; kine only
  recognises the `Compare`/`Put`/`Range` shape and answers "etcdserver:
  unsupported operations in txn request", so Lease renewals and
  `kube-bootstrap`'s POSTs fail. The compose lane runs the apiserver with
  `--feature-gates=ConsistentGetFromCache=false`; drop it only once a kine
  release accepts the new shape.
- **go-oidc's `RemoteKeySet` unblocks waiters before clearing its in-flight
  fetch entry**, so a verification arriving just after a FAILED fetch can join
  that stale in-flight and inherit its error — a spurious 401 that spends no
  rate-limit token and touches no network — instead of starting a fresh
  fetch. Production shrugs (the client's retry gets a clean fetch); a test
  asserting "the refilled token buys the next verification" flakes on loaded
  runners. `gawk-server/oidcauth/keyset_test.go`'s rotation-under-attack test documents and
  absorbs the window with a bounded retry.
- **`EventSource` cannot send an `Authorization` header**, so a bearer-gated
  SSE endpoint needs a `fetch` + `ReadableStream` parser instead
  (`gawk-telemetry/ui/src/lib/sse.ts`). Putting the token in the URL lands it
  in Ingress logs and history; a cookie brings back CSRF. Two traps come
  with the parser: an SSE event with **no `data:` line is never
  dispatched** (the server's final `event: expired` therefore carries
  `data: {}`), and the reconnect rules `EventSource` applied implicitly —
  retry delay, giving up on a non-2xx — must be written out by hand.
  ([docs/55](55-telemetry-oidc.md) D4)
- **Kubernetes readiness is pod-wide.** An unready pod leaves *every*
  Service that selects it. `gawk-telemetry` serves the public ingest and the
  OIDC-gated read surface from one pod, so its read-side `/readyz` (IdP
  discovery) must never be its readinessProbe: an IdP outage would pull the
  pod out of the ingest Service and 503 every viewer's telemetry. The chart
  keeps both probes on the ingest `/healthz` and CI asserts it.
  ([docs/55](55-telemetry-oidc.md) D8)
- **A push made with the default `GITHUB_TOKEN` starts no workflow run**, so
  a CI job that commits to a PR branch with it leaves the new head with no
  checks and branch protection unable to merge. That is one reason the
  `common-ts-lock` job is check-only rather than bumping locks itself.
  ([docs/55](55-telemetry-oidc.md) D10, §11)
- **oxlint refuses a path argument containing `..`**, so a consumer SPA
  lints `common-ts/` through an absolute path (`$(cd ../../common-ts/… &&
  pwd)` in the lint script). And `go run ./tools/<x>` does not work from the
  repo root, which has no `go.mod`: each tool is its own module, run as
  `go -C tools/<x> run . …`.
- **client-go's `LeaderElector.Run` returns for good on leadership loss** — it
  never re-campaigns: its godoc does note the stopped-holding-the-lease
  return, but nothing warns that campaigning again is the caller's job. A
  bare `go elector.Run(ctx)` therefore means a replica demoted once
  (one >RenewDeadline API-server blip is enough) never leads again, and the
  failure is the worst kind: every pod Ready and serving while the singleton
  background work (reconciler, janitor, webhook dispatcher) has silently
  stopped fleet-wide. Wrap it in a re-campaign loop, or treat return as fatal
  so the pod restarts; see `gawk-admin/internal/kube/leader.go`.
- **A Helm `pre-install` hook runs before the chart's own manifests**, so a
  migration Job cannot read a Secret the same chart creates. A chart that
  rendered its own CloudNativePG `Cluster` therefore deadlocked on every first
  install: Helm waiting for the Job, the Job's pod waiting for the DSN Secret
  Helm would not create until the Job finished. Moving the hook to
  `post-install` dodges it, but the real fix is upstream of Helm — **don't put
  the stateful database inside the stateless chart**. `gawk-admin` takes a
  connection to a Postgres that already exists (`postgres.dsn` /
  `postgres.dsnSecretRef`), which makes the database a *prerequisite* rather
  than a dependency of the release, and `pre-install` legal again: the schema
  is migrated before the Deployment rolls on a first install too, not only on
  upgrades. ([docs/42](42-admin-moderation-portal.md) §4.15)
- **Helm never upgrades a chart's `crds/` directory** — it installs those once
  and then leaves them alone forever, so a schema change in a later release
  silently does not apply. Ship CRDs from `templates/` (with
  `helm.sh/resource-policy: keep`, so uninstall does not cascade-delete every
  live custom resource) when the schema is expected to evolve.
  ([docs/42](42-admin-moderation-portal.md) D14)
- **CloudNativePG's generated application Secret is `<cluster-name>-app`**, and
  its `uri` key is a complete connection URI. That naming is the operator's
  contract, not a choice any chart makes — which is what lets a chart support
  CNPG without templating a line of it: `dsnSecretRef: {name: <cluster>-app,
  key: uri}` is the entire integration.
- **Postgres-backed Go tests that `t.Skip` without a DSN report as PASSES**, so
  a CI job that forgets to set the environment variable is green and proves
  nothing. The database is where the interesting invariants live (partial
  unique indexes, `FOR UPDATE SKIP LOCKED`, advisory locks), so the job has to
  assert the tests actually ran, not just that they did not fail.
  ([docs/42](42-admin-moderation-portal.md) AP4/AP8)
- **A raw broadcast ID is a join capability**, which is why `/statusz` carries
  the per-process HMAC'd key instead and the relay admin endpoints are
  credential-gated. **Events are the deliberate exception since 2026-09-22**:
  every event names its broadcast or room in cleartext, in `subject` and in
  `broadcastId`/`roomCode`, on the bus *and* in every webhook delivery — so a
  delivery is a join capability, and the operator picks a receiver on those
  terms. The `summary` sentence names them too ("broadcast ABC123 was
  terminated", "static room TuhisTestLab was created"). What still never
  rides an event, in any property or sentence, is a publisher IP. Ban *reasons*,
  room labels and nicknames ride too: they are free text the receiver sees.
  ([docs/52](52-event-contract.md) D9, [docs/42](42-admin-moderation-portal.md) D8)
- **…but relay logs are NOT a place where broadcast IDs are absent, and
  `docs/42` §5's "(existing discipline)" parenthetical is wrong about them.**
  The relay has always logged `broadcast_id` at Info: every publisher,
  subscriber and internal-edge session attaches it with `slog.With`
  (`internal/transport/server.go`), so does every hub (`internal/hub`,
  including the "broadcast terminated" line a kill ends at), and lease
  renew/release failures log it at Warn (`internal/cluster/cluster.go`).
  R39's own moderation lines were brought into line after review — the kill
  and the 451 name a broadcast by `broadcast_key`, the same HMAC'd handle
  `/statusz` uses, and the raw ID moved to the Debug line beside the
  operator-private ban reason — but the k8s source still logs the Ban CR's
  *name* at Info, and for an ID ban that name is `ban-id-<the id>` by
  construction (`moderation.CRName`). So treat "no raw IDs at Info+" as a rule
  for new code, not as a property the repo has: **do not build anything on the
  assumption that an aggregated pod log is free of joinable IDs.**
- **`= ANY($1)` with an empty array matches nothing, so "no filter" cannot be
  an empty array.** The `type` filter on `GET /api/v1/events` passes `NULL`
  and tests `$3::text[] IS NULL OR type = ANY($3)`; an empty array would have
  answered an empty feed to a caller who asked for everything — the same
  reassuring lie a null `banState` exists to prevent on the broadcast view.
  ([docs/49](49-admin-openapi.md))
- **Check `hasInstallScript` in the lockfile diff when a new npm dependency
  lands.** `swagger-ui-dist` depends on `@scarf/scarf`, which phones home from
  a postinstall script — on every `npm ci`, in CI and on every contributor's
  machine, opt-OUT rather than opt-in. gawk no longer ships it (R48's API page
  moved to Redoc, which does not depend on it), and that is luck rather than
  diligence: nothing in CI would have caught it.

  What "checked" looks like, from the dependency that replaced it: Redoc
  brings **`core-js`**, which also sets `hasInstallScript`. Its postinstall
  requires `fs`, `os` and `path` and nothing else — no network module, no
  `child_process` — and prints a funding banner, writing a marker file so it
  prints once. `ADBLOCK=1`, `DISABLE_OPENCOLLECTIVE=1` or a quiet
  `npm_config_loglevel` silence it. Benign, and the notices generator installs
  with `--ignore-scripts` regardless. Read the script; do not infer from the
  package's reputation. (Redoc 3 dropped `core-js`; the 2026-11-01 lockfile
  diff added no install script.) ([docs/49](49-admin-openapi.md))
- **Redoc 3 brings its own `BrowserRouter` unless it finds a router above
  it.** It is a react-router application, and on its own it writes every
  docs route into `location.pathname` — fatal in the hash-routed portal (a
  reload under an Ingress sub-path 404s, and the OIDC redirect URI is
  `origin + pathname`). The API view wraps it in a `HashRouter` with
  `basename="/api"`, and `react-router` is a direct dependency so the two
  share one module instance: a second copy would not count as "a router
  above it". ([docs/49](49-admin-openapi.md) OA6)
- **Redoc 3 rewrites any location its router hands it that is not one of its
  routes** — a `replace` navigation to the route the path most resembles.
  With the router at the hash root and Redoc's `basePath="/api"`, the
  portal's own `#/broadcasts` nav link reached Redoc before the portal
  unmounted the page and became `#/api/broadcasts` (the `broadcasts` tag),
  so the header's Broadcasts link only scrolled the reference. The base is
  the router's `basename` instead: react-router renders nothing outside it,
  so Redoc never sees a portal route. ([docs/49](49-admin-openapi.md) OA6,
  fixed 2026-12-21)
- **A CSS custom property derived on `:root` does not follow an override
  on a descendant.** `var()` resolves where the property is declared, so
  Redoc's `--sidebar-bg-color: var(--bg-color)` on `:root` keeps Redoc's
  value however `--bg-color` is overridden on a wrapper below it. Override
  the base tokens on the root itself — `ApiView.css` scopes that to the API
  page with `html:root:has(.gawk-redoc)`. ([docs/49](49-admin-openapi.md) OA6)
- **The served `openapi.json` has no path order.** `sigs.k8s.io/yaml` converts
  the YAML through Go maps, so `paths` (and every other object) comes out
  sorted alphabetically; `/api/v1/bans` leads, and `/api/v1/me` is buried. The
  repository YAML's order survives only in *arrays* — the top-level `tags`
  list, each operation's `parameters`. Anything that reads the served
  document for an order (the API page's Console picker did, and defaulted to
  "List bans") must take it from `tags`, which is also the order Redoc's
  sidebar shows. ([docs/49](49-admin-openapi.md) OA5)
- **`//go:embed` cannot reach outside its own directory**, so a file that has
  to live at a module root for other tools (`redocly lint`,
  release-please's `extra-files`, a human browsing the repository) needs a
  one-line package *at that root* to embed it — `gawk-admin/contract.go` is
  exactly that and nothing else. A symlink does not work either: embed refuses
  them. ([docs/49](49-admin-openapi.md))
- **A ban landing in the publish upgrade window removes the hub, so every
  early return between the hook and the ban re-check must prefer the ban's
  reason.** The re-check that makes the window airtight sits late, after the
  session is tracked — correctly, because that ordering is what guarantees
  either the kill sees the session or the check sees the ban. But the paths
  that return BEFORE it still have to report the right thing: a claim whose
  slot is held takes the deferred-depose path, and `TakeOverPublish` then
  fails with "not found" because the kill removed the hub, which used to
  close 4000 ("broadcast ended") instead of 4006 ("terminated by operator").
  Same window, right enforcement, wrong reason — and invisible, because the
  session dies either way. It surfaced as a one-in-dozens flake in
  `TestPublishBanLandingInsideTheUpgradeWindowStillCloses` (CI run
  35627508457), whose own claim subtest races the two paths; holding the
  first session open makes the bad path deterministic.
  ([docs/42](42-admin-moderation-portal.md) D6)
- **`moderationsrc.Start` must run after `SetCluster`.** A pod cold-starting
  in a namespace that already holds Ban CRs gets Add events within
  milliseconds, and the kill path reads the edge manager and the cluster
  coordinator. Started earlier, that is a data race, and a kill in the
  window tears the broadcast down locally but never deletes its origin
  Lease, so the rest of the fleet keeps routing viewers to a dead origin.
  `serve.Run` (shared by `gawk-server` and `gawk-relay`) builds every
  subsystem, connects them, and only then starts the sources
  (`startSources`); `TestABanPresentAtStartupKillsThroughAConnectedRelay`
  asserts it. ([docs/42](42-admin-moderation-portal.md))

**Rooms (R42)**

- **Room codes share the broadcast-ID alphabet and length, so every
  per-ID construction needs domain separation.** An unprefixed HMAC over
  the code would make a broadcast's resume token the creator token of an
  identically named room. The creator token is `HMAC(key,
  "gawk-room-creator-v1" ‖ 0x00 ‖ code)`; the broadcast construction is
  untouched. The same rule applies to the mint-time mirror check: the hub
  never mints an ID that names a live room and the room registry never
  mints a code that names a live broadcast (`hub.Hooks.IDReserved`).
  ([docs/44](44-rooms.md) D3, §11)
- **A client cannot compute an HMAC'd key it does not hold the key for.**
  Anything that must be reported by a client under the fleet's obfuscated
  identity — the telemetry room key — has to be handed to it in-band, which
  is why `RoomState` carries the key. Do not "fix" this by letting clients
  post raw codes for hashing server-side. ([docs/44](44-rooms.md) §11)
- **A WebTransport session close discards unread stream data.**
  webtransport-go's `CloseWithError` cancels reads on every stream, so a
  record and the close that follows it can share a packet and the record is
  lost. The room registry writes the `RoomEnding` record, then a close
  sentinel *in order* on the writer goroutine, then waits a short settle
  before the 4007 — the same shape as the drain window (docs/22). A
  "send then immediately close" anywhere else on a stream has the same
  bug. ([docs/44](44-rooms.md) §11)
- **Closing a room control session does not detach your stream.** The
  relay keeps an attachment across a session end so a reload doesn't pull
  the stream out (docs/44 §4.4). A client that leaves a room by choice
  must send `Detach` itself, and must close the session only after the
  relay's `AttachmentRemoved` arrives: `RoomSession.stop()` releases the
  writer synchronously, so a command queued just before it is dropped
  unsent. This is the client-side twin of the close-discards-data gotcha
  above. The web broadcaster's Leave room did neither, so the stream kept
  playing to the room after its owner had left. ([docs/44](44-rooms.md)
  §4.9 revision 2026-10-02)
- **A room ends when RoomEnding arrives, not on the 4007.** Chrome never
  reads the 4007 (see webtransport-go above), so every room end reached it as
  "Connection lost.". The client took that for an abrupt drop and looped
  "Reconnecting to the room…" against a room that was gone. `RoomEnding` is
  the room's in-band close notice, and `RoomSession` treats any session end
  after it as the end, whatever the code. ([docs/44](44-rooms.md) §4.6,
  [docs/59](59-close-notice.md) D5)
- **A room link's `?rt=` grant has one format, and it is the SPA's.**
  `grantHandoff.ts` reads `c:<hex32>` as a creator token and `a:<secret>`
  as an attach key; a bare value is read only as a creator token. The
  native apps sent both bare, so a static room's attach key never reached
  the room view (or, being 32 hex digits, was taken for a creator token).
  Anything that builds or parses a room link formats the grant with the
  prefix and parses it the way `parseGrant` does. The desktop apps' copy is
  `gawk_engine::RoomGrant`. ([docs/60](60-desktop-redesign.md) D14)
- **Per-participant events must not consume the room sequence.** A
  `CommandRejected` goes to one participant; giving it a seq would make
  every other client detect a gap and resync in lockstep. The rule is
  "a gap is `seq > last + 1`", not "seq must increase by exactly one".
  ([docs/44](44-rooms.md) §4.6)
- **Read a `SetX` seam's result only after calling it.** The `/statusz`
  rooms section was nil in production for a whole chunk because main read
  the transport's stats source before `SetRooms` installed the registry —
  every unit test constructed things in the other order. Any "install then
  read" pair in `main.go` deserves a test against the real `Server`.
  ([docs/44](44-rooms.md) §11)
- **The relay's mux prefers a literal segment over a pattern**, so
  `CONNECT /room/new` and `CONNECT /room/{code}` coexist without a reserved
  character in the code alphabet — but only because `new` can never be a
  valid code (lower-case, three letters short of a dynamic code, and not a
  slug an operator would pick). Don't register a literal that a slug could
  legitimately spell.
- **A minted room's attachment has no owner participant.** The minting
  session attached implicitly, so a reconnected minter cannot detach until
  it re-attaches; both native broadcasters send an idempotent `Attach`
  after every snapshot for that reason. ([docs/44](44-rooms.md) §11)
- **Enabling rooms in `gawk-admin` is a Kubernetes-RBAC posture change**:
  the portal needs `secrets` get/create/update/delete for attach-secret
  Secrets, and RBAC has no per-name grant that survives a create, so a
  portal compromise with rooms on reads any Secret in the namespace. Keep
  gawk in a namespace that holds nothing else. ([docs/44](44-rooms.md) §11,
  `gawk-admin` chart `rbac.yaml`)
- **"Is this broadcast known" is a fleet-wide question in cluster mode,
  and the hub's lifecycle hooks fire on the origin pod, not the room's
  home.** Mint, attach and the refresh poll asked only the local hub, so
  on any pod other than the publisher's a live broadcast was 404 and an
  off-pod attachment never went away or expired — the home pod's registry
  never sees `OnPublisherClosed`/`OnBroadcastExpired` for it. The answer
  is the origin lease (`Coordinator.Lookup`, served from the informer
  cache — never a Get per attachment per second), and the poll is the
  lifecycle for such an attachment. Two traps travel with that: an
  informer cache that has not synced is *empty*, not "no leases", so
  anything that turns "unknown" into an action must wait for the sync
  (`WaitLeaseSync` gates `RunRefresh`); and the fleet-global viewer count
  G lives on the origin, so an off-pod broadcast nobody local watches
  reports 0 viewers. ([docs/44](44-rooms.md) §11.1)
- **A drain's `Release` races the status writes the drain itself
  triggers.** Closing the home's sessions makes them leave, the
  `RoomEmpty` stamp is a status write on the same CR, and a `Release`
  that treats a 409 as failure leaves the holder in place — the
  reconnect then waits out the staleness window. Every status writer on
  a CR retries a Conflict from a fresh Get; the fake dynamic client
  enforces no resourceVersion CAS, so a fixture without the hand-rolled
  reactor (`installCAS` / `installRoomCAS`) last-writer-wins and hides
  exactly this. ([docs/44](44-rooms.md) §11.1)
- **A chart Role's verbs must match the client call, and no fake checks
  them.** `UpdateStatus` needs `update` on the `…/status` subresource,
  `Patch(…, "status")` needs `patch`. The R74 relay chart granted
  `pops/status` get/patch while `popsrc` wrote with `UpdateStatus`, so on
  the first real cluster every pairing failed with a bare `503`; the fake
  dynamic client and the in-process harness accept any verb, and the kind
  tier runs no `gawk-relay`. `popsrc/rbac_test.go` now reads the chart's
  rule and checks every verb the writer sends. On the cluster the error
  is the relay's `pop pairing refused after upgrade` log line; and note
  that `kubectl logs -l …` tails only 10 lines per pod unless given
  `--tail=-1`. ([docs/76](76-pop-relays.md) §9)

- **A guard that suppresses a doomed command also suppresses its
  rejection, and a rejection was the only thing wired to copy.** A
  broadcaster joining a gated static room with no attach secret is
  admitted as a watcher: the join succeeds and `RoomState` simply arrives
  without `ROOM_STATE_FLAG_ATTACH_OK`. The client's attach effect is
  guarded on that flag — rightly — so no `Attach` went out, so no
  `CommandRejected` came back, so nothing said why the broadcaster's own
  stream was missing from the room they were standing in. Whenever a
  client skips a command because a capability flag says it would be
  refused, the *flag* now owes the user the sentence the rejection used to
  carry. (Since 2026-12-30 the secret is itself a command, `PresentSecret`;
  only a refused join, an older relay or a session out of tries re-dials
  with it.) ([docs/44](44-rooms.md) §11.1)

- **Never name a shell variable `HOME` in an e2e script.** `rooms-assert.sh`
  used `HOME` for the home pod and set it to `""`; every child `kubectl`
  from that line on had no `~/.kube/config`, fell back to the runner pod's
  in-cluster config and talked to the **host cluster** — where `rooms` is
  "no such resource type", `bans` (which prod has) still resolves, kind's
  pods do not exist and the raw path answers Forbidden for the ARC service
  account. Three kind runs read as a broken CRD or a kubectl cache race
  before the raw-path read carried the service-account name. The fix is a
  rename; the lesson is that "kubectl sees a different cluster" is on the
  list whenever a kind assert contradicts the relay's own logs.
  ([docs/44](44-rooms.md) §11.2, PR #302)

- **An informer view can be OLDER than your own write, so it cannot fence
  anything on its own.** A reflector serves what it has: its initial list can
  predate a write this process just made, a watch event can arrive late, and a
  relist after a watch error replays whatever the API server had then.
  `roomcluster.observe` treated any view that did not show this pod's lease as
  a force-take, so a pod could drop a room lease it genuinely held — cancelling
  its renew loop and handing the room away — because its own informer replayed
  the pre-adopt entry. Fence on a monotonic field instead (here the lease
  generation, `home.Generation + 1` per take) and leave what a view cannot
  settle to the authoritative read. It surfaced as a flaky
  `TestRenewLoopKeepsTheLeaseLive` (CI run 35539921560); `GOMAXPROCS=1` is
  worth trying as a way to make this class of scheduling-dependent bug
  deterministic, but it is not a reliable lever — it reproduced 25/25 on one
  machine and 0/25 on another. The direct test
  (`TestAStaleInformerViewDoesNotDropAHeldLease`) needs no scheduling luck and
  is what pins it. ([docs/44](44-rooms.md) §4.5)
- **An informer's delete handler can run after the object that replaced it
  was added — and taken.** The informer updates its cache before it hands
  events to the handlers, which run later on their own goroutine, and a pod
  claims a room CR straight from the API, not from the cache. So when an
  operator deletes and recreates a Room CR, the first one's delete can reach
  `roomcluster.observeDelete` after this pod adopted the second, and
  matching by name ended the new room ("room ended", lease dropped, camera
  sessions closed). Tell incarnations apart by `metadata.uid`: the held
  lease carries the UID it was claimed on, and a delete whose UID differs
  from it, or from the cached CR when the pod holds nothing, is ignored.
  The fake dynamic client assigns no UIDs, so tests that rely on this set
  them. ([docs/44](44-rooms.md) §4.5)
- **A bidirectional pipe must race both copies, not wait on one.** The room
  proxy waited on `io.Copy(participant, upstream)` and ran the other
  direction in a goroutine; a blocked read never notices that the *other*
  side's stream died, so in a quiet room a departed proxied participant
  stayed on the home's roster (no `ParticipantLeft`, no empty grace) until
  the next room event failed a write against its dead stream. Whichever
  copy ends first must close the other side.
  ([docs/44](44-rooms.md) §11.1)
- **The native dial can send a CONNECT twice.** The engine gives a dial
  attempt 5 s and then starts over on a fresh endpoint
  (`DIAL_ATTEMPT_TIMEOUT`, R65 IO5), and an attempt can time out after the
  relay has already acted on it. A pre-upgrade side effect therefore runs
  twice: on a loaded CI runner, `/room/new` minted a room and the second
  attempt's mint was refused 409 because the broadcast was already
  attached. A CONNECT route whose side effect would refuse a repeat must
  answer that repeat instead, as the mint now does with the minter's room.
  ([docs/44](44-rooms.md) §11.1)

**PoP relays (R74)**

- **Room control sessions receive server-opened uni streams since R74.**
  The `0x18`/`0x19` notices ride `/room` sessions as well as `/echo`,
  `/publish` and `/subscribe`, so a room client must ignore a uni stream
  type it does not know. The web viewer's uni-stream allowlist
  (`connection.ts`) cancels unknown types and counts them as
  `carrier.malformed`. ([docs/76](76-pop-relays.md) §9)
- **Each notice on the `/echo` probe has its own uni stream, and home's
  `0x19` offer can arrive after the `0x10` identity.** A probe that stops
  reading after the identity misses the offer.
  ([docs/76](76-pop-relays.md) item 43)
- **`cluster.Delete` is a no-op on a `gawk/pop` Lease**, so a hub's grace
  expiry never ends a PoP reservation. Only `DeleteReservation` (release or
  revoke) or the janitor's sweep of reservations whose renewal went stale
  removes one, and dormant reservations stay alive only while the
  link-home pod renews them every `poplink.LeaseRenew`.
  ([docs/76](76-pop-relays.md) item 14)
- **An edge hub's only internal subscribers are PoP downlink legs, and they
  are demand.** Linger-out (`ExpireEdgeIfViewerless`, the reservation wait)
  counts every subscriber, and the upward `ViewerCount` includes the legs'
  party viewers. Counting only external subscribers would let an edge pod
  that serves just a PoP linger out under it and drop the party's viewers
  from `G`. ([docs/76](76-pop-relays.md) item 23)
- **A `/pop/*` handler never calls `rateLimited` or the IP-ban check.** PoP
  traffic is exempt from both by design, and
  `transport/pop_moderation_test.go` and `pop_routes_test.go` pin it.
  `/pop/*` has its own failure limiter instead.
  ([docs/76](76-pop-relays.md) §6.9)
- **`popsrv` imports `transport`, never the reverse**, so a test in package
  `transport` cannot use `popsrvtest.StartHomeAndPop`; put it in an external
  `transport_test` file. The harness is in `popsrv/popsrvtest` so it is not
  linked into the binaries, which means a test in package `popsrv` cannot
  use it either: fleet tests there are in package `popsrv_test`, and what
  they need from inside the package goes through `popsrv/export_test.go`.
  ([docs/76](76-pop-relays.md) §10)
- **The `Pop` and `Room` CRDs are structural: a field missing from the
  chart's schema is silently pruned on write.** A new spec field needs its
  schema entry and an envtest row in
  `gawk-admin/internal/kube/envtest_test.go`. ([docs/76](76-pop-relays.md) §9)
- **A PoP's card says `waiting-for-pairing` whenever
  `status.credential.pairingTokenSHA256` differs from
  `spec.pairing.tokenSHA256`**, including right after a Re-pair while
  `status.link.connected` is still true from before. That credential is
  already refused, and the link-home pod closes the link with `bye{repair}`.
  ([docs/76](76-pop-relays.md) §7.2)
- **A Host-header check alone does not stop CSRF against the loopback
  console.** A cross-site page can POST to `127.0.0.1` with `Host:
  127.0.0.1`. The `Origin`, `Sec-Fetch-Site` and `application/json` checks
  are what refuse it; keep all three. ([docs/76](76-pop-relays.md) §7.1)
- **A party wall tile is not an R42 attachment for the one-room rule.**
  Wall tiles live in `roomsrv.Registry.walls`, not `attached`, so anything
  that looks up "the" room of a broadcast must look at both (`roomsOfLocked`):
  a lookup in `attached` alone misses the wall's live flag and expiry. Until
  2026-10-24 joining a room took a broadcast off the wall, and the first
  party's wall stayed empty. ([docs/76](76-pop-relays.md) OD17, item 34)
- **The named tier's DNS check compares the answer with the PoP's own LAN
  address, from the system resolver and a public one.** A venue router
  with DNS-rebinding protection drops private answers for public names, so
  the join QR must not move to the named URL just because a certificate
  exists. ([docs/76](76-pop-relays.md) item 38)

**Content screening (R40)**

- **The relay's `publisherSessionId` is empty whenever telemetry is off** —
  it is the R28 telemetry handle, not a session identity. Anything that
  must notice "a new publisher session" (the sampler's window reset,
  gawk-admin's sample numbering and its `ended` resolution) keys on the
  **publisher epoch** the hub mints on every claim instead.
  ([docs/71](71-content-flagging.md) §9.1)
- **NudeNet's GitHub release downloads redirect anonymous clients to a
  sign-in page** (seen 2026-10-13; other repositories' release assets still
  download). The chart pins the weights by the **API asset route**
  (`api.github.com/repos/…/releases/assets/<id>`), which serves the bytes
  only with `Accept: application/octet-stream` and JSON metadata otherwise —
  a downloader that forgets the header gets a few hundred bytes of JSON and
  a SHA mismatch, not an error that says why. ([docs/71](71-content-flagging.md) D5)
- **Both NudeNet exports take any input size**, so the 640m weights load
  and run at `-model-input 320` without complaint — only fixed-shape models
  can be checked at load. Pair `model.url`/`model.sha256` with
  `model.inputSize` yourself. ([docs/71](71-content-flagging.md) §9.5)
- **ffmpeg decodes a truncated keyframe into a smeared picture and exits
  0.** Error concealment fills in what is missing; without `-xerror` the
  sampler would score that picture as a real frame. With it, a concealed
  frame is a decode failure — neither counted nor windowed (D20).
  ([docs/71](71-content-flagging.md) §9.5)
- **A whole-frame average is diluted by the letterbox.** The model input is
  the frame scaled to fit a square and padded with black, so a 16:9 frame
  fills 56% of it; the test model scores its magenta share as a ratio over
  the lit pixels, or a solid magenta 16:9 frame would score 0.56 and never
  trip. ([docs/71](71-content-flagging.md) §9.6)
- **ONNX Runtime's official Linux builds phone home, and 1.29.0 segfaults
  doing it on distroless.** Telemetry to Microsoft is on by default unless
  `ORT_DISABLE_TELEMETRY=1` is in the environment when the library
  initializes; in an image with neither `/bin/sh` nor `/etc/machine-id` its
  device-ID fallback `popen`s, fails, and `pclose(NULL)` kills the process
  inside `CreateEnv` (microsoft/onnxruntime#32173). The test stage passed
  on the Go builder, which has a shell — only the runtime-check stage,
  running on the runtime's own base, caught it. `detect.Init` sets the
  variable itself, so no deployment can forget it.
  ([docs/71](71-content-flagging.md) §9.5)
- **`RLIMIT_AS` lands on the Go helper before the exec, and the Go
  runtime is already over it.** The `ffmpeg-exec` helper sets the cap on
  itself and then execs ffmpeg; any mmap in between is `fatal error:
  runtime: cannot allocate memory`. Allocating nothing in `ExecHelper` was
  not enough: the finalizer goroutine, running on another thread, grew its
  stack in that window, and a blocking `syscall.Syscall` lets sysmon start
  a new thread. Under `-race` on a loaded CI runner it failed most runs
  (2026-11-20). The helper builds execve's arguments first, then drops to
  `GOMAXPROCS(1)` with GC off, and issues the cap and the exec as raw
  syscalls, so no other goroutine can run.
  ([docs/71](71-content-flagging.md) D4)
- **`content_flag.observed` never reaches an unfiltered webhook.** It is
  opt-in: a webhook receives it only when its R49 `events` filter names it,
  so turning on `observe` mode cannot page an existing pager — and a webhook
  meant to show observed flags must name the type explicitly.
  ([docs/71](71-content-flagging.md) D16)
- **A sampler pod on an unreachable node is never replaced by itself.** A
  StatefulSet will not run two pods of one name, and the old one stays
  Terminating until its kubelet confirms; a plain `kubectl delete pod`
  changes nothing. Force-delete it (`--grace-period=0 --force`) or apply the
  `node.kubernetes.io/out-of-service` taint; until then its share of the
  fleet is unscreened, which `GawkSamplerShardsMissing` makes loud.
  ([docs/71](71-content-flagging.md) D22, [self-hosting §13.4](self-hosting.md#134-two-alerts-and-what-to-do-about-them))
- **In the compose stack, the OIDC issuer only resolves from inside
  gawk-admin.** It is the portal's own origin (`localhost:8088/idp`), and a
  client-credentials client discovers its token endpoint from the issuer, so
  the screening lane's samplers join gawk-admin's network namespace — any
  other container that needs a token from the dev IdP has to do the same.
  ([docs/41](41-local-dev-stack.md) §4.5)

**Room voice through Mumble (R79)**

- **Murmur does not refuse a second login of the same name from the same
  address: it disconnects the first as a ghost** ("You connected to the
  server from another device"). Every bridged user of a bridge pod shares
  its address, so retrying on `UsernameInUse` alone (D9) would let two
  `Alice [web]`s kick each other off in a loop. The bridge keeps a per-pod
  name registry and checks the server's user list before it dials; two pods
  behind one SNAT address can still ghost each other.
  ([docs/80](80-mumble-bridge.md) §11.5)
- **Murmur refuses to create a temporary channel for a client without a
  certificate** (`PermissionDenied: MissingCertificate`), whatever the ACL
  says. Every bridged connection presents a fresh self-signed certificate it
  never stores. ([docs/80](80-mumble-bridge.md) §11.5)
- **A client reporting version ≥ 1.5.0 gets murmur's protobuf audio format
  over the TCP tunnel; ≤ 1.4.x gets the legacy one.** Measured on murmur
  1.5.939 and 1.6.870. The bridge speaks only the legacy format, so it
  refuses a configured `-mumble-client-version` outside 1.2.4–1.4.x.
  ([docs/80](80-mumble-bridge.md) §11.5)
- **Murmur's compiled-in username rule accepts `Alice [web]`; the rule its
  sample ini shows as the default does not.** 1.6 also refuses non-ASCII
  letters where 1.5 accepts them. An operator who copies the sample line
  gets the bridge's `_` fallback names (`Alice_[web]`).
  ([docs/80](80-mumble-bridge.md) §11.5)
- **The `mumblevoip/mumble-server:v1.6.870` image honours
  `MUMBLE_SUPERUSER_PASSWORD` only on its very first start**; after that the
  SuperUser password is whatever the database holds. The bridge's test
  script sets it again with `docker exec … --set-su-pw`; the compose voice
  lane uses 1.5.939, where the variable works. (`gawk-mumble-bridge/testdata/murmur.sh`)
- **A draining bridge pod takes the room's observer with it, so the
  relay answers the 4002 rejoin with `VoiceJoin` Unavailable** for the
  second or so until the home redials the observer onto another pod. A
  client that treats that as "voice is down" stops rejoining after every
  rollout; during a rejoin it is another rejoin. Only the two-pod e2e had
  the topology to show it. ([docs/80](80-mumble-bridge.md) §12.3)
- **The voice room events are out of sequence.** `VoiceTicket`,
  `VoiceRosterUpdated` and R91's `VoicePrivacy` carry the room's current
  `seq` without advancing it, because they go only to the participants that
  asked for them; a client must handle them before its duplicate check, as
  it does `CommandRejected`. A new one dropped into the sequenced path is
  discarded as a stale delta, silently. ([docs/80](80-mumble-bridge.md)
  §11.1 C2, [docs/95](95-calls.md) §5.3)
- **A room's voice state is created before its camera state.** Mint and
  adoption call `applyMumbleLocked` and then `applyCamerasLocked` under one
  hold of the registry lock, so anything that depends on both (whether the
  room asks the bridge for a private channel) is false if it is recorded
  when the voice state is built. Compute it from the room when it is read.
  ([docs/95](95-calls.md) §5.3)
- **The bridge's Mumble access token is a credential, not a label.** Any
  native client can send it and land in `#<token>`, with every grant the
  bridge has, past a channel's `@all` deny included. The reference
  deployment first used the bridge's own name, which the observer's client
  version shows to everyone on the server, and rotated it to a random
  value. ([docs/80](80-mumble-bridge.md) §12.5, self-hosting §15.1)
- **A root ACL entry for the bridge does not reach a channel that denies
  `@all` Enter**: the channel's own deny comes later in the evaluation and
  wins, so the observer is refused (`not allowed to Enter`, reason
  `permission_denied`) until the channel gets its own `#<token>` entry.
  ([docs/80](80-mumble-bridge.md) §12.5)
- **Rotating a `gawk-voice` key needs a pod rollout.** Both charts read the
  Secret into env, and nothing hashes an external Secret into the pod
  template, so the pods keep the old value until they restart.
  (self-hosting §15.1)
- **Chromium's `AudioEncoder.flush()` emits an extra padded Opus packet on
  every call**, so a voice client flushes only at the end of a talk spurt;
  **`AudioData` does not exist inside an AudioWorklet** in any engine, so a
  worklet capture node posts PCM out; **Firefox ignores Opus `bitrate`**
  (~57 kbit/s for a 40 kbit/s request). (`docs/assets/80/RESULTS.md`)
- **A native Mumble client can send its 10 ms packets in clumps.** One on
  Linux (1.5.939, KDE Flatpak) was measured on the reference server at a
  0.2 ms median inter-arrival and up to 126 ms late against its own seq
  clock, against ≤ 15 ms for a web speaker. A fixed 60 ms voice cushion ran
  dry on every long gap: a pop every ~2 s, for that one speaker only.
  Native Mumble listeners never hear it (adaptive jitter buffer, Opus PLC).
  Voice playback sizes the cushion per speaker from the measured lateness and
  remembers it across pauses. Chromium's `AudioDecoder` output timestamps
  also ignore input gaps, so the jitter buffer can never see a lost packet
  from the timestamps. ([docs/80](80-mumble-bridge.md) §12.6)
- **A Mumble transmission end is not the end of the audio.** A client with
  flapping voice activation sends a terminator and starts the next
  transmission 0–50 ms later, seq reset to 0, several times a second.
  Flushing the sink there cut the end of each word and then played silence
  until the cushion refilled; a new spurt re-anchors the jitter buffer's
  timeline and keeps the queue. ([docs/80](80-mumble-bridge.md) §12.7)
- **Decode every Mumble transmission on a fresh Opus decoder.** Mumble's
  client resets its encoder at each transmission start
  (`OPUS_RESET_STATE`) and its listeners start each one on a new
  `AudioOutputSpeech`. Keeping one decoder per speaker garbled every
  restart's first ~20 ms (onset SNR ~7 dB against ~51 dB fresh), heard as
  "mumbled" or crackling from a speaker who restarts often. Restart in the
  decoder's output order, after the old codec drained, or its last outputs
  land on the new timeline. ([docs/80](80-mumble-bridge.md) §12.8)
- **A jitter buffer behind WebCodecs cannot conceal.** `AudioDecoder`
  decodes a packet when it is given one and has no call for "the packet
  did not come", so a buffer of its PCM that runs dry can only play
  silence, with a click at each edge. Concealment needs the decoder asked
  at playout time: room voice buffers the *packets* and decodes them with
  libopus in the worklet. ([docs/94](94-voice-playout.md) D1)
- **Queue depth is not lateness.** A bursty speaker's queue is below its
  target whenever their last packet ran late. Rebuilding the cushion from
  the depth at each short pause turned 0–50 ms flaps of a talk gate into
  audible gaps, for that speaker only. Place packets on a timeline by seq
  and keep the delay as its own number. ([docs/94](94-voice-playout.md)
  D4)
- **A lateness quantile sits under a bursty speaker's peaks.** Inside a
  clump only the first packet is at the peak, so the 0.98 quantile of one
  speaker's lateness was 60 ms while his sentences reached 70–90 ms: 11
  concealments in 99 s. The peak his late runs keep reaching (the
  second-highest lately, so one stall is not chased) took it to 4.
  ([docs/94](94-voice-playout.md) D8, §9.1)
- **A gawk web speaker's seq counts through pauses; a Mumble client's
  restarts at every transmission.** Only the first tells a listener how
  long the pause was. ([docs/94](94-voice-playout.md) D4)
- **A page Playwright fulfils by request interception is in the public
  address space**: Chrome for Testing 159 refuses its WebTransport dial to
  a relay on a private address (`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`)
  until `LocalNetworkAccessChecks` is disabled, and a worklet's
  `addModule` fetch is not intercepted at all (load it from a blob).
  Headless Firefox's WebTransport dial never answers from such a page.
  ([docs/94](94-voice-playout.md) §9.3)

**Murmur's Ice interface (R85)**

- **Murmur 1.6.870 (1.6.x RC1) segfaults when the most recently
  registered Ice `ServerCallback` is dead and any server event fires, and
  with a dead callback earlier in the list it removes the live one after
  it instead.** A process that registers a callback and can die without
  `removeCallback` can take the whole Mumble server down. Fixed upstream
  in `a780cc9259` (#7402), released in 1.6.1001 (RC2); 1.5.939 isn't
  affected. The bridge never registers a callback on 1.6.870.
  ([docs/89](89-mumble-ice-roster.md) §3 F1–F3)
- **Murmur drops an Ice callback registration after one refused delivery
  and doesn't tell the client.** Events simply stop. Calling `addCallback`
  again restores it, and is a no-op while it is still registered, so the
  bridge re-adds it on a timer. ([docs/89](89-mumble-ice-roster.md) §3 F13)
- **An Ice callback endpoint that blackholes freezes murmur's whole event
  loop** for about twice the endpoint's `-t` timeout, because murmur
  delivers callbacks synchronously and Ice retries the connect once. With
  no timeout (`-t -1`) that was 4.5 minutes for every user on the server.
  Always register a short timeout. ([docs/89](89-mumble-ice-roster.md) §3
  F15)
- **`icesecretread` allows `getUsers` and `getChannels` but not
  `addCallback`**, which needs `icesecretwrite`.
  ([docs/89](89-mumble-ice-roster.md) §3 F4)
- **Murmur 1.6 numbers its default virtual server `0`, 1.5 numbers it
  `1`.** Ask `Meta.getBootedServers` for its identity instead of
  hard-coding `s/1`. ([docs/89](89-mumble-ice-roster.md) §3 F8)
- **Murmur's Ice exceptions have different base types by version**
  (`ServerException` on 1.6, `MurmurException` on 1.5). Match on the
  most-derived type ID. ([docs/89](89-mumble-ice-roster.md) §3 F9)
- **Murmur's login channel tree leaves `temporary` out.** A Mumble client
  that connects after a temporary channel was created sees it as
  permanent; only clients connected at its creation, and Ice, know it is
  temporary. Count temporary channels in Ice, not in a connection's tree.
  Measured on 1.5.939 and 1.6.1001. ([docs/89](89-mumble-ice-roster.md) §3
  F18)
- **A container can't always reach the host through the docker gateway.**
  On the self-hosted runners and dev machines the host firewall drops it,
  and an Ice callback to `host-gateway` then fails exactly like a
  blackholed address. The tests' murmur with Ice runs on the host network
  instead. ([docs/89](89-mumble-ice-roster.md) MI1)

**A private Mumble channel for a call (R91)**

- **Anyone on the Mumble server can enter a fresh temporary channel, and
  can listen to it without entering.** `@all` has Enter by default, and
  Listen (0x800, the channel listeners of Mumble 1.4) is its own
  permission: an ACL that denies Enter alone still lets a client outside
  hear everything. Deny both. ([docs/95](95-calls.md) §10)
- **An ACL does not remove who is already there.** Someone inside when the
  ACL is set stays and keeps hearing, and so does a channel listener; a
  `UserState` from another connection that removes their listening is
  ignored. The only way to be rid of a listener is to remove the channel.
  The bridge does not: it lists them in the room's roster instead.
  ([docs/95](95-calls.md) §10, D12, OD14)
- **Murmur refuses a temporary channel inside a temporary channel**
  (`TemporaryChannel`), so "lock one, then make the real one inside it" is
  not available. ([docs/95](95-calls.md) §10)
- **`SetACL` replaces the entry that gave the creator Write.** Murmur gives
  the creator of a temporary channel an entry for its certificate hash
  (`$<hash>`: Write, Traverse); the ACL message replaces every own entry,
  that one included. The new ACL must grant Write to a group the
  connection is in, or the next read is refused. Murmur adds the `$<hash>`
  entry back only when the setter would otherwise have no Write at all.
  ([docs/95](95-calls.md) §10)
- **Murmur gives a new temporary channel the ID of the one just removed.**
  1.5.939 hands out the lowest free ID and 1.6.1001 numbers a lone
  temporary channel 2147483647, so on both "the channel ID still exists"
  does not mean "my channel still exists": a session waiting for its
  removed channel to disappear can find another pod's new channel under
  the same ID. The bridge's Mumble client
  numbers the channels it is told of (`Channel.Instance`) and compares
  that. The in-process fake numbers them the same way.
  (`gawk-mumble-bridge/internal/mumble/client.go`)
- **Murmur announces an ACL change to every connection, in order.** After
  an ACL is set it sends each client a `ChannelState` with
  `is_enter_restricted` (field 12), and the login tree carries it too. That
  is how a connection can tell who was in a channel before its ACL took
  effect (their `UserState` came first) from who entered after it (and so
  passed it), and how another pod's connection knows a channel has been
  locked without being able to read its ACL. `can_enter` (field 13) is
  missing from the `ChannelState` that announces a new channel, so a fresh
  channel reads as one you cannot enter: don't use it.
  ([docs/95](95-calls.md) D12, `gawk-mumble-bridge/internal/bridge/mumbleconn.go`)
- **A client that "creates" a channel may only have joined one.** Two
  bridge pods create a room's channel at the same moment; a helper that
  looks first and joins an existing channel puts the loser inside the
  winner's channel before its ACL is set, and the winner then has to treat
  it as a stranger. Where it matters who created the channel, always send
  the create and read murmur's `ChannelName` refusal
  (`Client.MakeChannel`), then wait for the restriction before entering.
  Measured: one removed channel in twelve races before the fix.
  (`gawk-mumble-bridge/internal/bridge/mumbleconn.go`)
- **A murmur listener's listening ends with the channel**, also when the
  next channel gets the same ID: a connection made afterwards is not told
  of it and the listener hears nothing from the new channel. Measured on
  1.5.939 and 1.6.1001. ([docs/95](95-calls.md) CL2)
- **Murmur 1.6.870 (1.6.x RC1) gives every temporary channel the ID
  2002.** Three temporary channels created one after another, all still
  occupied, were all 2002, and every client saw only the last. With four
  alive under one parent, murmur died when the parent was removed. It also
  keeps its permission cache for the ID when a client removes the channel:
  the next channel refuses a tokenless client before any ACL is set and
  refuses its own creator Write, so a call's channel made again after
  its creator removed one cannot be locked there and is reported not
  private. A channel that empties by itself leaves nothing behind. This is
  murmur's, not the lock's: two dynamic voice rooms at once collide on
  1.6.870 with or without cameras. Measured 2026-12-06; 1.6.1001 does
  neither. The integration tests never hold two temporary channels at
  once for this reason.
  (`gawk-mumble-bridge/internal/bridge/murmur_private_integration_test.go`)

**Real client addresses in Mumble (R88)**

- **Murmur rejects a banned address with a TCP reset**, during the TLS
  handshake. Through a proxy that closes with a FIN when it can't reach
  murmur, "murmur is down" looked exactly like "you are banned" until the
  proxy passed murmur's reset on as a reset. ([docs/92](92-mumble-real-client-addresses.md)
  §3 F8, F9)
- **`IP_TRANSPARENT` needs only `CAP_NET_RAW`.** Only installing the
  loopback policy routes needs `CAP_NET_ADMIN`, so the routes go in an init
  container and the proxy runs with one capability. ([docs/92](92-mumble-real-client-addresses.md)
  §3 F11)
- **`ip rule add` is not idempotent**: running it twice leaves two
  identical rules. Neither is netlink's `NLM_F_EXCL` for a rule without
  `FRA_PRIORITY`: the kernel gives each one a new priority, so they never
  count as the same rule. Check before adding. ([docs/92](92-mumble-real-client-addresses.md)
  §3 F12, F15)
- **Check whether murmur is listening by listing sockets, not by
  connecting.** Each connection is a `New connection` line in murmur's log
  and counts towards autoban for its address. Listings are per-namespace,
  so a sidecar sees murmur's LISTEN socket. Use inet_diag, not
  `/proc/net/tcp6`: only inet_diag says whether a `::` socket is v6only,
  and murmur's `host=::` is (measured on 1.5.939 and 1.6.1001; a blank
  `host=` binds a dual-stack `::`). ([docs/92](92-mumble-real-client-addresses.md)
  §3 F13, §3.1 F18, D7)
- **`close(2)` on a TCP socket with unread data sends a reset, not a
  FIN.** Go's `TCPConn.Close` is a plain close, so a refusal that must
  read as a clean EOF (a proxy refusing before the client's TLS hello is
  read) needs `CloseWrite()`, a drain until EOF or a short deadline, then
  close. ([docs/92](92-mumble-real-client-addresses.md) D6)
- **A file capability makes `exec` fail where the capability isn't in the
  bounding set**, even for root: with `cap_net_raw+ep` on gawk-mmproxy's
  binary, a container without `NET_RAW` gets "exec /gawk-mmproxy: operation
  not permitted". Every container running the image needs `NET_RAW`, the
  `routes` init container included. ([docs/92](92-mumble-real-client-addresses.md)
  §3.1 F14)
- **A TCP reset is reported once, to whichever call meets it first.** In a
  two-goroutine proxy, the write towards the peer that reset can consume
  it, and the other direction's read then sees a plain EOF, a FIN to its
  caller. Tell them apart from the socket's TCP state: `TCP_CLOSE` after a
  reset, `TCP_CLOSE_WAIT` after a FIN. `TCP_CLOSE` also follows a clean
  close once both FINs are exchanged, so it means a reset only if you
  hadn't sent your own FIN. ([docs/92](92-mumble-real-client-addresses.md)
  §3.1 F16)
- **A server that closes the moment it accepts sends a FIN or a reset by
  race**: a reset only if the client's first bytes had already arrived
  unread. Murmur rejects a banned address that way, so "murmur reset me" and
  "murmur closed before answering" are the same signal. A proxy in front of
  it must treat either as murmur refusing. ([docs/92](92-mumble-real-client-addresses.md)
  §3.1 F22)
- **Docker's userland proxy turns a reset into a FIN.** A port published on
  127.0.0.1 goes through `docker-proxy`, which ends the host side with a FIN
  whatever the container side did. A test of reset-versus-FIN signalling
  must dial the container's own address. ([docs/92](92-mumble-real-client-addresses.md)
  §3.1 F17)
- **Docker and kind's containerd give a non-root process the capabilities
  its container adds**, even with `no_new_privs` (`allowPrivilegeEscalation:
  false`), measured 2026-11-26. Don't rely on it everywhere: where a runtime
  doesn't, a file capability is the only path, and `no_new_privs` blocks
  file capabilities. ([docs/92](92-mumble-real-client-addresses.md) §3.1
  F19)

**Cameras in a room (R89)**

- **A camera's hub must be marked as it is created, on an origin and on an
  edge alike.** A hub that exists unmarked for even one lock release is a
  stream, and a removed participant who knows the ID is let in without a
  ticket. So `hub.StartCameraPublish` and `hub.EdgePublishCamera` set the
  room under the registry lock that creates the hub, the origin Lease is
  created with the `gawk/camera-room` annotation instead of being annotated
  afterwards, and the edge reads the room from the same Lease read that
  finds its origin. Don't add a "create, then mark" path.
  ([docs/93](93-room-cameras.md) §5.2 step 5)
- **A pod acts on a Room CR's lease generation only when it is strictly past
  what it holds.** An informer replays older views (its first list, a relist
  after a watch error), and a pod that ended camera sessions on "generation
  differs" would end live ones on a stale replay. `HandleRoomObserved`
  compares with `<`, as `leaseTakenFromUs` does for the lease itself.
  ([docs/93](93-room-cameras.md) §5.2 step 6)
- **An encoder drops a `VideoFrame`'s orientation.** `VideoEncoder`
  encodes the pixels, and the wire carries no rotation, so a turned frame
  reaches viewers on its side. `FramePreprocessor` draws any frame with a
  rotation or a flip upright first. Don't make the passthrough skip it on
  "the size already fits". ([docs/93](93-room-cameras.md) D32)
- **iPhone Safari's camera frames don't say they are turned.** Held
  upright, the camera's `<video>` is portrait but `new VideoFrame(video)`
  is the landscape sensor picture, and Safari's `VideoFrame` has no
  `rotation` at all (iOS 18.7, measured with `#/debug/camera`). The
  `<video>` drawn into a 2D canvas is upright, and a frame made from that
  canvas is not black (unlike a WebGL canvas, docs/21), so `capture.ts`'
  `<video>` path draws through one when the shapes disagree
  (`needsUprightFromVideo`). ([docs/93](93-room-cameras.md) D32)
- **A relay-ended camera closes its publisher with 4000, never 4014.** The
  hub's forced removal closes a live publisher with the same code as the
  viewers, so the transport detaches the publisher first
  (`Publisher.Close`) and closes its session itself, then removes the hub.
  Reversing the two sends the publisher a 4014 the wire says a relay never
  sends. ([docs/93](93-room-cameras.md) §5.2 step 8)
- **On a camera viewer session 4000 means "your access was revoked", and
  nothing else.** Every way the camera itself goes is 4014, including the
  hub's own expiries, which say 4000 for a stream: `removeBroadcast` turns
  a camera hub's 4000 into 4014 for its subscribers (not its publisher).
  A new path that closes camera viewers picks its code by cause.
  ([docs/93](93-room-cameras.md) §5.2's table)
- **Never derive a camera ticket key from `-publish-secret`.** Every
  broadcaster holds the secret, and a pod that is not the home admits a
  view ticket on its MAC and the Room CR alone. The key comes from an
  explicit `-resume-token-key`, or is random per process.
  ([docs/93](93-room-cameras.md) D7)
- **An R89 field a portal older than R89 refuses.** `gawk-admin` decodes
  with `DisallowUnknownFields`, so "absent means the old behaviour" covers
  only what the portal sends, not what it receives: the sampler resends a
  refused body without `kind`. A new optional field in a request to the
  portal needs the same. ([docs/93](93-room-cameras.md) D23)
- **`metav1.Time` is whole seconds.** A deadline written into a CR is
  truncated on the way; `DenyCameraViewer` rounds `Until` up so a denial
  never lapses early. ([docs/93](93-room-cameras.md) D22)
- **Turn cameras on only after the whole fleet runs R89.** An older pod
  serves a camera's viewers on a plain `/subscribe`, with no ticket.
  ([docs/93](93-room-cameras.md) §5.8)
- **A test that reads a close code must be reading the session when it
  closes.** A session close resets every stream and discards what the peer
  has not read, so a test that waits for one session's close and only then
  looks at a second one finds the code and no in-band notice, which is not
  what a browser saw. The camera tests start a reader per session before
  the thing that closes them (`watchClose`). (R89 CM2)
- **A new optional event property turns the type's golden vector into an
  example of it.** `TestContract` requires a vector to carry every property
  its schema declares, so adding `kind` to the `broadcast.*` schemas made
  the one vector of each a camera's. The vectors are shapes, not typical
  events: a stream's event has no `kind` at all, and
  `TestCameraEventsCarryTheKind` in the hub is what holds that.
  ([docs/93](93-room-cameras.md) D12)
- **On a `gawk-admin` event row, `kind` already means static or dynamic.**
  `store.PayloadRoomKind` is the payload key `"kind"`, and the bus ingest
  copies an event's `data.kind` there for every type. A camera's
  `broadcast.*` row therefore has `kind: camera` in its payload, which only
  room code reads. A flag's kind is stored under its own key,
  `broadcastKind`, so the two never have to be told apart.
  ([docs/93](93-room-cameras.md) D23)
- **The portal switches cameras off by removing `spec.cameras`, not by
  writing `false`.** A relay test that flips the field with an update to
  `false` exercises a write nobody sends. The relay's cluster test applies
  the portal's merge patch (`{"spec":{"cameras":null}}`), restated on both
  sides because the modules share no test code.
  ([docs/93](93-room-cameras.md) §9 CM7)
- **A camera has no watch link, and a room's screening exemption does not
  reach it.** `#/view/<id>` of a camera never plays (D22), so `gawk-admin`
  omits `links.watch` for one rather than render a dead link; a moderator
  joins the room. And the exemption of docs/71 D11 is over a room's
  attachments, which a camera is not, so an exempt room's cameras are still
  sampled. ([docs/93](93-room-cameras.md) D12, D23)
- **A face's canvas is the frame's size, never its box's, and CSS crops
  it.** Two bugs came from sizing it to the box: setting a canvas's width
  or height clears it, so the person's initial flashed through whenever a
  bubble grew or tiles reflowed; and iPhone Safari squeezed a 16:9 face
  into its tile instead of cropping it when the crop was a nine-argument
  `drawImage` of the `VideoFrame` (owner, 2026-12-07). `FaceVideo.tsx`
  sizes the canvas to the frame's `visibleRect`, draws the frame whole
  with no source rectangle, and crops with `object-fit: cover`. Don't
  bring a box-sized canvas or a source-rectangle crop back.
  ([docs/93](93-room-cameras.md) §11.2)
- **The cluster-wide broadcast cap refuses a camera after its ticket is
  spent.** The pod checks its own `-max-broadcasts` before the upgrade, but
  the fleet's binds when the origin Lease is created: after the upgrade and
  after the home consumed the nonce. The app cannot read the 429 and asks
  for new tickets, so whatever a refused camera leaves behind is left three
  times a press. Its hub is removed with the refusal (`claimMint`); a stream
  refused there still sits out the grace.
  ([docs/93](93-room-cameras.md) §11.2)
- **A camera is a broadcast against `-max-broadcasts`, whose default is 5.**
  A relay at the chart's defaults holds one stream and four cameras, not the
  eight `rooms.cameras.maxPerRoom` allows, and the fifth person's Camera
  button says it could not connect. Raise `config.maxBroadcasts` with
  cameras ([`self-hosting.md`](self-hosting.md) §10.1).
- **The call bar is not always in the footer.** Below 1100 px of stage it
  sits on the band above it (`callBarLifted`), and whatever the room draws
  at the bottom centre or on a bottom-row tile has to clear it there: a
  toast goes through the bar's `above` slot, tile chrome through
  `--chrome-bottom`, which the room view raises to the lifted bar's top. No
  component test has a layout; `e2e/cameras.mjs` measures the overlaps at
  900 px. ([docs/93](93-room-cameras.md) §11.2)

**RNNoise in the browser (R80)**

- **The RNNoise 0.2 release tarball does not compile its scalar or NEON
  path**: `vec.h` and `vec_neon.h` include an `os_support.h` it does not
  ship (xiph/rnnoise#222, fixed on `main` by `372f7b4`, never released). An
  x86 build passes because it takes the SSE path, which hides the bug until
  someone builds for wasm without SIMD or for ARM.
  ([docs/81](81-noise-suppression.md) §11)
- **RNNoise takes floats at int16 scale (±32768), not ±1**, and since 0.2
  it **delays its output by 20 ms** (two frames), not the 10 ms its frame
  size suggests. At ±1 it sees near-silence and gates everything out.
  ([docs/81](81-noise-suppression.md) §12.2)
- **`main`'s model source is 78 MB of C** because it carries float copies
  of the int8 weights; `-DDISABLE_DEBUG_FLOAT` drops them.
  ([docs/81](81-noise-suppression.md) §11)
- **Chromium accepts `applyConstraints({noiseSuppression})` on an audio
  track and changes nothing**: `getSettings()` keeps the old value and so
  does the audio (on 156, a keyboard's level after a mid-recording switch
  matched a run without one to 0.01 dB, both ways); re-open the microphone
  to switch. **WebKit has no
  `noiseSuppression` or `autoGainControl` constraint at all.**
  ([docs/81](81-noise-suppression.md) §12.6)
- **Chromium's auto gain lifts a keyboard with nobody talking**: with
  echo cancellation, suppression and auto gain on (gawk's voice
  constraints since R79), a −38 dBFS keyboard alone comes out 11–13 dB
  louder in the first seconds (over speech the gain adds ~3 dB), and
  suppression does not reduce it at all. Measure a denoiser or gate on
  what the track delivers, with the constraints production uses.
  ([docs/81](81-noise-suppression.md) §12.4)
- **A second Chromium track on an already open microphone gets the first
  track's processing**, whatever it asked for: opened with
  `noiseSuppression: true` beside a suppression-off track, its
  `getSettings()` says off and its audio equals the first's. To change
  processing, stop the old track before `getUserMedia` (measured: the
  immediate re-open then gets the new processing).
  ([docs/81](81-noise-suppression.md) §12.6, D11)
- **Linear interpolation from 44.1 to 48 kHz is not transparent to
  RNNoise's gate.** It rolls the highs off (−6.6 dB at 20 kHz), and RNNoise
  then calls more keyboard clicks speech: offline, a −26 dBFS keyboard
  minute went from 1.57 % sent to 2.08 %, and through headless Chromium
  3.5–4.1 % against 2.3 % at 48 kHz. A 64-tap windowed-sinc resampler is
  indistinguishable from the direct run (1.63 %). NS0's 44.1 kHz check
  looked at speech decisions at probability 0.6 and missed it. **Headless
  Chromium's AudioContext runs at 44.1 kHz** by default, so this path is
  the one an e2e takes. ([docs/81](81-noise-suppression.md) §12.7, D6)
- **Chromium ≤ 154 cannot post a `WebAssembly.Module` to an AudioWorklet
  port**: the processor gets a `messageerror` and nothing else, so code
  waiting for the module waits forever (156 delivers it). Pass it in the
  node's `processorOptions`, which works on 151 and 156, and handle
  `messageerror` in the processor. ([docs/81](81-noise-suppression.md)
  D5, §12.7)
- **Headless Firefox (and WebKit) in a container with no sound server
  leave an AudioContext `suspended`**: nothing renders, so an AudioWorklet
  capture posts no audio while everything else looks connected. Give the
  browser a PulseAudio null sink (`PULSE_SERVER`), as
  `docs/assets/81/harness/run-all.sh` does.
  ([docs/81](81-noise-suppression.md) §12.7)

**OBS WHIP ingest (R33)**

- **OBS's WHIP output ignores PLI/FIR, and its keyframe interval is whole
  seconds.** Its video chain has only a sender-report and a NACK responder,
  and libobs has no public force-keyframe call. `keyint_sec` is an integer
  (x264 0–20, NVENC 0–10, 0 = encoder default, which can be ~4 s). A
  receiver can't get keyframes on demand, and 1 s is the shortest GOP the UI
  allows; sub-second needs the encoder's custom options. OBS also never shows
  a WHIP server's error text, only "could not connect". Read from OBS master
  on 2026-11-01. ([docs/83](83-whip-gateway.md) §3.3)

**CI / deployment**

- **`gawk-relay` ships the `gawk-app` that was current when `gawk-server`
  was released.** release-please attributes by path, so a `gawk-app`-only
  change cuts no `gawk-server` release and the relay's embedded app lags
  until the next one. CI still builds the relay on app changes, but a fix
  that must reach PoPs needs a commit touching `gawk-server/` in the same PR.
  ([docs/76](76-pop-relays.md) §6.1 item 6)
- **`go vet` per GOOS for `gawk-relay` covers only the portable packages**
  (`cmd/gawk-relay`, `internal/{serve,relaystate,lanaddr,relayconsole,popclient,poplink,tlsutil,config}`).
  Some test files elsewhere in the module are Linux-only by design
  (`moderationsrc/file_test.go` uses `syscall.Kill`), so
  `GOOS=windows go vet ./...` cannot compile. Keep the relay packages'
  tests portable. ([docs/76](76-pop-relays.md) §11 PP4)
- **A loss-injection test that sends faster than real time measures the
  runner, not the code.** R29's parity loss test paced 120 frames at 2 ms
  (500 fps, 5,500 datagrams/s per subscriber). On a CPU-throttled runner pod
  — here beside R40's ffmpeg builds — a stalled goroutine overflowed the QUIC
  endpoints' own datagram queues: the subscribers lost ~250 datagrams to the
  link's ~70 dropped packets, in bursts k=2 cannot repair, and the 4x
  criterion failed on a parity path that worked. It now sends at the
  frames' own 60 fps and logs where the loss happened (link, endpoints,
  relay). Reproduce locally with the test and a few busy loops `taskset` to
  two cores; plain busy loops across all cores do not. ([docs/34](34-live-edge-forward-parity.md))
- **An e2e wait that starts at a fresh page's load event has to cover the
  app's cold boot.** `page.goto` returns at `load`, before the bundle has
  run and React has rendered; a click's own auto-wait (30 s) absorbs that,
  a bare `waitFor` does not. The `?desktop=1` handoff check gave its
  mount-time dialog 5 s: ~0.25 s on an idle box, 7-8 s under a 25% CPU
  quota (`systemd-run --user --scope -p CPUQuota=25%` reproduces it;
  `taskset` pinning does not), so it failed throttled CI runs that a rerun
  passed. Give a first wait the boot budget the rest of `e2e/run.mjs`
  uses (15 s or more). ([docs/69](69-app-desktop-handoff.md))
- **`-race` and a coverage profile in one `go test` run compound
  catastrophically.** The detector shadows every access, including the coverage
  counter writes, so a compute-heavy package pays both: `gawk-server/wire` went
  46s (`-race` alone) → 3s (coverage alone) → **177s** combined, and in CI that
  was 134s → 574s, 26 seconds under the 600s per-package timeout it then blew
  on the next run. Measure coverage in a second, race-free run.
  ([docs/43](43-coverage-reporting.md) D9)
- **`-covermode=set` is the right mode for a coverage badge** — `atomic` costs
  ~3x for an accuracy (exact hit counts under parallelism) that a
  covered/not-covered metric never reads.
  ([docs/43](43-coverage-reporting.md) D9)
- **Vitest's v8 coverage reports only the files a test imported** unless
  `coverage.include` is spelled out. A module with no test at all is then
  missing from the *denominator* rather than counted as uncovered, so adding
  an untested file raises the percentage. All three SPAs pin
  `include: ['src/**/*.{ts,tsx}']`. ([docs/43](43-coverage-reporting.md))
- **A workflow that publishes to a shared branch must merge, not replace.**
  ci.yml is path-filtered, so most pushes measure one component; a badge
  writer that published "what this run produced" would blank the other seven.
  ([docs/43](43-coverage-reporting.md) D4)
- **`cmd | grep -q` inverts a "this must fail" test under `set -o pipefail`**
  (which is GitHub Actions' default shell): the pipeline reports the *failing*
  command's status, so `if helm template … | grep -q 'expected error'` takes
  the else branch even when the message matched. Assign the output first
  (`if out=$(cmd 2>&1); then …`), then grep the variable.

- **Tags created with `GITHUB_TOKEN` don't trigger workflows** — publish
  jobs must chain off release-please outputs in the same workflow, never
  `on: push: tags` (with the release App's token tags now *do* trigger, so it
  would double-publish). ([docs/05](05-resilience-deploy.md))
- **A `GITHUB_TOKEN`-authored PR's CI runs wait for manual approval**
  (`action_required`) — release-please therefore runs as a GitHub App.
  ([docs/05](05-resilience-deploy.md))
- **A PR event's `pull_request.base.sha` can be older than the base its
  merge ref was built on.** `actions/checkout` checks out
  `refs/pull/N/merge`, merged into the base branch's tip when the run
  starts, so a diff from `base.sha` counts the base's newer commits as the
  PR's (#544: a docs-only PR ran app, e2e and dev-stack for a README fix
  that had just landed on main). Diff against the merge's first parent;
  `.github/scripts/diff-base.sh` does.
- **release-please separate PRs self-conflict in a monorepo** (all release
  PRs edit the shared manifest, and the bot doesn't refresh the stranded
  one) — use one combined release PR (`"separate-pull-requests": false`);
  tags/releases/publishes stay per-component.
  ([docs/05](05-resilience-deploy.md))
- **GHCR**: refs are lowercase-only (`tuhis`). The packages are public, so
  pulls need no credentials.
- **The relay is HTTP/3-only (no TCP listener)** — kubelet probes must exec
  the bundled `gawk-echo` binary; `httpGet`/`tcpSocket` can never succeed.
- **That exec probe crash-loops the pod once `allowedOrigins` is set** —
  `gawk-echo` sends no `Origin` header, so `CheckOrigin` rejected its own
  probe as soon as production configured a real origin (dev's empty
  allowlist never hit it). `CheckOrigin` now exempts loopback `RemoteAddr`.
  ([docs/05](05-resilience-deploy.md))
- **release-please `extra-files` paths are package-relative** — a repo-
  relative path silently leaves Chart.yaml unbumped.
- **A git worktree inside the main checkout defeats Go's `-buildvcs`** — the
  go tool walks up for the nearest `.git`, and `.claude/worktrees/*` are
  overtaken by the outer repo's real `.git` directory, so a broadcaster built
  there stamps the *main checkout's* commit and cleanliness. The version badge
  can therefore read clean while the worktree is filthy. Right in CI and in a
  normal clone. ([docs/19](19-linux-native-broadcaster.md) V9)
- **Edge pods verify the internal origin dial against the system root
  pool** — the R17 edge dialer deliberately never sets
  `InsecureSkipVerify`, so on a cluster without cert-manager (the R20 kind
  E2E, any self-signed install) the origin→edge pull fails TLS unless the
  pods trust the cert: set `SSL_CERT_FILE=/tls/tls.crt` via the chart's
  `extraEnv` (Go then uses the mounted self-signed cert as its root pool;
  its SANs must cover `config.internalServerName`).
  ([docs/25](25-e2e-testing-in-ci.md))
- **`gawk-loadgen`'s `gaps` counter has a structural baseline** — keyframes
  ride reliable streams (R8), so the datagram frameID sequence skips one ID
  per GOP: a healthy stream reads (keyframes/s × viewers) gaps/s. Only
  growth beyond that baseline is loss/reorder.
  ([docs/25](25-e2e-testing-in-ci.md))
- **A `needs:` naming a job that doesn't exist doesn't fail the job — the
  whole workflow silently doesn't load.** No jobs, no logs, no annotation,
  and the run is titled with the *file path* instead of the workflow name,
  which is the tell. Two individually-green PRs can produce it (one renames
  a job, the other adds a reference to the old name), so "require branches
  to be up to date before merging" is what actually prevents it.
  ([docs/19](19-linux-native-broadcaster.md))
- **A GitHub re-run replays the workflow file as of that commit** — so it is
  no help when the file itself was what broke, and a release whose build
  never ran cannot be repaired by re-running or by any later push (the
  attach gate compares the tag's commit to the one being built, correctly).
  Recovery is `workflow_dispatch` with `attach_to`.
  ([docs/19](19-linux-native-broadcaster.md))
- **A client that grants no incoming uni streams cannot even complete the
  WebTransport handshake** — HTTP/3 itself needs uni credit for the peer's
  control/QPACK streams, so a `MaxIncomingUniStreams: -1` quic-go client
  blocks forever inside `Dial` waiting for SETTINGS. You cannot simulate a
  "no uni credit" peer at that layer; test the observable half (streams
  unread) and make the no-wedge property structural (send in a goroutine).
  ([docs/40](40-relay-server-picker.md) SP5)
- **"AcceptUniStream blocks until session close" stops being true the moment
  a route grows a real server-initiated stream** — the R17 drain test used
  that idiom to await the close code, and R37's `/echo` RelayIdentity stream
  started satisfying the accept instead; loop until error. Any test using
  AcceptUniStream as a close-barrier inherits this trap when a new 0x-type
  ships. ([docs/40](40-relay-server-picker.md) SP5)
- **A server-message read cap sized to yesterday's largest message silently
  truncates tomorrow's** — both native engines capped relay uni-stream reads
  at 258 bytes (BroadcastAnnounce-era); a full-length TelemetryEndpoint
  (517 bytes) parsed as malformed. Both were caught test-first in R37; size
  read limits from the wire package's max constants, never from the current
  biggest message. ([docs/40](40-relay-server-picker.md) SP8/SP9)
- **An informer over the fake clientset loses every event that predates its
  watch — permanently.** The fake tracker has no resourceVersion continuity,
  so a late-starting reflector Lists whatever exists *now* and watches from
  there; worse, `DeltaFIFO` drops a `Deleted` delta for a key its store never
  knew, so the deletion of an object created before the watch fires no
  `DeleteFunc` at all. In a test that starts the informer and immediately
  mutates, that is a coin flip decided by goroutine scheduling — and under
  `go test -race ./...`, with every package running at once, it lands wrong
  on CI. `TestInformerCallbacks` flaked this way twice (runs 33087092522 and
  33539613765) and the first was misread as slowness, because the *other*
  callback under test (`OnLeaseLost`) also has a non-informer source: the
  renew loop. Gate the first mutation on the watch actually being registered
  (`leaseWatchRegistered` in `internal/cluster/cluster_test.go`); raising the
  wait deadline can never fix a lost event.
- **AsyncAPI 3.0.0 has no `info.summary`** — it is a 3.1 field, and
  the AsyncAPI validator fails the whole document on it (`Property "summary" is
  not expected to be here`) while accepting `summary` on channels and
  operations. The catalogue pins `asyncapi: 3.0.0` on purpose (docs/52 D3);
  put the one-liner in `description`. ([docs/52](52-event-contract.md) EC1)
- **Turning the event bus on for `gawk-admin` retires the room sweep
  immediately — before a single event has been consumed.** `-eventbus-url` is
  the switch for both, so a portal pointed at a NATS the relays are *not*
  publishing to stops recording `room.ended` altogether: the sweep that used to
  infer it from a vanished CR is gone, and nothing arrives to replace it. Turn
  the bus on for the relays first, or at the same time, and check the `bus`
  section of `GET /api/v1/relays` before assuming a quiet feed means a quiet
  fleet. The reverse order is harmless: a relay publishing before the stream
  exists counts `gawk_eventbus_dropped_total{reason="publish"}` and the portal
  creates the stream at its next start.

  The same applies for as long as the bus is *broken*, not just misordered: a
  wrong URL, a rejected credential or a NATS outage leaves the sweep retired
  and nothing arriving, with no automatic fallback — that is the design
  (docs/51 rejects polling as a backstop), so the `bus` section of
  `GET /api/v1/relays` and `gawk_eventbus_dropped_total` are what tell you,
  and they are worth an alert if you depend on room lifecycle rows.
  ([docs/51](51-relay-event-bus.md) D5, D7, self-hosting §12)
- **nats.go stops reconnecting after two identical auth errors, and a workload
  that starts before its NATS grant exists never publishes again.** The
  client's default assumes a rejected credential stays rejected. Where the
  bus's users are reconciled from git that is a race the deployment loses
  routinely: in the reference fleet the relay pods rolled at 19:17:40 and the
  NATS config reload that created `CN=gawk-server,O=ioio` landed at 19:18:19,
  so two of three pods were rejected, gave up, and held a dead connection —
  publishing nothing, with only `gawk_eventbus_dropped_total` climbing to say
  so. A restart was the only cure. Both binaries now pass
  `nats.IgnoreAuthErrorAbort()` and supervise the connection, re-dialling
  every 60s for as long as `-eventbus-url` is set; the symptom to recognise on
  any *other* NATS client is publishes failing forever after a credential
  arrived late. ([docs/51](51-relay-event-bus.md) D11)
- **A chart value that is a large integer reaches the container in scientific
  notation.** Helm parses values through JSON, so every number in them is a
  float64, and `{{ .Values.x | quote }}` on one big enough for an exponent
  renders `"2.68435456e+08"`. `gawk-admin`'s own default `eventbus.maxBytes`
  did exactly that and the binary refused it — `invalid -eventbus-max-bytes` —
  so every deployment that turned the bus on CrashLoopBackOffed on a value
  nobody had set. `| int64 | quote`, and assert the rendered value is digits:
  a chart test that greps for the variable's *name* passes right through this.
  ([docs/51](51-relay-event-bus.md) EB4)
- **A `-sys` crate's C library is invisible to the notices generator, and a
  crate can declare a licence without shipping its text.** `cargo tree`
  lists the bindings, so libopus (built by `opusic-sys`, `audiopus_sys`
  before opus 0.4) and libvpx
  (cloned at build time by `shiguredo_libvpx`) were attributed only by the
  bindings' licence, and the uniffi crates declare `MPL-2.0` with no LICENSE
  file in any of them. Both are handled in `gen-notices.py`:
  `NATIVE_LIBRARIES` (libvpx's text vendored under `tools/licenses/native/`
  and pinned to the version the crate builds) and `LICENSE_TEXT_FALLBACK`.
  A new `-sys` crate that compiles C in needs an entry — **and so does a
  bindings crate swapping its `-sys` crate**: entries are keyed by the
  `-sys` crate's name, so opus 0.4 (audiopus_sys → opusic-sys) silently
  dropped libopus from every notices file until the key moved; only the
  committed-notices tests in `gawk-engine`/`gawk-core` caught it.
  ([docs/74](74-open-source-licences-in-app.md) D1)
- **Chromium's auto gain makes a hum as loud as the speaker.** Between
  words it raises the gain, so a person humming 15 dB below the speaker
  reaches the encoder ~20 dB louder, at the speaker's own level (−21 against
  −22 dBFS after RNNoise), and a background voice 15 dB below ends 7 dB
  below. RNNoise calls both voice, so after auto gain no level rule can
  separate them: every gate VX0 tried still sent 87–94 % of the hum. Voice
  now opens the microphone without auto gain under RNNoise and Off and
  applies its own gain after the gate. A level measured "after the browser"
  is not the level in the room. ([docs/82](82-voice-ux-and-learned-gate.md)
  D5, §12.2)
- **MetalLB shares one address between LoadBalancer Services with different
  selectors only when they all use `externalTrafficPolicy: Cluster`.** The
  WHIP gateway's per-pod media Services each select one pod
  (`statefulset.kubernetes.io/pod-name`), so `Local` would leave all but one
  without the shared address. The gateway doesn't need the client address on
  the media path (it takes it from the HTTP request, D4), so the chart
  defaults to `Cluster`. ([docs/83](83-whip-gateway.md) D10,
  self-hosting §16)
- **A compose profile can add services but cannot change one.** The `whip`
  profile needs the relay to trust the gateway's publish-proxy token, which
  requires an explicit resume-token key, so both are set on the relay in
  every dev lane (harmless without a gateway; the explicit key also keeps
  resume tokens valid across a relay restart), and the profile's
  `whipGatewayUrl` comes from a second run of `dev/config-gen.sh`
  (`whip-config-gen`) that `app` waits for with `required: false`.
  ([docs/41](41-local-dev-stack.md))
- **Gateway API has no standard way to hash on a header.** ingress-nginx's
  `upstream-hash-by` has no HTTPRoute field, so the WHIP gateway's D10 key
  hash is an implementation policy: on Envoy Gateway a `BackendTrafficPolicy`
  with `loadBalancer.type: ConsistentHash` and `consistentHash.type: Headers`
  on `Authorization`. An implementation without one (Cilium's, say) holds
  the gateway at one replica. ([docs/83](83-whip-gateway.md) §12.5,
  self-hosting §16)
- **An Envoy Gateway `BackendTrafficPolicy` on a route replaces the
  Gateway's one for that route, unless it sets `mergeType`.** Without it the
  most specific policy wins outright, so a route-level hash policy silently
  drops the Gateway-wide timeouts (ioio's sets `requestTimeout: 0s` and a
  300 s stream idle timeout). The WHIP gateway's policy sets
  `mergeType: StrategicMerge`. ([docs/83](83-whip-gateway.md) §12.5)
- **The WHIP gateway reads `live` a moment before the relay knows the
  broadcast.** Its status goes live when OBS's session is up; the publish
  reaches the relay's hub after that, so an Attach sent on the first live
  read can come back `NotFound`. Retry it (a second apart, ten times),
  quietly: `gawk-whipsim`'s `attachWithRetry` and the room view's Share
  from OBS (`useObsShare`, `OBS_ATTACH_RETRY_MS`) both do.
  ([docs/102](102-obs-in-rooms.md) D5)
- **A hidden Chrome tab polls every 3 s where it asked for 2 s, and stays
  there.** Hidden, Chrome runs a timer on the next whole second; its
  intensive throttling (once a minute after five minutes hidden) never
  starts for a poll whose `setTimeout` is set from a `fetch` response,
  since that does not grow a timer chain. Measured over 12 minutes,
  headed under Xvfb over raw CDP. A loop of plain `setTimeout`s would be
  throttled. ([docs/102](102-obs-in-rooms.md) §8.1)
