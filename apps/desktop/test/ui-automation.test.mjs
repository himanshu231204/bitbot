import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { UiaReader, readWindowsUia, uiaScriptPath } from "../dist/main/actions/ui-automation.js";

const bounds = { x: -20, y: 10, width: 50, height: 20 };
const control = (id, name = "Save", overrides = {}) => ({
  runtimeId: id,
  name,
  type: "Button",
  sensitive: false,
  bounds,
  ...overrides,
});
const window = (controls = [control("1.2")], overrides = {}) => ({
  windowId: "22",
  processId: 123,
  dpi: 144,
  bounds: { x: -100, y: 0, width: 800, height: 600 },
  controls,
  ...overrides,
});

test("bounded snapshot has local refs, physical geometry and no raw runtime id", async () => {
  const reader = new UiaReader(async () =>
    window([
      control("1.2", "Save"),
      control("1.3", "password", { type: "Edit" }),
      control("1.4", "private", { sensitive: true }),
      control("1.5", "offscreen", { bounds: { x: 1, y: 2, width: 0, height: 1 } }),
      ...Array.from({ length: 100 }, (_, i) => control(`2.${i}`, "x".repeat(200))),
    ]),
  );
  const s = await reader.capture();
  assert.ok(s);
  assert.equal(s.dpi, 144);
  assert.equal(s.elements.length, 80);
  assert.deepEqual(s.elements[0], { ref: "e1", name: "Save", type: "Button", bounds });
  assert.equal(s.elements[1].name.length, 120);
  assert.equal(JSON.stringify(s).includes("password"), false);
  assert.equal(JSON.stringify(s).includes("runtimeId"), false);
});

test("resolve re-reads same window and returns moved bounds, not old coordinates", async () => {
  let data = window();
  const reader = new UiaReader(async () => data);
  const snapshot = await reader.capture();
  const moved = { ...bounds, x: 320 };
  data = window([control("1.2", "Save", { bounds: moved })], {
    bounds: { x: 200, y: 0, width: 800, height: 600 },
  });
  assert.deepEqual(await reader.resolve(snapshot.id, "e1"), {
    ref: "e1",
    type: "Button",
    name: "Save",
    bounds: moved,
  });
  data = window([control("1.2")], { windowId: "33" });
  assert.equal(await reader.resolve(snapshot.id, "e1"), null);
});

test("changed target, disappeared element and duplicate identities fail closed", async () => {
  let data = window();
  const reader = new UiaReader(async () => data);
  let s = await reader.capture();
  data = window([control("1.2", "Delete")]);
  assert.equal(await reader.resolve(s.id, "e1"), null);
  data = window();
  s = await reader.capture();
  data = window([control("1.8")]);
  assert.equal(await reader.resolve(s.id, "e1"), null);
  data = window([control("1.2"), control("1.2")]);
  assert.equal((await reader.capture()).elements.length, 0);
});

test("invalidated, superseded, aborted and errored reads never publish", async () => {
  let data = window();
  const reader = new UiaReader(async () => data);
  const s = await reader.capture();
  assert.ok(s);
  reader.invalidate();
  assert.equal(await reader.resolve(s.id, "e1"), null);
  const s2 = await reader.capture();
  const s3 = await reader.capture();
  assert.notEqual(s2.id, s3.id);
  assert.equal(await reader.resolve(s2.id, "e1"), null);
  data = { windowId: "malformed" };
  assert.equal(await reader.capture(), null);
  const controller = new AbortController();
  controller.abort();
  assert.equal(await reader.capture(controller.signal), null);
  assert.equal(
    await new UiaReader(async () => {
      throw Error("private");
    }).capture(),
    null,
  );
});

test("late concurrent snapshot and resolve are refused", async () => {
  const pending = [];
  const reader = new UiaReader(() => new Promise((resolve) => pending.push(resolve)));
  const old = reader.capture();
  const newer = reader.capture();
  pending[1](window());
  const s = await newer;
  pending[0](window());
  assert.equal(await old, null);
  const resolution = reader.resolve(s.id, "e1");
  reader.invalidate();
  pending[2](window());
  assert.equal(await resolution, null);
});

test(
  "non-Windows host returns unavailable without launching PowerShell",
  { skip: process.platform === "win32" },
  async () => {
    assert.equal(await readWindowsUia(), null);
  },
);

test("duplicate runtime identity on a sensitive control cannot resolve as a normal button", async () => {
  const reader = new UiaReader(async () =>
    window([
      control("1.2", "Save"),
      control("1.2", "private", { sensitive: true }),
      control("1.3", "unclassified", { sensitive: undefined }),
    ]),
  );
  assert.deepEqual((await reader.capture()).elements, []);
});

test("host cap and changed window process fail closed", async () => {
  let data = window(Array.from({ length: 401 }, (_, i) => control(`2.${i}`)));
  const reader = new UiaReader(async () => data);
  assert.equal(await reader.capture(), null);
  data = window();
  const snapshot = await reader.capture();
  data = window([control("1.2")], { processId: 999 });
  assert.equal(await reader.resolve(snapshot.id, "e1"), null);
});

