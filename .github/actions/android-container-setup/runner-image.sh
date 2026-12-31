#!/usr/bin/env bash
# ghcr.io/tuhis/gawk-android-ci:runner-<UTC timestamp>, the image of the
# ioio-k8s runners (ioio clusters/baremetal/actions-runners/gawk.yaml): our
# general runner image, ghcr.io/tuhis/actions-runner, and what android.yml's
# `gradle` job needs on top of it. kubelet keeps it on the node's disk, so that
# job starts at once, where unpacking the container image into the pod's fresh
# dind took a median of 95 s, and Gradle starts from a warm home.
#
#   runner-image.sh due              "true" when the base has moved since the last
#   runner-image.sh prepare          fills /opt, as root in the container image,
#                                    after android-container-setup
#   runner-image.sh layers <dir>     packs it into <dir>/*.tar.gz
#   runner-image.sh push <dir>       puts the layers on the base and pushes
#
# WHY NOT A DOCKERFILE. The base is 8.7 GB unpacked and the runners' docker
# stores hold 9. Appending layers in the registry never unpacks it.
#
# EVERY job of this repository on that pool runs on this image. So it only adds
# directories of its own under /opt. No package is installed, no variable set,
# nothing of the base touched; setup.sh points the one job that wants them at:
#
#   /opt/android          the SDK and NDK
#   /opt/jdk              Temurin 21
#   /opt/android-tools    cargo-ndk, and applied.sha256 for setup.sh
#   /opt/android-cargo    CARGO_HOME: the crates the lock file names, and the index
#   /opt/android-gradle   GRADLE_USER_HOME: the distribution, the dependencies,
#                         what Gradle derives from them, and its build cache
#
# Rust, cmake and the C toolchain are the base's. All of it may be stale:
# setup.sh applies a moved pin, cargo and Gradle download what is missing, and
# Gradle reuses an output only for identical inputs.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
base=ghcr.io/tuhis/actions-runner:latest
image=${RUNNER_IMAGE:-ghcr.io/tuhis/gawk-android-ci}
jdk=eclipse-temurin:21-jdk-noble@sha256:94b1944cddd1829ecf6adec6f7b0dd9eb8727320d91309cf053ee9429baf5630
crane_url="https://github.com/google/go-containerregistry/releases/download/v0.22.1/go-containerregistry_Linux_x86_64.tar.gz"
crane_sha256=0ab7a1d6932a213aed964ce97666c3077fe691c8606413674a8b3e0b9ec4cda0

crane() {
  local dir=${RUNNER_TEMP:-/tmp}/crane
  if [ ! -x "$dir/crane" ]; then
    mkdir -p "$dir"
    curl -fsSL --retry 3 -o "$dir/crane.tar.gz" "$crane_url"
    echo "$crane_sha256  $dir/crane.tar.gz" | sha256sum -c --quiet
    tar -xzf "$dir/crane.tar.gz" -C "$dir" crane
  fi
  "$dir/crane" "$@"
}

# The container has no jq. `field <expression on d>` of the JSON on stdin.
field() { python3 -c 'import json, sys; d = json.load(sys.stdin); r = eval(sys.argv[1]); print(r if isinstance(r, str) else json.dumps(r, sort_keys=True, indent=1))' "$1"; }

