"""A fake Ollama server for tests: loopback HTTP, scripted replies, no model."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


class FakeOllama:
    """Serves /api/tags, /api/show and /api/chat.

    chat_script is a list with one entry per /api/chat call. Each entry is a
    list of stream chunks (the JSON objects Ollama would send, one per line).
    """

    def __init__(
        self,
        *,
        models: tuple[str, ...] = ("gemma-test",),
        capabilities: tuple[str, ...] = ("completion", "tools", "vision"),
        chat_script: list[list[dict[str, Any]]] | None = None,
        chunk_delay_s: float = 0.0,
        show_extra: dict[str, Any] | None = None,
        redirect_to: str | None = None,
    ) -> None:
        self.models = models
        self.capabilities = list(capabilities)
        self.chat_script = chat_script or []
        self.chunk_delay_s = chunk_delay_s
        self.show_extra = show_extra or {}
        self.redirect_to = redirect_to
        self.chat_requests: list[dict[str, Any]] = []
        self.show_requests: list[dict[str, Any]] = []
        self.get_paths: list[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def _json(self, status: int, body: Any) -> None:
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:  # noqa: N802
                outer.get_paths.append(self.path)
                if self.path == "/api/tags":
                    self._json(200, {"models": [{"name": m} for m in outer.models]})
                else:
                    self._json(404, {"error": "not found"})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length) or b"{}")
                if self.path == "/api/chat" and outer.redirect_to:
                    self.send_response(302)
                    self.send_header("Location", outer.redirect_to + self.path)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if self.path == "/api/show":
                    outer.show_requests.append(body)
                    if body.get("model") not in outer.models:
                        self._json(404, {"error": f"model '{body.get('model')}' not found"})
                    else:
                        self._json(200, {"capabilities": outer.capabilities, **outer.show_extra})
                elif self.path == "/api/chat":
                    outer.chat_requests.append(body)
                    index = len(outer.chat_requests) - 1
                    chunks = (
                        outer.chat_script[index]
                        if index < len(outer.chat_script)
                        else [{"message": {"role": "assistant", "content": ""}, "done": True}]
                    )
                    self.send_response(200)
                    self.send_header("Content-Type", "application/x-ndjson")
                    self.end_headers()
                    try:
                        for chunk in chunks:
                            self.wfile.write((json.dumps(chunk) + "\n").encode())
                            self.wfile.flush()
                            if outer.chunk_delay_s:
                                threading.Event().wait(outer.chunk_delay_s)
                    except (BrokenPipeError, ConnectionResetError):
                        return
                else:
                    self._json(404, {"error": "not found"})

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def host(self) -> str:
        return f"http://127.0.0.1:{self._server.server_address[1]}"

    def __enter__(self) -> FakeOllama:
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._server.shutdown()
        self._server.server_close()


def text_chunks(*parts: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [
        {"message": {"role": "assistant", "content": p}, "done": False} for p in parts
    ]
    out.append({"message": {"role": "assistant", "content": ""}, "done": True})
    return out


def tool_chunks(name: str, arguments: dict[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "message": {
                "role": "assistant",
                "content": "",
                "tool_calls": [{"function": {"name": name, "arguments": arguments}}],
            },
            "done": False,
        },
        {"message": {"role": "assistant", "content": ""}, "done": True},
    ]
