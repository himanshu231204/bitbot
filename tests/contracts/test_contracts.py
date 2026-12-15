"""Contract smoke tests for the Python worker side.

Uses only the standard library so CI needs no install. Both runtimes check the
same fixtures, as the implementation handoff in docs/design.md asks.
"""

import json
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
SCHEMA_DIR = ROOT / "packages" / "contracts" / "schema"
FIXTURES = ROOT / "tests" / "fixtures"


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def dangling_edges(diagram):
    ids = {n["id"] for n in diagram["nodes"]}
    return [e for e in diagram["edges"] if e["from"] not in ids or e["to"] not in ids]


class ContractTests(unittest.TestCase):
    def test_schemas_parse(self):
        files = sorted(SCHEMA_DIR.glob("*.schema.json"))
        self.assertGreaterEqual(len(files), 3)
        for f in files:
            self.assertIn("title", load(f), f.name)

    def test_valid_diagram(self):
        self.assertEqual(dangling_edges(load(FIXTURES / "diagram-basic.json")), [])

    def test_invalid_diagram_is_caught(self):
        self.assertEqual(len(dangling_edges(load(FIXTURES / "diagram-invalid-edge.json"))), 1)


if __name__ == "__main__":
    unittest.main()
