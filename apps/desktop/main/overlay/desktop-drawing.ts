/**
 * Decides what may be drawn on the desktop and hands it to the overlay.
 *
 * The model's shapes are only a proposal. This checks the frame they were
 * drawn on (known, recent, same monitors), maps them to physical pixels, and
 * lets DesktopOverlay show them or refuse. No Electron here, so it is tested
 * directly.
 */
import type { DesktopOverlay, OverlayResult } from "./desktop-overlay";
import {
  type ContractShape,
  diagramToShapes,
  type DiagramInput,
  type FrameDisplay,
  FrameLedger,
  mapShapes,
  type OverlayDisplay,
} from "./drawing";

export interface DesktopDrawingOptions {
  overlay: DesktopOverlay;
  /** The monitors as the capture reports them right now. */
  frameDisplays(): FrameDisplay[];
  overlayDisplays(): OverlayDisplay[];
  now(): number;
  /** False when the user turned drawing on the desktop off. */
  enabled: boolean;
}

export class DesktopDrawing {
  private readonly ledger = new FrameLedger();

  constructor(private readonly options: DesktopDrawingOptions) {}

  get enabled(): boolean {
    return this.options.enabled;
  }

  recordFrame(frameId: string, displays: readonly FrameDisplay[]): void {
    this.ledger.record(frameId, displays, this.options.now());
  }

  draw(request: {
    basedOnFrameId: string;
    mode: "replace" | "add";
    shapes: unknown[];
  }): OverlayResult {
    if (!this.options.enabled)
      return { ok: false, detail: "drawing on the desktop is turned off by the user" };
    const frame = this.ledger.lookup(
      request.basedOnFrameId,
      this.options.frameDisplays(),
      this.options.now(),
    );
    if (!frame.ok) return frame;
    return this.options.overlay.show(
      mapShapes(request.shapes as ContractShape[], frame.displays),
      request.mode,
    );
  }

  /**
   * Draw a diagram on one monitor, the one the BitBot bar is on when known.
   * False means it was not drawn, so the caller shows the bar's canvas instead.
   */
  showDiagram(diagram: DiagramInput, preferredDisplayId?: string): boolean {
    if (!this.options.enabled) return false;
    const displays = this.options.overlayDisplays();
    const target = displays.find((d) => d.id === preferredDisplayId) ?? displays[0];
    if (!target) return false;
    return this.options.overlay.show(diagramToShapes(diagram, target), "replace").ok;
  }

  clear(): void {
    this.options.overlay.clear();
  }

  displaysChanged(): void {
    this.ledger.clear();
    this.options.overlay.displaysChanged();
  }
}
