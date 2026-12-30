#!/usr/bin/env bash
# Saves this job's Gradle downloads as the node's read-only dependency cache,
# for the jobs after it (action.yml says why read-only). Does nothing unless
# setup.sh found a shared cache with no entry for this dependency set. Never
# fails the job: the work it follows has already passed.
set -uo pipefail
to=${GAWK_GRADLE_SAVE_TO:-}
if [ -z "$to" ]; then
  echo "Nothing to save."
  exit 0
fi

# Built under a name of its own and renamed into place, so a reader sees all of
# it or none. mv -T onto a directory another job saved meanwhile fails, and
# theirs is as good.
tmp=$(mktemp -d "$(dirname "$to")/.tmp-XXXXXX") || exit 0
if cp -r "$GRADLE_USER_HOME/caches/modules-2" "$tmp/modules-2" &&
  cp -r "$GRADLE_USER_HOME/wrapper/dists" "$tmp/dists" &&
  find "$tmp" \( -name '*.lock' -o -name '*.lck' -o -name gc.properties \) -delete &&
  chmod 755 "$tmp" && mv -T "$tmp" "$to" 2>/dev/null; then
  echo "Saved $(du -sh "$to" | cut -f1) to $to"
else
  rm -rf "$tmp"
  echo "Not saved: another job got there first, or the volume is full."
fi

# Dependency sets no job has used for 14 days, and copies cut short.
find "$(dirname "$to")" -mindepth 1 -maxdepth 1 \
  \( -name '.tmp-*' -mtime +0 -o ! -name '.tmp-*' -mtime +14 \) \
  -exec rm -rf {} + || true
exit 0
