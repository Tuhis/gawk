#!/usr/bin/env bash
# R89 CM8 (docs/93 D22, §5.2 steps 5 and 6) — a room camera across a real
# two-pod relay fleet.
#
# The unit suite proves the view-ticket gate and the revocation against
# in-process pods and a fake API server (internal/transport's
# camera_cluster_test.go). What only this tier can add is the real control
# plane and a real camera: a browser publishing its camera through the
# chart's NodePort, the origin Lease's camera annotation read by a pod that
# never saw the publish, the deny-list written to a Room CR the chart's CRD
# validated and delivered by a real informer, and the relay's RBAC permitting
# that status write.
#
# What it proves, in order:
#
#   1. A browser (the production app on Chromium's fake camera, cameras.mjs
#      --hold-camera) starts a call, a room with cameras (docs/95 D18),
#      through the load balancer and turns its camera on. The room's CR
#      carries spec.cameras, and one pod's /statusz lists a broadcast of
#      kind "camera" with a live publisher: the camera's origin.
#   2. gawk-camsim, a raw client that does not behave, joins the room and
#      dials the camera with NO view ticket, on every pod its flows reach:
#      every dial is refused with 403 before the upgrade.
#   3. With the room's view ticket its sessions open, and they are spread
#      over the fleet: the pod that is not the camera's origin serves at
#      least one of them as an EDGE (its /statusz row for the camera has
#      role "edge" and a subscriber). That is the pod steps 2, 4 and 5 are
#      about.
#   4. The client's control session ends and it keeps its camera sessions
#      open, ignoring that it is no longer in the room. The relay closes
#      every one of them with 4000, on the origin and on the edge, and the
#      room's CR carried the deny-list entry that told the other pod.
#   5. A redial with the old, still unexpired ticket is refused with 403 on
#      every pod.
#   6. The camera is still on: revoking one viewer ended nobody's camera.
#
# "Removed" here is the end of the viewer's control session, which is the
# only way a participant ever goes as far as the relay is concerned (docs/93
# §5.2 step 6: a leave, a removal, a ban and a drop are one path). An IP ban
# cannot stand in for it in this tier: every client arrives SNAT'd from one
# address through the kind port mapping, so a ban would take the camera's
# publisher down with the viewer.
#
# Needs e2e/bin/gawk-camsim, the built app (gawk-app/dist), `npm ci` in
# e2e/, and GAWK_E2E_CERT_HASH (the relay certificate's SHA-256, hex).
#
# Usage: cameras-assert.sh <namespace> [deadline-seconds]
set -euo pipefail

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CAMSIM="$E2E_DIR/bin/gawk-camsim"
OUT="$E2E_DIR/out"
mkdir -p "$OUT"
RELAY_URL=${GAWK_E2E_URL:-https://127.0.0.1:4433}
: "${GAWK_E2E_CERT_HASH:?cameras-assert.sh needs GAWK_E2E_CERT_HASH (the relay certificate hash)}"

NS=${1:?usage: cameras-assert.sh <namespace> [deadline]}
DEADLINE=${2:-120}
# How long gawk-camsim holds its sessions before it leaves the room: the
# window in which this script reads the pods. Well inside the view ticket's
# 60 s, which the redial in step 5 must still be inside.
HOLD=15
VIEWERS=12

mapfile -t PODS < <(kubectl -n "$NS" get pods -l app.kubernetes.io/name=gawk-server \
  -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')
if [ "${#PODS[@]}" -ne 2 ]; then
  echo "expected 2 relay pods in $NS, found ${#PODS[@]}: ${PODS[*]-}" >&2
  exit 1
fi

# The supervised port-forward pattern of rooms-assert.sh, for its reasons.
declare -A PORT
forward() { # forward <pod> <local-port>
  local pod=$1 port=$2 kid=
  trap 'kill "$kid" 2>/dev/null; exit 0' TERM INT
  while true; do
    kubectl --cache-dir="$OUT/kubectl-cache-$pod" -n "$NS" port-forward "pod/$pod" "$port:2112" >/dev/null 2>"$OUT/forward-$pod.err" &
    kid=$!
    wait "$kid" 2>/dev/null || true
    sleep 1
  done
}
i=0
for p in "${PODS[@]}"; do
  PORT[$p]=$((21800 + i))
  forward "$p" "${PORT[$p]}" &
  i=$((i + 1))
done
BROWSER_PID=
cleanup() {
  [ -n "$BROWSER_PID" ] && kill "$BROWSER_PID" 2>/dev/null || true
  kill $(jobs -p) 2>/dev/null || true
}
trap cleanup EXIT

CURL=(curl -sS --max-time 5 --retry 3 --retry-delay 1 --retry-connrefused)
statusz() { "${CURL[@]}" -f "http://127.0.0.1:${PORT[$1]}/statusz"; }

for p in "${PODS[@]}"; do
  end=$((SECONDS + 60))
  until curl -fs --max-time 3 -o /dev/null "http://127.0.0.1:${PORT[$p]}/healthz"; do
    if [ "$SECONDS" -ge "$end" ]; then
      echo "port-forward to $p (127.0.0.1:${PORT[$p]} -> 2112) never answered /healthz within 60s" >&2
      exit 1
    fi
    sleep 1
  done
done
echo "PASS: ops port-forwards ready on all ${#PODS[@]} pods (/healthz answered)"

# The camera's row on one pod's /statusz in the given role, or null.
# /statusz keys broadcasts by a per-process HMAC, so the camera is found by
# its kind and its live publisher: this script starts the fleet's only
# camera, and a camera that ended is gone from /statusz (it has no grace).
camera_row() { # camera_row <pod> <origin|edge>
  statusz "$1" | jq -c --arg role "$2" \
    '[.broadcasts // {} | to_entries[] | .value | select(.kind == "camera" and .role == $role and .publisherActive)] | first // null'
}

fail() {
  echo "FAIL: $*" >&2
  for p in "${PODS[@]}"; do
    echo "--- $p /statusz camera rows:" >&2
    statusz "$p" 2>/dev/null | jq -c '[.broadcasts // {} | to_entries[] | .value | select(.kind == "camera") | {role, publisherActive, subscribers, edgeSessions, graceRemainingSeconds}]' >&2 || echo "(unreachable)" >&2
    echo "--- $p camera log lines:" >&2
    kubectl -n "$NS" logs "$p" --tail=400 2>/dev/null | grep -i camera | tail -n 30 >&2 || true
  done
  echo "--- Room CRs:" >&2
  kubectl -n "$NS" get rooms.gawk.ioio.fi -o json 2>/dev/null | jq -c '.items[] | {cameras: .spec.cameras, lease: .status.lease, cameraDenied: .status.cameraDenied}' >&2 || true
  for f in "$OUT"/cameras-browser.out "$OUT"/cameras-browser.err "$OUT"/camsim.out "$OUT"/camsim.err; do
    [ -s "$f" ] && { echo "--- $f:" >&2; tail -n 20 "$f" >&2; }
  done
  exit 1
}

# ---- 1. a browser turns its camera on in a room with cameras ----------------
: > "$OUT/cameras-browser.out"
GAWK_E2E_URL="$RELAY_URL" GAWK_E2E_OUT_DIR="$OUT/cameras-cluster" \
  node "$E2E_DIR/cameras.mjs" --hold-camera > "$OUT/cameras-browser.out" 2> "$OUT/cameras-browser.err" &
BROWSER_PID=$!
end=$((SECONDS + DEADLINE))
until grep -q '^GAWK_CAMERA_ROOM=' "$OUT/cameras-browser.out"; do
  kill -0 "$BROWSER_PID" 2>/dev/null || fail "the browser publisher exited before its camera was on"
  [ "$SECONDS" -ge "$end" ] && fail "the browser's camera was not on within ${DEADLINE}s"
  sleep 1
done
ROOM=$(grep -m1 '^GAWK_CAMERA_ROOM=' "$OUT/cameras-browser.out" | cut -d= -f2)

ORIGIN=""
end=$((SECONDS + 30))
while [ -z "$ORIGIN" ]; do
  for p in "${PODS[@]}"; do
    [ "$(camera_row "$p" origin)" != null ] && ORIGIN=$p
  done
  [ -n "$ORIGIN" ] && break
  [ "$SECONDS" -ge "$end" ] && fail "no pod lists a live camera broadcast as its origin"
  sleep 1
done
EDGE=""
for p in "${PODS[@]}"; do [ "$p" != "$ORIGIN" ] && EDGE=$p; done
# A dynamic room's CR is named by its code, lower-cased.
room_cr() { kubectl -n "$NS" get rooms.gawk.ioio.fi "${ROOM,,}" -o json 2>/dev/null || echo null; }
[ "$(jq -r '.spec.cameras // false' <<<"$(room_cr)")" = true ] || fail "the Room CR of $ROOM does not carry spec.cameras: the browser's room was not created with cameras"
echo "PASS: 1. the browser's camera is live in a room with cameras (origin $ORIGIN, the other pod is $EDGE)"

# ---- 2–5. the viewer that does not behave -----------------------------------
: > "$OUT/camsim.out"
"$CAMSIM" -url "$RELAY_URL" -insecure -code "$ROOM" -viewers "$VIEWERS" -hold "${HOLD}s" -deadline 30s \
  > "$OUT/camsim.out" 2> "$OUT/camsim.err" &
CAMSIM_PID=$!
step_done() { grep -q "\"step\":\"$1\"" "$OUT/camsim.out"; }
await_step() { # await_step <step> <seconds>
  local end=$((SECONDS + $2))
  until step_done "$1"; do
    kill -0 "$CAMSIM_PID" 2>/dev/null || { step_done "$1" && return 0; fail "gawk-camsim exited before step $1: $(tail -n 1 "$OUT/camsim.err")"; }
    [ "$SECONDS" -ge "$end" ] && fail "gawk-camsim did not reach step $1 within $2s"
    sleep 0.5
  done
}
await_step noTicket 60
echo "PASS: 2. $VIEWERS dials of the camera with no view ticket were each refused with 403"

await_step watching 60
# The window is HOLD seconds: the edge pod must be serving a camera viewer
# inside it, or steps 4 and 5 say nothing about an edge.
end=$((SECONDS + HOLD - 3))
edge_subs=0
origin_subs=0
while :; do
  edge_subs=$(jq -r '.subscribers // 0' <<<"$(camera_row "$EDGE" edge)")
  origin_subs=$(jq -r '.subscribers // 0' <<<"$(camera_row "$ORIGIN" origin)")
  [ "$edge_subs" -ge 1 ] && break
  [ "$SECONDS" -ge "$end" ] && fail "the pod that is not the camera's origin ($EDGE) served no camera viewer as an edge: all $VIEWERS flows landed on $ORIGIN, so this run proves nothing about an edge"
  sleep 0.5
done
echo "PASS: 3. with the view ticket, $VIEWERS sessions opened: $edge_subs on the edge pod $EDGE, $origin_subs on the origin $ORIGIN"

await_step revoked $((HOLD + 45))
# The instruction to the other pod is a write to the Room CR (§5.2 step 6).
denied=$(jq -r '.status.cameraDenied // [] | length' <<<"$(room_cr)")
[ "$denied" -ge 1 ] || fail "the viewer's sessions were closed, but the Room CR carries no status.cameraDenied entry: the edge was not told through the CR"
echo "PASS: 4. the viewer left and kept watching: the relay closed all $VIEWERS sessions with 4000, and the Room CR names it in status.cameraDenied"

await_step redial 60
rc=0
wait "$CAMSIM_PID" || rc=$?
[ "$rc" = 0 ] || fail "gawk-camsim exited $rc: $(tail -n 1 "$OUT/camsim.err")"
echo "PASS: 5. $VIEWERS redials with the old, unexpired view ticket were each refused with 403"

# ---- 6. the camera is still on ---------------------------------------------
[ "$(camera_row "$ORIGIN" origin)" != null ] || fail "the camera ended when one of its viewers was removed"
[ "$(jq -r '.subscribers // 0' <<<"$(camera_row "$EDGE" edge)")" = 0 ] || fail "the edge pod still counts a camera viewer after the revocation"
kill -TERM "$BROWSER_PID"
wait "$BROWSER_PID" 2>/dev/null || true
BROWSER_PID=
grep -q '^GAWK_CAMERA_STILL_ON=true$' "$OUT/cameras-browser.out" || fail "the browser no longer shows its camera on"
echo "PASS: 6. the camera stayed on through the revocation, on the relay and in the browser"
echo "PASS: cameras across the fleet"
