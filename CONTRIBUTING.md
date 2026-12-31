# Contributing to gawk

Thanks for looking. gawk is a side project maintained by one person, so the
honest expectations first: **issues and small, focused pull requests are very
welcome; large ones are best discussed before you write them.** A big PR that
cuts across the relay, the wire format and two broadcasters can sit unreviewed
for a long time, which is nobody's idea of a good outcome. Open an issue and
we can scope it together.

If you are reporting a **security vulnerability**, do not open an issue —
follow [SECURITY.md](SECURITY.md) instead.

## Sign your commits (DCO)

gawk uses the [Developer Certificate of Origin](https://developercertificate.org/)
rather than a CLA. It is one line, and it means you are asserting that you
wrote the contribution, or otherwise have the right to submit it under this
project's license:

```sh
git commit -s -m "fix(relay): ..."
```

`-s` appends `Signed-off-by: Your Name <your@email>`. That is the whole
process — no separate form to sign, no copyright assignment. Your
contributions stay yours, licensed to everyone under
[Apache-2.0](LICENSE) like the rest of the repository.

## Using AI

**A large part of gawk was written with AI assistance** — code, tests and
design docs alike, including much of what you are reading. That is stated
plainly because it is true and because it shapes what this section asks for,
not as a disclaimer. AI-assisted contributions are welcome and expected to
continue; there is no label to apply and no separate process to follow.

There are two requirements, and they are the same two whether or not a model
was involved.

**You understand every line you are submitting.** Not "it passes the tests"
and not "the model explained it to me" — you can say why the code is shaped
the way it is, what happens when it fails, and which of the alternatives it
rejected. If a reviewer asks about a branch you did not know was there, the
PR was not ready. The [DCO sign-off](#sign-your-commits-dco) is where you
assert the right to submit a contribution; this is the standard for having
authored it.

**Scope it and build it as you would have before any of this existed.** The
thing AI changes is not the quality ceiling, it is how cheap volume becomes,
and volume is precisely what a solo-maintained project cannot absorb. So:
the change you would have made by hand, not the one that was free to
generate. No speculative abstraction because it cost nothing to add. No
drive-by rewrite of a file you were passing through. No configuration knob
nobody asked for. One concern per PR, tests for the behaviour that changed,
and a diff someone can hold in their head.

A concrete version of the same rule: if the honest summary of a PR is "I
asked for X and this is what came back", it is not finished — that is a
draft you have not yet reviewed as its author. Read it, cut what does not
belong, and submit the part you would defend.

## Commit messages are load-bearing

Releases are cut by [release-please](https://github.com/googleapis/release-please)
from **[Conventional Commits](https://www.conventionalcommits.org/)**, so the
message you write is what determines the next version number and what appears
in the changelog. Get the type and scope right:

```
feat(r35): single-app sharing (window + app audio) on Linux
fix(relay): drop the subscriber queue instead of blocking the hub
docs(roadmap): propose R36 — telemetry UI usability pass
chore(deps): bump quic-go to v0.61.0
```

`feat` bumps the minor version, `fix` the patch, and `!`/`BREAKING CHANGE:`
the major. Anything else (`docs`, `chore`, `test`, `refactor`, `ci`) releases
nothing. The version and the release notes are the only things this affects —
it changes no behavior, which is exactly why it is easy to get wrong and worth
checking before you push.

### Forcing a version once

Occasionally a component's next version must be a specific number the
commit types would not produce, such as the desktop workspace's 2.0.0 when
Linux joins it (`docs/58` D13). Set `"release-as": "X.Y.Z"` on that
package in `release-please-config.json`, in the PR that should carry the
bump, so the override is visible in review. release-please does not clear
the key, and while it is set **every** release of that component is forced
to that version, so remove it in the PR right after the release goes out.
Prefer this to a `Release-As:` commit footer, which depends on the squash
commit's body and applies to every component the commit touches.

### The release PR waits for `main`

The release PR does not repeat the suites that the push to `main` already ran
on the same code. It runs what `main` doesn't (the e2e tiers, the
`gawk-relay` images, an unsigned Android release build) and what a version
bump can break (charts, licences, lock files). Its `main-green` check
(`release-gate.yml`, `tools/releasegate`) stays pending until `main`'s runs
finish, and fails unless every job's newest run since the last release
passed. macOS jobs, the whole iOS workflow among them, don't count: GitHub's
macOS runners are too scarce to hold a release on. Look at those yourself
before a release that touches Apple code.

A push to `main` doesn't repeat the `ci.yml` and `ios.yml` jobs its own PR
passed on exactly the same files (`tools/releasegate/pr_tested.py`), and the
check counts those passes. If `main` moved after the PR's run, the merged files
are a combination nobody tested, and every job runs. So does every job `main`
needs for more than its verdict: coverage badges, release files, images.

Clear a failure with a fix, or by re-running a flaky job on `main`; the check
re-runs by itself. A failed `changes` job, a run without jobs and a failed
Android `release` job are cleared only by a re-run, never by a later push. If
the re-run can't pass, or to release anyway, check the rest of `main` and put
the `release-without-green-main` label on the release PR.

## Where things live

`CLAUDE.md` has the map, and it is a rule rather than a courtesy: each fact
has exactly one authoritative home, and duplicating it elsewhere is how the
docs drifted last time. In short:

| You want | Read |
|---|---|
| What's built and what's next | [`ROADMAP.md`](ROADMAP.md) |
| Why a milestone is designed the way it is | its `docs/NN-*.md` |
| Known bugs | [`BUGS.md`](BUGS.md) |
| Coding + review rules, and the gates | [`CODE-REVIEW.md`](CODE-REVIEW.md) |
| Building/running one component | that component's `README.md` |

Two rules from those documents are worth repeating here, because a PR that
misses them will be sent back:

**Bug fixes are test-first.** Write the failing test, watch it fail, then fix
it. Every rule in `CODE-REVIEW.md` exists because its absence cost a real bug;
this one most of all.

**The wire format has three copies.** `gawk-server/wire/wire.go` is the source
of truth. `gawk-app`'s `wire.ts` and `gawk-rust-core/crates/wire` each
restate it, with golden vectors kept **byte-identical** across all three —
deliberately restated, never imported or generated, because a shared fixture
could be edited once and stay green everywhere. A new wire type or close code
lands in all three in one PR, or it does not land.

**A relay↔admin contract change is a `gawk-admin` change — at release time,
not only at test time.** `gawk-admin` compiles the relay's public packages in
through the repo-root `replace`, but release-please attributes commits **by
path**: a change under `gawk-server/moderation/`, `gawk-server/oidcroles/`,
`gawk-server/adminapi/`, `gawk-server/rooms/` or `gawk-server/pops/` (the R74
`Pop` CR types and their pairing, credential and CSR rules, docs/76) (or to the `/internal/admin/*` response shapes those
types define) ships in the next *relay* release and never cuts a `gawk-admin`
one — so the **deployed** pair runs two different builds of the "shared"
package until some unrelated admin change ships, and a semantic drift there
(`Normalize`, `CRName`, the admin JSON) fails quietly. CI already treats "a
relay change IS an admin change" (the admin gates run on any `gawk-server/`
change); mirror that when you commit: a semantic change to any of those
surfaces carries a commit **touching `gawk-admin/`** in the same PR, so
release-please attributes the change to both components. Note the split under
squash merge: the *files* the PR touches decide which components release, but
the releasable **type** of the resulting commit comes from the **PR title**
(that title becomes the commit on `main`) — so the PR title's type must be
one that releases (`feat`/`fix`), or the touched paths bump nothing. The `Ban` CRD has its own compatibility rule
(additive-only, docs/42 §4.2) and upgrade ordering (relay chart first,
docs/self-hosting.md §9).

**A `gawk-rust-core` change is a change to every app it reaches.** The
shared Rust crates (`wire`, `engine`, `capture`, `encode`, `audio`, the
viewer, `gawk-client` and the vendored patches, R95, docs/99) live in
`gawk-rust-core/`, which is no release component: the desktop broadcasters,
the iOS app and the Android app depend on them by path, and release-please attributes by
path, so a fix there releases **nothing** on its own. Treat it as the
`gawk-admin` rule above treats the relay's public packages: with a
releasing PR title, carry a commit **touching each app's directory** that
ships the changed crate (`gawk-broadcast-desktop/`, `gawk-ios/`,
`gawk-android/`), e.g. a
line in the app's code or docs that the change explains, or label the PR
`core-no-release:<app>` (for example `core-no-release:gawk-ios`) when that
app deliberately shouldn't release. The `core-coupling` workflow checks
this on every PR that touches `gawk-rust-core/`, re-running when the title
or labels change; tests, test data and Markdown under the core don't count,
and `python3 tools/rustcore/rustcore.py apps` prints which crates each app
ships. CI runs every side on a core change: `rust-core.yml` (the crates'
own gates), `broadcast-desktop.yml`, `ios.yml` and `android.yml`. Leave the
engine's `self-update` feature out of anything the iOS and Android cores
reach: the shared crates depend on the engine with `default-features =
false`, and `ios.yml` and `android.yml` fail if their graph turns it on
(docs/67 D4). Likewise libvpx: the viewer's `vpx` feature is on by default
and must stay off in the Android graph (docs/99 OD14), which `android.yml`
checks. Use the `android` scope for the Android app's commits.

**`gawk-server/oidcauth/` has three consumers.** The one OIDC verifier (R53,
docs/55 D2) is compiled into the relay's ops listener, `gawk-admin` and
`gawk-telemetry`. A semantic change there carries a commit touching
`gawk-admin/` **and** one touching `gawk-telemetry/` in the same PR, so
release-please cuts all three; the admin and telemetry CI gates already run
on any `gawk-server/` change. Inside the relay only `internal/ops/auth.go`
may import it — `TestOnlyTheOpsAuthPathImportsAnOIDCLibrary` enforces that.

**`gawk-server/screening/` has two consumers besides the relay.** R40's
contract (docs/71 D3) — the keyframe route's headers, the target list, the
content-flag body, the sample batch, the window rule and `Shard` — is
compiled into `gawk-admin` and `gawk-sampler`. A semantic change there
carries a commit touching `gawk-admin/` **and** one touching
`gawk-sampler/` in the same PR, for the release reason above. `Shard` is
pinned by golden values on purpose: changing it moves every live broadcast
to a different sampler on the next rollout and resets its window.

**`gawk-server/publisher/` and `gawk-server/h264/` are compiled into
`gawk-whip-gateway`.** The Go publisher engine (R33, docs/83 OD1) and the
SPS parser are public so the WHIP gateway reuses them rather than mirroring
them, and release-please attributes by path, so a change there releases the
relay and never the gateway. A semantic change to either
carries a commit touching `gawk-whip-gateway/` in the same PR, with a
releasing PR title; the gateway's CI already runs on any `gawk-server/`
change.

**A stored telemetry field is explained in the glossary.** The telemetry
console's Ask box (R82, docs/84 D6) teaches its model what the columns mean
from `gawk-telemetry/internal/schema/glossary.md`, beside the field
catalogue. A PR that adds or changes a column a question would need —
a new counter, a new `browser` or `os` value, a renamed field — says what it
means there. `glossary_test.go` fails when a backticked name in the glossary
no longer resolves, or when a value it names is not one the code defines
(the web app's `describeClient`, the native distributions' identities); the
telemetry CI job runs on changes to those files too. The glossary never
states a value read from the store.

**`common-ts/` holds shared TypeScript, and its consumers are locked to it.**
`common-ts/<pkg>` is a repo-internal npm package (no build step, never
published) that an operator SPA depends on as `file:../../common-ts/<pkg>`;
today that is `@gawk/oidc-session`, used by `gawk-admin/ui` and
`gawk-telemetry/ui`. Shared Go does not live there — it stays a public
package in `gawk-server`. Because a commit under `common-ts/` belongs to no
release-please component, every consumer commits a `common-ts.lock` (the
package's tree hash) inside its own release path. After editing a package,
run `go -C tools/commonlock run . update` and commit the lock files; the
required `common-ts-lock` CI job only checks, and fails red with that
command while any lock is stale. The squash commit then touches every consumer, so a
`feat`/`fix` title releases each of them (docs/55 D10).

## Running the gates before you push

CI runs these on every PR; running them locally first is much faster than
waiting for a red check.

```sh
# staticcheck at the version tools/staticcheck/go.mod pins (its README says how):
sc() { "$(go -C "$(git rev-parse --show-toplevel)/tools/staticcheck" tool -n staticcheck)" "$@"; }

cd gawk-server            && go vet ./... && sc ./... && CGO_ENABLED=1 go test -race ./...
cd gawk-telemetry         && go vet ./... && go test ./...   # plus -tags duckdb
cd gawk-telemetry         && printf 'default:\nduckdb: -tags=duckdb\n' | sc -matrix ./...
cd gawk-app               && npm ci && npm run lint && npm test && npm run build
cd gawk-telemetry/ui      && npm ci && npm run lint && npm test && npm run build
cd gawk-admin             && go vet ./... && sc ./... && go test ./...   # Postgres-backed
                                                             # tests SKIP unless
                                                             # GAWK_ADMIN_TEST_DSN is set
cd gawk-admin/ui          && npm ci && npm run lint && npm test && npm run build
cd gawk-sampler           && go vet ./... && sc ./... && CGO_ENABLED=1 go test ./...   # ffmpeg/ONNX tests SKIP
                                                             # unless pointed at the binaries
cd gawk-mumble-bridge     && go vet ./... && sc ./... && CGO_ENABLED=1 go test -race ./...  # murmur tests SKIP
                                                             # until testdata/murmur.sh up
cd gawk-whip-gateway      && go vet ./... && sc ./... && CGO_ENABLED=1 go test -race ./...
cd gawk-mmproxy           && go vet ./... ./testdata/probe && sc ./... ./testdata/probe && \
                             CGO_ENABLED=1 go test -race ./...  # namespaced tests SKIP
                                                             # without user namespaces; real-murmur
                                                             # tests until testdata/topology.sh up
cd gawk-rust-core        && cargo test --workspace --exclude gawk-viewer --exclude gawk-client && \
                             cargo xwin clippy --workspace --exclude gawk-viewer --exclude gawk-client \
                               --all-targets --target x86_64-pc-windows-msvc -- -D warnings
                             # on a Mac: cargo test --workspace (the viewer and client link libvpx)
cd gawk-broadcast-desktop && cargo test --workspace && \
                             cargo xwin clippy --all-targets --target x86_64-pc-windows-msvc -- -D warnings
cd gawk-ios/rust          && cargo test --workspace && cargo clippy --all-targets -- -D warnings
cd gawk-ios/app           && xcodegen && xcodebuild -scheme Gawk \
                             -destination 'platform=iOS Simulator,name=iPhone 17' \
                             CODE_SIGNING_ALLOWED=NO test     # macOS + Xcode 27 only
cd gawk-android/rust      && cargo test --workspace && \
                             cargo ndk --platform 34 -t arm64-v8a clippy --all-targets -- -D warnings
cd gawk-android           && ./gradlew assembleDebug testDebugUnitTest lintDebug
                             # needs the SDK pieces scripts/install-sdk.sh pins; with
                             # an emulator: scripts/decode-fixtures.sh, scripts/emulator-e2e.sh
cd tools/icon             && go test ./... && go run . check   # after editing assets/icon/gawk.svg:
                                                               # go run . generate, commit the derivatives
```

Every Go module must also be `go mod tidy`-clean — the `tidy` job checks each
one independently (`tools/icon` included), because a bump in one module can
leave another (which reaches it through a local `replace`) with a stale graph.

The native Windows broadcaster cross-compiles from Linux with
[cargo-xwin](https://github.com/rust-cross/cargo-xwin); see
[`gawk-broadcast-desktop/README.md`](gawk-broadcast-desktop/README.md) before
touching that build.

### CI on your own fork

This repository's jobs run on a self-hosted runner pool that carries system
dependencies the GitHub-hosted images do not have. The label is not hardcoded:
`runs-on` reads the `RUNNER_LABEL` repository variable (and `RUNNER_LABEL_DISK`
for the one kind-based job), falling back to `ubuntu-latest`.

Your fork does not inherit those variables, so pushes to a branch **in your
fork** run on `ubuntu-latest` and some jobs will fail on a missing dependency.
That is the intended failure mode — the alternative, a hardcoded label your
fork has no runners for, queues forever and never reports anything. Run the
gates above locally instead, and open the PR: the run **on the pull request**
executes in this repository's context, picks up `RUNNER_LABEL`, and is the one
that counts. If you do want green checks on your own fork, point the variables
at a pool you control.

## Adding a dependency

Dependencies are held to gawk's license policy, and CI enforces it: the
`licenses` job fails on anything outside the permissive, notice-only set
(`tools/licenses/gen-notices.py` for Go, npm and the Android app's Maven
dependencies; for Rust, `deny.toml` in `gawk-broadcast-desktop/`,
`gawk-ios/rust/` and `gawk-android/rust/`, which judge what each app ships,
`gawk-rust-core`'s crates included).
Copyleft dependencies — GPL, LGPL, AGPL — cannot be linked into what this
project redistributes. If you believe an exception is warranted, raise it in
the issue *before* writing the code; it is a licensing decision, not a build
fix.

When a dependency does change, regenerate the attribution files:

```sh
python3 tools/licenses/gen-notices.py
```

and commit the resulting `THIRD-PARTY-NOTICES.md` files. The `licenses-fresh`
CI job regenerates them itself and fails if your commit does not match, so
this is not something you can forget — but it is quicker to run it than to
learn about it from a red check. It needs Go, Node, Python and cargo on your
PATH, and it goes to the network.

The Android app's file takes its Gradle dependencies' licences from
`gawk-android/app/runtime-licenses.json`, a committed report, so the run
above covers it without Gradle. When you change a Gradle dependency,
refresh the report first: `./gradlew :app:runtimeLicenses` in
`gawk-android/`, then `python3 tools/licenses/gen-notices.py android`.
`android.yml` fails when either file is stale, and its failed run uploads
both as the `gawk-android-licences-<sha>` artifact.

The native apps **embed** their file (`gawk-broadcast-desktop/THIRD-PARTY-NOTICES*.md`,
`gawk-ios/THIRD-PARTY-NOTICES.md`, `gawk-android/THIRD-PARTY-NOTICES.md`) and show it under Settings → Open-source
licences ([docs/74](docs/74-open-source-licences-in-app.md)), so a stale file
ships inside the binary. A new `-sys` crate that compiles a C library in
needs an entry in the generator's `NATIVE_LIBRARIES`, because `cargo tree`
only sees its bindings.

For **Renovate PRs this happens automatically**: `postUpgradeTasks` in
`renovate.json5` runs the generator on the bump branch, so the notices land in
the same PR as the version change. Before it, `tools/renovate/tidy-go.sh`
tidies the modules that build gawk-server through a local `replace`
(gawk-admin, gawk-telemetry, gawk-sampler, gawk-mumble-bridge,
gawk-whip-gateway). Renovate only
tidies the `go.mod` files it edited itself, so without this step a bump that
moved gawk-server's graph left the other modules stale. Run the same script by
hand after editing `gawk-server/go.mod` yourself. Both commands only take
effect when the self-hosted bot's global config allowlists them
(`RENOVATE_ALLOWED_COMMANDS` in the `Tuhis/ioio` Renovate CronJob). If Renovate
PRs start failing `licenses-fresh` or the tidy job, that allowlist is what is
missing.

## What a good PR looks like

- One concern per PR. "Fix the thing" plus "and reformat this file" is two.
- Tests for anything behavioral, written before the fix if it is a bug.
- The design doc updated when a decision changes, not just the code.
- `ROADMAP.md` status and `docs/gotchas.md` kept in sync when your change
  makes them wrong. `BUGS.md` entries deleted when your change fixes them.
- A description that says what changes and why; the diff already says how.
