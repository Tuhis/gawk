#!/usr/bin/env bash
# One trim pass over this node's shared npm cache and crate store (action.yml
# has the why).
# Usage: trim.sh <cache root>/downloads <days>. Run under flock by action.yml.
set -euo pipefail
dir=$1
days=$2
start=$(date +%s)

# Files other jobs replace or delete mid-walk make find and du exit 1; under
# pipefail that would end the pass before its stamp.
removed=$({ find "$dir/npm" "$dir/crates" -ignore_readdir_race -type f \
  -mtime +"$days" -printf '%s\n' -delete || true; } |
  awk '{ n++; b += $1 } END { printf "%d files, %.0f MiB", n, b / 2^20 }')

# Logged before the sizes, as in go-shared-cache: the job may end during du.
log=$dir/trim.log
node=${CI_CACHE_NODE:-$(hostname)}
echo "$(date -u +%FT%TZ) $node: removed $removed older than ${days}d in $(($(date +%s) - start))s" >>"$log"
touch "$dir/trim.stamp"

sizes=$({ du -sm "$dir/npm" "$dir/crates" 2>/dev/null || true; } |
  awk '{ sub(".*/", "", $2); printf "%s%s=%sMiB", sep, $2, $1; sep = " " }')
echo "$(date -u +%FT%TZ) $node: now $sizes" >>"$log"
tail -n 200 "$log" >"$log.tmp" && mv "$log.tmp" "$log"
