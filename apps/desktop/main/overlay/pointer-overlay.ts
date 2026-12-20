/** Render-only window manager. Callers must authorize the target before calling show. */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  IpcMain,
  IpcMainEvent,
} from "electron";
import { secureWebPreferences } from "../security";
import { validDisplays, validRect } from "./pointer-geometry";
import { CURSOR_SPEEDS } from "./pointer-types";
import type { PaintCommand, PointerDisplay, PointerResult } from "./pointer-types";

const PAINT = "pointer:paint";
const PAINTED = "pointer:painted";
const PAINT_TIMEOUT_MS = 500;
// A cold window load (renderer process + loadFile) is bounded separately from paint.
const READY_TIMEOUT_MS = 2000;
// Native bounds on scaled secondary displays can round by one DIP.
const BOUNDS_TOLERANCE_DIP = 1;
type ShowCommand = Extract<PaintCommand, { kind: "show" }>;
type Failure = Extract<PointerResult, { ok: false }>["reason"];

interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}
interface Options {
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow;
  ipc: Pick<IpcMain, "on" | "removeListener">;
  clock?: Clock;
  /** Called (asynchronously) when a display's overlay fails closed; call rebuild to recover. */
  onUnavailable?(displayId: string): void;
}
interface Entry {
  display: PointerDisplay;
  window: BrowserWindow;
  ready: Promise<boolean>;
  loaded: boolean;
  failed: boolean;
}
interface ActivePaint {
  command: ShowCommand;
  entry: Entry;
  signal: AbortSignal;
  abort: () => void;
  timeout?: ReturnType<typeof setTimeout>;
  deadline: number;
  dispatched: boolean;
  /** The renderer acknowledged this paint and the window was revealed. */
  painted: boolean;
  /** Updates a cursor that is already showing on this display, without hiding it. */
  inPlace: boolean;
  settled: boolean;
  resolve(value: PointerResult): void;
}

const dist = path.resolve(__dirname, "../..");
const page = path.join(dist, "overlay", "index.html");
const pageUrl = pathToFileURL(page).toString();
const preload = path.join(dist, "preload", "pointer-overlay.js");

function validGeneration(generation: number): boolean {
  return Number.isSafeInteger(generation) && generation >= 0;
}

/** New commands use a strictly greater generation; clear may cancel its own generation. */
export class PointerOverlay {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: Clock;
  // Isolate the overlay's denial-only permission handler from the microphone session.
  private readonly partition = `bitbot-pointer-${randomUUID()}`;
  private generation = -1;
  private active: ActivePaint | null = null;
  private disposed = false;

  constructor(private readonly options: Options) {
    this.clock = options.clock ?? { now: () => performance.now(), setTimeout, clearTimeout };
    options.ipc.on(PAINTED, this.onPainted);
  }

  rebuild(displays: readonly PointerDisplay[], generation: number): void {
    if (this.disposed || !validGeneration(generation) || generation < this.generation) return;
    this.clear(generation);
    this.destroyWindows();
    if (!validDisplays(displays)) return;
    for (const display of displays) {
      // Electron window bounds must be integral DIP; don't silently round a different layout.
      const { x, y, width, height } = display.dip;
      if (![x, y, width, height].every(Number.isSafeInteger)) {
        this.destroyWindows();
        return;
      }
      try {
        this.create({ ...display, physical: { ...display.physical }, dip: { ...display.dip } });
      } catch {
        this.destroyWindows();
        return;
      }
    }
  }

