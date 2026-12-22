"""The shared message fixtures that the Node tests also check."""

import json
import unittest

from bitbot_worker import protocol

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

    def test_the_worker_accepts_only_the_messages_the_desktop_sends(self):
        for message in json.loads(
            (FIXTURES / "messages" / "valid.json").read_text(encoding="utf-8")
        ):
            line = protocol.encode(message)
            if message["type"] in protocol.DESKTOP_TYPES:
                self.assertEqual(protocol.decode(line), message)
            else:  # a proposal or an observation travelling the wrong way
                with self.assertRaises(protocol.MalformedMessage, msg=message["type"]):
                    protocol.decode(line)

    def test_malformed_control_messages_are_refused(self):
        control = {"takeover", "resume", "review_required"}
        cases = json.loads((FIXTURES / "messages" / "invalid.json").read_text(encoding="utf-8"))
        checked = [c for c in cases if c["message"]["type"] in control]
        self.assertGreaterEqual(len(checked), 10)
        for case in checked:
            with self.assertRaises(protocol.MalformedMessage, msg=case["why"]):
                protocol.decode(json.dumps(case["message"]))

    def test_review_kinds_match_the_schema(self):
        text = (SCHEMA_DIR / "message.v0.schema.json").read_text(encoding="utf-8")
        rule = next(
            r
            for r in json.loads(text)["allOf"]
            if r["if"]["properties"]["type"].get("const") == "review_required"
        )
        kinds = rule["then"]["properties"]["payload"]["properties"]["kind"]["enum"]
        self.assertEqual(set(kinds), protocol.REVIEW_KINDS)


if __name__ == "__main__":
    unittest.main()
