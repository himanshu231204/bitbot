"""The shared message fixtures that the Node tests also check."""

import json
import unittest

from .helpers import FIXTURES, VALIDATOR


class MessageFixtureTests(unittest.TestCase):
    def test_valid_messages_pass(self):
        for message in json.loads(
            (FIXTURES / "messages" / "valid.json").read_text(encoding="utf-8")
        ):
            self.assertEqual([e.message for e in VALIDATOR.iter_errors(message)], [], message)

    def test_invalid_messages_fail(self):
        for case in json.loads(
            (FIXTURES / "messages" / "invalid.json").read_text(encoding="utf-8")
        ):
            self.assertFalse(VALIDATOR.is_valid(case["message"]), case["why"])


if __name__ == "__main__":
    unittest.main()
