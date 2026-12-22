/** Read-only foreground UI Automation adapter. Main owns the snapshot and task/consent gate. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { powershellArgs, powershellEnv, powershellExecutable } from "./powershell-host.js";
import type { DialogText } from "./risk-rules.js";

/** Snapshot cap; screen-tools marks a full snapshot truncated. */
export const MAX_CONTROLS = 80;
const MAX_LABEL = 120;
const MAX_HOST_CONTROLS = 400;
const MAX_DIALOG_PARTS = 40;
const MAX_DIALOG_TEXT = 500;
const TYPES = new Set([
  "Button",
  "CheckBox",
  "ComboBox",
  "Hyperlink",
  "MenuItem",
  "RadioButton",
  "TabItem",
  "ListItem",
  "TreeItem",
  "Slider",
  "SplitButton",
  "ToolBar",
]);

/** Physical screen pixels, including negative coordinates on secondary monitors. */
export interface UiaBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export type ControlState =
  "checked" | "unchecked" | "selected" | "unselected" | "expanded" | "collapsed";
export type DesiredControlState = Exclude<ControlState, "unselected">;

export function controlState(type: string, value: unknown): ControlState | undefined {
  if (["CheckBox"].includes(type) && (value === "checked" || value === "unchecked")) return value;
  if (
    ["ListItem", "RadioButton", "TabItem", "TreeItem"].includes(type) &&
    (value === "selected" || value === "unselected")
  )
    return value;
  if (
    ["ComboBox", "TreeItem", "MenuItem"].includes(type) &&
    (value === "expanded" || value === "collapsed")
  )
    return value;
  return undefined;
}

export function canSetControlState(
  before: ControlState | undefined,
  desired: DesiredControlState,
): boolean {
  return (
    (before === "checked" && desired === "unchecked") ||
    (before === "unchecked" && desired === "checked") ||
    (before === "unselected" && desired === "selected") ||
    (before === "expanded" && desired === "collapsed") ||
    (before === "collapsed" && desired === "expanded")
  );
}

export interface UiaElement {
  ref: string;
  name: string;
  type: string;
  state?: ControlState;
  bounds: UiaBounds;
}
/** A resolved element with the identity a native driver needs. Main only. */
export interface NativeTarget {
  element: UiaElement;
  windowId: string;
  processId: number;
  runtimeId: string;
  /** Exact (uncapped) control names in the same fresh read. */
  visibleNames: string[];
  /** Where the window is in the same fresh read, for the dispatch gate. */
  windowBounds: UiaBounds;
  /** The dialog's text in the same fresh read, if the window is one. For the dispatch gate only. */
  dialog?: DialogText;
}
export interface FocusedInputTarget {
  windowId: string;
  processId: number;
  runtimeId: string;
  windowBounds: UiaBounds;
}
export interface UiaSnapshot {
  inputAvailable: boolean;
  id: string;
  /** The window that was read, so the privacy guard can tell it is the one it checked. */
  windowId: string;
  processId: number;
  /** Target-window DPI awareness value, not a monitor-coordinate scale. */
  dpi: number;
  bounds: UiaBounds;
  /** Process name of the window, when the host could read it. Main only. */
  processName?: string;
  /** What the dialog says, if the window is one. Main only: never sent to the model or logged. */
  dialog?: DialogText;
  elements: UiaElement[];
}
interface Control {
  runtimeId: string;
  capped: boolean;
  name: string;
  type: string;
  state?: ControlState;
  bounds: UiaBounds;
}
interface Observation {
  windowId: string;
  processId: number;
  dpi: number;
  bounds: UiaBounds;
  processName?: string;
  dialog?: DialogText;
  controls: Control[];
  focusedInput: string | null;
}
type Source = (signal?: AbortSignal) => Promise<unknown>;

