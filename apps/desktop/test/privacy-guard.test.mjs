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
  const clock = { ms: 0 };
  const guard = new PrivacyGuard({
    now: () => clock.ms,
    observe: async () => (typeof state.now === "function" ? state.now() : state.now),
    blockList: () => state.list,
    changed: (reason) => changes.push(reason),
  });
  return { guard, state, changes, clock };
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
  // Another window behind the bar has not been in front yet, so it is not known.
  state.now = { ...plain, windowId: "2", own: true };
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "password");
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

test("a window behind the bar is unknown until it has been in front, and stop forgets it", async () => {
  const { guard, state } = setup();
  const behind = { ...plain, own: true };
  guard.start();
  state.now = behind;
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "window_unseen");
  state.now = plain;
  assert.ok(await guard.check(), "one click on the window is enough");
  state.now = behind;
  assert.ok(await guard.check());
  state.now = { ...behind, processId: 99 };
  assert.equal(await guard.check(), null, "the same handle in another program is another window");
  state.now = behind;
  guard.stop();
  guard.start();
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "window_unseen");
});

test("a gap in the checks makes a window behind the bar unknown again", async () => {
  const { guard, state, clock } = setup();
  guard.start();
  assert.ok(await guard.check());
  state.now = null;
  for (let i = 0; i < 4; i++) {
    clock.ms += 1000;
    await guard.check();
  }
  // It could have shown a password field while the host was not answering.
  state.now = { ...plain, own: true };
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "window_unseen");
});

test("every always-on-top window over the one behind the bar is checked", async () => {
  const { guard, state } = setup();
  guard.start();
  await guard.check();
  const over = (window) => ({
    ...plain,
    own: true,
    above: [{ ...plain, windowId: "9", ...window }],
  });
  for (const [window, reason] of [
    [{ title: "x.kdbx", processName: "KeePass.exe" }, "sensitive_window"],
    [{ title: "HDFC Bank NetBanking" }, "sensitive_window"],
    [{ title: "My diary" }, "blocked_window"],
  ]) {
    state.list = ["diary"];
    state.now = over(window);
    assert.equal(await guard.check(), null);
    assert.equal(guard.reason, reason);
  }
  state.now = over({ title: "Clock" });
  assert.ok(await guard.check());
  state.now = { ...password, windowId: "9" };
  await guard.check();
  state.now = over({ title: "Clock" });
  assert.equal(await guard.check(), null);
  assert.equal(guard.reason, "password");
});

test("a password popup stays private behind the bar even when the host cannot list it", async () => {
  const { guard, state } = setup();
  guard.start();
  assert.ok(await guard.check());
  // Untitled, so with the bar in front the host describes the clean window below it.
  state.now = { ...password, windowId: "5", title: "" };
  await guard.check();
  state.now = { ...plain, own: true, above: [] };
  for (let i = 0; i < 3; i++) {
    assert.equal(await guard.check(), null);
    assert.equal(guard.reason, "password");
  }
  state.now = plain;
  assert.ok(await guard.check());
  state.now = { ...plain, own: true, above: [] };
  assert.ok(await guard.check());
});
