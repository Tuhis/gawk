#!/usr/bin/env bash
# action.yml's one step; its header has the why. Runs from the repository
# root: as root in a job container, or as `runner` on our own runners, whose
# image (runner-image.sh) has everything in directories of its own under /opt.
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

export ANDROID_HOME="${ANDROID_HOME:-/opt/android}"

if [ "$(id -u)" != 0 ]; then
  # Nothing from the shared volume here: it all comes from the image, which only
  # main's android-ci-image.yml publishes.
  applied=/opt/android-tools/applied.sha256
  if [ ! -f "$applied" ]; then
    echo "::error::this runner's image has no Android toolchain. The pool is changing images: run the job again."
    exit 1
  fi
  export JAVA_HOME=/opt/jdk PATH=/opt/jdk/bin:$PATH
  same "$here/install-deps.sh" || sudo bash "$here/install-deps.sh"
  same gawk-android/scripts/install-sdk.sh || bash gawk-android/scripts/install-sdk.sh
  # Into the base's own RUSTUP_HOME and CARGO_HOME, where its rustup is.
  same "$here/install-toolchain.sh" gawk-android/rust/rust-toolchain.toml || {
    bash "$here/install-toolchain.sh" gawk-android/rust
    rm -f /opt/android-tools/bin/cargo-ndk
  }
  printf '%s\n' /opt/jdk/bin /opt/android-tools/bin >> "$GITHUB_PATH"
  {
    echo "JAVA_HOME=$JAVA_HOME"
    echo "CARGO_HOME=/opt/android-cargo"
    echo "GRADLE_USER_HOME=/opt/android-gradle"
  } >> "$GITHUB_ENV"
  echo "The runner's own Android toolchain, with warm Cargo and Gradle homes."
  exit 0
fi

export RUSTUP_HOME=/opt/rustup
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
  # In the container, where the toolchain already is: $HOME is the runner's
  # small RAM-backed work volume.
  echo "CARGO_HOME=/opt/cargo"
} >> "$GITHUB_ENV"

if [ "${SHARED_DOWNLOADS:-true}" != true ]; then
  echo "Shared downloads are off for this job."
  exit 0
fi

if [ "$(stat -f -c %T "$root" 2>/dev/null || true)" != ceph ]; then
  echo "No shared cache at $root: Gradle downloads into this container."
  exit 0
fi

shared=$root/android
mkdir -p "$shared/gradle"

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
