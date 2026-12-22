/**
 * The action log (#99): what BitBot did or refused to do, kept on this device
 * for the user. One JSON object per line, written only from the dispatch gate
 * and driver results, never from what the worker says happened.
 *
 * It never holds typed text, file content, page text, frames or full web
 * addresses. Callers pass a length or a site instead (`textLength`, siteOf),
 * and only the fields below are copied, so an extra one cannot slip in.
 */
import {
  appendFileSync,
  closeSync,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

import type { ClickOutcome } from "./screen-actions";

export const ACTION_LOG_MAX_BYTES = 256 * 1024;
const MAX_NAME = 80;

const OUTCOMES = new Set<string>([
  "verified",
  "not_verified",
  "blocked",
  "cancelled",
  "failed",
  "declined",
  "paused",
] satisfies ClickOutcome[]);

export interface ActionEntry {
  taskId: string;
  /** The proposal, such as click_element. */
  kind: string;
  /** What it asked for within that kind, such as press_key. */
  operation?: string;
  /** The process, app or site it was aimed at. */
  app?: string;
  /** The control or file it was aimed at. Leave out names that are content, such as a mail subject. */
  element?: string;
  outcome: ClickOutcome;
  /** A gate reason code for anything that did not run. */
  reason?: string;
  /** Characters typed or written; never the text. */
  textLength?: number;
}
export type LoggedAction = ActionEntry & { at: string };

/** "https://host" of a web address: no path, query, fragment or sign-in. */
export function siteOf(url: string): string | undefined {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

const COMMAND_TYPES = new Set(
  "Button CheckBox ComboBox MenuItem RadioButton Slider SplitButton".split(" "),
);

/**
 * How the log names a control. A button's name says what it does; other names,
 * such as a list item's, are often content (a mail subject), so only the type
 * is kept for those.
 */
export function elementName(type: string, controlName: string): string {
  const command = COMMAND_TYPES.has(type.replace(/^ControlType\./u, ""));
  return command && controlName.trim().length <= MAX_COMMAND_NAME ? controlName : type;
}
/** A longer name is a sentence, such as a notification with its text. */
const MAX_COMMAND_NAME = 60;

/** Button names can carry an address or an account, card or phone number. */
const withoutPrivate = (text: string): string =>
  text
    .replace(/\b(?:https?:\/\/|www\.)\S+/giu, "[link]")
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/gu, "[address]")
    .replace(/\p{Nd}(?:[\s().-]{0,2}\p{Nd}){5,}/gu, "[number]");

const CODE = /^[a-z][a-z0-9_]{0,39}$/u;
const code = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
const name = (value: unknown): string | undefined =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
        .trim()
        .slice(0, MAX_NAME) || undefined
    : undefined;

/** Only known fields with the right shape, or null if it is not an entry. */
function clean(value: unknown): LoggedAction | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.at !== "string" || Number.isNaN(Date.parse(v.at))) return null;
  if (typeof v.taskId !== "string" || v.taskId.length > 64 || !code(v.kind)) return null;
  if (typeof v.outcome !== "string" || !OUTCOMES.has(v.outcome)) return null;
  const app = name(v.app);
  const element = typeof v.element === "string" ? name(withoutPrivate(v.element)) : undefined;
  return {
    at: v.at,
    taskId: v.taskId,
    kind: v.kind,
    ...(code(v.operation) ? { operation: v.operation } : {}),
    ...(app ? { app } : {}),
    ...(element ? { element } : {}),
    outcome: v.outcome as ClickOutcome,
    ...(code(v.reason) ? { reason: v.reason } : {}),
    ...(Number.isSafeInteger(v.textLength) && (v.textLength as number) >= 0
      ? { textLength: v.textLength as number }
      : {}),
  };
}

export class ActionLog {
  private readonly maxBytes: number;

  constructor(
    private readonly options: {
      file: string;
      maxBytes?: number;
      now?: () => number;
      /** Diagnostics: says that the log failed, never what the entry was. */
      log?: (line: string) => void;
    },
  ) {
    this.maxBytes = options.maxBytes ?? ACTION_LOG_MAX_BYTES;
  }

  /** Append one entry. A log that cannot be written must not fail an action. */
  record(entry: ActionEntry): void {
    try {
      const at = new Date(this.options.now?.() ?? Date.now()).toISOString();
      const safe = clean({ ...entry, at });
      if (!safe) return;
      const line = `${JSON.stringify(safe)}\n`;
      const { size, torn } = this.end();
      if (size + line.length * 4 > this.maxBytes) return this.trim(line);
      // After a crash mid-write, start a new line instead of joining the torn one.
      appendFileSync(this.options.file, torn ? `\n${line}` : line, { mode: 0o600 });
    } catch (err) {
      this.failed("written", err);
    }
  }

  /** The newest entries first. Damaged lines are skipped. */
  list(limit = 200): LoggedAction[] {
    return this.lines().reverse().slice(0, Math.max(0, limit));
  }

  /** Delete every entry. False if the file is still there. */
  clear(): boolean {
    try {
      rmSync(this.temporary, { force: true });
      rmSync(this.options.file, { force: true });
      return true;
    } catch (err) {
      this.failed("cleared", err);
      return false;
    }
  }

  private get temporary(): string {
    return `${this.options.file}.tmp`;
  }

  private end(): { size: number; torn: boolean } {
    const size = statSync(this.options.file, { throwIfNoEntry: false })?.size ?? 0;
    return { size, torn: size > 0 && this.tail(1) !== "\n" };
  }

  /** The last bytes of the file, so an oversized file is never read whole. */
  private tail(bytes: number): string {
    const fd = openSync(this.options.file, "r");
    try {
      const { size } = fstatSync(fd);
      const length = Math.min(size, bytes);
      const buffer = Buffer.alloc(length);
      return buffer.toString("utf8", 0, readSync(fd, buffer, 0, length, size - length));
    } finally {
      closeSync(fd);
    }
  }

  private lines(): LoggedAction[] {
    let text: string;
    try {
      text = this.tail(this.maxBytes);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.failed("read", err);
      return [];
    }
    return text.split("\n").flatMap((raw) => {
      try {
        const entry = clean(JSON.parse(raw));
        return entry ? [entry] : [];
      } catch {
        return [];
      }
    });
  }

  /** Keep the newest half and add the line, replacing the file in one step. */
  private trim(line: string): void {
    const kept: string[] = [];
    let size = Buffer.byteLength(line);
    for (const entry of this.lines().reverse()) {
      const raw = `${JSON.stringify(entry)}\n`;
      size += Buffer.byteLength(raw);
      if (size > this.maxBytes / 2) break;
      kept.unshift(raw);
    }
    writeFileSync(this.temporary, kept.join("") + line, { mode: 0o600 });
    renameSync(this.temporary, this.options.file);
  }

  private failed(what: string, err: unknown): void {
    const reason = (err as NodeJS.ErrnoException)?.code ?? "unknown error";
    this.options.log?.(`action log could not be ${what} (${reason})`);
  }
}
