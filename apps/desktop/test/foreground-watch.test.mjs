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
  const clock = { ms: 0 };
  const { foreground, children } = setup({ now: () => clock.ms });
  const answer = foreground.observe();
  children[0].stdout.emit("data", "not json\n");
  assert.equal(await answer, null);
  assert.equal(children[0].killed, 1);
  clock.ms = 1000;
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

test("a host that keeps failing is restarted less and less often, and answers null meanwhile", async () => {
  const clock = { ms: 0 };
  const { foreground, children } = setup({ now: () => clock.ms });
  for (const wait of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    const before = children.length;
    const answer = foreground.observe();
    assert.equal(children.length, before + 1);
    children.at(-1).emit("exit");
    assert.equal(await answer, null);
    clock.ms += wait - 1;
    assert.equal(await foreground.observe(), null);
    assert.equal(children.length, before + 1, `no new host for ${wait} ms`);
    clock.ms += 1;
  }
  const working = foreground.observe();
  const seq = Number(children.at(-1).requests[0].split(" ")[1]);
  children.at(-1).reply({ seq, ok: true, ...good });
  assert.deepEqual(await working, good);
  children.at(-1).emit("exit");
  clock.ms += 1000;
  void foreground.observe();
  assert.equal(children.length, 10, "an answer resets the wait");
  foreground.close();
});

test("a slow computer gets longer to start the host each time, not the same limit for ever", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clock = { ms: 0 };
  const { foreground, children } = setup({ now: () => clock.ms });
  let settled = 0;
  for (const limit of [60_000, 120_000, 240_000, 240_000]) {
    const count = settled;
    void foreground.observe().then(() => settled++);
    t.mock.timers.tick(limit - 1);
    await flush();
    assert.equal(settled, count, `${limit} ms`);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(settled, count + 1);
    clock.ms += 60_000;
  }
  assert.equal(children.length, 4);
  foreground.close();
});

test("windows on top of the one behind the bar are reported, and checked field by field", async () => {
  const { foreground, children } = setup();
  const top = { windowId: "9", processId: 5, processName: "keepass.exe", title: "x.kdbx" };
  const ask = async (extra) => {
    const answer = foreground.observe();
    children[0].reply({ seq: children[0].requests.length, ok: true, ...good, own: true, ...extra });
    return answer;
  };
  assert.deepEqual((await ask({ above: [top] })).above, [top]);
  assert.deepEqual((await ask({ above: [] })).above, []);
  for (const above of [
    undefined,
    null,
    top,
    [null],
    [{ ...top, windowId: "0" }],
    [{ ...top, title: 1 }],
  ])
    assert.equal(await ask({ above }), null);
  foreground.close();
});

test("a host that exits, cannot start or is closed answers null", async () => {
  const clock = { ms: 0 };
  const { foreground, children } = setup({ now: () => clock.ms });
  const exited = foreground.observe();
  children[0].emit("exit");
  assert.equal(await exited, null);
  clock.ms = 1000;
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
