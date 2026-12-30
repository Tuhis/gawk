#!/usr/bin/env python3
"""The gawk-rust-core checks (R95, docs/99 D5, D6, D7).

gawk-rust-core holds every Rust crate more than one app uses. It is not a
release-please component, and release-please (17.x, the version
release-please-action v5 bundles) attributes each changed file to exactly
one package path, so a change under gawk-rust-core/ releases nothing by
itself (docs/99 §12, CX0). Three checks keep that from going wrong:

  coupling   A PR with a releasing title that changes what an app ships from
             gawk-rust-core must also touch that app's directory (so the squash
             commit releases it), or carry a `core-no-release:<app>` label
             saying it deliberately doesn't (D5).
  paths      No live file names a path the move retired (D7, C7). docs/,
             ROADMAP.md and changelogs are history and are not scanned.
  toolchain  Every workspace's rust-toolchain.toml pins the same channel as
             gawk-rust-core's (D6, C6).

Standard library only, like tools/coverage: it runs in CI jobs that set up
nothing but Python.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

CORE = "gawk-rust-core"

# The label that lets a PR skip releasing one app on purpose, e.g.
# `core-no-release:gawk-ios` for an engine change that only the desktop
# shells reach in practice.
SKIP_LABEL = "core-no-release:"

# A title release-please releases on. Its 17.x default changelog sections
# (util/filter-commits.js, which this repo doesn't override) make a commit
# releasable when its type is a visible section, or when it is breaking and
# its type is a hidden one; a type in neither list never releases, `!` or
# not. The squash body can release too, and this title check sees neither
# form: a `BREAKING CHANGE:` footer, and conventional-commit lines in the
# footer block, which release-please parses as further commits ("multiple
# changes in a single commit"). Say it in the title.
VISIBLE = ("feat", "fix", "perf", "revert")
HIDDEN = ("chore", "docs", "style", "refactor", "test", "build", "ci")
RELEASING = re.compile(
    rf"^(?:(?:{'|'.join(VISIBLE)})(?:\([^)]*\))?!?|(?:{'|'.join(HIDDEN)})(?:\([^)]*\))?!):"
)


# --- the tree ------------------------------------------------------------------


def tracked_files(root: Path) -> list[str]:
    """Every file git tracks under root, as repo-relative POSIX paths."""
    out = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        check=True,
        capture_output=True,
    ).stdout.decode()
    return [f for f in out.split("\0") if f]


def norm(path: str) -> str:
    """Collapses `a/b/../c` without touching the filesystem."""
    parts: list[str] = []
    for part in PurePosixPath(path).parts:
        if part == "..":
            if parts:
                parts.pop()
        elif part != ".":
            parts.append(part)
    return "/".join(parts)


# --- the dependency graph --------------------------------------------------------


def _dep_tables(manifest: dict, dev: bool) -> list[dict]:
    """The dependency tables of one manifest that reach a shipped binary:
    normal and build dependencies, target-specific ones included. Dev
    dependencies only when asked (they never ship)."""
    kinds = ["dependencies", "build-dependencies"] + (["dev-dependencies"] if dev else [])
    tables = [manifest.get(k, {}) for k in kinds]
    for target in manifest.get("target", {}).values():
        tables += [target.get(k, {}) for k in kinds]
    return tables


@dataclass
class Tree:
    """The repository's Cargo manifests, read once."""

    root: Path
    files: list[str]
    _manifests: dict[str, dict] = field(default_factory=dict)

    def manifest(self, rel_dir: str) -> dict | None:
        rel = norm(f"{rel_dir}/Cargo.toml") if rel_dir else "Cargo.toml"
        if rel not in self._manifests:
            path = self.root / rel
            if not path.is_file():
                return None
            self._manifests[rel] = tomllib.loads(path.read_text())
        return self._manifests[rel]

    def workspace_root(self, crate_dir: str) -> str | None:
        """The nearest ancestor directory (or crate_dir itself) whose manifest
        declares a [workspace] — where `workspace = true` resolves."""
        d = PurePosixPath(crate_dir)
        while True:
            m = self.manifest(str(d) if str(d) != "." else "")
            if m is not None and "workspace" in m:
                return str(d)
            if str(d) in ("", "."):
                return None
            d = d.parent

    def path_deps(self, crate_dir: str, dev: bool = False) -> set[str]:
        """The repo-relative directories crate_dir depends on by path."""
        m = self.manifest(crate_dir) or {}
        ws_dir = self.workspace_root(crate_dir)
        ws = (self.manifest(ws_dir) or {}).get("workspace", {}) if ws_dir else {}
        ws_deps = ws.get("dependencies", {})
        out = set()
        for table in _dep_tables(m, dev):
            for name, spec in table.items():
                if not isinstance(spec, dict):
                    continue
                if spec.get("workspace") is True:
                    inherited = ws_deps.get(spec.get("package", name), {})
                    if isinstance(inherited, dict) and "path" in inherited:
                        out.add(norm(f"{ws_dir}/{inherited['path']}"))
                elif "path" in spec:
                    out.add(norm(f"{crate_dir}/{spec['path']}"))
        return out

    def patches(self, ws_dir: str) -> set[str]:
        """The directories a workspace's [patch.*] tables point at."""
        m = self.manifest(ws_dir) or {}
        out = set()
        for table in m.get("patch", {}).values():
            for spec in table.values():
                if isinstance(spec, dict) and "path" in spec:
                    out.add(norm(f"{ws_dir}/{spec['path']}"))
        return out

    def crate_dirs(self, under: str) -> list[str]:
        prefix = f"{under}/"
        return sorted(
            str(PurePosixPath(f).parent)
            for f in self.files
            if f.startswith(prefix) and f.endswith("/Cargo.toml") or f == f"{under}/Cargo.toml"
        )


