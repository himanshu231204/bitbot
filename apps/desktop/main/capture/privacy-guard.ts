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

export interface PrivacyGuardOptions {
  /** A fresh look at the window in front, or null when it is not known. */
  observe(): Promise<ForegroundObservation | null>;
  /** The user's list, or null when it could not be read. */
  blockList(): readonly string[] | null;
  /** Called while running, only when the answer changes. Null means sharing is allowed. */
  changed(reason: PrivacyReason | null): void;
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
   * Windows last seen with a focused password field. When BitBot's bar takes
   * the focus the field is still on screen behind it, so such a window stays
   * blocked until it is itself in front without one. Kept while sharing is
   * paused, because the user pauses and resumes from that bar.
   */
  private readonly withPassword = new Set<string>();

  constructor(private readonly options: PrivacyGuardOptions) {}

  get clear(): boolean {
    return this.run !== null && this.blocked === null;
  }

  /** Why nothing is allowed, or null when sharing is allowed. */
  get reason(): PrivacyReason | null {
    return this.run === null ? "checking" : this.blocked;
  }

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
    if (!seen.own) {
      if (seen.password) this.withPassword.add(seen.windowId);
      else this.withPassword.delete(seen.windowId);
    }
    const { target } = this;
    const windows: WindowDetails[] = [seen];
    if (target) {
      const { shared } = seen;
      // Windows can give a closed window's handle to a new one, so closed is final.
      if (this.closed || !shared || shared.processId !== target.processId) {
        this.closed = true;
        return "window_closed";
      }
      if (shared.minimized) return "window_minimized";
      if (this.withPassword.has(target.windowId)) return "password";
      windows.push(shared);
    }
    if (this.withPassword.has(seen.windowId)) return "password";
    if (windows.some(isBuiltInSensitive)) return "sensitive_window";
    const list = this.options.blockList();
    if (!list) return "list_unreadable";
    return windows.some((window) => matchesBlockList(window, list)) ? "blocked_window" : null;
  }
}
