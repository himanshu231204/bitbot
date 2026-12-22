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

from .helpers import VALIDATOR, Harness, request

try:
    from bitbot_worker.providers.gemini import desktop_tools as gemini_desktop_tools
    from bitbot_worker.providers.gemini import live as gemini_live
    from bitbot_worker.providers.gemini import media as gemini_media
    from bitbot_worker.providers.gemini import tools as gemini_tools
    from bitbot_worker.providers.gemini.live import GeminiLiveSession
    from google.adk.agents.live_request_queue import LiveRequest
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
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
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
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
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
        with mock.patch.object(gemini_media, "FRAME_INTERVAL_S", 0.05):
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
                [
                    gemini_tools.DiagramNode(id="mic", label="Mic"),
                    {"id": "model", "label": "Model"},
                ],
                [gemini_tools.DiagramEdge(source="mic", target="model", label="audio")],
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
        with mock.patch.object(gemini_desktop_tools, "TOOL_RESULT_TIMEOUT_S", 0.02):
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
        with mock.patch.object(gemini_desktop_tools, "READ_SCREEN_TIMEOUT_S", 0.02):
            result = await self.session.read_screen(tool_context("slow-read"))
        self.assertEqual(result, {"ok": False, "detail": "the desktop did not answer in time"})

    async def test_takeover_reaches_the_model_with_the_next_tool_answer_not_as_a_new_turn(self):
        await self.session.start_turn(1, "click play")
        queued(self.session)
        call = asyncio.create_task(
            self.session.click_element("s", "e1", "Pause", tool_context("c"))
        )
        await self.next_events(1)
        await self.session.desktop_notice("takeover", {"source": "mouse"})
        # New user content would cut the model off, so nothing is sent on its own.
        self.assertEqual(queued(self.session), [])
        await self.session.send_tool_result("c", False, "You have control.")
        result = await asyncio.wait_for(call, 2)
        self.assertFalse(result["ok"])
        self.assertIn("took control", result["notice"])

    async def test_a_takeover_in_an_earlier_turn_is_not_told_in_the_next(self):
        await self.session.start_turn(1, "click play")
        await self.session.desktop_notice("takeover", {"source": "mouse"})
        self.session._adopted_voice_seq = self.session._voice_turn_seq = 7
        await self.session.start_turn(2, None)
        self.assertIsNone(self.session._notice)

    async def test_resume_tells_the_model_to_read_the_screen_again(self):
        await self.session.desktop_notice("resume", {})  # no turn: nobody to tell
        self.assertEqual(queued(self.session), [])
        await self.session.start_turn(1, "click play")
        queued(self.session)
        await self.session.desktop_notice("takeover", {"source": "mouse"})
        await self.session.desktop_notice("resume", {})
        (sent,) = queued(self.session)
        self.assertIn("read the screen again", sent.content.parts[0].text.lower())

    async def test_a_review_extends_the_wait_for_that_call_only(self):
        await self.session.start_turn(1, "send it")
        with mock.patch.object(gemini_desktop_tools, "TOOL_RESULT_TIMEOUT_S", 0.05):
            reviewed = asyncio.create_task(
                self.session.click_element("s", "e1", "Sent", tool_context("reviewed"))
            )
            other = asyncio.create_task(
                self.session.click_element("s", "e2", "Sent", tool_context("other"))
            )
            await self.next_events(2)
            review = {
                "call_id": "reviewed",
                "kind": "click_element",
                "summary": "Click",
                "countdown_ms": 1000,
            }
            await self.session.desktop_notice("review_required", review)
            timed_out = await asyncio.wait_for(other, 2)
            self.assertEqual(timed_out["detail"], "the desktop did not answer in time")
            await asyncio.sleep(0.1)
            await self.session.send_tool_result("reviewed", True, "Clicked.")
            self.assertTrue((await asyncio.wait_for(reviewed, 2))["ok"])

    async def test_edit_file_waits_for_the_confirmation_past_the_usual_timeout(self):
        # Main keeps its Apply/Discard dialog open for up to 120 s, so the worker
        # must not report "did not answer" while the user is still deciding.
        self.assertGreaterEqual(gemini_desktop_tools.EDIT_FILE_TIMEOUT_S, 150)
        await self.session.start_turn(1, "edit notes")
        with mock.patch.object(gemini_desktop_tools, "TOOL_RESULT_TIMEOUT_S", 0.02):
            call = asyncio.create_task(
                self.session.edit_file("notes.txt", "hi\n", tool_context("fc-edit"))
            )
            await asyncio.sleep(0.1)
            self.assertFalse(call.done(), "edit_file gave up while the dialog was open")
            await self.session.send_tool_result("fc-edit", True, "edited notes.txt")
            self.assertEqual(
                await asyncio.wait_for(call, 1), {"ok": True, "detail": "edited notes.txt"}
            )

    async def test_draw_on_screen_becomes_a_tool_call_in_contract_shape(self):
        await self.session.start_turn(2, "circle the run button")
        shapes = [
            gemini_tools.DrawShape(
                kind="ellipse", x=100, y=120, width=80, height=60, label="Run", color="red"
            ),
            gemini_tools.DrawShape(kind="arrow", x=300, y=300, x2=180, y2=160),
            gemini_tools.DrawShape(kind="stroke", points=[[1, 1], [5, 9]]),
            gemini_tools.DrawShape(kind="text", x=500, y=500, text="Step 1"),
        ]
        task = asyncio.create_task(
            self.session.draw_on_screen(shapes, "replace", tool_context("fc-d"))
        )
        (event,) = await self.next_events(1)
        self.assertEqual(event.name, "draw_on_screen")
        self.assertEqual(
            event.args,
            {
                "mode": "replace",
                "shapes": [
                    {
                        "kind": "ellipse",
                        "at": [100, 120],
                        "size": [80, 60],
                        "color": "red",
                        "label": "Run",
                    },
                    {"kind": "arrow", "from": [300, 300], "to": [180, 160], "color": "mint"},
                    {"kind": "stroke", "points": [[1, 1], [5, 9]], "color": "mint"},
                    {"kind": "text", "at": [500, 500], "text": "Step 1", "color": "mint"},
                ],
            },
        )
        await self.session.send_tool_result("fc-d", True, "")
        self.assertEqual((await task)["ok"], True)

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

    async def test_click_element_becomes_a_tool_call(self):
        await self.session.start_turn(2, "click turn on")
        task = asyncio.create_task(
            self.session.click_element("s-4", "e2", "Turn off", tool_context("fc-clk"))
        )
        (event,) = await self.next_events(1)
        self.assertEqual(
            (event.name, event.args),
            (
                "click_element",
                {"snapshot_id": "s-4", "ref": "e2", "expect_name": "Turn off"},
            ),
        )
        await self.session.send_tool_result("fc-clk", True, "Clicked.")
        self.assertEqual(await asyncio.wait_for(task, 1), {"ok": True, "detail": "Clicked."})

    async def test_desktop_input_correlates_result(self):
        await self.session.start_turn(2, "type test")
        value = {"kind": "type_text", "text": "hello"}
        task = asyncio.create_task(
            self.session.desktop_input(
                "s-4", gemini_tools.DesktopInput(**value), tool_context("fc-input")
            )
        )
        (event,) = await self.next_events(1)
        self.assertEqual(
            (event.name, event.args), ("desktop_input", {"snapshot_id": "s-4", "input": value})
        )
        await self.session.send_tool_result("fc-input", False, "Dispatched, not verified.")
        self.assertEqual(
            await asyncio.wait_for(task, 1), {"ok": False, "detail": "Dispatched, not verified."}
        )

    async def test_semantic_control_correlates_result(self):
        await self.session.start_turn(2, "check option")
        value = {"kind": "control", "ref": "e2", "state": "checked"}
        task = asyncio.create_task(
            self.session.desktop_input(
                "s-4", gemini_tools.DesktopInput(**value), tool_context("fc-control")
            )
        )
        (event,) = await self.next_events(1)
        self.assertEqual(
            (event.name, event.args), ("desktop_input", {"snapshot_id": "s-4", "input": value})
        )
        await self.session.send_tool_result("fc-control", True, "State verified.")
        self.assertEqual(await asyncio.wait_for(task, 1), {"ok": True, "detail": "State verified."})

    def test_desktop_input_model_does_not_coerce_or_discard_invalid_fields(self):
        for invalid in (
            {"kind": "scroll", "direction": "down", "pages": True},
            {"kind": "scroll", "direction": "down", "pages": "1"},
            {"kind": "type_text", "text": "hello", "unexpected": "field"},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                gemini_tools.DesktopInput(**invalid)

    async def test_general_desktop_tool_correlates_observation(self):
        await self.session.start_turn(2, "observe desktop")
        value = {"kind": "observe"}
        task = asyncio.create_task(
            self.session.desktop_action(
                "", gemini_tools.DesktopAction(**value), tool_context("fc-desktop")
            )
        )
        (event,) = await self.next_events(1)
        self.assertEqual(
            (event.name, event.args), ("desktop_action", {"snapshot_id": "", "action": value})
        )
        await self.session.send_tool_result("fc-desktop", True, "Observed.")
        self.assertEqual(await asyncio.wait_for(task, 1), {"ok": True, "detail": "Observed."})

    async def test_browser_tool_correlates_result(self):
        await self.session.start_turn(2, "open example")
        call = asyncio.create_task(
            self.session.browser_navigate("https://example.com/", tool_context("fc-web"))
        )
        (ask,) = await self.next_events(1)
        self.assertEqual(
            (ask.name, ask.args), ("browser_navigate", {"url": "https://example.com/"})
        )
        await self.session.send_tool_result("fc-web", True, "Loaded")
        self.assertEqual(await asyncio.wait_for(call, 1), {"ok": True, "detail": "Loaded"})

    async def test_open_app_proposal_reaches_ask_desktop_and_returns_desktop_result(self):
        await self.session.start_turn(2, "open notepad")
        call = asyncio.create_task(self.session.open_app("Notepad", tool_context("fc-o")))
        (ask,) = await self.next_events(1)
        self.assertEqual((ask.kind, ask.name, ask.call_id), ("tool_call", "open_app", "fc-o"))
        self.assertEqual(ask.args, {"app": "Notepad"})
        await self.session.send_tool_result("fc-o", True, "launched")
        self.assertEqual(await asyncio.wait_for(call, 1), {"ok": True, "detail": "launched"})

    async def test_edit_file_proposal_reaches_ask_desktop_and_returns_desktop_result(self):
        await self.session.start_turn(3, "edit notes")
        call = asyncio.create_task(
            self.session.edit_file("notes.txt", "hello\n", tool_context("fc-e"))
        )
        (ask,) = await self.next_events(1)
        self.assertEqual((ask.kind, ask.name, ask.call_id), ("tool_call", "edit_file", "fc-e"))
        self.assertEqual(ask.args, {"path": "notes.txt", "content": "hello\n"})
        await self.session.send_tool_result("fc-e", True, "saved")
        self.assertEqual(await asyncio.wait_for(call, 1), {"ok": True, "detail": "saved"})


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
            set(tools),
            {
                "draw_diagram",
                "read_screen",
                "show_annotation",
                "clear_annotations",
                "click_element",
                "desktop_input",
                "browser_navigate",
                "browser_read_page",
                "browser_action",
                "desktop_action",
                "draw_on_screen",
                "recall_memory",
                "remember_preference",
                "open_app",
                "edit_file",
            },
        )
        # ADK's live guide: a quick lookup blocks so the model waits for the
        # tree; proposals run in the background so speech keeps flowing.
        self.assertIs(tools["read_screen"].behavior, types.Behavior.BLOCKING)
        self.assertIs(tools["recall_memory"].behavior, types.Behavior.BLOCKING)
        # A click waits for main's verified or not-confirmed answer.
        self.assertIs(tools["click_element"].behavior, types.Behavior.BLOCKING)
        self.assertIs(tools["desktop_input"].behavior, types.Behavior.BLOCKING)
        self.assertIs(tools["browser_navigate"].behavior, types.Behavior.BLOCKING)
        self.assertIs(tools["browser_read_page"].behavior, types.Behavior.BLOCKING)
        self.assertIs(tools["desktop_action"].behavior, types.Behavior.BLOCKING)
        for name in (
            "draw_diagram",
            "show_annotation",
            "clear_annotations",
            "draw_on_screen",
            "remember_preference",
            "open_app",
            "edit_file",
        ):
            self.assertIs(tools[name].behavior, types.Behavior.NON_BLOCKING, name)
        for tool in tools.values():
            schema = tool._get_declaration().parameters_json_schema or {}
            self.assertNotIn("tool_context", schema.get("properties", {}), tool.name)
        tool = tools["draw_diagram"]
        schema = tool._get_declaration().parameters_json_schema
        self.assertEqual(schema["required"], ["nodes", "edges"])
        self.assertNotIn("tool_context", schema["properties"])
        tool = tools["open_app"]
        schema = tool._get_declaration().parameters_json_schema
        self.assertEqual(schema["required"], ["app"])
        self.assertNotIn("tool_context", schema["properties"])
        tool = tools["edit_file"]
        schema = tool._get_declaration().parameters_json_schema
        self.assertEqual(schema["required"], ["path", "content"])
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
            gemini_tools.diagram_from_args(args["nodes"], args["edges"]),
            {
                "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                "edges": [{"from": "a", "to": "b"}],
            },
        )


