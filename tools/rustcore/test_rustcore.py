"""Tests for rustcore.py (R95, docs/99 D5–D7). Run:

    python3 -m unittest discover -s tools/rustcore -v
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

import rustcore as rc

REPO = Path(__file__).resolve().parents[2]


def write(root: Path, files: dict[str, str]) -> list[str]:
    for rel, body in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(textwrap.dedent(body).lstrip())
    return sorted(files)


def crate(name: str, deps: str = "", extra: str = "") -> str:
    return f"""
        [package]
        name = "{name}"
        version.workspace = true

        [dependencies]
        {deps}
        {extra}
        """


# A miniature of the real layout: a core with a dependency chain, a viewer
# only one app uses, a vendored patch; two apps that reach it differently
# (one by direct path, one through `workspace = true`); a component with no
# Rust and one with Rust that never touches the core.
FIXTURE = {
    "release-please-config.json": json.dumps(
        {
            "packages": {
                "desk": {},
                "ios": {},
                "server": {},
                "lab": {},
            }
        }
    ),
    "gawk-rust-core/Cargo.toml": """
        [workspace]
        members = ["crates/wire", "crates/engine", "crates/viewer", "crates/testkit"]
        [workspace.package]
        version = "0.0.0"
        [workspace.dependencies]
        gawk-engine = { path = "crates/engine", default-features = false }
        [patch.crates-io]
        quinn-proto = { path = "vendor/quinn-proto" }
        """,
    "gawk-rust-core/Cargo.lock": "# lock\n",
    "gawk-rust-core/rust-toolchain.toml": '[toolchain]\nchannel = "1.100.1"\n',
    "gawk-rust-core/crates/wire/Cargo.toml": crate("gawk-wire"),
    "gawk-rust-core/crates/wire/src/lib.rs": "",
    "gawk-rust-core/crates/wire/tests/golden.rs": "",
    "gawk-rust-core/crates/engine/Cargo.toml": crate(
        "gawk-engine",
        'gawk-wire = { path = "../wire" }',
        '[dev-dependencies]\ngawk-testkit = { path = "../testkit" }',
    ),
    "gawk-rust-core/crates/engine/src/lib.rs": "",
    "gawk-rust-core/crates/engine/testdata/r47/key.pub": "",
    "gawk-rust-core/crates/engine/README.md": "",
    "gawk-rust-core/crates/viewer/Cargo.toml": crate("gawk-viewer", "gawk-engine.workspace = true"),
    "gawk-rust-core/crates/viewer/src/lib.rs": "",
    # Reached by nobody's shipped graph: only a dev-dependency.
    "gawk-rust-core/crates/testkit/Cargo.toml": crate("gawk-testkit"),
    "gawk-rust-core/crates/testkit/src/lib.rs": "",
    "gawk-rust-core/vendor/quinn-proto/Cargo.toml": crate("quinn-proto"),
    "gawk-rust-core/vendor/quinn-proto/src/lib.rs": "",
    "gawk-rust-core/tools/uplinklab/Cargo.toml": crate(
        "gawk-uplinklab", 'gawk-engine = { path = "../../crates/engine" }'
    ),
    "gawk-rust-core/tools/uplinklab/src/main.rs": "",
    "desk/Cargo.toml": """
        [workspace]
        members = ["crates/ui"]
        [workspace.package]
        version = "2.22.0"
        [patch.crates-io]
        quinn-proto = { path = "../gawk-rust-core/vendor/quinn-proto" }
        """,
    "desk/rust-toolchain.toml": '[toolchain]\nchannel = "1.100.1"\n',
    "desk/crates/ui/Cargo.toml": crate(
        "gawk-ui", 'gawk-engine = { path = "../../../gawk-rust-core/crates/engine" }'
    ),
    "desk/crates/ui/src/lib.rs": "",
    "ios/rust/Cargo.toml": """
        [workspace]
        members = ["crates/core"]
        [workspace.package]
        version = "1.13.0"
        [workspace.dependencies]
        gawk-viewer = { path = "../../gawk-rust-core/crates/viewer" }
        """,
    "ios/rust/rust-toolchain.toml": '[toolchain]\nchannel = "1.100.1"\n',
    "ios/rust/crates/core/Cargo.toml": crate(
        "gawk-core",
        extra='[target.\'cfg(target_os = "ios")\'.dependencies]\ngawk-viewer.workspace = true',
    ),
    "ios/rust/crates/core/src/lib.rs": "",
    "server/go.mod": "module x\n",
    "lab/Cargo.toml": crate("lab", 'serde = "1"'),
    "docs/99-android-app.md": "moved from gawk-broadcast-desktop/crates/engine\n",
    "desk/CHANGELOG.md": "* gawk-broadcast-desktop/vendor/quinn-proto: fixed\n",
}


class FixtureTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.files = write(self.root, FIXTURE)
        self.tree = rc.Tree(self.root, self.files)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def couple(self, title: str, changed: list[str], labels: list[str] | None = None) -> rc.Verdict:
        return rc.coupling(self.tree, title, labels or [], changed)


class Apps(FixtureTest):
    def test_apps_are_the_components_that_build_the_core(self) -> None:
        # Not `server` (no Rust), not `lab` (Rust, none of it the core's).
        self.assertEqual(rc.apps(self.tree), ["desk", "ios"])

    def test_reach_follows_paths_workspace_inheritance_and_patches(self) -> None:
        self.assertEqual(
            rc.reach(self.tree, "desk"),
            {
                "gawk-rust-core/crates/engine",
                "gawk-rust-core/crates/wire",
                "gawk-rust-core/vendor/quinn-proto",
            },
        )
        # Through `workspace = true` in a target-specific table, then the
        # viewer's own `workspace = true` against the CORE's workspace root.
        self.assertEqual(
            rc.reach(self.tree, "ios"),
            {
                "gawk-rust-core/crates/viewer",
                "gawk-rust-core/crates/engine",
                "gawk-rust-core/crates/wire",
            },
        )

    def test_a_dev_dependency_is_not_shipped(self) -> None:
        for app in ("desk", "ios"):
            self.assertNotIn("gawk-rust-core/crates/testkit", rc.reach(self.tree, app))


class Coupling(FixtureTest):
    ENGINE = "gawk-rust-core/crates/engine/src/lib.rs"

    def test_no_core_change_passes(self) -> None:
        v = self.couple("feat(app): a thing", ["desk/crates/ui/src/lib.rs"])
        self.assertTrue(v.ok, v.lines)

    def test_a_non_releasing_title_passes(self) -> None:
        for title in ("refactor(r95): move", "docs: x", "chore(deps): bump", "test: y"):
            v = self.couple(title, [self.ENGINE])
            self.assertTrue(v.ok, (title, v.lines))

    def test_a_releasing_core_change_alone_fails_for_every_app_it_reaches(self) -> None:
        v = self.couple("fix(engine): resume", [self.ENGINE])
        self.assertFalse(v.ok)
        failed = [l for l in v.lines if l.startswith("FAIL")]
        self.assertEqual(len(failed), 2, v.lines)
        self.assertTrue(any("desk" in l for l in failed))
        self.assertTrue(any("ios" in l and "core-no-release:ios" in l for l in failed))

    def test_touching_each_app_passes(self) -> None:
        v = self.couple(
            "fix(engine): resume",
            [self.ENGINE, "desk/CHANGELOG-note.txt", "ios/rust/crates/core/src/lib.rs"],
        )
        self.assertTrue(v.ok, v.lines)

    def test_a_label_skips_one_app_and_only_that_one(self) -> None:
        v = self.couple("feat: x", [self.ENGINE, "desk/crates/ui/src/lib.rs"], ["core-no-release:ios"])
        self.assertTrue(v.ok, v.lines)
        self.assertTrue(any(l.startswith("skip  ios") for l in v.lines))
        v = self.couple("feat: x", [self.ENGINE], ["core-no-release:ios"])
        self.assertFalse(v.ok)
        self.assertTrue(any(l.startswith("FAIL  desk") for l in v.lines))
        # A label for another app, or a near-miss spelling, skips nothing.
        v = self.couple("feat: x", [self.ENGINE, "desk/a"], ["core-no-release:desk", "core-no-release: ios"])
        self.assertFalse(v.ok)

    def test_a_crate_only_one_app_ships_needs_only_that_app(self) -> None:
        v = self.couple("feat(viewer): x", ["gawk-rust-core/crates/viewer/src/lib.rs", "ios/x"])
        self.assertTrue(v.ok, v.lines)
        self.assertFalse(any("desk" in l for l in v.lines))

    def test_a_vendored_patch_reaches_the_apps_that_apply_it(self) -> None:
        v = self.couple("fix: bbr", ["gawk-rust-core/vendor/quinn-proto/src/lib.rs"])
        self.assertFalse(v.ok)
        self.assertEqual([l.split()[1] for l in v.lines if l.startswith("FAIL")], ["desk"])

    def test_the_core_manifest_reaches_every_app(self) -> None:
        v = self.couple("fix: x", ["gawk-rust-core/Cargo.toml", "desk/x"])
        self.assertFalse(v.ok)
        self.assertEqual([l.split()[1] for l in v.lines if l.startswith("FAIL")], ["ios"])

    def test_tests_testdata_prose_and_unshipped_files_release_nothing(self) -> None:
        for path in (
            "gawk-rust-core/crates/wire/tests/golden.rs",
            "gawk-rust-core/crates/engine/testdata/r47/key.pub",
            "gawk-rust-core/crates/engine/README.md",
            "gawk-rust-core/crates/testkit/src/lib.rs",  # a dev-dependency only
            "gawk-rust-core/tools/uplinklab/src/main.rs",  # a lab, never shipped
            "gawk-rust-core/Cargo.lock",  # the core's own tests' lock
            "gawk-rust-core/rust-toolchain.toml",  # D6 couples it instead
        ):
            v = self.couple("feat: x", [path])
            self.assertTrue(v.ok, (path, v.lines))

    def test_which_titles_release(self) -> None:
        # release-please 17.x (util/filter-commits.js): a visible default
        # section, or a breaking commit of a hidden one. Anything else,
        # breaking or not, is no section at all and releases nothing.
        releasing = [
            "feat: a", "fix(x): b", "perf(engine): c", "revert: d", "revert(engine): e",
            "feat(r95)!: f", "refactor!: g", "chore(deps)!: h", "test!: i", "build!: j",
        ]
        quiet = [
            "refactor: a", "docs(r95): b", "ci: c", "feature: d", "fixup: e", "Fix: f",
            "deps: g", "feature!: h", "deps(x)!: i", "wip!: j",
        ]
        for t in releasing:
            self.assertTrue(rc.RELEASING.match(t), t)
        for t in quiet:
            self.assertFalse(rc.RELEASING.match(t), t)


class Paths(FixtureTest):
    def test_history_is_not_scanned(self) -> None:
        # docs/ and the changelog name retired paths; that is history.
        self.assertEqual(rc.stale_paths(self.root, self.files), [])

    def test_a_live_reference_is_found(self) -> None:
        live = {
            "desk/README.md": "see gawk-broadcast-desktop/crates/wire for the mirror\n",
            ".github/workflows/x.yml": "  - gawk-ios/rust/crates/viewer/**\n",
            "ios/scripts/x.sh": "cat gawk-ios/rust/crates/core/src/viewer.rs\n",
            "tools/uplinklab/build.sh": "cd gawk-broadcast-desktop/tools/uplinklab\n",
            "renovate.json5": '"gawk-broadcast-desktop/vendor/**"\n',
        }
        files = self.files + write(self.root, live)
        hits = rc.stale_paths(self.root, files)
        self.assertEqual(len(hits), 5, hits)

    def test_a_path_built_from_segments_is_found(self) -> None:
        # tools/releases/test_sign_sums.py read the engine's update.rs this
        # way and went red only when its own job ran (PR #953).
        live = {
            "tools/x/test_x.py": 'ROOT / "gawk-broadcast-desktop" / "crates" / "engine" / "src" / "update.rs"\n',
            "x/y_test.go": 'filepath.Join(root, "gawk-ios", "rust", "crates", "viewer", "src")\n',
        }
        files = self.files + write(self.root, live)
        hits = rc.stale_paths(self.root, files)
        self.assertEqual(len(hits), 2, hits)

    def test_what_stayed_is_not_stale(self) -> None:
        stayed = {
            "a.md": (
                "gawk-broadcast-desktop/crates/ui gawk-broadcast-desktop/crates/app-linux "
                "gawk-ios/rust/crates/core/src/notices.rs gawk-ios/rust/crates/voice "
                "gawk-broadcast-desktop/vendored gawk-rust-core/crates/engine\n"
            )
        }
        files = self.files + write(self.root, stayed)
        self.assertEqual(rc.stale_paths(self.root, files), [])


class Toolchain(FixtureTest):
    def test_every_pin_matches(self) -> None:
        self.assertEqual(rc.toolchain_mismatches(self.root, self.files), [])

    def test_a_mismatch_is_named(self) -> None:
        (self.root / "ios/rust/rust-toolchain.toml").write_text('[toolchain]\nchannel = "1.101.0"\n')
        bad = rc.toolchain_mismatches(self.root, self.files)
        self.assertEqual(len(bad), 1)
        self.assertIn("ios/rust/rust-toolchain.toml pins 1.101.0", bad[0])

    def test_the_core_pin_must_exist(self) -> None:
        files = [f for f in self.files if f != "gawk-rust-core/rust-toolchain.toml"]
        self.assertEqual(rc.toolchain_mismatches(self.root, files), ["gawk-rust-core/rust-toolchain.toml is missing"])


class RealTree(unittest.TestCase):
    """The derivation on the repository's own manifests, so a manifest
    change that hides an app from the coupling check fails here."""

    def setUp(self) -> None:
        try:
            self.files = rc.tracked_files(REPO)
        except (OSError, subprocess.CalledProcessError):
            self.skipTest("not a git checkout")
        self.tree = rc.Tree(REPO, self.files)

    def test_both_apps_are_found(self) -> None:
        apps = rc.apps(self.tree)
        self.assertIn("gawk-broadcast-desktop", apps)
        self.assertIn("gawk-ios", apps)

    def test_what_each_app_ships(self) -> None:
        desk = rc.reach(self.tree, "gawk-broadcast-desktop")
        ios = rc.reach(self.tree, "gawk-ios")
        for d in ("wire", "engine", "capture", "encode", "audio"):
            self.assertIn(f"gawk-rust-core/crates/{d}", desk)
            self.assertIn(f"gawk-rust-core/crates/{d}", ios)
        for d in ("viewer", "client"):
            self.assertNotIn(f"gawk-rust-core/crates/{d}", desk)
            self.assertIn(f"gawk-rust-core/crates/{d}", ios)
        for v in ("wtransport", "wtransport-proto", "quinn-proto"):
            self.assertIn(f"gawk-rust-core/vendor/{v}", desk)
            self.assertIn(f"gawk-rust-core/vendor/{v}", ios)


if __name__ == "__main__":
    unittest.main()
