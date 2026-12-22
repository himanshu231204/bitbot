/**
 * Main-side write actions (#31): answers the worker's `open_app` and
 * `edit_file` proposals under this session's separate actions consent.
 * Reading the screen and pointing stay with ScreenActions and the pointer
 * overlay; this class never touches the UI Automation reader.
 *
 * Main is the authority: every check runs here, and every failure is a fixed
 * speakable refusal.
 */

import type { TimingLog } from "../timing-log";
import type { AppLauncherLike } from "./app-launcher";
import type { FileEditor } from "./file-editor";
import type { ClickOutcome } from "./screen-actions";

export interface ScreenToolResult {
  ok: boolean;
  detail: string;
  snapshot_id?: string;
  /** Why an action did not run. Left out where the detail alone is the answer. */
  outcome?: ClickOutcome;
}

const ACTIONS_NOT_ALLOWED = "BitBot is not allowed to open apps in this session.";
const APP_NOT_FOUND = (name: string) => `I don't have an app called "${name}" in my allowlist.`;
const APP_AMBIGUOUS = (name: string) =>
  `More than one app matches "${name}", so I won't open either.`;
const OPEN_CAP = "BitBot has reached its session limit for opening apps.";
const OPEN_STOPPED = "That request was stopped, so no app was opened.";
const OPEN_NOT_STARTED =
  "BitBot could not open that app: it may have reached its session limit for opening apps.";
const OPEN_VERIFIED = (name: string) => `opened ${name} and verified it is in front`;
const OPEN_UNVERIFIED = (name: string) => `opened ${name} but could not verify it is in front`;
const OPEN_APP_CAP = 10;
const EDIT_NOT_ALLOWED = "BitBot is not allowed to edit files in this session.";
const EDIT_NO_EDITOR = "BitBot cannot edit files in this session.";
const EDIT_BUSY =
  "Busy right now: an action is already in progress, so wait for it to finish, then try again.";

export class ScreenTools {
  private launchCount = 0;
  /** Bumped each session, so a launch that finishes late counts against its own. */
  private launchSession = 0;
  /** One action at a time: true while openApp or editFile is in flight. */
  private busy = false;

  constructor(
    private readonly deps: {
      timing?: Pick<TimingLog, "record">;
      now?: () => number;
      canActions?: () => boolean;
      launcher?: AppLauncherLike;
      editor?: FileEditor;
    },
  ) {}

  /**
   * Open an allowlisted app by name under the actions consent. The name is
   * resolved against the allowlist main built itself; the model never
   * supplies a path, arguments, or environment. Launch verification polls
   * the foreground window's process image up to the launcher timeout, and
   * both verified and unverified outcomes return ok:true so the model never
   * retries into duplicate launches. Unknown, ambiguous and over-cap names
   * are refused with a speakable detail.
   */
  async openApp(
    appName: string,
    isCurrentTask: () => boolean = () => true,
    signal?: AbortSignal,
  ): Promise<ScreenToolResult> {
    // Checked on entry and again right before the launch: Stop, a new task or
    // a revoked grant while the name resolves opens nothing.
    const allowed = () => !!this.deps.canActions?.() && isCurrentTask() && !signal?.aborted;
    if (!this.deps.canActions?.()) return { ok: false, detail: ACTIONS_NOT_ALLOWED };
    if (!allowed()) return { ok: false, detail: OPEN_STOPPED };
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
      if (!allowed()) return { ok: false, detail: OPEN_STOPPED };
      const session = this.launchSession;
      const { launched, verified } = await launcher.launch(resolution.app);
      if (!launched) return { ok: false, detail: OPEN_NOT_STARTED };
      if (session === this.launchSession) this.launchCount++;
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
    signal?: AbortSignal,
  ): Promise<ScreenToolResult> {
    if (!this.deps.canActions?.()) return { ok: false, detail: EDIT_NOT_ALLOWED };
    const editor = this.deps.editor;
    if (!editor) return { ok: false, detail: EDIT_NO_EDITOR };
    if (this.busy) return { ok: false, detail: EDIT_BUSY };
    this.busy = true;
    try {
      return await editor.editFile(relPath, content, isCurrentTask, signal);
    } finally {
      this.busy = false;
    }
  }

  /** Reset the per-session action launch budget; main calls this when a session begins. */
  resetLaunchCount(): void {
    this.launchSession++;
    this.launchCount = 0;
    this.deps.launcher?.resetCount?.();
  }
}
