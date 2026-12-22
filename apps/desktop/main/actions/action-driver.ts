/**
 * The native click driver: a fixed Windows PowerShell host (uia-click.ps1)
 * that moves the real pointer to a control and presses it. Main resolves the
 * target first; nothing from the model or renderer reaches the command line,
 * and the request travels on stdin.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import {
  canSetControlState,
  type DesiredControlState,
  type FocusedInputTarget,
  type NativeTarget,
} from "./ui-automation";
import {
  validNativeInput,
  type ActionDriver,
  type DriverResult,
  type NativeInput,
} from "./screen-actions";
import type { CursorSpeed } from "../overlay/pointer-types";
import { powershellArgs, powershellEnv, powershellExecutable } from "./powershell-host.js";

/** The same pace as the drawn cursor (overlay/pointer.js): shortest, longest, and px per ms between. */
export const CLICK_MOVES = {
  deliberate: { minMs: 350, maxMs: 900, pxPerMs: 1 },
  balanced: { minMs: 200, maxMs: 550, pxPerMs: 2 },
  fast: { minMs: 120, maxMs: 300, pxPerMs: 4 },
} as const satisfies Record<CursorSpeed, unknown>;

export type ClickHost = (input: string, signal: AbortSignal) => Promise<string | null>;

/** External PowerShell must receive the real unpacked filesystem path. */
export function clickScriptPath(directory: string = __dirname): string {
  return path
    .join(directory, "uia-click.ps1")
    .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

export function clickHostArgs(script: string): string[] {
  return powershellArgs(script);
}

/** Runs the fixed host with the request on stdin. Null on any failure. */
export const windowsClickHost: ClickHost = (input, signal) => {
  if (process.platform !== "win32" || signal.aborted) return Promise.resolve(null);
  const executable = powershellExecutable();
  // Standard Windows locations only: no provider credentials reach the host.
  const env = powershellEnv();
  if (!executable || !env) return Promise.resolve(null);
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      clickHostArgs(clickScriptPath()),
      { env, windowsHide: true, timeout: 5000, maxBuffer: 4096, signal, encoding: "utf8" },
      (error, stdout) => resolve(error || signal.aborted ? null : stdout),
    );
    child.stdin?.on("error", () => {});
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

export const windowsInputHost: ClickHost = (input, signal) => {
  if (process.platform !== "win32" || signal.aborted) return Promise.resolve(null);
  const executable = powershellExecutable();
  const env = powershellEnv();
  if (!executable || !env) return Promise.resolve(null);
  const script = path.join(path.dirname(clickScriptPath()), "uia-input.ps1");
  return new Promise((resolve) => {
    const child = execFile(
      executable,
      powershellArgs(script),
      { env, windowsHide: true, timeout: 5000, maxBuffer: 4096, signal, encoding: "utf8" },
      (error, stdout) => resolve(error || signal.aborted ? null : stdout),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
};

export class PowerShellActionDriver implements ActionDriver {
  constructor(
    private readonly host: ClickHost = windowsClickHost,
    private readonly inputHost: ClickHost = windowsInputHost,
    /** The user's pointer speed when the move starts. */
    private readonly speed: () => CursorSpeed = () => "balanced",
  ) {}

  async input(
    target: Omit<FocusedInputTarget, "windowBounds">,
    value: NativeInput,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; blocked?: boolean }> {
    if (signal.aborted || !validNativeInput(value) || value.kind === "control")
      return { ok: false };
    try {
      const output = await this.inputHost(JSON.stringify({ ...target, input: value }), signal);
      const answer = output ? JSON.parse(output) : null;
      if (!signal.aborted && answer?.ok === false && answer?.blocked === true)
        return { ok: false, blocked: true };
      return { ok: !signal.aborted && answer?.ok === true };
    } catch {
      return { ok: false };
    }
  }

  async control(
    target: NativeTarget,
    desired: DesiredControlState,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; blocked?: boolean }> {
    if (signal.aborted || !canSetControlState(target.element.state, desired))
      return { ok: false, blocked: true };
    try {
      const output = await this.host(
        JSON.stringify({
          windowId: target.windowId,
          processId: target.processId,
          runtimeId: target.runtimeId,
          name: target.element.name,
          type: target.element.type,
          move: CLICK_MOVES[this.speed()],
          semantic: { before: target.element.state, desired },
        }),
        signal,
      );
      const answer = output ? JSON.parse(output) : null;
      if (!signal.aborted && answer?.ok === false && answer?.blocked === true)
        return { ok: false, blocked: true };
      return { ok: !signal.aborted && answer?.ok === true && answer?.method === "semantic" };
    } catch {
      return { ok: false };
    }
  }

  async click(target: NativeTarget, signal: AbortSignal): Promise<DriverResult> {
    if (signal.aborted) return { ok: false };
    const request = JSON.stringify({
      windowId: target.windowId,
      processId: target.processId,
      runtimeId: target.runtimeId,
      name: target.element.name,
      type: target.element.type,
      move: CLICK_MOVES[this.speed()],
    });
    try {
      return parse(await this.host(request, signal));
    } catch {
      return { ok: false };
    }
  }
}