def make_frame_msg(frame_id: str, captured_at_ms: float) -> dict:
    return protocol.make(
        "frame",
        None,
        {
            "frame_id": frame_id,
            "captured_at_ms": captured_at_ms,
            "displays": [
                {
                    "display_id": "d1",
                    "bounds": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                    "scale_factor": 1.25,
                }
            ],
        },
    )


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiLiveContinuousSessionTest(unittest.IsolatedAsyncioTestCase):
    def assert_all_valid(self, harness: Harness) -> None:
        for message in harness.out:
            errors = [e.message for e in VALIDATOR.iter_errors(message)]
            self.assertEqual(errors, [], message)

    async def test_concurrent_audio_frames_and_voice_turns_on_one_session(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_media, "FRAME_INTERVAL_S", 0.02),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make(
                        "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                    )
                )
                await h.worker.on_audio(b"\x00" * 3200)
                await h.send(make_frame_msg("f-1", 1000.0))
                await h.worker.on_frame_image("f-1", b"\xff\xd8f1")
                self.assertEqual(session._latest_frame.frame_id, "f-1")
                self.assertEqual(session._latest_frame.captured_at_ms, 1000.0)
                self.assertEqual(session._latest_frame.displays[0]["display_id"], "d1")

                # First spoken turn starts without any typed request or start_turn.
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Draw first", finished=True))
                )
                vt1 = await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1
                )
                self.assertEqual(vt1["payload"]["reason"], "speech")
                await h.send(
                    protocol.make("request", "t-1", {"input": {"kind": "voice", "turn_seq": 1}})
                )
                await h.wait_for(
                    lambda m: (
                        m["type"] == "transcript"
                        and m["task_id"] == "t-1"
                        and m["payload"]["role"] == "user"
                    )
                )
                await runner.events.put(audio_event(b"\x01" * 960))
                call1 = asyncio.create_task(
                    session.draw_diagram(
                        [gemini_tools.DiagramNode(id="a", label="A")],
                        [],
                        tool_context("fc-1", "s-1"),
                    )
                )
                self.addAsyncCleanup(cancel_task, call1)
                prop1 = await h.wait_for(
                    lambda m: m["type"] == "diagram_proposal" and m["task_id"] == "t-1"
                )
                self.assertEqual(prop1["payload"]["based_on_frame_id"], "f-1")
                await h.send(protocol.make("tool_result", "t-1", {"call_id": "fc-1", "ok": True}))
                self.assertTrue((await asyncio.wait_for(call1, 2))["ok"])
                await runner.events.put(
                    event(
                        output_transcription=types.Transcription(text="First done.", finished=True)
                    )
                )
                await runner.events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-1")

                # Window changes: image arrives before metadata for f-2.
                await asyncio.sleep(0.03)
                await h.worker.on_frame_image("f-2", b"\xff\xd8f2")
                await h.send(make_frame_msg("f-2", 2000.0))
                self.assertEqual(session._latest_frame.frame_id, "f-2")
                self.assertEqual(session._latest_frame.captured_at_ms, 2000.0)
                self.assertEqual(session._latest_frame.displays[0]["scale_factor"], 1.25)

                # Second spoken turn on the exact same session references f-2.
                await runner.events.put(
                    event(
                        input_transcription=types.Transcription(text="Draw second", finished=True)
                    )
                )
                vt2 = await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 2
                )
                self.assertEqual(vt2["payload"]["reason"], "speech")
                await h.send(
                    protocol.make("request", "t-2", {"input": {"kind": "voice", "turn_seq": 2}})
                )
                await h.wait_for(
                    lambda m: (
                        m["type"] == "transcript"
                        and m["task_id"] == "t-2"
                        and m["payload"]["role"] == "user"
                    )
                )
                call2 = asyncio.create_task(
                    session.draw_diagram(
                        [gemini_tools.DiagramNode(id="b", label="B")],
                        [],
                        tool_context("fc-2", "s-1"),
                    )
                )
                self.addAsyncCleanup(cancel_task, call2)
                prop2 = await h.wait_for(
                    lambda m: m["type"] == "diagram_proposal" and m["task_id"] == "t-2"
                )
                self.assertEqual(prop2["payload"]["based_on_frame_id"], "f-2")
                await h.send(protocol.make("tool_result", "t-2", {"call_id": "fc-2", "ok": True}))
                self.assertTrue((await asyncio.wait_for(call2, 2))["ok"])
                await runner.events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")

                # Barge-in during model response emits reason="barge_in".
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Explain", finished=True))
                )
                await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 3
                )
                await h.send(
                    protocol.make("request", "t-3", {"input": {"kind": "voice", "turn_seq": 3}})
                )
                await runner.events.put(audio_event(b"\x02" * 480))
                await runner.events.put(event(interrupted=True))
                await h.wait_for(lambda m: m["type"] == "interrupted" and m["task_id"] == "t-3")
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Wait stop", finished=True))
                )
                vt4 = await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 4
                )
                self.assertEqual(vt4["payload"]["reason"], "barge_in")
                self.assertEqual(vt4["payload"]["interrupted_task_id"], "t-3")
                await h.send(protocol.make("cancel", "t-3", {"reason": "barge_in"}))
                await h.send(
                    protocol.make("request", "t-4", {"input": {"kind": "voice", "turn_seq": 4}})
                )
                await runner.events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-4")
                await runner.events.put(None)

        self.assertEqual(len(runner.calls), 1)
        t1_stages = [m["payload"]["stage"] for m in h.of("t-1", "timing")]
        for stage in (
            "turn_start",
            "speech_end",
            "first_response",
            "first_audio",
            "first_tool_call",
        ):
            self.assertIn(stage, t1_stages)
        self.assert_all_valid(h)

    async def test_slow_provider_queue_bounds_audio_and_keeps_newest_frame(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession(
            "test-model",
            runner_factory=factory,
            max_audio_chunks=3,
            max_provider_queue=4,
        )
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_media, "FRAME_INTERVAL_S", 0.02),
        ):
            await session.start()
            try:
                await session.set_media_state("live", "active", timing=True)
                # Fill provider queue up to max_provider_queue.
                for idx in range(4):
                    session._queue._queue.put_nowait(
                        LiveRequest(
                            content=types.Content(role="user", parts=[types.Part(text=f"q-{idx}")])
                        )
                    )

                for idx in range(6):
                    await session.send_audio(bytes([idx]) * 160)

                await session.send_frame(make_frame_msg("f-1", 100.0)["payload"])
                await session.send_frame_image("f-1", b"\xff\xd8f1")
                await session.send_frame(make_frame_msg("f-2", 200.0)["payload"])
                await session.send_frame_image("f-2", b"\xff\xd8f2")
                await session.send_frame_image("f-3", b"\xff\xd8f3")
                await session.send_frame(make_frame_msg("f-3", 300.0)["payload"])

                self.assertEqual(len(session._audio_queue), 3)
                self.assertEqual([bytes(c)[0] for c in session._audio_queue], [3, 4, 5])

                # Drain dummy items so sender task flushes bounded audio + newest frame f-3.
                drained_dummies = queued(session)
                self.assertEqual(len(drained_dummies), 4)
                await asyncio.sleep(0.06)

                sent = queued(session)
                audio_blobs = [
                    r.blob.data for r in sent if r.blob and r.blob.mime_type.startswith("audio/")
                ]
                frame_blobs = [
                    r.blob.data for r in sent if r.blob and r.blob.mime_type == "image/jpeg"
                ]
                self.assertEqual([b[0] for b in audio_blobs], [3, 4, 5])
                self.assertEqual(frame_blobs, [b"\xff\xd8f3"])
                self.assertEqual(session.model_frame_id, "f-3")
                self.assertEqual(session._latest_frame.captured_at_ms, 300.0)

                await runner.events.put(None)
                await session.close()
                emitted = [item async for item in session.events()]
                statuses = [(e.status_event, e.reason) for e in emitted if e.kind == "media_status"]
                self.assertIn(("audio_dropped", "backpressure"), statuses)
                self.assertIn(("discontinuity", "backpressure"), statuses)
                self.assertIn(("frame_dropped", "backpressure"), statuses)
            finally:
                await runner.events.put(None)
                await session.close()

    async def test_mute_purges_queued_audio_and_sends_audio_stream_end_while_screen_continues(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_media, "FRAME_INTERVAL_S", 0.02),
        ):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                await session.send_audio(b"\x01" * 320)
                await session.send_audio(b"\x02" * 320)
                await session.send_frame_image("f-1", b"\xff\xd8f1")
                # Also simulate a chunk sitting in _audio_queue.
                session._audio_queue.append(b"\x03" * 320)

                await session.set_media_state("muted", "active")
                self.assertEqual(len(session._audio_queue), 0)

                # Subsequent audio is ignored while muted, but subsequent frames still send.
                await session.send_audio(b"\x04" * 320)
                await asyncio.sleep(0.03)
                await session.send_frame_image("f-2", b"\xff\xd8f2")

                sent = queued(session)
                audio_blobs = [r for r in sent if r.blob and r.blob.mime_type.startswith("audio/")]
                frame_blobs = [
                    r.blob.data for r in sent if r.blob and r.blob.mime_type == "image/jpeg"
                ]
                stream_ends = [r for r in sent if r.audio_stream_end]
                self.assertEqual(audio_blobs, [])
                self.assertEqual(len(stream_ends), 1)
                self.assertEqual(frame_blobs, [b"\xff\xd8f1", b"\xff\xd8f2"])

                await runner.events.put(None)
                await session.close()
                emitted = [e async for e in session.events()]
                discontinuities = [
                    e
                    for e in emitted
                    if e.kind == "media_status" and e.status_event == "discontinuity"
                ]
                self.assertTrue(any(e.reason == "mute" and e.count == 3 for e in discontinuities))
            finally:
                await runner.events.put(None)
                await session.close()

    async def test_pause_sharing_clears_latest_frame_and_cancels_flush_while_mic_continues(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                await session.send_frame_image("f-1", b"\xff\xd8f1")
                await session.send_frame_image("f-2", b"\xff\xd8f2")
                flush_task = session._frame_flush
                self.assertIsNotNone(flush_task)
                assert flush_task is not None
                self.assertFalse(flush_task.done())
                self.assertIsNotNone(session._latest_frame)

                await session.set_media_state("live", "paused")
                self.assertIsNone(session._latest_frame)
                self.assertIsNone(session.model_frame_id)
                self.assertTrue(flush_task.cancelled())
                self.assertIsNone(session._frame_flush)

                # Ignored while paused, while audio continues flowing.
                await session.send_frame(make_frame_msg("f-stale", 500.0)["payload"])
                await session.send_frame_image("f-stale", b"\xff\xd8stale")
                self.assertIsNone(session._latest_frame)
                await session.send_audio(b"\x05" * 320)

                sent = queued(session)
                self.assertEqual(
                    [r.blob.mime_type for r in sent],
                    ["audio/pcm;rate=16000"],
                )
            finally:
                await runner.events.put(None)
                await session.close()

    async def test_stop_retires_stream_with_unaccepted_tool_first_barge_in(self):
        first, second = StubRunner(), StubRunner()
        sessions = iter([(first, "s-1"), (second, "s-2")])

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await h.send(request("a", "first task"))
                await first.events.put(event(interrupted=True))
                await h.wait_for(lambda m: m["type"] == "interrupted")
                read = asyncio.create_task(session.read_screen(tool_context("fc-read", "s-1")))
                self.addAsyncCleanup(cancel_task, read)
                proposal = await h.wait_for(lambda m: m["type"] == "voice_turn")
                self.assertEqual(proposal["payload"]["interrupted_task_id"], "a")
                await h.send(protocol.make("cancel", "a", {"reason": "stop"}))
                self.assertFalse((await asyncio.wait_for(read, 2))["ok"])
                self.assertEqual(len(second.calls), 1)
                await second.events.put(None)

    async def test_stop_rearms_stream_when_live_media_is_active(self):
        runners = [StubRunner(deliver_on_cancel=True), StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2", "s-3"), strict=True))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await h.worker.on_frame_image("f-1", b"\xff\xd8f1")
                await runners[0].events.put(
                    event(input_transcription=types.Transcription(text="Turn a", finished=True))
                )
                await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1
                )
                await h.send(
                    protocol.make("request", "a", {"input": {"kind": "voice", "turn_seq": 1}})
                )
                await h.wait_for(lambda m: m["type"] == "transcript" and m["task_id"] == "a")
                # Queue pre-Stop audio and pending tool call, then Stop.
                await h.worker.on_audio(b"\x09" * 320)
                old_call = asyncio.create_task(
                    session.draw_diagram([], [], tool_context("fc-old", "s-1"))
                )
                await h.wait_for(lambda m: m["type"] == "diagram_proposal" and m["task_id"] == "a")

                await h.send(protocol.make("cancel", "a", {"reason": "stop"}))
                self.assertEqual(len(h.of("a", "cancel_ack")), 1)
                self.assertFalse((await asyncio.wait_for(old_call, 2))["ok"])

                # Late event from old stream is dropped and old stream closes.
                await runners[0].events.put(
                    event(output_transcription=types.Transcription(text="Late", finished=True))
                )
                await asyncio.wait_for(runners[0].closed.wait(), timeout=2)
                self.assertEqual(
                    [m for m in h.of("a", "transcript") if m["payload"]["role"] == "model"],
                    [],
                )

                # New listening stream opens immediately with pre-Stop audio purged and latest frame primed.
                self.assertEqual(len(runners[1].calls), 1)
                primed = queued(session)
                self.assertEqual(len(primed), 1)
                self.assertEqual(primed[0].blob.mime_type, "image/jpeg")
                self.assertEqual(primed[0].blob.data, b"\xff\xd8f1")

                # Next spoken input works on re-armed stream without typing.
                await runners[1].events.put(
                    event(input_transcription=types.Transcription(text="After stop", finished=True))
                )
                vt2 = await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 2
                )
                await h.send(
                    protocol.make("request", "b", {"input": {"kind": "voice", "turn_seq": 2}})
                )
                await runners[1].events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "b")

                # When screen is paused on Stop, re-armed stream does not prime any frame.
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "paused"})
                )
                await h.send(protocol.make("cancel", "b", {"reason": "stop"}))
                await asyncio.wait_for(runners[1].closed.wait(), timeout=2)
                self.assertEqual(len(runners[2].calls), 1)
                self.assertEqual(queued(session), [])
                await runners[2].events.put(None)

        self.assertEqual(vt2["payload"]["reason"], "speech")
        self.assert_all_valid(h)

    async def test_reconnect_on_go_away_and_stream_drop_honors_consent_and_discards_buffered_media(
        self,
    ):
        # 1) GoAway with resumption handle + paused screen + pending tool call + buffered audio
        runners = [StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2"), strict=True))

        async def factory1():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory1)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make(
                        "media_state", None, {"mic": "live", "screen": "paused", "timing": True}
                    )
                )
                await h.send(request("t-1", "Keep going"))
                await h.wait_for(lambda m: m["type"] == "transcript" and m["task_id"] == "t-1")
                pending_call = asyncio.create_task(
                    session.draw_diagram([], [], tool_context("fc-go", "s-1"))
                )
                await h.wait_for(
                    lambda m: m["type"] == "diagram_proposal" and m["task_id"] == "t-1"
                )

                # Buffer pre-disconnect audio on old queue before go_away.
                await session.send_audio(b"\x07" * 320)
                await runners[0].events.put(
                    event(
                        live_session_resumption_update=types.LiveServerSessionResumptionUpdate(
                            new_handle="h-1", resumable=True
                        )
                    )
                )
                await runners[0].events.put(event(go_away=types.LiveServerGoAway(time_left="5s")))
                await h.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                self.assertFalse((await asyncio.wait_for(pending_call, 2))["ok"])
                self.assertEqual(len(runners[1].calls), 1)
                self.assertEqual(runners[1].calls[0]["run_config"].session_resumption.handle, "h-1")
                # Pre-disconnect buffered audio is never replayed, and paused screen stays paused.
                self.assertEqual(queued(session), [])
                await session.send_frame_image("f-ignored", b"\xff\xd8nope")
                self.assertEqual(queued(session), [])
                await runners[1].events.put(event(turn_complete=True))
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-1")
                await runners[1].events.put(None)

        statuses = [m["payload"] for m in h.of(None, "media_status")]
        self.assertIn({"event": "discontinuity", "count": 1, "reason": "reconnect"}, statuses)
        self.assertIn({"event": "reconnecting", "count": 1, "reason": "go_away"}, statuses)
        self.assertIn({"event": "reconnected", "count": 0}, statuses)
        timing_stages = [m["payload"]["stage"] for m in h.of(None, "timing")]
        self.assertIn("reconnect_start", timing_stages)
        self.assertIn("reconnect_done", timing_stages)
        self.assert_all_valid(h)

        # 2) Recoverable ConnectionError with screen="active" discards pre-disconnect audio & frame
        r_drop = [StubRunner(), StubRunner()]
        s_drop = iter(zip(r_drop, ("d-1", "d-2"), strict=True))

        async def factory2():
            runner, session_id = next(s_drop)
            return runner, "local-user", session_id

        session2 = GeminiLiveSession("test-model", runner_factory=factory2, max_reconnects=2)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session2) as h2:
                await h2.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await session2.send_frame_image("f-pre", b"\xff\xd8pre")
                await session2.send_audio(b"\x08" * 320)
                await r_drop[0].events.put(ConnectionError("socket reset"))
                await h2.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                self.assertEqual(queued(session2), [])
                self.assertIsNone(session2._latest_frame)
                await r_drop[1].events.put(None)

        statuses2 = [m["payload"] for m in h2.of(None, "media_status")]
        self.assertIn({"event": "discontinuity", "count": 2, "reason": "reconnect"}, statuses2)
        self.assertIn({"event": "reconnecting", "count": 1, "reason": "stream_error"}, statuses2)
        self.assertIn({"event": "reconnected", "count": 0}, statuses2)

        # 3) Exhausting max_reconnects surfaces session_failed cleanly
        r_exhaust = [StubRunner(), StubRunner(), StubRunner()]
        s_exhaust = iter(zip(r_exhaust, ("e-1", "e-2", "e-3"), strict=True))

        async def factory3():
            runner, session_id = next(s_exhaust)
            return runner, "local-user", session_id

        session3 = GeminiLiveSession("test-model", runner_factory=factory3, max_reconnects=1)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session3) as h3:
                await h3.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await r_exhaust[0].events.put(ConnectionError("drop-1"))
                await h3.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                await r_exhaust[1].events.put(ConnectionError("drop-2"))
                err = await h3.wait_for(lambda m: m["type"] == "error")
                self.assertEqual(err["payload"]["code"], "session_failed")
                self.assertFalse(err["payload"]["recoverable"])

        # 4) PermissionError surfaces session_failed immediately without retrying
        r_perm = [StubRunner(), StubRunner()]
        s_perm = iter(zip(r_perm, ("p-1", "p-2"), strict=True))

        async def factory4():
            runner, session_id = next(s_perm)
            return runner, "local-user", session_id

        session4 = GeminiLiveSession("test-model", runner_factory=factory4, max_reconnects=3)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session4) as h4:
                await h4.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await r_perm[0].events.put(PermissionError("bad key"))
                err = await h4.wait_for(lambda m: m["type"] == "error")
                self.assertEqual(err["payload"]["code"], "session_failed")
                self.assertFalse(err["payload"]["recoverable"])
                self.assertEqual(len(r_perm[1].calls), 0)

    async def test_read_screen_and_pointing_work_in_a_live_voice_turn(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await h.worker.on_frame_image("f-1", b"\xff\xd8f1")
                await runner.events.put(
                    event(
                        input_transcription=types.Transcription(
                            text="Where is the File menu", finished=True
                        )
                    )
                )
                await h.wait_for(lambda m: m["type"] == "voice_turn")
                await h.send(
                    protocol.make("request", "t-1", {"input": {"kind": "voice", "turn_seq": 1}})
                )

                read = asyncio.create_task(session.read_screen(tool_context("fc-read", "s-1")))
                self.addAsyncCleanup(cancel_task, read)
                ask = await h.wait_for(lambda m: m["type"] == "read_screen")
                self.assertEqual(ask["task_id"], "t-1")
                self.assertEqual(ask["payload"]["call_id"], "fc-read")
                await h.send(
                    protocol.make(
                        "tool_result",
                        "t-1",
                        {
                            "call_id": "fc-read",
                            "ok": True,
                            "detail": "[e2] MenuItem",
                            "snapshot_id": "s-9",
                        },
                    )
                )
                self.assertEqual(
                    await asyncio.wait_for(read, 2),
                    {"ok": True, "detail": "[e2] MenuItem", "snapshot_id": "s-9"},
                )

                point = asyncio.create_task(
                    session.show_annotation("s-9", "e2", "File menu", tool_context("fc-pt", "s-1"))
                )
                self.addAsyncCleanup(cancel_task, point)
                proposal = await h.wait_for(lambda m: m["type"] == "show_annotation")
                self.assertEqual(proposal["task_id"], "t-1")
                self.assertEqual(proposal["payload"]["target"], {"ref": "e2"})
                self.assertEqual(proposal["payload"]["snapshot_id"], "s-9")
                await h.send(protocol.make("tool_result", "t-1", {"call_id": "fc-pt", "ok": False}))
                self.assertFalse((await asyncio.wait_for(point, 2))["ok"])
                await runner.events.put(None)

    async def test_draw_diagram_rejects_none_session_id_when_stream_unavailable(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_desktop_tools, "TOOL_RESULT_TIMEOUT_S", 0.05),
        ):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                session._interrupted_turn = 1

                # 1) Simulate reconnect in progress where _session_id is cleared.
                session._reconnecting = True
                session._session_id = None
                res_reconnecting = await session.draw_diagram(
                    [], [], SimpleNamespace(function_call_id="fc-1", session=None)
                )
                self.assertFalse(res_reconnecting["ok"])
                self.assertIsNone(session._voice_turn_seq)
                self.assertEqual(session._interrupted_turn, 1)

                # 2) Even if _reconnecting is False and _session_id is None, missing session id fails.
                session._reconnecting = False
                res_no_session = await session.draw_diagram(
                    [],
                    [],
                    SimpleNamespace(function_call_id="fc-2", session=SimpleNamespace(id=None)),
                )
                self.assertFalse(res_no_session["ok"])
                self.assertIsNone(session._voice_turn_seq)

                # 3) After close(), missing session id is rejected and does not open a voice turn.
                await runner.events.put(None)
                await session.close()
                res_closed = await session.draw_diagram(
                    [], [], SimpleNamespace(function_call_id="fc-3", session=None)
                )
                self.assertFalse(res_closed["ok"])
                self.assertIsNone(session._voice_turn_seq)
            finally:
                await runner.events.put(None)
                await session.close()

    async def test_reconnect_clears_stale_voice_turn_barge_in_and_timing_state(self):
        runners = [StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2"), strict=True))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make(
                        "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                    )
                )
                # Open an unauthorized voice turn and leave barge-in/adopted/timing flags dirty.
                await runners[0].events.put(
                    event(
                        input_transcription=types.Transcription(text="Before drop", finished=True)
                    )
                )
                await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1
                )
                session.prepare_voice_turn(1)
                session._interrupted_turn = 1
                session._turn_first_response_sent = True
                session._turn_first_audio_sent = True
                session._turn_speech_end_sent = True

                await runners[0].events.put(event(go_away=types.LiveServerGoAway(time_left="5s")))
                await h.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                self.assertIsNone(session._voice_turn_seq)
                self.assertIsNone(session._adopted_voice_seq)
                self.assertIsNone(session._interrupted_turn)
                self.assertFalse(session._turn_first_response_sent)
                self.assertFalse(session._turn_first_audio_sent)
                self.assertFalse(session._turn_speech_end_sent)

                # Post-reconnect speech starts a clean voice turn with reason="speech".
                await runners[1].events.put(
                    event(input_transcription=types.Transcription(text="After drop", finished=True))
                )
                vt2 = await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 2
                )
                self.assertEqual(vt2["payload"]["reason"], "speech")
                await h.send(
                    protocol.make("request", "t-2", {"input": {"kind": "voice", "turn_seq": 2}})
                )
                t2_user = await h.wait_for(
                    lambda m: (
                        m["type"] == "transcript"
                        and m["task_id"] == "t-2"
                        and m["payload"]["role"] == "user"
                    )
                )
                self.assertEqual(t2_user["payload"]["text"], "After drop")
                t2_stages = [m["payload"]["stage"] for m in h.of("t-2", "timing")]
                self.assertIn("turn_start", t2_stages)
                self.assertIn("speech_end", t2_stages)
                await h.send(protocol.make("media_state", None, {"mic": "off", "screen": "off"}))
                await runners[1].events.put(None)
        self.assertEqual(h.of(None, "error"), [])

    async def test_concurrent_interrupt_and_start_turn_open_only_one_stream(self):
        runners = [StubRunner(), StubRunner(), StubRunner()]
        session_ids = iter(("s-1", "s-2", "s-3"))
        call_count = 0
        second_started = asyncio.Event()
        allow_second = asyncio.Event()

        async def factory():
            nonlocal call_count
            idx = call_count
            call_count += 1
            sid = next(session_ids)
            if idx == 1:
                second_started.set()
                await allow_second.wait()
            return runners[idx], "local-user", sid

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                await session.start_turn(1, "first")
                await session.send_frame_image("f-1", b"\xff\xd8f1")

                interrupt_task = asyncio.create_task(session.interrupt(1))
                await asyncio.wait_for(second_started.wait(), timeout=2)

                # While interrupt() awaits runner_factory(), start_turn() runs concurrently.
                start_task = asyncio.create_task(session.start_turn(2, "second"))
                await asyncio.sleep(0.02)
                allow_second.set()

                await asyncio.wait_for(asyncio.gather(interrupt_task, start_task), timeout=2)
                self.assertEqual(call_count, 2)
                self.assertEqual(len(runners[1].calls), 1)
                self.assertEqual(len(runners[2].calls), 0)

                sent = queued(session)
                self.assertEqual([r.blob.data for r in sent if r.blob], [b"\xff\xd8f1"])
                self.assertEqual([r.content.parts[0].text for r in sent if r.content], ["second"])
            finally:
                allow_second.set()
                for r in runners:
                    await r.events.put(None)
                await session.close()

    async def test_start_turn_does_not_adopt_stale_voice_turn_seq(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                # Open voice turn 1, then advance directly to voice turn 2 (e.g. barge-in).
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Turn 1", finished=True))
                )
                await runner.events.put(event(interrupted=True))
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Turn 2", finished=False))
                )
                # Wait for _read to process all three events.
                for _ in range(50):
                    if session._voice_turn_seq == 2:
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(session._voice_turn_seq, 2)

                # Stale authorization for turn_seq=1 must not steal events from turn_seq=2.
                session.prepare_voice_turn(1)
                await session.start_turn(1, None)
                self.assertIsNone(session._turn)
                self.assertEqual(session._voice_turn_seq, 2)

                emitted = session.translate(
                    event(input_transcription=types.Transcription(text=" more", finished=True))
                )
                transcripts = [e for e in emitted if e.kind == "input_transcript"]
                self.assertEqual(len(transcripts), 1)
                self.assertEqual((transcripts[0].turn, transcripts[0].turn_seq), (0, 2))
                self.assertEqual(transcripts[0].text, "Turn 2 more")
            finally:
                await runner.events.put(None)
                await session.close()

    async def test_stop_clears_resumption_handle_on_rearm_and_next_start_turn(self):
        # 1) Stop with live media active re-arms immediately without old resumption handle.
        r1 = [StubRunner(), StubRunner()]
        s1 = iter(zip(r1, ("s-1", "s-2"), strict=True))

        async def factory1():
            runner, session_id = next(s1)
            return runner, "local-user", session_id

        session1 = GeminiLiveSession("test-model", runner_factory=factory1)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await session1.start()
            try:
                await session1.set_media_state("live", "active")
                await session1.start_turn(1, "first")
                await r1[0].events.put(
                    event(
                        live_session_resumption_update=types.LiveServerSessionResumptionUpdate(
                            new_handle="h-stop", resumable=True
                        )
                    )
                )
                for _ in range(50):
                    if session1._resumption_handle == "h-stop":
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(session1._resumption_handle, "h-stop")

                await session1.interrupt(1)
                self.assertIsNone(session1._resumption_handle)
                self.assertEqual(len(r1[1].calls), 1)
                self.assertIsNone(r1[1].calls[0]["run_config"].session_resumption.handle)
            finally:
                for r in r1:
                    await r.events.put(None)
                await session1.close()

        # 2) Stop while paused/muted does not pass old resumption handle on next start_turn.
        r2 = [StubRunner(), StubRunner()]
        s2 = iter(zip(r2, ("p-1", "p-2"), strict=True))

        async def factory2():
            runner, session_id = next(s2)
            return runner, "local-user", session_id

        session2 = GeminiLiveSession("test-model", runner_factory=factory2)
        with mock.patch.dict(os.environ, FAKE_KEY):
            await session2.start()
            try:
                await session2.set_media_state("muted", "paused")
                await session2.start_turn(1, "first")
                await r2[0].events.put(
                    event(
                        live_session_resumption_update=types.LiveServerSessionResumptionUpdate(
                            new_handle="h-paused", resumable=True
                        )
                    )
                )
                for _ in range(50):
                    if session2._resumption_handle == "h-paused":
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(session2._resumption_handle, "h-paused")

                await session2.interrupt(1)
                self.assertIsNone(session2._resumption_handle)
                self.assertEqual(len(r2[1].calls), 0)

                await session2.start_turn(2, "second")
                self.assertEqual(len(r2[1].calls), 1)
                self.assertIsNone(r2[1].calls[0]["run_config"].session_resumption.handle)
            finally:
                for r in r2:
                    await r.events.put(None)
                await session2.close()

    async def test_concurrent_start_turn_during_reconnect_does_not_wedge_reconnecting(self):
        runners = [StubRunner(), StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2", "s-3"), strict=True))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        entered_yield = asyncio.Event()
        release_yield = asyncio.Event()
        orig_events_put = session._events.put

        async def paused_events_put(item):
            if (
                getattr(item, "kind", None) == "media_status"
                and item.status_event == "reconnecting"
            ):
                entered_yield.set()
                await release_yield.wait()
            await orig_events_put(item)

        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
            mock.patch.object(session._events, "put", side_effect=paused_events_put),
        ):
            await session.start()
            try:
                await session.set_media_state("live", "active")
                await runners[0].events.put(event(go_away=types.LiveServerGoAway(time_left="5s")))
                await asyncio.wait_for(entered_yield.wait(), timeout=2)
                self.assertTrue(session._reconnecting)
                self.assertIsNone(session._queue)

                # start_turn() arrives during reconnect's yield and opens the replacement stream.
                await session.start_turn(1, "after go_away")
                self.assertIsNotNone(session._queue)
                release_yield.set()
                # Let _handle_reconnect finish its early exit.
                for _ in range(50):
                    if runners[0].closed.is_set():
                        break
                    await asyncio.sleep(0.01)
                await asyncio.sleep(0.02)

                self.assertFalse(session._reconnecting)
                # Audio and draw_diagram must still work on the replacement stream.
                await session.send_audio(b"\x01" * 320)
                sent = queued(session)
                self.assertTrue(any(r.blob and r.blob.mime_type.startswith("audio/") for r in sent))
                call = asyncio.create_task(
                    session.draw_diagram([], [], tool_context("fc-after", "s-2"))
                )
                await asyncio.sleep(0.01)
                self.assertFalse(call.done())
                await session.send_tool_result("fc-after", True, "ok")
                self.assertTrue((await asyncio.wait_for(call, 2))["ok"])
                self.assertEqual(len(runners[1].calls), 1)
                self.assertEqual(len(runners[2].calls), 0)
            finally:
                release_yield.set()
                for r in runners:
                    await r.events.put(None)
                await session.close()

    async def test_stale_voice_turn_authorization_after_barge_in_does_not_hang_active_task(self):
        runner = StubRunner()

        async def factory():
            return runner, "local-user", "s-1"

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with mock.patch.dict(os.environ, FAKE_KEY):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Turn 1", finished=True))
                )
                await h.wait_for(
                    lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1
                )
                await runner.events.put(event(interrupted=True))
                await runner.events.put(
                    event(input_transcription=types.Transcription(text="Turn 2", finished=False))
                )
                # Wait for the worker to process all earlier provider events.
                await runner.events.put(
                    event(
                        usage_metadata=types.GenerateContentResponseUsageMetadata(
                            prompt_token_count=1, candidates_token_count=1
                        )
                    )
                )
                await h.wait_for(lambda m: m["type"] == "usage")
                self.assertEqual(len(h.of(None, "voice_turn")), 1)

                # Main authorizes stale turn_seq=1 after turn_seq=2 already arrived.
                await h.send(
                    protocol.make("request", "t-1", {"input": {"kind": "voice", "turn_seq": 1}})
                )
                await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-1")
                self.assertIsNone(h.worker.active_task)
                self.assertIsNone(session._adopted_voice_seq)
                await runner.events.put(None)

    async def test_resumption_update_with_resumable_false_clears_handle(self):
        runners = [StubRunner(), StubRunner()]
        sessions = iter(zip(runners, ("s-1", "s-2"), strict=True))

        async def factory():
            runner, session_id = next(sessions)
            return runner, "local-user", session_id

        session = GeminiLiveSession("test-model", runner_factory=factory)
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                await runners[0].events.put(
                    event(
                        live_session_resumption_update=types.LiveServerSessionResumptionUpdate(
                            new_handle="h-1", resumable=True
                        )
                    )
                )
                for _ in range(50):
                    if session._resumption_handle == "h-1":
                        break
                    await asyncio.sleep(0.01)
                self.assertEqual(session._resumption_handle, "h-1")

                await runners[0].events.put(
                    event(
                        live_session_resumption_update=types.LiveServerSessionResumptionUpdate(
                            new_handle=None, resumable=False
                        )
                    )
                )
                for _ in range(50):
                    if session._resumption_handle is None:
                        break
                    await asyncio.sleep(0.01)
                self.assertIsNone(session._resumption_handle)

                await runners[0].events.put(event(go_away=types.LiveServerGoAway(time_left="5s")))
                await h.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                self.assertIsNone(runners[1].calls[0]["run_config"].session_resumption.handle)
                await runners[1].events.put(None)

    async def test_reconnect_applies_exponential_backoff(self):
        attempts = 0
        runner = StubRunner()

        async def factory():
            nonlocal attempts
            attempts += 1
            if attempts in (2, 3):
                raise ConnectionError(f"blip-{attempts}")
            return runner, "local-user", f"s-{attempts}"

        session = GeminiLiveSession("test-model", runner_factory=factory, max_reconnects=3)
        self.assertTrue(hasattr(gemini_live, "RECONNECT_BACKOFF_S"))
        with (
            mock.patch.dict(os.environ, FAKE_KEY),
            mock.patch.object(gemini_live, "RECONNECT_BACKOFF_S", 0.02),
        ):
            async with Harness(session) as h:
                await h.send(
                    protocol.make("media_state", None, {"mic": "live", "screen": "active"})
                )
                started = asyncio.get_running_loop().time()
                await runner.events.put(ConnectionError("drop"))
                await h.wait_for(
                    lambda m: m["type"] == "media_status" and m["payload"]["event"] == "reconnected"
                )
                elapsed = asyncio.get_running_loop().time() - started
                # Exponential backoff across 3 attempts: 0.02 + 0.04 + 0.08 = 0.14s.
                self.assertGreaterEqual(elapsed, 0.10)
                await runner.events.put(None)


