"""Turn ADK events into BitBot LiveEvents: transcripts, speech, timing and usage.

GeminiLiveSession mixes this in.
"""

from __future__ import annotations

import time
from typing import Any

from ...live import LiveEvent


class _EventsMixin:
    """Event translation for GeminiLiveSession; uses the session's state."""

    # --- helpers for events & timing ---------------------------------------

    def _emit_media_status_nowait(self, event: str, count: int, *, reason: str = "") -> None:
        self._events.put_nowait(
            LiveEvent(turn=0, kind="media_status", status_event=event, count=count, reason=reason)
        )

    def _emit_timing_nowait(
        self,
        *,
        stage: str,
        at_ms: float,
        turn: int = 0,
        turn_seq: int = 0,
        media: str | None = None,
        frame_id: str | None = None,
        queue_depth: int | None = None,
        dropped_audio: int | None = None,
        dropped_frames: int | None = None,
    ) -> None:
        self._events.put_nowait(
            LiveEvent(
                turn=turn,
                kind="timing",
                turn_seq=turn_seq,
                stage=stage,
                at_ms=at_ms,
                media=media,
                frame_id=frame_id,
                queue_depth=queue_depth,
                dropped_audio=dropped_audio,
                dropped_frames=dropped_frames,
            )
        )

    def _reset_turn_timing(self) -> None:
        self._turn_speech_end_sent = False
        self._turn_first_response_sent = False
        self._turn_first_audio_sent = False
        self._turn_first_tool_sent = False

    def _open_voice_turn(self, out: list[LiveEvent]) -> None:
        # Keep the old stream cancellable until main adopts the interruption.
        # A zero turn is still unowned and must fail the worker ownership check.
        interrupted = self._interrupted_turn
        self._interrupted_turn = None
        self._turn = None
        self._completed_turn = interrupted
        self._in_text = ""
        self._out_text = ""
        reason = "barge_in" if interrupted is not None else "speech"
        self._next_voice_seq += 1
        seq = self._next_voice_seq
        self._voice_turn_seq = seq
        self._reset_turn_timing()
        out.append(LiveEvent(interrupted or 0, "voice_turn", turn_seq=seq, reason=reason))
        if self._timing_enabled:
            out.append(
                LiveEvent(
                    0,
                    "timing",
                    turn_seq=seq,
                    stage="turn_start",
                    at_ms=time.monotonic() * 1000.0,
                    media="audio",
                )
            )

    def _maybe_emit_first_response(self, turn: int, turn_seq: int, out: list[LiveEvent]) -> None:
        if self._timing_enabled and not self._turn_first_response_sent:
            self._turn_first_response_sent = True
            out.append(
                LiveEvent(
                    turn,
                    "timing",
                    turn_seq=turn_seq,
                    stage="first_response",
                    at_ms=time.monotonic() * 1000.0,
                )
            )

    def reset_usage_baseline(self) -> None:
        """Assume new-connection totals start at zero; keep the prior estimate."""
        self._usage_seen = (0, 0)

    def _usage_events(self, event: Any) -> list[LiveEvent]:
        """Estimate deltas assuming connection-cumulative provider totals.

        Counter scope, resets on resumption, and handling of thinking tokens
        must be verified with the real pinned ADK/model before billing reliance.
        """
        meta = getattr(event, "usage_metadata", None)
        if meta is None:
            return []
        total_in = getattr(meta, "prompt_token_count", None)
        total_out = getattr(meta, "candidates_token_count", None)
        if not isinstance(total_in, int) or not isinstance(total_out, int):
            return []
        thoughts = getattr(meta, "thoughts_token_count", None)
        if isinstance(thoughts, int):
            total_out += thoughts  # estimate thinking tokens as output
        seen_in, seen_out = self._usage_seen
        # A decrease is treated as a counter reset for this estimate.
        if total_in < seen_in or total_out < seen_out:
            seen_in = seen_out = 0
        self._usage_seen = (total_in, total_out)
        delta_in, delta_out = total_in - seen_in, total_out - seen_out
        if delta_in == 0 and delta_out == 0:
            return []
        return [LiveEvent(0, "usage", input_tokens=delta_in, output_tokens=delta_out)]

    def translate(self, event: Any) -> list[LiveEvent]:
        """Turn one ADK event into worker events for the current turn."""
        out: list[LiveEvent] = []
        error = getattr(event, "error_code", None)
        if error:
            raise RuntimeError(f"live session error {error}")

        in_tr = getattr(event, "input_transcription", None)
        out_tr = getattr(event, "output_transcription", None)
        content = getattr(event, "content", None)
        out.extend(self._usage_events(event))
        audio_blobs: list[bytes] = []
        for part in (content.parts or []) if content else []:
            blob = getattr(part, "inline_data", None)
            if blob is not None and (blob.mime_type or "").startswith("audio/") and blob.data:
                audio_blobs.append(blob.data)

        has_in = in_tr is not None and (
            bool(in_tr.text)
            or (
                bool(in_tr.finished)
                and (self._turn is not None or self._voice_turn_seq is not None)
            )
        )
        has_out = out_tr is not None and (
            bool(out_tr.text) or (bool(out_tr.finished) and bool(self._out_text))
        )
        has_activity = has_in or has_out or bool(audio_blobs)

        if has_activity:
            self._reconnect_attempts = 0
            if (
                self._interrupted_turn is not None
                and self._media_state_set
                and self._mic_state == "live"
            ):
                self._open_voice_turn(out)
            elif self._turn is None and self._voice_turn_seq is None:
                if self._media_state_set and self._mic_state == "live":
                    self._open_voice_turn(out)
                else:
                    return out

        if self._turn is not None:
            turn, turn_seq = self._turn, 0
        elif self._voice_turn_seq is not None:
            turn, turn_seq = 0, self._voice_turn_seq
        else:
            return out

        if in_tr is not None:
            self._in_text += in_tr.text or ""
            finished = bool(in_tr.finished)
            if self._in_text or finished:
                out.append(
                    LiveEvent(
                        turn,
                        "input_transcript",
                        text=self._in_text,
                        final=finished,
                        turn_seq=turn_seq,
                    )
                )
            if finished:
                self._in_text = ""
                if self._timing_enabled and not self._turn_speech_end_sent:
                    self._turn_speech_end_sent = True
                    out.append(
                        LiveEvent(
                            turn,
                            "timing",
                            turn_seq=turn_seq,
                            stage="speech_end",
                            at_ms=time.monotonic() * 1000.0,
                            media="audio",
                        )
                    )

        if out_tr is not None:
            self._out_text += out_tr.text or ""
            finished = bool(out_tr.finished)
            if self._out_text:
                self._maybe_emit_first_response(turn, turn_seq, out)
                out.append(
                    LiveEvent(
                        turn,
                        "output_transcript",
                        text=self._out_text,
                        final=finished,
                        turn_seq=turn_seq,
                    )
                )
                if finished:
                    out.append(LiveEvent(turn, "speech", text=self._out_text, turn_seq=turn_seq))
            if finished:
                self._out_text = ""

        for pcm in audio_blobs:
            self._maybe_emit_first_response(turn, turn_seq, out)
            out.append(LiveEvent(turn, "audio", data=pcm, turn_seq=turn_seq))
            if self._timing_enabled and not self._turn_first_audio_sent:
                self._turn_first_audio_sent = True
                out.append(
                    LiveEvent(
                        turn,
                        "timing",
                        turn_seq=turn_seq,
                        stage="first_audio",
                        at_ms=time.monotonic() * 1000.0,
                        media="audio",
                    )
                )

        if getattr(event, "interrupted", None):
            self._out_text = ""
            if self._media_state_set and self._mic_state == "live":
                self._interrupted_turn = turn
            out.append(LiveEvent(turn, "interrupted", turn_seq=turn_seq))
        if getattr(event, "turn_complete", None):
            self._out_text = ""
            self._in_text = ""
            out.append(LiveEvent(turn, "turn_complete", turn_seq=turn_seq))
            if self._turn is not None:
                self._completed_turn = self._turn
            self._turn = None
            self._voice_turn_seq = None
            self._reset_turn_timing()
        return out
