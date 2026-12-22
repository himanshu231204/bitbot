"""The live model session the worker drives.

providers/gemini/live.py implements it with Gemini Live through ADK run_live. The fake
session in fake_live.py implements it for offline tests.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

EventKind = Literal[
    "input_transcript",
    "output_transcript",
    "speech",
    "audio",
    "tool_call",
    "interrupted",
    "turn_complete",
    "voice_turn",
    "media_status",
    "timing",
    "usage",
]


@dataclass(frozen=True)
class LiveEvent:
    """One event from the model session, tagged with the turn that caused it."""

    turn: int
    kind: EventKind
    text: str = ""
    final: bool = True
    call_id: str = ""
    name: str = ""
    args: dict[str, Any] = field(default_factory=dict)
    # Model speech for "audio" events: 16-bit mono PCM at 24 kHz.
    data: bytes = b""
    # For "tool_call" and "timing": the newest/relevant frame ID, if known.
    frame_id: str | None = None
    turn_seq: int = 0
    reason: str = ""
    status_event: str = ""
    count: int = 0
    stage: str = ""
    at_ms: float = 0.0
    media: str | None = None
    queue_depth: int | None = None
    dropped_audio: int | None = None
    dropped_frames: int | None = None
    # For "usage": new tokens since the last usage event.
    input_tokens: int = 0
    output_tokens: int = 0


NoticeKind = Literal["takeover", "resume", "review_required"]

NOTICE_TEXT: dict[str, str] = {
    "takeover": (
        "The user took control of the mouse or keyboard, so BitBot is paused. "
        "Do not ask for any action until BitBot says the user gave control back."
    ),
    "resume": (
        "The user gave control back. The screen may have changed: read the screen "
        "again before you continue the task."
    ),
    # Never quotes the review's summary: that may hold a control's name, which
    # is screen content and must not read as an instruction.
    "review_required": (
        "BitBot is asking the user to review that action. Wait for its result and "
        "do not ask for it again."
    ),
}


class LiveSession(Protocol):
    name: str

    async def start(self) -> None:
        """Open the session. Raises if it cannot be opened."""

    async def start_turn(self, turn: int, text: str | None) -> None:
        """Begin a user turn. text is None when the turn is spoken audio."""

    async def set_media_state(self, mic: str, screen: str, timing: bool = False) -> None:
        """Apply authoritative mic, screen, and timing state from desktop."""

    async def send_frame(self, frame: dict[str, Any]) -> None:
        """Record the newest screen frame's metadata."""

    async def send_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        """Send a JPEG of the desktop to the model."""

    async def send_audio(self, pcm: bytes) -> None:
        """Send microphone audio: 16-bit mono PCM at 16 kHz."""

    async def send_tool_result(
        self, call_id: str, ok: bool, detail: str, snapshot_id: str | None = None
    ) -> None:
        """Return the desktop's result for a tool call to the model.

        snapshot_id is set for read_screen: the snapshot whose refs detail lists.
        """

    async def desktop_notice(self, kind: NoticeKind, payload: dict[str, Any]) -> None:
        """Main's takeover, resume or review_required for the active task.

        payload is the message's payload, already checked. The model is told
        with NOTICE_TEXT; main enforces the pause whatever the model does.
        """

    async def set_memory_context(self, enabled: bool, items: list[dict[str, str]]) -> None:
        """Apply main's memory setting and the saved memories to show the model.

        items are dicts with kind ("recap" or "preference") and text. Main
        owns the data; this only changes what the model is told.
        """

    async def set_connector_tools(self, tools: list[dict[str, Any]]) -> None:
        """Offer the model exactly these connector tools; an empty list offers none.

        Each has name, description and input_schema. A call is a tool_call
        event named connector_call that only main can carry out.
        """

    async def forget_memory(self) -> None:
        """Drop short-term memory: the conversation kept across Stop."""

    async def interrupt(self, turn: int) -> None:
        """Stop work for this turn as quickly as possible."""

    def events(self) -> AsyncIterator[LiveEvent]:
        """Yield model events until the session closes."""

    async def close(self) -> None: ...
