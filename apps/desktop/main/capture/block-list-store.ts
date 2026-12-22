/** The user's own list of windows that pause sharing, kept in BitBot's user-data folder (#44). */
import fs from "node:fs";
import path from "node:path";

import { checkBlockList, type BlockListCheck } from "./sensitive-windows";

export class BlockListStore {
  /** Undefined until read; null when the file exists but cannot be trusted. */
  private cached: string[] | null | undefined;

  constructor(private readonly file: string) {}

  /**
   * The saved entries. Null when the file is damaged or unreadable: the user's
   * blocks are then unknown, so sharing must stay paused until they are saved again.
   */
  entries(): readonly string[] | null {
    if (this.cached === undefined) this.cached = this.read();
    return this.cached;
  }

  set(value: unknown): BlockListCheck {
    const checked = checkBlockList(value);
    if (!checked.ok) return checked;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(checked.entries), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      return {
        ok: false,
        reason: "BitBot could not save the block list. Check disk space and try again.",
      };
    }
    this.cached = checked.entries;
    return checked;
  }

  private read(): string[] | null {
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
    }
    try {
      const checked = checkBlockList(JSON.parse(text));
      return checked.ok ? checked.entries : null;
    } catch {
      return null;
    }
  }
}
