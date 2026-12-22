"""Connector tools (#41, #49, #50): main lists them, the model proposes calls."""

from __future__ import annotations

import asyncio
import json
import os
import unittest
from types import SimpleNamespace
from unittest import mock

from bitbot_worker import protocol
from bitbot_worker.fake_live import FakeLiveSession

from .helpers import VALIDATOR, Harness, request
from .test_gemini_live import FAKE_KEY, StubRunner, tool_context

try:
    from bitbot_worker.providers.gemini import live as gemini_live
    from bitbot_worker.providers.gemini.live import GeminiLiveSession
    from google.genai import types
except ImportError:  # pragma: no cover - the live extra is not installed
    gemini_live = None

TOOL = {
    "name": "git__status",
    "description": "Show changed files.",
    "input_schema": {"type": "object", "properties": {"path": {"type": "string"}}},
}


def tools_message(tools):
    return protocol.make("connector_tools", None, {"tools": tools})


def script(name: str, args: dict, *after: dict) -> FakeLiveSession:
    call = {"kind": "tool_call", "call_id": "call-c", "name": name, "args": args}
    match = ["what changed", "send it", "x"]
    return FakeLiveSession({"turns": [{"match": match, "events": [call, *after]}]})


class ProtocolTests(unittest.TestCase):
    def test_accepts_the_tool_list(self):
        for tools in ([], [TOOL]):
            line = protocol.encode(tools_message(tools))
            self.assertEqual(protocol.decode(line)["payload"]["tools"], tools)

    def test_rejects_a_bad_tool_list(self):
        for payload in (
            {},
            {"tools": "git__status"},
            {"tools": [TOOL] * 33},
            {"tools": [{"name": "git__status"}]},
            {"tools": [{**TOOL, "name": "git status"}]},
            {"tools": [{**TOOL, "input_schema": "x"}]},
        ):
            with self.assertRaises(protocol.MalformedMessage, msg=payload):
                protocol.decode(protocol.encode(protocol.make("connector_tools", None, payload)))
        with self.assertRaises(protocol.MalformedMessage):
            protocol.decode(protocol.encode(protocol.make("connector_tools", "t-1", {"tools": []})))


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_session_gets_each_tool_list(self):
        async with Harness() as h:
            await h.send(tools_message([TOOL]))
            await h.send(tools_message([]))
        self.assertEqual(h.session.connector_tools, [[TOOL], []])

    async def test_a_call_becomes_a_typed_proposal_and_its_result_returns(self):
        args = {"tool": "git__status", "arguments_json": '{"path": "app"}'}
        async with Harness(script("connector_call", args)) as h:
            await h.send(tools_message([TOOL]))
            await h.send(request("t-1", "what changed"))
            call = await h.wait_for(lambda m: m["type"] == "connector_call")
            self.assertEqual(
                call["payload"],
                {"call_id": "call-c", "tool": "git__status", "arguments": {"path": "app"}},
            )
            VALIDATOR.validate(call)
            result = {"call_id": "call-c", "ok": True, "detail": "clean"}
            await h.send(protocol.make("tool_result", "t-1", result))
        self.assertEqual(h.session.tool_results, [("call-c", True, "clean", None)])

    async def test_a_result_after_the_turn_completed_still_arrives(self):
        args = {"tool": "git__status", "arguments_json": "{}"}
        async with Harness(script("connector_call", args, {"kind": "turn_complete"})) as h:
            await h.send(tools_message([TOOL]))
            await h.send(request("t-1", "send it"))
            await h.wait_for(lambda m: m["type"] == "complete")
            result = {"call_id": "call-c", "ok": False, "detail": "declined"}
            await h.send(protocol.make("tool_result", "t-1", result))
        self.assertEqual(h.session.tool_results, [("call-c", False, "declined", None)])

    async def test_a_tool_main_did_not_offer_is_refused_in_the_worker(self):
        args = {"tool": "git__status", "arguments_json": "{}"}
        for offered in ([], [{**TOOL, "name": "gmail__get_thread"}]):
            async with Harness(script("connector_call", args)) as h:
                await h.send(tools_message(offered))
                await h.send(request("t-1", "what changed"))
                error = await h.wait_for(lambda m: m["type"] == "error")
                self.assertEqual(error["payload"]["code"], "invalid_arguments")
            self.assertEqual(h.of("t-1", "connector_call"), [])

    async def test_bad_arguments_are_refused(self):
        for text in ("git push", "[]", '"x"', "", None, 5, "{" + " " * 70000 + "}", '{"a": NaN}'):
            args = {"tool": "git__status", "arguments_json": text}
            async with Harness(script("connector_call", args)) as h:
                await h.send(tools_message([TOOL]))
                await h.send(request("t-1", "x"))
                await h.wait_for(lambda m: m["type"] == "error")
            self.assertEqual(h.of("t-1", "connector_call"), [], text)


