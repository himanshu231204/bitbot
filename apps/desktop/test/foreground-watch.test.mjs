// The client for the fixed foreground host: anything unknown reads as null (#44).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import { test } from "node:test";

import watch from "../dist/main/capture/foreground-watch.js";
import host from "../dist/main/actions/powershell-host.js";

const { ForegroundWatch } = watch;
const env = { SystemRoot: "C:\\Windows", GEMINI_API_KEY: "synthetic" };
const good = {
  windowId: "42",
  processId: 7,
  processName: "notepad.exe",
  title: "Untitled",
  password: false,
  own: false,
};

function setup(options = {}) {
  const children = [];
  const spawn = (command, args, opts) => {
    const child = new EventEmitter();
    child.command = command;
    child.args = args;
    child.opts = opts;
    child.killed = 0;
    child.requests = [];
    child.stdin = Object.assign(new EventEmitter(), {
      write: (line) => child.requests.push(line),
      end() {},
    });
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.kill = () => child.killed++;
    child.reply = (value) => child.stdout.emit("data", `${JSON.stringify(value)}\n`);
    children.push(child);
    return child;
  };
  const foreground = new ForegroundWatch({
    spawn,
    env,
    script: "C:\\app\\foreground-guard.ps1",
    ownProcessId: 99,
    ...options,
  });
  return { foreground, children };
}

test("starts one fixed host, without keys, and answers each request by its number", async () => {
  const { foreground, children } = setup();
  const first = foreground.observe();
  const second = foreground.observe();
  assert.equal(children.length, 1);
  const [child] = children;
  assert.deepEqual(child.args, host.powershellArgs("C:\\app\\foreground-guard.ps1"));
  assert.deepEqual(child.opts.env, host.powershellEnv(env));
  assert.equal("GEMINI_API_KEY" in child.opts.env, false);
  assert.deepEqual(child.requests, ["check 1 99 0\n", "check 2 99 0\n"]);
  const text = JSON.stringify({ seq: 1, ok: true, ...good });
  child.stdout.emit("data", text.slice(0, 10));
  child.stdout.emit("data", `${text.slice(10)}\r\n`);
  child.reply({ seq: 2, ok: true, ...good, password: true });
  assert.deepEqual(await first, good);
  assert.equal((await second).password, true);
  foreground.close();
  assert.equal(child.killed, 1);
});

test("a failed or malformed answer is null", async () => {
  const { foreground, children } = setup();
  for (const bad of [
    { ok: false },
    { ok: true },
    { ok: true, ...good, windowId: "0" },
    { ok: true, ...good, password: "false" },
    { ok: true, ...good, own: undefined },
    { ok: true, ...good, title: 5 },
    { ok: true, ...good, processName: "" },
    { ok: true, ...good, processId: 0 },
  ]) {
    const answer = foreground.observe();
    const seq = children[0].requests.length;
    children[0].reply({ seq, ...bad });
    assert.equal(await answer, null, JSON.stringify(bad));
  }
  foreground.close();
});

test("asks about one shared window by its handle and checks that part too", async () => {
  const { foreground, children } = setup();
  const shared = { processId: 8, processName: "code.exe", title: "Editor", minimized: false };
  const answer = foreground.observe("77");
  assert.deepEqual(children[0].requests, ["check 1 99 77\n"]);
  children[0].reply({ seq: 1, ok: true, ...good, shared });
  assert.deepEqual((await answer).shared, shared);
  const gone = foreground.observe("77");
  children[0].reply({ seq: 2, ok: true, ...good, shared: null });
  assert.equal((await gone).shared, null);
  let seq = 2;
  for (const bad of [undefined, { ...shared, minimized: "no" }, { ...shared, processId: 0 }]) {
    const odd = foreground.observe("77");
    children[0].reply({ seq: ++seq, ok: true, ...good, shared: bad });
    assert.equal(await odd, null);
  }
  // A handle that is not a number never reaches the host.
  assert.equal(await foreground.observe("77\ncheck 9 9 9"), null);
  assert.equal(children[0].requests.length, 5);
  foreground.close();
});

test("a host that prints something else is stopped, and the next request starts a new one", async () => {
  const { foreground, children } = setup();
  const answer = foreground.observe();
  children[0].stdout.emit("data", "not json\n");
  assert.equal(await answer, null);
  assert.equal(children[0].killed, 1);
  const again = foreground.observe();
  assert.equal(children.length, 2);
  // Late output from the stopped host is ignored.
  children[0].reply({ seq: 2, ok: true, ...good });
  children[1].reply({ seq: 2, ok: true, ...good });
  assert.deepEqual(await again, good);
  foreground.close();
});

test("a slow answer times out as null; the first one gets longer because the host is starting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { foreground, children } = setup({ timeoutMs: 100, startTimeoutMs: 1000 });
  let settled = 0;
  const first = foreground.observe();
  void first.then(() => settled++);
  t.mock.timers.tick(999);
  await flush();
  assert.equal(settled, 0);
  children[0].reply({ seq: 1, ok: true, ...good });
  assert.deepEqual(await first, good);
  const second = foreground.observe();
  t.mock.timers.tick(100);
  assert.equal(await second, null);
  assert.equal(children[0].killed, 1);
});

test("a host that exits, cannot start or is closed answers null", async () => {
  const { foreground, children } = setup();
  const exited = foreground.observe();
  children[0].emit("exit");
  assert.equal(await exited, null);
  const closed = foreground.observe();
  foreground.close();
  assert.equal(await closed, null);
  const throwing = setup({
    spawn: () => {
      throw new Error("no");
    },
  });
  assert.equal(await throwing.foreground.observe(), null);
  const noRoot = setup({ env: {} });
  assert.equal(await noRoot.foreground.observe(), null);
  assert.equal(noRoot.children.length, 0);
});

test("the host is in the build, takes no script arguments and never reads a value", () => {
  assert.ok(
    existsSync(new URL("../dist/main/actions/foreground-guard.ps1", import.meta.url)),
    "foreground-guard.ps1 is missing from the build",
  );
  const source = readFileSync(
    new URL("../main/actions/foreground-guard.ps1", import.meta.url),
    "utf8",
  );
  assert.match(source, /IsPassword/);
  assert.doesNotMatch(source, /ValuePattern|TextPattern|param\s*\(|\$args|Invoke-Expression/);
});
