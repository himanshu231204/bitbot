"""Newline-delimited JSON framing for the desktop-worker control channel.

stdout carries protocol messages only. Diagnostics go to stderr, and screen
or audio content never goes to either.
"""

from __future__ import annotations

import json
import re
from typing import Any

from . import PROTOCOL_VERSION

DESKTOP_TYPES = {
    "request",
    "frame",
    "tool_result",
    "cancel",
    "shutdown",
    "media_state",
    "memory_context",
    "memory_forget",
    "connector_tools",
    "takeover",
    "resume",
    "review_required",
}
# Main's word on a running task: the user took control, gave it back, or is
# being asked to review one proposal. Forwarded to the live session.
CONTROL_TYPES = {"takeover", "resume", "review_required"}
TAKEOVER_SOURCES = {"mouse", "keyboard"}
REVIEW_KINDS = {
    "click_element",
    "desktop_input",
    "desktop_action",
    "browser_navigate",
    "browser_action",
    "open_app",
    "edit_file",
    "connector_tool",
}
MAX_REVIEW_SUMMARY = 300
MIN_COUNTDOWN_MS, MAX_COUNTDOWN_MS = 1000, 60000
SESSION_TYPES = {
    "frame",
    "shutdown",
    "ready",
    "media_state",
    "voice_turn",
    "media_status",
    "memory_context",
    "memory_forget",
    "connector_tools",
}
MEMORY_KINDS = {"recap", "preference"}
MAX_MEMORY_ITEMS = 8
MAX_MEMORY_TEXT = 600
MAX_CONNECTOR_TOOLS = 32
MAX_CONNECTOR_DESCRIPTION = 400
CONNECTOR_TOOL_NAME = re.compile(r"[a-z][a-z0-9-]{0,31}__[A-Za-z0-9_-]{1,64}")


class MalformedMessage(ValueError):
    """An input line that is not a well-formed desktop message."""


def make(type_: str, task_id: str | None, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "protocol_version": PROTOCOL_VERSION,
        "type": type_,
        "task_id": task_id,
        "payload": payload or {},
    }


def encode(message: dict[str, Any]) -> str:
    return json.dumps(message, ensure_ascii=False, separators=(",", ":")) + "\n"


def _check_review(payload: dict[str, Any]) -> None:
    if set(payload) != {"call_id", "kind", "summary", "countdown_ms"}:
        raise MalformedMessage("review_required needs call_id, kind, summary and countdown_ms")
    if not isinstance(payload["call_id"], str) or not payload["call_id"]:
        raise MalformedMessage("review_required needs a call_id")
    if not isinstance(payload["kind"], str) or payload["kind"] not in REVIEW_KINDS:
        raise MalformedMessage("review_required names an unknown action kind")
    summary = payload["summary"]
    if not isinstance(summary, str) or not 1 <= len(summary) <= MAX_REVIEW_SUMMARY:
        raise MalformedMessage(f"review_required summary must be 1 to {MAX_REVIEW_SUMMARY} long")
    countdown = payload["countdown_ms"]
    if (
        isinstance(countdown, bool)
        or not isinstance(countdown, int)
        or not MIN_COUNTDOWN_MS <= countdown <= MAX_COUNTDOWN_MS
    ):
        raise MalformedMessage("review_required countdown_ms must be 1000 to 60000")


