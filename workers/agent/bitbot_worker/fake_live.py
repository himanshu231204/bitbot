"""A scripted stand-in for the live model session.

The script maps user input to the events the model would produce, so the
worker and desktop can be exercised offline without a network, an API key or
a GPU. It is a fixture, not a model: matching is a plain substring check.
"""

from __future__ import annotations

import asyncio
import json
from collections import OrderedDict
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from .live import LiveEvent

MAX_FRAME_META = 16


class FakeLiveSession:
    name = "fake"

    def __init__(self, script: dict[str, Any]):
        self._turns = script["turns"]
        self._queue: asyncio.Queue[LiveEvent | None] = asyncio.Queue()
        self._running: dict[int, asyncio.Task[None]] = {}
        self._late: dict[int, asyncio.Task[None]] = {}
        self._voice_tasks: dict[int, asyncio.Task[None]] = {}
        self._late_voice: dict[int, asyncio.Task[None]] = {}
        self._adopted_voice_seq: int | None = None
        self.frames: list[dict[str, Any]] = []
        self.images: list[tuple[str, int]] = []
        self.audio_in = 0
        self.tool_results: list[tuple[str, bool, str, str | None]] = []
        self.interrupted: list[int] = []
        self.mic_state: str = "off"
        self.screen_state: str = "off"
        self.timing_enabled: bool = False
        self.media_states: list[tuple[str, str, bool]] = []
        self.frame_metadata: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._frame_images: OrderedDict[str, int] = OrderedDict()
        self.merged_frames: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self.latest_frame: dict[str, Any] | None = None
        self.memory_contexts: list[tuple[bool, list[dict[str, str]]]] = []
        self.connector_tools: list[list[dict[str, Any]]] = []
        self.forgets = 0
        self.notices: list[tuple[str, dict[str, Any]]] = []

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

    async def set_media_state(self, mic: str, screen: str, timing: bool = False) -> None:
        self.mic_state = mic
        self.screen_state = screen
        self.timing_enabled = timing
        self.media_states.append((mic, screen, timing))
        if screen != "active":
            self.frame_metadata.clear()
            self._frame_images.clear()
            self.merged_frames.clear()
            self.latest_frame = None
        if mic != "live":
            self._adopted_voice_seq = None
            for task in self._voice_tasks.values():
                task.cancel()
            self._voice_tasks.clear()

    async def set_memory_context(self, enabled: bool, items: list[dict[str, str]]) -> None:
        self.memory_contexts.append((enabled, items))

    async def set_connector_tools(self, tools: list[dict[str, Any]]) -> None:
        self.connector_tools.append(tools)

    async def forget_memory(self) -> None:
        self.forgets += 1

    async def desktop_notice(self, kind: str, payload: dict[str, Any]) -> None:
        self.notices.append((kind, payload))

    def prepare_voice_turn(self, turn_seq: int) -> bool:
        self._adopted_voice_seq = turn_seq
        return True

    def discard_voice_turn(self, turn_seq: int) -> None:
        if self._adopted_voice_seq == turn_seq:
            self._adopted_voice_seq = None
        task = self._voice_tasks.pop(turn_seq, None)
        if task is not None:
            task.cancel()

    async def start_turn(self, turn: int, text: str | None) -> None:
        if text is None and self._adopted_voice_seq is not None:
            seq = self._adopted_voice_seq
            self._adopted_voice_seq = None
            voice_task = self._voice_tasks.pop(seq, None)
            if voice_task is not None:
                self._running[turn] = voice_task
            return
        self._adopted_voice_seq = None
        script = self._find(text)
        events = script["events"] if script else [{"kind": "turn_complete"}]
        task = asyncio.create_task(self._play(turn, events))
        if script and script.get("ignores_interrupt"):
            # Models and tools can deliver a result after Stop. Keep playing so
            # tests can check that the worker drops it.
            self._late[turn] = task
        else:
            self._running[turn] = task

    def _event_from_spec(
        self, turn: int, index: int, spec: dict[str, Any], *, turn_seq: int = 0
    ) -> LiveEvent:
        kind = spec["kind"]
        return LiveEvent(
            turn=turn,
            kind=kind,
            text=spec.get("text", ""),
            final=spec.get("final", True),
            call_id=spec.get("call_id", f"call-{turn}-{index}") if kind == "tool_call" else "",
            name=spec.get("name", ""),
            args=spec.get("args", {}),
            # Scripts give audio as a byte count of silence.
            data=bytes(spec.get("pcm_bytes", 0)),
            frame_id=spec.get("frame_id"),
            turn_seq=spec.get("turn_seq", turn_seq),
            reason=spec.get("reason", ""),
            status_event=spec.get("event", spec.get("status_event", "")),
            count=spec.get("count", 0),
            stage=spec.get("stage", ""),
            at_ms=spec.get("at_ms", 0.0),
            media=spec.get("media"),
            queue_depth=spec.get("queue_depth"),
            dropped_audio=spec.get("dropped_audio"),
            dropped_frames=spec.get("dropped_frames"),
            input_tokens=spec.get("input_tokens", 0),
            output_tokens=spec.get("output_tokens", 0),
        )

    async def _play(self, turn: int, events: list[dict[str, Any]]) -> None:
        for n, spec in enumerate(events):
            await asyncio.sleep(spec.get("delay_ms", 0) / 1000)
            await self._queue.put(self._event_from_spec(turn, n, spec))

    async def _play_voice(self, turn_seq: int, events: list[dict[str, Any]]) -> None:
        try:
            for n, spec in enumerate(events):
                await asyncio.sleep(spec.get("delay_ms", 0) / 1000)
                await self._queue.put(self._event_from_spec(0, n, spec, turn_seq=turn_seq))
        finally:
            self._voice_tasks.pop(turn_seq, None)

    async def emit_event(self, event: LiveEvent) -> None:
        await self._queue.put(event)

    async def emit_voice_turn(
        self,
        turn_seq: int,
        events: list[dict[str, Any]] | None = None,
        *,
        reason: str = "speech",
        interrupted_turn: int = 0,
        ignores_interrupt: bool = False,
    ) -> None:
        await self._queue.put(
            LiveEvent(turn=interrupted_turn, kind="voice_turn", turn_seq=turn_seq, reason=reason)
        )
        if not events:
            return
        if all(spec.get("delay_ms", 0) == 0 for spec in events):
            for n, spec in enumerate(events):
                await self._queue.put(self._event_from_spec(0, n, spec, turn_seq=turn_seq))
            return
        task = asyncio.create_task(self._play_voice(turn_seq, events))
        if ignores_interrupt:
            self._late_voice[turn_seq] = task
        else:
            self._voice_tasks[turn_seq] = task

    async def emit_media_status(self, event: str, count: int, reason: str = "") -> None:
        await self._queue.put(
            LiveEvent(turn=0, kind="media_status", status_event=event, count=count, reason=reason)
        )

    async def emit_timing(
        self,
        stage: str,
        at_ms: float,
        *,
        turn: int = 0,
        turn_seq: int = 0,
        media: str | None = None,
        frame_id: str | None = None,
        queue_depth: int | None = None,
        dropped_audio: int | None = None,
        dropped_frames: int | None = None,
    ) -> None:
        await self._queue.put(
            LiveEvent(
                turn=turn,
                kind="timing",
                turn_seq=turn_seq,
                stage=stage,
                at_ms=at_ms,
                media=media,
                frame_id=frame_id,
                queue_depth=queue_depth,
                dropped_audio=dropped_audio,
                dropped_frames=dropped_frames,
            )
        )

    def _newest_merged_frame(self) -> dict[str, Any] | None:
        best: dict[str, Any] | None = None
        best_ts = float("-inf")
        for fid, meta in self.frame_metadata.items():
            ts = float(meta.get("captured_at_ms", 0))
            if ts >= best_ts:
                best_ts = ts
                best = self.merged_frames.get(fid)
        return best

    def _merge_frame(self, frame_id: str) -> None:
        meta = self.frame_metadata.get(frame_id)
        image_bytes = self._frame_images.get(frame_id)
        merged: dict[str, Any] = {"frame_id": frame_id}
        if meta is not None:
            merged["captured_at_ms"] = meta.get("captured_at_ms")
            merged["displays"] = meta.get("displays")
        if image_bytes is not None:
            merged["image_bytes"] = image_bytes
        self.merged_frames[frame_id] = merged
        self.merged_frames.move_to_end(frame_id)
        while len(self.merged_frames) > MAX_FRAME_META:
            evicted_id, _ = self.merged_frames.popitem(last=False)
            self.frame_metadata.pop(evicted_id, None)
            self._frame_images.pop(evicted_id, None)
        newest = self._newest_merged_frame()
        if meta is None or newest is None:
            self.latest_frame = merged
        elif float(meta.get("captured_at_ms", 0)) >= float(newest.get("captured_at_ms", 0)):
            self.latest_frame = merged
        elif (
            self.latest_frame is None
            or self.latest_frame["frame_id"] in self.frame_metadata
            or self.latest_frame["frame_id"] not in self.merged_frames
        ):
            self.latest_frame = newest

    async def send_frame(self, frame: dict[str, Any]) -> None:
        self.frames.append(frame)
        frame_id = frame.get("frame_id")
        if isinstance(frame_id, str) and frame_id:
            self.frame_metadata[frame_id] = dict(frame)
            self.frame_metadata.move_to_end(frame_id)
            self._merge_frame(frame_id)

    async def send_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        self.images.append((frame_id, len(jpeg)))
        self._frame_images[frame_id] = len(jpeg)
        self._frame_images.move_to_end(frame_id)
        self._merge_frame(frame_id)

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
        for task in [
            *self._running.values(),
            *self._late.values(),
            *self._voice_tasks.values(),
            *self._late_voice.values(),
        ]:
            task.cancel()
        await self._queue.put(None)
