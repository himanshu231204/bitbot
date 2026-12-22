// The user takes the mouse or keyboard: BitBot stops acting until Resume (#38).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  ANSWER_SETTLE_MS,
  Takeover,
  WATCH_READY_MS,
  watchedHooks,
  windowsTakeoverWatch,
} from "../dist/main/actions/takeover.js";
import { DispatchGate } from "../dist/main/actions/dispatch-gate.js";
import { ScreenActions } from "../dist/main/actions/screen-actions.js";
import { UiaReader } from "../dist/main/actions/ui-automation.js";

function setup(options = {}) {
  const calls = [];
  const clock = { now: 0 };
  const host = { watching: 0, input: null, ready: null };
  const step = (name) => () => {
    calls.push(name);
    if (options.broken === name) throw new Error("synthetic");
  };
  const takeover = new Takeover({
    pause: step("pause"),
    cancel: step("cancel"),
    stopFrames: step("stop frames"),
    startFrames: step("start frames"),
    unpause: step("unpause"),
    notify: (source) => step(source ? `takeover ${source}` : "resume")(),
    changed: (active) => calls.push(active ? "bar paused" : "bar resumed"),
    watch:
      options.watch === null
        ? undefined
        : (onInput, onReady) => {
            host.watching++;
            host.input = onInput;
            host.ready = onReady;
            if (options.ready !== false) onReady(true);
            return () => host.watching--;
          },
    now: () => clock.now,
    readyMs: options.readyMs,
  });
  return { takeover, calls, host, clock };
}
/** An action that stays in flight until the test ends it. */
function pending() {
  let finish;
  const done = new Promise((resolve) => (finish = resolve));
  return { run: () => done, finish };
}
const TAKEN = ["pause", "cancel", "stop frames", "takeover mouse", "bar paused"];
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("physical input during an action pauses first, then cancels, stops frames and tells the worker", async () => {
  const { takeover, calls, host } = setup();
  takeover.setWorking(true);
  const action = pending();
  const result = takeover.during(action.run, "refused");
  await settled();
  host.input("mouse");
  assert.deepEqual(calls, TAKEN);
  assert.equal(takeover.active, true);
  host.input("keyboard");
  assert.equal(calls.length, TAKEN.length, "one takeover");
  action.finish("late");
  assert.equal(await result, "late");
  assert.equal(takeover.active, true, "the end of the action does not resume");
});

test("every step runs even if an earlier one fails, so nothing is left running", async () => {
  for (const broken of TAKEN.slice(0, 4)) {
    const { takeover, calls, host } = setup({ broken });
    takeover.setWorking(true);
    void takeover.during(pending().run, "refused");
    await settled();
    host.input("mouse");
    assert.deepEqual(calls, TAKEN);
    assert.equal(takeover.active, true);
  }
});

test("input with nothing pending is the user working next to BitBot, not a takeover", async () => {
  const { takeover, calls, host } = setup();
  takeover.setWorking(true);
  host.input("mouse");
  await takeover.during(async () => "done", "refused");
  host.input("keyboard");
  assert.deepEqual(calls, []);
});

test("answering a review is not a takeover, and neither is the mouse coming back from it", async () => {
  const { takeover, calls, host, clock } = setup();
  takeover.setWorking(true);
  const answer = pending();
  const rest = pending();
  void takeover.during(async () => {
    await takeover.answering(answer.run);
    return rest.run();
  }, "refused");
  await settled();
  host.input("mouse");
  host.input("keyboard");
  answer.finish("approved");
  await settled();
  clock.now += ANSWER_SETTLE_MS - 1;
  host.input("mouse");
  assert.deepEqual(calls, []);
  clock.now += 1;
  host.input("mouse");
  assert.deepEqual(calls, TAKEN);
});

test("a click or key right after the answer is a takeover at once", async () => {
  for (const source of ["click", "keyboard"]) {
    const { takeover, calls, host } = setup();
    takeover.setWorking(true);
    void takeover.during(async () => {
      await takeover.answering(async () => "approved");
      return pending().run();
    }, "refused");
    await settled();
    host.input(source);
    assert.equal(calls[3], source === "click" ? "takeover mouse" : "takeover keyboard");
  }
});

test("a second action keeps the watch meaningful after the first ends", async () => {
  const { takeover, calls, host } = setup();
  takeover.setWorking(true);
  const second = pending();
  void takeover.during(second.run, "refused");
  await takeover.during(async () => "first", "refused");
  host.input("mouse");
  assert.deepEqual(calls, TAKEN);
});

