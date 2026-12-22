/**
 * Electron main: app lifecycle and the BitBot bar window.
 *
 * Main is the trusted side. It owns tasks, cancellation and dispatch, and it
 * runs the Python worker through WorkerBridge (#9). The renderer only shows
 * state and sends requests through the preload bridge.
 */

import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  CHANNELS,
  EVENTS,
  type ActionLogEntry,
  type ApiKeyStatus,
  type AppInfo,
  type BlockList,
  type BridgeState,
  type ControlStatus,
  type CostStatus,
  type MediaNotice,
  type MemoryStatus,
  type MicDestination,
  type MicFailure,
  type MicStatus,
  type ScreenSharing,
  type ScreenState,
  type ScreenStatus,
  type SessionChoiceStatus,
  type SessionKind,
  type SetSessionResult,
  type SetApiKeyResult,
  type SetBlockListResult,
  type ShareableWindow,
  type SpeechAudioEvent,
  type WindowShareStatus,
} from "../shared/ipc";
import {
  barBounds,
  isBarView,
  mayHideBar,
  registerBarShortcut,
  toggleBarShortcut,
} from "./bar-window";
import { CostMeter, parseSpendLimit } from "./session/cost-meter";
import { KeyStore, redactSecrets, safeStorageCipher } from "./session/key-store";
import {
  actionsPrompt,
  desktopClickPrompt,
  memoryEnablePrompt,
  memoryForgetPrompt,
  type Consent,
} from "./consent";
import { askActions } from "./actions/actions-consent";
import { connectorHooks, registerConnectorIpc } from "./connectors/connector-ipc";
import { connectorReview } from "./connectors/connector-review";
import { ConnectorService } from "./connectors/connector-service";
import { ConnectorStore } from "./connectors/connector-store";
import { AppLauncher, type InstalledApp, parseAppShortcuts } from "./actions/app-launcher";
import { ActionLog } from "./actions/action-log";
import { ReviewDesk, type RequestReview } from "./actions/review";
import { NOT_WATCHED, Takeover, watchedHooks, windowsTakeoverWatch } from "./actions/takeover";
import { DispatchGate, refusalFor } from "./actions/dispatch-gate";
import { FileEditor } from "./actions/file-editor";
import { ScreenTools, type ScreenToolResult } from "./actions/screen-tools";
import { BrowserTools, launchBrowser } from "./actions/browser-tools";
import { BlockListStore } from "./capture/block-list-store";
import { captureDesktop, FRAME_SIZE } from "./capture/desktop-capture";
import { ForegroundWatch } from "./capture/foreground-watch";
import { guardScreenHooks, ScreenShare, type ScreenShareStatus } from "./capture/screen-share";
import { askToShare } from "./session/ask-to-share";
import {
  captureWindow,
  identifyWindow,
  WindowPicker,
  type SharedWindow,
} from "./capture/window-share";
import { DesktopDrawing } from "./overlay/desktop-drawing";
import { DesktopOverlay } from "./overlay/desktop-overlay";
import type { FrameDisplay, OverlayDisplay } from "./overlay/drawing";
import { MediaClient } from "./session/media-client";
import { GeminiEmbedder } from "./memory/memory-embedder";
import { MemoryService } from "./memory/memory-service";
import { MicSession } from "./capture/mic";
import { createOverlayWindow } from "./overlay/overlay-window";
import { handleSquirrelEvent } from "./squirrel";
import { checkNativeParts } from "./smoke-natives";
import { TimingLog } from "./timing-log";
import { ScreenActions, type PointerTarget } from "./actions/screen-actions";
import {
  DesktopControl,
  windowsDesktopContext,
  windowsDesktopCheck,
  windowsDesktopFocus,
  windowsDesktopDispatch,
} from "./actions/desktop-control";
import { PointerOverlay } from "./overlay/pointer-overlay";
import { PointerSpeed } from "./overlay/pointer-speed";
import { Preferences } from "./preferences";
import { mapTarget } from "./overlay/pointer-geometry";
import type { PointerDisplay } from "./overlay/pointer-types";
import { StopKeys, windowsEscapeWatch } from "./actions/stop-keys";
import { runPowerShellScript } from "./actions/powershell-host";
import {
  UiaReader,
  appShortcutsScriptPath,
  foregroundProcessScriptPath,
} from "./actions/ui-automation";
import { PowerShellActionDriver } from "./actions/action-driver";
import { formatUsd, PRICING } from "../shared/pricing";
import { SPEECH_SAMPLE_RATE } from "../shared/speech";
import {
  MAX_TEXT_LENGTH,
  WorkerBridge,
  type Contracts,
  type ScreenToolsHandler,
} from "./session/worker-bridge";
import {
  geminiOnlyEmbedder,
  screenTarget,
  sessionDestination,
  sessionFailureHint,
  SessionSettings,
} from "./session/session-settings";
import { workerCommand, workerEnv } from "./session/worker-config";
import { FastPath } from "./voice/fast-path";
import { VoiceControl } from "./voice/voice-control";
import {
  allowsPermission,
  CONTENT_SECURITY_POLICY,
  isAllowedNavigation,
  secureWebPreferences,
} from "./security";

const DIST = path.join(__dirname, "..");
const PAGE = path.join(DIST, "renderer", "index.html");
const PAGE_URL = pathToFileURL(PAGE).toString();
const REPO_ROOT = path.resolve(app.getAppPath(), "..", "..");
const ICON = path.join(
  DIST,
  "assets",
  process.platform === "win32" ? "bitbot.ico" : "bitbot-256.png",
);

function createBar(): BrowserWindow {
  const initial = barBounds(
    screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    "compact",
  );
  const win = new BrowserWindow({
    ...initial,
    minWidth: initial.width,
    minHeight: initial.height,
    alwaysOnTop: true,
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
      if (process.env.BITBOT_SMOKE_WORKER === "1") shown.worker = await smokeWorker(win);
      if (shown.worker && smokeMicOn()) {
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        await wait(2500);
        await win.webContents.executeJavaScript(`window.bitbot.setMuted(true)`);
        const before = smokeMic.chunks;
        await wait(500);
        shown.mic = {
          chunks: before,
          badSize: smokeMic.badSize,
          hz: Math.round((smokeMic.crossings * 16000) / smokeMic.samples),
          afterMute: smokeMic.chunks - before,
        };
      }
      if (shown.worker) await new Promise((r) => setTimeout(r, 200)); // let the bar repaint
      shown.cspViolations = cspViolations;
      if (app.isPackaged) {
        shown.natives = checkNativeParts({ scriptsDir: path.join(__dirname, "actions") });
      }
      if (process.platform !== "linux") {
        shown.micAccess = systemPreferences.getMediaAccessStatus("microphone");
      }
      const shot = process.env.BITBOT_SMOKE_SCREENSHOT;
      if (shot) writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
      if (shown.worker) {
        // The screenshot above shows the finished task; end the session and read the last state.
        shown.worker = await win.webContents.executeJavaScript(
          `window.bitbot.endSession().then(() => new Promise((r) => setTimeout(() => r(window.__bitbotSmoke), 100)))`,
        );
      }
      console.log(`BITBOT_SMOKE ${JSON.stringify(shown)}`);
      code = 0;
    } finally {
      app.exit(code);
    }
  });
}

/**
 * Drive one task through the real preload API and the fake worker: start a
 * session, ask for the M1 diagram, and report what reached the renderer.
 * The caller ends the session.
 */
/** The M1 request; the fake session's script (diagram-flow.json) answers it with a 3-box diagram. */
const SMOKE_REQUEST = "Mic se model tak ka flow draw karo";
const SMOKE_SPEECH_REQUEST = "say hello";

