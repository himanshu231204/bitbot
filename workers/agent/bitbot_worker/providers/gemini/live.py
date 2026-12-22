"""Gemini Live session through ADK run_live.

One live session carries the user's microphone audio and desktop frames to
Gemini Live and brings back speech audio, transcripts and tool calls. The
model only proposes. Each tool call (draw_diagram, draw_on_screen, read_screen,
show_annotation, clear_annotations) becomes a tool_call event for the worker,
and the tool waits for the desktop's answer before replying to the model.

Needs google-adk (see requirements-live.txt) and a Gemini API key in
GOOGLE_API_KEY or GEMINI_API_KEY, which Electron main reads from the Windows
credential store. The key is never logged.
"""

from __future__ import annotations

import asyncio
import os
import time
import uuid
from collections import OrderedDict, deque
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing, suppress
from dataclasses import dataclass
from typing import Any

from google.adk.agents import LiveRequestQueue

from ...live import NOTICE_TEXT, LiveEvent
from .desktop_tools import _DesktopToolsMixin
from .events import _EventsMixin
from .media import LatestFrame, _FrameAudioMixin
from .prompt import build_instruction, connector_instruction

DEFAULT_MODEL = "gemini-3.8-live"
APP_NAME = "bitbot"
MAX_WORKER_AUDIO_CHUNKS = 10
MAX_PROVIDER_QUEUE_ITEMS = 8
MAX_RECONNECT_ATTEMPTS = 3
RECONNECT_BACKOFF_S = 0.25


@dataclass(frozen=True)
class _StreamError:
    """An ADK stream error tagged with the stream generation that produced it."""

    stream_gen: int
    error: BaseException


class _BitBotLiveRequestQueue(LiveRequestQueue):
    """LiveRequestQueue with synchronous media purging for Mute/Pause/Stop/Reconnect."""

    def __init__(self, *, on_get: Callable[[], None] | None = None) -> None:
        super().__init__()
        self._on_get = on_get

    async def get(self):
        item = await super().get()
        if self._on_get is not None:
            self._on_get()
        return item

    def purge_media(self, *, audio: bool = False, frame: bool = False) -> int:
        if not audio and not frame:
            return 0
        kept = []
        removed = 0
        while not self._queue.empty():
            item = self._queue.get_nowait()
            blob = getattr(item, "blob", None)
            mime = (getattr(blob, "mime_type", None) or "").lower() if blob is not None else ""
            is_audio = audio and mime.startswith("audio/")
            is_frame = frame and mime.startswith("image/")
            if is_audio or is_frame:
                removed += 1
            else:
                kept.append(item)
        for item in kept:
            self._queue.put_nowait(item)
        return removed