test("only resume gives control back: old reads are dropped again before anything may run", async () => {
  const { takeover, calls, host } = setup();
  assert.equal(takeover.resume(), false, "nothing to resume");
  takeover.setWorking(true);
  void takeover.during(pending().run, "refused");
  await settled();
  host.input("mouse");
  calls.length = 0;
  takeover.setWorking(false);
  takeover.setWorking(true);
  assert.equal(takeover.active, true, "a new request does not resume");
  assert.equal(takeover.resume(), true);
  assert.deepEqual(calls, ["cancel", "unpause", "start frames", "resume", "bar resumed"]);
  assert.equal(takeover.active, false);
  assert.equal(takeover.resume(), false);
});

test("the end of the session forgets the takeover without starting frames or telling a worker", async () => {
  const { takeover, calls, host } = setup();
  takeover.setWorking(true);
  void takeover.during(pending().run, "refused");
  await settled();
  host.input("mouse");
  calls.length = 0;
  takeover.reset();
  assert.deepEqual(calls, ["bar resumed"]);
  assert.equal(takeover.active, false);
  assert.equal(host.watching, 0);
});

test("the watch runs only while a task works", () => {
  const { takeover, host } = setup();
  assert.equal(host.watching, 0);
  takeover.setWorking(true);
  takeover.setWorking(true);
  assert.equal(host.watching, 1);
  takeover.setWorking(false);
  assert.equal(host.watching, 0);
});

test("no action runs until the watch does, and none if it cannot", async () => {
  const late = setup({ ready: false });
  late.takeover.setWorking(true);
  let ran = 0;
  const result = late.takeover.during(async () => ++ran, "refused");
  await settled();
  assert.equal(ran, 0);
  late.host.ready(true);
  assert.equal(await result, 1);

  const never = setup({ ready: false, readyMs: 5 });
  never.takeover.setWorking(true);
  assert.equal(await never.takeover.during(async () => ++ran, "refused"), "refused");
  const dead = setup({ ready: false });
  dead.takeover.setWorking(true);
  const refused = dead.takeover.during(async () => ++ran, "refused");
  dead.host.ready(false);
  assert.equal(await refused, "refused");
  assert.equal(ran, 1);
  assert.ok(WATCH_READY_MS <= 5_000, "well inside the worker's wait for a result");
});

test("a watch that dies while an action runs pauses it, since nobody would notice the user", async () => {
  const { takeover, calls, host } = setup();
  takeover.setWorking(true);
  void takeover.during(pending().run, "refused");
  await settled();
  host.ready(false);
  assert.deepEqual(calls.slice(0, 3), ["pause", "cancel", "stop frames"]);
});

test("where no watch exists at all, actions run without one", async () => {
  const { takeover } = setup({ watch: null });
  takeover.setWorking(true);
  assert.equal(await takeover.during(async () => "ran", "refused"), "ran");
});

for (const moment of ["the last read", "the driver's eased move"])
  test(`moving the mouse during ${moment}: the next click never lands, and no frame follows`, async () => {
    const gate = new DispatchGate({ isActive: () => true });
    const frames = { on: true, sent: 0 };
    let landed = 0;
    let armed = false;
    let actions;
    let input;
    const takeover = new Takeover({
      pause: () => gate.pause(),
      cancel: () => actions.cancel(),
      stopFrames: () => (frames.on = false),
      startFrames: () => (frames.on = true),
      unpause: () => gate.resume(),
      notify: () => {},
      changed: () => {},
      watch: (onInput, onReady) => ((input = onInput), onReady(true), () => {}),
    });
    const touch = () => {
      input("mouse");
      if (frames.on) frames.sent++;
    };
    const button = {
      ...{ runtimeId: "7.1", name: "Turn on", type: "Button", sensitive: false },
      bounds: { x: 10, y: 10, width: 50, height: 20 },
    };
    actions = new ScreenActions({
      gate,
      enabled: () => true,
      canClick: () => true,
      reader: new UiaReader(async () => {
        if (armed && moment === "the last read") touch();
        return {
          ...{ windowId: "22", processId: 7, dpi: 96, controls: [button] },
          bounds: { x: 0, y: 0, width: 800, height: 600 },
        };
      }),
      driver: {
        click: async (_target, signal) => {
          touch(); // the pointer is on its way; the host stops when the signal aborts
          if (signal.aborted) return { ok: false };
          landed++;
          return { ok: true, method: "mouse" };
        },
      },
    });
    takeover.setWorking(true);
    const stop = new AbortController().signal;
    const click = async () => {
      const read = await actions.read("t-1", stop);
      armed = true;
      return takeover.during(
        () =>
          actions.click(
            "t-1",
            {
              ...{ call_id: "c", based_on_frame_id: null, snapshot_id: read.snapshot_id },
              ...{ target: { ref: "e1" }, expect: { name: "Turn off" } },
            },
            stop,
          ),
        null,
      );
    };
    const result = await click();
    assert.equal(result.ok, false);
    assert.equal(landed, 0);
    assert.equal(frames.sent, 0);
    armed = false;
    assert.equal((await click()).outcome, "paused", "nor does the one after it");
    assert.equal(landed, 0);
  });

