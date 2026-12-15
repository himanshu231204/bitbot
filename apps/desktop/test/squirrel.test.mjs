// Windows installer lifecycle flags (main/squirrel.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { squirrelCommand, updateArgs } = require("../dist/main/squirrel.js");
const exe = "C:\\Users\\u\\AppData\\Local\\bitbot\\app-0.1.0\\bitbot.exe";

test("installer flags are recognised on Windows only", () => {
  for (const c of ["install", "updated", "uninstall", "obsolete"]) {
    assert.equal(squirrelCommand([exe, `--squirrel-${c}`, "0.1.0"], "win32"), c);
    assert.equal(squirrelCommand([exe, `--squirrel-${c}`], "linux"), null);
  }
});

test("ordinary launches and first run open the app", () => {
  assert.equal(squirrelCommand([exe], "win32"), null);
  assert.equal(squirrelCommand([exe, "--squirrel-firstrun"], "win32"), null);
  assert.equal(squirrelCommand([exe, "."], "win32"), null);
});

test("install and update add the shortcut, uninstall removes it", () => {
  assert.deepEqual(updateArgs("install", exe), ["--createShortcut=bitbot.exe"]);
  assert.deepEqual(updateArgs("updated", exe), ["--createShortcut=bitbot.exe"]);
  assert.deepEqual(updateArgs("uninstall", exe), ["--removeShortcut=bitbot.exe"]);
  assert.deepEqual(updateArgs("obsolete", exe), []);
});