def decode(line: str) -> dict[str, Any]:
    """Parse one desktop message and check its envelope and payload basics.

    The desktop validates against the full schema before sending; this check
    keeps a bad line from reaching the session.
    """
    try:
        message = json.loads(line)
    except json.JSONDecodeError as exc:
        raise MalformedMessage(f"not JSON: {exc.msg}") from None
    if not isinstance(message, dict):
        raise MalformedMessage("message must be a JSON object")
    if set(message) != {"protocol_version", "type", "task_id", "payload"}:
        raise MalformedMessage("message needs exactly protocol_version, type, task_id and payload")
    if message["protocol_version"] != PROTOCOL_VERSION:
        raise MalformedMessage(f"unsupported protocol_version {message['protocol_version']!r}")
    type_ = message["type"]
    if not isinstance(type_, str) or type_ not in DESKTOP_TYPES:
        raise MalformedMessage(f"unexpected message type {type_!r} from desktop")
    task_id = message["task_id"]
    if type_ in SESSION_TYPES:
        if task_id is not None:
            raise MalformedMessage(f"{type_} must have a null task_id")
    payload = message["payload"]
    if not isinstance(payload, dict):
        raise MalformedMessage("payload must be an object")
    # Stop with no task running still has words in progress to drop.
    idle_stop = type_ == "cancel" and task_id is None and payload.get("reason") == "stop"
    if type_ not in SESSION_TYPES and not idle_stop:
        if not isinstance(task_id, str) or not task_id:
            raise MalformedMessage(f"{type_} needs a task_id")

    if type_ == "request":
        source = payload.get("input")
        if not isinstance(source, dict) or source.get("kind") not in {"text", "voice"}:
            raise MalformedMessage("request needs input.kind text or voice")
        if source["kind"] == "text" and not (
            isinstance(source.get("text"), str) and source["text"]
        ):
            raise MalformedMessage("text request needs non-empty input.text")
        if "turn_seq" in source:
            if source["kind"] != "voice":
                raise MalformedMessage("only voice request may set input.turn_seq")
            turn_seq = source["turn_seq"]
            if isinstance(turn_seq, bool) or not isinstance(turn_seq, int) or turn_seq < 1:
                raise MalformedMessage("request input.turn_seq must be an integer >= 1")
    elif type_ == "frame":
        if not isinstance(payload.get("frame_id"), str) or not payload["frame_id"]:
            raise MalformedMessage("frame needs a frame_id")
    elif type_ == "media_state":
        mic = payload.get("mic")
        screen = payload.get("screen")
        if not isinstance(mic, str) or mic not in {"off", "live", "muted"}:
            raise MalformedMessage("media_state needs mic off, live, or muted")
        if not isinstance(screen, str) or screen not in {"off", "active", "paused"}:
            raise MalformedMessage("media_state needs screen off, active, or paused")
        if "timing" in payload and not isinstance(payload["timing"], bool):
            raise MalformedMessage("media_state timing must be a boolean")
    elif type_ == "memory_context":
        if not isinstance(payload.get("enabled"), bool):
            raise MalformedMessage("memory_context needs enabled true or false")
        items = payload.get("items")
        if not isinstance(items, list) or len(items) > MAX_MEMORY_ITEMS:
            raise MalformedMessage(f"memory_context needs items, at most {MAX_MEMORY_ITEMS}")
        for item in items:
            if not isinstance(item, dict) or item.get("kind") not in MEMORY_KINDS:
                raise MalformedMessage("memory_context items need kind recap or preference")
            text = item.get("text")
            if not isinstance(text, str) or not 1 <= len(text) <= MAX_MEMORY_TEXT:
                raise MalformedMessage("memory_context items need text of 1 to 600 characters")
    elif type_ == "connector_tools":
        tools = payload.get("tools")
        if not isinstance(tools, list) or len(tools) > MAX_CONNECTOR_TOOLS:
            raise MalformedMessage(f"connector_tools needs tools, at most {MAX_CONNECTOR_TOOLS}")
        for tool in tools:
            if not isinstance(tool, dict) or set(tool) != {"name", "description", "input_schema"}:
                raise MalformedMessage("connector tools need name, description and input_schema")
            name, description = tool["name"], tool["description"]
            if not isinstance(name, str) or not CONNECTOR_TOOL_NAME.fullmatch(name):
                raise MalformedMessage("connector tool names look like connector__tool")
            if (
                not isinstance(description, str)
                or not 1 <= len(description) <= MAX_CONNECTOR_DESCRIPTION
            ):
                raise MalformedMessage("connector tools need a short description")
            if not isinstance(tool["input_schema"], dict):
                raise MalformedMessage("connector tools need an input_schema object")
    elif type_ == "tool_result":
        if not isinstance(payload.get("call_id"), str) or not isinstance(payload.get("ok"), bool):
            raise MalformedMessage("tool_result needs call_id and ok")
        snapshot_id = payload.get("snapshot_id")
        if snapshot_id is not None and not (isinstance(snapshot_id, str) and snapshot_id):
            raise MalformedMessage("tool_result snapshot_id must be a non-empty string")
    elif type_ == "takeover":
        source = payload.get("source")
        if set(payload) != {"source"} or not isinstance(source, str):
            raise MalformedMessage("takeover needs only a source")
        if source not in TAKEOVER_SOURCES:
            raise MalformedMessage("takeover source must be mouse or keyboard")
    elif type_ == "resume":
        if payload:
            raise MalformedMessage("resume takes no payload")
    elif type_ == "review_required":
        _check_review(payload)
    return message
