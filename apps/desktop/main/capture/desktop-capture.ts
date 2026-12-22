/** Compose one in-memory JPEG of the Windows desktop and pace it for Gemini Live. */
import { createHash, randomUUID } from "node:crypto";
import type { DesktopCapturerSource, Rectangle } from "electron";

export const FRAME_SIZE = 1280;
const FRAME_INTERVAL_MS = 1000;
const BYTES_PER_PIXEL = 4;
const BLACK = Buffer.from([0, 0, 0, 255]);

interface FrameDisplay {
  display_id: string;
  /** Physical pixels in the Windows virtual desktop. Origins may be negative. */
  bounds: Rectangle;
  scale_factor: number;
}

export interface FrameMetadata {
  frame_id: string;
  captured_at_ms: number;
  displays: FrameDisplay[];
}

export interface Snapshot {
  displays: FrameDisplay[];
  jpeg: Buffer;
}

interface DesktopSource {
  displays(): FrameDisplay[];
  sources(): Promise<Pick<DesktopCapturerSource, "display_id" | "thumbnail">[]>;
  encode(bitmap: Buffer, width: number, height: number): Buffer;
}

/** Take a snapshot, or skip it if the monitor layout changed during acquisition. */
export async function captureDesktop(desktop: DesktopSource): Promise<Snapshot | null> {
  const readDisplays = () =>
    desktop.displays().toSorted((a, b) => a.display_id.localeCompare(b.display_id));
  const displays = readDisplays();
  const sources = await desktop.sources();
  if (JSON.stringify(displays) !== JSON.stringify(readDisplays())) return null;
  if (!displays.length) throw new Error("No displays are available for capture");

  const left = Math.min(...displays.map(({ bounds: b }) => b.x));
  const top = Math.min(...displays.map(({ bounds: b }) => b.y));
  const right = Math.max(...displays.map(({ bounds: b }) => b.x + b.width));
  const bottom = Math.max(...displays.map(({ bounds: b }) => b.y + b.height));
  const scale = Math.min(1, FRAME_SIZE / Math.max(right - left, bottom - top));
  const width = Math.max(1, Math.round((right - left) * scale));
  const height = Math.max(1, Math.round((bottom - top) * scale));
  const bitmap = Buffer.alloc(width * height * BYTES_PER_PIXEL, BLACK);
  const thumbnails = new Map(sources.map(({ display_id, thumbnail }) => [display_id, thumbnail]));

  for (const { display_id, bounds } of displays) {
    // Some capture backends omit the ID. Only a single display can be matched unambiguously.
    const thumbnail =
      thumbnails.get(display_id) ??
      (displays.length === 1 && sources.length === 1 ? thumbnails.get("") : undefined);
    if (!thumbnail || thumbnail.isEmpty()) throw new Error("A display could not be captured");

    const x = Math.min(width - 1, Math.round((bounds.x - left) * scale));
    const y = Math.min(height - 1, Math.round((bounds.y - top) * scale));
    const w = Math.max(1, Math.round((bounds.x + bounds.width - left) * scale) - x);
    const h = Math.max(1, Math.round((bounds.y + bounds.height - top) * scale) - y);
    const pixels = thumbnail.resize({ width: w, height: h }).toBitmap();
    const rowBytes = w * BYTES_PER_PIXEL;
    if (pixels.length !== rowBytes * h) throw new Error("Invalid display bitmap size");
    for (let row = 0; row < h; row++) {
      pixels.copy(
        bitmap,
        ((y + row) * width + x) * BYTES_PER_PIXEL,
        row * rowBytes,
        (row + 1) * rowBytes,
      );
    }
  }

  return { displays, jpeg: desktop.encode(bitmap, width, height) };
}

export interface DesktopCaptureOptions {
  capture(): Promise<Snapshot | null>;
  captureRecorded?(metadata: FrameMetadata): void;
  send(metadata: FrameMetadata, jpeg: Buffer): boolean;
  failed(): void;
  now?: () => number;
}

/** One instance per media session. At most one capture is in progress and no frames queue here. */
export class DesktopCapture {
  private state: "idle" | "running" | "stopped" = "idle";
  private timer: NodeJS.Timeout | undefined;
  private lastSent: string | undefined;
  private refreshPending = false;

  constructor(private readonly options: DesktopCaptureOptions) {}

  start(): void {
    if (this.state !== "idle") return;
    this.state = "running";
    void this.sample();
  }

  /** Force the next eligible frame even if the desktop pixels have not changed. */
  refresh(): void {
    if (this.state === "stopped") return;
    this.refreshPending = true;
  }

  stop(): void {
    this.state = "stopped";
    clearTimeout(this.timer);
    this.timer = undefined;
    this.lastSent = undefined;
    this.refreshPending = false;
  }

  private async sample(): Promise<void> {
    if (this.state !== "running") return;
    const now = this.options.now ?? (() => performance.now());
    const capturedAt = now();
    let nextCapture = capturedAt + FRAME_INTERVAL_MS;
    const force = this.refreshPending;
    this.refreshPending = false;
    try {
      const frame = await this.options.capture();
      if (this.state !== "running") return;
      if (frame) {
        const hash = createHash("sha256")
          .update(JSON.stringify(frame.displays))
          .update(frame.jpeg)
          .digest("hex");
        if (force || hash !== this.lastSent) {
          const metadata = {
            frame_id: randomUUID(),
            captured_at_ms: capturedAt,
            displays: frame.displays,
          };
          this.options.captureRecorded?.(metadata);
          if (this.state !== "running") return;
          if (this.options.send(metadata, frame.jpeg)) {
            if (this.state !== "running") return;
            this.lastSent = hash;
            nextCapture = now() + FRAME_INTERVAL_MS;
          } else if (force) {
            if (this.state !== "running") return;
            this.refreshPending = true;
          }
        }
      } else if (force) {
        this.refreshPending = true;
      }
    } catch {
      if (this.state === "running") {
        this.stop();
        this.options.failed();
      }
    } finally {
      if (this.state === "running") {
        this.timer = setTimeout(
          () => void this.sample(),
          Math.max(0, Math.ceil(nextCapture - now())),
        );
      }
    }
  }
}
