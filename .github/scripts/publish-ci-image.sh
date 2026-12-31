#!/usr/bin/env bash
# Moves a CI image's floating tag to a build that is already in GHCR, once the
# in-cluster registry cache has the whole image.
#
#   publish-ci-image.sh <repository> <digest> <tag>
#   publish-ci-image.sh tuhis/gawk-android-ci sha256:… latest
#
# Container jobs pull these images from that cache. It fetches an image it
# lacks from GHCR while the first request waits, 1 to 3 minutes for these, and
# docker gives up after 30 s (29.10.2 does, 29.4 did not): jobs that started after the
# tag had moved and before the copy was done failed at "Initialize containers"
# (runs 52883322971 and 52933443388). So the copy comes first, by digest, and
# nothing asks for that digest until the tag names it.
#
# The copy is advisory: outside the cluster the cache does not resolve, and
# without it the tag moves all the same.
set -euo pipefail

repo=${1:?repository} digest=${2:?digest} tag=${3:?tag}
registry=${REGISTRY:-ghcr.io}
mirror=${MIRROR:-registry-cache.actions-runners.svc.cluster.local:5000}
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "not a digest: $digest" >&2; exit 2; }

warm() {
  local accept url index child
  if ! getent hosts "${mirror%:*}" >/dev/null; then
    echo "No in-cluster registry cache here; nothing to warm."
    return
  fi
  accept='Accept: application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json'
  url=http://$mirror/v2/$repo/manifests
  # Asking zot for the index copies only the index. The layers come with the
  # manifests it lists, so ask for each. zot closed a request that took 75 s to
  # copy the image (2026-12-30) but finished the copy: hence the retry.
  index=$(curl -fsS --max-time 60 --retry 3 --retry-all-errors -H "$accept" "$url/$digest") || return
  for child in $(grep -o 'sha256:[0-9a-f]\{64\}' <<<"$index" | sort -u); do
    curl -fsS -o /dev/null --max-time 600 --retry 3 --retry-all-errors \
      -w "registry cache: $child %{http_code} %{time_total}s\n" -H "$accept" "$url/$child" || return
  done
}

warm || echo "::warning::The registry cache does not have $repo@$digest: the first jobs to pull it may time out."

docker buildx imagetools create --tag "$registry/$repo:$tag" "$registry/$repo@$digest"
# The cache holds this digest, so the tag must name it and not a rewritten copy.
# (Through json: buildx ignores a plain '{{.Manifest.Digest}}'.)
now=$(docker buildx imagetools inspect --format '{{json .Manifest}}' "$registry/$repo:$tag" | jq -r .digest)
[ "$now" = "$digest" ] || { echo "::error::$repo:$tag is $now, not $digest" >&2; exit 1; }
echo "$registry/$repo:$tag is $digest"
