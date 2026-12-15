"""Run the worker on stdin and stdout: python -m bitbot_worker --script FILE."""

from __future__ import annotations

import argparse
import asyncio
import sys
from typing import AsyncIterator

from . import protocol
from .fake_live import FakeLiveSession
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


def main() -> int:
    parser = argparse.ArgumentParser(prog="bitbot_worker")
    parser.add_argument("--session", choices=["fake"], default="fake",
                        help="live session to drive; Gemini Live arrives in a later change")
    parser.add_argument("--script", required=True, help="fake session script (JSON)")
    args = parser.parse_args()
    session = FakeLiveSession.from_file(args.script)
    asyncio.run(Worker(session, write_stdout).run(stdin_lines()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
