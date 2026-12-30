#!/usr/bin/env bash
# The apt half of android-container-setup: one list for the prebuilt CI image
# (Dockerfile beside this file) and for the jobs that run on a stale image or
# on the stock ubuntu:26.04. Runs as root.
#
#  * build: a C toolchain and cmake for the crates' vendored C, python3 for
#    tools/licenses, a JDK for Gradle and sdkmanager;
#  * host tests (the `rust` job): the GStreamer, PipeWire and D-Bus headers
#    and libclang, which gawk-rust-core's Linux-host crates link against.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
retry() {
  for attempt in 1 2 3; do
    [ "$attempt" = 1 ] || sleep $(((attempt - 1) * 15))
    "$@" && return 0
    echo "::warning::attempt ${attempt}/3 failed: $*"
  done
  return 1
}
retry apt-get -o APT::Update::Error-Mode=any update -qq
retry apt-get install -y -qq --no-install-recommends \
  ca-certificates curl unzip git build-essential \
  cmake pkg-config python3 openjdk-21-jdk-headless \
  libglib2.0-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libpipewire-0.3-dev \
  libclang-dev libdbus-1-dev >/dev/null
