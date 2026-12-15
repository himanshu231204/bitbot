"""Rules for diagram proposals that JSON Schema cannot express."""

from __future__ import annotations

from typing import Any


def diagram_problems(diagram: Any) -> list[str]:
    """Return human-readable problems with a diagram; an empty list means valid.

    Checks the shape the diagram schema requires plus the rules it cannot
    express: node IDs are unique and every edge joins two existing nodes.
    """
    if not isinstance(diagram, dict):
        return ["diagram must be an object"]
    nodes = diagram.get("nodes")
    edges = diagram.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        return ["diagram needs a nodes list and an edges list"]
    if set(diagram) - {"nodes", "edges"}:
        return [f"unexpected diagram fields: {sorted(set(diagram) - {'nodes', 'edges'})}"]

    problems: list[str] = []
    ids: set[str] = set()
    for i, node in enumerate(nodes):
        if not isinstance(node, dict) or set(node) != {"id", "label"}:
            problems.append(f"node {i} must have exactly an id and a label")
            continue
        node_id, label = node["id"], node["label"]
        if not isinstance(node_id, str) or not node_id:
            problems.append(f"node {i} has an empty or non-string id")
            continue
        if not isinstance(label, str):
            problems.append(f"node {node_id!r} has a non-string label")
        if node_id in ids:
            problems.append(f"node id {node_id!r} is used more than once")
        ids.add(node_id)

    for i, edge in enumerate(edges):
        if not isinstance(edge, dict) or not {"from", "to"} <= set(edge) <= {"from", "to", "label"}:
            problems.append(f"edge {i} must have from, to and an optional label")
            continue
        if "label" in edge and not isinstance(edge["label"], str):
            problems.append(f"edge {i} has a non-string label")
        for end in ("from", "to"):
            if edge[end] not in ids:
                problems.append(f"edge {i} {end} {edge[end]!r} is not a node id")
    return problems
