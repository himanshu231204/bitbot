"""Runs a recogniser beside the event loop and reports only current words."""

from __future__ import annotations

import asyncio
import queue
import sys
import threading
from collections import deque
from collections.abc import Callable
from typing import Any

from .base import Recognizer, Unavailable

Report = Callable[[str, bool], None]

# 100 ms chunks: a recogniser this far behind can no longer interrupt anything.
MAX_CHUNKS = 50
# A model call cannot be interrupted, so closing leaves a slow one behind.
CLOSE_TIMEOUT_S = 1.0


def _log(message: str) -> None:
    print(f"bitbot-worker: {message}", file=sys.stderr, flush=True)


class _Thread:
    """Runs calls in order on one daemon thread, which never holds up process exit."""

    def __init__(self) -> None:
        self._calls: queue.SimpleQueue[tuple[Callable[[], Any], asyncio.Future | None]] = (
            queue.SimpleQueue()
        )
        self._loop = asyncio.get_running_loop()
        threading.Thread(target=self._work, name="local-speech", daemon=True).start()

    async def run(self, call: Callable[..., Any], *args: Any) -> Any:
        done = self._loop.create_future()
        self._calls.put((lambda: call(*args), done))
        return await done

    def finish(self, last: Callable[[], Any]) -> None:
        """Run one more call after those waiting, then end. Does not wait."""
        self._calls.put((last, None))

    def _work(self) -> None:
        while True:
            call, done = self._calls.get()
            result: Any = None
            error: Exception | None = None
            try:
                result = call()
            except Exception as exc:
                error = exc
            if done is None:
                return
            try:
                self._loop.call_soon_threadsafe(self._settle, done, result, error)
            except RuntimeError:  # the loop closed while a slow call ran
                return

    @staticmethod
    def _settle(done: asyncio.Future, result: Any, error: Exception | None) -> None:
        if done.done():
            return
        if error is not None:
            done.set_exception(error)
        else:
            done.set_result(result)


class LocalRecognition:
    """Feeds audio to a recogniser in a thread, one chunk at a time.

    reset() makes everything heard before it void, including a result the
    recogniser is still computing, so words said to an earlier request are
    never reported under a newer one.
    """

    def __init__(self, recognizer: Recognizer, report: Report, *, max_chunks: int = MAX_CHUNKS):
        self._recognizer = recognizer
        self._report = report
        self._max_chunks = max_chunks
        self._chunks: deque[bytes] = deque()
        self._wake = asyncio.Event()
        self._generation = 0
        self._reset_due = False
        self._closing = False
        # Partial text was reported and its utterance has not ended.
        self._open = False
        self._task: asyncio.Task[None] | None = None
        self.enabled = True

    @property
    def waiting(self) -> int:
        return len(self._chunks)

    def start(self) -> None:
        self._task = asyncio.create_task(self._run())

    def feed(self, pcm: bytes) -> None:
        if not self.enabled:
            return
        if len(self._chunks) >= self._max_chunks:
            # Gaps would join words that were never said together.
            self.reset()
            self._close_utterance()
        self._chunks.append(pcm)
        self._wake.set()

    def reset(self) -> None:
        """Drop what was said so far. The caller already treats it as void."""
        self._generation += 1
        self._chunks.clear()
        self._reset_due = True
        self._wake.set()

    async def close(self) -> None:
        self._closing = True
        self.enabled = False
        self._chunks.clear()
        self._wake.set()
        if self._task is None:
            return
        await asyncio.wait({self._task}, timeout=CLOSE_TIMEOUT_S)
        self._task.cancel()

    def _close_utterance(self) -> None:
        if self._open:
            self._open = False
            self._report("", True)

    async def _run(self) -> None:
        thread = _Thread()
        try:
            await thread.run(self._recognizer.load)
            while not self._closing:
                await self._wake.wait()
                self._wake.clear()
                await self._drain(thread)
        except Unavailable as exc:
            _log(f"local speech recognition is off: {exc}")
        except Exception as exc:  # its text could quote what was said
            _log(f"local speech recognition is off: {type(exc).__name__}")
        finally:
            self.enabled = False
            self._chunks.clear()
            thread.finish(self._recognizer.close)

    async def _drain(self, thread: _Thread) -> None:
        while not self._closing and (self._reset_due or self._chunks):
            if self._reset_due:
                self._reset_due = False
                await thread.run(self._recognizer.reset)
                continue
            generation = self._generation
            found = await thread.run(self._recognizer.accept, self._chunks.popleft())
            if generation != self._generation or self._closing:
                continue
            for hypothesis in found:
                text = hypothesis.text.strip()
                if text:
                    self._open = not hypothesis.final
                    self._report(text, hypothesis.final)
                elif hypothesis.final:
                    self._close_utterance()
