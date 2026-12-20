import { execFile, type ExecFileOptions } from "node:child_process";
import path from "node:path";

type Env = Record<string, string | undefined>;

/**
 * Standard, non-secret Windows locations a PowerShell 5.1 helper needs to
 * load its own modules. Everything else, provider keys and PATH included,
 * stays out of the helper.
 */
export const KEEP = [
  "SystemDrive",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "CommonProgramW6432",
  "ALLUSERSPROFILE",
  "PUBLIC",
  "HOMEDRIVE",
  "HOMEPATH",
  "COMPUTERNAME",
  "USERNAME",
  "USERDOMAIN",
  "OS",
  "ComSpec",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  // Where PowerShell keeps its module cache. Without it each start rebuilds
  // the cache, which took about 19 s on GitHub's Windows runner.
  "PSModuleAnalysisCachePath",
] as const;

function systemRootOf(source: Env): string | null {
  const root = source.SystemRoot;
  return root && path.win32.isAbsolute(root) ? root : null;
}

/** The inbox Windows PowerShell, found only under SystemRoot. */
export function powershellExecutable(source: Env = process.env): string | null {
  const root = systemRootOf(source);
  return root
    ? path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : null;
}

/**
 * The helper's whole environment. PSModulePath is set to the inbox module
 * folder: an inherited value (for example PowerShell 7's) stops 5.1 from
 * loading its own modules, and an empty one leaves it guessing.
 */
export function powershellEnv(source: Env = process.env): Record<string, string> | null {
  const root = systemRootOf(source);
  if (!root) return null;
  const env: Record<string, string> = { SystemRoot: root, WINDIR: root };
  for (const name of KEEP) {
    const value = source[name];
    if (value) env[name] = value;
  }
  // A fixed system PATH, never the inherited one: without one, Windows
  // PowerShell took about 19 s to start on GitHub's Windows runner.
  env.Path = [
    path.win32.join(root, "System32"),
    root,
    path.win32.join(root, "System32", "Wbem"),
    path.win32.join(root, "System32", "WindowsPowerShell", "v1.0"),
  ].join(";");
  env.PSModulePath = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "Modules");
  return env;
}

/**
 * Fixed command line; no model or renderer data enters it. Bypass applies to
 * this one process, so a machine whose policy is Restricted (the Windows
 * client default) can still run BitBot's own signed-off scripts.
 */
export function powershellArgs(script: string): string[] {
  return [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-MTA",
    "-File",
    script,
  ];
}

type ExecFile = (
  file: string,
  args: string[],
  options: ExecFileOptions & { encoding: "utf8" },
  callback: (error: Error | null, stdout: string) => void,
) => { stdin?: { end(): void } | null };

/**
 * Run one of BitBot's own helper scripts and return its stdout, or null when
 * PowerShell cannot be found, the script fails, times out or is aborted.
 * Same executable, arguments and environment as the screen reader.
 */
export function runPowerShellScript(
  script: string,
  options: { env?: Env; exec?: ExecFile; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string | null> {
  const source = options.env ?? process.env;
  const executable = powershellExecutable(source);
  const env = powershellEnv(source);
  const signal = options.signal;
  if (!executable || !env || signal?.aborted) return Promise.resolve(null);
  const exec = options.exec ?? (execFile as unknown as ExecFile);
  return new Promise((resolve) => {
    const child = exec(
      executable,
      powershellArgs(script),
      {
        env,
        windowsHide: true,
        timeout: options.timeoutMs ?? 5000,
        maxBuffer: 256 * 1024,
        signal,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error || signal?.aborted) return resolve(null);
        resolve(typeof stdout === "string" ? stdout : null);
      },
    );
    // An open stdin can keep powershell.exe waiting for input; send none.
    child.stdin?.end();
  });
}
