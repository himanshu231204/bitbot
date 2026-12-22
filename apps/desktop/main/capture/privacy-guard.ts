/**
 * Decides whether the screen may be shared at this moment (#44, docs/privacy.md).
 *
 * It fails closed: nothing is allowed until a fresh look at the window in front
 * comes back clean, and a check that errors, times out or is overtaken allows
 * nothing. It knows nothing about frames; ScreenShare asks it before and after
 * each one.
 */
import type { PrivacyReason } from "../../shared/ipc";
import type { ForegroundObservation, WindowDetails } from "./foreground-watch";
import { isBuiltInSensitive, matchesBlockList } from "./sensitive-windows";
import type { SharedWindow } from "./window-share";

/** After this long without an answer, what was seen earlier no longer counts. */
const MAX_GAP_MS = 1500;

export interface PrivacyGuardOptions {
  /** A fresh look at the window in front, or null when it is not known. */
  observe(): Promise<ForegroundObservation | null>;
  /** The user's list, or null when it could not be read. */
  blockList(): readonly string[] | null;
  /** Called while running, only when the answer changes. Null means sharing is allowed. */
  changed(reason: PrivacyReason | null): void;
  now?: () => number;
}

export class PrivacyGuard {
  /** Null while not running. A new run makes every earlier check worthless. */
  private run: object | null = null;
  private blocked: PrivacyReason | null = "checking";
  /** The one window this session shares, or null for the whole desktop. */
  private target: SharedWindow | null = null;
  private closed = false;
  private asked = 0;
  private applied = 0;
  /**
   * What each window was when it was last in front. Only then can Windows say
   * whether it has a focused password field, so a window behind BitBot's bar is
   * judged by this, and one that has not been in front is unknown: not allowed.
   * Kept while the user has paused, because they resume from that bar.
   */
  private readonly known = new Map<string, "clean" | "password">();
  /**
   * The last window in front that was not BitBot's had a password field. It may
   * be an untitled popup, which is not reported once the bar is in front, so
   * nothing is allowed until some other window has been in front.
   */
  private passwordInFront = false;
  private answeredAt = 0;

  constructor(private readonly options: PrivacyGuardOptions) {}

  get clear(): boolean {
    return this.run !== null && this.blocked === null;
  }

  /** Why nothing is allowed, or null when sharing is allowed. */
  get reason(): PrivacyReason | null {
    return this.run === null ? "checking" : this.blocked;
  }

  /** Begin, or begin again after a pause: either way a fresh check must come first. */
  start(target: SharedWindow | null = null): void {
    this.run = {};
    // The same target object is the same consent, so pausing does not reopen a closed window.
    if (target !== this.target) this.closed = false;
    this.target = target;
    this.blocked = "checking";
  }

  stop(): void {
    this.run = null;
    this.blocked = "checking";
    this.known.clear();
    this.passwordInFront = false;
  }

  /** Look again. Returns what was in front if sharing is allowed, otherwise null. */
  async check(): Promise<ForegroundObservation | null> {
    const run = this.run;
    if (!run) return null;
    const asked = ++this.asked;
    let seen: ForegroundObservation | null = null;
    try {
      seen = await this.options.observe();
    } catch {
      // Not known, so not allowed.
    }
    if (this.run !== run || asked < this.applied) return null;
    this.applied = asked;
    const reason = this.evaluate(seen);
    if (reason !== this.blocked) {
      this.blocked = reason;
      this.options.changed(reason);
    }
    return this.run === run && this.clear ? seen : null;
  }

  private evaluate(seen: ForegroundObservation | null): PrivacyReason | null {
    if (!seen) return "check_failed";
    const now = (this.options.now ?? (() => performance.now()))();
    if (now - this.answeredAt > MAX_GAP_MS) {
      // A password field may have been focused while nobody was looking.
      for (const [id, state] of this.known) if (state === "clean") this.known.delete(id);
    }
    this.answeredAt = now;
    if (!seen.own) {
      this.known.set(key(seen.windowId, seen), seen.password ? "password" : "clean");
      this.passwordInFront = seen.password;
    }
    const { target } = this;
    const windows: (WindowDetails & { windowId: string })[] = [seen, ...(seen.above ?? [])];
    if (target) {
      const { shared } = seen;
      // Windows can give a closed window's handle to a new one, so closed is final.
      if (this.closed || !shared || shared.processId !== target.processId) {
        this.closed = true;
        return "window_closed";
      }
      if (shared.minimized) return "window_minimized";
      windows.push({ ...shared, windowId: target.windowId });
    }
    const state = (window: WindowDetails & { windowId: string }) =>
      this.known.get(key(window.windowId, window));
    if (this.passwordInFront || windows.some((window) => state(window) === "password"))
      return "password";
    if (windows.some(isBuiltInSensitive)) return "sensitive_window";
    const list = this.options.blockList();
    if (!list) return "list_unreadable";
    if (windows.some((window) => matchesBlockList(window, list))) return "blocked_window";
    // The window whose pixels leave: the shared one, or the one the user looks at.
    return state(target ? windows[windows.length - 1]! : windows[0]!) === "clean"
      ? null
      : "window_unseen";
  }
}

/** Windows reuses handles, so a window is its handle and its process. */
const key = (windowId: string, { processId }: WindowDetails) => `${windowId}:${processId}`;
