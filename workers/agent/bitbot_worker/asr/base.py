"""What a local speech recogniser provides."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class Unavailable(Exception):
    """The recogniser cannot run here. The message is safe to log."""


@dataclass(frozen=True)
class Hypothesis:
    """The current utterance so far. final means the next text is a new one.

    Empty final text voids what was reported of the utterance.
    """

    text: str
    final: bool


class Recognizer(Protocol):
    """Called from one thread, never from the event loop. Starts as after reset()."""

    def load(self) -> None:
        """Load the model. Raises Unavailable when it cannot. Never downloads."""

    def accept(self, pcm: bytes) -> list[Hypothesis]:
        """Take 16-bit mono PCM at 16 kHz and return what changed, oldest first."""

    def reset(self) -> None:
        """Forget the utterance in progress and ignore sound until a real pause.

        The rest of a sentence must never pass for a whole one: "don't open
        notepad" cut after "don't" would be a command.
        """

    def close(self) -> None:
        """Release the model."""
