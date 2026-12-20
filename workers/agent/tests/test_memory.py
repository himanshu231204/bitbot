"""Memory in the worker (issue #92): the model's recall tool, recap proposals
after a task, preferences, and Forget. The worker never stores anything; it
only proposes, and Electron main decides. Synthetic data only."""

from __future__ import annotations

import asyncio
import unittest

from bitbot_worker import protocol
from bitbot_worker.fake_live import FakeLiveSession

from .helpers import VALIDATOR, Harness, request

SCRIPT = {
    "turns": [
        {
            "match": ["draw the flow"],
            "events": [
                {"kind": "output_transcript", "text": "Drawing the flow.", "final": True},
                {
                    "kind": "tool_call",
                    "name": "draw_diagram",
                    "call_id": "c-draw",
                    "args": {
                        "diagram": {
                            "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                            "edges": [{"from": "a", "to": "b"}],
                        }
                    },
                },
                {"kind": "output_transcript", "text": "A goes to B.", "final": True},
                {"kind": "turn_complete"},
            ],
        },
        {
            "match": ["which browser"],
            "events": [
                {
                    "kind": "tool_call",
                    "name": "recall_memory",
                    "call_id": "c-recall",
                    "args": {"query": "which browser do I use"},
                },
                {"kind": "turn_complete", "delay_ms": 30},
            ],
        },
        {
            "match": ["empty recall"],
            "events": [
                {
                    "kind": "tool_call",
                    "name": "recall_memory",
                    "call_id": "c-empty",
                    "args": {"query": ""},
                },
                {"kind": "turn_complete", "delay_ms": 30},
            ],
        },
        {
            "match": ["i use brave"],
            "events": [
                {
                    "kind": "tool_call",
                    "name": "remember_preference",
                    "call_id": "c-pref",
                    "args": {"preference": "Uses Brave as the browser"},
                },
                {"kind": "output_transcript", "text": "Okay, noted.", "final": True},
                {"kind": "turn_complete"},
            ],
        },
        {
            "match": ["bad preference"],
            "events": [
                {
                    "kind": "tool_call",
                    "name": "remember_preference",
                    "call_id": "c-badpref",
                    "args": {"preference": 7},
                },
                {"kind": "turn_complete"},
            ],
        },
        {
            "match": ["slow task"],
            "events": [
                {"kind": "output_transcript", "text": "Working.", "final": True},
                {"kind": "turn_complete", "delay_ms": 300},
            ],
        },
    ]
}


def memory_context(enabled: bool, items=None):
    return protocol.make("memory_context", None, {"enabled": enabled, "items": items or []})


