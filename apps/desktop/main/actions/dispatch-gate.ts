/**
 * The dispatch gate (#36): one synchronous decision that every action passes
 * right before main dispatches it. No model call, no I/O, no waiting.
 *
 *   const gate = new DispatchGate({ isActive, targetChanged, log });
 *   const { decision, reason, risk } = gate.check(request, signal);
 *
 * - `allow`: dispatch now, in the same turn of the event loop.
 * - `review`: ask the user first, then check again with `approvedRisk` set to
 *   the risk they saw. A caller with no way to ask refuses instead.
 * - `refuse`: do nothing. REASON_DETAIL[reason] is what the model is told and
 *   outcomeOf(reason) is the tool_result outcome.
 *
 * Check again after every wait (a dialog, a fresh read): the answer holds only
 * for the moment it was given. The gate adds to a tool's own checks; it does
 * not replace them.
 *
 * Text from the screen, a page or a tool result may go in `labels` and
 * `context`, where it can only raise the risk. `permitted`, `approvedRisk` and
 * the task state must come from main's own state and dialogs.
 */
import type { ActionEntry } from "./action-log";

export const ACTION_KINDS = [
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

/** Ordered: a later class wins when a label matches several. */
const RISKS = [
  "none",
  "unknown",
  "overwrite",
  "run_command",
  "publish",
  "send",
  "purchase",
  "delete",
  "bulk_delete",
] as const;
export type RiskClass = (typeof RISKS)[number];

export type GateReason =
  | "ok"
  | "needs_review"
  | "unknown_action"
  | "stopped"
  | "not_active_task"
  | "paused"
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
  /** Physical pixels. */
  bounds: { x: number; y: number; width: number; height: number };
}

export interface GateRequest {
  kind: ActionKind;
  taskId: string;
  /** Main's own consent for this kind, read now. */
  permitted: boolean;
  /** How old the frame or screen read behind the proposal is. */
  observation?: { ageMs: number; maxAgeMs: number };
  /** The window the proposal was based on, and the one in front now (null: target not found). */
  window?: { expected: WindowIdentity; current: WindowIdentity | null };
  /** The account the proposal was based on, and the one in use now. */
  account?: { expected: string; current: string | null };
  /** Names of what will be pressed: a button, an app or a connector tool. */
  labels?: readonly string[];
  /** Other names in the same window. They matter when the label is only "OK" or "Yes". */
  context?: readonly string[];
  /** What the caller knows about the action. Raises the risk; never lowers it. */
  risk?: RiskClass;
  /** The risk the user approved in main's own dialog. */
  approvedRisk?: RiskClass;
}

export interface GateState {
  active: boolean;
  stopped: boolean;
  paused: boolean;
}

export interface GateDecision {
  decision: "allow" | "review" | "refuse";
  reason: GateReason;
  risk: RiskClass;
}

interface KindRule {
  observed?: true;
  window?: true;
  /** Presses something, so a target with no name is not understood. */
  named?: true;
  /** The least risk this kind has. */
  base?: RiskClass;
}
const RULES: Record<ActionKind, KindRule> = {
  show_annotation: { observed: true, window: true },
  click_element: { observed: true, window: true, named: true },
  desktop_input: { observed: true, window: true },
  desktop_action: { observed: true, window: true },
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

// --- Risk from names -------------------------------------------------------

/** Cyrillic and Greek letters that look like Latin ones, so "Dеlete" still reads as delete. */
const LOOKALIKES: Record<string, string> = {
  ...{ а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i", ѕ: "s", ԁ: "d", һ: "h" },
  ...{ ј: "j", ӏ: "l", ν: "v", ο: "o", α: "a", ε: "e", ι: "i", κ: "k", ρ: "p", τ: "t", υ: "u" },
};

/** Lower case, no accents, nuqta, accelerators, invisible or look-alike letters; one space between words. */
function normalise(text: string, splitCamel = false): string {
  const plain = text.normalize("NFKC").replace(/\p{Cf}/gu, "");
  return ` ${(splitCamel ? plain.replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 ") : plain)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u093c'’‘`]/gu, "")
    .replace(/\u0901/gu, "\u0902") // chandrabindu and anusvara are used interchangeably
    .replace(/(\p{L})&(?=\p{L})/gu, "$1")
    .replace(/[\u0370-\u052f]/gu, (ch) => LOOKALIKES[ch] ?? ch)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")} `;
}

