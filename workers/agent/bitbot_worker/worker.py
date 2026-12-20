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
import time
from collections import OrderedDict
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

from . import protocol
from .diagram import diagram_problems
from .live import LiveEvent, LiveSession

Emit = Callable[[dict[str, Any]], None]
AudioOut = Callable[[str, bytes], bool]

MAX_RECALL_QUERY = 300
MAX_PREFERENCE = 200
# A recap names what was asked and what BitBot said, kept short on purpose.
RECAP_USER_CHARS = 200
RECAP_MODEL_CHARS = 250

# Element refs come from a read_screen snapshot, for example "e12".
ELEMENT_REF = re.compile(r"e[0-9]{1,5}")  # use fullmatch: "$" accepts a final newline
MAX_LABEL = 60
MAX_EXPECT_NAME = 120
MAX_APP = 60
MAX_PATH = 260
MAX_CONTENT = 65536
_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")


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


DRAW_COLORS = {"mint", "red", "yellow", "blue", "white"}
MAX_DRAW_SHAPES = 24
MAX_STROKE_POINTS = 64


def _number_in(value: Any, low: float, high: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high


def _point_ok(value: Any) -> bool:
    return (
        isinstance(value, list) and len(value) == 2 and all(_number_in(v, 0, 1000) for v in value)
    )


def draw_shape_problems(shape: Any) -> list[str]:
    """Mirror of the draw_shape rules in message.v0.schema.json (coordinates 0 to 1000)."""
    if not isinstance(shape, dict):
        return ["a shape must be an object"]
    kind = shape.get("kind")
    allowed = {"kind", "color", "label"}
    problems: list[str] = []
    if kind == "arrow":
        allowed |= {"from", "to"}
        for end in ("from", "to"):
            if not _point_ok(shape.get(end)):
                problems.append(f"arrow {end} must be [x, y] between 0 and 1000")
    elif kind in ("box", "ellipse", "highlight"):
        allowed |= {"at", "size"}
        if not _point_ok(shape.get("at")):
            problems.append(f"{kind} at must be [x, y] between 0 and 1000")
        size = shape.get("size")
        if not (
            isinstance(size, list) and len(size) == 2 and all(_number_in(v, 1, 1000) for v in size)
        ):
            problems.append(f"{kind} size must be [width, height] between 1 and 1000")
    elif kind == "stroke":
        allowed = {"kind", "color", "points"}
        points = shape.get("points")
        if not (
            isinstance(points, list)
            and 2 <= len(points) <= MAX_STROKE_POINTS
            and all(_point_ok(pt) for pt in points)
        ):
            problems.append(f"stroke needs 2 to {MAX_STROKE_POINTS} points between 0 and 1000")
    elif kind == "text":
        allowed = {"kind", "color", "at", "text"}
        if not _point_ok(shape.get("at")):
            problems.append("text at must be [x, y] between 0 and 1000")
        text = shape.get("text")
        if not isinstance(text, str) or not text or len(text) > MAX_LABEL:
            problems.append(f"text must be 1 to {MAX_LABEL} characters")
    else:
        return [f"shape kind {kind!r} is not arrow, box, ellipse, highlight, stroke or text"]
    if "color" in shape and shape["color"] not in DRAW_COLORS:
        problems.append("color must be mint, red, yellow, blue or white")
    if "label" in shape and (
        not isinstance(shape["label"], str) or not shape["label"] or len(shape["label"]) > MAX_LABEL
    ):
        problems.append(f"label must be 1 to {MAX_LABEL} characters")
    extra = set(shape) - allowed
    if extra:
        problems.append(f"unexpected fields {sorted(extra)}")
    return problems


def _draw_on_screen(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    mode, shapes = args.get("mode", "replace"), args.get("shapes")
    problems = []
    if not frame_id:
        problems.append("no screen frame has been seen yet, so there is nothing to draw on")
    if mode not in ("replace", "add"):
        problems.append("mode must be replace or add")
    if not isinstance(shapes, list) or not 1 <= len(shapes) <= MAX_DRAW_SHAPES:
        problems.append(f"shapes must hold 1 to {MAX_DRAW_SHAPES} shapes")
    else:
        for i, shape in enumerate(shapes):
            problems += [f"shape {i}: {p}" for p in draw_shape_problems(shape)]
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {"based_on_frame_id": frame_id, "mode": mode, "shapes": shapes}


def _clear_annotations(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    return {}


def _click_element(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, ref, expect_name = (
        args.get("snapshot_id"),
        args.get("ref"),
        args.get("expect_name"),
    )
    problems = []
    if not isinstance(snapshot_id, str) or not snapshot_id:
        problems.append("snapshot_id must name the read_screen snapshot")
    if not isinstance(ref, str) or not ELEMENT_REF.fullmatch(ref):
        problems.append(f"ref {ref!r} is not an element ref such as e12 from read_screen")
    if (
        not isinstance(expect_name, str)
        or not expect_name.strip()
        or len(expect_name) > MAX_EXPECT_NAME
    ):
        problems.append(f"expect_name must be 1 to {MAX_EXPECT_NAME} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {
        "based_on_frame_id": frame_id,
        "snapshot_id": snapshot_id,
        "target": {"ref": ref},
        "expect": {"name": expect_name},
    }


INPUT_KEYS = ("Tab", "Shift+Tab", "Left", "Right", "Up", "Down", "Home", "End")
INPUT_FORBIDDEN = re.compile(
    r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]"
)


def _desktop_input(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, value = args.get("snapshot_id"), args.get("input")
    if set(args) != {"snapshot_id", "input"} or not isinstance(snapshot_id, str) or not snapshot_id:
        raise _BadArguments("invalid_arguments", "A current screen snapshot is required.")
    if not isinstance(value, dict):
        raise _BadArguments("invalid_arguments", "Input must be a supported object.")
    kind = value.get("kind")
    valid = False
    if kind == "type_text":
        text = value.get("text")
        valid = (
            set(value) == {"kind", "text"}
            and isinstance(text, str)
            and 1 <= len(text) <= 256
            and not INPUT_FORBIDDEN.search(text)
        )
    elif kind == "press_key":
        valid = set(value) == {"kind", "key"} and value.get("key") in INPUT_KEYS
    elif kind == "scroll":
        pages = value.get("pages")
        valid = (
            set(value) == {"kind", "direction", "pages"}
            and value.get("direction") in ("up", "down")
            and type(pages) is int
            and 1 <= pages <= 3
        )
    if not valid:
        raise _BadArguments("invalid_arguments", "Invalid or unsupported desktop input.")
    return {"based_on_frame_id": frame_id, "snapshot_id": snapshot_id, "input": value}


def _open_app(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    app = args.get("app")
    if not isinstance(app, str):
        raise _BadArguments("invalid_arguments", "app must be a name such as Notepad")
    app = app.strip()
    if not app:
        raise _BadArguments("invalid_arguments", "app must not be empty")
    if len(app) > MAX_APP:
        raise _BadArguments("invalid_arguments", f"app must be 1 to {MAX_APP} characters")
    return {"app": app}


def _edit_file(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    path = args.get("path")
    content = args.get("content")
    problems: list[str] = []
    if not isinstance(path, str):
        problems.append("path must name a file in the shared folder")
    else:
        path = path.strip()
        if not path:
            problems.append("path must not be empty")
        elif len(path) > MAX_PATH:
            problems.append(f"path must be at most {MAX_PATH} characters")
        elif _DRIVE_PREFIX.match(path) or path.startswith(("\\", "/")):
            problems.append("path must be relative, not a drive, UNC or rooted path")
        elif ".." in re.split(r"[\\/]", path):
            # Same rule as message.v0.schema.json: no ".." path segment.
            problems.append("path must stay inside the shared folder (no '..')")
    if not isinstance(content, str):
        problems.append("content must be text")
    elif len(content) > MAX_CONTENT:
        problems.append(f"content must be at most {MAX_CONTENT} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {"path": path, "content": content}


def _recall_memory(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    query = args.get("query")
    if not isinstance(query, str) or not query.strip() or len(query) > MAX_RECALL_QUERY:
        raise _BadArguments(
            "invalid_arguments", f"query must be 1 to {MAX_RECALL_QUERY} characters of text"
        )
    return {"query": query.strip()}


def _one_line(text: str, limit: int) -> str:
    """Collapse whitespace, then cut to limit characters with an ellipsis."""
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "\u2026"


@dataclass
class _TaskNotes:
    """What one task said and did, for the recap the worker proposes at its end.

    Transcript events carry the text so far; a final one closes a segment.
    Held in worker memory only until the recap is sent or the task is stopped.
    """

    parts: dict[str, list[str]] = field(default_factory=lambda: {"user": [], "model": []})
    partial: dict[str, str] = field(default_factory=lambda: {"user": "", "model": ""})
    diagrams: int = 0

    def add(self, role: str, text: str, final: bool) -> None:
        if role not in self.parts:
            return
        if final:
            if text:
                self.parts[role].append(text)
            self.partial[role] = ""
        else:
            self.partial[role] = text

    def said(self, role: str) -> str:
        segments = [*self.parts[role], self.partial[role]]
        return " ".join(" ".join(s.split()) for s in segments if s.strip())

    def recap(self) -> str | None:
        user = _one_line(self.said("user"), RECAP_USER_CHARS)
        model = _one_line(self.said("model"), RECAP_MODEL_CHARS)
        pieces = []
        if user:
            pieces.append(f'Asked: "{user}".')
        if model:
            pieces.append(f'BitBot said: "{model}".')
        if self.diagrams:
            pieces.append("Drew a diagram." if self.diagrams == 1 else "Drew diagrams.")
        return " ".join(pieces) or None


# Tools the model may call, the message each becomes, and how its arguments are
# checked. Every one is only a request: Electron main decides and answers with
# tool_result.
_TOOLS: dict[str, tuple[str, Callable[[dict[str, Any], str | None], dict[str, Any]]]] = {
    "draw_diagram": ("diagram_proposal", _diagram),
    "read_screen": ("read_screen", _read_screen),
    "show_annotation": ("show_annotation", _show_annotation),
    "clear_annotations": ("clear_annotations", _clear_annotations),
    "click_element": ("click_element", _click_element),
    "desktop_input": ("desktop_input", _desktop_input),
    "open_app": ("open_app", _open_app),
    "edit_file": ("edit_file", _edit_file),
    "draw_on_screen": ("draw_on_screen", _draw_on_screen),
    "recall_memory": ("recall_memory", _recall_memory),
}

MAX_FRAME_META = 16
MAX_PENDING_VOICE_EVENTS = 256
MAX_PENDING_VOICE_TURNS = 8
MAX_RETIRED_VOICE_SEQS = 256

_MEDIA_STATUS_EVENTS = {
    "audio_dropped",
    "frame_dropped",
    "discontinuity",
    "reconnecting",
    "reconnected",
}
_MEDIA_STATUS_REASONS = {
    "backpressure",
    "mute",
    "pause",
    "reconnect",
    "go_away",
    "stream_error",
    "timeout",
}
_TIMING_STAGES = {
    "frame_arrived",
    "turn_start",
    "speech_end",
    "provider_send",
    "first_response",
    "first_audio",
    "first_tool_call",
    "reconnect_start",
    "reconnect_done",
}
_SESSION_TIMING_STAGES = {
    "frame_arrived",
    "provider_send",
    "reconnect_start",
    "reconnect_done",
}
_TIMING_MEDIA = {"audio", "frame", "text"}


@dataclass
class _PendingVoiceTurn:
    turn_seq: int
    reason: str
    started_at_ms: float
    events: list[LiveEvent] = field(default_factory=list)


def log(message: str) -> None:
    print(f"bitbot-worker: {message}", file=sys.stderr, flush=True)


class Worker:
    def __init__(
        self,
        session: LiveSession,
        emit: Emit,
        audio_out: AudioOut | None = None,
        media: dict[str, Any] | None = None,
        *,
        max_frame_meta: int = MAX_FRAME_META,
        max_pending_voice_events: int = MAX_PENDING_VOICE_EVENTS,
    ):
        self.session = session
        self._emit = emit
        self._audio_out = audio_out
        self._media = media
        self._max_frame_meta = max_frame_meta
        self._max_pending_voice_events = max_pending_voice_events
        self.active_task: str | None = None
        self._turn = 0
        self._turn_task: dict[int, str] = {}
        self._task_turn: dict[str, int] = {}
        self._finished: set[str] = set()
        self._completed_task: str | None = None
        # Write proposals (open_app, edit_file) are non-blocking for the model,
        # so the turn often completes while the user is still confirming. Their
        # results are forwarded for the just-completed task too: call_id -> task_id.
        self._open_writes: dict[str, str] = {}
        self.latest_frame_id: str | None = None
        self.dropped_events = 0
        self._media_state_set = False
        self._mic_state = "off"
        self._screen_state = "off"
        self._timing_enabled = False
        self._frame_meta: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._frame_images: OrderedDict[str, int] = OrderedDict()
        self._frame_order: OrderedDict[str, None] = OrderedDict()
        self._pending_voice: OrderedDict[int, _PendingVoiceTurn] = OrderedDict()
        self._latest_pending_voice_seq: int | None = None
        self._active_voice_seq: int | None = None
        self._active_turn_start_sent = False
        self._retired_voice_seqs: OrderedDict[int, None] = OrderedDict()
        # Long-term memory belongs to Electron main. This only records whether
        # the user turned it on, and what each task said, to propose a recap.
        self._memory_enabled = False
        self._notes: dict[str, _TaskNotes] = {}
        self._no_recap: set[str] = set()

    def emit(self, type_: str, task_id: str | None, payload: dict[str, Any] | None = None) -> None:
        self._emit(protocol.make(type_, task_id, payload))

    def error(self, task_id: str | None, code: str, message: str, recoverable: bool = True) -> None:
        self.emit("error", task_id, {"code": code, "message": message, "recoverable": recoverable})

    def frame_metadata(self, frame_id: str) -> dict[str, Any] | None:
        """Return merged metadata for frame_id if cached, else None."""
        meta = self._frame_meta.get(frame_id)
        image_bytes = self._frame_images.get(frame_id)
        if meta is None and image_bytes is None:
            return None
        merged: dict[str, Any] = {"frame_id": frame_id}
        if meta is not None:
            merged["captured_at_ms"] = meta.get("captured_at_ms")
            merged["displays"] = meta.get("displays")
        if image_bytes is not None:
            merged["image_bytes"] = image_bytes
        return merged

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
            self._drop_pending_voice_turns()
            self._clear_frame_cache()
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
        if type_ == "media_state":
            await self._on_media_state(payload)
        elif type_ == "frame":
            if self._media_state_set and self._screen_state != "active":
                return True
            frame_id = payload["frame_id"]
            self._record_frame_meta(frame_id, payload)
            if (
                self.latest_frame_id is None
                or self.latest_frame_id in self._frame_meta
                or self.latest_frame_id not in self._frame_order
            ):
                self.latest_frame_id = self._newest_meta_frame_id()
            await self.session.send_frame(payload)
        elif type_ == "memory_context":
            await self._on_memory_context(payload)
        elif type_ == "memory_forget":
            await self._on_memory_forget()
        elif type_ == "request":
            await self._start(task_id, payload["input"])
        elif type_ == "cancel":
            await self._cancel(task_id, payload.get("reason", "stop"))
        elif type_ == "tool_result":
            call_id = payload["call_id"]
            open_write = self._open_writes.pop(call_id, None) == task_id
            if task_id == self.active_task or (open_write and task_id == self._completed_task):
                await self.session.send_tool_result(
                    call_id,
                    payload["ok"],
                    payload.get("detail", ""),
                    payload.get("snapshot_id"),
                )
        return True

    async def _on_media_state(self, payload: dict[str, Any]) -> None:
        mic = payload["mic"]
        screen = payload["screen"]
        timing = bool(payload.get("timing", False))
        self._media_state_set = True
        self._mic_state = mic
        self._screen_state = screen
        self._timing_enabled = timing
        if screen != "active":
            self._clear_frame_cache()
        if mic != "live":
            self._drop_pending_voice_turns()
        await self.session.set_media_state(mic, screen, timing)

    async def _on_memory_context(self, payload: dict[str, Any]) -> None:
        self._memory_enabled = payload["enabled"]
        if not self._memory_enabled:
            self._notes.clear()
        apply = getattr(self.session, "set_memory_context", None)
        if callable(apply):
            await apply(self._memory_enabled, payload["items"])

    async def _on_memory_forget(self) -> None:
        # The user chose Forget everything: drop notes, and do not recap a task
        # that was already running, because it began before the user forgot.
        self._notes.clear()
        if self.active_task:
            self._no_recap.add(self.active_task)
        forget = getattr(self.session, "forget_memory", None)
        if callable(forget):
            await forget()

    def _note(self, task_id: str, role: str, text: str, final: bool) -> None:
        if self._memory_enabled and task_id not in self._no_recap:
            self._notes.setdefault(task_id, _TaskNotes()).add(role, text, final)

    def _propose_recap(self, task_id: str) -> None:
        notes = self._notes.pop(task_id, None)
        if notes is None or not self._memory_enabled or task_id in self._no_recap:
            return
        summary = notes.recap()
        if summary:
            self.emit("memory_recap", task_id, {"summary": summary})

    def _remember_preference(self, task_id: str, event: LiveEvent) -> None:
        preference = event.args.get("preference")
        if not self._memory_enabled:
            self._reply(event.call_id, False, "Memory is turned off, so nothing was saved.")
            return
        if (
            not isinstance(preference, str)
            or not preference.strip()
            or len(preference) > MAX_PREFERENCE
        ):
            message = f"preference must be 1 to {MAX_PREFERENCE} characters of text"
            self.error(task_id, "invalid_arguments", message)
            self._reply(event.call_id, False, f"invalid arguments: {message}")
            return
        self.emit("memory_recap", task_id, {"preferences": [preference.strip()]})
        self._reply(
            event.call_id,
            True,
            "Noted. BitBot's desktop decides whether it is saved; do not promise it.",
        )

    def _clear_frame_cache(self) -> None:
        self.latest_frame_id = None
        self._frame_meta.clear()
        self._frame_images.clear()
        self._frame_order.clear()

    def _touch_frame(self, frame_id: str) -> None:
        self._frame_order[frame_id] = None
        self._frame_order.move_to_end(frame_id)
        while len(self._frame_order) > self._max_frame_meta:
            evicted_id, _ = self._frame_order.popitem(last=False)
            self._frame_meta.pop(evicted_id, None)
            self._frame_images.pop(evicted_id, None)

    def _newest_meta_frame_id(self) -> str | None:
        best_id: str | None = None
        best_ts = float("-inf")
        for fid, meta in self._frame_meta.items():
            ts = float(meta.get("captured_at_ms", 0))
            if ts >= best_ts:
                best_ts = ts
                best_id = fid
        return best_id

    def _record_frame_meta(self, frame_id: str, meta: dict[str, Any]) -> None:
        self._frame_meta[frame_id] = dict(meta)
        self._frame_meta.move_to_end(frame_id)
        self._touch_frame(frame_id)

    def _retire_voice_seq(self, turn_seq: int) -> None:
        self._retired_voice_seqs[turn_seq] = None
        self._retired_voice_seqs.move_to_end(turn_seq)
        while len(self._retired_voice_seqs) > MAX_RETIRED_VOICE_SEQS:
            self._retired_voice_seqs.popitem(last=False)

    def _drop_pending_voice_turns(self) -> None:
        discard = getattr(self.session, "discard_voice_turn", None)
        for pending in self._pending_voice.values():
            self.dropped_events += len(pending.events)
            self._retire_voice_seq(pending.turn_seq)
            if callable(discard):
                discard(pending.turn_seq)
        self._pending_voice.clear()
        self._latest_pending_voice_seq = None

    async def _start(self, task_id: str, source: dict[str, Any]) -> None:
        if task_id in self._task_turn:
            self.error(task_id, "malformed_message", f"task_id {task_id!r} was already used")
            return
        if self.active_task:
            await self._cancel(self.active_task, "superseded")
        self._completed_task = None
        self._open_writes.clear()
        self._turn += 1
        self._turn_task[self._turn] = task_id
        self._task_turn[task_id] = self._turn
        self.active_task = task_id
        self._active_turn_start_sent = False

        if source["kind"] == "voice" and "turn_seq" in source:
            turn_seq = source["turn_seq"]
            pending = self._pending_voice.pop(turn_seq, None)
            self._drop_pending_voice_turns()
            self._retire_voice_seq(turn_seq)
            if pending is None:
                self._active_voice_seq = None
                self.active_task = None
                self._finished.add(task_id)
                self._completed_task = task_id
                self.emit("complete", task_id)
                return
            self._active_voice_seq = turn_seq
            self._flush_voice_turn(task_id, pending)
            if self.active_task == task_id:
                prepare = getattr(self.session, "prepare_voice_turn", None)
                if callable(prepare) and prepare(turn_seq) is False:
                    discard = getattr(self.session, "discard_voice_turn", None)
                    if callable(discard):
                        discard(turn_seq)
                    self._active_voice_seq = None
                    self.active_task = None
                    self._finished.add(task_id)
                    self._completed_task = task_id
                    self.emit("complete", task_id)
                    return
                await self.session.start_turn(self._turn, None)
            return

        self._drop_pending_voice_turns()
        self._active_voice_seq = None
        text = source["text"] if source["kind"] == "text" else None
        if text is not None:
            self._note(task_id, "user", text, True)
            self.emit("transcript", task_id, {"role": "user", "text": text, "final": True})
        if self._timing_enabled:
            self._active_turn_start_sent = True
            self._emit_timing(
                task_id,
                stage="turn_start",
                at_ms=time.monotonic() * 1000.0,
                media="text" if text is not None else "audio",
            )
        await self.session.start_turn(self._turn, text)

    def _flush_voice_turn(self, task_id: str, pending: _PendingVoiceTurn) -> None:
        has_turn_start = any(e.kind == "timing" and e.stage == "turn_start" for e in pending.events)
        if self._timing_enabled and not has_turn_start:
            self._active_turn_start_sent = True
            self._emit_timing(
                task_id,
                stage="turn_start",
                at_ms=pending.started_at_ms,
                media="audio",
            )
        for event in pending.events:
            if self.active_task != task_id:
                if event.kind != "timing" or self._timing_enabled:
                    self.dropped_events += 1
                continue
            self._dispatch_task_event(task_id, event)
        if self.active_task != task_id:
            self._active_voice_seq = None

    async def _cancel(self, task_id: str, reason: str) -> None:
        # Deactivate first, so nothing the session produces from here on can
        # be emitted for this task, then ask the session to stop.
        if task_id == self.active_task:
            self.active_task = None
            self._active_voice_seq = None
            self._completed_task = None
            self._finished.add(task_id)
            self._notes.pop(task_id, None)
            await self.session.interrupt(self._task_turn[task_id])
        elif self.active_task is None and task_id == self._completed_task:
            # Stop can arrive after turn_complete while buffered speech is still
            # playing; retire that turn's stream before the next request.
            self._completed_task = None
            await self.session.interrupt(self._task_turn[task_id])
        self._open_writes = {c: t for c, t in self._open_writes.items() if t != task_id}
        if reason != "superseded":
            self._drop_pending_voice_turns()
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
        if event.kind == "media_status":
            self._on_media_status(event)
            return
        if event.kind == "voice_turn":
            self._on_voice_turn(event)
            return
        if event.kind == "usage":
            self._on_usage(event)
            return
        if (
            event.kind == "timing"
            and event.turn == 0
            and event.turn_seq == 0
            and event.stage in _SESSION_TIMING_STAGES
        ):
            if self._timing_enabled:
                self._emit_timing_event(None, event)
            return

        if event.turn == 0:
            if event.turn_seq > 0:
                if event.turn_seq in self._pending_voice:
                    self._buffer_voice_event(event.turn_seq, event)
                    return
                if event.turn_seq == self._active_voice_seq and self.active_task is not None:
                    self._dispatch_task_event(self.active_task, event)
                    return
            else:
                if (
                    self._latest_pending_voice_seq is not None
                    and self._latest_pending_voice_seq in self._pending_voice
                ):
                    self._buffer_voice_event(self._latest_pending_voice_seq, event)
                    return
                if self._active_voice_seq is not None and self.active_task is not None:
                    self._dispatch_task_event(self.active_task, event)
                    return
            if event.kind != "timing" or self._timing_enabled:
                self.dropped_events += 1
            return

        task_id = self._turn_task.get(event.turn)
        if task_id is None or task_id != self.active_task:
            if event.kind != "timing" or self._timing_enabled:
                self.dropped_events += 1
            return
        self._dispatch_task_event(task_id, event)

    def _on_usage(self, event: LiveEvent) -> None:
        """Report provider token usage. Main prices it; the worker only counts."""
        if event.input_tokens < 0 or event.output_tokens < 0:
            self.dropped_events += 1
            return
        self.emit(
            "usage",
            None,
            {"input_tokens": event.input_tokens, "output_tokens": event.output_tokens},
        )

    def _on_media_status(self, event: LiveEvent) -> None:
        if event.status_event not in _MEDIA_STATUS_EVENTS or event.count < 0:
            self.dropped_events += 1
            return
        payload: dict[str, Any] = {"event": event.status_event, "count": event.count}
        if event.reason:
            if event.reason not in _MEDIA_STATUS_REASONS:
                self.dropped_events += 1
                return
            payload["reason"] = event.reason
        self.emit("media_status", None, payload)

    def _on_voice_turn(self, event: LiveEvent) -> None:
        if event.turn_seq < 1 or event.reason not in {"speech", "barge_in"}:
            self.dropped_events += 1
            return
        if self._media_state_set and self._mic_state != "live":
            self.dropped_events += 1
            return
        if (
            event.turn_seq in self._pending_voice
            or event.turn_seq == self._active_voice_seq
            or event.turn_seq in self._retired_voice_seqs
        ):
            self.dropped_events += 1
            return
        while len(self._pending_voice) >= MAX_PENDING_VOICE_TURNS:
            _, evicted = self._pending_voice.popitem(last=False)
            self._retire_voice_seq(evicted.turn_seq)
            self.dropped_events += len(evicted.events)
            discard = getattr(self.session, "discard_voice_turn", None)
            if callable(discard):
                discard(evicted.turn_seq)
            if self._latest_pending_voice_seq == evicted.turn_seq:
                self._latest_pending_voice_seq = None
        self._pending_voice[event.turn_seq] = _PendingVoiceTurn(
            turn_seq=event.turn_seq,
            reason=event.reason,
            started_at_ms=time.monotonic() * 1000.0,
        )
        self._latest_pending_voice_seq = event.turn_seq
        self.emit("voice_turn", None, {"turn_seq": event.turn_seq, "reason": event.reason})

    def _buffer_voice_event(self, turn_seq: int, event: LiveEvent) -> None:
        pending = self._pending_voice[turn_seq]
        if len(pending.events) >= self._max_pending_voice_events:
            pending.events.pop(0)
            self.dropped_events += 1
        pending.events.append(event)

    def _dispatch_task_event(self, task_id: str, event: LiveEvent) -> None:
        if event.kind == "input_transcript":
            self._note(task_id, "user", event.text, event.final)
            self.emit(
                "transcript", task_id, {"role": "user", "text": event.text, "final": event.final}
            )
        elif event.kind == "output_transcript":
            self._note(task_id, "model", event.text, event.final)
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
        elif event.kind == "timing":
            if self._timing_enabled:
                if event.stage == "turn_start":
                    if self._active_turn_start_sent:
                        return
                    self._active_turn_start_sent = True
                self._emit_timing_event(task_id, event)
        elif event.kind == "turn_complete":
            self.active_task = None
            self._active_voice_seq = None
            self._finished.add(task_id)
            self._completed_task = task_id
            self.emit("complete", task_id)
            self._propose_recap(task_id)

    def _emit_timing_event(self, task_id: str | None, event: LiveEvent) -> None:
        if event.stage not in _TIMING_STAGES or event.at_ms < 0:
            self.dropped_events += 1
            return
        if event.media is not None and event.media not in _TIMING_MEDIA:
            self.dropped_events += 1
            return
        self._emit_timing(
            task_id,
            stage=event.stage,
            at_ms=event.at_ms,
            media=event.media,
            frame_id=event.frame_id,
            queue_depth=event.queue_depth,
            dropped_audio=event.dropped_audio,
            dropped_frames=event.dropped_frames,
        )

    def _emit_timing(
        self,
        task_id: str | None,
        *,
        stage: str,
        at_ms: float,
        media: str | None = None,
        frame_id: str | None = None,
        queue_depth: int | None = None,
        dropped_audio: int | None = None,
        dropped_frames: int | None = None,
    ) -> None:
        payload: dict[str, Any] = {"stage": stage, "at_ms": max(0.0, float(at_ms))}
        if media is not None:
            payload["media"] = media
        if frame_id is not None and frame_id != "":
            payload["frame_id"] = frame_id
        if queue_depth is not None and not isinstance(queue_depth, bool) and queue_depth >= 0:
            payload["queue_depth"] = queue_depth
        if dropped_audio is not None and not isinstance(dropped_audio, bool) and dropped_audio >= 0:
            payload["dropped_audio"] = dropped_audio
        if (
            dropped_frames is not None
            and not isinstance(dropped_frames, bool)
            and dropped_frames >= 0
        ):
            payload["dropped_frames"] = dropped_frames
        self.emit("timing", task_id, payload)

    def _on_tool_call(self, task_id: str, event: LiveEvent) -> None:
        if event.name == "remember_preference":
            self._remember_preference(task_id, event)
            return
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
        if message_type in ("open_app", "edit_file"):
            self._open_writes[event.call_id] = task_id
        if message_type == "diagram_proposal" and self._memory_enabled:
            self._notes.setdefault(task_id, _TaskNotes()).diagrams += 1

    def _reply(self, call_id: str, ok: bool, detail: str) -> None:
        asyncio.get_running_loop().create_task(self.session.send_tool_result(call_id, ok, detail))

    async def on_audio(self, pcm: bytes) -> None:
        """Mic audio from the media channel. The session listens continuously."""
        if self._media_state_set and self._mic_state != "live":
            return
        await self.session.send_audio(pcm)

    async def on_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        """A desktop frame from the media channel."""
        if self._media_state_set and self._screen_state != "active":
            return
        self._frame_images[frame_id] = len(jpeg)
        self._frame_images.move_to_end(frame_id)
        self._touch_frame(frame_id)
        meta = self._frame_meta.get(frame_id)
        newest_id = self._newest_meta_frame_id()
        if meta is None or newest_id is None:
            self.latest_frame_id = frame_id
        elif float(meta.get("captured_at_ms", 0)) >= float(
            self._frame_meta[newest_id].get("captured_at_ms", 0)
        ):
            self.latest_frame_id = frame_id
        elif (
            self.latest_frame_id is None
            or self.latest_frame_id in self._frame_meta
            or self.latest_frame_id not in self._frame_order
        ):
            self.latest_frame_id = newest_id
        if self._timing_enabled:
            self._emit_timing(
                None,
                stage="frame_arrived",
                at_ms=time.monotonic() * 1000.0,
                media="frame",
                frame_id=frame_id,
            )
        await self.session.send_frame_image(frame_id, jpeg)
