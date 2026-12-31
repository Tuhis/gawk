#!/usr/bin/env bash
# action.yml's one step; its header has the why. Runs from the repository
# root, as root, in a job container.
set -euo pipefail
here=$(dirname "$0")
applied=/etc/gawk-android-ci/applied.sha256
root=/mnt/ci-cache

same() { # same <file>...: the image was built from exactly these files
  local f want
  for f in "$@"; do
    want=$(sha256sum "$f" | cut -d' ' -f1)
    grep -qx "$want  $(basename "$f")" "$applied" 2>/dev/null || {
      echo "$(basename "$f") is not what this image was built from: applying it."
      return 1
    }
  done
}

export ANDROID_HOME="${ANDROID_HOME:-/opt/android}" RUSTUP_HOME=/opt/rustup
same "$here/install-deps.sh" || bash "$here/install-deps.sh"
same gawk-android/scripts/install-sdk.sh || bash gawk-android/scripts/install-sdk.sh
same "$here/install-toolchain.sh" gawk-android/rust/rust-toolchain.toml ||
  CARGO_HOME=/opt/cargo bash "$here/install-toolchain.sh" gawk-android/rust
echo /opt/cargo/bin >> "$GITHUB_PATH"

# Explicit, because Gradle's default is Java's user.home, /root in a
# container, and not $HOME, which the runner sets to /github/home.
gradle_home=/opt/gradle-home
mkdir -p "$gradle_home"
{
  echo "RUSTUP_HOME=$RUSTUP_HOME"
  echo "GRADLE_USER_HOME=$gradle_home"
} >> "$GITHUB_ENV"

if [ "${SHARED_DOWNLOADS:-true}" != true ]; then
  # In the container, where the toolchain already is: $HOME is the runner's
  # small RAM-backed work volume.
  echo "CARGO_HOME=/opt/cargo" >> "$GITHUB_ENV"
  echo "Shared downloads are off for this job."
  exit 0
fi

if [ "$(stat -f -c %T "$root" 2>/dev/null || true)" != ceph ]; then
  echo "No shared cache at $root: Cargo and Gradle download into this container."
  exit 0
fi

shared=$root/android
mkdir -p "$shared/cargo" "$shared/gradle"
echo "CARGO_HOME=$shared/cargo" >> "$GITHUB_ENV"
echo "Cargo downloads: $shared/cargo"

# The two files that name nearly every version. What another file adds
# (rustls-platform-verifier's, from Cargo.lock) is simply downloaded when the
# entry does not have it.
key=$(cat gawk-android/gradle/libs.versions.toml \
  gawk-android/gradle/wrapper/gradle-wrapper.properties \
  | sha256sum | cut -c1-20)
dir=$shared/gradle/$key
if [ -d "$dir" ]; then
  # What save-gradle.sh's trim goes by. A trim running right now can still win:
  # Gradle then downloads what is missing.
  touch "$dir" || true
  mkdir -p "$gradle_home/wrapper"
  cp -r "$dir/dists" "$gradle_home/wrapper/dists"
  echo "GRADLE_RO_DEP_CACHE=$dir" >> "$GITHUB_ENV"
  echo "Gradle downloads: $dir"
else
  echo "GAWK_GRADLE_SAVE_TO=$dir" >> "$GITHUB_ENV"
  echo "Gradle downloads: none yet for $key; a job that succeeds saves its own."
fi
