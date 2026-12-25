#!/usr/bin/env bash
# R100 (docs/103 RB9) — viewers' reports, from the relay to the operator's
# pager and back to the room, on the compose stack's reports lane: the
# relay with -reports, gawk-admin with a reporter hash key and a webhook
# receiver standing in for the pager, a synthetic broadcast to report as a
# stream, and `mallory`, a synthetic participant in `devroom`.
#
# Run it against a stack brought up with the lane's override:
#
#     docker compose -f docker-compose.yml -f dev/compose.reports.yml up -d --build --wait
#     ./e2e/reports-assert.sh
#
# Every reporter is a `docker compose run --rm reporter …` (gawk-roomsim's
# -report and -report-standalone), so each one is a container, and an
# address, of its own. What it proves, in order (each needs the relay's
# queue, gawk-admin's leader pull, its incidents and a real webhook at once,
# which no unit test has):
#
#   1. A stream report PAGES once: a standalone report about the broadcast
#      (the /subscribe session's Report) produces exactly one
#      report.received, a stream incident naming the broadcast.
#   2. A person report PAGES once: a room report about mallory (the room
#      session's RoomCommandReport) produces exactly one report.received, a
#      person incident naming mallory and devroom.
#   3. No delivery carries an address: no body the pager received holds an
#      IPv4 or IPv6 address, nor any of the reporters' or mallory's.
#   4. A second reporter FOLDS: another container reports mallory; the
#      incident's count and reporters become 2, and no second
#      report.received goes out for it.
#   5. Remove and ban: the person's room session ends, their address is
#      banned, the incident resolves removed_banned with a report.resolved,
#      and mallory's rejoin from the same address is refused with 451.
#   6. Dismiss: the stream incident resolves dismissed, with its
#      report.resolved.
#
# Needs bash, curl, jq and `docker compose` with the lane's override in
# COMPOSE_FILE (defaulted below when unset). About two minutes, most of it
# gawk-admin's 15 s pull. It deletes the ban it made, so it can run again
# after `docker compose up -d mallory`.
set -euo pipefail

cd "$(dirname "$0")/.."
export COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml:dev/compose.reports.yml}"
ADMIN="${ADMIN:-http://127.0.0.1:8088}"
RELAY="https://relay:4433"
ROOM=devroom
RECEIVED=fi.ioio.gawk.report.received
RESOLVED=fi.ioio.gawk.report.resolved

dump() {
    echo "--- diagnostics ---" >&2
    docker compose logs --tail 30 admin relay mallory >&2 2>&1 || true
    echo "--- deliveries ---" >&2
    pages | jq -c 'del(.raw)' | tail -20 >&2 || true
}
fail() { echo "::error::reports-assert: $*" >&2; dump; exit 1; }
step() { printf '\n== %s\n' "$*"; }

# wait_for <seconds> <what> <command…>: poll every 2 s until the command
# succeeds, or fail naming what never happened.
wait_for() {
    local deadline=$((SECONDS + $1)) what=$2
    shift 2
    until "$@"; do
        ((SECONDS < deadline)) || fail "timed out ${what}"
        sleep 2
    done
}

# Every delivery the sink has printed since this run started, one JSON
# object per line (an earlier run's stay in the sink's log).
START=$(date -u +%Y-%m-%dT%H:%M:%S)
pages() {
    docker compose logs --no-log-prefix webhook-sink 2>/dev/null | grep '^{' | jq -c --arg s "$START" 'select(.time >= $s)' || true
}
received() { pages | jq -c --arg t "$RECEIVED" 'select(.path == "/pager" and .type == $t)'; }

api() { curl -fsS -H "Authorization: Bearer $TOKEN" "$@"; }

