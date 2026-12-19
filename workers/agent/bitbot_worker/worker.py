"""Task bookkeeping between the desktop and the live session.

Electron main owns task IDs, authorization and dispatch. The worker's job is
narrower: forward input to the session, turn model output into proposals for
the active task, and drop everything that belongs to a task that was stopped,
superseded or already completed.
"""

from __future__ import annotations

import asyncio
import re
import sys
from collections.abc import AsyncIterator, Callable
from typing import Any

from . import protocol
from .diagram import diagram_problems
from .live import LiveEvent, LiveSession

Emit = Callable[[dict[str, Any]], None]
AudioOut = Callable[[str, bytes], bool]

# Element refs come from a read_screen snapshot, for example "e12".
ELEMENT_REF = re.compile(r"e[0-9]{1,5}")  # use fullmatch: "$" accepts a final newline
MAX_LABEL = 60


class _BadArguments(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _diagram(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    diagram = args.get("diagram")
    problems = diagram_problems(diagram)
    if problems:
        raise _BadArguments("invalid_diagram", "; ".join(problems))
    return {"based_on_frame_id": frame_id, "diagram": diagram}


def _read_screen(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    return {"based_on_frame_id": frame_id}


def _show_annotation(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, ref, label = args.get("snapshot_id"), args.get("ref"), args.get("label")
    problems = []
    if not isinstance(snapshot_id, str) or not snapshot_id:
        problems.append("snapshot_id must name the read_screen snapshot")
    if not isinstance(ref, str) or not ELEMENT_REF.fullmatch(ref):
        problems.append(f"ref {ref!r} is not an element ref such as e12 from read_screen")
    if not isinstance(label, str) or not label or len(label) > MAX_LABEL:
        problems.append(f"label must be 1 to {MAX_LABEL} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {
        "based_on_frame_id": frame_id,
        "snapshot_id": snapshot_id,
        "target": {"ref": ref},
        "label": label,
    }


def _clear_annotations(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    return {}


# Tools the model may call, the message each becomes, and how its arguments are
# checked. Every one is only a request: Electron main decides and answers with
# tool_result.
_TOOLS: dict[str, tuple[str, Callable[[dict[str, Any], str | None], dict[str, Any]]]] = {
    "draw_diagram": ("diagram_proposal", _diagram),
    "read_screen": ("read_screen", _read_screen),
    "show_annotation": ("show_annotation", _show_annotation),
    "clear_annotations": ("clear_annotations", _clear_annotations),
}


def log(message: str) -> None:
    print(f"bitbot-worker: {message}", file=sys.stderr, flush=True)


class Worker:
    def __init__(
        self,
        session: LiveSession,
        emit: Emit,
        audio_out: AudioOut | None = None,
        media: dict[str, Any] | None = None,
    ):
        self.session = session
        self._emit = emit
        self._audio_out = audio_out
        self._media = media
        self.active_task: str | None = None
        self._turn = 0
        self._turn_task: dict[int, str] = {}
        self._task_turn: dict[str, int] = {}
        self._finished: set[str] = set()
        self._completed_task: str | None = None
        self.latest_frame_id: str | None = None
        self.dropped_events = 0

    def emit(self, type_: str, task_id: str | None, payload: dict[str, Any] | None = None) -> None:
        self._emit(protocol.make(type_, task_id, payload))

    def error(self, task_id: str | None, code: str, message: str, recoverable: bool = True) -> None:
        self.emit("error", task_id, {"code": code, "message": message, "recoverable": recoverable})

    async def run(self, lines: AsyncIterator[str]) -> None:
        try:
            await self.session.start()
        except Exception as exc:
            log(f"session could not start: {type(exc).__name__}")
            self.error(None, "session_failed", f"the live session could not start: {exc}", False)
            return
        pump = asyncio.create_task(self._pump_events())
        ready: dict[str, Any] = {"session": self.session.name}
        if self._media:
            ready["media"] = self._media
        self.emit("ready", None, ready)
        try:
            async for line in lines:
                if not line.strip():
                    continue
                if not await self.handle_line(line):
                    break
        finally:
            if self.active_task:
                await self._cancel(self.active_task, "shutdown")
            await self.session.close()
            try:
                await asyncio.wait_for(pump, timeout=2)
            except (TimeoutError, asyncio.CancelledError):
                pump.cancel()

    async def handle_line(self, line: str) -> bool:
        """Handle one desktop message. Returns False when the worker should exit."""
        try:
            message = protocol.decode(line)
        except protocol.MalformedMessage as exc:
            self.error(None, "malformed_message", str(exc))
            return True

        type_, task_id, payload = message["type"], message["task_id"], message["payload"]
        if type_ == "shutdown":
            return False
        if type_ == "frame":
            self.latest_frame_id = payload["frame_id"]
            await self.session.send_frame(payload)
        elif type_ == "request":
            await self._start(task_id, payload["input"])
        elif type_ == "cancel":
            await self._cancel(task_id, payload.get("reason", "stop"))
        elif type_ == "tool_result":
            if task_id == self.active_task:
                await self.session.send_tool_result(
                    payload["call_id"],
                    payload["ok"],
                    payload.get("detail", ""),
                    payload.get("snapshot_id"),
                )
        return True

    async def _start(self, task_id: str, source: dict[str, Any]) -> None:
        if task_id in self._task_turn:
            self.error(task_id, "malformed_message", f"task_id {task_id!r} was already used")
            return
        if self.active_task:
            await self._cancel(self.active_task, "superseded")
        self._completed_task = None
        self._turn += 1
        self._turn_task[self._turn] = task_id
        self._task_turn[task_id] = self._turn
        self.active_task = task_id
        text = source["text"] if source["kind"] == "text" else None
        if text is not None:
            self.emit("transcript", task_id, {"role": "user", "text": text, "final": True})
        await self.session.start_turn(self._turn, text)

    async def _cancel(self, task_id: str, reason: str) -> None:
        # Deactivate first, so nothing the session produces from here on can
        # be emitted for this task, then ask the session to stop.
        if task_id == self.active_task:
            self.active_task = None
            self._completed_task = None
            self._finished.add(task_id)
            await self.session.interrupt(self._task_turn[task_id])
        elif self.active_task is None and task_id == self._completed_task:
            # Stop can arrive after turn_complete while buffered speech is still
            # playing; retire that turn's stream before the next request.
            self._completed_task = None
            await self.session.interrupt(self._task_turn[task_id])
        self.emit("cancel_ack", task_id, {"reason": reason})

    async def _pump_events(self) -> None:
        try:
            async for event in self.session.events():
                self._on_event(event)
        except Exception as exc:  # the session is gone; the desktop must restart it
            log(f"session failed: {type(exc).__name__}")
            self.error(
                self.active_task, "session_failed", "the live session stopped unexpectedly", False
            )

    def _on_event(self, event: LiveEvent) -> None:
        task_id = self._turn_task.get(event.turn)
        if task_id is None or task_id != self.active_task:
            self.dropped_events += 1
            return
        if event.kind == "input_transcript":
            self.emit(
                "transcript", task_id, {"role": "user", "text": event.text, "final": event.final}
            )
        elif event.kind == "output_transcript":
            self.emit(
                "transcript", task_id, {"role": "model", "text": event.text, "final": event.final}
            )
        elif event.kind == "speech":
            if event.text:
                self.emit("speech", task_id, {"text": event.text})
        elif event.kind == "audio":
            if event.data and self._audio_out:
                self._audio_out(task_id, event.data)
        elif event.kind == "interrupted":
            self.emit("interrupted", task_id)
        elif event.kind == "tool_call":
            self._on_tool_call(task_id, event)
        elif event.kind == "turn_complete":
            self.active_task = None
            self._finished.add(task_id)
            self._completed_task = task_id
            self.emit("complete", task_id)

    def _on_tool_call(self, task_id: str, event: LiveEvent) -> None:
        tool = _TOOLS.get(event.name)
        if tool is None:
            self.error(task_id, "unknown_tool", f"the model called an unknown tool {event.name!r}")
            self._reply(event.call_id, False, "unknown tool")
            return
        message_type, build = tool
        frame_id = event.frame_id if event.frame_id is not None else self.latest_frame_id
        try:
            payload = build(event.args, frame_id)
        except _BadArguments as exc:
            self.error(task_id, exc.code, str(exc))
            self._reply(event.call_id, False, f"{exc.code.replace('_', ' ')}: {exc}")
            return
        self.emit(message_type, task_id, {"call_id": event.call_id, **payload})

    def _reply(self, call_id: str, ok: bool, detail: str) -> None:
        asyncio.get_running_loop().create_task(self.session.send_tool_result(call_id, ok, detail))

    async def on_audio(self, pcm: bytes) -> None:
        """Mic audio from the media channel. The session listens continuously."""
        await self.session.send_audio(pcm)

    async def on_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        """A desktop frame from the media channel."""
        self.latest_frame_id = frame_id
        await self.session.send_frame_image(frame_id, jpeg)
