/** Screen rectangles are half-open. Placements are display-local DIP, not global pixels. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface PointerDisplay {
  id: string;
  physical: Rect;
  dip: Rect;
  scaleFactor: number;
}
export interface PointerPlacement {
  displayId: string;
  tip: Point;
  ring: Rect;
}

/** How fast the cursor travels between targets. */
export type CursorSpeed = "deliberate" | "balanced" | "fast";
export const CURSOR_SPEEDS: readonly CursorSpeed[] = ["deliberate", "balanced", "fast"];

/** The overlay receives paint commands only, never desktop input commands. */
export type PaintCommand =
  | {
      kind: "show";
      generation: number;
      commandId: string;
      placement: PointerPlacement;
      label: string;
      /** Missing means "balanced"; main always sends it. */
      speed?: CursorSpeed;
    }
  | { kind: "clear"; generation: number; commandId: string };
export type PointerResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "unavailable"
        | "invalid_target"
        | "stale_frame"
        | "stale_target"
        | "not_authorized"
        | "superseded"
        | "timeout";
    };
