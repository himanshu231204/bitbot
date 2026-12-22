/**
 * The dispatch gate (#36): one synchronous decision that every action passes
 * right before main dispatches it. No model call, no I/O, no waiting.
 *
 *   const gate = new DispatchGate({ isActive, targetChanged, log });
 *   const { decision, reason, risk } = gate.check(request, signal);
 *
 * - `allow`: dispatch now, in the same turn of the event loop.
 * - `review`: ask the user first, then check again with `approvedRisk` set to
 *   the risk they saw and `approvedTarget` to targetOf(the request they saw).
 *   The risk alone is only a class: an approved "Send" would fit any other
 *   Send button. A caller with no way to ask refuses instead.
 * - `refuse`: do nothing. REASON_DETAIL[reason] is what the model is told and
 *   outcomeOf(reason) is the tool_result outcome.
 *
 * Check again after every wait (a dialog, a fresh read): the answer holds only
 * for the moment it was given. The gate adds to a tool's own checks; it does
 * not replace them.
 *
 * Text from the screen, a page or a tool result may go in `labels` and
 * `dialog`, where it can only raise the risk. `permitted`, `approvedRisk`,
 * `approvedTarget` and the task state must come from main's own state and
 * dialogs.
 */
import { createHash } from "node:crypto";

import type { ActionEntry } from "./action-log";
import {
  RISKS,
  classifyRisk,
  isNamed,
  isShell,
  worse,
  type DialogText,
  type Label,
  type RiskClass,
} from "./risk-rules";

export { classifyRisk, type DialogText, type Label, type RiskClass };

export const ACTION_KINDS = [
  "draw_on_screen",
  "diagram_proposal",
  "show_annotation",
  "click_element",
  "desktop_input",
  "desktop_action",
  "browser_navigate",
  "browser_action",
  "open_app",
  "edit_file",
  "connector_tool",
] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export type GateReason =
  | "ok"
  | "needs_review"
  | "unknown_action"
  | "stopped"
  | "not_active_task"
  | "paused"
  | "dry_run"
  | "not_permitted"
  | "stale_frame"
  | "target_changed"
  | "window_changed"
  | "window_moved"
  | "account_changed"
  | "bulk_delete"
  | "review_unavailable"
  | "review_expired"
  | "review_closed"
  | "declined";

export interface WindowIdentity {
  windowId: string;
  processId: number;
  /** Physical pixels. Every kind but the drawing ones needs it. */
  bounds?: { x: number; y: number; width: number; height: number };
}

export interface GateRequest {
  kind: ActionKind;
  taskId: string;
  /** Main's own consent for this kind, read now. */
  permitted: boolean;
  /** How old the frame or screen read behind the proposal is. */
  observation?: { ageMs: number; maxAgeMs: number };
  /** The window the proposal was based on, and the one in front now (null: target not found). */
  window?: { expected: WindowIdentity | null; current: WindowIdentity | null };
  /** The account the proposal was based on, and the one in use now. */
  account?: { expected: string; current: string | null };
  /** What will be pressed: a control, an app or a connector tool. Give a control's type if known. */
  labels?: readonly Label[];
  /** The text of the dialog the control is in. Without it an "OK" or "Yes" needs a review. */
  dialog?: DialogText;
  /** What tells this target from others with the same name, such as a runtime ID. Main only. */
  targetId?: string;
  /** What the caller knows about the action. Raises the risk; never lowers it. */
  risk?: RiskClass;
  /** The risk the user approved in main's own dialog. */
  approvedRisk?: RiskClass;
  /** targetOf() of the request the user approved. If it is given, any other target is refused. */
  approvedTarget?: string;
}

export interface GateState {
  active: boolean;
  stopped: boolean;
  paused: boolean;
  /** Show what would happen and do nothing. */
  dryRun?: boolean;
}

export interface GateDecision {
  decision: "allow" | "review" | "refuse";
  reason: GateReason;
  risk: RiskClass;
}

interface KindRule {
  observed?: true;
  /** The same window in the same place. */
  window?: "place";
  /** Changes nothing, so its text is not a risk. */
  shows?: true;
  /** Presses something, so a target with no name is not understood. */
  named?: true;
  /** The least risk this kind has. */
  base?: RiskClass;
}
const RULES: Record<ActionKind, KindRule> = {
  // A frame shows whole monitors and does not say which window was in front, so
  // DesktopDrawing checks its age and monitors. A window given here must match.
  draw_on_screen: { shows: true },
  diagram_proposal: { shows: true },
  show_annotation: { observed: true, window: "place", shows: true },
  click_element: { observed: true, window: "place", named: true },
  desktop_input: { observed: true, window: "place" },
  desktop_action: { observed: true, window: "place" },
  browser_navigate: {},
  browser_action: { observed: true },
  open_app: { named: true },
  edit_file: { base: "overwrite" },
  connector_tool: { named: true },
};

