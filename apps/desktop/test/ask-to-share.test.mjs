// What is asked before a session, and what each answer allows (#43).
import assert from "node:assert/strict";
import { test } from "node:test";

import share from "../dist/main/session/ask-to-share.js";

const { askToShare } = share;
const window = { windowId: "22", processId: 7, processName: "notepad.exe", title: "Notes" };
const base = {
  target: "gemini",
  picked: null,
  gemini: true,
  offline: false,
  memory: false,
  silent: { screen: false, mic: false },
  signal: new AbortController().signal,
  identify: () => assert.fail("nothing to look up"),
  ask: () => assert.fail("nothing to ask"),
};

test("a chosen window that is gone starts nothing and asks nothing, never the whole desktop", async () => {
  const picked = { id: "22", title: "Notes" };
  assert.deepEqual(await askToShare({ ...base, picked, identify: async () => null }), {
    ok: false,
    reason: "window_gone",
  });
});

test("the window that was asked about is the one that is shared", async () => {
  const prompts = [];
  const answer = await askToShare({
    ...base,
    picked: { id: "22", title: "Notes" },
    identify: async (id) => (assert.equal(id, "22"), window),
    ask: async (prompt) => (prompts.push(prompt), 1),
  });
  assert.deepEqual(answer, { ok: true, consent: { screen: true, mic: false }, window });
  assert.match(prompts[0].detail, /"Notes"/);
});

test("Cancel, or a dialog answer that is not a button, starts nothing", async () => {
  for (const response of [0, 9, -1])
    assert.deepEqual(await askToShare({ ...base, ask: async () => response }), {
      ok: false,
      reason: "cancelled",
    });
});

test("with no screen to share the picked window is ignored; a demo session asks nothing", async () => {
  const picked = { id: "22", title: "Notes" };
  const mic = await askToShare({ ...base, target: null, picked, ask: async () => 2 });
  assert.deepEqual(mic, { ok: true, consent: { screen: false, mic: true }, window: null });
  const demo = await askToShare({ ...base, target: null, picked, gemini: false });
  assert.deepEqual(demo, { ok: true, consent: base.silent, window: null });
});

test("a lookup that takes too long is given up with its own reason", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answer = askToShare({
    ...base,
    picked: { id: "22", title: "Notes" },
    identify: () => new Promise(() => {}),
  });
  t.mock.timers.tick(10_000);
  assert.deepEqual(await answer, { ok: false, reason: "lookup_timeout" });
});

test("ending the session cancels the lookup, and a late answer asks nothing", async () => {
  const end = new AbortController();
  let found;
  const answer = askToShare({
    ...base,
    signal: end.signal,
    picked: { id: "22", title: "Notes" },
    identify: () => new Promise((resolve) => (found = resolve)),
  });
  end.abort();
  found(window);
  assert.deepEqual(await answer, { ok: false, reason: "cancelled" });
});

test("ending the session while the question is open starts nothing", async () => {
  const end = new AbortController();
  const answer = await askToShare({
    ...base,
    signal: end.signal,
    ask: async () => (end.abort(), 2),
  });
  assert.deepEqual(answer, { ok: false, reason: "cancelled" });
});
