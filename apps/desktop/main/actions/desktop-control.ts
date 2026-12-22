/** Direct RobotJS visual fallback. Main owns every frame, consent and window identity. */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import type * as Robot from "robotjs";
import { FrameLedger, virtualBounds, topologyKey, type FrameDisplay } from "../overlay/drawing";
import { unpackedScriptPath } from "./ui-automation";
import { powershellArgs, powershellEnv, powershellExecutable } from "./powershell-host";
import type { ScreenToolResult } from "./screen-tools";
import { elementName } from "./action-log";
import {
  refusal,
  refusalFor,
  targetOf,
  type DispatchGate,
  type GateDecision,
  type GateRequest,
  type Label,
  type RiskClass,
} from "./dispatch-gate";
import { controlType } from "./risk-rules";

type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };
export type Foreground = {
  windowId: string;
  processId: number;
  processName: string;
  bounds: Bounds;
  textAllowed: boolean;
  focusId?: string;
};
const keys = [
  "tab",
  "shift+tab",
  "left",
  "right",
  "up",
  "down",
  "home",
  "end",
  "escape",
  "ctrl+a",
  "ctrl+z",
  "ctrl+y",
  "ctrl+s",
] as const;
export type DesktopAction =
  | { kind: "observe" }
  | ({ kind: "click" | "right_click" | "double_click" | "move" } & Point)
  | ({ kind: "drag"; to_x: number; to_y: number } & Point)
  | ({ kind: "scroll"; direction: "up" | "down"; steps: number } & Point)
  | { kind: "type"; text: string }
  | { kind: "key"; key: (typeof keys)[number] }
  | { kind: "window"; operation: "maximize" | "minimize" | "restore" | "switch" }
  | { kind: "window"; operation: "resize"; width: number; height: number }
  | ({ kind: "range"; value: number } & Point);
