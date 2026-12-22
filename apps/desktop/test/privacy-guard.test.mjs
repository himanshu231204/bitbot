// Whether frames may leave main right now (#44). Synthetic windows only.
import assert from "node:assert/strict";
import { test } from "node:test";

import privacy from "../dist/main/capture/privacy-guard.js";

const { PrivacyGuard } = privacy;
const plain = {
  windowId: "1",
  processId: 10,
  processName: "notepad.exe",
  title: "Notes",
  password: false,
  own: false,
};
const password = { ...plain, password: true };

function setup() {
  const state = { now: plain, list: [] };
  const changes = [];
  const guard = new PrivacyGuard({
    observe: async () => (typeof state.now === "function" ? state.now() : state.now),
    blockList: () => state.list,
    changed: (reason) => changes.push(reason),
  });
  return { guard, state, changes };
}

test("nothing is allowed before the first clean check", async () => {
  const { guard, changes } = setup();
  assert.equal(guard.clear, false);
  assert.equal(await guard.check(), null, "a guard that is not running allows nothing");
  guard.start();
  assert.equal(guard.reason, "checking");
  assert.deepEqual(await guard.check(), plain);
  assert.equal(guard.clear, true);
  assert.deepEqual(changes, [null]);
});

test("each kind of sensitive window blocks with its own reason and clears on a fresh check", async () => {
  const { guard, state, changes } = setup();
  guard.start();
  state.list = ["diary"];
  for (const [now, reason] of [
    [password, "password"],
    [{ ...plain, title: "HDFC Bank NetBanking" }, "sensitive_window"],
    [{ ...plain, title: "My Diary" }, "blocked_window"],
  ]) {
    state.now = now;
    assert.equal(await guard.check(), null);
    assert.equal(guard.reason, reason);
    assert.equal(guard.clear, false);
    state.now = plain;
    assert.ok(await guard.check());
    assert.equal(guard.clear, true);
  }
  assert.deepEqual(changes, ["password", null, "sensitive_window", null, "blocked_window", null]);
});

test("an unknown window, a throwing check or an unreadable block list blocks", async () => {
  const { guard, state } = setup();
  guard.start();
  await guard.check();
  state.now = null;
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "check_failed");
  state.now = () => {
    throw new Error("host");
  };
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "check_failed");
  state.now = plain;
  state.list = null;
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "list_unreadable");
});

test("clicking BitBot's bar does not uncover the password window behind it", async () => {
  const { guard, state } = setup();
  guard.start();
  state.now = password;
  await guard.check();
  // BitBot is in front now, so the focused element says nothing about window 1.
  state.now = { ...plain, own: true };
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "password");
  state.now = { ...plain, windowId: "2", own: true };
  assert.ok(await guard.check());
  // Window 1 is known clean only once it has itself been in front.
  state.now = { ...plain, own: true };
  assert.equal(await guard.check(), null);
  state.now = plain;
  assert.ok(await guard.check());
  state.now = { ...plain, own: true };
  assert.ok(await guard.check());
});

test("stopping during a check reports nothing and allows nothing", async () => {
  const { guard, state, changes } = setup();
  let answer;
  state.now = () => new Promise((resolve) => (answer = resolve));
  guard.start();
  const check = guard.check();
  await Promise.resolve();
  guard.stop();
  guard.start();
  answer(plain);
  assert.equal(await check, null);
  assert.equal(guard.clear, false);
  assert.deepEqual(changes, []);
});

test("an older answer cannot undo a newer one", async () => {
  const { guard, state } = setup();
  const answers = [];
  state.now = () => new Promise((resolve) => answers.push(resolve));
  guard.start();
  const older = guard.check();
  const newer = guard.check();
  await Promise.resolve();
  answers[1](password);
  assert.equal(await newer, null);
  answers[0](plain);
  assert.equal(await older, null);
  assert.equal(guard.reason, "password");
});
