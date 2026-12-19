/**
 * Main-side screen tools (#31): answers the model's read_screen request from
 * the read-only UI Automation reader, gated on this session's screen consent.
 *
 * Main is the authority: the gate is checked here, before the reader is
 * touched, and every failure is a fixed speakable refusal — never a snapshot
 * the user did not consent to share.
 */

import type { UiaReader } from "./ui-automation";

/** The reader caps a snapshot at 80 elements (ui-automation.ts). */
const MAX_ELEMENTS = 80;

export interface ScreenToolResult {
  ok: boolean;
  detail: string;
  snapshotId?: string;
}

const NOT_AVAILABLE =
  "Reading the screen's controls is not available yet in this version of BitBot.";
const COULD_NOT_READ = "BitBot could not read the controls on screen right now.";

export class ScreenTools {
  constructor(private readonly deps: { reader: UiaReader; canRead: () => boolean }) {}

  /**
   * Capture the foreground window's controls under the consent/pause gate.
   * On success `detail` is the JSON encoding the worker forwards unchanged:
   * `{"elements":[{"ref","name","type","bounds"}...],"truncated":boolean}`,
   * and `snapshotId` names the snapshot those refs belong to.
   */
  async readScreen(signal?: AbortSignal): Promise<ScreenToolResult> {
    if (!this.deps.canRead()) return { ok: false, detail: NOT_AVAILABLE };
    let snapshot;
    try {
      snapshot = await this.deps.reader.capture(signal);
    } catch {
      return { ok: false, detail: COULD_NOT_READ };
    }
    if (!snapshot) return { ok: false, detail: COULD_NOT_READ };
    // Consent or pause may have flipped while the host was reading.
    if (!this.deps.canRead()) {
      this.deps.reader.invalidate();
      return { ok: false, detail: NOT_AVAILABLE };
    }
    const elements = snapshot.elements.map((e) => ({
      ref: e.ref,
      name: e.name,
      type: e.type,
      bounds: { ...e.bounds },
    }));
    return {
      ok: true,
      detail: JSON.stringify({ elements, truncated: elements.length >= MAX_ELEMENTS }),
      snapshotId: snapshot.id,
    };
  }

  /** Drop the live snapshot; refs from it must never be honoured again. */
  invalidate(): void {
    this.deps.reader.invalidate();
  }
}
