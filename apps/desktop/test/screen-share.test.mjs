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
    capture: async (window) => {
      world.captures++;
      world.captured = window;
      await world.onCapture?.();
      return { displays, jpeg: Buffer.from([0xff, 0xd8, world.captures]) };
    },
    observe: async (windowId) => {
      world.observed++;
      world.asked = windowId;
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
    read: answer("read", { ok: true, detail: 'e1 Button "Save"', snapshot_id: "s", windowId: "1" }),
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
    return { ok: true, detail: 'e1 Button "Show PIN"', snapshot_id: "s", windowId: "1" };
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

const target = { windowId: "7", processId: 70, processName: "code.exe", title: "Editor" };
const editor = { processId: 70, processName: "code.exe", title: "Editor", minimized: false };
const inFront = { ...plain, windowId: "7", processId: 70, title: "Editor", shared: editor };

test("one window: only that window is captured, and the bar can name it", async (t) => {
  const s = setup(t);
  s.world.front = { ...other, shared: editor };
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 0, "it may hold a password field until it has been in front");
  assert.equal(s.statuses.at(-1).reason, "window_unseen");
  s.world.front = inFront;
  await s.tick();
  assert.equal(s.frames.length, 1);
  s.world.front = { ...other, shared: editor };
  await s.tick();
  await s.tick();
  assert.equal(s.frames.length, 3, "it is shared even while another window is in front");
  assert.deepEqual(s.world.captured, target);
  assert.equal(s.world.asked, "7");
  assert.deepEqual(s.statuses.at(-1), { state: "active", window: "Editor" });
  s.screen.revoke();
  assert.deepEqual(s.statuses.at(-1), { state: "off" });
  s.screen.grant();
  s.world.front = plain;
  s.screen.start();
  await s.settle();
  assert.equal(s.world.captured, null, "the next session does not inherit the window");
});

test("one window: minimized pauses, restored resumes", async (t) => {
  const s = setup(t);
  s.world.front = inFront;
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  s.world.front = { ...other, shared: { ...editor, minimized: true } };
  const captures = s.world.captures;
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.world.captures, captures, "no fall back to the desktop");
  assert.deepEqual(s.statuses.at(-1), {
    state: "paused",
    reason: "window_minimized",
    window: "Editor",
  });
  s.world.front = inFront;
  await s.tick();
  assert.equal(s.frames.length, 2);
});

test("one window: closed stays paused, even if Windows gives its handle to another window", async (t) => {
  const s = setup(t);
  s.world.front = inFront;
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  s.world.front = { ...other, shared: null };
  await s.tick();
  assert.equal(s.statuses.at(-1).reason, "window_closed");
  s.world.front = { ...inFront, shared: { ...editor, processId: 71 } };
  await s.tick();
  s.world.front = inFront;
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 1);
  assert.equal(s.statuses.at(-1).reason, "window_closed");
});

test("one window: a handle that already belongs to another program sends nothing", async (t) => {
  const s = setup(t);
  s.world.front = { ...inFront, shared: { ...editor, processId: 71 } };
  s.screen.grant(target);
  s.screen.start();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 0);
  assert.equal(s.world.captures, 0);
});

test("one window: a sensitive title in it pauses even when another window is in front", async (t) => {
  const s = setup(t);
  s.world.front = { ...other, shared: { ...editor, title: "HDFC Bank NetBanking" } };
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 0);
  assert.equal(s.statuses.at(-1).reason, "sensitive_window");
  s.world.list = ["diary"];
  s.world.front = { ...other, shared: { ...editor, title: "My diary" } };
  await s.tick();
  assert.equal(s.statuses.at(-1).reason, "blocked_window");
});

test("one window: its password field still counts after another window comes to the front", async (t) => {
  const s = setup(t);
  s.world.front = { ...inFront, password: true };
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  s.world.front = { ...other, shared: editor };
  await s.tick();
  assert.equal(s.frames.length, 0);
  assert.equal(s.statuses.at(-1).reason, "password");
});

test("one window: the screen tools work only while that window is in front", async (t) => {
  const s = setup(t);
  s.world.front = inFront;
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  const inner = hooks();
  inner.read = async () => (inner.calls.push("read"), { ok: true, detail: "e1", windowId: "7" });
  const guarded = guardScreenHooks(inner, s.screen);
  assert.equal((await guarded.read("t", signal())).ok, true);
  inner.calls.length = 0;
  for (const front of [
    { ...other, shared: editor },
    { ...inFront, own: true },
  ]) {
    s.world.front = front;
    const read = await guarded.read("t", signal());
    assert.equal(read.ok, false);
    assert.match(read.detail, /shared window is not in front/);
    assert.equal((await guarded.click("t", {}, signal())).outcome, "blocked");
  }
  assert.deepEqual(inner.calls, []);
  assert.equal(s.screen.clear, true, "frames of the shared window keep going");
});

