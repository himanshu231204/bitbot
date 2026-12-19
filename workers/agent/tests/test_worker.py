"""Worker behavior for the first milestone, driven by the fake Live session."""

from __future__ import annotations

import asyncio
import unittest

from bitbot_worker import protocol
from bitbot_worker.fake_live import FakeLiveSession
from bitbot_worker.worker import Worker

from .helpers import VALIDATOR, Harness, request

FRAME = protocol.make(
    "frame",
    None,
    {
        "frame_id": "f-7",
        "captured_at_ms": 1000,
        "displays": [
            {
                "display_id": "d1",
                "bounds": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                "scale_factor": 1.25,
            }
        ],
    },
)


class WorkerTests(unittest.IsolatedAsyncioTestCase):
    def assert_all_valid(self, harness: Harness) -> None:
        for message in harness.out:
            errors = [e.message for e in VALIDATOR.iter_errors(message)]
            self.assertEqual(errors, [], message)

    async def test_hinglish_request_returns_valid_diagram_speech_and_completion(self):
        async with Harness() as h:
            await h.send(FRAME)
            await h.send(request("t-1", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete")
        types = [m["type"] for m in h.of("t-1")]
        self.assertEqual(
            types, ["transcript", "transcript", "diagram_proposal", "speech", "complete"]
        )
        proposal = h.of("t-1", "diagram_proposal")[0]["payload"]
        self.assertEqual(proposal["based_on_frame_id"], "f-7")
        self.assertEqual({n["id"] for n in proposal["diagram"]["nodes"]}, {"mic", "live", "model"})
        self.assertEqual(h.session.frames[0]["frame_id"], "f-7")
        self.assert_all_valid(h)

    async def test_english_request_matches_the_same_flow(self):
        async with Harness() as h:
            await h.send(request("t-en", "Draw the flow from mic to model"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(len(h.of("t-en", "diagram_proposal")), 1)
        self.assertIsNone(h.of("t-en", "diagram_proposal")[0]["payload"]["based_on_frame_id"])

    async def test_voice_request_has_no_typed_transcript(self):
        async with Harness() as h:
            await h.send(request("t-v", None))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.of("t-v")[0]["payload"]["role"], "model")
        self.assertEqual(len(h.of("t-v", "diagram_proposal")), 1)
        self.assert_all_valid(h)

    async def test_invalid_edge_is_a_recoverable_error_and_tells_the_model(self):
        async with Harness() as h:
            await h.send(request("t-bad", "broken diagram please"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.of("t-bad", "diagram_proposal"), [])
        error = h.of("t-bad", "error")[0]["payload"]
        self.assertEqual(error["code"], "invalid_diagram")
        self.assertTrue(error["recoverable"])
        self.assertIn("'speaker' is not a node id", error["message"])
        self.assertEqual(h.session.tool_results[0][:2], ("call-broken", False))
        self.assert_all_valid(h)

    async def test_late_result_after_stop_never_reaches_the_desktop(self):
        async with Harness() as h:
            await h.send(request("t-old", "slow explanation please"))
            await h.wait_for(lambda m: m["type"] == "speech" and m["task_id"] == "t-old")
            await h.send(protocol.make("cancel", "t-old", {"reason": "stop"}))
            await h.send(request("t-new", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-new")
            # The old turn's diagram and completion arrive about 150 ms after Stop.
            await asyncio.sleep(0.3)
        old = [m["type"] for m in h.of("t-old")]
        self.assertEqual(old, ["transcript", "speech", "cancel_ack"])
        self.assertGreaterEqual(h.worker.dropped_events, 2)
        proposals = [m for m in h.out if m["type"] == "diagram_proposal"]
        self.assertEqual([p["task_id"] for p in proposals], ["t-new"])
        self.assertEqual(h.session.interrupted, [1])
        self.assert_all_valid(h)

    async def test_new_request_supersedes_the_active_task(self):
        async with Harness() as h:
            await h.send(request("t-a", "slow explanation please"))
            await h.wait_for(lambda m: m["type"] == "speech" and m["task_id"] == "t-a")
            await h.send(request("t-b", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-b")
            await asyncio.sleep(0.3)
        self.assertEqual(h.of("t-a", "cancel_ack")[0]["payload"]["reason"], "superseded")
        self.assertEqual(h.of("t-a", "diagram_proposal"), [])
        self.assertEqual(h.of("t-a", "complete"), [])

    async def test_duplicate_completion_is_sent_once(self):
        async with Harness() as h:
            await h.send(request("t-dup", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await asyncio.sleep(0.05)
        self.assertEqual(len(h.of("t-dup", "complete")), 1)

    async def test_unknown_tool_is_refused(self):
        async with Harness() as h:
            await h.send(request("t-u", "unknown tool"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.of("t-u", "error")[0]["payload"]["code"], "unknown_tool")
        self.assertEqual(h.session.tool_results[0][:2], ("call-unknown", False))

    async def test_read_screen_asks_main_and_returns_the_snapshot_to_the_model(self):
        async with Harness() as h:
            await h.worker.on_frame_image("f-9", b"\xff\xd8")
            await h.send(request("t-s", "where is the file menu"))
            read = await h.wait_for(lambda m: m["type"] == "read_screen")
            await h.send(
                protocol.make(
                    "tool_result",
                    "t-s",
                    {
                        "call_id": "call-read",
                        "ok": True,
                        "detail": "[e2] MenuItem",
                        "snapshot_id": "s-1",
                    },
                )
            )
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(read["task_id"], "t-s")
        self.assertEqual(read["payload"], {"call_id": "call-read", "based_on_frame_id": "f-9"})
        self.assertIn(("call-read", True, "[e2] MenuItem", "s-1"), h.session.tool_results)
        self.assert_all_valid(h)

    async def test_show_annotation_becomes_a_proposal_for_main(self):
        async with Harness() as h:
            await h.send(request("t-s", "where is the file menu"))
            await h.wait_for(lambda m: m["type"] == "complete")
        (point,) = h.of("t-s", "show_annotation")
        self.assertEqual(
            point["payload"],
            {
                "call_id": "call-point",
                "based_on_frame_id": None,
                "snapshot_id": "s-1",
                "target": {"ref": "e2"},
                "label": "File menu",
            },
        )
        self.assert_all_valid(h)

    async def test_annotation_with_a_bad_ref_is_refused_and_tells_the_model(self):
        async with Harness() as h:
            await h.send(request("t-b", "point at nothing"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.of("t-b", "show_annotation"), [])
        self.assertEqual(h.of("t-b", "error")[0]["payload"]["code"], "invalid_arguments")
        self.assertEqual(h.session.tool_results[0][:2], ("call-bad-ref", False))
        self.assert_all_valid(h)

    async def test_ref_with_a_trailing_newline_is_refused(self):
        async with Harness() as h:
            await h.send(request("t-n", "point with a newline"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.of("t-n", "show_annotation"), [])
        self.assertEqual(h.of("t-n", "error")[0]["payload"]["code"], "invalid_arguments")

    async def test_clear_annotations_goes_to_main(self):
        async with Harness() as h:
            await h.send(request("t-c", "clear the pointer"))
            await h.wait_for(lambda m: m["type"] == "complete")
        (clear,) = h.of("t-c", "clear_annotations")
        self.assertEqual(clear["payload"], {"call_id": "call-clear"})
        self.assert_all_valid(h)

    async def test_cancel_for_an_unknown_task_is_acknowledged_without_side_effects(self):
        async with Harness() as h:
            await h.send(protocol.make("cancel", "nope", {"reason": "stop"}))
        self.assertEqual([m["type"] for m in h.of("nope")], ["cancel_ack"])
        self.assertEqual(h.session.interrupted, [])

    async def test_malformed_lines_produce_errors_and_the_worker_keeps_going(self):
        async with Harness() as h:
            await h.send("{not json\n")
            await h.send(protocol.encode(protocol.make("diagram_proposal", "t-x", {})))
            await h.send(request("t-ok", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete")
        errors = [m for m in h.out if m["type"] == "error"]
        self.assertEqual(
            [e["payload"]["code"] for e in errors], ["malformed_message", "malformed_message"]
        )
        self.assertTrue(all(e["task_id"] is None for e in errors))
        self.assert_all_valid(h)

    async def test_reused_task_id_is_rejected(self):
        async with Harness() as h:
            await h.send(request("t-1", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await h.send(request("t-1", "double complete"))
        self.assertEqual(h.of("t-1", "error")[0]["payload"]["code"], "malformed_message")

    async def test_tool_result_for_a_finished_task_is_not_forwarded(self):
        async with Harness() as h:
            await h.send(request("t-1", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete")
            await h.send(protocol.make("tool_result", "t-1", {"call_id": "call-flow", "ok": True}))
        self.assertEqual(h.session.tool_results, [])

    async def test_model_audio_goes_to_the_media_channel_and_barge_in_is_reported(self):
        async with Harness() as h:
            await h.send(request("t-a", "say hello"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.audio_out, [("t-a", 4800), ("t-a", 4800)])
        self.assertEqual(
            [m["type"] for m in h.of("t-a")],
            ["transcript", "transcript", "interrupted", "complete"],
        )
        self.assert_all_valid(h)

    async def test_no_audio_is_played_for_a_stopped_task(self):
        async with Harness() as h:
            await h.send(request("t-a", "late audio"))
            await h.send(protocol.make("cancel", "t-a", {"reason": "stop"}))
            await asyncio.sleep(0.2)  # the session still delivers audio after Stop
        self.assertEqual(h.audio_out, [])
        self.assertGreaterEqual(h.worker.dropped_events, 1)

    async def test_media_input_reaches_the_session_and_tags_proposals(self):
        async with Harness() as h:
            await h.worker.on_audio(b"\x00" * 3200)
            await h.worker.on_frame_image("f-img", b"\xff\xd8")
            await h.send(request("t-1", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assertEqual(h.session.audio_in, 3200)
        self.assertEqual(h.session.images, [("f-img", 2)])
        proposal = h.of("t-1", "diagram_proposal")[0]["payload"]
        self.assertEqual(proposal["based_on_frame_id"], "f-img")

    async def test_session_that_cannot_start_reports_a_fatal_error(self):
        class Broken(FakeLiveSession):
            async def start(self):
                raise RuntimeError("no Gemini API key")

        out = []
        worker = Worker(Broken({"turns": []}), out.append)

        async def no_lines():
            return
            yield

        await asyncio.wait_for(worker.run(no_lines()), 2)
        self.assertEqual([m["type"] for m in out], ["error"])
        self.assertEqual(out[0]["payload"]["code"], "session_failed")
        self.assertFalse(out[0]["payload"]["recoverable"])
        self.assertEqual(list(VALIDATOR.iter_errors(out[0])), [])

    async def test_cancel_after_completion_interrupts_once_and_not_newer_tasks(self):
        async with Harness() as h:
            await h.send(request("t-1", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-1")
            await h.send(protocol.make("cancel", "t-1", {"reason": "stop"}))
            await h.send(protocol.make("cancel", "t-1", {"reason": "stop"}))
            await h.send(request("t-2", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")
            await h.send(request("t-3", "slow explanation please"))
            await h.wait_for(lambda m: m["type"] == "speech" and m["task_id"] == "t-3")
            await h.send(protocol.make("cancel", "t-2", {"reason": "stop"}))
            self.assertEqual(h.worker.active_task, "t-3")
        self.assertEqual(h.session.interrupted, [1, 3])
        self.assertEqual(len(h.of("t-1", "cancel_ack")), 2)
        self.assertEqual(len(h.of("t-2", "cancel_ack")), 1)


if __name__ == "__main__":
    unittest.main()
