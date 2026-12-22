"""Worker behavior for the first milestone, driven by the fake Live session."""

from __future__ import annotations

import asyncio
import unittest

from bitbot_worker import protocol, tool_args
from bitbot_worker.diagram import diagram_problems
from bitbot_worker.fake_live import FakeLiveSession
from bitbot_worker.live import LiveEvent
from bitbot_worker.tool_args import _TOOLS, _BadArguments
from bitbot_worker.worker import Worker

from .helpers import FIXTURES, VALIDATOR, Harness, request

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


class DrawOnScreenArgumentTests(unittest.TestCase):
    GOOD = {
        "mode": "add",
        "shapes": [
            {"kind": "box", "at": [10, 20], "size": [30, 40], "label": "Here"},
            {"kind": "arrow", "from": [0, 0], "to": [1000, 1000], "color": "red"},
            {"kind": "stroke", "points": [[1, 2], [3, 4]]},
            {"kind": "text", "at": [5, 5], "text": "Step 1"},
        ],
    }

    def check(self, args):
        return tool_args._draw_on_screen(args, "f-1")

    def test_good_shapes_pass_through_with_the_frame(self):
        self.assertEqual(
            self.check(self.GOOD),
            {"based_on_frame_id": "f-1", "mode": "add", "shapes": self.GOOD["shapes"]},
        )

    def test_every_bad_shape_is_refused(self):
        bad = [
            {"kind": "spiral"},
            {"kind": "box", "at": [1, 1], "size": [0, 5]},
            {"kind": "box", "at": [1, 1001], "size": [5, 5]},
            {"kind": "box", "at": [True, 1], "size": [5, 5]},
            {"kind": "box", "at": [1, 1], "size": [5, 5], "color": "#f00"},
            {"kind": "box", "at": [1, 1], "size": [5, 5], "label": "x" * 61},
            {"kind": "box", "at": [1, 1], "size": [5, 5], "extra": 1},
            {"kind": "stroke", "points": [[1, 1]]},
            {"kind": "stroke", "points": [[1, 1]] * 65},
            {"kind": "text", "at": [1, 1], "text": ""},
            {"kind": "arrow", "from": [1, 1]},
            "box",
        ]
        for shape in bad:
            with self.assertRaises(tool_args._BadArguments, msg=str(shape)):
                self.check({"mode": "replace", "shapes": [shape]})

    def test_empty_too_many_or_unframed_requests_are_refused(self):
        one = self.GOOD["shapes"][0]
        for args in (
            {"mode": "replace", "shapes": []},
            {"mode": "replace", "shapes": [one] * 25},
            {"mode": "append", "shapes": [one]},
            {"mode": "replace"},
        ):
            with self.assertRaises(tool_args._BadArguments):
                self.check(args)
        with self.assertRaises(tool_args._BadArguments):
            tool_args._draw_on_screen({"mode": "replace", "shapes": [one]}, None)


class ClickElementArgumentTests(unittest.TestCase):
    def test_click_element_is_registered(self):
        self.assertIn("click_element", _TOOLS)
        message_type, _build = _TOOLS["click_element"]
        self.assertEqual(message_type, "click_element")

    def test_good_click_passes_through_in_contract_shape(self):
        payload = tool_args._click_element(
            {"snapshot_id": "s-4", "ref": "e12", "expect_name": "Turn off"},
            "f-2",
        )
        self.assertEqual(
            payload,
            {
                "based_on_frame_id": "f-2",
                "snapshot_id": "s-4",
                "target": {"ref": "e12"},
                "expect": {"name": "Turn off"},
            },
        )
        msg = protocol.make("click_element", "t-1", {"call_id": "c-1", **payload})
        self.assertEqual([e.message for e in VALIDATOR.iter_errors(msg)], [])

    def test_bad_click_arguments_are_refused(self):
        for args in (
            {"snapshot_id": "", "ref": "e1", "expect_name": "Off"},
            {"snapshot_id": "s-1", "ref": "btn", "expect_name": "Off"},
            {"snapshot_id": "s-1", "ref": "e1\n", "expect_name": "Off"},
            {"snapshot_id": "s-1", "ref": "e1", "expect_name": ""},
            {"snapshot_id": "s-1", "ref": "e1", "expect_name": "   "},
            {"snapshot_id": "s-1", "ref": "e1", "expect_name": "x" * 121},
            {"snapshot_id": "s-1", "ref": "e1"},
        ):
            with self.assertRaises(_BadArguments, msg=str(args)):
                tool_args._click_element(args, None)


