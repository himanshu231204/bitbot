// FileEditor: path containment, encoding/BOM/symlink/hardlink rules,
// confirmation, atomic write. Temp dirs only; no real user files.
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename, sep } from "node:path";
import { FileEditor } from "../dist/main/actions/file-editor.js";

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "bitbot-edit-"));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function write(root, rel, bytes) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes);
  return full;
}

function read(p) {
  return readFileSync(p);
}

function waitFor(check, ms = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      clearInterval(iv);
      reject(new Error("timed out waiting for condition"));
    }, ms);
    const iv = setInterval(() => {
      if (check()) {
        clearTimeout(t);
        clearInterval(iv);
        resolve();
      }
    }, 10);
  });
}

function controllableConfirm() {
  let release;
  const promise = new Promise((resolve) => {
    release = (v) => resolve(v);
  });
  const calls = [];
  const confirm = async (summary) => {
    calls.push(summary);
    await promise;
    return true;
  };
  return { calls, confirm, release };
}

describe("FileEditor.editFile", () => {
  test("refuses when no workspace folder is chosen", async () => {
    const editor = new FileEditor({
      workspaceRoot: () => null,
      confirm: async () => true,
    });
    const r = await editor.editFile("notes.txt", "hi", () => true);
    assert.equal(r.ok, false);
    assert.match(r.detail, /no folder|folder/);
  });

  test("refuses an absolute path", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const abs = join(root, "escape.txt");
      writeFileSync(abs, "outside");
      const r = await editor.editFile(abs, "hi", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /outside|folder/);
    } finally {
      cleanup();
    }
  });

  test("refuses a parent-escaping traversal path (../escape.txt)", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("../escape.txt", "hi", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /outside|folder/);
    } finally {
      cleanup();
    }
  });

  test("refuses when the target is a symlink", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      writeFileSync(join(root, "real.txt"), "real content");
      try {
        symlinkSync(join(root, "real.txt"), join(root, "link.txt"));
      } catch (err) {
        if (err.code === "EPERM" || err.code === "EACCES") {
          console.log(`skipping symlink test: ${err.code}`);
          return;
        }
        throw err;
      }
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("link.txt", "nope", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /shortcut|symlink|plain text/);
      assert.equal(read(join(root, "real.txt")).toString("utf8"), "real content");
    } finally {
      cleanup();
    }
  });

  test("refuses a symlinked parent directory that escapes the workspace", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const outside = mkdtempSync(join(tmpdir(), "bitbot-outside-"));
      writeFileSync(join(outside, "escape.txt"), "outside content");
      try {
        symlinkSync(outside, join(root, "linked"));
      } catch (err) {
        if (err.code === "EPERM" || err.code === "EACCES") {
          console.log(`skipping symlinked-parent test: ${err.code}`);
          rmSync(outside, { recursive: true, force: true });
          return;
        }
        throw err;
      }
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("linked/escape.txt", "nope", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /outside|folder/);
      assert.equal(readFileSync(join(outside, "escape.txt"), "utf8"), "outside content");
      rmSync(outside, { recursive: true, force: true });
    } finally {
      cleanup();
    }
  });

  test("refuses a target with more than one hard link (hardlink)", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      writeFileSync(join(root, "real.txt"), "real content");
      linkSync(join(root, "real.txt"), join(root, "hard.txt"));
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("real.txt", "nope", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /hard link|link|plain text/);
      assert.equal(read(join(root, "real.txt")).toString("utf8"), "real content");
    } finally {
      cleanup();
    }
  });

  test("refuses a non-UTF-8 existing file and leaves it byte-identical", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "bad.txt");
      writeFileSync(full, Buffer.from([0x61, 0x79, 0xff, 0x7a]));
      const before = read(full);
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("bad.txt", "replacement", () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /plain text|utf-8|encoding/);
      assert.deepEqual(read(full), before);
    } finally {
      cleanup();
    }
  });

  test("preserves a UTF-8 BOM and replaces the content", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "bom.txt");
      writeFileSync(full, Buffer.concat([BOM, Buffer.from("old\n")]));
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("bom.txt", "new\n", () => true);
      assert.equal(r.ok, true);
      const bytes = read(full);
      assert.ok(bytes.subarray(0, 3).equals(BOM), "BOM preserved");
      assert.equal(bytes.subarray(3).toString("utf8"), "new\n");
    } finally {
      cleanup();
    }
  });

  test("confirm false leaves the file byte-identical", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "original\n");
      const before = read(full);
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => false,
      });
      const r = await editor.editFile("notes.txt", "replacement\n", () => true);
      assert.equal(r.ok, false);
      assert.deepEqual(read(full), before);
    } finally {
      cleanup();
    }
  });

  test("isCurrentTask flipping false during confirm means no write", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "original\n");
      const before = read(full);
      const { calls, confirm, release } = controllableConfirm();
      let current = true;
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm,
      });
      const p = editor.editFile("notes.txt", "replacement\n", () => current);
      await waitFor(() => calls.length === 1);
      current = false;
      release(true);
      const r = await p;
      assert.equal(r.ok, false);
      assert.deepEqual(read(full), before);
    } finally {
      cleanup();
    }
  });

  test("file modified between proposal and confirm-answer is refused as changed-underneath", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "original\n");
      const { calls, confirm, release } = controllableConfirm();
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm,
      });
      const p = editor.editFile("notes.txt", "replacement\n", () => true);
      await waitFor(() => calls.length === 1);
      writeFileSync(full, "modified by outsider\n");
      release(true);
      const r = await p;
      assert.equal(r.ok, false);
      assert.match(r.detail, /changed|underneath/);
      assert.equal(read(full).toString("utf8"), "modified by outsider\n");
    } finally {
      cleanup();
    }
  });

  test("success writes atomically, preserves mode, and leaves no temp file", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "original\n");
      chmodSync(full, 0o644);
      const beforeMode = statSync(full).mode & 0o7777;
      const timing = { records: [], record: (input) => timing.records.push(input) };
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
        timing,
        now: () => 4242,
      });
      const r = await editor.editFile("notes.txt", "replacement\n", () => true);
      assert.equal(r.ok, true);
      assert.match(r.detail, /bytes|lines/);
      assert.equal(read(full).toString("utf8"), "replacement\n");
      assert.equal(statSync(full).mode & 0o7777, beforeMode, "mode bits preserved");
      const leftovers = readdirSync(root).filter((name) => name.startsWith(".bitbot-edit-"));
      assert.deepEqual(leftovers, [], "no temp file left behind");
      assert.deepEqual(timing.records, [
        { domain: "desktop", tsMs: 4242, stage: "verified_action" },
      ]);
    } finally {
      cleanup();
    }
  });

  test("refuses content over 64 KiB with a size reason, leaving the file untouched", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "original\n");
      const before = read(full);
      const bigContent = "x".repeat(64 * 1024 + 1);
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async () => true,
      });
      const r = await editor.editFile("notes.txt", bigContent, () => true);
      assert.equal(r.ok, false);
      assert.match(r.detail, /too large|64 KiB/);
      assert.deepEqual(read(full), before);
    } finally {
      cleanup();
    }
  });

  test("editFile reports basename and old/new line counts to confirm", async () => {
    const { root, cleanup } = makeWorkspace();
    try {
      const full = join(root, "notes.txt");
      writeFileSync(full, "line one\nline two\n");
      const summaries = [];
      const editor = new FileEditor({
        workspaceRoot: () => root,
        confirm: async (summary) => {
          summaries.push(summary);
          return true;
        },
      });
      const r = await editor.editFile("notes.txt", "one\n", () => true);
      assert.equal(r.ok, true);
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0].basename, "notes.txt");
      assert.equal(summaries[0].oldLines, 3);
      assert.equal(summaries[0].newLines, 2);
    } finally {
      cleanup();
    }
  });
});

