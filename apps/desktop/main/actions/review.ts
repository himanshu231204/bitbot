/**
 * The review (#39): before a consequential action, the bar shows where it goes
 * and exactly what it contains, and the user answers there.
 *
 *   const reviews = new ReviewDesk({ show, notify });
 *   const answer = await reviews.request({ taskId, callId, ... }, signal);
 *
 * Only `approved` may go on. It covers one exact request: the caller must read
 * its target again, compare it with what was approved, and ask the dispatch
 * gate again, right before it dispatches. The countdown running out means no.
 * One review is open at a time; each has its own ID and a digest of everything
 * it stands for, and an answer must carry both.
 *
 * Nothing on screen, in a page or from the worker can answer: answers come
 * only from the bar's own page, over an IPC call main validates.
 */
import { createHash, randomUUID } from "node:crypto";
import type { ReviewField, ReviewView } from "../../shared/ipc";
import type { ActionKind, GateReason, RiskClass } from "./dispatch-gate";

export interface ReviewRequest {
  taskId: string;
  /** The worker's proposal, or null when the worker did not ask for this action. */
  callId: string | null;
  kind: Exclude<ActionKind, "show_annotation">;
  /** Where it goes: an app, or a service and account. */
  destination: string;
  /** The exact native target, such as window and control. Part of the digest, never shown. */
  target?: string;
  /** One line: what will happen. */
  summary: string;
  /** Every part of what will be sent or done, whole. */
  content: ReviewField[];
  risk: RiskClass;
  /** Something to know first, such as that this may be a duplicate. */
  warning?: string;
  /** The longest the user may take while reading. Keep it under the worker's wait for this call. */
  limitMs?: number;
}
export type ReviewResult = "approved" | "declined" | "expired" | "invalidated";
/** What other code injects, to ask the user about one action. */
export type RequestReview = (request: ReviewRequest, signal: AbortSignal) => Promise<ReviewResult>;

/** Approve this soon after the review appears is a click meant for something else. */
export const MIN_APPROVE_MS = 500;
export const REVIEW_LIMIT_MS = 60_000;
/** Longer content is refused, since nobody could check it here. */
export const MAX_REVIEW_CHARS = 100_000;
const MIN_COUNTDOWN_MS = 3_000;
const MAX_COUNTDOWN_MS = 30_000;
const MS_PER_CHAR = 20;
/** The limits of review_required in the message schema. */
const NOTICE_SUMMARY = 300;
const NOTICE_MAX_MS = 60_000;

/** Three seconds, and more for a long text. The user can hold it to read on (`hold`). */
export function countdownFor(text: string): number {
  return Math.min(MAX_COUNTDOWN_MS, Math.max(MIN_COUNTDOWN_MS, text.length * MS_PER_CHAR));
}

/** The gate reason for a review that did not approve. */
export function reviewReason(result: Exclude<ReviewResult, "approved">): GateReason {
  if (result === "declined") return "declined";
  return result === "expired" ? "review_expired" : "review_closed";
}

/**
 * Hidden, control and direction-changing characters are spelled out, so the
 * text cannot look different from what is sent. The joiners that Indic text
 * and emoji need are kept.
 */
