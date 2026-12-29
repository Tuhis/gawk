#!/usr/bin/env python3
"""Regenerate the per-component THIRD-PARTY-NOTICES.md files.

Apache-2.0 lets us license our own code freely, but every third-party
dependency we redistribute keeps its own terms, and the permissive ones
(MIT, BSD, ISC, Apache-2.0) all require the copyright notice and the
licence text to travel with the code. That obligation attaches to the
*binaries and images we publish*, so what each file lists is what actually
gets linked into the shipped artifact — not what appears in a manifest:

  * Go        `go list -deps` over the real build (plus the build tags the
              shipped image uses). This is deliberately NOT the go.mod
              require list: gawk-telemetry's go.mod names arrow-go and
              flatbuffers, and its binary imports neither.
  * Rust      `cargo tree -e normal --target x86_64-pc-windows-msvc`. `-e
              normal` drops build- and dev-dependencies (proc macros run at
              compile time and are not in the EXE); the target filter drops
              the Linux/macOS halves of every cfg-gated crate. The C
              libraries a `-sys` crate compiles in (libopus, libvpx) are
              added from NATIVE_LIBRARIES, since Cargo doesn't know them.
              The desktop shells and the iOS app embed their file and show
              it in Settings (R72, docs/74), so it ships inside the binary.
  * npm       the lockfile minus `dev: true` — i.e. what Vite puts in the
              bundle. lightningcss and friends are build tools that never
              reach a browser.

Regenerating needs the network and a populated module/crate/npm cache; it
is a release-time chore, not a CI gate. CI enforces the weaker, cheap
property instead — that every licence stays on the allowlist (see the
`licenses` job in .github/workflows/ci.yml and deny.toml). The two are
complementary: the gate catches a copyleft dependency arriving, this
script keeps the attribution accurate.

    python3 tools/licenses/gen-notices.py            # regenerate everything but android
    python3 tools/licenses/gen-notices.py server app # regenerate some of it
    python3 tools/licenses/gen-notices.py android    # after `./gradlew :app:runtimeLicenses`
    python3 tools/licenses/gen-notices.py --check    # CI gate, see below

`--check` is the cheap half, and the half CI runs: it asserts that every
Go and npm dependency's license is on ALLOWED_LICENSES and exits non-zero
otherwise. It reads declared metadata (the npm lockfile) and the module
cache (Go) — no npm install, no notices rewrite. Rust is covered by
cargo-deny against `deny.toml`, which is the ecosystem's own tool and
also understands the SPDX *expressions* Cargo manifests use.

Licence *texts* are deduplicated after stripping copyright lines, so the
MIT block appears once with every copyright holder listed above it rather
than sixty near-identical copies. The per-package copyright lines are the
part the licences actually require; the boilerplate is identical by
construction.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

LICENSE_FILE_RE = re.compile(
    r"^(LICEN[SC]E|COPYING|COPYRIGHT|NOTICE|UNLICENSE)([-._].*)?$", re.IGNORECASE
)
COPYRIGHT_RE = re.compile(r"^\s*(?:#\s*)?copyright\s", re.IGNORECASE)
# A real attribution names a year or carries a (c)/© mark. Without this, the
# BSD boilerplate's own "copyright notice, this list of conditions..." clause
# gets scraped as though it were a copyright holder.
COPYRIGHT_EVIDENCE_RE = re.compile(r"(\b(19|20)\d{2}\b|\(c\)|©)", re.IGNORECASE)

# The GNU licences are recognised by their title standing on a line of its
# own, as every GNU text opens. A mere mention is not that licence: MPL-2.0
# names the GNU GPL as a "Secondary License", and AWS-LC's LICENSE says it
# does NOT take a bundled library's GPL side. Matched as a substring, both
# were headed "GPL" in the apps' licence screens.
GNU_TITLES = [
    ("AGPL-3.0", "GNU AFFERO GENERAL PUBLIC LICENSE"),
    ("LGPL", "GNU LESSER GENERAL PUBLIC LICENSE"),
    ("GPL", "GNU GENERAL PUBLIC LICENSE"),
]
# Ordered: the first pattern that matches wins, so the narrower tests for the
# copyleft families come before the permissive ones they textually resemble.
CLASSIFIERS = [
    ("MPL-2.0", "Mozilla Public License"),
    ("Apache-2.0", "Apache License"),
    ("Unlicense", "released into the public domain"),
    ("ISC", "Permission to use, copy, modify, and/or distribute"),
    ("MIT", "Permission is hereby granted, free of charge"),
    ("BSD", "Redistribution and use in source and binary forms"),
    ("Zlib", "altered source versions must be plainly marked"),
    ("BSL-1.0", "Boost Software License"),
]
# Families where "this text also contains that text" is a containment, not a
# dual offer: an LGPL file quotes the GPL, and saying "LGPL OR GPL" would
# misrepresent it. For these, the first match is the whole answer.
COPYLEFT = {"AGPL-3.0", "LGPL", "GPL", "MPL-2.0"}


def run(cmd: list[str], cwd: Path, env: dict | None = None) -> str:
    full_env = {**os.environ, **(env or {})}
    proc = subprocess.run(
        cmd, cwd=cwd, env=full_env, capture_output=True, text=True, check=False
    )
    if proc.returncode != 0:
        sys.exit(f"! {' '.join(cmd)} (in {cwd}) failed:\n{proc.stderr[-2000:]}")
    return proc.stdout


def classify(text: str) -> str:
    """Best-effort SPDX label for a licence text.

    A single file can genuinely offer two licences — gio ships one LICENSE
    holding both the Unlicense and MIT texts — so permissive matches are
    joined rather than resolved to the first hit.
    """
    lowered = text.lower()
    lines = {" ".join(line.split()) for line in lowered.splitlines()}
    matches = [spdx for spdx, title in GNU_TITLES if title.lower() in lines]
    matches += [spdx for spdx, needle in CLASSIFIERS if needle.lower() in lowered]
    if not matches:
        return "UNKNOWN"
    for spdx in matches:
        if spdx in COPYLEFT:
            return spdx
    if "BSD" in matches:
        # The clause count is the whole distinction, and it is the one thing a
        # reader checks: 3-clause adds the no-endorsement clause.
        matches[matches.index("BSD")] = (
            "BSD-3-Clause" if "neither the name" in lowered else "BSD-2-Clause"
        )
    return " OR ".join(dict.fromkeys(matches))


def read_license_files(root: Path) -> list[tuple[str, str]]:
    """Every licence-ish file at the root of a package, as (filename, text)."""
    if not root or not root.is_dir():
        return []
    out = []
    for entry in sorted(root.iterdir()):
        if entry.is_file() and LICENSE_FILE_RE.match(entry.name):
            try:
                text = entry.read_text(encoding="utf-8", errors="replace").strip()
            except OSError:
                continue
            if text:
                out.append((entry.name, text))
    # Some crates keep them in a LICENSES/ directory (the REUSE convention).
    licenses_dir = root / "LICENSES"
    if licenses_dir.is_dir():
        for entry in sorted(licenses_dir.iterdir()):
            if entry.is_file():
                text = entry.read_text(encoding="utf-8", errors="replace").strip()
                if text:
                    out.append((f"LICENSES/{entry.name}", text))
    return out


# A copyright line inside a licence *document* belongs to whoever wrote the
# licence, not to the package shipping it. Every GPL/LGPL/AGPL text opens with
# the FSF's copyright over the document itself, which would otherwise be
# scraped and printed as if the FSF authored the dependency.
LICENSE_DOC_HOLDERS = ("free software foundation",)

# Where to look for a real copyright when the licence files yield none —
# the REUSE convention puts it in a header comment on the source instead.
SOURCE_HINTS = (
    "src/lib.rs",
    "src/main.rs",
    "lib.rs",
    "main.rs",
    "doc.go",  # the Go convention for a package-level header comment
    "README.md",
)


def copyright_lines(texts: list[tuple[str, str]]) -> list[str]:
    seen, out = set(), []
    for _, text in texts:
        for line in text.splitlines():
            if COPYRIGHT_RE.match(line):
                clean = " ".join(line.split()).rstrip(".")
                # "Copyright (c) [year] [name]" / "Copyright (C) <year> <name
                # of author>" placeholders in a bundled licence *template* are
                # noise, not an attribution — and neither is the BSD clause
                # that happens to begin with the word "copyright".
                if "[" in clean or "<year>" in clean.lower():
                    continue
                if not COPYRIGHT_EVIDENCE_RE.search(clean):
                    continue
                if any(h in clean.lower() for h in LICENSE_DOC_HOLDERS):
                    continue
                if clean not in seen:
                    seen.add(clean)
                    out.append(clean)
    return out


def copyright_from_sources(root: Path | None) -> list[str]:
    """Fall back to a REUSE-style header when the licence files carry none.

    Slint is the case that forces this: its crates ship licence *texts* in
    LICENSES/ and put `// Copyright © SixtyFPS GmbH` on every source file.
    """
    if not root or not root.is_dir():
        return []
    for hint in SOURCE_HINTS:
        candidate = root / hint
        if not candidate.is_file():
            continue
        try:
            head = candidate.read_text(encoding="utf-8", errors="replace")[:4000]
        except OSError:
            continue
        for line in head.splitlines()[:40]:
            stripped = line.lstrip("/#*<!- \t")
            if COPYRIGHT_RE.match(stripped):
                clean = " ".join(stripped.split()).rstrip(".")
                if "[" in clean or "<year>" in clean.lower():
                    continue
                if any(h in clean.lower() for h in LICENSE_DOC_HOLDERS):
                    continue
                # A bare "Copyright (c) 2019" with no holder helps nobody.
                if COPYRIGHT_EVIDENCE_RE.search(clean) and len(clean.split()) > 2:
                    return [clean]
    return []


def normalize(text: str) -> str:
    """Licence text with the parts that vary per package removed.

    Two MIT licences differ only in their copyright line; collapsing that
    away is what lets the appendix carry one MIT block instead of sixty.
    """
    lines = [ln for ln in text.splitlines() if not COPYRIGHT_RE.match(ln)]
    return " ".join(" ".join(lines).split()).lower()


class Package:
    def __init__(
        self,
        name: str,
        version: str,
        declared: str | None,
        root: Path | None,
        files: list[tuple[str, str]] | None = None,
    ):
        self.name = name
        self.version = version
        self.files = files if files is not None else (read_license_files(root) if root else [])
        self.copyrights = copyright_lines(self.files) or copyright_from_sources(root)
        self.root = root
        # Where a copyleft package's source can be had (MPL-2.0 §3.2(a)): set
        # by the collector for the ecosystems that have a canonical address.
        self.source: str | None = None
        if declared:
            self.spdx = declared
        elif self.files:
            self.spdx = " OR ".join(
                dict.fromkeys(classify(text) for _, text in self.files)
            )
        else:
            self.spdx = "UNKNOWN"

    @property
    def key(self) -> tuple[str, str]:
        return (self.name.lower(), self.version)


# --------------------------------------------------------------------------
# Ecosystems
# --------------------------------------------------------------------------


def collect_go(module: str, tags: str = "", cgo: bool = False) -> list[Package]:
    """`cgo` lists the module as its cgo build sees it. gawk-sampler's
    onnxruntime_go binding is cgo in every file, so with CGO_ENABLED=0 (the
    default wherever no C compiler is found) `go list` reports the package as
    excluded by build constraints and fails. Listing needs no compiler."""
    cwd = REPO / module
    fmt = "{{if .Module}}{{.Module.Path}}\t{{.Module.Version}}\t{{.Module.Dir}}{{end}}"
    cmd = ["go", "list", "-deps"]
    if tags:
        cmd += ["-tags", tags]
    cmd += ["-f", fmt, "./..."]
    env = {"CGO_ENABLED": "1"} if cgo else None
    seen: dict[tuple[str, str], Package] = {}
    for line in run(cmd, cwd, env).splitlines():
        if not line.strip():
            continue
        path, version, directory = (line.split("\t") + ["", ""])[:3]
        if path.startswith("github.com/Tuhis/gawk/"):
            continue  # first-party; covered by the repo LICENSE
        pkg = Package(path, version, None, Path(directory) if directory else None)
        seen.setdefault(pkg.key, pkg)
    return sorted(seen.values(), key=lambda p: p.name.lower())


TOOLS = REPO / "tools" / "licenses"

# Licence texts for packages that declare a licence and ship no text for it.
# The uniffi crates are the case: `license = "MPL-2.0"` in every manifest and
# no LICENSE file in any of them. The text is the one Mozilla publishes,
# fetched once and committed.
LICENSE_TEXT_FALLBACK = {
    "MPL-2.0": TOOLS / "texts" / "MPL-2.0.txt",
}

# Maven artifacts (the Android app's Gradle dependencies) ship no licence
# file to read: their POM names the licence, and the text is this.
MAVEN_LICENSE_TEXTS = {
    **LICENSE_TEXT_FALLBACK,
    "Apache-2.0": TOOLS / "texts" / "Apache-2.0.txt",
    "BSD-3-Clause": TOOLS / "texts" / "BSD-3-Clause.txt",
}

# C libraries that a `-sys` crate compiles into the binary. They are not Cargo
# packages, so nothing above lists them, and a crate's own licence covers its
# bindings, not the library: libopus is Xiph's BSD-3-Clause, libvpx is
# Google's BSD-3-Clause plus its patent grant. Each entry is keyed by the
# crate that builds it and listed whenever that crate is in the graph.
#
#   files    (where, path): "crate" for a file inside the crate's own
#            source (opusic-sys ships the opus tree), "repo" for one
#            committed under tools/licenses/native/ (shiguredo_libvpx clones
#            libvpx at build time, so there is nothing in the crate to read).
#   pin      a key in the crate's [package.metadata] that names the library
#            version it builds; the run fails if it disagrees with `version`,
#            so a bump that moves the library can't leave a stale notice.
#   pin_file (path, regex) for a crate with no such key: a file inside the
#            crate's source whose first match names the version it builds.
#            opusic-sys moves libopus in patch releases, which Renovate lands
#            as lockfile-only bumps, so the label must be checked, not trusted.
NATIVE_LIBRARIES = {
    # opus 0.4 replaced audiopus_sys with opusic-sys (BSD-3-Clause bindings,
    # bundled libopus built by CMake). Keyed by the name `cargo tree` prints.
    "opusic-sys": dict(
        name="libopus",
        version="1.6.1",
        spdx="BSD-3-Clause",
        files=[("crate", "opus/COPYING")],
        pin_file=("opus/package_version", r'PACKAGE_VERSION="([^"]+)"'),
    ),
    "shiguredo_libvpx": dict(
        name="libvpx",
        version="v1.17.0",
        spdx="BSD-3-Clause",
        files=[
            ("repo", "tools/licenses/native/libvpx/LICENSE"),
            ("repo", "tools/licenses/native/libvpx/PATENTS"),
        ],
        pin=("external-dependencies", "libvpx", "version"),
    ),
}


def native_library(crate: dict, root: Path) -> Package:
    spec = NATIVE_LIBRARIES[crate["name"]]
    if "pin" in spec:
        pinned = crate.get("metadata") or {}
        for part in spec["pin"]:
            pinned = (pinned or {}).get(part)
        if pinned != spec["version"]:
            sys.exit(
                f"! {crate['name']} {crate['version']} builds {spec['name']} {pinned}, "
                f"but NATIVE_LIBRARIES says {spec['version']}: refresh its licence "
                "files and the version in tools/licenses/gen-notices.py"
            )
    if "pin_file" in spec:
        rel, pattern = spec["pin_file"]
        found = re.search(pattern, (root / rel).read_text(encoding="utf-8"))
        pinned = found.group(1) if found else None
        if pinned != spec["version"]:
            sys.exit(
                f"! {crate['name']} {crate['version']} builds {spec['name']} {pinned}, "
                f"but NATIVE_LIBRARIES says {spec['version']}: refresh the version "
                "in tools/licenses/gen-notices.py"
            )
    files = []
    for where, rel in spec["files"]:
        path = (root if where == "crate" else REPO) / rel
        files.append((rel, path.read_text(encoding="utf-8").strip()))
    return Package(spec["name"], spec["version"], spec["spdx"], root, files)


def collect_cargo(workspace: str, target: str, package: str | None = None) -> list[Package]:
    cwd = REPO / workspace
    meta = json.loads(run(["cargo", "metadata", "--format-version", "1"], cwd))
    declared, roots, crates = {}, {}, {}
    for pkg in meta["packages"]:
        declared[(pkg["name"].lower(), pkg["version"])] = pkg.get("license")
        roots[(pkg["name"].lower(), pkg["version"])] = Path(pkg["manifest_path"]).parent
        crates[(pkg["name"].lower(), pkg["version"])] = pkg
    workspace_members = {
        m.split()[0].lower() for m in meta["workspace_members"] if " " in m
    } | {
        # Cargo's member ids are opaque URLs on newer versions; fall back to
        # the package list filtered by source == null (i.e. path packages).
        p["name"].lower()
        for p in meta["packages"]
        if p.get("source") is None
    }

    # no-proc-macro: a proc macro runs at compile time and is not linked into
    # the artifact — and its own dependencies resolve for the BUILD host, so
    # walking it made the output depend on where this script ran (a Mac added
    # objc2 to the Windows EXE's list, Linux added dlib). Excluding it is both
    # what "build-dependencies are excluded" meant and host-independent.
    # `package` narrows the graph to what one crate links: the iOS workspace
    # also holds the UniFFI bindgen and a dev publisher, which ship nothing.
    tree = run(
        [
            "cargo", "tree",
            "-e", "normal,no-proc-macro",
            "--target", target,
            "--prefix", "none",
            "--no-dedupe",
        ]
        + (["-p", package] if package else []),
        cwd,
    )
    seen: dict[tuple[str, str], Package] = {}
    for line in tree.splitlines():
        parts = line.strip().split()
        if len(parts) < 2 or not parts[1].startswith("v"):
            continue
        name, version = parts[0], parts[1][1:]
        key = (name.lower(), version)
        if name.lower() in workspace_members and "(proc-macro)" not in line:
            # First-party crates AND the vendored path deps: the vendored ones
            # stay, with their real upstream licences. By path, not by this
            # workspace's own vendor/: every app workspace patches in
            # gawk-rust-core's vendored wtransport and quinn-proto (R95).
            root = roots.get(key)
            if not (root and root.parent.name == "vendor"):
                continue
        if key in seen:
            continue
        pkg = Package(name, version, declared.get(key), roots.get(key))
        if not pkg.files and pkg.spdx in LICENSE_TEXT_FALLBACK:
            text = LICENSE_TEXT_FALLBACK[pkg.spdx].read_text(encoding="utf-8").strip()
            pkg.files = [(LICENSE_TEXT_FALLBACK[pkg.spdx].name, text)]
        if pkg.spdx.startswith("MPL-"):
            pkg.source = f"https://crates.io/crates/{name}/{version}"
        seen[key] = pkg
        if name in NATIVE_LIBRARIES:
            native = native_library(crates[key], roots[key])
            seen.setdefault(native.key, native)
    return sorted(seen.values(), key=lambda p: p.name.lower())


# A Maven POM's licence names, as the Android app's dependencies write them,
# to SPDX (R96, docs/99 D22). A name not here fails the gate: map it only
# after reading what it is.
MAVEN_LICENSE_NAMES = {
    "the apache software license, version 2.0": "Apache-2.0",
    "the apache license, version 2.0": "Apache-2.0",
    "apache license, version 2.0": "Apache-2.0",
    "apache-2.0": "Apache-2.0",
    "bsd-3-clause": "BSD-3-Clause",
    "lgpl-2.1-or-later": "LGPL-2.1-or-later",
    "mit": "MIT",
}

# Maven artifacts whose POM names no licence, mapped to what their own
# source says. Same bar as NPM_LICENSE_OVERRIDES: somebody read it.
MAVEN_LICENSE_OVERRIDES = {
    # rustls-platform-verifier's Kotlin component (docs/99 D13), published
    # from the same repository as the crate, whose Cargo.toml and
    # LICENSE-MIT/LICENSE-APACHE say MIT OR Apache-2.0.
    "org.rustls:rustls-platform-verifier": "MIT OR Apache-2.0",
}


def maven_spdx(entry: dict) -> str:
    """One Maven artifact's licence as an SPDX expression: a POM listing
    several licences offers them as alternatives (JNA: LGPL-2.1-or-later or
    Apache-2.0)."""
    key = f"{entry['group']}:{entry['name']}"
    if key in MAVEN_LICENSE_OVERRIDES:
        return MAVEN_LICENSE_OVERRIDES[key]
    names = [
        MAVEN_LICENSE_NAMES.get(lic["name"].strip().lower(), f"UNKNOWN({lic['name']})")
        for lic in entry["licenses"]
    ]
    return " OR ".join(dict.fromkeys(names)) or "UNKNOWN"


def collect_maven(report: Path) -> list[Package]:
    """The release APK's Maven dependencies, from the Android app's
    `runtimeLicenses` Gradle task (gawk-android/app/build.gradle.kts)."""
    out = []
    for entry in json.loads(report.read_text(encoding="utf-8")):
        spdx = maven_spdx(entry)
        files = []
        for alternative in split_expression(spdx):
            for lic in alternative:
                if lic in MAVEN_LICENSE_TEXTS:
                    path = MAVEN_LICENSE_TEXTS[lic]
                    files = [(path.name, path.read_text(encoding="utf-8").strip())]
                    break
            if files:
                break
        out.append(Package(f"{entry['group']}:{entry['name']}", entry["version"], spdx, None, files))
    return out


def collect_android() -> list[Package]:
    """The Android app (R96, docs/99 D23): the Rust core the APK loads and
    the Gradle runtime dependencies. Run the `runtimeLicenses` task first."""
    report = REPO / "gawk-android" / "app" / "build" / "runtime-licenses.json"
    if not report.exists():
        sys.exit(
            f"! {report.relative_to(REPO)} is missing: run "
            "`./gradlew :app:runtimeLicenses` in gawk-android first"
        )
    cargo = collect_cargo("gawk-android/rust", "aarch64-linux-android", "gawk-android-core")
    return sorted(cargo + collect_maven(report), key=lambda p: p.name.lower())


def npm_runtime_entries(lock: dict) -> dict[str, dict]:
    """The lockfile's third-party runtime packages, keyed by install path.

    Excludes the root (""), build tooling (`dev: true`) and the repo's OWN
    `file:` packages under common-ts/ (docs/55 D3). npm records one of those
    twice — the `node_modules/@gawk/…` symlink (`link: true`, no licence
    field) and its target, a path outside `node_modules/` — and neither is
    third-party code: it is this repository's, under this repository's
    licence, and listing it as a dependency would be both wrong and a
    "declares no license" failure in `--check`.
    """
    return {
        path: entry
        for path, entry in lock["packages"].items()
        if path
        and not entry.get("dev")
        and not entry.get("link")
        and "node_modules/" in path
    }


# Code the app bundle ships that no lockfile knows: built from pinned source
# and committed (R80, docs/81 D19), so it is listed by hand, as
# NATIVE_LIBRARIES does for the Rust shells' C libraries. `files` are
# repository paths; build.sh copies the tarball's own COPYING beside the
# wasm, and CI checks it against a rebuild.
VENDORED_APP = [
    dict(
        name="RNNoise",
        version="0.2",
        spdx="BSD-3-Clause",
        files=["gawk-app/rnnoise/COPYING"],
    ),
    # R90 (docs/94 D15): the decoder the voice playout worklet runs.
    dict(
        name="libopus",
        version="1.5.2",
        spdx="BSD-3-Clause",
        files=["gawk-app/opus/COPYING"],
    ),
]


def vendored_app() -> list[Package]:
    return vendored(VENDORED_APP)


# Fonts the telemetry dashboard bundles (R36, docs/86 TU1): IBM's own latin
# subsets of IBM Plex Sans and Plex Mono, copied UNMODIFIED from the
# @ibm/plex-sans 1.1.0 and @ibm/plex-mono 2.5.0 packages into
# gawk-telemetry/ui/src/assets/fonts/ (vendored because those packages run an
# install-time telemetry hook). SIL OFL 1.1 is a font licence: it expressly
# permits bundling the fonts with software, asks that the licence travel with
# them (OFL.txt, beside the files and reproduced here), and reserves the name
# "Plex" only for MODIFIED versions — which is why these are IBM's subsets,
# not ours. It is not on ALLOWED_LICENSES because that list governs package
# dependencies, which `--check` reads from lockfiles; these are not one.
VENDORED_TELEMETRY_UI = [
    dict(
        name="IBM Plex Sans (latin subset: Regular, Medium, SemiBold)",
        version="1.1.0",
        spdx="OFL-1.1",
        files=["gawk-telemetry/ui/src/assets/fonts/OFL.txt"],
    ),
    dict(
        name="IBM Plex Mono (latin subset: Regular, Medium)",
        version="2.5.0",
        spdx="OFL-1.1",
        files=["gawk-telemetry/ui/src/assets/fonts/OFL.txt"],
    ),
]


def vendored(entries: list[dict]) -> list[Package]:
    return [
        Package(
            v["name"],
            v["version"],
            v["spdx"],
            None,
            [(Path(f).name, (REPO / f).read_text(encoding="utf-8").strip()) for f in v["files"]],
        )
        for v in entries
    ]


def collect_npm(project: str) -> list[Package]:
    cwd = REPO / project
    lock = json.loads((cwd / "package-lock.json").read_text(encoding="utf-8"))
    runtime = npm_runtime_entries(lock)
    # Licence *texts* only exist on disk, so install exactly the runtime tree.
    had_node_modules = (cwd / "node_modules").is_dir()
    run(["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd)
    out = []
    for path, entry in sorted(runtime.items()):
        name = re.sub(r"^.*node_modules/", "", path)
        root = cwd / path
        declared = NPM_LICENSE_OVERRIDES.get(name) or entry.get("license")
        out.append(Package(name, entry.get("version", ""), declared, root))
    if had_node_modules:
        # Put back what was there: a working tree that could `npm run build`
        # before this script ran must still be able to afterwards. On a fresh
        # clone (CI, and Renovate's postUpgradeTasks) there was nothing to
        # restore, and a second full install is a minute of nothing.
        run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd)
    return sorted(out, key=lambda p: p.name.lower())


# --------------------------------------------------------------------------
# Rendering
# --------------------------------------------------------------------------


def render(component: str, blurb: str, sources: str, packages: list[Package]) -> str:
    lines = [
        f"# Third-party notices — `{component}`",
        "",
        blurb,
        "",
        "This file is generated. Do not edit it by hand — run",
        "`python3 tools/licenses/gen-notices.py` and commit the result. See that",
        "script for what counts as a dependency here and why.",
        "",
        f"**Scope:** {sources}",
        "",
    ]

    counts: dict[str, int] = {}
    for pkg in packages:
        counts[pkg.spdx] = counts.get(pkg.spdx, 0) + 1
    lines += [
        f"## Summary — {len(packages)} package"
        + ("s" if len(packages) != 1 else ""),
        "",
        "| License (as declared) | Packages |",
        "|---|---:|",
    ]
    for spdx, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        lines.append(f"| `{spdx}` | {count} |")
    lines.append("")

    if not packages:
        lines += [
            "This component links no third-party code. Its dependencies are the Go",
            "standard library and other modules in this repository, all covered by",
            "the repository [LICENSE](../LICENSE).",
            "",
        ]
        return "\n".join(lines)

    lines += ["## Packages", "", "| Package | Version | License | Copyright |", "|---|---|---|---|"]
    for pkg in packages:
        holders = "<br>".join(pkg.copyrights) if pkg.copyrights else "—"
        version = pkg.version or "—"
        lines.append(f"| `{pkg.name}` | {version} | `{pkg.spdx}` | {holders} |")
    lines.append("")

    # MPL-2.0 §3.2(a): whoever distributes the executable must say where its
    # MPL-covered source can be had. The crates are unmodified, so their
    # published source is that source.
    sourced = [pkg for pkg in packages if pkg.source]
    if sourced:
        lines += [
            "## Source code",
            "",
            "These packages are distributed under the Mozilla Public License 2.0.",
            "Their source code is available at the addresses below, unmodified.",
            "",
            "| Package | Source |",
            "|---|---|",
        ]
        lines += [f"| `{pkg.name}` {pkg.version} | <{pkg.source}> |" for pkg in sourced]
        lines.append("")

    # Group the distinct licence texts. Identical boilerplate collapses; the
    # copyright lines that differ are already in the table above.
    groups: dict[str, dict] = {}
    for pkg in packages:
        for filename, text in pkg.files:
            norm = normalize(text)
            if not norm:
                continue
            group = groups.setdefault(
                norm,
                {"text": text, "spdx": classify(text), "packages": [], "declared": set()},
            )
            if pkg.name not in group["packages"]:
                group["packages"].append(pkg.name)
            group["declared"].add(pkg.spdx)
            # Prefer the shortest verbatim copy as the representative: they are
            # equal modulo copyright lines, and the shortest has least cruft.
            if len(text) < len(group["text"]):
                group["text"] = text

    # A text the classifier can't name (memchr's COPYING pointing at its two
    # licences, libvpx's PATENTS) is headed by what its packages declare when
    # they all declare the same thing, rather than "UNKNOWN".
    for group in groups.values():
        if group["spdx"] == "UNKNOWN" and len(group["declared"]) == 1:
            (only,) = group["declared"]
            if "UNKNOWN" not in only:
                group["spdx"] = only

    lines += [
        "## License texts",
        "",
        "Each distinct license text below appears once. Texts that differ only in",
        "their copyright line are shown once, with every holder listed in the table",
        "above — that line is the part the license requires be retained, and the",
        "boilerplate around it is identical by construction.",
        "",
    ]
    ordered = sorted(
        groups.values(), key=lambda g: (g["spdx"], -len(g["packages"]))
    )
    for index, group in enumerate(ordered, start=1):
        shown = ", ".join(f"`{n}`" for n in sorted(group["packages"])[:12])
        if len(group["packages"]) > 12:
            shown += f" — and {len(group['packages']) - 12} more"
        lines += [
            f"### {index}. {group['spdx']} — {len(group['packages'])} package"
            + ("s" if len(group["packages"]) != 1 else ""),
            "",
            f"Applies to: {shown}",
            "",
            "```",
            group["text"].replace("```", "'''"),
            "```",
            "",
        ]
    return "\n".join(lines)


COMPONENTS = {
    "server": dict(
        path="gawk-server",
        blurb=(
            "The relay ships as a static binary in a distroless image. Everything\n"
            "listed here is compiled into `gawk-server` (and `gawk-echo`)."
        ),
        sources="`go list -deps ./...` in `gawk-server/`.",
        collect=lambda: collect_go("gawk-server"),
    ),
    "app": dict(
        path="gawk-app",
        blurb=(
            "The viewer/broadcaster SPA. Only packages that reach the browser are\n"
            "listed: the build toolchain (Vite, TypeScript, oxlint, lightningcss)\n"
            "runs on the build machine and ships nothing into the bundle. RNNoise\n"
            "and libopus's decoder are compiled from source to WebAssembly in\n"
            "`gawk-app/rnnoise/` and `gawk-app/opus/` and served beside the bundle\n"
            "for room voice."
        ),
        sources="`package-lock.json` entries without `dev: true`, plus `gawk-app/rnnoise/` and `gawk-app/opus/`.",
        collect=lambda: sorted(collect_npm("gawk-app") + vendored_app(), key=lambda p: p.name.lower()),
    ),
    "telemetry": dict(
        path="gawk-telemetry",
        blurb=(
            "The optional diagnostics service, listed as the *deployed* image builds\n"
            "it: `-tags duckdb`. A default (tag-free) build links only the OIDC\n"
            "verifier's dependencies (go-oidc, go-jose, x/oauth2). The bundled\n"
            "dashboard UI is covered by\n"
            "`ui/THIRD-PARTY-NOTICES.md`."
        ),
        sources="`go list -deps -tags duckdb ./...` in `gawk-telemetry/`.",
        collect=lambda: collect_go("gawk-telemetry", tags="duckdb"),
    ),
    "telemetry-ui": dict(
        path="gawk-telemetry/ui",
        blurb=(
            "The telemetry dashboard SPA, embedded into the `gawk-telemetry` binary.\n"
            "Build-time-only packages are excluded, as for `gawk-app`. The IBM Plex\n"
            "fonts are bundled from `ui/src/assets/fonts/`, unmodified."
        ),
        sources="`package-lock.json` entries without `dev: true`, plus `ui/src/assets/fonts/`.",
        collect=lambda: sorted(
            collect_npm("gawk-telemetry/ui") + vendored(VENDORED_TELEMETRY_UI), key=lambda p: p.name.lower()
        ),
    ),
    "admin": dict(
        path="gawk-admin",
        blurb=(
            "The moderation portal service (`gawk-admin`). Its dependency set is\n"
            "wider than the relay's and deliberately so — an OIDC/JWT verifier, a\n"
            "Postgres driver, a Kubernetes client and a migration runner all live\n"
            "in the admin plane specifically so they never enter the data plane\n"
            "(docs/42 D1). The single binary also carries the `migrate`\n"
            "subcommand, so nothing here is conditional on a build tag. The\n"
            "embedded portal UI is covered by `ui/THIRD-PARTY-NOTICES.md`."
        ),
        sources="`go list -deps ./...` in `gawk-admin/`.",
        collect=lambda: collect_go("gawk-admin"),
    ),
    "admin-ui": dict(
        path="gawk-admin/ui",
        blurb=(
            "The moderation portal SPA, embedded into the `gawk-admin` binary.\n"
            "Build-time-only packages are excluded, as for `gawk-app`. The OIDC\n"
            "public-client flow is hand-rolled against WebCrypto (docs/42 §4.8),\n"
            "so no OIDC library appears here."
        ),
        sources="`package-lock.json` entries without `dev: true`.",
        collect=lambda: collect_npm("gawk-admin/ui"),
    ),
    # R40 (docs/71 OD6): the content-screening sampler. Its image carries two
    # native components that are not Go dependencies and are not listed here:
    # ffmpeg, run as a separate executable and never linked (D4), and ONNX
    # Runtime's shared library. Each ships its own terms under /licenses in
    # the image.
    "sampler": dict(
        path="gawk-sampler",
        blurb=(
            "The content-screening sampler (`gawk-sampler`), listed as its cgo\n"
            "build links it. Its image also carries two native components that\n"
            "are not Go dependencies and so are not listed here, each with its\n"
            "own terms under `/licenses` in the image: a minimal **ffmpeg**\n"
            "(LGPL-2.1-or-later), which the sampler runs as a separate\n"
            "executable and never links, shipped with its licence text and the\n"
            "exact source and configure line it was built from; and **ONNX\n"
            "Runtime**'s shared library (MIT), with Microsoft's\n"
            "ThirdPartyNotices. The detector model is not in the image at all:\n"
            "it is fetched at deploy time (docs/71 D5, §8.1)."
        ),
        sources="`go list -deps ./...` in `gawk-sampler/` (CGO_ENABLED=1).",
        collect=lambda: collect_go("gawk-sampler", cgo=True),
    ),
    # R79 (docs/80 D1, D6): the Mumble voice bridge. CGO_ENABLED=0 and no
    # libopus: Opus passes through it untouched, so its image is the Go binary
    # and nothing native.
    "mumble-bridge": dict(
        path="gawk-mumble-bridge",
        blurb=(
            "The Mumble voice bridge (`gawk-mumble-bridge`). It links no codec:\n"
            "voice passes through it as Opus packets, so this list is the whole\n"
            "of what its image carries besides the Go runtime."
        ),
        sources="`go list -deps ./...` in `gawk-mumble-bridge/`.",
        collect=lambda: collect_go("gawk-mumble-bridge"),
    ),
    # R33 (docs/83 D1, §6): the WHIP gateway. CGO_ENABLED=0: pion does ICE,
    # DTLS and SRTP in Go, and the gateway never decodes, so its image is the
    # Go binary and nothing native. The list also covers gawk-whipsim (the dev
    # stack's sender), whose image adds Alpine's FFmpeg package, attributed by
    # Alpine and never shipped in a release.
    "whip-gateway": dict(
        path="gawk-whip-gateway",
        blurb=(
            "The WHIP gateway (`gawk-whip-gateway`). It links no codec: H.264 and\n"
            "Opus pass through it as RTP payloads, re-chunked for the relay, so\n"
            "this list is the whole of what its image carries besides the Go\n"
            "runtime."
        ),
        sources="`go list -deps ./...` in `gawk-whip-gateway/`.",
        collect=lambda: collect_go("gawk-whip-gateway"),
    ),
    # R88 (docs/92 D1): the real-address sidecar in murmur's pod. The
    # standard library and golang.org/x/sys only, CGO_ENABLED=0.
    "mmproxy": dict(
        path="gawk-mmproxy",
        blurb=(
            "The real-address sidecar for murmur (`gawk-mmproxy`). It depends on\n"
            "the Go standard library and `golang.org/x/sys` only, so this list is\n"
            "the whole of what its image carries besides the Go runtime."
        ),
        sources="`go list -deps ./...` in `gawk-mmproxy/`.",
        collect=lambda: collect_go("gawk-mmproxy"),
    ),
    "windows": dict(
        path="gawk-broadcast-desktop",
        blurb=(
            "The native Windows broadcaster, a single static `gawk-broadcast.exe`.\n"
            "\n"
            "Two entries deserve a second look. **Slint** and its `i-slint-*` crates\n"
            "are tri-licensed; gawk uses them under the **Slint Royalty-free License\n"
            "version 2.0**, whose attribution condition is met by the \"Made with\n"
            "Slint\" badge on the project README and release pages. **libopus** is\n"
            "compiled in statically through `opusic-sys`; its own BSD-3-Clause\n"
            "license covers the Rust bindings, and Xiph's BSD-3-Clause license,\n"
            "listed as `libopus`, covers the C library itself.\n"
            "\n"
            "The MSVC C runtime the binary links against is Microsoft's and is\n"
            "governed by the Visual Studio license terms, not by anything here."
        ),
        sources=(
            "`cargo tree -e normal --target x86_64-pc-windows-msvc` — build- and "
            "dev-dependencies (proc macros, test harnesses) are excluded because "
            "they are not part of the shipped executable."
        ),
        collect=lambda: collect_cargo(
            "gawk-broadcast-desktop", "x86_64-pc-windows-msvc"
        ),
    ),
    # R52 (docs/54 D14): the macOS bundle ships from the same workspace, so
    # its notices sit beside the Windows EXE's under their own name.
    "macos": dict(
        path="gawk-broadcast-desktop",
        file="THIRD-PARTY-NOTICES-macos.md",
        title="gawk-broadcast-macos",
        blurb=(
            "The native macOS broadcaster, `gawk-broadcast-macos.app`.\n"
            "\n"
            "As for the Windows EXE: **Slint** and its `i-slint-*` crates are used\n"
            "under the **Slint Royalty-free License version 2.0**, whose attribution\n"
            "condition is met by the \"Made with Slint\" badge on the project README\n"
            "and release pages, and **libopus** is compiled in statically through\n"
            "`opusic-sys` (BSD-3-Clause for the bindings, Xiph's BSD-3-Clause for\n"
            "the C library, listed as `libopus`). The Apple frameworks it links — ScreenCaptureKit,\n"
            "VideoToolbox, CoreMedia and the rest — are part of macOS and are\n"
            "governed by Apple's terms, not by anything here."
        ),
        sources=(
            "`cargo tree -e normal --target aarch64-apple-darwin` — build- and "
            "dev-dependencies (proc macros, test harnesses) are excluded because "
            "they are not part of the shipped bundle."
        ),
        collect=lambda: collect_cargo(
            "gawk-broadcast-desktop", "aarch64-apple-darwin"
        ),
    ),
    # R56 (docs/58 D11/D12): the Linux tarball ships from the same workspace,
    # so its notices sit beside the other two under their own name.
    "linux": dict(
        path="gawk-broadcast-desktop",
        file="THIRD-PARTY-NOTICES-linux.md",
        title="gawk-broadcast-linux",
        blurb=(
            "The native Linux broadcaster, `gawk-broadcast-linux`.\n"
            "\n"
            "As for the Windows and macOS builds: **Slint** and its `i-slint-*`\n"
            "crates are used under the **Slint Royalty-free License version 2.0**,\n"
            "whose attribution condition is met by the \"Made with Slint\" badge on\n"
            "the project README and release pages, and **libopus** is compiled in\n"
            "statically through `opusic-sys` (BSD-3-Clause for the bindings, Xiph's\n"
            "BSD-3-Clause for the C library, listed as `libopus`).\n"
            "\n"
            "The binary **dynamically links** libraries it does not ship, which the\n"
            "user's distribution provides: **GStreamer** and its plugins (LGPL-2.1 or\n"
            "later), **PipeWire** (`libpipewire-0.3`, MIT) and the C runtime. The\n"
            "crates listed below are only the Rust bindings to them; the libraries\n"
            "themselves are governed by their own terms, not by anything here."
        ),
        sources=(
            "`cargo tree -e normal --target x86_64-unknown-linux-gnu` — build- and "
            "dev-dependencies (proc macros, bindgen, test harnesses) are excluded "
            "because they are not part of the shipped executable."
        ),
        collect=lambda: collect_cargo(
            "gawk-broadcast-desktop", "x86_64-unknown-linux-gnu"
        ),
    ),
    # The iOS app (R65, docs/67): the Rust core is the only third-party code
    # in it. The SwiftUI app and its Live Activity use Apple's frameworks and
    # no Swift packages. Shown in the app under Settings (R72, docs/74).
    "ios": dict(
        path="gawk-ios",
        title="gawk-ios",
        blurb=(
            "The gawk iOS app. Everything listed here is in its Rust core\n"
            "(`gawk-core`), the one static library the app links; the app and its\n"
            "Live Activity add no third-party code of their own.\n"
            "\n"
            "**libopus** is compiled in statically through `opusic-sys`\n"
            "(BSD-3-Clause for the bindings, Xiph's BSD-3-Clause for the C library,\n"
            "listed as `libopus`), and **libvpx** through `shiguredo_libvpx`, which builds it\n"
            "from upstream source (Apache-2.0 for the bindings, the WebM Project's\n"
            "BSD-3-Clause and patent grant for the library, listed as `libvpx`).\n"
            "The **uniffi** crates are under the Mozilla Public License 2.0; where\n"
            "to get their source is under *Source code* below. The Apple\n"
            "frameworks the app links (ScreenCaptureKit, VideoToolbox, SwiftUI and\n"
            "the rest) are part of iOS and are governed by Apple's terms, not by\n"
            "anything here."
        ),
        sources=(
            "`cargo tree -e normal --target aarch64-apple-ios -p gawk-core` — "
            "build- and dev-dependencies (proc macros, the UniFFI bindgen, test "
            "harnesses) are excluded because they are not part of the shipped app."
        ),
        collect=lambda: collect_cargo("gawk-ios/rust", "aarch64-apple-ios", "gawk-core"),
    ),
    # The Android app (R96, docs/99 D23): its Rust core and its Gradle
    # dependencies. Shown in the app under Settings → Open-source licences.
    # Regenerated only when named (`gen-notices.py android`): it needs the
    # Gradle report, so android.yml's gradle job checks its freshness, not
    # ci.yml's licenses-fresh.
    "android": dict(
        explicit=True,
        path="gawk-android",
        title="gawk-android",
        blurb=(
            "The gawk Android app. Its Rust core (`gawk-android-core`, the one\n"
            "native library the app loads) and the Android libraries the app is\n"
            "built with (Jetpack Compose and the rest of AndroidX, Kotlin, JNA)\n"
            "are listed here.\n"
            "\n"
            "**libopus** is compiled in statically through `opusic-sys`\n"
            "(BSD-3-Clause for the bindings, Xiph's BSD-3-Clause for the C library,\n"
            "listed as `libopus`). There is no libvpx on Android: video is decoded\n"
            "by the device's own decoders. The **uniffi** crates are under the\n"
            "Mozilla Public License 2.0; where to get their source is under *Source\n"
            "code* below. **JNA** is offered under LGPL-2.1-or-later or Apache-2.0,\n"
            "and gawk uses it under Apache-2.0. The Android framework and the\n"
            "device's codecs are part of Android and are governed by their own\n"
            "terms, not by anything here."
        ),
        sources=(
            "`cargo tree -e normal --target aarch64-linux-android -p gawk-android-core` "
            "for the Rust core, and the release build's Gradle runtime classpath "
            "(`./gradlew :app:runtimeLicenses`, licences as each POM declares them) "
            "— build- and dev-dependencies and test libraries are excluded because "
            "they are not part of the shipped app."
        ),
        collect=collect_android,
    ),
}


# Everything gawk is willing to redistribute: permissive, notice-only terms
# that impose no obligation on a downstream user beyond keeping the notice.
# Adding to this list is a licensing decision, not a build fix — if a
# dependency lands here that is not on it, either drop the dependency or
# decide, deliberately, that gawk now carries that obligation. The Rust
# equivalent lives in deny.toml; keep the two in step.
ALLOWED_LICENSES = {
    "0BSD",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BlueOak-1.0.0",
    "CC0-1.0",
    "ISC",
    "MIT",
    "MIT-0",
    # The PSF license, as `argparse` (a js-yaml dependency) declares it. It is
    # permissive — "nonexclusive, royalty-free, world-wide license to
    # reproduce, analyze, test, perform and/or display publicly, prepare
    # derivative works, distribute" — with a notice-retention requirement this
    # file satisfies. Not copyleft. Added 2026-09-17 with R48's Redoc page.
    "Python-2.0",
    "Unlicense",
    "Zlib",
}

# Packages whose npm metadata is wrong or missing, mapped to the license their
# own shipped LICENSE file states.
#
# This exists because `check()` cannot read license TEXT: it runs in CI with no
# node_modules, so the lockfile's `license` field is all it has, and a package
# that simply forgot the field is indistinguishable from one with no license at
# all. The renderer has no such gap — Package classifies from the text when
# nothing is declared — but collect_npm applies this table too, so the two
# halves agree by construction: an overridden package renders in the "as
# declared" column as what its LICENSE says, rather than as whatever the
# classifier made of the text. Without that, the gate and the notices file
# could disagree about the same package.
#
# **Every entry is a license somebody opened the file and read**, and the
# comment says what it said. That is the whole bar: this table must never
# become a way to wave a dependency through. Anything not listed here still
# fails the gate, which is the behaviour that catches a real copyleft arrival.
# Prefer fixing it upstream.
#
# Empty since Redoc 3 (2026-11-01, docs/49 OA6): the three entries R48 needed
# — `decko`, `stickyfill` and `url-template`, all Redoc 2 dependencies — left
# the tree with it. The mechanism stays for the next package that needs it.
NPM_LICENSE_OVERRIDES: dict[str, str] = {}


def split_expression(expression: str) -> list[list[str]]:
    """SPDX expression -> alternatives, each a list of required licenses.

    Deliberately small: it handles the `A OR B` and `A AND B` shapes that
    appear in practice, including the non-standard `MIT/Apache-2.0` spelling
    Cargo manifests still carry. Anything more exotic is left as one opaque
    token, which fails the allowlist and gets a human's attention — the safe
    direction.
    """
    cleaned = expression.replace("(", " ").replace(")", " ").replace("/", " OR ")
    return [
        [term.strip() for term in alternative.split(" AND ") if term.strip()]
        for alternative in re.split(r"\s+OR\s+", cleaned)
        if alternative.strip()
    ]


def expression_allowed(expression: str) -> bool:
    return any(
        all(term in ALLOWED_LICENSES for term in alternative)
        for alternative in split_expression(expression)
    )


def check_maven(failures: list[str], required: bool) -> int:
    """The Android app's Maven dependencies, from the Gradle report
    (`./gradlew :app:runtimeLicenses`). Returns how many were checked."""
    report = REPO / "gawk-android" / "app" / "build" / "runtime-licenses.json"
    if not report.exists():
        if required:
            failures.append(
                "gawk-android: no Gradle report; run ./gradlew :app:runtimeLicenses first"
            )
        return 0
    checked = 0
    for entry in json.loads(report.read_text(encoding="utf-8")):
        checked += 1
        spdx = maven_spdx(entry)
        if not expression_allowed(spdx):
            failures.append(f"gawk-android: {entry['group']}:{entry['name']} is {spdx}")
    return checked


def report_failures(failures: list[str], checked: int, what: str) -> int:
    if failures:
        print(f"{len(failures)} dependency license(s) not on the allowlist:\n")
        for failure in failures:
            print(f"  - {failure}")
        print(
            "\nAllowed: " + ", ".join(sorted(ALLOWED_LICENSES))
            + "\nSee tools/licenses/gen-notices.py — adding to that list is a"
            " licensing decision."
        )
        return 1
    print(f"OK — {checked} {what} dependencies, all on the allowlist.")
    return 0


def check_android() -> int:
    """Only the Android app's Maven dependencies (android.yml's gradle job,
    which has the Gradle report and no Go or npm toolchain)."""
    failures: list[str] = []
    return report_failures(failures, check_maven(failures, required=True), "Maven")


def check() -> int:
    """Assert every Go and npm dependency is on the allowlist."""
    failures: list[str] = []
    checked = 0

    for module, tags, cgo in (
        ("gawk-server", "", False),
        ("gawk-telemetry", "duckdb", False),
        ("gawk-admin", "", False),
        ("gawk-sampler", "", True),
        ("gawk-mumble-bridge", "", False),
        ("gawk-whip-gateway", "", False),
        ("gawk-mmproxy", "", False),
    ):
        for pkg in collect_go(module, tags, cgo):
            checked += 1
            if not expression_allowed(pkg.spdx):
                failures.append(f"{module}: {pkg.name}@{pkg.version} is {pkg.spdx}")

    for project in ("gawk-app", "gawk-telemetry/ui", "gawk-admin/ui"):
        lock = json.loads(
            (REPO / project / "package-lock.json").read_text(encoding="utf-8")
        )
        # Build tooling is not redistributed, and first-party links are ours.
        for path, entry in npm_runtime_entries(lock).items():
            checked += 1
            name = re.sub(r"^.*node_modules/", "", path)
            declared = NPM_LICENSE_OVERRIDES.get(name) or entry.get("license")
            if not declared:
                failures.append(f"{project}: {name} declares no license")
            elif not expression_allowed(declared):
                failures.append(f"{project}: {name} is {declared}")

    # The Android app's Maven dependencies too, when a Gradle report is
    # there (android.yml checks them on their own with `--check android`).
    checked += check_maven(failures, required=False)
    return report_failures(failures, checked, "Go, npm and Maven")


def main() -> None:
    if "--check" in sys.argv[1:]:
        rest = [a for a in sys.argv[1:] if a != "--check"]
        if rest == ["android"]:
            sys.exit(check_android())
        if rest:
            sys.exit("--check takes no component, or only: android")
        sys.exit(check())
    wanted = sys.argv[1:] or [n for n, spec in COMPONENTS.items() if not spec.get("explicit")]
    unknown = [name for name in wanted if name not in COMPONENTS]
    if unknown:
        sys.exit(f"unknown component(s): {', '.join(unknown)}\nknown: {', '.join(COMPONENTS)}")
    for name in wanted:
        spec = COMPONENTS[name]
        print(f"==> {name}", flush=True)
        packages = spec["collect"]()
        out = REPO / spec["path"] / spec.get("file", "THIRD-PARTY-NOTICES.md")
        out.write_text(
            render(
                spec.get("title", Path(spec["path"]).name),
                spec["blurb"],
                spec["sources"],
                packages,
            )
            + "\n",
            encoding="utf-8",
        )
        print(f"    {len(packages)} packages -> {out.relative_to(REPO)}")


if __name__ == "__main__":
    main()
