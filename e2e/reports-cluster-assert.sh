#!/usr/bin/env bash
# R100 RB9 (docs/103 D6, D8, D15) — a report and a removal across a real
# two-pod relay fleet, with the reported person and the reporter on the pod
# that is NOT the room's home.
#
# The unit suite proves the proxied report against two in-process pods
# (internal/transport TestProxiedRoomReportLandsInTheHomeQueue) and the
# epoch gate against a fake store. What only this tier adds is the real
# fleet: the room's home claimed through a real Lease, the room link
# between two pods carrying the report and the removal, the home epoch
# being that Lease's generation, and the admin routes on each pod's ops
# listener.
#
# What it proves, in order:
#
#   1. A static Room CR is claimed by the pod the first joiner lands on: the
#      home. The other pod is the PROXY for everything below.
#   2. mallory joins through the proxy pod (the proxy's /statusz row for the
#      room counts her session), and so does rita, who reports mallory as a
#      person the moment she is in. rita gets the ack.
#   3. The report is in the HOME pod's queue (/internal/admin/reports), not
#      the proxy's: a person report about mallory's participant ID, from
#      rita's nickname, in room rb9room, at the epoch the home's
#      /internal/admin/rooms gives the room.
#   4. Remove through the admin route: the proxy pod answers 404 (it homes
#      nothing), the home answers 409 to any other epoch, and 204 to the
#      room's. mallory's proxied session is closed with 4021 (removed), the
#      proxy's session count drops, and the home's roster no longer has her.
#
# NOT here: Remove and ban. Every client arrives SNAT'd from one address
# through the kind port mapping (cameras-assert.sh says the same), so a ban
# would ban the reporter with the reported. The compose lane
# (e2e/reports-assert.sh) proves the ban and the 451.
#
# Usage: reports-cluster-assert.sh <namespace> <relay-admin-token> [deadline-seconds]
set -euo pipefail

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOMSIM="$E2E_DIR/bin/gawk-roomsim"
OUT="$E2E_DIR/out"
mkdir -p "$OUT"
RELAY_URL=${GAWK_E2E_URL:-https://127.0.0.1:4433}

NS=${1:?usage: reports-cluster-assert.sh <namespace> <relay-admin-token> [deadline]}
TOKEN=${2:?usage: reports-cluster-assert.sh <namespace> <relay-admin-token> [deadline]}
DEADLINE=${3:-120}
ROOM=rb9room
DISPLAY=RB9Room
# Queues keep records for 24 h, and an earlier run (or the room's previous
# home) may have left some: only records received since this run started
# count. RFC 3339 in UTC compares as a string.
START=$(date -u +%Y-%m-%dT%H:%M:%S)
# Each join is a new UDP flow, which kube-proxy sends to either pod at
# random: this many tries make missing the proxy pod a one-in-a-thousand
# event, not a flake.
TRIES=10

list_pods() {
  kubectl -n "$NS" get pods -l app.kubernetes.io/name=gawk-server \
    -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}'
}
mapfile -t PODS < <(list_pods)
if [ "${#PODS[@]}" -ne 2 ]; then
  echo "expected 2 relay pods in $NS, found ${#PODS[@]}: ${PODS[*]-}" >&2
  exit 1
fi

# rooms-assert.sh's supervised port-forwards, each with its own kubectl
# cache (that script says why).
declare -A PORT
forward() { # forward <pod> <local-port>
  local pod=$1 port=$2 kid= n=0
  trap 'kill "$kid" 2>/dev/null; exit 0' TERM INT
  while true; do
    kubectl --cache-dir="$OUT/kubectl-cache-rb9-$pod" -n "$NS" port-forward "pod/$pod" "$port:2112" >/dev/null 2>"$OUT/forward-rb9-$pod.err" &
    kid=$!
    wait "$kid" 2>/dev/null || true
    n=$((n + 1))
    echo "[forward $pod] kubectl port-forward exited (respawn #$n): $(tail -n 1 "$OUT/forward-rb9-$pod.err" 2>/dev/null)" >&2
    sleep 1
  done
}
i=0
for p in "${PODS[@]}"; do
  PORT[$p]=$((21700 + i))
  forward "$p" "${PORT[$p]}" &
  i=$((i + 1))
done
PIDS=()
cleanup() {
  for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
  # The raw path, never `kubectl delete room` (rooms-assert.sh says why).
  kubectl delete --raw "/apis/gawk.ioio.fi/v1alpha1/namespaces/$NS/rooms/$ROOM" >/dev/null 2>&1 || true
  kill $(jobs -p) 2>/dev/null || true
}
trap cleanup EXIT

CURL=(curl -sS --max-time 5 --retry 3 --retry-delay 1 --retry-connrefused)
ops() { echo "http://127.0.0.1:${PORT[$1]}"; }
statusz() { "${CURL[@]}" -f "$(ops "$1")/statusz"; }
admin() { "${CURL[@]}" -f -H "Authorization: Bearer $TOKEN" "$(ops "$1")$2"; }
# remove_status <pod> <participant> <epoch>: the HTTP status of a removal.
remove_status() {
  curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -X POST -H "Authorization: Bearer $TOKEN" \
    "$(ops "$1")/internal/admin/rooms/$ROOM/participants/$2/remove?epoch=$3"
}

