#!/usr/bin/env python3
"""Fill Cargo's download cache from a store shared by this node's jobs.

Usage: crates.py <store> <Cargo.lock>...   (action.yml has the why)

The store holds each crates.io archive as <sha256>.crate. For every package in
the lockfiles, the archive is read from the store, or downloaded into it, and
written to $CARGO_HOME/registry/cache as Cargo names it. Its bytes must match
the lockfile's checksum first, on EVERY use: other jobs, a pull request's
included, can write to the store, and Cargo itself checks an archive only when
it downloads it, never when it finds it in its cache.

Never fails the job: what this cannot provide, Cargo downloads.
"""

import hashlib
import http.client
import os
import sys
import threading
import time
import tomllib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"
# Cargo's own name for that registry's directory: the hash is of the registry's
# URL. If a Cargo release changes it, Cargo ignores this directory and
# downloads as before; the `licenses` job in ci.yml warns about that.
REGISTRY_DIR = "index.crates.io-1949cf8c6b5b557f"
# An archive in use keeps a fresh mtime, which is what trim.sh goes by.
TOUCH_AFTER = 24 * 3600


def packages(lockfiles: list[str]) -> set[tuple[str, str, str]]:
    found = set()
    for lockfile in lockfiles:
        for p in tomllib.loads(Path(lockfile).read_text()).get("package", []):
            if p.get("source") == CRATES_IO and "checksum" in p:
                found.add((p["name"], p["version"], p["checksum"]))
    return found


def from_store(entry: Path, checksum: str) -> bytes | None:
    try:
        data = entry.read_bytes()
        if hashlib.sha256(data).hexdigest() != checksum:
            print(f"::warning::{entry} does not match its checksum; replacing it")
            return None
        if time.time() - entry.stat().st_mtime > TOUCH_AFTER:
            os.utime(entry)
        return data
    except OSError:
        # Not there, or trimmed since: a miss.
        return None


def write(path: Path, data: bytes) -> None:
    """Whole or not at all: another job may be reading or writing it. Root, in a
    container job, gives it to the directory's owner (action.yml has the why)."""
    tmp = path.with_name(f".{path.name}.{os.uname().nodename}.{os.getpid()}")
    try:
        tmp.write_bytes(data)
        if os.geteuid() == 0:
            directory = path.parent.stat()
            os.chown(tmp, directory.st_uid, directory.st_gid)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


connections = threading.local()


def download(name: str, version: str) -> bytes:
    """One kept-alive connection per thread: a cold store fetches hundreds."""
    for attempt in range(2):
        if getattr(connections, "crates", None) is None:
            connections.crates = http.client.HTTPSConnection("static.crates.io", timeout=30)
        try:
            connections.crates.request("GET", f"/crates/{name}/{name}-{version}.crate")
            response = connections.crates.getresponse()
            data = response.read()
            if response.status == 200:
                return data
            raise ValueError(f"HTTP {response.status}")
        except (OSError, http.client.HTTPException) as e:
            connections.crates.close()
            connections.crates = None
            if attempt:
                raise OSError(f"{type(e).__name__}: {e}") from e
    raise AssertionError("unreachable")


def provide(package: tuple[str, str, str], store: Path, cargo: Path) -> tuple[str, int]:
    name, version, checksum = package
    local = cargo / f"{name}-{version}.crate"
    if local.exists():
        return "present", 0
    entry = store / f"{checksum}.crate"
    data, how = from_store(entry, checksum), "reused"
    try:
        if data is None:
            how = "downloaded"
            data = download(name, version)
            if hashlib.sha256(data).hexdigest() != checksum:
                raise ValueError("wrong checksum")
            try:
                write(entry, data)
            except OSError as e:  # a full volume must not cost the job its crate
                print(f"could not store {name} {version}: {e}")
        write(local, data)
    except (OSError, ValueError) as e:
        print(f"left {name} {version} to Cargo: {e}")
        return "left to Cargo", 0
    return how, len(data)


def main() -> None:
    start = time.monotonic()
    store = Path(sys.argv[1])
    home = Path(os.environ.get("CARGO_HOME") or Path.home() / ".cargo")
    cargo = home / "registry" / "cache" / REGISTRY_DIR
    store.mkdir(parents=True, exist_ok=True)
    cargo.mkdir(parents=True, exist_ok=True)

    totals: dict[str, list[int]] = {}
    with ThreadPoolExecutor(16) as pool:
        for how, size in pool.map(lambda p: provide(p, store, cargo), sorted(packages(sys.argv[2:]))):
            total = totals.setdefault(how, [0, 0])
            total[0] += 1
            total[1] += size
    summary = ", ".join(f"{n} {how} ({size / 1e6:.0f} MB)" for how, (n, size) in sorted(totals.items()))
    print(f"Shared crates: {summary or 'none in the lockfiles'} in {time.monotonic() - start:.1f}s")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001 - see the docstring
        print(f"::warning::shared crate store unavailable, Cargo downloads instead: {e}")