/** What the model is told. Fixed text: never quotes the screen. */
export const REASON_DETAIL: Record<GateReason, string> = {
  ok: "The action may run.",
  needs_review: "The user must review this action before it runs.",
  unknown_action: "BitBot does not know that action, so nothing was done.",
  stopped: "Stopped, so nothing was done.",
  not_active_task: "That task is no longer active, so nothing was done.",
  paused: "The user has control, so nothing was done. Wait until they give control back.",
  dry_run:
    "Dry run is on, so nothing was done. Tell the user what you would have done. They can turn dry run off in BitBot's bar.",
  not_permitted: "The user has not allowed this in this session, so nothing was done.",
  stale_frame: "That screen read is too old or not current. Read the screen again first.",
  target_changed:
    "The window or control changed since you read it, so nothing was done. Read the screen again first.",
  window_changed:
    "Another window is in front now, so nothing was done. Read the screen again first.",
  window_moved:
    "The window moved or changed size since you read it, so nothing was done. Read the screen again first.",
  account_changed: "A different account is in use now, so nothing was done.",
  bulk_delete:
    "That would delete many things at once. BitBot never does that; the user can do it themselves.",
  review_unavailable:
    "That could send, publish, delete, buy, overwrite or run something, and BitBot cannot ask the user to review it here, so nothing was done. Ask the user to do this step.",
  review_expired:
    "The user did not answer the review in time, so nothing was done. Ask whether they still want it before you try again.",
  review_closed:
    "The review closed before the user answered, so nothing was done. Check where the task stands before you try again.",
  declined: "The user did not approve this, so nothing was done. Do not ask again unless they do.",
};

/** The tool_result outcome for a refusal. */
export function outcomeOf(reason: GateReason): "cancelled" | "paused" | "declined" | "blocked" {
  if (reason === "stopped" || reason === "not_active_task") return "cancelled";
  if (reason === "paused" || reason === "declined") return reason;
  if (reason === "review_expired") return "declined";
  return "blocked";
}

/** What a tool answers for anything but `allow`. */
export interface Refusal {
  ok: false;
  outcome: ReturnType<typeof outcomeOf>;
  detail: string;
  reason: GateReason;
}
export function refusal(reason: GateReason): Refusal {
  return { ok: false, outcome: outcomeOf(reason), detail: REASON_DETAIL[reason], reason };
}
/** A refusal, or for a `review` the answer of a tool that has no way to ask the user. */
export function refusalFor(verdict: GateDecision): Refusal {
  return refusal(verdict.decision === "review" ? "review_unavailable" : verdict.reason);
}

const nameOf = (label: Label): string => (typeof label === "string" ? label : label.name);

function riskOf(request: GateRequest, rule: KindRule): RiskClass {
  if (rule.shows) return "none";
  let risk = rule.base ?? "none";
  // A connector knows whether a tool only reads; if it does not say, ask.
  const hint = request.risk ?? (request.kind === "connector_tool" ? "unknown" : "none");
  risk = worse(risk, RISKS.includes(hint) ? hint : "unknown");
  if (request.kind === "open_app") {
    if (request.labels?.some((label) => isShell(nameOf(label)))) risk = worse(risk, "run_command");
  } else {
    risk = worse(risk, classifyRisk(request));
  }
  const unnamed = !request.labels?.some((label) => isNamed(nameOf(label)));
  // An empty list means the caller looked for a name and found none.
  if (unnamed && (rule.named || request.labels)) risk = worse(risk, "unknown");
  return risk;
}

/** A real window. Two unknown ones must never compare as the same. */
const known = (window: WindowIdentity | null | undefined): window is WindowIdentity =>
  !!window &&
  typeof window.windowId === "string" &&
  !/^0*$/u.test(window.windowId) &&
  Number.isSafeInteger(window.processId) &&
  window.processId > 0;
const placed = (b: WindowIdentity["bounds"]): b is NonNullable<WindowIdentity["bounds"]> =>
  !!b && [b.x, b.y, b.width, b.height].every(Number.isFinite) && b.width > 0 && b.height > 0;

/**
 * What an approval is bound to: this task, kind, window, account and control.
 * An opaque value to keep between the question and the second check.
 */
