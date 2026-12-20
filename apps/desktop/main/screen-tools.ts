/**
 * Main-side screen tools (#31): answers the model's read_screen request from
 * the read-only UI Automation reader and points at resolved controls with
 * the overlay (#30), both gated on this session's screen consent.
 *
 * Main is the authority: the gate is checked here, before the reader is
 * touched, and every failure is a fixed speakable refusal — never a snapshot
 * the user did not consent to share.
 */

import type { OverlayLike } from "./overlay";
import type { TimingLog } from "./timing-log";
import { MAX_CONTROLS, type UiaReader } from "./ui-automation";
import type { AppLauncherLike } from "./app-launcher";
import type { FileEditor } from "./file-editor";

export interface ScreenToolResult {
  ok: boolean;
  detail: string;
  snapshotId?: string;
}

const NOT_AVAILABLE =
  "Reading the screen's controls is not available yet in this version of BitBot.";
const COULD_NOT_READ = "BitBot could not read the controls on screen right now.";
const NOT_ALLOWED = "BitBot is not allowed to point at the screen right now.";
const COULD_NOT_POINT = "BitBot could not point at that control.";
const STALE = "That control is no longer there, so nothing is being pointed at.";
const ACTIONS_NOT_ALLOWED = "BitBot is not allowed to open apps in this session.";
const APP_NOT_FOUND = (name: string) => `I don't have an app called "${name}" in my allowlist.`;
const APP_AMBIGUOUS = (name: string) =>
  `More than one app matches "${name}", so I won't open either.`;
const OPEN_CAP = "BitBot has reached its session limit for opening apps.";
const OPEN_VERIFIED = (name: string) => `opened ${name} and verified it is in front`;
const OPEN_UNVERIFIED = (name: string) => `opened ${name} but could not verify it is in front`;
const MAX_LABEL = 80;
const OPEN_APP_CAP = 10;
const EDIT_NOT_ALLOWED = "BitBot is not allowed to edit files in this session.";
const EDIT_NO_EDITOR = "BitBot cannot edit files in this session.";
const EDIT_BUSY =
  "Busy right now: an action is already in progress, so wait for it to finish, then try again.";

export class ScreenTools {
  private launchCount = 0;
  /** One action at a time: true while openApp or editFile is in flight. */
  private busy = false;

