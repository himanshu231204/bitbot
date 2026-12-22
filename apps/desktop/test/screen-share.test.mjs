// Consent, the privacy guard and frame capture working together (#43, #44).
// Every frame that would leave main is counted. Synthetic windows only.
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { test } from "node:test";

import share from "../dist/main/capture/screen-share.js";
import mic from "../dist/main/capture/mic.js";

const { ScreenShare, guardScreenHooks } = share;
const plain = {
  windowId: "1",
  processId: 10,
  processName: "notepad.exe",
  title: "Notes",
  password: false,
  own: false,
};
const other = { ...plain, windowId: "2", processId: 11, title: "Mail" };
const password = { ...plain, password: true };
const displays = [
  { display_id: "1", bounds: { x: 0, y: 0, width: 100, height: 100 }, scale_factor: 1 },
];

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const world = { front: plain, list: [], captures: 0, observed: 0, onCapture: null };
  const frames = [];
  const recorded = [];
  const statuses = [];
  const events = [];
  const screen = new ScreenShare({
    capture: async () => {
      world.captures++;
      await world.onCapture?.();
      return { displays, jpeg: Buffer.from([0xff, 0xd8, world.captures]) };
    },
    observe: async () => {
      world.observed++;
      return typeof world.front === "function" ? world.front() : world.front;
    },
    blockList: () => world.list,
    record: (m) => recorded.push(m.frame_id),
    send: (m) => (frames.push(m), true),
    discardPending: () => events.push("discard"),
    guarded: () => events.push("guarded"),
    status: (s) => statuses.push(s),
    released: () => events.push("released"),
    failed: () => events.push("failed"),
    now: Date.now,
    ...options,
  });
  t.after(() => screen.revoke());
  const settle = async () => {
    for (let i = 0; i < 5; i++) await flush();
  };
  const tick = async (ms = 1000) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  return { screen, world, frames, recorded, statuses, events, tick, settle };
}

test("no frame leaves before a clean check, and the state says why", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  assert.deepEqual(s.statuses, [{ state: "paused", reason: "checking" }]);
  await s.settle();
  assert.equal(s.frames.length, 1);
  assert.deepEqual(s.statuses.at(-1), { state: "active" });
});

for (const [name, front, reason] of [
  ["a password field", password, "password"],
  ["a banking window", { ...other, title: "OnlineSBI" }, "sensitive_window"],
  ["a window on the user's list", { ...other, title: "My diary" }, "blocked_window"],
  ["a failed check", null, "check_failed"],
]) {
  test(`${name} in front stops every frame and capture until a fresh clean check`, async (t) => {
    const s = setup(t);
    s.world.list = ["diary"];
    s.screen.grant();
    s.screen.start();
    await s.settle();
    const before = { frames: s.frames.length, captures: s.world.captures };
    s.world.front = front;
    for (let i = 0; i < 5; i++) await s.tick();
    assert.equal(s.frames.length, before.frames, "zero frames while paused");
    assert.equal(s.world.captures, before.captures, "not even captured");
    assert.deepEqual(s.statuses.at(-1), { state: "paused", reason });
    assert.deepEqual(s.events, ["discard", "guarded"]);
    assert.equal(s.screen.clear, false);
    s.world.front = plain;
    await s.tick();
    assert.equal(s.frames.length, before.frames + 1);
    assert.deepEqual(s.statuses.at(-1), { state: "active" });
  });
}

test("a sensitive window that appears during capture discards that frame", async (t) => {
  const s = setup(t);
  s.world.onCapture = () => (s.world.front = password);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(s.world.captures, 1);
  assert.equal(s.frames.length, 0);
  assert.equal(s.recorded.length, 0);
});

test("any window switch during capture discards the frame, even to a harmless window", async (t) => {
  const s = setup(t);
  s.world.onCapture = () => (s.world.front = other);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 0);
  s.world.onCapture = null;
  await s.tick();
  assert.equal(s.frames.length, 1);
});

test("the same picture is sent again after a pause, because the worker dropped the old one", async (t) => {
  const jpeg = Buffer.from([0xff, 0xd8]);
  const s = setup(t, { capture: async () => ({ displays, jpeg }) });
  s.screen.grant();
  s.screen.start();
  await s.settle();
  await s.tick();
  assert.equal(s.frames.length, 1);
  s.world.front = password;
  await s.tick();
  s.world.front = plain;
  await s.tick();
  await s.tick();
  assert.equal(s.frames.length, 2);
});

test("a tool check that finds a password field stops the frame already being taken", async (t) => {
  const s = setup(t);
  let finish;
  s.world.onCapture = () => new Promise((resolve) => (finish = resolve));
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.world.front = password;
  assert.match(await s.screen.refusal(), /paused for privacy/);
  finish();
  await s.settle();
  assert.equal(s.frames.length, 0);
});

