import { test, expect } from "vitest";
import {
  COLUMN_GAP,
  MAX_LABEL_LENGTH,
  NODE_WIDTH,
  NUDGE,
  NUDGE_FAST,
  fromCanvas,
  moveNode,
  nudgeFor,
  renameNode,
  toCanvas,
  type Diagram,
} from "@/canvas/diagram";
import script from "../../../../tests/fixtures/live/diagram-flow.json";

// The M1 diagram the fake session draws (tests/fixtures/live/diagram-flow.json).
const flow = (
  script.turns[0]!.events.find((e) => e.kind === "tool_call") as unknown as {
    args: { diagram: Diagram };
  }
).args.diagram;

test("lays nodes out left to right in input order", () => {
  const { nodes } = toCanvas(flow);
  expect(nodes.map((n) => n.id)).toEqual(["mic", "live", "model"]);
  expect(nodes.map((n) => n.position)).toEqual([
    { x: 0, y: 0 },
    { x: NODE_WIDTH + COLUMN_GAP, y: 0 },
    { x: 2 * (NODE_WIDTH + COLUMN_GAP), y: 0 },
  ]);
  expect(nodes[0]?.data.label).toBe("Mic");
});

test("edges name their nodes by ID and keep their labels", () => {
  const { edges } = toCanvas(flow);
  expect(edges.map((e) => [e.source, e.target, e.label])).toEqual([
    ["mic", "live", "audio"],
    ["live", "model", undefined],
  ]);
  expect(new Set(edges.map((e) => e.id)).size).toBe(edges.length);
});

test("two arrows between the same boxes get different IDs", () => {
  const { edges } = toCanvas({
    nodes: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "a", to: "b", label: "again" },
    ],
  });
  expect(edges[0]?.id).not.toBe(edges[1]?.id);
});

test("moving a node changes only that node; edges still point at the same IDs", () => {
  const { nodes, edges } = toCanvas(flow);
  const moved = moveNode(nodes, "live", 40, -24);
  expect(moved.find((n) => n.id === "live")?.position).toEqual({
    x: NODE_WIDTH + COLUMN_GAP + 40,
    y: -24,
  });
  expect(moved.find((n) => n.id === "mic")).toBe(nodes[0]);
  // The diagram read back from the canvas is the same graph, wherever the node went.
  expect(fromCanvas(moved, edges)).toEqual(flow);
});

test("renaming keeps the ID, so edges stay attached", () => {
  const { nodes, edges } = toCanvas(flow);
  const renamed = renameNode(nodes, "live", "  Gemini Live API  ");
  expect(renamed.find((n) => n.id === "live")?.data.label).toBe("Gemini Live API");
  const back = fromCanvas(renamed, edges);
  expect(back.edges).toEqual(flow.edges);
});

test("an empty name leaves the box as it was; a long one is cut", () => {
  const { nodes } = toCanvas(flow);
  expect(renameNode(nodes, "mic", "   ")).toBe(nodes);
  const long = renameNode(nodes, "mic", "x".repeat(MAX_LABEL_LENGTH + 50));
  expect(long[0]?.data.label).toHaveLength(MAX_LABEL_LENGTH);
});

test("an unedited name is kept whole, even past the length limit", () => {
  const long = "y".repeat(MAX_LABEL_LENGTH + 10);
  const { nodes } = toCanvas({ nodes: [{ id: "a", label: long }], edges: [] });
  expect(renameNode(nodes, "a", long)).toBe(nodes);
});

test("Hindi and Hinglish labels pass through unchanged", () => {
  const hindi: Diagram = {
    nodes: [
      { id: "mic", label: "माइक" },
      { id: "model", label: "Model tak 🙂" },
    ],
    edges: [{ from: "mic", to: "model", label: "आवाज़" }],
  };
  expect(fromCanvas(toCanvas(hindi).nodes, toCanvas(hindi).edges)).toEqual(hindi);
});

test("arrow keys move by 8 px, 32 px with Shift; other keys do not move", () => {
  expect(nudgeFor("ArrowRight", false)).toEqual({ x: NUDGE, y: 0 });
  expect(nudgeFor("ArrowUp", true)).toEqual({ x: 0, y: -NUDGE_FAST });
  expect(nudgeFor("Enter", false)).toBeNull();
});
