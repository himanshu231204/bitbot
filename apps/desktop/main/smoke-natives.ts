/**
 * Checks for the packaged smoke test: the native modules load and every
 * PowerShell host exists as a real file next to app.asar. Without them
 * desktop actions and memory search fail only when a user first needs them.
 * Does not import Electron so node:test can load it directly.
 */

import { existsSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { unpackedScriptPath } from "./actions/ui-automation";
import { loadSqliteVec } from "./memory/memory-store";

export interface NativeReport {
  problems: string[];
  /** The .ps1 files packaged, for the smoke test to compare with the source. */
  scripts: string[];
}

function defaultLoadRobot(): void {
  require("robotjs");
}

function defaultLoadSqliteVec(): void {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  try {
    loadSqliteVec(db);
    db.prepare("SELECT vec_version()").get();
  } finally {
    db.close();
  }
}

export function checkNativeParts(options: {
  scriptsDir: string;
  loadRobot?: () => void;
  loadSqliteVec?: () => void;
}): NativeReport {
  const problems: string[] = [];
  const loads: [string, () => void][] = [
    ["robotjs", options.loadRobot ?? defaultLoadRobot],
    ["sqlite-vec", options.loadSqliteVec ?? defaultLoadSqliteVec],
  ];
  for (const [name, load] of loads) {
    try {
      load();
    } catch (err) {
      problems.push(`${name}: ${(err as Error).message}`);
    }
  }
  const scripts = readdirSync(options.scriptsDir)
    .filter((file) => file.endsWith(".ps1"))
    .sort();
  if (scripts.length === 0) problems.push("no PowerShell scripts are packaged");
  for (const script of scripts) {
    if (!existsSync(unpackedScriptPath(script, options.scriptsDir))) {
      problems.push(`${script} is not unpacked`);
    }
  }
  return { problems, scripts };
}
