/**
 * The gate between a worker's screen proposals and the desktop. Main owns it:
 * the worker only proposes, and this class decides, dispatches through the
 * driver and checks the result on a fresh read before reporting success.
 */
import type { NativeTarget, UiaReader } from "./ui-automation";
import type { TimingRecordInput } from "../timing-log";

export const MAX_SNAPSHOT_AGE_MS = 10_000;
export const VERIFY_TIMEOUT_MS = 2_000;
export const VERIFY_INTERVAL_MS = 150;

export type ClickOutcome = "verified" | "not_verified" | "blocked" | "cancelled" | "failed";
export type DriverResult = { ok: true; method: "invoke" | "mouse" } | { ok: false };

export interface ActionDriver {
  /** Moves the real pointer to the target and clicks it. Must stop on abort. */
  click(target: NativeTarget, signal: AbortSignal): Promise<DriverResult>;
}

export interface ClickProposal {
  call_id: string;
  based_on_frame_id: string | null;
  snapshot_id: string;
  target: { ref: string };
  expect: { name: string };
}

export interface ReadResult {
  ok: boolean;
  detail: string;
  snapshot_id?: string;
}
export interface ClickResult {
  ok: boolean;
  outcome: ClickOutcome;
  detail: string;
}

export interface ScreenActionsOptions {
  reader: Pick<UiaReader, "capture" | "resolveTarget" | "namesIn" | "invalidate">;
  driver: ActionDriver;
  /** Fail closed: Windows, the opt-in flag and screen consent. */
  enabled: () => boolean;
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
}

const blocked = (detail: string): ClickResult => ({ ok: false, outcome: "blocked", detail });
const cancelled: ClickResult = {
  ok: false,
  outcome: "cancelled",
  detail: "Stopped, so BitBot did not finish or check the click.",
};

export class ScreenActions {
  private latest: Snapshot | null = null;
  private busy = false;
  /** Aborted by cancel(): Stop, a new task, a pause or lost consent. */
  private gate = new AbortController();
  /** Only the newest read may set or clear the snapshot. */
  private readGeneration = 0;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: ScreenActionsOptions) {
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Stop, a new task or lost consent: no earlier read may be clicked. */
  cancel(): void {
    this.latest = null;
    this.readGeneration += 1;
    this.gate.abort();
    this.gate = new AbortController();
    this.options.reader.invalidate();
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
    };
    this.mark("screen_observed", taskId);
    const detail = snapshot.elements
      .map((e) => `${e.ref} ${e.type} ${JSON.stringify(e.name)}`)
      .join("\n");
    return { ok: true, snapshot_id: snapshot.id, detail: detail || "No controls were found." };
  }

  async click(
    taskId: string,
    proposal: ClickProposal,
    callerSignal: AbortSignal,
  ): Promise<ClickResult> {
    if (!this.options.enabled())
      return blocked("BitBot can click only while you share the screen and clicking is on.");
    if (this.busy) return blocked("BitBot is already clicking something.");
    this.mark("action_proposed", taskId);
    const snapshot = this.latest;
    if (!snapshot || snapshot.id !== proposal.snapshot_id || snapshot.taskId !== taskId)
      return blocked("That screen read is not current. Read the screen again first.");
    // One read allows one click attempt, whatever happens next.
    this.latest = null;
    if (this.now() - snapshot.atMs > (this.options.maxSnapshotAgeMs ?? MAX_SNAPSHOT_AGE_MS))
      return blocked("That screen read is too old. Read the screen again first.");
    const expected = proposal.expect.name;
    if (snapshot.names.has(expected))
      return blocked(`"${expected}" is already showing, so a click could not be checked.`);
    const signal = this.guard(callerSignal);
    if (signal.aborted) return cancelled;
    this.busy = true;
    try {
      const target = await this.options.reader.resolveTarget(
        proposal.snapshot_id,
        proposal.target.ref,
        signal,
      );
      if (signal.aborted) return cancelled;
      if (!target) return blocked("The window or control changed, so nothing was clicked.");
      if (target.visibleNames.includes(expected))
        return blocked(`"${expected}" is already showing, so a click could not be checked.`);
      if (!this.options.enabled())
        return blocked("Screen sharing is paused, so nothing was clicked.");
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
