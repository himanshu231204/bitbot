/**
 * Manages the transparent, click-through overlay windows that BitBot draws
 * on, one per monitor that has something to show. It never imports Electron:
 * a factory creates the real windows, so tests drive it with fakes.
 *
 * Rules, in the order the code applies them (AGENTS.md: main owns this, the
 * worker's drawing is only a proposal):
 *   - A window is protected from screen capture and made click-through before
 *     it is placed or shown. If protection fails, nothing is shown and the
 *     call fails: BitBot never claims it drew.
 *   - Windows are shown without taking focus.
 *   - Any monitor change, Stop, session end or a clear call removes every
 *     shape. A time limit removes forgotten drawings.
 */

import {
  MAX_PAINT_SHAPES,
  type OverlayDisplay,
  type PaintShape,
  type Rect,
  visibleOn,
} from "./drawing";

/** What one overlay window is told to paint. Coordinates are physical virtual-desktop pixels. */
export interface PaintPayload {
  /** This window's monitor in physical pixels: the renderer scales to its own size. */
  origin: Rect;
  shapes: PaintShape[];
}

export interface OverlayWindow {
  /** Exclude the window from screen capture. Throws if that cannot be guaranteed. */
  protect(): void;
  /** Ignore the mouse and never take focus. */
  clickThrough(): void;
  place(display: OverlayDisplay): void;
  paint(payload: PaintPayload): void;
  /** Show without focusing. */
  show(): void;
  hide(): void;
  close(): void;
}

export interface DesktopOverlayOptions {
  displays(): OverlayDisplay[];
  createWindow(display: OverlayDisplay): OverlayWindow;
  /** Shapes disappear this long after the last paint. */
  ttlMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  /** Called when the overlay shows or hides, so a clear hotkey can follow it. */
  visible?(on: boolean): void;
  log?(line: string): void;
}

export type OverlayResult = { ok: true; detail: string } | { ok: false; detail: string };

export const DEFAULT_TTL_MS = 90_000;

const sameDisplay = (a: OverlayDisplay, b: OverlayDisplay) =>
  JSON.stringify(a) === JSON.stringify(b);

export class DesktopOverlay {
  private windows = new Map<string, { window: OverlayWindow; display: OverlayDisplay }>();
  private shapes: PaintShape[] = [];
  private timer: unknown = undefined;
  private shown = false;

  constructor(private readonly options: DesktopOverlayOptions) {}

  /** Paint shapes. mode "replace" drops the earlier ones first; "add" keeps them. */
  show(incoming: readonly PaintShape[], mode: "replace" | "add"): OverlayResult {
    const displays = this.options.displays();
    const rects = displays.map((d) => d.physical);
    const visible = incoming.filter((s) => visibleOn(s, rects));
    if (!visible.length) {
      return { ok: false, detail: "none of those shapes fall on a screen" };
    }
    const next = (mode === "add" ? [...this.shapes, ...visible] : [...visible]).slice(
      -MAX_PAINT_SHAPES,
    );
    try {
      this.render(next, displays);
    } catch (error) {
      this.options.log?.(`overlay: ${error instanceof Error ? error.message : "failed"}`);
      this.clear();
      return { ok: false, detail: "BitBot could not draw on the screen safely" };
    }
    this.shapes = next;
    this.arm();
    const dropped = incoming.length - visible.length;
    return {
      ok: true,
      detail: dropped
        ? `drew ${visible.length} shapes; ${dropped} fell outside every screen`
        : `drew ${visible.length} shapes`,
    };
  }

  /** Remove everything and close every window. Safe to call at any time. */
  clear(): void {
    this.cancelTimer();
    this.shapes = [];
    for (const { window } of this.windows.values()) {
      try {
        window.hide();
        window.close();
      } catch {
        // A window that is already gone needs no cleanup.
      }
    }
    this.windows.clear();
    this.setShown(false);
  }

  /** Monitors were added, removed or changed: old coordinates are meaningless. */
  displaysChanged(): void {
    if (this.shapes.length || this.windows.size) this.clear();
  }

  dispose(): void {
    this.clear();
  }

  get active(): boolean {
    return this.shapes.length > 0;
  }

  private render(shapes: PaintShape[], displays: OverlayDisplay[]): void {
    const wanted = new Set<string>();
    for (const display of displays) {
      const mine = shapes.filter((s) => visibleOn(s, [display.physical]));
      if (!mine.length) continue;
      wanted.add(display.id);
      let entry = this.windows.get(display.id);
      if (entry && !sameDisplay(entry.display, display)) {
        entry.window.close();
        this.windows.delete(display.id);
        entry = undefined;
      }
      if (!entry) {
        const window = this.options.createWindow(display);
        try {
          // Order matters: nothing is visible until it is capture-protected and click-through.
          window.protect();
          window.clickThrough();
          window.place(display);
        } catch (error) {
          window.close();
          throw error;
        }
        entry = { window, display };
        this.windows.set(display.id, entry);
      }
      entry.window.paint({ origin: display.physical, shapes: mine });
      entry.window.show();
    }
    for (const [id, { window }] of this.windows) {
      if (wanted.has(id)) continue;
      window.hide();
      window.close();
      this.windows.delete(id);
    }
    this.setShown(wanted.size > 0);
  }

  private arm(): void {
    this.cancelTimer();
    const set = this.options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => this.clear(), this.options.ttlMs ?? DEFAULT_TTL_MS);
  }

  private cancelTimer(): void {
    if (this.timer === undefined) return;
    (this.options.clearTimeout ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.timer);
    this.timer = undefined;
  }

  private setShown(on: boolean): void {
    if (this.shown === on) return;
    this.shown = on;
    this.options.visible?.(on);
  }
}
