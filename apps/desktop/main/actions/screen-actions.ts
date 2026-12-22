/**
 * The gate between a worker's screen proposals and the desktop. Main owns it:
 * the worker only proposes, and this class decides, dispatches through the
 * driver and checks the result on a fresh read before reporting success.
 */
import { setTimeout as delay } from "node:timers/promises";
import {
  canSetControlState,
  type DesiredControlState,
  type FocusedInputTarget,
  type NativeTarget,
  type UiaBounds,
  type UiaReader,
} from "./ui-automation";
import {
  refusal,
  refusalFor,
  type ActionKind,
  type DialogText,
  type DispatchGate,
  type GateDecision,
  type GateReason,
  type Label,
  type RiskClass,
} from "./dispatch-gate";
import { reviewReason, type RequestReview } from "./review";
import type { ReviewField } from "../../shared/ipc";
import { elementName, type ActionEntry } from "./action-log";
import type { TimingRecordInput } from "../timing-log";

export const MAX_SNAPSHOT_AGE_MS = 10_000;
export const VERIFY_TIMEOUT_MS = 2_000;
export const VERIFY_INTERVAL_MS = 150;
/** Moves smaller than this, in physical pixels, leave the pointer where it is. */
export const POINTER_MOVE_TOLERANCE_PX = 4;

/** tool_result.outcome in the message schema. */
export type ClickOutcome =
  "verified" | "not_verified" | "blocked" | "cancelled" | "failed" | "declined" | "paused";
export type DriverResult = { ok: true; method: "invoke" | "mouse" } | { ok: false };

export type SemanticInput = { kind: "control"; ref: string; state: DesiredControlState };

export type NativeInput =
  | { kind: "type_text"; text: string }
  | {
      kind: "press_key";
      key: "Tab" | "Shift+Tab" | "Left" | "Right" | "Up" | "Down" | "Home" | "End";
    }
  | { kind: "scroll"; direction: "up" | "down"; pages: number }
  | SemanticInput;

export interface InputProposal {
  call_id: string;
  based_on_frame_id: string | null;
  snapshot_id: string;
  input: NativeInput;
}

/** Independent boundary check; malformed proposals never reach the native host. */
export function validNativeInput(value: unknown): value is NativeInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const count = Object.keys(v).length;
  if (v.kind === "control")
    return (
      count === 3 &&
      typeof v.ref === "string" &&
      /^e[1-9][0-9]?(?![\s\S])/u.test(v.ref) &&
      ["checked", "unchecked", "selected", "expanded", "collapsed"].includes(v.state as string)
    );
  if (v.kind === "type_text")
    return (
      count === 2 &&
      typeof v.text === "string" &&
      [...v.text].length >= 1 &&
      [...v.text].length <= 256 &&
      !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(
        v.text,
      )
    );
  if (v.kind === "press_key")
    return (
      count === 2 &&
      ["Tab", "Shift+Tab", "Left", "Right", "Up", "Down", "Home", "End"].includes(v.key as string)
    );
  return (
    v.kind === "scroll" &&
    count === 3 &&
    (v.direction === "up" || v.direction === "down") &&
    typeof v.pages === "number" &&
    Number.isInteger(v.pages) &&
    v.pages >= 1 &&
    v.pages <= 3
  );
}

export interface ActionDriver {
  /** Moves the real pointer to the target and clicks it. Must stop on abort. */
  click(target: NativeTarget, signal: AbortSignal): Promise<DriverResult>;
  control?(
    target: NativeTarget,
    desired: DesiredControlState,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; blocked?: boolean }>;
  input?(
    target: Omit<FocusedInputTarget, "windowBounds">,
    value: NativeInput,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; blocked?: boolean }>;
}

export interface ClickProposal {
  call_id: string;
  based_on_frame_id: string | null;
  snapshot_id: string;
  target: { ref: string };
  expect: { name: string };
}

export interface PointProposal {
  call_id: string;
  based_on_frame_id: string | null;
  snapshot_id: string;
  target: { ref: string };
  label: string;
}

export interface PointResult {
  ok: boolean;
  detail: string;
}

