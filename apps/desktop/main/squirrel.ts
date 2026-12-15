/**
 * Windows installer (Squirrel) lifecycle. The installer starts BitBot with
 * one of these flags, waits for it to finish its work, and expects it to
 * exit without opening a window. `--squirrel-firstrun` is a normal launch.
 */
import { spawn } from "node:child_process";
import path from "node:path";

export type SquirrelCommand = "install" | "updated" | "uninstall" | "obsolete";

const COMMANDS: ReadonlySet<string> = new Set(["install", "updated", "uninstall", "obsolete"]);

/** The lifecycle command in argv, or null for an ordinary launch. */
export function squirrelCommand(argv: readonly string[], platform: string): SquirrelCommand | null {
  if (platform !== "win32") return null;
  const flag = argv[1] ?? "";
  if (!flag.startsWith("--squirrel-")) return null;
  const command = flag.slice("--squirrel-".length);
  return COMMANDS.has(command) ? (command as SquirrelCommand) : null;
}

/** The Update.exe arguments for a command; `obsolete` needs none. */
export function updateArgs(command: SquirrelCommand, exePath: string): string[] {
  const exe = path.win32.basename(exePath);
  if (command === "install" || command === "updated") return [`--createShortcut=${exe}`];
  if (command === "uninstall") return [`--removeShortcut=${exe}`];
  return [];
}

/**
 * Do the installer's work and call `quit` when it is done. Returns false for
 * an ordinary launch, so startup continues.
 */
export function handleSquirrelEvent(quit: () => void): boolean {
  const command = squirrelCommand(process.argv, process.platform);
  if (!command) return false;
  const args = updateArgs(command, process.execPath);
  if (args.length === 0) {
    quit();
    return true;
  }
  const updateExe = path.resolve(path.dirname(process.execPath), "..", "Update.exe");
  const child = spawn(updateExe, args, { detached: true, stdio: "ignore" });
  child.on("error", quit);
  child.on("close", quit);
  return true;
}