test("Stop while the confirmation is open closes it and writes nothing", async () => {
  const { root, cleanup } = makeWorkspace();
  try {
    write(root, "notes.txt", Buffer.from("old\n"));
    let confirmSignal = null;
    const editor = new FileEditor({
      workspaceRoot: () => root,
      // Like Electron's dialog: an aborted signal closes the box as Discard.
      confirm: (_summary, signal) =>
        new Promise((resolve) => {
          confirmSignal = signal;
          signal.addEventListener("abort", () => resolve(false), { once: true });
        }),
    });
    const stop = new AbortController();
    const pending = editor.editFile("notes.txt", "new\n", () => !stop.signal.aborted, stop.signal);
    await waitFor(() => confirmSignal !== null);
    assert.equal(confirmSignal.aborted, false);
    stop.abort();
    const r = await pending;
    assert.equal(r.ok, false);
    assert.equal(confirmSignal.aborted, true, "the dialog's signal follows Stop");
    assert.equal(read(join(root, "notes.txt")).toString("utf8"), "old\n");
  } finally {
    cleanup();
  }
});

test("an already stopped edit asks nothing", async () => {
  const { root, cleanup } = makeWorkspace();
  try {
    write(root, "notes.txt", Buffer.from("old\n"));
    let asked = 0;
    const editor = new FileEditor({
      workspaceRoot: () => root,
      confirm: async () => {
        asked++;
        return true;
      },
    });
    const r = await editor.editFile("notes.txt", "new\n", () => true, AbortSignal.abort());
    assert.equal(r.ok, false);
    assert.equal(asked, 0);
    assert.equal(read(join(root, "notes.txt")).toString("utf8"), "old\n");
  } finally {
    cleanup();
  }
});

