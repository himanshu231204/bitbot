/**
 * Allowlist launcher for `open_app` (#31 Stage 3).
 *
 * Main builds the allowlist itself from Start Menu shortcuts plus a small
 * built-in table, resolves a model-supplied app name to a single target,
 * launches it with a fixed detached spawn (no model-supplied args, paths or
 * environment), and verifies a matching window reaches the foreground within
 * a bounded timeout. A per-session cap bounds runaway loops.
 */

import { type ChildProcess, type SpawnOptions } from "node:child_process";
import { win32 as path } from "node:path";

/** An allowlisted app: a display name and a plain .exe target path. */
export interface InstalledApp {
  name: string;
  targetPath: string;
}

/** Shape injected into ScreenTools for `open_app`. */
export interface AppLauncherLike {
  resolve(
    name: string,
  ): Promise<{ kind: "one"; app: InstalledApp } | { kind: "none" } | { kind: "ambiguous" }>;
  /** launched is false when nothing was started (over the cap or spawn failed). */
  launch(app: InstalledApp): Promise<{ launched: boolean; verified: boolean }>;
  /** A new session starts with a fresh launch budget. */
  resetCount?(): void;
}

const LAUNCH_CAP = 10;

/**
 * Targets the model may never open, whatever the Start menu offers: shells,
 * terminals, script hosts and system tools that run other code or change
 * the machine. Compared by lower-case file name.
 */
const DENIED_TARGETS = new Set([
  "bash.exe",
  "git-bash.exe",
  "git-cmd.exe",
  "mintty.exe",
  "sh.exe",
  "certutil.exe",
  "cmd.exe",
  "conhost.exe",
  "cscript.exe",
  "diskpart.exe",
  "mmc.exe",
  "msiexec.exe",
  "mshta.exe",
  "powershell.exe",
  "powershell_ise.exe",
  "pwsh.exe",
  "reg.exe",
  "regedit.exe",
  "regedt32.exe",
  "rundll32.exe",
  "schtasks.exe",
  "windowsterminal.exe",
  "wscript.exe",
  "wsl.exe",
  "wt.exe",
]);

/** Start-menu folders that hold admin tools rather than apps. */
const DENIED_FOLDERS = ["administrative tools", "windows tools", "system tools"];

/** Uninstallers: "Uninstall ..." shortcuts and unins000.exe-style targets. */
function isUninstaller(name: string, target: string): boolean {
  const file = path.basename(target).toLowerCase();
  return /\buninstall/i.test(name) || /^unins(t|tall)?\d*/.test(file);
}

function isDenied(name: string, target: string, folder: string): boolean {
  if (DENIED_TARGETS.has(path.basename(target).toLowerCase())) return true;
  if (isUninstaller(name, target)) return true;
  const parts = folder.toLowerCase().split(/[\\/]/);
  return DENIED_FOLDERS.some((denied) => parts.includes(denied));
}
const DEFAULT_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 250;

/**
 * Pure parser for host-enumerated shortcuts merged with the built-in table.
 * Keeps only entries whose target ends in `.exe` (case-insensitive), whose
 * arguments trim to empty, and whose target exists; packaged/activation
 * entries with no plain target path are dropped, and so are shells, script
 * hosts, admin tools and uninstallers. Built-ins are trusted and appended,
 * deduped by target path against the scanned entries.
 */
export function parseAppShortcuts(
  input: unknown,
  builtins: InstalledApp[],
  exists: (p: string) => boolean,
): InstalledApp[] {
  const apps: InstalledApp[] = [];
  const seen = new Set<string>();
  const add = (app: InstalledApp): void => {
    const key = app.targetPath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    apps.push(app);
  };
  for (const builtin of builtins) add(builtin);
  if (Array.isArray(input)) {
    for (const entry of input) {
      const name = nameOf(entry);
      const target = targetOf(entry);
      const args = argumentsOf(entry);
      if (!name || !target) continue;
      if (!target.toLowerCase().endsWith(".exe")) continue;
      if (typeof args !== "string" || args.trim() !== "") continue;
      if (isDenied(name, target, folderOf(entry))) continue;
      if (!startsInOwnFolder(target, workingDirectoryOf(entry))) continue;
      if (!exists(target)) continue;
      add({ name, targetPath: target });
    }
  }
  return apps;
}

function nameOf(entry: unknown): string {
  if (entry === null || typeof entry !== "object") return "";
  const record = entry as Record<string, unknown>;
  return typeof record.name === "string" ? record.name : "";
}
function targetOf(entry: unknown): string {
  if (entry === null || typeof entry !== "object") return "";
  const record = entry as Record<string, unknown>;
  return typeof record.targetPath === "string" ? record.targetPath : "";
}
function folderOf(entry: unknown): string {
  if (entry === null || typeof entry !== "object") return "";
  const record = entry as Record<string, unknown>;
  return typeof record.folder === "string" ? record.folder : "";
}
function workingDirectoryOf(entry: unknown): string {
  if (entry === null || typeof entry !== "object") return "";
  const record = entry as Record<string, unknown>;
  return typeof record.workingDirectory === "string" ? record.workingDirectory : "";
}
/**
 * The launch always starts in the target's own folder, so a shortcut that asks
 * for a different working folder would run differently: leave it out.
 */
