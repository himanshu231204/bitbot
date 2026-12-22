/**
 * Small choices the user makes in the bar, kept by main as one JSON file in
 * userData. Electron-free. A missing or damaged file means the safe defaults:
 * dry run on, and the welcome shown.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const DEFAULTS = { dryRun: true, welcomed: false };
type Values = typeof DEFAULTS;

export class Preferences {
  private values: Values = { ...DEFAULTS };

  constructor(private readonly file: string) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Values> | null;
      for (const key of Object.keys(DEFAULTS) as (keyof Values)[])
        if (typeof saved?.[key] === "boolean") this.values[key] = saved[key];
    } catch {
      // Defaults.
    }
  }

  get<K extends keyof Values>(key: K): boolean {
    return this.values[key];
  }

  /** `value` may come from the renderer. False if it is not a boolean or could not be saved. */
  set(key: keyof Values, value: unknown): boolean {
    if (typeof value !== "boolean") return false;
    const next = { ...this.values, [key]: value };
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify(next));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      return false;
    }
    this.values = next;
    return true;
  }
}
