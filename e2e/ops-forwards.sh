# The supervised ops port-forwards of cluster-, moderation-, rooms- and
# cameras-assert.sh. Sourced, not run. The caller sets NS, OUT (an existing
# directory) and PODS first, and its own EXIT trap, which must kill
# $(jobs -p), before it calls open_ops_forwards.
#
# SUPERVISED, not fire-and-forget. `kubectl port-forward` binds
# asynchronously: on a loaded runner that can take well over any fixed sleep,
# and the first assertion would then fail on curl exit 7 for a reason that has
# nothing to do with the relay. Worse, it EXITS on its first broken
# connection, which is plausible here, since these scripts watch pods hand
# broadcasts around, tear hubs down and get killed: without a restart, every
# later call against that pod fails for the rest of the run.

declare -A PORT

# Each supervised forward gets its OWN kubectl cache directory and counts
# its respawns to stderr (PR #302 review): a forward that keeps dying
# respawns kubectl every second, and those background processes racing
# the foreground's writes to ~/.kube/cache/discovery is the leading
# explanation for two runs in which kubectl lost the `rooms` resource — and
# `pods` — mid-step. With a private cache they cannot touch it, and the
# counter says whether the race was ever plausible.
forward() { # forward <pod> <local-port> — runs in the background, re-dials forever
  local pod=$1 port=$2 kid= n=0
  # Traps reset to default in a background subshell, so the supervisor needs
  # its own: without it the caller's EXIT trap orphans the kubectl.
  trap 'kill "$kid" 2>/dev/null; exit 0' TERM INT
  while true; do
    kubectl --cache-dir="$OUT/kubectl-cache-$pod" -n "$NS" port-forward "pod/$pod" "$port:2112" >/dev/null 2>"$OUT/forward-$pod.err" &
    kid=$!
    wait "$kid" 2>/dev/null || true
    n=$((n + 1))
    echo "[forward $pod] kubectl port-forward exited (respawn #$n): $(tail -n 1 "$OUT/forward-$pod.err" 2>/dev/null)" >&2
    sleep 1
  done
}

# --retry-connrefused covers the restart gap: a request that lands in the
# second between one kubectl dying and its successor binding is retried rather
# than reported as a pod that stopped answering. --retry does NOT retry a 4xx,
# so a deliberate 401 is still seen on the first try.
CURL=(curl -sS --max-time 5 --retry 3 --retry-delay 1 --retry-connrefused)
statusz() { "${CURL[@]}" -f "http://127.0.0.1:${PORT[$1]}/statusz"; }

# open_ops_forwards <first-local-port>: one forward per pod, on consecutive
# ports, and a bounded wait until each answers. /healthz, not /readyz: the
# latter 503s while a pod drains, which these scripts provoke on purpose.
open_ops_forwards() {
  local port=$1 limit=60 p end
  for p in "${PODS[@]}"; do
    PORT[$p]=$port
    forward "$p" "$port" &
    port=$((port + 1))
  done
  for p in "${PODS[@]}"; do
    end=$((SECONDS + limit))
    # -s without -S: a not-yet-bound forward is the EXPECTED state here, and
    # one "Could not connect" line per second is noise, not a diagnostic. The
    # one attempt that matters — the last — is repeated loudly on the way out.
    until curl -fs --max-time 3 -o /dev/null "http://127.0.0.1:${PORT[$p]}/healthz"; do
      if [ "$SECONDS" -ge "$end" ]; then
        echo "port-forward to $p (127.0.0.1:${PORT[$p]} -> 2112) never answered /healthz within ${limit}s" >&2
        curl -sS --max-time 3 -o /dev/null "http://127.0.0.1:${PORT[$p]}/healthz" >&2 || true
        exit 1
      fi
      sleep 1
    done
  done
  echo "PASS: ops port-forwards ready on all ${#PODS[@]} pods (/healthz answered)"
}
