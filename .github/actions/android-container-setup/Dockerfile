# ghcr.io/tuhis/gawk-android-ci: the toolchain android.yml's container jobs
# (`rust`, `gradle`, `release`) build with: ubuntu:26.04 with
# install-deps.sh's packages, the SDK and NDK gawk-android/scripts/install-sdk.sh
# pins, the Rust toolchain gawk-android/rust/rust-toolchain.toml pins, and
# cargo-ndk. No version is named here. The image records the sha256 of each of
# those files, and action.yml, which every job runs, re-runs whichever differs
# from the checkout, so a stale image costs time and never changes a result.
#
# Built from the repository root by .github/workflows/android-ci-image.yml.
#
# No glibc floor hangs on the base (what ships is built by the NDK), so unlike
# gawk-desktop-ci's it may follow Ubuntu.
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

LABEL org.opencontainers.image.source="https://github.com/Tuhis/gawk"
LABEL org.opencontainers.image.description="gawk-android CI: ubuntu:26.04 + the Android SDK and NDK + the pinned Rust toolchain + cargo-ndk"

# One chain, not parallel stages: a COPY --from holds the SDK twice while it
# builds, which overflowed the runners' 9Gi RAM-backed docker store. Least
# often changed first.
COPY .github/actions/android-container-setup/install-deps.sh /etc/gawk-android-ci/
RUN bash /etc/gawk-android-ci/install-deps.sh && rm -rf /var/lib/apt/lists/*

# Under /opt, not $HOME: a container job's HOME is the runner's /github/home,
# a mount over whatever the image had there.
ENV ANDROID_HOME=/opt/android RUSTUP_HOME=/opt/rustup
ENV PATH=/opt/cargo/bin:$PATH

COPY gawk-android/scripts/install-sdk.sh /etc/gawk-android-ci/
# Without the NDK's editor and debugger tools and its riscv64 half, 870 MB no
# job here uses: every job unpacks this image into a 9Gi RAM-backed docker
# store it then works in, and with them `release` ended with 0.7 GB free.
RUN bash /etc/gawk-android-ci/install-sdk.sh \
    && ndk=$(echo /opt/android/ndk/*/toolchains/llvm/prebuilt/linux-x86_64) \
    && cd "$ndk" \
    && rm -rf bin/clangd bin/clang-check bin/clang-tidy bin/llvm-bolt bin/lldb* \
         lib/libclang-cpp.so* lib/liblldb* \
         sysroot/usr/lib/riscv64-linux-android \
         lib/clang/*/lib/linux/riscv64 lib/clang/*/lib/linux/*-riscv64-android* \
         /tmp/* "$HOME/.android"

COPY .github/actions/android-container-setup/install-toolchain.sh \
     gawk-android/rust/rust-toolchain.toml /etc/gawk-android-ci/
# CARGO_HOME for the install only; setup.sh picks the jobs' own.
RUN CARGO_HOME=/opt/cargo bash /etc/gawk-android-ci/install-toolchain.sh /etc/gawk-android-ci \
    && rm -rf /opt/cargo/registry /opt/rustup/downloads /opt/rustup/tmp /tmp/*

# What setup.sh's `same` compares with the checkout.
RUN cd /etc/gawk-android-ci \
    && sha256sum install-deps.sh install-toolchain.sh install-sdk.sh rust-toolchain.toml > applied.sha256
