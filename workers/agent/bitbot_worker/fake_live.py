"""A scripted stand-in for the live model session.

The script maps user input to the events the model would produce, so the
worker and desktop can be exercised offline without a network, an API key or
a GPU. It is a fixture, not a model: matching is a plain substring check.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from .live import LiveEvent


class FakeLiveSession:
    name = "fake"

    def __init__(self, script: dict[str, Any]):
        self._turns = script["turns"]
        self._queue: asyncio.Queue[LiveEvent | None] = asyncio.Queue()
        self._running: dict[int, asyncio.Task[None]] = {}
        self._late: dict[int, asyncio.Task[None]] = {}
        self.frames: list[dict[str, Any]] = []
        self.images: list[tuple[str, int]] = []
        self.audio_in = 0
        self.tool_results: list[tuple[str, bool, str, str | None]] = []
        self.interrupted: list[int] = []

    @classmethod
    def from_file(cls, path: str | Path) -> FakeLiveSession:
        return cls(json.loads(Path(path).read_text(encoding="utf-8")))

    def _find(self, text: str | None) -> dict[str, Any] | None:
        for turn in self._turns:
            if text is None:
                if turn.get("match_voice"):
                    return turn
            elif any(m.lower() in text.lower() for m in turn.get("match", [])):
                return turn
        return None

    async def start(self) -> None:
        return None

    async def start_turn(self, turn: int, text: str | None) -> None:
        script = self._find(text)
        events = script["events"] if script else [{"kind": "turn_complete"}]
        task = asyncio.create_task(self._play(turn, events))
        if script and script.get("ignores_interrupt"):
            # Models and tools can deliver a result after Stop. Keep playing so
            # tests can check that the worker drops it.
            self._late[turn] = task
        else:
            self._running[turn] = task

    async def _play(self, turn: int, events: list[dict[str, Any]]) -> None:
        for n, spec in enumerate(events):
            await asyncio.sleep(spec.get("delay_ms", 0) / 1000)
            kind = spec["kind"]
            await self._queue.put(
                LiveEvent(
                    turn=turn,
                    kind=kind,
                    text=spec.get("text", ""),
                    final=spec.get("final", True),
                    call_id=spec.get("call_id", f"call-{turn}-{n}") if kind == "tool_call" else "",
                    name=spec.get("name", ""),
                    args=spec.get("args", {}),
                    # Scripts give audio as a byte count of silence.
                    data=bytes(spec.get("pcm_bytes", 0)),
                )
            )

    async def send_frame(self, frame: dict[str, Any]) -> None:
        self.frames.append(frame)

    async def send_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        self.images.append((frame_id, len(jpeg)))

    async def send_audio(self, pcm: bytes) -> None:
        self.audio_in += len(pcm)

    async def send_tool_result(
        self, call_id: str, ok: bool, detail: str, snapshot_id: str | None = None
    ) -> None:
        self.tool_results.append((call_id, ok, detail, snapshot_id))

    async def interrupt(self, turn: int) -> None:
        self.interrupted.append(turn)
        task = self._running.pop(turn, None)
        if task:
            task.cancel()

    async def events(self) -> AsyncIterator[LiveEvent]:
        while True:
            event = await self._queue.get()
            if event is None:
                return
            yield event

    async def close(self) -> None:
        for task in [*self._running.values(), *self._late.values()]:
            task.cancel()
        await self._queue.put(None)
