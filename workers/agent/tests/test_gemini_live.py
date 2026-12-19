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

from bitbot_worker import protocol

from .helpers import Harness, request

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


def audio_event(pcm: bytes):
    return event(
        content=types.Content(
            role="model",
            parts=[types.Part(inline_data=types.Blob(data=pcm, mime_type="audio/pcm;rate=24000"))],
        )
    )


class StubRunner:
    """Records run_live arguments and streams events the test pushes."""

    def __init__(self, *, deliver_on_cancel=False):
        self.calls = []
        self.events: asyncio.Queue = asyncio.Queue()
        self.deliver_on_cancel = deliver_on_cancel
        self.closed = asyncio.Event()

    def run_live(self, **kwargs):
        self.calls.append(kwargs)

        async def stream():
            try:
                while True:
                    try:
                        item = await self.events.get()
                    except asyncio.CancelledError:
                        if not self.deliver_on_cancel:
                            raise
                        # Simulate one final delivery during stream teardown.
                        yield await self.events.get()
                        return
                    if item is None:
                        return
                    if isinstance(item, BaseException):
                        raise item
                    yield item
            finally:
                self.closed.set()

        return stream()


def tool_context(call_id: str, session_id: str = "s-1"):
    return SimpleNamespace(function_call_id=call_id, session=SimpleNamespace(id=session_id))


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiLiveWorkerTest(unittest.IsolatedAsyncioTestCase):
    async def test_stop_then_start_drops_old_speech_tool_and_completion(self):
        await self.assert_old_output_dropped(complete_before_stop=False)

    async def test_stop_after_completion_still_isolates_the_next_task(self):
        await self.assert_old_output_dropped(complete_before_stop=True)

    async def test_queued_failure_from_retired_stream_does_not_end_the_next_task(self):
        old, new = StubRunner(), StubRunner()
        sessions = iter(((old, "s-1"), (new, "s-2")))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                await h.send(request("a", "first task"))
                # Wake the old reader first so it queues the failure before the
                # worker retires its stream and handles the next request.
                old.events.put_nowait(ConnectionError("old stream closed"))
                h._lines.put_nowait(
                    protocol.encode(protocol.make("cancel", "a", {"reason": "stop"}))
                )
                h._lines.put_nowait(protocol.encode(request("b", "second task")))
                await h.wait_for(lambda m: m["task_id"] == "b")
                await new.events.put(event(turn_complete=True))
                await new.events.put(None)
                outcome = await h.wait_for(lambda m: m["type"] in {"error", "complete"})
                self.assertEqual((outcome["type"], outcome["task_id"]), ("complete", "b"))

    async def assert_old_output_dropped(self, *, complete_before_stop):
        runners = [StubRunner(deliver_on_cancel=True), StubRunner()]
        old, new = runners
        sessions = iter(zip(runners, ("s-1", "s-2"), strict=True))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                await h.send(request("a", "first task"))
                await h.worker.on_frame_image("f-1", b"latest frame")
                await old.events.put(audio_event(b"\x01" * 960))
                await old.events.put(
                    event(output_transcription=types.Transcription(text="A started."))
                )
                await h.wait_for(lambda m: m["payload"].get("text") == "A started.")
                if complete_before_stop:
                    await old.events.put(event(turn_complete=True))
                    await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "a")

                await h.send(protocol.make("cancel", "a", {"reason": "stop"}))
                self.assertEqual(len(h.of("a", "cancel_ack")), 1)
                await h.worker.on_audio(b"\x00" * 3200)
                await h.send(request("b", "second task"))
                await h.send(protocol.make("cancel", "a", {"reason": "stop"}))
                await old.events.put(
                    event(
                        content=audio_event(b"\x02" * 480).content,
                        output_transcription=types.Transcription(text=" A late.", finished=True),
                        turn_complete=True,
                    )
                )
                result = await asyncio.wait_for(
                    session.draw_diagram([{"id": "old", "label": "Old"}], [], tool_context("old")),
                    timeout=2,
                )
                self.assertFalse(result["ok"])
                await asyncio.wait_for(old.closed.wait(), timeout=2)
                self.assertEqual(len(new.calls), 1)
                frame, text = queued(session)
                self.assertEqual(frame.blob.data, b"latest frame")
                self.assertEqual(text.content.parts[0].text, "second task")
                self.assertEqual(h.worker.active_task, "b")

                proposal = asyncio.create_task(
                    session.draw_diagram(
                        [{"id": "new", "label": "New"}], [], tool_context("new", "s-2")
                    )
                )
                self.addAsyncCleanup(cancel_task, proposal)
                offered = await h.wait_for(lambda m: m["type"] == "diagram_proposal")
                self.assertEqual(offered["payload"]["based_on_frame_id"], "f-1")
                await h.send(protocol.make("tool_result", "b", {"call_id": "new", "ok": True}))
                self.assertTrue((await asyncio.wait_for(proposal, 2))["ok"])
                await new.events.put(audio_event(b"\x03" * 1920))
                await new.events.put(
                    event(
                        output_transcription=types.Transcription(text="B finished.", finished=True)
                    )
                )
                await new.events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "b")
                await new.events.put(None)

        self.assertEqual(
            {
                "audio": h.audio_out,
                "b_proposals": [m["payload"]["call_id"] for m in h.of("b", "diagram_proposal")],
                "b_speech": [m["payload"]["text"] for m in h.of("b", "speech")],
                "b_completions": len(h.of("b", "complete")),
            },
            {
                "audio": [("a", 960), ("b", 1920)],
                "b_proposals": ["new"],
                "b_speech": ["B finished."],
                "b_completions": 1,
            },
        )


