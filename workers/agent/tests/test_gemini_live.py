"""The Gemini Live adapter, with real ADK types and no network.

A stand-in runner replaces ADK's Runner, so no model is called and no API key
is used. Skipped when google-adk is not installed (requirements-live.txt).
"""

from __future__ import annotations

import asyncio
import os
import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from bitbot_worker import gemini_live
    from bitbot_worker.gemini_live import GeminiLiveSession
    from google.adk.events import Event
    from google.genai import types
except ImportError:  # pragma: no cover - the live extra is not installed
    gemini_live = None

FAKE_KEY = {"GOOGLE_API_KEY": "test-key-not-real"}


def event(**fields):
    return Event(author="bitbot", **fields)


class StubRunner:
    """Records run_live arguments and streams events the test pushes."""

    def __init__(self):
        self.calls = []
        self.events: asyncio.Queue = asyncio.Queue()

    def run_live(self, **kwargs):
        self.calls.append(kwargs)

        async def stream():
            while True:
                item = await self.events.get()
                if item is None:
                    return
                if isinstance(item, BaseException):
                    raise item
                yield item

        return stream()


def queued(session):
    """Drain what the session sent to its LiveRequestQueue."""
    out = []
    while not session._queue._queue.empty():
        out.append(session._queue._queue.get_nowait())
    return out


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiLiveTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.runner = StubRunner()

        async def factory():
            return self.runner, "local-user", "s-1"

        self.session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await self.session.start()

    async def asyncTearDown(self):
        await self.runner.events.put(None)
        await self.session.close()

    async def next_events(self, n, timeout=2.0):
        out = []

        async def take():
            async for item in self.session.events():
                out.append(item)
                if len(out) == n:
                    return

        await asyncio.wait_for(take(), timeout)
        return out

    def test_run_config_streams_audio_and_keeps_long_sessions(self):
        config = self.runner.calls[0]["run_config"]
        self.assertEqual(config.streaming_mode.name, "BIDI")
        self.assertEqual(
            [types.Modality(m) for m in config.response_modalities], [types.Modality.AUDIO]
        )
        self.assertIsNotNone(config.session_resumption)
        self.assertIsNotNone(config.context_window_compression.sliding_window)
        self.assertFalse(config.save_live_blob)
        self.assertEqual(self.runner.calls[0]["session_id"], "s-1")

    async def test_text_turn_audio_and_frames_go_to_the_live_queue(self):
        await self.session.start_turn(1, "Mic se model tak ka flow draw karo")
        await self.session.send_audio(b"\x00" * 3200)
        await self.session.send_frame_image("f-1", b"\xff\xd8one")
        sent = queued(self.session)
        self.assertEqual(sent[0].content.parts[0].text, "Mic se model tak ka flow draw karo")
        self.assertEqual(sent[1].blob.mime_type, "audio/pcm;rate=16000")
        self.assertEqual(sent[2].blob.mime_type, "image/jpeg")
        self.assertEqual(self.session.model_frame_id, "f-1")

    async def test_voice_turn_sends_no_text(self):
        await self.session.start_turn(1, None)
        self.assertEqual(queued(self.session), [])

    async def test_frames_are_limited_to_one_per_interval_keeping_the_newest(self):
        with mock.patch.object(gemini_live, "FRAME_INTERVAL_S", 0.05):
            await self.session.send_frame_image("f-1", b"1")
            await self.session.send_frame_image("f-2", b"2")
            await self.session.send_frame_image("f-3", b"3")
            self.assertEqual([b.blob.data for b in queued(self.session)], [b"1"])
            self.assertEqual(self.session.model_frame_id, "f-1")
            await asyncio.sleep(0.1)
        self.assertEqual([b.blob.data for b in queued(self.session)], [b"3"])
        self.assertEqual(self.session.model_frame_id, "f-3")

    async def test_adk_events_become_worker_events(self):
        await self.session.start_turn(4, None)
        for item in [
            event(input_transcription=types.Transcription(text="mic se ", finished=False)),
            event(input_transcription=types.Transcription(text="model tak", finished=True)),
            event(output_transcription=types.Transcription(text="Yeh raha ", finished=False)),
            event(
                content=types.Content(
                    role="model",
                    parts=[
                        types.Part(
                            inline_data=types.Blob(
                                data=b"\x01" * 960, mime_type="audio/pcm;rate=24000"
                            )
                        )
                    ],
                )
            ),
            event(output_transcription=types.Transcription(text="flow.", finished=True)),
            event(interrupted=True),
            event(turn_complete=True),
        ]:
            await self.runner.events.put(item)
        got = await self.next_events(8)
        self.assertTrue(all(e.turn == 4 for e in got))
        self.assertEqual(
            [(e.kind, e.text, e.final) for e in got if e.kind != "audio"],
            [
                ("input_transcript", "mic se ", False),
                ("input_transcript", "mic se model tak", True),
                ("output_transcript", "Yeh raha ", False),
                ("output_transcript", "Yeh raha flow.", True),
                ("speech", "Yeh raha flow.", True),
                ("interrupted", "", True),
                ("turn_complete", "", True),
            ],
        )
        self.assertEqual([e.data for e in got if e.kind == "audio"], [b"\x01" * 960])

    async def test_session_error_surfaces_from_events(self):
        await self.runner.events.put(event(error_code="UNAVAILABLE", error_message="gone"))
        with self.assertRaises(RuntimeError):
            await self.next_events(1)

    async def test_stream_failure_surfaces_from_events(self):
        await self.runner.events.put(ConnectionError("socket closed"))
        with self.assertRaises(ConnectionError):
            await self.next_events(1)

    async def test_draw_diagram_waits_for_the_desktop_verdict(self):
        await self.session.start_turn(2, "draw")
        await self.session.send_frame_image("f-5", b"x")
        call = asyncio.create_task(
            self.session.draw_diagram(
                [gemini_live.DiagramNode(id="mic", label="Mic"), {"id": "model", "label": "Model"}],
                [gemini_live.DiagramEdge(source="mic", target="model", label="audio")],
                SimpleNamespace(function_call_id="fc-1"),
            )
        )
        (proposal,) = await self.next_events(1)
        self.assertEqual((proposal.kind, proposal.turn, proposal.call_id), ("tool_call", 2, "fc-1"))
        self.assertEqual(proposal.frame_id, "f-5")
        self.assertEqual(
            proposal.args["diagram"],
            {
                "nodes": [{"id": "mic", "label": "Mic"}, {"id": "model", "label": "Model"}],
                "edges": [{"from": "mic", "to": "model", "label": "audio"}],
            },
        )
        self.assertFalse(call.done())
        await self.session.send_tool_result("fc-1", True, "drawn")
        self.assertEqual(await asyncio.wait_for(call, 1), {"ok": True, "detail": "drawn"})

    async def test_stop_answers_the_stopped_turns_pending_calls_only(self):
        await self.session.start_turn(1, "a")
        old = asyncio.create_task(
            self.session.draw_diagram([], [], SimpleNamespace(function_call_id="old"))
        )
        await self.next_events(1)
        await self.session.start_turn(2, "b")
        new = asyncio.create_task(
            self.session.draw_diagram([], [], SimpleNamespace(function_call_id="new"))
        )
        await self.next_events(1)
        await self.session.interrupt(1)
        self.assertEqual((await asyncio.wait_for(old, 1))["ok"], False)
        self.assertFalse(new.done())
        await self.session.send_tool_result("new", True, "")
        self.assertTrue((await asyncio.wait_for(new, 1))["ok"])

    async def test_unanswered_call_times_out(self):
        with mock.patch.object(gemini_live, "TOOL_RESULT_TIMEOUT_S", 0.02):
            result = await self.session.draw_diagram(
                [], [], SimpleNamespace(function_call_id="slow")
            )
        self.assertFalse(result["ok"])


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiLiveSetupTest(unittest.IsolatedAsyncioTestCase):
    async def test_missing_api_key_fails_before_connecting(self):
        factory = mock.AsyncMock()
        session = GeminiLiveSession(runner_factory=factory)
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "no Gemini API key"):
                await session.start()
        factory.assert_not_called()

    async def test_default_runner_declares_a_non_blocking_diagram_tool(self):
        session = GeminiLiveSession("test-model")
        runner, user_id, session_id = await session._default_runner()
        agent = runner.agent
        self.assertEqual(agent.model, "test-model")
        (tool,) = agent.tools
        self.assertEqual(tool.name, "draw_diagram")
        self.assertIs(tool.behavior, types.Behavior.NON_BLOCKING)
        schema = tool._get_declaration().parameters_json_schema
        self.assertEqual(schema["required"], ["nodes", "edges"])
        self.assertNotIn("tool_context", schema["properties"])
        found = await runner.session_service.get_session(
            app_name="bitbot", user_id=user_id, session_id=session_id
        )
        self.assertIsNotNone(found)

    async def test_tool_arguments_from_the_model_convert_to_bitbot_diagrams(self):
        session = GeminiLiveSession("test-model")
        runner, _, _ = await session._default_runner()
        (tool,) = runner.agent.tools
        args = tool._preprocess_args(
            {
                "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                "edges": [{"source": "a", "target": "b"}],
            }
        )
        self.assertEqual(
            gemini_live.diagram_from_args(args["nodes"], args["edges"]),
            {
                "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                "edges": [{"from": "a", "to": "b"}],
            },
        )


if __name__ == "__main__":
    unittest.main()
