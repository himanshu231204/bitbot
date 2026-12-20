// The native click driver: a fixed PowerShell host that reads its request on stdin.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  PowerShellActionDriver,
  CLICK_MOVE,
  clickHostArgs,
  clickScriptPath,
} from "../dist/main/action-driver.js";

const target = {
  element: {
    ref: "e1",
    name: "Turn on",
    type: "Button",
    bounds: { x: 1, y: 2, width: 3, height: 4 },
  },
  windowId: "22",
  processId: 123,
  runtimeId: "42.7.1",
};
const live = () => new AbortController().signal;

function hostReturning(stdout) {
  const calls = [];
  return {
    calls,
    host: async (input, signal) => {
      calls.push({ input, signal });
      return stdout;
    },
  };
}

test("the request goes on stdin as JSON, with the identity main resolved", async () => {
  const { host, calls } = hostReturning('{"ok":true,"method":"invoke"}');
  const result = await new PowerShellActionDriver(host).click(target, live());
  assert.deepEqual(result, { ok: true, method: "invoke" });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].input), {
    windowId: "22",
    processId: 123,
    runtimeId: "42.7.1",
    name: "Turn on",
    type: "Button",
    move: CLICK_MOVE,
  });
});

test("the host command line is fixed and carries no request data", () => {
  const args = clickHostArgs("C:\\app\\dist\\main\\uia-click.ps1");
  assert.deepEqual(args, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-MTA",
    "-File",
    "C:\\app\\dist\\main\\uia-click.ps1",
  ]);
});

test("a mouse click is reported as such", async () => {
  const { host } = hostReturning('{"ok":true,"method":"mouse"}\r\n');
  assert.deepEqual(await new PowerShellActionDriver(host).click(target, live()), {
    ok: true,
    method: "mouse",
  });
});

test("anything but a known answer is a failure", async () => {
  for (const stdout of [
    null,
    "",
    "nope",
    '{"ok":true}',
    '{"ok":true,"method":"tap"}',
    '{"ok":false}',
    "[]",
  ]) {
    const { host } = hostReturning(stdout);
    assert.deepEqual(
      await new PowerShellActionDriver(host).click(target, live()),
      { ok: false },
      String(stdout),
    );
  }
});

test("an already aborted click never starts the host", async () => {
  const { host, calls } = hostReturning('{"ok":true,"method":"invoke"}');
  const stop = new AbortController();
  stop.abort();
  assert.deepEqual(await new PowerShellActionDriver(host).click(target, stop.signal), {
    ok: false,
  });
  assert.equal(calls.length, 0);
});

test("the host gets the abort signal so Stop can kill it", async () => {
  const { host, calls } = hostReturning('{"ok":true,"method":"invoke"}');
  const signal = live();
  await new PowerShellActionDriver(host).click(target, signal);
  assert.equal(calls[0].signal, signal);
});

test("the move speed matches the drawn cursor's balanced speed", () => {
  assert.deepEqual(CLICK_MOVE, { minMs: 200, maxMs: 550, pxPerMs: 2 });
});

test("the default host refuses to run off Windows", async () => {
  if (process.platform === "win32") return;
  assert.deepEqual(await new PowerShellActionDriver().click(target, live()), { ok: false });
});

test("both PowerShell hosts are unpacked from the app archive and copied to dist", () => {
  const packaged = path.join("resources", "app.asar", "dist", "main");
  assert.equal(
    clickScriptPath(packaged),
    path.join("resources", "app.asar.unpacked", "dist", "main", "uia-click.ps1"),
  );
  const forge = createRequire(import.meta.url)("../forge.config.js");
  assert.equal(forge.packagerConfig.asar.unpack, "**/dist/main/*.ps1");
  assert.ok(existsSync(new URL("../dist/main/uia-click.ps1", import.meta.url)));
});

// The host itself runs only on Windows; these pin the safety checks it must keep.
const hostSource = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "main", "uia-click.ps1"),
  "utf8",
);

test("the host reads its request as UTF-8, not the console code page", () => {
  assert.match(hostSource, /OpenStandardInput\(\)/);
  assert.match(hostSource, /UTF8Encoding/);
  assert.equal(/\[Console\]::In\.ReadToEnd/.test(hostSource), false);
});

test("the host compares names the way the reader normalises them", () => {
  assert.match(hostSource, /function Get-Label/);
  assert.match(hostSource, /-replace '\[\\x00-\\x1f\\x7f\]', ' '\)\.Trim\(\)/);
});

test("the host checks the control again after the move, before pressing", () => {
  const afterMove = hostSource.slice(hostSource.indexOf("Re-check right before pressing"));
  assert.match(afterMove, /IsPassword/);
  assert.match(afterMove, /IsOffscreen/);
  assert.match(afterMove, /Get-Label \$now\.Name/);
});

test("the mouse fallback presses only if the target is the control under the pointer", () => {
  const fallback = hostSource.slice(hostSource.indexOf("InvokePattern]::Pattern"));
  assert.match(fallback, /AutomationElement\]::FromPoint/);
  assert.ok(fallback.indexOf("FromPoint") < fallback.indexOf("[BitBotInput]::Click()"));
});
