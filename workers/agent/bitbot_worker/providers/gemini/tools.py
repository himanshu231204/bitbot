"""Tool argument models for Gemini Live and their conversion to BitBot's contract.

ADK builds each tool's schema from these models. The converters turn the flat
arguments the model sends into the shapes and diagrams of message.v0.schema.json.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DiagramNode(BaseModel):
    id: str = Field(description="Unique short id, for example 'mic'")
    label: str = Field(description="Text shown on the node")


class DiagramEdge(BaseModel):
    source: str = Field(description="id of the node the arrow starts at")
    target: str = Field(description="id of the node the arrow points to")
    label: str = Field(default="", description="Optional text on the arrow")


class DesktopInput(BaseModel):
    """One bounded input operation; only fields for the selected kind are allowed."""

    model_config = ConfigDict(extra="forbid", strict=True)

    kind: Literal["type_text", "press_key", "scroll", "control"]
    ref: str | None = None
    state: Literal["checked", "unchecked", "selected", "expanded", "collapsed"] | None = None
    text: str | None = None
    key: Literal["Tab", "Shift+Tab", "Left", "Right", "Up", "Down", "Home", "End"] | None = None
    direction: Literal["up", "down"] | None = None
    pages: int | None = None


class DesktopAction(BaseModel):
    """One frame-bound desktop operation; only fields required for its kind."""

    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal[
        "observe",
        "click",
        "right_click",
        "double_click",
        "move",
        "drag",
        "scroll",
        "type",
        "key",
        "window",
        "range",
    ]
    x: int | None = None
    y: int | None = None
    to_x: int | None = None
    to_y: int | None = None
    direction: Literal["up", "down"] | None = None
    steps: int | None = None
    text: str | None = None
    key: (
        Literal[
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
        ]
        | None
    ) = None
    operation: Literal["maximize", "minimize", "restore", "switch", "resize"] | None = None
    width: int | None = None
    height: int | None = None
    value: float | None = None


class BrowserAction(BaseModel):
    """One bounded browser action; choose fields for its kind."""

    model_config = ConfigDict(extra="forbid", strict=True)
    kind: Literal["click", "type", "scroll", "new_tab", "switch_tab", "close_tab"]
    ref: str | None = None
    text: str | None = None
    direction: Literal["up", "down"] | None = None
    tab: int | None = None


class DrawShape(BaseModel):
    kind: Literal["arrow", "box", "ellipse", "highlight", "stroke", "text"] = Field(
        description="arrow, box, ellipse (circle), highlight (filled marker), stroke (freehand line) or text"
    )
    x: float = Field(
        default=0,
        description="0-1000. box, ellipse, highlight: left edge. arrow: start. text: position. Not used by stroke.",
    )
    y: float = Field(
        default=0,
        description="0-1000. box, ellipse, highlight: top edge. arrow: start. text: position. Not used by stroke.",
    )
    x2: float = Field(default=0, description="0-1000. arrow only: where the arrow head points")
    y2: float = Field(default=0, description="0-1000. arrow only: where the arrow head points")
    width: float = Field(default=0, description="1-1000. box, ellipse, highlight only")
    height: float = Field(default=0, description="1-1000. box, ellipse, highlight only")
    points: list[list[float]] = Field(
        default_factory=list, description="stroke only: 2 to 64 [x, y] points, each 0-1000"
    )
    text: str = Field(default="", description="text only: up to 60 characters")
    label: str = Field(default="", description="Optional short caption, up to 60 characters")
    color: Literal["mint", "red", "yellow", "blue", "white"] = "mint"


def draw_shapes_from_args(shapes: list[Any]) -> list[dict[str, Any]]:
    """Convert the flat tool arguments to the draw_on_screen contract shapes."""
    out: list[dict[str, Any]] = []
    for raw in shapes or []:
        s = _as_dict(raw)
        kind = s.get("kind")
        shape: dict[str, Any] = {"kind": kind}
        if kind == "arrow":
            shape["from"] = [s.get("x"), s.get("y")]
            shape["to"] = [s.get("x2"), s.get("y2")]
        elif kind in ("box", "ellipse", "highlight"):
            shape["at"] = [s.get("x"), s.get("y")]
            shape["size"] = [s.get("width"), s.get("height")]
        elif kind == "stroke":
            shape["points"] = s.get("points") or []
        elif kind == "text":
            shape["at"] = [s.get("x"), s.get("y")]
            shape["text"] = s.get("text")
        if s.get("color"):
            shape["color"] = s["color"]
        if kind != "stroke" and kind != "text" and s.get("label"):
            shape["label"] = s["label"]
        out.append(shape)
    return out


def _as_dict(item: Any) -> dict[str, Any]:
    if isinstance(item, BaseModel):
        return item.model_dump()
    return dict(item) if isinstance(item, dict) else {}


def diagram_from_args(nodes: list[Any], edges: list[Any]) -> dict[str, Any]:
    """Convert tool arguments to BitBot's diagram format (edges use from/to)."""
    out_nodes = []
    for raw in nodes or []:
        node = _as_dict(raw)
        out_nodes.append({"id": node.get("id"), "label": node.get("label")})
    out_edges = []
    for raw in edges or []:
        edge = _as_dict(raw)
        converted = {"from": edge.get("source"), "to": edge.get("target")}
        if edge.get("label"):
            converted["label"] = edge["label"]
        out_edges.append(converted)
    return {"nodes": out_nodes, "edges": out_edges}
