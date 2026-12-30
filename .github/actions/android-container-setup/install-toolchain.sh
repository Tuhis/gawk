#!/usr/bin/env bash
# The Rust half of android-container-setup: rustup, the toolchain and Android
# targets gawk-android/rust/rust-toolchain.toml pins, and cargo-ndk at the
# version pinned here and nowhere else. Everything already there is a no-op,
# so the image build, a job on a stale image and the emulator job (on a hosted
# runner, which has rustup) all run this one script.
#
#   install-toolchain.sh <dir holding rust-toolchain.toml>
#
# Installs into RUSTUP_HOME and CARGO_HOME, or rustup's defaults for them.
set -euo pipefail
CARGO_NDK_VERSION=4.1.2

export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export PATH="$CARGO_HOME/bin:$PATH"
cd "$1"
if ! command -v rustup >/dev/null; then
  curl -fsSL https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain none --no-modify-path
fi
rustup toolchain install
cargo install cargo-ndk --version "$CARGO_NDK_VERSION" --locked
rustc --version
