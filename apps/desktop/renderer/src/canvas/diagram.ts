/**
 * The canvas's model of a diagram (#15), kept free of React Flow so it can be
 * tested on its own.
 *
 * The v0 diagram has no positions (only node `id` and `label`), so the canvas
 * lays nodes out itself, left to right in input order. Edges name their nodes
 * by ID, never by position, which is what keeps them attached while a node is
 * dragged. Moves and renames stay in the renderer; nothing goes back to the
 * model yet.
 */

import type { DiagramEvent } from "../../../shared/ipc";

export type Diagram = DiagramEvent["diagram"];

/** Width and height of a node box, and the gap between columns, in px. */
export const NODE_WIDTH = 160;
export const NODE_HEIGHT = 48;
export const COLUMN_GAP = 80;

/** How far the arrow keys move a focused node (docs/m1/ui-spec.md). */
export const NUDGE = 8;
export const NUDGE_FAST = 32;

/** Longest label the user can type, in characters. */
export const MAX_LABEL_LENGTH = 200;

export interface Point {
  x: number;
  y: number;
}

export interface CanvasNode {
  id: string;
  position: Point;
  data: { label: string };
}

export interface CanvasEdge {
  id: string;
  /** Node IDs, as in the diagram: never positions. */
  source: string;
  target: string;
  label?: string;
}

/** Lay the diagram out left to right in input order. */
export function toCanvas(diagram: Diagram): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const nodes = diagram.nodes.map((node, i) => ({
    id: node.id,
    position: { x: i * (NODE_WIDTH + COLUMN_GAP), y: 0 },
    data: { label: node.label },
  }));
  const edges = diagram.edges.map((edge, i) => ({
    // Index first, so two arrows between the same nodes still get distinct IDs.
    id: `e${i}-${edge.from}-${edge.to}`,
    source: edge.from,
    target: edge.to,
    ...(edge.label !== undefined ? { label: edge.label } : {}),
  }));
  return { nodes, edges };
}

/**
 * Back to the v0 diagram shape: what the user now sees, in node order. The
 * tests use it to check moves and renames keep the graph; sending edits to the
 * model (diagramEdited) will use it too.
 */
export function fromCanvas(nodes: CanvasNode[], edges: CanvasEdge[]): Diagram {
  return {
    nodes: nodes.map((n) => ({ id: n.id, label: n.data.label })),
    edges: edges.map((e) => ({
      from: e.source,
      to: e.target,
      ...(e.label !== undefined ? { label: e.label } : {}),
    })),
  };
}

/** Move one node by (dx, dy). Other nodes and every edge are unchanged. */
export function moveNode<T extends CanvasNode>(
  nodes: T[],
  id: string,
  dx: number,
  dy: number,
): T[] {
  return nodes.map((n) =>
    n.id === id ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n,
  );
}

/**
 * Rename one node. Returns the nodes unchanged when the new label is empty
 * after trimming, so a node never loses its name by accident.
 */
export function renameNode<T extends CanvasNode>(nodes: T[], id: string, label: string): T[] {
  // An unedited name is kept as it is, even past the length limit.
  if (nodes.find((n) => n.id === id)?.data.label === label) return nodes;
  const next = label.trim().slice(0, MAX_LABEL_LENGTH);
  if (!next) return nodes;
  return nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, label: next } } : n));
}

/** The arrow-key move for a key, or null when the key does not move nodes. */
export function nudgeFor(key: string, shift: boolean): Point | null {
  const step = shift ? NUDGE_FAST : NUDGE;
  switch (key) {
    case "ArrowLeft":
      return { x: -step, y: 0 };
    case "ArrowRight":
      return { x: step, y: 0 };
    case "ArrowUp":
      return { x: 0, y: -step };
    case "ArrowDown":
      return { x: 0, y: step };
    default:
      return null;
  }
}