test("positions in a one-window frame are not desktop positions, so they are refused", async (t) => {
  const s = setup(t);
  assert.match(s.screen.positionRefusal(), /not being shared/);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  assert.equal(s.screen.positionRefusal(), null);
  s.screen.revoke();
  s.world.front = inFront;
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  assert.match(s.screen.positionRefusal(), /one window/);
});

test("pausing and resuming from the bar does not forget a password field behind it", async (t) => {
  const s = setup(t);
  s.world.front = { ...plain, password: true };
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.world.front = { ...plain, own: true };
  s.screen.stop("paused");
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 0);
  assert.equal(s.statuses.at(-1).reason, "password");
});

test("one window: pausing and resuming does not reopen a closed window", async (t) => {
  const s = setup(t);
  s.world.front = { ...other, shared: null };
  s.screen.grant(target);
  s.screen.start();
  await s.settle();
  s.screen.stop("paused");
  s.world.front = inFront;
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 0);
  assert.equal(s.statuses.at(-1).reason, "window_closed");
});

const bar = { ...plain, own: true };

test("a session started from the bar shares nothing until its window is clicked, then at once", async (t) => {
  const s = setup(t);
  s.world.front = bar;
  s.screen.grant();
  s.screen.start();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.world.captures, 0);
  assert.deepEqual(s.statuses.at(-1), { state: "paused", reason: "window_unseen" });
  assert.match(await s.screen.refusal(), /paused for privacy/);
  s.world.front = plain;
  await s.tick();
  await s.tick();
  assert.equal(s.frames.length, 2);
  s.world.front = bar;
  await s.tick();
  assert.equal(s.frames.length, 3, "the bar can be used while the known window is shared");
});

test("a login form behind the bar at the start shares nothing, before or after the click", async (t) => {
  const s = setup(t);
  s.world.front = bar;
  s.screen.grant();
  s.screen.start();
  await s.tick();
  s.world.front = password;
  await s.tick();
  s.world.front = bar;
  await s.tick();
  assert.equal(s.world.captures, 0);
  assert.equal(s.statuses.at(-1).reason, "password");
});

test("a password field focused while the user has paused is remembered at Resume", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.world.front = bar;
  s.screen.stop("paused");
  s.world.front = password;
  await s.tick();
  assert.deepEqual(s.statuses.at(-1), { state: "paused" }, "the user's own pause stays in view");
  s.world.front = bar;
  s.screen.start();
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.frames.length, 1);
  assert.equal(s.statuses.at(-1).reason, "password");
});

test("Resume needs no extra click when the window behind the bar is known to be clean", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.world.front = bar;
  s.screen.stop("paused");
  const captures = s.world.captures;
  for (let i = 0; i < 5; i++) await s.tick();
  assert.equal(s.world.captures, captures, "watching the window in front takes no picture");
  assert.equal(s.frames.length, 1);
  s.screen.start();
  await s.settle();
  assert.equal(s.frames.length, 2);
  assert.deepEqual(s.statuses.at(-1), { state: "active" });
});

test("ending the session while paused stops the watch", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  s.screen.stop("paused");
  s.screen.revoke();
  await s.settle();
  const { observed } = s.world;
  for (let i = 0; i < 3; i++) await s.tick();
  assert.equal(s.world.observed, observed);
});

test("a read of any other window than the one checked is refused", async (t) => {
  const s = setup(t);
  s.screen.grant();
  s.screen.start();
  await s.settle();
  const inner = hooks();
  const guarded = guardScreenHooks(inner, s.screen);
  const good = await guarded.read("t", signal());
  assert.deepEqual(good, { ok: true, detail: 'e1 Button "Save"', snapshot_id: "s" });
  for (const windowId of ["2", undefined]) {
    inner.read = async () => ({ ok: true, detail: "secret", snapshot_id: "s", windowId });
    const result = await guarded.read("t", signal());
    assert.equal(result.ok, false);
    assert.equal(result.snapshot_id, undefined);
    assert.doesNotMatch(result.detail, /secret/);
  }
  // The window changed between the two checks, and the read was of the first one.
  inner.read = async () => {
    s.world.front = other;
    return { ok: true, detail: "secret", snapshot_id: "s", windowId: "1" };
  };
  assert.equal((await guarded.read("t", signal())).ok, false);
});