export function targetOf(request: GateRequest): string {
  const window = request.window?.expected;
  const labels = (request.labels ?? []).map((label) =>
    typeof label === "string" ? [label] : [label.name, label.type ?? null],
  );
  const { kind, taskId, targetId = null } = request;
  const account = request.account?.expected ?? null;
  return createHash("sha256")
    .update(
      JSON.stringify([
        ...[kind, taskId, targetId, account, window?.windowId ?? null, window?.processId ?? null],
        labels,
      ]),
    )
    .digest("base64url");
}

/** The whole decision, from data only. */
export function decide(request: GateRequest, state: GateState): GateDecision {
  const refuse = (reason: GateReason, risk: RiskClass = "none"): GateDecision => ({
    decision: "refuse",
    reason,
    risk,
  });
  const rule = Object.hasOwn(RULES, request.kind) ? RULES[request.kind] : null;
  if (!rule) return refuse("unknown_action");
  if (state.stopped) return refuse("stopped");
  if (!state.active) return refuse("not_active_task");
  if (state.paused) return refuse("paused");
  if (request.permitted !== true) return refuse("not_permitted");
  if (rule.observed || request.observation) {
    const seen = request.observation;
    // Written so that a missing or NaN age is refused too.
    if (!seen || !(seen.ageMs >= 0 && seen.ageMs <= seen.maxAgeMs)) return refuse("stale_frame");
  }
  if (rule.window || request.window) {
    const expected = request.window?.expected;
    const current = request.window?.current;
    if (!known(expected) || !known(current)) return refuse("target_changed");
    if (expected.windowId !== current.windowId || expected.processId !== current.processId)
      return refuse("window_changed");
    if (!rule.shows || rule.window === "place") {
      const a = expected.bounds;
      const b = current.bounds;
      if (!placed(a) || !placed(b)) return refuse("target_changed");
      if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height)
        return refuse("window_moved");
    }
  }
  if (request.account && request.account.expected !== request.account.current)
    return refuse("account_changed");
  const risk = riskOf(request, rule);
  if (risk === "bulk_delete") return refuse("bulk_delete", risk);
  // Last of the refusals, so a dry run still shows what the checks would say.
  if (state.dryRun && !rule.shows) return refuse("dry_run", risk);
  // Fail closed: what the user agreed to was something else.
  if (request.approvedTarget !== undefined && request.approvedTarget !== targetOf(request))
    return refuse("target_changed", risk);
  if (risk === "none" || request.approvedRisk === risk)
    return { decision: "allow", reason: "ok", risk };
  return { decision: "review", reason: "needs_review", risk };
}

export interface DispatchGateOptions {
  /** Whether this task may act now (WorkerBridge.mayAct). */
  isActive: (taskId: string, kind: ActionKind) => boolean;
  /** The user's dry-run setting, read for every decision. */
  dryRun?: () => boolean;
  /** The target moved or went away: whatever is drawn over it is now wrong. */
  targetChanged?: () => void;
  /** Where results are kept for the user (ActionLog). */
  log?: { record(entry: ActionEntry): void };
}

/** The gate with main's live state. One per app; every tool shares it. */
export class DispatchGate {
  private held = false;

  constructor(private readonly options: DispatchGateOptions) {}

  get paused(): boolean {
    return this.held;
  }

  /**
   * The user took control: refuse every action until resume(). Work already
   * handed to a driver is stopped by the tool's own cancel, as on Stop.
   */
  pause(): void {
    this.held = true;
  }

  resume(): void {
    this.held = false;
  }

  /** Decide now. `signal` is the task's own; an aborted one means stopped. */
  check(request: GateRequest, signal: AbortSignal): GateDecision {
    let decision: GateDecision;
    try {
      decision = decide(request, {
        active: this.options.isActive(request.taskId, request.kind) === true,
        stopped: signal.aborted,
        paused: this.held,
        dryRun: this.options.dryRun?.() ?? false,
      });
    } catch {
      return { decision: "refuse", reason: "not_active_task", risk: "none" };
    }
    if (["target_changed", "window_changed", "window_moved"].includes(decision.reason)) {
      try {
        this.options.targetChanged?.();
      } catch {
        // A drawing that cannot be cleared must not turn a refusal into an error.
      }
    }
    return decision;
  }

  /** Keep one line about how an action ended. Never throws. */
  record(entry: ActionEntry): void {
    try {
      this.options.log?.record(entry);
    } catch {
      // The log must never change what an action reports.
    }
  }
}
