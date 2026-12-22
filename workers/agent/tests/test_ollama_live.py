"""The Ollama (Gemma) session against a fake Ollama server. No model, no network."""

from __future__ import annotations

import asyncio
import base64
import os
import unittest
import urllib.request
from unittest import mock

from bitbot_worker.ollama_live import DEFAULT_MODEL, OllamaLiveSession, OllamaUnavailable

from .fake_ollama import FakeOllama, text_chunks, tool_chunks
from .helpers import VALIDATOR, Harness, request

JPEG = b"\xff\xd8\xff\xe0synthetic-jpeg"


def session_for(server: FakeOllama, **kw) -> OllamaLiveSession:
    return OllamaLiveSession("gemma-test", host=server.host, **kw)


async def collect(session, until_kind="turn_complete", timeout=5.0):
    out = []

    async def run():
        async for event in session.events():
            out.append(event)
            if event.kind == until_kind:
                return

    await asyncio.wait_for(run(), timeout)
    return out


class StartupChecks(unittest.IsolatedAsyncioTestCase):
    async def test_ready_when_model_has_tools_and_vision(self):
        with FakeOllama() as server:
            session = session_for(server)
            await session.start()
            self.assertTrue(session.supports_vision)
            await session.close()

    async def test_server_not_running(self):
        session = OllamaLiveSession("gemma-test", host="http://127.0.0.1:9", timeout_s=1)
        with self.assertRaisesRegex(OllamaUnavailable, "not reachable.*ollama serve"):
            await session.start()

    async def test_model_not_installed(self):
        with FakeOllama(models=("other",)) as server:
            with self.assertRaisesRegex(OllamaUnavailable, "ollama pull gemma-test"):
                await session_for(server).start()

    async def test_model_without_tool_support_is_refused(self):
        with FakeOllama(capabilities=("completion", "vision")) as server:
            with self.assertRaisesRegex(OllamaUnavailable, "does not support tool calls"):
                await session_for(server).start()

    async def test_model_without_vision_runs_but_sends_no_images(self):
        with FakeOllama(
            capabilities=("completion", "tools"), chat_script=[text_chunks("ok")]
        ) as server:
            session = session_for(server)
            await session.start()
            self.assertFalse(session.supports_vision)
            await session.send_frame_image("f1", JPEG)
            await session.start_turn(1, "hi")
            await collect(session)
            self.assertNotIn("images", server.chat_requests[0]["messages"][-1])
            await session.close()

    async def test_remote_host_is_refused(self):
        with self.assertRaisesRegex(ValueError, "loopback"):
            OllamaLiveSession("gemma-test", host="http://example.com:11434")

    async def test_cloud_model_names_are_refused(self):
        for name in ("gpt-oss:120b-cloud", "qwen3:cloud", "Qwen3:CLOUD", "kimi-cloud"):
            with self.assertRaisesRegex(ValueError, "cloud"):
                OllamaLiveSession(name)

    async def test_model_that_runs_remotely_is_refused(self):
        for extra in ({"remote_host": "https://ollama.com"}, {"remote_model": "big"}):
            with FakeOllama(show_extra=extra) as server:
                with self.assertRaisesRegex(OllamaUnavailable, "runs on another computer"):
                    await session_for(server).start()

    async def test_proxy_settings_are_ignored(self):
        # A proxy would carry the user's text and screen frames off this machine.
        proxy = "http://127.0.0.1:9"
        env = {"http_proxy": proxy, "HTTP_PROXY": proxy, "no_proxy": "", "NO_PROXY": ""}
        # urllib builds its default opener once; make it read this environment.
        with mock.patch.dict(os.environ, env), mock.patch.object(urllib.request, "_opener", None):
            with FakeOllama(chat_script=[text_chunks("ok")]) as server:
                session = session_for(server, timeout_s=2)
                await session.start()
                await session.start_turn(1, "hi")
                await collect(session)
                self.assertEqual(len(server.chat_requests), 1)
                await session.close()

    async def test_redirects_are_not_followed(self):
        with FakeOllama(chat_script=[text_chunks("moved")]) as other:
            with FakeOllama(redirect_to=other.host) as server:
                session = session_for(server, timeout_s=2)
                await session.start()
                await session.start_turn(1, "hi")
                events = await collect(session)
                self.assertEqual(other.get_paths, [])
                said = [e.text for e in events if e.kind == "speech"]
                self.assertIn("Ollama stopped answering", said[0])
                await session.close()

    def test_default_model_is_set(self):
        self.assertTrue(DEFAULT_MODEL)