prepare() {
  local version
  mkdir -p /opt/jdk /opt/android-tools/bin /opt/android-cargo /opt/android-gradle
  crane export "$jdk" - | tar -x -C /opt/jdk --strip-components=3 opt/java/openjdk
  /opt/jdk/bin/java -version

  # Static: this container's glibc is newer than the runner's.
  version=$(sed -n 's/^CARGO_NDK_VERSION=//p' "$here/install-toolchain.sh")
  (
    cd gawk-android/rust
    rustup target add x86_64-unknown-linux-musl
    cargo install cargo-ndk --version "$version" --locked \
      --target x86_64-unknown-linux-musl --root "${RUNNER_TEMP:-/tmp}/cargo-ndk"
  )
  install "${RUNNER_TEMP:-/tmp}/cargo-ndk/bin/cargo-ndk" /opt/android-tools/bin/

  # What setup.sh's `same` compares with the checkout. install-deps.sh is in it
  # because the base has what `gradle` needs from that list.
  sha256sum "$here/install-deps.sh" "$here/install-toolchain.sh" \
    gawk-android/scripts/install-sdk.sh gawk-android/rust/rust-toolchain.toml |
    sed 's# .*/#  #' > /opt/android-tools/applied.sha256
  cat /opt/android-tools/applied.sha256
  # From the workspace: its rust-toolchain.toml is what names the compiler.
  (cd gawk-android/rust && CARGO_HOME=/opt/android-cargo cargo fetch --locked)
}

layers() {
  mkdir -p "$1"
  rm -rf /opt/android-gradle/{daemon,.tmp,notifications,native/jansi} /opt/android-cargo/bin
  # Sorted, undated and owned by the runner image's user (1001): what did not
  # change is the same layer again, and the nodes don't download it twice.
  pack() {
    tar -c -C / --sort=name --mtime=@0 --owner=1001 --group=1001 --numeric-owner "${@:2}" |
      gzip -n -6 > "$1"
  }
  local pids=() pid
  pack "$1/1-sdk.tar.gz" opt/android & pids+=($!)
  pack "$1/2-jdk.tar.gz" opt/jdk opt/android-tools & pids+=($!)
  pack "$1/3-warm.tar.gz" opt/android-cargo opt/android-gradle & pids+=($!)
  # One `wait` each: set -e ignores a failure inside an && list, and an
  # incomplete layer must not reach the pool.
  for pid in "${pids[@]}"; do wait "$pid"; done
  ls -l "$1"
}

push() {
  local ts at pushed
  ts=$(date -u +%Y%m%d%H%M%S)
  # By digest, so that what is checked below is what was built on.
  at=${base%:*}@$(crane digest --platform linux/amd64 "$base")
  crane append --base "$at" --set-base-image-annotations \
    --new_layer "$1/1-sdk.tar.gz" --new_layer "$1/2-jdk.tar.gz" --new_layer "$1/3-warm.tar.gz" \
    --new_tag "$image:runner-candidate"
  # Flux puts the newest runner-<timestamp> on the whole pool. So the tag comes
  # last, and only on an image that is the base, all of it, and three layers.
  pushed=$image:runner-candidate
  same_as_base() { # <expression on the base's config> <on the new image's>
    local a b
    a=$(crane config "$at" | field "$1")
    b=$(crane config "$pushed" | field "$2")
    [ -n "$a" ] && [ "$a" = "$b" ] || {
      echo "::error::$pushed differs from its base in $1" >&2
      return 1
    }
  }
  same_as_base 'd["config"]' 'd["config"]'
  same_as_base 'd["rootfs"]["diff_ids"]' 'd["rootfs"]["diff_ids"][:-3]'
  crane tag "$pushed" "runner-$ts"
  crane tag "$pushed" runner-latest
  echo "Pushed $image:runner-$ts on $at"
}

# "true" unless runner-latest is built on the base as it is now.
due() {
  local on
  on=$(crane manifest "$image:runner-latest" 2>/dev/null |
    field 'd.get("annotations", {}).get("org.opencontainers.image.base.digest", "")' 2>/dev/null || true)
  if [ -n "$on" ] && [ "$on" = "$(crane digest --platform linux/amd64 "$base")" ]; then echo false; else echo true; fi
}

case "${1:-}" in
  due) due ;;
  prepare) prepare ;;
  layers) layers "$2" ;;
  push) push "$2" ;;
  login) crane auth login ghcr.io -u "$2" --password-stdin ;;
  *)
    echo "usage: $0 due | prepare | layers <dir> | login <user> | push <dir>" >&2
    exit 2
    ;;
esac
