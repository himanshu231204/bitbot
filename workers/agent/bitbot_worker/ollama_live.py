"""Offline fallback session: Gemma through a local Ollama server.

Implements the LiveSession interface with Ollama's /api/chat (streaming, tools,
images) and the standard library only. Text and screen frames go to a server on
this machine and nowhere else: the host must be a loopback address, proxy
settings are ignored, redirects are not followed and Ollama's cloud models
(which the local server runs on another computer) are refused. Like every
session, it only proposes. Tool calls become events the worker checks against
the active task before Electron main decides anything.

Not covered here: local speech recognition and speech output (voice turns are
declined with a message), and the 16 GB benchmark (issue #52).
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import itertools
import json
import re
import urllib.error
import urllib.request
from collections.abc import AsyncIterator
from typing import Any
from urllib.parse import urlparse

from .live import NOTICE_TEXT, LiveEvent

# A placeholder until the 16 GB benchmark (#52) picks the model.
DEFAULT_MODEL = "gemma3:4b"
DEFAULT_HOST = "http://127.0.0.1:11434"
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
READ_SCREEN_TIMEOUT_S = 3.0
MAX_TOOL_ROUNDS = 3
MAX_HISTORY_MESSAGES = 40

SYSTEM_PROMPT = (
    "You are BitBot, a voice-first desktop assistant. Answer briefly. Use the tools "
    "to draw diagrams or look at the screen; they only propose actions that the "
    "user approves."
)

_TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "draw_diagram",
        "description": "Draw an editable node-and-arrow diagram on the user's BitBot canvas.",
        "parameters": {
            "type": "object",
            "properties": {
                "nodes": {
                    "type": "array",
                    "description": "The boxes, each with a unique id and a short label.",
                    "items": {
                        "type": "object",
                        "properties": {"id": {"type": "string"}, "label": {"type": "string"}},
                        "required": ["id", "label"],
                    },
                },
                "edges": {
                    "type": "array",
                    "description": "The arrows, each from a source node id to a target node id.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "source": {"type": "string"},
                            "target": {"type": "string"},
                            "label": {"type": "string"},
                        },
                        "required": ["source", "target"],
                    },
                },
            },
            "required": ["nodes", "edges"],
        },
    },
    {
        "name": "read_screen",
        "description": "List the controls in the window in front of the user, one per line.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "name": "show_annotation",
        "description": "Point at one control with a ring and a short label, without clicking.",
        "parameters": {
            "type": "object",
            "properties": {
                "snapshot_id": {"type": "string", "description": "From read_screen."},
                "ref": {"type": "string", "description": "A control ref such as e12."},
                "label": {"type": "string", "description": "Up to 60 characters."},
            },
            "required": ["snapshot_id", "ref", "label"],
        },
    },
    {
        "name": "clear_annotations",
        "description": "Remove every ring and label BitBot is showing on screen.",
        "parameters": {"type": "object", "properties": {}},
    },
]
TOOLS = [{"type": "function", "function": spec} for spec in _TOOL_SPECS]


# "gpt-oss:120b-cloud", "qwen3:cloud": the local server forwards these to ollama.com.
_CLOUD_MODEL = re.compile(r"[:-]cloud(:latest)?$", re.IGNORECASE)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None  # urllib then raises HTTPError


# urllib would otherwise send loopback requests through HTTP_PROXY.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect)


class OllamaUnavailable(RuntimeError):
    """Ollama or the model cannot be used. The message says how to fix it."""


def _diagram_args(args: dict[str, Any]) -> dict[str, Any]:
    nodes = [
        {"id": n.get("id"), "label": n.get("label")}
        for n in args.get("nodes") or []
        if isinstance(n, dict)
    ]
    edges = []
    for e in args.get("edges") or []:
        if not isinstance(e, dict):
            continue
        edge = {"from": e.get("source"), "to": e.get("target")}
        if e.get("label"):
            edge["label"] = e["label"]
        edges.append(edge)
    return {"diagram": {"nodes": nodes, "edges": edges}}


class OllamaLiveSession:
    name = "ollama"

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        *,
        host: str = DEFAULT_HOST,
        timeout_s: float = 120.0,
        read_screen_timeout_s: float = READ_SCREEN_TIMEOUT_S,
    ) -> None:
        parsed = urlparse(host)
        if parsed.scheme not in ("http", "https") or (parsed.hostname or "") not in LOOPBACK_HOSTS:
            raise ValueError(f"Ollama host must be a loopback address (localhost), got {host!r}")
        if _CLOUD_MODEL.search(model):
            raise ValueError(
                f"Ollama cloud model {model!r} runs online; offline sessions need a local model"
            )
        self.model = model
        self.host = host.rstrip("/")
        self.timeout_s = timeout_s
        self.read_screen_timeout_s = read_screen_timeout_s
        self.supports_vision = False
        self.model_frame_id: str | None = None
        self._ready = False
        self._closed = False
        self._events: asyncio.Queue[LiveEvent | None] = asyncio.Queue()
        self._history: list[dict[str, Any]] = []
        self._latest_jpeg: tuple[str, bytes] | None = None
        self._media_state_set = False
        self._screen = "off"
        self._tasks: dict[int, asyncio.Task[None]] = {}
        self._pending: dict[str, asyncio.Future[tuple[bool, str, str | None]]] = {}
        self._calls = itertools.count(1)
        self._notices: list[str] = []

    # --- HTTP ---------------------------------------------------------------

    def _request(self, path: str, body: dict[str, Any] | None) -> dict[str, Any]:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            self.host + path,
            data=data,
            headers={"Content-Type": "application/json"},
            method="GET" if body is None else "POST",
        )
        with _OPENER.open(req, timeout=self.timeout_s) as resp:
            return json.loads(resp.read() or b"{}")

    async def start(self) -> None:
        try:
            await asyncio.to_thread(self._request, "/api/tags", None)
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            raise OllamaUnavailable(
                f"Ollama is not reachable at {self.host} ({exc}). Install it and run `ollama serve`."
            ) from None
        try:
            info = await asyncio.to_thread(self._request, "/api/show", {"model": self.model})
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise OllamaUnavailable(
                    f"Model {self.model!r} is not installed. Run `ollama pull {self.model}`."
                ) from None
            raise OllamaUnavailable(f"Ollama refused /api/show for {self.model!r}: {exc}") from None
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            raise OllamaUnavailable(f"Ollama stopped answering at {self.host} ({exc}).") from None
        if info.get("remote_host") or info.get("remote_model"):
            raise OllamaUnavailable(
                f"Model {self.model!r} runs on another computer, so it is not offline. "
                "Pick a model that is downloaded to this computer."
            )
        capabilities = set(info.get("capabilities") or [])
        if "tools" not in capabilities:
            raise OllamaUnavailable(
                f"Model {self.model!r} does not support tool calls, so it cannot make proposals. "
                "Pick a model that lists `tools` in `ollama show`."
            )
        self.supports_vision = "vision" in capabilities
        self._ready = True

    async def close(self) -> None:
        self._closed = True
        for task in list(self._tasks.values()):
            task.cancel()
        for fut in self._pending.values():
            if not fut.done():
                fut.set_result((False, "session closed", None))
        self._tasks.clear()
        await self._events.put(None)

    # --- input --------------------------------------------------------------

    async def set_media_state(self, mic: str, screen: str, timing: bool = False) -> None:
        self._media_state_set = True
        self._screen = screen
        if screen != "active":
            self._latest_jpeg = None

    async def send_frame(self, frame: dict[str, Any]) -> None:
        return None

    async def send_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        if self.supports_vision and (not self._media_state_set or self._screen == "active"):
            self._latest_jpeg = (frame_id, jpeg)

    async def send_audio(self, pcm: bytes) -> None:
        # Local speech recognition is not part of this slice. Audio is dropped,
        # never stored or sent anywhere.
        return None

    async def start_turn(self, turn: int, text: str | None) -> None:
        self._notices.clear()  # about an earlier turn
        task = asyncio.create_task(self._run_turn(turn, text))
        self._tasks[turn] = task
        task.add_done_callback(lambda _t, turn=turn: self._tasks.pop(turn, None))

    async def send_tool_result(
        self, call_id: str, ok: bool, detail: str, snapshot_id: str | None = None
    ) -> None:
        fut = self._pending.get(call_id)
        if fut is not None and not fut.done():
            fut.set_result((ok, detail, snapshot_id))

    async def desktop_notice(self, kind: str, payload: dict[str, Any]) -> None:
        # Held until the next model call, so it never lands between a tool call
        # and its answer in the history.
        self._notices.append(NOTICE_TEXT[kind])

    async def interrupt(self, turn: int) -> None:
        self._notices.clear()
        task = self._tasks.pop(turn, None)
        if task:
            task.cancel()
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_result((False, "cancelled", None))

    # --- turn loop ----------------------------------------------------------

    def _emit(self, turn: int, kind: str, **fields: Any) -> None:
        if not self._closed:
            self._events.put_nowait(LiveEvent(turn=turn, kind=kind, **fields))  # type: ignore[arg-type]

    async def _run_turn(self, turn: int, text: str | None) -> None:
        try:
            if text is None:
                self._emit(
                    turn,
                    "speech",
                    text="Voice is not available offline yet. Type your request instead.",
                )
                self._emit(turn, "turn_complete")
                return
            user: dict[str, Any] = {"role": "user", "content": text}
            if self.supports_vision and self._latest_jpeg is not None:
                frame_id, jpeg = self._latest_jpeg
                user["images"] = [base64.b64encode(jpeg).decode()]
                self.model_frame_id = frame_id
            self._history.append(user)
            self._emit(turn, "input_transcript", text=text)
            for _round in range(MAX_TOOL_ROUNDS):
                waiting = await self._chat_round(turn)
                if not waiting:
                    break
            del self._history[: max(0, len(self._history) - MAX_HISTORY_MESSAGES)]
            self._emit(turn, "turn_complete")
        except asyncio.CancelledError:
            raise
        except (urllib.error.URLError, OSError, TimeoutError, ValueError) as exc:
            self._emit(turn, "speech", text=f"Ollama stopped answering: {exc}")
            self._emit(turn, "turn_complete")

    async def _chat_round(self, turn: int) -> bool:
        """One model call. Returns True when a read_screen answer was fed back."""
        self._history.extend({"role": "system", "content": note} for note in self._notices)
        self._notices.clear()
        body = {
            "model": self.model,
            "stream": True,
            "messages": [{"role": "system", "content": SYSTEM_PROMPT}, *self._history],
            "tools": TOOLS,
        }
        chunks: asyncio.Queue[dict[str, Any] | BaseException | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()
        cancelled = False

        def reader() -> None:
            try:
                req = urllib.request.Request(
                    self.host + "/api/chat",
                    data=json.dumps(body).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with _OPENER.open(req, timeout=self.timeout_s) as resp:
                    for line in resp:
                        if cancelled:
                            return
                        if line.strip():
                            loop.call_soon_threadsafe(chunks.put_nowait, json.loads(line))
            except BaseException as exc:  # noqa: BLE001 - handed to the loop
                loop.call_soon_threadsafe(chunks.put_nowait, exc)
            finally:
                loop.call_soon_threadsafe(chunks.put_nowait, None)

        thread_task = asyncio.create_task(asyncio.to_thread(reader))
        text = ""
        calls: list[dict[str, Any]] = []
        try:
            while True:
                item = await chunks.get()
                if item is None:
                    break
                if isinstance(item, BaseException):
                    raise item
                message = item.get("message") or {}
                piece = message.get("content") or ""
                if piece:
                    text += piece
                    self._emit(turn, "output_transcript", text=piece, final=False)
                for call in message.get("tool_calls") or []:
                    calls.append(call.get("function") or {})
        finally:
            cancelled = True
            thread_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await thread_task

        assistant: dict[str, Any] = {"role": "assistant", "content": text}
        if calls:
            assistant["tool_calls"] = [{"function": c} for c in calls]
        self._history.append(assistant)
        if text:
            self._emit(turn, "speech", text=text)

        fed_back = False
        for fn in calls:
            name = fn.get("name", "")
            args = fn.get("arguments") or {}
            if not isinstance(args, dict):
                args = {}
            if name == "draw_diagram":
                args = _diagram_args(args)
            call_id = f"ollama-{turn}-{next(self._calls)}"
            frame_id = self.model_frame_id
            fut: asyncio.Future[tuple[bool, str, str | None]] = loop.create_future()
            self._pending[call_id] = fut
            self._emit(turn, "tool_call", call_id=call_id, name=name, args=args, frame_id=frame_id)
            try:
                if name == "read_screen":
                    try:
                        ok, detail, snapshot_id = await asyncio.wait_for(
                            fut, self.read_screen_timeout_s
                        )
                    except TimeoutError:
                        ok, detail, snapshot_id = False, "read_screen timed out", None
                    content = (
                        detail if snapshot_id is None else f"snapshot_id: {snapshot_id}\n{detail}"
                    )
                    if not ok and snapshot_id is None:
                        content = f"error: {detail}"
                    self._history.append({"role": "tool", "tool_name": name, "content": content})
                    fed_back = True
                else:
                    self._history.append(
                        {
                            "role": "tool",
                            "tool_name": name,
                            "content": "proposal sent to the desktop",
                        }
                    )
            finally:
                self._pending.pop(call_id, None)
        return fed_back

    async def events(self) -> AsyncIterator[LiveEvent]:
        while True:
            event = await self._events.get()
            if event is None:
                return
            yield event
