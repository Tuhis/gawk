#!/usr/bin/env bash
# The emulator's debug APK, named by what it is built from, so that a change
# to the relay alone can run the APK main has built instead of the same one
# again (android.yml's `changes`).
#
#   android-apk.sh name            the artifact name for this checkout
#   android-apk.sh find <name>     the ID of the run on main that holds it, or
#                                  nothing (the caller then builds it)
#
# `find` needs GH_TOKEN, GITHUB_REPOSITORY and GITHUB_REPOSITORY_ID.
set -euo pipefail

# Everything the build reads. The workflow and the setup action are here
# because they hold the build command and the toolchain; tools/licenses is not
# (it checks the app, and no byte of it is in the APK). A path the checkout
# lacks is an error: a renamed input must not drop out of the name unseen.
inputs=(
  gawk-android
  gawk-rust-core
  assets/icon/android
  .github/actions/android-container-setup
  .github/workflows/android.yml
)

case "${1:-}" in
  name)
    tree=$(for p in "${inputs[@]}"; do
      id=$(git rev-parse -q --verify "HEAD:$p") || {
        echo "android-apk.sh: no $p in this commit" >&2
        exit 1
      }
      echo "$id $p"
    done)
    echo "gawk-android-debug-in-$(sha256sum <<<"$tree" | cut -c1-40)"
    ;;
  find)
    # Any run can upload an artifact under any name, a fork's pull request
    # included, so only a push to this repository's own main counts:
    # head_repository_id tells it from a fork's branch called main, and the
    # run's event from a pull request or a manual run. Any failure means
    # "not found", which costs a build and never a check.
    found=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$2&per_page=100" --jq "
      .artifacts[]
      | select(.expired | not)
      | select(.workflow_run.head_branch == \"main\")
      | select(.workflow_run.head_repository_id == $GITHUB_REPOSITORY_ID)
      | .workflow_run.id") || exit 0
    for run in $found; do
      event=$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$run" --jq '.event + " " + .path') || continue
      if [ "$event" = "push .github/workflows/android.yml" ]; then
        echo "$run"
        exit 0
      fi
    done
    ;;
  *)
    echo "usage: $0 name | find <name>" >&2
    exit 2
    ;;
esac
