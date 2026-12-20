/**
 * Stop from any app (#98). While a task runs, a global shortcut and two
 * Escape presses within a second both call the same Stop as the bar's button.
 * Nothing here dispatches input or reads any key but Escape.
 */
import { spawn } from "node:child_process";
import { powershellArgs, powershellEnv, powershellExecutable } from "./powershell-host.js";
import { unpackedScriptPath } from "./ui-automation.js";

/**
 * Ctrl+Alt+Shift+X: no default in Windows, File Explorer, Office, VS Code or
 * the common browsers, and Ctrl+Shift+Esc (Task Manager) stays untouched.
 */
export const STOP_ACCELERATOR = "CommandOrControl+Alt+Shift+X";
/** Two Escape presses this close together are a Stop. */
export const DOUBLE_ESCAPE_MS = 1_000;

/** Starts watching for Escape presses; returns a function that stops watching. */
export type EscapeWatch = (onEscape: () => void) => () => void;

export interface StopKeysOptions {
  /** Called once per Stop, from the shortcut or a double Escape. */
  stop: () => void;
  register: (accelerator: string, callback: () => void) => boolean;
  unregister: (accelerator: string) => void;
  /** Absent where no system-wide Escape watch exists (outside Windows). */
  escapeWatch?: EscapeWatch;
  accelerator?: string;
  now?: () => number;
  log?: (line: string) => void;
}

export class StopKeys {
  private armed = false;
  private shortcut = false;
  private endWatch: (() => void) | null = null;
  private lastEscape: number | null = null;
  private readonly accelerator: string;
  private readonly now: () => number;

  constructor(private readonly options: StopKeysOptions) {
    this.accelerator = options.accelerator ?? STOP_ACCELERATOR;
    this.now = options.now ?? (() => performance.now());
  }

  get isArmed(): boolean {
    return this.armed;
  }

  /** Arms the keys while a task runs and disarms them otherwise. */
  setActive(active: boolean): void {
    if (active) this.arm();
    else this.disarm();
  }

  arm(): void {
    if (this.armed) return;
    this.armed = true;
    this.lastEscape = null;
    try {
      // Best effort: another app may own the combination. The Stop button still works.
      this.shortcut = this.options.register(this.accelerator, () => this.fire());
    } catch {
      this.shortcut = false;
    }
    if (!this.shortcut) this.options.log?.(`Stop shortcut ${this.accelerator} is unavailable.`);
    if (this.options.escapeWatch) {
      try {
        this.endWatch = this.options.escapeWatch(() => this.escape());
      } catch {
        this.endWatch = null;
        this.options.log?.("Double Escape from other apps is unavailable.");
      }
    }
  }

  disarm(): void {
    if (!this.armed) return;
    this.armed = false;
    this.lastEscape = null;
    if (this.shortcut) {
      this.shortcut = false;
      try {
        this.options.unregister(this.accelerator);
      } catch {
        // Already gone, for example while the app quits.
      }
    }
    const end = this.endWatch;
    this.endWatch = null;
    end?.();
  }

  /** One physical Escape press, from any app. */
  escape(): void {
    if (!this.armed) return;
    const now = this.now();
    if (this.lastEscape !== null && now - this.lastEscape <= DOUBLE_ESCAPE_MS) {
      this.lastEscape = null;
      this.fire();
      return;
    }
    this.lastEscape = now;
  }

  private fire(): void {
    if (!this.armed) return;
    this.lastEscape = null;
    this.options.stop();
  }
}

/** Resolves the unpacked path of the Escape watch host script. */
export function escapeWatchScriptPath(directory: string = __dirname): string {
  return unpackedScriptPath("escape-watch.ps1", directory);
}

interface WatchChild {
  stdout: {
    setEncoding(encoding: "utf8"): void;
    on(event: "data", cb: (chunk: string) => void): void;
  } | null;
  stdin: { end(): void } | null;
  on(event: "error" | "exit", cb: () => void): void;
  kill(): void;
}
type Spawn = (
  command: string,
  args: string[],
  options: {
    env: Record<string, string>;
    windowsHide: boolean;
    stdio: ["pipe", "pipe", "ignore"];
  },
) => WatchChild;

/**
 * The Windows Escape watch: a fixed PowerShell host with a low-level keyboard
 * hook that prints one line, "esc", per physical Escape press, ignores input
 * other programs inject and passes every key on unchanged. It sees no other
 * key and takes no arguments; closing its stdin ends it.
 */
export function windowsEscapeWatch(
  options: {
    env?: Record<string, string | undefined>;
    spawn?: Spawn;
    script?: string;
    log?: (line: string) => void;
  } = {},
): EscapeWatch | undefined {
  const source = options.env ?? process.env;
  const executable = powershellExecutable(source);
  const env = powershellEnv(source);
  if (!executable || !env) return undefined;
  const run = options.spawn ?? (spawn as unknown as Spawn);
  const script = options.script ?? escapeWatchScriptPath();
  return (onEscape) => {
    const child = run(executable, powershellArgs(script), {
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let ended = false;
    let pending = "";
    // The host ending by itself (no hook, or killed) leaves only the shortcut and the bar.
    const lost = () => {
      if (ended) return;
      ended = true;
      options.log?.(
        "Double Escape from other apps stopped working; the Stop shortcut still works.",
      );
    };
    child.on("error", lost);
    child.on("exit", lost);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (ended) return;
      pending += chunk;
      // Only whole lines count, and only the one word the host may print.
      const lines = pending.split(/\r?\n/);
      pending = (lines.pop() ?? "").slice(-16);
      for (const line of lines) if (line.trim() === "esc") onEscape();
    });
    return () => {
      if (ended) return;
      ended = true;
      try {
        child.stdin?.end();
      } catch {
        // The host already exited.
      }
      child.kill();
    };
  };
}