  private create(display: PointerDisplay): void {
    const window = this.options.createWindow({
      ...display.dip,
      useContentSize: true,
      show: false,
      transparent: true,
      backgroundColor: "#00000000",
      frame: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      webPreferences: {
        ...secureWebPreferences(preload),
        partition: this.partition,
        backgroundThrottling: false,
      },
    });
    const entry: Entry = {
      display,
      window,
      loaded: false,
      failed: false,
      ready: Promise.resolve(false),
    };
    this.entries.set(display.id, entry);
    // These must precede even loading the renderer.
    try {
      window.setContentProtection(true);
      window.setIgnoreMouseEvents(true);
      // Windows shrinks a new window to the work area, leaving the taskbar strip
      // uncovered. Size it to the whole display before loading; validWindow still
      // rejects it if the platform refuses.
      window.setContentBounds({ ...display.dip });
      // A previously painted surface must not flash while Chromium prepares the next marker.
      window.setOpacity(0);
      if (!window.isContentProtected() || window.getOpacity() !== 0) {
        this.failEntry(entry);
        return;
      }
      const contents = window.webContents;
      contents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false),
      );
      contents.session.setPermissionCheckHandler(() => false);
      const denyNavigation = (event: { preventDefault(): void }) => {
        event.preventDefault();
        this.failEntry(entry);
      };
      contents.on("will-navigate", denyNavigation);
      contents.on("will-redirect", denyNavigation);
      contents.on("will-attach-webview", denyNavigation);
      // Exactly one local loadFile is authorized. Reloads, in-page navigations
      // and unexpected subframes invalidate the paint even if the URL is local.
      let initialNavigation = true;
      contents.on("did-start-navigation", (details) => {
        if (initialNavigation && details.isMainFrame && details.url === pageUrl) {
          initialNavigation = false;
        } else {
          this.failEntry(entry);
        }
      });
      const checkBounds = () => {
        if (entry.loaded && !this.validWindow(entry)) this.failEntry(entry);
      };
      window.on("move", checkBounds);
      window.on("resize", checkBounds);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("render-process-gone", () => this.failEntry(entry));
      window.on("closed", () => this.failEntry(entry));
      entry.ready = window.loadFile(page).then(
        () => {
          if (!this.validWindow(entry)) {
            this.failEntry(entry);
            return false;
          }
          entry.loaded = true;
          return true;
        },
        () => {
          this.failEntry(entry);
          return false;
        },
      );
    } catch {
      this.failEntry(entry);
    }
  }

  /** Check actual native content geometry, not just requested constructor options. */
  private validWindow(entry: Entry): boolean {
    const { window, display } = entry;
    if (entry.failed || window.isDestroyed()) return false;
    try {
      const actual = window.getContentBounds();
      const expected = display.dip;
      const near = (a: number, b: number) =>
        Number.isFinite(a) && Math.abs(a - b) <= BOUNDS_TOLERANCE_DIP;
      return (
        window.isContentProtected() &&
        !window.isFocused() &&
        window.webContents.getURL() === pageUrl &&
        window.webContents.getZoomFactor() === 1 &&
        near(actual.x, expected.x) &&
        near(actual.y, expected.y) &&
        near(actual.width, expected.width) &&
        near(actual.height, expected.height)
      );
    } catch {
      return false;
    }
  }

  private failEntry(entry: Entry): void {
    if (entry.failed) return;
    entry.failed = true;
    if (this.active?.entry === entry) this.endActive("unavailable");
    const notify = this.options.onUnavailable;
    // Only a window that loaded and then failed is reported. A failure while creating
    // (e.g. no content protection) would fail again on rebuild, so reporting it could loop.
    if (notify && entry.loaded) {
      const id = entry.display.id;
      // Deferred so the owner's rebuild never re-enters this manager mid-operation.
      queueMicrotask(() => {
        if (!this.disposed && this.entries.get(id) === entry) notify(id);
      });
    }
    // Keep the failed entry as unavailable until an explicit rebuild.
    if (!entry.window.isDestroyed()) {
      try {
        entry.window.hide();
      } catch {
        /* best effort before destruction */
      }
      entry.window.destroy();
    }
  }

  show(command: ShowCommand, signal: AbortSignal): Promise<PointerResult> {
    if (this.disposed) return Promise.resolve({ ok: false, reason: "unavailable" });
    if (!validGeneration(command.generation) || command.generation <= this.generation) {
      return Promise.resolve({ ok: false, reason: "superseded" });
    }
    const entry = this.entries.get(command.placement?.displayId);
    // A cursor already painted and visible on the same display moves in place, so the
    // renderer can glide it. Every other transition hides and clears it first.
    const previous = this.active;
    const inPlace =
      !!previous &&
      !!entry &&
      previous.painted &&
      previous.settled &&
      previous.entry === entry &&
      !signal.aborted &&
      !entry.failed &&
      !entry.window.isDestroyed() &&
      entry.window.isVisible() &&
      this.validCommand(command, entry.display);
    if (inPlace) {
      previous.signal.removeEventListener("abort", previous.abort);
      this.active = null;
    } else {
      this.endActive("superseded");
    }
    this.generation = command.generation;
    if (signal.aborted) return Promise.resolve({ ok: false, reason: "superseded" });
    if (!entry) return Promise.resolve({ ok: false, reason: "invalid_target" });
    if (entry.failed || entry.window.isDestroyed())
      return Promise.resolve({ ok: false, reason: "unavailable" });
    if (!this.validCommand(command, entry.display))
      return Promise.resolve({ ok: false, reason: "invalid_target" });
    // Copy only the intended fields; callers cannot mutate queued commands or inject payload fields.
    const clean: ShowCommand = {
      kind: "show",
      commandId: command.commandId,
      generation: command.generation,
      placement: {
        displayId: entry.display.id,
        tip: { x: command.placement.tip.x, y: command.placement.tip.y },
        ring: {
          x: command.placement.ring.x,
          y: command.placement.ring.y,
          width: command.placement.ring.width,
          height: command.placement.ring.height,
        },
      },
      label: command.label.replace(/[\u0000-\u001f\u007f]/g, " ").trim(),
      speed: command.speed ?? "balanced",
    };
    return new Promise((resolve) => {
      const active: ActivePaint = {
        entry,
        command: clean,
        signal,
        resolve,
        dispatched: false,
        painted: false,
        inPlace,
        settled: false,
        deadline: this.clock.now() + READY_TIMEOUT_MS,
        abort: () => {
          if (this.active === active) this.endActive("superseded");
        },
      };
      this.active = active;
      signal.addEventListener("abort", active.abort, { once: true });
      const arm = (ms: number) => {
        if (active.timeout !== undefined) this.clock.clearTimeout(active.timeout);
        active.timeout = this.clock.setTimeout(() => {
          if (this.active === active) this.endActive("timeout");
        }, ms);
      };
      arm(READY_TIMEOUT_MS);
      if (signal.aborted) {
        this.endActive("superseded");
        return;
      }
      void entry.ready
        .then((ready) => {
          if (this.active !== active || signal.aborted) return;
          if (this.clock.now() >= active.deadline) {
            this.endActive("timeout");
            return;
          }
          if (!ready || !this.validWindow(entry)) {
            this.failEntry(entry);
            if (this.active === active) this.endActive("unavailable");
            return;
          }
          // The paint window starts once the renderer is ready, not at the request.
          active.deadline = this.clock.now() + PAINT_TIMEOUT_MS;
          arm(PAINT_TIMEOUT_MS);
          try {
            if (!active.inPlace) {
              entry.window.setOpacity(0);
              if (entry.window.getOpacity() !== 0) {
                this.failEntry(entry);
                return;
              }
              entry.window.showInactive();
            }
            if (this.active !== active || signal.aborted) return;
            if (!this.validWindow(entry)) {
              this.failEntry(entry);
              return;
            }
            if (this.clock.now() >= active.deadline) {
              this.endActive("timeout");
              return;
            }
            active.dispatched = true;
            entry.window.webContents.send(PAINT, clean);
          } catch {
            this.failEntry(entry);
          }
        })
        .catch(() => {
          if (this.active === active) this.endActive("unavailable");
        });
    });
  }

  private validCommand(command: ShowCommand, display: PointerDisplay): boolean {
    const { tip, ring } = command.placement;
    const { width, height } = display.dip;
    return (
      command.kind === "show" &&
      (command.speed === undefined || CURSOR_SPEEDS.includes(command.speed)) &&
      typeof command.commandId === "string" &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(command.commandId) &&
      typeof command.label === "string" &&
      command.label.length <= 60 &&
      command.label.replace(/[\u0000-\u001f\u007f]/g, " ").trim().length > 0 &&
      !!tip &&
      Number.isFinite(tip.x) &&
      Number.isFinite(tip.y) &&
      tip.x >= 0 &&
      tip.y >= 0 &&
      tip.x < width &&
      tip.y < height &&
      validRect(ring) &&
      ring.x >= 0 &&
      ring.y >= 0 &&
      ring.x + ring.width <= width + 1e-6 &&
      ring.y + ring.height <= height + 1e-6
    );
  }

  private onPainted = (event: IpcMainEvent, commandId: unknown, generation: unknown): void => {
    const active = this.active;
    if (!active || active.settled || !active.dispatched || active.signal.aborted) return;
    const { entry, command } = active;
    if (
      entry.window.isDestroyed() ||
      event.sender !== entry.window.webContents ||
      event.senderFrame !== entry.window.webContents.mainFrame ||
      commandId !== command.commandId ||
      generation !== command.generation
    )
      return;
    if (this.clock.now() >= active.deadline) {
      this.endActive("timeout");
      return;
    }
    if (!this.validWindow(entry) || !entry.window.isVisible()) {
      this.failEntry(entry);
      return;
    }
    try {
      entry.window.setOpacity(1);
      if (
        entry.window.getOpacity() !== 1 ||
        !this.validWindow(entry) ||
        !entry.window.isVisible()
      ) {
        this.failEntry(entry);
        return;
      }
      if (this.clock.now() >= active.deadline) {
        this.endActive("timeout");
        return;
      }
    } catch {
      this.failEntry(entry);
      return;
    }
    active.painted = true;
    this.finish(active, { ok: true });
    // Keep the abort listener until clear so post-ack cancellation still hides the pointer.
  };

  private finish(active: ActivePaint, result: PointerResult): void {
    if (active.settled) return;
    active.settled = true;
    if (active.timeout !== undefined) this.clock.clearTimeout(active.timeout);
    active.timeout = undefined;
    active.resolve(result);
  }

  private endActive(reason: Failure): void {
    const active = this.active;
    this.active = null;
    if (!active) return;
    active.signal.removeEventListener("abort", active.abort);
    this.finish(active, { ok: false, reason });
    const { window } = active.entry;
    if (!window.isDestroyed()) {
      try {
        window.setOpacity(0);
        window.hide();
        // An in-place update inherits the painted cursor, so clear it even before dispatch.
        if (active.entry.loaded && (active.dispatched || active.inPlace)) {
          const clear: PaintCommand = {
            kind: "clear",
            generation: active.command.generation,
            commandId: randomUUID(),
          };
          window.webContents.send(PAINT, clear);
        }
      } catch {
        this.failEntry(active.entry);
      }
    }
  }

  clear(generation: number): void {
    if (!validGeneration(generation) || generation < this.generation) return;
    this.generation = generation;
    this.endActive("superseded");
  }

  private destroyWindows(): void {
    for (const entry of this.entries.values()) {
      entry.failed = true;
      if (!entry.window.isDestroyed()) entry.window.destroy();
    }
    this.entries.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endActive("superseded");
    this.destroyWindows();
    this.options.ipc.removeListener(PAINTED, this.onPainted);
  }
}
