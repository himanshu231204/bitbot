// The native click driver: a fixed PowerShell host that reads its request on stdin.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  PowerShellActionDriver,
  CLICK_MOVES,
  clickHostArgs,
  clickScriptPath,
} from "../dist/main/actions/action-driver.js";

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
    move: CLICK_MOVES.balanced,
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
  assert.deepEqual(CLICK_MOVES.balanced, { minMs: 200, maxMs: 550, pxPerMs: 2 });
});

test("the default host refuses to run off Windows", async () => {
  if (process.platform === "win32") return;
  assert.deepEqual(await new PowerShellActionDriver().click(target, live()), { ok: false });
});

test("both PowerShell hosts are unpacked from the app archive and copied to dist", () => {
  const packaged = path.join("resources", "app.asar", "dist", "main", "actions");
  assert.equal(
    clickScriptPath(packaged),
    path.join("resources", "app.asar.unpacked", "dist", "main", "actions", "uia-click.ps1"),
  );
  const forge = createRequire(import.meta.url)("../forge.config.js");
  assert.equal(forge.packagerConfig.asar.unpack, "**/dist/main/actions/*.ps1");
  assert.ok(existsSync(new URL("../dist/main/actions/uia-click.ps1", import.meta.url)));
});

// The host itself runs only on Windows; these pin the safety checks it must keep.
const hostSource = readFileSync(new URL("../main/actions/uia-click.ps1", import.meta.url), "utf8");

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

test("bounded native input travels over stdin and rejects unknown host responses", async () => {
  const focused = { windowId: "22", processId: 123, runtimeId: "42.7.1" };
  const value = { kind: "type_text", text: "hello" };
  const { host, calls } = hostReturning('{"ok":true}');
  const driver = new PowerShellActionDriver(undefined, host);
  assert.deepEqual(await driver.input(focused, value, live()), { ok: true });
  assert.deepEqual(JSON.parse(calls[0].input), { ...focused, input: value });
  assert.deepEqual(await driver.input(focused, { kind: "press_key", key: "Enter" }, live()), {
    ok: false,
  });
  assert.equal(calls.length, 1);
  assert.ok(existsSync(new URL("../dist/main/actions/uia-input.ps1", import.meta.url)));
  assert.deepEqual(
    await new PowerShellActionDriver(undefined, async () => '{"ok":1}').input(
      focused,
      value,
      live(),
    ),
    { ok: false },
  );
});

test("semantic state request uses resolved identity and a fixed host result", async () => {
  const { host, calls } = hostReturning('{"ok":true,"method":"semantic"}');
  const driver = new PowerShellActionDriver(host);
  const checkbox = {
    ...target,
    element: { ...target.element, type: "CheckBox", state: "unchecked" },
  };
  assert.deepEqual(await driver.control(checkbox, "checked", live()), { ok: true });
  assert.deepEqual(JSON.parse(calls[0].input).semantic, {
    before: "unchecked",
    desired: "checked",
  });
  assert.deepEqual(await driver.control(checkbox, "expanded", live()), {
    ok: false,
    blocked: true,
  });
  assert.equal(calls.length, 1);
});

test("semantic host has fixed pattern dispatch before pointer movement", () => {
  const policy = readFileSync(
    new URL("../main/actions/uia-control-state.ps1", import.meta.url),
    "utf8",
  );
  assert.match(policy, /TogglePattern\]::Pattern/);
  assert.match(policy, /SelectionItemPattern\]::Pattern/);
  assert.match(policy, /ExpandCollapsePattern\]::Pattern/);
  assert.ok(hostSource.indexOf("$state.pattern.Toggle()") < hostSource.indexOf("A gentle curve"));
  assert.ok(existsSync(new URL("../dist/main/actions/uia-control-state.ps1", import.meta.url)));
  assert.match(hostSource, /semantic/);
});

test("selection never replaces unrelated items in a multi-select container", () => {
  const policy = readFileSync(
    new URL("../main/actions/uia-control-state.ps1", import.meta.url),
    "utf8",
  );
  assert.match(policy, /SelectionPattern\]::Pattern/);
  assert.match(policy, /CanSelectMultiple/);
  assert.match(hostSource, /AddToSelection\(\)/);
});

test("click host handles closed stdin during cancellation", () => {
  const driver = readFileSync(new URL("../main/actions/action-driver.ts", import.meta.url), "utf8");
  assert.match(
    driver.slice(driver.indexOf("export const windowsClickHost"), driver.indexOf("function parse")),
    /stdin\?\.on\("error"/,
  );
});