/** Limit from frame to approval, and a separate one from approval to dispatch. */
const maxAge = 15_000;
const coord = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1000;
const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export function validDesktopAction(value: unknown): value is DesktopAction {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const count = Object.keys(v).length;
  const hasPoint = coord(v.x) && coord(v.y);
  switch (v.kind) {
    case "observe":
      return count === 1;
    case "click":
    case "right_click":
    case "double_click":
    case "move":
      return count === 3 && hasPoint;
    case "drag":
      return count === 5 && hasPoint && coord(v.to_x) && coord(v.to_y);
    case "scroll":
      return (
        count === 5 &&
        hasPoint &&
        (v.direction === "up" || v.direction === "down") &&
        whole(v.steps, 1, 5)
      );
    case "type":
      return (
        count === 2 &&
        typeof v.text === "string" &&
        [...v.text].length > 0 &&
        [...v.text].length <= 128 &&
        !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(
          v.text,
        )
      );
    case "key":
      return count === 2 && keys.includes(v.key as (typeof keys)[number]);
    case "window":
      return v.operation === "resize"
        ? count === 4 && whole(v.width, 200, 2048) && whole(v.height, 200, 2048)
        : count === 2 &&
            ["maximize", "minimize", "restore", "switch"].includes(v.operation as string);
    case "range":
      return (
        count === 4 &&
        hasPoint &&
        typeof v.value === "number" &&
        Number.isFinite(v.value) &&
        Math.abs(v.value) <= 1_000_000
      );
    default:
      return false;
  }
}
function inside(p: Point, b: Bounds): boolean {
  return p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;
}
function pointsFor(
  action: DesktopAction,
  displays: FrameDisplay[],
  target: Foreground,
): Point[] | null {
  if (!("x" in action)) return [];
  const box = virtualBounds(displays);
  if (!box) return null;
  const map = (x: number, y: number) => ({
    x: Math.floor(box.x + (box.width * x) / 1000),
    y: Math.floor(box.y + (box.height * y) / 1000),
  });
  const points = [map(action.x, action.y)];
  if (action.kind === "drag") points.push(map(action.to_x, action.to_y));
  return points.every((p) => inside(p, target.bounds) && displays.some((d) => inside(p, d.bounds)))
    ? points
    : null;
}
function same(a: Foreground, b: Foreground): boolean {
  return (
    a.windowId === b.windowId &&
    a.processId === b.processId &&
    a.processName === b.processName &&
    ["x", "y", "width", "height"].every(
      (k) => a.bounds[k as keyof Bounds] === b.bounds[k as keyof Bounds],
    )
  );
}
const refused = (
  detail = "Desktop operation refused, stopped or unavailable. Do not retry automatically.",
): ScreenToolResult => ({ ok: false, detail });
/** The controls under the action's points, from the host's proof. Untrusted names. */
function hitsOf(proof: string): { type: string; name: string }[] {
  try {
    const hits: unknown = JSON.parse(proof);
    return Array.isArray(hits)
      ? hits
          .filter((hit) => typeof hit?.type === "string" && typeof hit?.name === "string")
          .map(({ type, name }) => ({ type: controlType(type), name }))
      : [];
  } catch {
    return [];
  }
}
/** What the gate needs to know: names only where the action presses or drops on them. */
function gateFacts(action: DesktopAction, proof: string): { labels?: Label[]; risk?: RiskClass } {
  if (action.kind === "key" && action.key === "ctrl+s") return { risk: "overwrite" };
  return ["click", "double_click", "drag"].includes(action.kind) ? { labels: hitsOf(proof) } : {};
}
/** Kept out of the answer's text; filled in for the action log as it becomes known. */
interface LogTarget {
  app?: string;
  element?: string;
}
export class DesktopControl {
  private readonly dispatchGate: DispatchGate;
  private readonly ledger = new FrameLedger();
  private observation: {
    id: string;
    taskId: string;
    signal: AbortSignal;
    target: Foreground;
    at: number;
    frameId: string;
    displays: FrameDisplay[];
    topology: string;
  } | null = null;
  private working = false;
  private generation = 0;
  private gate = new AbortController();
  constructor(
    private readonly deps: {
      allowed: () => boolean;
      displays: () => FrameDisplay[];
      context: (signal: AbortSignal) => Promise<Foreground | null>;
      /** Brings the observed window back to the foreground and reports whether it is. */
      restore: (target: Foreground, signal: AbortSignal) => Promise<boolean>;
      check: (
        target: Foreground,
        action: DesktopAction,
        points: Point[],
        signal: AbortSignal,
      ) => Promise<string | null>;
      confirm: (
        target: Foreground,
        action: DesktopAction,
        points: Point[],
        signal: AbortSignal,
        proof: string,
      ) => Promise<boolean>;
      /** `signal` adds the dispatch deadline to `stop`; a started host is killed only on `stop`. */
      dispatch: (
        target: Foreground,
        action: DesktopAction,
        points: Point[],
        signal: AbortSignal,
        proof: string,
        stop: AbortSignal,
      ) => Promise<boolean>;
      now?: () => number;
      /** The shared dispatch gate. */
      gate: DispatchGate;
    },
  ) {
    this.dispatchGate = deps.gate;
  }
  get busy(): boolean {
    return this.working;
  }
  recordFrame(id: string, displays: FrameDisplay[]): void {
    this.ledger.record(id, displays, this.now());
  }
  clear(): void {
    this.generation++;
    this.gate.abort();
    this.gate = new AbortController();
    this.observation = null;
    this.ledger.clear();
  }
  private now(): number {
    return this.deps.now?.() ?? performance.now();
  }
  async invoke(
    taskId: string,
    frameId: unknown,
    snapshotId: unknown,
    action: unknown,
    signal: AbortSignal,
  ): Promise<ScreenToolResult> {
    const target: LogTarget = {};
    const result = await this.run(taskId, frameId, snapshotId, action, signal, target);
    if (validDesktopAction(action) && action.kind !== "observe")
      this.dispatchGate.record({
        taskId,
        kind: "desktop_action",
        operation: action.kind,
        ...target,
        ...(action.kind === "type" ? { textLength: [...action.text].length } : {}),
        outcome: result.outcome ?? (result.ok ? "not_verified" : "blocked"),
        ...(result.reason ? { reason: result.reason } : {}),
      });
    return result;
  }
  private async run(
    taskId: string,
    frameId: unknown,
    snapshotId: unknown,
    action: unknown,
    signal: AbortSignal,
    logTarget: LogTarget,
  ): Promise<ScreenToolResult> {
    if (
      !this.deps.allowed() ||
      signal.aborted ||
      this.working ||
      !validDesktopAction(action) ||
      typeof frameId !== "string" ||
      typeof snapshotId !== "string"
    )
      return refused();
    const generation = this.generation;
    const scoped = AbortSignal.any([signal, this.gate.signal]);
    const live = () => !scoped.aborted && this.deps.allowed() && generation === this.generation;
    this.working = true;
    try {
      if (action.kind === "observe") {
        this.observation = null;
        if (snapshotId !== "") return refused();
        const frame = this.ledger.lookup(frameId, this.deps.displays(), this.now());
        if (!frame.ok) return refused(frame.detail);
        const at = this.ledger.recordedAt(frameId);
        if (at === undefined) return refused();
        const topology = topologyKey(frame.displays);
        const target = await this.deps.context(scoped);
        if (
          !target ||
          !live() ||
          this.now() - at > maxAge ||
          topology !== topologyKey(this.deps.displays())
        )
          return refused();
        const id = randomUUID();
        this.observation = {
          id,
          taskId,
          signal,
          target,
          at,
          topology,
          frameId,
          displays: frame.displays,
        };
        return {
          ok: true,
          detail: `Foreground app (untrusted): ${target.processName}. Use the exact frame_id ${frameId} and visual coordinates 0–999; text field eligible: ${target.textAllowed}.`,
          snapshot_id: id,
        };
      }
      const observation = this.observation;
      if (
        !observation ||
        observation.id !== snapshotId ||
        observation.frameId !== frameId ||
        observation.taskId !== taskId ||
        observation.signal !== signal
      )
        return refused();
      this.observation = null;
      const fresh = () =>
        live() &&
        this.now() - observation.at <= maxAge &&
        observation.topology === topologyKey(this.deps.displays());
      const target = observation.target;
      logTarget.app = target.processName;
      const request = (since: number, current: Foreground | null, proof?: string): GateRequest => ({
        kind: "desktop_action",
        taskId,
        permitted: this.deps.allowed(),
        observation: { ageMs: this.now() - since, maxAgeMs: maxAge },
        window: { expected: target, current },
        // The action and the exact controls under it: what the user is shown.
        ...(proof === undefined
          ? {}
          : { targetId: JSON.stringify([action, proof]), ...gateFacts(action, proof) }),
      });
      const ask = (
        since: number,
        current: Foreground | null,
        proof?: string,
        approval?: Pick<GateRequest, "approvedRisk" | "approvedTarget">,
      ): GateDecision =>
        this.dispatchGate.check({ ...request(since, current, proof), ...approval }, scoped);
      const early = ask(observation.at, target);
      if (early.decision === "refuse") return refusalFor(early);
      if (!fresh()) return refused();
      const points = pointsFor(action, observation.displays, target);
      if (!points || (action.kind === "type" && !target.textAllowed)) return refused();
      const current = await this.deps.context(scoped);
      const unchanged = ask(observation.at, current);
      if (unchanged.decision === "refuse") return refusalFor(unchanged);
      if (!fresh() || !current || !same(target, current)) return refused();
      const proof = await this.deps.check(target, action, points, scoped);
      if (!proof || !fresh()) return refused();
      const hit = hitsOf(proof)[0];
      if (hit) logTarget.element = elementName(hit.type, hit.name);
      const proposed = ask(observation.at, current, proof);
      if (proposed.decision === "refuse") return refusalFor(proposed);
      const approval = {
        approvedRisk: proposed.risk,
        approvedTarget: targetOf(request(observation.at, current, proof)),
      };
      const approved = await this.deps.confirm(target, action, points, scoped, proof);
      // The wait for the person does not use up the frame's budget: everything
      // after approval is checked afresh against the live window and target.
      const approvedAt = this.now();
      const settled = () =>
        live() &&
        this.now() - approvedAt <= maxAge &&
        observation.topology === topologyKey(this.deps.displays());
      // Stop, a takeover or a newer task during the dialog is reported as that,
      // whatever was answered. The dialog itself still has the foreground here.
      const answered = ask(approvedAt, target, proof, approval);
      if (answered.decision !== "allow") return refusalFor(answered);
      if (!approved) return refusal("declined");
      if (!settled()) return refused();
      // The approval dialog takes the foreground; hand it back to the same window.
      const restored = await this.deps.restore(target, scoped);
      const back = ask(approvedAt, target, proof, approval);
      if (back.decision !== "allow") return refusalFor(back);
      if (!restored || !settled()) return refused();
      const after = await this.deps.context(scoped);
      const returned = ask(approvedAt, after, proof, approval);
      if (returned.decision !== "allow") return refusalFor(returned);
      if (!after || !same(target, after) || !settled()) return refused();
      const afterProof = await this.deps.check(target, action, points, scoped);
      if (afterProof !== proof || !settled()) return refused();
      const remaining = maxAge - (this.now() - approvedAt);
      if (remaining <= 0) return refused();
      const dispatchSignal = AbortSignal.any([scoped, AbortSignal.timeout(Math.ceil(remaining))]);
      // The last word, in the same turn of the event loop as the dispatch.
      const verdict = ask(approvedAt, after, afterProof, approval);
      if (verdict.decision !== "allow") return refusalFor(verdict);
      const accepted = await this.deps.dispatch(
        target,
        action,
        points,
        dispatchSignal,
        proof,
        scoped,
      );
      return accepted && live() && !dispatchSignal.aborted
        ? {
            ok: true,
            detail:
              "Desktop operation dispatched; its effect is not independently verified. Look at a fresh screen frame before another action.",
          }
        : {
            ...refused(
              "Desktop operation stopped, refused or timed out; it may already have taken effect. Look at a fresh screen frame. Do not retry automatically.",
            ),
            outcome: scoped.aborted ? ("cancelled" as const) : ("failed" as const),
          };
    } catch {
      return refused();
    } finally {
      this.working = false;
    }
  }
}