class GeminiLiveSession(_FrameAudioMixin, _DesktopToolsMixin, _EventsMixin):
    name = "gemini_live"

    def __init__(
        self,
        model: str = DEFAULT_MODEL,
        *,
        runner_factory=None,
        max_audio_chunks: int = MAX_WORKER_AUDIO_CHUNKS,
        max_provider_queue: int = MAX_PROVIDER_QUEUE_ITEMS,
        max_reconnects: int = MAX_RECONNECT_ATTEMPTS,
    ):
        self.model = model
        self._runner_factory = runner_factory
        self._max_audio_chunks = max(0, max_audio_chunks)
        self._max_provider_queue = max(1, max_provider_queue)
        self._max_reconnects = max(0, max_reconnects)
        self._events: asyncio.Queue[LiveEvent | _StreamError | BaseException | None] = (
            asyncio.Queue()
        )
        self._turn: int | None = None
        self._completed_turn: int | None = None
        self._voice_turn_seq: int | None = None
        self._adopted_voice_seq: int | None = None
        self._next_voice_seq = 0
        self._interrupted_turn: int | None = None
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._pending_turn_seq: dict[str, int] = {}
        # When each pending call gives up; a review moves its own call's deadline.
        self._deadlines: dict[str, float] = {}
        # Said with the next tool answer; see desktop_notice.
        self._notice: str | None = None
        self._in_text = ""
        self._out_text = ""
        self.model_frame_id: str | None = None
        self._last_frame_at = float("-inf")
        self._latest_frame: LatestFrame | None = None
        self._pending_frame: LatestFrame | None = None
        self._frame_meta: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._frame_images: OrderedDict[str, bytes] = OrderedDict()
        self._frame_order: OrderedDict[str, None] = OrderedDict()
        self._frame_flush: asyncio.Task[None] | None = None
        self._audio_queue: deque[bytes] = deque()
        self._dropped_audio = 0
        self._dropped_frames = 0
        self._last_dropped_audio_reported = 0
        self._audio_sent_on_stream = False
        self._outbound_event = asyncio.Event()
        self._sender_task: asyncio.Task[None] | None = None
        self._pump: asyncio.Task[None] | None = None
        self._retired_pumps: set[asyncio.Task[None]] = set()
        self._queue: _BitBotLiveRequestQueue | None = None
        self._session_id: str | None = None
        self._types = None  # google.genai.types
        self._stream_gen = 0
        # Last usage_metadata totals seen on the current connection. We assume
        # these are cumulative; confirm against the real pinned ADK/model.
        self._usage_seen = (0, 0)
        self._stream_open_lock = asyncio.Lock()
        self._closed = False
        self._reconnecting = False
        self._reconnect_owner: int | None = None
        self._resumption_handle: str | None = None
        self._reconnect_attempts = 0
        self._media_state_set = False
        self._mic_state = "off"
        self._screen_state = "off"
        self._timing_enabled = False
        self._turn_speech_end_sent = False
        self._turn_first_response_sent = False
        self._turn_first_audio_sent = False
        self._turn_first_tool_sent = False
        # Short-term memory: one ADK conversation, kept while the app runs.
        self._adk: tuple[Any, Any, str] | None = None  # runner, sessions, newest session id
        self._memory_enabled = False
        self._memory_items: list[dict[str, str]] = []
        self._connector_tools: list[dict[str, Any]] = []

    @property
    def _mic_allowed(self) -> bool:
        return (not self._media_state_set) or self._mic_state == "live"

    @property
    def _screen_allowed(self) -> bool:
        return (not self._media_state_set) or self._screen_state == "active"

    # --- session lifecycle -------------------------------------------------

    async def start(self) -> None:
        if not (os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")):
            raise RuntimeError("no Gemini API key: set GOOGLE_API_KEY or GEMINI_API_KEY")
        from google.genai import types

        self._types = types
        await self._open_stream()

    async def _open_stream(
        self,
        resumption_handle: str | None = None,
        *,
        expected_gen: int | None = None,
        only_if_closed_queue: bool = False,
    ) -> bool:
        async with self._stream_open_lock:
            if self._closed:
                return False
            if expected_gen is not None and self._stream_gen != expected_gen:
                return False
            if only_if_closed_queue and self._queue is not None:
                return False
            from google.adk.agents.run_config import RunConfig, StreamingMode

            types = self._types
            runner, user_id, session_id = await (self._runner_factory or self._default_runner)()
            if self._closed:
                return False
            if expected_gen is not None and self._stream_gen != expected_gen:
                return False
            if only_if_closed_queue and self._queue is not None:
                return False
            queue = _BitBotLiveRequestQueue(on_get=self._wake_sender)
            try:
                run_config = RunConfig(
                    streaming_mode=StreamingMode.BIDI,
                    response_modalities=["AUDIO"],
                    # ADK reconnects on GoAway with the latest resumption handle.
                    session_resumption=types.SessionResumptionConfig(handle=resumption_handle),
                    # Audio and video sessions end after 2 minutes without compression.
                    context_window_compression=types.ContextWindowCompressionConfig(
                        sliding_window=types.SlidingWindow()
                    ),
                    save_live_blob=False,
                )
                stream = runner.run_live(
                    user_id=user_id,
                    session_id=session_id,
                    live_request_queue=queue,
                    run_config=run_config,
                )
            except BaseException:
                queue.close()
                raise
            self._stream_gen += 1
            gen = self._stream_gen
            self.reset_usage_baseline()
            self._session_id = session_id
            self._queue = queue
            self._audio_sent_on_stream = False
            self._pump = asyncio.create_task(self._read(stream, queue, gen))
            return True

    async def _default_runner(self):
        """The ADK runner and a session ID for the stream about to open.

        The conversation is kept for the life of the app, not the stream, so
        Stop or a reconnect does not forget it: each new stream gets a new
        session ID seeded with the previous session's history and state. The
        new ID is what keeps a late tool call from the retired stream from
        reaching the new one (see _ask_desktop). Forget drops the conversation.
        """
        from google.adk.agents import LlmAgent
        from google.adk.runners import Runner
        from google.adk.sessions import InMemorySessionService
        from google.adk.tools import FunctionTool
        from google.genai import types

        user_id, session_id = "local-user", uuid.uuid4().hex
        if self._adk is not None:
            runner, sessions, previous_id = self._adk
            self._offer_connectors(runner.agent)
            previous = await sessions.get_session(
                app_name=APP_NAME, user_id=user_id, session_id=previous_id
            )
            seed = dict(previous.state) if previous is not None else {}
            session = await sessions.create_session(
                app_name=APP_NAME, user_id=user_id, session_id=session_id, state=seed
            )
            if previous is not None:
                for past in previous.events:
                    await sessions.append_event(session, past)
                await sessions.delete_session(
                    app_name=APP_NAME, user_id=user_id, session_id=previous_id
                )
            self._adk = (runner, sessions, session_id)
            return runner, user_id, session_id

        blocking = {
            self.read_screen,
            self.recall_memory,
            self.click_element,
            self.desktop_input,
            self.browser_navigate,
            self.browser_read_page,
            self.browser_action,
            self.desktop_action,
        }
        tools = []
        for method in (
            self.draw_diagram,
            self.read_screen,
            self.show_annotation,
            self.clear_annotations,
            self.click_element,
            self.desktop_input,
            self.browser_navigate,
            self.browser_read_page,
            self.browser_action,
            self.desktop_action,
            self.draw_on_screen,
            self.recall_memory,
            self.remember_preference,
            self.open_app,
            self.edit_file,
        ):
            tool = FunctionTool(method)
            # read_screen and recall_memory are quick lookups the model must
            # wait for. click_element blocks too, so the model hears whether
            # main verified the click before it says so or reads the screen
            # again. The rest are proposals that main may take a while to
            # show, so the model keeps talking meanwhile (ADK live tools
            # guide). Set both explicitly: an unset behavior is left to the
            # model's default.
            tool.behavior = (
                types.Behavior.BLOCKING if method in blocking else types.Behavior.NON_BLOCKING
            )
            tools.append(tool)
        agent = LlmAgent(
            name="bitbot",
            model=self.model,
            instruction=lambda ctx: (
                build_instruction(self._memory_enabled, self._memory_items, ctx.state)
                + connector_instruction(self._connector_tools)
            ),
            tools=tools,
        )
        self._offer_connectors(agent)
        sessions = InMemorySessionService()
        await sessions.create_session(app_name=APP_NAME, user_id=user_id, session_id=session_id)
        runner = Runner(app_name=APP_NAME, agent=agent, session_service=sessions)
        self._adk = (runner, sessions, session_id)
        return runner, user_id, session_id

    async def close(self) -> None:
        self._closed = True
        self._stream_gen += 1
        self._turn = None
        self._completed_turn = None
        self._voice_turn_seq = None
        self._adopted_voice_seq = None
        self._interrupted_turn = None
        self._reconnecting = False
        self._reconnect_owner = None
        self._audio_queue.clear()
        self._pending_frame = None
        self._clear_frame_state()
        self._reject_pending("session closed")
        await self._cancel_frame_flush()
        if self._sender_task is not None:
            self._sender_task.cancel()
            with suppress(TimeoutError, asyncio.CancelledError):
                await asyncio.wait_for(self._sender_task, timeout=2)
            self._sender_task = None
        if self._queue is not None:
            self._queue.close()
            self._queue = None
        pump = self._pump
        self._pump = None
        if pump is not None:
            try:
                await asyncio.wait_for(pump, timeout=5)
            except (TimeoutError, asyncio.CancelledError):
                pump.cancel()
                with suppress(asyncio.CancelledError):
                    await pump
        retired = [p for p in self._retired_pumps if not p.done()]
        for p in retired:
            p.cancel()
        if retired:
            with suppress(TimeoutError):
                await asyncio.wait_for(asyncio.gather(*retired, return_exceptions=True), timeout=2)
        self._retired_pumps.clear()
        await self._events.put(None)

    # --- media & turn state ------------------------------------------------

    async def set_media_state(self, mic: str, screen: str, timing: bool = False) -> None:
        prev_mic = self._mic_state
        was_live_or_sent = (prev_mic == "live") or (
            not self._media_state_set and self._audio_sent_on_stream
        )
        self._media_state_set = True
        self._mic_state = mic
        self._screen_state = screen
        self._timing_enabled = timing

        if mic != "live":
            dropped_audio = len(self._audio_queue)
            self._audio_queue.clear()
            if self._queue is not None:
                dropped_audio += self._queue.purge_media(audio=True)
            if dropped_audio > 0:
                self._dropped_audio += dropped_audio
                self._emit_media_status_nowait("discontinuity", dropped_audio, reason="mute")
            if was_live_or_sent and self._queue is not None and not self._reconnecting:
                self._queue.send_audio_stream_end()
            if self._turn is None and self._voice_turn_seq is not None:
                self.discard_voice_turn(self._voice_turn_seq)
            self._interrupted_turn = None

        if screen != "active":
            await self._cancel_frame_flush()
            dropped_frames = 1 if self._pending_frame is not None else 0
            self._pending_frame = None
            self._clear_frame_state()
            if self._queue is not None:
                dropped_frames += self._queue.purge_media(frame=True)
            if dropped_frames > 0:
                self._dropped_frames += dropped_frames
                self._emit_media_status_nowait("discontinuity", dropped_frames, reason="pause")

    def prepare_voice_turn(self, turn_seq: int) -> bool:
        self._adopted_voice_seq = turn_seq
        return self._voice_turn_seq == turn_seq

    def discard_voice_turn(self, turn_seq: int) -> None:
        if self._adopted_voice_seq == turn_seq:
            self._adopted_voice_seq = None
        if self._voice_turn_seq == turn_seq:
            self._voice_turn_seq = None
            self._in_text = ""
            self._out_text = ""
            self._reset_turn_timing()
        for call_id, seq in list(self._pending_turn_seq.items()):
            if seq == turn_seq:
                self._pending_turn_seq.pop(call_id, None)
                future = self._pending.pop(call_id, None)
                if future is not None and not future.done():
                    future.set_result({"ok": False, "detail": "the voice turn was cancelled"})

    async def start_turn(self, turn: int, text: str | None) -> None:
        self._notice = None  # about an earlier turn
        if text is None and self._adopted_voice_seq is not None:
            seq = self._adopted_voice_seq
            self._adopted_voice_seq = None
            if seq != self._voice_turn_seq:
                return
            self._turn = turn
            self._completed_turn = None
            self._interrupted_turn = None
            self._voice_turn_seq = None
            return

        self._adopted_voice_seq = None
        self._voice_turn_seq = None
        self._completed_turn = None
        self._interrupted_turn = None
        self._reset_turn_timing()
        if self._queue is None:
            try:
                opened = await self._open_stream(
                    resumption_handle=self._resumption_handle,
                    expected_gen=self._stream_gen,
                    only_if_closed_queue=True,
                )
            except Exception as exc:
                await self._events.put(exc)
                return
            if self._closed or self._queue is None:
                return
            if opened:
                self._reconnecting = False
                self._reconnect_owner = None
            if opened and self._screen_allowed and self._latest_frame is not None:
                # Electron may skip unchanged captures. Prime the new stream
                # with its first frame before sending the next user's input.
                self._send_frame_now(self._latest_frame, time.monotonic())
        self._turn = turn
        self._in_text = ""
        self._out_text = ""
        if text is not None:
            types = self._types
            self._queue.send_content(types.Content(role="user", parts=[types.Part(text=text)]))

    async def desktop_notice(self, kind: str, payload: dict[str, Any]) -> None:
        """Tell the model about a takeover, a resume or a review.

        New user content would cut off what the model is saying, so a takeover
        or a review goes with the next tool answer. A resume is sent at once:
        the model is waiting for it.
        """
        if kind == "review_required":
            deadline = self._deadlines.get(payload["call_id"])
            if deadline is not None:
                self._deadlines[payload["call_id"]] = deadline + payload["countdown_ms"] / 1000
            return
        if kind == "takeover":
            self._notice = NOTICE_TEXT[kind]
            return
        self._notice = None
        if self._queue is not None and self._turn is not None and not self._closed:
            types = self._types
            self._queue.send_content(
                types.Content(role="user", parts=[types.Part(text=NOTICE_TEXT[kind])])
            )

    async def interrupt(self, turn: int) -> None:
        if turn != self._turn and turn != self._completed_turn:
            return
        await self._restart_stream("the user stopped this task")

    # --- memory ------------------------------------------------------------

    @property
    def _idle(self) -> bool:
        return (
            self._turn is None
            and self._completed_turn is None
            and self._voice_turn_seq is None
            and self._adopted_voice_seq is None
            and not self._reconnecting
        )

    async def set_memory_context(self, enabled: bool, items: list[dict[str, str]]) -> None:
        """Main's memory setting and saved memories, shown to the model as data.

        The model reads them when a stream opens. A stream that is open and
        idle is replaced at once, so the first request already sees them; a
        running task keeps its stream, and the change applies from the next one.
        """
        items = [dict(i) for i in items]
        changed = enabled != self._memory_enabled or items != self._memory_items
        self._memory_enabled = enabled
        self._memory_items = items
        if changed and self._queue is not None and self._idle and not self._closed:
            await self._restart_stream("memory changed")

    async def set_connector_tools(self, tools: list[dict[str, Any]]) -> None:
        """Offer exactly these connector tools, from the next stream on.

        An idle open stream is replaced at once. The worker refuses a call to a
        tool that is no longer offered, whatever an older stream still shows.
        """
        changed = tools != self._connector_tools
        self._connector_tools = [dict(tool) for tool in tools]
        if changed and self._queue is not None and self._idle and not self._closed:
            await self._restart_stream("connectors changed")

    def _offer_connectors(self, agent) -> None:
        from google.adk.tools import FunctionTool
        from google.genai import types

        agent.tools = [t for t in agent.tools if t.name != "connector_call"]
        if self._connector_tools:
            tool = FunctionTool(self.connector_call)
            tool.behavior = types.Behavior.NON_BLOCKING
            agent.tools.append(tool)

    async def forget_memory(self) -> None:
        """Drop the kept conversation. Takes effect on the next stream.

        Main stops the active task before it sends Forget, so the stream is
        idle here and is replaced now; if it is not, the old conversation
        lasts only until that stream ends.
        """
        self._adk = None
        if self._queue is not None and self._idle and not self._closed:
            await self._restart_stream("memory was forgotten")

    async def _restart_stream(self, reason: str) -> None:
        # Live events have no BitBot turn ID. Retire the stream before another
        # task can claim it, without waiting for the model's final events.
        self._stream_gen += 1
        queue, self._queue = self._queue, None
        pump, self._pump = self._pump, None
        self._session_id = None
        self._turn = None
        self._completed_turn = None
        self._voice_turn_seq = None
        self._adopted_voice_seq = None
        self._interrupted_turn = None
        self._reconnecting = False
        self._reconnect_owner = None
        self._resumption_handle = None
        self._in_text = ""
        self._out_text = ""
        self.model_frame_id = None
        self._last_frame_at = float("-inf")
        self._audio_queue.clear()
        self._pending_frame = None
        self._reset_turn_timing()
        self._reject_pending(reason)
        await self._cancel_frame_flush()
        if queue is not None:
            queue.purge_media(audio=True, frame=True)
            queue.close()
        if pump is not None:
            if not pump.done():
                pump.cancel()
            self._retired_pumps.add(pump)
            pump.add_done_callback(self._retired_pumps.discard)

        if (
            not self._closed
            and self._media_state_set
            and (self._mic_state == "live" or self._screen_state == "active")
        ):
            expected_gen = self._stream_gen
            try:
                opened = await self._open_stream(
                    resumption_handle=self._resumption_handle,
                    expected_gen=expected_gen,
                    only_if_closed_queue=True,
                )
            except Exception as exc:
                await self._events.put(exc)
                return
            if (
                opened
                and self._queue is not None
                and not self._closed
                and self._screen_state == "active"
                and self._latest_frame is not None
            ):
                self._send_frame_now(self._latest_frame, time.monotonic())

    # --- output & reconnect ------------------------------------------------

    async def _read(self, stream, queue: _BitBotLiveRequestQueue, stream_gen: int) -> None:
        reconnect_reason: str | None = None
        pending_exc: BaseException | None = None
        try:
            async with aclosing(stream):
                async for event in stream:
                    if self._closed or queue is not self._queue or stream_gen != self._stream_gen:
                        return
                    update = getattr(event, "live_session_resumption_update", None)
                    if update is not None:
                        new_handle = getattr(update, "new_handle", None)
                        if new_handle:
                            self._resumption_handle = new_handle
                        elif getattr(update, "resumable", None) is False:
                            self._resumption_handle = None
                    for live_event in self.translate(event):
                        await self._events.put(live_event)
                    if getattr(event, "go_away", None) is not None:
                        reconnect_reason = "go_away"
                        break
        except asyncio.CancelledError:
            return
        except Exception as exc:
            if self._closed or queue is not self._queue or stream_gen != self._stream_gen:
                return
            is_recoverable = isinstance(
                exc, (ConnectionError, TimeoutError, OSError)
            ) and not isinstance(exc, PermissionError)
            if not is_recoverable or (
                not self._media_state_set and self._resumption_handle is None
            ):
                await self._events.put(_StreamError(stream_gen, exc))
                return
            reconnect_reason = "stream_error"
            pending_exc = exc

        if reconnect_reason is None:
            return
        if self._closed or queue is not self._queue or stream_gen != self._stream_gen:
            return
        await self._handle_reconnect(reconnect_reason, queue, stream_gen, pending_exc)

    async def _handle_reconnect(
        self,
        reason: str,
        old_queue: _BitBotLiveRequestQueue,
        stream_gen: int,
        first_exc: BaseException | None,
    ) -> None:
        self._reconnecting = True
        self._reconnect_owner = stream_gen
        try:
            if self._queue is old_queue:
                self._queue = None
            self._session_id = None
            await self._cancel_frame_flush()

            dropped_audio = len(self._audio_queue) + old_queue.purge_media(audio=True)
            self._audio_queue.clear()
            dropped_frames = (1 if self._pending_frame is not None else 0) + old_queue.purge_media(
                frame=True
            )
            self._pending_frame = None
            self._clear_frame_state()
            self._in_text = ""
            self._out_text = ""
            self._voice_turn_seq = None
            self._adopted_voice_seq = None
            self._interrupted_turn = None
            self._reset_turn_timing()
            old_queue.close()
            self._reject_pending("live stream reconnected")

            if dropped_audio > 0:
                self._dropped_audio += dropped_audio
            if dropped_frames > 0:
                self._dropped_frames += dropped_frames
            if dropped_audio + dropped_frames > 0:
                await self._events.put(
                    LiveEvent(
                        0,
                        "media_status",
                        status_event="discontinuity",
                        count=dropped_audio + dropped_frames,
                        reason="reconnect",
                    )
                )

            last_exc: BaseException | None = first_exc
            current_reason = reason
            while True:
                if self._closed or stream_gen != self._stream_gen:
                    return
                self._reconnect_attempts += 1
                if self._reconnect_attempts > self._max_reconnects:
                    if self._reconnect_owner == stream_gen:
                        self._reconnecting = False
                        self._reconnect_owner = None
                    err = (
                        last_exc
                        if last_exc is not None
                        else ConnectionError(
                            "live stream disconnected after max reconnect attempts"
                        )
                    )
                    await self._events.put(_StreamError(self._stream_gen, err))
                    return

                await self._events.put(
                    LiveEvent(
                        0,
                        "media_status",
                        status_event="reconnecting",
                        count=self._reconnect_attempts,
                        reason=current_reason,
                    )
                )
                if self._timing_enabled:
                    await self._events.put(
                        LiveEvent(
                            0,
                            "timing",
                            stage="reconnect_start",
                            at_ms=time.monotonic() * 1000.0,
                        )
                    )
                backoff_s = RECONNECT_BACKOFF_S * (2 ** (self._reconnect_attempts - 1))
                if backoff_s > 0:
                    await asyncio.sleep(backoff_s)
                    if self._closed or stream_gen != self._stream_gen:
                        return
                try:
                    opened = await self._open_stream(
                        resumption_handle=self._resumption_handle,
                        expected_gen=stream_gen,
                        only_if_closed_queue=True,
                    )
                except Exception as exc:
                    if self._closed or stream_gen != self._stream_gen:
                        return
                    is_recoverable = isinstance(
                        exc, (ConnectionError, TimeoutError, OSError)
                    ) and not isinstance(exc, PermissionError)
                    if not is_recoverable:
                        if self._reconnect_owner == stream_gen:
                            self._reconnecting = False
                            self._reconnect_owner = None
                        await self._events.put(_StreamError(self._stream_gen, exc))
                        return
                    last_exc = exc
                    current_reason = "stream_error"
                    continue

                if not opened:
                    return

                if self._reconnect_owner == stream_gen:
                    self._reconnecting = False
                    self._reconnect_owner = None
                await self._events.put(
                    LiveEvent(0, "media_status", status_event="reconnected", count=0)
                )
                if self._timing_enabled:
                    await self._events.put(
                        LiveEvent(
                            0,
                            "timing",
                            stage="reconnect_done",
                            at_ms=time.monotonic() * 1000.0,
                        )
                    )
                return
        finally:
            if self._reconnect_owner == stream_gen:
                self._reconnecting = False
                self._reconnect_owner = None

    async def events(self) -> AsyncIterator[LiveEvent]:
        while True:
            item = await self._events.get()
            if item is None:
                return
            if isinstance(item, _StreamError):
                if item.stream_gen == self._stream_gen and not self._closed:
                    raise item.error
                continue
            if isinstance(item, BaseException):
                raise item
            yield item
