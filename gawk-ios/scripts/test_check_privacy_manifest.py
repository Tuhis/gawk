"""Tests for check-privacy-manifest.py, with stand-in `nm` and `strings`.

    python3 -m unittest discover -s gawk-ios/scripts -p 'test_*.py'

The stand-ins print `<binary>.nm` and `<binary>.strings` (the symbols a
real tool would list), so these tests run on any host. ios.yml runs the
script for real against the built app.
"""

import importlib.util
import os
import plistlib
import stat
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location(
    "check_privacy_manifest", HERE / "check-privacy-manifest.py"
)
cpm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cpm)

MACHO = b"\xcf\xfa\xed\xfe" + b"\0" * 28

STUB = """#!/bin/sh
for a in "$@"; do f="$a"; done
cat "$f.{ext}" 2>/dev/null || true
"""


class CheckPrivacyManifest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        tools = self.tmp / "bin"
        tools.mkdir()
        for tool, ext in (("nm", "nm"), ("strings", "strings")):
            p = tools / tool
            p.write_text(STUB.format(ext=ext))
            p.chmod(p.stat().st_mode | stat.S_IEXEC)
        self.old_path = os.environ["PATH"]
        os.environ["PATH"] = f"{tools}{os.pathsep}{self.old_path}"
        self.app = self.tmp / "Gawk.app"
        self.app.mkdir()

    def tearDown(self):
        os.environ["PATH"] = self.old_path

    def binary(self, path: Path, nm: str = "", strings: str = ""):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(MACHO)
        Path(f"{path}.nm").write_text(nm)
        Path(f"{path}.strings").write_text(strings)

    def manifest(self, bundle: Path, *categories: str):
        doc = {
            "NSPrivacyAccessedAPITypes": [
                {"NSPrivacyAccessedAPIType": c, "NSPrivacyAccessedAPITypeReasons": ["X.1"]}
                for c in categories
            ]
        }
        with (bundle / "PrivacyInfo.xcprivacy").open("wb") as f:
            plistlib.dump(doc, f)

    def run_check(self) -> tuple[int, str]:
        out = StringIO()
        with redirect_stdout(out):
            code = cpm.main(["check", str(self.app)])
        return code, out.getvalue()

    def test_declared_categories_pass(self):
        self.binary(self.app / "Gawk", nm="_$s10Foundation12UserDefaultsC8standardACvgZ\n_fstat\n")
        self.manifest(self.app, cpm.USER_DEFAULTS, cpm.FILE_TIMESTAMP)
        code, out = self.run_check()
        self.assertEqual(code, 0, out)

    def test_an_undeclared_category_fails_and_names_the_symbol(self):
        self.binary(self.app / "Gawk", nm="_mach_absolute_time\n")
        self.manifest(self.app, cpm.USER_DEFAULTS)
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(cpm.BOOT_TIME, out)
        self.assertIn("_mach_absolute_time", out)

    def test_linker_variants_and_selectors_count(self):
        self.binary(self.app / "Gawk", nm="_stat$INODE64\n", strings="noise\nsystemUptime\n")
        self.manifest(self.app)
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(cpm.FILE_TIMESTAMP, out)
        self.assertIn(cpm.BOOT_TIME, out)

    def test_a_debug_dylib_is_scanned(self):
        self.binary(self.app / "Gawk")
        self.binary(self.app / "Gawk.debug.dylib", nm="_statfs\n")
        self.manifest(self.app)
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(cpm.DISK_SPACE, out)

    def test_an_app_without_a_manifest_fails(self):
        self.binary(self.app / "Gawk")
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("no PrivacyInfo.xcprivacy", out)

    def test_an_extension_answers_for_itself(self):
        self.binary(self.app / "Gawk")
        self.manifest(self.app, cpm.USER_DEFAULTS)
        appex = self.app / "PlugIns" / "GawkLiveActivity.appex"
        # Clean extension without a manifest: fine.
        self.binary(appex / "GawkLiveActivity")
        self.assertEqual(self.run_check()[0], 0)
        # The app's manifest does not cover the extension's own use.
        Path(f"{appex / 'GawkLiveActivity'}.nm").write_text("_OBJC_CLASS_$_NSUserDefaults\n")
        code, out = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn("GawkLiveActivity.appex", out)

    def test_non_macho_files_are_ignored(self):
        self.binary(self.app / "Gawk")
        (self.app / "Info.plist").write_text("_mach_absolute_time")
        Path(f"{self.app / 'Info.plist'}.nm").write_text("_mach_absolute_time\n")
        self.manifest(self.app)
        self.assertEqual(self.run_check()[0], 0)


if __name__ == "__main__":
    unittest.main()