test("a file swapped for a link while the confirmation is open is not written", async () => {
  const { utimesSync } = await import("node:fs");
  const { root, cleanup } = makeWorkspace();
  try {
    const full = write(root, "notes.txt", Buffer.from("same\n"));
    const decoy = write(root, "decoy.txt", Buffer.from("SAME\n"));
    // Same size and the same whole-second times, so only the link check can tell.
    utimesSync(full, 1_700_000_000, 1_700_000_000);
    utimesSync(decoy, 1_700_000_000, 1_700_000_000);
    const { calls, confirm, release } = controllableConfirm();
    const editor = new FileEditor({ workspaceRoot: () => root, confirm });
    const pending = editor.editFile("notes.txt", "replacement\n", () => true);
    await waitFor(() => calls.length === 1);
    unlinkSync(full);
    try {
      symlinkSync(decoy, full);
    } catch (err) {
      if (err.code === "EPERM" || err.code === "EACCES") return release(true);
      throw err;
    }
    release(true);
    const r = await pending;
    assert.equal(r.ok, false, "the swapped target must be refused");
    assert.equal(lstatSync(full).isSymbolicLink(), true, "the link was left in place");
    assert.equal(read(decoy).toString("utf8"), "SAME\n");
  } finally {
    cleanup();
  }
});

test("a same-size rewrite with the time put back while the confirmation is open is not overwritten", async () => {
  const { utimesSync } = await import("node:fs");
  const { root, cleanup } = makeWorkspace();
  try {
    const full = write(root, "notes.txt", Buffer.from("same\n"));
    utimesSync(full, 1_700_000_000, 1_700_000_000);
    const { calls, confirm, release } = controllableConfirm();
    const editor = new FileEditor({ workspaceRoot: () => root, confirm });
    const pending = editor.editFile("notes.txt", "replacement\n", () => true);
    await waitFor(() => calls.length === 1);
    writeFileSync(full, "SAME\n");
    utimesSync(full, 1_700_000_000, 1_700_000_000);
    release(true);
    const r = await pending;
    assert.equal(r.ok, false, "the outside edit must not be overwritten");
    assert.match(r.detail, /changed|underneath/);
    assert.equal(read(full).toString("utf8"), "SAME\n");
  } finally {
    cleanup();
  }
});

test("a folder swapped for a link to outside the workspace while the confirmation is open is not written", async () => {
  const { renameSync } = await import("node:fs");
  const { root, cleanup } = makeWorkspace();
  const outside = mkdtempSync(join(tmpdir(), "bitbot-outside-"));
  try {
    const full = write(root, join("sub", "notes.txt"), Buffer.from("same\n"));
    const { calls, confirm, release } = controllableConfirm();
    const editor = new FileEditor({ workspaceRoot: () => root, confirm });
    const pending = editor.editFile("sub/notes.txt", "replacement\n", () => true);
    await waitFor(() => calls.length === 1);
    // The same file (same inode, size and time) now sits outside, behind a folder link.
    try {
      linkSync(full, join(outside, "notes.txt"));
      renameSync(join(root, "sub"), join(root, "moved"));
      symlinkSync(outside, join(root, "sub"), "dir");
    } catch (err) {
      if (err.code === "EPERM" || err.code === "EACCES" || err.code === "EXDEV")
        return release(true);
      throw err;
    }
    release(true);
    const r = await pending;
    assert.equal(r.ok, false, "a write through the swapped folder must be refused");
    assert.equal(read(join(outside, "notes.txt")).toString("utf8"), "same\n");
  } finally {
    cleanup();
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a folder whose real name starts with two dots is still inside the workspace", async () => {
  const { root, cleanup } = makeWorkspace();
  try {
    const full = write(root, join("..notes", "a.txt"), Buffer.from("old\n"));
    try {
      symlinkSync(join(root, "..notes"), join(root, "link"), "dir");
    } catch (err) {
      if (err.code === "EPERM" || err.code === "EACCES") return;
      throw err;
    }
    const editor = new FileEditor({ workspaceRoot: () => root, confirm: async () => true });
    const r = await editor.editFile("link/a.txt", "new\n", () => true);
    assert.equal(r.ok, true, `expected the edit to go through, got: ${r.detail}`);
    assert.equal(read(full).toString("utf8"), "new\n");
  } finally {
    cleanup();
  }
});

test("an existing file over 64 KiB is refused before it is read whole", async () => {
  const { root, cleanup } = makeWorkspace();
  try {
    write(root, "big.log", Buffer.alloc(64 * 1024 + 1, 0x61));
    let asked = 0;
    const editor = new FileEditor({
      workspaceRoot: () => root,
      confirm: async () => (asked++, true),
    });
    const r = await editor.editFile("big.log", "short\n", () => true);
    assert.equal(r.ok, false);
    assert.match(r.detail, /too large|64 KiB/);
    assert.equal(asked, 0, "no confirmation for a file that is too large");
  } finally {
    cleanup();
  }
});
