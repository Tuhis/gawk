#!/usr/bin/env bash
# One trim pass over this node's shared GOCACHE and staticcheck cache
# (action.yml has the why).
# Usage: trim.sh <cache root>/go <hours>. Run under flock by action.yml.
set -euo pipefail
go=$1
hours=$2
start=$(date +%s)

# Exactly the files Go's own trim removes: action (-a) and output (-d)
# entries in the two-hex-digit subdirectories, by mtime, which Go refreshes
# on use. Other jobs on the node delete (Go's own trim) and rename (go mod
# download) entries while this walks, and find and du exit 1 when one
# vanishes mid-walk; under pipefail that would end the pass before the log
# line and the stamp, so the next job would walk the whole volume again.
freed=$(find "$go/build" "$go/staticcheck" -mindepth 2 -maxdepth 2 -ignore_readdir_race -type f -name '*-[ad]' \
  -mmin +$((hours * 60)) -printf '%s\n' -delete |
  awk '{ n++; b += $1 } END { printf "%d files, %.1f GiB", n, b / 2^30 }')

# Logged before the sizes: du walks the whole cache, and a job that ends
# meanwhile takes this process with it. The stamp is already fresh by then, so
# no later job would make up for a missing line.
log=$go/trim.log
node=${CI_CACHE_NODE:-$(hostname)}
echo "$(date -u +%FT%TZ) $node: removed $freed unused for ${hours}h in $(($(date +%s) - start))s" >>"$log"
touch "$go/trim.stamp"

sizes=$({ du -sh "$go/build" "$go/staticcheck" "$go/mod" 2>/dev/null || true; } | awk '{ sub(".*/", "", $2); printf "%s%s=%s", sep, $2, $1; sep = " " }')
echo "$(date -u +%FT%TZ) $node: now $sizes" >>"$log"
tail -n 200 "$log" >"$log.tmp" && mv "$log.tmp" "$log"