function startsInOwnFolder(target: string, workingDirectory: string): boolean {
  if (workingDirectory.trim() === "") return true;
  const norm = (p: string) =>
    path
      .normalize(p.trim())
      .replace(/[\\/]+$/, "")
      .toLowerCase();
  return norm(workingDirectory) === norm(path.dirname(target));
}
function argumentsOf(entry: unknown): unknown {
  if (entry === null || typeof entry !== "object") return undefined;
  const record = entry as Record<string, unknown>;
  return record.arguments;
}

/**
 * Resolve a model-supplied app name against the allowlist, then launch the
 * resolved target and poll the foreground window's process image until it
 * matches or the timeout elapses.
 */
export class AppLauncher implements AppLauncherLike {
  private launchCount = 0;

  constructor(
    private readonly deps: {
      listApps(): Promise<InstalledApp[]>;
      spawn(command: string, args: string[], options: SpawnOptions): ChildProcess;
      foregroundImage(): Promise<string | null>;
      timeoutMs?: number;
    },
  ) {}

  async resolve(
    name: string,
  ): Promise<{ kind: "one"; app: InstalledApp } | { kind: "none" } | { kind: "ambiguous" }> {
    const wanted = (typeof name === "string" ? name : "").trim().toLowerCase();
    if (!wanted) return { kind: "none" };
    const list = await this.deps.listApps();
    const exact = list.filter((app) => app.name.toLowerCase() === wanted);
    if (exact.length === 1) return { kind: "one", app: exact[0]! };
    if (exact.length > 1) return { kind: "ambiguous" };
    const prefix = list.filter((app) => app.name.toLowerCase().startsWith(wanted));
    if (prefix.length === 1) return { kind: "one", app: prefix[0]! };
    return prefix.length > 1 ? { kind: "ambiguous" } : { kind: "none" };
  }

  resetCount(): void {
    this.launchCount = 0;
  }

  async launch(app: InstalledApp): Promise<{ launched: boolean; verified: boolean }> {
    if (this.launchCount >= LAUNCH_CAP) return { launched: false, verified: false };
    let child: ChildProcess;
    try {
      child = this.deps.spawn(app.targetPath, [], {
        detached: true,
        windowsHide: false,
        stdio: "ignore",
        cwd: path.dirname(app.targetPath),
        env: launchEnv(),
      });
    } catch {
      return { launched: false, verified: false };
    }
    if (!(await started(child))) return { launched: false, verified: false };
    this.launchCount++;
    return { launched: true, ...(await this.poll(app)) };
  }

  private async poll(app: InstalledApp): Promise<{ verified: boolean }> {
    const expected = path.basename(app.targetPath).toLowerCase();
    const deadline = Date.now() + (this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    while (Date.now() < deadline) {
      // Each probe is a PowerShell start with its own longer timeout; never let
      // one carry verification past its deadline.
      const image = await withinDeadline(this.deps.foregroundImage(), deadline);
      if (image && imageBaseName(image).toLowerCase() === expected) return { verified: true };
      await sleep(POLL_INTERVAL_MS);
    }
    return { verified: false };
  }
}

/**
 * Resolves once the process has started (true) or failed to start (false). A
 * start failure such as a missing or blocked executable arrives as an `error`
 * event after spawn returns; a listener stays attached so it never surfaces as
 * an uncaught exception in main.
 */
function started(child: ChildProcess): Promise<boolean> {
  if (typeof child?.once !== "function") return Promise.resolve(true);
  child.on("error", () => {});
  return new Promise((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
}

function imageBaseName(image: string): string {
  return path.basename(image);
}

/**
 * Standard Windows variables an ordinary desktop app expects. Everything else
 * in BitBot's environment (provider keys, tokens, proxy and Node settings)
 * stays out of the apps it opens. Matched case-insensitively, as Windows does.
 */
const LAUNCH_ENV = new Set(
  [
    "ALLUSERSPROFILE",
    "APPDATA",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "CommonProgramW6432",
    "COMPUTERNAME",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "Path",
    "PATHEXT",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_IDENTIFIER",
    "PROCESSOR_LEVEL",
    "PROCESSOR_REVISION",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "PUBLIC",
    "SystemDrive",
    "SystemRoot",
    "TEMP",
    "TMP",
    "USERDOMAIN",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
  ].map((name) => name.toLowerCase()),
);

export function launchEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && LAUNCH_ENV.has(key.toLowerCase())) env[key] = value;
  }
  return env;
}

function withinDeadline<T>(probe: Promise<T>, deadline: number): Promise<T | null> {
  const left = deadline - Date.now();
  if (left <= 0) return Promise.resolve(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), left);
  });
  return Promise.race([probe.catch(() => null), timeout]).finally(() => clearTimeout(timer));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
