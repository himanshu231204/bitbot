import json
import unittest

from bitbot_worker.diagram import diagram_problems

from .helpers import FIXTURES


class DiagramTests(unittest.TestCase):
    def test_shared_fixtures(self):
        basic = json.loads((FIXTURES / "diagram-basic.json").read_text(encoding="utf-8"))
        broken = json.loads((FIXTURES / "diagram-invalid-edge.json").read_text(encoding="utf-8"))
        self.assertEqual(diagram_problems(basic), [])
        self.assertEqual(len(diagram_problems(broken)), 1)

    def test_duplicate_ids(self):
        d = {"nodes": [{"id": "a", "label": "A"}, {"id": "a", "label": "B"}], "edges": []}
        self.assertEqual(diagram_problems(d), ["node id 'a' is used more than once"])

    def test_shape_errors(self):
        self.assertEqual(diagram_problems(None), ["diagram must be an object"])
        self.assertTrue(diagram_problems({"nodes": [], "edges": [], "x": 1}))
        self.assertTrue(diagram_problems({"nodes": [{"id": "", "label": "A"}], "edges": []}))
        self.assertTrue(diagram_problems({"nodes": [{"id": "a", "label": 3}], "edges": []}))
        self.assertTrue(
            diagram_problems({"nodes": [{"id": "a", "label": "A"}], "edges": [{"from": "a"}]})
        )


if __name__ == "__main__":
    unittest.main()
