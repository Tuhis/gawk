#!/usr/bin/env bash
# R90 VO1 (docs/94 D2, D3): build libopus 1.5.2's decoder to the standalone
# wasm the voice playout worklet runs. The output is committed; CI rebuilds
# it and fails on any byte difference, so never hand-edit opus.wasm.
#
#   bash gawk-app/opus/build.sh            # rewrite gawk-app/opus/opus.wasm
#   bash gawk-app/opus/build.sh OUT_DIR    # build into OUT_DIR instead
#
# Needs docker and the network. The shape is gawk-app/rnnoise/build.sh's.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$(realpath -m "${1:-$HERE}")
# By digest: a byte-compare is exactly where a re-pushed tag would show up.
EMSDK_IMAGE=emscripten/emsdk:4.0.10@sha256:90b757eb11fa9a0e3ce4d2d9f76d932a56018e4accc37b5a28b2783751e60eb7
OPUS_URL=https://github.com/xiph/opus/releases/download/v1.5.2/opus-1.5.2.tar.gz
OPUS_SHA256=65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"

curl -sSfL -o "$WORK/opus.tar.gz" "$OPUS_URL"
echo "$OPUS_SHA256  $WORK/opus.tar.gz" | sha256sum -c - >/dev/null
mkdir "$WORK/src" && tar xzf "$WORK/opus.tar.gz" -C "$WORK/src" --strip-components=1
cp "$HERE/gawk_opus.c" "$WORK/src/gawk_opus.c"

cat >"$WORK/src/gawk-build.sh" <<'INNER'
set -eu
cd /w
# Scalar float, no run-time CPU detection, no encoder-side extras: the
# worklet only decodes, and LTO drops what the five exports do not reach.
CFLAGS='-O3 -flto' emconfigure ./configure --quiet --host=wasm32-unknown-emscripten \
  --disable-shared --enable-static --disable-extra-programs --disable-doc \
  --disable-rtcd --disable-intrinsics --disable-hardening --disable-stack-protector \
  --disable-dred --disable-deep-plc --disable-osce
emmake make -j"$(nproc)" --quiet libopus.la
mkdir -p /out
# No JS glue, no imports: a module the AudioWorklet instantiates itself.
emcc -O3 -flto -Iinclude gawk_opus.c .libs/libopus.a \
  -sSTANDALONE_WASM --no-entry \
  -sEXPORTED_FUNCTIONS='["_gawk_dec_create","_gawk_dec_destroy","_gawk_dec_reset","_gawk_dec_decode","_gawk_packet_samples","_malloc","_free"]' \
  -sFILESYSTEM=0 -sINITIAL_MEMORY=4MB -sALLOW_MEMORY_GROWTH=0 -sSTACK_SIZE=512KB \
  -o /out/opus.wasm
INNER
# Sources in and the wasm out through the container's stdin and stdout, not
# bind mounts: CI's runners talk to a docker daemon that need not share
# their filesystem. The build's chatter goes to stderr.
mkdir "$WORK/out"
tar cf - -C "$WORK/src" . |
  docker run --rm -i --entrypoint sh "$EMSDK_IMAGE" -c \
    'mkdir /w && tar xf - -C /w && sh /w/gawk-build.sh >&2 && tar cf - -C /out opus.wasm' |
  tar xf - -C "$WORK/out"
cp "$WORK/out/opus.wasm" "$OUT/opus.wasm"
chmod 644 "$OUT/opus.wasm"
cp "$WORK/src/COPYING" "$OUT/COPYING"
sha256sum "$OUT/opus.wasm" | sed "s|  .*/|  |"
