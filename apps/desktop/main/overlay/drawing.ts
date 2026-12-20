/**
 * Free-form drawing on the desktop (the draw_on_screen tool) and diagrams
 * drawn on it, kept free of Electron so tests can run them directly.
 *
 * The model only proposes shapes, with coordinates 0 to 1000 across the whole
 * captured frame. Main checks the frame is recent and the monitors have not
 * changed since, maps the shapes to physical pixels of the Windows virtual
 * desktop (origins may be negative), and hands the overlay shapes in those
 * pixels. Each overlay window turns them into its own display's local units.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One monitor as the overlay needs it: DIP bounds place the window, physical bounds map shapes. */
export interface OverlayDisplay {
  id: string;
  dip: Rect;
  physical: Rect;
  scale: number;
}

/** A display as the capture reports it in a frame. */
export interface FrameDisplay {
  display_id: string;
  bounds: Rect;
  scale_factor: number;
}

export type DrawColor = "mint" | "red" | "yellow" | "blue" | "white";
type Point = [number, number];

/** A shape as the contract sends it (message.v0.schema.json, draw_shape). */
export type ContractShape =
  | { kind: "arrow"; from: Point; to: Point; color?: DrawColor; label?: string }
  | {
      kind: "box" | "ellipse" | "highlight";
      at: Point;
      size: Point;
      color?: DrawColor;
      label?: string;
    }
  | { kind: "stroke"; points: Point[]; color?: DrawColor }
  | { kind: "text"; at: Point; text: string; color?: DrawColor };

/** A shape in physical pixels of the virtual desktop, ready for the overlay to paint. */
export type PaintShape =
  | {
      kind: "box" | "ellipse" | "highlight";
      color: DrawColor;
      x: number;
      y: number;
      w: number;
      h: number;
      label?: string;
      /** Draw the label centred inside the shape instead of above it. */
      inside?: boolean;
    }
  | {
      kind: "arrow";
      color: DrawColor;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      label?: string;
    }
  | { kind: "stroke"; color: DrawColor; points: Point[] }
  | { kind: "text"; color: DrawColor; x: number; y: number; text: string };

/** The most shapes on screen at once, across add calls. */
export const MAX_PAINT_SHAPES = 48;
/** A frame older than this no longer shows what the user sees. */
export const MAX_FRAME_AGE_MS = 15_000;
const FRAME_RING = 8;