class Turns(unittest.IsolatedAsyncioTestCase):
    async def test_streams_text_then_completes(self):
        with FakeOllama(chat_script=[text_chunks("Hel", "lo there")]) as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(7, "say hello")
            events = await collect(session)
            kinds = [(e.kind, e.text, e.final) for e in events]
            self.assertIn(("output_transcript", "Hel", False), kinds)
            self.assertIn(("speech", "Hello there", True), kinds)
            self.assertEqual(events[-1].kind, "turn_complete")
            self.assertTrue(all(e.turn == 7 for e in events))
            sent = server.chat_requests[0]
            self.assertEqual(sent["model"], "gemma-test")
            self.assertTrue(sent["stream"])
            self.assertEqual(sent["messages"][-1], {"role": "user", "content": "say hello"})
            names = {t["function"]["name"] for t in sent["tools"]}
            self.assertEqual(
                names, {"draw_diagram", "read_screen", "show_annotation", "clear_annotations"}
            )
            await session.close()

    async def test_history_carries_to_next_turn(self):
        with FakeOllama(chat_script=[text_chunks("one"), text_chunks("two")]) as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(1, "first")
            await collect(session)
            await session.start_turn(2, "second")
            await collect(session)
            roles = [m["role"] for m in server.chat_requests[1]["messages"]]
            self.assertEqual(roles[-3:], ["user", "assistant", "user"])
            await session.close()

    async def test_desktop_notices_reach_the_next_model_call(self):
        with FakeOllama(chat_script=[text_chunks("ok")]) as server:
            session = session_for(server)
            await session.start()
            await session.desktop_notice("takeover", {"source": "keyboard"})  # an earlier turn's
            await session.start_turn(1, "go on")
            await session.desktop_notice("takeover", {"source": "mouse"})
            await session.desktop_notice("resume", {})
            await collect(session)
            notes = [m["content"] for m in server.chat_requests[0]["messages"][1:]]
            self.assertEqual(notes[0], "go on")
            self.assertIn("took control", notes[1])
            self.assertIn("gave control back", notes[2])
            self.assertEqual(len(notes), 3)
            await session.close()

    async def test_latest_frame_goes_with_the_turn_as_base64(self):
        with FakeOllama(chat_script=[text_chunks("seen")]) as server:
            session = session_for(server)
            await session.start()
            await session.send_frame_image("f1", b"old")
            await session.send_frame_image("f2", JPEG)
            await session.start_turn(1, "what is on screen")
            events = await collect(session)
            last = server.chat_requests[0]["messages"][-1]
            self.assertEqual(last["images"], [base64.b64encode(JPEG).decode()])
            self.assertEqual(session.model_frame_id, "f2")
            tool_free = [e for e in events if e.kind == "tool_call"]
            self.assertEqual(tool_free, [])
            await session.close()

    async def test_tool_call_becomes_event_with_diagram_in_desktop_shape(self):
        args = {
            "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
            "edges": [{"source": "a", "target": "b"}],
        }
        with FakeOllama(chat_script=[tool_chunks("draw_diagram", args)]) as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(1, "draw a to b")
            events = await collect(session)
            call = next(e for e in events if e.kind == "tool_call")
            self.assertEqual(call.name, "draw_diagram")
            self.assertTrue(call.call_id)
            self.assertEqual(
                call.args["diagram"],
                {
                    "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
                    "edges": [{"from": "a", "to": "b"}],
                },
            )
            await session.close()

    async def test_read_screen_waits_for_result_and_continues(self):
        script = [
            tool_chunks("read_screen", {}),
            text_chunks("I see a Play button"),
        ]
        with FakeOllama(chat_script=script) as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(1, "what can I click")
            events = []

            async def run():
                async for event in session.events():
                    events.append(event)
                    if event.kind == "tool_call":
                        await session.send_tool_result(
                            event.call_id, True, '[e1] Button "Play" (invoke)', "snap-1"
                        )
                    if event.kind == "turn_complete":
                        return

            await asyncio.wait_for(run(), 5)
            self.assertIn("I see a Play button", [e.text for e in events if e.kind == "speech"])
            follow_up = server.chat_requests[1]["messages"][-1]
            self.assertEqual(follow_up["role"], "tool")
            self.assertIn("Play", follow_up["content"])
            self.assertIn("snap-1", follow_up["content"])
            await session.close()

    async def test_read_screen_timeout_still_finishes_the_turn(self):
        script = [tool_chunks("read_screen", {}), text_chunks("could not read")]
        with FakeOllama(chat_script=script) as server:
            session = session_for(server, read_screen_timeout_s=0.1)
            await session.start()
            await session.start_turn(1, "read")
            events = await collect(session)
            self.assertEqual(events[-1].kind, "turn_complete")
            self.assertIn("timed out", server.chat_requests[1]["messages"][-1]["content"])
            await session.close()

    async def test_voice_turn_is_declined_with_a_message(self):
        with FakeOllama() as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(1, None)
            events = await collect(session)
            self.assertTrue(any("voice" in e.text.lower() for e in events if e.kind == "speech"))
            self.assertEqual(server.chat_requests, [])
            await session.send_audio(b"\x00" * 320)  # dropped, must not raise
            await session.close()

    async def test_interrupt_stops_the_turn_and_drops_late_output(self):
        slow = text_chunks("a", "b", "c", "d", "e", "f")
        with FakeOllama(chat_script=[slow], chunk_delay_s=0.2) as server:
            session = session_for(server)
            await session.start()
            await session.start_turn(1, "talk")
            await asyncio.sleep(0.3)
            await session.interrupt(1)
            await asyncio.sleep(0.5)
            await session.close()
            events = [e async for e in session.events()]
            self.assertNotIn("turn_complete", [e.kind for e in events if e.turn == 1])

    async def test_server_dying_mid_turn_reports_an_error_not_a_hang(self):
        session = OllamaLiveSession("gemma-test", host="http://127.0.0.1:9", timeout_s=1)
        session._ready = True  # skip startup checks: the server is gone afterwards
        await session.start_turn(1, "hi")
        events = await collect(session)
        self.assertTrue(any("Ollama" in e.text for e in events if e.kind == "speech"))
        self.assertEqual(events[-1].kind, "turn_complete")
        await session.close()


class WithWorker(unittest.IsolatedAsyncioTestCase):
    async def test_tool_call_reaches_desktop_as_a_valid_proposal(self):
        args = {
            "nodes": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}],
            "edges": [{"source": "a", "target": "b"}],
        }
        script = [tool_chunks("draw_diagram", args), text_chunks("done")]
        with FakeOllama(chat_script=script) as server:
            session = session_for(server)
            await session.start()
            async with Harness(session) as harness:
                await harness.send(request("t1", "draw it"))
                proposal = await harness.wait_for(lambda m: m["type"] == "diagram_proposal")
                for message in harness.out:
                    VALIDATOR.validate(message)
                self.assertEqual(proposal["task_id"], "t1")


if __name__ == "__main__":
    unittest.main()
