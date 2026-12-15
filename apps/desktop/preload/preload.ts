/**
 * Preload: the only bridge between the sandboxed renderer and main.
 *
 * Sandboxed preloads can load only a few built-in modules, so the channel
 * names are repeated here from shared/ipc.ts (a test keeps them in step).
 * Expose single operations, never ipcRenderer itself.
 */

import { contextBridge, ipcRenderer } from "electron";
import type { AppInfo, BitBotApi } from "../shared/ipc";

const APP_INFO = "bitbot:app-info";

const api: BitBotApi = {
  appInfo: () => ipcRenderer.invoke(APP_INFO) as Promise<AppInfo>,
};

contextBridge.exposeInMainWorld("bitbot", api);
