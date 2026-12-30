# gawk-android

The Android app (Android 14+): broadcast your phone's screen and the sound
its apps make, and watch gawk streams and rooms natively, with Picture in
Picture and sound in the background. Jetpack Compose over the Rust core the
other native apps share ([`gawk-rust-core`](../gawk-rust-core/README.md)).
The design is [docs/99](../docs/99-android-app.md) §5 (R96).

Distributed as APKs on the
[releases page](https://github.com/Tuhis/gawk/releases) (`gawk-android/v*`),
installed by sideloading. There is no Play Store build yet.

## Layout

| Path | Role |
|---|---|
| `rust/` | A Cargo workspace: `crates/core` is `libgawk_android_core.so`, the one native library the app loads (the broadcaster's MediaCodec pipeline, the JNI entry, the identity), over `gawk-rust-core`'s crates by path; `crates/uniffi-bindgen` generates the Kotlin bindings |
| `app/` | The Gradle module. `build.gradle.kts` builds the Rust core per ABI with cargo-ndk and generates the UniFFI bindings from it before the APK is assembled |
| `scripts/install-sdk.sh` | The SDK, NDK and (with `--emulator`) emulator pieces, pinned |
| `scripts/check-theme.sh` | `Theme.kt`'s colours against gawk-app's and the desktop's tokens |
| `scripts/decode-fixtures.sh` | The viewer's recorded H.264, VP8 and VP9 through MediaCodec on a device or emulator |
| `scripts/emulator-e2e.sh` | A broadcast to a local relay, a relay restart, the native player, End broadcast |

## Still screens

A screen that doesn't change sends no frames. The player reconnects for
missing keyframes only while frames keep coming (`KEYFRAME_STALL_MIN_DELTAS`
in `gawk-rust-core`'s `viewer/src/pipeline.rs`), so a still stream stays
connected.

## Building

You need a JDK 21, the SDK pieces `scripts/install-sdk.sh` installs (point
`ANDROID_HOME` at them), the Rust toolchain `rust/rust-toolchain.toml` pins
with its two Android targets, `cargo-ndk` and CMake (for libopus).

```sh
./gradlew assembleDebug                      # both ABIs: arm64-v8a, x86_64
./gradlew -Pgawk.abis=x86_64 assembleDebug   # the emulator's only
./gradlew testDebugUnitTest lintDebug
(cd rust && cargo test --workspace)          # the host-testable Rust
```

A release build is signed only when `GAWK_ANDROID_KEYSTORE` (and its
passwords) point at the release key, which CI holds; otherwise it is
unsigned.

## Trying it on an emulator

Debug builds have a synthetic source (Broadcast → Development → Test
source) and launch extras the tests use, so a broadcast to a relay on this
machine (`gawk-server -dev-cert -dev-cert-hosts 10.0.2.2,localhost -addr :4933`)
is one command:

```sh
adb shell am start -n fi.ioio.gawk/.MainActivity \
  --es devRelay https://10.0.2.2:4933 --ez devTestSource true --ez devGoLive true
```

`scripts/emulator-e2e.sh` does that and more, and is what CI runs. Add
`--ez devAgreed true` to skip the community rules' agreement, which comes
up before the first watch or broadcast (R100, docs/103 D20).

## Things that will bite you

The consolidated list is [docs/gotchas.md](../docs/gotchas.md) ("Android
app (R96)"). The two that cost most: never call a codec from an NDK
MediaCodec callback (it deadlocks; `AsyncCodec`'s worker makes the calls),
and libvpx and the engine's `self-update` must stay out of the Android
graph (`default-features = false` on the shared crates; CI checks).