export interface PointerTarget {
  /** Paints the cursor and ring over a resolved control. Aborting signal must hide it. */
  show(target: NativeTarget, label: string, signal: AbortSignal): Promise<PointResult>;
  clear(): void;
}

export interface ReadResult {
  ok: boolean;
  detail: string;
  snapshot_id?: string;
  /** The window that was read. Stays in main. */
  windowId?: string;
}
export interface ClickResult {
  ok: boolean;
  outcome: ClickOutcome;
  detail: string;
  /** Why nothing ran, for the action log. Not sent to the worker. */
  reason?: GateReason;
}

export interface ScreenActionsOptions {
  reader: Pick<
    UiaReader,
    "capture" | "resolveTarget" | "locate" | "namesIn" | "invalidate" | "resolveInputTarget"
  >;
  driver: ActionDriver;
  /** Optional click-through pointer overlay for show_annotation. */
  pointer?: PointerTarget;
  /** Fail closed: Windows, the opt-in flag and screen consent. */
  enabled: () => boolean;
  canClick: () => boolean;
  /** The shared dispatch gate. */
  gate: DispatchGate;
  /** Asks the user about a risky control. Without it those are refused. */
  review?: RequestReview;
  /** Brings the target's window back in front after the user answered in the bar. */
  refocus?: (
    target: { windowId: string; processId: number; processName: string },
    signal: AbortSignal,
  ) => Promise<boolean>;
  pointerTtlMs?: number;
  pointerCheckIntervalMs?: number;
  now?: () => number;
  timing?: { record(event: TimingRecordInput): void };
  maxSnapshotAgeMs?: number;
  verifyTimeoutMs?: number;
  verifyIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface Snapshot {
  id: string;
  taskId: string;
  atMs: number;
  names: Set<string>;
  /** Which window was read and where it was, to refuse one that has changed or moved since. */
  windowId: string;
  processId: number;
  bounds: UiaBounds;
  dialog?: DialogText;
  app?: string;
  controls: Map<string, { name: string; type: string }>;
}

/** What the gate needs to know about the target found on a fresh read. */
interface FreshTarget {
  windowId: string;
  processId: number;
  windowBounds: UiaBounds;
  runtimeId?: string;
}
/** What the gate checks a found control with, right before the dispatch. */
interface GateNames {
  labels?: Label[];
  dialog?: DialogText;
  approvedRisk?: RiskClass;
}
interface FoundControl {
  target: NativeTarget;
  names: GateNames;
}
/** One proposed action on a control, for finding it and for asking the user. */
interface ControlRequest {
  kind: "click_element" | "desktop_input";
  callId: string;
  ref: string;
  requireState?: boolean;
  /** What will happen, without the app: Click "Send". */
  describe: (name: string) => string;
  /** Why this control cannot be acted on after all. */
  refuse: (target: NativeTarget) => ClickResult | null;
  stopped: ClickResult;
}
/** The exact control and the question around it: an approval counts for these only. */
const identityOf = (t: NativeTarget) =>
  JSON.stringify([
    ...[t.windowId, t.processId, t.runtimeId, t.element.type, t.element.name],
    t.dialog ? [t.dialog.title, t.dialog.text, t.dialog.complete] : null,
  ]);
/** What the dialog asks, for the user only; without it "Yes" says nothing. */
function questionOf(dialog: DialogText | undefined): ReviewField[] {
  if (!dialog) return [];
  const value = [dialog.title, ...dialog.text].filter((part) => part.trim()).join("\n");
  return [
    ...(value ? [{ label: "Dialog", value }] : []),
    ...(dialog.complete ? [] : [{ label: "Note", value: "Some of the dialog could not be read." }]),
  ];
}

/** What the action log says about a target; filled in as it becomes known. */
type LogTarget = Pick<ActionEntry, "app" | "element" | "operation" | "textLength">;

function moved(a: UiaBounds, b: UiaBounds): boolean {
  const t = POINTER_MOVE_TOLERANCE_PX;
  return (
    Math.abs(a.x - b.x) > t ||
    Math.abs(a.y - b.y) > t ||
    Math.abs(a.width - b.width) > t ||
    Math.abs(a.height - b.height) > t
  );
}

const blocked = (detail: string, reason?: GateReason): ClickResult => ({
  ok: false,
  outcome: "blocked",
  detail,
  ...(reason ? { reason } : {}),
});
const cancelled: ClickResult = {
  ok: false,
  outcome: "cancelled",
  detail: "Stopped, so BitBot did not finish or check the click.",
  reason: "stopped",
};

export class ScreenActions {
  private latest: Snapshot | null = null;
  private busy = false;
  get isBusy(): boolean {
    return this.busy;
  }
  /** Aborted by cancel(): Stop, a new task, a pause or lost consent. */
  private gate = new AbortController();
  /** A separate signal lets us clear a pointer without invalidating the screen read. */
  private pointerGate = new AbortController();
  /** Only the newest read may set or clear the snapshot. */
  private readGeneration = 0;
  /**
   * The reader drops a resolve that a newer one overtakes, so point, click and
   * input take turns: a point followed at once by a click or input must not fail.
   */
  private resolveQueue: Promise<unknown> = Promise.resolve();
  private readonly dispatchGate: DispatchGate;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: ScreenActionsOptions) {
    this.dispatchGate = options.gate;
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * Stop, a new task or lost consent: no earlier read may be clicked. At the
   * end of a turn the bridge passes keepPointer, so a pointer the model showed
   * while still speaking stays up until its target changes or it expires.
   */
  cancel(options: { keepPointer?: boolean } = {}): void {
    this.latest = null;
    this.readGeneration += 1;
    this.gate.abort();
    this.gate = new AbortController();
    this.options.reader.invalidate();
    if (!options.keepPointer) this.clearPointer();
  }

  /** Input re-reads focus through the same queue, so it cannot cancel a point or a click. */
  private resolveInputTarget(snapshotId: string, signal: AbortSignal) {
    const run = this.resolveQueue.then(() =>
      signal.aborted ? null : this.options.reader.resolveInputTarget(snapshotId, signal),
    );
    this.resolveQueue = run.catch(() => null);
    return run;
  }

  private resolveTarget(
    snapshotId: string,
    ref: string,
    signal: AbortSignal,
    requireState = false,
  ) {
    const run = this.resolveQueue.then(() =>
      signal.aborted
        ? null
        : this.options.reader.resolveTarget(snapshotId, ref, signal, requireState),
    );
    this.resolveQueue = run.catch(() => null);
    return run;
  }

  /**
   * The gate's word on this action now. `target` is what a fresh read found,
   * null if it is gone, or undefined before that read has been made.
   */
  private check(
    kind: ActionKind,
    snapshot: Snapshot,
    target: FreshTarget | null | undefined,
    signal: AbortSignal,
    names: GateNames = {},
  ): GateDecision {
    const { windowId, processId, bounds } = snapshot;
    const expected = { windowId, processId, bounds };
    return this.dispatchGate.check(
      {
        kind,
        taskId: snapshot.taskId,
        permitted:
          this.options.enabled() && (kind === "show_annotation" || this.options.canClick()),
        observation: {
          ageMs: this.now() - snapshot.atMs,
          maxAgeMs: this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS,
        },
        window: {
          expected,
          current:
            target === undefined
              ? expected
              : target && {
                  windowId: target.windowId,
                  processId: target.processId,
                  bounds: target.windowBounds,
                },
        },
        ...(target?.runtimeId ? { targetId: target.runtimeId } : {}),
        ...names,
      },
      signal,
    );
  }

  /**
   * Finds the control on a fresh read and asks the gate. For a risky one the
   * user is asked, and then everything is read and checked again: an approval
   * counts only for the control and the risk it was given for. The caller asks
   * the gate once more, in the same turn of the event loop as the dispatch.
   */
  private async find(
    request: ControlRequest,
    snapshot: Snapshot,
    signal: AbortSignal,
  ): Promise<FoundControl | ClickResult> {
    const { kind } = request;
    const { review, refocus } = this.options;
    let approved: { target: string; risk: RiskClass } | undefined;
    for (;;) {
      const target = await this.resolveTarget(
        snapshot.id,
        request.ref,
        signal,
        request.requireState,
      );
      if (signal.aborted) return this.halted(request.stopped);
      if (!target) return refusalFor(this.check(kind, snapshot, null, signal));
      const refused = request.refuse(target);
      if (refused) return refused;
      const { name } = target.element;
      const names: GateNames = { labels: [target.element], dialog: target.dialog };
      const identity = identityOf(target);
      if (approved && approved.target !== identity) return refusal("target_changed");
      if (approved) names.approvedRisk = approved.risk;
      const verdict = this.check(kind, snapshot, target, signal, names);
      if (verdict.decision === "allow") return { target, names };
      if (verdict.reason === "dry_run") await this.showWould(target, kind);
      if (verdict.decision === "refuse" || !review || approved) return refusalFor(verdict);

      const app = snapshot.app || "the window in front";
      const before = this.now();
      const answer = await review(
        {
          taskId: snapshot.taskId,
          callId: request.callId,
          kind,
          destination: app,
          target: identity,
          summary: `${request.describe(name)} in ${app}`,
          content: [
            { label: "App", value: app },
            { label: target.element.type, value: name },
            ...questionOf(target.dialog),
          ],
          risk: verdict.risk,
        },
        signal,
      );
      if (signal.aborted) return this.halted(request.stopped);
      if (answer !== "approved") return refusal(reviewReason(answer));
      // The user's reading time does not age the screen read; everything it says is re-read below.
      snapshot.atMs += this.now() - before;
      approved = { target: identity, risk: verdict.risk };
      // Answering put BitBot's bar in front.
      const { windowId, processId } = target;
      const back = await refocus?.({ windowId, processId, processName: app }, signal);
      if (signal.aborted) return this.halted(request.stopped);
      if (back === false) return refusal("target_changed");
    }
  }

  /** A dry run: point at what would have been used. */
  private async showWould(target: NativeTarget, kind: ControlRequest["kind"]): Promise<void> {
    if (!this.options.pointer) return;
    this.pointerGate.abort();
    const paint = (this.pointerGate = new AbortController());
    const what = kind === "click_element" ? "click here" : "change this";
    await this.paint(target, `Dry run: BitBot would ${what}`, paint).catch(() => {});
  }

  /** Interrupted before anything was dispatched, by Stop or by the user taking over. */
  private halted(stopped: ClickResult): ClickResult {
    return this.dispatchGate.paused ? refusal("paused") : stopped;
  }

  private describeTarget(into: LogTarget, snapshot: Snapshot, ref?: string): void {
    if (snapshot.app) into.app = snapshot.app;
    const control = ref === undefined ? undefined : snapshot.controls.get(ref);
    if (control) into.element = elementName(control.type, control.name);
  }

  private logged(
    taskId: string,
    kind: ActionKind,
    target: LogTarget,
    result: ClickResult,
  ): ClickResult {
    this.dispatchGate.record({
      taskId,
      kind,
      ...target,
      outcome: result.outcome,
      ...(result.reason ? { reason: result.reason } : {}),
    });
    return result;
  }

  /** Hide any active pointer overlay and cancel a pending paint. */
  clearPointer(): void {
    this.pointerGate.abort();
    this.pointerGate = new AbortController();
    this.options.pointer?.clear();
  }

  async point(
    taskId: string,
    proposal: PointProposal,
    callerSignal: AbortSignal,
  ): Promise<PointResult> {
    if (!this.options.enabled()) {
      return {
        ok: false,
        detail: "BitBot can point only while you share the screen and desktop actions are on.",
      };
    }
    const pointer = this.options.pointer;
    if (!pointer) {
      return {
        ok: false,
        detail: "Pointing on screen is not available yet in this version of BitBot.",
      };
    }
    const snapshot = this.latest;
    if (!snapshot || snapshot.id !== proposal.snapshot_id || snapshot.taskId !== taskId) {
      return { ok: false, detail: "That screen read is not current. Read the screen again first." };
    }
    if (this.now() - snapshot.atMs > (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS)) {
      return { ok: false, detail: "That screen read is too old. Read the screen again first." };
    }
    const early = this.check("show_annotation", snapshot, undefined, callerSignal);
    if (early.decision !== "allow") return { ok: false, detail: refusalFor(early).detail };
    this.pointerGate.abort();
    const paint = (this.pointerGate = new AbortController());
    const resolveSignal = AbortSignal.any([callerSignal, this.gate.signal, paint.signal]);
    if (resolveSignal.aborted) return { ok: false, detail: "Stopped." };
    const target = await this.resolveTarget(
      proposal.snapshot_id,
      proposal.target.ref,
      resolveSignal,
    );
    if (resolveSignal.aborted) return { ok: false, detail: "Stopped." };
    if (!this.options.enabled()) {
      return { ok: false, detail: "Screen sharing is paused, so BitBot did not point." };
    }
    const verdict = this.check("show_annotation", snapshot, target, resolveSignal);
    if (!target || verdict.decision !== "allow")
      return { ok: false, detail: refusalFor(verdict).detail };
    return this.paint(target, proposal.label, paint);
  }

  /**
   * Shows the pointer. Once resolved, only clearPointer (Stop, a new task,
   * pause, a newer point or a display change), the watcher or the lifetime
   * hides it; the end of the turn does not.
   */
  private async paint(
    target: NativeTarget,
    label: string,
    paint: AbortController,
  ): Promise<{ ok: boolean; detail: string }> {
    const pointer = this.options.pointer!;
    const signal = AbortSignal.any([
      paint.signal,
      AbortSignal.timeout(this.options.pointerTtlMs ?? 10_000),
    ]);
    let shown = false;
    try {
      const result = await pointer.show(target, label, signal);
      shown = result.ok && !signal.aborted;
      // Watch only a painted pointer, so a repaint never races the first paint.
      if (shown) void this.watchPointer(pointer, target, label, paint, signal);
      return result;
    } finally {
      if (!shown) paint.abort();
    }
  }

  /**
   * Re-reads the window in front while the pointer shows. The pointer moves
   * with its control when the window moves or resizes, and hides when the
   * window or control is gone, another window comes to the front, sharing
   * pauses, or a repaint fails.
   */
  private async watchPointer(
    pointer: PointerTarget,
    target: NativeTarget,
    label: string,
    paint: AbortController,
    signal: AbortSignal,
  ) {
    let current = target;
    try {
      while (!signal.aborted) {
        await delay(this.options.pointerCheckIntervalMs ?? 750, undefined, { signal, ref: false });
        if (!this.options.enabled()) return paint.abort();
        const found = await this.options.reader.locate(current, signal);
        if (signal.aborted) return;
        if (!found) return paint.abort();
        if (!moved(current.element.bounds, found.element.bounds)) continue;
        const result = await pointer.show(found, label, signal);
        if (signal.aborted) return;
        if (!result.ok) return paint.abort();
        current = found;
      }
    } catch {
      paint.abort();
    }
  }

  /** The caller's signal, also aborted by cancel(). */
  private guard(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.gate.signal]);
  }

  async read(taskId: string, callerSignal: AbortSignal): Promise<ReadResult> {
    const notSharing = { ok: false, detail: "BitBot can read the screen only while you share it." };
    if (!this.options.enabled()) return notSharing;
    const signal = this.guard(callerSignal);
    const generation = ++this.readGeneration;
    const snapshot = await this.options.reader.capture(signal);
    if (signal.aborted) return { ok: false, detail: "Stopped." };
    // Sharing may have been paused while the read ran: publish nothing.
    if (!this.options.enabled()) {
      if (generation === this.readGeneration) this.latest = null;
      return notSharing;
    }
    if (generation !== this.readGeneration)
      return { ok: false, detail: "A newer screen read replaced this one." };
    if (!snapshot) {
      this.latest = null;
      return { ok: false, detail: "The window in front could not be read." };
    }
    this.latest = {
      id: snapshot.id,
      taskId,
      atMs: this.now(),
      names: new Set(snapshot.elements.map((e) => e.name)),
      windowId: snapshot.windowId,
      processId: snapshot.processId,
      bounds: snapshot.bounds,
      dialog: snapshot.dialog,
      app: snapshot.processName,
      controls: new Map(snapshot.elements.map((e) => [e.ref, { name: e.name, type: e.type }])),
    };
    this.mark("screen_observed", taskId);
    const detail = snapshot.elements
      .map(
        (e) =>
          `${e.ref} ${e.type} ${JSON.stringify(e.name)}${e.state ? ` [state: ${e.state}]` : ""}`,
      )
      .join("\n");
    const hint = snapshot.inputAvailable
      ? "Supported focused editor available for desktop_input."
      : "";
    return {
      ok: true,
      snapshot_id: snapshot.id,
      windowId: snapshot.windowId,
      detail: [detail, hint].filter(Boolean).join("\n") || "No controls were found.",
    };
  }

  async click(
    taskId: string,
    proposal: ClickProposal,
    callerSignal: AbortSignal,
  ): Promise<ClickResult> {
    const target: LogTarget = {};
    const result = await this.runClick(taskId, proposal, callerSignal, target);
    return this.logged(taskId, "click_element", target, result);
  }

  private async runClick(
    taskId: string,
    proposal: ClickProposal,
    callerSignal: AbortSignal,
    logTarget: LogTarget,
  ): Promise<ClickResult> {
    if (!this.options.enabled())
      return blocked(
        "BitBot can click only while you share the screen and clicking is on.",
        "not_permitted",
      );
    if (!this.options.canClick())
      return blocked("Clicking was not allowed for this session.", "not_permitted");
    if (this.busy) return blocked("BitBot is already clicking something.");
    this.mark("action_proposed", taskId);
    const snapshot = this.latest;
    if (!snapshot || snapshot.id !== proposal.snapshot_id || snapshot.taskId !== taskId)
      return blocked(
        "That screen read is not current. Read the screen again first.",
        "stale_frame",
      );
    this.describeTarget(logTarget, snapshot, proposal.target.ref);
    // One read allows one click attempt, whatever happens next.
    this.latest = null;
    if (this.now() - snapshot.atMs > (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS))
      return blocked("That screen read is too old. Read the screen again first.", "stale_frame");
    const expected = proposal.expect.name;
    if (snapshot.names.has(expected))
      return blocked(`"${expected}" is already showing, so a click could not be checked.`);
    const signal = this.guard(callerSignal);
    if (signal.aborted) return cancelled;
    // Refuse before the next read what cannot run anyway: a pause, an old task, a risky name.
    const label = snapshot.controls.get(proposal.target.ref);
    const early = this.check("click_element", snapshot, undefined, signal, {
      labels: label === undefined ? [] : [label],
      dialog: snapshot.dialog,
    });
    const mayAsk = early.decision === "review" && this.options.review;
    const dryRun = early.reason === "dry_run"; // still found, to point at it
    if (label !== undefined && early.decision !== "allow" && !mayAsk && !dryRun)
      return refusalFor(early);
    this.busy = true;
    try {
      const found = await this.find(
        {
          kind: "click_element",
          callId: proposal.call_id,
          ref: proposal.target.ref,
          describe: (name) => `Click ${JSON.stringify(name)}`,
          refuse: (target) => {
            if (target.visibleNames.includes(expected))
              return blocked(`"${expected}" is already showing, so a click could not be checked.`);
            if (!this.options.enabled())
              return blocked("Screen sharing is paused, so nothing was clicked.", "not_permitted");
            if (!this.options.canClick())
              return blocked("Clicking was not allowed for this session.", "not_permitted");
            return null;
          },
          stopped: cancelled,
        },
        snapshot,
        signal,
      );
      if ("outcome" in found) return found;
      const { target, names } = found;
      // The last word, in the same turn of the event loop as the dispatch.
      const verdict = this.check("click_element", snapshot, target, signal, names);
      if (verdict.decision !== "allow") return refusalFor(verdict);
      const result = await this.options.driver.click(target, signal);
      if (signal.aborted) return cancelled;
      if (!result.ok)
        return { ok: false, outcome: "failed", detail: "Windows did not accept the click." };
      this.mark("input_dispatched", taskId);
      const outcome = await this.verify(target, expected, signal);
      if (outcome === "cancelled") return cancelled;
      const name = JSON.stringify(target.element.name);
      if (outcome === "verified") {
        this.mark("verified_action", taskId);
        return {
          ok: true,
          outcome,
          detail: `Clicked ${name}. "${expected}" is now showing.`,
        };
      }
      return {
        ok: false,
        outcome,
        detail: `Clicked ${name}, but "${expected}" did not appear, so the result is not confirmed.`,
      };
    } finally {
      this.busy = false;
    }
  }

  async input(
    taskId: string,
    proposal: InputProposal,
    callerSignal: AbortSignal,
  ): Promise<ClickResult> {
    const target: LogTarget = {};
    const result = await this.runInput(taskId, proposal, callerSignal, target);
    return this.logged(taskId, "desktop_input", target, result);
  }

  private async runInput(
    taskId: string,
    proposal: InputProposal,
    callerSignal: AbortSignal,
    logTarget: LogTarget,
  ): Promise<ClickResult> {
    const stopped: ClickResult = {
      ok: false,
      outcome: "cancelled",
      reason: "stopped",
      detail: "Input stopped; any already dispatched input may remain.",
    };
    if (!this.options.enabled() || !this.options.canClick())
      return blocked("Native input is not allowed for this session.", "not_permitted");
    if (
      this.busy ||
      !validNativeInput(proposal.input) ||
      (proposal.input.kind === "control"
        ? !this.options.driver.control
        : !this.options.driver.input)
    )
      return blocked("Native input is busy, unavailable or unsupported.");
    const { input } = proposal;
    logTarget.operation = input.kind;
    if (input.kind === "type_text") logTarget.textLength = [...input.text].length;
    const snapshot = this.latest;
    if (!snapshot || snapshot.id !== proposal.snapshot_id || snapshot.taskId !== taskId)
      return blocked(
        "That screen read is not current. Read the screen again first.",
        "stale_frame",
      );
    this.describeTarget(logTarget, snapshot, input.kind === "control" ? input.ref : undefined);
    this.latest = null;
    if (this.now() - snapshot.atMs > (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS))
      return blocked("That screen read is too old. Read the screen again first.", "stale_frame");
    const signal = this.guard(callerSignal);
    if (signal.aborted) return stopped;
    const early = this.check("desktop_input", snapshot, undefined, signal);
    const showable = early.reason === "dry_run" && input.kind === "control";
    if (early.decision !== "allow" && !showable) return refusalFor(early);
    this.busy = true;
    const generation = this.readGeneration;
    let dispatchStarted = false;
    try {
      // Inside try, so a timing log failure cannot leave input marked busy.
      this.mark("action_proposed", taskId);
      const op = proposal.input;
      if (op.kind === "control") {
        const found = await this.find(
          {
            kind: "desktop_input",
            callId: proposal.call_id,
            ref: op.ref,
            requireState: true,
            describe: (name) => `Set ${JSON.stringify(name)} to ${op.state}`,
            refuse: (target) => {
              if (
                !canSetControlState(target.element.state, op.state) ||
                !this.options.enabled() ||
                !this.options.canClick()
              )
                return blocked(
                  "The control changed, already matches, or does not support this state.",
                );
              if (this.readGeneration !== generation || this.latest !== null)
                return blocked("A newer screen read replaced this one.");
              return null;
            },
            stopped,
          },
          snapshot,
          signal,
        );
        if ("outcome" in found) return found;
        const { target, names } = found;
        const remaining =
          (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS) - (this.now() - snapshot.atMs);
        if (remaining <= 0)
          return blocked("That screen read expired. Read the screen again first.", "stale_frame");
        const verdict = this.check("desktop_input", snapshot, target, signal, names);
        if (verdict.decision !== "allow") return refusalFor(verdict);
        dispatchStarted = true;
        const dispatchSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(remaining))]);
        const result = await this.options.driver.control!(target, op.state, dispatchSignal);
        if (signal.aborted || !this.options.enabled() || !this.options.canClick()) return stopped;
        if (result.blocked)
          return blocked("Windows refused the control operation before dispatch.");
        if (!result.ok)
          return {
            ok: false,
            outcome: "failed",
            detail: "Control outcome unknown. Do not repeat automatically.",
          };
        this.mark("input_dispatched", taskId);
        const deadline = this.now() + (this.options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS);
        while (this.now() < deadline) {
          if (signal.aborted || !this.options.enabled() || !this.options.canClick()) return stopped;
          const readSignal = AbortSignal.any([
            signal,
            AbortSignal.timeout(Math.max(1, Math.ceil(deadline - this.now()))),
          ]);
          const updated = await this.options.reader.locate(target, readSignal);
          if (signal.aborted || !this.options.enabled() || !this.options.canClick()) return stopped;
          if (updated?.element.state === op.state && this.now() <= deadline) {
            this.mark("verified_action", taskId);
            return {
              ok: true,
              outcome: "verified",
              detail: `Control ${JSON.stringify(target.element.name)} is now ${op.state}.`,
            };
          }
          if (!updated) break;
          await this.sleep(this.options.verifyIntervalMs ?? VERIFY_INTERVAL_MS);
        }
        return {
          ok: false,
          outcome: "not_verified",
          detail:
            "Windows accepted the control operation; the state was not verified. Do not repeat automatically.",
        };
      }
      const target = await this.resolveInputTarget(snapshot.id, signal);
      if (signal.aborted) return this.halted(stopped);
      if (!target) return refusalFor(this.check("desktop_input", snapshot, null, signal));
      if (!this.options.enabled() || !this.options.canClick())
        return blocked("Native input is no longer allowed.", "not_permitted");
      // A newer observation supersedes this request even if its focus is identical.
      if (this.readGeneration !== generation || this.latest !== null)
        return blocked("A newer screen read replaced this one.");
      const remaining =
        (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS) - (this.now() - snapshot.atMs);
      if (remaining <= 0)
        return blocked("That screen read expired. Read the screen again first.", "stale_frame");
      const verdict = this.check("desktop_input", snapshot, target, signal);
      if (verdict.decision !== "allow") return refusalFor(verdict);
      dispatchStarted = true;
      const dispatchSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(remaining))]);
      const { windowId, processId, runtimeId } = target;
      const result = await this.options.driver.input!(
        { windowId, processId, runtimeId },
        op,
        dispatchSignal,
      );
      if (signal.aborted) return stopped;
      if (result.blocked) return blocked("Windows refused input before dispatch.");
      if (result.ok) this.mark("input_dispatched", taskId);
      return {
        ok: false,
        outcome: result.ok ? "not_verified" : "failed",
        detail: result.ok
          ? "Windows accepted the input; its effect was not independently verified. Do not repeat automatically."
          : "Native input was refused or its outcome is unknown. Do not repeat automatically.",
      };
    } catch {
      return signal.aborted
        ? stopped
        : {
            ok: false,
            outcome: "failed",
            detail: "Native input outcome is unknown. Do not repeat automatically.",
          };
    } finally {
      if (dispatchStarted && !signal.aborted) {
        // Any read taken during dispatch may describe pre-input state.
        this.latest = null;
        this.readGeneration += 1;
        this.options.reader.invalidate();
      }
      this.busy = false;
    }
  }

  private async verify(
    target: NativeTarget,
    expected: string,
    signal: AbortSignal,
  ): Promise<"verified" | "not_verified" | "cancelled"> {
    const deadline = this.now() + (this.options.verifyTimeoutMs ?? VERIFY_TIMEOUT_MS);
    for (;;) {
      // A pause stops the checking: no reads of a screen the user stopped sharing.
      if (signal.aborted || !this.options.enabled()) return "cancelled";
      const remaining = deadline - this.now();
      if (remaining <= 0) return "not_verified";
      // Each read gets only what is left of the window, and is stopped after it.
      const readSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(remaining))]);
      const names = await this.options.reader.namesIn(
        target.windowId,
        target.processId,
        readSignal,
      );
      if (signal.aborted || !this.options.enabled()) return "cancelled";
      if (this.now() > deadline) return "not_verified";
      if (names?.includes(expected)) return "verified";
      await this.sleep(this.options.verifyIntervalMs ?? VERIFY_INTERVAL_MS);
    }
  }

  private mark(stage: TimingRecordInput["stage"], taskId: string): void {
    this.options.timing?.record({ domain: "desktop", tsMs: this.now(), stage, taskId });
  }
}
