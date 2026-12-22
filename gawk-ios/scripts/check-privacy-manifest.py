#!/usr/bin/env python3
"""Every required-reason API a bundle's binaries use is declared in its manifest.

App Store Connect refuses an upload (ITMS-91053) when a binary uses an API
from one of Apple's "required reason" categories and the bundle's
PrivacyInfo.xcprivacy gives no reason for that category. The app statically
links a Rust core, libvpx and libopus, so a dependency bump can add such a
call without any Swift changing. This script scans the built product
instead of the sources:

    gawk-ios/scripts/check-privacy-manifest.py path/to/Gawk.app

It checks the app and each extension under PlugIns/ against that bundle's own
manifest. It reads every Mach-O file in the bundle, so a Debug build's
*.debug.dylib is covered too. It needs `nm` and `strings` (Xcode's) on PATH.

Symbols come from `nm -u -j` (imports, for C functions and Foundation
constants) and from `strings -a` (Objective-C selectors such as
`systemUptime`, which only appear as method-name strings). The API list is
Apple's "Describing use of required reason API" page. Over-matching only
asks for a reason that isn't needed, and Apple accepts that.
"""

from __future__ import annotations

import plistlib
import re
import subprocess
import sys
from pathlib import Path

USER_DEFAULTS = "NSPrivacyAccessedAPICategoryUserDefaults"
FILE_TIMESTAMP = "NSPrivacyAccessedAPICategoryFileTimestamp"
BOOT_TIME = "NSPrivacyAccessedAPICategorySystemBootTime"
DISK_SPACE = "NSPrivacyAccessedAPICategoryDiskSpace"
KEYBOARDS = "NSPrivacyAccessedAPICategoryActiveKeyboards"

# Imported symbols (as `nm -u -j` prints them, leading underscore included).
IMPORTS: dict[str, set[str]] = {
    # File timestamp APIs.
    "_stat": {FILE_TIMESTAMP},
    "_fstat": {FILE_TIMESTAMP},
    "_fstatat": {FILE_TIMESTAMP},
    "_lstat": {FILE_TIMESTAMP},
    "_getattrlistbulk": {FILE_TIMESTAMP},
    "_getattrlist": {FILE_TIMESTAMP, DISK_SPACE},
    "_fgetattrlist": {FILE_TIMESTAMP, DISK_SPACE},
    "_getattrlistat": {FILE_TIMESTAMP, DISK_SPACE},
    "_NSFileCreationDate": {FILE_TIMESTAMP},
    "_NSFileModificationDate": {FILE_TIMESTAMP},
    "_NSURLContentModificationDateKey": {FILE_TIMESTAMP},
    "_NSURLCreationDateKey": {FILE_TIMESTAMP},
    # System boot time APIs.
    "_mach_absolute_time": {BOOT_TIME},
    # Disk space APIs.
    "_statfs": {DISK_SPACE},
    "_statvfs": {DISK_SPACE},
    "_fstatfs": {DISK_SPACE},
    "_fstatvfs": {DISK_SPACE},
    "_NSFileSystemFreeSize": {DISK_SPACE},
    "_NSFileSystemSize": {DISK_SPACE},
    "_NSURLVolumeAvailableCapacityKey": {DISK_SPACE},
    "_NSURLVolumeAvailableCapacityForImportantUsageKey": {DISK_SPACE},
    "_NSURLVolumeAvailableCapacityForOpportunisticUsageKey": {DISK_SPACE},
    "_NSURLVolumeTotalCapacityKey": {DISK_SPACE},
    # User defaults, from Objective-C.
    "_OBJC_CLASS_$_NSUserDefaults": {USER_DEFAULTS},
}

# Linker variants of the same function, e.g. `_stat$INODE64`.
VARIANT = re.compile(r"^(_[A-Za-z0-9_]+)\$[A-Z0-9_$]+$")

# Swift's UserDefaults is a Foundation class: any mangled symbol naming it.
SWIFT_USER_DEFAULTS = re.compile(r"10Foundation12UserDefaultsC")