function record(input: unknown): Record<string, unknown> | null {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
}
function bounds(input: unknown): UiaBounds | null {
  const r = record(input);
  if (!r) return null;
  const { x, y, width, height } = r;
  if (
    ![x, y, width, height].every(
      (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 10_000_000,
    )
  )
    return null;
  if (typeof width !== "number" || typeof height !== "number" || width <= 0 || height <= 0)
    return null;
  return { x: x as number, y: y as number, width, height };
}
function overlap(a: UiaBounds, b: UiaBounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}
/** The host's dialog text. A damaged one is kept as incomplete, so it never reads as harmless. */
function dialogText(input: unknown): DialogText | undefined {
  if (input === undefined || input === null) return undefined;
  const r = record(input);
  const text: unknown[] = Array.isArray(r?.text) ? r.text : [];
  const valid = text
    .filter((part): part is string => typeof part === "string")
    .slice(0, MAX_DIALOG_PARTS)
    .map((part) => part.slice(0, MAX_DIALOG_TEXT));
  return {
    title: typeof r?.title === "string" ? r.title.slice(0, MAX_DIALOG_TEXT) : "",
    text: valid,
    complete:
      r?.complete === true &&
      Array.isArray(r.text) &&
      valid.length === text.length &&
      valid.every((part) => part.length < MAX_DIALOG_TEXT),
  };
}
function parse(input: unknown): Observation | null {
  const r = record(input);
  if (!r) return null;
  const { windowId, processId, dpi, controls } = r;
  const windowBounds = bounds(r.bounds);
  if (
    typeof windowId !== "string" ||
    !/^[1-9]\d{0,19}$/.test(windowId) ||
    typeof processId !== "number" ||
    !Number.isSafeInteger(processId) ||
    processId <= 0 ||
    typeof dpi !== "number" ||
    !Number.isInteger(dpi) ||
    dpi < 48 ||
    dpi > 1000 ||
    !windowBounds ||
    !Array.isArray(controls) ||
    controls.length > MAX_HOST_CONTROLS
  )
    return null;
  const valid: Control[] = [];
  const identities = new Set<string>();
  const duplicates = new Set<string>();
  for (const inputControl of controls) {
    const c = record(inputControl);
    if (!c) continue;
    const { runtimeId, name, type } = c;
    if (
      typeof runtimeId !== "string" ||
      runtimeId.length > 200 ||
      !/^-?\d+(\.-?\d+)*$/.test(runtimeId)
    )
      continue;
    if (identities.has(runtimeId)) duplicates.add(runtimeId);
    identities.add(runtimeId);
    if (c.sensitive !== false) continue;
    const rectangle = bounds(c.bounds);
    if (
      typeof name !== "string" ||
      typeof type !== "string" ||
      !TYPES.has(type) ||
      !rectangle ||
      !overlap(rectangle, windowBounds)
    )
      continue;
    // Do not forward control values, descriptions, passwords, or raw runtime identity.
    const label = name.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!label) continue;
    valid.push({
      runtimeId,
      capped: name.length >= MAX_LABEL,
      name: label.slice(0, MAX_LABEL),
      type,
      state: controlState(type, c.state),
      bounds: rectangle,
    });
  }
  const focus = record(r.focusedInput);
  const focusedInput =
    focus?.eligible === true &&
    typeof focus.runtimeId === "string" &&
    focus.runtimeId.length <= 200 &&
    /^-?\d+(\.-?\d+)*$/.test(focus.runtimeId)
      ? focus.runtimeId
      : null;
  const dialog = dialogText(r.dialog);
  return {
    windowId,
    processId,
    dpi,
    ...(dialog ? { dialog } : {}),
    focusedInput,
    bounds: windowBounds,
    ...(typeof r.processName === "string" && r.processName
      ? { processName: r.processName.slice(0, 128) }
      : {}),
    controls: valid.filter((c) => !duplicates.has(c.runtimeId)).slice(0, MAX_CONTROLS),
  };
}