/** Whole words or phrases; a trailing * also matches longer words. */
function words(...phrases: string[]): RegExp {
  const alternatives = phrases.map((phrase) =>
    phrase.endsWith("*")
      ? `${normalise(phrase.slice(0, -1)).trim()}[^ ]*`
      : normalise(phrase).trim(),
  );
  return new RegExp(` (?:${alternatives.join("|")})(?= )`, "u");
}

/** These mean the risk wherever they appear in a name. */
const STRONG: [RiskClass, RegExp][] = [
  [
    "delete",
    words(
      ...["delete*", "erase*", "uninstall*", "discard*", "dont save", "clear all"],
      ...["move to trash", "move to bin", "move to recycle bin"],
      ...["हटा*", "मिटा*", "डिलीट*", "डिलिट*", "रिमूव*", "अनइंस्टॉल*"],
      ...["hata*", "mitao", "mita do", "mita de*", "mitaye*", "mitaiye"],
    ),
  ],
  [
    "purchase",
    words(
      ...["buy", "purchase*", "checkout", "check out", "place order", "place your order"],
      ...["order now", "pay now", "confirm order", "confirm payment", "complete payment"],
      ...["make payment", "transfer money", "send money", "donate", "book now", "recharge*"],
      ...["खरीद*", "भुगतान*", "पेमेंट*", "ऑर्डर करें", "ऑर्डर करो", "ऑर्डर कर दो", "ऑर्डर दें"],
      ...["पैसे भेज*", "रिचार्ज*", "kharid*", "khareed*", "bhugtan*", "paise bhej*"],
      ...["payment kar*", "pay kar*", "order kar*"],
    ),
  ],
  [
    "send",
    words(
      ...["send", "reply all", "भेज*", "सेंड*", "सबमिट*", "जवाब दें", "जवाब दो", "bhej*"],
      ...["jawab do", "jawab de*", "submit kar*", "reply kar*"],
    ),
  ],
  [
    "publish",
    words(
      ...["publish*", "tweet", "retweet", "repost", "go live", "make public"],
      ...["पब्लिश*", "प्रकाशित*", "पोस्ट करें", "पोस्ट करो", "पोस्ट कर दो"],
      ...["शेयर करें", "शेयर करो", "शेयर कर दो", "post kar*", "share kar*"],
    ),
  ],
  [
    "run_command",
    words(
      ...["run as administrator", "run as admin", "run command*", "run script*"],
      ...[
        "रन करें",
        "रन करो",
        "कमांड चला*",
        "इंस्टॉल*",
        "run kar*",
        "command chala*",
        "install kar*",
      ],
    ),
  ],
  [
    "overwrite",
    words(
      ...["overwrite*", "save as", "replace all", "restore version", "restore this version"],
      ...["ओवरराइट*", "सेव*", "सहेज*", "save kar*", "replace kar*"],
    ),
  ],
];
/**
 * Everyday words that name a button when they come first or the name is short,
 * and mean little inside a long title such as "How I run ten kilometres".
 */
const WEAK: [RiskClass, RegExp][] = [
  ["delete", words("remove")],
  ["purchase", words("pay", "order", "subscribe")],
  ["send", words("submit", "reply")],
  ["publish", words("post", "share", "upload")],
  ["run_command", words("run", "execute", "install")],
  ["overwrite", words("save", "replace", "revert")],
];
const SHORT_NAME_WORDS = 4;
/** With any delete word, these make it a bulk delete. */
const MANY = words(
  ...["all", "every", "everything", "entire", "multiple"],
  ...[
    "सभी",
    "सब",
    "सारे",
    "सारी",
    "सारा",
    "sab",
    "sabhi",
    "saare",
    "saari",
    "saara",
    "sare",
    "sari",
  ],
);
const COUNTED =
  / (?:0*[2-9]|0*[1-9]\d+) (?:items?|files?|messages?|emails?|mails?|photos?|conversations?|chats?|folders?|rows?|contacts?|records?|फाइल\S*|आइटम\S*|मैसेज\S*)(?= )/u;
