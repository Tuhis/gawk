#!/usr/bin/env python3
"""Collect what a `docker build` would download, for it to read instead.

Usage: collect.py <volume> <out> <Dockerfile>...   (action.yml has the why)

Each Dockerfile names its lockfiles, from the repository root, in a line
    # ci-downloads: gawk-x/go.sum gawk-x/ui/package-lock.json
$FILES adds single files, one `<sha256> <https URL>` per line.

Everything is read from the volume into this process, checked there against
the lockfile's own hash, and only then written to <out>, which is the job's
own: ANY job can write to the volume, a pull request's included. The build
checks it all once more. What the volume lacks, or has damaged, is downloaded
and saved there. What can't be had is left out, and the build downloads it.
Never fails the job.
"""

import base64
import hashlib
import io
import json
import os
import re
import stat
import sys
import time
import urllib.request
import zipfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

# After this, nothing new is downloaded here: the build does it, as before.
DOWNLOAD_SECONDS = 120
# A file in use keeps a fresh mtime, which is what download-cache's trim goes by.
TOUCH_AFTER = 24 * 3600
PROXY = "http://apt-cache.actions-runners.svc.cluster.local:8080"


@dataclass(frozen=True)
class Item:
    dest: str  # below <out>, starting with the build context's name
    places: tuple[str, ...]  # on the volume; a download is saved to the last
    url: str
    matches: Callable[[bytes], bool]


def go_items(gosum: str) -> list[Item]:
    """The module zips and go.mod files a go.sum names, laid out as a GOPROXY."""
    items = []
    for line in Path(gosum).read_text().splitlines():
        module, version, want = line.split()
        is_mod = version.endswith("/go.mod")
        version = version.removesuffix("/go.mod")
        name = f"{module}/@v/{version}{'.mod' if is_mod else '.zip'}"
        name = re.sub("[A-Z]", lambda m: "!" + m[0].lower(), name)  # Go's own escaping
        if ".." in name or not re.fullmatch(r"[a-z0-9][a-z0-9!._~+@/-]*", name):
            continue
        h1 = go_mod_h1 if is_mod else go_zip_h1
        items.append(
            Item(
                f"ci-go/{name}",
                (f"go/mod/cache/download/{name}", f"downloads/go/{name}"),
                f"https://proxy.golang.org/{name}",
                lambda data, h1=h1, want=want: h1(data) == want,
            )
        )
    return items


def go_h1(files: list[tuple[str, str]]) -> str:
    """golang.org/x/mod/sumdb/dirhash.Hash1, over (name, sha256 in hex)."""
    lines = "".join(f"{digest}  {name}\n" for name, digest in sorted(files, key=lambda f: f[0].encode()))
    return "h1:" + base64.b64encode(hashlib.sha256(lines.encode()).digest()).decode()


def go_mod_h1(data: bytes) -> str:
    return go_h1([("go.mod", hashlib.sha256(data).hexdigest())])


def go_zip_h1(data: bytes) -> str:
    files = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            with z.open(info) as f:
                files.append((info.filename, hashlib.file_digest(f, "sha256").hexdigest()))
    return go_h1(files)


def npm_items(lockfile: str) -> list[Item]:
    """The packages npm installs in node:*-alpine on x64, as npm's own cache
    names them: by content, which is how it looks up a locked package."""
    items = []
    for package in json.loads(Path(lockfile).read_text())["packages"].values():
        url, integrity = package.get("resolved", ""), package.get("integrity", "")
        if not url.startswith("https://registry.npmjs.org/") or not integrity.startswith("sha512-"):
            continue
        if any(
            key in package and value not in package[key]
            for key, value in (("os", "linux"), ("cpu", "x64"), ("libc", "musl"))
        ):
            continue
        want = base64.b64decode(integrity.removeprefix("sha512-")).hex()
        name = f"_cacache/content-v2/sha512/{want[:2]}/{want[2:4]}/{want[4:]}"
        items.append(
            Item(
                f"ci-npm/{name}",
                (f"downloads/npm/{name}",),
                url,
                lambda data, want=want: hashlib.sha512(data).hexdigest() == want,
            )
        )
    return items


def file_item(line: str) -> Item:
    want, url = line.split()
    if not re.fullmatch("[0-9a-f]{64}", want) or not url.startswith("https://"):
        raise ValueError(f"not a pinned file: {line!r}")
    return Item(
        f"ci-files/{want}",
        (f"downloads/files/{want}",),
        url,
        lambda data: hashlib.sha256(data).hexdigest() == want,
    )


