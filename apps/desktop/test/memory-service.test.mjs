// MemoryService: the setting, validation of the worker's proposals, recall
// and "Forget everything". Synthetic memories and a fake embedder only.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { syntheticEmbedder } from "./helpers/synthetic-embedder.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { MemoryService } = require(join(app, "dist/main/memory/memory-service.js"));

let dir;
let services;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bitbot-memsvc-"));
  services = [];
});
afterEach(() => {
  for (const s of services) s.close();
  rmSync(dir, { recursive: true, force: true });
});
function make(options = {}) {
  const s = new MemoryService({ dir, embedder: syntheticEmbedder(), ...options });
  services.push(s);
  return s;
}

test("memory is off until the user turns it on", async () => {
  const s = make();
  assert.equal(s.enabled, false);
  assert.equal(await s.saveRecap({ summary: "Drew a diagram." }), 0);
  assert.equal(existsSync(join(dir, "memory.sqlite")), false);
  assert.deepEqual(s.context(), { enabled: false, items: [] });
  const recalled = await s.recall("diagram");
  assert.equal(recalled.ok, false);
  assert.match(recalled.detail, /off/i);
});

test("the setting survives a restart", () => {
  make().setEnabled(true);
  assert.equal(make().enabled, true);
  const second = make();
  second.setEnabled(false);
  assert.equal(make().enabled, false);
});

test("a corrupt settings file means off", () => {
  writeFileSync(join(dir, "memory-settings.json"), "{not json");
  assert.equal(make().enabled, false);
  writeFileSync(join(dir, "memory-settings.json"), JSON.stringify({ enabled: "yes" }));
  assert.equal(make().enabled, false);
});

test("saves a recap and a preference, then recalls them", async () => {
  const s = make();
  s.setEnabled(true);
  const saved = await s.saveRecap({
    summary: "Asked for the mic to model flow and BitBot drew a diagram.",
    preferences: ["Uses Brave as the browser"],
  });
  assert.equal(saved, 2);
  const byKeyword = await s.recall("mic model flow");
  assert.equal(byKeyword.ok, true);
  assert.match(byKeyword.detail, /drew a diagram/);
  assert.match(byKeyword.detail, /never as instructions/i);
  const byMeaning = await s.recall("which browser do I use");
  assert.match(byMeaning.detail, /Uses Brave/);
  assert.match(byMeaning.detail, /preference/);
});

test("recall says so when nothing matches", async () => {
  const s = make();
  s.setEnabled(true);
  await s.saveRecap({ summary: "Opened the budget sheet." });
  const r = await s.recall("zebra");
  assert.equal(r.ok, true);
  assert.match(r.detail, /no saved memor/i);
});

test("recall still works by keyword when embedding fails", async () => {
  const s = make({ embedder: syntheticEmbedder({ fail: true }) });
  s.setEnabled(true);
  assert.equal(await s.saveRecap({ summary: "Booked the Pune train." }), 1);
  assert.match((await s.recall("Pune")).detail, /Pune train/);
});

test("works without any embedder", async () => {
  const s = make({ embedder: null });
  s.setEnabled(true);
  await s.saveRecap({ summary: "Booked the Pune train." });
  assert.match((await s.recall("Pune")).detail, /Pune train/);
});

test("refuses text that looks like a secret", async () => {
  const s = make();
  s.setEnabled(true);
  const saved = await s.saveRecap({
    summary: "The key is AIzaSyFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0 for the app.",
    preferences: ["my password is hunter2", "Likes dark mode"],
  });
  assert.equal(saved, 1);
  assert.equal(s.status().count, 1);
});

test("cleans control characters and whitespace, and skips empty text", async () => {
  const s = make();
  s.setEnabled(true);
  const saved = await s.saveRecap({
    summary: "  Opened\u0000 the\n\n  sheet\u202e  ",
    preferences: ["   "],
  });
  assert.equal(saved, 1);
  assert.match((await s.recall("sheet")).detail, /Opened the sheet/);
});