  constructor(
    private readonly deps: {
      reader: UiaReader;
      canRead: () => boolean;
      overlay?: OverlayLike;
      timing?: Pick<TimingLog, "record">;
      now?: () => number;
      canActions?: () => boolean;
      launcher?: AppLauncherLike;
      editor?: FileEditor;
    },
  ) {}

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
      detail: JSON.stringify({ elements, truncated: elements.length >= MAX_CONTROLS }),
      snapshotId: snapshot.id,
    };
  }

  /**
   * Point at one control from a live snapshot. The ref is re-resolved
   * against the current window first — a stale snapshot, a changed window
   * or a same-named replacement control all refuse, show nothing, and drop
   * the snapshot. Ref shape and label length are re-checked here even
   * though the worker enforces its own limits.
   */
  async showAnnotation(
    snapshotId: string,
    ref: string,
    label: string,
    signal?: AbortSignal,
  ): Promise<ScreenToolResult> {
    const overlay = this.deps.overlay;
    const trimmed = typeof label === "string" ? label.trim() : "";
    if (
      !overlay ||
      typeof snapshotId !== "string" ||
      snapshotId === "" ||
      typeof ref !== "string" ||
      !/^e\d+$/.test(ref) ||
      trimmed.length < 1 ||
      trimmed.length > MAX_LABEL
    ) {
      return { ok: false, detail: COULD_NOT_POINT };
    }
    if (!this.deps.canRead()) return { ok: false, detail: NOT_ALLOWED };
    let element;
    try {
      element = await this.deps.reader.resolve(snapshotId, ref, signal);
    } catch {
      element = null;
    }
    if (!element || signal?.aborted) {
      this.deps.reader.invalidate();
      overlay.clear();
      return { ok: false, detail: STALE };
    }
    // Consent or pause may have flipped while the host was re-reading.
    if (!this.deps.canRead()) {
      this.deps.reader.invalidate();
      overlay.clear();
      return { ok: false, detail: NOT_ALLOWED };
    }
    try {
      overlay.show({ ...element.bounds }, trimmed);
    } catch {
      return { ok: false, detail: COULD_NOT_POINT };
    }
    try {
      this.deps.timing?.record({
        domain: "desktop",
        tsMs: this.deps.now ? this.deps.now() : performance.now(),
        stage: "overlay_display",
      });
    } catch {
      // Timing must never fail an action.
    }
    return { ok: true, detail: "A ring is being shown on that control." };
  }

  /** Remove every ring and label. Always ok, even when nothing is shown. */
  clearAnnotations(): ScreenToolResult {
    try {
      this.deps.overlay?.clear();
    } catch {
      // Always ok: a failing overlay clear must not refuse.
    }
    return { ok: true, detail: "Annotations removed." };
  }

  /**
   * Open an allowlisted app by name under the actions consent. The name is
   * resolved against the allowlist main built itself; the model never
   * supplies a path, arguments, or environment. Launch verification polls
   * the foreground window's process image up to the launcher timeout, and
   * both verified and unverified outcomes return ok:true so the model never
   * retries into duplicate launches. Unknown, ambiguous and over-cap names
   * are refused with a speakable detail.
   */
  async openApp(appName: string): Promise<ScreenToolResult> {
    if (!this.deps.canActions?.()) return { ok: false, detail: ACTIONS_NOT_ALLOWED };
    if (this.busy) return { ok: false, detail: EDIT_BUSY };
    const launcher = this.deps.launcher;
    if (!launcher) return { ok: false, detail: ACTIONS_NOT_ALLOWED };
    this.busy = true;
    try {
      const resolution = await launcher.resolve(appName);
      if (resolution.kind !== "one") {
        if (resolution.kind === "none") return { ok: false, detail: APP_NOT_FOUND(appName) };
        return { ok: false, detail: APP_AMBIGUOUS(appName) };
      }
      if (this.launchCount >= OPEN_APP_CAP) return { ok: false, detail: OPEN_CAP };
      const { verified } = await launcher.launch(resolution.app);
      this.launchCount++;
      try {
        this.deps.timing?.record({
          domain: "desktop",
          tsMs: this.deps.now ? this.deps.now() : performance.now(),
          stage: "verified_action",
        });
      } catch {
        // Timing must never fail an action.
      }
      if (verified) return { ok: true, detail: OPEN_VERIFIED(resolution.app.name) };
      return { ok: true, detail: OPEN_UNVERIFIED(resolution.app.name) };
    } finally {
      this.busy = false;
    }
  }

  /**
   * Edit one workspace file under the actions consent. While any action
   * (`openApp`/`editFile`) is in flight, further calls return `ok:false`
   * "busy" immediately; the guard is released in `finally` so the first
   * action still completes.
   */
  async editFile(
    relPath: string,
    content: string,
    isCurrentTask: () => boolean,
  ): Promise<ScreenToolResult> {
    if (!this.deps.canActions?.()) return { ok: false, detail: EDIT_NOT_ALLOWED };
    const editor = this.deps.editor;
    if (!editor) return { ok: false, detail: EDIT_NO_EDITOR };
    if (this.busy) return { ok: false, detail: EDIT_BUSY };
    this.busy = true;
    try {
      return await editor.editFile(relPath, content, isCurrentTask);
    } finally {
      this.busy = false;
    }
  }

  /** Reset the per-session action launch budget; main calls this when a session begins. */
  resetLaunchCount(): void {
    this.launchCount = 0;
  }

  /**
   * Drop the live snapshot and any ring; refs from it must never be
   * honoured again. Main calls this on Stop, new task, completion, pause
   * and session end.
   */
  invalidate(): void {
    this.deps.reader.invalidate();
    this.deps.overlay?.clear();
  }
}
