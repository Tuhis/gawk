# gawk-sampler image (R40, docs/71 D4/D5). The build context is the REPO ROOT,
# not this module's directory: gawk-sampler consumes gawk-server/screening
# through a local `replace` (D3 — one definition of the contract, never a
# mirror), so the relay module's tree has to be present at build time. Same
# constraint the gawk-admin and gawk-telemetry images document.
#
#   docker build -f gawk-sampler/deploy/Dockerfile -t gawk-sampler:dev .
#   docker build -f gawk-sampler/deploy/Dockerfile --target test .           # the suite, natively
#   docker build -f gawk-sampler/deploy/Dockerfile --target runtime-check .  # …and on distroless
#
# Three things travel in it besides the binary, and one deliberately does not:
#
#   * a MINIMAL ffmpeg (build-ffmpeg.sh): the h264/vp8/vp9 decoders and the
#     pipe from a keyframe to one RGB frame, nothing else. The sampler runs it
#     as a SUBPROCESS per sample (D4) — a decoder crash or CVE costs one
#     sample, never the sampler's address space — so it is never linked, and
#     it is LGPL-2.1-or-later only (no --enable-gpl, no --enable-nonfree). Its
#     licence text and the exact source and configure line ship under
#     /licenses/ffmpeg (docs/71 §8.1).
#   * ONNX Runtime's shared library, which the sampler loads at start-up
#     through onnxruntime_go (cgo, dlopen). MIT; its LICENSE and
#     ThirdPartyNotices ship under /licenses/onnxruntime.
#   * NOT the model. NudeNet's weights are AGPL-3.0 and gawk never
#     redistributes them: the chart's init container fetches them at deploy
#     time and checks a pinned SHA-256 (D5, §8.1). An image with no model in it
#     is also what lets CI and the dev stack run a generated test model.
#
# **This image is cgo** (onnxruntime_go), so the gawk-telemetry header's two
# lessons apply: the runtime is `cc` (ONNX Runtime is C++ and needs libstdc++),
# and the builder and the runtime are pinned to the SAME Debian release
# (trixie / debian13) so the binary, ffmpeg and the runtime agree on glibc. CI
# runs the built image (the `sampler` job), because building one is not
# evidence that it starts.

# What CI's runners already have of this build's downloads, from
# .github/actions/docker-downloads, which replaces the stages with contexts of the
# same name. Everywhere else, releases included, the stages are empty and the
# build downloads. Nothing in them is trusted: the build checks every file.
# ci-downloads: gawk-sampler/go.sum
FROM scratch AS ci-go
FROM scratch AS ci-files

