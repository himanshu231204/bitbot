/**
 * Screen sharing for one session: consent, the privacy guard and frame capture
 * together (#43, #44). No Electron here, so tests can count every frame that
 * would leave main.
 *
 * grant() records the user's answer for one session and revoke() withdraws it.
 * Between them start() and stop() follow the media channel and the Pause button.
 */
import type { PrivacyReason, ScreenState } from "../../shared/ipc";
import type { ScreenHooks } from "../session/worker-bridge";
import {
  DesktopCapture,
  type DesktopCaptureOptions,
  type FrameMetadata,
  type Snapshot,
} from "./desktop-capture";
import type { ForegroundObservation } from "./foreground-watch";
import { PrivacyGuard } from "./privacy-guard";

/** Sent to the model, so neither says which window or why. */
const NOT_SHARED = "The screen is not being shared, so BitBot did not do that.";
const PRIVATE =
  "The screen is paused for privacy, so BitBot did not do that. Tell the user and wait; do not retry automatically.";

export interface ScreenShareStatus {
  state: ScreenState;
  /** Set only while the privacy guard, not the user, holds sharing back. */
  reason?: PrivacyReason;
}

export interface ScreenShareOptions {
  capture(): Promise<Snapshot | null>;
  observe(): Promise<ForegroundObservation | null>;
  blockList(): readonly string[] | null;
  /** A frame is about to be sent. */
  record(metadata: FrameMetadata): void;
  send: DesktopCaptureOptions["send"];
  /** Drop a frame that is queued but not yet written. */
  discardPending(): void;
  /** The guard has just paused sharing: cancel reads, clicks and pointers under way. */
  guarded(): void;
  status(status: ScreenShareStatus): void;
  /** Sharing is off, so the foreground host can stop. */
  released(): void;
  failed(): void;
  now?: () => number;
}

export class ScreenShare {
  private granted = false;
  private capture: DesktopCapture | null = null;
  /** The worker has had a frame since start(). */
  private sent = false;
  private readonly guard: PrivacyGuard;

  constructor(private readonly options: ScreenShareOptions) {
    this.guard = new PrivacyGuard({
      observe: () => options.observe(),
      blockList: () => options.blockList(),
      changed: (reason) => this.guardChanged(reason),
    });
  }

  /** Frames may leave and the screen may be read or acted on, as of the last check. */
  get clear(): boolean {
    return this.capture !== null && this.guard.clear;
  }

  /** Sharing is on, but the privacy guard is holding it back. */
  get guarded(): boolean {
    return this.capture !== null && !this.guard.clear;
  }

  /** The user agreed to share the screen for the session that is starting. */
  grant(): void {
    this.granted = true;
  }

  /** The session ended. A new one needs a new grant. */
  revoke(): void {
    this.granted = false;
    this.stop("off");
  }

  start(): void {
    if (this.capture || !this.granted) return;
    this.guard.start();
    const capture: DesktopCapture = new DesktopCapture({
      capture: () => this.guardedCapture(),
      captureRecorded: (metadata) => this.options.record(metadata),
      // A tool's check can find a sensitive window after this frame's own check.
      send: (metadata, jpeg) => {
        if (this.capture !== capture || !this.clear) return false;
        const accepted = this.options.send(metadata, jpeg);
        this.sent ||= accepted;
        return accepted;
      },
      failed: () => this.options.failed(),
      now: this.options.now,
    });
    this.capture = capture;
    this.sent = false;
    this.options.status({ state: "paused", reason: "checking" });
    capture.start();
  }

  stop(next: "paused" | "off"): void {
    this.capture?.stop();
    this.capture = null;
    this.guard.stop();
    this.options.discardPending();
    this.options.status({ state: next });
    if (next === "off") this.options.released();
  }

  /** Send the next frame even if nothing changed. */
  refresh(): void {
    this.capture?.refresh();
  }

  /** Why the model may not use the screen right now, as of the last check. */
  refusalNow(): string | null {
    if (!this.capture) return NOT_SHARED;
    return this.guard.clear ? null : PRIVATE;
  }

  /** The same, after a fresh look at the window in front. */
  async refusal(): Promise<string | null> {
    if (this.capture) await this.guard.check();
    return this.refusalNow();
  }

  private async guardedCapture(): Promise<Snapshot | null> {
    const before = await this.guard.check();
    if (!before) return null;
    const snapshot = await this.options.capture();
    if (!snapshot) return null;
    const after = await this.guard.check();
    // A different window means something else was on screen part of the time.
    return after && after.windowId === before.windowId ? snapshot : null;
  }

  private guardChanged(reason: PrivacyReason | null): void {
    if (reason) {
      this.options.discardPending();
      this.options.status({ state: "paused", reason });
      this.options.guarded();
    } else {
      // The worker dropped its frames when sharing paused, so it needs a new one.
      if (this.sent) this.refresh();
      this.options.status({ state: "active" });
    }
  }
}

/**
 * Put the guard in front of main's screen tools. Each call looks at the window
 * in front first, and a read is checked again before its text goes to the model.
 */
export function guardScreenHooks(
  hooks: ScreenHooks,
  share: Pick<ScreenShare, "refusal">,
): ScreenHooks {
  const blocked = async (signal: AbortSignal) => {
    const refusal = await share.refusal();
    return signal.aborted ? "Stopped." : refusal;
  };
  const { input, point } = hooks;
  return {
    async read(taskId, signal) {
      const before = await blocked(signal);
      if (before) return { ok: false, detail: before };
      const result = await hooks.read(taskId, signal);
      const after = await blocked(signal);
      return after ? { ok: false, detail: after } : result;
    },
    async click(taskId, proposal, signal) {
      const detail = await blocked(signal);
      if (detail) return { ok: false, outcome: "blocked", detail };
      return hooks.click(taskId, proposal, signal);
    },
    ...(input && {
      async input(taskId, proposal, signal) {
        const detail = await blocked(signal);
        if (detail) return { ok: false, outcome: "blocked", detail };
        return input.call(hooks, taskId, proposal, signal);
      },
    }),
    ...(point && {
      async point(taskId, proposal, signal) {
        const detail = await blocked(signal);
        if (detail) return { ok: false, detail };
        return point.call(hooks, taskId, proposal, signal);
      },
    }),
    cancel: (options) => hooks.cancel(options),
  } satisfies ScreenHooks;
}
