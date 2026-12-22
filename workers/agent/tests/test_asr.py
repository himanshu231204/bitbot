"""Local speech recognition: the runner, the worker's tagging and the optional adapter.

A scripted recogniser stands in for a model. No audio is recorded or stored.
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from array import array
from pathlib import Path
from unittest import mock

from bitbot_worker import protocol
from bitbot_worker.asr import Hypothesis, LocalRecognition, Unavailable
from bitbot_worker.asr import faster_whisper as adapter

from .helpers import VALIDATOR, Harness, request

CHUNK = bytes(3200)


class ScriptedRecognizer:
    """Answers each chunk with the next scripted list of hypotheses."""

    def __init__(self, *script: list[Hypothesis], fail_load: bool = False) -> None:
        self.script = list(script)
        self.fail_load = fail_load
        self.calls: list[str] = []
        self.gate = threading.Event()
        self.gate.set()

    def load(self) -> None:
        self.calls.append("load")
        if self.fail_load:
            raise Unavailable("no model")

    def accept(self, pcm: bytes) -> list[Hypothesis]:
        self.calls.append("accept")
        self.gate.wait(5)
        step = self.script.pop(0) if self.script else []
        if step == "boom":
            raise RuntimeError("CANARY words the user said")
        return step

    def reset(self) -> None:
        self.calls.append("reset")

    def close(self) -> None:
        self.calls.append("close")


async def until(check, timeout: float = 2.0) -> None:
    async def poll() -> None:
        while not check():
            await asyncio.sleep(0.005)

    await asyncio.wait_for(poll(), timeout)


class RunnerTest(unittest.IsolatedAsyncioTestCase):
    def start(self, recognizer, **options):
        out: list[tuple[str, bool]] = []
        runner = LocalRecognition(
            recognizer, lambda text, final: out.append((text, final)), **options
        )
        self.addAsyncCleanup(runner.close)
        runner.start()
        return runner, out

    async def test_reports_partials_and_finals_in_order(self):
        recognizer = ScriptedRecognizer(
            [Hypothesis("Brave", False)], [], [Hypothesis("Brave kholo", True)]
        )
        runner, out = self.start(recognizer)
        for _ in range(3):
            runner.feed(CHUNK)
        await until(lambda: len(out) == 2)
        self.assertEqual(out, [("Brave", False), ("Brave kholo", True)])
        self.assertEqual(recognizer.calls[0], "load")

    async def test_blank_text_is_not_reported(self):
        runner, out = self.start(
            ScriptedRecognizer([Hypothesis("  ", True)], [Hypothesis(" hi ", True)])
        )
        runner.feed(CHUNK)
        runner.feed(CHUNK)
        await until(lambda: len(out) == 1)
        self.assertEqual(out, [("hi", True)])

    async def test_a_result_computed_before_reset_is_dropped(self):
        recognizer = ScriptedRecognizer([Hypothesis("stop", True)], [Hypothesis("new", True)])
        recognizer.gate.clear()
        runner, out = self.start(recognizer)
        runner.feed(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        runner.reset()
        recognizer.gate.set()
        runner.feed(CHUNK)
        await until(lambda: len(out) == 1)
        self.assertEqual(out, [("new", True)])
        self.assertIn("reset", recognizer.calls)

    async def test_a_slow_recogniser_starts_over_instead_of_queueing_without_limit(self):
        recognizer = ScriptedRecognizer([Hypothesis("old", True)], [Hypothesis("new", True)])
        recognizer.gate.clear()
        runner, out = self.start(recognizer, max_chunks=3)
        runner.feed(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        for _ in range(4):
            runner.feed(CHUNK)
        self.assertLessEqual(runner.waiting, 3)
        recognizer.gate.set()
        await until(lambda: len(out) == 1)
        self.assertEqual(out, [("new", True)])

    async def test_an_utterance_lost_to_a_full_queue_is_reported_as_void(self):
        recognizer = ScriptedRecognizer([Hypothesis("open notepad", False)])
        runner, out = self.start(recognizer, max_chunks=3)
        runner.feed(CHUNK)
        await until(lambda: len(out) == 1)
        recognizer.gate.clear()
        for _ in range(5):
            runner.feed(CHUNK)
        self.assertEqual(out, [("open notepad", False), ("", True)])
        recognizer.gate.set()

    async def test_an_empty_final_closes_a_partial_and_is_otherwise_silent(self):
        runner, out = self.start(
            ScriptedRecognizer(
                [Hypothesis("", True)], [Hypothesis("hm", False)], [Hypothesis(" ", True)]
            )
        )
        for _ in range(3):
            runner.feed(CHUNK)
        await until(lambda: len(out) == 2)
        self.assertEqual(out, [("hm", False), ("", True)])

    async def test_closing_never_waits_for_a_recogniser_that_hangs(self):
        recognizer = ScriptedRecognizer()
        recognizer.accept = lambda pcm: threading.Event().wait()
        runner, _ = self.start(recognizer)
        runner.feed(CHUNK)
        await until(lambda: runner.waiting == 0)
        await asyncio.sleep(0.02)
        started = time.monotonic()
        await runner.close()
        self.assertLess(time.monotonic() - started, 1.5)

    def test_a_hung_recogniser_does_not_keep_the_process_alive(self):
        script = (
            "import asyncio, threading\n"
            "from bitbot_worker.asr import LocalRecognition\n"
            "class Hung:\n"
            "    def load(self): threading.Event().wait()\n"
            "    def close(self): pass\n"
            "async def main():\n"
            "    runner = LocalRecognition(Hung(), lambda text, final: None)\n"
            "    runner.start()\n"
            "    await asyncio.sleep(0.1)\n"
            "    await runner.close()\n"
            "asyncio.run(main())\n"
        )
        cwd = Path(__file__).resolve().parent.parent
        done = subprocess.run([sys.executable, "-c", script], cwd=cwd, timeout=10)
        self.assertEqual(done.returncode, 0)

    async def test_a_missing_model_or_a_crash_turns_recognition_off_without_logging_words(self):
        for recognizer in (ScriptedRecognizer(fail_load=True), ScriptedRecognizer("boom")):
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                runner, out = self.start(recognizer)
                runner.feed(CHUNK)
                await until(lambda runner=runner: not runner.enabled)
            runner.feed(CHUNK)
            self.assertEqual(out, [])
            self.assertEqual(runner.waiting, 0)
            self.assertIn("local speech recognition is off", err.getvalue())
            self.assertNotIn("CANARY", err.getvalue())


class WorkerTest(unittest.IsolatedAsyncioTestCase):
    async def harness(self, *script) -> tuple[Harness, ScriptedRecognizer]:
        recognizer = ScriptedRecognizer(*script)
        h = Harness(recognizer=recognizer)
        await h.__aenter__()
        self.addAsyncCleanup(h.__aexit__)
        await h.send(protocol.make("media_state", None, {"mic": "live", "screen": "off"}))
        return h, recognizer

    @staticmethod
    def local(h: Harness) -> list[tuple[str | None, str, bool]]:
        return [
            (m["task_id"], m["payload"]["text"], m["payload"]["final"])
            for m in h.out
            if m["type"] == "transcript" and m["payload"].get("source") == "local"
        ]

    async def test_words_are_tagged_with_no_task_then_the_running_one_then_the_finished_one(self):
        h, _ = await self.harness(
            [Hypothesis("one", True)], [Hypothesis("two", True)], [Hypothesis("three", True)]
        )
        await h.worker.on_audio(CHUNK)
        await until(lambda: len(self.local(h)) == 1)
        await h.send(request("t-1", "nothing matches this"))
        # The scripted session completes an unknown request at once.
        await h.wait_for(lambda m: m["type"] == "complete")
        await h.worker.on_audio(CHUNK)
        await until(lambda: len(self.local(h)) == 2)
        h.worker.active_task = "t-9"
        await h.worker.on_audio(CHUNK)
        await until(lambda: len(self.local(h)) == 3)
        h.worker.active_task = None
        self.assertEqual(
            self.local(h), [(None, "one", True), ("t-1", "two", True), ("t-9", "three", True)]
        )
        for message in h.out:
            self.assertEqual(list(VALIDATOR.iter_errors(message)), [], message)

    async def test_words_said_before_a_typed_request_never_reach_it(self):
        h, recognizer = await self.harness([Hypothesis("stop", True)])
        recognizer.gate.clear()
        await h.worker.on_audio(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        await h.send(request("t-1", "nothing matches this"))
        recognizer.gate.set()
        await until(lambda: "reset" in recognizer.calls)
        self.assertEqual(self.local(h), [])

    async def test_stop_and_a_muted_mic_drop_words_still_being_recognised(self):
        for message in (
            protocol.make("cancel", "t-1", {"reason": "stop"}),
            protocol.make("media_state", None, {"mic": "muted", "screen": "off"}),
        ):
            h, recognizer = await self.harness([Hypothesis("open notepad", True)])
            await h.send(request("t-1", "nothing matches this"))
            await until(lambda r=recognizer: "reset" in r.calls)
            recognizer.calls.clear()
            recognizer.gate.clear()
            await h.worker.on_audio(CHUNK)
            await until(lambda r=recognizer: "accept" in r.calls)
            await h.send(message)
            recognizer.gate.set()
            await until(lambda r=recognizer: "reset" in r.calls)
            self.assertEqual(self.local(h), [], message["type"])

    async def test_stop_with_no_task_drops_words_still_being_recognised_and_is_acknowledged(self):
        h, recognizer = await self.harness([Hypothesis("open notepad", True)])
        recognizer.gate.clear()
        await h.worker.on_audio(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        await h.send(protocol.make("cancel", None, {"reason": "stop"}))
        recognizer.gate.set()
        await until(lambda: "reset" in recognizer.calls)
        self.assertEqual(self.local(h), [])
        acks = [m for m in h.out if m["type"] == "cancel_ack"]
        self.assertEqual([(m["task_id"], m["payload"]) for m in acks], [(None, {"reason": "stop"})])

    async def test_a_muted_mic_is_never_recognised_and_the_session_still_gets_live_audio(self):
        h, recognizer = await self.harness()
        await h.worker.on_audio(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        self.assertEqual(h.session.audio_in, len(CHUNK))
        await h.send(protocol.make("media_state", None, {"mic": "muted", "screen": "off"}))
        recognizer.calls.clear()
        await h.worker.on_audio(CHUNK)
        await asyncio.sleep(0.02)
        self.assertNotIn("accept", recognizer.calls)

    async def test_the_words_a_voice_turn_grew_from_keep_being_recognised(self):
        h, recognizer = await self.harness([Hypothesis("Brave kholo aur", False)])
        recognizer.gate.clear()
        await h.worker.on_audio(CHUNK)
        await until(lambda: "accept" in recognizer.calls)
        await h.session.emit_voice_turn(1, [{"kind": "input_transcript", "text": "Brave"}])
        await h.wait_for(lambda m: m["type"] == "voice_turn")
        await h.send(protocol.make("request", "t-1", {"input": {"kind": "voice", "turn_seq": 1}}))
        recognizer.gate.set()
        await until(lambda: len(self.local(h)) == 1)
        self.assertEqual(self.local(h), [("t-1", "Brave kholo aur", False)])
        self.assertNotIn("reset", recognizer.calls)


class FakeModel:
    texts: list[str] = []
    made: list[tuple] = []

    def __init__(self, *args, **kwargs):
        FakeModel.made.append((args, kwargs))

    def transcribe(self, audio, **kwargs):
        text = FakeModel.texts.pop(0)
        # faster-whisper returns lazy segments, so work happens while iterating.
        return (types.SimpleNamespace(text=part) for part in [text]), None


def tone(ms: int, level: int = 6000) -> bytes:
    import math
    import struct

    n = 16 * ms
    return struct.pack(
        f"<{n}h", *(int(level * math.sin(2 * math.pi * 200 * i / 16000)) for i in range(n))
    )


class FasterWhisperTest(unittest.TestCase):
    def setUp(self):
        FakeModel.texts = []
        FakeModel.made = []
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name)
        module = types.SimpleNamespace(WhisperModel=FakeModel)
        numpy = types.SimpleNamespace(
            int16="int16", float32="float32", frombuffer=lambda data, dtype: _Array(data)
        )
        patch = mock.patch.dict("sys.modules", {"faster_whisper": module, "numpy": numpy})
        patch.start()
        self.addCleanup(patch.stop)

    def complete_model(self):
        for name in adapter.REQUIRED_FILES:
            (self.path / name).write_bytes(b"x")

    def test_a_model_name_or_a_partial_folder_is_refused_before_anything_could_be_downloaded(self):
        for path in ("small", str(self.path / "missing"), str(self.path)):
            with self.assertRaises(Unavailable):
                adapter.FasterWhisperRecognizer(path).load()
        # Without tokenizer.json the library would fetch one.
        self.complete_model()
        (self.path / "tokenizer.json").unlink()
        with self.assertRaises(Unavailable):
            adapter.FasterWhisperRecognizer(str(self.path)).load()
        self.assertEqual(FakeModel.made, [])

    def test_a_missing_package_is_unavailable_not_a_crash(self):
        self.complete_model()
        with mock.patch.dict("sys.modules", {"faster_whisper": None}):
            with self.assertRaises(Unavailable):
                adapter.FasterWhisperRecognizer(str(self.path)).load()

    def test_the_model_is_opened_from_local_files_only(self):
        self.complete_model()
        adapter.FasterWhisperRecognizer(str(self.path)).load()
        (args, kwargs) = FakeModel.made[0]
        self.assertEqual(args, (str(self.path),))
        self.assertIs(kwargs["local_files_only"], True)

    def recognise(self, *parts: bytes) -> list[Hypothesis]:
        self.complete_model()
        recognizer = adapter.FasterWhisperRecognizer(str(self.path))
        recognizer.load()
        out = []
        for part in parts:
            for i in range(0, len(part), 3200):
                out.extend(recognizer.accept(part[i : i + 3200]))
        return out

    def spoken(self, *steps, max_chunks: int = 50) -> list[tuple[str, bool]]:
        """Run words through the real runner and segmentation.

        A step is a word, "pause", "breath" (a gap too short to end a sentence)
        or "reset". Each word is a tone of its own level, which stands in for
        what a model would recognise.
        """
        words = [s for s in steps if s not in ("pause", "breath", "reset")]
        levels = {word: 3000 + 1500 * i for i, word in enumerate(dict.fromkeys(words))}

        def heard(audio, **_):
            samples = array("h", bytes(audio.data))
            out: list[str] = []
            for i in range(0, len(samples), 1600):
                peak = max(map(abs, samples[i : i + 1600]), default=0)
                word = next((w for w, level in levels.items() if abs(level - peak) < 200), None)
                if word and (not out or out[-1] != word):
                    out.append(word)
            return [types.SimpleNamespace(text=" ".join(out))], None

        self.complete_model()
        recognizer = adapter.FasterWhisperRecognizer(str(self.path))
        out: list[tuple[str, bool]] = []

        async def run() -> None:
            runner = LocalRecognition(
                recognizer, lambda text, final: out.append((text, final)), max_chunks=max_chunks
            )
            loaded = threading.Event()
            load = recognizer.load

            def slow_load():
                load()
                recognizer._model.transcribe = heard
                loaded.wait(5)

            recognizer.load = slow_load
            runner.start()
            if max_chunks >= 50:
                loaded.set()
            audio_fed = False
            for step in steps:
                if step == "reset":
                    await until(lambda: runner.waiting == 0)
                    runner.reset()
                    continue
                if step == "pause":
                    audio = bytes(3200 * 8)
                elif step == "breath":
                    audio = bytes(3200 * 2)
                else:
                    audio = tone(300, levels[step])
                for i in range(0, len(audio), 3200):
                    runner.feed(audio[i : i + 3200])
                    if loaded.is_set():
                        await until(lambda: runner.waiting == 0)
                # The model finishes loading only after the first sentence is over.
                if step == "pause" and audio_fed:
                    loaded.set()
                audio_fed = audio_fed or step != "pause"
            await until(lambda: runner.waiting == 0)
            await asyncio.sleep(0.05)
            await runner.close()

        asyncio.run(run())
        return out

    def finals(self, *steps, **options) -> list[str]:
        return [text for text, final in self.spoken(*steps, **options) if final and text]

    def test_a_whole_sentence_is_heard_after_a_pause(self):
        self.assertEqual(
            self.finals("pause", "dont", "open", "notepad", "pause"), ["dont open notepad"]
        )

    def test_the_rest_of_a_sentence_cut_by_a_reset_is_never_reported(self):
        for steps in (
            ("pause", "dont", "reset", "open", "notepad", "pause"),
            ("pause", "dont", "reset", "breath", "open", "notepad", "pause"),
            ("pause", "Brave", "mat", "reset", "kholo", "pause"),
        ):
            self.assertEqual(self.finals(*steps), [], steps)
        self.assertEqual(
            self.finals(
                "pause", "dont", "reset", "open", "notepad", "pause", "open", "brave", "pause"
            ),
            ["open brave"],
        )

    def test_the_rest_of_a_sentence_cut_by_a_full_queue_is_never_reported(self):
        # Nothing is read until the model has loaded, so the queue overflows.
        for size in range(6, 20):
            finals = self.finals(
                "pause",
                "dont",
                "open",
                "notepad",
                "pause",
                "open",
                "brave",
                "pause",
                max_chunks=size,
            )
            self.assertNotIn("open notepad", finals, size)
            self.assertNotIn("notepad", finals, size)

    def test_speech_already_under_way_when_the_mic_opens_is_not_reported(self):
        self.assertEqual(self.finals("open", "notepad", "pause"), [])

    def test_a_sentence_too_long_to_hold_is_void_and_so_is_its_end(self):
        with mock.patch.object(adapter, "MAX_UTTERANCE_MS", 1000):
            out = self.spoken("pause", "please", "dont", "ever", "open", "notepad", "pause")
        self.assertEqual([entry for entry in out if entry[1]], [("", True)])

    def test_speech_gives_partials_and_one_final_after_a_pause(self):
        FakeModel.texts = [" Brave", " Brave kholo", " Brave kholo."]
        out = self.recognise(bytes(3200 * 6), tone(1200), bytes(3200 * 10))
        self.assertEqual(
            out,
            [
                Hypothesis("Brave", False),
                Hypothesis("Brave kholo", False),
                Hypothesis("Brave kholo.", True),
            ],
        )

    def test_lasting_noise_is_neither_transcribed_for_ever_nor_blocks_what_follows(self):
        FakeModel.texts = ["never"] * 200
        self.complete_model()
        recognizer = adapter.FasterWhisperRecognizer(str(self.path))
        recognizer.load()
        for _ in range(600):  # a minute of a loud fan
            self.assertEqual(recognizer.accept(tone(100, 700)), [])
        found = []
        for part in [tone(700, 9000), *[tone(100, 700)] * 7]:
            for i in range(0, len(part), 3200):
                found.extend(recognizer.accept(part[i : i + 3200]))
        self.assertEqual([h.final for h in found], [False, True])

    def test_silence_is_never_transcribed(self):
        self.assertEqual(self.recognise(bytes(3200 * 50)), [])


class _Array:
    def __init__(self, data):
        self.data = data

    def astype(self, _dtype):
        return self

    def __truediv__(self, _n):
        return self


class CommandLineTest(unittest.TestCase):
    def test_recognition_is_off_unless_a_model_folder_is_named(self):
        from bitbot_worker.__main__ import local_recognizer

        self.assertIsNone(local_recognizer(None, {}))
        self.assertIsNone(local_recognizer(None, {"BITBOT_ASR_MODEL": "  "}))
        self.assertEqual(local_recognizer("/m", {}).model_path, "/m")
        self.assertEqual(local_recognizer(None, {"BITBOT_ASR_MODEL": "/n"}).model_path, "/n")


if __name__ == "__main__":
    unittest.main()