def release_components(root: Path) -> list[str]:
    """The package paths release-please-config.json releases."""
    config = json.loads((root / "release-please-config.json").read_text())
    return sorted(config["packages"])


def apps(tree: Tree) -> list[str]:
    """The release components that build gawk-rust-core's crates: any
    package with a manifest depending into gawk-rust-core/ by path. Derived,
    not listed, so an app that starts depending on the core (R96's Android)
    is covered the day it does."""
    found = []
    for comp in release_components(tree.root):
        for crate in tree.crate_dirs(comp):
            if any(d.startswith(f"{CORE}/") for d in tree.path_deps(crate)) or any(
                d.startswith(f"{CORE}/") for d in tree.patches(crate)
            ):
                found.append(comp)
                break
    return found


def reach(tree: Tree, app: str) -> set[str]:
    """The gawk-rust-core directories (crates and vendored patches) an app's
    shipped graph includes: its crates' normal and build dependencies into the
    core, transitively, and the patches its workspaces apply."""
    seen: set[str] = set()
    todo = []
    for crate in tree.crate_dirs(app):
        todo += sorted(tree.path_deps(crate))
        todo += sorted(d for d in tree.patches(crate) if d.startswith(f"{CORE}/"))
    while todo:
        d = todo.pop()
        if not d.startswith(f"{CORE}/") or d in seen:
            continue
        seen.add(d)
        todo += sorted(tree.path_deps(d))
    return seen


# --- coupling (D5) ---------------------------------------------------------------


def shipped_core_change(path: str) -> bool:
    """Whether a changed path under gawk-rust-core/ can change what an app
    ships. Tests, test data and prose can't (D5)."""
    if not path.startswith(f"{CORE}/"):
        return False
    parts = PurePosixPath(path).parts
    if "tests" in parts or "testdata" in parts or path.endswith(".md"):
        return False
    return True


def apps_reached_by(tree: Tree, path: str, reaches: dict[str, set[str]]) -> list[str]:
    """The apps a shipped change to `path` reaches."""
    if path == f"{CORE}/Cargo.toml":
        # [workspace.package] and [workspace.dependencies] are inherited by
        # the core's crates wherever they build: every app that uses one.
        return sorted(a for a, dirs in reaches.items() if dirs)
    return sorted(
        a for a, dirs in reaches.items() if any(path.startswith(f"{d}/") for d in dirs)
    )


@dataclass
class Verdict:
    ok: bool
    lines: list[str]


def coupling(tree: Tree, title: str, labels: list[str], changed: list[str]) -> Verdict:
    core = [p for p in changed if shipped_core_change(p)]
    if not core:
        return Verdict(True, ["No shipped gawk-rust-core change: nothing to couple."])
    if not RELEASING.match(title):
        return Verdict(
            True,
            [f"The title releases nothing ({title!r}), so no app releases either way."],
        )
    reaches = {a: reach(tree, a) for a in apps(tree)}
    needed: dict[str, list[str]] = {}
    for p in core:
        for a in apps_reached_by(tree, p, reaches):
            needed.setdefault(a, []).append(p)
    lines, ok = [], True
    for a in sorted(needed):
        touched = any(p.startswith(f"{a}/") for p in changed)
        skipped = f"{SKIP_LABEL}{a}" in labels
        why = ", ".join(needed[a][:3]) + (" …" if len(needed[a]) > 3 else "")
        if touched:
            lines.append(f"ok    {a}: the PR touches {a}/, so it releases ({why})")
        elif skipped:
            lines.append(f"skip  {a}: labelled {SKIP_LABEL}{a} ({why})")
        else:
            ok = False
            lines.append(
                f"FAIL  {a} ships {why} but the PR touches nothing under {a}/: "
                f"add a commit touching {a}/ (its CHANGELOG-worthy scope), or the "
                f"label {SKIP_LABEL}{a} if it deliberately shouldn't release"
            )
    if not needed:
        lines.append("The changed core paths reach no app's shipped graph.")
    return Verdict(ok, lines)


