"""Run the worker on stdin and stdout.

python -m bitbot_worker --session fake --script FILE
python -m bitbot_worker --session gemini_live [--model MODEL]
python -m bitbot_worker --session ollama [--model NAME] [--ollama-host URL]
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import AsyncIterator

from . import protocol
from .media import MediaServer
from .worker import Worker


async def stdin_lines() -> AsyncIterator[str]:
    # A reader thread works with the pipes Electron creates on Windows and
    # POSIX alike.
    while True:
        raw = await asyncio.to_thread(sys.stdin.buffer.readline)
        if not raw:
            return
        yield raw.decode("utf-8", errors="replace")


def write_stdout(message: dict) -> None:
    # Binary writes keep line endings as \n on Windows.
    sys.stdout.buffer.write(protocol.encode(message).encode("utf-8"))
    sys.stdout.buffer.flush()


async def serve(session) -> None:
    worker: Worker | None = None

    async def on_audio(pcm: bytes) -> None:
        await worker.on_audio(pcm)

    async def on_frame(frame_id: str, jpeg: bytes) -> None:
        await worker.on_frame_image(frame_id, jpeg)

    media = MediaServer(on_audio, on_frame)
    await media.start()
    worker = Worker(
        session,
        write_stdout,
        audio_out=media.send_audio_out,
        media={"port": media.port, "token": media.token},
    )
    try:
        await worker.run(stdin_lines())
    finally:
        await media.close()


def main() -> int:
    parser = argparse.ArgumentParser(prog="bitbot_worker")
    parser.add_argument("--session", choices=["fake", "gemini_live", "ollama"], default="fake")
    parser.add_argument("--script", help="fake session script (JSON), for --session fake")
    parser.add_argument("--model", help="model ID or Ollama tag, for gemini_live or ollama")
    parser.add_argument(
        "--ollama-host", help="local Ollama URL (loopback only), for --session ollama"
    )
    args = parser.parse_args()

    if args.session == "fake":
        if not args.script:
            parser.error("--session fake needs --script")
        from .fake_live import FakeLiveSession

        session = FakeLiveSession.from_file(args.script)
    elif args.session == "ollama":
        from .ollama_live import DEFAULT_HOST, DEFAULT_MODEL, OllamaLiveSession

        try:
            session = OllamaLiveSession(
                args.model or DEFAULT_MODEL, host=args.ollama_host or DEFAULT_HOST
            )
        except ValueError as exc:
            parser.error(str(exc))
    else:
        try:
            from .providers.gemini.live import DEFAULT_MODEL, GeminiLiveSession
        except ImportError as exc:
            write_stdout(
                protocol.make(
                    "error",
                    None,
                    {
                        "code": "session_failed",
                        "message": f"Gemini Live needs requirements-live.txt installed ({exc.name})",
                        "recoverable": False,
                    },
                )
            )
            return 1
        session = GeminiLiveSession(args.model or DEFAULT_MODEL)
    asyncio.run(serve(session))
    return 0


if __name__ == "__main__":
    sys.exit(main())