/** External PowerShell must receive the real unpacked filesystem path. */
export function unpackedScriptPath(script: string, directory: string = __dirname): string {
  const scriptPath = path.join(directory, script);
  return scriptPath.replace(
    `${path.sep}app.asar${path.sep}`,
    `${path.sep}app.asar.unpacked${path.sep}`,
  );
}

/** Resolves the unpacked path of the UIA snapshot host script. */
export function uiaScriptPath(directory: string = __dirname): string {
  return unpackedScriptPath("uia-snapshot.ps1", directory);
}

/** Resolves the unpacked path of the Start Menu shortcuts host script. */
export function appShortcutsScriptPath(directory: string = __dirname): string {
  return unpackedScriptPath("app-shortcuts.ps1", directory);
}

/** Resolves the unpacked path of the foreground-process host script. */
export function foregroundProcessScriptPath(directory: string = __dirname): string {
  return unpackedScriptPath("foreground-process.ps1", directory);
}

/** Fixed local host; no data from the model or renderer enters the command line. */
export async function readWindowsUia(signal?: AbortSignal): Promise<unknown> {
  if (process.platform !== "win32" || signal?.aborted) return null;
  const executable = powershellExecutable();
  // Standard Windows locations only: no provider credentials reach the host.
  const env = powershellEnv();
  if (!executable || !env) return null;
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      powershellArgs(uiaScriptPath()),
      {
        env,
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 256 * 1024,
        signal,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error || signal?.aborted) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
    // An open stdin can keep powershell.exe waiting for input; send none.
    child.stdin?.end();
  });
}

function publicElement(c: Control, ref: string): UiaElement {
  return {
    ref,
    name: c.name,
    type: c.type,
    ...(c.state ? { state: c.state } : {}),
    bounds: { ...c.bounds },
  };
}

/** A control of a fresh read with the native identity a driver or the pointer needs. */
function nativeTarget(observation: Observation, control: Control, ref: string): NativeTarget {
  return {
    element: publicElement(control, ref),
    windowId: observation.windowId,
    processId: observation.processId,
    runtimeId: control.runtimeId,
    visibleNames: observation.controls.filter((c) => !c.capped).map((c) => c.name),
    windowBounds: { ...observation.bounds },
    ...(observation.dialog ? { dialog: observation.dialog } : {}),
  };
}

export class UiaReader {
  private epoch = 0;
  private resolveSequence = 0;
  private latest: { id: string; observation: Observation; refs: Map<string, Control> } | null =
    null;

  constructor(private readonly source: Source = readWindowsUia) {}

  /** Caller must invoke on Stop, consent revocation or a new task. */
  invalidate(): void {
    this.epoch++;
    this.latest = null;
  }

  private async read(signal?: AbortSignal): Promise<Observation | null> {
    if (signal?.aborted) return null;
    try {
      const value = await this.source(signal);
      return signal?.aborted ? null : parse(value);
    } catch {
      return null;
    }
  }

  /** Call only under current task and screen-sharing authorization in Electron main. */
  async capture(signal?: AbortSignal): Promise<UiaSnapshot | null> {
    this.invalidate();
    const epoch = this.epoch;
    const observation = await this.read(signal);
    if (!observation || epoch !== this.epoch || signal?.aborted) return null;
    const id = randomUUID();
    const refs = new Map(observation.controls.map((c, i) => [`e${i + 1}`, c]));
    this.latest = { id, observation, refs };
    return {
      id,
      windowId: observation.windowId,
      processId: observation.processId,
      ...(observation.dialog ? { dialog: observation.dialog } : {}),
      inputAvailable: observation.focusedInput !== null,
      dpi: observation.dpi,
      bounds: { ...observation.bounds },
      ...(observation.processName ? { processName: observation.processName } : {}),
      elements: [...refs].map(([ref, c]) => publicElement(c, ref)),
    };
  }