# report <flags…>: one reporter container; prints its stdout, fails unless
# the relay acked.
report() {
    local out
    out=$(docker compose run --rm --no-deps -T reporter -url "$RELAY" -insecure -origin gawk-broadcast://native "$@" 2>&1) ||
        fail "the reporter ($*) exited $?: $out"
    grep -q '"type":"reportAck"' <<<"$out" || fail "the reporter ($*) got no ack: $out"
}

# held_report <name> <flags…>: a reporter that stays in the room after its
# report, so the next reporter's container cannot be handed its address
# (docker reuses a freed address at once, and two reporters at one address
# are one reporter to the hash). Removed on exit.
HELD=()
cleanup() { if [ ${#HELD[@]} -gt 0 ]; then docker rm -f "${HELD[@]}" >/dev/null 2>&1 || true; fi; }
trap cleanup EXIT
held_report() {
    local name=$1 cid
    shift
    cid=$(docker compose run -d --no-deps --name "$name" reporter -url "$RELAY" -insecure -origin gawk-broadcast://native "$@" -duration 0) ||
        fail "could not start the reporter $name"
    HELD+=("$cid")
    acked() { docker logs "$cid" 2>/dev/null | grep -q '"type":"reportAck"'; }
    wait_for 20 "waiting for $name's report to be acked" acked
}

# A container's address on the stack's network.
addr_of() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }

# --- 0. The lane is up --------------------------------------------------------
step "0. the portal is ready, the broadcast is live and mallory is in $ROOM"
wait_for 120 "waiting for the portal's /readyz" curl -fsS -o /dev/null "$ADMIN/readyz"
TOKEN=$(curl -fsS -X POST "$ADMIN/idp/mint" | jq -r .access_token)
hash_key() { [ "$(api "$ADMIN/api/v1/reports" | jq -r .status.hashKey)" = true ]; }
wait_for 30 "waiting for the portal to report its hash key" hash_key
stream_id() { docker compose logs --no-log-prefix pubsim-reported 2>/dev/null | sed -n 's/.*GAWK_PUBSIM_ID=\([A-Z0-9]*\).*/\1/p' | tail -1; }
has_stream() { [ -n "$(stream_id)" ]; }
wait_for 60 "waiting for the reported broadcast to publish" has_stream
SID=$(stream_id)
mallory_in() { docker compose logs --no-log-prefix mallory 2>/dev/null | grep -q '"type":"state"'; }
wait_for 60 "waiting for mallory's room state" mallory_in
MALLORY_IP=$(addr_of "$(docker compose ps -q mallory-net)")
[ -n "$MALLORY_IP" ] || fail "no address for mallory-net"
[ -z "$(received)" ] || fail "the pager has deliveries before any report: $(received | head -3)"
echo "broadcast $SID; mallory in $ROOM from $MALLORY_IP"

# --- 1. A stream report pages once --------------------------------------------
step "1. a standalone report about $SID pages once"
report -report-standalone "$SID" -report-category spam -report-note "rb9 stream report"
stream_paged() { [ "$(received | jq -s --arg b "$SID" '[.[] | select(.data.targetKind == "stream" and (.data.broadcastIds | index($b)))] | length')" -ge 1 ]; }
wait_for 60 "waiting for report.received about $SID" stream_paged
STREAM_INC=$(received | jq -rs --arg b "$SID" '[.[] | select(.data.targetKind == "stream" and (.data.broadcastIds | index($b)))][0].data.incidentId')
echo "stream incident $STREAM_INC paged"

# --- 2. A person report pages once --------------------------------------------
step "2. a room report about mallory pages once"
held_report rb9-rita -code "$ROOM" -nick rita -report person:mallory -report-category harassment -report-note "rb9 person report"
person_paged() { [ "$(received | jq -s '[.[] | select(.data.targetKind == "person" and .data.targetNickname == "mallory")] | length')" -ge 1 ]; }
wait_for 60 "waiting for report.received about mallory" person_paged
PERSON=$(received | jq -cs '[.[] | select(.data.targetKind == "person" and .data.targetNickname == "mallory")][0].data')
PERSON_INC=$(jq -r .incidentId <<<"$PERSON")
[ "$(jq -r .roomCode <<<"$PERSON")" = "$ROOM" ] || fail "the person page names room $(jq -r .roomCode <<<"$PERSON"), want $ROOM"
[ "$PERSON_INC" != "$STREAM_INC" ] || fail "mallory's report joined the stream's incident $STREAM_INC"
inc=$(api "$ADMIN/api/v1/reports/$PERSON_INC")
[ "$(jq -r '.participantId > 0 and .roomEpoch > 0 and .removable' <<<"$inc")" = true ] ||
    fail "mallory's incident is not a removable person in an epoch: $(jq -c 'del(.reports)' <<<"$inc")"
# "rita (2)" on a quick re-run: the last run's rita may still hold the name
# until her session times out.
[ "$(jq -r '.reports[0].reporterNickname | startswith("rita")' <<<"$inc")" = true ] ||
    fail "the incident's report carries the reporter nickname $(jq -r '.reports[0].reporterNickname' <<<"$inc"), not rita's"
echo "person incident $PERSON_INC paged; participant $(jq -r .participantId <<<"$inc") of $ROOM"

# --- 3. No address in a delivery ----------------------------------------------
step "3. no delivery carries an address"
# Every string in every body the pager received, timestamps left out
# (21:17:41 is not an address). Here-strings, never `… | grep -q`: grep
# exiting at its first match fails the writer, and pipefail then reads a
# match as a miss (docs/gotchas.md).
no_address() {
    local leaves raws
    leaves=$(pages | jq -r '.raw | fromjson | .. | strings | select(test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T") | not)')
    raws=$(pages | jq -r .raw)
    [ -n "$raws" ] || fail "the pager received nothing to check"
    if grep -Eq '(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}($|[^0-9.])' <<<"$leaves"; then
        fail "a delivery carries an IPv4 address: $(grep -Eo '([0-9]{1,3}\.){3}[0-9]{1,3}' <<<"$leaves" | sort -u | tr '\n' ' ')"
    fi
    if grep -Eiq '(^|[^0-9a-f:])([0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}($|[^0-9a-f:])' <<<"$leaves"; then
        fail "a delivery carries what looks like an IPv6 address: $(grep -Eio '([0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}' <<<"$leaves" | sort -u | tr '\n' ' ')"
    fi
    local ip
    for ip in "$MALLORY_IP" "${RITA_IP:-}" "${SAM_IP:-}"; do
        if [ -n "$ip" ] && grep -qF "\"$ip" <<<"$raws"; then fail "a delivery carries the address $ip"; fi
    done
    for k in reporterNickname reporterAddr reporterHash reporters_hash; do
        if grep -q "\"$k\"" <<<"$raws"; then fail "a delivery carries $k"; fi
    done
    for nick in rita sam; do
        if grep -q "\"$nick\"" <<<"$raws"; then fail "a delivery carries the reporter nickname $nick"; fi
    done
}
no_address
echo "$(pages | grep -c .) deliveries, no address, reporter nickname or hash in any"

# --- 4. A second reporter folds -----------------------------------------------
step "4. a second reporter about mallory updates the incident and pages nobody"
held_report rb9-sam -code "$ROOM" -nick sam -report person:mallory -report-category harassment
RITA_IP=$(addr_of rb9-rita)
SAM_IP=$(addr_of rb9-sam)
[ "$RITA_IP" != "$SAM_IP" ] || fail "rita and sam share $RITA_IP: the fold would count one reporter"
folded() { [ "$(api "$ADMIN/api/v1/reports/$PERSON_INC" | jq -r '"\(.count) \(.reporters)"')" = "2 2" ]; }
wait_for 60 "waiting for incident $PERSON_INC to count 2 reports from 2 reporters" folded
# One more pull interval: a second page would have gone out with the fold.
sleep 17
n=$(received | jq -s --argjson id "$PERSON_INC" '[.[] | select(.data.incidentId == $id)] | length')
[ "$n" = 1 ] || fail "incident $PERSON_INC paged $n times, want 1"
n=$(received | jq -s --argjson id "$STREAM_INC" '[.[] | select(.data.incidentId == $id)] | length')
[ "$n" = 1 ] || fail "incident $STREAM_INC paged $n times, want 1"
echo "incident $PERSON_INC: 2 reports, 2 reporters, still one page"

# --- 5. Remove and ban --------------------------------------------------------
step "5. remove and ban ends mallory's session and refuses the rejoin with 451"
res=$(api -X POST -H 'Content-Type: application/json' -d '{"reason":"rb9 e2e"}' \
    "$ADMIN/api/v1/reports/$PERSON_INC/remove-and-ban")
[ "$(jq -r .report.resolution <<<"$res")" = removed_banned ] || fail "remove-and-ban answered $res"
[ "$(jq -r .ban.target.type <<<"$res")" = ip ] || fail "the ban is not an IP ban: $(jq -c .ban <<<"$res")"
BAN_ID=$(jq -r .ban.id <<<"$res")
[ "$(jq -r .ban.target.value <<<"$res")" = "$MALLORY_IP/32" ] ||
    fail "the ban is on $(jq -r .ban.target.value <<<"$res"), want mallory's $MALLORY_IP/32"
# This run's close only: a re-run's mallory container keeps the last one's log.
mallory_closes() { docker compose logs --no-log-prefix --since "${START}Z" mallory 2>/dev/null | grep '"type":"close"' || true; }
removed() { [ -n "$(mallory_closes)" ]; }
wait_for 20 "waiting for mallory's room session to end" removed
close=$(mallory_closes | tail -1)
[ "$(jq -r .code <<<"$close")" = 4021 ] || fail "mallory's session closed with $close, want 4021 (removed)"
echo "mallory's session ended: $close"
resolved() { pages | jq -e --arg t "$RESOLVED" --argjson id "$PERSON_INC" \
    'select(.type == $t and .data.incidentId == $id and .data.resolution == "removed_banned")' >/dev/null; }
wait_for 20 "waiting for report.resolved removed_banned" resolved
rejoin_status() {
    docker compose run --rm --no-deps -T mallory -url "$RELAY" -insecure -origin gawk-broadcast://native \
        -code "$ROOM" -nick mallory -duration 5s 2>&1 | sed -n 's/^GAWK_ROOMSIM_DIAL_STATUS=//p'
}
# The relay applies the Ban CR from its watch: a few seconds at most.
rejoin_refused() { [ "$(rejoin_status)" = 451 ]; }
wait_for 30 "waiting for mallory's rejoin to be refused with 451" rejoin_refused
echo "mallory's rejoin from $MALLORY_IP: 451"
# --- 6. Dismiss ---------------------------------------------------------------
step "6. dismissing the stream incident resolves it"
res=$(api -X POST -H 'Content-Type: application/json' -d '{"reason":"other"}' "$ADMIN/api/v1/reports/$STREAM_INC/dismiss")
[ "$(jq -r '"\(.state) \(.resolution)"' <<<"$res")" = "resolved dismissed" ] || fail "dismiss answered $res"
dismissed() { pages | jq -e --arg t "$RESOLVED" --argjson id "$STREAM_INC" \
    'select(.type == $t and .data.incidentId == $id and .data.resolution == "dismissed")' >/dev/null; }
wait_for 20 "waiting for report.resolved dismissed" dismissed
echo "incident $STREAM_INC dismissed"

# Leave the lane as it was found: lift the ban, so `docker compose up -d
# mallory` and a second run work (the incidents are resolved, so a second
# run's reports open new ones and page again).
api -X DELETE "$ADMIN/api/v1/bans/$BAN_ID" >/dev/null || echo "note: could not delete ban $BAN_ID" >&2

# The fold, the resolution and the removal paged too: still no address.
no_address

echo
echo "reports-assert: every property held"
