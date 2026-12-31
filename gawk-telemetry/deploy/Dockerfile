# gawk-telemetry image (R28, docs/33). The build context is the REPO ROOT, not
# this module's directory: gawk-telemetry consumes gawk-server/wire through a
# local `replace` (D12, following R14 Decision 11), so the relay module's tree
# has to be present at build time.
#
#   docker build -f gawk-telemetry/deploy/Dockerfile -t gawk-telemetry:dev .
#
# **This image is cgo, and deliberately so** (R31 UD18, docs/36 §8 Q1). The
# owner's decision was a SQL console on by default; every usable Go DuckDB
# driver is cgo, so the deployed image pays for it — `-tags duckdb`,
# CGO_ENABLED=1, and a base that carries the runtime libraries the binary now
# links against.
#
# Two things follow from that, and **neither is visible at build time** — the
# link is dynamic and the builder stage has a full toolchain, so the image
# built cleanly and then died on its first start in the cluster. Both cost a
# deploy to find, which is why CI's `docker` job now RUNS this image: building
# an image is not evidence that it starts.
#
#   1. **`cc`, not `base`.** DuckDB is a C++ library, so the binary needs
#      libstdc++/libgcc as well as glibc; `distroless/base` carries only the
#      latter. Symptom: `error while loading shared libraries: libstdc++.so.6`.
#   2. **The builder and the runtime are pinned to the SAME Debian release.**
#      A cgo binary links against the BUILDER's glibc, and that must not be
#      newer than the runtime's. `golang:1.26` currently means trixie
#      (glibc 2.41) while `-debian12` means bookworm (glibc 2.36), so the
#      floating tags silently produced an unrunnable pair. Symptom:
#      `libm.so.6: version 'GLIBC_2.38' not found`. Pinning both sides names
#      the constraint instead of leaving it to two independent defaults; bump
#      them together, and the smoke test is what catches you if you don't.
#
# What did NOT change is the property that decision threatened: `go build ./...`
# on a fresh clone is still cgo-free and still needs no C toolchain. The engine
# lives behind the build tag, and a binary without it says plainly that this
# deployment has no engine rather than rendering a broken editor. So the cost is
# paid once, here, by the thing that is actually deployed.

# What CI's runners already have of this build's downloads, from
# .github/actions/docker-downloads, which replaces the stages with contexts of the
# same name. Everywhere else, releases included, the stages are empty and the
# build downloads. Nothing in them is trusted: the build checks every file.
# ci-downloads: gawk-telemetry/go.sum gawk-telemetry/ui/package-lock.json
FROM scratch AS ci-go
FROM scratch AS ci-npm

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS ui
WORKDIR /src/gawk-telemetry/ui
COPY gawk-telemetry/ui/package.json gawk-telemetry/ui/package-lock.json ./
COPY common-ts/oidc-session/package.json /src/common-ts/oidc-session/
# npm's own default.
ARG NPM_CACHE=/root/.npm
RUN --mount=type=bind,from=ci-npm,target=/ci-npm,rw npm ci --cache "$NPM_CACHE"
COPY common-ts/oidc-session/ /src/common-ts/oidc-session/
COPY gawk-telemetry/ui/ ./
RUN npm run build

FROM golang:1.27-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS build
WORKDIR /src
# Manifests before sources: the `go mod download` layer then depends on the
# go.mod/go.sum files alone, and a persistent build cache (a developer's own
# `docker compose up --build`) reuses it across every edit that does not touch
# dependencies, instead of re-downloading every module after each change.
# gawk-telemetry `replace`s gawk-server with ../gawk-server, so that module's
# manifests are part of its graph.
COPY gawk-server/go.mod gawk-server/go.sum ./gawk-server/
COPY gawk-telemetry/go.mod gawk-telemetry/go.sum ./gawk-telemetry/
WORKDIR /src/gawk-telemetry
# Go's own default.
ARG GOPROXY=https://proxy.golang.org,direct
RUN --mount=type=bind,from=ci-go,target=/ci-go go mod download
WORKDIR /src
COPY gawk-server/ ./gawk-server/
COPY gawk-telemetry/ ./gawk-telemetry/
# The bundle lands where //go:embed dist expects it, replacing the committed
# placeholder directory.
COPY --from=ui /src/gawk-telemetry/internal/dashboard/dist/ ./gawk-telemetry/internal/dashboard/dist/
WORKDIR /src/gawk-telemetry
ARG VERSION=dev
# -tags duckdb selects internal/sqlengine's real engine (the untagged build gets
# the stub). CGO_ENABLED=1 follows from the driver, not from a preference.
RUN CGO_ENABLED=1 go build -tags duckdb -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/gawk-telemetry ./cmd/gawk-telemetry

# The dashboard is a React SPA (ui/) whose build output is embedded into the Go
# binary. It is built FIRST and in its own stage so the Go build never depends
# on npm being present — the same split that keeps `go build ./...` working on a
# fresh clone, where the binary simply serves a "UI not built" page.
#
# Only the manifests are copied before `npm ci`, so a source-only change reuses
# the dependency layer.
#
# The stage mirrors the repository layout under /src (docs/55 D3), exactly as
# gawk-admin's does: the UI depends on the shared session package as
# `file:../../common-ts/oidc-session`, and `npm ci` links that path, so it has
# to resolve here exactly as it does in a checkout. The package's own
# package.json is one of the manifests — it is what `npm ci` reads — and its
# source follows with the UI's. The same layout puts vite.config.ts's
# `../internal/dashboard/dist` where the Go stage collects it, so the sed that
# used to rewrite that path is gone.
# `cc`, not `static` and not `base`: this binary links glibc AND the C++
# runtime DuckDB is written in. `debian13` to match the trixie builder above —
# see the header. Still distroless, still nonroot, still no shell.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
COPY --from=build /out/gawk-telemetry /gawk-telemetry
# Attribution ships with the binary that links it: the Go/DuckDB notices for
# the -tags duckdb build, the UI notices for the embedded dashboard bundle,
# and LICENSE (repo-root context makes it reachable here, unlike the other
# two images).
COPY LICENSE /LICENSE
COPY gawk-telemetry/THIRD-PARTY-NOTICES.md /THIRD-PARTY-NOTICES.md
COPY gawk-telemetry/ui/THIRD-PARTY-NOTICES.md /THIRD-PARTY-NOTICES-ui.md
# 8080 is the PUBLIC ingest listener; 8081 is the read listener (dashboard,
# read API, MCP) and must never be routed publicly — D14. 8082 is /metrics, for
# a ClusterIP scrape only.
EXPOSE 8080
EXPOSE 8081
EXPOSE 8082
ENTRYPOINT ["/gawk-telemetry"]
