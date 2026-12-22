// The on-device record of what BitBot did, or refused to do (#99).
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { ActionLog, elementName, siteOf } from "../dist/main/actions/action-log.js";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup(options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "bitbot-actions-"));
  dirs.push(dir);
  const file = path.join(dir, "action-log.ndjson");
  let at = Date.UTC(2026, 0, 2, 3, 4, 5);
  const lines = [];
  const log = new ActionLog({
    file,
    now: () => (at += 1000),
    log: (l) => lines.push(l),
    ...options,
  });
  return { dir, file, log, lines };
}
const entry = (overrides = {}) => ({
  taskId: "t-1",
  kind: "click_element",
  app: "notepad",
  element: "Save",
  outcome: "verified",
  ...overrides,
});

test("an entry says when, for which task, what, where and how it ended; newest first", () => {
  const { log, file } = setup();
  log.record(entry());
  log.record(entry({ taskId: "t-2", outcome: "blocked", reason: "window_moved" }));
  assert.deepEqual(log.list(), [
    {
      at: "2026-01-02T03:04:07.000Z",
      taskId: "t-2",
      kind: "click_element",
      app: "notepad",
      element: "Save",
      outcome: "blocked",
      reason: "window_moved",
    },
    {
      at: "2026-01-02T03:04:06.000Z",
      taskId: "t-1",
      kind: "click_element",
      app: "notepad",
      element: "Save",
      outcome: "verified",
    },
  ]);
  assert.equal(log.list(1).length, 1);
  assert.equal(new ActionLog({ file }).list().length, 2, "it survives a restart");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("typed text, content, page text and anything unexpected never reach the file", () => {
  const { log, file } = setup();
  const secret = "synthetic-secret-words";
  log.record(
    entry({
      textLength: secret.length,
      text: secret,
      content: secret,
      detail: secret,
      url: `https://example.com/?q=${secret}`,
      input: { text: secret },
      operation: { text: secret },
      reason: secret,
    }),
  );
  const raw = readFileSync(file, "utf8");
  assert.equal(raw.includes(secret), false);
  assert.equal(log.list()[0].textLength, secret.length);
});

test("addresses, links and long numbers in a button's name are not kept; a sentence is only its type", () => {
  const { log } = setup();
  for (const element of [
    "Call +91 98765 43210",
    "Pay card 4111-1111-1111-1111",
    "Remove a.person@example.com",
    "Open https://example.com/reset?token=synthetic",
    "Page 2 of 14",
  ])
    log.record(entry({ element }));
  assert.deepEqual(
    log
      .list()
      .map((e) => e.element)
      .reverse(),
    ["Call +[number]", "Pay card [number]", "Remove [address]", "Open [link]", "Page 2 of 14"],
  );
  assert.equal(elementName("ControlType.Button", "Save"), "Save");
  assert.equal(
    elementName("Button", "Message from Asha: the results came back, please call me tonight"),
    "Button",
  );
  assert.equal(elementName("ListItem", "Private subject"), "ListItem");
});

test("names are capped and stay on one line", () => {
  const { log, file } = setup();
  log.record(entry({ element: `a\n\u202e${"x".repeat(500)}` }));
  assert.ok(log.list()[0].element.length <= 80);
  assert.equal(/[\n\u202e]/u.test(log.list()[0].element), false);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
});

test("a web address is kept as its site only", () => {
  assert.equal(siteOf("https://user:pw@example.com/reset/abc?token=1#x"), "https://example.com");
  assert.equal(siteOf("not a url"), undefined);
});

test("an entry that is not an action is not written", () => {
  const { log, file } = setup();
  for (const bad of [
    entry({ kind: "x y" }),
    entry({ outcome: "great" }),
    entry({ taskId: 3 }),
    null,
  ])
    log.record(bad);
  assert.equal(existsSync(file), false);
});

test("damaged and torn lines are skipped, and the next entry still lands on its own line", () => {
  const { log, file } = setup();
  log.record(entry());
  appendFileSync(file, 'garbage\n[1]\n{"at":"x","kind":5}\n{"at":"2026-01-0'); // torn by a crash
  assert.equal(log.list().length, 1);
  const next = new ActionLog({ file });
  next.record(entry({ taskId: "t-9" }));
  assert.deepEqual(
    next.list().map((e) => e.taskId),
    ["t-9", "t-1"],
  );
});

test("a damaged entry that names more than the allowed fields shows only those", () => {
  const { log, file } = setup();
  writeFileSync(
    file,
    `${JSON.stringify({ at: "2026-01-02T03:04:05.000Z", ...entry(), text: "private" })}\n`,
  );
  assert.equal("text" in log.list()[0], false);
});

test("the file stays under its cap and keeps the newest entries", () => {
  const { log, file, dir } = setup({ maxBytes: 4096 });
  for (let i = 0; i < 200; i++) log.record(entry({ taskId: `t-${i}` }));
  assert.ok(statSync(file).size <= 4096);
  const kept = log.list().map((e) => e.taskId);
  assert.equal(kept[0], "t-199");
  assert.ok(kept.length > 10);
  assert.deepEqual(
    kept,
    kept.map((_, i) => `t-${199 - i}`),
    "no gaps",
  );
  assert.deepEqual(readdirSync(dir), ["action-log.ndjson"], "no temporary file is left");
});

test("a file already over the cap is not read whole and is trimmed on the next entry", () => {
  const { log, file } = setup({ maxBytes: 4096 });
  writeFileSync(file, `${"x".repeat(100_000)}\n`);
  assert.deepEqual(log.list(), []);
  log.record(entry());
  assert.equal(log.list().length, 1);
  assert.ok(statSync(file).size <= 4096);
});

test("clear removes every entry and any leftover temporary file", () => {
  const { log, file, dir } = setup();
  log.record(entry());
  writeFileSync(`${file}.tmp`, "left over");
  assert.equal(log.clear(), true);
  assert.deepEqual(log.list(), []);
  assert.deepEqual(readdirSync(dir), []);
  log.record(entry());
  assert.equal(log.list().length, 1);
});

test("a log that cannot be written never throws, and says so without the entry", () => {
  const { dir, lines } = setup();
  const file = path.join(dir, "folder");
  mkdirSync(file);
  writeFileSync(path.join(file, "inside"), "x");
  const log = new ActionLog({ file, log: (l) => lines.push(l) });
  log.record(entry({ element: "Private name" }));
  assert.deepEqual(log.list(), []);
  assert.equal(log.clear(), false);
  assert.ok(lines.length >= 1);
  assert.equal(lines.join().includes("Private name"), false);
});