async function smokeWorker(win: BrowserWindow): Promise<unknown> {
  // BITBOT_SMOKE_TIMEOUT_MS gives a slow machine longer for the round trip.
  const timeoutMs = Number(process.env.BITBOT_SMOKE_TIMEOUT_MS) || 20000;
  return win.webContents.executeJavaScript(`new Promise((resolve) => {
    const seen = { states: [], transcripts: 0, diagramNodes: null, errors: [], audio: [] };
    window.__bitbotSmoke = seen;
    let finished = false;
    let phase = 0;
    const done = () => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      resolve(seen);
    };
    const chunks = () => seen.audio.filter((e) => e[0] === "chunk").length;
    const flushes = () => seen.audio.filter((e) => e[0] === "flush").length;
    window.bitbot.onState((s) => {
      seen.states.push(s);
      if (s === "listening" && phase === 0) {
        phase = 1;
        window.bitbot.sendText(${JSON.stringify(SMOKE_REQUEST)}).then((ok) => { seen.sent = ok; });
      } else if (s === "listening" && phase === 1 && seen.diagramNodes !== null) {
        phase = 2;
        seen.flushesBeforeSpeech = flushes();
        window.bitbot.sendText(${JSON.stringify(SMOKE_SPEECH_REQUEST)}).then((ok) => { seen.secondSent = ok; });
      } else if (s === "listening" && phase === 2) {
        phase = 3; // the speech request turn completed
      }
    });
    window.bitbot.onTranscript(() => { seen.transcripts++; });
    window.bitbot.onDiagram((e) => { seen.diagramNodes = e.diagram.nodes.length; });
    window.bitbot.onSpeechAudio((e) => {
      seen.audio.push(e.kind === "chunk" ? ["chunk", e.pcm.byteLength] : ["flush"]);
    });
    window.bitbot.onError((e) => {
      seen.errors.push(e.code === "mic_unavailable" ? e.code + " (" + e.message + ")" : e.code);
      done();
    });
    const timer = setInterval(() => {
      if (finished || phase !== 3 || chunks() < 2) return;
      phase = 4;
      seen.flushesBeforeEscape = flushes();
      const escape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      escape();
      setTimeout(() => {
        seen.flushesAfterSingleEscape = flushes();
        escape();
        setTimeout(() => {
          seen.flushesAfterEscape = flushes();
          done();
        }, 250);
      }, 60);
    }, 10);
    window.bitbot.startSession();
    setTimeout(done, ${timeoutMs});
  })`);
}

function hardenSession(bar: () => BrowserWindow | null, mic: MicSession): void {
  const ses = session.defaultSession;
  const allowed = (
    wc: Electron.WebContents | null,
    permission: string,
    mediaTypes: readonly string[],
    url: string,
  ) =>
    allowsPermission({
      permission,
      mediaTypes,
      url,
      pageUrl: PAGE_URL,
      fromBar: wc !== null && wc === bar()?.webContents,
      micAllowed: mic.allowed,
    });
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    callback(allowed(wc, permission, types, details.requestingUrl));
  });
  ses.setPermissionCheckHandler((wc, permission, _origin, details) => {
    const types = details.mediaType ? [details.mediaType] : [];
    return allowed(wc, permission, types, details.requestingUrl ?? "");
  });
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [CONTENT_SECURITY_POLICY],
      },
    });
  });
}

let contracts: Promise<Contracts> | null = null;

/** @bitbot/contracts is an ES module; load it once, on first use. A failed load is retried. */
function loadContracts(): Promise<Contracts> {
  contracts ??= import("@bitbot/contracts").catch((err: unknown) => {
    contracts = null;
    throw err;
  });
  return contracts;
}

/**
 * The session choice (Demo, Gemini Live, Offline). Set once the app is ready,
 * before the bar window opens. Everything that depends on the session reads
 * `sessions.live`: the running session's choice, else the next one's.
 */
let sessions: SessionSettings;
const isGemini = () => sessions.live.kind === "gemini_live";
const destination = (): MicDestination => sessionDestination(sessions.live.kind);
const INSTALLED_START_FAILURE =
  "BitBot could not start its built-in helper. Reinstall BitBot, or check that antivirus software has not blocked it.";

/**
 * The Gemini API key lives in the OS key store (DPAPI on Windows) and is read
 * only here, when a worker starts. A key in the developer's shell
 * (GEMINI_API_KEY / GOOGLE_API_KEY) still works when none is saved.
 */
let keyStore: KeyStore | null = null;
/** Windows the user never wants shared (#44). Until it is opened nothing is known, so nothing is shared. */
let blockListStore: BlockListStore | null = null;
/** The Windows host behind the privacy guard. It runs only while the screen is shared. */
const foreground = new ForegroundWatch();
const shellKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
const hasApiKey = () => Boolean(keyStore?.has() || shellKey());
const KEY_MISSING_TEXT =
  "Add your Gemini API key to start a session. It is kept in Windows secure storage.";
/** `npm run smoke` cannot click a dialog. Never applies to a Gemini session. */
const smokeMicOn = () =>
  !isGemini() && process.env.BITBOT_SMOKE_TEST === "1" && process.env.BITBOT_SMOKE_MIC === "1";

const MIC_ERROR: Record<MicFailure, string> = {
  blocked:
    "Turn on microphone access in Settings > Privacy & security > Microphone, then start a new session. You can keep typing.",
  missing: "Connect a microphone, then start a new session. You can keep typing.",
  ended: "The microphone stopped. Start a new session to use it again. You can keep typing.",
};

/** Sizes and tone frequency of accepted chunks, for `npm run smoke`. No audio is kept. */
const smokeMic = { chunks: 0, badSize: 0, crossings: 0, samples: 0 };

function measureSmokeChunk(pcm: Buffer): void {
  smokeMic.chunks++;
  if (pcm.length !== 3200) smokeMic.badSize++;
  const at = (i: number) => pcm.readInt16LE(i * 2);
  let energy = 0;
  for (let i = 0; i < pcm.length / 2; i++) energy += at(i) ** 2;
  if (Math.sqrt(energy / (pcm.length / 2)) < 500) return; // too quiet to measure
  for (let i = 1; i < pcm.length / 2; i++) {
    if (at(i - 1) < 0 && at(i) >= 0) smokeMic.crossings++;
    smokeMic.samples++;
  }
}

function screenShareTarget(kind: SessionKind = sessions.live.kind): ScreenSharing {
  return screenTarget(kind, {
    platform: process.platform,
    release: release(),
    fakeScreen: process.env.BITBOT_CAPTURE_FAKE_SCREEN === "1",
  });
}

let acquiringDesktop = false;

async function captureWindowsScreen(window: SharedWindow | null) {
  // Electron shares identical in-flight getSources calls. A new session must
  // wait for the previous session's capture to finish before asking for pixels.
  if (acquiringDesktop) return null;
  // The bar and future overlay must be protected before they are shown.
  if (BrowserWindow.getAllWindows().some((win) => !win.isContentProtected())) {
    throw new Error("A BitBot window is not protected from capture");
  }
  acquiringDesktop = true;
  try {
    if (window)
      return await captureWindow(window.windowId, {
        sources: () =>
          desktopCapturer.getSources({
            types: ["window"],
            thumbnailSize: { width: FRAME_SIZE, height: FRAME_SIZE },
          }),
        encode: (thumbnail) => thumbnail.toJPEG(80),
      });
    return await captureDesktop({
      displays: () =>
        screen.getAllDisplays().map((display) => ({
          display_id: String(display.id),
          bounds: screen.dipToScreenRect(null, display.bounds),
          scale_factor: display.scaleFactor,
        })),
      sources: () =>
        desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: { width: FRAME_SIZE, height: FRAME_SIZE },
        }),
      encode: (bitmap, width, height) =>
        nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(80),
    });
  } finally {
    acquiringDesktop = false;
  }
}

/** The monitors as capture reports them: physical pixels, origins may be negative. */
function frameDisplays(): FrameDisplay[] {
  return screen.getAllDisplays().map((display) => ({
    display_id: String(display.id),
    bounds: screen.dipToScreenRect(null, display.bounds),
    scale_factor: display.scaleFactor,
  }));
}

function overlayDisplays(): OverlayDisplay[] {
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    dip: display.bounds,
    physical: screen.dipToScreenRect(null, display.bounds),
    scale: display.scaleFactor,
  }));
}

function pointerDisplays(): PointerDisplay[] {
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    dip: display.bounds,
    physical: screen.dipToScreenRect(null, display.bounds),
    scaleFactor: display.scaleFactor,
  }));
}

let pointerOverlay: PointerOverlay | null = null;
let pointerGeneration = 0;
let pointerLayout = "";

let savedPointerSpeed: PointerSpeed | null = null;
const pointerSpeed = () =>
  (savedPointerSpeed ??= new PointerSpeed(
    path.join(app.getPath("userData"), "pointer-speed.json"),
  ));

