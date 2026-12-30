#!/usr/bin/env bash
# Prints `image=<repository>@<digest>` for the image reference in $1, with the
# digest ghcr.io itself gives for tuhis/gawk-android-ci:latest. Prints nothing
# when ghcr.io does not answer, and the release job then runs on the stock
# image, installing everything.
set -uo pipefail
repo=tuhis/gawk-android-ci
token=$(curl -fsS --max-time 30 "https://ghcr.io/token?scope=repository:$repo:pull" |
  sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
digest=$(curl -fsSI --max-time 30 -H "Authorization: Bearer $token" \
  -H 'Accept: application/vnd.oci.image.index.v1+json' \
  "https://ghcr.io/v2/$repo/manifests/${2:-latest}" |
  tr -d '\r' | sed -n 's/^docker-content-digest: \(sha256:[0-9a-f]\{64\}\)$/\1/Ip')
if [ -z "$digest" ]; then
  echo "::warning::ghcr.io gave no digest for $repo; the release job uses the stock image" >&2
  exit 0
fi
echo "image=${1%:*}@$digest"