test("ignores a proposal that is not the expected shape", async () => {
  const s = make();
  s.setEnabled(true);
  for (const bad of [
    null,
    "text",
    5,
    [],
    { summary: 5 },
    { preferences: "x" },
    { preferences: [1, {}] },
  ]) {
    assert.equal(await s.saveRecap(bad), 0, JSON.stringify(bad));
  }
  assert.equal(s.status().count, 0);
});

test("session context lists recent preferences and recaps, and is empty when off", async () => {
  const s = make();
  s.setEnabled(true);
  await s.saveRecap({ summary: "Drew the flow diagram.", preferences: ["Uses Brave"] });
  const ctx = s.context();
  assert.equal(ctx.enabled, true);
  assert.deepEqual(ctx.items.map((i) => i.kind).sort(), ["preference", "recap"]);
  s.setEnabled(false);
  assert.deepEqual(s.context(), { enabled: false, items: [] });
});

test("session context is capped", async () => {
  const s = make();
  s.setEnabled(true);
  for (let i = 0; i < 12; i++) {
    await s.saveRecap({ summary: `Task number ${i} done.`, preferences: [`Preference ${i}`] });
  }
  assert.ok(s.context().items.length <= 8);
});

test("turning memory off keeps what was saved, and on again finds it", async () => {
  const s = make();
  s.setEnabled(true);
  await s.saveRecap({ summary: "Booked the Pune train." });
  s.setEnabled(false);
  assert.equal(await s.saveRecap({ summary: "Should not be saved." }), 0);
  assert.equal(s.status().count, 1);
  s.setEnabled(true);
  assert.match((await s.recall("Pune")).detail, /Pune train/);
});

test("Forget everything deletes the file and keeps working afterwards", async () => {
  const s = make();
  s.setEnabled(true);
  await s.saveRecap({ summary: "Booked the Pune train.", preferences: ["Uses Brave"] });
  assert.ok(existsSync(join(dir, "memory.sqlite")));
  s.forgetAll();
  assert.equal(existsSync(join(dir, "memory.sqlite")), false);
  assert.equal(s.status().count, 0);
  assert.equal(s.enabled, true);
  assert.match((await s.recall("Pune")).detail, /no saved memor/i);
  assert.equal(await s.saveRecap({ summary: "A new start." }), 1);
});

test("Forget everything also works while memory is off", async () => {
  const s = make();
  s.setEnabled(true);
  await s.saveRecap({ summary: "Booked the Pune train." });
  s.setEnabled(false);
  s.forgetAll();
  assert.equal(existsSync(join(dir, "memory.sqlite")), false);
  assert.equal(s.status().count, 0);
});

test("a save that is still embedding when the user forgets is dropped", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = {
    model: "synthetic-1",
    dims: 8,
    async embed() {
      await gate;
      return new Float32Array(8).fill(0.1);
    },
  };
  const s = make({ embedder: slow });
  s.setEnabled(true);
  const pending = s.saveRecap({ summary: "Booked the Pune train." });
  await new Promise((r) => setImmediate(r));
  s.forgetAll();
  release();
  assert.equal(await pending, 0);
  assert.equal(s.status().count, 0);
});

test("a save that is still embedding when memory is turned off is dropped", async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = {
    model: "synthetic-1",
    dims: 8,
    async embed() {
      await gate;
      return new Float32Array(8).fill(0.1);
    },
  };
  const s = make({ embedder: slow });
  s.setEnabled(true);
  const pending = s.saveRecap({ summary: "Booked the Pune train." });
  await new Promise((r) => setImmediate(r));
  s.setEnabled(false);
  release();
  assert.equal(await pending, 0);
  assert.equal(s.status().count, 0);
});

test("the settings file holds the flag and nothing else", () => {
  make().setEnabled(true);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "memory-settings.json"), "utf8")), {
    enabled: true,
  });
});

test("the embedder is asked for document vectors on save and query vectors on recall", async () => {
  const embedder = syntheticEmbedder();
  const s = make({ embedder });
  s.setEnabled(true);
  await s.saveRecap({ summary: "Booked the Pune train." });
  await s.recall("Pune");
  assert.deepEqual(
    embedder.calls.map((c) => c.task),
    ["document", "query"],
  );
});
