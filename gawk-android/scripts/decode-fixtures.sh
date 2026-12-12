#!/usr/bin/env bash
# G7's "Rust tests on recorded streams" on Android (docs/99 D22): builds the
# decode-fixture test binary for the emulator's ABI, pushes it over adb and
# runs it there, against the device's own MediaCodec decoders.
#
#   decode-fixtures.sh [ABI]        default x86_64; needs adb with one device
set -euo pipefail
abi="${1:-x86_64}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here/rust"
cargo ndk --platform 34 -t "$abi" test --locked -p gawk-android-core --test decode_fixtures --release --no-run
target="${CARGO_TARGET_DIR:-$here/rust/target}"
triple=$([ "$abi" = x86_64 ] && echo x86_64-linux-android || echo aarch64-linux-android)
# The newest test binary, under deps/ or (cargo's newer build-dir layout)
# build/<crate>/<hash>/out/; ls would fail on whichever layout is absent.
bin=$(find "$target/$triple/release" -type f -name 'decode_fixtures-*' ! -name '*.d' -perm -u+x \
  -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)
[ -n "$bin" ] || { echo "decode_fixtures binary not found under $target" >&2; exit 1; }
adb push "$bin" /data/local/tmp/decode_fixtures >/dev/null
adb shell "chmod 755 /data/local/tmp/decode_fixtures && /data/local/tmp/decode_fixtures --test-threads=1"
