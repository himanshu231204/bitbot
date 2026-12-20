/** The Electron side of DesktopOverlay: one transparent, click-through, capture-protected window. */
import { BrowserWindow } from "electron";
import { pathToFileURL } from "node:url";
import type { OverlayWindow, PaintPayload } from "./desktop-overlay";
import type { OverlayDisplay } from "./drawing";
import { isAllowedNavigation, secureWebPreferences } from "../security";

export const PAINT_CHANNEL = "overlay:paint";

export function createOverlayWindow(
  display: OverlayDisplay,
  paths: { preload: string; page: string },
): OverlayWindow {
  const win = new BrowserWindow({
    x: display.dip.x,
    y: display.dip.y,
    width: display.dip.width,
    height: display.dip.height,
    show: false,
    transparent: true,
    frame: false,
    hasShadow: false,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: "#00000000",
    webPreferences: secureWebPreferences(paths.preload),
  });
  const pageUrl = pathToFileURL(paths.page).toString();
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url, pageUrl)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());

  let loaded = false;
  let pending: PaintPayload | null = null;
  const flush = () => {
    if (loaded && pending && !win.isDestroyed()) {
      win.webContents.send(PAINT_CHANNEL, pending);
      pending = null;
    }
  };
  win.webContents.once("did-finish-load", () => {
    loaded = true;
    flush();
  });
  void win.loadFile(paths.page);

  return {
    protect() {
      win.setContentProtection(true);
      // Never trust the call alone: a window that is not excluded would appear
      // in the frames the model sees.
      if (!win.isContentProtected()) throw new Error("overlay window is not capture-protected");
    },
    clickThrough() {
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      // Above full-screen windows too, as far as Windows allows.
      win.setAlwaysOnTop(true, "screen-saver");
    },
    place(d) {
      win.setBounds(d.dip);
    },
    paint(payload) {
      pending = payload;
      flush();
    },
    show() {
      if (!win.isDestroyed()) win.showInactive();
    },
    hide() {
      if (!win.isDestroyed()) win.hide();
    },
    close() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