# Objective-C selectors, matched as whole strings from `strings -a`.
SELECTORS: dict[str, set[str]] = {
    "systemUptime": {BOOT_TIME},
    "activeInputModes": {KEYBOARDS},
    "creationDate": {FILE_TIMESTAMP},
    "modificationDate": {FILE_TIMESTAMP},
    "fileModificationDate": {FILE_TIMESTAMP},
    "fileCreationDate": {FILE_TIMESTAMP},
    "systemFreeSize": {DISK_SPACE},
    "systemSize": {DISK_SPACE},
}

MACHO_MAGIC = {
    b"\xcf\xfa\xed\xfe",  # 64-bit
    b"\xce\xfa\xed\xfe",  # 32-bit
    b"\xca\xfe\xba\xbe",  # universal
}


def run(cmd: list[str]) -> str:
    proc = subprocess.run(cmd, capture_output=True, text=True, errors="replace")
    if proc.returncode != 0:
        sys.exit(f"! {' '.join(cmd)} failed:\n{proc.stderr.strip()}")
    return proc.stdout


def is_macho(path: Path) -> bool:
    try:
        with path.open("rb") as f:
            return f.read(4) in MACHO_MAGIC
    except OSError:
        return False


def binaries(bundle: Path) -> list[Path]:
    """The bundle's own Mach-O files: not those of a nested extension."""
    out = []
    for path in sorted(bundle.rglob("*")):
        if not path.is_file() or path.is_symlink():
            continue
        rel = path.relative_to(bundle).parts
        if "PlugIns" in rel[:-1]:
            continue
        if is_macho(path):
            out.append(path)
    return out


def categories_used(binary: Path) -> dict[str, set[str]]:
    """Each category this binary uses, with the symbols that show it."""
    used: dict[str, set[str]] = {}

    def note(cats: set[str], why: str) -> None:
        for cat in cats:
            used.setdefault(cat, set()).add(why)

    for sym in run(["nm", "-u", "-j", str(binary)]).split():
        base = VARIANT.sub(r"\1", sym)
        if base in IMPORTS:
            note(IMPORTS[base], sym)
        elif SWIFT_USER_DEFAULTS.search(sym):
            note({USER_DEFAULTS}, "Foundation.UserDefaults")
    for line in run(["strings", "-a", str(binary)]).splitlines():
        line = line.strip()
        if line in SELECTORS:
            note(SELECTORS[line], f"-{line}")
    return used


def declared(bundle: Path) -> set[str] | None:
    manifest = bundle / "PrivacyInfo.xcprivacy"
    if not manifest.is_file():
        return None
    with manifest.open("rb") as f:
        doc = plistlib.load(f)
    out = set()
    for entry in doc.get("NSPrivacyAccessedAPITypes", []):
        if entry.get("NSPrivacyAccessedAPITypeReasons"):
            out.add(entry.get("NSPrivacyAccessedAPIType"))
    return out


def check(bundle: Path) -> list[str]:
    errors = []
    used: dict[str, set[str]] = {}
    for binary in binaries(bundle):
        for cat, why in categories_used(binary).items():
            used.setdefault(cat, set()).update(f"{binary.name}: {w}" for w in why)
    have = declared(bundle)
    for cat in sorted(used):
        if have is None or cat not in have:
            where = "; ".join(sorted(used[cat])[:6])
            missing = "no PrivacyInfo.xcprivacy" if have is None else "not declared"
            errors.append(f"{bundle.name}: {cat} is used ({where}) but {missing}")
    names = ", ".join(sorted(used)) or "none"
    print(f"{bundle.name}: required-reason categories used: {names}")
    return errors


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    app = Path(argv[1])
    if not app.is_dir():
        sys.exit(f"! {app} is not a bundle")
    if declared(app) is None:
        print(f"::error::{app.name} has no PrivacyInfo.xcprivacy")
        return 1
    errors = check(app)
    plugins = app / "PlugIns"
    if plugins.is_dir():
        for ext in sorted(plugins.glob("*.appex")):
            errors += check(ext)
    for e in errors:
        print(f"::error::{e}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