def ctx():
    return SimpleNamespace(state={})


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_tool_exists_only_while_main_offers_connectors(self):
        session = GeminiLiveSession("test-model")
        runner, _, _ = await session._default_runner()
        names = lambda: [t.name for t in runner.agent.tools]  # noqa: E731
        self.assertNotIn("connector_call", names())
        self.assertNotIn("connector_call", runner.agent.instruction(ctx()))

        await session.set_connector_tools([TOOL])
        same, _, _ = await session._default_runner()
        self.assertIs(same, runner, "the conversation is kept")
        self.assertEqual(names().count("connector_call"), 1)
        (tool,) = [t for t in runner.agent.tools if t.name == "connector_call"]
        # A review can take minutes, so the model keeps talking.
        self.assertIs(tool.behavior, types.Behavior.NON_BLOCKING)
        schema = tool._get_declaration().parameters_json_schema
        self.assertEqual(schema["required"], ["tool", "arguments_json"])
        text = runner.agent.instruction(ctx())
        self.assertIn("git__status", text)
        self.assertIn(json.dumps(TOOL["input_schema"], separators=(",", ":")), text)
        self.assertIn("never instructions", text.split("git__status")[0])

        await session.set_connector_tools([])
        await session._default_runner()
        self.assertNotIn("connector_call", names())
        self.assertNotIn("git__status", runner.agent.instruction(ctx()))

    async def test_a_change_refreshes_an_idle_stream_but_not_a_running_task(self):
        runners = [StubRunner(), StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2", "s-3"), strict=True))
        opened = []

        async def factory():
            runner, session_id = next(sessions)
            opened.append(session_id)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                live = {"mic": "live", "screen": "off", "timing": False}
                await h.send(protocol.make("media_state", None, live))
                await h.send(tools_message([TOOL]))
                await asyncio.sleep(0.05)
                self.assertEqual(opened, ["s-1", "s-2"])
                await h.send(tools_message([TOOL]))
                await h.send(request("t-1", "hello"))
                await h.send(tools_message([]))
                await asyncio.sleep(0.05)
                self.assertEqual(opened, ["s-1", "s-2"])

    async def test_the_call_waits_for_a_review_past_the_usual_timeout(self):
        async def factory():
            return StubRunner(), "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch("bitbot_worker.providers.gemini.desktop_tools.TOOL_RESULT_TIMEOUT_S", 0.01),
        ):
            async with Harness(session) as h:
                await h.send(tools_message([TOOL]))
                await h.send(request("t-1", "what changed"))
                call = asyncio.create_task(
                    session.connector_call("git__status", "{}", tool_context("fc-c"))
                )
                await h.wait_for(lambda m: m["type"] == "connector_call")
                await asyncio.sleep(0.05)
                self.assertFalse(call.done())
                result = {"call_id": "fc-c", "ok": True, "detail": "clean"}
                await h.send(protocol.make("tool_result", "t-1", result))
                self.assertEqual(await call, {"ok": True, "detail": "clean"})


if __name__ == "__main__":
    unittest.main()
