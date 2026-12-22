/**
 * Asks Windows which window is in front and whether a password field has focus
 * (#44). A one-shot PowerShell takes about a second to start and this is asked
 * twice per frame, so one fixed host stays up while the screen is shared.
 *
 * Every failure (no host, a timeout, an odd answer) is null, which the privacy
 * guard treats as "do not share". Titles stay in main and are never logged.
 */
import { spawn } from "node:child_process";
import path from "node:path";

import { powershellArgs, powershellEnv, powershellExecutable } from "../actions/powershell-host";
import { unpackedScriptPath } from "../actions/ui-automation";

export interface WindowDetails {
  processId: number;
  processName: string;
  title: string;
}

export interface ForegroundObservation extends WindowDetails {
  windowId: string;
  /** The focused control is a password field. Always false when `own` is true. */
  password: boolean;
  /** BitBot's own window is in front, so this describes the window behind it. */
  own: boolean;
  /**
   * Set when `own` is true: every always-on-top window above the one described,
   * because each is as visible to the user as that one.
   */
  above?: (WindowDetails & { windowId: string })[];
  /** The window asked about, if any: null when it is closed. */
  shared?: (WindowDetails & { minimized: boolean }) | null;
}

/** PowerShell hosts are built into dist/main/actions and unpacked from the ASAR there. */
const ACTIONS_DIR = path.join(__dirname, "..", "actions");
/** A capture tick is 1 s, so a check that takes longer than this is not useful. */
const TIMEOUT_MS = 1500;
/**
 * Loading UI Automation is slow the first time, above all on a busy machine.
 * Each start that times out doubles the limit, up to four times this.
 */
const START_TIMEOUT_MS = 60_000;
/** The wait before a failed host is started again doubles from 1 s to 60 s. */
const RETRY_MS = 1000;
const MAX_RETRY_MS = 60_000;
const MAX_TITLE = 4096;
/** A window handle as a decimal number. */
const WINDOW_ID = /^[1-9]\d{0,19}$(?![\s\S])/;
const MAX_LINE = 64 * 1024;

interface HostChild {
  stdin: {
    write(line: string): unknown;
    end(): void;
    on(event: "error", cb: () => void): void;
  } | null;
  stdout: {
    setEncoding(encoding: "utf8"): void;
    on(event: "data", cb: (chunk: string) => void): void;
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
) => HostChild;

export interface ForegroundWatchOptions {
  /** Electron main's process, which owns every BitBot window. */
  ownProcessId?: number;
  env?: Record<string, string | undefined>;
  script?: string;
  spawn?: Spawn;
  timeoutMs?: number;
  startTimeoutMs?: number;
  now?: () => number;
}

interface Host {
  child: HostChild;
  answered: boolean;
  buffered: string;
}

function details(value: unknown): WindowDetails | null {
  if (!value || typeof value !== "object") return null;
  const { processId, processName, title } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(processId) || (processId as number) <= 0) return null;
  if (typeof processName !== "string" || !processName || processName.length > 260) return null;
  if (typeof title !== "string" || title.length > MAX_TITLE) return null;
  return { processId: processId as number, processName, title };
}

function parse(value: Record<string, unknown>, asked: boolean): ForegroundObservation | null {
  const window = details(value);
  const { windowId, password, own } = value;
  if (!window || value.ok !== true) return null;
  if (typeof windowId !== "string" || !WINDOW_ID.test(windowId)) return null;
  if (typeof password !== "boolean" || typeof own !== "boolean") return null;
  const seen: ForegroundObservation = { windowId, ...window, password, own };
  if (own) {
    if (!Array.isArray(value.above)) return null;
    seen.above = [];
    for (const entry of value.above as unknown[]) {
      const found = details(entry);
      const id = (entry as { windowId?: unknown } | null)?.windowId;
      if (!found || typeof id !== "string" || !WINDOW_ID.test(id)) return null;
      seen.above.push({ windowId: id, ...found });
    }
  }
  if (!asked) return seen;
  if (value.shared === null) return { ...seen, shared: null };
  const found = details(value.shared);
  const minimized = (value.shared as { minimized?: unknown } | undefined)?.minimized;
  if (!found || typeof minimized !== "boolean") return null;
  return { ...seen, shared: { ...found, minimized } };
}

