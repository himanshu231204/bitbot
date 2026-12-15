"""Local binary media channel between Electron main and the worker.

Screen frames and audio are too large and too frequent for the JSON control
channel, so they travel on a TCP socket bound to 127.0.0.1. The worker
listens on a random port and announces the port and a one-time token in its
`ready` message on stdout, which only Electron main can read. Electron main
connects once and sends the token first. Any other client is dropped.

Each record is: kind (1 byte), body length (4 bytes, big-endian), body.

  HELLO      desktop -> worker  token (UTF-8)
  AUDIO_IN   desktop -> worker  mic audio, 16-bit mono PCM at 16 kHz
  FRAME      desktop -> worker  id length (2 bytes) + frame ID (UTF-8) + JPEG
  AUDIO_OUT  worker -> desktop  id length (2 bytes) + task ID (UTF-8) +
                                model speech, 16-bit mono PCM at 24 kHz

Media stays in memory. Nothing here is logged or written to disk.
"""

from __future__ import annotations

import asyncio
import hmac
import secrets
import struct
import sys
from collections.abc import Awaitable, Callable

HELLO, AUDIO_IN, FRAME, AUDIO_OUT = 0, 1, 2, 3
MAX_BODY = 8 * 1024 * 1024
_HEADER = struct.Struct(">BI")

OnAudio = Callable[[bytes], Awaitable[None]]
OnFrame = Callable[[str, bytes], Awaitable[None]]


class MediaError(ValueError):
    """A record that breaks the media protocol."""


def encode_record(kind: int, body: bytes) -> bytes:
    if len(body) > MAX_BODY:
        raise MediaError("record too large")
    return _HEADER.pack(kind, len(body)) + body


def encode_tagged(tag: str, payload: bytes) -> bytes:
    raw = tag.encode("utf-8")
    if not raw or len(raw) > 0xFFFF:
        raise MediaError("bad tag")
    return struct.pack(">H", len(raw)) + raw + payload


def decode_tagged(body: bytes) -> tuple[str, bytes]:
    if len(body) < 2:
        raise MediaError("tagged record too short")
    (n,) = struct.unpack(">H", body[:2])
    if n == 0 or len(body) < 2 + n:
        raise MediaError("bad tag length")
    try:
        tag = body[2 : 2 + n].decode("utf-8")
    except UnicodeDecodeError:
        raise MediaError("tag is not UTF-8") from None
    return tag, body[2 + n :]


async def read_record(reader: asyncio.StreamReader) -> tuple[int, bytes]:
    header = await reader.readexactly(_HEADER.size)
    kind, length = _HEADER.unpack(header)
    if length > MAX_BODY:
        raise MediaError("record too large")
    return kind, await reader.readexactly(length)


class MediaServer:
    """Accepts one authenticated desktop connection on 127.0.0.1."""

    def __init__(self, on_audio: OnAudio, on_frame: OnFrame):
        self._on_audio = on_audio
        self._on_frame = on_frame
        self.token = secrets.token_hex(16)
        self.port = 0
        self._server: asyncio.base_events.Server | None = None
        self._writer: asyncio.StreamWriter | None = None
        self.connected = asyncio.Event()

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self._server.sockets[0].getsockname()[1]

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if self._writer is not None:
            writer.close()
            return
        try:
            kind, body = await asyncio.wait_for(read_record(reader), timeout=5)
            if kind != HELLO or not hmac.compare_digest(body, self.token.encode()):
                raise MediaError("bad hello")
        except (TimeoutError, MediaError, asyncio.IncompleteReadError, ConnectionError):
            writer.close()
            return
        self._writer = writer
        self.connected.set()
        try:
            while True:
                kind, body = await read_record(reader)
                if kind == AUDIO_IN:
                    await self._on_audio(body)
                elif kind == FRAME:
                    frame_id, jpeg = decode_tagged(body)
                    await self._on_frame(frame_id, jpeg)
                else:
                    raise MediaError(f"unexpected record kind {kind}")
        except asyncio.IncompleteReadError:
            pass  # the desktop closed the channel
        except (MediaError, ConnectionError) as exc:
            print(f"bitbot-worker: media channel closed: {exc}", file=sys.stderr, flush=True)
        finally:
            self._writer = None
            self.connected.clear()
            writer.close()

    def send_audio_out(self, task_id: str, pcm: bytes) -> bool:
        """Queue model speech for the desktop. Returns False with no client."""
        if self._writer is None or self._writer.is_closing():
            return False
        self._writer.write(encode_record(AUDIO_OUT, encode_tagged(task_id, pcm)))
        return True

    async def close(self) -> None:
        if self._writer is not None:
            self._writer.close()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