class DesktopInputTests(unittest.TestCase):
    def test_registered_proposals_match_schema(self):
        kind, build = _TOOLS["desktop_input"]
        self.assertEqual(kind, "desktop_input")
        for value in (
            {"kind": "type_text", "text": "Namaste नमस्ते"},
            {"kind": "press_key", "key": "Shift+Tab"},
            {"kind": "scroll", "direction": "down", "pages": 2},
            {"kind": "control", "ref": "e2", "state": "checked"},
        ):
            expected = {"based_on_frame_id": "f-2", "snapshot_id": "s-4", "input": value}
            self.assertEqual(build({"snapshot_id": "s-4", "input": value}, "f-2"), expected)
            self.assertEqual(
                list(
                    VALIDATOR.iter_errors(protocol.make(kind, "t-1", {"call_id": "c", **expected}))
                ),
                [],
            )

    def test_invalid_input_never_becomes_a_proposal(self):
        for value in (
            {"kind": "type_text", "text": ""},
            {"kind": "type_text", "text": "x" * 257},
            {"kind": "type_text", "text": "x\n"},
            {"kind": "type_text", "text": "x\u202e"},
            {"kind": "press_key", "key": "Enter"},
            {"kind": "press_key", "key": "Tab", "extra": 1},
            {"kind": "scroll", "direction": "down", "pages": True},
            {"kind": "scroll", "direction": "up", "pages": 1.5},
            {"kind": "control", "ref": "e0", "state": "checked"},
            {"kind": "control", "ref": "e1", "state": "unchecked", "extra": 1},
            {"kind": "control", "ref": "e1", "state": "unselected"},
        ):
            with self.subTest(value=value), self.assertRaises(_BadArguments):
                tool_args._desktop_input({"snapshot_id": "s", "input": value}, "f")
        with self.assertRaises(_BadArguments):
            tool_args._desktop_input({"input": {"kind": "press_key", "key": "Tab"}}, "f")


class BrowserToolTests(unittest.TestCase):
    def test_browser_contract_and_validation(self):
        for name, args in (
            ("browser_navigate", {"url": "https://example.com/"}),
            ("browser_read_page", {}),
            ("browser_action", {"snapshot_id": "s-1", "action": {"kind": "click", "ref": "e1"}}),
        ):
            kind, build = _TOOLS[name]
            self.assertEqual(kind, name)
            payload = build(args, None)
            self.assertEqual(
                list(
                    VALIDATOR.iter_errors(protocol.make(kind, "t-1", {"call_id": "c", **payload}))
                ),
                [],
            )
        _, build = _TOOLS["browser_navigate"]
        for url in (
            "file:///tmp/test",
            "javascript:alert(1)",
            "https://user:pass@example.com/",
            "https://",
            "https://example.com/\n",
        ):
            with self.subTest(url=url), self.assertRaises(_BadArguments):
                build({"url": url}, None)
        with self.assertRaises(_BadArguments):
            _TOOLS["browser_read_page"][1]({"script": "anything"}, None)