test("aborting an in-flight capture discards its late response", async () => {
  let finish;
  const reader = new UiaReader(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const result = reader.capture(controller.signal);
  controller.abort();
  finish(window());
  assert.equal(await result, null);
});

test("a newer resolution suppresses a late older result", async () => {
  const pending = [];
  const reader = new UiaReader(() => new Promise((resolve) => pending.push(resolve)));
  const capture = reader.capture();
  pending[0](window());
  const s = await capture;
  const older = reader.resolve(s.id, "e1");
  const newer = reader.resolve(s.id, "e1");
  pending[2](window([control("1.2", "Save", { bounds: { ...bounds, x: 100 } })]));
  assert.equal((await newer).bounds.x, 100);
  pending[1](window());
  assert.equal(await older, null);
});

test("a capped label never resolves as a trusted identity", async () => {
  let data = window([control("1.2", "x".repeat(120) + "a")]);
  const reader = new UiaReader(async () => data);
  const s = await reader.capture();
  data = window([control("1.2", "x".repeat(120) + "b")]);
  assert.equal(await reader.resolve(s.id, "e1"), null);
});

test("packaged PowerShell host uses a real unpacked path; development uses dist", () => {
  const dev = path.join("project", "dist", "main", "actions");
  const packaged = path.join("resources", "app.asar", "dist", "main", "actions");
  assert.equal(uiaScriptPath(dev), path.join(dev, "uia-snapshot.ps1"));
  assert.equal(
    uiaScriptPath(packaged),
    path.join("resources", "app.asar.unpacked", "dist", "main", "actions", "uia-snapshot.ps1"),
  );
  const forge = createRequire(import.meta.url)("../forge.config.js");
  assert.equal(forge.packagerConfig.asar.unpack, "**/dist/main/actions/*.ps1");
  const script = fileURLToPath(new URL("../dist/main/actions/uia-snapshot.ps1", import.meta.url));
  assert.equal(uiaScriptPath(), script);
  assert.ok(existsSync(script));
});

test("focused editor eligibility is public but focus identity is private and revalidated", async () => {
  const focus = { runtimeId: "99.1", eligible: true };
  let data = window([control("1.2")], { focusedInput: focus });
  const reader = new UiaReader(async () => data);
  const snapshot = await reader.capture();
  assert.equal(snapshot.inputAvailable, true);
  assert.equal(JSON.stringify(snapshot).includes("99.1"), false);
  assert.deepEqual(await reader.resolveInputTarget(snapshot.id), {
    windowId: "22",
    processId: 123,
    runtimeId: "99.1",
    windowBounds: snapshot.bounds,
  });
  for (const bad of [
    { focusedInput: { runtimeId: "99.2", eligible: true } },
    { focusedInput: { runtimeId: "99.1", eligible: false } },
    { focusedInput: null },
    { processId: 555 },
    { windowId: "55" },
  ]) {
    data = window([control("1.2")], { focusedInput: focus });
    const next = await reader.capture();
    data = { ...data, ...bad };
    assert.equal(await reader.resolveInputTarget(next.id), null);
  }
});

test("semantic states are exposed only for supported control types; stale state is not resolved", async () => {
  let data = window([
    control("1.2", "Toggle", { type: "CheckBox", state: "unchecked" }),
    control("1.3", "Menu", { type: "ComboBox", state: "collapsed" }),
    control("1.4", "Fake", { type: "Button", state: "checked" }),
    control("1.5", "Secret", { type: "Edit", state: "checked" }),
  ]);
  const reader = new UiaReader(async () => data);
  const snapshot = await reader.capture();
  assert.deepEqual(
    snapshot.elements.map((e) => e.state),
    ["unchecked", "collapsed", undefined],
  );
  data = window([control("1.2", "Toggle", { type: "CheckBox", state: "checked" })]);
  assert.equal((await reader.resolveTarget(snapshot.id, "e1"))?.element.state, "checked");
  assert.equal(await reader.resolveTarget(snapshot.id, "e1", undefined, true), null);
});

test("a dialog's text reaches main's gate, and a damaged or cut one is never complete", async () => {
  const read = async (dialog) => {
    const reader = new UiaReader(async () => window([control("1.2", "Yes")], { dialog }));
    const snapshot = await reader.capture();
    const target = await reader.resolveTarget(snapshot.id, "e1");
    assert.deepEqual(target.dialog, snapshot.dialog);
    return snapshot.dialog;
  };
  const whole = { title: "Files", text: ["Delete 40 items?"], complete: true };
  assert.deepEqual(await read(whole), whole);
  assert.equal(await read(undefined), undefined);
  assert.equal(await read(null), undefined);
  for (const dialog of [
    "text",
    { ...whole, complete: "yes" },
    { ...whole, text: "Saved." },
    { ...whole, text: ["Saved.", 7] },
    { ...whole, text: ["x".repeat(900)] },
    { ...whole, text: Array(41).fill("Saved.") },
  ]) {
    const got = await read(dialog);
    assert.equal(got.complete, false);
    assert.ok(got.text.length <= 40 && got.text.every((part) => part.length <= 500));
  }
});

test("the host reads dialog text only outside editors and controls", () => {
  const host = readFileSync(new URL("../main/actions/uia-snapshot.ps1", import.meta.url), "utf8");
  assert.match(host, /\$types -notcontains \$type$/m);
  assert.match(host, /'Document'\) \{ \$dialogComplete = \$false; continue \}/);
});
