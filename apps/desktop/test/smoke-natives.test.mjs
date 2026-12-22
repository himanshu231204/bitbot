// What the packaged smoke test checks: native modules and unpacked PowerShell hosts.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const { checkNativeParts } = require(join(app, "dist/main/smoke-natives.js"));

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** An installed layout: scripts listed inside app.asar, real files in app.asar.unpacked. */
function layout(packed, unpacked) {
  const root = mkdtempSync(join(tmpdir(), "bitbot-natives-"));
  dirs.push(root);
  const inside = join(root, "app.asar", "actions");
  const outside = join(root, "app.asar.unpacked", "actions");
  mkdirSync(inside, { recursive: true });
  mkdirSync(outside, { recursive: true });
  for (const name of packed) writeFileSync(join(inside, name), "");
  for (const name of unpacked) writeFileSync(join(outside, name), "");
  return inside;
}
const fine = { loadRobot: () => {}, loadSqliteVec: () => {} };

test("everything present reports the scripts and no problems", () => {
  const scriptsDir = layout(["a.ps1", "b.ps1", "x.js"], ["a.ps1", "b.ps1"]);
  assert.deepEqual(checkNativeParts({ ...fine, scriptsDir }), {
    problems: [],
    scripts: ["a.ps1", "b.ps1"],
  });
});

test("a script that was not unpacked, or no script at all, is a problem", () => {
  const missing = checkNativeParts({ ...fine, scriptsDir: layout(["a.ps1", "b.ps1"], ["a.ps1"]) });
  assert.deepEqual(missing.problems, ["b.ps1 is not unpacked"]);
  const none = checkNativeParts({ ...fine, scriptsDir: layout([], []) });
  assert.deepEqual(none.problems, ["no PowerShell scripts are packaged"]);
});

test("a native module that does not load is a problem", () => {
  const fail = (what) => () => {
    throw new Error(`cannot load ${what}`);
  };
  const report = checkNativeParts({
    scriptsDir: layout(["a.ps1"], ["a.ps1"]),
    loadRobot: fail("robot"),
    loadSqliteVec: fail("vec"),
  });
  assert.deepEqual(report.problems, ["robotjs: cannot load robot", "sqlite-vec: cannot load vec"]);
});

test("the real sqlite-vec library loads with the default loader", () => {
  const report = checkNativeParts({
    scriptsDir: layout(["a.ps1"], ["a.ps1"]),
    loadRobot: () => {},
  });
  assert.deepEqual(report.problems, []);
});
