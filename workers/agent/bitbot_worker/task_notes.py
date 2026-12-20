"""Notes on one task, for the memory recap the worker proposes when it ends."""

from __future__ import annotations

from dataclasses import dataclass, field

# A recap names what was asked and what BitBot said, kept short on purpose.
RECAP_USER_CHARS = 200
RECAP_MODEL_CHARS = 250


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
