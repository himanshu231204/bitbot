/**
 * Transparent, click-through overlay window (#30): main shows a ring and a
 * short label around a resolved control. The window ignores the mouse and
 * takes no focus, so the ring can never intercept the user's own click, and
 * it is excluded from capture like the bar.
 *
 * This module imports Electron values; node tests only use the pure
 * `virtualScreenBounds` helper and never construct a window.
 */

import { BrowserWindow, screen } from "electron";

import type { UiaBounds } from "./ui-automation";

export interface OverlayLike {
  show(bounds: UiaBounds, label: string): void;
  clear(): void;
  destroy(): void;
}

/** Union of every display's bounds, including negative secondary origins. */
export function virtualScreenBounds(displays: { bounds: UiaBounds }[]): UiaBounds {
  if (displays.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let x = Number.POSITIVE_INFINITY;
  let y = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const { bounds } of displays) {
    x = Math.min(x, bounds.x);
    y = Math.min(y, bounds.y);
    right = Math.max(right, bounds.x + bounds.width);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  return { x, y, width: right - x, height: bottom - y };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** The ring page: static markup only, built locally from validated numbers. */
function ringPage(virtual: UiaBounds, bounds: UiaBounds, label: string): string {
  const px = (v: number) => Math.round(v);
  const left = px(bounds.x - virtual.x);
  const top = px(bounds.y - virtual.y);
  const width = Math.max(1, px(bounds.width));
  const height = Math.max(1, px(bounds.height));
  const labelBelow = top + height + 30 <= virtual.height;
  const labelTop = labelBelow ? top + height + 6 : Math.max(0, top - 28);
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
    "<style>",
    "html,body{margin:0;padding:0;background:transparent;overflow:hidden}",
    "#ring{position:absolute;border:3px solid #ff4040;border-radius:6px;box-sizing:border-box}",
    "#label{position:absolute;background:#ff4040;color:#fff;font:600 13px system-ui,sans-serif;",
    "padding:2px 7px;border-radius:4px;white-space:nowrap}",
    "</style></head><body>",
    `<div id="ring" style="left:${left - 6}px;top:${top - 6}px;width:${width + 12}px;height:${height + 12}px"></div>`,
    `<div id="label" style="left:${left}px;top:${px(labelTop)}px">${escapeHtml(label)}</div>`,
    "</body></html>",
  ].join("");
}

export class Overlay implements OverlayLike {
  private win: BrowserWindow | null = null;

  show(bounds: UiaBounds, label: string): void {
    const displays = screen
      .getAllDisplays()
      .map((display) => ({ bounds: screen.dipToScreenRect(null, display.bounds) }));
    const virtual = virtualScreenBounds(displays);
    if (virtual.width <= 0 || virtual.height <= 0) return;
    const win = this.ensureWindow(virtual);
    win.setBounds({
      x: Math.round(virtual.x),
      y: Math.round(virtual.y),
      width: Math.max(1, Math.round(virtual.width)),
      height: Math.max(1, Math.round(virtual.height)),
    });
    // A new ring supersedes a page still loading; its aborted load rejects.
    void win
      .loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(ringPage(virtual, bounds, label))}`,
      )
      .catch(() => {});
    if (!win.isVisible()) win.showInactive();
  }

  clear(): void {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }

  destroy(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private ensureWindow(virtual: UiaBounds): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      x: Math.round(virtual.x),
      y: Math.round(virtual.y),
      width: Math.max(1, Math.round(virtual.width)),
      height: Math.max(1, Math.round(virtual.height)),
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      backgroundColor: "#00000000",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
      },
    });
    win.setContentProtection(true);
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, "screen-saver");
    this.win = win;
    return win;
  }
}
