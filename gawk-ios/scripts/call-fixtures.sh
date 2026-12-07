#!/bin/bash
# R94 (docs/98 D17): the call the iOS UI tests join — room voice through a
# real gawk-mumble-bridge in front of the bridge's fake murmur (the macOS
# runners have no Docker for real murmur), a native Mumble user speaking a
# tone, and a room camera published by gawk-devpub.
#
#   gawk-ios/scripts/call-fixtures.sh <bin dir> <cert dir> <out dir>
#
# The relay must already run on 127.0.0.1:4499 with the rooms file
# (scripts/static-rooms.json: `ios-call` and `ios-call-stream` have voice
# and cameras) and these flags, which the voice pieces here must match:
#
#   -room-cameras -room-calls
#   -voice-bridge-addr 127.0.0.1:4444
#   -voice-bridge-public-url https://127.0.0.1:4443/voice
#   -voice-bridge-psk gawkci-bridge-psk-0001 -voice-ticket-secret gawkci-ticket-secret-0001
#   -voice-bridge-ca-file <cert dir>/cert.pem
#
# `<bin dir>` holds gawk-mumble-bridge, gawk-fakemurmur and gawk-mumblesim.
# Prints the tests' variables as NAME=value lines (for $GITHUB_ENV) and
# leaves everything running, logs in the out dir:
#
#   GAWK_UI_CALL_ROOM         voice (Mika, a native user, speaking) and a
#                             camera (Cam), nothing streamed: the people stage
#   GAWK_UI_CALL_STREAM_ROOM  one stream (Streamer), a camera and Noa in
#                             voice: the faces over the stream
set -euo pipefail

bin="$1"
certs="$2"
out="$3"
relay="https://127.0.0.1:4499"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
devpub="${GAWK_DEVPUB_BIN:-$here/../rust/target/debug/gawk-devpub}"
tone="$here/../../gawk-mumble-bridge/testdata/tone-440hz-10ms.opus"
mkdir -p "$out"

wait_for() {
  local file="$1" key="$2"
  for _ in $(seq 360); do
    if grep -q "^$key=" "$file" 2>/dev/null; then
      sed -n "s/^$key=//p" "$file" | head -1
      return 0
    fi
    sleep 0.5
  done
  echo "error: $file never printed $key" >&2
  cat "${file%.out}.log" >&2 || true
  return 1
}

"$bin/gawk-fakemurmur" -listen 127.0.0.1:64738 -channel ios-call -channel ios-call-stream \
  > "$out/murmur.out" 2> "$out/murmur.log" &
wait_for "$out/murmur.out" GAWK_FAKEMURMUR > /dev/null

"$bin/gawk-mumble-bridge" \
  -listen 127.0.0.1:4443 -internal-listen 127.0.0.1:4444 -ops-listen 127.0.0.1:4445 \
  -cert-file "$certs/cert.pem" -key-file "$certs/key.pem" \
  -psk gawkci-bridge-psk-0001 -ticket-secret gawkci-ticket-secret-0001 \
  -relay-url "$relay" -relay-ca-file "$certs/cert.pem" \
  -mumble-addr 127.0.0.1:64738 -mumble-insecure-skip-verify \
  > "$out/bridge.log" 2>&1 &
for _ in $(seq 60); do curl -sf http://127.0.0.1:4445/readyz > /dev/null && break; sleep 1; done
curl -sf http://127.0.0.1:4445/readyz > /dev/null || { echo "error: the bridge never got ready" >&2; tail -40 "$out/bridge.log" >&2; exit 1; }

# The native users: one speaking a tone in each room's channel. Names are
# server-wide in Mumble, so each room's has its own (a second "Mika" is
# refused with UsernameInUse).
"$bin/gawk-mumblesim" -addr 127.0.0.1:64738 -insecure -name Mika -channel ios-call -play "$tone" -loop \
  > "$out/mika.out" 2> "$out/mika.log" &
"$bin/gawk-mumblesim" -addr 127.0.0.1:64738 -insecure -name Noa -channel ios-call-stream -play "$tone" -loop \
  > "$out/noa.out" 2> "$out/noa.log" &
for f in mika noa; do
  for _ in $(seq 60); do grep -q '"session":[1-9]' "$out/$f.out" 2>/dev/null && break; sleep 0.5; done
  grep -q '"session":[1-9]' "$out/$f.out" || { echo "error: $f never joined murmur" >&2; cat "$out/$f.log" >&2; exit 1; }
done

# The cameras, and the stream the faces float over.
"$devpub" --url "$relay" --insecure --camera --room ios-call --nick Cam \
  > "$out/cam.out" 2> "$out/cam.log" &
"$devpub" --url "$relay" --insecure --camera --room ios-call-stream --nick Cam \
  > "$out/cam-stream.out" 2> "$out/cam-stream.log" &
"$devpub" --url "$relay" --insecure --secret "${GAWK_CALL_SECRET:-smoke}" --room ios-call-stream --nick Streamer \
  > "$out/streamer.out" 2> "$out/streamer.log" &
wait_for "$out/cam.out" GAWK_DEVPUB_CAMERA > /dev/null
wait_for "$out/cam-stream.out" GAWK_DEVPUB_CAMERA > /dev/null
wait_for "$out/streamer.out" GAWK_DEVPUB_ROOM > /dev/null

echo "GAWK_UI_CALL_ROOM=ios-call"
echo "GAWK_UI_CALL_STREAM_ROOM=ios-call-stream"
