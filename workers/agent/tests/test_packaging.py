"""The built worker package must include every Python package in bitbot_worker."""

from __future__ import annotations

import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PackagingTest(unittest.TestCase):
    def test_every_package_is_listed_in_pyproject(self):
        listed = set(
            tomllib.loads((ROOT / "pyproject.toml").read_text())["tool"]["setuptools"]["packages"]
        )
        found = {
            ".".join(init.parent.relative_to(ROOT).parts)
            for init in (ROOT / "bitbot_worker").rglob("__init__.py")
        }
        self.assertEqual(listed, found)


if __name__ == "__main__":
    unittest.main()
