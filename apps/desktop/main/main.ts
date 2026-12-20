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
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from "electron";
import { execFile, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CHANNELS,
  EVENTS,
  type AppInfo,
  type BridgeState,
  type MediaNotice,
  type MicDestination,
  type MicFailure,
  type MicStatus,
  type ScreenDestination,
  type ScreenSharing,
  type ScreenState,
  type ScreenStatus,
  type SpeechAudioEvent,
} from "../shared/ipc";
import { actionsPrompt, consentPrompt, type Consent, type ConsentPrompt } from "./consent";
import { captureDesktop, DesktopCapture, FRAME_SIZE } from "./desktop-capture";
import { MediaClient } from "./media-client";
import { MicSession } from "./mic";
import { handleSquirrelEvent } from "./squirrel";
import { TimingLog } from "./timing-log";
import { Overlay } from "./overlay";
import { ScreenTools } from "./screen-tools";
import { FileEditor } from "./file-editor";
import { UiaReader, appShortcutsScriptPath, foregroundProcessScriptPath } from "./ui-automation";
import { AppLauncher, type InstalledApp, parseAppShortcuts } from "./app-launcher";
import {
  MAX_TEXT_LENGTH,
  WorkerBridge,
  type Contracts,
  type ScreenToolsHandler,
} from "./worker-bridge";
import { workerCommand, workerEnv } from "./worker-config";
import {
  allowsPermission,
  CONTENT_SECURITY_POLICY,
  isAllowedNavigation,
  secureWebPreferences,
} from "./security";

const DIST = path.join(__dirname, "..");
const PAGE = path.join(DIST, "renderer", "index.html");
const PAGE_URL = pathToFileURL(PAGE).toString();
/**
 * Resolved lazily: Electron's `app` is not available until the app is running,
 * so main must stay importable (for example in tests) without a live `app`.
 */
function repoRoot(): string {
  return path.resolve(app.getAppPath(), "..", "..");
}
const ICON = path.join(
  DIST,
  "assets",
  process.platform === "win32" ? "bitbot.ico" : "bitbot-256.png",
);