async def cancel_task(task):
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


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
                tool_context("fc-1"),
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

    async def test_stop_answers_pending_call_without_waiting_for_turn_complete(self):
        await self.session.start_turn(1, "a")
        old = asyncio.create_task(self.session.draw_diagram([], [], tool_context("old")))
        await self.next_events(1)
        await self.session.interrupt(1)
        self.assertEqual((await asyncio.wait_for(old, 1))["ok"], False)

    async def test_unanswered_call_times_out(self):
        await self.session.start_turn(1, "draw")
        with mock.patch.object(gemini_live, "TOOL_RESULT_TIMEOUT_S", 0.02):
            result = await self.session.draw_diagram([], [], tool_context("slow"))
            self.assertEqual(result, {"ok": False, "detail": "the desktop did not answer in time"})

    async def test_read_screen_returns_main_answer_with_its_snapshot(self):
        await self.session.start_turn(3, "where")
        await self.session.send_frame_image("f-8", b"x")
        call = asyncio.create_task(self.session.read_screen(tool_context("fc-r")))
        (ask,) = await self.next_events(1)
        self.assertEqual(
            (ask.kind, ask.name, ask.call_id, ask.frame_id),
            ("tool_call", "read_screen", "fc-r", "f-8"),
        )
        await self.session.send_tool_result("fc-r", True, "[e2] MenuItem", "s-4")
        self.assertEqual(
            await asyncio.wait_for(call, 1),
            {"ok": True, "detail": "[e2] MenuItem", "snapshot_id": "s-4"},
        )

    async def test_read_screen_gives_up_sooner_than_other_tools(self):
        await self.session.start_turn(1, "where")
        with mock.patch.object(gemini_live, "READ_SCREEN_TIMEOUT_S", 0.02):
            result = await self.session.read_screen(tool_context("slow-read"))
        self.assertEqual(result, {"ok": False, "detail": "the desktop did not answer in time"})

    async def test_show_annotation_and_clear_become_tool_calls(self):
        await self.session.start_turn(2, "point")
        point = asyncio.create_task(
            self.session.show_annotation("s-4", "e2", "File menu", tool_context("fc-p"))
        )
        clear = asyncio.create_task(self.session.clear_annotations(tool_context("fc-c")))
        first, second = await self.next_events(2)
        self.assertEqual(
            (first.name, first.args),
            ("show_annotation", {"snapshot_id": "s-4", "ref": "e2", "label": "File menu"}),
        )
        self.assertEqual((second.name, second.args), ("clear_annotations", {}))
        await self.session.send_tool_result("fc-p", True, "shown")
        await self.session.send_tool_result("fc-c", True, "")
        self.assertEqual((await point)["ok"], True)
        self.assertEqual((await clear)["ok"], True)


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiLiveSetupTest(unittest.IsolatedAsyncioTestCase):
    async def test_missing_api_key_fails_before_connecting(self):
        factory = mock.AsyncMock()
        session = GeminiLiveSession(runner_factory=factory)
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "no Gemini API key"):
                await session.start()
        factory.assert_not_called()

    async def test_open_stream_closes_queue_when_run_live_fails(self):
        queues = []

        class BrokenRunner:
            def run_live(self, **kwargs):
                queues.append(kwargs["live_request_queue"])
                raise RuntimeError("run_live failed")

        async def factory():
            return BrokenRunner(), "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            with self.assertRaisesRegex(RuntimeError, "run_live failed"):
                await session.start()
        self.assertEqual(len(queues), 1)
        self.assertTrue(queues[0]._queue.get_nowait().close)

    async def test_default_runner_declares_a_non_blocking_diagram_tool(self):
        session = GeminiLiveSession("test-model")
        runner, user_id, session_id = await session._default_runner()
        agent = runner.agent
        self.assertEqual(agent.model, "test-model")
        tools = {tool.name: tool for tool in agent.tools}
        self.assertEqual(
            set(tools), {"draw_diagram", "read_screen", "show_annotation", "clear_annotations"}
        )
        # ADK's live guide: a quick lookup blocks so the model waits for the
        # tree; proposals run in the background so speech keeps flowing.
        self.assertIs(tools["read_screen"].behavior, types.Behavior.BLOCKING)
        for name in ("draw_diagram", "show_annotation", "clear_annotations"):
            self.assertIs(tools[name].behavior, types.Behavior.NON_BLOCKING, name)
        for tool in tools.values():
            schema = tool._get_declaration().parameters_json_schema or {}
            self.assertNotIn("tool_context", schema.get("properties", {}), tool.name)
        tool = tools["draw_diagram"]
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
        (tool,) = [t for t in runner.agent.tools if t.name == "draw_diagram"]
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
