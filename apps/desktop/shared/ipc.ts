/**
 * The typed bridge between the sandboxed renderer and Electron main.
 *
 * Keep this surface small: each entry is one operation the renderer may ask
 * for. Main validates every argument again; the renderer is untrusted.
 * Sandboxed preload scripts cannot load local modules, so preload repeats
 * the channel names and a test checks that they match.
 */

export const CHANNELS = {
  appInfo: "bitbot:app-info",
} as const;

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  platform: string;
}

/** What the preload exposes on `window.bitbot`. */
export interface BitBotApi {
  appInfo(): Promise<AppInfo>;
}
