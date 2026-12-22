/**
 * Takeover (#38): when the user moves the mouse, clicks or types while an
 * action is pending or running, BitBot stops acting at once and gives them
 * control. Only their Resume in the bar gives it back.
 *
 * This class owns the order of things and has no Electron import; main.ts
 * passes in what each step does. The Windows host at the end reports that
 * there was physical input, never which key or where.
 */
import { spawn } from "node:child_process";
import { powershellArgs, powershellEnv, powershellExecutable } from "./powershell-host.js";
import type { ScreenHooks } from "../session/worker-bridge";
import { unpackedScriptPath } from "./ui-automation.js";

/** What the host saw: a move beyond a small threshold, a button or wheel, or a key. */
export type PhysicalInput = "mouse" | "click" | "keyboard";
/** onReady(true) once the hooks run; false if they could not start or stopped by themselves. */
export type InputWatch = (
  onInput: (source: PhysicalInput) => void,
  onReady: (ok: boolean) => void,
) => () => void;

/** After an answer in the bar, the hand on the mouse is still coming back from it. */
export const ANSWER_SETTLE_MS = 1_000;
/** The first action of a task waits this long for the watch to start. */
export const WATCH_READY_MS = 5_000;

export interface TakeoverOptions {
  /** Closes the dispatch gate. Always the first step. */
  pause: () => void;
  /** Ends work in flight, the pointer, an open review, and forgets every screen read. */
  cancel: () => void;
  /** No screen frame leaves main after this returns. */
  stopFrames: () => void;
  /** The user pressed Resume; starts frames again if the screen was being shared. */
  startFrames: () => void;
  unpause: () => void;
  /** Tells the worker: a source for a takeover, null for a resume. */
  notify: (source: "mouse" | "keyboard" | null) => void;
  /** Tells the bar. */
  changed: (active: boolean) => void;
  /** Absent where physical input cannot be told apart (outside Windows). */
  watch?: InputWatch;
  now?: () => number;
  readyMs?: number;
  log?: (line: string) => void;
}

export class Takeover {
  /** The user has control: nothing may act until they press Resume. */
  active = false;
  private working = false;
  private pending = 0;
  private answers = 0;
  private settledAt = 0;
  private watching: { end: () => void; ready: Promise<boolean> } | null = null;
  private readonly now: () => number;

  constructor(private readonly options: TakeoverOptions) {
    this.now = options.now ?? (() => performance.now());
  }

  /** The watch runs while a task works, so it is ready when the first action comes. */
  setWorking(working: boolean): void {
    this.working = working;
    this.arm();
  }

  /**
   * Runs one action with the user's input watched. Without a working watch on
   * a system that has one, nothing runs and `refused` is the answer.
   */
  async during<T>(run: () => Promise<T>, refused: T): Promise<T> {
    this.pending++;
    try {
      this.arm();
      if (this.watching && !(await this.watching.ready)) return refused;
      return await run();
    } finally {
      this.pending--;
      this.arm();
    }
  }

  /** While BitBot waits for the user's own answer, using the mouse and keyboard is expected. */
  async answering<T>(run: () => Promise<T>): Promise<T> {
    this.answers++;
    try {
      return await run();
    } finally {
      this.answers--;
      this.settledAt = this.now() + ANSWER_SETTLE_MS;
    }
  }

  /** The user pressed Resume. The only way back; false if there was nothing to resume. */
  resume(): boolean {
    if (!this.active) return false;
    // Everything read before or during the takeover is stale: windows may have moved.
    this.step(this.options.cancel);
    this.active = false;
    this.step(this.options.unpause);
    this.step(this.options.startFrames);
    this.step(() => this.options.notify(null));
    this.step(() => this.options.changed(false));
    return true;
  }

  /** The session ended or a new one starts; main has already closed what belonged to it. */
  reset(): void {
    this.working = false;
    this.settledAt = 0;
    this.endWatch();
    if (!this.active) return;
    this.active = false;
    this.step(() => this.options.changed(false));
  }

  private input(source: PhysicalInput): void {
    if (this.active || this.pending === 0 || this.answers > 0) return;
    if (source === "mouse" && this.now() < this.settledAt) return;
    this.take(source === "keyboard" ? "keyboard" : "mouse");
  }

  private take(source: "mouse" | "keyboard"): void {
    this.active = true;
    this.step(this.options.pause);
    this.step(this.options.cancel);
    this.step(this.options.stopFrames);
    this.step(() => this.options.notify(source));
    this.step(() => this.options.changed(true));
  }

