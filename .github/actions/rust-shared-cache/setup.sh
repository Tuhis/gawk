#!/usr/bin/env bash
# action.yml's one step; its header has the why.
set -euo pipefail
bin="$RUNNER_TEMP/sccache-bin"

# Starts the server and exports what cargo needs to this script's own
# environment. Returns 1 when there is no cache to use: never an error.
start() {
  if [ -z "$SCCACHE_WEBDAV_PASSWORD" ]; then
    echo "No sccache password (a fork's PR, or a hosted runner): building without the shared Rust cache."
    return 1
  fi
  # Only the self-hosted pods resolve the in-cluster name; anywhere else
  # there is nothing to talk to.
  if ! getent hosts sccache-webdav.actions-runners.svc.cluster.local >/dev/null 2>&1; then
    echo "The sccache server does not resolve from here: building without the shared Rust cache."
    return 1
  fi
  mkdir -p "$bin"
  local tarball="sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl.tar.gz"
  # Guarded like the server start below: a failed fetch from github.com
  # or a checksum mismatch means an uncached build, not a red one. The
  # unverified binary is never run.
  if ! { curl -fsSL -o "$RUNNER_TEMP/$tarball" \
           "https://github.com/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/$tarball" &&
         echo "$SCCACHE_SHA256  $RUNNER_TEMP/$tarball" | sha256sum -c --quiet &&
         tar -xzf "$RUNNER_TEMP/$tarball" -C "$bin" --strip-components=1 \
           "sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl/sccache"; }; then
    echo "::warning::could not fetch or verify sccache $SCCACHE_VERSION, so this job builds without the shared Rust cache"
    return 1
  fi

  export SCCACHE_WEBDAV_ENDPOINT="$ENDPOINT"
  export SCCACHE_WEBDAV_USERNAME=sccache
  export SCCACHE_WEBDAV_KEY_PREFIX=gawk
  # One server for the whole job; the default 10-minute idle exit would
  # drop it between two long steps.
  export SCCACHE_IDLE_TIMEOUT=0
  if ! "$bin/sccache" --start-server > "$RUNNER_TEMP/sccache-start.log" 2>&1; then
    cat "$RUNNER_TEMP/sccache-start.log"
    echo "::warning::sccache could not start against $ENDPOINT, so this job builds without the shared Rust cache"
    return 1
  fi
  "$bin/sccache" --show-stats | sed -n '1,4p;/Cache location/p'
  export RUSTC_WRAPPER="$bin/sccache"
  # Part of the cache key through rav1e's NUM_JOBS; see the header.
  export CARGO_BUILD_JOBS=16
}

# The server has the password in its environment, so for `run` it must be gone,
# not just asked to go, before the next step.
stop() {
  if [ -n "${RUSTC_WRAPPER:-}" ]; then
    "$bin/sccache" --show-stats || true
    "$bin/sccache" --stop-server >/dev/null 2>&1 || true
  fi
  local comm pid
  for comm in /proc/[0-9]*/comm; do
    if [ "$(cat "$comm" 2>/dev/null)" = sccache ]; then
      pid=${comm#/proc/}
      kill -KILL "${pid%/comm}" 2>/dev/null || true
    fi
  done
}

if [ -n "$RUN" ]; then
  trap stop EXIT
  if start; then
    echo "Shared Rust cache, for this step only: sccache $SCCACHE_VERSION -> $ENDPOINT (cargo -j16)"
  fi
  bash -euo pipefail -c "$RUN"
  exit 0
fi

start || exit 0
echo "$bin" >> "$GITHUB_PATH"
{
  echo "SCCACHE_WEBDAV_ENDPOINT=$SCCACHE_WEBDAV_ENDPOINT"
  echo "SCCACHE_WEBDAV_USERNAME=$SCCACHE_WEBDAV_USERNAME"
  echo "SCCACHE_WEBDAV_PASSWORD=$SCCACHE_WEBDAV_PASSWORD"
  echo "SCCACHE_WEBDAV_KEY_PREFIX=$SCCACHE_WEBDAV_KEY_PREFIX"
  echo "SCCACHE_IDLE_TIMEOUT=0"
  echo "RUSTC_WRAPPER=$RUSTC_WRAPPER"
  echo "CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS"
} >> "$GITHUB_ENV"
echo "Shared Rust cache: sccache $SCCACHE_VERSION -> $ENDPOINT (cargo -j16)"
