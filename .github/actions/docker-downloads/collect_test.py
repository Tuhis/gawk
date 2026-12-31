#!/usr/bin/env python3
"""Tests collect.py: nothing on the volume that fails its hash is handed on."""

import base64
import hashlib
import io
import os
import tempfile
import time
import unittest
import urllib.error
import zipfile
from pathlib import Path
from unittest import mock

import collect

NEVER = -1.0  # a deadline that has passed: no downloads


class Response(io.BytesIO):
    status = 200


class Collect(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.volume, self.out = Path(tmp.name, "volume"), Path(tmp.name, "out")
        self.data = b"the package"
        self.item = collect.file_item(f"{hashlib.sha256(self.data).hexdigest()} https://example.invalid/x")
        self.stored = self.volume / self.item.places[-1]
        self.stored.parent.mkdir(parents=True)

    def provide(self, deadline: float = NEVER) -> str:
        return collect.provide(self.item, self.volume, self.out, deadline)[0]

    def test_good_file_is_used(self) -> None:
        self.stored.write_bytes(self.data)
        self.assertEqual(self.provide(), "from the volume")
        self.assertEqual((self.out / self.item.dest).read_bytes(), self.data)

    def test_tampered_file_is_left_out(self) -> None:
        self.stored.write_bytes(b"planted")
        self.assertEqual(self.provide(), "left to the build")
        self.assertFalse((self.out / self.item.dest).exists())

    def test_tampered_file_is_downloaded_and_replaced(self) -> None:
        self.stored.write_bytes(b"planted")
        with mock.patch("urllib.request.urlopen", return_value=Response(self.data)):
            self.assertEqual(self.provide(time.monotonic() + 9), "downloaded")
        self.assertEqual((self.out / self.item.dest).read_bytes(), self.data)
        self.assertEqual(self.stored.read_bytes(), self.data)

    def test_wrong_or_failed_download_is_left_out(self) -> None:
        for answer in ({"return_value": Response(b"wrong")}, {"side_effect": urllib.error.URLError("down")}):
            with mock.patch("urllib.request.urlopen", **answer):
                self.assertEqual(self.provide(time.monotonic() + 9), "left to the build")
            self.assertFalse((self.out / self.item.dest).exists())
            self.assertFalse(self.stored.exists())

    def test_links_and_fifos_are_not_followed(self) -> None:
        target = self.volume / "elsewhere"
        target.write_bytes(self.data)
        self.stored.symlink_to(target)
        self.assertEqual(self.provide(), "left to the build")
        self.stored.unlink()
        os.mkfifo(self.stored)
        self.assertEqual(self.provide(), "left to the build")

    def test_go_sum(self) -> None:
        """A real line of gawk-server/go.sum, and a zip hashed as Go does."""
        gomod = b"module github.com/beorn7/perks\n\ngo 1.11\n"
        body = io.BytesIO()
        with zipfile.ZipFile(body, "w") as z:
            z.writestr("example.com/Upper@v1.0.0/b", "b")
            z.writestr("example.com/Upper@v1.0.0/a", "a")
        lines = "".join(
            f"{hashlib.sha256(c.encode()).hexdigest()}  example.com/Upper@v1.0.0/{c}\n" for c in "ab"
        )
        want = "h1:" + base64.b64encode(hashlib.sha256(lines.encode()).digest()).decode()
        gosum = self.volume / "go.sum"
        gosum.write_text(
            f"example.com/Upper v1.0.0 {want}\n"
            "github.com/beorn7/perks v1.0.1/go.mod h1:G2ZrVWU2WbWT9wwq4/hrbKbnv/1ERSJQ0ibhJ6rlkpw=\n"
        )
        archive, mod = collect.go_items(str(gosum))
        self.assertEqual(archive.dest, "ci-go/example.com/!upper/@v/v1.0.0.zip")
        self.assertEqual(mod.dest, "ci-go/github.com/beorn7/perks/@v/v1.0.1.mod")
        self.assertTrue(collect.valid(archive, body.getvalue()))
        self.assertFalse(collect.valid(archive, body.getvalue()[:-30]))
        self.assertFalse(collect.valid(archive, b"not a zip"))
        self.assertFalse(collect.valid(mod, gomod + b"// planted\n"))

    def test_npm_lock(self) -> None:
        """Only what Alpine on x64 installs, under npm's own name for it."""
        lock = self.volume / "package-lock.json"
        integrity = "sha512-" + base64.b64encode(hashlib.sha512(self.data).digest()).decode()
        url = '"resolved": "https://registry.npmjs.org/a/-/a-1.tgz"'
        lock.write_text(
            f"""{{"packages": {{"": {{}}, "link": {{"resolved": "../x", "link": true}},
            "a": {{{url}, "integrity": "{integrity}", "os": ["linux"], "cpu": ["x64"], "libc": ["musl"]}},
            "b": {{{url}, "integrity": "{integrity}", "libc": ["glibc"]}},
            "c": {{{url}, "integrity": "{integrity}", "os": ["darwin"]}}}}}}"""
        )
        (item,) = collect.npm_items(str(lock))
        digest = hashlib.sha512(self.data).hexdigest()
        self.assertEqual(item.dest, f"ci-npm/_cacache/content-v2/sha512/{digest[:2]}/{digest[2:4]}/{digest[4:]}")
        self.assertTrue(collect.valid(item, self.data))
        self.assertFalse(collect.valid(item, b"planted"))


if __name__ == "__main__":
    unittest.main()