@unittest.skipIf(gemini_live is None, "google-adk is not installed")
class GeminiUsageTest(unittest.TestCase):
    """Synthetic cumulative-per-connection metadata exercises delta estimation."""

    def make(self):
        return GeminiLiveSession("test-model", runner_factory=lambda: None)

    @staticmethod
    def usage(prompt, response):
        return event(
            usage_metadata=types.GenerateContentResponseUsageMetadata(
                prompt_token_count=prompt, candidates_token_count=response
            )
        )

    @staticmethod
    def deltas(emitted):
        return [(e.input_tokens, e.output_tokens) for e in emitted if e.kind == "usage"]

    def test_cumulative_counts_become_deltas(self):
        session = self.make()
        self.assertEqual(self.deltas(session.translate(self.usage(100, 10))), [(100, 10)])
        self.assertEqual(self.deltas(session.translate(self.usage(250, 30))), [(150, 20)])
        # An unchanged total adds nothing.
        self.assertEqual(self.deltas(session.translate(self.usage(250, 30))), [])

    def test_new_stream_restarts_the_baseline_without_losing_spend(self):
        session = self.make()
        session.translate(self.usage(500, 50))
        session.reset_usage_baseline()
        # The new connection counts from zero: its first total is all new spend.
        self.assertEqual(self.deltas(session.translate(self.usage(80, 8))), [(80, 8)])

    def test_a_total_that_drops_is_treated_as_a_new_connection(self):
        session = self.make()
        session.translate(self.usage(500, 50))
        self.assertEqual(self.deltas(session.translate(self.usage(20, 2))), [(20, 2)])

    def test_missing_usage_metadata_emits_nothing(self):
        session = self.make()
        self.assertEqual(self.deltas(session.translate(event())), [])


if __name__ == "__main__":
    unittest.main()
