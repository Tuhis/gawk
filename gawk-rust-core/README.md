# gawk-rust-core

[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTuhis%2Fgawk%2Fbadges%2Fgawk-rust-core.json)](../docs/43-coverage-reporting.md)

The Rust crates more than one native app uses: the wire mirror, the
broadcast engine, capture, encode and audio, the native viewer, and the
platform-neutral half of the apps' UniFFI core. The desktop broadcasters
([`gawk-broadcast-desktop`](../gawk-broadcast-desktop/README.md)), the
iOS app ([`gawk-ios`](../gawk-ios/README.md)) and the Android app
([`gawk-android`](../gawk-android/README.md)) are Cargo workspaces of their
own that depend on these crates by path. The design is
[docs/99](../docs/99-android-app.md) §4 (R95).

It ships nothing of its own: no binary, no release, no version (every crate
is `0.0.0`, forever). What ships is each app, built from it.

## Layout

| Path | Role |
|---|---|
| `crates/wire` | The wire-format mirror (see below) |
| `crates/engine` | Session lifecycle, send policy, resume supervisor, transport, rooms, links, settings. No GUI, no platform media APIs; media enters through traits, the network through a `RelaySession` seam |
| `crates/capture` | Windows.Graphics.Capture frame source + window/monitor picker enumeration; on macOS the ScreenCaptureKit stream and the system content picker (`sck`, `sck_picker`), with their frame policy in the portable `sck_policy`; on Linux the screen-share portal (`portal`) and the one-clock mapper (`pwclock`) |
| `crates/encode` | Hardware H.264, trial-gated: the Media Foundation MFT cascade on Windows, VideoToolbox's low-latency session (`vt`) on macOS and iOS, the GStreamer cascade in-process on Linux (`gst`, with its plan in the portable `gst_policy`), MediaCodec on a persistent input surface on Android (`mediacodec`, with its cascade, keys, IDR timer and trial gate in the portable `mediacodec_policy`); the Annex-B and cadence rules are portable |
| `crates/audio` | Opus under R25's contract: WASAPI process/system loopback on Windows; on macOS the portable PCM shim and audio lane fed by ScreenCaptureKit's audio (`pcm`, `lane`); on Linux the system cascade in GStreamer (`gstsrc`) and the app-audio control plane on its own PipeWire connection (`pwctl`, with its graph rules in the portable `pwgraph`) |
| `crates/viewer` | The native viewer: subscribe, reassembly, parity repair, decode (H.264 passthrough, libvpx for VP8/VP9 behind the default `vpx` feature, Opus), timing ([docs/67](../docs/67-ios-app.md) D13–D16); on Android every codec through MediaCodec to a surface and audio through AAudio (`decode/mediacodec`, `output/`, [docs/99](../docs/99-android-app.md) D15, D16) |
| `crates/client` | `gawk-client`: the UniFFI surface every app uses unchanged — the server probe, the notices records, the local relay, the viewer, the rooms' records and links, and the broadcaster's run loop (`BroadcastCore`, over each app's `MediaPipeline`) ([docs/99](../docs/99-android-app.md) D3, D25). Each app's own core crate links it, and UniFFI's library mode generates its bindings beside the app's |
| `vendor/` | The patched `wtransport`, `wtransport-proto` and `quinn-proto` (each one's `GAWK-PATCH.md` says why). `[patch.crates-io]` path dependencies, not members; every consumer workspace names them again, because a `[patch]` applies only inside the workspace that declares it |
| `tools/uplinklab` | The uplink lab's Rust sender ([docs/75](../docs/75-reliable-uplink.md)), a workspace of its own built by `tools/uplinklab/build.sh` |

What stays in an app: the desktop's window and shells; the iOS app's
identity, VideoToolbox pipeline, room watcher, calls, cameras and voice;
the Android app's identity, MediaCodec pipeline and JNI entry. A crate
moves here when a second app uses it.

## Building and testing

```
cargo test --workspace --exclude gawk-viewer --exclude gawk-client   # Linux, Windows
cargo test --workspace                                               # macOS
cargo clippy --workspace --all-targets -- -D warnings
```

The viewer, and so `gawk-client`, link libvpx built from source
(`shiguredo_libvpx`'s `source-build`) behind the default `vpx` feature.
Only macOS has ever built it (the viewer came from the iOS workspace), so
on Linux and Windows they are tested without it, as the Android app builds
them (`cargo test -p gawk-viewer -p gawk-client --no-default-features
--lib`), and with it on macOS (`ios.yml`). Their Android-only code lints
from here for the Android targets (`cargo ndk … clippy`, `android.yml`).

Quirks that will bite you:

- **libopus needs `CMAKE_POLICY_VERSION_MINIMUM=3.5`** in the environment:
  the bundled source's CMakeLists predates CMake 4's floor.
- **A Linux host needs GStreamer's and PipeWire's headers**, as for the
  desktop workspace (its README lists the Ubuntu packages). The Linux
  tests start a private PipeWire, WirePlumber and session bus
  (`crates/audio/tests/pwctl_daemon.rs`) and build pipelines from
  GStreamer's plugins; without them they skip, and CI sets
  `GAWK_REQUIRE_PIPEWIRE=1 GAWK_REQUIRE_GST=1` to turn a skip into a
  failure.
- **The relay integration tests are `#[ignore]`d**: they build and run the
  real `gawk-server` (Go). `cargo test -p gawk-engine --test
  relay_integration -- --ignored --test-threads=1`.
- **The WARP conversion tests self-skip on hosts whose WARP lacks D3D11
  video** (hosted runners do). Run `cargo test -p gawk-capture` on a real
  Windows machine to actually execute them.
- **The engine's `self-update` feature must never reach the iOS or
  Android graph** (docs/67 D4), and libvpx never the Android one (docs/99
  OD14). Every crate here depends on the engine with
  `default-features = false`; only the desktop shells turn it on.

`rust-toolchain.toml` here is the one pinned compiler. Every consumer
workspace's `rust-toolchain.toml` keeps its own components and targets
but must pin the same `channel`; `rust-core.yml` fails on a mismatch
(`tools/rustcore/rustcore.py toolchain`).

## A change here is a change to every app it reaches

release-please attributes a change by path, and this directory is no
release component, so a fix here releases nothing by itself. A PR whose
title releases (`feat`, `fix`, `perf`, `revert`, or a breaking `!`) and
that changes what an app ships from here must also touch that app's
directory, or carry the label
`core-no-release:<app>` saying it deliberately doesn't. The
`core-coupling` workflow checks it, and `tools/rustcore/rustcore.py apps`
prints which crates each app ships. CONTRIBUTING.md has the rule.

## The wire crate is a mirror, not an implementation

`gawk-server/wire/wire.go` is the source of truth; `gawk-app`'s `wire.ts`
is the other mirror. The golden vectors in `crates/wire/tests/golden.rs`
are deliberately **restated as literal hex**, never imported or generated:
a shared fixture could be edited once and stay green everywhere, defeating
the purpose. Every wire change lands in `wire.go` first and must be
hand-mirrored here, byte-identically. The GF(256) parity symbols are
additionally pinned against bytes generated by running the Go
`ComputeParity`: the two implementations must compute identical P/Q.