def valid(item: Item, data: bytes) -> bool:
    try:
        return item.matches(data)
    except Exception:  # noqa: BLE001 - a damaged zip raises nearly anything
        return False


def read(path: Path) -> bytes | None:
    """A plain file's bytes. Not a link's, and never a wait on a FIFO."""
    try:
        with open(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as f:
            info = os.fstat(f.fileno())
            if not stat.S_ISREG(info.st_mode):
                return None
            data = f.read()
    except OSError:
        return None
    try:
        if time.time() - info.st_mtime > TOUCH_AFTER:
            os.utime(path)
    except OSError:
        pass
    return data


def save(path: Path, data: bytes) -> None:
    """Whole or not at all: another job may be reading it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name[:40]}.{os.uname().nodename}.{os.getpid()}")
    try:
        tmp.write_bytes(data)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def provide(item: Item, volume: Path, out: Path, deadline: float) -> tuple[str, int]:
    how, data = "from the volume", None
    for place in item.places:
        data = read(volume / place)
        if data is not None and valid(item, data):
            break
        if data is not None:
            print(f"::warning::{volume / place} does not match the lockfile's hash: not used")
        data = None
    if data is None:
        how = "downloaded"
        if time.monotonic() > deadline:
            return "left to the build", 0
        try:
            with urllib.request.urlopen(item.url, timeout=20) as response:
                data = response.read()
        except (OSError, ValueError) as e:
            print(f"left to the build: {item.url}: {e}")
            return "left to the build", 0
        if not valid(item, data):
            print(f"::warning::{item.url} does not match the lockfile's hash: left to the build")
            return "left to the build", 0
        try:
            save(volume / item.places[-1], data)
        except OSError as e:
            print(f"could not save {item.places[-1]}: {e}")
    path = out / item.dest
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return how, len(data)


def proxy_answers() -> bool:
    try:
        with urllib.request.urlopen(f"{PROXY}/healthz/", timeout=3) as response:
            return response.status == 200
    except OSError:
        return False


def main() -> None:
    start = time.monotonic()
    volume, out = Path(sys.argv[1]), Path(sys.argv[2])
    dockerfiles = [Path(d).read_text() for d in sys.argv[3:]]
    items: dict[str, Item] = {}
    for text in dockerfiles:
        for lock in " ".join(re.findall(r"^# ci-downloads: (.+)$", text, re.M)).split():
            for item in (go_items if lock.endswith("go.sum") else npm_items)(lock):
                items[item.dest] = item
    for line in os.environ.get("FILES", "").splitlines():
        if line.strip():
            item = file_item(line)
            items[item.dest] = item

    totals: dict[tuple[str, str], list[int]] = {}
    with ThreadPoolExecutor(8) as pool:
        results = pool.map(lambda i: provide(i, volume, out, start + DOWNLOAD_SECONDS), items.values())
        for item, (how, size) in zip(items.values(), results):
            total = totals.setdefault((item.dest.split("/")[0], how), [0, 0])
            total[0] += 1
            total[1] += size
    for (context, how), (n, size) in sorted(totals.items()):
        print(f"{context}: {n} files {how} ({size / 1e6:.1f} MB)")
    print(f"in {time.monotonic() - start:.1f}s")

    contexts = {c: str(out / c) for c in ("ci-go", "ci-npm", "ci-files") if (out / c).is_dir()}
    args = {}
    if "ci-go" in contexts:
        # "|": Go goes on to the next proxy after any error, not only a 404.
        args["GOPROXY"] = "file:///ci-go|https://proxy.golang.org,direct"
    if "ci-npm" in contexts:
        args["NPM_CACHE"] = "/ci-npm"
    if any(re.search(r"^ARG PACKAGE_PROXY\b", text, re.M) for text in dockerfiles) and proxy_answers():
        args["PACKAGE_PROXY"] = PROXY
    services = os.environ.get("COMPOSE_SERVICES", "").split()
    override = ""
    if services and (contexts or args):
        build = {"additional_contexts": contexts, "args": args}
        override = str(out / "compose.downloads.yml")
        out.mkdir(parents=True, exist_ok=True)
        # JSON is YAML.
        Path(override).write_text(json.dumps({"services": {s: {"build": build} for s in services}}, indent=2))
    with open(os.environ["GITHUB_OUTPUT"], "a") as f:
        for name, pairs in (("build-contexts", contexts), ("build-args", args)):
            f.write(f"{name}<<EOT\n" + "".join(f"{k}={v}\n" for k, v in pairs.items()) + "EOT\n")
        f.write(f"compose-file={override}\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001 - see the docstring
        print(f"::warning::nothing collected for the image build, which downloads as usual: {type(e).__name__}: {e}")