/** The boxes that make up one monitor layout, as a comparable string. */
export function topologyKey(displays: readonly FrameDisplay[]): string {
  return JSON.stringify(
    displays
      .map((d) => [
        d.display_id,
        d.bounds.x,
        d.bounds.y,
        d.bounds.width,
        d.bounds.height,
        d.scale_factor,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

export function virtualBounds(displays: readonly FrameDisplay[]): Rect | null {
  if (!displays.length) return null;
  const left = Math.min(...displays.map((d) => d.bounds.x));
  const top = Math.min(...displays.map((d) => d.bounds.y));
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Remembers recent frames so a proposal can be checked against the frame it was drawn from. */
export class FrameLedger {
  private frames: { id: string; displays: FrameDisplay[]; at: number }[] = [];

  record(frameId: string, displays: readonly FrameDisplay[], now: number): void {
    this.frames.push({ id: frameId, displays: structuredClone([...displays]), at: now });
    if (this.frames.length > FRAME_RING) this.frames.shift();
  }

  recordedAt(frameId: string): number | undefined {
    return this.frames.find((f) => f.id === frameId)?.at;
  }

  clear(): void {
    this.frames = [];
  }

  /** The frame's displays if it is known, recent and the monitors are unchanged; otherwise why not. */
  lookup(
    frameId: string,
    current: readonly FrameDisplay[],
    now: number,
  ): { ok: true; displays: FrameDisplay[] } | { ok: false; detail: string } {
    const frame = this.frames.find((f) => f.id === frameId);
    if (!frame)
      return { ok: false, detail: "that screen frame is not known; look at the screen again" };
    if (now - frame.at > MAX_FRAME_AGE_MS)
      return { ok: false, detail: "that screen frame is too old; look at the screen again" };
    if (topologyKey(frame.displays) !== topologyKey(current))
      return {
        ok: false,
        detail: "the monitors changed since that frame; look at the screen again",
      };
    return { ok: true, displays: frame.displays };
  }
}

/** Map contract shapes (0 to 1000 across the frame) to physical pixels of the virtual desktop. */
export function mapShapes(
  shapes: readonly ContractShape[],
  displays: readonly FrameDisplay[],
): PaintShape[] {
  const v = virtualBounds(displays);
  if (!v) return [];
  const px = (n: number) => v.x + (n / 1000) * v.width;
  const py = (n: number) => v.y + (n / 1000) * v.height;
  const color = (c?: DrawColor): DrawColor => c ?? "mint";
  return shapes.map((s): PaintShape => {
    switch (s.kind) {
      case "arrow":
        return {
          kind: "arrow",
          color: color(s.color),
          x1: px(s.from[0]),
          y1: py(s.from[1]),
          x2: px(s.to[0]),
          y2: py(s.to[1]),
          ...(s.label ? { label: s.label } : {}),
        };
      case "stroke":
        return {
          kind: "stroke",
          color: color(s.color),
          points: s.points.map(([x, y]): Point => [px(x), py(y)]),
        };
      case "text":
        return {
          kind: "text",
          color: color(s.color),
          x: px(s.at[0]),
          y: py(s.at[1]),
          text: s.text,
        };
      default:
        return {
          kind: s.kind,
          color: color(s.color),
          x: px(s.at[0]),
          y: py(s.at[1]),
          w: (s.size[0] / 1000) * v.width,
          h: (s.size[1] / 1000) * v.height,
          ...(s.label ? { label: s.label } : {}),
        };
    }
  });
}

/** The smallest rectangle around a shape, in physical pixels. */
export function shapeBounds(s: PaintShape): Rect {
  let xs: number[];
  let ys: number[];
  switch (s.kind) {
    case "arrow":
      xs = [s.x1, s.x2];
      ys = [s.y1, s.y2];
      break;
    case "stroke":
      xs = s.points.map((p) => p[0]);
      ys = s.points.map((p) => p[1]);
      break;
    case "text":
      return { x: s.x, y: s.y, width: 1, height: 1 };
    default:
      return { x: s.x, y: s.y, width: s.w, height: s.h };
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Whether any part of the shape falls on a monitor, not just in a gap between them. */
export function visibleOn(s: PaintShape, displays: readonly Rect[]): boolean {
  const box = shapeBounds(s);
  // Arrows, strokes and text can be thinner than a pixel: pad so a line on an edge counts.
  const padded = { x: box.x - 1, y: box.y - 1, width: box.width + 2, height: box.height + 2 };
  return displays.some((d) => intersects(padded, d));
}

// --- diagrams on the desktop ----------------------------------------------

export interface DiagramInput {
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string; label?: string }[];
}

const NODE_W = 200;
const NODE_H = 56;
const GAP_X = 80;
const GAP_Y = 70;
const MAX_COLUMNS = 4;
const MAX_NODES = 16;

/**
 * Lay a diagram out on one monitor as boxes and arrows, centred, in physical
 * pixels. Sizes are in DIP times the display's scale factor, so a 150% display
 * draws the same visual size as a 100% one.
 */
export function diagramToShapes(diagram: DiagramInput, on: OverlayDisplay): PaintShape[] {
  const nodes = diagram.nodes.slice(0, MAX_NODES);
  if (!nodes.length) return [];
  const k = on.scale;
  const w = NODE_W * k;
  const h = NODE_H * k;
  const gapX = GAP_X * k;
  const gapY = GAP_Y * k;
  const fit = Math.floor((on.physical.width * 0.8 + gapX) / (w + gapX));
  const columns = Math.max(1, Math.min(MAX_COLUMNS, nodes.length, fit));
  const rows = Math.ceil(nodes.length / columns);
  const totalW = columns * w + (columns - 1) * gapX;
  const totalH = rows * h + (rows - 1) * gapY;
  const left = on.physical.x + (on.physical.width - totalW) / 2;
  const top = on.physical.y + (on.physical.height - totalH) * 0.4;

  const boxes = new Map<string, Rect>();
  const shapes: PaintShape[] = [];
  nodes.forEach((node, i) => {
    const rect = {
      x: left + (i % columns) * (w + gapX),
      y: top + Math.floor(i / columns) * (h + gapY),
      width: w,
      height: h,
    };
    boxes.set(node.id, rect);
    shapes.push({
      kind: "box",
      color: "mint",
      x: rect.x,
      y: rect.y,
      w,
      h,
      label: node.label.slice(0, 60),
      inside: true,
    });
  });

  for (const edge of diagram.edges) {
    const a = boxes.get(edge.from);
    const b = boxes.get(edge.to);
    if (!a || !b) continue;
    const gap = 6 * k;
    const [x1, y1] = edgePoint(a, b, gap);
    const [x2, y2] = edgePoint(b, a, gap);
    shapes.push({
      kind: "arrow",
      color: "white",
      x1,
      y1,
      x2,
      y2,
      ...(edge.label ? { label: edge.label.slice(0, 60) } : {}),
    });
  }
  return shapes;
}

/** Where the line from a's centre toward b leaves a's rectangle, plus a small gap. */
function edgePoint(a: Rect, b: Rect, gap: number): Point {
  const cx = a.x + a.width / 2;
  const cy = a.y + a.height / 2;
  const dx = b.x + b.width / 2 - cx;
  const dy = b.y + b.height / 2 - cy;
  if (dx === 0 && dy === 0) return [cx, cy];
  const t = Math.min(
    dx === 0 ? Infinity : a.width / 2 / Math.abs(dx),
    dy === 0 ? Infinity : a.height / 2 / Math.abs(dy),
  );
  const len = Math.hypot(dx, dy);
  return [cx + dx * t + (dx / len) * gap, cy + dy * t + (dy / len) * gap];
}