function createBar(): BrowserWindow {
  const win = new BrowserWindow({
    width: 560,
    height: 280,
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
      if (process.env.BITBOT_SMOKE_WORKER === "1") shown.worker = await smokeWorker(win);
      if (shown.worker && SMOKE_MIC) {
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

const GEMINI = process.env.BITBOT_SESSION === "gemini_live";
const MIC_TO: MicDestination = GEMINI ? "gemini" : "local";
/** `npm run smoke` cannot click a dialog. Never applies to a Gemini session. */
const SMOKE_MIC =
  !GEMINI && process.env.BITBOT_SMOKE_TEST === "1" && process.env.BITBOT_SMOKE_MIC === "1";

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

function screenShareTarget(): ScreenSharing {
  // Windows 10 2004 introduced full window exclusion; BitBot targets Windows 11.
  if (process.platform !== "win32" || !(Number(release().split(".")[2]) >= 19041)) return null;
  if (process.env.BITBOT_SESSION === "gemini_live") return "gemini";
  return process.env.BITBOT_CAPTURE_FAKE_SCREEN === "1" ? "local" : null;
}

let acquiringDesktop = false;

async function captureWindowsDesktop() {
  // Electron shares identical in-flight getSources calls. A new session must
  // wait for the previous session's capture to finish before asking for pixels.
  if (acquiringDesktop) return null;
  // The bar and future overlay must be protected before they are shown.
  if (BrowserWindow.getAllWindows().some((win) => !win.isContentProtected())) {
    throw new Error("A BitBot window is not protected from capture");
  }
  acquiringDesktop = true;
  try {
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

/** The bar's size once it shows a diagram: room for the canvas under the controls. */
const CANVAS_WINDOW = { width: 720, height: 640 } as const;

/**
 * The canvas is a panel in the bar (docs/m1/ui-spec.md), so grow the bar when
 * the first diagram arrives. Never shrink it: the user may have made it bigger.
 */
function showCanvas(bar: BrowserWindow): void {
  if (bar.isDestroyed() || bar.isMaximized() || bar.isFullScreen()) return;
  const [width = 0, height = 0] = bar.getSize();
  if (width >= CANVAS_WINDOW.width && height >= CANVAS_WINDOW.height) return;
  bar.setSize(Math.max(width, CANVAS_WINDOW.width), Math.max(height, CANVAS_WINDOW.height));
}

function createTimingLog(): TimingLog {
  const model = process.env.BITBOT_LIVE_MODEL;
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
    provider: {
      session: GEMINI ? "gemini_live" : "fake",
      ...(model ? { model } : {}),
    },
  });
}

const POWERSHELL = path.join(
  process.env.SystemRoot || "",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

function hostEnv(): NodeJS.ProcessEnv {
  const systemRoot = process.env.SystemRoot;
  const env: NodeJS.ProcessEnv = {};
  if (systemRoot) {
    env.SystemRoot = systemRoot;
    env.WINDIR = systemRoot;
  }
  env.TEMP = process.env.TEMP;
  env.TMP = process.env.TMP;
  return env;
}

function runHost(script: string): Promise<unknown> {
  return new Promise((resolve) => {
    if (!POWERSHELL) return resolve(null);
    execFile(
      POWERSHELL,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-MTA", "-File", script],
      {
        env: hostEnv(),
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 256 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function runHostText(script: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!POWERSHELL) return resolve(null);
    execFile(
      POWERSHELL,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-MTA", "-File", script],
      {
        env: hostEnv(),
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 256 * 1024,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) return resolve(null);
        resolve(typeof stdout === "string" ? stdout : null);
      },
    );
  });
}

const systemRoot = process.env.SystemRoot || "";
const sys32 = path.join(systemRoot, "System32");
const BUILTIN_APPS: InstalledApp[] = [
  { name: "Notepad", targetPath: path.join(sys32, "notepad.exe") },
  { name: "Calculator", targetPath: path.join(sys32, "calc.exe") },
  { name: "Paint", targetPath: path.join(sys32, "mspaint.exe") },
  { name: "Explorer", targetPath: path.join(sys32, "explorer.exe") },
  { name: "VS Code", targetPath: path.join("C:\\Program Files\\Microsoft VS Code\\Code.exe") },
  {
    name: "Brave",
    targetPath: path.join(
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
    ),
  },
].filter((app) => existsSync(app.targetPath));

async function listInstalledApps(): Promise<InstalledApp[]> {
  const output = await runHost(appShortcutsScriptPath());
  const entries = Array.isArray(output) ? output : [];
  return parseAppShortcuts(entries, BUILTIN_APPS, existsSync);
}

async function foregroundImageName(): Promise<string | null> {
  const output = await runHostText(foregroundProcessScriptPath());
  return typeof output === "string" && output.trim() !== "" ? output : null;
}

/**
 * Native confirmation for an `edit_file` proposal: names the file (basename
 * only) and the size of the change. `["Discard", "Apply edits"]`, default
 * Discard (button index 0). Returns true only on "Apply edits".
 */
async function confirmEditFile(
  bar: BrowserWindow,
  summary: { basename: string; oldLines: number; newLines: number },
): Promise<boolean> {
  const { response } = await dialog.showMessageBox(bar, {
    type: "question",
    message: `Edit "${summary.basename}"?`,
    detail:
      `Old: ${summary.oldLines} line(s), new: ${summary.newLines} line(s).` +
      ` Apply edits to write the replacement, or Discard to leave the file untouched.`,
    buttons: ["Discard", "Apply edits"],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1;
}

interface BridgeHandle {
  bridge: WorkerBridge;
  setScreenPaused(paused: boolean): void;
  clearAudioQueue(): void;
  sendMediaState(): void;
}

function createBridge(
  bar: BrowserWindow,
  validators: Contracts,
  shareTarget: ScreenSharing,
  getScreenState: () => ScreenState,
  setScreenState: (state: ScreenState) => void,
  isScreenPaused: () => boolean,
  setScreenPausedFlag: (paused: boolean) => void,
  mic: MicSession,
  consent: () => Consent,
  timingLog: TimingLog,
  screenTools: ScreenToolsHandler,
  onTaskCompleted: () => void,
): BridgeHandle {
  const send = (channel: string, value: unknown) => {
    if (!bar.isDestroyed()) bar.webContents.send(channel, value);
  };
  const log = (line: string) => console.error(`[bitbot] ${line}`);

  const sendSpeechAudio = (event: SpeechAudioEvent) => send(EVENTS.speechAudio, event);
  const flushSpeech = () => sendSpeechAudio({ kind: "flush" });

  // The media channel for the current session. Its port and token stay in main.
  let media: MediaClient | null = null;
  let capture: DesktopCapture | null = null;
  let lastState: BridgeState = "idle";

  const sendMediaState = () => {
    bridge.sendMediaState({
      mic: mic.state,
      screen: getScreenState(),
      timing: timingLog.enabled,
    });
  };
  const startDesktopCapture = (client: MediaClient) => {
    if (capture || !shareTarget || !consent().screen || isScreenPaused()) return;
    capture = new DesktopCapture({
      capture: captureWindowsDesktop,
      captureRecorded: (metadata) =>
        timingLog.record({
          domain: "desktop",
          tsMs: metadata.captured_at_ms,
          stage: "frame_capture",
          frameId: metadata.frame_id,
          media: "frame",
        }),
      send: (metadata, jpeg) =>
        bridge.sendFrame(metadata, () => client.sendFrame(metadata.frame_id, jpeg)),
      failed: () => bridge.captureFailed(),
    });
    setScreenState("active");
    capture.start();
  };
  const stopDesktopCapture = (nextState: ScreenState) => {
    if (capture) {
      capture.stop();
      capture = null;
    }
    media?.clearPendingFrame();
    setScreenState(nextState);
  };
  const closeMedia = () => {
    mic.disconnect();
    flushSpeech();
    setScreenPausedFlag(false);
    if (capture) {
      capture.stop();
      capture = null;
    }
    const client = media;
    media = null; // first, so a close we asked for is never reported as lost
    client?.close();
    setScreenState("off");
  };
  const setScreenPaused = (paused: boolean) => {
    const active = bridge.state === "listening" || bridge.state === "working";
    if (!active) return;
    if (paused) {
      if (getScreenState() === "off") return;
      setScreenPausedFlag(true);
      stopDesktopCapture("paused");
      sendMediaState();
      return;
    }
    if (!consent().screen || !shareTarget || !media?.connected) return;
    setScreenPausedFlag(false);
    startDesktopCapture(media);
    sendMediaState();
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
          if (SMOKE_MIC) measureSmokeChunk(pcm);
          return client.sendAudio(pcm);
        });
        // Windows says up front when its privacy setting blocks the mic. The smoke
        // test's fake microphone does not go through Windows (CI reports "denied").
        if (
          !SMOKE_MIC &&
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
        startDesktopCapture(client);
        sendMediaState();
      },
      () => mediaGone(client),
    );
  };
  bar.once("closed", closeMedia);

  const { command, args, cwd } = workerCommand(repoRoot());
  const bridge: WorkerBridge = new WorkerBridge({
    command,
    args,
    cwd,
    env: workerEnv(),
    contracts: validators,
    requireMedia: shareTarget !== null || GEMINI,
    canAcceptVoiceTurn: () => mic.state === "live",
    screenTools,
    timing: timingLog,
    events: {
      state: (state) => {
        const wasStarting = lastState === "starting";
        lastState = state;
        // The media channel lives only as long as the session.
        if (state === "idle" || state === "error") closeMedia();
        send(EVENTS.state, state);
        if (state === "listening" && wasStarting) sendMediaState();
      },
      transcript: (event) => send(EVENTS.transcript, event),
      speech: (event) => send(EVENTS.speech, event),
      diagram: (event) => {
        showCanvas(bar);
        send(EVENTS.diagram, event);
      },
      mediaStatus: (notice) => send(EVENTS.mediaNotice, notice),
      error: (error) => send(EVENTS.error, error),
      completed: () => {
        // A finished task leaves no ring behind; invalidate also drops the snapshot.
        onTaskCompleted();
        capture?.refresh();
      },
      ending: closeMedia,
      // Never sent to the renderer: the token is a session secret.
      media: ({ port, token }) => openMedia(port, token),
      flush: flushSpeech,
      log,
    },
  });
  return {
    bridge,
    setScreenPaused,
    clearAudioQueue: () => {
      media?.clearAudioQueue();
    },
    sendMediaState,
  };
}

/**
 * Start a session: the mic/screen consent dialog first, then - only once a
 * session is actually starting - the separate, default-off actions consent
 * dialog, and the native folder picker when actions and a workspace are
 * chosen. Returns the actions outcome (`actionsConsent`, `workspaceRoot`);
 * returns null when the user declined to start a session. Nothing is
 * persisted beyond the session.
 *
 * Exported so the consent flow can be driven with faked dialogs in tests.
 */
export async function startSession(deps: {
  bar: BrowserWindow;
  shareTarget: ScreenSharing;
  gemini: boolean;
  smokeMic: boolean;
  loadContracts: () => Promise<Contracts>;
  createBridge: (validators: Contracts, consent: () => Consent) => BridgeHandle;
  handle: { current: BridgeHandle | null };
  consent: () => Consent;
  setConsent: (consent: Consent) => void;
  setScreenPaused: (paused: boolean) => void;
  invalidateScreenTools: () => void;
  beginMic: (consented: boolean) => void;
  startBridge: () => void;
  dialog: {
    showMessageBox: (browserWindow: BrowserWindow, options: any) => Promise<{ response: number }>;
    showOpenDialog: (
      browserWindow: BrowserWindow,
      options: any,
    ) => Promise<{ filePaths: string[]; canceled: boolean }>;
  };
  consentPrompt: (screen: ScreenSharing, gemini: boolean) => ConsentPrompt | null;
  actionsPrompt: () => ConsentPrompt;
}): Promise<{ actionsConsent: boolean; workspaceRoot: string | null } | null> {
  if (
    deps.handle.current &&
    deps.handle.current.bridge.state !== "idle" &&
    deps.handle.current.bridge.state !== "error"
  ) {
    return null;
  }
  let answer: Consent = { screen: false, mic: deps.smokeMic };
  const prompt = deps.consentPrompt(deps.shareTarget, deps.gemini);
  if (prompt) {
    const { response } = await deps.dialog.showMessageBox(deps.bar, {
      type: "question",
      message: prompt.message,
      detail: prompt.detail,
      buttons: prompt.buttons,
      defaultId: 0,
      cancelId: 0,
    });
    const choice = prompt.choices[response];
    if (!choice || deps.bar.isDestroyed()) return null;
    answer = choice;
  }
  try {
    const validators = await deps.loadContracts();
    if (deps.bar.isDestroyed()) return null;
    if (!deps.handle.current) {
      deps.handle.current = deps.createBridge(validators, deps.consent);
    }
  } catch (err) {
    console.error(`[bitbot] could not load the message contract: ${(err as Error).message}`);
    if (deps.bar.isDestroyed()) return null;
    deps.bar.webContents.send(EVENTS.error, {
      code: "session_failed",
      message: "BitBot could not load its message checks, so no session was started.",
      recoverable: false,
    });
    return null;
  }
  if (deps.handle.current!.bridge.state === "error") await deps.handle.current!.bridge.shutdown();
  if (deps.bar.isDestroyed()) return null;

  // Separate, default-off actions consent. A session has been granted, so ask
  // about actions before media starts. Cancelling the folder picker leaves
  // actions on for open_app only: no workspace, edit_file refuses until one
  // is chosen in a later session.
  const actions = deps.actionsPrompt();
  let outcomeActionsConsent = false;
  let outcomeWorkspaceRoot: string | null = null;
  if (actions) {
    const { response } = await deps.dialog.showMessageBox(deps.bar, {
      type: "question",
      message: actions.message,
      detail: actions.detail,
      buttons: actions.buttons,
      defaultId: 0,
      cancelId: 0,
    });
    const choice = actions.choices[response];
    if (!choice || deps.bar.isDestroyed()) return null;
    outcomeActionsConsent = !!choice.actions;
    if (choice.actions && choice.workspace) {
      const { filePaths, canceled } = await deps.dialog.showOpenDialog(deps.bar, {
        properties: ["openDirectory", "createDirectory"],
      });
      outcomeWorkspaceRoot = canceled || filePaths.length === 0 ? null : (filePaths[0] ?? null);
    }
  }
  if (deps.bar.isDestroyed()) return null;

  deps.setConsent(answer);
  deps.setScreenPaused(false);
  deps.invalidateScreenTools();
  deps.beginMic(answer.mic);
  deps.startBridge();
  return { actionsConsent: outcomeActionsConsent, workspaceRoot: outcomeWorkspaceRoot };
}

function registerIpc(
  bar: BrowserWindow,
  mic: MicSession,
  timingLog: TimingLog,
): { bridge: () => WorkerBridge | null } {
  let handle: BridgeHandle | null = null;
  let starting: Promise<void> | null = null;
  let consent: Consent = { screen: false, mic: false };
  let actionsConsent = false;
  let workspaceRoot: string | null = null;
  let screenPaused = false;
  const shareTarget = screenShareTarget();
  const screenTo: ScreenDestination = shareTarget ?? MIC_TO;
  let screenStatus: ScreenStatus = { state: "off", to: screenTo };
  // Screen tools (#31, #30): read_screen and overlay pointing are answered
  // only while this session has screen consent, sharing is not paused, and
  // a session is live. invalidate() below clears the ring as well as the
  // snapshot, on Stop, new task, pause, completion and session end.
  const overlay = new Overlay();
  bar.once("closed", () => overlay.destroy());
  const launcher = new AppLauncher({
    listApps: listInstalledApps,
    spawn,
    foregroundImage: foregroundImageName,
    timeoutMs: 5000,
  });
  const editor = new FileEditor({
    workspaceRoot: () => workspaceRoot,
    confirm: (summary) => confirmEditFile(bar, summary),
    isCurrentTask: () => handle?.bridge.activeTask !== null,
    timing: timingLog,
    now: () => performance.now(),
  });
  const screenTools = new ScreenTools({
    reader: new UiaReader(),
    overlay,
    timing: timingLog,
    now: () => performance.now(),
    canRead: () =>
      consent.screen &&
      !screenPaused &&
      (handle?.bridge.state === "listening" || handle?.bridge.state === "working"),
    canActions: () => actionsConsent,
    launcher,
    editor,
  });
  const screenToolsHandler: ScreenToolsHandler = (req) => {
    if (req.type === "read_screen") return screenTools.readScreen(req.signal);
    if (req.type === "clear_annotations") return Promise.resolve(screenTools.clearAnnotations());
    if (req.type === "open_app") {
      const p = req.payload;
      return screenTools.openApp(typeof p.app === "string" ? p.app : "");
    }
    if (req.type === "edit_file") {
      const p = req.payload;
      return screenTools.editFile(
        typeof p.path === "string" ? p.path : "",
        typeof p.content === "string" ? p.content : "",
        req.isCurrentTask,
      );
    }
    // Non-strings become "" here and are refused by showAnnotation's own checks.
    const p = req.payload;
    return screenTools.showAnnotation(
      typeof p.snapshot_id === "string" ? p.snapshot_id : "",
      typeof p.ref === "string" ? p.ref : "",
      typeof p.label === "string" ? p.label : "",
      req.signal,
    );
  };
  const setScreenState = (state: ScreenState) => {
    if (screenStatus.state === state && screenStatus.to === screenTo) return;
    screenStatus = { state, to: screenTo };
    if (bar.isDestroyed()) return;
    bar.webContents.send(EVENTS.screen, screenStatus);
  };
  // Only the bar's own page may call these.
  const fromBar = (event: IpcMainInvokeEvent) =>
    !bar.isDestroyed() && event.sender === bar.webContents;

  ipcMain.handle(CHANNELS.appInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron ?? "",
    platform: process.platform,
  }));
  const startSessionFlow = async (): Promise<void> => {
    const result = await startSession({
      bar,
      shareTarget,
      gemini: GEMINI,
      smokeMic: SMOKE_MIC,
      loadContracts,
      createBridge: (validators, consentReader) =>
        createBridge(
          bar,
          validators,
          shareTarget,
          () => screenStatus.state,
          setScreenState,
          () => screenPaused,
          (paused) => {
            screenPaused = paused;
          },
          mic,
          consentReader,
          timingLog,
          screenToolsHandler,
          () => screenTools.invalidate(),
        ),
      handle: {
        get current(): BridgeHandle | null {
          return handle;
        },
        set current(value: BridgeHandle | null) {
          handle = value;
        },
      },
      consent: () => consent,
      setConsent: (value) => {
        consent = value;
      },
      setScreenPaused: (paused) => {
        screenPaused = paused;
      },
      invalidateScreenTools: () => screenTools.invalidate(),
      beginMic: (consented) => {
        mic.begin(consented);
      },
      startBridge: () => {
        handle!.bridge.start();
      },
      dialog,
      consentPrompt,
      actionsPrompt,
    });
    if (result) {
      actionsConsent = result.actionsConsent;
      workspaceRoot = result.workspaceRoot;
      screenTools.resetLaunchCount();
    }
  };
  ipcMain.handle(CHANNELS.startSession, async (event) => {
    if (!fromBar(event)) return;
    starting ??= startSessionFlow().finally(() => {
      starting = null;
    });
    await starting;
  });
  ipcMain.handle(CHANNELS.sessionState, (event): BridgeState =>
    fromBar(event) && handle ? handle.bridge.state : "idle",
  );
  ipcMain.handle(CHANNELS.screenStatus, (event): ScreenStatus =>
    fromBar(event) ? screenStatus : { state: "off", to: screenTo },
  );
  ipcMain.handle(CHANNELS.setScreenPaused, (event, paused: unknown) => {
    if (fromBar(event) && typeof paused === "boolean") {
      if (paused) screenTools.invalidate();
      handle?.setScreenPaused(paused);
    }
  });
  ipcMain.on(CHANNELS.playbackFlushed, (event) => {
    if (!bar.isDestroyed() && event.sender === bar.webContents) {
      handle?.bridge.recordPlaybackFlushed();
    }
  });
  ipcMain.handle(CHANNELS.endSession, async (event) => {
    if (fromBar(event)) {
      screenTools.invalidate();
      actionsConsent = false;
      workspaceRoot = null;
      await handle?.bridge.shutdown();
    }
  });
  ipcMain.handle(CHANNELS.stopTask, (event) => {
    if (fromBar(event)) {
      screenTools.invalidate();
      handle?.bridge.stopTask();
    }
  });
  ipcMain.handle(CHANNELS.sendText, (event, text: unknown): boolean => {
    if (!fromBar(event) || !handle) return false;
    if (typeof text !== "string" || text.length > MAX_TEXT_LENGTH) return false;
    const taskId = handle.bridge.sendText(text);
    if (taskId) screenTools.invalidate();
    return taskId !== null;
  });
  ipcMain.handle(CHANNELS.micStatus, (event): MicStatus => ({
    state: fromBar(event) ? mic.state : "off",
    to: MIC_TO,
  }));
  ipcMain.handle(CHANNELS.setMuted, (event, muted: unknown) => {
    if (!fromBar(event) || typeof muted !== "boolean") return;
    mic.setMuted(muted);
    if (muted) handle?.clearAudioQueue();
    handle?.sendMediaState();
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
  return { bridge: () => handle?.bridge ?? null };
}

if (process.versions.electron) {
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
          window.webContents.send(EVENTS.mic, { state, to: MIC_TO });
        }
      });
      const timingLog = createTimingLog();
      hardenSession(() => window, mic);
      const bar = (window = createBar());
      const ipc = registerIpc(bar, mic, timingLog);
      // Send shutdown to the worker and wait for it before quitting.
      let quitting = false;
      app.on("before-quit", (event) => {
        const bridge = ipc.bridge();
        if (quitting || !bridge || bridge.state === "idle") {
          timingLog.close();
          return;
        }
        event.preventDefault();
        quitting = true;
        void bridge.shutdown().finally(() => {
          timingLog.close();
          app.quit();
        });
      });
      app.on("second-instance", () => {
        if (bar.isMinimized()) bar.restore();
        bar.focus();
      });
    });
  }
  app.on("window-all-closed", () => app.quit());
}
