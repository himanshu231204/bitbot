"""Freeze the worker into build/bitbot-worker for Electron Forge on Windows x64."""

import platform
import shutil
import sys
from pathlib import Path

from PyInstaller.__main__ import run

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BUILD = ROOT / "build"


def main() -> None:
    if sys.platform != "win32" or platform.machine() != "AMD64" or sys.maxsize <= 2**32:
        raise SystemExit("Build with x64 Python on Windows x64")
    # PyInstaller otherwise warns about missing imports and still emits an exe.
    from google.adk.runners import Runner  # noqa: F401

    run(
        [
            "--noconfirm",
            "--onedir",
            "--name=bitbot-worker",
            "--log-level=WARN",
            f"--distpath={BUILD}",
            f"--workpath={BUILD / 'pyinstaller'}",
            f"--specpath={BUILD / 'spec'}",
            "--collect-data=google.adk",
            "--collect-data=google.genai",
            "--collect-submodules=websockets",
            "--recursive-copy-metadata=google-adk",
            str(HERE / "frozen_worker.py"),
        ]
    )
    shutil.copy2(ROOT / "tests/fixtures/live/diagram-flow.json", BUILD / "bitbot-worker")


if __name__ == "__main__":
    main()