  /** Main-private focused input identity from the same eligible snapshot. */
  async resolveInputTarget(
    snapshotId: string,
    signal?: AbortSignal,
  ): Promise<FocusedInputTarget | null> {
    const snapshot = this.latest;
    if (
      !snapshot ||
      snapshot.id !== snapshotId ||
      !snapshot.observation.focusedInput ||
      signal?.aborted
    )
      return null;
    const epoch = this.epoch;
    const sequence = ++this.resolveSequence;
    const observation = await this.read(signal);
    if (epoch !== this.epoch || sequence !== this.resolveSequence || signal?.aborted) return null;
    if (
      !observation ||
      observation.windowId !== snapshot.observation.windowId ||
      observation.processId !== snapshot.observation.processId ||
      observation.focusedInput !== snapshot.observation.focusedInput
    )
      return null;
    return {
      windowId: observation.windowId,
      processId: observation.processId,
      runtimeId: observation.focusedInput,
      windowBounds: { ...observation.bounds },
    };
  }

  /** Re-read instead of trusting old pixels. No action is dispatched by this class. */
  async resolve(snapshotId: string, ref: string, signal?: AbortSignal): Promise<UiaElement | null> {
    return (await this.resolveTarget(snapshotId, ref, signal))?.element ?? null;
  }

  /**
   * As resolve, plus the native identity a driver needs. Main only: the
   * runtime id and window handle must never reach the worker or renderer.
   */
  async resolveTarget(
    snapshotId: string,
    ref: string,
    signal?: AbortSignal,
    requireState = false,
  ): Promise<NativeTarget | null> {
    const snapshot = this.latest;
    const wanted = snapshot?.refs.get(ref);
    if (!snapshot || snapshot.id !== snapshotId || !wanted || signal?.aborted) return null;
    // The host caps names; a capped name is useful for observation but not identity.
    if (wanted.capped) return null;
    const epoch = this.epoch;
    const sequence = ++this.resolveSequence;
    const observation = await this.read(signal);
    if (epoch !== this.epoch || sequence !== this.resolveSequence || signal?.aborted) return null;
    if (
      !observation ||
      observation.windowId !== snapshot.observation.windowId ||
      observation.processId !== snapshot.observation.processId
    ) {
      this.invalidate();
      return null;
    }
    const target = observation.controls.find(
      (c) =>
        !c.capped &&
        c.runtimeId === wanted.runtimeId &&
        c.type === wanted.type &&
        c.name === wanted.name &&
        (!requireState || c.state === wanted.state),
    );
    if (!target) {
      this.invalidate();
      return null;
    }
    return nativeTarget(observation, target, ref);
  }

  /**
   * Finds a painted target again on a fresh read, by its native identity, with
   * its current bounds. Null if another window is in front or the control is
   * gone or changed. Leaves the model's snapshot as it is.
   */
  async locate(target: NativeTarget, signal: AbortSignal): Promise<NativeTarget | null> {
    const observation = await this.read(signal);
    if (
      !observation ||
      signal.aborted ||
      observation.windowId !== target.windowId ||
      observation.processId !== target.processId
    ) {
      return null;
    }
    const { name, type, ref } = target.element;
    const found = observation.controls.find(
      (control) =>
        !control.capped &&
        control.runtimeId === target.runtimeId &&
        control.name === name &&
        control.type === type,
    );
    if (!found) return null;
    return nativeTarget(observation, found, ref);
  }

  /**
   * Control names in the window in front, or null if it is not the given
   * window. Leaves the latest snapshot as it is; used to check a click's effect.
   */
  async namesIn(
    windowId: string,
    processId: number,
    signal?: AbortSignal,
  ): Promise<string[] | null> {
    const epoch = this.epoch;
    const observation = await this.read(signal);
    if (!observation || epoch !== this.epoch || signal?.aborted) return null;
    if (observation.windowId !== windowId || observation.processId !== processId) return null;
    // A capped name is only a prefix, so it cannot prove an exact name is showing.
    return observation.controls.filter((c) => !c.capped).map((c) => c.name);
  }
}
