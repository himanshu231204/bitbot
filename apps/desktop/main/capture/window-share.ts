/**
 * Sharing one chosen window instead of the whole desktop (#43). Main lists the
 * windows, the user picks one, and only that window's image is ever encoded. A
 * missing or minimized window gives no frame; there is no fallback to a screen.
 */
import type { NativeImage } from "electron";

import type { ShareableWindow } from "../../shared/ipc";
import type { Snapshot } from "./desktop-capture";
import type { ForegroundObservation, WindowDetails } from "./foreground-watch";

/** The window the user agreed to share. The process tells a reused handle from the same window. */
export interface SharedWindow extends WindowDetails {
  windowId: string;
}

const MAX_TITLE = 120;

/** A title is another program's text: one line, no control or direction characters. */
export function displayTitle(title: string): string {
  return title
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_TITLE);
}

/** The window handle in one of Electron's window source IDs, or null for a screen. */
function handleOf(sourceId: string): string | null {
  return /^window:([1-9]\d{0,19}):\d+$/.exec(sourceId)?.[1] ?? null;
}

export async function captureWindow<Image extends Pick<NativeImage, "isEmpty" | "getSize">>(
  windowId: string,
  desktop: {
    sources(): Promise<{ id: string; thumbnail: Image }[]>;
    encode(thumbnail: Image): Buffer;
  },
): Promise<Snapshot | null> {
  const source = (await desktop.sources()).find(({ id }) => handleOf(id) === windowId);
  if (!source || source.thumbnail.isEmpty()) return null;
  const { width, height } = source.thumbnail.getSize();
  // Its own coordinates: a place in this image is not a place on the desktop.
  const bounds = { x: 0, y: 0, width, height };
  return {
    displays: [{ display_id: "window", bounds, scale_factor: 1 }],
    jpeg: desktop.encode(source.thumbnail),
  };
}

/** Which program the chosen window belongs to right now, asked before consent. Null if unknown or gone. */
export async function identifyWindow(
  windowId: string,
  observe: (windowId: string) => Promise<Pick<ForegroundObservation, "shared"> | null>,
): Promise<SharedWindow | null> {
  const shared = (await observe(windowId))?.shared;
  if (!shared) return null;
  const { processId, processName, title } = shared;
  return { windowId, processId, processName, title };
}

/** The user's choice of window. It stays until changed, and each session still asks for consent. */
export class WindowPicker {
  private offered: ShareableWindow[] = [];
  private choice: ShareableWindow | null = null;

  constructor(
    private readonly options: {
      sources(): Promise<{ id: string; name: string }[]>;
      /** Source IDs of BitBot's own windows. */
      own(): string[];
    },
  ) {}

  get chosen(): ShareableWindow | null {
    return this.choice;
  }

  async list(): Promise<ShareableWindow[]> {
    const sources = await this.options.sources();
    const own = new Set(this.options.own().map(handleOf));
    const offered: ShareableWindow[] = [];
    for (const { id: sourceId, name } of sources) {
      const id = handleOf(sourceId);
      const title = displayTitle(name);
      if (id && title && !own.has(id)) offered.push({ id, title });
    }
    this.offered = offered;
    return offered;
  }

  /** Null chooses the whole desktop. False when the ID is not one that list() offered. */
  choose(id: unknown): boolean {
    if (id === null) {
      this.choice = null;
      return true;
    }
    const window = this.offered.find((offered) => offered.id === id);
    if (window) this.choice = window;
    return window !== undefined;
  }
}