type RobotApi = Pick<
  typeof Robot,
  "updateScreenMetrics" | "getMousePos" | "setMouseDelay" | "moveMouse"
>;
/** The SDK only positions the pointer; the native host validates the hit again and dispatches a guarded batch. */
export function positionRobot(robot: RobotApi, point: Point): boolean {
  robot.updateScreenMetrics();
  robot.setMouseDelay(0);
  robot.moveMouse(point.x, point.y);
  const reached = robot.getMousePos();
  return reached.x === point.x && reached.y === point.y;
}

async function host(request: object, signal: AbortSignal): Promise<unknown> {
  if (process.platform !== "win32" || signal.aborted) return null;
  const executable = powershellExecutable(),
    env = powershellEnv();
  if (!executable || !env) return null;
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      powershellArgs(unpackedScriptPath("desktop-control.ps1")),
      { env, windowsHide: true, timeout: 4000, maxBuffer: 8192, signal, encoding: "utf8" },
      (error, stdout) => {
        if (error || signal.aborted) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(request));
  });
}
export async function windowsDesktopContext(signal: AbortSignal): Promise<Foreground | null> {
  const r = (await host({ kind: "observe" }, signal)) as Foreground | null;
  if (
    !r ||
    typeof r.windowId !== "string" ||
    !/^[1-9]\d{0,19}$/.test(r.windowId) ||
    !Number.isSafeInteger(r.processId) ||
    r.processId <= 0 ||
    typeof r.processName !== "string" ||
    r.processName.length > 128 ||
    typeof r.textAllowed !== "boolean" ||
    typeof r.focusId !== "string" ||
    !r.bounds ||
    !Object.values(r.bounds).every((v) => Number.isFinite(v)) ||
    r.bounds.width <= 0 ||
    r.bounds.height <= 0
  )
    return null;
  return r;
}
export async function windowsDesktopFocus(
  target: Pick<Foreground, "windowId" | "processId" | "processName"> & Partial<Foreground>,
  signal: AbortSignal,
): Promise<boolean> {
  const r = (await host({ kind: "focus", target }, signal)) as { ok?: boolean } | null;
  return r?.ok === true;
}
export async function windowsDesktopCheck(
  target: Foreground,
  action: DesktopAction,
  points: Point[],
  signal: AbortSignal,
): Promise<string | null> {
  const r = (await host({ kind: "check", target, action, points }, signal)) as {
    ok?: boolean;
    fingerprint?: string;
  } | null;
  return r?.ok === true && typeof r.fingerprint === "string" && r.fingerprint.length <= 4000
    ? r.fingerprint
    : null;
}
export async function windowsDesktopDispatch(
  target: Foreground,
  action: DesktopAction,
  points: Point[],
  signal: AbortSignal,
  proof: string,
  stop: AbortSignal = signal,
): Promise<boolean> {
  if (
    signal.aborted ||
    process.platform !== "win32" ||
    !validDesktopAction(action) ||
    action.kind === "observe"
  )
    return false;
  if ("x" in action && action.kind !== "range") {
    const point = points[0];
    if (!point) return false;
    const robot: RobotApi = require("robotjs");
    if (
      signal.aborted ||
      (await windowsDesktopCheck(target, action, points, signal)) !== proof ||
      signal.aborted ||
      !positionRobot(robot, point)
    )
      return false;
    // Hover may change the UI. Check again before the native host dispatches.
    if (action.kind === "move")
      return (
        (await windowsDesktopCheck(target, action, points, signal)) === proof && !signal.aborted
      );
  }
  // The deadline applies up to here. A host that has started may already have
  // sent input, so only Stop (or lost consent) kills it from now on.
  if (signal.aborted) return false;
  const r = (await host({ kind: "native", target, action, points, proof }, stop)) as {
    ok?: boolean;
  } | null;
  return !stop.aborted && r?.ok === true;
}