export class ForegroundWatch {
  private host: Host | null = null;
  private sequence = 0;
  /** Hosts lost in a row, and the earliest time to start another. */
  private failures = 0;
  private slowStarts = 0;
  private retryAt = 0;
  private readonly pending = new Map<
    number,
    {
      resolve(value: ForegroundObservation | null): void;
      timer: NodeJS.Timeout;
      asked: boolean;
    }
  >();

  constructor(private readonly options: ForegroundWatchOptions = {}) {}

  /** Look at the window in front and, when given, at one window by its handle. */
  observe(windowId?: string): Promise<ForegroundObservation | null> {
    if (windowId !== undefined && !WINDOW_ID.test(windowId)) return Promise.resolve(null);
    const host = this.host ?? this.launch();
    if (!host) return Promise.resolve(null);
    const seq = ++this.sequence;
    return new Promise((resolve) => {
      const limit = host.answered
        ? (this.options.timeoutMs ?? TIMEOUT_MS)
        : (this.options.startTimeoutMs ?? START_TIMEOUT_MS) * 2 ** Math.min(this.slowStarts, 2);
      // A stuck host answers nothing, so replace it instead of queueing behind it.
      const timer = setTimeout(() => {
        if (!host.answered) this.slowStarts++;
        this.fail();
      }, limit);
      this.pending.set(seq, { resolve, timer, asked: windowId !== undefined });
      const own = this.options.ownProcessId ?? process.pid;
      host.child.stdin?.write(`check ${seq} ${own} ${windowId ?? 0}\n`);
    });
  }

  /** Stop the host and answer everything outstanding with null. The next observe starts another. */
  close(): void {
    this.failures = 0;
    this.retryAt = 0;
    this.drop();
  }

  /** The host is lost. Wait before starting another, so a broken one cannot loop. */
  private fail(): void {
    this.retryAt = this.now() + Math.min(RETRY_MS * 2 ** this.failures, MAX_RETRY_MS);
    this.failures = Math.min(this.failures + 1, 10);
    this.drop();
  }

  private now(): number {
    return (this.options.now ?? (() => performance.now()))();
  }

  private drop(): void {
    const host = this.host;
    this.host = null;
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pending.clear();
    if (!host) return;
    try {
      host.child.stdin?.end();
    } catch {
      // The host already exited.
    }
    host.child.kill();
  }

  private launch(): Host | null {
    if (this.now() < this.retryAt) return null;
    const source = this.options.env ?? process.env;
    const executable = powershellExecutable(source);
    const env = powershellEnv(source);
    if (!executable || !env) return null;
    const run = this.options.spawn ?? (spawn as unknown as Spawn);
    const script = this.options.script ?? unpackedScriptPath("foreground-guard.ps1", ACTIONS_DIR);
    let child: HostChild;
    try {
      child = run(executable, powershellArgs(script), {
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      this.fail();
      return null;
    }
    const host: Host = { child, answered: false, buffered: "" };
    const lost = () => {
      if (this.host === host) this.fail();
    };
    child.on("error", lost);
    child.on("exit", lost);
    child.stdin?.on("error", lost);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => this.onData(host, chunk));
    this.host = host;
    return host;
  }

  private onData(host: Host, chunk: string): void {
    if (this.host !== host) return;
    host.buffered += chunk;
    const lines = host.buffered.split(/\r?\n/);
    host.buffered = lines.pop() ?? "";
    if (host.buffered.length > MAX_LINE) return this.fail();
    for (const line of lines) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        return this.fail();
      }
      if (!value || typeof value !== "object") return this.fail();
      const answer = value as Record<string, unknown>;
      const waiting = this.pending.get(answer.seq as number);
      if (!waiting) continue;
      this.pending.delete(answer.seq as number);
      clearTimeout(waiting.timer);
      host.answered = true;
      this.failures = 0;
      this.slowStarts = 0;
      waiting.resolve(parse(answer, waiting.asked));
    }
  }
}