class MemoryTests(unittest.IsolatedAsyncioTestCase):
    def harness(self) -> Harness:
        return Harness(FakeLiveSession(SCRIPT))

    def assert_all_valid(self, harness: Harness) -> None:
        for message in harness.out:
            self.assertEqual([e.message for e in VALIDATOR.iter_errors(message)], [], message)

    def recaps(self, h: Harness, task_id: str):
        return h.of(task_id, "memory_recap")

    async def test_no_recap_while_memory_is_off(self):
        async with self.harness() as h:
            await h.send(request("t-1", "draw the flow"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await h.send(request("t-2", "draw the flow"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")
            await asyncio.sleep(0.05)
        self.assertEqual([m for m in h.out if m["type"] == "memory_recap"], [])

    async def test_recap_follows_complete_when_memory_is_on(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "draw the flow"))
            await h.wait_for(lambda m: m["type"] == "memory_recap")
        types = [m["type"] for m in h.of("t-1")]
        self.assertLess(types.index("complete"), types.index("memory_recap"))
        summary = self.recaps(h, "t-1")[0]["payload"]["summary"]
        self.assertIn("draw the flow", summary)
        self.assertIn("A goes to B.", summary)
        self.assertIn("diagram", summary.lower())
        self.assertLessEqual(len(summary), 600)
        self.assert_all_valid(h)

    async def test_recap_is_capped_and_one_line(self):
        long_text = "word " * 400
        script = {
            "turns": [
                {
                    "match": ["long"],
                    "events": [
                        {
                            "kind": "output_transcript",
                            "text": long_text + "\n\nsecond",
                            "final": True,
                        },
                        {"kind": "turn_complete"},
                    ],
                }
            ]
        }
        async with Harness(FakeLiveSession(script)) as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "long " + long_text))
            await h.wait_for(lambda m: m["type"] == "memory_recap")
        summary = self.recaps(h, "t-1")[0]["payload"]["summary"]
        self.assertLessEqual(len(summary), 600)
        self.assertNotIn("\n", summary)
        self.assert_all_valid(h)

    async def test_partial_transcripts_use_the_latest_text(self):
        script = {
            "turns": [
                {
                    "match": ["hello"],
                    "events": [
                        {"kind": "output_transcript", "text": "Hel", "final": False},
                        {"kind": "output_transcript", "text": "Hello there", "final": False},
                        {"kind": "output_transcript", "text": "Hello there", "final": True},
                        {"kind": "turn_complete"},
                    ],
                }
            ]
        }
        async with Harness(FakeLiveSession(script)) as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "hello"))
            await h.wait_for(lambda m: m["type"] == "memory_recap")
        summary = self.recaps(h, "t-1")[0]["payload"]["summary"]
        self.assertEqual(summary.count("Hello there"), 1)
        self.assertNotIn("Hel ", summary)

    async def test_a_stopped_task_proposes_nothing(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "slow task"))
            await h.send(protocol.make("cancel", "t-1", {"reason": "stop"}))
            await asyncio.sleep(0.4)
        self.assertEqual([m for m in h.out if m["type"] == "memory_recap"], [])

    async def test_recall_memory_becomes_a_request_for_main(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "which browser"))
            message = await h.wait_for(lambda m: m["type"] == "recall_memory")
            self.assertEqual(
                message["payload"], {"call_id": "c-recall", "query": "which browser do I use"}
            )
            self.assertEqual(message["task_id"], "t-1")
            await h.send(
                protocol.make(
                    "tool_result", "t-1", {"call_id": "c-recall", "ok": True, "detail": "x"}
                )
            )
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.session.tool_results[0][:3], ("c-recall", True, "x"))
        self.assert_all_valid(h)

    async def test_recall_with_an_empty_query_is_refused(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "empty recall"))
            await h.wait_for(lambda m: m["type"] == "error")
        self.assertEqual(h.of("t-1", "recall_memory"), [])
        self.assertEqual(h.of("t-1", "error")[0]["payload"]["code"], "invalid_arguments")
        self.assertFalse(h.session.tool_results[0][1])
        self.assert_all_valid(h)

    async def test_remember_preference_proposes_it_to_main(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "i use brave"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        proposals = [m["payload"] for m in self.recaps(h, "t-1")]
        self.assertIn({"preferences": ["Uses Brave as the browser"]}, proposals)
        self.assertTrue(h.session.tool_results[0][1])
        self.assert_all_valid(h)

    async def test_remember_preference_is_refused_while_memory_is_off(self):
        async with self.harness() as h:
            await h.send(request("t-1", "i use brave"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        self.assertEqual([m for m in h.out if m["type"] == "memory_recap"], [])
        self.assertFalse(h.session.tool_results[0][1])
        self.assertIn("off", h.session.tool_results[0][2].lower())

    async def test_a_bad_preference_is_refused(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "bad preference"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        self.assertEqual(
            [m["payload"] for m in self.recaps(h, "t-1") if "preferences" in m["payload"]], []
        )
        self.assertFalse(h.session.tool_results[0][1])
        self.assert_all_valid(h)

    async def test_session_gets_the_memory_context(self):
        items = [{"kind": "preference", "text": "Uses Brave"}]
        async with self.harness() as h:
            await h.send(memory_context(True, items))
            await h.send(memory_context(False))
        self.assertEqual(h.session.memory_contexts, [(True, items), (False, [])])

    async def test_turning_memory_off_stops_recaps(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(memory_context(False))
            await h.send(request("t-1", "draw the flow"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        self.assertEqual([m for m in h.out if m["type"] == "memory_recap"], [])

    async def test_forget_clears_the_session_memory(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(protocol.make("memory_forget", None, {}))
        self.assertEqual(h.session.forgets, 1)

    async def test_forget_drops_the_recap_in_progress(self):
        async with self.harness() as h:
            await h.send(memory_context(True))
            await h.send(request("t-1", "slow task"))
            await h.send(protocol.make("memory_forget", None, {}))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        self.assertEqual([m for m in h.out if m["type"] == "memory_recap"], [])


class MemoryProtocolTests(unittest.TestCase):
    def line(self, type_, task_id, payload):
        return protocol.encode(protocol.make(type_, task_id, payload))

    def test_accepts_memory_context_and_forget(self):
        ok = self.line(
            "memory_context", None, {"enabled": True, "items": [{"kind": "recap", "text": "x"}]}
        )
        self.assertEqual(protocol.decode(ok)["type"], "memory_context")
        self.assertEqual(
            protocol.decode(self.line("memory_forget", None, {}))["type"], "memory_forget"
        )

    def test_rejects_a_task_id_on_session_messages(self):
        with self.assertRaises(protocol.MalformedMessage):
            protocol.decode(self.line("memory_context", "t-1", {"enabled": True, "items": []}))
        with self.assertRaises(protocol.MalformedMessage):
            protocol.decode(self.line("memory_forget", "t-1", {}))

    def test_rejects_a_bad_memory_context(self):
        for payload in (
            {"items": []},
            {"enabled": "yes", "items": []},
            {"enabled": True, "items": "x"},
            {"enabled": True, "items": [{"kind": "recap"}]},
            {"enabled": True, "items": [{"kind": "other", "text": "x"}]},
            {"enabled": True, "items": [{"kind": "recap", "text": ""}]},
        ):
            with self.assertRaises(protocol.MalformedMessage, msg=str(payload)):
                protocol.decode(self.line("memory_context", None, payload))


if __name__ == "__main__":
    unittest.main()