for p in "${PODS[@]}"; do
  end=$((SECONDS + 60))
  until curl -fs --max-time 3 -o /dev/null "$(ops "$p")/healthz"; do
    [ "$SECONDS" -ge "$end" ] && { echo "port-forward to $p never answered /healthz" >&2; exit 1; }
    sleep 1
  done
done

fail() {
  echo "FAIL: $*" >&2
  for p in "${PODS[@]}"; do
    echo "--- $p /statusz rooms:" >&2
    statusz "$p" 2>/dev/null | jq -c '.rooms' >&2 || echo "(unreachable)" >&2
    echo "--- $p report queue:" >&2
    admin "$p" /internal/admin/reports 2>/dev/null | jq -c '.reports | map(del(.reporterAddr))' >&2 || echo "(unreachable)" >&2
  done
  ls "$OUT"/roomsim-rb9-*.out >/dev/null 2>&1 && tail -n 3 "$OUT"/roomsim-rb9-*.out >&2
  exit 1
}

first_state() { grep -m1 '"type":"state"' "$1" 2>/dev/null || true; }

# proxy_sessions <pod>: the sessions <pod> forwards for the room (its proxy
# row), 0 when it has none.
proxy_sessions() { statusz "$1" | jq --arg k "$KEY" '(.rooms[$k] | select(.role == "proxy") | .participants) // 0'; }
home_participants() { statusz "$HOMEPOD" | jq --arg k "$KEY" '.rooms[$k].participants // 0'; }

# --------------------------------------------- 1. a static room and its home
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: gawk.ioio.fi/v1alpha1
kind: Room
metadata:
  name: $ROOM
spec:
  kind: static
  displayCode: $DISPLAY
  displayName: "rb9 reports"
EOF
ANCHOR_LOG="$OUT/roomsim-rb9-anchor.out"
end=$((SECONDS + DEADLINE))
while true; do
  "$ROOMSIM" -url "$RELAY_URL" -insecure -code "$DISPLAY" -nick anchor -duration "$((DEADLINE * 3))s" \
    > "$ANCHOR_LOG" 2> "$ANCHOR_LOG.err" &
  pid=$!
  for _ in $(seq 50); do
    [ -n "$(first_state "$ANCHOR_LOG")" ] && break
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done
  [ -n "$(first_state "$ANCHOR_LOG")" ] && break
  wait "$pid" 2>/dev/null || true
  # A join before every informer has the CR is a 404: retry.
  [ "$SECONDS" -ge "$end" ] && fail "no join of $ROOM produced a RoomState within ${DEADLINE}s ($(cat "$ANCHOR_LOG.err"))"
  sleep 2
done
PIDS+=("$pid")
KEY=$(first_state "$ANCHOR_LOG" | jq -r .key)
HOMEPOD=""
end=$((SECONDS + DEADLINE))
until [ -n "$HOMEPOD" ]; do
  for p in "${PODS[@]}"; do
    if statusz "$p" | jq -e --arg k "$KEY" '.rooms[$k].role == "home"' >/dev/null 2>&1; then HOMEPOD=$p; fi
  done
  [ -n "$HOMEPOD" ] && break
  [ "$SECONDS" -ge "$end" ] && fail "no pod publishes $ROOM ($KEY) as its home"
  sleep 1
done
PROXYPOD=""
for p in "${PODS[@]}"; do [ "$p" != "$HOMEPOD" ] && PROXYPOD=$p; done
EPOCH=$(admin "$HOMEPOD" /internal/admin/rooms | jq -r --arg c "$ROOM" '.rooms[] | select(.code == $c) | .epoch // empty')
[ -n "$EPOCH" ] && [ "$EPOCH" != 0 ] || fail "the home's /internal/admin/rooms carries no epoch for $ROOM"
echo "PASS: $ROOM is homed on $HOMEPOD at epoch $EPOCH; $PROXYPOD is the proxy"

# join_proxied <tag> <roomsim flags…>: join the room until a session lands
# on the proxy pod; sets JOINED_LOG and JOINED_NICK to the one that did,
# which keeps its session. The nickname carries the try number, so records
# from tries that landed on the home are told apart.
join_proxied() {
  local tag=$1 n before log nick pid
  shift
  for n in $(seq "$TRIES"); do
    before=$(proxy_sessions "$PROXYPOD")
    log="$OUT/roomsim-rb9-$tag-$n.out"
    nick="$tag-$n"
    "$ROOMSIM" -url "$RELAY_URL" -insecure -code "$DISPLAY" -nick "$nick" -duration "$((DEADLINE * 3))s" "$@" \
      > "$log" 2> "$log.err" &
    pid=$!
    for _ in $(seq 50); do
      [ -n "$(first_state "$log")" ] && break
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    [ -n "$(first_state "$log")" ] || fail "$nick never got a RoomState ($(cat "$log.err"))"
    sleep 0.5
    if [ "$(proxy_sessions "$PROXYPOD")" -gt "$before" ]; then
      PIDS+=("$pid")
      JOINED_LOG=$log
      JOINED_NICK=$nick
      echo "  $nick landed on $PROXYPOD (proxied) on try $n"
      return 0
    fi
    echo "  $nick landed on $HOMEPOD; again"
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  fail "$TRIES joins as $tag all landed on the home pod $HOMEPOD"
}