  /** One failing step must not leave the later ones undone. */
  private step(run: () => void): void {
    try {
      run();
    } catch {
      this.options.log?.("A step of the takeover failed.");
    }
  }

  private arm(): void {
    if (!this.options.watch) return;
    if (!this.working && this.pending === 0) return this.endWatch();
    if (this.watching) return;
    let settle: (ok: boolean) => void = () => {};
    const ready = new Promise<boolean>((resolve) => (settle = resolve));
    const timer = setTimeout(() => settle(false), this.options.readyMs ?? WATCH_READY_MS);
    let current = true;
    let running = false;
    const watching = {
      ready,
      end: () => {
        current = false;
        clearTimeout(timer);
        settle(false);
        end();
      },
    };
    let end: () => void = () => {};
    this.watching = watching;
    const onReady = (ok: boolean) => {
      if (!current) return;
      clearTimeout(timer);
      settle(ok);
      if (ok) {
        running = true;
        return;
      }
      this.options.log?.("BitBot cannot tell when you use the mouse or keyboard.");
      // The next action starts a new watch. One already running goes unwatched, so it ends.
      if (this.watching === watching) this.watching = null;
      current = false;
      if (running && !this.active && this.pending > 0) this.take("mouse");
    };
    try {
      end = this.options.watch((source) => current && this.input(source), onReady);
    } catch {
      onReady(false);
    }
  }

  private endWatch(): void {
    const watching = this.watching;
    this.watching = null;
    watching?.end();
  }
}

/** Without a working watch nobody would notice the user, so nothing runs. */
export const NOT_WATCHED = {
  ok: false,
  outcome: "blocked" as const,
  detail: "BitBot cannot tell when you use the mouse or keyboard, so nothing was done.",
};

/** Clicks and input run with the user's own input watched; reading and pointing move nothing. */
export function watchedHooks(hooks: ScreenHooks, takeover: Pick<Takeover, "during">): ScreenHooks {
  const { input } = hooks;
  return {
    ...hooks,
    click: (taskId, proposal, signal) =>
      takeover.during(() => hooks.click(taskId, proposal, signal), NOT_WATCHED),
    ...(input && {
      input: (taskId, proposal, signal) =>
        takeover.during(() => input.call(hooks, taskId, proposal, signal), NOT_WATCHED),
    }),
  } satisfies ScreenHooks;
}

/** Resolves the unpacked path of the physical input watch host script. */
export function takeoverWatchScriptPath(directory: string = __dirname): string {
  return unpackedScriptPath("takeover-watch.ps1", directory);
}

interface WatchChild {
  stdout: {
    setEncoding(encoding: "utf8"): void;
    on(event: "data", cb: (chunk: string) => void): void;
  } | null;
  stdin: {
    write(text: string): void;
    end(): void;
    on(event: "error", cb: () => void): void;
  } | null;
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
 * The Windows watch: a fixed PowerShell host with low-level mouse and keyboard
 * hooks that prints "ready", then only "mouse", "click" or "keyboard". It
 * leaves out input other programs inject and input to BitBot's own windows,
 * which it knows by `pid`. Closing its stdin ends it.
 */
export function windowsTakeoverWatch(
  options: {
    env?: Record<string, string | undefined>;
    spawn?: Spawn;
    script?: string;
    pid?: number;
  } = {},
): InputWatch | undefined {
  const source = options.env ?? process.env;
  const executable = powershellExecutable(source);
  const env = powershellEnv(source);
  if (!executable || !env) return undefined;
  const run = options.spawn ?? (spawn as unknown as Spawn);
  const script = options.script ?? takeoverWatchScriptPath();
  return (onInput, onReady) => {
    const child = run(executable, powershellArgs(script), {
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let ended = false;
    let rest = "";
    const lost = () => {
      if (ended) return;
      ended = true;
      onReady(false);
    };
    child.on("error", lost);
    child.on("exit", lost);
    child.stdin?.on("error", () => {}); // `exit` says the host is gone
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = (lines.pop() ?? "").slice(-32);
      for (const line of lines) {
        if (ended) return;
        if (line === "ready") onReady(true);
        else if (line === "mouse" || line === "click" || line === "keyboard") onInput(line);
      }
    });
    child.stdin?.write(`${options.pid ?? process.pid}\n`);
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
