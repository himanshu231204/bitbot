/**
 * Preload for the desktop overlay windows. The overlay can only receive paint
 * commands: it has no way to ask main for anything, click, capture or read.
 */
import { contextBridge, ipcRenderer } from "electron";

const PAINT_CHANNEL = "overlay:paint";

contextBridge.exposeInMainWorld("bitbotOverlay", {
  onPaint(callback: (payload: unknown) => void): void {
    if (typeof callback !== "function") return;
    ipcRenderer.on(PAINT_CHANNEL, (_event, payload) => callback(payload));
  },
});