# -------------------------------- 2. mallory and rita through the proxy pod
join_proxied mallory
MALLORY_LOG=$JOINED_LOG
MALLORY_NICK=$JOINED_NICK
MALLORY_ID=$(first_state "$MALLORY_LOG" | jq -r .yourID)
join_proxied rita -report "person:$MALLORY_NICK" -report-category harassment -report-note "rb9 cluster report"
RITA_LOG=$JOINED_LOG
RITA_NICK=$JOINED_NICK
end=$((SECONDS + 15))
until grep -q '"type":"reportAck"' "$RITA_LOG"; do
  [ "$SECONDS" -ge "$end" ] && fail "$RITA_NICK's report was never acked ($(tail -n 3 "$RITA_LOG"))"
  sleep 0.5
done
echo "PASS: $MALLORY_NICK (participant $MALLORY_ID) and $RITA_NICK are in $ROOM through $PROXYPOD; $RITA_NICK's report was acked"

# ------------------------------------------------ 3. the home pod's queue
rec=""
end=$((SECONDS + 15))
while [ -z "$rec" ]; do
  rec=$(admin "$HOMEPOD" /internal/admin/reports |
    jq -c --arg n "$RITA_NICK" --arg s "$START" '.reports[] | select(.reporterNickname == $n and .receivedAt >= $s)' | tail -n 1)
  [ -n "$rec" ] && break
  [ "$SECONDS" -ge "$end" ] && fail "$RITA_NICK's report is not in the home pod's queue"
  sleep 1
done
want=$(jq -cn --arg room "$ROOM" --arg nick "$MALLORY_NICK" --argjson id "$MALLORY_ID" --arg epoch "$EPOCH" \
  '{targetKind: "person", category: "harassment", note: "rb9 cluster report", roomCode: $room,
    targetNickname: $nick, participantId: $id, roomEpoch: ($epoch | tonumber)}')
got=$(jq -c '{targetKind, category, note, roomCode, targetNickname, participantId, roomEpoch}' <<<"$rec")
[ "$(jq -S . <<<"$got")" = "$(jq -S . <<<"$want")" ] || fail "the home's record is $got, want $want"
[ "$(admin "$PROXYPOD" /internal/admin/reports | jq --arg c "$ROOM" --arg s "$START" '[.reports[] | select(.roomCode == $c and .receivedAt >= $s)] | length')" = 0 ] ||
  fail "the proxy pod $PROXYPOD queued a report about $ROOM: reports belong to the room's home"
echo "PASS: the report is in $HOMEPOD's queue (a person, participant $MALLORY_ID, epoch $EPOCH) and not in $PROXYPOD's"

# ------------------------------------------- 4. Remove through the admin route
st=$(remove_status "$PROXYPOD" "$MALLORY_ID" "$EPOCH")
[ "$st" = 404 ] || fail "removal on the proxy pod answered $st, want 404 (it homes nothing)"
st=$(remove_status "$HOMEPOD" "$MALLORY_ID" "$((EPOCH + 1))")
[ "$st" = 409 ] || fail "removal at epoch $((EPOCH + 1)) answered $st, want 409 (stale)"
proxied_before=$(proxy_sessions "$PROXYPOD")
home_before=$(home_participants)
st=$(remove_status "$HOMEPOD" "$MALLORY_ID" "$EPOCH")
[ "$st" = 204 ] || fail "removal at the room's epoch answered $st, want 204"
end=$((SECONDS + 15))
until grep -q '"type":"close","code":4021' "$MALLORY_LOG"; do
  [ "$SECONDS" -ge "$end" ] && fail "$MALLORY_NICK's proxied session was not closed with 4021 ($(tail -n 2 "$MALLORY_LOG"))"
  sleep 0.5
done
end=$((SECONDS + 15))
until [ "$(proxy_sessions "$PROXYPOD")" -lt "$proxied_before" ]; do
  [ "$SECONDS" -ge "$end" ] && fail "$PROXYPOD still forwards $proxied_before session(s) after the removal"
  sleep 0.5
done
end=$((SECONDS + 15))
until [ "$(home_participants)" -lt "$home_before" ]; do
  [ "$SECONDS" -ge "$end" ] && fail "the home's roster still counts $home_before after the removal"
  sleep 0.5
done
echo "PASS: the proxy answered 404 and a stale epoch 409; at epoch $EPOCH the home removed $MALLORY_NICK, whose proxied session closed with 4021 and left both pods' counts"