class GeneralDesktopControlTests(unittest.TestCase):
    def test_desktop_action_contract(self):
        kind, build = _TOOLS["desktop_action"]
        for action, snapshot in (
            ({"kind": "observe"}, ""),
            ({"kind": "click", "x": 12, "y": 999}, "s"),
            ({"kind": "window", "operation": "resize", "width": 800, "height": 600}, "s"),
            ({"kind": "range", "x": 20, "y": 30, "value": 50}, "s"),
        ):
            args = {"snapshot_id": snapshot, "action": action}
            if snapshot:
                args["frame_id"] = "observed-f"
            payload = build(args, "f-1")
            self.assertEqual(payload["based_on_frame_id"], "observed-f" if snapshot else "f-1")
            self.assertEqual(
                list(
                    VALIDATOR.iter_errors(protocol.make(kind, "t-1", {"call_id": "c", **payload}))
                ),
                [],
            )
        for action in (
            {"kind": "click", "x": 1000, "y": 12},
            {"kind": "key", "key": "ctrl+alt+delete"},
            {"kind": "type", "text": "a\n"},
            {"kind": "click", "x": True, "y": 2},
        ):
            with self.assertRaises(_BadArguments):
                build({"snapshot_id": "s", "action": action, "frame_id": "f-1"}, "f-1")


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

    async def _diagram_for(self, task_id: str, text: str):
        async with Harness() as h:
            await h.send(request(task_id, text))
            await h.wait_for(lambda m: m["type"] == "complete")
        self.assert_all_valid(h)
        self.assertEqual(h.of(task_id, "error"), [])
        proposals = h.of(task_id, "diagram_proposal")
        self.assertEqual(len(proposals), 1)
        diagram = proposals[0]["payload"]["diagram"]
        self.assertEqual(diagram_problems(diagram), [])
        return diagram

    async def test_hinglish_login_flow_keeps_ids_and_edge_label(self):
        diagram = await self._diagram_for("t-login", "Login se dashboard tak ka flow banao")
        self.assertEqual([n["id"] for n in diagram["nodes"]], ["login", "auth", "dashboard"])
        self.assertEqual(
            [(e["from"], e["to"]) for e in diagram["edges"]],
            [("login", "auth"), ("auth", "dashboard")],
        )
        self.assertEqual(diagram["edges"][0]["label"], "credentials")

    async def test_english_pull_request_flow_has_labelled_edges(self):
        diagram = await self._diagram_for("t-pr", "Draw how a pull request gets merged")
        self.assertEqual([n["label"] for n in diagram["nodes"]][-1], "Merge")
        self.assertEqual([e.get("label") for e in diagram["edges"]], ["push", None, "approved"])

    async def test_six_node_diagram_is_accepted(self):
        diagram = await self._diagram_for("t-six", "Show the release pipeline")
        self.assertEqual(len(diagram["nodes"]), 6)
        self.assertEqual(len(diagram["edges"]), 5)

    async def test_edge_label_in_hindi_survives_unchanged(self):
        diagram = await self._diagram_for("t-hi", "Draw it with a hindi label on the arrows")
        self.assertEqual([e["label"] for e in diagram["edges"]], ["अनुरोध भेजो", "जवाब मिला"])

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

    async def test_write_actions_flow_open_app_then_edit_file(self):
        session = FakeLiveSession.from_file(FIXTURES / "live" / "write-actions-flow.json")
        async with Harness(session) as h:
            await h.send(request("t-1", "open Notepad"))
            opened = await h.wait_for(lambda m: m["type"] == "open_app" and m["task_id"] == "t-1")
            self.assertEqual(opened["payload"], {"call_id": "call-open", "app": "Notepad"})
            await h.send(
                protocol.make(
                    "tool_result",
                    "t-1",
                    {"call_id": "call-open", "ok": True, "detail": "opened and verified"},
                )
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-1")

            await h.send(request("t-2", "edit notes.txt"))
            edited = await h.wait_for(lambda m: m["type"] == "edit_file" and m["task_id"] == "t-2")
            self.assertEqual(
                edited["payload"],
                {"call_id": "call-edit", "path": "notes.txt", "content": "line one\nline two\n"},
            )
            await h.send(
                protocol.make(
                    "tool_result",
                    "t-2",
                    {"call_id": "call-edit", "ok": True, "detail": "18 bytes, 2 lines"},
                )
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")

        self.assertEqual(
            h.session.tool_results,
            [
                ("call-open", True, "opened and verified", None),
                ("call-edit", True, "18 bytes, 2 lines", None),
            ],
        )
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

    async def test_write_result_after_the_turn_completes_still_reaches_the_model(self):
        # edit_file and open_app are non-blocking: the turn usually ends while
        # the user is still answering the confirmation.
        session = FakeLiveSession.from_file(FIXTURES / "live" / "write-actions-flow.json")
        async with Harness(session) as h:
            await h.send(request("t-2", "edit notes.txt"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")
            await h.send(
                protocol.make(
                    "tool_result", "t-2", {"call_id": "call-edit", "ok": True, "detail": "edited"}
                )
            )
            # A result for a call the finished task did not propose is still dropped.
            await h.send(protocol.make("tool_result", "t-2", {"call_id": "call-other", "ok": True}))
        self.assertEqual(h.session.tool_results, [("call-edit", True, "edited", None)])

    async def test_write_result_after_stop_is_not_forwarded(self):
        session = FakeLiveSession.from_file(FIXTURES / "live" / "write-actions-flow.json")
        async with Harness(session) as h:
            await h.send(request("t-2", "edit notes.txt"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")
            await h.send(protocol.make("cancel", "t-2", {"reason": "stop"}))
            await h.wait_for(lambda m: m["type"] == "cancel_ack")
            await h.send(protocol.make("tool_result", "t-2", {"call_id": "call-edit", "ok": True}))
        self.assertEqual(h.session.tool_results, [])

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

    async def test_voice_turn_buffers_until_authorized_request_then_flushes_with_timing(self):
        async with Harness() as h:
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            await h.session.emit_voice_turn(
                1,
                [
                    {"kind": "input_transcript", "text": "draw flow", "final": True},
                    {"kind": "output_transcript", "text": "Making diagram.", "final": True},
                    {"kind": "audio", "pcm_bytes": 960},
                    {"kind": "timing", "stage": "turn_start", "at_ms": 12.5, "media": "audio"},
                    {"kind": "turn_complete"},
                ],
                reason="speech",
            )
            vt = await h.wait_for(lambda m: m["type"] == "voice_turn")
            self.assertIsNone(vt["task_id"])
            self.assertEqual(vt["payload"], {"turn_seq": 1, "reason": "speech"})
            await asyncio.sleep(0.02)
            # Task-scoped output must stay buffered until Main mints task_id.
            self.assertEqual(
                [m for m in h.out if m["type"] in {"transcript", "timing", "complete"}], []
            )
            self.assertEqual(h.audio_out, [])

            await h.send(
                protocol.make("request", "t-v1", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-v1")

        self.assertEqual(
            [m["type"] for m in h.of("t-v1")],
            ["transcript", "transcript", "timing", "complete"],
        )
        self.assertEqual(h.of("t-v1", "transcript")[0]["payload"]["role"], "user")
        self.assertEqual(h.of("t-v1", "transcript")[1]["payload"]["role"], "model")
        timing = h.of("t-v1", "timing")[0]["payload"]
        self.assertEqual(timing["stage"], "turn_start")
        self.assertEqual(timing["at_ms"], 12.5)
        self.assertEqual(h.audio_out, [("t-v1", 960)])
        self.assert_all_valid(h)

    async def test_voice_turn_streams_after_authorization_and_synthesizes_turn_start(self):
        async with Harness() as h:
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            await h.session.emit_voice_turn(
                1,
                [{"kind": "input_transcript", "text": "Mic se", "final": False}],
                reason="speech",
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn")
            self.assertEqual(h.of("t-v2"), [])

            await h.send(
                protocol.make("request", "t-v2", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "transcript" and m["task_id"] == "t-v2")
            await h.session.emit_event(
                LiveEvent(0, "output_transcript", text="Flow ready.", final=True, turn_seq=1)
            )
            await h.session.emit_event(LiveEvent(0, "audio", data=b"\x02" * 480, turn_seq=1))
            await h.session.emit_event(LiveEvent(0, "turn_complete", turn_seq=1))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-v2")

        timings = h.of("t-v2", "timing")
        self.assertEqual(len(timings), 1)
        self.assertEqual(timings[0]["payload"]["stage"], "turn_start")
        self.assertEqual(timings[0]["payload"]["media"], "audio")
        self.assertEqual(h.audio_out, [("t-v2", 480)])
        self.assert_all_valid(h)

    async def test_unapproved_voice_turn_is_dropped_when_cancelled_or_superseded_by_text(self):
        async with Harness() as h:
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            # 1) Dropped on cancel(reason="stop")
            await h.session.emit_voice_turn(
                1,
                [
                    {"kind": "input_transcript", "text": "aborted voice", "final": True},
                    {"kind": "audio", "pcm_bytes": 480},
                    {"kind": "timing", "stage": "turn_start", "at_ms": 5.0},
                    {"kind": "turn_complete"},
                ],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1)
            await h.send(protocol.make("cancel", "t-c", {"reason": "stop"}))
            await h.wait_for(lambda m: m["type"] == "cancel_ack" and m["task_id"] == "t-c")
            await h.send(
                protocol.make("request", "t-late", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-late")
            self.assertEqual(h.of("t-late", "transcript"), [])
            self.assertEqual(h.of("t-late", "timing"), [])
            self.assertEqual(h.audio_out, [])

            # 2) Dropped when superseded by typed request
            await h.session.emit_voice_turn(
                2,
                [
                    {"kind": "input_transcript", "text": "superseded voice", "final": True},
                    {"kind": "audio", "pcm_bytes": 480},
                    {"kind": "turn_complete"},
                ],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 2)
            await h.send(request("t-txt", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-txt")
            self.assertFalse(
                any(
                    m.get("payload", {}).get("text") == "superseded voice"
                    for m in h.out
                    if m["type"] == "transcript"
                )
            )
            self.assertEqual(h.audio_out, [])

            # 3) Dropped when mic != "live"
            await h.session.emit_voice_turn(
                3,
                [
                    {"kind": "input_transcript", "text": "muted voice", "final": True},
                    {"kind": "audio", "pcm_bytes": 480},
                ],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 3)
            await h.send(protocol.make("media_state", None, {"mic": "muted", "screen": "active"}))
            self.assertEqual(h.session.mic_state, "muted")
            await h.worker.on_audio(b"\x00" * 1600)
            self.assertEqual(h.session.audio_in, 0)
            await h.session.emit_voice_turn(4, [{"kind": "input_transcript", "text": "ignored"}])
            await asyncio.sleep(0.02)
            self.assertEqual(
                [m["payload"]["turn_seq"] for m in h.of(None, "voice_turn")], [1, 2, 3]
            )
            await h.send(
                protocol.make("request", "t-m", {"input": {"kind": "voice", "turn_seq": 3}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-m")
            self.assertEqual(h.of("t-m", "transcript"), [])
            self.assertEqual(h.audio_out, [])
            self.assertGreaterEqual(h.worker.dropped_events, 8)
            self.assert_all_valid(h)

    async def test_delayed_barge_in_keeps_original_owner_after_replacement(self):
        async with Harness() as h:
            await h.send(request("a", "slow explanation please"))
            await h.send(request("b", "slow explanation please"))
            await h.session.emit_voice_turn(
                1, [{"kind": "audio", "pcm_bytes": 480}], reason="barge_in", interrupted_turn=1
            )
            await h.session.emit_event(LiveEvent(2, "speech", text="still B"))
            await h.wait_for(lambda m: m["payload"].get("text") == "still B")
            self.assertEqual(h.of(None, "voice_turn"), [])
            self.assertEqual(h.audio_out, [])
            self.assertNotIn(1, h.worker._pending_voice)

    async def test_barge_in_voice_turn_survives_barge_in_cancel(self):
        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            await h.send(request("t-1", "slow explanation please"))
            await h.wait_for(lambda m: m["type"] == "speech" and m["task_id"] == "t-1")
            await h.session.emit_voice_turn(
                1,
                [
                    {"kind": "input_transcript", "text": "hold on", "final": True},
                    {"kind": "turn_complete"},
                ],
                reason="barge_in",
                interrupted_turn=1,
            )
            vt = await h.wait_for(lambda m: m["type"] == "voice_turn")
            self.assertEqual(vt["payload"]["interrupted_task_id"], "t-1")
            self.assertEqual(vt["payload"]["reason"], "barge_in")
            self.assertEqual(vt["payload"]["turn_seq"], 1)
            await h.send(protocol.make("cancel", "t-1", {"reason": "barge_in"}))
            await h.send(
                protocol.make("request", "t-2", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-2")

        self.assertEqual(h.of("t-1", "cancel_ack")[0]["payload"]["reason"], "barge_in")
        self.assertEqual(h.of("t-1", "complete"), [])
        self.assertEqual(h.of("t-2", "transcript")[0]["payload"]["text"], "hold on")
        self.assert_all_valid(h)

    async def test_pending_voice_turn_buffer_is_bounded(self):
        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            events = [{"kind": "audio", "pcm_bytes": 160} for _ in range(265)]
            events.append({"kind": "turn_complete"})
            await h.session.emit_voice_turn(1, events)
            await h.wait_for(lambda m: m["type"] == "voice_turn")
            await h.send(
                protocol.make("request", "t-cap", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-cap")

        self.assertEqual(len(h.audio_out), 255)
        self.assertEqual(h.worker.dropped_events, 10)
        self.assert_all_valid(h)

    async def test_frame_metadata_and_image_merge_regardless_of_arrival_order_and_clear_on_pause(
        self,
    ):
        def frame_msg(frame_id: str, captured_at_ms: float):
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
                            "scale_factor": 1.5,
                        }
                    ],
                },
            )

        async with Harness() as h:
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            # Order 1: image arrives before metadata
            await h.worker.on_frame_image("f-1", b"\xff\xd8")
            await h.send(frame_msg("f-1", 1200.5))
            self.assertEqual(h.worker.latest_frame_id, "f-1")
            w_meta1 = h.worker.frame_metadata("f-1")
            self.assertIsNotNone(w_meta1)
            assert w_meta1 is not None
            self.assertEqual(w_meta1["captured_at_ms"], 1200.5)
            self.assertEqual(w_meta1["displays"][0]["scale_factor"], 1.5)
            self.assertEqual(w_meta1["image_bytes"], 2)
            self.assertEqual(h.session.merged_frames["f-1"]["captured_at_ms"], 1200.5)
            self.assertEqual(h.session.merged_frames["f-1"]["image_bytes"], 2)

            # Order 2: metadata arrives before image
            await h.send(frame_msg("f-2", 2200.5))
            await h.worker.on_frame_image("f-2", b"\xff\xd8\xff")
            self.assertEqual(h.worker.latest_frame_id, "f-2")
            w_meta2 = h.worker.frame_metadata("f-2")
            self.assertIsNotNone(w_meta2)
            assert w_meta2 is not None
            self.assertEqual(w_meta2["captured_at_ms"], 2200.5)
            self.assertEqual(w_meta2["displays"][0]["display_id"], "d1")
            self.assertEqual(w_meta2["image_bytes"], 3)
            self.assertEqual(h.session.merged_frames["f-2"]["captured_at_ms"], 2200.5)
            self.assertEqual(h.session.merged_frames["f-2"]["image_bytes"], 3)

            # Bounded cache (max 16)
            for idx in range(3, 21):
                await h.send(frame_msg(f"f-{idx}", float(2200 + idx)))
            self.assertLessEqual(len(h.worker._frame_meta), 16)
            self.assertIsNone(h.worker.frame_metadata("f-1"))
            self.assertIsNotNone(h.worker.frame_metadata("f-20"))

            # Pause sharing clears cached frame state and drops subsequent frames while mic stays live
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "paused", "timing": True}
                )
            )
            self.assertIsNone(h.worker.latest_frame_id)
            self.assertIsNone(h.worker.frame_metadata("f-20"))
            self.assertEqual(h.session.screen_state, "paused")
            self.assertIsNone(h.session.latest_frame)

            frames_before = len(h.session.frames)
            images_before = len(h.session.images)
            await h.worker.on_frame_image("f-stale", b"\xff\xd8")
            await h.send(frame_msg("f-stale", 9999.0))
            self.assertIsNone(h.worker.latest_frame_id)
            self.assertEqual(len(h.session.frames), frames_before)
            self.assertEqual(len(h.session.images), images_before)

            await h.worker.on_audio(b"\x01" * 320)
            self.assertEqual(h.session.audio_in, 320)

        arrived = [m for m in h.of(None, "timing") if m["payload"]["stage"] == "frame_arrived"]
        self.assertEqual([m["payload"]["frame_id"] for m in arrived], ["f-1", "f-2"])
        self.assert_all_valid(h)

    async def test_usage_events_become_session_level_usage_messages(self):
        async with Harness() as h:
            await h.session.emit_event(LiveEvent(0, "usage", input_tokens=120, output_tokens=40))
            await h.session.emit_event(LiveEvent(0, "usage", input_tokens=0, output_tokens=5))
            await h.wait_for(lambda m: m["type"] == "usage" and m["payload"]["output_tokens"] == 5)
        usage = h.of(None, "usage")
        self.assertEqual(
            [u["payload"] for u in usage],
            [
                {"input_tokens": 120, "output_tokens": 40},
                {"input_tokens": 0, "output_tokens": 5},
            ],
        )
        self.assert_all_valid(h)

    async def test_negative_usage_counts_are_dropped(self):
        async with Harness() as h:
            await h.session.emit_event(LiveEvent(0, "usage", input_tokens=-1, output_tokens=3))
            await h.session.emit_event(LiveEvent(0, "usage", input_tokens=1, output_tokens=2))
            await h.wait_for(lambda m: m["type"] == "usage")
        self.assertEqual(
            [u["payload"] for u in h.of(None, "usage")],
            [{"input_tokens": 1, "output_tokens": 2}],
        )
        self.assertEqual(h.worker.dropped_events, 1)

    async def test_media_status_and_timing_events_validate_against_schema(self):
        async with Harness() as h:
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            await h.session.emit_media_status("audio_dropped", 3, reason="backpressure")
            await h.session.emit_media_status("reconnecting", 1, reason="go_away")
            await h.session.emit_media_status("reconnected", 0)
            await h.session.emit_timing(
                "provider_send",
                45.5,
                media="frame",
                frame_id="f-1",
                queue_depth=2,
                dropped_audio=3,
                dropped_frames=1,
            )
            await h.session.emit_timing("reconnect_start", 50.0)
            await h.session.emit_timing("reconnect_done", 90.0)
            await h.wait_for(
                lambda m: m["type"] == "timing" and m["payload"]["stage"] == "reconnect_done"
            )

            # Turning timing off suppresses subsequent timing messages
            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": False}
                )
            )
            await h.session.emit_timing("provider_send", 100.0, media="frame", frame_id="f-2")
            await asyncio.sleep(0.02)

            # Typed request emits turn_start only when timing is enabled
            await h.send(request("t-no-timing", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-no-timing")
            self.assertEqual(h.of("t-no-timing", "timing"), [])

            await h.send(
                protocol.make(
                    "media_state", None, {"mic": "live", "screen": "active", "timing": True}
                )
            )
            await h.send(request("t-timed", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-timed")
            self.assertEqual(len(h.of("t-timed", "timing")), 1)
            self.assertEqual(h.of("t-timed", "timing")[0]["payload"]["stage"], "turn_start")
            self.assertEqual(h.of("t-timed", "timing")[0]["payload"]["media"], "text")

        statuses = h.of(None, "media_status")
        self.assertEqual(
            [s["payload"] for s in statuses],
            [
                {"event": "audio_dropped", "count": 3, "reason": "backpressure"},
                {"event": "reconnecting", "count": 1, "reason": "go_away"},
                {"event": "reconnected", "count": 0},
            ],
        )
        timings = h.of(None, "timing")
        self.assertEqual(
            [t["payload"]["stage"] for t in timings],
            ["provider_send", "reconnect_start", "reconnect_done"],
        )
        self.assertEqual(
            timings[0]["payload"],
            {
                "stage": "provider_send",
                "at_ms": 45.5,
                "media": "frame",
                "frame_id": "f-1",
                "queue_depth": 2,
                "dropped_audio": 3,
                "dropped_frames": 1,
            },
        )
        self.assert_all_valid(h)

    async def test_out_of_order_frame_image_never_regresses_latest_frame_id(self):
        def frame_msg(frame_id: str, captured_at_ms: float):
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
                            "scale_factor": 1.0,
                        }
                    ],
                },
            )

        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            # Delayed image for already-known older f-1 must not regress f-2
            await h.send(frame_msg("f-1", 1000.0))
            await h.send(frame_msg("f-2", 2000.0))
            await h.worker.on_frame_image("f-1", b"\xff\xd8")
            self.assertEqual(h.worker.latest_frame_id, "f-2")
            self.assertIsNotNone(h.session.latest_frame)
            assert h.session.latest_frame is not None
            self.assertEqual(h.session.latest_frame["frame_id"], "f-2")

            # Delayed image for older f-0 arriving before its metadata restores f-3 once f-0 metadata lands
            await h.send(frame_msg("f-3", 3000.0))
            await h.worker.on_frame_image("f-0", b"\xff\xd8")
            await h.send(frame_msg("f-0", 500.0))
            self.assertEqual(h.worker.latest_frame_id, "f-3")
            self.assertEqual(h.session.latest_frame["frame_id"], "f-3")

            await h.worker.on_frame_image("f-3", b"\xff\xd8\xff")
            await h.send(request("t-f", "Mic se model tak ka flow draw karo"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-f")

        proposal = h.of("t-f", "diagram_proposal")[0]["payload"]
        self.assertEqual(proposal["based_on_frame_id"], "f-3")
        self.assertEqual(h.session.latest_frame["image_bytes"], 3)
        self.assert_all_valid(h)

    async def test_stale_superseded_cancel_does_not_clear_active_voice_turn_seq(self):
        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            await h.send(request("t-old", "double complete"))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-old")

            await h.session.emit_voice_turn(
                1,
                [{"kind": "input_transcript", "text": "active voice", "final": False}],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn")
            await h.send(
                protocol.make("request", "t-voice", {"input": {"kind": "voice", "turn_seq": 1}})
            )
            await h.wait_for(lambda m: m["type"] == "transcript" and m["task_id"] == "t-voice")

            # Stale cancel for already-finished t-old must not disrupt active t-voice
            await h.send(protocol.make("cancel", "t-old", {"reason": "superseded"}))
            await h.wait_for(lambda m: m["type"] == "cancel_ack" and m["task_id"] == "t-old")

            await h.session.emit_event(
                LiveEvent(0, "output_transcript", text="kept going", final=True, turn_seq=1)
            )
            await h.session.emit_event(LiveEvent(0, "turn_complete", turn_seq=1))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-voice")

        self.assertEqual(
            [m["payload"]["text"] for m in h.of("t-voice", "transcript")],
            ["active voice", "kept going"],
        )
        self.assert_all_valid(h)

    async def test_cancelled_and_reordered_open_voice_turns_do_not_break_later_voice_requests(self):
        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            # 1) Cancelled incomplete emit_voice_turn must not hijack later un-sequenced voice request
            await h.session.emit_voice_turn(
                1,
                [{"kind": "input_transcript", "text": "aborted", "final": False}],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 1)
            await h.send(protocol.make("cancel", "t-c", {"reason": "stop"}))
            await h.wait_for(lambda m: m["type"] == "cancel_ack" and m["task_id"] == "t-c")

            await h.send(request("t-legacy", None))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-legacy")
            self.assertEqual(len(h.of("t-legacy", "diagram_proposal")), 1)

            # 2) Two open voice turns: authorizing the second adopts turn_seq=3 and discards turn_seq=2
            await h.session.emit_voice_turn(
                2,
                [
                    {"kind": "input_transcript", "text": "first", "final": False},
                    {"kind": "audio", "delay_ms": 50, "pcm_bytes": 320},
                ],
            )
            await h.session.emit_voice_turn(
                3,
                [
                    {"kind": "input_transcript", "text": "second", "final": False},
                    {"kind": "audio", "delay_ms": 20, "pcm_bytes": 640},
                    {"kind": "turn_complete"},
                ],
            )
            await h.wait_for(lambda m: m["type"] == "voice_turn" and m["payload"]["turn_seq"] == 3)
            await h.send(
                protocol.make("request", "t-second", {"input": {"kind": "voice", "turn_seq": 3}})
            )
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-second")
            await asyncio.sleep(0.06)

            await h.send(request("t-legacy-2", None))
            await h.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == "t-legacy-2")

        self.assertEqual(
            [m["payload"]["text"] for m in h.of("t-second", "transcript")],
            ["second"],
        )
        self.assertEqual(h.audio_out, [("t-second", 640)])
        self.assertEqual(len(h.of("t-legacy-2", "diagram_proposal")), 1)
        self.assert_all_valid(h)

    async def test_evicting_latest_frame_allows_subsequent_frame_updates(self):
        def frame_msg(frame_id: str, captured_at_ms: float):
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
                            "scale_factor": 1.0,
                        }
                    ],
                },
            )

        async with Harness() as h:
            await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "active"}))
            # 1) Image-only latest_frame_id evicted after 16 frame metadata messages
            await h.worker.on_frame_image("f-img-only", b"\xff\xd8")
            self.assertEqual(h.worker.latest_frame_id, "f-img-only")
            for idx in range(1, 17):
                await h.send(frame_msg(f"f-{idx}", float(100 + idx)))

            self.assertIsNone(h.worker.frame_metadata("f-img-only"))
            self.assertEqual(h.worker.latest_frame_id, "f-16")
            self.assertIsNotNone(h.session.latest_frame)
            assert h.session.latest_frame is not None
            self.assertEqual(h.session.latest_frame["frame_id"], "f-16")

            # 2) High-timestamp latest_frame_id evicted by 16 lower-timestamp frames
            await h.send(frame_msg("f-skew", 99999.0))
            self.assertEqual(h.worker.latest_frame_id, "f-skew")
            for idx in range(20, 35):
                await h.send(frame_msg(f"f-{idx}", float(200 + idx)))
            self.assertEqual(h.worker.latest_frame_id, "f-skew")
            # 16th frame evicts f-skew even with a timestamp older than f-34
            await h.send(frame_msg("f-35", 150.0))

            self.assertIsNone(h.worker.frame_metadata("f-skew"))
            self.assertEqual(h.worker.latest_frame_id, "f-34")
            self.assertEqual(h.session.latest_frame["frame_id"], "f-34")

        self.assert_all_valid(h)

    def test_open_app_valid_args_map_to_open_app_message(self):
        message_type, build = _TOOLS["open_app"]
        self.assertEqual(message_type, "open_app")
        payload = build({"app": "  Notepad  "}, None)
        self.assertEqual(payload, {"app": "Notepad"})
        message = protocol.make("open_app", "t-1", {"call_id": "call-open", **payload})
        self.assertEqual([e.message for e in VALIDATOR.iter_errors(message)], [], message)

    def test_open_app_empty_app_raises_invalid_arguments(self):
        _, build = _TOOLS["open_app"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"app": "   "}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_open_app_non_string_app_raises_invalid_arguments(self):
        _, build = _TOOLS["open_app"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"app": 42}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_open_app_over_long_name_raises_invalid_arguments(self):
        _, build = _TOOLS["open_app"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"app": "x" * 61}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_valid_args_map_to_edit_file_message(self):
        message_type, build = _TOOLS["edit_file"]
        self.assertEqual(message_type, "edit_file")
        payload = build({"path": "notes.txt", "content": "line one\nline two\n"}, None)
        self.assertEqual(payload, {"path": "notes.txt", "content": "line one\nline two\n"})
        message = protocol.make("edit_file", "t-1", {"call_id": "call-edit", **payload})
        self.assertEqual([e.message for e in VALIDATOR.iter_errors(message)], [], message)

    def test_edit_file_absolute_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "C:\\Users\\notes.txt", "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_leading_slash_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "/etc/passwd", "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_paths_the_schema_rejects_raise_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        for path in ("../escape.txt", "sub/../../escape.txt", "\\notes.txt"):
            with self.subTest(path=path), self.assertRaises(_BadArguments) as ctx:
                build({"path": path, "content": "hi\n"}, None)
            self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_double_dots_inside_a_name_are_accepted(self):
        _, build = _TOOLS["edit_file"]
        self.assertEqual(
            build({"path": "notes..txt", "content": "hi\n"}, None)["path"], "notes..txt"
        )

    def test_edit_file_nested_relative_path_is_accepted(self):
        _, build = _TOOLS["edit_file"]
        self.assertEqual(
            build({"path": "sub/notes.txt", "content": "hi\n"}, None)["path"], "sub/notes.txt"
        )

    def test_edit_file_unc_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "\\\\server\\share\\notes.txt", "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_empty_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "", "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_over_long_content_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "notes.txt", "content": "x" * 65537}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_non_string_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": 42, "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_non_string_content_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "notes.txt", "content": ["not", "a", "string"]}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_whitespace_only_path_raises_invalid_arguments(self):
        _, build = _TOOLS["edit_file"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"path": "   ", "content": "hi\n"}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")

    def test_edit_file_path_exactly_260_is_accepted(self):
        _, build = _TOOLS["edit_file"]
        payload = build({"path": "a" * 260, "content": "hi\n"}, None)
        self.assertEqual(payload["path"], "a" * 260)

    def test_edit_file_content_exactly_65536_is_accepted(self):
        _, build = _TOOLS["edit_file"]
        payload = build({"path": "notes.txt", "content": "x" * 65536}, None)
        self.assertEqual(payload["content"], "x" * 65536)

    def test_open_app_whitespace_only_app_raises_invalid_arguments(self):
        _, build = _TOOLS["open_app"]
        with self.assertRaises(_BadArguments) as ctx:
            build({"app": "\t\n "}, None)
        self.assertEqual(ctx.exception.code, "invalid_arguments")


REVIEW = {
    "call_id": "c-1",
    "kind": "click_element",
    "summary": 'Click "Send" in Mail',
    "countdown_ms": 5000,
}


class DesktopControlMessageTests(unittest.IsolatedAsyncioTestCase):
    """takeover, resume and review_required from Electron main (#35)."""

    async def test_the_active_task_hears_every_control_message(self):
        async with Harness() as h:
            h.worker.active_task = "t-1"
            await h.send(protocol.make("takeover", "t-1", {"source": "mouse"}))
            await h.send(protocol.make("review_required", "t-1", REVIEW))
            await h.send(protocol.make("resume", "t-1"))
            h.worker.active_task = None
            self.assertEqual(
                h.session.notices,
                [("takeover", {"source": "mouse"}), ("review_required", REVIEW), ("resume", {})],
            )
            self.assertEqual(h.of(None, "error"), [])

    async def test_a_stopped_or_unknown_task_hears_nothing(self):
        async with Harness() as h:
            await h.send(request("t-1", "ignores stop"))
            await h.send(protocol.make("cancel", "t-1", {"reason": "stop"}))
            for task in ("t-1", "t-9"):
                await h.send(protocol.make("takeover", task, {"source": "keyboard"}))
                await h.send(protocol.make("review_required", task, REVIEW))
                await h.send(protocol.make("resume", task))
            self.assertEqual(h.session.notices, [])

    async def test_a_write_still_waiting_after_its_turn_hears_its_review(self):
        async with Harness() as h:
            h.worker._completed_task = "t-1"
            h.worker._open_writes["c-1"] = "t-1"
            await h.send(protocol.make("review_required", "t-1", {**REVIEW, "kind": "edit_file"}))
            await h.send(protocol.make("takeover", "t-1", {"source": "mouse"}))
            self.assertEqual([k for k, _ in h.session.notices], ["review_required"])

    async def test_a_session_without_the_hook_does_not_crash(self):
        session = FakeLiveSession({"turns": []})
        session.desktop_notice = None
        async with Harness(session) as h:
            h.worker.active_task = "t-1"
            await h.send(protocol.make("takeover", "t-1", {"source": "mouse"}))
            await h.send(protocol.make("resume", "t-1"))
            h.worker.active_task = None
            self.assertEqual(h.of(None, "error"), [])


class RouteTimingTests(unittest.IsolatedAsyncioTestCase):
    """First audio and first tool call are timed for every route, once per task (#22)."""

    async def _stages(self, harness, task_id):
        await harness.wait_for(lambda m: m["type"] == "complete" and m["task_id"] == task_id)
        return [m["payload"]["stage"] for m in harness.of(task_id, "timing")]

    async def test_a_session_without_its_own_timing_is_timed_by_the_worker(self):
        async with Harness() as h:
            await h.send(
                protocol.make("media_state", None, {"mic": "off", "screen": "off", "timing": True})
            )
            await h.send(request("t-1", "say hello"))
            self.assertEqual(await self._stages(h, "t-1"), ["turn_start", "first_audio"])
            await h.send(request("t-2", "release pipeline"))
            self.assertEqual(await self._stages(h, "t-2"), ["turn_start", "first_tool_call"])
            for message in h.out:
                if message["type"] == "timing":
                    self.assertLessEqual(set(message["payload"]), {"stage", "at_ms", "media"})

    async def test_nothing_is_timed_unless_timing_is_on(self):
        async with Harness() as h:
            await h.send(request("t-1", "say hello"))
            self.assertEqual(await self._stages(h, "t-1"), [])

    async def test_the_sessions_own_stamp_is_not_repeated(self):
        class Stamping(FakeLiveSession):
            async def events(self):
                async for event in super().events():
                    if event.kind == "audio":
                        yield LiveEvent(event.turn, "timing", stage="first_audio", at_ms=7.0)
                    yield event

        async with Harness(Stamping.from_file(FIXTURES / "live" / "diagram-flow.json")) as h:
            await h.send(
                protocol.make("media_state", None, {"mic": "off", "screen": "off", "timing": True})
            )
            await h.send(request("t-1", "say hello"))
            await self._stages(h, "t-1")
            stamps = [
                m["payload"]
                for m in h.of("t-1", "timing")
                if m["payload"]["stage"] == "first_audio"
            ]
            self.assertEqual(stamps, [{"stage": "first_audio", "at_ms": 7.0}])


if __name__ == "__main__":
    unittest.main()
