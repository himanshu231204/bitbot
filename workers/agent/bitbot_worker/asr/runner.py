"""Runs a recogniser beside the event loop and reports only current words."""

from __future__ import annotations

import asyncio
import sys
from collections import deque
from collections.abc import Callable

from .base import Recognizer, Unavailable

Report = Callable[[str, bool], None]

# 100 ms chunks: a recogniser this far behind can no longer interrupt anything.
MAX_CHUNKS = 50


def _log(message: str) -> None:
    print(f"bitbot-worker: {message}", file=sys.stderr, flush=True)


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
        self._chunks.append(pcm)
        self._wake.set()

    def reset(self) -> None:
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
        try:
            await asyncio.wait_for(self._task, timeout=1)
        except (TimeoutError, asyncio.CancelledError):
            pass

    async def _run(self) -> None:
        try:
            await asyncio.to_thread(self._recognizer.load)
            while not self._closing:
                await self._wake.wait()
                self._wake.clear()
                await self._drain()
        except Unavailable as exc:
            _log(f"local speech recognition is off: {exc}")
        except Exception as exc:  # its text could quote what was said
            _log(f"local speech recognition is off: {type(exc).__name__}")
        finally:
            self.enabled = False
            self._chunks.clear()
            await asyncio.to_thread(self._recognizer.close)

    async def _drain(self) -> None:
        while not self._closing and (self._reset_due or self._chunks):
            if self._reset_due:
                self._reset_due = False
                await asyncio.to_thread(self._recognizer.reset)
                continue
            generation = self._generation
            found = await asyncio.to_thread(self._recognizer.accept, self._chunks.popleft())
            if generation != self._generation or self._closing:
                continue
            for hypothesis in found:
                text = hypothesis.text.strip()
                if text:
                    self._report(text, hypothesis.final)
