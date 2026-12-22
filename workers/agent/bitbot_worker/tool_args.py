"""Argument checks for the tools the model may call.

Each check turns a tool call's arguments into the payload of the message the
worker proposes to Electron main, or raises _BadArguments. Main still checks
every proposal against the active task before it acts.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

from .diagram import diagram_problems
from .protocol import CONNECTOR_TOOL_NAME

MAX_RECALL_QUERY = 300

# Element refs come from a read_screen snapshot, for example "e12".
ELEMENT_REF = re.compile(r"e[0-9]{1,5}")  # use fullmatch: "$" accepts a final newline
MAX_LABEL = 60
MAX_EXPECT_NAME = 120
MAX_APP = 60
MAX_PATH = 260
MAX_CONTENT = 65536
MAX_CONNECTOR_ARGUMENTS = 65536
_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")


class _BadArguments(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _diagram(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    diagram = args.get("diagram")
    problems = diagram_problems(diagram)
    if problems:
        raise _BadArguments("invalid_diagram", "; ".join(problems))
    return {"based_on_frame_id": frame_id, "diagram": diagram}


def _read_screen(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    return {"based_on_frame_id": frame_id}


def _show_annotation(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, ref, label = args.get("snapshot_id"), args.get("ref"), args.get("label")
    problems = []
    if not isinstance(snapshot_id, str) or not snapshot_id:
        problems.append("snapshot_id must name the read_screen snapshot")
    if not isinstance(ref, str) or not ELEMENT_REF.fullmatch(ref):
        problems.append(f"ref {ref!r} is not an element ref such as e12 from read_screen")
    if not isinstance(label, str) or not label or len(label) > MAX_LABEL:
        problems.append(f"label must be 1 to {MAX_LABEL} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {
        "based_on_frame_id": frame_id,
        "snapshot_id": snapshot_id,
        "target": {"ref": ref},
        "label": label,
    }


DRAW_COLORS = {"mint", "red", "yellow", "blue", "white"}
MAX_DRAW_SHAPES = 24
MAX_STROKE_POINTS = 64


def _number_in(value: Any, low: float, high: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high


def _point_ok(value: Any) -> bool:
    return (
        isinstance(value, list) and len(value) == 2 and all(_number_in(v, 0, 1000) for v in value)
    )


def draw_shape_problems(shape: Any) -> list[str]:
    """Mirror of the draw_shape rules in message.v0.schema.json (coordinates 0 to 1000)."""
    if not isinstance(shape, dict):
        return ["a shape must be an object"]
    kind = shape.get("kind")
    allowed = {"kind", "color", "label"}
    problems: list[str] = []
    if kind == "arrow":
        allowed |= {"from", "to"}
        for end in ("from", "to"):
            if not _point_ok(shape.get(end)):
                problems.append(f"arrow {end} must be [x, y] between 0 and 1000")
    elif kind in ("box", "ellipse", "highlight"):
        allowed |= {"at", "size"}
        if not _point_ok(shape.get("at")):
            problems.append(f"{kind} at must be [x, y] between 0 and 1000")
        size = shape.get("size")
        if not (
            isinstance(size, list) and len(size) == 2 and all(_number_in(v, 1, 1000) for v in size)
        ):
            problems.append(f"{kind} size must be [width, height] between 1 and 1000")
    elif kind == "stroke":
        allowed = {"kind", "color", "points"}
        points = shape.get("points")
        if not (
            isinstance(points, list)
            and 2 <= len(points) <= MAX_STROKE_POINTS
            and all(_point_ok(pt) for pt in points)
        ):
            problems.append(f"stroke needs 2 to {MAX_STROKE_POINTS} points between 0 and 1000")
    elif kind == "text":
        allowed = {"kind", "color", "at", "text"}
        if not _point_ok(shape.get("at")):
            problems.append("text at must be [x, y] between 0 and 1000")
        text = shape.get("text")
        if not isinstance(text, str) or not text or len(text) > MAX_LABEL:
            problems.append(f"text must be 1 to {MAX_LABEL} characters")
    else:
        return [f"shape kind {kind!r} is not arrow, box, ellipse, highlight, stroke or text"]
    if "color" in shape and shape["color"] not in DRAW_COLORS:
        problems.append("color must be mint, red, yellow, blue or white")
    if "label" in shape and (
        not isinstance(shape["label"], str) or not shape["label"] or len(shape["label"]) > MAX_LABEL
    ):
        problems.append(f"label must be 1 to {MAX_LABEL} characters")
    extra = set(shape) - allowed
    if extra:
        problems.append(f"unexpected fields {sorted(extra)}")
    return problems


def _draw_on_screen(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    mode, shapes = args.get("mode", "replace"), args.get("shapes")
    problems = []
    if not frame_id:
        problems.append("no screen frame has been seen yet, so there is nothing to draw on")
    if mode not in ("replace", "add"):
        problems.append("mode must be replace or add")
    if not isinstance(shapes, list) or not 1 <= len(shapes) <= MAX_DRAW_SHAPES:
        problems.append(f"shapes must hold 1 to {MAX_DRAW_SHAPES} shapes")
    else:
        for i, shape in enumerate(shapes):
            problems += [f"shape {i}: {p}" for p in draw_shape_problems(shape)]
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {"based_on_frame_id": frame_id, "mode": mode, "shapes": shapes}


def _clear_annotations(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    return {}


def _click_element(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, ref, expect_name = (
        args.get("snapshot_id"),
        args.get("ref"),
        args.get("expect_name"),
    )
    problems = []
    if not isinstance(snapshot_id, str) or not snapshot_id:
        problems.append("snapshot_id must name the read_screen snapshot")
    if not isinstance(ref, str) or not ELEMENT_REF.fullmatch(ref):
        problems.append(f"ref {ref!r} is not an element ref such as e12 from read_screen")
    if (
        not isinstance(expect_name, str)
        or not expect_name.strip()
        or len(expect_name) > MAX_EXPECT_NAME
    ):
        problems.append(f"expect_name must be 1 to {MAX_EXPECT_NAME} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {
        "based_on_frame_id": frame_id,
        "snapshot_id": snapshot_id,
        "target": {"ref": ref},
        "expect": {"name": expect_name},
    }


INPUT_KEYS = ("Tab", "Shift+Tab", "Left", "Right", "Up", "Down", "Home", "End")
INPUT_FORBIDDEN = re.compile(
    r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]"
)


def _desktop_input(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    snapshot_id, value = args.get("snapshot_id"), args.get("input")
    if set(args) != {"snapshot_id", "input"} or not isinstance(snapshot_id, str) or not snapshot_id:
        raise _BadArguments("invalid_arguments", "A current screen snapshot is required.")
    if not isinstance(value, dict):
        raise _BadArguments("invalid_arguments", "Input must be a supported object.")
    kind = value.get("kind")
    valid = False
    if kind == "type_text":
        text = value.get("text")
        valid = (
            set(value) == {"kind", "text"}
            and isinstance(text, str)
            and 1 <= len(text) <= 256
            and not INPUT_FORBIDDEN.search(text)
        )
    elif kind == "press_key":
        valid = set(value) == {"kind", "key"} and value.get("key") in INPUT_KEYS
    elif kind == "scroll":
        pages = value.get("pages")
        valid = (
            set(value) == {"kind", "direction", "pages"}
            and value.get("direction") in ("up", "down")
            and type(pages) is int
            and 1 <= pages <= 3
        )
    elif kind == "control":
        ref = value.get("ref")
        valid = (
            set(value) == {"kind", "ref", "state"}
            and isinstance(ref, str)
            and re.fullmatch(r"e[1-9][0-9]?", ref) is not None
            and value.get("state") in ("checked", "unchecked", "selected", "expanded", "collapsed")
        )
    if not valid:
        raise _BadArguments("invalid_arguments", "Invalid or unsupported desktop input.")
    return {"based_on_frame_id": frame_id, "snapshot_id": snapshot_id, "input": value}


DESKTOP_KEYS = (
    "tab",
    "shift+tab",
    "left",
    "right",
    "up",
    "down",
    "home",
    "end",
    "escape",
    "ctrl+a",
    "ctrl+z",
    "ctrl+y",
    "ctrl+s",
)


def _desktop_action(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    a, snapshot = args.get("action"), args.get("snapshot_id")
    if (
        set(args) not in ({"action", "snapshot_id"}, {"action", "snapshot_id", "frame_id"})
        or not frame_id
        or not isinstance(a, dict)
        or not isinstance(snapshot, str)
        or len(snapshot) > 128
    ):
        raise _BadArguments("invalid_arguments", "A fresh desktop frame and action are required.")
    kind = a.get("kind")
    observed_frame = args.get("frame_id", "")
    if kind == "observe":
        if observed_frame != "":
            raise _BadArguments("invalid_arguments", "Observe uses the current frame.")
    elif not isinstance(observed_frame, str) or not 1 <= len(observed_frame) <= 128:
        raise _BadArguments("invalid_arguments", "Supply the exact observed frame ID.")
    else:
        frame_id = observed_frame

    def integer(key, lo, hi):
        v = a.get(key)
        return type(v) is int and lo <= v <= hi

    point = integer("x", 0, 999) and integer("y", 0, 999)
    fields = set(a)
    valid = False
    if kind == "observe":
        valid = fields == {"kind"} and not snapshot
    elif not snapshot:
        valid = False
    elif kind in ("click", "right_click", "double_click", "move"):
        valid = fields == {"kind", "x", "y"} and point
    elif kind == "drag":
        valid = (
            fields == {"kind", "x", "y", "to_x", "to_y"}
            and point
            and integer("to_x", 0, 999)
            and integer("to_y", 0, 999)
        )
    elif kind == "scroll":
        valid = (
            fields == {"kind", "x", "y", "direction", "steps"}
            and point
            and a.get("direction") in ("up", "down")
            and integer("steps", 1, 5)
        )
    elif kind == "type":
        text = a.get("text")
        valid = (
            fields == {"kind", "text"}
            and isinstance(text, str)
            and 1 <= len(text) <= 128
            and not INPUT_FORBIDDEN.search(text)
        )
    elif kind == "key":
        valid = fields == {"kind", "key"} and a.get("key") in DESKTOP_KEYS
    elif kind == "window":
        operation = a.get("operation")
        valid = (
            fields == {"kind", "operation", "width", "height"}
            and operation == "resize"
            and integer("width", 200, 2048)
            and integer("height", 200, 2048)
        ) or (
            fields == {"kind", "operation"}
            and operation in ("maximize", "minimize", "restore", "switch")
        )
    elif kind == "range":
        value = a.get("value")
        valid = (
            fields == {"kind", "x", "y", "value"}
            and point
            and type(value) in (int, float)
            and -1000000 <= value <= 1000000
            and math.isfinite(value)
        )
    if not valid:
        raise _BadArguments("invalid_arguments", "Invalid or unsupported desktop action.")
    return {"based_on_frame_id": frame_id, "snapshot_id": snapshot, "action": a}


def _browser_navigate(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    url = args.get("url")
    if set(args) != {"url"} or not isinstance(url, str) or not 1 <= len(url) <= 2048:
        raise _BadArguments("invalid_arguments", "Provide one HTTP(S) URL.")
    if any(c.isspace() or ord(c) < 32 or c == "\\" for c in url):
        raise _BadArguments("invalid_arguments", "Invalid browser URL.")
    try:
        parsed = urlsplit(url)
        if (
            parsed.scheme not in ("http", "https")
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise ValueError
        _ = parsed.port
    except ValueError:
        raise _BadArguments(
            "invalid_arguments", "Provide an HTTP(S) URL without credentials."
        ) from None
    if not url.startswith(("https://", "http://")):
        raise _BadArguments("invalid_arguments", "Provide an HTTP(S) URL.")
    return {"url": url}


def _browser_read_page(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    if args:
        raise _BadArguments("invalid_arguments", "Reading the browser takes no arguments.")
    return {}


def _browser_action(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    action = args.get("action")
    snapshot_id = args.get("snapshot_id")
    if (
        set(args) != {"action", "snapshot_id"}
        or not isinstance(action, dict)
        or not isinstance(snapshot_id, str)
        or not snapshot_id
        or len(snapshot_id) > 100
    ):
        raise _BadArguments("invalid_arguments", "Provide one browser action.")
    kind = action.get("kind")
    valid = False
    if kind in ("click", "type"):
        ref = action.get("ref")
        valid = isinstance(ref, str) and bool(re.fullmatch(r"e[1-9][0-9]?", ref))
        if kind == "click":
            valid = valid and set(action) == {"kind", "ref"}
        else:
            text = action.get("text")
            valid = (
                valid
                and set(action) == {"kind", "ref", "text"}
                and isinstance(text, str)
                and 1 <= len(text) <= 512
                and not re.search(r"[\x00-\x1f\x7f]", text)
            )
    elif kind == "scroll":
        valid = set(action) == {"kind", "direction"} and action.get("direction") in ("up", "down")
    elif kind == "new_tab":
        valid = set(action) == {"kind"}
    elif kind in ("switch_tab", "close_tab"):
        tab = action.get("tab")
        valid = set(action) == {"kind", "tab"} and type(tab) is int and 1 <= tab <= 8
    if not valid:
        raise _BadArguments("invalid_arguments", "Invalid browser action.")
    return {"action": action, "snapshot_id": snapshot_id}


def _open_app(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    app = args.get("app")
    if not isinstance(app, str):
        raise _BadArguments("invalid_arguments", "app must be a name such as Notepad")
    app = app.strip()
    if not app:
        raise _BadArguments("invalid_arguments", "app must not be empty")
    if len(app) > MAX_APP:
        raise _BadArguments("invalid_arguments", f"app must be 1 to {MAX_APP} characters")
    return {"app": app}


def _edit_file(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    path = args.get("path")
    content = args.get("content")
    problems: list[str] = []
    if not isinstance(path, str):
        problems.append("path must name a file in the shared folder")
    else:
        path = path.strip()
        if not path:
            problems.append("path must not be empty")
        elif len(path) > MAX_PATH:
            problems.append(f"path must be at most {MAX_PATH} characters")
        elif _DRIVE_PREFIX.match(path) or path.startswith(("\\", "/")):
            problems.append("path must be relative, not a drive, UNC or rooted path")
        elif ".." in re.split(r"[\\/]", path):
            # Same rule as message.v0.schema.json: no ".." path segment.
            problems.append("path must stay inside the shared folder (no '..')")
    if not isinstance(content, str):
        problems.append("content must be text")
    elif len(content) > MAX_CONTENT:
        problems.append(f"content must be at most {MAX_CONTENT} characters")
    if problems:
        raise _BadArguments("invalid_arguments", "; ".join(problems))
    return {"path": path, "content": content}


def _recall_memory(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    query = args.get("query")
    if not isinstance(query, str) or not query.strip() or len(query) > MAX_RECALL_QUERY:
        raise _BadArguments(
            "invalid_arguments", f"query must be 1 to {MAX_RECALL_QUERY} characters of text"
        )
    return {"query": query.strip()}


def _no_constant(name: str) -> None:
    raise ValueError(f"{name} is not JSON")


def _connector_call(args: dict[str, Any], frame_id: str | None) -> dict[str, Any]:
    tool, text = args.get("tool"), args.get("arguments_json")
    if not isinstance(tool, str) or not CONNECTOR_TOOL_NAME.fullmatch(tool):
        raise _BadArguments("invalid_arguments", "tool must be one of the listed connector tools")
    if not isinstance(text, str) or len(text) > MAX_CONNECTOR_ARGUMENTS:
        raise _BadArguments("invalid_arguments", "arguments_json must be a short JSON object")
    try:
        arguments = json.loads(text, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        raise _BadArguments("invalid_arguments", "arguments_json must be valid JSON") from None
    if not isinstance(arguments, dict):
        raise _BadArguments("invalid_arguments", "arguments_json must be a JSON object")
    return {"tool": tool, "arguments": arguments}


# Tools the model may call, the message each becomes, and how its arguments are
# checked. Every one is only a request: Electron main decides and answers with
# tool_result.
_TOOLS: dict[str, tuple[str, Callable[[dict[str, Any], str | None], dict[str, Any]]]] = {
    "draw_diagram": ("diagram_proposal", _diagram),
    "read_screen": ("read_screen", _read_screen),
    "show_annotation": ("show_annotation", _show_annotation),
    "clear_annotations": ("clear_annotations", _clear_annotations),
    "click_element": ("click_element", _click_element),
    "desktop_input": ("desktop_input", _desktop_input),
    "browser_navigate": ("browser_navigate", _browser_navigate),
    "browser_read_page": ("browser_read_page", _browser_read_page),
    "browser_action": ("browser_action", _browser_action),
    "desktop_action": ("desktop_action", _desktop_action),
    "open_app": ("open_app", _open_app),
    "edit_file": ("edit_file", _edit_file),
    "draw_on_screen": ("draw_on_screen", _draw_on_screen),
    "recall_memory": ("recall_memory", _recall_memory),
    "connector_call": ("connector_call", _connector_call),
}
