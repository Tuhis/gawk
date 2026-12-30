#!/usr/bin/env bash
# The Android app end to end on an emulator (docs/99 D22, AN3/AN5's
# emulator criteria): D9's synthetic broadcast to a relay built in the job,
# through a relay restart that must give the broadcast back on the same code
# (G6's CI half), watched by the app's own native player, then ended from
# the Broadcast tab (G12's app half).
#
#   emulator-e2e.sh APK RELAY_BIN
#
# Needs adb with one booted emulator, which reaches this host at 10.0.2.2,
# and curl. The relay listens on UDP :4933 with a dev certificate (docs/41);
# the app's debug-only launch extras point it there (MainActivity.devConfig).
set -euo pipefail
apk="$1"
relay_bin="$2"
work="$(mktemp -d)"
port=4933
ops=127.0.0.1:2913
log="$work/relay.log"
# A fixed resume-token key, so a token minted before the restart is good
# after it (in production every pod shares the key the same way).
key=$(printf '%064d' 7)

relay() {
  "$relay_bin" -addr ":$port" -dev-cert -dev-cert-hosts 10.0.2.2,localhost,127.0.0.1 \
    -metrics-addr "$ops" -rooms -resume-token-key "$key" >>"$log" 2>&1 &
  relay_pid=$!
  for _ in $(seq 50); do curl -fs "http://$ops/healthz" >/dev/null && return; sleep 0.2; done
  echo "relay did not come up" >&2; cat "$log" >&2; exit 1
}
cleanup() { kill "${relay_pid:-0}" 2>/dev/null || true; }
trap cleanup EXIT

# Waits up to $1 s for a command to succeed.
until_ok() {
  local t=$1; shift
  for _ in $(seq "$t"); do "$@" && return 0; sleep 1; done
  return 1
}

# The relay's view of the one broadcast: frames relayed, config, keyframe.
live() {
  curl -fs "http://$ops/statusz" | python3 -c '
import json, sys
b = list(json.load(sys.stdin)["broadcasts"].values())
ok = [x for x in b if x["publisherActive"] and x["hasConfig"] and x["framesRelayed"] > 60 and x["cachedKeyframeBytes"] > 0]
sys.exit(0 if ok else 1)'
}

codes() { grep -o 'publisher session started.*broadcast_id=[A-Z0-9]*' "$log" | sed 's/.*broadcast_id=//'; }

relay
adb install -r "$apk" >/dev/null
adb shell pm grant fi.ioio.gawk android.permission.POST_NOTIFICATIONS
adb shell am force-stop fi.ioio.gawk
adb logcat -c
adb shell am start -n fi.ioio.gawk/.MainActivity \
  --es devRelay "https://10.0.2.2:$port" --ez devTestSource true --ez devGoLive true \
  --ez devAgreed true >/dev/null

echo "== the synthetic broadcast reaches the relay"
until_ok 60 live || { echo "no live broadcast" >&2; adb logcat -d | grep -E ' gawk ' | tail -40 >&2; exit 1; }
code=$(codes | tail -1)
echo "live on $code"

echo "== a relay restart gives the broadcast back on the same code (G6)"
kill "$relay_pid"; wait "$relay_pid" 2>/dev/null || true
sleep 2
relay
until_ok 90 live || { echo "no broadcast after the restart" >&2; adb logcat -d | grep -E ' gawk ' | tail -40 >&2; exit 1; }
again=$(codes | tail -1)
[ "$again" = "$code" ] || { echo "reclaimed $again, want $code" >&2; exit 1; }
echo "resumed on $again"

echo "== the native player decodes it (MediaCodec to a SurfaceView)"
adb logcat -c
# The link names this relay: one without `relay=` means the default fleet
# (docs/68 D1), not the server the app has selected.
adb shell am start -a android.intent.action.VIEW -d "gawk://watch/$code?relay=https%3A%2F%2F10.0.2.2%3A$port" >/dev/null
rendered() { adb logcat -d | grep -E 'decoder: DecodeCounters' | grep -qE 'rendered: [1-9]'; }
until_ok 90 rendered || { echo "the player rendered nothing" >&2; adb logcat -d | grep -E ' gawk ' | tail -40 >&2; exit 1; }
adb logcat -d | grep -E 'decoder: DecodeCounters' | tail -1
adb shell input keyevent KEYCODE_BACK

echo "== End broadcast from the Broadcast tab (R78: viewers told now)"
adb shell am start -n fi.ioio.gawk/.MainActivity --es devTab Broadcast >/dev/null
sleep 2
tap() {
  adb exec-out uiautomator dump /dev/tty 2>/dev/null | python3 -c '
import re, sys
xml = sys.stdin.read()
m = re.search(r"resource-id=\"" + sys.argv[1] + r"\"[^>]*bounds=\"\[(\d+),(\d+)\]\[(\d+),(\d+)\]\"", xml)
if not m: sys.exit(1)
x1, y1, x2, y2 = map(int, m.groups())
print((x1 + x2) // 2, (y1 + y2) // 2)' "$1"
}
xy=$(until_ok 10 tap broadcast.end && tap broadcast.end) || { echo "no End broadcast button" >&2; exit 1; }
adb shell input tap $xy
ended() { ! curl -fs "http://$ops/statusz" | grep -q '"publisherActive":true'; }
until_ok 20 ended || { echo "the broadcast did not end" >&2; exit 1; }
echo "ended"
echo "PASS"
