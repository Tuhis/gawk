"""Tests for gen-notices.py's licence labels.

    python3 -m unittest discover -s tools/licenses -p 'test_*.py'

The labels head each licence text in the notices that the native apps show
under Settings > Open-source licences, so a wrong one ships.
"""

import importlib.util
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("gen_notices", HERE / "gen-notices.py")
gn = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gn)

TEXTS = HERE / "texts"

GPL3 = """                    GNU GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007

 Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>
 Everyone is permitted to copy and distribute verbatim copies
"""

LGPL21 = """                  GNU LESSER GENERAL PUBLIC LICENSE
                       Version 2.1, February 1999

 This license, the Lesser General Public License, applies to some
 specially designated software ... the ordinary GNU General Public License.
"""

AGPL3 = """                    GNU AFFERO GENERAL PUBLIC LICENSE
                       Version 3, 19 November 2007
"""

# AWS-LC's LICENSE (abridged): permissive terms, plus a note that a bundled
# library is dual-licensed and Amazon elects its BSD side, not the GPL.
AWS_LC = """AWS Libcrypto (AWS-LC)

New files from AWS-LC are made available under the Apache-2.0 license OR the ISC
license.

The Jitter Entropy library is dual-licensed under a BSD-style license
and the GNU General Public License Version 2. Amazon expressly elects
to distribute the package under the 3-Clause BSD License and NOT under
GNU General Public License Version 2.

                                 Apache License
                           Version 2.0, January 2004

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted
"""

MEMCHR_COPYING = """This project is dual-licensed under the Unlicense and MIT licenses.

You may use this code under the terms of either license.
"""


def mpl_text() -> str:
    return (TEXTS / "MPL-2.0.txt").read_text(encoding="utf-8")


class Classify(unittest.TestCase):
    def test_mpl_is_not_gpl(self):
        # MPL-2.0 §1.12 names the GNU GPL as a "Secondary License".
        self.assertIn("gnu general public license", mpl_text().lower())
        self.assertEqual(gn.classify(mpl_text()), "MPL-2.0")

    def test_a_mention_of_the_gpl_is_not_the_gpl(self):
        label = gn.classify(AWS_LC)
        self.assertNotIn("GPL", label)
        self.assertIn("Apache-2.0", label)

    def test_the_gnu_licences_are_still_recognised(self):
        self.assertEqual(gn.classify(GPL3), "GPL")
        self.assertEqual(gn.classify(LGPL21), "LGPL")
        self.assertEqual(gn.classify(AGPL3), "AGPL-3.0")


class Headings(unittest.TestCase):
    def package(self, name, spdx, text):
        return gn.Package(name, "1.0.0", spdx, None, files=[("LICENSE", text)])

    def headings(self, packages):
        out = gn.render("x", "blurb", "scope", packages)
        return [ln for ln in out.splitlines() if ln.startswith("### ")]

    def test_mpl_text_is_headed_mpl(self):
        heads = self.headings([self.package("uniffi", "MPL-2.0", mpl_text())])
        self.assertEqual(len(heads), 1)
        self.assertIn("MPL-2.0", heads[0])
        self.assertNotIn("GPL", heads[0])

    def test_an_unrecognised_text_takes_its_packages_declared_licence(self):
        heads = self.headings([self.package("memchr", "Unlicense OR MIT", MEMCHR_COPYING)])
        self.assertEqual(heads, ["### 1. Unlicense OR MIT — 1 package"])

    def test_unknown_stays_when_the_packages_disagree(self):
        heads = self.headings(
            [
                self.package("a", "MIT", MEMCHR_COPYING),
                self.package("b", "Apache-2.0", MEMCHR_COPYING),
            ]
        )
        self.assertEqual(heads, ["### 1. UNKNOWN — 2 packages"])

    def test_a_partly_unknown_declaration_is_not_borrowed(self):
        # A Go module's label joins its files' labels, so one with a NOTICE
        # reads "Apache-2.0 OR UNKNOWN": no better a heading than UNKNOWN.
        heads = self.headings([self.package("m", "Apache-2.0 OR UNKNOWN", MEMCHR_COPYING)])
        self.assertEqual(heads, ["### 1. UNKNOWN — 1 package"])


if __name__ == "__main__":
    unittest.main()
