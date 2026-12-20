"""Frames and mic audio from the desktop to Gemini Live.

GeminiLiveSession mixes this in. It keeps the latest desktop frame, sends at
most one frame per FRAME_INTERVAL_S, and queues mic audio for the stream.
"""

from __future__ import annotations

import asyncio
import time
from contextlib import suppress
from dataclasses import dataclass
from typing import Any

FRAME_INTERVAL_S = 1.0  # the Live API takes at most one video frame per second
MAX_FRAME_META = 16
_RECONNECT_POLL_S = 0.01


@dataclass
class LatestFrame:
    """Latest merged desktop frame metadata and JPEG bytes."""

    frame_id: str
    jpeg: bytes
    captured_at_ms: float | None = None
    displays: list[dict[str, Any]] | None = None


class _FrameAudioMixin:
    """Frame and audio input for GeminiLiveSession; uses the session's state."""

    # --- input -------------------------------------------------------------

    def _clear_frame_state(self) -> None:
        self._latest_frame = None
        self._frame_meta.clear()
        self._frame_images.clear()
        self._frame_order.clear()
        self.model_frame_id = None
        self._last_frame_at = float("-inf")

    def _touch_frame(self, frame_id: str) -> None:
        self._frame_order[frame_id] = None
        self._frame_order.move_to_end(frame_id)
        while len(self._frame_order) > MAX_FRAME_META:
            evicted_id, _ = self._frame_order.popitem(last=False)
            self._frame_meta.pop(evicted_id, None)
            self._frame_images.pop(evicted_id, None)

    def _build_frame(self, frame_id: str, jpeg: bytes) -> LatestFrame:
        meta = self._frame_meta.get(frame_id)
        if meta is None:
            return LatestFrame(frame_id=frame_id, jpeg=jpeg)
        raw_displays = meta.get("displays")
        displays = [dict(d) for d in raw_displays] if isinstance(raw_displays, list) else None
        return LatestFrame(
            frame_id=frame_id,
            jpeg=jpeg,
            captured_at_ms=meta.get("captured_at_ms"),
            displays=displays,
        )

    def _newest_image_frame(self) -> LatestFrame | None:
        best_id: str | None = None
        best_ts = float("-inf")
        for fid in self._frame_images:
            meta = self._frame_meta.get(fid)
            if meta is None:
                continue
            ts = float(meta.get("captured_at_ms", 0))
            if ts >= best_ts:
                best_ts = ts
                best_id = fid
        if best_id is not None:
            return self._build_frame(best_id, self._frame_images[best_id])
        return None

    async def send_frame(self, frame: dict[str, Any]) -> None:
        if not self._screen_allowed or self._reconnecting:
            return
        frame_id = frame.get("frame_id")
        if not isinstance(frame_id, str) or not frame_id:
            return
        self._frame_meta[frame_id] = dict(frame)
        self._frame_meta.move_to_end(frame_id)
        self._touch_frame(frame_id)
        if frame_id in self._frame_images:
            merged = self._build_frame(frame_id, self._frame_images[frame_id])
            if self._pending_frame is not None and self._pending_frame.frame_id == frame_id:
                self._pending_frame = merged
            newest = self._newest_image_frame()
            if newest is not None:
                self._latest_frame = newest
            elif self._latest_frame is None or self._latest_frame.frame_id == frame_id:
                self._latest_frame = merged

    async def send_frame_image(self, frame_id: str, jpeg: bytes) -> None:
        if not self._screen_allowed or self._reconnecting:
            return
        self._frame_images[frame_id] = jpeg
        self._frame_images.move_to_end(frame_id)
        self._touch_frame(frame_id)
        candidate = self._build_frame(frame_id, jpeg)
        if (
            self._latest_frame is not None
            and self._latest_frame.captured_at_ms is not None
            and candidate.captured_at_ms is not None
            and candidate.captured_at_ms < self._latest_frame.captured_at_ms
        ):
            return
        self._latest_frame = candidate
        if self._queue is None:
            return

        now = time.monotonic()
        if (
            now - self._last_frame_at >= FRAME_INTERVAL_S
            and self._queue._queue.qsize() < self._max_provider_queue
        ):
            if self._pending_frame is not None:
                self._dropped_frames += 1
                self._emit_media_status_nowait("frame_dropped", 1, reason="backpressure")
                self._pending_frame = None
            await self._cancel_frame_flush()
            self._send_frame_now(candidate, now)
            return

        if self._pending_frame is not None:
            self._dropped_frames += 1
            self._emit_media_status_nowait("frame_dropped", 1, reason="backpressure")
        self._pending_frame = candidate
        if now - self._last_frame_at < FRAME_INTERVAL_S:
            if self._frame_flush is None or self._frame_flush.done():
                delay = FRAME_INTERVAL_S - (now - self._last_frame_at)
                self._frame_flush = asyncio.create_task(self._flush_frame(delay))
        else:
            self._ensure_sender_task()
            self._outbound_event.set()

    async def _cancel_frame_flush(self) -> None:
        flush = self._frame_flush
        self._frame_flush = None
        if flush is not None:
            if not flush.done():
                flush.cancel()
            with suppress(asyncio.CancelledError):
                await flush

    async def _flush_frame(self, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
            if (
                self._closed
                or self._queue is None
                or self._reconnecting
                or not self._screen_allowed
            ):
                return
            if self._pending_frame is None:
                return
            if self._queue._queue.qsize() < self._max_provider_queue:
                frame = self._pending_frame
                self._pending_frame = None
                self._send_frame_now(frame, time.monotonic())
            else:
                self._ensure_sender_task()
                self._outbound_event.set()
        finally:
            if self._frame_flush is asyncio.current_task():
                self._frame_flush = None

    def _send_frame_now(self, frame: LatestFrame, now: float) -> None:
        if self._queue is None:
            return
        self._queue.send_realtime(self._types.Blob(data=frame.jpeg, mime_type="image/jpeg"))
        self._last_frame_at = now
        self.model_frame_id = frame.frame_id
        if self._timing_enabled:
            self._emit_timing_nowait(
                stage="provider_send",
                at_ms=now * 1000.0,
                media="frame",
                frame_id=frame.frame_id,
                queue_depth=self._queue._queue.qsize(),
                dropped_audio=self._dropped_audio,
                dropped_frames=self._dropped_frames,
            )

    def _send_audio_now(self, pcm: bytes) -> None:
        if self._queue is None:
            return
        self._queue.send_realtime(self._types.Blob(data=pcm, mime_type="audio/pcm;rate=16000"))
        self._audio_sent_on_stream = True
        if self._timing_enabled and self._dropped_audio != self._last_dropped_audio_reported:
            self._last_dropped_audio_reported = self._dropped_audio
            self._emit_timing_nowait(
                stage="provider_send",
                at_ms=time.monotonic() * 1000.0,
                media="audio",
                queue_depth=self._queue._queue.qsize(),
                dropped_audio=self._dropped_audio,
                dropped_frames=self._dropped_frames,
            )

    def _wake_sender(self) -> None:
        self._outbound_event.set()

    def _ensure_sender_task(self) -> None:
        if self._closed:
            return
        if self._sender_task is None or self._sender_task.done():
            self._sender_task = asyncio.create_task(self._sender_loop())

    def _drain_outbound(self) -> None:
        if self._closed or self._queue is None or self._reconnecting:
            return
        while (
            self._audio_queue
            and self._queue is not None
            and self._queue._queue.qsize() < self._max_provider_queue
        ):
            if not self._mic_allowed:
                self._audio_queue.clear()
                break
            self._send_audio_now(self._audio_queue.popleft())

        if (
            self._pending_frame is not None
            and self._screen_allowed
            and self._queue is not None
            and self._queue._queue.qsize() < self._max_provider_queue
        ):
            now = time.monotonic()
            if now - self._last_frame_at >= FRAME_INTERVAL_S:
                frame = self._pending_frame
                self._pending_frame = None
                if self._frame_flush is not None and not self._frame_flush.done():
                    self._frame_flush.cancel()
                    self._frame_flush = None
                self._send_frame_now(frame, now)

    async def _sender_loop(self) -> None:
        try:
            while not self._closed:
                await self._outbound_event.wait()
                self._outbound_event.clear()
                while not self._closed:
                    self._drain_outbound()
                    waiting_audio = bool(
                        self._audio_queue and self._queue is not None and not self._reconnecting
                    )
                    waiting_frame = bool(
                        self._pending_frame is not None
                        and self._queue is not None
                        and not self._reconnecting
                        and time.monotonic() - self._last_frame_at >= FRAME_INTERVAL_S
                    )
                    if not (waiting_audio or waiting_frame):
                        break
                    with suppress(TimeoutError):
                        await asyncio.wait_for(
                            self._outbound_event.wait(), timeout=_RECONNECT_POLL_S
                        )
                    self._outbound_event.clear()
        except asyncio.CancelledError:
            return

    async def send_audio(self, pcm: bytes) -> None:
        if not self._mic_allowed or self._queue is None or self._reconnecting:
            return
        self._drain_outbound()
        if self._max_audio_chunks <= 0:
            self._dropped_audio += 1
            self._emit_media_status_nowait("audio_dropped", 1, reason="backpressure")
            self._emit_media_status_nowait("discontinuity", 1, reason="backpressure")
            return
        if len(self._audio_queue) >= self._max_audio_chunks:
            self._audio_queue.popleft()
            self._dropped_audio += 1
            self._emit_media_status_nowait("audio_dropped", 1, reason="backpressure")
            self._emit_media_status_nowait("discontinuity", 1, reason="backpressure")
        self._audio_queue.append(pcm)
        self._drain_outbound()
        if self._audio_queue:
            self._ensure_sender_task()
            self._outbound_event.set()
