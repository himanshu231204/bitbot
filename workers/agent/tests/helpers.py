"""Shared paths, schema validation and a harness that drives the worker."""

from __future__ import annotations

import asyncio
import json
import pathlib
from typing import Any

from bitbot_worker import protocol
from bitbot_worker.fake_live import FakeLiveSession
from bitbot_worker.live import LiveSession
from bitbot_worker.worker import Worker
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

ROOT = pathlib.Path(__file__).resolve().parents[3]
SCHEMA_DIR = ROOT / "packages" / "contracts" / "schema"
FIXTURES = ROOT / "tests" / "fixtures"
SCRIPT = FIXTURES / "live" / "diagram-flow.json"


def _load(path: pathlib.Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def message_validator() -> Draft202012Validator:
    resources = []
    for path in SCHEMA_DIR.glob("*.schema.json"):
        schema = _load(path)
        resources.append((schema["$id"], Resource.from_contents(schema)))
    registry = Registry().with_resources(resources)
    return Draft202012Validator(_load(SCHEMA_DIR / "message.v0.schema.json"), registry=registry)


VALIDATOR = message_validator()


def request(task_id: str, text: str | None) -> dict[str, Any]:
    source = {"kind": "voice"} if text is None else {"kind": "text", "text": text}
    return protocol.make("request", task_id, {"input": source})


class Harness:
    """Runs a Worker on a FakeLiveSession and records what it emits."""

    def __init__(self, session: LiveSession | None = None, recognizer: Any = None) -> None:
        self.session = session if session is not None else FakeLiveSession.from_file(SCRIPT)
        self.out: list[dict[str, Any]] = []
        self.audio_out: list[tuple[str, int]] = []
        self.worker = Worker(
            self.session, self.out.append, audio_out=self._on_audio_out, recognizer=recognizer
        )
        self._lines: asyncio.Queue[str | None] = asyncio.Queue()
        self._task: asyncio.Task[None] | None = None

    async def __aenter__(self) -> Harness:
        self._task = asyncio.create_task(self.worker.run(self._iter()))
        await self.wait_for(lambda m: m["type"] == "ready")
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self._lines.put(None)
        assert self._task is not None
        await asyncio.wait_for(self._task, timeout=5)

    def _on_audio_out(self, task_id: str, pcm: bytes) -> bool:
        self.audio_out.append((task_id, len(pcm)))
        return True

    async def _iter(self):
        while True:
            line = await self._lines.get()
            if line is None:
                return
            yield line

    async def send(self, message: dict[str, Any] | str) -> None:
        line = message if isinstance(message, str) else protocol.encode(message)
        await self._lines.put(line)
        # Let the worker handle the line before the test continues.
        for _ in range(5):
            await asyncio.sleep(0)

    async def wait_for(self, predicate, timeout: float = 2.0) -> dict[str, Any]:
        async def poll():
            while True:
                for message in self.out:
                    if predicate(message):
                        return message
                await asyncio.sleep(0.005)

        return await asyncio.wait_for(poll(), timeout)

    def of(self, task_id: str | None, type_: str | None = None) -> list[dict[str, Any]]:
        return [
            m for m in self.out if m["task_id"] == task_id and (type_ is None or m["type"] == type_)
        ]
