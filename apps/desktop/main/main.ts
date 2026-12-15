/**
 * Electron main: app lifecycle and the BitBot bar window.
 *
 * Main is the trusted side. It owns tasks, cancellation and dispatch, and it
 * will start the Python worker (#9). The renderer only shows state and sends
 * requests through the preload bridge.
 */

import { app, BrowserWindow, ipcMain, session, shell } from "electron";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { CHANNELS, type AppInfo } from "../shared/ipc";
import { handleSquirrelEvent } from "./squirrel";
import {
  ALLOWED_PERMISSIONS,
  CONTENT_SECURITY_POLICY,
  isAllowedNavigation,
  secureWebPreferences,
} from "./security";

const DIST = path.join(__dirname, "..");
const PAGE = path.join(DIST, "renderer", "index.html");
const PAGE_URL = pathToFileURL(PAGE).toString();
const ICON = path.join(
  DIST,
  "assets",
  process.platform === "win32" ? "bitbot.ico" : "bitbot-256.png",
);

function createBar(): BrowserWindow {
  const win = new BrowserWindow({
    width: 560,
    height: 220,
    minWidth: 420,
    minHeight: 160,
    title: "BitBot",
    icon: ICON,
    backgroundColor: "#000000",
    show: false,
    webPreferences: secureWebPreferences(path.join(DIST, "preload", "preload.js")),
  });
  // Keep BitBot's own window out of the screen it shares (Windows 10 2004+
  // and macOS). Desktop capture (#11) relies on this.
  win.setContentProtection(true);
  win.once("ready-to-show", () => win.show());
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url, PAGE_URL)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Open web links in the user's browser, never inside BitBot.
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  void win.loadFile(PAGE);
  if (process.env.BITBOT_SMOKE_TEST === "1") runSmokeTest(win);
  return win;
}

/**
 * `npm run smoke`: load the bar, print what the renderer shows through the
 * bridge, then quit. Proves main, preload and renderer start together.
 */
function runSmokeTest(win: BrowserWindow): void {
  // Chromium reports blocked scripts and styles as console messages.
  const cspViolations: string[] = [];
  win.webContents.on("console-message", (event) => {
    const message = (event as { message?: string }).message ?? "";
    if (message.includes("Content Security Policy")) cspViolations.push(message);
  });
  win.webContents.once("did-finish-load", async () => {
    let code = 1;
    try {
      const shown = await win.webContents.executeJavaScript(
        `new Promise((resolve) => setTimeout(() => resolve({
          about: document.getElementById("about").textContent,
          status: document.getElementById("status").textContent,
          nodeVisible: typeof require !== "undefined" || typeof process !== "undefined",
          background: getComputedStyle(document.body).backgroundColor,
        }), 500))`,
      );
      shown.cspViolations = cspViolations;
      const shot = process.env.BITBOT_SMOKE_SCREENSHOT;
      if (shot) writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
      console.log(`BITBOT_SMOKE ${JSON.stringify(shown)}`);
      code = 0;
    } finally {
      app.exit(code);
    }
  });
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [CONTENT_SECURITY_POLICY],
      },
    });
  });
}

function registerIpc(): void {
  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron ?? "",
    platform: process.platform,
  }));
}

if (handleSquirrelEvent(() => app.quit())) {
  // The Windows installer started us to add or remove shortcuts; no window.
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
  app.whenReady().then(() => {
    hardenSession();
    registerIpc();
    const bar = createBar();
    app.on("second-instance", () => {
      if (bar.isMinimized()) bar.restore();
      bar.focus();
    });
  });
  app.on("window-all-closed", () => app.quit());
}
