"""The live model session the worker drives.

Gemini Live (through ADK run_live) implements this in a later change. The fake
session in fake_live.py implements it for offline tests.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Literal, Protocol

EventKind = Literal["input_transcript", "output_transcript", "speech", "tool_call", "turn_complete"]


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


class LiveSession(Protocol):
    name: str

    async def start_turn(self, turn: int, text: str | None) -> None:
        """Begin a user turn. text is None when the turn is spoken audio."""

    async def send_frame(self, frame: dict[str, Any]) -> None:
        """Pass the newest screen frame's metadata to the session."""

    async def send_tool_result(self, call_id: str, ok: bool, detail: str) -> None:
        """Return the desktop's result for a tool call to the model."""

    async def interrupt(self, turn: int) -> None:
        """Stop generating for this turn as quickly as possible."""

    def events(self) -> AsyncIterator[LiveEvent]:
        """Yield model events until the session closes."""

    async def close(self) -> None: ...