function desktopPointer(): PointerTarget {
  const layoutKey = (ds: readonly PointerDisplay[]) =>
    ds
      .map(
        (d) =>
          `${d.id}:${d.dip.x},${d.dip.y},${d.dip.width}x${d.dip.height}:${d.physical.x},${d.physical.y},${d.physical.width}x${d.physical.height}:${d.scaleFactor}`,
      )
      .join("|");
  const getOverlay = () => {
    if (!pointerOverlay) {
      pointerOverlay = new PointerOverlay({
        createWindow: (options) => new BrowserWindow(options),
        ipc: ipcMain,
        onUnavailable: () => {
          pointerLayout = "";
        },
      });
    }
    return pointerOverlay;
  };
  return {
    async show(target, label, signal) {
      const displays = pointerDisplays();
      const placement = mapTarget(target.element.bounds, displays);
      if (!placement) {
        return {
          ok: false,
          detail: "That control is off-screen or spans monitors, so BitBot could not point at it.",
        };
      }
      const overlay = getOverlay();
      const key = layoutKey(displays);
      if (key !== pointerLayout) {
        pointerGeneration += 1;
        overlay.rebuild(displays, pointerGeneration);
        pointerLayout = key;
      }
      pointerGeneration += 1;
      const result = await overlay.show(
        {
          kind: "show",
          commandId: randomUUID(),
          generation: pointerGeneration,
          placement,
          label,
          speed: pointerSpeed().value,
        },
        signal,
      );
      if (result.ok) {
        return { ok: true, detail: `Pointing at ${JSON.stringify(target.element.name)}.` };
      }
      const reasons: Record<typeof result.reason, string> = {
        unavailable: "The pointer overlay is not available right now.",
        invalid_target: "That control is outside the visible monitor area.",
        stale_frame: "The screen changed, so BitBot did not point.",
        stale_target: "That control changed, so BitBot did not point.",
        not_authorized: "Pointing is not allowed right now.",
        superseded: "Stopped, so BitBot cleared the pointer.",
        timeout: "The pointer overlay took too long to appear.",
      };
      return { ok: false, detail: reasons[result.reason] };
    },
    clear() {
      if (!pointerOverlay) return;
      pointerGeneration += 1;
      pointerOverlay.clear(pointerGeneration);
    },
  };
}

/** Pressing this while something is drawn on the desktop removes it (registered only then). */
const CLEAR_DRAWING_KEY = "CommandOrControl+Alt+Shift+C";

/**
 * Drawing on the real desktop is on by default on Windows; BITBOT_DESKTOP_DRAW=0
 * turns it off (diagrams then stay in the bar's canvas) and =1 forces it on
 * elsewhere for development.
 */
const DESKTOP_DRAW =
  process.env.BITBOT_DESKTOP_DRAW === "0"
    ? false
    : process.env.BITBOT_DESKTOP_DRAW === "1" || process.platform === "win32";

/**
 * Reading the window in front and clicking its controls (#78) is off by
 * default. BITBOT_DESKTOP_ACTIONS=1 turns it on, on Windows only, and it still
 * needs screen-sharing consent for the session.
 */
const DESKTOP_ACTIONS = process.env.BITBOT_DESKTOP_ACTIONS === "1" && process.platform === "win32";

/**
 * Opening apps and editing files (#31) are asked about in their own dialog at
 * session start, for Gemini sessions and when desktop actions are turned on.
 * The demo and offline sessions ask nothing otherwise, so they have no grant.
 */
const asksForActions = (kind: SessionKind) => kind === "gemini_live" || DESKTOP_ACTIONS;

/**
 * Opening an app straight from the user's words, before the model answers
 * (#96), is off by default. It uses the same open_app path, so it opens nothing
 * without the actions grant above.
 */
const FAST_PATH = process.env.BITBOT_FAST_PATH === "1";

// Fixed, trusted targets. Without an absolute SystemRoot none of the Windows
// ones is listed, so a relative path can never resolve against cwd.
const systemRoot = process.env.SystemRoot ?? "";
const sys32 = path.win32.isAbsolute(systemRoot) ? path.win32.join(systemRoot, "System32") : null;
const BUILTIN_APPS: InstalledApp[] = [
  ...(sys32
    ? [
        { name: "Notepad", targetPath: path.win32.join(sys32, "notepad.exe") },
        { name: "Calculator", targetPath: path.win32.join(sys32, "calc.exe") },
        { name: "Paint", targetPath: path.win32.join(sys32, "mspaint.exe") },
        { name: "Explorer", targetPath: path.win32.join(systemRoot, "explorer.exe") },
      ]
    : []),
  { name: "VS Code", targetPath: "C:\\Program Files\\Microsoft VS Code\\Code.exe" },
  {
    name: "Brave",
    targetPath: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  },
].filter((app) => process.platform === "win32" && existsSync(app.targetPath));

async function listInstalledApps(): Promise<InstalledApp[]> {
  const output = await runPowerShellScript(appShortcutsScriptPath());
  let entries: unknown = [];
  try {
    entries = output ? JSON.parse(output) : [];
  } catch {
    entries = [];
  }
  return parseAppShortcuts(Array.isArray(entries) ? entries : [], BUILTIN_APPS, existsSync);
}

async function foregroundImageName(): Promise<string | null> {
  const output = await runPowerShellScript(foregroundProcessScriptPath());
  return typeof output === "string" && output.trim() !== "" ? output.trim() : null;
}

/** The worker waits 150 s for an edit (EDIT_FILE_TIMEOUT_S), so close first. */
const EDIT_CONFIRM_MS = 120_000;

/**
 * Native confirmation for an `edit_file` proposal: names the file (basename
 * only) and the size of the change. `["Discard", "Apply edits"]`, default
 * Discard (button index 0). Returns true only on "Apply edits".
 */
async function confirmEditFile(
  bar: BrowserWindow,
  summary: { basename: string; oldLines: number; newLines: number },
  signal: AbortSignal,
): Promise<boolean> {
  // Closed as Discard on Stop, a new task or session end, and after
  // EDIT_CONFIRM_MS so it never outlives the worker's wait for the answer.
  const closeOn = AbortSignal.any([signal, AbortSignal.timeout(EDIT_CONFIRM_MS)]);
  const { response } = await dialog.showMessageBox(bar, {
    type: "question",
    message: `Edit "${summary.basename}"?`,
    detail:
      `Old: ${summary.oldLines} line(s), new: ${summary.newLines} line(s).` +
      ` Apply edits to write the replacement, or Discard to leave the file untouched.`,
    buttons: ["Discard", "Apply edits"],
    defaultId: 0,
    cancelId: 0,
    signal: closeOn,
  });
  if (closeOn.aborted) return false;
  return response === 1;
}

let desktopDrawing: DesktopDrawing | null = null;
/** The bridge hands over a drawing at once, so only the active task and a pause can refuse it. */
const NOT_STOPPED = new AbortController().signal;

function getDesktopDrawing(): DesktopDrawing {
  if (desktopDrawing) return desktopDrawing;
  const overlay: DesktopOverlay = new DesktopOverlay({
    displays: overlayDisplays,
    createWindow: (display) =>
      createOverlayWindow(display, {
        preload: path.join(DIST, "preload", "overlay.js"),
        page: path.join(DIST, "overlay", "overlay.html"),
      }),
    visible: (on) => {
      if (on) {
        // Best effort: another app may already own the shortcut. Stop still clears.
        globalShortcut.register(CLEAR_DRAWING_KEY, () => overlay.clear());
      } else {
        globalShortcut.unregister(CLEAR_DRAWING_KEY);
      }
    },
    log: (line) => console.error(`[bitbot] ${line}`),
  });
  desktopDrawing = new DesktopDrawing({
    overlay,
    frameDisplays,
    overlayDisplays,
    now: () => Date.now(),
    enabled: DESKTOP_DRAW,
  });
  const changed = () => desktopDrawing?.displaysChanged();
  screen.on("display-added", changed);
  screen.on("display-removed", changed);
  screen.on("display-metrics-changed", changed);
  app.on("will-quit", () => {
    desktopDrawing?.clear();
    globalShortcut.unregister(CLEAR_DRAWING_KEY);
  });
  return desktopDrawing;
}

function timingProvider() {
  const { kind, model: ollamaModel } = sessions.live;
  const model =
    kind === "ollama"
      ? ollamaModel
      : kind === "gemini_live"
        ? process.env.BITBOT_LIVE_MODEL
        : undefined;
  return { session: kind, ...(model ? { model } : {}) };
}

function createTimingLog(): TimingLog {
  return new TimingLog(process.env.BITBOT_TIMING_LOG, {
    machine: {
      platform: process.platform,
      release: release(),
      arch: process.arch,
      cpus: cpus().length,
      node: process.versions.node,
      electron: process.versions.electron,
    },
    network: process.env.BITBOT_TIMING_NETWORK ?? "unknown",
    provider: timingProvider(),
  });
}

interface BridgeHandle {
  bridge: WorkerBridge;
  /** The user took over: end work in flight and forget every screen read. */
  cancelActions: () => void;
  /** For the dispatch gate: whether this task may act now. */
  mayAct: (taskId: string, kind: string) => boolean;
  share: ScreenShare;
  setScreenPaused(paused: boolean): void;
  clearAudioQueue(): void;
  sendMediaState(): void;
  /** Remove the drawing and the pointer: what they were drawn over has changed. */
  clearOverlays(): void;
  cost: CostMeter;
  playbackPending(): boolean;
  acknowledgePlaybackFlush(): void;
}