// --- The Windows host ------------------------------------------------------

function fakeSpawn() {
  const started = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
    child.written = "";
    child.stdin = Object.assign(new EventEmitter(), {
      write: (text) => (child.written += text),
      end: () => (child.ended = true),
    });
    child.kill = () => (child.killed = true);
    started.push({ command, args, options, child });
    return child;
  };
  return { spawn, started };
}
const env = { SystemRoot: "C:\\Windows", GEMINI_API_KEY: "secret" };

test("the Windows watch runs a fixed host without secrets and believes only its fixed lines", () => {
  const { spawn, started } = fakeSpawn();
  const watch = windowsTakeoverWatch({
    env,
    spawn,
    script: "C:\\b\\takeover-watch.ps1",
    pid: 4321,
  });
  const seen = [];
  const ready = [];
  const end = watch(
    (source) => seen.push(source),
    (ok) => ready.push(ok),
  );
  const [{ command, args, options, child }] = started;
  assert.match(command, /powershell\.exe$/);
  assert.equal(args.at(-1), "C:\\b\\takeover-watch.ps1");
  assert.equal("GEMINI_API_KEY" in options.env, false);
  assert.equal(child.written, "4321\n", "only BitBot's own process number, to leave its bar out");
  child.stdout.emit("data", "read");
  assert.deepEqual(ready, []);
  child.stdout.emit("data", "y\r\nmouse\nclick\nkeyboard\nkeyboard A\nKEYBOARD\nmou");
  assert.deepEqual(ready, [true]);
  assert.deepEqual(seen, ["mouse", "click", "keyboard"]);
  end();
  assert.equal(child.ended, true);
  assert.equal(child.killed, true);
  child.stdout.emit("data", "se\n");
  child.emit("exit");
  assert.equal(seen.length, 3);
  assert.deepEqual(ready, [true]);
});

test("a host that exits, fails to start or loses its pipe says so once", () => {
  for (const event of ["exit", "error"]) {
    const { spawn, started } = fakeSpawn();
    const ready = [];
    windowsTakeoverWatch({ env, spawn, script: "x.ps1", pid: 1 })(
      () => assert.fail("no input"),
      (ok) => ready.push(ok),
    );
    started[0].child.stdin.emit("error", new Error("EPIPE"));
    started[0].child.emit(event);
    started[0].child.stdout.emit("data", "ready\nmouse\n");
    assert.deepEqual(ready, [false]);
  }
  assert.equal(windowsTakeoverWatch({ env: {} }), undefined);
});

test("the host ignores injected input and BitBot's own windows, and never prints a key", () => {
  const ps = readFileSync(new URL("../main/actions/takeover-watch.ps1", import.meta.url), "utf8");
  assert.match(ps, /LLMHF_INJECTED/);
  assert.match(ps, /LLKHF_INJECTED/);
  assert.match(ps, /CallNextHookEx/);
  const printed = [...ps.matchAll(/(?:Report|WriteLine)\(([^)]*)\)/g)].map((m) => m[1]);
  assert.equal(printed.length, 6);
  for (const what of printed)
    assert.match(
      what,
      /^("ready"|"(mouse|click|keyboard)", [km]\.time|string word, uint time|word)$/,
      what,
    );
});

test("clicks and input are watched; reading, pointing and cancelling are not", async () => {
  const { takeover } = setup();
  let watched = 0;
  const during = (run, refused) => (watched++, takeover.active ? refused : run());
  const hooks = watchedHooks(
    {
      read: async () => "read",
      click: async () => "click",
      input: async () => "input",
      point: async () => "point",
      cancel: () => "cancel",
    },
    { during },
  );
  assert.equal(await hooks.click("t", {}, null), "click");
  assert.equal(await hooks.input("t", {}, null), "input");
  assert.equal(watched, 2);
  assert.equal(await hooks.read("t", null), "read");
  assert.equal(await hooks.point("t", {}, null), "point");
  assert.equal(hooks.cancel(), "cancel");
  assert.equal(watched, 2);
  const blind = watchedHooks(hooks, { during: async (_run, refused) => refused });
  assert.equal((await blind.click("t", {}, null)).outcome, "blocked");
});
