/** How fast BitBot's pointer moves: the user's choice, checked and saved by main (#37). */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { CURSOR_SPEEDS, type CursorSpeed } from "./pointer-types";

const isSpeed = (value: unknown): value is CursorSpeed =>
  (CURSOR_SPEEDS as readonly unknown[]).includes(value);

export class PointerSpeed {
  private current: CursorSpeed = "balanced";

  constructor(private readonly file: string) {
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { speed?: unknown } | null;
      if (isSpeed(saved?.speed)) this.current = saved.speed;
    } catch {
      // No file yet, or a damaged one: balanced.
    }
  }

  get value(): CursorSpeed {
    return this.current;
  }

  /** `value` comes from the renderer. False if it is not a speed or could not be saved. */
  set(value: unknown): boolean {
    if (!isSpeed(value)) return false;
    try {
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ speed: value }));
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      return false;
    }
    this.current = value;
    return true;
  }
}