function createBridge(
  bar: BrowserWindow,
  validators: Contracts,
  shareTarget: () => ScreenSharing,
  sessionEnded: () => void,
  getScreenState: () => ScreenState,
  setScreenState: (status: ScreenShareStatus) => void,
  isScreenPaused: () => boolean,
  setScreenPausedFlag: (paused: boolean) => void,
  mic: MicSession,
  consent: () => Consent,
  canClick: () => boolean,
  timingLog: TimingLog,
  memory: MemoryService,
  limitUsd: number | null,
  screenTools: ScreenToolsHandler,
  closeBrowser: () => void,
  connectors: () => ConnectorService | null,
  gate: DispatchGate,
  resolveApp: (app: string) => Promise<string | null>,
  takeover: Takeover,
  review: RequestReview,
): BridgeHandle {
  const send = (channel: string, value: unknown) => {
    if (!bar.isDestroyed()) bar.webContents.send(channel, value);
  };
  const log = (line: string) =>
    console.error(`[bitbot] ${redactSecrets(line, [keyStore?.get(), shellKey()])}`);

  // Stop from any app while a task runs or its speech still plays: a global
  // shortcut, and on Windows a double Escape seen system-wide. Both use the
  // bar's Stop path (#98).
  const stopKeys = new StopKeys({
    stop: () => bridge.stopTask(),
    register: (key, callback) => globalShortcut.register(key, callback),
    unregister: (key) => globalShortcut.unregister(key),
    escapeWatch:
      process.platform === "win32"
        ? windowsEscapeWatch({ log: (line) => console.error(`[bitbot] ${line}`) })
        : undefined,
    log: (line) => console.error(`[bitbot] ${line}`),
  });

  // Barge-in and spoken Stop are decided here, not by the model or the network (#97).
  const voice = new VoiceControl({
    silence: () => bridge.silenceSpeech(),
    stop: () => bridge.stopTask(),
    spoken: (speech) => fastPath?.spoken(speech),
    record: (event) => timingLog.record(event),
  });
  const fastPath = FAST_PATH
    ? new FastPath({
        openApp: ({ app: name, ...request }) =>
          screenTools({ ...request, type: "open_app", payload: { app: name } }),
        currentTask: () => bridge.activeTask,
        resolveApp,
        onBusy: (busy) => {
          fastOpening = busy;
          stopKeys.setActive(busy || lastState === "working");
          sendState();
        },
        micLive: () => mic.state === "live",
        speechEndMs: () => voice.speechEndMs,
        record: (event) => timingLog.record(event),
      })
    : null;

  let playbackPending = false;
  const sendSpeechAudio = (event: SpeechAudioEvent) => {
    if (event.kind === "chunk") {
      playbackPending = true;
      // 16-bit mono PCM: keep Stop reachable until this chunk has played.
      const durationMs = (event.pcm.byteLength / 2 / SPEECH_SAMPLE_RATE) * 1000;
      stopKeys.speaking(durationMs);
      voice.playing(durationMs);
    } else {
      stopKeys.speechFlushed();
      voice.playbackFlushed();
    }
    send(EVENTS.speechAudio, event);
  };
  const flushSpeech = () => sendSpeechAudio({ kind: "flush" });

  // The media channel for the current session. Its port and token stay in main.
  let media: MediaClient | null = null;
  let lastState: BridgeState = "idle";
  // Opening an app from the user's words is work too, before any task has it:
  // the bar offers Stop, and the Stop keys are armed.
  let fastOpening = false;
  const sendState = () =>
    send(EVENTS.state, fastOpening && lastState === "listening" ? "working" : lastState);

  const sendMediaState = () => {
    bridge.sendMediaState({
      mic: mic.state,
      screen: getScreenState(),
      timing: timingLog.enabled,
    });
  };
  // Every frame passes the privacy guard before and after it is taken (#44).
  const share: ScreenShare = new ScreenShare({
    capture: captureWindowsScreen,
    observe: (windowId) => foreground.observe(windowId),
    blockList: () => blockListStore?.entries() ?? null,
    record: (metadata) => {
      getDesktopDrawing().recordFrame(metadata.frame_id, metadata.displays);
      desktopControl?.recordFrame(metadata.frame_id, metadata.displays);
      timingLog.record({
        domain: "desktop",
        tsMs: metadata.captured_at_ms,
        stage: "frame_capture",
        frameId: metadata.frame_id,
        media: "frame",
      });
    },
    send: (metadata, jpeg) => {
      const client = media;
      if (!client) return false;
      return bridge.sendFrame(metadata, () => client.sendFrame(metadata.frame_id, jpeg));
    },
    discardPending: () => {
      media?.clearPendingFrame();
    },
    guarded: () => {
      screenActions?.cancel();
      desktopControl?.clear();
    },
    status: (status) => {
      const changed = status.state !== getScreenState();
      setScreenState(status);
      // Before the next frame, so the worker accepts it; and at once on a pause.
      if (changed) sendMediaState();
    },
    released: () => foreground.close(),
    failed: () => bridge.captureFailed(),
  });
  const startDesktopCapture = () => {
    if (shareTarget() && consent().screen && !isScreenPaused()) share.start();
  };
  const closeMedia = () => {
    closeBrowser();
    mic.disconnect();
    flushSpeech();
    screenActions?.cancel();
    desktopControl?.clear();
    setScreenPausedFlag(false);
    const client = media;
    media = null; // first, so a close we asked for is never reported as lost
    client?.close();
    share.stop("off");
  };
  /** The session is over, so screen consent goes with it: the next one asks again (#43). */
  const endMedia = () => {
    closeMedia();
    share.revoke();
  };
  const setScreenPaused = (paused: boolean) => {
    const active = bridge.state === "listening" || bridge.state === "working";
    if (!active) return;
    if (paused) {
      if (getScreenState() === "off") return;
      setScreenPausedFlag(true);
      closeBrowser();
      // A read or click already under way stops, and no earlier read can be used.
      screenActions?.cancel();
      desktopControl?.clear();
      share.stop("paused");
      return;
    }
    if (!consent().screen || !shareTarget() || !media?.connected) return;
    setScreenPausedFlag(false);
    startDesktopCapture();
  };
  // The channel went away without main closing it: the session cannot go on.
  const mediaGone = (client: MediaClient) => {
    if (media !== client) return;
    bridge.mediaLost();
  };
  const openMedia = (port: number, token: string) => {
    closeMedia();
    const client = new MediaClient({
      port,
      token,
      canPlay: (taskId) => bridge.canPlay(taskId),
      events: {
        audio: (_taskId, pcm) => sendSpeechAudio({ kind: "chunk", pcm }),
        drop: (info) => {
          if (info.kind === "audio") {
            timingLog.record({
              domain: "desktop",
              tsMs: performance.now(),
              stage: "audio_dropped",
              media: "audio",
              queueDepth: info.queueDepth,
              droppedAudio: client.dropped.micAudio,
            });
          } else {
            timingLog.record({
              domain: "desktop",
              tsMs: performance.now(),
              stage: "frame_dropped",
              media: "frame",
              queueDepth: info.queueDepth,
              droppedFrames: client.dropped.frames,
            });
          }
          const notice: MediaNotice = {
            event: info.kind === "audio" ? "audio_dropped" : "frame_dropped",
            count: info.count,
            reason: info.reason,
          };
          send(EVENTS.mediaNotice, notice);
        },
        lost: () => mediaGone(client),
        log,
      },
    });
    media = client;
    // connect() logs why it failed; a failure main did not cause ends the session.
    client.connect().then(
      () => {
        if (media !== client) return;
        mic.connect((pcm) => {
          if (smokeMicOn()) measureSmokeChunk(pcm);
          voice.micChunk(pcm);
          return client.sendAudio(pcm);
        });
        // Windows says up front when its privacy setting blocks the mic. The smoke
        // test's fake microphone does not go through Windows (CI reports "denied").
        if (
          !smokeMicOn() &&
          mic.allowed &&
          process.platform !== "linux" &&
          systemPreferences.getMediaAccessStatus("microphone") === "denied"
        ) {
          mic.fail();
          send(EVENTS.error, {
            code: "mic_unavailable",
            message: MIC_ERROR.blocked,
            recoverable: true,
          });
        }
        startDesktopCapture();
        sendMediaState();
      },
      () => mediaGone(client),
    );
  };
  bar.once("closed", endMedia);

  // Main prices the worker's reported token counts and ends the session when
  // their estimated cost crosses the threshold. This is not a billing cap.
  const cost: CostMeter = new CostMeter({
    pricing: PRICING,
    limitUsd,
    onChange: (status) => send(EVENTS.cost, status),
    onLimit: (status) => {
      const limit = formatUsd(status.limitUsd!);
      log(`estimated spend reached the session threshold of ${limit}`);
      send(EVENTS.error, {
        code: "spend_limit",
        message: `BitBot is ending this session because reported usage reached its estimate limit of ${limit}. This is not a billing cap; check your provider billing page. Start a new session to continue.`,
        recoverable: true,
      });
      void bridge.shutdown();
    },
  });
  const worker = () =>
    workerCommand(
      REPO_ROOT,
      process.env,
      process.platform,
      app.isPackaged ? process.resourcesPath : undefined,
      sessions.live,
    );
  // Main owns the gate: a proposal is checked against the active task, a fresh
  // read and consent before the real pointer moves.
  const screenActions: ScreenActions | null = DESKTOP_ACTIONS
    ? new ScreenActions({
        reader: new UiaReader(),
        driver: new PowerShellActionDriver(undefined, undefined, () => pointerSpeed().value),
        pointer: desktopPointer(),
        enabled: () => share.clear && !isScreenPaused(),
        canClick: () => canClick() && !desktopControl?.busy,
        gate,
        review,
        // Answering in the bar put it in front of the app the click is for.
        refocus: windowsDesktopFocus,
        timing: timingLog,
      })
    : null;
  const desktopControl: DesktopControl | null =
    DESKTOP_ACTIONS && process.env.BITBOT_GENERAL_DESKTOP === "1"
      ? new DesktopControl({
          allowed: () => share.clear && !isScreenPaused() && canClick() && !screenActions?.isBusy,
          gate,
          displays: frameDisplays,
          context: windowsDesktopContext,
          restore: windowsDesktopFocus,
          check: async (...args) =>
            // Looked at again here: this runs last before anything is dispatched.
            (await share.refusal()) ? null : windowsDesktopCheck(...args),
          dispatch: windowsDesktopDispatch,
          confirm: async (target, action, points, signal, proof) => {
            const hits = (JSON.parse(proof) as { type: string; name: string }[]).map(
              ({ type, name }) => ({
                type,
                name: name
                  .slice(0, 120)
                  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " "),
              }),
            );
            const closeOn = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
            const { response } = await takeover.answering(() =>
              dialog.showMessageBox({
                type: "question",
                message: "Allow this desktop action?",
                detail: `Foreground application: ${JSON.stringify(target.processName)}\nOperation: ${JSON.stringify(action)}\nScreen points: ${JSON.stringify(points)}\nResolved controls: ${JSON.stringify(hits)}\nApprove only if you expect this action.`,
                buttons: ["Refuse", "Allow once"],
                defaultId: 0,
                cancelId: 0,
                signal: closeOn,
              }),
            );
            return !closeOn.aborted && response === 1;
          },
        })
      : null;
  if (screenActions) {
    const clearPointer = () => {
      screenActions.clearPointer();
      desktopControl?.clear();
    };
    screen.on("display-added", clearPointer);
    screen.on("display-removed", clearPointer);
    screen.on("display-metrics-changed", clearPointer);
    bar.once("closed", () => {
      screen.removeListener("display-added", clearPointer);
      screen.removeListener("display-removed", clearPointer);
      screen.removeListener("display-metrics-changed", clearPointer);
    });
  }
  // One bridge serves every session. The getters are read at each start and
  // failure, so they follow the session being run.
  const bridge: WorkerBridge = new WorkerBridge({
    get command() {
      return worker().command;
    },
    get args() {
      return worker().args;
    },
    get cwd() {
      return worker().cwd;
    },
    env: () =>
      workerEnv(process.env, isGemini() ? (keyStore?.get() ?? null) : null, sessions.live.kind),
    get failureHint() {
      return sessionFailureHint(sessions.live);
    },
    startFailureMessage: app.isPackaged ? INSTALLED_START_FAILURE : undefined,
    contracts: validators,
    get requireMedia() {
      return shareTarget() !== null || isGemini();
    },
    canAcceptVoiceTurn: () => mic.state === "live",
    timing: timingLog,
    ...(screenActions
      ? { screen: watchedHooks(guardScreenHooks(screenActions, share), takeover) }
      : {}),
    screenTools: async (req) => {
      if (req.type === "open_app" && fastPath)
        return fastPath.modelOpenApp(String(req.payload.app), () => screenTools(req));
      if (req.type !== "desktop_action") return screenTools(req);
      const control = desktopControl;
      if (!control) return { ok: false, detail: "Visual desktop control is disabled." };
      const detail = share.positionRefusal() ?? (await share.refusal());
      if (detail) return { ok: false, detail };
      return takeover.during<ScreenToolResult>(
        () =>
          control.invoke(
            req.taskId,
            req.payload.based_on_frame_id,
            req.payload.snapshot_id,
            req.payload.action,
            req.signal,
          ),
        NOT_WATCHED,
      );
    },
    memory: {
      context: () => memory.context(),
      recall: (query) => memory.recall(query),
      saveRecap: (proposal) => memory.saveRecap(proposal),
    },
    connectors: connectorHooks(connectors, isGemini),
    events: {
      state: (state) => {
        const wasStarting = lastState === "starting";
        lastState = state;
        takeover.setWorking(state === "working");
        stopKeys.setActive(state === "working" || fastOpening);
        // The media channel lives only as long as the session.
        if (state === "idle" || state === "error") {
          endMedia();
          sessionEnded();
        }
        sendState();
        if (state === "listening" && wasStarting) sendMediaState();
      },
      heard: (speech) => voice.heard(speech),
      taskChanged: (change, taskId) => {
        voice.taskChanged(change);
        fastPath?.taskChanged(change, taskId);
      },
      transcript: (event) => send(EVENTS.transcript, event),
      speech: (event) => send(EVENTS.speech, event),
      diagram: (event) => {
        // Draw on the desktop first, on the monitor the bar is on; if that is
        // off or fails, fall back to the bar's own canvas.
        const barDisplay = bar.isDestroyed()
          ? undefined
          : String(screen.getDisplayMatching(bar.getBounds()).id);
        const allowed =
          gate.check(
            {
              kind: "diagram_proposal",
              taskId: event.taskId,
              permitted: getDesktopDrawing().enabled && !share.guarded,
            },
            NOT_STOPPED,
          ).decision === "allow";
        const onDesktop = allowed && getDesktopDrawing().showDiagram(event.diagram, barDisplay);
        send(EVENTS.diagram, { ...event, onDesktop });
      },
      draw: (request) => {
        const detail = share.positionRefusal();
        if (detail) return { ok: false, detail };
        const verdict = gate.check(
          { kind: "draw_on_screen", taskId: request.taskId, permitted: true },
          NOT_STOPPED,
        );
        return verdict.decision === "allow"
          ? getDesktopDrawing().draw(request)
          : { ok: false, detail: refusalFor(verdict).detail };
      },
      clearDrawing: () => {
        desktopDrawing?.clear();
        screenActions?.clearPointer();
      },
      mediaStatus: (notice) => send(EVENTS.mediaNotice, notice),
      error: (error) => send(EVENTS.error, error),
      usage: ({ inputTokens, outputTokens }) => {
        if (isGemini()) cost.addUsage(inputTokens, outputTokens);
      },
      completed: () => {
        if (isGemini()) cost.taskCompleted();
        share.refresh();
      },
      ending: () => {
        stopKeys.disarm();
        desktopDrawing?.clear();
        screenActions?.clearPointer();
        endMedia();
      },
      // Never sent to the renderer: the token is a session secret.
      media: ({ port, token }) => openMedia(port, token),
      flush: flushSpeech,
      log,
    },
  });
  return {
    bridge,
    // An app the user asked for by voice can open before any task runs.
    mayAct: (taskId, kind) =>
      bridge.mayAct(taskId, kind) || (kind === "open_app" && !!fastPath?.owns(taskId)),
    share,
    setScreenPaused,
    clearAudioQueue: () => {
      // Called when the mic is muted or fails.
      voice.micStopped();
      fastPath?.micStopped();
      media?.clearAudioQueue();
    },
    sendMediaState,
    cancelActions: () => {
      fastPath?.micStopped();
      screenActions?.cancel();
      desktopControl?.clear();
      desktopDrawing?.clear();
    },
    clearOverlays: () => {
      desktopDrawing?.clear();
      screenActions?.clearPointer();
    },
    cost,
    playbackPending: () => playbackPending,
    acknowledgePlaybackFlush: () => {
      // Only a shutdown or error flush can make this session eligible for hiding.
      if (bridge.state === "idle" || bridge.state === "error") playbackPending = false;
    },
  };
}