# --- the path gate (D7, C7) ------------------------------------------------------

# What the move retired. A live file naming one of these points at nothing.
RETIRED = [
    re.compile(r"gawk-broadcast-desktop/crates/(?:wire|engine|capture|encode|audio)\b"),
    re.compile(r"gawk-broadcast-desktop/vendor\b"),
    re.compile(r"gawk-broadcast-desktop/tools/uplinklab\b"),
    re.compile(r"gawk-ios/rust/crates/viewer\b"),
    re.compile(r"gawk-ios/rust/crates/core/src/(?:servers|localrelay|viewer)\.rs\b"),
]


# A path built from quoted segments — `ROOT / "a" / "b"` (pathlib),
# `filepath.Join(root, "a", "b")`, `join("a", "b")` — reads as `a/b` once the
# separators between adjacent string literals are collapsed.
SEGMENTS = re.compile(r"""["']\s*(?:/|,)\s*["']""")


def historical(path: str) -> bool:
    """History records where files were then; it is not rewritten (D7)."""
    name = PurePosixPath(path).name
    return (
        path.startswith("docs/")
        or path == "ROADMAP.md"
        or name == "CHANGELOG.md"
        or path.startswith("tools/rustcore/")  # this gate and its fixtures
    )


def stale_paths(root: Path, files: list[str]) -> list[str]:
    hits = []
    for f in files:
        if historical(f):
            continue
        try:
            text = (root / f).read_text()
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue
        for n, line in enumerate(text.splitlines(), 1):
            joined = SEGMENTS.sub("/", line)
            for pat in RETIRED:
                m = pat.search(line) or pat.search(joined)
                if m:
                    hits.append(f"{f}:{n}: {m.group(0)}")
    return hits


# --- toolchain (D6, C6) ----------------------------------------------------------


def channels(root: Path, files: list[str]) -> dict[str, str]:
    out = {}
    for f in files:
        if PurePosixPath(f).name == "rust-toolchain.toml":
            out[f] = tomllib.loads((root / f).read_text())["toolchain"]["channel"]
    return out


def toolchain_mismatches(root: Path, files: list[str]) -> list[str]:
    pins = channels(root, files)
    want = pins.get(f"{CORE}/rust-toolchain.toml")
    if want is None:
        return [f"{CORE}/rust-toolchain.toml is missing"]
    return [
        f"{f} pins {got}, but {CORE}/rust-toolchain.toml pins {want}"
        for f, got in sorted(pins.items())
        if got != want
    ]


# --- CLI -------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--root", default=".", help="repository root")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("coupling", help="D5: a releasing core change releases each app it reaches")
    c.add_argument("--title", required=True)
    c.add_argument("--labels", default="[]", help="the PR's label names, a JSON array")
    c.add_argument("--changed", required=True, help="a file listing the changed paths")
    sub.add_parser("paths", help="D7: no live file names a retired path")
    sub.add_parser("toolchain", help="D6: every rust-toolchain.toml pins the core's channel")
    sub.add_parser("apps", help="print each app and the core directories it ships")
    args = ap.parse_args(argv)

    root = Path(args.root).resolve()
    files = tracked_files(root)
    if args.cmd == "coupling":
        changed = [l.strip() for l in Path(args.changed).read_text().splitlines() if l.strip()]
        v = coupling(Tree(root, files), args.title, json.loads(args.labels), changed)
        print("\n".join(v.lines))
        return 0 if v.ok else 1
    if args.cmd == "paths":
        hits = stale_paths(root, files)
        for h in hits:
            print(f"::error::{h} — moved to {CORE}/ in R95 (docs/99 D1)")
        print(f"{len(hits)} live reference(s) to a retired path")
        return 1 if hits else 0
    if args.cmd == "toolchain":
        bad = toolchain_mismatches(root, files)
        for b in bad:
            print(f"::error::{b} (docs/99 D6)")
        if not bad:
            for f, ch in sorted(channels(root, files).items()):
                print(f"{ch}  {f}")
        return 1 if bad else 0
    tree = Tree(root, files)
    for a in apps(tree):
        print(f"{a}: {', '.join(sorted(reach(tree, a)))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