test("screen off keeps the mic: pausing stops frames at once and only frames", async (t) => {
  const s = setup(t);
  const audio = [];
  const session = new mic.MicSession(() => {});
  session.begin(true);
  session.connect((pcm) => (audio.push(pcm), true));
  let finish;
  s.world.onCapture = () => new Promise((resolve) => (finish = resolve));
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.screen.stop("paused");
  finish();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 0);
  assert.deepEqual(s.statuses.at(-1), { state: "paused" });
  assert.equal(session.accept(new ArrayBuffer(3200)), true);
  assert.equal(audio.length, 1);
  s.world.onCapture = null;
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 1);
});

test("pausing during a check does not turn sharing back on when it answers", async (t) => {
  const s = setup(t);
  let answer;
  s.world.front = () => new Promise((resolve) => (answer = resolve));
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.screen.stop("paused");
  answer(plain);
  await s.settle();
  assert.deepEqual(s.statuses.at(-1), { state: "paused" });
  assert.equal(s.world.captures, 0);
});

test("ending a session withdraws consent: a restart needs a new grant", async (t) => {
  const s = setup(t);
  s.screen.start();
  await s.tick();
  assert.equal(s.world.observed, 0, "no consent, no check and no capture");
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 1);
  s.screen.revoke();
  assert.deepEqual(s.statuses.at(-1), { state: "off" });
  assert.equal(s.events.at(-1), "released");
  s.screen.start();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 1);
  assert.match(await s.screen.refusal(), /not being shared/);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 2);
});

test("a dropped channel turns sharing off, and reopening it in the same session checks again", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.screen.stop("off");
  s.world.front = password;
  await s.tick();
  assert.equal(s.frames.length, 1);
  s.screen.start();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 1);
  assert.deepEqual(s.statuses.at(-1), { state: "paused", reason: "password" });
});

test("a capture failure is reported once and sends nothing", async (t) => {
  const s = setup(t);
  s.world.onCapture = () => {
    throw new Error("capture");
  };
  s.screen.grant();
  s.screen.start();
  await s.settle();
  await s.tick();
  assert.equal(s.frames.length, 0);
  assert.equal(s.events.filter((e) => e === "failed").length, 1);
});

test("the refusal never names the window or the reason: it goes to the model", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(await s.screen.refusal(), null);
  assert.equal(s.screen.refusalNow(), null);
  s.world.front = { ...other, title: "HDFC Bank" };
  const detail = await s.screen.refusal();
  assert.equal(s.screen.refusalNow(), detail);
  assert.doesNotMatch(detail, /HDFC|bank|password/i);
});

function hooks() {
  const calls = [];
  const answer = (name, value) => async () => (calls.push(name), value);
  return {
    calls,
    read: answer("read", { ok: true, detail: 'e1 Button "Save"', snapshot_id: "s" }),
    click: answer("click", { ok: true, outcome: "verified", detail: "done" }),
    input: answer("input", { ok: true, outcome: "verified", detail: "done" }),
    point: answer("point", { ok: true, detail: "done" }),
    cancel: (options) => calls.push(["cancel", options]),
  };
}
const signal = () => new AbortController().signal;

test("reading, clicking, typing and pointing refuse while guarded", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  const inner = hooks();
  const guarded = guardScreenHooks(inner, s.screen);
  for (const name of ["read", "click", "input", "point"])
    assert.equal((await guarded[name]("t", {}, signal())).ok, true, name);
  assert.deepEqual(inner.calls, ["read", "click", "input", "point"]);
  inner.calls.length = 0;
  // The last frame was clean; the tool call itself must find the password field.
  s.world.front = password;
  assert.equal((await guarded.read("t", signal())).ok, false);
  for (const name of ["click", "input"]) {
    const result = await guarded[name]("t", {}, signal());
    assert.equal(result.ok, false);
    assert.equal(result.outcome, "blocked");
  }
  assert.equal((await guarded.point("t", {}, signal())).ok, false);
  assert.deepEqual(inner.calls, []);
  guarded.cancel({ keepPointer: true });
  assert.deepEqual(inner.calls, [["cancel", { keepPointer: true }]]);
});

test("Stop during the check dispatches nothing", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  const inner = hooks();
  const guarded = guardScreenHooks(inner, s.screen);
  for (const name of ["click", "input", "point"]) {
    const stop = new AbortController();
    const result = guarded[name]("t", {}, stop.signal);
    stop.abort();
    assert.equal((await result).ok, false, name);
  }
  const stop = new AbortController();
  const read = guarded.read("t", stop.signal);
  stop.abort();
  assert.equal((await read).ok, false);
  assert.deepEqual(inner.calls, []);
});

test("a read finished after a password field took focus is not passed on", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  const inner = hooks();
  inner.read = async () => {
    s.world.front = password;
    return { ok: true, detail: 'e1 Button "Show PIN"', snapshot_id: "s" };
  };
  const result = await guardScreenHooks(inner, s.screen).read("t", signal());
  assert.equal(result.ok, false);
  assert.equal(result.snapshot_id, undefined);
  assert.doesNotMatch(result.detail, /PIN/);
});

test("a hook that main does not offer stays absent", (t) => {
  const s = setup(t);
  const { read, click, cancel } = hooks();
  const guarded = guardScreenHooks({ read, click, cancel }, s.screen);
  assert.equal(guarded.input, undefined);
  assert.equal(guarded.point, undefined);
});