const BULK = words(
  ...["empty trash", "empty bin", "empty recycle bin", "empty the recycle bin", "empty folder"],
  ...["clear all data", "clear all history", "clear all messages", "clear all files"],
  ...["clear browsing data", "clear history", "clear data", "factory reset", "reset this pc"],
  ...["format disk", "format drive", "format volume", "wipe*"],
  ...["ट्रैश खाली*", "बिन खाली*", "trash khali*", "bin khali*"],
);
const JUST_CONFIRMS = words(
  ...["ok", "okay", "yes", "confirm", "continue", "proceed", "apply"],
  ...["हां", "ठीक है", "पुष्टि करें", "जारी रखें", "haan", "han", "theek hai", "thik hai"],
);
const SHELLS = words(
  ...["cmd", "command prompt", "powershell*", "pwsh*", "terminal", "bash", "wsl", "ubuntu"],
  ...["registry editor", "regedit", "task scheduler", "run"],
);

const worse = (a: RiskClass, b: RiskClass): RiskClass =>
  RISKS.indexOf(a) >= RISKS.indexOf(b) ? a : b;

function riskOfText(text: string): RiskClass {
  let risk: RiskClass = "none";
  if (BULK.test(text)) return "bulk_delete";
  const count = text.trim().split(" ").length;
  for (const [found, pattern] of STRONG) if (pattern.test(text)) risk = worse(risk, found);
  for (const [found, pattern] of WEAK) {
    const at = text.search(pattern);
    if (at === 0 || (at > 0 && count <= SHORT_NAME_WORDS)) risk = worse(risk, found);
  }
  return risk === "delete" && (MANY.test(text) || COUNTED.test(text)) ? "bulk_delete" : risk;
}
function riskOfName(name: string): RiskClass {
  const joined = normalise(name);
  const split = normalise(name, true);
  return split === joined ? riskOfText(joined) : worse(riskOfText(joined), riskOfText(split));
}

/** The worst risk any name gives. Fixed rules; no name can lower it. */
export function classifyRisk(names: {
  labels?: readonly string[];
  context?: readonly string[];
}): RiskClass {
  let risk: RiskClass = "none";
  for (const label of names.labels ?? []) {
    risk = worse(risk, riskOfName(label));
    const text = normalise(label);
    if (!names.context || !JUST_CONFIRMS.test(text) || text.replace(JUST_CONFIRMS, "").trim())
      continue;
    for (const near of names.context) {
      const found = riskOfName(near);
      // "Delete all" elsewhere in the window is not what OK does for certain.
      risk = worse(risk, found === "bulk_delete" ? "delete" : found);
    }
  }
  return risk;
}

function riskOf(request: GateRequest, rule: KindRule): RiskClass {
  if (request.kind === "show_annotation") return "none";
  let risk = rule.base ?? "none";
  // A connector knows whether a tool only reads; if it does not say, ask.
  const hint = request.risk ?? (request.kind === "connector_tool" ? "unknown" : "none");
  risk = worse(risk, RISKS.includes(hint) ? hint : "unknown");
  if (request.kind === "open_app") {
    if (request.labels?.some((name) => SHELLS.test(normalise(name))))
      risk = worse(risk, "run_command");
  } else {
    risk = worse(risk, classifyRisk(request));
  }
  const unnamed = !request.labels?.some((name) => normalise(name).trim());
  // An empty list means the caller looked for a name and found none.
  if (unnamed && (rule.named || request.labels)) risk = worse(risk, "unknown");
  return risk;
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
    if (!expected || !current) return refuse("target_changed");
    if (expected.windowId !== current.windowId || expected.processId !== current.processId)
      return refuse("window_changed");
    const a = expected.bounds;
    const b = current.bounds;
    if (a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height)
      return refuse("window_moved");
  }
  if (request.account && request.account.expected !== request.account.current)
    return refuse("account_changed");
  const risk = riskOf(request, rule);
  if (risk === "bulk_delete") return refuse("bulk_delete", risk);
  if (risk === "none" || request.approvedRisk === risk)
    return { decision: "allow", reason: "ok", risk };
  return { decision: "review", reason: "needs_review", risk };
}

export interface DispatchGateOptions {
  /** Whether this task may act now (WorkerBridge.mayAct). */
  isActive?: (taskId: string, kind: ActionKind) => boolean;
  /** The target moved or went away: whatever is drawn over it is now wrong. */
  targetChanged?: () => void;
  /** Where results are kept for the user (ActionLog). */
  log?: { record(entry: ActionEntry): void };
}

/** The gate with main's live state. One per app; every tool shares it. */
export class DispatchGate {
  private held = false;

  constructor(private readonly options: DispatchGateOptions = {}) {}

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
        active: this.options.isActive?.(request.taskId, request.kind) ?? true,
        stopped: signal.aborted,
        paused: this.held,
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
