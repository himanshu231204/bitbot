/**
 * The native click driver: a fixed Windows PowerShell host (uia-click.ps1)
 * that moves the real pointer to a control and presses it. Main resolves the
 * target first; nothing from the model or renderer reaches the command line,
 * and the request travels on stdin.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import type { NativeTarget } from "./ui-automation";
import type { ActionDriver, DriverResult } from "./screen-actions";

/** The drawn cursor's balanced speed: 200 to 550 ms, 2 px per ms between. */
export const CLICK_MOVE = { minMs: 200, maxMs: 550, pxPerMs: 2 } as const;

export type ClickHost = (input: string, signal: AbortSignal) => Promise<string | null>;

/** External PowerShell must receive the real unpacked filesystem path. */
export function clickScriptPath(directory: string = __dirname): string {
  return path
    .join(directory, "uia-click.ps1")
    .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

export function clickHostArgs(script: string): string[] {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-MTA", "-File", script];
}

/** Runs the fixed host with the request on stdin. Null on any failure. */
export const windowsClickHost: ClickHost = (input, signal) => {
  if (process.platform !== "win32" || signal.aborted) return Promise.resolve(null);
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) return Promise.resolve(null);
  const executable = path.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  // Do not inherit provider credentials into the input host.
  const env = {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
  };
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      clickHostArgs(clickScriptPath()),
      { env, windowsHide: true, timeout: 5000, maxBuffer: 4096, signal, encoding: "utf8" },
      (error, stdout) => resolve(error || signal.aborted ? null : stdout),
    );
    child.stdin?.end(input);
  });
};

function parse(stdout: string | null): DriverResult {
  if (!stdout) return { ok: false };
  try {
    const value: unknown = JSON.parse(stdout.trim());
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const { ok, method } = value as Record<string, unknown>;
      if (ok === true && (method === "invoke" || method === "mouse")) return { ok: true, method };
    }
  } catch {
    // Fall through: anything but a known answer is a failure.
  }
  return { ok: false };
}

export class PowerShellActionDriver implements ActionDriver {
  constructor(private readonly host: ClickHost = windowsClickHost) {}

  async click(target: NativeTarget, signal: AbortSignal): Promise<DriverResult> {
    if (signal.aborted) return { ok: false };
    const request = JSON.stringify({
      windowId: target.windowId,
      processId: target.processId,
      runtimeId: target.runtimeId,
      name: target.element.name,
      type: target.element.type,
      move: CLICK_MOVE,
    });
    try {
      return parse(await this.host(request, signal));
    } catch {
      return { ok: false };
    }
  }
}
