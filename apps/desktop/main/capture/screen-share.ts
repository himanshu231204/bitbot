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
import { displayTitle, type SharedWindow } from "./window-share";

/** Sent to the model, so neither says which window or why. */
const NOT_SHARED = "The screen is not being shared, so BitBot did not do that.";
const PRIVATE =
  "The screen is paused for privacy, so BitBot did not do that. Tell the user and wait; do not retry automatically.";
const NOT_IN_FRONT =
  "Only one window is shared, and the shared window is not in front, so BitBot did not do that. Ask the user to bring it to the front.";
const NO_POSITIONS =
  "Only one window is shared, so BitBot cannot use positions from its image on the desktop. Explain in words, or read the screen and point at a control.";

const NOT_CHECKED =
  "BitBot could not read the window it checked, so it read nothing. Ask the user to click the window to read, then try again.";
/** The guard also looks this often, so a password field is noticed soon and while the user has paused. */
const WATCH_MS = 250;

export interface ScreenShareStatus {
  state: ScreenState;
  /** Set only while the privacy guard, not the user, holds sharing back. */
  reason?: PrivacyReason;
  /** The title of the one shared window; absent for the whole desktop. */
  window?: string;
}

export interface ScreenShareOptions {
  /** An image of this window only, or of the whole desktop for null. */
  capture(window: SharedWindow | null): Promise<Snapshot | null>;
  observe(windowId?: string): Promise<ForegroundObservation | null>;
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
  private target: SharedWindow | null = null;
  private capture: DesktopCapture | null = null;
  /** The worker has had a frame since start(). */
  private sent = false;
  private readonly guard: PrivacyGuard;
  private watch: NodeJS.Timeout | null = null;

  constructor(private readonly options: ScreenShareOptions) {
    this.guard = new PrivacyGuard({
      observe: () => options.observe(this.target?.windowId),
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

  /** The user agreed to share the whole desktop, or only this window, for the session that is starting. */
  grant(target: SharedWindow | null = null): void {
    this.granted = true;
    this.target = target;
  }

  /** The session ended. A new one needs a new grant. */
  revoke(): void {
    this.granted = false;
    this.stop("off");
    this.target = null;
  }

  start(): void {
    if (this.capture || !this.granted) return;
    this.guard.start(this.target);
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
    this.report("paused", "checking");
    capture.start();
    if (!this.watch) this.keepWatching();
  }

  stop(next: "paused" | "off"): void {
    this.capture?.stop();
    this.capture = null;
    this.options.discardPending();
    // While the user has paused, the guard keeps looking at the window in front
    // (no picture is taken), so it knows what is behind the bar at Resume.
    // Starting it again drops checks under way, so none can lead to a capture.
    if (next === "off") this.guard.stop();
    else if (this.granted) this.guard.start(this.target);
    this.report(next);
    if (next === "off") {
      if (this.watch) clearTimeout(this.watch);
      this.watch = null;
      this.options.released();
    }
  }

  private keepWatching(): void {
    const timer: NodeJS.Timeout = setTimeout(() => {
      const again = () => {
        if (this.watch === timer) this.keepWatching();
      };
      void this.guard.check().then(again, again);
    }, WATCH_MS);
    this.watch = timer;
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

  /** The same for tools that use positions in the frame, such as drawing. */
  positionRefusal(): string | null {
    return this.refusalNow() ?? (this.target ? NO_POSITIONS : null);
  }

  /** The same after a fresh look. */
  async refusal(): Promise<string | null> {
    return (await this.look()).refusal;
  }

  /**
   * A fresh look, for tools that work on the window in front: why they may not,
   * and which window it is. When one window is shared it must be that one, or
   * they would read another.
   */
  async look(): Promise<{ refusal: string | null; windowId: string | null }> {
    const seen = this.capture ? await this.guard.check() : null;
    const windowId = seen?.windowId ?? null;
    const refusal = this.refusalNow();
    if (refusal || !this.target) return { refusal, windowId };
    const inFront = seen && !seen.own && windowId === this.target.windowId;
    return { refusal: inFront ? null : NOT_IN_FRONT, windowId };
  }

  private report(state: ScreenState, reason?: PrivacyReason): void {
    this.options.status({
      state,
      ...(reason && { reason }),
      ...(this.target && state !== "off" && { window: displayTitle(this.target.title) }),
    });
  }

  private async guardedCapture(): Promise<Snapshot | null> {
    const before = await this.guard.check();
    if (!before) return null;
    const snapshot = await this.options.capture(this.target);
    if (!snapshot) return null;
    const after = await this.guard.check();
    // A different window means something else was on screen part of the time.
    return after && after.windowId === before.windowId ? snapshot : null;
  }

  private guardChanged(reason: PrivacyReason | null): void {
    // The user has paused: that is what the bar shows until they resume.
    if (!this.capture) return;
    if (reason) {
      this.options.discardPending();
      this.report("paused", reason);
      this.options.guarded();
    } else {
      // The worker dropped its frames when sharing paused, so it needs a new one.
      if (this.sent) this.refresh();
      this.report("active");
    }
  }
}

/**
 * Put the guard in front of main's screen tools. Each call looks at the window
 * in front first, and a read is checked again before its text goes to the model.
 */
export function guardScreenHooks(
  hooks: ScreenHooks,
  share: Pick<ScreenShare, "look">,
): ScreenHooks {
  const blocked = async (signal: AbortSignal) => {
    const { refusal } = await share.look();
    return signal.aborted ? "Stopped." : refusal;
  };
  const { input, point } = hooks;
  return {
    async read(taskId, signal) {
      const refuse = (detail: string) => ({ ok: false, detail });
      const before = await share.look();
      if (signal.aborted) return refuse("Stopped.");
      if (before.refusal) return refuse(before.refusal);
      const { windowId, ...result } = await hooks.read(taskId, signal);
      const after = await share.look();
      if (signal.aborted) return refuse("Stopped.");
      if (after.refusal) return refuse(after.refusal);
      // The text must come from the window that was found clean, both times.
      if (result.ok && (windowId !== before.windowId || windowId !== after.windowId || !windowId))
        return refuse(NOT_CHECKED);
      return result;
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