function visible(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, (ch) =>
    ch === "\n" || ch === "\t" || ch === "\u200c" || ch === "\u200d"
      ? ch
      : `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
  );
}

function digestOf(r: ReviewRequest): string {
  const fields = r.content.map(({ label, value }) => [label, value]);
  const exact = [
    ...[r.taskId, r.callId, r.kind, r.destination, r.target, r.summary, fields, r.risk],
    r.warning,
  ];
  return createHash("sha256").update(JSON.stringify(exact)).digest("hex");
}

interface Open {
  view: ReviewView;
  shownAt: number;
  closesAt: number;
  limitAt: number;
  timer: unknown;
  finish: (result: ReviewResult) => void;
}

export interface ReviewDeskOptions {
  /** Shows the review in the bar, or clears it for null. */
  show: (view: ReviewView | null) => void;
  /** Tells the worker its proposal waits. False if that task may not act. */
  notify: (
    taskId: string,
    review: {
      callId: string;
      kind: ReviewRequest["kind"];
      summary: string;
      countdownMs: number;
    },
  ) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export class ReviewDesk {
  private current: Open | null = null;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly options: ReviewDeskOptions) {
    this.now = options.now ?? (() => performance.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  get open(): boolean {
    return this.current !== null;
  }

  /** The open review with the time it has left, for a page that reloads. */
  get view(): ReviewView | null {
    return this.current && this.timed(this.current);
  }

  /** A property, so it can be handed to other code as a plain function. */
  readonly request: RequestReview = async (request, signal) => {
    const digest = digestOf(request);
    const result = await this.ask(request, digest, signal);
    // Approved means this exact request, for a task that still runs.
    const same = !signal.aborted && digestOf(request) === digest;
    return result === "approved" && !same ? "invalidated" : result;
  };

  private ask(request: ReviewRequest, digest: string, signal: AbortSignal): Promise<ReviewResult> {
    const content = request.content.map(({ label, value }) => ({
      label: visible(label),
      value: visible(value),
    }));
    const destination = visible(request.destination);
    const summary = visible(request.summary);
    const warning = visible(request.warning ?? "");
    const text = [destination, summary, warning]
      .concat(content.flatMap(({ label, value }) => [label, value]))
      .join("\n");
    if (signal.aborted || this.current || !content.length || text.length > MAX_REVIEW_CHARS)
      return Promise.resolve("invalidated");
    const limitMs = Math.max(MIN_COUNTDOWN_MS, request.limitMs ?? REVIEW_LIMIT_MS);
    const { taskId, callId, kind, risk } = request;
    if (
      callId !== null &&
      !this.options.notify(taskId, {
        callId,
        kind,
        summary: summary.slice(0, NOTICE_SUMMARY),
        countdownMs: Math.min(NOTICE_MAX_MS, Math.round(limitMs)),
      })
    )
      return Promise.resolve("invalidated");
    const countdown = Math.min(countdownFor(text), limitMs);
    const now = this.now();
    return new Promise((resolve) => {
      const close = () => this.settle(open, "invalidated");
      const open: Open = {
        view: {
          ...{ id: randomUUID(), digest, kind, destination, summary, content, risk },
          ...(warning && { warning }),
          closesInMs: countdown,
          approveInMs: MIN_APPROVE_MS,
          held: false,
        },
        shownAt: now,
        closesAt: now + countdown,
        limitAt: now + limitMs,
        timer: null,
        finish: (result) => {
          signal.removeEventListener("abort", close);
          resolve(result);
        },
      };
      this.current = open;
      signal.addEventListener("abort", close, { once: true });
      this.schedule(open);
      if (!this.show(open.view)) close();
    });
  }

  /**
   * The user's answer, from the bar. True if it was taken. The arguments come
   * from the renderer, so they are compared, never trusted.
   */
  answer(id: unknown, digest: unknown, approve: unknown): boolean {
    const open = this.current;
    if (!open || id !== open.view.id || digest !== open.view.digest) return false;
    if (approve !== true && approve !== false) return false;
    const now = this.now();
    if (now >= open.closesAt) {
      this.settle(open, "expired");
      return false;
    }
    if (approve && now - open.shownAt < MIN_APPROVE_MS) return false;
    this.settle(open, approve ? "approved" : "declined");
    return true;
  }

  /** The user is reading: wait for them, once, up to the limit. */
  hold(id: unknown): boolean {
    const open = this.current;
    if (!open || id !== open.view.id || open.view.held || this.now() >= open.closesAt) return false;
    open.closesAt = open.limitAt;
    open.view = { ...open.view, held: true };
    this.schedule(open);
    if (!this.show(this.timed(open))) this.settle(open, "invalidated");
    return true;
  }

  /** Takeover, or the end of the session: no answer counts any more. */
  invalidate(): void {
    if (this.current) this.settle(this.current, "invalidated");
  }

  private timed(open: Open): ReviewView {
    const now = this.now();
    return {
      ...open.view,
      closesInMs: Math.max(0, open.closesAt - now),
      approveInMs: Math.max(0, open.shownAt + MIN_APPROVE_MS - now),
    };
  }

  private schedule(open: Open): void {
    if (open.timer !== null) this.clearTimer(open.timer);
    open.timer = this.setTimer(
      () => this.settle(open, "expired"),
      Math.max(0, open.closesAt - this.now()),
    );
  }

  private settle(open: Open, result: ReviewResult): void {
    if (this.current !== open) return;
    this.current = null;
    if (open.timer !== null) this.clearTimer(open.timer);
    this.show(null);
    open.finish(result);
  }

  private show(view: ReviewView | null): boolean {
    try {
      this.options.show(view);
      return true;
    } catch {
      return false;
    }
  }
}
