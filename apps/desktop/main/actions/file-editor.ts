/**
 * Workspace file editor for `edit_file` (#31 Stage 3).
 *
 * Main is the authority: every check below runs in Electron main before a
 * single byte is written, and the worker's proposal is validated against the
 * active task and the chosen workspace folder. Nothing is written unless the
 * user confirms a native dialog and the file is still the same file it was
 * when proposed.
 */

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ScreenToolResult } from "./screen-tools";
import type { TimingLog } from "../timing-log";

export interface FileEditorDeps {
  /** The session's chosen workspace folder (absolute, main-only). Null until chosen. */
  workspaceRoot: () => string | null;
  /**
   * Native confirmation. Returns true only on "Apply edits". The signal aborts
   * on Stop, a new task or session end, and the dialog then closes as Discard.
   */
  confirm: (
    summary: { basename: string; oldLines: number; newLines: number },
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** Opt-in timing logger; records `verified_action` on an applied edit. */
  timing?: Pick<TimingLog, "record">;
  /** Monotonic millisecond clock override for tests. */
  now?: () => number;
}

const NO_FOLDER = "No workspace folder is chosen for this session, so I can't edit files.";
const OUTSIDE = "That file is outside the shared folder, so I won't edit it.";
const NOT_FOUND = "I can't find that file in the shared folder.";
const NOT_TEXT = "That file isn't plain text, so I won't overwrite it.";
const CONTENT_TOO_LARGE = "That edit is too large (over 64 KiB), so I won't write it.";
const FILE_TOO_LARGE =
  "That file is too large (over 64 KiB) for me to rewrite, so I left it alone.";
const HARD_LINK = "That file has other hard links, so renaming it would split them.";
const EDIT_SYMLINK = "That file is a shortcut, so I won't edit it directly.";
const EDIT_WRITE_FAILED = "I couldn't write the file right now.";
const CONFIRM_DECLINED = "Edit cancelled: nothing was written.";
const NOT_CURRENT = "That task is no longer current, so nothing was written.";
const CHANGED_UNDERNEATH = "That file changed while you were deciding, so I did not overwrite it.";

const MAX_CONTENT_BYTES = 64 * 1024;
const TMP_PREFIX = ".bitbot-edit-";
const TMP_SUFFIX = ".tmp";
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Strict UTF-8 decode. Throws on invalid sequences. */
function decodeUtf8(bytes: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * Read at most `limit` bytes. Returns null when the file holds more, so a large
 * or growing file is never loaded whole into main.
 */
function readBounded(file: string, limit: number): Buffer | null {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const buf = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < buf.length) {
      const read = readSync(fd, buf, n, buf.length - n, null);
      if (read === 0) break;
      n += read;
    }
    return n > limit ? null : buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Split text into lines the same way the confirmation summary counts them. */
function lineCount(text: string): number {
  return text.split("\n").length;
}

/** True when `child` is `root` or a descendant of `root` (both real paths). */
function isWithin(child: string, root: string): boolean {
  if (child === root) return true;
  const relative = path.relative(root, child);
  // Only a parent segment leaves the root; a folder named "..notes" does not.
  const leaves = relative === ".." || relative.startsWith(`..${path.sep}`);
  return !leaves && !path.isAbsolute(relative);
}

export class FileEditor {
  constructor(private readonly deps: FileEditorDeps) {}

  /**
   * Edit one text file inside the chosen workspace folder.
   *
   * `relPath` is relative to the workspace folder and may not escape it.
   * `content` is the full replacement text (≤ 64 KiB), written as proposed.
   *
   * `isCurrentTask` re-checks the task epoch after the confirmation answers;
   * the caller (the bridge) supplies it per request. Returns `ok:false` with
   * a fixed speakable reason on any refusal, `ok:true` with byte/line counts
   * only on success.
   */
  async editFile(
    relPath: string,
    content: string,
    isCurrentTask: () => boolean,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ScreenToolResult> {
    const current = () => !signal.aborted && isCurrentTask();
    if (!current()) return { ok: false, detail: NOT_CURRENT };

    // 1. A workspace folder must be chosen.
    const root = this.deps.workspaceRoot();
    if (!root) return { ok: false, detail: NO_FOLDER };

    // 2. The path must be relative: no absolute, drive-letter or UNC form.
    if (typeof relPath !== "string" || relPath === "") return { ok: false, detail: NOT_FOUND };
    if (path.isAbsolute(relPath)) return { ok: false, detail: OUTSIDE };
    if (relPath.startsWith("\\\\") || /^[A-Za-z]:/.test(relPath))
      return { ok: false, detail: OUTSIDE };
    // Reject any `..` segment so traversal cannot reach above the folder.
    if (relPath.split(/[/\\]/).some((seg) => seg === "..")) return { ok: false, detail: OUTSIDE };

    const target = path.resolve(root, relPath);
    const parent = path.dirname(target);

    // 3. realpath containment of the parent inside the workspace root.
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      return { ok: false, detail: NOT_FOUND };
    }
    let realParent: string;
    try {
      realParent = realpathSync(parent);
    } catch {
      return { ok: false, detail: NOT_FOUND };
    }
    if (!isWithin(realParent, realRoot)) return { ok: false, detail: OUTSIDE };

    // 4. The target must exist, be a regular file, not a symlink, and have no
    //    other hard links (a rename would silently split them).
    let targetStat: Stats;
    try {
      targetStat = lstatSync(target);
    } catch {
      return { ok: false, detail: NOT_FOUND };
    }
    if (targetStat.isSymbolicLink()) return { ok: false, detail: EDIT_SYMLINK };
    if (!targetStat.isFile()) return { ok: false, detail: NOT_TEXT };
    if (targetStat.nlink > 1) return { ok: false, detail: HARD_LINK };

    // 5. Existing content is bounded (a short replacement must not pull a huge
    //    log into main) and must decode as strict UTF-8 (with BOM handled).
    if (targetStat.size > MAX_CONTENT_BYTES) return { ok: false, detail: FILE_TOO_LARGE };
    let read: Buffer | null;
    try {
      read = readBounded(target, MAX_CONTENT_BYTES);
    } catch {
      return { ok: false, detail: NOT_FOUND };
    }
    if (read === null) return { ok: false, detail: FILE_TOO_LARGE };
    const existing: Buffer = read;
    let oldText: string;
    let hasBom = false;
    try {
      if (existing.subarray(0, 3).equals(BOM)) {
        hasBom = true;
        oldText = decodeUtf8(existing.subarray(3));
      } else {
        oldText = decodeUtf8(existing);
      }
    } catch {
      return { ok: false, detail: NOT_TEXT };
    }

    // 6. Proposed content is bounded and strict UTF-8 (encodable).
    const newBytes = Buffer.from(content, "utf-8");
    if (newBytes.length > MAX_CONTENT_BYTES) return { ok: false, detail: CONTENT_TOO_LARGE };

    // 7. Confirmation names the file and the size of the change.
    const confirmed = await this.deps.confirm(
      {
        basename: path.basename(target),
        oldLines: lineCount(oldText),
        newLines: lineCount(content),
      },
      signal,
    );
    if (!confirmed) return { ok: false, detail: CONFIRM_DECLINED, outcome: "declined" };

    // 8. Task-epoch re-check after the dialog answers.
    if (!current()) return { ok: false, detail: NOT_CURRENT };

    // 9. The folder must still be the one checked before the dialog: a folder
    //    swapped for a link elsewhere must not carry the write out of the workspace.
    try {
      if (realpathSync(parent) !== realParent) return { ok: false, detail: CHANGED_UNDERNEATH };
    } catch {
      return { ok: false, detail: CHANGED_UNDERNEATH };
    }

    // 10. Re-stat and re-read: identity, mtimeMs, size and the bytes themselves
    //     must match the proposal-time snapshot, so an outside edit that kept the
    //     size and time is not overwritten.
    let after: Stats;
    try {
      // lstat, as before the dialog: a file swapped for a link must not pass
      // by following the link to something of the same size and time.
      after = lstatSync(target);
    } catch {
      return { ok: false, detail: CHANGED_UNDERNEATH };
    }
    if (
      !after.isFile() ||
      after.dev !== targetStat.dev ||
      after.ino !== targetStat.ino ||
      after.nlink !== 1 ||
      after.mtimeMs !== targetStat.mtimeMs ||
      after.size !== targetStat.size
    ) {
      return { ok: false, detail: CHANGED_UNDERNEATH };
    }
    try {
      const now = readBounded(target, MAX_CONTENT_BYTES);
      if (now === null || !now.equals(existing)) return { ok: false, detail: CHANGED_UNDERNEATH };
    } catch {
      return { ok: false, detail: CHANGED_UNDERNEATH };
    }

    // 11. Atomic write: temp file in the checked real folder carrying the
    //     target's mode bits, then rename over the target. Temp cleaned on every path.
    const dir = realParent;
    const destination = path.join(realParent, path.basename(target));
    const tmp = path.join(dir, `${TMP_PREFIX}${randomUUID()}${TMP_SUFFIX}`);
    try {
      const outBytes = hasBom ? Buffer.concat([BOM, newBytes]) : newBytes;
      writeFileSync(tmp, outBytes);
      chmodSync(tmp, targetStat.mode & 0o7777);
      renameSync(tmp, destination);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        // Temp file best-effort cleanup; nothing more to do.
      }
      return { ok: false, detail: EDIT_WRITE_FAILED, outcome: "failed" };
    }

    try {
      this.deps.timing?.record({
        domain: "desktop",
        tsMs: this.deps.now ? this.deps.now() : performance.now(),
        stage: "verified_action",
      });
    } catch {
      // Timing must never fail an applied edit.
    }

    return {
      ok: true,
      detail: `${newBytes.length} bytes, ${lineCount(content)} lines`,
    };
  }
}
