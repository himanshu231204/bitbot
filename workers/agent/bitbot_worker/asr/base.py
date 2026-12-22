"""What a local speech recogniser provides."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class Unavailable(Exception):
    """The recogniser cannot run here. The message is safe to log."""


@dataclass(frozen=True)
class Hypothesis:
    """The current utterance so far. final means the next text is a new one."""

    text: str
    final: bool


class Recognizer(Protocol):
    """Called from one thread at a time, never from the event loop."""

    def load(self) -> None:
        """Load the model. Raises Unavailable when it cannot. Never downloads."""

    def accept(self, pcm: bytes) -> list[Hypothesis]:
        """Take 16-bit mono PCM at 16 kHz and return what changed, oldest first."""

    def reset(self) -> None:
        """Forget the utterance in progress."""

    def close(self) -> None:
        """Release the model."""