function registerIpc(
  bar: BrowserWindow,
  mic: MicSession,
  timingLog: TimingLog,
  memory: MemoryService,
): { bridge: () => WorkerBridge | null; canHide: () => boolean } {
  let handle: BridgeHandle | null = null;
  let starting: Promise<void> | null = null;
  let startCancel: AbortController | null = null;
  let keepForeground = false;
  let consent: Consent = { screen: false, mic: false };
  // The actions grant (#31) lasts for one session and is never saved.
  let actionsConsent = false;
  let clickConsent = false;
  let browserConsent = false;
  let workspaceRoot: string | null = null;
  let screenPaused = false;
  let screenShare: ScreenShareStatus = { state: "off" };
  const screenStatus = (): ScreenStatus => ({ ...screenShare, to: destination() });
  const setScreenState = (status: ScreenShareStatus) => {
    if (
      screenShare.state === status.state &&
      screenShare.reason === status.reason &&
      screenShare.window === status.window
    )
      return;
    screenShare = status;
    if (bar.isDestroyed()) return;
    bar.webContents.send(EVENTS.screen, screenStatus());
  };
  // The status lines name where the mic and screen go, which follows the session.
  const publishDestinations = () => {
    if (bar.isDestroyed()) return;
    bar.webContents.send(EVENTS.screen, screenStatus());
    bar.webContents.send(EVENTS.mic, { state: mic.state, to: destination() });
  };
  const sessionEnded = () => {
    reviews.invalidate();
    takeover.reset();
    sessions.end();
    publishDestinations();
  };
  // Every action passes this gate right before it is dispatched, and its result
  // goes to the on-device action log (#36, #99).
  const actionLog = new ActionLog({
    file: path.join(app.getPath("userData"), "action-log.ndjson"),
    log: (line) => console.error(`[bitbot] ${line}`),
  });
  const preferences = new Preferences(path.join(app.getPath("userData"), "preferences.json"));
  const gate = new DispatchGate({
    dryRun: () => preferences.get("dryRun"),
    isActive: (taskId, kind) => handle?.mayAct(taskId, kind) ?? false,
    targetChanged: () => handle?.clearOverlays(),
    log: actionLog,
  });
  // Risky actions wait for the user's answer in the bar (#39), and the user's
  // own mouse or keyboard stops BitBot until they press Resume (#38).
  const sendControl = () => {
    if (!bar.isDestroyed()) bar.webContents.send(EVENTS.control, controlStatus());
  };
  const controlStatus = (): ControlStatus => ({
    review: reviews.view,
    takenOver: takeover.active,
    dryRun: preferences.get("dryRun"),
  });
  const reviews: ReviewDesk = new ReviewDesk({
    show: (view) => {
      // Nobody could read a review in a closed bar, so it does not open.
      if (bar.isDestroyed()) throw new Error("The bar is closed");
      if (view) {
        if (bar.isMinimized()) bar.restore();
        bar.showInactive();
      }
      sendControl();
    },
    notify: (taskId, review) => handle?.bridge.sendReviewRequired(taskId, review) ?? false,
  });
  let pausedBefore = false;
  const takeover: Takeover = new Takeover({
    pause: () => gate.pause(),
    cancel: () => {
      reviews.invalidate();
      handle?.cancelActions();
      void browserTools.close();
    },
    stopFrames: () => {
      pausedBefore = screenPaused;
      handle?.setScreenPaused(true);
    },
    startFrames: () => {
      if (!pausedBefore) handle?.setScreenPaused(false);
    },
    unpause: () => gate.resume(),
    notify: (source) =>
      void (source ? handle?.bridge.sendTakeover(source) : handle?.bridge.sendResume()),
    changed: sendControl,
    watch: process.platform === "win32" ? windowsTakeoverWatch() : undefined,
    log: (line) => console.error(`[bitbot] ${line}`),
  });
  const askReview: RequestReview = (request, signal) =>
    takeover.answering(() => reviews.request(request, signal));
  const windowPicker = new WindowPicker({
    sources: () =>
      desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } }),
    own: () => BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId()),
  });
  const launcher = new AppLauncher({
    listApps: listInstalledApps,
    spawn,
    foregroundImage: foregroundImageName,
    timeoutMs: 5000,
  });
  const editor = new FileEditor({
    workspaceRoot: () => workspaceRoot,
    confirm: (summary, signal) => takeover.answering(() => confirmEditFile(bar, summary, signal)),
    timing: timingLog,
    now: () => performance.now(),
  });
  const screenTools = new ScreenTools({
    timing: timingLog,
    now: () => performance.now(),
    canActions: () => actionsConsent,
    launcher,
    editor,
    gate,
    review: askReview,
  });
  const browserTools = new BrowserTools({
    allowed: () => browserConsent && screenShare.state === "active" && !screenPaused,
    launch: launchBrowser,
    gate,
    confirm: async (action, signal, description) => {
      const closeOn = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const { response } = await takeover.answering(() =>
        dialog.showMessageBox(bar, {
          type: "question",
          message: "Allow this browser action?",
          detail: description + "\n" + JSON.stringify(action),
          buttons: ["Cancel", "Allow once"],
          defaultId: 0,
          cancelId: 0,
          signal: closeOn,
        }),
      );
      return response === 1 && !closeOn.aborted && !bar.isDestroyed();
    },
  });
  const screenToolsHandler: ScreenToolsHandler = (req) => {
    const p = req.payload;
    if (req.type === "browser_navigate")
      return browserTools.navigate(p.url, req.signal, req.taskId);
    if (req.type === "browser_read_page") return browserTools.read(req.signal);
    if (req.type === "browser_action")
      return takeover.during<ScreenToolResult>(
        () => browserTools.action(p.action, req.signal, p.snapshot_id, req.taskId),
        NOT_WATCHED,
      );
    if (req.type === "open_app") {
      // Opening an app does not use the mouse or keyboard, so the user may keep using them.
      return screenTools.openApp(
        typeof p.app === "string" ? p.app : "",
        req.isCurrentTask,
        req.signal,
        req.taskId,
        typeof p.call_id === "string" ? p.call_id : null,
      );
    }
    return screenTools.editFile(
      typeof p.path === "string" ? p.path : "",
      typeof p.content === "string" ? p.content : "",
      req.isCurrentTask,
      req.signal,
      req.taskId,
    );
  };
  // Only the bar's own page may call these.
  const fromBar = (event: IpcMainInvokeEvent) =>
    !bar.isDestroyed() && event.sender === bar.webContents;

  const confirm = async (prompt: { message: string; detail: string; buttons: string[] }) => {
    const { response } = await dialog.showMessageBox(bar, {
      type: "question",
      message: prompt.message,
      detail: prompt.detail,
      buttons: prompt.buttons,
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1 && !bar.isDestroyed();
  };

  // Connectors (#41, #49, #50): off until the user connects one in the bar.
  let connectors: ConnectorService | null = null;
  let loadingConnectors: Promise<ConnectorService> | null = null;
  const loadConnectors = () =>
    (loadingConnectors ??= import("@bitbot/integrations").then(
      (integrations) =>
        (connectors = new ConnectorService({
          integrations,
          store: new ConnectorStore(
            path.join(app.getPath("userData"), "connectors.bin"),
            safeStorageCipher(safeStorage),
          ),
          review: connectorReview({
            gate,
            request: askReview,
            account: (id) =>
              connectors?.status().find((c) => c.id === id) ?? { title: id, account: null },
          }),
          openExternal: (url) => shell.openExternal(url),
          changed: () => {
            handle?.bridge.sendConnectorTools();
            if (!bar.isDestroyed()) bar.webContents.send(EVENTS.connectors, connectors?.status());
          },
          log: (line) => console.error(`[bitbot] ${line}`),
        })),
      (err: unknown) => {
        loadingConnectors = null;
        throw err;
      },
    ));
  app.once("will-quit", () => void connectors?.shutdown());
  registerConnectorIpc<IpcMainInvokeEvent>({
    ipcMain,
    fromBar,
    confirm,
    pickFolder: async () => {
      const { filePaths, canceled } = await dialog.showOpenDialog(bar, {
        properties: ["openDirectory"],
      });
      return canceled || bar.isDestroyed() ? null : (filePaths[0] ?? null);
    },
    service: loadConnectors,
  });

  ipcMain.handle(CHANNELS.setBarView, (event, view: unknown) => {
    if (!fromBar(event) || !isBarView(view) || bar.isMaximized() || bar.isFullScreen()) return;
    const current = bar.getBounds();
    const area = screen.getDisplayMatching(current).workArea;
    const minimum = barBounds(area, "compact");
    bar.setMinimumSize(minimum.width, minimum.height);
    bar.setBounds(barBounds(area, view, current));
  });
  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron ?? "",
    platform: process.platform,
  }));
  const reportStart = (message: string) =>
    bar.webContents.send(EVENTS.error, { code: "session_failed", message, recoverable: true });
  const startSession = async (signal: AbortSignal) => {
    if (handle && handle.bridge.state !== "idle" && handle.bridge.state !== "error") return;
    // What the user is asked about is what runs, whatever changes meanwhile.
    const chosen = sessions.selected;
    const gemini = chosen.kind === "gemini_live";
    if (gemini && !hasApiKey()) {
      if (!bar.isDestroyed()) {
        bar.webContents.send(EVENTS.error, {
          code: "api_key_missing",
          message: KEY_MISSING_TEXT,
          recoverable: true,
        });
      }
      return;
    }
    // Reject invalid paid-session settings before consent, starting the worker
    // or opening media. The local fake session never has a provider spend limit.
    let limitUsd: number | null;
    try {
      limitUsd = parseSpendLimit(process.env.BITBOT_SESSION_LIMIT_USD, gemini);
    } catch (err) {
      const message = (err as Error).message;
      console.error(`[bitbot] ${message}`);
      if (!bar.isDestroyed()) {
        bar.webContents.send(EVENTS.error, {
          code: "session_failed",
          message: `${message} Restart BitBot after fixing the setting. No Gemini Live session was started.`,
          recoverable: false,
        });
      }
      return;
    }
    const offline = chosen.kind === "ollama";
    const target = screenShareTarget(chosen.kind);
    // Looking the window up can take seconds. Say so, and let End cancel it.
    if (target && windowPicker.chosen) bar.webContents.send(EVENTS.state, "starting");
    const asked = await askToShare({
      target,
      picked: windowPicker.chosen,
      gemini,
      offline,
      memory: memory.enabled,
      silent: { screen: false, mic: !gemini && !offline && smokeMicOn() },
      signal,
      identify: (id) => identifyWindow(id, (windowId) => foreground.observe(windowId)),
      ask: async (prompt) => {
        if (bar.isDestroyed()) return 0;
        const { response } = await dialog.showMessageBox(bar, {
          type: "question",
          message: prompt.message,
          detail: prompt.detail,
          buttons: prompt.buttons,
          defaultId: 0,
          cancelId: 0,
        });
        return response;
      },
    });
    if (bar.isDestroyed()) return;
    if (!asked.ok) {
      if (asked.reason === "window_gone")
        reportStart(
          "The window you chose to share is closed or could not be checked, so no session was started. Choose what to share again.",
        );
      if (asked.reason === "lookup_timeout") {
        // The host keeps starting, so the next try is quicker.
        keepForeground = true;
        reportStart(
          "Windows took too long to check the window you chose, so no session was started. Try again in a minute, or choose what to share again.",
        );
      }
      return;
    }
    let answer = asked.consent;
    const sharedWindow = asked.window;
    try {
      const validators = await loadContracts();
      if (bar.isDestroyed()) return;
      handle ??= createBridge(
        bar,
        validators,
        screenShareTarget,
        sessionEnded,
        () => screenShare.state,
        setScreenState,
        () => screenPaused,
        (paused) => {
          screenPaused = paused;
        },
        mic,
        () => consent,
        () => clickConsent,
        timingLog,
        memory,
        limitUsd,
        screenToolsHandler,
        () => {
          void browserTools.close();
        },
        () => connectors,
        gate,
        async (name) => {
          if (!actionsConsent) return null;
          const found = await launcher.resolve(name);
          return found.kind === "one" ? found.app.targetPath.toLowerCase() : null;
        },
        takeover,
        askReview,
      );
    } catch (err) {
      console.error(`[bitbot] could not load the message contract: ${(err as Error).message}`);
      if (bar.isDestroyed()) return;
      bar.webContents.send(EVENTS.error, {
        code: "session_failed",
        message: "BitBot could not load its message checks, so no session was started.",
        recoverable: false,
      });
      return;
    }
    if (handle.bridge.state === "error") await handle.bridge.shutdown();
    if (bar.isDestroyed()) return;
    let grant = { actionsConsent: false, workspaceRoot: null as string | null };
    if (asksForActions(chosen.kind)) {
      const asked = await askActions(actionsPrompt(), {
        showMessageBox: (options) => dialog.showMessageBox(bar, options),
        showOpenDialog: (options) => dialog.showOpenDialog(bar, options),
      });
      if (!asked || bar.isDestroyed()) return;
      grant = asked;
    }
    clickConsent =
      DESKTOP_ACTIONS &&
      answer.screen &&
      grant.actionsConsent &&
      (await confirm(
        process.env.BITBOT_GENERAL_DESKTOP === "1"
          ? {
              ...desktopClickPrompt(),
              detail:
                desktopClickPrompt().detail +
                " The visual desktop preview also proposes foreground-app mouse, limited keyboard, slider and window actions. Every visual operation requires a separate confirmation.",
            }
          : desktopClickPrompt(),
      ));
    if (bar.isDestroyed()) return;
    browserConsent =
      process.env.BITBOT_BROWSER_TOOLS === "1" &&
      answer.screen &&
      grant.actionsConsent &&
      (await confirm({
        message: "Allow BitBot's separate browser for this session?",
        detail:
          "BitBot may navigate to web pages, read visible page content and propose clicks, text entry, scrolling and tab actions in a new isolated browser. Each interactive action requires approval. Your personal browser profile is not connected.",
        buttons: ["Keep browser tools off", "Allow isolated browser"],
      }));
    if (bar.isDestroyed() || signal.aborted) return;
    actionsConsent = grant.actionsConsent;
    workspaceRoot = grant.workspaceRoot;
    screenTools.resetLaunchCount();
    consent = answer;
    screenPaused = false;
    reviews.invalidate();
    takeover.reset();
    gate.resume();
    sessions.begin(chosen);
    timingLog.setProvider(timingProvider());
    publishDestinations();
    handle.cost.reset(limitUsd);
    if (answer.screen) handle.share.grant(sharedWindow);
    mic.begin(answer.mic);
    handle.bridge.start();
  };
  ipcMain.handle(CHANNELS.apiKeyStatus, (event): ApiKeyStatus => ({
    required: sessions.selected.kind === "gemini_live",
    configured: fromBar(event) && hasApiKey(),
  }));
  ipcMain.handle(CHANNELS.sessionChoice, (event): SessionChoiceStatus =>
    fromBar(event) ? sessions.status() : { selected: "fake", ollamaModel: "", locked: true },
  );
  ipcMain.handle(
    CHANNELS.setSessionChoice,
    (event, kind: unknown, model: unknown): SetSessionResult => {
      if (!fromBar(event)) return { ok: false, reason: "BitBot could not change the session." };
      const result = sessions.choose(kind, model);
      if (result.ok) publishDestinations();
      return result;
    },
  );
  ipcMain.handle(CHANNELS.setApiKey, (event, key: unknown): SetApiKeyResult => {
    if (!fromBar(event) || !keyStore)
      return { ok: false, reason: "BitBot could not save the key." };
    // A running worker keeps the key it started with; the new one applies to the next session.
    return keyStore.set(key);
  });
  ipcMain.handle(CHANNELS.removeApiKey, (event) => {
    if (fromBar(event)) keyStore?.remove();
  });
  ipcMain.handle(CHANNELS.blockList, (event): BlockList => {
    const entries = fromBar(event) ? blockListStore?.entries() : [];
    return entries ? [...entries] : null;
  });
  ipcMain.handle(CHANNELS.setBlockList, (event, entries: unknown): SetBlockListResult => {
    if (!fromBar(event) || !blockListStore)
      return { ok: false, reason: "BitBot could not save the block list." };
    // The next check, before the next frame, uses the new list.
    return blockListStore.set(entries);
  });
  // What is shared is fixed once a session starts, so its consent stays true.
  const sessionOpen = () =>
    starting !== null ||
    (handle !== null && handle.bridge.state !== "idle" && handle.bridge.state !== "error");
  /** Follows the session kind chosen for the next session: the demo shares nothing. */
  const canShare = () => screenShareTarget(sessions.selected.kind) !== null;
  const windowShare = (): WindowShareStatus => ({
    available: canShare(),
    chosen: canShare() ? windowPicker.chosen : null,
  });
  ipcMain.handle(CHANNELS.windowShare, (event): WindowShareStatus =>
    fromBar(event) ? windowShare() : { available: false, chosen: null },
  );
  ipcMain.handle(CHANNELS.shareableWindows, async (event): Promise<ShareableWindow[]> => {
    if (!fromBar(event) || !canShare() || sessionOpen()) return [];
    return windowPicker.list();
  });
  ipcMain.handle(CHANNELS.chooseWindow, (event, id: unknown): WindowShareStatus => {
    if (!fromBar(event)) return { available: false, chosen: null };
    if (canShare() && !sessionOpen()) windowPicker.choose(id);
    return windowShare();
  });
  ipcMain.handle(CHANNELS.startSession, async (event) => {
    if (!fromBar(event)) return;
    if (!starting) {
      startCancel = new AbortController();
      keepForeground = false;
      starting = startSession(startCancel.signal).finally(() => {
        starting = null;
        if (sessionOpen()) return;
        // Asking about the chosen window started it; no session needs it now.
        if (!keepForeground) foreground.close();
        if (!bar.isDestroyed()) bar.webContents.send(EVENTS.state, handle?.bridge.state ?? "idle");
      });
    }
    await starting;
  });
  ipcMain.handle(CHANNELS.sessionState, (event): BridgeState =>
    fromBar(event) && handle ? handle.bridge.state : "idle",
  );
  ipcMain.handle(CHANNELS.costStatus, (event): CostStatus | null =>
    fromBar(event) && handle ? handle.cost.status : null,
  );
  ipcMain.handle(CHANNELS.screenStatus, (event): ScreenStatus =>
    fromBar(event) ? screenStatus() : { state: "off", to: destination() },
  );
  ipcMain.handle(CHANNELS.setScreenPaused, (event, paused: unknown) => {
    if (!fromBar(event) || typeof paused !== "boolean") return;
    // During a takeover sharing is already off, and only Resume brings it back.
    if (takeover.active) return;
    handle?.setScreenPaused(paused);
  });
  ipcMain.handle(CHANNELS.controlStatus, (event): ControlStatus =>
    fromBar(event) ? controlStatus() : { review: null, takenOver: false, dryRun: true },
  );
  // The desk compares the arguments with the open review; nothing in them is trusted.
  ipcMain.handle(
    CHANNELS.answerReview,
    (event, id: unknown, digest: unknown, approve: unknown): boolean =>
      fromBar(event) && reviews.answer(id, digest, approve),
  );
  ipcMain.handle(
    CHANNELS.holdReview,
    (event, id: unknown): boolean => fromBar(event) && reviews.hold(id),
  );
  ipcMain.handle(CHANNELS.resumeControl, (event): boolean => fromBar(event) && takeover.resume());
  ipcMain.handle(CHANNELS.actionLog, (event): ActionLogEntry[] =>
    fromBar(event) ? actionLog.list() : [],
  );
  ipcMain.handle(CHANNELS.clearActionLog, (event): boolean => fromBar(event) && actionLog.clear());
  ipcMain.handle(CHANNELS.setDryRun, (event, on: unknown): boolean => {
    if (!fromBar(event) || !preferences.set("dryRun", on)) return false;
    // An answer given now must not run what was proposed under the other setting.
    reviews.invalidate();
    sendControl();
    return true;
  });
  ipcMain.handle(
    CHANNELS.welcomeNeeded,
    (event): boolean => fromBar(event) && !preferences.get("welcomed"),
  );
  ipcMain.handle(CHANNELS.finishWelcome, (event) => {
    if (fromBar(event)) preferences.set("welcomed", true);
  });
  ipcMain.handle(CHANNELS.pointerSpeed, (event) =>
    fromBar(event) ? pointerSpeed().value : "balanced",
  );
  ipcMain.handle(
    CHANNELS.setPointerSpeed,
    (event, speed: unknown): boolean => fromBar(event) && pointerSpeed().set(speed),
  );
  ipcMain.on(CHANNELS.playbackFlushed, (event) => {
    if (!bar.isDestroyed() && event.sender === bar.webContents) {
      handle?.bridge.recordPlaybackFlushed();
      handle?.acknowledgePlaybackFlush();
    }
  });
  ipcMain.handle(CHANNELS.endSession, async (event) => {
    if (!fromBar(event)) return;
    startCancel?.abort();
    consent = { screen: false, mic: false };
    actionsConsent = false;
    clickConsent = false;
    browserConsent = false;
    void browserTools.close();
    workspaceRoot = null;
    await handle?.bridge.shutdown();
  });
  ipcMain.handle(CHANNELS.stopTask, (event) => {
    if (fromBar(event)) handle?.bridge.stopTask();
  });
  ipcMain.handle(CHANNELS.sendText, (event, text: unknown): boolean => {
    if (!fromBar(event) || !handle) return false;
    if (typeof text !== "string" || text.length > MAX_TEXT_LENGTH) return false;
    return handle.bridge.sendText(text) !== null;
  });
  ipcMain.handle(CHANNELS.micStatus, (event): MicStatus => ({
    state: fromBar(event) ? mic.state : "off",
    to: destination(),
  }));
  ipcMain.handle(CHANNELS.setMuted, (event, muted: unknown) => {
    if (!fromBar(event) || typeof muted !== "boolean") return;
    mic.setMuted(muted);
    if (muted) handle?.clearAudioQueue();
    handle?.sendMediaState();
  });
  ipcMain.handle(CHANNELS.memoryStatus, (event): MemoryStatus =>
    fromBar(event) ? memory.status() : { enabled: false, count: 0 },
  );
  ipcMain.handle(
    CHANNELS.setMemoryEnabled,
    async (event, enabled: unknown): Promise<MemoryStatus> => {
      if (!fromBar(event) || typeof enabled !== "boolean") return memory.status();
      if (enabled && !memory.enabled && !(await confirm(memoryEnablePrompt(isGemini())))) {
        return memory.status();
      }
      memory.setEnabled(enabled);
      handle?.bridge.sendMemoryContext();
      return memory.status();
    },
  );
  ipcMain.handle(CHANNELS.forgetMemory, async (event): Promise<MemoryStatus> => {
    if (!fromBar(event)) return memory.status();
    const { count } = memory.status();
    if (!(await confirm(memoryForgetPrompt(count)))) return memory.status();
    // Stop first, so the worker's live stream is idle when it drops the conversation.
    handle?.bridge.stopTask();
    memory.forgetAll();
    handle?.bridge.sendMemoryForget();
    handle?.bridge.sendMemoryContext();
    return memory.status();
  });
  ipcMain.on(CHANNELS.micAudio, (event, chunk: unknown) => {
    if (!bar.isDestroyed() && event.sender === bar.webContents) mic.accept(chunk);
  });
  ipcMain.handle(CHANNELS.micFailed, (event, reason: unknown) => {
    if (!fromBar(event) || !mic.allowed) return;
    if (reason !== "blocked" && reason !== "missing" && reason !== "ended") return;
    mic.fail();
    handle?.clearAudioQueue();
    handle?.sendMediaState();
    bar.webContents.send(EVENTS.error, {
      code: "mic_unavailable",
      message: MIC_ERROR[reason],
      recoverable: true,
    });
  });
  return {
    bridge: () => handle?.bridge ?? null,
    canHide: () =>
      mayHideBar({
        starting: starting !== null,
        playbackPending: handle?.playbackPending() ?? false,
        bridgeState: handle?.bridge.state ?? "idle",
        mic: mic.state,
        screen: screenShare.state,
      }),
  };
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
    // Electron's default menu binds Ctrl+M to Window > Minimize on Windows and
    // Linux, which would swallow the bar's Mute shortcut (ui-spec). The bar has
    // no menu of its own, and text fields keep their edit shortcuts without one.
    // macOS keeps its menu: there Minimize is Cmd+M, and Edit needs the menu.
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    let window: BrowserWindow | null = null;
    const mic = new MicSession((state) => {
      if (window && !window.isDestroyed()) {
        window.webContents.send(EVENTS.mic, { state, to: destination() });
      }
    });
    keyStore = new KeyStore(
      path.join(app.getPath("userData"), "gemini-key.bin"),
      safeStorageCipher(safeStorage),
    );
    blockListStore = new BlockListStore(
      path.join(app.getPath("userData"), "privacy-block-list.json"),
    );
    sessions = new SessionSettings({
      file: path.join(app.getPath("userData"), "session.json"),
      env: process.env,
    });
    const timingLog = createTimingLog();
    const memory = new MemoryService({
      dir: app.getPath("userData"),
      // Embeddings need the Gemini key, so only a Gemini session uses them.
      embedder: geminiOnlyEmbedder(
        new GeminiEmbedder({ getApiKey: () => keyStore?.get() ?? shellKey() ?? undefined }),
        () => sessions.lastStarted?.kind === "gemini_live",
      ),
      log: (line) => console.error(`[bitbot] ${line}`),
    });
    hardenSession(() => window, mic);
    const bar = (window = createBar());
    const ipc = registerIpc(bar, mic, timingLog, memory);
    bar.on("minimize", () => {
      if (!ipc.canHide()) toggleBarShortcut(bar, false);
    });
    const accelerator = process.platform === "darwin" ? "Control+Space" : "Control+Shift+Space";
    const releaseShortcut = registerBarShortcut(
      accelerator,
      (key, callback) => globalShortcut.register(key, callback),
      (key) => globalShortcut.unregister(key),
      () => toggleBarShortcut(bar, ipc.canHide()),
    );
    if (releaseShortcut) app.once("will-quit", releaseShortcut);
    else console.warn("[bitbot] Show/focus shortcut is unavailable; use the app window.");

    // Send shutdown to the worker and wait for it before quitting.
    let quitting = false;
    app.on("before-quit", (event) => {
      const bridge = ipc.bridge();
      if (quitting || !bridge || bridge.state === "idle") {
        pointerOverlay?.dispose();
        pointerOverlay = null;
        pointerLayout = "";
        timingLog.close();
        memory.close();
        return;
      }
      event.preventDefault();
      quitting = true;
      void bridge.shutdown().finally(() => {
        pointerOverlay?.dispose();
        pointerOverlay = null;
        pointerLayout = "";
        timingLog.close();
        memory.close();
        app.quit();
      });
    });
    app.on("second-instance", () => {
      toggleBarShortcut(bar, false);
    });
  });
  app.on("window-all-closed", () => app.quit());
}
