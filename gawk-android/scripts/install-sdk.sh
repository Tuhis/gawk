#!/usr/bin/env bash
# Installs the Android SDK pieces gawk-android builds with (docs/99 D22):
# the command-line tools, the platform, build-tools and the NDK, and with
# `--emulator` the emulator and the API 34 x86_64 image the instrumented
# tests run on. Used by android.yml's container jobs and by anyone building
# without Android Studio; every version is pinned here and nowhere else
# (app/build.gradle.kts reads the NDK version from ANDROID_NDK_VERSION).
#
#   install-sdk.sh [--emulator]        installs into $ANDROID_HOME
set -euo pipefail

: "${ANDROID_HOME:?set ANDROID_HOME}"
CMDLINE_TOOLS_BUILD=14742923
CMDLINE_TOOLS_SHA256=04453066b540409d975c676d781da1477479dde3761310f1a7eb92a1dfb15af7
PLATFORM="platforms;android-37.2"
BUILD_TOOLS="build-tools;37.0.0"
NDK="ndk;29.0.14206865"
SYSTEM_IMAGE="system-images;android-34;google_apis;x86_64"

if [[ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]]; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/tools.zip" \
    "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_BUILD}_latest.zip"
  echo "$CMDLINE_TOOLS_SHA256  $tmp/tools.zip" | sha256sum -c -
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  unzip -q "$tmp/tools.zip" -d "$tmp"
  mv "$tmp/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$tmp"
fi

sdk="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
# `yes` dies of SIGPIPE once sdkmanager stops reading, which pipefail
# would report as a failure.
{ yes || true; } | "$sdk" --licenses >/dev/null
packages=(platform-tools "$PLATFORM" "$BUILD_TOOLS" "$NDK")
if [[ "${1:-}" == "--emulator" ]]; then
  packages+=(emulator "$SYSTEM_IMAGE")
fi
"$sdk" --install "${packages[@]}" >/dev/null
echo "ANDROID_NDK_HOME=$ANDROID_HOME/${NDK/;//}"
