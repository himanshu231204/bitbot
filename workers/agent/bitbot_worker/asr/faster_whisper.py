"""Local recognition with faster-whisper (MIT), for English, Hindi and Hinglish.

Optional: install requirements-asr.txt and name a folder that already holds a
converted model. The folder must be complete, because the library downloads
what is missing; BitBot never fetches a model by itself.

Whisper is not a streaming model. This transcribes the utterance so far every
half second and once more after a pause, so partial text can change. It starts
listening only after a pause, so it never reports the end of a sentence whose
beginning it missed.
"""

from __future__ import annotations

from array import array
from collections import deque
from pathlib import Path
from typing import Any

from .base import Hypothesis, Unavailable

# Without a local tokenizer.json faster-whisper fetches one from the Hub.
REQUIRED_FILES = ("model.bin", "config.json", "tokenizer.json")

BYTES_PER_MS = 32
PARTIAL_EVERY_MS = 500
END_AFTER_MS = 600
MAX_UTTERANCE_MS = 15_000
# Kept from before speech was noticed, so the first sound is not cut off.
LEAD_IN_MS = 300
MIN_LEVEL = 300.0
OVER_FLOOR = 3.0


def _level(pcm: bytes) -> float:
    samples = array("h", pcm[: len(pcm) // 2 * 2])
    if not samples:
        return 0.0
    return (sum(s * s for s in samples) / len(samples)) ** 0.5


class FasterWhisperRecognizer:
    def __init__(self, model_path: str):
        self.model_path = model_path
        self._model: Any = None
        self._numpy: Any = None
        self._floor = MIN_LEVEL / OVER_FLOOR
        self._lead_in: deque[bytes] = deque()
        self.reset()

    def load(self) -> None:
        folder = Path(self.model_path)
        missing = [name for name in REQUIRED_FILES if not (folder / name).is_file()]
        if missing:
            raise Unavailable(f"the model folder needs {', '.join(missing)}")
        try:
            import numpy
            from faster_whisper import WhisperModel
        except ImportError as exc:
            raise Unavailable(f"install requirements-asr.txt ({exc.name} is missing)") from None
        self._numpy = numpy
        self._model = WhisperModel(
            self.model_path, device="cpu", compute_type="int8", local_files_only=True
        )

    def reset(self) -> None:
        self._utterance = bytearray()
        self._new_ms = 0
        self._quiet_ms = 0
        self._speaking = False
        self._after_pause = False
        self._lead_in.clear()

    def close(self) -> None:
        self.reset()
        self._model = None

    def accept(self, pcm: bytes) -> list[Hypothesis]:
        ms = len(pcm) // BYTES_PER_MS
        level = _level(pcm)
        loud = level >= max(MIN_LEVEL, self._floor * OVER_FLOOR)
        # Follow quiet quickly, and lasting noise slowly so it cannot pass for speech.
        self._floor += (level - self._floor) * (0.001 if loud else 0.1)
        if not self._speaking:
            if not loud:
                self._quiet_ms += ms
                self._after_pause = self._after_pause or self._quiet_ms >= END_AFTER_MS
                self._lead_in.append(pcm)
                while sum(map(len, self._lead_in)) > LEAD_IN_MS * BYTES_PER_MS:
                    self._lead_in.popleft()
                return []
            self._quiet_ms = 0
            if not self._after_pause:
                return []
            self._speaking = True
            for earlier in self._lead_in:
                self._utterance += earlier
            self._lead_in.clear()
        self._utterance += pcm
        self._quiet_ms = 0 if loud else self._quiet_ms + ms
        if loud:
            self._new_ms += ms
        if self._quiet_ms >= END_AFTER_MS:
            text = self._transcribe()
            self.reset()
            self._after_pause = True
            return [Hypothesis(text, True)]
        if len(self._utterance) >= MAX_UTTERANCE_MS * BYTES_PER_MS:
            # Its end would be cut off, and with it perhaps a "no".
            self.reset()
            return [Hypothesis("", True)]
        if self._new_ms >= PARTIAL_EVERY_MS:
            self._new_ms = 0
            return [Hypothesis(self._transcribe(), False)]
        return []

    def _transcribe(self) -> str:
        np = self._numpy
        audio = np.frombuffer(bytes(self._utterance), dtype=np.int16).astype(np.float32) / 32768.0
        segments, _ = self._model.transcribe(
            audio,
            beam_size=1,
            temperature=0.0,
            condition_on_previous_text=False,
            without_timestamps=True,
        )
        return "".join(segment.text for segment in segments).strip()