FROM golang:1.27-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS ffmpeg
# CI's cache of Debian packages, tried before the archive itself. apt checks
# signatures and hashes either way. Empty everywhere else.
ARG PACKAGE_PROXY=
RUN for proxy in $PACKAGE_PROXY ""; do \
      apt-get ${proxy:+-o Acquire::http::Proxy=$proxy -o APT::Update::Error-Mode=any} update \
      && apt-get ${proxy:+-o Acquire::http::Proxy=$proxy} install -y --no-install-recommends nasm xz-utils \
      && break; \
    done \
 && rm -rf /var/lib/apt/lists/*
COPY gawk-sampler/deploy/build-ffmpeg.sh /usr/local/bin/build-ffmpeg.sh
RUN --mount=type=bind,from=ci-files,target=/ci-files \
    sh /usr/local/bin/build-ffmpeg.sh /opt/ffmpeg /tmp/ffmpeg-build \
 && rm -rf /tmp/ffmpeg-build

# ── ONNX Runtime ──────────────────────────────────────────────────────────
# Microsoft's NuGet package, pinned by version AND SHA-256 of the .nupkg. The
# version is the one onnxruntime_go's C API headers are written against (its
# README: "this library uses version 1.31.0 of the onnxruntime C API
# headers"); bump the two together.
#
# NuGet, not the GitHub release tarball: since 2026-11 every
# github.com/microsoft/onnxruntime/releases/download/... URL answers 404 (the
# 1.31.0 tarball this stage pinned included), which failed every sampler CI
# run. The package carries the same Microsoft build: the one real
# libonnxruntime.so (SONAME libonnxruntime.so.1, no symlink chain), LICENSE
# and ThirdPartyNotices.txt; it has no VERSION_NUMBER, so the stage writes it.
#
# The execution provider is a BUILD ARGUMENT (docs/71 §3, Rejected: a GPU image
# variant): the CPU package by default; a GPU variant sets ORT_PACKAGE to a
# CUDA package's NuGet id (lower case, e.g. microsoft.ml.onnxruntime.gpu.linux)
# and ORT_SHA256 to its digest — and needs a CUDA runtime base instead of
# distroless, which is why it is not a variant today.
FROM golang:1.27-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS onnxruntime
ARG PACKAGE_PROXY=
RUN for proxy in $PACKAGE_PROXY ""; do \
      apt-get ${proxy:+-o Acquire::http::Proxy=$proxy -o APT::Update::Error-Mode=any} update \
      && apt-get ${proxy:+-o Acquire::http::Proxy=$proxy} install -y --no-install-recommends unzip \
      && break; \
    done \
 && rm -rf /var/lib/apt/lists/*
ARG ORT_VERSION=1.31.0
ARG ORT_PACKAGE=microsoft.ml.onnxruntime
ARG ORT_SHA256=7e35fdb4f5adb62f01e60798e2e5ed05108f5fbbe1cca03fbcc37903cf7c5e3b
WORKDIR /tmp/ort
RUN --mount=type=bind,from=ci-files,target=/ci-files \
    { cp "/ci-files/${ORT_SHA256}" ort.nupkg 2>/dev/null \
      || curl -fsSL --retry 5 --retry-all-errors --retry-delay 3 -o ort.nupkg \
      "https://api.nuget.org/v3-flatcontainer/${ORT_PACKAGE}/${ORT_VERSION}/${ORT_PACKAGE}.${ORT_VERSION}.nupkg"; } \
 && echo "${ORT_SHA256}  ort.nupkg" | sha256sum -c - \
 && unzip -q ort.nupkg runtimes/linux-x64/native/libonnxruntime.so LICENSE ThirdPartyNotices.txt \
 && mkdir -p /out/lib /out/licenses \
 # The image carries the one library file, loaded by its full path
 # (-onnxruntime-lib).
 && cp runtimes/linux-x64/native/libonnxruntime.so /out/lib/libonnxruntime.so \
 && cp LICENSE ThirdPartyNotices.txt /out/licenses/ \
 && printf '%s\n' "${ORT_VERSION}" > /out/licenses/VERSION_NUMBER

# ── the sampler ───────────────────────────────────────────────────────────
FROM golang:1.27-trixie@sha256:9e90ede802d84ae4c908cea5ebd9751386bd5c925d94e51c45b38844341e4e50 AS build
WORKDIR /src
# Manifests before sources: the `go mod download` layer then depends on the
# go.mod/go.sum files alone and survives every edit that does not touch
# dependencies. gawk-sampler `replace`s gawk-server with ../gawk-server, so
# that module's manifests are part of its graph.
COPY gawk-server/go.mod gawk-server/go.sum ./gawk-server/
COPY gawk-sampler/go.mod gawk-sampler/go.sum ./gawk-sampler/
WORKDIR /src/gawk-sampler
# Go's own default.
ARG GOPROXY=https://proxy.golang.org,direct
RUN --mount=type=bind,from=ci-go,target=/ci-go go mod download
WORKDIR /src
COPY gawk-server/ ./gawk-server/
COPY gawk-sampler/ ./gawk-sampler/
WORKDIR /src/gawk-sampler
ARG VERSION=dev
# CGO_ENABLED=1 follows from onnxruntime_go, not from a preference: it binds
# the C API and dlopens the library the runtime stage carries.
RUN CGO_ENABLED=1 go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
      -o /out/gawk-sampler ./cmd/gawk-sampler

# ── the suite, against the real ffmpeg and ONNX Runtime ───────────────────
# `docker build --target test` is what CI's `sampler` job runs: the native
# tests (bitstream conversion through the real ffmpeg, the decode timeout and
# RLIMIT_CORE, inference on both test models) skip without these binaries on
# a developer's machine, and GAWK_SAMPLER_REQUIRE_NATIVE turns that skip into
# a failure here — a suite that skipped its native half would prove nothing.
# The ffmpeg and the library are the SAME files the runtime stage copies.
FROM build AS test
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /usr/local/bin/ffmpeg
COPY --from=onnxruntime /out/lib/libonnxruntime.so /usr/lib/libonnxruntime.so
ENV CGO_ENABLED=1 \
    GAWK_SAMPLER_FFMPEG=/usr/local/bin/ffmpeg \
    GAWK_SAMPLER_ONNXRUNTIME_LIB=/usr/lib/libonnxruntime.so \
    GAWK_SAMPLER_REQUIRE_NATIVE=1
RUN test -z "$(gofmt -l .)" || { gofmt -l .; exit 1; }
RUN go vet ./...
RUN go test -race -count=1 ./...

# ── the native tests again, where the files will actually run ─────────────
# The test stage runs on the Go builder, which has a full Debian userland; the
# runtime is distroless, which has almost none. A library ffmpeg or ONNX
# Runtime needs and only the builder carries would pass every test above and
# fail in the cluster — the R31 shape. So the decode and inference tests are
# compiled here and RUN on the runtime's base with the runtime's exact files:
# the shipped ffmpeg decoding the H.264, VP8 and VP9 fixtures through the code
# that builds the D4 command line, and the shipped library loading both test
# models. `docker build --target runtime-check` is what CI runs; nothing is
# exported from it.
FROM build AS check-bin
RUN CGO_ENABLED=1 go test -c -o /out/check/decode.test ./internal/decode \
 && CGO_ENABLED=1 go test -c -o /out/check/detect.test ./internal/detect

# The three COPYs below must stay the runtime stage's (same sources, same
# destinations) — that equality is the whole point of this stage.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runtime-check
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /usr/bin/ffmpeg
COPY --from=onnxruntime /out/lib/libonnxruntime.so /usr/lib/libonnxruntime.so
COPY --from=check-bin /out/check/ /check/
# The tests find testdata relative to their compiled-in source path (/src/…).
COPY gawk-sampler/testdata/ /src/gawk-sampler/testdata/
ENV GAWK_SAMPLER_FFMPEG=/usr/bin/ffmpeg \
    GAWK_SAMPLER_ONNXRUNTIME_LIB=/usr/lib/libonnxruntime.so \
    GAWK_SAMPLER_REQUIRE_NATIVE=1
# Exec form: there is no shell here. The three skipped tests stand in for
# ffmpeg with /bin/sh scripts, so they cannot run on distroless at all (the
# test stage ran them); skipping BY NAME means a new shell-using test fails
# here loudly instead of being skipped quietly.
RUN ["/check/decode.test", "-test.v", "-test.skip", "^(TestDecodeKillsAHangingDecoder|TestDecodeReportsAFailingDecoder|TestDecodeGivesTheDecoderNoEnvironment)$"]
RUN ["/check/detect.test", "-test.v"]

# ── ffmpeg ────────────────────────────────────────────────────────────────
# Built from the pinned, SHA-checked release tarball by the module's own
# script, which a developer also runs to get the ffmpeg the native tests use.
# nasm buys the decoders their SIMD paths (the script builds without it, just
# slower per sample). Only the script is copied first, so a Go-only change
# reuses this layer — the slowest one in the build.
# ── runtime ───────────────────────────────────────────────────────────────
# `cc`, not `static`: ONNX Runtime needs libstdc++ and libgcc_s, and the
# binary and ffmpeg link glibc. `debian13` to match the trixie builders. Still
# distroless, still nonroot (uid 65532), still no shell — the chart's init
# container runs `fetch-model` through the same exec-form ENTRYPOINT. Last in
# the file, so a plain `docker build` (the release publish) builds this stage.
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd
COPY --from=ffmpeg /opt/ffmpeg/bin/ffmpeg /usr/bin/ffmpeg
COPY --from=onnxruntime /out/lib/libonnxruntime.so /usr/lib/libonnxruntime.so
COPY --from=build /out/gawk-sampler /gawk-sampler
# Attribution ships with what it covers: the repository LICENSE, the Go
# notices for the binary, and the two native components' own terms.
COPY LICENSE /LICENSE
COPY gawk-sampler/THIRD-PARTY-NOTICES.md /THIRD-PARTY-NOTICES.md
COPY --from=ffmpeg /opt/ffmpeg/share/doc/ffmpeg/ /licenses/ffmpeg/
COPY --from=onnxruntime /out/licenses/ /licenses/onnxruntime/
# /metrics, /healthz and /readyz — ClusterIP only, never routed.
EXPOSE 9090
ENTRYPOINT ["/gawk-sampler"]
