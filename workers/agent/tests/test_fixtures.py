"""The shared message fixtures that the Node tests also check."""

import json
import unittest

from .helpers import FIXTURES, SCHEMA_DIR, VALIDATOR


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

    def test_every_message_type_has_a_valid_and_an_invalid_fixture(self):
        schema = json.loads((SCHEMA_DIR / "message.v0.schema.json").read_text(encoding="utf-8"))
        valid = json.loads((FIXTURES / "messages" / "valid.json").read_text(encoding="utf-8"))
        invalid = json.loads((FIXTURES / "messages" / "invalid.json").read_text(encoding="utf-8"))
        valid_types = {m["type"] for m in valid}
        invalid_types = {c["message"]["type"] for c in invalid}
        for type_ in schema["properties"]["type"]["enum"]:
            self.assertIn(type_, valid_types, f"no valid fixture for {type_}")
            self.assertIn(type_, invalid_types, f"no invalid fixture for {type_}")


if __name__ == "__main__":
    unittest.main()
